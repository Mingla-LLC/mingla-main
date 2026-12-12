/**
 * #1615 authoritative content-share mapping.
 *
 * Requests provide identity only. This module reads the served database truth,
 * derives ShareFactsV1, and returns the private stable-source key plus public
 * destination manifest. It deliberately has no renderer and never reads a
 * private processing-job record or provider payload.
 */

export type ContentShareKind =
  | "place" | "curated" | "event" | "rsvp_event"
  | "trip" | "experience" | "venue" | "brand";

type RecordLike = Record<string, any>;
type QueryClient = { from(table: string): any; rpc(name: string, args?: Record<string, unknown>): any };

/** Exact deployed public.place_pool columns consumed by the V1 share mapper. */
export const PLACE_POOL_SHARE_SELECT = "id,google_place_id,name,address,city,country_code,primary_type_display_name,primary_type,rating,review_count,price_level,price_min,price_max,utc_offset_minutes,editorial_summary,generative_summary,opening_hours,stored_photo_urls,google_maps_uri,national_phone_number,website,lat,lng,is_active,is_servable,serving_hold";

/**
 * #4832 — cut text to at most `maxUnits` UTF-16 code units at a grapheme
 * boundary. The public envelope bounds strings by `.length` (code units) and
 * the native snapshot by code points; code units are the stricter of the two,
 * and a grapheme boundary never splits an emoji, a flag or a combined letter.
 */
const graphemes = (() => {
  try { return new Intl.Segmenter(undefined, { granularity: "grapheme" }); } catch { return null; }
})();
const cutToUnits = (text: string, maxUnits: number): string => {
  if (text.length <= maxUnits) return text;
  let out = "";
  const parts = graphemes ? Array.from(graphemes.segment(text), (part) => part.segment) : Array.from(text);
  for (const part of parts) {
    if (out.length + part.length > maxUnits) break;
    out += part;
  }
  return out;
};

const clean = (value: unknown, max = 160): string =>
  typeof value === "string"
    ? cutToUnits(value.normalize("NFC").replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
      .replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim(), max).trim()
    : "";

const compact = (value: RecordLike): RecordLike =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== "" && item !== null && item !== undefined));

/**
 * #4832 — a structured share refusal. `message` stays the existing family
 * string (`validation`, `invalid_native_snapshot`, `not_public`, `gone`,
 * `db_error`, …) so every current status mapping keeps working; `reason` is
 * the closed, non-sensitive log code and `field` is a snapshot key name only.
 */
export class ShareRejection extends Error {
  readonly reason: string;
  readonly field?: string;
  constructor(family: string, reason: string, field?: string) {
    super(family);
    this.name = "ShareRejection";
    this.reason = reason;
    this.field = field;
  }
}

/**
 * #4832 — THE share servability rule (Constitution rule 13). It matches the
 * deck's `issue_4490_place_is_servable` minus the photo clause: photos are
 * optional on a share, and a deck card always has them. Every share path
 * (single place, curated composition, saved curated stops, legacy place
 * snapshot) asks this one predicate; never restate the comparison.
 */
export function isPlaceShareServable(row: RecordLike | null | undefined): boolean {
  return row?.is_active === true && row?.is_servable === true && row?.serving_hold !== true;
}

const SHARE_TEXT_CONTROLS = /[\u0000-\u001f\u007f-\u009f]/gu;
const SHARE_TEXT_FORMAT_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/gu;

/** #4832 — clean optional text: controls become one space, bidi/format controls
 * are removed, whitespace collapses, NFC. Over `max` it is cut at the last word
 * boundary that fits, ending in "…". Empty → undefined (the field is dropped). */
const shareText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.normalize("NFC").replace(SHARE_TEXT_FORMAT_CONTROLS, "")
    .replace(SHARE_TEXT_CONTROLS, " ").replace(/\s+/gu, " ").trim();
  if (!text) return undefined;
  if (text.length <= max) return text;
  // Cut by grapheme within `max` UTF-16 units (stricter than the code-point
  // limits the snapshot checks), leaving room for the ellipsis.
  const head = cutToUnits(text, max - 1);
  const boundary = head.lastIndexOf(" ");
  const cut = (boundary > 0 ? head.slice(0, boundary) : head).trimEnd();
  return `${cut}…`;
};

const shareHttpsWebsite = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (/[\u0000-\u001f\u007f؜‎‏‪-‮⁦-⁩]/u.test(value)) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password && Array.from(url.toString()).length <= 2048
      ? url.toString() : undefined;
  } catch { return undefined; }
};

const finiteIn = (value: unknown, min: number, max: number, integer = false): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return null;
  return integer && !Number.isInteger(value) ? null : value;
};

const cleanHoursText = (value: unknown): unknown => {
  if (typeof value === "string") return shareText(value, 500) ?? "";
  if (Array.isArray(value)) return value.map(cleanHoursText);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as RecordLike).map(([key, item]) => [key, cleanHoursText(item)]));
  }
  return value;
};

/**
 * #4832 — normalise a served place_pool row ONCE, right after it loads and
 * before facts, envelope and native snapshot read it. Optional public fields
 * are cleaned or dropped and never throw; only the required identity and name
 * can refuse the share (`invalid_required_field`). The strict snapshot
 * validators below stay strict: they simply never see a dirty optional value.
 * `dropped` lists field names only (never values) for the info log.
 */
export function normalisePlaceRowForShare(row: RecordLike): { row: RecordLike; dropped: string[] } {
  const dropped: string[] = [];
  const out: RecordLike = { ...row };
  const googleId = row.google_place_id ?? row.id;
  if (typeof googleId !== "string" || !googleId || googleId.length > 256
    || /[\u0000-\u001f\u007f؜‎‏‪-‮⁦-⁩]/u.test(googleId)) {
    throw new ShareRejection("invalid_native_snapshot", "invalid_required_field", "id");
  }
  const name = shareText(row.name, 160);
  if (!name) throw new ShareRejection("invalid_native_snapshot", "invalid_required_field", "name");
  out.name = name;

  const text = (key: string, max: number, label: string) => {
    if (row[key] === undefined || row[key] === null || row[key] === "") { out[key] = row[key] ?? null; return; }
    const cleaned = shareText(row[key], max);
    if (cleaned === undefined) dropped.push(label);
    out[key] = cleaned ?? null;
  };
  // A summary feeds description (1200), fullDescription (16000), stop
  // aiDescription (4000) and facts (600, existing hard cut): 1200 satisfies all.
  text("editorial_summary", 1200, "description");
  text("generative_summary", 1200, "description");
  text("address", 500, "address");
  text("primary_type_display_name", 80, "category");
  text("primary_type", 80, "category");
  text("city", 120, "city");

  if (row.national_phone_number !== undefined && row.national_phone_number !== null && row.national_phone_number !== "") {
    const phone = shareText(row.national_phone_number, Number.MAX_SAFE_INTEGER);
    const kept = phone && Array.from(phone).length <= 80 ? phone : undefined;
    if (!kept) dropped.push("phone");
    out.national_phone_number = kept ?? null;
  }
  if (row.country_code !== undefined && row.country_code !== null && row.country_code !== "") {
    const code = typeof row.country_code === "string" ? row.country_code.trim().toUpperCase() : "";
    const kept = /^[A-Z]{2}$/.test(code) ? code : undefined;
    if (!kept) dropped.push("countryCode");
    out.country_code = kept ?? null;
  }
  if (row.website !== undefined && row.website !== null && row.website !== "") {
    // #4832 A2: drop, never upgrade, a website that is not already https.
    const kept = shareHttpsWebsite(row.website);
    if (!kept) dropped.push("website");
    out.website = kept ?? null;
  }
  const numeric = (key: string, min: number, max: number, integer: boolean, label: string) => {
    if (row[key] === undefined || row[key] === null) return;
    const kept = finiteIn(row[key], min, max, integer);
    if (kept === null) dropped.push(label);
    out[key] = kept;
  };
  numeric("rating", 0, 5, false, "rating");
  numeric("review_count", 0, Number.MAX_SAFE_INTEGER, true, "reviewCount");
  numeric("price_min", 0, Number.MAX_SAFE_INTEGER, false, "priceMin");
  numeric("price_max", 0, Number.MAX_SAFE_INTEGER, false, "priceMax");
  numeric("lat", -90, 90, false, "lat");
  numeric("lng", -180, 180, false, "lng");
  numeric("utc_offset_minutes", -720, 840, true, "utcOffsetMinutes");

  if (row.stored_photo_urls !== undefined && row.stored_photo_urls !== null) {
    const raw = Array.isArray(row.stored_photo_urls) ? row.stored_photo_urls : [];
    const kept: string[] = [];
    for (const value of raw) {
      const url = typeof value === "string" ? publicMediaUrl(value) : null;
      if (url && !kept.includes(url)) kept.push(url);
    }
    const servable = kept.slice(0, 6);
    const skipped = Array.isArray(row.stored_photo_urls) ? row.stored_photo_urls.length - servable.length : 1;
    if (skipped > 0) dropped.push(`images:${skipped}`);
    out.stored_photo_urls = servable;
  }
  if (row.opening_hours !== undefined && row.opening_hours !== null) {
    const hours = cleanHoursText(row.opening_hours);
    let kept: unknown = null;
    try { nativeHours(hours); kept = hours; } catch { kept = null; }
    if (kept === null) dropped.push("openingHours");
    out.opening_hours = kept;
  }
  return { row: out, dropped: [...new Set(dropped)] };
}

const cleanPriceLevel = (value: unknown): string | undefined => ({
  PRICE_LEVEL_FREE: "Free",
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
  "0": "Free", "1": "$", "2": "$$", "3": "$$$", "4": "$$$$",
} as Record<string, string>)[clean(value, 40).toUpperCase()];

const publicStop = (raw: unknown): RecordLike | null => {
  const stop = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as RecordLike : {};
  const title = clean(stop.title || stop.name, 160);
  if (!title) return null;
  return compact({
    title,
    category: clean(stop.category || stop.primaryTypeDisplayName || stop.primary_type_display_name, 80),
    area: clean(stop.neighborhood || stop.area || stop.city, 120),
    address: clean(stop.address, 180),
    description: clean(stop.description || stop.editorialSummary, 300),
    imageUrl: publicMediaUrl(stop.imageUrl || stop.image_url || stop.image),
  });
};

const publicPhone = (value: unknown): string | undefined => {
  const phone = clean(value, 40);
  const digits = phone.replace(/\D/g, "").length;
  return phone && /^[+0-9(). -]+$/.test(phone) && digits >= 7 && digits <= 15 ? phone : undefined;
};

