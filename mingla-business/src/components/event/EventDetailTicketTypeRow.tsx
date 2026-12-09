/**
 * Event-detail screen per-ticket-type row — extracted from app/event/[id]/index.tsx
 * (Cycle 17d Stage 2 §F.4).
 *
 * Memoized — mapped over the ticket array; sold counts are stable per render.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  radius as radiusTokens,
  color,
  space,
} from "../../constants/designSystem";
import type { TicketStub } from "../../store/draftEventStore";
import {
  paidFreeLine,
  type EventTicketSplit,
} from "../../services/eventTicketSplitService";
import {
  freeGivenLine,
  type OfferUsage,
} from "../../services/eventFreeTicketsService";
import { formatCurrency, currencyCodeOrNull } from "../../utils/currency";

interface EventDetailTicketTypeRowProps {
  ticket: TicketStub;
  /** Cycle 9c — derived in parent from useOrderStore (per-tier live count). */
  soldCount: number | null;
  capacityTestID?: string;
  /**
   * issue #3313 — true on a recurring event. `soldCount` is then the BUSIEST
   * night's sold passes and capacity is per night, so the row reads
   * "12 / 60 busiest night" and never claims SOLD OUT from one full night.
   */
  capacityPerNight?: boolean;
  /** issue #3281 — a listed ticket counts dates, not nights. */
  busiestLabel?: string;
  /** #4830 — the server's paid/free split for this ticket; null when absent. */
  split?: EventTicketSplit | null;
  /** #4830 — the latest offer's free tickets given, from the server. */
  offerUsage?: OfferUsage | null;
}

const EventDetailTicketTypeRowInner: React.FC<EventDetailTicketTypeRowProps> = ({
  ticket,
  soldCount,
  capacityTestID,
  capacityPerNight = false,
  busiestLabel = "busiest night",
  split = null,
  offerUsage = null,
}) => {
  const givenLine = freeGivenLine(offerUsage);
  const sold = soldCount;
  const cap = ticket.isUnlimited
    ? Number.POSITIVE_INFINITY
    : (ticket.capacity ?? 0);
  const isSoldOut =
    !capacityPerNight && sold !== null && !ticket.isUnlimited && cap > 0 && sold >= cap;
  // #962 G14 — hide the price ("—") when the ticket has no established currency
  // (pre-bank brand); never manufacture GBP. Mirrors G8 (ticketDisplay.ts).
  const ticketCode = currencyCodeOrNull(ticket.currency);
  const priceText = ticket.isFree
    ? "Free"
    : ticketCode !== null
      ? formatCurrency(ticket.priceGbp ?? 0, ticketCode)
      : "—";
  // #4830 — with free tickets outside capacity the row counts paid places.
  const outside = split !== null && split.freeOutsideCapacityQty > 0;
  const capText = sold === null
    ? "—"
    : outside && !ticket.isUnlimited && !capacityPerNight && split !== null
      ? `Paid ${split.paidQty} / ${cap}`
    : ticket.isUnlimited
      ? capacityPerNight ? `${sold} sold ${busiestLabel}` : `${sold} sold`
      : capacityPerNight ? `${sold} / ${cap} ${busiestLabel}` : `${sold} / ${cap}`;

  return (
    <View style={styles.host}>
      <View style={styles.col}>
        <Text style={styles.name} numberOfLines={1}>
          {ticket.name}
        </Text>
        <Text style={styles.price}>{priceText}</Text>
        {paidFreeLine(split) !== null ? (
          <Text style={styles.price} testID="issue-4830-paid-free">
            {paidFreeLine(split)}
          </Text>
        ) : null}
        {givenLine !== null ? (
          <Text style={styles.price} testID="issue-4830-free-given">
            {givenLine}
          </Text>
        ) : null}
      </View>
      <View style={styles.right}>
        {isSoldOut ? (
          <View style={styles.soldBadge}>
            <Text style={styles.soldText}>SOLD OUT</Text>
          </View>
        ) : (
          <Text style={styles.cap} testID={capacityTestID}>
            {capText}
          </Text>
        )}
      </View>
    </View>
  );
};

export const EventDetailTicketTypeRow = React.memo(
  EventDetailTicketTypeRowInner,
);

const styles = StyleSheet.create({
  host: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: space[4],
    backgroundColor: color.fill.inset,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    gap: space[2],
  },
  col: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  price: {
    fontSize: 12,
    color: color.text2,
  },
  right: {
    alignItems: "flex-end",
  },
  cap: {
    fontSize: 12,
    fontWeight: "600",
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },
  soldBadge: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: radiusTokens.sm,
    backgroundColor: color.errorTint,
    borderWidth: 1,
    borderColor: color.errorLine,
  },
  soldText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.0,
    color: color.danger,
  },
});
