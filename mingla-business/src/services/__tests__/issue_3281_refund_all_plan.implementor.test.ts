/**
 * issue #3281 (bundle 5) — "Refund all & change" refunds only what refund-order
 * can refund, and runs only when that refunds every ticket holder in full.
 *
 *   P1-P11 planRefundAll: paid card orders (pay code, Tap to Pay too) are
 *          refundable; comps, door sales (cash, card reader, marked as paid),
 *          free bookings and free-ticket orders with paid extras are residual
 *          holders; a paid order's live £0 ticket lines are a residual too
 *          (refund-order voids only the lines it is sent); refunded and
 *          cancelled orders hold nothing.
 *   V1-V7  scheduleSaveVerdict / refundsConfirmed: ANY residual blocks (no
 *          dates involved: the acknowledged save holds the change email for
 *          everyone, so nobody may keep a ticket); buyers only → refund_all;
 *          no holder → none; the guest list is named first.
 *   R1-R5  refundAllEventOrders (supabase functions.invoke mocked), given
 *          planRefundAll's plan, invokes refund-order only for refundable
 *          orders and never sends a 0-cent line; refund_lines_required reads
 *          as plain words.
 *
 * FAILS-ON-REVERT: refundAllEventOrders back to its own status filter over
 * every order → R1/R2 (comp, free and cash orders are invoked); dropping the
 * 0-cent line filter in fullRefundLines → R3; the refund_lines_required case
 * → R4; the free_tickets residual → P9/V2; the paid_extras residual → P11/V2;
 * "any residual blocks" narrowed to one kind (or dropped) → V2/V3; the
 * guest-list-first choice → V4; refund_pending dropped from the live pass
 * statuses → P9.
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
import { planRefundAll, refundsConfirmed, scheduleSaveVerdict } from "../refundAllPlan";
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
const freeOnline = order("free", { paymentMethod: "free", totalGbpAtPurchase: 0, totalCents: 0, lines: [line("free-l1", 0, 2)] });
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
      // the order's own refunded total: every penny it took is back
      refundedAmountGbp: 20,
      refundedAmountCents: 2000,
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
    expect(plan.residual).toEqual([{ order: mixed, kind: "free_tickets", tickets: 2 }]);
    // the same £0 line holding no live pass (an add-on, or already void) survives as nothing
    const addOn = order("addon2", {
      lines: [line("a-paid", 25), line("a-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-a-paid" }), pass(["d_sun"], { ticketTypeId: "tt-a-zero", status: "void" })],
    });
    expect(planRefundAll([addOn]).residual).toEqual([]);
    // passes unknown: the £0 tickets count (safe side)
    expect(planRefundAll([withFreeAddOn]).residual).toEqual([
      { order: withFreeAddOn, kind: "free_tickets", tickets: 1 },
    ]);
    // a live pass with no ticket type could be a £0 ticket: counted
    const untyped = order("untyped", {
      lines: [line("u-paid", 25), line("u-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: null })],
    });
    expect(planRefundAll([untyped]).residual).toEqual([{ order: untyped, kind: "free_tickets", tickets: 1 }]);
    // refund_pending is still live
    const pending = order("pending", {
      lines: [line("p-paid", 25), line("p-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-p-zero", status: "refund_pending" })],
    });
    expect(planRefundAll([pending]).residual).toEqual([{ order: pending, kind: "free_tickets", tickets: 1 }]);
  });

  test("P11 a free-ticket order that still holds money (paid extras) is paid_extras, never free; refunded back to 0 it is free", () => {
    const extras = order("extras", { paymentMethod: "card", lines: [line("x", 0)], totalGbpAtPurchase: 12, totalCents: 1200 });
    expect(kinds(planRefundAll([extras]))).toEqual([["extras", "paid_extras"]]);
    expect(planRefundAll([extras]).refundable).toEqual([]);
    const extrasBack = order("extras-back", {
      paymentMethod: "card",
      lines: [line("xb", 0)],
      totalCents: 1200,
      refundedAmountCents: 1200,
    });
    expect(kinds(planRefundAll([extrasBack]))).toEqual([["extras-back", "free"]]);
  });
});

describe("#3281 scheduleSaveVerdict: refund-all runs only when it refunds every holder in full", () => {
  const compOn = (id: string, days: string[]): OrderRecord =>
    order(id, { ...compFields, ticketDays: [pass(days)] });
  const extras = order("extras", { paymentMethod: "card", lines: [line("x", 0)], totalGbpAtPurchase: 12, totalCents: 1200 });
  const mixed = order("mixed", {
    lines: [line("m-paid", 25), line("m-zero", 0)],
    ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-m-paid" }), pass(["d_sun"], { ticketTypeId: "tt-m-zero" })],
  });

  test("V1 buyers only (card, pay code, Tap to Pay, part refunded) → refund_all", () => {
    const verdict = scheduleSaveVerdict([paid, partial, payCodeDoor, tapDoor, refunded, cancelled]);
    expect(verdict.kind).toBe("refund_all");
    expect(ids(verdict.plan.refundable)).toEqual(["paid", "partial", "paycode", "tap"]);
  });

  test("V2 every residual kind blocks beside a buyer, wherever its tickets are", () => {
    const cases: Array<[OrderRecord, "guest_list" | "orders"]> = [
      [comp, "guest_list"],
      [compOn("c-fri", ["d_fri"]), "guest_list"],
      [cashDoor, "orders"],
      [manualDoor, "orders"],
      [cardReaderDoor, "orders"],
      [freeOnline, "orders"],
      [extras, "orders"],
      [mixed, "orders"],
      [withFreeAddOn, "orders"],
    ];
    for (const [holder, by] of cases) {
      const verdict = scheduleSaveVerdict([paid, holder]);
      expect([holder.id, verdict.kind]).toEqual([holder.id, "blocked"]);
      expect([holder.id, verdict.kind === "blocked" && verdict.by]).toEqual([holder.id, by]);
    }
  });

  test("V3 residuals alone (nobody to refund) block too: comps only, a door sale only", () => {
    expect(scheduleSaveVerdict([comp]).kind).toBe("blocked");
    expect(scheduleSaveVerdict([cashDoor]).kind).toBe("blocked");
  });

  test("V4 the guest list is named first beside any other residual", () => {
    const both = scheduleSaveVerdict([cashDoor, extras, comp]);
    expect(both.kind === "blocked" && both.by).toBe("guest_list");
    const noComp = scheduleSaveVerdict([cashDoor, extras]);
    expect(noComp.kind === "blocked" && noComp.by).toBe("orders");
  });

  test("V5 an offer line voided with its paid line, and a £0 add-on with no live pass, leave nothing behind", () => {
    const offerOnly = order("offer", {
      lines: [line("offer-paid", 25), line("offer-free", 0, 1, { freeWithOrderLineItemId: "offer-paid" })],
    });
    const addOn = order("addon2", {
      lines: [line("a-paid", 25), line("a-zero", 0)],
      ticketDays: [pass(["d_fri"], { ticketTypeId: "tt-a-paid" }), pass(["d_sun"], { ticketTypeId: "tt-a-zero", status: "void" })],
    });
    expect(scheduleSaveVerdict([offerOnly, addOn]).kind).toBe("refund_all");
  });

  test("V6 no ticket holder → none (nothing refunded, nothing blocks)", () => {
    expect(scheduleSaveVerdict([]).kind).toBe("none");
    expect(scheduleSaveVerdict([refunded, cancelled, refundedComp]).kind).toBe("none");
  });

  test("V7 refundsConfirmed: every refundable order must be one the host confirmed", () => {
    const plan = planRefundAll([paid, partial, comp]);
    expect(refundsConfirmed(plan, new Set(["paid", "partial"]))).toBe(true);
    expect(refundsConfirmed(plan, new Set(["paid", "partial", "gone"]))).toBe(true);
    expect(refundsConfirmed(plan, new Set(["paid"]))).toBe(false);
    expect(refundsConfirmed(planRefundAll([comp]), new Set())).toBe(true);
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
      planRefundAll([paid, comp, freeOnline, cashDoor, manualDoor, payCodeDoor, tapDoor, refunded, cancelled, partial]),
      "Moving the event to a new date",
    );
    expect(sentOrders()).toEqual(["paid", "paycode", "tap", "partial"]);
    expect(mockInvoke.mock.calls.every((call) => call[0] === "refund-order")).toBe(true);
    expect(result).toEqual({ refundedOrderIds: ["paid", "paycode", "tap", "partial"], failed: [] });
  });

  test("R2 comps only: nothing is invoked and nothing fails", async () => {
    const result = await refundAllEventOrders(planRefundAll([comp, comp]), "Moving the event to a new date");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(result).toEqual({ refundedOrderIds: [], failed: [] });
  });

  test("R3 never sends a 0-cent line; the remaining paid quantity goes in full", async () => {
    await refundAllEventOrders(planRefundAll([withFreeAddOn, partial]), "Moving the event to a new date");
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
    const result = await refundAllEventOrders(planRefundAll([paid, comp, partial]), "Moving the event to a new date");
    expect(result.refundedOrderIds).toEqual(["partial"]);
    expect(result.failed).toEqual([
      { orderId: "paid", buyerName: "Buyer paid", error: "The refund was declined. Try again in a moment." },
    ]);
  });
});
