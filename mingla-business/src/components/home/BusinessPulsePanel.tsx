import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  UIManager,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useRouter } from "expo-router";
import Svg, {
  Circle,
  Defs,
  LinearGradient as SvgLinearGradient,
  Path,
  Stop,
} from "react-native-svg";

import {
  durations,
  radius,
  trafficAnalytics,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { useBrandFollowerSummary } from "../../hooks/useBrandFollowerSummary";
import { useBrandPayoutScreen } from "../../hooks/useBrandPayoutScreen";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useBrandTrafficRollup } from "../../hooks/useTrafficAnalytics";
import type { LiveEvent } from "../../store/liveEventStore";
import type { Trip } from "../../services/tripsService";
import type { LiveCardMetrics } from "./LiveOfferingCard";
import type { UpcomingItem } from "../../utils/upcomingBuilder";
import {
  businessPulseDesktopSpans,
  businessPulseHasRetryableError,
  businessPulseVisibility,
  selectStartsSoon,
  startsSoonCountdown,
} from "../../utils/businessPulse";
import {
  currencyCodeOrNull,
  formatCount,
  formatCurrency,
  formatCurrencyRound,
} from "../../utils/currency";
import {
  formatTrafficDelta,
  trafficDeltaTone,
  visibleDelta,
  visitsConversionLines,
} from "../../utils/trafficAnalyticsMath";
import { formatClearDate, isProviderHold, waitingForBankCents } from "../../utils/payoutScreen";
import { tripToLiveEvent } from "../../utils/tripToLiveEvent";
import { GlassCard } from "../ui/GlassCard";
import { Skeleton } from "../ui/Skeleton";

if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental !== undefined
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export interface BusinessPulsePanelProps {
  brandId: string;
  defaultCurrency: string | null;
  canViewPayments: boolean;
  liveItems: UpcomingItem[];
  upcomingItems: UpcomingItem[];
  liveMetricsById: Record<string, LiveCardMetrics>;
  onScanPress: (id: string) => void;
  onOpenOffering: (item: UpcomingItem) => void;
  /** #4389 HT — "At the door today · …" under the revenue figure. */
  moneyFootnote?: React.ReactNode;
  /**
   * #4389 HT — "Take a payment": a full-width button at the bottom of the
   * money panel (Home decides when). Never in the header.
   */
  moneyAction?: React.ReactNode;
  /**
   * #4389 — sales exist that the lifetime figure does not count yet (today's
   * door sales). Lifetime revenue is the card payout ledger, so it excludes
   * cash / paid-another-way sales and a card sale until it is processed. When
   * true the panel never says "Your first sale will show here" and names
   * the figure "From card sales".
   */
  hasOtherSales?: boolean;
}

const offeringName = (item: UpcomingItem): string => {
  const view = item.kind === "trip"
    ? tripToLiveEvent(item.source as Trip)
    : item.source as LiveEvent;
  return view?.name?.trim() || "Untitled";
};

const payoutDate = (value: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(value));

const trafficGeometry = (values: readonly number[], height: number) => {
  const max = Math.max(...values, 1);
  const divisor = Math.max(values.length - 1, 1);
  const points = values.map((value, index) => ({
    x: (index / divisor) * 300,
    y: height - 4 - (value / max) * (height - 12),
  }));
  const line = points.map((point, index) =>
    `${index === 0 ? "M" : "L"}${point.x},${point.y}`
  ).join(" ");
  const last = points[points.length - 1] ?? { x: 0, y: height - 4 };
  return {
    line,
    area: points.length === 0
      ? ""
      : `${line} L${last.x},${height} L0,${height} Z`,
    last,
  };
};

const TrafficSparkline: React.FC<{ values: readonly number[] }> = ({ values }) => {
  const geometry = useMemo(() => trafficGeometry(values, 64), [values]);
  return (
    <View style={styles.sparkline} accessible={false}>
      <Svg width="100%" height={64} viewBox="0 0 300 64">
        <Defs>
          <SvgLinearGradient id="pulseTrafficArea" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color.text1} stopOpacity="0.32" />
            <Stop offset="1" stopColor={color.text1} stopOpacity="0.02" />
          </SvgLinearGradient>
        </Defs>
        <Path d={geometry.area} fill="url(#pulseTrafficArea)" />
        <Path
          d={geometry.line}
          fill="none"
          stroke={color.text1}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Circle
          cx={geometry.last.x}
          cy={geometry.last.y}
          r="4"
          fill={color.text1}
          stroke={color.text1}
          strokeWidth="2"
        />
      </Svg>
    </View>
  );
};

const FollowerSparkline: React.FC<{ values: readonly number[] }> = ({ values }) => {
  const geometry = useMemo(() => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min;
    const divisor = Math.max(values.length - 1, 1);
    const points = values.map((value, index) => ({
      x: (index / divisor) * 300,
      y: range === 0 ? 23 : 40 - ((value - min) / range) * 34,
    }));
    return {
      line: points.map((point, index) =>
        `${index === 0 ? "M" : "L"}${point.x},${point.y}`
      ).join(" "),
      last: points[points.length - 1] ?? { x: 0, y: 23 },
    };
  }, [values]);
  return (
    <View style={styles.followerSparkline} accessible={false}>
      <Svg width="100%" height={46} viewBox="0 0 300 46">
        <Path
          d={geometry.line}
          fill="none"
          stroke={color.text1}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Circle
          cx={geometry.last.x}
          cy={geometry.last.y}
          r="3"
          fill={color.text1}
          stroke={color.text1}
          strokeWidth="2"
        />
      </Svg>
    </View>
  );
};

