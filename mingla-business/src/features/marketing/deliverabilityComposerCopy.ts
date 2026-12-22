/**
 * #4962 / #4972 — the composer's words for a gradual send and a paused brand.
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */
import type {
  EmailPacingEstimate,
} from "../../services/marketing/emailDeliverabilityService";
import {
  formatEtaFinish,
  formatPacedDuration,
  parseIso,
} from "./deliverabilityTime";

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


export const HOLD_WAITS_CAPTION = "This will send once the pause is lifted.";
