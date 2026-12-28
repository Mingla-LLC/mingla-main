/**
 * J-E13 — Event Detail screen.
 *
 * Route: /event/{id} (id = LiveEvent.id `le_<ts36>` or DraftEvent.id `de_<ts36>`)
 *
 * Founder-side screen showing event KPIs, ticket types, and recent
 * activity. Drafts redirect to /event/{id}/edit (drafts have no detail).
 *
 * #3872 round 2: compact header (thumb, status, name, date, city) → action
 * grid (Scan tickets full width, then Scanners, Orders, Guests, Promote,
 * Insights, Group chat, Door sales, Reconciliation, Public page, Brand
 * page; no Blasts tile) → revenue card
 * → ticket types section → recent activity section.
 *
 * 9a renders zero KPIs / empty activity feed (orderStore lands in 9c).
 *
 * Per Cycle 9 spec §3.A.2.
 */

import { useEventTicketSplit } from "../../../src/hooks/useEventTicketSplit";
import { useEventOfferUsage } from "../../../src/hooks/useEventOfferUsage";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import {
  color,
  radius,
  space,
} from "../../../src/constants/designSystem";
import {
  useLiveEventStore,
  type LiveEvent,
} from "../../../src/store/liveEventStore";
import { useDraftById } from "../../../src/store/draftEventStore";
import { eventGuestCount, isCompOrder } from "../../../src/utils/compOrders";
import { useScanStore } from "../../../src/store/scanStore";
import { useEventEditLogStore } from "../../../src/store/eventEditLogStore";
import { formatDraftDateLine } from "../../../src/utils/eventDateDisplay";
import { eventUnpublishFailureCopy } from "../../../src/utils/eventUnpublishFailureCopy";
import {
  deriveEventPhase,
  deriveLiveStatus,
  withActiveDateFirst,
} from "../../../src/utils/eventLifecycle";
import { formatCurrency, currencyCodeOrNull } from "../../../src/utils/currency";
import { minglaFeeTakenCents } from "../../../src/utils/minglaFeeTaken";
import { summarizeEventMoney } from "../../../src/utils/moneySummary";
import { eventPublicUrl } from "../../../src/constants/publicUrls";

// Cycle 17d Stage 2 §F.4 — ActivityEvent type + activityRowKey + helpers
// extracted to ../../../src/components/event/EventDetailActivityRow.tsx.

import { ConfirmDialog } from "../../../src/components/ui/ConfirmDialog";
import { EmptyState } from "../../../src/components/ui/EmptyState";
import { EventCoverMedia } from "../../../src/components/ui/EventCoverMedia";
import { GlassCard } from "../../../src/components/ui/GlassCard";
import { ListRow } from "../../../src/components/ui/ListRow";
import { IconChrome } from "../../../src/components/ui/IconChrome";
import { ShareModal, offeringShareability, shareRefusalOffersVisibility } from "../../../src/components/ui/ShareModal";
import type { ShareEntityKind } from "@mingla/sharing";
import { Toast } from "../../../src/components/ui/Toast";
import { TopBar } from "../../../src/components/ui/TopBar";

import { ActionTile } from "../../../src/components/event/ActionTile";
import { DesktopColumns } from "../../../src/components/ui/DesktopCanvas";
import { useResponsiveLayout } from "../../../src/hooks/useResponsiveLayout";
import { EndSalesSheet } from "../../../src/components/event/EndSalesSheet";
import {
  EventDetailActivityRow,
  activityRowKey,
  type ActivityEvent,
} from "../../../src/components/event/EventDetailActivityRow";
import { EventDetailHeroStatusPill } from "../../../src/components/event/EventDetailHeroStatusPill";
import { EventDetailKpiCard } from "../../../src/components/event/EventDetailKpiCard";
import { EventDetailTicketTypeRow } from "../../../src/components/event/EventDetailTicketTypeRow";
import type { EventManageMenuProps } from "../../../src/components/event/EventManageMenu";
import { ReconciliationCtaTile } from "../../../src/components/event/ReconciliationCtaTile";
import {
  eventGridSections,
  type EventGridTileKey,
} from "../../../src/components/event/eventGridTiles";
import { useCurrentBrandStore } from "../../../src/store/currentBrandStore";
import { useCurrentBrandRole } from "../../../src/hooks/useCurrentBrandRole";
import { useEventDoorSales } from "../../../src/hooks/useEventDoorSales";
import { SignedInNotFoundNotice } from "../../../src/components/auth/SignedInNotFoundNotice";
// #3259 — names the signed-in account on the not-found branch below.
import { useSwitchAccount } from "../../../src/hooks/useSwitchAccount";
import { useSuccessfulBusinessRecentOpen } from "../../../src/hooks/useBusinessRecent";
import { useManagedEventRoute } from "../../../src/hooks/useManagedEventRoute";
import { routeForEventRow } from "../../../src/utils/routeForEventRow";
// issue #3237 — the one-shot "Published. It's live." banner after a publish.
import { useJustPublishedArrival } from "../../../src/hooks/useJustPublishedArrival";
import { LazyPublishedBanner } from "../../../src/components/offering/LazyPublishedBanner";
import { publishedEventBannerKind } from "../../../src/components/offering/publishedBannerCopy";
import {
  useCancelBusinessEvent,
  useEndBusinessEventTicketSales,
} from "../../../src/hooks/useBusinessEvents";
import { useEventBuyerNoticeStatus } from "../../../src/hooks/useEventBuyerNoticeStatus";
import { useEventOrders } from "../../../src/hooks/useEventOrders";
// #4928 S3 — Unfinished checkouts: the tile shows only while someone is waiting.
import { useUnfinishedTileCount } from "../../../src/hooks/useUnfinishedTileCount";
import {
  cancelDialogDescription,
  cancelDoneToast,
  cancelEventDoneToast,
  knownPaidOrderCount,
  nothingSoldIsKnown,
  nothingToRefundIsKnown,
} from "../../../src/utils/cancelEventCopy";
import { useOfferingPayoutMoney } from "../../../src/hooks/useOfferingPayoutMoney";
import { canPerformAction } from "../../../src/utils/permissionGates";
import { isScannerOnlyRank } from "../../../src/utils/navTabGate";
import {
  busiestNightSoldByTicketType,
  isPerNightCapacity,
} from "../../../src/utils/perNightCapacity";
import {
  duplicateBusinessEventAsDraft,
  unpublishBusinessEventToDraft,
} from "../../../src/services/businessEvents";

// #4557 — who can see this event, under the date; loads on demand.
// Declared here, not in a shared wrapper: a wrapper both screens import would
// be hoisted into the eager web boot chunk.
const VisibilityControl = React.lazy(
  () => import("../../../src/components/event/OfferingVisibilityControl"),
);

// #4420 — the manage menu opens on intent. The Hub events list already loads it
// with import(); a static import here made it reachable from two chunks, so
// Metro hoisted it into the eager `__common` boot chunk. The screen preloads it
// on mount so the first tap does not wait on the chunk.
const loadEventManageMenu = () =>
  import("../../../src/components/event/EventManageMenu");
const DeferredEventManageMenu = React.lazy(async () => ({
  default: (await loadEventManageMenu()).EventManageMenu,
}));
function EventManageMenu(props: EventManageMenuProps): React.ReactElement {
  return (
    <React.Suspense fallback={null}>
      <DeferredEventManageMenu {...props} />
    </React.Suspense>
  );
}

const CANCEL_PROCESSING_MS = 1200;
const cancelSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ----- Status derivation (mirrors EventListCard) -------------------
//
// Cycle 13: deriveLiveStatus extracted to src/utils/eventLifecycle.ts so the
// new reconciliation route can share the same predicate (Const #2 — one owner
// per truth). The util returns 4 states (live/upcoming/past/cancelled); this
// screen collapses cancelled→past for the HeroStatusPill's existing 3-state
// ENDED treatment (no UX change).

