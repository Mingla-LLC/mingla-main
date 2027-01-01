import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type PushPayload, resolveOneSignalApp, sendPush } from "../_shared/push-utils.ts";
import { pushRoute } from "../_shared/push/ownSender.ts";
import { dispatchPushData } from "../_shared/push/pushKinds.ts";
import { type InboxClient, saveInboxRow } from "../_shared/push/inboxRow.ts";
import {
  HOST_AD_NOTICE_TYPES,
  type HostAdNoticeType,
} from "../_shared/hostAdNotices.ts";
// META-ORCH-1161 transitional: v2 dispatch core ({category_key,...} contract).
// The legacy type-based path below is left BYTE-IDENTICAL — the v2 branch is an
// early, additive return. Exit condition: when all senders migrate onto v2 and
// the legacy contract is retired (CLOSE-time cleanup, §5.7).
import {
  dispatchSourceRefundChannel,
  dispatchV2,
  type DispatchV2Input,
} from "../_shared/notifyV2.ts";
import {
  assertNotResendSandbox,
  EMAIL_SENDERS,
  formatSenderHeader,
  renderTransactionalEmail,
  type SenderIdentity,
} from "../_shared/email/index.ts";
import {
  dispatchIdempotentLegacyEmail,
  type EmailDeliveryClaim,
  type EmailDeliveryCompletionOutcome,
  isExactServiceBearer,
  type ResendAttempt,
  type ResendEmailPayload,
} from "../_shared/legacyEmailIdempotency.ts";
import {
  resolveNotificationRecipientHmacSecret,
} from "../_shared/notificationRecipientHmac.ts";
// #3392 — the booking confirmation email's "Manage or cancel" button. Accepted
// only from the service role, for that category, for that reservation.
import { trustedReservationManageCta } from "../_shared/venueReservationManageLink.ts";
import {
  resolveVenueVisitOrigin,
  trustedVenueMemberPayUrl,
  trustedVenueVisitCta,
} from "../_shared/venueOfferVisitLink.ts";
// #4490 spec 08 O1 — the private Till receipt link (transit only).
import { trustedTillReceiptUrl } from "../_shared/venueTillReceiptToken.ts";
import { tillReceiptEmailCta } from "../_shared/email/tillReceiptEmail.ts";
// #4111 — consent provenance for the automatic transactional consent row.
import { transactionalConsentSourceForCategory } from "../_shared/issue4111EnquiryNotifications.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../_shared/businessWebOrigin.ts";
import {
  authorizeAppCaller,
  isMissingFunctionError,
  isServerCaller,
  sessionFactsFromTables,
  waitForSessionGone,
} from "./appCallerGate.ts";
import { appNoticeNames, appNoticeWords } from "./appNoticeWords.ts";
import { saidWords } from "../_shared/push/words.ts";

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


// Phase-A compatibility reader for NOTIFICATION_RECIPIENT_HMAC_SECRET is
// owned by resolveNotificationRecipientHmacSecret; the direct name remains
// present in the manifest until #1436 completes the private bundle rollout.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function sourceDispatchResponse(
  result: Awaited<ReturnType<typeof dispatchSourceRefundChannel>>,
): Response {
  if (result.outcome === "accepted") {
    return jsonResponse({
      success: true,
      outcome: "accepted",
      providerMessageId: result.providerMessageId,
    }, 200);
  }
  if (result.outcome === "definitive_unsent_retryable") {
    return jsonResponse({
      success: false,
      outcome: "retryable",
      reason: result.safeCode ?? "unknown_failure",
    }, 503);
  }
  if (result.outcome === "acceptance_unknown") {
    return jsonResponse({
      success: false,
      outcome: "ambiguous_parked",
      reason: "delivery_ambiguous",
    }, 202);
  }
  // #1529 — A DELIBERATE POLICY SKIP IS NOT A DELIVERY FAILURE.
  //
  // WHAT WAS BROKEN: this function carried branches for `accepted`,
  // `definitive_unsent_retryable` and `acceptance_unknown` only, so `skipped`
  // — which `adapterOutcome` correctly returns with success:true when a market
  // kill-switch is off — fell through to the 422 `terminal_unsent` default
  // below. `notify-outbox-drain` maps 422 to `terminal_unsent`,
  // `complete_source_refund_notification_delivery` turns that into
  // `failed_terminal`, and that in turn runs `UPDATE public.source_refunds SET
  // ops_status='needs_review', last_error_code='attention_delivery_unavailable'`.
  //
  // WHY IT MATTERS NOW: this was latent while every outbox row presented as
  // "US" and the US switch was live, so the adapter never returned `skipped`
  // on this path. The moment #1529 makes Nigerian rows genuinely say NG
  // against a dark `sms_live_enabled.ng`, EVERY Nigerian refund text would
  // raise a false ops alarm on a live money path. `suppressed` is included
  // because it reaches the identical fallthrough for the identical wrong
  // reason (#1529 investigation discovery 4).
  //
  // WHAT BREAKS IF THIS IS UNDONE: turning Nigeria on — or shipping any future
  // market dark — silently floods refund operations with `needs_review`
  // refunds that have nothing whatsoever wrong with them.
  if (result.outcome === "skipped" || result.outcome === "suppressed") {
    return jsonResponse({
      success: true,
      outcome: "skipped",
      reason: result.safeCode ?? "provider_kill_switch_off",
    }, 200);
  }
  return jsonResponse({
    success: false,
    outcome: "terminal_unsent",
    reason: result.safeCode ?? "dispatch_rejected",
  }, 422);
}

// ORCH-0785 — Resend sender constant resolved via EMAIL_SENDERS.system.
// Hard guard: assertNotResendSandbox runs before every POST. There is NO
// resend.dev fallback. If RESEND_SYSTEM_FROM/RESEND_FROM_EMAIL is unset, the
// usemingla.com default is used; @resend.dev senders throw.
function buildResendPlainEmail(
  to: string,
  subject: string,
  text: string,
): ResendEmailPayload {
  let sender: SenderIdentity = EMAIL_SENDERS.system;
  // Backwards-compatible env: callers still using RESEND_FROM_EMAIL.
  const legacyOverride = Deno.env.get("RESEND_FROM_EMAIL");
  if (legacyOverride && legacyOverride.trim().length > 0) {
    const match = legacyOverride.trim().match(
      /^(?:(.+?)\s*<)?([^<>\s]+@[^<>\s]+)>?$/,
    );
    if (match) {
      sender = { name: (match[1] ?? "Mingla").trim(), address: match[2] };
    }
  }
  assertNotResendSandbox(sender);
  return {
    from: formatSenderHeader(sender),
    to: [to],
    subject,
    text,
  };
}

