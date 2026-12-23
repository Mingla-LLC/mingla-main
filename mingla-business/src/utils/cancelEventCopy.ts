/**
 * cancelEventCopy — issue #3645.
 *
 * The cancel-event dialog and toast used to show internal wording to hosts:
 * "refunded automatically when those wire up (B-cycle)".
 *
 * WHEN NOTHING HAS BEEN SOLD there is nothing to refund, and that can be said
 * plainly. "Nothing sold" must be KNOWN, not assumed: the orders read has to
 * have completed (not loading, not an error, not stale) and both the online
 * and the door counts have to be zero. Door sales are recorded on the device
 * that took them, so on an event with door sales switched on this device
 * cannot know what another device sold: that is "may have sold" too.
 *
 * WHEN TICKETS HAVE BEEN SOLD: cancel opens a held refund run for Mingla review.
 * Hosts hear when the batch is released. See the WITH-SALES section below.
 *
 * WHETHER GUESTS ARE TOLD (#4931) is the server's answer for this brand, never
 * an assumption: see GUESTS_TOLD_ABOUT_CANCEL.
 */

/**
 * #4931 — the host is told that guests hear about a cancellation only when the
 * server says cancellation messages are on for this event's brand
 * (`business_event_buyer_notice_status` → `cancelLive`). Off, loading, failed
 * or not on the server yet all read as "not known": the copy then says nothing.
 */
export const GUESTS_TOLD_ABOUT_CANCEL =
  "We'll tell your guests by email, text or in the app.";

const FINAL_WORDS = [
  " You can't undo this.",
  " This cannot be undone from here.",
] as const;

/** The same description, plus the promise above when it is known to be true. */
export const withGuestsTold = (
  description: string,
  guestsTold: boolean | undefined,
): string => {
  if (guestsTold !== true) return description;
  const last = FINAL_WORDS.find((words) => description.endsWith(words));
  return last === undefined
    ? `${description} ${GUESTS_TOLD_ABOUT_CANCEL}`
    : `${description.slice(0, -last.length)} ${GUESTS_TOLD_ABOUT_CANCEL}${last}`;
};

export const CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION =
  "No one has bought a ticket, so there is nothing to refund. You can't undo this.";

export const CANCEL_EVENT_NOTHING_SOLD_TOAST = "Event cancelled.";

interface SoldLine {
  quantity: number;
  refundedQuantity: number;
}
interface SoldOrder {
  status: string;
  lines: readonly SoldLine[];
}

/** Tickets currently held by buyers across paid (or partly refunded) orders. */
export const countSoldTickets = (orders: readonly SoldOrder[]): number =>
  orders.reduce((sum, order) => {
    if (order.status !== "paid" && order.status !== "refunded_partial") return sum;
    return (
      sum +
      order.lines.reduce(
        (lineSum, line) =>
          lineSum + Math.max(0, line.quantity - line.refundedQuantity),
        0,
      )
    );
  }, 0);

export interface NothingSoldInput {
  /** The orders read's status. Only "ready" counts as known. */
  ordersStatus: string | null | undefined;
  onlineSoldCount: number;
  doorSoldCount: number;
  /**
   * True when the event takes payments at the door. Door sales live on the
   * device that took them, so a zero here does not prove a zero elsewhere.
   */
  doorSalesEnabled: boolean;
}

/** True only when it is KNOWN that no ticket is held by any buyer. */
export const nothingSoldIsKnown = (input: NothingSoldInput): boolean =>
  input.ordersStatus === "ready" &&
  input.onlineSoldCount === 0 &&
  input.doorSoldCount === 0 &&
  !input.doorSalesEnabled;

/** The dialog body: the plain sentence when nothing sold, else the caller's. */
export const cancelEventDialogDescription = (
  nothingSold: boolean,
  existingDescription: string,
): string =>
  nothingSold ? CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION : existingDescription;

/** The toast after a cancel: the plain one when nothing sold, else the caller's. */
export const cancelEventDoneToast = (
  nothingSold: boolean,
  existingToast: string,
): string => (nothingSold ? CANCEL_EVENT_NOTHING_SOLD_TOAST : existingToast);

