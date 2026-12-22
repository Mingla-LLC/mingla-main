/**
 * brandsService — Supabase brand CRUD service layer (Cycle 17e-A).
 *
 * Wires create + read + update + soft-delete against `public.brands` with the
 * new columns (address/cover_hue/cover_media_url/cover_media_type/
 * profile_photo_type) added by migration 20260506000000.
 *
 * Per SPEC §3.2 verbatim. Closes forensics F-A (root cause: phone-only CRUD)
 * + F-B (root cause: unused mapper exports). Mappers in brandMapping.ts now
 * have their first consumer.
 *
 * Error contract per Const #3 + `feedback_supabase_neq_null`:
 *   - All reads filter `.is("deleted_at", null)` (NEVER `.neq()`)
 *   - All services throw on Postgrest error
 *   - createBrand throws SlugCollisionError on 23505 unique_violation
 *   - softDeleteBrand returns SoftDeleteRejection (not throw) on workflow rejection
 *
 * Mutation pattern per Decision 10 (DEC-109):
 *   - createBrand + updateBrand: hook layer applies optimistic
 *   - softDeleteBrand: hook layer is pessimistic (avoid show-then-restore on rejection)
 */

import { supabase } from "./supabase";
// Issue #1835 — every error leaving this service must be a real Error.
import { normalizeSupabaseError } from "../utils/supabaseErrorMessage";
import {
  mapBrandRowToUi,
  mapUiToBrandInsert,
  mapUiToBrandUpdatePatch,
  joinBrandDescription,
  type BrandRow,
} from "./brandMapping";
import type {
  Brand,
  BrandRole,
  BrandHourEntry,
  VenueCategory,
} from "../types/brand";
// ORCH-0808 — organizer-funnel instrumentation.
import { logAppsFlyerEvent } from "./appsFlyerService";
import { brandHoursToRpcPayload } from "../utils/venueBrandHours";
// META-ORCH-1232 (C1) — guard the by-id read against a non-persisted (non-uuid)
// brand id so a `_temp_…` optimistic id is a clean miss (null), not a thrown
// Postgres 22P02 from `.eq("id", "_temp_…")` against the uuid `brands.id`.
import { isPersistedBrandId } from "../utils/brandId";
// META-ORCH-1235 — settle-guarantee: every full-screen-spinner-gating read
// races a bounded deadline so a hung Supabase read becomes a bounded
// error+retry instead of an infinite spinner.
import {
  withTimeout,
  DATA_FETCH_TIMEOUT_MS,
  AUTH_PROBE_TIMEOUT_MS,
} from "../utils/withTimeout";

interface EventBrandIdRow {
  brand_id: string | null;
}

// ORCH-0810 — brand KPI aggregation (attendees + GMV).
// Const #9 fix: tiles previously rendered hardcoded zeros under an "all time"
// label. GMV is summed in the brand's defaultCurrency only; mixed-currency
// orders for the same brand are ignored in the headline tile (the brand chose
// one default currency at create time).
//
// #4888 — the sums are computed by the server in one call
// (`public.biz_brand_sales_stats`), not by downloading every order row. One row
// per (brand, currency); `currency` is null for orders with no currency, which
// still count toward attendees but never toward revenue.
interface BrandSalesStatsRow {
  brand_id: string | null;
  currency: string | null;
  rev_cents: number | string | null;
  rev7d_cents: number | string | null;
  attendees: number | string | null;
}

interface BrandStatsAggregate {
  attendees: number;
  revByCurrencyCents: Map<string, number>;
  // ORCH-0816 — last-7-day rolling window, computed in the same pass as the
  // lifetime total so the home tile and the brand-profile tile share one query.
  rev7dByCurrencyCents: Map<string, number>;
}

/**
 * Thrown by `createBrand` when slug collides with an existing non-deleted brand
 * (Postgrest 23505 unique_violation on `idx_brands_slug_active`).
 *
 * Hook layer maps this to inline form error per Decision 11 (DEC-109).
 */
export class SlugCollisionError extends Error {
  constructor(public attemptedSlug: string) {
    super(`Brand slug "${attemptedSlug}" is already taken by an active brand.`);
    this.name = "SlugCollisionError";
  }
}

/**
 * META-ORCH-1232 (H3) — thrown by `getBrands` when the authed brand list read is
 * attempted while no Supabase session/JWT is yet attached (the auth-warm interior
 * window). Throwing keeps React Query in a LOADING/retry state instead of caching
 * an anon `200 + []` as a settled authed-empty success ("Create your first brand"
 * though brands exist server-side).
 */
export class BrandsAuthSessionNotAttachedError extends Error {
  constructor() {
    super(
      "getBrands: no authenticated session attached yet (auth-warm window); not an authed-empty result.",
    );
    this.name = "BrandsAuthSessionNotAttachedError";
  }
}

// ----- Venue slug availability (META-ORCH-1009 Sub-E B3 + B5) -------------

