/**
 * /event/[id]/door — J-D2 Door Sales list view + J-D5 inline reconciliation (Cycle 12).
 *
 * Operator-side ledger of in-person door sales for the event. Top of
 * route renders the reconciliation summary card (J-D5: cash / buyer's phone /
 * tap to pay / manual / Mingla fee / refunded / NET, plus a "By scanner" breakdown
 * and an Export CSV button). Below that, sales list newest-first with
 * row-level avatars, payment-method pill, status pill, and tap-to-detail
 * routing to /event/{id}/door/{saleId}.
 *
 * I-21: operator-side route. Uses useAuth.
 * I-29: door sales are read from server orders through React Query.
 *
 * issue #4271 — card money at the door (Buyer's phone, Tap to Pay) shows a
 * Mingla fee line and is paid out with online sales.
 *
 * #4389 — "Sell at door" opens Door mode, the full-screen door sale at
 * /event/[id]/door/sell (openDoorSale). An older `?sellAnother=1&draft=` link
 * is forwarded there with its tickets and method.
 *
 * Per Cycle 12 SPEC §4.12 / §5/J-D2 + J-D5.
 */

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
import { WordRow } from "@mingla/offering-rendering/WordRow";

import {
  radius as radiusTokens,
  color,
  space,
} from "../../../../src/constants/designSystem";
import type {
  DoorPaymentMethod,
  DoorSaleRecord,
} from "../../../../src/types/doorSales";
import { useAuth } from "../../../../src/context/AuthContext";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import {
  formatCurrency,
  normalizeCurrency,
  currencyCodeOrNull,
} from "../../../../src/utils/currency";
import { summarizeEventMoney } from "../../../../src/utils/moneySummary";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_PILLS,
} from "../../../../src/utils/paymentMethodLabels";
import { isCardDoorPaymentMethod } from "../../../../src/types/doorSales";
import { Button } from "../../../../src/components/ui/Button";
import { doorSaleHref } from "../../../../src/utils/doorSaleHref";
import { isDoorSaleOpen } from "../../../../src/components/door/doorSaleCandidates";
import { EmptyState } from "../../../../src/components/ui/EmptyState";
import { Icon } from "../../../../src/components/ui/Icon";
import { IconChrome } from "../../../../src/components/ui/IconChrome";
import { Pill } from "../../../../src/components/ui/Pill";
import { Toast } from "../../../../src/components/ui/Toast";
import { useCurrentBrandRole } from "../../../../src/hooks/useCurrentBrandRole";
import { canPerformAction } from "../../../../src/utils/permissionGates";
import { useEventDoorSales } from "../../../../src/hooks/useEventDoorSales";
import { AvatarLetters } from "../../../../src/components/ui/AvatarLetters";

// ---- Helpers --------------------------------------------------------

const RELATIVE_TIME_MS = {
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
};

const formatRelativeTime = (iso: string): string => {
  const now = Date.now();
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const delta = now - then;
  if (delta < RELATIVE_TIME_MS.minute) return "just now";
  if (delta < RELATIVE_TIME_MS.hour) {
    return `${Math.floor(delta / RELATIVE_TIME_MS.minute)}m ago`;
  }
  if (delta < RELATIVE_TIME_MS.day) {
    return `${Math.floor(delta / RELATIVE_TIME_MS.hour)}h ago`;
  }
  return `${Math.floor(delta / RELATIVE_TIME_MS.day)}d ago`;
};

const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "W";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const summarizeDoorTickets = (lines: DoorSaleRecord["lines"]): string => {
  if (lines.length === 0) return "—";
  if (lines.length === 1) {
    const l = lines[0];
    return `${l.quantity}× ${l.ticketNameAtSale}`;
  }
  const total = lines.reduce((s, l) => s + l.quantity, 0);
  return `${total} tickets`;
};

interface PaymentPillSpec {
  variant: "info" | "warn" | "draft" | "accent";
  label: string;
}

