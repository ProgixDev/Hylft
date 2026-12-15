import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";

/**
 * Refetch a query each time its screen comes back into focus (tab screens
 * stay mounted, so mounting alone is not enough). The first focus is skipped:
 * useQuery already fetches on mount.
 */
export function useRefetchOnFocus(
  refetch: (options?: { cancelRefetch?: boolean }) => unknown,
) {
  const isFirstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (isFirstFocus.current) {
        isFirstFocus.current = false;
        return;
      }
      // Join a fetch already in flight instead of restarting it
      void refetch({ cancelRefetch: false });
    }, [refetch]),
  );
}
