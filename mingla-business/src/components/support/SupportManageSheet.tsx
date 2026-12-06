/**
 * #4734 design 06/07: the staff Manage sheet (status, priority, Claim, Hand to a
 * teammate). Its own file so the chat thread file carries no scroll view of any
 * kind (issue_4734_one_kit invariant); loads with the support thread, never in
 * the boot chunk. Ordering of "hand off after Manage is gone" stays in
 * SupportThreadCore; this component only calls the callbacks it is given.
 */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { color, space } from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";

const STATUS_CHOICES = [
  ["open", "Open"],
  ["pending", "Pending"],
  ["resolved", "Resolved"],
  ["closed", "Closed"],
] as const;
const PRIORITY_CHOICES = [
  ["low", "Low"],
  ["normal", "Normal"],
  ["high", "High"],
  ["urgent", "Urgent"],
] as const;

interface SupportManageSheetProps {
  visible: boolean;
  onClose: () => void;
  onDismissed: () => void;
  /** The holder line, e.g. "You have this". */
  holderWords: string;
  status: string;
  priority: string;
  manageBusy: boolean;
  onChangeStatus: (value: string) => void | Promise<void>;
  onChangePriority: (value: string) => void | Promise<void>;
  showClaim: boolean;
  claiming: boolean;
  onClaim: () => void | Promise<void>;
  canHand: boolean;
  onHand: () => void;
  handLabel: string;
}

export function SupportManageSheet({
  visible,
  onClose,
  onDismissed,
  holderWords,
  status,
  priority,
  manageBusy,
  onChangeStatus,
  onChangePriority,
  showClaim,
  claiming,
  onClaim,
  canHand,
  onHand,
  handLabel,
}: SupportManageSheetProps): React.ReactElement {
  return (
    <Sheet visible={visible} onClose={onClose} onDismissed={onDismissed} snapPoint={0.75} testID="support-manage-sheet">
      <ScrollView style={styles.manageScroll} contentContainerStyle={styles.manage} showsVerticalScrollIndicator={false} testID="support-manage-scroll">
        <Text style={styles.manageTitle} accessibilityRole="header">Manage</Text>
        <Text style={styles.manageLabel}>{holderWords}</Text>
        <Text style={styles.manageLabel}>Status</Text>
        <View style={styles.manageRow}>
          {STATUS_CHOICES.map(([value, label]) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected: status === value, disabled: manageBusy }} accessibilityLabel={`Status ${label}`}
              disabled={manageBusy} onPress={() => void onChangeStatus(value)} style={[styles.manageChip, status === value && styles.manageChipOn]} testID={`support-status-${value}`}>
              <Text style={styles.manageChipText}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.manageLabel}>Priority</Text>
        <View style={styles.manageRow}>
          {PRIORITY_CHOICES.map(([value, label]) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected: priority === value, disabled: manageBusy }} accessibilityLabel={`Priority ${label}`}
              disabled={manageBusy} onPress={() => void onChangePriority(value)} style={[styles.manageChip, priority === value && styles.manageChipOn]} testID={`support-priority-${value}`}>
              <Text style={styles.manageChipText}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {showClaim ? <Button label="Claim" variant="secondary" loading={claiming} onPress={() => void onClaim()} /> : null}
        {canHand ? (
          <Button label={handLabel} variant="secondary" onPress={onHand} testID="support-manage-hand" />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  manageScroll: { flex: 1 },
  manage: { gap: space[3], padding: space[5], paddingBottom: space[7] },
  manageTitle: { color: color.text1, fontSize: 17, fontWeight: "700" },
  manageLabel: { color: color.text2, fontSize: 13, fontWeight: "600" },
  manageRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  manageChip: { minHeight: 36, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: color.line, justifyContent: "center" },
  manageChipOn: { backgroundColor: color.card3, borderColor: color.lineStrong },
  manageChipText: { color: color.text1, fontSize: 13, fontWeight: "600" },
});
