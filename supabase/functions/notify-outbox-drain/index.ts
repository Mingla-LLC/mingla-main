import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  constantTimeEqual,
  deriveSourceRefundAttentionToken,
  readSourceRefundAttentionKeyRing,
} from "../_shared/sourceRefundAttentionToken.ts";
import {
  normalizeSourceRefundRecipient,
  readSourceRefundRecipientKeys,
  sourceRefundRecipientFingerprint,
} from "../_shared/sourceRefundNotificationRecipient.ts";
import { sourceRefundPayloadFingerprint } from "../_shared/sourceRefundNotifications.ts";
// #1529 — the source-refund pool is the ONE path whose outbox row can never
// carry a country (see the derivation comment in processSource below).
import { countryFromE164 } from "../_shared/e164Country.ts";
// #3988 — support and product alerts for Mingla teammates.
import {
  ISSUE_3988_ALERT_CATEGORIES,
  ISSUE_3988_EMAIL_CATEGORIES,
} from "../_shared/issue3988SupportAlerts.ts";
// #3392 — the venue booking confirmation email's "Manage or cancel" link.
import {
  readVenueReservationManageKeyRing,
  resolveVenueReservationManageLink,
  type VenueReservationManageKeyRing,
} from "../_shared/venueReservationManageToken.ts";
import {
  type BuyerLinkKind,
  resolveBuyerLink,
} from "../_shared/messageLinks.ts";
// #4111 — customer enquiry notifications.
import {
  ISSUE_4111_EMAIL_CATEGORIES,
  ISSUE_4111_ENQUIRY_CATEGORIES,
} from "../_shared/issue4111EnquiryNotifications.ts";
// #4255 W4 — Mingla team pushes: the words are looked up from the ids here.
import {
  isTeamNotifyCategory,
  resolveTeamPushText,
  TEAM_NOTIFY_CATEGORIES,
} from "../_shared/teamNotifications.ts";
import {
  isStaffMomentCategory,
  STAFF_MOMENT_CATEGORIES,
} from "../_shared/staffMomentNotify.ts";
// #4382 — customer-facing support notifications.
import {
  ISSUE_4382_EMAIL_CATEGORIES,
  ISSUE_4382_SUPPORT_CATEGORIES,
} from "../_shared/issue4382SupportNotifications.ts";
// #4383: the Admin push categories (one list, the destination module).
import { ADMIN_PUSH_CATEGORIES, CUSTOM_ALERT_CATEGORIES } from "../_shared/adminPushDestinations.ts";
// #4490 — venue booking emails: the words and the private link at send time.
import {
  isVenueBookingCategory,
  isVenueHostCategory,
  venueBookingEmailFacts,
} from "../_shared/email/templates/venueBookingEmails.ts";
import { rederiveVenueOfferBookingToken } from "../_shared/venueOfferBookingToken.ts";
// #4490 P6 — member emails: the member page link built at send time.
import { isVenueMembershipCategory } from "../_shared/email/templates/venueMembershipEmails.ts";
import { isVenueWaitlistCategory } from "../_shared/email/templates/venueWaitlistEmails.ts";
import {
  venueClaimFor,
  type VenueClaimKind,
  venueFlagOn,
} from "../_shared/venueAppHandoff.ts";
import {
  buildVenueMemberUrl,
  rederiveVenueMemberToken,
} from "../_shared/venueMembershipToken.ts";
import {
  buildVenueVisitUrl,
  resolveVenueVisitOrigin,
} from "../_shared/venueOfferVisitLink.ts";
import {
  buildTillReceiptUrl,
  rederiveTillReceiptToken,
} from "../_shared/venueTillReceiptToken.ts";
import { momentEnd } from "../_shared/push/momentEnds.ts";
import { moneyAlertTheirs } from "../_shared/push/moneyAlerts.ts";
import { runDisputeTickets } from "../_shared/hostMoments.ts";
import {
  isLoyaltyCategory,
  LOYALTY_CATEGORIES,
  loyaltyRetryMs,
  loyaltyMessageCheck,
  loyaltyUnsubscribeToken,
  takeLoyaltyMessages,
} from "../_shared/loyaltyMessages.ts";
import { TILL_RECEIPT_CATEGORY } from "../_shared/email/tillReceiptEmail.ts";

/** The names the visit-link origin reads, each read literally (function secret contract, #2241). */
function visitOriginEnv(name: string): string | undefined {
  switch (name) {
    case "BUSINESS_WEB_ORIGIN":
      return Deno.env.get("BUSINESS_WEB_ORIGIN");
    case "SUPABASE_URL":
      return Deno.env.get("SUPABASE_URL");
    default:
      return undefined;
  }
}


const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};
const GENERIC_RESERVE = 15;
const SOURCE_RESERVE = 10;

function json(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function interleave<T>(
  generic: T[],
  source: T[],
): Array<{ kind: "generic" | "source"; row: T }> {
  const result: Array<{ kind: "generic" | "source"; row: T }> = [];
  const max = Math.max(generic.length, source.length);
  for (let index = 0; index < max; index++) {
    if (generic[index]) result.push({ kind: "generic", row: generic[index] });
    if (source[index]) result.push({ kind: "source", row: source[index] });
  }
  return result;
}

export function dualPoolBorrowLimits(
  genericClaimed: number,
  sourceClaimed: number,
): { generic: number; source: number } {
  return {
    generic: Math.max(0, SOURCE_RESERVE - sourceClaimed),
    source: Math.max(0, GENERIC_RESERVE - genericClaimed),
  };
}

async function readBoundedSuccessEnvelope(
  response: Response,
): Promise<Record<string, unknown> | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > 1024) return null;
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 1024) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISSUE_3720_CONTACT_CATEGORIES = new Set([
  "discover_city_plans_live",
  "business.community_announcement",
  "business.support_new_ticket",
  "admin.team_mention",
  ...ISSUE_3988_EMAIL_CATEGORIES,
  ...ISSUE_4111_EMAIL_CATEGORIES,
  // #4453 — the "website change is ready" email goes to the member's own address.
  ...ISSUE_4382_EMAIL_CATEGORIES,
]);
const ISSUE_3720_DURABLE_CATEGORIES = new Set([
  ...ISSUE_3720_CONTACT_CATEGORIES,
  "business.community_reply",
  // #4931: a Community reply, and Mingla's answer, on kinds that also push.
  "business.community_new_reply",
  "business.community_answer",
  "business.community_roadmap_updated",
  "business.brand_group_message",
  "admin.team_mention",
  // #4383: Admin pushes (Communications > Push) get durable terminal envelopes.
  ...ADMIN_PUSH_CATEGORIES,
  ...CUSTOM_ALERT_CATEGORIES,
  ...ISSUE_3988_ALERT_CATEGORIES,
  ...ISSUE_4111_ENQUIRY_CATEGORIES,
  // #4255 W4: team pushes get durable terminal envelopes, like Brand groups.
  ...TEAM_NOTIFY_CATEGORIES,
  ...ISSUE_4382_SUPPORT_CATEGORIES,
  // #4931: staff moments, the same way.
  ...STAFF_MOMENT_CATEGORIES,
  // #5022: loyalty messages, the same way.
  ...LOYALTY_CATEGORIES,
]);
const TERMINAL_DELIVERY_STATUSES = new Set([
  "sent",
  "delivered",
  "suppressed",
  "skipped",
]);