// ---------------------------------------------------------------------------
// #3645 — WHEN SOMETHING HAS BEEN SOLD. Confirmed in code, and approved wording:
// cancelling stops sales at once (the cancel prepare step closes the ticket
// types and bookings), lists every paid order for a full refund, and opens a
// refund run that WAITS for a Mingla admin to release it. Nothing is refunded
// at cancel time.
//
// Hosts are told when Mingla releases the held batch
// (`business.cancel_refunds_released`). Buyers learn money moved via the
// existing `buyer_refund_issued` webhook path. #4931 replaced #3645 item 6 (no
// cancel-time buyer message): the database now tells guests of a cancelled
// event, for the brands it is switched on for. Say so only through
// `withGuestsTold`.
// ---------------------------------------------------------------------------

/** What the count needs to know about an order. */
export interface RefundableOrder {
  status: string;
  /** Order total in minor units, when the row carries it. */
  totalCents?: number | null;
  /** Order total in major units (older rows carry only this). */
  totalAtPurchase?: number | null;
  /** Already refunded, minor units. */
  refundedAmountCents?: number | null;
  /** Already refunded, major units. */
  refundedAmount?: number | null;
}

/** Money still refundable on one order, in minor units; 0 for a free order. */
const refundableCents = (order: RefundableOrder): number => {
  const total = typeof order.totalCents === "number"
    ? order.totalCents
    : Math.round((order.totalAtPurchase ?? 0) * 100);
  const refunded = typeof order.refundedAmountCents === "number"
    ? order.refundedAmountCents
    : Math.round((order.refundedAmount ?? 0) * 100);
  const left = total - refunded;
  return Number.isFinite(left) && left > 0 ? left : 0;
};

/**
 * The orders the cancel queues for refund: paid (or partly refunded) AND with
 * money left to refund. This is the server's own rule (the cancel prepare step
 * lists orders whose total minus refunded amount is above zero). A FREE order
 * is stored as paid with a total of 0; it is not queued and is not counted.
 */
export const countPaidOrders = (orders: readonly RefundableOrder[]): number =>
  orders.filter(
    (order) =>
      (order.status === "paid" || order.status === "refunded_partial") &&
      refundableCents(order) > 0,
  ).length;

/**
 * The paid-order count when it is KNOWN, else null. Known means the orders
 * read completed; a count of zero is reported as null too, because "0 paid
 * orders are queued" is not a sentence a host should read.
 */
export const knownPaidOrderCount = (
  ordersStatus: string | null | undefined,
  orders: readonly RefundableOrder[],
): number | null => {
  if (ordersStatus !== "ready") return null;
  const count = countPaidOrders(orders);
  return count > 0 ? count : null;
};

const REVIEW_TAIL =
  "queued for a full refund, and Mingla reviews the batch before the money is sent. You can't undo this.";

/** The cancel dialog body when sales exist, or may exist. */
export const cancelWithSalesDescription = (
  paidOrderCount: number | null,
): string => {
  if (paidOrderCount === null || paidOrderCount <= 0) {
    return `Sales stop straight away. Any paid orders are ${REVIEW_TAIL}`;
  }
  return paidOrderCount === 1
    ? `Sales stop straight away. The 1 paid order is ${REVIEW_TAIL}`
    : `Sales stop straight away. The ${paidOrderCount} paid orders are ${REVIEW_TAIL}`;
};

export const CANCEL_TRIP_NOTHING_PAID_DESCRIPTION =
  "Sales and bookings stop straight away. No one has paid, so there is nothing to refund. You can't undo this.";

/**
 * Trips stop both the public sale and new bookings. The paid-order branch is
 * otherwise the same held-for-review refund flow as Events and Experiences.
 */
export const cancelTripDialogDescription = (input: {
  nothingToRefund: boolean;
  paidOrderCount: number | null;
  /** #4931 — true only when the server says guests are told. */
  guestsTold?: boolean;
}): string => withGuestsTold(tripCancelDescription(input), input.guestsTold);

const tripCancelDescription = (input: {
  nothingToRefund: boolean;
  paidOrderCount: number | null;
}): string => {
  if (input.nothingToRefund) return CANCEL_TRIP_NOTHING_PAID_DESCRIPTION;
  if (input.paidOrderCount === null || input.paidOrderCount <= 0) {
    return `Sales and bookings stop straight away. Any paid orders are ${REVIEW_TAIL}`;
  }
  return input.paidOrderCount === 1
    ? `Sales and bookings stop straight away. The 1 paid order is ${REVIEW_TAIL}`
    : `Sales and bookings stop straight away. The ${input.paidOrderCount} paid orders are ${REVIEW_TAIL}`;
};