const publicDetailsFor = (kind: ContentShareKind, row: RecordLike, assembled: RecordLike): RecordLike => {
  if (kind === "curated") {
    const card = row.card_data && typeof row.card_data === "object" && !Array.isArray(row.card_data) ? row.card_data : {};
    return compact({
      kind,
      stops: (Array.isArray(card.stops) ? card.stops : []).slice(0, 24).map(publicStop).filter(Boolean),
      estimate: clean(card.estimate || card.estimatedCost || card.priceRange || card.price_range, 80),
    });
  }
  if (kind === "place") return compact({
    kind,
    description: clean(row.editorial_summary || row.generative_summary, 600),
    address: clean(row.address, 180),
    directionsUrl: publicExternalUrl(row.google_maps_uri),
    // #4832: an optional phone the public envelope would refuse is dropped, never fatal.
    phone: publicPhone(row.national_phone_number),
    website: publicExternalUrl(row.website),
    utcOffsetMinutes: Number.isInteger(row.utc_offset_minutes) ? row.utc_offset_minutes : undefined,
  });
  if (["event", "rsvp_event", "trip", "experience"].includes(kind)) {
    // issue #3281 PR7 — no 24-date cut; share page shows first 6 + "and N more".
    const occurrences = (assembled.relevantDates || []).map((date: RecordLike) => {
      const tz = clean(date.timezone || row.timezone, 80);
      const startAt = clean(date.start_at, 40);
      const schedule = localSchedule(date.start_at, tz);
      const label = [schedule.localDate, schedule.localTime].filter(Boolean).join(" · ");
      return compact({
        startAt,
        endAt: clean(date.end_at, 40),
        timezone: tz,
        label: label || startAt,
      });
    });
    // Event rows come from `events`, not the public view — derive schedule from
    // still-open dates (end_at > now), matching issue_3281_event_schedule.
    const derived = scheduleFromOpenDates(
      assembled.relevantDates || [],
      row.timezone,
    );
    return compact({
      kind,
      actionEligible: assembled.actionEligible === true,
      scheduleLine: clean(row.schedule_line, 120) || derived.scheduleLine || undefined,
      nextStartAt: clean(row.next_start_at, 40) || derived.nextStartAt || undefined,
      occurrences,
    });
  }
  if (kind === "venue" || kind === "brand") return compact({
    kind,
    offerings: (assembled.offerings || []).slice(0, 8).map((item: RecordLike) => compact({
      title: clean(item.title, 160), kind: clean(item.event_type, 24),
      brandSlug: clean(item.brand_slug, 160), eventSlug: clean(item.slug, 160),
      startAt: clean(item.next_start_at || item.master_start_at, 40),
      scheduleLine: clean(item.schedule_line, 120) || undefined,
    })),
  });
  return { kind };
};

/**
 * #2589 — Giphy's real delivery hosts.
 *
 * The allowlist previously named `media.giphy.com` — a host Giphy's API never
 * returns. Its search results and its `*_still` posters are served from
 * `media0.giphy.com` … `media4.giphy.com` (the digit is a shard index and Giphy
 * is free to add more). The literal therefore matched ZERO real Giphy URLs, and
 * every GIF cover in production silently produced a share with no card at all.
 *
 * `media` + zero digits keeps the historical `media.giphy.com` matching, so this
 * is a widening and not a swap. It is deliberately NOT a suffix match on
 * `giphy.com`: a suffix match admits any subdomain an attacker can get pointed
 * at that zone, and this predicate decides what URL Mingla will fetch, re-encode
 * and bake into a publicly cached image.
 */
const GIPHY_DELIVERY_HOST = /^media[0-9]*\.giphy\.com$/;

/**
 * #2589 — THE host rule for the edge. One definition, two callers.
 *
 * `contentShareService.ts` used to carry a hand-copied sibling of this list and
 * the two had already drifted. Import it; never restate it. The Node/CommonJS
 * half of the same rule lives in `packages/sharing` (`isPublicShareMediaUrl`)
 * because a Deno ESM module and a CommonJS module cannot share one file without
 * a build step — `scripts/issue-2589/share-media-hosts.corpus.test.mjs` runs a
 * shared URL corpus through BOTH and fails if their verdicts ever differ.
 */
export function isPublicShareMediaHost(url: URL): boolean {
  const hasUserInfo = !url.href.startsWith(`${url.protocol}//${url.host}`);
  if (url.protocol !== "https:" || hasUserInfo || url.port) return false;
  const host = url.hostname.toLowerCase();
  const bunnyHost = clean((globalThis as any).Deno?.env?.get?.("BUNNY_STREAM_CDN_HOSTNAME"), 255).toLowerCase();
  return ["usemingla.com","www.usemingla.com","host.usemingla.com"].includes(host)
    || host === "images.pexels.com" || host === "videos.pexels.com"
    || host === "i.giphy.com" || GIPHY_DELIVERY_HOST.test(host)
    || host === "vz-a16fce08-6c6.b-cdn.net" || (bunnyHost.length > 0 && host === bunnyHost)
    || (host === "gqnoajqerqhnvulmnyvv.supabase.co" && url.pathname.startsWith("/storage/v1/object/public/"));
}

export const publicMediaUrl = (value: unknown): string | null => {
  const text = clean(value, 2048);
  try {
    const url = new URL(text);
    return isPublicShareMediaHost(url) ? url.toString() : null;
  } catch { return null; }
};

const publicExternalUrl = (value: unknown): string | null => {
  const text = clean(value, 2048);
  try { const url = new URL(text); return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null; }
  catch { return null; }
};

const imageFallback = (row: RecordLike): string | null => {
  const gallery = Array.isArray(row.cover_media_gallery) ? row.cover_media_gallery : [];
  const galleryUrl = gallery.map((item: any) => {
    const mediaKind = clean(item?.type || item?.kind || item?.mediaType || item?.media_type, 16).toLowerCase();
    if (["video", "gif", "animated"].includes(mediaKind)) return null;
    const candidate = publicMediaUrl(item?.url);
    if (!candidate) return null;
    try {
      const pathname = new URL(candidate).pathname;
      return ["image", "photo"].includes(mediaKind) || /\.(?:avif|jpe?g|png|webp)$/i.test(pathname)
        ? candidate : null;
    } catch { return null; }
  }).find(Boolean);
  const poolUrl = (Array.isArray(row.pool_photo_urls) ? row.pool_photo_urls : [])
    .map(publicMediaUrl).find(Boolean);
  const storedUrl = (Array.isArray(row.stored_photo_urls) ? row.stored_photo_urls : [])
    .map(publicMediaUrl).find(Boolean);
  const card = row.card_data && typeof row.card_data === "object" ? row.card_data : {};
  const cardUrl = [row.image_url, card.image, ...(Array.isArray(card.images) ? card.images : [])]
    .map(publicMediaUrl).find(Boolean);
  return galleryUrl || poolUrl || storedUrl || cardUrl || publicMediaUrl(row.profile_photo_url);
};

export function mapServedMediaIdentity(row: RecordLike): RecordLike | null {
  const primary = publicMediaUrl(row.cover_media_url);
  const type = clean(row.cover_media_type, 12);
  const authoritativePoster = publicMediaUrl(row.cover_media_poster_url);
  const fallback = imageFallback(row);
  const alt = clean(row.cover_media_alt || row.name || row.title, 240);
  // #1719: animated covers are shareable only when the same cover identity has
  // an explicitly persisted poster. A gallery/logo fallback can be unrelated
  // and must never masquerade as the video's/GIF's still.
  if (primary && type === "video" && authoritativePoster) return compact({ kind: "video", url: primary, posterUrl: authoritativePoster, alt });
  if (primary && type === "gif" && authoritativePoster) return compact({ kind: "gif", url: primary, posterUrl: authoritativePoster, alt });
  if (primary && (type === "image" || !type)) return compact({ kind: "photo", url: primary, posterUrl: primary, alt });
  if (fallback) return compact({ kind: "photo", url: fallback, posterUrl: fallback, alt });
  return null;
}

const money = (minorUnits: unknown, currency: unknown, disclosure?: string): RecordLike | undefined => {
  const code = clean(currency, 3).toUpperCase();
  return Number.isSafeInteger(minorUnits) && Number(minorUnits) >= 0 && /^[A-Z]{3}$/.test(code)
    ? compact({ minorUnits, currency: code, disclosure }) : undefined;
};

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const clockLabel = (value: unknown): string => {
  const match = /^(\d{2}):(\d{2})$/.exec(clean(value, 5)); if (!match) return "";
  const hour = Number(match[1]); const minute = Number(match[2]); if (hour > 23 || minute > 59) return "";
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
};
export function normalizeServedHours(value: unknown): RecordLike[] | undefined {
  const byDay = new Map<string, string[]>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const source = value as RecordLike;
    const lines = Array.isArray(source.weekdayDescriptions) ? source.weekdayDescriptions
      : Array.isArray(source.weekday_text) ? source.weekday_text : null;
    if (lines) for (const item of lines) {
      if (typeof item !== "string") return undefined;
      const match = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday):\s*(.+)$/i.exec(item.trim());
      if (!match) return undefined;
      const day = DAYS.find((candidate) => candidate.toLowerCase() === match[1].toLowerCase());
      const label = clean(match[2], 80); if (!day || !label || /\[object Object\]|OpenNow:|Periods:/i.test(label)) return undefined;
      byDay.set(day, [label]);
    }
  } else if (Array.isArray(value)) {
    for (const row of value) {
      if (!row || typeof row !== "object" || Array.isArray(row) || !Number.isInteger(row.weekday) || row.weekday < 0 || row.weekday > 6) return undefined;
      const label = row.is_closed === true ? "Closed" : row.open_time === row.close_time ? "Open 24 hours" : `${clockLabel(row.open_time)}–${clockLabel(row.close_time)}`;
      if (!label || label.startsWith("–") || label.endsWith("–")) return undefined;
      const day=DAYS[row.weekday];const labels=byDay.get(day)||[];
      if(label==="Closed")byDay.set(day,[label]);else if(!labels.includes("Closed"))byDay.set(day,[...labels,label]);
    }
  }
  return byDay.size === 7 ? DAYS.map((day) => ({ day, label: byDay.get(day)!.join(", ") })) : undefined;
}