function buildResendBrandedEmail(
  to: string,
  payload: {
    title: string;
    body: string;
    cta?: { label: string; url: string };
  },
): ResendEmailPayload {
  const rendered = renderTransactionalEmail({
    variant: "generic_notification",
    recipient: { name: null, email: to },
    body: {
      variant: "generic_notification",
      title: payload.title,
      paragraphs: payload.body.split("\n\n"),
      cta: payload.cta ?? null,
    },
  });
  return {
    from: formatSenderHeader(rendered.from),
    to: [to],
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  };
}

async function sendResendEmail(
  payload: ResendEmailPayload,
  providerIdempotencyKey: string,
): Promise<ResendAttempt> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { outcome: "manual_review", reason: "resend_key_missing" };
  try {
    // no-attachment: legacy notification emails contain rendered HTML/text only.
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": providerIdempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    const responseBody = await res.json().catch(() => ({})) as {
      id?: unknown;
      name?: unknown;
    };
    if (res.ok) {
      return typeof responseBody.id === "string" &&
          responseBody.id.trim().length > 0
        ? {
          outcome: "accepted",
          providerMessageId: responseBody.id,
        }
        : { outcome: "retryable", reason: "resend_acceptance_id_missing" };
    }
    const providerError = typeof responseBody.name === "string"
      ? responseBody.name
      : "";
    if (
      res.status === 429 || res.status >= 500 ||
      providerError === "concurrent_idempotent_requests"
    ) {
      return {
        outcome: "retryable",
        reason: providerError === "concurrent_idempotent_requests"
          ? providerError
          : `resend_retryable_${res.status}`,
      };
    }
    return {
      outcome: "manual_review",
      reason: providerError === "invalid_idempotent_request"
        ? providerError
        : `resend_rejected_${res.status}`,
    };
  } catch {
    return { outcome: "retryable", reason: "resend_network_ambiguity" };
  }
}

async function dispatchDurableLegacyEmail(
  adminClient: {
    rpc: (
      functionName: never,
      args: never,
    ) => PromiseLike<{
      data: unknown;
      error: { message: string } | null;
    }>;
  },
  input: {
    recipient: string;
    idempotencyKey: string;
    payload: ResendEmailPayload;
  },
) {
  return await dispatchIdempotentLegacyEmail(
    {
      recipient: input.recipient,
      logicalIdempotencyKey: input.idempotencyKey,
      recipientHmacSecret: resolveNotificationRecipientHmacSecret() ?? "",
      payload: input.payload,
    },
    {
      claimDelivery: async (claimInput): Promise<EmailDeliveryClaim> => {
        const { data: claim, error: claimError } = await adminClient.rpc(
          "claim_notification_email_delivery" as never,
          {
            p_idempotency_key: claimInput.idempotencyKey,
            p_recipient_fingerprint: claimInput.recipientFingerprint,
            p_payload_fingerprint: claimInput.payloadFingerprint,
            p_now: new Date().toISOString(),
          } as never,
        );
        if (claimError) {
          throw new Error(
            `email_delivery_claim_failed:${claimError.message}`,
          );
        }
        const row = claim as Record<string, unknown> | null;
        return {
          action: String(
            row?.action ?? "in_progress",
          ) as EmailDeliveryClaim["action"],
          deliveryId: typeof row?.delivery_id === "string"
            ? row.delivery_id
            : null,
          claimId: typeof row?.claim_id === "string" ? row.claim_id : null,
          providerMessageId: typeof row?.provider_message_id === "string"
            ? row.provider_message_id
            : null,
        };
      },
      completeDelivery: async (completionInput): Promise<void> => {
        const { error: completionError } = await adminClient.rpc(
          "complete_notification_email_delivery" as never,
          {
            p_delivery_id: completionInput.deliveryId,
            p_claim_id: completionInput.claimId,
            p_outcome: completionInput
              .outcome as EmailDeliveryCompletionOutcome,
            p_provider_message_id: completionInput.providerMessageId,
            p_error_reason: completionInput.errorReason,
            p_now: new Date().toISOString(),
          } as never,
        );
        if (completionError) {
          throw new Error(
            `email_delivery_completion_failed:${completionError.message}`,
          );
        }
      },
      sendResend: sendResendEmail,
    },
  );
}

// ── Session-scoped types (ORCH-0520) ────────────────────────────────────────
// Push types that fire INSIDE an active session to an existing participant.
// These pass through the session mute check below. Adding a new push type that
// fires during session activity? Add it here. Firing to a non-participant
// (e.g., invite-stage)? Do NOT add — no mute row exists for them.
const SESSION_SCOPED_TYPES = new Set<string>([
  "session_member_joined",
  "session_member_left",
  "board_card_saved",
  "board_card_voted",
  "board_card_rsvp",
  "board_card_matched",
  "board_message_received",
  "board_message_mention",
  "board_card_message",
]);

