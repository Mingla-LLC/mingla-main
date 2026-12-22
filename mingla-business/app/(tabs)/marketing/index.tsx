/**
 * Marketing → Overview (ORCH-0863 Phase B).
 *
 * #3872: opens with promotion for the whole brand or one listing (scope
 * picker, one strip, Campaigns / Ads / Creators / Referrals —
 * BlastPromotionOverview), then the campaign delivery funnel + up to 3
 * recent campaigns + FAB. `listingKind` / `listingId` route params preselect
 * a listing. On wide desktop the promotion block lays itself out (capped at
 * 1120, left-aligned on the canvas, compact bezel kept); this route only
 * keeps it left-aligned.
 *
 * Constitution #9 enforced via strict-grep gate
 * `orch-0863-marketing-hub-phase-b.mjs` (no currency-symbol literal, no
 * R-word headline, no Opened funnel-card label) — pending UTM-to-campaign
 * attribution (Phase F) + Resend webhook ingest (separate ORCH).
 */

import React, { Suspense, useCallback, useMemo } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { EmptyState } from "../../../src/components/ui/EmptyState";
import { Icon } from "../../../src/components/ui/Icon";
import { OverviewMetricCard } from "../../../src/components/marketing/OverviewMetricCard";
import { OverviewRecentCampaignRow } from "../../../src/components/marketing/OverviewRecentCampaignRow";
import { color, radius, space, type } from "../../../src/constants/designSystem";
import { useCurrentBrand } from "../../../src/hooks/useCurrentBrand";
import { useMarketingOverview } from "../../../src/hooks/marketing/useMarketingOverview";
import { failedPercent } from "../../../src/services/marketing/marketingOverviewService";
import { useResponsiveLayout } from "../../../src/hooks/useResponsiveLayout";
import { LazyBrandEmailHealthBanner as BrandEmailHealthBanner } from "../../../src/components/marketing/deliverability/LazyDeliverability";
import { useBrandEmailHealth } from "../../../src/hooks/marketing/useEmailDeliverability";
import { OPENS_NOTE, openedA11y } from "../../../src/features/marketing/deliverabilityLabels";

// #3872 round 2 — the promotion section loads through the Creator and
// Referral program's one lazy owner, so program code stays out of the
// eager web chunk; the campaign funnel below never waits on it.
const BlastPromotionOverview = React.lazy(async () => {
  const mod = await import("../../../src/components/programs/creatorProgramOwner");
  return { default: mod.BlastPromotionOverview };
});

