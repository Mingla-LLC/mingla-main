/**
 * liveEventAdapter — LiveEvent ↔ DraftEvent view adapter + rich diff helpers (ORCH-0704 v2).
 *
 * The wizard's CreatorStepN body components consume `draft: DraftEvent`
 * via the StepBodyProps contract. EditPublishedScreen reuses those
 * step bodies to edit a published LiveEvent — but LiveEvent and
 * DraftEvent are different types. Every editable field overlaps in
 * shape (verified investigation OBS-704-2), so this adapter projects
 * a LiveEvent into a DraftEvent-shaped view object for in-memory edit.
 *
 * The view object is TRANSIENT — held in EditPublishedScreen's
 * `useState`. NEVER persisted to draftEventStore.
 *
 * Per ORCH-0704 v2 spec §3.3.3 + §3.4.5.
 */

import type {
  DraftEvent,
  MultiDateEntry,
  RecurrenceRule,
  TicketStub,
} from "../store/draftEventStore";
import type { EditSeverity } from "../store/eventEditLogStore";
import type { ThemeInput } from "@mingla/offering-rendering";
import { normalizeThemeOverrides } from "../services/offeringTheme";
import { DIFF_CHANGED_SUMMARY } from "./changeSummaryRows";
import type {
  EditableLiveEventFields,
  LiveEvent,
} from "../store/liveEventStore";
import type { RefundPolicy } from "../services/refundPolicyService";
import { asExtraGuestCount } from "../constants/guestListPrivacy";
import {
  refundPoliciesEqual,
  refundPolicyDisplayName,
} from "./refundPolicyTerms";
import { multiDatesWithoutCancelledFlag } from "./multiDatePricingMode";

// #4334 — the event pin rules. They live here, not in serverDraftEventMapper,
// because liveEventStore imports this adapter: an adapter -> mapper import
// closed a require cycle (the mapper imports the stores' types). The mapper
// imports them from here instead; nothing this adapter reaches imports the
// mapper.

export type LatLng = { lat: number; lng: number };

export type LocationPin = {
  locationGeo?: LatLng | null;
  locationProviderPlaceId?: string | null;
  coordinatePrecision?: unknown;
};

/** "exact" | "approximate", or null for anything else. */
const asCoordinatePrecision = (
  value: unknown,
): "exact" | "approximate" | null =>
  value === "exact" || value === "approximate" ? value : null;

/**
 * The Google place id that belongs to the pin: null when there is no pin (an
 * id never outlives its coordinate) or nothing was picked.
 */
export const draftLocationPlaceId = (draft: {
  locationGeo: LatLng | null;
  locationProviderPlaceId?: string | null;
}): string | null =>
  draft.locationGeo === null ||
  typeof draft.locationProviderPlaceId !== "string" ||
  draft.locationProviderPlaceId.trim().length === 0
    ? null
    : draft.locationProviderPlaceId.trim();

/**
 * Did the host change the event's pin? A pin is its coordinates AND the place
 * they belong to: re-picking a suggestion whose text and coordinates match the
 * saved ones can still bring a new Google place id or a new precision (a typed
 * "approximate" address corrected to the exact place). Comparing the
 * coordinates alone treated that re-pick as "no change", so Save stayed
 * disabled and the place id never reached the server.
 *
 * The loaded event may not carry its place id or precision (undefined reads
 * as "none"); the editor seeds the same `null`, so an untouched pin is never a
 * change, and a pick, which always brings a place id, always is.
 */
export const locationPinChanged = (
  original: LocationPin,
  edited: LocationPin,
): boolean => {
  const before = original.locationGeo ?? null;
  const after = edited.locationGeo ?? null;
  if (before === null || after === null) return before !== after;
  if (before.lat !== after.lat || before.lng !== after.lng) return true;
  return (
    draftLocationPlaceId({
      locationGeo: before,
      locationProviderPlaceId: original.locationProviderPlaceId,
    }) !==
      draftLocationPlaceId({
        locationGeo: after,
        locationProviderPlaceId: edited.locationProviderPlaceId,
      }) ||
    asCoordinatePrecision(original.coordinatePrecision) !==
      asCoordinatePrecision(edited.coordinatePrecision)
  );
};

// ---- Adapter (LiveEvent → DraftEvent view) --------------------------

/**
 * Project a LiveEvent into a DraftEvent shape. The result is a transient
 * view object — pass to step body components, edit in local state,
 * never persist to draftEventStore.
 *
 * DraftEvent-only fields (`lastStepReached`, `status`) are stubbed:
 *   - lastStepReached: 0 (sectioned UI doesn't use it)
 *   - status: "live" (never triggers publishDraft path)
 */
/**
 * issue #3281 — an open editor takes the pricing mode from a fresher live
 * event, and nothing else from it, so in-progress edits stay. Returns the same
 * draft when there is nothing to fill in.
 */
export const withLivePricingMode = (
  draft: DraftEvent,
  mode: LiveEvent["multiDatePricingMode"],
): DraftEvent =>
  mode === undefined || draft.multiDatePricingMode === mode
    ? draft
    : { ...draft, multiDatePricingMode: mode };

