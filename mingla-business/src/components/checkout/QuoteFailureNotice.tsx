/**
 * issue #4934 — a failed price check is never a dead end.
 *
 * Before this, every buyer checkout screen rendered a failed quote exactly
 * like a running one: "Updating…" with Continue greyed out, no message and no
 * way to retry. This notice is the one shared answer for all nine buyer web
 * screens (events, experiences and trips; tickets, details and payment): one
 * line saying what happened and a one-line Try again.
 *
 * It renders nothing while a check runs or after it succeeds, and nothing for a
 * refused extra (issue #3281 owns that copy and its link back to the tickets
 * step). Continue and Pay stay gated on a ready quote (DEC-186); this only
 * gives the buyer a way out.
 *
 * STATIC ON PURPOSE (tester FAIL, 7792431884): this is what an OFFLINE buyer
 * sees, so it must never depend on fetching a chunk. Loaded with React.lazy,
 * its chunk failed to load offline and the checkout crashed to "Something
 * broke". Screens import it statically and mount it only on a failure
 * (`useQuoteFailureNoticeWanted`). Keep it small and free of dynamic imports:
 * it sits in the shared boot chunk.
 *
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 * (Enforced by app/checkout/[eventId]/__tests__/issue_4934_*.test.tsx and
 * src/components/checkout/__tests__/issue_4934_*.test.tsx.)
 */
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { space } from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { useCart, type QuoteFailureKind } from "./CartContext";
import { checkoutStyles, color } from "./checkoutTheme";

export const QUOTE_FAILED_COPY = "Couldn't check the price.";
export const QUOTE_RATE_LIMITED_COPY = "Too many code tries. Wait a few minutes.";

/** The sentence for a failure kind (null: the extras copy owns it). */
export const quoteFailureCopy = (kind: QuoteFailureKind | null): string | null =>
  kind === "extras"
    ? null
    : kind === "rate_limited"
      ? QUOTE_RATE_LIMITED_COPY
      : QUOTE_FAILED_COPY;

/**
 * Shows nothing unless the last price check failed (not over an extra) or the
 * buyer's Try again is still running, when the copy stays with a spinner.
 */
export default function QuoteFailureNotice(): React.ReactElement | null {
  const { quoteStatus, quoteFailure, retryQuote } = useCart();
  const [retrying, setRetrying] = useState<QuoteFailureKind | null>(null);
  useEffect(() => {
    if (quoteStatus !== "loading") setRetrying(null);
  }, [quoteStatus]);
  const failed = quoteStatus === "error";
  const copy = quoteFailureCopy(failed ? quoteFailure : retrying);
  if ((!failed && retrying === null) || copy === null) return null;
  return (
    <View style={styles.wrap}>
      <Text style={styles.copy} accessibilityRole="alert" accessibilityLiveRegion="polite">
        {copy}
      </Text>
      <Button
        label="Try again"
        onPress={(): void => {
          setRetrying(quoteFailure ?? "network");
          retryQuote();
        }}
        variant="secondary"
        size="md"
        loading={!failed}
        disabled={!failed}
      />
    </View>
  );
}

const styles = checkoutStyles(() =>
  StyleSheet.create({
    wrap: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[3],
      marginBottom: space[3],
    },
    copy: { flex: 1, fontSize: 13, fontWeight: "500", color: color.danger },
  }),
);
