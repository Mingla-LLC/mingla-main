// #4931: one row per kind of notification. It decides where a tap lands, which picture shows,
// which Android category it sits in, what it stacks with and how loud it is.
//
// A sender names the kind and the item; it never writes its own link.

export type PushChannel = "chats" | "orders" | "tickets" | "money" | "updates" | "news";
/** now: rings at night too. silent: arrives at night without sound. wait: held until 8 AM. */
export type NightRule = "now" | "silent" | "wait";
export interface PushPicture {
  of: "event" | "person" | "brand";
  id: string;
}
type Data = Record<string, unknown>;

export interface PushKind {
  channel: PushChannel;
  purpose: "update" | "promo";
  /** "pop" sounds and pops up; "quiet" does not. */
  loud: "pop" | "quiet";
  night: NightRule;
  /** The in-app place a tap opens, in the form the installed apps already understand. Null keeps
   *  the app's own rule for this kind. */
  link?: (data: Data) => string | null;
  picture?: (data: Data) => PushPicture | null;
  /** Same group = stacked together. */
  group?: (data: Data) => string | null;
  /** Same key = the newer one replaces the older one. */
  collapse?: (data: Data) => string | null;
}

/** First non-empty string among these keys. */
export function str(data: Data, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

export const PUSH_KINDS: Record<string, PushKind> = {};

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
