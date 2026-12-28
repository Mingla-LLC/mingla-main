/** Issue #5022: the shared receipt lines, in the guest's own language. */
import React from "react";
import { useTranslation } from "react-i18next";
import { OrderMoneyReceipt } from "@mingla/brand-rendering/OrderMoneyReceipt";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import type { OrderMoneyRow } from "@mingla/offering-rendering/orderMoneyRows";

import { ordinaryDate } from "../../utils/ordinaryDate";
import { purchaseMoneyText } from "../../utils/purchaseMoney";

const COLORS = {
  text: "#ffffff",
  muted: "rgba(255,255,255,0.64)",
  line: "rgba(255,255,255,0.10)",
};

export function PurchaseMoneyLines({
  money,
}: {
  money: OrderMoneyLines;
}): React.ReactElement {
  const { t, i18n } = useTranslation("discounts");
  const label = (row: OrderMoneyRow, settled: boolean): string => {
    switch (row.kind) {
      case "item": {
        const name = row.item?.name ?? "";
        return `${row.item?.quantity ?? 1} × ${row.item?.addOn ? t("money.add_on", { name }) : name}`;
      }
      case "takenOff":
        return t("money.taken_off");
      case "fullPrice":
        return t("money.full_price");
      case "discount": {
        const name = row.name ?? t("money.discount");
        return row.code === null || row.code === name ? name : `${name} (${row.code})`;
      }
      case "service":
        return t("money.service");
      case "feesAndTax":
        return t("money.fees_tax");
      case "tip":
        return t("money.tip");
      case "total":
        return row.amountMinor === 0
          ? t("money.total")
          : settled ? t("money.you_paid") : t("money.order_total");
      case "paid":
        return t("money.paid_so_far");
      case "due":
        return t("money.still_to_pay");
      case "refunded":
        return t("money.refunded");
    }
  };
  return (
    <OrderMoneyReceipt
      money={money}
      colors={COLORS}
      formatAmount={(minor, currency) => purchaseMoneyText(minor, currency) ?? "—"}
      testID="purchase-money"
      words={{
        label,
        free: t("money.free"),
        fullPrice: (amount) => t("money.full_price_was", { amount }),
        nextPayment: (iso) => {
          const date = new Date(iso);
          return Number.isNaN(date.getTime())
            ? ""
            : t("money.next_payment", {
              date: ordinaryDate(date, i18n.language, {
                day: "numeric",
                month: "short",
                year: "numeric",
              }),
            });
        },
      }}
    />
  );
}
