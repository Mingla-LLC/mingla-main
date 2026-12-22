/**
 * issue #3281 (bundle 5) — "Refund all & change" refunds only what refund-order
 * can refund, and blocks a schedule save only where the server would refuse.
 *
 *   P1-P10 planRefundAll: paid card orders (pay code, Tap to Pay too) are
 *          refundable; comps, door sales (cash, card reader, marked as paid)
 *          and free bookings are residual holders with the dates their live
 *          passes admit; a paid order's £0 ticket lines are a residual too
 *          (refund-order voids only the lines it is sent); refunded and
 *          cancelled orders hold nothing.
 *   V1-V7  scheduleSaveVerdict / holdsRemovedDate / refundsConfirmed: block
 *          only a residual that holds a removed date (unknown days = every
 *          date); nothing removed never blocks; buyers → refund_all; nobody
 *          to refund → no_refund.
 *   R1-R5  refundAllEventOrders (supabase functions.invoke mocked) invokes
 *          refund-order only for refundable orders and never sends a 0-cent
 *          line; refund_lines_required reads as plain words.
 *
 * FAILS-ON-REVERT: refundAllEventOrders back to its own status filter → R1/R2
 * (comp, free and cash orders are invoked); dropping the 0-cent line filter in
 * fullRefundLines → R3; the refund_lines_required case → R4; the free_tickets
 * residual → P9/V4; "unknown days = every date" → V3; the removal check in
 * holdsRemovedDate → V1/V2.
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
import { holdsRemovedDate, planRefundAll, refundsConfirmed, scheduleSaveVerdict } from "../refundAllPlan";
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
const compFields: Partial<OrderRecord> = {
  source: "comp",
  paymentMethod: "free",
  lines: [line("comp-l1", 0, 2)],
};
const comp = order("comp", compFields);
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
const cardReaderDoor = order("reader", { source: "door_sale", paymentMethod: "card_reader" });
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


const pass = (eventDateIds: string[], extra: Record<string, unknown> = {}) => ({
  ticketId: `t-${eventDateIds.join("-") || "any"}`,
  eventDateIds,
  status: "valid",
  usedAt: null,
  ...extra,
});

const removing = (days: string[], dayOf: Record<string, string> | null) => ({
  days: new Set(days),
  dayOfDateId: dayOf === null ? null : new Map(Object.entries(dayOf)),
});

const DAYS = { d_fri: "2099-12-18", d_sat: "2099-12-19", d_sun: "2099-12-20" };

const kinds = (plan: ReturnType<typeof planRefundAll>): Array<[string, string]> =>
  plan.residual.map((r) => [r.order.id, r.kind]);

describe("#3281 planRefundAll", () => {
  test("P1 a paid card order and a part-refunded one are refundable; nothing is residual", () => {
    expect(planRefundAll([paid, partial])).toEqual({ refundable: [paid, partial], residual: [] });
  });

  test("P2 a guest-list comp is a residual holder, never refundable", () => {
    const plan = planRefundAll([comp, paid]);
    expect(kinds(plan)).toEqual([["comp", "guest_list"]]);
    expect(ids(plan.refundable)).toEqual(["paid"]);
  });

  test("P3 a free online order (nothing above 0 cents) is a free residual", () => {
    const plan = planRefundAll([freeOnline]);
    expect(plan.refundable).toEqual([]);
    expect(kinds(plan)).toEqual([["free", "free"]]);
  });

  test("P4 an offer line (free with a paid line) is voided with the paid one: no residual", () => {
    const offerOnly = order("offer", {
      lines: [line("offer-paid", 25), line("offer-free", 0, 1, { freeWithOrderLineItemId: "offer-paid" })],
    });
    expect(planRefundAll([offerOnly])).toEqual({ refundable: [offerOnly], residual: [] });
  });

  test("P5 cash, manual and card reader door sales are door; pay code and Tap to Pay are card orders", () => {
    const plan = planRefundAll([cashDoor, manualDoor, cardReaderDoor, payCodeDoor, tapDoor]);
    expect(kinds(plan)).toEqual([
      ["cash", "door"],
      ["manual", "door"],
      ["reader", "door"],
    ]);
    expect(ids(plan.refundable)).toEqual(["paycode", "tap"]);
  });

  test("P6 refunded and cancelled orders hold no tickets and count nowhere", () => {
    expect(planRefundAll([refunded, cancelled, refundedComp])).toEqual({ refundable: [], residual: [] });
  });

  test("P7 a part-refunded order whose paid lines are all refunded is free", () => {
    const spent = order("spent", {
      status: "refunded_partial",
      lines: [
        line("spent-paid", 20, 1, { refundedQuantity: 1, refundedAmountGbp: 20 }),
        line("spent-free", 0, 1, { freeWithOrderLineItemId: "spent-paid" }),
      ],
    });
    expect(planRefundAll([spent]).refundable).toEqual([]);
    expect(kinds(planRefundAll([spent]))).toEqual([["spent", "free"]]);
  });

  test("P8 a free door sale is door (only the door refund path touches it)", () => {
    const freeDoor = order("free-door", { source: "door_sale", paymentMethod: "free", lines: [line("fd", 0)] });
    expect(kinds(planRefundAll([freeDoor]))).toEqual([["free-door", "door"]]);
  });

  test("P9 a paid order with a live £0 ticket line: refundable for its paid line AND a residual for the £0 tickets", () => {
    const mixed = order("mixed", {
      lines: [line("m-paid", 25), line("m-zero", 0, 2)],
      ticketDays: [
        pass(["d_fri"], { ticketTypeId: "tt-m-paid" }),
        pass(["d_sun"], { ticketTypeId: "tt-m-zero" }),
        pass(["d_sun"], { ticketTypeId: "tt-m-zero", ticketId: "t2" }),
      ],
    });
    const plan = planRefundAll([mixed]);
    expect(ids(plan.refundable)).toEqual(["mixed"]);
    expect(plan.residual).toEqual([
      { order: mixed, kind: "free_tickets", tickets: 2, eventDateIds: ["d_sun"] },
    ]);
    // the same £0 line holding no live pass (an add-on, or already void) survives as nothing
    const addOn = order("addon2", {
      lines: [line("a-paid", 25), line("a-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-a-paid" }), pass(["d_sun"], { ticketTypeId: "tt-a-zero", status: "void" })],
    });
    expect(planRefundAll([addOn]).residual).toEqual([]);
    // passes unknown: the £0 tickets count, on unknown days
    expect(planRefundAll([withFreeAddOn]).residual).toEqual([
      { order: withFreeAddOn, kind: "free_tickets", tickets: 1, eventDateIds: null },
    ]);
  });

  test("P10 a residual's days come from its live passes; none known or an any-day pass → null", () => {
    const dayBound = order("c1", { ...compFields, ticketDays: [pass(["d_fri", "d_sat"]), pass(["d_sat"], { status: "refunded" })] });
    const anyDay = order("c2", { ...compFields, ticketDays: [pass(["d_fri"]), pass([])] });
    const unknown = order("c3", { ...compFields, ticketDays: [] });
    expect(planRefundAll([dayBound, anyDay, unknown]).residual.map((r) => r.eventDateIds)).toEqual([
      ["d_fri", "d_sat"],
      null,
      null,
    ]);
  });
});

describe("#3281 scheduleSaveVerdict", () => {
  const compOn = (id: string, days: string[]): OrderRecord =>
    order(id, { ...compFields, ticketDays: [pass(days)] });

  test("V1 nothing removed (a time change, a one-occurrence move) never blocks", () => {
    expect(scheduleSaveVerdict([paid, comp, cashDoor, freeOnline], null).kind).toBe("refund_all");
    expect(scheduleSaveVerdict([comp, cashDoor], null).kind).toBe("no_refund");
    expect(scheduleSaveVerdict([comp], removing([], DAYS)).kind).toBe("no_refund");
  });

  test("V2 a residual blocks only when it holds a removed date", () => {
    const keptDay = scheduleSaveVerdict([paid, compOn("c-fri", ["d_fri"])], removing(["2099-12-20"], DAYS));
    expect(keptDay.kind).toBe("refund_all");
    const droppedDay = scheduleSaveVerdict([paid, compOn("c-sun", ["d_sun"])], removing(["2099-12-20"], DAYS));
    expect(droppedDay.kind).toBe("blocked");
    expect(droppedDay.kind === "blocked" && droppedDay.by).toBe("guest_list");
    expect(droppedDay.kind === "blocked" && droppedDay.blocking.map((r) => r.order.id)).toEqual(["c-sun"]);
  });

  test("V3 unknown days hold every date: no passes, an any-day pass, rows unknown, a date id with no row", () => {
    const sunday = removing(["2099-12-20"], DAYS);
    expect(scheduleSaveVerdict([comp], sunday).kind).toBe("blocked");
    expect(scheduleSaveVerdict([order("c", { ...compFields, ticketDays: [pass([])] })], sunday).kind).toBe("blocked");
    expect(scheduleSaveVerdict([compOn("c-fri", ["d_fri"])], removing(["2099-12-20"], null)).kind).toBe("blocked");
    expect(scheduleSaveVerdict([compOn("c-x", ["d_gone"])], sunday).kind).toBe("blocked");
  });

  test("V4 a paid order's £0 tickets on a dropped day block before any refund (Orders)", () => {
    const mixed = order("mixed", {
      lines: [line("m-paid", 25), line("m-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-m-paid" }), pass(["d_sun"], { ticketTypeId: "tt-m-zero" })],
    });
    const verdict = scheduleSaveVerdict([mixed], removing(["2099-12-20"], DAYS));
    expect(verdict.kind).toBe("blocked");
    expect(verdict.kind === "blocked" && verdict.by).toBe("orders");
    // dropping the paid ticket's day only: the £0 ticket is on a kept day
    expect(scheduleSaveVerdict([mixed], removing(["2099-12-18"], DAYS)).kind).toBe("refund_all");
  });

  test("V5 door and free holders on a removed date block with Orders; the guest list is named first", () => {
    const sunday = removing(["2099-12-20"], DAYS);
    const door = scheduleSaveVerdict([paid, cardReaderDoor], sunday);
    expect(door.kind === "blocked" && door.by).toBe("orders");
    const both = scheduleSaveVerdict([cashDoor, comp], sunday);
    expect(both.kind === "blocked" && both.by).toBe("guest_list");
  });

  test("V6 buyers only → refund_all; nobody to refund → no_refund", () => {
    expect(scheduleSaveVerdict([paid, partial, payCodeDoor, refunded], removing(["2099-12-20"], DAYS)).kind).toBe("refund_all");
    expect(scheduleSaveVerdict([refunded], null).kind).toBe("no_refund");
  });

  test("V7 refundsConfirmed: every refundable order must be one the host confirmed", () => {
    const plan = planRefundAll([paid, partial, comp]);
    expect(refundsConfirmed(plan, new Set(["paid", "partial"]))).toBe(true);
    expect(refundsConfirmed(plan, new Set(["paid", "partial", "gone"]))).toBe(true);
    expect(refundsConfirmed(plan, new Set(["paid"]))).toBe(false);
    expect(refundsConfirmed(planRefundAll([comp]), new Set())).toBe(true);
  });

  test("V8 holdsRemovedDate reads an empty removal as nothing removed", () => {
    const [residual] = planRefundAll([comp]).residual;
    expect(holdsRemovedDate(residual, null)).toBe(false);
    expect(holdsRemovedDate(residual, removing([], DAYS))).toBe(false);
    expect(holdsRemovedDate(residual, removing(["2099-12-20"], DAYS))).toBe(true);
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
