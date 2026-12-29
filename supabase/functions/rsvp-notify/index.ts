/** Issue #1447 — durable RSVP notification delivery worker.
 *
 * Claims one row per applicable channel with SKIP LOCKED, routes every send
 * through the unified notification dispatcher, and completes each lease
 * independently. Required email/SMS/in-app rows determine parent completion;
 * push remains a best-effort companion. No destination or provider status is
 * exposed to guest clients.
 */
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { dispatchRsvpChannel } from "../_shared/notifyV2.ts";
import { buildRsvpPassPdf } from "../_shared/ticketPdf.ts";
import { qrTokenPepper } from "../_shared/ticketCheckout.ts";
import { isRsvpNotifyServiceRequest } from "./rsvpNotifyAuth.ts";
import { rsvpPassEventEligible } from "./passEligibility.ts";
import {
  deriveRsvpRecoveryToken,
  rsvpRecoveryUrl,
  sha256Hex,
} from "../_shared/rsvpPass.ts";
import { eventLinkExpiry, resolveBuyerLink } from "../_shared/messageLinks.ts";
import { formatMessageTime } from "../_shared/messageTime.ts";
import {
  buildRsvpPassMessage,
  type RsvpPassReason,
} from "../_shared/rsvpPassMessage.ts";
import { purchaseEmailCopy } from "../_shared/email/purchaseCopy.ts";
import { renderBuyerSms } from "../_shared/sms/buyerSms.ts";
import { copyFor, type RsvpCopy, type RsvpTemplateKey } from "./copy.ts";
// Issue #4508 — a brought guest's invite, reminder and friend-is-going copy.
import { mintClaimLink } from "../_shared/claimLink.ts";
import {
  buildFriendGoingCopy,
  type GuestCopy,
  parseGuestMessageContext,
  parseGuestTextSlot,
  resolveGuestMessage,
} from "./guestInvite.ts";
import { renderTransactionalEmail } from "../_shared/email/index.ts";
import { eventUpdateReplyTo } from "../_shared/email/eventUpdatedEmail.ts";
import { buildCalendarLinks } from "../_shared/email/calendar.ts";
// Issue #4422 — one ops alert for a guest reached on no channel.
import { alertUnreachedGuests } from "../_shared/unreachedGuestAlert.ts";
// Issue #4508 R-5 — friend-is-going enqueue failures raise an ops alert.
import { alertFriendGoingFailures } from "./friendGoingFailureAlert.ts";
import { sendGuestNotices } from "./guestNotices.ts";
import { guestPackExists } from "../_shared/guestPackPointer.ts";
import { alertSignedOutCeilingHits } from "./signedOutCeilingAlert.ts";
// Issue #3827 — buyers and guests are told when a live listing changes.
import {
  buildEventUpdateDispatch,
  checkNoticeSend,
  createNoticeLoader,
  type EventUpdateDispatch,
  fanOutEventEditNotices,
  inGroupsOf,
  type NoticeAdminClient,
  type NoticeLoader,
} from "./eventUpdate.ts";
import { PUSH_KINDS } from "../_shared/push/pushKinds.ts";
// Issue #4931 — guests are told when an event or one of its dates is cancelled.
import {
  alertCancelNoticeFailures,
  buildEventCancelledDispatch,
  type CancelLoader,
  checkCancelSend,
  createCancelLoader,
  EVENT_CANCELLED_TEMPLATE,
  type EventCancelledDispatch,
  fanOutEventCancelNotices,
} from "./eventCancelled.ts";
import { type SaidWords } from "../_shared/push/words.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type Channel = "email" | "sms" | "in_app" | "push";
type TemplateKey = RsvpTemplateKey;
interface Claim {
  delivery_id: string;
  notification_id: string;
  channel: Channel;
  attempt_count: number;
  lease_id: string;
  template_key: TemplateKey;
  payload: Record<string, unknown>;
  idempotency_key: string;
}
// deno-lint-ignore no-explicit-any
type AdminClient = ReturnType<typeof createClient<any, "public", any>>;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/** null = the pass must not be sent. Otherwise the pass goes out, replying to
 * the brand's contact address. (#4422: the separate #871 "connect attendance"
 * link is gone; the /c/ claim link already claims attendance.) */
async function passStillEligible(
  admin: AdminClient,
  p: Record<string, unknown>,
): Promise<
  {
    brandContactEmail: string | null;
  } | null
