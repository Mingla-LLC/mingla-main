/**
 * publicExperienceService — META-ORCH-1059 Sub-C/D.
 *
 * Anon-tolerant resolvers for a SINGLE published experience, by (brandSlug,
 * experienceSlug) for the public buyer page and by event-row id for the
 * checkout chain. Mirrors the trip resolvers (`usePublicTripBySlug` +
 * `getPublicTripById`) exactly: direct table reads gated by the existing
 * anon RLS policies — NOT a new RPC. The relevant tables already carry
 * anon SELECT policies for published experiences:
 *   - events  : "Public can read published events (anon or authenticated)"
 *   - brands  : "Public can read non-deleted brands"
 *   - experience_stops : experience_stops_select_public (published + public)
 *   - ticket_types     : "Public can read ticket types for published events"
 *   - event_dates      : "Public can read event dates for published events"
 * (verified live against experience b8bd995b 2026-06-02). No migration, no
 * new edge function, no ORCH-0863 allowlist change needed (COMMS-0002 N/A).
 *
 * Anon-tolerant per feedback_anon_buyer_routes.md: no useAuth, no sign-in
 * redirect — anyone with the share link sees the page.
 *
 * COMMS-0014/0016: this service touches NO Stripe/money path. Checkout still
 * routes through the existing `ticket-checkout-create` edge fn keyed on the
 * experience's events-row id (one ticket).
 */

import { supabase } from "./supabase";
import { resolveOfferingBookable } from "./brandCanCollect";
import { noteUnrestrictedCheckout } from "./checkoutAccessHints";
import type { RecurrenceRule } from "../store/draftEventStore";
// ORCH-1147 — reuse the SINGLE owner of pg_public_event_tier_pricing (no
// duplicated RPC / fee math here). The trip + event paths use the same helper.
import {
  fetchTierPricingCents,
  type PublicTierPricing,
} from "./publicEventsService";
import { normalizeStopStartOffset } from "../utils/experienceBookingSettings";
// ORCH-1138 Leg 3 — guard the brand theme + per-experience overrides into a
// ThemeInput so the /exp/ route resolves a palette (Direction-A). Same guard the
// trip path uses (usePublicTripBySlug.asThemeInput); identical validator imports.
import {
  type ThemeInput,
  type OfferingGalleryImage,
} from "@mingla/offering-rendering";
import { themeInputFromFields } from "@mingla/offering-rendering/themeResolver";
import {
  parseStopAddressVisibility,
  type StopAddressVisibility,
} from "@mingla/offering-rendering/experienceStopAddress";
// issue #3284 — the three-state refund-terms reader. DEEP specifier on purpose: it
// is pure, and a partial barrel mock cannot blank it.
import {
  readRefundPolicyState,
  UNKNOWN_REFUND_POLICY_STATE,
  type RefundPolicyReadState,
} from "@mingla/offering-rendering/offeringRefundPolicy";

export type PublicExperienceWhenMode = "single" | "recurring" | "multi_date";

export interface PublicExperienceStop {
  id: string;
  stopOrder: number;
  placeName: string;
  address: string;
  imageUrls: string[];
  startTime: string | null;
  /** issue #3281 R3 — minutes after the booked start (open-hours stops). */
  startOffsetMinutes?: number | null;
  /**
   * issue #3281 3d — who sees this stop's street (reader `addressVisibility`).
   * Absent on an older reader; the shared spine reads that as today's rule.
   */
  addressVisibility?: StopAddressVisibility;
  /** issue #3281 3d — the reader's area line ("Lekki, NG"); null when unknown. */
  areaLine?: string | null;
  // ORCH-1138 Leg 3 — close the §F.5 read-path gaps: the stop's authored blurb
  // (experience_stops.ai_description) + its coords (lat/lng) so the page renders
  // the real per-stop description + the stop-1 map (rule 9: null → omit, never
  // a placeholder).
  description: string | null;
  lat: number | null;
  lng: number | null;
}

/**
 * issue #3281 3d — a stop's address choice + area line from either reader
 * shape. An unknown or absent choice is left out (today's rule applies).
 */
function stopAddressFields(
  visibility: unknown,
  areaLine: unknown,
): Pick<PublicExperienceStop, "addressVisibility" | "areaLine"> {
  const parsed = parseStopAddressVisibility(visibility);
  return {
    ...(parsed !== null ? { addressVisibility: parsed } : {}),
    ...(typeof areaLine === "string" && areaLine.trim().length > 0
      ? { areaLine }
      : {}),
  };
}

export type PublicExperiencePriceBasis = "person" | "group" | "block";

export interface PublicExperienceTicket {
  /** ticket_types.id — the line a buyer purchases through ticket-checkout-create. */
  ticketTypeId: string;
  /**
   * #3281 — this ticket's add-ons as the reader returns them (`extras`),
   * parsed by the shared cart. Absent until the reader carries add-ons (#3281 S2).
   */
  buyerExtras?: unknown;
  name: string;
  priceCents: number;
  currency: string;
  quantityTotal: number | null;
  isUnlimited: boolean;
  isFree: boolean;
  /** Remaining bookable seats (null = unlimited / unknown). */
  ticketsRemaining: number | null;
  /**
   * ORCH-1147 — server fee-grossed all-in in MAJOR units
   * (`pg_public_event_tier_pricing` → /100). Null = free / RPC miss; cart seed
   * falls back to `priceCents`/base. NEVER recompute fees in TS.
   */
  priceAllInGbp?: number | null;
  salePriceGbp?: number | null;
  saleAllInGbp?: number | null;
  saleEndsAt?: string | null;
  saleName?: string | null;
  saleRemaining?: number | null;
  /** issue #3281 R2 — unit beside the price (absent → person). */
  priceBasis?: PublicExperiencePriceBasis;
  blockMinutes?: number | null;
  minBlocks?: number | null;
  maxBlocks?: number | null;
  groupMax?: number | null;
}

