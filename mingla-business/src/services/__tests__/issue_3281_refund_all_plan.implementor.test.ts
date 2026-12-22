/**
 * issue #3281 (bundle 5) — "Refund all & change" refunds only what refund-order
 * can refund.
 *
 *   P1-P8  planRefundAll sorts the ticket holders: comps → guestList, cash /
 *          manual door sales → door (pay code and Tap to Pay are card orders),
 *          nothing above 0 cents left → free, otherwise refundable; refunded
 *          and cancelled orders hold nothing.
 *   B1-B3  refundAllBlock: a dropped date is blocked by the guest list; a time
 *          change is not; free and door orders block both.
 *   R1-R4  refundAllEventOrders (supabase functions.invoke mocked) invokes
 *          refund-order only for refundable orders and never sends a 0-cent
 *          line; refund_lines_required reads as plain words.
 *
 * FAILS-ON-REVERT: refundAllEventOrders back to its own status filter → R1/R2
 * (comp, free and cash orders are invoked); dropping the 0-cent line filter in
 * fullRefundLines → R3; the refund_lines_required case → R4.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

type InvokeResult = { data: unknown; error: unknown };
const mockInvoke = jest.fn<(name: string, options: { body: Record<string, unknown> }) => Promise<InvokeResult>>();

jest.mock("../supabase", () => ({
  supabase: {
    functions: {
      invoke: (name: string, options: { body: Record<string, unknown> }) =>
        mockInvoke(name, options),
    },
  },
}));

import type { OrderLineRecord, OrderRecord } from "../../store/orderStore";
import { planRefundAll, refundAllBlock } from "../refundAllPlan";
import { issueOrderRefund, refundAllEventOrders, type RefundOrderError } from "../orderRefundService";

const line = (id: string, unit: number, quantity = 1, extra: Partial<OrderLineRecord> = {}): OrderLineRecord => ({
  orderLineItemId: id,
  ticketTypeId: `tt-${id}`,
  ticketNameAtPurchase: "Ticket",
  unitPriceGbpAtPurchase: unit,
  isFreeAtPurchase: unit === 0,
  quantity,
  refundedQuantity: 0,
  refundedAmountGbp: 0,
  ...extra,
});

const order = (id: string, extra: Partial<OrderRecord> = {}): OrderRecord =>
  ({
    id,
    eventId: "event-1",
    brandId: "brand-1",
    buyer: { name: `Buyer ${id}`, email: `${id}@example.com`, phone: "", marketingOptIn: false },
    lines: [line(`${id}-l1`, 20)],
    totalGbpAtPurchase: 20,
    currency: "GBP",
    paymentMethod: "card",
    paidAt: "2026-12-01T10:00:00.000Z",
    status: "paid",
    refundedAmountGbp: 0,
    refunds: [],
    cancelledAt: null,
    source: "online_checkout",
    ...extra,
  }) as OrderRecord;

const paid = order("paid");
const partial = order("partial", {
  status: "refunded_partial",
  lines: [line("partial-l1", 15, 3, { refundedQuantity: 1, refundedAmountGbp: 15 })],
});
const comp = order("comp", {
  source: "comp",
  paymentMethod: "free",
  lines: [line("comp-l1", 0, 2)],
});
const freeOnline = order("free", { paymentMethod: "free", lines: [line("free-l1", 0, 2)] });
const withFreeAddOn = order("addon", {
  lines: [
    line("addon-paid", 25),
    line("addon-offer", 0, 1, { freeWithOrderLineItemId: "addon-paid" }),
    // a 0-priced add-on line with no offer link
    line("addon-zero", 0),
  ],
});
const cashDoor = order("cash", { source: "door_sale", paymentMethod: "cash" });
const manualDoor = order("manual", { source: "door_sale", paymentMethod: "manual" });
const payCodeDoor = order("paycode", { source: "online_checkout", paymentMethod: "pay_code" });
const tapDoor = order("tap", { source: "online_checkout", paymentMethod: "tap_to_pay" });
const refunded = order("refunded", { status: "refunded_full" });
const cancelled = order("cancelled", { status: "cancelled" });
const refundedComp = order("refunded-comp", { source: "comp", status: "cancelled" });

const ids = (orders: OrderRecord[]): string[] => orders.map((o) => o.id);

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (_name, options) => ({
    data: {
      refund_id: `refund-${String(options.body.order_id)}`,
      order_id: options.body.order_id,
      amount_cents: 100,
      currency: "GBP",
      status: "succeeded_positive",
      application_fee_refund_status: "succeeded_positive",
      buyer_refund_status: "succeeded",
      stripe_refund_id: "re_1",
    },
    error: null,
  }));
});

describe("#3281 planRefundAll", () => {
  test("P1 a paid card order and a part-refunded one are refundable", () => {
    expect(planRefundAll([paid, partial])).toEqual({
      refundable: [paid, partial],
      guestList: 0,
      free: 0,
      door: 0,
    });
  });

  test("P2 a guest-list comp counts as guest list, never refundable", () => {
    const plan = planRefundAll([comp, paid]);
    expect(plan.guestList).toBe(1);
    expect(ids(plan.refundable)).toEqual(["paid"]);
  });

  test("P3 a free online order (nothing above 0 cents) is free, not refundable", () => {
    const plan = planRefundAll([freeOnline]);
    expect(plan).toEqual({ refundable: [], guestList: 0, free: 1, door: 0 });
  });

  test("P4 a paid order with free add-on lines is refundable (the paid line carries it)", () => {
    expect(ids(planRefundAll([withFreeAddOn]).refundable)).toEqual(["addon"]);
  });

  test("P5 cash and manual door sales are door; pay code and Tap to Pay are card orders", () => {
    const plan = planRefundAll([cashDoor, manualDoor, payCodeDoor, tapDoor]);
    expect(plan.door).toBe(2);
    expect(ids(plan.refundable)).toEqual(["paycode", "tap"]);
  });

  test("P6 refunded and cancelled orders hold no tickets and count nowhere", () => {
    expect(planRefundAll([refunded, cancelled, refundedComp])).toEqual({
      refundable: [],
      guestList: 0,
      free: 0,
      door: 0,
    });
  });

  test("P7 a part-refunded order whose paid lines are all refunded is free", () => {
    const spent = order("spent", {
      status: "refunded_partial",
      lines: [
        line("spent-paid", 20, 1, { refundedQuantity: 1, refundedAmountGbp: 20 }),
        line("spent-free", 0, 1, { freeWithOrderLineItemId: "spent-paid" }),
      ],
    });
    expect(planRefundAll([spent])).toEqual({ refundable: [], guestList: 0, free: 1, door: 0 });
  });

  test("P8 a free door sale is door (only the door refund path touches it)", () => {
    const freeDoor = order("free-door", { source: "door_sale", paymentMethod: "free", lines: [line("fd", 0)] });
    expect(planRefundAll([freeDoor])).toEqual({ refundable: [], guestList: 0, free: 0, door: 1 });
  });
});

describe("#3281 refundAllBlock", () => {
  test("B1 a dropped date is blocked by the guest list, a time change is not", () => {
    const plan = planRefundAll([comp, paid]);
    expect(refundAllBlock(plan, true)).toBe("guest_list");
    expect(refundAllBlock(plan, false)).toBeNull();
  });

  test("B2 free bookings and cash door sales block both", () => {
    expect(refundAllBlock(planRefundAll([paid, freeOnline]), false)).toBe("orders");
    expect(refundAllBlock(planRefundAll([paid, cashDoor]), true)).toBe("orders");
    // the guest list is named first when both block a dropped date
    expect(refundAllBlock(planRefundAll([comp, cashDoor]), true)).toBe("guest_list");
  });

  test("B3 only refundable buyers: refund-all can finish", () => {
    expect(refundAllBlock(planRefundAll([paid, partial, payCodeDoor, refunded]), true)).toBeNull();
  });
});

describe("#3281 refundAllEventOrders", () => {
  const sentOrders = (): string[] =>
    mockInvoke.mock.calls.map((call) => String(call[1].body.order_id));
  const sentLines = (orderId: string): Array<Record<string, unknown>> =>
    (mockInvoke.mock.calls.find((call) => call[1].body.order_id === orderId)?.[1].body
      .lines ?? []) as Array<Record<string, unknown>>;

  test("R1 invokes refund-order only for refundable orders", async () => {
    const result = await refundAllEventOrders(
      [paid, comp, freeOnline, cashDoor, manualDoor, payCodeDoor, tapDoor, refunded, cancelled, partial],
      "Moving the event to a new date",
    );
    expect(sentOrders()).toEqual(["paid", "paycode", "tap", "partial"]);
    expect(mockInvoke.mock.calls.every((call) => call[0] === "refund-order")).toBe(true);
    expect(result).toEqual({ refundedOrderIds: ["paid", "paycode", "tap", "partial"], failed: [] });
  });

  test("R2 comps only: nothing is invoked and nothing fails", async () => {
    const result = await refundAllEventOrders([comp, comp], "Moving the event to a new date");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(result).toEqual({ refundedOrderIds: [], failed: [] });
  });

  test("R3 never sends a 0-cent line; the remaining paid quantity goes in full", async () => {
    await refundAllEventOrders([withFreeAddOn, partial], "Moving the event to a new date");
    expect(sentLines("addon")).toEqual([
      { order_line_item_id: "addon-paid", quantity: 1, amount_cents: 2500 },
    ]);
    expect(sentLines("partial")).toEqual([
      { order_line_item_id: "partial-l1", quantity: 2, amount_cents: 3000 },
    ]);
    for (const call of mockInvoke.mock.calls) {
      for (const l of call[1].body.lines as Array<{ amount_cents: number }>) {
        expect(l.amount_cents).toBeGreaterThan(0);
      }
    }
  });

  test("R4 refund_lines_required reads as plain words", async () => {
    const error = new Error("Edge Function returned a non-2xx status code");
    Object.assign(error, {
      context: { status: 400, text: async () => JSON.stringify({ error: "refund_lines_required" }) },
    });
    mockInvoke.mockResolvedValueOnce({ data: null, error });
    let caught: RefundOrderError | null = null;
    try {
      await issueOrderRefund({
        orderId: "o1",
        lines: [{ orderLineItemId: "l1", quantity: 1, amountCents: 100 }],
        reason: "Moving the event to a new date",
        idempotencyKey: "k1",
      });
    } catch (cause) {
      caught = cause as RefundOrderError;
    }
    expect(caught?.code).toBe("refund_lines_required");
    expect(caught?.message).toBe("This order has nothing left to refund.");
  });

  test("R5 a failure is reported per order and the rest still refund", async () => {
    const error = new Error("Edge Function returned a non-2xx status code");
    Object.assign(error, {
      context: { status: 502, text: async () => JSON.stringify({ error: "stripe_declined" }) },
    });
    mockInvoke.mockResolvedValueOnce({ data: null, error });
    const result = await refundAllEventOrders([paid, comp, partial], "Moving the event to a new date");
    expect(result.refundedOrderIds).toEqual(["partial"]);
    expect(result.failed).toEqual([
      { orderId: "paid", buyerName: "Buyer paid", error: "The refund was declined. Try again in a moment." },
    ]);
  });
});
