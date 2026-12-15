import NetInfo from "@react-native-community/netinfo";
import { Image } from "expo-image";
import { getNetworkStatus } from "./network";

/**
 * Exercise GIFs offline (docs/offline-plan.md §4.5).
 *
 * GIFs are shown with expo-image, which keeps every image it loads in a disk
 * cache. Prefetching puts the ones the athlete will need in the gym (featured
 * exercises, their routines) in that cache ahead of time.
 *
 * Every GIF goes through exerciseGifSource(): if the image cache proves not
 * durable enough on a device (iOS drops entries after a week), this is the
 * one place to switch to files we manage ourselves.
 */

// static.exercisedb.dev refuses the default React Native user agent
const GIF_HEADERS = { "User-Agent": "Mozilla/5.0" };
const BATCH_SIZE = 6;

export function exerciseGifSource(url: string) {
  return { uri: url, headers: GIF_HEADERS };
}

/** URLs already handed to the image cache during this app session */
const requested = new Set<string>();

/**
 * Download GIFs into the image disk cache so they display without network
 * later. Already-cached images cost nothing. Never throws.
 * `wifiOnly`: skip on mobile data (for large optional sets).
 */
export async function prefetchExerciseGifs(
  urls: (string | null | undefined)[],
  options: { wifiOnly?: boolean } = {},
): Promise<void> {
  const fresh = [...new Set(urls)].filter(
    (u): u is string => typeof u === "string" && u.length > 0 && !requested.has(u),
  );
  if (fresh.length === 0 || getNetworkStatus() === "offline") return;

  try {
    if (options.wifiOnly && (await NetInfo.fetch()).type !== "wifi") return;

    for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
      const batch = fresh.slice(i, i + BATCH_SIZE);
      batch.forEach((u) => requested.add(u));
      const ok = await Image.prefetch(batch, { cachePolicy: "disk", headers: GIF_HEADERS });
      // Let a failed batch be tried again later in the session
      if (!ok) batch.forEach((u) => requested.delete(u));
      if (getNetworkStatus() === "offline") return;
    }
  } catch (err) {
    console.warn("[exerciseMedia] Prefetch skipped:", err instanceof Error ? err.message : err);
  }
}

/** GIF URLs of a routine's exercises, whatever the field spelling. */
export function routineGifUrls(
  exercises: { gifUrl?: string | null; gif_url?: string | null }[] | null | undefined,
): string[] {
  return (exercises ?? [])
    .map((ex) => ex.gifUrl ?? ex.gif_url)
    .filter((u): u is string => !!u);
}

/** For tests. */
export function resetPrefetchedGifs() {
  requested.clear();
}