export interface PublicExperienceDate {
  id: string;
  startAt: string;
  endAt: string;
  timezone: string;
  isMaster: boolean;
  /**
   * ORCH-1138 Leg 3 (§4.3) — event-level remaining stamped onto every occurrence
   * (Q2: there is NO per-occurrence cap — the picker shows the SAME N per slot).
   * null = unlimited / unknown; 0 = that slot renders sold-out/disabled.
   */
  ticketsRemaining: number | null;
}

export interface PublicExperience {
  id: string;
  brandId: string;
  brandSlug: string;
  title: string;
  slug: string;
  description: string | null;
  status: string;
  visibility: string;
  timezone: string;
  coverMediaUrl: string | null;
  coverMediaAlt?: string | null;
  coverMediaType: "image" | "video" | "gif" | null;
  // issue #868 [cover-gallery] — ADDITIONAL image/GIF items (default []).
  coverGallery?: OfferingGalleryImage[];
  venueText: string | null;
  whenMode: PublicExperienceWhenMode;
  recurrenceRule: RecurrenceRule | null;
  stops: PublicExperienceStop[];
  ticket: PublicExperienceTicket | null;
  /**
   * issue #3281 R2 — sellable options when the public payload emits them.
   * Absent → adapters fall back to `[ticket]`.
   */
  options?: PublicExperienceTicket[];
  dates: PublicExperienceDate[];
  /** issue #3281 R3 — total | per_day | per_start (absent → total). */
  capacityScope?: "total" | "per_day" | "per_start";
  /** issue #3281 R3 — start grid minutes (absent → 30). */
  spacingMinutes?: number;
  /** issue #3281 R3 — min notice minutes (absent → 120). */
  minNoticeMinutes?: number;
  /**
   * ORCH-1138 Leg 3 (§4.2) — the curated vibe ids (events.experience_intents).
   * `[]` when the experience picked no vibes — NEVER fabricated (rule 9). The
   * page maps these to vibe chips via the canonical vibe label map.
   */
  intents: string[];
  /**
   * ORCH-1138 Leg 3 (§4.0) — the per-experience theme overrides
   * (events.theme_*_override) guarded into a ThemeInput; null when none. The
   * /exp/ route resolves resolveTheme(brand.theme, themeOverrides).
   */
  themeOverrides: ThemeInput | null;
  /**
   * ORCH-1076 I-PAID-SUPPLY-REQUIRES-CHARGES-ENABLED — false when this is a
   * PAID experience (available_online ticket with price_cents>0) whose brand
   * cannot charge (Stripe charges_enabled=false). The deep-link page renders a
   * graceful "Booking unavailable right now" banner in place of the checkout
   * flow instead of a broken Book button (which would dead-end at the
   * ticket-checkout-create 409). FREE experiences are always bookable.
   * Defaults to true when absent (back-compat).
   */
  bookable: boolean;
  /**
   * issue #3284 — the organiser's published refund terms, read from the reader's
   * `refundPolicy` key into set / none / unknown (I-3284-UNKNOWN-IS-NOT-NONE).
   * `unknown` when the key is absent (a pre-#3284 server or cached body) and on
   * the by-id checkout read, which never selects the column — so no surface ever
   * claims "no policy" for an experience that has one.
   */
  refundPolicyState: RefundPolicyReadState;
}

export interface PublicExperienceBrand {
  id: string;
  slug: string;
  name: string;
  bio: string | null;
  coverMediaUrl: string | null;
  /**
   * ORCH-1138 FIX-3 (mirror trip) — the brand cover's media type + hue so the
   * "Presented by" chip renders gif/video covers via EventCoverMedia + a clean
   * themed hue fallback when there's no cover. OPTIONAL + additive.
   */
  coverMediaType?: "image" | "video" | "gif" | null;
  coverHue?: number | null;
  /**
   * ORCH-1138 Leg 3 (§4.0) — the brand's Direction-A theme (color/font/animation)
   * guarded into a ThemeInput. null when the brand set no valid theme columns.
   * The /exp/ route resolves resolveTheme(brand.theme, experience.themeOverrides).
   */
  theme: ThemeInput | null;
}

export interface PublicExperiencePayload {
  experience: PublicExperience;
  brand: PublicExperienceBrand;
}

/** Published experiences are visible to anon in these lifecycle states. */
const PUBLIC_STATUSES = ["scheduled", "live", "ended", "cancelled"] as const;

// ORCH-1138 Leg 3 — guard raw theme columns into a ThemeInput (mirror of
// usePublicTripBySlug.asThemeInput exactly; only valid slugs/colors survive).
function asThemeInput(
  color: unknown,
  font: unknown,
  animation: unknown,
  gradient?: unknown,
): ThemeInput | null {
  // issue #1023 wave 2 — Google families and the gradient's second stop.
  return themeInputFromFields(color, font, animation, gradient);
}

// ORCH-1138 Leg 3 (§4.2) — map events.experience_intents (text[]) to a string[].
// `[]` when absent — NEVER fabricated (rule 9).
function readIntents(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}

