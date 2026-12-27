/**
 * Reconciliation route — Cycle 13 J-R1 + J-R2 + J-R3 cross-source reconciliation summary.
 *
 * Per Cycle 13 + DEC-095 (11 architectural decisions locked):
 *   D-13-1: NEW route (mirrors Cycle 12 J-D5 pattern; supersets door-only card)
 *   D-13-2: Always-visible permission-gated; copy adapts per status
 *   D-13-3: VIEW_RECONCILIATION = finance_manager (rank 30)
 *   D-13-4: D1+D2+D3 ADVISORY-only; D4 informational ("no-shows")
 *   D-13-5: Warm-orange (color.accent) for D1/D2/D3 visual severity
 *   D-13-6: "No-shows" (past/cancelled) / "Waiting" (live/upcoming)
 *   D-13-7: PDF DEFERRED to B-cycle (CTA renders disabled with "B-cycle" caption)
 *   D-13-8: CSV with Gross/Refunded/Net columns + summary stanza prefix
 *   D-13-9: filename {slug}-reconciliation-{YYYY-MM-DD}.csv
 *   D-13-10 (ORCH-0796 reframed): expectedPayoutMajor derived from real Stripe
 *           application_fee_amount + refunded_amount columns (no fee stub).
 *   D-13-11: audit_log integration DEFERRED entirely
 *
 * Selector pattern rule (Cycle 9c v2 + Cycle 12 lesson): ALL multi-record reads use raw
 * `entries` selector + useMemo. NEVER subscribe to fresh-array selectors directly.
 *
 * I-21: operator-side route. Uses useAuth via useCurrentBrandRole. NEVER imported by
 * anon-tolerant buyer routes (app/o/, app/e/, app/checkout/).
 *
 * I-27 defensive: scans deduped by ticketId via Set in computeReconciliation.
 *
 * ORCH-0710: ALL hooks declared BEFORE any conditional early-return shell.
 *
 * Per Cycle 13 SPEC §4.3.2 + ORCH-0796 reframe (real expected-payout wiring).
 */

import { TAP_TO_PAY_SHORT } from "../../../src/constants/tapToPayName";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import {
  radius as radiusTokens,
  color,
  space,
} from "../../../src/constants/designSystem";
import { useAuth } from "../../../src/context/AuthContext";
import { useManagedEventRoute } from "../../../src/hooks/useManagedEventRoute";
import { useCurrentBrandRole } from "../../../src/hooks/useCurrentBrandRole";
import { useScanStore } from "../../../src/store/scanStore";
import { useEventReconciliation } from "../../../src/hooks/useEventOrders";
import { useEventDoorSales } from "../../../src/hooks/useEventDoorSales";
import { useBrandPayoutScreen } from "../../../src/hooks/useBrandPayoutScreen";
import { canViewBrandPayments } from "../../../src/utils/brandPaymentsPermission";
import {
  canPerformAction,
  gateCaptionFor,
} from "../../../src/utils/permissionGates";
import { formatCurrency, currencyCodeOrNull } from "../../../src/utils/currency";
import { isCompOrder } from "../../../src/utils/compOrders";
import { eventPayoutMoney, fullPriceRows, paidByRows, type EventPayoutMoney, type FullPriceMoney } from "../../../src/utils/fullPriceMoney";
import { useOrderDisputes } from "../../../src/hooks/useOrderDisputes";
import { useOrderMoney } from "../../../src/hooks/useOrderMoney";
import { formatDraftDateLine } from "../../../src/utils/eventDateDisplay";
import { deriveLiveStatus, withActiveDateFirst } from "../../../src/utils/eventLifecycle";
import {
  EMPTY_SUMMARY,
  computeReconciliation,
  type DiscrepancyEntry,
  type EventLifecycleStatus,
  type ReconciliationSummary,
} from "../../../src/utils/reconciliation";

import { EmptyState } from "../../../src/components/ui/EmptyState";
import { Icon } from "../../../src/components/ui/Icon";
import { IconChrome } from "../../../src/components/ui/IconChrome";
import { Toast } from "../../../src/components/ui/Toast";

// ============================================================
// Reconciliation Route
// ============================================================