export const liveEventToEditableDraft = (e: LiveEvent): DraftEvent => ({
  id: e.id,
  brandId: e.brandId,
  serverSlug: e.eventSlug,
  name: e.name,
  description: e.description,
  format: e.format,
  // ORCH-0824 HOTFIX: populate new taxonomy fields with defensive defaults
  // when editing a legacy LiveEvent that predates ORCH-0824 (those
  // entries in Zustand persistence have no partyTypes/vibeTags/musicGenres
  // — using nullish coalescing produces empty arrays so the validator
  // doesn't crash on `.length`. The legacy `category` is read-only and
  // intentionally NOT auto-mapped to partyTypes; the user re-picks on
  // republish to ensure structured taxonomy values are honest.
  partyTypes: e.partyTypes ?? [],
  vibeTags: e.vibeTags ?? [],
  musicGenres: e.musicGenres ?? [],
  // ORCH-0824: city + locationGeo populated by Google Places autocomplete
  // at publish; legacy LiveEvents have neither — user re-picks address
  // on republish via the new autocomplete (validator enforces).
  city: e.city ?? null,
  locationGeo: e.locationGeo ?? null,
  // #4334 — the saved pin's place id and precision (null when the read did not
  // carry them), so the diff can tell a re-pick from an untouched pin.
  locationProviderPlaceId: e.locationProviderPlaceId ?? null,
  coordinatePrecision: e.coordinatePrecision ?? null,
  whenMode: e.whenMode,
  date: e.date,
  doorsOpen: e.doorsOpen,
  endsAt: e.endsAt,
  // ORCH-0877 — propagate the smart-inferred UTC end-instant from the live
  // event into the draft so cross-midnight wrap survives the edit-published
  // round-trip until the next refetch populates `masterEndAtUtc` again.
  endsAtUtc: e.masterEndAtUtc ?? null,
  timezone: e.timezone,
  recurrenceRule: e.recurrenceRule,
  multiDates: e.multiDates,
  venueName: e.venueName,
  address: e.address,
  onlineUrl: e.onlineUrl,
  hideAddressUntilTicket: e.hideAddressUntilTicket,
  coverHue: e.coverHue,
  coverMediaUrl: e.coverMediaUrl,
  coverMediaPosterUrl: e.coverMediaPosterUrl ?? null,
  coverMediaType: e.coverMediaType,
  coverMediaProvider: e.coverMediaProvider ?? null,
  coverMediaSourceUrl: e.coverMediaSourceUrl ?? null,
  coverMediaCredit: e.coverMediaCredit ?? null,
  coverMediaCreditUrl: e.coverMediaCreditUrl ?? null,
  coverMediaAlt: e.coverMediaAlt ?? null,
  // #3288 — carry the stored additional photos into the editor. Passed through
  // as-is: `undefined` means the LiveEvent never loaded the column (UNKNOWN),
  // and editableDraftToPatch refuses to diff — or save — against unknown.
  coverGallery: e.coverGallery,
  tickets: e.tickets,
  // issue #3284 — the published refund terms seed the Settings refund card. An
  // UNKNOWN value (not read) opens as "no terms"; editableDraftToPatch compares
  // both sides normalised, so an untouched card never forges a diff, and any terms
  // the organiser does set are gated by the server against the REAL stored value.
  refundPolicy: e.refundPolicy ?? null,
  visibility: e.visibility,
  requireApproval: e.requireApproval,
  allowTransfers: e.allowTransfers,
  hideRemainingCount: e.hideRemainingCount,
  // issue #3281 — the ticket sheet's capacity and price hints read it.
  multiDatePricingMode: e.multiDatePricingMode,
  passwordProtected: e.passwordProtected,
  // #1022 C-3 — normalise so a never-themed event projects `null`, not
  // {null,null,null}. Without this the JSON.stringify deepEqual below sees
  // '{"color":null,...}' !== 'null' and forges a phantom diff.
  themeOverrides: normalizeThemeOverrides(e.themeOverrides),
  privateGuestList: e.privateGuestList,
  extraGuestCount: e.extraGuestCount ?? 0,
  inPersonPaymentsEnabled: e.inPersonPaymentsEnabled,
  // ORCH-1150 — project the RSVP host-control snapshot into the editable
  // DraftEvent view. Non-RSVP LiveEvents lack these → defaults (inert when
  // isRsvp=false). The RSVP edit-published screen reads them via this view.
  isRsvp: e.event_type === "rsvp",
  rsvpCapacity: e.rsvpCapacity ?? null,
  rsvpAllowPlusOnes: e.rsvpAllowPlusOnes ?? false,
  rsvpPlusOnesMax: e.rsvpPlusOnesMax ?? 0,
  rsvpGuestsCanBring: e.rsvpGuestsCanBring,
  rsvpWaitlistEnabled: e.rsvpWaitlistEnabled ?? false,
  rsvpApprovalMode: e.rsvpApprovalMode ?? "auto",
  rsvpDiscoverable: e.rsvpDiscoverable ?? false,
  // ORCH-1291 [rsvp-chip-in] — contribution config (edit path defaults; v1 edits
  // do not re-gate contributions, so a legacy live event maps to safe defaults).
  rsvpContributionEnabled:
    (e as { rsvpContributionEnabled?: boolean }).rsvpContributionEnabled ?? false,
  rsvpContributionSuggestedCents:
    (e as { rsvpContributionSuggestedCents?: number | null }).rsvpContributionSuggestedCents ?? null,
  rsvpContributionMinCents:
    (e as { rsvpContributionMinCents?: number | null }).rsvpContributionMinCents ?? null,
  // ORCH-1006 — pricing switches; legacy events predate the field → all-inherit.
  pricingSwitches: e.pricingSwitches ?? {
    passTax: null,
    passMinglaFee: null,
    passServiceFee: null,
  },
  // DraftEvent-only fields (wizard-internal; stubbed for edit mode)
  lastStepReached: 0,
  status: "live" as const,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

// ---- deepEqual private helper ---------------------------------------

// issue #3827 — this used to be `JSON.stringify(a) === JSON.stringify(b)`,
// which is sensitive to KEY ORDER. The loaded LiveEvent is built from the
// server row and the edited copy by the wizard steps, and the two do not
// always build an object's keys in the same order: an untouched recurrence
// rule, date list, ticket, photo, pricing switch or theme then read as
// "changed", put a phantom row in Review changes and sent a write that moved
// nothing. The compare is now structural. It keeps JSON's meaning everywhere
// else, so nothing that was equal before is unequal now:
//   - object keys are compared as a set; a key holding `undefined` is absent;
//   - ARRAY ORDER STAYS SIGNIFICANT (reordering tickets or dates is a change);
//   - inside an array `undefined` reads as `null`, as JSON writes it;
//   - a top-level `undefined` equals only `undefined`.
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const deepEqualJsonValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let index = 0; index < a.length; index += 1) {
      if (!deepEqualJsonValue(a[index] ?? null, b[index] ?? null)) return false;
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (b[key] === undefined) return false;
      if (!deepEqualJsonValue(a[key], b[key])) return false;
    }
    return true;
  }
  // Anything else (a number against a string, NaN, a Date) keeps the old
  // answer exactly: equal when JSON writes the two the same way.
  return JSON.stringify(a) === JSON.stringify(b);
};

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === undefined || b === undefined) return a === b;
  return deepEqualJsonValue(a, b);
};

