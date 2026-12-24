// #4931 — the moments Mingla staff did not hear about: words, links, ids and the night rule.
//
// The queue row is written in SQL (staff_moment_tell_v1, 20290317144931) with the title and body
// already in it, so nothing is looked up here. The row in staff's Mentions tab is the item's in-app
// home, so none of these adds a row to the Host app bell. How loud each kind is, and what happens
// at night, is its row in push/kinds/staffMoments.ts.
import { staffMomentsKinds } from "./push/kinds/staffMoments.ts";
import { teamQuietUntil } from "./teamNotifications.ts";

export const STAFF_MOMENT_CATEGORIES: readonly string[] = Object.keys(staffMomentsKinds);

export function isStaffMomentCategory(category: string): boolean {
  return Object.hasOwn(staffMomentsKinds, category);
}

/** Night for staff ends at 8 AM on their own clock. */
export const STAFF_NIGHT_END_HOUR = 8;

/** At night: a chat goes now without sound; anything else waits for the morning. */
export function staffMomentNight(
  category: string,
  timezone: string | null,
  now: Date = new Date(),
): { holdUntil: string | null; silent: boolean } {
  const until = teamQuietUntil(timezone, now, STAFF_NIGHT_END_HOUR);
  const rule = staffMomentsKinds[category]?.night;
  if (!until || !rule || rule === "now") return { holdUntil: null, silent: false };
  return rule === "silent" ? { holdUntil: null, silent: true } : { holdUntil: until, silent: false };
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const MENTION_LINK = new RegExp(`^mingla-business://team/mention/(${UUID})$`);

/** Only the person's own notice opens, and it must be the one this push is about. */
export function staffMomentDeepLinkValid(
  deepLink: string | null | undefined,
  payload: Record<string, unknown> = {},
): boolean {
  const id = typeof deepLink === "string" ? MENTION_LINK.exec(deepLink)?.[1] : undefined;
  return id !== undefined && id === payload.mention_id;
}

/** Ids only. Titles, names and message words are never in the data a phone company sees. */
export function staffMomentProviderSafeKeys(): string[] {
  return [
    "mention_id", "cardId", "conversationId", "creatorId", "disputeId",
    "messageId", "payoutId", "ticketId", "venueId",
  ];
}

const words = (value: unknown, max: number): string => {
  const text = (typeof value === "string" ? value : "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
};

export function renderStaffMoment(payload: Record<string, unknown>): {
  push: { title: string; body: string };
  email: { subject: string; body: string };
  sms: string;
} {
  return {
    push: {
      title: words(payload.title, 65) || "Mingla team",
      body: words(payload.body, 160) || "Open Mingla Host to see it.",
    },
    email: { subject: "", body: "" },
    sms: "",
  };
}
