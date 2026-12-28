/**
 * RefundSheet — J-M3 (full refund) + J-M4 (partial refund).
 *
 * Two modes via `mode` prop:
 *
 *   "full"     — single Refund-total line + reason input + Send refund.
 *   "partial"  — line-item picker (one row per OrderLineRecord with
 *                checkbox + qty stepper); computed total updates live.
 *
 * Both modes require a 10..200 char trimmed reason (D-9c-9 — symmetry
 * with I-20 edit reason capture).
 *
 * Confirm onPress: 1.2s simulated processing → useOrderStore.recordRefund
 * → toast on parent.
 *
 * NO Stripe-fee-retained line in stub mode (Const #9; D-9c-4 — would
 * fabricate fee data). Wires when B-cycle adds real Stripe.
 *
 * Per Cycle 9c spec §3.4.3.
 *
 * issue #3284 [refund terms] — when the offering has published refund terms, a
 * caption under the summary says what those terms give THIS order as of today
 * (the server's tier rule, the order's earliest day). Display only: the lines and
 * amount sent to `refund-order` are exactly what they were before.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper. Per SPEC §7.F.
import { ScrollView } from "../../wrappers/SmartScrollView";

import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../constants/designSystem";
import type { OrderRecord } from "../../store/orderStore";
// ORCH-0787: replaced useOrderStore.recordRefund (Zustand-only client-side stub) with the
// real refund-order edge function via useRefundOrder mutation. Event-edit-log + parent
// notification rollup side effects are removed in v1 (owned by ORCH-0782 if it needs them).
import { useRefundOrder } from "../../hooks/useEventOrders";
import { currencyCodeOrNull, formatCurrency } from "../../utils/currency";
import type { RefundPolicy } from "../../services/refundPolicyService";
import {
  computeRefundPolicySuggestion,
  type RefundPrefillOfferingType,
} from "../../utils/refundPolicyPrefill";
import { randomId } from "../../utils/randomId";
import { useRefundPreview } from "../../hooks/useRefundPreview";
import { useRefundFreePreview } from "../../hooks/useRefundFreePreview";
import { refundFreeRows } from "../../services/eventFreeTicketsDisplay";
import { canSubmitRefundPreview } from "../discounts/refundDiscountContract";
import {
  refundReasonHelper,
  refundReasonSendGate,
} from "../../utils/refundReason";

import { LazyHostOrderMoney } from "../money/LazyOrderMoney";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";

import { useCurrentBrandRole } from "../../hooks/useCurrentBrandRole";
import { canPerformAction, gateCaptionFor } from "../../utils/permissionGates";

const REASON_MIN = 10;
const REASON_MAX = 200;

export type RefundMode = "full" | "partial";

/** issue #3284 — the offering's refund terms and the start this order counts from. */
export interface RefundSheetRefundTerms {
  /** events.refund_policy; null = no terms; undefined = unknown (no caption). */
  policy: RefundPolicy | null | undefined;
  offeringType: RefundPrefillOfferingType;
  /** The earliest start among the order's own days (or the first occurrence). */
  startsAt: string | null;
}

export interface RefundSheetProps {
  visible: boolean;
  mode: RefundMode;
  order: OrderRecord;
  onClose: () => void;
  onSuccess: (amountGbp: number) => void;
  /** issue #3284 — omit (or no terms) and the sheet renders exactly as before. */
  refundTerms?: RefundSheetRefundTerms;
  /** Stored ledger amounts used only to explain a post-payout recovery. */
  payoutImpact?: {
    grossCents: number;
    hostNetCents: number;
    currency: string;
  };
}

interface PartialLineState {
  /**
   * #4830 — the order line this pick is for (order_line_item_id; the ticket
   * type only on pre-#0787 local records). An order can hold a paid and a
   * free line of the same ticket type, so the ticket type is not a key.
   */
  lineKey: string;
  /** Selected quantity to refund (0..maxRefundable). */
  selectedQty: number;
}