export default function ReconciliationRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuth();
  const operatorAccountId = user?.id ?? "anonymous";

  // ---- All hooks declared BEFORE early returns (ORCH-0710) ----
  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;
  const brand = routeEvent.brand;
  const paymentRole = useCurrentBrandRole(brand?.id ?? null);
  const { rank } = paymentRole;
  const payoutScreen = useBrandPayoutScreen(
    canViewBrandPayments({ role: paymentRole.role, accepted: paymentRole.accepted })
      ? brand?.id ?? null
      : null,
  );

  // Raw entries + useMemo per selector pattern rule (T-41 grep gate)
  const allOrderEntriesRead = useEventReconciliation(typeof eventId === "string" ? eventId : null);
  const allOrderEntries = allOrderEntriesRead.data ?? [];
  const doorSalesRead = useEventDoorSales(
    typeof eventId === "string" ? eventId : null,
  );
  const allDoorEntries = doorSalesRead.data ?? [];
  const allScanEntries = useScanStore((s) => s.entries);

  // issue #5022 — the server's money for every sale, one call for the event.
  const saleIds = useMemo(() => {
    const online = (allOrderEntriesRead.data ?? []).filter((order) => !isCompOrder(order));
    return [...online, ...(doorSalesRead.data ?? [])]
      .filter((sale) => sale.eventId === eventId)
      .map((sale) => sale.id);
  }, [allOrderEntriesRead.data, doorSalesRead.data, eventId]);
  const saleVersion = useMemo(
    () =>
      [...(allOrderEntriesRead.data ?? []), ...(doorSalesRead.data ?? [])]
        .map((sale) => `${sale.status}:${sale.refundedAmountGbp}`)
        .join(","),
    [allOrderEntriesRead.data, doorSalesRead.data],
  );
  const moneyLines = useOrderMoney({ kind: "ticket", ids: saleIds, withItems: false, version: saleVersion }).data;
  const disputes = useOrderDisputes({
    kind: "ticket",
    ids: saleIds,
    enabled: canPerformAction(rank, "VIEW_RECONCILIATION"),
  }).data;

  const summary = useMemo<ReconciliationSummary>(() => {
    if (event === null || typeof eventId !== "string") return EMPTY_SUMMARY;
    return computeReconciliation({
      eventId,
      // ORCH-0828: pass timezone-aware UTC instant (not date-only string).
      status: deriveLiveStatus(event),
      eventName: event.name,
      // #962 G4 — computation input only: a valid-or-undefined code so
      // computeReconciliation's mismatch math is unaffected (a pre-bank brand
      // has 0 sales). The DISPLAY currency below is resolved null-safe.
      currency: currencyCodeOrNull(event.currency),
      orderEntries: allOrderEntries,
      doorEntries: allDoorEntries,
      scanEntries: allScanEntries,
      moneyLines,
      disputes,
    });
  }, [
    event,
    eventId,
    allOrderEntries,
    allDoorEntries,
    allScanEntries,
    moneyLines,
    disputes,
  ]);

  // Pre-filtered arrays for CSV export (avoids re-filtering inside exportReconciliationCsv)
  const eventOrders = useMemo(
    () =>
      event === null
        ? []
        : allOrderEntries.filter((o) => o.eventId === event.id),
    [allOrderEntries, event],
  );
  const eventDoorSales = useMemo(
    () =>
      event === null
        ? []
        : allDoorEntries.filter((s) => s.eventId === event.id),
    [allDoorEntries, event],
  );
  const payoutData = payoutScreen.data;
  const payoutMoney = useMemo(
    () => eventPayoutMoney(payoutData?.releases, eventId, currencyCodeOrNull(event?.currency ?? null)),
    [event?.currency, eventId, payoutData],
  );
  const payoutFor = useCallback(
    (code: string) => eventPayoutMoney(payoutData?.releases, eventId, code),
    [eventId, payoutData],
  );

  // ---- UI state ----
  const [byScannerExpanded, setByScannerExpanded] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [toast, setToast] = useState<{ visible: boolean; message: string }>({
    visible: false,
    message: "",
  });

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof eventId === "string") {
      router.replace(`/event/${eventId}` as never);
    }
  }, [router, eventId]);

  const hasAnyData = useMemo<boolean>(
    () =>
      summary.totalLiveTickets > 0 ||
      summary.uniqueScannedTickets > 0 ||
      summary.scanDups +
        summary.scanWrongEvent +
        summary.scanNotFound +
        summary.scanVoid +
        summary.scanCancelled >
        0,
    [summary],
  );
  const exportReady = allOrderEntriesRead.status === "ready";

  const handleExport = useCallback(async (): Promise<void> => {
    if (event === null || !hasAnyData || !exportReady || exporting) return;
    setExporting(true);
    try {
      // Cycle 13 v2 (D-CYCLE13-IMPL-6): honest toast per export result.
      // Web → file actually downloaded. Native shared → user picked a
      // destination. Native dismissed → silent (no toast — user knew they
      // dismissed; pre-rework wrongly toasted success on this path).
      // Loaded on press: the CSV writer stays out of the boot chunk (#3827, orch-1083).
      // issue #3281 — the "Booked start" cell comes from the per-date CSV
      // module, in the event's own zone (never the phone's).
      const { exportReconciliationCsv, bookedStartCsvCell } = await import(
        "../../../src/utils/guestCsvDayOrder"
      );
      const result = await exportReconciliationCsv({
        event,
        orders: eventOrders,
        doorSales: eventDoorSales,
        summary,
        moneyLines,
        bookedCell: (iso) => bookedStartCsvCell(iso, event.timezone),
      });
      if (result.method === "downloaded") {
        showToast("Downloaded reconciliation report.");
      } else if (result.method === "shared") {
        showToast("Reconciliation CSV shared.");
      }
      // result.method === "dismissed" → silent.
    } catch (_err) {
      showToast("Couldn't export. Tap to try again.");
    } finally {
      setExporting(false);
    }
  }, [
    event,
    eventOrders,
    eventDoorSales,
    summary,
    moneyLines,
    hasAnyData,
    exportReady,
    exporting,
    showToast,
  ]);

  const toggleByScanner = useCallback((): void => {
    setByScannerExpanded((v) => !v);
  }, []);

  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(
        `/event/${routeEvent.replacementEventId}/reconciliation` as never,
      );
    }
  }, [routeEvent.replacementEventId, router]);

  // ---- Early returns (after all hooks per ORCH-0710) ----

  if (event === null && routeEvent.isLoading && typeof eventId === "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ChromeRow onBack={handleBack} />
        <View style={styles.emptyHost}>
          <Text style={styles.emptyLoadingText}>Loading event...</Text>
        </View>
      </View>
    );
  }

  // 1. Not found shell
  if (event === null || typeof eventId !== "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ChromeRow onBack={handleBack} />
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title="Event not found"
            description="It may have been deleted."
          />
        </View>
      </View>
    );
  }

  // 2. Permission gate shell — friendly, NOT a 404
  if (!canPerformAction(rank, "VIEW_RECONCILIATION")) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ChromeRow onBack={handleBack} />
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="shield"
            title="Restricted"
            description={gateCaptionFor("VIEW_RECONCILIATION")}
          />
        </View>
      </View>
    );
  }

  if (
    allOrderEntriesRead.status === "loading" ||
    allOrderEntriesRead.status === "disabled"
  ) {
    return (
      <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]}>
        <ChromeRow onBack={handleBack} />
        <View style={styles.emptyHost} accessibilityRole="progressbar">
          <Text style={styles.emptyLoadingText}>Loading reconciliation…</Text>
        </View>
      </View>
    );
  }

  if (allOrderEntriesRead.status === "error") {
    return (
      <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]}>
        <ChromeRow onBack={handleBack} />
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title="Couldn't load reconciliation"
            description="No totals or export are shown until online orders load."
            cta={{ label: "Try again", onPress: () => { void allOrderEntriesRead.refetch(); }, variant: "primary" }}
          />
        </View>
      </View>
    );
  }

  // 3. Populated render — full screen
  // issue #3281 — the running or next date, never the series' first (past) one.
  const dateLine = formatDraftDateLine(withActiveDateFirst(event));

  return (
    <View
      style={[
        styles.host,
        { paddingTop: insets.top, backgroundColor: color.canvas },
      ]}
    >
      {/* Chrome */}
      <View style={styles.chromeRow}>
        <IconChrome
          icon="close"
          size={36}
          onPress={handleBack}
          accessibilityLabel="Back"
        />
        <Text style={styles.chromeTitle}>Reconciliation</Text>
        <View style={styles.chromeRight}>
          <IconChrome
            icon="download"
            size={36}
            onPress={handleExport}
            accessibilityLabel="Export reconciliation CSV"
            disabled={!hasAnyData || !exportReady || exporting}
          />
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 120 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Headline banner — adaptive copy per status */}
        <HeadlineBanner
          headline={summary.headlineCopy}
          eventName={event.name}
          dateLine={dateLine}
        />

        {/* TICKETS section */}
        <TicketsSection
          summary={summary}
          hasAnyData={hasAnyData}
          currency={currencyCodeOrNull(event.currency)}
        />

        {/* REVENUE section */}
        <RevenueSection
          summary={summary}
          hasAnyData={hasAnyData}
          currency={currencyCodeOrNull(event.currency)}
          payoutMoney={payoutMoney}
          payoutFor={payoutFor}
        />

        {/* SCANS section */}
        <ScansSection
          summary={summary}
          status={summary.status}
          operatorAccountId={operatorAccountId}
          byScannerExpanded={byScannerExpanded}
          onToggleByScanner={toggleByScanner}
        />

        {/* DISCREPANCIES section — only renders if non-empty (Const #9: silent when clean) */}
        {summary.discrepancies.length > 0 ? (
          <DiscrepanciesSection entries={summary.discrepancies} />
        ) : null}

        {/* EXPORT section */}
        <ExportSection
          hasAnyData={hasAnyData}
          exportReady={exportReady}
          exporting={exporting}
          onExportCsv={handleExport}
        />
      </ScrollView>

      {/* Toast — absolute-wrapped per memory rule feedback_toast_needs_absolute_wrap */}
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast({ visible: false, message: "" })}
        />
      </View>
    </View>
  );
}