// ORCH-1138 Leg 3 — single owner of the brands-row → PublicExperienceBrand map
// (used by both the by-slug + by-id resolvers). Guards the cover columns (all
// anon-readable on `brands`).
//
// COMMS-0009 / P0-1 REWORK: the brand THEME (theme_color/theme_font/
// theme_animation) is NOT read off the brands table — the `anon` Postgres role
// has NO column-level SELECT on those three columns (live: HTTP 401 `42501
// permission denied for table brands`), which 401'd the entire anon /exp/ page.
// The theme is sourced from the anon-safe `business_public_events_view`
// (brand_theme_*) by the resolver and passed in here, exactly as the trip/event
// legs do (publicEventsService.businessPublicEventViewRowToBrand).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapBrand(b: any, theme: ThemeInput | null): PublicExperienceBrand {
  return {
    id: b.id,
    slug: b.slug,
    name: b.name,
    bio: b.description ?? null,
    coverMediaUrl: b.cover_media_url ?? null,
    coverMediaType: normalizeCoverType(b.cover_media_type),
    coverHue: typeof b.cover_hue === "number" ? b.cover_hue : null,
    theme,
  };
}

/**
 * COMMS-0009 / P0-1 REWORK — resolve the brand theme (color/font/animation) from
 * the anon-safe `business_public_events_view` instead of the non-anon-readable
 * `brands.theme_*` columns. The view exposes `brand_theme_color` /
 * `brand_theme_font` / `brand_theme_animation` (security-definer, anon-readable —
 * verified live HTTP 200 returning `#7c3aed`/`playfair_display` for the QA
 * fixture). Filtered to this experience row (brand_slug + slug + experience type)
 * so we read the right brand's theme. Non-fatal: any view error / miss → null
 * (the page resolves the default palette, never 401s).
 */
async function fetchBrandThemeFromView(
  brandSlug: string,
  experienceSlug: string,
): Promise<ThemeInput | null> {
  const { data, error } = await supabase
    .from("business_public_events_view")
    .select("brand_theme_color, brand_theme_font, brand_theme_animation, brand_theme_gradient")
    .eq("brand_slug", brandSlug)
    .eq("slug", experienceSlug)
    .eq("event_type", "experience")
    .maybeSingle();
  if (error !== null || data === null) return null;
  const row = data as unknown as Record<string, unknown>;
  return asThemeInput(
    row.brand_theme_color,
    row.brand_theme_font,
    row.brand_theme_animation,
    row.brand_theme_gradient,
  );
}

function normalizeCoverType(
  value: string | null | undefined,
): "image" | "video" | "gif" | null {
  return value === "image" || value === "video" || value === "gif"
    ? value
    : null;
}

function deriveWhenMode(
  isRecurring: boolean,
  isMultiDate: boolean,
): PublicExperienceWhenMode {
  if (isRecurring) return "recurring";
  if (isMultiDate) return "multi_date";
  return "single";
}

function firstRecurrenceRule(raw: unknown): RecurrenceRule | null {
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "object") {
    return raw[0] as RecurrenceRule;
  }
  if (raw !== null && typeof raw === "object" && "preset" in (raw as object)) {
    return raw as RecurrenceRule;
  }
  return null;
}

interface MapInput {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  event: any;
  brand: PublicExperienceBrand;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stops: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tickets: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dates: any[];
  /** ORCH-1076 — resolved buyer-readiness; defaults to true (back-compat). */
  bookable?: boolean;
  /** ORCH-1147/#3872 — ticket_types.id → server list + sale pricing. */
  pricingById?: Map<string, PublicTierPricing>;
  /**
   * ORCH-1138 Leg 3 (§4.3) — ticket_types.id → event-level remaining (from the
   * canonical pg_public_ticket_types_remaining reader). null = unlimited/unknown.
   * Stamped onto the ticket + every occurrence date (no per-occurrence cap).
   */
  remainingById?: Map<string, number | null>;
  /**
   * #3281 — ticket_types.id → the reader's raw add-on list (`extras`), taken
   * from the reader call the stops already make (the table rows have none).
   */
  addOnsById?: Record<string, unknown>;
}

/**
 * ORCH-1076 — a tickets array is PAID for online checkout when ANY ticket is
 * sellable online (available_online=true) with price_cents>0. Mirrors the
 * checkout 409 + ORCH-1075 publish-guard PAID definition exactly.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ticketsArePaidOnline(tickets: any[]): boolean {
  return tickets.some(
    (t) => t?.available_online === true && (t?.price_cents ?? 0) > 0,
  );
}

/**
 * ORCH-1076 — resolve whether a PAID offering's brand can charge via the
 * canonical pg_brand_can_collect RPC (anon-granted by the #1919 migration).
 * Returns true (bookable) immediately when the offering is FREE. On RPC error
 * fail CLOSED for paid supply; free never reaches this RPC.
 */
function resolveBookable(
  brandId: string,
  isPaid: boolean,
): Promise<boolean> {
  // #4518 — one owner (`brandCanCollect.ts`): a failed read is retried and is
  // never shown as "the organizer is finishing payment setup".
  return resolveOfferingBookable(brandId, isPaid);
}

function parsePriceBasis(raw: unknown): PublicExperiencePriceBasis | undefined {
  if (raw === "person" || raw === "group" || raw === "block") return raw;
  return undefined;
}

function readOptionalPositiveInt(raw: unknown): number | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const n = Math.round(raw);
  return n > 0 ? n : null;
}

