import AsyncStorage from "@react-native-async-storage/async-storage";
import { translateExerciseName } from "../utils/exerciseTranslator";
import { api } from "./api";
import { prefetchExerciseGifs } from "./exerciseMedia";
import { onReconnect } from "./network";

/**
 * The whole exercise catalog (1,500 exercises, ~420 KB without instructions)
 * kept on the phone, so the exercise picker — list, search and filters —
 * works without network (docs/offline-plan.md §4.5).
 *
 * The server stays the source when online; this copy is only read when the
 * server cannot be reached. It is the same for every user, so it is not
 * cleared on sign-out.
 */

export type CatalogExercise = {
  id: string;
  external_id: string;
  name: string;
  body_part: string;
  target_muscle: string;
  secondary_muscles: string[] | null;
  equipment: string;
  difficulty: "beginner" | "intermediate" | "advanced" | null;
  gif_url: string | null;
  featured_rank: number | null;
};

type CatalogMeta = {
  /** Chunks are written under a new generation, then the meta is switched */
  generation: string;
  chunks: number;
  count: number;
  syncedAt: number;
};

const PREFIX = "@hylift_exercise_catalog_v1";
const META_KEY = `${PREFIX}:meta`;
const chunkKey = (generation: string, n: number) => `${PREFIX}:chunk:${generation}:${n}`;
/** ~110 KB per key: far below Android's ~2 MB limit for one stored value */
const CHUNK_SIZE = 400;
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

let memory: CatalogExercise[] | null = null;
let loading: Promise<CatalogExercise[]> | null = null;
let syncing: Promise<boolean> | null = null;

async function readMeta(): Promise<CatalogMeta | null> {
  try {
    const raw = await AsyncStorage.getItem(META_KEY);
    const meta = raw ? (JSON.parse(raw) as CatalogMeta) : null;
    return meta?.generation && meta.chunks > 0 ? meta : null;
  } catch {
    return null;
  }
}

async function readFromDisk(): Promise<CatalogExercise[]> {
  const meta = await readMeta();
  if (!meta) return [];
  try {
    const keys = Array.from({ length: meta.chunks }, (_, n) => chunkKey(meta.generation, n));
    const pairs = await AsyncStorage.multiGet(keys);
    const rows: CatalogExercise[] = [];
    for (const [, value] of pairs) {
      if (!value) return []; // incomplete copy: treat as absent, it will be synced again
      rows.push(...(JSON.parse(value) as CatalogExercise[]));
    }
    return rows;
  } catch (err) {
    console.warn("[exerciseCatalog] Could not read the saved catalog", err);
    return [];
  }
}

