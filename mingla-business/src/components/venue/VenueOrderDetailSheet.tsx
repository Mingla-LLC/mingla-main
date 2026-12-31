/**
 * Issue #1791 (#1767 Phase 3) — order detail + the ack state machine's buttons.
 *
 * Shows the ticket the kitchen actually needs (destination, every line with its
 * modifiers and notes, the money) and the LEGAL lifecycle actions computed from
 * the status via `legalActionsFor` — the client mirror of
 * `pg_venue_order_transition_is_legal`. The server re-enforces legality; this
 * only hides buttons that would bounce.
 *
 * TWO THINGS THIS SHEET DELIBERATELY DOES NOT DO:
 *  1. It does not acknowledge on open. "Got it" is a TAP, and the user id
 *     recorded against it comes from the JWT server-side. Acknowledging on
 *     render would be unverifiable — a sheet left open on a bar counter would
 *     "see" every ticket. (I-PROPOSED-1767-ACK-IS-A-HUMAN-TAP)
 *  2. It does not decline a refund without a reason. The guest reads that
 *     reason; "no" on its own is what makes someone feel robbed.
 */

import React, { useCallback, useContext, useRef } from "react";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { formatCurrency } from "../../utils/currency";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { ScrollRevealContext, SheetScrollLayout } from "../ui/SheetScrollLayout";
import { Words } from "../ui/Words";
import { OrderSoldOutSection } from "./stock/OrderSoldOutSection";
import { RefundStatus } from "./till/RefundStatus";
import { REFUND_COPY } from "./till/refundCopy";
import { refundView } from "./till/tillRefundModel";
import { useStateFor } from "./useStateFor";
import {
  VENUE_ORDER_ACTION_LABEL,
  VENUE_ORDER_DESTRUCTIVE_ACTIONS,
  VENUE_ORDER_STATUS_PRESENTATION,
  escalationNotice,
  hasFailedRefund,
  hasOpenRefundRequest,
  isPastNew,
  legalActionsFor,
  venueOrderDestinationLabel,
  type VenueOrder,
  type VenueOrderAction,
} from "./venueOrderViews";

const DECLINE_MIN_CHARS = 3;

export interface VenueOrderDetailSheetProps {
  visible: boolean;
  onClose: () => void;
  order: VenueOrder | null;
  venueName: string | null;
  /** Advance the order (maps to a guarded server transition). */
  onAction: (order: VenueOrder, action: VenueOrderAction) => void;
  /** Approve-or-explain on a guest refund request. */
  onRefundDecision: (
    order: VenueOrder,
    decision: "approved" | "declined",
    note: string | null,
  ) => void;
  /** True while a mutation is in flight — disables every control. */
  acting: boolean;
  /** Why the last change to THIS order was refused, in words to show. */
  actionError?: string | null;
  /** Issue #5022: opens the Till, when that is where this refusal is sorted out. */
  onOpenTill?: () => void;
  /** event_manager+ gates the money actions; ack is any brand member (OQ-4). */
  canDecideMoney: boolean;
  /** #5022: may work the queue; false for someone here only to sort out a refund. */
  canWorkQueue?: boolean;
  /** #5022: sends a refund that didn't go through again. Given only to someone who may refund here. */
  onRefundRetry?: (order: VenueOrder) => void;
  retryingRefund?: boolean;
  /** #5022: what "Try the card again" just sent for this order. */
  refundSentMinor?: number | null;
  testID?: string;
}

