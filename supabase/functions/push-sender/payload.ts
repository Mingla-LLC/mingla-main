// #4931: turns one queued push into the exact body Apple or Google expects.
//
// The apps already installed show and open a push only when it uses the field names their
// notification library reads (`custom.i`, `custom.a`, `chnl`, `bgac` ...), so both bodies keep
// that shape. Proven on a Samsung A72 and an iPhone on 23 December 2026.
// Pure: no network, no clock, no environment.

export interface PushContent {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** Named Android category. Unknown or missing = "updates". */
  channel?: string;
  /** Notifications with the same group stack together. */
  group?: string;
  /** A newer push with the same key replaces the older one on the phone. */
  collapse?: string;
  /** Arrives without sound or a pop-up. */
  silent?: boolean;
  buttons?: Array<{ id: string; text: string }>;
  url?: string;
  picture_url?: string | null;
  wide_picture?: boolean;
}

export interface OutgoingPush {
  messageId: string;
  apnsTopic: string;
  token: string;
  content: PushContent;
  /** Epoch milliseconds after which the push is stale. */
  expiresAt: number;
}

/** Apple and Google both refuse a body over 4096 bytes. */
export const MAX_BODY_BYTES = 4096;
const MINGLA_ORANGE = "FFEB7825";

interface Channel {
  id: string;
  name: string;
  about: string;
  /** Android importance as the installed library maps it: 8 pops up, 6 sounds, 4 is quiet. */
  level: 8 | 6 | 4;
}

const CHANNELS: Record<string, Channel> = {
  chats: { id: "mingla_chats", name: "Chats", about: "Messages from people, brands and Mingla", level: 8 },
  orders: { id: "mingla_orders", name: "Orders and guests", about: "Sales, RSVPs, bookings and guests", level: 8 },
  tickets: { id: "mingla_tickets", name: "Tickets and reminders", about: "Your tickets, plans and event changes", level: 8 },
  money: { id: "mingla_money", name: "Money", about: "Payments, refunds and payouts", level: 8 },
  updates: { id: "mingla_updates", name: "Updates", about: "Your account, friends and team", level: 6 },
  news: { id: "mingla_news", name: "News", about: "News and offers", level: 4 },
  quiet: { id: "mingla_quiet", name: "Quiet updates", about: "Good to know, without sound", level: 4 },
};
export type ChannelKey = keyof typeof CHANNELS;

export function channelFor(content: PushContent): Channel {
  if (content.channel === "news") return CHANNELS.news;
  // On Android the category decides the sound, so a silent push needs a silent category.
  if (content.silent) return CHANNELS.quiet;
  return CHANNELS[content.channel ?? "updates"] ?? CHANNELS.updates;
}

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** Text shorter than this says nothing, so a push that needs more cutting is refused instead. */
const MIN_BODY_CHARS = 60;

/**
 * Builds the body, dropping the picture first and then shortening the text to the longest that
 * fits, always on a whole character. Null when even that is too big, which means `data` itself is
 * oversized.
 */
function fit<T>(content: PushContent, build: (c: PushContent) => T): T | null {
  const whole = build(content);
  if (bytes(whole) <= MAX_BODY_BYTES) return whole;
  const plain = { ...content, picture_url: null };
  const withoutPicture = build(plain);
  if (bytes(withoutPicture) <= MAX_BODY_BYTES) return withoutPicture;
  const chars = Array.from(content.body);
  const cut = (n: number) => build({ ...plain, body: `${chars.slice(0, n).join("").trimEnd()}…` });
  let low = MIN_BODY_CHARS, high = chars.length - 1;
  if (high < low || bytes(cut(low)) > MAX_BODY_BYTES) return null;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(cut(middle)) <= MAX_BODY_BYTES) low = middle;
    else high = middle - 1;
  }
  return cut(low);
}

const custom = (p: OutgoingPush, c: PushContent) => ({
  i: p.messageId,
  a: c.data ?? {},
  ...(c.url ? { u: c.url } : {}),
});

export interface AppleRequest {
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export function appleRequest(p: OutgoingPush): AppleRequest | null {
  const body = fit(p.content, (c) => {
    const quiet = c.silent === true || c.channel === "news";
    return {
      aps: {
        alert: { title: c.title, body: c.body },
        "mutable-content": 1,
        ...(quiet ? { "interruption-level": "passive" } : { sound: "default" }),
        ...(c.group ? { "thread-id": c.group } : {}),
      },
      custom: { ...custom(p, c), badge_inc: 1 },
      ...(c.picture_url ? { att: { id: c.picture_url } } : {}),
      ...(c.buttons?.length ? { buttons: c.buttons.map((b) => ({ i: b.id, n: b.text })) } : {}),
    };
  });
  if (!body) return null;
  const quiet = p.content.silent === true || p.content.channel === "news";
  return {
    headers: {
      "apns-topic": p.apnsTopic,
      "apns-push-type": "alert",
      "apns-priority": quiet ? "5" : "10",
      "apns-expiration": String(Math.floor(p.expiresAt / 1000)),
      // A resend after a lost answer replaces the first copy instead of showing twice.
      "apns-collapse-id": collapseId(p),
    },
    body,
  };
}

/** Apple allows 64 bytes. */
function collapseId(p: OutgoingPush): string {
  const key = p.content.collapse;
  if (!key || new TextEncoder().encode(key).length > 64) return p.messageId;
  return key;
}

export function googleMessage(p: OutgoingPush, now: number): Record<string, unknown> | null {
  const data = fit(p.content, (c) => {
    const ch = channelFor(c);
    return {
      title: c.title,
      alert: c.body,
      bgac: MINGLA_ORANGE,
      sicon: "ic_stat_onesignal_default",
      pri: String(ch.level),
      chnl: JSON.stringify({ id: ch.id, nm: ch.name, dscr: ch.about, bdg: true }),
      // The phone drops a second copy with the same id.
      custom: JSON.stringify(custom(p, c)),
      ...(c.picture_url ? { licon: c.picture_url } : {}),
      ...(c.picture_url && c.wide_picture ? { bicon: c.picture_url } : {}),
      ...(c.group ? { grp: c.group, grp_msg: "$[notif_count] new notifications" } : {}),
      ...(c.buttons?.length ? { o: JSON.stringify(c.buttons.map((b) => ({ i: b.id, n: b.text }))) } : {}),
    };
  });
  if (!data) return null;
  return {
    message: {
      token: p.token,
      data,
      android: {
        priority: channelFor(p.content).level >= 6 ? "HIGH" : "NORMAL",
        ttl: `${Math.max(0, Math.floor((p.expiresAt - now) / 1000))}s`,
        ...(p.content.collapse ? { collapse_key: p.content.collapse } : {}),
      },
    },
  };
}
