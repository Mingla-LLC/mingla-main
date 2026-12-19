// #4928 S2 — unfinished-checkout-remind: the logic, effect-free apart from injected deps.
//
// Every 5 minutes (pg_cron, service bearer only) it claims due reminders and, for each one, runs
// the spec §4.2 checks IN ORDER and stops at the first that fails (recorded as skipped_rule with
// that reason, or skipped_host_message for check 7):
//   1. the Mingla checkout_recovery flag is on;
//   2. reminders are on for the event (else brand, else default) and for the person;
//   3. not paid (read again now);
//   4. not sold out, not sales closed, not started (the checkout quote's own verdict);
//   5. not within 2 h of the occurrence's start;
//   6. not unsubscribed (global, the brand, or the brand's account) and not on an email
//      suppression (can_send with the non-transactional category);
//   7. no host message sent after the previous reminder;
//   8. caps: at most 2 reminders to one address per event, at most 4 to one address in 7 days
//      (all events); begin_send enforces both again under one lock per address (SC-C6).
// Quiet hours: a reminder due 22:00–08:00 in the buyer's zone (else the event's) moves to 08:00
// and stays scheduled. Otherwise it mints a Finish booking token (only its sha256 is stored),
// re-checks under a lock (unfinished_checkout_begin_send) and sends ONE email as the brand
// (brandCampaignSender: From, Reply-To) in the fixed frame with one-click unsubscribe headers.

import {
  formatReminderTotal,
  formatReminderWhen,
  renderUnfinishedCheckoutReminder,
  type UnfinishedReminderKind,
} from "../_shared/email/templates/unfinishedCheckoutReminder.ts";
import { brandCampaignSender } from "../_shared/email/brandCampaignSender.ts";

export interface ReminderContext {
  messageId: string;
  missing?: boolean;
  kind: UnfinishedReminderKind;
  state: string;
  dueAt: string;
  unfinishedId: string;
  status: string;
  email: string | null;
  name: string | null;
  remindersOn: boolean;
  clientTz: string | null;
  cart: { lines?: Array<{ ticket_type_id: string; qty: number }> } | null;
  cartTotalMinor: number;
  currency: string;
  eventId: string;
  eventDateId: string | null;
  brandId: string;
  paid: boolean;
  flagOn: boolean;
  remindersEnabled: boolean;
  eventTitle: string | null;
  eventTimezone: string | null;
  eventLive: boolean;
  occurrenceStart: string | null;
  soldOut: boolean;
  quoteError: string | null;
  unsubscribed: boolean;
  canSend: boolean;
  hostMessageAfterPrevious: boolean;
  remindersSentThisRecord: number;
  remindersSentToAddress7d: number;
  reminder2DueAt: string | null;
  brandName: string | null;
  brandSlug: string | null;
  brandContactEmail: string | null;
  discount: {
    id: string;
    code: string;
    valueType: "percent" | "amount" | "set_price";
    valueBps: number | null;
    valueMinor: number | null;
    currency: string | null;
  } | null;
  ticketNames: Record<string, string>;
}

export type ReminderDecision =
  | { action: "send" }
  | { action: "skip"; state: "skipped_rule" | "skipped_host_message"; reason: string }
  | { action: "defer"; dueAt: string };

export const MAX_PER_RECORD = 2;
export const MAX_PER_ADDRESS_7D = 4;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

const skip = (reason: string): ReminderDecision => ({ action: "skip", state: "skipped_rule", reason });

/** The checkout quote's refusal, as a reminder skip reason. */
export function quoteSkipReason(error: string): string {
  if (/event_already_ended/.test(error)) return "event_started";
  if (/event_not_selling|event_not_found/.test(error)) return "event_gone";
  if (/ticket_sales_ended|ticket_sales_not_started|ticket_type_unavailable|ticket_type_not_found/.test(error)) {
    return "sales_closed";
  }
  return "not_buyable";
}

function validZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
    return tz;
  } catch {
    return null;
  }
}

function localParts(now: Date, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(now);
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: n("year"), mo: n("month"), d: n("day"), h: n("hour") % 24, mi: n("minute") };
}

