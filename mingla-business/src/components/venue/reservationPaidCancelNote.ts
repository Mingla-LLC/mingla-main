/**
 * #3391 — what the host is told before and after cancelling a PAID booking.
 *
 * Seth's decision (2026-09-15): when the venue cancels a paid booking the guest
 * is refunded in full, Mingla's fee included, automatically. This replaces the
 * #3406 stopgap ("Cancelling won't refund them automatically").
 *
 *   - Armed Cancel on a paid, unrefunded, unseated booking says exactly what
 *     will happen: "This refunds $50.00 to the guest."
 *   - A SEATED paid booking is not auto-refunded (a default applied on Seth's
 *     behalf), so arming Cancel says why and where to go instead.
 *   - Once a refund exists the sheet shows the refund chip; no note.
 *
 * `fee_cents` / `fee_currency` on the reservation are the checkout's own
 * amount and currency (pg_finalize_guest_reservation copies them), which is
 * exactly what the server refunds.
 */

import type {
  Reservation,
  ReservationAction,
} from "../../types/venueReservation";
import { formatCurrency } from "../../utils/currency";

export const SEATED_PAID_CANCEL_NOTE =
  "This guest is already seated, so cancelling won't refund them. Email support@usemingla.com if they should get their money back.";

export type PaidCancelNote =
  | { kind: "refund"; text: string }
  | { kind: "seated_no_refund"; text: string };

type NoteInput = Pick<
  Reservation,
  "paymentStatus" | "refund" | "status" | "feeCents" | "feeCurrency"
>;

/** "$50.00", "£50.00", "₦25,000.00" — null when the amount is not known. */
export function paidCancelRefundAmount(
  reservation: Pick<Reservation, "feeCents" | "feeCurrency">,
): string | null {
  const cents = reservation.feeCents;
  const currency = reservation.feeCurrency?.trim() ?? "";
  if (cents === null || cents === undefined || cents <= 0 || currency === "") {
    return null;
  }
  return formatCurrency(cents, currency, true);
}

/** True when Cancel on this booking goes through the refunding path. */
export function cancelRefundsGuest(reservation: NoteInput): boolean {
  return (
    reservation.paymentStatus === "paid" &&
    (reservation.refund ?? null) === null &&
    reservation.status !== "seated"
  );
}

export function paidCancelNote(
  reservation: NoteInput,
  armedAction: ReservationAction | null,
): PaidCancelNote | null {
  if (armedAction !== "cancel") return null;
  if (reservation.paymentStatus !== "paid") return null;
  if ((reservation.refund ?? null) !== null) return null;
  if (reservation.status === "seated") {
    return { kind: "seated_no_refund", text: SEATED_PAID_CANCEL_NOTE };
  }
  const amount = paidCancelRefundAmount(reservation);
  return {
    kind: "refund",
    text: amount === null
      ? "This refunds the guest in full."
      : `This refunds ${amount} to the guest.`,
  };
}

/**
 * #5022: a sentence for every refused plain move (confirm, seat, no-show,
 * complete, cancel). `biz_reservation_transition` raises its code as the error
 * message. A cancel the server found to be a paid one answers with the paid
 * path's codes. Anything unknown, a lost connection included, is the last line.
 */
export function transitionErrorMessage(error: unknown): string {
  const raw = (error as { message?: unknown } | null)?.message;
  const code = typeof raw === "string" ? raw : "";
  if (code.startsWith("illegal_transition_") || code === "cancel_not_allowed") {
    return "That booking has already moved on. Close it and open it again.";
  }
  switch (code) {
    case "not_authorized":
      // Managers can, and so can staff given that job at this venue.
      return "You don't have access to change bookings here. Ask a manager or owner.";
    case "reservation_not_found":
      return "This booking isn't here any more.";
    case "reservation_deposit_used":
    case "already_refunded":
    case "seated_no_auto_refund":
    case "payout_in_flight":
    case "payment_reference_missing":
    case "application_fee_unrecorded":
    case "not_a_paid_reservation":
      return paidCancelErrorMessage(code);
    default:
      return "We couldn't update this booking. Try again.";
  }
}

/**
 * #5022: the longest name that keeps the sentence inside the toast's three lines
 * in the widest letters, on a 320pt phone at the largest ordinary text size.
 * A longer one gives way to the booking's time; it is never shortened.
 */
const LATE_NAME_MAX = 9;

/**
 * #5022: no yes came back for a change whose sheet was closed. The server may
 * still have made it (only the answer was lost), so this never says it failed.
 */
export function lateRefusalMessage(guestName: string | null, when: string): string {
  const name = guestName?.trim() ?? "";
  const whose = name === "" || name.length > LATE_NAME_MAX ? `The ${when}` : `${name}'s`;
  // The non-breaking space before AM/PM would push this onto a fourth line.
  return `${whose} booking may not have changed.`.replace(/[\u00A0\u202F]/g, " ");
}

/** A sentence for each refusal the host-cancel edge action can return. */
export function paidCancelErrorMessage(code: string | null): string {
  switch (code) {
    case "payout_in_flight":
      return "This booking's payout is being sent right now, so it can't be refunded automatically. Email support@usemingla.com.";
    case "already_refunded":
      return "This guest has already been refunded.";
    case "seated_no_auto_refund":
      return SEATED_PAID_CANCEL_NOTE;
    case "reservation_deposit_used":
      return "This deposit was used on the bill at the venue.";
    case "cancel_not_allowed":
      return "This booking can't be cancelled any more.";
    case "not_authorized":
      return "Only managers can cancel a paid booking.";
    case "application_fee_unrecorded":
    case "payment_reference_missing":
    case "not_a_paid_reservation":
      return "We couldn't refund this booking automatically, so it wasn't cancelled. Email support@usemingla.com.";
    default:
      return "We couldn't cancel this booking. Try again. A retry never refunds twice.";
  }
}
