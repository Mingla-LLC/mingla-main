/**
 * Issue #3645 (bundle C) — the sentences a buyer reads when a charge is under
 * the payment provider's minimum.
 *
 * This module is the ONE place on Host web that pulls in the copy half of
 * `@mingla/offering-rendering/ticketProviderMinimum`, and every caller loads
 * it on intent (`React.lazy` / `import()`): the three pay pages and the cart's
 * discount field (only while the quote is under the floor), and the door pay
 * page (only after a below-minimum refusal). One async root keeps that copy out
 * of the eager `__common` chunk (#3493); a second static importer would put it
 * back. Pages decide Pay with the tiny `ticketProviderMinimumDecode` module,
 * and this notice renders nothing for a payable (or absent) quote.
 */
import React from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  decodeProviderMinimum,
  doorCodeProviderMinimumCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

import { checkoutStyles, color } from "./checkoutTheme";
import { quoteProviderMinimumBlock } from "./quoteProviderMinimum";

export const TICKET_PROVIDER_MINIMUM_NOTICE_TEST_ID = "ticket-provider-minimum";

export interface TicketProviderMinimumNoticeProps {
  quote: TicketQuote | null;
  style?: StyleProp<TextStyle>;
}

/** The cart / pay-page sentence for this quote; nothing when it can be paid. */
export const TicketProviderMinimumNotice: React.FC<
  TicketProviderMinimumNoticeProps
> = ({ quote, style }) => {
  const block = quoteProviderMinimumBlock(quote);
  if (block === null) return null;
  return (
    <Text
      style={[styles.notice, style]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID={TICKET_PROVIDER_MINIMUM_NOTICE_TEST_ID}
    >
      {block.copy}
    </Text>
  );
};

/**
 * The door pay guest's sentence for a 422 `checkout_below_provider_minimum`:
 * the host made the code, so the guest can neither add tickets nor remove a
 * code; it says to ask the host for a new one, and that nothing was charged.
 * Reads the raw `minCents` / `currency` the door refusal carries
 * (doorPayCodeServiceImpl.ts); a missing or malformed floor gets the sentence
 * without the amount.
 */
export const doorPayGuestBelowMinimumCopy = (refusal: object): string => {
  const { minCents, currency } = refusal as {
    minCents?: unknown;
    currency?: unknown;
  };
  return doorCodeProviderMinimumCopy(
    decodeProviderMinimum({ minCents, currency }),
  );
};

const styles = checkoutStyles(() =>
  StyleSheet.create({
    notice: { color: color.errorText, fontSize: 13, fontWeight: "500" },
  }),
);