/** issue #3281 R2 — additive unit fields from RPC (camel) or table row (snake). */
function ticketUnitFields(raw: {
  priceBasis?: unknown;
  price_basis?: unknown;
  blockMinutes?: unknown;
  block_minutes?: unknown;
  minBlocks?: unknown;
  min_blocks?: unknown;
  maxBlocks?: unknown;
  max_blocks?: unknown;
  groupMax?: unknown;
  group_max?: unknown;
}): Pick<
  PublicExperienceTicket,
  "priceBasis" | "blockMinutes" | "minBlocks" | "maxBlocks" | "groupMax"
> {
  const priceBasis = parsePriceBasis(raw.priceBasis ?? raw.price_basis);
  const out: Pick<
    PublicExperienceTicket,
    "priceBasis" | "blockMinutes" | "minBlocks" | "maxBlocks" | "groupMax"
  > = {};
  if (priceBasis !== undefined) out.priceBasis = priceBasis;
  const blockMinutes = readOptionalPositiveInt(
    raw.blockMinutes ?? raw.block_minutes,
  );
  if (blockMinutes !== undefined) out.blockMinutes = blockMinutes;
  const minBlocks = readOptionalPositiveInt(raw.minBlocks ?? raw.min_blocks);
  if (minBlocks !== undefined) out.minBlocks = minBlocks;
  const maxBlocks = readOptionalPositiveInt(raw.maxBlocks ?? raw.max_blocks);
  if (maxBlocks !== undefined) out.maxBlocks = maxBlocks;
  const groupMax = readOptionalPositiveInt(raw.groupMax ?? raw.group_max);
  if (groupMax !== undefined) out.groupMax = groupMax;
  return out;
}

function mapRpcTicket(
  t: RpcExpTicket,
  currencyFallback: string,
): PublicExperienceTicket {
  return {
    ticketTypeId: t.ticketTypeId,
    name: t.name,
    priceCents: t.priceCents ?? 0,
    currency: t.currency ?? currencyFallback,
    quantityTotal: t.quantityTotal ?? null,
    isUnlimited: t.isUnlimited === true,
    isFree: t.isFree === true || (t.priceCents ?? 0) === 0,
    ticketsRemaining: t.ticketsRemaining ?? null,
    ...(t.extras !== undefined ? { buyerExtras: t.extras } : {}),
    priceAllInGbp:
      t.isFree === true || (t.priceCents ?? 0) === 0
        ? null
        : typeof t.allInCents === "number" && t.allInCents > 0
          ? t.allInCents / 100
          : null,
    salePriceGbp:
      typeof t.saleBaseCents === "number" ? t.saleBaseCents / 100 : null,
    saleAllInGbp:
      typeof t.saleAllInCents === "number" ? t.saleAllInCents / 100 : null,
    saleEndsAt: t.saleEndsAt ?? null,
    saleName: t.saleName ?? null,
    saleRemaining: t.saleRemaining ?? null,
    ...ticketUnitFields(t),
  };
}

