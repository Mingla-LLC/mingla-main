import type { OrderRecord } from "../store/orderStore";
import { isCompOrder, liveTicketCount } from "../utils/compOrders";
import { busiestNightSoldByTicketType } from "../utils/perNightCapacity";

/**
 * Pure aggregates over an event's loaded orders: lookups, revenue, sold and
 * issued counts, the published-edit sold-count context and the activity feed.
 * Moved verbatim from eventOrdersService.ts in the #4830 page-size pass so the
 * screens that only aggregate orders do not pull the server read into the
 * eager web __common chunk.
 */

export interface EventOrderActivity {
  kind: "purchase" | "refund" | "cancel";
  orderId: string;
  buyerName: string;
  summary: string;
  amountGbp?: number;
  currency?: string | null;
  at: string;
}

export interface EventOrderRevenue {
  soldCount: number;
  revenue: number;
  refunded: number;
  netRevenue: number;
  currency: string | null;
}

export const getEventOrderById = (
  orders: OrderRecord[],
  orderId: string,
): OrderRecord | null => orders.find((order) => order.id === orderId) ?? null;

export const getEventOrderRevenue = (
  orders: OrderRecord[],
  currency: string | null,
): EventOrderRevenue => {
  let soldCount = 0;
  let revenue = 0;
  let refunded = 0;
  for (const order of orders) {
    if (order.status !== "paid" && order.status !== "refunded_partial") continue;
    // issue #3827 — guest-list tickets are never sold and never revenue.
    if (isCompOrder(order)) continue;
    soldCount += liveTicketCount(order);
    revenue += order.totalAtPurchase ?? order.totalGbpAtPurchase;
    refunded += order.refundedAmount ?? order.refundedAmountGbp;
  }
  return {
    soldCount,
    revenue,
    refunded,
    netRevenue: revenue - refunded,
    currency,
  };
};

const liveCountsByTier = (
  orders: OrderRecord[],
  includeComps: boolean,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const order of orders) {
    if (order.status !== "paid" && order.status !== "refunded_partial") continue;
    if (!includeComps && isCompOrder(order)) continue;
    for (const line of order.lines) {
      const live = Math.max(0, line.quantity - line.refundedQuantity);
      if (live === 0) continue;
      counts[line.ticketTypeId] = (counts[line.ticketTypeId] ?? 0) + live;
    }
  }
  return counts;
};

/** Live tickets SOLD per ticket type. issue #3827: guest-list tickets excluded. */
export const getEventSoldCounts = (orders: OrderRecord[]): Record<string, number> =>
  liveCountsByTier(orders, false);

/**
 * issue #3827 — live tickets ISSUED per ticket type: sales plus guest-list
 * tickets. This is what a capacity guard must count, because a guest-list
 * ticket takes a place.
 */
export const getEventIssuedCounts = (orders: OrderRecord[]): Record<string, number> =>
  liveCountsByTier(orders, true);

/**
 * Build a server-backed {@link SoldCountContext} from the live event orders.
 *
 * Replaces the legacy client-store reader (`getSoldCountContextForEvent`,
 * ORCH-0704 stub that returned zeros for server-loaded events). The
 * published-event edit guards (`validateLiveEventFieldUpdate`) consume this to
 * decide whether a structural change (date move, tier delete, price/capacity
 * change) collides with sold tickets — so it MUST reflect real server truth,
 * not the empty client order store.
 *
 * - `soldCountByTier`: live ticket quantity per ticket-type (net of refunds),
 *   guest-list tickets INCLUDED (issue #3827): a host must not cut capacity
 *   below the places already issued.
 * - `soldCountForEvent`: count of live PAID orders (buyers), guest-list orders
 *   excluded — the "Refund N orders" copy in the reject dialog counts buyers.
 * - `capacityFloorByTier`: per-night floor over ALL orders, comps included.
 */
