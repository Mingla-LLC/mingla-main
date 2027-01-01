// META-ORCH-1161 Sub-A — notify-dispatch v2 core (the {category_key,...} contract).
//
// Simultaneous-send model (DEC-185): write the in-app delivery ALWAYS, then for
// EACH channel in category.default_channels, if can_send() passes, fire the
// adapter — ALL channels fire simultaneously (NO push-first/SMS-fallback
// waterfall). Each attempt writes a notification_deliveries row.
//
// This module is imported by notify-dispatch/index.ts (the v2 branch). The legacy
// dispatchNotification/type path in index.ts is left BYTE-IDENTICAL.

import { pushAdapter } from "./adapters/pushAdapter.ts";
import { emailAdapter } from "./adapters/emailAdapter.ts";
// #1537 — the adapter owns provider SELECTION, so it also owns provider
// REPORTING. `smsProviderForDestination` is the same derivation `send()` runs,
// exposed for the ledger rows written when no send is attempted.
import {
  smsAdapter,
  smsProviderForDestination,
} from "./adapters/smsAdapter.ts";
import { renderCategoryMessage } from "./notifyTemplates.ts";
import { venueMembershipRenewalSms } from "./email/templates/venueMembershipEmails.ts";
import { tillReceiptSms } from "./email/tillReceiptEmail.ts";
import type { RenderedMessage } from "./notifyTemplates.ts";
import {
  type PersistedOfferingPushV1,
  validatePersistedOfferingPushV1,
} from "./offeringInviteQuote.ts";
import { notificationSafeError } from "./notificationSafeError.ts";
// #1529 — the single source of truth for E.164 → ISO-2, replacing the
// two-country ternary that used to sit at the RSVP SMS call site below.
import { countryFromE164 } from "./e164Country.ts";
// #3988 — support and product alerts for Mingla teammates.
import {
  isIssue3988AlertCategory,
  issue3988DeepLinkValid,
  issue3988EmailCta,
  issue3988ProviderSafeKeys,
  issue3988PushAllowed,
  ISSUE_3988_ALERT_CATEGORIES,
  ISSUE_3988_EMAIL_CATEGORIES,
} from "./issue3988SupportAlerts.ts";
// #4111 — customer enquiry notifications (team + Explorer guest).
import {
  isIssue4111EnquiryCategory,
  issue4111DeepLinkValid,
  issue4111EmailCta,
  issue4111ProviderSafeKeys,
  issue4111PushThreadId,
  ISSUE_4111_EMAIL_CATEGORIES,
  ISSUE_4111_ENQUIRY_CATEGORIES,
} from "./issue4111EnquiryNotifications.ts";
// #4382 — customer-facing support notifications (Host + Explorer).
import {
  isIssue4382SupportCategory,
  issue4382DeepLinkValid,
  issue4382EmailCta,
  issue4382ProviderSafeKeys,
  ISSUE_4382_EMAIL_CATEGORIES,
  ISSUE_4382_SUPPORT_CATEGORIES,
} from "./issue4382SupportNotifications.ts";
// #3682 wave 3 — the brand invite email's button and manage note.
import { brandReachEmailCta } from "./brandReachMessages.ts";
import {
  brandFormDeepLinkValid,
  brandFormEmailCta,
  brandFormProviderSafeKeys,
  isBrandFormCategory,
} from "./brandFormNotify.ts";
// #4255 W4 — Mingla team pushes to the Host app (chat, mentions, decisions).
import {
  isTeamNotifyCategory,
  teamDeepLinkValid,
  teamInAppSuppressed,
  teamProviderSafeKeys,
} from "./teamNotifications.ts";
import {
  isStaffMomentCategory,
  STAFF_MOMENT_CATEGORIES,
  staffMomentDeepLinkValid,
  staffMomentProviderSafeKeys,
} from "./staffMomentNotify.ts";
// #4383: where an Admin push may open (the one destination table).
import {
  ADMIN_PUSH_CATEGORIES,
  adminPushDeepLinkValid,
  adminPushEmailCta,
  CUSTOM_ALERT_CATEGORIES,
  customAlertDeepLinkValid,
  lockScreenText,
} from "./adminPushDestinations.ts";
// #4931 wave 3 — grouped team notices: ids-only push data and one thread.
import {
  hostSpellProviderSafeKeys,
  hostSpellThreadId,
  isHostSpellCategory,
} from "./hostSpellNotify.ts";
// #4931 — the new host moments: ids-only push data, filed under their brand.
import { HOST_MOMENT_SAFE_KEYS, hostMomentBrand, isHostMoment } from "./hostMoments.ts";

// #5022: loyalty messages, written by the database and queued once.
import {
  isLoyaltyCategory,
  LOYALTY_CATEGORIES,
  LOYALTY_EMAIL_REFUSED,
  LOYALTY_PROMO_CATEGORY,
  LOYALTY_SAFE_KEYS,
  LOYALTY_SENDING_KEYS,
  loyaltyDeepLinkValid,
  loyaltyEmailCta,
  loyaltyPromoEmail,
} from "./loyaltyMessages.ts";

import { resolveOneSignalApp } from "./push-utils.ts";
import { type InboxClient, type InboxRow, saveInboxRow } from "./push/inboxRow.ts";
import type { LaterMessage } from "./push/sendLater.ts";
import type { SaidWords } from "./push/words.ts";

// Minimal subset of the supabase-js client surface the v2 core uses, so the core
// is unit-testable with a fake client.
export interface MinimalClient {
  from(table: string): {
    select: (cols: string, opts?: unknown) => {
      eq: (col: string, val: unknown) => {
        maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
        single?: () => Promise<{ data: unknown; error: unknown }>;
      };
    };
    insert: (row: Record<string, unknown>) => {
      select?: (
        cols: string,
      ) => { single: () => Promise<{ data: unknown; error: unknown }> };
    } & Promise<{ data: unknown; error: unknown }>;
    update?: (row: Record<string, unknown>) => {
      eq: (col: string, val: unknown) => {
        eq: (
          col: string,
          val: unknown,
        ) => Promise<{ data: unknown; error: unknown }>;
      };
    };
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: unknown }>;
}

export interface DispatchV2Input {
  /** #4931: when the outbox row was made. */
  queued_at?: string | null;
  user_id?: string | null;
  contact?: string | null; // E.164 or email (anon/guest path)
  category_key: string;
  /** #4931: the brand this notice is about. It goes on the push so a tap opens the right brand. */
  brand_id?: string | null;
  payload: Record<string, unknown>;
  idempotency_key: string;
  country_code?: string | null;
  /** Canonical app destination. Required and allowlisted for #3720 Host types. */
  deep_link?: string | null;
  requested_channel?: "inapp" | "push" | "email" | "sms" | null;
  /** #4931: a caller that asks for one channel picks another when it fails. This one does not, so it may wait in the queue. */
  may_wait?: boolean;
  persisted_offering_push?: PersistedOfferingPushV1;
  offering_attempt_id?: string;
  internal_provider_claim_key?: string;
  onesignal_idempotency_key?: string;
  /**
   * #3392 — a button for the EMAIL channel only. Set solely by notify-dispatch
   * after it validated a service-role caller's link. It is never copied into
   * the payload, the inbox row, push data or the delivery ledger: the venue
   * booking manage link it carries is a credential.
   */
  email_cta?: EmailCtaInput;
  /**
   * #4490 Explorer W2 — the member's web pay link for a membership renewal
   * TEXT ("Pay here: {link}", spec 06 §6). Set solely by notify-dispatch after
   * it validated a service-role caller's member link. Like email_cta it is
   * never copied into the payload, the inbox row, push data or the delivery
   * ledger: the link carries the member token.
   */
  venue_sms_pay_url?: string;
  /**
   * #4490 spec 08 O1 (T20) — the private Till receipt link, set solely by
   * notify-dispatch after it validated a service-role caller's link for the
   * same payment. Like email_cta it is never copied into the payload, the
   * inbox row, push data or the delivery ledger: the link carries a token.
   */
  till_receipt_url?: string;
  /** #5022: signs the unsubscribe link of a promotion's email. Only from the queue's reader, and like the links above never stored. */
  unsubscribe_token?: string;
}

export interface EmailCtaInput {
  label: string;
  url: string;
  /** A paragraph appended to the email body, above the button. */
  note: string;
  /** #4490 Explorer W1: the web link under "Open in Mingla". */
  secondary?: { label: string; url: string };
}

