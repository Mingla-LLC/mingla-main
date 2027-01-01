/**
 * #4892 — "Didn't get it": who one sent method (text, email or push) did not
 * reach, by name, with one plain reason. One design on all three tabs of the
 * campaign report (approved design page, 14 Dec 2026).
 *
 *   - The brand's own people (Book or ticket buyer): name + reason line.
 *   - Anyone else (followers): one row, "Someone from your wider audience",
 *     and never a reason (I-4273-SKIPPED-LINE-GIVES-NO-REASON).
 *   - A campaign sent before sealed targets existed: no list (counts only).
 *   - Nothing missed: no section at all.
 *
 * Never shows a phone number or an email address: the read returns neither.
 * Colours come from a HostTheme, so the card reads on the dark canvas and on
 * the light (paper) Host theme alike.
 */

import React, { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import {
  UNNAMED_GUEST_NAME,
  WIDER_AUDIENCE_NAME,
  WIDER_AUDIENCE_NOTE,
  notDeliveredReasonLine,
  notDeliveredTitle,
} from "../../features/marketing/notDeliveredReasonCopy";
import type { NotDeliveredRow } from "../../services/marketing/marketingReportService";
import { AvatarLetters } from "../ui/AvatarLetters";

/** Rows shown before "Show all". */
const FIRST_ROWS = 20;

export interface NotDeliveredListItem {
  key: string;
  name: string;
  initials: string;
  line: string;
}

function initialsOf(name: string): string {
  const parts = name.split(/\s+/).filter((part) => part.length > 0);
  const letters = parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "");
  return letters.join("") || "·";
}

/**
 * The rows a host sees, in order: named people first, then one line for the
 * wider audience. Pure, so the screen and the tests share it.
 */
export function notDeliveredItems(rows: readonly NotDeliveredRow[]): NotDeliveredListItem[] {
  const items: NotDeliveredListItem[] = [];
  let wider = 0;
  rows.forEach((row, index) => {
    if (row.kind === "wider") {
      wider += 1;
      return;
    }
    if (row.kind !== "known") return;
    const name = row.displayName ?? UNNAMED_GUEST_NAME;
    items.push({
      key: `known-${index}`,
      name,
      initials: row.displayName === null ? "·" : initialsOf(name),
      line: notDeliveredReasonLine(row.reasonCode),
    });
  });
  if (wider > 0) {
    items.push({
      key: "wider",
      name: wider === 1 ? WIDER_AUDIENCE_NAME : `${wider} people from your wider audience`,
      initials: "·",
      line: WIDER_AUDIENCE_NOTE,
    });
  }
  return items;
}

/** How many people the section is about (each wider person counts). */
export function notDeliveredCount(rows: readonly NotDeliveredRow[]): number {
  return rows.filter((row) => row.kind !== "unlinked").length;
}

export interface CampaignNotDeliveredListProps {
  rows: readonly NotDeliveredRow[] | undefined;
  hasResolved: boolean;
  isError: boolean;
  onRetry: () => void;
  theme: HostTheme;
}

export const CampaignNotDeliveredList: React.FC<CampaignNotDeliveredListProps> = ({
  rows,
  hasResolved,
  isError,
  onRetry,
  theme,
}) => {
  const styles = useMemo(() => themedStyles(theme), [theme]);
  const [showAll, setShowAll] = useState(false);

  if (isError) {
    return (
      <View style={styles.card} testID="campaign-not-delivered-error">
        <Text style={styles.reason}>Couldn't load who didn't get it.</Text>
        <Pressable
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel="Try loading who didn't get it again"
          style={({ pressed }) => [styles.retry, pressed ? styles.pressed : null]}
        >
          <Text style={styles.retryLabel}>Try again</Text>
        </Pressable>
      </View>
    );
  }
  if (!hasResolved || rows === undefined) {
    return (
      <View style={styles.loading} testID="campaign-not-delivered-loading">
        <ActivityIndicator size="small" color={theme.spinner} accessibilityLabel="Loading who didn't get it" />
      </View>
    );
  }

  const items = notDeliveredItems(rows);
  if (items.length === 0) return null;
  const count = notDeliveredCount(rows);
  const visible = showAll ? items : items.slice(0, FIRST_ROWS);
  const hidden = items.length - visible.length;

  return (
    <View style={styles.card} testID="campaign-not-delivered">
      <Text style={styles.title} accessibilityRole="header">
        {notDeliveredTitle(count)}
      </Text>
      {visible.map((item, index) => (
        <View
          key={item.key}
          style={[styles.row, index === 0 ? null : styles.rowDivider]}
          accessible
          accessibilityLabel={`${item.name}. ${item.line}`}
        >
          <View style={styles.avatar}>
            <AvatarLetters style={styles.avatarText}>{item.initials}</AvatarLetters>
          </View>
          <View style={styles.rowText}>
            <Text style={styles.name}>{item.name}</Text>
            <Text style={styles.reason}>{item.line}</Text>
          </View>
        </View>
      ))}
      {hidden > 0 ? (
        <Pressable
          onPress={() => setShowAll(true)}
          accessibilityRole="button"
          accessibilityLabel={`Show all ${items.length}`}
          style={({ pressed }) => [styles.retry, pressed ? styles.pressed : null]}
        >
          <Text style={styles.retryLabel}>{`Show all ${items.length}`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
};

/** Avatar fill: a step off the card in each theme. */
function avatarFill(theme: HostTheme): string {
  return theme.scheme === "light" ? color.paperUi.canvas : color.card2;
}

function themedStyles(theme: HostTheme) {
  return StyleSheet.create({
    card: {
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
      backgroundColor: theme.neutralFill,
      paddingHorizontal: space[4],
      paddingVertical: space[3],
      gap: space[1],
      marginTop: space[2],
    },
    loading: {
      paddingVertical: space[4],
      alignItems: "center",
    },
    title: {
      ...type.label,
      color: theme.text3,
      marginBottom: space[1],
    },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: space[3],
      paddingVertical: space[2],
    },
    rowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
    },
    avatar: {
      width: 36,
      height: 36,
      borderRadius: radius.full,
      backgroundColor: avatarFill(theme),
      alignItems: "center",
      justifyContent: "center",
    },
    avatarText: {
      ...type.small,
      fontWeight: "700",
      color: theme.text1,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      ...type.body,
      fontWeight: "600",
      color: theme.text1,
    },
    reason: {
      ...type.small,
      color: theme.text2,
    },
    retry: {
      alignSelf: "flex-start",
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: space[4],
      borderRadius: radius.full,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.secondaryBorder,
      backgroundColor: theme.secondaryFill,
      marginTop: space[1],
    },
    retryLabel: {
      ...type.small,
      fontWeight: "600",
      color: theme.secondaryText,
    },
    pressed: {
      opacity: 0.85,
    },
  });
}
