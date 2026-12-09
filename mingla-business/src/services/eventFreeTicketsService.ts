import { supabase } from "./supabase";
import type {
  EventGuestCapacity,
  OfferUsage,
  OrderFreeTickets,
  RefundFreeOutcome,
} from "./eventFreeTicketsDisplay";

// #4830 page-size pass — the pure display helpers and types live in
// eventFreeTicketsDisplay.ts (small, shared by host screens). This file keeps
// only the server reads, which the hooks load on first use. Re-exported so
// existing callers and tests keep one import path.
export * from "./eventFreeTicketsDisplay";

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

export const fetchEventGuestCapacity = async (eventId: string): Promise<EventGuestCapacity> => {
  const { data, error } = await supabase.rpc("issue_4830_event_guest_capacity", {
    p_event_id: eventId,
  });
  if (error !== null) throw new Error(error.message);
  const raw = (data ?? {}) as Record<string, unknown>;
  return {
    guests: whole(raw.guests),
    placesUsed: whole(raw.places_used),
    placesTotal: raw.places_total == null ? null : whole(raw.places_total),
    freeOutsideCapacity: whole(raw.free_outside_capacity),
    freeTotal: whole(raw.free_total),
  };
};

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
