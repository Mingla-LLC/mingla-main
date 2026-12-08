/**
 * Type definitions for Expanded Card Modal
 */

import { CuratedStop } from './curatedExperience';
import { PriceTierSlug } from '../constants/priceTiers';
import type { CanonicalDiscoveryPrice } from '../utils/priceTiers';
import type { ShareMessageContext } from '../services/contentShareAdapter';
import type { ContentShareProducerSurface } from '../services/contentShareController';

export interface ExpandedCardData extends Partial<CanonicalDiscoveryPrice> {
  id: string;
  placeId?: string;
  googlePlaceId?: string;
  placePoolId?: string;
  sourceScope?: 'solo' | 'collaboration';
  sourceRecordId?: string;
  shareMessageContext?: ShareMessageContext;
  title: string;
  category: string;
  categoryIcon: string;
  description: string;
  fullDescription: string;
  image: string;
  images: string[];
  // [#1669] OPTIONAL, and that is the whole point. A required `number` made
  // "this place has no rating" UNREPRESENTABLE, so every producer had to invent
  // one: three invented `|| 4.5`, and the first repair pass invented `?? 0` —
  // which CardInfoSection then printed as `★ 0.0`, a real-looking terrible
  // score. 763 servable places have `rating IS NULL` and one has a stored `0`.
  // Constitution #9: missing data is HIDDEN. The renderer shows the chip only
  // for a POSITIVE rating, so neither `undefined` nor `0` can ever print.
  rating?: number;
  reviewCount: number;
  // [ORCH-0649] priceRange + travelTime may be absent. Renderers use truthy
  // guards (`{travelTime && ...}`) to hide pills. Never fabricate "N/A".
  // [ORCH-0659/0660] distance + travelTime widened to string | null. travelMode
  // added so the expanded-view metric pill icon matches the user's selected mode.
  priceRange?: string;
  distance: string | null;
  travelTime?: string | null;
  travelMode?: string;
  address: string;
  // [ORCH-0649] openingHours arrives in multiple shapes across the codebase.
  // extractWeekdayText (openingHoursUtils.ts) is the canonical reader — do
  // NOT read .weekday_text or .weekdayDescriptions directly in components.
  // 85.6% of place_pool rows are Google Places v1; ~0.1% legacy record.
  openingHours?:
    | string
    | {
        // Google legacy
        open_now?: boolean;
        weekday_text?: string[];
      }
    | {
        // Google Places v1 (canonical — what admin-seed-places writes today)
        openNow?: boolean;
        periods?: unknown[];
        nextOpenTime?: string;
        nextCloseTime?: string;
        weekdayDescriptions?: string[];
      }
    | { lines?: string[] }
    | Record<string, string>  // Mingla legacy ({ monday: "9-5", ... }) — 37 rows in pool
    | string[]
    | null;
  utcOffsetMinutes?: number | null;
  utc_offset_minutes?: number | null;
  phone?: string;
  /**
   * #1703 — ISO-3166-1 alpha-2 from `place_pool.country_code`. What turns the
   * stored LOCAL number into one that dials from another country. Optional and
   * honestly absent; without it the number is dialled exactly as it is today.
   */
  countryCode?: string | null;
  website?: string;
  highlights: string[];
  tags: string[];
  matchScore: number;
  matchFactors: {
    location: number;
    budget: number;
    category: number;
    time: number;
    popularity: number;
  };
  socialStats: {
    views: number;
    likes: number;
    saves: number;
    shares: number;
  };

