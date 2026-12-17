/**
 * #4931 §5.7 — can this phone hear from Mingla Host? One answer for the
 * "Notifications are off" banner, from the OS permission, the OneSignal
 * subscription and token, and whether this build has push at all.
 *
 * Nothing here prompts by itself: the one-time automatic prompt
 * (usePushPermissionMoment) is unchanged. The banner's buttons act only when
 * the host taps them. Every OneSignal call stays in oneSignalService.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  canRequestPushPermission,
  isPushAvailableInBuild,
  readPushRegistrationState,
  repairPushRegistration,
  requestPushPermission,
  type PushRegistrationState,
} from "../services/oneSignalService";
import { ensurePushRegistration } from "../services/pushRegistrationHealth";
import { BUSINESS_INVITE_ONELINK_URL } from "../constants/storeLinks";

export type PushHealthState =
  | "ok"
  | "never_asked"
  | "denied"
  | "unsubscribed"
  | "unavailable_build"
  | "web";

export const PUSH_OFF_DISMISS_KEY = "mingla-business.pushOffBannerDismissedUntil.v1";
export const PUSH_OFF_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

/** Pure: the banner state from what the phone reports. null = not known yet. */
export function derivePushHealth(input: {
  platform: string;
  availableInBuild: boolean;
  registration: PushRegistrationState | null;
}): PushHealthState | null {
  if (input.platform === "web") return "web";
  if (!input.availableInBuild) return "unavailable_build";
  const reg = input.registration;
  if (reg === null || !reg.sdkReady) return null;
  if (reg.permission === "not_determined") return "never_asked";
  if (reg.permission === "denied") return "denied";
  if (!reg.optedIn || !reg.subscriptionIdPresent || !reg.tokenPresent) return "unsubscribed";
  return "ok";
}

export interface PushHealth {
  state: PushHealthState | null;
  /** True while the banner was dismissed in the last 7 days. */
  dismissed: boolean;
  busy: boolean;
  /** Runs the fix for the current state. Never throws. */
  act: () => Promise<void>;
  dismiss: () => Promise<void>;
}

export function usePushHealth(userId: string | null): PushHealth {
  const [registration, setRegistration] = useState<PushRegistrationState | null>(null);
  const [dismissed, setDismissed] = useState(true);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const web = Platform.OS === "web";
  const available = web ? false : isPushAvailableInBuild();

  const reread = useCallback(async (): Promise<void> => {
    if (web || !available) return;
    try {
      const next = await readPushRegistrationState();
      if (live.current) setRegistration(next);
    } catch (err) {
      // readPushRegistrationState never throws today; if it does, the banner
      // keeps its last answer rather than vanishing.
      console.warn("[usePushHealth] read failed", err);
    }
  }, [web, available]);

  useEffect(() => {
    live.current = true;
    void reread();
    AsyncStorage.getItem(PUSH_OFF_DISMISS_KEY)
      .then((until) => {
        if (live.current) setDismissed(until !== null && Number(until) > Date.now());
      })
      .catch((err: unknown) => {
        console.warn("[usePushHealth] dismiss read failed", err);
        if (live.current) setDismissed(false);
      });
    // Back from Settings (or the OS dialog): read again.
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void reread();
    });
    return () => {
      live.current = false;
      sub.remove();
    };
  }, [reread]);

  const state = derivePushHealth({ platform: Platform.OS, availableInBuild: available, registration });

  const act = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      switch (state) {
        case "never_asked":
          await requestPushPermission();
          break;
        case "denied":
          // iOS never asks twice. Android 13+ may ask once more first.
          if (Platform.OS === "android" && (await canRequestPushPermission())) {
            await requestPushPermission();
          } else {
            await Linking.openSettings();
          }
          break;
        case "unsubscribed":
          if (userId !== null) {
            await repairPushRegistration(userId, "relink");
            // Re-reports this phone to host_push_devices (#4549).
            await ensurePushRegistration(userId, "sign_in");
          }
          break;
        case "unavailable_build":
          await Linking.openURL(BUSINESS_INVITE_ONELINK_URL);
          break;
        case "ok":
        case "web":
        case null:
          break;
        default: {
          const unreachable: never = state;
          return unreachable;
        }
      }
    } catch (err) {
      // A permission or settings call that fails leaves the banner up.
      console.warn("[usePushHealth] action failed", state, err);
    } finally {
      if (live.current) setBusy(false);
      await reread();
    }
  }, [busy, state, userId, reread]);

  const dismiss = useCallback(async (): Promise<void> => {
    setDismissed(true);
    try {
      await AsyncStorage.setItem(PUSH_OFF_DISMISS_KEY, String(Date.now() + PUSH_OFF_DISMISS_MS));
    } catch (err) {
      console.warn("[usePushHealth] dismiss write failed", err);
    }
  }, []);

  return { state, dismissed, busy, act, dismiss };
}
