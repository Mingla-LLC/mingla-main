// Prop contract for @mingla/offering-rendering.
//
// Both mingla-business and app-mobile must shape their data into these types
// before passing to PublicEventPage. The package never imports from either
// app's types directly — this file IS the contract.
//
// If the underlying schema changes (e.g., M0 adds events.event_type), this
// file updates once; both apps' type-checkers immediately flag any drift.

import type { PublicTicketOffer } from "./ticketOffer";
import type { ComponentType } from "react";
import type { ScrollViewProps } from "react-native";

import type { ResolvedTheme, ThemeInput } from "./designTokens";
import type { EventAcquisitionState } from "./eventAcquisitionLifecycle";
import type { FollowerCountLabels } from "./FollowerCountLine";
import type { MapsAppId, MapsOpenTarget } from "./mapsDeepLink";

export type EventCoverMediaType = "image" | "video" | "gif";
export type EventFormat = "in-person" | "online" | "hybrid";

/**
 * issue #868 [cover-gallery] — ONE ADDITIONAL cover-gallery item (hero index
 * 1..N). Image/GIF ONLY — never "video": a video lives ONLY in the primary
 * cover fields (coverMediaUrl/coverMediaType) at sequence index 0 and COEXISTS
 * with a photo gallery. The renderer reads `url` + `type`; the rest is opaque
 * round-tripped metadata (mirrors the DB {url,type?,alt?,credit?,w?,h?} shape;
 * no DB CHECK on item shape, exactly like trip_days.media).
 */
export interface OfferingGalleryImage {
  url: string;
  /** Static share/render fallback when `type` is GIF. */
  posterUrl?: string | null;
  type?: "image" | "gif"; // never "video"; default "image"
  alt?: string | null;
  credit?: string | null;
  width?: number | null;
  height?: number | null;
}
export type EventStatus = "draft" | "published" | "ended" | "cancelled";
export type TicketVisibility = "visible" | "hidden" | "disabled";
export type TicketAvailableAt = "online" | "door" | "both";

export interface PublicTicketProps {
  id: string;
  name: string;
  /** issue #3281 — this ticket's dates by `event_dates.id`, null for All dates. */
  validOccurrenceIds?: readonly string[] | null;
  /** issue #3281 — listed dates this ticket has sold out; absent on All dates. */
  soldOutOccurrenceIds?: readonly string[];
  /**
   * issue #3281 — the reader's raw `extras`, unparsed; carts read it with
   * `parsePublicTicketExtras` (ticketExtrasCart.ts).
   */
  buyerExtras?: unknown;
  /** issue #3281 — "Fri 2 Oct" on a day-limited ticket, null otherwise. */
  dayScopeLabel?: string | null;
  /** issue #3281 — true when none of the guest's chosen days are valid. */
  offChosenDays?: boolean;
  /** issue #3281 — this line's day multiplier when it differs from the event's. */
  lineDayCount?: number;
  description: string | null;
  priceGbp: number | null;
  /**
   * ORCH-1006 Slice 3: server-computed tax/fee-inclusive (all-in) price in
   * major units. Optional + back-compat: when absent or null, surfaces fall
   * back to priceGbp. NULL for free tiers. Never recomputed client-side — it is
   * compute_all_in_cents output divided by 100.
   */
  priceAllInGbp?: number | null;
  /** #3872: current server-owned sale price, in major units; null off-sale. */
  salePriceGbp?: number | null;
  /** #3872: current server-owned sale all-in price, in major units. */
  saleAllInGbp?: number | null;
  /** Absolute end of the current sale window; null for an open-ended sale. */
  saleEndsAt?: string | null;
  saleName?: string | null;
  saleRemaining?: number | null;
  /** #4830: display-only Buy X, get Y offer (pg_public_event_tier_pricing.offer). */
  offer?: PublicTicketOffer | null;
  currency: string | null;
  isFree: boolean;
  isUnlimited: boolean;
  capacity: number | null;
  visibility: TicketVisibility;
  passwordProtected: boolean;
  password: string | null;
  saleStartAt: string | null;
  saleEndAt: string | null;
  approvalRequired: boolean;
  waitlistEnabled: boolean;
  availableAt: TicketAvailableAt;
  displayOrder: number;
  /**
   * issue #2462 — THE ORGANISER'S PURCHASE RULES.
   *
   * `QuantityRow` (this package) has ALWAYS clamped to
   * `min(remainingCapacity, maxPurchaseQty ?? Number.POSITIVE_INFINITY)`, but
   * until now no field on this interface could carry the cap, so every consumer
   * surface passed `undefined` and the clamp resolved to Infinity. Measured:
   * `grep -rln maxPurchaseQty app-mobile packages` matched exactly ONE file —
   * QuantityRow itself, the CONSUMER of the value. Nothing produced it.
   *
   * The result was a stepper that offered up to the full remaining capacity on
   * a ticket type the organiser had capped, and a server that then refused with
   * `ticket_quantity_above_max` — surfaced to the guest as "Nothing was reserved
   * — please try again", a refusal no retry could clear.
   *
   * OPTIONAL ON PURPOSE. Every existing caller compiles unchanged and keeps
   * today's behaviour (`undefined` -> no cap, min 1, transfers allowed), so this
   * lands without a flag day; callers are migrated to supply real values
   * surface by surface.
   */
  minPurchaseQty?: number | null;
  maxPurchaseQty?: number | null;
  allowTransfers?: boolean | null;
}

