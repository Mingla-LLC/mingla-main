/**
 * issue #3281 (bundle 2) — the sentence that tells a host what happens to
 * tickets when a When change drops a date ("Make this a one-day event?" and
 * "Switch mode?"). It never promises a save the server will refuse:
 *
 *   not a published edit (undefined) → the usual notice (nobody holds tickets)
 *   holders unknown (null)            → the save may need refunds first
 *   buyers only                       → saving asks to refund them all first
 *   guest list only                   → the save is refused until cancelled
 *   both                              → cancel the guest list first (the
 *     server still refuses a date a guest-list pass holds after every buyer
 *     is refunded), then the refund
 *   nobody                            → the usual notice
 */
import { holdsTicket } from "../../services/eventOrdersAggregates";
import type { OrderRecord } from "../../store/orderStore";
import { isCompOrder } from "../../utils/compOrders";

export interface DateDropTicketHolders {
  buyers: number;
  guestList: number;
}

export const DATE_CHANGE_NOTICE =
  "Anyone who already has a ticket gets the usual date-change notice.";

export const dateDropTicketNote = (
  holders: DateDropTicketHolders | null | undefined,
): string => {
  if (holders === undefined) return DATE_CHANGE_NOTICE;
  if (holders === null) {
    return "If anyone already has a ticket, this can only be saved after their tickets are refunded or cancelled.";
  }
  if (holders.buyers > 0 && holders.guestList > 0) {
    const b = holders.buyers;
    const g = holders.guestList;
    return `${b} ${b === 1 ? "buyer has a ticket" : "buyers have tickets"} and ${g} guest-list ${g === 1 ? "ticket is" : "tickets are"} issued. Cancel the guest-list ${g === 1 ? "ticket" : "tickets"} first; then saving asks you to refund ${b === 1 ? "the buyer" : `all ${b} buyers`} in full.`;
  }
  if (holders.buyers > 0) {
    const n = holders.buyers;
    return n === 1
      ? "1 buyer has a ticket. Saving asks you to refund them in full first."
      : `${n} buyers have tickets. Saving asks you to refund all ${n} in full first.`;
  }
  if (holders.guestList > 0) {
    const n = holders.guestList;
    return n === 1
      ? "1 guest-list ticket is issued. This can only be saved after it's cancelled."
      : `${n} guest-list tickets are issued. This can only be saved after they're cancelled.`;
  }
  return DATE_CHANGE_NOTICE;
};

/** True when the note warns that the save is blocked or needs refunds. */
export const dateDropNeedsAction = (
  holders: DateDropTicketHolders | null | undefined,
): boolean =>
  holders === null ||
  (holders !== undefined && (holders.buyers > 0 || holders.guestList > 0));

/**
 * Who holds tickets when a When save drops a date: `buyers` get the "Refund
 * all & change?" path; guest-list tickets are refused by the server until
 * they are cancelled.
 */
export const ticketHoldersForDateChange = (
  orders: readonly OrderRecord[],
): DateDropTicketHolders => {
  const held = orders.filter(holdsTicket);
  const guestList = held.filter(isCompOrder).length;
  return { buyers: held.length - guestList, guestList };
};
