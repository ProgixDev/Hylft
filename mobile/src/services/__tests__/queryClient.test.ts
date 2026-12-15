import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { QueryClient } from "@tanstack/react-query";
import { NetworkError } from "../network";

// The "disk" lives on globalThis so it survives jest.resetModules(), exactly
// like real storage survives an app restart.
jest.mock("@react-native-async-storage/async-storage", () => {
  const g = globalThis as unknown as { __DISK__?: Map<string, string> };
  const disk = (g.__DISK__ ??= new Map<string, string>());
  return {
    __esModule: true,
    default: {
      getItem: async (k: string) => disk.get(k) ?? null,
      setItem: async (k: string, v: string) => void disk.set(k, v),
      removeItem: async (k: string) => void disk.delete(k),
      getAllKeys: async () => [...disk.keys()],
      multiGet: async (keys: string[]) => keys.map((k) => [k, disk.get(k) ?? null]),
      multiRemove: async (keys: string[]) => keys.forEach((k) => disk.delete(k)),
      clear: async () => disk.clear(),
    },
  };
});
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock("expo-constants", () => ({ expoConfig: { version: "1.0.0" } }));
jest.mock("../syncEngine", () => ({ onItemSynced: jest.fn(() => jest.fn()) }));

const KEY = ["routines", "mine", "user-1"];
const ROUTINES = [{ id: "r1", name: "Push" }];
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const clients: QueryClient[] = [];

/** A fresh module = the app after a restart: memory is empty, disk is not. */
function restartApp(): { queryClient: QueryClient; clearQueryCache: () => Promise<void> } {
  jest.resetModules();
  const mod = require("../queryClient");
  clients.push(mod.queryClient);
  return mod;
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(async () => {
  await AsyncStorage.clear();
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});

afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  // Cached queries hold long garbage-collection timers: release them
  clients.splice(0).forEach((c) => c.clear());
});

/**
 * Mount a query the way a screen does (useQuery = a subscribed observer).
 * Staleness, and so the background refresh after a restore, only exists for
 * observed queries.
 */
function mountQuery(client: QueryClient, queryFn: () => Promise<unknown>, staleTime = 0) {
  // Same module registry as the client created by restartApp()
  const { QueryObserver } = require("@tanstack/react-query");
  const observer = new QueryObserver(client, {
    queryKey: KEY,
    queryFn,
    staleTime,
    meta: { persist: true },
  });
  const unsubscribe: () => void = observer.subscribe(() => {});
  return { result: () => observer.getCurrentResult(), unsubscribe };
}

async function seedDisk() {
  const { queryClient } = restartApp();
  await queryClient.fetchQuery({
    queryKey: KEY,
    queryFn: async () => ROUTINES,
    meta: { persist: true },
  });
  await tick();
}

describe("persisted query cache", () => {
  it("writes an allow-listed query to the phone", async () => {
    await seedDisk();
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((k) => k.startsWith("@hylift_rq"))).toHaveLength(1);
  });

  it("serves a persisted query after a restart, with no network", async () => {
    await seedDisk();

    const { queryClient } = restartApp();
    const offline = jest.fn(async () => {
      throw new NetworkError();
    });
    const screen = mountQuery(queryClient, offline);
    await tick(80);

    // The background refresh was tried and failed, the cached data stays
    expect(offline).toHaveBeenCalled();
    expect(screen.result().data).toEqual(ROUTINES);
    expect(unhandled).toEqual([]);
    screen.unsubscribe();
  });

  it("refreshes restored data in the background when online", async () => {
    await seedDisk();

    const { queryClient } = restartApp();
    const fresh = [...ROUTINES, { id: "r2", name: "Pull" }];
    const screen = mountQuery(queryClient, async () => fresh);
    await tick(80);
    expect(screen.result().data).toEqual(fresh);
    screen.unsubscribe();
  });

  it("does not refetch restored data that is still fresh", async () => {
    await seedDisk();

    const { queryClient } = restartApp();
    const queryFn = jest.fn(async () => ROUTINES);
    const screen = mountQuery(queryClient, queryFn, 60_000);
    await tick(80);
    expect(screen.result().data).toEqual(ROUTINES);
    expect(queryFn).not.toHaveBeenCalled();
    screen.unsubscribe();
  });

  it("does not persist queries that are not allow-listed", async () => {
    const { queryClient } = restartApp();
    await queryClient.fetchQuery({ queryKey: ["feed"], queryFn: async () => [1, 2, 3] });
    await tick();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it("drops the cache of another app version", async () => {
    await seedDisk();

    jest.doMock("expo-constants", () => ({ expoConfig: { version: "2.0.0" } }));
    const second = restartApp().queryClient;
    await expect(
      second.fetchQuery({
        queryKey: KEY,
        queryFn: async () => {
          throw new NetworkError();
        },
        meta: { persist: true },
      }),
    ).rejects.toThrow();
    jest.doMock("expo-constants", () => ({ expoConfig: { version: "1.0.0" } }));
  });

  it("clears everything on sign-out", async () => {
    const { queryClient, clearQueryCache } = restartApp();
    await queryClient.fetchQuery({ queryKey: KEY, queryFn: async () => ROUTINES, meta: { persist: true } });
    await tick();
    await AsyncStorage.setItem("@hylift_outbox_v1:user-1", "[]"); // must survive

    await clearQueryCache();
    expect(queryClient.getQueryData(KEY)).toBeUndefined();
    expect(await AsyncStorage.getAllKeys()).toEqual(["@hylift_outbox_v1:user-1"]);
  });
});
