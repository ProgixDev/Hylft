/**
 * End-to-end scenarios from docs/offline-plan.md §6, run against the real
 * data layer (api.ts, network.ts, offlineCopy, outbox, syncEngine,
 * syncRefresh) with a simulated server and a simulated network.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../api";
import { getNetworkStatus, HttpError, reportOnline } from "../network";
import { resetOfflineCopyMemory, setOfflineCopyUser } from "../offlineCopy";
import { outbox } from "../outbox";
import { supabase } from "../supabase";
import { kickSync, startSync, stopSync } from "../syncEngine";
import { startRefreshAfterSync } from "../syncRefresh";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock("../supabase", () => ({
  supabase: { auth: { getSession: jest.fn(), refreshSession: jest.fn() } },
}));

const U = "user-1";
const getSession = supabase.auth.getSession as jest.Mock<() => Promise<unknown>>;
const refreshSession = supabase.auth.refreshSession as jest.Mock<() => Promise<unknown>>;
const session = (token = "token-1") => ({ data: { session: { access_token: token } }, error: null });

// ─── Simulated server ───────────────────────────────────────────────────────

type Row = Record<string, unknown>;
const server = {
  workouts: [] as Row[],
  meals: [] as Row[],
  daily: new Map<string, Row>(),
  routineCompletions: 0,
  /** Requests that reached the server, e.g. "POST /health/workouts" */
  hits: [] as string[],
  validToken: "token-1",
  refuseWorkoutNamed: null as string | null,
};

/**
 * up: normal · down: no connection · hang: connected but nothing comes back ·
 * lost-answer: the server does the work, the answer never arrives (once)
 */
let network: "up" | "down" | "hang" | "lost-answer" = "up";

const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function handle(method: string, path: string, body: Row | null, token: string | null) {
  server.hits.push(`${method} ${path.split("?")[0]}`);
  if (path === "/healthz") return json(200, { status: "ok" });
  if (token !== server.validToken) return json(401, { message: "Unauthorized" });

  if (method === "POST" && path === "/health/workouts") {
    if (body?.name === server.refuseWorkoutNamed) return json(400, { message: "name is invalid" });
    // Same rules as log_workout(): one row per id, routine counted with it
    const existing = server.workouts.find((w) => w.id === body?.id);
    if (existing) return json(201, existing);
    server.workouts.push(body as Row);
    if (body?.routine_id) server.routineCompletions += 1;
    return json(201, body);
  }
  if (method === "GET" && path.startsWith("/health/workouts/history")) {
    return json(200, { items: [...server.workouts].reverse(), nextCursor: null });
  }
  if (method === "POST" && path === "/nutrition/meals") {
    const existing = server.meals.find((m) => m.id === body?.id);
    if (existing) return json(201, existing);
    server.meals.push(body as Row);
    return json(201, body);
  }
  if (method === "PUT" && path === "/nutrition/daily") {
    const date = String(body?.date);
    server.daily.set(date, { ...server.daily.get(date), ...body });
    return json(200, server.daily.get(date));
  }
  if (method === "GET" && path.startsWith("/nutrition/summary")) {
    const date = new URLSearchParams(path.split("?")[1]).get("date") ?? "";
    return json(200, {
      meals: server.meals.filter((m) => m.date === date),
      daily: server.daily.get(date) ?? null,
    });
  }
  return json(404, { message: "Not found" });
}

const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
  const signal = init?.signal;
  if (network === "down") throw new TypeError("Network request failed");
  if (network === "hang") {
    return new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("Aborted")));
    });
  }
  const path = String(input).replace(/^https?:\/\/[^/]+\/api/, "");
  const token = new Headers(init?.headers).get("Authorization")?.replace("Bearer ", "") ?? null;
  const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
  const response = handle(init?.method ?? "GET", path, body, token);
  if (network === "lost-answer") {
    network = "up";
    throw new TypeError("Network request failed");
  }
  return response;
});

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Let every pending promise chain finish (the engine chains many awaits). */
async function settle() {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
}

/** The network is back: what the OS event or the reachability probe does. */
async function goOnline() {
  network = "up";
  reportOnline();
  await settle();
}

const workout = (n: number, extra: Row = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  type: "workout.create" as const,
  payload: {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    name: `Workout ${n}`,
    date: "2026-12-15",
    duration_minutes: 45,
    calories_burned: 300,
    ...extra,
  },
});

const meal = (n: number) => ({
  id: `meal-${n}`,
  type: "meal.create" as const,
  payload: { id: `meal-${n}`, date: "2026-12-15", meal_type: "lunch", food_name: `Food ${n}`, calories: 100 },
});

