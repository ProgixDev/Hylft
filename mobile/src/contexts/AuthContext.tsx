import AsyncStorage from "@react-native-async-storage/async-storage";
import { isAuthRetryableFetchError, Session, User } from "@supabase/supabase-js";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { api } from "../services/api";
import { clearAllCachedHistory } from "../services/foodHistoryCache";
import { clearOfflineCopies, setOfflineCopyUser } from "../services/offlineCopy";
import { clearQueryCache } from "../services/queryClient";
import { supabase } from "../services/supabase";

export interface UserProfile {
  id: string;
  username?: string | null;
  display_name?: string | null;
  height_cm?: number | null;
  weight_kg?: number | null;
  target_weight_kg?: number | null;
  date_of_birth?: string | null;
  gender?: string | null;
  fitness_goal?: string | null;
  experience_level?: string | null;
  workout_frequency?: number | null;
  bmi?: number | null;
  [key: string]: any;
}

interface AuthContextType {
  session: Session | null;
  user: User | null;
  userProfile: UserProfile | null;
  isLoading: boolean;
  signUp: (
    email: string,
    password: string,
    username: string,
  ) => Promise<User | null>;
  signIn: (email: string, password: string) => Promise<User | null>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  hasCompletedOnboarding: () => Promise<boolean>;
  setOnboardingCompleted: () => Promise<void>;
  hasCompletedGetStarted: (userId?: string) => Promise<boolean>;
  setGetStartedCompleted: (userId?: string) => Promise<void>;
  refreshUserProfile: () => Promise<UserProfile | null>;
}

const ONBOARDING_KEY = "@hylift_onboarding_completed";
const GET_STARTED_COMPLETED_KEY = "@hylift_get_started_completed";