type EventStatus = "live" | "upcoming" | "past";

const deriveScreenStatus = (event: LiveEvent): EventStatus => {
  // issue #4677 C: the one phase owner (reads the end time; no 24h window).
  const lifecycle = deriveLiveStatus(event);
  return lifecycle === "cancelled" ? "past" : lifecycle;
};

// #4514 — the "Guest questions" tile, its data hook and the attach sheet load
// on demand through the one forms owner, so none of it is in the eager Host
// web bundle. While the chunk loads, the cell shows the labelled, disabled tile
// (a moment, never a dead tap).
const GuestQuestionsTile = React.lazy(() =>
  import("../../../src/components/forms/formsOwner").then((m) => ({
    default: m.GuestQuestionsTile,
  })),
);
const guestQuestionsTileLoading = (
  <ActionTile fill disabled icon="list" label="Guest questions" sub="Loading…" onPress={() => undefined} />
);

// #5023 — the City report tile loads on demand (route-local, so it stays out of the boot chunk).
const CityReportTile = React.lazy(() =>
  import("../../../src/components/cityReport/CityReportChunk").then((m) => ({ default: m.CityReportTile })),
);

export default function EventDetailScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const { isWideDesktop } = useResponsiveLayout();
  const router = useRouter();
  const { signedInEmail, onSwitchAccount } = useSwitchAccount();
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : null;
  // #4420 — warm the manage menu's chunk so the first tap opens it at once.
  useEffect(() => {
    void loadEventManageMenu().catch(() => undefined);
  }, []);

  // ----- Resolve event -------------------------------------------
  const routeEvent = useManagedEventRoute(id);
  const resolvedLiveEvent = routeEvent.event;
  const draftEvent = useDraftById(id);
  const brand = routeEvent.brand;
  const isServerBackedEvent = routeEvent.isServerBacked;

  // Cycle 13a J-T6 G1: gate Edit / End sales / Cancel / Delete on EDIT_EVENT.
  // Hook ordering: ALL hooks run on every render before any early-return shell.
  const currentBrandRole = useCurrentBrandRole(brand?.id ?? null);
  const canEditEvent = canPerformAction(currentBrandRole.rank, "EDIT_EVENT");
  const canShowListingInsights =
    !currentBrandRole.isLoading &&
    !currentBrandRole.isError &&
    currentBrandRole.role !== null &&
    !isScannerOnlyRank(currentBrandRole.rank);

  // #3872 — the Promote hub entry shows only for brands in the creator-gigs
  // or referrals rollout (same rank gate as the brand page rows). Loaded
  // lazily so the event route does not carry the program services.
  const [promoteEnabled, setPromoteEnabled] = useState(false);
  const promoteBrandId = brand?.id ?? null;
  useEffect(() => {
    if (promoteBrandId === null || currentBrandRole.rank < 20) {
      setPromoteEnabled(false);
      return;
    }
    let active = true;
    // One lazy owner for all program code (see creatorProgramOwner.ts).
    const program = import("../../../src/components/programs/creatorProgramOwner");
    void Promise.all([
      program.then((mod) => mod.fetchCreatorGigsAccess(promoteBrandId)).catch(() => false),
      program.then((mod) => mod.fetchReferralAccess(promoteBrandId)).catch(() => false),
    ]).then(([creators, referrals]) => {
      if (active) setPromoteEnabled(creators || referrals);
    });
    return () => {
      active = false;
    };
  }, [promoteBrandId, currentBrandRole.rank]);

  // #3872 round 2 — the Promote tile shows what is running for this event
  // ("1 gig · 2 interested"), read from brand_promotion_overview.
  // The tile words come from the program's `promoteTileStatus`; "Get it
  // seen" is what it says for no overview (loading, failed or none).
  const [promoteStatus, setPromoteStatus] = useState("Get it seen");
  const promoteListingId = routeEvent.event?.id ?? null;
  useEffect(() => {
    if (!promoteEnabled || promoteBrandId === null || promoteListingId === null) {
      setPromoteStatus("Get it seen");
      return;
    }
    let active = true;
    void import("../../../src/components/programs/creatorProgramOwner")
      .then(async (mod) => {
        const overview = await mod
          .fetchPromotionOverview(promoteBrandId, {
            kind: "event",
            id: promoteListingId,
          })
          .catch(() => null);
        if (active) setPromoteStatus(mod.promoteTileStatus(overview));
      })
      .catch(() => {
        if (active) setPromoteStatus("Get it seen");
      });
    return () => {
      active = false;
    };
  }, [promoteEnabled, promoteBrandId, promoteListingId]);

  // Get it seen, the Promote tile and Manage → Promote all open Blast ›
  // Overview for this event. Blast reads the current brand, so set it first.
  const setCurrentBrandId = useCurrentBrandStore((s) => s.setCurrentBrandId);
  const handleGetSeen = useCallback((): void => {
    if (promoteBrandId === null || promoteListingId === null) return;
    setCurrentBrandId(promoteBrandId);
    void import("../../../src/components/programs/creatorProgramOwner").then(
      (mod) => {
        router.push(
          mod.blastOverviewHref({ kind: "event", id: promoteListingId }) as never,
        );
      },
    );
  }, [promoteBrandId, promoteListingId, router, setCurrentBrandId]);

  // ----- Defensive: draft → redirect to edit ---------------------
  useEffect(() => {
    if (id === null) return;
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/event/${routeEvent.replacementEventId}` as never);
      return;
    }
    if (resolvedLiveEvent === null && draftEvent !== null) {
      router.replace(`/event/${id}/edit` as never);
      return;
    }
    // issue #3827 — an RSVP opened here (an old link, a notification, an
    // enquiry) belongs on its own dashboard: this ticketed screen counts
    // ticket orders ("0 guests") and its Edit opens the ticketed editor.
    if (resolvedLiveEvent?.event_type === "rsvp") {
      router.replace(routeForEventRow({ id, event_type: "rsvp" }) as never);
    }
  }, [id, routeEvent.replacementEventId, resolvedLiveEvent, draftEvent, router]);

  // ----- State ---------------------------------------------------
  // issue #3237 — true once, straight after this event was published.
  // #3645 — and no longer once it is returned to draft or cancelled.
  const publishedArrival = useJustPublishedArrival(
    id,
    resolvedLiveEvent?.status,
  );
  // Stable across renders, so the Share handler keeps one identity.
  const isPublishArrivalPress = publishedArrival.isArrivalPress;
  const [shareModalVisible, setShareModalVisible] = useState<boolean>(false);
  const [manageMenuVisible, setManageMenuVisible] = useState<boolean>(false);
  const [endSalesVisible, setEndSalesVisible] = useState<boolean>(false);
  const [cancelDialogVisible, setCancelDialogVisible] = useState<boolean>(false);
  const [cancelSubmitting, setCancelSubmitting] = useState<boolean>(false);
  // #4931 — read while the dialog is open; anything but a known yes says nothing.
  const guestsToldOfCancel = useEventBuyerNoticeStatus(
    cancelDialogVisible && typeof id === "string" ? id : null,
  )?.cancelLive === true;
  const [toast, setToast] = useState<{
    visible: boolean;
    message: string;
    action?: { label: string; onPress: () => void };
  }>({
    visible: false,
    message: "",
  });
  // #4764 - the share refusal's "Who can see it" opens the visibility sheet.
  const [visibilityOpenRequest, setVisibilityOpenRequest] = useState<number>(0);

  // ----- Mutations ----------------------------------------------
  const updateLifecycle = useLiveEventStore((s) => s.updateLifecycle);
  const cancelServerEvent = useCancelBusinessEvent();
  const endServerTicketSales = useEndBusinessEventTicketSales();
  const event = resolvedLiveEvent;
  useSuccessfulBusinessRecentOpen({
    brandId: brand?.id ?? event?.brandId ?? null,
    entityType: "event", entityId: event?.serverEventId ?? id,
    // issue #3827 — an RSVP is recorded by its own dashboard after the hand-over.
    ready: event !== null && event.event_type !== "rsvp" && draftEvent === null && routeEvent.replacementEventId === null,
    title: event?.name, coverUrl: event?.coverMediaUrl,
    coverPosterUrl: event?.coverMediaPosterUrl, coverType: event?.coverMediaType,
    status: event?.status,
  });

  // ----- Handlers -------------------------------------------------
  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/hub/events" as never);
    }
  }, [router]);

  // #2589 — Share is offered only for an offering the public can actually
  // resolve. Creating a share for a private or unpublished one 404s, and that
  // 404 reached the sheet as a generic failure with a Retry that could never
  // work. Refuse the tap and say what to do instead.
  const shareability = useMemo(
    () => offeringShareability({
      visibility: resolvedLiveEvent?.visibility ?? null,
      publishedAt: resolvedLiveEvent?.publishedAt ?? null,
      status: resolvedLiveEvent?.status ?? null,
    }),
    [resolvedLiveEvent?.visibility, resolvedLiveEvent?.publishedAt, resolvedLiveEvent?.status],
  );
  // #2589 — the sheet's kind was hardcoded to "event". An RSVP offering shared
  // under that kind makes the share edge query `event_type = 'event'`, find
  // nothing, and return the SAME 404 as an unpublished offering. Derive it.
  const shareContentKind: ShareEntityKind = resolvedLiveEvent?.event_type === "rsvp"
    ? "rsvp_event"
    : resolvedLiveEvent?.event_type === "trip"
      ? "trip"
      : resolvedLiveEvent?.event_type === "experience"
        ? "experience"
        : "event";

  const handleShareOpen = useCallback((): void => {
    // #3645 — publishing never opens the share sheet by itself.
    if (isPublishArrivalPress()) return;
    if (!shareability.shareable) {
      // #4764 F1 — the button only when it can open the row's sheet.
      const offersVisibility = shareRefusalOffersVisibility(shareability, {
        canEdit: canEditEvent,
        past: resolvedLiveEvent !== null && deriveScreenStatus(resolvedLiveEvent) === "past",
        rowShown:
          resolvedLiveEvent !== null &&
          (resolvedLiveEvent.event_type === undefined || resolvedLiveEvent.event_type === "event"),
      });
      setToast({
        visible: true,
        message: shareability.reason,
        ...(offersVisibility
          ? {
              action: {
                label: "Who can see it",
                onPress: () => setVisibilityOpenRequest((n) => n + 1),
              },
            }
          : {}),
      });
      return;
    }
    setShareModalVisible(true);
  }, [shareability, isPublishArrivalPress, canEditEvent, resolvedLiveEvent]);

  const handleManageOpen = useCallback((): void => {
    // ORCH-1136 F-2: never a silent dead tap (Const #1). EventManageMenu
    // requires a non-null brand and the line-841 mount gates on
    // `brand !== null` (ORCH-0862 unmount-on-close — preserved). When the
    // brand hasn't resolved yet, give explicit feedback instead of entering a
    // no-op state that mounts nothing.
    if (brand === null) {
      setToast({ visible: true, message: "Loading brand… tap again in a moment." });
      return;
    }
    setManageMenuVisible(true);
  }, [brand]);

  const handleManageClose = useCallback((): void => {
    setManageMenuVisible(false);
  }, []);

  const handleEdit = useCallback((): void => {
    if (id !== null) {
      // Cycle 9b-2: EventDetail is live-only (drafts redirect before
      // reaching here). Always route with ?mode=edit-published so
      // edit.tsx renders the focused EditPublishedScreen instead of
      // the create wizard (which would bounce to home for non-drafts).
      router.push(`/event/${id}/edit?mode=edit-published` as never);
    }
  }, [id, router]);

  const handleViewPublic = useCallback((): void => {
    if (resolvedLiveEvent !== null) {
      router.push(
        `/e/${resolvedLiveEvent.brandSlug}/${resolvedLiveEvent.eventSlug}` as never,
      );
    }
  }, [resolvedLiveEvent, router]);

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  // ----- Action grid handlers -----------------------------------
  // Cycle 11 — SUBTRACT toast (Const #8) and route to scanner camera.
  const handleScanTickets = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/scanner` as never);
    }
  }, [router, id]);

  const handleScanners = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/scanners` as never);
    }
  }, [router, id]);

  const handleOrders = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/orders` as never);
    }
  }, [router, id]);

  const handleGuests = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/guests` as never);
    }
  }, [router, id]);

  const handleBrandPage = useCallback((): void => {
    if (brand !== null) {
      router.push(`/brand/${brand.id}` as never);
    }
  }, [brand, router]);

  // Cycle 12 — J-D1 Door Sales action tile handler.
  const handleDoorSales = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/door` as never);
    }
  }, [router, id]);

  // Cycle 13 — J-R1 Reconciliation action tile handler (DEC-095 D-13-1).
  const handleReconciliation = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/reconciliation` as never);
    }
  }, [router, id]);

  // ----- Lifecycle handlers (9b-1) -------------------------------
  const handleEndSalesOpen = useCallback((): void => {
    setEndSalesVisible(true);
  }, []);

  const handleEndSalesConfirm = useCallback(async (): Promise<void> => {
    if (isServerBackedEvent) {
      if (event === null) return;
      try {
        await endServerTicketSales.endTicketSales({
          eventId: event.id,
          brandId: event.brandId,
        });
        setEndSalesVisible(false);
        showToast("Ticket sales ended.");
      } catch {
        showToast("Could not end ticket sales. Try again.");
      }
      return;
    }
    if (id !== null) {
      updateLifecycle(id, { endedAt: new Date().toISOString() });
    }
    setEndSalesVisible(false);
    showToast("Ticket sales ended.");
  }, [id, isServerBackedEvent, event, endServerTicketSales, updateLifecycle, showToast]);

  const handleCancelDialogOpen = useCallback((): void => {
    setCancelDialogVisible(true);
  }, []);

  // #3645 — "is it known that nothing was sold?" is worked out further down
  // (it needs the orders read); the cancel handler reads the latest answer.
  const nothingSoldRef = useRef<boolean>(false);
  // #3645 — paid orders the cancel queues for refund; null = not known.
  const paidOrderCountRef = useRef<number | null>(null);
  const handleCancelConfirm = useCallback(async (): Promise<void> => {
    if (id === null) return;
    if (isServerBackedEvent) {
      if (event === null) return;
      setCancelSubmitting(true);
      try {
        await cancelServerEvent.cancelEvent({
          eventId: event.id,
          brandId: event.brandId,
        });
        setCancelDialogVisible(false);
        // #3645 — "Refunds are with Mingla for review" only when paid orders
        // are known to exist; otherwise the plain confirmation.
        showToast(cancelDoneToast(paidOrderCountRef.current));
        // ORCH-0862: do NOT navigate post-cancel. Re-rendering in place via
        // the cache-invalidate refetch avoids the iOS UIKit dismiss-race
        // freeze (the prior post-cancel route swap raced the 200ms Modal
        // exit + iOS UIViewController dismissal). Mirrors the hub-list flow
        // that ships today and is proven to dismiss cleanly. Status pill
        // flips to ENDED.
      } catch {
        showToast("Could not cancel event. Try again.");
      } finally {
        setCancelSubmitting(false);
      }
      return;
    }
    // 1.2s simulated processing per spec §3.0.1 Q-9-3.
    await cancelSleep(CANCEL_PROCESSING_MS);
    updateLifecycle(id, {
      status: "cancelled",
      cancelledAt: new Date().toISOString(),
    });
    setCancelDialogVisible(false);
    // #3645 — an event that only exists on this device has no orders on
    // Mingla, so there is nothing to refund and nothing more to say.
    showToast(cancelEventDoneToast(nothingSoldRef.current, "Event cancelled."));
    // ORCH-0862: see comment above — no navigation; screen re-renders in place.
  }, [id, isServerBackedEvent, event, cancelServerEvent, updateLifecycle, showToast]);

  const handleDeleteDraftStub = useCallback((): void => {
    // Cycle 9b-1 EventDetail is for LIVE events only — draft delete is
    // wired in events.tsx parent. EventDetail's manage menu wiring sees
    // status !== "draft" so this won't be invoked, but the prop is
    // required by the menu's interface.
    showToast(
      "Draft delete not available from Event Detail. Use Events tab.",
    );
  }, [showToast]);

  const handleDuplicate = useCallback(async (): Promise<void> => {
    if (event === null || !isServerBackedEvent) {
      showToast("Save this event to Mingla before duplicating it.");
      return;
    }
    try {
      const result = await duplicateBusinessEventAsDraft(event.serverEventId ?? event.id);
      showToast("Draft copy created.");
      router.push(`/event/${result.event.id}/edit` as never);
    } catch {
      showToast("Could not duplicate this event. Try again.");
    }
  }, [event, isServerBackedEvent, router, showToast]);

  const handleUnpublish = useCallback(async (): Promise<void> => {
    if (event === null || !isServerBackedEvent) return;
    try {
      const result = await unpublishBusinessEventToDraft(event.serverEventId ?? event.id);
      showToast("Event moved back to drafts.");
      router.replace(`/event/${result.event.id}/edit` as never);
    } catch (error) {
      // #3645 — the rejection is a bare PostgREST object, not an Error.
      showToast(eventUnpublishFailureCopy(error));
    }
  }, [event, isServerBackedEvent, router, showToast]);

  const eventOrdersQuery = useEventOrders(event?.id ?? null);
  // #4928 S3 — the Unfinished tile: ticketed events, marketing manager and up (never a scanner),
  // and only while at least one person is waiting (the count is 0 while the Mingla switch is off).
  const unfinishedWaiting = useUnfinishedTileCount({
    eventId: event !== null ? (event.serverEventId ?? event.id) : null,
    isTicketedEvent:
      isServerBackedEvent &&
      event !== null &&
      (event.event_type === undefined || event.event_type === "event"),
    role: currentBrandRole,
  });
  // #4830 — "12 of 50 free tickets given" per ticket, from the server.
  const offerUsageQuery = useEventOfferUsage(
    isServerBackedEvent ? (event?.id ?? null) : null,
  );
  // #4830 — the server's paid/free split per ticket ("2 paid, 1 free").
  const ticketSplitQuery = useEventTicketSplit(
    isServerBackedEvent ? (event?.id ?? null) : null,
  );
  const allOrderEntries = eventOrdersQuery.data ?? [];
  const ordersReady =
    eventOrdersQuery.status === "ready" ||
    eventOrdersQuery.status === "stale-error";
  const totalSoldCount = useMemo<number>(
    () =>
      allOrderEntries.reduce(
        (sum, order) => {
          if (order.status !== "paid" && order.status !== "refunded_partial") return sum;
          // issue #3827 — "sold" is sales only; guest-list tickets are not sold.
          if (isCompOrder(order)) return sum;
          return (
            sum +
            order.lines.reduce(
              (lineSum, line) => lineSum + Math.max(0, line.quantity - line.refundedQuantity),
              0,
            )
          );
        },
        0,
      ),
    [allOrderEntries],
  );
  // Cycle 12 — door sale KPIs (gated on event.inPersonPaymentsEnabled below
  // when rendering the J-D1 ActionTile). Per SPEC §4.5 selector pattern rule
  // (and dispatch §2.7 grep ban): NEVER subscribe to fresh-computation
  // selectors directly. Use raw entries + useMemo (mirrors soldCountByTier
  // pattern just above for orderStore).
  const doorSalesRead = useEventDoorSales(event?.id ?? null);
  const allDoorEntries = doorSalesRead.data ?? [];
  const doorSoldCount = useMemo<number>(() => {
    if (event === null) return 0;
    let count = 0;
    for (const sale of allDoorEntries) {
      if (sale.eventId !== event.id) continue;
      for (const line of sale.lines) {
        count += Math.max(0, line.quantity - line.refundedQuantity);
      }
    }
    return count;
  }, [allDoorEntries, event]);
  // #4830 — one owner for the Guests tile: live tickets on the event's orders
  // of any kind (comps and door sales included). A door sale has an order, so
  // the door ledger (doorSoldCount, Door tile only) is never added on top.
  const totalGuestCount = useMemo<number>(() => {
    if (event === null) return 0;
    return eventGuestCount(allOrderEntries.filter((o) => o.eventId === event.id));
  }, [allOrderEntries, event]);
  // #3645 — only when it is KNOWN that nobody holds a ticket do the cancel
  // dialog and toast say there is nothing to refund.
  const nothingSold = nothingSoldIsKnown({
    ordersStatus: eventOrdersQuery.status,
    onlineSoldCount: totalSoldCount,
    doorSoldCount,
    doorSalesEnabled: event?.inPersonPaymentsEnabled === true,
  });
  const paidOrderCount = knownPaidOrderCount(
    eventOrdersQuery.status,
    allOrderEntries,
  );
  const nothingToRefund = nothingToRefundIsKnown({
    ordersStatus: eventOrdersQuery.status,
    orders: allOrderEntries,
    doorSoldCount,
    doorSalesEnabled: event?.inPersonPaymentsEnabled === true,
  });
  useEffect(() => {
    nothingSoldRef.current = nothingSold;
    paidOrderCountRef.current = paidOrderCount;
  }, [nothingSold, paidOrderCount]);
  const moneySummary = useMemo(
    () =>
      summarizeEventMoney({
        expectedCurrency: event?.currency ?? brand?.defaultCurrency,
        orders:
          event === null
            ? []
            : allOrderEntries.filter((order) => order.eventId === event.id),
        doorSales:
          event === null
            ? []
            : allDoorEntries.filter((sale) => sale.eventId === event.id),
      }),
    [allDoorEntries, allOrderEntries, event],
  );
  const revenueGbp = moneySummary.onlineRevenue;
  // ORCH-0796 — online-only net to organiser, derived from real Stripe app-fee + refund
  // columns. Null when no online activity exists; KPI card renders that as 0 via its
  // existing hasData guard.
  const payoutGbp = moneySummary.onlineNetMajor;
  // #3645 PR10 — ledger paid-out / on-its-way for THIS event (finance_manager+).
  const offeringPayoutMoney = useOfferingPayoutMoney(
    brand?.id ?? null,
    event?.id ?? null,
    event?.currency ?? brand?.defaultCurrency ?? null,
  );
  // #4928 Decision 5 — the money card names what Mingla actually took (the
  // 4.5% application fee on each order), not pricing_breakdown.absorbed, which
  // also counted VAT the host never paid Mingla. Omitted when 0.
  const coveredGbp = useMemo<number>(() => {
    if (event === null) return 0;
    return minglaFeeTakenCents(allOrderEntries, event.id) / 100;
  }, [allOrderEntries, event]);
  const doorRevenue = moneySummary.doorRevenue;
  // #962 N1 — DISPLAY currency, severed from moneySummary.expectedCurrency
  // (which normalizes to a fabricated "GBP" for a pre-bank brand). The money
  // COMPUTATION at :386 is untouched; this only governs what the KpiCard + door
  // sub-label render, hiding the price ("—") when the brand has no currency.
  const displayCurrency = currencyCodeOrNull(event?.currency ?? brand?.defaultCurrency);
  // Per-tier sold count map — stable ref via raw entries + useMemo (same
  // pattern as Cycle 9c rework v2 fix; avoids infinite-loop on
  // getSoldCountByTier returning a fresh object each call).
  const soldCountByTier = useMemo<Record<string, number>>(() => {
    if (event === null) return {};
    const eventOrders = allOrderEntries.filter(
      (o) =>
        o.eventId === event.id &&
        (o.status === "paid" || o.status === "refunded_partial"),
    );
    const map: Record<string, number> = {};
    for (const order of eventOrders) {
      for (const line of order.lines) {
        const live = Math.max(0, line.quantity - line.refundedQuantity);
        if (live === 0) continue;
        map[line.ticketTypeId] = (map[line.ticketTypeId] ?? 0) + live;
      }
    }
    return map;
  }, [allOrderEntries, event]);

  // issue #3313 — on a recurring event capacity is PER NIGHT, so each ticket
  // row compares its busiest night with its capacity, never the run's total.
  const capacityPerNight = isPerNightCapacity(event?.whenMode);
  const busiestNightSoldByTier = useMemo<Record<string, number>>(
    () =>
      event === null ||
      (!capacityPerNight && !event.tickets.some((t) => t.validDayIds != null))
        ? {}
        : busiestNightSoldByTicketType(allOrderEntries, event.id),
    [allOrderEntries, capacityPerNight, event],
  );

  // Cycle 9c-2 — event edit log entries (raw subscription, mirrors orderStore pattern).
  const allEditEntries = useEventEditLogStore((s) => s.entries);
  // Cycle 11 — scan entries (raw subscription).
  const allScanEntries = useScanStore((s) => s.entries);

  // Cycle 9c rework v3 + Cycle 9c-2 + Cycle 11 — activity feed merges 7 streams:
  // order-level (purchase / refund / cancel) + event-level (edit / sales-ended / cancelled / scan).
  const recentActivity = useMemo<ActivityEvent[]>(() => {
    if (event === null) return [];
    const events: ActivityEvent[] = [];

    // ---- Order-level streams (Cycle 9c v3) -----------------------
    const eventOrders = allOrderEntries.filter((o) => o.eventId === event.id);
    for (const o of eventOrders) {
      const buyerName =
        o.buyer.name.trim().length > 0 ? o.buyer.name : "Anonymous";
      const totalQty = o.lines.reduce((s, l) => s + l.quantity, 0);
      // issue #3827 — a guest-list guest did not buy anything.
      const purchaseSummary = isCompOrder(o)
        ? "was added to the guest list"
        : o.lines.length === 1
          ? `bought ${o.lines[0].quantity}× ${o.lines[0].ticketNameAtPurchase}`
          : `bought ${totalQty}× tickets`;
      events.push({
        kind: "purchase",
        orderId: o.id,
        buyerName,
        summary: purchaseSummary,
        amountGbp: o.totalGbpAtPurchase,
        currency: o.currency,
        at: o.paidAt,
      });
      for (const r of o.refunds) {
        const refundedQty = r.lines.reduce((s, l) => s + l.quantity, 0);
        events.push({
          kind: "refund",
          orderId: o.id,
          buyerName,
          summary: `refunded ${refundedQty}× tickets`,
          amountGbp: r.amountGbp,
          currency: o.currency,
          at: r.refundedAt,
        });
      }
      if (o.status === "cancelled" && o.cancelledAt !== null) {
        events.push({
          kind: "cancel",
          orderId: o.id,
          buyerName,
          summary: isCompOrder(o) ? "guest-list ticket was cancelled" : "cancelled their order",
          at: o.cancelledAt,
        });
      }
    }

    // ---- Event-edit stream (Cycle 9c-2) --------------------------
    // Filter to entries with NO orderId — order-level entries (refund /
    // cancel reasons recorded via recordEdit) already render via the
    // order streams above, so including them here would double-count.
    const eventEdits = allEditEntries.filter(
      (e) => e.eventId === event.id && e.orderId === undefined,
    );
    for (const e of eventEdits) {
      // Multi-field edits collapse to first diff line for brevity in the
      // 5-row capped feed. Full diff lives on the buyer-side material-change
      // banner via getEditsForEventSince.
      const summary =
        e.diffSummary.length > 0 ? e.diffSummary[0] : "edited the event";
      events.push({
        kind: "event_edit",
        editId: e.id,
        severity: e.severity,
        summary,
        reason: e.reason,
        at: e.editedAt,
      });
    }

    // ---- Lifecycle streams (Cycle 9c-2) --------------------------
    if (event.endedAt !== null) {
      events.push({
        kind: "event_sales_ended",
        eventId: event.id,
        summary: "Ticket sales ended",
        at: event.endedAt,
      });
    }
    if (event.status === "cancelled" && event.cancelledAt !== null) {
      events.push({
        kind: "event_cancelled",
        eventId: event.id,
        summary: "Event cancelled",
        at: event.cancelledAt,
      });
    }

    // ---- Scan stream (Cycle 11) ---------------------------------
    // Successful scans only — failed scans don't surface to feed.
    const eventScans = allScanEntries.filter(
      (s) => s.eventId === event.id && s.scanResult === "success",
    );
    for (const scan of eventScans) {
      const buyerName =
        scan.buyerNameAtScan.trim().length > 0
          ? scan.buyerNameAtScan
          : "Guest";
      events.push({
        kind: "event_scan",
        scanId: scan.id,
        ticketId: scan.ticketId,
        orderId: scan.orderId,
        buyerName,
        ticketName: scan.ticketNameAtScan,
        summary: `${buyerName} checked in`,
        at: scan.scannedAt,
      });
    }

    // ---- Cycle 12 — door refund stream (OBS-1 — money-only, no scan) ---
    // Door refunds never touch useScanStore (financial event ≠ attendance
    // event). Walk the server door-sale rows directly so the financial event surfaces
    // in the feed alongside online refunds. summary uses "(door)" suffix
    // for clarity vs Stripe-mediated online refunds.
    const eventDoorSales = allDoorEntries.filter((s) => s.eventId === event.id);
    for (const sale of eventDoorSales) {
      const buyerName =
        sale.buyerName.trim().length > 0 ? sale.buyerName : "Walk-up";
      for (const r of sale.refunds) {
        // #962 N3 — never render a fabricated £: formatCurrency coerces a blank
        // sale.currency to GBP via normalizeCurrency. sale.currency is real in
        // practice (paid door sales are gated behind a set currency), guarded
        // here for the gate + seam defense.
        const doorRefundCode = currencyCodeOrNull(sale.currency);
        events.push({
          kind: "event_door_refund",
          saleId: sale.id,
          refundId: r.id,
          buyerName,
          summary: `${buyerName} — refunded ${
            doorRefundCode
              ? formatCurrency(r.amountGbp, sale.currency)
              : String(r.amountGbp)
          } (door)`,
          amountGbp: r.amountGbp,
          currency: sale.currency,
          at: r.refundedAt,
        });
      }
    }

    // Newest first across all 8 streams; cap at 5.
    events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    return events.slice(0, 5);
  }, [allOrderEntries, allEditEntries, allScanEntries, allDoorEntries, event]);

  // ----- Render not-found shell -----------------------------------
  if (
    id === null ||
    (event === null && draftEvent === null && !routeEvent.isLoading)
  ) {
    return (
      <View style={styles.host}>
        <View
          style={[
            styles.headerWrap,
            {
              paddingTop:
                insets.top + (Platform.OS === "web" ? space[2] : 0),
            },
          ]}
        >
          <TopBar leftKind="back" onBack={handleBack} title="Event" />
        </View>
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title="Event not found"
            // #3259 P2-3 — the host's own hedge is for a reader we know
            // NOTHING about. When the notice renders it says this and names the
            // account, so showing both states one cause and then a different
            // set of causes a line apart. Signed-out keeps it verbatim.
            description={
              signedInEmail === null
                ? "This event may have been deleted or moved."
                : undefined
            }
            cta={{ label: "Back to events", onPress: handleBack }}
          />
          {/*
            #3259 — a signed-in reader gets the account named and a way out. The
            client CANNOT tell a deleted row from an RLS-filtered one
            (`.maybeSingle()` returns `{data: null, error: null}` for both), so
            the copy states both possibilities and asserts neither.
          */}
          <SignedInNotFoundNotice
            variant="restricted"
            signedInEmail={signedInEmail}
            onSwitchAccount={onSwitchAccount}
            testID="event-not-found-signed-in-notice"
          />
        </View>
      </View>
    );
  }

  // Drafts (and RSVPs, issue #3827) → redirected via useEffect; render an
  // empty shell briefly
  if (event === null || event.event_type === "rsvp") {
    return <View style={styles.host} />;
  }

  const status = deriveScreenStatus(event);
  // issue #3281 — the header leads with the running or next date, like the
  // Hub card; a repeating event showed its first, already-past date under
  // "UPCOMING · NEXT DATE".
  const dateLine = formatDraftDateLine(withActiveDateFirst(event));

  return (
    <View style={styles.host}>
      {/* Header */}
      <View
        style={[
          styles.headerWrap,
          {
            paddingTop:
              insets.top + (Platform.OS === "web" ? space[2] : 0),
          },
        ]}
      >
        <TopBar
          leftKind="back"
          onBack={handleBack}
          title="Event"
          rightSlot={
            <View style={styles.headerRightRow}>
              <IconChrome
                icon="share"
                size={36}
                onPress={handleShareOpen}
                accessibilityLabel="Share event"
              />
              <IconChrome
                icon="moreH"
                size={36}
                onPress={handleManageOpen}
                accessibilityLabel="Manage event"
              />
            </View>
          }
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + space[7] },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* #4420 — desktop uses the 8/4 template: the event and its tiles in
            the main column, money, ticket types and activity in the aside.
            Phone keeps one column with the money card above the tiles. */}
        <DesktopColumns
          main={
            <View style={styles.colStack}>
              {/* issue #3237 — publish confirmation. Share and View public page are
                  this screen's own handlers, so they open exactly what the header
                  Share and the Public page tile open. */}
              {publishedArrival.justPublished ? (
                <LazyPublishedBanner
                  kind={publishedEventBannerKind(event.tickets)}
                  onShare={shareability.shareable ? handleShareOpen : undefined}
                  onViewPublic={
                    shareability.shareable ? handleViewPublic : undefined
                  }
                  onDismiss={publishedArrival.dismiss}
                  onGetSeen={promoteEnabled ? handleGetSeen : undefined}
                  testID="event-published-banner"
                />
              ) : null}
              {/* #3872 round 2 — compact header: thumb, status, name, date, city. */}
              <GlassCard variant="base" radius="lg" padding={10} contentStyle={styles.headerCard}>
                <View style={styles.headerThumb}>
                  <EventCoverMedia
                    hue={event.coverHue}
                    mediaUrl={event.coverMediaUrl}
                    mediaType={event.coverMediaType}
                    radius={12}
                    label=""
                    height={56}
                  />
                </View>
                <View style={styles.headerText}>
                  <View style={styles.heroPillRow}>
                    <EventDetailHeroStatusPill
                      status={status}
                      cancelled={event.status === "cancelled"}
                      betweenDates={
                        status === "upcoming" &&
                        deriveEventPhase(event).betweenDates
                      }
                      noLiveDates={deriveEventPhase(event).noLiveDates}
                      singleDate={event.whenMode === "single"}
                    />
                  </View>
                  <Text style={styles.headerTitle} numberOfLines={2}>
                    {event.name.trim().length > 0 ? event.name : "Untitled event"}
                  </Text>
                  <Text style={styles.headerSubline} numberOfLines={1}>
                    {[
                      dateLine,
                      event.city != null && event.city.length > 0
                        ? event.city
                        : event.venueName,
                    ]
                      .filter((part) => typeof part === "string" && part.length > 0)
                      .join(" · ")}
                  </Text>
                  {/* #4557 — a ticketed event's visibility (trips and
                      experiences have their own screens and owners). */}
                  {event.event_type === undefined || event.event_type === "event" ? (
                    <React.Suspense fallback={null}>
                      <VisibilityControl
                        kind="event"
                        event={event}
                        phase={status}
                        canEdit={canEditEvent}
                        onToast={showToast}
                        openRequest={visibilityOpenRequest}
                        testID="event-visibility"
                      />
                    </React.Suspense>
                  ) : null}
                </View>
              </GlassCard>

              {isWideDesktop ? null : (
                <>
                {/* Revenue card */}
                <EventDetailKpiCard
                  revenueGbp={revenueGbp}
                  payoutGbp={payoutGbp}
                  paidOutGbp={offeringPayoutMoney?.paidOutMajor ?? null}
                  onItsWayGbp={offeringPayoutMoney?.onItsWayMajor ?? null}
                  onOpenPayouts={() => event.brandId != null && router.push(`/brand/${event.brandId}/payments` as never)}
                  coveredGbp={coveredGbp}
                  currency={displayCurrency}
                  readStatus={eventOrdersQuery.status}
                  onRetry={() => { void eventOrdersQuery.refetch(); }}
                />

                </>
              )}
              {isServerBackedEvent && canShowListingInsights ? (
                <React.Suspense fallback={null}>
                  <CityReportTile kind="event" id={event.serverEventId ?? event.id} brandId={event.brandId} />
                </React.Suspense>
              ) : null}
              {/* #4420 (round-3 item 10, TILE_MATRIX) — the shared tile page: the
                  core tiles, then "More for this event"; the old editing CTA is gone. */}
              {(() => {
                const sections = eventGridSections({
                  edit: canEditEvent,
                  promote: promoteEnabled,
                  insights: canShowListingInsights,
                  // #4514 — marketing manager and up; scanners never see it.
                  guestQuestions:
                    !currentBrandRole.isLoading &&
                    !currentBrandRole.isError &&
                    currentBrandRole.role !== null &&
                    canPerformAction(currentBrandRole.rank, "READ_FORM_RESPONSES"),
                  dates: event.whenMode === "multi_date",
                  doorSales: event.inPersonPaymentsEnabled === true,
                  brandPage: brand !== null,
                  unfinished: unfinishedWaiting > 0,
                });
                const ordersSub = ordersReady
                  ? null
                  : eventOrdersQuery.status === "error"
                    ? "Unable to load"
                    : "Loading…";
                const renderTile = (key: EventGridTileKey): React.ReactElement | null => {
                  switch (key) {
                    case "edit":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="edit"
                          label={status === "past" ? "Details" : "Edit"}
                          accessibilityLabel={`${status === "past" ? "View details of" : "Edit"} ${event.name}`}
                          onPress={handleEdit}
                          testID="event-tile-edit"
                        />
                      );
                    case "scan":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="qr"
                          label="Scan tickets"
                          onPress={handleScanTickets}
                        />
                      );
                    case "scanners":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="users"
                          label="Scanners"
                          onPress={handleScanners}
                        />
                      );
                    case "groupChat":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="chat"
                          label="Group chat"
                          onPress={() => router.push(`/event/${event.id}/group-chat` as never)}
                        />
                      );
                    case "blast":
                      // Restored on Seth's ask (TILE_MATRIX); #3872 had removed it.
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="send"
                          label="Blast"
                          accessibilityLabel={`Blast guests of ${event.name}`}
                          onPress={() => router.push(`/event/${event.id}/blasts` as never)}
                          testID="event-tile-blast"
                        />
                      );
                    case "promote":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="megaphone"
                          label="Promote"
                          sub={promoteStatus}
                          accessibilityLabel={`Promote ${event.name}`}
                          onPress={handleGetSeen}
                        />
                      );
                    case "guests":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="user"
                          label="Guests"
                          sub={ordersSub ?? `${totalGuestCount} ${totalGuestCount === 1 ? "guest" : "guests"}`}
                          onPress={handleGuests}
                        />
                      );
                    case "guestQuestions":
                      return brand !== null ? (
                        <React.Suspense key={key} fallback={guestQuestionsTileLoading}>
                          <GuestQuestionsTile
                            eventId={event.serverEventId ?? event.id}
                            brandId={brand.id}
                            kind="event"
                            testID="event-tile-guest-questions"
                          />
                        </React.Suspense>
                      ) : null;
                    case "orders":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="ticket"
                          label="Orders"
                          sub={ordersSub ?? `${totalSoldCount} sold`}
                          onPress={handleOrders}
                        />
                      );
                    case "unfinished":
                      // #4928 S3 — right after Orders; gone when nobody is waiting.
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="clock"
                          label="Unfinished"
                          sub={`${unfinishedWaiting} waiting`}
                          badge={unfinishedWaiting}
                          accessibilityLabel={`Unfinished checkouts, ${unfinishedWaiting} waiting`}
                          onPress={() => router.push(`/event/${event.id}/unfinished` as never)}
                          testID="event-tile-unfinished"
                        />
                      );
                    case "insights":
                      // #1403 — the tile itself still consumes the fail-closed role
                      // gate, not only the grid order.
                      return (
                        <React.Fragment key={key}>
                          {canShowListingInsights ? (
                            <ActionTile
                    fill
                              icon="chart"
                              label="Insights"
                              sub="Visits, actions and bookings"
                              accessibilityLabel={`Open Insights for ${event.name}`}
                              onPress={() =>
                                router.push(`/insights/${event.id}?entry=detail_action` as never)
                              }
                            />
                          ) : null}
                        </React.Fragment>
                      );
                    case "dates":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="calendar"
                          label="Dates"
                          onPress={() => router.push(`/event/${event.id}/dates` as never)}
                        />
                      );
                    case "doorSales":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="cash"
                          label="Door sales"
                          sub={`${doorSoldCount} sold${
                            displayCurrency !== null
                              ? ` · ${formatCurrency(doorRevenue, displayCurrency)}`
                              : ""
                          }`}
                          onPress={handleDoorSales}
                        />
                      );
                    case "reconciliation":
                      // Permission-gated inside (finance_manager+).
                      return (
                        <ReconciliationCtaTile
                          fill
                          key={key}
                          brandId={brand?.id ?? null}
                          onPress={handleReconciliation}
                        />
                      );
                    case "publicPage":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="eye"
                          label="Public page"
                          onPress={handleViewPublic}
                        />
                      );
                    case "brandPage":
                      return (
                        <ActionTile
                    fill
                          key={key}
                          icon="home"
                          label="Brand page"
                          onPress={handleBrandPage}
                        />
                      );
                    default:
                      return null;
                  }
                };
                // #4420 — rows of three equal cells, so every tile edge lines
                // up with the header card; a short last row keeps its cells.
                const renderRows = (keys: EventGridTileKey[]): React.ReactElement => (
                  <View style={styles.tileRows}>
                    {Array.from({ length: Math.ceil(keys.length / 3) }, (_, row) => {
                      const cells = keys.slice(row * 3, row * 3 + 3);
                      return (
                        <View key={cells.join("-")} style={styles.actionGrid}>
                          {cells.map(renderTile)}
                          {Array.from({ length: 3 - cells.length }, (_, pad) => (
                            <View key={`pad-${pad}`} style={styles.tilePad} />
                          ))}
                        </View>
                      );
                    })}
                  </View>
                );
                return (
                  <>
                    {renderRows(sections.core)}
                    {sections.more.length > 0 ? (
                      <>
                        <Text style={styles.sectionLabel}>MORE FOR THIS EVENT</Text>
                        {renderRows(sections.more)}
                      </>
                    ) : null}
                  </>
                );
              })()}
            </View>
          }
          aside={
            <View style={styles.colStack}>
              {isWideDesktop ? (
                <>
                {/* Revenue card */}
                <EventDetailKpiCard
                  revenueGbp={revenueGbp}
                  payoutGbp={payoutGbp}
                  paidOutGbp={offeringPayoutMoney?.paidOutMajor ?? null}
                  onItsWayGbp={offeringPayoutMoney?.onItsWayMajor ?? null}
                  onOpenPayouts={() => event.brandId != null && router.push(`/brand/${event.brandId}/payments` as never)}
                  coveredGbp={coveredGbp}
                  currency={displayCurrency}
                  readStatus={eventOrdersQuery.status}
                  onRetry={() => { void eventOrdersQuery.refetch(); }}
                />

                </>
              ) : null}
              {moneySummary.mismatches.length > 0 ? (
                <GlassCard variant="base" radius="md" padding={space[4]}>
                  <Text style={styles.currencyWarningTitle}>Sales in another currency</Text>
                  <Text style={styles.currencyWarningBody}>
                    {`${moneySummary.mismatches.length} ${moneySummary.mismatches.length === 1 ? "sale" : "sales"} in ${[...new Set(moneySummary.mismatches.map((row) => row.actualCurrency))].join(", ")} ${moneySummary.mismatches.length === 1 ? "isn't" : "aren't"} in the ${moneySummary.expectedCurrency} figures on this page. See Reconciliation for each currency.`}
                  </Text>
                </GlassCard>
              ) : null}

              {/* Ticket types section */}
              <Text style={styles.sectionLabel}>TICKET TYPES</Text>
              {event.tickets.length === 0 ? (
                <GlassCard variant="base" radius="md" padding={space[4]}>
                  <Text style={styles.emptySectionText}>No ticket types yet.</Text>
                </GlassCard>
              ) : (
                <View style={styles.ticketTypesList}>
                  {event.tickets
                    .filter((t) => t.visibility !== "hidden")
                    .sort((a, b) => a.displayOrder - b.displayOrder)
                    .map((ticket) => (
                      <EventDetailTicketTypeRow
                        key={ticket.id}
                        ticket={ticket}
                        soldCount={
                          !ordersReady
                            ? null
                            : capacityPerNight || ticket.validDayIds != null
                              ? busiestNightSoldByTier[ticket.id] ?? 0
                              : soldCountByTier[ticket.id] ?? 0
                        }
                        capacityPerNight={capacityPerNight || ticket.validDayIds != null}
                        busiestLabel={capacityPerNight ? "busiest night" : "busiest date"}
                        split={ticketSplitQuery.data?.get(ticket.id) ?? null}
                        offerUsage={offerUsageQuery.data?.get(ticket.id) ?? null}
                      />
                    ))}
                </View>
              )}

              {/* Recent activity section — Cycle 9c rework v3 live wire */}
              <Text style={styles.sectionLabelSpacer}>RECENT ACTIVITY</Text>
              <GlassCard variant="base" radius="md" padding={space[4]}>
                {!ordersReady ? (
                  <Text style={styles.emptySectionText}>
                    {eventOrdersQuery.status === "error" ? "Unable to load activity." : "Loading activity…"}
                  </Text>
                ) : recentActivity.length === 0 ? (
                  <Text style={styles.emptySectionText}>No activity yet.</Text>
                ) : (
                  <View style={styles.activityList}>
                    {recentActivity.map((a) => (
                      <EventDetailActivityRow
                        key={activityRowKey(a)}
                        event={a}
                      />
                    ))}
                  </View>
                )}
              </GlassCard>

              {/* Cancel event CTA — opens ConfirmDialog with typeToConfirm.
                  Cycle 13a J-T6 G1: gated on EDIT_EVENT; hidden for sub-rank users.
                  #4420: a destructive row in the column's own card pattern
                  (the floating ghost label read as orphaned under Recent
                  activity). Kept beside the manage menu's entry: the menu also
                  needs lifecycle actions, so this row is not a duplicate for
                  every host.
                  #3281 (7e): every date cancelled reads as past, but the event
                  is still on, and cancelling it is what refunds everyone. */}
              {(status === "live" ||
                status === "upcoming" ||
                deriveEventPhase(event).noLiveDates) &&
              canEditEvent ? (
                <GlassCard variant="base" radius="md" padding={0} style={styles.cancelCtaWrap} contentStyle={styles.cancelCtaContent}>
                  <ListRow
                    title="Cancel event"
                    icon="trash"
                    danger
                    chevron={false}
                    onPress={handleCancelDialogOpen}
                    accessibilityLabel="Cancel event"
                    testID="event-detail-cancel-event"
                  />
                </GlassCard>
              ) : null}
            </View>
          }
        />
      </ScrollView>

      {/* Share modal — Cycle 7 reuse.
          #2589: mounted only when the offering is publicly resolvable, and with
          a derived contentKind. Both halves of the same defect — an unshareable
          offering, or the right offering under the wrong kind, produced one
          indistinguishable 404 at the sheet. */}
      {shareability.shareable ? (
        <ShareModal
          preloadContent
          visible={shareModalVisible}
          onClose={() => setShareModalVisible(false)}
          url={eventPublicUrl({
            brandSlug: event.brandSlug,
            eventSlug: event.eventSlug,
          })}
          contentKind={shareContentKind}
          title={`${event.name} on Mingla`}
          description={event.description.slice(0, 200) || event.name}
        />
      ) : null}

      {/* Manage menu — Sheet primitive.
          ORCH-0862 / F-6 (Symptom A real root cause): gate mount on
          BOTH `brand !== null` AND `manageMenuVisible` so the component
          fully UNMOUNTS when closed (matching the hub-list flow's
          `{manageCtx !== null ? ... : null}` pattern at hub/events.tsx).
          Pre-fix: this was `{brand !== null ? <EventManageMenu visible={manageMenuVisible}/> : null}`
          which left EventManageMenu mounted with visible=false → its
          native RN Modal lingered mid-dismiss → when ConfirmDialog tried
          to present in the same React commit, iOS UIKit rejected with
          "Attempt to present <RCTFabricModalHostViewController> on <X>
          which is already presenting <Y>" → presentation queue stalled
          → JS bridge waited forever → app frozen. Captured live in sim
          syslog 2026-05-17 15:03:25.920411 (com.apple.UIKit:Presentation).
          Mounting conditionally on manageMenuVisible drops the Sheet's
          Modal from the native tree when closed, letting ConfirmDialog
          present cleanly. */}
      {brand !== null && manageMenuVisible ? (
        <EventManageMenu
          visible={manageMenuVisible}
          onClose={handleManageClose}
          event={event}
          status={status}
          brand={brand}
          onShare={() => {
            setManageMenuVisible(false);
            handleShareOpen();
          }}
          onEdit={() => {
            setManageMenuVisible(false);
            handleEdit();
          }}
          onViewPublic={() => {
            setManageMenuVisible(false);
            handleViewPublic();
          }}
          onEndSales={() => {
            setManageMenuVisible(false);
            handleEndSalesOpen();
          }}
          onCancelEvent={() => {
            setManageMenuVisible(false);
            handleCancelDialogOpen();
          }}
          onDeleteDraft={() => {
            setManageMenuVisible(false);
            handleDeleteDraftStub();
          }}
          onDuplicate={handleDuplicate}
          onUnpublish={handleUnpublish}
          onOpenOrders={() => {
            setManageMenuVisible(false);
            router.push(`/event/${event.id}/orders` as never);
          }}
          onTransitionalToast={showToast}
          canEditEvent={canEditEvent}
          showEdit={false}
          onPromote={promoteEnabled ? () => {
            setManageMenuVisible(false);
            handleGetSeen();
          } : undefined}
          canUseLifecycleActions
        />
      ) : null}

      {/* End sales sheet — opens from manage menu's "End ticket sales" */}
      <EndSalesSheet
        visible={endSalesVisible}
        onClose={() => setEndSalesVisible(false)}
        onConfirm={handleEndSalesConfirm}
        eventName={event.name.trim().length > 0 ? event.name : "this event"}
      />

      {/* Cancel event ConfirmDialog — typeToConfirm variant */}
      <ConfirmDialog
        visible={cancelDialogVisible}
        onClose={() => {
          if (cancelSubmitting) return;
          setCancelDialogVisible(false);
        }}
        onConfirm={handleCancelConfirm}
        title="Cancel this event?"
        description={cancelDialogDescription({
          nothingSold,
          guestsTold: guestsToldOfCancel,
          // Free tickets are orders with nothing to refund: never "queued".
          nothingToRefund,
          paidOrderCount,
        })}
        variant="typeToConfirm"
        confirmText={event.name.trim().length > 0 ? event.name : event.eventSlug}
        confirmLabel="Cancel event"
        cancelLabel="Keep event live"
        destructive
      />


      {/* TRANSITIONAL toast wrap — top-anchored per memory rule */}
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          action={toast.action}
          onDismiss={() => setToast({ visible: false, message: "" })}
        />
      </View>
    </View>
  );
}

// Cycle 13: ActionTile extracted to src/components/event/ActionTile.tsx
// (Step 6 implementation order). Imported above with EventManageMenu et al.
//
// Cycle 17d Stage 2 §F.4: HeroStatusPill / TicketTypeRow / ActivityRow
// extracted to ../../../src/components/event/EventDetail*.tsx siblings.

// ---- Page styles ---------------------------------------------------

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  headerWrap: {
    paddingHorizontal: space[4],
  },
  headerRightRow: {
    flexDirection: "row",
    gap: space[1],
    alignItems: "center",
  },
  scroll: {
    flex: 1,
  },
  colStack: {
    gap: space[4],
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    gap: space[4],
  },
  emptyWrap: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: space[6],
  },
  headerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerThumb: {
    width: 56,
    height: 56,
    borderRadius: 12,
    overflow: "hidden",
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  heroPillRow: {
    flexDirection: "row",
    marginBottom: 4,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: color.text1,
  },
  headerSubline: {
    fontSize: 13,
    color: color.text2,
    marginTop: 2,
  },
  tileRows: {
    gap: space[3],
  },
  actionGrid: {
    flexDirection: "row",
    gap: space[3],
  },
  tilePad: {
    flexBasis: 0,
    flexGrow: 1,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginTop: space[2],
    marginBottom: space[1],
  },
  sectionLabelSpacer: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginTop: space[4],
    marginBottom: space[1],
  },
  ticketTypesList: {
    gap: space[1],
  },
  activityList: {
    gap: space[1],
  },
  emptySectionText: {
    fontSize: 13,
    color: color.text3,
    textAlign: "center",
    paddingVertical: space[2],
  },
  currencyWarningTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: color.text1,
  },
  currencyWarningBody: {
    fontSize: 12,
    lineHeight: 17,
    color: color.text2,
    marginTop: 4,
  },
  cancelCtaWrap: {
    marginTop: space[6],
  },
  // The row's hover / press wash keeps the card's rounded corners.
  cancelCtaContent: {
    borderRadius: radius.md,
    overflow: "hidden",
  },
  toastWrap: {
    position: "absolute",
    top: 80,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 12,
  },
});