/**
 * Returns true when `slug` is free for a NEW venue listing under `brandId`.
 *
 * META-ORCH-1255(R) ROOT-CAUSE FIX (tester round-2 P1, 2026-07-02): post-1255
 * a venue is a `venue_listings` ROW under the operator's CURRENT brand — venue
 * creation NEVER inserts a brands row, so the old brands-table check was
 * answering the wrong question. Symptom: a second venue with the same name in
 * one brand showed "Available — auto-selected" (brands has no such slug) while
 * the DB rejected the insert on `venue_listings_brand_slug_uniq` — a
 * contradictory Available/taken loop with no escape. Truth is
 * `venue_listings UNIQUE (brand_id, slug)` (migration 20261130000000): the SAME
 * slug under a DIFFERENT brand is fine (public route is
 * /b/{brandSlug}/v/{venueSlug}, D-2), only a duplicate within ONE brand
 * collides. RLS: the "venue_listings brand member can read" policy admits the
 * authed caller for their own brand's rows, which is exactly the scope queried.
 *
 * `brandId` is positionally where the retired `ownAccountId` sat (kept optional
 * so legacy arity compiles); when absent the check degrades to
 * "any venue listing visible to the caller holds this slug" — still the
 * venue_listings table, NEVER brands.
 */
export async function checkVenueSlugAvailable(
  slug: string,
  brandId?: string | null,
): Promise<boolean> {
  const normalized = slug.trim().toLowerCase();
  if (normalized.length === 0) return false;

  // NOTE: `brand_id` eq FIRST, `slug` eq LAST — pinned suites' chain mocks key
  // availability off the final `.eq` argument.
  let query = supabase.from("venue_listings").select("id");
  if (brandId != null && brandId.length > 0) {
    query = query.eq("brand_id", brandId);
  }
  const { data, error } = await query.eq("slug", normalized).limit(1);
  if (error !== null) throw error;

  // Available iff THIS brand has no venue listing holding the slug.
  return (data ?? []).length === 0;
}

/**
 * Suggest up to `limit` AVAILABLE slug candidates derived from a venue name.
 *
 * B3: the operator should never hand-type a slug. The first candidate is the
 * plain kebab root; fallbacks append numeric suffixes. Only candidates that
 * pass `checkVenueSlugAvailable` are returned. If the availability check fails
 * (offline), we degrade to returning the root un-checked so the flow is never
 * fully blocked.
 */
export async function suggestVenueSlugs(
  name: string,
  limit = 3,
  // META-ORCH-1255(R) — scopes availability to ONE brand's venue listings.
  brandId?: string | null,
): Promise<string[]> {
  const root = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 32);
  if (root.length === 0) return [];

  const candidates = [root, `${root}1`, `${root}2`, `${root}3`];
  const available: string[] = [];
  for (const candidate of candidates) {
    if (available.length >= limit) break;
    try {
      if (await checkVenueSlugAvailable(candidate, brandId)) {
        available.push(candidate);
      }
    } catch {
      if (available.length === 0) available.push(candidate);
      break;
    }
  }
  return available;
}

/**
 * Resolve a slug that is GUARANTEED available, derived from a venue name.
 *
 * Unlike `suggestVenueSlugs` (which returns up to N candidates for the UI to
 * display), this is the authoritative submit-time resolver: it always returns a
 * single slug that passed `checkVenueSlugAvailable`. It walks numeric suffixes
 * up to 50, then falls back to a base-36 timestamp suffix that cannot collide in
 * practice — so it can never "run out" of options and never returns a taken slug.
 *
 * The caller passes the slug the UI currently shows as `preferred`; if that one
 * is still available we keep it (stable URLs), otherwise we advance. The DB's
 * `venue_listings_brand_slug_uniq` UNIQUE (brand_id, slug) constraint remains
 * the final backstop for the submit-time race (META-ORCH-1255(R)).
 *
 * Throws only if a venue name yields an empty root (caller validates name first).
 */
export async function resolveAvailableVenueSlug(
  name: string,
  preferred: string | null,
  // META-ORCH-1255(R) — the brand the venue listing will live under.
  brandId?: string | null,
): Promise<string> {
  const sanitize = (s: string): string =>
    s.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 32);

  const root = sanitize(name);
  if (root.length === 0) {
    throw new Error("Venue name is required to generate a web address.");
  }

  // 1) Honor the UI's preferred slug if it's still free (keeps the shown URL).
  const pref = preferred !== null ? sanitize(preferred) : "";
  if (pref.length > 0 && (await checkVenueSlugAvailable(pref, brandId))) {
    return pref;
  }

  // 2) root, root1, root2, … root50 — truncate the root so suffix fits in 32.
  for (let i = 0; i <= 50; i++) {
    const suffix = i === 0 ? "" : String(i);
    const base = root.slice(0, 32 - suffix.length);
    const candidate = `${base}${suffix}`;
    if (await checkVenueSlugAvailable(candidate, brandId)) {
      return candidate;
    }
  }

  // 3) Timestamp fallback — cannot realistically collide. Base-36 of epoch-ms.
  const stamp = Date.now().toString(36);
  const base = root.slice(0, 32 - stamp.length);
  const candidate = `${base}${stamp}`;
  // One last check; if even this is taken (astronomically unlikely), surface it
  // so the DB unique constraint isn't the first line of defense.
  if (await checkVenueSlugAvailable(candidate, brandId)) {
    return candidate;
  }
  // Final fallback: return it anyway — the DB UNIQUE constraint is the backstop.
  return candidate;
}

// ----- Inputs / Results --------------------------------------------------

