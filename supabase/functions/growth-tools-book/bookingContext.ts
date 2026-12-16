// #4339 §6 — the booker's context: what they run (ICP), their main social as a
// working profile link, and their website.
//
// ZERO IMPORTS, BY CONTRACT (the same rule as bookingDetails.ts): the Deno suites
// run with `--allow-read` only, no network and no environment priming.
//
// The marketing page validates the same way in the browser
// (mingla-marketing/lib/booking-social.ts). The two are kept in step by one
// shared fixture table, asserted on both sides; the server is the authority.
//
// Rules (Seth, 8 Nov 2026, round 3 point 2):
//   - ICP and social are REQUIRED on every booking. The only caller of `book` is
//     the /schedule page, and every funnel (the four free tools, the landing
//     pages, Help, the nav) reaches it through that page.
//   - The handle: a leading @ is stripped, no spaces, only the characters that
//     platform allows. A pasted full profile URL is kept as typed, but only from
//     that platform's own domain.
//   - The profile URL is built from platform + handle:
//       instagram.com/<h>, tiktok.com/@<h>, facebook.com/<h>, x.com/<h>,
//       youtube.com/@<h>, linkedin.com/in/<h>.
//   - Website is optional; when given it must be a public http(s) address.
//
// #4339 Creators and Locals calls (Seth approved, 9 Nov): `audience` is host
// (absent, the default: everything above, unchanged), creator or local, and
// each audience has its own required fields:
//   - creator: city, main social, and what they make (video, photo or both);
//     a link to their best work is optional (a public http(s) address).
//   - local:   city and main social; a place they'd review first is optional.
// The city is a single line of 2 to 80 characters (the page offers every live
// Mingla city, or "Somewhere else" and what they typed). The marketing page
// checks the same (mingla-marketing/lib/booking-social.ts programBookingErrors),
// pinned by the fixture table's `audiences` rows. Recipients never depend on
// the audience; only the invite title and the facts listed do.

export const BOOKING_AUDIENCES = ["host", "creator", "local"] as const;
export type BookingAudience = (typeof BOOKING_AUDIENCES)[number];

/** How each audience's call is named (Inbound leads, the Calendar, the notification). */
export const AUDIENCE_CALL_LABELS: Readonly<Record<BookingAudience, string>> = {
  host: "Host call",
  creator: "Creator call",
  local: "Local call",
};

export const CREATOR_MAKES = ["video", "photo", "both"] as const;
export type CreatorMakes = (typeof CREATOR_MAKES)[number];

export const CREATOR_MAKES_LABELS: Readonly<Record<CreatorMakes, string>> = {
  video: "Video",
  photo: "Photos",
  both: "Video and photos",
};

export const MAX_CITY_INPUT = 80;
export const MAX_FIRST_PLACE_INPUT = 120;

// C0 and C1 controls and the two JavaScript line terminators (the same set as
// bookingDetails.ts sanitizeLine), so no value can forge an invite line.
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

export const ICP_VALUES = [
  "events",
  "trips",
  "experiences",
  "restaurants",
  "hotels",
  "art",
  "play",
  "other",
] as const;
export type BookingIcp = (typeof ICP_VALUES)[number];

/** How each ICP reads on the invite and in the notification (the page's labels). */
export const ICP_LABELS: Readonly<Record<BookingIcp, string>> = {
  events: "Events",
  trips: "Trips",
  experiences: "Experiences or classes",
  restaurants: "A restaurant, café or diner",
  hotels: "A hotel or resort",
  art: "A gallery, museum or art space",
  play: "A play space, bowling or arcade",
  other: "Something else",
};

export const SOCIAL_PLATFORMS = [
  "instagram",
  "tiktok",
  "facebook",
  "x",
  "youtube",
  "linkedin",
  "website",
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
type SocialProfilePlatform = Exclude<SocialPlatform, "website">;

export const SOCIAL_LABELS: Readonly<Record<SocialPlatform, string>> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  x: "X",
  youtube: "YouTube",
  linkedin: "LinkedIn",
  website: "Website",
};

interface PlatformRule {
  /** The whole handle, after the leading @ is stripped. */
  handle: RegExp;
  /** The domains a pasted profile URL may come from (lower case, no www.). */
  domains: readonly string[];
  /** The profile URL built from a handle. */
  profile: (handle: string) => string;
}