const doorPaymentPill = (
  method: DoorPaymentMethod,
  status: DoorSaleRecord["status"],
): PaymentPillSpec => {
  if (status === "refunded_full") return { variant: "warn", label: "REFUNDED" };
  if (status === "refunded_partial") {
    return { variant: "accent", label: "PARTIAL" };
  }
  switch (method) {
    case "cash":
    case "card_reader":
    case "pay_code":
    case "tap_to_pay":
      return { variant: "info", label: PAYMENT_METHOD_PILLS[method] };
    case "manual":
      return { variant: "draft", label: PAYMENT_METHOD_PILLS[method] };
    default: {
      const _exhaust: never = method;
      return _exhaust;
    }
  }
};

// ---- Screen ---------------------------------------------------------

export default function EventDoorSalesListRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string | string[];
    sellAnother?: string | string[];
    draft?: string | string[];
    method?: string | string[];
  }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuth();
  const operatorAccountId = user?.id ?? "anonymous";

  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;
  const brand = routeEvent.brand;
  // issue #3281 (bundle 5) — a cancelled event (or every date cancelled)
  // takes no door sale: no "Sell at door"; the ledger stays readable.
  const doorSaleOpen = event === null || isDoorSaleOpen(event);

  // Cycle 13 — permission gate for the "View full reconciliation" polish CTA
  // (D-CYCLE13-RECON-FOR-4). Same VIEW_RECONCILIATION rank used by the
  // dedicated reconciliation route + Event Detail action grid tile.
  const { rank: currentRank } = useCurrentBrandRole(brand?.id ?? null);
  const canViewReconciliation = canPerformAction(
    currentRank,
    "VIEW_RECONCILIATION",
  );

  const doorSalesQuery = useEventDoorSales(
    typeof eventId === "string" ? eventId : null,
  );
  const eventSales = useMemo<DoorSaleRecord[]>(() => {
    if (typeof eventId !== "string") return [];
    return [...(doorSalesQuery.data ?? [])]
      .sort(
        (a, b) =>
          new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime(),
      );
  }, [doorSalesQuery.data, eventId]);

  const doorMoneySummary = useMemo(
    () =>
      summarizeEventMoney({
        // #962 G5 — computation input; summarizeEventMoney normalizes null → a
        // valid code internally. Never manufacture a GBP display value here.
        expectedCurrency: currencyCodeOrNull(event?.currency),
        orders: [],
        doorSales: eventSales,
      }),
    [event?.currency, eventSales],
  );
  // Reconciliation totals — net of refunds, by payment method.
  const totalsByMethod = useMemo<Record<DoorPaymentMethod, number>>(
    () => ({
      cash: doorMoneySummary.revenueByMethod.cash ?? 0,
      manual: doorMoneySummary.revenueByMethod.manual ?? 0,
      card_reader: doorMoneySummary.revenueByMethod.card_reader ?? 0,
      pay_code: doorMoneySummary.revenueByMethod.pay_code ?? 0,
      tap_to_pay: doorMoneySummary.revenueByMethod.tap_to_pay ?? 0,
    }),
    [doorMoneySummary.revenueByMethod],
  );

  const totalsByScanner = useMemo<
    Record<string, Record<DoorPaymentMethod, number>>
  >(() => {
    const map: Record<string, Record<DoorPaymentMethod, number>> = {};
    for (const s of eventSales) {
      if (normalizeCurrency(s.currency) !== doorMoneySummary.expectedCurrency) {
        continue;
      }
      const live =
        (s.totalAtSale ?? s.totalGbpAtSale) -
        (s.refundedAmount ?? s.refundedAmountGbp);
      if (live <= 0) continue;
      const scannerKey = s.recordedBy;
      const existing =
        map[scannerKey] ??
        ({
          cash: 0,
          manual: 0,
          card_reader: 0,
          pay_code: 0,
          tap_to_pay: 0,
        } as Record<DoorPaymentMethod, number>);
      existing[s.paymentMethod] += live;
      map[scannerKey] = existing;
    }
    return map;
  }, [doorMoneySummary.expectedCurrency, eventSales]);

  const refundedTotal = doorMoneySummary.doorRefunded;
  const cardFeeTotal = doorMoneySummary.doorCardMinglaFee;
  const cardRevenueTotal = totalsByMethod.pay_code + totalsByMethod.tap_to_pay;
  const netTotal = doorMoneySummary.doorNet;
  const hasCardSales = eventSales.some((sale) => isCardDoorPaymentMethod(sale.paymentMethod));

  // ---- UI state ----
  // #4389 — an older "Sell another" link (`?sellAnother=1&draft=…&method=…`)
  // goes on to Door mode with the same tickets.
  const sellParam = Array.isArray(params.sellAnother) ? params.sellAnother[0] : params.sellAnother;
  const draftParam = Array.isArray(params.draft) ? params.draft[0] : params.draft;
  const methodParam = Array.isArray(params.method) ? params.method[0] : params.method;
  useEffect(() => {
    if (sellParam !== "1" || typeof eventId !== "string") return;
    router.setParams({ sellAnother: undefined, draft: undefined, method: undefined } as never);
    const href = doorSaleHref(eventId, { source: "sell_another", draft: draftParam ?? null });
    const method = methodParam === "cash" || methodParam === "pay_code" ? `&method=${methodParam}` : "";
    router.push(`${href}${href.includes("?") ? method : method.replace("&", "?")}` as never);
  }, [draftParam, eventId, methodParam, router, sellParam]);
  const [byScannerExpanded, setByScannerExpanded] = useState<boolean>(false);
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

  const handleOpenSale = useCallback(
    (sale: DoorSaleRecord): void => {
      if (typeof eventId !== "string") return;
      router.push(`/event/${eventId}/door/${sale.id}` as never);
    },
    [router, eventId],
  );

  const handleNewSale = useCallback((): void => {
    if (typeof eventId !== "string") return;
    void import("../../../../src/utils/openDoorSale")
      .then(({ openDoorSale }) => openDoorSale(router, brand?.id ?? null, eventId, { source: "event_door" }))
      .catch((error: unknown) => console.warn("[door] could not open the door sale", error));
  }, [router, brand?.id, eventId]);

  // Cycle 13 — D-CYCLE13-RECON-FOR-4 polish: navigate to full cross-source reconciliation.
  const handleViewReconciliation = useCallback((): void => {
    if (typeof eventId === "string") {
      router.push(`/event/${eventId}/reconciliation` as never);
    }
  }, [router, eventId]);

  const handleExport = useCallback(async (): Promise<void> => {
    if (event === null) return;
    if (eventSales.length === 0) {
      showToast("No door sales to export yet.");
      return;
    }
    try {
      // Cycle 13 v2 (D-CYCLE13-IMPL-6): honest toast per export result.
      // Native dismissed = silent (no false-positive success).
      // Loaded on press: the CSV writer stays out of the boot chunk (#3827, orch-1083).
      const { exportDoorSalesCsv } = await import("../../../../src/utils/guestCsvDayOrder");
      const result = await exportDoorSalesCsv({ event, sales: eventSales });
      if (result.method === "downloaded") {
        showToast(`Downloaded ${eventSales.length} door sale(s).`);
      } else if (result.method === "shared") {
        showToast(`${eventSales.length} door sale(s) — CSV shared.`);
      }
      // result.method === "dismissed" → silent.
    } catch {
      showToast("Couldn't export. Tap to try again.");
    }
  }, [event, eventSales, showToast]);

  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/event/${routeEvent.replacementEventId}/door` as never);
    }
  }, [routeEvent.replacementEventId, router]);

  if (event === null && routeEvent.isLoading && typeof eventId === "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Door Sales</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <Text style={styles.emptyLoadingText}>Loading event...</Text>
        </View>
      </View>
    );
  }

  // ---- Not-found shell ----
  if (event === null || typeof eventId !== "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Door Sales</Text>
          <View style={styles.chromeRightSlot} />
        </View>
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

  const scannerKeys = Object.keys(totalsByScanner);
  // #962 G5 — resolve the event's REAL currency, or null when the brand has no
  // established currency (pre-bank). Door money cells hide ("—") when null;
  // never a fabricated £.
  const doorDisplayCurrency = currencyCodeOrNull(event.currency);
  const fmtDoor = (v: number): string =>
    doorDisplayCurrency === null ? "—" : formatCurrency(v, doorDisplayCurrency);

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
        <Text style={styles.chromeTitle}>Door Sales</Text>
        <View style={styles.chromeRight}>
          <IconChrome
            icon="download"
            size={36}
            onPress={handleExport}
            accessibilityLabel="Export door sales CSV"
          />
          <IconChrome
            icon="plus"
            size={36}
            onPress={handleNewSale}
            accessibilityLabel="Record new door sale"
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
        keyboardShouldPersistTaps="handled"
      >
        {/* Cycle 13 — D-CYCLE13-RECON-FOR-4 polish: link to full cross-source
            reconciliation report (gated finance_manager+ rank 30). */}
        {canViewReconciliation ? (
          <Pressable
            onPress={handleViewReconciliation}
            accessibilityRole="button"
            accessibilityLabel="View full reconciliation report"
            style={({ pressed }) => [
              styles.viewReconCta,
              pressed && styles.viewReconCtaPressed,
            ]}
          >
            <Icon name="chart" size={16} color={color.text1} />
            <Text style={styles.viewReconCtaLabel}>
              View full reconciliation report
            </Text>
            <Icon name="chevR" size={16} color={color.text3} />
          </Pressable>
        ) : null}

        {/* J-D5 reconciliation summary card */}
        <View style={styles.reconCard}>
          <Text style={styles.reconHeading}>Reconciliation</Text>

          {doorMoneySummary.mismatches.length > 0 ? (
            <View style={styles.currencyWarning}>
              <Text style={styles.currencyWarningTitle}>Currency review needed</Text>
              <Text style={styles.currencyWarningBody}>
                {`${doorMoneySummary.mismatches.length} stale sale(s) were excluded from ${doorMoneySummary.expectedCurrency} totals.`}
              </Text>
            </View>
          ) : null}

          <WordRow style={styles.reconRow}>
            <Text style={styles.reconLabel}>Cash</Text>
            <Text style={styles.reconValue}>
              {fmtDoor(totalsByMethod.cash)}
            </Text>
          </WordRow>
          <WordRow style={styles.reconRow}>
            <Text style={styles.reconLabel}>{PAYMENT_METHOD_LABELS.pay_code}</Text>
            <Text style={styles.reconValue}>
              {fmtDoor(totalsByMethod.pay_code)}
            </Text>
          </WordRow>
          {doorDisplayCurrency !== "NGN" || totalsByMethod.tap_to_pay > 0 ? (
            <WordRow style={styles.reconRow}>
              <Text style={styles.reconLabel}>{PAYMENT_METHOD_LABELS.tap_to_pay}</Text>
              <Text style={styles.reconValue}>
                {fmtDoor(totalsByMethod.tap_to_pay)}
              </Text>
            </WordRow>
          ) : null}
          <WordRow style={styles.reconRow}>
            <Text style={styles.reconLabel}>Manual</Text>
            <Text style={styles.reconValue}>
              {fmtDoor(totalsByMethod.manual)}
            </Text>
          </WordRow>

          {cardRevenueTotal > 0 || cardFeeTotal > 0 ? (
            <WordRow style={styles.reconRow}>
              <Text style={styles.reconLabel}>Mingla fee (card)</Text>
              <Text style={styles.reconValueWarn}>
                {doorDisplayCurrency === null
                  ? "—"
                  : `−${formatCurrency(cardFeeTotal, doorDisplayCurrency)}`}
              </Text>
            </WordRow>
          ) : null}

          <View style={styles.reconDivider} />
          <WordRow style={styles.reconRow}>
            <Text style={styles.reconLabel}>Refunded</Text>
            <Text style={styles.reconValueWarn}>
              {doorDisplayCurrency === null
                ? "—"
                : `−${formatCurrency(refundedTotal, doorDisplayCurrency)}`}
            </Text>
          </WordRow>
          <WordRow style={styles.reconRow}>
            <Text style={styles.reconLabelStrong}>NET</Text>
            <Text style={styles.reconValueStrong}>
              {netTotal === null ? "Confirming" : fmtDoor(netTotal)}
            </Text>
          </WordRow>
          {hasCardSales ? (
            <Text style={styles.reconLabelHint}>
              Card money is paid out with your online sales.
            </Text>
          ) : null}

          {/* By-scanner expandable */}
          {scannerKeys.length > 0 ? (
            <Pressable
              onPress={() => setByScannerExpanded((v) => !v)}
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
                const totals = totalsByScanner[scannerKey];
                const scannerCard = totals.pay_code + totals.tap_to_pay;
                const scannerTotal =
                  totals.cash + totals.manual + totals.card_reader + scannerCard;
                const scannerLabel =
                  scannerKey === operatorAccountId
                    ? "You (operator)"
                    : `Scanner ${scannerKey.slice(0, 8)}`;
                return (
                  <View key={scannerKey} style={styles.scannerCard}>
                    <Text style={styles.scannerName}>{scannerLabel}</Text>
                    <WordRow style={styles.scannerSubRow}>
                      <Text style={styles.scannerSubLabel}>
                        Cash {fmtDoor(totals.cash)} · Manual{" "}
                        {fmtDoor(totals.manual)} · Card {fmtDoor(scannerCard)}
                      </Text>
                      <Text style={styles.scannerTotal}>
                        {fmtDoor(scannerTotal)}
                      </Text>
                    </WordRow>
                  </View>
                );
              })
            : null}
        </View>

        {/* Sales list */}
        {doorSalesQuery.isError ? (
          <View style={styles.emptyHost}>
            <EmptyState
              illustration="ticket"
              title="Couldn't load door sales"
              description="Check your connection and try again."
              cta={{
                label: "Try again",
                onPress: () => void doorSalesQuery.refetch(),
                variant: "primary",
              }}
            />
          </View>
        ) : doorSalesQuery.isLoading ? (
          <View style={styles.emptyHost}>
            <Text style={styles.emptyLoadingText}>Loading door sales...</Text>
          </View>
        ) : eventSales.length === 0 ? (
          <View style={styles.emptyHost}>
            <EmptyState
              illustration="ticket"
              title="No door sales yet"
              description={
                doorSaleOpen
                  ? "Tap Sell at door to take your first one."
                  : "This event is cancelled, so it can't take door sales."
              }
              cta={
                doorSaleOpen
                  ? {
                      label: "Sell at door",
                      onPress: handleNewSale,
                      variant: "primary",
                    }
                  : undefined
              }
            />
          </View>
        ) : (
          <View style={styles.list}>
            {eventSales.map((sale) => (
              <DoorSaleRowCard
                key={sale.id}
                sale={sale}
                onPress={() => handleOpenSale(sale)}
              />
            ))}
          </View>
        )}
      </ScrollView>

      {/* issue #4271 — the primary way to start a sale. issue #3281 (bundle 5): not on a cancelled event. */}
      {doorSaleOpen ? (
        <View
          style={[styles.sellBar, { paddingBottom: insets.bottom + space[2] }]}
          pointerEvents="box-none"
        >
          <Button
            label="Sell at door"
            onPress={handleNewSale}
            variant="primary"
            size="lg"
            fullWidth
            accessibilityLabel="Sell at door"
            testID="door-sell-at-door"
          />
        </View>
      ) : null}

      {/* Toast */}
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

// ---- DoorSaleRowCard (composed inline) ----------------------------

interface DoorSaleRowCardProps {
  sale: DoorSaleRecord;
  onPress: () => void;
}

const DoorSaleRowCard: React.FC<DoorSaleRowCardProps> = ({ sale, onPress }) => {
  const buyerName =
    sale.buyerName.length > 0 ? sale.buyerName : "Walk-up";
  const ticketSummary = summarizeDoorTickets(sale.lines);
  const relativeTime = formatRelativeTime(sale.recordedAt);
  const initials = getInitials(buyerName);
  // #962 G5 — the recorded sale's own frozen currency is real (paid door sales
  // are gated behind a set currency); null-guarded for gate-cleanliness so a
  // blank code can never coerce to a fabricated £.
  const saleMoney = currencyCodeOrNull(sale.currency)
    ? formatCurrency(sale.totalGbpAtSale, sale.currency)
    : String(sale.totalGbpAtSale);
  const subline = `${ticketSummary} · ${saleMoney} · ${relativeTime}`;
  const pillSpec = doorPaymentPill(sale.paymentMethod, sale.status);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Door sale ${buyerName}, ${ticketSummary}, ${PAYMENT_METHOD_LABELS[sale.paymentMethod]}`}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <View
        style={styles.avatar}
      >
        <AvatarLetters style={styles.avatarText}>{initials}</AvatarLetters>
      </View>
      <View style={styles.rowBody}>
        <Text style={styles.rowName} numberOfLines={1}>
          {buyerName}
        </Text>
        <Text style={styles.rowSubline} numberOfLines={1}>
          {subline}
        </Text>
        <View style={styles.rowPills}>
          <Pill variant={pillSpec.variant}>{pillSpec.label}</Pill>
          <Pill variant="info">Checked in</Pill>
        </View>
      </View>
    </Pressable>
  );
};

