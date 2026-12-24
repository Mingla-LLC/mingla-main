// #4931: the shape of one row in the notification table (see ../pushKinds.ts).
export type PushChannel = "chats" | "orders" | "tickets" | "money" | "updates" | "news";
/** now: rings at night too. silent: arrives at night without sound. wait: held until 8 AM. */
export type NightRule = "now" | "silent" | "wait";
export interface PushPicture {
  of: "event" | "person" | "brand";
  id: string;
}
export type Data = Record<string, unknown>;

export interface PushKind {
  channel: PushChannel;
  purpose: "update" | "promo";
  /** "pop" sounds and pops up; "quiet" does not. */
  loud: "pop" | "quiet";
  night: NightRule;
  /** The in-app place a tap opens, in the form the installed apps already understand. Leave it out
   *  when the sender's own link is right. Null sends no link: the app's own rule for the kind opens. */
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

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An id that can go in a link: the first of these keys holding one. */
export function idIn(data: Data, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === "string" && SAFE_ID.test(v)) return v;
  }
  return null;
}

/** A link that needs one id. Without it, the sender's own link stays. */
export function linkTo(key: string, make: (id: string, data: Data) => string): (data: Data) => string | null {
  return (data) => {
    const id = idIn(data, key);
    return id ? make(id, data) : str(data, "deepLink");
  };
}

/** A picture of one thing, when its id is there. */
export function pictureOf(of: PushPicture["of"], ...keys: string[]): (data: Data) => PushPicture | null {
  return (data) => {
    const id = idIn(data, ...keys);
    return id ? { of, id } : null;
  };
}

/** A stacking key for one item, when its id is there. */
export function keyFor(prefix: string, ...keys: string[]): (data: Data) => string | null {
  return (data) => {
    const id = idIn(data, ...keys);
    return id ? `${prefix}:${id}` : null;
  };
}

/** One row, short: where it sits, how loud it is and what happens to it at night. */
export function row(
  channel: PushChannel,
  loud: PushKind["loud"],
  night: NightRule,
  more: Partial<PushKind> = {},
): PushKind {
  return { channel, purpose: "update", loud, night, ...more };
}

/** The same row for several kinds. */
export function each(kinds: readonly string[], value: PushKind): Record<string, PushKind> {
  return Object.fromEntries(kinds.map((kind) => [kind, value]));
}
