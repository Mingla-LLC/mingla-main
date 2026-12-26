/**
 * liveEventStore — persisted Zustand store for PUBLISHED events.
 *
 * Constitutional notes:
 *   - #6 logout clears: extended via `clearAllStores` (line is added in
 *     `clearAllStores.ts` to call `useLiveEventStore.getState().reset()`).
 *   - #2 one owner per truth: live events live ONLY here. NEVER duplicated
 *     in draftEventStore. The publishDraft action (in draftEventStore.ts)
 *     is the SINGLE ownership transfer point — establishes invariant I-16.
 *
 * I-16 — Live-event ownership separation:
 *   `addLiveEvent` is called by EXACTLY one place: `liveEventConverter.ts`,
 *   from `draftEventStore.publishDraft`. No other caller is permitted.
 *   See `[I-16 GUARD]` comment in `addLiveEvent` below.
 *
 * [TRANSITIONAL] Zustand persist holds all live events client-side.
 * B1 backend cycle migrates to server storage; this store contracts to
 * a cache + ID-only when backend lands.
 *
 * Per Cycle 6 spec §3.1.
 */

import { useMemo } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type PersistOptions,
} from "zustand/middleware";

import type {
  DraftEventFormat,
  DraftEventVisibility,
  MultiDateEntry,
  RecurrenceRule,
  TicketStub,
  WhenMode,
  EventCoverMediaType,
} from "./draftEventStore";
import type { EventCoverMediaProvider } from "../types/eventCoverProvider";
import type { RefundPolicy } from "../services/refundPolicyService";
import type { ThemeInput, OfferingGalleryImage } from "@mingla/offering-rendering";
import { useEventEditLogStore } from "./eventEditLogStore";
import { useOrderStore } from "./orderStore";
import type { SoldCountContext } from "./orderStoreHelpers";
import {
  classifySeverity,
  computeDiffSummary,
} from "../utils/liveEventAdapter";
import { validateLiveEventFieldUpdate } from "../utils/publishedEventEditGuards";

export type LiveEventStatus = "scheduled" | "live" | "cancelled" | "ended";

/**
 * Editable subset of LiveEvent post-publish (ORCH-0704 v2).
 *
 * Frozen fields (NEVER editable post-publish, omitted from this type):
 *   id, brandId, brandSlug, eventSlug, status, publishedAt, cancelledAt,
 *   endedAt, createdAt, updatedAt, orders.
 *
 * Buyer-protection guard rails (capacity floor, tier-delete-with-sales,
 * etc.) are enforced separately in `updateLiveEventFields` validation,
 * NOT by omitting fields from this type — every field below is editable
 * UNLESS the destructive-change rules trip a refund-first reject.
 *
 * Per ORCH-0704 v2 spec §3.1.1.
 */