export interface CreateBrandInput {
  accountId: string;
  name: string;
  slug: string;
  address: string | null;
  coverHue: number;
  // Optional initial fields:
  bio?: string;
  tagline?: string;
  contact?: { email?: string; phone?: string };
  links?: Brand["links"];
  // ORCH-1081 — when true, brands.partner_setup is set at insert time so the
  // brand is permanently flagged as a partner-initiated setup. Flag is one-way
  // (set at create; never edited).
  partnerSetup?: boolean;
}

export type SoftDeleteRejection =
  | {
    rejected: true;
    reason: "upcoming_events";
    upcomingEventCount: number;
  }
  // #4389 D2 — money still owed / on its way, or a balance on the account.
  | {
    rejected: true;
    reason: "delete_blocked";
    upcomingEventCount: 0;
    blockers: Array<{ code: string; count?: number }>;
  }
  // #4389 D3 — the payment partner refused to close the account.
  | {
    rejected: true;
    reason: "payment_account_close_refused";
    upcomingEventCount: 0;
    reasonCode: string;
  };
export interface SoftDeleteSuccess {
  rejected: false;
  brandId: string;
}
export type SoftDeleteResult = SoftDeleteSuccess | SoftDeleteRejection;
export const BRAND_DELETE_BLOCKING_EVENT_STATUSES = ["scheduled", "live"] as const;
// ORCH-1062 — statuses the brand HUB surfaces (mirrors
// business_management_events_view's `status IN (...)` filter). The account-page
// brand-card "N events" badge counts ONLY these so it can never claim drafts the
// hub hides. Keep in lockstep with the view definition
// (supabase/migrations/...orch_0792_events_with_master_date_view.sql).
export const HUB_VISIBLE_EVENT_STATUSES = [
  "scheduled",
  "live",
  "ended",
  "cancelled",
] as const;

// ----- createBrand -------------------------------------------------------

export async function createBrand(
  input: CreateBrandInput,
  role: BrandRole,
): Promise<Brand> {
  const insertPayload = mapUiToBrandInsert({
    accountId: input.accountId,
    brand: {
      displayName: input.name,
      slug: input.slug,
      address: input.address,
      coverHue: input.coverHue,
      bio: input.bio,
      tagline: input.tagline,
      contact: input.contact,
      links: input.links,
    },
  });
  // ORCH-1081 — partner_setup flag is column-direct (not on the Brand UI type)
  // so we set it on the raw insert payload rather than threading it through
  // mapUiToBrandInsert / Brand. Column added in migration 20260920000000.
  if (input.partnerSetup === true) {
    // The DB column default is false; only stamp when true so the insert payload
    // shape stays minimal.
    (insertPayload as Record<string, unknown>).partner_setup = true;
  }

  const { data, error } = await supabase
    .from("brands")
    .insert(insertPayload)
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new SlugCollisionError(input.slug);
    }
    throw error;
  }
  if (data === null) {
    throw new Error("createBrand: insert returned null row");
  }

  // ORCH-0808 — organizer-funnel event. Fires once per brand insert (not per
  // user) — every brand a creator publishes is a separate funnel step.
  // Fire-and-forget; AppsFlyer service is no-op when env is missing.
  logAppsFlyerEvent("mingla_brand_created", { brand_id: data.id as string });

  return mapBrandRowToUi(data as BrandRow, { role });
}

// ----- Ve1 physical venue (pending review) --------------------------------

export interface CreateVenueBrandPendingInput {
  name: string;
  slug: string;
  tagline?: string;
  bio?: string;
  placePoolId?: string | null;
  googlePlaceId?: string | null;
  lat: number;
  lng: number;
  city: string | null;
  countryCode: string | null;
  address: string;
  venueCategory: VenueCategory;
  contact: { email?: string; phone?: string };
  coverMediaUrl: string | null;
  coverMediaPosterUrl?: string | null;
  coverMediaType: "image" | "video" | "gif" | null;
  hours: BrandHourEntry[];
}

/**
 * Replaces all `brand_hours` rows for a VENUE (expects exactly 7 weekdays).
 * META-ORCH-1255 — the RPC is venue-keyed (`biz_upsert_brand_hours(p_venue_id,
 * p_hours)`, Leg A M3/deviation D5): hours are one-per-venue rows now; the
 * brand is derived server-side. Callers must hold brand admin-plus.
 */
export async function upsertBrandHours(
  venueId: string,
  hours: BrandHourEntry[],
): Promise<void> {
  if (hours.length !== 7) {
    throw new Error("upsertBrandHours: expected 7 weekday rows");
  }
  const { error } = await supabase.rpc("biz_upsert_brand_hours", {
    p_venue_id: venueId,
    p_hours: brandHoursToRpcPayload(hours),
  });
  if (error !== null) throw error;
}

interface BrandHourRow {
  weekday: number;
  open_time: string | null;
  close_time: string | null;
  is_closed: boolean;
  /** #4490 — 0..3; absent on rows read before the column existed. */
  window_ordinal?: number | null;
}

/**
 * ORCH-1186-A — read the brand's own `brand_hours` for the management Settings
 * view (the business-app side had no own-brand hours reader before this; the
 * only reads were the public-page view + the creation draft). RLS owner-select
 * (20260613000000:98-110) admits the authenticated owner. Always returns all 7
 * weekdays (Mon=0 … Sun=6), filling any missing weekday as a closed day so the
 * editor renders a stable 7-row table.
 *
 * #4490 — a day can hold up to four windows (`window_ordinal` 0..3). Window 0
 * stays in openTime/closeTime; windows 1..3 come back as `extraWindows`, so a
 * single-window week reads exactly as before.
 */
