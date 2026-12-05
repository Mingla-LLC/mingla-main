/**
 * #2829 AD-1 — the v2 publication artifact (`sites-v2`) and its validator.
 *
 * One renderer draws every design from this artifact. Everything a published
 * page shows is frozen here at publish: the design and version, the resolved
 * tokens (explicit hex only — the runtime derives no colour), the font slots
 * and their self-hosted files, the page tree with each block's layout, the
 * navigation, footer, redirects and media manifest.
 *
 * `assertArtifactV2` refuses unknown keys anywhere, markup in any text, any
 * unsafe link, a block variant its design does not draw, and anything over the
 * limits below. A refused artifact never goes live; the last good one stays.
 */
import { assertNoSampleContent } from "./planPreview.ts";
import { assertSiteBlock, BLOCK_CATALOG, type SiteBlock } from "./blocks.ts";
import { designFor, FOOTER_VARIANTS, HEADER_VARIANTS, type DesignKey, type FooterVariant, type HeaderVariant, type ResolvedDesignOptions } from "./designs.ts";
import {
  assertFontAssets,
  assertFontFallbacks,
  assertFontSlots,
  type FontAsset,
  type FontFallback,
  type FontSlots,
} from "./fontSlots.ts";
import {
  MAX_BLOCKS_PER_PAGE,
  MAX_NAV_CHILDREN,
  MAX_NAV_ITEMS,
  MAX_NAV_LABEL_LENGTH,
  MAX_PAGES_PER_SITE,
  MAX_REDIRECTS,
} from "./limits.ts";
import {
  findPathCollisions,
  isCollectionKind,
  isPagePath,
  isRedirectRules,
  isSiteRoutes,
  PAGE_KINDS,
  type CollectionKind,
  type PageKind,
  type RedirectRule,
  type SiteRoutes,
} from "./routes.ts";
import {
  boundedText,
  CANONICAL_ORIGIN_RE,
  DIGEST_RE,
  hasOnlyKeys,
  isCanonicalMinglaHref,
  isIanaTimeZone,
  isMinglaActionHref,
  isSafeHref,
  type MinglaActionScope,
  plainObject,
  UUID_RE,
} from "./safety.ts";
import { assertResolvedTokens, type ResolvedTokens } from "./tokens.ts";
import { assertOfferingsSnapshot, isOfferingCoverPath, MAX_SNAPSHOT_OFFERINGS, type SiteOffering } from "./offerings.ts";
import { assertSiteCollections, collectionDetailSlugs, type SiteCollections } from "./collections.ts";
import {
  assertStreamVideoRef,
  isFileVideoIntegrity,
  MAX_STREAM_VIDEOS_PER_ARTIFACT,
  type StreamVideoRef,
} from "./video.ts";

export const V2_RENDERER_KEY = "sites-v2" as const;
export const V2_SCHEMA_VERSION = 2 as const;
export const V2_RENDERER_VERSION = 1 as const;
export const MAX_MEDIA_PER_ARTIFACT = 1000;
export const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;

export const MEDIA_VARIANT_NAMES = ["c400", "c768", "w1600"] as const;
export type MediaVariantName = (typeof MEDIA_VARIANT_NAMES)[number];
export type MediaVariant = { name: MediaVariantName; url: string; width: number; height: number; integrity: string; object_key: string };

/*
 * #2829 W7c (A13.1) — an offering cover's renditions, made once at publish by
 * the CMS from the stored cover (sharp, never an image transformation
 * service) and stored content-addressed in Sites storage:
 * `approved/<site>/<uuid-shaped digest prefix>/<source sha-256>/<name>.webp`.
 * Keyed by the cover's path in Mingla's cover storage, so the live feed
 * reuses them for any offering whose cover was processed; a cover new since
 * the last publish has none and is served as stored until the next publish.
 * Served through `/om/<token>/<name>` (the same token rules as the cover),
 * each checked against its own digest. `source_width`/`source_height` are
 * the stored cover's own size.
 */
export type OfferingCoverRendition = { name: MediaVariantName; width: number; height: number; integrity: string; object_key: string };
export type OfferingCoverMedia = { path: string; source_width: number; source_height: number; variants: OfferingCoverRendition[] };
export const OFFERING_MEDIA_KEY_RE = /^approved\/([0-9a-f-]{36})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{64})\/(c400|c768|w1600)\.webp$/;

