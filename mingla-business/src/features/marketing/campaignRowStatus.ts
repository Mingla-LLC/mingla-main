/**
 * #4972 — one owner for what a campaign row says, shared by the Campaigns list (CampaignCard) and
 * Blast Overview's Recent campaigns (OverviewRecentCampaignRow), so the same campaign never reads
 * "Scheduled" in one place and "Sending · 0 of 328" in the other, or "Failed" beside
 * "Not sent: no one in this audience could receive it.". Pure: no client imports.
 */
import { campaignFailureCopy } from "./campaignFailureCopy";
import {
  SENDING_GRADUALLY_META,
  cancelledCampaignLabel,
  pausedMeta,
} from "./deliverabilityLabels";

export interface CampaignRowStatusInput {
  id: string;
  status: string;
  channel?: string | null;
  scheduled_for?: string | null;
  failure_reason?: string | null;
  recipient_count?: number | null;
  paced_at?: string | null;
  held_at?: string | null;
  stopped_at?: string | null;
  email_resume_at?: string | null;
  event_started_skipped?: number | null;
}

/**
 * The email row whose line comes from the send's own progress (CampaignSendingMeta): going out
 * gradually or paused (paced_at / held_at, or a due email while the brand is held), or stopped by
 * the host part-way. Null for every other row.
 */
export function emailProgressRow<T extends CampaignRowStatusInput>(
  rows: readonly T[],
  brandHeld: boolean,
  nowMs: number = Date.now(),
): { row: T; held: boolean; stopped: boolean } | null {
  const paced = rows.find((row) =>
    row.channel === "email" && (row.status === "scheduled" || row.status === "sending") &&
    ((row.paced_at ?? null) !== null || (row.held_at ?? null) !== null));
  const dueWhileHeld = brandHeld
    ? rows.find((row) =>
      row.channel === "email" && row.status === "scheduled" && typeof row.scheduled_for === "string" &&
      new Date(row.scheduled_for).getTime() <= nowMs)
    : undefined;
  const sending = paced ?? dueWhileHeld;
  if (sending !== undefined) {
    return { row: sending, held: brandHeld || (sending.held_at ?? null) !== null, stopped: false };
  }
  const stopped = rows.find((row) =>
    row.channel === "email" && row.status === "cancelled" && (row.stopped_at ?? null) !== null);
  return stopped === undefined ? null : { row: stopped, held: false, stopped: true };
}

/**
 * The words for a row's status where they do not depend on a date: a waiting Message all, a
 * failure with its reason, a cancellation (Stopped, event started, Cancelled). Null means the
 * caller says it with its own date ("Scheduled for …", "Sent …", "Failed …", "Saved …").
 */
export function campaignStatusWords(row: CampaignRowStatusInput, brandHeld: boolean): string | null {
  switch (row.status) {
    case "sending":
      // A "Message all" waiting between passes (next pass time set) is not sending right now.
      if (row.channel === "email" && (row.email_resume_at ?? null) !== null) {
        return brandHeld || (row.held_at ?? null) !== null ? pausedMeta(null) : SENDING_GRADUALLY_META;
      }
      return "Sending now…";
    case "failed":
      if (row.failure_reason === "form_closed") return "Not sent: form closed";
      return campaignFailureCopy(row.failure_reason);
    case "cancelled":
      return cancelledCampaignLabel(row.stopped_at ?? null, row.event_started_skipped ?? 0);
    default:
      return null;
  }
}
