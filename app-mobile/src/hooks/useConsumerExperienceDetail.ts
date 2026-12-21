/**
 * useConsumerExperienceDetail — ORCH-1183 [experience-standardize].
 *
 * The consumer by-slug experience read. Reads the SAME canonical anon RPC the
 * business/web experience page reads — `pg_public_experience_by_slug(p_brand_slug,
 * p_experience_slug)` (SECURITY DEFINER, GRANT anon) — so a cold deep-link
 * /exp/{brandSlug}/{experienceSlug} resolves the FULL detail directly by slug (no
 * deck seed required). Mirrors useConsumerTripDetail's RPC read.
 *
 * The consumer EXPERIENCE flow has TWO entry points (both kept working):
 *   • the DECK seed path (BusinessEventCard via mergedDiscover/venueExperienceMapping)
 *     — the existing discover→experience open; the screen maps the seed.
 *   • this BY-SLUG path — the new cold deep-link route.
 * Both feed the SAME shared <ExperienceOfferingBody> via the per-surface adapter.
 *
 * NEVER `.from('brands')` / `.from('tickets')` — the definer RPC is the anon-safe
 * path (COMMS-0009 / I-ANON-BRANDS-VIA-DEFINER-VIEW).
 */

import { useQuery } from "@tanstack/react-query";

import { supabase } from "../services/supabase";
// issue #868 [cover-gallery] — ADDITIONAL image/GIF items (pg_public_experience_by_slug
// already returns coverGallery from Pass 1 §C.1).
import type { OfferingGalleryImage } from "@mingla/offering-rendering";
// issue #3284 — the three-state refund-terms reader, by DEEP specifier (pure; a
// partial barrel mock cannot blank it).
import {
  readRefundPolicyState,
  type RefundPolicyReadState,
} from "@mingla/offering-rendering/offeringRefundPolicy";
// #4969 — the ONE ended verdict (I-4969-ONE-ENDED-RULE), by deep specifier.
import { offeringAcquisitionState } from "@mingla/offering-rendering/offeringCurrency";
import {
  parseStopAddressVisibility,
  type StopAddressVisibility,
} from "@mingla/offering-rendering/experienceStopAddress";

export type ConsumerExperienceWhenMode = "single" | "recurring" | "multi_date";

export interface ConsumerExperienceStop {
  id: string;
  stopOrder: number;
  placeName: string | null;
  /** Address-privacy-aware (RPC NULLs it when the brand hides the street). */
  address: string | null;
  description: string | null;
  startTime: string | null;
  /** issue #3281 R3 — minutes after the booked start (open-hours stops). */
  startOffsetMinutes?: number | null;
  /**
   * issue #3281 3d — who sees this stop's street. Absent on an older reader:
   * the shared spine reads that as today's rule.
   */
  addressVisibility?: StopAddressVisibility;
  /** issue #3281 3d — "Lekki, NG" for a withheld stop; null when unknown. */
  areaLine?: string | null;
  lat: number | null;
  lng: number | null;
  imageUrls: string[];
}

/**
 * issue #3281 3d — the reader's per-stop address choice + area line. An
 * unknown or absent choice is left out, so the spine keeps today's rule.
 */
export const consumerStopAddressFields = (
  visibility: unknown,
  areaLine: unknown,
): Pick<ConsumerExperienceStop, "addressVisibility" | "areaLine"> => {
  const parsed = parseStopAddressVisibility(visibility);
  return {
    ...(parsed !== null ? { addressVisibility: parsed } : {}),
    ...(typeof areaLine === "string" && areaLine.trim().length > 0 ? { areaLine } : {}),
  };
};

export type ConsumerExperiencePriceBasis = "person" | "group" | "block";

export interface ConsumerExperienceTicket {
  ticketTypeId: string;
  /** #3281 S2 — the reader's raw `extras` for this ticket (public block). */
  buyerExtras?: unknown;
  name: string;
  priceCents: number;
  /** Server fee-grossed all-in (CENTS); null = free / RPC miss → base fallback. */
  priceAllInCents: number | null;
  salePriceCents?: number | null;
  saleAllInCents?: number | null;
  saleEndsAt?: string | null;
  saleName?: string | null;
  saleRemaining?: number | null;
  currency: string;
  quantityTotal: number | null;
  isUnlimited: boolean;
  isFree: boolean;
  ticketsRemaining: number | null;
  /** issue #3281 R2 — unit beside the price (absent → person). */
  priceBasis?: ConsumerExperiencePriceBasis;
  blockMinutes?: number | null;
  minBlocks?: number | null;
  maxBlocks?: number | null;
  groupMax?: number | null;
}