// ============================================================
// Chrome (shared between not-found / permission shells)
// ============================================================

interface ChromeRowProps {
  onBack: () => void;
}

const ChromeRow: React.FC<ChromeRowProps> = ({ onBack }) => (
  <View style={styles.chromeRow}>
    <IconChrome
      icon="close"
      size={36}
      onPress={onBack}
      accessibilityLabel="Back"
    />
    <Text style={styles.chromeTitle}>Reconciliation</Text>
    <View style={styles.chromeRightSlot} />
  </View>
);

// ============================================================
// Headline banner
// ============================================================

interface HeadlineBannerProps {
  headline: string;
  eventName: string;
  dateLine: string;
}

const HeadlineBanner: React.FC<HeadlineBannerProps> = ({
  headline,
  eventName,
  dateLine,
}) => (
  <View style={styles.headlineBanner}>
    <Text style={styles.headlineText}>{headline}</Text>
    <Text style={styles.headlineSubline}>
      {eventName}
      {dateLine.length > 0 ? ` · ${dateLine}` : ""}
    </Text>
  </View>
);

// ============================================================
// Tickets section
// ============================================================

interface TicketsSectionProps {
  summary: ReconciliationSummary;
  hasAnyData: boolean;
  // #962 G4 — null when the brand has no established currency; money subvalues
  // are then omitted (never a fabricated £).
  currency: string | null;
}

