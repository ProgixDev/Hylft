import {
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
    useFonts,
} from "@expo-google-fonts/inter";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { LogBox } from "react-native";
import React, { useEffect } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
    SafeAreaProvider,
    useSafeAreaInsets,
} from "react-native-safe-area-context";
import { ActiveWorkoutProvider } from "../contexts/ActiveWorkoutContext";
import { AuthProvider, useAuth } from "../contexts/AuthContext";
import { CreateRoutineProvider } from "../contexts/CreateRoutineContext";
import { HealthProvider } from "../contexts/HealthContext";
import { I18nProvider, useI18n } from "../contexts/I18nContext";
import { NutritionProvider } from "../contexts/NutritionContext";
import { FontSizeProvider, useFontSize } from "../contexts/FontSizeContext";
import { ThemeProvider, useTheme } from "../contexts/ThemeContext";
import { TutorialTargetProvider } from "../contexts/TutorialTargetContext";

import OfflineBanner from "../components/ui/OfflineBanner";
import ProModal from "../components/ui/ProModal";
import AppTutorialOverlay from "../components/onboarding/AppTutorialOverlay";
import {
  APP_TUTORIAL_COMPLETED_KEY,
  APP_TUTORIAL_PENDING_KEY,
  userTutorialStorageKey,
} from "../constants/tutorial";
import { hasProEntitlement, initRevenueCat } from "../services/revenueCatBilling";
import { clearPreloadCache, preloadAppData } from "../services/preloadCache";
import { pingServer } from "../services/api";
import { startExerciseCatalogSync } from "../services/exerciseCatalog";
import { startNetworkMonitoring } from "../services/network";
import { queryClient, startQuerySync } from "../services/queryClient";
import { startSync } from "../services/syncEngine";
import { startRefreshAfterSync } from "../services/syncRefresh";
import { setupWorkoutNotificationChannel } from "../services/workoutNotification";

SplashScreen.preventAutoHideAsync().catch(() => {
  // Ignore errors if splash screen was already prevented.
});