const RULES: Readonly<Record<SocialProfilePlatform, PlatformRule>> = {
  // Letters, numbers, periods and underscores, up to 30.
  instagram: {
    handle: /^[A-Za-z0-9._]{1,30}$/,
    domains: ["instagram.com"],
    profile: (h) => `https://instagram.com/${h}`,
  },
  // Letters, numbers, periods and underscores, 2 to 24.
  tiktok: {
    handle: /^[A-Za-z0-9._]{2,24}$/,
    domains: ["tiktok.com"],
    profile: (h) => `https://tiktok.com/@${h}`,
  },
  // Letters, numbers and periods, up to 50.
  facebook: {
    handle: /^[A-Za-z0-9.]{1,50}$/,
    domains: ["facebook.com", "fb.com"],
    profile: (h) => `https://facebook.com/${h}`,
  },
  // Letters, numbers and underscores, up to 15.
  x: {
    handle: /^[A-Za-z0-9_]{1,15}$/,
    domains: ["x.com", "twitter.com"],
    profile: (h) => `https://x.com/${h}`,
  },
  // Letters, numbers, periods, underscores and hyphens, 3 to 30.
  youtube: {
    handle: /^[A-Za-z0-9._-]{3,30}$/,
    domains: ["youtube.com"],
    profile: (h) => `https://youtube.com/@${h}`,
  },
  // Letters, numbers and hyphens, 3 to 100.
  linkedin: {
    handle: /^[A-Za-z0-9-]{3,100}$/,
    domains: ["linkedin.com"],
    profile: (h) => `https://linkedin.com/in/${h}`,
  },
};

export const MAX_SOCIAL_INPUT = 300;
export const MAX_WEBSITE_INPUT = 300;

export function parseIcp(raw: unknown): BookingIcp | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return (ICP_VALUES as readonly string[]).includes(value)
    ? value as BookingIcp
    : null;
}

export function parseSocialPlatform(raw: unknown): SocialPlatform | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return (SOCIAL_PLATFORMS as readonly string[]).includes(value)
    ? value as SocialPlatform
    : null;
}

export interface BookingSocial {
  platform: SocialPlatform;
  /** The handle as shown ("@name"), or the pasted URL when there was no handle to read. */
  display: string;
  /** A working https profile link (a search link when `lookup`). */
  url: string;
  /**
   * #4238: true when what was typed is not a link or handle we can read
   * ("Sirocco Lagos"). `display` is then exactly what was typed and `url` a
   * web search for it, so the team can look it up before the call.
   */
  lookup?: true;
}

/** A pasted profile URL on the platform's own domain, kept as typed (https added when there was no scheme). */
function pastedProfileUrl(
  platform: SocialProfilePlatform,
  value: string,
): string | null {
  const looksLikeUrl = /^https?:\/\//i.test(value) ||
    /^(?:www\.|m\.|mobile\.)?[a-z0-9-]+\.[a-z]{2,}\//i.test(value);
  if (!looksLikeUrl) return null;
  const typed = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
  if (!RULES[platform].domains.includes(host)) return null;
  // A profile, not the site's front page.
  if (url.pathname.replace(/\/+$/, "") === "") return null;
  return typed;
}

/**
 * The booker's social, or null when it is missing or not valid for the platform.
 * Never throws: it is fed straight from a public request body.
 */
export function parseSocial(
  platformRaw: unknown,
  handleRaw: unknown,
): BookingSocial | null {
  const platform = parseSocialPlatform(platformRaw);
  if (platform === null || typeof handleRaw !== "string") return null;
  const value = handleRaw.trim();
  if (value === "" || value.length > MAX_SOCIAL_INPUT || /\s/.test(value)) {
    return null;
  }
  if (platform === "website") {
    const website = parseWebsite(value);
    return website.ok && website.url
      ? { platform, display: website.url, url: website.url }
      : null;
  }
  const pasted = pastedProfileUrl(platform, value);
  if (pasted !== null) return { platform, display: pasted, url: pasted };
  if (/[/:]/.test(value)) return null; // a URL from another site, or a broken one
  const handle = value.replace(/^@/, "");
  if (!RULES[platform].handle.test(handle)) return null;
  return {
    platform,
    display: `@${handle}`,
    url: RULES[platform].profile(handle),
  };
}

/** Characters that never belong in a one-line answer (they could break the invite text). */

/** A web search for what was typed, kept within the 300-character link limit. */
export function socialLookupUrl(
  platform: SocialPlatform,
  value: string,
): string {
  let chars = [...value];
  for (;;) {
    const words = chars.join("");
    const q = platform === "website"
      ? words
      : `${words} ${SOCIAL_LABELS[platform]}`;
    const url = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
    if (url.length <= MAX_SOCIAL_INPUT || chars.length <= 1) {
      return url.slice(0, MAX_SOCIAL_INPUT);
    }
    chars = chars.slice(0, Math.max(1, chars.length - 10));
  }
}

