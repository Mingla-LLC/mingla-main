import { supabase } from "./supabase";
import type {
  OfferingGalleryImage,
  ThemeInput,
} from "@mingla/offering-rendering";
import { patchOfferingTheme, themeOverridesFromColumns } from "./offeringTheme";
import {
  canonicalThemeFont,
  gradientToColumn,
} from "@mingla/offering-rendering/themeResolver";
import type {
  DraftEvent,
  DraftEventFormat,
  DraftEventVisibility,
  EventCoverMediaType,
  MultiDateEntry,
  RecurrenceRule,
  TicketExtraStub,
  TicketStub,
} from "../store/draftEventStore";
// issue #2160 — the coercion comes from a LEAF module, NOT from
// `draftEventStore`. The import above is `import type` and is ERASED; a VALUE
// import from that module would make it real and drag the AsyncStorage-backed
// zustand persist into every consumer of this file — which broke an unrelated
// TRIP render suite for exactly one commit.
import {
  draftMultiDatePricingMode,
  multiDatesWithoutCancelledFlag,
  whenModeFromColumns,
  type MultiDatePricingMode,
} from "../utils/multiDatePricingMode";

// issue #3281 (one-day-left events) — the When-from-dates read and rebuild are
// Host-only, so they load on intent (one `import()`, only when a multi-date
// event is read) and stay out of the eager shared web chunk. A failed load
// keeps the published copy and reports the dates as unread (`failed`), so the
// editor locks them (bundle 2). Null means no multi-date event was asked for.
type LiveWhenDays = Awaited<
  ReturnType<typeof import("./liveWhenDates")["liveWhenDaysFor"]>
>;

const loadLiveWhenDates = async (
  eventIds: readonly string[],
): Promise<LiveWhenDays | null> => {
  if (eventIds.length === 0) return null;
  try {
    return await (await import("./liveWhenDates")).liveWhenDaysFor(eventIds);
  } catch {
    return { build: () => null, rows: new Map(), failed: true };
  }
};

import type {
  EditableLiveEventFields,
  LiveEvent,
  LiveEventStatus,
} from "../store/liveEventStore";
import type { Brand, BrandLinks } from "../store/currentBrandStore";
import {
  asEventCoverMediaProvider,
  type EventCoverMediaProvider,
} from "../types/eventCoverProvider";
import {
  draftToServerUpdate,
  publishedVisibilityForDraft,
} from "../utils/serverDraftEventMapper";
// ORCH-0808 — organizer-funnel instrumentation.
import { logAppsFlyerEvent } from "./appsFlyerService";
// issue #3284 — the gated refund-terms owner (its writer chunk loads lazily
// through refundPolicyWrites, ORCH-1083) and the pure shape check (deep
// specifier: a partial barrel mock cannot blank it).
import type { RefundPolicy } from "./refundPolicyModel";
import type { RefundAllRequest } from "./refundAllPlan";
import { setOfferingRefundPolicy } from "./refundPolicyWrites";
import { parseOfferingRefundPolicy } from "@mingla/offering-rendering/offeringRefundPolicy";
import { OfferingRefundTermsError } from "../utils/refundPolicyTerms";
import { coverBasePayload } from "../utils/draftCoverBase";
import { asExtraGuestCount } from "../constants/guestListPrivacy";

type JsonRecord = Record<string, unknown>;

interface BusinessManagementEventRow {
  id: string;
  brand_id: string;
  created_by: string;
  brand_slug: string;
  brand_name: string;
  brand_profile_photo_url: string | null;
  brand_display_attendee_count: boolean;
  title: string;
  description: string | null;
  slug: string;
  location_text: string | null;
  online_url: string | null;
  is_online: boolean;
  is_recurring: boolean;
  is_multi_date: boolean;
  recurrence_rules: unknown;
  cover_media_url: string | null;
  cover_media_poster_url?: string | null;
  cover_media_type: EventCoverMediaType | null;
  cover_media_provider: EventCoverMediaProvider | null;
  cover_media_source_url: string | null;
  cover_media_credit: string | null;
  cover_media_credit_url: string | null;
  cover_media_alt: string | null;
  // #3288 — the additional photos. The management view exposes the column and
  // BUSINESS_EVENT_SELECT is "*", so it is present at runtime; optional for old
  // fixtures. It was never mapped, so the published-event editor always opened
  // with an empty gallery and could never save a change to it.
  cover_media_gallery?: OfferingGalleryImage[] | null;
  currency?: string | null;
  // ORCH-1006 — per-offering pricing switches. Optional: the management view
  // does NOT expose these today, so they arrive undefined here and the edit
  // detail path overlays the raw values via a direct events probe instead.
  pass_tax?: boolean | null;
  pass_mingla_fee?: boolean | null;
  pass_service_fee?: boolean | null;
  visibility: string;
  show_on_discover: boolean;
  status: string;
  published_at: string | null;
  timezone: string;
  created_at: string;
  updated_at: string;
  management_theme: JsonRecord | null;
  // ORCH-0792: master event_dates columns surfaced by the view.
  // LEFT JOIN means these are null on draft rows; the view filter
  // currently excludes drafts so non-null in practice post-backfill.
  master_start_at: string | null;
  master_end_at: string | null;
  master_timezone: string | null;
  master_event_date_id: string | null;
  // ORCH-0824 hotfix: top-level taxonomy + city columns surfaced via the
  // business_management_events_view after migration 20260604000002.
  // Optional during transition — legacy persisted rows + pre-view-update
  // responses won't have them; the eventFromRow reader defaults to empty
  // arrays / null.
  city?: string | null;
  party_types?: string[] | null;
  vibe_tags?: string[] | null;
  music_genres?: string[] | null;
  location_geo?: string | { x: number; y: number } | null;
  theme_color_override?: string | null;
  theme_font_override?: string | null;
  theme_animation_override?: string | null;
  theme_gradient_override?: string | null;
}

// ORCH-0792: derive YYYY-MM-DD + HH:MM in the event's IANA timezone from a
// UTC ISO timestamp. Returns nulls when input is null so callers can fall
// back gracefully (e.g., a draft row pre-backfill).
const splitTimestampInTz = (
  iso: string | null,
  tz: string,
): { date: string | null; time: string | null } => {
  if (iso === null) return { date: null, time: null };
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { date: null, time: null };
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(dt);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
};

interface TicketTypeRow {
  // issue #3281 — null means All dates.
  valid_occurrence_keys?: string[] | null;
  // issue #3281 — present only on the live save's returned rows.
  extras?: unknown;
  id: string;
  event_id: string;
  name: string;
  description: string | null;
  price_cents: number;
  currency: string | null;
  quantity_total: number | null;
  is_unlimited: boolean;
  is_free: boolean;
  sale_start_at: string | null;
  sale_end_at: string | null;
  min_purchase_qty: number;
  max_purchase_qty: number | null;
  is_hidden: boolean;
  is_disabled: boolean;
  requires_approval: boolean;
  allow_transfers: boolean;
  password_protected: boolean;
  available_online: boolean;
  available_in_person: boolean;
  waitlist_enabled: boolean;
  display_order: number;
}

// ORCH-1150: exported so the RSVP publish service (rsvpEvents.ts) reuses the
// SAME response shape + mapping (additive export only; no behavior change).
export interface PublishRpcResponse {
  event: {
    id: string;
    brand_id: string;
    created_by: string;
    title: string;
    description: string | null;
    slug: string;
    location_text: string | null;
    online_url: string | null;
    is_online: boolean;
    is_recurring: boolean;
    is_multi_date: boolean;
    recurrence_rules: unknown;
    cover_media_url: string | null;
    cover_media_poster_url?: string | null;
    cover_media_type: EventCoverMediaType | null;
    cover_media_provider?: EventCoverMediaProvider | null;
    cover_media_source_url?: string | null;
    cover_media_credit?: string | null;
    cover_media_credit_url?: string | null;
    cover_media_alt?: string | null;
    // #3288 — present at runtime (`to_jsonb(v_event)`); optional for fixtures.
    cover_media_gallery?: OfferingGalleryImage[] | null;
    currency?: string | null;
    visibility: string;
    status: string;
    published_at: string | null;
    timezone: string;
    created_at: string;
    updated_at: string;
    theme: JsonRecord | null;
    // ORCH-0824: top-level columns returned via `to_jsonb(v_event)` in
    // the publish RPC. Optional during transition for old test fixtures.
    city?: string | null;
    party_types?: string[] | null;
    vibe_tags?: string[] | null;
    music_genres?: string[] | null;
    location_geo?: string | { x: number; y: number } | null;
    // issue #1039: the publish RPC returns `to_jsonb(v_event)` (a full
    // public.events%ROWTYPE row), so the three theme override columns ARE
    // present at runtime. Optional during transition for old test fixtures.
    theme_color_override?: string | null;
    theme_font_override?: string | null;
    theme_animation_override?: string | null;
    theme_gradient_override?: string | null;
  };
  brand: {
    id: string;
    slug: string;
    name: string;
  };
  tickets: TicketTypeRow[];
  // ORCH-0792: publish RPC also returns event_dates rows so the client can
  // populate date displays without a second round-trip. Optional to keep
  // backward compatibility with pre-ORCH-0792 test fixtures; runtime
  // production responses always include this field.
  eventDates?: Array<{
    id: string;
    event_id: string;
    start_at: string;
    end_at: string;
    timezone: string;
    is_master: boolean;
  }>;
  client_revision: number | null;
}

