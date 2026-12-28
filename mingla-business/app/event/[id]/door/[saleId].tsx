/**
 * /event/[id]/door/[saleId] — J-D4 Door Sale Detail (Cycle 12).
 *
 * Substantive surface: hero (sale ID + recorded date + status pill +
 * payment-method pill) → TICKETS section (per-seat from expandDoorTickets)
 * → PAYMENT section (method + total + refunded amount) → BUYER section
 * (if any details captured) → NOTES section → REFUND HISTORY → "Refund"
 * CTA (variant=ghost) which opens DoorRefundSheet.
 *
 * I-21: operator-side route. I-29: door sales are server orders.
 *
 * **OBS-1 lock:** refund handler in DoorRefundSheet does NOT touch
 * useScanStore. Buyer remains CHECKED IN (auto-check-in fired at sale time).
 *
 * Per Cycle 12 SPEC §4.10 + §4.13 / §5/J-D4.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import {
  color,
  space,
} from "../../../../src/constants/designSystem";
import type { DoorSaleRecord } from "../../../../src/types/doorSales";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import { useEventDoorSales } from "../../../../src/hooks/useEventDoorSales";
import { formatCurrency } from "../../../../src/utils/currency";
import { deferAfterDismiss } from "../../../../src/utils/deferAfterDismiss";
import { LazyHostOrderMoney } from "../../../../src/components/money/LazyOrderMoney";
import { PAYMENT_METHOD_LABELS } from "../../../../src/utils/paymentMethodLabels";
import { isCardDoorPaymentMethod } from "../../../../src/types/doorSales";
import { expandDoorTickets } from "../../../../src/utils/expandDoorTickets";

import { LazyDoorRefundSheet } from "../../../../src/components/door/LazyDoorRefundSheet";
import { doorSaleCardLine, doorSaleMoney } from "../../../../src/utils/moneySummary";
import { Button } from "../../../../src/components/ui/Button";
import { EmptyState } from "../../../../src/components/ui/EmptyState";
import { GlassCard } from "../../../../src/components/ui/GlassCard";
import { IconChrome } from "../../../../src/components/ui/IconChrome";
import { Pill } from "../../../../src/components/ui/Pill";
import { Toast } from "../../../../src/components/ui/Toast";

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

const formatAbsoluteDate = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

interface PaymentPillSpec {
  variant: "info" | "warn" | "draft" | "accent";
  label: string;
}

const doorStatusPill = (
  status: DoorSaleRecord["status"],
): PaymentPillSpec => {
  if (status === "completed") return { variant: "info", label: "PAID" };
  if (status === "refunded_full")
    return { variant: "warn", label: "REFUNDED" };
  if (status === "refunded_partial")
    return { variant: "accent", label: "PARTIAL" };
  const _exhaust: never = status;
  return _exhaust;
};

// ---- Screen ---------------------------------------------------------

export default function DoorSaleDetailRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string | string[];
    saleId: string | string[];
  }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;
  const rawSaleId = Array.isArray(params.saleId)
    ? params.saleId[0]
    : params.saleId;

  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;

  const doorSalesQuery = useEventDoorSales(
    typeof eventId === "string" ? eventId : null,
  );
  const sale = useMemo(
    () =>
      typeof rawSaleId === "string"
        ? doorSalesQuery.data?.find((entry) => entry.id === rawSaleId) ?? null
        : null,
    [doorSalesQuery.data, rawSaleId],
  );

  // Per-seat expansion. Hooks BEFORE early return per ORCH-0710 lesson.
  const expandedTickets = useMemo(() => {
    if (sale === null) return [];
    return expandDoorTickets(sale.id, sale.lines);
  }, [sale]);

  const [refundOpen, setRefundOpen] = useState<boolean>(false);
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
      router.replace(`/event/${eventId}/door` as never);
    }
  }, [router, eventId]);

  const handleRefundOpen = useCallback((): void => {
    // issue #4271 — card money at the door is an online-rail order: it is
    // refunded to the guest's card through the order's own refund flow
    // (finance manager and up, provider refund). Cash/manual keep the door
    // refund sheet.
    if (sale !== null && isCardDoorPaymentMethod(sale.paymentMethod)) {
      if (typeof eventId === "string") {
        router.push(`/event/${eventId}/orders/${sale.id}` as never);
      }
      return;
    }
    setRefundOpen(true);
  }, [eventId, router, sale]);

  const handleRefundSuccess = useCallback(
    (updated: DoorSaleRecord): void => {
      setRefundOpen(false);
      const refundedAmount =
        updated.refunds[updated.refunds.length - 1]?.amountGbp ?? 0;
      // #1360: defer the confirmation toast past the sheet's unmount window so
      // iOS doesn't drop it while the closing sheet's native modal still holds
      // the root VC (I-PROPOSED-1360-PAYMENT-CONFIRM-DEFERRED-PAST-DISMISSAL).
      deferAfterDismiss(() =>
        showToast(
          `Refunded ${formatCurrency(refundedAmount, updated.currency)}. Buyer stays checked in.`,
        ),
      );
    },
    [showToast],
  );

  useEffect(() => {
    if (routeEvent.replacementEventId !== null && typeof rawSaleId === "string") {
      router.replace(
        `/event/${routeEvent.replacementEventId}/door/${rawSaleId}` as never,
      );
    }
  }, [routeEvent.replacementEventId, router, rawSaleId]);

  if (
    typeof eventId === "string" &&
    ((event === null && routeEvent.isLoading) || doorSalesQuery.isLoading)
  ) {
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
          <Text style={styles.chromeTitle}>Door sale</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <Text style={styles.emptyLoadingText}>Loading event...</Text>
        </View>
      </View>
    );
  }

  // ---- Not-found shell ----
  if (
    typeof eventId !== "string" ||
    typeof rawSaleId !== "string" ||
    event === null ||
    sale === null
  ) {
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
          <Text style={styles.chromeTitle}>Door sale</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title="Sale not found"
            description="It may have been deleted."
          />
        </View>
      </View>
    );
  }

  const buyerName =
    sale.buyerName.length > 0 ? sale.buyerName : "Walk-up";
  const statusPillSpec = doorStatusPill(sale.status);
  const paymentMethodLabel = PAYMENT_METHOD_LABELS[sale.paymentMethod];
  const refundButtonVisible = sale.status !== "refunded_full";
  const isCardSale = isCardDoorPaymentMethod(sale.paymentMethod);
  const money = doorSaleMoney(sale);
  const cardLine = doorSaleCardLine(sale.cardBrand, sale.cardLast4);
  const hasBuyerDetails =
    sale.buyerEmail.length > 0 ||
    sale.buyerPhone.length > 0 ||
    sale.buyerName.length > 0;
  const hasNotes = sale.notes.trim().length > 0;
  const hasRefunds = sale.refunds.length > 0;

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
        <Text style={styles.chromeTitle}>Door sale</Text>
        <View style={styles.chromeRightSlot} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 120 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero */}
        <View style={styles.hero}>
          {/* issue #3281 — no raw sale id here: hosts read the buyer, the
              time and the state. The screen title already says "Door sale". */}
          <Text style={styles.heroName} numberOfLines={1}>
            {buyerName}
          </Text>
          <Text style={styles.heroDate}>
            Recorded {formatAbsoluteDate(sale.recordedAt)}
          </Text>
          <View style={styles.heroPills}>
            <Pill variant={statusPillSpec.variant}>{statusPillSpec.label}</Pill>
            <Pill variant="info">Checked in</Pill>
          </View>
        </View>

        {/* TICKETS */}
        <Text style={styles.sectionLabel}>TICKETS</Text>
        <GlassCard variant="base" radius="md" padding={space[4]}>
          <View style={styles.ticketsList}>
            {expandedTickets.map((t, idx) => {
              const lineRefunded =
                sale.lines.find((l) => l.ticketTypeId === t.ticketName)
                  ?.refundedQuantity ?? 0;
              return (
                <View key={t.ticketId} style={styles.ticketRow}>
                  <View style={styles.ticketCol}>
                    <Text style={styles.ticketName} numberOfLines={1}>
                      {t.ticketName}
                    </Text>
                    <Text style={styles.ticketSub}>
                      {t.isFreeAtSale
                        ? "Free"
                        : formatCurrency(t.unitPriceGbpAtSale, sale.currency)}{" "}
                      · #{idx + 1}
                    </Text>
                  </View>
                  {/* Per-seat refund indicator stays simple — line-level refund
                      info shows in PAYMENT section below + REFUND HISTORY. */}
                  {lineRefunded > 0 ? (
                    <Pill variant="warn">Refund applied</Pill>
                  ) : null}
                </View>
              );
            })}
          </View>
        </GlassCard>

        {/* PAYMENT */}
        <Text style={styles.sectionLabel}>PAYMENT</Text>
        <GlassCard variant="base" radius="md" padding={space[4]}>
          <WordRow style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Payment method</Text>
            <Text style={styles.summaryValue}>{paymentMethodLabel}</Text>
          </WordRow>
          {cardLine !== null ? (
            <WordRow style={styles.summaryRow} testID="door-sale-card">
              <Text style={styles.summaryLabel}>Card</Text>
              <Text style={styles.summaryValue}>{cardLine}</Text>
            </WordRow>
          ) : null}
          {/* Issue #5022 — items, discounts, what the buyer paid and what went
              back, as the server has them. The two rows inside show only when
              those lines can't be read. */}
          <LazyHostOrderMoney
            kind="ticket"
            id={sale.id}
            version={`${sale.status}:${sale.refundedAmountGbp}`}
          >
          <WordRow style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Total</Text>
            <Text style={styles.summaryValue}>
              {formatCurrency(sale.totalGbpAtSale, sale.currency)}
            </Text>
          </WordRow>
          {sale.refundedAmountGbp > 0 ? (
            <WordRow style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Refunded</Text>
              <Text style={styles.summaryValueWarn}>
                −{formatCurrency(sale.refundedAmountGbp, sale.currency)}
              </Text>
            </WordRow>
          ) : null}
          </LazyHostOrderMoney>
          {money.minglaFee > 0 ? (
            <WordRow style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Mingla fee</Text>
              <Text style={styles.summaryValueWarn}>
                −{formatCurrency(money.minglaFee, sale.currency)}
              </Text>
            </WordRow>
          ) : null}
          <View style={styles.divider} />
          <WordRow style={styles.summaryRow}>
            <Text style={styles.summaryLabelStrong}>Net</Text>
            <Text style={styles.summaryValueStrong}>
              {money.net === null ? "Confirming" : formatCurrency(money.net, sale.currency)}
            </Text>
          </WordRow>
          {isCardSale ? (
            <Text style={styles.cardPayoutHint}>
              Card money is paid out with your online sales.
            </Text>
          ) : null}
        </GlassCard>

        {/* BUYER */}
        {hasBuyerDetails ? (
          <>
            <Text style={styles.sectionLabel}>BUYER</Text>
            <GlassCard variant="base" radius="md" padding={space[4]}>
              {sale.buyerName.length > 0 ? (
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Name</Text>
                  <Text style={styles.summaryValue} numberOfLines={1}>
                    {sale.buyerName}
                  </Text>
                </View>
              ) : null}
              {sale.buyerEmail.length > 0 ? (
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Email</Text>
                  <Text style={styles.summaryValue} numberOfLines={1}>
                    {sale.buyerEmail}
                  </Text>
                </View>
              ) : null}
              {sale.buyerPhone.length > 0 ? (
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Phone</Text>
                  <Text style={styles.summaryValue} numberOfLines={1}>
                    {sale.buyerPhone}
                  </Text>
                </View>
              ) : null}
            </GlassCard>
          </>
        ) : null}

        {/* NOTES */}
        {hasNotes ? (
          <>
            <Text style={styles.sectionLabel}>NOTES</Text>
            <GlassCard variant="base" radius="md" padding={space[4]}>
              <Text style={styles.notesText}>{sale.notes}</Text>
            </GlassCard>
          </>
        ) : null}

        {/* REFUND HISTORY */}
        {hasRefunds ? (
          <>
            <Text style={styles.sectionLabel}>REFUND HISTORY</Text>
            <GlassCard variant="base" radius="md" padding={space[4]}>
              {sale.refunds.map((r) => (
                <WordRow key={r.id} style={styles.refundRow}>
                  <View style={styles.refundCol}>
                    <RowText style={styles.refundAmount}>
                      −{formatCurrency(r.amountGbp, sale.currency)}
                    </RowText>
                    <RowText style={styles.refundTime}>
                      {formatRelativeTime(r.refundedAt)}
                    </RowText>
                  </View>
                  <Text style={styles.refundReason} numberOfLines={3}>
                    {r.reason}
                  </Text>
                </WordRow>
              ))}
            </GlassCard>
          </>
        ) : null}

        {/* Refund CTA */}
        {refundButtonVisible ? (
          <View style={styles.ctaWrap}>
            <Button
              label={isCardSale ? "Refund to card" : "Refund"}
              variant="ghost"
              size="md"
              fullWidth
              onPress={handleRefundOpen}
              accessibilityLabel={isCardSale ? "Refund to the guest's card" : "Refund door sale"}
              testID="door-sale-refund"
            />
          </View>
        ) : null}
      </ScrollView>

      {/* Refund sheet */}
      <LazyDoorRefundSheet
        visible={refundOpen}
        sale={sale}
        onClose={() => setRefundOpen(false)}
        onSuccess={handleRefundSuccess}
      />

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