// #4063 — the only category payload fields allowed to leave Mingla for the
// consumer push provider. Routing metadata (deepLink/type/notificationId) is
// attached separately after this filter runs.
const CONSUMER_PROVIDER_SAFE_KEYS: Readonly<Record<string, readonly string[]>> =
  {
    buyer_reservation_confirmed: ["reservation_id", "event_id", "venue_id"],
    buyer_reservation_changed: ["reservation_id", "event_id", "venue_id"],
    buyer_reservation_cancelled: [
      "reservation_id",
      "event_id",
      "venue_id",
      "refund_record_id",
    ],
    buyer_reservation_reminder: ["reservation_id", "event_id", "venue_id"],
    buyer_event_reminder: ["order_id", "event_id", "event_date_id"],
    buyer_purchase_confirmation: ["order_id", "event_id", "event_date_id"],
    buyer_refund_issued: [
      "order_id",
      "event_id",
      "reservation_id",
      "refund_record_id",
    ],
    buyer_order_cancelled: ["order_id", "event_id", "refund_record_id"],
    buyer_refund_failed: ["order_id", "event_id", "refund_record_id"],
    buyer_contribution_receipt: ["contribution_id", "event_id"],
    buyer_event_updated: ["order_id", "event_id", "event_date_id"],
    buyer_venue_order_receipt: ["venue_order_id", "venue_id"],
    buyer_door_receipt: ["order_id", "event_id"],
    // #4490 spec 08 O1 — Till receipts: opaque ids only (no token, no contact).
    buyer_till_receipt: ["till_payment_id", "venue_id"],
    // #5022: a venue's card refund, on a check or a phone order, that did not go through.
    buyer_till_refund_failed: ["till_payment_id", "venue_order_id", "venue_id"],
    // #4490 spec 08 O5 (T16): a guest's line sold out after they paid.
    buyer_venue_order_sold_out: ["venue_order_id", "venue_id"],
    buyer_ticket_sent: ["ticket_id", "event_id"],
    // #3281 3e: the host's meeting point words never leave Mingla in a push.
    buyer_meeting_point_sent: ["order_id", "event_id"],
    rsvp_acknowledgement: ["rsvp_id", "event_id", "guest_id"],
    rsvp_pass: ["rsvp_id", "event_id", "guest_id"],
    rsvp_event_updated: ["rsvp_id", "event_id", "guest_id"],
    rsvp_waitlist_promoted: ["rsvp_id", "event_id", "guest_id"],
    rsvp_approved: ["rsvp_id", "event_id", "guest_id"],
    rsvp_denied: ["rsvp_id", "event_id", "guest_id"],
    rsvp_removed: ["rsvp_id", "event_id", "guest_id"],
    stay_request_received: ["stay_group_id", "venue_id"],
    stay_request_action_needed: ["stay_group_id", "venue_id"],
    stay_payment_required: ["stay_group_id", "venue_id"],
    stay_request_declined: ["stay_group_id", "venue_id"],
    stay_reservation_confirmed: ["stay_group_id", "venue_id"],
    stay_reservation_cancelled: [
      "stay_group_id",
      "venue_id",
      "refund_record_id",
    ],
    stay_refund_state: ["stay_group_id", "venue_id", "refund_record_id"],
    stay_reconciliation_attention: ["stay_group_id", "venue_id"],
    stay_reservation_reminder: ["stay_group_id", "venue_id"],
    // #4490 — venue bookings (entry passes): opaque ids only; the private
    // booking link never enters a push payload.
    venue_booking_confirmed: ["venue_group_id", "venue_id"],
    venue_booking_cancelled: ["venue_group_id", "venue_id"],
    venue_refund_state: ["venue_group_id", "venue_id"],
    venue_balance_due: ["venue_group_id", "venue_id"],
    venue_balance_overdue: ["venue_group_id", "venue_id"],
    venue_booking_changed: ["venue_group_id", "venue_id"],
    venue_balance_paid: ["venue_group_id", "venue_id"],
    venue_request_received: ["venue_group_id", "venue_id"],
    venue_request_action_needed: ["venue_group_id", "venue_id"],
    venue_payment_required: ["venue_group_id", "venue_id"],
    venue_hold_expiring: ["venue_group_id", "venue_id"],
    venue_request_declined: ["venue_group_id", "venue_id"],
    venue_request_expired: ["venue_group_id", "venue_id"],
    // #4490 Explorer W2 — visit reminders: opaque ids only.
    venue_visit_reminder: ["venue_group_id", "venue_id"],
    // #4490 P5 — guest waitlist: opaque ids only (no token, no contact).
    venue_waitlist_joined: ["waitlist_id", "venue_id"],
    venue_table_opened: ["waitlist_id", "venue_id"],
    venue_waitlist_ready: ["waitlist_id", "venue_id"],
    // #4490 P6 — members: opaque ids only (no token, no contact).
    venue_membership_renewal: ["subscription_id", "venue_id"],
    venue_membership_lapsed: ["subscription_id", "venue_id"],
    venue_membership_paid: ["subscription_id", "venue_id"],
    venue_membership_ended: ["subscription_id", "venue_id"],
    // #3682 wave 2 — Explorer routes these to the brand / offering page from
    // the public slugs; the receive reason is not personal data.
    // #4962 — the wider-circle link and the brand's own event title, so the
    // row keeps its specific reason line (no person, contact or graph detail).
    brand_offering_invite: ["brand_slug", "event_slug", "reason", "circle_reason", "circle_event_title"],
    brand_campaign_push: [
      "brand_slug",
      "event_slug",
      "reason",
      "campaign_id",
      "circle_reason",
      "circle_event_title",
    ],
  };

// #3281 3e — payload fields that only the email may carry. The host's own words
// for a booking (the meeting point) go in the email; the inbox row, the push and
// the text name the booking and link to it, never the words themselves.
const EMAIL_ONLY_PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
  buyer_meeting_point_sent: ["meeting_point"],
};

/** The payload an inbox (in-app) row may store for this category. */
export function inboxSafePayload(
  category: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  // `words` is only how the sentence was made. The row keeps the sentence.
  const drop = ["words", ...(EMAIL_ONLY_PAYLOAD_KEYS[category] ?? []), ...(isLoyaltyCategory(category) ? LOYALTY_SENDING_KEYS : [])];
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => !drop.includes(key)),
  );
}

// #3392 — the email body and button for a send that carries `email_cta`.
function emailContent(
  rendered: RenderedMessage,
  emailCta: EmailCtaInput | undefined,
): {
  title: string;
  body: string;
  cta?: { label: string; url: string };
  secondaryCta?: { label: string; url: string };
} {
  if (!emailCta) {
    return { title: rendered.email.subject, body: rendered.email.body };
  }
  return {
    title: rendered.email.subject,
    body: emailCta.note ? `${rendered.email.body}\n\n${emailCta.note}` : rendered.email.body,
    cta: { label: emailCta.label, url: emailCta.url },
    ...(emailCta.secondary ? { secondaryCta: emailCta.secondary } : {}),
  };
}

/** Everything an email needs but its address, or null for a promotion nobody could unsubscribe from. */
function emailParts(input: DispatchV2Input, rendered: RenderedMessage, cta: EmailCtaInput | undefined) {
  if (input.category_key !== LOYALTY_PROMO_CATEGORY) return emailContent(rendered, cta);
  if (!input.unsubscribe_token) return null;
  const { subject, body } = rendered.email;
  return { title: subject, body, ...loyaltyPromoEmail(subject, body, input.unsubscribe_token) };
}
const NO_UNSUBSCRIBE_LINK = { ok: false, status: "failed", providerMessageId: null, error: "unsubscribe_link_unavailable" } as const;

/** #5022: a loyalty message goes only the ways it was written for. */
const loyaltyChannelOff = (input: DispatchV2Input, channel: string): boolean =>
  isLoyaltyCategory(input.category_key) &&
  (channel === "email" && input.payload.also_email !== true || channel === "push" && input.payload.push !== true);

export interface CategoryRow {
  key: string;
  is_transactional: boolean;
  urgency: string;
  default_channels: string[];
  active: boolean;
}

export interface DispatchV2Result {
  success: boolean;
  duplicate?: boolean;
  notificationId?: string | null;
  deliveries?: Array<
    {
      channel: string;
      status: string;
      providerMessageId: string | null;
      segments?: number;
      /** #4931: true when it was not even tried, because nobody could say whether it may go. */
      untried?: true;
    }
  >;
  reason?: string;
}

// ===========================================================================
// #1537 — `sms` IS DELIBERATELY ABSENT FROM THIS MAP. DO NOT ADD IT BACK.
// ===========================================================================
// This map used to carry `sms: "twilio"`, and that value was stamped into
// `notification_deliveries.provider` at every SMS call site REGARDLESS of which
// provider handled the send. Nigeria routes to Termii, so every Nigerian text
// was logged as Twilio and the ledger held zero `termii` rows — SMS delivery in
// the one market about to be switched on was unauditable, and the #1529 SC-11
// kill-switch probe could only be established by elimination because its row
// claimed the wrong provider.
//
// The remaining three channels are single-provider TODAY, so their constants
// are still true. They are NOT derived, which is the same latent shape — if
// push or email ever gains a second provider, that adapter must report its own
// identity the way `smsAdapter` now does, and this map must lose that key too.
// Channels are looked up through `providerForChannel` below, never directly, so
// an SMS lookup here cannot silently resolve to `undefined`.
const CHANNEL_PROVIDER: Record<string, string> = {
  push: "onesignal",
  email: "resend",
  inapp: "inapp",
};

// #1537 — provider attribution for ledger rows written on paths where no
// adapter ran: a `can_send` denial, and the no-contact skip. SMS delegates to
// the ADAPTER's own derivation rather than re-deriving the country here — a
// second country→provider mapping in this file is exactly the split-brain the
// fix removes, and the adapter is the single owner of provider selection. When
// the destination is missing or unroutable the answer is null, not a guess.
function providerForChannel(
  channel: string,
  contact: string | null | undefined,
): string | null {
  if (channel === "sms") return smsProviderForDestination(contact);
  return CHANNEL_PROVIDER[channel] ?? null;
}

const isEmail = (c: string | null | undefined): boolean =>
  !!c && c.includes("@");
const isPhone = (c: string | null | undefined): boolean =>
  !!c && c.startsWith("+");

type ChannelClaim = {
  outcome: "claimed" | "terminal" | "in_flight";
  deliveryId: string;
  status: string;
  providerMessageId: string | null;
  legacyFallback?: { notificationId: string; channel: string };
};

/** A reply to a Community post. #4931: the two newer kinds also push. */
const COMMUNITY_REPLY_CATEGORIES = new Set([
  "business.community_reply",
  "business.community_new_reply",
  "business.community_answer",
]);

function validDeepLink(
  category: string,
  deepLink: string | null | undefined,
  payload: Record<string, unknown> = {},
): boolean {
  if (isIssue3988AlertCategory(category)) {
    return issue3988DeepLinkValid(category, deepLink, payload);
  }
  if (isIssue4111EnquiryCategory(category)) {
    return issue4111DeepLinkValid(category, deepLink, payload);
  }
  if (isIssue4382SupportCategory(category)) {
    return issue4382DeepLinkValid(category, deepLink, payload);
  }
  // #4514 wave 4: a request carries no deep link yet; the held notice opens the form.
  if (isBrandFormCategory(category)) {
    return brandFormDeepLinkValid(category, deepLink, payload);
  }
  if (category === "business.community_roadmap_updated") {
    return deepLink === "mingla-business://community/roadmap";
  }
  // #4383: an Admin push opens only a screen in the destination table; any
  // other link is refused, never silently rewritten.
  if (ADMIN_PUSH_CATEGORIES.has(category)) {
    return adminPushDeepLinkValid(category, deepLink);
  }
  if (CUSTOM_ALERT_CATEGORIES.has(category)) {
    return customAlertDeepLinkValid(category, deepLink);
  }
  if (category === "business.community_announcement") {
    const id = deepLink?.replace(
      "mingla-business://community/announcement/",
      "",
    );
    return !!id && UUID.test(id) &&
      deepLink === `mingla-business://community/announcement/${id}`;
  }
  if (COMMUNITY_REPLY_CATEGORIES.has(category)) {
    const id = deepLink?.replace("mingla-business://community/post/", "");
    return !!id && UUID.test(id) &&
      deepLink === `mingla-business://community/post/${id}`;
  }
  if (category === "business.support_new_ticket") {
    const id = deepLink?.replace("mingla-business://support/", "");
    return !!id && UUID.test(id) &&
      deepLink === `mingla-business://support/${id}`;
  }
  if (category === "business.brand_group_message") {
    const id = deepLink?.replace("mingla-business://messages/", "");
    return !!id && UUID.test(id) &&
      deepLink === `mingla-business://messages/${id}`;
  }
  // #4255 W4: team pushes open only mingla-business://team/<thread> or
  // mingla-business://team/mention/<id>, naming the payload's own id.
  if (isTeamNotifyCategory(category)) {
    return teamDeepLinkValid(category, deepLink, payload);
  }
  if (isStaffMomentCategory(category)) {
    return staffMomentDeepLinkValid(deepLink, payload);
  }
  if (isLoyaltyCategory(category)) {
    return loyaltyDeepLinkValid(category, deepLink, payload);
  }
  return true;
}