const nativeText = (value: unknown, max: number, required = false): string | undefined => {
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error("invalid_native_snapshot");
    return undefined;
  }
  if (typeof value !== "string" || Array.from(value).length > max || /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error("invalid_native_snapshot");
  return value.normalize("NFC");
};
const nativeNumberInRange = (value: unknown, min: number, max: number, integer = false): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new Error("invalid_native_snapshot");
  return value;
};
const nativeLatitude = (value: unknown): number | undefined => nativeNumberInRange(value, -90, 90);
const nativeLongitude = (value: unknown): number | undefined => nativeNumberInRange(value, -180, 180);
const nativeRating = (value: unknown): number | undefined => nativeNumberInRange(value, 0, 5);
const nativeCount = (value: unknown): number | undefined => nativeNumberInRange(value, 0, Number.MAX_SAFE_INTEGER, true);
const nativeMoney = (value: unknown): number | undefined => nativeNumberInRange(value, 0, Number.MAX_SAFE_INTEGER);
const nativeMinorMoney = (value: unknown): number | undefined => nativeNumberInRange(value, 0, Number.MAX_SAFE_INTEGER, true);
const nativePositiveInteger = (value: unknown): number | undefined => nativeNumberInRange(value, 1, Number.MAX_SAFE_INTEGER, true);
const nativeUtcOffsetMinutes = (value: unknown): number | undefined => nativeNumberInRange(value, -720, 840, true);
const nativeCountryCode = (value: unknown): string | undefined => {
  const code = nativeText(value, 2);
  if (code !== undefined && !/^[A-Z]{2}$/.test(code)) throw new Error("invalid_native_snapshot");
  return code;
};
const nativeBoolean = (value: unknown): boolean | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error("invalid_native_snapshot");
  return value;
};
const exactObjectKeys = (value: RecordLike, allowed: string[]): boolean => Object.keys(value).every((key) => allowed.includes(key));
const nativeHours = (value: unknown): unknown => {
  if (value === undefined) return undefined; if (value === null) return null;
  if (typeof value === "string") return nativeText(value, 4000, true);
  if (Array.isArray(value)) {
    if (value.length > 7) throw new Error("invalid_native_snapshot");
    return value.map((item) => nativeText(item, 500, true)!);
  }
  if (!value || typeof value !== "object") throw new Error("invalid_native_snapshot");
  const row=value as RecordLike;
  if (exactObjectKeys(row,["open_now","weekday_text"])) return compact({open_now:nativeBoolean(row.open_now),weekday_text:nativeStrings(row.weekday_text,500,7)});
  if (exactObjectKeys(row,["lines"])) return {lines:nativeStrings(row.lines,500,7)};
  if (exactObjectKeys(row,["openNow","periods","nextOpenTime","nextCloseTime","weekdayDescriptions"])) {
    let periods:RecordLike[]|undefined;
    if(row.periods!==undefined){if(!Array.isArray(row.periods)||row.periods.length>32)throw new Error("invalid_native_snapshot");periods=row.periods.map((raw:unknown)=>{
      if(!raw||typeof raw!=="object"||Array.isArray(raw)||!exactObjectKeys(raw as RecordLike,["open","close"]))throw new Error("invalid_native_snapshot");
      const point=(candidate:unknown)=>{if(candidate===undefined)return undefined;if(!candidate||typeof candidate!=="object"||Array.isArray(candidate)||!exactObjectKeys(candidate as RecordLike,["day","hour","minute","date"]))throw new Error("invalid_native_snapshot");const p=candidate as RecordLike;return compact({day:nativeNumberInRange(p.day,0,6,true),hour:nativeNumberInRange(p.hour,0,23,true),minute:nativeNumberInRange(p.minute,0,59,true),date:nativeText(p.date,40)});};
      return compact({open:point((raw as RecordLike).open),close:point((raw as RecordLike).close)});
    });}
    return compact({openNow:nativeBoolean(row.openNow),periods,nextOpenTime:nativeText(row.nextOpenTime,80),nextCloseTime:nativeText(row.nextCloseTime,80),weekdayDescriptions:nativeStrings(row.weekdayDescriptions,500,7)});
  }
  const days=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
  if(Object.keys(row).length<=7&&Object.keys(row).every((key)=>days.includes(key))) return Object.fromEntries(Object.entries(row).map(([key,item])=>[key,nativeText(item,500,true)]));
  throw new Error("invalid_native_snapshot");
};
const nativeSocialStats=(value:unknown):RecordLike|undefined=>{
  if(value===undefined||value===null)return undefined;if(typeof value!=="object"||Array.isArray(value))throw new Error("invalid_native_snapshot");
  const row=value as RecordLike;if(!exactObjectKeys(row,["views","likes","saves","shares"]))throw new Error("invalid_native_snapshot");
  return compact({views:nativeCount(row.views),likes:nativeCount(row.likes),saves:nativeCount(row.saves),shares:nativeCount(row.shares)});
};
const nativeImages = (values: unknown, maxItems: number): string[] => {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values) || values.length > maxItems) throw new Error("invalid_native_snapshot");
  return values.map((value) => {
    const candidate = nativeText(value, 2048, true)!;
    const url = publicMediaUrl(candidate); if (!url) throw new Error("invalid_native_snapshot"); return url;
  });
};
/** #4832 — an optional website: a credential-free http:// one is dropped (the
 * #1719 https-only outbound rule still holds for what recipients receive); only
 * credentials in the URL, a non-http(s) scheme or an unparseable value reject,
 * the tamper signal kept for user-authored saved curated data. */
const nativeExternalUrl = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const candidate=nativeText(value,2048,true)!;
  let url: URL;
  try { url = new URL(candidate); } catch { throw new Error("invalid_native_snapshot"); }
  if (url.username || url.password) throw new Error("invalid_native_snapshot");
  if (url.protocol === "http:") return undefined;
  if (url.protocol !== "https:") throw new Error("invalid_native_snapshot");
  return url.toString();
};
const nativeStrings = (value: unknown, max: number, maxItems: number): string[] | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > maxItems) throw new Error("invalid_native_snapshot");
  return value.map((item) => nativeText(item, max, true)!);
};
const priceFields = (source: RecordLike): RecordLike => compact({
  priceRangeStatus: nativeText(source.priceRangeStatus, 32), sourceMinMinor: nativeMinorMoney(source.sourceMinMinor),
  sourceMaxMinor: nativeMinorMoney(source.sourceMaxMinor), sourceCurrencyCode: nativeText(source.sourceCurrencyCode, 3),
  sourceMinorUnitExponent: nativeNumberInRange(source.sourceMinorUnitExponent, 0, 6, true), displayMinMinor: nativeMinorMoney(source.displayMinMinor),
  displayMaxMinor: nativeMinorMoney(source.displayMaxMinor), displayCurrencyCode: nativeText(source.displayCurrencyCode, 3),
  displayMinorUnitExponent: nativeNumberInRange(source.displayMinorUnitExponent, 0, 6, true), priceIsApproximate: nativeBoolean(source.priceIsApproximate),
  fxSnapshotId: nativeText(source.fxSnapshotId, 128), fxProvider: nativeText(source.fxProvider, 80),
  fxProviderUpdatedAt: nativeText(source.fxProviderUpdatedAt, 80), fxFreshness: nativeText(source.fxFreshness, 32),
});

const NATIVE_PLACE_SOURCE_KEYS = [
  "id","google_place_id","name","address","city","country_code","primary_type_display_name","primary_type","rating","review_count",
  "price_level","price_min","price_max","utc_offset_minutes","editorial_summary","generative_summary","opening_hours","stored_photo_urls",
  "google_maps_uri","national_phone_number","website","lat","lng","is_active","is_servable","serving_hold",
  "placeId","googlePlaceId","placePoolId","place_pool_id","experience_id","title","category","categoryIcon","image","images","description","fullDescription",
  "reviewCount","priceRange","priceRangeStatus","sourceMinMinor","sourceMaxMinor","sourceCurrencyCode","sourceMinorUnitExponent",
  "displayMinMinor","displayMaxMinor","displayCurrencyCode","displayMinorUnitExponent","priceIsApproximate","fxSnapshotId","fxProvider",
  "fxProviderUpdatedAt","fxFreshness","openingHours","utcOffsetMinutes","phone","countryCode","highlights","tags","socialStats","cardType",
  "tagline","categoryLabel","pairingKey","experienceType","totalPriceMin","totalPriceMax","estimatedDurationMinutes","shoppingList","tip",
  "priceTier","budget","oneLiner","websiteUri","googleMapsUri","location","selectedDateTime","strollData","picnicData","nightOutData","dateAdded","source","sourceScope",
  "sourceRecordId","lockInEvent","scheduledAt","durationMinutes","lockerUserId","savedCardId","sessionId","teaserText","_locked",
  "matchScore","matchFactors","recommendationReasons","distance","distanceKm","distanceFromUserKm","travelTime","travelMode",
];
const NATIVE_CURATED_SOURCE_KEYS = [
  "id","experience_id","cardType","experienceType","pairingKey","title","tagline","categoryLabel","category","categoryIcon","image","images","description",
  "fullDescription","stops","totalPriceMin","totalPriceMax","totalPriceOpenEnded","estimatedDurationMinutes","shoppingList","tip","priceTier","budget","oneLiner",
  "rating","reviewCount","travelTime","priceRange","priceRangeStatus","sourceMinMinor","sourceMaxMinor","sourceCurrencyCode","sourceMinorUnitExponent",
  "displayMinMinor","displayMaxMinor","displayCurrencyCode","displayMinorUnitExponent","priceIsApproximate","fxSnapshotId","fxProvider",
  "fxProviderUpdatedAt","fxFreshness","address","openingHours","utcOffsetMinutes","highlights","tags","socialStats","lat","lng","website",
  "websiteUri","phone","countryCode","placeId","googlePlaceId","placePoolId","googleMapsUri","location","selectedDateTime","strollData",
  "picnicData","nightOutData","dateAdded","source",
  "sourceScope","sourceRecordId","teaserText","_locked","lockInEvent","scheduledAt","durationMinutes","lockerUserId","savedCardId","sessionId",
  "matchScore","matchFactors","recommendationReasons","distance","distanceKm","travelTime","travelMode",
];
const NATIVE_CURATED_STOP_KEYS = [
  "stopNumber","stopLabel","placeId","placeName","placeType","address","rating","reviewCount","imageUrl","imageUrls","priceLevelLabel",
  "priceTier","priceMin","priceMax","priceOpenEnded","priceCurrency","priceLevel","openingHours","utcOffsetMinutes","isOpenNow","website","lat","lng","aiDescription",
  "estimatedDurationMinutes","optional","dismissible","role","phone","countryCode","comboCategory","rankSignal","distanceFromUserKm",
  "travelTimeFromUserMin","travelTimeFromPreviousStopMin","travelModeFromPreviousStop",
];

