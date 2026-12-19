// #3682 wave 3 (#1779 / #1781) — how a received brand invite or campaign push
// reads in Explorer's notifications list. The server already wrote the true
// reason into the body ("…. You follow X."); here it is shown on its own line.
// The reason comes only from the server's reason code — never guessed — and
// never names a person (#876).

export const BRAND_REACH_TYPES = new Set([
  "brand_offering_invite",
  "brand_campaign_push",
]);

export type BrandReachReason = "follower" | "extended" | "book";

export function isBrandReachType(type: string): boolean {
  return BRAND_REACH_TYPES.has(type);
}

function plain(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * #4962 — why someone is in a brand's wider circle. Must match
 * circleReasonLine in supabase/functions/_shared/brandReachMessages.ts.
 */
export function circleReasonLine(
  circleReason: unknown,
  brand: string,
  eventTitle?: unknown,
): string {
  const title = plain(eventTitle, 90);
  if (circleReason === "attended_brand_event") {
    return title ? `You went to ${title} by ${brand}.` : `You went to an event by ${brand}.`;
  }
  if (circleReason === "friend_follows") return `A friend of yours follows ${brand}.`;
  if (circleReason === "friend_of_friend_follows") return `A friend of a friend follows ${brand}.`;
  if (circleReason === "went_with_follower") {
    return `You went to an event with someone who follows ${brand}.`;
  }
  return `A friend, or an event you went to, connects you to ${brand}.`;
}

/** Must match supabase/functions/_shared/brandReachMessages.ts exactly. */
export function brandReachReasonLine(
  reason: unknown,
  brand: string,
  circleReason?: unknown,
  eventTitle?: unknown,
): string {
  if (reason === "extended") return circleReasonLine(circleReason, brand, eventTitle);
  if (reason === "book") return `You're on ${brand}'s guest list.`;
  return `You follow ${brand}.`;
}

function reasonCode(value: unknown): BrandReachReason | null {
  return value === "follower" || value === "extended" || value === "book"
    ? value
    : null;
}

export interface BrandReachRowCopy {
  body: string;
  reason: string | null;
  reasonCode: BrandReachReason | null;
}

/**
 * Split the server body into the message and its reason line. A row without
 * a known reason code (older rows, malformed data) shows the body unchanged
 * and no reason line: missing is hidden, never invented.
 */
/**
 * #4962 — a wider-circle push ends with how to stop. Must match
 * CIRCLE_PUSH_STOP_LINE in supabase/functions/_shared/brandReachMessages.ts.
 */
export const CIRCLE_PUSH_STOP_LINE = "Turn these off in Settings, Privacy.";

export function brandReachRowCopy(
  body: string,
  data: Record<string, unknown>,
): BrandReachRowCopy {
  const code = reasonCode(data.reason);
  const brand = typeof data.brand_name === "string" ? data.brand_name.trim() : "";
  if (code === null || brand.length === 0) {
    return { body, reason: null, reasonCode: null };
  }
  const full = body.trim();
  // The stop line stays with the reason, under the message.
  const stop = code === "extended" && full.endsWith(` ${CIRCLE_PUSH_STOP_LINE}`)
    ? CIRCLE_PUSH_STOP_LINE
    : null;
  const trimmed = stop === null ? full : full.slice(0, full.length - stop.length).trim();
  // #4962: rows written before the wider-circle reasons end with the old line.
  const current = brandReachReasonLine(code, brand, data.circle_reason, data.circle_event_title);
  const legacy = code === "extended" ? `A friend of yours follows ${brand}.` : current;
  const reason = trimmed.endsWith(current) ? current : legacy;
  // The body already carries the reason the server rendered; if it does not
  // end with exactly this line (brand name was trimmed server side), keep the
  // body as written rather than show the reason twice.
  if (!trimmed.endsWith(reason)) {
    return { body, reason: null, reasonCode: null };
  }
  const message = trimmed.slice(0, trimmed.length - reason.length).trim();
  return { body: message, reason: stop === null ? reason : `${reason} ${stop}`, reasonCode: code };
}