export interface ConsumerExperienceOccurrence {
  eventDateId: string;
  startAt: string;
  endAt: string;
  timezone: string;
  remaining: number | null;
}

export interface ConsumerExperienceDetail {
  experienceId: string;
  experienceSlug: string;
  brandId: string;
  brandSlug: string;
  brandName: string;
  brandVerified: boolean;
  brandCoverMediaUrl: string | null;
  brandCoverMediaType: "image" | "video" | "gif" | null;
  brandCoverHue: number | null;
  title: string;
  description: string | null;
  timezone: string;
  currency: string;
  coverMediaUrl: string | null;
  coverMediaAlt: string | null;
  coverMediaType: "image" | "video" | "gif" | null;
  /**
   * issue #868 [cover-gallery] — ADDITIONAL image/GIF gallery items, INDEPENDENT
   * of the cover fields. [] = single cover.
   */
  coverGallery: OfferingGalleryImage[];
  venueText: string | null;
  whenMode: ConsumerExperienceWhenMode;
  /** {preset, termination.kind} — the shared isOpenDailyExperience detector reads it. */
  isRecurring: boolean;
  recurrenceRule: {
    preset?: string;
    termination?: { kind?: string; count?: number; until?: string };
  } | null;
  intents: string[];
  stops: ConsumerExperienceStop[];
  ticket: ConsumerExperienceTicket | null;
  /** issue #3281 R2 — when the public RPC emits options[]; else omit. */
  options?: ConsumerExperienceTicket[];
  occurrences: ConsumerExperienceOccurrence[];
  /** issue #3281 R3 — how spots are counted (absent → total). */
  capacityScope?: "total" | "per_day" | "per_start";
  /** issue #3281 R3 — start grid minutes (absent → 30). */
  spacingMinutes?: number;
  /** issue #3281 R3 — earliest bookable start = now + notice (absent → 120). */
  minNoticeMinutes?: number;
  /** false → PAID experience whose brand can't charge → CTA disabled. */
  bookable: boolean;
  /**
   * issue #3284 — the organiser's published refund terms: set / none / unknown
   * (I-3284-UNKNOWN-IS-NOT-NONE). An absent `refundPolicy` key — a server from
   * before #3284 — is unknown and renders nothing.
   */
  refundPolicyState: RefundPolicyReadState;
  /** #4969 — the operator listing status (scheduled/live/ended/cancelled). */
  status: string | null;
  /**
   * issue #3284 — true when the experience has ended or is cancelled, so the
   * refund terms hide (nobody can cancel a past booking; a cancelled experience's
   * banner owns the refund message). #4969: decided by the shared verdict from
   * the dates' END (status alone never flips for a natural end), as of the read.
   */
  offeringClosed: boolean;
  // anon-safe brand theme (for the synchronous palette).
  brandTheme: {
    color: string | null;
    font: string | null;
    animation: string | null;
    colorOverride: string | null;
    fontOverride: string | null;
    animationOverride: string | null;
  } | null;
}

interface RpcStop {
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
  areaLine?: unknown;
  lat: number | null;
  lng: number | null;
  imageUrls: unknown;
}
interface RpcTicket {
  ticketTypeId: string;
  /** #3281 S2 — present only when the ticket has an add-on on sale. */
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
  priceBasis?: string | null;
  blockMinutes?: number | null;
  minBlocks?: number | null;
  maxBlocks?: number | null;
  groupMax?: number | null;
}
interface RpcDate {
  id: string;
  startAt: string;
  endAt: string;
  timezone: string;
  ticketsRemaining: number | null;
}
interface RpcBrand {
  id: string;
  slug: string;
  name: string;
  coverMediaUrl: string | null;
  coverMediaType: string | null;
  coverHue: number | null;
  verified: boolean;
  themeColor: string | null;
  themeFont: string | null;
  themeAnimation: string | null;
}
interface RpcPayload {
  id: string;
  brandId: string;
  brandSlug: string;
  experienceSlug: string;
  title: string;
  description: string | null;
  timezone: string;
  currency: string;
  coverMediaUrl: string | null;
  coverMediaType: string | null;
  coverMediaAlt: string | null;
  // issue #868 [cover-gallery] — RPC coverGallery json key (default []).
  coverGallery?: OfferingGalleryImage[] | null;
  venueText: string | null;
  isRecurring: boolean;
  isMultiDate: boolean;
  recurrenceRules: unknown;
  intents: unknown;
  themeColorOverride: string | null;
  themeFontOverride: string | null;
  themeAnimationOverride: string | null;
  brand: RpcBrand;
  stops: RpcStop[];
  ticket: RpcTicket | null;
  options?: RpcTicket[] | null;
  dates: RpcDate[];
  bookable: boolean;
  /** issue #3281 R3 — additive public settings (absent on older servers). */
  capacityScope?: unknown;
  spacingMinutes?: unknown;
  minNoticeMinutes?: unknown;
  /** issue #3284 — the reader's lifecycle status (scheduled/live/ended/cancelled). */
  status?: string | null;
  /** issue #3284 — null = no published terms; ABSENT = unknown. */
  refundPolicy?: unknown;
}