/** The experience dashboard's "nothing to refund" body (it sells bookings). */
export const CANCEL_EXPERIENCE_NOTHING_SOLD_DESCRIPTION =
  "No one has booked, so there is nothing to refund. You can't undo this.";

export const CANCEL_EVENT_WITH_SALES_TOAST =
  "Event cancelled. Refunds are with Mingla for review.";

/**
 * The toast after a cancel. "Refunds are with Mingla" is said only when paid
 * orders are KNOWN to exist; otherwise the plain confirmation, which claims
 * nothing.
 */
export const cancelDoneToast = (
  paidOrderCount: number | null,
  kind: "Event" | "Experience" | "RSVP" | "Trip" = "Event",
): string =>
  paidOrderCount !== null && paidOrderCount > 0
    ? `${kind} cancelled. Refunds are with Mingla for review.`
    : `${kind} cancelled.`;

// ---------------------------------------------------------------------------
// #3645 — cancelling an RSVP. An RSVP sells no tickets; the only money in it is
// chip-ins guests chose to pay. The same cancel step queues those for a full
// refund behind the same Mingla review. Guests cannot respond to a cancelled
// RSVP (the response function accepts scheduled and live RSVPs only).
// ---------------------------------------------------------------------------

/**
 * @param paidChipInCount null = not known (still loading, or the read failed);
 *                        0 = known that no guest has paid a chip-in.
 */
export const cancelRsvpDescription = (
  paidChipInCount: number | null,
  guestsTold?: boolean,
): string => withGuestsTold(rsvpCancelDescription(paidChipInCount), guestsTold);

const rsvpCancelDescription = (paidChipInCount: number | null): string => {
  if (paidChipInCount === null) {
    return `Guests can no longer respond. Any chip-ins guests paid are ${REVIEW_TAIL}`;
  }
  if (paidChipInCount <= 0) {
    return "Guests can no longer respond. No guest has chipped in, so there is nothing to refund. You can't undo this.";
  }
  return paidChipInCount === 1
    ? `Guests can no longer respond. The 1 chip-in a guest paid is ${REVIEW_TAIL}`
    : `Guests can no longer respond. The ${paidChipInCount} chip-ins guests paid are ${REVIEW_TAIL}`;
};

// ---------------------------------------------------------------------------
// #3645 — tickets are held, but nobody PAID. Free tickets are orders with a
// total of 0: nothing is queued for refund, so the host is not told about
// refunds or a review.
// ---------------------------------------------------------------------------

export const CANCEL_NOTHING_PAID_DESCRIPTION =
  "No one has paid, so there is nothing to refund. You can't undo this.";

/**
 * True only when it is KNOWN that no money is refundable: the orders read
 * completed, no order has money left to refund, and no payment could have been
 * taken at the door (door sales live on the device that took them).
 */
export const nothingToRefundIsKnown = (input: {
  ordersStatus: string | null | undefined;
  orders: readonly RefundableOrder[];
  doorSoldCount: number;
  doorSalesEnabled: boolean;
}): boolean =>
  input.ordersStatus === "ready" &&
  countPaidOrders(input.orders) === 0 &&
  input.doorSoldCount === 0 &&
  !input.doorSalesEnabled;

/**
 * The cancel dialog body for an event or an experience, decided in one place:
 *   1. nothing sold (known)            -> the caller's "nothing sold" sentence
 *   2. sold, but nothing paid (known)  -> "No one has paid…"
 *   3. otherwise                       -> what the cancel does with paid orders
 */
export const cancelDialogDescription = (input: {
  nothingSold: boolean;
  nothingSoldDescription?: string;
  nothingToRefund: boolean;
  paidOrderCount: number | null;
  /** #4931 — true only when the server says guests are told. */
  guestsTold?: boolean;
}): string => {
  // Nobody holds a ticket: there is no guest to tell.
  if (input.nothingSold) {
    return input.nothingSoldDescription ?? CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION;
  }
  return withGuestsTold(
    input.nothingToRefund
      ? CANCEL_NOTHING_PAID_DESCRIPTION
      : cancelWithSalesDescription(input.paidOrderCount),
    input.guestsTold,
  );
};
