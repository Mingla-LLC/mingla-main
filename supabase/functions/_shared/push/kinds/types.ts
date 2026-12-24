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