// issue #3827 — a pin is its two numbers. Comparing the objects made
// `{lng, lat}` differ from `{lat, lng}`, so every save of an event with a pin
// carried a "changed" location and the server treated it as a new coordinate.
// Null-safe, the same test serverDraftEventMapper's RSVP diff uses.
type GeoPoint = { lat: number; lng: number } | null | undefined;
const sameGeoPoint = (
  a: GeoPoint,
  b: GeoPoint,
): boolean => {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return left.lat === right.lat && left.lng === right.lng;
};

// ---- Field metadata --------------------------------------------------

export const FIELD_LABELS: Record<keyof EditableLiveEventFields, string> = {
  name: "Event name",
  description: "Description",
  format: "Format",
  category: "Category",
  whenMode: "Date mode",
  date: "Date",
  doorsOpen: "Doors open",
  endsAt: "Ends at",
  timezone: "Timezone",
  recurrenceRule: "Recurrence",
  multiDates: "Multiple dates",
  venueName: "Venue",
  address: "Address",
  onlineUrl: "Online link",
  hideAddressUntilTicket: "Hide address until ticket",
  coverHue: "Cover hue",
  coverMediaUrl: "Cover media",
  coverMediaPosterUrl: "Cover poster",
  coverMediaType: "Cover media type",
  coverMediaProvider: "Cover media provider",
  coverMediaSourceUrl: "Cover media source",
  coverMediaCredit: "Cover media credit",
  coverMediaCreditUrl: "Cover media credit URL",
  coverMediaAlt: "Cover media alt text",
  coverGallery: "Additional photos",
  tickets: "Tickets",
  visibility: "Visibility",
  requireApproval: "Require approval",
  // #2879 — kept for diff keys only; UI no longer exposes transfer claims.
  allowTransfers: "Transfer setting",
  hideRemainingCount: "Hide remaining count",
  passwordProtected: "Password protected",
  themeOverrides: "Public theme",
  privateGuestList: "Private guest list",
  extraGuestCount: "Guests on your own list",
  inPersonPaymentsEnabled: "In-person payments",
  // ORCH-0824 hotfix
  partyTypes: "Event types",
  vibeTags: "Vibe tags",
  musicGenres: "Music genres",
  city: "City",
  locationGeo: "Map location",
  // ORCH-1006
  pricingSwitches: "Who covers costs",
  // issue #3284
  refundPolicy: "Refund policy",
  // ORCH-1172 — RSVP host-control labels (surface in the ChangeSummaryModal
  // + drive the rsvp-setup "Edited" indicator).
  rsvpCapacity: "Guest limit",
  rsvpAllowPlusOnes: "Allow extras",
  rsvpPlusOnesMax: "Max extras per guest",
  rsvpGuestsCanBring: "Guests can bring guests",
  rsvpWaitlistEnabled: "Waitlist",
  rsvpApprovalMode: "Approval mode",
  rsvpDiscoverable: "Discoverable",
  // ORCH-1296 — voluntary chip-in config (surface in the ChangeSummaryModal +
  // drive the rsvp-setup "Edited" indicator).
  rsvpContributionEnabled: "Guest chip-in",
  rsvpContributionSuggestedCents: "Suggested amount",
  rsvpContributionMinCents: "Minimum amount",
};

/**
 * Material fields — buyer-protection-significant: a change classifies the
 * edit as `material` in Review changes. This list sends nothing. Whether
 * buyers are emailed is decided by the server on save (issue #3827), for a
 * narrower set: when, where and how they attend.
 */
export const MATERIAL_KEYS: ReadonlyArray<keyof EditableLiveEventFields> = [
  "format",
  "date",
  "doorsOpen",
  "endsAt",
  "timezone",
  "venueName",
  "address",
  "onlineUrl",
  "whenMode",
  "recurrenceRule",
  "multiDates",
  "tickets",
  // issue #3284 — buyers' money terms: a change notifies ticket buyers through the
  // same material-change path as a date or ticket change.
  "refundPolicy",
];