  // Location data for API calls
  location?: {
    lat: number;
    lng: number;
  };
  // Date/time for weather and timeline
  // [ORCH-0649] Must be a real Date when present. Was previously `Date | string`
  // which allowed the literal "N/A" fallback — Constitution #9 violation.
  selectedDateTime?: Date;
  // Stroll-specific data
  strollData?: {
    anchor: {
      id: string;
      name: string;
      location: { lat: number; lng: number };
      address: string;
    };
    companionStops: Array<{
      id: string;
      name: string;
      location: { lat: number; lng: number };
      address: string;
      rating?: number;
      reviewCount?: number;
      imageUrl?: string | null;
      placeId: string;
      type: string;
    }>;
    route: {
      duration: number;
      startLocation: { lat: number; lng: number };
      endLocation: { lat: number; lng: number };
    };
    timeline: Array<{
      step: number;
      type: string;
      title: string;
      location: any;
      description: string;
      duration: number;
    }>;
  };
  // Picnic-specific data
  picnicData?: {
    picnic: {
      id: string;
      name: string;
      location: { lat: number; lng: number };
      address: string;
    };
    groceryStore: {
      id: string;
      name: string;
      location: { lat: number; lng: number };
      address: string;
      rating?: number;
      reviewCount?: number;
      imageUrl?: string | null;
      placeId: string;
      type: string;
      distance: number;
    };
    route: {
      duration: number;
      startLocation: { lat: number; lng: number };
      endLocation: { lat: number; lng: number };
    };
    timeline: Array<{
      step: number;
      type: string;
      title: string;
      location: any;
      description: string;
      duration: number;
    }>;
  };
  // Curated experience fields (multi-stop itinerary cards).
  // `experience` = brand-authored bookable (#1672 / #3281 1d) — must not be
  // collapsed to `curated` on the saved round-trip.
  cardType?: 'curated' | 'experience';
  stops?: CuratedStop[];
  tagline?: string;
  totalPriceMin?: number;
  totalPriceMax?: number;
  estimatedDurationMinutes?: number;
  pairingKey?: string;
  experienceType?: string;
  priceTier?: PriceTierSlug;
  tip?: string | null;
  shoppingList?: string[];
  // ORCH-0908: locked-in card metadata (set when a card was shared via lock-and-schedule).
  // Carried from CardPayload.lockInEvent + scheduledAt + lockerUserId + savedCardId.
  // ExpandedCardModal renders the LockedInBanner + Add-to-Calendar CTA when lockInEvent is present.
  lockInEvent?: 'card_locked_and_scheduled';
  scheduledAt?: string;
  durationMinutes?: number;
  lockerUserId?: string;
  savedCardId?: string;
  sessionId?: string;

  // Night Out-specific data
  nightOutData?: {
    eventName: string;
    venueName: string;
    artistName: string;
    date: string;
    time: string;
    price: string;
    /**
     * #4347 — the structured ticket price behind `price`, so the CTA converts
     * from the event's OWN currency instead of parsing digits out of "USD 25".
     */
    priceMinMajor?: number | null;
    priceMaxMajor?: number | null;
    priceCurrency?: string | null;
    genre?: string;
    subGenre?: string;
    tags: string[];
    coordinates?: { lat: number; lng: number };
    ticketUrl: string;
    ticketStatus: string;
    seatMapUrl?: string;
  };
}

// ORCH-0640 rework v2: concrete aliases for the inline strollData/picnicData shapes,
// exported so stopReplacementService (and other callers) can type edge-function
// responses without widening to `unknown`.
export type StrollData = NonNullable<ExpandedCardData['strollData']>;
export type PicnicData = NonNullable<ExpandedCardData['picnicData']>;

export interface WeatherData {
  temperature: number;
  condition: string;
  icon: string;
  description: string;
  feelsLike: number;
  humidity: number;
  windSpeed: number;
  uvIndex?: number;
  precipitation?: number;
  recommendation: string;
  hourlyForecast?: Array<{
    time: string;
    temperature: number;
    condition: string;
    icon: string;
    precipitation: number;
  }>;
  timezone?: string;
  utcOffsetSeconds?: number;
}

export interface BusynessData {
  isBusy: boolean;
  busynessLevel: "Not Busy" | "Moderate" | "Busy" | "Very Busy";
  currentPopularity: number;
  popularTimes: Array<{
    day: string;
    times: Array<{ hour: string; popularity: number }>;
  }>;
  message: string;
  // `trafficInfo` (currentTravelTime + trafficCondition) is DELETED — #1605
  // wave 4 rework. Its render site (`BusynessSection`'s Traffic row) went in
  // this wave; its heuristic arm fabricated `10 + n min` from the clock; and
  // its routing-API arm restated the distance span the plate already carries. The
  // producer went with the row rather than paying a per-open Directions
  // round-trip for a field nobody reads. The busyness service itself was
  // deleted in #4347 wave 3; `S-8` in the #1605 gate fails if traffic returns.
  isEstimated: boolean;
}

export interface BookingOption {
  provider: "website" | "phone";
  available: boolean;
  url?: string;
  phone?: string;
  message: string;
  price?: string;
}

export interface TimelineStep {
  id: string;
  title: string;
  description: string;
  duration?: string;
  icon?: string;
  location?: string;
}