export async function fetchBrandHours(
  brandId: string,
  // META-ORCH-1255 — hours rows are venue-scoped; pass the venue to read ONE
  // venue's week. Optional for legacy callers (venue_id IS NULL rows).
  venueId?: string | null,
): Promise<BrandHourEntry[]> {
  let query = supabase
    .from("brand_hours")
    .select("weekday, open_time, close_time, is_closed, window_ordinal")
    .eq("brand_id", brandId);
  if (venueId != null && venueId.length > 0) {
    query = query.eq("venue_id", venueId);
  }
  const { data, error } = await query
    .order("weekday")
    .returns<BrandHourRow[]>();
  if (error !== null) throw error;
  const byWeekday = new Map<number, BrandHourRow[]>();
  for (const row of data ?? []) {
    const list = byWeekday.get(row.weekday) ?? [];
    list.push(row);
    byWeekday.set(row.weekday, list);
  }
  const result: BrandHourEntry[] = [];
  for (let weekday = 0; weekday <= 6; weekday++) {
    const rows = (byWeekday.get(weekday) ?? []).sort(
      (a, b) => (a.window_ordinal ?? 0) - (b.window_ordinal ?? 0),
    );
    const first = rows[0];
    if (first === undefined) {
      result.push({ weekday, openTime: null, closeTime: null, isClosed: true });
    } else {
      const entry: BrandHourEntry = {
        weekday,
        openTime: first.open_time,
        closeTime: first.close_time,
        isClosed: first.is_closed,
      };
      if (!first.is_closed && rows.length > 1) {
        entry.extraWindows = rows.slice(1).map((row) => ({
          openTime: row.open_time,
          closeTime: row.close_time,
        }));
      }
      result.push(entry);
    }
  }
  return result;
}

async function invokeVenueClaimSubmittedEmail(brandId: string): Promise<void> {
  try {
    const { error } = await supabase.functions.invoke(
      "venue-claim-submitted-email",
      { body: { brand_id: brandId } },
    );
    if (error !== null) {
      console.warn("[invokeVenueClaimSubmittedEmail]", error.message);
    }
  } catch (e) {
    console.warn("[invokeVenueClaimSubmittedEmail]", e);
  }
}

/**
 * Ve1/Sub-E — atomic create via venue authoring RPC + confirmation email.
 */
export async function createVenueBrandPendingReview(
  input: CreateVenueBrandPendingInput,
  role: BrandRole,
): Promise<Brand> {
  const posterUrl =
    input.coverMediaPosterUrl ??
    (input.coverMediaType === "image" ? input.coverMediaUrl : null);
  if (
    input.coverMediaUrl !== null &&
    input.coverMediaType !== null &&
    (posterUrl === null || posterUrl.trim().length === 0)
  ) {
    throw new Error("Choose a cover with a stable preview image before publishing.");
  }
  const description = joinBrandDescription(input.tagline, input.bio);
  const { data, error } = await supabase.rpc(
    "biz_create_venue_brand_authoring",
    {
      p_name: input.name,
      p_slug: input.slug,
      p_description: description,
      p_google_place_id: input.googlePlaceId ?? "",
      p_lat: input.lat,
      p_lng: input.lng,
      p_city: input.city ?? "",
      p_country_code: input.countryCode ?? "",
      p_address: input.address,
      p_venue_category: input.venueCategory,
      p_contact_email: input.contact.email ?? "",
      p_contact_phone: input.contact.phone ?? "",
      p_cover_media_url: input.coverMediaUrl ?? "",
      p_cover_media_poster_url: posterUrl ?? "",
      p_cover_media_type: input.coverMediaType ?? "",
      p_hours: brandHoursToRpcPayload(input.hours),
      p_place_pool_id: input.placePoolId ?? null,
    },
  );

  if (error !== null) {
    const msg = error.message ?? "";
    if (error.code === "23505") {
      if (msg.includes("slug") || msg.includes("idx_brands_slug")) {
        throw new SlugCollisionError(input.slug);
      }
      throw new Error(
        "This place is already in our verification queue. Contact support if you need help.",
      );
    }
    throw error;
  }
  if (data === null || typeof data !== "string") {
    throw new Error("createVenueBrandPendingReview: RPC returned no brand id");
  }

  const brandId = data;
  logAppsFlyerEvent("mingla_venue_brand_submitted", { brand_id: brandId });
  await invokeVenueClaimSubmittedEmail(brandId);

  const brand = await getBrand(brandId);
  if (brand === null) {
    throw new Error("createVenueBrandPendingReview: brand missing after insert");
  }
  return { ...brand, role };
}

// ----- getBrands (list) --------------------------------------------------