/** #4830 — one key per order line (paid and free lines share a ticket type). */
const refundLineKey = (line: OrderRecord["lines"][number]): string =>
  line.orderLineItemId ?? line.ticketTypeId;
/** #4830 — a free line from a Buy X, get Y offer (server-linked to its paid line). */
const isFreeOfferLine = (line: OrderRecord["lines"][number]): boolean =>
  (line.freeWithOrderLineItemId ?? null) !== null;

export const RefundSheet: React.FC<RefundSheetProps> = ({
  visible,
  mode,
  order,
  onClose,
  onSuccess,
  refundTerms,
  payoutImpact,
}) => {
  // ORCH-0787: useRefundOrder is the server-truth mutation. Replaces the stub
  // useOrderStore.recordRefund (which only wrote to Zustand).
  const refundMutation = useRefundOrder(order.eventId);
  const [reason, setReason] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [partialLines, setPartialLines] = useState<PartialLineState[]>([]);
  // ORCH-0787: idempotency key regenerated on each sheet-open. Retries within the same
  // sheet share the key so Stripe and the RPC dedupe correctly.
  const idempotencyKeyRef = useRef<string>("");
  // #4271: tapping Send with a short reason explains it and focuses the box.
  const reasonInputRef = useRef<TextInput>(null);
  const [reasonErrorShown, setReasonErrorShown] = useState<boolean>(false);

  // Reset state on visible flip → true (defensive)
  useEffect(() => {
    if (visible) {
      setReason("");
      setErrorMessage(null);
      setReasonErrorShown(false);
      setPartialLines(
        order.lines.map((l) => ({
          lineKey: refundLineKey(l),
          selectedQty: 0,
        })),
      );
      // Fresh idempotency key per sheet-open.
      idempotencyKeyRef.current = randomId();
    }
  }, [visible, order.lines]);

  const submitting = refundMutation.isPending;
  const moneyCurrency = currencyCodeOrNull(order.currency);

  // issue #3284 — what the published terms give this order "as of today", fixed
  // when the sheet opens (the window is measured from now, not from the buyer's
  // request, which is not recorded). Null → no caption.
  const refundSuggestion = useMemo(() => {
    if (!visible || refundTerms === undefined) return null;
    const paidCents =
      order.totalCents ?? Math.round(order.totalGbpAtPurchase * 100);
    const refundedCents =
      order.refundedAmountCents ?? Math.round(order.refundedAmountGbp * 100);
    return computeRefundPolicySuggestion({
      policy: refundTerms.policy,
      offeringType: refundTerms.offeringType,
      startsAt: refundTerms.startsAt,
      paidCents,
      remainingCents: paidCents - refundedCents,
      currency: moneyCurrency,
      now: new Date(),
    });
  }, [
    visible,
    refundTerms,
    order.totalCents,
    order.totalGbpAtPurchase,
    order.refundedAmountCents,
    order.refundedAmountGbp,
    moneyCurrency,
  ]);

  // Available lines for partial refund (only those with remaining qty)
  // #4830 — a free line is never picked or sent (the server refuses it with
  // free_line_not_refundable); its tickets follow what the buyer keeps.
  const refundableLines = useMemo(
    () =>
      order.lines.filter(
        (l) => l.quantity - l.refundedQuantity > 0 && !isFreeOfferLine(l),
      ),
    [order.lines],
  );
  const freeLines = useMemo(
    () => order.lines.filter((l) => isFreeOfferLine(l)),
    [order.lines],
  );

  const previewLines = useMemo(
    () =>
      mode === "full"
        ? order.lines
            .filter(
              (line) =>
                line.quantity - line.refundedQuantity > 0 && !isFreeOfferLine(line),
            )
            .map((line) => ({
              orderLineItemId: line.orderLineItemId ?? "",
              quantity: line.quantity - line.refundedQuantity,
            }))
        : partialLines
            .filter((line) => line.selectedQty > 0)
            .map((line) => ({
              orderLineItemId:
                order.lines.find(
                  (candidate) => refundLineKey(candidate) === line.lineKey,
                )?.orderLineItemId ?? "",
              quantity: line.selectedQty,
            })),
    [mode, order.lines, partialLines],
  );
  const previewQuery = useRefundPreview(
    visible ? order.id : null,
    previewLines,
  );
  // #4830 — Kept / Cancelled per free line comes from the server's own D-2
  // plan (issue_4830_refund_free_preview), never worked out here.
  const freePreviewQuery = useRefundFreePreview(
    visible ? order.id : null,
    previewLines,
    freeLines.length > 0,
  );
  const freeLineRows = (line: OrderRecord["lines"][number]): React.ReactElement => {
    const outcome = (freePreviewQuery.data ?? []).find(
      (row) => row.orderLineItemId === line.orderLineItemId,
    );
    const checking =
      freePreviewQuery.isPending || freePreviewQuery.isFetching || freePreviewQuery.isDebouncing;
    if (outcome === undefined || checking) {
      return (
        <WordRow key={refundLineKey(line)} style={styles.lineRow} testID="issue-4830-refund-free-line">
          <View style={styles.lineCol}>
            <RowText style={styles.lineName} numberOfLines={1}>
              {`Free × ${line.quantity}`}
            </RowText>
          </View>
          <Text style={styles.freeOutcome}>
            {freePreviewQuery.isError ? "—" : "Checking…"}
          </Text>
        </WordRow>
      );
    }
    return (
      <React.Fragment key={refundLineKey(line)}>
        {refundFreeRows(outcome).map((row) => (
          <WordRow
            key={`${refundLineKey(line)}-${row.outcome}`}
            style={styles.lineRow}
            testID={`issue-4830-refund-free-${row.outcome}`}
          >
            <View style={styles.lineCol}>
              <RowText style={styles.lineName} numberOfLines={1}>
                {`Free × ${row.quantity}`}
              </RowText>
              {row.outcome === "cancelled" ? (
                <RowText style={styles.lineSubline}>
                  Cancelled with the paid tickets, not refundable.
                </RowText>
              ) : row.outcome === "scanned" ? (
                <RowText style={styles.lineSubline}>Already scanned, so it’s kept.</RowText>
              ) : null}
            </View>
            <Text
              style={[
                styles.freeOutcome,
                row.outcome === "cancelled" && styles.freeOutcomeCancelled,
              ]}
            >
              {row.outcome === "cancelled" ? "Cancelled" : "Kept"}
            </Text>
          </WordRow>
        ))}
      </React.Fragment>
    );
  };
  const previewAmountCents =
    previewQuery.data === undefined
      ? 0
      : mode === "full"
        ? previewQuery.data.remainingCents
        : previewQuery.data.amountCents;
  const refundAmount = previewAmountCents / 100;
  const payoutRecoveryCents =
    payoutImpact === undefined || payoutImpact.grossCents <= 0
      ? null
      : Math.min(
          payoutImpact.hostNetCents,
          Math.round(
            (previewAmountCents * payoutImpact.hostNetCents) /
              payoutImpact.grossCents,
          ),
        );

  const trimmedLen = reason.trim().length;
  const reasonValid = trimmedLen >= REASON_MIN && trimmedLen <= REASON_MAX;

  const partialHasSelection = mode === "partial" && previewLines.length > 0;
  const fullHasAmount = mode === "full" && previewLines.length > 0;

  // Cycle 13a J-T6 G3: Confirm CTA gated on REFUND_ORDER (finance_manager+).
  // Hooks run on every render before any early-return shell (ORCH-0710).
  const { rank: currentRank } = useCurrentBrandRole(order.brandId);
  const canRefund = canPerformAction(currentRank, "REFUND_ORDER");

  const canSubmit = canSubmitRefundPreview({
    submitting,
    reasonValid,
    canRefund,
    hasCurrency: moneyCurrency !== null,
    previewPending: previewQuery.isPending,
    previewFetching: previewQuery.isFetching,
    previewDebouncing: previewQuery.isDebouncing,
    previewError: previewQuery.isError,
    previewLoaded: previewQuery.data !== undefined,
    withinRemaining: previewQuery.data?.withinRemaining === true,
    previewAmountCents,
    hasSelection: mode === "full" ? fullHasAmount : partialHasSelection,
  });
  const readyApartFromReason = canSubmitRefundPreview({
    submitting,
    reasonValid: true,
    canRefund,
    hasCurrency: moneyCurrency !== null,
    previewPending: previewQuery.isPending,
    previewFetching: previewQuery.isFetching,
    previewDebouncing: previewQuery.isDebouncing,
    previewError: previewQuery.isError,
    previewLoaded: previewQuery.data !== undefined,
    withinRemaining: previewQuery.data?.withinRemaining === true,
    previewAmountCents,
    hasSelection: mode === "full" ? fullHasAmount : partialHasSelection,
  });
  const sendGate = refundReasonSendGate({
    trimmedLength: trimmedLen,
    minLength: REASON_MIN,
    maxLength: REASON_MAX,
    otherwiseReady: readyApartFromReason,
  });
  const showReasonError = reasonErrorShown && trimmedLen < REASON_MIN;
  const reasonHelper = refundReasonHelper({
    trimmedLength: trimmedLen,
    length: reason.length,
    minLength: REASON_MIN,
    maxLength: REASON_MAX,
    pressedShort: showReasonError,
  });

  const handleStepperChange = useCallback(
    (lineKey: string, delta: number, max: number): void => {
      setPartialLines((prev) =>
        prev.map((p) =>
          p.lineKey === lineKey
            ? {
                ...p,
                selectedQty: Math.max(0, Math.min(max, p.selectedQty + delta)),
              }
            : p,
        ),
      );
    },
    [],
  );

  const handleConfirm = useCallback(async (): Promise<void> => {
    if (sendGate.onPress === "show_reason_error") {
      setReasonErrorShown(true);
      reasonInputRef.current?.focus();
      return;
    }
    if (!canSubmit) return;
    setErrorMessage(null);

    // ORCH-0787: build refund-order edge function payload using order_line_items.id
    // (the server-side UUID). For full refunds, refund remaining qty on every line.
    const lines = previewLines.map((line) => ({
      ...line,
      amountCents:
        previewQuery.data?.lines.find(
          (priced) => priced.orderLineItemId === line.orderLineItemId,
        )?.amountCents ?? 0,
    }));

    // Defensive: if any line is missing orderLineItemId, the order pre-dates the
    // ORCH-0787 migration. Surface a clear error instead of calling the edge fn.
    if (lines.some((l) => !l.orderLineItemId)) {
      setErrorMessage(
        "This order can't be refunded in the app. It may pre-date the refund system. Email support@usemingla.com and we'll help you refund it.",
      );
      return;
    }

    const trimmedReason = reason.trim();
    try {
      const result = await refundMutation.mutateAsync({
        orderId: order.id,
        lines,
        reason: trimmedReason,
        idempotencyKey: idempotencyKeyRef.current,
      });
      // Success path: React Query invalidates event-orders queries automatically.
      // No Zustand write. No event-edit-log fire (server audit row already written).
      onSuccess(result.amountCents / 100);
      return;
    } catch (err) {
      // issue #4271 — the server committed this refund 'failed' (nothing was
      // refunded). Its key is spent, so the next Send starts a new refund.
      if ((err as { code?: unknown } | null)?.code === "refund_failed") {
        idempotencyKeyRef.current = randomId();
      }
      const message = err instanceof Error ? err.message : String(err);
      setErrorMessage(message);
      return;
    }
  }, [
    canSubmit,
    sendGate.onPress,
    mode,
    order,
    previewLines,
    previewQuery.data,
    refundMutation,
    reason,
    onSuccess,
  ]);

  const handleClose = useCallback((): void => {
    if (submitting) return;
    onClose();
  }, [submitting, onClose]);

  const title =
    mode === "full"
      ? previewQuery.isPending ||
        previewQuery.isFetching ||
        previewQuery.isDebouncing
        ? "Checking refund…"
        : `Refund ${moneyCurrency === null ? "—" : formatCurrency(refundAmount, moneyCurrency)}?`
      : `Refund partial`;

  return (
    <Sheet visible={visible} onClose={handleClose} snapPoint="full">
      <View style={styles.body}>
        <Text style={styles.title}>{title}</Text>
        <Text
          style={[
            styles.subhead,
            payoutRecoveryCents === null
              ? styles.subheadWithoutPayoutImpact
              : null,
          ]}
        >
          Buyer will see refund on their card in 3–5 business days.
        </Text>
        {payoutRecoveryCents !== null && payoutImpact !== undefined ? (
          <Text style={styles.payoutImpact} testID="refund-sheet-payout-impact">
            If it already paid out, we take{" "}
            {formatCurrency(payoutRecoveryCents, payoutImpact.currency, true)}{" "}
            from your next payout and show it as a line there.
          </Text>
        ) : null}

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          {/* #5022 — what this buyer paid and why, before choosing a refund. */}
          <View style={styles.paidLines}>
            <LazyHostOrderMoney
              kind="ticket"
              id={order.id}
              version={`${order.status}:${order.refundedAmountGbp}`}
            />
          </View>
          {mode === "full" ? (
            <View style={styles.summaryCard}>
              <WordRow style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Refund total</Text>
                <Text style={styles.summaryValueBold}>
                  {moneyCurrency === null
                    ? "—"
                    : formatCurrency(refundAmount, moneyCurrency)}
                </Text>
              </WordRow>
              {freeLines.map(freeLineRows)}
            </View>
          ) : (
            <View style={styles.summaryCard}>
              <Text style={styles.partialHelper}>
                Pick which tickets to refund. Total updates as you select.
              </Text>
              {refundableLines.map((line) => {
                const partialState = partialLines.find(
                  (p) => p.lineKey === refundLineKey(line),
                ) ?? { lineKey: refundLineKey(line), selectedQty: 0 };
                const maxRefundable = line.quantity - line.refundedQuantity;
                return (
                  <WordRow key={refundLineKey(line)} style={styles.lineRow}>
                    <View style={styles.lineCol}>
                      <RowText style={styles.lineName} numberOfLines={1}>
                        {line.ticketNameAtPurchase}
                      </RowText>
                      <RowText style={styles.lineSubline}>
                        {maxRefundable} remaining · Paid{" "}
                        {moneyCurrency === null
                          ? "—"
                          : formatCurrency(
                              line.unitPriceGbpAtPurchase,
                              moneyCurrency,
                            )}{" "}
                        each
                        {moneyCurrency !== null &&
                        line.listUnitPriceGbpAtPurchase !== undefined &&
                        line.listUnitPriceGbpAtPurchase >
                          line.unitPriceGbpAtPurchase
                          ? ` (was ${formatCurrency(line.listUnitPriceGbpAtPurchase, moneyCurrency)})`
                          : ""}
                      </RowText>
                    </View>
                    <View style={styles.stepper}>
                      <Pressable
                        onPress={() =>
                          handleStepperChange(
                            refundLineKey(line),
                            -1,
                            maxRefundable,
                          )
                        }
                        disabled={partialState.selectedQty === 0}
                        accessibilityRole="button"
                        accessibilityLabel="Decrease refund quantity"
                        style={[
                          styles.stepperBtn,
                          partialState.selectedQty === 0 &&
                            styles.stepperBtnDisabled,
                        ]}
                      >
                        <Text style={styles.stepperBtnText}>−</Text>
                      </Pressable>
                      <Text style={styles.stepperValue}>
                        {partialState.selectedQty}
                      </Text>
                      <Pressable
                        onPress={() =>
                          handleStepperChange(
                            refundLineKey(line),
                            1,
                            maxRefundable,
                          )
                        }
                        disabled={partialState.selectedQty >= maxRefundable}
                        accessibilityRole="button"
                        accessibilityLabel="Increase refund quantity"
                        style={[
                          styles.stepperBtn,
                          partialState.selectedQty >= maxRefundable &&
                            styles.stepperBtnDisabled,
                        ]}
                      >
                        <Text style={styles.stepperBtnText}>+</Text>
                      </Pressable>
                    </View>
                  </WordRow>
                );
              })}
              {/* #4830 — free lines are listed, never picked. Which free
                  tickets a partial refund cancels is the server's (D-2):
                  never a scanned one. */}
              {freeLines.map(freeLineRows)}
              <View style={styles.summaryDivider} />
              <WordRow style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Refund total</Text>
                <Text style={styles.summaryValueBold}>
                  {previewQuery.isPending ||
                  previewQuery.isFetching ||
                  previewQuery.isDebouncing
                    ? "Checking…"
                    : moneyCurrency === null
                      ? "—"
                      : formatCurrency(refundAmount, moneyCurrency)}
                </Text>
              </WordRow>
            </View>
          )}

          {refundSuggestion !== null ? (
            <Text
              style={styles.refundPolicyCaption}
              testID="refund-sheet-policy-caption"
            >
              {refundSuggestion.caption}
            </Text>
          ) : null}

          {/* Required reason input */}
          <View style={styles.reasonSection}>
            <Text style={styles.reasonLabel}>
              Why are you issuing this refund?{" "}
              <Text style={styles.required}>*</Text>
            </Text>
            <View
              style={[
                styles.reasonInputWrap,
                (trimmedLen > 0 || showReasonError) &&
                  !reasonValid &&
                  styles.reasonInputError,
              ]}
            >
              <TextInput
                ref={reasonInputRef}
                value={reason}
                onChangeText={setReason}
                placeholder="e.g. Buyer requested refund; tier oversold; venue change"
                placeholderTextColor={color.text4}
                multiline
                numberOfLines={4}
                maxLength={REASON_MAX}
                style={styles.reasonInput}
                editable={!submitting}
                // Same words as the door refund box: a screen reader hears it is required.
                accessibilityLabel={`Refund reason, required, at least ${REASON_MIN} characters`}
              />
            </View>
            {/* #4271 door polish: one helper line, the same pattern as door refunds. */}
            <View style={styles.reasonMetaRow}>
              <Text
                style={[
                  styles.reasonHelper,
                  reasonHelper.tone === "error" && styles.reasonHelperError,
                ]}
                accessibilityRole={reasonHelper.tone === "error" ? "alert" : undefined}
                testID={reasonHelper.tone === "error" ? "refund-reason-too-short" : "refund-reason-helper"}
              >
                {reasonHelper.text}
              </Text>
              {reasonHelper.counter !== null ? (
                <Text style={styles.reasonCount}>{reasonHelper.counter}</Text>
              ) : null}
            </View>
          </View>

          {/* Notification footer note (destructive — banner + email + SMS always) */}
          <View style={styles.footerNote}>
            <Icon name="flag" size={14} color={color.accent} />
            <Text style={styles.footerCopy}>
              Refunds notify the buyer by email and SMS. Your reason will be
              included in the message.
            </Text>
          </View>
        </ScrollView>

        {/* Sticky bottom CTAs */}
        <View style={styles.actions}>
          {previewQuery.isError ? (
            <View style={styles.previewError}>
              <Text style={styles.errorCaption}>
                Couldn&apos;t price this refund — try again
              </Text>
              <Button
                label="Try again"
                variant="secondary"
                size="sm"
                onPress={() => void previewQuery.refetch()}
              />
            </View>
          ) : null}
          {errorMessage !== null ? (
            <Text style={styles.errorCaption} accessibilityRole="text">
              {errorMessage}
            </Text>
          ) : null}
          <Button
            label={
              mode === "full"
                ? "Send refund"
                : `Refund ${moneyCurrency === null ? "—" : formatCurrency(refundAmount, moneyCurrency)}`
            }
            onPress={handleConfirm}
            variant="destructive"
            size="lg"
            fullWidth
            loading={
              submitting || previewQuery.isFetching || previewQuery.isDebouncing
            }
            disabled={!sendGate.enabled}
            accessibilityLabel="Send refund"
          />
          {!canRefund ? (
            <Text style={styles.gateCaption}>
              {gateCaptionFor("REFUND_ORDER")}
            </Text>
          ) : null}
          <View style={styles.actionSpacer} />
          <Button
            label="Cancel"
            onPress={handleClose}
            variant="ghost"
            size="md"
            fullWidth
            disabled={submitting}
            accessibilityLabel="Cancel refund"
          />
        </View>
      </View>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  paidLines: { marginBottom: space[4] },
  body: {
    paddingHorizontal: space[6],
    paddingTop: space[4],
    paddingBottom: space[7],
    flex: 1,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.2,
    marginBottom: space[1],
  },
  subhead: {
    fontSize: 14,
    color: color.text2,
    lineHeight: 20,
    marginBottom: space[2],
  },
  subheadWithoutPayoutImpact: {
    marginBottom: space[6],
  },
  payoutImpact: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    marginBottom: space[6],
  },
  previewError: {
    gap: space[1],
    marginBottom: space[2],
  },
  scroll: {
    flex: 1,
    marginBottom: space[4],
  },
  scrollContent: {
    paddingBottom: space[2],
  },
  summaryCard: {
    padding: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    marginBottom: space[4],
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingVertical: 4,
  },
  summaryLabel: {
    fontSize: 14,
    color: color.text2,
  },
  summaryValueBold: {
    fontSize: 18,
    color: color.text1,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  summaryDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  // issue #3284 — the refund-terms caption (design §4.9: caption / tertiary). The
  // card above keeps its own bottom margin, so the caption pulls up under it.
  refundPolicyCaption: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
    marginTop: -space[2],
    marginBottom: space[4],
    paddingHorizontal: space[1],
  },
  partialHelper: {
    fontSize: 13,
    color: color.text2,
    lineHeight: 18,
    marginBottom: space[2],
  },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[2],
    gap: space[2],
  },
  lineCol: {
    flex: 1,
    minWidth: 0,
  },
  lineName: {
    fontSize: 14,
    fontWeight: "500",
    color: color.text1,
  },
  lineSubline: {
    fontSize: 12,
    color: color.text3,
    marginTop: 2,
  },
  freeOutcome: {
    fontSize: 15,
    fontWeight: "700",
    color: color.text2,
  },
  freeOutcomeCancelled: {
    color: color.errorText,
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  stepperBtnDisabled: {
    opacity: 0.4,
  },
  stepperBtnText: {
    fontSize: 18,
    fontWeight: "600",
    color: color.text1,
  },
  stepperValue: {
    fontSize: 16,
    fontWeight: "600",
    color: color.text1,
    minWidth: 24,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  reasonSection: {
    marginBottom: space[4],
  },
  reasonLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
    marginBottom: space[1],
  },
  required: {
    color: color.accent,
  },
  reasonInputWrap: {
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    minHeight: 100,
  },
  reasonInputError: {
    borderColor: color.danger,
  },
  reasonInput: {
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    minHeight: 80,
    textAlignVertical: "top",
    ...(Platform.OS === "web"
      ? ({ outlineWidth: 0 } as Record<string, number>)
      : null),
  },
  reasonMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: space[2],
    marginTop: 6,
  },
  reasonHelper: {
    flex: 1,
    minHeight: 16,
    fontSize: 12,
    lineHeight: 16,
    color: color.text3,
  },
  reasonHelperError: {
    color: color.errorText,
  },
  reasonCount: {
    fontSize: 11,
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },
  footerNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
    padding: space[2] + 2,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.accentLine,
    backgroundColor: color.accentLine,
  },
  footerCopy: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    color: color.text2,
  },
  actions: {
    marginTop: space[2],
  },
  actionSpacer: {
    height: space[2],
  },
  gateCaption: {
    fontSize: 12,
    color: color.text3,
    marginTop: 6,
    textAlign: "center",
  },
  errorCaption: {
    fontSize: 13,
    color: color.danger,
    marginBottom: space[2],
    textAlign: "center",
    lineHeight: 18,
  },
});

export default RefundSheet;
