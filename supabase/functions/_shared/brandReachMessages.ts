// #3682 wave 2 — copy for the two brand-reach notifications that go to a
// Mingla ACCOUNT rather than a Book contact:
//   brand_offering_invite  a host invited a follower (or friend of a follower)
//                          while creating an offering
//   brand_campaign_push    a Blast campaign sent by push
// Every message names the brand and says truthfully why it arrived.

export const BRAND_OFFERING_INVITE_CATEGORY = "brand_offering_invite";
export const BRAND_CAMPAIGN_PUSH_CATEGORY = "brand_campaign_push";

export type BrandReachReason = "follower" | "extended" | "book";

interface Rendered {
  push: { title: string; body: string };
  email: { subject: string; body: string };
  sms: string;
}

function plain(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * #4962 — why someone is in a brand's wider circle, from the server's
 * per-person link (public.issue_4962_circle_reasons). Never names a person.
 */
export type CircleReason =
  | "attended_brand_event"
  | "friend_follows"
  | "friend_of_friend_follows"
  | "went_with_follower";

export function isCircleReason(value: unknown): value is CircleReason {
  return value === "attended_brand_event" || value === "friend_follows" ||
    value === "friend_of_friend_follows" || value === "went_with_follower";
}

/**
 * The wider-circle reason in plain words. Without a specific link the line
 * stays true for every kind of link (friends and events alike).
 */
export function circleReasonLine(
  circleReason: unknown,
  brand: string,
  eventTitle?: unknown,
): string {
  const title = plain(eventTitle, 90);
  switch (isCircleReason(circleReason) ? circleReason : null) {
    case "attended_brand_event":
      return title
        ? `You went to ${title} by ${brand}.`
        : `You went to an event by ${brand}.`;
    case "friend_follows":
      return `A friend of yours follows ${brand}.`;
    case "friend_of_friend_follows":
      return `A friend of a friend follows ${brand}.`;
    case "went_with_follower":
      return `You went to an event with someone who follows ${brand}.`;
    default:
      return `A friend, or an event you went to, connects you to ${brand}.`;
  }
}

/** The receive reason, in the guest's words. */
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

export function isBrandReachCategory(category: string): boolean {
  return category === BRAND_OFFERING_INVITE_CATEGORY ||
    category === BRAND_CAMPAIGN_PUSH_CATEGORY;
}

function inviteLink(payload: Record<string, unknown>): string | null {
  const link = typeof payload.event_url === "string" ? payload.event_url : "";
  return /^https:\/\/[^\s<>"]+$/.test(link) ? link : null;
}

/** How the guest can stop this kind of message, true for the reason it came. */
export function brandReachManageLine(reason: unknown, brand: string): string {
  return reason === "extended"
    ? CIRCLE_REACH_STOP_LINE
    : `You can mute ${brand} or switch off its emails from its page in Mingla.`;
}

/**
 * #4962 — how to stop wider-circle messages. Worded to be true on every
 * Explorer version: each one has this switch under Settings, Privacy, but its
 * label changed with #4962, so the line never quotes the label.
 */
export const CIRCLE_REACH_STOP_LINE =
  "To stop brands reaching you this way, use the switch in Mingla under Settings, Privacy.";

/** #4962 — the short stop line at the end of a wider-circle push. */
export const CIRCLE_PUSH_STOP_LINE = "Turn these off in Settings, Privacy.";

/**
 * #3682 wave 3 (#1781) — the invite email's button. The reason line sits
 * right under the invite (see renderBrandReachMessage); the button opens the
 * offering, and the note under it says how to stop these.
 */
export function brandReachEmailCta(
  category: string,
  payload: Record<string, unknown>,
): { label: string; url: string; note: string } | undefined {
  if (category !== BRAND_OFFERING_INVITE_CATEGORY) return undefined;
  const url = inviteLink(payload);
  if (url === null) return undefined;
  const brand = plain(payload.brand_name, 80) || "A Mingla brand";
  return {
    label: "See the invite",
    url,
    note: brandReachManageLine(payload.reason, brand),
  };
}

/** A wider-circle push also says how to stop; other pushes are unchanged. */
function withPushStop(text: string, reason: unknown): string {
  return reason === "extended" ? `${text} ${CIRCLE_PUSH_STOP_LINE}` : text;
}

export function renderBrandReachMessage(
  category: string,
  payload: Record<string, unknown>,
): Rendered {
  const brand = plain(payload.brand_name, 80) || "A Mingla brand";
  const why = brandReachReasonLine(
    payload.reason,
    brand,
    payload.circle_reason,
    payload.circle_event_title,
  );
  if (category === BRAND_OFFERING_INVITE_CATEGORY) {
    const title = plain(payload.event_title, 90);
    const invite = title ? `You're invited to ${title}.` : "You're invited.";
    // The reason sits directly under the invite. With a link, the button and
    // the manage note come from brandReachEmailCta; without one the manage
    // note closes the body so the guest always learns how to stop these.
    const link = inviteLink(payload);
    return {
      push: { title: brand, body: withPushStop(`${invite} ${why}`, payload.reason) },
      email: {
        subject: title
          ? `${brand} invited you to ${title}`
          : `${brand} invited you`,
        body: [
          invite,
          why,
          link ? "" : brandReachManageLine(payload.reason, brand),
        ].filter(Boolean).join("\n\n"),
      },
      sms: "",
    };
  }
  const body = plain(payload.body, 120) || `New from ${brand}.`;
  // #4273 — the email subject feeds the push title when the host wrote one.
  const pushTitle = plain(payload.title, 80) || brand;
  return {
    push: { title: pushTitle, body: withPushStop(`${body} ${why}`, payload.reason) },
    email: { subject: brand, body: `${body}\n\n${why}` },
    sms: "",
  };
}

/**
 * #4962 — the why/stop lines under a Blast email sent to someone in the
 * brand's wider circle. The renderer turns `unsubscribe` into a one-click link
 * on the email's own signed unsubscribe URL (no app needed); the setting stops
 * every brand reaching them this way.
 */
export interface CircleEmailReason {
  why: string;
  stop: string;
  /** Link text for the email's signed one-click unsubscribe URL. */
  unsubscribe: string;
}

export function circleEmailReason(
  brandName: unknown,
  circleReason?: unknown,
  eventTitle?: unknown,
): CircleEmailReason {
  const brand = plain(brandName, 80) || "this brand";
  return {
    why: `Why you got this: ${circleReasonLine(circleReason, brand, eventTitle)}`,
    stop: CIRCLE_REACH_STOP_LINE,
    unsubscribe: `Unsubscribe from ${brand} in one click`,
  };
}

/**
 * #4962 — the line a Blast text to someone in the brand's wider circle
 * carries before the STOP footer (or opt-out link, which is the one-reply
 * stop). One fixed line per brand, so the quote measures exactly what is sent.
 */
export function circleSmsWhyLine(brandName: unknown): string {
  const brand = plain(brandName, 80) || "this brand";
  return `\nWhy: a friend or an event you went to connects you to ${brand}.`;
}

/** #4962 — receive reasons that mean "reached through the wider circle". */
export function isCircleReceiveReason(value: unknown): boolean {
  return value === "friend_of_follower";
}
