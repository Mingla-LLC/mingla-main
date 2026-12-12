import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, type } from "../../constants/designSystem";
import type { WizardInviteChannel } from "../../features/invites/inviteSelectionModel";
import { useInviteTextAllowance } from "../../hooks/useInviteTextAllowance";
import { canTextMoreLine, overTextLimit, textsLeftLine } from "./ContactImportSheet";

/**
 * #4764 — "{n} texts left this month" under How to reach them, and "You can
 * text {left} more this month." when more people can get a text than are left.
 * It does not block: the plan has one channel set, and the server sends texts
 * up to the limit (the rest show as Not sent).
 */
export default function InviteTextAllowanceLine(props: {
  brandId: string;
  channels: readonly WizardInviteChannel[];
  smsReachable: number | null;
}) {
  const allowance = useInviteTextAllowance(props.brandId);
  if (!allowance.data) return null;
  const left = allowance.data.remaining;
  return (
    <View testID="invite-text-allowance">
      <Text style={styles.muted}>{textsLeftLine(left)}</Text>
      {overTextLimit(props.channels, props.smsReachable, left) ? (
        <Text style={styles.dirty} testID="invite-text-over-limit">{canTextMoreLine(left)}</Text>
      ) : null}
    </View>
  );
}

export { InviteTextAllowanceLine };

const styles = StyleSheet.create({
  muted: { ...type.small, color: color.text2 },
  dirty: { ...type.small, color: color.text1, fontWeight: "600" },
});