/**
 * Safe fields — additive / cosmetic / forward-only. When changed alone the
 * edit is `additive`: logged, and no buyer is told.
 */
export const SAFE_KEYS: ReadonlyArray<keyof EditableLiveEventFields> = [
  "name",
  "description",
  "category",
  "coverHue",
  "coverMediaUrl",
  "coverMediaPosterUrl",
  "coverMediaType",
  "coverMediaProvider",
  "coverMediaSourceUrl",
  "coverMediaCredit",
  "coverMediaCreditUrl",
  "coverMediaAlt",
  // #3288 — additional photos are cosmetic (banner-only when changed alone).
  "coverGallery",
  "hideAddressUntilTicket",
  "requireApproval",
  "hideRemainingCount",
  "allowTransfers",
  "passwordProtected",
  "themeOverrides",
  "visibility",
  "privateGuestList",
  // issue #3827 going-box — display-only, never notifies buyers.
  "extraGuestCount",
  // ORCH-0824 hotfix: taxonomy + city are additive/cosmetic for buyer
  // protection purposes (they affect Discover filtering, not ticket
  // legitimacy). Banner-only notification when changed alone.
  "partyTypes",
  "vibeTags",
  "musicGenres",
  "city",
  "locationGeo",
  // ORCH-1172 — RSVP host-controls are additive (RSVP is moneyless — no buyers
  // to protect). They must NOT be in MATERIAL_KEYS (which would imply ticket-
  // buyer SMS). The biz_update_live_rsvp RPC owns its own going-guest notify.
  "rsvpCapacity",
  "rsvpAllowPlusOnes",
  "rsvpPlusOnesMax",
  "rsvpGuestsCanBring",
  "rsvpWaitlistEnabled",
  "rsvpApprovalMode",
  "rsvpDiscoverable",
  // ORCH-1296 — voluntary chip-in config is additive (RSVP is moneyless from a
  // ticket-buyer standpoint; the chip-in is a voluntary gift, not a sold ticket).
  // Banner-only notification when changed alone. The provider-aware bank-gate on
  // ENABLE lives server-side in biz_update_live_rsvp, not in this severity map.
  "rsvpContributionEnabled",
  "rsvpContributionSuggestedCents",
  "rsvpContributionMinCents",
];

/**
 * Returns severity classification for a set of changed keys.
 * - Any material key changed → "material"
 * - Otherwise → "additive"
 *
 * "destructive" is unreachable here (those are rejected pre-apply by
 * updateLiveEventFields guard rails before recordEdit/notify are called).
 */
export const classifySeverity = (
  changedKeys: ReadonlyArray<keyof EditableLiveEventFields>,
): EditSeverity => {
  for (const k of changedKeys) {
    if (MATERIAL_KEYS.includes(k)) return "material";
  }
  return "additive";
};

// ---- editableDraftToPatch (DraftEvent → Partial<EditableLiveEventFields>) ----

/**
 * Reduces an edited DraftEvent view + the original LiveEvent to a
 * patch containing only the fields that changed.
 */
