import { supabase } from "./supabase";

/**
 * Issue #4830 — the server's reads for an offer's free tickets on the Host:
 *   issue_4830_event_free_tickets  (Guests tag, CSV columns, order detail),
 *   issue_4830_event_offer_usage   (Sales "N of M free tickets given"),
 *   issue_4830_refund_free_preview (refund sheet Kept / Cancelled, D-2).
 * The Host shows these numbers; it never derives them from order lines.
 */

const whole = (value: unknown): number => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

export interface OrderFreeTickets {
  freeQty: number;
  outsideCapacityQty: number;
  /** Per free order line (order_line_item_id). */
  byLine: Map<string, { freeQty: number; outsideCapacityQty: number }>;
}

export const fetchEventFreeTickets = async (
  eventId: string,
): Promise<Map<string, OrderFreeTickets>> => {
  const { data, error } = await supabase.rpc("issue_4830_event_free_tickets", {
    p_event_id: eventId,
  });
  if (error !== null) throw new Error(error.message);
  const map = new Map<string, OrderFreeTickets>();
  for (const row of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
    if (typeof row.order_id !== "string" || typeof row.order_line_item_id !== "string") continue;
    const freeQty = whole(row.free_qty);
    const outsideCapacityQty = whole(row.outside_capacity_qty);
    const entry = map.get(row.order_id) ?? { freeQty: 0, outsideCapacityQty: 0, byLine: new Map() };
    entry.freeQty += freeQty;
    entry.outsideCapacityQty += outsideCapacityQty;
    entry.byLine.set(row.order_line_item_id, { freeQty, outsideCapacityQty });
    map.set(row.order_id, entry);
  }
  return map;
};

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

/** The most recent offer per ticket type (the server orders by start, newest first). */
export const fetchEventOfferUsage = async (
  eventId: string,
): Promise<Map<string, OfferUsage>> => {
  const { data, error } = await supabase.rpc("issue_4830_event_offer_usage", {
    p_event_id: eventId,
  });
  if (error !== null) throw new Error(error.message);
  const map = new Map<string, OfferUsage>();
  for (const row of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
    if (typeof row.ticket_type_id !== "string" || typeof row.discount_id !== "string") continue;
    if (map.has(row.ticket_type_id)) continue;
    map.set(row.ticket_type_id, {
      discountId: row.discount_id,
      offerName: typeof row.offer_name === "string" ? row.offer_name : "",
      freeGiven: whole(row.free_given),
      freeTotalCap: row.free_total_cap == null ? null : whole(row.free_total_cap),
    });
  }
  return map;
};

/** "12 of 50 free tickets given" or "12 free tickets given"; null before any. */
export const freeGivenLine = (usage: OfferUsage | null | undefined): string | null => {
  if (usage == null) return null;
  if (usage.freeTotalCap !== null) {
    return `${usage.freeGiven} of ${usage.freeTotalCap} free tickets given`;
  }
  if (usage.freeGiven === 0) return null;
  return `${usage.freeGiven} free ticket${usage.freeGiven === 1 ? "" : "s"} given`;
};

export interface RefundFreeOutcome {
  orderLineItemId: string;
  quantity: number;
  kept: number;
  cancelled: number;
  scannedKept: number;
}

export const fetchRefundFreePreview = async (
  orderId: string,
  lines: Array<{ orderLineItemId: string; quantity: number }>,
): Promise<RefundFreeOutcome[]> => {
  const { data, error } = await supabase.rpc("issue_4830_refund_free_preview", {
    p_order_id: orderId,
    p_lines: lines.map((line) => ({
      order_line_item_id: line.orderLineItemId,
      quantity: line.quantity,
    })),
  });
  if (error !== null) throw new Error(error.message);
  const raw = (data ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(raw.free_lines) ? raw.free_lines : [];
  return (rows as Array<Record<string, unknown>>)
    .filter((row) => typeof row.order_line_item_id === "string")
    .map((row) => ({
      orderLineItemId: row.order_line_item_id as string,
      quantity: whole(row.quantity),
      kept: whole(row.kept),
      cancelled: whole(row.cancelled),
      scannedKept: whole(row.scanned_kept),
    }));
};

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
