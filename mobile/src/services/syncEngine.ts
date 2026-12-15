import { AppState } from "react-native";
import { api } from "./api";
import { HttpError, isRetryableError, onReconnect } from "./network";
import { outbox, type OutboxItem, type OutboxType } from "./outbox";

/**
 * Sends outbox items to the server, oldest first (docs/offline-plan.md §4.3).
 *
 * - No answer from the server (offline, timeout): stop the run, retry later
 *   with exponential backoff. Nothing is ever dropped.
 * - Server error for one item (5xx, 401, 429): that item backs off, the
 *   others are still sent — items are independent rows, so one bad item
 *   must not block the queue.
 * - Explicit refusal (other 4xx): the item is marked "failed" for the user.
 * - Runs after an enqueue, on reconnect, when the app returns to the
 *   foreground, at sign-in, and when a backoff delay is over. Reconnect and
 *   foreground skip the backoff delay: the network just changed, try now.
 */

const handlers: Record<OutboxType, (payload: Record<string, unknown>) => Promise<unknown>> = {
  "workout.create": (payload) => api.addWorkout(payload),
  "meal.create": (payload) => api.addMeal(payload),
  "daily.upsert": (payload) =>
    api.upsertAlimentationDaily(payload as Parameters<typeof api.upsertAlimentationDaily>[0]),
};

const BASE_DELAY_MS = 2_000;
const MAX_DELAY_MS = 5 * 60_000;

/** Delay before the next attempt, ±20 % jitter so phones don't retry in sync. */
export function backoffDelay(attempts: number, random: () => number = Math.random) {
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + random() * 0.4));
}

let userId: string | null = null;
let running = false;
let runAgain = false;
/** Next run ignores the backoff delay of the first item (set by kickSync(true)) */
let skipBackoff = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let teardown: (() => void) | null = null;
const syncedListeners = new Set<(item: OutboxItem, response: unknown) => void>();

function scheduleRetry(at: number) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    kickSync();
  }, Math.max(0, at - Date.now()));
}

async function drain(forUser: string) {
  // Forced run (reconnect, foreground): try every pending item once, even
  // those still inside their backoff delay.
  const force = skipBackoff;
  skipBackoff = false;
  const tried = new Set<string>();

  for (;;) {
    if (userId !== forUser) return; // signed out / switched user mid-run
    const pending = (await outbox.list(forUser)).filter((i) => i.status === "pending");
    const now = Date.now();
    const next = pending.find(
      (i) => !tried.has(i.id) && (force || i.nextAttemptAt <= now),
    );
    if (!next) {
      const waiting = pending.filter((i) => i.nextAttemptAt > now);
      if (waiting.length > 0) {
        scheduleRetry(Math.min(...waiting.map((i) => i.nextAttemptAt)));
      }
      return;
    }
    tried.add(next.id);

    const handler = handlers[next.type];
    let response: unknown;
    try {
      if (!handler) throw new HttpError(400, `Unknown outbox type ${next.type}`);
      response = await handler(next.payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Only an explicit "no" from the server is final. Anything else
      // (offline, timeout, 5xx, unexpected error) is retried: never drop data.
      if (err instanceof HttpError && !isRetryableError(err)) {
        console.warn(`[sync] ${next.type} ${next.id} refused:`, message);
        await outbox.update(forUser, next.id, {
          attempts: next.attempts + 1,
          lastError: message,
          status: "failed",
        });
        continue;
      }
      const attempts = next.attempts + 1;
      const nextAttemptAt = Date.now() + backoffDelay(attempts);
      await outbox.update(forUser, next.id, { attempts, nextAttemptAt, lastError: message });
      if (err instanceof HttpError) {
        // The server answered: the problem is this item, the others may pass
        continue;
      }
      // No answer at all: the others would fail the same way, stop here
      scheduleRetry(nextAttemptAt);
      return;
    }

    // The server has it. Listeners run first, while the item is still in the
    // outbox: a screen can put the server row in place of the pending one
    // without the entry disappearing in between.
    syncedListeners.forEach((listener) => {
      try {
        listener(next, response);
      } catch (err) {
        console.warn("[sync] Listener failed", err);
      }
    });
    // If removing fails, the item is simply sent again later, which is
    // harmless (same id = same row). An item changed while it was being sent
    // (rev moved on) stays in the queue and goes out again with its new values.
    const removed = await outbox.remove(forUser, next.id, next.rev);
    if (!removed) tried.delete(next.id);
  }
}

/**
 * Try to send pending items now. Safe to call any time, from anywhere.
 * `now` = don't wait for a backoff delay (the network or app state changed).
 */
export function kickSync(now = false) {
  const forUser = userId;
  if (!forUser) return;
  if (now) skipBackoff = true;
  if (running) {
    runAgain = true;
    return;
  }
  running = true;
  drain(forUser)
    .catch((err) => console.warn("[sync] Run failed", err))
    .finally(() => {
      running = false;
      if (runAgain) {
        runAgain = false;
        kickSync();
      }
    });
}

/** Start syncing for the signed-in user; returns a stop function. */
export function startSync(forUser: string) {
  stopSync();
  userId = forUser;
  const unsubscribeReconnect = onReconnect(() => kickSync(true));
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") kickSync(true);
  });
  teardown = () => {
    unsubscribeReconnect();
    appState.remove();
  };
  kickSync();
  return stopSync;
}

export function stopSync() {
  teardown?.();
  teardown = null;
  userId = null;
  skipBackoff = false;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Give a failed item another chance (user tapped "Réessayer"). */
export async function retryFailed(forUser: string, id: string) {
  await outbox.update(forUser, id, { status: "pending", nextAttemptAt: 0 });
  kickSync();
}

/** Called after each item reaches the server (refresh caches, Health, …). */
export function onItemSynced(listener: (item: OutboxItem, response: unknown) => void) {
  syncedListeners.add(listener);
  return () => {
    syncedListeners.delete(listener);
  };
}
