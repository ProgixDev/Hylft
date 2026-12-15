import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { api } from "../../services/api";
import type { PRMap } from "../../utils/personalRecords";

/**
 * All-time records for a set of exercises. Kept on the phone so the workout
 * player can still detect a new record without network (last known values).
 */
export function useExercisePRs(names: string[]) {
  const { user } = useAuth();
  const sorted = useMemo(() => [...new Set(names)].sort(), [names]);
  return useQuery({
    queryKey: ["exercisePRs", user?.id, sorted],
    queryFn: () => api.getExercisePRs(sorted) as Promise<PRMap>,
    enabled: !!user?.id && sorted.length > 0,
    meta: { persist: true },
  });
}
