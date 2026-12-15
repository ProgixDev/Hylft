import { useMemo } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useOutboxItems } from "../services/outbox";
import { toPendingWorkoutRows } from "../utils/pendingWorkouts";

/** Workouts finished on this phone and not on the server yet. */
export function usePendingWorkouts() {
  const { user } = useAuth();
  const items = useOutboxItems(user?.id, "workout.create");
  return useMemo(() => toPendingWorkoutRows(items), [items]);
}
