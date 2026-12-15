import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Image,
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  UIManager,
  View,
} from "react-native";
import { Text } from "../../components/ui/ScaledText";
import Svg, { Circle } from "react-native-svg";
import AnimatedScreen from "../../components/ui/AnimatedScreen";
import { FONTS } from "../../constants/fonts";
import { Theme } from "../../constants/themes";
import { useAuth } from "../../contexts/AuthContext";
import { useHealth } from "../../contexts/HealthContext";
import { useNutrition } from "../../contexts/NutritionContext";
import { useTheme } from "../../contexts/ThemeContext";
import { TutorialTarget } from "../../contexts/TutorialTargetContext";
import LastUpdatedNote from "../../components/ui/LastUpdatedNote";
import { api, nutritionSummaryPath } from "../../services/api";
import type { MealType } from "../../services/nutritionApi";
import { WeightHistory } from "../../services/weightHistory";
import {
  ageFromDateOfBirth,
  computeWaterGoalMl,
} from "../../utils/nutritionGoals";
import { toLocalDateKey } from "../../utils/dateFormatter";

if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const DEFAULT_WATER_GOAL_ML = 2000;
const GLASS_STEP_ML = 250;
const DEFAULT_TOTAL_GLASSES = 8;
const DEFAULT_WEIGHT_KG = 70;
const DEFAULT_WEIGHT_TARGET = 65;
const NAVY_CARD = "#0A1628";
const NAVY_CARD_LIGHT = "#1A2F50";
const NAVY_CARD_DEEP = "#07101F";
const NAVY_TEXT_MUTED = "rgba(255,255,255,0.72)";
const NAVY_TEXT_SOFT = "rgba(255,255,255,0.55)";

const MEAL_TABS: {
  type: MealType;
  emoji: string;
  ratio: number;
}[] = [
  { type: "breakfast", emoji: "🥐", ratio: 0.25 },
  { type: "lunch", emoji: "🍝", ratio: 0.35 },
  { type: "dinner", emoji: "🥩", ratio: 0.3 },
  { type: "snack", emoji: "🍎", ratio: 0.1 },
];

const SHORT_DAY = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
const MONTHS = [
  "Janvier",
  "Février",
  "Mars",
  "Avril",
  "Mai",
  "Juin",
  "Juillet",
  "Août",
  "Septembre",
  "Octobre",
  "Novembre",
  "Décembre",
];

function toISODate(d: Date): string {
  return toLocalDateKey(d);
}

function fromISODate(s: string): Date {
  const [y, m, day] = s.split("-").map(Number);
  return new Date(y, (m || 1) - 1, day || 1);
}

