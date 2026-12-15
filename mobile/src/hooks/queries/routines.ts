import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { api } from "../../services/api";
import { prefetchExerciseGifs, routineGifUrls } from "../../services/exerciseMedia";
import type { ApiRoutine } from "../../utils/routineMapper";

// All routine queries are kept on the phone (meta.persist) so a routine can be
// opened and started without network. They share the "routines" prefix:
// invalidating ["routines"] refreshes every one of them.
export const routineKeys = {
  all: ["routines"] as const,
  mine: (userId: string | undefined) => ["routines", "mine", userId] as const,
  admin: ["routines", "admin"] as const,
  detail: (userId: string | undefined, id: string) =>
    ["routines", "detail", userId, id] as const,
};

/** The signed-in user's own routines. */
export function useMyRoutines() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: routineKeys.mine(user?.id),
    queryFn: () => api.getRoutines() as Promise<ApiRoutine[]>,
    enabled: !!user?.id,
    meta: { persist: true },
  });

  // Have the GIFs of the user's routines on the phone before the gym
  // (Wi-Fi only: this can be dozens of files)
  const routines = query.data;
  useEffect(() => {
    if (!routines) return;
    void prefetchExerciseGifs(
      routines.flatMap((r) => routineGifUrls(r.exercises)),
      { wifiOnly: true },
    );
  }, [routines]);

  return query;
}

/** Public programs published from the back office (same for every user). */
export function useAdminRoutines() {
  const { user } = useAuth();
  return useQuery({
    queryKey: routineKeys.admin,
    queryFn: () => api.getAdminRoutines() as Promise<ApiRoutine[]>,
    enabled: !!user?.id,
    meta: { persist: true },
  });
}

/**
 * One routine. Starts from the copy already in the lists above, so a routine
 * the user owns opens offline even if its detail screen was never visited.
 */
export function useRoutine(id: string | undefined) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id;

  const fromLists = () => {
    const mine = queryClient.getQueryState<ApiRoutine[]>(routineKeys.mine(userId));
    const admin = queryClient.getQueryState<ApiRoutine[]>(routineKeys.admin);
    for (const list of [mine, admin]) {
      const found = list?.data?.find((r) => r.id === id);
      if (found) return { data: found, updatedAt: list?.dataUpdatedAt };
    }
    return undefined;
  };

  const query = useQuery({
    queryKey: routineKeys.detail(userId, id ?? ""),
    queryFn: () => api.getRoutine(id as string) as Promise<ApiRoutine>,
    enabled: !!userId && !!id,
    initialData: () => fromLists()?.data,
    initialDataUpdatedAt: () => fromLists()?.updatedAt,
    meta: { persist: true },
  });

  // The user is looking at this routine: fetch its GIFs on any connection
  const exercises = query.data?.exercises;
  useEffect(() => {
    void prefetchExerciseGifs(routineGifUrls(exercises));
  }, [exercises]);

  return query;
}