export type EditableLiveEventFields = Pick<
  LiveEvent,
  | "name"
  | "description"
  | "format"
  | "category"
  | "whenMode"
  | "date"
  | "doorsOpen"
  | "endsAt"
  | "timezone"
  | "recurrenceRule"
  | "multiDates"
  | "venueName"
  | "address"
  | "onlineUrl"
  | "hideAddressUntilTicket"
  | "coverHue"
  | "coverMediaUrl"
  | "coverMediaPosterUrl"
  | "coverMediaType"
  | "coverMediaProvider"
  | "coverMediaSourceUrl"
  | "coverMediaCredit"
  | "coverMediaCreditUrl"
  | "coverMediaAlt"
  // #3288 — the additional photos are editable post-publish. Additive/cosmetic
  // (SAFE_KEYS). Reach the server through the atomic owner's `gallery` key
  // (ticketed) or `cover_media_gallery` on the RSVP graph update (RSVP).
  | "coverGallery"
  | "tickets"
  | "visibility"
  | "requireApproval"
  | "allowTransfers"
  | "hideRemainingCount"
  | "passwordProtected"
  | "privateGuestList"
  // issue #3827 going-box — guests on the host's own list (SAFE key).
  | "extraGuestCount"
  | "inPersonPaymentsEnabled"
  // ORCH-0824 hotfix: new taxonomy + city fields must be editable post-publish
  // so the diff/save pipeline detects pill toggles and address re-picks.
  // Listed as SAFE_KEYS below (additive — no buyer-protection guard rails).
  | "partyTypes"
  | "vibeTags"
  | "musicGenres"
  | "city"
  | "locationGeo"
  | "themeOverrides"
  // ORCH-1006 — pricing switches editable post-publish (when unsold). Routed
  // through patchPublishedEventPricingSwitches (server-editable, no buyer-
  // protection guard rail; the post-sale lock is enforced server-side + the UI
  // renders read-only once sold).
  | "pricingSwitches"
  // ORCH-1172 — RSVP host-controls editable post-publish (parity with the
  // create RSVP wizard's Step-5). These live ONLY on RSVP rows; they are
  // additive (no buyer-protection guard rail — RSVP is moneyless, no orders)
  // and reach biz_update_live_rsvp via buildRsvpUpdatePayload. Listed as
  // SAFE_KEYS below. Optional on LiveEvent (present only on event_type='rsvp');
  // the Pick is legal because the keys exist on the type.
  | "rsvpCapacity"
  | "rsvpAllowPlusOnes"
  | "rsvpPlusOnesMax"
  | "rsvpGuestsCanBring"
  | "rsvpWaitlistEnabled"
  | "rsvpApprovalMode"
  | "rsvpDiscoverable"
  // ORCH-1296 [chip-in-edit-published-gap] — voluntary chip-in config editable
  // post-publish (parity with the create RSVP wizard's Step-5 chip-in card).
  // Additive (no buyer-protection guard rail — RSVP is moneyless; the chip-in is
  // a voluntary gift). Reach biz_update_live_rsvp via buildRsvpUpdatePayloadDiff,
  // provider-aware bank-gated when enabled. Listed as SAFE_KEYS below. Optional on
  // LiveEvent (present only on chip-in RSVP rows); the Pick is legal because the
  // keys exist on the type.
  | "rsvpContributionEnabled"
  | "rsvpContributionSuggestedCents"
  | "rsvpContributionMinCents"
  // issue #3284 [refund terms] — buyers' money terms, editable post-publish. They
  // reach the server ONLY through the gated business_patch_offering_refund_policy
  // owner, which refuses a downgrade once a paid order exists. MATERIAL_KEYS.
  | "refundPolicy"
>;

/**
 * Discriminated rejection reasons returned by `updateLiveEventFields`
 * when guard rails block a destructive change.
 *
 * Per ORCH-0704 v2 spec §3.1.2.
 */
export type UpdateLiveEventRejection =
  | "event_not_found"
  | "missing_edit_reason"
  | "invalid_edit_reason"
  | "capacity_below_sold"
  | "tier_delete_with_sales"
  | "tier_price_change_with_sales"
  | "tier_free_toggle_with_sales"
  | "multi_date_remove_with_sales"
  | "when_mode_drops_active_date"
  | "recurrence_drops_occurrence"
  | "time_change_with_sales"
  // issue #3284 — the refund-terms owner refused terms worse for paid buyers.
  // Server-only: validateLiveEventFieldUpdate never classifies refund terms.
  | "refund_policy_downgrade_with_sales";

export type UpdateLiveEventResult =
  | { ok: true; editLogEntryId: string }
  | {
      ok: false;
      reason: UpdateLiveEventRejection;
      tierIds?: string[];
      droppedDates?: string[];
      affectedOrderCount?: number;
      details?: string;
    };

