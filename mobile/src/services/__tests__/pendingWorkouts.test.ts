import { describe, expect, it } from "@jest/globals";
import type { OutboxItem } from "../outbox";
import { mergePendingWorkouts, toPendingWorkoutRows } from "../../utils/pendingWorkouts";

const item = (id: string, date: string, extra: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  userId: "u1",
  type: "workout.create",
  payload: { id, date, name: `Workout ${id}`, duration_minutes: 45 },
  createdAt: `${date}T18:00:00.000Z`,
  attempts: 0,
  nextAttemptAt: 0,
  status: "pending",
  ...extra,
});

describe("toPendingWorkoutRows", () => {
  it("shapes outbox workouts like server rows and ignores meals", () => {
    const rows = toPendingWorkoutRows([
      item("a", "2026-12-14"),
      { ...item("m", "2026-12-14"), type: "meal.create" },
      item("b", "2026-12-15", { status: "failed" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(rows[0]).toMatchObject({ date: "2026-12-14", duration_minutes: 45, syncState: "pending" });
    expect(rows[1].syncState).toBe("failed");
  });
});

describe("mergePendingWorkouts", () => {
  const pending = toPendingWorkoutRows([item("a", "2026-12-10"), item("b", "2026-12-14")]);

  it("adds pending workouts the server does not have", () => {
    const merged = mergePendingWorkouts([{ id: "s1" }], pending);
    expect(merged.map((w) => w.id)).toEqual(["s1", "a", "b"]);
  });

  it("never counts a workout twice once the server has it", () => {
    const merged = mergePendingWorkouts([{ id: "a" }, { id: "s1" }], pending);
    expect(merged.map((w) => w.id)).toEqual(["a", "s1", "b"]);
  });

  it("keeps only the pending workouts inside the date range", () => {
    const merged = mergePendingWorkouts([], pending, { start: "2026-12-12", end: "2026-12-14" });
    expect(merged.map((w) => w.id)).toEqual(["b"]);
  });

  it("returns the same list when nothing is pending", () => {
    const server = [{ id: "s1" }];
    expect(mergePendingWorkouts(server, [])).toBe(server);
  });
});
