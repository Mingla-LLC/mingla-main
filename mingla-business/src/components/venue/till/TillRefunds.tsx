/**
 * #5022: a refund on the Till: what to do when it didn't go through (Give it back
 * another way, the PIN for Try the card again), and the refunds still to sort in
 * Checks. Where a refund stands is RefundStatus.tsx. Every state is the server's; the words live
 * in refundCopy.ts and the rules in tillRefundModel.ts.
 */

import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../../constants/designSystem";
import type { TillPinPerson, TillRefundChecking, TillRefundStatus, TillRefundToSort } from "../../../services/venueTillService";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Sheet } from "../../ui/Sheet";
import { SheetScrollLayout } from "../../ui/SheetScrollLayout";
import { Spinner } from "../../ui/Spinner";
import { Words } from "../../ui/Words";
import { checkTitle } from "./checkLabel";
import { REFUND_COPY } from "./refundCopy";
import { TILL_COPY } from "./tillCopy";
import { REFUND_TONE } from "./RefundStatus";
import { checkMoney, checkRefundNote } from "./tillRefundModel";
import { TillStepUpHost, useStepUpSheet } from "./TillStepUp";

export type GiveBackMethod = "cash" | "own_machine";
type StepUpProps = { venueId: string; approvers: readonly TillPinPerson[] };

function Head({ title, onClose, disabled }: { title: string; onClose: () => void; disabled: boolean }): React.ReactElement {
  return (
    <View style={styles.head}>
      <Text style={styles.h2} accessibilityRole="header">{title}</Text>
      <Button label={TILL_COPY.close} variant="ghost" size="sm" disabled={disabled} onPress={onClose} />
    </View>
  );
}

/** "Give it back another way": cash, or the venue's own card machine. */
export function GiveBackSheet({ paymentId, amount, busy, onClose, onGiveBack, stepUp }: {
  /** The payment being sorted; null while the sheet is closed. */
  paymentId: string | null;
  amount: string;
  busy: boolean;
  onClose: () => void;
  onGiveBack: (method: GiveBackMethod) => void;
  stepUp: StepUpProps;
}): React.ReactElement {
  const [method, setMethod] = useState<GiveBackMethod>("cash");
  // While it slides away the sheet keeps the amount and the choice it was open with.
  const [shown, setShown] = useState(amount);
  if (paymentId !== null && shown !== amount) setShown(amount);
  useEffect(() => {
    if (paymentId !== null) setMethod("cash");
  }, [paymentId]);
  const sheet = useStepUpSheet(stepUp.venueId, 0.7, busy, onClose);
  const options: [GiveBackMethod, string][] = [["cash", TILL_COPY.cash], ["own_machine", TILL_COPY.ownMachine]];
  return (
    <Sheet visible={paymentId !== null} onClose={onClose} {...sheet.sheet} testID="till-give-back">
      <View style={styles.grow}>
        <Head title={REFUND_COPY.giveBackTitle(shown)} onClose={sheet.close} disabled={sheet.closeDisabled} />
        <TillStepUpHost venueId={stepUp.venueId} approvers={stepUp.approvers}>
          <SheetScrollLayout contentStyle={styles.sheetScroll}
            footer={<Button label={REFUND_COPY.gaveBack(shown)} variant="primary" size="lg" fullWidth wrapLabel loading={busy}
              onPress={() => onGiveBack(method)} testID="till-give-back-confirm" />}>
            <Words style={styles.body}>{REFUND_COPY.giveBackBody}</Words>
            <View style={styles.options} accessibilityRole="radiogroup">
              {options.map(([key, label]) => {
                const on = key === method;
                return (
                  <Pressable
                    key={key}
                    onPress={() => setMethod(key)}
                    disabled={busy}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on, disabled: busy }}
                    // The web reads the state only from aria-checked.
                    aria-checked={on}
                    accessibilityLabel={on ? `${label}, ${REFUND_COPY.chosen}` : label}
                    style={[styles.option, on && styles.optionOn]}
                    testID={`till-give-back-${key}`}
                  >
                    <Text style={styles.optionLabel}>{label}</Text>
                    {on ? <Text style={styles.chosen}>{REFUND_COPY.chosen}</Text> : null}
                  </Pressable>
                );
              })}
            </View>
          </SheetScrollLayout>
        </TillStepUpHost>
      </View>
    </Sheet>
  );
}

