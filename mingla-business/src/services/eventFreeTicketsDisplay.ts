/**
 * Issue #4830 — the pure display side of an offer's free tickets on the Host:
 * the types the server reads return and the copy built from them (Guests tag,
 * order detail suffix, Sales lines, Guests footer, refund sheet rows).
 *
 * Split from eventFreeTicketsService.ts so the screens that only format these
 * numbers do not pull the RPC readers into the eager web __common chunk; the
 * hooks in useEventFreeTickets load the readers on first use.
 */

export interface OrderFreeTickets {
  freeQty: number;
  outsideCapacityQty: number;
  /** Per free order line (order_line_item_id). */
  byLine: Map<string, { freeQty: number; outsideCapacityQty: number }>;
}

/** Guests tag: "Free" or "Free · outside capacity"; null without free tickets. */
export const guestFreeTag = (entry: OrderFreeTickets | null | undefined): string | null => {
  if (entry == null || entry.freeQty === 0) return null;
  return entry.outsideCapacityQty > 0 ? "Free · outside capacity" : "Free";
};

/** Order detail: " · Outside capacity" on a free line whose tickets sit outside it. */
export const orderFreeLineCapacitySuffix = (
  entry: OrderFreeTickets | null | undefined,
  orderLineItemId: string | null | undefined,
): string =>
  entry != null &&
  orderLineItemId != null &&
  (entry.byLine.get(orderLineItemId)?.outsideCapacityQty ?? 0) > 0
    ? " · Outside capacity"
    : "";

/** The same tag for a roster guest holding several orders. */
export const guestFreeTagForOrders = (
  byOrder: ReadonlyMap<string, OrderFreeTickets> | undefined,
  orderIds: readonly string[],
): string | null => {
  if (byOrder === undefined) return null;
  let freeQty = 0;
  let outsideCapacityQty = 0;
  for (const id of orderIds) {
    const entry = byOrder.get(id);
    if (entry === undefined) continue;
    freeQty += entry.freeQty;
    outsideCapacityQty += entry.outsideCapacityQty;
  }
  return guestFreeTag({ freeQty, outsideCapacityQty, byLine: new Map() });
};

export interface OfferUsage {
  discountId: string;
  offerName: string;
  freeGiven: number;
  freeTotalCap: number | null;
}

/** "12 of 50 free tickets given" or "12 free tickets given"; null before any. */
export const freeGivenLine = (usage: OfferUsage | null | undefined): string | null => {
  if (usage == null) return null;
  if (usage.freeTotalCap !== null) {
    return `${usage.freeGiven} of ${usage.freeTotalCap} free tickets given`;
  }
  if (usage.freeGiven === 0) return null;
  return `${usage.freeGiven} free ticket${usage.freeGiven === 1 ? "" : "s"} given`;
};

/** #4830 F4 — the Guests footer numbers (issue_4830_event_guest_capacity). */
export interface EventGuestCapacity {
  guests: number;
  placesUsed: number;
  /** null when a ticket is unlimited or capacity is per night / per date. */
  placesTotal: number | null;
  freeOutsideCapacity: number;
  freeTotal: number;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Guests footer: "3 guests. 2 of 500 places used; 1 free guest outside
 * capacity." Shown only when the event has free tickets, so every other event
 * reads exactly as today (flag off: SC-2.11).
 */
export const guestsCapacityFooter = (
  capacity: EventGuestCapacity | null | undefined,
): string | null => {
  if (capacity == null || capacity.freeTotal === 0) return null;
  const places =
    capacity.placesTotal !== null
      ? `${capacity.placesUsed} of ${capacity.placesTotal} places used`
      : `${plural(capacity.placesUsed, "place", "places")} used`;
  const outside =
    capacity.freeOutsideCapacity > 0
      ? `; ${plural(capacity.freeOutsideCapacity, "free guest", "free guests")} outside capacity`
      : "";
  return `${plural(capacity.guests, "guest", "guests")}. ${places}${outside}.`;
};

/** The Ended record's "12 of 50 free tickets given" for that exact offer; null otherwise. */
export const endedOfferGivenLine = (
  usage: OfferUsage | null | undefined,
  discountId: string,
): string | null => (usage != null && usage.discountId === discountId ? freeGivenLine(usage) : null);

export interface RefundFreeOutcome {
  orderLineItemId: string;
  quantity: number;
  kept: number;
  cancelled: number;
  scannedKept: number;
}

export type RefundFreeRowOutcome = "cancelled" | "scanned" | "kept";

/**
 * The refund sheet rows for one free line, straight from the server's
 * outcome: cancelled, kept because scanned, and kept. Empty parts are dropped.
 */
export const refundFreeRows = (
  outcome: RefundFreeOutcome,
): Array<{ outcome: RefundFreeRowOutcome; quantity: number }> =>
  [
    { outcome: "cancelled" as const, quantity: outcome.cancelled },
    { outcome: "scanned" as const, quantity: outcome.scannedKept },
    { outcome: "kept" as const, quantity: outcome.kept - outcome.scannedKept },
  ].filter((row) => row.quantity > 0);

/**
 * Issue #4830 — the server's per-ticket split of valid tickets into paid and
 * free (issue_4830_event_ticket_split, read by eventTicketSplitService).
 */
export interface EventTicketSplit {
  paidQty: number;
  freeQty: number;
  freeOutsideCapacityQty: number;
  paidNetCents: number;
}

/** "2 paid, 1 free" — only when the server reports free tickets. */
export const paidFreeLine = (split: EventTicketSplit | null | undefined): string | null =>
  split == null || split.freeQty === 0 ? null : `${split.paidQty} paid, ${split.freeQty} free`;