/** The uuid-shaped folder name for a cover's source digest (its first 32 hex digits). */
export function offeringMediaFolder(sourceDigest: string): string {
  const hex = sourceDigest.slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Where one rendition of a cover lives in Sites storage (content-addressed). */
export function offeringMediaKey(siteId: string, sourceDigest: string, name: MediaVariantName): string {
  return `approved/${siteId}/${offeringMediaFolder(sourceDigest)}/${sourceDigest}/${name}.webp`;
}

export function assertOfferingMedia(value: unknown, siteId: string): asserts value is OfferingCoverMedia[] {
  if (!Array.isArray(value) || value.length > MAX_SNAPSHOT_OFFERINGS) fail("ARTIFACT_MEDIA_MISMATCH");
  const paths = new Set<string>();
  for (const entry of value as unknown[]) {
    if (
      !plainObject(entry) ||
      !hasOnlyKeys(entry, ["path", "source_width", "source_height", "variants"]) ||
      !isOfferingCoverPath(entry.path) || paths.has(entry.path) ||
      !Number.isInteger(entry.source_width) || Number(entry.source_width) < 1 ||
      !Number.isInteger(entry.source_height) || Number(entry.source_height) < 1 ||
      !Array.isArray(entry.variants) || entry.variants.length < 1 || entry.variants.length > MEDIA_VARIANT_NAMES.length
    ) fail("ARTIFACT_MEDIA_MISMATCH");
    paths.add(entry.path as string);
    const names = new Set<string>();
    let sourceDigest: string | null = null;
    for (const variant of entry.variants as unknown[]) {
      const match = plainObject(variant) && typeof variant.object_key === "string" ? OFFERING_MEDIA_KEY_RE.exec(variant.object_key) : null;
      if (
        !plainObject(variant) || !match ||
        !hasOnlyKeys(variant, ["name", "width", "height", "integrity", "object_key"]) ||
        typeof variant.name !== "string" || !(MEDIA_VARIANT_NAMES as readonly string[]).includes(variant.name) ||
        names.has(variant.name) ||
        match[1] !== siteId || match[2] !== offeringMediaFolder(match[3]!) || match[4] !== variant.name ||
        (sourceDigest !== null && match[3] !== sourceDigest) ||
        !Number.isInteger(variant.width) || !Number.isInteger(variant.height) ||
        Number(variant.width) < 1 || Number(variant.height) < 1 ||
        typeof variant.integrity !== "string" || !DIGEST_RE.test(variant.integrity)
      ) fail("ARTIFACT_MEDIA_MISMATCH");
      names.add(variant.name);
      sourceDigest = match[3]!;
    }
  }
}

export type MediaRef = {
  id: string;
  url: string;
  alt: string;
  width: number;
  height: number;
  integrity: string;
  object_key: string;
  /*
   * #2829 W6 (AD-9) — a `file_video` only: its size, its per-1 MiB-chunk
   * SHA-256 digests (so the runtime verifies a byte range by reading only the
   * chunks that cover it) and its length. Never present on a picture.
   */
  bytes?: number;
  chunk_size?: number;
  chunk_digests?: string[];
  duration_ms?: number;
  /*
   * #2829 W7b — a picture's extra renditions for `srcset` (absent on media
   * approved before W7b): 4:3 centre crops 400×300 and 768×576, and the
   * picture 1600 wide. Each is a file of its own, served at its own URL and
   * checked against its own digest.
   */
  variants?: MediaVariant[];
};

export type NavLink = { label: string; href: string };
export type SiteNavigation = {
  items: Array<NavLink & { children?: NavLink[] }>;
  header_cta?: NavLink;
  wordmark?: string;
  /**
   * #4453 §3.3 — the shared header layout. Absent: the design draws its own
   * header (every site published before #4453). Must be one the design offers.
   */
  header_variant?: HeaderVariant;
  /*
   * #4453 milestone 5 (§5.7) — the sticky phone booking bar: below 721 px,
   * after the hero, one Mingla action (the page's hero booking target, else
   * the header button). The title and note are Ari or owner text checked by
   * the claim check; a "from" price only ever comes from the live feed.
   */
  sticky_booking?: boolean;
  sticky_title?: string;
  sticky_note?: string;
};

/** #2829 W7 — the social networks a footer may link (drawn by the runtime, never uploaded). */
export const FOOTER_SOCIAL_NETWORKS = ["instagram", "tiktok", "facebook", "x", "youtube", "linkedin", "threads", "whatsapp"] as const;
export type FooterSocialNetwork = (typeof FOOTER_SOCIAL_NETWORKS)[number];

/**
 * The footer. The first four keys are the restaurant footer (v1); the rest
 * (#2829 W7) are the travel footer: a short tagline set line by line, where
 * the brand is, its email, up to four columns of links, its social accounts
 * and its copyright line ({year} and {site_name} are filled in when drawn).
 * "Powered by Mingla" is not a field: every site shows it (A1.1).
 */
export type SiteFooter = {
  address?: string;
  hours_summary?: string;
  legal_text?: string;
  links?: NavLink[];
  tagline_lines?: string[];
  location?: string;
  email?: string;
  columns?: Array<{ heading: string; links: NavLink[] }>;
  socials?: Array<{ network: FooterSocialNetwork; url: string }>;
  copyright?: string;
  /** #4453 §3.3 — the shared footer layout. Absent: the design's own footer. */
  footer_variant?: FooterVariant;
};

const FOOTER_KEYS = [
  "address", "hours_summary", "legal_text", "links",
  "tagline_lines", "location", "email", "columns", "socials", "copyright", "footer_variant",
] as const;

function navLinkShape(link: unknown): boolean {
  return plainObject(link) && hasOnlyKeys(link, ["label", "href"]) && boundedText(link.label, 80, true) && isSafeHref(link.href);
}

/** #2829 W7 — the footer's shape (unknown keys, markup and unsafe links refused). */
export function footerAccepted(footer: unknown): boolean {
  if (!plainObject(footer) || !hasOnlyKeys(footer, FOOTER_KEYS)) return false;
  const f = footer as Record<string, unknown>;
  if (!boundedText(f.address, 300) || !boundedText(f.hours_summary, 500) || !boundedText(f.legal_text, 500)) return false;
  if (f.links !== undefined && (!Array.isArray(f.links) || f.links.length > 8 || !f.links.every(navLinkShape))) return false;
  if (f.tagline_lines !== undefined && (!Array.isArray(f.tagline_lines) || f.tagline_lines.length > 3 ||
    !f.tagline_lines.every((line) => boundedText(line, 80, true)))) return false;
  if (!boundedText(f.location, 120) || !boundedText(f.copyright, 160)) return false;
  if (f.email !== undefined && !(typeof f.email === "string" && f.email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(f.email))) return false;
  if (f.columns !== undefined && (!Array.isArray(f.columns) || f.columns.length > 4 || !f.columns.every((column) =>
    plainObject(column) && hasOnlyKeys(column, ["heading", "links"]) && boundedText(column.heading, 40, true) &&
    Array.isArray(column.links) && column.links.length <= 8 && column.links.every(navLinkShape)))) return false;
  if (f.socials !== undefined && (!Array.isArray(f.socials) || f.socials.length > 8 || !f.socials.every((social) =>
    plainObject(social) && hasOnlyKeys(social, ["network", "url"]) &&
    (FOOTER_SOCIAL_NETWORKS as readonly unknown[]).includes(social.network) &&
    isSafeHref(social.url) && String(social.url).startsWith("https://")))) return false;
  if (f.footer_variant !== undefined && !(FOOTER_VARIANTS as readonly unknown[]).includes(f.footer_variant)) return false;
  return true;
}

export type PageNode = {
  path: string;
  title: string;
  enabled: boolean;
  kind: PageKind;
  collection?: CollectionKind;
  blocks: SiteBlock[];
  seo?: { title?: string; description?: string; noindex?: true };
  /**
   * #4453 milestone 11 (decision N10) — a page Ari added that the owner has not
   * accepted yet. Only a PREVIEW artifact carries it (the publish leaves the
   * page out), it is always disabled, and the share view drops it with every
   * link to it.
   */
  draft_by_ari?: true;
};

export type CommercialReference = { kind: "offering" | "reservation" | "checkout"; id: string; url: string };

export type ArtifactV2 = {
  artifact_schema_version: typeof V2_SCHEMA_VERSION;
  renderer_key: typeof V2_RENDERER_KEY;
  renderer_version: number;
  site_id: string;
  brand_id: string;
  publication_id: string;
  source_revision_id: string;
  source_digest: string;
  generated_at: string;
  brand: { display_name: string; short_description?: string; logo?: MediaRef };
  /** #4575: `options` is absent on every artifact without options (all published before #4575 and every site that never set one). */
  design: { key: DesignKey; version: number; options?: ResolvedDesignOptions };
  tokens: ResolvedTokens;
  fonts: FontSlots;
  font_assets: FontAsset[];
  font_fallbacks: FontFallback[];
  routes: SiteRoutes;
  language: string;
  timezone?: string;
  pages: PageNode[];
  navigation: SiteNavigation;
  footer: SiteFooter;
  redirects: RedirectRule[];
  /*
   * #2829 W5 — the site's own content: destinations, stories and their
   * categories, confirmed testimonials. Past trips are not here (A1.3): they
   * are ended Mingla trips, read from the feed. Forms are blocks (A4): each
   * contact form and newsletter box carries its own fixed field set.
   */
  collections: SiteCollections;
  /** #2829 W4 — the live feed as it was at publish: the fallback when Core is unreachable. */
  offerings_snapshot: SiteOffering[];
  seo: { title?: string; description?: string; canonical_url: string; social_image?: MediaRef };
  media: MediaRef[];
  /** #2829 W6 — Bunny Stream videos this site plays (absent when it has none). */
  stream_videos?: StreamVideoRef[];
  /** #2829 W7c — renditions of the offering covers frozen at publish (absent when none). */
  offering_media?: OfferingCoverMedia[];
  /**
   * #2829 W9r — how the owner chose to show things (absent when nothing was
   * chosen, so every earlier artifact is unchanged): past Mingla trips hidden
   * from the site (display only, the trip itself is untouched) and the
   * collections the owner put in their own order (else newest first).
   */
  site_display?: SiteDisplay;
  /**
   * #4453 PR 2 (booking lock) — the brand every button on this site must
   * resolve to, frozen at publish from Core's signed values: its Mingla slug
   * and its own contact email and phone. Present on every artifact built
   * after the booking lock; with it, every action field must pass
   * isMinglaActionHref. Absent on earlier artifacts, which keep serving
   * unchanged until their next publish.
   */
  action_scope?: ArtifactActionScope;
  commercial: { references: CommercialReference[] };
};

/**
 * The brand every button must resolve to. `contact_phone` is normalised
 * (normalizeBrandPhone: "+" and digits); `social_handles` are the brand's own
 * profiles (lowercase, no "@"), so a social link must be one of them.
 */
export type ArtifactActionScope = { brand_slug: string; contact_email?: string; contact_phone?: string; social_handles?: string[] };

const ACTION_SCOPE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;

/** Throws ARTIFACT_ACTION_SCOPE_MISMATCH unless `value` is a valid action scope. */
export function assertArtifactActionScope(value: unknown): asserts value is ArtifactActionScope {
  if (
    !plainObject(value) || !hasOnlyKeys(value, ["brand_slug", "contact_email", "contact_phone", "social_handles"]) ||
    typeof value.brand_slug !== "string" || !ACTION_SCOPE_SLUG_RE.test(value.brand_slug) ||
    (value.contact_email !== undefined &&
      !(typeof value.contact_email === "string" && value.contact_email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.contact_email))) ||
    (value.contact_phone !== undefined &&
      !(typeof value.contact_phone === "string" && /^\+?\d{5,20}$/.test(value.contact_phone))) ||
    (value.social_handles !== undefined &&
      !(Array.isArray(value.social_handles) && value.social_handles.length <= 20 &&
        value.social_handles.every((handle) => typeof handle === "string" && /^[a-z0-9._-]{1,100}$/.test(handle))))
  ) fail("ARTIFACT_ACTION_SCOPE_MISMATCH");
}

