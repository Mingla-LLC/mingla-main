/**
 * Issue #5022: the day's refunds on Close the day.
 *
 *  1. Card refunds, the ones that didn't go through, and cash refunds are lines
 *     of their own, signed, from the server's figures.
 *  2. Refunds still to sort are said, and never stop the close.
 *  3. On a closed day, a refund that failed after the close shows as late.
 *  4. A server (or a day closed) before this shows exactly what it showed.
 *
 * FAILS ON REVERT: each test names the rule it holds.
 */

import React from "react";
import { Text } from "react-native";

interface RenderTreeNode {
  type: unknown;
  props: Record<string, unknown>;
  parent: RenderTreeNode | null;
  findAll: (predicate: (node: RenderTreeNode) => boolean) => RenderTreeNode[];
}
interface RenderTree {
  root: RenderTreeNode;
  unmount: () => void;
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

jest.mock("react-native-reanimated", () => {
  const RN = jest.requireActual("react-native");
  const ReactLocal = jest.requireActual("react");
  const passthrough =
    (Component: unknown) =>
    (props: Record<string, unknown>): unknown =>
      ReactLocal.createElement(Component, props);
  return {
    __esModule: true,
    default: {
      View: passthrough(RN.View),
      Text: passthrough(RN.Text),
      ScrollView: passthrough(RN.ScrollView),
      createAnimatedComponent: (Component: unknown) => Component,
    },
    Easing: { bezier: () => () => 0, linear: () => 0, out: (fn: unknown) => fn, inOut: (fn: unknown) => fn, ease: () => 0, in: (fn: unknown) => fn, cubic: () => 0 },
    cancelAnimation: () => undefined,
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: (fn: () => unknown) => {
      try {
        return typeof fn === "function" ? fn() : {};
      } catch {
        return {};
      }
    },
    useReducedMotion: () => false,
    useSharedValue: (initial: unknown) => ({ value: initial }),
    withTiming: (value: unknown) => value,
    withSpring: (value: unknown) => value,
    withSequence: (...values: unknown[]) => values[values.length - 1],
    withRepeat: (value: unknown) => value,
    withDelay: (_d: unknown, value: unknown) => value,
  };
});
jest.mock("../../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native");
  return { __esModule: true, ScrollView: RN.ScrollView, default: RN.ScrollView };
});
jest.mock("expo-linear-gradient", () => {
  const RN = jest.requireActual("react-native");
  return { LinearGradient: RN.View };
});
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  router: { push: jest.fn() },
}));
jest.mock("../../../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn() }, from: jest.fn(), rpc: jest.fn(), auth: {} },
}));
jest.mock("../../../../utils/dayCloseCsv", () => ({ exportDayCloseCsv: jest.fn(async () => ({ method: "downloaded" })) }));
jest.mock("../../../../utils/floorPdf", () => ({ openFloorPdf: jest.fn(async () => ({ signedUrl: "x", expiresAt: "", filename: "x" })) }));

const mockState: { summary: unknown; drawer: unknown } = { summary: null, drawer: null };
const mockCarry = jest.fn(async () => undefined);
const mutation = (fn: (...a: unknown[]) => Promise<unknown>) => ({ mutateAsync: fn, isPending: false });
jest.mock("../../../../hooks/useVenueDayClose", () => ({
  useDaySummary: () => ({ data: mockState.summary, isLoading: false, isError: false, error: null, refetch: jest.fn() }),
  useCashDrawer: () => ({ data: mockState.drawer, isLoading: false, isError: false, error: null, refetch: jest.fn() }),
  useDayCloseActions: () => ({
    close: mutation(jest.fn(async () => ({}))),
    reopen: mutation(jest.fn(async () => ({}))),
    carryOver: mutation(mockCarry),
    cashMovement: mutation(jest.fn(async () => ({}))),
  }),
}));

const mockExport = jest.fn();
jest.mock("../../../../services/venueDayCloseService", () => ({
  ...jest.requireActual("../../../../services/venueDayCloseService"),
  fetchDayExport: (...a: unknown[]) => mockExport(...a),
}));

import { DayCloseScreen } from "../DayCloseScreen";
import { mapDaySummary } from "../../../../services/venueDayCloseService";

