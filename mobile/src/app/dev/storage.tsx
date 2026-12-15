import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import { Text } from "../../components/ui/ScaledText";
import { FONTS } from "../../constants/fonts";
import { useTheme } from "../../contexts/ThemeContext";
import {
  formatBytes,
  LARGE_VALUE_BYTES,
  STORAGE_BUDGET_BYTES,
  summarizeStorage,
} from "../../utils/storageUsage";

type Summary = ReturnType<typeof summarizeStorage>;

const readUsage = async (): Promise<Summary> => {
  const keys = await AsyncStorage.getAllKeys();
  return summarizeStorage(await AsyncStorage.multiGet(keys));
};

/** Developer screen: how much the app stores on the phone, against the offline budget. */
export default function DevStorageScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const [summary, setSummary] = useState<Summary | null>(null);

  const refresh = useCallback(() => {
    readUsage().then(setSummary).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    readUsage()
      .then((s) => active && setSummary(s))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const used = summary ? summary.totalBytes / STORAGE_BUDGET_BYTES : 0;
  const overBudget = used > 1;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={26} color={theme.foreground.white} />
        </TouchableOpacity>
        <Text style={styles.title}>Storage</Text>
        <TouchableOpacity onPress={refresh} hitSlop={10}>
          <Ionicons name="refresh" size={22} color={theme.foreground.white} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {summary && (
          <>
            <Text style={styles.total}>
              {formatBytes(summary.totalBytes)}
              <Text style={styles.muted}>
                {"  "}of {formatBytes(STORAGE_BUDGET_BYTES)} budget · {summary.totalKeys} keys
              </Text>
            </Text>
            <View style={styles.barTrack}>
              <View
                style={[
                  styles.barFill,
                  {
                    width: `${Math.min(100, Math.round(used * 100))}%`,
                    backgroundColor: overBudget ? "#E5484D" : theme.primary.main,
                  },
                ]}
              />
            </View>

            {summary.groups.map((group) => (
              <View key={group.label} style={styles.row}>
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel}>{group.label}</Text>
                  <Text style={styles.muted}>
                    {group.keys} key{group.keys > 1 ? "s" : ""} · largest{" "}
                    {formatBytes(group.largestBytes)}
                    {group.largestBytes > LARGE_VALUE_BYTES ? "  ⚠ too large for Android" : ""}
                  </Text>
                </View>
                <Text style={styles.rowValue}>{formatBytes(group.bytes)}</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: ReturnType<typeof useTheme>["theme"]) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.background.dark,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.background.accent,
    },
    title: {
      color: theme.foreground.white,
      fontFamily: FONTS.bold,
      fontSize: 18,
    },
    content: {
      padding: 16,
      gap: 12,
    },
    total: {
      color: theme.foreground.white,
      fontFamily: FONTS.bold,
      fontSize: 22,
    },
    muted: {
      color: theme.foreground.gray,
      fontFamily: FONTS.medium,
      fontSize: 12,
    },
    barTrack: {
      height: 8,
      borderRadius: 4,
      overflow: "hidden",
      backgroundColor: theme.background.accent,
    },
    barFill: {
      height: 8,
      borderRadius: 4,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      padding: 12,
      borderRadius: 12,
      backgroundColor: theme.background.darker,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    rowLabel: {
      color: theme.foreground.white,
      fontFamily: FONTS.semiBold,
      fontSize: 14,
    },
    rowValue: {
      color: theme.foreground.white,
      fontFamily: FONTS.bold,
      fontSize: 14,
    },
  });
