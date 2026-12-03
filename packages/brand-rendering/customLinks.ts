// #4737 — the ONE rules module for a brand's own links ("Your links").
//
// Pure TypeScript: no React, no react-native; its one import is the limits
// module. Keep it free of
// array destructuring and spreads that Babel turns into @babel/runtime helper
// requires: Explorer's jest run resolves modules from app-mobile only, and a
// helper require from packages/ cannot be found there. The Host editor
// (mingla-business BrandCustomLinksSection / BrandCustomLinkSheet), the shared
// renderer (CustomLinksBlock) and Explorer's brand mapping all read these
// rules, so a link the editor accepts is a link the page shows.
//
// The server (brands_custom_links_valid, migration 20290101054737) is the
// final guard: at most 10 links, labels 1-80, https only. The editor's product
// caps (8 links, 40-character labels) are tighter; Ari still writes up to
// 10 / 80, and the renderer shows whatever the server accepted.

export interface CustomLink {
  label: string;
  url: string;
}

import { CUSTOM_LINK_LABEL_MAX } from "./customLinkLimits";

export { CUSTOM_LINK_LABEL_MAX, CUSTOM_LINK_MAX } from "./customLinkLimits";

/** Hard cap on a url's length (matches the server check). */
export const CUSTOM_LINK_URL_MAX = 1000;
/** Server bounds the renderer honours on read. */
export const CUSTOM_LINK_SERVER_MAX = 10;
export const CUSTOM_LINK_SERVER_LABEL_MAX = 80;

export type CustomLinkUrlError =
  | "empty"
  | "insecure"
  | "unsupported"
  | "invalid"
  | "too_long";

