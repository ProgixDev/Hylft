import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import * as Crypto from "expo-crypto";
/* eslint-disable import/no-named-as-default-member */
import i18n from "i18next";
import { Alert, AppState } from "react-native";
import { Routine } from "../data/mockData";
import {
  clearActiveWorkout,
  elapsedSeconds,
  loadActiveWorkout,
  NEW_TIMING,
  pauseTiming,
  resumeTiming,
  saveActiveWorkout,
  STALE_SESSION_MS,
  type StoredActiveWorkout,
  type WorkoutTiming,
} from "../services/activeWorkoutStore";
import { prefetchExerciseGifs, routineGifUrls } from "../services/exerciseMedia";
import { outbox } from "../services/outbox";
import { kickSync, onItemSynced } from "../services/syncEngine";
import { estimateCaloriesBurned } from "../utils/calorieEstimator";
import { toLocalDateKey } from "../utils/dateFormatter";
import {
  dismissWorkoutNotification,
  showWorkoutNotification,
} from "../services/workoutNotification";
import { useAuth } from "./AuthContext";
import { useHealth } from "./HealthContext";

export interface ExerciseSet {
  id: string;
  setNumber: number;
  previousKg?: number;
  previousReps?: number;
  kg: string;
  reps: string;
  isCompleted: boolean;
  /** True when kg/reps were auto-copied from the previous validated set */
  isPreFilled?: boolean;
}

/** Exercise entry within a workout session */
export interface WorkoutExerciseEntry {
  id: string;
  exerciseId: number;
  name: string;
  muscles: { id: number; name: string; name_en: string }[];
  equipment: { id: number; name: string }[];
  sets: ExerciseSet[];
  notes?: string;
  addedAt: number;
}

interface ActiveWorkout {
  id: string;
  /**
   * Server row id for this session (UUID), fixed when the session starts:
   * saving the same session twice can never create two workouts.
   */
  clientId?: string;
  duration: number;
  volume: number;
  sets: number;
  exercises: WorkoutExerciseEntry[];
}

/** A single set inside the Hevy-style guided player. */
export interface PlayerSet {
  id: string;
  kg: string;
  reps: string;
  isWarmup: boolean;
  isCompleted: boolean;
  /** Last time the user trained this set, for the PREVIOUS column. */
  previousKg?: number;
  previousReps?: number;
  /** True when kg/reps were auto-copied from the previous validated set */
  isPreFilled?: boolean;
}

/** Per-exercise state inside the Hevy-style guided player. */
export interface GuidedPlayerExercise {
  id: string;
  name: string;
  gifUrl?: string;
  bodyPart?: string;
  target?: string;
  equipment?: string;
  /** Target rep range string (e.g. "10-12"). */
  targetReps?: string;
  /** User notes — persisted with the workout. */
  notes: string;
  /** Per-exercise rest, in seconds — persisted with the workout. */
  restSeconds: number;
  sets: PlayerSet[];
}

export interface GuidedPlayerState {
  routineId: string;
  routineName: string;
  exercises: GuidedPlayerExercise[];
  /** When the active rest timer ends (epoch ms). */
  restEndsAt?: number;
  /** Exercise id that started the active rest timer. */
  restExerciseId?: string;
  /** Total seconds of the current rest period (for ring progress). */
  restTotalSeconds?: number;
}

