/**
 * #5022: where one refund stands, in the approved words, and what to do when it
 * didn't go through. A leaf, so Orders shows the Till's own without loading the Till.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, size, space, type } from "../../../constants/designSystem";
import { Button } from "../../ui/Button";
import { Words } from "../../ui/Words";
import { REFUND_COPY } from "./refundCopy";
import type { RefundTone, RefundView } from "./tillRefundModel";

export const REFUND_TONE: Record<RefundTone, string> = { plain: color.text1, ok: color.successText, bad: color.errorText };

/** Where one refund stands, and the ways to sort one that didn't go through. */
export function RefundStatus({ paymentId, view, busy, retrying, onGiveBack, onRetry }: {
  /** The payment, or in Orders the order. */
  paymentId: string;
  view: RefundView;
  busy: boolean;
  retrying: boolean;
  /** Left out where the money can only go back on the card (Orders). */
  onGiveBack?: () => void;
  onRetry: () => void;
}): React.ReactElement {
  return (
    <View style={styles.status} testID={`till-refund-status-${paymentId}`}>
      <View
        accessible
        accessibilityLiveRegion="polite"
        accessibilityLabel={view.body === null ? view.title : `${view.title}. ${view.body}`}
        style={styles.words}
        testID={`till-refund-words-${paymentId}`}
      >
        <Text style={[styles.title, { color: REFUND_TONE[view.tone] }]}>{view.title}</Text>
        {view.body !== null ? <Words style={styles.body}>{view.body}</Words> : null}
      </View>
      {view.canSort && (view.canRetry || onGiveBack !== undefined) ? (
        <View style={styles.actions}>
          {onGiveBack !== undefined ? (
            <Button label={REFUND_COPY.giveBack} variant="primary" size="md" wrapLabel disabled={busy} onPress={onGiveBack}
              style={styles.action} testID={`till-refund-give-back-${paymentId}`} />
          ) : null}
          {view.canRetry ? (
            <Button label={REFUND_COPY.tryAgain} variant={onGiveBack === undefined ? "primary" : "secondary"} size="md" wrapLabel disabled={busy} loading={retrying}
              onPress={onRetry} style={styles.action} testID={`till-refund-retry-${paymentId}`} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  status: { gap: space[2], marginTop: space[1] },
  words: { gap: 2 },
  title: { ...type.row },
  body: { ...type.small, color: color.text2 },
  // Side by side where both fit, under each other on a phone or with large text.
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  action: { flexGrow: 1, maxWidth: size.sidePanel },
});