export interface PublicEventProps {
  id: string;
  name: string;
  brandId: string;
  brandSlug: string;
  eventSlug: string;
  description: string;

  // Date / time
  dateLine: string;
  dateSubline: string | null;
  datesList: string[];

  // Status
  status: EventStatus;
  endedAt: string | null;
  acquisitionState?: EventAcquisitionState;

  // Location
  format: EventFormat;
  venueName: string | null;
  address: string | null;
  hideAddressUntilTicket: boolean;
  /**
   * ORCH-1162 Bug 2 — venue lat/lng for the static map "Where you'll be"
   * snapshot. ADDITIVE + default-safe: every PublicEventProps constructor that
   * predates this field leaves it undefined → no map (rule-9: the renderer falls
   * back to the honest text venue card, never a blank/placeholder box). The pin
   * is themed from the page's brand accent (createThemePalette → palette.accent).
   */
  locationGeo?: { lat: number; lng: number } | null;
  /**
   * ORCH-1167 [event-page-canonical] — CITY-LEVEL centroid (privacy-safe), the
   * sibling of the exact `locationGeo` pin. The canonical `EventOfferingBody`
   * "Where you'll be" map draws at CITY zoom (no exact pin) from this when the
   * street is hidden until ticket purchase. ADDITIVE + default-safe: undefined /
   * null on every predating constructor → no city-level map (rule 9). For the
   * anon read path the privacy gate is enforced SERVER-SIDE in
   * `pg_public_event_by_slug` (it returns `locationGeo` null + `cityGeo` set when
   * the address is hidden), so the host simply feeds whichever geo is present.
   */
  cityGeo?: { lat: number; lng: number } | null;
  /**
   * #4334 — the venue's Google place id (pg_public_event_by_slug `googlePlaceId`,
   * withheld server-side with the street). Fed to selectVenueMapsTarget so the
   * Google Maps link carries `query_place_id`; undefined/null → coordinates only.
   */
  googlePlaceId?: string | null;

  // Cover
  coverHue: number;
  coverMediaUrl: string | null;
  coverMediaType: EventCoverMediaType | null;
  coverMediaAlt?: string | null;
  coverCredit: string | null;
  /**
   * issue #868 [cover-gallery] — ADDITIONAL image/GIF cover-gallery items (hero
   * indices 1..N), INDEPENDENT of coverMediaUrl/coverMediaType (the primary
   * cover, image OR video, at index 0). ADDITIVE + default-safe: `[]` / undefined
   * on every predating constructor ⇒ single-cover behavior (no row, no pager). At
   * least one gallery item enables the swipeable pinned pager over [cover] ++
   * gallery + the beneath-cover CoverGalleryRow. Never mirrors/derives from the
   * cover fields.
   */
  coverGallery?: OfferingGalleryImage[];

  // Tickets
  tickets: PublicTicketProps[];
  /**
   * issue #1014 — the event's commerce currency. NULL for a published
   * free-only event by a currency-less brand (NULL means "no currency": every
   * price render takes the free/0-price branch and shows "Free"; no formatter
   * may receive a null code and emit a fabricated symbol). Non-null for every
   * event that can carry money (schema CHECKs guarantee paid tickets always
   * have a currency).
   */
  currency: string | null;

  /**
   * ORCH-1157 [rsvp-public-redesign] — canonical party-type slugs (ORCH-0824),
   * rendered as the Direction-C "Momentum" vibe chips on the public RSVP page.
   * ADDITIVE + default-safe: `[]` when none. Every existing constructor of
   * PublicEventProps (ticket/trip/experience/preview mappers) defaults this to
   * `[]` so no non-RSVP offering page changes. The buyer-web view-row mapper
   * (`publicEventViewRowToEvent`) populates it from `business_public_events_view.party_types`
   * (already anon-safe; no migration). Optional `vibeTags` reserved for a future
   * secondary chip row (mockup shows party-types only — OQ-2 = party-types only).
   */
  partyTypes: string[];
  vibeTags?: string[];
  /**
   * ORCH-1167 [event-page-canonical] — canonical music-genre slugs (ORCH-0824),
   * the third pills group on the standard ticketed-event public page (after
   * format → vibes → party-types). ADDITIVE + default-safe: `[]` when none /
   * predating constructor (rule 9). Closes the F-3 web-mapper drop
   * (`publicEventViewRowToEvent` mapped party/vibe but silently dropped
   * music_genres though the anon view exposes it). The pills row renders ALL of
   * vibeTags + partyTypes + musicGenres, each group omitted when empty.
   */
  musicGenres?: string[];

