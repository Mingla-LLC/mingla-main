/**
 * experienceDetailService — META-ORCH-1059 Sub-B.
 *
 * Loads a SINGLE experience (event_type='experience') events-row plus its
 * stops, the single ticket, and any materialised dates, for the operator
 * dashboard + edit screens. Mirrors tripsService.getTrip's shape but adapted
 * to the experience model (stops + one-ticket + date model).
 *
 * Defensive `event_type='experience'` filter (mirrors the tr2 audit contract):
 * a non-experience row resolves to null so the experience dashboard never
 * renders an event/trip row.
 */

import { supabase } from "./supabase";
import type { ThemeInput } from "@mingla/offering-rendering";
import { themeOverridesFromColumns } from "./offeringTheme";
import type { RecurrenceRule } from "../store/draftEventStore";
import type { RefundPolicy } from "./refundPolicyService";
// issue #3284 — the pure refund-terms shape check (deep specifier: a partial
// barrel mock cannot blank it).
import { parseOfferingRefundPolicy } from "@mingla/offering-rendering/offeringRefundPolicy";
import {
  parseStopAddressVisibility,
  type StopAddressVisibility,
} from "@mingla/offering-rendering/experienceStopAddress";
import {
  asExperienceIntent,
  normalizeExperienceIntents,
  type ExperienceIntentId,
} from "../constants/experienceIntents";

export interface ExperienceStopRow {
  id: string;
  stopOrder: number;
  placeId: string | null;
  placeName: string;
  address: string;
  city: string | null;
  region: string | null;
  countryCode: string | null;
  lat: number | null;
  lng: number | null;
  imageUrls: string[];
  startTime: string | null;
  /** issue #3281 R3 — minutes after guest start (open-hours). */
  startOffsetMinutes?: number | null;
  /**
   * issue #3281 3d — who sees this stop's street. Absent when the row carried
   * no known value (the wizard then sends no key and the server keeps it).
   */
  addressVisibility?: StopAddressVisibility;
  priceCents: number;
  /** META-ORCH-1059 CHANGE 3 — per-stop blurb (experience_stops.ai_description). */
  description: string;
}

export interface ExperienceTicketRow {
  id: string;
  name: string;
  priceCents: number;
  currency: string;
  quantityTotal: number | null;
  isUnlimited: boolean;
  isFree: boolean;
  /** issue #3281 R2 — person | group | block (defaults person for legacy). */
  priceBasis?: "person" | "group" | "block";
  blockMinutes?: number | null;
  minBlocks?: number | null;
  maxBlocks?: number | null;
  groupMax?: number | null;
  isHidden?: boolean;
  /** Confirmed sold admissions for this option (locks price/unit in the wizard). */
  soldCount?: number;
}

export interface ExperienceDateRow {
  id: string;
  startAt: string;
  endAt: string;
  timezone: string;
  isMaster: boolean;
}

export type ExperienceWhenMode = "single" | "recurring" | "multi_date";

/**
 * META-ORCH-1059 BUG 1 — the RAW When inputs the operator picked, persisted to
 * theme.experience_meta.when_draft on EVERY save so a DRAFT round-trips its
 * date/time (event_dates is materialised publish-only, so a draft has none).
 * Mirrors the biz RPC payload shape.
 */
export interface ExperienceWhenDraft {
  whenMode: ExperienceWhenMode;
  when: { date: string | null; doorsOpen: string | null; endsAt: string | null } | null;
  multiDates: Array<{ date: string; startTime: string; endTime: string }> | null;
  recurrenceRule: RecurrenceRule | null;
  timezone: string | null;
}