/**
 * #4453 PR 2 — every address this site answers ("" is Home): its enabled
 * pages and its destination and story pages. A same-site action link must
 * name one of them.
 */
export function siteAnswerPaths(input: {
  pages: ReadonlyArray<{ path: string; enabled: boolean }>;
  routes: SiteRoutes;
  collections: SiteCollections;
}): Set<string> {
  const paths = new Set(input.pages.filter((page) => page.enabled).map((page) => page.path));
  const details = collectionDetailSlugs(input.collections);
  for (const [kind, slugs] of [["destinations", details.destinations], ["stories", details.stories]] as const) {
    const base = input.routes[kind];
    for (const slug of slugs) paths.add(base ? `${base}/${slug}` : slug);
  }
  return paths;
}

/** The scope an artifact's action links are checked against (null when it carries none). */
export function artifactActionScope(
  artifact: Pick<ArtifactV2, "action_scope" | "pages" | "routes" | "collections" | "offerings_snapshot" | "commercial"> &
    Partial<Pick<ArtifactV2, "media" | "seo">>,
  /**
   * Fail closed: with no `action_scope`, return a scope with NO brand, so
   * every link that needs the brand is refused (`brand_unknown`). Used at
   * publish when Core couldn't name the brand; never by the runtime, which
   * keeps serving earlier artifacts unchanged.
   */
  options: { failClosed?: boolean; identityUnchecked?: boolean } = {},
): MinglaActionScope | null {
  const scope = artifact.action_scope;
  if (!scope && !options.failClosed) return null;
  const events = new Set<string>();
  for (const offering of artifact.offerings_snapshot) if (offering.kind === "event") events.add(offering.id.toLowerCase());
  for (const reference of artifact.commercial.references) {
    if (reference.kind === "checkout" || reference.kind === "offering") events.add(reference.id.toLowerCase());
  }
  let siteHost: string | null = null;
  try {
    siteHost = artifact.seo?.canonical_url ? new URL(artifact.seo.canonical_url).hostname : null;
  } catch {
    siteHost = null;
  }
  return {
    brandSlug: scope?.brand_slug ?? null,
    sitePaths: siteAnswerPaths(artifact),
    contactEmail: scope?.contact_email ?? null,
    contactPhone: scope?.contact_phone ?? null,
    checkoutEventIds: events,
    socialHandles: scope?.social_handles?.length ? new Set(scope.social_handles) : null,
    mediaIds: new Set((artifact.media ?? []).map((item) => item.id.toLowerCase())),
    siteHosts: siteHost ? new Set([siteHost]) : new Set(),
    // Only meaningful with no brand: an older Core that sends no identity.
    identityUnchecked: !scope && options.identityUnchecked === true,
  };
}

