import { api } from "./api";
import { onItemSynced } from "./syncEngine";

/**
 * After a workout or meal saved offline reaches the server, read again the
 * lists it belongs to. Their copies on the phone (see offlineCopy.ts) then
 * include it, so it is still there the next time the app is opened offline —
 * whichever screen happens to be open now.
 */
export function startRefreshAfterSync() {
  return onItemSynced((item) => {
    const date = typeof item.payload.date === "string" ? item.payload.date : null;
    if (item.type === "workout.create") {
      api.getWorkoutsHistory().catch(() => {});
      if (date) api.getWorkouts(date).catch(() => {});
    } else if (item.type === "meal.create" && date) {
      api.getDailySummary(date).catch(() => {});
    }
  });
}