export interface LiveEvent {
  // Identity
  id: string;                          // le_<ts36>
  serverEventId: string | null;         // Supabase events.id retained from the draft row after publish
  brandId: string;
  brandSlug: string;                   // FROZEN at publish — preserves URL stability if brand renamed later
  eventSlug: string;                   // generated; brand-scoped unique
  // Lifecycle
  status: LiveEventStatus;
  /** Server CAS revision for exact live-event updates. */
  clientRevision?: number;
  publishedAt: string;                 // ISO 8601
  cancelledAt: string | null;          // populated when status = "cancelled" (Cycle 9)
  endedAt: string | null;              // populated when last event date passes (Cycle 13)
  /**
   * ORCH-0865 REWORK 5: discriminator for event-vs-trip-vs-experience
   * routing. Optional on the type for backward-compat with persisted
   * pre-Tr2 LiveEvents (those are all event_type='event' by definition
   * because liveEventConverter only writes events; pre-Tr2 data simply
   * lacked the field). Required to be set on every row produced by
   * fetchBusinessEventsForBrand so the tap-handler `routeForEventRow`
   * helper can dispatch correctly. Missing value is interpreted as
   * 'event' by routeForEventRowDefensive — safe default for legacy
   * stored rows.
   */
  event_type?: "event" | "experience" | "trip" | "rsvp";
  /**
   * ORCH-1150 — RSVP host-control snapshot (present only on event_type='rsvp'
   * rows; optional on the type for back-compat with every non-RSVP LiveEvent).
   * The liveEventToEditableDraft adapter projects these into the DraftEvent view
   * so the RSVP edit-published screen hydrates the host-control toggles.
   */
  rsvpCapacity?: number | null;
  rsvpAllowPlusOnes?: boolean;
  rsvpPlusOnesMax?: number;
  /** #4508 — plus-ones may add their own guests (events.rsvp_guests_can_bring). */
  rsvpGuestsCanBring?: boolean;
  rsvpWaitlistEnabled?: boolean;
  rsvpApprovalMode?: "auto" | "manual";
  rsvpDiscoverable?: boolean;
  /**
   * ORCH-1150 — live confirmed-attending headcount (each going+approved guest
   * plus their plus_count), surfaced by business_public_events_view. 0 for
   * non-RSVP rows. Drives the public-page capacity-full state + Hub "N going".
   * issue #3827 going-box — null on the PUBLIC read when the host keeps the
   * guest list private (withheld). Host readers use the RLS path and keep `?? 0`.
   */
  rsvpGoingCount?: number | null;
  /** issue #3827 going-box — guests on the host's own list (public read; 0 when private). */
  rsvpExtraGuestCount?: number;
  /**
   * ORCH-1291 [rsvp-chip-in] — voluntary contribution config snapshot (present
   * only on chip-in RSVP rows; optional for back-compat). Surfaced anon-safe by
   * business_public_events_view and threaded by publicEventsService into the
   * buyer-web RsvpOfferingConfig so the shared RsvpOfferingBody guest chip-in
   * panel lights up on web (report §10.A). false/NULL → free RSVP, no panel.
   */
  rsvpContributionEnabled?: boolean;
  rsvpContributionSuggestedCents?: number | null;
  rsvpContributionMinCents?: number | null;
  // Content snapshot (frozen from DraftEvent at publish)
  name: string;
  description: string;
  format: DraftEventFormat;
  /**
   * @deprecated ORCH-0824 — replaced by partyTypes/vibeTags/musicGenres
   * arrays below. Kept on the type for in-memory persisted-LiveEvent
   * backward compatibility (Zustand storage from pre-ORCH-0824 builds).
   * Read-only going forward; new publishes write null.
   * Cleanup target: ORCH-0824-D.
   */
  category: string | null;
  /**
   * ORCH-0824: multi-select party type slugs. Optional on the TYPE for
   * backward compat with persisted older LiveEvents; the
   * liveEventToEditableDraft adapter defaults missing values to [].
   */
  partyTypes?: string[];
  vibeTags?: string[];
  musicGenres?: string[];
  /** ORCH-0824: normalized city from Google Places autocomplete at publish. */
  city?: string | null;
  /** ORCH-0824: structured lat/lng from Google Places autocomplete at publish. */
  locationGeo?: { lat: number; lng: number } | null;
  /**
   * #4334 — the saved pin's Google place id and precision, when the read
   * carries them (read from `events` beside the management view; undefined =
   * not read = "none").
   * The live-edit diff compares a re-pick against these so a same-coordinate
   * re-pick with a new place still counts as a change.
   */
  locationProviderPlaceId?: string | null;
  coordinatePrecision?: "exact" | "approximate" | null;
  /**
   * ORCH-1167 [event-page-canonical] — CITY-LEVEL centroid (privacy-safe),
   * sibling of the exact `locationGeo` pin. The canonical EventOfferingBody
   * "Where you'll be" map draws at city zoom (no exact pin) from this when the
   * street is hidden until ticket purchase. Optional + default-safe (rule 9):
   * undefined/null when the event has no city centroid. Threaded onto the LiveEvent
   * by the buyer-web standard-event read (merged from pg_public_event_by_slug).
   */
  cityGeo?: { lat: number; lng: number } | null;
  /**
   * #4334 — the venue's Google place id from pg_public_event_by_slug (null when
   * the street is withheld). Anchors the Google Maps link (`query_place_id`).
   */
  googlePlaceId?: string | null;
  whenMode: WhenMode;
  date: string | null;
  doorsOpen: string | null;
  endsAt: string | null;
  /**
   * ORCH-0877 — server-projected UTC instants for master event_dates row.
   * Populated by `publicEventViewRowToEvent` and `businessEventViewRowToEvent`
   * mappers from `business_*_events_view.master_start_at` / `master_end_at`.
   * Optional on the type for back-compat with persisted Zustand LiveEvents
   * from pre-ORCH-0877 builds. Persist migrator hydrates these on rehydrate
   * via `computeMasterStartAtUtc` / `computeMasterEndAtUtc`.
   *
   * When both are non-null they are the canonical source of truth for
   * cross-midnight rendering and lifecycle past-decision math. When absent,
   * `computeMasterEndAtUtc` falls back to smart-infer per ORCH-0850 hook.
   */
  masterStartAtUtc?: string | null;
  masterEndAtUtc?: string | null;
  timezone: string;
  recurrenceRule: RecurrenceRule | null;
  multiDates: MultiDateEntry[] | null;
  venueName: string | null;
  address: string | null;
  onlineUrl: string | null;
  hideAddressUntilTicket: boolean;
  coverHue: number;
  coverMediaUrl: string | null;
  coverMediaPosterUrl?: string | null;
  coverMediaType: EventCoverMediaType | null;
  coverMediaProvider?: EventCoverMediaProvider | null;
  coverMediaSourceUrl?: string | null;
  coverMediaCredit?: string | null;
  coverMediaCreditUrl?: string | null;
  coverMediaAlt?: string | null;
  /**
   * issue #868 [cover-gallery] — ADDITIONAL image/GIF cover-gallery items,
   * INDEPENDENT of the cover fields above. Optional + default-safe ([] when
   * absent). Threaded to the shared renderer via mapLiveEventToPublicEvent.
   */
  coverGallery?: OfferingGalleryImage[];
  /**
   * ISO 4217 immutable commerce currency for this published event.
   * #962 — nullable: a pre-bank brand has NO currency (brands.default_currency
   * = NULL, migration 0769). The converter (liveEventConverter.ts) writes null
   * when neither the draft nor the brand has an established currency; display
   * surfaces resolve via `currencyCodeOrNull` and hide the price when null.
   */
  currency?: string | null;
  /**
   * ORCH-1006 Slice 3 — server-computed all-in (tax/fee-inclusive) lowest-tier
   * price in CENTS, sourced from business_public_events_view. Null when no
   * priced tier; the brand mini-card "From" label then falls back to base.
   */
  displayPriceCents?: number | null;
  displayCurrency?: string | null;
  /**
   * ORCH-1006 — per-offering all-in pricing switches (who covers each cost).
   * Each NULL = inherit the brand default; explicit boolean = override. Read
   * from events.pass_*. Editable post-publish (when unsold) — see
   * EditableLiveEventFields + patchPublishedEventPricingSwitches.
   */
  pricingSwitches?: {
    passTax: boolean | null;
    passMinglaFee: boolean | null;
    passServiceFee: boolean | null;
  };
  /** ORCH-0964 — nullable per-event public theme overrides. */
  themeOverrides?: ThemeInput | null;
  /**
   * issue #3284 [refund terms] — `events.refund_policy`: the published refund
   * terms, or null when the organiser set none. UNDEFINED means UNKNOWN (the row
   * was not read with the column, e.g. a persisted local event) — never "none".
   */
  refundPolicy?: RefundPolicy | null;
  tickets: TicketStub[];
  visibility: DraftEventVisibility;
  requireApproval: boolean;
  allowTransfers: boolean;
  hideRemainingCount: boolean;
  /**
   * issue #3281 — events.multi_date_pricing_mode, read by the by-id fetch the
   * edit screen uses. Undefined when not read: the ticket sheet then hides
   * the hints that depend on it rather than state wrong arithmetic.
   */
  multiDatePricingMode?: "per_day" | "all_days";
  /**
   * issue #3281 (bundle 2) — set only when this multi-date event's dates could
   * not be read from event_dates (the read failed twice, or its web chunk did
   * not load), so `multiDates` is the published copy, which has no
   * cancelled marks. Edit → When then refuses to change dates until a read
   * succeeds. Absent when the read worked or was not attempted (publish
   * responses). Never saved: the store persists no events.
   */
  multiDatesUnverified?: true;
  /**
   * issue #3281 (bundle 7e) — the cancelled days (YYYY-MM-DD in `timezone`) of
   * a single-date or recurring event, from event_dates. Absent when none, or
   * when not read (publish responses). A multi-date event carries `cancelled`
   * on its `multiDates` instead. Display only: never editable, never saved.
   */
  cancelledDays?: string[];
  passwordProtected: boolean;
  /** Cycle 10: hide attendee count from buyer-side surfaces. I-26 — operator-only flag; buyer surfaces honor this when added (NOT in Cycle 10). */
  privateGuestList: boolean;
  /** issue #3827 going-box — guests on the host's own list (0..5000; absent = 0). */
  extraGuestCount?: number;
  /** Cycle 12: when true, J-D1 "Door Sales" ActionTile + /event/{id}/door route reachable. Default false. */
  inPersonPaymentsEnabled: boolean;
  // Forward-compat for Cycle 9 (orders) — empty until B3 wires Stripe
  // [TRANSITIONAL] orders array empty in Cycle 6; populated by B3 webhooks.
  orders: never[];
  // Meta
  createdAt: string;                   // when the original draft was created
  updatedAt: string;                   // last modification (publish initially)
}

