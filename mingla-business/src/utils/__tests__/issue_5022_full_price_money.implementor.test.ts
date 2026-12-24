/**
 * #5022: an event's money starts at full price and ends at what the host gets.
 * FAILS ON REVERT: start from what buyers paid, drop the per-sale floor at
 * zero, or share one total between currencies.
 */
import { describe, expect, test } from "@jest/globals";
import type { OrderDisputes, OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

import type { OrderRecord } from "../../store/orderStore";
import type { DoorSaleRecord } from "../../types/doorSales";
import { eventPayoutMoney, fullPriceRows, paidByRows, summarizeFullPrice, type FullPriceMoney } from "../fullPriceMoney";
import type { PayoutScreenReleaseDTO } from "../payoutScreen";
import { serializeGuestsToCsv } from "../guestCsvExport";
import { computeReconciliation } from "../reconciliation";

const order = (id: string, patch: Partial<OrderRecord> = {}): OrderRecord => ({
  id,
  eventId: "event-1",
  brandId: "brand-1",
  buyer: { name: "Ada", email: "ada@example.com", phone: "", marketingOptIn: false },
  lines: [],
  totalGbpAtPurchase: 80,
  currency: "USD",
  paymentMethod: "card",
  paidAt: "2028-05-01T10:00:00.000Z",
  status: "paid",
  refundedAmountGbp: 0,
  refunds: [],
  cancelledAt: null,
  lastSeenEventUpdatedAt: "2028-05-01T10:00:00.000Z",
  ...patch,
});

const lines = (id: string, patch: Partial<OrderMoneyLines> = {}): [string, OrderMoneyLines] => [id, {
  version: 1,
  kind: "ticket",
  id,
  currency: "USD",
  status: "paid",
  listMinor: 10_000,
  reductions: [{ name: "Harmattan ten", code: null, amountMinor: 2_000 }],
  reductionMinor: 2_000,
  itemsMinor: 8_000,
  serviceMinor: 0,
  feesAndTaxMinor: 0,
  tipMinor: 0,
  totalMinor: 8_000,
  paidMinor: 8_000,
  dueMinor: 0,
  refundedMinor: 0,
  nextPayment: null,
  ...patch,
}];

const none: OrderDisputes = { openMinor: 0, lostMinor: 0, disputedMinor: 0 };
const run = (
  orders: OrderRecord[],
  money: [string, OrderMoneyLines][],
  disputes: [string, OrderDisputes][] | null = orders.map((o) => [o.id, none]),
  doorSales: DoorSaleRecord[] = [],
): FullPriceMoney[] | null =>
  summarizeFullPrice({
    orders,
    doorSales,
    moneyLines: new Map(money),
    disputes: disputes === null ? null : new Map(disputes),
  });

const equation = (m: FullPriceMoney): void => {
  expect(m.fullPriceMinor - m.discountsMinor + m.serviceMinor + m.feesAndTaxMinor +
    m.tipsMinor - m.stillToPayMinor).toBe(m.buyersPaidMinor);
  if (m.youGetMinor !== null) {
    expect(m.buyersPaidMinor - m.refundsMinor - (m.disputesMinor ?? 0) - (m.minglaFeeMinor ?? 0))
      .toBe(m.youGetMinor);
  }
};

describe("#5022 full price down to what the host gets", () => {
  test("the worked example: 100 − 20 = 80, then − 20", () => {
    const [m] = run([order("a", { status: "refunded_partial" })], [lines("a", { refundedMinor: 2_000 })])!;
    expect(m).toMatchObject({
      fullPriceMinor: 10_000, discountsMinor: 2_000, buyersPaidMinor: 8_000,
      refundsMinor: 2_000, youGetMinor: 6_000,
    });
    equation(m);
  });

  test("a sale refunded in full counts at full price first and ends at 0, never below", () => {
    const [m] = run(
      [order("a", { status: "refunded_full", stripeApplicationFeeAmountCents: 400 })],
      [lines("a", { refundedMinor: 8_000 })],
      // The same money is also disputed: it can only leave once.
      [["a", { openMinor: 0, lostMinor: 8_000, disputedMinor: 8_000 }]],
    )!;
    expect(m).toMatchObject({
      fullPriceMinor: 10_000, buyersPaidMinor: 8_000, refundsMinor: 8_000,
      disputesMinor: 0, minglaFeeMinor: 0, youGetMinor: 0,
    });
    equation(m);
  });

  test("one bad sale never eats another sale's money", () => {
    const [m] = run(
      [order("a"), order("b")],
      [lines("a", { refundedMinor: 8_000 }), lines("b")],
      [["a", { openMinor: 8_000, lostMinor: 0, disputedMinor: 8_000 }], ["b", none]],
    )!;
    expect(m.youGetMinor).toBe(8_000);
    equation(m);
  });

  test("naira and dollars never share a total", () => {
    const both = run(
      [order("a"), order("b", { currency: "NGN" })],
      [lines("a"), lines("b", { currency: "NGN", listMinor: 500_000, reductions: [], reductionMinor: 0, totalMinor: 500_000, paidMinor: 500_000 })],
    )!;
    expect(both.map((m) => [m.currency, m.buyersPaidMinor])).toEqual([["NGN", 500_000], ["USD", 8_000]]);
    both.forEach(equation);
  });

  test("fees, tax, service, tips and a part-paid plan all keep the sum true", () => {
    const [m] = run([order("a")], [lines("a", {
      serviceMinor: 300, feesAndTaxMinor: 700, tipMinor: 500, totalMinor: 9_500, paidMinor: 4_000, dueMinor: 5_500,
    })])!;
    expect(m.stillToPayMinor).toBe(5_500);
    expect(m.minglaFeeMinor).toBeNull(); // a plan's fee isn't on the order
    expect(m.youGetMinor).toBeNull();
    equation(m);
  });

  test("missing money lines give no answer rather than a wrong one", () => {
    expect(run([order("a"), order("b")], [lines("a")])).toBeNull();
    expect(summarizeFullPrice({ orders: [order("a")], doorSales: [], moneyLines: undefined, disputes: null })).toBeNull();
  });

  test("unknown disputes and an unconfirmed fee refund are not shown as zero", () => {
    const [m] = run([order("a")], [lines("a")], null)!;
    expect(m.disputesMinor).toBeNull();
    expect(m.youGetMinor).toBeNull();
    const refund = { id: "r", orderId: "a", amountGbp: 20, reason: "asked", refundedAt: "", lines: [], applicationFeeRefundedCents: null };
    const [n] = run(
      [order("a", { stripeApplicationFeeAmountCents: 400, refunds: [refund] })],
      [lines("a", { refundedMinor: 2_000 })],
    )!;
    expect(n.minglaFeeMinor).toBeNull();
  });

  test("an order never paid is not a sale", () => {
    expect(run([order("a", { status: "cancelled" })], [])).toEqual([]);
  });

  test("the rows read in one order, with 'Buyers paid' as the order total", () => {
    const [m] = run([order("a")], [lines("a")])!;
    expect(fullPriceRows(m).map((row) => row.label)).toEqual([
      "At full price", "Discounts", "Buyers paid", "Refunds", "Disputes", "Mingla fee", "You get",
    ]);
  });
});

describe("#5022 how buyers paid adds up to Buyers paid", () => {
  const sumOf = (m: FullPriceMoney): number => paidByRows(m).reduce((total, row) => total + row.amountMinor, 0);
  const door = {
    id: "d", eventId: "event-1", brandId: "brand-1", ticketTypeId: "t", recordedBy: "u", buyerName: "", buyerEmail: "",
    buyerPhone: "", paymentMethod: "cash", currency: "USD", lines: [], totalGbpAtSale: 60, refundedAmountGbp: 0,
    status: "completed", refunds: [], notes: "", recordedAt: "2028-05-01T10:00:00.000Z",
  } as unknown as DoorSaleRecord;

  test("the rows are before refunds, and refunds come off once, below", () => {
    const [m] = run(
      [order("a", { status: "refunded_partial" }), order("b", { status: "refunded_full", paymentMethod: "apple_pay" })],
      [lines("a", { refundedMinor: 2_000 }), lines("b", { refundedMinor: 8_000 }), lines("d")],
      undefined,
      [door],
    )!;
    expect(paidByRows(m).map((row) => [row.label, row.amountMinor])).toEqual([
      ["Card (online)", 8_000], ["Apple Pay", 8_000], ["Cash (door)", 8_000],
    ]);
    expect(sumOf(m)).toBe(m.buyersPaidMinor);
    expect(m.onlinePaidMinor + m.doorPaidMinor).toBe(m.buyersPaidMinor);
    expect(m.doorPaidMinor).toBe(8_000);
  });

  test("each currency has its own rows, and a free order adds none", () => {
    const both = run(
      [order("a"), order("b", { currency: "NGN" }), order("c", { paymentMethod: "free" })],
      [
        lines("a"),
        lines("b", { currency: "NGN", listMinor: 500_000, reductions: [], reductionMinor: 0, totalMinor: 500_000, paidMinor: 500_000 }),
        lines("c", { reductions: [{ name: "Guest", code: null, amountMinor: 10_000 }], reductionMinor: 10_000, itemsMinor: 0, totalMinor: 0, paidMinor: 0 }),
      ],
    )!;
    expect(both.map((m) => [m.currency, sumOf(m), paidByRows(m).length])).toEqual([["NGN", 500_000, 1], ["USD", 8_000, 1]]);
    both.forEach((m) => expect(sumOf(m)).toBe(m.buyersPaidMinor));
  });

  const reconcile = (money: Map<string, OrderMoneyLines> | undefined) => computeReconciliation({
    eventId: "event-1", status: "live", eventName: "Night", currency: "USD",
    orderEntries: [order("a"), order("b", { currency: "NGN" })], doorEntries: [], scanEntries: [],
    moneyLines: money, disputes: new Map([["a", none], ["b", none]]),
  });
  const naira = lines("b", { currency: "NGN", totalMinor: 8_000 });

  test("a naira order with its own section is not reported as left out", () => {
    const summary = reconcile(new Map([lines("a"), naira]));
    expect(summary.fullPriceMoney?.map((m) => m.currency)).toEqual(["NGN", "USD"]);
    expect(summary.currencyMismatches).toEqual([]);
    expect(JSON.stringify(summary.discrepancies)).not.toContain("excluded");
    const csv = serializeGuestsToCsv([], { ...summary, eventName: "Night" } as never);
    expect(csv).toContain("# Paid by Card (online): 80.00 NGN");
    expect(csv).toContain("# Paid by Card (online): 80.00 USD");
    expect(csv).not.toMatch(/# Revenue: gross/);
  });

  test("when the naira order really is left out, it still says so", () => {
    const summary = reconcile(undefined);
    expect(summary.fullPriceMoney).toBeNull();
    expect(summary.currencyMismatches).toHaveLength(1);
    expect(JSON.stringify(summary.discrepancies)).toContain("NGN order excluded");
  });
});

describe("#5022 guest CSV money columns", () => {
  const row = {
    kind: "order" as const, id: "order:a", name: "Ada", email: "ada@example.com", orderId: "a", order: order("a"),
  };
  const cells = (csv: string): string[][] =>
    csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l !== "" && !l.startsWith("#")).map((l) => l.split(","));

  test("full price, discounts and buyers paid come from the server's lines", () => {
    const [head, body] = cells(serializeGuestsToCsv([row] as never, undefined, undefined, undefined, undefined, new Map([lines("a")])));
    const value = (name: string): string => body[head.indexOf(name)];
    expect([value("Full price"), value("Discounts"), value("Buyers paid")]).toEqual(["100.00", "20.00", "80.00"]);
  });

  test("an order with no lines has blank cells, never a guess", () => {
    const [head, body] = cells(serializeGuestsToCsv([row] as never));
    expect(body[head.indexOf("Full price")]).toBe("");
    expect(body[head.indexOf("Buyers paid")]).toBe("");
  });
});

describe("#5022 an event's payouts", () => {
  const release = (currency: string, netReleaseCents: number, eventId = "e1"): PayoutScreenReleaseDTO =>
    ({ eventId, currency, netReleaseCents, minglaFeeCents: 10, disputedCents: 1, transferFeeCents: 2, stampDutyCents: 3, provider: "stripe" }) as PayoutScreenReleaseDTO;

  test("adds up the event's own payouts, whatever the letter case of the currency", () => {
    expect(eventPayoutMoney([release("usd", 6909), release("USD", 100), release("USD", 999, "e2")], "e1", "USD")).toEqual({
      minglaFeeCents: 20, disputesCents: 2, hostGetsCents: 7009, bankFeeCents: 10, provider: "stripe",
    });
  });
  test("a naira payout never joins a dollar sum", () => {
    expect(eventPayoutMoney([release("USD", 6909), release("NGN", 167275000)], "e1", "USD")?.hostGetsCents).toBe(6909);
  });
  test("nothing to show is null, not zero", () => {
    expect(eventPayoutMoney([release("NGN", 5)], "e1", "USD")).toBeNull();
    expect(eventPayoutMoney(undefined, "e1", "USD")).toBeNull();
  });
});
