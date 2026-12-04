/**
 * #4734 — the composer every Host chat shares. One bottom spacer (it drops to
 * the keyboard's visible gap while the keyboard is up), a field that grows to
 * five lines and then scrolls, a send circle dimmed until there is something
 * to send, and slots for attach/link buttons, the reply bar, an attachment
 * tray, the staff Reply / Internal note switch and a failed-send line.
 *
 * It is NOT wrapped in a keyboard view here: the screen wraps the list and the
 * composer together in HostChatKeyboardFrame, so the list shrinks as the
 * composer lifts and the newest message stays above it.
 */
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
  type TextInputSelectionChangeEventData,
  type TextInput as TextInputType,
} from "react-native";
import { KeyboardAvoidingView } from "../../wrappers/SmartKeyboardAvoidingView";
import { DONE_BAR_OCCUPIED } from "../../wrappers/keyboardClearance";

import { hostChatTokens } from "./hostChatTokens";
import { color, radius, space } from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import {
  COMPOSER_LINE_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  COMPOSER_VERTICAL_PADDING,
  composerMaxHeight,
  hostChatChrome,
} from "./hostChatLayout";

export interface HostChatSendError {
  text: string;
  retryLabel: string;
  onRetry: () => void;
}

export interface HostChatComposerProps {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  accessibilityLabel: string;
  sendLabel: string;
  canSend: boolean;
  sending: boolean;
  onSend: () => void;
  /** From useKeyboardHeight(): the composer's bottom space follows it. */
  keyboardHeight: number;
  /** The screen's bottom safe-area inset (the resting bottom space). */
  bottomInset: number;
  /** Staff internal-note mode: amber, dashed. */
  note?: boolean;
  /** Attach / link buttons inside the field, before the input. */
  leading?: React.ReactNode;
  /** Above the field: reply bar, tray, mode switch, hints, suggestions. */
  above?: React.ReactNode;
  sendError?: HostChatSendError | null;
  sendIcon?: "send" | "check";
  editable?: boolean;
  maxLength?: number;
  onKeyPress?: (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => void;
  /** The caret (the brand thread's @mention picker reads it). */
  onSelectionChange?: (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<TextInputType>;
  testID?: string;
  sendTestID?: string;
}

export function HostChatComposer({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  sendLabel,
  canSend,
  sending,
  onSend,
  keyboardHeight,
  bottomInset,
  note = false,
  leading,
  above,
  sendError,
  sendIcon = "send",
  editable = true,
  maxLength,
  onKeyPress,
  onSelectionChange,
  onBlur,
  inputRef,
  testID,
  sendTestID,
}: HostChatComposerProps): React.ReactElement {
  const chrome = hostChatChrome(keyboardHeight, Math.max(bottomInset, space[2]));
  const active = canSend && !sending;
  return (
    <View style={[styles.composer, note && styles.composerNote, { paddingBottom: chrome.composerBottom }]} testID={testID ? `${testID}-bar` : undefined}>
      {above}
      {sendError ? (
        <View style={styles.errorLine} accessibilityRole="alert">
          <Text style={styles.errorText}>{sendError.text}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={sendError.retryLabel} onPress={sendError.onRetry} hitSlop={8}>
            <Text style={styles.retryText}>{sendError.retryLabel}</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.line}>
        <View style={[styles.field, note && styles.fieldNote]}>
          {leading}
          <TextInput
            ref={inputRef}
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={hostChatTokens.textMuted}
            multiline
            editable={editable}
            maxLength={maxLength}
            onKeyPress={onKeyPress}
            onSelectionChange={onSelectionChange}
            onBlur={onBlur}
            blurOnSubmit={false}
            style={styles.input}
            accessibilityLabel={accessibilityLabel}
            testID={testID}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sendLabel}
          accessibilityState={{ disabled: !active, busy: sending }}
          disabled={!active}
          onPress={onSend}
          style={[styles.send, !active && styles.sendIdle, active && note && styles.sendNote]}
          testID={sendTestID}
        >
          {sending ? (
            <ActivityIndicator size="small" color={color.ink} />
          ) : (
            <Icon name={sendIcon} size={20} color={active ? color.ink : color.text4} />
          )}
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The one keyboard boundary of a chat screen: it wraps the list and the
 * composer together and lifts them by the keyboard, budgeting only the Done
 * bar (DONE_BAR_OCCUPIED). The list is an inverted FlatList, so it needs no
 * scroll call and no keyboard-aware scroll view.
 */
export function HostChatKeyboardFrame({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={DONE_BAR_OCCUPIED} style={styles.frame}>
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  composer: { paddingHorizontal: space[3], paddingTop: space[2], gap: space[2], backgroundColor: hostChatTokens.screenBg },
  composerNote: { backgroundColor: hostChatTokens.noteBg },
  line: { flexDirection: "row", alignItems: "flex-end", gap: space[2] },
  field: {
    flex: 1,
    minHeight: COMPOSER_MIN_HEIGHT,
    flexDirection: "row",
    alignItems: "flex-end",
    paddingLeft: space[1],
    borderRadius: radius.xl,
    backgroundColor: hostChatTokens.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: hostChatTokens.hairline,
  },
  fieldNote: { borderWidth: 1, borderStyle: "dashed", borderColor: hostChatTokens.noteLine },
  input: {
    flex: 1,
    minHeight: COMPOSER_MIN_HEIGHT,
    maxHeight: composerMaxHeight(),
    paddingHorizontal: space[2],
    paddingVertical: COMPOSER_VERTICAL_PADDING,
    fontSize: 16,
    lineHeight: COMPOSER_LINE_HEIGHT,
    color: color.text1,
  },
  send: { width: COMPOSER_MIN_HEIGHT, height: COMPOSER_MIN_HEIGHT, borderRadius: radius.full, backgroundColor: color.paper, alignItems: "center", justifyContent: "center" },
  sendIdle: { backgroundColor: color.card3 },
  sendNote: { backgroundColor: color.warning },
  errorLine: { flexDirection: "row", alignItems: "center", gap: space[2] },
  errorText: { color: hostChatTokens.danger, fontSize: 12, lineHeight: 16, flexShrink: 1 },
  retryText: { color: hostChatTokens.textPrimary, fontSize: 12, fontWeight: "700", textDecorationLine: "underline" },
});