/**
 * #5022 — what was paid for the tickets on this row, one line per currency.
 * The count leaves refunded tickets out, so the amount says when it does not.
 */
const soldAmount = (
  summary: ReconciliationSummary,
  part: "onlinePaidMinor" | "doorPaidMinor",
  older: number,
  currency: string,
): string => {
  const all = summary.fullPriceMoney ?? [];
  if (all.length === 0) {
    return `${formatCurrency(older, currency)}${summary.totalRefunded > 0 ? " after refunds" : ""}`;
  }
  const anyRefund = all.some((money) => money.refundsMinor > 0);
  return all
    .filter((money) => money[part] > 0 || all.length === 1)
    .map((money) =>
      `${formatCurrency(money[part], money.currency, true)}${money[part] > 0 && anyRefund ? " before refunds" : ""}`)
    .join("\n");
};

const TicketsSection: React.FC<TicketsSectionProps> = ({
  summary,
  hasAnyData,
  currency,
}) => (
  <View style={styles.section}>
    <Text style={styles.sectionHeading}>TICKETS</Text>
    <SectionRow
      label="Online sold"
      value={hasAnyData ? `${summary.onlineLiveTickets}` : "—"}
      subValue={
        hasAnyData && currency !== null
          ? soldAmount(summary, "onlinePaidMinor", summary.onlineRevenue, currency)
          : ""
      }
    />
    <SectionRow
      label="Door sold"
      value={hasAnyData ? `${summary.doorLiveTickets}` : "—"}
      subValue={
        hasAnyData && currency !== null
          ? soldAmount(summary, "doorPaidMinor", summary.doorRevenue, currency)
          : ""
      }
    />
    <SectionRow
      label="Comps"
      value={hasAnyData ? `${summary.compTickets}` : "—"}
    />
    <SectionDivider />
    <SectionRow
      label="TOTAL LIVE"
      value={`${summary.totalLiveTickets}`}
      variant="big"
    />
  </View>
);

