/**
 * #4304 part 2 — one Brand-group message: the avatar on the last bubble of a
 * group, name + role on the first, an orange-bar quote block, reaction pills,
 * and the time only at the end of a group.
 *
 * #4734: the bubble itself is the Host chat kit's (HostChatBubble: Explorer
 * grouping and corners, the one time format); this row adds what only the
 * Brand group has. The message menu opens from a long-press (phones),
 * right-click or the hover "⋯" (web). Phones also swipe right to reply and
 * double-tap to heart. A message can be selected (focus ring) and is
 * highlighted when `focus` / Show in chat lands on it.
 */
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { color } from "../../constants/designSystem";
import type { BrandGroupMessage } from "../../services/brandGroupsService";
import type { BrandGroupReactionPill } from "../../utils/brandGroupThreadModel";
import type { HostChatPosition } from "../hostChat/kit";
import { Icon } from "../ui/Icon";
import { BrandGroupBubbleGestures } from "./BrandGroupBubbleGestures";
import { BrandGroupPersonAvatar } from "./BrandGroupTile";
import { BRAND_GROUP_MINGLA_TEAM_NAME, BrandGroupMinglaMark, WithBrandGroupMinglaBadge } from "./BrandGroupMinglaMark";
import { brandChatKit } from "./brandChatKit";
import { useBusinessMediaTranslation } from "../../i18n";

const AVATAR = 28;

/**
 * #4420 I1 — only web selects bubble text natively. On iOS / Android a
 * selectable bubble raised the OS "Copy" callout on long-press ON TOP of the
 * app's message menu; there, partial copy is the menu's "Select text" sheet.
 */
export const BUBBLE_TEXT_SELECTABLE = Platform.OS === "web";

/**
 * #4579 — a Mingla admin added to the brand: the avatar carries the Mingla
 * badge (or is the mark itself for the "Mingla Team" fallback name), and the
 * sender line reads "{name} [mark] · Admin". Exported for tests.
 */
export function brandGroupSenderParts(message: BrandGroupMessage, senderLabel: string): {
  mingla: boolean;
  name: string;
  rest: string;
  accessibilityLabel: string;
} {
  const mingla = message.sender_is_mingla_team === true;
  const name = message.sender_display_name;
  const rest = senderLabel.startsWith(name) ? senderLabel.slice(name.length) : "";
  const role = rest.replace(/^\s*·\s*/, "");
  return {
    mingla,
    name: mingla ? name : senderLabel,
    rest: mingla ? rest : "",
    accessibilityLabel: mingla ? [name, "from Mingla", role].filter((part) => part.length > 0).join(", ") : senderLabel,
  };
}

/**
 * #4579 retest P3-3 — the sender line under a bubble: "{name} · {role}". A
 * Mingla admin added automatically is not in the roster the screen maps roles
 * from, so with no server role and no roster role their line fell back to the
 * bare name; per the design it reads "{name} [mark] · Admin", the role every
 * auto-added Mingla admin holds (brand_admin, `memberRoleLabel` "Admin").
 */
export const BRAND_GROUP_MINGLA_TEAM_ROLE_LABEL = "Admin";
export function brandGroupSenderLabel(message: BrandGroupMessage, rosterRoleLabel: string | null): string {
  const supportIdentity = message.sender_role === "Mingla Support";
  const role =
    message.sender_role ??
    rosterRoleLabel ??
    (message.sender_is_mingla_team === true ? BRAND_GROUP_MINGLA_TEAM_ROLE_LABEL : null);
  return `${message.sender_display_name}${role ? ` · ${supportIdentity ? "Mingla Support" : role}` : ""}`;
}

