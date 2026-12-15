import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  clearActiveWorkout,
  elapsedSeconds,
  loadActiveWorkout,
  NEW_TIMING,
  pauseTiming,
  resumeTiming,
  saveActiveWorkout,
} from "../activeWorkoutStore";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const MIN = 60_000;

describe("wall-clock timing", () => {
  it("counts only running periods", () => {
    let t = resumeTiming(NEW_TIMING, 0);
    t = pauseTiming(t, 10 * MIN); // ran 10 min
    expect(elapsedSeconds(t, 30 * MIN)).toBe(600); // paused 20 min: not counted
    t = resumeTiming(t, 30 * MIN);
    expect(elapsedSeconds(t, 35 * MIN)).toBe(900);
  });

  it("keeps counting while the app is in background (no ticks needed)", () => {
    const t = resumeTiming(NEW_TIMING, 0);
    // phone locked 20 minutes: no interval ran, time is still right
    expect(elapsedSeconds(t, 20 * MIN)).toBe(1200);
  });

  it("pause and resume are idempotent", () => {
    const running = resumeTiming(NEW_TIMING, 1000);
    expect(resumeTiming(running, 5000)).toBe(running);
    const paused = pauseTiming(running, 3000);
    expect(pauseTiming(paused, 9000)).toBe(paused);
    expect(elapsedSeconds(paused, 99_000)).toBe(2);
  });

  it("never goes negative if the clock moves back", () => {
    const t = resumeTiming(NEW_TIMING, 10_000);
    expect(elapsedSeconds(t, 5_000)).toBe(0);
  });
});

describe("persistence", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  const snapshot = {
    activeWorkout: { id: "w1", clientId: "uuid-1", duration: 0, exercises: [] },
    guidedPlayer: null,
    isPaused: false,
    timing: { elapsedBeforeMs: 0, runningSince: 1000 },
    startTime: 1000,
  };

  it("round-trips per user", async () => {
    await saveActiveWorkout("u1", snapshot);
    const loaded = await loadActiveWorkout("u1");
    expect(loaded).toMatchObject(snapshot);
    expect(loaded?.savedAt).toBeGreaterThan(0);
    expect(await loadActiveWorkout("u2")).toBeNull();
  });

  it("clears", async () => {
    await saveActiveWorkout("u1", snapshot);
    await clearActiveWorkout("u1");
    expect(await loadActiveWorkout("u1")).toBeNull();
  });

  it("ignores unreadable or other-version data", async () => {
    await AsyncStorage.setItem("@hylift_active_workout_v1:u1", "{broken");
    expect(await loadActiveWorkout("u1")).toBeNull();
    await AsyncStorage.setItem(
      "@hylift_active_workout_v1:u1",
      JSON.stringify({ ...snapshot, version: 99 }),
    );
    expect(await loadActiveWorkout("u1")).toBeNull();
  });
});
