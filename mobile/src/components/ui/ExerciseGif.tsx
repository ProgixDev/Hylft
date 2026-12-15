import { Ionicons } from "@expo/vector-icons";
import { Image, type ImageContentFit, type ImageStyle } from "expo-image";
import React, { useState } from "react";
import { type StyleProp, View } from "react-native";
import { useTheme } from "../../contexts/ThemeContext";
import { exerciseGifSource } from "../../services/exerciseMedia";
import { useNetworkStatus } from "../../services/network";

type Props = {
  uri: string | null | undefined;
  style?: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  transition?: number;
  autoplay?: boolean;
  /**
   * Shown when there is no image or it cannot be loaded, e.g. offline for a
   * GIF that is not on the phone yet. Defaults to a barbell icon on failure.
   */
  fallback?: React.ReactNode;
};

/** An exercise GIF that never leaves a blank square when it cannot load. */
export default function ExerciseGif({
  uri,
  style,
  contentFit = "cover",
  transition,
  autoplay,
  fallback,
}: Props) {
  const { theme } = useTheme();
  const status = useNetworkStatus();
  // A failure is remembered per image and per network state: the image is
  // tried again by itself once the app is back online.
  const [failedKey, setFailedKey] = useState<string | null>(null);

  if (!uri) return <>{fallback ?? null}</>;

  const key = `${status}|${uri}`;
  if (failedKey === key) {
    return (
      <>
        {fallback ?? (
          <View style={[style as object, { alignItems: "center", justifyContent: "center" }]}>
            <Ionicons name="barbell-outline" size={22} color={theme.foreground.gray} />
          </View>
        )}
      </>
    );
  }

  return (
    <Image
      source={exerciseGifSource(uri)}
      style={style}
      contentFit={contentFit}
      transition={transition}
      {...(autoplay === undefined ? null : { autoplay })}
      onError={() => setFailedKey(key)}
    />
  );
}