const RSVP_PUSH_IDS = [
  "rsvp_id", "rsvpId", "event_id", "eventId", "guest_id", "guestId", "brand_id", "brandId",
  "order_id", "orderId",
];

function pickIds(payload: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => typeof payload[key] === "string").map((key) => [key, payload[key]]),
  );
}

/** #4931 wave 3: `{ threadId }` for a grouped team notice, else nothing. */
function hostSpellThread(
  category: string,
  payload: Record<string, unknown>,
): { threadId?: string } {
  const threadId = hostSpellThreadId(category, payload);
  return threadId === null ? {} : { threadId };
}

export function providerSafePayload(
  category: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const pick = (keys: string[]): Record<string, unknown> =>
    Object.fromEntries(
      keys
        .filter((key) => payload[key] !== undefined)
        .map((key) => [key, payload[key]]),
    );
  if (category === "discover_city_plans_live") {
    return pick(["city_key", "deep_link"]);
  }
  if (category === "business.community_announcement") {
    return pick(["campaign_id", "announcement_id"]);
  }
  if (COMMUNITY_REPLY_CATEGORIES.has(category)) {
    return pick(["post_id", "comment_id"]);
  }
  if (category === "business.community_roadmap_updated") {
    return pick(["campaign_id"]);
  }
  // #4383: the typed title and body never go into the provider's data bag.
  if (ADMIN_PUSH_CATEGORIES.has(category)) {
    return pick(["campaign_id", "push_id"]);
  }
  if (CUSTOM_ALERT_CATEGORIES.has(category)) {
    return pick(["alert_id", "eventId", "brandId"]);
  }
  if (category === "business.support_new_ticket") {
    return pick(["ticket_id"]);
  }
  if (category === "business.brand_group_message") {
    return pick(["message_id", "conversation_id", "brand_id", "mentioned"]);
  }
  if (category === "admin.team_mention") {
    return pick(["mention_id", "source_kind", "source_id"]);
  }
  // #4255 W4: ids only; names, chat titles and words stay with Mingla.
  if (isTeamNotifyCategory(category)) {
    return pick(teamProviderSafeKeys());
  }
  if (isStaffMomentCategory(category)) {
    return pick(staffMomentProviderSafeKeys());
  }
  if (isLoyaltyCategory(category)) {
    return pick(LOYALTY_SAFE_KEYS);
  }
  // #4931 wave 3: ids only; first names and message previews stay with Mingla.
  if (isHostSpellCategory(category)) {
    return pick(hostSpellProviderSafeKeys());
  }
  // #4931: ids only.
  if (isHostMoment(category)) {
    return pick(HOST_MOMENT_SAFE_KEYS);
  }
  if (isIssue3988AlertCategory(category)) {
    return pick(issue3988ProviderSafeKeys(category));
  }
  if (isIssue4111EnquiryCategory(category)) {
    return pick(issue4111ProviderSafeKeys());
  }
  if (isIssue4382SupportCategory(category)) {
    return pick(issue4382ProviderSafeKeys());
  }
  // #4514 wave 4: ids only; the personal form link never reaches the provider.
  if (isBrandFormCategory(category)) {
    return pick(brandFormProviderSafeKeys(category));
  }
  // #4063 — consumer purchase, RSVP, and Stay payloads contain the contact and
  // message-rendering facts needed by email/SMS. None of those facts belong in
  // a third-party push provider's data bag. The mobile app routes these pushes
  // with the separately-added deepLink/type/notificationId fields, so only
  // opaque entity identifiers are retained here. Keep this list explicit:
  // newly introduced categories under these prefixes fail closed to `{}` until
  // their provider-safe contract is reviewed.
  const safeKeys = CONSUMER_PROVIDER_SAFE_KEYS[category];
  if (safeKeys) return pick([...safeKeys]);
  if (
    category.startsWith("buyer_") || category.startsWith("rsvp_") ||
    category.startsWith("stay_")
  ) {
    return {};
  }
  return payload;
}

const ISSUE_3720_CATEGORIES = new Set([
  "business.community_announcement",
  "business.community_reply",
  "business.community_roadmap_updated",
  "business.support_new_ticket",
  "business.brand_group_message",
  "admin.team_mention",
  // #4383: durable per-channel delivery rows feed the Push screen's counts.
  ...ADMIN_PUSH_CATEGORIES,
  ...CUSTOM_ALERT_CATEGORIES,
  ...ISSUE_3988_ALERT_CATEGORIES,
  ...ISSUE_4111_ENQUIRY_CATEGORIES,
  ...ISSUE_4382_SUPPORT_CATEGORIES,
  ...STAFF_MOMENT_CATEGORIES,
  ...LOYALTY_CATEGORIES,
]);
const SAFE_DENIAL_REASONS = new Set([
  "category_inactive",
  "channel_inactive",
  "preference_off",
  "complaint",
  "hard_bounce",
  "legal_suppression",
  "policy_denied",
]);

export async function issue3720DenialReason(
  client: MinimalClient,
  input: Pick<DispatchV2Input, "user_id" | "category_key">,
  channel: string,
  contact: string | null,
): Promise<string> {
  if (!ISSUE_3720_CATEGORIES.has(input.category_key)) {
    return "can_send_denied";
  }
  try {
    const { data, error } = await client.rpc(
      "issue_3720_notification_denial_reason",
      {
        p_user_id: input.user_id ?? null,
        p_category_key: input.category_key,
        p_channel: channel,
        p_contact: contact,
      },
    );
    return !error && typeof data === "string" && SAFE_DENIAL_REASONS.has(data)
      ? data
      : "policy_denied";
  } catch {
    return "policy_denied";
  }
}

async function claimChannel(
  client: MinimalClient,
  notificationId: string,
  channel: string,
): Promise<ChannelClaim> {
  const { data, error } = await client.rpc(
    "issue_3720_claim_notification_channel",
    { p_notification_id: notificationId, p_channel: channel },
  );
  // Lightweight pre-#3720 fake clients return a clean null for unknown RPCs.
  // Preserve their existing delivery-insert contract; a real database RPC
  // failure always carries `error` and must fail closed.
  if (!error && data == null) {
    return {
      outcome: "claimed",
      deliveryId: "",
      status: "queued",
      providerMessageId: null,
      legacyFallback: { notificationId, channel },
    };
  }
  if (error || !data || typeof data !== "object") {
    throw new Error("delivery_claim_unavailable");
  }
  const claim = data as Record<string, unknown>;
  if (
    !["claimed", "terminal", "in_flight"].includes(String(claim.outcome)) ||
    typeof claim.deliveryId !== "string" || typeof claim.status !== "string"
  ) {
    throw new Error("delivery_claim_invalid");
  }
  return {
    outcome: claim.outcome as ChannelClaim["outcome"],
    deliveryId: claim.deliveryId,
    status: claim.status,
    providerMessageId: typeof claim.providerMessageId === "string"
      ? claim.providerMessageId
      : null,
  };
}

async function completeChannel(
  client: MinimalClient,
  claim: ChannelClaim,
  status: string,
  provider: string | null,
  providerMessageId: string | null,
  failedReason: string | null,
  segments?: number,
  legacyRejectedContact?: string | null,
): Promise<void> {
  if (claim.legacyFallback) {
    await writeDelivery(
      client,
      claim.legacyFallback.notificationId,
      claim.legacyFallback.channel,
      status,
      provider,
      failedReason,
      providerMessageId,
      segments,
      legacyRejectedContact,
    );
    return;
  }
  const { data, error } = await client.rpc(
    "issue_3720_complete_notification_channel",
    {
      p_delivery_id: claim.deliveryId,
      p_status: status,
      p_provider: provider,
      p_provider_message_id: providerMessageId,
      p_failed_reason: failedReason,
      p_segments: segments ?? null,
    },
  );
  if (error || data !== true) {
    throw new Error("delivery_completion_unavailable");
  }
}

/** The whole message waits, its email and text with it, so each goes once and from one place. */
function laterV2(input: DispatchV2Input, userId: string): LaterMessage | "caller" {
  // An email or text asked for by itself has gone: only the bell row is left, and it needs no address or button.
  const bellOnly = input.requested_channel === "email" || input.requested_channel === "sms";
  // From the queue already, or a caller that turns to another channel.
  if (input.queued_at || (input.requested_channel && !input.may_wait && !bellOnly)) return "caller";
  // A private button cannot be stored. Only the queue's own reader makes these today.
  if (!bellOnly && (input.email_cta || input.venue_sms_pay_url || input.till_receipt_url)) return "caller";
  return {
    userId,
    brandId: input.brand_id,
    contact: bellOnly ? null : input.contact,
    key: input.idempotency_key,
    // One key for an invitation's email and its push: the push takes the place of the bell row alone.
    newest: input.requested_channel === "push",
    message: {
      category_key: input.category_key,
      user_id: userId,
      brand_id: input.brand_id ?? null,
      payload: input.payload,
      idempotency_key: input.idempotency_key,
      country_code: input.country_code ?? null,
      deep_link: input.deep_link ?? null,
      requested_channel: bellOnly ? "inapp" : input.requested_channel ?? null,
    },
  };
}

