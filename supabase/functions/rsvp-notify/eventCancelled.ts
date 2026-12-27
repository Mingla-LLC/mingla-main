// Issue #4931 — the part of the RSVP delivery worker that tells guests a
// whole event, or one of its dates, is cancelled.
//
// The database decides who and when: a trigger records the cancellation with
// the people it affects, and `event_cancel_notice_fanout` turns it into
// delivery rows (`buyer_event_cancelled`). This module only words them. The
// live-edit rail (eventUpdate.ts) is untouched: its rows carry another
// template key.

import { canonicalAdDestinationUrl } from "../_shared/adDestination.ts";
import type { ClaimLinkAdmin } from "../_shared/claimLink.ts";
import {
  cancelledWhen,
  type EventCancelledFacts,
  type EventCancelledMoney,
  eventCancelledName,
  eventCancelledSentence,
  eventCancelledShortMoney,
  type EventCancelledType,
  renderEventCancelledEmail,
} from "../_shared/email/eventCancelledEmail.ts";
import { eventLinkExpiry, resolveBuyerLink } from "../_shared/messageLinks.ts";
import { apiHealthAlertRecipients } from "../_shared/secretBundle.ts";
import { type BuyerSmsSlots, renderCancelledSms } from "../_shared/sms/buyerSms.ts";
import {
  type OpsAlertEmailInput,
  type OpsAlertEmailResult,
  sendOpsAlertEmail,
} from "../_shared/stripeOpsAlertEmail.ts";
import {
  type EventUpdateDispatch,
  isMissingFunctionError,
  type NoticeAdminClient,
} from "./eventUpdate.ts";
import { say } from "../_shared/push/words.ts";

export const EVENT_CANCELLED_TEMPLATE = "buyer_event_cancelled";

const asText = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/**
 * Turn recorded cancellations into delivery rows. This function ships before
 * the migration is applied, so a missing database function is "nothing to
 * do". Any other failure is logged and never blocks the rest of the tick.
 */
export async function fanOutEventCancelNotices(
  admin: NoticeAdminClient,
): Promise<"ran" | "missing" | "failed"> {
  try {
    const { error } = await admin.rpc("event_cancel_notice_fanout", { p_limit: 20 });
    if (!error) return "ran";
    if (isMissingFunctionError(error)) return "missing";
    console.error("[rsvp-notify] event cancel fan-out failed", String(error.code ?? "unknown"));
    return "failed";
  } catch {
    console.error("[rsvp-notify] event cancel fan-out threw");
    return "failed";
  }
}

export interface CancelContext {
  facts: EventCancelledFacts;
  eventId: string;
  brandContactEmail: string | null;
  /** The public page, or null when it does not open once cancelled. */
  pageUrl: string | null;
  /** The Explorer app opens public listings only. */
  opensInApp: boolean;
}

export type CancelLoadResult =
  | { state: "ready"; context: CancelContext }
  | { state: "unavailable" }
  /** No longer true: the event or date is back on, or the notice withdrawn. */
  | { state: "not_cancelled" };

export type CancelLoader = (noticeId: string) => Promise<CancelLoadResult>;

const TYPES: readonly EventCancelledType[] = ["event", "rsvp", "experience", "trip"];

