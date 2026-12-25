/**
 * issue #3281 (bundle 5) — what "Refund all & change" can and can't refund,
 * and whether a schedule save may run it.
 *
 * `refund-order` refunds card money only, and voids only the lines it is sent.
 * Over the orders that still hold tickets (paid / part refunded):
 *
 *   refundable    an order with a line above 0 cents left: refund-all sends it.
 *   residual      every holder whose tickets survive refund-all:
 *     guest_list    a comp (cancelled in Guests);
 *     door          a door sale (cash, card reader or marked as paid): money
 *                   taken by hand, refunded only through the door refund;
 *     free          nothing above 0 cents left and no money taken (a free
 *                   booking);
 *     paid_extras   nothing above 0 cents left on its tickets, but the order
 *                   still holds money: extras paid on free tickets
 *                   (order_add_on_line_items). refund-order is sent ticket
 *                   lines only, so refund-all would return none of it;
 *     free_tickets  a paid order's £0 ticket lines that are no "free with"
 *                   offer: the refund voids only the paid lines it sends, so
 *                   these tickets stay valid (the order is refundable too).
 *   Pay code and Tap to Pay are card orders and refund like online ones.
 *
 * The rule: a save with the acknowledgement (`acknowledgeSoldImpact`) runs
 * ONLY when refund-all refunds every ticket holder in full — no residual of
 * any kind, for a time change and a date change alike. The server holds the
 * schedule-change email for everyone as `refund_all` on such a save
 * (`event_edit_notice_flush`), so a holder who kept a ticket would never hear
 * of the change; that is the server's to fix (bundle 7).
 *
 * Lean and pure: the live editor imports it eagerly to decide, before any
 * money moves, what the save needs (orderRefundService itself stays lazy),
 * and refundAllEventOrders refunds only `refundable`.
 */
import type { OrderRecord } from "../store/orderStore";
import { isCompOrder } from "../utils/compOrders";
import { orderRefundRail } from "../utils/orderRefundRail";

/** One order of a refund-all, as biz_refund_order takes it. */
export interface RefundAllRequest {
  order_id: string;
  lines: Array<{ order_line_item_id: string; quantity: number; amount_cents: number }>;
}

export type RefundAllResidualKind = "guest_list" | "door" | "free" | "paid_extras" | "free_tickets";

export interface RefundAllResidual {
  order: OrderRecord;
  kind: RefundAllResidualKind;
  /** Tickets that survive refund-all (free_tickets: the £0 ones only). */
  tickets: number;
}

export interface RefundAllPlan {
  refundable: OrderRecord[];
  residual: RefundAllResidual[];
}

/** The pass statuses the server counts as live (issue #3285). */
const LIVE_PASS = new Set(["valid", "used", "transferred", "refund_pending"]);

const holdsTicket = (order: OrderRecord): boolean =>
  order.status === "paid" || order.status === "refunded_partial";

type Line = OrderRecord["lines"][number];

const left = (l: Line): number => l.quantity - l.refundedQuantity;
const leftCents = (l: Line): number => Math.round(left(l) * l.unitPriceGbpAtPurchase * 100);
const isOfferLine = (l: Line): boolean => (l.freeWithOrderLineItemId ?? null) !== null;

/** A line refund-order would refund: tickets left, no offer link, cents above 0. */
const isRefundableLine = (l: Line): boolean =>
  left(l) > 0 && !isOfferLine(l) && leftCents(l) > 0;

/** A £0 ticket line the refund never sends, so never voids. */
const isSurvivingFreeLine = (l: Line): boolean =>
  left(l) > 0 && !isOfferLine(l) && leftCents(l) <= 0;

/**
 * Money the order still holds: what it took less what was refunded. Ticket
 * lines are all 0 cents where this is read (a free-ticket order), so any of
 * it is extras the Host's refund can't send.
 */
const moneyLeftCents = (order: OrderRecord): number => {
  const took = order.totalCents ?? Math.round(order.totalGbpAtPurchase * 100);
  const back = order.refundedAmountCents ?? Math.round(order.refundedAmountGbp * 100);
  return took - back;
};

const ticketsLeft = (lines: readonly Line[]): number =>
  lines.reduce((n, l) => n + Math.max(0, left(l)), 0);

/**
 * Whether the order's £0 lines hold a live pass. Unknown passes count as yes;
 * a pass with no ticket type could be one of them (safe side). None → the £0
 * lines are an add-on, not a ticket, and nothing survives.
 */
const freeLinesHoldPass = (order: OrderRecord, freeLines: readonly Line[]): boolean => {
  const passes = order.ticketDays ?? [];
  if (passes.length === 0) return true;
  const freeTypes = new Set(freeLines.map((l) => l.ticketTypeId));
  return passes.some(
    (p) =>
      LIVE_PASS.has(p.status) &&
      (p.ticketTypeId === null || p.ticketTypeId === undefined || freeTypes.has(p.ticketTypeId)),
  );
};

export const planRefundAll = (orders: readonly OrderRecord[]): RefundAllPlan => {
  const plan: RefundAllPlan = { refundable: [], residual: [] };
  for (const order of orders) {
    if (!holdsTicket(order)) continue;
    const residual = (kind: RefundAllResidualKind): void => {
      plan.residual.push({ order, kind, tickets: ticketsLeft(order.lines) });
    };
    if (isCompOrder(order)) residual("guest_list");
    else if (orderRefundRail(order) === "door_sale") residual("door");
    else if (!order.lines.some(isRefundableLine)) {
      residual(moneyLeftCents(order) > 0 ? "paid_extras" : "free");
    }
    else {
      plan.refundable.push(order);
      const freeLines = order.lines.filter(isSurvivingFreeLine);
      if (freeLines.length === 0 || !freeLinesHoldPass(order, freeLines)) continue;
      plan.residual.push({ order, kind: "free_tickets", tickets: ticketsLeft(freeLines) });
    }
  }
  return plan;
};

/**
 * What a schedule save with ticket holders needs:
 *   blocked     a holder refund-all can't refund in full (any residual): no
 *               money moves (the guest list → Guests; otherwise → Orders);
 *   refund_all  buyers to refund and nobody else: refund them all, then save
 *               with the acknowledgement;
 *   none        no ticket holder known: nothing to refund.
 */
export type ScheduleSaveVerdict =
  | { kind: "blocked"; plan: RefundAllPlan; by: "guest_list" | "orders" }
  | { kind: "refund_all"; plan: RefundAllPlan }
  | { kind: "none"; plan: RefundAllPlan };

export const scheduleSaveVerdict = (orders: readonly OrderRecord[]): ScheduleSaveVerdict => {
  const plan = planRefundAll(orders);
  if (plan.residual.length > 0) {
    return {
      kind: "blocked",
      plan,
      by: plan.residual.some((r) => r.kind === "guest_list") ? "guest_list" : "orders",
    };
  }
  return plan.refundable.length > 0 ? { kind: "refund_all", plan } : { kind: "none", plan };
};

/** Every order refund-all would refund now is one the host confirmed. */
export const refundsConfirmed = (
  plan: RefundAllPlan,
  confirmedOrderIds: ReadonlySet<string>,
): boolean => plan.refundable.every((o) => confirmedOrderIds.has(o.id));
