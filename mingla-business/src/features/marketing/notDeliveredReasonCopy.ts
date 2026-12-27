/**
 * #4892 — "Didn't get it": one plain line per reason a guest did not get a
 * Blast, in the wording Seth approved on 14 Dec 2026. Pure, dependency-free.
 *
 * Host-triggerable codes get their own line; every provider or system code
 * gets the one "our side" line. A code is never shown on screen. The drift
 * test (__tests__/issue_4892_not_delivered_copy.implementor.test.ts) reads the
 * send code and fails when it writes a reason that is in neither list.
 */

/** Approved lines, keyed by the stored failure_reason. */
export const NOT_DELIVERED_REASON_COPY: Readonly<Record<string, string>> = {
  // Only on texts sent before #4892: an unknown local time no longer holds a text.
  unknown_timezone:
    "We couldn't work out this guest's local time, so we held the text to respect quiet hours.",
  quiet_hours_unreachable: "Their local quiet hours didn't open in time.",
  sms_unpriced_country: "We can't text numbers in their country yet.",
  invalid_recipient: "Their phone number doesn't look right.",
  country_unresolved: "Their phone number doesn't look right.",
  recipient_opted_out: "They've turned off texts from you.",
  // #4962: a gradual send reached this guest after the event had started.
  paced_past_event: "The event had already started, so this email wasn't sent.",
  no_device: "They don't have the Mingla app, so push couldn't reach them.",
  can_send_denied: "They've muted notifications from you.",
  "resend_bounce:MailboxFull": "Their inbox is full. Email didn't land.",
  bounced: "Their email address bounced.",
};

/** Any other email bounce kind (resend_bounce:General, …). */
export const NOT_DELIVERED_BOUNCE_LINE = "Their email address bounced.";

/** Provider and system codes: not the guest, not the host. */
export const NOT_DELIVERED_OUR_SIDE_LINE =
  "Something went wrong on our side. We didn't charge you for it.";

/**
 * Codes the send can write that are Mingla's or the provider's, not something
 * the host or guest did. They all read as {@link NOT_DELIVERED_OUR_SIDE_LINE}.
 * `resend_<status>:…` email errors are matched by prefix below.
 */
export const NOT_DELIVERED_SYSTEM_CODES: readonly string[] = [
  "interrupted_send_unconfirmed",
  "sms_rate_book_unavailable",
  "sms_unknown_error",
  "provider_unavailable",
  "provider_protocol_error",
  "provider_config_missing",
  "provider_kill_switch_off",
  "provider_failed",
  "marketing_sender_mismatch",
  "twilio_env_missing",
  "termii_env_missing",
  "ng_operator_embargo",
  "quiet_hours_deferred",
  "resend_network_unknown",
  "resend_success_response_invalid",
  "resend_unknown_error",
  // #4962: the send-time list check could not be read; the email waits and is retried.
  "suppression_check_failed",
  // #4931: Mingla's own alert settings could not be read; the push waits in the queue and is tried again.
  "alert_settings_unavailable",
];

/** Someone the host only knows as a follower: no name, and never a reason. */
export const WIDER_AUDIENCE_NAME = "Someone from your wider audience";
export const WIDER_AUDIENCE_NOTE = "No reason shown for people you only know as followers.";
/** One of the brand's own people whose name is not on record. */
export const UNNAMED_GUEST_NAME = "A guest";

/** The section title: "Didn't get it · 2". */
export function notDeliveredTitle(count: number): string {
  return `Didn't get it · ${count}`;
}

/** The line a host reads for one stored reason. Never the code itself. */
export function notDeliveredReasonLine(code: string | null | undefined): string {
  if (typeof code !== "string" || code.length === 0) return NOT_DELIVERED_OUR_SIDE_LINE;
  const exact = NOT_DELIVERED_REASON_COPY[code];
  if (exact !== undefined) return exact;
  if (code.startsWith("resend_bounce:")) return NOT_DELIVERED_BOUNCE_LINE;
  return NOT_DELIVERED_OUR_SIDE_LINE;
}