export function BrandGroupMessageRow({
  message,
  mine,
  position,
  showSender,
  showAvatar,
  showTime,
  senderLabel,
  selected,
  highlighted,
  reactions,
  seenBy,
  onOpenMenu,
  onReply,
  onHeart,
  onToggleReaction,
  renderBody,
}: {
  message: BrandGroupMessage;
  mine: boolean;
  position: HostChatPosition;
  showSender: boolean;
  showAvatar: boolean;
  showTime: boolean;
  /** "Ada · Mingla Support" — the role after the name when there is one. */
  senderLabel: string;
  selected: boolean;
  highlighted: boolean;
  reactions: BrandGroupReactionPill[];
  seenBy: string | null;
  onOpenMenu: () => void;
  onReply: () => void;
  onHeart: () => void;
  onToggleReaction: (emoji: string) => void;
  /** The bubble body; file/media bodies open the menu on long-press too. */
  renderBody: (openMenu: () => void) => React.ReactNode;
}): React.ReactElement {
  const kit = brandChatKit();
  const { language } = useBusinessMediaTranslation();
  const [hovered, setHovered] = useState(false);
  const web = Platform.OS === "web";
  const sender = brandGroupSenderParts(message, senderLabel);

  const avatar = !mine && showAvatar ? (
    sender.mingla ? (
      message.sender_display_name === BRAND_GROUP_MINGLA_TEAM_NAME
        ? <BrandGroupMinglaMark size={AVATAR} />
        : (
          <WithBrandGroupMinglaBadge avatarSize={AVATAR}>
            <BrandGroupPersonAvatar name={message.sender_display_name} seed={message.sender_id ?? message.sender_display_name} size={AVATAR} />
          </WithBrandGroupMinglaBadge>
        )
    ) : <BrandGroupPersonAvatar name={message.sender_display_name} seed={message.sender_id ?? message.sender_display_name} size={AVATAR} />
  ) : null;

  const nameNode = showSender && !mine ? (
    sender.mingla ? (
      <View style={styles.senderRow} accessible accessibilityLabel={sender.accessibilityLabel} testID={`brand-group-sender-mingla-${message.id}`}>
        <Text style={styles.senderInRow} numberOfLines={1}>{sender.name}</Text>
        <BrandGroupMinglaMark size={14} testID="brand-group-sender-mark" />
        {sender.rest.length > 0 ? <Text style={styles.senderInRow} numberOfLines={1}>{sender.rest}</Text> : null}
      </View>
    ) : <Text style={styles.sender} numberOfLines={1}>{senderLabel}</Text>
  ) : null;

  const quote = message.reply_content ? (
    <View style={styles.quote}>
      <View style={styles.quoteBar} />
      <View style={styles.quoteCopy}>
        <Text style={styles.quoteName} numberOfLines={1}>{message.reply_sender_display_name || "Message"}</Text>
        <Text style={styles.quoteText} numberOfLines={2}>{message.reply_content}</Text>
      </View>
    </View>
  ) : null;

  const reactionPills = reactions.length > 0 ? (
    <View style={[styles.reactions, mine && styles.reactionsMine]}>
      {reactions.map((pill) => (
        <Pressable
          key={pill.emoji}
          accessibilityRole="button"
          accessibilityLabel={`${pill.emoji} ${pill.count}${pill.mine ? ", you reacted. Tap to remove" : ". Tap to react"}`}
          accessibilityState={{ selected: pill.mine }}
          onPress={() => onToggleReaction(pill.emoji)}
          style={[styles.pill, pill.mine && styles.pillMine]}
        >
          <Text style={styles.pillEmoji}>{pill.emoji}</Text>
          {pill.count > 1 ? <Text style={styles.pillCount}>{pill.count}</Text> : null}
        </Pressable>
      ))}
    </View>
  ) : null;

  const content = (
    <kit.HostChatBubble
      mine={mine}
      position={position}
      nameNode={nameNode}
      avatar={avatar}
      reserveAvatar={!mine}
      quote={quote}
      time={showTime ? kit.chatTimeLabel(message.created_at, new Date(), language) : null}
      timeSuffix={seenBy}
      reactions={reactionPills}
      selected={selected}
      highlighted={highlighted}
      onLongPress={onOpenMenu}
      delayLongPress={320}
      onContextMenu={onOpenMenu}
      accessibilityHint="Long-press for reactions, reply and more"
      bubbleTestID={`brand-group-bubble-${message.id}`}
      wrapBubble={(bubble) => (
        <BrandGroupBubbleGestures onReply={onReply} onDoubleTap={onHeart} enabled={!web}>
          {bubble}
        </BrandGroupBubbleGestures>
      )}
      beside={web ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`More actions for ${message.sender_display_name}'s message`}
          onPress={onOpenMenu}
          style={[styles.more, !hovered && styles.moreHidden]}
          testID={`brand-group-more-${message.id}`}
        >
          <Icon name="moreH" size={16} color={brandGroupChat.textSoft} />
        </Pressable>
      ) : null}
    >
      {renderBody(onOpenMenu)}
    </kit.HostChatBubble>
  );

  if (!web) return content;
  return (
    <Pressable
      accessible={false}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={styles.hoverWrap}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hoverWrap: {},
  sender: { color: brandGroupChat.senderName, fontSize: 12, fontWeight: "700", marginLeft: 12, marginBottom: 3 },
  senderRow: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 12, marginBottom: 3, maxWidth: "100%" },
  senderInRow: { color: brandGroupChat.senderName, fontSize: 12, fontWeight: "700", flexShrink: 1 },
  quote: { flexDirection: "row", gap: 8, padding: 8, borderRadius: 10, backgroundColor: brandGroupChat.quoteBg },
  quoteBar: { width: 3, borderRadius: 2, backgroundColor: brandGroupChat.quoteBar },
  quoteCopy: { flex: 1, minWidth: 0, gap: 2 },
  quoteName: { color: brandGroupChat.textPrimary, fontSize: 12, fontWeight: "700" },
  quoteText: { color: brandGroupChat.textSecondary, fontSize: 12, lineHeight: 16 },
  more: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: brandGroupChat.surfaceRaised },
  moreHidden: { opacity: 0 },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 2, marginLeft: 8 },
  reactionsMine: { marginLeft: 0, marginRight: 8, justifyContent: "flex-end" },
  pill: { minHeight: 24, flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 7, borderRadius: 12, borderWidth: 1, borderColor: brandGroupChat.screenBg, backgroundColor: brandGroupChat.surfaceRaised },
  pillMine: { borderColor: brandGroupChat.accent, backgroundColor: color.card },
  pillEmoji: { fontSize: 13 },
  pillCount: { color: brandGroupChat.textSecondary, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