/** The catalog saved on the phone ([] if it was never downloaded). */
export function loadExerciseCatalog(): Promise<CatalogExercise[]> {
  if (memory) return Promise.resolve(memory);
  if (!loading) {
    loading = readFromDisk()
      .then((rows) => {
        if (rows.length > 0) memory = rows;
        return rows;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

async function writeToDisk(rows: CatalogExercise[]) {
  const previous = await readMeta();
  const generation = Date.now().toString(36);
  const chunks = Math.ceil(rows.length / CHUNK_SIZE);
  for (let n = 0; n < chunks; n++) {
    await AsyncStorage.setItem(
      chunkKey(generation, n),
      JSON.stringify(rows.slice(n * CHUNK_SIZE, (n + 1) * CHUNK_SIZE)),
    );
  }
  // The copy becomes visible only now, once every chunk is written
  const meta: CatalogMeta = { generation, chunks, count: rows.length, syncedAt: Date.now() };
  await AsyncStorage.setItem(META_KEY, JSON.stringify(meta));

  if (previous && previous.generation !== generation) {
    const old = Array.from({ length: previous.chunks }, (_, n) =>
      chunkKey(previous.generation, n),
    );
    await AsyncStorage.multiRemove(old).catch(() => {});
  }
}

/**
 * Download the catalog if the phone has none or it is older than a week.
 * Resolves true when a fresh copy was saved. Never throws.
 */
export function syncExerciseCatalog(force = false): Promise<boolean> {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      if (!force) {
        const meta = await readMeta();
        if (meta && Date.now() - meta.syncedAt < REFRESH_AFTER_MS) return false;
      }
      const res: { items?: CatalogExercise[] } = await api.getExerciseCatalog();
      const rows = (res.items ?? []).filter((r) => r?.external_id && r.name);
      // An empty answer is never a reason to wipe a good copy
      if (rows.length === 0) return false;
      await writeToDisk(rows);
      memory = rows;
      return true;
    } catch (err) {
      console.warn("[exerciseCatalog] Sync skipped:", err instanceof Error ? err.message : err);
      return false;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/**
 * Refresh the catalog if needed, then make sure the GIFs of the featured
 * exercises are on the phone (Wi-Fi only: about 30 files).
 */
async function refresh() {
  await syncExerciseCatalog();
  const catalog = await loadExerciseCatalog();
  await prefetchExerciseGifs(
    featuredFromCatalog(catalog).map((r) => r.gif_url),
    { wifiOnly: true },
  );
}

/** Refresh now and again whenever the network comes back. Returns a stop function. */
export function startExerciseCatalogSync() {
  void refresh();
  return onReconnect(() => void refresh());
}

/** For tests: forget the in-memory copy (as after an app restart). */
export function resetExerciseCatalogMemory() {
  memory = null;
  loading = null;
  syncing = null;
}

// ─── Queries on the local copy (same rules as the server endpoints) ─────────

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
const normalize = (s: string | null | undefined) => stripAccents(s ?? "").toLowerCase().trim();

const byName = (a: CatalogExercise, b: CatalogExercise) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Paginated A–Z list, like GET /exercises. `cursor` is the last name seen. */
export function listCatalog(
  rows: CatalogExercise[],
  options: {
    cursor?: string | null;
    limit: number;
    bodyParts?: string[] | null;
    equipments?: string[] | null;
    excludeFeatured?: boolean;
  },
): { items: CatalogExercise[]; nextCursor: string | null } {
  const { cursor = null, limit, bodyParts = null, equipments = null, excludeFeatured } = options;
  const matching = rows
    .filter(
      (r) =>
        (!bodyParts || bodyParts.includes(r.body_part)) &&
        (!equipments || equipments.includes(r.equipment)) &&
        (!excludeFeatured || r.featured_rank == null) &&
        (cursor === null || r.name > cursor),
    )
    .sort(byName);

  // Never cut a page between two exercises with the same name: the cursor is
  // the name, so the second one would be skipped on the next page.
  let end = Math.min(limit, matching.length);
  while (end > 0 && end < matching.length && matching[end].name === matching[end - 1].name) {
    end++;
  }
  const items = matching.slice(0, end);
  return {
    items,
    nextCursor: end < matching.length ? items[items.length - 1].name : null,
  };
}

/** Hand-picked exercises in the order chosen in the back office. */
export function featuredFromCatalog(rows: CatalogExercise[]): CatalogExercise[] {
  return rows
    .filter((r) => r.featured_rank != null)
    .sort((a, b) => (a.featured_rank as number) - (b.featured_rank as number));
}

/**
 * Name search, like GET /exercises?search=. Also matches the name as shown
 * in the app's language, which the server search cannot do.
 */
export function searchCatalog(rows: CatalogExercise[], query: string, limit = 50): CatalogExercise[] {
  const term = normalize(query).replace(/\s+/g, " ");
  if (!term) return [];
  return rows
    .filter(
      (r) =>
        normalize(r.name).includes(term) ||
        normalize(r.equipment).includes(term) ||
        normalize(r.body_part).includes(term) ||
        normalize(r.target_muscle).includes(term) ||
        normalize(translateExerciseName(r.name)).includes(term),
    )
    .sort(byName)
    .slice(0, limit);
}

export function bodyPartsFromCatalog(rows: CatalogExercise[]): string[] {
  return [...new Set(rows.map((r) => r.body_part).filter(Boolean))].sort();
}

export function equipmentsFromCatalog(rows: CatalogExercise[]): string[] {
  return [...new Set(rows.map((r) => r.equipment).filter(Boolean))].sort();
}
