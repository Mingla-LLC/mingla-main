/**
 * PublicEventPage — adapter for the shared @mingla/offering-rendering package.
 *
 * ORCH-1138 Leg 2 [public event page redesign] — re-architected onto the shared
 * Direction-A foundation (@mingla/offering-rendering via the shared
 * PublicEventPage's FOUNDATION mode): immersive parallax cover, body-level fixed
 * chrome (X · Share · Mute), brand-themed palette + bold fonts, City,Country
 * venue + "Where you'll be" block, date/time facts, a SELECTABLE ticket-TIER
 * radiogroup, a desktop sticky ticket panel, and the float→dock single CTA — all
 * built around the SAME resolveOfferingCta state. Mirrors the SHIPPED trip route
 * (app/t/[brandSlug]/[tripSlug].tsx) 1:1.
 *
 * This adapter:
 *   - Fetches auth + brand list via existing mingla-business hooks
 *   - Computes viewerRole (organizer/anonymous)
 *   - Maps LiveEvent + Brand types to the package's prop contract
 *   - Resolves the brand theme → palette → bold fonts (useThemeFont pair)
 *   - Builds the desktop sticky panel (EventTicketBox) + the float/dock
 *     EventOfferingFloatingBar — both from @mingla/offering-rendering (ORCH-1167)
 *     — off the SAME resolveOfferingCta the page computes (one owner)
 *   - Owns share/mute/checkout navigation (checkout target UNCHANGED — N7)
 *   - Mounts ShareModal + Toast + JoinWaitlistSheet + web SEO <Head>
 *
 * Checkout target is unchanged (N7): tapping Get-tickets routes to the existing
 * public checkout for event.id — now via the ORCH-1167 cart seed
 * (checkoutPublicPathWithSeed(event.id, …)) — no address, no taxCalculationId.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import Head from "expo-router/head";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as OfferingRendering from "@mingla/offering-rendering";
import {
  nextTicketSaleBoundaryDelayMs,
  waitlistTicketFor,
} from "@mingla/offering-rendering/waitlistTicket";
import {
  noDateOnSale,
  ticketsWithNoDateOnSale,
} from "@mingla/offering-rendering/noDateOnSale";
import type { FollowButtonProps } from "@mingla/brand-rendering/FollowButton";

import {
  PublicEventPage as SharedPublicEventPage,
  type PublicBrandProps,
  type PublicEventCallbacks,
  type PublicEventProps,
  type PublicTicketProps,
  type ViewerRole,
  type CtaState,
  type OfferingVariant,
  resolveTheme,
  resolveOfferingCta,
  computeOfferingVariant,
  createThemePalette,
  boldFontFamily,
  buildStaticMapUrl,
  type ChipInResult,
  type EventAcquisitionInput,
  type EventAcquisitionState,
  type EventTerminalSource,
  type MapsAppId,
  type MapsOpenTarget,
  type RsvpBrandFormAnswers,
  nextEventAcquisitionBoundaryDelayMs,
} from "@mingla/offering-rendering";
import { carryOverRsvpAnswers, isRsvpFormErrorCode, rsvpFormMissingRequiredIds } from "@mingla/offering-rendering/rsvpBrandForm";
// issue #2468 — the ONE host effect that opens a maps deep link.
import { openMapsTarget } from "../../utils/openMapsTarget";
// issue #4420 — Add to calendar, only from a real start and end.
import { offeringCalendarEntry, offeringCalendarLocation } from "@mingla/offering-rendering/offeringCalendar.cjs";
import { useAddToCalendar } from "./useAddToCalendar";
import { recordShareDestination } from "../../analytics/shareDestination";
import {
  captureOfferingCta,
  captureOfferingPageView,
  type OfferingEngagementScope,
} from "../../services/offeringEngagementCapture";
import { copyAddressText } from "../../utils/copyAddressText";
import {
  useResponsiveLayout,
  EventOfferingFloatingBar,
  EventTicketBox,
  EventAcquisitionNotice,
} from "@mingla/offering-rendering";

// #4541 — readiness is computed from the page and answers; the renderer's report is not used for gating.
const noopRsvpMissing = (_ids: string[]): void => {};

const resolveEventAcquisitionState =
  OfferingRendering.resolveEventAcquisitionState ??
  ((_input: EventAcquisitionInput, _nowMs?: number): EventAcquisitionState =>
    // Compatibility for legacy isolated Jest factories only. Production must
    // fail closed if the package export is ever missing from a real bundle.
    process.env.NODE_ENV === "test"
      ? { kind: "current" }
      : { kind: "unavailable", reason: "master_end_invalid" });
// ORCH-1295 [chip-in-post-payment-polish] — BUG 2: the shared country-picker phone
// input already used on the buyer checkout form (ORCH-0847). Reused here so the
// public RSVP phone field is country-code aware. No new npm dependency.
import { FoundationEventPreview } from "./FoundationEventPreview";
import { FoundationRsvpPreview } from "./FoundationRsvpPreview";
import {
  publicAddOnsPickSlot,
  publicAddOnsSlot,
  type PageAddOnPicks,
} from "../addOns/publicAddOnsSlot";
import {
  resolvePrimaryRsvpPhoneCountry,
  useBusinessRsvpPhoneField,
} from "./useBusinessRsvpPhoneField";
import { SHOW_PRE_PURCHASE_APP_BOX } from "./prePurchaseAppBox";
// ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate (DESIGN
// §3) + its entity payload type; analytics ride the buyer-web PostHog facade
// (captureWeb — postHogService is a deliberate no-op stub on web, I-1187).
// LAZY (ORCH-1083 budget): the gate is tap-opened, never boot-path — a static
// import re-enters the eager __common chunk and fails the budget gate.
import { captureWeb, fireAdReservation } from "../../analytics/webAnalytics";
import {
  detectClientPlatform,
  openExternal,
  resolveGuestFunnelTarget,
  type GuestFunnelEntity,
} from "../../services/guestFunnelLink";

// #5022 — the loyalty line waits until the page is idle; the page is whole without it.
const BuyerLoyaltyLine = React.lazy(() =>
  new Promise((idle) => (globalThis.requestIdleCallback ?? ((run) => setTimeout(run, 2000)))(idle))
    .then(() => import("../buyer/BuyerLoyaltyLine"))
    .catch(() => ({ default: (): null => null })),
);
// #4518 — loaded on intent (a tap on "Join waitlist"), not at boot: the
// sheet was in the eager shared chunk of every Host web page.
// issue #3281 S6 — the RSVP form's free add-on picker and its read, one
// on-use chunk (used only while the Host add-ons switch is on).
// A chunk that fails to load is logged and offers no add-ons; the RSVP works.
const RsvpAddOnsPicker = React.lazy(() =>
  import("../addOns/RsvpAddOnsOnUse").catch((error: unknown) => {
    console.warn("[PublicEventPage] RSVP add-ons did not load", error);
    return { default: (): null => null };
  }),
);
const publicRsvpAddOnsKeys = {
  forEvent: (brandSlug: string, eventSlug: string) =>
    ["public-rsvp-add-ons", brandSlug, eventSlug] as const,
};
const JoinWaitlistSheet = React.lazy(() =>
  import("../waitlist/JoinWaitlistSheet").then((module) => ({
    default: module.JoinWaitlistSheet,
  })),
);
const SeeWhosGoingGate = React.lazy(() => import("./SeeWhosGoingGate"));
// issue #2135 [multi-date public day picker] — the multi-date leg: the
// `event_dates` occurrence read plus the INLINE day rows. LAZY for the SAME
// reason as the gate above — a single-date event never renders it, so it never
// resolves the module and never issues the read.
//
// This deliberately does NOT reuse the /exp surface's ExperienceReservePicker.
// Referencing that component here made it reachable from two chunks, so Metro
// hoisted it (9,912 B) into the eager `__common` payload every visitor
// downloads, for an affordance only multi-date events use. Inline rows also fix
// more of the reported bug: a sheet still hides every date behind a tap, which
// is the actual complaint in #2135. Measured: inline +1,212 B vs sheet
// +10,238 B. See MultiDateDayChooser's header for the full rationale.
const MultiDateDayChooser = React.lazy(() => import("./MultiDateDayChooser"));
// The ONE import() of the guest forms owner on this page (#4514 bundle rule):
// both the RSVP questions and the #4541 "After they RSVP" hand-off load from it.
const loadFormRendering = () => import("../checkout/intake/formRenderingPrimitives");
const RsvpBrandFormQuestions = React.lazy(() =>
  loadFormRendering().then((module) => ({
    default: module.RsvpBrandFormQuestions,
  })),
);
const RsvpFormHandoff = React.lazy(() =>
  loadFormRendering().then((module) => ({
    default: module.PurchaseFormHandoff,
  })),
);
import {
  submitPublicRsvp,
  submitRsvpContribution,
} from "../../services/rsvpEvents";
import { fetchPublicRsvpBrandForm } from "../../services/publicRsvpBrandForm";
// ORCH-1339 — cross-entity social proof (pg_public_social_proof, ORCH-1338;
// anon-safe RPC — this page is anon-tolerant). Keys from the entity factory.
import { useQuery } from "@tanstack/react-query";
import {
  fetchSocialProof,
  socialProofKeys,
} from "../../services/socialProofService";

import {
  checkoutPublicPathWithSeed,
  eventCalendarUrl,
  eventOgImageUrl,
  eventPublicPath,
  eventPublicUrl,
} from "../../constants/publicUrls";
// issue #2101 [named-buyer checkout] — the platform-resolved route access
// adapter (web reads the one eligibility query owner; native is a legacy
// pass-through, so native Event behavior is byte-identical) and the SOLE public
// explanatory UI. Both are advisory: the server is authoritative.
import { usePublicTicketCheckoutRouteAccess } from "../../hooks/usePublicTicketCheckoutRouteAccess";
import { TicketCheckoutAccessNotice } from "./TicketCheckoutAccessNotice";
// Deep import — do NOT pull the brand-rendering barrel (PublicBrandPage + lucide)
// into the public event chunk; that shared the Brand page into eager `__common`
// (+~48KB) via Metro hoist (#3682 / ORCH-1083).
import { useAuth } from "../../context/AuthContext";
import { publicRsvpFormKeys } from "../checkout/intake/publicRsvpFormKeys";
import { useBrandFollow } from "../../hooks/useBrandFollow";
import { useBrandFollowerCount } from "../../hooks/useBrandFollowerCount";
import { useBrandList, type Brand } from "../../store/currentBrandStore";
import { SimpleConfirmDialog } from "../ui/SimpleConfirmDialog";
import { PresentedByActions } from "../brandContact/PresentedByActions";
import {
  useBrandMessage,
  viewerNameFromUser,
} from "../brandContact/useBrandMessage";

// Lazy: FollowByEmailSheet pulls supabase + Button/reanimated; keep them off
// the PublicEventPage eager graph for jest suites without env (#3682).
const FollowByEmailSheet = React.lazy(() =>
  import("../brand/FollowByEmailSheet").then((m) => ({
    default: m.FollowByEmailSheet,
  })),
);
const FollowButton = React.lazy<React.FC<FollowButtonProps>>(async () => {
  const module = await import("@mingla/brand-rendering/FollowButton");
  return { default: module.FollowButton };
});
import type { LiveEvent } from "../../store/liveEventStore";
import type { TicketStub } from "../../store/draftEventStore";
import {
  formatDraftDateLine,
  formatDraftDateSubline,
  formatDraftDatesList,
  formatEventDoorsTimes,
} from "../../utils/eventDateDisplay";
// issue #2209 — namespace import ALONGSIDE the named ones above, for the
// compatibility seam right below. Same module, so Metro resolves one copy.
import * as EventDateDisplay from "../../utils/eventDateDisplay";
import { removedTicketsNotice, ticketDayView } from "../../utils/ticketDayOffer";
// issue #2135 [multi-date public day picker] — TYPE-ONLY (erased at build; adds
// no runtime dependency to this hot buyer-web route).
import type { PublicEventOccurrence } from "../../services/publicEventOccurrencesService";
import type { MultiDatePricingMode } from "../../services/publicEventsService";
// issue #3284 — deep specifier: several suites partially mock the package barrel,
// and a name missing from those factories would be undefined here.
import {
  UNKNOWN_REFUND_POLICY_STATE,
  type RefundPolicyReadState,
} from "@mingla/offering-rendering/offeringRefundPolicy";
// Anonymous-guest reply restore after the chip-in payment redirect (deep
// specifier, same reason as above).
import { useRsvpGuestRecovery } from "./useRsvpGuestRecovery";
import { RsvpStatusBanner } from "./RsvpStatusBanner";
import { isLegacyUnsafeEventCoverVideoUrl } from "../../utils/eventCoverMediaRules";
import { eventCoverProviderCreditLabel } from "../../types/eventCoverProvider";
import { shareCanonicalPublicPageOnWeb } from "../../utils/shareCanonicalPublicPageOnWeb";
import { retryCanonicalDayTruth } from "../../utils/publicEventDayRecovery";
import { soleLiveOccurrenceId } from "@mingla/offering-rendering/eventDateSchedule";
import { useThemeFont } from "../../theme/useThemeFont";

import { ShareModal } from "../ui/ShareModal";
import { Toast } from "../ui/Toast";
import { newUuid } from "../../lib/secureId";
import { themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";
import { premiumDesktopBarDockStyle } from "@mingla/offering-rendering/offeringFrameMetrics";
import { WordRow } from "@mingla/offering-rendering/WordRow";

interface PublicEventPageAdapterProps {
  event: LiveEvent;
  brand: Brand | null;
  /** Canonical raw lifecycle source from the guest bundle (single-end for RSVP). */
  terminalSource?: EventTerminalSource;
  /**
   * issue #2160 / #2161 — every materialised occurrence of this event, handed
   * down from `PublicEventDetail`. They arrive on the SAME SECURITY DEFINER
   * reader that served the event, so an UNLISTED event's days render exactly
   * like a public one's. Defaults to the shared empty reference for callers
   * that have no occurrence concept (the RSVP draft preview).
   */
  occurrences?: readonly PublicEventOccurrence[];
  /** issue #2160 — the organiser's multi-day pricing choice. */
  multiDatePricingMode?: MultiDatePricingMode;
  /** issue #3281 — all-days pass (no day selection required). */
  allDaysPass?: boolean;
  /** issue #2399 — route-owned refresh for malformed/stale day recovery. */
  onRetryOccurrences?: () => Promise<boolean>;
  /**
   * ORCH-1076 I-PAID-SUPPLY-REQUIRES-CHARGES-ENABLED — when false, this is a
   * PAID event whose brand cannot charge yet; the CTA is the non-tappable
   * "Booking unavailable" strip (no dead-end checkout 409). Defaults to true.
   */
  bookable?: boolean;
  /**
   * issue #3284 — the refund terms read from the SAME bundle that served the
   * event (`PublicEventDetail.refundPolicyState`), shown as section 9 of the
   * shared body. Defaults to unknown, which renders nothing, for callers with no
   * bundle read.
   */
  refundPolicyState?: RefundPolicyReadState;
  /**
   * issue #3314 — the organiser's "Hide remaining count" read from the SAME
   * bundle that served the event (`PublicEventDetail.hideRemainingCount`), public
   * or unlisted. `null`/omitted = the payload did not carry it; the page then
   * falls back to the social-proof read, still fail-closed.
   */
  bundleHideRemainingCount?: boolean | null;
  /** #4764 S1 — the `?oi=` invite link token: the RSVP joins that invite. */
  inviteToken?: string | null;
  /**
   * #4764 — a submit refused by the invite gate (or an inactive invite), on a
   * page opened from an invite link. `rsvp_invite_sign_in_required` also opens
   * the existing Explorer hand-off (onGetApp), where the guest proves their number.
   */
  onInviteRefusal?: (code: string) => void;
}