/**
 * #4847 S2: the booker's main social as the booking accepts it: a handle (@name) or a profile/website URL only
 * (parseSocial). Free text is refused on the server (a host once typed a password here and it reached the
 * calendar invite through a search link). Null when it is not a handle or a URL.
 */
export function parseSocialAnswer(
  platformRaw: unknown,
  handleRaw: unknown,
): BookingSocial | null {
  return parseSocial(platformRaw, handleRaw);
}

/**
 * #4847 S2: the calendar invite carries only the person's name, their business, the call link (the Google Meet on the
 * invite) and the booking's place in Admin. No answer is ever copied into it as free text: names are single
 * sanitized lines (the caller passes sanitizeLine output), and every other answer stays on the booking row.
 */
export function buildInviteDescription(input: {
  name: string;
  venue: string;
  adminUrl: string;
}): string {
  return [
    "Mingla call",
    `Name: ${input.name}`,
    input.venue ? `Business: ${input.venue}` : "",
    "Join with the Google Meet link on this invite.",
    `In Mingla Admin: ${input.adminUrl}`,
  ].filter(Boolean).join("\n");
}

/** The booking's place in Admin: its flow or form response when it has one, else the pipeline's Demos. */
export function adminBookingUrl(
  audience: "host" | "creator" | "local",
  formSubmissionId: string | null,
): string {
  const tab = audience === "creator" ? "creators" : audience === "local" ? "locals" : "hosts";
  const base = `https://admin.usemingla.com/#/work-board?view=pipeline&tab=${tab}`;
  return formSubmissionId && /^[0-9a-f-]{36}$/.test(formSubmissionId)
    ? `${base}&response=${formSubmissionId}`
    : `${base}&demos=1`;
}

export type WebsiteResult = { ok: true; url: string | null } | { ok: false };

/**
 * The optional website. Empty is fine (null); anything else must be a public
 * http(s) address with a real host name ("yourplace.com" gains https://).
 */
export function parseWebsite(raw: unknown): WebsiteResult {
  if (raw === undefined || raw === null) return { ok: true, url: null };
  if (typeof raw !== "string") return { ok: false };
  const value = raw.trim();
  if (value === "") return { ok: true, url: null };
  if (value.length > MAX_WEBSITE_INPUT || /\s/.test(value)) {
    return { ok: false };
  }
  const typed = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false };
  }
  if (url.username !== "" || url.password !== "") return { ok: false };
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname)) return { ok: false };
  if (!/[a-z]/i.test(url.hostname.split(".").pop() ?? "")) return { ok: false }; // no bare IPs
  return { ok: true, url: typed };
}

/** host when absent or empty (every caller before #4339's call pages); null when unknown. */
export function parseAudience(raw: unknown): BookingAudience | null {
  if (raw === undefined || raw === null || raw === "") return "host";
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return (BOOKING_AUDIENCES as readonly string[]).includes(value)
    ? value as BookingAudience
    : null;
}

/** The booker's city: one line of 2 to 80 characters, or null. */
export function parseCity(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length < 2 || value.length > MAX_CITY_INPUT) return null;
  return CONTROL_CHARS.test(raw) ? null : value;
}

export function parseCreatorMakes(raw: unknown): CreatorMakes | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return (CREATOR_MAKES as readonly string[]).includes(value)
    ? value as CreatorMakes
    : null;
}

export type FirstPlaceResult = { ok: true; place: string | null } | {
  ok: false;
};

/** A Local's optional first place: empty is null; otherwise one line of up to 120 characters. */
export function parseFirstPlace(raw: unknown): FirstPlaceResult {
  if (raw === undefined || raw === null) return { ok: true, place: null };
  if (typeof raw !== "string") return { ok: false };
  const value = raw.trim().replace(/\s+/g, " ");
  if (value === "") return { ok: true, place: null };
  if (value.length > MAX_FIRST_PLACE_INPUT || CONTROL_CHARS.test(raw)) {
    return { ok: false };
  }
  return { ok: true, place: value };
}

/**
 * The booker's IANA time zone, so the team sees their local time. Optional
 * and never refused: anything Intl does not know is dropped (null).
 */
export function parseTimeZone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "" || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value)) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value })
      .resolvedOptions()
      .timeZone;
  } catch {
    return null;
  }
}

export interface HostBookingContext {
  audience: "host";
  icp: BookingIcp;
  /** #4847 S4b: null only for a flow booking or a staff booking (the social is optional there). */
  social: BookingSocial | null;
  website: string | null;
}

export interface CreatorBookingContext {
  audience: "creator";
  city: string;
  social: BookingSocial;
  makes: CreatorMakes;
  workUrl: string | null;
}

