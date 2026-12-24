/** #3645 — kept apart from `cancelEventCopy`: only the Events hub needs it on web (#4931). */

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