async function loadCancelNotice(
  admin: NoticeAdminClient,
  noticeId: string,
): Promise<CancelLoadResult> {
  try {
    const noticeRead = await admin.from("event_edit_notices")
      .select("id,event_id,state,reason,kind,after_snapshot")
      .eq("id", noticeId).maybeSingle();
    if (noticeRead.error) return { state: "unavailable" };
    const notice = noticeRead.data as {
      event_id?: string;
      state?: string;
      reason?: string | null;
      kind?: string;
      after_snapshot?: Record<string, unknown> | null;
    } | null;
    const scope = notice?.kind === "event_cancelled"
      ? "event"
      : notice?.kind === "date_cancelled"
      ? "date"
      : null;
    if (!notice?.event_id || notice.state !== "fanned_out" || !scope) {
      return { state: "not_cancelled" };
    }
    const eventRead = await admin.from("events")
      .select(
        "id,title,slug,timezone,event_type,status,visibility,deleted_at,brands(name,slug,contact_email,deleted_at)",
      )
      .eq("id", notice.event_id).maybeSingle();
    if (eventRead.error) return { state: "unavailable" };
    const event = eventRead.data as {
      title?: string | null;
      slug?: string | null;
      timezone?: string | null;
      event_type?: string | null;
      status?: string | null;
      visibility?: string | null;
      deleted_at?: string | null;
      brands?: unknown;
    } | null;
    // One date: when the whole event went off meanwhile, its own message says
    // it. Whole event: only while it is still cancelled.
    if (
      !event ||
      (scope === "event" ? event.status !== "cancelled" : event.status === "cancelled")
    ) return { state: "not_cancelled" };
    const brand = (Array.isArray(event.brands) ? event.brands[0] : event.brands) as {
      name?: string | null;
      slug?: string | null;
      contact_email?: string | null;
      deleted_at?: string | null;
    } | null | undefined;
    const type = TYPES.find((known) => known === event.event_type) ?? "event";
    const brandSlug = asText(brand?.slug);
    const eventSlug = asText(event.slug);
    // Pages that open for a stranger once cancelled: every public listing but
    // a trip, and an unlisted RSVP from its invite link.
    const pageOpens = !event.deleted_at && !brand?.deleted_at &&
      (event.visibility === "public" ||
        (event.visibility === "hidden" && type === "rsvp")) &&
      !(scope === "event" && type === "trip") && brandSlug !== null && eventSlug !== null;
    const snapshot = notice.after_snapshot ?? {};
    const first = (Array.isArray(snapshot.dates) ? snapshot.dates[0] : null) as
      | Record<string, unknown>
      | null
      | undefined;
    return {
      state: "ready",
      context: {
        eventId: notice.event_id,
        brandContactEmail: asText(brand?.contact_email),
        opensInApp: pageOpens && event.visibility === "public",
        pageUrl: pageOpens ? canonicalAdDestinationUrl(type, brandSlug, eventSlug) : null,
        facts: {
          scope,
          type,
          eventName: asText(event.title) ?? "",
          brandName: asText(brand?.name) ?? "The host",
          timezone: asText(first?.tz) ?? asText(event.timezone),
          startAt: asText(first?.s),
          datesCount: asCount(snapshot.dates_n),
          otherDatesCount: asCount(snapshot.other_dates_n),
          reason: asText(notice.reason),
        },
      },
    };
  } catch {
    return { state: "unavailable" };
  }
}

/** One read per notice per invocation, however many guests share it. */
export function createCancelLoader(admin: NoticeAdminClient): CancelLoader {
  const cache = new Map<string, Promise<CancelLoadResult>>();
  return (noticeId: string) => {
    let pending = cache.get(noticeId);
    if (!pending) {
      pending = loadCancelNotice(admin, noticeId);
      cache.set(noticeId, pending);
    }
    return pending;
  };
}

/** The switch, read again for every copy. Unknown answers are retried. */
export async function checkCancelSend(
  admin: NoticeAdminClient,
  noticeId: string,
): Promise<"ok" | "held_feature_off" | "notice_missing" | "unavailable"> {
  try {
    const { data, error } = await admin.rpc("event_cancel_notice_send_check", {
      p_notice_id: noticeId,
    });
    if (error) return "unavailable";
    return data === "ok" || data === "held_feature_off" || data === "notice_missing"
      ? data
      : "unavailable";
  } catch {
    return "unavailable";
  }
}

function moneyOf(value: unknown): EventCancelledMoney {
  return value === "review_email" || value === "review" || value === "host" ? value : "none";
}

const OWN_LINK_KINDS = { order: "order", rsvp: "rsvp_primary", ticket: "ticket" } as const;

/** Only an email row carries an email. */
export type EventCancelledDispatch =
  & Omit<EventUpdateDispatch, "emailOverride">
  & Partial<Pick<EventUpdateDispatch, "emailOverride">>;

