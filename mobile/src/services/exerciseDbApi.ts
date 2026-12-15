// Exercises catalog adapter.
//
// Historically this module talked directly to https://oss.exercisedb.dev.
// Now it proxies our own `/api/exercises` endpoints (1,500-row mirror seeded
// from ExerciseDB, gifs partially self-hosted in the `exercise-gifs` bucket).
//
// The public types + function signatures are kept exactly as before so that
// the exercise picker, workout player, and CreateRoutine context don't need
// to change.

import {
  translateExerciseName,
  translateExerciseTerm,
} from "../utils/exerciseTranslator";
import { api } from "./api";
import {
  bodyPartsFromCatalog,
  equipmentsFromCatalog,
  featuredFromCatalog,
  listCatalog,
  loadExerciseCatalog,
  searchCatalog,
  type CatalogExercise,
} from "./exerciseCatalog";
import { getNetworkStatus } from "./network";

export type Difficulty = "beginner" | "intermediate" | "advanced";

export interface ExerciseDbExercise {
  id: string;
  name: string;
  target: string;
  equipment: string;
  bodyPart: string;
  gifUrl: string;
  secondaryMuscles: string[];
  difficulty: Difficulty;
  allBodyParts: string[];
  allEquipments: string[];
  // Canonical English values (lower-case); use these when filtering client-side.
  rawBodyParts: string[];
  rawEquipments: string[];
}

export interface ExerciseDbResponse {
  exercises: ExerciseDbExercise[];
  totalExercises: number;
  hasMore: boolean;
  nextCursor: string | null;
}

type BackendExercise = {
  id: string;
  external_id: string;
  name: string;
  body_part: string;
  target_muscle: string;
  secondary_muscles: string[] | null;
  equipment: string;
  difficulty: Difficulty | null;
  gif_url: string | null;
};

// ─── Offline fallback ────────────────────────────────────────────────────────
// The whole catalog is kept on the phone (see exerciseCatalog.ts). The server
// stays the source when it answers; when it does not, the same question is
// answered from that copy, so the picker keeps working without network.

async function withOfflineCatalog<T>(
  online: () => Promise<T>,
  offline: (catalog: CatalogExercise[]) => T,
): Promise<T> {
  // Already known offline: answer at once instead of waiting for a timeout
  if (getNetworkStatus() === "offline") {
    const catalog = await loadExerciseCatalog();
    if (catalog.length > 0) return offline(catalog);
  }
  try {
    return await online();
  } catch (err) {
    const catalog = await loadExerciseCatalog();
    if (catalog.length > 0) return offline(catalog);
    throw err;
  }
}

// ─── Cache & throttle ────────────────────────────────────────────────────────

const CACHE_DURATION = 10 * 60 * 1000;
const apiCache = new Map<string, { data: unknown; expiresAt: number }>();

function getCached<T>(key: string): T | null {
  const entry = apiCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    apiCache.delete(key);
    return null;
  }
  return entry.data as T;
}
function setCached<T>(key: string, data: T): T {
  apiCache.set(key, { data, expiresAt: Date.now() + CACHE_DURATION });
  return data;
}

// ─── Difficulty helper (kept for callers that still import it) ──────────────

const EQUIPMENT_DIFFICULTY_MAP: Record<string, Difficulty> = {
  "body weight": "beginner",
  "resistance band": "beginner",
  band: "beginner",
  assisted: "beginner",
  rope: "beginner",
  dumbbell: "intermediate",
  cable: "intermediate",
  "ez barbell": "intermediate",
  kettlebell: "intermediate",
  "medicine ball": "intermediate",
  "stability ball": "intermediate",
  "swiss ball": "intermediate",
  "smith machine": "intermediate",
  roller: "intermediate",
  barbell: "advanced",
  "olympic barbell": "advanced",
  "trap bar": "advanced",
  hammer: "advanced",
  leverage: "advanced",
  "leverage machine": "advanced",
  sled: "advanced",
  "sled machine": "advanced",
};
export function getDifficulty(equipment: string): Difficulty {
  const key = equipment?.toLowerCase().trim() ?? "";
  return EQUIPMENT_DIFFICULTY_MAP[key] ?? "intermediate";
}

// ─── Mapping ─────────────────────────────────────────────────────────────────