/** #4347 round 2 — a stop's price currency + Google level; invalid values are dropped, never guessed. */
function nativeStopPriceIdentity(stop: RecordLike): RecordLike {
  const out: RecordLike = {};
  if (stop.priceCurrency !== undefined) {
    out.priceCurrency = typeof stop.priceCurrency === "string" && /^[A-Z]{3}$/.test(stop.priceCurrency) ? stop.priceCurrency : null;
  }
  if (stop.priceLevel !== undefined) {
    out.priceLevel = typeof stop.priceLevel === "string" && /^PRICE_LEVEL_[A-Z_]+$/.test(stop.priceLevel) ? stop.priceLevel : null;
  }
  return out;
}

/** Explicit recipient-safe allowlist. Private ownership, provider payloads,
 * processing metadata and internal notes cannot enter a native chat card. */
export function buildNativeContentCardSnapshot(
  kind: "place" | "curated", row: RecordLike, options: { compactForSize?: boolean } = {},
): RecordLike {
  const card = row.card_data && typeof row.card_data === "object" && !Array.isArray(row.card_data) ? row.card_data : {};
  const source = kind === "curated" ? card : row;
  if (!exactObjectKeys(source, kind === "curated" ? NATIVE_CURATED_SOURCE_KEYS : NATIVE_PLACE_SOURCE_KEYS)) throw new Error("invalid_native_snapshot");
  if ((kind === "curated" && source.cardType !== undefined && source.cardType !== "curated")
    || (kind === "place" && source.cardType !== undefined && source.cardType !== "single")) throw new Error("invalid_native_snapshot");
  const sourceImages = source.images === undefined ? [] : nativeImages(source.images, 6);
  const poolImages = source.image || sourceImages.length ? [] : nativeImages(row.stored_photo_urls ?? [], 6);
  const image = source.image ? nativeImages([source.image], 1)[0] : sourceImages[0] || poolImages[0];
  const images = sourceImages.length ? sourceImages : image ? [image, ...poolImages.filter((item) => item !== image)] : poolImages;
  let stops: RecordLike[] | undefined;
  if (kind === "curated") {
    if (!Array.isArray(card.stops) || card.stops.length === 0 || card.stops.length > 24) throw new Error("invalid_native_snapshot");
    stops = card.stops.map((raw: unknown) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid_native_snapshot");
      const stop = raw as RecordLike;
      if (!exactObjectKeys(stop, NATIVE_CURATED_STOP_KEYS)) throw new Error("invalid_native_snapshot");
      const imageUrl = stop.imageUrl ? nativeImages([stop.imageUrl], 1)[0] : undefined;
      const allImageUrls = stop.imageUrls === undefined ? undefined : nativeImages(stop.imageUrls, 5);
      // #4832 size guard: the compact rebuild keeps one image per stop.
      const imageUrls = options.compactForSize && allImageUrls ? allImageUrls.slice(0, 1) : allImageUrls;
      return compact({
        stopNumber: nativePositiveInteger(stop.stopNumber), stopLabel: nativeText(stop.stopLabel, 40),
        placeId: nativeText(stop.placeId, 256, true), placeName: nativeText(stop.placeName, 160, true), placeType: nativeText(stop.placeType, 120),
        address: nativeText(stop.address, 500), rating: nativeRating(stop.rating), reviewCount: nativeCount(stop.reviewCount),
        imageUrl, imageUrls, priceLevelLabel: nativeText(stop.priceLevelLabel, 80), priceTier: nativeText(stop.priceTier, 40),
        priceMin: nativeMoney(stop.priceMin), priceMax: nativeMoney(stop.priceMax),
        // #4265: an open-ended stop price ("$100+") travels with the share; only `true` is emitted.
        priceOpenEnded: nativeBoolean(stop.priceOpenEnded) === true ? true : undefined,
        // #4347 round 2: the currency and Google level of the stop's price travel with the share (null/absent = unknown).
        ...nativeStopPriceIdentity(stop),
        openingHours: nativeHours(stop.openingHours),
        utcOffsetMinutes: nativeUtcOffsetMinutes(stop.utcOffsetMinutes), isOpenNow: stop.isOpenNow === null ? null : nativeBoolean(stop.isOpenNow),
        website: stop.website === null ? null : nativeExternalUrl(stop.website),
        lat: nativeLatitude(stop.lat), lng: nativeLongitude(stop.lng), aiDescription: nativeText(stop.aiDescription, 4000),
        estimatedDurationMinutes: nativePositiveInteger(stop.estimatedDurationMinutes), optional: nativeBoolean(stop.optional), dismissible: nativeBoolean(stop.dismissible),
        role: nativeText(stop.role, 80), phone: stop.phone === null ? null : nativeText(stop.phone, 80),
        countryCode: stop.countryCode === null ? null : nativeCountryCode(stop.countryCode), comboCategory: nativeText(stop.comboCategory, 80), rankSignal: nativeText(stop.rankSignal, 120),
      });
    });
  }
  const snapshot = compact({ contract: "native_content_card_snapshot_v1", version: 1, kind,
    id: nativeText(source.id || source.placeId || row.google_place_id || row.id, 256, true),
    title: nativeText(source.title || source.name || row.name || row.title, 160, true),
    category: nativeText(source.category || row.primary_type_display_name || row.primary_type || row.category, 80),
    categoryIcon: nativeText(source.categoryIcon, 120), image, images,
    description: nativeText(source.description || source.fullDescription || row.editorial_summary || row.generative_summary, 1200),
    fullDescription: options.compactForSize ? undefined
      : nativeText(source.fullDescription || source.description || row.editorial_summary || row.generative_summary, 16000),
    address: nativeText(source.address || row.address, 500), rating: nativeRating(source.rating ?? row.rating),
    reviewCount: nativeCount(source.reviewCount ?? row.review_count), priceRange: nativeText(source.priceRange || cleanPriceLevel(row.price_level), 80),
    ...priceFields(source), lat: nativeLatitude(source.lat ?? row.lat), lng: nativeLongitude(source.lng ?? row.lng),
    placeId: nativeText(source.placeId || source.googlePlaceId || row.google_place_id, 256),
    openingHours: nativeHours(source.openingHours ?? row.opening_hours), utcOffsetMinutes: nativeUtcOffsetMinutes(source.utcOffsetMinutes ?? row.utc_offset_minutes),
    phone: nativeText(source.phone || row.national_phone_number, 80), countryCode: source.countryCode === null ? null : nativeCountryCode(source.countryCode || row.country_code),
    website: nativeExternalUrl(source.website || row.website),
    highlights: nativeStrings(source.highlights, 240, 5), tags: nativeStrings(source.tags, 120, 10), socialStats: nativeSocialStats(source.socialStats),
    cardType: kind === "curated" ? "curated" : "single", stops,
    tagline: nativeText(source.tagline, 500), categoryLabel: nativeText(source.categoryLabel, 160), pairingKey: nativeText(source.pairingKey, 160),
    experienceType: nativeText(source.experienceType, 120), totalPriceMin: nativeMoney(source.totalPriceMin), totalPriceMax: nativeMoney(source.totalPriceMax),
    totalPriceOpenEnded: kind === "curated" && nativeBoolean(source.totalPriceOpenEnded) === true ? true : undefined,
    estimatedDurationMinutes: nativePositiveInteger(source.estimatedDurationMinutes), shoppingList: nativeStrings(source.shoppingList, 500, 12), tip: source.tip === null ? null : nativeText(source.tip, 2000),
  });
  if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > 262144) {
    throw new ShareRejection("native_snapshot_too_large", "snapshot_too_large");
  }
  return snapshot;
}

const nativePreview = (snapshot: RecordLike): RecordLike => compact({
  title: snapshot.title, category: snapshot.category, image: snapshot.image, cardType: snapshot.cardType,
  stopCount: Array.isArray(snapshot.stops) ? snapshot.stops.length : undefined,
});

/** #4832 — over 256 KiB, rebuild once without fullDescription and with one
 * image per stop; only a still-too-large snapshot refuses the share. */
function buildNativeSnapshotWithinSize(kind: "place" | "curated", row: RecordLike): RecordLike {
  try { return buildNativeContentCardSnapshot(kind, row); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== "native_snapshot_too_large") throw error;
    return buildNativeContentCardSnapshot(kind, row, { compactForSize: true });
  }
}

export function assertNativeSourceIdentity(kind: "place" | "curated", sourceRow: RecordLike, requestedPlace?: RecordLike): void {
  const card = sourceRow.card_data && typeof sourceRow.card_data === "object" && !Array.isArray(sourceRow.card_data) ? sourceRow.card_data : {};
  const curated = card.cardType === "curated" || (Array.isArray(card.stops) && card.stops.length > 0);
  if ((kind === "curated") !== curated) throw new Error("validation");
  if (kind === "place" && requestedPlace) {
    const candidates = [sourceRow.experience_id, sourceRow.saved_experience_id, card.placeId, card.googlePlaceId,
      card.google_place_id, card.placePoolId, card.place_pool_id, card.id].map((value) => clean(value, 256)).filter(Boolean);
    if (!candidates.includes(clean(requestedPlace.google_place_id, 256)) && !candidates.includes(clean(requestedPlace.id, 256))) throw new Error("validation");
  }
}

export function nativeCuratedStopFromPlaceRow(row: RecordLike,index:number,total:number):RecordLike{
  const photos=(Array.isArray(row.stored_photo_urls)?row.stored_photo_urls:[]).slice(0,5);
  const hours=row.opening_hours&&typeof row.opening_hours==="object"&&!Array.isArray(row.opening_hours)?row.opening_hours:{};
  return compact({stopNumber:index+1,stopLabel:index===0?"Start Here":index===total-1?"End With":"Then",
    placeId:row.google_place_id,placeName:row.name,placeType:row.primary_type_display_name||row.primary_type,address:row.address,
    rating:row.rating,reviewCount:row.review_count,imageUrl:photos[0],imageUrls:photos,priceLevelLabel:cleanPriceLevel(row.price_level),
    priceMin:row.price_min,priceMax:row.price_max,openingHours:row.opening_hours,utcOffsetMinutes:row.utc_offset_minutes,
    isOpenNow:typeof hours.openNow==="boolean"?hours.openNow:typeof hours.open_now==="boolean"?hours.open_now:null,
    website:row.website||null,lat:row.lat,lng:row.lng,aiDescription:row.editorial_summary||row.generative_summary,
    phone:row.national_phone_number||null,countryCode:row.country_code||null});
}

