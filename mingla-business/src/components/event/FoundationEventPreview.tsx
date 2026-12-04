/**
 * FoundationEventPreview — ORCH-1167 [event-page-canonical] thin wrapper.
 *
 * Was (ORCH-1138 Leg 2): the buyer-web + business in-app FOUNDATION render that
 * forked the event-page body in mingla-business/src (a SELECTABLE tier radiogroup
 * + route-out CTA), NOT shared with the consumer fork.
 *
 * Now (ORCH-1167): a THIN WRAPPER around the ONE shared, shell-agnostic
 * `EventOfferingBody` (@mingla/offering-rendering). This wrapper owns ONLY the
 * surface scaffold: it composes the shared `ParallaxCoverShell` (pinned parallax
 * cover + body-level fixed X·Share·Mute chrome + responsive desktop sticky shell,
 * with a raw RN ScrollView as the scroll host) AROUND the shared body, which now
 * carries the canonical 9-section structure incl. the INLINE on-page ticket box
 * (per-tier steppers + live Σ-all-in running total + in-box Proceed). The cover is
 * section 1 (the shell's pinned sibling); the inline box is section 5 (inside the
 * body); the floating Get-tickets bar (section 9) is rendered by the adapter
 * (PublicEventPage) as a pinned overlay.
 *
 * WHY this still lives in the APP layer (not the package): the shared event body is
 * a DEPENDENCY of @mingla/offering-rendering (offering-rendering imports
 * offeringSurfaceStyles/types FROM the same package). Composing ParallaxCoverShell
 * (offering-rendering) + the body (offering-rendering) + the brand-app Icon belongs
 * in the app layer, which imports both packages freely. The shared body itself is
 * pure (I-MOR-0827); this wrapper is the surface seam.
 *
 * Anon-tolerant: no useAuth, no fetch. The adapter (PublicEventPage) owns state +
 * cart navigation. Android: opaque glass via the foundation primitives.
 */

