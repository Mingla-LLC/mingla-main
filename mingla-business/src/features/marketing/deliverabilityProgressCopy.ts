/**
 * #4962 / #4972 — how far a send has got: the row meta and the progress bar.
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */
import type {
  CampaignSendProgress,
} from "../../services/marketing/emailDeliverabilityService";
import {
  formatCount,
  formatEtaFinish,
} from "./deliverabilityTime";
import { pausedMeta } from "./deliverabilityLabels";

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


export function pausedMetaA11y(name: string, progress: CampaignSendProgress | null): string {
  return progress === null || progress.sent === 0
    ? `Paused campaign ${name}, sends when the review is done`
    : `Paused campaign ${name}, ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent, the rest sends when the review is done`;
}



export function stoppedMetaA11y(name: string, progress: CampaignSendProgress | null): string {
  return progress === null || progress.total <= 0
    ? `Stopped campaign ${name}`
    : `Stopped campaign ${name}, ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent`;
}

/** The Stop dialog (design 2): "Stop sending?" with Keep sending (focused) and Stop sending. */

export function progressBarA11y(progress: CampaignSendProgress): string {
  return `Sent ${formatCount(progress.sent)} of ${formatCount(progress.total)}`;
}

/** Share of the campaign already sent, 0 to 1. */
export function progressFraction(progress: CampaignSendProgress): number {
  if (progress.total <= 0) return 0;
  return Math.max(0, Math.min(1, progress.sent / progress.total));
}
