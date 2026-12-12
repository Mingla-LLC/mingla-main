import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, type } from "../../constants/designSystem";
import type { WizardInviteChannel } from "../../features/invites/inviteSelectionModel";
import { useInviteTextAllowance } from "../../hooks/useInviteTextAllowance";
import { creatorSplitLines, overTextLimit, textsLeftLine } from "./ContactImportSheet";

/**
 * #4764 — "{n} texts left this month" under How to reach them. When more
 * people can get a text than are left, the step splits (like Text everyone):
 * it tells the host who gets a text and who gets Email and Push, and asks the
 * step to add Email and Push to the plan (onSplitNeeded). The server texts up
 * to the limit and keeps the rest as suppressed texts (invite_text_limit).
 */
export default function InviteTextAllowanceLine(props: {
  brandId: string;
  channels: readonly WizardInviteChannel[];
  smsReachable: number | null;
  onSplitNeeded?: () => void;
}) {
  const allowance = useInviteTextAllowance(props.brandId);
  const left = allowance.data?.remaining ?? null;
  const over = left !== null && overTextLimit(props.channels, props.smsReachable, left);
  const { onSplitNeeded } = props;
  React.useEffect(() => { if (over) onSplitNeeded?.(); }, [over, onSplitNeeded]);
  if (left === null) return null;
  const split = over ? creatorSplitLines(left, props.smsReachable ?? 0) : null;
  return (
    <View testID="invite-text-allowance">
      <Text style={styles.muted}>{textsLeftLine(left)}</Text>
      {split ? (
        <View testID="invite-text-split">
          <Text style={styles.dirty}>{split.text}</Text>
          <Text style={styles.muted}>{split.rest}</Text>
        </View>
      ) : null}
    </View>
  );
}

export { InviteTextAllowanceLine };

const styles = StyleSheet.create({
  muted: { ...type.small, color: color.text2 },
  dirty: { ...type.small, color: color.text1, fontWeight: "600" },
});
