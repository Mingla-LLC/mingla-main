/**
 * #4734 — the Host chat kit's colours and shapes. Every value is a designSystem
 * token (Graphite Glass, #4420 D2), matching constants/brandGroupChatTokens for
 * the values the two share.
 *
 * Kit-only on purpose: a module both the kit chunk and another lazy chunk
 * import is hoisted into the eager web `__common` chunk (+1,072 B when the kit
 * read brandGroupChatTokens). [TRANSITIONAL] wave 3 of #4734 moves the brand
 * group thread onto the kit; then brandGroupChatTokens' bubble values fold in
 * here. Exit: no brand-thread file reads bubble colours from brandGroupChatTokens.
 */
import { color } from "../../constants/designSystem";

export const hostChatTokens = {
  screenBg: color.canvas,
  surfaceRaised: color.card2,
  hairline: color.lineStrong,
  strip: color.fill.tile,
  textPrimary: color.textStrong,
  textSecondary: color.text2,
  textSoft: color.text3,
  textMuted: color.text4,
  /** D1: your own bubble is graphite card3; received bubbles sit on card. */
  mineBubble: color.card3,
  otherBubble: color.card,
  senderName: color.text2,
  mentionBg: color.accentTint,
  mentionText: color.accentText,
  /** Explorer anatomy: round outer corners, tight inner ones. */
  bubbleRadius: 16,
  bubbleTail: 4,
  /** A tappable link inside a bubble, on both graphite surfaces. */
  link: color.infoText,
  /** D6: a staff-only internal note: amber tint, dashed amber edge. */
  noteBg: color.warningTint,
  noteLine: color.warningLine,
  noteText: color.warningText,
  /** A message chosen in a selection, and one landed on by `focus`. */
  selected: color.focus,
  accent: color.accent,
  /** A quoted reply inside a bubble. */
  quoteBg: color.fill.pressed,
  quoteBar: color.accent,
  /** A failed send / error line. */
  danger: color.errorText,
} as const;