// #3720 — announcement/support email is resolved at send time from the same
// trusted auth identity used by the product. Producers never copy an address
// into the outbox, so preference changes and corrected addresses take effect
// before provider I/O without exposing auth.users to clients.
export async function resolveIssue3720Contact(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
): Promise<string | null> {
  const category = String(row.category_key ?? "");
  const existing = typeof row.contact === "string" ? row.contact.trim() : "";
  if (existing) return existing;
  // #4931: a push the team wrote is emailed only when they said so.
  const alsoEmail = (category === "business.mingla_update" || isLoyaltyCategory(category)) &&
    (row.payload as { also_email?: unknown } | null)?.also_email === true;
  if (!(alsoEmail || ISSUE_3720_CONTACT_CATEGORIES.has(category)) || !row.user_id) return null;
  const { data, error } = await admin.rpc("issue_3720_notification_email", {
    p_user_id: row.user_id,
  });
  if (error) throw new Error("notification_email_lookup_failed");
  return typeof data === "string" && EMAIL_RE.test(data.trim())
    ? data.trim().toLowerCase()
    : null;
}

export function dispatchEnvelopeIsTerminal(
  envelope: Record<string, unknown> | null,
): boolean {
  if (
    !envelope || envelope.success !== true ||
    !Array.isArray(envelope.deliveries)
  ) {
    return false;
  }
  return envelope.deliveries.length > 0 &&
    envelope.deliveries.every((entry) => {
      if (!entry || typeof entry !== "object") return false;
      return TERMINAL_DELIVERY_STATUSES.has(
        String((entry as Record<string, unknown>).status ?? ""),
      );
    });
}

/**
 * #3392 — who a venue booking confirmation goes to, and its manage link.
 *
 * RECIPIENT. The reservation trigger addresses the outbox row to
 * COALESCE(guest_phone_e164, guest_email). Since #1857 every booking carries a
 * phone, and `buyer_reservation_confirmed` has no SMS channel (DEC-185), so a
 * guest's confirmation EMAIL was skipped as "no contact": the dispatcher only
 * emails a contact that is an email address. The trigger-written payload holds
 * the booking's own guest email; this category is addressed to it.
 *
 * LINK. Re-derived here, at send time, from the governed key — never read from
 * storage, never written to the outbox, the payload, the inbox or the delivery
 * ledger. It rides only in this request's body to notify-dispatch, which
 * accepts it from the service role alone and re-validates its shape. Any
 * failure omits the link and the email still sends.
 */
export async function resolveReservationConfirmationDispatch(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
  ring: VenueReservationManageKeyRing = readVenueReservationManageKeyRing(),
): Promise<{ contact: string | null; manageUrl: string | null }> {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const rowContact = typeof row.contact === "string" ? row.contact : null;
  const guestEmail = typeof payload.guest_email === "string"
    ? payload.guest_email.trim()
    : "";
  const dedicatedSmsRow = typeof rowContact === "string" &&
    /^\+[1-9][0-9]{1,14}$/.test(rowContact) &&
    (payload.channel_hint === "sms" ||
      String(row.idempotency_key ?? "").endsWith(":sms"));
  if (dedicatedSmsRow) {
    return { contact: rowContact, manageUrl: null };
  }
  // The link is a credential: it only ever goes to the booking's own email.
  if (!EMAIL_RE.test(guestEmail)) {
    return { contact: rowContact, manageUrl: null };
  }
  const contact = guestEmail;
  try {
    const link = await resolveVenueReservationManageLink(admin, {
      reservationId: String(payload.reservation_id ?? ""),
      ring,
    });
    if (
      link.reason === "manage_key_absent" ||
      link.reason === "manage_key_invalid" ||
      link.reason === "session_lookup_failed"
    ) {
      console.warn(
        "[notify-outbox-drain] venue_reservation_manage_link_omitted",
        { outbox_id: row.id ?? null, reason: link.reason },
      );
    }
    return { contact, manageUrl: link.url };
  } catch {
    console.warn(
      "[notify-outbox-drain] venue_reservation_manage_link_omitted",
      { outbox_id: row.id ?? null, reason: "manage_link_failed" },
    );
    return { contact, manageUrl: null };
  }
}

/**
 * #4490 — a venue booking email (confirmed, cancelled, refund): the words from
 * the booking itself, and the guest's private booking link, both resolved at
 * send time. The link is re-derived from the booking id (the stored token hash
 * confirms it) and rides only in this request's body to notify-dispatch, which
 * accepts it from the service role alone and re-validates its shape; it is
 * never written to the outbox, the payload, the inbox or the ledger. Any
 * failure omits the link and the email still sends. The email goes only to
 * the booking's own guest email (the trigger addressed the row to it).
 */
/**
 * #4490 P3 fix: a "balance due" / "balance overdue" reminder read at send time
 * shows nothing left to pay (the guest paid in between): skip it.
 */
export function venueBalanceAlreadyPaid(
  categoryKey: string,
  facts: Record<string, unknown>,
): boolean {
  return (categoryKey === "venue_balance_due" ||
    categoryKey === "venue_balance_overdue") &&
    facts.balance_minor === 0;
}

export async function resolveVenueBookingDispatch(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
  env: (name: string) => string | undefined = visitOriginEnv,
  ring: VenueReservationManageKeyRing = readVenueReservationManageKeyRing(),
): Promise<{ facts: Record<string, unknown>; visitUrl: string | null }> {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const groupId = String(payload.venue_group_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(groupId)) return { facts: {}, visitUrl: null };
  let facts: Record<string, unknown> = {};
  try {
    const { data: projection } = await admin.rpc(
      "issue_4490_booking_projection",
      { p_group_id: groupId, p_qr_pepper: null },
    );
    facts = venueBookingEmailFacts(projection, payload);
  } catch {
    facts = {};
  }
  // #4490 P4: a message to the venue's own people never carries the guest's
  // private booking link.
  if (isVenueHostCategory(String(row.category_key ?? ""))) {
    return { facts, visitUrl: null };
  }
  const contact = typeof row.contact === "string" ? row.contact : "";
  if (!EMAIL_RE.test(contact)) return { facts, visitUrl: null };
  try {
    const { data: group } = await admin.from("stay_reservation_groups")
      .select("buyer_token_hash").eq("id", groupId).maybeSingle();
    const token = await rederiveVenueOfferBookingToken({
      groupId,
      storedHashHex: typeof group?.buyer_token_hash === "string"
        ? group.buyer_token_hash
        : null,
      ring,
    });
    if (token === null) {
      console.warn("[notify-outbox-drain] venue_visit_link_omitted", {
        outbox_id: row.id ?? null,
        reason: "token_not_derivable",
      });
      return { facts, visitUrl: null };
    }
    return {
      facts,
      visitUrl: buildVenueVisitUrl({
        origin: resolveVenueVisitOrigin(env),
        groupId,
        token,
      }),
    };
  } catch {
    console.warn("[notify-outbox-drain] venue_visit_link_omitted", {
      outbox_id: row.id ?? null,
      reason: "visit_link_failed",
    });
    return { facts, visitUrl: null };
  }
}

