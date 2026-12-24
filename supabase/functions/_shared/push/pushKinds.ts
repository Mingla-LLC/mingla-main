// #4931: one row per kind of notification. It decides where a tap lands, which picture shows,
// which Android category it sits in, what it stacks with and how loud it is.
//
// A sender names the kind and the item; it never writes its own link.

export * from "./kinds/types.ts";
import type { Data, PushKind } from "./kinds/types.ts";
import { chatMomentsKinds } from "./kinds/chatMoments.ts";
import { explorerKinds } from "./kinds/explorer.ts";
import { guestMomentsKinds } from "./kinds/guestMoments.ts";
import { hostKinds } from "./kinds/host.ts";
import { hostMomentsKinds } from "./kinds/hostMoments.ts";
import { staffKinds } from "./kinds/staff.ts";
import { staffMomentsKinds } from "./kinds/staffMoments.ts";

export const PUSH_KINDS: Record<string, PushKind> = {
  ...explorerKinds,
  ...hostKinds,
  ...staffKinds,
  ...guestMomentsKinds,
  ...chatMomentsKinds,
  ...hostMomentsKinds,
  ...staffMomentsKinds,
};


/** A kind with no row still arrives, as a plain update. The coverage test keeps this unreachable. */
const FALLBACK: PushKind = { channel: "updates", purpose: "update", loud: "pop", night: "wait" };

export function pushKind(kind: string): PushKind {
  return Object.hasOwn(PUSH_KINDS, kind) ? PUSH_KINDS[kind] : FALLBACK;
}

/** Adds this kind's link to the data the phone receives. */
export function withPushLink(kind: string, data: Data): Data {
  const link = pushKind(kind).link?.(data) ?? null;
  return link ? { ...data, type: kind, deepLink: link } : data;
}
