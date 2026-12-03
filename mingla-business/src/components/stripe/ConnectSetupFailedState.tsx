/**
 * #4736 (S2, design §2) — the in-app answer when secure setup cannot open on
 * a phone. The host stays in the app; nothing opens a browser
 * (I-4736-PHONE-NO-BROWSER-BANK).
 *
 *   failed   — the screen did not load (timeout, load error, unsafe settings):
 *              Try again (fresh session) + Contact support.
 *   paused   — switch off or the native module missing: Back to payments +
 *              Contact support.
 *   computer — no in-app screen exists yet (add bank, manage payouts, tax,
 *              partner payouts): finish on host.usemingla.com, Copy link.
 *
 * Phones only: callers render it behind `Platform.OS !== "web"`; Host web keeps
 * its hosted pages. Copy never names the payment partner.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { color, monoFontFamily, radius, space, type } from "../../constants/designSystem";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import type { SecureSetupSurface } from "./nativeConnectOnboarding";
import {
  HOST_WEB_ADDRESS,
  secureSetupT,
  type ComputerStopGapKind,
} from "./secureSetupCopy";

/** Best effort, loaded on use: a module-scope expo import breaks the render suites. */
const notifyHaptic = (kind: "success" | "warning"): void => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require("expo-haptics") as typeof import("expo-haptics");
    void Promise.resolve(
      Haptics.notificationAsync(
        kind === "success" ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning,
      ),
    ).catch((error: unknown) => console.warn("[haptics] unavailable", error));
  } catch (error) {
    console.warn("[haptics] unavailable", error);
  }
};

export type ConnectSetupFailedVariant = "failed" | "paused" | "computer";

export interface ConnectSetupFailedStateProps {
  variant: ConnectSetupFailedVariant;
  /** Reporting field only; also picks the stop-gap words when `computerKind` is absent. */
  surface: SecureSetupSurface;
  /** 1 for the first failure on this screen; 2+ switches to the "still not opening" body. */
  attempt: number;
  /** The "computer" variant's words. */
  computerKind?: ComputerStopGapKind;
  /** "failed" only: mints a fresh session. */
  onRetry?: () => void;
  retrying?: boolean;
  onBack: () => void;
  onSupport: () => void;
  testID?: string;
}

const kindForSurface = (surface: SecureSetupSurface): ComputerStopGapKind => {
  switch (surface) {
    case "account_management":
      return "manage";
    case "tax":
      return "tax";
    case "partner_management":
    case "partner_onboarding":
      return "partner";
    case "onboarding":
      return "bank";
    default: {
      const never: never = surface;
      return never;
    }
  }
};

const copyHostAddress = async (): Promise<void> => {
  // Lazy: some Jest / web environments cannot parse Expo's ESM clipboard entry.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const clipboard = require("expo-clipboard") as typeof import("expo-clipboard");
  await clipboard.setStringAsync(`https://${HOST_WEB_ADDRESS}`);
};

