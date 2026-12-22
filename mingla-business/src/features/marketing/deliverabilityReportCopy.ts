/**
 * #4962 / #4972 — the campaign report's progress, cells, opens note and "Sent from" line.
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */
import type {
  CampaignSendProgress,
} from "../../services/marketing/emailDeliverabilityService";
import {
  formatCount,
  formatEtaClock,
  formatEtaFinish,
} from "./deliverabilityTime";
import {
  sendProgressKind,
} from "./deliverabilityProgressCopy";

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
export const CANT_RECEIVE_NOTE =
  "\"Can't receive email\" are addresses that bounced before, so Mingla skipped them.";


/** Q5, quiet. The real address the campaign used; never a tier word. */
export function sentFromLine(fromDisplay: string | null | undefined, fromAddress: string | null | undefined): string | null {
  const address = typeof fromAddress === "string" ? fromAddress.trim() : "";
  if (address.length === 0) return null;
  const display = typeof fromDisplay === "string" ? fromDisplay.trim() : "";
  return display.length > 0 ? `Sent from ${display} <${address}>` : `Sent from ${address}`;
}
