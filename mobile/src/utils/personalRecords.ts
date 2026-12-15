export type ExercisePR = { bestWeight: number; bestReps: number };
export type PRMap = Record<string, ExercisePR>;

type SetLike = { kg?: unknown; reps?: unknown; completed?: unknown; is_warmup?: unknown };
type ExerciseLike = { name?: unknown; sets?: unknown };

/**
 * Best weight and best reps per exercise in workouts that are still waiting
 * on the phone (not synced). Same rules as the server's PR endpoint:
 * completed, non-warm-up sets; names compared without case.
 * Keys are the names as given in `names`.
 */
export function prsFromWorkoutPayloads(payloads: unknown[], names: string[]): PRMap {
  const wanted = new Map(names.map((n) => [n.toLowerCase(), n]));
  const prs: PRMap = {};

  for (const payload of payloads) {
    const exercises = (payload as { exercises?: unknown })?.exercises;
    if (!Array.isArray(exercises)) continue;

    for (const ex of exercises as ExerciseLike[]) {
      const key = wanted.get(String(ex?.name ?? "").toLowerCase());
      if (!key || !Array.isArray(ex.sets)) continue;

      for (const set of ex.sets as SetLike[]) {
        if (set?.is_warmup || !set?.completed) continue;
        const kg = parseFloat(String(set.kg)) || 0;
        const reps = parseInt(String(set.reps), 10) || 0;
        const pr = (prs[key] ??= { bestWeight: 0, bestReps: 0 });
        if (kg > pr.bestWeight) pr.bestWeight = kg;
        if (reps > pr.bestReps) pr.bestReps = reps;
      }
    }
  }
  return prs;
}

/** Highest value of each record across several sources. */
export function mergePRs(...maps: (PRMap | null | undefined)[]): PRMap {
  const merged: PRMap = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [name, pr] of Object.entries(map)) {
      const current = (merged[name] ??= { bestWeight: 0, bestReps: 0 });
      current.bestWeight = Math.max(current.bestWeight, pr?.bestWeight ?? 0);
      current.bestReps = Math.max(current.bestReps, pr?.bestReps ?? 0);
    }
  }
  return merged;
}
