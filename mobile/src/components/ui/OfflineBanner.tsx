import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FONTS } from "../../constants/fonts";
import { useNetworkStatus } from "../../services/network";
import { Text } from "./ScaledText";

/**
 * Small pill under the status bar while requests fail for network reasons.
 * Never blocks touches: the app keeps working offline underneath.
 */
export default function OfflineBanner({ hidden = false }: { hidden?: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const status = useNetworkStatus();

  if (hidden || status !== "offline") return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { top: insets.top + 6 }]}
    >
      <Animated.View
        entering={FadeInUp.duration(200)}
        exiting={FadeOutUp.duration(200)}
        style={styles.pill}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Ionicons name="cloud-offline-outline" size={14} color="#FFFFFF" />
        <Text style={styles.text}>{t("offline.banner")}</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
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
  text: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: FONTS.semiBold,
  },
});