/**
 * #4490 Explorer W1: the "Open in Mingla" claim link for a guest's venue
 * message, minted when it is sent and only while VENUE_APP_HANDOFF is on.
 * Messages to the venue's own people never get one. Null = no app link (the
 * message goes exactly as before).
 */
export async function resolveVenueAppLink(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
): Promise<{ url: string; display: string } | null> {
  const category = String(row.category_key ?? "");
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  let subject: { kind: VenueClaimKind; id: string } | null = null;
  if (isVenueBookingCategory(category) && !isVenueHostCategory(category)) {
    subject = {
      kind: "venue_booking",
      id: String(payload.venue_group_id ?? ""),
    };
  } else if (isVenueMembershipCategory(category)) {
    subject = {
      kind: "venue_membership",
      id: String(payload.subscription_id ?? ""),
    };
  } else if (isVenueWaitlistCategory(category)) {
    subject = { kind: "venue_waitlist", id: String(payload.waitlist_id ?? "") };
  } else if (category === TILL_RECEIPT_CATEGORY) {
    // #4490 spec 08 O1 (T20): a Till receipt's "Open in Mingla" (the sale).
    subject = { kind: "venue_till_sale", id: String(payload.till_sale_id ?? "") };
  }
  if (subject === null || !/^[0-9a-f-]{36}$/i.test(subject.id)) return null;
  const claim = await venueClaimFor(
    admin,
    await venueFlagOn(admin, "VENUE_APP_HANDOFF"),
    subject.kind,
    subject.id,
  );
  if (claim.shortUrl === null || claim.code === null) return null;
  return { url: claim.shortUrl, display: `usemingla.com/c/${claim.code}` };
}

/**
 * #4490 P6: the member page link for a member email, built when it is sent
 * (re-derived from the member id and checked against the stored hash). Null
 * when no working link can be built: the email then goes without a button.
 */
export async function resolveVenueMemberDispatch(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
  env: (name: string) => string | undefined = visitOriginEnv,
  ring: VenueReservationManageKeyRing = readVenueReservationManageKeyRing(),
): Promise<string | null> {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const subscriptionId = String(payload.subscription_id ?? "");
  const contact = typeof row.contact === "string" ? row.contact : "";
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId) || !EMAIL_RE.test(contact)) {
    return null;
  }
  try {
    const { data: member } = await admin.from(
      "venue_membership_subscriptions",
    ).select("member_token_hash").eq("id", subscriptionId).maybeSingle();
    const token = await rederiveVenueMemberToken({
      subscriptionId,
      storedHashHex: typeof member?.member_token_hash === "string"
        ? member.member_token_hash
        : null,
      ring,
    });
    if (token === null) {
      console.warn("[notify-outbox-drain] venue_member_link_omitted", {
        outbox_id: row.id ?? null,
        reason: "token_not_derivable",
      });
      return null;
    }
    return buildVenueMemberUrl({
      origin: resolveVenueVisitOrigin(env),
      subscriptionId,
      token,
    });
  } catch {
    console.warn("[notify-outbox-drain] venue_member_link_omitted", {
      outbox_id: row.id ?? null,
      reason: "member_link_failed",
    });
    return null;
  }
}

/**
 * #4490 spec 08 O1 (T20): a Till receipt, read when it is SENT. The receipt
 * (snapshot plus refunds since) goes into the payload for the itemised email;
 * the private link is re-derived from the payment id and checked against the
 * stored hash. Null link when none can be built: the receipt still goes.
 */
