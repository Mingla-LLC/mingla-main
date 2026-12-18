import type { OrderRecord } from "../store/orderStore";

/**
 * #4928 Decision 5 — what Mingla actually took on an event's sales: the
 * application fee recorded on each paid or partly refunded order (4.5%), not
 * pricing_breakdown.absorbed (which also counts VAT the host never paid us).
 * Guest-list comps carry no fee. Minor units.
 */
export const minglaFeeTakenCents = (
  orders: ReadonlyArray<Pick<OrderRecord, "eventId" | "status" | "stripeApplicationFeeAmountCents">>,
  eventId: string,
): number =>
  orders.reduce((sum, order) => {
    if (order.eventId !== eventId) return sum;
    if (order.status !== "paid" && order.status !== "refunded_partial") return sum;
    const fee = order.stripeApplicationFeeAmountCents;
    return typeof fee === "number" && Number.isFinite(fee) && fee > 0 ? sum + fee : sum;
  }, 0);