export interface ExperienceDetail {
  id: string;
  brandId: string;
  brandSlug: string | null;
  title: string;
  slug: string;
  description: string | null;
  status: "draft" | "scheduled" | "live" | "ended" | "cancelled";
  visibility: string;
  currency: string;
  timezone: string;
  coverMediaUrl: string | null;
  /** #1719 — optional only so historical fixtures remain source-compatible. */
  coverMediaPosterUrl?: string | null;
  coverMediaType: "image" | "video" | "gif" | null;
  locationMode: "single" | "per_stop" | null;
  pricingMode: "whole" | "per_stop" | null;
  wholePriceCents: number | null;
  isRecurring: boolean;
  isMultiDate: boolean;
  recurrenceRule: RecurrenceRule | null;
  whenMode: ExperienceWhenMode;
  /**
   * META-ORCH-1059 BUG 1 — the raw When selection persisted on the row
   * (theme.experience_meta.when_draft). Edit-mode prefers this for the date/
   * time so a DRAFT (which has no materialised event_dates) round-trips its
   * When. Null only for rows saved before this migration.
   */
  whenDraft: ExperienceWhenDraft | null;
  venueText: string | null;
  /**
   * META-ORCH-1059 — curated vibes (MULTI; events.experience_intents text[]).
   * Normalised + deduped to the canonical 4-id order; legacy/removed ids dropped.
   */
  experienceIntents: ExperienceIntentId[];
  /**
   * META-ORCH-1059 — DEPRECATED back-compat singular (events.experience_intent
   * mirror = experienceIntents[0]). Prefer experienceIntents.
   */
  experienceIntent: ExperienceIntentId | null;
  stops: ExperienceStopRow[];
  ticket: ExperienceTicketRow | null;
  /** issue #3281 R2 — all sellable options (ticket first = default). */
  tickets?: ExperienceTicketRow[];
  /**
   * issue #3645 bundle 2C — the host's paid/free choice (experienceIsFree,
   * the same rule as the server's issue_3645_experience_is_free). Optional
   * only so historical fixtures remain source-compatible; read it instead of
   * `ticket.isFree`, which is the first option's price, not the choice.
   */
  isFree?: boolean;
  dates: ExperienceDateRow[];
  /**
   * #1022 — raw theme override. null = fully inherited from the brand.
   * biz_create_experience / biz_publish_experience write ZERO theme columns
   * (orchestrator-verified), so this is persisted client-side via
   * patchOfferingTheme, never through a publish payload key.
   *
   * OPTIONAL so existing (append-only) ExperienceDetail constructions stay
   * valid; every read site goes through `normalizeThemeOverrides`, which
   * treats `undefined` and `null` identically as "fully inherited".
   */
  themeOverrides?: ThemeInput | null;
  /**
   * issue #3284 [refund terms] — `events.refund_policy`: the organiser's refund
   * terms, or null for none. Seeds the wizard's Pricing refund card in draft-edit
   * and live-edit. OPTIONAL for the same reason as `themeOverrides` (existing
   * append-only constructions stay valid); the wizard reads `?? null`.
   */
  refundPolicy?: RefundPolicy | null;
  /** issue #3281 R3 — total | per_day | per_start. */
  capacityScope?: "total" | "per_day" | "per_start";
  /** issue #3281 R3 — start grid minutes. */
  bookingSpacingMinutes?: number;
  /** issue #3281 R3 — min notice minutes. */
  minNoticeMinutes?: number;
}

interface RawEventRow {
  id: string;
  brand_id: string;
  title: string;
  slug: string;
  description: string | null;
  status: string;
  visibility: string;
  currency: string | null;
  timezone: string | null;
  cover_media_url: string | null;
  cover_media_poster_url: string | null;
  cover_media_type: string | null;
  location_mode: string | null;
  pricing_mode: string | null;
  experience_intent: string | null;
  experience_intents: string[] | null;
  whole_price_cents: number | null;
  is_recurring: boolean | null;
  is_multi_date: boolean | null;
  recurrence_rules: unknown;
  event_type: string;
  theme: Record<string, unknown> | null;
  // #1022 — theme override columns (scalar, NOT the `theme` JSONB).
  theme_color_override?: string | null;
  theme_font_override?: string | null;
  theme_animation_override?: string | null;
  theme_gradient_override?: string | null;
  // issue #3284 — events.refund_policy (jsonb).
  refund_policy?: unknown;
  // issue #3281 R3
  capacity_scope?: string | null;
  booking_spacing_minutes?: number | null;
  min_notice_minutes?: number | null;
  brands: { slug: string | null } | { slug: string | null }[] | null;
}

function normalizeCoverType(value: string | null): "image" | "video" | "gif" | null {
  return value === "image" || value === "video" || value === "gif" ? value : null;
}

function normalizeStatus(value: string): ExperienceDetail["status"] {
  switch (value) {
    case "draft":
    case "scheduled":
    case "live":
    case "ended":
    case "cancelled":
      return value;
    default:
      return "draft";
  }
}

