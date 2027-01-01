/**
 * #4928 S3 — one person who has not finished checkout (design §3 "One person", spec §4.5, SC-E3).
 *
 * Name, "Left {when}, at {step}", the cart, "Contact: Hidden · Mingla sends", "Reachable by", the
 * timeline and Stop reminders. Contact details never reach the host (D6-B): this sheet only ever
 * receives the person row the host functions answer, which carries no email or phone.
 *
 * Message (S4) opens the Blast composer for this one person (their best method only); it shows only
 * when the page passes onMessage (the Blast rank) and the person can be reached at all.
 * Stop reminders shows only to the rank that may stop them (event manager and up) and only while
 * reminders are on for this person.
 */
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";
import type { UnfinishedPerson } from "../../services/unfinishedHostService";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import {
  CONTACT_HIDDEN,
  cartSummary,
  leftLine,
  moneyMinor,
  personInitials,
  personName,
  reachableLine,
  timelineLabel,
  timelineTime,
} from "./unfinishedCopy";
import { unfinishedPalette, type UnfinishedPalette } from "./unfinishedTheme";
import { AvatarLetters } from "../ui/AvatarLetters";

export interface UnfinishedPersonSheetProps {
  person: UnfinishedPerson | null;
  onClose: () => void;
  canStop: boolean;
  stopping: boolean;
  onStop: (person: UnfinishedPerson) => void;
  nowMs: number;
  /** S4: opens the composer for this person; absent for a rank that cannot Blast. */
  onMessage?: (person: UnfinishedPerson) => void;
}

export const UnfinishedPersonSheet: React.FC<UnfinishedPersonSheetProps> = ({
  person,
  onClose,
  canStop,
  stopping,
  onStop,
  nowMs,
  onMessage,
}) => {
  const theme = useHostShellTheme();
  const palette = useMemo(() => unfinishedPalette(theme), [theme]);
  const styles = useMemo(() => makeStyles(theme, palette), [theme, palette]);
  const stopShown = person !== null && canStop && person.status !== "stopped";

  return (
    <Sheet
      visible={person !== null}
      onClose={onClose}
      snapPoint={0.75}
      panelBackground={theme.field}
      testID="unfinished-person-sheet"
    >
      {person === null ? null : (
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <View style={styles.who}>
            <View style={styles.avatar}>
              <AvatarLetters style={styles.avatarText}>{personInitials(person)}</AvatarLetters>
            </View>
            <View style={styles.whoCopy}>
              <Text style={styles.name} numberOfLines={1} testID="unfinished-sheet-name">
                {personName(person)}
              </Text>
              <Text style={styles.left} numberOfLines={1}>
                {leftLine(person, nowMs)}
              </Text>
            </View>
          </View>

          <View style={styles.facts}>
            <View style={[styles.fact, styles.factDivider]}>
              <Text style={styles.factKey}>Cart</Text>
              <Text style={styles.factValue} testID="unfinished-sheet-cart">
                {`${cartSummary(person.cartLines)} · ${moneyMinor(person.totalMinor, person.currency)}`}
              </Text>
            </View>
            <View style={[styles.fact, styles.factDivider]}>
              <Text style={styles.factKey}>Contact</Text>
              <Text style={styles.factValue} testID="unfinished-sheet-contact">
                {CONTACT_HIDDEN}
              </Text>
            </View>
            <View style={styles.fact}>
              <Text style={styles.factKey}>Reachable by</Text>
              <Text style={styles.factValue} testID="unfinished-sheet-reachable">
                {reachableLine(person.reachableBy)}
              </Text>
            </View>
          </View>

          <View style={styles.timeline} accessibilityLabel="Timeline">
            {person.timeline.map((item, index) => (
              <View key={`${item.kind}-${item.at}-${index}`} style={styles.timelineRow}>
                <Text style={styles.timelineAt} numberOfLines={1}>
                  {timelineTime(item.at, nowMs)}
                </Text>
                <Text style={styles.timelineLabel}>{timelineLabel(item)}</Text>
              </View>
            ))}
          </View>

          {person !== null && onMessage !== undefined && person.reachableBy.length > 0 ? (
            <Pressable
              onPress={() => onMessage(person)}
              accessibilityRole="button"
              accessibilityLabel={`Message ${personName(person)}`}
              style={({ pressed }) => [styles.message, pressed && styles.pressed]}
              testID="unfinished-sheet-message"
            >
              <Text style={styles.messageText} numberOfLines={1}>
                Message
              </Text>
            </Pressable>
          ) : null}
          {stopShown ? (
            <Pressable
              onPress={() => onStop(person)}
              disabled={stopping}
              accessibilityRole="button"
              accessibilityLabel={`Stop reminders for ${personName(person)}`}
              accessibilityState={stopping ? { disabled: true, busy: true } : undefined}
              style={({ pressed }) => [styles.stop, pressed && styles.pressed, stopping && styles.stopBusy]}
              testID="unfinished-sheet-stop"
            >
              {stopping ? <Spinner size={24} color={theme.text1} /> : null}
              <Text style={styles.stopText} numberOfLines={1}>
                Stop reminders
              </Text>
            </Pressable>
          ) : null}
          {person.status === "stopped" ? (
            <Text style={styles.note} testID="unfinished-sheet-stopped">
              Reminders are stopped for this person.
            </Text>
          ) : null}
        </ScrollView>
      )}
    </Sheet>
  );
};

const makeStyles = (theme: HostTheme, palette: UnfinishedPalette) =>
  StyleSheet.create({
    body: { paddingHorizontal: space[5], paddingTop: space[3], paddingBottom: space[8], gap: space[4] },
    who: { flexDirection: "row", alignItems: "center", gap: space[3] },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: radius.full,
      backgroundColor: palette.raised,
      alignItems: "center",
      justifyContent: "center",
    },
    avatarText: { ...type.row, color: theme.text2 },
    whoCopy: { flex: 1, minWidth: 0, gap: 2 },
    name: { ...type.h1, color: theme.text1 },
    left: { ...type.caption, color: theme.text3 },
    facts: { backgroundColor: palette.raised, borderRadius: radius.md, paddingHorizontal: space[4] },
    fact: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: space[3],
      paddingVertical: space[3],
    },
    factDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.line },
    factKey: { ...type.small, color: theme.text3 },
    factValue: { ...type.small, color: theme.text1, flexShrink: 1, textAlign: "right" },
    timeline: { gap: space[1] },
    timelineRow: { flexDirection: "row", gap: space[3] },
    timelineAt: { ...type.small, fontWeight: "600", color: theme.text1, minWidth: 64 },
    timelineLabel: { ...type.small, color: theme.text2, flexShrink: 1 },
    message: {
      height: 52,
      borderRadius: radius.full,
      backgroundColor: theme.primaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
    },
    messageText: { ...type.body, fontWeight: "600", color: theme.primaryText },
    stop: {
      height: 48,
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.secondaryBorder,
      backgroundColor: theme.secondaryFill,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: space[2],
      paddingHorizontal: space[5],
      marginTop: space[2],
    },
    stopBusy: { opacity: 0.7 },
    pressed: { opacity: 0.7 },
    stopText: { ...type.body, fontWeight: "600", color: theme.secondaryText },
    note: { ...type.caption, color: theme.text3, textAlign: "center" },
  });
