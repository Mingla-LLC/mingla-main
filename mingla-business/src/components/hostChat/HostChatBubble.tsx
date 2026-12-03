/**
 * #4734 — one message in a Host chat: Explorer grouping and corners, the
 * sender's name once per received group, an avatar by the last bubble, and
 * slots for a quote, attachments, reactions, an edited mark and revealed
 * actions. A staff-only internal note is the amber dashed variant (D6).
 */
import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { space } from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { bubbleCorners } from "./hostChatLayout";
import type { HostChatPosition } from "./hostChatRows";

const AVATAR_SLOT = 28;

export interface HostChatBubbleProps {
  mine: boolean;
  position: HostChatPosition;
  variant?: "message" | "note";
  /** Shown over the first bubble of a received group. */
  name?: string | null;
  /** Shown under the last bubble of a group. */
  time?: string | null;
  /** Extra words after the time, e.g. "Edited". */
  timeSuffix?: string | null;
  /** Rendered beside the last bubble of a received group. */
  avatar?: React.ReactNode;
  /** Keeps received bubbles aligned when a group's avatar is shown only once. */
  reserveAvatar?: boolean;
  quote?: React.ReactNode;
  /** The message body (usually a HostChatText). */
  children?: React.ReactNode;
  attachments?: React.ReactNode;
  reactions?: React.ReactNode;
  /** Revealed under the bubble (react, reply, edit, delete). */
  actions?: React.ReactNode;
  /** The note variant's heading, e.g. "Internal note". */
  noteLabel?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
}

const present = (node: React.ReactNode): boolean => node !== null && node !== undefined && node !== false;

/** The pill between two days. */
export function HostChatDayLabel({ label }: { label: string }): React.ReactElement {
  return (
    <View style={styles.dayWrap} accessibilityRole="header">
      <Text style={styles.dayText}>{label}</Text>
    </View>
  );
}

/** A centred system line ("Reopened automatically", "Dami took this over"). */
export function HostChatSystemLine({ text }: { text: string }): React.ReactElement {
  return (
    <Text style={styles.systemLine} accessibilityRole="text">
      {text}
    </Text>
  );
}

export function HostChatBubble({
  mine,
  position,
  variant = "message",
  name,
  time,
  timeSuffix,
  avatar,
  reserveAvatar = false,
  quote,
  children,
  attachments,
  reactions,
  actions,
  noteLabel,
  onPress,
  onLongPress,
  accessibilityLabel,
  testID,
}: HostChatBubbleProps): React.ReactElement {
  const corners = bubbleCorners(mine, position);
  const cornerStyle: StyleProp<ViewStyle> = {
    borderTopLeftRadius: corners.topLeft,
    borderTopRightRadius: corners.topRight,
    borderBottomLeftRadius: corners.bottomLeft,
    borderBottomRightRadius: corners.bottomRight,
  };
  const isNote = variant === "note";
  const hasBody = present(children) || present(quote);
  const meta = [time, timeSuffix].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
  const grouped = position === "middle" || position === "last";
  return (
    <View style={[styles.row, mine && styles.rowMine, grouped ? styles.rowGrouped : styles.rowStart]} testID={testID}>
      {!mine && (reserveAvatar || avatar) ? <View style={styles.avatarSlot}>{avatar ?? null}</View> : null}
      <View style={[styles.column, mine && styles.columnMine, isNote && styles.columnNote]}>
        {name ? <Text style={styles.name} numberOfLines={1}>{name}</Text> : null}
        {hasBody ? (
        <Pressable
          accessibilityRole={onPress ? "button" : undefined}
          accessibilityLabel={accessibilityLabel}
          disabled={!onPress && !onLongPress}
          onPress={onPress}
          onLongPress={onLongPress}
          style={[
            styles.bubble,
            isNote ? styles.bubbleNote : mine ? styles.bubbleMine : styles.bubbleTheirs,
            cornerStyle,
          ]}
        >
          {isNote ? (
            <View style={styles.noteHead}>
              <Icon name="shield" size={12} color={brandGroupChat.noteText} />
              <Text style={styles.noteLabel}>{noteLabel ?? "Internal note"}</Text>
            </View>
          ) : null}
          {quote}
          {children}
        </Pressable>
        ) : null}
        {attachments}
        {reactions}
        {meta ? <Text style={[styles.meta, mine && styles.metaMine]}>{meta}</Text> : null}
        {actions}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dayWrap: { alignSelf: "center", marginTop: 14, marginBottom: 4, paddingHorizontal: space[3], paddingVertical: 4, borderRadius: 999, backgroundColor: brandGroupChat.strip },
  dayText: { color: brandGroupChat.textSecondary, fontSize: 12, fontWeight: "600" },
  systemLine: { alignSelf: "center", marginTop: 10, marginHorizontal: space[4], color: brandGroupChat.textSoft, fontSize: 12, lineHeight: 16, textAlign: "center" },
  row: { flexDirection: "row", alignItems: "flex-end", gap: space[2] },
  rowMine: { justifyContent: "flex-end" },
  rowStart: { marginTop: space[2] },
  rowGrouped: { marginTop: 1 },
  avatarSlot: { width: AVATAR_SLOT, alignItems: "center", justifyContent: "flex-end" },
  column: { maxWidth: "78%", minWidth: 0, alignItems: "flex-start" },
  columnMine: { alignItems: "flex-end" },
  columnNote: { maxWidth: "86%" },
  name: { color: brandGroupChat.senderName, fontSize: 11, lineHeight: 14, fontWeight: "600", marginHorizontal: space[3], marginBottom: 3 },
  bubble: { paddingVertical: 8, paddingHorizontal: space[3], gap: 4, maxWidth: "100%" },
  bubbleMine: { backgroundColor: brandGroupChat.mineBubble, borderWidth: StyleSheet.hairlineWidth, borderColor: brandGroupChat.hairline },
  bubbleTheirs: { backgroundColor: brandGroupChat.otherBubble, borderWidth: StyleSheet.hairlineWidth, borderColor: brandGroupChat.hairline },
  bubbleNote: { backgroundColor: brandGroupChat.noteBg, borderWidth: 1, borderStyle: "dashed", borderColor: brandGroupChat.noteLine },
  noteHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  noteLabel: { color: brandGroupChat.noteText, fontSize: 11, lineHeight: 14, fontWeight: "700", letterSpacing: 0.3 },
  meta: { color: brandGroupChat.textSoft, fontSize: 11, lineHeight: 14, marginTop: 3, marginHorizontal: 4 },
  metaMine: { textAlign: "right" },
});
