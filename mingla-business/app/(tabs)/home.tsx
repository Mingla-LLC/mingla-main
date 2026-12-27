/**
 * Home tab — brand-owner dashboard.
 *
 * ORCH-1038 [unified smart to-do toggle]:
 *   - A single collapsible <BusinessTodoToggle> sits flush under the top bar
 *     (shared with Hub). It derives an ordered, auto-vanishing to-do list from
 *     live state (create/select brand, add/finish venue, get venue live, create
 *     first offering, connect Stripe, finish draft) and replaces ALL the prior
 *     conditional cards (no-brand / choose-brand / loading / add-venue /
 *     deck-readiness / rule-ladder next-action / offering-chooser).
 *   - Last-7-days revenue remains data-gated; Analytics is always discoverable
 *     for a current non-scanner brand; Live and Upcoming remain data-gated.
 *   - The live hero's scan-QR action still routes to /event/{id}/scanner.
 *
 * ORCH-0965 [tri-kind upcoming]: the Upcoming list covers events, experiences,
 * trips + local drafts, sorted live-pinned then startAtUtc ascending.
 *
 * Brand-chip on TopBar opens BrandSwitcherSheet (mode auto-derives from list state).
 */

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BusinessTodoToggle } from "../../src/components/home/BusinessTodoToggle";
import { BusinessPulsePanel } from "../../src/components/home/BusinessPulsePanel";
import type { LiveCardMetrics } from "../../src/components/home/LiveOfferingCard";
import { Toast } from "../../src/components/ui/Toast";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { TopBar } from "../../src/components/ui/TopBar";
import { LazyPushOffBanner } from "../../src/components/notifications/LazyPushOffBanner";
import { LARGE_TEXT } from "../../src/components/ui/balancedText";
// RecentRow is Home's rendering boundary for Recent covers and owns the shared
// video-capable EventCoverMedia presentation; Home must not reimplement it.
import { RECENT_TILE_HEIGHT } from "../../src/constants/desktopLayout";
import { useHubGridColumns } from "../../src/hooks/useHubGridColumns";
import { RecentRow } from "../../src/components/home/RecentRow";
import { RecentFullScreen } from "../../src/components/home/RecentFullScreen";
import { RecentStatePanel } from "../../src/components/home/RecentStatePanel";
import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../src/constants/designSystem";
import { useAuth } from "../../src/context/AuthContext";
import {
  useCurrentBrandStore,
  type Brand,
} from "../../src/store/currentBrandStore";
import { useCurrentBrand } from "../../src/hooks/useCurrentBrand";
import { useCurrentBrandRole } from "../../src/hooks/useCurrentBrandRole";
import { useLatchedWhileOpen } from "../../src/hooks/useLatchedWhileOpen";
import { useCurrentBrandRecovery } from "../../src/hooks/useCurrentBrandRecovery";
import { isCurrentBrandPending } from "../../src/utils/currentBrandPending";
import { useBusinessTodos } from "../../src/hooks/useBusinessTodos";
import { brandPayoutScreenKey } from "../../src/hooks/useBrandPayoutScreen";
import { useResponsiveLayout } from "../../src/hooks/useResponsiveLayout";
import { hostAdCampaignKeys } from "../../src/hooks/marketing/useHostAdCampaigns";
import { useBusinessRecent } from "../../src/hooks/useBusinessRecentHome";
import { brandKeys } from "../../src/hooks/useBrands";
import {
  eventOrdersKeys,
  useEventSalesSummaries,
} from "../../src/hooks/useEventOrders";
import {
  upcomingKeys,
  useUpcomingForBrand,
} from "../../src/hooks/useUpcomingForBrand";
import {
  trafficAnalyticsKeys,
} from "../../src/hooks/useTrafficAnalytics";
import { brandAnalyticsKeys } from "../../src/hooks/useBrandAnalytics";
import type { LiveEvent } from "../../src/store/liveEventStore";
import type { Trip } from "../../src/services/tripsService";
// ORCH-0865 REWORK 5 — canonical routing helper, ban hardcoded /event/{id}
import {
  businessRecentDestination,
  routeForBusinessRecent,
} from "../../src/utils/routeForEventRow";
import type { BusinessRecentPointer } from "../../src/store/businessRecentStore";
import { postHogService } from "../../src/services/postHogService";
import { tripToLiveEvent } from "../../src/utils/tripToLiveEvent";
import type { UpcomingItem } from "../../src/utils/upcomingBuilder";
import type { BusinessTodo } from "../../src/utils/businessTodos";
import {
  dispatchBusinessTodoAction,
  pendingBrandInviteRoute,
} from "../../src/utils/businessTodoDispatch";

import {
  currencyCodeOrNull,
} from "../../src/utils/currency";
// ORCH-1055 (META-ORCH-1048 sub-F): rank-10 scanners see a stripped-down
// door-list surface instead of the brand-owner KPI dashboard. Importing
// the scanner shell + rank gate at the top so the early-branch reads
// cleanly. The full HomeTab body below is unchanged for rank>=20.
import { ScannerHome } from "../../src/components/scanners/ScannerHome";
// #4304 part 3 — State C Home leads with the newest draft and an Ask Ari field.
import { HomeAskAri } from "../../src/components/home/HomeAskAri";
import { HomeRecentAriPrompt } from "../../src/components/home/HomeRecentAriPrompt";
import { useAriSeedStore } from "../../src/store/ariSeedStore";
import { mostRecentDraftRoute } from "../../src/utils/homeNextAction";
import type { DraftEvent } from "../../src/store/draftEventStore";
import { isScannerOnlyRank } from "../../src/utils/navTabGate";
import { canViewBrandPayments } from "../../src/utils/brandPaymentsPermission";
// #4389 — Home setup card (H1), one-time sheet (H2), Tap to Pay card and
// "Take a payment" (HT).
import { HomeSetupCard } from "../../src/components/home/HomeSetupCard";
import { isPhoneContactsAvailable } from "../../src/features/phone-contacts/phoneContactsAvailability";
import {
  DoorTodayLine,
  TakePaymentButton,
} from "../../src/components/home/HomeTakePayment";
import { BRAND_SETUP_SHARED_COPY } from "../../src/components/brand/brandSetupSharedCopy";
import { useBrandSetupChecklist } from "../../src/hooks/useBrandSetupChecklist";
import { useDoorTodaySummary } from "../../src/hooks/useHomeTakePayment";
import { useTapToPayWarmHint } from "../../src/hooks/useTapToPayWarmHint";
import { useTapToPaySettingsEntry } from "../../src/hooks/useTapToPaySettingsEntry";
import { openTapToPayAwareness } from "../../src/components/door/tap/TapToPayAwarenessModal";
import {
  homeSetupPromptKey,
  useHomeSetupPromptStore,
} from "../../src/store/homeSetupPromptStore";
import { tapToPayBrandEligible } from "../../src/utils/tapToPayBrandEligible";
import { tapToPayMayAcceptTerms } from "../../src/utils/brandRole";
import { doorEventIdsToday, homeTapCardMode } from "../../src/utils/homeTakePayment";
import { LazyGetPaidSheet } from "../../src/components/payouts/LazyGetPaidSheet";