export interface TimelineData {
  category: string;
  totalDuration: string;
  costPerPerson: string;
  steps: TimelineStep[];
}

export interface ExpandedCardModalProps {
  visible: boolean;
  /**
   * ORCH-0828: discriminated-union expansion target. Either a Night Out
   * (place / Ticketmaster) card or a business event — never both. The
   * compiler enforces mutual exclusion at the type layer, replacing the
   * pre-0828 dual-prop runtime contract that allowed state cross-
   * contamination (Bug B). `null` means the modal is dismissed / has no
   * data; the component returns null in that case.
   */
  target: import("./expansion").ExpansionTarget | null;
  onClose: () => void;
  /**
   * #4490 W3 fix 1 — the deck host's route hand-off (`leaveDeckTo`). In collab
   * the deck lives inside CollabDeckSheet's full-screen modal, so a route the
   * sheet opens (the venue page, its tabs, an event) must close that modal
   * first or it lands hidden behind it. Surfaces with no deck behind them
   * (Likes, the calendar) leave it out and push directly.
   */
  onExternalRoute?: (path: string) => void;
  onSave: (card: ExpandedCardData) => Promise<void> | void;
  onPurchase?: (card: ExpandedCardData, bookingOption: BookingOption) => void;
  onShare: (card: ExpandedCardData) => void;
  shareProducerSurface: Exclude<ContentShareProducerSurface, 'direct'>;
  userPreferences?: any;
  accountPreferences?: {
    currency: string;
    measurementSystem: "Metric" | "Imperial";
  };
  isSaved?: boolean;
  currentMode?: string;
  onCardRemoved?: (cardId: string) => void; // Callback to remove card from deck
  /**
   * #1707 — hand an EDITED plan back so the deck's own copy changes.
   *
   * The sheet held a replaced stop in local state with no writer, so closing it
   * threw the edit away and reopening the card showed the original. Optional: a
   * surface with no deck behind it (Likes, the calendar) simply does not pass it
   * and the sheet behaves as it did.
   */
  onCardEdited?: (cardId: string, edited: Partial<ExpandedCardData>) => void;
  onStrollDataFetched?: (
    card: ExpandedCardData,
    strollData: ExpandedCardData["strollData"],
  ) => Promise<void> | void; // Callback to persist stroll data to database
  onPicnicDataFetched?: (
    card: ExpandedCardData,
    picnicData: ExpandedCardData["picnicData"],
  ) => Promise<void> | void; // Callback to persist picnic data to database
  // ORCH-0659/0660: hideTravelTime prop deleted — was dead code (zero callers).
  // Review navigation: swipe through reviewed cards in expanded view
  onNavigateNext?: () => void;
  onNavigatePrevious?: () => void;
  navigationIndex?: number;
  navigationTotal?: number;
  onPaywallRequired?: () => void;
  canAccessCurated?: boolean;
  /**
   * META-ORCH-1148 2.2f — when the modal is opened from a booked reservation,
   * this renders the injected "Confirmed" reservation pass (banner + full
   * details + a check-in QR) at the top of the existing expanded card design.
   * Null / absent for every other card. Structural shape (no hook coupling);
   * the Calendar tab maps its MyReservationRow into this.
   */
  reservationPass?: ReservationPass | null;
  /**
   * #4814 — the card arrived from a share link. When set, a "From <firstName>"
   * row is the first row of the sheet, and a toast container is mounted inside
   * the sheet's own window so an arrival toast shows over the card. Omitted
   * (every other mount): the sheet renders exactly as before.
   */
  sharedFrom?: SharedFrom | null;
  /**
   * #4814 rework (P1-1) — the card arrived from a share link. Mounts the
   * in-window toast container whether or not the sender's name is shown
   * (the name is off by default), so the arrival toast is drawn over the card.
   */
  sharedArrival?: boolean;
}

/** #4814 — who shared the card, as shown on the "From" row. */
export interface SharedFrom {
  firstName: string;
  avatarUrl: string | null;
}

export interface ReservationPass {
  reservationId: string;
  status: string;
  reservedForUtc: string;
  partySize: number;
  feeCents: number | null;
  feeCurrency: string | null;
  paymentStatus: string;
  occasion: string | null;
  guestNotes: string | null;
  venueName: string | null;
  address: string | null;
  confirmationRef: string;
  cancellable: boolean;
  onCancel?: () => void;
}
