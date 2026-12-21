// #4912 bundle C — explorer-save-nudge: the logic, effect-free apart from injected deps.
//
// Every hour (pg_cron, service bearer only) it claims the explorers who are due a nudge
// (explorer_save_nudge_claim_due decides who: signed up 24 or 72 hours ago, daytime where they
// are, nothing saved, copy exists, switch on or a test account) and, for each one, in order:
//   1. reads again that the nudge is still right to send (the switch, the account, no save);
//   2. when push is allowed: writes the inbox row, then sends ONE push. Accepted: done.
//      OneSignal says the person has no push subscription: go to step 3. Any other answer
//      never becomes an email: it is tried again next hour, or closed as failed when the
//      request itself is wrong. An unknown outcome also bars the row from email for good,
//      so one step never produces two messages;
//   3. email, only when push is switched off or there is no subscription, and only when the
//      address may be emailed: the copy in the Mingla frame, one button, one-click unsubscribe;
//   4. neither possible: closed as skipped (no_channel).
// A run stops claiming work after 20 seconds and hands the rest back for the next hour, so the
// job answers inside pg_net's 30 second limit.

import { escapeHtml } from "../_shared/email/escape.ts";
import { renderHeadline, renderPrimaryButton, renderShell } from "../_shared/email/shell.ts";
import { APP_CTA_LABEL, MINGLA_APP_LINK_URL } from "../_shared/email/appLink.ts";

export type NudgeStep = 24 | 72;

/** One claimed person, as explorer_save_nudge_claim_due returns it. */
export interface NudgeRow {
  userId: string;
  step: NudgeStep;
  cityId: string | null;
  signedUpAt: string;
  attempts: number;
  pushTitle: string;
  pushBody: string;
  emailSubject: string;
  emailBody: string;
  email: string | null;
  pushAllowed: boolean;
  emailAllowed: boolean;
}

export type PushResult = { accepted: true } | { accepted: false; code: string };

export interface NudgeDeps {
  isServiceBearer(req: Request): boolean;
  hasProviderKeys(): boolean;
  claimDue(limit: number): Promise<NudgeRow[]>;
  stillDue(userId: string, step: NudgeStep): Promise<boolean>;
  mark(
    userId: string,
    step: NudgeStep,
    state: "sent" | "skipped" | "failed" | "retry",
    channel: "push" | "email" | null,
    reason: string | null,
  ): Promise<void>;
  /** The in-app inbox row (notify-dispatch, push skipped). ok = the call was answered. */
  writeInbox(input: InboxInput): Promise<{ ok: boolean; notificationId: string | null }>;
  sendPush(input: PushInput): Promise<PushResult>;
  markPushSent(notificationId: string): Promise<void>;
  signUnsubscribe(email: string, campaignId: string, exp: number): Promise<string>;
  sendEmail(input: EmailInput): Promise<{ ok: true } | { ok: false; error: string; status?: number }>;
  sha256Hex(input: string): Promise<string>;
  now(): Date;
  log(message: string): void;
}

export interface InboxInput {
  userId: string;
  type: string;
  title: string;
  body: string;
  deepLink: string;
  data: Record<string, unknown>;
  idempotencyKey: string;
}

export interface PushInput {
  userId: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  idempotencyKey: string;
}

export interface EmailInput {
  to: string;
  from: string;
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  idempotencyKey: string;
}

export const NUDGE_TYPE = "explorer_save_nudge";
export const NUDGE_DEEP_LINK = "mingla://home";
export const BATCH_LIMIT = 25;
export const RUN_BUDGET_MS = 20_000;
// Mingla's own marketing email goes from the campaigns domain (#4419, as admin-send-email).
export const NUDGE_FROM = "Mingla <hello@campaigns.usemingla.com>";
export const NUDGE_REPLY_TO = "noreply@usemingla.com";
// The no-brand unsubscribe token: the sentinel admin-send-email signs with, global scope.
export const NUDGE_UNSUBSCRIBE_BRAND_ID = "00000000-0000-4000-8000-372000000002";
export const UNSUBSCRIBE_LINK_ORIGIN = "https://usemingla.com/unsubscribe";
export const FOOTER_ADDRESS = "700 Corporate Center Dr, Raleigh, NC 27607, USA"; // as followByEmailBodies.ts
export const SUPPORT_EMAIL = "support@usemingla.com";
const NINETY_DAYS_S = 90 * 24 * 60 * 60;

