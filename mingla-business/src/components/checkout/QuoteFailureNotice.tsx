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
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 * (Enforced by app/checkout/[eventId]/__tests__/issue_4934_*.test.tsx and
 * src/components/checkout/__tests__/issue_4934_*.test.tsx.)
 */
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { space } from "../../constants/designSystem";
import type { QuoteFailureKind } from "../../services/ticketQuoteService";
import { Button } from "../ui/Button";
import { useCart } from "./CartContext";
import { checkoutStyles, color } from "./checkoutTheme";

export const QUOTE_FAILED_COPY = "Couldn't check the price.";
export const QUOTE_RATE_LIMITED_COPY = "Too many code tries. Wait a few minutes.";
export const QUOTE_RETRY_LABEL = "Try again";

export const QUOTE_FAILURE_NOTICE_TEST_ID = "issue-4934-quote-failure";

const EXTRAS_TOKEN = /extras?_/;

/** The sentence for a failure kind (null: the extras copy owns it). */
export const quoteFailureCopy = (
  kind: QuoteFailureKind | null,
): string | null => {
  switch (kind) {
    case "extras":
      return null;
    case "rate_limited":
      return QUOTE_RATE_LIMITED_COPY;
    case "network":
    case "timeout":
    case "refused":
    case null:
      return QUOTE_FAILED_COPY;
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
};

/**
 * Screens load this on demand (`React.lazy`), so it never adds to the shared
 * boot chunk, and render it unconditionally: it shows nothing unless the last
 * price check failed or the buyer's Try again is still running.
 */
export default function QuoteFailureNotice(): React.ReactElement | null {
  const { quoteStatus, quoteFailure, quoteErrorCode, retryQuote } = useCart();
  // The failure being retried: its copy stays on screen, with a spinner on
  // Try again, until the retry settles (the cart is "loading" meanwhile).
  const [retrying, setRetrying] = useState<QuoteFailureKind | null>(null);
  useEffect(() => {
    if (quoteStatus !== "loading") setRetrying(null);
  }, [quoteStatus]);
  const failed = quoteStatus === "error";
  const kind = failed ? quoteFailure : retrying;
  if (!failed && retrying === null) return null;
  if (kind === "extras" || (failed && EXTRAS_TOKEN.test(quoteErrorCode ?? ""))) {
    return null;
  }
  const copy = quoteFailureCopy(kind);
  if (copy === null) return null;
  const busy = !failed;
  return (
    <View style={styles.wrap} testID={QUOTE_FAILURE_NOTICE_TEST_ID}>
      <Text
        style={styles.copy}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        {copy}
      </Text>
      <Button
        label={QUOTE_RETRY_LABEL}
        onPress={(): void => {
          setRetrying(quoteFailure ?? "network");
          retryQuote();
        }}
        variant="secondary"
        size="md"
        loading={busy}
        disabled={busy}
        accessibilityLabel={QUOTE_RETRY_LABEL}
        testID="issue-4934-quote-retry"
      />
    </View>
  );
}

const styles = checkoutStyles(() =>
  StyleSheet.create({
    wrap: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: space[3],
      marginBottom: space[3],
    },
    copy: {
      flex: 1,
      fontSize: 13,
      fontWeight: "500",
      color: color.danger,
    },
  }),
);