export const editableDraftToPatch = (
  original: LiveEvent,
  edited: DraftEvent,
): Partial<EditableLiveEventFields> => {
  const patch: Partial<EditableLiveEventFields> = {};
  if (original.name !== edited.name) patch.name = edited.name;
  if (original.description !== edited.description) {
    patch.description = edited.description;
  }
  if (original.format !== edited.format) patch.format = edited.format;
  // ORCH-0824: `category` was removed from DraftEvent (replaced by
  // partyTypes/vibeTags/musicGenres). LiveEvent.category remains as a
  // read-only legacy field (cleanup target: ORCH-0824-D). Skipping the
  // diff here prevents `patch.category = undefined` from polluting the
  // patch and tripping the isServerEditableOnlyPatch gate.
  if (original.whenMode !== edited.whenMode) patch.whenMode = edited.whenMode;
  if (original.date !== edited.date) patch.date = edited.date;
  if (original.doorsOpen !== edited.doorsOpen) patch.doorsOpen = edited.doorsOpen;
  if (original.endsAt !== edited.endsAt) patch.endsAt = edited.endsAt;
  if (original.timezone !== edited.timezone) patch.timezone = edited.timezone;
  if (!deepEqual(original.recurrenceRule, edited.recurrenceRule)) {
    patch.recurrenceRule = edited.recurrenceRule;
  }
  // issue #3281 — the display-only `cancelled` flag is never a change.
  if (
    !deepEqual(
      multiDatesWithoutCancelledFlag(original.multiDates),
      multiDatesWithoutCancelledFlag(edited.multiDates),
    )
  ) {
    patch.multiDates = edited.multiDates;
  }
  if (original.venueName !== edited.venueName) patch.venueName = edited.venueName;
  if (original.address !== edited.address) patch.address = edited.address;
  if (original.onlineUrl !== edited.onlineUrl) patch.onlineUrl = edited.onlineUrl;
  if (original.hideAddressUntilTicket !== edited.hideAddressUntilTicket) {
    patch.hideAddressUntilTicket = edited.hideAddressUntilTicket;
  }
  if (original.coverHue !== edited.coverHue) patch.coverHue = edited.coverHue;
  if (original.coverMediaUrl !== edited.coverMediaUrl) {
    patch.coverMediaUrl = edited.coverMediaUrl;
  }
  if (
    (original.coverMediaPosterUrl ?? null) !==
    (edited.coverMediaPosterUrl ?? null)
  ) {
    patch.coverMediaPosterUrl = edited.coverMediaPosterUrl ?? null;
  }
  if (original.coverMediaType !== edited.coverMediaType) {
    patch.coverMediaType = edited.coverMediaType;
  }
  if (original.coverMediaProvider !== edited.coverMediaProvider) {
    patch.coverMediaProvider = edited.coverMediaProvider ?? null;
  }
  if (original.coverMediaSourceUrl !== edited.coverMediaSourceUrl) {
    patch.coverMediaSourceUrl = edited.coverMediaSourceUrl ?? null;
  }
  if (original.coverMediaCredit !== edited.coverMediaCredit) {
    patch.coverMediaCredit = edited.coverMediaCredit ?? null;
  }
  if (original.coverMediaCreditUrl !== edited.coverMediaCreditUrl) {
    patch.coverMediaCreditUrl = edited.coverMediaCreditUrl ?? null;
  }
  if (original.coverMediaAlt !== edited.coverMediaAlt) {
    patch.coverMediaAlt = edited.coverMediaAlt ?? null;
  }
  // #3288 — the additional photos. Emitted ONLY when the original gallery is
  // KNOWN (loaded from the server) and the edit differs. Against an unknown
  // original the editor's list may be a fabricated empty seed, and saving it
  // would erase the stored photos — the exact loss this issue fixes.
  if (
    original.coverGallery !== undefined &&
    edited.coverGallery !== undefined &&
    !deepEqual(original.coverGallery, edited.coverGallery)
  ) {
    patch.coverGallery = edited.coverGallery;
  }
  if (!deepEqual(original.tickets, edited.tickets)) patch.tickets = edited.tickets;
  // issue #3284 — the refund terms, compared with undefined and null both meaning
  // "no terms" (the adapter seeds null for an unknown original).
  if (!refundPoliciesEqual(original.refundPolicy, edited.refundPolicy)) {
    patch.refundPolicy = edited.refundPolicy ?? null;
  }
  if (original.visibility !== edited.visibility) {
    patch.visibility = edited.visibility;
  }
  if (original.requireApproval !== edited.requireApproval) {
    patch.requireApproval = edited.requireApproval;
  }
  if (original.allowTransfers !== edited.allowTransfers) {
    patch.allowTransfers = edited.allowTransfers;
  }
  if (original.hideRemainingCount !== edited.hideRemainingCount) {
    patch.hideRemainingCount = edited.hideRemainingCount;
  }
  if (original.passwordProtected !== edited.passwordProtected) {
    patch.passwordProtected = edited.passwordProtected;
  }
  // #1022 C-3 — both sides normalised. A semantic no-op (all-null vs null)
  // must produce NO patch key: no ChangeSummaryModal, no forced edit reason,
  // no DB write of three nulls over three nulls, no "Edited" badge.
  if (
    !deepEqual(
      normalizeThemeOverrides(original.themeOverrides),
      normalizeThemeOverrides(edited.themeOverrides),
    )
  ) {
    patch.themeOverrides = normalizeThemeOverrides(edited.themeOverrides);
  }
  if (original.privateGuestList !== edited.privateGuestList) {
    patch.privateGuestList = edited.privateGuestList;
  }
  // issue #3827 going-box — guests on the host's own list (absent = 0).
  if ((original.extraGuestCount ?? 0) !== (edited.extraGuestCount ?? 0)) {
    patch.extraGuestCount = asExtraGuestCount(edited.extraGuestCount ?? 0);
  }
  // Cycle 12 rework — patch builder must include the door-sales toggle.
  // Phase 1 wired this field into FIELD_LABELS + the snapshot extract +
  // the editable-keys union but missed the patch check, so toggling fell
  // through to "No changes to save" silently. Mirrors privateGuestList.
  if (original.inPersonPaymentsEnabled !== edited.inPersonPaymentsEnabled) {
    patch.inPersonPaymentsEnabled = edited.inPersonPaymentsEnabled;
  }
  // ORCH-0824 hotfix: diff the new taxonomy + city + locationGeo fields.
  // Arrays compared via deepEqual (slug order is not stable). Without
  // these checks, toggling a Party Type / Vibe / Music Genre pill on
  // an existing event produces an empty patch and the Save button
  // stays disabled (same root cause as the Cycle-12 inPersonPayments bug).
  // Originals may be undefined on legacy LiveEvents — fall back to []
  // for arrays, null for scalars, to make the diff honest.
  const origPartyTypes = original.partyTypes ?? [];
  if (!deepEqual(origPartyTypes, edited.partyTypes)) {
    patch.partyTypes = edited.partyTypes;
  }
  const origVibeTags = original.vibeTags ?? [];
  if (!deepEqual(origVibeTags, edited.vibeTags)) {
    patch.vibeTags = edited.vibeTags;
  }
  const origMusicGenres = original.musicGenres ?? [];
  if (!deepEqual(origMusicGenres, edited.musicGenres)) {
    patch.musicGenres = edited.musicGenres;
  }
  const origCity = original.city ?? null;
  if (origCity !== edited.city) {
    patch.city = edited.city;
  }
  // issue #3827 — compared by lat and lng, not by object shape. #4334 — and by
  // the place it belongs to: a re-pick that lands on the same coordinates with
  // a new Google place id or precision is still a change (the save then sends
  // the pin with its place id and precision).
  if (locationPinChanged(original, edited)) {
    patch.locationGeo = edited.locationGeo;
  }
  // ORCH-1006 — diff the pricing switches (who covers VAT/Mingla fee/service
  // fee). Without this, toggling a switch on a published event produces an
  // empty patch and Save stays disabled — same root cause as the Cycle-12
  // inPersonPayments + ORCH-0824 taxonomy bugs. Legacy events have no switches
  // → treat as all-inherit so the diff is honest.
  const origSwitches = original.pricingSwitches ?? {
    passTax: null,
    passMinglaFee: null,
    passServiceFee: null,
  };
  if (
    edited.pricingSwitches !== undefined &&
    !deepEqual(origSwitches, edited.pricingSwitches)
  ) {
    patch.pricingSwitches = edited.pricingSwitches;
  }
  // ORCH-1172 — diff the 6 core RSVP host-controls so capacity/plus-ones/
  // waitlist/approval/discoverable changes reach biz_update_live_rsvp (BUG-B:
  // these were never diffed, so every change was silently dropped). Originals
  // are undefined on non-RSVP / legacy LiveEvents → coalesce to the create-
  // wizard defaults (null capacity / false / 0 / "auto") so the diff is honest.
  const origRsvpCapacity = original.rsvpCapacity ?? null;
  if (origRsvpCapacity !== edited.rsvpCapacity) {
    patch.rsvpCapacity = edited.rsvpCapacity;
  }
  const origRsvpAllowPlusOnes = original.rsvpAllowPlusOnes ?? false;
  if (origRsvpAllowPlusOnes !== edited.rsvpAllowPlusOnes) {
    patch.rsvpAllowPlusOnes = edited.rsvpAllowPlusOnes;
  }
  const origRsvpPlusOnesMax = original.rsvpPlusOnesMax ?? 0;
  if (origRsvpPlusOnesMax !== edited.rsvpPlusOnesMax) {
    patch.rsvpPlusOnesMax = edited.rsvpPlusOnesMax;
  }
  if (!original.rsvpGuestsCanBring !== !edited.rsvpGuestsCanBring) {
    patch.rsvpGuestsCanBring = edited.rsvpGuestsCanBring === true;
  }
  const origRsvpWaitlistEnabled = original.rsvpWaitlistEnabled ?? false;
  if (origRsvpWaitlistEnabled !== edited.rsvpWaitlistEnabled) {
    patch.rsvpWaitlistEnabled = edited.rsvpWaitlistEnabled;
  }
  const origRsvpApprovalMode = original.rsvpApprovalMode ?? "auto";
  if (origRsvpApprovalMode !== edited.rsvpApprovalMode) {
    patch.rsvpApprovalMode = edited.rsvpApprovalMode;
  }
  const origRsvpDiscoverable = original.rsvpDiscoverable ?? false;
  if (origRsvpDiscoverable !== edited.rsvpDiscoverable) {
    patch.rsvpDiscoverable = edited.rsvpDiscoverable;
  }
  // ORCH-1296 [chip-in-edit-published-gap] — diff the 3 voluntary chip-in fields
  // so toggling chip-in on/off or changing the suggested/minimum amount on a
  // PUBLISHED RSVP registers a real change (BUG: these were never diffed, so
  // every chip-in edit fell through to "No changes to save" silently — exactly
  // the Cycle-12 inPersonPayments / ORCH-0824 taxonomy / ORCH-1172 host-control
  // class). Originals are undefined on legacy / non-chip-in LiveEvents → coalesce
  // to the create-wizard defaults (false / null) so the diff is honest.
  const origRsvpContributionEnabled = original.rsvpContributionEnabled ?? false;
  if (origRsvpContributionEnabled !== edited.rsvpContributionEnabled) {
    patch.rsvpContributionEnabled = edited.rsvpContributionEnabled;
  }
  const origRsvpContributionSuggestedCents =
    original.rsvpContributionSuggestedCents ?? null;
  if (origRsvpContributionSuggestedCents !== edited.rsvpContributionSuggestedCents) {
    patch.rsvpContributionSuggestedCents = edited.rsvpContributionSuggestedCents;
  }
  const origRsvpContributionMinCents = original.rsvpContributionMinCents ?? null;
  if (origRsvpContributionMinCents !== edited.rsvpContributionMinCents) {
    patch.rsvpContributionMinCents = edited.rsvpContributionMinCents;
  }
  return patch;
};