export default function MarketingOverviewRoute(): React.ReactElement {
  const router = useRouter();
  // #2514 — the funnel belongs to the brand you are standing in. Scoped to
  // the account it summed across every brand the operator belongs to.
  const currentBrand = useCurrentBrand();
  const { isWideDesktop } = useResponsiveLayout();
  const overviewQuery = useMarketingOverview(currentBrand?.id ?? null);
  // #4972 — Recent campaigns read Paused while the brand's email is paused, as Campaigns does.
  const brandHeld = useBrandEmailHealth(currentBrand?.id ?? null).data?.state === "held";
  const params = useLocalSearchParams<{
    listingKind?: string | string[];
    listingId?: string | string[];
  }>();
  const rawKind = Array.isArray(params.listingKind)
    ? params.listingKind[0]
    : params.listingKind;
  const rawListingId = Array.isArray(params.listingId)
    ? params.listingId[0]
    : params.listingId;
  const initialListing = useMemo(
    () =>
      rawListingId
        ? {
            kind: rawKind === "venue" ? ("venue" as const) : ("event" as const),
            id: rawListingId,
          }
        : null,
    [rawKind, rawListingId],
  );

  const handleNewCampaign = useCallback(() => {
    router.push("/marketing/campaigns/compose" as never);
  }, [router]);

  // #3872 round 2 — all promotion for the brand or one listing, above the
  // campaign funnel in every branch so it never waits on email metrics.
  const promotion =
    currentBrand?.id ? (
      <Suspense fallback={null}>
        <BlastPromotionOverview
          brandId={currentBrand.id}
          brandName={currentBrand.displayName}
          initialListing={initialListing}
          onNewCampaign={handleNewCampaign}
        />
      </Suspense>
    ) : null;

  const handleOpenCampaign = useCallback(
    (id: string) => {
      router.push(`/marketing/campaigns/${id}` as never);
    },
    [router],
  );

  // ORCH-0889: disabled-query (auth-bootstrap) state must render the
  // skeleton, NOT the error empty-state. React Query reports
  // `isLoading: false` when `enabled: false`, so the old guard
  // `isLoading && data === undefined` mis-fired during the 4-8s web
  // auth-bootstrap window and showed "Couldn't load metrics" for users
  // whose data was fine. Correct gate: `!hasResolved && !isError` →
  // loading; otherwise pass through. Per I-DISABLED-QUERY-IS-LOADING.
  if (!overviewQuery.hasResolved && !overviewQuery.isError) {
    return (
      <View style={styles.host} testID="overview-skeleton">
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <View style={[styles.workspace, isWideDesktop && styles.workspaceWide]}>
            <View style={[styles.primaryColumn, isWideDesktop && styles.primaryColumnWide]}>
              {promotion}
            </View>
            <View style={[styles.supportColumn, isWideDesktop && styles.supportColumnWide]}>
              <View style={styles.headlineCardSkeleton}>
                <ActivityIndicator size="small" color={color.text2} />
              </View>
              <View style={styles.metricGrid}>
                {[0, 1, 2, 3].map((idx) => (
                  <View key={idx} style={styles.metricSkeleton} />
                ))}
              </View>
            </View>
          </View>
        </ScrollView>
      </View>
    );
  }

  if (overviewQuery.isError || overviewQuery.data === undefined) {
    return (
      <View style={styles.host}>
        {promotion ? (
          <View style={styles.promotionOnly}>{promotion}</View>
        ) : null}
        <View style={styles.centerHost}>
          <EmptyState
            illustration="users"
            title="Couldn't load metrics"
            description="Check your connection and try again."
            testID="marketing-overview-error"
            cta={{
              label: "Retry",
              // META-ORCH-1235 (§4.3) — a hung overview read now rejects
              // (withTimeout) → isError fires; Retry refetches, no reload.
              onPress: () => {
                void overviewQuery.refetch();
              },
            }}
          />
        </View>
      </View>
    );
  }

  const snap = overviewQuery.data;
  const sent = snap.funnel.sent;
  const deliveredPct =
    sent > 0 ? (snap.funnel.delivered / sent) * 100 : undefined;
  // #2510 — open rate is measured against DELIVERED, not accepted: an email
  // that never arrived cannot be opened, and dividing by accepted would
  // understate every campaign that had bounces.
  const openedPct =
    snap.funnel.trackedDelivered > 0
      ? (snap.funnel.opened / snap.funnel.trackedDelivered) * 100
      : undefined;
  const clickedPct = sent > 0 ? (snap.funnel.clicked / sent) * 100 : undefined;
  // #4972 — of sent + failed (never above 100%); host-stopped rows are not failures.
  const failedPct = failedPercent(snap.funnel);

  const isEmpty =
    snap.campaigns_sent_count === 0 && snap.recent_campaigns.length === 0;
  const caption = isEmpty
    ? "Your first blast is one tap away."
    : "in the last 30 days";

  return (
    <View style={styles.host}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.workspace, isWideDesktop && styles.workspaceWide]}>
          <View style={[styles.primaryColumn, isWideDesktop && styles.primaryColumnWide]}>
            {promotion}
            {snap.recent_campaigns.length > 0 ? (
              <>
                <Text style={styles.sectionLabel}>RECENT CAMPAIGNS</Text>
                <View style={styles.recentList}>
                  {snap.recent_campaigns.map((c, idx) => (
                    <OverviewRecentCampaignRow key={c.id} campaign={c} onPress={handleOpenCampaign} isLast={idx === snap.recent_campaigns.length - 1} brandHeld={brandHeld} />
                  ))}
                </View>
              </>
            ) : null}
          </View>
          <View style={[styles.supportColumn, isWideDesktop && styles.supportColumnWide]}>
            <BrandEmailHealthBanner brandId={currentBrand?.id ?? null} brandName={currentBrand?.displayName ?? null} />
            <View style={styles.headlineCard}>
              <View style={styles.headlineLabelRow}>
                <Icon name="send" size={20} color={color.text2} />
                <Text style={styles.headlineLabel}>CAMPAIGNS SENT</Text>
              </View>
              <Text style={styles.headlineValue}>{snap.campaigns_sent_count.toLocaleString()}</Text>
              <Text style={styles.headlineCaption}>{caption}</Text>
            </View>
            <View style={styles.metricGrid}>
          {/* #2510 — DELIVERED was COUNT(status IN ('delivered','clicked')),
              and nothing ever wrote 'delivered', so this tile was the CLICK
              count under a Delivered label. It read "DELIVERED 3 (1.5%)" for a
              campaign where 189 emails were accepted. */}
          <OverviewMetricCard label="SENT" value={snap.funnel.sent} />
          <OverviewMetricCard
            label="DELIVERED"
            value={
              snap.funnel.hasDeliveryCoverage ? snap.funnel.delivered : null
            }
            percent={snap.funnel.hasDeliveryCoverage ? deliveredPct : undefined}
            measurementState={
              !snap.funnel.deliveryHealthy
                ? "degraded"
                : snap.funnel.hasDeliveryCoverage
                  ? "measured"
                  : "notMeasured"
            }
            accessibilityLabel={
              !snap.funnel.deliveryHealthy
                ? "Delivered: temporarily unavailable while tracking catches up"
                : snap.funnel.hasDeliveryCoverage
                  ? `Delivered: ${snap.funnel.delivered}`
                  : "Delivered: not measured"
            }
          />
          {/* #4962 (D13): clicks lead the funnel; opens are a quiet estimate. */}
          <OverviewMetricCard
            label="CLICKED"
            value={snap.funnel.clicked}
            percent={clickedPct}
            emphasis="hero"
          />
          <OverviewMetricCard
            label="FAILED"
            value={snap.funnel.failed}
            percent={failedPct}
            tone="warning"
          />
          <OverviewMetricCard
            label="OPENED (ESTIMATE)"
            value={snap.funnel.hasOpenCoverage ? snap.funnel.opened : null}
            percent={snap.funnel.hasOpenCoverage ? openedPct : undefined}
            measurementState={
              !snap.funnel.openHealthy
                ? "degraded"
                : snap.funnel.hasOpenCoverage
                  ? "measured"
                  : "notMeasured"
            }
            helper={OPENS_NOTE}
            emphasis="quiet"
            testID="overview-opened-estimate"
            accessibilityLabel={
              !snap.funnel.openHealthy
                ? "Opened, estimate: temporarily unavailable while tracking catches up."
                : snap.funnel.hasOpenCoverage
                  ? `${openedA11y(snap.funnel.opened)}, ${Math.round(openedPct ?? 0)} percent`
                  : "Opened, estimate: not measured."
            }
          />
            </View>
            {!snap.funnel.deliveryHealthy || !snap.funnel.openHealthy ? (
              <Text style={styles.trackingDegraded}>Tracking data is catching up. Check back in a few minutes.</Text>
            ) : null}
          </View>
        </View>
      </ScrollView>

    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    paddingBottom: 120,
    gap: space[6],
  },
  workspace: { gap: space[6] },
  workspaceWide: { flexDirection: "row", alignItems: "flex-start" },
  primaryColumn: { minWidth: 0, gap: space[6] },
  primaryColumnWide: { flexBasis: 0, flexGrow: 5 },
  supportColumn: { minWidth: 0, gap: space[4] },
  supportColumnWide: { flexBasis: 0, flexGrow: 3 },
  promotionOnly: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
  },
  centerHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[6],
  },
  headlineCard: {
    padding: space[6],
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
    gap: space[1],
  },
  headlineCardSkeleton: {
    height: 120,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  headlineLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  headlineLabel: {
    ...type.label,
    color: color.text3,
  },
  headlineValue: {
    ...type.stat,
    color: color.text1,
  },
  headlineCaption: {
    ...type.small,
    color: color.text2,
  },
  metricGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
  },
  metricSkeleton: {
    flexBasis: "47%",
    flexGrow: 1,
    height: 70,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  sectionLabel: {
    ...type.label,
    color: color.text3,
  },
  trackingDegraded: {
    ...type.small,
    color: color.text2,
    marginTop: -space[4],
  },
  recentList: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    overflow: "hidden",
  },
});
