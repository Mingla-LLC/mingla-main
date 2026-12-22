/**
 * issue #3281 (bundle 5) — what "Refund all & change" can and can't refund.
 *
 * `refund-order` refunds card money only. Over the orders that still hold
 * tickets (paid / part refunded):
 *
 *   guest list (comp)        → `guestList`: no money; cancelled in Guests.
 *   cash / manual door sale  → `door`: money taken by hand; refunded only
 *     through the door refund (the server rejects any other refund path).
 *     Pay code and Tap to Pay are card orders and refund like online ones.
 *   nothing left above 0     → `free`: a free booking; refund-order answers
 *     `refund_lines_required`, so it is cancelled in Orders instead.
 *   otherwise                → `refundable`.
 *
 * Lean and pure: the live editor imports it eagerly to decide, before any
 * money moves, whether refund-all can finish (orderRefundService itself
 * stays lazy), and refundAllEventOrders refunds only `refundable`.
 */
import type { OrderRecord } from "../store/orderStore";
import { isCompOrder } from "../utils/compOrders";
import { orderRefundRail } from "../utils/orderRefundActions";

export interface RefundAllPlan {
  refundable: OrderRecord[];
  guestList: number;
  free: number;
  door: number;
}

const holdsTicket = (order: OrderRecord): boolean =>
  order.status === "paid" || order.status === "refunded_partial";

/** A line refund-order would refund: a paid line with tickets left and cents above 0. */
const hasRefundableLine = (order: OrderRecord): boolean =>
  order.lines.some((l) => {
    const left = l.quantity - l.refundedQuantity;
    return (
      left > 0 &&
      (l.freeWithOrderLineItemId ?? null) === null &&
      Math.round(left * l.unitPriceGbpAtPurchase * 100) > 0
    );
  });

export const planRefundAll = (orders: readonly OrderRecord[]): RefundAllPlan => {
  const plan: RefundAllPlan = { refundable: [], guestList: 0, free: 0, door: 0 };
  for (const order of orders) {
    if (!holdsTicket(order)) continue;
    if (isCompOrder(order)) plan.guestList += 1;
    else if (orderRefundRail(order) === "door_sale") plan.door += 1;
    else if (!hasRefundableLine(order)) plan.free += 1;
    else plan.refundable.push(order);
  }
  return plan;
};

/**
 * Why refund-all can't finish this save, or null when it can. A save that
 * drops a date is refused while any pass is live on it, so a guest list blocks
 * it (cancel those first); a time change only needs the buyers refunded, so
 * the guest list does not block it. Free bookings and cash / manual door sales
 * block both: refund-all can't refund them, and the server still counts them.
 */
export type RefundAllBlock = "guest_list" | "orders";

export const refundAllBlock = (
  plan: RefundAllPlan,
  dropsDate: boolean,
): RefundAllBlock | null => {
  if (dropsDate && plan.guestList > 0) return "guest_list";
  if (plan.free + plan.door > 0) return "orders";
  return null;
};
