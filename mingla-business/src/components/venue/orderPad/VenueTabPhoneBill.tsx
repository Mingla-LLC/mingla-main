/**
 * Issue #5022 — what the guest's phone will be charged for a tab, line by line.
 *
 * Every figure is the server's (`phoneBill` on `biz_venue_tab_summaries`), so
 * nothing is added up here. A line shows only when it adds something. Null (an
 * older server, or a brand with nothing to charge in) and a bill of nothing
 * both show nothing: no bill goes to the phone then.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import { color, space, type } from "../../../constants/designSystem";
import { formatCurrency } from "../../../utils/currency";
import {
  PAID_EARLIER_BILL,
  tabPhoneBillIsEarlier,
  tabPhoneBillToShow,
  type OrderPadTab,
} from "./venueOrderPad";
import { Words } from "../../ui/Words";

export function VenueTabPhoneBill({
  tab,
  canCloseTabs = true,
}: {
  tab: OrderPadTab;
  /** Someone who can't close a tab is told who can. */
  canCloseTabs?: boolean;
}): React.ReactElement | null {
  const take = canCloseTabs
    ? "Take payment here, then close the tab."
    : "Ask a manager to take payment.";
  const next = tab.outstandingTotalCents > 0
    ? `The tab is now ${formatCurrency(tab.outstandingTotalCents, tab.currency, true)}. ${take}`
    : `Nothing is owed now, so ${
      canCloseTabs ? "close the tab" : "ask a manager to close the tab"}.`;
  if (tab.phoneBillState === "paid" || tab.phoneBillState === "failed") {
    return (
      <Words style={styles.earlier} testID={`venue-tab-phone-bill-over-${tab.sessionId}`}>
        {tab.phoneBillState === "paid"
          ? `${PAID_EARLIER_BILL} ${next}`
          : tab.outstandingTotalCents > 0 ? take : next}
      </Words>
    );
  }
  const bill = tabPhoneBillToShow(tab);
  if (bill === null) return null;
  const extras = [
    { label: "Service charge", cents: bill.serviceChargeCents },
    { label: "Fees and tax", cents: bill.feesAndTaxCents },
    { label: "Tip (all yours)", cents: bill.tipCents },
  ].filter((line) => line.cents > 0);
  const earlier = tabPhoneBillIsEarlier(tab);
  // The earlier bill's lines would read as the tab's own, so only its sum shows.
  const lines = earlier || extras.length === 0
    ? []
    : [{ label: "Food and drink", cents: bill.subtotalCents }, ...extras];

  return (
    <View style={styles.wrap} testID={`venue-tab-phone-bill-${tab.sessionId}`}>
      {lines.map((line) => (
        <WordRow key={line.label} style={styles.line}>
          <Text style={styles.label}>{line.label}</Text>
          <Text style={styles.amount}>
            {formatCurrency(line.cents, bill.currency, true)}
          </Text>
        </WordRow>
      ))}
      <Text style={styles.total}>
        {`On their phone: ${formatCurrency(bill.totalCents, bill.currency, true)}`}
      </Text>
      {earlier ? (
        <Words style={styles.earlier} testID={`venue-tab-phone-bill-earlier-${tab.sessionId}`}>
          {`Their link still shows the earlier sum. ${next}`}
        </Words>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 2,
  },
  // Wraps rather than cuts: with large text the amount drops under its label.
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    columnGap: space[2],
  },
  label: {
    ...type.small,
    color: color.text2,
  },
  amount: {
    ...type.small,
    color: color.text1,
    marginLeft: "auto",
  },
  earlier: {
    ...type.small,
    color: color.warning,
  },
  total: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
});