interface ActiveWorkoutContextType {
  activeWorkout: ActiveWorkout | null;
  isPaused: boolean;
  startWorkout: (workout: ActiveWorkout) => void;
  updateWorkout: (updates: Partial<ActiveWorkout>) => void;
  discardWorkout: () => void;
  pauseWorkout: () => void;
  resumeWorkout: () => void;
  togglePause: () => void;
  /**
   * Store the finished free workout in the outbox (sent when online).
   * Rejects if it could not be stored; the session is then left untouched.
   * Does not end the session: call discardWorkout() after the summary.
   */
  saveWorkout: (name?: string) => Promise<void>;
  addExerciseToWorkout: (exercise: any) => void;
  removeExerciseFromWorkout: (exerciseEntryId: string) => void;
  updateExerciseEntry: (
    exerciseEntryId: string,
    updates: Partial<WorkoutExerciseEntry>,
  ) => void;
  addSetToExercise: (exerciseEntryId: string) => void;
  updateSet: (
    exerciseEntryId: string,
    setId: string,
    updates: Partial<ExerciseSet>,
  ) => void;
  removeSet: (exerciseEntryId: string, setId: string) => void;
  reorderExercise: (fromIndex: number, toIndex: number) => void;
  isExpanded: boolean;
  setIsExpanded: (expanded: boolean) => void;
  // ── Guided routine player ───────────────────────────────────────────
  guidedPlayer: GuidedPlayerState | null;
  startGuidedRoutine: (routine: Routine) => void;
  updateGuidedExercise: (
    exerciseId: string,
    updates: Partial<GuidedPlayerExercise>,
  ) => void;
  updatePlayerSet: (
    exerciseId: string,
    setId: string,
    updates: Partial<PlayerSet>,
  ) => void;
  addPlayerSet: (exerciseId: string) => void;
  removePlayerSet: (exerciseId: string, setId: string) => void;
  togglePlayerSetWarmup: (exerciseId: string, setId: string) => void;
  togglePlayerSetCompleted: (exerciseId: string, setId: string) => void;
  startPlayerRest: (exerciseId: string, seconds?: number) => void;
  stopPlayerRest: () => void;
  adjustPlayerRest: (deltaSeconds: number) => void;
  restTimerMinimized: boolean;
  setRestTimerMinimized: (minimized: boolean) => void;
  endGuidedRoutine: (save: boolean) => Promise<void>;
}

const ActiveWorkoutContext = createContext<
  ActiveWorkoutContextType | undefined
>(undefined);

export const useActiveWorkout = () => {
  const context = useContext(ActiveWorkoutContext);
  if (!context) {
    throw new Error(
      "useActiveWorkout must be used within ActiveWorkoutProvider",
    );
  }
  return context;
};

interface ActiveWorkoutProviderProps {
  children: ReactNode;
}