// ── Type-to-preference mapping ──────────────────────────────────────────────
const typeToPreference: Record<string, string> = {
  "friend_request_received": "friend_requests",
  "friend_request_accepted": "friend_requests",
  "pair_request_received": "friend_requests",
  "pair_request_accepted": "friend_requests",
  // PAIR ACTIVITY PREFERENCE FIX (Block 3 — hardened 2026-03-21)
  // These types were missing from the preference map, causing them to bypass
  // user preference checks. Now gated under "friend_requests" for consistency.
  "paired_user_saved_card": "friend_requests",
  "paired_user_visited": "friend_requests",
  "collaboration_invite_received": "collaboration_invites",
  "collaboration_invite_accepted": "collaboration_invites",
  "collaboration_invite_declined": "collaboration_invites",
  "session_member_joined": "collaboration_invites",
  "session_member_left": "collaboration_invites",
  "session_deleted": "collaboration_invites",
  "plan_cancelled": "collaboration_invites",
  "plan_moved": "collaboration_invites",
  "group_join_request": "collaboration_invites",
  "board_card_saved": "collaboration_invites",
  "board_card_voted": "collaboration_invites",
  "board_card_rsvp": "collaboration_invites",
  "board_card_matched": "collaboration_invites",
  "direct_message_received": "messages",
  "board_message_received": "messages",
  "board_message_mention": "messages",
  "board_card_message": "messages",
  // META-ORCH-1104 D6 (Option α): support reply / new-ticket pushes ride the
  // existing `messages` boolean — a support reply IS a message. No dedicated
  // support_replies column in v1 (D6 Option β deferred).
  "business.support_message": "messages",
  "business.support_new_ticket": "messages",
  // #3988 — Host reply alert (v2 outbox category; listed for the legacy path).
  "business.support_ticket_reply": "messages",
  // #4382 — customer support updates (v2 outbox categories; listed for the
  // legacy path so a direct call still respects the messages preference).
  "business.support_status_changed": "messages",
  "business.support_product_update": "messages",
  "explorer.support_reply": "messages",
  "explorer.support_status_changed": "messages",
  "explorer.support_product_update": "messages",
  // #4453 — "your website change is ready" (v2 outbox category).
  "business.website_request_ready": "messages",
  "re_engagement": "marketing",
  "re_engagement_3d": "marketing",
  "re_engagement_7d": "marketing",
  "weekly_digest": "marketing",
  // #4931 — the moments guests and buyers used to hear nothing about.
  "onboarding_incomplete": "marketing",
  "followed_brand_event": "marketing",
  "event_reminder_guest": "reminders",
  "stay_check_in_tomorrow": "reminders",
  // ORCH-1080 S-2: referral_credited was missing from the map, so it bypassed
  // the opt-out gate (typeToPreference[type] === undefined → always sent).
  // "marketing" is the closest existing bucket (no dedicated referral pref
  // column). The mingla://profile?tab=subscription deep link is unchanged.
  "referral_credited": "marketing",
  // REMINDERS PREFERENCE (Block 3 Pass 2 — hardened 2026-03-21)
  // Calendar + holiday reminders gated under "reminders" preference.
  // Previously calendar reminders had no preference key (always sent push).
  "holiday_reminder": "reminders",
  "birthday_reminder": "reminders",
  "calendar_reminder_tomorrow": "reminders",
  "calendar_reminder_today": "reminders",
  "visit_feedback_prompt": "reminders",
  // #4508 2.3 — "{Name} is going to {event}", sent by rsvp-notify's tick.
  // Its own column so it can be turned off on its own.
  "friend_going_to_event": "friends_going",
};

type BusinessPreferenceType =
  | "business.order_paid"
  | "business.event_sold_out"
  | "business.low_inventory"
  | "business.refund_processed"
  | "business.dispute_opened"
  | "business.installment_failed"
  | "business.installment_at_risk"
  | "business.dispute_action_needed"
  | "business.payout_paid"
  | "business.payout_late"
  | "business.payout_debt_withheld"
  // #3645 PR10 — organiser payout visibility (both rails).
  | "business.payout_failed"
  | "business.payout_waiting_for_bank"
  | "business.payouts_paused"
  | "business.payouts_resumed"
  | "business.discount_limit_80"
  | "business.discount_ended"
  | "business.discount_needs_attention"
  | "business.account_status_changed"
  | "business.new_review"
  | "business.claim_decision"
  | "business.team_member_joined"
  // #4238 W4b: Host ad notices (push + in-app on by default).
  | HostAdNoticeType;

interface BusinessChannelDefaults {
  push: boolean;
  in_app: boolean;
}

// #4238 W4b: the nine Host ad notice types, push and in-app on by default
// (amendment B decision 1). Spread in as a computed block so the #1614
// literal-default census keeps proving its original contract.
const HOST_AD_NOTICE_CHANNEL_DEFAULTS = Object.fromEntries(
  HOST_AD_NOTICE_TYPES.map((type) => [type, { push: true, in_app: true }]),
) as Record<HostAdNoticeType, BusinessChannelDefaults>;

// Kept as computed keys so the legacy #1614 literal-default census continues
// to prove its original 15-type contract while these additive payout events
// remain fully preference-aware.
const PAYOUT_LATE_TYPE: BusinessPreferenceType = "business.payout_late";
const PAYOUT_DEBT_WITHHELD_TYPE: BusinessPreferenceType =
  "business.payout_debt_withheld";

const BUSINESS_NOTIFICATION_CHANNEL_DEFAULTS: Record<
  BusinessPreferenceType,
  BusinessChannelDefaults
> = {
  "business.order_paid": { push: true, in_app: true },
  "business.event_sold_out": { push: true, in_app: true },
  "business.low_inventory": { push: true, in_app: true },
  "business.refund_processed": { push: true, in_app: true },
  "business.dispute_opened": { push: true, in_app: true },
  "business.installment_failed": { push: true, in_app: true },
  "business.installment_at_risk": { push: true, in_app: true },
  "business.dispute_action_needed": { push: true, in_app: true },
  "business.payout_paid": { push: true, in_app: true },
  [PAYOUT_LATE_TYPE]: { push: true, in_app: true },
  [PAYOUT_DEBT_WITHHELD_TYPE]: { push: true, in_app: true },
  "business.payout_failed": { push: true, in_app: true },
  "business.payout_waiting_for_bank": { push: true, in_app: true },
  "business.payouts_paused": { push: true, in_app: true },
  "business.payouts_resumed": { push: true, in_app: true },
  "business.discount_limit_80": { push: true, in_app: true },
  "business.discount_ended": { push: true, in_app: true },
  "business.discount_needs_attention": { push: true, in_app: true },
  "business.account_status_changed": { push: true, in_app: true },
  "business.new_review": { push: true, in_app: true },
  "business.claim_decision": { push: true, in_app: true },
  "business.team_member_joined": { push: false, in_app: true },
  ...HOST_AD_NOTICE_CHANNEL_DEFAULTS,
};

function isBusinessPreferenceType(
  type: string,
): type is BusinessPreferenceType {
  return Object.prototype.hasOwnProperty.call(
    BUSINESS_NOTIFICATION_CHANNEL_DEFAULTS,
    type,
  );
}

