import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { FONTS } from "../../constants/fonts";
import { useTheme } from "../../contexts/ThemeContext";
import { useOfflineCopySavedAt } from "../../services/offlineCopy";
import { formatRelative } from "../../utils/relativeTime";
import { Text } from "./ScaledText";

/**
 * "Updated 2h ago" line, shown only while the data on screen comes from the
 * copy kept on the phone (server unreachable). `copyName` is the request
 * path the screen reads, see cachedGet in services/api.ts.
 */
export default function LastUpdatedNote({
  copyName,
  style,
}: {
  copyName: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { t, i18n } = useTranslation();
  const { theme } = useTheme();
  const savedAt = useOfflineCopySavedAt(copyName);
  if (savedAt === null) return null;

  const isFr = !!i18n.language?.startsWith("fr");
  return (
    <View style={[styles.row, style]}>
      <Ionicons name="cloud-offline-outline" size={13} color={theme.foreground.gray} />
      <Text style={[styles.text, { color: theme.foreground.gray }]}>
        {t("offline.lastUpdated", { when: formatRelative(savedAt, isFr) })}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
  },
  text: {
    fontFamily: FONTS.medium,
    fontSize: 12,
  },
});
