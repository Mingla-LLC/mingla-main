/**
 * Issue #1791 (#1767 Phase 3) — the Orders queue list card.
 *
 * Reads top-down at a glance during service: DESTINATION first (that is what a
 * pass shouts), then what was ordered, then how long it has been waiting, then
 * the money. The status pill pairs a LABEL with a tone — colour is never the
 * only signal.
 *
 * The escalation notice is rendered as TEXT on the ticket, not as a colour
 * change: a ticket nobody has picked up for five minutes has to say so in
 * words, including that the guest has been told and can walk away with their
 * money (D-7a). Structural glass via GlassCard.
 */

import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChevronRight } from "lucide-react-native";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { formatCurrency } from "../../utils/currency";
import { GlassCard } from "../ui/GlassCard";
import {
  VENUE_ORDER_DAY_MINUTES,
  VENUE_ORDER_STATUS_PRESENTATION,
  escalationNotice,
  hasFailedRefund,
  hasOpenRefundRequest,
  isPastNew,
  venueOrderDestinationLabel,
  waitingLabel,
  waitingMinutes,
  type VenueOrder,
} from "./venueOrderViews";
import { agoWords } from "./features/requests/requestsModel";
import { STOCK_COPY } from "./stock/stockCopy";
import { REFUND_COPY } from "./till/refundCopy";

const TONE_COLOR: Record<string, string> = {
  neutral: color.text2,
  success: color.success,
  warm: color.accent,
  muted: color.text3,
  error: color.danger,
  faded: color.text3,
};

export interface VenueOrderCardProps {
  order: VenueOrder;
  /** Shown only when the queue is unfiltered — a brand can hold many venues. */
  venueName: string | null;
  onPress: (order: VenueOrder) => void;
  testID?: string;
}

export function VenueOrderCard({
  order,
  venueName,
  onPress,
  testID,
}: VenueOrderCardProps): React.ReactElement {
  const presentation = VENUE_ORDER_STATUS_PRESENTATION[order.fulfillmentStatus];
  const showsStatus = !isPastNew(order);
  const destination = venueOrderDestinationLabel(order);
  const notice = escalationNotice(order);
  const refundOpen = hasOpenRefundRequest(order);
  const minutes = waitingMinutes(order.placedAt);
  // #5022: an order still owed a refund can be days old: past a day it reads
  // as the venue's Requests do ("6 days ago").
  const placed = (minutes >= VENUE_ORDER_DAY_MINUTES ? agoWords(order.placedAt, Date.now()) : null) ?? waitingLabel(minutes);
  const summary = order.lines
    .map((l) => (l.quantity > 1 ? `${l.quantity}× ${l.itemName}` : l.itemName))
    .join(", ");

  return (
    <Pressable
      onPress={() => onPress(order)}
      accessibilityRole="button"
      accessibilityLabel={`Order for ${destination}, ${showsStatus ? `${presentation.label}, ` : ""}${placed}`}
      testID={testID ?? `venue-order-card-${order.id}`}
    >
      <GlassCard variant="elevated" style={styles.card}>
        <View style={styles.topRow}>
          <View style={styles.topText}>
            <Text style={styles.destination} numberOfLines={1}>
              {destination}
            </Text>
            {venueName !== null ? (
              <Text style={styles.venue} numberOfLines={1}>
                {venueName}
              </Text>
            ) : null}
          </View>
          {showsStatus ? (
            <View style={styles.pill}>
              <Text style={[styles.pillLabel, { color: TONE_COLOR[presentation.tone] }]}>
                {presentation.label}
              </Text>
            </View>
          ) : null}
        </View>

        {summary.length > 0 ? (
          <Text style={styles.summary} numberOfLines={2}>
            {summary}
          </Text>
        ) : null}

        <View style={styles.metaRow}>
          <Text style={styles.meta}>{placed}</Text>
          <Text style={styles.meta}>·</Text>
          <Text style={styles.meta}>
            {formatCurrency(order.totalCents, order.currency, true)}
          </Text>
          {order.tipCents > 0 ? (
            <>
              <Text style={styles.meta}>·</Text>
              {/* Tips are reported APART from sales, everywhere, always. */}
              <Text style={styles.meta}>
                {formatCurrency(order.tipCents, order.currency, true)} tip
              </Text>
            </>
          ) : null}
          <View style={styles.chevronWrap}>
            <ChevronRight size={16} color={color.text3} />
          </View>
        </View>

        {refundOpen ? (
          <Text style={styles.refundNote} testID={`venue-order-refund-flag-${order.id}`}>
            The guest has asked for a refund — approve it or tell them why not.
          </Text>
        ) : null}

        {order.refundChecking !== undefined ? (
          <Text style={styles.refundNote} testID={`venue-order-refund-checking-flag-${order.id}`}>
            {REFUND_COPY.checking(order.refundChecking)}
          </Text>
        ) : hasFailedRefund(order) ? (
          <Text style={styles.escalation} testID={`venue-order-refund-failed-flag-${order.id}`}>
            {REFUND_COPY.failed}
          </Text>
        ) : null}

        {order.soldOutAfterPayment === true ? (
          // #4490 O5 part C (T16): swap it or refund it (open the order).
          <Text style={styles.escalation} testID={`venue-order-sold-out-flag-${order.id}`}>
            {STOCK_COPY.afterPayment}
          </Text>
        ) : null}

        {notice !== null ? (
          <Text style={styles.escalation} testID={`venue-order-escalation-${order.id}`}>
            {notice}
          </Text>
        ) : null}
      </GlassCard>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: space[1],
    width: "100%",
    alignSelf: "stretch",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space[2],
  },
  topText: {
    flex: 1,
    gap: 2,
  },
  destination: {
    ...type.h1,
    color: color.text1,
  },
  venue: {
    ...type.caption,
    color: color.text3,
  },
  pill: {
    paddingHorizontal: space[2],
    paddingVertical: 2,
    borderRadius: radius.full,
    backgroundColor: color.fill.tile,
  },
  pillLabel: {
    ...type.caption,
    fontWeight: "700",
  },
  summary: {
    ...type.small,
    color: color.text2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  meta: {
    ...type.caption,
    color: color.text3,
  },
  chevronWrap: {
    marginLeft: "auto",
  },
  refundNote: {
    ...type.caption,
    color: color.warning,
  },
  escalation: {
    ...type.caption,
    color: color.danger,
  },
});

export default VenueOrderCard;