export type CustomLinkUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: CustomLinkUrlError };

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const WHITESPACE = /\s/;
// #4737 rework (P3-4) — invisible bidi controls and zero-width characters,
// refused the same way by brands_custom_links_valid. A label may keep U+200D
// (zero-width joiner) because emoji sequences need it; a url may not.
const LABEL_INVISIBLE = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const URL_INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export const normalizeCustomLinkUrl = (input: string): CustomLinkUrlResult => {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  if (/^http:\/\//i.test(trimmed)) return { ok: false, reason: "insecure" };
  let candidate = trimmed;
  if (SCHEME.test(trimmed)) {
    if (!/^https:/i.test(trimmed)) return { ok: false, reason: "unsupported" };
  } else {
    candidate = `https://${trimmed}`;
  }
  if (
    CONTROL_CHARS.test(candidate) ||
    WHITESPACE.test(candidate) ||
    URL_INVISIBLE.test(candidate)
  ) {
    return { ok: false, reason: "invalid" };
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname.includes(".") ||
    parsed.hostname.startsWith(".") ||
    parsed.hostname.endsWith(".") ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    return { ok: false, reason: "invalid" };
  }
  // The WHATWG parser (browsers, Node, Expo's winter URL) already lowercases
  // the hostname, so `href` is the normalised form.
  const href = parsed.href;
  if (href.length > CUSTOM_LINK_URL_MAX) return { ok: false, reason: "too_long" };
  return { ok: true, url: href };
};

const labelWithin = (label: string, max: number): boolean => {
  if (CONTROL_CHARS.test(label) || LABEL_INVISIBLE.test(label)) return false;
  // Code points, like the server's length(): an emoji counts once.
  const length = Array.from(label.trim()).length;
  return length >= 1 && length <= max;
};

/** Editor rule: trimmed 1-40, no control, newline, bidi or zero-width characters. */
export const validateCustomLinkLabel = (label: string): boolean =>
  labelWithin(label, CUSTOM_LINK_LABEL_MAX);

const comparableUrl = (url: string): string => {
  const normalized = normalizeCustomLinkUrl(url);
  const href = normalized.ok ? normalized.url : url.trim();
  return href.endsWith("/") ? href.slice(0, -1) : href;
};

/** True when `url` matches one of `others` (host case and one trailing `/` ignored). */
export const isDuplicateCustomLink = (
  url: string,
  others: ReadonlyArray<string>,
): boolean => {
  const target = comparableUrl(url);
  return others.some((other) => comparableUrl(other) === target);
};

const hostnameOf = (url: string): string | null => {
  const normalized = normalizeCustomLinkUrl(url);
  if (!normalized.ok) return null;
  try {
    return new URL(normalized.url).hostname;
  } catch {
    return null;
  }
};

/** The url's hostname only (no path or query), for analytics; null when invalid. */
export const customLinkHost = (url: string): string | null => hostnameOf(url);

const hostIs = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

export type CustomLinkSocialPlatform =
  | "instagram"
  | "tiktok"
  | "x"
  | "facebook"
  | "youtube"
  | "linkedin"
  | "threads";

const SOCIAL_DOMAINS: ReadonlyArray<{
  platform: CustomLinkSocialPlatform;
  domains: string[];
}> = [
  { platform: "instagram", domains: ["instagram.com"] },
  { platform: "tiktok", domains: ["tiktok.com"] },
  { platform: "x", domains: ["x.com", "twitter.com"] },
  { platform: "facebook", domains: ["facebook.com", "fb.com"] },
  { platform: "youtube", domains: ["youtube.com", "youtu.be"] },
  { platform: "linkedin", domains: ["linkedin.com"] },
  { platform: "threads", domains: ["threads.net"] },
];

/** The social platform a url belongs to, or null. Editor advice only. */
export const socialPlatformForUrl = (
  url: string,
): CustomLinkSocialPlatform | null => {
  const host = hostnameOf(url);
  if (host === null) return null;
  for (const entry of SOCIAL_DOMAINS) {
    if (entry.domains.some((domain) => hostIs(host, domain))) return entry.platform;
  }
  return null;
};

export type CustomLinkIconKind =
  | "music"
  | "ticket"
  | "booking"
  | "video"
  | "shop"
  | "newsletter"
  | "map"
  | "link";

const ICON_DOMAINS: ReadonlyArray<{ kind: CustomLinkIconKind; domains: string[] }> = [
  { kind: "music", domains: ["spotify.com", "music.apple.com", "soundcloud.com", "mixcloud.com"] },
  {
    kind: "ticket",
    domains: ["eventbrite.com", "eventbrite.co.uk", "dice.fm", "ra.co", "ticketmaster.com", "ticketmaster.co.uk", "tix.com", "fixr.co"],
  },
  { kind: "booking", domains: ["opentable.com", "opentable.co.uk", "resy.com", "sevenrooms.com"] },
  { kind: "video", domains: ["youtube.com", "youtu.be", "vimeo.com"] },
  { kind: "shop", domains: ["shopify.com", "myshopify.com", "etsy.com", "bigcartel.com"] },
  { kind: "newsletter", domains: ["substack.com", "mailchimp.com", "eepurl.com", "beehiiv.com"] },
  { kind: "map", domains: ["maps.google.com", "maps.app.goo.gl", "maps.apple.com"] },
];

/** The auto icon for a link (D6): picked from the hostname, else "link". */
export const customLinkIconKind = (url: string): CustomLinkIconKind => {
  const normalized = normalizeCustomLinkUrl(url);
  if (!normalized.ok) return "link";
  let host: string;
  let path: string;
  try {
    const parsed = new URL(normalized.url);
    host = parsed.hostname;
    path = parsed.pathname;
  } catch {
    return "link";
  }
  if (hostIs(host, "goo.gl") && path.startsWith("/maps")) return "map";
  if ((hostIs(host, "google.com") || /^google\.[a-z.]+$/.test(host)) && path.startsWith("/maps")) {
    return "map";
  }
  for (const entry of ICON_DOMAINS) {
    if (entry.domains.some((domain) => hostIs(host, domain))) return entry.kind;
  }
  return "link";
};

/**
 * The renderer's defensive read of `brands.custom_links`. Keeps entries whose
 * label is 1-80 trimmed characters (the server bound) and whose url passes
 * normalizeCustomLinkUrl; drops everything else (display filtering, never a
 * write); at most 10; order preserved.
 */
export const readCustomLinks = (raw: unknown): CustomLink[] => {
  if (!Array.isArray(raw)) return [];
  const out: CustomLink[] = [];
  for (const entry of raw) {
    if (out.length >= CUSTOM_LINK_SERVER_MAX) break;
    if (entry === null || typeof entry !== "object") continue;
    const { label, url } = entry as { label?: unknown; url?: unknown };
    if (typeof label !== "string" || typeof url !== "string") continue;
    if (!labelWithin(label, CUSTOM_LINK_SERVER_LABEL_MAX)) continue;
    const normalized = normalizeCustomLinkUrl(url);
    if (!normalized.ok) continue;
    out.push({ label: label.trim(), url: normalized.url });
  }
  return out;
};

/** The social keys a brand page reads from `brands.social_links`. */
export const PUBLIC_BRAND_SOCIAL_KEYS = [
  "website",
  "instagram",
  "tiktok",
  "x",
  "facebook",
  "youtube",
  "linkedin",
  "threads",
] as const;

export type PublicBrandSocialKey = (typeof PUBLIC_BRAND_SOCIAL_KEYS)[number];

export type PublicBrandLinksRead = Partial<Record<PublicBrandSocialKey, string>> & {
  custom?: CustomLink[];
};

/**
 * #4737 — `brands.social_links` + `brands.custom_links` → the page's links, for
 * a surface that reads the public view directly (Explorer). Same key list and
 * trimming as the Host mapping (mingla-business brandMapping SOCIAL_KEYS);
 * custom links go through readCustomLinks. Nothing to show ⇒ undefined.
 */
export const readPublicBrandLinks = (
  socialRaw: unknown,
  customRaw: unknown,
): PublicBrandLinksRead | undefined => {
  const social =
    socialRaw !== null && typeof socialRaw === "object" && !Array.isArray(socialRaw)
      ? (socialRaw as Record<string, unknown>)
      : {};
  const links: PublicBrandLinksRead = {};
  for (const key of PUBLIC_BRAND_SOCIAL_KEYS) {
    const value = social[key];
    if (typeof value === "string" && value.trim().length > 0) {
      links[key] = value.trim();
    }
  }
  const custom = readCustomLinks(customRaw);
  if (custom.length > 0) links.custom = custom;
  return Object.keys(links).length > 0 ? links : undefined;
};

/** #4737 — the PostHog event for a tap on a brand's own link. */
export const BRAND_CUSTOM_LINK_TAPPED = "brand_custom_link_tapped";

export interface CustomLinkTapProps {
  brand_id: string;
  brand_slug: string;
  link_position: number;
  link_count: number;
  link_host: string | null;
  surface: "buyer_web" | "explorer";
}

/**
 * #4737 — the event's props, one shape for buyer web and Explorer. The
 * hostname only: never the label, the full url (path or query) or user data.
 */
export const customLinkTapProps = (input: {
  brand: { id: string; slug: string };
  url: string;
  /** 1-based. */
  position: number;
  linkCount: number;
  surface: CustomLinkTapProps["surface"];
}): CustomLinkTapProps => ({
  brand_id: input.brand.id,
  brand_slug: input.brand.slug,
  link_position: input.position,
  link_count: input.linkCount,
  link_host: customLinkHost(input.url),
  surface: input.surface,
});