// ============================================================
// Revenue section
// ============================================================

interface RevenueSectionProps {
  summary: ReconciliationSummary;
  hasAnyData: boolean;
  // #962 G4 — null when the brand has no established currency; money rows render
  // "—" (never a fabricated £). A pre-bank brand has 0 sales so all amounts are 0.
  currency: string | null;
  payoutMoney: {
    minglaFeeCents: number;
    disputesCents: number;
    hostGetsCents: number;
    bankFeeCents: number;
    provider: "stripe" | "paystack" | null;
  } | null;
  /** #5022 — this event's payouts in one currency. */
  payoutFor: (currency: string) => EventPayoutMoney | null;
}

/** Issue #5022 — from full price to what the host gets, in one currency. */
const FullPriceBlock: React.FC<{
  money: FullPriceMoney;
  /** Named when the event has sales in more than one currency. */
  named: boolean;
  payout: EventPayoutMoney | null;
}> = ({ money, named, payout }) => (
  <View testID={`reconciliation-money-${money.currency}`} style={named ? styles.currencyBlock : undefined}>
    {named ? <Text style={styles.currencyHeading}>{money.currency}</Text> : null}
    {fullPriceRows(money).map((row) => {
      const amount = row.amountMinor;
      const value =
        amount === null
          ? "Not available"
          : `${row.minus && amount > 0 ? "−" : ""}${formatCurrency(amount, money.currency, true)}`;
      return (
        <React.Fragment key={row.key}>
          <SectionRow
            label={row.total ? row.label.toUpperCase() : row.label}
            value={value}
            variant={row.key === "buyersPaid" ? "big" : row.key === "youGet" ? "mid" : undefined}
            hint={
              row.key === "youGet" && amount === null
                ? "Shown once open payment plans, refunds and disputes are worked out"
                : undefined
            }
          />
          {row.key === "buyersPaid" ? (
            <>
              {paidByRows(money).length > 0 ? (
                <View style={styles.paidBy}>
                  <Text style={styles.paidByHeading}>How buyers paid</Text>
                  {paidByRows(money).map((way) => (
                    <SectionRow
                      key={way.key}
                      label={way.label}
                      value={formatCurrency(way.amountMinor, money.currency, true)}
                    />
                  ))}
                </View>
              ) : null}
              <SectionDivider />
            </>
          ) : null}
        </React.Fragment>
      );
    })}
    {payout !== null ? (
      <SectionRow
        label="In your payouts"
        value={formatCurrency(payout.hostGetsCents, money.currency, true)}
        hint={
          payout.bankFeeCents > 0
            ? `Cash you took yourself isn't in payouts. Bank transfer fee shown on payout: ${formatCurrency(payout.bankFeeCents, money.currency, true)}`
            : "Cash you took yourself isn't in payouts."
        }
      />
    ) : null}
  </View>
);