function mapExperience(input: MapInput): PublicExperience {
  const { event, brand, stops, tickets, dates } = input;
  const theme = (event.theme as Record<string, unknown> | null) ?? {};
  const meta =
    (theme.experience_meta as Record<string, unknown> | undefined) ?? {};
  const venueText =
    typeof meta.venue_text === "string" && meta.venue_text.length > 0
      ? (meta.venue_text as string)
      : (stops[0]?.address ?? null);

  const tt = tickets[0];
  // ORCH-1138 Leg 3 (§4.3) — the ONE sellable ticket's event-level remaining from
  // the canonical reader (pg_public_ticket_types_remaining). null = unlimited /
  // unknown (RPC miss). Stamped onto the ticket + every occurrence date below.
  const eventRemaining: number | null =
    tt !== undefined && input.remainingById?.has(tt.id)
      ? (input.remainingById.get(tt.id) ?? null)
      : null;
  const mapTableTicket = (
    row: (typeof tickets)[number],
    remaining: number | null,
  ): PublicExperienceTicket => {
    const rowPricing = input.pricingById?.get(row.id);
    const rowAllIn = rowPricing?.allInCents;
    return {
      ticketTypeId: row.id,
      name: row.name,
      priceCents: row.price_cents ?? 0,
      currency: row.currency ?? "USD",
      quantityTotal: row.quantity_total ?? null,
      isUnlimited: row.is_unlimited === true,
      isFree: row.is_free === true || (row.price_cents ?? 0) === 0,
      ticketsRemaining: remaining,
      priceAllInGbp:
        row.is_free === true || (row.price_cents ?? 0) === 0
          ? null
          : typeof rowAllIn === "number"
            ? rowAllIn / 100
            : null,
      salePriceGbp:
        typeof rowPricing?.saleBaseCents === "number"
          ? rowPricing.saleBaseCents / 100
          : null,
      saleAllInGbp:
        typeof rowPricing?.saleAllInCents === "number"
          ? rowPricing.saleAllInCents / 100
          : null,
      saleEndsAt: rowPricing?.saleEndsAt ?? null,
      saleName: rowPricing?.saleName ?? null,
      saleRemaining: rowPricing?.saleRemaining ?? null,
      ...ticketUnitFields(row),
      buyerExtras: input.addOnsById?.[row.id],
    };
  };

  const ticket: PublicExperienceTicket | null =
    tt !== undefined ? mapTableTicket(tt, eventRemaining) : null;

  // issue #3281 R2 — visible ticket_types rows become options when the by-id
  // path has more than the default (or unit columns are present). Hidden rows
  // stay out of the guest list.
  const visibleTickets = tickets.filter((row) => row?.is_hidden !== true);
  const options: PublicExperienceTicket[] | undefined =
    visibleTickets.length > 0
      ? visibleTickets.map((row) => {
          const rem =
            input.remainingById?.has(row.id)
              ? (input.remainingById.get(row.id) ?? null)
              : null;
          return mapTableTicket(row, rem);
        })
      : undefined;

  return {
    id: event.id,
    brandId: event.brand_id,
    brandSlug: brand.slug,
    title: event.title,
    slug: event.slug,
    description: event.description ?? null,
    status: event.status,
    visibility: event.visibility,
    timezone: event.timezone ?? "UTC",
    coverMediaUrl: event.cover_media_url ?? null,
    coverMediaType: normalizeCoverType(event.cover_media_type),
    venueText,
    whenMode: deriveWhenMode(
      event.is_recurring === true,
      event.is_multi_date === true,
    ),
    recurrenceRule: firstRecurrenceRule(event.recurrence_rules),
    stops: stops.map((s) => ({
      id: s.id,
      stopOrder: s.stop_order,
      placeName: s.place_name,
      address: s.address,
      imageUrls: Array.isArray(s.image_urls) ? s.image_urls : [],
      startTime: s.start_time ?? null,
      ...stopAddressFields(s.address_visibility, s.area_line),
      // ORCH-1138 Leg 3 (§4.2) — real authored blurb + coords (null → omit).
      description:
        typeof s.ai_description === "string" && s.ai_description.length > 0
          ? s.ai_description
          : null,
      lat: typeof s.lat === "number" ? s.lat : null,
      lng: typeof s.lng === "number" ? s.lng : null,
    })),
    ticket,
    ...(options !== undefined ? { options } : {}),
    dates: dates.map((d) => ({
      id: d.id,
      startAt: d.start_at,
      endAt: d.end_at,
      timezone: d.timezone,
      isMaster: d.is_master === true,
      // ORCH-1138 Leg 3 (§4.3) — same event-level remaining on every slot (Q2 —
      // no per-occurrence cap). 0 ⇒ that slot renders sold-out/disabled.
      ticketsRemaining: eventRemaining,
    })),
    // ORCH-1138 Leg 3 (§4.2) — real curated vibe ids ([] when none, rule 9).
    intents: readIntents(event.experience_intents),
    // ORCH-1138 Leg 3 (§4.0) — per-experience theme overrides (events row carries
    // theme_*_override; the brand theme is on the brand object).
    themeOverrides: asThemeInput(
      event.theme_color_override,
      event.theme_font_override,
      event.theme_animation_override,
      event.theme_gradient_override,
    ),
    // ORCH-1076 — default true when the caller did not resolve readiness.
    bookable: input.bookable !== false,
    // issue #3284 — this direct-read path selects no refund terms: unknown.
    refundPolicyState: UNKNOWN_REFUND_POLICY_STATE,
  };
}

/**
 * Load the experience's sidecar rows (stops + the one ticket + dates) given
 * a resolved event-row id. Throws on any RLS / network error (no silent
 * fallbacks per the error-handling contract).
 */
/**
 * #4420 — the stops come from the canonical public reader, never from
 * experience_stops directly. The table only serves a stop row to the public while
 * the experience's address is visible; the reader applies the address rule (no
 * street or pin while the host hides it until booking) and still returns each
 * stop's name, photos and time. Returned in the table's row shape for mapExperience.
 */
async function loadPublicExperienceStops(
  brandSlug: string,
  experienceSlug: string,
): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any[];
  error: unknown;
  /** #3281 — each ticket's raw add-on list from the same reader payload. */
  addOnsById?: Record<string, unknown>;
}> {
  const { data, error } = await supabase.rpc("pg_public_experience_by_slug", {
    p_brand_slug: brandSlug,
    p_experience_slug: experienceSlug,
  });
  if (error !== null && error !== undefined) return { data: [], error };
  const payload =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? (data as { stops?: unknown; ticket?: RpcExpTicket | null; options?: RpcExpTicket[] })
      : null;
  const addOnsById: Record<string, unknown> = {};
  for (const t of [payload?.ticket, ...(Array.isArray(payload?.options) ? payload.options : [])]) {
    if (t != null && t.extras !== undefined) addOnsById[t.ticketTypeId] = t.extras;
  }
  const stops = payload?.stops;
  if (!Array.isArray(stops)) return { data: [], error: null, addOnsById };
  return {
    addOnsById,
    data: (stops as RpcExpStop[]).map((s) => ({
      id: s.id,
      stop_order: s.stopOrder,
      place_name: s.placeName ?? "",
      address: s.address ?? null,
      image_urls: Array.isArray(s.imageUrls) ? s.imageUrls : [],
      start_time: s.startTime ?? null,
      ai_description: s.description ?? "",
      lat: typeof s.lat === "number" ? s.lat : null,
      lng: typeof s.lng === "number" ? s.lng : null,
      // issue #3281 3d — carried to the page's stop card.
      address_visibility: parseStopAddressVisibility(s.addressVisibility),
      area_line: typeof s.areaLine === "string" ? s.areaLine : null,
    })),
    error: null,
  };
}

