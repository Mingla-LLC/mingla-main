/**
 * #4972 — the few deliverability words that always-loaded screens show (campaign rows, People
 * rows, the Sent sheet, Blast Overview). Kept apart from deliverabilityCopy so the boot bundle
 * carries only these; deliverabilityCopy re-exports them, so every surface still says the same
 * thing. Pure: type-only imports.
 */
import type { CampaignSendProgress } from "../../services/marketing/emailDeliverabilityService";

const formatCount = (value: number): string => value.toLocaleString();

export const SENDING_GRADUALLY_META = "Sending gradually";

/**
 * "Paused · sends when the review is done" / "Paused · 1,240 of 3,800 sent · sends when the review
 * is done" (list row meta; #4972: the rest always says when it goes).
 */
export function pausedMeta(progress: CampaignSendProgress | null): string {
  if (progress === null || progress.sent === 0) return "Paused · sends when the review is done";
  return `Paused · ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent · sends when the review is done`;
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

export const OPENS_NOTE =
  "Opens are an estimate. Apple Mail and some privacy settings open every email automatically, so clicks are the better sign people read it.";

export function openedA11y(value: number): string {
  return `Opened, estimate: ${value}`;
}

/** #4972 — the Sent sheet after Send while paused: the campaign is saved and waits. */
export const HOLD_SAVED_TITLE = "Saved.";
export const HOLD_SAVED_BODY = "It sends once the pause is lifted.";

export const EMAIL_BOUNCED_LABEL = "Email bounced";
export const OPTED_OUT_LABEL = "Opted out";

/** "Stopped · 900 of 2,400 sent" (list row meta, design 2). `sent` falls back to the row's count. */
export function stoppedMeta(progress: CampaignSendProgress | null, fallbackSent: number | null = null): string {
  if (progress === null || progress.total <= 0) {
    return fallbackSent !== null && fallbackSent > 0 ? `${STOPPED_LABEL} · ${formatCount(fallbackSent)} sent` : STOPPED_LABEL;
  }
  return `${STOPPED_LABEL} · ${formatCount(progress.sent)} of ${formatCount(progress.total)} sent`;
}

export const STOP_TITLE = "Stop sending?";
export const STOP_CONFIRM = "Stop sending";
export const STOP_KEEP = "Keep sending";
export const STOP_ROW_ACTION = "Cancel";

export function stopDialogBody(progress: CampaignSendProgress | null | undefined): string {
  if (progress === null || progress === undefined) return "The people who already got it keep it. Nobody else will get it.";
  const remaining = Math.max(0, progress.total - progress.sent);
  return `${formatCount(progress.sent)} ${progress.sent === 1 ? "person" : "people"} already got it. The other ${formatCount(remaining)} won't.`;
}

/** #4972 — one method's row on the Sent sheet when it is waiting on the pause. */
export const HOLD_SAVED_ROW_STATUS = "Paused";
