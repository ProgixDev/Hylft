import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../api";
import {
  bodyPartsFromCatalog,
  equipmentsFromCatalog,
  featuredFromCatalog,
  listCatalog,
  loadExerciseCatalog,
  resetExerciseCatalogMemory,
  searchCatalog,
  syncExerciseCatalog,
  type CatalogExercise,
} from "../exerciseCatalog";
import { fetchExercisesExerciseDb, fetchFeaturedExercises, searchExercisesExerciseDb } from "../exerciseDbApi";
import { NetworkError, reportOffline, reportOnline } from "../network";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock("../exerciseMedia", () => ({ prefetchExerciseGifs: jest.fn(async () => {}) }));
jest.mock("../api", () => ({
  api: {
    getExerciseCatalog: jest.fn(),
    listExercises: jest.fn(),
    listFeaturedExercises: jest.fn(),
    getExerciseBodyParts: jest.fn(),
    getExerciseEquipments: jest.fn(),
  },
}));
// Identity translation: these tests are about data, not wording
jest.mock("../../utils/exerciseTranslator", () => ({
  translateExerciseName: (name: string) => (name === "barbell bench press" ? "Développé couché" : name),
  translateExerciseTerm: (term: string) => term,
}));

const getCatalog = api.getExerciseCatalog as jest.MockedFunction<typeof api.getExerciseCatalog>;
const listExercises = api.listExercises as jest.MockedFunction<typeof api.listExercises>;
const listFeatured = api.listFeaturedExercises as jest.MockedFunction<typeof api.listFeaturedExercises>;

function ex(
  n: number,
  name: string,
  body_part = "chest",
  equipment = "barbell",
  featured_rank: number | null = null,
): CatalogExercise {
  return {
    id: `id-${String(n).padStart(4, "0")}`,
    external_id: `ext-${n}`,
    name,
    body_part,
    target_muscle: "pectorals",
    secondary_muscles: [],
    equipment,
    difficulty: null,
    gif_url: `https://static.exercisedb.dev/media/${n}.gif`,
    featured_rank,
  };
}

const ROWS: CatalogExercise[] = [
  ex(1, "barbell bench press", "chest", "barbell", 1),
  ex(2, "barbell squat", "upper legs", "barbell", 2),
  ex(3, "cable curl", "upper arms", "cable"),
  ex(4, "dumbbell curl", "upper arms", "dumbbell"),
  ex(5, "dumbbell curl", "lower arms", "dumbbell"), // same name on purpose
  ex(6, "lever leg press", "upper legs", "leverage machine"),
  ex(7, "sled 45° leg press (side pov)", "upper legs", "sled machine"),
];

beforeEach(async () => {
  await AsyncStorage.clear();
  resetExerciseCatalogMemory();
  jest.clearAllMocks();
  reportOnline();
});

afterEach(() => reportOnline());

describe("queries on the local catalog", () => {
  it("lists A–Z with a name cursor, like the server", () => {
    const page1 = listCatalog(ROWS, { limit: 3 });
    expect(page1.items.map((r) => r.name)).toEqual([
      "barbell bench press",
      "barbell squat",
      "cable curl",
    ]);
    expect(page1.nextCursor).toBe("cable curl");

    const page2 = listCatalog(ROWS, { limit: 3, cursor: page1.nextCursor });
    expect(page2.items.map((r) => r.external_id)).toEqual(["ext-4", "ext-5", "ext-6"]);
    expect(page2.nextCursor).toBe("lever leg press");
  });

  it("extends a page rather than cut between two exercises with the same name", () => {
    // limit 4 would end on the first "dumbbell curl": its twin comes along
    const page = listCatalog(ROWS, { limit: 4 });
    expect(page.items.map((r) => r.external_id)).toEqual(["ext-1", "ext-2", "ext-3", "ext-4", "ext-5"]);
  });

  it("never loses an exercise that shares its name with the last of a page", () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page = listCatalog(ROWS, { limit: 4, cursor });
      seen.push(...page.items.map((r) => r.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen.sort()).toEqual(ROWS.map((r) => r.id).sort());
    expect(new Set(seen).size).toBe(ROWS.length); // and no duplicate
  });

  it("filters by body part and equipment groups, and can leave out featured", () => {
    const arms = listCatalog(ROWS, { limit: 20, bodyParts: ["lower arms", "upper arms"] });
    expect(arms.items.map((r) => r.external_id)).toEqual(["ext-3", "ext-4", "ext-5"]);

    const machines = listCatalog(ROWS, {
      limit: 20,
      equipments: ["leverage machine", "smith machine", "sled machine"],
    });
    expect(machines.items.map((r) => r.external_id)).toEqual(["ext-6", "ext-7"]);

    const rest = listCatalog(ROWS, { limit: 20, excludeFeatured: true });
    expect(rest.items.some((r) => r.featured_rank != null)).toBe(false);
    expect(rest.nextCursor).toBeNull();
  });

  it("returns featured exercises in back-office order", () => {
    const shuffled = [ROWS[1], ROWS[3], ROWS[0]];
    expect(featuredFromCatalog(shuffled).map((r) => r.external_id)).toEqual(["ext-1", "ext-2"]);
  });

  it("searches name, equipment, body part and the translated name, ignoring accents", () => {
    expect(searchCatalog(ROWS, "curl").map((r) => r.external_id)).toEqual(["ext-3", "ext-4", "ext-5"]);
    expect(searchCatalog(ROWS, "CABLE").map((r) => r.external_id)).toEqual(["ext-3"]);
    expect(searchCatalog(ROWS, "upper legs")).toHaveLength(3);
    expect(searchCatalog(ROWS, "developpe").map((r) => r.external_id)).toEqual(["ext-1"]);
    expect(searchCatalog(ROWS, "(side pov)").map((r) => r.external_id)).toEqual(["ext-7"]);
    expect(searchCatalog(ROWS, "   ")).toEqual([]);
    expect(searchCatalog(ROWS, "curl", 2)).toHaveLength(2);
  });

  it("derives the filter lists", () => {
    expect(bodyPartsFromCatalog(ROWS)).toEqual(["chest", "lower arms", "upper arms", "upper legs"]);
    expect(equipmentsFromCatalog(ROWS)).toContain("sled machine");
  });
});

