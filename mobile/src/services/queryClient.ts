import AsyncStorage from "@react-native-async-storage/async-storage";
import { experimental_createQueryPersister } from "@tanstack/react-query-persist-client";
import { focusManager, QueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import { AppState, type AppStateStatus } from "react-native";
import { HttpError, onReconnect } from "./network";
import { onItemSynced } from "./syncEngine";

const DAY_MS = 24 * 60 * 60 * 1000;
const PERSIST_PREFIX = "@hylift_rq";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      /**
       * Keep this query on the phone so its screen works offline. Only set it
       * on queries listed in docs/offline-plan.md §4.4 (Android storage budget).
       */
      persist?: boolean;
    };
  }
}

// AsyncStorage has no entries(); without it the persister cannot find and
// delete expired queries, and they would stay on the phone forever.
const storage = {
  getItem: (key: string) => AsyncStorage.getItem(key),
  setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
  removeItem: (key: string) => AsyncStorage.removeItem(key),
  entries: async (): Promise<[string, string][]> => {
    const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PERSIST_PREFIX));
    const pairs = await AsyncStorage.multiGet(keys);
    return pairs.filter((pair): pair is [string, string] => pair[1] !== null);
  },
};

// One AsyncStorage key per query (prefix-queryHash), never one big blob:
// Android fails to read rows above ~2 MB.
const persister = experimental_createQueryPersister({
  storage,
  prefix: PERSIST_PREFIX,
  maxAge: 7 * DAY_MS,
  // A new app version may change response shapes: start from a clean cache
  buster: Constants.expoConfig?.version ?? "dev",
  filters: { predicate: (query) => query.meta?.persist === true },
  // The built-in refresh after a restore calls query.fetch() without catching
  // its failure: offline, that is an unhandled promise rejection for every
  // restored query. restoreThenRefresh below does it safely instead.
  refetchOnRestore: false,
});

/**
 * Serve the copy saved on the phone first, then refresh it in the background
 * when it is stale. A failed refresh (offline) just leaves the copy in place.
 */
const restoreThenRefresh: typeof persister.persisterFn = async (queryFn, ctx, query) => {
  let calledNetwork = false;
  const data = await persister.persisterFn(
    (context) => {
      calledNetwork = true;
      return queryFn(context);
    },
    ctx,
    query,
  );
  if (!calledNetwork) {
    // Restored from the phone. The persister puts back the original
    // dataUpdatedAt in a timer of its own; this one runs right after it.
    setTimeout(() => {
      if (query.isStale()) query.fetch().catch(() => {});
    }, 0);
  }
  return data;
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Run the query even when offline so cached data is restored and our own
      // fetch layer decides what "offline" means (NetInfo is unreliable).
      networkMode: "offlineFirst",
      persister: restoreThenRefresh,
      gcTime: 7 * DAY_MS,
      staleTime: 30_000,
      // Network failures are not retried here: the cached data is shown and
      // queries refetch on reconnect. Server hiccups get one retry.
      retry: (failureCount, error) =>
        failureCount < 1 && error instanceof HttpError && error.status >= 500,
    },
  },
});

/** Remove every cached query, in memory and on the phone (on sign-out). */
export async function clearQueryCache() {
  queryClient.clear();
  try {
    const keys = await AsyncStorage.getAllKeys();
    const ours = keys.filter((k) => k.startsWith(PERSIST_PREFIX));
    if (ours.length > 0) await AsyncStorage.multiRemove(ours);
  } catch (err) {
    console.warn("[queryClient] Failed to clear persisted queries", err);
  }
}

/** Drop expired persisted entries; call once at startup. */
export function collectPersistedGarbage() {
  persister.persisterGc().catch(() => {});
}

/**
 * Refetch when the app comes back to the foreground or the network returns.
 * React Query's onlineManager is left "always online" on purpose: pausing
 * queries while we believe we are offline would stop the very requests that
 * prove the network is back.
 */
export function startQuerySync() {
  const appState = AppState.addEventListener("change", (s: AppStateStatus) =>
    focusManager.setFocused(s === "active"),
  );
  const unsubscribeReconnect = onReconnect(() => {
    void queryClient.invalidateQueries({ refetchType: "active" });
  });
  // A workout or meal saved offline reached the server: server data changed
  // (history, routine completion count, daily totals)
  const unsubscribeSynced = onItemSynced(() => {
    void queryClient.invalidateQueries({ refetchType: "active" });
  });
  collectPersistedGarbage();
  return () => {
    appState.remove();
    unsubscribeReconnect();
    unsubscribeSynced();
  };
}
