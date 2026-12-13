/** #4764 — turns biz_offering_invite_send_progress_v1 into "Sent {done} of {total}". */
import type { InviteSendProgress } from "../../../services/offeringInviteSendService";
import { failedLine, finishToast, progressLine } from "./textEveryoneCopy";

export type ProgressView = { done: number; total: number; failed: number; skipped: number; finished: boolean; line: string; failedLine: string | null };

export function deriveProgressView(p: InviteSendProgress | null | undefined): ProgressView | null {
  if (!p || p.state === "not_found") return null;
  const channels = Object.values(p.channels ?? {}).filter(Boolean);
  // The channel reaching the most people speaks for the send (one row per person).
  const lead = channels.reduce<null | (typeof channels)[number]>((best, c) => (c && (!best || c.total > best.total) ? c : best), null);
  const total = Math.max(p.selectedCount ?? 0, lead?.total ?? 0);
  const sent = lead?.sent ?? 0;
  const failed = lead?.failed ?? 0;
  const skipped = lead?.skipped ?? 0;
  const finished = p.state === "done";
  const done = Math.min(total, sent);
  return { done, total, failed, skipped, finished, line: progressLine(done, total), failedLine: failed > 0 ? failedLine(failed) : null };
}

export const finishToastMessage = (v: ProgressView): string => finishToast(v.done, v.skipped + v.failed);
