/**
 * /trip/[id] — operator trip dashboard. Tr2 (ORCH-0859).
 *
 * ORCH-0913 replaces the legacy Overview / Travelers / Money tab strip with
 * event-dashboard parity: action tiles, KPI strip, pricing tiers, recent
 * activity, then the cancel CTA. Travelers and Money now live on dedicated
 * routes.
 *
 * [ORCH-0913 deliberate divergence from event] Edit trip remains the first
 * action tile because trip operators edit drafts more frequently than event
 * operators (#4420: the shared tile page has no primary styling, so the
 * divergence is kept as position). Do not move it during parity cleanup.
 */

import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import {
  color,
  space,
  type,
} from "../../../src/constants/designSystem";
import { ConfirmDialog } from "../../../src/components/ui/ConfirmDialog";
import { GlassCard } from "../../../src/components/ui/GlassCard";
import { IconChrome } from "../../../src/components/ui/IconChrome";
import { SafeScreen } from "../../../src/components/ui/SafeScreen";
import { ShareModal } from "../../../src/components/ui/ShareModal";
import { TopBar } from "../../../src/components/ui/TopBar";
import { Toast } from "../../../src/components/ui/Toast";
// ORCH-0874 [Trip surfaces visual parity with Events]: hero + action grid +
// header right-slot share/moreH + manage menu + cancel-trip CTA.
import { EventDetailKpiCard } from "../../../src/components/event/EventDetailKpiCard";
import {
  EventDetailActivityRow,
  activityRowKey,
  type ActivityEvent,
} from "../../../src/components/event/EventDetailActivityRow";
import { EventDetailTicketTypeRow } from "../../../src/components/event/EventDetailTicketTypeRow";
import {
  buildOfferingDashboardTiles,
  withListingInsights,
} from "../../../src/components/offering/offeringDashboardTiles";
import { summarizeEventMoney } from "../../../src/utils/moneySummary";
import { currencyCodeOrNull } from "../../../src/utils/currency";
import { useEventBuyerNoticeStatus } from "../../../src/hooks/useEventBuyerNoticeStatus";
import { useEventOrders } from "../../../src/hooks/useEventOrders";
import { useCancelBusinessEvent } from "../../../src/hooks/useBusinessEvents";
import { useOfferingPayoutMoney } from "../../../src/hooks/useOfferingPayoutMoney";
import { TripManageMenu } from "../../../src/components/trip/TripManageMenu";
import {
  TripDetailHeroStatusPill,
  deriveTripLifecycleStatus,
} from "../../../src/components/trip/TripDetailHeroStatusPill";
import { TripDetailKpiCard } from "../../../src/components/trip/TripDetailKpiCard";
import { Pill } from "../../../src/components/ui/Pill";
import { DesktopColumns } from "../../../src/components/ui/DesktopCanvas";
import { useResponsiveLayout } from "../../../src/hooks/useResponsiveLayout";
import {
  OfferingHomeHeader,
  OfferingTilePage,
  useOfferingPromote,
  type OfferingTile,
} from "../../../src/components/offering/OfferingHome";
// issue #3237 — the one-shot "Published. It's live." banner after a publish,
// and the rule that keeps a draft from offering links that open "not found".
import { useJustPublishedArrival } from "../../../src/hooks/useJustPublishedArrival";
import { LazyPublishedBanner } from "../../../src/components/offering/LazyPublishedBanner";
import { canOfferPublicLinks } from "../../../src/utils/offeringPublicLinks";
import { Button } from "../../../src/components/ui/Button";
import { SignedInNotFoundNotice } from "../../../src/components/auth/SignedInNotFoundNotice";
// #3259 — names the signed-in account on the settled-null branch below.
import { useSwitchAccount } from "../../../src/hooks/useSwitchAccount";
import {
  tripKeys,
  useTrip,
  useSoftDeleteTrip,
} from "../../../src/hooks/useTrips";
import { useTripOrders } from "../../../src/hooks/useTripOrders";
import { useCurrentBrandRole } from "../../../src/hooks/useCurrentBrandRole";
import { canPerformAction } from "../../../src/utils/permissionGates";
import { ActionTile } from "../../../src/components/event/ActionTile";
import { useSuccessfulBusinessRecentOpen } from "../../../src/hooks/useBusinessRecent";
import { isScannerOnlyRank } from "../../../src/utils/navTabGate";
// ORCH-0873 [Tr3 Stage 2 UI] — Money tab data.
import { useInstallmentsForBrandTrips } from "../../../src/hooks/useOrderInstallments";
import type { OrderInstallmentForBrand } from "../../../src/services/orderInstallmentsService";
import {
  readTripSoldCountsByTier,
  type TripPricingTier,
} from "../../../src/services/tripsService";
import type { EventCoverMediaType, TicketStub } from "../../../src/store/draftEventStore";
import {
  formatTripHeroSubline,
  formatTripSpotsLabel,
  resolveTripTierSoldCount,
  tripDashboardBundleProofTestID,
} from "../../../src/utils/tripDashboardDisplay";
import {
  cancelDoneToast,
  knownPaidOrderCount,
  nothingToRefundIsKnown,
} from "../../../src/utils/cancelEventCopy";
import { cancelTripDialogDescription } from "../../../src/utils/cancelTripCopy";
// #3372 — naira shows "₦", not "NGN", on the host trip screen (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";