export interface BusinessEventDetail {
  event: LiveEvent;
  brand: Brand;
  tickets: TicketStub[];
}

export interface PublishedBusinessEvent {
  event: LiveEvent;
  brand: Pick<Brand, "id" | "slug" | "displayName">;
  tickets: TicketStub[];
  clientRevision: number | null;
  /**
   * issue #3313 — how many dates the SERVER created. The publish dialog used to
   * count a recurring rule on the phone and promise "8 occurrences" while the
   * database held one; the organiser is now told the real number.
   */
  occurrenceCount: number;
}

const BUSINESS_EVENT_SELECT = "*";
const TICKET_SELECT =
  "id,event_id,valid_occurrence_keys,name,description,price_cents,currency,quantity_total,is_unlimited,is_free,sale_start_at,sale_end_at,min_purchase_qty,max_purchase_qty,is_hidden,is_disabled,requires_approval,allow_transfers,password_protected,available_online,available_in_person,waitlist_enabled,display_order";

const asRecord = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};

const asStringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asIsoCurrencyCodeOrNull = (value: unknown): string | null => {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
};

const asNumber = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const asBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;


const asFormat = (value: unknown, isOnline: boolean): DraftEventFormat => {
  if (value === "in_person" || value === "online" || value === "hybrid") {
    return value;
  }
  return isOnline ? "online" : "in_person";
};

const asVisibility = (value: string): DraftEventVisibility => {
  if (value === "private") return "private";
  if (value === "hidden") return "unlisted";
  return "public";
};

const asLinks = (value: unknown): BrandLinks | undefined => {
  const record = asRecord(value);
  const links: BrandLinks = {};
  for (const key of [
    "website",
    "instagram",
    "tiktok",
    "x",
    "facebook",
    "youtube",
    "linkedin",
    "threads",
  ] as const) {
    if (typeof record[key] === "string" && record[key].length > 0) {
      links[key] = record[key];
    }
  }
  return Object.keys(links).length > 0 ? links : undefined;
};

const viewStatusToLiveStatus = (status: string): LiveEventStatus => {
  if (
    status === "scheduled" ||
    status === "live" ||
    status === "cancelled" ||
    status === "ended"
  ) {
    return status;
  }
  return "scheduled";
};

export const ticketRowToTicketStub = (row: TicketTypeRow): TicketStub => ({
  id: row.id,
  name: row.name,
  validDayIds: row.valid_occurrence_keys ?? null,
  ...(Array.isArray(row.extras) ? { extras: row.extras as TicketExtraStub[] } : {}),
  priceGbp: row.is_free ? null : row.price_cents / 100,
  currency: asIsoCurrencyCodeOrNull(row.currency) ?? undefined,
  capacity: row.quantity_total,
  isFree: row.is_free,
  isUnlimited: row.is_unlimited,
  visibility: row.is_hidden
    ? "hidden"
    : row.is_disabled
      ? "disabled"
      : "public",
  displayOrder: row.display_order,
  approvalRequired: row.requires_approval,
  passwordProtected: row.password_protected,
  password: null,
  passwordConfigured: row.password_protected,
  waitlistEnabled: row.waitlist_enabled,
  minPurchaseQty: row.min_purchase_qty,
  maxPurchaseQty: row.max_purchase_qty,
  allowTransfers: row.allow_transfers,
  description: row.description,
  saleStartAt: row.sale_start_at,
  saleEndAt: row.sale_end_at,
  availableAt:
    row.available_online && row.available_in_person
      ? "both"
      : row.available_online
        ? "online"
        : "door",
});

const brandFromRow = (row: BusinessManagementEventRow): Brand => {
  const theme = asRecord(row.management_theme);
  return {
    id: row.brand_id,
    displayName: row.brand_name,
    slug: row.brand_slug,
    address: null,
    coverHue: asNumber(theme.brandCoverHue, asNumber(theme.coverHue, 25)),
    photo: row.brand_profile_photo_url ?? undefined,
    role: "owner",
    stats: { events: 0, rev: 0, rev7d: 0, attendees: 0 },
    currentLiveEvent: null,
    bio: undefined,
    tagline: undefined,
    links: asLinks(theme.brandLinks),
    displayAttendeeCount: row.brand_display_attendee_count,
  };
};

