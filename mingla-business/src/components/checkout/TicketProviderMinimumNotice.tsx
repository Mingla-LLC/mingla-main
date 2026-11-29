/**
 * Issue #3645 (bundle C) — the sentence a buyer reads when the quote's charge
 * is under the payment provider's minimum. Renders nothing for a payable (or
 * absent) quote. The page that shows it also turns Pay off with the same
 * `quoteProviderMinimumBlock` reading, so the notice and the button agree.
 */
import React from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";

import { checkoutStyles, color } from "./checkoutTheme";
import { quoteProviderMinimumBlock } from "./quoteProviderMinimum";

export const TICKET_PROVIDER_MINIMUM_NOTICE_TEST_ID = "ticket-provider-minimum";

export interface TicketProviderMinimumNoticeProps {
  quote: TicketQuote | null;
  style?: StyleProp<TextStyle>;
}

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

const styles = checkoutStyles(() =>
  StyleSheet.create({
    notice: { color: color.errorText, fontSize: 13, fontWeight: "500" },
  }),
);