/** What to send one guest on one channel. */
export async function buildEventCancelledDispatch(
  context: CancelContext,
  payload: Record<string, unknown>,
  channel: "email" | "sms" | "in_app" | "push",
  links: ClaimLinkAdmin,
  now: Date = new Date(),
): Promise<EventCancelledDispatch> {
  const { facts } = context;
  const money = moneyOf(payload.money);
  const linkId = asText(payload.linkId);
  const linkKind = linkId && (payload.linkKind === "order" || payload.linkKind === "rsvp" ||
      payload.linkKind === "ticket")
    ? payload.linkKind
    : null;
  const said = say("buyer_event_cancelled", "full", {
    "event and date": eventCancelledName(facts, now),
    "what was cancelled": eventCancelledSentence(facts, now),
    "about your money": eventCancelledShortMoney(money),
  });

  if (channel === "in_app" || channel === "push") {
    // Links the Explorer app opens; it does not open host.usemingla.com ones.
    const link = linkKind === "order" || linkKind === "rsvp"
      ? `mingla://purchases/${linkKind}/${encodeURIComponent(linkId ?? "")}`
      : context.opensInApp
      ? `mingla://event/${encodeURIComponent(context.eventId)}`
      : "mingla://calendar";
    return { ...said, sms: "", link };
  }

  // The event page while it opens, else the guest's own order, RSVP or ticket.
  const own = !context.pageUrl && linkKind && linkId
    ? await resolveBuyerLink(links, { kind: OWN_LINK_KINDS[linkKind], sourceId: linkId })
    : null;
  const ownLink = own && !own.fallback ? own : null;

  if (channel === "sms") {
    const smsLink = context.pageUrl
      ? (await resolveBuyerLink(links, {
        kind: "event_page",
        sourceId: context.eventId,
        targetUrl: context.pageUrl,
        expiresAt: eventLinkExpiry({ startAt: facts.startAt }, now),
      })).display
      : ownLink?.display ?? null;
    return {
      ...said,
      sms: cancelledSms(facts, money, smsLink, now),
      link: context.pageUrl ?? ownLink?.url ?? "",
    };
  }

  const pageLabel = facts.type === "experience"
    ? "View the experience"
    : facts.type === "trip"
    ? "View the trip"
    : "View the event page";
  const link = context.pageUrl
    ? { url: context.pageUrl, label: pageLabel }
    : ownLink
    ? {
      url: ownLink.url,
      label: linkKind === "rsvp"
        ? "View your RSVP"
        : linkKind === "ticket"
        ? "View your ticket"
        : "View your order",
    }
    : null;
  const rendered = renderEventCancelledEmail({
    ...facts,
    recipientName: asText(payload.recipientName),
    money,
    holdsRsvp: linkKind === "rsvp",
    brandContactEmail: context.brandContactEmail,
    link,
  }, now);
  return {
    ...said,
    sms: "",
    link: link?.url ?? "",
    emailOverride: {
      rendered: {
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        from: rendered.from,
      },
      replyTo: rendered.replyTo,
    },
  };
}

function cancelledSms(
  facts: EventCancelledFacts,
  money: EventCancelledMoney,
  link: string | null,
  now: Date,
): string {
  const when = cancelledWhen(facts, now);
  const slots: BuyerSmsSlots = {
    title: facts.eventName,
    date: when?.date ?? null,
    time: when?.time ?? null,
    stateWord: money === "review_email" || money === "review"
      ? "Your refund is being checked."
      : money === "host"
      ? "Ask the host about your refund."
      : null,
    link,
  };
  return renderCancelledSms(
    facts.scope === "date"
      ? (when ? "S22D" : "S22O")
      : facts.datesCount > 1
      ? "S22A"
      : when
      ? "S22"
      : "S22N",
    slots,
  );
}

export interface CancelAlertDeps {
  send?: (input: OpsAlertEmailInput) => Promise<OpsAlertEmailResult>;
  recipients?: () => string[];
}

/**
 * A cancellation always goes through, even when recording its notice fails.
 * Then guests were NOT told: one ops email per failure, marked only after it
 * went. Ids and SQL states only.
 */
export async function alertCancelNoticeFailures(
  admin: NoticeAdminClient,
  deps: CancelAlertDeps = {},
): Promise<"none" | "sent" | "failed"> {
  const failed = (step: string, code: string): "failed" => {
    console.error(JSON.stringify({ event: "event_cancel_notice_alert_failed", step, code }));
    return "failed";
  };
  try {
    const { data, error } = await admin.rpc("event_cancel_notice_list_failures", { p_limit: 50 });
    if (error) return failed("list", String(error.code ?? "unknown"));
    const rows = (Array.isArray(data) ? data : []).filter((row) =>
      asText((row as Record<string, unknown> | null)?.notice_id) !== null
    ) as Array<Record<string, unknown>>;
    if (rows.length === 0) return "none";
    const ids = rows.map((row) => String(row.notice_id)).sort();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ids.join(",")));
    const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const result = await (deps.send ?? sendOpsAlertEmail)({
      subject: `Guests not told about a cancellation (${rows.length})`,
      paragraphs: [
        "These cancellations went through, but the notice for their guests could not be recorded, so nobody was told. Tell the guests by hand. The rows are in event_edit_notices (hold_code recorder_error).",
        ...rows.map((row) =>
          `event ${asText(row.event_id) ?? "unknown"} · notice ${row.notice_id} · SQLSTATE ${
            asText(row.sql_state) ?? "unknown"
          }`
        ),
      ],
      recipients: (deps.recipients ?? apiHealthAlertRecipients)(),
      idempotencyKey: `issue4931:cancel-notice:${hash}`,
    });
    if (result.succeeded === 0 || result.failed > 0) return failed("send", "not_delivered");
    const marked = await admin.rpc("event_cancel_notice_mark_failures_reported", { p_ids: ids });
    return marked.error ? failed("mark", String(marked.error.code ?? "unknown")) : "sent";
  } catch (error) {
    return failed("threw", error instanceof Error ? error.message.slice(0, 120) : "unknown");
  }
}