export function assertSavedCuratedStopsServable(stops:unknown,rows:RecordLike[]):void{
  if(!Array.isArray(stops)||stops.length===0)throw new Error("validation");
  const ids=stops.map((raw)=>raw&&typeof raw==="object"&&!Array.isArray(raw)?clean((raw as RecordLike).placeId,256):"");
  if(ids.some((id)=>!id)||new Set(ids).size!==ids.length)throw new Error("validation");
  const byId=new Map<string,RecordLike>();for(const row of rows){const id=clean(row.google_place_id,256);if(!id||byId.has(id))throw new Error("validation");byId.set(id,row);}
  if(byId.size!==ids.length||ids.some((id)=>!isPlaceShareServable(byId.get(id))))throw new Error("validation");
}

const SAVED_CURATED_AUTHORED_STOP_KEYS = [
  "stopNumber","stopLabel","aiDescription","estimatedDurationMinutes","optional","dismissible","role","comboCategory","rankSignal","priceTier",
];

/** The sole historical URL exception: an optional, credential-free HTTP
 * website is omitted. Every other malformed/non-HTTPS value still rejects. */
const savedCuratedWebsite = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const candidate = nativeText(value, 2048, true)!;
  let url: URL;
  try { url = new URL(candidate); } catch { throw new Error("invalid_native_snapshot"); }
  if (url.username || url.password) throw new Error("invalid_native_snapshot");
  if (url.protocol === "http:") return undefined;
  if (url.protocol !== "https:") throw new Error("invalid_native_snapshot");
  return url.toString();
};

/** Rebuild current public place facts without rewriting the saved plan's
 * identity, order, labels, slot semantics, or authored copy. */
export function rehydrateSavedCuratedCardRow(sourceRow:RecordLike,rows:RecordLike[]):RecordLike{
  const card=sourceRow.card_data&&typeof sourceRow.card_data==="object"&&!Array.isArray(sourceRow.card_data)?sourceRow.card_data:{};
  const savedStops=card.stops;
  assertSavedCuratedStopsServable(savedStops,rows);
  const byId=new Map(rows.map((row)=>[clean(row.google_place_id,256),row]));
  const rehydrated=(savedStops as RecordLike[]).map((saved,index)=>{
    // A hostile historical URL is not allowed to hide behind rehydration. Only
    // the proven credential-free HTTP legacy case may be dropped.
    try { savedCuratedWebsite(saved.website); }
    catch { throw new ShareRejection("invalid_native_snapshot", "saved_card_tampered_url", "website"); }
    const id=clean(saved.placeId,256);
    const current=nativeCuratedStopFromPlaceRow(byId.get(id)!,index,savedStops.length);
    const authored=Object.fromEntries(SAVED_CURATED_AUTHORED_STOP_KEYS
      .filter((key)=>Object.prototype.hasOwnProperty.call(saved,key))
      .map((key)=>[key,saved[key]]));
    return compact({
      ...current,
      website:savedCuratedWebsite(current.website),
      ...authored,
      placeId:saved.placeId,
    });
  });
  return {...sourceRow,card_data:{...card,stops:rehydrated}};
}

const loadRehydratedSavedCuratedCard = async (db:QueryClient,sourceRow:RecordLike,dropped:string[]):Promise<RecordLike> => {
  const savedStops=sourceRow.card_data?.stops;
  const savedIds=Array.isArray(savedStops)?savedStops.map((stop:RecordLike)=>clean(stop?.placeId,256)):[];
  if(savedIds.length===0||savedIds.some((id:string)=>!id)||new Set(savedIds).size!==savedIds.length)throw new Error("validation");
  const served=await db.from("place_pool").select(PLACE_POOL_SHARE_SELECT).in("google_place_id",savedIds);
  if(served.error)throw new Error("db_error");
  const rows=Array.isArray(served.data)?served.data:[];
  // #4832: servability is judged on the raw rows; the stops are built from normalised ones.
  assertSavedCuratedStopsServable(savedStops,rows);
  return rehydrateSavedCuratedCardRow(sourceRow,rows.map((row:RecordLike)=>normaliseInto(row,dropped)));
};

const SAVED_PLACE_TEXT_LIMITS: Record<string, number> = {
  title: 160, name: 160, category: 80, categoryIcon: 120, description: 1200, fullDescription: 16000, address: 500,
  priceRange: 80, phone: 80, tagline: 500, categoryLabel: 160, pairingKey: 160, experienceType: 120, tip: 2000,
  priceRangeStatus: 32, sourceCurrencyCode: 3, displayCurrencyCode: 3, fxSnapshotId: 128, fxProvider: 80,
  fxProviderUpdatedAt: 80, fxFreshness: 32,
};
const SAVED_PLACE_NUMBER_RULES: Record<string, (value: unknown) => unknown> = {
  rating: (value) => nativeRating(value), reviewCount: (value) => nativeCount(value), lat: (value) => nativeLatitude(value),
  lng: (value) => nativeLongitude(value), utcOffsetMinutes: (value) => nativeUtcOffsetMinutes(value),
  totalPriceMin: (value) => nativeMoney(value), totalPriceMax: (value) => nativeMoney(value),
  estimatedDurationMinutes: (value) => nativePositiveInteger(value), sourceMinMinor: (value) => nativeMinorMoney(value),
  sourceMaxMinor: (value) => nativeMinorMoney(value), displayMinMinor: (value) => nativeMinorMoney(value),
  displayMaxMinor: (value) => nativeMinorMoney(value), sourceMinorUnitExponent: (value) => nativeNumberInRange(value, 0, 6, true),
  displayMinorUnitExponent: (value) => nativeNumberInRange(value, 0, 6, true), priceIsApproximate: (value) => nativeBoolean(value),
  totalPriceOpenEnded: (value) => nativeBoolean(value), socialStats: (value) => nativeSocialStats(value),
  openingHours: (value) => nativeHours(value), countryCode: (value) => nativeCountryCode(value),
  highlights: (value) => nativeStrings(value, 240, 5), tags: (value) => nativeStrings(value, 120, 10),
  shoppingList: (value) => nativeStrings(value, 500, 12),
};

/**
 * #4832 — a saved single place card's own copy of public details is optional
 * display data. Each optional field is cleaned (text) or dropped when the
 * strict snapshot validator would refuse it, so a stale http website, a line
 * break or an old photo URL never fails the share. Shape (unknown keys, wrong
 * cardType) and identity stay fatal. `dropped` lists field names only.
 */
export function normaliseSavedPlaceCardForShare(card: RecordLike): { card: RecordLike; dropped: string[] } {
  const out: RecordLike = { ...card };
  const dropped: string[] = [];
  const drop = (key: string) => { delete out[key]; if (!dropped.includes(key)) dropped.push(key); };
  for (const [key, max] of Object.entries(SAVED_PLACE_TEXT_LIMITS)) {
    if (out[key] === undefined || out[key] === null || out[key] === "") continue;
    const cleaned = key === "phone" ? shareText(out[key], Number.MAX_SAFE_INTEGER) : shareText(out[key], max);
    if (cleaned === undefined || Array.from(cleaned).length > max) drop(key); else out[key] = cleaned;
  }
  for (const [key, check] of Object.entries(SAVED_PLACE_NUMBER_RULES)) {
    if (out[key] === undefined || out[key] === null) continue;
    if (key === "countryCode" && typeof out[key] === "string") out[key] = out[key].trim().toUpperCase();
    try { check(out[key]); } catch { drop(key); }
  }
  for (const key of ["website", "websiteUri"]) {
    if (out[key] === undefined || out[key] === null || out[key] === "") continue;
    const kept = shareHttpsWebsite(out[key]);
    if (kept) out[key] = kept; else drop(key);
  }
  if (out.image !== undefined && out.image !== null && out.image !== "") {
    const kept = typeof out.image === "string" ? publicMediaUrl(out.image) : null;
    if (kept) out.image = kept; else drop("image");
  }
  if (out.images !== undefined && out.images !== null) {
    const raw = Array.isArray(out.images) ? out.images : [];
    const kept: string[] = [];
    for (const value of raw) {
      const url = typeof value === "string" ? publicMediaUrl(value) : null;
      if (url && !kept.includes(url)) kept.push(url);
    }
    if (kept.length !== raw.length || kept.length > 6 || !Array.isArray(out.images)) drop("images");
    if (kept.length > 0) out.images = kept.slice(0, 6); else delete out.images;
  }
  return { card: out, dropped };
}

/** #4832 — normalise one served place_pool row and record what was dropped. */
function normaliseInto(row: RecordLike, dropped: string[]): RecordLike {
  const result = normalisePlaceRowForShare(row);
  for (const field of result.dropped) if (!dropped.includes(field)) dropped.push(field);
  return result.row;
}

const durationLabel = (start: unknown, end: unknown): string | undefined => {
  if (typeof start !== "string" || typeof end !== "string") return undefined;
  const milliseconds = Date.parse(end) - Date.parse(start); if (!(milliseconds > 0)) return undefined;
  const minutes = Math.round(milliseconds / 60000); return minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;
};

const status = (row: RecordLike, assembled: RecordLike = {}): string | undefined => {
  if (row.status === "cancelled") return "cancelled";
  if (row.status === "ended") return "ended";
  if (assembled.explicitDateTbd === true) return row.is_multi_date === true ? "dates_tbd" : "date_tbd";
  if (assembled.soldOut === true) return "sold_out";
  if (assembled.rsvpClosed === true) return "rsvp_closed";
  return undefined;
};

function localSchedule(startAt: unknown, timezone: unknown): { localDate?: string; localTime?: string } {
  const zone = clean(timezone, 80) || "UTC";
  if (typeof startAt !== "string" || Number.isNaN(Date.parse(startAt))) return {};
  try {
    const date = new Date(startAt);
    return {
      localDate: new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric", year: "numeric" }).format(date),
      localTime: new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(date),
    };
  } catch {
    return {};
  }
}