// ---- Rich field diffs (for ChangeSummaryModal) ----------------------

export interface FieldDiff {
  fieldKey: string;
  fieldLabel: string;
  oldValue: string;
  newValue: string;
  severity?: "safe" | "material";
  /**
   * issue #3827 — shown on its own instead of `oldValue → newValue` when the
   * two values are not something a host can read (a map pin is two
   * coordinates, a theme is a settings object): "Moved", "Changed".
   */
  summary?: string;
}

// issue #3827 — the one-word row for a value that is not readable text.
export { DIFF_CHANGED_SUMMARY };

const TRUNCATE_AT = 80;

const truncate = (s: string, max: number = TRUNCATE_AT): string =>
  s.length <= max ? s : `${s.slice(0, max - 1)}…`;

const formatTicketsSummary = (tickets: TicketStub[]): string => {
  const n = tickets.length;
  return `${n} tier${n === 1 ? "" : "s"}`;
};

const formatMultiDatesSummary = (dates: MultiDateEntry[] | null): string => {
  if (dates === null) return "(none)";
  const n = dates.length;
  return `${n} date${n === 1 ? "" : "s"}`;
};

const formatRecurrenceSummary = (rule: RecurrenceRule | null): string => {
  if (rule === null) return "(none)";
  return `${rule.preset}`;
};

