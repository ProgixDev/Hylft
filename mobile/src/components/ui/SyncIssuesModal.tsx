import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { useTranslation } from "react-i18next";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { FONTS } from "../../constants/fonts";
import { Theme } from "../../constants/themes";
import { useTheme } from "../../contexts/ThemeContext";
import { outbox, type OutboxItem } from "../../services/outbox";
import { retryFailed } from "../../services/syncEngine";
import { Text } from "./ScaledText";

type Props = {
  visible: boolean;
  userId: string;
  /** Items the server refused (status "failed") */
  items: OutboxItem[];
  onClose: () => void;
};

const titleOf = (item: OutboxItem) =>
  String(
    (item.type === "meal.create" ? item.payload.food_name : item.payload.name) ?? "",
  );

const KIND: Record<OutboxItem["type"], { icon: keyof typeof Ionicons.glyphMap; label: string }> = {
  "workout.create": { icon: "barbell-outline", label: "offline.issues.workout" },
  "meal.create": { icon: "restaurant-outline", label: "offline.issues.meal" },
  "daily.upsert": { icon: "water-outline", label: "offline.issues.daily" },
};

/**
 * Workouts / meals the server refused. They are still on the phone: the user
 * can send them again or delete them. Nothing is ever dropped silently.
 */
export default function SyncIssuesModal({ visible, userId, items, onClose }: Props) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const styles = createStyles(theme);

  // Close once the last problem is dealt with
  const closeIfLast = () => {
    if (items.length <= 1) onClose();
  };

  const retry = (item: OutboxItem) => {
    closeIfLast();
    void retryFailed(userId, item.id);
  };

  const confirmDelete = (item: OutboxItem) =>
    Alert.alert(t("offline.issues.deleteTitle"), t("offline.issues.deleteMessage"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"),
        style: "destructive",
        onPress: () => {
          closeIfLast();
          void outbox.remove(userId, item.id);
        },
      },
    ]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{t("offline.issues.title")}</Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button">
              <Ionicons name="close" size={22} color={theme.foreground.gray} />
            </Pressable>
          </View>
          <Text style={styles.intro}>{t("offline.issues.intro")}</Text>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {items.map((item) => (
              <View key={item.id} style={styles.item}>
                <View style={styles.itemHead}>
                  <Ionicons
                    name={KIND[item.type]?.icon ?? "alert-circle-outline"}
                    size={16}
                    color={theme.foreground.white}
                  />
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {titleOf(item) || t(KIND[item.type]?.label ?? "offline.issues.title")}
                  </Text>
                  <Text style={styles.itemDate}>{String(item.payload.date ?? "")}</Text>
                </View>
                {!!item.lastError && (
                  <Text style={styles.itemError} numberOfLines={2}>
                    {item.lastError}
                  </Text>
                )}
                <View style={styles.actions}>
                  <Pressable
                    style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && styles.pressed]}
                    onPress={() => confirmDelete(item)}
                  >
                    <Text style={[styles.btnText, { color: "#E5484D" }]}>{t("common.delete")}</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [styles.btn, styles.btnPrimary, pressed && styles.pressed]}
                    onPress={() => retry(item)}
                  >
                    <Text style={[styles.btnText, { color: "#FFFFFF" }]}>
                      {t("offline.issues.retry")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.55)",
      justifyContent: "center",
      padding: 20,
    },
    card: {
      maxHeight: "80%",
      borderRadius: 20,
      padding: 18,
      backgroundColor: theme.background.dark,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    title: {
      fontFamily: FONTS.bold,
      fontSize: 18,
      color: theme.foreground.white,
    },
    intro: {
      marginTop: 6,
      fontFamily: FONTS.medium,
      fontSize: 13,
      lineHeight: 18,
      color: theme.foreground.gray,
    },
    list: { marginTop: 14 },
    listContent: { gap: 10 },
    item: {
      borderRadius: 14,
      padding: 12,
      backgroundColor: theme.background.darker,
    },
    itemHead: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    itemTitle: {
      flex: 1,
      fontFamily: FONTS.semiBold,
      fontSize: 14,
      color: theme.foreground.white,
    },
    itemDate: {
      fontFamily: FONTS.medium,
      fontSize: 12,
      color: theme.foreground.gray,
    },
    itemError: {
      marginTop: 6,
      fontFamily: FONTS.medium,
      fontSize: 12,
      color: theme.foreground.gray,
    },
    actions: {
      marginTop: 10,
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: 8,
    },
    btn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 999,
    },
    btnGhost: { backgroundColor: theme.background.accent },
    btnPrimary: { backgroundColor: theme.primary.main },
    btnText: {
      fontFamily: FONTS.semiBold,
      fontSize: 13,
    },
    pressed: { opacity: 0.8 },
  });