function firstRecurrenceRule(raw: unknown): RecurrenceRule | null {
  // events.recurrence_rules is a jsonb array of rules; experiences use one.
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "object") {
    return raw[0] as RecurrenceRule;
  }
  if (raw !== null && typeof raw === "object" && "preset" in (raw as object)) {
    return raw as RecurrenceRule;
  }
  return null;
}

function deriveWhenMode(isRecurring: boolean, isMultiDate: boolean): ExperienceWhenMode {
  if (isRecurring) return "recurring";
  if (isMultiDate) return "multi_date";
  return "single";
}

/**
 * META-ORCH-1059 BUG 1 — parse theme.experience_meta.when_draft into the typed
 * shape. Tolerant: any missing/malformed field degrades to null rather than
 * throwing, so a partial draft still hydrates what it can.
 */
function parseWhenDraft(meta: Record<string, unknown>): ExperienceWhenDraft | null {
  const raw = meta.when_draft;
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const mode = obj.whenMode;
  const whenMode: ExperienceWhenMode =
    mode === "recurring" || mode === "multi_date" ? mode : "single";

  let when: ExperienceWhenDraft["when"] = null;
  if (obj.when !== null && typeof obj.when === "object") {
    const w = obj.when as Record<string, unknown>;
    when = {
      date: typeof w.date === "string" ? w.date : null,
      doorsOpen: typeof w.doorsOpen === "string" ? w.doorsOpen : null,
      endsAt: typeof w.endsAt === "string" ? w.endsAt : null,
    };
  }

  let multiDates: ExperienceWhenDraft["multiDates"] = null;
  if (Array.isArray(obj.multiDates)) {
    multiDates = obj.multiDates
      .filter((e): e is Record<string, unknown> => e !== null && typeof e === "object")
      .map((e) => ({
        date: typeof e.date === "string" ? e.date : "",
        startTime: typeof e.startTime === "string" ? e.startTime : "",
        endTime: typeof e.endTime === "string" ? e.endTime : "",
      }))
      .filter((e) => e.date.length > 0);
  }

  return {
    whenMode,
    when,
    multiDates,
    recurrenceRule: firstRecurrenceRule(obj.recurrence_rules),
    timezone: typeof obj.timezone === "string" ? obj.timezone : null,
  };
}

function brandSlugOf(brands: RawEventRow["brands"]): string | null {
  if (brands === null) return null;
  if (Array.isArray(brands)) return brands[0]?.slug ?? null;
  return brands.slug ?? null;
}

/**
 * Loads one experience (events-row + stops + single ticket + dates). Returns
 * null when the id is missing, the row is not an experience, or it's deleted.
 */
const EXPERIENCE_DETAIL_SELECT =
  "id, brand_id, title, slug, description, status, visibility, currency, timezone, cover_media_url, cover_media_poster_url, cover_media_type, location_mode, pricing_mode, experience_intent, experience_intents, whole_price_cents, is_recurring, is_multi_date, recurrence_rules, event_type, theme, theme_color_override, theme_font_override, theme_animation_override, theme_gradient_override, refund_policy, capacity_scope, booking_spacing_minutes, min_notice_minutes, brands(slug)";

/**
 * issue #3645 bundle 2C — whether an experience is free, the same rule as the
 * server's issue_3645_experience_is_free: any live option priced above 0
 * means paid; else the host's stored choice (theme.experience_meta.is_free);
 * else the derived value for rows saved before the choice was stored (the
 * first option, then a whole price of 0). Where the server reads unknown
 * (NULL: no ticket and no whole price) this answers false, as the writers
 * treat a missing is_free (COALESCE(is_free, false)): the wizard then asks
 * for a price or the free switch.
 */
export function experienceIsFree(
  storedChoice: unknown,
  tickets: readonly { priceCents: number; isFree: boolean }[],
  wholePriceCents: number | null,
): boolean {
  if (tickets.some((t) => t.priceCents > 0)) return false;
  if (typeof storedChoice === "boolean") return storedChoice;
  const first = tickets[0];
  return first !== undefined ? first.isFree : wholePriceCents === 0;
}