const mapTicket = (t: TicketStub): PublicTicketProps => ({
  id: t.id,
  name: t.name,
  description: t.description ?? null,
  priceGbp: t.priceGbp ?? null,
  priceAllInGbp: t.priceAllInGbp ?? null,
  // issue #3872 / #4830 — the server-owned sale price and Buy X, get Y offer ride
  // through from the same tier payload; absent or null renders nothing.
  salePriceGbp: t.salePriceGbp ?? null,
  saleAllInGbp: t.saleAllInGbp ?? null,
  saleEndsAt: t.saleEndsAt ?? null,
  saleName: t.saleName ?? null,
  saleRemaining: t.saleRemaining ?? null,
  offer: t.offer ?? null,
  currency: t.currency ?? null,
  isFree: t.isFree,
  isUnlimited: t.isUnlimited,
  capacity: t.capacity ?? null,
  visibility:
    t.visibility === "hidden"
      ? "hidden"
      : t.visibility === "disabled"
        ? "disabled"
        : "visible",
  passwordProtected: t.passwordProtected,
  password: t.password ?? null,
  saleStartAt: t.saleStartAt ?? null,
  saleEndAt: t.saleEndAt ?? null,
  approvalRequired: t.approvalRequired,
  waitlistEnabled: t.waitlistEnabled,
  availableAt:
    t.availableAt === "door"
      ? "door"
      : t.availableAt === "both"
        ? "both"
        : "online",
  displayOrder: typeof t.displayOrder === "number" ? t.displayOrder : 0,
  // issue #3281 S-21 — the add-ons on sale for this ticket; the page's
  // "Add at checkout:" list reads them (the slot is null while extras are off).
  ...(t.buyerExtras !== undefined ? { buyerExtras: t.buyerExtras } : {}),
});

// issue #2209 — THE EYEBROW'S DATE BLOCK, resolved from the event's REAL
// materialised days when it has them (single owner, I-14).
//
// Read through a Partial view of the module for the SAME reason the seam above
// exists: two legacy isolated Jest harnesses replace the WHOLE
// `utils/eventDateDisplay` module with a three-function factory, and tests are
// append-only — a newly exported member is simply `undefined` in them. Those
// harnesses supply exactly the three draft formatters this falls back to, and
// they only ever render single-date fixtures, so the fallback is the pre-#2209
// behaviour verbatim rather than a degraded one. A real bundle always takes the
// real export — it is a static import of a module this file already loads.
const EventDateDisplayCompat = EventDateDisplay as Partial<
  typeof EventDateDisplay
>;
const resolvePublicEventDateDisplay = (
  event: LiveEvent,
  occurrences: readonly PublicEventOccurrence[],
): { dateLine: string; dateSubline: string | null; datesList: string[] } => {
  const resolve = EventDateDisplayCompat.resolvePublicEventDateDisplay;
  if (resolve !== undefined) return resolve(event, occurrences);
  return {
    dateLine: formatDraftDateLine(event),
    dateSubline: formatDraftDateSubline(event),
    datesList: formatDraftDatesList(event),
  };
};

const mapLiveEventToPublicEvent = (
  event: LiveEvent,
  acquisitionState: PublicEventProps["acquisitionState"],
  // issue #2209 — the event's materialised days. A published multi-date event
  // carries NO draft `multiDates` (the public projection strips the authoring
  // block), so without these the eyebrow read "Date TBD / Multi-date (no dates
  // yet)" on the very page an organiser shares. Empty for every single-date
  // page and every RSVP page, which take the unchanged draft branch.
  occurrences: readonly PublicEventOccurrence[],
): PublicEventProps => {
  const coverVideoUnsafe = isLegacyUnsafeEventCoverVideoUrl(
    event.coverMediaUrl,
    event.coverMediaType,
  );
  const safeCoverMediaUrl = coverVideoUnsafe ? null : event.coverMediaUrl;
  const safeCoverMediaType = coverVideoUnsafe ? null : event.coverMediaType;
  const coverCredit = eventCoverProviderCreditLabel({
    provider: coverVideoUnsafe ? null : event.coverMediaProvider,
    credit: coverVideoUnsafe ? null : event.coverMediaCredit,
  });
  // issue #2209 — REAL days win; everything else is byte-identical to the three
  // formatDraft* calls this replaced (the helper returns exactly those when the
  // event is not multi-date, when the organiser's draft entries are present, or
  // when no occurrence has a parseable instant).
  const dateDisplay = resolvePublicEventDateDisplay(event, occurrences);
  return {
    id: event.id,
    name: event.name,
    brandId: event.brandId,
    brandSlug: event.brandSlug,
    eventSlug: event.eventSlug,
    description: event.description,
    dateLine: dateDisplay.dateLine,
    dateSubline: dateDisplay.dateSubline,
    datesList: dateDisplay.datesList,
    status:
      event.status === "cancelled"
        ? "cancelled"
        : event.status === "ended"
          ? "ended"
          : event.status === "scheduled" || event.status === "live"
            ? "published"
            : "published",
    endedAt: event.endedAt ?? null,
    acquisitionState,
    format:
      event.format === "online"
        ? "online"
        : event.format === "hybrid"
          ? "hybrid"
          : "in-person",
    venueName: event.venueName ?? null,
    address: event.address ?? null,
    hideAddressUntilTicket: Boolean(event.hideAddressUntilTicket),
    // ORCH-1162 Bug 2 — thread the venue geo so the shared renderer can draw the
    // "Where you'll be" map (business native preview). null → text-card fallback.
    locationGeo: event.locationGeo ?? null,
    // ORCH-1167 [event-page-canonical] — city-level privacy centroid (merged from
    // pg_public_event_by_slug in detailFromRow). The EventOfferingBody host feeds
    // whichever geo the privacy gate left present (cityGeo when the street is
    // hidden, locationGeo when public). null → text venue card (rule 9).
    cityGeo: event.cityGeo ?? null,
    // #4334 — the Google place id anchors the Google Maps link when present.
    googlePlaceId: event.googlePlaceId ?? null,
    coverHue: event.coverHue,
    coverMediaUrl: safeCoverMediaUrl,
    coverMediaAlt: coverVideoUnsafe ? null : (event.coverMediaAlt ?? null),
    coverMediaType:
      safeCoverMediaType === "image" ||
      safeCoverMediaType === "video" ||
      safeCoverMediaType === "gif"
        ? safeCoverMediaType
        : null,
    coverCredit,
    // issue #868 [cover-gallery] — thread the ADDITIONAL image/GIF items to the
    // shared renderer (ParallaxCoverShell pager + CoverGalleryRow). [] = single
    // cover (byte-identical). Independent of the cover fields above.
    coverGallery: event.coverGallery ?? [],
    tickets: event.tickets.map(mapTicket),
    // issue #1014 — NULL passthrough, no fabricated GBP: a published
    // NULL-currency event is free-only by schema (paid tickets always carry a
    // currency), so every price render takes the "Free" branch downstream.
    currency: event.currency ?? null,
    // ORCH-1157 [rsvp-public-redesign] — surface canonical party types (ORCH-0824)
    // for the Direction-C RSVP vibe chips. LiveEvent already carries these from
    // the view mapper; default `[]` for legacy persisted rows (rule 9 — no fake).
    partyTypes: event.partyTypes ?? [],
    vibeTags: event.vibeTags ?? [],
    // ORCH-1167 [event-page-canonical] — music-genre pills (third pills group).
    musicGenres: event.musicGenres ?? [],
    themeOverrides: event.themeOverrides ?? null,
  };
};

const mapBrandToPublicBrand = (
  brand: Brand | null,
): PublicBrandProps | null => {
  if (brand === null) return null;
  return {
    id: brand.id,
    slug: brand.slug,
    displayName: brand.displayName ?? "Brand",
    photo: brand.photo,
    theme: brand.theme ?? null,
  };
};

// issue #2468 — this used to BUILD the URL: it percent-encoded the venue text
// into the Apple / Android / Google search forms, i.e. a FREE-TEXT query the
// provider re-geocoded, which landed a Lagos event on a London street. The
// renderer now hands us the coordinate it already holds and `openMapsTarget`
// anchors the link on it. The text forms survive only inside the one builder,
// as the fallback for an event we hold no pin for.
const openMapsForTarget = (target: MapsOpenTarget, app?: MapsAppId): void => {
  // issue #2508 — `app` is the map app the buyer picked in the shared chooser;
  // undefined means nothing was asked and this is the exact #2468 path.
  // #3187 P2-1 — a share recipient's directions tap (no-op off a shared link).
  recordShareDestination("directions");
  openMapsTarget(target, { app });
};

// issue #2508 — the copy-address host effect, beside the maps one. The shared
// renderer owns the BUTTON; writing the clipboard is the app's job. The text it
// receives has already cleared the SAME privacy gate as the maps link
// (`selectVenueMapsTarget`), so a hide-address-until-ticket offering never
// reaches here — it renders no copy button at all.
const copyAddressForTarget = (text: string): Promise<void> =>
  copyAddressText(text);

// issue #2101 A7.3 item 21 — the empty-slug case must never THROW out of a
// handler or a render. `eventPublicUrl` -> `requireSegment` raises
// `PublicUrlError` on an empty segment, and this value is read during render
// (the web <Head> canonical/og tags and the ShareModal url), so an event whose
// brand/event slug is empty crashed the whole page before it could reach any
// checkout entry. Falling back to the empty string keeps the page rendering:
// the canonical/og tags and the share sheet simply carry no URL, which is the
// honest representation of "this offering has no public address yet" and never
// a fabricated one (Constitution #9).
const canonicalUrl = (event: LiveEvent): string => {
  try {
    return eventPublicUrl({
      brandSlug: event.brandSlug,
      eventSlug: event.eventSlug,
    });
  } catch {
    return "";
  }
};

function ctaUnavailableLabel(cta: CtaState): string {
  return cta.kind === "unavailable" ? cta.title : "Booking unavailable";
}

// ORCH-1167-R2 (change 6) — clearance under the scroll content so the last section
// clears the persistent floating Get-tickets bar: the bar's own height (~56) + its
// 24px bottom offset + a small breathing gap. The device safe-area bottom is added
// on top by the caller.
const FLOATING_BAR_CLEARANCE = 96;

// issue #2135 — stable empty reference so a single-date page (query disabled →
// `data` undefined) never produces a new array identity per render.
const NO_OCCURRENCES: readonly PublicEventOccurrence[] = [];

const useBuyerWebOnline = (): boolean => {
  const [online, setOnline] = useState(
    () => Platform.OS !== "web" || globalThis.navigator?.onLine !== false,
  );
  useEffect(() => {
    if (Platform.OS !== "web") return undefined;
    const markOnline = (): void => setOnline(true);
    const markOffline = (): void => setOnline(false);
    globalThis.addEventListener?.("online", markOnline);
    globalThis.addEventListener?.("offline", markOffline);
    return () => {
      globalThis.removeEventListener?.("online", markOnline);
      globalThis.removeEventListener?.("offline", markOffline);
    };
  }, []);
  return online;
};
// issue #2160 — stable empty reference for the chosen-day SET, so a single-date
// page never produces a new array identity per render.
const NO_SELECTION: readonly string[] = [];