export const MANUAL_ORDER_COLLECTIONS = ["stories", "testimonials"] as const;
export type ManualOrderCollection = (typeof MANUAL_ORDER_COLLECTIONS)[number];
export const MAX_HIDDEN_OFFERINGS = 500;
export type SiteDisplay = {
  hidden_offering_ids?: string[];
  manual_order?: ManualOrderCollection[];
  /**
   * #2829 W9r — sha-256 (hex) of the site settings this version was built
   * from, without the past-trip visibility list, so "what changed since you
   * last published" can tell a design change from hiding a trip.
   */
  settings_digest?: string;
};

/** Throws ARTIFACT_DISPLAY_MISMATCH unless `value` is a valid, non-empty SiteDisplay. */
export function assertSiteDisplay(value: unknown): asserts value is SiteDisplay {
  if (!plainObject(value) || !hasOnlyKeys(value, ["hidden_offering_ids", "manual_order", "settings_digest"]) || Object.keys(value).length === 0) {
    fail("ARTIFACT_DISPLAY_MISMATCH");
  }
  const digest = (value as Record<string, unknown>).settings_digest;
  if (digest !== undefined && (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))) fail("ARTIFACT_DISPLAY_MISMATCH");
  const hidden = (value as Record<string, unknown>).hidden_offering_ids;
  if (hidden !== undefined) {
    if (!Array.isArray(hidden) || hidden.length === 0 || hidden.length > MAX_HIDDEN_OFFERINGS ||
      hidden.some((id) => typeof id !== "string" || !UUID_RE.test(id) || id !== id.toLowerCase()) ||
      new Set(hidden).size !== hidden.length) fail("ARTIFACT_DISPLAY_MISMATCH");
  }
  const manual = (value as Record<string, unknown>).manual_order;
  if (manual !== undefined) {
    if (!Array.isArray(manual) || manual.length === 0 ||
      manual.some((key) => !(MANUAL_ORDER_COLLECTIONS as readonly unknown[]).includes(key)) ||
      new Set(manual).size !== manual.length) fail("ARTIFACT_DISPLAY_MISMATCH");
  }
}

/** Hidden past offerings of a published site (empty when none). */
export function hiddenOfferingIds(artifact: { site_display?: SiteDisplay }): ReadonlySet<string> {
  return new Set(artifact.site_display?.hidden_offering_ids ?? []);
}

/** Did the owner put this collection in their own order? */
export function isManuallyOrdered(artifact: { site_display?: SiteDisplay }, collection: ManualOrderCollection): boolean {
  return artifact.site_display?.manual_order?.includes(collection) === true;
}