export interface LiveEventState {
  events: LiveEvent[];
  /**
   * [I-16 GUARD] Adds a fully-formed LiveEvent to the store.
   * MUST be called EXCLUSIVELY by `liveEventConverter.convertDraftToLiveEvent`,
   * which itself is called EXCLUSIVELY by `draftEventStore.publishDraft`.
   * No other code path is permitted to call this. Direct calls from
   * components, hooks, or other stores violate I-16 (live-event ownership
   * separation) and must be rejected at code review.
   */
  addLiveEvent: (event: LiveEvent) => void;
  /** Lookup by id. */
  getLiveEvent: (id: string) => LiveEvent | null;
  /** Lookup by (brandSlug, eventSlug) — drives public URL routing. */
  getLiveEventBySlug: (
    brandSlug: string,
    eventSlug: string,
  ) => LiveEvent | null;
  /** All live events for a brand — used by Cycle 9 + the slug uniqueness check. */
  getLiveEventsForBrand: (brandId: string) => LiveEvent[];
  /** Update lifecycle fields (Cycle 9 cancel; Cycle 13 endedAt computation). */
  updateLifecycle: (
    id: string,
    patch: Partial<Pick<LiveEvent, "status" | "cancelledAt" | "endedAt">>,
  ) => void;
  /**
   * Update editable post-publish fields (ORCH-0704 v2). Accepts the full
   * editable subset; rejects frozen fields at the type level.
   *
   * Validates buyer-protection guard rails BEFORE applying the patch:
   *   - Reason validation: trimmed length 10..200
   *   - Capacity floor: tickets[i].capacity >= soldCountByTier[tickets[i].id]
   *   - Tier delete with sales: cannot remove a tier with sold > 0
   *   - Tier price change with sales: rejected
   *   - Tier free-toggle with sales: rejected
   *   - Multi-date entry remove with any event-wide sale: rejected
   *   - whenMode change that drops a previously-active date with sales: rejected
   *   - Recurrence rule change that drops occurrences with sales: rejected
   *
   * On success: applies patch, bumps `updatedAt`, records edit log entry,
   * records the edit locally. It tells buyers nothing: the server decides
   * that on save (issue #3827).
   *
   * Per ORCH-0704 v2 spec §3.2.1.
   */
  updateLiveEventFields: (
    id: string,
    patch: Partial<EditableLiveEventFields>,
    context: SoldCountContext,
    reason: string,
  ) => UpdateLiveEventResult;
  /** Logout reset — wired via `clearAllStores`. */
  reset: () => void;
}