/**
 * SC-C3: null outside quiet hours; inside 22:00–08:00 local, the next 08:00 local as ISO.
 * The zone is the buyer's, else the event's, else UTC.
 */
export function quietHoursUntil(now: Date, clientTz: string | null, eventTz: string | null): string | null {
  const tz = validZone(clientTz) ?? validZone(eventTz) ?? "UTC";
  const l = localParts(now, tz);
  if (l.h >= 8 && l.h < 22) return null;
  // The zone's offset now: local wall clock read as UTC, minus the real instant.
  const offsetMs = Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi) - Math.floor(now.getTime() / 60000) * 60000;
  const dayShift = l.h >= 22 ? 1 : 0;
  const target = Date.UTC(l.y, l.mo - 1, l.d + dayShift, 8, 0) - offsetMs;
  return new Date(target).toISOString();
}

export function decideReminder(ctx: ReminderContext, now: Date): ReminderDecision {
  if (ctx.missing === true || ctx.state !== "scheduled") return skip("not_scheduled");
  if (!ctx.email) return skip("no_email");
  // 1
  if (!ctx.flagOn) return skip("flag_off");
  // 2
  if (!ctx.remindersEnabled) return skip("host_off");
  if (!ctx.remindersOn) return skip("person_stopped");
  // 3
  if (ctx.paid) return skip("paid");
  if (ctx.status !== "unfinished") return skip("not_waiting");
  // 4
  if (!ctx.eventLive) return skip("event_gone");
  if (ctx.quoteError) return skip(quoteSkipReason(ctx.quoteError));
  if (ctx.soldOut) return skip("sold_out");
  const start = ctx.occurrenceStart ? new Date(ctx.occurrenceStart).getTime() : NaN;
  if (Number.isFinite(start) && start <= now.getTime()) return skip("event_started");
  // 5
  if (Number.isFinite(start) && start - now.getTime() < TWO_HOURS_MS) return skip("starts_soon");
  // 6
  if (ctx.unsubscribed) return skip("unsubscribed");
  if (!ctx.canSend) return skip("suppressed");
  // 7
  if (ctx.hostMessageAfterPrevious) {
    return { action: "skip", state: "skipped_host_message", reason: "host_message" };
  }
  // 8
  if (ctx.remindersSentThisRecord >= MAX_PER_RECORD) return skip("cap_event");
  if (ctx.remindersSentToAddress7d >= MAX_PER_ADDRESS_7D) return skip("cap_week");
  // Quiet hours
  const until = quietHoursUntil(now, ctx.clientTz, ctx.eventTimezone);
  if (until !== null) return { action: "defer", dueAt: until };
  return { action: "send" };
}

/** Q6: usable until 24 h after Reminder 2 is due, capped at the occurrence start. */
export function resumeExpiresAt(ctx: ReminderContext, now: Date): string {
  const r2 = ctx.reminder2DueAt ? new Date(ctx.reminder2DueAt).getTime() : now.getTime();
  let expires = Math.max(r2, now.getTime()) + 24 * 60 * 60 * 1000;
  const start = ctx.occurrenceStart ? new Date(ctx.occurrenceStart).getTime() : NaN;
  if (Number.isFinite(start)) expires = Math.min(expires, start);
  return new Date(expires).toISOString();
}