const VENUE = "00000000-5022-4000-8000-0000000005a1";
const money = { count: 1, amountMinor: 900, tipMinor: 0 };
const totals = {
  currency: "USD",
  takings: { count: 2, amountMinor: 3900, tipMinor: 0 },
  byMethod: [{ method: "scan_card", ...money }],
  // The server's own figures for $9 failing on the card and $9 given in cash the
  // same day: one refund of $9.00 was given back; byMethod keeps every movement.
  refunds: { count: 1, amountMinor: 900, tipMinor: 0, byMethod: [{ method: "cash", ...money }, { method: "scan_card", ...money }] },
  net: { takingsMinor: 3000, tipMinor: 0 },
  cash: { expectedMinor: 2100, cashRefundsMinor: 900 },
  reconcile: { byMethodMatches: true, byPersonMatches: true, atVenueMatches: true, onlineMatches: true },
};
const day = (over: Record<string, unknown> = {}, totalsOver: Record<string, unknown> = {}) => mapDaySummary({
  venueId: VENUE, venueName: "Harmattan Club", businessDate: "2026-12-27", today: "2026-12-28", timezone: "Africa/Lagos",
  currency: "USD", state: "open", close: null, totals: { ...totals, ...totalsOver }, late: {}, openChecks: [], blockingCount: 0,
  canClose: true, history: [], ...over,
});
const CLOSED = {
  state: "closed", canClose: false,
  close: { closedAtLocal: "23:48", closedBy: { kind: "person", name: "Chioma" }, cashCountedMinor: 2100, cashExpectedMinor: 2100,
    differenceMinor: 0, reopenCount: 0, canReopen: true },
};
const RETURNED = { refundsReturned: { count: 1, amountMinor: 900, tipMinor: 0 } };
const NO_LATE = { count: 0, amountMinor: 0, tipMinor: 0, payments: [], refundCount: 0, refundMinor: 0, refunds: [], refundsReturned: { count: 0, amountMinor: 0 } };

const render = async (summary: unknown): Promise<RenderTree> => {
  mockState.summary = summary;
  let tree: RenderTree | null = null;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<DayCloseScreen venueId={VENUE} approvers={null} />);
  });
  return tree as unknown as RenderTree;
};
const find = (t: RenderTree, testID: string): RenderTreeNode | undefined => t.root.findAll((n) => n.props.testID === testID)[0];
/** What a screen reader says for a line. */
const spoken = (t: RenderTree, testID: string): string =>
  String(t.root.findAll((n) => n.props.testID === testID && n.props.accessible === true)[0]?.props.accessibilityLabel).replace(/\u00a0/g, " ");
const words = (t: RenderTree, testID: string): string[] =>
  (find(t, testID)?.findAll((n) => n.type === Text) ?? []).map((n) => ([] as unknown[]).concat(n.props.children as unknown[]).join("").replace(/\u00a0/g, " "));

jest.setTimeout(30_000);

