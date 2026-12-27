// Issue #1447 / #4422 — the plain copy for RSVP rows that the shared #4063
// messages do not render (rows without the event enrichment, and the
// templates with no shared message). Moved out of index.ts so it can be
// tested without starting the worker.
//
// #4422: every text starts with "Mingla:" (the built #4063 sender), no label
// is case-changed, and each text is fitted to one GSM-7 segment by shortening
// the event title (see fitTitleToSegment).

import {
  fitTitleToSegment,
  renderCancelledSms,
  renderChangeSms,
} from "../_shared/sms/buyerSms.ts";
import { type Said, say } from "../_shared/push/words.ts";

export type RsvpTemplateKey =
  | "rsvp_acknowledgement"
  | "rsvp_pass"
  | "rsvp_event_updated"
  // Issue #3827 — a ticket or experience buyer told about a live edit.
  | "buyer_event_updated"
  // Issue #4931 — any guest told that the event or a date is cancelled.
  | "buyer_event_cancelled"
  | "rsvp_waitlist_promoted"
  | "rsvp_approved"
  | "rsvp_denied"
  | "rsvp_removed"
  // Issue #4508 2.1 — one reminder to a brought guest who has not claimed.
  | "rsvp_guest_reminder";

export interface RsvpCopy extends Said {
  sms: string;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/** The acknowledgement label for an RSVP state, in its real capitals. */
export function acknowledgementLabel(p: Record<string, unknown>): string {
  const state = text(p.status);
  const approval = text(p.approvalStatus);
  return state === "waitlisted"
    ? "Waitlisted"
    : approval === "pending"
    ? "Request sent"
    : state === "maybe"
    ? "Maybe saved"
    : state === "not_going"
    ? "RSVP updated"
    : "You're going";
}

/**
 * `link` is the full link for email and push; `smsLink` is what the text
 * shows (the short link's display form when one was minted).
 */
export function copyFor(
  template: RsvpTemplateKey,
  p: Record<string, unknown>,
  link: string,
  smsLink: string = link,
): RsvpCopy {
  const event = text(p.eventName) ?? "your event";
  switch (template) {
    case "rsvp_pass":
      return {
        // An address the host keeps for approved guests is not in the row. Then the words leave it out.
        ...say("rsvp_pass", "all", {
          event,
          date: text(p.dateLine) ?? "",
          place: text(p.venueLine) ?? "",
          host: text(p.brandName) ?? "Mingla",
        }),
        sms: fitTitleToSegment(
          (title) =>
            `Mingla: Your RSVP for ${title} is confirmed. Open your secure invite: ${smsLink}`,
          event,
        ),
      };
    case "rsvp_acknowledgement": {
      const label = acknowledgementLabel(p);
      return {
        ...say("rsvp_acknowledgement", "all", { "your answer": label, event }),
        sms: fitTitleToSegment(
          (title) => `Mingla: ${label}: ${title}. ${smsLink}`,
          event,
        ),
      };
    }
    case "rsvp_event_updated":
      return {
        ...say("rsvp_event_updated", "all", { event }),
        sms: renderChangeSms("S20D", { title: event, link: smsLink }),
      };
    // Issue #3827 — only reached without a notice, which the worker refuses
    // before sending; the case keeps the switch exhaustive.
    case "buyer_event_updated":
      return {
        ...say("buyer_event_updated", "details", { event }),
        sms: renderChangeSms("S20D", { title: event, link: smsLink }),
      };
    // Issue #4931 — worded from the notice in eventCancelled.ts; a row without
    // one is refused before sending.
    case "buyer_event_cancelled":
      return {
        ...say("buyer_event_cancelled", "plain", { event }),
        sms: renderCancelledSms("S22N", { title: event, link: smsLink }),
      };
    case "rsvp_waitlist_promoted":
      return {
        ...say("rsvp_waitlist_promoted", "all", { event }),
        sms: fitTitleToSegment(
          (title) =>
            `Mingla: A spot opened at ${title}, so your RSVP is in. ${smsLink}`,
          event,
        ),
      };
    case "rsvp_approved":
      return {
        ...say("rsvp_approved", "all", { event }),
        sms: fitTitleToSegment(
          (title) =>
            `Mingla: The host approved your RSVP to ${title}. ${smsLink}`,
          event,
        ),
      };
    case "rsvp_denied":
      return {
        ...say("rsvp_denied", "all", { event }),
        sms: fitTitleToSegment(
          (title) => `Mingla: The host couldn't fit your RSVP for ${title}.`,
          event,
        ),
      };
    case "rsvp_removed":
      return {
        ...say("rsvp_removed", "all", { event }),
        sms: fitTitleToSegment(
          (title) => `Mingla: The host removed you from ${title}.`,
          event,
        ),
      };
    // Issue #4508 — reached only when the guest context could not be read;
    // the worker normally renders this row from guestInvite.ts.
    case "rsvp_guest_reminder":
      return {
        ...say("rsvp_pass", "waiting_plain", { event }),
        sms: fitTitleToSegment(
          (title) =>
            `Mingla: your pass for ${title} tomorrow is waiting: ${smsLink}`,
          event,
        ),
      };
    default: {
      const unreachable: never = template;
      throw new Error(`rsvp_template_unknown:${String(unreachable)}`);
    }
  }
}