// #3355 — the brand switcher loads when the owner opens it, the way Hub,
// Account and Marketing load it (#3493); a static import here, in the staff
// Home and in Ari kept it in `__common`.
const LazyBrandSwitcherSheet = React.lazy(async () => {
  const mod = await import("../../src/components/brand/BrandSwitcherSheet");
  return { default: mod.BrandSwitcherSheet };
});

// #4238 — the Host ads card (copy, models, 33 KB of English) loads after first
// paint; a static import kept it in `__common`.
const HomeAdsSection = React.lazy(async () => {
  const mod = await import("../../src/screens/hostAds/HostAdScreens");
  return { default: mod.HomeAdsSection };
});

// #3493 — BrandDeleteSheet loads on demand, through the same lazy owner as the
// Account tab and Hub layout; a static import here kept it in `__common`.
const LazyBrandDeleteSheet = React.lazy(async () => {
  const mod = await import("../../src/components/brand/BrandDeleteSheet");
  return { default: mod.BrandDeleteSheet };
});

// #4389 — the Tap to Pay card (Apple's art) and the one-time setup sheet load
// only when they show.
const LazyHomeTapToPayCard = React.lazy(async () => {
  const mod = await import("../../src/components/home/HomeTapToPayCard");
  return { default: mod.HomeTapToPayCard };
});
// #4764 — the empty-Book "Bring in your phone contacts" tile: phone only.
const LazyHomeContactsTile = React.lazy(async () => {
  const mod = await import("../../src/components/people/HomeContactsTile");
  return { default: mod.HomeContactsTile };
});
const LazyHomeSetupPromptSheet = React.lazy(async () => {
  const mod = await import("../../src/components/home/HomeSetupPromptSheet");
  return { default: mod.HomeSetupPromptSheet };
});

// The universal creator is an explicit + action, so keep its form and picker
// dependencies out of the Home dashboard until the host opens it.
const LazyUniversalCreatorSheet = React.lazy(async () => {
  const mod = await import("../../src/components/ui/UniversalCreatorSheet");
  return { default: mod.UniversalCreatorSheet };
});

// Venue staff is a distinct operational shell. Loading it only for that role
// keeps venue-management services out of every host's Home boot payload.
const LazyVenueStaffHomeBoundary = React.lazy(async () => {
  const mod = await import("../../src/components/home/VenueStaffHome");
  return { default: mod.VenueStaffHomeBoundary };
});

interface ToastState {
  visible: boolean;
  message: string;
}

const hasUnlimitedTickets = (event: LiveEvent): boolean =>
  event.tickets.some((ticket) => ticket.isUnlimited);

const finiteTicketCapacity = (event: LiveEvent): number | null => {
  const finiteTickets = event.tickets.filter((ticket) => !ticket.isUnlimited);
  if (finiteTickets.length === 0) return null;
  return finiteTickets.reduce((sum, ticket) => sum + (ticket.capacity ?? 0), 0);
};

const formatCapacityLabel = (event: LiveEvent): string => {
  const capacity = finiteTicketCapacity(event);
  if ((capacity === null || capacity === 0) && hasUnlimitedTickets(event)) {
    return "Unlimited";
  }
  return capacity === null ? "—" : capacity.toLocaleString("en-GB");
};

function SeeAllRecentButton({
  onPress,
}: {
  onPress: () => void;
}): React.ReactElement {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityRole="button"
      accessibilityLabel="See all Recent"
      accessibilityHint="Opens your complete Recent workspace"
      style={({ pressed }) => [
        styles.sectionLinkButton,
        pressed && styles.sectionLinkButtonPressed,
        Platform.OS === "web" && focused && styles.sectionLinkButtonFocused,
      ]}
    >
      <Text style={styles.sectionLink}>See all</Text>
    </Pressable>
  );
}