const Progress: React.FC<{ value: number; live?: boolean }> = ({
  value,
  live = false,
}) => (
  <View style={styles.progressTrack}>
    <View
      style={[
        styles.progressFill,
        live && styles.liveProgressFill,
        { width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` },
      ]}
    />
  </View>
);

const LiveDot: React.FC<{ reduceMotion: boolean }> = ({ reduceMotion }) => {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 800,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 800,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);
  return (
    <Animated.View
      style={[
        styles.liveDot,
        {
          opacity: pulse.interpolate({
            inputRange: [0, 1],
            outputRange: [1, 0.45],
          }),
          transform: [{
            scale: pulse.interpolate({
              inputRange: [0, 1],
              outputRange: [1, 1.55],
            }),
          }],
        },
      ]}
    />
  );
};

const LivePill: React.FC<{
  reduceMotion: boolean;
  startsSoon: boolean;
  label: string;
}> = ({ reduceMotion, startsSoon, label }) => (
  <View style={[styles.livePill, startsSoon && styles.soonPill]}>
    {startsSoon ? <View style={styles.soonDot} /> : (
      <LiveDot reduceMotion={reduceMotion} />
    )}
    <Text style={[styles.livePillText, startsSoon && styles.soonPillText]}>
      {label}
    </Text>
  </View>
);

const LiveBandCard: React.FC<{
  item: UpcomingItem;
  metrics: LiveCardMetrics;
  reduceMotion: boolean;
  startsSoon: boolean;
  isWideDesktop: boolean;
  showIdentity?: boolean;
  pageCount?: string;
  onScanPress: (id: string) => void;
  onOpenOffering: (item: UpcomingItem) => void;
}> = ({
  item,
  metrics,
  reduceMotion,
  startsSoon,
  isWideDesktop,
  showIdentity = true,
  pageCount,
  onScanPress,
  onOpenOffering,
}) => {
  const rsvp = metrics.mode === "rsvp" && !startsSoon;
  const label = startsSoon && item.startAtUtc !== null
    ? `STARTS IN ${startsSoonCountdown(item.startAtUtc)}`
    : "LIVE NOW";
  const action = (
    <Pressable
      onPress={() => startsSoon ? onOpenOffering(item) : onScanPress(item.id)}
      accessibilityRole="button"
      accessibilityLabel={startsSoon
        ? `Open ${offeringName(item)}`
        : `${rsvp ? "Scan guests" : "Scan tickets"} for ${offeringName(item)}`}
      style={[
        styles.liveAction,
        startsSoon && styles.soonAction,
        !isWideDesktop && styles.liveActionNarrow,
      ]}
    >
      <Text style={[styles.liveActionText, startsSoon && styles.soonActionText]}>
        {startsSoon ? "Open event" : rsvp ? "Scan guests" : "Scan tickets"}
      </Text>
    </Pressable>
  );
  return (
    <View style={[styles.liveBandCard, isWideDesktop && styles.liveBandCardWide]}>
      {showIdentity ? (
        <View style={[
          styles.liveBandTop,
          isWideDesktop && styles.liveBandTopWide,
          startsSoon && !isWideDesktop && styles.soonBandTopNarrow,
        ]}>
          <LivePill
            reduceMotion={reduceMotion}
            startsSoon={startsSoon}
            label={label}
          />
          <Text style={styles.offeringName} numberOfLines={1}>
            {offeringName(item)}
          </Text>
        </View>
      ) : null}
      {pageCount === undefined ? null : (
        <Text style={styles.pageCount}>{pageCount}</Text>
      )}
      <View
        style={[
          styles.liveStats,
          isWideDesktop ? styles.liveStatsWide : styles.liveStatsNarrow,
          startsSoon && !isWideDesktop && styles.soonStatsNarrow,
        ]}
      >
        {!startsSoon && !rsvp ? (
          <View style={styles.liveStat}>
            <Text style={styles.liveStatValue}>{metrics.revenueLabel}</Text>
            <Text style={styles.liveStatLabel}>Tonight</Text>
          </View>
        ) : null}
        {rsvp ? (
          <Text style={styles.rsvpLine}>
            {`${metrics.soldValue} going · ${metrics.checkedInValue ?? "—"} checked in`}
          </Text>
        ) : (
          <View
            style={[
              styles.soldStat,
              isWideDesktop && styles.soldStatWide,
              startsSoon && !isWideDesktop && styles.soldStatSoonNarrow,
            ]}
          >
            <Text style={styles.liveStatValue}>
              {`${metrics.soldValue} of ${metrics.capacityLabel} sold`}
            </Text>
            {metrics.capacity === null ? null : (
              <Progress value={metrics.progress} live={!startsSoon} />
            )}
          </View>
        )}
        {!startsSoon && !rsvp ? (
          <View style={styles.liveStat}>
            <Text style={styles.liveStatValue}>
              {metrics.scannedValue ?? "—"}
            </Text>
            <Text style={styles.liveStatLabel}>Scanned</Text>
          </View>
        ) : null}
        {isWideDesktop ? action : null}
      </View>
      {isWideDesktop ? null : action}
      {metrics.refreshErrorLabel === undefined ? null : (
        <Text style={styles.refreshError}>{metrics.refreshErrorLabel}</Text>
      )}
    </View>
  );
};

const LiveBand: React.FC<{
  liveItems: UpcomingItem[];
  startsSoon: UpcomingItem | null;
  metricsById: Record<string, LiveCardMetrics>;
  reduceMotion: boolean;
  isWideDesktop: boolean;
  onScanPress: (id: string) => void;
  onOpenOffering: (item: UpcomingItem) => void;
}> = ({
  liveItems,
  startsSoon,
  metricsById,
  reduceMotion,
  isWideDesktop,
  onScanPress,
  onOpenOffering,
}) => {
  const items = liveItems.length > 0
    ? liveItems
    : startsSoon === null
      ? []
      : [startsSoon];
  const [selected, setSelected] = useState(0);
  const [width, setWidth] = useState(0);
  const firstItemId = items[0]?.id ?? null;
  useEffect(() => setSelected(0), [items.length, firstItemId]);
  if (items.length === 0) return null;
  const active = items[Math.min(selected, items.length - 1)]!;
  const wideMultiple = isWideDesktop && liveItems.length > 1;
  const metrics = metricsById[active.id] ?? {
    revenueLabel: "—",
    soldValue: "Loading…",
    capacityLabel: "—",
    capacity: null,
    progress: 0,
  };
  const onLayout = (event: LayoutChangeEvent): void => {
    setWidth(event.nativeEvent.layout.width);
  };
  const onScrollEnd = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
  ): void => {
    const pageWidth = event.nativeEvent.layoutMeasurement.width;
    if (pageWidth <= 0) return;
    setSelected(Math.round(event.nativeEvent.contentOffset.x / pageWidth));
  };
  return (
    <View
      style={[
        styles.liveBand,
        isWideDesktop && styles.liveBandWide,
        liveItems.length > 0 && styles.liveBandActive,
      ]}
    >
      <View
        pointerEvents="none"
        style={[
          styles.liveBandTint,
          liveItems.length === 0 && styles.soonBandTint,
        ]}
      />
      {wideMultiple ? (
        <LivePill
          reduceMotion={reduceMotion}
          startsSoon={false}
          label="LIVE NOW"
        />
      ) : null}
      {wideMultiple ? (
        <View style={styles.liveTabs}>
          {liveItems.map((item, index) => (
            <Pressable
              key={item.key}
              onPress={() => setSelected(index)}
              accessibilityRole="tab"
              accessibilityLabel={offeringName(item)}
              accessibilityState={{ selected: selected === index }}
              style={[styles.liveTab, selected === index && styles.liveTabSelected]}
            >
              <Text
                style={[
                  styles.liveTabText,
                  selected === index && styles.liveTabTextSelected,
                ]}
                numberOfLines={1}
              >
                {offeringName(item)}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {!isWideDesktop && liveItems.length > 1 ? (
        <>
          <ScrollView
            onLayout={onLayout}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={onScrollEnd}
            decelerationRate="fast"
          >
            {liveItems.map((item, index) => (
              <View key={item.key} style={{ width: Math.max(width, 1) }}>
                <LiveBandCard
                  item={item}
                  metrics={metricsById[item.id] ?? metrics}
                  reduceMotion={reduceMotion}
                  startsSoon={false}
                  isWideDesktop={false}
                  pageCount={`${index + 1} of ${items.length}`}
                  onScanPress={onScanPress}
                  onOpenOffering={onOpenOffering}
                />
              </View>
            ))}
          </ScrollView>
          <View style={styles.pagerRow}>
            <View style={styles.dots}>
              {liveItems.map((item, index) => (
                <View
                  key={item.key}
                  style={[styles.dot, index === selected && styles.dotActive]}
                />
              ))}
            </View>
          </View>
        </>
      ) : (
        <LiveBandCard
          item={active}
          metrics={metrics}
          reduceMotion={reduceMotion}
          startsSoon={liveItems.length === 0}
          isWideDesktop={isWideDesktop}
          showIdentity={!wideMultiple}
          onScanPress={onScanPress}
          onOpenOffering={onOpenOffering}
        />
      )}
    </View>
  );
};

export const BusinessPulsePanel: React.FC<BusinessPulsePanelProps> = ({
  brandId,
  defaultCurrency,
  canViewPayments,
  liveItems,
  upcomingItems,
  liveMetricsById,
  onScanPress,
  onOpenOffering,
  moneyFootnote,
  moneyAction,
  hasOtherSales = false,
}) => {
  const router = useRouter();
  const { isWideDesktop } = useResponsiveLayout();
  const reduceMotion = useReducedMotionNative();
  const payout = useBrandPayoutScreen(canViewPayments ? brandId : null);
  const traffic30d = useBrandTrafficRollup(brandId, "30d", true);
  const followers = useBrandFollowerSummary(brandId);
  const startsSoon = liveItems.length === 0
    ? selectStartsSoon(upcomingItems)
    : null;
  const trafficValid = traffic30d.data?.authorized === true;
  const followerTotal = followers.data?.total ?? 0;
  const visibility = businessPulseVisibility({
    canViewMoney: canViewPayments,
    captureStartedAt: trafficValid
      ? traffic30d.data?.captureStartedAt ?? null
      : null,
    pageViews: trafficValid ? traffic30d.data?.totals.pageViews ?? 0 : 0,
    followerTotal,
  });
  const spans = businessPulseDesktopSpans(visibility);
  const hasBand = liveItems.length > 0 || startsSoon !== null;
  const hasZones = visibility.money || visibility.visits || visibility.followers;
  const visibilityKey = `${visibility.money}:${visibility.visits}:${visibility.followers}:${hasBand}`;
  const previousVisibility = useRef(visibilityKey);
  useEffect(() => {
    if (previousVisibility.current !== visibilityKey && !reduceMotion) {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(
          durations.normal,
          LayoutAnimation.Types.easeInEaseOut,
          LayoutAnimation.Properties.opacity,
        ),
      );
    }
    previousVisibility.current = visibilityKey;
  }, [reduceMotion, visibilityKey]);
  const visitFade = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visibility.visits) {
      visitFade.setValue(0);
      return;
    }
    if (reduceMotion) {
      visitFade.setValue(1);
      return;
    }
    Animated.timing(visitFade, {
      toValue: 1,
      duration: durations.normal,
      useNativeDriver: true,
    }).start();
  }, [reduceMotion, visibility.visits, visitFade]);

  if (!hasBand && !hasZones) return null;

  const payoutData = payout.data ?? undefined;
  const currency = currencyCodeOrNull(payoutData?.currency) ??
    currencyCodeOrNull(defaultCurrency) ?? "GBP";
  const lifetime = payoutData?.lifetimeSalesCents[currency] ?? 0;
  const exactLifetime = formatCurrency(lifetime, currency, true);
  const nextPayout = [...(payoutData?.releases ?? [])]
    .filter((release) =>
      release.hostState !== "paid" && release.hostState !== "cancelled"
    )
    .sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt))[0] ?? null;
  const warning = payoutData?.payoutsPaused === true || [
    "waiting_for_bank",
    "late_on_us",
    "needs_you",
    "couldnt_send",
  ].includes(nextPayout?.hostState ?? "");
  // #3645: the provider is still clearing a new account's funds.
  const providerHoldStatus = nextPayout !== null && isProviderHold(nextPayout)
    ? nextPayout.clearsAt === null
      ? "On its way"
      : `On its way · clears ${formatClearDate(nextPayout.clearsAt, "short")}`
    : null;
  const payoutStatus = payoutData?.payoutsPaused
    ? "Payouts paused"
    : nextPayout?.hostState === "waiting_for_bank"
      ? "Add a bank to get paid"
      : nextPayout?.hostState === "late_on_us"
        ? "Late, on us"
        : nextPayout?.hostState === "sending_today"
          ? "Sending today"
          : providerHoldStatus !== null
            ? providerHoldStatus
          : nextPayout?.hostState === "on_its_way"
            ? "On its way to your bank"
            : nextPayout?.hostState === "needs_you"
              ? "Needs you · finish verification"
              : nextPayout?.hostState === "couldnt_send"
                ? "Couldn’t send · check bank details"
                : nextPayout === null
                  ? ""
                  : `Next payout ${payoutDate(nextPayout.dueAt)}`;
  // #4736 — no bank yet: the card shows the SAME waiting total as the to-do
  // and Payments ("Waiting for your bank"), not a second "Coming to you".
  const waitingForBank = nextPayout?.hostState === "waiting_for_bank";
  const coming = waitingForBank
    ? waitingForBankCents(payoutData?.releases ?? [])
    : payoutData?.comingToYouCents ?? 0;
  const comingLabel = waitingForBank ? "Waiting for your bank" : "Coming to you";
  const paidMonth = payoutData?.paidThisMonthCents ?? 0;
  const showComing = coming > 0 || warning;
  const payoutDataState = payout.data === null
    ? "null"
    : payout.data === undefined
      ? "missing"
      : "present";
  const payoutUnavailable =
    payoutDataState === "null" ||
    (payout.isError && payoutDataState === "missing");
  const showMoneyRows = payout.isLoading || showComing || payoutUnavailable || paidMonth > 0;
  const otherCurrencies = Object.entries(payoutData?.lifetimeSalesCents ?? {})
    .filter(([code, amount]) => code !== currency && amount > 0)
    .sort(([left], [right]) => left.localeCompare(right));
  const moneyA11y = `Total lifetime revenue ${exactLifetime}. ${comingLabel} ${formatCurrency(coming, currency, true)}. ${payoutStatus}. Open Payments`;
  const dataError = businessPulseHasRetryableError({
    canViewMoney: canViewPayments,
    payoutError: payout.isError,
    payoutDataState,
    trafficError: traffic30d.isError,
    trafficDataPresent: traffic30d.data !== undefined,
    trafficAuthorized: traffic30d.data?.authorized ?? null,
    followersError: followers.isError,
    followersDataPresent: followers.data !== undefined,
  });
  const retryAll = (): void => {
    void Promise.all([
      ...(canViewPayments ? [payout.refetch()] : []),
      traffic30d.refetch(),
      followers.refetch(),
    ]);
  };

  const moneyZone = visibility.money ? (
    <Pressable
      onPress={() => router.push(`/brand/${brandId}/payments` as never)}
      accessibilityRole="button"
      accessibilityLabel={moneyA11y}
      style={({ pressed }) => [
        styles.zone,
        styles.fillZone,
        styles.moneyZone,
        !isWideDesktop && styles.moneyZonePhone,
        !showMoneyRows && styles.moneyZoneCompact,
        !showMoneyRows && !isWideDesktop && styles.moneyZoneCompactPhone,
        isWideDesktop && spans.money === 12 && showMoneyRows && styles.moneyZoneOnly,
        pressed && styles.pressed,
      ]}
      testID="business-pulse-money"
    >
      <View style={styles.moneyHeadline}>
        <View style={styles.zoneHeading} testID="business-pulse-money-header">
          <Text style={styles.eyebrow}>TOTAL LIFETIME REVENUE</Text>
          <Text style={styles.zoneChevron}>›</Text>
        </View>
        {payout.isLoading ? (
          <View style={styles.moneySkeleton}>
            <Skeleton width="60%" height={44} />
          </View>
        ) : payoutData === undefined ? (
          <Text style={[styles.moneyAmount, !isWideDesktop && styles.moneyAmountPhone]}>—</Text>
        ) : (
          <>
            <Text
              style={[
                styles.moneyAmount,
                !isWideDesktop && styles.moneyAmountPhone,
                moneyAction !== undefined && styles.moneyAmountRoomy,
              ]}
            >
              {formatCurrencyRound(lifetime, currency, true)}
            </Text>
            {hasOtherSales ? (
              <Text style={styles.subline} testID="business-pulse-card-sales">From card sales</Text>
            ) : lifetime === 0 ? (
              <Text style={styles.subline} testID="business-pulse-first-sale">Your first sale will show here</Text>
            ) : null}
            {otherCurrencies.map(([code, amount]) => (
              <Text key={code} style={styles.subline}>
                {`+ ${formatCurrencyRound(amount, code, true)} in ${code}`}
              </Text>
            ))}
          </>
        )}
        {moneyFootnote}
      </View>
      {showMoneyRows ? <View
        style={[
          styles.moneyRows,
          isWideDesktop && spans.money === 12 && styles.moneyRowsOnly,
        ]}
      >
        {payout.isLoading ? (
          <Skeleton width="100%" height={44} />
        ) : (
          <>
            {showComing || payoutUnavailable ? (
              <View style={[styles.moneyRow, !isWideDesktop && styles.moneyRowPhone]}>
                <View style={styles.rowCopy}>
                  <Text style={styles.rowLabel}>{comingLabel}</Text>
                  {payoutStatus.length > 0 ? (
                    <Text style={[styles.rowStatus, warning && styles.warningText]}>
                      {payoutStatus}
                    </Text>
                  ) : null}
                </View>
                <Text style={styles.rowValue}>
                  {payoutUnavailable ? "—" : formatCurrencyRound(coming, currency, true)}
                </Text>
              </View>
            ) : null}
            {paidMonth > 0 ? (
              <View style={[styles.moneyRow, !isWideDesktop && styles.moneyRowPhone]}>
                <Text style={styles.rowLabel}>Paid to your bank this month</Text>
                <Text style={styles.rowValue}>
                  {formatCurrencyRound(paidMonth, currency, true)}
                </Text>
              </View>
            ) : null}
          </>
        )}
      </View> : null}
      {moneyAction !== undefined ? (
        <View style={styles.moneyAction} testID="business-pulse-money-action">
          {moneyAction}
        </View>
      ) : null}
    </Pressable>
  ) : null;

  const trafficData = trafficValid ? traffic30d.data : undefined;
  const delta = trafficData === undefined ? null : visibleDelta(
    trafficData.totals.pageViews,
    trafficData.prior.pageViews,
    trafficData.totals.pageViews,
    trafficData.prior.pageViews,
    5,
  );
  // #3645: paid sales only; free claims get their own line.
  const conversion = trafficData === undefined
    ? { boughtLine: null, freeLine: null }
    : visitsConversionLines(
      trafficData.totals.paidBookings,
      trafficData.totals.freeClaims,
      trafficData.totals.pageViews,
    );
  const visitsZone = visibility.visits && trafficData !== undefined ? (
    <Animated.View
      style={[
        styles.zoneWrap,
        isWideDesktop && { flex: spans.visits },
        !isWideDesktop && { flex: 1 },
        isWideDesktop && visibility.money && styles.zoneDivider,
        { opacity: visitFade },
      ]}
    >
      <Pressable
        onPress={() => router.push("/analytics?entry=home_tile" as never)}
        accessibilityRole="button"
        accessibilityLabel={`${formatCount(trafficData.totals.pageViews)} visits in 30 days. ${conversion.boughtLine === null ? "" : `${conversion.boughtLine.replace("% bought", " percent bought")}. `}${conversion.freeLine === null ? "" : `${conversion.freeLine}. `}Open analytics`}
        style={({ pressed }) => [
          styles.zone,
          styles.fillZone,
          !isWideDesktop && styles.metricZonePhone,
          pressed && styles.pressed,
        ]}
        testID="business-pulse-visits"
      >
        <View style={styles.zoneHeading}>
          <Text style={styles.eyebrow}>VISITS · 30 DAYS</Text>
          <Text style={styles.zoneChevron}>›</Text>
        </View>
        <View style={styles.miniValueRow}>
          <Text style={[styles.miniValue, !isWideDesktop && styles.miniValuePhone]}>
            {formatCount(trafficData.totals.pageViews)}
          </Text>
          {delta === null ? null : (
            <View
              style={[
                styles.deltaPill,
                trafficDeltaTone(delta) === "neutral" && styles.deltaPillNeutral,
              ]}
            >
              <Text
                style={[
                  styles.deltaText,
                  trafficDeltaTone(delta) === "neutral" && styles.deltaTextNeutral,
                ]}
              >
                {formatTrafficDelta(delta)}
              </Text>
            </View>
          )}
        </View>
        <TrafficSparkline values={trafficData.daily.map((point) => point.pageViews)} />
        <View style={styles.footerRow}>
          {conversion.boughtLine !== null ? (
            <Text style={[styles.footer, styles.footerRowText]}>
              {conversion.boughtLine}
            </Text>
          ) : null}
          {isWideDesktop ? (
            <Text style={styles.footerLink}>Open analytics ›</Text>
          ) : null}
        </View>
        {conversion.freeLine !== null ? (
          <Text style={styles.footerSubline}>{conversion.freeLine}</Text>
        ) : null}
      </Pressable>
    </Animated.View>
  ) : null;

  const followerData = followers.data;
  const brandPageFollowers = followerData?.sourcesThisWeek.brandPage ?? 0;
  const followerFooter = brandPageFollowers > 0
    ? `${formatCount(brandPageFollowers)} from your brand page`
    : "";
  const followersZone = visibility.followers && followerData !== undefined ? (
    <View
      style={[
        styles.zoneWrap,
        isWideDesktop && { flex: spans.followers },
        !isWideDesktop && { flex: 1 },
        ((isWideDesktop && (visibility.money || visibility.visits)) ||
          (!isWideDesktop && visibility.visits)) && styles.zoneDivider,
      ]}
    >
      <Pressable
        onPress={() => router.push("/(tabs)/marketing/people" as never)}
        accessibilityRole="button"
        accessibilityLabel={`Followers, ${formatCount(followerData.total)} total${followerData.newThisWeek > 0 ? `, plus ${formatCount(followerData.newThisWeek)} this week` : ""}. Open followers`}
        style={({ pressed }) => [
          styles.zone,
          styles.fillZone,
          !isWideDesktop && styles.metricZonePhone,
          pressed && styles.pressed,
        ]}
        testID="business-pulse-followers"
      >
        <View style={styles.zoneHeading}>
          <Text style={styles.eyebrow}>FOLLOWERS</Text>
          <Text style={styles.zoneChevron}>›</Text>
        </View>
        <View style={styles.miniValueRow}>
          <Text style={[styles.miniValue, !isWideDesktop && styles.miniValuePhone]}>
            {formatCount(followerData.total)}
          </Text>
          {followerData.newThisWeek > 0 ? (
            <View style={styles.followerPill}>
              {/* #4420 (device round 2, Android): one line, simple breaking.
                The bold caption was measured on one line and drawn on two, so
                the pill showed "+2 this" with "week" cut off. */}
              <Text style={styles.followerPillText} numberOfLines={1} textBreakStrategy="simple">
                +{formatCount(followerData.newThisWeek)} this week
              </Text>
            </View>
          ) : null}
        </View>
        <FollowerSparkline values={followerData.trend} />
        {followerFooter.length === 0 ? null : (
          <Text style={styles.footer}>{followerFooter}</Text>
        )}
      </Pressable>
    </View>
  ) : null;

  return (
    <View style={[styles.root, !isWideDesktop && styles.rootNarrow]}>
      <GlassCard
        variant="elevated"
        radius="xl"
        padding={0}
        style={liveItems.length > 0 ? styles.liveCardGlow : undefined}
        testID="business-pulse-panel"
      >
        {liveItems.length > 0 ? <View pointerEvents="none" style={styles.liveBorder} /> : null}
        {hasBand ? (
          <LiveBand
            liveItems={liveItems}
            startsSoon={startsSoon}
            metricsById={liveMetricsById}
            reduceMotion={reduceMotion}
            isWideDesktop={isWideDesktop}
            onScanPress={onScanPress}
            onOpenOffering={onOpenOffering}
          />
        ) : null}
        {hasZones ? (
          isWideDesktop ? (
            <View style={[styles.zones, hasBand && styles.zonesAfterBand]}>
              {moneyZone === null ? null : (
                <View style={[styles.zoneWrap, { flex: spans.money }]}>
                  {moneyZone}
                </View>
              )}
              {visitsZone}
              {followersZone}
            </View>
          ) : (
            <View style={hasBand && styles.zonesAfterBand}>
              {moneyZone}
              {visibility.visits || visibility.followers ? (
                <View style={styles.phoneStrip}>
                  {visitsZone}
                  {followersZone}
                </View>
              ) : null}
            </View>
          )
        ) : null}
        {dataError ? (
          <View style={styles.errorLine}>
            <Text style={styles.errorText}>Couldn&apos;t load your numbers</Text>
            <Pressable onPress={retryAll} accessibilityRole="button" style={styles.retry}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : null}
      </GlassCard>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { paddingHorizontal: space[4], marginBottom: space[4] },
  // #4420 (device round 2): the phone keeps the page's one gutter (root's
  // space[4]); the old 12 made these cards 4pt wider than the top bar and
  // the To-do card on each side.
  rootNarrow: {
    width: "100%",
  },
  liveCardGlow: {
    shadowColor: color.errorLine,
    shadowOpacity: 1,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 18 },
  },
  liveBorder: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: 1,
    borderRadius: radius.xl,
    borderColor: color.live,
    opacity: 0.38,
  },
  zones: { flexDirection: "row", alignItems: "stretch" },
  zonesAfterBand: { borderTopWidth: 1, borderTopColor: color.line },
  zoneWrap: { minWidth: 0 },
  zoneDivider: { borderLeftWidth: 1, borderLeftColor: color.line },
  zone: { minHeight: 196, padding: space[6], minWidth: 0 },
  fillZone: { flex: 1 },
  moneyZone: { minWidth: 0, paddingBottom: 0 },
  moneyZonePhone: {
    paddingTop: space[4],
    paddingHorizontal: space[4],
  },
  moneyZoneCompact: { minHeight: 147 },
  moneyZoneCompactPhone: { minHeight: 130 },
  metricZonePhone: {
    minHeight: 222,
    padding: space[4],
  },
  moneyZoneOnly: { flexDirection: "row", alignItems: "stretch", gap: space[6] },
  moneyHeadline: { flex: 1, minWidth: 0 },
  moneyRows: {
    marginTop: space[4],
    paddingBottom: space[1],
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  moneyRowsOnly: { flex: 1, marginTop: 0, paddingLeft: space[6], borderTopWidth: 0, borderLeftWidth: 1 },
  eyebrow: { ...type.label, color: color.text3 },
  zoneHeading: {
    minHeight: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  zoneChevron: {
    color: color.text3,
    fontSize: 20,
    lineHeight: 20,
    fontWeight: "700",
  },
  moneyAmount: {
    color: color.text1,
    fontSize: 44,
    lineHeight: 48,
    fontWeight: "800",
    letterSpacing: -0.88,
    fontVariant: ["tabular-nums"],
    marginTop: space[2],
  },
  moneyAmountPhone: { fontSize: 38, lineHeight: 44, letterSpacing: -0.76 },
  // #4389 HT — breathing room around the figure when the panel carries
  // Take a payment (Seth: "more breathing room").
  moneyAmountRoomy: { marginTop: space[4], marginBottom: space[1] },
  // Full width inside the panel's padding, space[6] under the door line.
  moneyAction: { alignSelf: "stretch", marginTop: space[6], paddingBottom: space[4] },
  moneySkeleton: { marginTop: space[2] },
  subline: { ...type.small, color: color.text2, marginTop: space[1] },
  moneyRow: { minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2] },
  moneyRowPhone: { minHeight: 44 },
  rowCopy: { flex: 1, minWidth: 0 },
  rowLabel: { ...type.caption, color: color.text2, flex: 1 },
  rowStatus: { ...type.label, color: color.text2, marginTop: space[1] },
  warningText: { color: color.warning },
  rowValue: { color: color.text1, fontSize: 15, lineHeight: 20, fontWeight: "700", fontVariant: ["tabular-nums"] },
  miniValueRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[2], marginTop: space[2] },
  miniValue: { color: color.text1, fontSize: 30, lineHeight: 36, fontWeight: "800", fontVariant: ["tabular-nums"] },
  miniValuePhone: { fontSize: 24, lineHeight: 30 },
  deltaPill: { paddingHorizontal: space[2], paddingVertical: space[1], borderRadius: radius.full, backgroundColor: trafficAnalytics.positiveDeltaTint },
  deltaPillNeutral: { backgroundColor: trafficAnalytics.neutralDeltaTint },
  deltaText: { ...type.caption, color: trafficAnalytics.positiveDelta, fontWeight: "700" },
  deltaTextNeutral: { color: trafficAnalytics.neutralDelta },
  followerPill: { paddingHorizontal: space[2], paddingVertical: space[1], borderRadius: radius.full, backgroundColor: trafficAnalytics.positiveDeltaTint },
  followerPillText: { ...type.caption, color: trafficAnalytics.positiveDelta, fontWeight: "700" },
  sparkline: { flex: 1, minHeight: 64, marginTop: space[2] },
  followerSparkline: { flex: 1, minHeight: 46, marginTop: space[4] },
  footer: { ...type.caption, color: color.text2, marginTop: "auto", paddingTop: space[2] },
  footerRow: {
    marginTop: "auto",
    paddingTop: space[2],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  footerRowText: { marginTop: 0, paddingTop: 0 },
  footerSubline: { ...type.caption, color: color.text2, marginTop: space[1] },
  footerLink: { ...type.caption, color: color.text1, fontWeight: "600" },
  phoneStrip: { flexDirection: "row", alignItems: "stretch", borderTopWidth: 1, borderTopColor: color.line },
  pressed: { opacity: 0.72 },
  liveBand: { padding: space[4], position: "relative", overflow: "hidden" },
  liveBandWide: {
    minHeight: 74,
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
  },
  liveBandActive: {},
  liveBandTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: color.errorLine,
    opacity: 0.32,
  },
  soonBandTint: { backgroundColor: color.warningTint, opacity: 1 },
  liveBandCard: { gap: space[4] },
  liveBandCardWide: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
  },
  liveBandTop: { flexDirection: "row", alignItems: "center", gap: space[2] },
  liveBandTopWide: { minWidth: 0, flexShrink: 1 },
  soonBandTopNarrow: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space[4],
  },
  livePill: { flexDirection: "row", alignItems: "center", gap: space[1], paddingHorizontal: space[2], paddingVertical: space[1], borderRadius: radius.full, backgroundColor: color.live },
  soonPill: { backgroundColor: color.fill.inset, borderWidth: 1, borderColor: color.warning },
  livePillText: { ...type.label, color: color.textStrong, fontWeight: "800" },
  soonPillText: { color: color.warning },
  liveDot: { width: 7, height: 7, borderRadius: radius.full, backgroundColor: color.textStrong },
  soonDot: { width: 7, height: 7, borderRadius: radius.full, backgroundColor: color.warning },
  offeringName: { ...type.small, color: color.text1, fontWeight: "700", flex: 1 },
  liveStats: { flexDirection: "row", alignItems: "center", gap: space[6] },
  liveStatsWide: { flex: 1, justifyContent: "flex-end" },
  liveStatsNarrow: { justifyContent: "space-between" },
  soonStatsNarrow: { flexDirection: "column", alignItems: "stretch" },
  liveStat: { minWidth: 80 },
  soldStat: { flex: 1, minWidth: 150 },
  soldStatWide: { flex: 0, width: 150 },
  soldStatSoonNarrow: { width: 112, flex: 0 },
  liveStatValue: { ...type.small, color: color.text1, fontWeight: "700", fontVariant: ["tabular-nums"] },
  liveStatLabel: { ...type.label, color: color.text3, marginTop: space[1] },
  rsvpLine: { ...type.small, color: color.text1, fontWeight: "700", flex: 1 },
  progressTrack: { height: 5, borderRadius: radius.full, overflow: "hidden", backgroundColor: color.lineStrong, marginTop: space[1] },
  progressFill: { height: "100%", borderRadius: radius.full, backgroundColor: color.warning },
  liveProgressFill: { backgroundColor: color.live },
  liveAction: { minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: space[4], borderRadius: radius.md, backgroundColor: color.paper },
  liveActionNarrow: { width: "100%" },
  soonAction: { backgroundColor: color.fill.tile, borderWidth: 1, borderColor: color.warning },
  liveActionText: { ...type.btnSm, color: color.ink },
  soonActionText: { color: color.warning },
  refreshError: { ...type.caption, color: color.text2 },
  liveTabs: { flexDirection: "row", gap: space[1], minWidth: 0, flexShrink: 1 },
  liveTab: { minHeight: 32, justifyContent: "center", paddingHorizontal: space[4], borderRadius: radius.full, backgroundColor: color.fill.inset },
  liveTabSelected: { backgroundColor: color.errorLine },
  liveTabText: { ...type.caption, color: color.text2 },
  liveTabTextSelected: { color: color.text1, fontWeight: "700" },
  pagerRow: { minHeight: 24, flexDirection: "row", alignItems: "center", justifyContent: "center", marginTop: space[1] },
  dots: { flexDirection: "row", gap: space[1] },
  dot: { width: 6, height: 6, borderRadius: radius.full, backgroundColor: color.text4 },
  dotActive: { backgroundColor: color.live },
  pageCount: { ...type.label, color: color.text3, alignSelf: "flex-end" },
  errorLine: { minHeight: 52, borderTopWidth: 1, borderTopColor: color.line, paddingHorizontal: space[4], flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[4] },
  errorText: { ...type.small, color: color.text1 },
  retry: { minHeight: 44, justifyContent: "center", paddingHorizontal: space[2] },
  retryText: { ...type.small, color: color.text1, fontWeight: "700" },
});

export default BusinessPulsePanel;