export async function dispatchV2(
  client: MinimalClient,
  input: DispatchV2Input,
): Promise<DispatchV2Result> {
  if (input.persisted_offering_push !== undefined) {
    return await dispatchPersistedOfferingPush(client, input);
  }
  // 1. Load + assert category active.
  const { data: catData } = await client
    .from("notification_categories")
    .select("*")
    .eq("key", input.category_key)
    .maybeSingle();
  const cat = catData as CategoryRow | null;
  if (!cat || cat.active !== true) {
    return { success: false, reason: "category_inactive_or_missing" };
  }

  if (!validDeepLink(input.category_key, input.deep_link, input.payload)) {
    return { success: false, reason: "deep_link_invalid" };
  }

  // 2. Render the per-category copy (push title/body, email, sms).
  const rendered: RenderedMessage = renderCategoryMessage(
    input.category_key,
    input.payload,
  );
  // The push gets ids only; the row keeps the fuller payload as well. Both open the same link.
  const pushData = {
    ...(input.brand_id ? { brandId: input.brand_id } : {}),
    ...providerSafePayload(input.category_key, input.payload),
    category_key: input.category_key,
    type: input.category_key,
    ...(input.deep_link ? { deepLink: input.deep_link } : {}),
  };
  // #4255 W4: a team mention lives in the Mingla team Mentions tab, not
  // the Host app bell.
  const inappSuppressed = teamInAppSuppressed(input.category_key, input.payload) ||
    isStaffMomentCategory(input.category_key);

  // 3. Idempotent insert into notifications (the inbox). Reuse the existing
  //    23505 UNIQUE(idempotency_key) path. Only when we have a user_id (the
  //    inbox is keyed on user_id NOT NULL).
  let notificationId: string | null = null;
  let duplicate = false;
  let shown: Extract<InboxRow, { ok: true }>;
  let sentNow: Deliveries = [];
  if (input.user_id) {
    const saved = await saveInboxRow(client as unknown as InboxClient, {
      userId: input.user_id,
      kind: input.category_key,
      ...rendered.push,
      happenedAt: input.queued_at,
      ...(CUSTOM_ALERT_CATEGORIES.has(input.category_key) ? { sound: input.payload.sound } : {}),
      data: pushData,
      keep: inboxSafePayload(input.category_key, input.payload),
      key: input.idempotency_key,
      brandId: input.brand_id ?? hostMomentBrand(input.category_key, input.payload).brand_id,
      suppressed: inappSuppressed,
      later: laterV2(input, input.user_id),
      meanwhile: async () => {
        sentNow = await emailAndTextNow(client, input, cat, rendered);
      },
    });
    if (!saved.ok && saved.reason === "queued") {
      return { success: true, reason: "queued", notificationId: null, deliveries: sentNow };
    }
    // The alert is off: no bell row and no push. The email and the text have their own switches.
    if (!saved.ok && saved.reason === "off") {
      const rest = await emailAndTextNow(client, input, cat, rendered);
      const kept = (["inapp", "push"] as const).filter((channel) => cat.default_channels.includes(channel));
      return {
        success: true,
        notificationId: null,
        deliveries: [...kept.map((channel) => ({ channel, status: "suppressed", providerMessageId: null })), ...rest],
      };
    }
    if (!saved.ok) {
      return {
        success: false,
        reason: saved.reason === "collision"
          ? "inbox_idempotency_collision"
          : saved.reason === "private_link"
          ? "private_link"
          : saved.reason === "settings"
          ? "alert_settings_unavailable"
          : "inbox_unavailable",
        ...(sentNow.length > 0 ? { deliveries: sentNow } : {}),
      };
    }
    notificationId = saved.id;
    duplicate = !saved.created;
    shown = saved;
  } else {
    // Anon/guest: no inbox row (notifications.user_id is NOT NULL). Use the
    // idempotency_key against the outbox-side dedupe (already enforced upstream).
    // We still need a notification_id FK for deliveries, so create a synthetic
    // inbox row is NOT possible without a user — record deliveries against a
    // freshly-minted notifications row is impossible; for the thin slice the
    // guest reservation path that lacks a user_id still gets email/SMS but the
    // delivery ledger requires a notification_id. Skip the ledger FK in that
    // edge by returning early after channel sends without deliveries rows.
    return await dispatchAnon(client, input, cat, rendered);
  }

  const nid: string = notificationId;

  // 4. ALWAYS establish the in-app delivery before provider I/O. The claim RPC
  // makes this resumable instead of returning early on a duplicate inbox row.
  const deliveries: Deliveries = [];
  const inappClaim = await claimChannel(client, nid, "inapp");
  // #4255 W4: a suppressed in-app row is recorded as suppressed, not delivered.
  if (inappClaim.outcome === "claimed") {
    await completeChannel(
      client,
      inappClaim,
      inappSuppressed ? "suppressed" : "delivered",
      "inapp",
      null,
      inappSuppressed ? "inapp_in_team_mentions" : null,
    );
    deliveries.push({
      channel: "inapp",
      status: inappSuppressed ? "suppressed" : "delivered",
      providerMessageId: null,
    });
  } else {
    deliveries.push({
      channel: "inapp",
      status: inappClaim.status,
      providerMessageId: inappClaim.providerMessageId,
    });
  }

  const requestedChannels = input.requested_channel
    ? [input.requested_channel]
    : cat.default_channels;
  deliveries.push(...await sendChannels(client, input, rendered, nid, requestedChannels, { ...shown, data: pushData }));

  return { success: true, duplicate, notificationId, deliveries };
}

type Deliveries = NonNullable<DispatchV2Result["deliveries"]>;

// I-4931-UNKNOWN-TEXT-NOT-TWICE (#4931): A text that was handed over without an answer may have gone, and a text has no key that stops a second one. Its delivery stays failed with this reason, and nothing takes it up again: not a later try here, nor issue_3720_claim_notification_channel. An email has such a key, so it is tried again.
const OUTCOME_UNKNOWN = "delivery_ambiguous";

// I-4931-EMAIL-NEVER-WAITS (#4931): Alert settings decide about the bell and the push only. An email or a text goes at once whatever they say, and never twice however often its alert is tried.
/** The email and the text of a message whose bell row and push wait, or are off. */
async function emailAndTextNow(
  client: MinimalClient,
  input: DispatchV2Input,
  cat: CategoryRow,
  rendered: RenderedMessage,
): Promise<Deliveries> {
  const channels = (input.requested_channel ? [input.requested_channel] : cat.default_channels)
    .filter((channel) => channel === "email" || channel === "sms");
  if (!input.contact || channels.length === 0) return [];
  try {
    // Saved by an earlier try: that row remembers what went.
    const { data, error } = await client.from("notifications").select("id").eq("idempotency_key", input.idempotency_key).maybeSingle();
    if (error) throw new Error("saved_row_unreadable");
    const id = (data as { id?: unknown } | null)?.id;
    if (typeof id === "string") return await sendChannels(client, input, rendered, id, channels, null);
    return (await dispatchAnon(client, input, cat, rendered)).deliveries ?? [];
  } catch (error) {
    // Nobody knows whether it went. The queued message keeps its address and settles it later.
    console.error("[notifyV2] email or text not sent now", error instanceof Error ? error.message : "unknown");
    return channels.map((channel) => ({ channel, status: "failed", providerMessageId: null, untried: true }));
  }
}

/** What went before the bell row was saved belongs to that row from now on, so it is not sent again. */
async function adoptEarlier(client: MinimalClient, key: string, nid: string, channel: string): Promise<void> {
  // deno-lint-ignore no-explicit-any
  const change = (to: unknown) => (client as any).from("notification_deliveries").update?.(to)?.eq("idempotency_key", key)?.eq("channel", channel);
  if (channel === "sms") {
    // Whoever was sending it stopped halfway: nobody knows whether it went.
    await change({ status: "failed", failed_reason: OUTCOME_UNKNOWN })?.eq?.("status", "queued")
      ?.lt?.("attempt_at", new Date(Date.now() - 5 * 60_000).toISOString());
  }
  const early = change({ notification_id: nid, contact: null, idempotency_key: null });
  if (typeof early?.is !== "function") return; // small fake clients
  const { error } = await early.is("notification_id", null);
  // Already adopted by a try that ran at the same moment.
  if (error && (error as { code?: unknown }).code !== "23505") throw new Error("earlier_delivery_unavailable");
}

