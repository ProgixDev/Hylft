/**
 * NutritionContext — the server (/nutrition API) is the source of truth.
 *
 * Offline (docs/offline-plan.md §4.7):
 * - reads fall back to the last copy on the phone (api.ts cachedGet);
 * - a logged meal is stored in the outbox first and sent when online; until
 *   then it is shown from the outbox, so totals are right immediately;
 * - water, weight and notes go through the outbox too, one item per day
 *   holding the latest values, shown on top of the server's values.
 *
 * This provider renders before translations are loaded (see I18nContext):
 * use i18n.t() at call time here, never the useTranslation() hook.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as Crypto from "expo-crypto";
/* eslint-disable import/no-named-as-default-member */
import i18n from "i18next";
import { Alert } from "react-native";
import { api } from "../services/api";
import { NetworkError } from "../services/network";
import type { MealEntry, MealType } from "../services/nutritionApi";
import { outbox, useOutboxItems } from "../services/outbox";
import { kickSync, onItemSynced } from "../services/syncEngine";
import { toLocalDateKey } from "../utils/dateFormatter";
import {
  applyPendingDaily,
  dailyOutboxId,
  pendingDailyFor,
} from "../utils/nutritionDaily";
import { useAuth } from "./AuthContext";

// ── Types ──────────────────────────────────────────────────────────────────
export interface NutritionGoals {
  calorieGoal: number;
  proteinGoal: number;
  carbsGoal: number;
  fatGoal: number;
}

export interface AlimentationDaily {
  waterMl: number;
  weightKg: number | null;
  notes: string[]; // stored as JSON-encoded array in the `notes` column
}

export interface DailyNutritionSummary {
  date: string;
  totalCalories: number;
  totalProtein: number;
  totalCarbs: number;
  totalFat: number;
  meals: MealEntry[];
  daily: AlimentationDaily;
}

interface NutritionContextType {
  goals: NutritionGoals;
  selectedDate: string; // YYYY-MM-DD
  todayMeals: MealEntry[];
  todaySummary: DailyNutritionSummary;
  daily: AlimentationDaily;
  isLoading: boolean;

  selectDate: (date: string) => void;
  refresh: () => Promise<void>;

  addMeal: (meal: Omit<MealEntry, "id" | "userId" | "loggedAt">) => Promise<void>;
  removeMeal: (mealId: string) => Promise<void>;
  updateGoals: (goals: Partial<NutritionGoals>) => Promise<void>;

  setWater: (ml: number) => void;
  setWeight: (kg: number) => void;
  addNote: (text: string) => void;
}

const DEFAULT_GOALS: NutritionGoals = {
  calorieGoal: 2200,
  proteinGoal: 150,
  carbsGoal: 250,
  fatGoal: 70,
};

const EMPTY_DAILY: AlimentationDaily = {
  waterMl: 0,
  weightKg: null,
  notes: [],
};

const NutritionContext = createContext<NutritionContextType | undefined>(
  undefined,
);

// Local calendar day: meals logged at 00:30 belong to today, not yesterday (UTC)
function getToday(): string {
  return toLocalDateKey();
}

function parseNotes(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((n) => typeof n === "string");
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.filter((n) => typeof n === "string");
  } catch {
    // fallback: treat as single note
  }
  return [trimmed];
}

function mapServerMeal(row: any): MealEntry {
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    mealType: row.meal_type as MealType,
    foodId: row.food_id ?? undefined,
    foodName: row.food_name,
    imageUrl: row.image_url ?? undefined,
    servings: Number(row.servings) || 0,
    calories: Number(row.calories) || 0,
    protein: Number(row.protein) || 0,
    carbs: Number(row.carbs) || 0,
    fat: Number(row.fat) || 0,
    loggedAt: row.logged_at ?? new Date().toISOString(),
  };
}

function mapServerDaily(row: any): AlimentationDaily {
  if (!row) return { ...EMPTY_DAILY };
  return {
    waterMl: Number(row.water_ml) || 0,
    weightKg: row.weight_kg != null ? Number(row.weight_kg) : null,
    notes: parseNotes(row.notes),
  };
}

function mapServerGoals(row: any): NutritionGoals {
  if (!row) return DEFAULT_GOALS;
  return {
    calorieGoal: Number(row.calorie_goal) || DEFAULT_GOALS.calorieGoal,
    proteinGoal: Number(row.protein_goal) || DEFAULT_GOALS.proteinGoal,
    carbsGoal: Number(row.carbs_goal) || DEFAULT_GOALS.carbsGoal,
    fatGoal: Number(row.fat_goal) || DEFAULT_GOALS.fatGoal,
  };
}

