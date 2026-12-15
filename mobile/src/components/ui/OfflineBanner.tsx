import { Ionicons } from "@expo/vector-icons";
import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FONTS } from "../../constants/fonts";
import { useAuth } from "../../contexts/AuthContext";
import { useNetworkStatus } from "../../services/network";
import { useOutboxItems } from "../../services/outbox";
import { Text } from "./ScaledText";
import SyncIssuesModal from "./SyncIssuesModal";

/**
 * Status pills under the status bar:
 * - "offline" while requests fail for network reasons, with the number of
 *   workouts / meals waiting to be sent. Never blocks touches: the app keeps
 *   working offline underneath.
 * - "not synced" when the server refused something; tapping it opens the
 *   list where the user can retry or delete.
 */
export default function OfflineBanner({ hidden = false }: { hidden?: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const status = useNetworkStatus();
  const { user } = useAuth();
  const items = useOutboxItems(user?.id);
  const [issuesOpen, setIssuesOpen] = useState(false);

  const pendingCount = useMemo(() => items.filter((i) => i.status === "pending").length, [items]);
  const failed = useMemo(() => items.filter((i) => i.status === "failed"), [items]);

  const showOffline = !hidden && status === "offline";
  const showFailed = !hidden && failed.length > 0;

  return (
    <>
      {(showOffline || showFailed) && (
        <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 6 }]}>
          {showOffline && (
            <Animated.View
              pointerEvents="none"
              entering={FadeInUp.duration(200)}
              exiting={FadeOutUp.duration(200)}
              style={styles.pill}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              <Ionicons name="cloud-offline-outline" size={14} color="#FFFFFF" />
              <Text style={styles.text}>
                {pendingCount > 0
                  ? t("offline.bannerPending", { count: pendingCount })
                  : t("offline.banner")}
              </Text>
            </Animated.View>
          )}
          {showFailed && (
            <Pressable
              onPress={() => setIssuesOpen(true)}
              style={({ pressed }) => [styles.pill, styles.pillFailed, pressed && { opacity: 0.85 }]}
              accessibilityRole="button"
            >
              <Ionicons name="alert-circle-outline" size={14} color="#FFFFFF" />
              <Text style={styles.text}>
                {t("offline.issues.pill", { count: failed.length })}
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {user?.id && (
        <SyncIssuesModal
          // Close by itself once every problem is solved
          visible={issuesOpen && failed.length > 0}
          userId={user.id}
          items={failed}
          onClose={() => setIssuesOpen(false)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    gap: 6,
    zIndex: 1000,
    elevation: 1000,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "rgba(28, 31, 36, 0.92)",
  },
  pillFailed: {
    backgroundColor: "rgba(200, 54, 60, 0.95)",
  },
  text: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: FONTS.semiBold,
  },
});