const eventFromRow = (
  row: BusinessManagementEventRow,
  tickets: TicketStub[],
  // ORCH-0865 REWORK 5: discriminator passed in from the 2-step probe
  // (fetchBusinessEventsForBrand) so the LiveEvent carries event_type
  // into the cache → home/hub tap-handlers can route trips vs events
  // correctly via routeForEventRow. View doesn't expose event_type so
  // we attach it here from the events-table probe result.
  eventType: "event" | "experience" | "trip" | "rsvp" = "event",
  // ORCH-1150 — RSVP host-control snapshot + live going count from the probe
  // (attached so the Hub list-card renders "N going" without a 2nd query path).
  rsvpMeta: {
    rsvpCapacity: number | null;
    rsvpAllowPlusOnes: boolean;
    rsvpPlusOnesMax: number;
    rsvpGuestsCanBring: boolean;
    rsvpWaitlistEnabled: boolean;
    rsvpApprovalMode: "auto" | "manual";
    rsvpDiscoverable: boolean;
    rsvpGoingCount: number;
    // ORCH-1296 [chip-in-edit-published-gap] — voluntary chip-in config from the
    // same probe, so a server-loaded RSVP editor hydrates the TRUE chip-in state
    // (was always false/null → toggle showed OFF + blank amounts on open).
    rsvpContributionEnabled: boolean;
    rsvpContributionSuggestedCents: number | null;
    rsvpContributionMinCents: number | null;
  } | null = null,
  // issue #3281 (one-day-left events) — the multi-date events' event_dates
  // rows and the rebuild, loaded on intent, so the editor shows the real days.
  // Null (a failed load) or no rows keeps the published copy.
  liveWhen: LiveWhenDays | null = null,
): LiveEvent => {
  const theme = asRecord(row.management_theme);
  const businessEvent = asRecord(theme.business_event);
  const location = asRecord(businessEvent.location);
  const settings = asRecord(businessEvent.settings);

  // ORCH-0792: dates sourced from event_dates via master_* columns on the
  // view (I-PROPOSED-AY EVENT_DATES_SOLE_DATE_AUTHORITY). The view filter
  // excludes drafts; post-backfill every non-draft row has master_*.
  const dateTimezone = row.master_timezone ?? row.timezone;
  const startSplit = splitTimestampInTz(row.master_start_at, dateTimezone);
  const endSplit = splitTimestampInTz(row.master_end_at, dateTimezone);

  return {
    id: row.id,
    serverEventId: row.id,
    brandId: row.brand_id,
    brandSlug: row.brand_slug,
    eventSlug: row.slug,
    status: viewStatusToLiveStatus(row.status),
    clientRevision: asNumber(businessEvent.clientRevision, 0),
    publishedAt: row.published_at ?? row.updated_at,
    cancelledAt: row.status === "cancelled" ? row.updated_at : null,
    endedAt: row.status === "ended" ? row.updated_at : null,
    // ORCH-0865 REWORK 5: attach event_type from the 2-step probe so
    // home/hub tap-handlers can dispatch correctly via routeForEventRow.
    event_type: eventType,
    // ORCH-1150 — RSVP host-control snapshot (inert for non-RSVP rows).
    rsvpCapacity: rsvpMeta?.rsvpCapacity ?? null,
    rsvpAllowPlusOnes: rsvpMeta?.rsvpAllowPlusOnes ?? false,
    rsvpPlusOnesMax: rsvpMeta?.rsvpPlusOnesMax ?? 0,
    rsvpGuestsCanBring: rsvpMeta?.rsvpGuestsCanBring ?? false,
    rsvpWaitlistEnabled: rsvpMeta?.rsvpWaitlistEnabled ?? false,
    rsvpApprovalMode: rsvpMeta?.rsvpApprovalMode ?? "auto",
    rsvpDiscoverable: rsvpMeta?.rsvpDiscoverable ?? false,
    rsvpGoingCount: rsvpMeta?.rsvpGoingCount ?? 0,
    // ORCH-1296 — voluntary chip-in config snapshot (inert for non-chip-in rows).
    // Feeds liveEventToEditableDraft so the edit-published chip-in toggle + amounts
    // hydrate to the TRUE stored state instead of always-off.
    rsvpContributionEnabled: rsvpMeta?.rsvpContributionEnabled ?? false,
    rsvpContributionSuggestedCents:
      rsvpMeta?.rsvpContributionSuggestedCents ?? null,
    rsvpContributionMinCents: rsvpMeta?.rsvpContributionMinCents ?? null,
    name: row.title,
    description: row.description ?? "",
    format: asFormat(businessEvent.format, row.is_online),
    // ORCH-0824: legacy `category` is read-only from JSONB for backward
    // compat with pre-ORCH-0824 events; new publishes write null (the
    // canonical replacement is partyTypes/vibeTags/musicGenres below).
    category: asStringOrNull(businessEvent.category),
    // ORCH-0824 hotfix: read taxonomy from TOP-LEVEL row columns, NOT
    // from the JSONB blob (which the publish RPC strips). Defensive
    // defaults handle pre-view-update responses where the columns aren't
    // surfaced yet.
    partyTypes: Array.isArray(row.party_types)
      ? row.party_types.filter((s): s is string => typeof s === "string")
      : [],
    vibeTags: Array.isArray(row.vibe_tags)
      ? row.vibe_tags.filter((s): s is string => typeof s === "string")
      : [],
    musicGenres: Array.isArray(row.music_genres)
      ? row.music_genres.filter((s): s is string => typeof s === "string")
      : [],
    city: asStringOrNull(row.city),
    locationGeo: ((): { lat: number; lng: number } | null => {
      const g = row.location_geo;
      if (g == null) return null;
      if (typeof g === "string") {
        const m = g.match(/^\(([-\d.]+),([-\d.]+)\)$/);
        return m ? { lng: Number(m[1]), lat: Number(m[2]) } : null;
      }
      if (
        typeof g === "object" &&
        typeof g.x === "number" &&
        typeof g.y === "number"
      ) {
        return { lng: g.x, lat: g.y };
      }
      return null;
    })(),
    // issue #3281 — the mode is the columns', never the published copy's.
    whenMode: whenModeFromColumns(row),
    date: startSplit.date,
    doorsOpen: startSplit.time,
    endsAt: endSplit.time,
    // ORCH-0877 — full UTC instants from the matview master_* columns.
    masterStartAtUtc: row.master_start_at,
    masterEndAtUtc: row.master_end_at,
    timezone: dateTimezone,
    recurrenceRule:
      businessEvent.recurrenceRule === null ||
      businessEvent.recurrenceRule === undefined
        ? null
        : (businessEvent.recurrenceRule as RecurrenceRule),
    // issue #3281 — a multi-date event's days are its event_dates rows; the
    // copy only lends each day its key and overrides.
    multiDates:
      (row.is_multi_date &&
        liveWhen?.build(liveWhen.rows.get(row.id), businessEvent.multiDates, dateTimezone)) ||
      (Array.isArray(businessEvent.multiDates)
        ? (businessEvent.multiDates as MultiDateEntry[])
        : null),
    // issue #3281 (bundle 2) — the copy above has no cancelled marks: say so.
    ...(row.is_multi_date && liveWhen?.failed
      ? { multiDatesUnverified: true as const }
      : {}),
    venueName: asStringOrNull(location.venueName) ?? row.location_text,
    address: asStringOrNull(location.address) ?? row.location_text,
    onlineUrl: row.online_url,
    hideAddressUntilTicket: asBoolean(
      businessEvent.hideAddressUntilTicket,
      true,
    ),
    coverHue: asNumber(businessEvent.coverHue ?? theme.coverHue, 25),
    coverMediaUrl: row.cover_media_url,
    coverMediaPosterUrl: asStringOrNull(row.cover_media_poster_url),
    coverMediaType: row.cover_media_type,
    coverMediaProvider: asEventCoverMediaProvider(row.cover_media_provider),
    coverMediaSourceUrl: asStringOrNull(row.cover_media_source_url),
    coverMediaCredit: asStringOrNull(row.cover_media_credit),
    coverMediaCreditUrl: asStringOrNull(row.cover_media_credit_url),
    coverMediaAlt: asStringOrNull(row.cover_media_alt),
    // #3288 — load the additional photos. An absent column stays UNKNOWN
    // (undefined) so the editor never diffs against — or saves — a fabricated
    // empty gallery; a present array (or null → []) is the stored truth.
    ...(row.cover_media_gallery === undefined
      ? {}
      : {
          coverGallery: Array.isArray(row.cover_media_gallery)
            ? row.cover_media_gallery
            : [],
        }),
    currency:
      asIsoCurrencyCodeOrNull(row.currency) ??
      tickets.find(
        (ticket) =>
          !ticket.isFree && asIsoCurrencyCodeOrNull(ticket.currency) !== null,
      )?.currency,
    tickets,
    visibility: asVisibility(row.visibility),
    requireApproval: asBoolean(
      settings.requireApproval,
      tickets.some((t) => t.approvalRequired),
    ),
    allowTransfers: asBoolean(
      settings.allowTransfers,
      tickets.every((t) => t.allowTransfers),
    ),
    hideRemainingCount: asBoolean(settings.hideRemainingCount, false),
    passwordProtected: asBoolean(
      settings.passwordProtected,
      tickets.some((t) => t.passwordProtected),
    ),
    // #1022 C-3 — BUSINESS_EVENT_SELECT is "*", so the three columns are
    // ALWAYS present (as null) on a never-themed event. The old
    // `!== undefined` guard was therefore always true and yielded a non-null
    // {null,null,null}, which JSON.stringify-compared unequal to the editor's
    // `null` and forged a phantom diff (spurious reason prompt + a DB write of
    // three nulls over three nulls). Normalising collapses it to null.
    themeOverrides: themeOverridesFromColumns(row),
    privateGuestList: asBoolean(settings.privateGuestList, false),
    // issue #3827 going-box — guests on the host's own list (0..5000).
    extraGuestCount: asExtraGuestCount(settings.extraGuestCount),
    inPersonPaymentsEnabled: asBoolean(
      settings.inPersonPaymentsEnabled,
      tickets.some(
        (ticket) =>
          ticket.availableAt === "both" || ticket.availableAt === "door",
      ),
    ),
    // ORCH-1006 — per-offering pricing switches from events.pass_* (NULL = inherit).
    pricingSwitches: {
      passTax: row.pass_tax ?? null,
      passMinglaFee: row.pass_mingla_fee ?? null,
      passServiceFee: row.pass_service_fee ?? null,
    },
    orders: [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const fetchTicketsForEvent = async (eventId: string): Promise<TicketStub[]> => {
  const { data, error } = await supabase
    .from("ticket_types")
    .select(TICKET_SELECT)
    .eq("event_id", eventId)
    .is("deleted_at", null)
    .order("display_order", { ascending: true });

  if (error !== null) throw error;
  return ((data ?? []) as TicketTypeRow[]).map(ticketRowToTicketStub);
};


const detailFromRow = async (
  row: BusinessManagementEventRow,
  // ORCH-1172 R3 — the single-event read needs to thread event_type + the RSVP
  // host-control snapshot through to eventFromRow, exactly like the LIST path
  // (fetchBusinessEventsForBrand) does. The management view exposes neither, so
  // the single-event by-id reader probes them off the events table and passes
  // them in. Without this, a server-loaded RSVP editor hydrates rsvp_* as
  // defaults (discoverable=false, capacity=null, approval=auto …) → wrong-on
  // -open render + a full-state save that reverts the real DB values (R3 clobber).
  eventType: "event" | "experience" | "trip" | "rsvp" = "event",
  rsvpMeta: {
    rsvpCapacity: number | null;
    rsvpAllowPlusOnes: boolean;
    rsvpPlusOnesMax: number;
    rsvpGuestsCanBring: boolean;
    rsvpWaitlistEnabled: boolean;
    rsvpApprovalMode: "auto" | "manual";
    rsvpDiscoverable: boolean;
    rsvpGoingCount: number;
    // ORCH-1296 — voluntary chip-in config threaded from the by-id probe.
    rsvpContributionEnabled: boolean;
    rsvpContributionSuggestedCents: number | null;
    rsvpContributionMinCents: number | null;
  } | null = null,
): Promise<BusinessEventDetail> => {
  const [tickets, liveWhen] = await Promise.all([
    fetchTicketsForEvent(row.id),
    loadLiveWhenDates(row.is_multi_date ? [row.id] : []),
  ]);
  return {
    event: eventFromRow(
      row,
      tickets,
      eventType,
      rsvpMeta,
      liveWhen,
    ),
    brand: brandFromRow(row),
    tickets,
  };
};

export const fetchBusinessEventsForBrand = async (
  brandId: string,
): Promise<LiveEvent[]> => {
  // orch-strict-grep-allow events-type-filter — view doesn't expose event_type; trip exclusion via 2-step probe below (.from("events").select("id, event_type")) — pattern documented in ORCH-0859 REWORK 2
  const { data, error } = await supabase
    .from("business_management_events_view")
    .select(BUSINESS_EVENT_SELECT)
    .eq("brand_id", brandId)
    .order("published_at", { ascending: false, nullsFirst: false });

  if (error !== null) throw error;
  const rows = (data ?? []) as BusinessManagementEventRow[];

  // ORCH-0859 REWORK 2 (operator smoke #1): exclude event_type='trip' so
  // trip-planner trips don't leak into the events tab. Trips live in their
  // own /hub/trips view via useTripsByBrand. The view doesn't expose
  // event_type, so filter client-side via a second small query.
  // Mirrors the filter the discover-merged-events edge function already
  // applies for the consumer feed
  // (supabase/functions/discover-merged-events/index.ts).
  let filteredRows = rows;
  // ORCH-0865 REWORK 5: capture event_type per id so we can attach it to
  // the LiveEvent output (defensive: tap-handlers route trips → /trip/{id}
  // even if a trip leaks past this filter via a future regression).
  // ORCH-1150 — the map now also carries 'rsvp' so RSVP rows reach the Hub
  // event list with event_type='rsvp' (rendered as "N going" by EventListCard).
  const eventTypeById = new Map<
    string,
    "event" | "experience" | "trip" | "rsvp"
  >();
  // issue #3284 — the organiser's refund terms from the same probe, so a live
  // event opened from the list edits against its REAL terms.
  const refundPolicyById = new Map<string, RefundPolicy | null | undefined>();
  const cancelledDatesById = new Map<string, CancelledDateRows>();
  // ORCH-1150 — per-RSVP host-control snapshot from the same probe.
  const rsvpMetaById = new Map<
    string,
    {
      rsvpCapacity: number | null;
      rsvpAllowPlusOnes: boolean;
      rsvpPlusOnesMax: number;
      rsvpGuestsCanBring: boolean;
      rsvpWaitlistEnabled: boolean;
      rsvpApprovalMode: "auto" | "manual";
      rsvpDiscoverable: boolean;
      rsvpGoingCount: number;
      // ORCH-1296 — voluntary chip-in config (same probe as the 6 host-controls).
      rsvpContributionEnabled: boolean;
      rsvpContributionSuggestedCents: number | null;
      rsvpContributionMinCents: number | null;
    }
  >();
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    // orch-strict-grep-allow events-type-filter — this IS the filter probe (returns event_type for client-side trip rejection)
    // ORCH-1150 — also pull the RSVP host-control columns so the Hub list-card
    // can render "N going" + the manage-sheet a pending badge.
    const typesResp = await supabase
      .from("events")
      .select(
        "id, event_type, rsvp_capacity, rsvp_allow_plus_ones, rsvp_plus_ones_max, rsvp_guests_can_bring, rsvp_waitlist_enabled, rsvp_approval_mode, rsvp_discoverable, rsvp_contribution_enabled, rsvp_contribution_suggested_cents, rsvp_contribution_min_cents, refund_policy, event_dates(start_at)",
      )
      .in("id", ids)
      // issue #3281 (bundle 7e) — only the cancelled dates come back; every event does.
      .eq("event_dates.status", "cancelled");
    if (typesResp.error !== null) throw typesResp.error;
    const tripIds = new Set<string>();
    const rsvpIds: string[] = [];
    for (const r of (typesResp.data ?? []) as Array<{
      id: string;
      event_type: "event" | "experience" | "trip" | "rsvp" | null;
      rsvp_capacity: number | null;
      rsvp_allow_plus_ones: boolean | null;
      rsvp_plus_ones_max: number | null;
      rsvp_guests_can_bring: boolean | null;
      rsvp_waitlist_enabled: boolean | null;
      rsvp_approval_mode: "auto" | "manual" | null;
      rsvp_discoverable: boolean | null;
      // ORCH-1296 — chip-in columns (not modelled on the generated types).
      rsvp_contribution_enabled: boolean | null;
      rsvp_contribution_suggested_cents: number | null;
      rsvp_contribution_min_cents: number | null;
      // issue #3284 — events.refund_policy (jsonb; not on the generated types).
      refund_policy?: unknown;
      event_dates?: CancelledDateRows;
    }>) {
      const t = r.event_type ?? "event";
      eventTypeById.set(r.id, t);
      refundPolicyById.set(r.id, refundPolicyFromColumn(r.refund_policy));
      cancelledDatesById.set(r.id, r.event_dates);
      if (t === "trip") tripIds.add(r.id);
      if (t === "rsvp") {
        rsvpIds.push(r.id);
        rsvpMetaById.set(r.id, {
          rsvpCapacity: r.rsvp_capacity ?? null,
          rsvpAllowPlusOnes: r.rsvp_allow_plus_ones ?? false,
          rsvpPlusOnesMax: r.rsvp_plus_ones_max ?? 0,
          rsvpGuestsCanBring: r.rsvp_guests_can_bring ?? false,
          rsvpWaitlistEnabled: r.rsvp_waitlist_enabled ?? false,
          rsvpApprovalMode: r.rsvp_approval_mode ?? "auto",
          rsvpDiscoverable: r.rsvp_discoverable ?? false,
          rsvpGoingCount: 0,
          rsvpContributionEnabled: r.rsvp_contribution_enabled ?? false,
          rsvpContributionSuggestedCents:
            r.rsvp_contribution_suggested_cents ?? null,
          rsvpContributionMinCents: r.rsvp_contribution_min_cents ?? null,
        });
      }
    }
    filteredRows = rows.filter((r) => !tripIds.has(r.id));
    // ORCH-1150 — resolve the live confirmed-attending count per RSVP via the
    // host-read RLS (the host owns these events). Non-fatal: count stays 0 on error.
    if (rsvpIds.length > 0) {
      const { data: rsvpRows, error: rsvpErr } = await supabase
        .from("event_rsvps")
        .select("event_id, plus_count")
        .in("event_id", rsvpIds)
        .eq("rsvp_status", "going")
        .eq("approval_status", "approved");
      if (rsvpErr === null && Array.isArray(rsvpRows)) {
        for (const r of rsvpRows as Array<{
          event_id: string;
          plus_count: number | null;
        }>) {
          const meta = rsvpMetaById.get(r.event_id);
          if (meta !== undefined) {
            meta.rsvpGoingCount += 1 + (r.plus_count ?? 0);
          }
        }
      } else if (rsvpErr !== null) {
        console.warn("[ORCH-1150] rsvp going-count probe failed", rsvpErr);
      }
    }
  }

  const [ticketLists, liveWhen] = await Promise.all([
    Promise.all(filteredRows.map((row) => fetchTicketsForEvent(row.id))),
    loadLiveWhenDates(
      filteredRows.filter((row) => row.is_multi_date).map((row) => row.id),
    ),
  ]);
  return filteredRows.map((row, idx) =>
    withCancelledDays(
      withRefundPolicy(
        eventFromRow(
          row,
          ticketLists[idx] ?? [],
          eventTypeById.get(row.id) ?? "event",
          rsvpMetaById.get(row.id) ?? null,
          liveWhen,
        ),
        refundPolicyById.get(row.id),
      ),
      cancelledDatesById.get(row.id),
    ),
  );
};

/**
 * issue #3284 — read `events.refund_policy` into the live model's three states:
 * a policy, null (the organiser set no terms), or undefined (UNKNOWN — the column
 * was not read, or holds a value the database could never store). Unknown is
 * never collapsed into "no terms" (I-3284-UNKNOWN-IS-NOT-NONE).
 */
const refundPolicyFromColumn = (
  raw: unknown,
): RefundPolicy | null | undefined => {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  return parseOfferingRefundPolicy(raw) ?? undefined;
};

/** Attach the probe's refund terms to a LiveEvent (unknown leaves the key off). */
const withRefundPolicy = (
  event: LiveEvent,
  refundPolicy: RefundPolicy | null | undefined,
): LiveEvent =>
  refundPolicy === undefined ? event : { ...event, refundPolicy };

/** issue #3281 (bundle 7e) — an event's cancelled event_dates rows, from a probe. */
type CancelledDateRows = Array<{ start_at: string }> | null | undefined;

/**
 * issue #3281 (bundle 7e) — the cancelled days of a single-date or recurring
 * event, in its own zone. A multi-date event marks its `multiDates` instead.
 */
const withCancelledDays = (event: LiveEvent, rows: CancelledDateRows): LiveEvent => {
  if (event.whenMode === "multi_date" || !rows?.length) return event;
  const cancelledDays = rows.flatMap(
    (r) => splitTimestampInTz(r.start_at, event.timezone).date ?? [],
  );
  return { ...event, cancelledDays };
};

/** #4334 — the saved pin columns the by-id probe reads (the view lacks them). */
interface SavedPinColumns {
  location_provider_place_id?: string | null;
  // The column's CHECK allows only 'exact' | 'approximate' | NULL.
  coordinate_precision?: LiveEvent["coordinatePrecision"];
}

export const fetchBusinessEventById = async (
  eventId: string,
): Promise<BusinessEventDetail | null> => {
  // ORCH-0859 REWORK 3 (events-type-filter audit): view doesn't expose
  // event_type. Do a second small probe against events to reject trips.
  // Single-event detail is event-only; trip detail lives at /trip/{id}.
  // orch-strict-grep-allow events-type-filter — this IS the filter probe (returns event_type for client-side trip rejection)
  // ORCH-1006: also grab the RAW (nullable) pass_* overrides here — the
  // management view only exposes resolved/no switches, but the edit screen
  // needs the raw per-offering values to show inherit-vs-override correctly.
  // ORCH-1172 R3: ALSO grab the 6 rsvp_* host-control columns (same view-
  // doesn't-expose-these reason) so a server-loaded RSVP editor hydrates the
  // REAL saved values instead of defaults — mirrors fetchBusinessEventsForBrand.
  // ORCH-1296 [chip-in-edit-published-gap]: ALSO grab the 3 rsvp_contribution_*
  // columns (same view-doesn't-expose-these reason) so a server-loaded RSVP editor
  // hydrates the TRUE chip-in state (toggle + amounts) instead of always-off/blank.
  // orch-strict-grep-allow events-type-filter — by-id probe (.eq("id")) that READS
  // event_type to resolve the row's type + rsvp meta; it must not filter by it.
  const typeResp = await supabase
    .from("events")
    .select(
      "id, event_type, pass_tax, pass_mingla_fee, pass_service_fee, " +
        "rsvp_capacity, rsvp_allow_plus_ones, rsvp_plus_ones_max, rsvp_guests_can_bring, " +
        "rsvp_waitlist_enabled, rsvp_approval_mode, rsvp_discoverable, " +
        "rsvp_contribution_enabled, rsvp_contribution_suggested_cents, rsvp_contribution_min_cents, " +
        // issue #3284 — the refund terms the edit surface diffs and gates against.
        "refund_policy, " +
        // issue #3281 — the pricing mode, for the ticket sheet's capacity and price hints.
        "multi_date_pricing_mode, " +
        // #4334 — the saved pin's place id and precision (the view lacks them).
        "location_provider_place_id, coordinate_precision, " +
        // issue #3281 (bundle 7e) — the cancelled dates (filtered below).
        "event_dates(start_at)",
    )
    .eq("id", eventId)
    .eq("event_dates.status", "cancelled")
    .maybeSingle();
  if (typeResp.error !== null) throw typeResp.error;
  // ORCH-1172 R3 — the SELECT pulls rsvp_* columns the Supabase generated types
  // don't model on `events`, so `typeResp.data` infers as GenericStringError.
  // Cast to the known nullable shape BEFORE reading any field (the same overlay
  // pattern ORCH-1006 used for pass_*; the columns exist server-side).
  const probeRow = (typeResp.data ?? null) as {
    event_type?: "event" | "experience" | "trip" | "rsvp" | null;
    pass_tax?: boolean | null;
    pass_mingla_fee?: boolean | null;
    pass_service_fee?: boolean | null;
    rsvp_capacity?: number | null;
    rsvp_allow_plus_ones?: boolean | null;
    rsvp_plus_ones_max?: number | null;
    rsvp_guests_can_bring?: boolean | null;
    rsvp_waitlist_enabled?: boolean | null;
    rsvp_approval_mode?: "auto" | "manual" | null;
    rsvp_discoverable?: boolean | null;
    // ORCH-1296 — chip-in columns (not modelled on the generated events types).
    rsvp_contribution_enabled?: boolean | null;
    rsvp_contribution_suggested_cents?: number | null;
    rsvp_contribution_min_cents?: number | null;
    // issue #3284 — events.refund_policy (jsonb; not on the generated types).
    refund_policy?: unknown;
    multi_date_pricing_mode?: string | null;
    event_dates?: CancelledDateRows;
  } & SavedPinColumns | null;
  if (probeRow !== null && probeRow.event_type === "trip") {
    return null;
  }
  const rawSwitches = probeRow;
  // ORCH-1172 R3 — resolve the discriminator + RSVP host-control snapshot from
  // the probe row. rsvpGoingCount is NOT needed for the editor's clobber-safe
  // hydration (it's a display-only notice), so it's left 0 here — pulling the
  // live count is OPTIONAL and out of the clobber scope (SPEC §B1.2).
  const resolvedEventType: "event" | "experience" | "trip" | "rsvp" =
    probeRow?.event_type ?? "event";
  const rsvpMeta =
    resolvedEventType === "rsvp" && probeRow !== null
      ? {
          rsvpCapacity: probeRow.rsvp_capacity ?? null,
          rsvpAllowPlusOnes: probeRow.rsvp_allow_plus_ones ?? false,
          rsvpPlusOnesMax: probeRow.rsvp_plus_ones_max ?? 0,
          rsvpGuestsCanBring: probeRow.rsvp_guests_can_bring ?? false,
          rsvpWaitlistEnabled: probeRow.rsvp_waitlist_enabled ?? false,
          rsvpApprovalMode: probeRow.rsvp_approval_mode ?? "auto",
          rsvpDiscoverable: probeRow.rsvp_discoverable ?? false,
          rsvpGoingCount: 0,
          // ORCH-1296 — the TRUE stored chip-in config so the editor hydrates the
          // toggle + amounts correctly (was always off/blank on open — the LOAD gap).
          rsvpContributionEnabled: probeRow.rsvp_contribution_enabled ?? false,
          rsvpContributionSuggestedCents:
            probeRow.rsvp_contribution_suggested_cents ?? null,
          rsvpContributionMinCents:
            probeRow.rsvp_contribution_min_cents ?? null,
        }
      : null;

  // orch-strict-grep-allow events-type-filter — view doesn't expose event_type; trip exclusion via probe above
  const { data, error } = await supabase
    .from("business_management_events_view")
    .select(BUSINESS_EVENT_SELECT)
    .eq("id", eventId)
    .maybeSingle();

  if (error !== null) throw error;
  if (data === null) return null;
  const detail = await detailFromRow(
    data as BusinessManagementEventRow,
    resolvedEventType,
    rsvpMeta,
  );
  // ORCH-1006 — overlay the raw nullable switch overrides onto the LiveEvent so
  // the edit screen seeds inherit (null) vs explicit override correctly.
  if (rawSwitches !== null) {
    detail.event.pricingSwitches = {
      passTax: rawSwitches.pass_tax ?? null,
      passMinglaFee: rawSwitches.pass_mingla_fee ?? null,
      passServiceFee: rawSwitches.pass_service_fee ?? null,
    };
  }
  // issue #3284 — the refund terms, so EditPublishedScreen edits and diffs against
  // what is actually published (and the refund sheet can pre-fill from them).
  if (probeRow !== null) {
    detail.event = withCancelledDays(
      withRefundPolicy(detail.event, refundPolicyFromColumn(probeRow.refund_policy)),
      probeRow.event_dates,
    );
    // #4334 — the saved pin's place id and precision seed the editor, so an
    // untouched pin, or a re-pick of the same place, is not a change, and a
    // refined pin is saved with the id it belongs to.
    detail.event = {
      ...detail.event,
      locationProviderPlaceId: probeRow.location_provider_place_id ?? null,
      coordinatePrecision: probeRow.coordinate_precision ?? null,
    };
    // issue #3281 — so the edit screen's ticket sheet can say what a guest uses.
    const mode = probeRow.multi_date_pricing_mode;
    if (mode === "per_day" || mode === "all_days") {
      detail.event = { ...detail.event, multiDatePricingMode: mode };
    }
  }
  return detail;
};

// ORCH-1150: exported so rsvpEvents.publishRsvpDraft reuses the SAME mapping.
export const eventFromPublishResponse = (
  response: PublishRpcResponse,
): PublishedBusinessEvent => {
  const businessEvent = asRecord(asRecord(response.event.theme).business_event);
  const eventCurrency = asIsoCurrencyCodeOrNull(response.event.currency);
  const paidTicketMissingCurrency = (response.tickets ?? []).some(
    (ticket) =>
      ticket.price_cents > 0 &&
      eventCurrency === null &&
      asIsoCurrencyCodeOrNull(ticket.currency) === null,
  );
  if (paidTicketMissingCurrency) {
    // The server's money-bearing transition contract should reject this before
    // committing. Keep the client fail-closed if a malformed response ever
    // escapes that boundary, while allowing genuinely free events to retain
    // their truthful null currency.
    throw new Error("event_currency_required");
  }
  // ORCH-0792: extract master event_dates row from the RPC response so the
  // synthetic BusinessManagementEventRow has master_* populated, matching
  // what business_management_events_view returns on subsequent fetches.
  const masterRow =
    (response.eventDates ?? []).find((d) => d.is_master === true) ?? null;
  const row: BusinessManagementEventRow = {
    id: response.event.id,
    brand_id: response.event.brand_id,
    created_by: response.event.created_by,
    brand_slug: response.brand.slug,
    brand_name: response.brand.name,
    brand_profile_photo_url: null,
    brand_display_attendee_count: false,
    title: response.event.title,
    description: response.event.description,
    slug: response.event.slug,
    location_text: response.event.location_text,
    online_url: response.event.online_url,
    is_online: response.event.is_online,
    is_recurring: response.event.is_recurring,
    is_multi_date: response.event.is_multi_date,
    recurrence_rules: response.event.recurrence_rules,
    cover_media_url: response.event.cover_media_url,
    cover_media_poster_url: response.event.cover_media_poster_url ?? null,
    cover_media_type: response.event.cover_media_type,
    cover_media_provider: response.event.cover_media_provider ?? null,
    cover_media_source_url: response.event.cover_media_source_url ?? null,
    cover_media_credit: response.event.cover_media_credit ?? null,
    cover_media_credit_url: response.event.cover_media_credit_url ?? null,
    cover_media_alt: response.event.cover_media_alt ?? null,
    // #3288 — carry the gallery through (undefined stays unknown).
    cover_media_gallery: response.event.cover_media_gallery,
    currency: eventCurrency,
    visibility: response.event.visibility,
    show_on_discover: false,
    status: response.event.status,
    published_at: response.event.published_at,
    timezone: response.event.timezone,
    created_at: response.event.created_at,
    updated_at: response.event.updated_at,
    management_theme: {
      ...asRecord(response.event.theme),
      business_event: businessEvent,
    },
    master_start_at: masterRow?.start_at ?? null,
    master_end_at: masterRow?.end_at ?? null,
    master_timezone: masterRow?.timezone ?? null,
    master_event_date_id: masterRow?.id ?? null,
    // ORCH-0824 hotfix: forward the new top-level columns from the
    // publish RPC response so the synthetic row matches what the
    // management view returns on subsequent fetches.
    city: response.event.city ?? null,
    party_types: response.event.party_types ?? null,
    vibe_tags: response.event.vibe_tags ?? null,
    music_genres: response.event.music_genres ?? null,
    location_geo: response.event.location_geo ?? null,
    // issue #1039 — forward the REAL theme overrides from the publish RPC
    // response (to_jsonb(v_event) carries them) instead of hardcoding null, so
    // the synthetic post-publish row matches what business_management_events_view
    // returns on subsequent fetches. Without this, publish -> immediately-edit
    // shows brand-default even with the view fix, because the ORCH-1172 R4
    // re-seed can't rescue it (synthetic seed and view refetch share the same
    // updated_at, so the seed key never changes).
    theme_color_override: response.event.theme_color_override ?? null,
    theme_font_override: response.event.theme_font_override ?? null,
    theme_animation_override: response.event.theme_animation_override ?? null,
    theme_gradient_override: response.event.theme_gradient_override ?? null,
  };
  const tickets = (response.tickets ?? []).map(ticketRowToTicketStub);
  return {
    event: eventFromRow(row, tickets),
    brand: {
      id: response.brand.id,
      slug: response.brand.slug,
      displayName: response.brand.name,
    },
    tickets,
    clientRevision: response.client_revision,
    occurrenceCount: (response.eventDates ?? []).length,
  };
};

/**
 * issue #2160 — persist the organiser's multi-day pricing choice.
 *
 * A dedicated RPC rather than a key threaded through the publish payload: the
 * column is independent of everything publish writes, and threading it would
 * mean re-emitting a live publish RPC for one field. The DATABASE trigger
 * `events_multi_date_pricing_mode_locked` is the authority and is fail-closed,
 * so this call is safe to make from any surface.
 *
 * THROWS on failure — services throw, they never swallow. `multi_date_pricing_
 * mode_locked` is the caller's cue that a guest already holds a ticket.
 */
export const setEventMultiDatePricingMode = async (
  eventId: string,
  mode: MultiDatePricingMode,
): Promise<MultiDatePricingMode> => {
  const { data, error } = await supabase.rpc(
    "biz_set_event_multi_date_pricing_mode",
    { p_event_id: eventId, p_mode: mode },
  );
  if (error !== null) throw error;
  return data === "all_days" ? "all_days" : "per_day";
};

export const publishBusinessEventDraft = async (
  draft: DraftEvent,
  clientRevision: number | null = draft.clientRevision ?? null,
  invites?: { selectionRevision: number | null; confirmed: boolean },
): Promise<PublishedBusinessEvent> => {
  // #3439: pair the base with THIS draft snapshot before any awaited write.
  // A cover poll may advance the shared base while refund terms are saving.
  const publishCoverBase = coverBasePayload(draft.id);
  // ══ issue #3284 — refund terms FIRST, fail closed ════════════════════════
  // The organiser's terms are written to events.refund_policy through the one
  // gated owner (a draft row takes them with no reason and no sales gate) BEFORE
  // the event goes public. A refusal or a thrown error stops the publish: a
  // published event must never silently lose the terms the organiser chose. A
  // draft with no terms makes no call at all, so organisers who never touch the
  // refund card publish exactly as before — even against a server that does not
  // have the owner yet.
  const refundPolicy = draft.refundPolicy ?? null;
  if (refundPolicy !== null) {
    const refundResult = await setOfferingRefundPolicy(draft.id, refundPolicy, null);
    if (!refundResult.ok) {
      throw new OfferingRefundTermsError(
        refundResult.reason,
        refundResult.affectedOrderCount,
      );
    }
  }

  const payload = draftToServerUpdate(draft, {});
  const { data, error } = await supabase.rpc(
    "issue_1719_publish_event_with_poster",
    {
      p_event_id: draft.id,
      p_draft_payload: {
        ...payload,
        ...publishCoverBase,
        visibility: publishedVisibilityForDraft(draft.visibility),
        // #1653 — business_publish_event_draft promotes the pin AND its
        // precision from these top-level keys. The payload never carried them,
        // so the precision half never ran: every published event has
        // coordinate_precision NULL (the pin itself arrived via the autosave
        // column, which has no precision). Same values the draft already holds.
        locationGeo: draft.locationGeo,
        coordinatePrecision: draft.coordinatePrecision ?? null,
        ...(invites?.selectionRevision !== null && invites?.selectionRevision !== undefined
          ? {
              invite_selection_revision: invites.selectionRevision,
              invite_selection_confirmed: invites.confirmed,
            }
          : {}),
      },
      p_client_revision: clientRevision,
    },
  );

  if (error !== null) throw error;
  const response = data as PublishRpcResponse | null;
  if (response === null) {
    throw new Error("Publish did not return a durable event.");
  }
  if (response.event.slug.startsWith("draft-")) {
    throw new Error("Publish returned a draft placeholder slug.");
  }

  // ══ issue #2160 — apply the organiser's multi-day pricing choice ═════════
  // Only when it is NOT the default: `events.multi_date_pricing_mode` is
  // `NOT NULL DEFAULT 'per_day'`, so a per_day event needs no call at all and
  // the publish path stays byte-identical for every event that does not use
  // this feature (single-date, recurring, RSVP, trip, experience, and every
  // multi-date event that keeps the default).
  //
  // FAIL-SOFT, DELIBERATELY, AND ONLY IN THIS DIRECTION. The event is already
  // published and the organiser is already past this screen; throwing here
  // would surface a publish failure for an event that published fine. The
  // fallback state is `per_day`, which is the mode that CANNOT give a day away
  // for free — so the failure mode costs the organiser nothing. It is logged,
  // never swallowed silently (Constitution #3).
  const chosenPricingMode = draftMultiDatePricingMode(
    (draft as { multiDatePricingMode?: unknown }).multiDatePricingMode,
  );
  // issue #3313 — ONLY a multi-date event carries this choice; the control
  // renders nowhere else. A draft switched from multi-date to recurring keeps a
  // stale "all_days" in its store, and applying it here would let a guest buy
  // every night of a recurring event for the price of one.
  if (draft.whenMode === "multi_date" && chosenPricingMode !== "per_day") {
    try {
      await setEventMultiDatePricingMode(response.event.id, chosenPricingMode);
    } catch (pricingModeError) {
      console.error(
        "[businessEvents] multi-day pricing mode not applied at publish",
        response.event.id,
        pricingModeError instanceof Error
          ? pricingModeError.message
          : String(pricingModeError),
      );
    }
  }

  // ORCH-0808 — organizer-funnel event. Fires on every successful publish
  // (NOT every re-publish — `business_publish_event_draft` RPC only succeeds
  // on the draft→live transition; subsequent edits go through update RPCs).
  // Fire-and-forget; no-op when AppsFlyer env missing.
  logAppsFlyerEvent("mingla_event_published", {
    event_id: response.event.id,
    brand_id: response.brand.id,
  });

  return eventFromPublishResponse(response);
};

export const cancelBusinessEvent = async (
  eventId: string,
): Promise<PublishedBusinessEvent> => {
  const { data, error } = await supabase.rpc("business_cancel_event", {
    p_event_id: eventId,
  });

  if (error !== null) throw error;
  const response = data as PublishRpcResponse | null;
  if (response === null) {
    throw new Error("Cancel did not return a durable event.");
  }
  // #1179 [cancel-refund-fanout] — best-effort kickoff of the buyer auto-refund
  // fan-out once the event is durably cancelled. This is a LATENCY optimisation
  // ONLY: correctness is guaranteed by the backstop pg_cron, which re-drives any
  // run the kickoff missed. Strictly transparent to the cancel flow: the try/catch
  // swallows any SYNCHRONOUS failure (e.g. an absent functions client) and the
  // trailing .catch() swallows any ASYNC rejection, so neither a failure nor the
  // absence of the fan-out endpoint can ever reject into cancelBusinessEvent's
  // promise or alter the mapped event (the RPC already succeeded).
  try {
    void supabase.functions
      .invoke("event-cancel-refund-fanout", { body: { event_id: eventId } })
      .catch(() => {
        /* backstop cron re-drives — see supabase/functions/event-cancel-refund-fanout */
      });
  } catch {
    /* fan-out client unavailable — backstop cron re-drives */
  }
  return eventFromPublishResponse(response);
};

export interface EventDraftLifecycleResult {
  event: Record<string, unknown> & {
    id: string;
    brand_id: string;
    status: string;
  };
  client_revision: number;
}

const requireEventDraftLifecycleResult = (
  value: unknown,
  operation: "Unpublish" | "Duplicate",
): EventDraftLifecycleResult => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${operation} did not return a durable event draft.`);
  }
  const result = value as Partial<EventDraftLifecycleResult>;
  if (
    result.event === null ||
    typeof result.event !== "object" ||
    typeof result.event.id !== "string" ||
    result.event.status !== "draft"
  ) {
    throw new Error(`${operation} returned an invalid event draft.`);
  }
  return result as EventDraftLifecycleResult;
};

// Both draft-lifecycle owners take the same argument, raise the same errors,
// and validate the same envelope. One caller keeps them from drifting apart.
const callEventDraftLifecycleRpc = async (
  rpc: "business_unpublish_event_to_draft" | "business_duplicate_event_as_draft",
  eventId: string,
  operation: "Unpublish" | "Duplicate",
): Promise<EventDraftLifecycleResult> => {
  const { data, error } = await supabase.rpc(rpc, { p_event_id: eventId });
  if (error !== null) throw error;
  return requireEventDraftLifecycleResult(data, operation);
};

export const unpublishBusinessEventToDraft = (
  eventId: string,
): Promise<EventDraftLifecycleResult> =>
  callEventDraftLifecycleRpc(
    "business_unpublish_event_to_draft",
    eventId,
    "Unpublish",
  );

export const duplicateBusinessEventAsDraft = (
  eventId: string,
): Promise<EventDraftLifecycleResult> =>
  callEventDraftLifecycleRpc(
    "business_duplicate_event_as_draft",
    eventId,
    "Duplicate",
  );

// The fragmented and atomic live-event owners differ only in which RPC they
// reach and what they carry. Sharing the envelope check keeps one definition
// of "the server answered with a usable patch result".
const callLiveEventPatchRpc = async (
  rpc:
    | "business_update_live_event"
    | "business_update_live_event_atomic"
    | "business_preflight_refund_all_save",
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const { data, error } = await supabase.rpc(rpc, args);
  if (error !== null) throw new Error(error.message ?? `${rpc}_failed`);
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${rpc}_empty_response`);
  }
  return data as Record<string, unknown>;
};