/** Push answers that mean the request itself is wrong: trying again cannot help. */
export const PUSH_TERMINAL_CODES = new Set([
  "local_payload_invalid",
  "provider_request_invalid",
  "provider_request_rejected",
]);

export function inboxKey(row: Pick<NudgeRow, "userId" | "step">): string {
  return `${NUDGE_TYPE}:${row.step}:${row.userId}`;
}

/**
 * The OneSignal idempotency key: a UUID (push-utils refuses anything else) that is the same
 * every time for one person and step, so a retry after a crash cannot push twice.
 */
export async function pushIdempotencyKey(
  row: Pick<NudgeRow, "userId" | "step">,
  sha256Hex: (input: string) => Promise<string>,
): Promise<string> {
  const h = await sha256Hex(inboxKey(row));
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The unsubscribe token's expiry: fixed per person and step, so a retried email is byte-identical. */
export function unsubscribeExp(row: Pick<NudgeRow, "signedUpAt" | "step">): number {
  const signedUp = Math.floor(new Date(row.signedUpAt).getTime() / 1000);
  return signedUp + row.step * 3600 + NINETY_DAYS_S;
}

export interface BuiltNudgeEmail {
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
}

export function buildNudgeEmail(row: NudgeRow, unsubscribeToken: string): BuiltNudgeEmail {
  const unsubscribeUrl = `${UNSUBSCRIBE_LINK_ORIGIN}/${unsubscribeToken}?scope=global`;
  const paragraphs = row.emailBody.replace(/\r\n?/g, "\n").split(/\n{2,}/)
    .map((p) => p.trim()).filter((p) => p.length > 0);
  const bodyHtml = [
    renderHeadline(row.emailSubject),
    ...paragraphs.map((p) =>
      `<p style="margin:0 0 16px 0;font-family:Geist,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:#3F3D39;">${
        escapeHtml(p).replace(/\n/g, "<br>")
      }</p>`
    ),
    `<p style="margin:24px 0 0 0;">${renderPrimaryButton(APP_CTA_LABEL, MINGLA_APP_LINK_URL)}</p>`,
  ].join("");
  const html = renderShell({
    preheader: paragraphs[0]?.slice(0, 140) ?? row.emailSubject,
    bodyHtml,
    supportEmail: SUPPORT_EMAIL,
    footerAddress: FOOTER_ADDRESS,
    unsubscribeUrl,
  });
  const text = [
    paragraphs.join("\n\n"),
    `${APP_CTA_LABEL}: ${MINGLA_APP_LINK_URL}`,
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n\n");
  return { subject: row.emailSubject, html, text, unsubscribeUrl };
}

export interface NudgeCounts {
  claimed: number;
  push: number;
  email: number;
  skipped: number;
  retried: number;
  failed: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Outcome = "push" | "email" | "skipped" | "retried" | "failed";

async function sendEmailLeg(row: NudgeRow, deps: NudgeDeps): Promise<Outcome> {
  if (!row.emailAllowed || !row.email) {
    await deps.mark(row.userId, row.step, "skipped", null, "no_channel");
    return "skipped";
  }
  const token = await deps.signUnsubscribe(row.email, `explorer-save-nudge:${row.step}`, unsubscribeExp(row));
  const email = buildNudgeEmail(row, token);
  const result = await deps.sendEmail({
    to: row.email,
    from: NUDGE_FROM,
    replyTo: NUDGE_REPLY_TO,
    subject: email.subject,
    html: email.html,
    text: email.text,
    unsubscribeUrl: email.unsubscribeUrl,
    idempotencyKey: `explorer-save-nudge-${row.step}-${row.userId}`,
  });
  // 409: the provider already holds a send under this key (an earlier run that died before
  // recording it). The person has the email; sending again is what the key prevents.
  if (result.ok || result.status === 409) {
    await deps.mark(row.userId, row.step, "sent", "email", result.ok ? null : "already_accepted");
    return "email";
  }
  await deps.mark(row.userId, row.step, "retry", null, `email_${result.error}`);
  return "retried";
}

export async function processRow(row: NudgeRow, deps: NudgeDeps): Promise<Outcome> {
  if (!(await deps.stillDue(row.userId, row.step))) {
    await deps.mark(row.userId, row.step, "skipped", null, "not_due");
    return "skipped";
  }
  if (!row.pushAllowed) return await sendEmailLeg(row, deps);

  const key = inboxKey(row);
  const data = { deepLink: NUDGE_DEEP_LINK, step: row.step };
  const inbox = await deps.writeInbox({
    userId: row.userId,
    type: NUDGE_TYPE,
    title: row.pushTitle,
    body: row.pushBody,
    deepLink: NUDGE_DEEP_LINK,
    data,
    idempotencyKey: key,
  });
  if (!inbox.ok) {
    await deps.mark(row.userId, row.step, "retry", null, "inbox_failed");
    return "retried";
  }
  const push = await deps.sendPush({
    userId: row.userId,
    title: row.pushTitle,
    body: row.pushBody,
    // What notify-dispatch adds to a push: the app routes on type and deepLink and marks
    // the inbox row read by notificationId.
    data: { ...data, type: NUDGE_TYPE, ...(inbox.notificationId ? { notificationId: inbox.notificationId } : {}) },
    idempotencyKey: await pushIdempotencyKey(row, deps.sha256Hex),
  });
  if (push.accepted) {
    await deps.mark(row.userId, row.step, "sent", "push", null);
    if (inbox.notificationId) {
      try {
        await deps.markPushSent(inbox.notificationId);
      } catch {
        deps.log("[explorer-save-nudge] push_sent_flag_failed");
      }
    }
    return "push";
  }
  if (push.code === "provider_no_valid_subscription") return await sendEmailLeg(row, deps);
  if (PUSH_TERMINAL_CODES.has(push.code)) {
    deps.log(`[explorer-save-nudge] push_refused ${push.code}`);
    await deps.mark(row.userId, row.step, "failed", null, `push_${push.code}`);
    return "failed";
  }
  // "push_outcome_unknown" is the reason the database reads to bar this row from email.
  const reason = push.code === "provider_outcome_unknown" ? "push_outcome_unknown" : `push_${push.code}`;
  if (push.code !== "provider_rate_limited") deps.log(`[explorer-save-nudge] push_not_sent ${push.code}`);
  await deps.mark(row.userId, row.step, "retry", null, reason);
  return "retried";
}

export async function runNudge(req: Request, deps: NudgeDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!deps.isServiceBearer(req)) return json({ error: "unauthorized" }, 401);
  if (!deps.hasProviderKeys()) {
    // Claim nothing: everyone stays due for the next run.
    deps.log("[explorer-save-nudge] provider_key_missing");
    return json({ ok: false, error: "provider_key_missing" }, 503);
  }
  const started = deps.now().getTime();
  const counts: NudgeCounts = { claimed: 0, push: 0, email: 0, skipped: 0, retried: 0, failed: 0 };
  const due = await deps.claimDue(BATCH_LIMIT);
  counts.claimed = due.length;
  for (const row of due) {
    try {
      if (deps.now().getTime() - started >= RUN_BUDGET_MS) {
        await deps.mark(row.userId, row.step, "retry", null, "run_budget");
        counts.retried += 1;
        continue;
      }
      const outcome = await processRow(row, deps);
      if (outcome === "push") counts.push += 1;
      else if (outcome === "email") counts.email += 1;
      else if (outcome === "skipped") counts.skipped += 1;
      else if (outcome === "retried") counts.retried += 1;
      else counts.failed += 1;
    } catch (error) {
      // The row stays claimed; the next run after 30 minutes takes it again.
      counts.retried += 1;
      deps.log(`[explorer-save-nudge] row_failed ${error instanceof Error ? error.message : "error"}`);
    }
  }
  return json({ ok: true, ...counts });
}