function coverType(raw: string | null): "image" | "video" | "gif" | null {
  return raw === "image" || raw === "video" || raw === "gif" ? raw : null;
}
function strOrNull(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}
function readIntents(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}
function firstRecurrenceRule(raw: unknown): ConsumerExperienceDetail["recurrenceRule"] {
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "object") {
    return raw[0] as ConsumerExperienceDetail["recurrenceRule"];
  }
  if (raw !== null && typeof raw === "object" && "preset" in (raw as object)) {
    return raw as ConsumerExperienceDetail["recurrenceRule"];
  }
  return null;
}

function parsePriceBasis(raw: unknown): ConsumerExperiencePriceBasis | undefined {
  if (raw === "person" || raw === "group" || raw === "block") return raw;
  return undefined;
}

function mapRpcTicket(
  t: RpcTicket,
  currencyFallback: string,
): ConsumerExperienceTicket {
  const priceBasis = parsePriceBasis(t.priceBasis);
  return {
    ticketTypeId: t.ticketTypeId,
    ...(t.extras !== undefined ? { buyerExtras: t.extras } : {}),
    name: t.name,
    priceCents: t.priceCents ?? 0,
    priceAllInCents:
      t.isFree === true || (t.priceCents ?? 0) === 0
        ? null
        : typeof t.allInCents === "number" && t.allInCents > 0
          ? t.allInCents
          : null,
    salePriceCents: t.saleBaseCents ?? null,
    saleAllInCents: t.saleAllInCents ?? null,
    saleEndsAt: t.saleEndsAt ?? null,
    saleName: t.saleName ?? null,
    saleRemaining: t.saleRemaining ?? null,
    currency: t.currency ?? currencyFallback,
    quantityTotal: t.quantityTotal ?? null,
    isUnlimited: t.isUnlimited === true,
    isFree: t.isFree === true || (t.priceCents ?? 0) === 0,
    ticketsRemaining: t.ticketsRemaining ?? null,
    ...(priceBasis !== undefined ? { priceBasis } : {}),
    ...(t.blockMinutes !== undefined ? { blockMinutes: t.blockMinutes } : {}),
    ...(t.minBlocks !== undefined ? { minBlocks: t.minBlocks } : {}),
    ...(t.maxBlocks !== undefined ? { maxBlocks: t.maxBlocks } : {}),
    ...(t.groupMax !== undefined ? { groupMax: t.groupMax } : {}),
  };
}

