/**
 * ORCH-0821 — ChatBubble
 * Two variants: user (right-aligned, brand-warm bubble) and assistant
 * (left-aligned glass bubble with AriOrb prefix). Tail corners reduced
 * to radius.xs on the side facing the speaker.
 *
 * ORCH-1101 — density spine + bubble redesign:
 *   - All paddings/radius/maxWidth promoted to the `ariThread` token block.
 *   - User fill → ariPalette.userBubble (= accent.warm #eb7825, the Mingla
 *     brand action color; operator brand-consistency decision 2026-06-08).
 *     iOS subtle ember shadow; Android opaque + overflow:hidden + no shadow;
 *     web no shadow.
 *   - `tail?` prop (default true) for speaker grouping: interior bubbles in a
 *     same-speaker group use 16 on all four corners (smooth column); only the
 *     last bubble gets the 4pt tail.
 *   - Lightweight line-segment renderer (§2.5): `\n\n` → gapGroup space between
 *     paragraph segments; a leading "• " / "- " → a hanging bullet row. No
 *     markdown engine — that's smart-Ari ORCH territory.
 *
 * #4599 — Ari prose is UNBOXED (design contract §5.5): no tile, no hairline,
 * no orb (the turn header owns the one orb), no fake cursor. Paragraphs sit
 * 12 apart, headings are text1 600 with 20 above and 6 below, list items 6
 * apart with a 20 px hanging indent. User bubbles are unchanged.
 */

