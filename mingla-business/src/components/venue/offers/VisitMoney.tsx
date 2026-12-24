/**
 * Issue #5022: what a guest's venue booking cost, on `/visit/<groupId>`. The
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

export function VisitMoney({
  money,
  bookingTotalMinor,
  palette,
  vatLine = null,
  children,
}: {
  money: OrderMoneyLines | null;
  /** The total the booking itself says is due. */
  bookingTotalMinor: number;
  palette: ThemePalette;
  /** "Includes VAT 7.5%: ₦750", kept beside the lines. */
  vatLine?: string | null;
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
      {vatLine !== null ? (
        <Text style={[styles.vat, { color: palette.secondaryText }]}>{vatLine}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ vat: { ...type.small, marginTop: 4 } });