export const ActiveWorkoutProvider: React.FC<ActiveWorkoutProviderProps> = ({
  children,
}) => {
  const { user, userProfile } = useAuth();
  const userId = user?.id;
  const { refreshToday: refreshHealthToday } = useHealth();
  const [activeWorkout, setActiveWorkout] = useState<ActiveWorkout | null>(
    null,
  );
  const [isExpanded, setIsExpanded] = useState(false);
  const [isPaused, setIsPaused] = useState(true); // starts paused — user presses play
  const [guidedPlayer, setGuidedPlayer] = useState<GuidedPlayerState | null>(
    null,
  );
  const [restTimerMinimized, setRestTimerMinimized] = useState(false);
  const startTimeRef = useRef<number>(0);
  const timingRef = useRef<WorkoutTiming>(NEW_TIMING);
  const hasWorkout = activeWorkout !== null;

  // ── Timer (wall clock) ───────────────────────────────────────────────
  // Duration is derived from timestamps, not counted per tick, so it stays
  // right while the app is in background or after it was killed. The
  // interval only refreshes the displayed value.
  useEffect(() => {
    if (!hasWorkout) return;
    if (isPaused) {
      timingRef.current = pauseTiming(timingRef.current);
      return;
    }
    timingRef.current = resumeTiming(timingRef.current);
    const id = setInterval(() => {
      setActiveWorkout((prev) => {
        if (!prev) return prev;
        const duration = elapsedSeconds(timingRef.current);
        return duration === prev.duration ? prev : { ...prev, duration };
      });
    }, 1000);
    return () => clearInterval(id);
  }, [hasWorkout, isPaused]);

  // ── Keep the session on the phone (survives the app being killed) ────
  const restoredForRef = useRef<string | null>(null);
  const lastSavedRef = useRef("");
  const pendingSaveRef = useRef<{
    signature: string;
    data: Omit<StoredActiveWorkout<ActiveWorkout, GuidedPlayerState>, "version" | "savedAt">;
  } | null>(null);

  useEffect(() => {
    // Wait for the restore below, or we would erase the saved session
    if (!userId || restoredForRef.current !== userId) return;

    if (!activeWorkout) {
      pendingSaveRef.current = null;
      if (lastSavedRef.current) {
        lastSavedRef.current = "";
        void clearActiveWorkout(userId);
      }
      return;
    }

    const data = {
      // duration is derived from timing; leaving it out avoids a write per tick
      activeWorkout: { ...activeWorkout, duration: 0 },
      guidedPlayer,
      isPaused,
      timing: timingRef.current,
      startTime: startTimeRef.current,
    };
    const signature = JSON.stringify(data);
    if (signature === lastSavedRef.current) return;
    pendingSaveRef.current = { signature, data };

    const timer = setTimeout(() => {
      lastSavedRef.current = signature;
      pendingSaveRef.current = null;
      void saveActiveWorkout(userId, data);
    }, 500);
    return () => clearTimeout(timer);
  }, [userId, activeWorkout, guidedPlayer, isPaused]);

  // Going to background may be the last chance before the OS kills the app
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const pending = pendingSaveRef.current;
      if (state === "active" || !pending || !userId) return;
      lastSavedRef.current = pending.signature;
      pendingSaveRef.current = null;
      void saveActiveWorkout(userId, pending.data);
    });
    return () => sub.remove();
  }, [userId]);

  // Reopen a session that was in progress when the app was killed
  const activeWorkoutRef = useRef<ActiveWorkout | null>(null);
  useEffect(() => {
    activeWorkoutRef.current = activeWorkout;
  }, [activeWorkout]);

  useEffect(() => {
    if (!userId) {
      restoredForRef.current = null;
      return;
    }
    let cancelled = false;
    loadActiveWorkout<ActiveWorkout, GuidedPlayerState>(userId).then((stored) => {
      if (cancelled) return;
      restoredForRef.current = userId;
      // Nothing saved, or the user already started something new
      if (!stored || activeWorkoutRef.current) return;

      // frozen: the session was left open for a very long time, so stop the
      // clock where it was last touched instead of counting those hours
      const resume = (frozen: boolean) => {
        const timing = frozen
          ? pauseTiming(stored.timing, stored.savedAt)
          : stored.timing;
        timingRef.current = timing;
        startTimeRef.current = stored.startTime;
        // A rest that ended while the app was closed must not ring now
        const player = stored.guidedPlayer;
        const restIsOver = !!player?.restEndsAt && player.restEndsAt <= Date.now();
        setGuidedPlayer(
          player && restIsOver
            ? { ...player, restEndsAt: undefined, restExerciseId: undefined }
            : player,
        );
        setIsPaused(frozen || stored.isPaused);
        setIsExpanded(false);
        setActiveWorkout({
          ...stored.activeWorkout,
          duration: elapsedSeconds(timing),
        });
      };

      if (Date.now() - stored.savedAt > STALE_SESSION_MS) {
        // i18n.t at call time, never useTranslation() here: this provider
        // renders before translations are loaded (see I18nContext). This can
        // also run before they are ready, so wait for them.
        const ask = () => {
          const tr = (key: string) => i18n.t(key);
          Alert.alert(tr("workout.resumeTitle"), tr("workout.resumeMessage"), [
            {
              text: tr("workout.resumeDiscard"),
              style: "destructive",
              onPress: () => void clearActiveWorkout(userId),
            },
            { text: tr("workout.resumeContinue"), onPress: () => resume(true) },
          ]);
        };
        if (i18n.isInitialized) ask();
        else i18n.on("initialized", ask);
      } else {
        resume(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // ── Persistent workout notification ────────────────────────────────
  useEffect(() => {
    if (!guidedPlayer) {
      dismissWorkoutNotification().catch(() => {});
      return;
    }
    // Find current exercise (first with uncompleted sets, or last)
    const currentEx =
      guidedPlayer.exercises.find((ex) =>
        ex.sets.some((s) => !s.isCompleted),
      ) ?? guidedPlayer.exercises[guidedPlayer.exercises.length - 1];
    if (!currentEx) return;

    const completedCount = currentEx.sets.filter((s) => s.isCompleted).length;
    const totalSets = currentEx.sets.length;
    const currentSetNum = Math.max(1, completedCount);
    const lastDone = [...currentEx.sets].reverse().find((s) => s.isCompleted);
    const displaySet = lastDone ?? currentEx.sets[0];
    const kgLabel = displaySet?.kg ? `${parseFloat(displaySet.kg)} kg` : "";
    const repsLabel = displaySet?.reps ? `x ${displaySet.reps}` : "";
    const detail = [kgLabel, repsLabel].filter(Boolean).join(" ");

    const setLabel = `Série ${currentSetNum}/${totalSets}${detail ? ` - ${detail} répétitions` : ""}`;

    console.log("[WorkoutNotif] Showing:", currentEx.name, setLabel);
    showWorkoutNotification({
      exerciseName: currentEx.name,
      setLabel,
      routineName: guidedPlayer.routineName,
    }).catch((e) => console.warn("[WorkoutNotif] Failed:", e));
  }, [guidedPlayer]);

  const startWorkout = useCallback((workout: ActiveWorkout) => {
    const workoutWithExercises = {
      ...workout,
      clientId: workout.clientId ?? Crypto.randomUUID(),
      exercises: workout.exercises || [],
    };
    timingRef.current = NEW_TIMING; // paused until user presses play
    setActiveWorkout(workoutWithExercises);
    setIsExpanded(true);
    setIsPaused(true); // paused until user presses play
    startTimeRef.current = Date.now();
  }, []);

  const updateWorkout = useCallback((updates: Partial<ActiveWorkout>) => {
    setActiveWorkout((prev) => {
      if (!prev) return prev;
      return { ...prev, ...updates };
    });
  }, []);

  const discardWorkout = useCallback(() => {
    timingRef.current = NEW_TIMING;
    setActiveWorkout(null);
    setIsExpanded(false);
    setIsPaused(false);
  }, []);

  const pauseWorkout = useCallback(() => setIsPaused(true), []);
  const resumeWorkout = useCallback(() => setIsPaused(false), []);
  const togglePause = useCallback(() => setIsPaused((p) => !p), []);

  // ── Save workout (outbox: on disk first, sent when online) ───────────
  const enqueueWorkout = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!userId) throw new Error("Not signed in");
      await outbox.enqueue(userId, {
        id: payload.id as string,
        type: "workout.create",
        payload,
      });
      kickSync();
    },
    [userId],
  );

  // Health / today's totals follow once a workout reaches the server
  useEffect(
    () =>
      onItemSynced((item) => {
        if (item.type === "workout.create") void refreshHealthToday();
      }),
    [refreshHealthToday],
  );

  const saveWorkout = useCallback(async (name?: string) => {
    if (!activeWorkout) return;

    const totalVolume = activeWorkout.exercises.reduce((vol, ex) => {
      return vol + ex.sets
        .filter((s) => s.isCompleted)
        .reduce((sv, s) => sv + (parseFloat(s.kg) || 0) * (parseFloat(s.reps) || 0), 0);
    }, 0);

    const completedSets = activeWorkout.exercises.reduce(
      (count, ex) => count + ex.sets.filter((s) => s.isCompleted).length,
      0,
    );

    const calories = estimateCaloriesBurned({
      workoutType: "strength",
      durationSeconds: activeWorkout.duration,
      weightKg: userProfile?.weight_kg ?? null,
    });

    const totalSets = activeWorkout.exercises.reduce(
      (count, ex) => count + ex.sets.length,
      0,
    );

    const end = new Date();
    await enqueueWorkout({
      id: activeWorkout.clientId ?? Crypto.randomUUID(),
      name: name || "Workout",
      workout_type: "strength",
      date: toLocalDateKey(end),
      start_time: new Date(end.getTime() - activeWorkout.duration * 1000).toISOString(),
      end_time: end.toISOString(),
      duration_minutes: Math.round(activeWorkout.duration / 60),
      calories_burned: calories,
      source: "manual",
      total_volume_kg: Number(totalVolume.toFixed(2)),
      total_sets: totalSets,
      completed_sets: completedSets,
      exercise_count: activeWorkout.exercises.length,
      exercises: activeWorkout.exercises.map((ex) => ({
        name: ex.name,
        exercise_id: ex.exerciseId ?? null,
        gif_url: (ex as any).gifUrl ?? null,
        sets: ex.sets.map((s) => ({
          kg: s.kg,
          reps: s.reps,
          completed: s.isCompleted,
        })),
      })),
      notes: `Volume: ${Math.round(totalVolume)}kg | Sets: ${completedSets}`,
    });
  }, [activeWorkout, userProfile, enqueueWorkout]);

  // ── Exercise/set management ──────────────────────────────────────────
  const addExerciseToWorkout = useCallback((exercise: any) => {
    // Add to guided player if active
    setGuidedPlayer((prev) => {
      if (!prev) return prev;
      const newExercise: GuidedPlayerExercise = {
        id: exercise.id,
        name: exercise.name,
        gifUrl: exercise.gifUrl,
        bodyPart: exercise.bodyPart,
        target: exercise.target,
        equipment: exercise.equipment,
        targetReps: "8-12",
        notes: "",
        restSeconds: 90,
        sets: [
          {
            id: `${Date.now()}-${Math.random()}`,
            kg: "",
            reps: "",
            isWarmup: false,
            isCompleted: false,
          },
          {
            id: `${Date.now()}-${Math.random()}-2`,
            kg: "",
            reps: "",
            isWarmup: false,
            isCompleted: false,
          },
          {
            id: `${Date.now()}-${Math.random()}-3`,
            kg: "",
            reps: "",
            isWarmup: false,
            isCompleted: false,
          },
        ],
      };
      return { ...prev, exercises: [...prev.exercises, newExercise] };
    });

    setActiveWorkout((prev) => {
      if (!prev) return prev;

      const initialSet: ExerciseSet = {
        id: `${Date.now()}-${Math.random()}`,
        setNumber: 1,
        kg: "",
        reps: "",
        isCompleted: false,
      };

      const entry: WorkoutExerciseEntry = {
        id: `${Date.now()}-${Math.random()}`,
        exerciseId: exercise.id,
        name: exercise.name,
        muscles: exercise.muscles || [],
        equipment: exercise.equipment || [],
        sets: [initialSet],
        addedAt: Date.now(),
      };

      return {
        ...prev,
        exercises: [...prev.exercises, entry],
        sets: prev.sets + 1,
      };
    });
  }, []);

  const addSetToExercise = useCallback((exerciseEntryId: string) => {
    setActiveWorkout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exercises: prev.exercises.map((ex) => {
          if (ex.id !== exerciseEntryId) return ex;
          const lastSet = ex.sets[ex.sets.length - 1];
          const newSet: ExerciseSet = {
            id: `${Date.now()}-${Math.random()}`,
            setNumber: ex.sets.length + 1,
            previousKg: lastSet?.isCompleted
              ? parseFloat(lastSet.kg) || undefined
              : lastSet?.previousKg,
            previousReps: lastSet?.isCompleted
              ? parseFloat(lastSet.reps) || undefined
              : lastSet?.previousReps,
            kg: lastSet?.kg || "",
            reps: lastSet?.reps || "",
            isCompleted: false,
          };
          return { ...ex, sets: [...ex.sets, newSet] };
        }),
      };
    });
  }, []);

  const updateSet = useCallback(
    (exerciseEntryId: string, setId: string, updates: Partial<ExerciseSet>) => {
      setActiveWorkout((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          exercises: prev.exercises.map((ex) => {
            if (ex.id !== exerciseEntryId) return ex;
            return {
              ...ex,
              sets: ex.sets.map((s) => {
                if (s.id !== setId) return s;
                // Clear pre-filled flag when user manually edits kg/reps
                const clearPreFill =
                  s.isPreFilled && ("kg" in updates || "reps" in updates);
                return {
                  ...s,
                  ...updates,
                  ...(clearPreFill ? { isPreFilled: false } : {}),
                };
              }),
            };
          }),
        };
      });
    },
    [],
  );

  const removeSet = useCallback((exerciseEntryId: string, setId: string) => {
    setActiveWorkout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exercises: prev.exercises.map((ex) => {
          if (ex.id !== exerciseEntryId) return ex;
          const filtered = ex.sets.filter((s) => s.id !== setId);
          return {
            ...ex,
            sets: filtered.map((s, i) => ({ ...s, setNumber: i + 1 })),
          };
        }),
      };
    });
  }, []);

  const reorderExercise = useCallback((fromIndex: number, toIndex: number) => {
    setActiveWorkout((prev) => {
      if (!prev) return prev;
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.exercises.length ||
        toIndex >= prev.exercises.length
      )
        return prev;
      const exercises = [...prev.exercises];
      const [removed] = exercises.splice(fromIndex, 1);
      exercises.splice(toIndex, 0, removed);
      return { ...prev, exercises };
    });
  }, []);

  const removeExerciseFromWorkout = useCallback((exerciseEntryId: string) => {
    setActiveWorkout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exercises: prev.exercises.filter((ex) => ex.id !== exerciseEntryId),
        sets: Math.max(0, prev.sets - 1),
      };
    });
  }, []);

  const updateExerciseEntry = useCallback(
    (exerciseEntryId: string, updates: Partial<WorkoutExerciseEntry>) => {
      setActiveWorkout((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          exercises: prev.exercises.map((ex) =>
            ex.id === exerciseEntryId ? { ...ex, ...updates } : ex,
          ),
        };
      });
    },
    [],
  );

  // ── Guided routine player ──────────────────────────────────────────
  const buildPlayerExercises = useCallback(
    (routine: Routine): GuidedPlayerExercise[] => {
      return routine.exercises.map((ex) => {
        const sets: PlayerSet[] = Array.from({ length: Math.max(1, ex.sets) }).map(
          (_, i) => {
            const target = ex.setTargets?.[i];
            const kgValue = target?.targetKg ?? ex.targetWeight ?? 0;
            const repsValue = target?.targetReps ?? ex.reps ?? "";
            return {
              id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
              kg: kgValue > 0 ? String(kgValue) : "",
              reps: repsValue ? String(repsValue) : "",
              isWarmup: false,
              isCompleted: false,
            };
          },
        );
        return {
          id: ex.id,
          name: ex.name,
          gifUrl: ex.gifUrl,
          bodyPart: ex.bodyPart,
          target: ex.target,
          equipment: ex.equipment,
          targetReps: ex.reps,
          notes: ex.notes ?? "",
          restSeconds: ex.restTime ?? 60,
          sets,
        };
      });
    },
    [],
  );

  const startGuidedRoutine = useCallback(
    (routine: Routine) => {
      setGuidedPlayer({
        routineId: routine.id,
        routineName: routine.name,
        exercises: buildPlayerExercises(routine),
      });
      // Starting it now: make sure its GIFs are on the phone, on any connection
      void prefetchExerciseGifs(routineGifUrls(routine.exercises));
      const workoutId = `workout-${Date.now()}`;
      setActiveWorkout({
        id: workoutId,
        clientId: Crypto.randomUUID(),
        duration: 0,
        volume: 0,
        sets: 0,
        exercises: [],
      });
      setIsExpanded(false);
      setIsPaused(false);
      startTimeRef.current = Date.now();
      timingRef.current = resumeTiming(NEW_TIMING); // guided player runs at once
    },
    [buildPlayerExercises],
  );

  const updateGuidedExercise = useCallback(
    (exerciseId: string, updates: Partial<GuidedPlayerExercise>) => {
      setGuidedPlayer((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          exercises: prev.exercises.map((ex) =>
            ex.id === exerciseId ? { ...ex, ...updates } : ex,
          ),
        };
      });
    },
    [],
  );

  const updatePlayerSet = useCallback(
    (exerciseId: string, setId: string, updates: Partial<PlayerSet>) => {
      setGuidedPlayer((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          exercises: prev.exercises.map((ex) => {
            if (ex.id !== exerciseId) return ex;
            return {
              ...ex,
              sets: ex.sets.map((s) => {
                if (s.id !== setId) return s;
                // Clear pre-filled flag when user manually edits kg/reps
                const clearPreFill =
                  s.isPreFilled && ("kg" in updates || "reps" in updates);
                return {
                  ...s,
                  ...updates,
                  ...(clearPreFill ? { isPreFilled: false } : {}),
                };
              }),
            };
          }),
        };
      });
    },
    [],
  );

  const addPlayerSet = useCallback((exerciseId: string) => {
    setGuidedPlayer((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exercises: prev.exercises.map((ex) => {
          if (ex.id !== exerciseId) return ex;
          const last = ex.sets[ex.sets.length - 1];
          const newSet: PlayerSet = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            kg: last?.kg ?? "",
            reps: last?.reps ?? "",
            isWarmup: false,
            isCompleted: false,
          };
          return { ...ex, sets: [...ex.sets, newSet] };
        }),
      };
    });
  }, []);

  const removePlayerSet = useCallback((exerciseId: string, setId: string) => {
    setGuidedPlayer((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exercises: prev.exercises.map((ex) => {
          if (ex.id !== exerciseId) return ex;
          return { ...ex, sets: ex.sets.filter((s) => s.id !== setId) };
        }),
      };
    });
  }, []);

  const togglePlayerSetWarmup = useCallback(
    (exerciseId: string, setId: string) => {
      setGuidedPlayer((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          exercises: prev.exercises.map((ex) => {
            if (ex.id !== exerciseId) return ex;
            return {
              ...ex,
              sets: ex.sets.map((s) =>
                s.id === setId ? { ...s, isWarmup: !s.isWarmup } : s,
              ),
            };
          }),
        };
      });
    },
    [],
  );

  const startPlayerRest = useCallback(
    (exerciseId: string, secondsOverride?: number) => {
      setRestTimerMinimized(false);
      setGuidedPlayer((prev) => {
        if (!prev) return prev;
        const ex = prev.exercises.find((e) => e.id === exerciseId);
        const seconds = secondsOverride ?? ex?.restSeconds ?? 60;
        if (seconds <= 0) return prev;
        return {
          ...prev,
          restEndsAt: Date.now() + seconds * 1000,
          restExerciseId: exerciseId,
          restTotalSeconds: seconds,
        };
      });
    },
    [],
  );

  const adjustPlayerRest = useCallback((deltaSeconds: number) => {
    setGuidedPlayer((prev) => {
      if (!prev?.restEndsAt) return prev;
      const newEndsAt = Math.max(
        Date.now() + 1000,
        prev.restEndsAt + deltaSeconds * 1000,
      );
      const actualDelta = (newEndsAt - prev.restEndsAt) / 1000;
      const newTotalSeconds = Math.max(1, (prev.restTotalSeconds ?? 60) + actualDelta);
      return { ...prev, restEndsAt: newEndsAt, restTotalSeconds: newTotalSeconds };
    });
  }, []);

  const stopPlayerRest = useCallback(() => {
    setGuidedPlayer((prev) => {
      if (!prev) return prev;
      const { restEndsAt: _r, restExerciseId: _e, ...rest } = prev;
      return { ...rest };
    });
  }, []);

  const togglePlayerSetCompleted = useCallback(
    (exerciseId: string, setId: string) => {
      let shouldStartRest = false;
      let restSeconds = 0;

      setGuidedPlayer((prev) => {
        if (!prev) return prev;
        const updated = {
          ...prev,
          exercises: prev.exercises.map((ex) => {
            if (ex.id !== exerciseId) return ex;
            const toggledSets = ex.sets.map((s) => {
              if (s.id !== setId) return s;
              return { ...s, isCompleted: !s.isCompleted, isPreFilled: false };
            });
            const justCompleted = toggledSets.find((s) => s.id === setId)?.isCompleted ?? false;
            // Pre-fill next uncompleted set when completing
            if (justCompleted) {
              const idx = toggledSets.findIndex((s) => s.id === setId);
              const completedSet = toggledSets[idx];
              if (completedSet && idx < toggledSets.length - 1) {
                const next = toggledSets[idx + 1];
                if (!next.isCompleted) {
                  toggledSets[idx + 1] = {
                    ...next,
                    kg: completedSet.kg,
                    reps: completedSet.reps,
                    isPreFilled: true,
                  };
                }
              }
              shouldStartRest = true;
              restSeconds = ex.restSeconds;
            }
            return { ...ex, sets: toggledSets };
          }),
        };
        // Start rest timer inline to avoid race condition
        if (shouldStartRest && restSeconds > 0) {
          updated.restEndsAt = Date.now() + restSeconds * 1000;
          updated.restExerciseId = exerciseId;
          updated.restTotalSeconds = restSeconds;
        }
        return updated;
      });

      if (shouldStartRest) {
        setRestTimerMinimized(false);
      }
    },
    [],
  );

  const endGuidedRoutine = useCallback(
    async (save: boolean) => {
      const player = guidedPlayer;
      if (!player) return;

      const completedFlat = player.exercises.flatMap((ex) =>
        ex.sets
          .filter((s) => s.isCompleted)
          .map((s) => ({
            exerciseId: ex.id,
            kg: parseFloat(s.kg) || 0,
            reps: parseInt(s.reps, 10) || 0,
            isWarmup: s.isWarmup,
          })),
      );

      if (save && completedFlat.length > 0 && activeWorkout) {
        const totalVolume = completedFlat.reduce(
          (sum, s) => sum + (s.isWarmup ? 0 : s.kg * s.reps),
          0,
        );
        const end = new Date();
        const calories = estimateCaloriesBurned({
          workoutType: "routine",
          durationSeconds: activeWorkout.duration,
          weightKg: userProfile?.weight_kg ?? null,
        });
        const totalSets = player.exercises.reduce(
          (count, ex) => count + ex.sets.length,
          0,
        );

        // Throws if it cannot be stored: the session stays open, nothing lost.
        // The server counts the routine as completed with this workout.
        await enqueueWorkout({
          id: activeWorkout.clientId ?? Crypto.randomUUID(),
          name: player.routineName,
          workout_type: "strength",
          date: toLocalDateKey(end),
          start_time: new Date(startTimeRef.current).toISOString(),
          end_time: end.toISOString(),
          duration_minutes: Math.round(activeWorkout.duration / 60),
          calories_burned: calories,
          source: "routine",
          routine_id: player.routineId,
          total_volume_kg: Number(totalVolume.toFixed(2)),
          total_sets: totalSets,
          completed_sets: completedFlat.length,
          exercise_count: player.exercises.length,
          exercises: player.exercises.map((ex) => ({
            name: ex.name,
            exercise_id: ex.id ?? null,
            gif_url: ex.gifUrl ?? null,
            notes: ex.notes || undefined,
            rest_seconds: ex.restSeconds,
            sets: ex.sets
              .filter((s) => s.isCompleted)
              .map((s) => ({
                kg: s.kg,
                reps: s.reps,
                completed: true,
                is_warmup: s.isWarmup,
              })),
          })),
          notes: `Routine: ${player.routineName} | Volume: ${Math.round(totalVolume)}kg | Sets: ${completedFlat.length}`,
        });
      }

      setGuidedPlayer(null);
      setActiveWorkout(null);
      setIsExpanded(false);
      setIsPaused(false);
    },
    [guidedPlayer, activeWorkout, userProfile, enqueueWorkout],
  );

  return (
    <ActiveWorkoutContext.Provider
      value={{
        activeWorkout,
        isPaused,
        startWorkout,
        updateWorkout,
        discardWorkout,
        pauseWorkout,
        resumeWorkout,
        togglePause,
        saveWorkout,
        addExerciseToWorkout,
        removeExerciseFromWorkout,
        updateExerciseEntry,
        addSetToExercise,
        updateSet,
        removeSet,
        reorderExercise,
        isExpanded,
        setIsExpanded,
        guidedPlayer,
        startGuidedRoutine,
        updateGuidedExercise,
        updatePlayerSet,
        addPlayerSet,
        removePlayerSet,
        togglePlayerSetWarmup,
        togglePlayerSetCompleted,
        startPlayerRest,
        stopPlayerRest,
        adjustPlayerRest,
        restTimerMinimized,
        setRestTimerMinimized,
        endGuidedRoutine,
      }}
    >
      {children}
    </ActiveWorkoutContext.Provider>
  );
};
