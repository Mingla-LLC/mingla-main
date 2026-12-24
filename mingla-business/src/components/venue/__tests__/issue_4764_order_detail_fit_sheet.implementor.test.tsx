/**
 * #4764 — the venue order sheet fits its content; the order's action buttons are
 * pinned, and an order with nothing left to do has no footer.
 * FAILS ON REVERT: the sheet was a plain View at 0.85 of the screen.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { StyleSheet } from "react-native";

jest.mock("../stock/OrderSoldOutSection", () => ({ OrderSoldOutSection: (): null => null }));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    // The two areas FitSheet draws: the scrolling body, and the pinned footer.
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import { color } from "../../../constants/designSystem";
import { VenueOrderDetailSheet } from "../VenueOrderDetailSheet";
import { legalActionsFor, type VenueOrder } from "../venueOrderViews";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { root: Node }; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = (fulfillmentStatus: string): VenueOrder => ({
  id: "o1", venueId: "v1", fulfillmentStatus, acknowledgedAt: null, currency: "NGN", totalCents: 500000, tipCents: 0,
  soldOutAfterPayment: false,
  lines: [{ id: "l1", quantity: 1, itemName: "Jollof", modifiers: [], notes: null }],
} as unknown as VenueOrder);
const render = (status: string): Node => {
  let tree!: { root: Node };
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <VenueOrderDetailSheet visible onClose={jest.fn()} order={order(status)} venueName="Kitchen" onAction={jest.fn()}
        onRefundDecision={jest.fn()} acting={false} canDecideMoney />,
    );
  });
  return tree.root;
};
const area = (root: Node, type: string): Node => root.findAll((n) => n.type === type)[0]!;
const actionsIn = (node: Node): string[] =>
  [...new Set(node.findAll((n) => String(n.props.testID ?? "").startsWith("venue-order-action-")).map((n) => String(n.props.testID)))];

describe("#4764 venue order detail", () => {
  test("every action is in the pinned footer, none in the scroll area", () => {
    const status = ["paid", "placed", "new", "received", "preparing", "ready"].find((s) => {
      try { return legalActionsFor(s as never).length > 0; } catch { return false; }
    })!;
    const root = render(status);
    expect(area(root, "FitSheetProbe").props.keyboardAware).toBe(true);
    expect(actionsIn(area(root, "FitFooter"))).toHaveLength(legalActionsFor(status as never).length);
    expect(actionsIn(area(root, "FitScroll"))).toHaveLength(0);
  });

  test("an order with nothing left to do has no footer", () => {
    const status = ["cancelled", "fulfilled", "completed", "served", "refunded"].find((s) => {
      try { return legalActionsFor(s as never).length === 0; } catch { return false; }
    })!;
    expect(area(render(status), "FitSheetProbe").props.footer).toBeNull();
  });

  test("the refund request sits on a tint its light text can be read on, not on a text colour", () => {
    let tree!: { root: Node };
    const asked = { ...order("placed"), refundRequestedAt: "2026-12-24T10:00:00.000Z", refundDecision: null } as unknown as VenueOrder;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <VenueOrderDetailSheet visible onClose={jest.fn()} order={asked} venueName="Kitchen" onAction={jest.fn()}
          onRefundDecision={jest.fn()} acting={false} canDecideMoney />,
      );
    });
    const block = tree.root.findAll((n) => n.props.testID === "venue-order-refund-decision")[0]!;
    const fill = (StyleSheet.flatten(block.props.style as never) as { backgroundColor: string }).backgroundColor;
    expect(fill).toBe(color.accentTint);
    expect(fill).not.toBe(color.accentText);
  });
});