const count = (hit: string) => server.hits.filter((h) => h === hit).length;

let stopRefresh: () => void = () => {};

beforeEach(async () => {
  await AsyncStorage.clear();
  resetOfflineCopyMemory();
  Object.assign(server, {
    workouts: [],
    meals: [],
    daily: new Map(),
    routineCompletions: 0,
    hits: [],
    validToken: "token-1",
    refuseWorkoutNamed: null,
  });
  network = "up";
  fetchMock.mockClear();
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  getSession.mockReset().mockResolvedValue(session());
  refreshSession.mockReset().mockResolvedValue(session());
  reportOnline();
  setOfflineCopyUser(U);
  stopRefresh = startRefreshAfterSync();
  startSync(U);
  await settle();
});

afterEach(() => {
  stopSync();
  stopRefresh();
  reportOnline();
  jest.useRealTimers();
});

// ─── Scenarios ──────────────────────────────────────────────────────────────

describe("workout finished without network", () => {
  it("is kept on the phone, then reaches the server exactly once", async () => {
    network = "down";
    await outbox.enqueue(U, workout(1, { routine_id: "routine-1" }));
    kickSync();
    await settle();

    expect(server.workouts).toHaveLength(0);
    expect(await outbox.list(U)).toHaveLength(1); // nothing lost
    expect(getNetworkStatus()).toBe("offline");

    await goOnline();

    expect(server.workouts.map((w) => w.name)).toEqual(["Workout 1"]);
    expect(server.routineCompletions).toBe(1);
    expect(await outbox.list(U)).toHaveLength(0);
    expect(getNetworkStatus()).toBe("online");
  });

  it("is not duplicated when the server saved it but the answer was lost", async () => {
    network = "lost-answer";
    await outbox.enqueue(U, workout(1, { routine_id: "routine-1" }));
    kickSync();
    await settle();

    expect(server.workouts).toHaveLength(1); // the server has it…
    expect(await outbox.list(U)).toHaveLength(1); // …but the phone cannot know

    await goOnline();

    expect(count("POST /health/workouts")).toBe(2); // sent again
    expect(server.workouts).toHaveLength(1); // still one workout
    expect(server.routineCompletions).toBe(1); // routine counted once
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("is on disk, not only in memory, so it survives the app being killed", async () => {
    network = "down";
    await outbox.enqueue(U, workout(1));
    kickSync();
    await settle();

    // What a restarted app would find: the raw value in the phone's storage
    const onDisk = JSON.parse((await AsyncStorage.getItem(`@hylift_outbox_v1:${U}`)) ?? "[]");
    expect(onDisk.map((i: Row) => i.id)).toEqual([workout(1).id]);
    expect(onDisk[0]).toMatchObject({ status: "pending", userId: U });
    expect(onDisk[0].attempts).toBeGreaterThan(0); // the failed attempt is recorded too
  });
});

describe("several days offline", () => {
  it("sends 5 workouts and 10 meals once back online, in order, none twice", async () => {
    network = "down";
    for (let n = 1; n <= 5; n++) await outbox.enqueue(U, workout(n));
    for (let n = 1; n <= 10; n++) await outbox.enqueue(U, meal(n));
    kickSync();
    await settle();
    expect(server.workouts).toHaveLength(0);

    await goOnline();

    expect(server.workouts.map((w) => w.name)).toEqual([
      "Workout 1",
      "Workout 2",
      "Workout 3",
      "Workout 4",
      "Workout 5",
    ]);
    expect(server.meals).toHaveLength(10);
    expect(new Set(server.meals.map((m) => m.id)).size).toBe(10);
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("keeps going when the server refuses one item, and never retries that one", async () => {
    server.refuseWorkoutNamed = "Workout 2";
    for (let n = 1; n <= 3; n++) await outbox.enqueue(U, workout(n));
    kickSync();
    await settle();

    expect(server.workouts.map((w) => w.name)).toEqual(["Workout 1", "Workout 3"]);
    const left = await outbox.list(U);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ status: "failed", lastError: "name is invalid" });

    kickSync(true);
    await settle();
    expect(count("POST /health/workouts")).toBe(3); // the refused one was not sent again
  });
});

describe("history without network", () => {
  it("shows the last known list, and includes a synced workout the next time offline", async () => {
    server.workouts.push({ id: "old", name: "Yesterday", date: "2026-12-14" });
    const online = await api.getWorkoutsHistory();
    await settle();
    expect(online.items).toHaveLength(1);

    network = "down";
    const offline = await api.getWorkoutsHistory();
    expect(offline.items.map((w: Row) => w.name)).toEqual(["Yesterday"]);

    // A workout finished offline is synced later; the saved list follows
    await outbox.enqueue(U, workout(1));
    await goOnline();
    expect(server.workouts).toHaveLength(2);

    network = "down";
    const later = await api.getWorkoutsHistory();
    expect(later.items.map((w: Row) => w.name)).toEqual(["Workout 1", "Yesterday"]);
  });

  it("fails as before when nothing was ever loaded", async () => {
    network = "down";
    await expect(api.getWorkoutsHistory()).rejects.toThrow();
  });
});

describe("weak gym Wi-Fi (connected, nothing comes back)", () => {
  it("gives up after 15 s, switches to offline, then answers at once from the phone", async () => {
    await api.getWorkoutsHistory(); // loaded once while the network worked
    await settle();

    jest.useFakeTimers();
    network = "hang";
    const before = fetchMock.mock.calls.length;
    const pending = api.getWorkoutsHistory();
    let done = false;
    void pending.then(() => (done = true));

    await jest.advanceTimersByTimeAsync(14_000);
    expect(done).toBe(false); // still waiting: no infinite spinner, but not yet

    await jest.advanceTimersByTimeAsync(1_500);
    expect(done).toBe(true); // answered from the phone
    expect(getNetworkStatus()).toBe("offline");

    // Now known offline: no network attempt at all, instant answer
    await api.getWorkoutsHistory();
    expect(fetchMock.mock.calls.length).toBe(before + 1);
  });

  it("does not wait 30 s for a session that cannot be refreshed", async () => {
    await api.getWorkoutsHistory();
    await settle();

    jest.useFakeTimers();
    // Expired token, no network: supabase keeps retrying the refresh
    getSession.mockImplementation(() => new Promise(() => {}));
    const pending = api.getWorkoutsHistory();
    let done = false;
    void pending.then(() => (done = true));

    await jest.advanceTimersByTimeAsync(8_500);
    expect(done).toBe(true);
    expect(getNetworkStatus()).toBe("offline");
  });
});

describe("expired sign-in", () => {
  it("refreshes the token once and repeats the request", async () => {
    server.validToken = "token-2";
    refreshSession.mockResolvedValue(session("token-2"));

    const res = await api.getWorkoutsHistory();
    expect(res.items).toEqual([]);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(count("GET /health/workouts/history")).toBe(2);
  });

  it("reports a real refusal instead of looping", async () => {
    server.validToken = "another-token";
    await expect(api.getWorkoutsHistory()).rejects.toBeInstanceOf(HttpError);
    expect(count("GET /health/workouts/history")).toBe(2); // one retry, no more
  });

  it("keeps a workout until the session works again", async () => {
    server.validToken = "token-2"; // the phone still has token-1
    refreshSession.mockResolvedValue(session("token-1")); // refresh does not help yet
    await outbox.enqueue(U, workout(1));
    kickSync();
    await settle();
    expect(await outbox.list(U)).toHaveLength(1);
    expect((await outbox.list(U))[0].status).toBe("pending"); // not dropped, not "failed"

    getSession.mockResolvedValue(session("token-2"));
    kickSync(true);
    await settle();
    expect(server.workouts).toHaveLength(1);
  });
});

describe("meals, water and notes without network", () => {
  it("logs a meal offline and finds it in the day's summary once synced", async () => {
    network = "down";
    await outbox.enqueue(U, meal(1));
    kickSync();
    await settle();
    expect(server.meals).toHaveLength(0);

    await goOnline();
    const summary = await api.getDailySummary("2026-12-15");
    expect(summary.meals.map((m: Row) => m.food_name)).toEqual(["Food 1"]);
  });

  it("sends one update with the last value after five taps on the water button", async () => {
    network = "down";
    for (const water_ml of [250, 500, 750, 1000, 1250]) {
      await outbox.upsert(U, {
        id: "daily:2026-12-15",
        type: "daily.upsert",
        payload: { date: "2026-12-15", water_ml },
      });
    }
    await outbox.upsert(U, {
      id: "daily:2026-12-15",
      type: "daily.upsert",
      payload: { date: "2026-12-15", weight_kg: 80.5 },
    });
    kickSync();
    await settle();

    server.hits = [];
    await goOnline();

    expect(count("PUT /nutrition/daily")).toBe(1);
    expect(server.daily.get("2026-12-15")).toMatchObject({ water_ml: 1250, weight_kg: 80.5 });
    expect(await outbox.list(U)).toHaveLength(0);
  });
});