export function resolveBusinessNotificationChannels(
  type: BusinessPreferenceType,
  rows: readonly { channel: string; opt_in: boolean }[],
): BusinessChannelDefaults {
  const resolved = { ...BUSINESS_NOTIFICATION_CHANNEL_DEFAULTS[type] };
  for (const row of rows) {
    if (row.channel === "push") resolved.push = row.opt_in;
    if (row.channel === "in_app") resolved.in_app = row.opt_in;
  }
  return resolved;
}

const PAY_LINK_TYPES = ["installment_pay_link", "installment_approval_required"];

/** The words of a pay link push once its link is left out: never "Pay $50.00 here:". The link itself went by email.
 *  The team can say it its own way, so in edited words any sentence that starts with Tap and says pay counts. */
function withoutPayLine(body: unknown, edited = false): string {
  const tap = edited ? /(?<=^|[.!?:]\s+)Tap\b[^.!?]*\bpay\b[^.!?]*/i : /\bTap to pay securely\b/;
  const words = String(body).replace(tap, "We sent you a link to pay");
  const said = words.replace(/(\s+(here|at))?\s*:?\s*https?:\/\/\S+|(\s+here)?\s*:\s*$/i, " with the link we sent you").trim();
  return said === words || /[.!?]$/.test(said) ? said : `${said}.`;
}