type PersistedState = Pick<LiveEventState, "events">;

// Cycle 12 — v1 LiveEvent + V1 TicketStub (no availableAt + no
// inPersonPaymentsEnabled). v2 adds both fields with safe defaults.
//
// Cycle 12 rework — privateGuestList is also marked optional in V1 because
// pre-Cycle-10 published events were persisted under v1 BEFORE that field
// was added (Cycle 10 added the field without a persist version bump). The
// migrate now backfills it to false so EditPublishedScreen's diff display
// never sees undefined for this field.
type V1LiveTicketStub = Omit<TicketStub, "availableAt">;
type V1LiveEvent = Omit<
  LiveEvent,
  | "tickets"
  | "inPersonPaymentsEnabled"
  | "privateGuestList"
  | "serverEventId"
  | "coverMediaUrl"
  | "coverMediaType"
  | "coverMediaProvider"
  | "coverMediaSourceUrl"
  | "coverMediaCredit"
  | "coverMediaCreditUrl"
  | "coverMediaAlt"
> & {
  tickets: V1LiveTicketStub[];
  /** Pre-Cycle-10 events may not have this field. */
  privateGuestList?: boolean;
};

const upgradeV1LiveTicketToV2 = (t: V1LiveTicketStub): TicketStub => ({
  ...t,
  availableAt: "both",
});

