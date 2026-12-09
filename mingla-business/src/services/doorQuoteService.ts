import { supabase } from "./supabase";
import { DoorSaleError, rpcErrorCode } from "./doorSaleErrors";

/**
 * Issue #4830 — the server's door refund and door cash quotes. Moved verbatim
 * from doorSalesService.ts in the page-size pass: the hooks in
 * useEventDoorSales load this module on first use, so these host-only reads
 * stay out of the eager web __common chunk. Nothing here computes money; the
 * sheet and the door screen show the server's numbers.
 */

/**
 * Issue #4830 — the door refund amount from the server
 * (issue_4830_door_refund_quote: the refund's own line owner). The sheet shows
 * and sends this amount; it never multiplies a unit price.
 */
export interface DoorRefundQuote {
  currency: string;
  amountCents: number;
  remainingCents: number;
  withinRemaining: boolean;
}

export async function quoteDoorRefund(input: {
  orderId: string;
  lines: Array<{ orderLineItemId: string; quantity: number }>;
}): Promise<DoorRefundQuote> {
  const { data, error } = await supabase.rpc("issue_4830_door_refund_quote", {
    p_order_id: input.orderId,
    p_lines: input.lines.map((line) => ({
      order_line_item_id: line.orderLineItemId,
      quantity: line.quantity,
    })),
  });
  if (error !== null) throw new DoorSaleError(rpcErrorCode(error), error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  return {
    currency: String(row.currency ?? ""),
    amountCents: Number(row.amount_cents ?? 0),
    remainingCents: Number(row.remaining_cents ?? 0),
    withinRemaining: row.within_remaining === true,
  };
}

/**
 * Issue #4830 — the server's door cash / manual quote (biz_door_sale_quote):
 * the same engine and offer the sale is recorded with. The door screen shows
 * these numbers; it never multiplies a tier price.
 */
export interface DoorCashQuote {
  currency: string;
  totalCents: number;
  /** Free tickets the offer adds, per line, as the server sent them. */
  freeByTicketTypeId: Record<string, number>;
  freeBlocked: boolean;
}

export async function quoteDoorCash(input: {
  eventId: string;
  eventDateId: string | null;
  lines: Array<{ ticketTypeId: string; quantity: number }>;
}): Promise<DoorCashQuote> {
  const { data, error } = await supabase.rpc("biz_door_sale_quote", {
    p_event_id: input.eventId,
    p_event_date_id: input.eventDateId,
    p_lines: input.lines
      .filter((line) => line.quantity > 0)
      .map((line) => ({ ticketTypeId: line.ticketTypeId, quantity: line.quantity })),
  });
  if (error !== null) throw new DoorSaleError(error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  const freeByTicketTypeId: Record<string, number> = {};
  let freeBlocked = false;
  for (const line of (Array.isArray(row.lines) ? row.lines : []) as Array<
    Record<string, unknown>
  >) {
    const free = line.free as { quantity?: unknown; blocked?: unknown } | undefined;
    if (typeof line.ticketTypeId === "string" && typeof free?.quantity === "number") {
      freeByTicketTypeId[line.ticketTypeId] = free.quantity;
    }
    if (free?.blocked === true) freeBlocked = true;
  }
  return {
    currency: String(row.currency ?? ""),
    totalCents: Number(row.totalCents ?? 0),
    freeByTicketTypeId,
    freeBlocked,
  };
}