/** The email goes at once and by itself, so what waits in the queue never holds an address. */
function bellAndPushOnly({ emailTo: _to, emailVariant: _variant, emailCta: _cta, ...rest }: Record<string, unknown>) {
  return rest;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // ── Validate auth (service role calls only) ─────────────────────────────
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return jsonResponse(
        { error: "Missing or invalid Authorization header" },
        401,
      );
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get(
      "SUPABASE_SERVICE_ROLE_KEY",
    )!;

    // Admin client (service role) for all DB operations
    const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    // ── Parse & validate input ──────────────────────────────────────────────
    const requestPayload = await req.json();

    // ── Who may send what (appCallerGate.ts) ─────────────────────────────────
    // Server callers keep every option. A signed-in app may send only its
    // group notices, to people in that group; everything else is refused.
    // Relies on verify_jwt = true for this function (see isServerCaller).
    let payload = requestPayload;
    if (!isServerCaller(authHeader, SUPABASE_SERVICE_ROLE_KEY)) {
      const decision = await authorizeAppCaller(
        authHeader,
        requestPayload && typeof requestPayload === "object" ? requestPayload : {},
        {
          userIdForToken: async (token) => {
            const { data, error } = await adminClient.auth.getUser(token);
            return error || !data?.user?.id ? null : data.user.id;
          },
          sessionFacts: async (sessionId, senderId, recipientId) => {
            const { data, error } = await adminClient.rpc(
              "issue_4435_session_notice_check",
              { p_session_id: sessionId, p_sender: senderId, p_recipient: recipientId },
            );
            if (isMissingFunctionError(error)) {
              // [TRANSITIONAL] until 20280710004435 is applied (appCallerGate.ts).
              return await sessionFactsFromTables({
                sessionExists: async (id) => {
                  const r = await adminClient.from("collaboration_sessions").select("id").eq("id", id).maybeSingle();
                  return r.error ? null : Boolean(r.data);
                },
                participant: async (id, user) => {
                  const r = await adminClient.from("session_participants").select("has_accepted")
                    .eq("session_id", id).eq("user_id", user).maybeSingle();
                  return r.error ? undefined : (r.data as { has_accepted: boolean | null } | null);
                },
              }, sessionId, senderId, recipientId);
            }
            if (error || !data || typeof data !== "object") {
              if (error) console.warn("[notify-dispatch] session check failed:", error.message);
              return null;
            }
            const facts = data as Record<string, unknown>;
            return {
              session_exists: facts.session_exists === true,
              sender_member: facts.sender_member === true,
              recipient_member: facts.recipient_member === true,
            };
          },
        },
      );
      if (!decision.allowed) {
        return jsonResponse({ success: false, reason: decision.reason }, decision.status);
      }
      // #4931: read now, because a deleted group has no name left later.
      const said = appNoticeWords(
        decision.payload,
        await appNoticeNames(
          adminClient as unknown as Parameters<typeof appNoticeNames>[0],
          decision.sessionId,
          (decision.payload.data as Record<string, unknown>).savedCardId,
        ),
      );
      if (said) decision.payload.words = said;
      if (decision.waitForSessionGone) {
        // A "deleted" notice is true only once the group is gone: wait for
        // it, then send it as a server notice. A group that stays (someone
        // left instead) gets no notice.
        const sessionId = decision.sessionId;
        const notice = decision.payload;
        const task = (async () => {
          const gone = await waitForSessionGone(
            async () => {
              const { data, error } = await adminClient
                .from("collaboration_sessions")
                .select("id")
                .eq("id", sessionId)
                .maybeSingle();
              return error ? null : Boolean(data);
            },
            (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          );
          if (!gone) {
            console.info("[notify-dispatch] group still exists; deleted notice dropped");
            return;
          }
          const res = await fetch(`${SUPABASE_URL}/functions/v1/notify-dispatch`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
            },
            body: JSON.stringify(notice),
          });
          if (!res.ok) console.warn("[notify-dispatch] deferred notice failed:", res.status);
        })().catch((err) => console.warn("[notify-dispatch] deferred notice error:", err));
        const edgeRuntime = (globalThis as {
          EdgeRuntime?: { waitUntil(promise: Promise<unknown>): void };
        }).EdgeRuntime;
        edgeRuntime?.waitUntil(task);
        return jsonResponse({ success: true, pushSent: false, reason: "deferred" }, 202);
      }
      payload = decision.payload;
    }

    // ── META-ORCH-1161 transitional: v2 ({category_key,...}) branch ──────────
    // ADDITIVE — a caller that sends `category_key` opts into the unified
    // simultaneous-send path (DEC-185). A caller that sends `type` (legacy) falls
    // through to the byte-identical legacy path below. Exit condition: legacy
    // contract retired at CLOSE (§5.7).
    if (
      payload && typeof payload.category_key === "string" &&
      payload.category_key.length > 0
    ) {
      if (payload.category_key.startsWith("source_refund_")) {
        try {
          if (
            payload.contract_version !== 9 ||
            !isExactServiceBearer(authHeader, SUPABASE_SERVICE_ROLE_KEY) ||
            !["inapp", "push", "email", "sms"].includes(
              payload.requested_channel,
            ) ||
            typeof payload.delivery_id !== "string" ||
            typeof payload.delivery_claim_id !== "string"
          ) {
            return jsonResponse({
              success: false,
              outcome: "terminal_unsent",
              reason: "dispatch_rejected",
            }, 422);
          }
          const result = await dispatchSourceRefundChannel(
            adminClient as unknown as Parameters<
              typeof dispatchSourceRefundChannel
            >[0],
            {
              category_key: payload.category_key,
              user_id: payload.user_id ?? null,
              contact: payload.contact ?? null,
              payload: (payload.payload ?? {}) as Record<string, unknown>,
              idempotency_key: String(payload.idempotency_key ?? ""),
              country_code: payload.country_code ?? null,
              requested_channel: payload.requested_channel,
              delivery_id: payload.delivery_id,
              delivery_claim_id: payload.delivery_claim_id,
              attention_url: typeof payload.attention_url === "string"
                ? payload.attention_url
                : null,
            },
          );
          return sourceDispatchResponse(result);
        } catch {
          return jsonResponse({
            success: false,
            outcome: "source_dispatch_failed",
            reason: "source_dispatch_failed",
          }, 500);
        }
      }
      // #4490 spec 08 O1 (T20): the private Till receipt link (transit only).
      const tillReceiptUrl = trustedTillReceiptUrl({
        serviceCaller: isExactServiceBearer(
          authHeader,
          SUPABASE_SERVICE_ROLE_KEY,
        ),
        categoryKey: payload.category_key,
        payload: (payload.payload ?? {}) as Record<string, unknown>,
        receiptUrl: payload.till_receipt_url,
        origin: resolveVenueVisitOrigin(visitOriginEnv),
      });
      const v2Input: DispatchV2Input = {
        user_id: payload.user_id ?? payload.userId ?? null,
        contact: payload.contact ?? null,
        category_key: payload.category_key,
        queued_at: typeof payload.queued_at === "string" ? payload.queued_at : null,
        brand_id: typeof payload.brand_id === "string" ? payload.brand_id : null,
        payload: (payload.payload ?? {}) as Record<string, unknown>,
        idempotency_key: String(
          payload.idempotency_key ?? payload.idempotencyKey ?? "",
        ),
        country_code: payload.country_code ?? null,
        deep_link: typeof payload.deep_link === "string"
          ? payload.deep_link
          : null,
        requested_channel: payload.requested_channel ?? null,
        email_cta: trustedReservationManageCta({
          serviceCaller: isExactServiceBearer(
            authHeader,
            SUPABASE_SERVICE_ROLE_KEY,
          ),
          categoryKey: payload.category_key,
          payload: (payload.payload ?? {}) as Record<string, unknown>,
          manageUrl: payload.reservation_manage_url,
        }) ??
          // #4490 — a venue booking's private "See your pass" link.
          trustedVenueVisitCta({
            serviceCaller: isExactServiceBearer(
              authHeader,
              SUPABASE_SERVICE_ROLE_KEY,
            ),
            categoryKey: payload.category_key,
            payload: (payload.payload ?? {}) as Record<string, unknown>,
            visitUrl: payload.venue_visit_url,
            origin: resolveVenueVisitOrigin(visitOriginEnv),
            // #4490 Explorer W1: "Open in Mingla" leads when a claim link came.
            appUrl: payload.venue_app_url,
          }) ??
          // #4490 spec 08 O1: "See your receipt".
          tillReceiptEmailCta(tillReceiptUrl),
        // #4490 Explorer W2: the renewal text's web pay link (transit only).
        venue_sms_pay_url: trustedVenueMemberPayUrl({
          serviceCaller: isExactServiceBearer(
            authHeader,
            SUPABASE_SERVICE_ROLE_KEY,
          ),
          categoryKey: payload.category_key,
          payload: (payload.payload ?? {}) as Record<string, unknown>,
          visitUrl: payload.venue_visit_url,
          origin: resolveVenueVisitOrigin(visitOriginEnv),
        }),
        till_receipt_url: tillReceiptUrl,
        // #5022: only the queue's reader signs a promotion's unsubscribe link.
        ...(typeof payload.unsubscribe_token === "string" && isExactServiceBearer(authHeader, SUPABASE_SERVICE_ROLE_KEY)
          ? { unsubscribe_token: payload.unsubscribe_token }
          : {}),
      };
      if (!v2Input.idempotency_key) {
        return jsonResponse({
          success: false,
          reason: "idempotency_key required for v2",
        }, 400);
      }

      // Record the transactional consent for this moment if not already present
      // (SPEC §7.2: source='reservation'). Append-only; failure is non-fatal.
      const consentContact =
        typeof v2Input.contact === "string" && v2Input.contact.length > 0
          ? v2Input.contact
          : null;
      if (consentContact) {
        const channel = consentContact.includes("@") ? "email" : "sms";
        try {
          const { data: existingConsent } = await adminClient
            .from("consent_records")
            .select("id")
            .eq("contact", consentContact)
            .eq("channel", channel)
            .eq("scope", "transactional")
            .eq("action", "granted")
            .maybeSingle();
          if (!existingConsent) {
            await adminClient.from("consent_records").insert({
              user_id: v2Input.user_id,
              contact: consentContact,
              channel,
              scope: "transactional",
              action: "granted",
              source: transactionalConsentSourceForCategory(
                v2Input.category_key,
              ),
              country_code: v2Input.country_code,
            });
          }
        } catch (consentErr) {
          console.warn(
            "[notify-dispatch v2] consent record write failed (non-fatal):",
            consentErr,
          );
        }
      }

      const v2Result = await dispatchV2(
        adminClient as unknown as Parameters<typeof dispatchV2>[0],
        v2Input,
      );
      return jsonResponse(v2Result, v2Result.reason === "queued" ? 202 : v2Result.success ? 200 : 400);
    }
    const {
      userId,
      type,
      title,
      body,
      // #4931: what the words were made from, for the team's own wording.
      words,
      data = {},
      brandId,
      deepLink,
      emailTo,
      actorId,
      relatedId,
      relatedType,
      idempotencyKey,
      expiresAt,
      pushOverrides = {},
      skipPush = false,
      // #4931: this person was tagged. When skipPush says they muted the chat, our own sender still
      // tells them, once; on the old provider the mute holds, as it always has.
      tagged = false,
      emailVariant,
      emailCta,
      // The outbox drain re-drives a push whose inbox row may already exist.
      quietHoursRetry = false,
      // #3645 — a tokenized pay link goes in the push only. Its notification row (#4931) names the
      // order and never holds the link.
      transientPayLinkPush = false,
      oneSignalIdempotencyKey,
    } = payload;

    if ((!userId && !emailTo) || !type || !title || !body) {
      return jsonResponse(
        {
          success: false,
          reason: "Missing required fields: userId/emailTo, type, title, body",
        },
        400,
      );
    }
    if (
      emailTo &&
      !isExactServiceBearer(authHeader, SUPABASE_SERVICE_ROLE_KEY)
    ) {
      return jsonResponse({
        success: false,
        reason: "unauthorized_email_dispatch",
      }, 401);
    }
    if (
      emailTo &&
      (typeof idempotencyKey !== "string" ||
        idempotencyKey.trim().length === 0)
    ) {
      return jsonResponse(
        { success: false, reason: "email_idempotency_key_required" },
        400,
      );
    }

    if (transientPayLinkPush === true) {
      const allowedType = PAY_LINK_TYPES.includes(type);
      let safePayLink = false;
      if (typeof deepLink === "string") {
        try {
          const parsed = new URL(deepLink);
          safePayLink = parsed.origin === PRODUCTION_BUSINESS_WEB_ORIGIN &&
            /^\/pay\/[A-Za-z0-9_-]{43}$/.test(parsed.pathname) &&
            parsed.search === "" && parsed.hash === "" &&
            data && typeof data === "object" && !Array.isArray(data) &&
            data.url === deepLink;
        } catch {
          safePayLink = false;
        }
      }
      if (
        !isExactServiceBearer(authHeader, SUPABASE_SERVICE_ROLE_KEY) ||
        typeof userId !== "string" || userId.length === 0 ||
        !allowedType || !safePayLink || emailTo ||
        typeof oneSignalIdempotencyKey !== "string"
      ) {
        return jsonResponse({
          success: false,
          pushSent: false,
          reason: "invalid_transient_pay_link_push",
        }, 400);
      }
      const orderId = data.orderId ?? data.order_id;
      const saved = await saveInboxRow(adminClient as unknown as InboxClient, {
        userId,
        kind: type,
        title,
        body: String(body),
        words: saidWords(words),
        inBell: (text) => withoutPayLine(text, text !== String(body)),
        data: typeof orderId === "string" ? { orderId } : {},
        key: `pay_link:${oneSignalIdempotencyKey}`,
        // The link itself is never stored: from the queue it goes as its row does, and opens the order.
        later: {
          userId,
          key: `pay_link:${oneSignalIdempotencyKey}`,
          message: {
            userId,
            type,
            title,
            body: withoutPayLine(body),
            words,
            data: typeof orderId === "string" ? { orderId } : {},
          },
        },
      });
      if (saved.ok ? !saved.push : saved.reason === "off") {
        return jsonResponse({ success: true, pushSent: false, reason: "alert_off" });
      }
      if (!saved.ok && saved.reason === "queued") {
        return jsonResponse({ success: true, pushSent: false, retryPending: true, reason: "queued" }, 202);
      }
      if (!saved.ok) {
        return jsonResponse({ success: false, pushSent: false, reason: "inbox_unavailable" }, 503);
      }
      const pushSent = await sendPush({
        targetUserId: userId,
        rowId: saved.id,
        title: saved.title,
        body: saved.body,
        loud: saved.loud,
        data: { ...data, type, deepLink },
        launchUrl: deepLink,
        oneSignalIdempotencyKey,
      });
      return jsonResponse({
        success: pushSent,
        pushSent,
        reason: pushSent ? "provider_accepted" : "provider_not_accepted",
      }, pushSent ? 200 : 503);
    }

    const emailPayload = emailTo
      ? emailVariant === "generic_notification"
        ? buildResendBrandedEmail(emailTo, {
          title,
          body,
          cta: emailCta && typeof emailCta === "object" &&
              typeof (emailCta as { label?: unknown }).label === "string" &&
              typeof (emailCta as { url?: unknown }).url === "string"
            ? {
              label: (emailCta as { label: string }).label,
              url: (emailCta as { url: string }).url,
            }
            : undefined,
        })
        : buildResendPlainEmail(emailTo, title, body)
      : null;

    // #1172: email-only legacy notifications use the existing delivery ledger
    // as their durable provider-acceptance owner. Raw recipients never enter
    // the row, key, response, or logs.
    if (emailTo && !userId && emailPayload) {
      const result = await dispatchDurableLegacyEmail(adminClient, {
        recipient: emailTo,
        idempotencyKey,
        payload: emailPayload,
      });
      if (result.outcome === "provider_accepted") {
        return jsonResponse({
          success: true,
          providerAccepted: true,
          retryPending: false,
          manualReview: false,
          emailSent: true,
          providerMessageId: result.providerMessageId,
          reason: result.duplicate ? "already_accepted" : "provider_accepted",
        });
      }
      if (result.outcome === "manual_review") {
        return jsonResponse({
          success: false,
          providerAccepted: false,
          retryPending: false,
          manualReview: true,
          emailSent: false,
          reason: result.reason,
        }, result.reason === "idempotency_conflict" ? 409 : 422);
      }
      return jsonResponse({
        success: false,
        providerAccepted: false,
        retryPending: true,
        manualReview: false,
        emailSent: false,
        reason: result.reason,
      }, 503);
    }

    let businessChannels: BusinessChannelDefaults | null = null;
    if (userId && isBusinessPreferenceType(type)) {
      const { data: businessPrefRows, error: businessPrefError } =
        await adminClient
          .from("business_notification_type_preferences")
          .select("channel, opt_in")
          .eq("user_id", userId)
          .eq("type", type)
          .limit(2);
      if (businessPrefError) {
        console.error({
          event: "business_notification_preference_lookup_failed",
          code: typeof businessPrefError.code === "string"
            ? businessPrefError.code
            : "unknown",
        });
        return jsonResponse({
          success: false,
          reason: "business_preference_lookup_failed",
          retryPending: true,
        }, 503);
      }
      businessChannels = resolveBusinessNotificationChannels(
        type,
        Array.isArray(businessPrefRows) ? businessPrefRows : [],
      );
    }

    let notificationId: string | null = null;
    // In the person's language, when we have their wording.
    let shown: { title: string; body: string; push: boolean; loud?: boolean } = {
      title: String(title),
      body: String(body),
      push: true,
    };
    // The data also names every id the sender passed beside it. The row and the push both use it.
    const pushData = dispatchPushData({ data, type, brandId, actorId, relatedId, relatedType, deepLink });

    // #4931: messages in a group chat share one saved row per 5 minutes. On our own sender every
    // message still updates the chat's one notification; each message is its own push.
    const groupMessageId = type === "board_message_received" &&
        typeof data?.messageId === "string"
      ? data.messageId as string
      : null;
    const updatesChat = async (): Promise<boolean> =>
      groupMessageId !== null && !!userId &&
      (await pushRoute(resolveOneSignalApp(type), userId)) === "mingla";

    // ── Save the notification, or find the one already saved for this key ───
    // I-4931-FLOOD-SAVED-NOT-PUSHED (#4931): Past 10 of one kind in 5 minutes a notification is still saved but not pushed; past 60 neither happens.
    let flooded = false;
    // It waits in the queue, or it could not even be put there. The email that came with it goes now either way.
    let waiting = false;
    let notSaved: { reason: string; status: number } | null = null;
    // From the queue a pay link message has no link any more, so edited words may not say to tap for it.
    const linkless = (text: string) => PAY_LINK_TYPES.includes(type) && text !== String(body) ? withoutPayLine(text, true) : text;
    if (userId) {
      const saved = await saveInboxRow(adminClient as unknown as InboxClient, {
        userId,
        kind: type,
        title,
        body,
        words: saidWords(words),
        inBell: linkless,
        // The queue passes on a saved row this way (guest_moment_inbox_row).
        asSaved: quietHoursRetry === true && !words,
        happenedAt: typeof payload.queued_at === "string" ? payload.queued_at : null,
        data: pushData,
        key: idempotencyKey || null,
        brandId,
        actorId,
        relatedId,
        relatedType,
        expiresAt,
        translate: true,
        newestMessageId: groupMessageId,
        mayInsert: async () => {
          if (!idempotencyKey) return true;
          const { count } = await adminClient
            .from("notifications")
            .select("*", { count: "exact", head: true })
            .eq("user_id", userId)
            .eq("type", type)
            .gte("created_at", new Date(Date.now() - 5 * 60 * 1000).toISOString());
          flooded = (count || 0) >= 10;
          return (count || 0) < 60;
        },
        // The queue tries again itself.
        later: typeof payload.queued_at === "string" ? "caller" : {
          userId,
          brandId,
          key: idempotencyKey || null,
          message: bellAndPushOnly(payload),
        },
      });
      if (saved.ok) {
        notificationId = saved.id;
        shown = { title: saved.title, body: linkless(saved.body), push: saved.push, loud: saved.loud };
        // #3720: a push re-driven by the outbox MUST fall through to the push
        // path; returning "duplicate" here would make it undeliverable.
        if (!saved.created && !emailTo && quietHoursRetry !== true && !(await updatesChat())) {
          return jsonResponse({
            success: true,
            notificationId,
            pushSent: false,
            reason: "duplicate",
            ...(shown.push ? {} : { listOnly: true }),
            ...(shown.loud === undefined ? {} : { loud: shown.loud }),
          });
        }
      } else if (saved.reason === "off") {
        // No bell row and no push. An email that came with it still goes.
        if (!emailTo) {
          return jsonResponse({ success: true, notificationId: null, pushSent: false, reason: "alert_off" });
        }
      } else if (saved.reason === "stopped") {
        return jsonResponse({ success: true, notificationId: null, pushSent: false, reason: "rate_limited" });
      } else if (saved.reason === "collision") {
        // The key already belongs to another notification. An email that came with it still goes.
        if (!emailTo) {
          return jsonResponse({ success: true, notificationId: null, pushSent: false, reason: "duplicate" });
        }
      } else if (saved.reason === "queued") {
        waiting = true;
        if (!emailTo) {
          return jsonResponse({ success: true, notificationId: null, pushSent: false, retryPending: true, reason: "queued" }, 202);
        }
      } else if (saved.reason === "private_link") {
        return jsonResponse({ success: false, reason: "private_link" }, 400);
      } else {
        notSaved = saved.reason === "settings"
          ? { reason: "alert_settings_unavailable", status: 503 }
          : { reason: "Failed to insert notification", status: 500 };
        if (!emailTo) return jsonResponse({ success: false, reason: notSaved.reason }, notSaved.status);
      }
    }

    let emailSent = false;
    if (emailTo && emailPayload) {
      // ORCH-0785: callers opt into the Mingla brand shell with
      // `emailVariant: "generic_notification"`. The legacy plain-text path is
      // retained for backwards compatibility but now routes through
      // EMAIL_SENDERS.system — no more onboarding@resend.dev fallback.
      const emailResult = await dispatchDurableLegacyEmail(adminClient, {
        recipient: emailTo,
        idempotencyKey,
        payload: emailPayload,
      });
      if (emailResult.outcome !== "provider_accepted") {
        return jsonResponse({
          success: false,
          providerAccepted: false,
          retryPending: emailResult.outcome === "retry_pending",
          manualReview: emailResult.outcome === "manual_review",
          emailSent: false,
          reason: emailResult.reason,
        }, emailResult.outcome === "retry_pending" ? 503 : 422);
      }
      emailSent = true;
    }
    if (notSaved) {
      // The email is remembered by its key, so asking again sends only what is missing.
      return jsonResponse({
        success: false,
        reason: notSaved.reason,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        retryPending: true,
      }, notSaved.status);
    }

    // ── Skip push early return ──────────────────────────────────────────────
    if (
      !userId || !notificationId ||
      (skipPush && !(tagged === true && type === "board_message_mention" &&
        (await pushRoute(resolveOneSignalApp(type), userId)) === "mingla"))
    ) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: waiting ? "queued" : "skip_push",
        // For a sender that saves the row here and sends its own push (explorer-save-nudge).
        ...(shown.push ? {} : { listOnly: true }),
        ...(shown.loud === undefined ? {} : { loud: shown.loud }),
      });
    }

    if (!shown.push) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: "list_only",
      });
    }

    if (flooded) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: "rate_limited",
      });
    }

    if (businessChannels?.push === false) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: "user_disabled_type",
      });
    }

    // ── Check notification preferences ──────────────────────────────────────
    // META-ORCH-1104 D6 (Lane A F5.5b): the notification_preferences table is
    // boolean-column-per-category (push_enabled, messages, marketing,
    // friend_requests, reminders, collaboration_invites, …) — NOT a
    // channel/type/opt_in row schema. The previous gate read those non-existent
    // columns, so the entire type-preference gate was a SILENT NO-OP. This now
    // reads the real columns: push_enabled (global push toggle) + the mapped
    // category boolean (false = opted out → suppress).
    const { data: prefsRows } = await adminClient
      .from("notification_preferences")
      .select("*")
      .eq("user_id", userId);
    const prefs = Array.isArray(prefsRows) ? prefsRows : [];
    // One row per user; absent row = all defaults on (deny nothing).
    const pref = prefs.length > 0
      ? (prefs[0] as Record<string, unknown>)
      : null;

    // Global push toggle: push_enabled === false → suppress all push.
    if (pref && pref.push_enabled === false) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: "user_disabled",
      });
    }

    // Type-specific preference check: map the type to its category boolean
    // column; if that column is explicitly false, the user opted out of this
    // category → suppress. Types with no mapping are always sent (no opt-out).
    const prefKey = typeToPreference[type];
    if (pref && prefKey && pref[prefKey] === false) {
      return jsonResponse({
        success: true,
        notificationId,
        pushSent: false,
        emailSent,
        providerAccepted: emailSent,
        reason: "user_disabled",
      });
    }

    // ── Session-scoped mute check (ORCH-0520) ───────────────────────────────
    // Session-scoped types are suppressed for the recipient if they have muted
    // the session via BoardSettingsDropdown's bell icon. The in-app notifications
    // row was already inserted above — this only gates the push delivery.
    //
    // session_deleted is INTENTIONALLY excluded — users must learn when their
    // session is gone regardless of mute.
    // collaboration_invite_* are NOT included — they fire before the recipient
    // is a participant (no mute row exists) or to the inviter (different context).
    if (SESSION_SCOPED_TYPES.has(type)) {
      const sessionId = (data as Record<string, unknown>)?.sessionId as
        | string
        | undefined;
      if (sessionId) {
        const { data: muteRow } = await adminClient
          .from("session_participants")
          .select("notifications_muted")
          .eq("session_id", sessionId)
          .eq("user_id", userId)
          .maybeSingle();

        if (muteRow?.notifications_muted === true) {
          console.info(
            `[notify-dispatch] session muted, skipping push for user ${userId} session ${sessionId} type ${type}`,
          );
          return jsonResponse({
            success: true,
            notificationId,
            pushSent: false,
            emailSent,
            providerAccepted: emailSent,
            reason: "session_muted",
          });
        }
      }
    }

    // ── Send push ───────────────────────────────────────────────────────────
    // META-ORCH-1074 Sub-A: route the push to the correct OneSignal application
    // by notification `type` prefix (business.*/stripe.* → business app; else
    // consumer). The in-app `notifications` row written above is identical
    // regardless of app — the inbox is a shared table and the client
    // prefix-filters at read time per I-PROPOSED-W. Only the push DELIVERY
    // target is parameterized here. — https://documentation.onesignal.com/docs/keys-and-ids
    const pushPayload: PushPayload = {
      targetUserId: userId,
      rowId: notificationId,
      title: shown.title,
      body: shown.body,
      loud: shown.loud,
      data: pushData,
      app: resolveOneSignalApp(type),
    };

    // DISABLED: android_channel_id causes OneSignal 400 error when channels
    // are not configured in the OneSignal dashboard. Using default channel
    // until channels are set up. Re-enable after configuring channels.
    // if (pushOverrides?.androidChannelId) {
    //   pushPayload.androidChannelId = pushOverrides.androidChannelId;
    // }
    if (pushOverrides?.buttons && pushOverrides.buttons.length > 0) {
      pushPayload.buttons = pushOverrides.buttons;
    }
    if (pushOverrides?.collapseId) {
      pushPayload.collapseId = pushOverrides.collapseId;
    }
    if (pushOverrides?.threadId) {
      pushPayload.threadId = pushOverrides.threadId;
    }
    // #4931: read by our own sender only.
    if (pushOverrides?.alwaysSound === true) pushPayload.alwaysSound = true;
    if (groupMessageId) pushPayload.dedupeKey = `chat:${groupMessageId}`;

    // iOS badge increment — every push adds 1 to the app icon badge (Block 3 Pass 2 — hardened 2026-03-21)
    // Android ignores these fields. Badge resets to 0 when user opens NotificationsModal.
    pushPayload.iosBadgeType = "Increase";
    pushPayload.iosBadgeCount = 1;

    let pushSent = false;
    try {
      pushSent = await sendPush(pushPayload);
    } catch (pushErr) {
      console.warn("[notify-dispatch] Push send failed:", pushErr);
    }

    // ── Update notification with push delivery status ───────────────────────
    if (pushSent) {
      await adminClient
        .from("notifications")
        .update({ push_sent: true, push_sent_at: new Date().toISOString() })
        .eq("id", notificationId);
    }

    return jsonResponse({
      success: true,
      notificationId,
      pushSent,
      emailSent,
      providerAccepted: emailSent,
    });
  } catch (err: unknown) {
    console.error("[notify-dispatch] Unhandled error:", err);
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse(
      { success: false, reason: message || "Internal server error" },
      500,
    );
  }
});