export const patchPublishedEventCore = (
  eventId: string,
  patch: Partial<EditableLiveEventFields>,
  reason: string,
  clientRevision: number | null = null,
): Promise<Record<string, unknown>> =>
  callLiveEventPatchRpc("business_update_live_event", {
    p_event_id: eventId,
    p_patch: patch,
    p_reason: reason,
    p_client_revision: clientRevision,
  });

export interface AtomicPublishedEventPatch {
  core: Partial<EditableLiveEventFields>;
  taxonomy?: Omit<PatchEventTaxonomyInput, "eventId">;
  when?: PatchEventWhenInput["whenPayload"] & {
    acknowledgeSoldImpact?: boolean;
  };
  theme?: ThemeInput | null;
  pricing?: {
    passTax: boolean | null;
    passMinglaFee: boolean | null;
    passServiceFee: boolean | null;
  };
  cover?: { clear: true } | { selectionRef: string };
  // #3288 — the full additional-photos list, sent only when it changed. The
  // server writes it AFTER the cover block, so removing the cover in the same
  // save can never take the gallery with it.
  gallery?: OfferingGalleryImage[];
}

// issue #1023 wave 2 — the server's theme branch writes the gradient from
// `theme.gradient` ("#first,#second"), the same single value the columns store,
// and the font as its canonical value (a bundled family saves as its slug).
const withThemeGradient = (
  patch: AtomicPublishedEventPatch,
): AtomicPublishedEventPatch | (Omit<AtomicPublishedEventPatch, "theme"> & {
  theme: Record<string, string | null> | null;
}) => {
  if (patch.theme === undefined || patch.theme === null) return patch;
  const { color2, ...theme } = patch.theme;
  return {
    ...patch,
    theme: {
      color: theme.color ?? null,
      font: canonicalThemeFont(theme.font ?? null),
      animation: theme.animation ?? null,
      gradient: gradientToColumn(theme.color, color2),
    },
  };
};