const TOP_KEYS = [
  "artifact_schema_version", "renderer_key", "renderer_version", "site_id", "brand_id",
  "publication_id", "source_revision_id", "source_digest", "generated_at", "brand", "design",
  "tokens", "fonts", "font_assets", "font_fallbacks", "routes", "language", "timezone", "pages",
  "navigation", "footer", "redirects", "collections", "offerings_snapshot", "seo",
  "media", "stream_videos", "offering_media", "site_display", "action_scope", "commercial",
] as const;
const REQUIRED_TOP = TOP_KEYS.filter((key) =>
  key !== "timezone" && key !== "stream_videos" && key !== "offering_media" && key !== "site_display" &&
  key !== "action_scope"
);

function fail(code: string): never {
  throw new Error(code);
}

/**
 * #4607 — the contract code an artifact refusal names, for a log line or the
 * owner's own preview: the code before any `:field` detail (never content),
 * or null when the error is not a contract refusal.
 */
export function artifactRefusalCode(error: unknown): string | null {
  const head = error instanceof Error ? error.message.split(":")[0]! : "";
  return /^ARTIFACT_[A-Z_]+$/.test(head) ? head : null;
}

/** #4607 — what an owner is told when their draft preview is refused, for that code. */
export function artifactRefusalReason(code: string | null): string {
  switch (code) {
    case "ARTIFACT_VARIANT_MISMATCH":
    case "ARTIFACT_BLOCK_TYPE_MISMATCH":
      return "One section uses a layout this design doesn't have.";
    case "ARTIFACT_HOME_EMPTY":
    case "ARTIFACT_HOME_MISSING":
      return "The home page has no section this design can show.";
    case "ARTIFACT_MEDIA_MISMATCH":
      return "A photo or video on a page isn't ready to show.";
    case "ARTIFACT_NAVIGATION_MISMATCH":
    case "ARTIFACT_FOOTER_MISMATCH":
      return "The menu or footer links to something that isn't on the site.";
    case "ARTIFACT_TOO_LARGE":
      return "The draft is too large to show.";
    default:
      return "Something in the draft can't be shown in this design.";
  }
}

/** v2 media: same record rules as v1, but URLs are always relative to the site. */
export function assertMediaRef(value: unknown, siteId: string): asserts value is MediaRef {
  if (
    !plainObject(value) ||
    !hasOnlyKeys(value, ["id", "url", "alt", "width", "height", "integrity", "object_key", "bytes", "chunk_size", "chunk_digests", "duration_ms", "variants"]) ||
    typeof value.id !== "string" || !UUID_RE.test(value.id) ||
    typeof value.url !== "string" || !value.url.startsWith(`/media/${value.id}/`) ||
    !boundedText(value.alt, 240) ||
    !Number.isInteger(value.width) || !Number.isInteger(value.height) ||
    typeof value.integrity !== "string" || !DIGEST_RE.test(value.integrity) ||
    typeof value.object_key !== "string" || !value.object_key.startsWith(`approved/${siteId}/${value.id}/`)
  ) fail("ARTIFACT_MEDIA_MISMATCH");
  const isVideo = value.object_key.endsWith(".mp4");
  if (isVideo) {
    // #2829 W6 — a v2 video always carries its chunk digests (Range serving
    // verifies chunks, never the whole file per request).
    if (!value.url.endsWith("/video.mp4") || value.width !== 0 || value.height !== 0 || !isFileVideoIntegrity(value)) {
      fail("ARTIFACT_MEDIA_MISMATCH");
    }
    return;
  }
  if (
    !value.object_key.endsWith(".webp") || Number(value.width) < 1 || Number(value.height) < 1 ||
    ["bytes", "chunk_size", "chunk_digests", "duration_ms"].some((key) => key in value)
  ) {
    fail("ARTIFACT_MEDIA_MISMATCH");
  }
  if (value.variants !== undefined) assertMediaVariants(value.variants, value.id, siteId);
}

/** #2829 W7b — a picture's renditions: known names, once each, its own files under its own prefix. */
function assertMediaVariants(value: unknown, mediaId: string, siteId: string): void {
  if (!Array.isArray(value) || value.length < 1 || value.length > MEDIA_VARIANT_NAMES.length) fail("ARTIFACT_MEDIA_MISMATCH");
  const seen = new Set<string>();
  for (const variant of value as unknown[]) {
    if (
      !plainObject(variant) ||
      !hasOnlyKeys(variant, ["name", "url", "width", "height", "integrity", "object_key"]) ||
      typeof variant.name !== "string" || !(MEDIA_VARIANT_NAMES as readonly string[]).includes(variant.name) ||
      seen.has(variant.name) ||
      variant.url !== `/media/${mediaId}/${variant.name}.webp` ||
      !Number.isInteger(variant.width) || !Number.isInteger(variant.height) ||
      Number(variant.width) < 1 || Number(variant.height) < 1 ||
      typeof variant.integrity !== "string" || !DIGEST_RE.test(variant.integrity) ||
      typeof variant.object_key !== "string" ||
      !variant.object_key.startsWith(`approved/${siteId}/${mediaId}/`) ||
      !variant.object_key.endsWith(`/${variant.name}.webp`)
    ) fail("ARTIFACT_MEDIA_MISMATCH");
    seen.add(variant.name as string);
  }
}