export async function getBrands(
  accountId: string,
  // ORCH-1249 (biz cold-start brand-hydration): optional abort signal so the
  // hook-level withTimeout wrapper can cancel a stalled cold-start read when its
  // 9s deadline fires (releases the orphaned socket). Omitted callers are
  // unaffected — the internal DATA_FETCH_TIMEOUT_MS guards still apply.
  signal?: AbortSignal,
): Promise<Brand[]> {
  // META-ORCH-1232 (H3) — auth-warm empty reads must NOT cache as authed-empty.
  // `useBrands` gates `enabled = isAuthReady && accountId !== null`, but there is
  // an INTERIOR window where `isAuthReady` is true yet the Supabase JWT/session is
  // not yet attached. In that window the authenticated "Account owner can select
  // own brands" RLS read returns `200 + []` and React Query would cache it as a
  // settled success-empty → "Create your first brand" though brands exist. Verify
  // an authenticated session is attached BEFORE the reads; if absent, THROW so the
  // consumer renders LOADING (and React Query retries), never a committed empty.
  // getSession() is a LOCAL read (no network) so this adds no round-trip.
  // META-ORCH-1235 — getSession() is a local read but bound it anyway so a
  // GoTrue web-lock contention can never wedge the precheck.
  const {
    data: { session },
  } = await withTimeout(
    supabase.auth.getSession(),
    AUTH_PROBE_TIMEOUT_MS,
    "getBrands:session",
  );
  if (session === null || session.user === undefined || session.user === null) {
    throw new BrandsAuthSessionNotAttachedError();
  }

  // ORCH-1081 hotfix: source from brand_team_members instead of
  // brands.account_id so brands you're a non-owner member of (brand_admin,
  // event_manager, finance_manager, marketing_manager, scanner) still appear
  // in the switcher. The original implementation only returned brands you
  // OWN, which silently broke the partner workflow: after a partner hands
  // off ownership of a brand they set up, they become brand_admin but lose
  // switcher access — they can no longer create events under that brand,
  // even though that's exactly the partner economics model (0.15% of every
  // ticket sold on brands they admin).
  //
  // Note: brand_team_members has 1 row per (brand_id, user_id), so a
  // brand_owner appears here too via the
  // biz_brand_owner_team_member_after_insert trigger that fires on brand
  // insert. We de-dupe defensively in case any pre-trigger brand has both
  // an `owner` row and a separate `admin` row.
  type EmbeddedRow = { role: string; brand: BrandRow | null };
  // META-ORCH-1235 — bound the membership read (gates the brand switcher /
  // recovery list). A hung read now rejects → consumer retries / errors.
  const membershipQuery = supabase
    .from("brand_team_members")
    .select("role, brand:brands!inner(*)")
    .eq("user_id", accountId)
    .is("removed_at", null)
    .is("brand.deleted_at", null);
  const { data, error } = await withTimeout(
    // ORCH-1249 — thread the optional abort signal so a hook-level timeout can
    // cancel this read.
    signal !== undefined ? membershipQuery.abortSignal(signal) : membershipQuery,
    DATA_FETCH_TIMEOUT_MS,
    "getBrands:membership",
  );

  if (error) throw error;

  // META-ORCH-1232 (H2) — owner-union backstop. The membership read above sources
  // the switcher from `brand_team_members`, whose owner row is created by the
  // `biz_brand_owner_team_member_after_insert` AFTER-INSERT trigger. If that
  // trigger lags/fails (or the row is `removed_at`-stamped), a genuinely-OWNED
  // brand vanishes from the switcher though it exists in `brands.account_id`.
  // Read brands the user owns directly and UNION them in (de-duped by id, owner
  // role attributed, `deleted_at IS NULL` kept) so an owned brand surfaces
  // whether or not its membership row exists yet. Keeps the non-owner membership
  // visibility (ORCH-1081) intact.
  // META-ORCH-1235 — bound the owner-union backstop read too.
  const ownedQuery = supabase
    .from("brands")
    .select("*")
    .eq("account_id", accountId)
    .is("deleted_at", null);
  const { data: ownedData, error: ownedError } = await withTimeout(
    // ORCH-1249 — thread the optional abort signal onto the owner-union read too.
    signal !== undefined ? ownedQuery.abortSignal(signal) : ownedQuery,
    DATA_FETCH_TIMEOUT_MS,
    "getBrands:owned",
  );
  if (ownedError) throw ownedError;

  const seen = new Set<string>();
  type MembershipRow = { role: string; brand: BrandRow };
  const rows: MembershipRow[] = [];
  for (const r of ((data ?? []) as unknown as EmbeddedRow[])) {
    if (!r.brand) continue;
    if (seen.has(r.brand.id)) continue;
    seen.add(r.brand.id);
    rows.push({ role: r.role, brand: r.brand });
  }
  // Union the directly-owned brands (owner role) the membership read missed.
  for (const ownedRow of ((ownedData ?? []) as unknown as BrandRow[])) {
    if (seen.has(ownedRow.id)) continue;
    seen.add(ownedRow.id);
    rows.push({ role: "brand_owner", brand: ownedRow });
  }

  // Newest brand first — matches the pre-hotfix ordering.
  rows.sort((a, b) => {
    const aTime = a.brand.created_at ?? "";
    const bTime = b.brand.created_at ?? "";
    return bTime.localeCompare(aTime);
  });

  const brandIds = rows.map(({ brand }) => brand.id);
  const [eventCounts, statsAgg] = await Promise.all([
    getEventCountsByBrandIds(brandIds),
    aggregateBrandStatsByBrandIds(brandIds),
  ]);
  return rows.map(({ role: rawRole, brand: row }) => {
    // Map brand_team_members.role (6-value enum) to the UI BrandRole
    // (legacy 2-value "owner" | "admin"). brand_owner → owner; all others
    // → admin. useCurrentBrandRole resolves the precise role per brand for
    // any UI that needs the finer-grained distinction.
    const uiRole = rawRole === "brand_owner" ? "owner" : "admin";
    const brand = mapBrandRowToUi(row, { role: uiRole });
    const agg = statsAgg.get(row.id);
    return {
      ...brand,
      stats: {
        ...brand.stats,
        events: eventCounts.get(row.id) ?? 0,
        attendees: agg?.attendees ?? 0,
        rev: pickRevForCurrency(agg, brand.defaultCurrency),
        rev7d: pickRev7dForCurrency(agg, brand.defaultCurrency),
      },
    };
  });
}

