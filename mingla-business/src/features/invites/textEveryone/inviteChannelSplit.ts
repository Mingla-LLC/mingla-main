/**
 * #4764 — who gets a Mingla text and who gets email + push.
 *
 * The first `remaining` people WITH a phone get SMS (plus email and push);
 * everyone else gets email + push only. Order is the host's order.
 */
import type { InviteChannel } from "../../../services/offeringInviteSendService";

export type SplitPerson = { brandPersonId: string; hasPhone: boolean; hasEmail?: boolean; hasAccount?: boolean };

export type InviteChannelSplit = {
  sms: { ids: string[]; channels: InviteChannel[] };
  other: { ids: string[]; channels: InviteChannel[] };
  /** people who get a Mingla text. */
  textCount: number;
  /** everyone else (email / push / not sent). */
  otherCount: number;
  /** people WITH a phone who are over the allowance. */
  overLimitCount: number;
  /** people with no phone at all. */
  noPhoneCount: number;
};

export function splitInviteChannels(
  people: readonly SplitPerson[],
  remaining: number,
  opts: { smsEnabled?: boolean; emailRest?: boolean; pushRest?: boolean } = {},
): InviteChannelSplit {
  const smsEnabled = opts.smsEnabled !== false;
  const restChannels: InviteChannel[] = [
    ...(opts.emailRest === false ? [] : (["email"] as InviteChannel[])),
    ...(opts.pushRest === false ? [] : (["push"] as InviteChannel[])),
  ];
  const cap = smsEnabled ? Math.max(0, Math.floor(remaining)) : 0;
  const smsIds: string[] = [];
  const otherIds: string[] = [];
  let withPhone = 0;
  let noPhone = 0;
  const seen = new Set<string>();
  for (const p of people) {
    if (seen.has(p.brandPersonId)) continue;
    seen.add(p.brandPersonId);
    if (p.hasPhone) {
      withPhone += 1;
      if (smsIds.length < cap) {
        smsIds.push(p.brandPersonId);
        continue;
      }
    } else {
      noPhone += 1;
    }
    otherIds.push(p.brandPersonId);
  }
  return {
    sms: { ids: smsIds, channels: ["sms", "email", "push"] },
    other: { ids: restChannels.length > 0 ? otherIds : [], channels: restChannels },
    textCount: smsIds.length,
    otherCount: otherIds.length,
    overLimitCount: Math.max(0, withPhone - smsIds.length),
    noPhoneCount: noPhone,
  };
}