import React from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import {
  type OfferingVariant,
  type PublicBrandProps,
  type PublicEventProps,
  type RefundPolicyReadState,
  type ResolvedTheme,
  type SocialProofSummary,
  type ThemePalette,
  type FollowerCountLabels,
} from "@mingla/offering-rendering";
import {
  EventOfferingBody,
  normalizeCityCountry,
  ParallaxCoverShell,
  useResponsiveLayout,
} from "@mingla/offering-rendering";
// issue #3281 S2 — each ticket/package/option's add-ons (EXPO_PUBLIC_FF_EXTRAS_ENABLED; off = no slot).
import { publicAddOnsSlot } from "../addOns/publicAddOnsSlot";
import type { OfferingAddOnsSlot } from "@mingla/offering-rendering/OfferingAddOnsBlock";
export interface FoundationEventPreviewProps {
  event: PublicEventProps;
  brand: PublicBrandProps | null;
  variant: OfferingVariant;
  /** I-PAID-SUPPLY gate (ORCH-1076) — false → inline box + CTA disabled. */
  bookable: boolean;
  palette: ThemePalette;
  theme: ResolvedTheme;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  onShare: () => void;
  onOpenBrand?: (brandSlug: string) => void;
  /** issue #2468 — carries the stored coordinate, not just the text label.
   *  issue #2508 — plus the map app the guest picked in the shared chooser. */
  onOpenMaps?: (
    target: import("@mingla/offering-rendering").MapsOpenTarget,
    app?: import("@mingla/offering-rendering").MapsAppId,
  ) => void;
  /** issue #2508 — copies the gated address text. Absent ⇒ no copy button. */
  onCopyAddress?: (text: string) => void | Promise<void>;
  /** Server-proxied static map URL (privacy-gated upstream). null → text card. */
  staticMapUrl?: string | null;
  stateBanner?: React.ReactNode | null;
  stickyPanel?: React.ReactNode | null;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollViewLayout?: (event: LayoutChangeEvent) => void;
  /**
   * ORCH-1167 / R2 (change 4) — fires with the INLINE TICKET BOX (section 5)
   * layout (NOT the whole body), so the adapter hides the floating bar only once
   * the box itself scrolls on-screen and the bar stays pinned until then.
   */
  onDockLayout?: (event: LayoutChangeEvent) => void;
  safeAreaTop?: number;
  contentBottomInset?: number;
  /**
   * ORCH-1167-R2 (change 5) — desktop web only: omit the inline box from the body
   * (it's rendered in the sticky right panel instead). Phones/native pass false.
   */
  hideTicketBox?: boolean;
  /**
   * issue #2160 — PURE PASSTHROUGH to EventOfferingBody -> EventTicketBox, in
   * exactly the shape `hideTicketBox` above already uses.
   *
   * This file is NOT on the SPEC amendment's allowlist. It is touched because
   * it is the ONLY thing between PublicEventPage and the PHONE inline ticket
   * box, and the phone is the primary buyer surface: without these three lines
   * amendment §7(a) — "someone seeing ₦10,000 who picks both days pays ₦20,000,
   * and the page must make that unmistakable BEFORE checkout" — would be
   * desktop-only. No behaviour of this component changes; default null means an
   * omitted prop renders the identical tree.
   */
  pricingNote?: string | null;
  /** issue #2399 — app-owned first section inside the shared purchase card. */
  leadingPurchaseSection?: React.ReactNode | null;
  priceMultiplier?: number;
  purchaseReady?: boolean;
  purchaseBlockedLabel?: string | null;
  // ORCH-1167 — the inline ticket box state (LIFTED to the adapter for the cart).
  ticketQuantities: Record<string, number>;
  onChangeTicketQuantity: (ticketTypeId: string, qty: number) => void;
  /**
   * issue #3281 — the add-ons slot; the public page passes one that lets the
   * buyer pick add-ons under a chosen ticket. Omitted: the read-only list.
   */
  addOnsSlot?: OfferingAddOnsSlot | null;
  onProceedToCart: () => void;
  submitting?: boolean;
  /**
   * ORCH-1339 — passthrough of the pg_public_social_proof payload (adapter-
   * fetched) into the shared body's momentum unit. null → no unit.
   */
  socialProof?: SocialProofSummary | null;
  /**
   * ORCH-1342 — passthrough of the "See who's going" tap into the shared
   * body's momentum cluster (mirrors the socialProof passthrough). The adapter
   * wires it WEB-ONLY (Platform.OS === 'web'); absent ⇒ inert cluster, no
   * dead tap (DESIGN §1.5).
   */
  onSeeWhosGoing?: () => void;
  /**
   * issue #3284 — PURE PASSTHROUGH of the section 9 refund-terms read into the
   * shared body. Required, like the body's own prop, so no mount can forget it.
   */
  refundPolicyState: RefundPolicyReadState;
  /** issue #3284 — passthrough of the name guests are told to contact. */
  refundHostName?: string | null;
  /** #3682 — Presented-by Follow slot (adapter-owned FollowButton). */
  presentedByFollow?: React.ReactNode;
  presentedByFollowerCount?: number | null;
  presentedByFollowerCountLoading?: boolean;
  presentedByFollowerCountLabels?: FollowerCountLabels;
  /**
   * issue #4420 — false when the page pins the glass bottom bar (the public
   * route): the bar is then the one place to continue. Absent ⇒ true (the
   * Host app's own preview keeps the in-box Proceed).
   */
  inlineProceed?: boolean;
  /** issue #4420 — actions under the desktop flyer (Share). */
  desktopFlyerActions?: React.ReactNode;
  /** issue #4420 — Add to calendar; passed only with a real start and end. */
  onAddToCalendar?: () => void;
  testID?: string;
}

