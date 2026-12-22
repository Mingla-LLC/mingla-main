/**
 * issue #3281 (bundle 5) — what "Refund all & change" can and can't refund,
 * and whether a schedule save can finish after it.
 *
 * `refund-order` refunds card money only, and voids only the lines it is sent.
 * Over the orders that still hold tickets (paid / part refunded):
 *
 *   refundable    an order with a line above 0 cents left: refund-all sends it.
 *   residual      every holder whose tickets survive refund-all:
 *     guest_list    a comp (cancelled in Guests);
 *     door          a door sale (cash, card reader or marked as paid): money
 *                   taken by hand, refunded only through the door refund;
 *     free          nothing above 0 cents left (a free booking);
 *     free_tickets  a paid order's £0 ticket lines that are no "free with"
 *                   offer: the refund voids only the paid lines it sends, so
 *                   these tickets stay valid (the order is refundable too).
 *   Pay code and Tap to Pay are card orders and refund like online ones.
 *
 * The server (`business_patch_event_when`, 20290107003281) refuses only a
 * REMOVED date that something still holds (step 10.5b, ack or not); a
 * one-occurrence event that moves is retimed in place (P3, W3). So a residual
 * blocks the save only when it holds a date the save removes.
 *
 * What a residual holds is what `issue_3285_event_date_hold_reason` counts:
 * the days its live passes admit (`live_pass`, refund_pending included) AND
 * its order's anchor, `orders.event_date_id` (`live_order`: the order stays
 * pending / paid / partial_refund — a free_tickets order too, since the refund
 * leaves its £0 lines). A pass with no day rows admits any day and holds no
 * day row itself, so it holds only the anchor (a cash door sale of an ordinary
 * ticket: no day rows, no anchor, holds nothing). The anchor is optional on
 * the record: absent means it was not read, and an any-day pass then reads as
 * holding every date, as no ticket days at all do.
 *
 * Lean and pure: the live editor imports it eagerly to decide, before any
 * money moves, what the save needs (orderRefundService itself stays lazy),
 * and refundAllEventOrders refunds only `refundable`.
 */
import type { OrderRecord } from "../store/orderStore";
import { isCompOrder } from "../utils/compOrders";
import { orderRefundRail } from "../utils/orderRefundActions";

export type RefundAllResidualKind = "guest_list" | "door" | "free" | "free_tickets";

export interface RefundAllResidual {
  order: OrderRecord;
  kind: RefundAllResidualKind;
  /** Tickets that survive refund-all (free_tickets: the £0 ones only). */
  tickets: number;
  /**
   * The event_dates ids it holds: its passes' days plus its order's anchor;
   * null when unknown (no ticket days, or an any-day pass with the anchor not
   * read) — read as holding every date.
   */
  eventDateIds: readonly string[] | null;
}

export interface RefundAllPlan {
  refundable: OrderRecord[];
  residual: RefundAllResidual[];
}

/** The pass statuses the server counts as holding a date (issue #3285). */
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

type PassFilter = (ticketTypeId: string | null | undefined) => boolean;

const livePasses = (order: OrderRecord, keep: PassFilter) =>
  (order.ticketDays ?? []).filter((p) => LIVE_PASS.has(p.status) && keep(p.ticketTypeId));

/**
 * The dates the order holds after refund-all: the days its live passes admit
 * (only the passes `keep` accepts) plus its anchor. Null (every date) when no
 * pass is known, or when a pass admits any day and the anchor was not read.
 */
const datesHeld = (order: OrderRecord, keep: PassFilter): readonly string[] | null => {
  const passes = livePasses(order, keep);
  if (passes.length === 0) return null;
  const anchor = order.eventDateId;
  const ids = new Set<string>();
  for (const pass of passes) {
    if (pass.eventDateIds.length === 0) {
      // Any day: no day row of its own; the anchor is all it holds.
      if (anchor === undefined) return null;
      continue;
    }
    for (const id of pass.eventDateIds) ids.add(id);
  }
  if (typeof anchor === "string") ids.add(anchor);
  return [...ids];
};

const ticketsLeft = (lines: readonly Line[]): number =>
  lines.reduce((n, l) => n + Math.max(0, left(l)), 0);

