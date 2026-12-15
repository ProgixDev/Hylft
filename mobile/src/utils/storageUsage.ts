/** What the app keeps in AsyncStorage, grouped by purpose (offline plan §4.9). */
export type StorageGroup = { label: string; keys: number; bytes: number; largestBytes: number };

const GROUPS: { label: string; matches: (key: string) => boolean }[] = [
  { label: "Exercise catalog", matches: (k) => k.startsWith("@hylift_exercise_catalog_v1") },
  { label: "Offline copies (history, profile, nutrition…)", matches: (k) => k.startsWith("@hylift_copy_v1") },
  { label: "Cached queries (routines, records)", matches: (k) => k.startsWith("@hylift_rq") },
  { label: "Outbox (waiting to sync)", matches: (k) => k.startsWith("@hylift_outbox_v1") },
  { label: "Workout in progress", matches: (k) => k.startsWith("@hylift_active_workout_v1") },
  { label: "Sign-in session", matches: (k) => k.startsWith("sb-") },
];

/** The plan's budget for everything the app stores (Android's default cap is 6 MB). */
export const STORAGE_BUDGET_BYTES = 3_000_000;
/** One value above this may not be readable on Android. */
export const LARGE_VALUE_BYTES = 1_000_000;

export function summarizeStorage(pairs: readonly (readonly [string, string | null])[]): {
  groups: StorageGroup[];
  totalBytes: number;
  totalKeys: number;
} {
  const groups: StorageGroup[] = [...GROUPS, { label: "Settings and other", matches: () => true }].map(
    (g) => ({ label: g.label, keys: 0, bytes: 0, largestBytes: 0 }),
  );
  let totalBytes = 0;

  for (const [key, value] of pairs) {
    const size = key.length + (value?.length ?? 0);
    const found = GROUPS.findIndex((g) => g.matches(key));
    const group = groups[found === -1 ? groups.length - 1 : found];
    group.keys += 1;
    group.bytes += size;
    group.largestBytes = Math.max(group.largestBytes, size);
    totalBytes += size;
  }

  return {
    groups: groups.filter((g) => g.keys > 0).sort((a, b) => b.bytes - a.bytes),
    totalBytes,
    totalKeys: pairs.length,
  };
}

export const formatBytes = (bytes: number) =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(2)} MB` : `${Math.round(bytes / 1000)} KB`;