> {
  const rsvpId = text(p.rsvpId) ?? text(p.rsvp_id);
  if (!rsvpId) return null;
  const { data: rsvp } = await admin.from("event_rsvps")
    .select("event_id,rsvp_status,approval_status")
    .eq("id", rsvpId).maybeSingle();
  if (
    !rsvp || rsvp.rsvp_status !== "going" || rsvp.approval_status !== "approved"
  ) return null;
  const { data: event } = await admin.from("events")
    .select(
      "status,visibility,deleted_at,event_type,brands(deleted_at,contact_email)",
    )
    .eq("id", rsvp.event_id).maybeSingle();
  const brand = Array.isArray(event?.brands) ? event.brands[0] : event?.brands;
  // Unlisted RSVP invite link — public AND unlisted RSVPs; see passEligibility.ts.
  if (!rsvpPassEventEligible(event, brand?.deleted_at)) return null;
  return {
    brandContactEmail: text(brand?.contact_email),
  };
}

function bytesToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + 0x8000),
    );
  }
  return btoa(binary);
}

async function recoveryLinkFor(
  admin: AdminClient,
  p: Record<string, unknown>,
): Promise<{ passUrl: string } | null> {
  const entityId = text(p.entityId);
  if (!entityId) return null;
  const table = text(p.role) === "guest" ? "event_rsvp_guests" : "event_rsvps";
  try {
    const { data: row } = await admin.from(table)
      .select(
        "event_id,pass_recovery_token_hash,pass_recovery_token_created_at",
      )
      .eq("id", entityId).maybeSingle();
    const current = row as {
      pass_recovery_token_hash?: string | null;
      pass_recovery_token_created_at?: string | null;
      event_id?: string | null;
    } | null;
    const createdAt = current?.pass_recovery_token_created_at ??
      text(p.recoveryCreatedAt) ?? new Date().toISOString();
    const token = await deriveRsvpRecoveryToken({
      entityId,
      createdAtIso: createdAt,
      pepper: qrTokenPepper(),
    });
    const tokenHash = await sha256Hex(token);
    if (
      current?.pass_recovery_token_created_at !== createdAt ||
      current?.pass_recovery_token_hash !== tokenHash
    ) {
      const { error } = await admin.from(table).update({
        pass_recovery_token_hash: tokenHash,
        pass_recovery_token_created_at: createdAt,
      }).eq("id", entityId);
      if (error) return null;
    }
    return {
      passUrl: rsvpRecoveryUrl(
        table === "event_rsvps" ? "primary" : "guest",
        entityId,
        token,
      ),
    };
  } catch {
    return null;
  }
}

async function complete(
  admin: AdminClient,
  claim: Claim,
  status: "sent" | "failed_retryable" | "failed_terminal" | "ambiguous",
  providerId: string | null,
  safeCode: string | null,
) {
  const { error } = await admin.rpc("finish_rsvp_notification_delivery", {
    p_delivery_id: claim.delivery_id,
    p_lease_id: claim.lease_id,
    p_status: status,
    p_provider_message_id: providerId,
    p_safe_error_code: safeCode,
  });
  if (error) {
    console.error(
      "[rsvp-notify] finish failed",
      claim.delivery_id,
      error.message,
    );
  }
  console.info(JSON.stringify({
    event: "rsvp_notification_channel_result",
    notificationId: claim.notification_id,
    channel: claim.channel,
    outcome: status,
    attempt: claim.attempt_count,
    providerCode: safeCode,
  }));
}

/** Issue #4422 — park a text held by the Nigerian operator embargo until its
 * window reopens, without spending a try. A failed write is never swallowed:
 * it is logged and the lease is classified, so the row is retried. */
async function deferDelivery(
  admin: AdminClient,
  claim: Claim,
  safeCode: string | null,
  nextAttemptAt: string | null,
): Promise<void> {
  const { data, error } = await admin.rpc("defer_rsvp_notification_delivery", {
    p_delivery_id: claim.delivery_id,
    p_lease_id: claim.lease_id,
    p_safe_error_code: safeCode,
    p_next_attempt_at: nextAttemptAt,
  });
  if (error) {
    console.error(
      "[rsvp-notify] defer failed",
      claim.delivery_id,
      error.message,
    );
    await classifyFailure(admin, claim, "defer_write_failed");
  } else if (data !== true) {
    console.error("[rsvp-notify] defer lost its lease", claim.delivery_id);
  }
  console.info(JSON.stringify({
    event: "rsvp_notification_channel_result",
    notificationId: claim.notification_id,
    channel: claim.channel,
    outcome: "deferred",
    attempt: claim.attempt_count,
    providerCode: safeCode,
  }));
}

