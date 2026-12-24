/**
 * issue #4557 item 2 — a $0.50 ticket showed as "$1".
 *
 * `formatCurrencyRound` dropped every decimal, and it was used for single
 * prices as well as headline totals. Two fixes, both pinned here:
 *
 * 1. Single prices show exactly as entered: the ticket sub-line, the Price
 *    box, the preview list, the "From" lines and the order total use
 *    `formatPrice` ("$35", "₦25,000", "$0.50", "$12.40"; never "$35.00").
 * 2. Totals keep their cents below 100 major units and drop them from 100 up
 *    (and when the amount is already whole). Zero-decimal currencies never
 *    show decimals.
 *
 * Fails on revert: `formatCurrencyRound(0.5, "USD")` returns "$1" and the
 * ticket card reads "$1 · max 4 / buyer".
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, jest, test } from "@jest/globals";

import type { TicketStub } from "../../../store/draftEventStore";
import type { OrderRecord } from "../../../store/orderStore";
import {
  formatCurrency,
  formatCurrencyRound,
  formatGbpRound,
  formatMoney,
  formatPrice,
} from "../../../utils/currency";
import { buildEventSalesSummary } from "../../../utils/eventSalesSummary";
import { programMoneyShort } from "../../../utils/creatorProgramFormat";
import {
  formatTicketCardSubline,
  formatTicketSubline,
} from "../../../utils/ticketDisplay";

jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("MockGlassCard", null, children),
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../ui/Pill", () => ({
  Pill: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("MockPill", null, children),
}));

// eslint-disable-next-line import/first
import { TicketTierCard } from "../TicketTierCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Tree = { toJSON: () => unknown; unmount: () => void };
// The repo intentionally carries no react-test-renderer declarations.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Tree;
  act: (fn: () => void | Promise<void>) => Promise<void>;
};

const ticket = (overrides: Partial<TicketStub> = {}): TicketStub =>
  ({
    id: "ticket-4557",
    name: "General admission",
    priceGbp: 0.5,
    currency: "USD",
    capacity: 10,
    isFree: false,
    isUnlimited: false,
    visibility: "public",
    displayOrder: 0,
    approvalRequired: false,
    passwordProtected: false,
    password: null,
    waitlistEnabled: false,
    minPurchaseQty: 1,
    maxPurchaseQty: 4,
    allowTransfers: true,
    description: null,
    saleStartAt: null,
    saleEndAt: null,
    availableAt: "both",
    ...overrides,
  }) as TicketStub;

const texts = (node: unknown, out: string[] = []): string[] => {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((child) => texts(child, out));
  else if (node !== null && typeof node === "object") {
    texts((node as { children?: unknown }).children ?? null, out);
  }
  return out;
};

describe("#4557 headline totals: cents below 100, whole from 100 up", () => {
  test.each([
    [0.5, "$0.50"],
    [12, "$12"],
    [12.4, "$12.40"],
    [99.99, "$99.99"],
    [100, "$100"],
    [156.2, "$156"],
    [24180, "$24,180"],
    [0, "$0"],
    [-0.5, "-$0.50"],
  ])("USD %p → %p", (value, expected) => {
    expect(formatCurrencyRound(value, "USD")).toBe(expected);
  });

  test("minor units follow the same rule", () => {
    expect(formatCurrencyRound(50, "USD", true)).toBe("$0.50");
    expect(formatCurrencyRound(1240, "USD", true)).toBe("$12.40");
    expect(formatCurrencyRound(15620, "USD", true)).toBe("$156");
    expect(formatCurrencyRound(2418000, "GBP", true)).toBe("£24,180");
  });

  test("naira keeps its glyph and follows the rule", () => {
    expect(formatCurrencyRound(45.5, "NGN")).toBe("₦45.50");
    expect(formatCurrencyRound(15000.5, "NGN")).toBe("₦15,001");
    expect(formatCurrencyRound(25000, "NGN")).toBe("₦25,000");
  });

  test("zero-decimal currencies never show decimals", () => {
    // JPY has no locale mapping, so the en-GB fallback prints "JP¥" (unchanged).
    expect(formatCurrencyRound(500, "JPY")).toBe("JP¥500");
    expect(formatCurrencyRound(12.4, "JPY")).toBe("JP¥12");
    expect(formatCurrencyRound(50, "JPY", true)).toBe("JP¥50");
  });

  test("formatGbpRound and formatMoney({ rounded }) share the rule", () => {
    expect(formatGbpRound(0.5)).toBe("£0.50");
    expect(formatGbpRound(12.4)).toBe("£12.40");
    expect(formatGbpRound(156.2)).toBe("£156");
    expect(formatGbpRound(24180)).toBe("£24,180");
    expect(formatGbpRound(0)).toBe("£0");
    expect(formatMoney({ amount: 50, currency: "USD" }, { rounded: true, minor: true })).toBe(
      "$0.50",
    );
  });

  test("an empty currency code still never throws", () => {
    expect(formatCurrencyRound(0, "")).toBe("£0");
    expect(formatCurrencyRound(0.5, "")).toBe("£0.50");
  });

  test("glyph derivation from formatCurrencyRound(0, …) still yields the bare symbol", () => {
    for (const code of ["USD", "GBP", "NGN", "EUR"]) {
      expect(formatCurrencyRound(0, code).replace(/[0\s.,]/g, "")).not.toMatch(/\d/);
    }
    expect(programMoneyShort(250_000_000, "USD")).toBe("$2.5M");
    expect(programMoneyShort(15_000_000, "NGN")).toBe("₦150k");
  });
});

describe("#4557 single prices are always exact", () => {
  test.each([
    [35, "USD", "$35"],
    [0.5, "USD", "$0.50"],
    [12.4, "USD", "$12.40"],
    [156.2, "USD", "$156.20"],
    [24180, "USD", "$24,180"],
    [25000, "NGN", "₦25,000"],
    [45.5, "NGN", "₦45.50"],
    [15000.5, "NGN", "₦15,000.50"],
  ])("formatPrice(%p, %p) → %p: exactly as entered", (value, code, expected) => {
    expect(formatPrice(value, code)).toBe(expected);
  });

  test("formatPrice: minor units, empty code and JPY", () => {
    expect(formatPrice(50, "USD", true)).toBe("$0.50");
    expect(formatPrice(3500, "USD", true)).toBe("$35");
    expect(formatPrice(0.5, "")).toBe("£0.50");
    expect(formatPrice(500, "JPY")).toBe("JP¥500");
  });

  test("formatCurrency's other callers are unchanged", () => {
    expect(formatCurrency(0.5, "USD")).toBe("$0.50");
    expect(formatCurrency(12, "USD")).toBe("$12.00");
  });

  test("whole prices keep no '.00'", () => {
    expect(formatTicketSubline(ticket({ priceGbp: 35 }))).toBe("$35 · max 4 / buyer");
    expect(formatTicketCardSubline(ticket({ currency: "NGN", priceGbp: 25000 }), null)).toBe(
      "₦25,000 · max 4 / buyer",
    );
  });

  test("the ticket sub-lines read $0.50, not $1", () => {
    expect(formatTicketSubline(ticket())).toBe("$0.50 · max 4 / buyer");
    expect(formatTicketCardSubline(ticket({ currency: undefined }), "USD")).toBe(
      "$0.50 · max 4 / buyer",
    );
  });

  test("#962 holds: no currency, no manufactured price", () => {
    expect(formatTicketCardSubline(ticket({ currency: undefined }), null)).toBe(
      "max 4 / buyer",
    );
  });

  test("the ticket card's sub-line and Price box both render $0.50", async () => {
    let tree!: Tree;
    await TestRenderer.act(() => {
      tree = TestRenderer.create(
        <TicketTierCard
          ticket={ticket()}
          index={0}
          isFirst
          isLast
          onEdit={() => undefined}
          onDuplicate={() => undefined}
          onDelete={() => undefined}
          onMoveUp={() => undefined}
          onMoveDown={() => undefined}
          eventCurrency="USD"
        />,
      );
    });
    const shown = texts(tree.toJSON());
    expect(shown).toContain("$0.50 · max 4 / buyer");
    expect(shown).toContain("$0.50");
    expect(shown).not.toContain("$1");
    await TestRenderer.act(() => tree.unmount());
  });

  test("the Hub card revenue for one $0.50 sale reads $0.50", () => {
    const order: OrderRecord = {
      id: "order-4557",
      eventId: "event-4557",
      brandId: "brand-1",
      buyer: { name: "Buyer", email: "buyer@example.com", phone: "+15555550123", marketingOptIn: false },
      lines: [
        {
          ticketTypeId: "ticket-4557",
          ticketNameAtPurchase: "General admission",
          unitPriceGbpAtPurchase: 0.5,
          unitPriceAtPurchase: 0.5,
          isFreeAtPurchase: false,
          quantity: 1,
          refundedQuantity: 0,
          refundedAmountGbp: 0,
          refundedAmount: 0,
        },
      ],
      totalGbpAtPurchase: 0.5,
      totalAtPurchase: 0.5,
      currency: "USD",
      paymentMethod: "card",
      paidAt: "2026-12-07T12:00:00.000Z",
      status: "paid",
      refundedAmountGbp: 0,
      refundedAmount: 0,
      refunds: [],
      cancelledAt: null,
      lastSeenEventUpdatedAt: "2026-12-07T12:00:00.000Z",
    } as OrderRecord;
    const summary = buildEventSalesSummary({
      eventId: "event-4557",
      tickets: [ticket()],
      eventCurrency: "USD",
      orders: [order],
    });
    expect(summary.revenueLabel).toBe("$0.50");
  });

  test("the single-price surfaces never format with the headline rounder", () => {
    const root = path.resolve(__dirname, "../../..");
    for (const rel of [
      "utils/ticketDisplay.ts",
      "components/event/TicketTierCard.tsx",
      "components/event/PreviewEventView.tsx",
      "components/event/CreatorStep7Preview.tsx",
      "components/brand/ExperienceMiniCard.tsx",
    ]) {
      const source = fs.readFileSync(path.join(root, rel), "utf8");
      expect({
        rel,
        rounds: source.includes("formatCurrencyRound"),
        exact: /\bformatPrice\(/.test(source),
      }).toEqual({ rel, rounds: false, exact: true });
    }
    // #5022: a list of orders is read down a column, so every total there has
    // the same decimals ("$548.00" beside "$92.69"). Still never rounded.
    const orders = fs.readFileSync(path.join(root, "components/orders/OrderListCard.tsx"), "utf8");
    expect(orders).not.toContain("formatCurrencyRound");
    expect(orders).toMatch(/\bformatCurrency\(order\.totalGbpAtPurchase/);
  });
});
