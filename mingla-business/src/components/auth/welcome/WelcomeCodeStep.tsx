/**
 * #4764 Phase 1 — the code step. Six boxes drawn over ONE input (#4420), so
 * paste, one-time-code autofill and the number pad still work.
 */
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from "react-native";

import { color, radius, size, space, type } from "../../../constants/designSystem";
import type { HostTheme } from "../../../hooks/useHostTheme";
import { signInFieldFocusChanged } from "./signInDoneBar";
import { authT } from "./welcomeCopy";
import { WelcomeLink } from "./WelcomeParts";

export const CODE_LENGTH = 6;

export function WelcomeCodeStep({
  theme,
  email,
  code,
  verifying,
  sending,
  resendSecondsLeft,
  onChange,
  onResend,
  onChangeEmail,
}: {
  theme: HostTheme;
  email: string;
  code: string;
  verifying: boolean;
  sending: boolean;
  resendSecondsLeft: number;
  onChange: (value: string) => void;
  onResend: () => void;
  onChangeEmail: () => void;
}) {
  const [focused, setFocused] = useState(false);
  // A field that leaves the screen while focused never blurs: lower the
  // Android Done-bar flag on unmount too (signInDoneBar.ts).
  useEffect(() => () => signInFieldFocusChanged(Platform.OS, false), []);
  if (verifying) {
    return (
      <View style={[styles.group, styles.verifying]} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={theme.spinner} />
        <Text style={[styles.title, { color: theme.text1 }]} accessibilityRole="header">
          {authT("code.verifying")}
        </Text>
      </View>
    );
  }
  const waiting = resendSecondsLeft > 0;
  return (
    <View style={styles.group}>
      <Text style={[styles.title, { color: theme.text1 }]} accessibilityRole="header">
        {authT("code.title")}
      </Text>
      <Text style={[styles.sentTo, { color: theme.text2 }]} numberOfLines={2}>
        {authT("code.sentTo", { email })}
      </Text>
      <View style={styles.cells}>
        {Array.from({ length: CODE_LENGTH }, (_, i) => {
          const digit = code[i] ?? "";
          const active = focused && i === Math.min(code.length, CODE_LENGTH - 1);
          return (
            <View
              key={i}
              style={[
                styles.cell,
                {
                  backgroundColor: theme.field,
                  borderColor: active ? theme.focusRing : theme.fieldBorder,
                },
              ]}
              importantForAccessibility="no"
            >
              <Text style={[styles.cellText, { color: theme.text1 }]}>{digit}</Text>
            </View>
          );
        })}
        {/* Its own box over the cells, so the web focus ring (#4420) wraps
            the six boxes and nothing else. */}
        <View style={styles.fieldBox}>
          <TextInput
            style={styles.field}
            value={code}
            onChangeText={onChange}
            onFocus={() => {
            setFocused(true);
            signInFieldFocusChanged(Platform.OS, true);
          }}
            onBlur={() => {
              setFocused(false);
              signInFieldFocusChanged(Platform.OS, false);
            }}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={CODE_LENGTH}
            autoFocus
            caretHidden
            accessibilityLabel={authT("code.field")}
            testID="welcome-code-field"
          />
        </View>
      </View>
      <View style={styles.links}>
        <WelcomeLink
          label={waiting ? authT("code.resendIn", { seconds: resendSecondsLeft }) : authT("code.resend")}
          accessibilityLabel={
            waiting ? authT("code.resendInA11y", { seconds: resendSecondsLeft }) : authT("code.resend")
          }
          onPress={onResend}
          theme={theme}
          disabled={waiting || sending}
          testID="welcome-resend"
        />
        <WelcomeLink
          label={authT("code.changeEmail")}
          onPress={onChangeEmail}
          theme={theme}
          testID="welcome-change-email"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { width: "100%", gap: space[3] },
  verifying: { alignItems: "flex-start" },
  title: { ...type.title },
  sentTo: { ...type.body },
  cells: { flexDirection: "row", gap: space[2], width: "100%" },
  cell: {
    flex: 1,
    minWidth: 0,
    height: size.btn.lg,
    borderWidth: 1,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  cellText: { ...type.title },
  // The real input sits over the boxes, invisible, so a tap anywhere on them
  // focuses it and paste / one-time-code autofill land in one field.
  fieldBox: { ...StyleSheet.absoluteFillObject, borderRadius: radius.sm },
  field: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.011,
    color: color.transparent,
    fontSize: 1,
  },
  links: {
    flexDirection: "row",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space[2],
  },
});