  themeOverrides?: ThemeInput | null;

  /**
   * issue #3314 — true ⇒ no remaining ticket COUNT renders anywhere on this
   * event's public body: no "N tickets left" pill, no "N available" caption.
   * "Sold out" / "Unlimited" still render (states, not counts). Hosts resolve it
   * with `resolveHideRemainingCount` (fail-closed: unknown ⇒ true), because the
   * public bundle does not carry the organiser's setting. Absent/false keeps the
   * pre-#3314 tree byte-identical.
   */
  hideRemainingCount?: boolean;
}

export interface PublicBrandProps {
  id: string;
  slug: string;
  displayName: string;
  photo?: string;
  theme?: ThemeInput | null;
}

export type ViewerRole = "organizer" | "ticket-holder" | "anonymous";

export type BuyerAction = "buy" | "free" | "approval" | "waitlist" | "password";

export interface PublicEventCallbacks {
  onClose: () => void;
  onShare: () => void;
  onBuyTicket: (ticketId: string) => void;
  onClaimFreeTicket: (ticketId: string) => void;
  onJoinWaitlist: (ticketId: string) => void;
  onOpenBrand?: (brandSlug: string) => void;
  /**
   * issue #2468 — carries the COORDINATE alongside the label. The old
   * `(query: string) => void` shape forced every host to hand Apple/Google a
   * free-text query that they then re-geocoded, so the same link landed on
   * different places on different phones. Hosts MUST build the URL with
   * `buildMapsDeepLink` from this target and MUST NOT re-derive one from the
   * label alone. `target.geo === null` is the honest "we hold no pin" state.
   */
  /*
    issue #2508 — WIDENED with the chosen app. The renderer asks the user which
    map app they want before calling this (iOS and web offer two; Android has
    only one openable app, so nothing is asked there). `app === undefined` means
    "nothing was asked" and the host takes the exact #2468 default path, so the
    single-app platforms are byte-identical to before. Hosts still MUST NOT
    re-derive a URL from the label — `mapsDeepLink.ts` owns every maps URL.
  */
  onOpenMaps?: (target: MapsOpenTarget, app?: MapsAppId) => void;
  /**
   * issue #2508 — writes the human address text to the clipboard, so a guest
   * can paste it into Waze / Citymapper / Uber / a message. The renderer passes
   * `MapsOpenTarget.label`, i.e. text that has ALREADY cleared the same privacy
   * gate as the maps link: a hide-address-until-ticket offering has no target,
   * so no copy text and no copy button exist. Absent ⇒ no copy button renders.
   */
  onCopyAddress?: (text: string) => void | Promise<void>;
  onUnlockPassword?: (password: string) => boolean;
}

export interface PublicEventPageProps {
  event: PublicEventProps;
  brand: PublicBrandProps | null;
  viewerRole: ViewerRole;
  callbacks: PublicEventCallbacks;
  /** #3682 — server count for the Presented-by card; unavailable stays hidden. */
  brandFollowerCount?: number | null;
  brandFollowerCountLoading?: boolean;
  brandFollowerCountLabels?: FollowerCountLabels;
  /** Business public-web #1615 identity overlay; absent keeps consumer/native parity unchanged. */
  useDirectionCIdentity?: boolean;
  /**
   * When true, the shared renderer skips its built-in floating close/share
   * chrome so a host adapter (e.g. the buyer-web public event route) can own
   * the chrome itself without producing a duplicate Share/Close in the DOM and
   * accessibility tree. Default `false` preserves existing app-mobile sheet
   * + organizer-mode behavior. Added by ORCH-0961 rework after the buyer-web
   * adapter started rendering its own IconChrome row.
   */
  hideFloatingChrome?: boolean;
  theme?: ResolvedTheme;
  /**
   * META-ORCH-0991 (sheet rework — Bug 2): the scroll host the body renders with.
   * Defaults to React Native's `ScrollView` (the web/business behavior, unchanged).
   * When this page is hosted INSIDE a gorhom bottom sheet (app-mobile's
   * ExpandedBusinessEventSheet), the host injects gorhom's `BottomSheetScrollView`
   * here so the sheet has a SINGLE gorhom-aware scroll host instead of a raw RN
   * `ScrollView` nested inside the sheet's gorhom scroll (the fragile double-scroll
   * that was the probable freeze source). The component must accept ScrollView-shaped
   * props (`style`, `contentContainerStyle`, `showsVerticalScrollIndicator`).
   */
  ScrollComponent?: ComponentType<ScrollViewProps>;
  /**
   * ORCH-1117 — extra bottom padding (px) added to the scroll content so the
   * last inline element clears a host-mounted floating Buy bar. The bar itself
   * is built per host (it needs safe-area + router + Icon), but it overlaps the
   * scroll; the host passes its measured bar height + safe area here so the
   * package reserves clearance without the host forking the package style.
   * Defaults to 0 (no bar → unchanged layout).
   */
  contentBottomInset?: number;
}

export interface PublicEventNotFoundProps {
  onBrowse: () => void;
}