const getStartedCompletedKey = (userId: string) =>
  `${GET_STARTED_COMPLETED_KEY}:${userId}`;

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const hydrateAsyncStorageFromProfile = async (profile: UserProfile) => {
    const writes: Array<[string, string]> = [];
    if (profile.height_cm != null)
      writes.push(["@hylift_height", String(profile.height_cm)]);
    if (profile.weight_kg != null) {
      writes.push(["@hylift_weight", String(profile.weight_kg)]);
      writes.push(["@hylift_food_weight_current", String(profile.weight_kg)]);
    }
    if (profile.target_weight_kg != null) {
      writes.push([
        "@hylift_food_weight_target",
        String(profile.target_weight_kg),
      ]);
      writes.push([
        "@hylift_target_weight",
        String(profile.target_weight_kg),
      ]);
    }
    if (profile.gender) writes.push(["@hylift_gender", profile.gender]);
    if (profile.date_of_birth) {
      const dob = new Date(profile.date_of_birth);
      if (!Number.isNaN(dob.getTime())) {
        const age = Math.floor(
          (Date.now() - dob.getTime()) / (365.25 * 24 * 3600 * 1000),
        );
        writes.push(["@hylift_age", String(age)]);
      }
    }
    if (writes.length > 0) await AsyncStorage.multiSet(writes);
  };

  // Offline copies of read requests are per user. A layout effect runs before
  // every other effect of the same render, so the data effects that react to
  // a sign-in (nutrition, health, …) already find their copies.
  const sessionUserId = session?.user?.id ?? null;
  useLayoutEffect(() => {
    setOfflineCopyUser(sessionUserId);
  }, [sessionUserId]);

  const refreshUserProfile = useCallback(async (): Promise<UserProfile | null> => {
    if (!session) return null;
    try {
      const profile = (await api.getProfile()) as UserProfile;
      setUserProfile(profile);
      await hydrateAsyncStorageFromProfile(profile);
      return profile;
    } catch (err) {
      console.warn("[Auth] Failed to load user profile", err);
      return null;
    }
  }, [session]);

  useEffect(() => {
    if (session) {
      void refreshUserProfile();
    } else {
      setUserProfile(null);
    }
  }, [session, refreshUserProfile]);

  const getSupabaseAuthKeys = async () => {
    const keys = await AsyncStorage.getAllKeys();
    return keys.filter(
      (key) => key.startsWith("sb-") && key.includes("-auth-token"),
    );
  };

  const clearLocalAuthState = async () => {
    // Keep this scoped to Supabase auth keys so we do not wipe unrelated app data.
    const supabaseAuthKeys = await getSupabaseAuthKeys();
    if (supabaseAuthKeys.length > 0) {
      await AsyncStorage.multiRemove(supabaseAuthKeys);
    }
  };

  // The session as last saved on the phone, read without any network call.
  // Its access token may be expired; the refresh token is what keeps the user
  // signed in, and autoRefreshToken renews the session once online.
  const readStoredSession = async (): Promise<Session | null> => {
    try {
      const [key] = (await getSupabaseAuthKeys()).filter(
        (k) => k.endsWith("-auth-token"),
      );
      if (!key) return null;
      const raw = await AsyncStorage.getItem(key);
      const stored = raw ? (JSON.parse(raw) as Session) : null;
      return stored?.user && stored.refresh_token ? stored : null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    // Same user and token: keep the current object so effects don't re-run
    const applySession = (next: Session | null) =>
      setSession((prev) =>
        prev?.access_token === next?.access_token && prev?.user?.id === next?.user?.id
          ? prev
          : next,
      );

    const bootstrapSession = async () => {
      // Open the app at once from the stored session. getSession() below can
      // take up to 30 s when the token is expired and there is no network
      // (it retries the refresh), which is the normal case in a gym.
      const stored = await readStoredSession();
      if (stored) {
        setSession(stored);
        setIsLoading(false);
      }

      try {
        const {
          data: { session: s },
          error,
        } = await supabase.auth.getSession();

        if (error) {
          const message = error.message.toLowerCase();
          const isInvalidRefreshToken =
            message.includes("invalid refresh token") ||
            message.includes("refresh token not found");

          if (isInvalidRefreshToken) {
            await clearLocalAuthState();
            await supabase.auth.signOut({ scope: "local" });
            setSession(null);
          } else if (isAuthRetryableFetchError(error)) {
            // Network problem, not an auth problem: never sign out offline.
            // The stored session set above stays in place.
            console.warn("[Auth] Offline at startup, using stored session");
          } else {
            throw error;
          }
        } else {
          applySession(s);
        }
      } catch (err) {
        console.error("[Auth] Failed to restore session", err);
        setSession(null);
      } finally {
        setIsLoading(false);
      }
    };

    void bootstrapSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, s) => {
      // bootstrapSession owns the initial state; INITIAL_SESSION is null when
      // offline with an expired token and would otherwise sign the user out.
      if (event === "INITIAL_SESSION") return;
      setSession(s);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signUp = async (email: string, password: string, username: string) => {
    const { data, error } = await supabase.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: { data: { username: username.trim() } },
    });
    if (error) throw error;
    if (data.session) setSession(data.session);
    return data.user ?? null;
  };

  const signIn = async (email: string, password: string): Promise<User | null> => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error) throw error;
    if (data.session) setSession(data.session);
    return data.user ?? null;
  };

  const signInWithGoogle = async (): Promise<void> => {
    const redirectUrl = Linking.createURL("/");
    console.log("[OAuth] redirectUrl =", redirectUrl);

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
      },
    });

    if (error) throw error;
    if (!data.url) return;

    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl);
    await WebBrowser.dismissBrowser();

    // iOS: WebBrowser intercepts the redirect directly — set session from URL here
    // Android/Expo Go: Chrome Custom Tabs can't redirect to exp://, so the deep link
    // is handled in auth/index.tsx via Linking.useURL()
    if (result.type === "success") {
      const url = new URL(result.url);
      const params = new URLSearchParams(url.hash.substring(1));
      const accessToken = params.get("access_token");
      const refreshToken = params.get("refresh_token");

      if (accessToken && refreshToken) {
        const { error: sessionError } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
        if (sessionError) throw sessionError;
      }
    }
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    await clearAllCachedHistory();
    await clearQueryCache();
    await clearOfflineCopies();
  };

  const hasCompletedOnboarding = async () => {
    const val = await AsyncStorage.getItem(ONBOARDING_KEY);
    return val === "true";
  };

  const setOnboardingCompleted = async () => {
    await AsyncStorage.setItem(ONBOARDING_KEY, "true");
  };

  const hasCompletedGetStarted = async (userId?: string) => {
    const id = userId ?? session?.user?.id;
    if (!id) return false;

    const localFlag = await AsyncStorage.getItem(getStartedCompletedKey(id));
    if (localFlag === "true") return true;

    const { data, error } = await supabase
      .from("user_profiles")
      .select("onboarding_completed, username")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      console.error("[Auth] Failed to read onboarding status", error);
      return false;
    }
    // Profile with onboarding_completed flag, OR profile with a username
    // (covers legacy accounts and cases where the flag write failed)
    const completed =
      data?.onboarding_completed === true ||
      (data?.username != null && data.username.trim().length > 0);
    if (completed) {
      await AsyncStorage.setItem(getStartedCompletedKey(id), "true");
    }

    return completed;
  };

  const setGetStartedCompleted = async (userId?: string) => {
    const id = userId ?? session?.user?.id;
    if (!id) return;

    await AsyncStorage.setItem(getStartedCompletedKey(id), "true");

    try {
      const [
        age,
        heightCm,
        weightKg,
        targetWeightKg,
        gender,
        primaryGoal,
        fitnessGoals,
        experienceLevel,
        workoutFrequency,
        focusAreas,
        unitSystem,
        username,
      ] = await Promise.all([
        AsyncStorage.getItem("@hylift_age"),
        AsyncStorage.getItem("@hylift_height"),
        AsyncStorage.getItem("@hylift_weight"),
        AsyncStorage.getItem("@hylift_target_weight"),
        AsyncStorage.getItem("@hylift_gender"),
        AsyncStorage.getItem("@hylift_goal"),
        AsyncStorage.getItem("@hylift_fitness_goals"),
        AsyncStorage.getItem("@hylift_experience_level"),
        AsyncStorage.getItem("@hylift_workout_frequency"),
        AsyncStorage.getItem("@hylift_focus_areas"),
        AsyncStorage.getItem("@hylift_unit_system"),
        AsyncStorage.getItem("@hylift_username"),
      ]);

      const parseStringArray = (value: string | null) => {
        if (!value) return null;
        try {
          const parsed = JSON.parse(value);
          return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === "string")
            : null;
        } catch {
          return null;
        }
      };

      let dateOfBirth: string | null = null;
      if (age) {
        const now = new Date();
        now.setFullYear(now.getFullYear() - parseInt(age, 10));
        dateOfBirth = now.toISOString().split("T")[0];
      }

      const storedUsername = username?.trim();
      const metadataUsername =
        typeof session?.user?.user_metadata?.username === "string"
          ? session.user.user_metadata.username.trim()
          : "";
      const profileUsername =
        storedUsername || metadataUsername || `user_${id.substring(0, 8)}`;
      const parsedFitnessGoals = parseStringArray(fitnessGoals);
      const parsedFocusAreas = parseStringArray(focusAreas);
      const profileFitnessGoal =
        primaryGoal || parsedFitnessGoals?.[0] || null;

      const { error } = await supabase.from("user_profiles").upsert({
        id: id,
        username: profileUsername,
        unit_system: unitSystem || "metric",
        height_cm: heightCm ? parseFloat(heightCm) : null,
        weight_kg: weightKg ? parseFloat(weightKg) : null,
        target_weight_kg: targetWeightKg ? parseFloat(targetWeightKg) : null,
        date_of_birth: dateOfBirth,
        gender: gender || null,
        fitness_goal: profileFitnessGoal,
        experience_level: experienceLevel || null,
        workout_frequency: workoutFrequency
          ? parseInt(workoutFrequency, 10)
          : null,
        focus_areas: parsedFocusAreas,
        onboarding_completed: true,
      });
      if (error) throw error;
      void refreshUserProfile();
    } catch (error) {
      console.error(
        "[Auth] Failed to mark onboarding complete or save profile",
        error,
      );
      throw error;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        userProfile,
        isLoading,
        signUp,
        signIn,
        signInWithGoogle,
        signOut,
        hasCompletedOnboarding,
        setOnboardingCompleted,
        hasCompletedGetStarted,
        setGetStartedCompleted,
        refreshUserProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (ctx) return ctx;

  return {
    session: null,
    user: null,
    userProfile: null,
    isLoading: true,
    signUp: async () => null,
    signIn: async () => null,
    signInWithGoogle: async () => {},
    signOut: async () => {},
    hasCompletedOnboarding: async () => false,
    setOnboardingCompleted: async () => {},
    hasCompletedGetStarted: async () => false,
    setGetStartedCompleted: async () => {},
    refreshUserProfile: async () => null,
  };
};
