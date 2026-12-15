import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "../components/ui/ScaledText";
import FoodDetailSheet from "../components/ui/FoodDetailSheet";
import CreateFoodSheet from "../components/ui/CreateFoodSheet";
import { FONTS } from "../constants/fonts";
import { Theme } from "../constants/themes";
import { useNutrition } from "../contexts/NutritionContext";
import { useTheme } from "../contexts/ThemeContext";
import { getFoodByCodeOFF } from "../services/openFoodFactsApi";
import { api } from "../services/api";
import { bumpCachedHistory } from "../services/foodHistoryCache";
import {
  userFoodToFoodItem,
  type FoodItem,
  type UserFoodRow,
} from "../services/nutritionApi";
import { toLocalDateKey } from "../utils/dateFormatter";

const VALID_MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
type MealType = (typeof VALID_MEAL_TYPES)[number];

export default function FoodScanScreen() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { theme } = useTheme();
  const { addMeal } = useNutrition();
  const params = useLocalSearchParams();
  const styles = createStyles(theme);

  const isFr = i18n.language?.startsWith("fr");
  const lang = isFr ? "fr" : "en";

  const selectedMealType: MealType = (() => {
    const raw = Array.isArray(params.mealType) ? params.mealType[0] : params.mealType;
    return VALID_MEAL_TYPES.includes(raw as MealType) ? (raw as MealType) : "breakfast";
  })();

  const targetDate = (() => {
    const raw = Array.isArray(params.date) ? params.date[0] : params.date;
    return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : toLocalDateKey();
  })();

  const mealLabels: Record<MealType, string> = isFr
    ? { breakfast: "Petit déjeuner", lunch: "Déjeuner", dinner: "Dîner", snack: "Collation" }
    : { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };

  const [permission, requestPermission] = useCameraPermissions();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannedFood, setScannedFood] = useState<FoodItem | null>(null);
  const [added, setAdded] = useState(false);
  // Barcode that matched nothing — offered to the user as a food to create.
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);
  const [showCreateFood, setShowCreateFood] = useState(false);
  const handledRef = useRef(false);

  const handleScan = useCallback(
    async ({ data }: { data: string }) => {
      if (handledRef.current || loading) return;
      handledRef.current = true;
      setLoading(true);
      setError(null);

      try {
        // The user's own foods win over OFF for the same barcode.
        const mine: UserFoodRow[] | undefined = await api
          .getUserFoods({ barcode: data })
          .catch(() => undefined);
        if (Array.isArray(mine) && mine.length > 0) {
          setScannedFood(userFoodToFoodItem(mine[0]));
          return;
        }

        const food = await getFoodByCodeOFF(data, lang as "fr" | "en");
        if (!food) {
          setError(isFr ? "Produit non trouvé pour ce code-barres." : "Product not found for this barcode.");
          // Keep scanning paused so the user can create the product.
          setNotFoundBarcode(data);
          setLoading(false);
          return;
        }
        setScannedFood(food);
      } catch {
        setError(isFr ? "Erreur lors de la recherche." : "Search error.");
        handledRef.current = false;
      } finally {
        setLoading(false);
      }
    },
    [loading, lang, isFr],
  );

  const handleAdd = useCallback(
    async (food: FoodItem, servings: number) => {
      await addMeal({
        date: targetDate,
        mealType: selectedMealType,
        foodId: food.id,
        foodName: food.name,
        imageUrl: food.imageUrl,
        servings,
        calories: food.calories,
        protein: food.protein,
        carbs: food.carbs,
        fat: food.fat,
      });
      bumpCachedHistory(food).catch(() => {});
      api.recordFoodSelection({
        food_id: food.id,
        food_name: food.name,
        image_url: food.imageUrl,
        calories: food.calories,
        protein: food.protein,
        carbs: food.carbs,
        fat: food.fat,
      }).catch(() => {});
      setAdded(true);
      setTimeout(() => {
        setScannedFood(null);
        setAdded(false);
        handledRef.current = false;
      }, 600);
    },
    [addMeal, targetDate, selectedMealType],
  );

  if (!permission) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={theme.primary.main} />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={[styles.container, styles.center, { padding: 24 }]}>
        <Ionicons name="camera-outline" size={48} color={theme.foreground.gray} />
        <Text style={styles.permTitle}>
          {isFr ? "Accès caméra requis" : "Camera access required"}
        </Text>
        <Text style={styles.permHint}>
          {isFr
            ? "Nous avons besoin de votre caméra pour scanner les codes-barres."
            : "We need your camera to scan barcodes."}
        </Text>
        <Pressable style={styles.permBtn} onPress={requestPermission}>
          <Text style={styles.permBtnText}>
            {isFr ? "Autoriser" : "Grant access"}
          </Text>
        </Pressable>
        <Pressable onPress={() => router.back()} style={{ marginTop: 16 }}>
          <Text style={{ color: theme.foreground.gray }}>
            {isFr ? "Annuler" : "Cancel"}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.closeBtn}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
        <Text style={styles.title}>
          {isFr ? "Scanner un aliment" : "Scan food"}
        </Text>
        <View style={{ width: 40 }} />
      </View>

      <View style={styles.frameWrap}>
        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color="#fff" size="large" />
            <Text style={styles.hint}>
              {isFr ? "Recherche du produit..." : "Looking up product..."}
            </Text>
          </View>
        ) : (
          <>
            <View style={styles.cameraContainer}>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                onBarcodeScanned={scannedFood ? undefined : handleScan}
                barcodeScannerSettings={{
                  barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e"],
                }}
              />
            </View>
            <Text style={styles.hint}>
              {isFr
                ? "Alignez le code-barres dans le cadre"
                : "Align the barcode inside the frame"}
            </Text>
          </>
        )}
        {error && (
          <Pressable
            onPress={() => {
              setError(null);
              setNotFoundBarcode(null);
              handledRef.current = false;
            }}
            style={styles.errorBtn}
          >
            <Text style={styles.errorText}>
              {error} {isFr ? "Appuyez pour réessayer." : "Tap to retry."}
            </Text>
          </Pressable>
        )}
        {notFoundBarcode && (
          <Pressable
            onPress={() => setShowCreateFood(true)}
            style={({ pressed }) => [
              styles.createFoodBtn,
              pressed && { opacity: 0.85 },
            ]}
          >
            <Ionicons name="add-circle-outline" size={20} color={theme.primary.main} />
            <Text style={styles.createFoodText}>
              {isFr ? "Créer ce produit" : "Create this product"}
            </Text>
          </Pressable>
        )}
      </View>

      <FoodDetailSheet
        visible={!!scannedFood}
        food={scannedFood}
        mealLabel={mealLabels[selectedMealType]}
        isFr={!!isFr}
        isAdded={added}
        onClose={() => {
          setScannedFood(null);
          handledRef.current = false;
        }}
        onAdd={handleAdd}
      />

      <CreateFoodSheet
        visible={showCreateFood}
        barcode={notFoundBarcode ?? undefined}
        onClose={() => setShowCreateFood(false)}
        onCreated={(food) => {
          setShowCreateFood(false);
          setError(null);
          setNotFoundBarcode(null);
          // Wait for the create sheet to dismiss before presenting the detail sheet.
          setTimeout(() => setScannedFood(food), 450);
        }}
      />
    </View>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.primary.main },
    center: { alignItems: "center", justifyContent: "center" },
    createFoodBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      alignSelf: "center",
      marginTop: 12,
      paddingVertical: 12,
      paddingHorizontal: 18,
      borderRadius: 14,
      backgroundColor: "#fff",
    },
    createFoodText: {
      fontFamily: FONTS.semiBold,
      fontSize: 15,
      color: theme.primary.main,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 16,
      paddingTop: 48,
      paddingBottom: 12,
    },
    closeBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: "rgba(0,0,0,0.2)",
      alignItems: "center",
      justifyContent: "center",
    },
    title: {
      color: "#fff",
      fontFamily: FONTS.semiBold,
      fontSize: 16,
    },
    frameWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
    cameraContainer: {
      width: 300,
      height: 220,
      borderRadius: 20,
      overflow: "hidden",
      borderWidth: 3,
      borderColor: "#fff",
    },
    hint: {
      marginTop: 16,
      color: "rgba(255,255,255,0.85)",
      fontSize: 13,
      fontFamily: FONTS.medium,
    },
    loadingWrap: {
      alignItems: "center",
      gap: 16,
    },
    errorBtn: {
      marginTop: 16,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 12,
      backgroundColor: "rgba(0,0,0,0.65)",
      maxWidth: 300,
    },
    errorText: {
      color: "#ffb4b4",
      fontSize: 12,
      textAlign: "center",
    },
    permTitle: {
      marginTop: 12,
      color: theme.foreground.white,
      fontFamily: FONTS.semiBold,
      fontSize: 16,
    },
    permHint: {
      marginTop: 6,
      color: theme.foreground.gray,
      fontSize: 13,
      textAlign: "center",
      maxWidth: 280,
    },
    permBtn: {
      marginTop: 20,
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderRadius: 12,
      backgroundColor: theme.primary.main,
    },
    permBtnText: {
      color: theme.background.dark,
      fontFamily: FONTS.semiBold,
      fontSize: 14,
    },
  });
}