// The save as the server takes it: one shape for the save and for the check
// "Refund all & change" makes before it (issue #3281, bundle 7c).
const atomicSaveArgs = (
  eventId: string,
  patch: AtomicPublishedEventPatch,
  reason: string,
  clientRevision: number,
): Record<string, unknown> => ({
  p_event_id: eventId,
  p_patch: withThemeGradient(
    // issue #3281 — every date goes, cancelled ones too, without the
    // display-only flag.
    patch.when === undefined
      ? patch
      : {
          ...patch,
          when: {
            ...patch.when,
            multiDates: multiDatesWithoutCancelledFlag(patch.when.multiDates),
          },
        },
  ),
  p_reason: reason,
  p_client_revision: clientRevision,
});

export const patchPublishedEventAtomically = (
  eventId: string,
  patch: AtomicPublishedEventPatch,
  reason: string,
  clientRevision: number,
): Promise<Record<string, unknown>> =>
  callLiveEventPatchRpc(
    "business_update_live_event_atomic",
    atomicSaveArgs(eventId, patch, reason, clientRevision),
  );

/** Why "Refund all & change" would not save; no money has moved. */
export interface RefundAllRefusal {
  ok: false;
  /** An order couldn't be refunded, or the save would refuse after it. */
  stage: "refund" | "save";
  code: string;
  orderId: string | null;
  /** issue_3285_event_date_hold_reason, when a removed date is held. */
  hold: string | null;
  heldStartAt: string | null;
  heldTimezone: string | null;
}

