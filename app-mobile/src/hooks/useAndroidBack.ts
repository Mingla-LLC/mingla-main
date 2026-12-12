/**
 * Issue #4832: Android hardware Back for an in-tree overlay screen (one that is
 * rendered by its host instead of pushed as a route, e.g. ViewFriendProfileScreen).
 * Without this, Back falls through to Expo Router at the root and Android exits.
 *
 * Registered once while enabled; it calls the latest handler from a ref and
 * consumes the press. RN calls the most recently added listener first, so a
 * sheet that registers its own handler after this one (BaseBottomSheet when
 * not wrapped) and RN Modals (which take the press natively) still close first.
 */
import { useEffect, useRef } from "react";
import { BackHandler, Platform } from "react-native";

export function useAndroidBack(handler: () => void, enabled: boolean = true): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (Platform.OS !== "android" || !enabled) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      handlerRef.current();
      return true;
    });
    return () => sub.remove();
  }, [enabled]);
}
