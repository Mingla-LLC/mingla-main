// #4912 bundle C — explorer-save-nudge: the logic, effect-free apart from injected deps.
//
// Every 10 minutes (pg_cron, service bearer only) it claims the explorers who are due a nudge
// (explorer_save_nudge_claim_due decides who: signed up 24 or 72 hours ago, daytime where they
// are, nothing saved, copy exists, switch on or a test account) and, for each one, in order:
//   1. reads again that the nudge is still right to send (the switch, the account, no save),
//      and once more just before the push and just before the email, since each wait is long
//      enough for a person to save;
//   2. when push is allowed: writes the inbox row, then sends ONE push. Accepted: done.
//      OneSignal says the person has no push subscription: go to step 3. Any other answer
//      never becomes an email: it is tried again 30 minutes later, or closed as failed when
//      the request itself is wrong. An unknown outcome also bars the row from email for good;
//   3. email, only when push is switched off or there is no subscription, and only when the
//      address may be emailed: the copy in the Mingla frame, one button, one-click unsubscribe.
//      Before the email is tried the row is barred from push for good. So one step never
//      produces two messages, whichever way a send's outcome is lost;
//   4. neither possible: closed as skipped (no_channel).
// A run stops starting work after 15 seconds and hands the rest back for the next run. With the
// time limits on each call (wiring.ts) the last person started still finishes inside pg_net's
// 30 second limit. A run in which people were claimed, nobody was
// reached and something failed answers 502, so the scheduled-job health read shows it.

import { escapeHtml } from "../_shared/email/escape.ts";
import { renderHeadline, renderPrimaryButton, renderShell } from "../_shared/email/shell.ts";
import { APP_CTA_LABEL, MINGLA_APP_LINK_URL } from "../_shared/email/appLink.ts";
import { FALLBACK_FROM, FALLBACK_REPLY_TO } from "../_shared/formsSenders.ts";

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
  /**
   * Bars the claimed row from push for good and answers whether the email may go to `email` now.
   * False when the row is no longer claimed, the address is no longer the person's, or they
   * have unsubscribed or switched email off since the claim.
   */
  emailOnly(userId: string, step: NudgeStep, email: string): Promise<boolean>;
  /** Whether the person may be pushed right now (the app's push switch and the Marketing chip). */
  pushStillAllowed(userId: string): Promise<boolean>;
  /** The in-app inbox row (notify-dispatch, push skipped). ok = the call was answered. */
  writeInbox(input: InboxInput): Promise<InboxAnswer>;
  sendPush(input: PushInput): Promise<PushResult>;
  markPushSent(notificationId: string): Promise<void>;
  signUnsubscribe(email: string, campaignId: string, exp: number): Promise<string>;
  sendEmail(input: EmailInput): Promise<{ ok: true } | { ok: false; error: string; status?: number }>;
  sha256Hex(input: string): Promise<string>;
  now(): Date;
  log(message: string): void;
}

export interface InboxAnswer {
  ok: boolean;
  notificationId: string | null;
  /** The team switched this alert off, or keeps it in the bell only: there is no push. */
  noPush?: "alert_off" | "list_only";
  /** The team's Sound or Quiet. */
  loud?: boolean;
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
  /** The inbox row this push belongs to. */
  rowId: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  loud?: boolean;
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
  oneClickUrl: string;
  idempotencyKey: string;
}