type V2LiveEvent = Omit<
  LiveEvent,
  | "serverEventId"
  | "coverMediaUrl"
  | "coverMediaType"
  | "coverMediaProvider"
  | "coverMediaSourceUrl"
  | "coverMediaCredit"
  | "coverMediaCreditUrl"
  | "coverMediaAlt"
>;

const upgradeV1LiveEventToV2 = (e: V1LiveEvent): V2LiveEvent => ({
  ...e,
  tickets: e.tickets.map(upgradeV1LiveTicketToV2),
  inPersonPaymentsEnabled: false,
  // Cycle 12 rework — backfill pre-Cycle-10 events.
  privateGuestList: e.privateGuestList ?? false,
});

const upgradeLiveEventToV3 = (e: V2LiveEvent): LiveEvent => ({
  ...e,
  serverEventId: null,
  coverMediaUrl: null,
  coverMediaPosterUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaSourceUrl: null,
  coverMediaCredit: null,
  coverMediaCreditUrl: null,
  coverMediaAlt: null,
});

const withProviderMetadataDefaults = (event: LiveEvent): LiveEvent => ({
  ...event,
  coverMediaPosterUrl: event.coverMediaPosterUrl ?? null,
  coverMediaProvider: event.coverMediaProvider ?? null,
  coverMediaSourceUrl: event.coverMediaSourceUrl ?? null,
  coverMediaCredit: event.coverMediaCredit ?? null,
  coverMediaCreditUrl: event.coverMediaCreditUrl ?? null,
  coverMediaAlt: event.coverMediaAlt ?? null,
});

const persistOptions: PersistOptions<LiveEventState, PersistedState> = {
  name: "mingla-business.liveEvent.v1",
  storage: createJSONStorage(() => AsyncStorage),
  // ORCH-0862 / DISCOVERY-1 — partialize now returns an empty events array
  // so server snapshots NEVER persist to AsyncStorage. Compliant with
  // I-PROPOSED-J (ACTIVE post-ORCH-0742 [Zustand persist no server
  // snapshots]). Cold start re-hydrates the in-memory store from React
  // Query via useBusinessEventsForBrand on home/hub mount; no stale
  // status='scheduled' rows can survive a server-side cancel on another
  // device. Storage key name retained (`mingla-business.liveEvent.v1`)
  // so the v4→v5 migrator runs on existing users.
  partialize: (_state): PersistedState => ({ events: [] }),
  // ORCH-0877 — bumped from v5 → v6 to mark the LiveEvent shape extension
  // (added optional masterStartAtUtc + masterEndAtUtc). Because partialize
  // already drops the server snapshot on every persist (post-ORCH-0862),
  // the v5 → v6 migrator is functionally a no-op — React Query rehydrates
  // the in-memory store from the server view (which now projects
  // master_start_at + master_end_at) on next mount.
  version: 6,
  migrate: (persistedState, version): PersistedState => {
    if (version < 1) {
      return { events: [] };
    }
    if (version === 1) {
      // v1 → v3: tickets gain availableAt:"both"; event gains
      // inPersonPaymentsEnabled:false, then server/media cover identity.
      const v1 = persistedState as { events: V1LiveEvent[] };
      const v2Events = v1.events.map(upgradeV1LiveEventToV2);
      return { events: v2Events.map(upgradeLiveEventToV3) };
    }
    if (version === 2) {
      const v2 = persistedState as { events: V2LiveEvent[] };
      return { events: v2.events.map(upgradeLiveEventToV3) };
    }
    if (version === 3) {
      const v3 = persistedState as { events: LiveEvent[] };
      return { events: v3.events.map(withProviderMetadataDefaults) };
    }
    if (version === 4) {
      // ORCH-0862 — v4 → v5: drop the persisted server snapshot.
      return { events: [] };
    }
    if (version === 5) {
      // ORCH-0877 — v5 → v6: drop the persisted server snapshot so the
      // re-hydrate populates the new optional masterStartAtUtc + masterEndAtUtc
      // fields from the widened view projection.
      return { events: [] };
    }
    return persistedState as PersistedState;
  },
};