/** issue #3281 — Review changes names the date mode as the When step does. */
const WHEN_MODE_LABELS: Partial<Record<string, string>> = {
  single: "One date",
  multi_date: "Several dates",
  recurring: "Repeats",
};

const formatValueForKey = (
  key: keyof EditableLiveEventFields,
  value: unknown,
): string => {
  // Cycle 12 rework — undefined guard. Pre-Cycle-10 published events
  // can carry undefined for fields added after the persist version they
  // were stored under (e.g., privateGuestList added in Cycle 10 with no
  // migrate). Without this guard, the JSON.stringify(undefined) fallback
  // returns the literal value `undefined`, then truncate(undefined).length
  // crashes the EditPublishedScreen render. Treat undefined the same as
  // null (both render as "(empty)").
  if (value === undefined) return "(empty)";
  if (value === null) return "(empty)";
  // issue #3281 — the date mode in the When step's words, never the raw value.
  if (key === "whenMode" && typeof value === "string" && WHEN_MODE_LABELS[value]) {
    return WHEN_MODE_LABELS[value];
  }
  if (typeof value === "string") {
    return value.length === 0 ? "(empty)" : truncate(value);
  }
  if (typeof value === "number") {
    if (key === "coverHue") return `${value}°`;
    return String(value);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (key === "tickets") return formatTicketsSummary(value as TicketStub[]);
  // #3288 — "3 photos", not a truncated JSON blob of image URLs.
  if (key === "coverGallery" && Array.isArray(value)) {
    return value.length === 0
      ? "(empty)"
      : `${value.length} photo${value.length === 1 ? "" : "s"}`;
  }
  if (key === "multiDates") {
    return formatMultiDatesSummary(value as MultiDateEntry[] | null);
  }
  if (key === "recurrenceRule") {
    return formatRecurrenceSummary(value as RecurrenceRule | null);
  }
  // issue #3827 — a list of words reads as words ("rooftop, house"), never as
  // `["rooftop","house"]`.
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value.length === 0 ? "(empty)" : truncate(value.join(", "));
  }
  // issue #3827 — anything else (a settings object, a coordinate pair) has no
  // readable text form. The row shows DIFF_CHANGED_SUMMARY instead; see
  // computeRichFieldDiffs. Never JSON.
  return DIFF_CHANGED_SUMMARY;
};

/** issue #3827 — values whose row is a one-word summary, not old → new. */
const hasNoTextForm = (
  key: keyof EditableLiveEventFields,
  value: unknown,
): boolean =>
  value !== null &&
  value !== undefined &&
  typeof value === "object" &&
  formatValueForKey(key, value) === DIFF_CHANGED_SUMMARY;

/** issue #3827 — "Added" / "Removed" / "Moved" for the map pin. Never coordinates. */
const mapPinSummary = (before: unknown, after: unknown): string => {
  if (before === null || before === undefined) return "Added";
  if (after === null || after === undefined) return "Removed";
  // #4334 — re-picked at the same coordinates (a new place or precision).
  if (sameGeoPoint(before as GeoPoint, after as GeoPoint)) return "Updated";
  return "Moved";
};

/** issue #3284 — "Flexible" / "No refunds" / "Custom (3 tiers)" / "No policy". */
const formatRefundPolicyForDiff = (value: unknown): string =>
  refundPolicyDisplayName(value as RefundPolicy | null | undefined);

/** Field display value, with the refund terms named instead of "(empty)" / JSON. */
const formatDiffValue = (
  key: keyof EditableLiveEventFields,
  value: unknown,
): string => {
  if (key === "refundPolicy") return formatRefundPolicyForDiff(value);
  return formatValueForKey(key, value);
};

/**
 * Compute per-key field diffs between original LiveEvent and edited
 * DraftEvent view. Only includes keys that actually changed.
 *
 * Each diff carries a severity hint (safe / material) used by
 * ChangeSummaryModal to render a visual cue.
 */
