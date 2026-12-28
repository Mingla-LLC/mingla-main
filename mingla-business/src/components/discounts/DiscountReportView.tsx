import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import { radius, space, color } from "../../constants/designSystem";
import { captureDiscountEvent } from "../../analytics/discountAnalytics";
import { currencyCodeOrNull, formatCurrency } from "../../utils/currency";
import type { DiscountReportTotals } from "../../services/discountService";
import { Button } from "../ui/Button";
import { Toast } from "../ui/Toast";

const loadDiscountService = () => import("../../services/discountService");
const DISCOUNT_QUERY_ROOT = "brand-discounts";

export interface DiscountReportViewProps {
  brandId: string;
  rank: number;
}
const escape = (value: unknown): string =>
  `"${String(value ?? "").replace(/"/g, '""')}"`;

export const DiscountReportView: React.FC<DiscountReportViewProps> = ({
  brandId,
  rank,
}) => {
  const range = useMemo(() => {
    const to = new Date();
    const from = new Date(to);
    from.setDate(from.getDate() - 30);
    return { from: from.toISOString(), to: to.toISOString() };
  }, []);
  const query = useQuery({
    queryKey: [DISCOUNT_QUERY_ROOT, "report", brandId, range.from, range.to],
    queryFn: async () =>
      (await loadDiscountService()).fetchDiscountReport(
        brandId,
        range.from,
        range.to,
      ),
  });
  const report = query.data;
  useEffect(() => {
    captureDiscountEvent("discount_report_viewed");
  }, []);
  const [exportFailed, setExportFailed] = useState(false);
  const exportRows = async (): Promise<void> => {
    setExportFailed(false);
    try {
      const rows = await (
        await loadDiscountService()
      ).fetchDiscountReportBuyers(brandId, range.from, range.to);
      const header = [
        "Order ID",
        "Buyer name",
        "Buyer email",
        "Buyer phone",
        "Paid cents",
        "Currency",
        "Created at",
      ];
      const csv = [
        header.map(escape).join(","),
        ...rows.map((row) =>
          [
            row.orderId,
            row.buyerName,
            row.buyerEmail,
            row.buyerPhone,
            row.paidCents,
            row.currency,
            row.createdAt,
          ]
            .map(escape)
            .join(","),
        ),
      ].join("\n");
      const { exportCsvText } = await import("../../utils/guestCsvDayOrder");
      await exportCsvText(
        csv,
        `discount-buyers-${new Date().toISOString().slice(0, 10)}.csv`,
        `Export discount buyers`,
      );
    } catch (error) {
      console.warn("[discounts] buyer CSV not exported", error);
      setExportFailed(true);
    }
  };
  if (query.isLoading) return <Text style={styles.state}>Loading report…</Text>;
  if (query.isError || !report)
    return (
      <View style={styles.stateBox}>
        <Text style={styles.state}>Couldn’t load the report.</Text>
        <Button
          label="Try again"
          onPress={() => void query.refetch()}
          variant="secondary"
        />
      </View>
    );
  // #5022 — one section per currency: naira and dollars never share a total.
  const sections: ReportSectionTotals[] =
    report.byCurrency !== undefined && report.byCurrency.length > 0
      ? report.byCurrency
      : [{ ...report, currency: report.currency ?? null }];
  return (
    <View style={styles.wrap}>
      <Text style={styles.caption}>
        Last 30 days · server-confirmed paid orders only
      </Text>
      {sections.map((section) => (
        <ReportSection key={section.currency ?? "none"} section={section} />
      ))}
      {rank >= 40 ? (
        <Button
          label="Export buyer CSV"
          leadingIcon="download"
          onPress={() => void exportRows()}
          variant="secondary"
        />
      ) : (
        <Text style={styles.caption}>
          Buyer contact export requires an event manager, admin or owner.
        </Text>
      )}
      <Toast visible={exportFailed} kind="error" message="Couldn't export. Tap to try again." onDismiss={() => setExportFailed(false)} />
    </View>
  );
};

type ReportSectionTotals = DiscountReportTotals & { currency: string | null };

const ReportSection: React.FC<{ section: ReportSectionTotals }> = ({ section }) => {
  const currency = currencyCodeOrNull(section.currency);
  const money = (cents: number): string =>
    currency === null ? (cents / 100).toFixed(2) : formatCurrency(cents, currency, true);
  return (
    <View
      style={styles.section}
      testID={`discount-report-${currency ?? "none"}`}
    >
      <View style={styles.totals}>
        <Metric label="Orders" value={String(section.orders)} />
        <Metric label="Buyers paid" value={money(section.revenueCents)} />
        <Metric label="Discounts given" value={money(section.amountGivenAwayCents)} />
        <Metric label="New buyers" value={`${section.firstTimeBuyerPercent}%`} />
      </View>
      <View style={styles.table}>
        <Text style={styles.heading} accessibilityRole="header">
          {currency === null ? "By discount" : `By discount, ${currency}`}
        </Text>
        {section.discounts.map((row) => (
          <WordRow
            key={row.discountId}
            style={styles.row}
            accessible
            accessibilityLabel={`${row.name}, ${ordersLabel(row.orders)}, ${money(row.amountGivenAwayCents)} off`}
          >
            <View style={styles.rowCopy}>
              <RowText style={styles.name}>{row.name}</RowText>
              <RowText style={styles.sub}>{ordersLabel(row.orders)}</RowText>
            </View>
            <Text style={styles.amount}>−{money(row.amountGivenAwayCents)}</Text>
          </WordRow>
        ))}
        {section.discounts.length === 0 ? (
          <Text style={styles.state}>No discounted orders in this period.</Text>
        ) : null}
      </View>
    </View>
  );
};

const ordersLabel = (orders: number): string =>
  `${orders} ${orders === 1 ? "order" : "orders"}`;

const Metric: React.FC<{ label: string; value: string }> = ({
  label,
  value,
}) => (
  <View style={styles.metric} accessible accessibilityLabel={`${label}: ${value}`}>
    <Text style={styles.metricValue}>{value}</Text>
    <Text style={styles.sub}>{label}</Text>
  </View>
);
const styles = StyleSheet.create({
  wrap: { padding: space[4], gap: space[4] },
  caption: { color: color.text2, fontSize: 12, lineHeight: 18 },
  section: { gap: space[4] },
  totals: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  metric: {
    minWidth: 130,
    flexGrow: 1,
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
  },
  metricValue: { color: color.text1, fontSize: 22, fontWeight: "800" },
  table: {
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
    padding: space[4],
    gap: space[1],
  },
  heading: {
    fontSize: 15,
    fontWeight: "800",
    color: color.text1,
    marginBottom: space[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[4],
    paddingVertical: space[2],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  rowCopy: { flex: 1 },
  name: { color: color.text1, fontWeight: "700" },
  sub: { color: color.text2, fontSize: 12, marginTop: 2 },
  amount: { color: color.text1, fontWeight: "800" },
  state: {
    padding: space[6],
    color: color.text2,
    textAlign: "center",
  },
  stateBox: { padding: space[6], gap: space[2], alignItems: "center" },
});
