import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { getNetworkStatus, HttpError, NetworkError } from "./network";

/**
 * Last answer of selected read requests, kept on the phone
 * (docs/offline-plan.md §4.4).
 *
 * The server stays the source: a request is answered from its copy only when
 * the server cannot be reached. Screens need no change — history, profile,
 * stats, today's health and nutrition simply keep their last known data
 * offline. Copies are per user, expire after a week and stay inside a fixed
 * storage budget.
 */

const PREFIX = "@hylift_copy_v1";
const INDEX_KEY = `${PREFIX}:index`;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** One answer above this is not kept (Android reads fail on very large values) */
const MAX_ENTRY_BYTES = 200_000;
/** All copies together; the oldest are dropped first */
const MAX_TOTAL_BYTES = 1_500_000;

type IndexEntry = { savedAt: number; size: number };
type Index = Record<string, IndexEntry>;

let userId: string | null = null;
let index: Index | null = null;

// One writer at a time for the index
let chain: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

const keyFor = (user: string, name: string) => `${PREFIX}:${user}:${name}`;

async function loadIndex(): Promise<Index> {
  if (index) return index;
  try {
    const raw = await AsyncStorage.getItem(INDEX_KEY);
    index = raw ? (JSON.parse(raw) as Index) : {};
  } catch {
    index = {};
  }
  return index;
}

/** Drop expired copies, then the oldest ones until the budget is respected. */
async function evict(idx: Index, now: number): Promise<void> {
  const doomed: string[] = [];
  const byAge = Object.entries(idx).sort((a, b) => a[1].savedAt - b[1].savedAt);
  let total = byAge.reduce((sum, [, e]) => sum + e.size, 0);
  for (const [key, entry] of byAge) {
    if (now - entry.savedAt > MAX_AGE_MS || total > MAX_TOTAL_BYTES) {
      doomed.push(key);
      total -= entry.size;
      delete idx[key];
    }
  }
  if (doomed.length > 0) await AsyncStorage.multiRemove(doomed);
}

// ─── Which answers came from the phone (for "last updated" labels) ──────────

const servedFromPhone = new Map<string, number>();
const listeners = new Set<() => void>();

function setServed(name: string, savedAt: number | null) {
  const had = servedFromPhone.get(name) ?? null;
  if (had === savedAt) return;
  if (savedAt === null) servedFromPhone.delete(name);
  else servedFromPhone.set(name, savedAt);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * When the last answer for `name` came from the phone: the time that copy was
 * saved. null when the data on screen is fresh from the server.
 */
export function useOfflineCopySavedAt(name: string): number | null {
  return useSyncExternalStore(
    subscribe,
    () => servedFromPhone.get(name) ?? null,
    () => null,
  );
}

// ─── Public API ─────────────────────────────────────────────────────────────

/** Copies are kept per signed-in user; null (signed out) turns them off. */
export function setOfflineCopyUser(id: string | null) {
  if (id === userId) return;
  userId = id;
  servedFromPhone.clear();
  listeners.forEach((l) => l());
}

export function saveCopy(name: string, data: unknown): Promise<void> {
  const user = userId;
  if (!user) return Promise.resolve();
  return withLock(async () => {
    try {
      const savedAt = Date.now();
      const value = JSON.stringify({ savedAt, data });
      if (value.length > MAX_ENTRY_BYTES) return;
      const key = keyFor(user, name);
      await AsyncStorage.setItem(key, value);
      const idx = await loadIndex();
      idx[key] = { savedAt, size: value.length };
      await evict(idx, savedAt);
      await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(idx));
    } catch (err) {
      // A copy is a convenience: never let it break the request it came from
      console.warn("[offlineCopy] Could not save", name, err);
    }
  });
}

export async function loadCopy<T>(name: string): Promise<{ data: T; savedAt: number } | null> {
  const user = userId;
  if (!user) return null;
  try {
    const raw = await AsyncStorage.getItem(keyFor(user, name));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; data: T };
    if (!parsed?.savedAt || Date.now() - parsed.savedAt > MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The server did not answer (as opposed to: it answered "no"). */
function isUnreachable(err: unknown): boolean {
  if (err instanceof NetworkError) return true;
  return err instanceof HttpError && (err.status >= 500 || err.status === 408 || err.status === 429);
}

/**
 * Run a read request; if the server cannot be reached, answer with the last
 * copy saved on the phone. Throws as usual when there is no copy.
 */
export async function withOfflineCopy<T>(name: string, fetcher: () => Promise<T>): Promise<T> {
  if (!userId) return fetcher();

  // Already known offline: don't make the screen wait for a timeout
  if (getNetworkStatus() === "offline") {
    const copy = await loadCopy<T>(name);
    if (copy) {
      setServed(name, copy.savedAt);
      return copy.data;
    }
  }

  try {
    const data = await fetcher();
    setServed(name, null);
    void saveCopy(name, data);
    return data;
  } catch (err) {
    if (isUnreachable(err)) {
      const copy = await loadCopy<T>(name);
      if (copy) {
        setServed(name, copy.savedAt);
        return copy.data;
      }
    }
    throw err;
  }
}

/** Remove every copy of every user (sign-out: nothing personal stays behind). */
export async function clearOfflineCopies(): Promise<void> {
  await withLock(async () => {
    try {
      const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX));
      if (keys.length > 0) await AsyncStorage.multiRemove(keys);
    } catch (err) {
      console.warn("[offlineCopy] Could not clear copies", err);
    }
    index = {};
  });
  servedFromPhone.clear();
  listeners.forEach((l) => l());
}

/** For tests: forget in-memory state, as after an app restart. */
export function resetOfflineCopyMemory() {
  index = null;
  userId = null;
  servedFromPhone.clear();
}