const everyPass: PassFilter = () => true;

export const planRefundAll = (orders: readonly OrderRecord[]): RefundAllPlan => {
  const plan: RefundAllPlan = { refundable: [], residual: [] };
  for (const order of orders) {
    if (!holdsTicket(order)) continue;
    const residual = (kind: RefundAllResidualKind): void => {
      plan.residual.push({
        order,
        kind,
        tickets: ticketsLeft(order.lines),
        eventDateIds: datesHeld(order, everyPass),
      });
    };
    if (isCompOrder(order)) residual("guest_list");
    else if (orderRefundRail(order) === "door_sale") residual("door");
    else if (!order.lines.some(isRefundableLine)) residual("free");
    else {
      plan.refundable.push(order);
      const freeLines = order.lines.filter(isSurvivingFreeLine);
      if (freeLines.length === 0) continue;
      const freeTypes = new Set(freeLines.map((l) => l.ticketTypeId));
      // A pass with no ticket type could be one of them: counted (safe side).
      const isFreePass: PassFilter = (t) =>
        t === null || t === undefined || freeTypes.has(t);
      const passesKnown = (order.ticketDays ?? []).length > 0;
      // The £0 lines hold no live pass (an add-on, not a ticket): nothing survives.
      if (passesKnown && livePasses(order, isFreePass).length === 0) continue;
      plan.residual.push({
        order,
        kind: "free_tickets",
        tickets: ticketsLeft(freeLines),
        eventDateIds: datesHeld(order, isFreePass),
      });
    }
  }
  return plan;
};

/**
 * The dates a schedule save removes, as the server would: local days
 * (YYYY-MM-DD) and each event_dates row's local day. Null = nothing removed
 * (a time change, an added date, a one-occurrence event that moves).
 */
export interface DateRemoval {
  days: ReadonlySet<string>;
  /** Each event_dates id's local day; null when the rows are unknown. */
  dayOfDateId: ReadonlyMap<string, string> | null;
}

/** Whether a residual still holds a date the save removes (unknown = yes). */
export const holdsRemovedDate = (
  residual: RefundAllResidual,
  removal: DateRemoval | null,
): boolean => {
  if (removal === null || removal.days.size === 0) return false;
  if (residual.eventDateIds === null || removal.dayOfDateId === null) return true;
  const dayOf = removal.dayOfDateId;
  return residual.eventDateIds.some((id) => {
    const day = dayOf.get(id);
    return day === undefined || removal.days.has(day);
  });
};

/**
 * What a schedule save with ticket holders needs:
 *   blocked     a residual holds a removed date: no refund can finish the save
 *               (the guest list → Guests; otherwise → Orders);
 *   refund_all  buyers to refund, then save with the acknowledgement;
 *   no_refund   nobody to refund and nothing blocks: save with the
 *               acknowledgement (the server's sold count includes comps).
 */
export type ScheduleSaveVerdict =
  | {
      kind: "blocked";
      plan: RefundAllPlan;
      removal: DateRemoval | null;
      blocking: RefundAllResidual[];
      by: "guest_list" | "orders";
    }
  | { kind: "refund_all"; plan: RefundAllPlan; removal: DateRemoval | null }
  | { kind: "no_refund"; plan: RefundAllPlan; removal: DateRemoval | null };

export const scheduleSaveVerdict = (
  orders: readonly OrderRecord[],
  removal: DateRemoval | null,
): ScheduleSaveVerdict => {
  const plan = planRefundAll(orders);
  const blocking = plan.residual.filter((r) => holdsRemovedDate(r, removal));
  if (blocking.length > 0) {
    return {
      kind: "blocked",
      plan,
      removal,
      blocking,
      by: blocking.some((r) => r.kind === "guest_list") ? "guest_list" : "orders",
    };
  }
  return plan.refundable.length > 0
    ? { kind: "refund_all", plan, removal }
    : { kind: "no_refund", plan, removal };
};

/** Every order refund-all would refund now is one the host confirmed. */
export const refundsConfirmed = (
  plan: RefundAllPlan,
  confirmedOrderIds: ReadonlySet<string>,
): boolean => plan.refundable.every((o) => confirmedOrderIds.has(o.id));