/**
 * issue #3281 (bundle 7c) — would this save go through once these orders are
 * refunded? The server runs both and undoes them; no money moves. Throws on
 * anything that is not a clear answer, so a caller can't read one as a yes.
 */
export const preflightRefundAllSave = async (
  eventId: string,
  patch: AtomicPublishedEventPatch,
  reason: string,
  clientRevision: number,
  orders: RefundAllRequest[],
): Promise<{ ok: true } | RefundAllRefusal> => {
  const answer = await callLiveEventPatchRpc("business_preflight_refund_all_save", {
    ...atomicSaveArgs(eventId, patch, reason, clientRevision),
    p_orders: orders,
  });
  if (answer.ok === true) return { ok: true };
  if (answer.ok !== false || typeof answer.code !== "string") {
    throw new Error("business_preflight_refund_all_save_unclear");
  }
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
  return {
    ok: false,
    stage: answer.stage === "refund" ? "refund" : "save",
    code: answer.code,
    orderId: text(answer.order_id),
    hold: text(answer.hold),
    heldStartAt: text(answer.held_start_at),
    heldTimezone: text(answer.held_timezone),
  };
};

export const endBusinessEventTicketSales = async (
  eventId: string,
): Promise<PublishedBusinessEvent> => {
  const { data, error } = await supabase.rpc(
    "business_end_event_ticket_sales",
    {
      p_event_id: eventId,
    },
  );

  if (error !== null) throw error;
  const response = data as PublishRpcResponse | null;
  if (response === null) {
    throw new Error("End ticket sales did not return a durable event.");
  }
  return eventFromPublishResponse(response);
};