export interface LocalBookingContext {
  audience: "local";
  city: string;
  social: BookingSocial;
  firstPlace: string | null;
}

export type BookingContext =
  | HostBookingContext
  | CreatorBookingContext
  | LocalBookingContext;

export type BookingContextField =
  | "audience"
  | "icp"
  | "social"
  | "website"
  | "city"
  | "makes"
  | "work_url"
  | "first_place";

export type BookingContextResult =
  | { ok: true; context: BookingContext }
  | { ok: false; field: BookingContextField };

/** Validates the booking's audience and that audience's own fields from a request body. */
export function parseBookingContext(
  body: Record<string, unknown>,
  opts: { socialOptional?: boolean } = {},
): BookingContextResult {
  const audience = parseAudience(body.audience);
  if (audience === null) return { ok: false, field: "audience" };
  if (audience === "host") {
    const icp = parseIcp(body.icp);
    if (icp === null) return { ok: false, field: "icp" };
    // #4847 S4b: a flow booking or a staff booking may come with no social at all (an
    // empty handle); a social that IS given must still be a handle or a link.
    const socialGiven = !(opts.socialOptional === true &&
      (body.social_handle === undefined || body.social_handle === null ||
        (typeof body.social_handle === "string" && body.social_handle.trim() === "")));
    const social = socialGiven
      ? parseSocialAnswer(body.social_platform, body.social_handle)
      : null;
    if (socialGiven && social === null) return { ok: false, field: "social" };
    const website = parseWebsite(
      body.website ??
        (social?.platform === "website" && !social.lookup
          ? social.url
          : undefined),
    );
    if (!website.ok) return { ok: false, field: "website" };
    return {
      ok: true,
      context: { audience, icp, social, website: website.url },
    };
  }
  const city = parseCity(body.city);
  if (city === null) return { ok: false, field: "city" };
  const social = parseSocialAnswer(body.social_platform, body.social_handle);
  if (social === null || social.platform === "website") {
    return { ok: false, field: "social" };
  }
  if (audience === "creator") {
    const makes = parseCreatorMakes(body.makes);
    if (makes === null) return { ok: false, field: "makes" };
    const work = parseWebsite(body.work_url);
    if (!work.ok) return { ok: false, field: "work_url" };
    return {
      ok: true,
      context: { audience, city, social, makes, workUrl: work.url },
    };
  }
  const firstPlace = parseFirstPlace(body.first_place);
  if (!firstPlace.ok) return { ok: false, field: "first_place" };
  return {
    ok: true,
    context: { audience, city, social, firstPlace: firstPlace.place },
  };
}

/**
 * The calendar event title. Host calls keep their title ("Mingla call", with
 * the venue when given); a program call names its audience and the booker.
 */
export function buildEventSummary(
  context: BookingContext,
  name: string,
  venue: string,
): string {
  if (context.audience === "creator") return `Mingla Creators call: ${name}`;
  if (context.audience === "local") return `Mingla Locals call: ${name}`;
  return `Mingla call${venue ? ` — ${venue}` : ""}`;
}

/**
 * The lines at the TOP of the calendar invite description: the social link
 * first (so the team can open it before the call), then the audience's facts.
 * Host: the website, then what they run. Creator: the city, what they make and
 * their best work. Local: the city and the first place. Every value here was
 * validated above, so none can carry a line break.
 */
export function buildContextLines(context: BookingContext): string[] {
  const sc = context.social;
  const social = sc === null
    ? "Social: none given"
    : sc.platform === "website"
    ? `Website: ${sc.url}`
    : `Social: ${sc.url} (${SOCIAL_LABELS[sc.platform]})`;
  if (context.audience === "creator") {
    return [
      social,
      `City: ${context.city}`,
      `Makes: ${CREATOR_MAKES_LABELS[context.makes]}`,
      `Best work: ${context.workUrl ?? "none given"}`,
    ];
  }
  if (context.audience === "local") {
    return [
      social,
      `City: ${context.city}`,
      `First place: ${context.firstPlace ?? "none given"}`,
    ];
  }
  if (sc?.platform === "website") {
    return [social, `Runs: ${ICP_LABELS[context.icp]}`];
  }
  return [
    social,
    `Website: ${context.website ?? "none given"}`,
    `Runs: ${ICP_LABELS[context.icp]}`,
  ];
}

/** The calendar description: the context lines, then the #3601 description unchanged. */
export function buildBookingDescription(
  context: BookingContext,
  base: string,
): string {
  return [...buildContextLines(context), base].join("\n");
}

/**
 * The same facts as machine-readable private properties on the calendar event,
 * so the booking itself carries them (Google Calendar `extendedProperties`).
 */