export const ConnectSetupFailedState: React.FC<ConnectSetupFailedStateProps> = ({
  variant,
  surface,
  attempt,
  computerKind,
  onRetry,
  retrying = false,
  onBack,
  onSupport,
  testID,
}) => {
  const reduceMotion = useReducedMotionNative();
  const enter = useRef(new Animated.Value(0)).current;
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    Animated.timing(enter, {
      toValue: 1,
      duration: reduceMotion ? 200 : 260,
      useNativeDriver: true,
    }).start();
    if (variant === "failed") {
      notifyHaptic("warning");
    }
    try {
      AccessibilityInfo.announceForAccessibility(
        variant === "failed" ? secureSetupT("secureSetup.announceFailed") : secureSetupT("secureSetup.announcePaused"),
      );
    } catch (error) {
      console.warn("[ConnectSetupFailedState] announcement unavailable", error);
    }
  }, [enter, reduceMotion, variant]);

  const kind = computerKind ?? kindForSurface(surface);
  const title =
    variant === "failed"
      ? secureSetupT("secureSetup.failedTitle")
      : variant === "paused"
        ? secureSetupT("secureSetup.pausedTitle")
        : secureSetupT(`secureSetup.computer.${kind}.title`);
  const body =
    variant === "failed"
      ? secureSetupT(attempt >= 2 ? "secureSetup.failedBodyRepeat" : "secureSetup.failedBody")
      : variant === "paused"
        ? secureSetupT("secureSetup.pausedBody")
        : secureSetupT(`secureSetup.computer.${kind}.body`);

  const handleCopy = (): void => {
    copyHostAddress()
      .then(() => {
        setCopyState("copied");
        AccessibilityInfo.announceForAccessibility(secureSetupT("secureSetup.linkCopied"));
      })
      .catch((error: unknown) => {
        console.warn("[ConnectSetupFailedState] copy failed", error);
        setCopyState("failed");
      });
  };

  const translateY = enter.interpolate({ inputRange: [0, 1], outputRange: [reduceMotion ? 0 : 8, 0] });

  return (
    <Animated.View
      style={[styles.root, { opacity: enter, transform: [{ translateY }] }]}
      testID={testID ?? `secure-setup-${variant}`}
    >
      <View style={styles.stateBlock}>
        <View style={[styles.iconCircle, variant === "failed" ? styles.iconCircleFailed : styles.iconCircleNeutral]}>
          <Icon
            name={variant === "failed" ? "flag" : variant === "paused" ? "pause" : "globe"}
            size={28}
            color={variant === "failed" ? color.errorText : color.text1}
          />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        <Text style={styles.body}>{body}</Text>
        {variant === "computer" ? (
          <View style={styles.addressChip} testID="secure-setup-address">
            <Text style={styles.addressText} selectable>
              {HOST_WEB_ADDRESS}
            </Text>
          </View>
        ) : null}
        {copyState === "copied" ? (
          <Text style={styles.note} accessibilityRole="alert">
            {secureSetupT("secureSetup.linkCopied")}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        {variant === "failed" && onRetry !== undefined ? (
          <Button
            label={retrying ? secureSetupT("secureSetup.retrying") : secureSetupT("secureSetup.tryAgain")}
            onPress={onRetry}
            variant="primary"
            size="lg"
            fullWidth
            loading={retrying}
            disabled={retrying}
            accessibilityLabel={secureSetupT("secureSetup.tryAgainA11y")}
            testID="secure-setup-try-again"
          />
        ) : null}
        {variant === "computer" ? (
          <Button
            label={secureSetupT("secureSetup.copyLink")}
            onPress={handleCopy}
            variant="primary"
            size="lg"
            fullWidth
            accessibilityLabel={secureSetupT("secureSetup.copyLinkA11y")}
            testID="secure-setup-copy-link"
          />
        ) : null}
        {variant !== "failed" ? (
          <Button
            label={secureSetupT("secureSetup.backToPayments")}
            onPress={onBack}
            variant="secondary"
            size="md"
            fullWidth
            accessibilityLabel={secureSetupT("secureSetup.backToPayments")}
            testID="secure-setup-back"
          />
        ) : null}
        <Button
          label={secureSetupT("secureSetup.contactSupport")}
          onPress={onSupport}
          variant="secondary"
          size="md"
          fullWidth
          accessibilityLabel={secureSetupT("secureSetup.contactSupportA11y")}
          testID="secure-setup-support"
        />
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  root: {
    width: "100%",
    gap: space[7],
    paddingHorizontal: space[4],
  },
  stateBlock: {
    alignItems: "center",
    gap: space[4],
  },
  iconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconCircleFailed: {
    backgroundColor: color.errorTint,
    borderColor: color.errorLine,
  },
  iconCircleNeutral: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
    textAlign: "center",
  },
  body: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
    textAlign: "center",
  },
  addressChip: {
    backgroundColor: color.fill.inset,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  addressText: {
    fontFamily: monoFontFamily,
    fontSize: 13,
    lineHeight: 18,
    color: color.text1,
  },
  note: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    textAlign: "center",
  },
  actions: {
    gap: space[2],
  },
});

export default ConnectSetupFailedState;
