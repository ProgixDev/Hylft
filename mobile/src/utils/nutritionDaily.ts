import type { OutboxItem } from "../services/outbox";

/** A day's water / weight / notes, as shown on the nutrition tab. */
export type DailyValues = {
  waterMl: number;
  weightKg: number | null;
  notes: string[];
};

/** Fields of PUT /nutrition/daily waiting on the phone for one day. */
export type PendingDaily = { water_ml?: unknown; weight_kg?: unknown; notes?: unknown };

/** Outbox id of the day's pending water / weight / notes (one item per day). */
export const dailyOutboxId = (date: string) => `daily:${date}`;

export function pendingDailyFor(items: OutboxItem[], date: string): PendingDaily | null {
  const item = items.find(
    (i) => i.type === "daily.upsert" && i.id === dailyOutboxId(date) && i.status === "pending",
  );
  return item ? (item.payload as PendingDaily) : null;
}

/** Notes are stored as a JSON-encoded array of strings. */
function parseNotes(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string") : null;
  } catch {
    return null;
  }
}

/**
 * What the screen must show: the server's values (or their copy on the
 * phone), with the changes made on this phone and not sent yet on top.
 */
export function applyPendingDaily(server: DailyValues, pending: PendingDaily | null): DailyValues {
  if (!pending) return server;
  const next = { ...server };
  if (typeof pending.water_ml === "number") next.waterMl = pending.water_ml;
  if (typeof pending.weight_kg === "number") next.weightKg = pending.weight_kg;
  const notes = parseNotes(pending.notes);
  if (notes) next.notes = notes;
  return next;
}