// ---- Styles --------------------------------------------------------

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  sellBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space[4],
    paddingTop: space[2],
    backgroundColor: color.canvas,
  },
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
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[4],
  },

  // Cycle 13 — D-CYCLE13-RECON-FOR-4 polish CTA -----------------------
  viewReconCta: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    padding: space[2] + 2,
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  viewReconCtaPressed: {
    opacity: 0.7,
  },
  viewReconCtaLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },

  // Reconciliation card ----------------------------------------------
  reconCard: {
    padding: space[4],
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  reconHeading: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginBottom: space[2],
    textTransform: "uppercase",
  },
  currencyWarning: {
    padding: space[2],
    borderRadius: radiusTokens.sm,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
    marginBottom: space[2],
  },
  currencyWarningTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: color.text1,
  },
  currencyWarningBody: {
    fontSize: 11,
    lineHeight: 16,
    color: color.text2,
    marginTop: 2,
  },
  reconRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingVertical: 4,
  },
  reconLabelCol: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
  },
  reconLabel: {
    fontSize: 13,
    color: color.text2,
  },
  reconLabelHint: {
    fontSize: 11,
    color: color.text4,
    fontVariant: ["tabular-nums"],
  },
  reconLabelStrong: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  reconValue: {
    fontSize: 14,
    fontWeight: "500",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  reconValueWarn: {
    fontSize: 14,
    fontWeight: "500",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  reconValueStrong: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  reconDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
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
  },
  scannerName: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 4,
  },
  scannerSubRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  scannerSubLabel: {
    fontSize: 11,
    color: color.text3,
  },
  scannerTotal: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },

  // List -------------------------------------------------------------
  list: {
    gap: space[2],
  },
  emptyHost: {
    paddingTop: space[7],
  },
  emptyLoadingText: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2] + 2,
    padding: space[4] - 2,
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  rowPressed: {
    backgroundColor: color.fill.inset,
  },
  avatar: {
    backgroundColor: color.fill.step,
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  avatarText: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
  },
  rowName: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  rowSubline: {
    fontSize: 12,
    color: color.text3,
    marginTop: 2,
  },
  rowPills: {
    flexDirection: "row",
    gap: 6,
    marginTop: 6,
    flexWrap: "wrap",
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
