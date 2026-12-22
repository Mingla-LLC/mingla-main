/**
 * #4962 / #4972 — the email health warning and pause banner.
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */
import type {
  BrandEmailHealth,
} from "../../services/marketing/emailDeliverabilityService";

// ---------------------------------------------------------------------------
// 3 · Health: a calm warning first, a pause only if it keeps up
// ---------------------------------------------------------------------------

export const WARNING_BODY =
  "Sending fewer, more relevant emails helps them land in inboxes. If this keeps up, new email campaigns will pause until Mingla reviews them.";
export const WARNING_BUTTON = "How to fix it";
export const WARNING_TIPS: readonly string[] = [
  "Send less often to the same guests. One promo a week is plenty.",
  "Send to people who recently bought, RSVP'd or clicked.",
  "Only add people who asked to hear from you.",
];

export function warningTitle(metric: BrandEmailHealth["metric"]): string {
  switch (metric) {
    case "bounce":
      return "Your recent emails are getting more bounces than usual.";
    case "complaint":
      return "Your recent emails are getting a few spam reports.";
    case "unsubscribe":
    case "fatigue":
    default:
      return "Your recent emails are getting more unsubscribes than usual.";
  }
}

export function holdTitle(brandName: string | null): string {
  return `Email campaigns are paused while Mingla reviews ${brandName !== null && brandName.trim().length > 0 ? brandName.trim() : "your account"}.`;
}
export const HOLD_REASON =
  "Too many people unsubscribed from, or couldn't receive, your recent emails. Your campaigns are saved and send once the pause is lifted. We'll be in touch within 1 working day.";
export const HOLD_REASSURE = "Ticket emails, texts and push still go out.";
export const HOLD_BUTTON = "Contact support";
/** Composer, Option A (U1): Send stays and the campaign waits. */