export const NUDGE_TYPE = "explorer_save_nudge";
export const NUDGE_DEEP_LINK = "mingla://home";
export const BATCH_LIMIT = 25;
export const RUN_BUDGET_MS = 15_000;
// Sent as Mingla's form follow-ups are (#4452): from usemingla.com, with replies to the team.
// Not from campaigns.usemingla.com: resend-webhook treats every delivery event from that domain
// as a campaign's, and one it cannot match to a campaign or an Admin send is refused and retried.
export const NUDGE_FROM = `Mingla <${FALLBACK_FROM}>`;
export const NUDGE_REPLY_TO = FALLBACK_REPLY_TO;
// Mingla's own (no brand) unsubscribe, the one form follow-ups use (#4452): the link opens
// usemingla.com/unsubscribe, the mail client's one-click posts to the API route, and both end in
// self-serve-unsubscribe, which stops all Mingla marketing email to the address. A token with no
// brand must carry a `form:` campaign id (marketingTokens.ts); this one names the nudge.
export const SITE = "https://usemingla.com";
export function unsubscribeCampaignId(step: NudgeStep): string {
  return `form:explorer-save-nudge-${step}`;
}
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
  // Labelled version 4, like the database UUIDs every other caller passes.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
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
  oneClickUrl: string;
}