export function VenueOrderDetailSheet({
  visible,
  onClose,
  order,
  venueName,
  onAction,
  onRefundDecision,
  acting,
  actionError = null,
  onOpenTill,
  canDecideMoney,
  canWorkQueue = true,
  onRefundRetry,
  retryingRefund = false,
  refundSentMinor = null,
  testID,
}: VenueOrderDetailSheetProps): React.ReactElement | null {
  // #5022: this sheet stays mounted while the order in it changes. What was armed
  // or typed for one order is never there for the next, or after closing.
  const openId = visible ? order?.id ?? null : null;
  const [armedAction, setArmedAction] = useStateFor<VenueOrderAction | null>(openId, null);
  const [declineNote, setDeclineNote] = useStateFor<string>(openId, "");
  const largeText = useWindowDimensions().fontScale > 1.3;

  const handlePress = useCallback(
    (action: VenueOrderAction): void => {
      if (order === null) return;
      if (
        VENUE_ORDER_DESTRUCTIVE_ACTIONS.includes(action) &&
        armedAction !== action
      ) {
        // First tap on a destructive action arms the confirm (Design IA §4.4).
        setArmedAction(action);
        return;
      }
      setArmedAction(null);
      onAction(order, action);
    },
    [order, armedAction, setArmedAction, onAction],
  );

  if (order === null) return null;

  const presentation = VENUE_ORDER_STATUS_PRESENTATION[order.fulfillmentStatus];
  const destination = venueOrderDestinationLabel(order);
  const notice = escalationNotice(order);
  // #5022: nothing that sends money until the provider says what became of the last refund.
  const checking = order.refundChecking ?? null;
  const refundOpen = hasOpenRefundRequest(order) && checking === null;
  const failedMinor = hasFailedRefund(order) ? order.refundFailedMinor ?? null : null;
  const refundMinor = failedMinor ?? refundSentMinor ?? (checking === null ? null : 0);
  const refund = refundMinor === null ? null : refundView(
    {
      refundStatus: failedMinor === null ? "sent" : "failed",
      refundStatusMinor: refundMinor,
      refundedMinor: 0,
      refundCanSort: onRefundRetry !== undefined,
      refundCanRetry: order.refundTooSmallForCard !== true && order.refundCardClosed !== true,
      refundChecking: checking,
    },
    (minor) => formatCurrency(minor, order.currency, true),
  );
  if (refund?.canSort === true && !refund.canRetry) refund.body = `${refund.body} ${order.refundCardClosed === true ? REFUND_COPY.cardClosed : REFUND_COPY.tooSmall}`;
  const allActions = canWorkQueue ? legalActionsFor(order.fulfillmentStatus) : [];
  // Cancelling a paid order is the front half of a refund — event_manager+.
  const actions = canDecideMoney && checking === null
    ? allActions
    : allActions.filter((a) => a !== "cancel");
  // An action that stops being offered is disarmed, so it can't come back armed.
  if (armedAction !== null && !actions.includes(armedAction)) setArmedAction(null);
  const safe = actions.filter(
    (a) => !VENUE_ORDER_DESTRUCTIVE_ACTIONS.includes(a),
  );
  const destructive = actions.filter((a) =>
    VENUE_ORDER_DESTRUCTIVE_ACTIONS.includes(a)
  );
  const hasFoot = actions.length > 0 || actionError !== null;
  const declineReady = declineNote.trim().length >= DECLINE_MIN_CHARS;

  const controls = (
    <>
      {safe.length > 0 ? (
        <View style={styles.actionRow}>
          {safe.map((a) => (
            <ActionButton
              key={a}
              action={a}
              armed={false}
              onPress={handlePress}
              disabled={acting}
            />
          ))}
        </View>
      ) : null}
      {destructive.length > 0 ? (
        <View style={styles.actionRow}>
          {destructive.map((a) => (
            <ActionButton
              key={a}
              action={a}
              armed={armedAction === a}
              onPress={handlePress}
              disabled={acting}
            />
          ))}
        </View>
      ) : null}
    </>
  );
  const refusal = (
    <>
      {actionError !== null ? (
        <Words
          style={styles.escalation}
          accessibilityLiveRegion="polite"
          testID="venue-order-detail-error"
        >
          {actionError}
        </Words>
      ) : null}
      {actionError !== null && onOpenTill !== undefined ? (
        <Button
          label="Open the Till"
          onPress={onOpenTill}
          variant="primary"
          size="md"
          fullWidth
          wrapLabel
          testID="venue-order-detail-open-till"
        />
      ) : null}
    </>
  );
  const foot = !hasFoot ? null : largeText ? (
    <View style={styles.foot}>
      {actionError !== null ? <ComesIntoView key={actionError}>{refusal}</ComesIntoView> : null}
      {controls}
    </View>
  ) : (
    <View style={styles.foot}>
      {controls}
      {refusal}
    </View>
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint={0.85}
      testID={testID ?? "venue-order-detail-sheet"}
    >
      {/* #5022: the sheet scrolls with its buttons pinned under it, so a refund's
          words never push them out of reach. Large text would leave no room to
          scroll above them, so there they come last inside the scroll. */}
      <SheetScrollLayout keyboardAware footer={largeText ? null : foot}>
      <View style={[styles.body, hasFoot ? styles.bodyAboveFoot : null]}>
        <Text style={styles.destination}>{destination}</Text>
        {venueName !== null ? (
          <Text style={styles.venue}>{venueName}</Text>
        ) : null}
        {isPastNew(order) ? null : (
          <View style={styles.statusRow}>
            <Text style={styles.statusLabel}>Status:</Text>
            <Text style={styles.statusValue}>{presentation.label}</Text>
            {order.acknowledgedAt !== null ? (
              <Text style={styles.statusMeta}>
                · picked up by a member of your team
              </Text>
            ) : null}
          </View>
        )}

        {notice !== null ? (
          <Text style={styles.escalation} testID="venue-order-detail-escalation">
            {notice}
          </Text>
        ) : null}

        {refund !== null ? (
          <RefundStatus paymentId={order.id} view={refund} busy={acting} retrying={retryingRefund}
            onRetry={() => onRefundRetry?.(order)} />
        ) : null}

        <View style={styles.lines}>
          {order.lines.map((line) => (
            <View key={line.id} style={styles.line}>
              <Text style={styles.lineQty}>{line.quantity}×</Text>
              <View style={styles.lineText}>
                <Text style={styles.lineName}>{line.itemName}</Text>
                {line.modifiers.length > 0 ? (
                  <Text style={styles.lineMods}>
                    {line.modifiers.join(" · ")}
                  </Text>
                ) : null}
                {line.notes !== null && line.notes.length > 0 ? (
                  <Text style={styles.lineNote}>“{line.notes}”</Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>

        <View style={styles.moneyRow}>
          <Text style={styles.moneyLabel}>Total</Text>
          <Text style={styles.moneyValue}>
            {formatCurrency(order.totalCents, order.currency, true)}
          </Text>
        </View>
        {order.tipCents > 0 ? (
          <View style={styles.moneyRow}>
            {/* Tips are shown APART from the sale, everywhere. Mingla takes no
                cut of one, and it never enters a revenue number. */}
            <Text style={styles.moneyLabel}>Tip (included, yours)</Text>
            <Text style={styles.moneyValue}>
              {formatCurrency(order.tipCents, order.currency, true)}
            </Text>
          </View>
        ) : null}

        {order.soldOutAfterPayment === true ? (
          // #4490 O5 part C (T16): swap or refund, never dropped silently.
          <OrderSoldOutSection key={order.id} venueId={order.venueId} orderId={order.id} currency={order.currency} noRefunds={checking !== null}
            cardClosed={order.refundCardClosed === true} />
        ) : null}

        {refundOpen ? (
          <View style={styles.refundBlock} testID="venue-order-refund-decision">
            <Text style={styles.refundTitle}>
              The guest asked for a refund
            </Text>
            <Text style={styles.refundBody}>
              {order.refundCardClosed === true
                ? `You decide. ${REFUND_COPY.cardClosed}`
                : "You decide. Approve it and we return their money on the card they paid with, or tell them why not — they read what you write."}
            </Text>
            {canDecideMoney ? (
              <>
                <TextInput
                  value={declineNote}
                  onChangeText={setDeclineNote}
                  placeholder="Why not? (needed to decline)"
                  placeholderTextColor={color.text4}
                  style={styles.noteInput}
                  multiline
                  accessibilityLabel="Reason for declining the refund"
                  testID="venue-order-refund-note"
                />
                <View style={styles.actionRow}>
                  <Pressable
                    onPress={() =>
                      onRefundDecision(
                        order,
                        "approved",
                        declineNote.trim().length > 0 ? declineNote.trim() : null,
                      )}
                    disabled={acting}
                    accessibilityRole="button"
                    accessibilityLabel="Approve the refund"
                    style={[
                      styles.actionBtn,
                      styles.safeBtn,
                      acting ? styles.disabledBtn : null,
                    ]}
                    testID="venue-order-refund-approve"
                  >
                    <Text style={styles.actionLabel}>Approve refund</Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      onRefundDecision(order, "declined", declineNote.trim())}
                    disabled={acting || !declineReady}
                    accessibilityRole="button"
                    accessibilityLabel="Decline the refund with a reason"
                    style={[
                      styles.actionBtn,
                      styles.destructiveBtn,
                      acting || !declineReady ? styles.disabledBtn : null,
                    ]}
                    testID="venue-order-refund-decline"
                  >
                    <Text style={styles.actionLabel}>
                      {declineReady ? "Decline" : "Add a reason to decline"}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <Text style={styles.refundBody}>
                A manager or the owner decides this one.
              </Text>
            )}
          </View>
        ) : null}

        {allActions.length === 0 && canWorkQueue && failedMinor === null && checking === null ? (
          <Text style={styles.terminalNote}>
            This order is {presentation.label.toLowerCase()} — nothing left to do.
          </Text>
        ) : null}
      </View>
      {largeText ? foot : null}
      </SheetScrollLayout>
    </Sheet>
  );
}

/** Scrolls what it holds into view as it appears: a refusal is never below the fold. */
function ComesIntoView({ children }: { children: React.ReactNode }): React.ReactElement {
  const box = useRef<View>(null);
  const reveal = useContext(ScrollRevealContext);
  return (
    <View ref={box} collapsable={false} style={styles.refusal} onLayout={() => {
      if (box.current !== null) reveal?.(box.current);
    }}>
      {children}
    </View>
  );
}

interface ActionButtonProps {
  action: VenueOrderAction;
  armed: boolean;
  onPress: (a: VenueOrderAction) => void;
  disabled: boolean;
}

function ActionButton({
  action,
  armed,
  onPress,
  disabled,
}: ActionButtonProps): React.ReactElement {
  const isDestructive = VENUE_ORDER_DESTRUCTIVE_ACTIONS.includes(action);
  const label = armed ? "Tap again to confirm" : VENUE_ORDER_ACTION_LABEL[action];
  return (
    <Pressable
      onPress={() => onPress(action)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={
        armed
          ? `Confirm ${VENUE_ORDER_ACTION_LABEL[action]}`
          : VENUE_ORDER_ACTION_LABEL[action]
      }
      style={[
        styles.actionBtn,
        isDestructive ? styles.destructiveBtn : styles.safeBtn,
        armed ? styles.armedBtn : null,
        disabled ? styles.disabledBtn : null,
      ]}
      testID={`venue-order-action-${action}`}
    >
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: {
    padding: space[4],
    gap: space[2],
  },
  bodyAboveFoot: {
    paddingBottom: space[2],
  },
  foot: {
    paddingHorizontal: space[4],
    paddingBottom: space[4],
    gap: space[2],
  },
  refusal: {
    gap: space[2],
  },
  destination: {
    ...type.h1,
    color: color.text1,
  },
  venue: {
    ...type.small,
    color: color.text3,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 2,
  },
  statusLabel: {
    ...type.small,
    color: color.text2,
  },
  statusValue: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
  statusMeta: {
    ...type.caption,
    color: color.text3,
  },
  escalation: {
    ...type.small,
    color: color.danger,
  },
  lines: {
    gap: space[2],
    paddingVertical: space[1],
  },
  line: {
    flexDirection: "row",
    gap: space[2],
  },
  lineQty: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
    minWidth: 28,
  },
  lineText: {
    flex: 1,
    gap: 2,
  },
  lineName: {
    ...type.body,
    color: color.text1,
  },
  lineMods: {
    ...type.caption,
    color: color.text2,
  },
  lineNote: {
    ...type.caption,
    color: color.accent,
  },
  // Wraps rather than cuts: with large text the amount drops under its label.
  moneyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: space[2],
    justifyContent: "space-between",
    alignItems: "center",
  },
  moneyLabel: {
    ...type.small,
    color: color.text2,
  },
  moneyValue: {
    marginLeft: "auto",
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
  refundBlock: {
    gap: space[1],
    padding: space[2],
    borderRadius: radius.md,
    // A tint, never a text token, so the light text on it can be read.
    backgroundColor: color.accentTint,
    borderWidth: 1,
    borderColor: color.accentLine,
  },
  refundTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  refundBody: {
    ...type.small,
    color: color.text2,
  },
  noteInput: {
    ...type.small,
    color: color.text1,
    minHeight: 64,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    paddingHorizontal: space[2],
    paddingVertical: space[1],
    textAlignVertical: "top",
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[1],
    paddingTop: space[1],
  },
  actionBtn: {
    paddingHorizontal: space[4],
    paddingVertical: space[1],
    borderRadius: radius.full,
    minHeight: 44,
    justifyContent: "center",
  },
  safeBtn: {
    backgroundColor: color.fill.pressed,
  },
  destructiveBtn: {
    backgroundColor: color.errorTint,
  },
  armedBtn: {
    backgroundColor: color.danger,
  },
  disabledBtn: {
    opacity: 0.5,
  },
  actionLabel: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
  terminalNote: {
    ...type.small,
    color: color.text3,
  },
});

export default VenueOrderDetailSheet;