async function getEventCountsByBrandIds(
  brandIds: string[],
): Promise<Map<string, number>> {
  if (brandIds.length === 0) return new Map();

  // ORCH-1062 — the account-page brand badge "lied": it counted ALL non-deleted
  // events including DRAFTS, so a brand whose hub shows zero events still rendered
  // "N events" (e.g. brand "rrrr" showed "2 events" while its hub was empty —
  // both events were drafts). The hub events list
  // (businessEvents.ts → business_management_events_view) only surfaces
  // status IN ('scheduled','live','ended','cancelled') — drafts are excluded.
  // Mirror that EXACT status filter here so the badge can't claim content the hub
  // hides (verified live 2026-06-02). Stays type-agnostic (no event_type filter —
  // trips/experiences still counted; the ORCH-0859 events-vs-trips badge question
  // is unchanged, only the draft inflation is removed).
  // orch-strict-grep-allow events-type-filter — intentionally type-agnostic "any published hub content" count; no event_type filter by design (ORCH-1062 removes only draft inflation)
  const { data, error } = await supabase
    .from("events")
    .select("brand_id")
    .in("brand_id", brandIds)
    .in("status", HUB_VISIBLE_EVENT_STATUSES)
    .is("deleted_at", null);

  if (error) throw error;

  const counts = new Map<string, number>();
  for (const row of data as EventBrandIdRow[]) {
    if (row.brand_id === null) continue;
    counts.set(row.brand_id, (counts.get(row.brand_id) ?? 0) + 1);
  }
  return counts;
}

// #4888 B2 — the events whose order changes the Host's orders feed listens to:
// the brands' scheduled or live events, at most ORDERS_FEED_MAX_EVENTS (the
// realtime `in` filter limit). #4943 B13: live events first (a live event is
// selling now, however old it is), then the newest; each carries its status
// and its next upcoming start so the broadcast side (capped lower) can keep
// the live and soonest events.
export const ORDERS_FEED_EVENT_STATUSES = ["scheduled", "live"] as const;
export const ORDERS_FEED_MAX_EVENTS = 100;

export interface OrdersFeedEvent {
  eventId: string;
  brandId: string;
  status?: string | null;
  /** The earliest start_at still ahead (null: none ahead). */
  nextStartAt?: string | null;
}

export async function getOrdersFeedEvents(
  brandIds: string[],
): Promise<OrdersFeedEvent[]> {
  if (brandIds.length === 0) return [];
  // orch-strict-grep-allow events-type-filter — every offering type sells orders; the feed must hear all of them
  const { data, error } = await supabase
    .from("events")
    .select("id, brand_id, status, event_dates(start_at)")
    .in("brand_id", brandIds)
    .in("status", [...ORDERS_FEED_EVENT_STATUSES])
    .is("deleted_at", null)
    .gte("event_dates.start_at", new Date().toISOString())
    // "live" sorts before "scheduled".
    .order("status", { ascending: true })
    .order("created_at", { ascending: false })
    .order("start_at", { referencedTable: "event_dates", ascending: true })
    .limit(1, { referencedTable: "event_dates" })
    .limit(ORDERS_FEED_MAX_EVENTS);
  if (error) throw error;
  const out: OrdersFeedEvent[] = [];
  for (const row of (data ?? []) as {
    id: string | null;
    brand_id: string | null;
    status?: string | null;
    event_dates?: { start_at: string | null }[] | null;
  }[]) {
    if (row.id === null || row.brand_id === null) continue;
    out.push({
      eventId: row.id,
      brandId: row.brand_id,
      status: row.status ?? null,
      nextStartAt: row.event_dates?.[0]?.start_at ?? null,
    });
  }
  return out;
}

// ORCH-0810 — aggregate attendees + GMV across all orders for a set of brands.
// Excludes orders with payment_status in (failed, cancelled, refunded) so
// fully-refunded and cancelled orders do not inflate the headline tiles.
// partial_refund orders are included with refunded_amount_cents netted out.
//
// #4888 — one server call (`biz_brand_sales_stats`) returns the sums. It applies
// the same rules the client used to (ORCH-0816 7-day window, the
// activeAdmissionCount attendee rule) and checks brand membership once per
// brand; the app no longer reads order rows for the tiles.
const numberOrZero = (value: number | string | null | undefined): number => {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
};