export const computeRichFieldDiffs = (
  original: LiveEvent,
  edited: DraftEvent,
): FieldDiff[] => {
  const diffs: FieldDiff[] = [];
  const allKeys = Object.keys(FIELD_LABELS) as Array<
    keyof EditableLiveEventFields
  >;
  for (const key of allKeys) {
    // ORCH-0824: `category` was removed from DraftEvent; skip the diff
    // so an empty edited.category (undefined) doesn't show as a spurious
    // change against legacy LiveEvent.category values. Cleanup target:
    // ORCH-0824-D (when LiveEvent.category is removed entirely).
    if (key === "category") continue;
    const a = original[key];
    const b = edited[key];
    // #1022 C-3 — theme is compared on its normalised shape so an all-null
    // override never shows up as a change against `null`.
    if (key === "coverMediaPosterUrl") {
      if ((a ?? null) === (b ?? null)) continue;
    } else if (key === "extraGuestCount") {
      // issue #3827 going-box — mirror editableDraftToPatch: absent = 0, so an
      // event saved before the field existed never shows a phantom change row.
      if ((a ?? 0) === (b ?? 0)) continue;
    } else if (key === "rsvpGuestsCanBring") {
      // #4508 — mirror editableDraftToPatch: absent = off, so an event saved
      // before the switch existed never shows a phantom change row.
      if (!a === !b) continue;
    } else if (key === "coverGallery") {
      // #3288 — mirror editableDraftToPatch: no diff row against an UNKNOWN
      // original, so the summary never promises a change the save won't send.
      if (a === undefined || b === undefined || deepEqual(a, b)) continue;
    } else if (key === "themeOverrides") {
      if (
        deepEqual(
          normalizeThemeOverrides(a as ThemeInput | null | undefined),
          normalizeThemeOverrides(b as ThemeInput | null | undefined),
        )
      ) {
        continue;
      }
    } else if (key === "refundPolicy") {
      // issue #3284 — mirror editableDraftToPatch: undefined and null are both
      // "no terms", so an untouched card never shows a phantom change row.
      if (
        refundPoliciesEqual(
          a as RefundPolicy | null | undefined,
          b as RefundPolicy | null | undefined,
        )
      ) {
        continue;
      }
    } else if (key === "locationGeo") {
      // issue #3827 — the same pin test the save uses (editableDraftToPatch),
      // and a row a host can read: "Map pin · Moved", never the coordinates.
      const before = a as { lat: number; lng: number } | null | undefined;
      const after = b as { lat: number; lng: number } | null | undefined;
      // #4334 — the save's own test, so the summary and the save agree.
      if (!locationPinChanged(original, edited)) continue;
      diffs.push({
        fieldKey: String(key),
        fieldLabel: "Map pin",
        oldValue: "",
        newValue: "",
        summary: mapPinSummary(before, after),
        severity: MATERIAL_KEYS.includes(key) ? "material" : "safe",
      });
      continue;
    } else if (deepEqual(a, b)) continue;
    if (key !== "refundPolicy" && (hasNoTextForm(key, a) || hasNoTextForm(key, b))) {
      // issue #3827 — a settings object (theme, who covers costs) has no
      // readable old/new text: one word, never JSON.
      diffs.push({
        fieldKey: String(key),
        fieldLabel: FIELD_LABELS[key],
        oldValue: "",
        newValue: "",
        summary: DIFF_CHANGED_SUMMARY,
        severity: MATERIAL_KEYS.includes(key) ? "material" : "safe",
      });
      continue;
    }
    diffs.push({
      fieldKey: String(key),
      fieldLabel: FIELD_LABELS[key],
      oldValue: formatDiffValue(key, a),
      newValue: formatDiffValue(key, b),
      severity: MATERIAL_KEYS.includes(key) ? "material" : "safe",
    });
  }
  return diffs;
};

// ---- Per-tier diffs (for ChangeSummaryModal sub-renderer) -----------

export interface TicketFieldChange {
  key: keyof TicketStub;
  oldValue: unknown;
  newValue: unknown;
}

export interface TicketDiff {
  kind: "added" | "removed" | "updated";
  ticketId: string;
  ticketName: string;
  /** For "updated": which fields changed within this tier. */
  fieldChanges?: TicketFieldChange[];
}

export const computeTicketDiffs = (
  original: TicketStub[],
  edited: TicketStub[],
): TicketDiff[] => {
  const oldById = new Map(original.map((t) => [t.id, t]));
  const newById = new Map(edited.map((t) => [t.id, t]));
  const out: TicketDiff[] = [];

  // Added + Updated
  for (const newT of edited) {
    const oldT = oldById.get(newT.id);
    if (oldT === undefined) {
      out.push({
        kind: "added",
        ticketId: newT.id,
        ticketName: newT.name.length > 0 ? newT.name : "Untitled tier",
      });
      continue;
    }
    if (!deepEqual(oldT, newT)) {
      const fieldChanges: TicketFieldChange[] = [];
      const ticketKeys = Object.keys(newT) as Array<keyof TicketStub>;
      for (const k of ticketKeys) {
        if (!deepEqual(oldT[k], newT[k])) {
          fieldChanges.push({
            key: k,
            oldValue: oldT[k],
            newValue: newT[k],
          });
        }
      }
      out.push({
        kind: "updated",
        ticketId: newT.id,
        ticketName: newT.name.length > 0 ? newT.name : "Untitled tier",
        fieldChanges,
      });
    }
  }

  // Removed
  for (const oldT of original) {
    if (!newById.has(oldT.id)) {
      out.push({
        kind: "removed",
        ticketId: oldT.id,
        ticketName: oldT.name.length > 0 ? oldT.name : "Untitled tier",
      });
    }
  }

  return out;
};

// ---- Diff summary (for notification copy) ---------------------------

/**
 * Returns human-readable lines summarising the changes — used as the
 * `diffSummary` field in NotificationPayload (email body, SMS body).
 *
 * Each line is short ("Address updated", "Date moved to 2026-06-15").
 * Tickets are summarised as a single line ("Tickets updated") rather
 * than expanded — buyers see detailed per-tier changes via the email
 * body's bulleted list separately if needed.
 */
export const computeDiffSummary = (
  original: LiveEvent,
  patch: Partial<EditableLiveEventFields>,
): string[] => {
  const lines: string[] = [];
  const keys = Object.keys(patch) as Array<keyof EditableLiveEventFields>;
  for (const key of keys) {
    const newValue = patch[key];
    const oldValue = original[key];
    if (deepEqual(oldValue, newValue)) continue;
    const label = FIELD_LABELS[key];
    if (key === "date" && typeof newValue === "string") {
      lines.push(`${label} moved to ${newValue}`);
    } else if (key === "address" || key === "venueName") {
      lines.push(`${label} updated`);
    } else if (key === "tickets") {
      lines.push("Tickets updated");
    } else if (key === "multiDates") {
      lines.push("Event dates updated");
    } else if (key === "recurrenceRule") {
      lines.push("Recurrence pattern updated");
    } else if (key === "format") {
      lines.push(`Format changed to ${String(newValue)}`);
    } else {
      lines.push(`${label} updated`);
    }
  }
  return lines;
};