// ─── ORCH-0824 hotfix (Option B) ─────────────────────────────────────────────
// Post-publish patch path for the 5 new ORCH-0824 fields (city, party_types,
// vibe_tags, music_genres, location_geo). Bridges the gap between
// mingla-business's local-only EditPublishedScreen save flow and the DB row.
// Without this, legacy events stay invisible on consumer Discover because
// brand edits never reach the events row.
//
// Calls RPC `business_patch_event_taxonomy` (migration 20260604000003).
// The RPC validates ownership, canonical slugs, and required city before
// applying the patch. Errors thrown here surface to the caller; the
// EditPublishedScreen handler displays a toast.

export interface PatchEventTaxonomyInput {
  eventId: string;
  city: string;
  partyTypes: string[];
  vibeTags: string[];
  musicGenres: string[];
  locationGeo: { lat: number; lng: number } | null;
  /**
   * ORCH-0824 hotfix-5: formatted address (e.g. from Google Places).
   * When non-null, writes to events.location_text. When null, the RPC
   * leaves location_text unchanged.
   */
  locationText: string | null;
  /**
   * Issue #1363 G2: legacy coordinates may be "exact"; selected-address
   * hierarchy resolution is "approximate". Forwarded to the RPC's
   * p_coordinate_precision; the RPC writes it to events.coordinate_precision
   * ONLY when a new coordinate (locationGeo) is supplied, else preserves the
   * existing value. Omit / null / undefined → "" → NULL ("unknown"), which
   * renders exactly as today (no fabricated precision, rule 9).
   */
  coordinatePrecision?: "exact" | "approximate" | null;
  /**
   * #4334 — the re-picked pin's Google place id. The live-edit owner
   * (business_update_live_event_atomic) writes it in the same statement as the
   * pin; sent only with a changed pin.
   */
  locationProviderPlaceId?: string | null;
}

interface PatchEventTaxonomyResponse {
  event: {
    id: string;
    city: string | null;
    party_types: string[] | null;
    vibe_tags: string[] | null;
    music_genres: string[] | null;
    location_geo: string | { x: number; y: number } | null;
    updated_at: string;
  };
  updated_at: string;
}