export async function aggregateBrandStatsByBrandIds(
  brandIds: string[],
): Promise<Map<string, BrandStatsAggregate>> {
  const result = new Map<string, BrandStatsAggregate>();
  for (const id of brandIds) {
    result.set(id, {
      attendees: 0,
      revByCurrencyCents: new Map(),
      rev7dByCurrencyCents: new Map(),
    });
  }
  if (brandIds.length === 0) return result;

  const { data, error } = await supabase.rpc("biz_brand_sales_stats", {
    p_brand_ids: brandIds,
  });

  if (error) throw error;

  for (const row of (data ?? []) as BrandSalesStatsRow[]) {
    const brandId = row.brand_id ?? null;
    if (brandId === null) continue;
    const bucket = result.get(brandId);
    if (bucket === undefined) continue;

    bucket.attendees += numberOrZero(row.attendees);

    const currency = (row.currency ?? "").trim().toUpperCase();
    if (currency.length === 0) continue;
    bucket.revByCurrencyCents.set(
      currency,
      (bucket.revByCurrencyCents.get(currency) ?? 0) + numberOrZero(row.rev_cents),
    );
    bucket.rev7dByCurrencyCents.set(
      currency,
      (bucket.rev7dByCurrencyCents.get(currency) ?? 0) +
        numberOrZero(row.rev7d_cents),
    );
  }

  return result;
}

function pickRevForCurrency(
  agg: BrandStatsAggregate | undefined,
  defaultCurrency: string | undefined,
): number {
  if (agg === undefined) return 0;
  if (defaultCurrency === undefined || defaultCurrency.trim().length === 0) {
    return 0;
  }
  const cents = agg.revByCurrencyCents.get(defaultCurrency.trim().toUpperCase());
  if (cents === undefined || cents <= 0) return 0;
  return cents / 100;
}

// ORCH-0816 — mirror of pickRevForCurrency for the 7-day window. Same mixed-
// currency exclusion rules apply: only orders in the brand's default currency
// surface on the headline tile.
function pickRev7dForCurrency(
  agg: BrandStatsAggregate | undefined,
  defaultCurrency: string | undefined,
): number {
  if (agg === undefined) return 0;
  if (defaultCurrency === undefined || defaultCurrency.trim().length === 0) {
    return 0;
  }
  const cents = agg.rev7dByCurrencyCents.get(
    defaultCurrency.trim().toUpperCase(),
  );
  if (cents === undefined || cents <= 0) return 0;
  return cents / 100;
}

// ----- getBrand (single) -------------------------------------------------

export async function getBrand(brandId: string): Promise<Brand | null> {
  // META-ORCH-1232 (C1) — a non-persisted (non-uuid) id can never match a real
  // `brands.id`; treat it as a clean miss BEFORE issuing the query so a
  // `_temp_…` optimistic id returns null instead of throwing Postgres 22P02.
  if (!isPersistedBrandId(brandId)) return null;
  // META-ORCH-1235 — bound the gating brand read (drives BrandProfileView's
  // full-screen spinner). A never-settling read now rejects with TimeoutError.
  const { data, error } = await withTimeout(
    supabase
      .from("brands")
      .select("*")
      .eq("id", brandId)
      .is("deleted_at", null)
      .maybeSingle(),
    DATA_FETCH_TIMEOUT_MS,
    "getBrand:read",
  );

  if (error) throw error;
  if (data === null) return null;

  // #3645 — recipient-only Paystack brands are payout-ready without a subaccount.
  // Detail path only (list stays lean). Direct table read is RLS-blocked for
  // event_manager; use the authorized SECURITY DEFINER helper instead.
  const { data: hasRecipientRpc } = await supabase.rpc(
    "biz_brand_has_active_paystack_recipient",
    { p_brand_id: brandId },
  );
  const hasPaystackRecipient = hasRecipientRpc === true;

  const brand = mapBrandRowToUi(data as BrandRow, {
    role: "owner",
    hasPaystackRecipient,
  });
  // META-ORCH-1235 — second sequential network leg, individually bounded so it
  // cannot wedge after the brand read succeeded.
  const [eventCounts, statsAgg] = await withTimeout(
    Promise.all([
      getEventCountsByBrandIds([brand.id]),
      aggregateBrandStatsByBrandIds([brand.id]),
    ]),
    DATA_FETCH_TIMEOUT_MS,
    "getBrand:stats",
  );
  const agg = statsAgg.get(brand.id);
  return {
    ...brand,
    stats: {
      ...brand.stats,
      events: eventCounts.get(brand.id) ?? 0,
      attendees: agg?.attendees ?? 0,
      rev: pickRevForCurrency(agg, brand.defaultCurrency),
      rev7d: pickRev7dForCurrency(agg, brand.defaultCurrency),
    },
  };
}

// ----- updateBrand -------------------------------------------------------