/** Every channel but the bell. Without `shown` there is no push among them. */
async function sendChannels(
  client: MinimalClient,
  input: DispatchV2Input,
  rendered: RenderedMessage,
  nid: string,
  requestedChannels: string[],
  shown: { push: boolean; title: string; body: string; loud?: boolean; data: Record<string, unknown> } | null,
): Promise<Deliveries> {
  const deliveries: Deliveries = [];
  // 5. Simultaneous fan-out: for EACH channel in default_channels (besides
  //    inapp), if can_send passes, fire the adapter. ALL fire — no waterfall.
  const contactEmail = isEmail(input.contact) ? input.contact! : null;
  const contactPhone = isPhone(input.contact) ? input.contact! : null;
  const brandName = String(
    input.payload.brand_name ?? input.payload.brand ?? "Mingla",
  );

  const tasks: Array<Promise<void>> = [];

  // #3988 — the email button for a support or product alert is the Mingla
  // Admin page for the item, derived from the validated link only.
  const emailCta = accountEmailCta(input);
  for (const channel of requestedChannels) {
    if (channel === "inapp") continue;
    // The team keeps this alert in the bell only.
    if (channel === "push" && !shown?.push) {
      deliveries.push({ channel, status: "suppressed", providerMessageId: null });
      continue;
    }
    // #3988 — push for a Host reply or a new product signal is decided per
    // recipient by the producer (payload.push). No push attempt otherwise.
    if (
      channel === "push" &&
      !issue3988PushAllowed(input.category_key, input.payload)
    ) {
      continue;
    }
    // A push the team wrote is emailed only when they said so.
    if (channel === "email" && ADMIN_PUSH_CATEGORIES.has(input.category_key) && input.payload.also_email !== true) {
      continue;
    }
    if (loyaltyChannelOff(input, channel)) continue;
    if (input.contact && (channel === "email" || channel === "sms")) await adoptEarlier(client, input.idempotency_key, nid, channel);
    const claim = await claimChannel(client, nid, channel);
    if (claim.outcome !== "claimed") {
      deliveries.push({
        channel,
        status: claim.status,
        providerMessageId: claim.providerMessageId,
      });
      continue;
    }
    const contactForChannel = channel === "email"
      ? contactEmail
      : channel === "sms"
      ? contactPhone
      : null;

    // can_send gate (the single chokepoint). push/inapp pass with contact=null.
    const { data: allowedData, error: allowedError } = await client.rpc(
      "can_send",
      {
        p_user_id: input.user_id ?? null,
        p_category_key: input.category_key,
        p_channel: channel,
        p_contact: contactForChannel,
      },
    );
    if (allowedError) {
      await completeChannel(
        client,
        claim,
        "failed",
        providerForChannel(channel, contactForChannel),
        null,
        "can_send_unavailable",
      );
      deliveries.push({ channel, status: "failed", providerMessageId: null, untried: true });
      continue;
    }
    const allowed = allowedData === true;
    if (!allowed) {
      const deniedReason = await issue3720DenialReason(
        client,
        input,
        channel,
        contactForChannel,
      );
      await completeChannel(
        client,
        claim,
        "suppressed",
        // #1537 — a policy suppression is attributable to the market that would
        // have carried it: `can_send` was called with this exact contact, so
        // the provider that would have handled it is known.
        providerForChannel(channel, contactForChannel),
        null,
        deniedReason,
      );
      deliveries.push({
        channel,
        status: "suppressed",
        providerMessageId: null,
      });
      continue;
    }

    if (channel === "push" && shown) {
      tasks.push((async () => {
        const r = await pushAdapter.send({
          userId: input.user_id!,
          rowId: nid,
          title: shown.title,
          body: ADMIN_PUSH_CATEGORIES.has(input.category_key) || CUSTOM_ALERT_CATEGORIES.has(input.category_key) ? lockScreenText(shown.body)
            // They asked for no host names on their lock screen. The bell keeps the whole message.
            : isLoyaltyCategory(input.category_key) && input.payload.hide_host_name === true ? String(input.payload.private_body) : shown.body,
          loud: shown.loud,
          data: shown.data,
          routingType: input.category_key,
          ...(input.category_key === "business.brand_group_message" &&
              typeof input.payload.conversation_id === "string"
            ? { threadId: `brand_group:${input.payload.conversation_id}` }
            : {}),
          ...(issue4111PushThreadId(input.category_key, input.payload)
            ? { threadId: issue4111PushThreadId(input.category_key, input.payload) }
            : {}),
          // #4931 wave 3: a busy spell stacks as one thread per chat or listing.
          ...hostSpellThread(input.category_key, input.payload),
          idempotencyKey: nid,
        });
        await completeChannel(
          client,
          claim,
          r.status,
          r.provider ?? CHANNEL_PROVIDER.push,
          r.providerMessageId ?? null,
          r.error ?? null,
        );
        deliveries.push({
          channel: "push",
          status: r.status,
          providerMessageId: r.providerMessageId,
        });
      })());
    } else if (channel === "email" && contactEmail) {
      tasks.push((async () => {
        const parts = emailParts(input, rendered, emailCta);
        const sent = parts === null ? NO_UNSUBSCRIBE_LINK : await emailAdapter.send({
          to: contactEmail,
          ...parts,
          idempotencyKey: `${input.idempotency_key}:email`,
        });
        // #5022: the provider will never take this one, so a loyalty message isn't tried for two days as if the provider were down.
        // Mingla's team is told how many there were (loyalty_messages_watch).
        const r = "refused" in sent && isLoyaltyCategory(input.category_key)
          ? { ...sent, status: "skipped" as const, ...(sent.refused === "never" ? { error: LOYALTY_EMAIL_REFUSED } : {}) }
          : sent;
        await completeChannel(
          client,
          claim,
          r.status,
          CHANNEL_PROVIDER.email,
          r.providerMessageId,
          r.error ?? null,
        );
        deliveries.push({
          channel: "email",
          status: r.status,
          providerMessageId: r.providerMessageId,
        });
      })());
    } else if (channel === "sms" && contactPhone) {
      tasks.push((async () => {
        const r = await smsAdapter.send({
          to: contactPhone,
          brandName,
          // #4490 Explorer W2: a renewal text carries the web pay link.
          message: venueMembershipRenewalSms(
            input.category_key,
            input.payload,
            input.venue_sms_pay_url,
          ) ?? tillReceiptSms(
            input.category_key,
            input.payload,
            input.till_receipt_url,
          ) ?? rendered.sms,
          countryCode: input.country_code,
        });
        await completeChannel(
          client,
          claim,
          r.status,
          // #1537 — the provider the ADAPTER actually used (or, on a
          // kill-switch skip, would have used). Was `CHANNEL_PROVIDER.sms`, a
          // constant `"twilio"` that no send ever consulted.
          r.provider,
          r.providerMessageId,
          r.outcomeUnknown ? OUTCOME_UNKNOWN : r.error ?? null,
          r.segments,
        );
        deliveries.push({
          channel: "sms",
          status: r.status,
          providerMessageId: r.providerMessageId,
          segments: r.segments,
        });
      })());
    } else {
      // Channel allowed but no contact for it — record skipped (no silent drop).
      const missingReason = channel === "email" &&
          (input.category_key === "business.community_announcement" ||
            input.category_key === "business.mingla_update" ||
            input.category_key === "business.support_new_ticket" ||
            ISSUE_3988_EMAIL_CATEGORIES.includes(input.category_key) ||
            ISSUE_4111_EMAIL_CATEGORIES.includes(input.category_key) ||
            ISSUE_4382_EMAIL_CATEGORIES.includes(input.category_key) ||
            isLoyaltyCategory(input.category_key))
        ? "no_confirmed_email"
        : "no_contact";
      await completeChannel(
        client,
        claim,
        "skipped",
        // #1537 — there is no destination for this channel, so for SMS there is
        // no market and no provider. null, not a fabricated "twilio".
        providerForChannel(channel, contactForChannel),
        null,
        missingReason,
        undefined,
        // #1537 — preserve the pre-#3720 audit contract for an authenticated
        // notification handed the wrong kind of recipient (for example, an
        // email address where SMS required a phone number). This value is used
        // only by the legacy insert fallback; #3720's channels never copy an
        // address into their durable delivery rows.
        input.contact ?? null,
      );
      deliveries.push({ channel, status: "skipped", providerMessageId: null });
    }
  }

  await Promise.all(tasks);
  return deliveries;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function recordOfferingPushResult(
  client: MinimalClient,
  attemptId: string,
  outcome: string,
  providerAppId: string | null,
  providerMessageId: string | null,
  safeCode: string | null,
  retryable: boolean,
): Promise<boolean> {
  const { error } = await client.rpc(
    "biz_record_offering_push_dispatch_result",
    {
      p_attempt_id: attemptId,
      p_outcome: outcome,
      p_provider_app_id: providerAppId,
      p_provider_message_id: providerMessageId,
      p_safe_code: safeCode,
      p_retryable: retryable,
    },
  );
  return !error;
}

async function dispatchPersistedOfferingPush(
  client: MinimalClient,
  input: DispatchV2Input,
): Promise<DispatchV2Result> {
  const attemptId = input.offering_attempt_id ?? "";
  const internalKey = input.internal_provider_claim_key ?? "";
  const oneSignalKey = input.onesignal_idempotency_key ?? "";
  const scopeValid = input.category_key === "offering_invitation" &&
    input.requested_channel === "push" && !!input.user_id &&
    UUID.test(attemptId) && oneSignalKey === attemptId &&
    internalKey === `offering:${attemptId}:push:v1` &&
    input.idempotency_key === internalKey;
  const persisted = scopeValid
    ? await validatePersistedOfferingPushV1(input.persisted_offering_push!)
    : null;
  if (!scopeValid || persisted === null) {
    if (UUID.test(attemptId)) {
      const saved = await recordOfferingPushResult(
        client,
        attemptId,
        "definitive_unsent_terminal",
        null,
        null,
        "local_payload_invalid",
        false,
      );
      if (!saved) {
        return { success: false, reason: "push_result_persist_failed" };
      }
    }
    return { success: false, reason: "persisted_push_payload_invalid" };
  }

  const { data: catData, error: categoryError } = await client.from(
    "notification_categories",
  )
    .select("*").eq("key", "offering_invitation").maybeSingle();
  if (categoryError) {
    return { success: false, reason: "category_lookup_unavailable" };
  }
  const category = catData as CategoryRow | null;
  if (!category?.active) {
    const saved = await recordOfferingPushResult(
      client,
      attemptId,
      "suppressed",
      null,
      null,
      "category_inactive",
      false,
    );
    if (!saved) return { success: false, reason: "push_result_persist_failed" };
    return {
      success: true,
      deliveries: [{
        channel: "push",
        status: "suppressed",
        providerMessageId: null,
      }],
    };
  }

  const inbox = await saveInboxRow(client as unknown as InboxClient, {
    userId: input.user_id!,
    kind: "offering_invitation",
    title: persisted.title,
    body: persisted.body,
    data: { event_id: persisted.eventId, category_key: "offering_invitation" },
    key: internalKey,
    // Its attempt row is tried again.
    later: "caller",
  });
  const switchedOff = inbox.ok ? !inbox.push : inbox.reason === "off";
  if (switchedOff) {
    if (!(await recordOfferingPushResult(client, attemptId, "suppressed", null, null, "can_send_denied", false))) {
      return { success: false, reason: "push_result_persist_failed" };
    }
    return {
      success: true,
      ...(inbox.ok ? { notificationId: inbox.id } : {}),
      deliveries: [{ channel: "push", status: "suppressed", providerMessageId: null }],
    };
  }
  if (!inbox.ok) {
    // The row could not be read back, so nothing is known yet: record no result.
    if (inbox.reason === "unread") return { success: false, reason: "inbox_unavailable" };
    const collision = inbox.reason === "collision";
    const reason = collision ? "inbox_idempotency_collision" : "inbox_unavailable";
    const saved = await recordOfferingPushResult(
      client,
      attemptId,
      collision ? "definitive_unsent_terminal" : "definitive_unsent_retryable",
      null,
      null,
      reason,
      !collision,
    );
    if (!saved) return { success: false, reason: "push_result_persist_failed" };
    return { success: false, reason };
  }
  const notificationId = inbox.id;

  const policy = await client.rpc("can_send", {
    p_user_id: input.user_id,
    p_category_key: "offering_invitation",
    p_channel: "push",
    p_contact: null,
  });
  if (policy.error) {
    return { success: false, reason: "can_send_unavailable" };
  }
  if (policy.data !== true) {
    const saved = await recordOfferingPushResult(
      client,
      attemptId,
      "suppressed",
      null,
      null,
      "can_send_denied",
      false,
    );
    if (!saved) return { success: false, reason: "push_result_persist_failed" };
    return {
      success: true,
      notificationId,
      deliveries: [{
        channel: "push",
        status: "suppressed",
        providerMessageId: null,
      }],
    };
  }

  try {
    const result = await pushAdapter.send({
      userId: input.user_id!,
      rowId: notificationId,
      title: persisted.title,
      body: persisted.body,
      loud: inbox.loud,
      data: {
        event_id: persisted.eventId,
        category_key: "offering_invitation",
        offering_attempt_id: attemptId,
      },
      routingType: "offering_invitation",
      offeringAttemptId: attemptId,
      internalProviderClaimKey: internalKey,
      oneSignalIdempotencyKey: oneSignalKey,
      persistedPushPayload: persisted,
      beforeProviderIo: async () => {
        const claim = await client.rpc("biz_claim_offering_push_provider_io", {
          p_attempt_id: attemptId,
          p_recipient_user_id: input.user_id,
          p_internal_provider_claim_key: internalKey,
          p_push_payload: persisted,
        });
        if (claim.error || !claim.data) {
          if (
            String((claim.error as { message?: unknown } | null)?.message ?? "")
              .includes("not_claimable")
          ) {
            throw new Error("offering_push_claim_ineligible");
          }
          throw new Error("offering_push_claim_unavailable");
        }
        return claim.data as {
          attemptId: string;
          recipientUserId: string;
          internalProviderClaimKey: string;
          pushPayload: PersistedOfferingPushV1;
        };
      },
    });
    const saved = await recordOfferingPushResult(
      client,
      attemptId,
      result.outcome,
      result.providerAppId,
      result.providerMessageId,
      result.safeCode,
      result.retryable,
    );
    if (!saved) return { success: false, reason: "push_result_persist_failed" };
    return {
      success: true,
      notificationId,
      deliveries: [{
        channel: "push",
        status: result.status,
        providerMessageId: result.providerMessageId,
      }],
    };
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "offering_push_claim_ineligible"
    ) {
      const current = await client.from(
        "brand_offering_invite_delivery_attempts",
      )
        .select("status,provider_idempotency_key").eq("id", attemptId)
        .maybeSingle();
      const row = current.data as Record<string, unknown> | null;
      if (
        !current.error && row && row.status !== "queued" &&
        row.provider_idempotency_key === internalKey
      ) {
        return { success: true, duplicate: true, notificationId };
      }
      const saved = await recordOfferingPushResult(
        client,
        attemptId,
        "suppressed",
        null,
        null,
        "claim_ineligible",
        false,
      );
      if (!saved) {
        return { success: false, reason: "push_result_persist_failed" };
      }
      return {
        success: true,
        notificationId,
        deliveries: [{
          channel: "push",
          status: "suppressed",
          providerMessageId: null,
        }],
      };
    }
    return { success: false, reason: "offering_push_claim_unavailable" };
  }
}

