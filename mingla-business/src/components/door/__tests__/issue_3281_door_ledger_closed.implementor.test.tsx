/* eslint-disable @typescript-eslint/no-require-imports, import/first */
/**
 * issue #3281 (bundle 5) — G5: the door ledger (/event/[id]/door) of an event
 * that is cancelled, or whose every date is cancelled, has no "Sell at door":
 * neither the sticky bar nor the empty state's button. The ledger itself stays
 * readable. An open event keeps both.
 *
 * FAILS-ON-REVERT: drop the `doorSaleOpen` gate on the sticky bar → L1 finds
 * door-sell-at-door; drop it on the empty state → L1 finds its Sell at door.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_ledger_closed.implementor.test.tsx
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Node {
  type: unknown;
  props: Record<string, any>;
  children: (Node | string)[];
  findAll: (predicate: (node: Node) => boolean) => Node[];
}
interface Tree {
  root: Node;
  unmount: () => void;
}
const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => void | Promise<void>) => Promise<void>;
};
const { act } = renderer;
const mounted: Tree[] = [];
afterEach(async () => {
  await act(() => {
    for (let tree = mounted.pop(); tree; tree = mounted.pop()) tree.unmount();
  });
});

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    Button: (p: { label: string; onPress: () => void; testID?: string }) =>
      R.createElement(Pressable, { onPress: p.onPress, testID: p.testID }, R.createElement(Text, null, p.label)),
  };
});
jest.mock("../../ui/EmptyState", () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    EmptyState: (p: { title: string; description?: string; cta?: { label: string; onPress: () => void } }) =>
      R.createElement(
        View,
        { testID: "empty-state" },
        R.createElement(Text, null, p.title),
        R.createElement(Text, null, p.description ?? ""),
        p.cta ? R.createElement(Pressable, { onPress: p.cta.onPress, testID: "empty-state-cta" }, R.createElement(Text, null, p.cta.label)) : null,
      ),
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, setParams: jest.fn() }),
  useLocalSearchParams: () => ({ id: "event-1" }),
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: 60, isLoading: false }) }));
jest.mock("../../../hooks/useEventDoorSales", () => ({
  useEventDoorSales: () => ({ data: [], isLoading: false, isError: false, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: mockEvent,
    brand: { id: "brand-1", displayName: "Door Brand", defaultCurrency: "GBP" },
    isLoading: false,
  }),
}));

let mockEvent: Record<string, unknown> | null = null;

import DoorLedgerRoute from "../../../../app/event/[id]/door/index";

const night = (id: string, date: string, cancelled = false) => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: { title: null, description: null, venueName: null, address: null, onlineUrl: null },
  ...(cancelled ? { cancelled: true } : {}),
});
const eventWith = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "event-1",
  brandId: "brand-1",
  name: "Harmattan Weekender",
  status: "scheduled",
  endedAt: null,
  whenMode: "multi_date",
  date: "2026-12-19",
  doorsOpen: "20:00",
  endsAt: "23:00",
  timezone: "Africa/Lagos",
  recurrenceRule: null,
  multiDates: [night("d1", "2026-12-19"), night("d2", "2026-12-20")],
  masterStartAtUtc: null,
  masterEndAtUtc: null,
  currency: "GBP",
  tickets: [],
  ...over,
});

const mount = async (): Promise<Tree> => {
  let tree: Tree | undefined;
  await act(() => {
    tree = renderer.create(<DoorLedgerRoute />);
  });
  mounted.push(tree as Tree);
  return tree as Tree;
};
const byId = (tree: Tree, id: string): Node[] => tree.root.findAll((n) => n.props.testID === id);
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(" "));

beforeEach(() => {
  mockEvent = eventWith();
});

describe("#3281 bundle 5 — the door ledger offers no sale on a cancelled event", () => {
  test.each([
    ["every date cancelled", { multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20", true)] }],
    ["operator-cancelled", { whenMode: "single", multiDates: null, status: "cancelled" }],
  ])("L1: %s → no Sell at door bar and no empty-state button; the ledger still renders", async (_label, over) => {
    mockEvent = eventWith(over);
    const tree = await mount();
    expect(byId(tree, "door-sell-at-door")).toHaveLength(0);
    expect(byId(tree, "empty-state-cta")).toHaveLength(0);
    const empty = byId(tree, "empty-state");
    expect(empty.length).toBeGreaterThan(0);
    expect(textOf(empty[0] as Node)).toContain("No door sales yet");
    expect(textOf(empty[0] as Node)).not.toContain("Tap Sell at door");
  });

  test("L2: an open event keeps the bar and the empty-state button", async () => {
    const tree = await mount();
    expect(byId(tree, "door-sell-at-door").length).toBeGreaterThan(0);
    expect(byId(tree, "empty-state-cta").length).toBeGreaterThan(0);
  });
});
