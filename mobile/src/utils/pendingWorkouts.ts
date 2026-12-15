import type { OutboxItem } from "../services/outbox";

/** A workout still waiting on the phone, shaped like a server workout row. */
export type PendingWorkoutRow = Record<string, unknown> & {
  id: string;
  date: string;
  created_at: string;
  syncState: "pending" | "failed";
};

export function toPendingWorkoutRows(items: OutboxItem[]): PendingWorkoutRow[] {
  return items
    .filter((item) => item.type === "workout.create")
    .map((item) => ({
      ...item.payload,
      id: item.id,
      date: String(item.payload.date ?? item.createdAt.slice(0, 10)),
      created_at: item.createdAt,
      syncState: item.status,
    }));
}

/**
 * Server workouts plus the pending ones the server does not have yet,
 * optionally limited to a date range (YYYY-MM-DD, both ends included).
 * Counts and totals are then right before the sync, and offline.
 */
export function mergePendingWorkouts<T extends { id: string }>(
  server: T[],
  pending: PendingWorkoutRow[],
  range?: { start: string; end: string },
): (T | PendingWorkoutRow)[] {
  const known = new Set(server.map((w) => w.id));
  const extra = pending.filter(
    (w) =>
      !known.has(w.id) &&
      (!range || (w.date.slice(0, 10) >= range.start && w.date.slice(0, 10) <= range.end)),
  );
  return extra.length > 0 ? [...server, ...extra] : server;
}
