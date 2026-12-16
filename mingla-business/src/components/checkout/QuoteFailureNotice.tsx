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
import React, { useRef } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";

import { space } from "../../constants/designSystem";
import type { QuoteFailureKind } from "../../services/ticketQuoteService";
import { Button } from "../ui/Button";
import { useCart, type TicketQuoteStatus } from "./CartContext";
import { checkoutStyles, color } from "./checkoutTheme";
import type { SteadyQuote } from "./useSteadyQuote";

export const QUOTE_FAILED_COPY = "Couldn't check the price.";
export const QUOTE_RATE_LIMITED_COPY = "Too many code tries. Wait a few minutes.";
export const QUOTE_RETRY_LABEL = "Try again";
/** Only while a price check is actually running and nothing priced is held. */
export const QUOTE_UPDATING_LABEL = "Updating…";
/** A failed check: never a zero, never "Updating…". */
export const QUOTE_FAILED_TOTAL = "—";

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
 * The bottom-bar total for every buyer screen: today's text when the quote is
 * ready, "—" when it failed, the last good total while a refresh runs, and
 * "Updating…" only while the first check runs.
 */
export const quoteTotalText = (
  status: TicketQuoteStatus,
  held: SteadyQuote,
  readyText: string,
  formatHeld: (quote: TicketQuote) => string,
): string => {
  if (status === "ready") return readyText;
  if (status === "error") return QUOTE_FAILED_TOTAL;
  return held.quote !== null ? formatHeld(held.quote) : QUOTE_UPDATING_LABEL;
};

/** The screen-reader label for the bottom-bar total while it is not ready. */
export const quoteTotalA11yLabel = (
  status: TicketQuoteStatus,
  held: SteadyQuote,
): string | undefined =>
  status === "error"
    ? "Price check failed"
    : status !== "ready" && held.quote !== null
      ? "Total, updating"
      : undefined;

export interface QuoteFailureNoticeProps {
  style?: StyleProp<ViewStyle>;
}

export const QuoteFailureNotice: React.FC<QuoteFailureNoticeProps> = ({
  style,
}) => {
  const { quoteStatus, quoteFailure, quoteErrorCode, quoteRetrying, retryQuote } =
    useCart();
  // The copy stays put while the retry it started runs (the cart clears the
  // failure kind as soon as the status leaves "error").
  const lastKind = useRef<QuoteFailureKind | null>(null);
  const failed = quoteStatus === "error";
  if (failed) lastKind.current = quoteFailure;
  const kind = failed ? quoteFailure : lastKind.current;
  const extras =
    kind === "extras" || (failed && EXTRAS_TOKEN.test(quoteErrorCode ?? ""));
  const retrying = quoteRetrying && quoteStatus === "loading";
  if ((!failed && !retrying) || extras) return null;
  const copy = quoteFailureCopy(kind);
  if (copy === null) return null;
  return (
    <View style={[styles.wrap, style]} testID={QUOTE_FAILURE_NOTICE_TEST_ID}>
      <Text
        style={styles.copy}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        {copy}
      </Text>
      <Button
        label={QUOTE_RETRY_LABEL}
        onPress={retryQuote}
        variant="secondary"
        size="md"
        loading={retrying}
        disabled={retrying}
        accessibilityLabel={QUOTE_RETRY_LABEL}
        testID="issue-4934-quote-retry"
      />
    </View>
  );
};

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
