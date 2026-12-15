import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useMemo, useSyncExternalStore } from "react";

/**
 * Durable queue of writes waiting for the server (docs/offline-plan.md §4.3).
 *
 * A write is "saved" for the user as soon as enqueue() resolves: it is on
 * disk and survives the app being killed. The SyncEngine sends items in order
 * and removes them once the server has them. Each item id is also the row id
 * sent to the server, which makes resending it harmless.
 */

/**
 * - `*.create`: a new row; the item id is the row id, so resending is harmless.
 * - `daily.upsert`: the day's water / weight / notes. One item per day, always
 *   holding the latest values (see outbox.upsert).
 */
export type OutboxType = "workout.create" | "meal.create" | "daily.upsert";

export type OutboxItem = {
  /** = the row id sent to the server (UUID v4) */
  id: string;
  /** Never sync one user's data with another user's token */
  userId: string;
  type: OutboxType;
  /** Exact request body */
  payload: Record<string, unknown>;
  /** ISO time the user did the action */
  createdAt: string;
  attempts: number;
  /** Epoch ms before which the item must not be retried (backoff) */
  nextAttemptAt: number;
  lastError?: string;
  /** failed = the server refused it for good; needs a user decision */
  status: "pending" | "failed";
  /**
   * Bumped each time upsert() changes the payload. The sync engine removes an
   * item only if this is unchanged since it read it, so a change made while
   * the previous values were being sent is never lost.
   */
  rev?: number;
};

const keyFor = (userId: string) => `@hylift_outbox_v1:${userId}`;

// ─── Single writer ──────────────────────────────────────────────────────────
// Every read-modify-write goes through this chain so two callers (e.g. the
// finish screen and the sync engine) never overwrite each other's changes.
let chain: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

// In-memory mirror so hooks can render synchronously after the first load
const cache = new Map<string, OutboxItem[]>();
const listeners = new Set<(userId: string) => void>();

function notify(userId: string) {
  listeners.forEach((l) => l(userId));
}

async function read(userId: string): Promise<OutboxItem[]> {
  const raw = await AsyncStorage.getItem(keyFor(userId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OutboxItem[]) : [];
  } catch (err) {
    // Never silently drop user data: keep the unreadable value aside
    console.warn("[outbox] Unreadable queue, kept aside", err);
    await AsyncStorage.setItem(`${keyFor(userId)}:corrupt:${Date.now()}`, raw);
    return [];
  }
}

async function write(userId: string, items: OutboxItem[]) {
  // Throws on failure (e.g. disk full): callers must not treat data as saved
  await AsyncStorage.setItem(keyFor(userId), JSON.stringify(items));
  cache.set(userId, items);
  notify(userId);
}

export const outbox = {
  /**
   * Persist a write. Resolves only once it is on disk; rejects otherwise.
   * Enqueuing the same id twice is a no-op.
   */
  enqueue(
    userId: string,
    item: { id: string; type: OutboxType; payload: Record<string, unknown> },
  ): Promise<OutboxItem> {
    return withLock(async () => {
      const items = await read(userId);
      const existing = items.find((i) => i.id === item.id);
      if (existing) return existing;
      const entry: OutboxItem = {
        ...item,
        userId,
        createdAt: new Date().toISOString(),
        attempts: 0,
        nextAttemptAt: 0,
        status: "pending",
      };
      await write(userId, [...items, entry]);
      return entry;
    });
  },

  list(userId: string): Promise<OutboxItem[]> {
    return withLock(async () => {
      const items = await read(userId);
      cache.set(userId, items);
      return items;
    });
  },

  /**
   * Latest-value-wins write for data that is set, not added (water, weight,
   * notes of a day). Merges `payload` into the pending item with the same id,
   * or creates it. A refused item becomes pending again with the new values.
   */
  upsert(
    userId: string,
    item: { id: string; type: OutboxType; payload: Record<string, unknown> },
  ): Promise<OutboxItem> {
    return withLock(async () => {
      const items = await read(userId);
      const existing = items.find((i) => i.id === item.id);
      const entry: OutboxItem = existing
        ? {
            ...existing,
            payload: { ...existing.payload, ...item.payload },
            rev: (existing.rev ?? 0) + 1,
            attempts: 0,
            nextAttemptAt: 0,
            status: "pending",
            lastError: undefined,
          }
        : {
            ...item,
            userId,
            createdAt: new Date().toISOString(),
            attempts: 0,
            nextAttemptAt: 0,
            status: "pending",
            rev: 1,
          };
      await write(
        userId,
        existing ? items.map((i) => (i.id === item.id ? entry : i)) : [...items, entry],
      );
      return entry;
    });
  },

  /**
   * Returns true when the item was removed. With `rev`, the item is removed
   * only if it has not changed since that revision was read.
   */
  remove(userId: string, id: string, rev?: number): Promise<boolean> {
    return withLock(async () => {
      const items = await read(userId);
      const target = items.find((i) => i.id === id);
      if (!target) return false;
      if (rev !== undefined && target.rev !== rev) return false;
      await write(
        userId,
        items.filter((i) => i.id !== id),
      );
      return true;
    });
  },

  update(
    userId: string,
    id: string,
    patch: Partial<Pick<OutboxItem, "attempts" | "nextAttemptAt" | "lastError" | "status">>,
  ): Promise<void> {
    return withLock(async () => {
      const items = await read(userId);
      if (!items.some((i) => i.id === id)) return;
      await write(
        userId,
        items.map((i) => (i.id === id ? { ...i, ...patch } : i)),
      );
    });
  },

  /** Last known items for a user, without touching storage. */
  peek(userId: string): OutboxItem[] | undefined {
    return cache.get(userId);
  },

  subscribe(listener: (userId: string) => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const EMPTY: OutboxItem[] = [];

/** Queue items for the signed-in user, kept up to date. */
export function useOutboxItems(userId: string | null | undefined, type?: OutboxType) {
  const items = useSyncExternalStore(
    outbox.subscribe,
    () => (userId ? outbox.peek(userId) : undefined) ?? EMPTY,
  );

  // First render after launch: load the queue from disk into the cache
  useEffect(() => {
    if (userId && !outbox.peek(userId)) {
      outbox.list(userId).then(() => notify(userId));
    }
  }, [userId]);

  return useMemo(
    () => (type ? items.filter((i) => i.type === type) : items),
    [items, type],
  );
}