function navLinkAccepted(link: unknown, livePaths: ReadonlySet<string>): boolean {
  if (
    !plainObject(link) ||
    !boundedText(link.label, MAX_NAV_LABEL_LENGTH, true) ||
    typeof link.href !== "string" ||
    !isSafeHref(link.href)
  ) return false;
  if (link.href.startsWith("/")) return livePaths.has(link.href === "/" ? "" : link.href.slice(1));
  return link.href.startsWith("https://");
}

function assertNavigation(navigation: unknown, pages: PageNode[], action: MinglaActionScope | null = null): void {
  const live = new Set(pages.filter((page) => page.enabled).map((page) => page.path));
  if (
    !plainObject(navigation) ||
    !hasOnlyKeys(navigation, ["items", "header_cta", "wordmark", "header_variant", "sticky_booking", "sticky_title", "sticky_note"]) ||
    (navigation.sticky_booking !== undefined && typeof navigation.sticky_booking !== "boolean") ||
    !boundedText(navigation.sticky_title, 40) ||
    !boundedText(navigation.sticky_note, 60) ||
    (navigation.header_variant !== undefined && !(HEADER_VARIANTS as readonly unknown[]).includes(navigation.header_variant)) ||
    !Array.isArray(navigation.items) ||
    navigation.items.length > MAX_NAV_ITEMS ||
    !boundedText(navigation.wordmark, 60) ||
    (navigation.header_cta !== undefined &&
      !(plainObject(navigation.header_cta) && hasOnlyKeys(navigation.header_cta, ["label", "href"]) &&
        navLinkAccepted(navigation.header_cta, live) &&
        // #4453 PR 2 — the header button is an action link.
        (action === null || isMinglaActionHref(navigation.header_cta.href, action))))
  ) fail("ARTIFACT_NAVIGATION_MISMATCH");
  for (const item of navigation.items as unknown[]) {
    if (
      !plainObject(item) ||
      !hasOnlyKeys(item, ["label", "href", "children"]) ||
      !navLinkAccepted(item, live) ||
      (item.children !== undefined &&
        !(Array.isArray(item.children) && item.children.length >= 1 && item.children.length <= MAX_NAV_CHILDREN &&
          item.children.every((child) => plainObject(child) && hasOnlyKeys(child, ["label", "href"]) && navLinkAccepted(child, live))))
    ) fail("ARTIFACT_NAVIGATION_MISMATCH");
  }
}

/**
 * Validates a v2 artifact. `serializedBytes` (when the caller has the exact
 * stored bytes) is checked against the 4 MiB cap.
 */
