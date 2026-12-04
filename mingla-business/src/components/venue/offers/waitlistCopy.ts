/** #4490 P5-3 / #3729 — waitlist refusals in words; table refusals use the shared table copy. Lazy guest chunk only (the eager bar never imports this). */
import { tableGuestErrorCopy } from "@mingla/brand-rendering/venueTableErrorCopy";

/** Plain words for every waitlist refusal (table refusals: the shared table copy). */
export function waitlistGuestErrorCopy(code: string): string | null {
  switch (code) {
    case "waitlist_invalid":
    case "waitlist_date_invalid":
      return "Check the day and times, then try again.";
    case "waitlist_guest_invalid":
      return "Add your name, and an email or a phone number we can reach you on.";
    case "waitlist_party_too_large":
      return "That party is bigger than the venue seats. Contact the venue directly.";
    case "waitlist_closed":
      return "The venue isn't taking waitlist sign-ups online right now.";
    case "waitlist_already_joined":
      return "You're already on this waitlist for that day. Check the link we sent you.";
    case "waitlist_not_found":
      return "We couldn't find this waitlist place. It may have ended, or the link is incomplete.";
    case "waitlist_token_required":
      return "Open this page from the link we sent you.";
    case "rate_limited":
      return "That's a lot of tries in a short time. Wait a few minutes, then try again.";
    default:
      return tableGuestErrorCopy(code);
  }
}