export async function getExperienceDetail(
  eventId: string,
): Promise<ExperienceDetail | null> {
  const { data: row, error } = await supabase
    .from("events")
    // #1022 — this select is EXPLICIT (not a star), so the theme override
    // columns must be named here or the wizard cannot display what is set.
    .select(EXPERIENCE_DETAIL_SELECT)
    .eq("id", eventId)
    .eq("event_type", "experience")
    .is("deleted_at", null)
    .maybeSingle();

  if (error) throw error;
  if (row === null) return null;

  const raw = row as RawEventRow;

  const [{ data: stopRows, error: stopsErr }, { data: ticketRows, error: ticketsErr }, { data: dateRows, error: datesErr }] =
    await Promise.all([
      supabase
        .from("experience_stops")
        .select(
          "id, stop_order, place_id, place_name, address, city, region, country_code, lat, lng, image_urls, start_time, start_offset_minutes, address_visibility, price_cents, ai_description",
        )
        .eq("event_id", eventId)
        .order("stop_order", { ascending: true }),
      supabase
        .from("ticket_types")
        .select(
          "id, name, price_cents, currency, quantity_total, is_unlimited, is_free, is_hidden, price_basis, block_minutes, min_blocks, max_blocks, group_max",
        )
        .eq("event_id", eventId)
        .is("deleted_at", null)
        .order("display_order", { ascending: true }),
      supabase
        .from("event_dates")
        .select("id, start_at, end_at, timezone, is_master")
        .eq("event_id", eventId)
        .order("start_at", { ascending: true }),
    ]);

  if (stopsErr) throw stopsErr;
  if (ticketsErr) throw ticketsErr;
  if (datesErr) throw datesErr;

  const theme = raw.theme ?? {};
  const meta = (theme.experience_meta as Record<string, unknown> | undefined) ?? {};
  const venueText = typeof meta.venue_text === "string" && meta.venue_text.length > 0
    ? meta.venue_text
    : (stopRows ?? [])[0]?.address ?? null;

  const isRecurring = raw.is_recurring === true;
  const isMultiDate = raw.is_multi_date === true;

  const mapTicket = (ticket: {
    id: string;
    name: string;
    price_cents: number;
    currency: string;
    quantity_total: number | null;
    is_unlimited: boolean | null;
    is_free: boolean | null;
    is_hidden?: boolean | null;
    price_basis?: string | null;
    block_minutes?: number | null;
    min_blocks?: number | null;
    max_blocks?: number | null;
    group_max?: number | null;
  }): ExperienceTicketRow => {
    const basis =
      ticket.price_basis === "group" || ticket.price_basis === "block"
        ? ticket.price_basis
        : "person";
    return {
      id: ticket.id,
      name: ticket.name,
      priceCents: ticket.price_cents,
      currency: ticket.currency,
      quantityTotal: ticket.quantity_total,
      isUnlimited: ticket.is_unlimited === true,
      isFree: ticket.is_free === true,
      priceBasis: basis,
      blockMinutes: ticket.block_minutes ?? null,
      minBlocks: ticket.min_blocks ?? null,
      maxBlocks: ticket.max_blocks ?? null,
      groupMax: ticket.group_max ?? null,
      isHidden: ticket.is_hidden === true,
    };
  };

  const ticketIds = (ticketRows ?? []).map((t: { id: string }) => t.id);
  const soldByType = new Map<string, number>();
  if (ticketIds.length > 0) {
    const { data: soldRows, error: soldErr } = await supabase
      .from("tickets")
      .select("ticket_type_id")
      .in("ticket_type_id", ticketIds)
      .not("status", "in", "(void,refunded)");
    if (soldErr) throw soldErr;
    for (const row of soldRows ?? []) {
      const tid = (row as { ticket_type_id: string }).ticket_type_id;
      soldByType.set(tid, (soldByType.get(tid) ?? 0) + 1);
    }
  }

  const tickets = (ticketRows ?? []).map((row) => {
    const mapped = mapTicket(row);
    return {
      ...mapped,
      soldCount: soldByType.get(mapped.id) ?? 0,
    };
  });
  const ticket = tickets[0];

  return {
    isFree: experienceIsFree(meta.is_free, tickets, raw.whole_price_cents),
    id: raw.id,
    brandId: raw.brand_id,
    brandSlug: brandSlugOf(raw.brands),
    title: raw.title,
    slug: raw.slug,
    description: raw.description,
    status: normalizeStatus(raw.status),
    visibility: raw.visibility,
    currency: raw.currency ?? "USD",
    timezone: raw.timezone ?? "UTC",
    coverMediaUrl: raw.cover_media_url,
    coverMediaPosterUrl: raw.cover_media_poster_url,
    coverMediaType: normalizeCoverType(raw.cover_media_type),
    // #1022 — read the theme back off the columns so the wizard can display it.
    themeOverrides: themeOverridesFromColumns(raw),
    // issue #3284 — the refund terms. A value the database could never store
    // reads as null here; the server owner still gates every write against the
    // real stored value.
    refundPolicy: parseOfferingRefundPolicy(raw.refund_policy ?? null),
    locationMode:
      raw.location_mode === "single" || raw.location_mode === "per_stop"
        ? raw.location_mode
        : null,
    pricingMode:
      raw.pricing_mode === "whole" || raw.pricing_mode === "per_stop"
        ? raw.pricing_mode
        : null,
    wholePriceCents: raw.whole_price_cents,
    isRecurring,
    isMultiDate,
    recurrenceRule: firstRecurrenceRule(raw.recurrence_rules),
    whenMode: deriveWhenMode(isRecurring, isMultiDate),
    whenDraft: parseWhenDraft(meta),
    venueText,
    // META-ORCH-1059 — prefer the array; fall back to the singular mirror for
    // any row written before the multi migration backfilled experience_intents.
    experienceIntents: ((): ExperienceIntentId[] => {
      const fromArray = normalizeExperienceIntents(raw.experience_intents);
      if (fromArray.length > 0) return fromArray;
      const single = asExperienceIntent(raw.experience_intent);
      return single !== null ? [single] : [];
    })(),
    experienceIntent: asExperienceIntent(raw.experience_intent),
    stops: (stopRows ?? []).map((s) => ({
      id: s.id,
      stopOrder: s.stop_order,
      placeId: s.place_id,
      placeName: s.place_name,
      address: s.address,
      city: s.city,
      region: s.region,
      countryCode: s.country_code,
      lat: s.lat,
      lng: s.lng,
      imageUrls: Array.isArray(s.image_urls) ? s.image_urls : [],
      startTime: s.start_time,
      startOffsetMinutes:
        typeof s.start_offset_minutes === "number"
          ? s.start_offset_minutes
          : null,
      ...((): { addressVisibility?: StopAddressVisibility } => {
        const visibility = parseStopAddressVisibility(
          (s as { address_visibility?: unknown }).address_visibility,
        );
        return visibility === null ? {} : { addressVisibility: visibility };
      })(),
      priceCents: s.price_cents,
      description: typeof s.ai_description === "string" ? s.ai_description : "",
    })),
    ticket: ticket ?? null,
    tickets,
    dates: (dateRows ?? []).map((d) => ({
      id: d.id,
      startAt: d.start_at,
      endAt: d.end_at,
      timezone: d.timezone,
      isMaster: d.is_master === true,
    })),
    capacityScope:
      raw.capacity_scope === "per_day" || raw.capacity_scope === "per_start"
        ? raw.capacity_scope
        : "total",
    bookingSpacingMinutes:
      typeof raw.booking_spacing_minutes === "number"
        ? raw.booking_spacing_minutes
        : 30,
    minNoticeMinutes:
      typeof raw.min_notice_minutes === "number"
        ? raw.min_notice_minutes
        : 120,
  };
}

/** #1973 — guarded scheduled→draft lifecycle owner shared by web/iOS/Android. */
export async function unpublishExperienceToDraft(
  eventId: string,
  expectedRevision?: string | null,
): Promise<ExperienceDetail> {
  const { data, error } = await supabase.rpc("business_unpublish_experience_to_draft", {
    p_event_id: eventId,
    p_expected_revision: expectedRevision ?? null,
  });
  if (error) throw error;
  const graph = data as { event?: { id?: string; status?: string } } | null;
  if (graph?.event?.id !== eventId || graph.event.status !== "draft") {
    throw new Error("Experience was not returned to draft.");
  }
  const detail = await getExperienceDetail(eventId);
  if (detail === null || detail.status !== "draft") {
    throw new Error("Experience draft readback failed.");
  }
  return detail;
}