describe("#5022: the day's refunds", () => {
  test.each([["on an open day", day({}, RETURNED)], ["on a closed day", day(CLOSED, RETURNED)]])(
    "%s: three lines, signed; read as one sentence each", async (_where, summary) => {
      const t = await render(summary);
      expect(words(t, "day-close-refund-lines")).toEqual(["Card refunds", "−$9.00", "Refunds that didn’t go through", "+$9.00", "Cash refunds", "−$9.00"]);
      expect(spoken(t, "day-close-refunds-returned")).toBe("Refunds that didn’t go through, +$9.00");
      t.unmount();
    });

  test("$9 failed on the card and $9 in cash is one refund of $9.00, never $18.00 and never \"1 payments\"", async () => {
    const t = await render(day({}, RETURNED));
    expect(words(t, "day-close-refunds")).toEqual(["Refunds", "$9.00", "1 payment"]);
    const all = t.root.findAll((n) => n.type === Text).map((n) => ([] as unknown[]).concat(n.props.children as unknown[]).join(""));
    expect(all.filter((w) => /\b1 payments|\$18\.00/.test(w))).toEqual([]);
    t.unmount();
  });

  test("a refund that failed after the close shows the late card on its own", async () => {
    const t = await render(day({ ...CLOSED, late: { ...NO_LATE, refundsReturned: { count: 1, amountMinor: 900 } } }));
    expect(words(t, "day-close-late").slice(0, 1)).toEqual(["Late payments since close"]);
    expect(words(t, "day-close-late-returned")).toEqual(["Refunds that didn’t go through", "+$9.00"]);
    expect(spoken(t, "day-close-late-returned")).toBe("Refunds that didn’t go through, +$9.00");
    t.unmount();
  });

  test("beside money given back since the close, both are said", async () => {
    const t = await render(day({ ...CLOSED, late: { ...NO_LATE, refundCount: 1, refundMinor: 900, refundsReturned: { count: 1, amountMinor: 900 } } }));
    const said = words(t, "day-close-late").join(" | ");
    expect(said).toContain("$9.00 refunded since close");
    expect(said).toContain("Refunds that didn’t go through | +$9.00");
    t.unmount();
  });

  test("a Mingla fee given back after the close is its own line, on its own or beside the rest", async () => {
    const alone = await render(day({ ...CLOSED, late: { ...NO_LATE, minglaFeesReturnedMinor: 45 } }));
    expect(words(alone, "day-close-late").slice(0, 1)).toEqual(["Late payments since close"]);
    expect(words(alone, "day-close-late-fees")).toEqual(["Mingla fees given back", "+$0.45"]);
    expect(spoken(alone, "day-close-late-fees")).toBe("Mingla fees given back, +$0.45");
    alone.unmount();
    const both = await render(day({ ...CLOSED, late: { ...NO_LATE, refundCount: 1, refundMinor: 900, minglaFeesReturnedMinor: 45 } }));
    expect(words(both, "day-close-late").join(" | ")).toContain("$9.00 refunded since close | Mingla fees given back | +$0.45");
    both.unmount();
  });

  test("no fee line when none came back, or from a server that does not say", async () => {
    for (const late of [{ ...NO_LATE, refundCount: 1, refundMinor: 900, minglaFeesReturnedMinor: 0 }, { ...NO_LATE, refundCount: 1, refundMinor: 900 }]) {
      const t = await render(day({ ...CLOSED, late }));
      expect(find(t, "day-close-late")).toBeDefined();
      expect(find(t, "day-close-late-fees")).toBeUndefined();
      t.unmount();
    }
  });

  test.each([["none came back", NO_LATE], ["an older server", {}]])("no late card when nothing is late: %s", async (_why, late) => {
    const t = await render(day({ ...CLOSED, late }));
    expect(find(t, "day-close-late")).toBeUndefined();
    t.unmount();
  });

  test.each([
    ["a server that lists refunds", NO_LATE, [], "Exported.", false],
    ["an older server", {}, undefined, "Exported. One row per payment.", true],
  ])("the words about the export are true: %s", async (_who, late, refundRows, toast, onePerPayment) => {
    mockExport.mockResolvedValue({ venueName: "Harmattan Club", businessDate: "2026-12-27", currency: "USD", rows: [], refundRows });
    const t = await render(day({ ...CLOSED, late }));
    const said = (): string => t.root.findAll((n) => n.type === Text).map((n) => ([] as unknown[]).concat(n.props.children as unknown[]).join("")).join("\n");
    expect(said().includes("one row per payment")).toBe(onePerPayment);
    expect(said().replace(/\u00a0/g, " ")).toContain("Reopen needs money rights and your PIN again, within 7 days.");
    await TestRenderer.act(async () => {
      (find(t, "day-close-export")?.props.onPress as () => void)();
    });
    expect(said().split("\n")).toContain(toast);
    t.unmount();
  });

  test("only the lines that happened; the venue's own machine has its own", async () => {
    const t = await render(day({},
      { refundsReturned: { count: 0, amountMinor: 0, tipMinor: 0 }, refunds: { count: 1, amountMinor: 900, tipMinor: 100, byMethod: [{ method: "own_machine", count: 1, amountMinor: 900, tipMinor: 100 }] } }));
    expect(words(t, "day-close-refund-lines")).toEqual(["Card machine refunds", "−$10.00"]);
    t.unmount();
  });

  test("refunds to sort are said and never stop the close", async () => {
    const t = await render(day({ refundsToSort: 1 }, RETURNED));
    expect(words(t, "day-close-refunds-to-sort")).toEqual(["1 refund to sort out", "You can still close the day."]);
    expect(find(t, "day-close-count-open")?.props.disabled).toBe(false);
    t.unmount();
    const two = await render(day({ refundsToSort: 2 }));
    expect(words(two, "day-close-refunds-to-sort")[0]).toBe("2 refunds to sort out");
    two.unmount();
  });

  test("a closed day says what is still to sort, without offering to close again", async () => {
    const t = await render(day({ ...CLOSED, refundsToSort: 1 }));
    expect(words(t, "day-close-refunds-to-sort")).toEqual(["1 refund to sort out"]);
    t.unmount();
  });

  test.each([["open", {}], ["closed", CLOSED]])("a server before this leaves the %s day as it was", async (_state, over) => {
    const t = await render(day(over));
    expect(find(t, "day-close-refund-lines")).toBeUndefined();
    expect(find(t, "day-close-refunds-to-sort")).toBeUndefined();
    t.unmount();
  });
});
