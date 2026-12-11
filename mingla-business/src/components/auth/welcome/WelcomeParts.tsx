/**
 * #4764 Phase 1 — the few building blocks every sign-in step shares: the one
 * button, the one notice, the one back arrow (F12) and the one spinner colour.
 */
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

// #2211 — the app's one Dynamic Type ceiling for button labels.
import { BUTTON_MAX_FONT_SCALE } from "../../../constants/dynamicType";
import { radius, size, space, type } from "../../../constants/designSystem";
import type { HostTheme } from "../../../hooks/useHostTheme";
import { Icon } from "../../ui/Icon";
import { authT, type WelcomeNoticeKey } from "./welcomeCopy";
import type { WelcomeNotice } from "./welcomeNotices";

export type WelcomeButtonVariant = "primary" | "secondary";

export function WelcomeButton({
  label,
  onPress,
  theme,
  variant,
  icon,
  busy = false,
  disabled = false,
  accessibilityLabel,
  testID,
  style,
}: {
  label: string;
  onPress: () => void;
  theme: HostTheme;
  variant: WelcomeButtonVariant;
  icon?: React.ReactNode;
  busy?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const primary = variant === "primary";
  const fill = primary ? theme.primaryFill : theme.secondaryFill;
  const text = primary ? theme.primaryText : theme.secondaryText;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: fill },
        !primary && { borderWidth: 1, borderColor: theme.secondaryBorder },
        (disabled || busy) && !busy && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={text} /> : icon}
      {/* Seth's rule: every button is one line. */}
      <Text
        style={[styles.buttonText, { color: text }]}
        numberOfLines={1}
        maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A text link styled as part of the panel (Resend, Change email). */
export function WelcomeLink({
  label,
  onPress,
  theme,
  disabled = false,
  accessibilityLabel,
  testID,
}: {
  label: string;
  onPress: () => void;
  theme: HostTheme;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      testID={testID}
      style={styles.link}
    >
      <Text
        style={[styles.linkText, { color: disabled ? theme.text3 : theme.text1 }]}
        numberOfLines={1}
        maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function WelcomeBack({
  onPress,
  color,
  testID = "welcome-back",
}: {
  onPress: () => void;
  color: string;
  testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={authT("back")}
      testID={testID}
      style={styles.back}
    >
      <Icon name="chevL" size={28} color={color} />
    </Pressable>
  );
}

const NOTICE_KEYS: Record<WelcomeNoticeKey, true> = {
  emailInvalid: true,
  rateLimited: true,
  codeWrong: true,
  codeExpired: true,
  codeFormat: true,
  offline: true,
  retryExhausted: true,
  providerFailed: true,
  providerUnavailable: true,
  cancelled: true,
  sendFailed: true,
  verifyFailed: true,
};

/** F5: one inline note on every platform — never a native Alert. */
export function WelcomeNoticeView({
  notice,
  theme,
  onAction,
}: {
  notice: WelcomeNotice | null;
  theme: HostTheme;
  onAction?: () => void;
}) {
  if (notice === null || NOTICE_KEYS[notice.key] !== true) return null;
  const error = notice.tone === "error";
  return (
    <View
      style={[
        styles.notice,
        error
          ? { backgroundColor: theme.errorFill, borderColor: theme.errorLine }
          : { backgroundColor: theme.neutralFill, borderColor: theme.line },
      ]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="welcome-auth-error"
    >
      <Text style={[styles.noticeTitle, { color: error ? theme.errorText : theme.neutralText }]}>
        {authT(`notice.${notice.key}.title`)}
      </Text>
      <Text style={[styles.noticeBody, { color: error ? theme.errorText : theme.text2 }]}>
        {notice.body ?? authT(`notice.${notice.key}.body`)}
      </Text>
      {notice.action === "sendNewCode" && onAction ? (
        <WelcomeLink
          label={authT(`notice.${notice.key}.action`)}
          onPress={onAction}
          theme={theme}
          testID="welcome-notice-action"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    width: "100%",
    // #2211 — minHeight, never height: at large text sizes the label grows the
    // button instead of being cropped.
    minHeight: size.btn.lg,
    borderRadius: radius.full,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[3],
    paddingHorizontal: space[5],
  },
  buttonText: {
    ...type.btn,
    flexShrink: 1,
  },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.85 },
  link: { paddingVertical: space[2], alignSelf: "flex-start" },
  linkText: { ...type.btn },
  back: {
    width: size.iconBtn.md,
    height: size.iconBtn.md,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: -space[2],
  },
  notice: {
    width: "100%",
    gap: space[1],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
  },
  noticeTitle: { ...type.row },
  noticeBody: { ...type.small },
});
