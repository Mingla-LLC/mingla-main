/**
 * #4736 (OD-1 b) — adding or changing a bank and managing payouts on a phone,
 * inside the app: one full-screen modal that mints a "payouts" session, shows
 * the payment partner's native payouts component (ConnectPayoutsNative), and,
 * if it cannot open, the in-app failure or paused state with Try again and
 * Contact support. Never a browser (I-4736-PHONE-NO-BROWSER-BANK). Every
 * failure is reported once (reportSecureSetupFailure).
 *
 * Used by bank setup (Add bank), Payments (Add bank / manage payouts) and
 * partner earnings (manage payouts). Phones only: callers never render it on
 * web, where the hosted account management page stays.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, space } from "../../constants/designSystem";
import { reportSecureSetupFailure } from "../brand/brandSetupAnalytics";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/Spinner";
import { useNetInfoSafe } from "../../lib/netinfoSafe";
import { secureSetupT } from "./secureSetupCopy";
import { isNativeConnectModuleAvailable } from "./ConnectOnboardingNative";
import { ConnectPayoutsNative } from "./ConnectPayoutsNative";
import { ConnectSetupFailedState } from "./ConnectSetupFailedState";
import {
  decideConnectOnboardingSurface,
  secureSetupFailureReason,
  unavailableSurfaceReason,
  type SecureSetupFailureReason,
  type SecureSetupSurface,
} from "./nativeConnectOnboarding";

export interface NativePayoutsFlowProps {
  /** Opening it mints a fresh session; closing it calls onClose. */
  open: boolean;
  title: string;
  surface: Extract<SecureSetupSurface, "account_management" | "partner_management">;
  brandId: string | null;
  /** Mints a "payouts" account session and returns its client secret. */
  mintSecret: () => Promise<string>;
  native: { flagLive: boolean; devForce: boolean };
  onClose: () => void;
  onSupport: () => void;
}

type Phase =
  | { kind: "minting" }
  | { kind: "ready"; secret: string }
  | { kind: "failed"; variant: "failed" | "paused" };

/** "flag_off" and a missing module are a pause, not something Try again fixes. */
export const payoutsFailureVariant = (reason: SecureSetupFailureReason): "failed" | "paused" =>
  reason === "flag_off" || reason === "native_unavailable" ? "paused" : "failed";

export const NativePayoutsFlow: React.FC<NativePayoutsFlowProps> = ({
  open,
  title,
  surface,
  brandId,
  mintSecret,
  native,
  onClose,
  onSupport,
}) => {
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>({ kind: "minting" });
  const loadFailedRef = useRef(false);
  const attemptRef = useRef(0);
  const openedAtRef = useRef<number | null>(null);
  const mintRef = useRef(mintSecret);
  mintRef.current = mintSecret;
  const netInfo = useNetInfoSafe();
  const offlineRef = useRef(false);
  offlineRef.current = netInfo?.isConnected === false || netInfo?.isInternetReachable === false;

  const fail = useCallback(
    (reason: SecureSetupFailureReason): void => {
      attemptRef.current += 1;
      const openedAt = openedAtRef.current;
      openedAtRef.current = null;
      reportSecureSetupFailure({
        surface,
        reason,
        platform: Platform.OS,
        brandId,
        secondsFromOpen: openedAt === null ? null : (Date.now() - openedAt) / 1000,
        attempt: attemptRef.current,
      });
      setPhase({ kind: "failed", variant: payoutsFailureVariant(reason) });
    },
    [brandId, surface],
  );

  const start = useCallback(async (): Promise<void> => {
    const input = {
      os: Platform.OS,
      flagLive: native.flagLive,
      devForce: native.devForce,
      moduleAvailable: isNativeConnectModuleAvailable(),
      loadFailed: loadFailedRef.current,
    };
    if (decideConnectOnboardingSurface(input) !== "native") {
      fail(unavailableSurfaceReason(input));
      return;
    }
    // #4736 rework 4 (P2-1) — offline: our own failure state, no web view.
    if (offlineRef.current) {
      fail("offline");
      return;
    }
    setPhase({ kind: "minting" });
    try {
      const secret = await mintRef.current();
      openedAtRef.current = Date.now();
      setPhase({ kind: "ready", secret });
    } catch (error) {
      console.warn("[NativePayoutsFlow] session could not be minted", error);
      fail("session_unavailable");
    }
  }, [fail, native.devForce, native.flagLive]);

  useEffect(() => {
    if (!open) return;
    loadFailedRef.current = false;
    void start();
  }, [open, start]);

  const handleLoadError = useCallback(
    (event: unknown): void => {
      loadFailedRef.current = true;
      fail(secureSetupFailureReason(event));
    },
    [fail],
  );

  const handleRetry = useCallback((): void => {
    loadFailedRef.current = false;
    void start();
  }, [start]);

  if (!open) return null;

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {phase.kind === "ready" ? (
          <ConnectPayoutsNative
            key={phase.secret}
            title={title}
            clientSecret={phase.secret}
            fetchFreshClientSecret={(): Promise<string> => mintRef.current()}
            onClose={onClose}
            onLoadError={handleLoadError}
          />
        ) : phase.kind === "minting" ? (
          <View style={styles.center} testID="native-payouts-minting">
            <Spinner size={48} color={color.text1} />
          </View>
        ) : (
          <>
          <View style={styles.bar}>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={secureSetupT("secureSetup.close")}
              hitSlop={8}
              style={styles.close}
              testID="native-payouts-close"
            >
              <Icon name="close" size={20} color={color.text1} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.failed}>
            <ConnectSetupFailedState
              variant={phase.variant}
              surface={surface}
              attempt={Math.max(1, attemptRef.current)}
              onRetry={phase.variant === "failed" ? handleRetry : undefined}
              onBack={onClose}
              onSupport={onSupport}
            />
          </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  bar: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: space[2] },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  failed: { flexGrow: 1, justifyContent: "center", paddingVertical: space[6] },
});

export default NativePayoutsFlow;
