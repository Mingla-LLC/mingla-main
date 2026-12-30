/**
 * #5022: the venue order sheet shows the server's money lines, with its earlier
 * Total and Tip rows as what they stand in for, and its buttons stay inside
 * their box. FAILS ON REVERT: take the lines out of the sheet, ask for the
 * wrong order, or let a button grow past its row.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { StyleSheet } from "react-native";

jest.mock("../stock/OrderSoldOutSection", () => ({ OrderSoldOutSection: (): null => null }));
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: "ConfirmDialog" }));
jest.mock("../../../services/tillStaffSession", () => ({ useTillStaffSession: (): null => null }));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../../services/venueStockService", () => ({ StockError: Error, resolveSoldOut: jest.fn(), fetchOrderSoldOut: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useQuery: () => ({ data: { canRefund: true, canSwapEven: true, swapOptions: [], lines: [] }, isPending: false, isError: false }),
}));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (p: { children?: React.ReactNode; footer?: React.ReactNode }) => [p.children, p.footer],
}));
jest.mock("../../money/LazyOrderMoney", () => ({
  LazyHostOrderMoney: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("MoneyLines", props);
  },
}));

/* eslint-disable import/first */
import { VenueOrderDetailSheet } from "../VenueOrderDetailSheet";
import type { VenueOrder } from "../venueOrderViews";
import { waitingOrders } from "../till/tillSoldOutModel";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; children: (Node | string)[]; findAll(p: (n: Node) => boolean): Node[] }
interface Tree { root: Node; update(el: React.ReactElement): void; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): Tree; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = (change: Record<string, unknown> = {}): VenueOrder => ({
  id: "o1", venueId: "v1", fulfillmentStatus: "placed", paymentStatus: "paid", acknowledgedAt: null, currency: "NGN",
  totalCents: 500000, tipCents: 50000, soldOutAfterPayment: false,
  lines: [{ id: "l1", quantity: 1, itemName: "Jollof", modifiers: [], notes: null }],
  ...change,
} as unknown as VenueOrder);
const sheet = (row: VenueOrder): React.ReactElement => (
  <VenueOrderDetailSheet visible onClose={jest.fn()} order={row} venueName="Lantern Room" onAction={jest.fn()}
    onRefundDecision={jest.fn()} acting={false} canDecideMoney />
);
let tree: Tree | null = null;
const show = (row: VenueOrder): Node => {
  TestRenderer.act(() => {
    if (tree) tree.update(sheet(row));
    else tree = TestRenderer.create(sheet(row));
  });
  return tree!.root;
};
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
const moneyIn = (root: Node): Node[] => root.findAll((n) => n.type === "MoneyLines");

afterEach(() => {
  TestRenderer.act(() => tree?.unmount());
  tree = null;
});

describe("#5022 venue order sheet", () => {
  test("this order's money lines are on the sheet once, around the earlier rows", () => {
    const lines = moneyIn(show(order()));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.props).toMatchObject({ kind: "venue_order", id: "o1" });
    const earlier = textOf(lines[0]!);
    expect(earlier).toContain("Total");
    expect(earlier).toContain("₦5,000.00");
    expect(earlier).toContain("Tip (included, yours)");
    expect(earlier).toContain("₦500.00");
    // The earlier rows are only a stand-in: nowhere else on the sheet.
    expect(textOf(tree!.root).split("₦5,000.00")).toHaveLength(2);
  });

  test.each([
    ["it is paid or refunded", { paymentStatus: "refunded" }],
    ["it moves on", { fulfillmentStatus: "in_progress" }],
    ["its total changes", { totalCents: 600000 }],
    ["a line is added", { lines: [1, 2].map((n) => ({ id: `l${n}`, quantity: 1, itemName: "Jollof", modifiers: [], notes: null })) }],
  ])("the lines are asked for again when %s", (_when, change) => {
    const before = moneyIn(show(order()))[0]!.props.version;
    expect(moneyIn(show(order()))[0]!.props.version).toBe(before);
    expect(moneyIn(show(order(change)))[0]!.props.version).not.toBe(before);
  });

  test("money that cannot go back on the card is not promised to it", () => {
    const LINE = "This can’t go back on the card. Give it to the guest another way, then contact Mingla support to close it.";
    const asked = { refundRequestedAt: "2026-12-24T10:00:00.000Z", refundDecision: null };
    const words = (row: VenueOrder): string => textOf(show(row)).replace(/\s+/g, " ");
    const open = words(order(asked));
    expect(open).toContain("we return their money on the card they paid with");
    const closed = words(order({ ...asked, refundCardClosed: true }));
    expect(closed).toContain(`You decide. ${LINE}`);
    expect(closed).not.toContain("on the card they paid with");
    // The same where an item that sold out is refunded or swapped.
    const { OrderSoldOutSection } = jest.requireActual("../stock/OrderSoldOutSection") as typeof import("../stock/OrderSoldOutSection");
    const says = (cardClosed: boolean): unknown[] => {
      let t!: Tree;
      TestRenderer.act(() => { t = TestRenderer.create(<OrderSoldOutSection venueId="v1" orderId="o1" currency="USD" cardClosed={cardClosed} />); });
      const all = t.root.findAll((n) => n.type === "ConfirmDialog").map((n) => n.props.description);
      TestRenderer.act(() => t.unmount());
      return all;
    };
    expect(says(true)).toEqual([LINE, `The guest gets  instead. ${LINE}`]);
    for (const text of says(false)) expect(text).toContain("back to the");
    expect(waitingOrders([order({ refundCardClosed: true }), order()], [1, 2].map(() => ({ lines: [{ resolution: null, quantity: 1, name: "Soup" }] })) as never).map((x) => x.cardClosed)).toEqual([true, undefined]);
  });

  test("a refund button never grows past its row, and its words wrap in the middle of it", () => {
    const root = show(order({ refundRequestedAt: "2026-12-24T10:00:00.000Z", refundDecision: null }));
    for (const id of ["venue-order-refund-approve", "venue-order-refund-decline"]) {
      const button = root.findAll((n) => n.props.testID === id && n.props.style !== undefined)[0]!;
      expect(StyleSheet.flatten(button.props.style as never)).toMatchObject({ maxWidth: "100%" });
      const label = button.findAll((n) => n.type === "Text")[0]!;
      expect(StyleSheet.flatten(label.props.style as never)).toMatchObject({ textAlign: "center" });
      expect(label.props.numberOfLines).toBeUndefined();
    }
  });
});