// ---- Styles --------------------------------------------------------

const styles = StyleSheet.create({
  host: {
    flex: 1,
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
  emptyHost: {
    paddingTop: space[7],
  },
  emptyLoadingText: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
  },

  // Hero -------------------------------------------------------------
  hero: {
    alignItems: "center",
    paddingTop: space[4],
    paddingBottom: space[2],
  },
  heroName: {
    fontSize: 22,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.2,
    marginBottom: 4,
  },
  heroDate: {
    fontSize: 12,
    color: color.text3,
    marginBottom: space[2],
  },
  heroPills: {
    flexDirection: "row",
    gap: 6,
    flexWrap: "wrap",
    justifyContent: "center",
  },

  sectionLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginTop: space[2],
    marginBottom: space[1],
  },

  // Tickets ----------------------------------------------------------
  ticketsList: {
    gap: space[2],
  },
  ticketRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    paddingVertical: 4,
  },
  ticketCol: {
    flex: 1,
    minWidth: 0,
  },
  ticketName: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  ticketSub: {
    fontSize: 12,
    color: color.text3,
    marginTop: 2,
  },

  // Summary rows -----------------------------------------------------
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingVertical: 4,
  },
  summaryLabel: {
    fontSize: 13,
    color: color.text2,
  },
  summaryLabelStrong: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  summaryValue: {
    fontSize: 13,
    color: color.text1,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  summaryValueWarn: {
    fontSize: 13,
    color: color.text1,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  summaryValueStrong: {
    fontSize: 16,
    color: color.text1,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  divider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },

  // Notes ------------------------------------------------------------
  notesText: {
    fontSize: 13,
    lineHeight: 18,
    color: color.text1,
  },

  cardPayoutHint: {
    fontSize: 12,
    lineHeight: 17,
    color: color.text3,
    marginTop: space[1],
  },

  // Refund history --------------------------------------------------
  refundRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
    paddingVertical: space[1],
  },
  refundCol: {
    minWidth: 96,
  },
  refundAmount: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  refundTime: {
    fontSize: 11,
    color: color.text3,
    marginTop: 2,
  },
  refundReason: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: color.text1,
  },

  // CTA --------------------------------------------------------------
  ctaWrap: {
    marginTop: space[6],
    marginBottom: space[4],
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
