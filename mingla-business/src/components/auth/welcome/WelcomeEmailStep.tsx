/**
 * #4764 Phase 1 — the email step.
 * F2: Send code works only for an address that can be sent to; the hint shows
 * after the field loses focus. F9: the focus ring shows only while focused.
 */
import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";

import { radius, size, space, type } from "../../../constants/designSystem";
import type { HostTheme } from "../../../hooks/useHostTheme";
import { signInFieldFocusChanged } from "./signInDoneBar";
import { authT } from "./welcomeCopy";
import { WelcomeButton } from "./WelcomeParts";

export function WelcomeEmailStep({
  theme,
  email,
  sendable,
  showHint,
  sending,
  onChange,
  onBlur,
  onSend,
}: {
  theme: HostTheme;
  email: string;
  sendable: boolean;
  showHint: boolean;
  sending: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  onSend: () => void;
}) {
  const [focused, setFocused] = useState(false);
  // A field that leaves the screen while focused never blurs: lower the
  // Android Done-bar flag on unmount too (signInDoneBar.ts).
  useEffect(() => () => signInFieldFocusChanged(Platform.OS, false), []);
  const inputRef = useRef<TextInput>(null);
  // The field is locked while sending, which drops focus; hand it back when a
  // send fails, so Return (or the keyboard) works for the next try.
  const wasSending = useRef(sending);
  useEffect(() => {
    if (wasSending.current && !sending) inputRef.current?.focus();
    wasSending.current = sending;
  }, [sending]);
  return (
    <View style={styles.group}>
      <Text style={[styles.title, { color: theme.text1 }]} accessibilityRole="header">
        {authT("email.title")}
      </Text>
      {/* The box is the field (border, focus colour); on web the global
          #4420 focus CSS rings the box that directly holds a focused input. */}
      <View
        style={[
          styles.field,
          {
            backgroundColor: theme.field,
            borderColor: focused ? theme.focusRing : showHint ? theme.errorLine : theme.fieldBorder,
          },
        ]}
      >
        <TextInput
          ref={inputRef}
          style={[styles.input, { color: theme.text1 }]}
          value={email}
          onChangeText={onChange}
          onFocus={() => {
            setFocused(true);
            signInFieldFocusChanged(Platform.OS, true);
          }}
          onBlur={() => {
            setFocused(false);
            signInFieldFocusChanged(Platform.OS, false);
            onBlur();
          }}
          placeholder={authT("email.placeholder")}
          // text2 on the field fill meets 4.5:1 in both themes (placeholder text is
          // text; issue_4764_host_theme pins the pair). text3 is only 3:1.
          placeholderTextColor={theme.text2}
          autoCapitalize="none"
          autoComplete="email"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          returnKeyType="send"
          onSubmitEditing={onSend}
          editable={!sending}
          autoFocus
          accessibilityLabel={authT("email.label")}
          testID="welcome-email-field"
        />
      </View>
      {showHint ? (
        <Text style={[styles.hint, { color: theme.errorText }]} accessibilityLiveRegion="polite">
          {authT("email.check")}
        </Text>
      ) : null}
      <WelcomeButton
        label={sending ? authT("email.sending") : authT("email.send")}
        accessibilityLabel={authT("email.send")}
        onPress={onSend}
        theme={theme}
        variant="primary"
        busy={sending}
        disabled={!sendable}
        testID="welcome-send-code"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { width: "100%", gap: space[3] },
  title: { ...type.title },
  field: {
    width: "100%",
    minHeight: size.btn.lg,
    borderWidth: 1,
    borderRadius: radius.md,
    justifyContent: "center",
  },
  input: {
    flex: 1,
    minHeight: size.btn.lg - 2,
    paddingHorizontal: space[4],
    ...type.body,
    lineHeight: undefined,
  },
  hint: { ...type.small },
});
