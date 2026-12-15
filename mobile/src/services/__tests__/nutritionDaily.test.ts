import { describe, expect, it } from "@jest/globals";
import type { OutboxItem } from "../outbox";
import { applyPendingDaily, dailyOutboxId, pendingDailyFor } from "../../utils/nutritionDaily";

const SERVER = { waterMl: 500, weightKg: 80, notes: ["old note"] };

const dailyItem = (date: string, payload: object, status: "pending" | "failed" = "pending"): OutboxItem => ({
  id: dailyOutboxId(date),
  userId: "u1",
  type: "daily.upsert",
  payload: { date, ...payload },
  createdAt: `${date}T10:00:00.000Z`,
  attempts: 0,
  nextAttemptAt: 0,
  status,
});

describe("applyPendingDaily", () => {
  it("shows the server values when nothing is waiting", () => {
    expect(applyPendingDaily(SERVER, null)).toBe(SERVER);
  });

  it("puts only the changed fields on top of the server values", () => {
    expect(applyPendingDaily(SERVER, { water_ml: 1250 })).toEqual({
      waterMl: 1250,
      weightKg: 80,
      notes: ["old note"],
    });
    expect(applyPendingDaily(SERVER, { weight_kg: 79.5 }).weightKg).toBe(79.5);
  });

  it("reads notes from their stored JSON form and ignores unreadable ones", () => {
    expect(applyPendingDaily(SERVER, { notes: JSON.stringify(["new", "old note"]) }).notes).toEqual([
      "new",
      "old note",
    ]);
    expect(applyPendingDaily(SERVER, { notes: "{broken" }).notes).toEqual(["old note"]);
  });

  it("allows setting water back to zero", () => {
    expect(applyPendingDaily(SERVER, { water_ml: 0 }).waterMl).toBe(0);
  });
});

describe("pendingDailyFor", () => {
  const items = [
    dailyItem("2026-12-14", { water_ml: 250 }),
    dailyItem("2026-12-15", { water_ml: 750, weight_kg: 80 }),
    dailyItem("2026-12-16", { water_ml: 999 }, "failed"),
  ];

  it("finds the pending values of the requested day only", () => {
    expect(pendingDailyFor(items, "2026-12-15")).toMatchObject({ water_ml: 750, weight_kg: 80 });
    expect(pendingDailyFor(items, "2026-12-13")).toBeNull();
  });

  it("does not show values the server refused", () => {
    expect(pendingDailyFor(items, "2026-12-16")).toBeNull();
  });
});