export interface SourceRefundChannelInput extends DispatchV2Input {
  requested_channel: "inapp" | "push" | "email" | "sms";
  delivery_id: string;
  delivery_claim_id: string;
  attention_url?: string | null;
}

export interface RsvpChannelInput {
  /** #4931: which notification this is, when the category covers several. The category still decides consent. */
  push_kind?: string;
  channel: "in_app" | "push" | "email" | "sms";
  user_id: string | null;
  contact: string | null;
  // Issue #3827 — `buyer_event_updated` is the email-only category for a
  // ticket or experience buyer told about a live edit.
  // Issue #4931 — `buyer_event_cancelled` is every channel, for any guest.
  category_key:
    | "rsvp_acknowledgement"
    | "rsvp_pass"
    | "buyer_event_updated"
    | "buyer_event_cancelled";
  payload: Record<string, unknown>;
  idempotency_key: string;
  title: string;
  body: string;
  /** #4931: what the words were made from. */
  words?: SaidWords;
  sms_body: string;
  deep_link: string;
  /** Issue #4422 — every file the email carries (the calendar file and the
   * QR pass PDF). Only the email channel reads it. */
  attachments?: Array<{ filename: string; content: string }> | null;
  /**
   * Issue #3827 — an email already rendered by its own module, with its
   * Reply-To. Only the email channel reads it; absent, nothing changes.
   */
  email_override?: {
    rendered: NonNullable<Parameters<typeof emailAdapter.send>[0]["rendered"]>;
    replyTo?: string;
  } | null;
  delivery_id: string;
  lease_id: string;
}

/** Issue #1447 + #4422: what one RSVP channel attempt came to. `deferred`
 * (#4422) means held by the Nigerian operator embargo until `nextAttemptAt`, or (#4931) waiting for alert settings;
 * every other outcome has `nextAttemptAt: null`. */
export interface RsvpChannelResult {
  outcome: "sent" | "retryable" | "terminal" | "ambiguous" | "deferred";
  providerMessageId: string | null;
  safeCode: string | null;
  nextAttemptAt: string | null;
}

/** Issue #1447: RSVP's claimed channel rows still use the unified dispatcher
 * adapters and mandatory can_send chokepoint. The caller owns the durable RSVP
 * lease; this function owns only policy + provider I/O. */
export async function dispatchRsvpChannel(
  client: MinimalClient,
  input: RsvpChannelInput,
): Promise<RsvpChannelResult> {
  const policyChannel = input.channel === "in_app" ? "inapp" : input.channel;
  const { data: catData } = await client.from("notification_categories")
    .select("*").eq("key", input.category_key).maybeSingle();
  const category = catData as CategoryRow | null;
  if (!category?.active || !category.default_channels.includes(policyChannel)) {
    return {
      outcome: "terminal",
      providerMessageId: null,
      safeCode: "dispatch_rejected",
      nextAttemptAt: null,
    };
  }
  const { data: allowed } = await client.rpc("can_send", {
    p_user_id: input.user_id,
    p_category_key: input.category_key,
    p_channel: policyChannel,
    p_contact: input.contact,
  });
  if (allowed !== true) {
    return {
      outcome: "terminal",
      providerMessageId: null,
      safeCode: "can_send_denied",
      nextAttemptAt: null,
    };
  }
  if (input.channel === "in_app") {
    if (!input.user_id) {
      return {
        outcome: "terminal",
        providerMessageId: null,
        safeCode: "no_contact",
        nextAttemptAt: null,
      };
    }
    const saved = await saveRsvpRow(client, input, input.user_id);
    if (!saved.ok && saved.reason === "off") return SWITCHED_OFF;
    if (!saved.ok && saved.reason === "settings") return settingsUnread();
    return {
      outcome: saved.ok ? "sent" : rowWorthRetrying(saved.reason) ? "retryable" : "terminal",
      providerMessageId: null,
      safeCode: saved.ok ? null : rowWorthRetrying(saved.reason) ? "dispatch_unavailable" : "dispatch_rejected",
      nextAttemptAt: null,
    };
  }
  let result: {
    ok: boolean;
    status: string;
    providerMessageId: string | null;
    error?: string;
    retryAfter?: string;
  };
  if (input.channel === "push") {
    if (!input.user_id) {
      return {
        outcome: "terminal",
        providerMessageId: null,
        safeCode: "no_contact",
        nextAttemptAt: null,
      };
    }
    const saved = await saveRsvpRow(client, input, input.user_id);
    if (saved.ok ? !saved.push : saved.reason === "off") return SWITCHED_OFF;
    if (!saved.ok && saved.reason === "settings") return settingsUnread();
    if (!saved.ok) {
      return {
        outcome: rowWorthRetrying(saved.reason) ? "retryable" : "terminal",
        providerMessageId: null,
        safeCode: rowWorthRetrying(saved.reason) ? "dispatch_unavailable" : "dispatch_rejected",
        nextAttemptAt: null,
      };
    }
    result = await pushAdapter.send({
      userId: input.user_id,
      rowId: saved.id,
      title: saved.title,
      body: saved.body,
      loud: saved.loud,
      data: rsvpData(input),
      routingType: input.push_kind ?? input.category_key,
      beforeProviderIo: async () => {
        await markRsvpProviderIo(client, input);
      },
    });
  } else if (input.channel === "email") {
    if (!input.contact) {
      return {
        outcome: "terminal",
        providerMessageId: null,
        safeCode: "no_contact",
        nextAttemptAt: null,
      };
    }
    result = await emailAdapter.send({
      to: input.contact,
      title: input.title,
      body: input.body,
      cta: { label: "View RSVP", url: input.deep_link },
      idempotencyKey: `${input.idempotency_key}:email`,
      ...(input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments }
        : {}),
      ...(input.email_override
        ? {
          rendered: input.email_override.rendered,
          ...(input.email_override.replyTo
            ? { replyTo: input.email_override.replyTo }
            : {}),
        }
        : {}),
    });
  } else {
    if (!input.contact) {
      return {
        outcome: "terminal",
        providerMessageId: null,
        safeCode: "no_contact",
        nextAttemptAt: null,
      };
    }
    result = await smsAdapter.send({
      to: input.contact,
      brandName: String(input.payload.brandName ?? "Mingla"),
      message: input.sms_body,
      // #1529 — was `contact.startsWith("+234") ? "NG" : "US"`, a private
      // two-country guess that labelled EVERY other market as US (production
      // holds +44 and +32 handsets). Routing is unchanged — the adapter sends
      // every non-NG country over Twilio under SMS_LIVE_ENABLED_US, which is
      // where a null or a wrong "US" landed anyway — but the country is now
      // honest, which matters because it is what reaches the consent audit.
      countryCode: countryFromE164(input.contact),
      beforeProviderIo: async () => {
        await markRsvpProviderIo(client, input);
      },
    });
  }
  if (result.ok && result.status === "sent") {
    return {
      outcome: "sent",
      providerMessageId: result.providerMessageId,
      safeCode: null,
      nextAttemptAt: null,
    };
  }
  // #2218 — a Nigerian `generic` send held by the operator embargo is
  // DEFINITIVELY unsent: zero HTTP happened, so there is no ambiguity about
  // whether the provider took it, and the window reopens at a known instant.
  // Classified before the ladder below so it can never be read as `terminal`
  // (which would abandon a message that is still owed) or as `ambiguous`
  // (which would make re-sending look like a double-send risk).
  //
  // #4422 — it is also NOT `retryable`. Mapped to retryable, the RSVP retry
  // ladder (30 s … 32 min, 8 tries) ran out about 70 minutes in and dropped
  // every text created between 20:00 and about 06:50 WAT. `deferred` carries
  // the reopen instant, and rsvp-notify parks the row until then without
  // spending a try (`defer_rsvp_notification_delivery`).
  if (result.status === "deferred") {
    return {
      outcome: "deferred",
      providerMessageId: null,
      safeCode: notificationSafeError(result.error ?? "ng_operator_embargo"),
      nextAttemptAt: result.retryAfter ?? null,
    };
  }
  const safe = result.error
    ? notificationSafeError(result.error)
    : "provider_unavailable";
  const terminal = result.status === "skipped" ||
    safe === "invalid_recipient" ||
    safe === "recipient_opted_out" || safe === "provider_rejected";
  // Queueing again is safe: our sender keeps one push per id.
  const definitiveRetry = safe === "provider_config_missing" ||
    safe === "push_route_unavailable" || safe === "push_queue_unavailable" ||
    safe === "provider_rate_limited" || input.channel === "email";
  return {
    outcome: terminal
      ? "terminal"
      : definitiveRetry
      ? "retryable"
      : "ambiguous",
    providerMessageId: null,
    safeCode: safe,
    nextAttemptAt: null,
  };
}

/** The team switched this alert off, or keeps it in the bell only. */
const SWITCHED_OFF: RsvpChannelResult = {
  outcome: "terminal",
  providerMessageId: null,
  safeCode: "can_send_denied",
  nextAttemptAt: null,
};