async function loadExperienceSidecars(
  eventId: string,
  brandSlug: string,
  experienceSlug: string,
): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stops: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tickets: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dates: any[];
  /** ORCH-1147/#3872 — ticket_types.id → server list + sale pricing. */
  pricingById: Map<string, PublicTierPricing>;
  /** ORCH-1138 Leg 3 (§4.3) — ticket_types.id → event-level remaining. */
  remainingById: Map<string, number | null>;
  /** #3281 — ticket_types.id → the reader's raw add-on list. */
  addOnsById?: Record<string, unknown>;
}> {
  // ORCH-1147 — fold the per-tier all-in fetch into the existing parallel load.
  // fetchTierAllInCents never throws (RPC failure → empty map → base fallback
  // downstream); keep the throw-on-RLS guards on the three Supabase reads.
  // ORCH-1138 Leg 3 — also fold the canonical remaining reader in parallel.
  const [stopsResp, ticketsResp, datesResp, pricingById, remainingResp] =
    await Promise.all([
      loadPublicExperienceStops(brandSlug, experienceSlug),
      supabase
        .from("ticket_types")
        .select(
          "id, name, price_cents, currency, quantity_total, is_unlimited, is_free, is_hidden, display_order, available_online, price_basis, block_minutes, min_blocks, max_blocks, group_max",
        )
        .eq("event_id", eventId)
        .is("deleted_at", null)
        .order("display_order", { ascending: true }),
      supabase
        .from("event_dates")
        .select("id, start_at, end_at, timezone, is_master")
        .eq("event_id", eventId)
        .order("start_at", { ascending: true }),
      fetchTierPricingCents(eventId),
      // ORCH-1138 Leg 3 (§4.3) — canonical anon-callable remaining reader
      // (ORCH-0946). Non-fatal: an RPC error leaves remaining unknown (the page
      // simply omits the sold-out gate; the checkout 409 remains the backstop).
      supabase.rpc("pg_public_ticket_types_remaining", { p_event_id: eventId }),
    ]);
  if (stopsResp.error) throw stopsResp.error;
  if (ticketsResp.error) throw ticketsResp.error;
  if (datesResp.error) throw datesResp.error;
  // Build the ticket_types.id → remaining map (RPC error → empty map, gracefully
  // degrades to "no remaining gate", never throws — rule 9 / no fabrication).
  const remainingById = new Map<string, number | null>();
  if (remainingResp.error === null && Array.isArray(remainingResp.data)) {
    for (const r of remainingResp.data as Array<{
      ticket_type_id: string;
      remaining: number | null;
    }>) {
      remainingById.set(
        r.ticket_type_id,
        typeof r.remaining === "number" ? r.remaining : null,
      );
    }
  }
  return {
    stops: stopsResp.data ?? [],
    addOnsById: stopsResp.addOnsById,
    tickets: ticketsResp.data ?? [],
    dates: datesResp.data ?? [],
    pricingById,
    remainingById,
  };
}

// ===========================================================================
// ORCH-1183 [experience-standardize] — the by-slug resolver now reads the ONE
// canonical anon RPC `pg_public_experience_by_slug` (SECURITY DEFINER, GRANT anon),
// replacing the prior fan-out of direct anon table reads (brands + events + the
// sidecar Promise.all + the anon-safe-view theme hop + the separate can-charge
// resolve). The RPC returns the full payload — cover-media-aware, ADDRESS-PRIVACY-
// aware stops (NULL street/pin when hidden), the ONE ticket with server all-in +
// remaining, occurrences, recurrence/intents, brand (cover + theme), and a bookable
// flag — keyed by (brand_slug, experience_slug) directly (hot OR cold deep-link),
// the SAME path the consumer by-slug route reads. The output shape is unchanged
// (PublicExperiencePayload) so the route/adapter are untouched. The by-id resolver
// (checkout chain) stays on direct reads (out of scope).
// ===========================================================================

interface RpcExpStop {
  id: string;
  stopOrder: number;
  placeName: string | null;
  address: string | null;
  description: string | null;
  startTime: string | null;
  /** issue #3281 R3 — additive; camelCase (or snake) when the RPC emits it. */
  startOffsetMinutes?: number | null;
  start_offset_minutes?: number | null;
  /** issue #3281 3d — additive per stop. */
  addressVisibility?: unknown;
  areaLine?: string | null;
  lat: number | null;
  lng: number | null;
  imageUrls: unknown;
}
interface RpcExpTicket {
  ticketTypeId: string;
  /** #3281 — present only when the ticket has an add-on (reader rule). */
  extras?: unknown;
  name: string;
  priceCents: number;
  allInCents: number | null;
  saleBaseCents?: number | null;
  saleAllInCents?: number | null;
  saleEndsAt?: string | null;
  saleName?: string | null;
  saleRemaining?: number | null;
  currency: string;
  quantityTotal: number | null;
  isUnlimited: boolean;
  isFree: boolean;
  ticketsRemaining: number | null;
  availableOnline: boolean;
  /** issue #3281 R2 — additive; camelCase from RPC when present. */
  priceBasis?: string | null;
  blockMinutes?: number | null;
  minBlocks?: number | null;
  maxBlocks?: number | null;
  groupMax?: number | null;
}
interface RpcExpDate {
  id: string;
  startAt: string;
  endAt: string;
  timezone: string;
  isMaster: boolean;
  ticketsRemaining: number | null;
}
interface RpcExpBrand {
  id: string;
  slug: string;
  name: string;
  bio: string | null;
  coverMediaUrl: string | null;
  coverMediaType: string | null;
  coverHue: number | null;
  verified: boolean;
  themeColor: unknown;
  themeFont: unknown;
  themeAnimation: unknown;
  themeGradient?: unknown;
}
interface RpcExpPayload {
  id: string;
  brandId: string;
  brandSlug: string;
  experienceSlug: string;
  title: string;
  description: string | null;
  status: string;
  visibility: string;
  timezone: string;
  currency: string;
  coverMediaUrl: string | null;
  coverMediaType: string | null;
  coverMediaAlt: string | null;
  // issue #868 [cover-gallery] — RPC json coverGallery key (default []).
  coverGallery?: OfferingGalleryImage[] | null;
  venueText: string | null;
  isRecurring: boolean;
  isMultiDate: boolean;
  recurrenceRules: unknown;
  intents: unknown;
  hideAddressUntilTicket: boolean;
  themeColorOverride: unknown;
  themeFontOverride: unknown;
  themeAnimationOverride: unknown;
  themeGradientOverride?: unknown;
  brand: RpcExpBrand;
  stops: RpcExpStop[];
  ticket: RpcExpTicket | null;
  /** issue #3281 R2 — additive options[] when the public RPC emits them. */
  options?: RpcExpTicket[] | null;
  dates: RpcExpDate[];
  bookable: boolean;
  /**
   * #4518 — carried by `/api/experience-checkout-bundle` only, and only for a
   * sale open to everyone. Never `brandCanCollect`: `bookable` above is the
   * server's answer already.
   */
  checkoutAccessMode?: unknown;
  /**
   * issue #3284 — `null` = no published terms; ABSENT (a pre-#3284 server or a
   * cached body) = unknown. Read only through readRefundPolicyState.
   */
  refundPolicy?: unknown;
  /** issue #3281 R3 — additive when the public RPC emits them. */
  capacityScope?: string | null;
  spacingMinutes?: number | null;
  minNoticeMinutes?: number | null;
}

