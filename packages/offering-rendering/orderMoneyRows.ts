/**
 * Issue #5022: the lines a person reads for one order's money, in one order,
 * for every screen and email. Pure: no React, no formatting, no translation.
 *
 * Every amount is one the server sent. Nothing here adds or subtracts, so a
 * screen cannot disagree with the server: a discount is taken off once, from
 * "Full price", and never again from a line that already shows what was paid.
 */
import type { OrderMoneyItem, OrderMoneyLines } from "./orderMoneyLines.ts";

export type OrderMoneyRowKind =
  | "item"
  | "takenOff"
  | "fullPrice"
  | "discount"
  | "service"
  | "feesAndTax"
  | "tip"
  | "total"
  | "paid"
  | "due"
  | "refunded";

export interface OrderMoneyRow {
  key: string;
  kind: OrderMoneyRowKind;
  amountMinor: number;
  /** Shown with a minus sign: discounts and refunds. */
  minus: boolean;
  /** The list price, only when it differs from what was paid. */
  wasMinor: number | null;
  /** For an item: the line as sold. */
  item: OrderMoneyItem | null;
  /** For a discount: the name saved with the order, or null if it had none. */
  name: string | null;
  code: string | null;
  /** For "due": when the next payment is taken, if there is one. */
  dueAt: string | null;
}

export interface OrderMoneyRows {
  items: OrderMoneyRow[];
  sums: OrderMoneyRow[];
  /** The order's total. `settled` means exactly this was paid. */
  total: OrderMoneyRow;
  settled: boolean;
  /** After the total: paid so far, still to pay, refunded. */
  after: OrderMoneyRow[];
}

function row(
  kind: OrderMoneyRowKind,
  amountMinor: number,
  extra: Partial<OrderMoneyRow> = {},
): OrderMoneyRow {
  return {
    key: kind,
    kind,
    amountMinor,
    minus: false,
    wasMinor: null,
    item: null,
    name: null,
    code: null,
    dueAt: null,
    ...extra,
  };
}

export function orderMoneyRows(money: OrderMoneyLines): OrderMoneyRows {
  const items = (money.items ?? []).map((item, index) =>
    row("item", item.amountMinor, {
      key: `item:${index}`,
      item,
      wasMinor: item.listMinor === item.amountMinor ? null : item.listMinor,
    })
  );
  if ((money.takenOffMinor ?? 0) !== 0) {
    items.push(row("takenOff", money.takenOffMinor ?? 0));
  }

  const sums: OrderMoneyRow[] = [];
  if (money.reductions.length > 0) {
    sums.push(row("fullPrice", money.listMinor));
    money.reductions.forEach((line, index) =>
      sums.push(row("discount", line.amountMinor, {
        key: `discount:${index}`,
        minus: true,
        name: line.name.trim() === "" ? null : line.name.trim(),
        code: line.code,
      }))
    );
  }
  if (money.serviceMinor !== 0) sums.push(row("service", money.serviceMinor));
  if (money.feesAndTaxMinor !== 0) {
    sums.push(row("feesAndTax", money.feesAndTaxMinor));
  }
  if (money.tipMinor !== 0) sums.push(row("tip", money.tipMinor));

  const settled = money.paidMinor === money.totalMinor;
  const after: OrderMoneyRow[] = [];
  if (!settled && money.paidMinor > 0) {
    after.push(row("paid", money.paidMinor));
  }
  if (money.dueMinor > 0) {
    after.push(row("due", money.dueMinor, {
      dueAt: money.nextPayment?.dueAt ?? null,
    }));
  }
  if (money.refundedMinor > 0) {
    after.push(row("refunded", money.refundedMinor, { minus: true }));
  }
  return { items, sums, total: row("total", money.totalMinor), settled, after };
}

/**
 * The English words, for the host app, buyer web and emails. The guest app has
 * its own words in every language. `buyer` is who is reading.
 */
export function orderMoneyRowLabel(
  line: OrderMoneyRow,
  options: { buyer: boolean; settled: boolean },
): string {
  switch (line.kind) {
    case "item": {
      const item = line.item;
      if (item === null) return "";
      const name = item.addOn ? `Add-on: ${item.name}` : item.name;
      return `${item.quantity} × ${name}`;
    }
    case "takenOff":
      return "Taken off after paying";
    case "fullPrice":
      return "Full price";
    case "discount": {
      const name = line.name ?? "Discount";
      return line.code === null || line.code === name
        ? name
        : `${name} (${line.code})`;
    }
    case "service":
      return "Service charge";
    case "feesAndTax":
      return "Fees and tax";
    case "tip":
      return "Tip";
    case "total":
      if (line.amountMinor === 0) return "Total";
      if (!options.settled) return "Order total";
      return options.buyer ? "You paid" : "Buyer paid";
    case "paid":
      return "Paid so far";
    case "due":
      return "Still to pay";
    case "refunded":
      return "Refunded";
  }
}

/** How wide words draw, as a share of their size: a little too much, so nothing is ever a hair too wide. */
const drawn = (words: string): number =>
  [...words].reduce((sum, letter) => sum + (/[.,:’' \u00a0]/.test(letter) ? 0.32 : /[mwMW₦%−]/.test(letter) ? 0.9 : /[a-z]/.test(letter) ? 0.62 : 0.76), 0);

/** Above this text size a name and its amount never share a line. */
const LARGE_TEXT = 1.5;

/** The room between a name and its amount on one line. */
export const ORDER_MONEY_GAP = 16;

/**
 * Whether a row's name and amount go on separate lines, and how far each may
 * grow, so that no word and no amount is ever broken in two. `width` is the
 * row's own.
 */
export function orderMoneyRowFit({ label, value, size, width, fontScale }: {
  label: string;
  value: string;
  size: number;
  width: number;
  fontScale: number;
}): { apart: boolean; labelGrowth: number; valueGrowth: number } {
  const word = Math.max(0.01, ...label.split(/[\s-]/).map(drawn)) * size;
  const amount = Math.max(0.01, drawn(value)) * size;
  const labelGrowth = Math.max(1, width / word);
  const valueGrowth = Math.max(1, width / amount);
  const beside = word * Math.min(fontScale, labelGrowth) + ORDER_MONEY_GAP + amount * Math.min(fontScale, valueGrowth);
  return { apart: fontScale >= LARGE_TEXT || beside > width, labelGrowth, valueGrowth };
}