/** Nobody could read this alert's settings. That is not a try: there are only 8, and it can last longer. */
const settingsUnread = (): RsvpChannelResult => ({
  outcome: "deferred",
  providerMessageId: null,
  safeCode: "alert_settings_unavailable",
  nextAttemptAt: new Date(Date.now() + 5 * 60_000).toISOString(),
});

/** The kind and the ids only: without them the app cannot open the pass. */
function rsvpData(input: RsvpChannelInput): Record<string, unknown> {
  return {
    ...pickIds(input.payload, RSVP_PUSH_IDS),
    category_key: input.category_key,
    type: input.push_kind ?? input.category_key,
    deepLink: input.deep_link,
  };
}

/** The push and the bell run as separate steps, in either order. Both ask for the same row. */
function saveRsvpRow(client: MinimalClient, input: RsvpChannelInput, userId: string) {
  return saveInboxRow(client as unknown as InboxClient, {
    userId,
    kind: input.push_kind ?? input.category_key,
    title: input.title,
    body: input.body,
    words: input.words,
    data: rsvpData(input),
    key: `${input.idempotency_key}:in_app`,
    // Its delivery row is tried again.
    later: "caller",
  });
}

async function markRsvpProviderIo(
  client: MinimalClient,
  input: RsvpChannelInput,
): Promise<void> {
  const { data, error } = await client.rpc(
    "mark_rsvp_notification_provider_io",
    {
      p_delivery_id: input.delivery_id,
      p_lease_id: input.lease_id,
    },
  );
  if (error || data !== true) throw new Error("rsvp_provider_io_not_marked");
}

export async function dispatchSourceRefundChannel(
  client: MinimalClient,
  input: SourceRefundChannelInput,
): Promise<{
  success: boolean;
  outcome:
    | "accepted"
    | "suppressed"
    | "skipped"
    | "definitive_unsent_retryable"
    | "terminal_unsent"
    | "acceptance_unknown";
  providerMessageId: string | null;
  safeCode: string | null;
}> {
  const { data: catData } = await client.from("notification_categories")
    .select("*").eq("key", input.category_key).maybeSingle();
  const cat = catData as CategoryRow | null;
  if (!cat?.active || !cat.default_channels.includes(input.requested_channel)) {
    return {
      success: false,
      outcome: "terminal_unsent",
      providerMessageId: null,
      safeCode: "dispatch_rejected",
    };
  }
  const channel = input.requested_channel;
  const { data: allowed } = await client.rpc("can_send", {
    p_user_id: input.user_id ?? null,
    p_category_key: input.category_key,
    p_channel: channel,
    p_contact: input.contact ?? null,
  });
  if (allowed !== true) {
    return {
      success: true,
      outcome: "suppressed",
      providerMessageId: null,
      safeCode: "can_send_denied",
    };
  }
  const rendered = renderCategoryMessage(input.category_key, input.payload);
  const actionSuffix = input.attention_url
    ? `\n\nContinue securely: ${input.attention_url}`
    : "";
  if (channel === "inapp") {
    if (!input.user_id) {
      return {
        success: true,
        outcome: "skipped",
        providerMessageId: null,
        safeCode: "no_contact",
      };
    }
    const saved = await saveRefundRow(client, input, input.user_id, rendered);
    return saved.ok
      ? { success: true, outcome: "accepted", providerMessageId: null, safeCode: null }
      : refundRowFailed(saved.reason);
  }
  if (channel === "push") {
    if (!input.user_id) {
      return {
        success: true,
        outcome: "skipped",
        providerMessageId: null,
        safeCode: "no_contact",
      };
    }
    const saved = await saveRefundRow(client, input, input.user_id, rendered);
    if (!saved.ok) return refundRowFailed(saved.reason);
    await markSourceRefundProviderIo(client, input);
    const result = await pushAdapter.send({
      userId: input.user_id,
      rowId: saved.id,
      title: saved.title,
      body: `${saved.body}${actionSuffix}`,
      loud: saved.loud,
      data: {
        ...input.payload,
        ...(input.attention_url ? { attention_url: input.attention_url } : {}),
        type: input.category_key,
      },
      routingType: input.category_key,
    });
    return adapterOutcome(result, channel);
  }
  if (!input.contact) {
    return {
      success: true,
      outcome: "skipped",
      providerMessageId: null,
      safeCode: "no_contact",
    };
  }
  if (channel === "email") {
    const providerIdempotencyKey = await sourceRefundResendIdempotencyKey(
      input.idempotency_key,
    );
    const result = await emailAdapter.send({
      to: input.contact,
      title: rendered.email.subject,
      body: `${rendered.email.body}${actionSuffix}`,
      ...(input.attention_url
        ? { cta: { label: "Continue refund", url: input.attention_url } }
        : {}),
      idempotencyKey: providerIdempotencyKey,
      beforeProviderIo: async () => {
        await markSourceRefundProviderIo(client, input);
      },
    });
    return adapterOutcome(result, channel);
  }
  const result = await smsAdapter.send({
    to: input.contact,
    brandName: String(input.payload.brand_name ?? "Mingla"),
    message: `${rendered.sms}${actionSuffix}`,
    countryCode: input.country_code,
    beforeProviderIo: async () => {
      await markSourceRefundProviderIo(client, input);
    },
  });
  return adapterOutcome(result, channel);
}

/** The push and the bell are separate deliveries of one refund. Both ask for the same row, which
 *  never holds the private "Continue securely" address. */
function saveRefundRow(
  client: MinimalClient,
  input: SourceRefundChannelInput,
  userId: string,
  rendered: RenderedMessage,
) {
  return saveInboxRow(client as unknown as InboxClient, {
    userId,
    kind: input.category_key,
    ...rendered.push,
    data: { ...input.payload, category_key: input.category_key },
    key: input.idempotency_key.replace(":push:", ":inapp:"),
    // Its delivery row is tried again.
    later: "caller",
  });
}

const rowWorthRetrying = (reason: string) => ["unavailable", "unread", "refused", "settings"].includes(reason);

function refundRowFailed(reason: string) {
  const again = rowWorthRetrying(reason);
  return {
    success: false,
    outcome: again ? "definitive_unsent_retryable" as const : "terminal_unsent" as const,
    providerMessageId: null,
    safeCode: again ? "dispatch_unavailable" : "dispatch_rejected",
  };
}

async function markSourceRefundProviderIo(
  client: MinimalClient,
  input: SourceRefundChannelInput,
): Promise<void> {
  const { data, error } = await client.rpc(
    "mark_source_refund_notification_provider_io",
    {
      p_delivery_id: input.delivery_id,
      p_claim_id: input.delivery_claim_id,
      p_now: new Date().toISOString(),
    },
  );
  if (error || data !== true) throw new Error("source_provider_io_not_marked");
}

export async function sourceRefundResendIdempotencyKey(
  logicalKey: string,
): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(logicalKey),
    ),
  );
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replaceAll("+", "-").replaceAll("/", "_")
    .replace(/=+$/, "");
  return `source-refund-email/${encoded}`;
}

function adapterOutcome(result: {
  ok: boolean;
  status: string;
  providerMessageId: string | null;
  error?: string;
}, channel: "push" | "email" | "sms"): {
  success: boolean;
  outcome:
    | "accepted"
    | "suppressed"
    | "skipped"
    | "definitive_unsent_retryable"
    | "terminal_unsent"
    | "acceptance_unknown";
  providerMessageId: string | null;
  safeCode: string | null;
} {
  const safe = result.error ? notificationSafeError(result.error) : null;
  if (result.ok && result.status === "sent") {
    return {
      success: true,
      outcome: "accepted",
      providerMessageId: result.providerMessageId,
      safeCode: null,
    };
  }
  // #2218 — held by the Nigerian operator embargo. NOT `skipped`: a skip means
  // the send was deliberately abandoned and `success: true` is the honest
  // answer; a deferral means the message is still owed and must come back.
  //
  // A TRADE-OFF THAT IS BEING MADE ON PURPOSE, NOT OVERLOOKED. On the
  // source-refund pool this outcome enters
  // `complete_source_refund_notification_delivery`, whose backoff ladder is
  // 60s / 5min / 30min and which lands on `failed_terminal` at the fourth
  // attempt — flipping `source_refunds.ops_status` to `needs_review`. Inside a
  // twelve-hour embargo that happens roughly 36 minutes in, so a Nigerian
  // refund SMS sent at night WILL raise an ops flag.
  //
  // That is the better of the two outcomes reachable from here, and the choice
  // is deliberate. Mapping it to `skipped` instead would suppress the flag —
  // and would ABANDON the refund SMS silently, which is precisely the
  // pathology #2218 exists to end. The flag is not a false alarm either: the
  // notification genuinely did not go out. It is merely EARLIER and NOISIER
  // than it needs to be.
  //
  // The proper fix is to teach that RPC to honour a caller-supplied
  // `next_attempt_at` the way notification-retry-sweeper now does, so a held
  // message sleeps until the window opens instead of burning its ladder. That
  // is a migration against a money-path function and is deliberately NOT bundled
  // into #2218.
  if (result.status === "deferred") {
    return {
      success: false,
      outcome: "definitive_unsent_retryable",
      providerMessageId: null,
      safeCode: safe ?? "ng_operator_embargo",
    };
  }
  if (result.status === "skipped") {
    return {
      success: true,
      outcome: "skipped",
      providerMessageId: null,
      safeCode: safe ?? "provider_kill_switch_off",
    };
  }
  if (
    safe === "provider_rejected" || safe === "invalid_recipient" ||
    safe === "recipient_opted_out"
  ) {
    return {
      success: false,
      outcome: "terminal_unsent",
      providerMessageId: null,
      safeCode: safe,
    };
  }
  if (
    safe === "provider_config_missing" ||
    safe === "push_route_unavailable" ||
    safe === "push_queue_unavailable" ||
    safe === "provider_rate_limited" ||
    (channel === "email" &&
      (safe === "provider_unavailable" || safe === "provider_timeout" ||
        safe === "provider_protocol_error"))
  ) {
    return {
      success: false,
      outcome: "definitive_unsent_retryable",
      providerMessageId: null,
      safeCode: safe,
    };
  }
  return {
    success: false,
    outcome: "acceptance_unknown",
    providerMessageId: null,
    safeCode: safe ?? "provider_unavailable",
  };
}

