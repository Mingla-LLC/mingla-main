/**
 * issue #3827 — guest-list (comp) orders.
 *
 * A comp is a real ticket a host added with no checkout. It takes a place
 * (capacity, "X left", going) but is never a sale: sold counts, revenue and the
 * Orders ledger skip it; capacity guards count it.
 */
import type { OrderRecord } from "../store/orderStore";

export const isCompOrder = (order: Pick<OrderRecord, "source">): boolean =>
  order.source === "comp";

type AdmissionTicket = {
  status: string | null;
  admitsCount?: number | null;
};

/** People admitted by live passes, or the legacy pass count when snapshots lack that truth. */
export const activeAdmissionCount = (
  tickets: AdmissionTicket[] | null | undefined,
  fallback?: number,
): number => {
  let total = 0;
  let known = false;
  for (const ticket of tickets ?? []) {
    if (!/^(valid|used|transferred)$/.test(ticket.status ?? "")) continue;
    const admits = ticket.admitsCount;
    total += admits && admits > 0 ? ((known = true), admits) : 1;
  }
  return known ? total : (fallback ?? total);
};

/** Live (not void, not refunded) tickets of one order: the places it holds. */
export const liveTicketCount = (order: OrderRecord): number => {
  if (order.status !== "paid" && order.status !== "refunded_partial") return 0;
  return order.ticketDays?.length
    ? activeAdmissionCount(order.ticketDays)
    : order.lines.reduce(
        (sum, line) => sum + Math.max(0, line.quantity - line.refundedQuantity),
        0,
      );
};

/**
 * #4830 — the one "guests" count for an event: people admitted by live tickets
 * (valid, used or transferred) on paid or partly refunded orders of ANY kind —
 * online, offer free tickets, guest-list comps and door sales. A door sale
 * counts once, through its order; the door ledger is never added on top.
 * Pass the event's orders only.
 */
export const eventGuestCount = (orders: OrderRecord[]): number =>
  orders.reduce((sum, order) => sum + liveTicketCount(order), 0);

/** Places held by live guest-list tickets across the event's orders. */
export const guestListTicketCount = (orders: OrderRecord[]): number =>
  orders.reduce(
    (sum, order) => (isCompOrder(order) ? sum + liveTicketCount(order) : sum),
    0,
  );

/** Sales only: drops guest-list orders. */
export const withoutCompOrders = (orders: OrderRecord[]): OrderRecord[] =>
  orders.filter((order) => !isCompOrder(order));