function formatCurrency(cents: number, currency: string): string {
  try {
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currency || "USD",
      }).format(cents / 100),
      currency,
    );
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function tripTierToTicketStub(tier: TripPricingTier, index: number): TicketStub {
  return {
    id: tier.ticketTypeId,
    name: tier.tierName,
    priceGbp: tier.priceCents / 100,
    currency: tier.currency,
    capacity: tier.quantityTotal,
    isFree: tier.priceCents === 0,
    isUnlimited: tier.isUnlimited,
    visibility: "public",
    displayOrder: index,
    approvalRequired: false,
    passwordProtected: false,
    password: null,
    // ORCH-0948: trip waitlist deferred to a future ORCH — see SPEC §2 non-goal.
    waitlistEnabled: false,
    minPurchaseQty: 1,
    maxPurchaseQty: null,
    allowTransfers: true,
    description: null,
    saleStartAt: null,
    saleEndAt: null,
    availableAt: "both",
  };
}

function getOrderTierId(order: { intakeFormData: unknown | null }): string | null {
  if (!Array.isArray(order.intakeFormData)) return null;
  const entry = order.intakeFormData[0] as
    | { ticket_type_id?: unknown }
    | undefined;
  return typeof entry?.ticket_type_id === "string" ? entry.ticket_type_id : null;
}

function buyerLabel(input: {
  buyerName: string | null;
  buyerEmail: string | null;
}): string {
  return input.buyerName ?? input.buyerEmail ?? "Anonymous";
}

function normalizeCoverMediaType(value: string | null): EventCoverMediaType | null {
  if (value === "image" || value === "video" || value === "gif") return value;
  return null;
}

// Draft deletion remains on biz_soft_delete_trip. Published Trips use the
// canonical event cancellation path below, which can cancel booked Trips.
const TRIP_DRAFT_DELETE_DESCRIPTION =
  "This takes the trip down for good. A trip that has bookings can't be cancelled here: nothing will change. You can't undo this.";
const TRIP_DRAFT_DELETE_HAS_BOOKINGS_COPY =
  "This trip has bookings, so it wasn't cancelled. Nothing was changed. Email support@usemingla.com for help.";
const TRIP_CANCEL_ERROR = "Could not cancel trip. Try again.";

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