export function discountOffLabel(d: NonNullable<ReminderContext["discount"]>, currency: string): string {
  if (d.valueType === "percent" && d.valueBps) {
    const pct = d.valueBps / 100;
    return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}% off`;
  }
  if (d.valueType === "amount" && d.valueMinor) {
    return `${formatReminderTotal(d.valueMinor, d.currency ?? currency)} off`;
  }
  return "a special price";
}

export interface BuiltReminder {
  subject: string;
  html: string;
  text: string;
  from: string;
  replyTo: string;
  finishUrl: string;
  unsubscribeUrl: string;
  discountId: string | null;
}

export const FOOTER_ADDRESS = "700 Corporate Center Dr, Raleigh, NC 27607, USA"; // as followByEmailBodies.ts
export const SUPPORT_EMAIL = "support@usemingla.com";
export const UNSUBSCRIBE_LINK_ORIGIN = "https://usemingla.com/unsubscribe"; // as marketing-send

export function buildReminderEmail(input: {
  ctx: ReminderContext;
  token: string;
  unsubscribeToken: string;
  webOrigin: string;
  /** #4962 (Q6) — the brand's sending domain (reminders follow its tier); campaigns. by default. */
  sendingDomain?: string;
}): BuiltReminder {
  const { ctx } = input;
  const sender = brandCampaignSender({
    name: ctx.brandName,
    slug: ctx.brandSlug,
    contactEmail: ctx.brandContactEmail,
  }, input.sendingDomain);
  const discount = ctx.kind === "reminder_2" ? ctx.discount : null;
  const finishUrl = `${input.webOrigin.replace(/\/+$/, "")}/checkout/${ctx.eventId}?resume=${input.token}${
    discount ? `&code=${encodeURIComponent(discount.code)}` : ""
  }`;
  const unsubscribeUrl = `${UNSUBSCRIBE_LINK_ORIGIN}/${input.unsubscribeToken}?scope=global`;
  const lines = Array.isArray(ctx.cart?.lines) ? ctx.cart?.lines ?? [] : [];
  const ticketCount = lines.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
  const ticketsLine = lines.map((l) => `${l.qty} × ${ctx.ticketNames[l.ticket_type_id] ?? "Ticket"}`)
    .join(", ");
  const firstName = ctx.name ? ctx.name.trim().split(/\s+/)[0] ?? null : null;
  const rendered = renderUnfinishedCheckoutReminder({
    kind: ctx.kind,
    brandName: ctx.brandName ?? "",
    eventTitle: ctx.eventTitle ?? "",
    occurrenceName: null,
    whenLine: formatReminderWhen(ctx.occurrenceStart, ctx.eventTimezone),
    ticketsLine: ticketsLine.length > 0 ? ticketsLine : `${Math.max(ticketCount, 1)} × Ticket`,
    ticketCount,
    totalLine: formatReminderTotal(ctx.cartTotalMinor, ctx.currency),
    firstName,
    finishUrl,
    unsubscribeUrl,
    code: discount ? { code: discount.code, offLabel: discountOffLabel(discount, ctx.currency) } : null,
    supportEmail: SUPPORT_EMAIL,
    footerAddress: FOOTER_ADDRESS,
  });
  return {
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    from: sender.fromHeader,
    replyTo: sender.replyTo,
    finishUrl,
    unsubscribeUrl,
    discountId: discount?.id ?? null,
  };
}

export interface RemindDeps {
  isServiceBearer(req: Request): boolean;
  claimDue(limit: number): Promise<ReminderContext[]>;
  mark(messageId: string, state: string, reason: string | null, dueAt?: string | null): Promise<void>;
  beginSend(messageId: string, tokenHash: string, expiresAt: string, discountId: string | null): Promise<boolean>;
  signUnsubscribe(email: string, brandId: string, messageId: string): Promise<string>;
  sendEmail(input: {
    to: string;
    from: string;
    replyTo: string;
    subject: string;
    html: string;
    text: string;
    unsubscribeUrl: string;
    idempotencyKey: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  hasProviderKey(): boolean;
  /**
   * #4962 — deliverability (absent: today's behaviour). Reminders are counted, never paced or held
   * (D3); they pass the same send-time guard and follow the brand's sending tier (Q6).
   */
  deliverability?: {
    /** 'undeliverable' | 'opted_out' | null. Throws when the guard cannot be read. */
    blocked(brandId: string, email: string): Promise<"undeliverable" | "opted_out" | null>;
    domain(brandId: string): Promise<string>;
    /** Record-only pacing count. A failure is logged by the caller, never blocks a send. */
    record(brandId: string, email: string, domain: string): Promise<void>;
  };
  webOrigin: string;
  now(): Date;
  randomToken(): string;
  sha256Hex(input: string): Promise<string>;
  log(message: string): void;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export async function runRemind(req: Request, deps: RemindDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!deps.isServiceBearer(req)) return json({ error: "unauthorized" }, 401);
  if (!deps.hasProviderKey()) {
    // Claim nothing: rows stay scheduled for the next run.
    deps.log("[unfinished-checkout-remind] provider_key_missing");
    return json({ ok: false, error: "provider_key_missing" }, 503);
  }
  const counts = { sent: 0, skipped: 0, deferred: 0, failed: 0 };
  const due = await deps.claimDue(50);
  for (const ctx of due) {
    try {
      const now = deps.now();
      const decision = decideReminder(ctx, now);
      if (decision.action === "skip") {
        await deps.mark(ctx.messageId, decision.state, decision.reason);
        counts.skipped += 1;
        continue;
      }
      if (decision.action === "defer") {
        await deps.mark(ctx.messageId, "scheduled", null, decision.dueAt);
        counts.deferred += 1;
        continue;
      }
      // #4962 — the send-time guard, then the brand's sending domain.
      let sendingDomain: string | undefined;
      if (deps.deliverability !== undefined) {
        let blocked: "undeliverable" | "opted_out" | null;
        try {
          blocked = await deps.deliverability.blocked(ctx.brandId, ctx.email ?? "");
        } catch {
          // Never sent unchecked: it waits 5 minutes and is tried again.
          deps.log("[unfinished-checkout-remind] suppression_check_failed");
          await deps.mark(ctx.messageId, "scheduled", null, new Date(now.getTime() + 5 * 60_000).toISOString());
          counts.deferred += 1;
          continue;
        }
        if (blocked !== null) {
          await deps.mark(ctx.messageId, "skipped_rule", blocked);
          counts.skipped += 1;
          continue;
        }
        sendingDomain = await deps.deliverability.domain(ctx.brandId);
      }
      const token = deps.randomToken();
      const tokenHash = await deps.sha256Hex(token);
      const unsubscribeToken = await deps.signUnsubscribe(ctx.email ?? "", ctx.brandId, ctx.messageId);
      let email = buildReminderEmail({ ctx, token, unsubscribeToken, webOrigin: deps.webOrigin, sendingDomain });
      let began = await deps.beginSend(ctx.messageId, tokenHash, resumeExpiresAt(ctx, now), email.discountId);
      if (!began && email.discountId !== null) {
        // The code may have stopped applying since the claim (discounts switched off, code paused):
        // the reminder goes without it rather than promising a code checkout will not apply.
        email = buildReminderEmail({
          ctx: { ...ctx, discount: null },
          token,
          unsubscribeToken,
          webOrigin: deps.webOrigin,
          sendingDomain,
        });
        began = await deps.beginSend(ctx.messageId, tokenHash, resumeExpiresAt(ctx, now), null);
      }
      if (!began) {
        // Paid, stopped, capped or changed since the claim: nothing is sent. A cap refusal is
        // already recorded by begin_send, so this mark only lands on a message still scheduled.
        await deps.mark(ctx.messageId, "skipped_rule", "changed_before_send");
        counts.skipped += 1;
        continue;
      }
      const result = await deps.sendEmail({
        to: ctx.email ?? "",
        from: email.from,
        replyTo: email.replyTo,
        subject: email.subject,
        html: email.html,
        text: email.text,
        unsubscribeUrl: email.unsubscribeUrl,
        idempotencyKey: `unfinished-checkout-${ctx.messageId}`,
      });
      if (result.ok) {
        counts.sent += 1;
        if (deps.deliverability !== undefined) {
          try {
            await deps.deliverability.record(ctx.brandId, ctx.email ?? "", sendingDomain ?? "campaigns.usemingla.com");
          } catch {
            deps.log("[unfinished-checkout-remind] pacing_record_failed");
          }
        }
      } else {
        await deps.mark(ctx.messageId, "failed", result.error);
        counts.failed += 1;
      }
    } catch (error) {
      counts.failed += 1;
      deps.log(`[unfinished-checkout-remind] message_failed ${error instanceof Error ? error.message : "error"}`);
    }
  }
  return json({ ok: true, claimed: due.length, ...counts });
}