// ── Ring ────────────────────────────────────────────────────────────────────
function Ring({
  pct,
  size,
  strokeWidth,
  color,
  bgColor,
  children,
}: {
  pct: number;
  size: number;
  strokeWidth: number;
  color: string;
  bgColor: string;
  children?: React.ReactNode;
}) {
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const o = c * (1 - Math.min(pct, 1));
  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Svg width={size} height={size} style={{ position: "absolute" }}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={bgColor}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${c}`}
          strokeDashoffset={o}
          rotation="-90"
          origin={`${size / 2}, ${size / 2}`}
        />
      </Svg>
      {children}
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
export default function Alimentation() {
  const router = useRouter();
  const { theme, themeType } = useTheme();
  const { t, i18n } = useTranslation();
  const isFr = i18n.language?.startsWith("fr");
  const { todayCaloriesBurned } = useHealth();
  const { userProfile, refreshUserProfile } = useAuth();
  const {
    goals,
    selectedDate,
    todayMeals,
    todaySummary,
    daily,
    selectDate,
    removeMeal,
    setWater,
    setWeight,
    addNote,
  } = useNutrition();
  const styles = createStyles(theme);

  const selectedDateObj = useMemo(
    () => fromISODate(selectedDate),
    [selectedDate],
  );
  const [noteInput, setNoteInput] = useState("");
  const [expandedMeals, setExpandedMeals] = useState<Record<MealType, boolean>>(
    {
      breakfast: false,
      lunch: false,
      dinner: false,
      snack: false,
    },
  );
  const chevronOpacityRefs = useRef<Record<MealType, Animated.Value>>({
    breakfast: new Animated.Value(1),
    lunch: new Animated.Value(1),
    dinner: new Animated.Value(1),
    snack: new Animated.Value(1),
  });
  const toggleMealExpanded = (type: MealType) => {
    LayoutAnimation.configureNext(
      LayoutAnimation.create(
        220,
        LayoutAnimation.Types.easeInEaseOut,
        LayoutAnimation.Properties.opacity,
      ),
    );
    setExpandedMeals((prev) => ({ ...prev, [type]: !prev[type] }));
    const opacity = chevronOpacityRefs.current[type];
    Animated.sequence([
      Animated.timing(opacity, {
        toValue: 0.2,
        duration: 120,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 220,
        useNativeDriver: true,
      }),
    ]).start();
  };
  const [localWeight, setLocalWeight] = useState<number | null>(null);
  const [localTargetWeight, setLocalTargetWeight] = useState<number | null>(null);
  const [isSavingWeight, setIsSavingWeight] = useState(false);

  useFocusEffect(
    useCallback(() => {
      refreshUserProfile().catch(() => {});
      Promise.all([
        AsyncStorage.getItem("@hylift_food_weight_current"),
        AsyncStorage.getItem("@hylift_weight"),
        AsyncStorage.getItem("@hylift_food_weight_target"),
        AsyncStorage.getItem("@hylift_target_weight"),
      ]).then(([fcw, w, ftw, tw]) => {
        const resolvedW = fcw || w;
        if (resolvedW) {
          const parsedW = parseFloat(resolvedW);
          if (!isNaN(parsedW) && parsedW > 0) setLocalWeight(parsedW);
        }
        const resolvedTw = ftw || tw;
        if (resolvedTw) {
          const parsedTw = parseFloat(resolvedTw);
          if (!isNaN(parsedTw) && parsedTw > 0) setLocalTargetWeight(parsedTw);
        }
      });
    }, [refreshUserProfile])
  );

  const weightTarget =
    userProfile?.target_weight_kg ?? localTargetWeight ?? DEFAULT_WEIGHT_TARGET;

  const waterMl = daily.waterMl;
  const weightCurrent =
    localWeight ?? userProfile?.weight_kg ?? daily.weightKg ?? DEFAULT_WEIGHT_KG;
  const dailyNotes = daily.notes;

  const waterGoalMl = useMemo(
    () =>
      computeWaterGoalMl({
        weightKg: localWeight ?? userProfile?.weight_kg ?? daily.weightKg,
        heightCm: userProfile?.height_cm,
        age: ageFromDateOfBirth(userProfile?.date_of_birth),
        gender: userProfile?.gender,
        activityLevel: userProfile?.experience_level,
        workoutFrequency: userProfile?.workout_frequency,
        weightGoal: userProfile?.fitness_goal,
      }) || DEFAULT_WATER_GOAL_ML,
    [userProfile, localWeight, daily.weightKg],
  );
  const totalGlasses = Math.max(
    DEFAULT_TOTAL_GLASSES,
    Math.ceil(waterGoalMl / GLASS_STEP_ML),
  );

  const caloriesEaten = todaySummary.totalCalories;
  const caloriesBurned = todayCaloriesBurned;
  const caloriesRemaining = Math.max(
    goals.calorieGoal - caloriesEaten + caloriesBurned,
    0,
  );
  const getMealsForType = (type: MealType) =>
    todayMeals.filter((m) => m.mealType === type);
  const getMealTypeCalories = (type: MealType) =>
    getMealsForType(type).reduce((s, m) => s + m.calories, 0);
  const getMealTypeMacros = (type: MealType) =>
    getMealsForType(type).reduce(
      (acc, meal) => ({
        protein: acc.protein + meal.protein,
        fat: acc.fat + meal.fat,
        carbs: acc.carbs + meal.carbs,
      }),
      { protein: 0, fat: 0, carbs: 0 },
    );
  const mealCalorieGoal = (ratio: number) =>
    Math.round(goals.calorieGoal * ratio);
  const openFoodSearch = (mealType: MealType) =>
    router.push(
      `/food-search?mealType=${mealType}&date=${selectedDate}` as any,
    );

  const saveWeightDebouncedRef = useRef<NodeJS.Timeout | null>(null);

  const adjustWeight = (nextWeight: number) => {
    const rounded = Math.round(nextWeight * 10) / 10;
    const clamped = Math.min(300, Math.max(30, rounded));
    setLocalWeight(clamped);
    setWeight(clamped);

    if (saveWeightDebouncedRef.current) {
      clearTimeout(saveWeightDebouncedRef.current);
    }

    saveWeightDebouncedRef.current = setTimeout(async () => {
      try {
        setIsSavingWeight(true);
        await Promise.all([
          api.updateProfile({ weight_kg: clamped }),
          WeightHistory.log(clamped),
          AsyncStorage.setItem("@hylift_weight", String(clamped)),
          AsyncStorage.setItem("@hylift_food_weight_current", String(clamped)),
        ]);
        await refreshUserProfile();
      } catch (err) {
        console.warn("[Alimentation] updateProfile(weight) failed:", err);
      } finally {
        setIsSavingWeight(false);
      }
    }, 500);
  };

  const handleAddNote = () => {
    const trimmed = noteInput.trim();
    if (!trimmed) return;
    addNote(trimmed);
    setNoteInput("");
  };

  const waterGlasses = Math.floor(waterMl / GLASS_STEP_ML);

  const shiftDate = (delta: number) => {
    const d = new Date(selectedDateObj);
    d.setDate(d.getDate() + delta);
    selectDate(toISODate(d));
  };

  const isTodaySelected = toISODate(new Date()) === selectedDate;

  const formattedCardDate = useMemo(() => {
    const daysFr = [
      "DIMANCHE",
      "LUNDI",
      "MARDI",
      "MERCREDI",
      "JEUDI",
      "VENDREDI",
      "SAMEDI",
    ];
    const daysEn = [
      "SUNDAY",
      "MONDAY",
      "TUESDAY",
      "WEDNESDAY",
      "THURSDAY",
      "FRIDAY",
      "SATURDAY",
    ];
    const monthsFr = [
      "JANV",
      "FÉVR",
      "MARS",
      "AVR",
      "MAI",
      "JUIN",
      "JUIL",
      "AOÛT",
      "SEPT",
      "OCT",
      "NOV",
      "DÉC",
    ];
    const monthsEn = [
      "JAN",
      "FEB",
      "MAR",
      "APR",
      "MAY",
      "JUN",
      "JUL",
      "AUG",
      "SEP",
      "OCT",
      "NOV",
      "DEC",
    ];

    const dayName = isFr
      ? daysFr[selectedDateObj.getDay()]
      : daysEn[selectedDateObj.getDay()];
    const dayNum = selectedDateObj.getDate();
    const monthName = isFr
      ? monthsFr[selectedDateObj.getMonth()]
      : monthsEn[selectedDateObj.getMonth()];
    return `${dayName} · ${dayNum} ${monthName}`;
  }, [selectedDateObj, isFr]);

  return (
    <AnimatedScreen style={styles.container}>
      {themeType === "female" && (
        <Image
          source={require("../../../assets/girly.png")}
          style={styles.bgOverlay}
          resizeMode="cover"
        />
      )}

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {/* ── Header ──────────────────────────────────────────── */}
        <View style={styles.header}>
          <View>
            <Text style={styles.headerTitle}>
              {isTodaySelected
                ? isFr
                  ? "Aujourd'hui"
                  : "Today"
                : SHORT_DAY[selectedDateObj.getDay()] +
                  " " +
                  selectedDateObj.getDate()}
            </Text>
            <Text style={styles.headerSub}>
              {selectedDateObj.getDate()} {MONTHS[selectedDateObj.getMonth()]}{" "}
              {selectedDateObj.getFullYear()}
            </Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => router.push("/alimentation-history" as any)}
              style={({ pressed }) => [
                styles.headerIconBtn,
                pressed && { opacity: 0.8, transform: [{ scale: 0.95 }] },
              ]}
              hitSlop={8}
            >
              <Ionicons name="time-outline" size={18} color="#FFFFFF" />
            </Pressable>
            <Pressable
              onPress={() => shiftDate(-1)}
              style={({ pressed }) => [
                styles.headerIconBtn,
                pressed && { opacity: 0.8, transform: [{ scale: 0.95 }] },
              ]}
              hitSlop={8}
            >
              <Ionicons name="chevron-back" size={18} color="#FFFFFF" />
            </Pressable>
            <Pressable
              onPress={() => shiftDate(1)}
              style={({ pressed }) => [
                styles.headerIconBtn,
                pressed && { opacity: 0.8, transform: [{ scale: 0.95 }] },
              ]}
              hitSlop={8}
            >
              <Ionicons name="chevron-forward" size={18} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>

        <LastUpdatedNote copyName={nutritionSummaryPath(selectedDate)} />

        {/* ── Nouveau Résumé "Mes calories" ────────────────────── */}
        <View style={styles.calorieCard}>
          {/* Header de la carte */}
          <View style={styles.calorieCardHeader}>
            <Text style={styles.calorieCardTitle}>
              {isFr ? "Mes calories" : "My calories"}
            </Text>
            <View style={styles.calorieCardDateWrap}>
              <View style={styles.calorieCardGreenDot} />
              <Text style={styles.calorieCardDateText}>{formattedCardDate}</Text>
            </View>
          </View>

          {/* Corps de la carte */}
          <View style={styles.calorieCardBody}>
            {/* Colonne Gauche : Cercle Jauge Restantes */}
            <View style={styles.calorieGaugeWrap}>
              <Ring
                pct={
                  goals.calorieGoal + caloriesBurned > 0
                    ? Math.min(
                        caloriesEaten / (goals.calorieGoal + caloriesBurned),
                        1,
                      )
                    : 0
                }
                size={126}
                strokeWidth={11}
                color="#F97316"
                bgColor="#1A2F50"
              >
                <Text style={styles.calorieRingLabel}>
                  {isFr ? "RESTANTES" : "REMAINING"}
                </Text>
                <Text style={styles.calorieRingValue}>
                  {Math.round(caloriesRemaining).toLocaleString(
                    isFr ? "fr-FR" : "en-US",
                  )}
                </Text>
                <Text style={styles.calorieRingUnit}>kcal</Text>
              </Ring>
            </View>

            {/* Colonne Droite : 2 Pilules Stat + 3 Lignes Macros */}
            <View style={styles.calorieRightCol}>
              {/* 2 Pilules Stat : Mangées & Brûlées */}
              <View style={styles.calorieStatRow}>
                {/* Pilule Mangées */}
                <View style={styles.calorieStatPillEaten}>
                  <Text style={styles.calorieStatValueEaten}>
                    {Math.round(caloriesEaten)}
                  </Text>
                  <View style={styles.calorieStatLabelRow}>
                    <Text style={styles.calorieStatEmoji}>🍽️</Text>
                    <Text style={styles.calorieStatLabel}>
                      {isFr ? "MANGÉES" : "EATEN"}
                    </Text>
                  </View>
                </View>

                {/* Pilule Brûlées */}
                <View style={styles.calorieStatPillBurned}>
                  <Text style={styles.calorieStatValueBurned}>
                    {Math.round(caloriesBurned)}
                  </Text>
                  <View style={styles.calorieStatLabelRow}>
                    <Text style={styles.calorieStatEmoji}>🔥</Text>
                    <Text style={styles.calorieStatLabel}>
                      {isFr ? "BRÛLÉES" : "BURNED"}
                    </Text>
                  </View>
                </View>
              </View>

              {/* 3 Lignes Macros : Protéines, Glucides, Lipides */}
              <View style={styles.macroList}>
                {[
                  {
                    key: "protein",
                    label: isFr ? "Protéines" : "Protein",
                    emoji: "💪",
                    current: todaySummary.totalProtein,
                    goal: goals.proteinGoal,
                    color: "#8B5CF6",
                  },
                  {
                    key: "carbs",
                    label: isFr ? "Glucides" : "Carbs",
                    emoji: "🌾",
                    current: todaySummary.totalCarbs,
                    goal: goals.carbsGoal,
                    color: "#F59E0B",
                  },
                  {
                    key: "fat",
                    label: isFr ? "Lipides" : "Fat",
                    emoji: "🥑",
                    current: todaySummary.totalFat,
                    goal: goals.fatGoal,
                    color: "#EF4444",
                  },
                ].map((m) => {
                  const pct = m.goal > 0 ? Math.min(m.current / m.goal, 1) : 0;
                  return (
                    <View key={m.key} style={styles.macroRow}>
                      <View style={styles.macroRowLeft}>
                        <Text style={styles.macroEmoji}>{m.emoji}</Text>
                        <Text style={styles.macroLabel}>{m.label}</Text>
                      </View>
                      <View style={styles.macroBarTrack}>
                        <View
                          style={[
                            styles.macroBarFill,
                            {
                              width: `${pct * 100}%`,
                              backgroundColor: m.color,
                            },
                          ]}
                        />
                      </View>
                      <Text style={styles.macroValueText}>
                        {Math.round(m.current)} / {m.goal}g
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          </View>
        </View>

        {/* ── Alimentation ───────────────────────────────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {isFr ? "Alimentation" : "Food"}
          </Text>
        </View>

        <View style={styles.mealsBlock}>
          {MEAL_TABS.map((item, index) => {
            const meals = getMealsForType(item.type);
            const consumed = getMealTypeCalories(item.type);
            const macros = getMealTypeMacros(item.type);
            const target = mealCalorieGoal(item.ratio);

            const isExpanded = expandedMeals[item.type];
            const isLast = index === MEAL_TABS.length - 1;
            return (
              <View key={item.type}>
                <Pressable
                  style={styles.mealRow}
                  onPress={() => toggleMealExpanded(item.type)}
                >
                  <Text style={styles.mealEmoji}>{item.emoji}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.mealName}>
                      {t(`food.${item.type}`)}
                    </Text>
                    <Text style={styles.mealKcal}>
                      {Math.round(consumed)} / {target} kcal
                    </Text>
                    <View style={styles.mealMacroRow}>
                      <Text style={styles.mealMacroText} numberOfLines={1}>
                        {isFr ? "Prot" : "Protein"} {Math.round(macros.protein)}
                        g
                      </Text>
                      <Text style={styles.mealMacroText} numberOfLines={1}>
                        {isFr ? "Lip" : "Fat"} {Math.round(macros.fat)}g
                      </Text>
                      <Text style={styles.mealMacroText} numberOfLines={1}>
                        {isFr ? "Gluc" : "Carbs"} {Math.round(macros.carbs)}g
                      </Text>
                    </View>
                  </View>
                  <View style={styles.mealActionsCol}>
                    <TutorialTarget
                      id={
                        item.type === "breakfast"
                          ? "alimentation.breakfastAddButton"
                          : `alimentation.${item.type}AddButton`
                      }
                      style={styles.mealPlusTarget}
                    >
                      <Pressable
                        style={styles.mealPlusBtn}
                        onPress={() => openFoodSearch(item.type)}
                      >
                        <Ionicons
                          name="add-circle-outline"
                          size={28}
                          color="#FFFFFF"
                        />
                      </Pressable>
                    </TutorialTarget>
                    <Pressable
                      style={styles.mealChevronBtn}
                      onPress={() => toggleMealExpanded(item.type)}
                      hitSlop={8}
                    >
                      <Animated.View
                        style={{
                          opacity: chevronOpacityRefs.current[item.type],
                        }}
                      >
                        <Ionicons
                          name={isExpanded ? "chevron-up" : "chevron-down"}
                          size={22}
                          color="#FFFFFF"
                        />
                      </Animated.View>
                    </Pressable>
                  </View>
                </Pressable>

                {isExpanded && meals.length === 0 && (
                  <View style={styles.foodEmpty}>
                    <Text style={styles.foodEmptyText}>
                      {isFr
                        ? "Aucun aliment ajouté pour ce repas."
                        : "No food added for this meal yet."}
                    </Text>
                  </View>
                )}

                {isExpanded &&
                  meals.length > 0 &&
                  meals.map((meal) => (
                    <View key={meal.id} style={styles.foodItem}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.foodName} numberOfLines={1}>
                          {meal.foodName}
                        </Text>
                        <Text style={styles.foodInfo}>
                          {Math.round(meal.calories)} kcal |{" "}
                          {isFr ? "Prot" : "Protein"} {Math.round(meal.protein)}
                          g{" | "}
                          {isFr ? "Lip" : "Fat"} {Math.round(meal.fat)}g{" | "}
                          {isFr ? "Gluc" : "Carbs"} {Math.round(meal.carbs)}g
                        </Text>
                      </View>
                      <Pressable
                        hitSlop={8}
                        onPress={() => removeMeal(meal.id)}
                      >
                        <Ionicons
                          name="close-circle"
                          size={20}
                          color={`${theme.foreground.gray}50`}
                        />
                      </Pressable>
                    </View>
                  ))}

                {!isLast && <View style={styles.mealDivider} />}
              </View>
            );
          })}
        </View>

        {/* ── Données corporelles ────────────────────────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {isFr ? "Données corporelles" : "Body Data"}
          </Text>
        </View>

        <View style={styles.weightCard}>
          <Text style={styles.weightLabel}>{isFr ? "Poids" : "Weight"}</Text>
          <Text style={styles.weightGoal}>
            {isFr ? "Objectif" : "Goal"} : {weightTarget} kg
          </Text>
          <View style={styles.weightRow}>
            <Pressable
              style={({ pressed }) => [
                styles.weightBtn,
                pressed && { opacity: 0.6, transform: [{ scale: 0.92 }] },
              ]}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              onPress={() => adjustWeight(Math.max(30, weightCurrent - 0.1))}
            >
              <Ionicons
                name="remove-circle-outline"
                size={32}
                color="#FFFFFF"
              />
            </Pressable>
            <Text style={styles.weightValue}>{weightCurrent.toFixed(1)} kg</Text>
            <Pressable
              style={({ pressed }) => [
                styles.weightBtn,
                pressed && { opacity: 0.6, transform: [{ scale: 0.92 }] },
              ]}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              onPress={() => adjustWeight(Math.min(300, weightCurrent + 0.1))}
            >
              <Ionicons name="add-circle-outline" size={32} color="#FFFFFF" />
            </Pressable>
          </View>

          <Pressable
            style={styles.weightSaveBtn}
            onPress={() => router.push("/body-measurements" as any)}
          >
            <Ionicons name="body-outline" size={18} color="#fff" />
            <Text style={styles.weightSaveText}>
              {isFr ? "Données corporelles" : "Body measurements"}
            </Text>
          </Pressable>
        </View>
        {/* ── Suivi eau ──────────────────────────────────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {isFr ? "Suivi de la consommation d'eau" : "Water Tracking"}
          </Text>
        </View>

        <View style={styles.waterCard}>
          <Text style={styles.waterTitle}>{isFr ? "Eau" : "Water"}</Text>
          <Text style={styles.waterGoal}>
            {isFr ? "Objectif" : "Goal"} : {(waterGoalMl / 1000).toFixed(2)}{" "}
            {isFr ? "litres" : "liters"}
          </Text>
          <Text style={styles.waterValue}>{(waterMl / 1000).toFixed(2)} L</Text>

          <View style={styles.glassRow}>
            {Array.from({ length: totalGlasses }, (_, i) => (
              <Pressable
                key={i}
                onPress={() => setWater((i + 1) * GLASS_STEP_ML)}
              >
                <Ionicons
                  name={i < waterGlasses ? "water" : "water-outline"}
                  size={28}
                  color={i < waterGlasses ? "#FFFFFF" : NAVY_TEXT_SOFT}
                />
              </Pressable>
            ))}
          </View>

          <View style={styles.waterBtns}>
            <Pressable
              style={styles.waterBtn}
              onPress={() => setWater(Math.max(0, waterMl - GLASS_STEP_ML))}
            >
              <Ionicons name="remove" size={18} color={NAVY_TEXT_MUTED} />
            </Pressable>
            <Pressable
              style={[styles.waterBtn, styles.waterBtnPrimary]}
              onPress={() =>
                setWater(Math.min(10000, waterMl + GLASS_STEP_ML))
              }
            >
              <Ionicons name="add" size={18} color="#fff" />
            </Pressable>
          </View>
        </View>

        {/* ── Notes ──────────────────────────────────────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Notes</Text>
        </View>

        <View style={styles.noteCard}>
          <Text style={styles.notePrompt}>
            {isFr
              ? "Comment s'est passée votre journée ?"
              : "How was your day?"}
          </Text>
          <Text style={styles.notePromptSub}>
            {isFr
              ? "Gardez un oeil sur votre santé et vos émotions."
              : "Keep an eye on your health and emotions."}
          </Text>

          <View style={styles.noteInputRow}>
            <TextInput
              style={styles.noteInput}
              placeholder={isFr ? "Ajouter une note" : "Add a note"}
              placeholderTextColor={theme.foreground.gray}
              value={noteInput}
              onChangeText={setNoteInput}
              onSubmitEditing={handleAddNote}
            />
            <Pressable style={styles.noteSendBtn} onPress={handleAddNote}>
              <Ionicons name="send" size={16} color="#fff" />
            </Pressable>
          </View>

          {dailyNotes.map((note, i) => (
            <View key={`${note}-${i}`} style={styles.noteItem}>
              <Text style={styles.noteText}>{note}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </AnimatedScreen>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────
function createStyles(theme: Theme) {
  const navyCard = {
    backgroundColor: NAVY_CARD,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    borderBottomWidth: 3,
    borderBottomColor: "rgba(0,0,0,0.24)",
    ...(Platform.OS === "ios"
      ? {
          shadowColor: NAVY_CARD,
          shadowOpacity: 0.26,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 8 },
        }
      : { elevation: 5 }),
  } as const;

  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.background.dark },
    bgOverlay: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: "100%",
      height: "100%",
      opacity: 0.3,
    },
    scrollContent: { paddingBottom: 100, paddingTop: 8 },

    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 20,
      paddingVertical: 10,
    },
    headerTitle: {
      fontFamily: FONTS.extraBold,
      fontSize: 24,
      color: theme.foreground.white,
    },
    headerSub: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: theme.foreground.gray,
      marginTop: 2,
    },
    headerActions: { flexDirection: "row", gap: 7 },
    headerIconBtn: {
      width: 36,
      height: 36,
      borderRadius: 11,
      backgroundColor: NAVY_CARD,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.12)",
      alignItems: "center",
      justifyContent: "center",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.15,
      shadowRadius: 4,
      elevation: 2,
    },

    sectionHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 20,
      marginTop: 18,
      marginBottom: 10,
    },
    sectionTitle: {
      fontFamily: FONTS.extraBold,
      fontSize: 17,
      color: theme.foreground.white,
    },
    sectionLink: {
      fontFamily: FONTS.bold,
      fontSize: 13,
      color: theme.primary.light,
    },

    calorieCard: {
      marginHorizontal: 16,
      backgroundColor: NAVY_CARD,
      borderRadius: 22,
      paddingVertical: 18,
      paddingHorizontal: 16,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.12)",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
      elevation: 6,
    },
    calorieCardHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 16,
    },
    calorieCardTitle: {
      fontFamily: FONTS.bold,
      fontSize: 19,
      color: "#FFFFFF",
    },
    calorieCardDateWrap: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    calorieCardGreenDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
      backgroundColor: "#22C55E",
    },
    calorieCardDateText: {
      fontFamily: FONTS.bold,
      fontSize: 11,
      color: NAVY_TEXT_MUTED,
      letterSpacing: 0.8,
      textTransform: "uppercase",
    },
    calorieCardBody: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
    },
    calorieGaugeWrap: {
      width: 126,
      height: 126,
      alignItems: "center",
      justifyContent: "center",
    },
    calorieRingLabel: {
      fontFamily: FONTS.bold,
      fontSize: 9.5,
      color: NAVY_TEXT_MUTED,
      letterSpacing: 0.8,
      textTransform: "uppercase",
      marginBottom: 1,
    },
    calorieRingValue: {
      fontFamily: FONTS.extraBold,
      fontSize: 24,
      color: "#FFFFFF",
      includeFontPadding: false,
    },
    calorieRingUnit: {
      fontFamily: FONTS.semiBold,
      fontSize: 12,
      color: "#FB923C",
      marginTop: -2,
    },
    calorieRightCol: {
      flex: 1,
      flexDirection: "column",
      gap: 10,
    },
    calorieStatRow: {
      flexDirection: "row",
      gap: 8,
    },
    calorieStatPillEaten: {
      flex: 1,
      backgroundColor: NAVY_CARD_DEEP,
      borderRadius: 12,
      paddingVertical: 7,
      paddingHorizontal: 6,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.08)",
    },
    calorieStatValueEaten: {
      fontFamily: FONTS.extraBold,
      fontSize: 17,
      color: "#F97316",
      includeFontPadding: false,
    },
    calorieStatPillBurned: {
      flex: 1,
      backgroundColor: NAVY_CARD_DEEP,
      borderRadius: 12,
      paddingVertical: 7,
      paddingHorizontal: 6,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.08)",
    },
    calorieStatValueBurned: {
      fontFamily: FONTS.extraBold,
      fontSize: 17,
      color: "#10B981",
      includeFontPadding: false,
    },
    calorieStatLabelRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      marginTop: 2,
    },
    calorieStatEmoji: {
      fontSize: 10,
    },
    calorieStatLabel: {
      fontFamily: FONTS.bold,
      fontSize: 9.5,
      color: NAVY_TEXT_MUTED,
      letterSpacing: 0.4,
      textTransform: "uppercase",
    },
    macroList: {
      flexDirection: "column",
      gap: 7,
    },
    macroRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    macroRowLeft: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      width: 72,
    },
    macroEmoji: {
      fontSize: 12,
    },
    macroLabel: {
      fontFamily: FONTS.medium,
      fontSize: 11.5,
      color: "#FFFFFF",
    },
    macroBarTrack: {
      flex: 1,
      height: 5,
      borderRadius: 3,
      backgroundColor: "rgba(255,255,255,0.12)",
      marginHorizontal: 6,
      overflow: "hidden",
    },
    macroBarFill: {
      height: "100%",
      borderRadius: 3,
    },
    macroValueText: {
      fontFamily: FONTS.semiBold,
      fontSize: 11.5,
      color: "#E4E4E7",
      minWidth: 60,
      textAlign: "right",
    },

    mealsBlock: {
      marginHorizontal: 20,
      borderRadius: 12,
      overflow: "hidden",
      ...navyCard,
    },
    mealDivider: {
      height: 2,
      backgroundColor: "rgba(255,255,255,0.22)",
      marginHorizontal: 14,
    },
    mealRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingVertical: 14,
      paddingHorizontal: 14,
    },
    mealEmoji: { fontSize: 24 },
    mealName: {
      fontFamily: FONTS.bold,
      fontSize: 14,
      color: "#FFFFFF",
      textTransform: "capitalize",
    },
    mealKcal: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: NAVY_TEXT_MUTED,
      marginTop: 1,
    },
    mealMacroRow: {
      flexDirection: "row",
      gap: 6,
      marginTop: 6,
    },
    mealMacroText: {
      flex: 1,
      height: 22,
      lineHeight: 22,
      textAlign: "center",
      textAlignVertical: "center",
      fontFamily: FONTS.medium,
      fontSize: 10,
      color: NAVY_TEXT_MUTED,
      backgroundColor: "rgba(255,255,255,0.10)",
      borderRadius: 6,
      paddingHorizontal: 6,
      paddingVertical: 0,
      overflow: "hidden",
    },
    mealActionsCol: {
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
    },
    mealPlusTarget: {
      alignSelf: "center",
    },
    mealPlusBtn: { padding: 4 },
    mealChevronBtn: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      alignItems: "center",
      justifyContent: "center",
    },
    foodItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: `${theme.foreground.gray}12`,
    },
    foodName: {
      fontFamily: FONTS.medium,
      fontSize: 13,
      color: "#FFFFFF",
    },
    foodInfo: {
      fontFamily: FONTS.regular,
      fontSize: 11,
      color: "#FFFFFF",
      marginTop: 1,
    },
    foodEmpty: {
      paddingVertical: 10,
      paddingHorizontal: 14,
    },
    foodEmptyText: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: NAVY_TEXT_SOFT,
      fontStyle: "italic",
    },

    waterCard: {
      marginHorizontal: 20,
      padding: 18,
      borderRadius: 12,
      alignItems: "center",
      ...navyCard,
    },
    waterTitle: {
      fontFamily: FONTS.bold,
      fontSize: 15,
      color: "#FFFFFF",
    },
    waterGoal: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: NAVY_TEXT_MUTED,
      marginTop: 2,
    },
    waterValue: {
      fontFamily: FONTS.extraBold,
      fontSize: 28,
      color: "#FFFFFF",
      marginTop: 8,
    },
    glassRow: {
      flexDirection: "row",
      gap: 6,
      marginTop: 14,
      flexWrap: "wrap",
      justifyContent: "center",
    },
    waterBtns: { flexDirection: "row", gap: 12, marginTop: 14 },
    waterBtn: {
      width: 36,
      height: 36,
      borderRadius: 12,
      backgroundColor: NAVY_CARD_DEEP,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.14)",
      alignItems: "center",
      justifyContent: "center",
    },
    waterBtnPrimary: {
      backgroundColor: NAVY_CARD_LIGHT,
      borderColor: "rgba(255,255,255,0.18)",
    },

    weightCard: {
      marginHorizontal: 20,
      padding: 18,
      borderRadius: 12,
      alignItems: "center",
      ...navyCard,
    },
    weightLabel: {
      fontFamily: FONTS.bold,
      fontSize: 15,
      color: "#FFFFFF",
    },
    weightGoal: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: NAVY_TEXT_MUTED,
      marginTop: 2,
    },
    weightRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 24,
      marginTop: 12,
    },
    weightValue: {
      fontFamily: FONTS.extraBold,
      fontSize: 28,
      color: "#FFFFFF",
    },
    weightInput: {
      fontFamily: FONTS.extraBold,
      fontSize: 28,
      color: "#FFFFFF",
      minWidth: 110,
      textAlign: "center",
      paddingVertical: 4,
      paddingHorizontal: 12,
      borderRadius: 10,
      backgroundColor: NAVY_CARD_DEEP,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.14)",
    },
    weightBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: "rgba(255,255,255,0.06)",
      alignItems: "center",
      justifyContent: "center",
    },
    weightSaveBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      marginTop: 16,
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 12,
      backgroundColor: NAVY_CARD_LIGHT,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.16)",
    },
    weightSaveText: {
      fontFamily: FONTS.bold,
      fontSize: 13,
      color: "#fff",
    },

    noteCard: {
      marginHorizontal: 20,
      padding: 18,
      borderRadius: 12,
      marginBottom: 16,
      ...navyCard,
    },
    notePrompt: {
      fontFamily: FONTS.bold,
      fontSize: 14,
      color: "#FFFFFF",
      textAlign: "center",
    },
    notePromptSub: {
      fontFamily: FONTS.regular,
      fontSize: 12,
      color: NAVY_TEXT_MUTED,
      textAlign: "center",
      marginTop: 4,
      marginBottom: 14,
    },
    noteInputRow: { flexDirection: "row", gap: 8 },
    noteInput: {
      flex: 1,
      borderRadius: 12,
      backgroundColor: NAVY_CARD_DEEP,
      color: "#FFFFFF",
      fontFamily: FONTS.regular,
      fontSize: 13,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    noteSendBtn: {
      width: 40,
      height: 40,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: NAVY_CARD_LIGHT,
    },
    noteItem: {
      paddingVertical: 8,
      marginTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: "rgba(255,255,255,0.12)",
    },
    noteText: {
      fontFamily: FONTS.regular,
      fontSize: 13,
      color: NAVY_TEXT_MUTED,
      lineHeight: 18,
    },
  });
}
