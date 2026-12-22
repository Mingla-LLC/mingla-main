/**
 * #4969 (items 6 + 7, D3) — the experience page's bar once the shared verdict
 * (`offeringAcquisitionState`, END of the last date) says it has ended.
 *
 * Replaces the Reserve bar outright: a static "This has ended · <day>, <time>"
 * line (not a button), a primary "Find similar" button and, when the brand has
 * a page, a "More from <brand>" link. No Reserve, no price, no dead tap.
 */
import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/ui/Icon";
import { colors, radius, spacing } from "../../constants/designSystem";

const HOME_INDICATOR_FLOOR = 16;
const FLOAT_GAP = 8;

export interface ExperienceEndedBarProps {
  variant: "docked" | "floating";
  /** "Fri 18 Dec, 9:45 PM" in the event's time zone, or null when unknown. */
  endedAtLine: string | null;
  brandName: string | null;
  onFindSimilar: () => void;
  /** null when the brand has no public page. */
  onMoreFromBrand: (() => void) | null;
  safeAreaBottom: number;
  sheetBottomOvershoot: number;
  onDockLayout?: (event: LayoutChangeEvent) => void;
}

export function ExperienceEndedBar({
  variant,
  endedAtLine,
  brandName,
  onFindSimilar,
  onMoreFromBrand,
  safeAreaBottom,
  sheetBottomOvershoot,
  onDockLayout,
}: ExperienceEndedBarProps): React.ReactElement {
  const { t } = useTranslation(["cards"]);
  const safeBottom = Math.max(safeAreaBottom, HOME_INDICATOR_FLOOR);
  const endedTitle = t("cards:experienceEnded.title", { defaultValue: "This has ended" });
  const line = endedAtLine !== null ? `${endedTitle} · ${endedAtLine}` : endedTitle;
  const findSimilar = t("cards:experienceEnded.findSimilar", { defaultValue: "Find similar" });
  const moreFrom =
    brandName !== null && brandName.length > 0
      ? t("cards:experienceEnded.moreFrom", {
          brand: brandName,
          defaultValue: "More from {{brand}}",
        })
      : null;

  const body = (
    <View style={styles.card} testID="issue-4969-experience-ended-bar">
      <View style={styles.lineRow} accessible accessibilityRole="text">
        <Icon name="time-outline" size={16} color="#a8a8ad" />
        <Text style={styles.line} numberOfLines={1}>
          {line}
        </Text>
      </View>
      <Pressable
        onPress={onFindSimilar}
        style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={findSimilar}
        testID="issue-4969-experience-find-similar"
      >
        <Text style={styles.primaryText}>{findSimilar}</Text>
      </Pressable>
      {onMoreFromBrand !== null && moreFrom !== null ? (
        <Pressable
          onPress={onMoreFromBrand}
          style={({ pressed }) => [styles.link, pressed && styles.pressed]}
          accessibilityRole="link"
          testID="issue-4969-experience-more-from-brand"
        >
          <Text style={styles.linkText} numberOfLines={1}>
            {moreFrom}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );

  if (variant === "docked") {
    return (
      <View style={[styles.docked, { paddingBottom: safeBottom + 8 }]} onLayout={onDockLayout}>
        {body}
      </View>
    );
  }
  return (
    <View
      style={[styles.floating, { bottom: safeBottom + sheetBottomOvershoot + FLOAT_GAP }]}
      pointerEvents="box-none"
    >
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  docked: { width: "100%", paddingTop: 18, marginTop: 8 },
  floating: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 6,
    paddingHorizontal: 12,
    alignItems: "stretch",
  },
  card: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 560,
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.xl,
    backgroundColor: "rgba(27,27,30,0.96)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.13)",
  },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  line: { fontSize: 15, color: "#a8a8ad", flexShrink: 1 },
  primary: {
    height: 54,
    borderRadius: 16,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: { fontSize: 16, fontWeight: "700", color: "#0a0a0a" },
  link: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  linkText: { fontSize: 15, fontWeight: "600", color: "#f39a55" },
  pressed: { opacity: 0.72 },
});