export function assertArtifactV2(value: unknown, serializedBytes?: number): asserts value is ArtifactV2 {
  if (serializedBytes !== undefined && serializedBytes > MAX_ARTIFACT_BYTES) fail("ARTIFACT_TOO_LARGE");
  // #4453 milestone 10 (I-SITES-SAMPLE-NEVER-PUBLISHED) — a published, previewed
  // or shared artifact never carries sample content or the plan marker.
  assertNoSampleContent(value);
  if (!plainObject(value) || !hasOnlyKeys(value, TOP_KEYS) || REQUIRED_TOP.some((key) => !(key in value))) {
    fail("ARTIFACT_SCHEMA_MISMATCH");
  }
  const a = value as Record<string, unknown>;
  if (a.artifact_schema_version !== V2_SCHEMA_VERSION || a.renderer_key !== V2_RENDERER_KEY ||
    !Number.isInteger(a.renderer_version) || Number(a.renderer_version) < 1) fail("ARTIFACT_RENDERER_MISMATCH");
  for (const id of [a.site_id, a.brand_id, a.publication_id]) {
    if (typeof id !== "string" || !UUID_RE.test(id)) fail("ARTIFACT_ID_MISMATCH");
  }
  const siteId = a.site_id as string;
  if (
    typeof a.source_digest !== "string" || !DIGEST_RE.test(a.source_digest) ||
    !boundedText(a.source_revision_id, 200, true) ||
    !boundedText(a.generated_at, 40, true) || !Number.isFinite(Date.parse(String(a.generated_at)))
  ) fail("ARTIFACT_DIGEST_MISMATCH");

  // Design, tokens, fonts.
  if (!plainObject(a.design) || !hasOnlyKeys(a.design, ["key", "version", "options"])) fail("ARTIFACT_DESIGN_MISMATCH");
  const design = designFor((a.design as Record<string, unknown>).key);
  if (!design || (a.design as Record<string, unknown>).version !== design.version) fail("ARTIFACT_DESIGN_MISMATCH");
  // #4575 — design options: only what the design offers and only values that change its drawing.
  const options = (a.design as Record<string, unknown>).options;
  if (options !== undefined) {
    const offered: readonly string[] = design.options ?? [];
    if (
      !plainObject(options) || Object.keys(options).length === 0 || !hasOnlyKeys(options, ["cover", "photos", "type"]) ||
      ("cover" in options && options.cover !== "full") ||
      ("photos" in options && options.photos !== "colour") ||
      ("type" in options && options.type !== "compact") ||
      Object.keys(options).some((key) => !offered.includes(key))
    ) fail("ARTIFACT_DESIGN_MISMATCH");
  }
  assertResolvedTokens(a.tokens);
  assertFontSlots(a.fonts);
  assertFontAssets(a.font_assets, a.fonts as FontSlots);
  assertFontFallbacks(a.font_fallbacks, a.fonts as FontSlots);

  // Media manifest.
  if (!Array.isArray(a.media) || a.media.length > MAX_MEDIA_PER_ARTIFACT) fail("ARTIFACT_MEDIA_MISMATCH");
  const mediaIds = new Set<string>();
  for (const item of a.media as unknown[]) {
    assertMediaRef(item, siteId);
    if (mediaIds.has(item.id)) fail("ARTIFACT_MEDIA_MISMATCH");
    mediaIds.add(item.id);
  }
  const mediaUrls = new Set((a.media as MediaRef[]).filter((item) => !item.object_key.endsWith(".mp4")).map((item) => item.url));
  // #2829 W6 — the videos a block may play: this artifact's file videos and
  // its stream videos (never any other address).
  if (a.stream_videos !== undefined) {
    if (!Array.isArray(a.stream_videos) || a.stream_videos.length > MAX_STREAM_VIDEOS_PER_ARTIFACT) fail("ARTIFACT_MEDIA_MISMATCH");
    const streamIds = new Set<string>();
    for (const item of a.stream_videos as unknown[]) {
      assertStreamVideoRef(item);
      if (streamIds.has(item.id)) fail("ARTIFACT_MEDIA_MISMATCH");
      streamIds.add(item.id);
    }
  }
  const videoUrls = new Set([
    ...(a.media as MediaRef[]).filter((item) => item.object_key.endsWith(".mp4")).map((item) => item.url),
    ...((a.stream_videos as StreamVideoRef[] | undefined) ?? []).map((item) => item.url),
  ]);
  const assertOwnedMedia = (item: unknown) => {
    assertMediaRef(item, siteId);
    if (!mediaIds.has(item.id)) fail("ARTIFACT_MEDIA_MISMATCH");
  };

  // #2829 W5 — collections (their pictures must be this artifact's media).
  assertSiteCollections(a.collections, { assertMedia: assertOwnedMedia });
  // #2829 W9r — the owner's display choices (absent when none).
  if (a.site_display !== undefined) assertSiteDisplay(a.site_display);
  const collections = a.collections as SiteCollections;

  // Brand.
  if (!plainObject(a.brand) || !hasOnlyKeys(a.brand, ["display_name", "short_description", "logo"]) ||
    !boundedText(a.brand.display_name, 120, true) || !boundedText(a.brand.short_description, 300)) fail("ARTIFACT_BRAND_MISMATCH");
  if (a.brand.logo !== undefined) assertOwnedMedia(a.brand.logo);

  // Pages and blocks.
  if (!Array.isArray(a.pages) || a.pages.length < 1 || a.pages.length > MAX_PAGES_PER_SITE) fail("ARTIFACT_PAGES_MISMATCH");
  /*
   * #4453 PR 2 (booking lock) — with an action scope every button must
   * resolve to Mingla. The scope reads the routes, snapshot and references,
   * so those are checked first (they are checked again below, unchanged).
   */
  let action: MinglaActionScope | null = null;
  if (a.action_scope !== undefined) {
    assertArtifactActionScope(a.action_scope);
    if (!isSiteRoutes(a.routes)) fail("ARTIFACT_ROUTES_MISMATCH");
    assertOfferingsSnapshot(a.offerings_snapshot);
    if (!plainObject(a.commercial) || !Array.isArray(a.commercial.references)) fail("ARTIFACT_COMMERCE_MISMATCH");
    const references = (a.commercial.references as unknown[]).filter((reference): reference is CommercialReference =>
      plainObject(reference) && typeof reference.id === "string" && typeof reference.kind === "string");
    action = artifactActionScope({
      action_scope: a.action_scope,
      pages: (a.pages as unknown[]).filter((page): page is PageNode =>
        plainObject(page) && typeof page.path === "string" && page.enabled === true) as PageNode[],
      routes: a.routes as SiteRoutes,
      collections,
      offerings_snapshot: a.offerings_snapshot as SiteOffering[],
      commercial: { references },
      media: a.media as MediaRef[],
      seo: plainObject(a.seo) && typeof a.seo.canonical_url === "string" ? a.seo as ArtifactV2["seo"] : undefined,
    });
  }
  const paths = new Set<string>();
  for (const entry of a.pages as unknown[]) {
    if (
      !plainObject(entry) ||
      !hasOnlyKeys(entry, ["path", "title", "enabled", "kind", "collection", "blocks", "seo", "draft_by_ari"]) ||
      // #4453 milestone 11 — a Draft-by-Ari page is never enabled in any artifact.
      (entry.draft_by_ari !== undefined && (entry.draft_by_ari !== true || entry.enabled !== false)) ||
      !isPagePath(entry.path) || paths.has(entry.path as string) ||
      !boundedText(entry.title, 120, true) || typeof entry.enabled !== "boolean" ||
      !(PAGE_KINDS as readonly unknown[]).includes(entry.kind) ||
      (entry.kind === "collection_index" ? !isCollectionKind(entry.collection) : entry.collection !== undefined)
    ) fail("ARTIFACT_PAGE_PATH_MISMATCH");
    paths.add(entry.path as string);
    if (!Array.isArray(entry.blocks) || entry.blocks.length > MAX_BLOCKS_PER_PAGE) fail("ARTIFACT_BLOCKS_MISMATCH");
    if (entry.path === "" && (entry.blocks.length === 0 || entry.enabled !== true)) fail("ARTIFACT_HOME_EMPTY");
    for (const block of entry.blocks as unknown[]) {
      assertSiteBlock(block, { mediaUrls, videoUrls, assertMedia: assertOwnedMedia, ...(action ? { action } : {}) });
      const spec = BLOCK_CATALOG[block.type];
      if (!(spec.pageKinds as readonly string[]).includes(entry.kind as string)) fail("ARTIFACT_BLOCK_TYPE_MISMATCH");
      if (!design.variants[block.type].includes(block.variant)) fail("ARTIFACT_VARIANT_MISMATCH");
      assertCollectionReferences(block, collections);
    }
    if (
      entry.seo !== undefined &&
      (!plainObject(entry.seo) || !hasOnlyKeys(entry.seo, ["title", "description", "noindex"]) ||
        !boundedText(entry.seo.title, 70) || !boundedText(entry.seo.description, 170) ||
        (entry.seo.noindex !== undefined && entry.seo.noindex !== true))
    ) fail("ARTIFACT_PAGE_SEO_MISMATCH");
  }
  if (!paths.has("")) fail("ARTIFACT_HOME_MISSING");
  const pages = a.pages as PageNode[];

  // Navigation, routes, redirects, language.
  assertNavigation(a.navigation, pages, action);
  if (!isSiteRoutes(a.routes) || !isRedirectRules(a.redirects) || (a.redirects as unknown[]).length > MAX_REDIRECTS) {
    fail("ARTIFACT_ROUTES_MISMATCH");
  }
  if (typeof a.language !== "string" || a.language.length > 35 || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(a.language)) {
    fail("ARTIFACT_ROUTES_MISMATCH");
  }
  if (a.timezone !== undefined && !isIanaTimeZone(a.timezone)) fail("ARTIFACT_ROUTES_MISMATCH");
  if (findPathCollisions({
    pages: pages.filter((page) => page.enabled).map((page) => ({ path: page.path })),
    routes: a.routes as SiteRoutes,
    redirects: a.redirects as RedirectRule[],
    // #2829 W5 — a destination or story answers its own address too.
    collectionSlugs: collectionDetailSlugs(collections),
  }).length) fail("ARTIFACT_PATH_COLLISION");

  // Footer.
  if (!footerAccepted(a.footer)) fail("ARTIFACT_FOOTER_MISMATCH");
  // #4453 — a chrome layout must be one this design offers.
  const headerVariant = (a.navigation as SiteNavigation).header_variant;
  const footerVariant = (a.footer as SiteFooter).footer_variant;
  if (headerVariant !== undefined && !design!.chrome.header.includes(headerVariant)) fail("ARTIFACT_NAVIGATION_MISMATCH");
  if (footerVariant !== undefined && !design!.chrome.footer.includes(footerVariant)) fail("ARTIFACT_FOOTER_MISMATCH");

  // Offerings snapshot (W4).
  assertOfferingsSnapshot(a.offerings_snapshot);
  // Offering cover renditions (W7c).
  if (a.offering_media !== undefined) assertOfferingMedia(a.offering_media, siteId);

  // SEO.
  if (!plainObject(a.seo) || !hasOnlyKeys(a.seo, ["title", "description", "canonical_url", "social_image"]) ||
    !boundedText(a.seo.title, 70) || !boundedText(a.seo.description, 170) ||
    typeof a.seo.canonical_url !== "string" || a.seo.canonical_url.length > 261 || !CANONICAL_ORIGIN_RE.test(a.seo.canonical_url)) {
    fail("ARTIFACT_SEO_MISMATCH");
  }
  if (a.seo.social_image !== undefined) assertOwnedMedia(a.seo.social_image);

  // Commercial references (gögi parity).
  if (!plainObject(a.commercial) || !hasOnlyKeys(a.commercial, ["references"]) || !Array.isArray(a.commercial.references) ||
    a.commercial.references.length > 100 ||
    !a.commercial.references.every((reference) =>
      plainObject(reference) && hasOnlyKeys(reference, ["kind", "id", "url"]) &&
      ["offering", "reservation", "checkout"].includes(String(reference.kind)) &&
      typeof reference.id === "string" && UUID_RE.test(reference.id) && isCanonicalMinglaHref(reference.url))) {
    fail("ARTIFACT_COMMERCE_MISMATCH");
  }
}

