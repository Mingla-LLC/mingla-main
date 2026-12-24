/**
 * Issue #5022: what a guest's booking cost, on pages opened by a link
 * (`/visit/<groupId>` and `/stay/pay/<token>`). The
 * figures are the server's money lines; the booking's own rows (children) stay
 * when the lines are missing, or when the booking's price was changed after it
 * was booked, because then only those rows carry the new total.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import type { ThemePalette } from "@mingla/offering-rendering";

import { type } from "../../../constants/designSystem";
import { LazyBuyerOrderMoney } from "../../money/LazyOrderMoney";

/** The receipt line. While something is still owed it says how much was paid, never just "Paid". */
export const visitReceiptLine = (input: {
  email: string;
  paidMinor: number;
  dueMinor: number;
  format: (minor: number) => string;
}): string =>
  input.dueMinor > 0
    ? `${input.format(input.paidMinor)} paid. Receipt sent to ${input.email}`
    : `Paid · receipt sent to ${input.email}`;

export function VisitMoney({
  money,
  bookingTotalMinor,
  palette,
  note = null,
  children,
}: {
  money: OrderMoneyLines | null;
  /** The total the booking itself says is due. */
  bookingTotalMinor: number;
  palette: ThemePalette;
  /** What the lines don't carry: "Includes VAT 7.5%: ₦750", or a stay's dates. */
  note?: string | null;
  children: React.ReactNode;
}): React.ReactElement {
  if (money === null || money.totalMinor !== bookingTotalMinor) return <>{children}</>;
  return (
    <View testID="issue-5022-visit-money">
      <LazyBuyerOrderMoney
        money={money}
        colors={{ text: palette.primaryText, muted: palette.secondaryText, line: palette.panelBorder }}
        testID="issue-5022-visit-money-lines"
      >
        {children}
      </LazyBuyerOrderMoney>
      {note !== null ? (
        <Text style={[styles.note, { color: palette.secondaryText }]}>{note}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ note: { ...type.small, marginTop: 4 } });
