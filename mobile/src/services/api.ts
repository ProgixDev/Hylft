import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { Platform } from "react-native";
import {
  AuthMissingError,
  getNetworkStatus,
  HttpError,
  isDeviceDisconnected,
  NetworkError,
  reportOffline,
  reportOnline,
} from "./network";
import { withOfflineCopy } from "./offlineCopy";
import { supabase } from "./supabase";
import { getFoodByCodeOFF, searchFoodsOFF } from "./openFoodFactsApi";

// Primary source: EXPO_PUBLIC_API_BASE_URL from `.env` (Expo injects this at
// build time). When unset, fall back to sensible dev/prod defaults so the
// app still works without a local .env file.
const ENV_BASE = process.env.EXPO_PUBLIC_API_BASE_URL;
const DEFAULT_DEV_BASE =
  Platform.OS === "android"
    ? "http://10.0.2.2:3000/api"
    : "http://localhost:3000/api";
const DEFAULT_PROD_BASE = "https://hylft.onrender.com/api";

const API_BASE =
  ENV_BASE && ENV_BASE.length > 0
    ? ENV_BASE
    : __DEV__
      ? DEFAULT_DEV_BASE
      : DEFAULT_PROD_BASE;

// Reads fail fast so screens fall back to cached data; writes allow for a
// Render cold start (~50 s worst case is retried by the outbox anyway).
const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;
// Already known offline: a read gives up quickly so the screen can show the
// copy on the phone. The reachability probe brings the app back online.
const READ_TIMEOUT_OFFLINE_MS = 4_000;

// With an expired token and no network, supabase retries the refresh for up
// to 30 s inside getSession(). Don't make every request wait for that.
const SESSION_TIMEOUT_MS = 8_000;
const SESSION_TIMEOUT_OFFLINE_MS = 2_000;
const PROBE_TIMEOUT_MS = 5_000;

type AuthFetchOptions = RequestInit & { timeoutMs?: number };