/** issue #3281 — chip + "+N more" from still-open dates (end_at > now). */
function scheduleFromOpenDates(
  dates: RecordLike[],
  timezone: unknown,
  nowMs = Date.now(),
): { scheduleLine?: string; nextStartAt?: string } {
  const open = dates
    .filter((date) => typeof date?.start_at === "string" && Number.isFinite(Date.parse(date.start_at)))
    .filter((date) => Date.parse(typeof date.end_at === "string" ? date.end_at : date.start_at) > nowMs)
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const next = open[0];
  if (!next) return {};
  const tz = clean(timezone || next.timezone, 80) || "UTC";
  let chip: string | undefined;
  try {
    chip = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      weekday: "short",
      day: "2-digit",
      month: "short",
    }).format(new Date(next.start_at));
  } catch {
    chip = localSchedule(next.start_at, tz).localDate;
  }
  if (!chip) return { nextStartAt: clean(next.start_at, 40) || undefined };
  return {
    nextStartAt: clean(next.start_at, 40) || undefined,
    scheduleLine: open.length === 1 ? chip : `${chip} · +${open.length - 1} more`,
  };
}

function sourceId(input: RecordLike, ...keys: string[]): string {
  for (const key of keys) {
    const value = clean(input[key], 256);
    if (value) return value;
  }
  return "";
}

const exactIdentityKeys = (identity: RecordLike, expected: string[]): boolean =>
  Object.keys(identity).sort().join("|") === [...expected].sort().join("|");

const curatedCompositionIds = (identity: RecordLike): string[] | null => {
  if (!exactIdentityKeys(identity, ["stopPlaceIds"]) || !Array.isArray(identity.stopPlaceIds)
    || identity.stopPlaceIds.length < 2 || identity.stopPlaceIds.length > 24) return null;
  const ids = identity.stopPlaceIds.map((value: unknown) => clean(value, 256));
  if (ids.some((value: string, index: number) => !value || value !== identity.stopPlaceIds[index])
    || new Set(ids).size !== ids.length
    || new TextEncoder().encode(JSON.stringify(ids)).byteLength > 8192) return null;
  return ids;
};

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const mapCuratedComposition = (rows: RecordLike[]) => {
  const names = rows.map((row) => clean(row.name, 160));
  if (names.some((name) => !name)) throw new Error("not_public");
  const mediaByStop = rows.map(mapServedMediaIdentity);
  const stops = rows.map((row, index) => publicStop({
    ...row,
    description: row.editorial_summary || row.generative_summary,
    imageUrl: mediaByStop[index]?.posterUrl,
  }));
  if (stops.some((stop) => stop === null)) throw new Error("not_public");
  const stopCities = rows.map((row) => clean(row.city, 120));
  const area = stopCities.every((city) => city.length > 0 && city === stopCities[0]) ? stopCities[0] : undefined;
  const mediaIdentity = mediaByStop.find((candidate) => candidate !== null) || null;
  const facts = compact({
    schemaVersion: 1,
    kind: "curated",
    title: clean(names.join(" → "), 160),
    stopCount: rows.length,
    area,
    route: {},
  });
  if (mediaIdentity) facts.media = mediaIdentity;
  const publicDetails = { kind: "curated", stops };
  return {
    facts,
    mediaIdentity,
    publicDetails,
    destinationManifest: { kind: "curated", publicDetails },
  };
};

/**
 * #2587 — THE interim disclosure form for a gated offering's location fact.
 *
 * Seth has not yet ruled between "the venue name alone" and "omit the fact
 * entirely" (#2589 §13 Q-2). Omitting is the fail-closed answer — it cannot be
 * wrong whichever way he rules — so that is what ships in the hotfix.
 *
 * THIS EXPRESSION IS THE WHOLE SWITCH. To adopt the venue-name-only form
 * instead, replace the body of this one function with
 *   clean((row?.theme?.business_event?.location || {}).venueName, max)
 * and nothing else in this file changes. `clean()` already collapses an absent
 * or empty name to "", and `compact()` then drops the key — so even the
 * venue-name variant still fails closed when the name is missing, rather than
 * falling back to the withheld string.
 */
const gatedLocationFact = (_row: RecordLike, _max: number): string => "";

/**
 * #2587 — whether THIS assembly must withhold the offering's location.
 *
 * The verdict is produced by `public.issue_2489_address_withheld` in the
 * database (see `loadAuthoritativeContentShare`) and carried here as a plain
 * boolean. It is never re-derived from `theme` in TypeScript: #2489 exists to
 * make that decision in exactly one place, and #2589 F-12 found the rule had
 * already drifted into three.
 *
 * Fail-closed by construction: anything that is not an explicit `false` — an
 * absent flag, a caller that predates the gate, a shape the database did not
 * produce — withholds.
 */
const withholdsLocation = (assembled: RecordLike): boolean => assembled.addressWithheld !== false;

export function mapAuthoritativeShareFacts(kind: ContentShareKind, assembled: RecordLike) {
  const row = assembled.row || {};
  const withheld = withholdsLocation(assembled);
  const brand = Array.isArray(row.brands) ? row.brands[0] : row.brands || assembled.brand || {};
  const date = assembled.date || {};
  const schedule = localSchedule(date.start_at, row.timezone || date.timezone);
  const eligibleTickets = (assembled.eligibleTickets || assembled.tickets || []) as RecordLike[];
  const displayCents = (ticket: RecordLike) => ticket.is_free === true ? 0
    : Number.isSafeInteger(ticket.all_in_cents) && ticket.all_in_cents >= 0 ? ticket.all_in_cents : undefined;
  const lowestTicket = [...eligibleTickets].filter((ticket) => Number.isSafeInteger(displayCents(ticket)) && displayCents(ticket) >= 0)
    .sort((a, b) => Number(displayCents(a)) - Number(displayCents(b)))[0];
  const lowestCents=lowestTicket?displayCents(lowestTicket):undefined;
  const price = lowestTicket ? money(lowestCents, lowestTicket.is_free === true ? (lowestTicket.display_currency || lowestTicket.currency) : lowestTicket.display_currency, lowestCents === 0 ? "Free" : "From") : undefined;
  const routeBase = compact({ kind, brandSlug: clean(brand.slug, 160), eventSlug: clean(row.slug, 160) });
  let facts: RecordLike;
  let destination: RecordLike;

  switch (kind) {
    case "place":
      facts = compact({
        schemaVersion: 1, kind, title: clean(row.name),
        category: clean(row.primary_type_display_name || row.primary_type, 80),
        area: clean(row.city, 120),
        rating: Number.isFinite(row.rating) && row.rating >= 0 && row.rating <= 5 ? row.rating : undefined,
        priceLevel: cleanPriceLevel(row.price_level), description: clean(row.editorial_summary || row.generative_summary, 600),
        hours: normalizeServedHours(row.opening_hours),
        timezone: clean(row.timezone || (Number.isInteger(row.utc_offset_minutes) ? `UTC_OFFSET:${row.utc_offset_minutes}` : ""), 80),
        route: { placeId: clean(row.google_place_id, 256) },
      });
      destination = { kind, placeId: clean(row.google_place_id, 256) };
      break;
    case "curated": {
      const card = row.card_data && typeof row.card_data === "object" && !Array.isArray(row.card_data) ? row.card_data : {};
      const stops = Array.isArray(card.stops) ? card.stops : [];
      facts = compact({
        schemaVersion: 1, kind, title: clean(row.title || card.title || card.name),
        stopCount: stops.length, area: clean(card.neighborhood || card.city || card.location, 120),
        duration: clean(card.duration, 80), estimate: clean(card.estimate || card.estimatedCost || card.priceRange || card.price_range, 80),
        description: clean(card.description || card.fullDescription, 600),
        route: {},
      });
      destination = { kind };
      break;
    }
    case "event":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.title), ...schedule,
        venue: withheld ? gatedLocationFact(row, 160) : clean(row.location_text, 160), price,
        availability: clean(assembled.availability, 80), status: status(row, assembled), timezone: clean(row.timezone, 80), description: clean(row.description, 600),
        route: { eventSlug: clean(row.slug, 160) } });
      destination = { ...routeBase, webPath: `/e/${clean(brand.slug, 160)}/${clean(row.slug, 160)}` };
      break;
    case "rsvp_event":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.title), ...schedule,
        venue: withheld ? gatedLocationFact(row, 160) : clean(row.location_text, 160),
        availability: clean(assembled.availability, 80), status: status(row, assembled), timezone: clean(row.timezone, 80), description: clean(row.description, 600),
        route: { eventSlug: clean(row.slug, 160) } });
      destination = { ...routeBase, webPath: `/e/${clean(brand.slug, 160)}/${clean(row.slug, 160)}` };
      break;
    case "trip":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.title),
        destination: clean(row.destination_text || (withheld ? gatedLocationFact(row, 160) : row.location_text), 160),
        dateRange: clean(assembled.dateRange, 120), duration: clean(assembled.duration, 80), startingPrice: price,
        status: status(row, assembled), timezone: clean(row.timezone, 80), description: clean(row.description, 600),
        route: { eventSlug: clean(row.slug, 160) } });
      destination = { ...routeBase, webPath: `/t/${clean(brand.slug, 160)}/${clean(row.slug, 160)}` };
      break;
    case "experience":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.title),
        area: withheld ? gatedLocationFact(row, 120) : clean(row.location_text, 120),
        nextDate: [schedule.localDate, schedule.localTime].filter(Boolean).join(" at "), duration: clean(assembled.duration, 80), price,
        availability: clean(assembled.availability, 80), status: status(row, assembled), timezone: clean(row.timezone, 80), description: clean(row.description, 600),
        route: { eventSlug: clean(row.slug, 160) } });
      destination = { ...routeBase, webPath: `/exp/${clean(brand.slug, 160)}/${clean(row.slug, 160)}` };
      break;
    case "venue":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.name), category: clean(row.venue_category, 80),
        area: clean(row.city, 120), nextPublicOffering: clean(assembled.nextPublicOffering, 160),
        timezone: clean(row.iana_timezone, 80), hours: normalizeServedHours(row.hours), description: clean(row.pitch, 600),
        route: { brandSlug: clean(row.brand_slug, 160), venueSlug: clean(row.slug, 160) } });
      destination = { kind, brandSlug: clean(row.brand_slug, 160), venueSlug: clean(row.slug, 160), webPath: `/b/${clean(row.brand_slug, 160)}/v/${clean(row.slug, 160)}` };
      break;
    case "brand":
      facts = compact({ schemaVersion: 1, kind, title: clean(row.name), category: clean(row.venue_category, 80), area: clean(row.city, 120),
        upcomingPublicOfferingCount: assembled.upcomingCount > 0 ? assembled.upcomingCount : undefined,
        description: clean(row.description, 600), route: { brandSlug: clean(row.slug, 160) } });
      destination = { kind, brandSlug: clean(row.slug, 160), webPath: `/b/${clean(row.slug, 160)}` };
      break;
  }

  if (!facts.title) throw new Error("not_found");
  const mediaIdentity = mapServedMediaIdentity(row);
  if (mediaIdentity) facts.media = mediaIdentity;
  const publicDetails = publicDetailsFor(kind, row, assembled);
  return { facts, destinationManifest: { ...destination, publicDetails }, publicDetails, mediaIdentity };
}