function mapExercise(row: BackendExercise): ExerciseDbExercise {
  const equipment = row.equipment ?? "";
  const bodyPart = row.body_part ?? "";
  const target = row.target_muscle ?? "";
  const secondary = row.secondary_muscles ?? [];
  const difficulty: Difficulty =
    row.difficulty ?? getDifficulty(equipment);

  return {
    id: row.external_id,
    name: translateExerciseName(row.name),
    target: translateExerciseTerm(target, "targetMuscles"),
    equipment: translateExerciseTerm(equipment, "equipment"),
    bodyPart: translateExerciseTerm(bodyPart, "bodyParts"),
    gifUrl: row.gif_url ?? "",
    secondaryMuscles: secondary.map((m) =>
      translateExerciseTerm(m, "secondaryMuscles"),
    ),
    difficulty,
    allBodyParts: [translateExerciseTerm(bodyPart, "bodyParts")],
    allEquipments: [translateExerciseTerm(equipment, "equipment")],
    rawBodyParts: bodyPart ? [bodyPart.toLowerCase()] : [],
    rawEquipments: equipment ? [equipment.toLowerCase()] : [],
  };
}

// ─── Public API ──────────────────────────────────────────────────────────────

export async function fetchExercisesExerciseDb(options?: {
  cursor?: string | null;
  limit?: number;
  translate?: boolean;
  bodyParts?: string | null;
  equipments?: string | null;
  excludeFeatured?: boolean;
}): Promise<ExerciseDbResponse> {
  const {
    cursor = null,
    limit = 20,
    bodyParts = null,
    equipments = null,
    excludeFeatured = false,
  } = options ?? {};
  const safeLimit = Math.min(Math.max(limit, 1), 100);

  // Expand "leverage machine" filter to include all machine types
  const equipmentList =
    equipments && MACHINE_GROUP.includes(equipments)
      ? MACHINE_GROUP
      : equipments
        ? [equipments]
        : null;

  // Expand "lower arms" filter to include both arm types
  const bodyPartList =
    bodyParts && ARMS_GROUP.includes(bodyParts)
      ? ARMS_GROUP
      : bodyParts
        ? [bodyParts]
        : null;

  const key = `list_${cursor ?? "start"}_${safeLimit}_${(bodyPartList ?? []).join(",")}_${(equipmentList ?? []).join(",")}_${excludeFeatured ? "nofeat" : ""}`;
  const cached = getCached<ExerciseDbResponse>(key);
  if (cached) return cached;

  const fromServer = async (): Promise<ExerciseDbResponse> => {
    let allItems: BackendExercise[] = [];
    let lastCursor: string | null = null;

    const bpArr = bodyPartList ?? [undefined];
    const eqArr = equipmentList ?? [undefined];

    // Build all combinations of body part × equipment groups
    const queries = bpArr.flatMap((bp) =>
      eqArr.map((eq) => ({ body_part: bp, equipment: eq })),
    );

    if (queries.length > 1) {
      const results = await Promise.all(
        queries.map((q) =>
          api.listExercises({
            limit: safeLimit,
            cursor: cursor ?? undefined,
            body_part: q.body_part,
            equipment: q.equipment,
          }),
        ),
      );
      for (const res of results) {
        allItems.push(...(res.items ?? []));
        if (res.next_cursor) lastCursor = res.next_cursor;
      }
    } else {
      const res: { items: BackendExercise[]; next_cursor: string | null } =
        await api.listExercises({
          limit: safeLimit,
          cursor: cursor ?? undefined,
          body_part: queries[0].body_part,
          equipment: queries[0].equipment,
          exclude_featured: excludeFeatured || undefined,
        });
      allItems = res.items ?? [];
      lastCursor = res.next_cursor;
    }

    const exercises = allItems.map(mapExercise);
    const data: ExerciseDbResponse = {
      exercises,
      totalExercises: 1500,
      hasMore: !!lastCursor,
      nextCursor: lastCursor,
    };
    return setCached(key, data);
  };

  const fromPhone = (catalog: CatalogExercise[]): ExerciseDbResponse => {
    const page = listCatalog(catalog, {
      cursor,
      limit: safeLimit,
      bodyParts: bodyPartList,
      equipments: equipmentList,
      excludeFeatured,
    });
    return {
      exercises: page.items.map(mapExercise),
      totalExercises: catalog.length,
      hasMore: !!page.nextCursor,
      nextCursor: page.nextCursor,
    };
  };

  try {
    return await withOfflineCatalog(fromServer, fromPhone);
  } catch (err) {
    console.error("listExercises failed:", err);
    return { exercises: [], totalExercises: 0, hasMore: false, nextCursor: null };
  }
}

export async function fetchFeaturedExercises(): Promise<ExerciseDbExercise[]> {
  const cached = getCached<ExerciseDbExercise[]>("featured");
  if (cached) return cached;
  try {
    return await withOfflineCatalog(
      async () => {
        const res: { items: BackendExercise[] } = await api.listFeaturedExercises();
        return setCached("featured", (res.items ?? []).map(mapExercise));
      },
      (catalog) => featuredFromCatalog(catalog).map(mapExercise),
    );
  } catch (err) {
    console.error("listFeaturedExercises failed:", err);
    return [];
  }
}