export function buildPrivateProperties(
  context: BookingContext,
  source: string,
): Record<string, string> {
  if (context.audience === "creator") {
    return {
      mingla_audience: "creator",
      mingla_city: context.city,
      mingla_creator_makes: context.makes,
      mingla_work_url: context.workUrl ?? "",
      mingla_social_platform: context.social?.platform ?? "",
      mingla_social_url: context.social?.url ?? "",
      mingla_source: source,
    };
  }
  if (context.audience === "local") {
    return {
      mingla_audience: "local",
      mingla_city: context.city,
      mingla_first_place: context.firstPlace ?? "",
      mingla_social_platform: context.social?.platform ?? "",
      mingla_social_url: context.social?.url ?? "",
      mingla_source: source,
    };
  }
  // Host: exactly the #4339 §6 properties (unchanged).
  return {
    mingla_icp: context.icp,
    mingla_social_platform: context.social?.platform ?? "",
    mingla_social_url: context.social?.url ?? "",
    mingla_website: context.website ?? "",
    mingla_source: source,
  };
}

// ---------------------------------------------------------------------------
// #4452 §4.6 / A1.3: phone, UTM, click source, the form link and the optional
// consent box. Phone is required for every call (R-11, normalised to E.164).
// Consent is true only for a JSON
// boolean `true` (Q-A1-2: an unticked, optional box).
// ---------------------------------------------------------------------------
export interface BookingExtras {
  phoneE164: string | null;
  utm: Record<
    "source" | "medium" | "campaign" | "content" | "term" | "id",
    string | null
  >;
  clickSource: "meta" | "google" | "tiktok" | "snap" | "reddit" | null;
  formSubmissionId: string | null;
  marketingConsent: boolean;
  consentText: string | null;
}

export type BookingExtrasResult = { ok: true; extras: BookingExtras } | {
  ok: false;
  field: "phone";
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLICK_SOURCES = ["meta", "google", "tiktok", "snap", "reddit"] as const;

/** {country, dial, number} or "+<digits>" → E.164, else null (R-11). */
export function parseBookingPhone(raw: unknown): string | null {
  let digits: string | null = null;
  if (typeof raw === "string") {
    const s = raw.replace(/\(0\)/g, "");
    if (/^\s*\+/.test(s)) digits = s.replace(/[^0-9]/g, "");
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    if (
      typeof r.dial === "string" && /^\+[1-9][0-9]{0,3}$/.test(r.dial) &&
      typeof r.number === "string"
    ) {
      const n = r.number.replace(/\(0\)/g, "");
      digits = /^\s*\+/.test(n)
        ? n.replace(/[^0-9]/g, "")
        : r.dial.slice(1) + n.replace(/[^0-9]/g, "").replace(/^0+/, "");
    }
  }
  return digits && /^[1-9][0-9]{6,14}$/.test(digits) ? `+${digits}` : null;
}

function boundedText(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

export function parseBookingExtras(
  body: Record<string, unknown>,
  audience: BookingAudience,
  opts: { phoneOptional?: boolean } = {},
): BookingExtrasResult {
  const hasPhone = body.phone !== undefined && body.phone !== null &&
    body.phone !== "";
  const phone = hasPhone ? parseBookingPhone(body.phone) : null;
  // #4847 S4b: a staff booking carries the card's phone when it has one; a phone that is given must be real.
  if (!phone && !(opts.phoneOptional === true && !hasPhone)) {
    return { ok: false, field: "phone" };
  }
  const u = body.utm && typeof body.utm === "object" && !Array.isArray(body.utm)
    ? body.utm as Record<string, unknown>
    : {};
  const click = body.click_source;
  const consent = body.marketing_consent === true;
  return {
    ok: true,
    extras: {
      phoneE164: phone,
      utm: {
        source: boundedText(u.source, 100),
        medium: boundedText(u.medium, 100),
        campaign: boundedText(u.campaign, 150),
        content: boundedText(u.content, 150),
        term: boundedText(u.term, 150),
        id: boundedText(u.id, 100),
      },
      clickSource: typeof click === "string" &&
          (CLICK_SOURCES as readonly string[]).includes(click)
        ? click as BookingExtras["clickSource"]
        : null,
      formSubmissionId: typeof body.form_submission_id === "string" &&
          UUID_RE.test(body.form_submission_id)
        ? body.form_submission_id
        : null,
      marketingConsent: consent,
      consentText: consent
        ? boundedText(body.consent_text, 300) ??
          "Send me occasional emails from Mingla. Unsubscribe anytime."
        : null,
    },
  };
}
