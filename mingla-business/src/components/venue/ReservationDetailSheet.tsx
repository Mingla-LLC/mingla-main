/**
 * META-ORCH-1148 sub-ORCH 2.1b — reservation detail + lifecycle actions.
 *
 * Shows the reservation summary + the LEGAL lifecycle actions (computed from the
 * status via legalActionsFor — the client mirror of the server guard). Safe
 * actions are primary chips; destructive (Cancel / No-show) require a reach +
 * confirm (Design IA §4.4). The server RPC re-enforces legality (the client only
 * hides illegal buttons). a11y label on every Pressable. Android glass via Sheet.
 */

import React, { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { LazyHostOrderMoney } from "../money/LazyOrderMoney";
import { Sheet } from "../ui/Sheet";
import {
  ACTION_LABEL,
  DESTRUCTIVE_ACTIONS,
  STATUS_PRESENTATION,
  legalActionsFor,
} from "./reservationViews";
import { formatReservationDateTime } from "./reservationCalendarModel";
import type {
  Reservation,
  ReservationAction,
} from "../../types/venueReservation";
import { SourceRefundStatusChip } from "../refunds/SourceRefundStatusChip";
import { reservationTablesLabel } from "./features/floor/floorModel";
import { paidCancelNote } from "./reservationPaidCancelNote";
import { formatCurrency } from "../../utils/currency";

export interface ReservationDetailSheetProps {
  visible: boolean;
  onClose: () => void;
  reservation: Reservation | null;
  tableNames: readonly string[];
  timeZone: string;
  /** Apply a lifecycle action (maps to a server transition). */
  onAction: (r: Reservation, action: ReservationAction) => void;
  acting: boolean;
  /** #3391 — why the last action was refused (e.g. a paid cancel). */
  actionError?: string | null;
  testID?: string;
}

export function ReservationDetailSheet({
  visible,
  onClose,
  reservation,
  tableNames,
  timeZone,
  onAction,
  acting,
  actionError = null,
  testID,
}: ReservationDetailSheetProps): React.ReactElement | null {
  const [confirmingAction, setConfirmingAction] =
    useState<ReservationAction | null>(null);

  const handlePress = useCallback(
    (action: ReservationAction): void => {
      if (reservation === null) return;
      if (DESTRUCTIVE_ACTIONS.includes(action) && confirmingAction !== action) {
        // First tap on a destructive action arms the confirm.
        setConfirmingAction(action);
        return;
      }
      setConfirmingAction(null);
      onAction(reservation, action);
    },
    [reservation, confirmingAction, onAction],
  );

  if (reservation === null) return null;
  const pres = STATUS_PRESENTATION[reservation.status];
  const actions = legalActionsFor(reservation.status);
  const safe = actions.filter((a) => !DESTRUCTIVE_ACTIONS.includes(a));
  const destructive = actions.filter((a) => DESTRUCTIVE_ACTIONS.includes(a));

  // #3391 — what arming Cancel on a paid booking will do to the guest's money.
  const cancelNote = paidCancelNote(reservation, confirmingAction);

  const summaryParts: string[] = [
    `Party of ${reservation.partySize}`,
  ];
  if (tableNames.length > 0) {
    summaryParts.push(
      reservationTablesLabel(tableNames, { max: Infinity }).text,
    );
  }

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint={0.7}
      testID={testID ?? "reservation-detail-sheet"}
    >
      <View style={styles.body}>
        <Text style={styles.guest}>{reservation.guestName ?? "Guest"}</Text>
        <Text style={styles.when} testID="reservation-detail-date-time">
          {formatReservationDateTime(reservation.reservedFor, timeZone)}
        </Text>
        <Text style={styles.summary}>{summaryParts.join(" · ")}</Text>
        <View style={styles.statusRow}>
          <Text style={styles.statusLabel}>Status:</Text>
          <Text style={styles.statusValue}>{pres.label}</Text>
        </View>
        {/* #5022 — the deposit, with its discount. Nothing when there is none. */}
        {(reservation.feeCents ?? 0) > 0 || reservation.paymentStatus !== "none" ? (
          <View style={styles.deposit} testID="reservation-deposit-money">
            <LazyHostOrderMoney
              kind="reservation_deposit"
              id={reservation.id}
              version={`${reservation.paymentStatus}|${reservation.refund?.buyerState ?? ""}|${reservation.refund?.amountCents ?? 0}`}
            />
          </View>
        ) : null}
        {reservation.refund ? (
          <SourceRefundStatusChip
            refund={reservation.refund}
            amountLabel={formatCurrency(
              reservation.refund.amountCents,
              reservation.refund.currency,
              true,
            )}
          />
        ) : (
          <Text style={styles.terminalNote}>No refund has been requested.</Text>
        )}
        {reservation.guestNotes != null ? (
          <Text style={styles.note}>“{reservation.guestNotes}”</Text>
        ) : null}
        {reservation.guestPhoneE164 != null ? (
          <Text style={styles.contact}>{reservation.guestPhoneE164}</Text>
        ) : null}

        {actions.length === 0 ? (
          <Text style={styles.terminalNote}>
            This reservation is {pres.label.toLowerCase()} — no further actions.
          </Text>
        ) : (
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
              <View style={styles.destructiveRow}>
                {destructive.map((a) => (
                  <ActionButton
                    key={a}
                    action={a}
                    armed={confirmingAction === a}
                    onPress={handlePress}
                    disabled={acting}
                  />
                ))}
              </View>
            ) : null}
            {cancelNote !== null ? (
              <Text
                style={
                  cancelNote.kind === "refund"
                    ? styles.paidCancelNote
                    : styles.paidCancelWarning
                }
                testID="reservation-paid-cancel-note"
                accessibilityLiveRegion="polite"
              >
                {cancelNote.text}
              </Text>
            ) : null}
          </>
        )}
        {actionError !== null ? (
          <Text
            style={styles.actionError}
            testID="reservation-action-error"
            accessibilityRole="alert"
          >
            {actionError}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

interface ActionButtonProps {
  action: ReservationAction;
  armed: boolean;
  onPress: (a: ReservationAction) => void;
  disabled: boolean;
}

function ActionButton({
  action,
  armed,
  onPress,
  disabled,
}: ActionButtonProps): React.ReactElement {
  const isDestructive = DESTRUCTIVE_ACTIONS.includes(action);
  const label = armed ? "Tap again to confirm" : ACTION_LABEL[action];
  return (
    <Pressable
      onPress={() => onPress(action)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={
        armed ? `Confirm ${ACTION_LABEL[action]}` : ACTION_LABEL[action]
      }
      style={[
        styles.actionBtn,
        isDestructive ? styles.destructiveBtn : styles.safeBtn,
        armed ? styles.armedBtn : null,
        disabled ? styles.disabledBtn : null,
      ]}
      testID={`reservation-action-${action}`}
    >
      <Text
        style={[
          styles.actionLabel,
          isDestructive ? styles.destructiveLabel : styles.safeLabel,
          armed ? styles.armedLabel : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[1],
  },
  guest: {
    ...type.h1,
    color: color.text1,
  },
  when: {
    ...type.body,
    color: color.text2,
  },
  summary: {
    ...type.small,
    color: color.text2,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginTop: 2,
  },
  deposit: { marginTop: space[2] },
  statusLabel: {
    ...type.small,
    color: color.text3,
  },
  statusValue: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
  },
  note: {
    ...type.small,
    color: color.text2,
    fontStyle: "italic",
    marginTop: 2,
  },
  contact: {
    ...type.small,
    color: color.text2,
  },
  terminalNote: {
    ...type.small,
    color: color.text3,
    marginTop: space[4],
  },
  // #3391 — arming Cancel on a paid booking says how much the guest gets back.
  paidCancelNote: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
    marginTop: space[2],
  },
  // #3391 — a seated paid booking is not refunded automatically.
  paidCancelWarning: {
    ...type.small,
    color: color.warning,
    marginTop: space[2],
  },
  actionError: {
    ...type.small,
    color: color.danger,
    marginTop: space[2],
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    marginTop: space[4],
  },
  destructiveRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    marginTop: space[2],
  },
  actionBtn: {
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
  },
  safeBtn: {
    backgroundColor: color.fill.tile,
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
    fontWeight: "700",
  },
  safeLabel: {
    color: color.text1,
  },
  destructiveLabel: {
    color: color.danger,
  },
  armedLabel: {
    color: color.onDanger,
  },
});

export default ReservationDetailSheet;