async function classifyFailure(
  admin: AdminClient,
  claim: Claim,
  safeCode: string,
): Promise<void> {
  const { error } = await admin.rpc("classify_rsvp_notification_failure", {
    p_delivery_id: claim.delivery_id,
    p_lease_id: claim.lease_id,
    p_safe_error_code: safeCode,
  });
  if (error) {
    console.error(
      "[rsvp-notify] classify failed",
      claim.delivery_id,
      error.message,
    );
  }
}

/** #4422 — why the guest holds a pass: the stored enrichment, else the
 * template (a promotion is a spot that opened, rsvp_approved the host). */
function passReason(
  template: TemplateKey,
  p: Record<string, unknown>,
): RsvpPassReason {
  const stored = text(p.passReason);
  if (stored === "going" || stored === "approved" || stored === "spot_opened") {
    return stored;
  }
  return template === "rsvp_waitlist_promoted"
    ? "spot_opened"
    : template === "rsvp_approved"
    ? "approved"
    : "going";
}

type AcknowledgementState = "maybe" | "waitlisted" | "pending" | "not_going";

/** Same order as copy.ts's acknowledgementLabel. A going RSVP has no row here:
 * its pass is the message. */
function acknowledgementState(
  p: Record<string, unknown>,
): AcknowledgementState | null {
  const state = text(p.status);
  if (state === "waitlisted") return "waitlisted";
  if (text(p.approvalStatus) === "pending") return "pending";
  if (state === "maybe") return "maybe";
  if (state === "not_going") return "not_going";
  return null;
}

const ACKNOWLEDGEMENTS = {
  maybe: { sms: "S4M", lead: "Maybe saved:", template: "rsvp_maybe" },
  waitlisted: { sms: "S4W", lead: "Waitlisted:", template: "rsvp_waitlisted" },
  pending: { sms: "S4R", lead: "Request sent for", template: "rsvp_pending" },
  not_going: {
    sms: "S4N",
    lead: "Got it, you can't go to",
    template: "rsvp_not_going",
  },
} as const;

/** Issue #4508 — a brought guest's invite or reminder (guestInvite.ts).
 * "done" when the row was completed without a send. */
async function prepareGuestMessage(
  admin: AdminClient,
  claim: Claim,
  p: Record<string, unknown>,
): Promise<{ copy: GuestCopy; link: string | null } | "done" | null> {
  const decision = await resolveGuestMessage(
    {
      context: async (guestId) => {
        const { data, error } = await admin.rpc("rsvp_guest_message_context", {
          p_guest_id: guestId,
        });
        if (error) return "unavailable";
        return parseGuestMessageContext(data) ?? "unavailable";
      },
      claimLink: (guestId) => mintClaimLink(admin, "rsvp_guest", guestId),
      textSlot: async (guestId, kind) => {
        const { data, error } = await admin.rpc("rsvp_guest_web_text_slot", {
          p_guest_id: guestId,
          p_kind: kind,
        });
        if (error) return "unavailable";
        return parseGuestTextSlot(data) ?? "unavailable";
      },
    },
    { template: claim.template_key, channel: claim.channel, payload: p },
  );
  if (decision.kind === "not_guest_row") return null;
  if (decision.kind === "finish") {
    await complete(admin, claim, decision.status, null, decision.code);
    return "done";
  }
  if (decision.kind === "defer") {
    await deferDelivery(admin, claim, decision.code, decision.retryAt);
    return "done";
  }
  return { copy: decision.copy, link: decision.link };
}

/** Issue #4931 — the words for one `buyer_event_cancelled` row, or null when
 * the row was completed without a send. */
async function prepareCancelled(
  admin: AdminClient,
  claim: Claim,
  loadCancel: CancelLoader,
): Promise<EventCancelledDispatch | null> {
  const finish = async (
    status: "failed_retryable" | "failed_terminal",
    code: string,
  ): Promise<null> => {
    await complete(admin, claim, status, null, code);
    return null;
  };
  const noticeId = text(claim.payload?.noticeId);
  if (!noticeId) return await finish("failed_terminal", "event_notice_missing");
  const loaded = await loadCancel(noticeId);
  if (loaded.state === "unavailable") {
    return await finish("failed_retryable", "event_notice_unavailable");
  }
  if (loaded.state === "not_cancelled") {
    return await finish("failed_terminal", "event_not_cancelled");
  }
  const check = await checkCancelSend(
    admin as unknown as NoticeAdminClient,
    noticeId,
  );
  if (check === "unavailable") {
    return await finish("failed_retryable", "event_notice_check_unavailable");
  }
  if (check !== "ok") {
    return await finish(
      "failed_terminal",
      check === "notice_missing" ? "event_notice_missing" : check,
    );
  }
  try {
    return await buildEventCancelledDispatch(
      loaded.context,
      claim.payload,
      claim.channel,
      admin,
    );
  } catch {
    // Configuration (for example a missing footer address): keep and retry.
    return await finish("failed_retryable", "event_notice_render_failed");
  }
}

