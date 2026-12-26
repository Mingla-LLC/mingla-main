/**
 * Issue #5022: one order's money for a guest, on the themed surfaces and in
 * the guest app. Every amount is the server's; this formats, never adds up.
 * Words come from the caller when it translates them. Nothing is shortened:
 * long names wrap, and the list price sits under what was paid. When a name
 * and its amount don't fit side by side, the amount goes on the next line.
 */
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import {
  ORDER_MONEY_GAP,
  type OrderMoneyRow,
  orderMoneyRowFit,
  orderMoneyRowLabel,
  orderMoneyRows,
} from "@mingla/offering-rendering/orderMoneyRows";

import {
  type BrandRenderingReactElement,
  type BrandRenderingReactNode,
} from "./PublicVenueTabs";

export interface OrderMoneyWords {
  label: (row: OrderMoneyRow, settled: boolean) => string;
  free: string;
  fullPrice: (amount: string) => string;
  nextPayment: (iso: string) => string;
}

export interface OrderMoneyReceiptProps {
  money: OrderMoneyLines;
  formatAmount: (minor: number, currency: string) => string;
  colors: { text: string; muted: string; line: string };
  words?: OrderMoneyWords;
  testID?: string;
}

/**
 * How a shared screen shows the lines. The guest app passes OrderMoneyReceipt;
 * the web passes a door that loads it on use and shows `children` (the older
 * rows) until then, or when it can't load.
 */
export type OrderMoneyReceiptSlot = (
  props: OrderMoneyReceiptProps & { children: BrandRenderingReactNode },
) => BrandRenderingReactElement;

const ENGLISH: OrderMoneyWords = {
  label: (row, settled) => orderMoneyRowLabel(row, { buyer: true, settled }),
  free: "Free",
  fullPrice: (amount) => `Full price ${amount}`,
  nextPayment: (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? ""
      : `Next payment ${
        date.toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      }`;
  },
};

export function OrderMoneyReceipt({
  money,
  formatAmount,
  colors,
  words = ENGLISH,
  testID = "order-money-receipt",
}: OrderMoneyReceiptProps): BrandRenderingReactElement {
  const rows = orderMoneyRows(money);
  const { width: screen, fontScale } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const width = measured > 0 ? measured : Math.max(0, screen - 64);
  const line = (row: OrderMoneyRow) => {
    const strong = row.kind === "total";
    const label = words.label(row, rows.settled);
    const amount = formatAmount(row.amountMinor, money.currency);
    // #4830: a Buy X, get Y line reads zero in the order's currency, never "Free".
    const value = row.amountMinor === 0 && row.item?.free !== true ? words.free : row.minus ? `−${amount}` : amount;
    const was = row.wasMinor === null
      ? null
      : formatAmount(row.wasMinor, money.currency);
    const next = row.dueAt === null ? "" : words.nextPayment(row.dueAt);
    const size = strong ? styles.strong.fontSize : styles.text.fontSize;
    const fit = orderMoneyRowFit({ label, value, size, width, fontScale });
    const under = orderMoneyRowFit({ label: next, value: was ?? "", size: styles.small.fontSize, width, fontScale });
    return (
      <View
        key={row.key}
        accessible
        accessibilityLabel={[
          `${label}: ${value}`,
          was === null ? "" : words.fullPrice(was),
          next,
        ].filter(Boolean).join(", ")}
        style={[styles.row, fit.apart ? styles.apart : null]}
        testID={`${testID}-${row.kind}`}
      >
        <View style={fit.apart ? null : styles.label}>
          <Text
            maxFontSizeMultiplier={fit.labelGrowth}
            style={[
              strong ? styles.strong : styles.text,
              styles.start,
              { color: strong ? colors.text : colors.muted },
            ]}
          >
            {label}
          </Text>
          {next !== ""
            ? <Text maxFontSizeMultiplier={under.labelGrowth} style={[styles.small, styles.start, { color: colors.muted }]}>{next}</Text>
            : null}
        </View>
        <View style={styles.value}>
          <Text
            maxFontSizeMultiplier={fit.valueGrowth}
            style={[
              strong ? styles.strong : styles.amount,
              styles.end,
              { color: colors.text },
            ]}
          >
            {value}
          </Text>
          {was !== null
            ? (
              <Text
                maxFontSizeMultiplier={under.valueGrowth}
                style={[styles.small, styles.end, styles.was, {
                  color: colors.muted,
                }]}
              >
                {was}
              </Text>
            )
            : null}
        </View>
      </View>
    );
  };
  const rule = <View style={[styles.rule, { backgroundColor: colors.line }]} />;
  return (
    <View testID={testID} onLayout={(event) => setMeasured(event.nativeEvent.layout.width)}>
      {rows.items.map(line)}
      {rows.items.length > 0 && rows.sums.length > 0 ? rule : null}
      {rows.sums.map(line)}
      {rows.items.length > 0 || rows.sums.length > 0 ? rule : null}
      {line(rows.total)}
      {rows.after.map(line)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: ORDER_MONEY_GAP,
    paddingVertical: 4,
  },
  apart: { flexDirection: "column", alignItems: "stretch" },
  label: { flex: 1, minWidth: 0 },
  value: { alignItems: "flex-end" },
  text: { fontSize: 14, lineHeight: 20 },
  amount: { fontSize: 14, lineHeight: 20, fontWeight: "700" },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: "800" },
  small: { fontSize: 12, lineHeight: 17 },
  // Follows the layout's direction on phones: right in a right-to-left layout.
  start: { textAlign: "left" },
  end: { textAlign: "right" },
  was: { textDecorationLine: "line-through" },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
});
