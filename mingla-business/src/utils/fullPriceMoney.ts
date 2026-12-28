/**
 * Issue #5022: an event's money from full price down to what the host gets.
 *
 *   full price − discounts + service + fees and tax + tips − still to pay
 *     = buyers paid
 *   buyers paid − refunds − disputes − Mingla fee = you get
 *
 * Each sale's figures are the server's (`order_money_lines`,
 * `biz_order_disputes`); this only totals them. A refunded sale counts at full
 * price first and then comes off as a refund. One result per currency: naira
 * and dollars never share a total. The older figures in moneySummary.ts keep
 * their meaning and sit beside these.
 */
import type {
  OrderDisputes,
  OrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";

import { TAP_TO_PAY_SHORT } from "../constants/tapToPayName";
import type { OrderRecord } from "../store/orderStore";
import { isCardDoorPaymentMethod, type DoorSaleRecord } from "../types/doorSales";
import { refundAmount } from "./moneySummary";
import { majorFromMinor } from "./currency";
import type { PayoutScreenReleaseDTO } from "./payoutScreen";

type PayMethod = OrderRecord["paymentMethod"] | DoorSaleRecord["paymentMethod"];

export interface FullPriceMoney {
  currency: string;
  /** What buyers paid each way, before refunds: these add up to `buyersPaidMinor`. */
  paidBy: Partial<Record<PayMethod, number>>;
  /** The same total split by where it was sold. */
  onlinePaidMinor: number;
  doorPaidMinor: number;
  fullPriceMinor: number;
  discountsMinor: number;
  serviceMinor: number;
  feesAndTaxMinor: number;
  tipsMinor: number;
  /** Payment plans: what buyers have not paid yet. */
  stillToPayMinor: number;
  buyersPaidMinor: number;
  refundsMinor: number;
  /** Null when the server did not say. */
  disputesMinor: number | null;
  /** Mingla's fee still held. Null when it can't be known for every sale. */
  minglaFeeMinor: number | null;
  youGetMinor: number | null;
}

type Refund = OrderRecord["refunds"][number] | DoorSaleRecord["refunds"][number];

/** The fee less what came back with refunds, or null while one is unconfirmed. */
const feeHeld = (feeMinor: number, refunds: readonly Refund[]): number | null => {
  let back = 0;
  for (const refund of refunds) {
    if (refund.applicationFeeRefundedCents === null && refundAmount(refund) > 0) return null;
    back += refund.applicationFeeRefundedCents ?? 0;
  }
  return Math.max(0, feeMinor - back);
};

const orderFee = (order: OrderRecord, money: OrderMoneyLines): number | null => {
  // The order holds the first payment's fee only, so a plan's fee isn't known here.
  const oneCharge = order.buyerTotalCents ?? order.totalCents;
  if (money.dueMinor > 0 || (oneCharge !== undefined && money.paidMinor !== oneCharge)) {
    return null;
  }
  return feeHeld(
    order.stripeApplicationFeeAmountCents ?? order.applicationFeeAmountCents ?? 0,
    order.refunds,
  );
};

const doorFee = (sale: DoorSaleRecord): number | null =>
  isCardDoorPaymentMethod(sale.paymentMethod)
    ? feeHeld(Math.round(Math.max(0, sale.minglaFeeAmount ?? 0) * 100), sale.refunds)
    : 0;

const plus = (total: number | null, amount: number | null): number | null =>
  total === null || amount === null ? null : total + amount;

/**
 * One entry per currency, or null when any sale's money lines are missing: a
 * total that left a sale out would be wrong, so the caller keeps its older
 * display. `disputes` is null when the caller may not see them.
 */
export function summarizeFullPrice(input: {
  orders: readonly OrderRecord[];
  doorSales: readonly DoorSaleRecord[];
  moneyLines: ReadonlyMap<string, OrderMoneyLines> | null | undefined;
  disputes: ReadonlyMap<string, OrderDisputes> | null | undefined;
}): FullPriceMoney[] | null {
  const lines = input.moneyLines;
  if (lines === null || lines === undefined) return null;
  const sales = [
    // Never paid and nothing given back: not a sale.
    ...input.orders
      .filter((order) => order.status !== "cancelled" || order.refunds.length > 0)
      .map((order) => ({ id: order.id, door: false, method: order.paymentMethod as PayMethod, fee: (money: OrderMoneyLines) => orderFee(order, money) })),
    ...input.doorSales.map((sale) => ({ id: sale.id, door: true, method: sale.paymentMethod as PayMethod, fee: () => doorFee(sale) })),
  ];

  const byCurrency = new Map<string, FullPriceMoney>();
  for (const sale of sales) {
    const money = lines.get(sale.id);
    if (money === undefined) return null;
    if (money.paidMinor === 0 && money.totalMinor > 0) continue;
    const sum: FullPriceMoney = byCurrency.get(money.currency) ?? {
      currency: money.currency,
      paidBy: {},
      onlinePaidMinor: 0,
      doorPaidMinor: 0,
      fullPriceMinor: 0,
      discountsMinor: 0,
      serviceMinor: 0,
      feesAndTaxMinor: 0,
      tipsMinor: 0,
      stillToPayMinor: 0,
      buyersPaidMinor: 0,
      refundsMinor: 0,
      disputesMinor: 0,
      minglaFeeMinor: 0,
      youGetMinor: 0,
    };

    // A sale ends at zero, never below: what comes off is at most what is left.
    let left = money.paidMinor;
    const takeOff = (amount: number): number => {
      const taken = Math.min(Math.max(0, amount), left);
      left -= taken;
      return taken;
    };
    const refunds = takeOff(money.refundedMinor);
    // The server names every order the caller may read, with zeros when undisputed.
    const disputed = input.disputes?.get(sale.id)?.disputedMinor ?? null;
    const disputes = disputed === null ? null : takeOff(disputed);
    const fee = money.paidMinor === 0 ? 0 : sale.fee(money);
    const minglaFee = fee === null ? null : takeOff(fee);

    byCurrency.set(money.currency, {
      currency: money.currency,
      paidBy: money.paidMinor === 0
        ? sum.paidBy
        : { ...sum.paidBy, [sale.method]: (sum.paidBy[sale.method] ?? 0) + money.paidMinor },
      onlinePaidMinor: sum.onlinePaidMinor + (sale.door ? 0 : money.paidMinor),
      doorPaidMinor: sum.doorPaidMinor + (sale.door ? money.paidMinor : 0),
      fullPriceMinor: sum.fullPriceMinor + money.listMinor,
      discountsMinor: sum.discountsMinor + money.reductionMinor,
      serviceMinor: sum.serviceMinor + money.serviceMinor,
      feesAndTaxMinor: sum.feesAndTaxMinor + money.feesAndTaxMinor,
      tipsMinor: sum.tipsMinor + money.tipMinor,
      stillToPayMinor: sum.stillToPayMinor + (money.totalMinor - money.paidMinor),
      buyersPaidMinor: sum.buyersPaidMinor + money.paidMinor,
      refundsMinor: sum.refundsMinor + refunds,
      disputesMinor: plus(sum.disputesMinor, disputes),
      minglaFeeMinor: plus(sum.minglaFeeMinor, minglaFee),
      youGetMinor: plus(
        sum.youGetMinor,
        disputes === null || minglaFee === null ? null : left,
      ),
    });
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export interface FullPriceRow {
  key: string;
  label: string;
  amountMinor: number | null;
  minus: boolean;
  total: boolean;
}

/** The one order and wording of these lines, for the screen and the CSV. */
export function fullPriceRows(money: FullPriceMoney): FullPriceRow[] {
  const row = (
    key: string,
    label: string,
    amountMinor: number | null,
    minus = false,
    total = false,
  ): FullPriceRow => ({ key, label, amountMinor, minus, total });
  return [
    row("fullPrice", "At full price", money.fullPriceMinor),
    row("discounts", "Discounts", money.discountsMinor, true),
    ...(money.serviceMinor > 0 ? [row("service", "Service charge", money.serviceMinor)] : []),
    ...(money.feesAndTaxMinor > 0
      ? [row("feesAndTax", "Fees and tax buyers paid", money.feesAndTaxMinor)]
      : []),
    ...(money.tipsMinor > 0 ? [row("tips", "Tips", money.tipsMinor)] : []),
    ...(money.stillToPayMinor > 0
      ? [row("stillToPay", "Still to be paid", money.stillToPayMinor, true)]
      : []),
    row("buyersPaid", "Buyers paid", money.buyersPaidMinor, false, true),
    row("refunds", "Refunds", money.refundsMinor, true),
    row("disputes", "Disputes", money.disputesMinor, true),
    row("minglaFee", "Mingla fee", money.minglaFeeMinor, true),
    row("youGet", "You get", money.youGetMinor, false, true),
  ];
}

const PAID_BY_LABELS: ReadonlyArray<readonly [PayMethod, string]> = [
  ["card", "Card (online)"],
  ["apple_pay", "Apple Pay"],
  ["google_pay", "Google Pay"],
  ["free", "Free (online)"],
  ["cash", "Cash (door)"],
  ["pay_code", "Buyer's phone (door)"],
  ["tap_to_pay", `${TAP_TO_PAY_SHORT} (door)`],
  ["card_reader", "Card reader (door)"],
  ["manual", "Manual (door)"],
];

/** How buyers paid, before refunds. The rows add up to "Buyers paid". */
export function paidByRows(money: FullPriceMoney): Array<{ key: string; label: string; amountMinor: number }> {
  return PAID_BY_LABELS.flatMap(([key, label]) => {
    const amountMinor = money.paidBy[key] ?? 0;
    return amountMinor === 0 ? [] : [{ key, label, amountMinor }];
  });
}

/** The figures as the lines at the top of the reconciliation CSV. */
export function fullPriceCsvLines(all: readonly FullPriceMoney[] | null): string[] {
  return (all ?? []).flatMap((money) => {
    const amount = (minor: number): string => `${majorFromMinor(minor, money.currency).toFixed(2)} ${money.currency}`;
    return fullPriceRows(money).flatMap((row) => [
      `# ${row.label}: ${
        row.amountMinor === null ? "not available" : `${row.minus && row.amountMinor > 0 ? "-" : ""}${amount(row.amountMinor)}`
      }`,
      ...(row.key === "buyersPaid"
        ? paidByRows(money).map((way) => `# Paid by ${way.label}: ${amount(way.amountMinor)}`)
        : []),
    ]);
  });
}

export interface EventPayoutMoney {
  minglaFeeCents: number;
  disputesCents: number;
  hostGetsCents: number;
  bankFeeCents: number;
  provider: PayoutScreenReleaseDTO["provider"] | null;
}

/** One event's payouts, in the event's own currency only: two currencies never share a sum. */
export function eventPayoutMoney(
  releases: readonly PayoutScreenReleaseDTO[] | undefined,
  eventId: string | undefined,
  currency: string | null,
): EventPayoutMoney | null {
  const rows = (releases ?? []).filter(
    (row) =>
      row.eventId === eventId &&
      (currency === null || row.currency.toUpperCase() === currency.toUpperCase()),
  );
  if (rows.length === 0) return null;
  const sum = (pick: (row: PayoutScreenReleaseDTO) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0);
  return {
    minglaFeeCents: sum((row) => row.minglaFeeCents),
    disputesCents: sum((row) => row.disputedCents),
    hostGetsCents: sum((row) => row.netReleaseCents),
    bankFeeCents: sum((row) => row.transferFeeCents + row.stampDutyCents),
    provider: rows[0]?.provider ?? null,
  };
}