const RevenueSection: React.FC<RevenueSectionProps> = ({
  summary,
  hasAnyData,
  currency,
  payoutMoney,
  payoutFor,
}) => {
  if (hasAnyData && summary.fullPriceMoney !== null && summary.fullPriceMoney.length > 0) {
    const all = summary.fullPriceMoney;
    return (
      <View style={styles.section}>
        <Text style={styles.sectionHeading}>REVENUE</Text>
        {all.map((money) => (
          <FullPriceBlock
            key={money.currency}
            money={money}
            named={all.length > 1}
            payout={payoutFor(money.currency)}
          />
        ))}
      </View>
    );
  }
  // The older figures below are what is left after refunds, and say so.
  const refunded = summary.totalRefunded > 0;
  // #962 G4 — hide the money glyph when the brand has no established currency.
  const fmt = (v: number): string =>
    currency === null ? "—" : formatCurrency(v, currency);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionHeading}>REVENUE</Text>
      {/* Online methods */}
      <SectionRow
        label="Card (online)"
        value={fmt(summary.revenueByMethod.card)}
      />
      <SectionRow
        label="Apple Pay"
        value={fmt(summary.revenueByMethod.apple_pay)}
      />
      <SectionRow
        label="Google Pay"
        value={fmt(summary.revenueByMethod.google_pay)}
      />
      <SectionRow
        label="Free (online)"
        value={fmt(summary.revenueByMethod.free)}
      />
      {/* Door methods */}
      <SectionRow
        label="Cash (door)"
        value={fmt(summary.revenueByMethod.cash)}
      />
      {/* issue #4271 — card money at the door rides the online rail, so its
          fee is counted like online card. Tap to Pay never appears in a market
          where it can't work (Nigeria) unless it somehow holds money. */}
      <SectionRow
        label="Buyer's phone (door)"
        value={fmt(summary.revenueByMethod.pay_code)}
      />
      {currency !== "NGN" || summary.revenueByMethod.tap_to_pay > 0 ? (
        <SectionRow
          label={`${TAP_TO_PAY_SHORT} (door)`}
          value={fmt(summary.revenueByMethod.tap_to_pay)}
        />
      ) : null}
      <SectionRow
        label="Manual (door)"
        value={fmt(summary.revenueByMethod.manual)}
      />
      <SectionDivider />
      <SectionRow label={refunded ? "Gross, after refunds" : "Gross"} value={fmt(summary.grossRevenue)} />
      <SectionRow
        label={refunded ? "Refunded (online), already taken off" : "Refunded (online)"}
        value={
          currency === null
            ? "—"
            : `${summary.onlineRefunded > 0 ? "−" : ""}${formatCurrency(summary.onlineRefunded, currency)}`
        }
        variant="warn"
      />
      <SectionRow
        label={refunded ? "Refunded (door), already taken off" : "Refunded (door)"}
        value={
          currency === null
            ? "—"
            : `${summary.doorRefunded > 0 ? "−" : ""}${formatCurrency(summary.doorRefunded, currency)}`
        }
        variant="warn"
      />
      <SectionDivider />
      <SectionRow
        label={refunded ? "LEFT AFTER REFUNDS" : "BUYERS PAID"}
        value={hasAnyData ? fmt(summary.grossRevenue) : "—"}
        variant="big"
      />
      <SectionRow
        label="Mingla fee (4.5% on new sales)"
        value={currency === null || payoutMoney === null ? "—" : `−${formatCurrency(payoutMoney.minglaFeeCents, currency, true)}`}
        variant="muted"
      />
      <SectionRow label="Card processing" value="Mingla pays" variant="muted" />
      {(payoutMoney?.disputesCents ?? 0) > 0 ? <SectionRow label="Disputes" value={currency === null || payoutMoney === null ? "—" : `−${formatCurrency(payoutMoney.disputesCents, currency, true)}`} variant="warn" /> : null}
      <SectionRow
        label="YOU GET"
        value={currency === null || payoutMoney === null ? "—" : formatCurrency(payoutMoney.hostGetsCents, currency, true)}
        variant="mid"
        hint={payoutMoney === null
          ? "Payout data is not available for these sales yet"
          : payoutMoney.provider === "stripe"
            ? "Paid from your connected balance"
            : payoutMoney.bankFeeCents > 0
          ? currency === null
            ? "Bank transfer fee is shown on the payout"
            : `Bank transfer fee shown on payout: ${formatCurrency(payoutMoney.bankFeeCents, currency, true)}`
          : "Bank transfer fee is shown on the payout when one applies"}
      />
    </View>
  );
};

// ============================================================
// Scans section
// ============================================================

interface ScansSectionProps {
  summary: ReconciliationSummary;
  status: EventLifecycleStatus;
  operatorAccountId: string;
  byScannerExpanded: boolean;
  onToggleByScanner: () => void;
}

const ScansSection: React.FC<ScansSectionProps> = ({
  summary,
  status,
  operatorAccountId,
  byScannerExpanded,
  onToggleByScanner,
}) => {
  const pct =
    summary.totalLiveTickets > 0
      ? Math.round(
          (summary.uniqueScannedTickets / summary.totalLiveTickets) * 100,
        )
      : 0;
  const unscannedLabel =
    status === "past" || status === "cancelled" ? "No-shows" : "Waiting";
  const scannerKeys = Object.keys(summary.scansByScanner);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionHeading}>SCANS</Text>
      <SectionRow
        label="Scanned in"
        value={
          summary.totalLiveTickets > 0
            ? `${summary.uniqueScannedTickets} of ${summary.totalLiveTickets} · ${pct}%`
            : `${summary.uniqueScannedTickets}`
        }
      />
      <SectionRow
        label={unscannedLabel}
        value={`${summary.unscannedTickets}`}
        variant={
          status === "past" || status === "cancelled" ? "muted" : undefined
        }
      />
      <SectionRow label="Duplicate scans" value={`${summary.scanDups}`} />
      <SectionRow label="Wrong event" value={`${summary.scanWrongEvent}`} />
      <SectionRow label="Not-found" value={`${summary.scanNotFound}`} />
      <SectionRow label="Voided" value={`${summary.scanVoid}`} />
      <SectionRow label="Cancelled" value={`${summary.scanCancelled}`} />
      {scannerKeys.length > 0 ? (
        <Pressable
          onPress={onToggleByScanner}
          accessibilityRole="button"
          accessibilityLabel={
            byScannerExpanded
              ? "Hide by-scanner breakdown"
              : "Show by-scanner breakdown"
          }
          style={styles.byScannerToggle}
        >
          <Text style={styles.byScannerToggleText}>
            {byScannerExpanded ? "Hide by scanner" : "View by scanner"}
          </Text>
        </Pressable>
      ) : null}
      {byScannerExpanded
        ? scannerKeys.map((scannerKey) => {
            const count = summary.scansByScanner[scannerKey];
            const label =
              scannerKey === operatorAccountId
                ? "You (operator)"
                : `Scanner ${scannerKey.slice(0, 8)}`;
            return (
              <View key={scannerKey} style={styles.scannerCard}>
                <Text style={styles.scannerName}>{label}</Text>
                <Text style={styles.scannerCount}>
                  {count} scan{count === 1 ? "" : "s"}
                </Text>
              </View>
            );
          })
        : null}
    </View>
  );
};