/** Cheap unauthenticated check that the API answers (used while offline). */
export async function pingServer(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}/healthz`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function getAccessToken(): Promise<string> {
  // Airplane mode / no network at all: fail at once instead of waiting
  if (isDeviceDisconnected()) throw new NetworkError("No connection");

  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    supabase.auth.getSession(),
    new Promise<null>((resolve) => {
      timer = setTimeout(
        () => resolve(null),
        getNetworkStatus() === "offline" ? SESSION_TIMEOUT_OFFLINE_MS : SESSION_TIMEOUT_MS,
      );
    }),
  ]);
  clearTimeout(timer);
  if (!result) {
    reportOffline();
    throw new NetworkError("Session refresh timed out");
  }

  const {
    data: { session },
    error,
  } = result;
  // Expired token + no network: refreshing failed for network reasons
  if (error && isAuthRetryableFetchError(error)) {
    reportOffline();
    throw new NetworkError(error.message);
  }
  if (!session) throw new AuthMissingError();
  return session.access_token;
}

async function send(path: string, options: AuthFetchOptions, token: string) {
  const { timeoutMs, ...init } = options;
  const isWrite = !!init.method && init.method !== "GET";
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    timeoutMs ??
      (isWrite
        ? WRITE_TIMEOUT_MS
        : getNetworkStatus() === "offline"
          ? READ_TIMEOUT_OFFLINE_MS
          : READ_TIMEOUT_MS),
  );

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body) {
    headers.set("Content-Type", "application/json");
  }

  try {
    return await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    // fetch only rejects on network failure or our timeout abort
    reportOffline();
    throw new NetworkError(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}

async function authFetch(path: string, options: AuthFetchOptions = {}) {
  let res = await send(path, options, await getAccessToken());

  // Token expired between getSession and the request: refresh once and retry
  if (res.status === 401) {
    const { data, error } = await supabase.auth.refreshSession();
    if (error && isAuthRetryableFetchError(error)) {
      reportOffline();
      throw new NetworkError(error.message);
    }
    if (data.session) {
      res = await send(path, options, data.session.access_token);
    }
  }

  reportOnline();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new HttpError(res.status, body.message || `API error ${res.status}`);
  }
  return res.json();
}

/**
 * A read whose last answer is kept on the phone and used when the server
 * cannot be reached (see offlineCopy.ts). Only for the signed-in user's own
 * read-only data: history, profile, stats, today's health and nutrition.
 */
const cachedGet = (path: string) => withOfflineCopy(path, () => authFetch(path));

/** Request path of a day's nutrition summary; also the name of its copy. */
export const nutritionSummaryPath = (date: string) => `/nutrition/summary?date=${date}`;
export const PROFILE_PATH = "/users/me";

/** Request path of a history page; also the name of its copy on the phone. */
export function workoutsHistoryPath(limit = 20, before?: string | null) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (before) qs.set("before", before);
  return `/health/workouts/history?${qs.toString()}`;
}

export const api = {
  // ── Users ────────────────────────────────────────────────
  getProfile: () => cachedGet(PROFILE_PATH),
  createProfile: (data: Record<string, unknown>) =>
    authFetch("/users/me", { method: "POST", body: JSON.stringify(data) }),
  updateProfile: (data: Record<string, unknown>) =>
    authFetch("/users/me", { method: "PATCH", body: JSON.stringify(data) }),
  completeOnboarding: (data: Record<string, unknown>) =>
    authFetch("/users/me/onboarding", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getPublicProfile: (userId: string) => authFetch(`/users/${userId}`),
  getUserStats: (userId: string) => cachedGet(`/users/${userId}/stats`),
  getDailyProgress: (period?: string) => {
    const qs = period ? `?period=${period}` : "";
    return cachedGet(`/users/me/daily-progress${qs}`);
  },
  getProgressionScore: () => cachedGet("/users/me/progression-score"),
  searchUsers: (q: string, limit = 20) => {
    const qs = new URLSearchParams({ q, limit: String(limit) });
    return authFetch(`/users/search?${qs.toString()}`);
  },
  signAvatarUpload: (data: { ext?: string } = {}) =>
    authFetch("/users/me/avatar/sign-upload", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteAvatar: () =>
    authFetch("/users/me/avatar", { method: "DELETE" }),

  // ── Nutrition / Alimentation ────────────────────────────
  // Food search and detail lookup hit Open Food Facts directly from the
  // device — no auth needed, one less hop than going through our server.
  searchFood: (
    q: string,
    lang: "fr" | "en" = "fr",
    page = 0,
    pageSize = 20,
  ) => searchFoodsOFF(q, lang, page, pageSize),
  getFoodDetails: (id: string) => getFoodByCodeOFF(id, "fr"),
  getFoodHistory: (limit = 20) =>
    authFetch(`/nutrition/food-history?limit=${limit}`),
  recordFoodSelection: (data: {
    food_id: string;
    food_name: string;
    image_url?: string;
    calories?: number;
    protein?: number;
    carbs?: number;
    fat?: number;
  }) =>
    authFetch("/nutrition/food-history", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getMeals: (date: string) =>
    cachedGet(`/nutrition/meals?date=${date}`),
  addMeal: (data: Record<string, unknown>) =>
    authFetch("/nutrition/meals", { method: "POST", body: JSON.stringify(data) }),
  deleteMeal: (id: string) =>
    authFetch(`/nutrition/meals/${id}`, { method: "DELETE" }),
  getAlimentationDaily: (date: string) =>
    cachedGet(`/nutrition/daily?date=${date}`),
  upsertAlimentationDaily: (data: {
    date: string;
    water_ml?: number;
    weight_kg?: number;
    notes?: string;
  }) =>
    authFetch("/nutrition/daily", { method: "PUT", body: JSON.stringify(data) }),
  getDailySummary: (date: string) =>
    cachedGet(nutritionSummaryPath(date)),
  getAlimentationHistory: (start: string, end: string) =>
    cachedGet(`/nutrition/history?start=${start}&end=${end}`),
  getNutritionGoals: () => cachedGet("/nutrition/goals"),
  updateNutritionGoals: (data: Record<string, unknown>) =>
    authFetch("/nutrition/goals", { method: "PATCH", body: JSON.stringify(data) }),

  // ── User foods (private, user-created products) ────────
  getUserFoods: (opts: { q?: string; barcode?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.q) qs.set("q", opts.q);
    if (opts.barcode) qs.set("barcode", opts.barcode);
    const suffix = qs.toString() ? `?${qs}` : "";
    return cachedGet(`/nutrition/user-foods${suffix}`);
  },
  createUserFood: (data: {
    name: string;
    brand?: string;
    barcode?: string;
    serving_size_g?: number;
    image_url?: string;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    nutrients?: Record<string, number>;
  }) =>
    authFetch("/nutrition/user-foods", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  signUserFoodImageUpload: (data: { ext?: string } = {}) =>
    authFetch("/nutrition/user-foods/image/sign-upload", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteUserFood: (id: string) =>
    authFetch(`/nutrition/user-foods/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // ── Custom food values & corrections ───────────────────
  getFoodCustomValues: (foodId: string) =>
    authFetch(`/nutrition/food-custom-values/${encodeURIComponent(foodId)}`),
  getFoodCustomValuesBatch: (foodIds: string[]) =>
    authFetch(`/nutrition/food-custom-values-batch?ids=${foodIds.map(encodeURIComponent).join(',')}`),
  upsertFoodCustomValues: (data: {
    food_id: string;
    food_name: string;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  }) =>
    authFetch("/nutrition/food-custom-values", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  submitFoodCorrection: (data: {
    food_id: string;
    food_name: string;
    brand?: string;
    image_url?: string;
    original_calories?: number;
    original_protein?: number;
    original_carbs?: number;
    original_fat?: number;
    original_sugars?: number;
    original_saturated_fat?: number;
    original_monounsaturated_fat?: number;
    original_polyunsaturated_fat?: number;
    original_trans_fat?: number;
    original_cholesterol?: number;
    original_polyols?: number;
    original_starch?: number;
    original_alcohol?: number;
    original_water?: number;
    original_caffeine?: number;
    original_potassium?: number;
    original_calcium?: number;
    original_magnesium?: number;
    original_iron?: number;
    original_zinc?: number;
    original_phosphorus?: number;
    original_vitamin_a?: number;
    original_vitamin_b1?: number;
    original_vitamin_b2?: number;
    original_vitamin_b3?: number;
    original_vitamin_b5?: number;
    original_vitamin_b6?: number;
    original_vitamin_b7?: number;
    original_vitamin_b9?: number;
    original_vitamin_b12?: number;
    original_vitamin_c?: number;
    original_vitamin_d?: number;
    original_vitamin_e?: number;
    original_vitamin_k?: number;
    original_fiber?: number;
    original_salt?: number;
    original_serving_size?: number;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    sugars?: number;
    saturated_fat?: number;
    monounsaturated_fat?: number;
    polyunsaturated_fat?: number;
    trans_fat?: number;
    cholesterol?: number;
    polyols?: number;
    starch?: number;
    alcohol?: number;
    water?: number;
    caffeine?: number;
    potassium?: number;
    calcium?: number;
    magnesium?: number;
    iron?: number;
    zinc?: number;
    phosphorus?: number;
    vitamin_a?: number;
    vitamin_b1?: number;
    vitamin_b2?: number;
    vitamin_b3?: number;
    vitamin_b5?: number;
    vitamin_b6?: number;
    vitamin_b7?: number;
    vitamin_b9?: number;
    vitamin_b12?: number;
    vitamin_c?: number;
    vitamin_d?: number;
    vitamin_e?: number;
    vitamin_k?: number;
    fiber?: number;
    salt?: number;
    serving_size?: number;
  }) =>
    authFetch("/nutrition/corrections", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ── Routines ─────────────────────────────────────────────
  getRoutines: () =>
    authFetch("/routines"),
  getAdminRoutines: (params: {
    category?: "challenge" | "body_focus";
    sub_category?: string;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.category) qs.set("category", params.category);
    if (params.sub_category) qs.set("sub_category", params.sub_category);
    const s = qs.toString();
    return authFetch(`/routines/admin/library${s ? `?${s}` : ""}`);
  },
  getRoutine: (id: string) =>
    authFetch(`/routines/${id}`),
  createRoutine: (data: Record<string, unknown>) =>
    authFetch("/routines", { method: "POST", body: JSON.stringify(data) }),
  updateRoutine: (id: string, data: Record<string, unknown>) =>
    authFetch(`/routines/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  signRoutineCoverUpload: (data: { ext?: string } = {}) =>
    authFetch("/routines/cover/sign-upload", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteRoutine: (id: string) =>
    authFetch(`/routines/${id}`, { method: "DELETE" }),
  incrementRoutineCompleted: (id: string) =>
    authFetch(`/routines/${id}/completed`, { method: "POST" }),

  // ── Health ───────────────────────────────────────────────
  getHealthSnapshot: (date: string) =>
    cachedGet(`/health/snapshots?date=${date}`),
  getHealthSnapshotsRange: (start: string, end: string) =>
    cachedGet(`/health/snapshots/range?start=${start}&end=${end}`),
  upsertHealthSnapshot: (data: Record<string, unknown>) =>
    authFetch("/health/snapshots", { method: "POST", body: JSON.stringify(data) }),
  getWorkouts: (date: string) =>
    cachedGet(`/health/workouts?date=${date}`),
  getWorkoutsRange: (start: string, end: string) =>
    cachedGet(`/health/workouts/range?start=${start}&end=${end}`),
  getWorkoutsHistory: (limit = 20, before?: string | null) => {
    const path = workoutsHistoryPath(limit, before);
    // Only the first page is kept on the phone (older pages stay online-only)
    return before ? authFetch(path) : cachedGet(path);
  },
  getWorkoutDetail: (id: string) => cachedGet(`/health/workouts/${id}`),
  getExercisePRs: (exerciseNames: string[]): Promise<Record<string, { bestWeight: number; bestReps: number }>> =>
    authFetch(`/health/workouts/prs?exercises=${encodeURIComponent(exerciseNames.join(","))}`),
  addWorkout: (data: Record<string, unknown>) =>
    authFetch("/health/workouts", { method: "POST", body: JSON.stringify(data) }),
  deleteWorkout: (id: string) =>
    authFetch(`/health/workouts/${id}`, { method: "DELETE" }),

  // ── Social / Follows ────────────────────────────────────
  follow: (userId: string) =>
    authFetch(`/follows/${userId}`, { method: "POST" }),
  unfollow: (userId: string) =>
    authFetch(`/follows/${userId}`, { method: "DELETE" }),
  getFollowStats: (userId: string) =>
    authFetch(`/follows/${userId}/stats`),
  listFollowers: (userId: string, cursor?: string, limit?: number) => {
    const qs = new URLSearchParams();
    if (cursor) qs.set("cursor", cursor);
    if (limit) qs.set("limit", String(limit));
    const s = qs.toString();
    return authFetch(`/follows/${userId}/followers${s ? `?${s}` : ""}`);
  },
  listFollowing: (userId: string, cursor?: string, limit?: number) => {
    const qs = new URLSearchParams();
    if (cursor) qs.set("cursor", cursor);
    if (limit) qs.set("limit", String(limit));
    const s = qs.toString();
    return authFetch(`/follows/${userId}/following${s ? `?${s}` : ""}`);
  },
  isFollowing: (userId: string) =>
    authFetch(`/follows/${userId}/is-following`),
  listIncomingFollowRequests: () =>
    authFetch("/follow-requests/incoming"),
  acceptFollowRequest: (requesterId: string) =>
    authFetch(`/follow-requests/${requesterId}/accept`, { method: "POST" }),
  rejectFollowRequest: (requesterId: string) =>
    authFetch(`/follow-requests/${requesterId}/reject`, { method: "POST" }),
  cancelOutgoingFollowRequest: (targetId: string) =>
    authFetch(`/follow-requests/outgoing/${targetId}`, { method: "DELETE" }),

  // ── Weight history ──────────────────────────────────────
  listWeightEntries: (params: {
    start?: string;
    end?: string;
    limit?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.start) qs.set("start", params.start);
    if (params.end) qs.set("end", params.end);
    if (params.limit) qs.set("limit", String(params.limit));
    const s = qs.toString();
    return cachedGet(`/weight${s ? `?${s}` : ""}`);
  },
  upsertWeightEntry: (data: {
    entry_date: string;
    weight_kg: number;
    note?: string;
  }) =>
    authFetch("/weight", { method: "POST", body: JSON.stringify(data) }),
  deleteWeightEntry: (date: string) =>
    authFetch(`/weight/${date}`, { method: "DELETE" }),

  // ── Body Measurements ──────────────────────────────────
  listBodyMeasurements: (params: {
    metric?: string;
    start?: string;
    end?: string;
    limit?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.metric) qs.set("metric", params.metric);
    if (params.start) qs.set("start", params.start);
    if (params.end) qs.set("end", params.end);
    if (params.limit) qs.set("limit", String(params.limit));
    const s = qs.toString();
    return cachedGet(`/body-measurements${s ? `?${s}` : ""}`);
  },
  getLatestBodyMeasurements: () =>
    cachedGet("/body-measurements/latest"),
  upsertBodyMeasurement: (data: {
    metric: string;
    value: number;
    measurement_date: string;
  }) =>
    authFetch("/body-measurements", { method: "POST", body: JSON.stringify(data) }),
  bulkUpsertBodyMeasurements: (entries: {
    metric: string;
    value: number;
    measurement_date: string;
  }[]) =>
    authFetch("/body-measurements/bulk", { method: "POST", body: JSON.stringify({ entries }) }),
  deleteBodyMeasurement: (id: string) =>
    authFetch(`/body-measurements/${id}`, { method: "DELETE" }),

  // ── Notifications ───────────────────────────────────────
  listNotifications: (params: {
    unread?: boolean;
    limit?: number;
    cursor?: string;
    exclude_featured?: boolean;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.unread) qs.set("unread", "true");
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    const s = qs.toString();
    return authFetch(`/notifications${s ? `?${s}` : ""}`);
  },
  getUnreadNotificationsCount: () =>
    authFetch("/notifications/unread-count"),
  markNotificationRead: (id: string) =>
    authFetch(`/notifications/${id}/read`, { method: "POST" }),
  markAllNotificationsRead: () =>
    authFetch("/notifications/read-all", { method: "POST" }),
  deleteNotification: (id: string) =>
    authFetch(`/notifications/${id}`, { method: "DELETE" }),

  // ── Exercises catalog ───────────────────────────────────
  listExercises: (params: {
    body_part?: string;
    equipment?: string;
    difficulty?: "beginner" | "intermediate" | "advanced";
    search?: string;
    limit?: number;
    cursor?: string;
    exclude_featured?: boolean;
  } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const s = qs.toString();
    return authFetch(`/exercises${s ? `?${s}` : ""}`);
  },
  listFeaturedExercises: () => authFetch("/exercises/featured"),
  // Whole catalog without instructions, for the offline copy (one request)
  getExerciseCatalog: () => authFetch("/exercises/catalog", { timeoutMs: 30_000 }),
  getExerciseBodyParts: () => authFetch("/exercises/body-parts"),
  getExerciseEquipments: () => authFetch("/exercises/equipments"),
  getExerciseById: (id: string) => authFetch(`/exercises/${id}`),
  getExerciseByExternalId: (externalId: string) =>
    authFetch(`/exercises/external/${externalId}`),
};