async function processClaim(
  admin: AdminClient,
  claim: Claim,
  loadNotice: NoticeLoader,
  loadCancel: CancelLoader,
): Promise<void> {
  const p = claim.payload ?? {};
  const guestMessage = await prepareGuestMessage(admin, claim, p);
  if (guestMessage === "done") return;
  // Issue #3827 — a row that carries a notice id is rendered from the notice.
  // A buyer row with no notice has nothing truthful to say and is not sent.
  // Legacy `rsvp_event_updated` rows (no notice id) skip this block entirely.
  const noticeId = text(p.noticeId);
  let update: EventUpdateDispatch | EventCancelledDispatch | null = null;
  const isCancelled = claim.template_key === EVENT_CANCELLED_TEMPLATE;
  if (isCancelled) {
    update = await prepareCancelled(admin, claim, loadCancel);
    if (!update) return;
  } else if (noticeId) {
    const loaded = await loadNotice(noticeId);
    if (loaded.state === "unavailable") {
      await complete(
        admin,
        claim,
        "failed_retryable",
        null,
        "event_notice_unavailable",
      );
      return;
    }
    if (loaded.state === "not_live") {
      await complete(admin, claim, "failed_terminal", null, "event_not_live");
      return;
    }
    // Rework F4 — the switches are re-read for every copy: a copy fanned out
    // before the feature was switched off (or its address left the allowlist)
    // is completed as held, with no provider call.
    const check = await checkNoticeSend(
      admin as unknown as NoticeAdminClient,
      noticeId,
      text(p.recipientEmail),
    );
    if (check === "unavailable") {
      await complete(
        admin,
        claim,
        "failed_retryable",
        null,
        "event_notice_check_unavailable",
      );
      return;
    }
    if (check !== "ok") {
      // Rework D1/D2 — a going guest this copy will not reach gets today's
      // alert instead (the database gives it at most once per change).
      const rsvpId = text(p.rsvp_id) ?? text(p.rsvpId);
      if (rsvpId && check !== "notice_missing") {
        const { error: alertError } = await admin.rpc(
          "event_edit_notice_legacy_alert",
          {
            p_notice_id: noticeId,
            p_rsvp_id: rsvpId,
          },
        );
        if (alertError) {
          // Keep the copy for a retry rather than leave the guest with nothing.
          await complete(
            admin,
            claim,
            "failed_retryable",
            null,
            "event_notice_alert_unavailable",
          );
          return;
        }
      }
      await complete(
        admin,
        claim,
        "failed_terminal",
        null,
        check === "notice_missing" ? "event_notice_missing" : check,
      );
      return;
    }
    try {
      update = await buildEventUpdateDispatch(
        loaded.context,
        p,
        claim.channel === "sms" ? admin : null,
        claim.channel === "sms",
      );
    } catch (error) {
      // Nothing printable in the notice is final. Anything else (for example
      // a missing footer address) is configuration: keep the row and retry.
      const empty = error instanceof Error &&
        error.message === "event_update_email_nothing_to_say";
      await complete(
        admin,
        claim,
        empty ? "failed_terminal" : "failed_retryable",
        null,
        empty ? "event_notice_empty" : "event_notice_render_failed",
      );
      return;
    }
  } else if (claim.template_key === "buyer_event_updated") {
    await complete(
      admin,
      claim,
      "failed_terminal",
      null,
      "event_notice_missing",
    );
    return;
  }
  const isPassTemplate = claim.template_key === "rsvp_pass" ||
    claim.template_key === "rsvp_waitlist_promoted" ||
    claim.template_key === "rsvp_approved";
  const pass = isPassTemplate ? await passStillEligible(admin, p) : null;
  if (isPassTemplate && !pass) {
    await complete(admin, claim, "failed_terminal", null, "rsvp_not_eligible");
    return;
  }
  const userId = text(p.matchedUserId) ?? text(p.primaryUserId);
  const contact = claim.channel === "email"
    ? text(p.recipientEmail)
    : claim.channel === "sms"
    ? text(p.recipientPhone)
    : null;
  const entityId = text(p.entityId);
  const startIso = text(p.eventStartAt);
  const timezone = text(p.eventTimezone);
  const eventTime = startIso && timezone
    ? formatMessageTime(startIso, timezone)
    : null;
  const eventName = text(p.eventName);
  const brandName = text(p.brandName);
  // #4422 — the live public page on host.usemingla.com (rsvp_messages_v2
  // enrichment). Older rows have none and keep their stored link.
  const eventUrl = text(p.eventUrl);
  const eventId = text(p.event_id) ?? text(p.eventId);
  const defaultLink = text(p.deepLink) ?? eventUrl ?? "https://usemingla.com";
  const canRenderV2 = isPassTemplate &&
    (claim.channel === "email" || claim.channel === "sms") &&
    entityId !== null && eventTime !== null &&
    eventName !== null && brandName !== null;
  const buyerLink = canRenderV2 && entityId !== null
    ? await resolveBuyerLink(admin, {
      kind: text(p.role) === "guest" ? "rsvp_guest" : "rsvp_primary",
      sourceId: entityId,
    })
    : null;
  const recipientEmail = text(p.recipientEmail);
  const recipientPhone = text(p.recipientPhone);
  const recipientPhoneLast4 = recipientPhone?.replace(/\D/g, "").slice(-4) ??
    null;
  const v2HasClaimContact = buyerLink?.claimed === true ||
    recipientEmail !== null || recipientPhoneLast4?.length === 4;
  // #4548 — the pass email says a guest pack is waiting in the app (a yes/no
  // from the service-only check); texts never mention it.
  const guestPack = canRenderV2 && claim.channel === "email" &&
    await guestPackExists(admin, eventId, "[rsvp-notify]");
  const modernMessage = canRenderV2 && buyerLink !== null &&
      v2HasClaimContact && eventTime !== null && eventName !== null &&
      brandName !== null
    ? buildRsvpPassMessage({
      reason: passReason(claim.template_key, p),
      guest: text(p.role) === "guest",
      title: eventName,
      brandName,
      recipientName: text(p.recipientName),
      recipientEmail,
      recipientPhoneLast4,
      leadName: text(p.leadName),
      claimed: buyerLink.claimed,
      buttonUrl: buyerLink.url,
      smsLink: buyerLink.display,
      date: eventTime.date,
      time: eventTime.time,
      when: `${eventTime.date}, ${eventTime.time}`,
      place: text(p.venueLine),
      guestPack,
    })
    : null;
  const renderedModernEmail = modernMessage !== null &&
      claim.channel === "email" && recipientEmail !== null
    ? renderTransactionalEmail({
      variant: "purchase_message",
      recipient: {
        name: text(p.recipientName),
        email: recipientEmail,
      },
      body: modernMessage.body,
    })
    : null;
  const modernCalendar = renderedModernEmail !== null && startIso !== null &&
      entityId !== null && eventName !== null
    ? buildCalendarLinks({
      title: eventName,
      startAtIso: startIso,
      endAtIso: text(p.eventEndAt),
      locationText: text(p.venueLine),
      isOnline: false,
      description: `RSVP pass for ${eventName}`,
      uid: `mingla-rsvp-${entityId}@usemingla.com`,
    })
    : null;

  // #4422 — Maybe, waitlisted, pending and can't-go rows that carry the event
  // enrichment get the shared purchase email ("See the event") and a
  // one-segment text with the short event link.
  const ackState = claim.template_key === "rsvp_acknowledgement"
    ? acknowledgementState(p)
    : null;
  const ack = ackState !== null && eventTime !== null && eventUrl !== null &&
      eventName !== null && brandName !== null
    ? ACKNOWLEDGEMENTS[ackState]
    : null;
  const legacyEventUpdate = update === null &&
    claim.template_key === "rsvp_event_updated" && eventUrl !== null;
  const eventPageLink = claim.channel === "sms" && eventUrl !== null &&
      eventId !== null && (ack !== null || legacyEventUpdate)
    ? await resolveBuyerLink(admin, {
      kind: "event_page",
      sourceId: eventId,
      targetUrl: eventUrl,
      expiresAt: eventLinkExpiry({
        lastEndAt: text(p.eventLastEndAt),
        endAt: text(p.eventEndAt),
        startAt: startIso,
      }),
    })
    : null;
  const eventSmsLink = eventPageLink?.display ??
    eventUrl?.replace(/^https:\/\//, "") ?? null;
  let ackMessage:
    | {
      title: string;
      body: string;
      sms: string;
      rendered: ReturnType<typeof renderTransactionalEmail> | null;
    }
    | null = null;
  if (
    ack !== null && ackState !== null && eventTime !== null &&
    eventUrl !== null && eventName !== null && brandName !== null &&
    (claim.channel === "email" || claim.channel === "sms")
  ) {
    try {
      const emailCopy = purchaseEmailCopy({
        template: ack.template,
        title: eventName,
        date: eventTime.date,
      });
      let sms: string;
      try {
        sms = renderBuyerSms(ack.sms, {
          title: eventName,
          date: eventTime.date,
          link: eventSmsLink,
        });
      } catch (error) {
        if (
          !(error instanceof Error &&
            error.message.startsWith("sms_template_overflow"))
        ) throw error;
        // The full-page fallback link did not fit one segment.
        console.info(JSON.stringify({
          event: "rsvp_sms_link_omitted",
          notificationId: claim.notification_id,
          deliveryId: claim.delivery_id,
        }));
        sms = renderBuyerSms("S4L", {
          stateWord: ack.lead,
          title: eventName,
          date: eventTime.date,
        });
      }
      ackMessage = {
        title: emailCopy.subject,
        body: emailCopy.promise,
        sms,
        rendered: claim.channel === "email" && recipientEmail !== null
          ? renderTransactionalEmail({
            variant: "purchase_message",
            recipient: { name: text(p.recipientName), email: recipientEmail },
            body: {
              variant: "purchase_message",
              copy: emailCopy,
              buttonUrl: eventUrl,
              details: {
                title: eventName,
                hostOrVenue: brandName,
                when: `${eventTime.date}, ${eventTime.time}`,
                place: text(p.venueLine),
              },
              appLink: ackState === "maybe",
            },
          })
          : null,
      };
    } catch (error) {
      console.error(
        "[rsvp-notify] acknowledgement render failed",
        claim.delivery_id,
        error instanceof Error ? error.message : "unknown",
      );
      await complete(
        admin,
        claim,
        "failed_retryable",
        null,
        "rsvp_render_failed",
      );
      return;
    }
  }

  // Rows created before the Wave 2 payload enrichment keep their exact legacy
  // recovery link, PDF and copy. New rows have the canonical event instant and
  // use the shared message with a stable claim link, the calendar file and
  // (#4422) the QR pass PDF.
  // #4508: a guest invite text carries the guest's claim link instead.
  const needsRecoveryLink = guestMessage === null && modernMessage === null &&
    claim.template_key === "rsvp_pass" &&
    (claim.channel === "email" || claim.channel === "sms");
  const recoveryLink = needsRecoveryLink
    ? await recoveryLinkFor(admin, p)
    : null;
  if (
    claim.template_key === "rsvp_pass" && needsRecoveryLink &&
    !recoveryLink
  ) {
    await complete(
      admin,
      claim,
      "failed_retryable",
      null,
      "rsvp_recovery_unavailable",
    );
    return;
  }
  const authenticatedPassLink = claim.template_key === "rsvp_pass" && userId
    ? `mingla://calendar/${
      encodeURIComponent(text(p.rsvpId) ?? text(p.rsvp_id) ?? "")
    }`
    : claim.template_key === "rsvp_acknowledgement" ||
        claim.template_key === "rsvp_event_updated"
    ? eventUrl ?? defaultLink
    : defaultLink;
  const link = guestMessage?.link ?? buyerLink?.url ?? update?.link ??
    recoveryLink?.passUrl ?? authenticatedPassLink;
  const copy: Omit<RsvpCopy, "words"> & { words?: SaidWords } = guestMessage ? guestMessage.copy : modernMessage
    ? {
      title: modernMessage.body.copy.subject,
      body: modernMessage.body.copy.promise,
      sms: modernMessage.sms,
    }
    : update
    ? { title: update.title, body: update.body, sms: update.sms, words: update.words }
    : ackMessage
    ? { title: ackMessage.title, body: ackMessage.body, sms: ackMessage.sms }
    : copyFor(
      claim.template_key,
      p,
      link,
      legacyEventUpdate && eventSmsLink !== null ? eventSmsLink : link,
    );
  // #4422 (Seth, 13 Nov): everything goes through the app. The enriched pass
  // email carries the claim button, the date line and the calendar file and
  // NO QR PDF: the guest claims the pass and shows its QR in the app. Rows
  // without the enrichment (the switch off) keep the legacy QR PDF unchanged.
  const attachments: Array<{ filename: string; content: string }> = [];
  if (modernCalendar !== null) {
    attachments.push({
      filename: modernCalendar.icsFilename,
      content: bytesToBase64(modernCalendar.icsContent),
    });
  } else if (
    modernMessage === null && claim.template_key === "rsvp_pass" &&
    claim.channel === "email"
  ) {
    const qrCode = text(p.qrCode);
    if (!qrCode) {
      await complete(admin, claim, "failed_retryable", null, "rsvp_qr_missing");
      return;
    }
    try {
      const pdf = await buildRsvpPassPdf({
        eventTitle: text(p.eventName) ?? "your event",
        dateLine: text(p.dateLine),
        venueLine: text(p.venueLine),
        brandName: text(p.brandName) ?? "Mingla",
        attendeeName: text(p.recipientName),
        qrPayload: qrCode,
      });
      attachments.push({ filename: pdf.filename, content: pdf.contentBase64 });
    } catch {
      await complete(admin, claim, "failed_retryable", null, "rsvp_pdf_failed");
      return;
    }
  }
  try {
    const result = await dispatchRsvpChannel(
      admin as unknown as Parameters<typeof dispatchRsvpChannel>[0],
      {
        channel: claim.channel,
        user_id: userId,
        contact,
        category_key: claim.template_key === "rsvp_pass" ||
            claim.template_key === "rsvp_guest_reminder"
          ? "rsvp_pass"
          : claim.template_key === "buyer_event_updated"
          ? "buyer_event_updated"
          : isCancelled
          ? "buyer_event_cancelled"
          : "rsvp_acknowledgement",
        // The real kind, so its row and its push say what happened. A reminder is still the pass.
        ...(claim.template_key in PUSH_KINDS ? { push_kind: claim.template_key } : {}),
        // #4931 — the inbox and push copies keep only what opens them.
        payload: isCancelled
          ? {
            template_key: EVENT_CANCELLED_TEMPLATE,
            event_id: p.event_id,
            ...(p.linkKind === "order" ? { order_id: p.linkId } : {}),
            ...(p.linkKind === "rsvp" ? { rsvp_id: p.linkId } : {}),
          }
          : p,
        idempotency_key: claim.idempotency_key,
        title: copy.title,
        body: copy.body,
        words: copy.words,
        sms_body: copy.sms,
        deep_link: link,
        attachments,
        ...(renderedModernEmail !== null
          ? {
            email_override: {
              rendered: renderedModernEmail,
              replyTo: eventUpdateReplyTo(pass?.brandContactEmail),
            },
          }
          : ackMessage?.rendered
          ? {
            email_override: {
              rendered: ackMessage.rendered,
              replyTo: eventUpdateReplyTo(text(p.brandContactEmail)),
            },
          }
          : update && claim.channel === "email"
          ? { email_override: update.emailOverride }
          : {}),
        delivery_id: claim.delivery_id,
        lease_id: claim.lease_id,
      },
    );
    if (result.outcome === "deferred") {
      await deferDelivery(
        admin,
        claim,
        result.safeCode,
        result.nextAttemptAt,
      );
      return;
    }
    await complete(
      admin,
      claim,
      result.outcome === "sent"
        ? "sent"
        : result.outcome === "ambiguous"
        ? "ambiguous"
        : result.outcome === "terminal"
        ? "failed_terminal"
        : "failed_retryable",
      result.providerMessageId,
      result.safeCode,
    );
  } catch {
    await classifyFailure(admin, claim, "dispatch_unavailable");
  }
}

/** Issue #4508 2.3 — "{Name} is going to {event}". Each notice is taken at
 * most once in the database before it is sent, so a friend never gets two
 * for one event; a failed send is logged, not retried. */
async function sendFriendGoingNotices(admin: AdminClient): Promise<void> {
  // P3-5 / R-5: an enqueue that failed inside the RSVP trigger is recorded
  // there, never dropped; one ops alert goes out for the unreported ones and
  // they are marked reported only after it went.
  await alertFriendGoingFailures(admin);
  const { data, error } = await admin.rpc(
    "issue_4508_take_friend_going_notices",
    { p_limit: 50 },
  );
  if (error) {
    console.error("[rsvp-notify] friend-going take failed", error.message);
    return;
  }
  const rows = (Array.isArray(data) ? data : []) as Array<{
    notice_id: string;
    event_id: string;
    friend_user_id: string;
    actor_user_id: string;
    actor_name: string | null;
    event_title: string | null;
    send: boolean;
  }>;
  for (const row of rows) {
    if (row.send !== true) continue;
    const copy = buildFriendGoingCopy({
      actorName: row.actor_name,
      eventTitle: row.event_title,
    });
    try {
      const { error: sendError } = await admin.functions.invoke(
        "notify-dispatch",
        {
          body: {
            userId: row.friend_user_id,
            type: "friend_going_to_event",
            title: copy.title,
            body: copy.body,
            words: copy.words,
            data: {
              eventId: row.event_id,
              actorUserId: row.actor_user_id,
            },
            deepLink: `mingla://event/${encodeURIComponent(row.event_id)}`,
            relatedId: row.event_id,
            relatedType: "event",
            idempotencyKey:
              `friend_going:${row.event_id}:${row.friend_user_id}`,
          },
        },
      );
      if (sendError) {
        console.error(
          "[rsvp-notify] friend-going send failed",
          row.notice_id,
          sendError.message,
        );
      }
    } catch (err) {
      console.error(
        "[rsvp-notify] friend-going send threw",
        row.notice_id,
        err instanceof Error ? err.message : "unknown",
      );
    }
  }
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json(500, { error: "server_misconfigured" });
  }
  const authorization = req.headers.get("Authorization");
  if (!isRsvpNotifyServiceRequest(authorization, serviceKey)) {
    return json(401, { error: "unauthorized" });
  }
  let notificationId: string | null = null;
  try {
    const body = await req.json() as { notificationId?: unknown };
    notificationId = text(body.notificationId);
  } catch {
    return json(400, { error: "invalid_json" });
  }
  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
  let cancelFanOut: "ran" | "missing" | "failed" = "missing";
  // Issue #3827 — on the every-minute tick (no single notification asked for),
  // turn due edit notices into delivery rows before claiming. A database that
  // does not have the function yet is "nothing to do".
  if (!notificationId) {
    await fanOutEventEditNotices(admin as unknown as NoticeAdminClient);
    // Issue #4931 — the same for cancelled events and dates.
    cancelFanOut = await fanOutEventCancelNotices(
      admin as unknown as NoticeAdminClient,
    );
    // Issue #4508 2.1 — queue the one reminder per unclaimed guest; the
    // delivery rows are claimed below like any other RSVP row.
    const { error: reminderError } = await admin.rpc(
      "rsvp_enqueue_guest_reminders",
      { p_limit: 200 },
    );
    if (reminderError) {
      console.error(
        "[rsvp-notify] guest reminder enqueue failed",
        reminderError.message,
      );
    }
  }
  const { data, error } = await admin.rpc(
    "claim_rsvp_notification_deliveries",
    {
      p_notification_id: notificationId,
      p_limit: notificationId ? 8 : 50,
    },
  );
  if (error) return json(500, { error: "delivery_claim_failed" });
  const claims = (data ?? []) as Claim[];
  // Issue #3827 — edit-notice rows go out five at a time, so a large audience
  // never opens fifty provider calls at once. Every other row is processed
  // exactly as before.
  const loadNotice = createNoticeLoader(admin as unknown as NoticeAdminClient);
  const loadCancel = createCancelLoader(admin as unknown as NoticeAdminClient);
  const isEditNotice = (claim: Claim): boolean =>
    text(claim.payload?.noticeId) !== null;
  await Promise.all([
    ...claims.filter((claim) => !isEditNotice(claim))
      .map((claim) => processClaim(admin, claim, loadNotice, loadCancel)),
    inGroupsOf(
      claims.filter(isEditNotice),
      5,
      (claim) => processClaim(admin, claim, loadNotice, loadCancel),
    ),
  ]);
  // Issue #4422 — on the every-minute tick, one ops alert for any guest this
  // worker reached on no channel and owes nothing more.
  if (!notificationId) {
    await alertUnreachedGuests(admin, "rsvp");
    await sendFriendGoingNotices(admin);
    // Issue #4508 R5-2 — "Your guest's spot is free" queued by the claim
    // sweep or an anonymous-RSVP attach (paths with no edge of their own).
    await sendGuestNotices(admin);
    // Issue #4508 N-8 — one early ops alert a day once texts to web
    // plus-ones pass 300 of their 1,000.
    await alertSignedOutCeilingHits(admin);
    // Issue #4931 — one ops alert for a cancellation whose guests could not
    // be told. Nothing to ask before the migration is applied.
    if (cancelFanOut !== "missing") {
      await alertCancelNoticeFailures(admin as unknown as NoticeAdminClient);
    }
  }
  return json(200, { ok: true, claimed: claims.length });
});