function mapRpcPayload(p: RpcExpPayload): PublicExperiencePayload {
  const brand: PublicExperienceBrand = {
    id: p.brand.id,
    slug: p.brand.slug,
    name: p.brand.name,
    bio: p.brand.bio ?? null,
    coverMediaUrl: p.brand.coverMediaUrl ?? null,
    coverMediaType: normalizeCoverType(p.brand.coverMediaType),
    coverHue: typeof p.brand.coverHue === "number" ? p.brand.coverHue : null,
    theme: asThemeInput(
      p.brand.themeColor,
      p.brand.themeFont,
      p.brand.themeAnimation,
      p.brand.themeGradient,
    ),
  };

  const t = p.ticket;
  const ticket: PublicExperienceTicket | null =
    t !== null ? mapRpcTicket(t, p.currency ?? "USD") : null;
  const options: PublicExperienceTicket[] | undefined = Array.isArray(p.options)
    ? p.options.map((opt) => mapRpcTicket(opt, p.currency ?? "USD"))
    : undefined;

  const experience: PublicExperience = {
    id: p.id,
    brandId: p.brandId,
    brandSlug: p.brandSlug,
    title: p.title,
    slug: p.experienceSlug,
    description: p.description ?? null,
    status: p.status,
    visibility: p.visibility,
    timezone: p.timezone ?? "UTC",
    coverMediaUrl: p.coverMediaUrl ?? null,
    coverMediaAlt: p.coverMediaAlt ?? null,
    coverMediaType: normalizeCoverType(p.coverMediaType),
    // issue #868 [cover-gallery] — additive; [] on legacy/absent (rule 9).
    coverGallery: Array.isArray(p.coverGallery) ? p.coverGallery : [],
    venueText: p.venueText ?? null,
    whenMode: deriveWhenMode(p.isRecurring === true, p.isMultiDate === true),
    recurrenceRule: firstRecurrenceRule(p.recurrenceRules),
    stops: (p.stops ?? []).map((s) => ({
      id: s.id,
      stopOrder: s.stopOrder,
      placeName: s.placeName ?? "",
      address: s.address ?? "",
      imageUrls: Array.isArray(s.imageUrls)
        ? s.imageUrls.filter((u): u is string => typeof u === "string")
        : [],
      startTime: s.startTime ?? null,
      ...(normalizeStopStartOffset(s.startOffsetMinutes ?? s.start_offset_minutes) !==
      null
        ? {
            startOffsetMinutes: normalizeStopStartOffset(
              s.startOffsetMinutes ?? s.start_offset_minutes,
            ),
          }
        : {}),
      ...stopAddressFields(s.addressVisibility, s.areaLine),
      description:
        typeof s.description === "string" && s.description.length > 0
          ? s.description
          : null,
      lat: typeof s.lat === "number" ? s.lat : null,
      lng: typeof s.lng === "number" ? s.lng : null,
    })),
    ticket,
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    dates: (p.dates ?? []).map((d) => ({
      id: d.id,
      startAt: d.startAt,
      endAt: d.endAt,
      timezone: d.timezone ?? p.timezone ?? "UTC",
      isMaster: d.isMaster === true,
      ticketsRemaining: d.ticketsRemaining ?? null,
    })),
    intents: readIntents(p.intents),
    themeOverrides: asThemeInput(
      p.themeColorOverride,
      p.themeFontOverride,
      p.themeAnimationOverride,
      p.themeGradientOverride,
    ),
    bookable: p.bookable !== false,
    // issue #3284 — absent key → unknown; null → none; a valid policy → set.
    refundPolicyState: readRefundPolicyState(p),
    ...(p.capacityScope === "total" ||
    p.capacityScope === "per_day" ||
    p.capacityScope === "per_start"
      ? { capacityScope: p.capacityScope }
      : {}),
    ...(typeof p.spacingMinutes === "number"
      ? { spacingMinutes: p.spacingMinutes }
      : {}),
    ...(typeof p.minNoticeMinutes === "number"
      ? { minNoticeMinutes: p.minNoticeMinutes }
      : {}),
  };

  return { experience, brand };
}