/*
 * #2829 W5 — a block that points into a collection must point at something
 * this publication carries: a named destination, an existing category with a
 * story in it, a confirmed testimonial. A list with nothing to show is
 * refused (the builder drops such a block before it gets here).
 */
function assertCollectionReferences(block: SiteBlock, collections: SiteCollections): void {
  const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
  switch (block.type) {
    case "destination_grid": {
      const known = new Set(collections.destinations.map((row) => row.slug));
      const picked = rows(block.destinations).map((row) => String(row.slug));
      if (collections.destinations.length === 0 || picked.some((slug) => !known.has(slug))) fail("ARTIFACT_COLLECTION_REFERENCE");
      return;
    }
    case "story_grid": {
      const category = typeof block.category === "string" ? block.category : null;
      const shown = collections.stories.filter((story) => category === null || story.category === category);
      if (shown.length === 0) fail("ARTIFACT_COLLECTION_REFERENCE");
      return;
    }
    case "testimonials": {
      if (block.from_collection !== true) return;
      const known = new Set(collections.testimonials.map((row) => row.id));
      const picked = rows(block.testimonial_ids).map((row) => String(row.id));
      if (collections.testimonials.length === 0 || picked.some((id) => !known.has(id))) fail("ARTIFACT_COLLECTION_REFERENCE");
      return;
    }
    default:
      return;
  }
}

/** Every font digest the artifact lists (the runtime serves only these on its host). */
export function artifactFontDigests(artifact: ArtifactV2): Set<string> {
  return new Set(artifact.font_assets.map((asset) => asset.digest));
}