export default function HomeTab(): React.ReactElement {
  const recentImpressionBrandRef = useRef<string | null>(null);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ recent?: string; toast?: string }>();
  const { isWideDesktop } = useResponsiveLayout();
  const bannerScrolls = useWindowDimensions().fontScale >= LARGE_TEXT && !isWideDesktop;
  const pushOffBanner = <LazyPushOffBanner testID="home-push-off-banner" />;
  // #4969: Recent uses the Hub's column rule (min 320 px per tile, max 4), not a fixed 25%.
  const recentGrid = useHubGridColumns();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const currentBrand = useCurrentBrand();
  const role = useCurrentBrandRole(currentBrand?.id ?? null);
  const canViewPayouts = canViewBrandPayments({
    role: role.role,
    accepted: role.accepted,
  });
  const setCurrentBrand = useCurrentBrandStore((s) => s.setCurrentBrand);
  // ORCH-1055: rank-10 scanners render the stripped-down ScannerHome
  // instead of the brand-owner KPI dashboard. Hook MUST be called every
  // render (rules-of-hooks); the early-return branches on the resolved
  // value below, after all sibling hooks have run.
  const callerRank = role.rank;
  const brandRecovery = useCurrentBrandRecovery();
  // issue #3345 — after a brand switch (or on a cold start) the selected brand's
  // record can still be on its way. That window is LOADING: it must never paint
  // "Create brand" or the brandless Home, which it did for 1–19s on camera.
  const selectedBrandId = useCurrentBrandStore((s) => s.currentBrandId);
  const brandStoreHydrated = useCurrentBrandStore((s) => s.hasHydrated);
  const brandPending = isCurrentBrandPending({
    brandPresent: currentBrand !== null,
    currentBrandId: selectedBrandId,
    hasHydrated: brandStoreHydrated,
    recoveryResolving: brandRecovery.isResolving,
  });
  const upcoming = useUpcomingForBrand(currentBrand?.id ?? null);
  const restorableLocalDraftKeys = useMemo<ReadonlySet<string> | null>(() => {
    if (!upcoming.draftsHydrated) return null;
    return new Set(
      upcoming.items.flatMap((item) => {
        if (item.kind !== "draft" || !item.id.startsWith("d_")) return [];
        const draft = item.source as { isRsvp?: boolean };
        return [`${draft.isRsvp === true ? "rsvp" : "event"}:${item.id}`];
      }),
    );
  }, [upcoming.draftsHydrated, upcoming.items]);
  // #4304 — "Ask Ari to do something…" hands its text to the Ari composer (in
  // memory, never a URL). The newest draft is the to-do list's "Finish your
  // draft" row, which names it.
  const setAriSeed = useAriSeedStore((s) => s.setSeed);
  const handleAskAri = useCallback(
    (text: string): void => {
      setAriSeed(text.length > 0 ? text : null);
      router.push("/(tabs)/ari" as never);
    },
    [router, setAriSeed],
  );
  // The empty-Recent prompt always starts a NEW Ari chat, even with no text
  // yet (an empty seed still opens a fresh conversation).
  const handleOpenFreshAri = useCallback(
    (text: string): void => {
      setAriSeed(text);
      router.push("/(tabs)/ari" as never);
    },
    [router, setAriSeed],
  );
  const showFullRecent = params.recent === "all";
  const [recentPageCount, setRecentPageCount] = useState(1);
  const recent = useBusinessRecent({
    brandId: currentBrand?.id ?? null,
    pageCount: showFullRecent ? recentPageCount : 1,
    restorableLocalDraftKeys,
  });
  const [sheetVisible, setSheetVisible] = useState<boolean>(false);
  // #4736 — the brand whose get-paid sheet is open from the to-do (null: closed).
  const [getPaidBrandId, setGetPaidBrandId] = useState<string | null>(null);
  // ORCH-0826 M0: universal creator sheet (Create event/experience/trip)
  const [isUniversalCreatorOpen, setIsUniversalCreatorOpen] =
    useState<boolean>(false);
  // Cycle 17e-A REWORK: BrandDeleteSheet state — opens from BrandSwitcherSheet
  // trash icon taps. Mirrors account.tsx pattern per ORCH-0734-RW SPEC §3.3.
  const [deleteSheetVisible, setDeleteSheetVisible] = useState<boolean>(false);
  const [brandPendingDelete, setBrandPendingDelete] = useState<Brand | null>(
    null,
  );
  const [toast, setToast] = useState<ToastState>({
    visible: false,
    message: "",
  });
  // ORCH-0816 — pull-to-refresh as a manual freshness signal alongside the
  // Realtime subscription. Invalidates brand stats AND per-event order keys.
  // ORCH-0965 — also invalidates the upcoming composite key.
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const handleRefresh = useCallback(async (): Promise<void> => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: brandKeys.all }),
        queryClient.invalidateQueries({ queryKey: eventOrdersKeys.all }),
        queryClient.invalidateQueries({ queryKey: upcomingKeys.all }),
        recent.refresh(),
        ...(currentBrand !== null
          ? [
              queryClient.invalidateQueries({
                queryKey: trafficAnalyticsKeys.brand(currentBrand.id, "30d"),
              }),
              queryClient.invalidateQueries({
                queryKey: trafficAnalyticsKeys.brand(currentBrand.id, "all"),
              }),
              queryClient.invalidateQueries({
                queryKey: brandPayoutScreenKey(currentBrand.id),
              }),
              // Keep the legacy cache fresh while older consumers are still
              // mounted behind the compatibility boundary.
              queryClient.invalidateQueries({
                queryKey: brandAnalyticsKeys.minglaDrove(currentBrand.id),
              }),
              queryClient.invalidateQueries({
                queryKey: hostAdCampaignKeys.byBrand(currentBrand.id),
              }),
            ]
          : []),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  }, [currentBrand, queryClient, recent]);

  const handleOpenSwitcher = useCallback((): void => {
    setSheetVisible(true);
  }, []);

  const handleCloseSheet = useCallback((): void => {
    setSheetVisible(false);
  }, []);

  const handleBrandCreated = useCallback((brand: Brand): void => {
    setToast({ visible: true, message: `${brand.displayName} is ready` });
  }, []);

  const handleDefaultBrandSaveError = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  // Cycle 17e-A REWORK: BrandSwitcherSheet trash tap → open BrandDeleteSheet
  const handleRequestDeleteBrand = useCallback((brand: Brand): void => {
    setBrandPendingDelete(brand);
    setDeleteSheetVisible(true);
  }, []);

  const handleCloseDeleteSheet = useCallback((): void => {
    setDeleteSheetVisible(false);
    // Don't clear brandPendingDelete immediately — exit animation reads it
  }, []);

  const handleBrandDeleted = useCallback(
    (deletedBrandId: string): void => {
      // Clear currentBrand if it matches deleted brand (server already cleared
      // default_brand_id per softDeleteBrand Step 3; this clears local UI state)
      const currentBrandId = useCurrentBrandStore.getState().currentBrandId;
      if (currentBrandId === deletedBrandId) {
        setCurrentBrand(null);
      }
      const deleted = brandPendingDelete;
      setBrandPendingDelete(null);
      setToast({
        visible: true,
        message: `${deleted?.displayName ?? "Brand"} deleted`,
      });
    },
    [setCurrentBrand, brandPendingDelete],
  );

  const handleDismissToast = useCallback((): void => {
    setToast((prev) => ({ ...prev, visible: false }));
  }, []);

  const handleSeeAllEvents = useCallback((): void => {
    postHogService.capture("business_recent_see_all_open", {
      source: "home",
      count_bucket: recent.total > 25 ? "26_plus" : "11_25",
      cache: recent.rows.length > 0,
      surface: "business",
    });
    router.push("/recent" as never);
  }, [recent.rows.length, recent.total, router]);

  const handleOpenRecent = useCallback(
    (row: BusinessRecentPointer): void => {
      const position = recent.rows.findIndex(
        (candidate) =>
          candidate.entityType === row.entityType &&
          candidate.entityId === row.entityId,
      );
      postHogService.capture("business_recent_item_open", {
        entity_type: row.entityType,
        live_bucket: row.status === "live" ? "live" : "not_live",
        source: "home",
        position_bucket: position < 3 ? "top_3" : "4_10",
        surface: "business",
      });
      const destination = routeForBusinessRecent({
        id: row.entityId,
        entityType: row.entityType,
        destination:
          row.destination ??
          businessRecentDestination(
            row.entityType,
            row.localDraft ? "draft" : row.status,
          ),
      });
      if (destination !== null) router.push(destination as never);
    },
    [recent.rows, router],
  );

  useEffect(() => {
    if (
      currentBrand === null ||
      recent.state === "loading" ||
      recentImpressionBrandRef.current === currentBrand.id
    )
      return;
    recentImpressionBrandRef.current = currentBrand.id;
    postHogService.capture("business_recent_home_impression", {
      count_bucket:
        recent.rows.length === 0
          ? "0"
          : recent.rows.length <= 10
            ? "1_10"
            : "11_plus",
      cache: recent.rows.length > 0,
      offline: recent.state.startsWith("offline"),
      surface: "business",
    });
  }, [currentBrand, recent.rows.length, recent.state]);

  useEffect(() => {
    if (brandRecovery.errorMessage !== null) {
      setToast({ visible: true, message: brandRecovery.errorMessage });
    }
  }, [brandRecovery.errorMessage]);

  // ORCH-1143 — ALL concurrently-live offerings (event/experience/trip), owned
  // by upcomingBuilder.liveItems (one-owner-per-truth, Constitution #2). The
  // home screen does NOT re-derive live status.
  const liveItems = upcoming.liveItems;

  // #4037 — an event-shaped view per non-draft item lets the Pulse band reuse
  // the same sales authority for live and starts-soon offerings.
  const liveEventViews = useMemo<LiveEvent[]>(
    () =>
      upcoming.items
        .filter((item) => item.kind !== "draft")
        .map((i) =>
          i.kind === "trip"
            ? tripToLiveEvent(i.source as Trip)
            : (i.source as LiveEvent),
        )
        .filter((v): v is LiveEvent => v !== null),
    [upcoming.items],
  );

  // Sales summary lookup for ALL event/experience items — both live AND upcoming —
  // PLUS the adapted live-trip views (so live trips get currency-aware revenue
  // in the carousel). Upcoming (scheduled, future-dated) events are still selling
  // tickets, so their sold count + revenue must be fetched too. Deduped by id.
  const summaryEvents = useMemo<LiveEvent[]>(() => {
    const byId = new Map<string, LiveEvent>();
    for (const i of upcoming.items) {
      if (i.kind === "event" || i.kind === "experience") {
        byId.set(i.id, i.source as LiveEvent);
      }
    }
    for (const view of liveEventViews) {
      if (!byId.has(view.id)) byId.set(view.id, view);
    }
    return Array.from(byId.values());
  }, [upcoming.items, liveEventViews]);
  const eventSalesSummaries = useEventSalesSummaries(
    summaryEvents,
    currentBrand?.defaultCurrency,
  );
  const liveRsvpItems = liveItems.filter(
    (item) => (item.source as LiveEvent).event_type === "rsvp",
  );
  const liveRsvpSummaryQueries = useQueries({
    queries: liveRsvpItems.map((item) => {
      const view = item.source as LiveEvent;
      const eventId = view.serverEventId ?? item.id;
      return {
        queryKey: ["rsvpCheckinSummary", eventId],
        queryFn: async () => {
          const { fetchHomeRsvpCheckinSummary } =
            await import("../../src/services/homeRsvpSummaryService");
          return fetchHomeRsvpCheckinSummary(eventId);
        },
        staleTime: 15_000,
        refetchInterval: 30_000,
      };
    }),
  });
  const liveRsvpSummaryById = useMemo(() => {
    const map: Record<
      string,
      {
      going: number;
      capacity: number | null;
      checkedInValue: string;
      }
    > = {};
    liveRsvpItems.forEach((item, index) => {
      const source = item.source as LiveEvent;
      const query = liveRsvpSummaryQueries[index];
      map[item.id] = query?.data
        ? {
          going: query.data.going,
          capacity: query.data.capacity,
          checkedInValue: query.data.checkedIn.toLocaleString("en-GB"),
        }
        : {
          going: source.rsvpGoingCount ?? 0,
          capacity: source.rsvpCapacity ?? null,
          checkedInValue: query?.isError ? "Unavailable" : "—",
        };
    });
    return map;
  }, [liveRsvpItems, liveRsvpSummaryQueries]);

  // ORCH-1143 — per-live-card display metrics, keyed by offering id. Generalizes
  // the former single-item `liveHeroMetrics` over the live array. Currency stays
  // venue/brand-sourced (do NOT introduce a new `?? "GBP"` here — ORCH-1034
  // deferred work owns the existing fallback).
  const liveMetricsById = useMemo<Record<string, LiveCardMetrics>>(() => {
    const map: Record<string, LiveCardMetrics> = {};
    for (const view of liveEventViews) {
      if (view.event_type === "rsvp") {
        const summary = liveRsvpSummaryById[view.id] ?? {
          going: view.rsvpGoingCount ?? 0,
          capacity: view.rsvpCapacity ?? null,
          checkedInValue: "—",
        };
        map[view.id] = {
          mode: "rsvp",
          revenueLabel: "",
          soldValue: summary.going.toLocaleString("en-GB"),
          capacityLabel:
            summary.capacity === null
              ? "Unlimited"
              : summary.capacity.toLocaleString("en-GB"),
          capacity: summary.capacity,
          progress:
            summary.capacity !== null && summary.capacity > 0
              ? Math.min(1, summary.going / summary.capacity)
              : 0,
          checkedInValue: summary.checkedInValue,
        };
        continue;
      }
      const capacity = finiteTicketCapacity(view);
      const salesSummary = eventSalesSummaries[view.id];
      const soldCount = salesSummary?.soldCount ?? null;
      const defensiveCurrency = currencyCodeOrNull(
        view.currency ?? currentBrand?.defaultCurrency,
      );
      map[view.id] = {
        revenueLabel:
          salesSummary?.revenueLabel ??
          (defensiveCurrency === null ? "—" : "Loading…"),
        soldValue:
          salesSummary?.readStatus === "error"
            ? "Unable"
            : salesSummary?.readStatus === "loading" ||
                salesSummary?.readStatus === "disabled"
              ? "Loading…"
              : soldCount === null
                ? "—"
                : soldCount.toLocaleString("en-GB"),
        scannedValue:
          salesSummary?.readStatus === "error"
            ? "Unavailable"
            : salesSummary?.readStatus === "loading" ||
                salesSummary?.readStatus === "disabled"
              ? "Loading…"
              : salesSummary?.scannedCount === null ||
                  salesSummary?.scannedCount === undefined
                ? "—"
                : salesSummary.scannedCount.toLocaleString("en-GB"),
        capacityLabel: formatCapacityLabel(view),
        capacity: soldCount === null ? null : capacity,
        progress:
          capacity !== null && capacity > 0 && soldCount !== null
            ? Math.min(1, soldCount / capacity)
            : 0,
        refreshErrorLabel:
          salesSummary?.readStatus === "stale-error"
            ? "Unable to refresh"
            : undefined,
      };
    }
    return map;
  }, [
    liveEventViews,
    currentBrand?.defaultCurrency,
    eventSalesSummaries,
    liveRsvpSummaryById,
  ]);

  // ORCH-1038: the no-brand / choose-brand / add-venue / deck-readiness /
  // rule-ladder / offering-chooser logic now lives in the shared useBusinessTodos
  // hook + handleTodoAction below.

  // ORCH-1143 — scan on EVERY live kind (event/experience/trip). The scan
  // backend (biz_ticket_scan) + /event/[id]/scanner are event-type-agnostic
  // (INVESTIGATE_ORCH-1143 verdict A/A/A) — /event/[id]/scanner is the SHARED
  // scanner route for all kinds (no /experience or /trip scanner route). On web
  // it routes to the ORCH-1099 kind-aware "Scan tickets in the app" EmptyState,
  // NOT a dead tap. Do NOT re-add a `kind === "event"` gate here.
  // I-PROPOSED-ORCH1143-LIVE-SCAN-ALL-KINDS.
  const handleScanPress = useCallback(
    (id: string): void => {
      const item = liveItems.find((candidate) => candidate.id === id);
      const route =
        (item?.source as LiveEvent | undefined)?.event_type === "rsvp"
        ? `/rsvp/${id}/scanner`
        : `/event/${id}/scanner`;
      router.push(route as never);
    },
    [router, liveItems],
  );

  const handleOpenPulseOffering = useCallback(
    (item: UpcomingItem): void => {
      const source = item.source as LiveEvent;
      const entityType = source.event_type === "rsvp"
        ? "rsvp"
        : item.kind === "experience"
          ? "experience"
          : item.kind === "trip"
            ? "trip"
            : "event";
      const destination = routeForBusinessRecent({
        id: item.id,
        entityType,
        destination: "detail",
      });
      if (destination !== null) router.push(destination as never);
    },
    [router],
  );

  // ORCH-1038 — unified smart to-do list: derived from live state, ordered by
  // priority, auto-vanishing as conditions are met. Single source of truth shared
  // with Hub (useBusinessTodos).
  const allTodos = useBusinessTodos();

  // ── #4389 H1 / H2 / HT ────────────────────────────────────────────────
  const homeBrandId = currentBrand?.id ?? null;
  const setupChecklist = useBrandSetupChecklist(homeBrandId, { passive: true }).data;
  const setupIncomplete = setupChecklist !== undefined && !setupChecklist.facts.complete;
  const paymentsReady = setupChecklist?.facts.complete === true;
  // H1 is Home's own surface for the checklist; the To do row stays for Hub.
  const todos = useMemo(
    () => (setupIncomplete ? allTodos.filter((t) => t.id !== "finish_brand_setup") : allTodos),
    [allTodos, setupIncomplete],
  );
  const promptHydrated = useHomeSetupPromptStore((st) => st.hasHydrated);
  const promptKey =
    user?.id != null && homeBrandId !== null ? homeSetupPromptKey(user.id, homeBrandId) : null;
  const promptSeen = useHomeSetupPromptStore((st) =>
    promptKey !== null ? st.promptSeen[promptKey] === true : true,
  );
  const tapNotNow = useHomeSetupPromptStore((st) =>
    promptKey !== null ? st.tapNotNow[promptKey] === true : false,
  );
  const markPromptSeen = useHomeSetupPromptStore((st) => st.markPromptSeen);
  const markTapNotNow = useHomeSetupPromptStore((st) => st.markTapNotNow);
  // H2: once per device per brand, owners/admins only, an existing brand
  // (not a draft in setup, not "free events only") with something missing.
  const [promptOpenFor, setPromptOpenFor] = useState<string | null>(null);
  const mayManageSetup = tapToPayMayAcceptTerms(callerRank);
  useEffect(() => {
    if (
      !promptHydrated ||
      promptKey === null ||
      promptSeen ||
      setupChecklist === undefined ||
      setupChecklist.facts.complete ||
      setupChecklist.facts.isDraft ||
      setupChecklist.facts.freeOnlyAt !== null ||
      setupChecklist.facts.waitingFor !== null ||
      !mayManageSetup
    ) {
      return;
    }
    markPromptSeen(promptKey);
    setPromptOpenFor(homeBrandId);
  }, [homeBrandId, markPromptSeen, mayManageSetup, promptHydrated, promptKey, promptSeen, setupChecklist]);
  const openSetup = useCallback((): void => {
    if (homeBrandId === null) return;
    router.push(`/brand/${homeBrandId}/setup` as never);
  }, [homeBrandId, router]);

  // HT — Tap to Pay card (moved out of Account) and "Take a payment".
  const tapEntry = useTapToPaySettingsEntry(homeBrandId);
  const tapEligible = tapEntry !== null && tapToPayBrandEligible(currentBrand);
  const tapHint = useTapToPayWarmHint(tapEligible ? homeBrandId : null);
  const tapCardMode = homeTapCardMode({
    os: Platform.OS,
    entryShown: tapEntry !== null,
    brandEligible: tapEligible,
    paymentsReady,
    notNow: !promptHydrated || tapNotNow,
    needsSetup: tapHint === false,
    mayAcceptTerms: tapToPayMayAcceptTerms(callerRank),
  });
  const doorEventIds = useMemo(
    () => (paymentsReady ? doorEventIdsToday(upcoming.liveItems, upcoming.items, new Date()) : []),
    [paymentsReady, upcoming.items, upcoming.liveItems],
  );
  const doorToday = useDoorTodaySummary(doorEventIds);
  const showTakePayment = homeBrandId !== null && paymentsReady && doorEventIds.length > 0;
  const showHomeMessage = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);
  // K1 → Home: "Saved. You can create free events. Set up your bank to sell tickets."
  useEffect(() => {
    if (params.toast !== "free_only") return;
    setToast({ visible: true, message: BRAND_SETUP_SHARED_COPY.k1.toast });
    router.setParams({ toast: undefined } as never);
  }, [params.toast, router]);
  // #4928: lifetime revenue counts door sales (cash, Tap to Pay) as soon as they are paid; this
  // only keeps "Your first sale will show here" away while the figure re-reads.
  const hasDoorSalesToday = doorToday.count > 0;
  // #4389 HT — full width at the bottom of the money panel (never the header).
  const takePaymentButton = showTakePayment && homeBrandId !== null ? (
    <TakePaymentButton
      brandId={homeBrandId}
      tapToPay={tapEligible}
      variant="block"
      onMessage={showHomeMessage}
    />
  ) : undefined;
  // Constitution #10 — the sale's own currency, else the brand's; never a guess.
  const doorTodayCurrency = doorToday.currency ?? currentBrand?.defaultCurrency ?? null;
  const doorTodayLine =
    showTakePayment && !doorToday.isLoading && doorTodayCurrency !== null ? (
      <DoorTodayLine
        count={doorToday.count}
        totalMajor={doorToday.totalMajor}
        currency={doorTodayCurrency}
      />
    ) : undefined;
  const setupSection =
    currentBrand !== null ? (
      <>
        <HomeSetupCard
          brandName={currentBrand.displayName}
          checklist={setupChecklist}
          onContinue={openSetup}
          // #4389 P2 — wide desktop: Continue sits in the title row.
          layout={isWideDesktop ? "inline" : "stacked"}
        />
        {Platform.OS !== "web" && isPhoneContactsAvailable() ? (
          <Suspense fallback={null}>
            <LazyHomeContactsTile brandId={currentBrand.id} brandName={currentBrand.displayName} />
          </Suspense>
        ) : null}
        {tapCardMode !== null && (Platform.OS === "ios" || Platform.OS === "android") ? (
          <Suspense fallback={null}>
            <LazyHomeTapToPayCard
              mode={tapCardMode}
              os={Platform.OS}
              brandId={currentBrand.id}
              brandName={currentBrand.displayName}
              onGetStarted={() => {
                // HT — Apple's awareness splash first, then setup.
                if (openTapToPayAwareness(currentBrand.id)) return;
                router.push(
                  `/account/tap-to-pay?brandId=${encodeURIComponent(currentBrand.id)}` as never,
                );
              }}
              onNotNow={() => {
                if (promptKey !== null) markTapNotNow(promptKey);
              }}
            />
          </Suspense>
        ) : null}
      </>
    ) : null;
  // #3660 — every BusinessTodoAction kind must route through the shared
  // dispatcher. Pending invites push a dedicated Accept/Decline route so the
  // tap cannot fall through to Account/profile when local sheet state fails.
  const handleTodoAction = useCallback(
    (todo: BusinessTodo): void => {
      dispatchBusinessTodoAction(todo, {
        openBrandSwitcher: () => setSheetVisible(true),
        openUniversalCreator: () => setIsUniversalCreatorOpen(true),
        route: (path) => {
          router.push(path as never);
        },
        openPendingInvite: (invitationId, brandName) => {
          router.push(pendingBrandInviteRoute(invitationId, brandName) as never);
        },
        // #4736 — "Add a bank to get paid" opens the get-paid sheet in place.
        openGetPaid: (brandId) => setGetPaidBrandId(brandId),
      });
    },
    [router],
  );

  const renderRecentState = (): React.ReactElement | null => {
    if (recent.state === "loading") {
      return (
        <View style={styles.recentSkeletons} accessibilityLiveRegion="polite">
          {[0, 1, 2].map((value) => (
            <View key={value} style={styles.recentSkeleton} />
          ))}
        </View>
      );
    }
    if (recent.state === "offline-empty") {
      return (
        <RecentStatePanel
          title="Recent is offline"
          description="Reconnect to load your recent work."
        />
      );
    }
    if (recent.state === "permission") {
      return (
        <RecentStatePanel
          title="Recent isn’t available for this brand"
          description="Your access may have changed. Switch brands or ask a brand owner for access."
        />
      );
    }
    if (recent.state === "error-empty") {
      return (
        <RecentStatePanel
          title="Couldn’t load Recent"
          description="Your work is still safe. Check your connection and try again."
          cta={{ label: "Try again", onPress: () => void recent.retry() }}
        />
      );
    }
    if (recent.state === "omitted") {
      return (
        <RecentStatePanel
          title="Nothing recent is available"
          description="Those items may have been removed or you may no longer have access. Open something else to start again."
        />
      );
    }
    if (recent.state === "empty") {
      return (
        <HomeRecentAriPrompt
          compact={isWideDesktop}
          onOpenAri={handleOpenFreshAri}
        />
      );
    }
    return null;
  };

  const recentBanner =
    recent.state === "offline-cached"
      ? "You’re offline — showing saved Recent."
      : recent.state === "error-cached"
        ? "Couldn’t refresh Recent. Showing saved work."
        : recent.state === "refreshing"
          ? "Updating…"
          : null;

  const venueStaffSurface = currentBrand === null
    ? null
    : role.isLoading || role.isAuthReady === false
      ? "resolving"
      : role.isError || role.role === null
        ? "denied"
        : role.role === "venue_staff"
          ? "staff"
          : null;
  // #3355 bug 16 — each surface below mounts its OWN BrandSwitcherSheet.
  // Creating a brand switches the current brand at step 1 and the new
  // brand's role starts loading, which used to swap the surface underneath
  // the open sheet and unmount the creation flow after step 1. While the
  // switcher is open the surface stays the one it was opened on.
  const liveSurface: "staff" | "scanner" | "home" =
    venueStaffSurface !== null && currentBrand !== null
      ? "staff"
      : isScannerOnlyRank(callerRank)
        ? "scanner"
        : "home";
  const surface = useLatchedWhileOpen(liveSurface, sheetVisible);
  if (surface === "staff" && currentBrand !== null) {
    return (
      <Suspense fallback={<View style={styles.host} />}>
        <LazyVenueStaffHomeBoundary
          mode={venueStaffSurface ?? "resolving"}
          brandId={currentBrand.id}
          brandName={currentBrand.displayName}
          onBrandTap={handleOpenSwitcher}
          onRoleRetry={() => void role.refetch()}
          switcherVisible={sheetVisible}
          onSwitcherClose={handleCloseSheet}
          onBrandCreated={handleBrandCreated}
          onDefaultBrandSaveError={handleDefaultBrandSaveError}
          onRequestDeleteBrand={handleRequestDeleteBrand}
          toastVisible={toast.visible}
          toastMessage={toast.message}
          onToastDismiss={handleDismissToast}
        />
      </Suspense>
    );
  }

  // ORCH-1055: rank-10 scanner — render the door-only surface. All hooks
  // above have run unconditionally; this is a render-time branch, safe
  // under rules-of-hooks. rank<scanner (i.e. rank 0 / no membership)
  // falls through to the regular Home so the empty-brand prompt can
  // still drive onboarding.
  if (surface === "scanner") {
    return <ScannerHome />;
  }

  if (showFullRecent) {
    return (
      <RecentFullScreen
        recent={recent}
        pageCount={recentPageCount}
        onBack={() => router.replace("/(tabs)/home" as never)}
        onRequestNextPage={() =>
          setRecentPageCount((count) => Math.min(8, count + 1))
        }
      />
    );
  }

  return (
    <View
      style={[
        styles.host,
        {
          paddingTop: insets.top + (Platform.OS === "web" ? space[2] : 0),
        },
      ]}
    >
      <View style={styles.barWrap}>
        <TopBar
          leftKind="brand"
          onBrandTap={handleOpenSwitcher}
          onDiscardDraft={handleRequestDeleteBrand}
          brandLoading={brandPending}
          extraRightSlot={
            // #4420 B5 — phone: Create is the centre BottomNav button, so the
            // tab-root trailing slot is only chat, bell and profile. Desktop
            // web keeps the top-bar Create (I-DESKTOP-GATE-VIA-HOOK).
            isWideDesktop ? (
              <IconChrome
                icon="plus"
                size={36}
                onPress={() => setIsUniversalCreatorOpen(true)}
                accessibilityLabel="Create event, experience, or trip"
                testID="home-universal-creator-button"
              />
            ) : undefined
          }
        />
      </View>

      {/* #4931 §5.7 — "Notifications are off" with its fix (hidden on web,
          when push works, and for 7 days after Not now). At large text it can
          be taller than the screen, so there it scrolls with the page. */}
      {currentBrand !== null && !bannerScrolls ? pushOffBanner : null}

      {/* #4304 — "Ask Ari to do something…" sits under the top bar, outside
          the scroll containers (it is a text field; ORCH-0892 / #1841). */}
      {/* Hidden while Recent is empty: that state carries its own Ari prompt. */}
      {currentBrand !== null && recent.state !== "empty" ? (
        <View style={styles.todoWrap}>
          <HomeAskAri onAskAri={handleAskAri} />
          {/* #4389 (Seth): Take a payment lives only in the money panel. */}
        </View>
      ) : null}

      {/* ORCH-1038 — unified smart to-do toggle, flush under the top bar, full
          top-bar width, on Home + Hub. Hides entirely when there is nothing to do. */}
      {isWideDesktop ? (
        <View style={styles.todoWrap}>
          <BusinessTodoToggle
            todos={todos}
            onAction={handleTodoAction}
            testID="business-todo-toggle"
          />
        </View>
      ) : null}

      {isWideDesktop ? (
        <ScrollView
          testID="home-desktop-content"
          style={styles.desktopOuterScroll}
          contentContainerStyle={[styles.scroll, styles.desktopScroll]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
            />
          }
        >
          {currentBrand === null ? (
            brandPending ? (
              <HomeBrandLoading />
            ) : null
          ) : (
            <>
              {/* #4389 P2 — the same 16px gutter as the pulse panel below,
                  so the card's edges line up with the other Home panels. */}
              <View style={styles.setupWrap} testID="home-desktop-setup-wrap">
                {setupSection}
              </View>
              <BusinessPulsePanel
                brandId={currentBrand.id}
                defaultCurrency={currentBrand.defaultCurrency ?? null}
                canViewPayments={canViewPayouts}
                liveItems={liveItems}
                upcomingItems={upcoming.items}
                liveMetricsById={liveMetricsById}
                onScanPress={handleScanPress}
                onOpenOffering={handleOpenPulseOffering}
                moneyAction={takePaymentButton}
                hasOtherSales={hasDoorSalesToday}
                moneyFootnote={doorTodayLine}
              />
              <Suspense fallback={null}>
                <HomeAdsSection brandId={currentBrand.id} />
              </Suspense>

              <View style={styles.desktopUpcomingPane}>
                <View style={styles.sectionHeaderRow}>
                  <Text accessibilityRole="header" style={styles.sectionTitle}>
                    Recent
                  </Text>
                  {recent.total > 10 ? (
                    <SeeAllRecentButton onPress={handleSeeAllEvents} />
                  ) : null}
                </View>
                {recentBanner === null ? null : (
                  <View style={styles.recentBannerRow}>
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.recentBanner}
                    >
                      {recentBanner}
                    </Text>
                    {recent.state === "error-cached" ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Retry loading Recent"
                        onPress={() => void recent.retry()}
                        style={styles.recentRetryButton}
                      >
                        <Text style={styles.sectionLink}>Retry</Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}
                <View
                  testID="home-desktop-recent-grid"
                  onLayout={recentGrid.onLayout}
                  style={[styles.desktopUpcomingList, styles.desktopEventsGrid]}
                >
                  {renderRecentState()}
                  {recent.rows.slice(0, 10).map((row) => (
                    <View
                      key={`${row.entityType}:${row.entityId}`}
                      style={[styles.desktopEventCell, { width: recentGrid.cellWidth }]}
                    >
                      <RecentRow
                        row={row}
                        fixedHeight
                        onPress={() => handleOpenRecent(row)}
                      />
                    </View>
                  ))}
                </View>
              </View>
            </>
          )}
        </ScrollView>
      ) : currentBrand === null && brandPending ? (
        <HomeBrandLoading />
      ) : currentBrand === null ? (
        <FlatList
          testID="home-mobile-scroll"
          style={styles.mobileUpcomingList}
          data={[] as BusinessRecentPointer[]}
          renderItem={() => null}
          ListHeaderComponent={
            <View style={styles.todoWrap}>
              <BusinessTodoToggle
                todos={todos}
                onAction={handleTodoAction}
                presentation="page-flow"
                testID="business-todo-toggle"
              />
            </View>
          }
          contentContainerStyle={[
            styles.mobileUpcomingContent,
            { paddingBottom: space[7] * 4 + insets.bottom },
          ]}
          showsVerticalScrollIndicator={false}
        />
      ) : (
        // orch-0974-lock-pane:begin-mobile-populated
        <FlatList
          testID="home-mobile-scroll"
          style={styles.mobileUpcomingList}
          data={recent.rows.slice(0, 10)}
          keyExtractor={(row) => `${row.entityType}:${row.entityId}`}
          renderItem={({ item }) => (
            <View style={styles.mobileRecentRowWrap}>
              <RecentRow row={item} onPress={() => handleOpenRecent(item)} />
            </View>
          )}
          ItemSeparatorComponent={() => (
            <View style={styles.mobileUpcomingSep} />
          )}
          ListHeaderComponent={
            <>
              {bannerScrolls ? pushOffBanner : null}
              <View style={styles.todoWrap}>
                <BusinessTodoToggle
                  todos={todos}
                  onAction={handleTodoAction}
                  presentation="page-flow"
                  testID="business-todo-toggle"
                />
              </View>
              <View style={styles.setupWrap}>{setupSection}</View>
              <BusinessPulsePanel
                brandId={currentBrand.id}
                defaultCurrency={currentBrand.defaultCurrency ?? null}
                canViewPayments={canViewPayouts}
                liveItems={liveItems}
                upcomingItems={upcoming.items}
                liveMetricsById={liveMetricsById}
                onScanPress={handleScanPress}
                onOpenOffering={handleOpenPulseOffering}
                moneyAction={takePaymentButton}
                hasOtherSales={hasDoorSalesToday}
                moneyFootnote={doorTodayLine}
              />
              <Suspense fallback={null}>
                <HomeAdsSection brandId={currentBrand.id} />
              </Suspense>
              <View style={styles.mobileRecentHeaderWrap}>
                <View style={styles.mobileSectionHeaderRow}>
                  <Text accessibilityRole="header" style={styles.sectionTitle}>
                    Recent
                  </Text>
                  {recent.total > 10 ? (
                    <SeeAllRecentButton onPress={handleSeeAllEvents} />
                  ) : null}
                </View>
                {recentBanner === null ? null : (
                  <View style={styles.recentBannerRow}>
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.recentBanner}
                    >
                      {recentBanner}
                    </Text>
                    {recent.state === "error-cached" ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Retry loading Recent"
                        onPress={() => void recent.retry()}
                        style={styles.recentRetryButton}
                      >
                        <Text style={styles.sectionLink}>Retry</Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}
                {renderRecentState()}
              </View>
            </>
          }
          contentContainerStyle={[
            styles.mobileUpcomingContent,
            { paddingBottom: space[7] * 4 + insets.bottom },
          ]}
          refreshControl={
            <RefreshControl
              // #4420 (device round 2): only the host's own pull shows the
              // spinner. Recent's background refetches (focus, realtime) were
              // parking it over the To-do card on first load.
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
            />
          }
          showsVerticalScrollIndicator={false}
        />
        // orch-0974-lock-pane:end-mobile-populated
      )}

      {/* #3355 — the switcher loads when the owner opens it, like Hub,
          Account and Marketing already do (#3493). */}
      {getPaidBrandId !== null ? (
        <LazyGetPaidSheet
          visible
          brandId={getPaidBrandId}
          onClose={() => setGetPaidBrandId(null)}
        />
      ) : null}
      {sheetVisible ? (
        <Suspense fallback={null}>
          <LazyBrandSwitcherSheet
            visible
            onClose={handleCloseSheet}
            onBrandCreated={handleBrandCreated}
            onDefaultBrandSaveError={handleDefaultBrandSaveError}
            onRequestDeleteBrand={handleRequestDeleteBrand}
          />
        </Suspense>
      ) : null}

      {/* ORCH-0826 M0: universal creator sheet (Create event/experience/trip) */}
      {isUniversalCreatorOpen ? (
        <Suspense fallback={null}>
          <LazyUniversalCreatorSheet
            visible
            onClose={() => setIsUniversalCreatorOpen(false)}
          />
        </Suspense>
      ) : null}

      {promptOpenFor !== null && promptOpenFor === homeBrandId && setupChecklist !== undefined && currentBrand !== null ? (
        <Suspense fallback={null}>
          <LazyHomeSetupPromptSheet
            visible
            brandName={currentBrand.displayName}
            facts={setupChecklist.facts}
            onLater={() => setPromptOpenFor(null)}
            onFinish={() => {
              setPromptOpenFor(null);
              openSetup();
            }}
          />
        </Suspense>
      ) : null}

      {deleteSheetVisible ? (
        <Suspense fallback={null}>
          <LazyBrandDeleteSheet
            visible
            brand={brandPendingDelete}
            accountId={user?.id ?? null}
            onClose={handleCloseDeleteSheet}
            onDeleted={handleBrandDeleted}
          />
        </Suspense>
      ) : null}

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={handleDismissToast}
        />
      </View>
    </View>
  );
}

// issue #3345 — Home while the selected brand loads: the same calm skeleton
// language as Recent's loading state, never the brandless empty Home.
const HomeBrandLoading: React.FC = () => (
  <View
    style={styles.brandLoading}
    testID="home-brand-loading"
    accessible
    accessibilityRole="progressbar"
    accessibilityLabel="Loading your brand"
    accessibilityState={{ busy: true }}
  >
    {[0, 1, 2].map((value) => (
      <View key={value} style={styles.recentSkeleton} />
    ))}
  </View>
);

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  brandLoading: {
    paddingHorizontal: space[4],
    paddingTop: space[6],
    gap: space[4],
  },
  barWrap: {
    paddingHorizontal: space[4],
    paddingBottom: space[2],
  },
  // ORCH-1038 — to-do toggle wrapper: matches the top bar's horizontal padding
  // so the toggle is flush + the same width as the bar above it.
  todoWrap: {
    paddingHorizontal: space[4],
    paddingBottom: space[2],
  },
  // #4389 — H1 card + Tap to Pay card, between To do and the money panel.
  setupWrap: {
    paddingHorizontal: space[4],
  },
  scroll: {
    paddingHorizontal: space[4],
    paddingVertical: space[6],
    paddingBottom: space[7] * 4,
  },
  desktopOuterScroll: {
    flex: 1,
  },
  desktopScroll: {
    paddingHorizontal: 0,
    paddingTop: space[2],
    paddingBottom: space[6],
  },
  desktopUpcomingPane: {
    // #4420: in page flow, never height-constrained or clipped.
  },
  desktopUpcomingList: {
    marginTop: space[2],
  },
  emptyScroll: {
    paddingHorizontal: space[4],
    paddingVertical: space[6],
    paddingBottom: space[7] * 4,
  },
  mobileBody: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: space[4],
    // #1616 — `paddingTop` deliberately ABSENT (not `0`): `spacing` has no zero
    // token, and an absent key is honest where a `0` invites someone to
    // "restore" it. It was one of the three paddings that stacked to 56pt of
    // dead space between the Home summary and the Recent header.
  },
  mobileNoVenueBody: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: space[4],
    paddingTop: space[4],
  },
  lockedZone: {
    flexShrink: 0,
  },
  mobileSectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 0,
    // #1616 — space[6] (24) -> space[2] (8). Converges on the desktop
    // pane's `sectionHeaderRow`, which already uses space[2]; the mobile pane
    // was the outlier. Post-change rhythm: 16pt between adjacent cards, 24pt
    // before a section header.
    paddingTop: space[2],
    paddingBottom: space[4],
  },
  mobileUpcomingList: {
    flex: 1,
    minHeight: 0,
  },
  mobileUpcomingContent: {
    paddingBottom: space[7] * 4,
  },
  mobileRecentHeaderWrap: {
    paddingHorizontal: space[4],
  },
  mobileRecentRowWrap: {
    paddingHorizontal: space[4],
  },
  mobileUpcomingSep: {
    height: space[2],
  },
  smallPhoneLadderHost: {
    flexShrink: 0,
    paddingTop: space[2],
  },
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: space[7],
    paddingHorizontal: space[4],
  },

  // Empty state ---------------------------------------------------------
  emptyCol: {
    gap: space[4],
  },
  emptyTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    marginTop: space[1],
  },
  emptyBody: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    marginTop: space[2],
  },
  emptyChipName: {
    color: color.text1,
    fontWeight: "600",
  },
  // ORCH-0826 M0: emphasis style for the empty-state copy pointing at
  // the top-bar "+" universal creator.
  emptyEmphasis: {
    fontWeight: "700",
    color: color.text1,
  },

  // Greeting ------------------------------------------------------------
  greetingTier: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 0.4,
    color: color.text3,
    textTransform: "uppercase",
  },

  // Section header ------------------------------------------------------
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[1],
    paddingTop: space[2],
  },
  sectionTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
  },
  sectionLink: {
    fontSize: type.small.fontSize,
    color: color.text1,
    fontWeight: "600",
  },
  sectionLinkButton: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[2],
    borderRadius: radiusTokens.sm,
  },
  sectionLinkButtonPressed: { opacity: 0.65 },
  // #4420: the focus ring is paper (TOKENS §5), not orange.
  sectionLinkButtonFocused: {
    borderWidth: 2,
    borderColor: color.focus,
  },
  recentBannerRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
  },
  recentRetryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  recentBanner: {
    flex: 1,
    color: color.text2,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    paddingBottom: space[2],
  },
  recentSkeletons: {
    width: "100%",
    gap: space[2],
    paddingBottom: space[4],
  },
  recentSkeleton: {
    height: RECENT_TILE_HEIGHT,
    borderRadius: radiusTokens.lg,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    opacity: 0.55,
  },
  nextActionChooser: {
    marginBottom: space[4],
  },

  // Event rows ----------------------------------------------------------
  eventsCol: {
    gap: space[2],
  },
  desktopEventsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 0,
    marginHorizontal: -space[1],
    paddingBottom: space[6],
  },
  desktopEventCell: {
    paddingHorizontal: space[1],
    marginBottom: space[2],
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    padding: space[2],
    borderRadius: radiusTokens.lg,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  eventCoverWrap: {
    width: 56,
    height: 56,
    flexShrink: 0,
  },
  eventTextCol: {
    flex: 1,
    minWidth: 0,
  },
  eventPillRow: {
    flexDirection: "row",
    marginBottom: 2,
  },
  eventTitle: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  eventWhen: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text2,
  },
  eventSoldCol: {
    alignItems: "flex-end",
    paddingRight: 2,
    minWidth: 74,
  },
  eventSoldValue: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  eventRevenueValue: {
    fontSize: 11,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
    marginTop: 2,
  },
  eventSoldLabel: {
    fontSize: 10,
    color: color.text3,
  },

  // Empty action --------------------------------------------------------
  emptyBuildAction: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: space[1],
    minHeight: 40,
    paddingHorizontal: space[2],
    paddingVertical: space[1],
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
    marginTop: space[4],
  },
  emptyBuildActionText: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: "600",
    color: color.text1,
  },
});