export const buildSoldCountContextFromOrders = (
  orders: OrderRecord[],
  // issue #3313 — pass the event on a recurring event: capacity is PER NIGHT
  // there, so the capacity floor is the busiest night, not the run's total.
  perNight?: { eventId: string } | null,
): {
  soldCountByTier: Record<string, number>;
  soldCountForEvent: number;
  capacityFloorByTier?: Record<string, number>;
} => ({
  soldCountByTier: getEventIssuedCounts(orders),
  // issue #3281 (bundle 2) — one owner for "buyers holding tickets": the
  // reject dialog's count and the When step's note read the same rule.
  soldCountForEvent: ticketHoldersForDateChange(orders).buyers,
  ...(perNight !== undefined && perNight !== null
    ? {
        capacityFloorByTier: busiestNightSoldByTicketType(
          orders,
          perNight.eventId,
        ),
      }
    : {}),
});

export const getEventOrderActivity = (
  orders: OrderRecord[],
  sinceTs?: number,
): EventOrderActivity[] => {
  const cutoff = sinceTs ?? Number.NEGATIVE_INFINITY;
  const activity: EventOrderActivity[] = [];
  for (const order of orders) {
    const buyerName = order.buyer.name.trim().length > 0 ? order.buyer.name : "Anonymous";
    const totalQty = order.lines.reduce((sum, line) => sum + line.quantity, 0);
    // issue #3827 — a guest-list guest did not buy anything.
    const purchaseSummary = isCompOrder(order)
      ? "was added to the guest list"
      : order.lines.length === 1
        ? `bought ${order.lines[0].quantity}x ${order.lines[0].ticketNameAtPurchase}`
        : `bought ${totalQty}x tickets`;
    if (new Date(order.paidAt).getTime() >= cutoff) {
      activity.push({
        kind: "purchase",
        orderId: order.id,
        buyerName,
        summary: purchaseSummary,
        amountGbp: order.totalAtPurchase ?? order.totalGbpAtPurchase,
        currency: order.currency,
        at: order.paidAt,
      });
    }
    for (const refund of order.refunds) {
      if (new Date(refund.refundedAt).getTime() < cutoff) continue;
      const refundedQty = refund.lines.reduce((sum, line) => sum + line.quantity, 0);
      activity.push({
        kind: "refund",
        orderId: order.id,
        buyerName,
        summary: `refunded ${refundedQty}x tickets`,
        amountGbp: refund.amount ?? refund.amountGbp,
        currency: refund.currency,
        at: refund.refundedAt,
      });
    }
    if (order.status === "cancelled" && order.cancelledAt !== null) {
      if (new Date(order.cancelledAt).getTime() >= cutoff) {
        activity.push({
          kind: "cancel",
          orderId: order.id,
          buyerName,
          summary: isCompOrder(order) ? "guest-list ticket was cancelled" : "cancelled their order",
          at: order.cancelledAt,
        });
      }
    }
  }
  return activity.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
};

export const getEventHasWebPurchases = (orders: OrderRecord[]): boolean =>
  orders.some(
    (order) =>
      order.paymentMethod === "card" ||
      order.paymentMethod === "apple_pay" ||
      order.paymentMethod === "google_pay",
  );

export const getEventGuestList = (orders: OrderRecord[]): OrderRecord[] => orders;

export const getEventGuestById = (
  orders: OrderRecord[],
  guestId: string,
): OrderRecord | null => getEventOrderById(orders, guestId);

/**
 * issue #3281 (bundle 2) — who holds tickets, as the server counts them when a
 * When save drops a date (`business_patch_event_when` step 9: orders that are
 * paid or part-refunded, guest-list orders included). `buyers` get the
 * "Refund all & change?" path; guest-list orders are refused by the server and
 * must be cancelled.
 */
export const ticketHoldersForDateChange = (
  orders: readonly OrderRecord[],
): { buyers: number; guestList: number } => {
  let buyers = 0;
  let guestList = 0;
  for (const o of orders) {
    if (o.status !== "paid" && o.status !== "refunded_partial") continue;
    if (isCompOrder(o)) guestList += 1;
    else buyers += 1;
  }
  return { buyers, guestList };
};
