/* eslint-disable import/first, @typescript-eslint/no-require-imports */
/**
 * Issue #3645 — the tabs card reads the tab's state from the server row it is
 * given: a tab the server reopened after a refused bill is an `open` tab again
 * ("Another round", no "bill sent"), and only a `settling` tab says its bill is
 * out and blocks rounds.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../../hooks/useVenueOrderTabs", () => ({
  useCloseVenueTab: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));
jest.mock("../../../../utils/currency", () => ({
  formatCurrency: (value: number) => `$${(value / 100).toFixed(2)}`,
}));
jest.mock("../../../ui/GlassCard", () => {
  const ReactLocal = require("react");
  const { View } = require("react-native");
  return {
    GlassCard: ({ children, ...props }: Record<string, unknown>) =>
      ReactLocal.createElement(View, props, children),
  };
});

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: (TestInstance | string)[];
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer { root: TestInstance; unmount: () => void }
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => void) => void;
};
const { Text } = require("react-native") as { Text: unknown };
import { VenueTabsCard } from "../VenueTabsCard";
import type { OrderPadTab } from "../venueOrderPad";

function textOf(node: TestInstance): string {
  return node.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("");
}

function tab(tabState: OrderPadTab["tabState"]): OrderPadTab {
  return {
    sessionId: "session-1",
    venueId: "venue-1",
    qrSpotId: null,
    spotLabel: "Table 7",
    tabState,
    currency: "USD",
    roundCount: 2,
    outstandingSubtotalCents: 4_000,
    outstandingServiceChargeCents: 0,
    outstandingTipCents: 0,
    outstandingTotalCents: 4_000,
    openedAt: "2026-11-29T18:00:00Z",
    lastOrderAt: "2026-11-29T18:30:00Z",
  };
}

function render(tabState: OrderPadTab["tabState"]): {
  copy: string[];
  addRound: TestInstance;
  unmount: () => void;
} {
  let renderer!: Renderer;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(
      <VenueTabsCard
        brandId="brand-1"
        venueId="venue-1"
        tabs={[tab(tabState)]}
        onAddRound={jest.fn()}
        onBillTab={jest.fn()}
        canCloseTabs
      />,
    );
  });
  const copy = renderer.root
    .findAll((node) => node.type === Text)
    .map(textOf);
  const addRound = renderer.root.findAll(
    (node) =>
      node.props.testID === "venue-tab-add-round-session-1" &&
      typeof node.props.onPress === "function",
  )[0];
  return { copy, addRound, unmount: () => TestRenderer.act(() => renderer.unmount()) };
}

describe("issue #3645 — VenueTabsCard shows the tab's server state", () => {
  test("T-CARD1 — an open tab (reopened after a refused bill) shows no 'bill sent' and takes rounds", () => {
    const { copy, addRound, unmount } = render("open");
    expect(copy.some((line) => line.includes("bill sent"))).toBe(false);
    expect(copy).not.toContain("Bill already sent");
    expect(copy).toContain("Another round");
    expect(addRound.props.disabled).toBe(false);
    unmount();
  });

  test("T-CARD2 — a settling tab keeps 'bill sent' and blocks rounds", () => {
    const { copy, addRound, unmount } = render("settling");
    expect(copy.some((line) => line.endsWith(" · bill sent"))).toBe(true);
    expect(copy).toContain("Bill already sent");
    expect(addRound.props.disabled).toBe(true);
    unmount();
  });
});