export async function resolveTillReceiptDispatch(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
  env: (name: string) => string | undefined = visitOriginEnv,
  ring: VenueReservationManageKeyRing = readVenueReservationManageKeyRing(),
): Promise<{ receipt: Record<string, unknown> | null; url: string | null }> {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const paymentId = String(payload.till_payment_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return { receipt: null, url: null };
  const { data, error } = await admin.rpc(
    "issue_4490_till_receipt_link_facts",
    { p_payment_id: paymentId },
  );
  // A failed read retries the row (the email must carry its lines).
  if (error) throw new Error("till_receipt_lookup_failed");
  const facts = (data as Record<string, unknown> | null) ?? {};
  const receipt = facts.receipt && typeof facts.receipt === "object"
    ? facts.receipt as Record<string, unknown>
    : null;
  try {
    const token = await rederiveTillReceiptToken({
      paymentId,
      storedHashHex: typeof facts.tokenHashHex === "string"
        ? facts.tokenHashHex
        : null,
      ring,
    });
    if (token === null) {
      console.warn("[notify-outbox-drain] till_receipt_link_omitted", {
        outbox_id: row.id ?? null,
        reason: "token_not_derivable",
      });
      return { receipt, url: null };
    }
    return {
      receipt,
      url: buildTillReceiptUrl({
        origin: resolveVenueVisitOrigin(env),
        paymentId,
        token,
      }),
    };
  } catch {
    console.warn("[notify-outbox-drain] till_receipt_link_omitted", {
      outbox_id: row.id ?? null,
      reason: "receipt_link_failed",
    });
    return { receipt, url: null };
  }
}

interface GenericBuyerLinkRequest {
  kind: BuyerLinkKind;
  sourceId: string;
}

export function genericBuyerLinkRequest(
  row: Record<string, unknown>,
): GenericBuyerLinkRequest | null {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const category = String(row.category_key ?? "");
  const from = (key: string): string => String(payload[key] ?? "").trim();
  const hasMessageTimezone = typeof payload.timezone === "string" &&
    payload.timezone.trim().length > 0;

  if (
    hasMessageTimezone &&
    (category === "buyer_event_reminder" ||
      category === "buyer_event_updated" ||
      category === "buyer_purchase_confirmation" ||
      // #3281 3e: the meeting point text links to the booking.
      category === "buyer_meeting_point_sent")
  ) {
    const sourceId = from("order_id");
    return sourceId ? { kind: "order", sourceId } : null;
  }
  if (
    hasMessageTimezone &&
    [
      "buyer_reservation_confirmed",
      "buyer_reservation_changed",
      "buyer_reservation_cancelled",
      "buyer_reservation_reminder",
    ].includes(category)
  ) {
    const sourceId = from("reservation_id");
    return sourceId ? { kind: "reservation", sourceId } : null;
  }
  if (
    category === "buyer_venue_order_receipt" ||
    // #4490 spec 08 O5 (T16): the same claim subject, built at send time.
    category === "buyer_venue_order_sold_out"
  ) {
    const sourceId = from("venue_order_id");
    return sourceId ? { kind: "venue_order", sourceId } : null;
  }
  if (category === "buyer_door_receipt") {
    const sourceId = from("order_id");
    return sourceId ? { kind: "order", sourceId } : null;
  }
  if (category === "buyer_ticket_sent") {
    const sourceId = from("ticket_id");
    return sourceId ? { kind: "ticket", sourceId } : null;
  }
  return null;
}

const PURCHASE_ROUTE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * #4063 — reminder pushes open the owned pass itself, already in door mode.
 * The outbox payload is internal and richer than the provider-safe payload, but
 * the route still accepts only a UUID from the expected field and category.
 */
export function purchaseReminderDeepLink(
  row: Record<string, unknown>,
): string | null {
  const payload = (row.payload as Record<string, unknown> | null) ?? {};
  const category = String(row.category_key ?? "");
  const route = category === "buyer_event_reminder"
    ? { kind: "order", id: payload.order_id, door: true }
    // #3281 3e: a meeting point opens the booking (its stops and the words).
    : category === "buyer_meeting_point_sent"
    ? { kind: "order", id: payload.order_id, door: false }
    : category === "buyer_reservation_reminder"
    ? { kind: "reservation", id: payload.reservation_id, door: true }
    // #4490 Explorer W2: a guest's venue message opens that booking, plan or
    // waitlist place in Purchases (never the venue's own people's messages).
    : isVenueBookingCategory(category) && !isVenueHostCategory(category)
    ? { kind: "venue_booking", id: payload.venue_group_id, door: false }
    : isVenueMembershipCategory(category)
    ? { kind: "venue_membership", id: payload.subscription_id, door: false }
    : isVenueWaitlistCategory(category)
    ? { kind: "venue_waitlist", id: payload.waitlist_id, door: false }
    : null;
  if (route === null || typeof route.id !== "string") return null;
  const id = route.id.trim();
  if (!PURCHASE_ROUTE_ID.test(id)) return null;
  return `com.mingla.app.v2://purchases/${route.kind}/${id}${
    route.door ? "?door=1" : ""
  }`;
}

export async function resolveGenericBuyerMessageLink(
  // deno-lint-ignore no-explicit-any
  admin: any,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const request = genericBuyerLinkRequest(row);
  if (request === null) return {};
  const link = await resolveBuyerLink(admin, request);
  return {
    message_link_url: link.url,
    message_link_display: link.display,
    message_link_claimed: link.claimed,
    message_link_fallback: link.fallback,
  };
}

// What happened to one generic row.
export type GenericOutcome = "done" | "failed";

// deno-lint-ignore no-explicit-any
export async function processGeneric(
  admin: any,
  row: Record<string, unknown>,
  url: string,
  key: string,
): Promise<boolean> {
  return (await processGenericOutcome(admin, row, url, key)) === "done";
}

const SETTINGS_UNREAD = "alert_settings_unavailable";
/** Its email or text has not been tried: whether this person may get it could not be read either. */
const ADDRESS_UNTRIED = "email or text not tried";

/** The email or text in this answer was not tried. */
const untried = (answer: Record<string, unknown> | null) =>
  Array.isArray(answer?.deliveries) && answer.deliveries.some((d) => d?.untried === true);
/** What such an answer, or a refused one, leaves in the queue's own line. */
function refusal(status: number, answer: Record<string, unknown> | null, otherwise: string): Error {
  const reason = typeof answer?.reason === "string" ? answer.reason : otherwise;
  return new Error(`notify-dispatch ${status}: ${untried(answer) ? `${ADDRESS_UNTRIED}: ` : ""}${reason}`);
}

/** Nobody could read this alert's settings, or the person's opt-outs, so nothing was tried: it costs no try, and it
 *  waits as long as that lasts. A minute at first, then as long again as it has waited, up to 15. */
// deno-lint-ignore no-explicit-any
async function waitForSettings(admin: any, row: Record<string, unknown>, why: unknown): Promise<boolean> {
  if (!(why instanceof Error) || !(waitsForSettings(why.message) || waitsForOptOuts(why.message))) return false;
  const since = Date.parse(String(row.parked_at ?? ""));
  // An email or text goes the minute it may, however long that took.
  const waited = Number.isFinite(since) && !waitsForOptOuts(why.message) ? Date.now() - since : 0;
  await admin.from("notification_outbox").update({
    status: "retry_wait",
    next_attempt_at: new Date(Date.now() + Math.min(Math.max(waited, 60_000), 15 * 60_000)).toISOString(),
    last_error: why.message,
    // Since when, for Needs attention in Admin.
    parked_at: Number.isFinite(since) ? row.parked_at : new Date().toISOString(),
  }).eq("id", row.id).eq("status", "processing");
  return true;
}
const waitsForSettings = (line: string) => line.endsWith(`: ${SETTINGS_UNREAD}`);
const waitsForOptOuts = (line: string) => line.includes(`: ${ADDRESS_UNTRIED}: `);

// I-4931-WAITING-DOES-NOT-FLOOD (#4931): What waits for unreadable settings is asked for with one read per run, never sent on its way to find out, so the other alerts of that minute are not held up.
/** Whether alert settings can be read again. After one failure the answer for this run is no. */
// deno-lint-ignore no-explicit-any
export const settingsReader = (admin: any) => reader(admin, "push_alert_rule_v1", { p_kind: "business.order_paid" });
/** The same for whether a person may get an email or a text. Only that it answers counts here: each one is asked for again before it goes. */
// deno-lint-ignore no-explicit-any
export const optOutsReader = (admin: any) =>
  reader(admin, "can_send", { p_user_id: null, p_category_key: "buyer_purchase_confirmation", p_channel: "email", p_contact: "nobody@example.com" });

// deno-lint-ignore no-explicit-any
function reader(admin: any, name: string, args: Record<string, unknown>): () => Promise<boolean> {
  let failed = false;
  return async () => {
    if (failed) return false;
    try {
      const { error } = await admin.rpc(name, args);
      failed = !!error;
    } catch {
      failed = true;
    }
    return !failed;
  };
}

/** They were taken off the brand, or off its money, while this waited, or it is no longer true: nothing goes. */
// deno-lint-ignore no-explicit-any
async function notTheirs(admin: any, id: string, why = "not_theirs"): Promise<GenericOutcome> {
  await admin.from("notification_outbox").update({
    status: "done",
    processed_at: new Date().toISOString(),
    next_attempt_at: null,
    last_error: why,
  }).eq("id", id).eq("status", "processing");
  return "done";
}

// deno-lint-ignore no-explicit-any
export async function processGenericOutcome(
  admin: any,
  row: Record<string, unknown>,
  url: string,
  key: string,
  settingsRead = settingsReader(admin),
  optOutsRead = optOutsReader(admin),
): Promise<GenericOutcome> {
  const id = row.id as string;
  // I-4931-NOT-AFTER-ITS-MOMENT (#4931): An alert that is only true for a while (momentEnds.ts) is never sent after its end. It is recorded as expired, not as sent.
  const end = momentEnd(row);
  if (end !== null && end <= Date.now()) {
    await admin.from("notification_outbox").update({
      status: "done",
      processed_at: new Date().toISOString(),
      next_attempt_at: null,
      last_error: "expired",
    }).eq("id", id).eq("status", "processing");
    // The alert's own numbers count people by this line, so it may not say sent.
    const person = String(row.category_key).endsWith("custom_alert") ? (row.payload as { person_id?: number }).person_id : null;
    if (person) {
      await admin.from("custom_alert_people").update({ state: "dropped", reason: "event_begun" }).eq("id", person).eq("state", "sent");
    }
    return "done";
  }
  // I-4931-EMAIL-WAITS-FOR-OPT-OUTS-ONLY (#4931): An email or text that could not go because can_send could not be read goes as soon as can_send answers, also while alert settings still cannot be read. It never goes without that answer.
  const line = String(row.last_error ?? "");
  if (
    (waitsForSettings(line) || waitsForOptOuts(line)) &&
    !(waitsForSettings(line) && await settingsRead()) && !(waitsForOptOuts(line) && await optOutsRead())
  ) {
    await waitForSettings(admin, row, new Error(line));
    return "failed";
  }
  // The queue every guest moment goes through (guest_moment_enqueue_v1), named after the hold it
  // was first made for (#3720). Nothing waits for the morning any more (#4931). The payload carries
  // the original type/title/body under `legacy`; it is sent on the legacy contract.
  if (row.category_key === "legacy_quiet_hours_push") {
    const stored = (row.payload as { legacy?: Record<string, unknown> } | null)
      ?.legacy;
    if (!stored || typeof stored !== "object") {
      await admin.from("notification_outbox").update({
        status: "failed",
        last_error: "legacy_quiet_hours_payload_missing",
        processed_at: new Date().toISOString(),
      }).eq("id", id).eq("status", "processing");
      return "failed";
    }
    try {
      if (!(await moneyAlertTheirs(admin, row))) return await notTheirs(admin, id);
      // #4931: it may have waited in the queue. Cancelled since, or no longer going: say nothing.
      if (stored.type === "event_reminder_guest" || stored.type === "followed_brand_event") {
        const { data: stillTrue } = await admin.rpc("guest_moment_still_true_v1", {
          p_type: stored.type,
          p_user_id: stored.userId,
          p_data: stored.data ?? {},
        });
        if (stillTrue === false) {
          await admin.from("notification_outbox").update({
            status: "done",
            processed_at: new Date().toISOString(),
            next_attempt_at: null,
            last_error: "no_longer_true",
          }).eq("id", id).eq("status", "processing");
          return "done";
        }
      }
      const res = await fetch(`${url}/functions/v1/notify-dispatch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        // #4931: a guest moment is queued before it has an inbox row, so it
        // stores quietHoursRetry: false and notify-dispatch writes the row.
        body: JSON.stringify({
          quietHoursRetry: true,
          ...stored,
          ...(row.contact ? { contact: row.contact } : {}),
          queued_at: row.created_at,
        }),
      });
      const result = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok || result.success === false || untried(result)) throw refusal(res.status, result, "failed");
      await admin.from("notification_outbox").update({
        status: "done",
        processed_at: new Date().toISOString(),
        next_attempt_at: null,
        last_error: null,
      }).eq("id", id).eq("status", "processing");
      return "done";
    } catch (err) {
      if (await waitForSettings(admin, row, err)) return "failed";
      const attempts = ((row.attempts as number) ?? 0) + 1;
      await admin.from("notification_outbox").update({
        status: attempts >= 3 ? "failed" : "retry_wait",
        attempts,
        next_attempt_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        last_error: err instanceof Error ? err.message : String(err),
      }).eq("id", id).eq("status", "processing");
      console.error(
        "[notify-outbox-drain] guest moment failed for",
        id,
        err,
      );
      return "failed";
    }
  }

  let brandName = "Mingla";
  if (row.brand_id) {
    const { data: brand } = await admin.from("brands").select("name")
      .eq("id", row.brand_id).maybeSingle();
    if (brand?.name && typeof brand.name === "string") brandName = brand.name;
  }
  const payload: Record<string, unknown> = {
    ...((row.payload as Record<string, unknown>) ?? {}),
    brand_name: brandName,
    ...await resolveGenericBuyerMessageLink(admin, row),
  };
  let contact = (row.contact as string | null | undefined) ?? null;
  let reservationManageUrl: string | null = null;
  try {
    if (!(await moneyAlertTheirs(admin, row))) return await notTheirs(admin, id);
    // #5022: blocked, gone, switched off or no longer so since it was written: say nothing. Else what it says today.
    const loyalty = await loyaltyMessageCheck(admin, row);
    if (!loyalty) return await notTheirs(admin, id, "no_longer_true");
    Object.assign(payload, loyalty);
    contact = await resolveIssue3720Contact(admin, row);
    // #4255 W4: names and excerpts for a team push, resolved from the ids
    // (the outbox row itself keeps ids only). A failed read retries the row.
    Object.assign(payload, await resolveTeamPushText(admin, row));
    if (row.category_key === "buyer_reservation_confirmed") {
      const confirmation = await resolveReservationConfirmationDispatch(
        admin,
        row,
      );
      contact = confirmation.contact;
      reservationManageUrl = confirmation.manageUrl;
    }
    let venueVisitUrl: string | null = null;
    if (isVenueBookingCategory(String(row.category_key ?? ""))) {
      const venue = await resolveVenueBookingDispatch(admin, row);
      Object.assign(payload, venue.facts);
      venueVisitUrl = venue.visitUrl;
      // #4490 P3 fix: a balance reminder whose balance was paid before it
      // went out is not sent ("N0 is left to pay").
      if (
        venueBalanceAlreadyPaid(String(row.category_key ?? ""), venue.facts)
      ) {
        await admin.from("notification_outbox").update({
          status: "done",
          processed_at: new Date().toISOString(),
          next_attempt_at: null,
          last_error: "balance_already_paid",
        }).eq("id", id);
        return "done";
      }
    }
    if (isVenueMembershipCategory(String(row.category_key ?? ""))) {
      venueVisitUrl = await resolveVenueMemberDispatch(admin, row);
    }
    // #5022: a guest who was paid back, or whose refund is on its way again,
    // is not told that it did not go through. The message names what is owed now.
    if (row.category_key === "buyer_till_refund_failed") {
      const owed = payload.refund_event_id === undefined
        ? await admin.rpc("issue_5022_till_refund_notice_amount", { p_move_id: payload.till_refund_move_id })
        : await admin.rpc("issue_5022_order_refund_notice_amount", { p_outbox_id: id });
      if (owed.error) throw new Error("till_refund_notice_unreadable");
      if (owed.data === "wait") {
        // Another message about this order is still being sent, and what this one may name depends on it.
        await admin.from("notification_outbox").update({
          status: "retry_wait",
          next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
          last_error: "other_message_open",
        }).eq("id", id).eq("status", "processing");
        return "failed";
      }
      if (typeof owed.data === "string" && owed.data !== "") {
        payload.amount = owed.data;
      } else {
        await admin.from("notification_outbox").update({
          status: "done",
          processed_at: new Date().toISOString(),
          next_attempt_at: null,
          last_error: "refund_sorted",
        }).eq("id", id);
        return "done";
      }
    }
    // #5022: money that cannot go back on the card is not said to be on its way there.
    if (row.category_key === "buyer_venue_order_sold_out" && Number(payload.refund_minor) > 0) {
      const { data, error } = await admin.from("venue_orders").select("refund_card_closed").eq("id", payload.venue_order_id).maybeSingle();
      if (error) throw new Error("order_card_unreadable");
      payload.card_closed = data?.refund_card_closed === true;
    }
    let tillReceiptUrl: string | null = null;
    if (row.category_key === TILL_RECEIPT_CATEGORY) {
      const till = await resolveTillReceiptDispatch(admin, row);
      if (till.receipt !== null) payload.receipt = till.receipt;
      tillReceiptUrl = till.url;
    }
    // #4490 Explorer W1: the app link leads the email and rides in the text.
    const venueApp = await resolveVenueAppLink(admin, row);
    if (venueApp !== null) payload.venue_app_link_display = venueApp.display;
    const unsubscribeToken = await loyaltyUnsubscribeToken(row, contact);
    const deepLink = typeof payload.deep_link === "string"
      ? payload.deep_link
      : purchaseReminderDeepLink(row);
    const res = await fetch(`${url}/functions/v1/notify-dispatch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        category_key: row.category_key,
        user_id: row.user_id ?? null,
        ...(row.brand_id ? { brand_id: row.brand_id } : {}),
        contact,
        payload,
        idempotency_key: row.idempotency_key,
        queued_at: row.created_at,
        country_code: row.country_code ?? null,
        deep_link: deepLink,
        // #3392 — in transit only; see resolveReservationConfirmationDispatch.
        ...(reservationManageUrl
          ? { reservation_manage_url: reservationManageUrl }
          : {}),
        // #4490 — in transit only; see resolveVenueBookingDispatch.
        ...(venueVisitUrl ? { venue_visit_url: venueVisitUrl } : {}),
        ...(venueApp ? { venue_app_url: venueApp.url } : {}),
        // #4490 spec 08 O1 — in transit only; see resolveTillReceiptDispatch.
        ...(tillReceiptUrl ? { till_receipt_url: tillReceiptUrl } : {}),
        // #5022 — in transit only: signs a promotion's unsubscribe link.
        ...(unsubscribeToken ? { unsubscribe_token: unsubscribeToken } : {}),
      }),
    });
    const envelope = await readBoundedSuccessEnvelope(res);
    const requiresDurableTerminalEnvelope = ISSUE_3720_DURABLE_CATEGORIES.has(
      String(row.category_key ?? ""),
    );
    if (
      !res.ok || untried(envelope) ||
      (requiresDurableTerminalEnvelope && !dispatchEnvelopeIsTerminal(envelope))
    ) {
      throw refusal(res.status, envelope, "non_terminal_delivery");
    }
    await admin.from("notification_outbox").update({
      status: "done",
      processed_at: new Date().toISOString(),
      next_attempt_at: null,
      last_error: null,
    }).eq("id", id);
    return "done";
  } catch (err) {
    if (await waitForSettings(admin, row, err)) return "failed";
    const attempts = ((row.attempts as number) ?? 0) + 1;
    const loyalty = isLoyaltyCategory(String(row.category_key));
    const terminal = !loyalty && attempts >= 3;
    await admin.from("notification_outbox").update({
      status: terminal ? "failed" : "retry_wait",
      attempts,
      next_attempt_at: terminal
        ? null
        : new Date(Date.now() + (loyalty ? loyaltyRetryMs(attempts) : Math.min(15 * 60_000, 60_000 * 2 ** attempts)))
          .toISOString(),
      processed_at: terminal ? new Date().toISOString() : null,
      last_error: err instanceof Error ? err.message : String(err),
    }).eq("id", id);
    console.error("[notify-outbox-drain] dispatch failed for", id, err);
    return "failed";
  }
}

