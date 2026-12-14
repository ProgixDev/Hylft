import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * The workout in progress, saved on the phone so it survives iOS/Android
 * killing the app mid-session (docs/offline-plan.md §4.2).
 *
 * Timing is wall-clock based: elapsed time is derived from timestamps, never
 * counted by ticks, so it stays right while the app is in background or killed.
 */

export const ACTIVE_WORKOUT_VERSION = 1;

/** Older than this, ask before resuming instead of reopening silently. */
export const STALE_SESSION_MS = 12 * 60 * 60 * 1000;

export type WorkoutTiming = {
  /** Time counted in earlier running periods (ms) */
  elapsedBeforeMs: number;
  /** Epoch ms when the current running period started; null when paused */
  runningSince: number | null;
};

export type StoredActiveWorkout<W, P> = {
  version: number;
  savedAt: number;
  activeWorkout: W;
  guidedPlayer: P | null;
  isPaused: boolean;
  timing: WorkoutTiming;
  /** Epoch ms the session started (start_time sent to the server) */
  startTime: number;
};

export const NEW_TIMING: WorkoutTiming = { elapsedBeforeMs: 0, runningSince: null };

/** Elapsed whole seconds at `now`. */
export function elapsedSeconds(timing: WorkoutTiming, now = Date.now()): number {
  const running = timing.runningSince === null ? 0 : Math.max(0, now - timing.runningSince);
  return Math.floor((timing.elapsedBeforeMs + running) / 1000);
}

export function pauseTiming(timing: WorkoutTiming, now = Date.now()): WorkoutTiming {
  if (timing.runningSince === null) return timing;
  return {
    elapsedBeforeMs: timing.elapsedBeforeMs + Math.max(0, now - timing.runningSince),
    runningSince: null,
  };
}

export function resumeTiming(timing: WorkoutTiming, now = Date.now()): WorkoutTiming {
  if (timing.runningSince !== null) return timing;
  return { ...timing, runningSince: now };
}

const keyFor = (userId: string) => `@hylift_active_workout_v1:${userId}`;

export async function loadActiveWorkout<W, P>(
  userId: string,
): Promise<StoredActiveWorkout<W, P> | null> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredActiveWorkout<W, P>;
    if (parsed?.version !== ACTIVE_WORKOUT_VERSION || !parsed.activeWorkout) return null;
    return parsed;
  } catch (err) {
    console.warn("[activeWorkoutStore] Could not read saved workout", err);
    return null;
  }
}

/** Never throws: a failed save must not break the session in progress. */
export async function saveActiveWorkout<W, P>(
  userId: string,
  data: Omit<StoredActiveWorkout<W, P>, "version" | "savedAt">,
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      keyFor(userId),
      JSON.stringify({ ...data, version: ACTIVE_WORKOUT_VERSION, savedAt: Date.now() }),
    );
  } catch (err) {
    console.warn("[activeWorkoutStore] Could not save workout in progress", err);
  }
}

export async function clearActiveWorkout(userId: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(keyFor(userId));
  } catch (err) {
    console.warn("[activeWorkoutStore] Could not clear saved workout", err);
  }
}
