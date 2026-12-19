// #4830 close-out — the payment-method label and the event Guests count.
//
// FAILS-ON-REVERT:
//   - drop stripe_payment_method_type from the orders read, or the instrument
//     branch of orderPaymentMethodLabel -> "Bank transfer" cases go red
//   - print the raw paymentMethod in the guest CSV -> the CSV case goes red
//   - add the door ledger on top of eventGuestCount, or count comps twice in
//     the tile -> the "11 guests" and tile-source cases go red

jest.mock("../../services/supabase", () => ({
  supabase: { from: jest.fn(), functions: { invoke: jest.fn() } },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({ reportNonFatal: jest.fn() }));

import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "fs";
import { resolve } from "path";

import {
  mapEventOrderRows,
  paymentInstrumentFromRow,
  type OrderRow,
} from "../../services/eventOrdersService";
import type { OrderRecord } from "../../store/orderStore";
import { eventGuestCount } from "../compOrders";
import { serializeGuestsToCsv } from "../guestCsvExport";
import { orderPaymentMethodLabel } from "../paymentMethodLabels";

const label = (
  paymentMethod: OrderRecord["paymentMethod"],
  paymentInstrument: OrderRecord["paymentInstrument"] = null,
): string => orderPaymentMethodLabel({ paymentMethod, paymentInstrument });

describe("#4830 one payment-method label", () => {
  test("online orders read the provider-reported instrument", () => {
    expect(label("card", "bank_transfer")).toBe("Bank transfer");
    expect(label("card", "bank")).toBe("Bank account");
    expect(label("card", "ussd")).toBe("USSD");
    expect(label("card", "direct_debit")).toBe("Direct debit");
    expect(label("card", "card")).toBe("Card");
    expect(label("card", "other")).toBe("Card");
    expect(label("card", null)).toBe("Card");
    expect(label("card", undefined)).toBe("Card");
  });

  test("free, wallets and door methods keep their labels", () => {
    expect(label("free")).toBe("Free");
    expect(label("apple_pay")).toBe("Apple Pay");
    expect(label("google_pay")).toBe("Google Pay");
    expect(label("cash")).toBe("Cash");
    expect(label("manual")).toBe("Manual");
    expect(label("card_reader")).toBe("Card reader");
    expect(label("pay_code", "card")).toBe("Buyer's phone");
    expect(label("tap_to_pay", "card")).toBe("Tap to Pay");
  });

  test("the instrument maps from the row; card_present is a card; unknown reads other", () => {
    expect(paymentInstrumentFromRow("bank_transfer")).toBe("bank_transfer");
    expect(paymentInstrumentFromRow("card_present")).toBe("card");
    expect(paymentInstrumentFromRow("mobile_money")).toBe("other");
    expect(paymentInstrumentFromRow(null)).toBeNull();
    expect(paymentInstrumentFromRow(undefined)).toBeNull();
  });

  const row = (patch: Partial<OrderRow>): OrderRow => ({
    id: "46b4add1-0000-4000-8000-000000000000",
    event_id: "event-1",
    buyer_email: "ana@example.com",
    buyer_name: "Ana Bello",
    buyer_phone_e164: null,
    buyer_phone: null,
    total_cents: 20000,
    currency: "NGN",
    payment_method: "online_card",
    payment_status: "paid",
    confirmed_at: "2026-12-10T10:00:00Z",
    created_at: "2026-12-10T10:00:00Z",
    cancelled_at: null,
    cancelled_by: null,
    cancellation_reason: null,
    refunded_amount_cents: 0,
    stripe_application_fee_amount_cents: 0,
    pricing_breakdown: null,
    events: { brand_id: "brand-1" },
    order_line_items: [],
    refunds: [],
    ...patch,
  });

  test("a Paystack bank transfer (order 46b4add1's shape) reads Bank transfer; the channel stays card", () => {
    const [mapped] = mapEventOrderRows([row({ stripe_payment_method_type: "bank_transfer" })]);
    expect(mapped.paymentMethod).toBe("card");
    expect(mapped.paymentInstrument).toBe("bank_transfer");
    expect(orderPaymentMethodLabel(mapped)).toBe("Bank transfer");
    const [stripeCard] = mapEventOrderRows([row({ stripe_payment_method_type: "card" })]);
    expect(orderPaymentMethodLabel(stripeCard)).toBe("Card");
  });

  test("the orders read selects the instrument column", () => {
    // #4943: the columns live in the biz_event_orders_page SQL.
    const src = readFileSync(
      resolve(__dirname, "../../../../supabase/migrations/20290305204943_issue_4943_host_event_orders_page.sql"),
      "utf8",
    );
    expect(src).toMatch(
      /'door_payment_method', o\.door_payment_method,\s*'stripe_payment_method_type', o\.stripe_payment_method_type,\s*'payment_status', o\.payment_status,/,
    );
  });

  test("order detail and guest detail use the shared label", () => {
    const app = resolve(__dirname, "../../../app/event/[id]");
    const order = readFileSync(resolve(app, "orders/[oid]/index.tsx"), "utf8");
    const guest = readFileSync(resolve(app, "guests/[guestId].tsx"), "utf8");
    expect(order).not.toMatch(/PAYMENT_METHOD_LABEL\[order\.paymentMethod\]/);
    expect(order).toMatch(/orderPaymentMethodLabel\(order\)/);
    expect(guest).toMatch(/\{orderPaymentMethodLabel\(order\)\}/);
  });
});

// ---- event fixtures --------------------------------------------------------
const ticket = (id: string, status = "valid", admitsCount?: number) => ({
  ticketId: id,
  ticketTypeId: "tt-ga",
  eventDateIds: [],
  status,
  usedAt: null,
  ...(admitsCount !== undefined ? { admitsCount } : {}),
});
const order = (id: string, patch: Partial<OrderRecord> = {}, tickets = 1): OrderRecord => ({
  id,
  eventId: "event-369e78c9",
  brandId: "brand-1",
  buyer: { name: `Guest ${id}`, email: `${id}@example.com`, phone: "", marketingOptIn: false },
  lines: [
    {
      ticketTypeId: "tt-ga",
      ticketNameAtPurchase: "General admission",
      unitPriceGbpAtPurchase: 100,
      unitPriceAtPurchase: 100,
      isFreeAtPurchase: false,
      quantity: tickets,
      refundedQuantity: 0,
      refundedAmountGbp: 0,
      refundedAmount: 0,
    },
  ],
  ticketDays: Array.from({ length: tickets }, (_, i) => ticket(`${id}-t${i}`)),
  totalGbpAtPurchase: 100 * tickets,
  totalAtPurchase: 100 * tickets,
  totalCents: 10000 * tickets,
  currency: "NGN",
  paymentMethod: "card",
  paidAt: "2026-12-10T10:00:00.000Z",
  status: "paid",
  refundedAmountGbp: 0,
  refundedAmount: 0,
  refunds: [],
  cancelledAt: null,
  source: "online_checkout",
  lastSeenEventUpdatedAt: "2026-12-10T10:00:00.000Z",
  ...patch,
});

// Event 369e78c9: one cash door sale of 3, five guest-list comps, one online
// order of 2 paid + 1 free. The door ledger row for the sale is NOT an input.
const EVENT_ORDERS: OrderRecord[] = [
  order("b23d85a1", { source: "door_sale" as OrderRecord["source"], paymentMethod: "cash" }, 3),
  ...["c1", "c2", "c3", "c4", "c5"].map((id) =>
    order(id, { source: "comp", paymentMethod: "free", totalGbpAtPurchase: 0, totalCents: 0 }),
  ),
  order("46b4add1", { paymentInstrument: "bank_transfer" }, 3),
];

describe("#4830 one Guests count for the event", () => {
  test("the live event shape counts 11, each door sale once", () => {
    expect(eventGuestCount(EVENT_ORDERS)).toBe(11);
  });

  test("a refunded order adds nothing; a partly refunded order adds its live remainder", () => {
    const refunded = order("r1", { status: "refunded_full" as OrderRecord["status"] }, 2);
    const partial = order("p1", { status: "refunded_partial" as OrderRecord["status"] }, 3);
    partial.ticketDays = [ticket("p1-a"), ticket("p1-b", "refunded"), ticket("p1-c", "void")];
    expect(eventGuestCount([...EVENT_ORDERS, refunded])).toBe(11);
    expect(eventGuestCount([...EVENT_ORDERS, partial])).toBe(12);
  });

  test("a ticket admitting 2 counts 2; used and transferred tickets still count", () => {
    const party = order("g2", {}, 1);
    party.ticketDays = [ticket("g2-a", "valid", 2)];
    const mixed = order("m1", {}, 2);
    mixed.ticketDays = [ticket("m1-a", "used"), ticket("m1-b", "transferred")];
    expect(eventGuestCount([party])).toBe(2);
    expect(eventGuestCount([mixed])).toBe(2);
  });

  test("the event Guests tile owns its count through eventGuestCount, never the door ledger", () => {
    const src = readFileSync(resolve(__dirname, "../../../app/event/[id]/index.tsx"), "utf8");
    const start = src.indexOf("const totalGuestCount");
    const tile = src.slice(start, src.indexOf("const nothingSold", start));
    expect(start).toBeGreaterThan(0);
    expect(tile).toMatch(/eventGuestCount\(allOrderEntries\.filter\(\(o\) => o\.eventId === event\.id\)\)/);
    expect(tile).not.toMatch(/doorSoldCount|compGuestCount|totalSoldCount/);
  });
});

describe("#4830 guest CSV payment column", () => {
  test("an online bank transfer exports as Bank transfer, not the raw channel", () => {
    const csv = serializeGuestsToCsv([
      { kind: "order", order: order("46b4add1", { paymentInstrument: "bank_transfer" }, 1) },
    ] as never);
    expect(csv).toContain(",Bank transfer,");
    expect(csv).not.toMatch(/,card,/);
  });
});