function AppContent() {
  const { isLoading } = useI18n();
  const { user } = useAuth();
  const { theme, themeType } = useTheme();
  useFontSize(); // Subscribe so AppContent re-renders on scale change
  const router = useRouter();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const [showProModal, setShowProModal] = React.useState(false);
  const [showTutorial, setShowTutorial] = React.useState(false);
  const previousUser = React.useRef(user);
  const [isProEntitled, setIsProEntitled] = React.useState(false);
  const routeSegments = segments as string[];
  const isAuthRoute = routeSegments[0] === "auth";
  const isOnboardingRoute = routeSegments[0] === "onboarding";
  const isGetStartedRoute = routeSegments[0] === "get-started";
  const isPlanBuildingRoute =
    isGetStartedRoute && routeSegments[1] === "ready";
  const isFullBleedRoute = isAuthRoute || isOnboardingRoute;
  const shellBackgroundColor = isAuthRoute ? "#06101F" : theme.background.dark;

  useEffect(() => {
    setupWorkoutNotificationChannel().catch(() => {});
    startNetworkMonitoring(pingServer);
    return startQuerySync();
  }, []);

  useEffect(() => {
    if (user?.id) {
      void preloadAppData(user.id);
    } else {
      clearPreloadCache();
    }
  }, [user?.id]);

  // Send workouts / meals saved offline (outbox) for the signed-in user,
  // and keep the lists saved on the phone up to date once they are sent
  useEffect(() => {
    if (!user?.id) return;
    const stopRefresh = startRefreshAfterSync();
    const stopSync = startSync(user.id);
    return () => {
      stopSync();
      stopRefresh();
    };
  }, [user?.id]);

  // Keep a copy of the exercise catalog on the phone for the offline picker
  useEffect(() => {
    if (!user?.id) return;
    return startExerciseCatalogSync();
  }, [user?.id]);

  useEffect(() => {
    if (isLoading || user) return;

    const firstSegment = segments[0];
    const isPublicRoute =
      firstSegment === undefined ||
      firstSegment === "OnBoarding" ||
      firstSegment === "onboarding" ||
      firstSegment === "auth" ||
      firstSegment === "get-started";

    if (!isPublicRoute) {
      router.replace("/get-started/language");
    }
  }, [isLoading, user, segments, router]);

  React.useEffect(() => {
    let active = true;

    const syncEntitlement = async () => {
      if (!user) {
        if (active) {
          setIsProEntitled(false);
          setShowProModal(false);
          previousUser.current = null;
        }
        return;
      }

      const entitled = await hasProEntitlement(user.id);
      if (!active) return;

      setIsProEntitled(entitled);
      const wasLoggedOut = !previousUser.current;
      previousUser.current = user;
      if (wasLoggedOut && !entitled) {
        const pendingTutorial = await AsyncStorage.getItem(
          userTutorialStorageKey(APP_TUTORIAL_PENDING_KEY, user.id),
        );
        setShowProModal(pendingTutorial !== "true");
      }
    };

    void syncEntitlement();

    return () => {
      active = false;
    };
  }, [user]);

  React.useEffect(() => {
    let active = true;

    const loadTutorialState = async () => {
      if (!user?.id) {
        if (active) setShowTutorial(false);
        return;
      }

      const pendingKey = userTutorialStorageKey(
        APP_TUTORIAL_PENDING_KEY,
        user.id,
      );
      const completedKey = userTutorialStorageKey(
        APP_TUTORIAL_COMPLETED_KEY,
        user.id,
      );
      const [pending, completed] = await Promise.all([
        AsyncStorage.getItem(pendingKey),
        AsyncStorage.getItem(completedKey),
      ]);

      if (active) {
        setShowTutorial(pending === "true" && completed !== "true");
      }
    };

    void loadTutorialState();

    return () => {
      active = false;
    };
  }, [user?.id]);

  const completeTutorial = React.useCallback(async () => {
    if (!user?.id) {
      setShowTutorial(false);
      return;
    }

    await Promise.all([
      AsyncStorage.setItem(
        userTutorialStorageKey(APP_TUTORIAL_COMPLETED_KEY, user.id),
        "true",
      ),
      AsyncStorage.removeItem(
        userTutorialStorageKey(APP_TUTORIAL_PENDING_KEY, user.id),
      ),
    ]);
    setShowTutorial(false);
  }, [user?.id]);

  if (isLoading) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: theme.background.dark,
        }}
      >
        <ActivityIndicator size="large" color={theme.primary.main} />
      </View>
    );
  }

  return (
    <>
      <StatusBar
        style={
          isAuthRoute || isOnboardingRoute || isPlanBuildingRoute
            ? "light"
            : isGetStartedRoute || themeType !== "dark"
              ? "dark"
              : "light"
        }
      />

      <ProModal
        visible={showProModal && !isProEntitled}
        onClose={() => setShowProModal(false)}
      />

      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: {
            backgroundColor: isAuthRoute
              ? shellBackgroundColor
              : isOnboardingRoute
              ? "#02060F"
              : isGetStartedRoute
              ? isPlanBuildingRoute
                ? "#101011"
                : theme.background.dark
              : shellBackgroundColor,
            paddingTop: isFullBleedRoute ? 0 : insets.top,
            paddingBottom: isFullBleedRoute ? 0 : insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
          navigationBarColor: isAuthRoute ? "#364152" : "transparent",
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="OnBoarding" options={{ animation: "none" }} />
        <Stack.Screen name="onboarding/index" options={{ animation: "none" }} />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="exercise-picker/index" />
        <Stack.Screen name="create-routine/index" />
        <Stack.Screen name="settings/index" />
        <Stack.Screen name="settings/edit-profile" />
        <Stack.Screen name="settings/change-password" />
        <Stack.Screen name="settings/help-center" />
        <Stack.Screen name="settings/about" />
        <Stack.Screen name="settings/terms" />
        <Stack.Screen name="settings/privacy" />
        <Stack.Screen name="settings/goals" />
        <Stack.Screen name="settings/calorie-goal" />
        <Stack.Screen name="settings/calorie-distribution" />
        <Stack.Screen name="settings/nutrition-goals" />
        <Stack.Screen name="dev/routes" />
        <Stack.Screen name="dev/storage" />
        <Stack.Screen name="user/follows/[id]" />
        <Stack.Screen name="schedule/[date]" />
        <Stack.Screen name="get-started/language" />
        <Stack.Screen name="get-started/gender" />
        <Stack.Screen name="get-started/units" />
        <Stack.Screen name="get-started/age" />
        <Stack.Screen name="get-started/height" />
        <Stack.Screen name="get-started/weight" />
        <Stack.Screen name="get-started/target-weight" />
        <Stack.Screen name="get-started/fitness-goal" />
        <Stack.Screen name="get-started/experience-level" />
        <Stack.Screen name="get-started/workout-frequency" />
        <Stack.Screen name="get-started/focus-areas" />
        <Stack.Screen name="get-started/health-connect" />
        <Stack.Screen name="get-started/ready" />
        <Stack.Screen
          name="get-started/results"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen name="get-started/email-preferences" />
        <Stack.Screen
          name="get-started/username"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/goal"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/goal-congrats"
          options={{ animation: "fade" }}
        />
        <Stack.Screen
          name="get-started/habits"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/habits-congrats"
          options={{ animation: "fade" }}
        />
        <Stack.Screen
          name="get-started/meal-planning"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/activity-level"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/weekly-goal"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="get-started/account"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen name="food-search" />
        <Stack.Screen
          name="workout-player/index"
          options={{ gestureEnabled: false, animation: "slide_from_bottom" }}
        />
      </Stack>
      <OfflineBanner hidden={isFullBleedRoute || isGetStartedRoute} />
      <AppTutorialOverlay
        visible={showTutorial}
        onFinish={completeTutorial}
      />
    </>
  );
}

