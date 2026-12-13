/**
 * #4599 — the design contract's §5.6 shared card header for read cards
 * (`kind === "result"`): a 28×28 icon well, the title and a one-line meta.
 * A result card shows no eyebrow and no decorative graphic; this also applies
 * to read cards already stored in older messages.
 *
 * #4599 one card ("text first, one card"): this is now the header of EVERY
 * Ari answer card (result, receipt, proposal, research): icon well 28 (radius
 * 9), title 15/20 600, count on the right 13/18 500 text2, meta 12/16 text2.
 * Colours come from the Ari theme so the card themes when light goes live.
 *
 * Imported only by AriRenditionPreview (the lazy Ari chunk).
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { Icon, type IconName } from "../../ui/Icon";
import { ariCardTokens, useAriTheme } from "../ariTheme";
import type { AriRenditionBlockV2 } from "./ariRenditionProtocol";

/** The header icon follows the card's first block. */
export function ariCardHeaderIcon(
  firstBlock: AriRenditionBlockV2 | undefined,
): IconName {
  switch (firstBlock?.type) {
    case "event_list":
      return "calendar";
    case "metrics":
      return "chart";
    case "table":
      return "grid";
    case "checklist":
    case "timeline":
      return "list";
    default:
      return "sparkle";
  }
}

/** #4599 one card — the header icon for each canonical card kind. */
export function ariCanonicalCardIcon(
  kind: string,
  firstBlock: AriRenditionBlockV2 | undefined,
): IconName {
  if (kind === "receipt") return "check";
  if (kind === "proposal") return "edit";
  if (kind === "research") return "search";
  return ariCardHeaderIcon(firstBlock);
}

/** #4599 one card — the header subtitle wraps to at most three lines. */
export const ARI_CARD_META_MAX_LINES = 3;

export const AriCardHeader: React.FC<{
  title: string;
  meta: string;
  icon: IconName;
  /** #4599 — "50 of 76": right-aligned, 13/18 500 text2. */
  countLabel?: string;
  /** #4599 one card — the receipt tick is drawn in the success colour. */
  tone?: "default" | "success";
}> = ({ title, meta, icon, countLabel, tone = "default" }) => {
  const theme = useAriTheme();
  return (
    <View style={styles.header}>
      <View
        style={[styles.well, { backgroundColor: theme.iconWell }]}
        testID="ari-card-header-icon"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon
          name={icon}
          size={ariCardTokens.iconSize}
          color={tone === "success" ? theme.success : theme.text2}
        />
      </View>
      <View style={styles.copy}>
        <Text
          style={[styles.title, { color: theme.text1 }]}
          numberOfLines={1}
          accessibilityRole="header"
        >
          {title}
        </Text>
        {meta ? (
          // #4599 one card: the subtitle (a receipt's "This is the event now
          // recorded in Mingla…") wraps up to three lines instead of being
          // cut with "…" after one.
          <Text
            style={[styles.meta, { color: theme.text2 }]}
            numberOfLines={ARI_CARD_META_MAX_LINES}
            testID="ari-card-meta"
          >
            {meta}
          </Text>
        ) : null}
      </View>
      {countLabel ? (
        <Text
          style={[styles.count, { color: theme.text2 }]}
          numberOfLines={1}
          testID="ari-card-count"
        >
          {countLabel}
        </Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    // The card's 8 px gap plus the block stack's 4 px top margin give the
    // contract's 12 px from header to first block.
    minWidth: 0,
  },
  well: {
    width: ariCardTokens.iconWell,
    height: ariCardTokens.iconWell,
    borderRadius: ariCardTokens.iconWellRadius,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: { flex: 1, minWidth: 0 },
  title: {
    fontSize: ariCardTokens.titleFont,
    lineHeight: ariCardTokens.titleLine,
    fontWeight: "600",
  },
  meta: {
    fontSize: ariCardTokens.metaFont,
    lineHeight: ariCardTokens.metaLine,
  },
  count: {
    flexShrink: 0,
    marginLeft: 8,
    textAlign: "right",
    fontSize: ariCardTokens.countFont,
    lineHeight: ariCardTokens.countLine,
    fontWeight: "500",
  },
});