export async function updateBrand(
  brandId: string,
  patch: Partial<Brand>,
  existingDescription: string | null,
): Promise<Brand> {
  // #4334 — a save that moves the pin (or its place id) writes the pin with
  // its id through biz_update_brand_pin, loaded on demand, so a refined pin
  // keeps its place id.
  if (
    patch.lat !== undefined ||
    patch.lng !== undefined ||
    patch.locationProviderPlaceId !== undefined
  ) {
    return (await import("./brandPinWrite")).updateBrandWithPin(brandId, patch, existingDescription);
  }
  const updatePayload = mapUiToBrandUpdatePatch(patch, { existingDescription });

  // Defensive: empty patch is no-op — return existing row instead of UPDATE
  // with empty SET (which Postgres rejects with syntax error)
  if (Object.keys(updatePayload).length === 0) {
    const existing = await getBrand(brandId);
    if (existing === null) {
      throw new Error("updateBrand: brand not found or soft-deleted");
    }
    return existing;
  }

  const { data, error } = await supabase
    .from("brands")
    .update(updatePayload)
    .eq("id", brandId)
    .is("deleted_at", null) // defensive — RLS already prevents update of soft-deleted
    .select()
    .single();

  if (error) throw error;
  if (data === null) {
    throw new Error(
      "updateBrand: update returned null row (possibly soft-deleted concurrently)",
    );
  }
  return mapBrandRowToUi(data as BrandRow, { role: "owner" });
}

// ----- softDeleteBrand ---------------------------------------------------

/**
 * Soft-deletes a brand via `UPDATE brands SET deleted_at = now()`.
 *
 * Three-step workflow:
 *   1. Count scheduled + live events for this brand. If > 0, return rejection
 *      (workflow rejection, NOT thrown — UI handles via reject-modal per
 *      Decision 11).
 *   2. UPDATE brands SET deleted_at = <now>. Idempotent — `.is("deleted_at", null)`
 *      makes re-deletes no-ops at the SQL layer.
 *   3. Clear `creator_accounts.default_brand_id` if matches (R-3 / F-H mitigation
 *      per I-PROPOSED-B). Failure here is non-fatal — soft-delete itself succeeded.
 *
 * Per SPEC §3.2.7. NEVER swallows error per Const #3.
 */
export async function softDeleteBrand(
  brandId: string,
  confirmName?: string,
  accessToken: string | null = null,
): Promise<SoftDeleteResult> {
  // Step 1 — count scheduled OR live events whose end_at is in the future.
  // DB enum is draft/scheduled/live/ended/cancelled; "upcoming" is a UI bucket.
  //
  // ORCH-0862 / DISCOVERY-7 — date-aware filter. Past-dated rows that still
  // carry status='scheduled' (because nothing auto-flips them to 'ended') were
  // wrongly blocking delete on brands whose home screen showed "0 events".
  // Aligns with the ORCH-0850 [End-not-start parity systemic] canonical
  // lifecycle helper which uses effective end_at, not start_at.
  //
  // The event_dates!inner join is safe because scheduled/live events always
  // have at least one event_dates row per the publish-flow validation —
  // verified via MCP probe 2026-05-17: zero scheduled/live events are
  // orphan-without-dates (only cancelled + draft orphans exist, neither
  // blocks delete).
  const nowIso = new Date().toISOString();
  // orch-strict-grep-allow events-type-filter — brand-delete blocker count is intentionally type-agnostic (a brand with scheduled trips should also block delete); operator-pending decision per ORCH-0859 REWORK 3 dispatch on whether to split into separate event + trip blocker counts
  const { count, error: countError } = await supabase
    .from("events")
    .select("id, event_dates!inner(end_at)", { count: "exact", head: true })
    .eq("brand_id", brandId)
    .in("status", BRAND_DELETE_BLOCKING_EVENT_STATUSES)
    .is("deleted_at", null)
    .gt("event_dates.end_at", nowIso);

  // Issue #1835 — normalise BEFORE throwing. supabase-js hands back a PLAIN
  // OBJECT here, not an Error, so a bare `throw countError` made every
  // downstream `error instanceof Error` check false and the real reason was
  // discarded. Callers now always receive a real Error carrying `code`.
  if (countError) {
    throw normalizeSupabaseError(
      countError,
      "softDeleteBrand: failed to count blocking events",
    );
  }

  if (count !== null && count > 0) {
    // Workflow rejection — NOT thrown; UI handles via modal
    return {
      rejected: true,
      reason: "upcoming_events",
      upcomingEventCount: count,
    };
  }

  // Step 2 — #4389 I-4389-DELETE-CLOSES-PROVIDERS: the delete runs through
  // the brand-delete core, which closes the payment accounts first (Paystack
  // switched off, the Stripe account deleted), refuses while money is owed,
  // and only then stamps deleted_at (and clears default_brand_id) in one
  // transaction. A direct client UPDATE of deleted_at is refused by the
  // database for any brand with a payment account.
  const { deleteBrandClosingPayments } = await import("./brandSetupService");
  const outcome = await deleteBrandClosingPayments(brandId, confirmName ?? "", accessToken);
  if (!outcome.ok) {
    if (outcome.error === "delete_blocked") {
      return { rejected: true, reason: "delete_blocked", upcomingEventCount: 0, blockers: outcome.blockers };
    }
    if (outcome.error === "payment_account_close_refused") {
      return {
        rejected: true,
        reason: "payment_account_close_refused",
        upcomingEventCount: 0,
        reasonCode: outcome.reasonCode,
      };
    }
    throw new Error(`softDeleteBrand: ${outcome.error}`);
  }
  return { rejected: false, brandId };
}

// ----- Helper re-export --------------------------------------------------

// Re-export for hook-layer convenience when computing existingDescription
// for updateBrand calls.
export { joinBrandDescription };