export const PublicEventPage: React.FC<PublicEventPageAdapterProps> = ({
  event,
  brand,
  terminalSource,
  bookable = true,
  occurrences = NO_OCCURRENCES,
  multiDatePricingMode = "per_day",
  allDaysPass = false,
  onRetryOccurrences,
  refundPolicyState = UNKNOWN_REFUND_POLICY_STATE,
  bundleHideRemainingCount = null,
  inviteToken = null,
  onInviteRefusal,
}) => {
  const router = useRouter();
  // ORCH-1295 [chip-in-post-payment-polish] — BUG 1: the chip-in web return lands
  // here as `?contribution=paid` (or `=cancel`). Read it to show a gift-framed
  // return banner (the shared chip-in panel mounts are gated on a live RSVP status
  // that a fresh page load no longer has, so the confirmation must live here).
  const routeParams = useLocalSearchParams<{
    contribution?: string | string[];
  }>();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const userBrands = useBrandList();
  const { isDesktop } = useResponsiveLayout();
  const online = useBuyerWebOnline();
  // #3682 Wave 2.3 — Presented-by Follow on buyer-web event / RSVP pages.
  const brandFollow = useBrandFollow(user?.id ?? null, brand?.id ?? null);
  const followerCountQuery = useBrandFollowerCount(brand?.id ?? null);
  const [followUnfollowOpen, setFollowUnfollowOpen] = useState(false);
  const [followSignInOpen, setFollowSignInOpen] = useState(false);
  const [followByEmailOpen, setFollowByEmailOpen] = useState(false);
  const [followEmailPending, setFollowEmailPending] = useState(false);

  // ORCH-1291 [rsvp-chip-in] — the last-submitted guest contact, captured at RSVP
  // so an anon web chip-in can supply guestEmail to rsvp-contribution-create.
  // #4764 — the existing Explorer hand-off, for a submit refused with
  // rsvp_invite_sign_in_required (declared below; read when a submit fails).
  const openRsvpClaimRef = useRef<((shortUrl: string | null) => void) | null>(null);
  const lastRsvpContactRef = useRef<{ name: string; email: string } | null>(
    null,
  );
  const chipInIdempotencyRef = useRef<string | null>(null);

  const [shareModalVisible, setShareModalVisible] = useState<boolean>(false);
  const [toast, setToast] = useState<{
    visible: boolean;
    message: string;
    preservePageFocus: boolean;
  }>({
    visible: false,
    message: "",
    preservePageFocus: false,
  });
  const [waitlistTicketId, setWaitlistTicketId] = useState<string | null>(null);
  // ORCH-1138 — cover-video sound state (default muted). The chrome Mute button
  // toggles EventCoverMedia's muted state via this.
  const [muted, setMuted] = useState<boolean>(true);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  // ORCH-1167 [event-page-canonical] — the inline ticket-box per-tier quantities
  // (REPLACES the ORCH-1138 single-select radiogroup). The shared EventOfferingBody
  // reads/writes this; in-box Proceed + the floating bar carry it into the cart
  // (pre-populated, editable) at the checkout cart step (i). Empty → nothing picked.
  const [ticketQuantities, setTicketQuantities] = useState<
    Record<string, number>
  >({});
  // issue #3281 — the add-ons picked under each chosen ticket. They ride the
  // same checkout link as the quantities (`addOns=`), so checkout opens with
  // the whole cart; checkout fits them again and the server prices them.
  const [addOnPicks, setAddOnPicks] = useState<PageAddOnPicks>({});
  // issue #2135 [multi-date public day picker] — the guest's chosen occurrence
  // (event_dates.id), and whether they have already tried to check out without
  // choosing one (which turns the inline chooser's silent block into an explicit
  // prompt). Both stay inert for the whole life of a single-date page.
  // issue #2160 — a SET. A guest attending both days of an exhibition makes ONE
  // reservation covering both. Empty until they choose: the default is never a
  // day, because an explicit choice is exactly what #2135 established.
  const [selectedOccurrenceIds, setSelectedOccurrenceIds] =
    useState<readonly string[]>(NO_SELECTION);
  const [dayChoiceMissing, setDayChoiceMissing] = useState<boolean>(false);
  const [occurrencesStale, setOccurrencesStale] = useState<boolean>(false);
  const eventIdentityRef = useRef(event.id);
  // issue #2160 / #2161 — the occurrences are a PROP now. `handleOccurrencesResolved`
  // and the reported-up state are gone: the days ride the event payload, so
  // there is no second query to resolve, no second cache key to go stale, and
  // no window in which the page has an event but not its schedule.

  // ORCH-1339 — cross-entity social proof for this page's event (anon-safe
  // server RPC; ungated — buyer routes never gate on auth, ORCH-1004). The
  // ticketed branch feeds the shared body's momentum unit; error/missing →
  // data stays undefined → the unit is omitted (page renders as today).
  const socialProofQuery = useQuery({
    queryKey: socialProofKeys.summary(event.id),
    enabled: event.id.length > 0,
    staleTime: 60_000,
    queryFn: () => fetchSocialProof(event.id),
  });

  // ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate
  // (DESIGN §3). `onSeeWhosGoing` is wired ONLY under Platform.OS === 'web'
  // (SPEC §4.4.1): on the business NATIVE apps the prop is simply not passed →
  // the package renders the inert cluster (DESIGN §1.5, no dead tap). ONE gate
  // mount serves BOTH branches (the same element is included in each return).
  const [gateVisible, setGateVisible] = useState<boolean>(false);
  const gateEntity = useMemo<GuestFunnelEntity>(
    () => ({
      entityType: event.event_type === "rsvp" ? "rsvp" : "event",
      brandSlug: event.brandSlug,
      entitySlug: event.eventSlug,
    }),
    [event.event_type, event.brandSlug, event.eventSlug],
  );
  const gateVariant: "phone_panel" | "desktop_qr" = isDesktop
    ? "desktop_qr"
    : "phone_panel";
  const handleSeeWhosGoingWeb = useCallback((): void => {
    // §4.4.3 (a) — fired on the affordance tap, BEFORE the gate opens.
    captureWeb("see_whos_going_clicked", {
      entity_type: gateEntity.entityType,
      event_id: event.id,
      variant: gateVariant,
    });
    setGateVisible(true);
  }, [gateEntity.entityType, event.id, gateVariant]);
  const viewerRole: ViewerRole = useMemo(() => {
    if (user === null) return "anonymous";
    const owns = userBrands.some((b) => b.id === event.brandId);
    return owns ? "organizer" : "anonymous";
  }, [user, userBrands, event.brandId]);

  const resolvedAcquisitionState = useMemo(
    () =>
      resolveEventAcquisitionState(
        {
          operatorStatus:
            event.status === "cancelled"
              ? "cancelled"
              : event.status === "ended"
                ? "ended"
                : event.status === "live"
                  ? "live"
                  : "scheduled",
          operatorEndedAtUtc: null,
          ...(terminalSource === undefined
            ? { masterEndAtUtc: event.masterEndAtUtc ?? null }
            : { terminalSource }),
        },
        nowMs,
      ),
    [event.masterEndAtUtc, event.status, nowMs, terminalSource],
  );
  const [serverAcquisitionOverride, setServerAcquisitionOverride] = useState<
    "ended" | "unavailable" | null
  >(null);
  const acquisitionState = useMemo(
    () =>
      serverAcquisitionOverride === "ended"
        ? ({ kind: "ended", reason: "master_end" } as const)
        : serverAcquisitionOverride === "unavailable"
          ? ({ kind: "unavailable", reason: "master_end_invalid" } as const)
          : resolvedAcquisitionState,
    [resolvedAcquisitionState, serverAcquisitionOverride],
  );
  const isRsvp = event.event_type === "rsvp";
  const rsvpBrandFormQuery = useQuery({
    queryKey: publicRsvpFormKeys.forEvent(event.id),
    enabled: isRsvp,
    staleTime: 30_000,
    queryFn: () => fetchPublicRsvpBrandForm(event.id),
  });
  // #4541 R1.3: the read is questions on the page, or an "After they RSVP" notice.
  const rsvpBrandFormRead = rsvpBrandFormQuery.data ?? null;
  const rsvpBrandFormPage =
    rsvpBrandFormRead !== null && rsvpBrandFormRead.mode !== "after_purchase"
      ? rsvpBrandFormRead
      : null;
  const rsvpAfterRsvpNotice =
    rsvpBrandFormRead !== null && rsvpBrandFormRead.mode === "after_purchase"
      ? rsvpBrandFormRead.notice
      : null;
  // #4541 R1.3: the guest's own form link, returned with a current RSVP.
  const [rsvpFormHandoff, setRsvpFormHandoff] = useState<
    { formId: string; token: string } | null
  >(null);
  // #5022 — how many people an approved Going covers; null for any other reply.
  const [rsvpGoingPeople, setRsvpGoingPeople] = useState<number | null>(null);
  const refetchRsvpBrandForm = rsvpBrandFormQuery.refetch;
  const [rsvpFormAnswers, setRsvpFormAnswers] = useState<RsvpBrandFormAnswers>({});
  const rsvpFormSeenRef = useRef<string | null>(null);
  useEffect(() => {
    // A different form resets the answers; a new version of the same form
    // (the host edited it mid-typing) keeps the answers whose question remains.
    const seen = rsvpFormSeenRef.current;
    rsvpFormSeenRef.current = rsvpBrandFormPage?.formId ?? null;
    setRsvpFormAnswers((prev) =>
      rsvpBrandFormPage === null || seen !== rsvpBrandFormPage.formId
        ? Object.keys(prev).length === 0
          ? prev
          : {}
        : carryOverRsvpAnswers(prev, rsvpBrandFormPage),
    );
  }, [rsvpBrandFormPage?.formId, rsvpBrandFormPage?.versionId]);
  // `undefined` while the read failed: no capability marker goes to the server,
  // so it completes the RSVP as "to answer". `null` = read ok, no form.
  const rsvpFormReadFailed =
    rsvpBrandFormQuery.isError && rsvpBrandFormQuery.data === undefined;
  const rsvpFormReadPending = isRsvp && rsvpBrandFormQuery.isPending;
  const rsvpFormMissing = useMemo(
    () => rsvpFormMissingRequiredIds(rsvpBrandFormPage, rsvpFormAnswers),
    [rsvpBrandFormPage, rsvpFormAnswers],
  );
  const rsvpBrandFormPayload = useMemo(
    () => rsvpFormReadFailed
      ? undefined
      : rsvpBrandFormPage === null
        ? null
        : {
            formId: rsvpBrandFormPage.formId,
            versionId: rsvpBrandFormPage.versionId,
            answers: rsvpFormAnswers,
          },
    [rsvpFormReadFailed, rsvpBrandFormPage, rsvpFormAnswers],
  );
  const engagementScope = useMemo<OfferingEngagementScope>(
    () => ({ brandId: event.brandId, entityType: "event", entityId: event.id }),
    [event.brandId, event.id],
  );
  useEffect(() => {
    void captureOfferingPageView(engagementScope);
  }, [engagementScope]);
  const handleOpenMaps = useCallback(
    (target: MapsOpenTarget, app?: MapsAppId): void => {
      // issue #4037 — count the host's directions CTA, then the unchanged
      // #2468 / #2508 / #3187 forwarder opens the maps app.
      void captureOfferingCta(engagementScope, "directions");
      openMapsForTarget(target, app);
    },
    [engagementScope],
  );
  // ── issue #2135 [multi-date public day picker] ────────────────────────────
  //
  // `whenMode === "multi_date"` IS the `events.is_multi_date` signal on this
  // surface: publicEventsService.asWhenMode maps the view's `is_multi_date`
  // column onto it. RSVP is excluded deliberately — #2131 was closed "not
  // planned" and the RSVP wizard keeps its single-date lock.
  //
  // Everything below is gated on this ONE boolean. A single-date event leaves
  // the query disabled (no network), the occurrence list at the shared empty
  // reference, the strip unrendered and the picker unmounted — the page is
  // byte-identical to before this change.
  const isMultiDate = !isRsvp && event.whenMode === "multi_date";
  // A multi-date event whose occurrences have not loaded (or that materialised
  // only one row) offers NO choice — the guest is never blocked behind an empty
  // picker, and the CTA behaves exactly as it does today.
  // issue #3281 — counts cancelled rows on purpose. A multi-date checkout
  // always requires a chosen day (`issue_3313_event_day_choice`), so a
  // two-date event with one cancelled must still carry the remaining date's id.
  const hasOccurrenceChoice = isMultiDate && occurrences.length > 1;
  // issue #3281 (one-day-left events) — a per-day multi-date event with exactly
  // one live date sells that date like a one-day event: it is chosen for the
  // guest, there is no day box and the multiplier is 1. Its id still rides to
  // checkout (a multi-date checkout always requires a chosen day).
  const soleLiveDateId =
    isMultiDate && !(allDaysPass === true || multiDatePricingMode === "all_days")
      ? soleLiveOccurrenceId(occurrences)
      : null;
  const dayIds = useMemo<readonly string[]>(
    () => (soleLiveDateId !== null ? [soleLiveDateId] : selectedOccurrenceIds),
    [soleLiveDateId, selectedOccurrenceIds],
  );
  useEffect(() => {
    if (eventIdentityRef.current === event.id) return;
    eventIdentityRef.current = event.id;
    setSelectedOccurrenceIds(NO_SELECTION);
    setDayChoiceMissing(false);
    setOccurrencesStale(false);
    setTicketQuantities({});
  }, [event.id, occurrences]);

  useEffect(() => {
    // issue #3281 — a date the host cancelled leaves the guest's day set like
    // a removed one (checkout refuses it with occurrence_not_available).
    const nextIds = occurrences
      .filter((row) => row.cancelled !== true)
      .map((row) => row.id);
    setSelectedOccurrenceIds((selected) => {
      const valid = selected.filter((id) => nextIds.includes(id));
      if (
        valid.length !== selected.length &&
        eventIdentityRef.current === event.id
      ) {
        setOccurrencesStale(true);
      }
      return valid.length === selected.length ? selected : valid;
    });
  }, [event.id, occurrences]);
  // issue #2135 — recording the guest's pick. Clears the "you must choose"
  // prompt the moment they do.
  const handleOccurrenceToggle = useCallback(
    (eventDateId: string): void => {
      setSelectedOccurrenceIds((prev) => {
        const toggled = prev.includes(eventDateId)
          ? prev.filter((id) => id !== eventDateId)
          : [...prev, eventDateId];
        // issue #3281 — a cancelled date can never join the day set.
        const next = occurrences
          .filter((row) => row.cancelled !== true)
          .map((row) => row.id)
          .filter((id) => toggled.includes(id));
        // Clear the "you must choose" prompt only when the result is non-empty —
        // deselecting the last day puts the guest back where they started.
        if (next.length > 0) setDayChoiceMissing(false);
        return next;
      });
    },
    [occurrences],
  );
  // The third `checkoutPublicPathWithSeed` argument. NULL on every single-date
  // page (and on a multi-date page that offers no real choice), which makes the
  // helper emit the byte-identical path it emitted before issue #2135.
  const chosenOccurrenceParams =
    soleLiveDateId !== null
      ? dayIds
      : hasOccurrenceChoice
        ? selectedOccurrenceIds
        : null;
  // issue #3281 — the page's add-ons slot: pick under a chosen ticket, with
  // the chosen days limiting date-only add-ons (as the cart does).
  const ticketValidDates = useMemo(() => {
    const map: Record<string, readonly string[] | null> = {};
    for (const t of event.tickets) map[t.id] = t.validOccurrenceIds ?? null;
    return map;
  }, [event.tickets]);
  const pageAddOnsSlot = useMemo(
    () =>
      publicAddOnsPickSlot({
        picks: addOnPicks,
        onPick: (ticketId, next) =>
          setAddOnPicks((prev) => {
            if (prev[ticketId] === next) return prev;
            const out: Record<string, PageAddOnPicks[string]> = { ...prev };
            if (next === undefined || next.length === 0) delete out[ticketId];
            else out[ticketId] = next;
            return out;
          }),
        lineDatesOf: (ticketId) => {
          const chosen = chosenOccurrenceParams ?? [];
          const valid = ticketValidDates[ticketId] ?? null;
          return valid === null ? chosen : chosen.filter((id) => valid.includes(id));
        },
      }),
    [addOnPicks, chosenOccurrenceParams, ticketValidDates],
  );
  // issue #2160 §7 — does this event carry a priced ticket? Drives whether the
  // chooser qualifies the price ("per day" / "for all days"); a free event has
  // nothing to qualify.
  const eventHasPaidTicket = useMemo(
    () => event.tickets.some((t) => (t.priceGbp ?? 0) > 0),
    [event.tickets],
  );
  // issue #2160 §7(a) — the price qualifier that rides the ticket row itself,
  // so the multiplier is visible on the same line as the number it multiplies.
  // NULL on every single-date event and every free event (nothing to qualify),
  // which keeps the shared package's rendered tree byte-identical there.
  const ticketPricingNote =
    hasOccurrenceChoice && soleLiveDateId === null && eventHasPaidTicket
      ? multiDatePricingMode === "all_days"
        ? "for all days"
        : "per day"
      : null;
  const onSeeWhosGoingProp =
    Platform.OS === "web" ? handleSeeWhosGoingWeb : undefined;
  useEffect(() => {
    const refresh = (): void => setNowMs(Date.now());
    const delay = nextEventAcquisitionBoundaryDelayMs(
      [
        {
          operatorStatus:
            event.status === "cancelled"
              ? "cancelled"
              : event.status === "ended"
                ? "ended"
                : event.status === "live"
                  ? "live"
                  : "scheduled",
          operatorEndedAtUtc: null,
          ...(terminalSource === undefined
            ? { masterEndAtUtc: event.masterEndAtUtc ?? null }
            : { terminalSource }),
        },
      ],
      nowMs,
    );
    // issue #3281 — a tier's sale opening or closing changes the bar and its
    // card, so the page also wakes at the next one.
    const saleDelay = nextTicketSaleBoundaryDelayMs(event.tickets, nowMs);
    const wake =
      delay === null ? saleDelay : saleDelay === null ? delay : Math.min(delay, saleDelay);
    const timer = wake === null ? null : setTimeout(refresh, wake);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    const onVisibility = (): void => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      )
        refresh();
    };
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer !== null) clearTimeout(timer);
      subscription.remove();
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [event.masterEndAtUtc, event.status, event.tickets, nowMs, terminalSource]);
  // issue #3314 — this page is served from the public event bundle, which does
  // not carry the organiser's settings, so `event.hideRemainingCount` is only a
  // real answer when it is `true`; its `false` is the reader's fallback. The
  // social-proof read carries the server's value. Until it allows the count, no
  // count renders (pill, ticket box, desktop sticky panel). This is the shared
  // `resolveHideRemainingCount` rule with the organiser setting unknown unless
  // true — inlined because this adapter's close-button harness pins its imports.
  //
  // Follow-up (migration 20270704003314): the bundle now carries the setting
  // itself, for public AND unlisted events, so its answer comes first and needs
  // no second read. Any source saying "hide" still wins; social proof is only
  // the fallback for a payload from before the migration.
  const hideRemainingCount =
    event.hideRemainingCount === true ||
    bundleHideRemainingCount === true ||
    socialProofQuery.data?.hideRemainingCount === true ||
    (bundleHideRemainingCount !== false &&
      socialProofQuery.data?.hideRemainingCount !== false);
  // issue #3281 — every date still to come was cancelled: nothing is on sale.
  const noDatesOnSale = isMultiDate && noDateOnSale(occurrences, nowMs);
  const publicEvent = useMemo(
    () => {
      const mapped = mapLiveEventToPublicEvent(event, acquisitionState, occurrences);
      const withDays: PublicEventProps = {
        ...mapped,
        hideRemainingCount,
        // issue #3281 — each listed ticket read against the guest's chosen days.
        tickets: mapped.tickets.map((ticket, index) => ({
          ...ticket,
          ...ticketDayView(
            event.tickets[index]?.validOccurrenceIds,
            occurrences,
            dayIds,
            multiDatePricingMode === "per_day" && dayIds.length > 0,
            event.timezone,
          ),
        })),
      };
      // issue #3281 — with no date on sale, tickets read sold out (the same
      // state Explorer shows) rather than sending the guest on to choose a
      // day that doesn't exist.
      return noDatesOnSale
        ? { ...withDays, tickets: ticketsWithNoDateOnSale(withDays.tickets, occurrences, nowMs) }
        : withDays;
    },
    [
      acquisitionState,
      event,
      hideRemainingCount,
      multiDatePricingMode,
      noDatesOnSale,
      nowMs,
      occurrences,
      dayIds,
    ],
  );
  const publicBrand = useMemo(() => mapBrandToPublicBrand(brand), [brand]);
  const resolvedTheme = useMemo(
    () =>
      resolveTheme(
        publicBrand?.theme ?? null,
        publicEvent.themeOverrides ?? null,
      ),
    [publicBrand?.theme, publicEvent.themeOverrides],
  );
  // ORCH-1138 — palette + surface + bold fonts (mirror the trip route). The bold
  // family is required or native bold no-ops (a loaded custom font ignores
  // fontWeight); load BOTH the base + bold families on demand.
  const palette = useMemo(
    () => createThemePalette(resolvedTheme),
    [resolvedTheme],
  );
  const boldFamily = boldFontFamily(resolvedTheme);
  const boldFace = themeFontFace(boldFamily);
  // #4111 D6 — "Message" on the organiser row, with this event already picked.
  const messageTarget = useMemo(
    () =>
      brand === null || brand === undefined
        ? null
        : {
            id: brand.id,
            name: brand.displayName,
            slug: brand.slug,
            theme: resolvedTheme,
            countryIso: brand.countryCode ?? null,
          },
    [brand, resolvedTheme],
  );
  const eventIsPast = event.status === "ended" || event.status === "cancelled";
  const messageOffering = useMemo(
    () => ({
      id: event.id,
      title: event.name,
      kind: event.event_type === "rsvp" ? ("rsvp" as const) : ("event" as const),
      startsAt: event.masterStartAtUtc ?? null,
      when: eventIsPast ? ("past" as const) : ("upcoming" as const),
    }),
    [event.event_type, event.id, event.masterStartAtUtc, event.name, eventIsPast],
  );
  const messageOfferings = useMemo(() => [messageOffering], [messageOffering]);
  const brandMessage = useBrandMessage({
    brand: messageTarget,
    viewer: { userId: user?.id ?? null, name: viewerNameFromUser(user) },
    entry: "offering",
    offerings: messageOfferings,
    resumePath: `/e/${event.brandSlug}/${event.eventSlug}`,
  });
  useThemeFont(resolvedTheme.fontFamilyValue);
  useThemeFont(boldFamily);

  // ORCH-1167 [event-page-canonical] — the server-proxied static map URL for the
  // "Where you'll be" section. PRIVACY: the RPC already enforces the gate server-
  // side (locationGeo null + cityGeo set when the street is hidden), so the host
  // simply feeds whichever geo is present — exact pin when public, city-level
  // centroid when hidden. null on no geo → text venue card (rule 9). Online events
  // never render a map (the body shows the "Online" card).
  const staticMapUrl = useMemo<string | null>(() => {
    if (publicEvent.format === "online") return null;
    const geo = publicEvent.locationGeo ?? publicEvent.cityGeo ?? null;
    if (geo === null) return null;
    return buildStaticMapUrl({
      lat: geo.lat,
      lng: geo.lng,
      accentHex: palette.accent,
      // city-level when only cityGeo present (no exact pin leak); zoomed when exact.
      zoom:
        publicEvent.locationGeo !== null &&
        publicEvent.locationGeo !== undefined
          ? 14
          : 11,
      height: 180,
    });
  }, [
    publicEvent.format,
    publicEvent.locationGeo,
    publicEvent.cityGeo,
    palette.accent,
  ]);

  // ORCH-1167-R2 (change 4) — the floating Get-tickets bar is now PERSISTENT on
  // phone/native: it stays pinned/visible the whole scroll (Seth-directed; it was
  // regressing — anchored to the BODY TOP it vanished right after the cover). Both
  // the floating bar AND the in-box Proceed coexist (Seth-directed). The bar
  // reflects the live Σ-all-in total + taps through to the SAME cart step (i).
  // `onScroll`/`onScrollViewLayout` are still forwarded to the shell (parallax),
  // and `onDockLayout` still measures the box (kept for parity), but visibility no
  // longer hides on dock — the bar is always shown (phone) / hidden (desktop).
  const handleDockLayout = useCallback((_e: LayoutChangeEvent): void => {
    // No-op for visibility now (the bar is persistent); retained so the body's
    // onTicketBoxLayout has a sink and future float→dock can re-enable cleanly.
  }, []);
  const handleScroll = useCallback(
    (_e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      // Forwarded to the shell for parallax; no visibility math.
    },
    [],
  );
  const handleScrollLayout = useCallback((_e: LayoutChangeEvent): void => {
    // Forwarded to the shell; no visibility math.
  }, []);
  const floatingPillVisible = true;

  const waitlistTicket = useMemo(
    () =>
      publicEvent.tickets.find((ticket) => ticket.id === waitlistTicketId) ??
      null,
    [publicEvent.tickets, waitlistTicketId],
  );

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message, preservePageFocus: false });
  }, []);

  const dismissToast = useCallback((): void => {
    setToast((prev) => ({ ...prev, visible: false }));
  }, []);

  // #3682 A — Presented-by Follow sibling (C7: Following opens menu, not unfollow).
  const presentedByFollowButton =
    brand !== null && brand !== undefined ? (
      <React.Suspense fallback={null}>
        <FollowButton
          brandName={brand.displayName}
          palette={palette}
          isFollowing={brandFollow.isFollowing}
          followPending={brandFollow.isPending || followEmailPending}
          state={
            followEmailPending && !brandFollow.isFollowing
              ? "pending"
              : undefined
          }
          size="lg"
          onPress={() => {
            if (!user?.id) {
              if (Platform.OS === "web") {
                setFollowByEmailOpen(true);
                return;
              }
              setFollowSignInOpen(true);
              return;
            }
            if (brandFollow.isFollowing) {
              setFollowUnfollowOpen(true);
              return;
            }
            void brandFollow.follow().catch(() => {
              showToast("Couldn't follow. Try again.");
            });
          }}
          testID="public-event-presented-by-follow"
        />
      </React.Suspense>
    ) : undefined;
  // #4111 — Follow and Message share the organiser row's slot.
  const presentedByFollow =
    presentedByFollowButton === undefined || brand === null || brand === undefined ? undefined : (
      <>
      <PresentedByActions
        follow={presentedByFollowButton}
        brandName={brand.displayName}
        palette={palette}
        onMessage={
          brandMessage.available
            ? () =>
                brandMessage.open({
                  contextKind: "offering",
                  contextId: messageOffering.id,
                  offering: messageOffering,
                })
            : undefined
        }
        testID="public-event-presented-by-message"
      />
      {/* #5022 — only when this event counts toward the host's loyalty card. */}
      <React.Suspense fallback={null}>
        <BuyerLoyaltyLine
          brandId={brand.id}
          eventId={event.id}
          colors={palette}
        />
      </React.Suspense>
      </>
    );

  // issue #3281 — unticking a listed ticket's last day takes it out of the cart,
  // visibly and reversibly. Any other day change ends the notice.
  const [dayNotice, setDayNotice] = useState<{
    message: string;
    quantities: Record<string, number>;
    after: Record<string, number>;
    days: readonly string[];
  } | null>(null);
  const previousDaysRef = useRef<readonly string[]>(selectedOccurrenceIds);
  useEffect(() => {
    const previousDays = previousDaysRef.current;
    const daysChanged = previousDays !== selectedOccurrenceIds;
    previousDaysRef.current = selectedOccurrenceIds;
    const removed = publicEvent.tickets.filter(
      (ticket) => ticket.offChosenDays === true && (ticketQuantities[ticket.id] ?? 0) > 0,
    );
    if (removed.length === 0) {
      if (daysChanged) setDayNotice(null);
      return;
    }
    const after = {
      ...ticketQuantities,
      ...Object.fromEntries(removed.map((ticket) => [ticket.id, 0])),
    };
    // A ticket's list can change under the guest. Undo is only for date edits.
    if (!daysChanged) {
      setTicketQuantities(after);
      return;
    }
    setDayNotice({
      message: removedTicketsNotice(
        removed.map((ticket) => ({
          name: ticket.name,
          quantity: ticketQuantities[ticket.id] ?? 0,
          dayLabel: ticket.dayScopeLabel ?? null,
        })),
      ),
      quantities: ticketQuantities,
      after,
      days: previousDays,
    });
    setTicketQuantities(after);
  }, [publicEvent.tickets, selectedOccurrenceIds, ticketQuantities]);
  // Any later quantity change ends the notice, so Undo can't overwrite it.
  useEffect(() => {
    if (dayNotice !== null && ticketQuantities !== dayNotice.after) {
      setDayNotice(null);
    }
  }, [dayNotice, ticketQuantities]);
  const undoDayRemoval = useCallback((): void => {
    if (dayNotice === null) return;
    previousDaysRef.current = dayNotice.days;
    setSelectedOccurrenceIds(dayNotice.days);
    setTicketQuantities(dayNotice.quantities);
    setDayNotice(null);
  }, [dayNotice]);

  // ORCH-1138 — the page-level variant (cancelled / password-gate keep the shared
  // renderer's dedicated LEGACY render; everything else gets the FOUNDATION page).
  const pageVariant: OfferingVariant = useMemo(
    () => computeOfferingVariant(publicEvent, false),
    [publicEvent],
  );

  // ORCH-1167 — the page-level buy-state (resolveOfferingCta — one owner), now
  // computed over ALL visible tickets (the inline box owns per-tier selection).
  // Drives the state banner only; the inline box + floating bar resolve their own
  // CTA from the shared EventOfferingBody/Bar (same single owner, same payload).
  const offeringCta = useMemo(
    () =>
      resolveOfferingCta({
        variant: computeOfferingVariant(publicEvent, false),
        bookable,
        tickets: publicEvent.tickets.filter((t) => t.visibility !== "hidden"),
        currency: publicEvent.currency,
      }),
    [publicEvent, bookable],
  );

  // ── issue #2101 [named-buyer checkout] — the ONE derived action-state lever.
  //
  // `purchaseBlockedByAccess` is true when and only when the resolved access
  // state is `restricted`, `loading` or `error`, and false in `unrestricted`,
  // `allowed` and `sign_in_required`. It is scoped to CHECKOUT ELIGIBILITY
  // ONLY: it is forced false unless the page-owned `offeringCta.kind` is a
  // value-moving purchase entry (`buy` or `free`), so joining a waitlist —
  // which moves no money and is not checkout — is never fenced.
  //
  // It is passed as the EXISTING public `submitting` prop to the three
  // foundation renderers this page already owns. `submitting` is the sole
  // producer of `disabled` + `accessibilityState.disabled` on both purchase
  // controls once the offering-native `tappable` conjunct holds, and neither
  // control emits `accessibilityState.busy`, so the rendered statement is a
  // truthful "this button is disabled". `bookable` and `hideTicketBox` are
  // FORBIDDEN levers: `bookable === false` would mislabel a restricted sale as
  // the paid-supply message and `hideTicketBox` would remove the public price
  // presentation the SPEC preserves.
  const routeAccess = usePublicTicketCheckoutRouteAccess(event.id);
  const isPurchaseEntryKind =
    offeringCta.kind === "buy" || offeringCta.kind === "free";
  const purchaseBlockedByAccess = isPurchaseEntryKind && routeAccess.blocked;
  const purchaseNeedsSignIn = isPurchaseEntryKind && routeAccess.requiresSignIn;
  const requiresMultiDatePurchase =
    isMultiDate &&
    isPurchaseEntryKind &&
    bookable &&
    acquisitionState.kind === "current";
  const treatAsAllDaysPass =
    allDaysPass === true || multiDatePricingMode === "all_days";
  const dayChooserState: "ready" | "error" | "offline" | "stale" = !online
    ? "offline"
    : occurrencesStale
      ? "stale"
      : treatAsAllDaysPass
        ? occurrences.length === 0
          ? "error"
          : "ready"
        : soleLiveDateId !== null
          ? "ready"
          : occurrences.length <= 1
            ? "error"
            : "ready";
  const multiDatePurchaseReady =
    !requiresMultiDatePurchase ||
    (dayChooserState === "ready" &&
      (treatAsAllDaysPass || dayIds.length > 0));
  const selectedDayMultiplier =
    requiresMultiDatePurchase && multiDatePricingMode === "per_day"
      ? dayIds.length
      : 1;
  const dayBlockedLabel =
    dayChooserState === "ready"
      ? "Pick at least one day above"
      : dayChooserState === "offline"
        ? "Reconnect to continue"
        : "Refresh days above";

  const revealDayChooser = useCallback((): void => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const firstRow =
      occurrences.find((row) => row.cancelled !== true) ?? occurrences[0];
    const target = document.getElementById(
      dayChooserState !== "ready" || firstRow === undefined
        ? "issue-2399-day-section"
        : `issue-2160-day-row-${firstRow.id}`,
    );
    if (target === null) return;
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    target.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "center",
    });
    target.focus?.({ preventScroll: true });
  }, [dayChooserState, occurrences]);

  const blockForDayTruth = useCallback((): boolean => {
    // issue #3281 — the buy controls are already disabled (Sold out); a
    // programmatic or legacy invocation must not reach checkout either.
    if (noDatesOnSale) return true;
    if (multiDatePurchaseReady) return false;
    if (dayChooserState === "ready") setDayChoiceMissing(true);
    setToast({
      visible: true,
      message:
        dayChooserState === "offline"
          ? "You’re offline. Reconnect to continue."
          : dayChooserState === "stale"
            ? "Those dates just changed. Refresh and choose again."
            : dayChooserState === "error"
              ? "We couldn’t load the event days."
              : "Choose at least one day you're attending.",
      preservePageFocus: Platform.OS === "web",
    });
    if (Platform.OS !== "web") revealDayChooser();
    return true;
  }, [dayChooserState, multiDatePurchaseReady, noDatesOnSale, revealDayChooser]);

  // The canonical post-sign-in return target, built ONLY with the canonical
  // path helper — never `eventPublicUrl`, `canonicalUrl(event)`,
  // `window.location`, an absolute origin, a raw route param, or a handwritten
  // `/e/...` template. `eventPublicPath` THROWS on an empty segment, so an
  // event with an empty brand/event slug constructs NO `next` and resumes at
  // bare `/auth` — the same `null -> "/auth"` precedent `buildSwitchAccountResume`
  // already sets. This must never throw out of a handler or a render.
  const signInResumeHref = useMemo<string>(() => {
    try {
      return `/auth?next=${encodeURIComponent(
        eventPublicPath({
          brandSlug: event.brandSlug,
          eventSlug: event.eventSlug,
        }),
      )}`;
    } catch {
      return "/auth";
    }
  }, [event.brandSlug, event.eventSlug]);

  const handleChangeTicketQuantity = useCallback(
    (ticketTypeId: string, qty: number): void => {
      setTicketQuantities((prev) => {
        const next = { ...prev };
        if (qty <= 0) delete next[ticketTypeId];
        else next[ticketTypeId] = qty;
        return next;
      });
    },
    [],
  );

  // ORCH-1167 — in-box Proceed + the floating bar both call this. It REPLACES the
  // /checkout/[eventId] tier-PICKER push: it carries the selected quantities into
  // the cart step (i) PRE-POPULATED (still editable there) via the `seed` param.
  // Waitlist routes to the waitlist sheet; a not-bookable paid brand toasts.
  const handleProceedToCart = useCallback((): void => {
    const anySelected = Object.values(ticketQuantities).some((q) => q > 0);
    if (offeringCta.kind === "waitlist" && !anySelected) {
      // issue #3281 (bundle 2) — the bar offers a waitlist only for a
      // sold-out tier; join that tier's list, never one still to open.
      const wlTicket = waitlistTicketFor(publicEvent.tickets);
      if (wlTicket !== undefined) setWaitlistTicketId(wlTicket.id);
      return;
    }
    if (!bookable) {
      showToast(
        "Booking unavailable right now — the organizer is finishing payment setup.",
      );
      return;
    }
    // issue #2101 — handler-level fail-closed, placed AFTER the offering-native
    // waitlist and `!bookable` branches so offering-native copy still wins.
    // Disabling the control is necessary but not sufficient: a programmatic or
    // legacy invocation must not be able to navigate either.
    if (blockForDayTruth()) return;
    if (purchaseNeedsSignIn) {
      recordShareDestination("buy_tickets");
      void captureOfferingCta(engagementScope, "buy");
      router.push(signInResumeHref as never);
      return;
    }
    if (purchaseBlockedByAccess) return;
    // issue #2135 — a multi-date event must never silently sell day one. When
    // more than one occurrence exists and the guest has not chosen yet, open the
    // shared slots picker INSTEAD of navigating; confirming there resumes this
    // exact navigation with the chosen occurrence attached. Single-date events
    // (and multi-date events whose occurrences have not resolved) skip this
    // entirely and fall through to the unchanged push below.
    // ORCH-1167-R3 (change 3) — the empty-selection early-return is REMOVED: the
    // on-sale button is always tappable, and tapping at 0 selected pushes to the
    // cart step (i) where the buyer picks/edits quantities. An empty seed encodes
    // to nothing → the bare /checkout/[eventId] cart path. The genuinely non-
    // purchasable states never reach here (their CTA resolves tappable:false).
    // #3187 P2-1 — the Get-tickets intent of a share recipient (no-op off a shared link).
    recordShareDestination("buy_tickets");
    void captureOfferingCta(engagementScope, "buy");
    router.push(
      checkoutPublicPathWithSeed(
        event.id,
        ticketQuantities,
        chosenOccurrenceParams,
        addOnPicks,
      ) as never,
    );
  }, [
    offeringCta.kind,
    ticketQuantities,
    addOnPicks,
    publicEvent.tickets,
    bookable,
    router,
    event.id,
    showToast,
    purchaseNeedsSignIn,
    purchaseBlockedByAccess,
    signInResumeHref,
    chosenOccurrenceParams,
    blockForDayTruth,
    engagementScope,
  ]);

  const handleClose = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof brand?.slug === "string" && brand.slug.length > 0) {
      router.replace(`/b/${brand.slug}` as never);
    } else if (event.brandSlug.length > 0) {
      router.replace(`/b/${event.brandSlug}` as never);
    } else {
      router.replace("/" as never);
    }
  }, [router, brand?.slug, event.brandSlug]);

  const handleShare = useCallback((): void => {
    // #4037 decision 5 — a share tap is engagement on this page.
    void captureOfferingCta(engagementScope, "share");
    if (Platform.OS === "web") {
      void shareCanonicalPublicPageOnWeb({
        url: canonicalUrl(event),
        title: event.name,
        description: event.description.slice(0, 200),
      }).then((result) => {
        if (result === "copied") showToast("Link copied");
        if (result === "failed") {
          showToast(
            "The link could not be shared. Copy it from the address bar.",
          );
        }
      });
      return;
    }
    setShareModalVisible(true);
  }, [engagementScope, event, showToast]);

  const handleToggleMute = useCallback((): void => {
    setMuted((m) => !m);
  }, []);

  const callbacks: PublicEventCallbacks = useMemo(
    () => ({
      onClose: handleClose,
      onShare: handleShare,
      onBuyTicket: (_ticketId: string) => {
        if (!bookable) {
          showToast(
            "Booking unavailable right now — the organizer is finishing payment setup.",
          );
          return;
        }
        // issue #2101 — fail-closed AFTER the offering-native branch. On the
        // password-gate legacy variant the shared package owns the tier
        // control and is passed no disable lever, so the handler itself is the
        // only in-scope fence; the notice carries the explanation.
        if (blockForDayTruth()) return;
        if (purchaseNeedsSignIn) {
          recordShareDestination("buy_tickets");
          void captureOfferingCta(engagementScope, "buy");
          router.push(signInResumeHref as never);
          return;
        }
        if (purchaseBlockedByAccess) return;
        // issue #2135 — same day-first gate as handleProceedToCart, so no
        // entry point into checkout can skip the multi-date choice.
        recordShareDestination("buy_tickets");
        void captureOfferingCta(engagementScope, "buy");
        router.push(
          checkoutPublicPathWithSeed(
            event.id,
            {},
            chosenOccurrenceParams,
          ) as never,
        );
      },
      onClaimFreeTicket: (_ticketId: string) => {
        if (!bookable) {
          showToast(
            "Booking unavailable right now — the organizer is finishing payment setup.",
          );
          return;
        }
        // issue #2101 — fail-closed, same contract as onBuyTicket. The free
        // ticket path moves entitlement, so it is a value-moving entry.
        if (blockForDayTruth()) return;
        if (purchaseNeedsSignIn) {
          recordShareDestination("buy_tickets");
          void captureOfferingCta(engagementScope, "buy");
          router.push(signInResumeHref as never);
          return;
        }
        if (purchaseBlockedByAccess) return;
        // issue #2135 — same day-first gate (the free path moves entitlement,
        // and a free multi-date guest must still choose their day).
        recordShareDestination("buy_tickets");
        void captureOfferingCta(engagementScope, "buy");
        router.push(
          checkoutPublicPathWithSeed(
            event.id,
            {},
            chosenOccurrenceParams,
          ) as never,
        );
      },
      onJoinWaitlist: (ticketId: string) => {
        setWaitlistTicketId(ticketId);
      },
      onOpenBrand: (brandSlug: string) => {
        recordShareDestination("view_brand");
        void captureOfferingCta(engagementScope, "view_brand");
        router.push(`/b/${brandSlug}` as never);
      },
      onOpenMaps: handleOpenMaps,
      onCopyAddress: copyAddressForTarget,
      onUnlockPassword: (password: string): boolean => {
        // [TRANSITIONAL] Frontend stub validation against ticket.password —
        // B4 wires real backend verification (hashed comparison).
        const validPasswords = event.tickets
          .filter((t) => t.passwordProtected && t.password !== null)
          .map((t) => t.password as string);
        return validPasswords.includes(password);
      },
    }),
    [
      router,
      engagementScope,
      handleOpenMaps,
      event.id,
      event.tickets,
      showToast,
      handleClose,
      handleShare,
      bookable,
      purchaseNeedsSignIn,
      purchaseBlockedByAccess,
      signInResumeHref,
      chosenOccurrenceParams,
      blockForDayTruth,
    ],
  );

  // ORCH-1138 — state banner (sold-out / sales-ended / pre-sale / not-bookable),
  // rendered above the body by the shared FOUNDATION body. Driven by the same
  // offeringCta state (one owner) so the banner never disagrees with the CTA.
  //
  // RSVP events NEVER read offeringCta here: it is the TICKET machine, an RSVP
  // row has zero tickets, and its "no visible tickets" branch told every guest
  // "Not on sale yet" on a free event that was open for replies. They get the
  // RSVP countdown / happening-now / full state instead.
  const stateBanner =
    acquisitionState.kind !== "current" ? (
      <EventAcquisitionNotice
        state={acquisitionState}
        eventType={isRsvp ? "rsvp" : "event"}
        brandName={publicBrand?.displayName ?? "The organizer"}
        palette={palette}
        theme={resolvedTheme}
        focusOnMount={serverAcquisitionOverride !== null}
      />
    ) : isRsvp ? (
      <RsvpStatusBanner
        palette={palette}
        startAtUtc={event.masterStartAtUtc ?? null}
        endAtUtc={event.masterEndAtUtc ?? null}
        timezone={event.timezone}
        // issue #3827 going-box (R-5) — the server's real-count flag (social proof); the
        // legacy compute is for older servers only, and a withheld (null)
        // count is never read as 0.
        capacityFull={
          socialProofQuery.data?.capacityFull ??
          (event.rsvpCapacity !== null &&
            event.rsvpCapacity !== undefined &&
            typeof event.rsvpGoingCount === "number" &&
            event.rsvpGoingCount >= event.rsvpCapacity)
        }
        waitlistEnabled={event.rsvpWaitlistEnabled ?? false}
        manualApproval={event.rsvpApprovalMode === "manual"}
      />
    ) : offeringCta.kind === "unavailable" ? (
      <View style={[styles.banner, { backgroundColor: palette.card }]}>
        <Text style={[styles.bannerText, { color: palette.secondaryText }]}>
          {offeringCta.title}
        </Text>
      </View>
    ) : null;

  const handleRetryOccurrences = useCallback((): void => {
    if (onRetryOccurrences === undefined) return;
    void retryCanonicalDayTruth(
      onRetryOccurrences,
      () => {
        // A successful canonical refresh is the only event that may lower the
        // stale fence. Require an explicit fresh choice afterward.
        setSelectedOccurrenceIds(NO_SELECTION);
        setDayChoiceMissing(false);
        setOccurrencesStale(false);
      },
      () => {
        showToast("We couldn’t refresh the event days. Try again.");
      },
    );
  }, [onRetryOccurrences, showToast]);

  // issue #2399 — app-local, lazy chooser injected as the shared purchase
  // card's first child. Non-purchase states do not ask the buyer for a day.
  // issue #3281 — one live date that is ready needs no day box (offline and
  // stale still show theirs).
  const multiDateDayChooser =
    requiresMultiDatePurchase &&
    !(soleLiveDateId !== null && dayChooserState === "ready") ? (
    <React.Suspense fallback={null}>
      <MultiDateDayChooser
        framed
        timezone={event.timezone ?? "UTC"}
        palette={palette}
        fontFamily={boldFamily}
        occurrences={occurrences}
        selectedOccurrenceIds={selectedOccurrenceIds}
        pricingMode={multiDatePricingMode}
        allDaysPass={treatAsAllDaysPass}
        isPaid={eventHasPaidTicket}
        highlightUnchosen={dayChoiceMissing}
        state={dayChooserState}
        onRetry={
          onRetryOccurrences === undefined ? undefined : handleRetryOccurrences
        }
        onToggle={handleOccurrenceToggle}
        tickets={event.tickets}
      />
      {dayNotice !== null ? (
        <WordRow style={styles.dayNotice} testID="issue-3281-scope-notice">
          <Text
            style={[styles.dayNoticeText, { color: palette.primaryText }]}
            accessibilityRole="alert"
          >
            {dayNotice.message}
          </Text>
          <Pressable
            onPress={undoDayRemoval}
            accessibilityRole="button"
            accessibilityLabel="Undo"
            style={styles.dayNoticeUndo}
          >
            <Text style={[styles.dayNoticeUndoText, { color: palette.accent }]}>
              Undo
            </Text>
          </Pressable>
        </WordRow>
      ) : null}
    </React.Suspense>
  ) : null;

  // ORCH-1167-R2 (change 5) — DESKTOP WEB two-column reflow. On wide web the
  // primary content (cover/name/pills/about/where-you'll-be) stays in the left
  // column and the TICKET BOX moves into the STICKY right panel (the shared
  // EventTicketBox — one owner, same Σ-all-in math + same onProceedToCart → cart
  // step (i)). Phones + both native apps keep the inline box (hideTicketBox=false,
  // stickyPanel=null → single column). The off-screen floating CTA is the shared
  // EventOfferingFloatingBar (phone only; hidden on desktop). `offeringCta` is kept
  // only for the page-level state banner (one owner, never disagrees).
  void ctaUnavailableLabel; // retained import; legacy callers removed.
  // issue #4420 — the premium frame keeps the ticket cards in the content
  // flow on desktop too (right column, under the facts), and the glass bar is
  // the one place to continue on every width, so there is no sticky panel.
  const stickyPanel = null;

  // issue #3281 S6 — the RSVP's add-ons (the RSVP reader's `rsvpAddOns`, sent
  // only while add_on_rollout.rsvp_enabled is on), read only while the Host
  // add-ons switch is on. The guest's free picks go with a Going reply; the
  // card lists them ("Add at checkout:"). Off, or none: the page is unchanged.
  const rsvpAddOnsQuery = useQuery({
    queryKey: publicRsvpAddOnsKeys.forEvent(event.brandSlug, event.eventSlug),
    enabled: isRsvp && publicAddOnsSlot !== null,
    staleTime: 30_000,
    queryFn: () =>
      import("../addOns/RsvpAddOnsOnUse").then((m) =>
        m.fetchPublicRsvpAddOns(event.brandSlug, event.eventSlug),
      ),
  });
  const rsvpAddOns = rsvpAddOnsQuery.data ?? undefined;
  const [rsvpAddOnPicks, setRsvpAddOnPicks] = useState<
    import("@mingla/offering-rendering/rsvpAddOnPicks").RsvpAddOnPick[]
  >([]);
  const [rsvpAddOnsReady, setRsvpAddOnsReady] = useState(true);
  const rsvpAddOnsNode =
    publicAddOnsSlot === null || rsvpAddOns === undefined
      ? undefined
      : (partySize: number) => (
          <React.Suspense fallback={null}>
            <RsvpAddOnsPicker
              addOns={rsvpAddOns}
              partySize={partySize}
              picks={rsvpAddOnPicks}
              onPicksChange={setRsvpAddOnPicks}
              onReadyChange={setRsvpAddOnsReady}
              palette={palette}
            />
          </React.Suspense>
        );

  // ORCH-1150 — RSVP branch. An event_type='rsvp' row has zero tickets + no
  // checkout; it renders the Going/Not-going RsvpPublicBody and returns early.
  // The ticketed path below is BYTE-IDENTICAL (untouched) for every non-RSVP row.
  const rsvpSubmit = useCallback(
    // ORCH-1163 — extended to carry per-guest plus-one contacts (§H) and to surface
    // the persisted rsvpId + signed confirmationToken (§I) back to the body (the
    // success popup + Calendar QR). The single write owner (submitPublicRsvp →
    // public-submit-rsvp) is unchanged.
    async (input: {
      rsvpStatus: "going" | "not_going" | "maybe";
      guestName: string;
      guestEmail: string;
      guestPhone: string;
      guestPhoneCountryIso?: string | null;
      plusCount: number;
      // issue #4508 — number-only guests.
      guests: import("@mingla/offering-rendering").RsvpGuestPayload[];
    }): Promise<{
      status: "going" | "not_going" | "waitlisted" | "maybe";
      approvalStatus: "pending" | "approved";
      rsvpId: string;
      confirmationToken: string | null;
      credentials: import("@mingla/offering-rendering").RsvpPassCredential[];
      anonymousRecovery: import("@mingla/offering-rendering").RsvpAnonymousRecovery[];
      claim: { shortUrl: string | null; code: string | null } | null;
      guests: import("@mingla/offering-rendering").RsvpSubmittedGuest[];
      rsvpAddOns?: Array<{ name: string; quantity: number }>;
    }> => {
      // ORCH-1291 [rsvp-chip-in] — remember the just-submitted guest contact so an
      // anon web chip-in (a SEPARATE voluntary action AFTER the free RSVP) can
      // supply guestEmail to rsvp-contribution-create (the edge fn requires it for
      // anon buyers). The chip-in panel only shows AFTER going/pending, so this ref
      // is always populated by the time onChipIn fires.
      lastRsvpContactRef.current = {
        name: input.guestName,
        email: input.guestEmail,
      };
      // #3187 P2-1 — a share recipient's RSVP (no-op off a shared link). Only a
      // positive answer counts: the server CTA this replaces measured the intent to go.
      if (input.rsvpStatus !== "not_going") recordShareDestination("rsvp");
      if (input.rsvpStatus !== "not_going") {
        void captureOfferingCta(engagementScope, "rsvp");
      }
      let result: Awaited<ReturnType<typeof submitPublicRsvp>>;
      try {
        result = await submitPublicRsvp({
          eventId: event.id,
          rsvpStatus: input.rsvpStatus,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          guestPhone: input.guestPhone,
          guestPhoneCountryIso: input.guestPhoneCountryIso,
          plusCount: input.plusCount,
          guests: input.guests,
          brandForm: rsvpBrandFormPayload,
          // issue #3281 S6 — free add-on picks travel with a Going reply only.
          rsvpAddOns:
            input.rsvpStatus === "going" && rsvpAddOnPicks.length > 0
              ? rsvpAddOnPicks
              : undefined,
          // #4764 S1 — opened from an invite link: the RSVP joins that invite.
          // Refusals (rsvp_invite_*) reach the form's message map.
          inviteToken: inviteToken ?? undefined,
        });
      } catch (error) {
        // The host changed the form (or the answers were refused): refetch it so
        // the guest sees the current questions; typed answers whose question
        // still exists are kept by the version effect above.
        if (error instanceof Error && isRsvpFormErrorCode(error.message)) {
          void refetchRsvpBrandForm();
        }
        // #4764 — opened from an invite link: the number is proved in the
        // Explorer app through the page's existing hand-off; the route shows
        // the not-invited / wrong-number / inactive pages.
        if (inviteToken !== null && error instanceof Error) {
          if (error.message === "rsvp_invite_sign_in_required") {
            openRsvpClaimRef.current?.(null);
          }
          onInviteRefusal?.(error.message);
        }
        throw error;
      }
      // #4541 R1.3: only an approved Going or Maybe is handed the form; a
      // pending or waitlisted RSVP gets its card once it is approved.
      setRsvpFormHandoff(
        result.approvalStatus === "approved" &&
          (result.status === "going" || result.status === "maybe")
          ? (result.brandFormHandoff ?? null)
          : null,
      );
      setRsvpGoingPeople(
        result.approvalStatus === "approved" && result.status === "going"
          ? 1 + input.plusCount
          : null,
      );
      captureWeb("rsvp_acknowledgement_viewed", {
        surface: "anonymous_web",
        status: result.status,
        approval: result.approvalStatus,
      });
      // #4238 W2-5 (I-4238-RSVP-CONVERSION-PAIRED): the browser twin of the
      // server free sign-up, same id. No-op while ads are off.
      if (
        (result.status === "going" || result.status === "waitlisted") &&
        result.rsvpId
      ) {
        // Optional call: partial analytics mocks in render suites omit it
        // (the identifyAdBuyer?.() precedent in the checkout services).
        fireAdReservation?.(result.rsvpId, {
          value: 0,
          currency: event.currency ?? undefined,
          contentId: event.id,
          brandId: event.brandId,
        });
      }
      if (result.credentials.length > 0) {
        captureWeb("rsvp_pass_viewed", { surface: "anonymous_web_success" });
      }
      // issue #3281 S6 — the confirmation lists the add-ons that went with it.
      if (input.rsvpStatus === "going" && rsvpAddOnPicks.length > 0) {
        const { rsvpAddOnLines } = await import("../addOns/RsvpAddOnsOnUse");
        return { ...result, rsvpAddOns: rsvpAddOnLines(rsvpAddOns, rsvpAddOnPicks) };
      }
      return result;
    },
    [
      engagementScope,
      rsvpAddOns,
      rsvpAddOnPicks,
      event.id,
      event.currency,
      event.brandId,
      refetchRsvpBrandForm,
      rsvpBrandFormPayload,
      inviteToken,
      onInviteRefusal,
    ],
  );
  // #4541 R1.3 — "After they RSVP": the one-line notice where the questions
  // would sit, and the hand-off block the success popup draws (a node: the
  // shared packages import nothing from forms).
  const rsvpAfterRsvpNoticeNode =
    rsvpAfterRsvpNotice === null ? null : (
      <Text
        style={{ marginTop: 16, color: palette.secondaryText, fontSize: 14 }}
        testID="issue-4541-rsvp-after-notice"
      >
        {rsvpAfterRsvpNotice}
      </Text>
    );
  // #4541 A3 — the popup hands its own close in: "Later" closes the popup.
  const rsvpFormHandoffNode =
    rsvpFormHandoff === null && rsvpGoingPeople === null
      ? null
      : (close: () => void): React.ReactNode => (
          <>
            {rsvpFormHandoff !== null ? (
              <View style={{ marginTop: 12, marginBottom: 4 }}>
                <React.Suspense fallback={null}>
                  <RsvpFormHandoff
                    handoff={rsvpFormHandoff}
                    strip="rsvp"
                    brandName={brand?.displayName ?? null}
                    onClose={close}
                  />
                </React.Suspense>
              </View>
            ) : null}
            {/* #5022 — keep this visit, when this event counts. */}
            {rsvpGoingPeople !== null ? (
              <React.Suspense fallback={null}>
                <BuyerLoyaltyLine
                  brandId={event.brandId ?? null}
                  eventId={event.id}
                  colors={palette}
                  confirmed={{ people: rsvpGoingPeople }}
                />
              </React.Suspense>
            ) : null}
          </>
        );
  // issue #4508 1.2a / 1.8 — the live match under the guest number field. A
  // signed-out visitor learns only whether the number is on Mingla.
  const rsvpGuestLookup = useCallback(
    (phone: string) =>
      import("../../services/rsvpGuestLookup").then((m) =>
        m.lookupPublicRsvpGuest(event.id, phone),
      ),
    [event.id],
  );

  // ── An anonymous guest's own reply, kept for this browser tab ──
  //
  // The chip-in hands the guest to Stripe / Paystack with a full-page
  // navigation. Their reply, pass QR and pass recovery token only lived in
  // React state, so the return reload showed a fresh invite ("Going / Maybe /
  // Can't go", no pass) even though the server had them as going. The accepted
  // reply is now written to sessionStorage (same tab only: the redirect comes
  // back to this tab, and a later visitor on a shared device does not inherit
  // someone else's pass) and read back on mount. Nothing goes in the URL.
  //
  // #3416 FINDING-1 — a signed-in guest is never restored from the tab: when they
  // have already replied (their own reply in this tab, or a chip-in return) the
  // hook reads their RSVP and pass from the server before any decision is live.
  const {
    restoredRsvp,
    recoveryNotice,
    onResolved: handleRsvpResolved,
    retryRecovery,
  } = useRsvpGuestRecovery(event.id, user?.id ?? null, isRsvp, {
    chipInReturn: routeParams.contribution !== undefined,
    eventName: publicEvent.name,
    dateLine: publicEvent.dateLine,
    venueLine: publicEvent.venueName ?? "",
  });
  useEffect(() => {
    lastRsvpContactRef.current = null;
    chipInIdempotencyRef.current = null;
  }, [event.id, user?.id]);

  const handleOpenRsvpClaim = useCallback(
    (shortUrl: string | null): void => {
      const target =
        shortUrl ??
        resolveGuestFunnelTarget(
          gateEntity,
          Platform.OS === "web"
            ? detectClientPlatform()
            : Platform.OS === "ios"
              ? "ios"
              : "android",
          inviteToken,
        ).ctaUrl;
      if (Platform.OS === "web") openExternal(target);
      else void Linking.openURL(target);
    },
    [gateEntity, inviteToken],
  );
  openRsvpClaimRef.current = handleOpenRsvpClaim;

  // ORCH-1291 [rsvp-chip-in] — the buyer-web payment hand-off for a voluntary
  // gift. surface:'web' → the edge fn returns a hosted Stripe Checkout URL (or a
  // Paystack authorization URL for NGN); we navigate the browser there and report
  // 'redirecting' to the shared body. A logged-in web viewer rides the client JWT
  // (user_id resolved server-side); an anon guest supplies the remembered
  // name/email. Present (non-null) → the shared body renders the guest chip-in
  // panel on web; the post-return thank-you (contributionState='paid') is a
  // web-return follow-up validated at TEST.
  const handleChipIn = useCallback(
    async ({ amountCents }: { amountCents: number }): Promise<ChipInResult> => {
      const contact = lastRsvpContactRef.current;
      chipInIdempotencyRef.current ??= newUuid();
      const res = await submitRsvpContribution({
        eventId: event.id,
        amountCents,
        surface: "web",
        guestName: contact?.name,
        guestEmail: contact?.email,
        callerIdempotencyKey: chipInIdempotencyRef.current,
      });
      const redirectUrl =
        res.kind === "requires_web_redirect"
          ? res.hostedCheckoutUrl
          : res.kind === "requires_paystack_redirect"
            ? res.authorizationUrl
            : null;
      if (redirectUrl !== null && typeof window !== "undefined") {
        window.location.assign(redirectUrl);
        return { kind: "redirecting" };
      }
      // surface:'web' never returns requires_native_payment; a missing redirect
      // URL is a real failure → surface it (the panel maps it to gift-framed copy).
      throw new Error("contribution_create_failed");
    },
    [event.id],
  );

  // ── ORCH-1295 [chip-in-post-payment-polish] — BUG 1: the post-payment web return
  // banner. Read `?contribution=paid|cancel` ONCE, then strip the param (web) so a
  // refresh / back doesn't re-trigger it. Gift-framed; NO ticket/tax/purchase words. ──
  const contributionParam = Array.isArray(routeParams.contribution)
    ? routeParams.contribution[0]
    : routeParams.contribution;
  const [returnBanner, setReturnBanner] = useState<
    "paid" | "cancel" | "return" | null
  >(
    contributionParam === "paid"
      ? "paid"
      : contributionParam === "cancel"
        ? "cancel"
        : contributionParam === "return"
          ? "return"
          : null,
  );
  const returnBannerHandledRef = useRef<boolean>(false);
  useEffect(() => {
    if (returnBannerHandledRef.current) return;
    if (
      contributionParam !== "paid" &&
      contributionParam !== "cancel" &&
      contributionParam !== "return"
    )
      return;
    returnBannerHandledRef.current = true;
    setReturnBanner(contributionParam);
    if (Platform.OS === "web" && typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("contribution");
        url.searchParams.delete("contrib");
        window.history.replaceState(
          null,
          "",
          url.pathname + url.search + url.hash,
        );
      } catch {
        // Stripping the param is a nicety; the banner already shows from state.
      }
    }
  }, [contributionParam]);
  useEffect(() => {
    if (acquisitionState.kind === "current") return;
    setGateVisible(false);
    setWaitlistTicketId(null);
    setTicketQuantities({});
    setReturnBanner(null);
    setToast({ visible: false, message: "", preservePageFocus: false });
    // issue #2135 — an event that ended / was cancelled mid-session must not
    // leave an occurrence picker open over a dead page (mirrors the waitlist +
    // gate teardown above). No-op on every single-date page.
    setDayChoiceMissing(false);
    setSelectedOccurrenceIds(NO_SELECTION);
  }, [acquisitionState.kind]);

  // ── ORCH-1295 [chip-in-post-payment-polish] — BUG 2: the country-code-aware guest
  // phone field. Reuses @mingla/phone-input (as on the buyer checkout form). The
  // hook owns country + local-digits state; here we render the picker + compose
  // the E.164 value the RSVP submit expects. ──
  const defaultPhoneCountry = useMemo(
    () => resolvePrimaryRsvpPhoneCountry(event.currency ?? null),
    [event.currency],
  );
  const renderRsvpPhoneField = useBusinessRsvpPhoneField(
    palette,
    resolvedTheme,
  );

  // ORCH-1157 Issue 4 [doors] — derive the tz-aware doors labels from the live
  // event's master start/end instants (event_dates). REAL-DATA-ONLY.
  const rsvpDoors = useMemo(
    () =>
      formatEventDoorsTimes(
        event.masterStartAtUtc ?? null,
        event.masterEndAtUtc ?? null,
        event.timezone ?? null,
      ),
    [event.masterStartAtUtc, event.masterEndAtUtc, event.timezone],
  );

  // issue #4420 — Add to calendar ONLY from real data: a single-date event
  // whose public payload carries both its start and its end. The location is
  // what the page itself shows (never an address it hides until a ticket).
  const calendarEntry = useMemo(
    () =>
      publicEvent.datesList.length > 1 || acquisitionState.kind !== "current"
        ? null
        : offeringCalendarEntry({
            title: event.name,
            startIso: event.masterStartAtUtc ?? null,
            endIso: event.masterEndAtUtc ?? null,
            location: offeringCalendarLocation({
              venueName: publicEvent.venueName,
              address: publicEvent.address,
              addressHidden: publicEvent.hideAddressUntilTicket,
            }),
            // Web only, and only when the page really has a location (test
            // windows and some embeds have none): no link rather than a crash.
            url:
              Platform.OS === "web" &&
              typeof window !== "undefined" &&
              window.location != null &&
              typeof window.location.href === "string"
                ? window.location.href.split("?")[0]
                : null,
          }),
    [
      acquisitionState.kind,
      event.masterEndAtUtc,
      event.masterStartAtUtc,
      event.name,
      publicEvent.address,
      publicEvent.datesList.length,
      publicEvent.hideAddressUntilTicket,
      publicEvent.venueName,
    ],
  );
  // #4420 — the chooser's "Apple" and "Other calendar" rows open the server's
  // one-event file (api/event-calendar.js), built from the page's own slugs.
  const calendarIcsUrl = useMemo((): string | null => {
    try {
      return eventCalendarUrl({
        brandSlug: event.brandSlug,
        eventSlug: event.eventSlug,
      });
    } catch {
      return null;
    }
  }, [event.brandSlug, event.eventSlug]);
  const handleCalendarLoadError = useCallback((): void => {
    showToast("Couldn't load calendar options. Check your connection and try again.");
  }, [showToast]);
  const { open: openAddToCalendar, chooser: addToCalendarChooser } =
    useAddToCalendar(calendarEntry, calendarIcsUrl, handleCalendarLoadError);
  const handleAddToCalendar =
    calendarEntry === null
      ? undefined
      : openAddToCalendar;

  if (isRsvp) {
    return (
      <View style={[styles.host, { backgroundColor: palette.page }]}>
        {Platform.OS === "web" ? (
          <Head>
            <title>
              {event.name} · {brand?.displayName ?? "Mingla"}
            </title>
            <meta
              name="description"
              content={event.description.slice(0, 160) || event.name}
            />
            <meta property="og:title" content={event.name} />
            {/* issue #868 [cover-gallery] — mandate H: the RSVP web <Head> was
                missing og:image (only the event/trip SSR paths had one), so RSVP
                share cards fell back to a blank preview. ADD-ONLY: reads the
                UNCHANGED cover (eventOgImageUrl → coverMediaUrl or the
                /og/event/{id}.png fallback); the gallery is irrelevant to share. */}
            <meta
              property="og:description"
              content={event.description.slice(0, 200) || event.name}
            />
            <meta property="og:url" content={canonicalUrl(event)} />
            <meta
              property="og:image"
              content={eventOgImageUrl({
                eventId: event.id,
                coverMediaUrl: event.coverMediaUrl,
              })}
            />
            <meta name="twitter:card" content="summary_large_image" />
            <meta
              name="twitter:image"
              content={eventOgImageUrl({
                eventId: event.id,
                coverMediaUrl: event.coverMediaUrl,
              })}
            />
            <link rel="canonical" href={canonicalUrl(event)} />
          </Head>
        ) : null}

        <FoundationRsvpPreview
          onAddToCalendar={handleAddToCalendar}
          event={publicEvent}
          brand={publicBrand}
          palette={palette}
          theme={resolvedTheme}
          stateBanner={stateBanner}
          onAcquisitionClosed={setServerAcquisitionOverride}
          restoredRsvp={restoredRsvp}
          replyIdentity={user?.id ?? null}
          recoveryNotice={recoveryNotice}
          onRsvpResolved={handleRsvpResolved}
          onRecoveryRetry={retryRecovery}
          // A Stripe return lands with ?contribution=paid: show the inline
          // chip-in thank-you instead of asking the guest to chip in again.
          contributionState={returnBanner === "paid" ? "paid" : "idle"}
          config={{
            capacity: event.rsvpCapacity ?? null,
            // issue #3827 going-box — null = withheld (private) or unknown;
            // the shared body renders no box and never a "0 going".
            goingCount:
              typeof event.rsvpGoingCount === "number"
                ? event.rsvpGoingCount
                : null,
            extraGuestCount:
              event.rsvpExtraGuestCount ??
              socialProofQuery.data?.extraGuestCount ??
              0,
            capacityFull: socialProofQuery.data?.capacityFull,
            allowPlusOnes: event.rsvpAllowPlusOnes ?? false,
            plusOnesMax: event.rsvpPlusOnesMax ?? 0,
            waitlistEnabled: event.rsvpWaitlistEnabled ?? false,
            manualApproval: event.rsvpApprovalMode === "manual",
            // The line under the decision follows "Who can find this".
            visibility: event.visibility,
            discoverable: event.rsvpDiscoverable ?? null,
            // ORCH-1157 Issue 4 [doors] — start_at/end_at (event_dates) → tz-aware
            // doors labels. No new field/schema.
            doorsOpenLabel: rsvpDoors.open,
            doorsCloseLabel: rsvpDoors.close,
            // ORCH-1291 [rsvp-chip-in] — the chip-in config surfaced by the anon
            // view (report §10.A). enabled=true lights up the shared body's guest
            // panel on web; settlement currency drives its Intl amount formatting.
            rsvp_contribution_enabled: event.rsvpContributionEnabled ?? false,
            rsvp_contribution_suggested_cents:
              event.rsvpContributionSuggestedCents ?? null,
            rsvp_contribution_min_cents: event.rsvpContributionMinCents ?? null,
            // issue #1014 — NULL passthrough, no fabricated USD: a chip-in
            // event always has a resolvable settlement currency (publish
            // forces resolution); when null the shared body hides the panel
            // (defense — it only renders when rsvp_contribution_enabled).
            settlementCurrency: event.currency ?? null,
            hostShortName: brand?.displayName ?? undefined,
            // ORCH-1339 (D2) — the two SERVER-authoritative display gates.
            // Source binding (SPEC §4.6 / OQ-3): the LiveEvent model fields —
            // they are non-optional booleans parsed server-side on BOTH the
            // authed and the anon view paths (publicEventsService, F-4), so
            // they are always populated on this page; the socialProof payload
            // carries the same server truth and stays the fallback.
            privateGuestList:
              event.privateGuestList ??
              socialProofQuery.data?.privateGuestList ??
              false,
            hideRemainingCount:
              event.hideRemainingCount ??
              socialProofQuery.data?.hideRemainingCount ??
              false,
            // ORCH-1340 — the server-filtered avatar sample ([] until the
            // socialProof read resolves — glyph cluster meanwhile).
            guestSample: socialProofQuery.data?.sample ?? [],
            // ORCH-1342 — the web "See who's going" tap opens the install
            // gate (web-only; undefined on business native → inert cluster,
            // DESIGN §1.5). The package's own D2 gates (privateGuestList /
            // goingCount 0) keep the affordance absent when gated.
            onSeeWhosGoing:
              acquisitionState.kind === "current"
                ? { onSeeWhosGoing: onSeeWhosGoingProp }.onSeeWhosGoing
                : undefined,
          }}
          onChipIn={handleChipIn}
          // ORCH-1295 [chip-in-post-payment-polish] — BUG 2: inject the country-code-
          // aware guest phone field on buyer web (native surfaces keep the plain field).
          renderPhoneField={renderRsvpPhoneField}
          defaultPhoneCountry={defaultPhoneCountry}
          isLoggedIn={user !== null}
          muted={muted}
          onToggleMute={handleToggleMute}
          onClose={handleClose}
          onShare={handleShare}
          onOpenBrand={(slug: string) => {
            recordShareDestination("view_brand");
            void captureOfferingCta(engagementScope, "view_brand");
            void captureOfferingCta(engagementScope, "view_brand");
            router.push(`/b/${slug}` as never);
          }}
          presentedByFollow={presentedByFollow}
          presentedByFollowerCount={
            followerCountQuery.isError
              ? null
              : (followerCountQuery.data ?? null)
          }
          presentedByFollowerCountLoading={
            followerCountQuery.isPending && !followerCountQuery.isError
          }
          onOpenMaps={handleOpenMaps}
          onCopyAddress={copyAddressForTarget}
          staticMapUrl={staticMapUrl}
          onSubmit={rsvpSubmit}
          guestLookup={rsvpGuestLookup}
          // issue #4508 T1 — signed out, "Bring someone" points to the app
          // with this event's own download / deep link (the claim fallback).
          onGetApp={() => handleOpenRsvpClaim(null)}
          // issue #4508 1.15 — "Send it yourself too": the same clipboard as
          // Copy address; Share uses navigator.share (clipboard fallback).
          onCopyText={copyAddressForTarget}
          onOpenClaim={handleOpenRsvpClaim}
          // ORCH-1163-R3 — this FLOATING_BAR_CLEARANCE + insets.bottom expression is
          // the scroll-runway FLOOR (byte-identical to the event page). The RSVP bar
          // is TALLER + variable than the event Get-tickets bar, so FoundationRsvpPreview
          // onLayout-MEASURES the real bar height and takes the MAX of this floor and
          // `measured + 24 + 16 + safeAreaBottom` — that measured override does the
          // real clearance work so the last section always clears the bar even when
          // the micro subcopy wraps. 0 on desktop (sticky panel owns clearance).
          contentBottomInset={
            isDesktop ? 0 : FLOATING_BAR_CLEARANCE + insets.bottom
          }
          onScroll={handleScroll}
          onScrollViewLayout={handleScrollLayout}
          safeAreaTop={insets.top}
          safeAreaBottom={insets.bottom}
          testID="orch-1150-rsvp-public"
          addOns={publicAddOnsSlot}
          rsvpAddOns={rsvpAddOns}
          addOnsNode={rsvpAddOnsNode}
          addOnsReady={rsvpAddOnsReady}
          questionsNode={
            rsvpFormReadFailed ? (
              <View
                style={{ marginTop: 16, gap: 8 }}
                accessibilityRole="alert"
                testID="issue-4541-rsvp-questions-failed"
              >
                <Text style={{ color: palette.secondaryText, fontSize: 14 }}>
                  Questions couldn&apos;t load. You can RSVP now and answer later.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Try again"
                  onPress={() => void rsvpBrandFormQuery.refetch()}
                  hitSlop={8}
                >
                  <Text style={{ color: palette.primaryText, fontSize: 14, fontWeight: "600" }}>
                    Try again
                  </Text>
                </Pressable>
              </View>
            ) : rsvpBrandFormPage === null ? rsvpAfterRsvpNoticeNode : (
              <React.Suspense fallback={<View style={{ minHeight: 120 }} />}>
                <RsvpBrandFormQuestions
                  page={rsvpBrandFormPage}
                  answers={rsvpFormAnswers}
                  onAnswersChange={setRsvpFormAnswers}
                  onMissingChange={noopRsvpMissing}
                />
              </React.Suspense>
            )
          }
          questionsRequired={
            rsvpFormReadPending || rsvpBrandFormPage?.mode === "required_step"
          }
          questionsReady={!rsvpFormReadPending && rsvpFormMissing.length === 0}
          formHandoff={rsvpFormHandoffNode}
        />

        {addToCalendarChooser}
        <ShareModal
          visible={shareModalVisible}
          onClose={() => setShareModalVisible(false)}
          url={canonicalUrl(event)}
          contentKind={isRsvp ? "rsvp_event" : "event"}
          title={event.name}
          description={event.description.slice(0, 200)}
        />

        <View style={styles.toastWrap} pointerEvents="box-none">
          <Toast
            visible={toast.visible}
            kind="info"
            message={toast.message}
            onDismiss={dismissToast}
            preservePageFocusOnWeb={toast.preservePageFocus}
            onPresented={toast.preservePageFocus ? revealDayChooser : undefined}
          />
        </View>

        {/* ORCH-1295 [chip-in-post-payment-polish] — BUG 1: post-payment web return
            banner. A guest who chipped in on Stripe/Paystack lands back here; show a
            clear gift-framed confirmation (or a neutral canceled state) instead of a
            silent page. Dismissible; the param is stripped so a refresh won't repeat it. */}
        {acquisitionState.kind === "current" && returnBanner !== null ? (
          <View
            style={[styles.returnBannerWrap, { paddingTop: insets.top + 12 }]}
            pointerEvents="box-none"
          >
            <WordRow
              style={[
                styles.returnBannerCard,
                // ORCH-1297 [chip-in-banner-opacity] — the banner sits in an absolute
                // overlay OVER the cover image. `palette.card` is a TRANSLUCENT token
                // (rgba alpha 0.10/0.72) so the cover bled through and hurt legibility.
                // `palette.page` is the guaranteed-OPAQUE 6-digit hex the palette is
                // built on (and the exact opaque fill RsvpChipInPanel uses on Android),
                // so the cover can no longer show through on web or native; border kept.
                {
                  backgroundColor: palette.page,
                  borderColor: palette.panelBorder,
                },
              ]}
              testID="orch-1295-chipin-return-banner"
            >
              <View style={styles.returnBannerText}>
                <Text
                  style={[
                    styles.returnBannerTitle,
                    { color: palette.primaryText, ...boldFace },
                  ]}
                >
                  {returnBanner === "paid"
                    ? "Thanks for chipping in 💛"
                    : returnBanner === "return"
                      ? "Confirming your chip-in"
                      : "Payment canceled"}
                </Text>
                <Text
                  style={[
                    styles.returnBannerBody,
                    { color: palette.secondaryText },
                  ]}
                >
                  {returnBanner === "paid"
                    ? `Your gift to ${brand?.displayName ?? "the host"} came through — your RSVP's all set.`
                    : returnBanner === "return"
                      ? "We’re checking the payment securely. Your RSVP remains confirmed while this finishes."
                      : "No charge was made. Your RSVP is still confirmed."}
                </Text>
              </View>
              <Pressable
                onPress={() => setReturnBanner(null)}
                accessibilityRole="button"
                accessibilityLabel="Dismiss"
                hitSlop={10}
                style={styles.returnBannerClose}
                testID="orch-1295-chipin-return-banner-dismiss"
              >
                <Text
                  style={[
                    styles.returnBannerCloseText,
                    { color: palette.tertiaryText },
                  ]}
                >
                  ✕
                </Text>
              </Pressable>
            </WordRow>
          </View>
        ) : null}

        {/* ORCH-1342 — the ONE web install gate. Conditionally rendered so the
            lazy chunk fetches ONLY on the first open (hidden ⇒ nothing in the
            tree — the COMMS-0084 no-residue posture holds by construction). */}
        {SHOW_PRE_PURCHASE_APP_BOX && acquisitionState.kind === "current" ? (
          <>
            {gateVisible ? (
              <React.Suspense fallback={null}>
                <SeeWhosGoingGate
                  visible={gateVisible}
                  onClose={() => setGateVisible(false)}
                  entity={gateEntity}
                  eventId={event.id}
                  guestSample={socialProofQuery.data?.sample ?? []}
                  palette={palette}
                  theme={resolvedTheme}
                />
              </React.Suspense>
            ) : null}
          </>
        ) : null}
        {brandMessage.overlays}
        {brand?.id && followByEmailOpen ? (
          <React.Suspense fallback={null}>
            <FollowByEmailSheet
              visible={followByEmailOpen}
              brandId={brand.id}
              brandName={brand.displayName}
              onClose={() => setFollowByEmailOpen(false)}
              onSent={() => setFollowEmailPending(true)}
            />
          </React.Suspense>
        ) : null}
        <SimpleConfirmDialog
          visible={followSignInOpen}
          onClose={() => setFollowSignInOpen(false)}
          onConfirm={() => {
            setFollowSignInOpen(false);
            const resume =
              typeof brand?.slug === "string" && brand.slug.length > 0
                ? `/b/${brand.slug}`
                : `/e/${event.brandSlug}/${event.eventSlug}`;
            router.push(`/auth?next=${encodeURIComponent(resume)}` as never);
          }}
          title={`Sign in to follow ${brand?.displayName ?? "this brand"}`}
          description="Hear about new dates first."
          confirmLabel="Sign in"
          cancelLabel="Not now"
          testID="public-event-follow-signin"
        />
        <SimpleConfirmDialog
          visible={followUnfollowOpen}
          onClose={() => setFollowUnfollowOpen(false)}
          onConfirm={() => {
            void brandFollow
              .unfollow()
              .then(() => {
                setFollowUnfollowOpen(false);
                showToast(`Unfollowed ${brand?.displayName ?? "brand"}.`);
              })
              .catch(() => {
                showToast("Couldn't update. Try again.");
              });
          }}
          title={`Following ${brand?.displayName ?? "this brand"}`}
          description="Stop hearing about new dates from this brand."
          confirmLabel="Unfollow"
          cancelLabel="Cancel"
          destructive
          confirmLoading={brandFollow.isPending}
          testID="public-event-unfollow"
        />
      </View>
    );
  }

  return (
    <View style={[styles.host, { backgroundColor: palette.page }]}>
      {/* Web-only by design (not transitional): iOS native skips Head metadata —
          buyer traffic for public event pages arrives via web URL, so HTML
          <Head> SEO/meta tags are only meaningful on web. */}
      {Platform.OS === "web" ? (
        <Head>
          <title>
            {event.name} · {brand?.displayName ?? "Mingla"}
          </title>
          <meta
            name="description"
            content={event.description.slice(0, 160) || event.name}
          />
          <meta property="og:title" content={event.name} />
          <meta
            property="og:description"
            content={event.description.slice(0, 200) || event.name}
          />
          <meta property="og:url" content={canonicalUrl(event)} />
          <meta
            property="og:image"
            content={eventOgImageUrl({
              eventId: event.id,
              coverMediaUrl: event.coverMediaUrl,
            })}
          />
          <meta property="og:type" content="event" />
          <meta name="twitter:card" content="summary_large_image" />
          <meta name="twitter:title" content={event.name} />
          <meta
            name="twitter:description"
            content={event.description.slice(0, 200) || event.name}
          />
          <meta
            name="twitter:image"
            content={eventOgImageUrl({
              eventId: event.id,
              coverMediaUrl: event.coverMediaUrl,
            })}
          />
          <link rel="canonical" href={canonicalUrl(event)} />
        </Head>
      ) : null}

      {/* ORCH-1138 Leg 2 — the cancelled / password-gate page-level states keep the
          shared renderer's dedicated LEGACY render (those variants have no
          buyable body); everything else renders the Direction-A FOUNDATION page
          (FoundationEventPreview, composed in the APP layer; ORCH-1169 merged
          the rendering packages into one @mingla/offering-rendering). */}
      {pageVariant === "cancelled" || pageVariant === "password-gate" ? (
        <SharedPublicEventPage
          event={publicEvent}
          brand={publicBrand}
          viewerRole={viewerRole}
          callbacks={callbacks}
          theme={resolvedTheme}
          brandFollowerCount={
            followerCountQuery.isError
              ? null
              : (followerCountQuery.data ?? null)
          }
          brandFollowerCountLoading={
            followerCountQuery.isPending && !followerCountQuery.isError
          }
        />
      ) : (
        <FoundationEventPreview
          event={publicEvent}
          brand={publicBrand}
          variant={pageVariant}
          bookable={bookable}
          palette={palette}
          theme={resolvedTheme}
          muted={muted}
          onToggleMute={handleToggleMute}
          onClose={handleClose}
          onShare={handleShare}
          onOpenBrand={(slug: string) => {
            recordShareDestination("view_brand");
            void captureOfferingCta(engagementScope, "view_brand");
            void captureOfferingCta(engagementScope, "view_brand");
            router.push(`/b/${slug}` as never);
          }}
          presentedByFollow={presentedByFollow}
          presentedByFollowerCount={
            followerCountQuery.isError
              ? null
              : (followerCountQuery.data ?? null)
          }
          presentedByFollowerCountLoading={
            followerCountQuery.isPending && !followerCountQuery.isError
          }
          onOpenMaps={handleOpenMaps}
          onCopyAddress={copyAddressForTarget}
          staticMapUrl={staticMapUrl}
          stateBanner={stateBanner}
          stickyPanel={stickyPanel}
          onScroll={handleScroll}
          onScrollViewLayout={handleScrollLayout}
          safeAreaTop={insets.top}
          // ORCH-1167-R2 (change 6) — bottom inset so the LAST content fully clears
          // the screen bottom on phone/native: the floating Get-tickets bar height
          // + its 24px bottom offset + the device safe-area. Desktop hides the bar
          // (the shell's own desktop scroll padding handles clearance), so 0 there.
          contentBottomInset={
            acquisitionState.kind === "current"
              ? FLOATING_BAR_CLEARANCE + insets.bottom
              : insets.bottom + 24
          }
          // issue #4420 — the ticket cards stay inline on every width; the
          // glass bar below is the one place to continue.
          hideTicketBox={acquisitionState.kind !== "current"}
          inlineProceed={false}
          onAddToCalendar={handleAddToCalendar}
          desktopFlyerActions={
            <View style={styles.flyerActionRow}>
              <Pressable
                onPress={handleShare}
                accessibilityRole="button"
                accessibilityLabel="Share this event"
                style={[styles.flyerAction, { borderColor: palette.panelBorder }]}
                testID="issue-4420-flyer-share"
              >
                <Text style={[styles.flyerActionText, { color: palette.primaryText }]}>
                  Share
                </Text>
              </Pressable>
              {handleAddToCalendar !== undefined ? (
                <Pressable
                  onPress={handleAddToCalendar}
                  accessibilityRole="button"
                  accessibilityLabel="Add this event to your calendar"
                  style={[styles.flyerAction, { borderColor: palette.panelBorder }]}
                  testID="issue-4420-flyer-calendar"
                >
                  <Text style={[styles.flyerActionText, { color: palette.primaryText }]}>
                    Add to calendar
                  </Text>
                </Pressable>
              ) : null}
            </View>
          }
          // issue #2160 §7(a) — the phone inline ticket box. Null on every
          // single-date and free event, so the rendered tree is unchanged there.
          pricingNote={ticketPricingNote}
          leadingPurchaseSection={multiDateDayChooser}
          priceMultiplier={selectedDayMultiplier}
          purchaseReady={multiDatePurchaseReady}
          purchaseBlockedLabel={dayBlockedLabel}
          ticketQuantities={ticketQuantities}
          onChangeTicketQuantity={handleChangeTicketQuantity}
          addOnsSlot={pageAddOnsSlot}
          onProceedToCart={handleProceedToCart}
          // issue #2101 — forwarded VERBATIM by FoundationEventPreview to
          // EventOfferingBody -> EventTicketBox, which owns the PHONE inline
          // purchase control. No edit to either file is required.
          submitting={purchaseBlockedByAccess}
          onDockLayout={handleDockLayout}
          // ORCH-1339 — cross-entity social proof (server-gated payload).
          socialProof={socialProofQuery.data ?? null}
          // ORCH-1342 — web-only "See who's going" → install gate (undefined
          // on business native → inert cluster, DESIGN §1.5).
          onSeeWhosGoing={onSeeWhosGoingProp}
          {...(acquisitionState.kind === "current"
            ? {}
            : { onSeeWhosGoing: undefined })}
          // issue #3284 — section 9 refund terms (the body hides them on a
          // closed or free event and on an unknown read) + the name to contact.
          refundPolicyState={refundPolicyState}
          refundHostName={brand?.displayName ?? null}
          testID="orch-1167-event-foundation"
        />
      )}

      {/* ORCH-1167 — FLOATING Get-tickets bar (phone): the shared
          EventOfferingFloatingBar, shown ONLY while the in-page ticket box is
          off-screen. Hidden on desktop + on the cancelled/password legacy page.
          Reflects the live Σ-all-in total + calls the SAME onProceedToCart the
          in-box Proceed calls (copy never diverges — one owner). */}
      {pageVariant !== "cancelled" &&
      pageVariant !== "password-gate" &&
      acquisitionState.kind === "current" &&
      floatingPillVisible ? (
        <View
          style={
            // issue #4420 audit — on desktop the bar docks inside the left
            // flyer column, so it never covers the right column's text.
            isDesktop
              ? premiumDesktopBarDockStyle(22 + insets.bottom)
              : [styles.floatWrap, { bottom: 12 + insets.bottom }]
          }
          pointerEvents="box-none"
        >
          <EventOfferingFloatingBar
            event={publicEvent}
            variant={pageVariant}
            bookable={bookable}
            palette={palette}
            theme={resolvedTheme}
            ticketQuantities={ticketQuantities}
            onProceedToCart={handleProceedToCart}
            // issue #2101 — the PHONE floating purchase control, rendered
            // directly by this page.
            submitting={purchaseBlockedByAccess}
            priceMultiplier={selectedDayMultiplier}
            purchaseReady={multiDatePurchaseReady}
            purchaseBlockedLabel={dayBlockedLabel}
            testID="orch-1167-event-floating-bar"
          />
        </View>
      ) : null}

      {/* issue #2101 [named-buyer checkout] — the SOLE public explanatory UI,
          mounted EXACTLY ONCE and OUTSIDE the variant branch so it also renders
          on the cancelled / password-gate legacy variants (where the shared
          package owns the tier control and is passed no disable lever). It
          renders null for unrestricted and allowed viewers, so an ordinary
          public offering is byte-identical to today. Absolute wrap: the page's
          scroll host is flex:1, so an in-flow sibling would measure zero. */}
      <View
        style={[
          styles.accessNoticeWrap,
          { bottom: FLOATING_BAR_CLEARANCE + insets.bottom },
          isDesktop ? styles.accessNoticeDesktop : null,
        ]}
        pointerEvents="box-none"
      >
        <TicketCheckoutAccessNotice eventId={event.id} />
      </View>

      {addToCalendarChooser}
      <ShareModal
        visible={shareModalVisible}
        onClose={() => setShareModalVisible(false)}
        url={canonicalUrl(event)}
        contentKind={isRsvp ? "rsvp_event" : "event"}
        title={event.name}
        description={event.description.slice(0, 200)}
      />

      {acquisitionState.kind === "current" && waitlistTicket !== null ? (
        <React.Suspense fallback={null}>
          <JoinWaitlistSheet
            visible
            eventId={event.id}
            ticket={waitlistTicket}
            onClose={() => setWaitlistTicketId(null)}
            currency={event.currency ?? null}
          />
        </React.Suspense>
      ) : null}

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={dismissToast}
          preservePageFocusOnWeb={toast.preservePageFocus}
          onPresented={toast.preservePageFocus ? revealDayChooser : undefined}
        />
      </View>

      {/* ORCH-1342 — the ONE web install gate. Conditionally rendered so the
          lazy chunk fetches ONLY on the first open (hidden ⇒ nothing in the
          tree — the COMMS-0084 no-residue posture holds by construction). */}
      {SHOW_PRE_PURCHASE_APP_BOX && acquisitionState.kind === "current" ? (
        <>
          {gateVisible ? (
            <React.Suspense fallback={null}>
              <SeeWhosGoingGate
                visible={gateVisible}
                onClose={() => setGateVisible(false)}
                entity={gateEntity}
                eventId={event.id}
                guestSample={socialProofQuery.data?.sample ?? []}
                palette={palette}
                theme={resolvedTheme}
              />
            </React.Suspense>
          ) : null}
        </>
      ) : null}
      {brandMessage.overlays}
      {brand?.id && followByEmailOpen ? (
        <React.Suspense fallback={null}>
          <FollowByEmailSheet
            visible={followByEmailOpen}
            brandId={brand.id}
            brandName={brand.displayName}
            onClose={() => setFollowByEmailOpen(false)}
            onSent={() => setFollowEmailPending(true)}
          />
        </React.Suspense>
      ) : null}
      <SimpleConfirmDialog
        visible={followSignInOpen}
        onClose={() => setFollowSignInOpen(false)}
        onConfirm={() => {
          setFollowSignInOpen(false);
          const resume =
            typeof brand?.slug === "string" && brand.slug.length > 0
              ? `/b/${brand.slug}`
              : `/e/${event.brandSlug}/${event.eventSlug}`;
          router.push(`/auth?next=${encodeURIComponent(resume)}` as never);
        }}
        title={`Sign in to follow ${brand?.displayName ?? "this brand"}`}
        description="Hear about new dates first."
        confirmLabel="Sign in"
        cancelLabel="Not now"
        testID="public-event-follow-signin"
      />
      <SimpleConfirmDialog
        visible={followUnfollowOpen}
        onClose={() => setFollowUnfollowOpen(false)}
        onConfirm={() => {
          void brandFollow
            .unfollow()
            .then(() => {
              setFollowUnfollowOpen(false);
              showToast(`Unfollowed ${brand?.displayName ?? "brand"}.`);
            })
            .catch(() => {
              showToast("Couldn't update. Try again.");
            });
        }}
        title={`Following ${brand?.displayName ?? "this brand"}`}
        description="Stop hearing about new dates from this brand."
        confirmLabel="Unfollow"
        cancelLabel="Cancel"
        destructive
        confirmLoading={brandFollow.isPending}
        testID="public-event-unfollow"
      />
    </View>
  );
};

