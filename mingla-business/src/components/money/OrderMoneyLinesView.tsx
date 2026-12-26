/**
 * Issue #5022: the one place the host app and buyer web lay out an order's
 * money. Loaded through LazyOrderMoney.tsx only: both screens' parts live in
 * this one file so they stay in one chunk, outside the first page download.
 * Every amount is the server's; this formats and never adds up.
 *
 * Long names and large text wrap: nothing is shortened, and the list price
 * sits under the paid price so two long amounts never share a line. When a name
 * and its amount don't fit side by side, the amount goes on the next line.
 */
import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { OrderMoneyKind, OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import {
  ORDER_MONEY_GAP,
  orderMoneyRowFit,
  orderMoneyRowLabel,
  orderMoneyRows,
  type OrderMoneyRow,
} from "@mingla/offering-rendering/orderMoneyRows";

import { color, space, type } from "../../constants/designSystem";
import { formatCurrency } from "../../utils/currency";
import { Skeleton } from "../ui/Skeleton";

export interface OrderMoneyColors {
  text: string;
  muted: string;
  line: string;
}

export interface OrderMoneyLinesViewProps {
  money: OrderMoneyLines;
  /** Who is reading: "You paid" for a buyer, "Buyer paid" for a host. */
  buyer: boolean;
  colors: OrderMoneyColors;
  testID?: string;
}

const dayOf = (iso: string): string | null => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

export function OrderMoneyLinesView({
  money,
  buyer,
  colors,
  testID = "order-money-lines",
}: OrderMoneyLinesViewProps): React.ReactElement {
  const rows = orderMoneyRows(money);
  const { width: screen, fontScale } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const width = measured > 0 ? measured : Math.max(0, screen - 64);
  const amount = (minor: number): string => formatCurrency(minor, money.currency, true);

  const line = (row: OrderMoneyRow): React.ReactElement => {
    const label = orderMoneyRowLabel(row, { buyer, settled: rows.settled });
    const strong = row.kind === "total";
    // #4830: a Buy X, get Y line reads zero in the order's currency, never "Free".
    const nothing = row.amountMinor === 0 && row.item?.free !== true;
    const value = nothing ? "Free" : `${row.minus ? "−" : ""}${amount(row.amountMinor)}`;
    const was = row.wasMinor === null ? null : amount(row.wasMinor);
    const due = row.dueAt === null ? null : dayOf(row.dueAt);
    const next = due === null ? "" : `Next payment ${due}`;
    const fit = orderMoneyRowFit({ label, value, size: (strong ? type.body : type.small).fontSize, width, fontScale });
    const under = orderMoneyRowFit({ label: next, value: was ?? "", size: type.caption.fontSize, width, fontScale });
    return (
      <View
        key={row.key}
        accessible
        accessibilityLabel={`${label}: ${value}${was === null ? "" : `, full price ${was}`}${
          due === null ? "" : `, next payment ${due}`
        }`}
        style={[styles.row, fit.apart ? styles.apart : null]}
        testID={`${testID}-${row.kind}`}
      >
        <View style={fit.apart ? null : styles.label}>
          <Text maxFontSizeMultiplier={fit.labelGrowth} style={[strong ? styles.strong : styles.text, { color: strong ? colors.text : colors.muted }]}>
            {label}
          </Text>
          {due !== null ? (
            <Text maxFontSizeMultiplier={under.labelGrowth} style={[styles.small, { color: colors.muted }]}>{next}</Text>
          ) : null}
        </View>
        <View style={styles.value}>
          <Text maxFontSizeMultiplier={fit.valueGrowth} style={[strong ? styles.strong : styles.amount, { color: colors.text }]}>{value}</Text>
          {was !== null ? (
            <Text maxFontSizeMultiplier={under.valueGrowth} style={[styles.small, styles.was, { color: colors.muted }]}>{was}</Text>
          ) : null}
        </View>
      </View>
    );
  };

  const divider = <View style={[styles.divider, { backgroundColor: colors.line }]} />;
  return (
    <View testID={testID} onLayout={(event) => setMeasured(event.nativeEvent.layout.width)}>
      {rows.items.map(line)}
      {rows.items.length > 0 && rows.sums.length > 0 ? divider : null}
      {rows.sums.map(line)}
      {rows.items.length > 0 || rows.sums.length > 0 ? divider : null}
      {line(rows.total)}
      {rows.after.map(line)}
    </View>
  );
}

export interface HostOrderMoneyProps {
  kind: OrderMoneyKind;
  id: string;
  /** Changes when the order does, so a refund is read again. */
  version: string;
  /** The screen's earlier display, kept when the lines can't be read. */
  children?: React.ReactNode;
}

/** useOrderMoney, handed in by LazyOrderMoney: it loads the chunk this file is in. */
export type UseMoney = (input: {
  kind: OrderMoneyKind;
  ids: readonly string[];
  withItems: boolean;
  version: string;
}) => { data: ReadonlyMap<string, OrderMoneyLines> | undefined; isLoading: boolean };

/**
 * A host screen's order money. When the server's lines can't be read (an older
 * database, an older order, no access) the screen keeps its earlier display.
 */
export function HostOrderMoney({
  kind,
  id,
  version,
  children = null,
  useMoney,
}: HostOrderMoneyProps & { useMoney: UseMoney }): React.ReactElement {
  const query = useMoney({ kind, ids: [id], withItems: true, version });
  const money = query.data?.get(id);
  if (money !== undefined) {
    return (
      <OrderMoneyLinesView
        money={money}
        buyer={false}
        colors={{ text: color.text1, muted: color.text2, line: color.line }}
      />
    );
  }
  if (query.isLoading) return <Skeleton width="100%" height={96} radius="md" />;
  return <>{children}</>;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: ORDER_MONEY_GAP,
    paddingVertical: space[1],
  },
  apart: { flexDirection: "column", alignItems: "stretch" },
  label: { flex: 1, minWidth: 0 },
  value: { alignItems: "flex-end" },
  text: { ...type.small },
  amount: { ...type.small, fontWeight: "600", fontVariant: ["tabular-nums"], textAlign: "right" },
  strong: { ...type.body, fontWeight: "700", fontVariant: ["tabular-nums"] },
  small: { ...type.caption },
  was: { textDecorationLine: "line-through", textAlign: "right" },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: space[2] },
});