export function NutritionProvider({ children }: { children: React.ReactNode }) {
  const { user, refreshUserProfile } = useAuth();
  const userId = user?.id;
  const [goals, setGoals] = useState<NutritionGoals>(DEFAULT_GOALS);
  const [selectedDate, setSelectedDate] = useState<string>(getToday());
  // Meals the server knows for the selected day
  const [serverMeals, setMeals] = useState<MealEntry[]>([]);
  // Meals logged on this phone and not sent yet (see outbox.ts)
  const pendingMeals = useOutboxItems(userId, "meal.create");
  const meals = useMemo<MealEntry[]>(() => {
    const known = new Set(serverMeals.map((m) => m.id));
    const waiting = pendingMeals
      .filter((item) => item.payload.date === selectedDate && !known.has(item.id))
      .map((item) =>
        mapServerMeal({ ...item.payload, user_id: userId, logged_at: item.createdAt }),
      );
    return waiting.length > 0 ? [...serverMeals, ...waiting] : serverMeals;
  }, [serverMeals, pendingMeals, selectedDate, userId]);
  const [daily, setDaily] = useState<AlimentationDaily>(EMPTY_DAILY);
  const [isLoading, setIsLoading] = useState(true);

  // Water taps come in bursts: store each one at once, send after a pause
  const dailySendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Load goals for the signed-in user ──────────────────────────────────
  useEffect(() => {
    if (!userId) return;
    (async () => {
      try {
        const serverGoals = await api.getNutritionGoals();
        setGoals(mapServerGoals(serverGoals));
      } catch (error) {
        console.warn("[NutritionContext] Load goals failed:", error);
      }
    })();
  }, [userId]);

  // ── Load summary for selectedDate ──────────────────────────────────────
  const loadSummary = useCallback(
    async (date: string) => {
      setIsLoading(true);
      // Water / weight / notes changed on this phone and not sent yet. Read
      // after the request, so a change made while it was loading is kept.
      const readPending = async () =>
        userId ? pendingDailyFor(await outbox.list(userId).catch(() => []), date) : null;
      try {
        const summary = await api.getDailySummary(date);
        const rows = Array.isArray(summary?.meals) ? summary.meals : [];
        const pending = await readPending();
        setMeals(rows.map(mapServerMeal));
        setDaily(applyPendingDaily(mapServerDaily(summary?.daily), pending));
      } catch (error) {
        console.warn("[NutritionContext] Load summary failed:", error);
        const pending = await readPending();
        setMeals([]);
        setDaily(applyPendingDaily(EMPTY_DAILY, pending));
      } finally {
        setIsLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    if (!userId) return;
    loadSummary(selectedDate);
  }, [userId, selectedDate, loadSummary]);

  // A meal logged offline reached the server: show the server row in place of
  // the pending one (the day's copy on the phone is refreshed by syncRefresh.ts).
  const selectedDateRef = useRef(selectedDate);
  const cancelledMealsRef = useRef(new Set<string>());
  const refreshUserProfileRef = useRef(refreshUserProfile);
  useEffect(() => {
    selectedDateRef.current = selectedDate;
    refreshUserProfileRef.current = refreshUserProfile;
  }, [selectedDate, refreshUserProfile]);

  useEffect(
    () =>
      onItemSynced((item, response) => {
        // The server also updates the profile weight with the day's weight
        if (item.type === "daily.upsert" && item.payload.weight_kg !== undefined) {
          void refreshUserProfileRef.current();
        }
        if (item.type !== "meal.create") return;
        // Deleted by the user while it was being sent: remove it from the server
        if (cancelledMealsRef.current.delete(item.id)) {
          api.deleteMeal(item.id).catch(() => {});
          return;
        }
        const row = mapServerMeal(response);
        if (row.date === selectedDateRef.current) {
          setMeals((prev) => (prev.some((m) => m.id === row.id) ? prev : [...prev, row]));
        }
      }),
    [],
  );

  // ── Actions ────────────────────────────────────────────────────────────
  const selectDate = useCallback((date: string) => {
    setSelectedDate(date);
  }, []);

  const refresh = useCallback(async () => {
    await loadSummary(selectedDate);
  }, [loadSummary, selectedDate]);

  const addMeal = useCallback(
    async (meal: Omit<MealEntry, "id" | "userId" | "loggedAt">) => {
      if (!userId) throw new Error("Not signed in");
      // The id is fixed here: sending the same meal twice creates it once.
      // Stored on the phone first (throws if that fails), sent when online.
      const id = Crypto.randomUUID();
      await outbox.enqueue(userId, {
        id,
        type: "meal.create",
        payload: {
          id,
          date: meal.date,
          meal_type: meal.mealType,
          food_id: meal.foodId,
          food_name: meal.foodName,
          image_url: meal.imageUrl,
          servings: meal.servings,
          calories: meal.calories,
          protein: meal.protein,
          carbs: meal.carbs,
          fat: meal.fat,
          logged_at: new Date().toISOString(),
        },
      });
      kickSync();
    },
    [userId],
  );

  const removeMeal = useCallback(
    async (mealId: string) => {
      if (!userId) return;
      // Not sent yet: cancel it on the phone, there is nothing to delete online
      if (await outbox.remove(userId, mealId)) {
        cancelledMealsRef.current.add(mealId);
        return;
      }
      const prev = serverMeals;
      setMeals((m) => m.filter((x) => x.id !== mealId));
      try {
        await api.deleteMeal(mealId);
      } catch (error) {
        console.warn("[NutritionContext] deleteMeal failed, reverting:", error);
        setMeals(prev);
        Alert.alert(
          i18n.t("offline.actionFailedTitle"),
          i18n.t(
            error instanceof NetworkError
              ? "offline.needsConnection"
              : "offline.actionFailedMessage",
          ),
        );
      }
    },
    [userId, serverMeals],
  );

  const updateGoals = useCallback(async (patch: Partial<NutritionGoals>) => {
    const next = { ...goals, ...patch };
    setGoals(next);
    try {
      await api.updateNutritionGoals({
        calorie_goal: next.calorieGoal,
        protein_goal: next.proteinGoal,
        carbs_goal: next.carbsGoal,
        fat_goal: next.fatGoal,
      });
    } catch (error) {
      console.warn("[NutritionContext] updateGoals failed:", error);
    }
  }, [goals]);

  // ── Water / weight / notes (outbox, latest value per day) ──────────────
  const saveDaily = useCallback(
    (payload: { water_ml?: number; weight_kg?: number; notes?: string }) => {
      if (!userId) return;
      const date = selectedDate;
      outbox
        .upsert(userId, {
          id: dailyOutboxId(date),
          type: "daily.upsert",
          payload: { date, ...payload },
        })
        .then(() => {
          if (dailySendTimerRef.current) clearTimeout(dailySendTimerRef.current);
          dailySendTimerRef.current = setTimeout(() => kickSync(), 400);
        })
        .catch((err) => {
          // Not even stored on the phone: say so rather than show a value
          // that will be gone at the next reload
          console.warn("[NutritionContext] saveDaily failed:", err);
          Alert.alert(
            i18n.t("offline.actionFailedTitle"),
            i18n.t("offline.actionFailedMessage"),
          );
        });
    },
    [userId, selectedDate],
  );

  const setWater = useCallback((ml: number) => {
    const value = Math.max(0, Math.round(ml));
    setDaily((d) => ({ ...d, waterMl: value }));
    saveDaily({ water_ml: value });
  }, [saveDaily]);

  const setWeight = useCallback((kg: number) => {
    const value = Math.max(0, kg);
    setDaily((d) => ({ ...d, weightKg: value }));
    saveDaily({ weight_kg: value });
  }, [saveDaily]);

  const addNote = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const nextNotes = [trimmed, ...daily.notes];
    setDaily((d) => ({ ...d, notes: nextNotes }));
    saveDaily({ notes: JSON.stringify(nextNotes) });
  }, [daily.notes, saveDaily]);

  // ── Computed summary ───────────────────────────────────────────────────
  const todaySummary = useMemo<DailyNutritionSummary>(() => {
    const totals = meals.reduce(
      (acc, m) => ({
        calories: acc.calories + m.calories,
        protein: acc.protein + m.protein,
        carbs: acc.carbs + m.carbs,
        fat: acc.fat + m.fat,
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 },
    );
    return {
      date: selectedDate,
      totalCalories: totals.calories,
      totalProtein: totals.protein,
      totalCarbs: totals.carbs,
      totalFat: totals.fat,
      meals,
      daily,
    };
  }, [selectedDate, meals, daily]);

  const value = useMemo(
    () => ({
      goals,
      selectedDate,
      todayMeals: meals,
      todaySummary,
      daily,
      isLoading,
      selectDate,
      refresh,
      addMeal,
      removeMeal,
      updateGoals,
      setWater,
      setWeight,
      addNote,
    }),
    [
      goals,
      selectedDate,
      meals,
      todaySummary,
      daily,
      isLoading,
      selectDate,
      refresh,
      addMeal,
      removeMeal,
      updateGoals,
      setWater,
      setWeight,
      addNote,
    ],
  );

  return (
    <NutritionContext.Provider value={value}>
      {children}
    </NutritionContext.Provider>
  );
}

export function useNutrition() {
  const context = useContext(NutritionContext);
  if (!context) {
    throw new Error("useNutrition must be used within NutritionProvider");
  }
  return context;
}