export function buildNudgeEmail(row: NudgeRow, unsubscribeToken: string): BuiltNudgeEmail {
  const unsubscribeUrl = `${SITE}/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const oneClickUrl = `${SITE}/api/unsubscribe/one-click?token=${encodeURIComponent(unsubscribeToken)}`;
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
  return { subject: row.emailSubject, html, text, unsubscribeUrl, oneClickUrl };
}

export interface NudgeCounts {
  claimed: number;
  push: number;
  email: number;
  skipped: number;
  retried: number;
  failed: number;
}

/**
 * An email answer that is about this message or this address, so trying again cannot help.
 * A refused key or a blocked sender (401, 403) is not one: that is ours to fix, and the
 * person should still get the email once it is.
 */
export function emailRefusedForGood(status: number | undefined): boolean {
  return status === 400 || status === 422;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** `trouble` marks an outcome that came from something going wrong, not from a rule. */
interface Outcome {
  kind: "push" | "email" | "skipped" | "retried" | "failed";
  trouble?: boolean;
}

async function sendEmailLeg(row: NudgeRow, deps: NudgeDeps): Promise<Outcome> {
  if (!row.emailAllowed || !row.email) {
    await deps.mark(row.userId, row.step, "skipped", null, "no_channel");
    return { kind: "skipped" };
  }
  // From here this step is email only: if this run dies or the answer is lost, a later run
  // must not add a push to an email that may have arrived. The same call reads the person's
  // email switches and unsubscribes again; on a no, nothing is sent and the row is left for
  // the next claim, which closes it.
  if (!(await deps.emailOnly(row.userId, row.step, row.email))) return { kind: "skipped" };
  if (!(await deps.stillDue(row.userId, row.step))) return await handBack(row, deps);
  const token = await deps.signUnsubscribe(row.email, unsubscribeCampaignId(row.step), unsubscribeExp(row));
  const email = buildNudgeEmail(row, token);
  const result = await deps.sendEmail({
    to: row.email,
    from: NUDGE_FROM,
    replyTo: NUDGE_REPLY_TO,
    subject: email.subject,
    html: email.html,
    text: email.text,
    unsubscribeUrl: email.unsubscribeUrl,
    oneClickUrl: email.oneClickUrl,
    idempotencyKey: `explorer-save-nudge-${row.step}-${row.userId}`,
  });
  if (result.ok) {
    await deps.mark(row.userId, row.step, "sent", "email", null);
    return { kind: "email" };
  }
  // A 409 is not a receipt: the provider answers it when the same key arrives with different
  // words (the copy was edited between tries) or while an earlier request is still in flight.
  // An identical retry of an accepted email gets the original 200. So a 409 is tried again.
  if (emailRefusedForGood(result.status)) {
    deps.log(`[explorer-save-nudge] email_refused ${result.error}`);
    await deps.mark(row.userId, row.step, "failed", null, `email_${result.error}`);
    return { kind: "failed", trouble: true };
  }
  await deps.mark(row.userId, row.step, "retry", null, `email_${result.error}`);
  return { kind: "retried", trouble: true };
}

/**
 * Saved, switched off or gone since the claim. Handed back, not closed: the claim closes it as
 * saved or as past its window, and takes it again if the switch comes back on.
 */
async function handBack(row: NudgeRow, deps: NudgeDeps): Promise<Outcome> {
  await deps.mark(row.userId, row.step, "retry", null, "not_due");
  return { kind: "skipped" };
}

export async function processRow(row: NudgeRow, deps: NudgeDeps): Promise<Outcome> {
  if (!(await deps.stillDue(row.userId, row.step))) return await handBack(row, deps);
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
  // #4931: the team chose no push here. That is not a reason to write an email instead.
  if (inbox.ok && inbox.noPush) {
    await deps.mark(row.userId, row.step, "skipped", null, inbox.noPush);
    return { kind: "skipped" };
  }
  // #4931: a push needs its saved row.
  if (!inbox.ok || !inbox.notificationId) {
    await deps.mark(row.userId, row.step, "retry", null, "inbox_failed");
    return { kind: "retried", trouble: true };
  }
  // The inbox call can take seconds: the person may have saved meanwhile.
  if (!(await deps.stillDue(row.userId, row.step))) return await handBack(row, deps);
  // ...or switched push off: then this is an email, as it would have been at the claim.
  if (!(await deps.pushStillAllowed(row.userId))) return await sendEmailLeg(row, deps);
  const push = await deps.sendPush({
    userId: row.userId,
    rowId: inbox.notificationId,
    ...(inbox.loud === undefined ? {} : { loud: inbox.loud }),
    title: row.pushTitle,
    body: row.pushBody,
    // What notify-dispatch adds to a push: the app routes on type and deepLink and marks
    // the inbox row read by notificationId.
    data: { ...data, type: NUDGE_TYPE, notificationId: inbox.notificationId },
    idempotencyKey: await pushIdempotencyKey(row, deps.sha256Hex),
  });
  if (push.accepted) {
    await deps.mark(row.userId, row.step, "sent", "push", null);
    try {
      await deps.markPushSent(inbox.notificationId);
    } catch {
      deps.log("[explorer-save-nudge] push_sent_flag_failed");
    }
    return { kind: "push" };
  }
  if (push.code === "provider_no_valid_subscription") return await sendEmailLeg(row, deps);
  if (PUSH_TERMINAL_CODES.has(push.code)) {
    deps.log(`[explorer-save-nudge] push_refused ${push.code}`);
    await deps.mark(row.userId, row.step, "failed", null, `push_${push.code}`);
    return { kind: "failed", trouble: true };
  }
  // "push_outcome_unknown" is the reason the database reads to bar this row from email.
  const reason = push.code === "provider_outcome_unknown" ? "push_outcome_unknown" : `push_${push.code}`;
  deps.log(`[explorer-save-nudge] push_not_sent ${push.code}`);
  await deps.mark(row.userId, row.step, "retry", null, reason);
  return { kind: "retried", trouble: true };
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
  let trouble = 0;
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
      if (outcome.kind === "push") counts.push += 1;
      else if (outcome.kind === "email") counts.email += 1;
      else if (outcome.kind === "skipped") counts.skipped += 1;
      else if (outcome.kind === "retried") counts.retried += 1;
      else counts.failed += 1;
      if (outcome.trouble) trouble += 1;
    } catch (error) {
      // The row stays claimed; a run 30 minutes on takes it again.
      counts.retried += 1;
      trouble += 1;
      deps.log(`[explorer-save-nudge] row_failed ${error instanceof Error ? error.message : "error"}`);
    }
  }
  if (counts.claimed > 0) deps.log(`[explorer-save-nudge] run ${JSON.stringify(counts)}`);
  // Things went wrong and nobody was reached: say so, so the job's health read is not green.
  const ok = !(trouble > 0 && counts.push + counts.email === 0);
  return json({ ok, ...counts }, ok ? 200 : 502);
}