/**
 * Resolve one published experience by (brandSlug, experienceSlug) via the canonical
 * anon RPC. Returns null when the brand/experience is missing, not an experience, or
 * not live (draft → never leaks). Mirrors useConsumerTripDetail's RPC read.
 */
const isExperienceRpcPayload = (value: unknown): value is RpcExpPayload => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as {
    id?: unknown;
    experienceSlug?: unknown;
    brand?: { id?: unknown; slug?: unknown } | null;
    stops?: unknown;
    dates?: unknown;
  };
  return (
    typeof v.id === "string" &&
    typeof v.experienceSlug === "string" &&
    Array.isArray(v.stops) &&
    Array.isArray(v.dates) &&
    typeof v.brand === "object" &&
    v.brand !== null &&
    typeof v.brand.id === "string" &&
    typeof v.brand.slug === "string"
  );
};

export async function getPublicExperienceBySlug(
  brandSlug: string,
  experienceSlug: string,
): Promise<PublicExperiencePayload | null> {
  // #426 G1 — web prefers the CDN-cached Host API (#2879 mirror); native and
  // cache misses keep the canonical SECURITY DEFINER RPC.
  if (typeof document !== "undefined") {
    try {
      const url =
        `/api/experience-checkout-bundle?brandSlug=${encodeURIComponent(brandSlug)}` +
        `&experienceSlug=${encodeURIComponent(experienceSlug)}`;
      const response = await fetch(url);
      if (response.status === 404) return null;
      if (response.ok) {
        const data: unknown = await response.json();
        if (!isExperienceRpcPayload(data)) {
          // Malformed body is a REAL defect — do not hide it behind RPC fallback
          // (same contract as publicEventsService invalid_direct_event_checkout_bundle).
          throw new Error("invalid_experience_checkout_bundle");
        }
        // #4518 — "this sale is open to everyone" rode in from our own site,
        // so the eligibility read starts from it (and still re-reads).
        if (data.checkoutAccessMode === "unrestricted") {
          noteUnrestrictedCheckout(data.id);
        }
        try {
          return mapRpcPayload(data);
        } catch {
          // Mapper throws on nested shape defects that slipped the guard —
          // still a broken CDN contract, never a silent RPC fallback.
          throw new Error("invalid_experience_checkout_bundle");
        }
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "invalid_experience_checkout_bundle"
      ) {
        throw error;
      }
      // Transport failure → fall through to PostgREST (same as event bundle).
    }
  }

  const { data, error } = await supabase.rpc("pg_public_experience_by_slug", {
    p_brand_slug: brandSlug,
    p_experience_slug: experienceSlug,
  });
  if (error !== null) throw error;
  if (data === null || data === undefined) return null;
  return mapRpcPayload(data as RpcExpPayload);
}

const PUBLIC_EXPERIENCE_EVENT_SELECT =
  "id,brand_id,title,description,slug,status,visibility,timezone,theme,theme_color_override,theme_font_override,theme_animation_override,theme_gradient_override,cover_media_url,cover_media_type,is_recurring,is_multi_date,recurrence_rules,experience_intents, brands(id, slug, name, description, cover_media_url, cover_media_type, cover_hue)";

/**
 * Resolve one published experience by its event-row id (for the checkout
 * chain). Mirrors getPublicTripById. Returns null when missing / not an
 * experience / not live.
 */
export async function getPublicExperienceById(
  eventId: string,
): Promise<PublicExperiencePayload | null> {
  // COMMS-0009 / P0-1: the embedded brands(...) select carries only anon-readable
  // cover columns — NOT theme_* (anon 401 `42501`). The brand theme is sourced
  // from the anon-safe `business_public_events_view` below.
  // #2489 — NAMED COLUMNS, not a star, for the same reason as the trip resolver: this
  // runs as `anon` on the public experience checkout chain, and the star pulled the
  // exact pin and the combined street string on every screen although the mapper reads
  // neither. An experience's own stop addresses are unaffected — they live in the
  // sidecar and are gated there.
  const eventResp = await supabase
    .from("events")
    .select(PUBLIC_EXPERIENCE_EVENT_SELECT)
    .eq("id", eventId)
    .eq("event_type", "experience")
    .in("status", PUBLIC_STATUSES as unknown as string[])
    .is("deleted_at", null)
    .maybeSingle();
  if (eventResp.error) throw eventResp.error;
  if (eventResp.data === null) return null;
  const event = eventResp.data;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawBrand = (event as any).brands;
  const brandRow = Array.isArray(rawBrand) ? rawBrand[0] : rawBrand;
  if (brandRow === null || brandRow === undefined) return null;
  // COMMS-0009 / P0-1 — brand theme from the anon-safe view, keyed by this
  // experience row (brand_slug + slug), never from brands.theme_*.
  const brandTheme = await fetchBrandThemeFromView(
    brandRow.slug as string,
    event.slug as string,
  );
  const brand: PublicExperienceBrand = mapBrand(brandRow, brandTheme);

  const sidecars = await loadExperienceSidecars(
    eventId,
    brandRow.slug as string,
    event.slug as string,
  );
  // ORCH-1076 — resolve buyer-readiness for PAID experiences.
  const isPaid = ticketsArePaidOnline(sidecars.tickets);
  const bookable = await resolveBookable(brand.id, isPaid);
  return {
    experience: mapExperience({ event, brand, ...sidecars, bookable }),
    brand,
  };
}