function mapPayload(p: RpcPayload): ConsumerExperienceDetail {
  const t = p.ticket;
  const options = Array.isArray(p.options)
    ? p.options.map((opt) => mapRpcTicket(opt, p.currency ?? "USD"))
    : undefined;
  return {
    experienceId: p.id,
    experienceSlug: p.experienceSlug,
    brandId: p.brandId,
    brandSlug: p.brand.slug,
    brandName: p.brand.name,
    brandVerified: p.brand.verified === true,
    brandCoverMediaUrl: p.brand.coverMediaUrl ?? null,
    brandCoverMediaType: coverType(p.brand.coverMediaType),
    brandCoverHue: typeof p.brand.coverHue === "number" ? p.brand.coverHue : null,
    title: p.title,
    description: p.description ?? null,
    timezone: p.timezone ?? "UTC",
    currency: p.currency ?? "USD",
    coverMediaUrl: p.coverMediaUrl ?? null,
    coverMediaAlt: p.coverMediaAlt ?? null,
    coverMediaType: coverType(p.coverMediaType),
    // issue #868 [cover-gallery] — additive; [] on legacy/absent (rule 9).
    coverGallery: Array.isArray(p.coverGallery) ? p.coverGallery : [],
    venueText: p.venueText ?? null,
    whenMode: p.isRecurring ? "recurring" : p.isMultiDate ? "multi_date" : "single",
    isRecurring: p.isRecurring === true,
    recurrenceRule: firstRecurrenceRule(p.recurrenceRules),
    intents: readIntents(p.intents),
    stops: (p.stops ?? []).map((s) => ({
      id: s.id,
      stopOrder: s.stopOrder,
      placeName: s.placeName ?? null,
      address: s.address ?? null,
      description: strOrNull(s.description),
      startTime: s.startTime ?? null,
      ...(typeof (s.startOffsetMinutes ?? s.start_offset_minutes) === "number" &&
      (s.startOffsetMinutes ?? s.start_offset_minutes)! >= 0
        ? {
            startOffsetMinutes: Math.round(
              (s.startOffsetMinutes ?? s.start_offset_minutes) as number,
            ),
          }
        : {}),
      ...consumerStopAddressFields(s.addressVisibility, s.areaLine),
      lat: typeof s.lat === "number" ? s.lat : null,
      lng: typeof s.lng === "number" ? s.lng : null,
      imageUrls: Array.isArray(s.imageUrls)
        ? s.imageUrls.filter((u): u is string => typeof u === "string")
        : [],
    })),
    ticket: t !== null ? mapRpcTicket(t, p.currency ?? "USD") : null,
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    occurrences: (p.dates ?? []).map((d) => ({
      eventDateId: d.id,
      startAt: d.startAt,
      endAt: d.endAt,
      timezone: d.timezone ?? p.timezone ?? "UTC",
      remaining: d.ticketsRemaining ?? null,
    })),
    bookable: p.bookable !== false,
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
    // issue #3284 — absent key → unknown; null → none; a valid policy → set.
    refundPolicyState: readRefundPolicyState(p),
    status: typeof p.status === "string" ? p.status : null,
    offeringClosed: (() => {
      const kind = offeringAcquisitionState(
        {
          status: p.status ?? null,
          isRecurring: p.isRecurring === true,
          occurrences: (p.dates ?? []).map((d) => ({
            id: d.id,
            startAt: d.startAt,
            endAt: d.endAt,
          })),
        },
        Date.now(),
        "fresh",
      ).kind;
      return kind === "ended" || kind === "cancelled";
    })(),
    brandTheme: {
      color: p.brand.themeColor ?? null,
      font: p.brand.themeFont ?? null,
      animation: p.brand.themeAnimation ?? null,
      colorOverride: p.themeColorOverride ?? null,
      fontOverride: p.themeFontOverride ?? null,
      animationOverride: p.themeAnimationOverride ?? null,
    },
  };
}

export const consumerExperienceDetailKeys = {
  all: ["consumerExperienceDetail"] as const,
  detail: (brandSlug: string, experienceSlug: string) =>
    [...consumerExperienceDetailKeys.all, brandSlug, experienceSlug] as const,
};

async function fetchExperienceDetail(
  brandSlug: string,
  experienceSlug: string,
): Promise<ConsumerExperienceDetail> {
  const { data, error } = await supabase.rpc("pg_public_experience_by_slug", {
    p_brand_slug: brandSlug,
    p_experience_slug: experienceSlug,
  });
  if (error !== null) throw error;
  if (data === null || data === undefined) {
    throw new Error("Experience not found or no longer available.");
  }
  return mapPayload(data as RpcPayload);
}

export interface UseConsumerExperienceDetailResult {
  detail: ConsumerExperienceDetail | null;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => void;
}

export function useConsumerExperienceDetail(
  brandSlug: string | null,
  experienceSlug: string | null,
): UseConsumerExperienceDetailResult {
  const enabled = brandSlug !== null && experienceSlug !== null;
  const query = useQuery<ConsumerExperienceDetail, Error>({
    queryKey: enabled
      ? consumerExperienceDetailKeys.detail(
          brandSlug as string,
          experienceSlug as string,
        )
      : consumerExperienceDetailKeys.all,
    queryFn: () =>
      fetchExperienceDetail(brandSlug as string, experienceSlug as string),
    enabled,
    staleTime: 30_000,
  });
  return {
    detail: query.data ?? null,
    isLoading: query.isLoading && enabled,
    isError: query.isError,
    error: query.error ?? null,
    refetch: () => {
      void query.refetch();
    },
  };
}
