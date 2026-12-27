/**
 * Issue #5022: one order's money for a guest, on the themed surfaces and in
 * the guest app. Every amount is the server's; this formats, never adds up.
 * Words come from the caller when it translates them. Nothing is shortened:
 * long names wrap, and the list price sits under what was paid. When a name
 * and its amount don't fit side by side, the amount goes on the next line.
 */
import { StyleSheet, Text, View } from "react-native";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import {
  ORDER_MONEY_GAP,
  type OrderMoneyRow,
  orderMoneyRowLabel,
  orderMoneyRows,
} from "@mingla/offering-rendering/orderMoneyRows";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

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
        date.toLocaleDateString("en-US", {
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
    return (
      <WordRow
        key={row.key}
        accessible
        accessibilityLabel={[
          `${label}: ${value}`,
          was === null ? "" : words.fullPrice(was),
          next,
        ].filter(Boolean).join(", ")}
        style={styles.row}
        testID={`${testID}-${row.kind}`}
      >
        <View style={styles.label}>
          <RowText
            style={[
              strong ? styles.strong : styles.text,
              styles.start,
              { color: strong ? colors.text : colors.muted },
            ]}
          >
            {label}
          </RowText>
          {next !== ""
            ? <RowText style={[styles.small, styles.start, { color: colors.muted }]}>{next}</RowText>
            : null}
        </View>
        <View style={styles.value}>
          <RowText
            style={[
              strong ? styles.strong : styles.amount,
              styles.end,
              { color: colors.text },
            ]}
          >
            {value}
          </RowText>
          {was !== null
            ? (
              <RowText
                style={[styles.small, styles.end, styles.was, {
                  color: colors.muted,
                }]}
              >
                {was}
              </RowText>
            )
            : null}
        </View>
      </WordRow>
    );
  };
  const rule = <View style={[styles.rule, { backgroundColor: colors.line }]} />;
  return (
    <View testID={testID}>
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
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: ORDER_MONEY_GAP,
    paddingVertical: 4,
  },
  // Never shrinks, so a phone wraps the row instead of squeezing the words.
  label: { flexGrow: 1, flexBasis: 130, maxWidth: "100%" },
  value: { alignItems: "flex-end", marginLeft: "auto", maxWidth: "100%" },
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