// Ignore RevenueCat dev logs to prevent Red Screen
LogBox.ignoreLogs(["[RevenueCat]"]);

export default function RootLayout() {
  useEffect(() => {
    initRevenueCat();
  }, []);

  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
  });

  useEffect(() => {
    if (fontError) {
      throw fontError;
    }
  }, [fontError]);

  // SDK 54+ edge-to-edge handles the navigation bar natively.
  // setVisibilityAsync is deprecated and throws InvocationTargetException
  // when the activity is not available, so we no longer call it.

  useEffect(() => {
    if (fontsLoaded) {
      SplashScreen.hideAsync().catch(() => {
        // Ignore errors if splash screen was already hidden.
      });
    }
  }, [fontsLoaded]);

  if (!fontsLoaded) {
    return null;
  }

  return (
    <View style={{ flex: 1 }}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <FontSizeProvider>
            <ThemeProvider>
            <AuthProvider>
              <HealthProvider>
                <NutritionProvider>
                  <ActiveWorkoutProvider>
                    <CreateRoutineProvider>
                      <SafeAreaProvider>
                        <TutorialTargetProvider>
                          <View style={{ flex: 1, backgroundColor: "#0B0D11" }}>
                            <AppContent />
                          </View>
                        </TutorialTargetProvider>
                      </SafeAreaProvider>
                    </CreateRoutineProvider>
                  </ActiveWorkoutProvider>
                </NutritionProvider>
              </HealthProvider>
            </AuthProvider>
            </ThemeProvider>
          </FontSizeProvider>
        </I18nProvider>
        </QueryClientProvider>
      </GestureHandlerRootView>
    </View>
  );
}