export default function TripDashboardRoute(): React.ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signedInEmail, onSwitchAccount } = useSwitchAccount();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const tripQuery = useTrip(typeof eventId === "string" ? eventId : null);
  const ordersQuery = useTripOrders(typeof eventId === "string" ? eventId : null);
  // Pass 2 — OrderRecord-shaped orders (read by event_id) for the revenue/
  // payout card. Trips are events-rows, so the shared orders read + money
  // summary apply identically (payout needs the Stripe app-fee columns this
  // service returns, which useTripOrders does not surface).
  const recordOrdersQuery = useEventOrders(
    typeof eventId === "string" ? eventId : null,
  );
  const brandId = tripQuery.data?.brandId ?? null;
  useSuccessfulBusinessRecentOpen({
    brandId, entityType: "trip", entityId: typeof eventId === "string" ? eventId : null,
    ready: tripQuery.data != null && !tripQuery.isLoading && !tripQuery.isError,
    title: tripQuery.data?.title, coverUrl: tripQuery.data?.coverMediaUrl,
    coverPosterUrl: tripQuery.data?.coverMediaPosterUrl,
    coverType: normalizeCoverMediaType(tripQuery.data?.coverMediaType ?? null),
    status: tripQuery.data?.status,
  });
  const currentBrandRole = useCurrentBrandRole(brandId);
  const canShowListingInsights =
    !currentBrandRole.isLoading &&
    !currentBrandRole.isError &&
    currentBrandRole.role !== null &&
    !isScannerOnlyRank(currentBrandRole.rank);
  const installmentsQuery = useInstallmentsForBrandTrips(brandId, {
    tripEventId: typeof eventId === "string" ? eventId : undefined,
  });
  const [toast, setToast] = useState<{
    visible: boolean;
    kind: "success" | "warn" | "error" | "info";
    message: string;
  }>({ visible: false, kind: "info", message: "" });
  // ORCH-0874 [Trip surfaces visual parity with Events]: header right-slot
  // share + moreH state, plus cancel-trip dialog state.
  const [shareModalVisible, setShareModalVisible] = useState<boolean>(false);
  const [manageMenuVisible, setManageMenuVisible] = useState<boolean>(false);
  const [cancelDialogVisible, setCancelDialogVisible] = useState<boolean>(false);
  const [cancelSubmitting, setCancelSubmitting] = useState<boolean>(false);
  // #4931 — read while the dialog is open; anything but a known yes says nothing.
  const guestsToldOfCancel = useEventBuyerNoticeStatus(
    cancelDialogVisible && typeof eventId === "string" ? eventId : null,
  )?.cancelLive === true;
  const [cancelError, setCancelError] = useState<string | null>(null);
  const softDeleteMutation = useSoftDeleteTrip();
  const cancelMutation = useCancelBusinessEvent();
  // issue #3237 — true once, straight after this trip was published.
  // #3645 — and no longer once it is returned to draft or cancelled.
  const publishedArrival = useJustPublishedArrival(
    typeof eventId === "string" ? eventId : null,
    tripQuery.data?.status,
  );

  const moneyData = useMemo(() => {
    if (installmentsQuery.data === undefined) return null;
    const rowsByOrder = new Map<string, OrderInstallmentForBrand[]>();
    for (const row of installmentsQuery.data) {
      const arr = rowsByOrder.get(row.orderId) ?? [];
      arr.push(row);
      rowsByOrder.set(row.orderId, arr);
    }
    // Sort orders: at-risk first, then by next-due-at ascending.
    const orderIds = [...rowsByOrder.keys()].sort((a, b) => {
      const ra = rowsByOrder.get(a)![0];
      const rb = rowsByOrder.get(b)![0];
      if (ra.orderAtRisk !== rb.orderAtRisk) return ra.orderAtRisk ? -1 : 1;
      const nextA = rowsByOrder
        .get(a)!
        .filter((i) => i.status === "scheduled" || i.status === "failed")
        .map((i) => i.dueAt)
        .sort()[0] ?? "";
      const nextB = rowsByOrder
        .get(b)!
        .filter((i) => i.status === "scheduled" || i.status === "failed")
        .map((i) => i.dueAt)
        .sort()[0] ?? "";
      return nextA.localeCompare(nextB);
    });
    const atRiskOrderCount = new Set(
      installmentsQuery.data
        .filter((r) => r.orderAtRisk)
        .map((r) => r.orderId),
    ).size;
    return { rowsByOrder, orderIds, atRiskOrderCount };
  }, [installmentsQuery.data]);

  // Revenue aggregation (excludes failed/cancelled/refunded orders).
  const revenueByCurrency = useMemo(() => {
    // #962 N2 — key type admits null so a null primaryCurrency (pre-bank brand,
    // no established currency) is a valid `.get` key that resolves to 0.
    if (ordersQuery.data === undefined) return new Map<string | null, number>();
    const map = new Map<string | null, number>();
    for (const o of ordersQuery.data) {
      if (
        o.paymentStatus === "failed" ||
        o.paymentStatus === "cancelled" ||
        o.paymentStatus === "refunded"
      ) {
        continue;
      }
      map.set(o.currency, (map.get(o.currency) ?? 0) + o.totalCents);
    }
    return map;
  }, [ordersQuery.data]);

  const soldCountsByTierQuery = useQuery({
    queryKey:
      typeof eventId === "string"
        ? tripKeys.soldCountsByTier(eventId)
        : ["trips", "__disabled__", "soldCountsByTier"],
    queryFn: () => readTripSoldCountsByTier(eventId as string),
    enabled: typeof eventId === "string" && eventId.length > 0,
    staleTime: 30_000,
  });
  const soldCountByTier = soldCountsByTierQuery.data ?? new Map<string, number>();

  const recentActivity = useMemo<ActivityEvent[]>(() => {
    const events: ActivityEvent[] = [];
    for (const o of ordersQuery.data ?? []) {
      if (o.paymentStatus !== "paid" || o.createdAt.length === 0) continue;
      const tierId = getOrderTierId(o);
      const tier = tripQuery.data?.pricingTiers.find(
        (t) => t.ticketTypeId === tierId,
      );
      events.push({
        kind: "purchase",
        orderId: o.id,
        buyerName: buyerLabel(o),
        summary: `booked ${tier?.tierName ?? "the trip"}`,
        amountGbp: o.totalCents / 100,
        currency: o.currency,
        at: o.createdAt,
      });
    }
    for (const r of installmentsQuery.data ?? []) {
      if (r.status === "collected" && r.collectedAt !== null) {
        events.push({
          kind: "purchase",
          orderId: r.orderId,
          buyerName: buyerLabel(r),
          summary: `paid installment ${r.ordinal}`,
          amountGbp: r.amountCents / 100,
          currency: r.currency,
          at: r.collectedAt,
        });
      }
      if (r.status === "failed" && r.failedAt !== null) {
        events.push({
          kind: "refund",
          orderId: r.orderId,
          buyerName: buyerLabel(r),
          summary: `installment ${r.ordinal} failed`,
          amountGbp: r.amountCents / 100,
          currency: r.currency,
          at: r.failedAt,
        });
      }
    }
    return events
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 5);
  }, [installmentsQuery.data, ordersQuery.data, tripQuery.data?.pricingTiers]);

  // Pass 2 — revenue/payout summary from OrderRecord-shaped orders.
  const tripIdForMoney = tripQuery.data?.id ?? null;
  const moneySummary = useMemo(
    () =>
      summarizeEventMoney({
        expectedCurrency:
          tripQuery.data?.pricingTiers[0]?.currency ??
          tripQuery.data?.revenueCurrency ??
          undefined,
        orders:
          tripIdForMoney === null
            ? []
            : (recordOrdersQuery.data ?? []).filter(
                (o) => o.eventId === tripIdForMoney,
              ),
        doorSales: [],
      }),
    [recordOrdersQuery.data, tripIdForMoney, tripQuery.data],
  );
  // #3645 PR10 — ledger paid-out / on-its-way for THIS trip.
  const offeringPayoutMoney = useOfferingPayoutMoney(
    brandId,
    tripIdForMoney,
    tripQuery.data?.pricingTiers[0]?.currency ??
      tripQuery.data?.revenueCurrency ??
      null,
  );
  const dashboardTiles = useMemo(
    () => withListingInsights(buildOfferingDashboardTiles("trip")),
    [],
  );
  const { isWideDesktop } = useResponsiveLayout();
  // #4420 (TILE_MATRIX P10) — the Promote tile, gated like the event home's.
  const promote = useOfferingPromote(
    brandId,
    tripQuery.data?.id ?? null,
    currentBrandRole.rank,
  );

  if (typeof eventId !== "string" || eventId.length === 0) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Trip not found</Text>
      </SafeScreen>
    );
  }

  if (tripQuery.isLoading) {
    return (
      <SafeScreen style={styles.stateHost}>
        <ActivityIndicator />
      </SafeScreen>
    );
  }

  if (tripQuery.isError) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Couldn&rsquo;t load trip</Text>
        <Text style={styles.body}>
          {tripQuery.error instanceof Error
            ? tripQuery.error.message
            : "Try again."}
        </Text>
      </SafeScreen>
    );
  }

  const trip = tripQuery.data;
  if (trip === null || trip === undefined) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Trip not found</Text>
        {/*
          #3259 — a signed-in reader gets the account named and a way out. The
          client CANNOT tell a deleted row from an RLS-filtered one
          (`.maybeSingle()` returns `{data: null, error: null}` for both), so the
          copy states both possibilities and asserts neither.
        */}
        <SignedInNotFoundNotice
          variant="restricted"
          signedInEmail={signedInEmail}
          onSwitchAccount={onSwitchAccount}
          testID="trip-not-found-signed-in-notice"
        />
      </SafeScreen>
    );
  }

  // ORCH-0947: read canonical tickets-sold count from the trip detail
  // payload (server-derived via biz_trip_tickets_sold). Counting orders
  // client-side underreports because most orders carry >1 ticket.
  const ticketsSold = trip.ticketsSoldCount;
  // #962 N2 — never manufacture a display currency (the old "USD" fallback is a
  // business-display leak too — "do NOT swap to a different literal"). Resolve
  // the trip's REAL currency, or null when the brand has no established currency.
  const primaryCurrency = currencyCodeOrNull(
    [...revenueByCurrency.entries()][0]?.[0] ??
      trip.pricingTiers[0]?.currency ??
      trip.revenueCurrency,
  );
  // Severed from moneySummary.expectedCurrency (which normalizes to "GBP" for a
  // pre-bank brand); drives the KpiCard money — hidden ("—") when null.
  const displayCurrency = currencyCodeOrNull(
    trip.pricingTiers[0]?.currency ?? trip.revenueCurrency,
  );
  const totalRevenue = revenueByCurrency.get(primaryCurrency) ?? 0;
  const spotsLabel = formatTripSpotsLabel(
    ticketsSold,
    trip.businessTrip.capacity,
  );
  const tripLifecycleStatus = deriveTripLifecycleStatus({
    status: trip.status,
    startAt: trip.businessTrip.startAt,
    endAt: trip.businessTrip.endAt,
  });
  const coverMediaType = normalizeCoverMediaType(trip.coverMediaType);
  // issue #3237 — Share and the public page both open the buyer's page, which
  // does not exist for a draft (the public read leaves drafts out).
  const canOpenPublic = canOfferPublicLinks({
    status: trip.status,
    brandSlug: trip.brandSlug,
  });
  const handleShareOpen = (): void => {
    // #3645 — publishing never opens the share sheet by itself.
    if (publishedArrival.isArrivalPress()) return;
    setShareModalVisible(true);
  };
  const handleViewPublic = (): void => {
    if (canOpenPublic) {
      router.push(`/t/${trip.brandSlug}/${trip.slug}` as never);
    }
  };
  const cancelPaidOrderCount = knownPaidOrderCount(
    recordOrdersQuery.status,
    recordOrdersQuery.data ?? [],
  );
  const cancelNothingToRefund = nothingToRefundIsKnown({
    ordersStatus: recordOrdersQuery.status,
    orders: recordOrdersQuery.data ?? [],
    doorSoldCount: 0,
    doorSalesEnabled: false,
  });
  const handleCancelDialogOpen = (): void => {
    setCancelError(null);
    setCancelDialogVisible(true);
  };

  const moneyCards = (
    <>
      <EventDetailKpiCard
        revenueGbp={moneySummary.onlineRevenue}
        payoutGbp={moneySummary.onlineNetMajor}
        paidOutGbp={offeringPayoutMoney?.paidOutMajor ?? null}
        onItsWayGbp={offeringPayoutMoney?.onItsWayMajor ?? null}
        onOpenPayouts={() => trip.brandId != null && router.push(`/brand/${trip.brandId}/payments` as never)}
        currency={displayCurrency}
        readStatus={recordOrdersQuery.status}
        onRetry={() => void recordOrdersQuery.refetch()}
      />
    </>
  );
  // Revenue + spots: below the tiles on phone, in the aside on desktop.
  const tripKpiCard = (
    <TripDetailKpiCard
      revenueLabel={
        primaryCurrency ? formatCurrency(totalRevenue, primaryCurrency) : "—"
      }
      spotsLabel={spotsLabel}
      spotsValueTestID="orch-0950-trip-dashboard-spots-value"
    />
  );

  // #4420 (TILE_MATRIX P10) — the trip's tiles from the per-kind config
  // (dashboardTiles.map keeps each tile's route, label and gate), in the
  // shared order. Edit, Group chat, Promote and Payments are trip extras.
  const configTiles = new Map<string, OfferingTile>();
  dashboardTiles.map((tile) => {
    if (tile.key === "insights" && !canShowListingInsights) return null;
    if (
      tile.requiresPublicPage &&
      (trip.brandSlug === null || trip.brandSlug.length === 0)
    ) {
      return null;
    }
    // issue #3237 — a draft has no public page to open yet.
    if (tile.key === "public" && !canOpenPublic) {
      return null;
    }
    configTiles.set(tile.key, {
      key: tile.key,
      icon: tile.key === "brand" ? "home" : tile.icon,
      label:
        tile.key === "reconciliation"
          ? "Reconcile"
          : tile.key === "blasts"
            ? "Blast"
            : tile.label,
      accessibilityLabel:
        tile.key === "insights"
          ? `Open Insights for ${trip.title}`
          : tile.accessibilityLabel,
      sub:
        tile.key === "guests"
          ? `${ticketsSold} ${ticketsSold === 1 ? "traveler" : "travelers"}`
          : tile.key === "orders"
            ? `${ticketsSold} sold`
            : tile.key === "blasts"
              ? undefined
              : tile.sub,
      onPress: () =>
        router.push(
          tile.route({
            id: trip.id,
            brandSlug: trip.brandSlug,
            slug: trip.slug,
          }) as never,
        ),
    });
    return null;
  });
  const pick = (keys: readonly string[]): OfferingTile[] =>
    keys
      .map((key) => configTiles.get(key))
      .filter((tile): tile is OfferingTile => tile !== undefined);
  const editTile: OfferingTile = {
    key: "edit",
    icon: "edit",
    // #4420 (round-3 item 10) — one Edit tile, the same label in every status, on every home.
    label: "Edit",
    accessibilityLabel: `Edit ${trip.title}`,
    onPress: () => router.push(`/trip/${trip.id}/edit` as never),
  };
  const groupChatTile: OfferingTile = {
    key: "groupChat",
    icon: "chat",
    label: "Group chat",
    onPress: () => router.push(`/event/${trip.id}/group-chat` as never),
  };
  const promoteTile: OfferingTile | null = promote.enabled
    ? {
        key: "promote",
        icon: "megaphone",
        label: "Promote",
        sub: promote.status,
        accessibilityLabel: `Promote ${trip.title}`,
        testID: "trip-tile-promote",
        onPress: promote.open,
      }
    : null;
  const paymentsTile: OfferingTile = {
    key: "payments",
    icon: "receipt",
    label: "Payments",
    sub:
      (moneyData?.atRiskOrderCount ?? 0) > 0
        ? `${moneyData?.atRiskOrderCount} at risk`
        : undefined,
    onPress: () => router.push(`/trip/${trip.id}/money` as never),
  };
  const tripCoreTiles: OfferingTile[] = [
    editTile,
    ...pick(["scan", "scanners"]),
    groupChatTile,
    ...pick(["blasts"]),
    ...(promoteTile !== null ? [promoteTile] : []),
    ...pick(["guests"]),
    // #4514 — "Guest questions": after Travelers, before Orders (marketing
    // manager and up; scanners never see it).
    ...(canPerformAction(currentBrandRole.rank, "READ_FORM_RESPONSES") && !currentBrandRole.isLoading && !currentBrandRole.isError && currentBrandRole.role !== null
      ? [
          {
            key: "guestQuestions",
            icon: "list",
            label: "Guest questions",
            onPress: () => undefined,
            node: (
              <React.Suspense fallback={guestQuestionsTileLoading}>
                <GuestQuestionsTile
                  eventId={trip.id}
                  brandId={trip.brandId}
                  kind="trip"
                  testID="trip-tile-guest-questions"
                />
              </React.Suspense>
            ),
          } satisfies OfferingTile,
        ]
      : []),
    ...pick(["orders", "insights"]),
  ];
  const tripMoreTiles: OfferingTile[] = [
    ...pick(["reconciliation"]),
    paymentsTile,
    ...pick(["public", "brand"]),
  ];

  return (
    <SafeScreen
      style={styles.host}
      testID={tripDashboardBundleProofTestID(trip.id)}
    >
      {/* ORCH-0913-B: share the event dashboard TopBar shell so trip detail
          width/chrome tracks event/[id] instead of carrying a bespoke header. */}
      {/* ORCH-1136 F-1: web-only additive breathing gap so the bar isn't glued
          to the browser viewport top (insets.top === 0 on web). Native uses the
          SafeScreen inset only (+0 here). */}
      <View
        style={[
          styles.headerWrap,
          Platform.OS === "web" ? { paddingTop: space[2] } : null,
        ]}
      >
        <TopBar
          leftKind="back"
          onBack={() => router.back()}
          // #4420 — the kind is the bar title (as on the event home); the
          // trip's name is on the identity card below.
          title="Trip"
          rightSlot={
            <View style={styles.headerRightSlot}>
              {trip.brandSlug !== null && trip.brandSlug.length > 0 && canOpenPublic ? (
                <IconChrome
                  icon="share"
                  size={36}
                  onPress={handleShareOpen}
                  accessibilityLabel="Share trip"
                />
              ) : null}
              <IconChrome
                icon="moreH"
                size={36}
                onPress={() => setManageMenuVisible(true)}
                accessibilityLabel="Trip options"
              />
            </View>
          }
        />
      </View>

      {/* ORCH-0913-A: ScrollView wraps hero + action grid + sections + cancel CTA
          so the entire page scrolls together — only the TopBar header above
          stays fixed. Matches event/[id]/index.tsx:618 boundary (single
          ScrollView starting immediately after the fixed header). Prior to
          ORCH-0913-A the hero and action grid were OUTSIDE the ScrollView,
          which broke parity with event dashboard and left short-viewport
          devices unable to reach the bottom sections without losing the
          tiles. */}
      <ScrollView
        style={styles.body}
        contentContainerStyle={[
          styles.bodyContent,
          // META-ORCH-1059 Pass 1 — clear the phone's bottom bar (home
          // indicator / gesture nav) so content doesn't bleed into it, mirroring
          // the event dashboard (app/event/[id]/index.tsx).
          { paddingBottom: insets.bottom + space[7] },
        ]}
        showsVerticalScrollIndicator={false}
      >
      {/* issue #3237 — publish confirmation. Share and View public page are
          this screen's own handlers, so they open exactly what the header
          Share and the Public page tile open. */}
      {/* #4420 — desktop uses the 8/4 template (as the event home): the trip
          and its tiles in the main column; money, tiers and activity in the
          aside. Phone keeps one column with the money above the tiles. */}
      <DesktopColumns
        main={
          <View style={styles.colStack}>
      {publishedArrival.justPublished ? (
        <LazyPublishedBanner
          kind="trip"
          onShare={canOpenPublic ? handleShareOpen : undefined}
          onViewPublic={canOpenPublic ? handleViewPublic : undefined}
          onDismiss={publishedArrival.dismiss}
          onGetSeen={promote.enabled ? promote.open : undefined}
          testID="trip-published-banner"
        />
      ) : null}
      {/* #4420 (TILE_MATRIX P10) — the compact identity card (it replaced the
          ORCH-0874 200pt photo hero), the same as the event home. */}
      <OfferingHomeHeader
        hue={(function () {
          let h = 0;
          for (let i = 0; i < trip.id.length; i += 1) {
            h = (h * 31 + trip.id.charCodeAt(i)) | 0;
          }
          return Math.abs(h) % 360;
        })()}
        mediaUrl={trip.coverMediaUrl}
        mediaType={coverMediaType}
        // issue #3237 — a draft is not "Upcoming": nothing is on sale.
        pill={trip.status === "draft" ? (
          <Pill variant="draft">Draft</Pill>
        ) : (
          <TripDetailHeroStatusPill status={tripLifecycleStatus} />
        )}
        title={trip.title}
        subline={formatTripHeroSubline({
          startAt: trip.businessTrip.startAt,
          endAt: trip.businessTrip.endAt,
          destinationLocationText: trip.businessTrip.destinationLocationText,
        })}
        sublineTestID="orch-0950-trip-dashboard-hero-subline"
      />

      {/* Pass 2 — single revenue-left / payout-right summary (mirrors the
          event dashboard). Real money from orders read by event_id. Phone
          shows it above the tiles; desktop moves it to the aside. */}
      {isWideDesktop ? null : moneyCards}

      {/* #4420 (TILE_MATRIX P10) — the shared tile page: Edit, Scan, Scanners,
          Group chat, Blast, Promote, Travelers, Orders, Insights, then
          "More for this trip". The per-kind config (META-ORCH-1059 Pass 2)
          still owns each tile's route and label. */}
      <OfferingTilePage
        core={tripCoreTiles}
        more={tripMoreTiles}
        moreLabel="More for this trip"
        testID="trip-dashboard-tiles"
      />
          </View>
        }
        aside={
          <View style={styles.colStack}>
        {isWideDesktop ? moneyCards : null}
        {tripKpiCard}

        <Text style={styles.sectionLabel}>PRICING TIERS</Text>
        {trip.pricingTiers.length === 0 ? (
          <GlassCard variant="base" radius="md" padding={space[4]}>
            <Text style={styles.emptySectionText}>No pricing tiers yet.</Text>
          </GlassCard>
        ) : (
          <View style={styles.tiersList}>
            {trip.pricingTiers.map((tier, index) => (
              <EventDetailTicketTypeRow
                key={tier.ticketTypeId}
                ticket={tripTierToTicketStub(tier, index)}
                soldCount={resolveTripTierSoldCount({
                  ticketTypeId: tier.ticketTypeId,
                  soldCountByTier,
                  tripTicketsSoldCount: ticketsSold,
                  pricingTierCount: trip.pricingTiers.length,
                })}
                capacityTestID={
                  `orch-0950-trip-dashboard-tier-capacity-${tier.ticketTypeId}`
                }
              />
            ))}
          </View>
        )}

        <Text style={styles.sectionLabelSpacer}>RECENT ACTIVITY</Text>
        <GlassCard variant="base" radius="md" padding={space[4]}>
          {recentActivity.length === 0 ? (
            <Text style={styles.emptySectionText}>No activity yet.</Text>
          ) : (
            <View style={styles.activityList}>
              {recentActivity.map((a) => (
                <EventDetailActivityRow key={activityRowKey(a)} event={a} />
              ))}
            </View>
          )}
        </GlassCard>
          </View>
        }
      />

        {/* ORCH-0913: Cancel trip CTA remains last in ScrollView. Only shown for trips
            that are still active (not already ended or cancelled). Mirrors
            event/[id]/index.tsx:770-784 ghost-button bottom pattern. */}
        {trip.status !== "ended" && trip.status !== "cancelled" ? (
          <View style={styles.cancelTripWrap}>
            <Button
              label="Cancel trip"
              variant="ghost"
              size="md"
              onPress={handleCancelDialogOpen}
              fullWidth
              testID="trip-dashboard-cancel-cta"
            />
          </View>
        ) : null}
      </ScrollView>

      {/* ORCH-0874: TripManageMenu (right-slot moreH opens this) */}
      {manageMenuVisible ? (
        <TripManageMenu
          visible
          onClose={() => setManageMenuVisible(false)}
          onShare={handleShareOpen}
          onEdit={() => router.push(`/trip/${trip.id}/edit` as never)}
          onViewPublic={handleViewPublic}
          canOpenPublicPage={canOpenPublic}
          onCancelTrip={() => {
            setManageMenuVisible(false);
            handleCancelDialogOpen();
          }}
          canCancelTrip={
            trip.status !== "draft" &&
            trip.status !== "ended" &&
            trip.status !== "cancelled"
          }
        />
      ) : null}

      {/* ORCH-0874: ShareModal — opened from header share IconChrome or
          TripManageMenu share row */}
      {trip.brandSlug !== null && trip.brandSlug.length > 0 && canOpenPublic ? (
        <ShareModal
          preloadContent
          visible={shareModalVisible}
          onClose={() => setShareModalVisible(false)}
          url={`https://host.usemingla.com/t/${trip.brandSlug}/${trip.slug}`}
          contentKind="trip"
          title={`${trip.title} on Mingla`}
          description={
            trip.description !== null && trip.description.length > 0
              ? trip.description.slice(0, 200)
              : trip.title
          }
        />
      ) : null}

      {/* ORCH-0874: Cancel-trip ConfirmDialog (typeToConfirm) */}
      <ConfirmDialog
        visible={cancelDialogVisible}
        onClose={() => {
          if (cancelSubmitting) return;
          setCancelError(null);
          setCancelDialogVisible(false);
        }}
        onConfirm={async () => {
          setCancelError(null);
          setCancelSubmitting(true);
          try {
            if (trip.status === "draft") {
              const result = await softDeleteMutation.mutateAsync({
                eventId: trip.id,
                brandId: trip.brandId,
              });
              if (result.rejected) {
                setCancelDialogVisible(false);
                setToast({
                  visible: true,
                  kind: "warn",
                  message: TRIP_DRAFT_DELETE_HAS_BOOKINGS_COPY,
                });
                return;
              }
              setCancelDialogVisible(false);
              setToast({
                visible: true,
                kind: "info",
                message: "Trip cancelled.",
              });
              setTimeout(() => router.back(), 300);
              return;
            }

            await cancelMutation.cancelEvent({
              eventId: trip.id,
              brandId: trip.brandId,
            });
            await tripQuery.refetch();
            setCancelDialogVisible(false);
            setToast({
              visible: true,
              kind: "info",
              message: cancelDoneToast(cancelPaidOrderCount, "Trip"),
            });
          } catch {
            setCancelError(TRIP_CANCEL_ERROR);
          } finally {
            setCancelSubmitting(false);
          }
        }}
        title="Cancel this trip?"
        description={
          trip.status === "draft"
            ? TRIP_DRAFT_DELETE_DESCRIPTION
            : cancelTripDialogDescription({
                nothingToRefund: cancelNothingToRefund,
                paidOrderCount: cancelPaidOrderCount,
                guestsTold: guestsToldOfCancel,
              })
        }
        variant="typeToConfirm"
        confirmText={trip.title.length > 0 ? trip.title : trip.slug}
        confirmLabel="Cancel trip"
        cancelLabel="Keep trip live"
        confirmLoading={cancelSubmitting}
        confirmDisabled={cancelSubmitting}
        closeDisabled={cancelSubmitting}
        errorMessage={cancelError}
        errorTestID="trip-dashboard-cancel-error"
        initialFocus="cancel"
        destructive
        testID="trip-dashboard-cancel-dialog"
      />

      <Toast
        visible={toast.visible}
        kind={toast.kind}
        message={toast.message}
        onDismiss={() => setToast((t) => ({ ...t, visible: false }))}
      />
    </SafeScreen>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  stateHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[7],
    gap: space[4],
    backgroundColor: color.canvas,
  },
  title: {
    fontSize: type.h1.fontSize,
    color: color.text1,
  },
  body: {
    flex: 1,
  },
  bodyContent: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    paddingBottom: space[7],
    gap: space[4],
  },
  headerWrap: {
    paddingHorizontal: space[4],
  },
  // ORCH-0874 [Trip surfaces visual parity with Events]
  headerRightSlot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  colStack: {
    gap: space[4],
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
  tiersList: {
    gap: space[1],
  },
  activityList: {
    gap: space[1],
  },
  emptySectionText: {
    fontSize: 13,
    color: color.text3,
  },
  cancelTripWrap: {
    marginTop: space[7],
  },
});
