// issue #3281 — WHICH OF AN ORDER'S TICKETS BELONG IN THE BUYER'S PDF.
//
// The file made at purchase lists every ticket on the order. After a partial
// refund, a voided free ticket or a friend claiming a sent ticket, that is no
// longer what the buyer holds, so the download gets its own file with only the
// held tickets and only their days.
//
// Pure, and imported by `ticket-pdf-fetch` alone: `_shared/` files are bundled
// into the checkout functions too, and none of them needs this.

import {
  type ChosenOccurrence,
  collapseDaysToRange,
} from "../_shared/chosenOccurrence.ts";
import { formatChosenOccurrenceList } from "../_shared/email/dateLine.ts";
import { TICKET_PDF_RENDER_VERSION } from "../_shared/ticketPdfPath.ts";

export interface OrderTicketRow {
  id: string;
  qr_code: string;
  status: string | null;
  transfer_state: string | null;
  ticket_types: { name: string | null } | null;
  ticket_event_dates:
    | Array<{ event_dates: ChosenOccurrence | null }>
    | null;
}

/** One `event_dates` row of the order's event. */
export interface EventDateRow extends ChosenOccurrence {
  is_master?: boolean | null;
}

/**
 * Does the buyer still hold this ticket?
 *
 * `valid` and `used` are the statuses the door treats as a real ticket.
 * A claimed ticket is the friend's: claiming puts a NEW code on the same row
 * (`issue_4063_claim_offered_tickets`), so printing it would hand the sender a
 * working copy of the friend's ticket. An offered one is still the sender's
 * until it is claimed.
 */
export function isHeldTicket(
  ticket: Pick<OrderTicketRow, "status" | "transfer_state">,
): boolean {
  return (ticket.status === "valid" || ticket.status === "used") &&
    ticket.transfer_state !== "claimed";
}

/** The days these tickets admit, oldest first, each once. */
export function daysOfTickets(
  tickets: readonly OrderTicketRow[],
): ChosenOccurrence[] {
  const byKey = new Map<string, ChosenOccurrence>();
  for (const ticket of tickets) {
    for (const link of ticket.ticket_event_dates ?? []) {
      const day = link.event_dates;
      if (!day || typeof day.start_at !== "string") continue;
      byKey.set(day.id ?? `${day.start_at}|${day.end_at ?? ""}`, day);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    String(a.start_at).localeCompare(String(b.start_at))
  );
}

/**
 * The date the held tickets' PDF names. Same order as `resolveChosenOccurrence`
 * (ticket days, then the order's own date, then the master), over the held
 * tickets only. A booked start always comes with one of the first two.
 *
 * The order's own date is skipped when a ticket the buyer no longer holds has
 * days of its own: the order's date was taken from the tickets' days, so it may
 * be the refunded one.
 */
export function heldTicketsDate(input: {
  held: readonly OrderTicketRow[];
  all: readonly OrderTicketRow[];
  eventDates: readonly EventDateRow[];
  orderEventDateId: string | null;
  orderBookedStartAt: string | null;
}): {
  occurrence: ChosenOccurrence | null;
  dateLines: string[];
  onlyDay: ChosenOccurrence | null;
} {
  const heldDays = daysOfTickets(input.held);
  const master = input.eventDates.find((d) => d.is_master === true) ?? null;
  const orderDate = daysOfTickets(input.all).length === 0
    ? input.eventDates.find((d) => d.id === input.orderEventDateId) ?? null
    : null;
  const chosen = collapseDaysToRange(heldDays) ?? orderDate;
  return {
    occurrence: chosen !== null && input.orderBookedStartAt
      ? { ...chosen, start_at: input.orderBookedStartAt }
      : chosen ?? master,
    dateLines: heldDays.length >= 2 ? formatChosenOccurrenceList(heldDays) : [],
    onlyDay: heldDays.length === 1 ? heldDays[0] : orderDate,
  };
}

/**
 * Where the held tickets' PDF lives. The name is a hash of everything printed
 * on it, so a second refund, a claim or a moved date gets a new file and an
 * unchanged order reuses the one it has. `orders.ticket_pdf_path` never points
 * here: that pointer is for the file with every ticket.
 */
export async function heldTicketsPdfPath(
  orderId: string,
  printed: unknown,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(printed)),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `tickets/${orderId}.${
    hex.slice(0, 32)
  }.${TICKET_PDF_RENDER_VERSION}.pdf`;
}
