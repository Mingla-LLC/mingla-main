/**
 * #3645 + #4931 — the trip cancel dialog's words. Kept apart from
 * `cancelEventCopy` so only the trip screen downloads them on web.
 */

import { REVIEW_TAIL, withGuestsTold } from "./cancelEventCopy";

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