const stripAccents = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

export async function searchExercisesExerciseDb(
  query: string,
  _translate: boolean = false,
): Promise<ExerciseDbExercise[]> {
  if (!query.trim()) return [];
  const normalized = stripAccents(query.trim());
  const key = `search_${normalized.toLowerCase()}`;
  const cached = getCached<ExerciseDbExercise[]>(key);
  if (cached) return cached;

  try {
    return await withOfflineCatalog(
      async () => {
        const res: { items: BackendExercise[] } = await api.listExercises({
          search: normalized,
          limit: 50,
        });
        return setCached(key, (res.items ?? []).map(mapExercise));
      },
      (catalog) => searchCatalog(catalog, normalized, 50).map(mapExercise),
    );
  } catch (err) {
    console.error("search exercises failed:", err);
    throw err;
  }
}

export async function fetchAllExercisesExerciseDb(filters: {
  bodyParts?: string | null;
  equipments?: string | null;
  translate?: boolean;
}): Promise<ExerciseDbExercise[]> {
  const { bodyParts = null, equipments = null } = filters;
  const all: ExerciseDbExercise[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i++) {
    const page = await fetchExercisesExerciseDb({
      cursor,
      limit: 100,
      bodyParts,
      equipments,
    });
    all.push(...page.exercises);
    if (!page.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return all;
}

export async function findExerciseByNameExerciseDb(
  name: string,
): Promise<ExerciseDbExercise | null> {
  if (!name?.trim()) return null;
  const key = `byname_${name.toLowerCase().trim()}`;
  const cached = getCached<ExerciseDbExercise | null>(key);
  if (cached !== null) return cached;

  try {
    const results = await searchExercisesExerciseDb(name, false);
    const lower = name.toLowerCase().trim();
    const exact =
      results.find((ex) => ex.name.toLowerCase() === lower) ??
      results[0] ??
      null;
    return setCached(key, exact);
  } catch (err) {
    console.error("findByName failed:", err);
    return null;
  }
}

/**
 * One exercise by its ExerciseDB id (raw fields). Answered from the phone
 * when the server cannot be reached; null when unknown.
 */
export async function fetchExerciseByExternalId(
  externalId: string,
): Promise<Pick<BackendExercise, "gif_url" | "body_part" | "target_muscle" | "equipment"> | null> {
  try {
    return await withOfflineCatalog(
      () => api.getExerciseByExternalId(externalId),
      (catalog) => catalog.find((r) => r.external_id === externalId) ?? null,
    );
  } catch {
    return null;
  }
}

export async function getAvailableBodyPartsExerciseDb(): Promise<string[]> {
  const key = "bodyparts_list";
  const cached = getCached<string[]>(key);
  if (cached) return cached;
  // Remove "upper arms" — grouped under "lower arms" which displays as "Bras"
  const withoutUpperArms = (items: string[]) => items.filter((bp) => bp !== "upper arms");
  try {
    return await withOfflineCatalog(
      async () => {
        const res: { items: string[] } = await api.getExerciseBodyParts();
        return setCached(key, withoutUpperArms(res.items ?? []));
      },
      (catalog) => withoutUpperArms(bodyPartsFromCatalog(catalog)),
    );
  } catch (err) {
    console.error("body parts list failed:", err);
    return [];
  }
}

const REQUIRED_EQUIPMENTS = [
  "leverage machine",
];

// When "leverage machine" (Machine) is selected, also include these
const MACHINE_GROUP = ["leverage machine", "smith machine", "sled machine"];

// Group "lower arms" + "upper arms" into one "Bras" filter
const ARMS_GROUP = ["lower arms", "upper arms"];

export async function getAvailableEquipmentsExerciseDb(): Promise<string[]> {
  const key = "equipments_list";
  const cached = getCached<string[]>(key);
  if (cached) return cached;
  const withRequired = (items: string[]) => {
    for (const eq of REQUIRED_EQUIPMENTS) {
      if (!items.includes(eq)) items.push(eq);
    }
    return items;
  };
  try {
    return await withOfflineCatalog(
      async () => {
        const res: { items: string[] } = await api.getExerciseEquipments();
        return setCached(key, withRequired(res.items ?? []));
      },
      (catalog) => withRequired(equipmentsFromCatalog(catalog)),
    );
  } catch (err) {
    console.error("equipments list failed:", err);
    return [];
  }
}