const styles = StyleSheet.create({
  dayNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
  },
  dayNoticeText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "700" },
  dayNoticeUndo: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  dayNoticeUndoText: { fontSize: 14, fontWeight: "800" },
  host: {
    flex: 1,
    position: "relative",
  },
  banner: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  bannerText: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  // ORCH-1167 — the floating Get-tickets bar wrapper (phone, off-screen-box only).
  floatWrap: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 24,
    zIndex: 6,
  },
  flyerActionRow: { flexDirection: "row", gap: 8 },
  flyerAction: {
    flex: 1,
    minHeight: 44,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  flyerActionText: { fontSize: 13.5, fontWeight: "700" },
  // ORCH-1167-R2 (change 5) — the DESKTOP sticky right-panel frame hosting the
  // EventTicketBox (mirrors the trip page's deskPanel pattern).
  deskPanel: {
    borderRadius: 22,
    borderWidth: 1,
    overflow: "hidden",
  },
  deskAccent: {
    height: 4,
  },
  deskInner: {
    padding: 20,
  },
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingBottom: 24,
    paddingHorizontal: 16,
    zIndex: 5,
  },
  // issue #2101 — the restricted-sale notice sits above the floating bar on
  // phone and above the desktop bottom gutter. `box-none` keeps the page fully
  // scrollable behind it.
  accessNoticeWrap: {
    position: "absolute",
    left: 16,
    right: 16,
    zIndex: 7,
  },
  // issue #4420 — on desktop the notice sits over the bottom-right glass bar.
  // `left: "auto"` (not undefined) so the phone inset of 16 is really dropped:
  // a style merge ignores undefined, which pinned the notice bottom-left.
  accessNoticeDesktop: { left: "auto", right: 28, width: 440, maxWidth: "90%" },
  // ORCH-1295 [chip-in-post-payment-polish] — BUG 1 post-payment web return banner.
  // Pinned top, above the parallax chrome (zIndex 6 in the shell), dismissible.
  returnBannerWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    zIndex: 20,
  },
  returnBannerCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  returnBannerText: { flex: 1, minWidth: 0 },
  returnBannerTitle: { fontSize: 15, fontWeight: "900", letterSpacing: -0.2 },
  returnBannerBody: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    marginTop: 3,
  },
  returnBannerClose: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  returnBannerCloseText: { fontSize: 16, fontWeight: "800" },
  // ORCH-1295 — BUG 2 injected phone field wrapper (matches the RSVP form's field
  // label spacing so the country-picker input aligns with the name/email fields).
});
