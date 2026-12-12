/**
 * #4599 — the design contract's §5.6 shared card header for read cards
 * (`kind === "result"`): a 28×28 icon well, the title and a one-line meta.
 * A result card shows no eyebrow and no decorative graphic; this also applies
 * to read cards already stored in older messages.
 *
 * Imported only by AriRenditionPreview (the lazy Ari chunk).
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { ariThread, color } from "../../../constants/designSystem";
import { Icon, type IconName } from "../../ui/Icon";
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

export const AriCardHeader: React.FC<{
  title: string;
  meta: string;
  icon: IconName;
  /** #4599 — "50 of 76": right-aligned, 13/18 500 text2. */
  countLabel?: string;
}> = ({ title, meta, icon, countLabel }) => (
  <View style={styles.header}>
    <View
      style={styles.well}
      testID="ari-card-header-icon"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Icon name={icon} size={16} color={color.text2} />
    </View>
    <View style={styles.copy}>
      <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {meta ? (
        <Text style={styles.meta} numberOfLines={1}>
          {meta}
        </Text>
      ) : null}
    </View>
    {countLabel ? (
      <Text style={styles.count} numberOfLines={1} testID="ari-card-count">
        {countLabel}
      </Text>
    ) : null}
  </View>
);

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
    width: ariThread.iconWell,
    height: ariThread.iconWell,
    borderRadius: ariThread.iconWellRadius,
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: { flex: 1, minWidth: 0 },
  title: {
    color: color.text1,
    fontSize: ariThread.cardTitleFont,
    lineHeight: ariThread.cardTitleLine,
    fontWeight: "600",
  },
  meta: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
  },
  // The card surface stays graphite in both themes, so card text keeps
  // the card's own colours.
  count: {
    color: color.text2,
    flexShrink: 0,
    marginLeft: 8,
    textAlign: "right",
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
});
