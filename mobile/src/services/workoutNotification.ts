import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

const NOTIFICATION_ID = "active-workout";
const CHANNEL_ID = "workout-session";

/** Set up the notification channel (Android), request permissions, and configure handler. */
export async function setupWorkoutNotificationChannel() {
  // Request permission (iOS needs explicit ask; Android auto-grants for local)
  const { status } = await Notifications.requestPermissionsAsync();
  console.log("[WorkoutNotif] Permission status:", status);
  if (status !== "granted") return;

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: "Workout Session",
      importance: Notifications.AndroidImportance.LOW, // no sound, persistent
      lockscreenVisibility:
        Notifications.AndroidNotificationVisibility.PUBLIC,
      enableVibrate: false,
      showBadge: false,
    });
  }

  // The workout notification is a status line, not an alert: while the app
  // is open it only goes to the notification list, never as a banner (it is
  // updated after every set). Any other notification shows normally.
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const isWorkout = notification.request.identifier === NOTIFICATION_ID;
      return {
        shouldShowAlert: !isWorkout,
        shouldShowBanner: !isWorkout,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    },
  });
}

/** Content last posted: updating with the same text would re-alert for nothing */
let lastPosted: string | null = null;

/** Show or update the ongoing workout notification, silently. */
export async function showWorkoutNotification({
  exerciseName,
  setLabel,
  routineName,
}: {
  exerciseName: string;
  setLabel: string;
  routineName: string;
}) {
  const key = `${exerciseName}|${setLabel}|${routineName}`;
  if (key === lastPosted) return;
  lastPosted = key;

  await Notifications.scheduleNotificationAsync({
    identifier: NOTIFICATION_ID,
    content: {
      title: `🏋️ ${exerciseName}`,
      body: setLabel,
      subtitle: routineName,
      sticky: true, // Android: can't be swiped away
      autoDismiss: false,
      // iOS: updates land in the list / lock screen without a banner, sound
      // or lighting the screen, even when the app is in background
      interruptionLevel: "passive",
      ...(Platform.OS === "android"
        ? {
            priority: Notifications.AndroidNotificationPriority.LOW,
            channelId: CHANNEL_ID,
          }
        : {}),
    },
    trigger: null, // show immediately
  });
}

/** Dismiss the workout notification. */
export async function dismissWorkoutNotification() {
  lastPosted = null;
  await Notifications.dismissNotificationAsync(NOTIFICATION_ID);
}
