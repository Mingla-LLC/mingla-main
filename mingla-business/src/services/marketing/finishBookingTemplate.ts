/**
 * #4928 S4 — the ready-made "Finish your booking" template for Message / Message all (design §3).
 * Its own module, beside marketingTemplateService, so only the Message composer loads it.
 */
// ---------------------------------------------------------------------------
// #4928 S4 — the ready-made "Finish your booking" template for Message / Message all to people
// who have not finished checkout (design §3). One per method; the host can edit every word.
// Tokens are filled per person by marketing-send: {first_name} {event} {date} {cart} {brand}
// {finish_link} (a fresh Finish booking link per person). The SMS fits 160 characters with the
// short link and the "Reply STOP to opt out." line the sender adds; push is free.
// ---------------------------------------------------------------------------

export type FinishTemplateMethod = "email" | "sms" | "push";

export const FINISH_BOOKING_TEMPLATE = {
  name: "Finish your booking",
  email: {
    subject: "Your seats for {event} are still waiting",
    body:
      "Hi {first_name}, you were almost done booking {event} on {date}. We kept your {cart}, so it only takes a tap.\n\n{finish_link}\n\n{brand}",
  },
  sms: { body: "{brand}: your {event} tickets are saved. Finish in one tap: {finish_link}" },
  push: { title: "{event}", body: "Your tickets are still in your cart. Tap to finish." },
} as const;

/** The short link's length as sent (https://usemingla.com/m/{uuid}). */
export const FINISH_SHORT_LINK_LENGTH = 60;
export const SMS_STOP_LINE = "Reply STOP to opt out.";
export const SMS_SINGLE_LIMIT = 160;

/** The SMS length one person receives, with the given brand and event names, link and STOP line. */
export function finishSmsLength(body: string, brandName: string, eventName: string): number {
  const filled = body
    .replace(/\{brand\}/g, brandName)
    .replace(/\{event\}/g, eventName)
    .replace(/\{finish_link\}/g, "x".repeat(FINISH_SHORT_LINK_LENGTH))
    .trim();
  return filled.length + 2 + SMS_STOP_LINE.length;
}