export const useLiveEventStore = create<LiveEventState>()(
  persist(
    (set, get) => ({
      events: [],
      addLiveEvent: (event): void => {
        // [I-16 GUARD] See LiveEventState.addLiveEvent docstring.
        // Only liveEventConverter (called from publishDraft) should be here.
        set((s) => ({ events: [...s.events, event] }));
      },
      getLiveEvent: (id): LiveEvent | null =>
        get().events.find((e) => e.id === id) ?? null,
      getLiveEventBySlug: (brandSlug, eventSlug): LiveEvent | null =>
        get().events.find(
          (e) => e.brandSlug === brandSlug && e.eventSlug === eventSlug,
        ) ?? null,
      getLiveEventsForBrand: (brandId): LiveEvent[] =>
        get().events.filter((e) => e.brandId === brandId),
      updateLifecycle: (id, patch): void => {
        const now = new Date().toISOString();
        set((s) => ({
          events: s.events.map((e) =>
            e.id === id ? { ...e, ...patch, updatedAt: now } : e,
          ),
        }));
      },
      updateLiveEventFields: (id, patch, context, reason): UpdateLiveEventResult => {
        const event = get().events.find((e) => e.id === id) ?? null;
        const validation = validateLiveEventFieldUpdate(event, patch, context, reason);
        if (!validation.ok) return validation;
        if (event === null) return { ok: false, reason: "event_not_found" };
        const trimmedReason = validation.trimmedReason;

        // ---- 2. Apply patch ----
        const now = new Date().toISOString();
        set((s) => ({
          events: s.events.map((e) =>
            e.id === id ? { ...e, ...patch, updatedAt: now } : e,
          ),
        }));

        // ---- 6. Severity classification + edit log ----
        // issue #3827 — nothing here tells a buyer anything. Whether buyers are
        // emailed about a live edit is decided by the server when it saves
        // (`buyer_notice` in the save's answer); this store only keeps the
        // local edit log.
        const changedFieldKeys = (
          Object.keys(patch) as (keyof EditableLiveEventFields)[]
        ).filter((k) => {
          const a = event[k];
          const b = (patch as Record<string, unknown>)[k];
          return JSON.stringify(a) !== JSON.stringify(b);
        });
        const severity = classifySeverity(changedFieldKeys);
        const diffSummary = computeDiffSummary(event, patch);

        // Cycle 9c — populate affectedOrderIds from useOrderStore
        const affectedOrderIds = useOrderStore
          .getState()
          .getOrdersForEvent(id)
          .map((o) => o.id);

        const entry = useEventEditLogStore.getState().recordEdit({
          eventId: id,
          brandId: event.brandId,
          reason: trimmedReason,
          severity,
          changedFieldKeys: changedFieldKeys.map(String),
          diffSummary,
          affectedOrderIds,
        });

        return { ok: true, editLogEntryId: entry.id };
      },
      reset: (): void => {
        set({ events: [] });
      },
    }),
    persistOptions,
  ),
);

/**
 * Selector hook — public page URL → LiveEvent | null.
 *
 * IMPORTANT — selects raw `events` array (stable reference) and filters via
 * useMemo. Inlining `s.events.find(...)` would return a different reference
 * each render, breaking useSyncExternalStore's Object.is snapshot caching.
 * Same pattern as `useDraftById` in draftEventStore.ts.
 */
export const useLiveEventBySlug = (
  brandSlug: string | null,
  eventSlug: string | null,
): LiveEvent | null => {
  const events = useLiveEventStore((s) => s.events);
  return useMemo((): LiveEvent | null => {
    if (brandSlug === null || eventSlug === null) return null;
    return (
      events.find(
        (e) => e.brandSlug === brandSlug && e.eventSlug === eventSlug,
      ) ?? null
    );
  }, [events, brandSlug, eventSlug]);
};

/**
 * Selector hook — all live events for a brand (Cycle 9 future).
 */
export const useLiveEventsForBrand = (
  brandId: string | null,
): LiveEvent[] => {
  const events = useLiveEventStore((s) => s.events);
  return useMemo(
    (): LiveEvent[] =>
      brandId === null ? [] : events.filter((e) => e.brandId === brandId),
    [events, brandId],
  );
};