// ============================================================
// Discrepancies section (only renders if entries.length > 0)
// ============================================================

interface DiscrepanciesSectionProps {
  entries: DiscrepancyEntry[];
}

const DiscrepanciesSection: React.FC<DiscrepanciesSectionProps> = ({
  entries,
}) => (
  <View style={styles.section}>
    <Text style={styles.sectionHeading}>DISCREPANCIES</Text>
    {entries.map((entry, idx) => (
      <View key={`${entry.kind}-${idx}`} style={styles.discrepancyRow}>
        <View style={styles.discrepancyIconBadge}>
          <Icon name="flag" size={16} color={color.text1} />
        </View>
        <View style={styles.discrepancyCol}>
          <Text style={styles.discrepancyCopy}>
            {entry.copy}
          </Text>
          <Text style={styles.discrepancyHint}>
            {entry.followupHint}
          </Text>
        </View>
      </View>
    ))}
  </View>
);

// ============================================================
// Export section
// ============================================================

interface ExportSectionProps {
  hasAnyData: boolean;
  exportReady: boolean;
  exporting: boolean;
  onExportCsv: () => void;
}

const ExportSection: React.FC<ExportSectionProps> = ({
  hasAnyData,
  exportReady,
  exporting,
  onExportCsv,
}) => (
  <View style={styles.section}>
    <Text style={styles.sectionHeading}>EXPORT</Text>
    <Pressable
      onPress={onExportCsv}
      disabled={!hasAnyData || !exportReady || exporting}
      accessibilityRole="button"
      accessibilityLabel="Export reconciliation CSV"
      style={({ pressed }) => [
        styles.exportPrimaryCta,
        (!hasAnyData || !exportReady || exporting) && styles.exportCtaDisabled,
        pressed && hasAnyData && exportReady && !exporting && styles.exportCtaPressed,
      ]}
    >
      <Icon name="download" size={18} color={color.text1} />
      <Text style={styles.exportPrimaryLabel}>
        {exporting ? "Exporting..." : "Export reconciliation CSV"}
      </Text>
    </Pressable>
    {!hasAnyData ? (
      <Text style={styles.exportCaption}>No data to export yet.</Text>
    ) : !exportReady ? (
      <Text style={styles.exportCaption}>Refresh orders before exporting.</Text>
    ) : null}
  </View>
);

// ============================================================
// Section primitives (composed inline)
// ============================================================

type SectionRowVariant = "big" | "mid" | "warn" | "muted";

interface SectionRowProps {
  label: string;
  value: string;
  subValue?: string;
  hint?: string;
  variant?: SectionRowVariant;
}

const SectionRow: React.FC<SectionRowProps> = ({
  label,
  value,
  subValue,
  hint,
  variant,
}) => {
  const labelStyle =
    variant === "big" ? styles.rowLabelStrong : styles.rowLabel;
  const valueStyle =
    variant === "big"
      ? styles.rowValueStrong
      : variant === "mid"
        ? styles.rowValueMid
        : variant === "warn"
          ? styles.rowValueWarn
          : variant === "muted"
            ? styles.rowValueMuted
            : styles.rowValue;
  return (
    <WordRow style={styles.row}>
      <View style={styles.rowLabelCol}>
        <RowText style={labelStyle}>{label}</RowText>
      </View>
      <View style={styles.rowValueCol}>
        <RowText style={valueStyle}>{value}</RowText>
        {subValue !== undefined && subValue.length > 0 ? (
          <RowText style={styles.rowSubValue}>{subValue}</RowText>
        ) : null}
      </View>
      {hint !== undefined ? <Text style={styles.rowHint}>{hint}</Text> : null}
    </WordRow>
  );
};