const eventTypeFor = (kind: ContentShareKind): string | null => ({
  event: "event", rsvp_event: "rsvp", trip: "trip", experience: "experience",
} as Record<string, string>)[kind] || null;

const relevantDatesAt = (dates: RecordLike[], nowMs = Date.now()): RecordLike[] => {
  const valid = dates.filter((date) => typeof date?.start_at === "string" && Number.isFinite(Date.parse(date.start_at)))
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const future = valid.filter((date) => Date.parse(typeof date.end_at === "string" ? date.end_at : date.start_at) >= nowMs);
  return future.length ? future : valid.slice(-1);
};

export const ticketTruthAt = (tickets: RecordLike[], remainingRows: RecordLike[], nowMs = Date.now()) => {
  const remaining = new Map(remainingRows.map((row) => [String(row.ticket_type_id), row.remaining]));
  const authored = tickets.filter((ticket) => ticket.is_hidden !== true && ticket.is_disabled !== true && ticket.available_online !== false);
  const onSale = authored.filter((ticket) => {
    const starts = typeof ticket.sale_start_at === "string" ? Date.parse(ticket.sale_start_at) : NaN;
    const ends = typeof ticket.sale_end_at === "string" ? Date.parse(ticket.sale_end_at) : NaN;
    return (!Number.isFinite(starts) || starts <= nowMs) && (!Number.isFinite(ends) || ends > nowMs);
  });
  const finiteRemaining = (ticket: RecordLike): number | null => {
    if (ticket.is_unlimited === true) return null;
    const value = remaining.get(String(ticket.id));
    return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
  };
  // Unknown remaining capacity must fail open for purchase eligibility. It may
  // never be converted into either a false sold-out state or a finite claim.
  const eligibleTickets = onSale.filter((ticket) => finiteRemaining(ticket) !== 0);
  const eligibleRemaining = eligibleTickets.map(finiteRemaining);
  const finiteAvailability = eligibleRemaining.length > 0 && eligibleRemaining.every((value) => value !== null)
    ? (eligibleRemaining as number[]).reduce((sum, value) => sum + value, 0) : null;
  return {
    eligibleTickets,
    soldOut: onSale.length > 0 && onSale.every((ticket) => finiteRemaining(ticket) === 0),
    availability: finiteAvailability !== null ? `${finiteAvailability} left` : undefined,
  };
};