// Anon/guest path: no inbox row (notifications.user_id NOT NULL). REWORK (P2-2):
// each send now writes a CONTACT-KEYED notification_deliveries row (notification_id
// NULL, contact + idempotency_key populated) so the guest path has the same durable,
// webhook-reconcilable ledger as the authenticated path. REWORK (P2-1, second line
// of defense): before each send we INSERT the ledger row FIRST; the partial
// UNIQUE(idempotency_key, channel) on guest rows means a duplicated drain tick that
// re-dispatches the same key gets a 23505 → we skip the provider send entirely (the
// notifications UNIQUE backstop the user_id path enjoys, now mirrored for guests).
function accountEmailCta(input: DispatchV2Input) {
  return input.email_cta ??
    loyaltyEmailCta(input.category_key, input.payload) ??
    adminPushEmailCta(input.category_key, input.payload, input.deep_link) ??
    issue3988EmailCta(input.category_key, input.deep_link, input.payload) ??
    issue4382EmailCta(input.category_key, input.payload) ??
    issue4111EmailCta(input.category_key, input.payload) ??
    brandReachEmailCta(input.category_key, input.payload);
}

/** Email and text only: a guest with no account, or an alert the team switched off. */
async function dispatchAnon(
  client: MinimalClient,
  input: DispatchV2Input,
  cat: CategoryRow,
  rendered: ReturnType<typeof renderCategoryMessage>,
): Promise<DispatchV2Result> {
  const deliveries: DispatchV2Result["deliveries"] = [];
  const contactEmail = isEmail(input.contact) ? input.contact! : null;
  const contactPhone = isPhone(input.contact) ? input.contact! : null;
  const brandName = String(
    input.payload.brand_name ?? input.payload.brand ?? "Mingla",
  );

  for (const channel of input.requested_channel ? [input.requested_channel] : cat.default_channels) {
    if (channel === "inapp" || channel === "push" || loyaltyChannelOff(input, channel)) continue;
    const contactForChannel = channel === "email"
      ? contactEmail
      : channel === "sms"
      ? contactPhone
      : null;
    if (!contactForChannel) continue;

    const { data: allowedData, error: allowedError } = await client.rpc("can_send", {
      p_user_id: input.user_id ?? null,
      p_category_key: input.category_key,
      p_channel: channel,
      p_contact: contactForChannel,
    });
    // Not a no. A person's message is tried again from the queue.
    if (allowedError && input.user_id) {
      deliveries.push({ channel, status: "failed", providerMessageId: null, untried: true });
      continue;
    }
    if (allowedData !== true) {
      // Record the suppression in the ledger too (no silent gap). A dedupe
      // collision here is harmless — the row already exists.
      await insertGuestDelivery(
        client,
        input.idempotency_key,
        channel,
        contactForChannel,
        "suppressed",
        // #1537 — attributable to the market that would have carried it.
        providerForChannel(channel, contactForChannel),
        "can_send_denied",
        null,
        null,
      );
      deliveries.push({
        channel,
        status: "suppressed",
        providerMessageId: null,
      });
      continue;
    }

    // Claim the (idempotency_key, channel) dedupe slot BEFORE sending. A 23505
    // means a prior/concurrent drain tick already sent this channel → skip.
    const claim = await insertGuestDelivery(
      client,
      input.idempotency_key,
      channel,
      contactForChannel,
      "queued",
      // #1537 — the claim row is labelled from the destination before the send,
      // so a row that never gets reconciled (crash between claim and update)
      // still names the market it belonged to. The adapter re-reports the same
      // value on reconcile below, derived by the same function on the same
      // number, so the two cannot disagree.
      providerForChannel(channel, contactForChannel),
      null,
      null,
      null,
    );
    if (claim.failed && input.user_id) {
      // Not remembered, so a later try would send it twice.
      deliveries.push({ channel, status: "failed", providerMessageId: null, untried: true });
      continue;
    }
    const before = claim.duplicate && input.user_id ? await earlierGuestDelivery(client, input.idempotency_key, channel) : null;
    if (before && before !== "claimed") {
      deliveries.push({ channel, status: before, providerMessageId: null });
      continue;
    }
    if (claim.duplicate && before !== "claimed") {
      deliveries.push({
        channel,
        status: "duplicate",
        providerMessageId: null,
      });
      continue;
    }

    if (channel === "email") {
      const parts = emailParts(
        input,
        rendered,
        (input.user_id ? accountEmailCta(input) : null) ?? input.email_cta ??
          issue4111EmailCta(input.category_key, input.payload) ??
          // #4514 wave 4: a form request's button is the guest's own form link.
          brandFormEmailCta(input.category_key, input.payload),
      );
      const r = parts === null ? NO_UNSUBSCRIBE_LINK : await emailAdapter.send({
        to: contactEmail!,
        ...parts,
        idempotencyKey: `${input.idempotency_key}:email`,
      });
      await updateGuestDelivery(
        client,
        input.idempotency_key,
        channel,
        r.status,
        r.providerMessageId ?? null,
        r.error ?? null,
        undefined,
        CHANNEL_PROVIDER.email,
      );
      deliveries.push({
        channel: "email",
        status: r.status,
        providerMessageId: r.providerMessageId,
      });
    } else if (channel === "sms") {
      const r = await smsAdapter.send({
        to: contactPhone!,
        brandName,
        // #4490 Explorer W2: a renewal text carries the web pay link.
        message: venueMembershipRenewalSms(
          input.category_key,
          input.payload,
          input.venue_sms_pay_url,
        ) ?? tillReceiptSms(
          input.category_key,
          input.payload,
          input.till_receipt_url,
        ) ?? rendered.sms,
        countryCode: input.country_code,
      });
      await updateGuestDelivery(
        client,
        input.idempotency_key,
        channel,
        r.status,
        r.providerMessageId ?? null,
        r.outcomeUnknown ? OUTCOME_UNKNOWN : r.error ?? null,
        r.segments,
        // #1537 — reconcile the claim row with the provider the adapter really
        // used, so a guest Nigerian send lands as `termii` rather than
        // inheriting a channel constant.
        r.provider,
      );
      deliveries.push({
        channel: "sms",
        status: r.status,
        providerMessageId: r.providerMessageId,
        segments: r.segments,
      });
    }
  }

  return { success: true, notificationId: null, deliveries };
}

// Insert a CONTACT-KEYED guest delivery row (notification_id NULL). Returns
// duplicate=true on a 23505 (the dedupe slot is already taken → caller skips the
// send). Any other insert error is non-fatal (logged), never throws — the ledger
// is observability, not the send gate (the can_send chokepoint already ran).
async function insertGuestDelivery(
  client: MinimalClient,
  idempotencyKey: string,
  channel: string,
  contact: string,
  status: string,
  provider: string | null,
  failedReason: string | null,
  providerMessageId: string | null,
  segments: number | null,
): Promise<{ duplicate: boolean; failed?: boolean }> {
  const res = (await client.from("notification_deliveries").insert({
    notification_id: null,
    contact: contact.toLowerCase(),
    idempotency_key: idempotencyKey,
    channel,
    status,
    provider,
    provider_message_id: providerMessageId,
    failed_reason: failedReason,
    delivered_at: status === "delivered" ? new Date().toISOString() : null,
    segments,
  })) as unknown as { error: { code?: string } | null };
  if (res?.error) {
    if (res.error.code === "23505") return { duplicate: true };
    console.error("[notifyV2] guest delivery insert failed:", res.error);
    return { duplicate: false, failed: true };
  }
  return { duplicate: false };
}

/** What became of the earlier try of an account's email or text. One that failed is taken over, by one caller. */
async function earlierGuestDelivery(client: MinimalClient, key: string, channel: string): Promise<string> {
  // deno-lint-ignore no-explicit-any
  const table = () => (client as any).from("notification_deliveries");
  const mine = (query: { eq(column: string, value: unknown): unknown }) =>
    // deno-lint-ignore no-explicit-any
    (query as any).eq("idempotency_key", key).eq("channel", channel).is("notification_id", null);
  const taken = await mine(table().update({ status: "queued", failed_reason: null, attempt_at: new Date().toISOString() }))
    // No reason at all is not "unknown": a plain neq would leave those rows out, as NULL is never unequal.
    .eq("status", "failed").or(`failed_reason.is.null,failed_reason.neq.${OUTCOME_UNKNOWN}`).select("id");
  if (taken.error) throw new Error("earlier_delivery_unavailable");
  if (taken.data?.length > 0) return "claimed";
  const { data, error } = await mine(table().select("status")).maybeSingle();
  if (error || typeof data?.status !== "string") throw new Error("earlier_delivery_unavailable");
  return data.status;
}

// Reconcile the guest delivery row (claimed 'queued') with the provider result.
async function updateGuestDelivery(
  client: MinimalClient,
  idempotencyKey: string,
  channel: string,
  status: string,
  providerMessageId: string | null,
  failedReason: string | null,
  segments?: number,
  // #1537 — the provider the adapter reported. Written on reconcile alongside
  // provider_message_id so the pair a webhook matches on is always consistent.
  provider?: string | null,
): Promise<void> {
  const table = client.from("notification_deliveries");
  if (!table.update) return; // fake clients without update — non-fatal
  await table.update({
    status,
    provider,
    provider_message_id: providerMessageId,
    failed_reason: failedReason,
    delivered_at: status === "delivered" ? new Date().toISOString() : null,
    segments: segments ?? null,
    attempt_at: new Date().toISOString(),
  })
    .eq("idempotency_key", idempotencyKey)
    .eq("channel", channel);
}

async function writeDelivery(
  client: MinimalClient,
  notificationId: string,
  channel: string,
  status: string,
  provider: string | null,
  failedReason: string | null,
  providerMessageId?: string | null,
  segments?: number,
  // #1537 — the contact this row concerns, when recording it is what makes the
  // row actionable (the `no_contact` skip). Stored RAW and lowercased, the SAME
  // convention `insertGuestDelivery` already applies to this exact column: the
  // ledger's normal content is raw E.164 and raw lowercased email, so masking
  // only these rows would make one column bimodal and silently drop them out of
  // any contact-keyed lookup — a vacuity trap of the same family as the bug
  // being fixed, for no privacy gain, since a successful send to the same
  // handset sits unmasked in the next row. The table is RLS-protected and the
  // codebase's only recipient-fingerprinting helper
  // (NOTIFICATION_RECIPIENT_HMAC_SECRET) exists to derive idempotency keys, not
  // to redact storage — repurposing it would be inventing a new convention.
  contact?: string | null,
): Promise<void> {
  await client.from("notification_deliveries").insert({
    notification_id: notificationId,
    channel,
    status,
    provider,
    provider_message_id: providerMessageId ?? null,
    failed_reason: failedReason,
    delivered_at: status === "delivered" ? new Date().toISOString() : null,
    segments: segments ?? null,
    contact: contact ? contact.trim().toLowerCase() : null,
  });
}