import React, { useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import {
  ariPalette,
  ariThread,
  color,
  monoFontFamily,
  type,
} from "../../constants/designSystem";
import {
  parseInlineRuns,
  toAccessibleText,
  toSegments,
  type AriBubbleSegment,
  type AriInlineRun,
} from "./ariBubbleSegments";
import { SemanticRevealText } from "./SemanticRevealText";
import { ariCardTokens, useAriTheme } from "./ariTheme";
import { ariUserFacingReplyText } from "./renditions/ariRenditionProtocol";
import { openAriChatLink, openAriRoute, useAriChatKit } from "./ariChatKit";
import {
  planAriTextLinks,
  type AriLinkPiece,
  type AriTextLink,
} from "./ariTextLinks";
import { useBusinessMediaTranslation } from "../../i18n";
import type { HostChatKit } from "../hostChat/hostChatKitType";

export interface ChatBubbleProps {
  role: "user" | "assistant";
  text: string;
  /** When false, the speaker-facing corner stays square-ish (16) instead of
   *  the 4pt tail — used for interior bubbles in a same-speaker group so the
   *  cluster reads as one smooth column. Default true (last/only bubble). */
  tail?: boolean;
  accessibilityLabel?: string;
  reveal?: boolean;
  revealSkipSignal?: number;
  /** A local SSE draft is still receiving smoothed words. */
  streaming?: boolean;
  surface?: "main" | "website";
  /** #4599 one card — names the server linked (`structured.links`). */
  links?: readonly AriTextLink[];
}

/** The segmenter lives in its own leaf module so neither this file nor
 *  `SemanticRevealText` has to import the other (I-PROPOSED-K). Re-exported
 *  here because this is where callers have always imported it from. */
export type { AriBubbleSegment } from "./ariBubbleSegments";
export {
  ariTextLeaksMarkdown,
  parseInlineRuns,
  stripRawMarkdownDelimiters,
  toAccessibleText,
  toSegments,
} from "./ariBubbleSegments";

/**
 * #4734 (D7) — plain words with any link made tappable through the Host chat
 * kit's link rule and opener; Ari's own type stays, a link is only underlined.
 * Before the kit has loaded (a moment) the words are plain text.
 */
const Linked: React.FC<{
  text: string;
  kit: HostChatKit | null;
  /** #4599 one card — this run split around the names Ari linked. */
  pieces?: readonly AriLinkPiece[];
}> = ({ text, kit, pieces }) => {
  const { t } = useBusinessMediaTranslation();
  const theme = useAriTheme();
  if (pieces && pieces.some((piece) => piece.link !== null)) {
    return (
      <>
        {pieces.map((piece, i) =>
          piece.link ? (
            <Text
              key={i}
              accessibilityRole="link"
              accessibilityLabel={`Open ${piece.link.text}`}
              onPress={() =>
                openAriRoute(piece.link!.path, t("chat.link_failed"))
              }
              style={[
                styles.nameLink,
                { textDecorationColor: theme.linkUnderline },
              ]}
              testID="ari-name-link"
            >
              {piece.text}
            </Text>
          ) : (
            <Linked key={i} text={piece.text} kit={kit} />
          ),
        )}
      </>
    );
  }
  if (kit === null) return <>{text}</>;
  const tokens = kit.linkifyMessageText(text);
  if (tokens.every((token) => token.type === "text")) return <>{text}</>;
  return (
    <>
      {tokens.map((token, i) =>
        token.type === "link" ? (
          <Text
            key={i}
            accessibilityRole="link"
            accessibilityLabel={`Open link ${token.text}`}
            onPress={() => openAriChatLink(kit, token.url, t("chat.link_failed"))}
            style={styles.link}
            testID="ari-chat-link"
          >
            {token.text}
          </Text>
        ) : (
          <React.Fragment key={i}>{token.text}</React.Fragment>
        ),
      )}
    </>
  );
};

const InlineRuns: React.FC<{
  text: string;
  style: object | object[];
  /** #4599 one card — per inline run, the pieces after linking names. */
  plan?: readonly (readonly AriLinkPiece[])[];
}> = ({ text, style, plan }) => {
  const kit = useAriChatKit();
  const runs = parseInlineRuns(text);
  const onlyPlain = runs.length === 1 && runs[0].kind === "plain";
  if (onlyPlain) {
    return (
      <Text selectable style={style}>
        <Linked text={runs[0].text} kit={kit} pieces={plan?.[0]} />
      </Text>
    );
  }
  return (
    <Text selectable style={style}>
      {runs.map((run: AriInlineRun, i) => {
        if (run.kind === "strong") {
          return (
            <Text key={i} style={[style, styles.strong]}>
              <Linked text={run.text} kit={kit} pieces={plan?.[i]} />
            </Text>
          );
        }
        if (run.kind === "em") {
          return (
            <Text key={i} style={[style, styles.em]}>
              <Linked text={run.text} kit={kit} pieces={plan?.[i]} />
            </Text>
          );
        }
        if (run.kind === "code") {
          return (
            <Text key={i} style={[style, styles.code]}>
              {run.text}
            </Text>
          );
        }
        return (
          <Text key={i}>
            <Linked text={run.text} kit={kit} pieces={plan?.[i]} />
          </Text>
        );
      })}
    </Text>
  );
};

const SegmentView: React.FC<{
  seg: AriBubbleSegment;
  style: object;
  topGap: number;
  prose: boolean;
  plan?: readonly (readonly AriLinkPiece[])[];
}> = ({ seg, style, topGap, prose, plan }) => {
  const theme = useAriTheme();
  if (seg.kind === "section_label") {
    return (
      <View accessibilityRole="header" style={{ marginTop: topGap }}>
        <InlineRuns
          text={seg.text}
          plan={plan}
          style={[
            style,
            prose ? styles.heading : styles.sectionLabel,
            prose ? { color: theme.text1 } : null,
          ]}
        />
      </View>
    );
  }
  if (seg.kind === "bullet") {
    return (
      <View style={[styles.bulletRow, { marginTop: topGap }]}>
        {prose ? (
          <View style={styles.bulletColumn}>
            <View
              style={[styles.bulletDot, { backgroundColor: theme.text2 }]}
            />
          </View>
        ) : (
          <Text style={[style, styles.bulletGlyph]}>•</Text>
        )}
        <View style={styles.bulletText}>
          <InlineRuns text={seg.text} style={style} plan={plan} />
        </View>
      </View>
    );
  }
  if (seg.kind === "numbered") {
    return (
      <View style={[styles.bulletRow, { marginTop: topGap }]}>
        <Text
          style={[
            style,
            prose ? styles.numberColumn : styles.numberGlyph,
            prose ? { color: theme.text2 } : null,
          ]}
        >
          {seg.n ?? 1}.
        </Text>
        <View style={styles.bulletText}>
          <InlineRuns text={seg.text} style={style} plan={plan} />
        </View>
      </View>
    );
  }
  return (
    <View style={{ marginTop: topGap }}>
      <InlineRuns text={seg.text} style={style} plan={plan} />
    </View>
  );
};

const isListItem = (seg: AriBubbleSegment | undefined): boolean =>
  seg?.kind === "bullet" || seg?.kind === "numbered";

/** §2 — the gap above a block, from the block before it. */
export function ariProseGapAbove(
  previous: AriBubbleSegment | undefined,
  current: AriBubbleSegment,
): number {
  if (!previous) return 0;
  if (current.kind === "section_label") return ariThread.gapHeadingAbove;
  if (previous.kind === "section_label") return ariThread.gapHeadingBelow;
  if (isListItem(previous) && isListItem(current)) return ariThread.gapListItem;
  return ariThread.gapParagraph;
}

/**
 * #4599 one card — per segment, per inline run, the pieces after linking the
 * server's names: first occurrence of each in reading order, never inside
 * code. Computed once per render from the whole message, so it is stable.
 */
export function ariBubbleLinkPlan(
  texts: readonly string[],
  links: readonly AriTextLink[],
): AriLinkPiece[][][] | null {
  if (links.length === 0) return null;
  const claimed = new Set<string>();
  return texts.map((segmentText) =>
    planAriTextLinks(
      parseInlineRuns(segmentText).map((run) => ({
        text: run.text,
        linkable: run.kind !== "code",
      })),
      links,
      claimed,
    ),
  );
}

const BubbleText: React.FC<{
  text: string;
  style: object;
  prose?: boolean;
  links?: readonly AriTextLink[];
}> = ({ text, style, prose = false, links }) => {
  const segments = toSegments(text);
  const plan = ariBubbleLinkPlan(
    segments.length === 0 ? [text] : segments.map((seg) => seg.text),
    links ?? [],
  );
  // Fast path: a single plain paragraph with no inline markup.
  if (
    segments.length === 1 &&
    segments[0].kind === "paragraph" &&
    parseInlineRuns(segments[0].text).every((r) => r.kind === "plain")
  ) {
    return (
      <InlineRuns text={segments[0].text} style={style} plan={plan?.[0]} />
    );
  }
  if (segments.length === 0) {
    return <InlineRuns text={text} style={style} plan={plan?.[0]} />;
  }
  return (
    <View>
      {segments.map((seg, i) => (
        <SegmentView
          key={i}
          seg={seg}
          style={style}
          prose={prose}
          plan={plan?.[i]}
          topGap={
            prose
              ? ariProseGapAbove(segments[i - 1], seg)
              : i === 0
                ? 0
                : ariThread.gapGroup
          }
        />
      ))}
    </View>
  );
};

export const ChatBubble: React.FC<ChatBubbleProps> = ({
  role,
  text,
  tail = true,
  accessibilityLabel,
  reveal = false,
  revealSkipSignal = 0,
  streaming = false,
  surface = "main",
  links,
}) => {
  const theme = useAriTheme();
  // #4599 one card — once the reveal settles, a message with linked names
  // draws through the settled renderer so the names become tappable.
  const [revealSettled, setRevealSettled] = useState(false);
  const hasLinks = !!links && links.length > 0;
  const revealing = reveal && !(hasLinks && revealSettled);
  if (role === "user") {
    return (
      <View
        style={styles.userRow}
        accessibilityRole="text"
        accessibilityLabel={
          accessibilityLabel ?? `You said: ${toAccessibleText(text)}`
        }
      >
        <View
          style={[styles.userBubble, tail ? styles.userTail : styles.noTail]}
        >
          <BubbleText text={text} style={styles.userText} />
        </View>
      </View>
    );
  }
  const publicText = ariUserFacingReplyText(text);
  return (
    <View
      style={styles.ariProse}
      accessible={!revealing}
      accessibilityRole="text"
      // §7 — never announce word by word; the turn header announces once.
      accessibilityLiveRegion="none"
      aria-busy={streaming ? true : undefined}
      accessibilityLabel={
        !revealing
          ? (accessibilityLabel ?? `Ari said: ${toAccessibleText(publicText)}`)
          : undefined
      }
    >
      {revealing ? (
        <SemanticRevealText
          text={publicText}
          textStyle={[styles.ariText, { color: theme.text1 }]}
          skipSignal={revealSkipSignal}
          surface={surface}
          onSettled={hasLinks ? () => setRevealSettled(true) : undefined}
        />
      ) : (
        <BubbleText
          text={publicText}
          style={[styles.ariText, { color: theme.text1 }]}
          prose
          links={links}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  // #4734 (D7): a link keeps Ari's colours and type, underlined.
  link: {
    textDecorationLine: "underline",
  },
  // #4599 one card: a linked name keeps the prose colour and weight; only a
  // 1 px underline in the theme's linkUnderline (set inline) marks it.
  nameLink: {
    textDecorationLine: "underline",
    textDecorationStyle: "solid",
    // Web only (react-native-web passes it to CSS); native ignores it.
    ...(Platform.OS === "web"
      ? ({ textUnderlineOffset: ariCardTokens.linkUnderlineOffset } as object)
      : {}),
  },
  userRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  userBubble: {
    backgroundColor: ariPalette.userBubble,
    borderRadius: ariThread.bubbleRadius, // 16 base on all corners
    paddingHorizontal: ariThread.bubblePadH, // 12
    paddingVertical: ariThread.bubblePadV, // 8
    maxWidth: "84%",
    // iOS: subtle ember lift. Android/web: no shadow (opaque fill carries it).
    ...Platform.select({
      ios: {
        shadowColor: ariPalette.ember,
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.18,
        shadowRadius: 4,
      },
      default: {
        overflow: "hidden",
      },
    }),
  },
  // Tail = bottom-right for the user (overrides the base 16 on that one corner).
  userTail: {
    borderBottomRightRadius: ariThread.bubbleTail, // 4
  },
  // #4599 §5.5 — Ari prose is unboxed: no fill, no hairline, no tail.
  ariProse: {
    alignSelf: "stretch",
    maxWidth: ariThread.bubbleMaxWidth,
  },
  // Interior grouped bubble: keep all four corners at the 16 base (no tail).
  noTail: {},
  userText: {
    fontSize: ariThread.bodyFont,
    lineHeight: ariThread.bodyLine,
    color: color.ink,
    letterSpacing: -0.1,
  },
  ariText: {
    fontSize: ariThread.bodyFont,
    lineHeight: ariThread.bodyLine,
    color: color.text1,
    letterSpacing: -0.1,
  },
  bulletRow: {
    flexDirection: "row",
  },
  bulletGlyph: {
    color: color.text3,
    width: 6,
    marginRight: 6,
  },
  numberGlyph: {
    color: color.text3,
    width: 18,
    marginRight: 6,
  },
  bulletText: {
    flex: 1,
  },
  sectionLabel: {
    fontWeight: "600",
    color: color.text2,
    letterSpacing: 0.2,
  },
  // §3 — prose headings 17/22 600 in text1 (were dimmer text2).
  heading: {
    fontSize: type.h2.fontSize,
    lineHeight: ariThread.proseHeadingLine,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: type.h2.letterSpacing,
  },
  // §2 — bullet: 5 px dot at x=6, y=10 inside a 20 px hanging indent.
  bulletColumn: {
    width: ariThread.bulletIndent,
  },
  bulletDot: {
    position: "absolute",
    left: ariThread.bulletDotLeft,
    top: ariThread.bulletDotTop,
    width: ariThread.bulletDot,
    height: ariThread.bulletDot,
    borderRadius: ariThread.bulletDot / 2,
    backgroundColor: color.text2,
  },
  numberColumn: {
    minWidth: ariThread.numberColMin,
    marginRight: ariThread.numberGap,
    textAlign: "right",
    color: color.text2,
    fontVariant: ["tabular-nums"],
  },
  strong: {
    fontWeight: "600",
  },
  em: {
    fontStyle: "italic",
  },
  code: {
    fontFamily: monoFontFamily,
  },
});

export default ChatBubble;