// deno-lint-ignore no-explicit-any
async function completeSource(admin: any, input: {
  deliveryId: string;
  claimId: string;
  outcome: string;
  providerMessageId: string | null;
  safeCode: string | null;
}) {
  await admin.rpc("complete_source_refund_notification_delivery", {
    p_delivery_id: input.deliveryId,
    p_claim_id: input.claimId,
    p_outcome: input.outcome,
    p_provider_message_id: input.providerMessageId,
    p_safe_code: input.safeCode,
    p_now: new Date().toISOString(),
  });
}

// deno-lint-ignore no-explicit-any
// #1529 — EXPORTED so the country-derivation and policy-skip behaviour can be
// driven directly by a test with a fake client, instead of being asserted from
// source text. A grep-style check on this file would pass vacuously; only
// executing it proves the dispatch body actually carries the derived country.
export async function processSource(
  admin: any,
  row: Record<string, unknown>,
  url: string,
  key: string,
  settingsRead = settingsReader(admin),
) {
  // #4931: asked before the claim, because the claim is what counts as a try and there are only 4.
  if ((row.channel === "inapp" || row.channel === "push") && !await settingsRead()) {
    await waitForSettings(admin, row, new Error(`notify-dispatch: ${SETTINGS_UNREAD}`));
    return false;
  }
  const claimId = crypto.randomUUID();
  const { data: claim, error: claimError } = await admin.rpc(
    "claim_source_refund_notification_delivery",
    {
      p_outbox_id: row.id,
      p_claim_id: claimId,
      p_contract_version: 9,
      p_now: new Date().toISOString(),
    },
  );
  if (claimError || claim?.outcome !== "claimed") {
    if (claim?.outcome === "already_accepted") {
      await admin.from("notification_outbox").update({
        status: "done",
        processed_at: new Date().toISOString(),
      }).eq("id", row.id);
    }
    return false;
  }
  const deliveryId = String(claim.deliveryId);
  try {
    const actualPayloadFingerprint = await sourceRefundPayloadFingerprint({
      payload: (row.payload as Record<string, unknown>) ?? {},
      category: String(row.category_key ?? ""),
      audience: String(claim.audience) as "buyer" | "brand" | "ops",
      channel: String(claim.channel) as "inapp" | "push" | "email" | "sms",
      serializerVersion: Number(claim.serializerVersion),
    });
    if (
      !constantTimeEqual(
        actualPayloadFingerprint,
        String(claim.payloadFingerprint),
      )
    ) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "payload_changed",
        providerMessageId: null,
        safeCode: "payload_changed",
      });
      return false;
    }
    const { data: resolved, error: resolveError } = await admin.rpc(
      "resolve_source_refund_notification_recipient",
      { p_delivery_id: deliveryId, p_claim_id: claimId },
    );
    if (resolveError || !resolved) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "terminal_unsent",
        providerMessageId: null,
        safeCode: "invalid_recipient",
      });
      return false;
    }
    const channel = String(claim.channel) as "inapp" | "push" | "email" | "sms";
    const contact = (channel === "email" || channel === "sms") &&
        typeof resolved.recipient === "string"
      ? normalizeSourceRefundRecipient(
        channel === "sms" ? "sms" : "email",
        resolved.recipient,
      )
      : null;
    if ((channel === "email" || channel === "sms") && !contact) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "skipped",
        providerMessageId: null,
        safeCode: "no_contact",
      });
      return true;
    }
    if (contact) {
      const recipientKeys = readSourceRefundRecipientKeys();
      const recipientKey = [
        recipientKeys.current,
        recipientKeys.previous,
      ].find((slot) => slot?.kid === claim.recipientKeyId);
      if (!recipientKey) throw new Error("recipient_key_unavailable");
      const actual = await sourceRefundRecipientFingerprint({
        key: recipientKey,
        channel: channel as "email" | "sms",
        recipient: contact,
      });
      if (!constantTimeEqual(actual, String(claim.recipientFingerprint))) {
        await completeSource(admin, {
          deliveryId,
          claimId,
          outcome: "terminal_unsent",
          providerMessageId: null,
          safeCode: "invalid_recipient",
        });
        return false;
      }
    }

    let attentionUrl: string | null = null;
    if (
      (row.payload as Record<string, unknown> | null)?.state ===
        "needs_attention" &&
      typeof resolved.keyId === "string"
    ) {
      const tokenKeys = readSourceRefundAttentionKeyRing();
      const tokenKey = [tokenKeys.current, tokenKeys.previous].find((slot) =>
        slot?.kid === resolved.keyId
      );
      if (!tokenKey) throw new Error("attention_key_unavailable");
      const token = await deriveSourceRefundAttentionToken({
        refundId: String(claim.refundId),
        generation: Number(claim.generation),
        key: tokenKey,
      });
      attentionUrl = `https://host.usemingla.com/refund/${
        String(claim.refundId)
      }/attention#attentionToken=${encodeURIComponent(token)}`;
    }
    let response: Response;
    try {
      response = await fetch(`${url}/functions/v1/notify-dispatch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          contract_version: 9,
          category_key: row.category_key,
          user_id: row.user_id ?? null,
          contact,
          payload: {
            ...((row.payload as Record<string, unknown>) ?? {}),
            brand_name: row.brand_name_snapshot ?? "Mingla",
          },
          idempotency_key: row.idempotency_key,
          // #1529 — DERIVE AT THE DRAIN, because this pool structurally cannot
          // carry a country on the outbox row. #1221 deliberately writes
          // `contact: null` for source-refund notifications and keeps the
          // plaintext recipient out of the outbox entirely — only an HMAC
          // fingerprint is persisted, and the real recipient is recovered here
          // by `resolve_source_refund_notification_recipient` and normalised a
          // few lines above. Writing a country at enqueue would mean putting
          // recipient PII into a table that was built to hold none, which would
          // regress #1221's privacy design. So `row.country_code` is ALWAYS
          // NULL for this pool and deriving from the resolved contact is the
          // only correct answer. Non-SMS channels keep the column as-is.
          country_code: channel === "sms"
            ? countryFromE164(contact)
            : row.country_code ?? null,
          requested_channel: channel,
          delivery_id: deliveryId,
          delivery_claim_id: claimId,
          attention_url: attentionUrl,
        }),
      });
    } catch {
      await admin.rpc("classify_source_refund_notification_failure", {
        p_delivery_id: deliveryId,
        p_claim_id: claimId,
        p_safe_code: "dispatch_unavailable",
        p_certainty: "derive",
        p_now: new Date().toISOString(),
      });
      return false;
    }
    if (response.status === 503) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "definitive_unsent_retryable",
        providerMessageId: null,
        safeCode: "dispatch_unavailable",
      });
      return false;
    }
    if (response.status === 422) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "terminal_unsent",
        providerMessageId: null,
        safeCode: "dispatch_rejected",
      });
      return false;
    }
    if (response.status === 409) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "definitive_unsent_retryable",
        providerMessageId: null,
        safeCode: "delivery_in_progress",
      });
      return false;
    }
    if (response.status === 500 || !response.ok) {
      await admin.rpc("classify_source_refund_notification_failure", {
        p_delivery_id: deliveryId,
        p_claim_id: claimId,
        p_safe_code: response.status === 500
          ? "source_dispatch_failed"
          : "dispatch_protocol_error",
        p_certainty: "derive",
        p_now: new Date().toISOString(),
      });
      return false;
    }
    const result = await readBoundedSuccessEnvelope(response);
    // #1529 — a POLICY SKIP terminates cleanly and must NOT touch ops_status.
    //
    // notify-dispatch now answers 200 {success:true, outcome:"skipped"} when a
    // market kill-switch (or a can_send suppression) deliberately stopped the
    // send. Without this branch that envelope falls through to the
    // `!accepted && !ambiguous` protocol-error path below and is recorded as a
    // delivery failure, which escalates the refund to `needs_review`.
    //
    // No SQL change is needed to make this correct:
    // `complete_source_refund_notification_delivery` already handles
    // p_outcome='skipped' properly — it sets the delivery to `skipped` and the
    // outbox row to `failed`, and crucially 'skipped' is NOT in the
    // ('ambiguous','failed_terminal') set that triggers the
    // `source_refunds.ops_status='needs_review'` update. The function was
    // always right; it was simply never handed the right outcome.
    const policySkipped = response.status === 200 &&
      result?.success === true &&
      result?.outcome === "skipped";
    if (policySkipped) {
      await completeSource(admin, {
        deliveryId,
        claimId,
        outcome: "skipped",
        providerMessageId: null,
        safeCode: typeof result?.reason === "string"
          ? result.reason
          : "provider_kill_switch_off",
      });
      return true;
    }
    const accepted = response.status === 200 &&
      result?.success === true &&
      (result?.outcome === "accepted" ||
        result?.outcome === "already_accepted");
    const ambiguous = response.status === 202 &&
      result?.success === false &&
      result?.outcome === "ambiguous_parked" &&
      result?.reason === "delivery_ambiguous";
    if (!accepted && !ambiguous) {
      await admin.rpc("classify_source_refund_notification_failure", {
        p_delivery_id: deliveryId,
        p_claim_id: claimId,
        p_safe_code: "dispatch_protocol_error",
        p_certainty: "derive",
        p_now: new Date().toISOString(),
      });
      return false;
    }
    await completeSource(admin, {
      deliveryId,
      claimId,
      outcome: accepted ? "accepted" : "acceptance_unknown",
      providerMessageId: accepted &&
          typeof result?.providerMessageId === "string"
        ? result.providerMessageId
        : null,
      safeCode: accepted ? null : "delivery_ambiguous",
    });
    return accepted;
  } catch {
    await admin.rpc("classify_source_refund_notification_failure", {
      p_delivery_id: deliveryId,
      p_claim_id: claimId,
      p_safe_code: "source_dispatch_failed",
      p_certainty: "derive",
      p_now: new Date().toISOString(),
    });
    return false;
  }
}

/** A run lasts a little past the minute, so the next one takes over without a gap. Two at once are safe: the database keeps the pace and hands each person to one of them. */
export const NEWS_RUN_MS = 65_000;

// I-4931-NEWS-LANE-APART (#4931): News and custom alerts are sent by a run of their own, ten people at a time, at the pace the database hands them out. It answers before it sends, because the database's web caller waits for a whole batch of answers before it makes the next call.
/** Send news and custom alerts until nobody is due, the lane is off or the time is up. */
export async function runNewsLane(
  // deno-lint-ignore no-explicit-any
  admin: any,
  url: string,
  key: string,
  clock = { now: Date.now, sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) },
): Promise<{ processed: number; failed: number }> {
  const end = clock.now() + NEWS_RUN_MS;
  const [settingsRead, optOutsRead] = [settingsReader(admin), optOutsReader(admin)];
  let processed = 0;
  let failed = 0;
  while (clock.now() < end) {
    const { data, error } = await admin.rpc("claim_notification_news_v1", { p_limit: 10 });
    if (error) {
      console.error("[notify-outbox-drain] news lane could not take its people", error.message);
      break;
    }
    const claimed = clock.now();
    const outcomes = await Promise.all(
      (data.rows as Record<string, unknown>[]).map((row) => processGenericOutcome(admin, row, url, key, settingsRead, optOutsRead)),
    );
    for (const outcome of outcomes) outcome === "done" ? processed++ : failed++;
    if (!data.on || data.next_in_ms === null) break;
    const next = Math.max(claimed + data.next_in_ms, clock.now());
    if (next >= end) break;
    await clock.sleep(next - clock.now());
  }
  if (processed + failed > 0) console.log("[notify-outbox-drain] news", { processed, failed });
  return { processed, failed };
}

/** Ten people every four seconds. The database holds all runs together to 150 a minute. */
export const LOYALTY_RUN = { ms: 58_000, take: 10, every: 4_000, atOnce: 3 };

// I-5022-LOYALTY-LANE-APART (declared in 20290415000000): loyalty messages are sent by a run of their own, so a notice to thousands never stands in front of a ticket or a refund, and a slow one never uses up the time the others have.
/** Start that run when something is due. Never throws: the other messages don't wait for this. */
// deno-lint-ignore no-explicit-any
export async function startLoyaltyLane(admin: any, url: string, key: string): Promise<void> {
  try {
    if (!(await takeLoyaltyMessages(admin, 0)).more) return;
    const res = await fetch(`${url}/functions/v1/notify-outbox-drain`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ mode: "loyalty" }),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`loyalty_lane ${res.status}`);
  } catch (error) {
    console.error("[notify-outbox-drain] loyalty lane not started", error instanceof Error ? error.message : "threw");
  }
}

/** Send loyalty messages until nobody is due or the time is up. */
export async function runLoyaltyLane(
  // deno-lint-ignore no-explicit-any
  admin: any,
  url: string,
  key: string,
  clock = { now: Date.now, sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) },
): Promise<{ processed: number; failed: number }> {
  const end = clock.now() + LOYALTY_RUN.ms;
  const [settingsRead, optOutsRead] = [settingsReader(admin), optOutsReader(admin)];
  const count = { processed: 0, failed: 0 };
  const going = new Set<Promise<void>>();
  for (let next = clock.now(); next < end; await clock.sleep(Math.max(0, next - clock.now()))) {
    next = clock.now() + LOYALTY_RUN.every;
    let taken;
    try {
      taken = await takeLoyaltyMessages(admin, LOYALTY_RUN.take);
    } catch (error) {
      console.error("[notify-outbox-drain] loyalty lane could not take its messages", error instanceof Error ? error.message : "threw");
      break;
    }
    const batch: Promise<void> = Promise.all(taken.rows.map(async (row) => {
      const outcome = await processGenericOutcome(admin, row, url, key, settingsRead, optOutsRead).catch(() => "failed" as const);
      outcome === "done" ? count.processed++ : count.failed++;
    })).then(() => void going.delete(batch));
    going.add(batch);
    if (!taken.more) break;
    // A slow provider slows this down too.
    if (going.size >= LOYALTY_RUN.atOnce) await Promise.race(going);
  }
  await Promise.all(going);
  if (count.processed + count.failed > 0) console.log("[notify-outbox-drain] loyalty", count);
  return count;
}

/**
 * #5022: the database holds the guest's "your refund didn't go through" until
 * a version that knows these words asks for it, so an older one cannot send it
 * without them. A failure here leaves them held for the next run.
 */
// deno-lint-ignore no-explicit-any
export async function releaseHeldRefundMessages(admin: any): Promise<void> {
  const { error } = await admin.from("notification_outbox")
    .update({ status: "pending", next_attempt_at: null })
    .eq("category_key", "buyer_till_refund_failed").eq("status", "retry_wait")
    .eq("next_attempt_at", "infinity");
  if (error) console.error("[notify-outbox-drain] refund_messages_still_held", { code: error.code ?? null });
}

export async function handleNotifyOutboxDrain(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) return json({ error: "server_misconfigured" }, 500);
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!constantTimeEqual(authHeader, `Bearer ${key}`)) {
    return json({ error: "unauthorized" }, 401);
  }
  const url = Deno.env.get("SUPABASE_URL");
  if (!url) return json({ error: "server_misconfigured" }, 500);
  const admin = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const body = await req.json().catch(() => null) as { mode?: unknown } | null;
  if (body?.mode === "news" || body?.mode === "loyalty") {
    const run = body.mode === "news" ? runNewsLane(admin, url, key) : runLoyaltyLane(admin, url, key);
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil(promise: Promise<unknown>): void } }).EdgeRuntime;
    if (!runtime) return json({ ok: true, ...await run });
    runtime.waitUntil(run);
    return json({ ok: true, started: true }, 202);
  }

  await releaseHeldRefundMessages(admin);
  const loyaltyLane = startLoyaltyLane(admin, url, key);
  const [{ data: firstGeneric, error: genericError }, {
    data: firstSource,
    error: sourceError,
  }] = await Promise.all([
    admin.rpc("claim_notification_outbox", { p_limit: GENERIC_RESERVE }),
    admin.rpc("claim_source_refund_notification_outbox", {
      p_limit: SOURCE_RESERVE,
      p_contract_version: 9,
      p_worker_id: crypto.randomUUID(),
      p_now: new Date().toISOString(),
    }),
  ]);
  const generic = genericError
    ? []
    : [...(firstGeneric ?? [])] as Array<Record<string, unknown>>;
  const source = sourceError
    ? []
    : [...(firstSource ?? [])] as Array<Record<string, unknown>>;
  const borrow = dualPoolBorrowLimits(generic.length, source.length);
  if (borrow.source > 0 && !sourceError) {
    const { data } = await admin.rpc(
      "claim_source_refund_notification_outbox",
      {
        p_limit: borrow.source,
        p_contract_version: 9,
        p_worker_id: crypto.randomUUID(),
        p_now: new Date().toISOString(),
      },
    );
    source.push(...(data ?? []));
  }
  if (borrow.generic > 0 && !genericError) {
    const { data } = await admin.rpc("claim_notification_outbox", {
      p_limit: borrow.generic,
    });
    generic.push(...(data ?? []));
  }
  // #4931: beside the queue, so neither waits for the other or fails with it.
  const disputeTickets = runDisputeTickets(admin, url, key);
  if (generic.length + source.length === 0) {
    await Promise.all([disputeTickets, loyaltyLane]);
    return json({ ok: true, processed: 0, failed: 0 });
  }
  let processed = 0;
  let failed = 0;
  const [settingsRead, optOutsRead] = [settingsReader(admin), optOutsReader(admin)];
  for (const item of interleave(generic, source)) {
    const outcome: GenericOutcome = item.kind === "generic"
      ? await processGenericOutcome(admin, item.row, url, key, settingsRead, optOutsRead)
      : (await processSource(admin, item.row, url, key, settingsRead) ? "done" : "failed");
    if (outcome === "done") processed++;
    else failed++;
  }
  await Promise.all([disputeTickets, loyaltyLane]);
  return json({
    ok: true,
    processed,
    failed,
    generic_claimed: generic.length,
    source_claimed: source.length,
  });
}

if (import.meta.main) {
  serve(handleNotifyOutboxDrain);
}