/**
 * "Try the card again" has nothing to fill in, so it has no sheet of its own.
 * On a Till device it needs a fresh PIN, and the PIN pad needs one: this shows
 * only once the PIN is asked for, and stays until the try is answered.
 */
export function RetryPinSheet({ active, stepUp }: { active: boolean; stepUp: StepUpProps }): React.ReactElement {
  const sheet = useStepUpSheet(stepUp.venueId, 0.7, active, () => undefined);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!active) setAsked(false);
    else if (sheet.pending) setAsked(true);
  }, [active, sheet.pending]);
  return (
    <Sheet visible={active && (asked || sheet.pending)} onClose={sheet.close} {...sheet.sheet} testID="till-refund-retry-pin">
      <View style={styles.grow}>
        <Head title={REFUND_COPY.tryAgain} onClose={sheet.close} disabled={sheet.closeDisabled} />
        <TillStepUpHost venueId={stepUp.venueId} approvers={stepUp.approvers}>
          <View style={styles.waiting}><Spinner /></View>
        </TillStepUpHost>
      </View>
    </Sheet>
  );
}

/** One check with a refund, in Checks: nothing on it is cut, at any text size. */
export function CheckRefundRow({ title, amount, status, checking, onPress, testID }: {
  title: string;
  amount: string;
  status: TillRefundStatus;
  /** Asked, and not answered yet. */
  checking?: TillRefundChecking | null;
  onPress: () => void;
  testID: string;
}): React.ReactElement {
  const note = checkRefundNote(status, checking);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" testID={testID}
      accessibilityLabel={[title, amount, note?.text].filter(Boolean).join(", ")}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      <View style={styles.rowMain}>
        <View style={styles.rowLine}>
          <Text style={styles.optionLabel}>{title}</Text>
          <Text style={styles.rowAmount}>{amount}</Text>
        </View>
        {note !== null ? (
          <Text style={[styles.note, note.tone === "bad" && { color: REFUND_TONE.bad }]} testID={`${testID}-refund`}>{note.text}</Text>
        ) : null}
      </View>
      <Icon name="chevR" size={16} color={color.text3} />
    </Pressable>
  );
}

/** The refunds still to sort out, from any day, on top of either list. */
export function RefundsToSort({ refunds, onPick }: {
  refunds: readonly TillRefundToSort[];
  onPick: (saleId: string) => void;
}): React.ReactElement | null {
  if (refunds.length === 0) return null;
  return (
    <View style={styles.toSort} testID="till-refunds-to-sort">
      <Banner tone="danger" title={REFUND_COPY.toSort(refunds.length)} testID="till-refunds-to-sort-count" />
      {refunds.map((r) => (
        <CheckRefundRow key={r.paymentId} status="failed" checking={r.refundChecking} onPress={() => onPick(r.saleId)}
          title={checkTitle({ id: r.saleId, label: r.checkLabel, spotLabel: r.spotLabel })}
          amount={checkMoney(r.amountMinor, r.currency)} testID={`till-refund-to-sort-${r.paymentId}`} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { ...type.small, color: color.text2 },
  grow: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[2] },
  h2: { ...type.h2, color: color.text1, flex: 1, minWidth: 0 },
  sheetScroll: { gap: space[3], paddingBottom: space[4], paddingHorizontal: space[1] },
  options: { gap: space[2] },
  option: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "space-between", gap: space[2],
    minHeight: 56, paddingHorizontal: space[4], paddingVertical: space[3],
    borderRadius: radius.lg, borderWidth: 1, borderColor: color.line, backgroundColor: color.card,
  },
  optionOn: { borderColor: color.text2, backgroundColor: color.card2 },
  optionLabel: { ...type.row, color: color.text1, flexShrink: 1 },
  chosen: { ...type.small, color: color.text2 },
  waiting: { flex: 1, alignItems: "center", justifyContent: "center" },
  toSort: { gap: space[1] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 56, paddingHorizontal: space[4], paddingVertical: space[2] },
  rowPressed: { backgroundColor: color.fill.rowHover },
  rowMain: { flex: 1, minWidth: 0, gap: 2 },
  rowLine: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space[3] },
  rowAmount: { ...type.small, fontWeight: "600", color: color.text1 },
  note: { ...type.caption, color: color.text3 },
});
