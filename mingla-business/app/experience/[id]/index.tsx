/**
 * /experience/[id] — operator experience dashboard. META-ORCH-1059 Sub-B +
 * Pass 2 (dashboard tile grid + analytics parity).
 *
 * Mirrors app/event/[id]/index.tsx tile set. Experiences are events-table rows
 * that issue ticket_types-backed tickets, so the shared event sub-screens
 * (scanner/scanners/orders/guests/reconciliation/blasts) resolve directly off
 * the experience id and read orders by event_id. The tile grid is built from
 * the per-kind config (offeringDashboardTiles), so labels read through the
 * experience lens ("Spots" not "Guests"). Revenue/payout + recent activity are
 * derived from useEventOrders, identical to the event dashboard.
 *
 * Layout: fixed TopBar → ScrollView{ hero → tile grid → revenue/payout →
 * STOPS gallery (Types tile) → recent activity → cancel CTA }.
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
import { DesktopColumns } from "../../../src/components/ui/DesktopCanvas";
import { useResponsiveLayout } from "../../../src/hooks/useResponsiveLayout";
import {
  OfferingHomeHeader,
  OfferingTilePage,
  useOfferingPromote,
  type OfferingTile,
} from "../../../src/components/offering/OfferingHome";
import { EventDetailKpiCard } from "../../../src/components/event/EventDetailKpiCard";
import {
  EventDetailActivityRow,
  activityRowKey,
} from "../../../src/components/event/EventDetailActivityRow";
import { Button } from "../../../src/components/ui/Button";
import { SignedInNotFoundNotice } from "../../../src/components/auth/SignedInNotFoundNotice";
// #3259 — names the signed-in account on the settled-null branch below.
import { useSwitchAccount } from "../../../src/hooks/useSwitchAccount";
import { Pill } from "../../../src/components/ui/Pill";
import {
  deriveTripLifecycleStatus,
  type TripLifecycleStatus,
} from "../../../src/components/trip/TripDetailHeroStatusPill";
import {
  OfferingManageSheet,
  buildOfferingManageActions,
} from "../../../src/components/offering/LazyOfferingManageSheet";
import {
  buildOfferingDashboardTiles,
  withListingInsights,
} from "../../../src/components/offering/offeringDashboardTiles";
import { ExperienceStopsGalleryTile } from "../../../src/components/offering/ExperienceStopsGalleryTile";
import { useExperienceDetail } from "../../../src/hooks/useExperienceDetail";
import { useCancelBusinessEvent } from "../../../src/hooks/useBusinessEvents";
import { useEventBuyerNoticeStatus } from "../../../src/hooks/useEventBuyerNoticeStatus";
import { useEventOrders } from "../../../src/hooks/useEventOrders";
import { useOfferingPayoutMoney } from "../../../src/hooks/useOfferingPayoutMoney";
import { useCurrentBrandRole } from "../../../src/hooks/useCurrentBrandRole";
import { canPerformAction } from "../../../src/utils/permissionGates";
import { ActionTile } from "../../../src/components/event/ActionTile";
import { useSuccessfulBusinessRecentOpen } from "../../../src/hooks/useBusinessRecent";
import { isScannerOnlyRank } from "../../../src/utils/navTabGate";
import { summarizeEventMoney } from "../../../src/utils/moneySummary";
import { offeringActivityFromOrders } from "../../../src/utils/offeringActivityFromOrders";
import { formatExperienceDateSubline } from "../../../src/utils/experienceDateSubline";
import { experienceHostPriceLabel } from "../../../src/utils/experienceHostPriceLabel";
import { unpublishExperienceToDraft } from "../../../src/services/experienceDetailService";
// #3645 — cancelling an experience goes through the same cancel function as an
// event, so the same true wording applies.
import {
  cancelDialogDescription,
  cancelDoneToast,
  knownPaidOrderCount,
  nothingToRefundIsKnown,
} from "../../../src/utils/cancelEventCopy";
// issue #3237 — the one-shot "Published. It's live." banner after a publish,
// and the rule that keeps a draft from offering links that open "not found".
import { useJustPublishedArrival } from "../../../src/hooks/useJustPublishedArrival";
import { LazyPublishedBanner } from "../../../src/components/offering/LazyPublishedBanner";
import { canOfferPublicLinks } from "../../../src/utils/offeringPublicLinks";
// #3372 — naira shows "₦", not "NGN", on the host experience screen (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import { describeUserFacingError } from "../../../src/utils/paidPublishGuards";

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

function hueFromId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % 360;
}

function HeroStatusPill({
  status,
}: {
  status: TripLifecycleStatus | "draft";
}): React.ReactElement {
  if (status === "draft") {
    return <Pill variant="draft">Draft</Pill>;
  }
  if (status === "live") {
    return (
      <Pill variant="live" livePulse>
        Live
      </Pill>
    );
  }
  if (status === "upcoming") {
    return <Pill variant="accent">Upcoming</Pill>;
  }
  if (status === "cancelled") {
    return <Pill variant="error">Cancelled</Pill>;
  }
  return <Pill variant="draft">Past</Pill>;
}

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

export default function ExperienceDashboardRoute(): React.ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signedInEmail, onSwitchAccount } = useSwitchAccount();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const detailQuery = useExperienceDetail(
    typeof eventId === "string" ? eventId : null,
  );
  const cancelMutation = useCancelBusinessEvent();
  // Pass 2 — orders read by event_id (experiences are events-rows). Same hook
  // the event dashboard uses; drives revenue/payout + recent activity.
  const ordersQuery = useEventOrders(
    typeof eventId === "string" ? eventId : null,
  );

  const [shareModalVisible, setShareModalVisible] = useState(false);
  const [manageMenuVisible, setManageMenuVisible] = useState(false);
  const [cancelDialogVisible, setCancelDialogVisible] = useState(false);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  // #4931 — read while the dialog is open; anything but a known yes says nothing.
  const guestsToldOfCancel = useEventBuyerNoticeStatus(
    cancelDialogVisible && typeof eventId === "string" ? eventId : null,
  )?.cancelLive === true;
  const [unpublishDialogVisible, setUnpublishDialogVisible] = useState(false);
  const [unpublishSubmitting, setUnpublishSubmitting] = useState(false);
  const [toast, setToast] = useState<{
    visible: boolean;
    kind: "success" | "warn" | "error" | "info";
    message: string;
  }>({ visible: false, kind: "info", message: "" });

  const experience = detailQuery.data ?? null;
  useSuccessfulBusinessRecentOpen({
    brandId: experience?.brandId ?? null, entityType: "experience",
    entityId: typeof eventId === "string" ? eventId : null,
    ready: experience !== null && !detailQuery.isLoading && !detailQuery.isError,
    title: experience?.title, coverUrl: experience?.coverMediaUrl,
    coverPosterUrl: experience?.coverMediaPosterUrl, coverType: experience?.coverMediaType,
    status: experience?.status,
  });
  // issue #3237 — true once, straight after this experience was published.
  // #3645 — and no longer once it is returned to draft or cancelled.
  const publishedArrival = useJustPublishedArrival(
    typeof eventId === "string" ? eventId : null,
    experience?.status,
  );
  const currentBrandRole = useCurrentBrandRole(experience?.brandId ?? null);
  const canShowListingInsights =
    !currentBrandRole.isLoading &&
    !currentBrandRole.isError &&
    currentBrandRole.role !== null &&
    !isScannerOnlyRank(currentBrandRole.rank);

  const subline = useMemo(() => {
    if (experience === null) return "";
    return formatExperienceDateSubline({
      venueText: experience.venueText,
      dateStartIsos: experience.dates.map((d) => d.startAt),
      whenMode: experience.whenMode,
      recurrenceRule: experience.recurrenceRule,
      // issue #3281 — the experience's own clock, named ("6:00 PM Lagos time").
      timezone: experience.timezone,
    });
  }, [experience]);

  // Pass 2 — revenue/payout + recent activity from orders (mirrors the event
  // dashboard's money summary + activity feed). Declared before any early
  // return so hook order is stable.
  const allOrders = ordersQuery.data ?? [];
  const ordersReady =
    ordersQuery.status === "ready" || ordersQuery.status === "stale-error";
  const moneySummary = useMemo(
    () =>
      summarizeEventMoney({
        expectedCurrency: experience?.currency,
        orders:
          experience === null
            ? []
            : allOrders.filter((o) => o.eventId === experience.id),
        doorSales: [],
      }),
    [allOrders, experience],
  );
  // #3645 PR10 — ledger paid-out / on-its-way for THIS experience.
  const offeringPayoutMoney = useOfferingPayoutMoney(
    experience?.brandId ?? null,
    experience?.id ?? null,
    experience?.currency ?? null,
  );
  const recentActivity = useMemo(
    () =>
      experience === null
        ? []
        : offeringActivityFromOrders(
            allOrders.filter((o) => o.eventId === experience.id),
          ),
    [allOrders, experience],
  );
  const soldCount = useMemo<number | null>(() => {
    if (experience === null || !ordersReady) return null;
    return allOrders
      .filter(
        (o) =>
          o.eventId === experience.id &&
          (o.status === "paid" || o.status === "refunded_partial"),
      )
      .reduce(
        (sum, o) =>
          sum +
          o.lines.reduce(
            (ls, l) => ls + Math.max(0, l.quantity - l.refundedQuantity),
            0,
          ),
        0,
      );
  }, [allOrders, experience, ordersReady]);
  const tiles = useMemo(
    () => withListingInsights(buildOfferingDashboardTiles("experience")),
    [],
  );
  const { isWideDesktop } = useResponsiveLayout();
  // #4420 (TILE_MATRIX P10) — the Promote tile, gated like the event home's.
  const promote = useOfferingPromote(
    experience?.brandId ?? null,
    experience?.id ?? null,
    currentBrandRole.rank,
  );
  // #3645 — what the cancel dialog may truthfully say. "Nothing to refund"
  // only when the orders read has completed and no order is paid; a count
  // only when it is known.
  const experienceOrders = experience === null
    ? []
    : allOrders.filter((o) => o.eventId === experience.id);
  const cancelPaidOrderCount = knownPaidOrderCount(
    ordersQuery.status,
    experienceOrders,
  );
  // A free experience's bookings are orders with nothing to refund.
  const cancelNothingToRefund = nothingToRefundIsKnown({
    ordersStatus: ordersQuery.status,
    orders: experienceOrders,
    doorSoldCount: 0,
    doorSalesEnabled: false,
  });
  const cancelNothingSold =
    ordersQuery.status === "ready" &&
    experienceOrders.every(
      (o) => o.status !== "paid" && o.status !== "refunded_partial",
    );

  if (typeof eventId !== "string" || eventId.length === 0) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Experience not found</Text>
      </SafeScreen>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <SafeScreen style={styles.stateHost}>
        <ActivityIndicator />
      </SafeScreen>
    );
  }

  if (detailQuery.isError) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Couldn&rsquo;t load experience</Text>
        <Text style={styles.body}>
          {detailQuery.error instanceof Error
            ? detailQuery.error.message
            : "Try again."}
        </Text>
      </SafeScreen>
    );
  }

  if (experience === null) {
    return (
      <SafeScreen style={styles.stateHost}>
        <Text style={styles.title}>Experience not found</Text>
        {/*
          #3259 — this sentence IS the `restricted` copy, and the notice below
          says it again plus names the account, so showing both duplicates it.
          A signed-out reader (who gets no notice) keeps it verbatim.

          It also moves off `styles.body`, which is the main ScrollView's
          `flex: 1` — on a Text in a centred column that absorbed every spare
          pixel and pushed anything after it to the bottom of the screen.
        */}
        {signedInEmail === null ? (
          <Text style={styles.stateBody}>
            This experience may have been deleted or you don&rsquo;t have
            access.
          </Text>
        ) : null}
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
          testID="experience-not-found-signed-in-notice"
        />
      </SafeScreen>
    );
  }

  const isDraft = experience.status === "draft";
  const lifecycleStatus: TripLifecycleStatus | "draft" = isDraft
    ? "draft"
    : deriveTripLifecycleStatus({
        status: experience.status,
        startAt: experience.dates[0]?.startAt ?? null,
        endAt:
          experience.dates.length > 0
            ? experience.dates[experience.dates.length - 1].endAt
            : null,
      });

  const hasPublicPage =
    experience.brandSlug !== null && experience.brandSlug.length > 0;
  // issue #3237 — Share and the public page both open the buyer's page, which
  // does not exist for a draft (the public read leaves drafts out).
  const canOpenPublic = canOfferPublicLinks({
    status: experience.status,
    brandSlug: experience.brandSlug,
  });
  const handleShareOpen = (): void => {
    // #3645 — publishing never opens the share sheet by itself.
    if (publishedArrival.isArrivalPress()) return;
    setShareModalVisible(true);
  };
  const handleViewPublic = (): void => {
    if (canOpenPublic) {
      router.push(`/exp/${experience.brandSlug}/${experience.slug}` as never);
    }
  };
  const ticket = experience.ticket;
  // #3645 / #3281 — the experience's price, not the first option's: a paid
  // experience whose first option is free (Kids 0 beside Adult) is not "Free".
  const priceLabel = experienceHostPriceLabel(experience, (cents) =>
    formatCurrency(cents, experience.currency),
  );
  const capacityLabel =
    ticket === null
      ? "—"
      : ticket.isUnlimited || ticket.quantityTotal === null
        ? "Unlimited"
        : `${ticket.quantityTotal} spots`;

  // #4420 (TILE_MATRIX P10) — the experience's tiles from the per-kind
  // config (tiles.map keeps each tile's route, label and gate), in the shared
  // order. Edit, Group chat and Promote are added here.
  const configTiles = new Map<string, OfferingTile>();
  tiles.map((tile) => {
    if (tile.key === "insights" && !canShowListingInsights) {
      return null;
    }
    if (tile.requiresPublicPage && !hasPublicPage) return null;
    // issue #3237 — a draft has no public page to open yet.
    if (tile.key === "public" && !canOpenPublic) return null;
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
          ? `Open Insights for ${experience.title}`
          : tile.accessibilityLabel,
      sub:
        tile.key === "orders"
          ? soldCount === null
            ? ordersQuery.status === "loading" ||
              ordersQuery.status === "disabled"
              ? "Loading…"
              : "Unable to load"
            : `${soldCount} sold`
          : tile.key === "blasts"
            ? undefined
            : tile.sub,
      onPress: () =>
        router.push(
          tile.route({
            id: experience.id,
            brandSlug: experience.brandSlug,
            slug: experience.slug,
          }) as never,
        ),
    });
    return null;
  });
  const pick = (keys: readonly string[]): OfferingTile[] =>
    keys
      .map((key) => configTiles.get(key))
      .filter((tile): tile is OfferingTile => tile !== undefined);
  const experienceCoreTiles: OfferingTile[] = [
    {
      key: "edit",
      icon: "edit",
      // #4420 (round-3 item 10) — one Edit tile, the same label in every status, on every home.
      label: "Edit",
      accessibilityLabel: `Edit ${experience.title}`,
      onPress: () => router.push(`/experience/${experience.id}/edit` as never),
    },
    ...pick(["scan", "scanners"]),
    {
      key: "groupChat",
      icon: "chat",
      label: "Group chat",
      onPress: () => router.push(`/event/${experience.id}/group-chat` as never),
    },
    ...pick(["blasts"]),
    ...(promote.enabled
      ? [
          {
            key: "promote",
            icon: "megaphone",
            label: "Promote",
            sub: promote.status,
            accessibilityLabel: `Promote ${experience.title}`,
            testID: "experience-tile-promote",
            onPress: promote.open,
          } satisfies OfferingTile,
        ]
      : []),
    ...pick(["guests"]),
    // #4514 — "Guest questions": after Spots, before Orders (marketing manager
    // and up; scanners never see it).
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
                  eventId={experience.id}
                  brandId={experience.brandId}
                  kind="experience"
                  testID="experience-tile-guest-questions"
                />
              </React.Suspense>
            ),
          } satisfies OfferingTile,
        ]
      : []),
    ...pick(["orders", "insights"]),
  ];
  const experienceMoreTiles = pick(["reconciliation", "public", "brand"]);
  const moneyCard = (
    <EventDetailKpiCard
      revenueGbp={moneySummary.onlineRevenue}
      payoutGbp={moneySummary.onlineNetMajor}
      paidOutGbp={offeringPayoutMoney?.paidOutMajor ?? null}
      onItsWayGbp={offeringPayoutMoney?.onItsWayMajor ?? null}
      onOpenPayouts={() => experience.brandId != null && router.push(`/brand/${experience.brandId}/payments` as never)}
      currency={experience.currency}
      readStatus={ordersQuery.status}
      onRetry={() => void ordersQuery.refetch()}
    />
  );

  return (
    <SafeScreen style={styles.host}>
      {/* ORCH-1136 F-1: web-only additive breathing gap (insets.top === 0 on
          web); native uses the SafeScreen inset only (+0 here). */}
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
          // experience's name is on the identity card below.
          title="Experience"
          rightSlot={
            <View style={styles.headerRightSlot}>
              {canOpenPublic ? (
                <IconChrome
                  icon="share"
                  size={36}
                  onPress={handleShareOpen}
                  accessibilityLabel="Share experience"
                />
              ) : null}
              <IconChrome
                icon="moreH"
                size={36}
                onPress={() => setManageMenuVisible(true)}
                accessibilityLabel="Experience options"
              />
            </View>
          }
        />
      </View>

      <ScrollView
        style={styles.body}
        contentContainerStyle={[
          styles.bodyContent,
          // META-ORCH-1059 Pass 1 — clear the phone's bottom bar (home
          // indicator / gesture nav), mirroring the event dashboard.
          { paddingBottom: insets.bottom + space[7] },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* issue #3237 — publish confirmation. Share and View public page are
            this screen's own handlers, so they open exactly what the header
            Share and the Public page tile open. */}
        {/* #4420 — desktop uses the 8/4 template (as the event home): the
            experience and its tiles in the main column; money, pricing,
            stops and activity in the aside. */}
        <DesktopColumns
          main={
            <View style={styles.colStack}>
        {publishedArrival.justPublished ? (
          <LazyPublishedBanner
            kind="experience"
            onShare={canOpenPublic ? handleShareOpen : undefined}
            onViewPublic={canOpenPublic ? handleViewPublic : undefined}
            onDismiss={publishedArrival.dismiss}
            onGetSeen={promote.enabled ? promote.open : undefined}
            testID="experience-published-banner"
          />
        ) : null}
        {/* #4420 (TILE_MATRIX P10) — the compact identity card that replaced
            the 200pt photo hero, the same as the event home. */}
        <OfferingHomeHeader
          hue={hueFromId(experience.id)}
          mediaUrl={experience.coverMediaUrl}
          mediaType={experience.coverMediaType}
          pill={<HeroStatusPill status={lifecycleStatus} />}
          title={experience.title}
          subline={subline}
        />

        {/* Pass 2 — revenue-left / payout-right summary (mirrors the event
            dashboard). Phone: above the tiles; desktop: the aside. */}
        {isWideDesktop ? null : moneyCard}
        {!isDraft && canShowListingInsights ? (
          <React.Suspense fallback={null}>
            <CityReportTile kind="experience" id={experience.id} brandId={experience.brandId} />
          </React.Suspense>
        ) : null}

        {/* #4420 (TILE_MATRIX P10) — the shared tile page, labels through the
            experience lens ("Spots" not "Guests"). Public/Brand tiles only
            render when a public page exists, so there are no dead taps. */}
        <OfferingTilePage
          core={experienceCoreTiles}
          more={experienceMoreTiles}
          moreLabel="More for this experience"
          testID="experience-dashboard-tiles"
        />
            </View>
          }
          aside={
            <View style={styles.colStack}>
        {isWideDesktop ? moneyCard : null}

        {/* Pricing summary (price + capacity) — kept below the money card. */}
        <Text style={styles.sectionLabel}>PRICING</Text>
        <GlassCard variant="base" radius="md" padding={space[4]}>
          <View style={styles.kpiRow}>
            <View style={styles.kpiCol}>
              <Text style={styles.kpiValue}>{priceLabel}</Text>
              <Text style={styles.kpiCaption}>Price</Text>
            </View>
            <View style={styles.kpiCol}>
              <Text style={styles.kpiValue}>{capacityLabel}</Text>
              <Text style={styles.kpiCaption}>Capacity</Text>
            </View>
          </View>
        </GlassCard>

        {/* Pass 2 — "Types" tile for experiences = the STOPS, each spot's full
            detail + a horizontally scrollable image gallery. */}
        <Text style={styles.sectionLabelSpacer}>STOPS</Text>
        <ExperienceStopsGalleryTile
          stops={experience.stops}
          currency={experience.currency}
          showStopPrices={experience.pricingMode === "per_stop"}
        />

        {/* Pass 2 — Recent activity (purchase / refund / cancel). */}
        <Text style={styles.sectionLabelSpacer}>RECENT ACTIVITY</Text>
        <GlassCard variant="base" radius="md" padding={space[4]}>
          {ordersQuery.status === "loading" || ordersQuery.status === "disabled" ? (
            <Text style={styles.emptySectionText} accessibilityRole="progressbar">
              Loading activity…
            </Text>
          ) : ordersQuery.status === "error" ? (
            <Button
              label="Try again"
              variant="secondary"
              size="md"
              onPress={() => void ordersQuery.refetch()}
              fullWidth
            />
          ) : recentActivity.length === 0 ? (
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

        {experience.status === "scheduled" ? (
          <View style={styles.cancelWrap}>
            <Button
              label="Return experience to draft"
              variant="ghost"
              size="md"
              onPress={() => setUnpublishDialogVisible(true)}
              fullWidth
              testID="experience-dashboard-unpublish-cta"
            />
          </View>
        ) : null}

        {experience.status !== "ended" &&
        experience.status !== "cancelled" &&
        experience.status !== "draft" ? (
          <View style={styles.cancelWrap}>
            <Button
              label="Cancel experience"
              variant="ghost"
              size="md"
              onPress={() => setCancelDialogVisible(true)}
              fullWidth
              testID="experience-dashboard-cancel-cta"
            />
          </View>
        ) : null}
      </ScrollView>

      {/* META-ORCH-1059 Pass 1 — shared per-kind manage sheet (kind="experience").
          Opened from the header 3-dot. Edit · View public · Share · Cancel.
          Orders + Duplicate are intentionally omitted: experiences have no
          orders/bookings route and no duplicate flow yet (scoped out — see the
          implementation report), so showing them would be a dead tap. */}
      <OfferingManageSheet
        visible={manageMenuVisible}
        onClose={() => setManageMenuVisible(false)}
        kind="experience"
        actions={buildOfferingManageActions(
          "experience",
          {
            onEdit: () =>
              router.push(`/experience/${experience.id}/edit` as never),
            onViewPublic: canOpenPublic ? handleViewPublic : undefined,
            onShare: canOpenPublic ? handleShareOpen : undefined,
            onCancel:
              experience.status !== "ended" &&
              experience.status !== "cancelled" &&
              experience.status !== "draft"
                ? () => setCancelDialogVisible(true)
                : undefined,
          },
          () => setManageMenuVisible(false),
        )}
      />

      {canOpenPublic ? (
        <ShareModal
          preloadContent
          visible={shareModalVisible}
          onClose={() => setShareModalVisible(false)}
          url={`https://host.usemingla.com/exp/${experience.brandSlug}/${experience.slug}`}
          contentKind="experience"
          title={`${experience.title} on Mingla`}
          description={
            experience.description !== null && experience.description.length > 0
              ? experience.description.slice(0, 200)
              : experience.title
          }
        />
      ) : null}

      <ConfirmDialog
        visible={unpublishDialogVisible}
        onClose={() => {
          if (unpublishSubmitting) return;
          setUnpublishDialogVisible(false);
        }}
        onConfirm={async () => {
          setUnpublishSubmitting(true);
          try {
            await unpublishExperienceToDraft(experience.id);
            setUnpublishDialogVisible(false);
            setToast({ visible: true, kind: "success", message: "Experience returned to draft." });
            await detailQuery.refetch();
          } catch (e) {
            setToast({
              visible: true,
              kind: "error",
              message: describeUserFacingError(e, { screen: "experience_return_to_draft", fallback: "Couldn't return this experience to draft." }),
            });
          } finally {
            setUnpublishSubmitting(false);
          }
        }}
        title="Return this experience to draft?"
        description="Its public dates and checkout will disappear. Your stops, pricing, cover, and settings will remain available for editing."
        confirmLabel="Return to draft"
        cancelLabel="Keep it published"
        confirmLoading={unpublishSubmitting}
        confirmDisabled={unpublishSubmitting}
        closeDisabled={unpublishSubmitting}
        testID="experience-dashboard-unpublish-dialog"
      />

      <ConfirmDialog
        visible={cancelDialogVisible}
        onClose={() => {
          if (cancelSubmitting) return;
          setCancelDialogVisible(false);
        }}
        onConfirm={async () => {
          setCancelSubmitting(true);
          try {
            await cancelMutation.cancelEvent({
              eventId: experience.id,
              brandId: experience.brandId,
            });
            setCancelDialogVisible(false);
            setToast({
              visible: true,
              kind: "info",
              message: cancelDoneToast(cancelPaidOrderCount, "Experience"),
            });
            setTimeout(() => router.back(), 300);
          } catch (e) {
            setToast({
              visible: true,
              kind: "error",
              message:
                e instanceof Error
                  ? e.message
                  : "Couldn't cancel experience. Try again.",
            });
          } finally {
            setCancelSubmitting(false);
          }
        }}
        title="Cancel this experience?"
        description={cancelDialogDescription({
          nothingSold: cancelNothingSold,
          // It sells bookings, not tickets.
          nothingSoldDescription: "No one has booked, so there is nothing to refund. You can't undo this.",
          nothingToRefund: cancelNothingToRefund,
          paidOrderCount: cancelPaidOrderCount,
          guestsTold: guestsToldOfCancel,
        })}
        variant="typeToConfirm"
        confirmText={experience.title.length > 0 ? experience.title : experience.slug}
        confirmLabel="Cancel experience"
        cancelLabel="Keep it live"
        confirmLoading={cancelSubmitting}
        confirmDisabled={cancelSubmitting}
        closeDisabled={cancelSubmitting}
        destructive
        testID="experience-dashboard-cancel-dialog"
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
  host: { flex: 1, backgroundColor: color.canvas },
  stateHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[7],
    gap: space[4],
    backgroundColor: color.canvas,
  },
  title: { fontSize: type.h1.fontSize, color: color.text1 },
  // #3259 — the empty/error branches' body copy. Separate from `body` (which is
  // the main ScrollView's `flex: 1`) so it sizes to its text instead of
  // absorbing the whole column.
  stateBody: {
    fontSize: 15,
    lineHeight: 22,
    color: color.text2,
    textAlign: "center",
  },
  body: { flex: 1 },
  bodyContent: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    paddingBottom: space[7],
    gap: space[4],
  },
  headerWrap: { paddingHorizontal: space[4] },
  headerRightSlot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  colStack: { gap: space[4] },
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
  kpiRow: { flexDirection: "row", gap: space[6] },
  kpiCol: { flex: 1, gap: 2 },
  kpiValue: {
    fontSize: type.h1.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  kpiCaption: {
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  activityList: { gap: space[1] },
  emptySectionText: { fontSize: 13, color: color.text3 },
  cancelWrap: { marginTop: space[7] },
});
