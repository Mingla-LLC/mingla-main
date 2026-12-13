/**
 * #4764 — send the split as TWO groups through offeringInviteSendService:
 * the SMS group (sms + email + push) and the rest (email + push). Each group is
 * previewed then executed (chunked at 500 people per preview, the server cap).
 * The SMS group's first clientRequestId is the one the progress card follows.
 *
 * invite_text_monthly_limit_exceeded is never swallowed: it is rethrown so
 * the sheet re-reads the allowance and shows the over-limit state.
 */
import {
  executeInvitePeople,
  MAX_INVITE_PEOPLE_PER_PREVIEW,
  previewInvitePeople,
  type InviteChannel,
  type InvitePreview,
} from "../../../services/offeringInviteSendService";
import type { InviteChannelSplit } from "./inviteChannelSplit";

export type SendDeps = {
  preview: typeof previewInvitePeople;
  execute: typeof executeInvitePeople;
  newRequestId: () => string;
};

export type SendResult = {
  /** the id progress follows: the SMS group's when there is one, else the first group's. */
  clientRequestId: string;
  smsRequestIds: string[];
  otherRequestIds: string[];
  textCount: number;
  otherCount: number;
  skipReasonCounts: Record<string, number>;
};

const chunk = (ids: string[]): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_INVITE_PEOPLE_PER_PREVIEW) out.push(ids.slice(i, i + MAX_INVITE_PEOPLE_PER_PREVIEW));
  return out;
};

async function sendGroup(
  eventId: string,
  ids: string[],
  channels: InviteChannel[],
  deps: SendDeps,
  skip: Record<string, number>,
): Promise<string[]> {
  if (ids.length === 0 || channels.length === 0) return [];
  const requestIds: string[] = [];
  for (const part of chunk(ids)) {
    const preview: InvitePreview = await deps.preview({ eventId, brandPersonIds: part, channels });
    Object.entries(preview.skipReasonCounts ?? {}).forEach(([k, n]) => {
      skip[k] = (skip[k] ?? 0) + (Number(n) || 0);
    });
    const clientRequestId = deps.newRequestId();
    await deps.execute({ previewId: preview.previewId, clientRequestId });
    requestIds.push(clientRequestId);
  }
  return requestIds;
}

export async function sendSplitInvites(eventId: string, split: InviteChannelSplit, deps: SendDeps): Promise<SendResult> {
  const skip: Record<string, number> = {};
  const smsRequestIds = await sendGroup(eventId, split.sms.ids, split.sms.channels, deps, skip);
  const otherRequestIds = await sendGroup(eventId, split.other.ids, split.other.channels, deps, skip);
  return {
    clientRequestId: smsRequestIds[0] ?? otherRequestIds[0] ?? "",
    smsRequestIds,
    otherRequestIds,
    textCount: split.textCount,
    otherCount: split.otherCount,
    skipReasonCounts: skip,
  };
}

export const defaultSendDeps = (newRequestId: () => string): SendDeps => ({
  preview: previewInvitePeople,
  execute: executeInvitePeople,
  newRequestId,
});