export const FoundationEventPreview: React.FC<FoundationEventPreviewProps> = ({
  event,
  brand,
  variant,
  bookable,
  palette,
  theme,
  muted,
  onToggleMute,
  onClose,
  onShare,
  onOpenBrand,
  onOpenMaps,
  onCopyAddress,
  staticMapUrl = null,
  stateBanner = null,
  stickyPanel = null,
  onScroll,
  onScrollViewLayout,
  onDockLayout,
  safeAreaTop = 0,
  contentBottomInset = 0,
  hideTicketBox = false,
  pricingNote = null,
  leadingPurchaseSection = null,
  priceMultiplier = 1,
  purchaseReady = true,
  purchaseBlockedLabel = null,
  ticketQuantities,
  onChangeTicketQuantity,
  addOnsSlot = publicAddOnsSlot,
  onProceedToCart,
  submitting = false,
  socialProof = null,
  onSeeWhosGoing,
  refundPolicyState,
  refundHostName,
  presentedByFollow,
  presentedByFollowerCount,
  presentedByFollowerCountLoading = false,
  presentedByFollowerCountLabels,
  inlineProceed = true,
  desktopFlyerActions = null,
  onAddToCalendar,
  testID,
}: FoundationEventPreviewProps) => {
  const { isDesktop } = useResponsiveLayout();
  void isDesktop; // ParallaxCoverShell owns the responsive two-column shell.

  const coverType: "image" | "video" | "gif" | null =
    event.coverMediaType === "video"
      ? "video"
      : event.coverMediaType === "gif"
        ? "gif"
        : event.coverMediaUrl !== null
          ? "image"
          : null;

  // ORCH-1167-R2 (change 4) — onDockLayout now fires from the INLINE TICKET BOX
  // (section 5) via the body's onTicketBoxLayout, NOT from a wrapper around the
  // whole body. Anchoring on the body top hid the floating bar right after the
  // cover (the regression); anchoring on the box keeps the bar pinned until the
  // box is actually in view. On desktop the box is in the sticky panel, so the
  // inline box is hidden (hideTicketBox) and the float bar is hidden by the
  // adapter anyway.
  const body = (
    <EventOfferingBody
      addOns={addOnsSlot}
      event={event}
      brand={brand}
      variant={variant}
      bookable={bookable}
      palette={palette}
      theme={theme}
      ticketQuantities={ticketQuantities}
      onChangeTicketQuantity={onChangeTicketQuantity}
      onProceedToCart={onProceedToCart}
      onOpenBrand={onOpenBrand}
      onOpenMaps={onOpenMaps}
      onCopyAddress={onCopyAddress}
      staticMapUrl={staticMapUrl}
      submitting={submitting}
      onTicketBoxLayout={onDockLayout}
      hideTicketBox={hideTicketBox}
      pricingNote={pricingNote}
      leadingPurchaseSection={leadingPurchaseSection}
      priceMultiplier={priceMultiplier}
      purchaseReady={purchaseReady}
      purchaseBlockedLabel={purchaseBlockedLabel}
      // ORCH-1339 — cross-entity social proof (adapter-fetched, props-only).
      socialProof={socialProof}
      // ORCH-1342 — web-only "See who's going" → install gate (adapter-wired).
      onSeeWhosGoing={onSeeWhosGoing}
      // issue #3284 — section 9 refund terms (adapter-mapped, props-only).
      refundPolicyState={refundPolicyState}
      refundHostName={refundHostName}
      presentedByFollow={presentedByFollow}
      presentedByFollowerCount={presentedByFollowerCount}
      presentedByFollowerCountLoading={presentedByFollowerCountLoading}
      presentedByFollowerCountLabels={presentedByFollowerCountLabels}
      // issue #4420 — the title lives on the cover in the premium frame.
      identityOnCover
      inlineProceed={inlineProceed}
      onAddToCalendar={onAddToCalendar}
      testID="orch-1167-event-body"
    />
  );

  // issue #4420 — the cover identity: date · city eyebrow, the title in the
  // host font, and "Presented by <brand>".
  const city =
    normalizeCityCountry(event.venueName) ?? normalizeCityCountry(event.address);
  const coverIdentity = {
    eyebrow: [
      event.dateLine,
      event.format === "online" ? "Online" : city,
    ],
    title: event.name.length > 0 ? event.name : "Untitled event",
    presenter:
      brand !== null && (brand.displayName ?? "").trim().length > 0
        ? { name: brand.displayName ?? "", photo: brand.photo ?? null }
        : null,
  };

  return (
    <ParallaxCoverShell
      // issue #4420 — the Seth-approved premium public-page frame.
      frame="premium"
      coverIdentity={coverIdentity}
      desktopFlyerActions={desktopFlyerActions}
      palette={palette}
      // issue #1023 (Seth, 7 Nov): the theme motion plays in every lifecycle
      // state; #1902's closed-state animation suppression is lifted.
      theme={theme}
      coverMediaUrl={event.coverMediaUrl}
      coverMediaType={coverType}
      coverHue={event.coverHue}
      // issue #868 [cover-gallery] — ADDITIONAL image/GIF gallery items.
      galleryImages={event.coverGallery}
      heroAccessibilitySubject={event.name}
      coverMediaAlt={event.coverMediaAlt}
      entranceAnimationKey={`event:${event.id}`}
      muted={muted}
      onToggleMute={onToggleMute}
      showMute={coverType === "video"}
      onClose={onClose}
      onShare={onShare}
      // ORCH-1159 — hide the floating X on web (preserved). Native keeps it.
      hideCloseOnWeb
      stateBanner={stateBanner}
      stickyPanel={stickyPanel}
      contentBottomInset={contentBottomInset}
      safeAreaTop={safeAreaTop}
      onScroll={onScroll}
      onScrollViewLayout={onScrollViewLayout}
      testID={testID}
    >
      {body}
    </ParallaxCoverShell>
  );
};

export default FoundationEventPreview;