describe("catalog on the phone", () => {
  it("downloads once, then is read back after a restart", async () => {
    getCatalog.mockResolvedValue({ items: ROWS, count: ROWS.length });
    expect(await syncExerciseCatalog()).toBe(true);

    resetExerciseCatalogMemory(); // app restart
    expect(await loadExerciseCatalog()).toEqual(ROWS);

    // Fresh copy: no second download within the week
    expect(await syncExerciseCatalog()).toBe(false);
    expect(getCatalog).toHaveBeenCalledTimes(1);
  });

  it("splits a large catalog over several keys and reads it back whole", async () => {
    const big = Array.from({ length: 1500 }, (_, n) => ex(n, `exercise ${String(n).padStart(4, "0")}`));
    getCatalog.mockResolvedValue({ items: big, count: big.length });
    await syncExerciseCatalog();

    const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.includes(":chunk:"));
    expect(keys).toHaveLength(4);
    resetExerciseCatalogMemory();
    expect(await loadExerciseCatalog()).toHaveLength(1500);
  });

  it("replaces the old copy and removes its keys on a forced refresh", async () => {
    getCatalog.mockResolvedValueOnce({ items: ROWS });
    await syncExerciseCatalog();
    await new Promise((r) => setTimeout(r, 5)); // next generation id
    getCatalog.mockResolvedValueOnce({ items: ROWS.slice(0, 2) });
    expect(await syncExerciseCatalog(true)).toBe(true);

    resetExerciseCatalogMemory();
    expect(await loadExerciseCatalog()).toHaveLength(2);
    const chunks = (await AsyncStorage.getAllKeys()).filter((k) => k.includes(":chunk:"));
    expect(chunks).toHaveLength(1);
  });

  it("keeps the saved copy when the download fails or comes back empty", async () => {
    getCatalog.mockResolvedValueOnce({ items: ROWS });
    await syncExerciseCatalog();

    getCatalog.mockRejectedValueOnce(new NetworkError());
    expect(await syncExerciseCatalog(true)).toBe(false);
    getCatalog.mockResolvedValueOnce({ items: [] });
    expect(await syncExerciseCatalog(true)).toBe(false);

    resetExerciseCatalogMemory();
    expect(await loadExerciseCatalog()).toEqual(ROWS);
  });

  it("is empty, not broken, when nothing was ever downloaded", async () => {
    expect(await loadExerciseCatalog()).toEqual([]);
  });
});

describe("exercise picker data without network", () => {
  beforeEach(async () => {
    getCatalog.mockResolvedValue({ items: ROWS });
    await syncExerciseCatalog();
  });

  it("answers from the phone when the request fails", async () => {
    listExercises.mockRejectedValue(new NetworkError());
    listFeatured.mockRejectedValue(new NetworkError());

    const list = await fetchExercisesExerciseDb({ limit: 20, excludeFeatured: true });
    expect(list.exercises.map((e) => e.id)).toEqual(["ext-3", "ext-4", "ext-5", "ext-6", "ext-7"]);
    expect(list.hasMore).toBe(false);

    const featured = await fetchFeaturedExercises();
    expect(featured.map((e) => e.id)).toEqual(["ext-1", "ext-2"]);

    const found = await searchExercisesExerciseDb("leg press");
    expect(found.map((e) => e.id)).toEqual(["ext-6", "ext-7"]);
  });

  it("does not even try the network when already known offline", async () => {
    reportOffline();
    const list = await fetchExercisesExerciseDb({ limit: 2 });
    expect(list.exercises).toHaveLength(2);
    expect(list.hasMore).toBe(true);
    expect(listExercises).not.toHaveBeenCalled();
  });

  it("applies the grouped filters offline (Bras = lower + upper arms)", async () => {
    reportOffline();
    const arms = await fetchExercisesExerciseDb({ limit: 20, bodyParts: "lower arms" });
    expect(arms.exercises.map((e) => e.id)).toEqual(["ext-3", "ext-4", "ext-5"]);
  });

  it("uses the server when it answers", async () => {
    listExercises.mockResolvedValue({ items: [ROWS[2]], next_cursor: null });
    const list = await fetchExercisesExerciseDb({ limit: 20, bodyParts: "chest" });
    expect(list.exercises.map((e) => e.id)).toEqual(["ext-3"]);
  });
});