export async function loadAuthoritativeContentShare(
  db: QueryClient, userId: string, kind: ContentShareKind, identity: RecordLike,
) {
  const sourceScope = clean(identity.sourceScope, 20);
  const sourceRecordId = sourceId(identity, "sourceRecordId");
  const dropped: string[] = [];
  // #4832 A7(c): a saved place card's place_pool read runs alongside the
  // ownership/membership checks. Its result is used only after they pass.
  const placeQuery = () => {
    const poolId = sourceId(identity, "placePoolId");
    const googleId = sourceId(identity, "googlePlaceId");
    const query = db.from("place_pool").select(PLACE_POOL_SHARE_SELECT).limit(1);
    return (poolId ? query.eq("id", poolId) : query.eq("google_place_id", googleId)).maybeSingle();
  };
  const placePrefetch: Promise<RecordLike> | null = kind === "place" && sourceRecordId
    && (sourceId(identity, "placePoolId") || sourceId(identity, "googlePlaceId"))
    ? Promise.resolve(placeQuery()).catch(() => ({ data: null, error: new Error("db_error") }))
    : null;
  let sourceCardRow: RecordLike | null = null;
  if (sourceRecordId && sourceScope === "solo") {
    const result = await db.from("saved_card").select("id,profile_id,experience_id,title,category,image_url,card_data").eq("id", sourceRecordId).eq("profile_id", userId).maybeSingle();
    if (result.error) throw new Error("db_error");
    if (!result.data) throw new Error("gone");
    sourceCardRow = result.data;
  } else if (sourceRecordId && sourceScope === "collaboration") {
    const result = await db.from("board_saved_cards").select("id,session_id,experience_id,saved_experience_id,card_data").eq("id", sourceRecordId).maybeSingle();
    if (result.error) throw new Error("db_error");
    if (!result.data) throw new Error("gone");
    const membership = await db.from("session_participants").select("id").eq("session_id", result.data.session_id).eq("user_id", userId).eq("has_accepted", true).maybeSingle();
    if (membership.error) throw new Error("db_error");
    if (!membership.data) throw new Error("gone");
    sourceCardRow = result.data;
  } else if (sourceRecordId || sourceScope) throw new Error("validation");
  if (sourceCardRow && (kind === "place" || kind === "curated")) assertNativeSourceIdentity(kind, sourceCardRow);

  if (kind === "place") {
    const poolId = sourceId(identity, "placePoolId");
    const googleId = sourceId(identity, "googlePlaceId");
    if (!poolId && !googleId) throw new Error("validation");
    const { data: rawRow, error } = await (placePrefetch ?? placeQuery());
    if (error) throw new Error("db_error");
    if (!rawRow) throw new Error("gone");
    if (!isPlaceShareServable(rawRow)) throw new Error("not_public");
    if (sourceCardRow) {
      assertNativeSourceIdentity("place", sourceCardRow, rawRow);
    }
    const row = normaliseInto(rawRow, dropped);
    let savedCard: RecordLike | null = null;
    if (sourceCardRow) {
      const rawCard = sourceCardRow.card_data && typeof sourceCardRow.card_data === "object" && !Array.isArray(sourceCardRow.card_data)
        ? sourceCardRow.card_data : {};
      const softened = normaliseSavedPlaceCardForShare(rawCard);
      for (const field of softened.dropped) if (!dropped.includes(field)) dropped.push(field);
      savedCard = softened.card;
    }
    const nativeSnapshot = buildNativeSnapshotWithinSize("place", sourceCardRow
      ? { ...row, ...(savedCard || {}), id: sourceCardRow.card_data?.id || row.id }
      : row);
    return { ...mapAuthoritativeShareFacts(kind, { row }), nativeSnapshot, nativePreview: nativePreview(nativeSnapshot),
      sourceKey: sourceCardRow ? `place:${sourceScope}:${sourceRecordId}` : `place:${row.id}`,
      sourceReference: sourceCardRow ? { sourceScope, sourceRecordId, placePoolId: row.id } : { placePoolId: row.id },
      normalisedDrops: dropped };
  }

  if (kind === "curated") {
    const stopPlaceIds = curatedCompositionIds(identity);
    if (stopPlaceIds) {
      const { data, error } = await db.from("place_pool").select(PLACE_POOL_SHARE_SELECT).in("google_place_id", stopPlaceIds);
      if (error) throw new Error("db_error");
      const rows = Array.isArray(data) ? data : [];
      const rowsByGoogleId = new Map<string, RecordLike>();
      for (const row of rows) {
        const googlePlaceId = clean(row?.google_place_id, 256);
        if (!googlePlaceId || rowsByGoogleId.has(googlePlaceId)) throw new Error("gone");
        rowsByGoogleId.set(googlePlaceId, row);
      }
      const orderedRows = stopPlaceIds.map((googlePlaceId) => rowsByGoogleId.get(googlePlaceId));
      if (orderedRows.some((row) => !row)) throw new Error("gone");
      if (orderedRows.some((row) => !isPlaceShareServable(row))) throw new Error("not_public");
      const canonicalIds = JSON.stringify(stopPlaceIds);
      const compositionId = `curated-composition:${await sha256Hex(canonicalIds)}`;
      const cleanRows = (orderedRows as RecordLike[]).map((row) => normaliseInto(row, dropped));
      const mapped = mapCuratedComposition(cleanRows);
      const nativeSnapshot = buildNativeSnapshotWithinSize("curated", { card_data: {
        id: compositionId, title: mapped.facts.title, category: "Curated plan", image: mapped.mediaIdentity?.posterUrl,
        stops: cleanRows.map((stop,index) => nativeCuratedStopFromPlaceRow(stop,index,cleanRows.length)),
      } });
      return {
        ...mapped, nativeSnapshot, nativePreview: nativePreview(nativeSnapshot),
        sourceKey: compositionId,
        sourceReference: { stopPlaceIds },
        normalisedDrops: dropped,
      };
    }

    if (sourceCardRow) {
      const rehydratedSourceCardRow=await loadRehydratedSavedCuratedCard(db,sourceCardRow,dropped);
      const nativeSnapshot = buildNativeSnapshotWithinSize("curated", rehydratedSourceCardRow);
      return { ...mapAuthoritativeShareFacts(kind, { row: sourceCardRow }), nativeSnapshot, nativePreview: nativePreview(nativeSnapshot),
        sourceKey: `curated:${sourceScope}:${sourceRecordId}`, sourceReference: { sourceScope, sourceRecordId },
        normalisedDrops: dropped };
    }
    const id = sourceId(identity, "savedCardId");
    const legacyKeys = Object.keys(identity);
    const legacyKeysAreReadCompatible = legacyKeys.every((key) => ["savedCardId", "placePoolId", "googlePlaceId"].includes(key));
    if (!legacyKeysAreReadCompatible || !id || identity.savedCardId !== id) throw new Error("validation");
    const { data: row, error } = await db.from("saved_card").select("id,profile_id,experience_id,title,category,image_url,card_data").eq("id", id).eq("profile_id", userId).maybeSingle();
    if (error) throw new Error("db_error");
    if (!row) throw new Error("gone");
    const legacyCard = row.card_data && typeof row.card_data === "object" && !Array.isArray(row.card_data) ? row.card_data : {};
    if (!(legacyCard.cardType === "curated" || (Array.isArray(legacyCard.stops) && legacyCard.stops.length > 0))) throw new Error("validation");
    const rehydratedLegacyRow=await loadRehydratedSavedCuratedCard(db,row,dropped);
    const nativeSnapshot = buildNativeSnapshotWithinSize("curated", rehydratedLegacyRow);
    return { ...mapAuthoritativeShareFacts(kind, { row }), nativeSnapshot, nativePreview: nativePreview(nativeSnapshot),
      sourceKey: `curated:${row.id}`, sourceReference: { savedCardId: row.id }, normalisedDrops: dropped };
  }

  const expectedType = eventTypeFor(kind);
  if (expectedType) {
    const id = sourceId(identity, "eventId");
    const eventSlug = sourceId(identity, "eventSlug");
    const brandSlug = sourceId(identity, "brandSlug");
    if (!id && (!eventSlug || !brandSlug)) throw new Error("validation");
    // issue #2587 — `theme` is selected for ONE reason: it is the argument to the
    // shared address-privacy predicate below. Nothing in this module reads a key
    // out of it, and nothing may start to.
    let query = db.from("events").select("id,title,description,slug,location_text,theme,status,visibility,published_at,deleted_at,timezone,event_type,destination_text,cover_media_url,cover_media_type,cover_media_poster_url,cover_media_alt,cover_media_gallery,is_multi_date,rsvp_capacity,rsvp_waitlist_enabled,rsvp_approval_mode,bookings_closed,booking_deadline,brands!inner(name,slug,deleted_at)")
      .eq("event_type", expectedType).limit(1);
    query = id ? query.eq("id", id) : query.eq("slug", eventSlug).eq("brands.slug", brandSlug);
    const { data: row, error: rowError } = await query.maybeSingle();
    if (rowError) throw new Error("db_error");
    if (!row || row.deleted_at || (Array.isArray(row.brands) ? row.brands[0]?.deleted_at : row.brands?.deleted_at)) throw new Error("gone");
    // Exact-link content sharing follows the same visibility contract as the
    // exact buyer-page reader: `hidden` is the stored form of Unlisted, so it
    // is shareable by this complete event identity without becoming eligible
    // for any discovery/list query. Private and draft rows still fail closed.
    if ((!["public", "discover"].includes(row.visibility) && row.visibility !== "hidden") || !row.published_at || !["scheduled", "live", "ended", "cancelled"].includes(row.status)) throw new Error("not_public");
    const [datesResult, ticketsResult, remainingResult, allInResult, rsvpResult, addressWithheldResult] = await Promise.all([
      db.from("event_dates").select("start_at,end_at,timezone,is_master").eq("event_id", row.id).order("start_at", { ascending: true }),
      db.from("ticket_types").select("id,price_cents,currency,is_free,is_hidden,is_disabled,available_online,is_unlimited,sale_start_at,sale_end_at,display_order").eq("event_id", row.id).is("deleted_at", null).order("display_order", { ascending: true }),
      // issue #2117 §4.5 — repointed to the privileged siblings. This share
      // preview admits THREE visibility states where the public readers'
      // 'direct' audience admits two, so the narrowed public readers would
      // silently strip pricing and inventory from this released surface for
      // the extra state. The siblings preserve the pre-#2117 behaviour
      // verbatim and are service_role-only.
      db.rpc("pg_privileged_ticket_types_remaining", { p_event_id: row.id }),
      db.rpc("pg_privileged_event_tier_allin", { p_event_id: row.id }),
      expectedType === "rsvp"
        ? db.from("event_rsvps").select("id,plus_count").eq("event_id", row.id).eq("rsvp_status", "going").eq("approval_status", "approved")
        : Promise.resolve({ data: [], error: null }),
      // ===================================================================
      // issue #2587 — THE address-privacy gate for the share path.
      //
      // Read this before touching it. This function is a SERVICE-ROLE path
      // that selects from the BASE relation `public.events`, not from any of
      // the derived read models #2489 phase 1 gated. Two consequences follow,
      // and both were measured live on 2026-08-25:
      //
      //   1. Row-level policy does not constrain it. #2489 phase 2 revokes the
      //      base relation from the unauthenticated role; a service-role
      //      client is unaffected by that revoke. So phase 2 landing does NOT
      //      make this call redundant — it stays the only control that reaches
      //      this path. Do not delete it as "already covered".
      //   2. What it captures FREEZES. The mint RPC writes an immutable
      //      content-share version row, and the rendered card is served with a
      //      one-year immutable cache header. A gate applied a day late does
      //      not reach what was already captured.
      //
      // The verdict comes from the deployed predicate, never from a TypeScript
      // reading of the flag. #2589 F-12 found the rule had already been
      // re-implemented in three places that disagreed; one authority is the
      // entire point. `issue_2489_address_withheld` is IMMUTABLE, PARALLEL
      // SAFE and TOTAL — it cannot raise, and it fails closed on a NULL theme,
      // an absent key and any non-boolean value.
      // ===================================================================
      db.rpc("issue_2489_address_withheld", { p_theme: row.theme ?? null }),
    ]);
    if (datesResult.error || ticketsResult.error || remainingResult.error || allInResult.error || rsvpResult.error) throw new Error("db_error");
    // Fail-closed AND loud: a gate that silently degrades to "disclose" on a
    // transport error is not a gate. `db_error` is what every other read in
    // this function raises, and the caller already maps it to a retryable 503.
    if (addressWithheldResult?.error) throw new Error("db_error");
    const addressWithheld = addressWithheldResult?.data === false ? false : true;
    const dates = datesResult.data || [];
    const allInById=new Map<string,RecordLike>((allInResult.data||[]).map((item:RecordLike)=>[String(item.ticket_type_id),item] as [string,RecordLike]));
    const tickets = (ticketsResult.data || []).map((ticket:RecordLike)=>{
      const canonical=allInById.get(String(ticket.id));
      const canonicalAllIn=canonical?.all_in_cents;
      return {...ticket,
        all_in_cents:Number.isSafeInteger(canonicalAllIn)&&Number(canonicalAllIn)>=0?canonicalAllIn:undefined,
        display_currency:/^[A-Za-z]{3}$/.test(clean(canonical?.currency,3))?clean(canonical?.currency,3):undefined};
    });
    const relevantDates = relevantDatesAt(dates); const firstDate = relevantDates[0]; const lastDate = relevantDates[relevantDates.length - 1];
    const firstSchedule = localSchedule(firstDate?.start_at, row.timezone || firstDate?.timezone);
    const lastSchedule = localSchedule(lastDate?.start_at, row.timezone || lastDate?.timezone);
    const ticketTruth = ticketTruthAt(tickets, remainingResult.data || []);
    const rsvpGoing = (rsvpResult.data || []).reduce((sum: number, item: RecordLike) => sum + 1 + (Number.isInteger(item.plus_count) ? item.plus_count : 0), 0);
    const rsvpFull = expectedType === "rsvp" && Number.isInteger(row.rsvp_capacity) && rsvpGoing >= row.rsvp_capacity;
    const assembled = { row, date: firstDate, tickets, relevantDates, addressWithheld, ...ticketTruth,
      rsvpClosed: rsvpFull && row.rsvp_waitlist_enabled !== true && row.rsvp_approval_mode !== "manual",
      availability: expectedType === "rsvp" && rsvpFull && row.rsvp_waitlist_enabled === true ? "Waitlist available" : ticketTruth.availability,
      actionEligible: Boolean(firstDate) && !(expectedType === "trip" && (row.bookings_closed === true
        || (typeof row.booking_deadline === "string" && Date.parse(row.booking_deadline) <= Date.now()))) && (expectedType === "rsvp"
        ? !(rsvpFull && row.rsvp_waitlist_enabled !== true && row.rsvp_approval_mode !== "manual")
        : ticketTruth.eligibleTickets.length > 0),
      dateRange: [firstSchedule.localDate, lastSchedule.localDate !== firstSchedule.localDate ? lastSchedule.localDate : ""].filter(Boolean).join(" – "),
      duration: durationLabel(firstDate?.start_at, firstDate?.end_at) };
    return { ...mapAuthoritativeShareFacts(kind, assembled), sourceKey: `${kind}:${row.id}`, sourceReference: { eventId: row.id } };
  }

  if (kind === "venue") {
    const venueId = sourceId(identity, "venueId"); const brandSlug = sourceId(identity, "brandSlug"); const venueSlug = sourceId(identity, "venueSlug");
    if (!venueId && (!brandSlug || !venueSlug)) throw new Error("validation");
    let query = db.from("venue_public_view").select("id,brand_slug,slug,name,city,venue_category,pitch,cover_media_url,cover_media_type,cover_media_poster_url,pool_photo_urls,hours,iana_timezone");
    query = venueId ? query.eq("id", venueId) : query.eq("brand_slug", brandSlug).eq("slug", venueSlug);
    const { data: row, error } = await query.maybeSingle();
    if (error) throw new Error("db_error");
    if (!row) throw new Error("not_public");
    return { ...mapAuthoritativeShareFacts(kind, { row }), sourceKey: `venue:${row.id}`, sourceReference: { venueId: row.id, brandSlug: row.brand_slug, venueSlug: row.slug } };
  }

  const brandId = sourceId(identity, "brandId"); const brandSlug = sourceId(identity, "brandSlug");
  if (!brandId && !brandSlug) throw new Error("validation");
  let brandQuery = db.from("brands").select("id,name,slug,description,cover_media_url,cover_media_type,cover_media_poster_url,profile_photo_url,venue_category,city,deleted_at");
  brandQuery = brandId ? brandQuery.eq("id", brandId) : brandQuery.eq("slug", brandSlug);
  const { data: row, error: rowError } = await brandQuery.maybeSingle();
  if (rowError) throw new Error("db_error");
  if (!row || row.deleted_at) throw new Error("gone");
  // issue #3281 — Upcoming list uses next occurrence, not the (possibly past) master.
  // Filter on next_end_at so an in-progress night (start < now < end) stays listed.
  const { data: offerings, error: offeringsError } = await db.from("business_public_events_view").select("title,event_type,brand_slug,slug,master_start_at,next_start_at,next_end_at,schedule_line").eq("brand_slug", row.slug).gte("next_end_at", new Date().toISOString()).order("next_start_at", { ascending: true }).limit(8);
  if (offeringsError) throw new Error("db_error");
  const { count, error: countError } = await db.from("events").select("id", { count: "exact", head: true }).eq("brand_id", row.id)
    .in("visibility", ["public", "discover"]).not("published_at", "is", null).is("deleted_at", null).in("status", ["scheduled", "live"]);
  if (countError) throw new Error("db_error");
  return { ...mapAuthoritativeShareFacts("brand", { row, upcomingCount: count || 0, offerings: offerings || [] }), sourceKey: `brand:${row.id}`, sourceReference: { brandId: row.id, brandSlug: row.slug } };
}