const SectionDivider: React.FC = () => <View style={styles.sectionDivider} />;

// ============================================================
// Styles
// ============================================================
//
// All inline colors hex/rgb/rgba/hsl per memory rule feedback_rn_color_formats.
// No oklch/lab/lch/color-mix anywhere.

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },

  // Chrome -----------------------------------------------------------
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
    gap: space[2],
  },
  chromeTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  chromeRight: {
    flexDirection: "row",
    gap: space[1],
  },
  chromeRightSlot: {
    width: 36,
  },

  // Scroll -----------------------------------------------------------
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[4],
  },
  emptyHost: {
    paddingTop: space[7],
  },
  emptyLoadingText: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
  },

  // Headline ---------------------------------------------------------
  headlineBanner: {
    padding: space[4] - 2,
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  headlineText: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.1,
    marginBottom: 4,
  },
  headlineSubline: {
    fontSize: 12,
    color: color.text2,
  },

  // Section card -----------------------------------------------------
  section: {
    padding: space[4],
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  sectionHeading: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginBottom: space[2],
    textTransform: "uppercase",
  },
  sectionDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },

  // Section row ------------------------------------------------------
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: space[4],
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingVertical: 4,
  },
  // With large text the amount drops under its name instead of squeezing it.
  rowLabelCol: {
    flexGrow: 1,
    flexBasis: 110,
    maxWidth: "100%",
  },
  rowValueCol: {
    alignItems: "flex-end",
    marginLeft: "auto",
    maxWidth: "100%",
  },
  rowLabel: {
    fontSize: 13,
    color: color.text2,
  },
  rowLabelStrong: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  rowHint: {
    width: "100%",
    fontSize: 13,
    lineHeight: 18,
    color: color.text2,
    marginTop: 2,
  },
  currencyBlock: {
    marginTop: space[2],
    paddingBottom: space[4],
  },
  currencyHeading: {
    fontSize: 16,
    fontWeight: "700",
    color: color.text1,
    marginBottom: space[1],
  },
  paidBy: {
    marginTop: space[1],
    paddingLeft: space[4],
    borderLeftWidth: 2,
    borderLeftColor: color.line,
  },
  paidByHeading: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  rowValue: {
    fontSize: 14,
    fontWeight: "500",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  rowValueWarn: {
    fontSize: 14,
    fontWeight: "500",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  rowValueMid: {
    fontSize: 16,
    fontWeight: "600",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  rowValueStrong: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  rowValueMuted: {
    fontSize: 13,
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },
  rowSubValue: {
    fontSize: 12,
    color: color.text2,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
    marginTop: 2,
  },

  // By-scanner expand ------------------------------------------------
  byScannerToggle: {
    marginTop: space[2],
    paddingVertical: 6,
  },
  byScannerToggleText: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },
  scannerCard: {
    marginTop: space[2],
    padding: space[2] + 2,
    borderRadius: radiusTokens.sm,
    backgroundColor: color.fill.tile,
    borderWidth: 1,
    borderColor: color.lineStrong,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  scannerName: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },
  scannerCount: {
    fontSize: 13,
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },

  // Discrepancies ----------------------------------------------------
  discrepancyRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
    paddingVertical: 6,
  },
  discrepancyIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: color.fill.tabOn,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  discrepancyCol: {
    flex: 1,
    minWidth: 0,
  },
  discrepancyCopy: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  discrepancyHint: {
    fontSize: 11,
    color: color.text3,
    lineHeight: 15,
  },

  // Export -----------------------------------------------------------
  exportPrimaryCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    padding: space[4] - 2,
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.tabOn,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  exportCtaDisabled: {
    opacity: 0.5,
  },
  exportCtaPressed: {
    opacity: 0.7,
  },
  exportPrimaryLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  exportCaption: {
    marginTop: 6,
    fontSize: 11,
    color: color.text3,
    textAlign: "center",
  },

  // Toast ------------------------------------------------------------
  toastWrap: {
    position: "absolute",
    top: 80,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 12,
  },
});
