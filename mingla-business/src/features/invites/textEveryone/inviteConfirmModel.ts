/** #4764 — pure state of the "Text invites" confirm sheet. */
import type { InviteTextAllowance } from "../../../services/offeringInviteSendService";
import { splitInviteChannels, type InviteChannelSplit, type SplitPerson } from "./inviteChannelSplit";
import {
  allowanceLine,
  countLine,
  emailRestRow,
  overLimitLine,
  publishLine,
  pushRestRow,
  SEND,
  SEND_ON_PUBLISH,
  textNowRow,
} from "./textEveryoneCopy";

export type ConfirmSheetState = {
  kind: "normal" | "overLimit" | "draft";
  split: InviteChannelSplit;
  count: string;
  allowance: string | null;
  primaryLabel: string;
  publishNote: string | null;
  overLimit: { line: string; textNow: string; emailRest: string; pushRest: string } | null;
};

export function deriveConfirmSheetState(input: {
  people: readonly SplitPerson[];
  allowance: InviteTextAllowance | null;
  isDraft: boolean;
  eventName: string;
  emailRest?: boolean;
  pushRest?: boolean;
}): ConfirmSheetState {
  const remaining = input.allowance ? input.allowance.remaining : 0;
  const split = splitInviteChannels(input.people, remaining, { emailRest: input.emailRest, pushRest: input.pushRest });
  const over = input.allowance !== null && split.overLimitCount > 0;
  const kind: ConfirmSheetState["kind"] = over ? "overLimit" : input.isDraft ? "draft" : "normal";
  const rest = split.overLimitCount;
  return {
    kind,
    split,
    count: countLine(new Set(input.people.map((p) => p.brandPersonId)).size),
    allowance: input.allowance ? allowanceLine(remaining, Math.max(0, remaining - split.textCount)) : null,
    primaryLabel: input.isDraft ? SEND_ON_PUBLISH : SEND,
    publishNote: input.isDraft ? publishLine(input.eventName) : null,
    overLimit: over
      ? { line: overLimitLine(remaining, rest), textNow: textNowRow(remaining), emailRest: emailRestRow(rest), pushRest: pushRestRow(rest) }
      : null,
  };
}
