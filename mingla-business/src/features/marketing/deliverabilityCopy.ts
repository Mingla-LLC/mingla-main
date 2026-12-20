/**
 * #4962 — every word the Host app says about how email leaves Mingla: gradual
 * ("paced") sends, honest progress, the health warning and pause, the list
 * counts, and the quiet "Sent from" line. Pure functions and constants so the
 * words are tested once and every surface (card, report, composer, sheet) says
 * the same thing.
 *
 * Rules the copy keeps (design page, sections 1 to 4):
 *  - never a tier, "updates", "probation" or a threshold;
 *  - never who complained: a spam complaint reads exactly like an unsubscribe;
 *  - times are "about"; the hours come from the server's estimate.
 */

import type {
  BrandEmailHealth,
  CampaignSendProgress,
  EmailPacingEstimate,
} from "../../services/marketing/emailDeliverabilityService";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Past this the honest phrase is "over the next day or so", not a clock. */
const MAX_CLOCK_HOURS = 18;

export function parseIso(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** "about 40 minutes", "about 3 hours", "about 3 days", "over the next day or so" (no estimate). */
export function formatPacedDuration(etaIso: string | null, nowMs: number): string {
  const eta = parseIso(etaIso);
  if (eta === null) return "over the next day or so";
  const diff = Math.max(0, eta - nowMs);
  if (diff < HOUR_MS) {
    const minutes = Math.max(5, Math.round(diff / MINUTE_MS / 5) * 5);
    return `about ${minutes} minutes`;
  }
  const hours = Math.max(1, Math.round(diff / HOUR_MS));
  if (hours > MAX_CLOCK_HOURS) {
    const days = Math.max(1, Math.round(diff / DAY_MS));
    return days === 1 ? "about a day" : `about ${days} days`;
  }
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** "4:10 PM" today, "Dec 20, 4:10 PM" another day. Null when there is no estimate. */
export function formatEtaClock(etaIso: string | null, nowMs: number): string | null {
  const eta = parseIso(etaIso);
  if (eta === null) return null;
  const when = new Date(eta);
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = when.toDateString() === new Date(nowMs).toDateString();
  if (sameDay) return time;
  const day = when.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

/**
 * When a paced send should finish: "4:10 PM" if that is today, otherwise the day only
 * ("Mon, Dec 22"): a finish days away is held to a daily allowance, so a clock time would
 * promise more than the estimate knows. Null when there is no estimate.
 */
export function formatEtaFinish(etaIso: string | null, nowMs: number): string | null {
  const eta = parseIso(etaIso);
  if (eta === null) return null;
  const when = new Date(eta);
  if (when.toDateString() === new Date(nowMs).toDateString()) {
    return when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return when.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

const formatCount = (value: number): string => value.toLocaleString();

// ---------------------------------------------------------------------------
// 1 · Composer: a big send says how it will go out, once
// ---------------------------------------------------------------------------

/**
 * The footer caption above the Send row. Null for a small send. It names the same finish as
 * the Ready to send block (pacedReviewBlock): a send that finishes today reads as a duration,
 * one that runs into another day names that day.
 */
export function pacedFooterCaption(
  estimate: EmailPacingEstimate | null | undefined,
  nowMs: number,
  scheduledFromLabel: string | null = null,
): string | null {
  if (estimate === null || estimate === undefined || !estimate.willPace) return null;
  const duration = formatPacedDuration(estimate.eta, nowMs);
  if (scheduledFromLabel !== null) {
    // The estimate counts from now, so a scheduled send gives how long, not a date.
    return estimate.eta === null
      ? `Big send: goes out over the next day or so from ${scheduledFromLabel}, most engaged guests first.`
      : `Big send: goes out over ${duration} from ${scheduledFromLabel}, most engaged guests first.`;
  }
  const finish = formatEtaFinish(estimate.eta, nowMs);
  if (finish === null) return "Big send: goes out over the next day or so, most engaged guests first.";
  return finishesToday(estimate.eta, nowMs)
    ? `Big send: goes out over ${duration}, most engaged guests first.`
    : `Big send: goes out gradually, finishing by about ${finish}, most engaged guests first.`;
}

function finishesToday(etaIso: string | null, nowMs: number): boolean {
  const eta = parseIso(etaIso);
  return eta !== null && new Date(eta).toDateString() === new Date(nowMs).toDateString();
}

export interface PacedReviewBlock {
  title: string;
  body: string;
  deliveryLabel: string;
}

/** The "Big send, sent gradually" block on the Ready to send sheet. Null for a small send. */
export function pacedReviewBlock(
  estimate: EmailPacingEstimate | null | undefined,
  nowMs: number,
): PacedReviewBlock | null {
  if (estimate === null || estimate === undefined || !estimate.willPace) return null;
  const finish = formatEtaFinish(estimate.eta, nowMs);
  const over = finish === null ? "over the next day or so," : `over ${formatPacedDuration(estimate.eta, nowMs)}`;
  const expected = finish === null ? "" : ` Expected to finish by about ${finish}.`;
  return {
    title: "Big send, sent gradually",
    body: `This goes out ${over} so inboxes keep trusting it. Your most engaged guests get it first.${expected}`,
    deliveryLabel: finish === null ? "Now, over the next day or so" : `Now, finishing by about ${finish}`,
  };
}

/**
 * The "Sent" sheet after a send the server will pace: it goes out gradually, and when it
 * should finish (the composer's estimate). Null for a send that is not paced, which keeps the
 * sheet's usual "goes out in under a minute".
 */
export function pacedSentNote(
  estimate: EmailPacingEstimate | null | undefined,
  nowMs: number,
): string | null {
  if (estimate === null || estimate === undefined || !estimate.willPace) return null;
  const finish = formatEtaFinish(estimate.eta, nowMs);
  return finish === null
    ? "It goes out gradually over the next day or so, most engaged guests first."
    : `It goes out gradually, most engaged guests first, finishing by about ${finish}.`;
}

// ---------------------------------------------------------------------------
// 2 · Honest progress
// ---------------------------------------------------------------------------

export type SendProgressKind = "none" | "sending" | "paused" | "finished" | "stopped";

/**
 * What a paced email campaign is doing, from the server's counts.
 *  - none: not a paced send (small send, not started, or the pacing is off).
 *  - paused: the brand's emails are on hold and some are still waiting.
 *  - sending: some were sent and some are still waiting for room.
 *  - finished: it was paced and nothing is waiting any more.
 *  - stopped: the host stopped it; the ones still waiting were not sent.
 */
export function sendProgressKind(progress: CampaignSendProgress | null | undefined): SendProgressKind {
  if (progress === null || progress === undefined) return "none";
  if (progress.stoppedAt !== null) return "stopped";
  if (progress.pacedAt === null && progress.heldAt === null && progress.waitingHeld === 0) return "none";
  if (progress.waitingHeld > 0) return "paused";
  if (progress.waitingPaced > 0) return "sending";
  return progress.pacedAt !== null ? "finished" : "none";
}

/** "Sending · 1,240 of 3,800 · done by about 4:10 PM" or "… · done by about Mon, Dec 22" (list row meta). */
export function sendingMeta(progress: CampaignSendProgress, nowMs: number): string {
  const clock = formatEtaFinish(progress.eta, nowMs);
  const head = `Sending · ${formatCount(progress.sent)} of ${formatCount(progress.total)}`;
  return clock === null
    ? `${head} · the rest over the next day or so`
    : `${head} · done by about ${clock}`;
}

/**
 * #4972 — a "Message all" waiting between passes has no per-person counts on the list (its
 * people are on the checkout ledger), so its row says what it is doing: going out gradually, or
 * paused (pausedMeta(null)). Never "Sending now…" while it waits.
 */
export const SENDING_GRADUALLY_META = "Sending gradually";

/**
 * "Paused · sends when the review is done" / "Paused · 1,240 of 3,800 sent · sends when the review
 * is done" (list row meta; #4972: the rest always says when it goes).
 */
export function pausedMeta(progress: CampaignSendProgress | null): string {
  if (progress === null || progress.sent === 0) return "Paused · sends when the review is done";
  return `Paused · ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent · sends when the review is done`;
}

export function pausedMetaA11y(name: string, progress: CampaignSendProgress | null): string {
  return progress === null || progress.sent === 0
    ? `Paused campaign ${name}, sends when the review is done`
    : `Paused campaign ${name}, ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent, the rest sends when the review is done`;
}

/**
 * The one word for a cancelled campaign, on every surface (Campaigns list, Overview): a send the
 * host stopped part-way (stopped_at set) is "Stopped"; one cancelled before it went is "Cancelled".
 */
export const STOPPED_LABEL = "Stopped";
export const CANCELLED_LABEL = "Cancelled";
/**
 * #4972 (B) — a "Message all" the event-start cut-off ended before anyone got it was not cancelled
 * by the host: it reads "Not sent: the event had started", the words its report uses.
 */
export const EVENT_STARTED_LABEL = "Not sent: the event had started";
export function cancelledCampaignLabel(
  stoppedAt: string | null | undefined,
  eventStartedSkipped: number | null | undefined = 0,
): string {
  if (typeof stoppedAt === "string" && stoppedAt.length > 0) return STOPPED_LABEL;
  return (eventStartedSkipped ?? 0) > 0 ? EVENT_STARTED_LABEL : CANCELLED_LABEL;
}

/** "Stopped · 900 of 2,400 sent" (list row meta, design 2). `sent` falls back to the row's count. */
export function stoppedMeta(progress: CampaignSendProgress | null, fallbackSent: number | null = null): string {
  if (progress === null || progress.total <= 0) {
    return fallbackSent !== null && fallbackSent > 0 ? `${STOPPED_LABEL} · ${formatCount(fallbackSent)} sent` : STOPPED_LABEL;
  }
  return `${STOPPED_LABEL} · ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent`;
}

export function stoppedMetaA11y(name: string, progress: CampaignSendProgress | null): string {
  return progress === null || progress.total <= 0
    ? `Stopped campaign ${name}`
    : `Stopped campaign ${name}, ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent`;
}

/** The Stop dialog (design 2): "Stop sending?" with Keep sending (focused) and Stop sending. */
export const STOP_TITLE = "Stop sending?";
export const STOP_CONFIRM = "Stop sending";
export const STOP_KEEP = "Keep sending";
export const STOP_ROW_ACTION = "Cancel";

export function stopDialogBody(progress: CampaignSendProgress | null | undefined): string {
  if (progress === null || progress === undefined) return "The people who already got it keep it. Nobody else will get it.";
  const remaining = Math.max(0, progress.total - progress.sent);
  return `${formatCount(progress.sent)} ${progress.sent === 1 ? "person" : "people"} already got it. The other ${formatCount(remaining)} won't.`;
}

export function progressBarA11y(progress: CampaignSendProgress): string {
  return `Sent ${formatCount(progress.sent)} of ${formatCount(progress.total)}`;
}

/** Share of the campaign already sent, 0 to 1. */
export function progressFraction(progress: CampaignSendProgress): number {
  if (progress.total <= 0) return 0;
  return Math.max(0, Math.min(1, progress.sent / progress.total));
}

export interface ReportStatus {
  headline: string;
  detail: string;
}

/** The report's status block for a paced send. Null when the campaign is not paced. */
export function reportProgressStatus(
  progress: CampaignSendProgress | null | undefined,
  nowMs: number,
  firstSentIso: string | null = null,
  lastSentIso: string | null = null,
): ReportStatus | null {
  const kind = sendProgressKind(progress);
  if (progress === null || progress === undefined || kind === "none") return null;
  if (kind === "stopped") {
    return { headline: "Stopped", detail: `${formatCount(progress.sent)} of ${formatCount(progress.total)} sent.` };
  }
  if (kind === "paused") {
    return {
      headline: "Paused while Mingla reviews your emails",
      detail: `${formatCount(progress.sent)} of ${formatCount(progress.total)} sent. The rest goes out once the pause is lifted.`,
    };
  }
  if (kind === "sending") {
    const clock = formatEtaFinish(progress.eta, nowMs);
    const rest = clock === null ? "the rest over the next day or so" : `the rest by about ${clock}`;
    return {
      headline: "Sending gradually",
      detail: `${formatCount(progress.sent)} of ${formatCount(progress.total)} sent · ${rest}. Most engaged guests went first.`,
    };
  }
  const start = formatEtaClock(firstSentIso, nowMs);
  const end = formatEtaClock(lastSentIso, nowMs);
  return {
    headline: "Sent gradually",
    detail: start !== null && end !== null
      ? `Went out gradually between ${start} and ${end}.`
      : "Went out gradually so inboxes keep trusting it.",
  };
}

/** The extra report cells (D13 / spec 4.6). Zero-valued "not sent, event started" is hidden. */
export interface ReportExtraCell {
  key: "waiting" | "cant_receive" | "event_started";
  label: string;
  value: number;
}

export function reportExtraCells(progress: CampaignSendProgress | null | undefined): ReportExtraCell[] {
  if (progress === null || progress === undefined) return [];
  const cells: ReportExtraCell[] = [];
  const waiting = progress.waitingPaced + progress.waitingHeld;
  if (waiting > 0) cells.push({ key: "waiting", label: "Waiting to send", value: waiting });
  if (progress.skippedUndeliverable > 0) {
    cells.push({ key: "cant_receive", label: "Can't receive email", value: progress.skippedUndeliverable });
  }
  if (progress.notSentEventStarted > 0) {
    cells.push({ key: "event_started", label: "Not sent, event started", value: progress.notSentEventStarted });
  }
  return cells;
}

// ---------------------------------------------------------------------------
// D13 · clicks lead, opens are an estimate
// ---------------------------------------------------------------------------

export const OPENED_ESTIMATE_LABEL = "Opened (estimate)";
export const OPENS_NOTE =
  "Opens are an estimate. Apple Mail and some privacy settings open every email automatically, so clicks are the better sign people read it.";
export const CANT_RECEIVE_NOTE =
  "\"Can't receive email\" are addresses that bounced before, so Mingla skipped them.";

export function openedA11y(value: number): string {
  return `Opened, estimate: ${value}`;
}

/** Q5, quiet. The real address the campaign used; never a tier word. */
export function sentFromLine(fromDisplay: string | null | undefined, fromAddress: string | null | undefined): string | null {
  const address = typeof fromAddress === "string" ? fromAddress.trim() : "";
  if (address.length === 0) return null;
  const display = typeof fromDisplay === "string" ? fromDisplay.trim() : "";
  return display.length > 0 ? `Sent from ${display} <${address}>` : `Sent from ${address}`;
}

// ---------------------------------------------------------------------------
// 3 · Health: a calm warning first, a pause only if it keeps up
// ---------------------------------------------------------------------------

export const WARNING_BODY =
  "Sending fewer, more relevant emails helps them land in inboxes. If this keeps up, new email campaigns will pause until Mingla reviews them.";
export const WARNING_BUTTON = "How to fix it";
export const WARNING_TIPS: readonly string[] = [
  "Send less often to the same guests. One promo a week is plenty.",
  "Send to people who recently bought, RSVP'd or clicked.",
  "Only add people who asked to hear from you.",
];

export function warningTitle(metric: BrandEmailHealth["metric"]): string {
  switch (metric) {
    case "bounce":
      return "Your recent emails are getting more bounces than usual.";
    case "complaint":
      return "Your recent emails are getting a few spam reports.";
    case "unsubscribe":
    case "fatigue":
    default:
      return "Your recent emails are getting more unsubscribes than usual.";
  }
}

export function holdTitle(brandName: string | null): string {
  return `Email campaigns are paused while Mingla reviews ${brandName !== null && brandName.trim().length > 0 ? brandName.trim() : "your account"}.`;
}
export const HOLD_REASON =
  "Too many people unsubscribed from, or couldn't receive, your recent emails. Your campaigns are saved and send once the pause is lifted. We'll be in touch within 1 working day.";
export const HOLD_REASSURE = "Ticket emails, texts and push still go out.";
export const HOLD_BUTTON = "Contact support";
/** Composer, Option A (U1): Send stays and the campaign waits. */
export const HOLD_WAITS_CAPTION = "This will send once the pause is lifted.";
/** #4972 — the Sent sheet after Send while paused: the campaign is saved and waits. */
export const HOLD_SAVED_TITLE = "Saved.";
export const HOLD_SAVED_BODY = "It sends once the pause is lifted.";
/** #4972 — one method's row on the Sent sheet when it is waiting on the pause. */
export const HOLD_SAVED_ROW_STATUS = "Paused";

// ---------------------------------------------------------------------------
// 4 · List cleaning: counts, never who
// ---------------------------------------------------------------------------

export const LIST_CELL_CANT_RECEIVE = "Can't receive email";
export const LIST_CELL_OPTED_OUT = "Opted out of email";

export function listHealthExplainer(bounced: number): string {
  return `${formatCount(bounced)} ${bounced === 1 ? "address" : "addresses"} bounced, so Mingla stops emailing ${bounced === 1 ? "it" : "them"} automatically. You can still reach them by text or push.`;
}

export function listHealthGroupLabel(bounced: number, optedOut: number): string {
  return `Email list: ${formatCount(bounced)} can't receive email, ${formatCount(optedOut)} opted out`;
}

export const EMAIL_BOUNCED_LABEL = "Email bounced";
export const OPTED_OUT_LABEL = "Opted out";
export const EMAIL_BOUNCED_DETAIL =
  "Their inbox said this address doesn't exist, so Mingla stopped emailing it. If it was a typo, update the address and email works again.";
