/**
 * issue #3281 (bundle 2) — who holds tickets when a When save drops a date:
 * `buyers` get the "Refund all & change?" path; guest-list tickets are
 * refused by the server until they are cancelled.
 *
 * Its own module, imported only by the live editor: a module that two lazy
 * screens share is hoisted into the eager web bundle.
 */
import { holdsTicket } from "../../services/eventOrdersAggregates";
import type { OrderRecord } from "../../store/orderStore";
import { isCompOrder } from "../../utils/compOrders";
import type { DateDropTicketHolders } from "./dateDropTicketNote";

export const ticketHoldersForDateChange = (
  orders: readonly OrderRecord[],
): DateDropTicketHolders => {
  const held = orders.filter(holdsTicket);
  const guestList = held.filter(isCompOrder).length;
  return { buyers: held.length - guestList, guestList };
};