export const patchPublishedEventTaxonomy = async (
  input: PatchEventTaxonomyInput,
): Promise<PatchEventTaxonomyResponse> => {
  const { data, error } = await supabase.rpc("business_patch_event_taxonomy", {
    p_event_id: input.eventId,
    p_city: input.city,
    p_party_types: input.partyTypes,
    p_vibe_tags: input.vibeTags,
    p_music_genres: input.musicGenres,
    p_location_lat: input.locationGeo?.lat ?? null,
    p_location_lng: input.locationGeo?.lng ?? null,
    p_location_text: input.locationText,
    // Issue #1363 G2: forward coordinate precision (empty string → NULL in
    // the RPC). Written to events.coordinate_precision only when a new
    // coordinate is supplied.
    p_coordinate_precision: input.coordinatePrecision ?? "",
  });

  if (error !== null) {
    // Surface the RPC's error code (e.g. 'city_required',
    // 'party_types_required', 'party_types_not_canonical',
    // 'insufficient_event_permission', 'event_not_editable_status') for
    // the UI to map to user-friendly copy.
    const code = error.message ?? "patch_event_taxonomy_failed";
    throw new Error(code);
  }
  const response = data as PatchEventTaxonomyResponse | null;
  if (response === null) {
    throw new Error("patch_event_taxonomy_empty_response");
  }
  return response;
};

// ─── ORCH-0964 — published-event public theme overrides ───────────────

export interface PatchEventThemeInput {
  eventId: string;
  themeOverrides: ThemeInput | null;
}

/**
 * @deprecated #1022 — moved to `services/offeringTheme.ts` as
 * `patchOfferingTheme`, which is offering-type-neutral (trips and experiences
 * are rows in `public.events` too). This alias survives one release so no
 * unrelated call site breaks; new code must import `patchOfferingTheme`.
 */
export const patchPublishedEventTheme = async (
  input: PatchEventThemeInput,
): Promise<void> => {
  await patchOfferingTheme({
    offeringId: input.eventId,
    themeOverrides: input.themeOverrides,
  });
};

// ─── ORCH-1006 — published-event pricing switches (who covers costs) ──

/**
 * ORCH-1006 — persist a published event's per-offering pricing switches to
 * events.pass_* (NULL = inherit brand default). Direct column write, owner-
 * scoped by the events RLS UPDATE policy (mirrors patchPublishedEventTheme +
 * the trip-side setTripPricingSwitches). The post-sale lock is enforced by the
 * UI rendering the section read-only once sold, so a switch patch only ever
 * reaches here for an unsold offering. Rowcount-verified (I-PROPOSED-I).
 */
export const patchPublishedEventPricingSwitches = async (
  eventId: string,
  switches: {
    passTax: boolean | null;
    passMinglaFee: boolean | null;
    passServiceFee: boolean | null;
  },
): Promise<void> => {
  // orch-strict-grep-allow events-type-filter — id-targeted UPDATE; .select("id")
  // is the rowcount check (I-PROPOSED-I), the eq("id") uniquely identifies the row.
  const { data, error } = await supabase
    .from("events")
    .update({
      pass_tax: switches.passTax,
      pass_mingla_fee: switches.passMinglaFee,
      pass_service_fee: switches.passServiceFee,
    })
    .eq("id", eventId)
    .select("id");

  if (error !== null) {
    throw new Error(error.message ?? "patch_event_pricing_switches_failed");
  }
  if (data === null || data.length === 0) {
    throw new Error("patch_event_pricing_switches_no_rows");
  }
};

// ─── ORCH-0877 — When-section server-write RPC ───────────────────────

/**
 * ORCH-0877 — `business_patch_event_when` RPC input.
 *
 * Mirrors the publish RPC's `business_event.when` payload shape so the
 * server-side midnight-wrap logic is byte-identical to publish. Allows
 * operators to correct endsAt / doorsOpen / date / timezone on already-
 * published events with the change persisting to `event_dates` (closes
 * the ORCH-0704 v2 [Full edit-after-publish] Zustand-only gap for When
 * fields).
 *
 * Buyer-protection (CONSERVATIVE): server rejects whenMode / recurrence /
 * multi-date structural changes when sold>0. Time-only edits (endsAt,
 * doorsOpen, timezone) always succeed regardless of sold count.
 */
export interface PatchEventWhenInput {
  eventId: string;
  whenPayload: {
    whenMode: "single" | "multi_date" | "recurring";
    timezone: string;
    when: {
      date: string | null;
      doorsOpen: string | null;
      endsAt: string | null;
    } | null;
    multiDates: MultiDateEntry[] | null;
    recurrenceRule: unknown;
  };
  reason: string;
  clientRevision: number | null;
  /**
   * ORCH-1047 "Refund all & proceed": when true, the server bypasses the
   * sold-ticket structural blocks (the organiser has refunded all buyers and
   * chosen to change the schedule anyway). Defaults to undefined → false →
   * conservative refund-first behaviour for every normal save.
   */
  acknowledgeSoldImpact?: boolean;
}

export interface PatchEventWhenResponse {
  event: Record<string, unknown>;
  when_mode: "single" | "multi_date" | "recurring";
  sold_count: number;
  updated_at: string;
}

/**
 * ORCH-0877 — patch the When section of a published event.
 *
 * On error, throws a plain Error whose message is the RPC's raised code so
 * the UI can map to user-friendly toast copy. See
 * `Mingla_Artifacts/specs/SPEC_ORCH-0877_EVENT_END_TIME_DISPLAY_AND_MIDNIGHT_CROSSING.md`
 * §4.1 for the full 14-code error map (not_authenticated, event_not_found,
 * event_deleted, event_not_editable_status, insufficient_event_permission,
 * missing_edit_reason, invalid_edit_reason, stale_client_revision,
 * event_date_required, event_end_must_differ_from_start,
 * when_mode_drops_active_date, recurrence_drops_occurrence,
 * multi_date_remove_with_sales, event_not_editable_race).
 */
export const patchPublishedEventWhen = async (
  input: PatchEventWhenInput,
): Promise<PatchEventWhenResponse> => {
  const { data, error } = await supabase.rpc("business_patch_event_when", {
    p_event_id: input.eventId,
    // ORCH-1047: carry the "Refund all & proceed" sold-impact bypass inside the
    // payload JSON (not a new RPC param) so the server change stays a plain
    // CREATE OR REPLACE with no signature change / DROP.
    p_when_payload: {
      ...input.whenPayload,
      // issue #3281 — every date goes, cancelled ones too, without the
      // display-only flag.
      multiDates: multiDatesWithoutCancelledFlag(input.whenPayload.multiDates),
      acknowledgeSoldImpact: input.acknowledgeSoldImpact ?? false,
    },
    p_reason: input.reason,
    p_client_revision: input.clientRevision,
  });
  if (error !== null) {
    const code = error.message ?? "patch_event_when_failed";
    throw new Error(code);
  }
  const response = data as PatchEventWhenResponse | null;
  if (response === null) {
    throw new Error("patch_event_when_empty_response");
  }
  return response;
};

/**
 * ORCH-1339 [momentum-card-cross-entity] — persist the two guest-privacy
 * display gates (theme.business_event.settings.privateGuestList /
 * .hideRemainingCount) via the dedicated NO-CLOBBER leaf-write RPC
 * `biz_set_event_guest_privacy` (ORCH-1172/1296 jsonb deep-merge pattern).
 * NEVER route these two keys through the big trip/experience edit RPCs
 * (COMMS-0029 clobber class — that is exactly what this leaf RPC avoids).
 *
 * Omitted patch key → the server KEEPS the existing value (partial update).
 * Returns the FINAL persisted values — callers keep their toggle UI on this
 * echo, never on optimistic state. Throws on RPC error (callers toast).
 */
export const setEventGuestPrivacy = async (
  eventId: string,
  patch: {
    privateGuestList?: boolean;
    hideRemainingCount?: boolean;
    /** issue #3827 going-box — guests on the host's own list (0..5000). */
    extraGuestCount?: number;
  },
): Promise<{
  privateGuestList: boolean;
  hideRemainingCount: boolean;
  extraGuestCount: number;
}> => {
  // issue #3827 going-box — p_extra_guest_count is sent ONLY when the host
  // changed it, so a privacy-only save still resolves against a server that
  // predates the new parameter (forward-compatible rollout).
  const { data, error } = await supabase.rpc("biz_set_event_guest_privacy", {
    p_event_id: eventId,
    p_private_guest_list: patch.privateGuestList ?? null,
    p_hide_remaining_count: patch.hideRemainingCount ?? null,
    ...(patch.extraGuestCount !== undefined
      ? { p_extra_guest_count: patch.extraGuestCount }
      : {}),
  });
  if (error !== null) {
    throw new Error(error.message ?? "set_event_guest_privacy_failed");
  }
  const echo = data as {
    privateGuestList?: boolean;
    hideRemainingCount?: boolean;
    extraGuestCount?: number;
  } | null;
  if (echo === null) {
    throw new Error("set_event_guest_privacy_empty_response");
  }
  return {
    privateGuestList: echo.privateGuestList ?? false,
    hideRemainingCount: echo.hideRemainingCount ?? false,
    extraGuestCount: asExtraGuestCount(echo.extraGuestCount ?? 0),
  };
};
