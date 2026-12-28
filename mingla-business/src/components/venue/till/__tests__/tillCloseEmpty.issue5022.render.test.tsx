/**
 * Issue #5022 — an open check with nothing left on it can be closed.
 *
 * The real TillScreen, basket and Button are mounted at phone width; only the
 * Till's network hooks are stubbed. The server decides whether the check may
 * close (issue_5022_till_close_empty.implementor.pg17.test.sql).
 *
 * FAILS ON REVERT: without the button the check has no way out, and the phone's
 * bottom button stays off, so the check panel cannot be opened from it.
 */

import React from "react";
import { Dimensions } from "react-native";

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

// ---- Boundary stubs (native-only deps with no jest side). ------------------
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
    Easing: {
      bezier: () => () => 0,
      linear: () => 0,
      out: (fn: unknown) => fn,
      inOut: (fn: unknown) => fn,
      ease: () => 0,
      in: (fn: unknown) => fn,
      cubic: () => 0,
    },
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
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));

// ---- Data -----------------------------------------------------------------
const round = (state: string, voided: boolean): unknown => ({
  id: "l1", kind: "menu_round", state, amountMinor: voided ? 0 : 1100000, label: null, orderId: "o1", groupId: null, sent: state !== "held",
  fulfillmentStatus: null, pickupCode: null, sentAt: null, acknowledgedAt: null, stationTickets: [],
  items: [{ id: "i1", menuItemId: "suya", name: "Suya", quantity: 1, unitMinor: 1000000, lineTotalMinor: 1000000, notes: null, modifiers: [], voided, prepState: "pending" }],
});
/** The one round on the check was voided: nothing is left on it. */
const EMPTY_SALE = {
  id: "11111111-1111-4111-8111-111111111111",
  venueId: "v1",
  state: "open",
  checkLabel: "Ada",
  spotId: null,
  spotLabel: null,
  serverUserId: "u1",
  currency: "NGN",
  subtotalMinor: 0,
  serviceChargeMinor: 0,
  totalDueMinor: 0,
  paidMinor: 0,
  remainingMinor: 0,
  overpaidMinor: 0,
  settledOutside: null,
  version: 7,
  businessDate: null,
  pendingPayment: false,
  lines: [round("voided", true)] as unknown[],
  payments: [] as unknown[],
  creditMinor: 0,
  creditUsedMinor: 0,
};
const CATALOG = {
  venueId: "v1",
  brandId: "b1",
  venueName: "Gameland QA",
  currency: "NGN",
  serviceChargeBps: 1000,
  canManageMoney: true,
  tipsEnabled: false,
  tipBpsOptions: [],
  tapAvailable: false,
  menus: [{ id: "m1", name: "Food", items: [{ id: "suya", name: "Suya", priceMinor: 1000000, orderable: true, station: "kitchen", modifierGroups: [] }] }],
  spots: [],
};

const mockCheckRow = {
  id: EMPTY_SALE.id, checkLabel: "Ada", spotLabel: null, state: "open", currency: "NGN", totalDueMinor: 0, paidMinor: 0,
  createdAt: null, paidAt: null, waitingForPayment: false,
};

const mockState: { sale: unknown; refuse: string | null } = { sale: EMPTY_SALE, refuse: null };
const mockCalls = {
  pay: jest.fn(),
  closeEmpty: jest.fn(),
  refreshSale: jest.fn(),
  startTillScan: jest.fn(),
};

jest.mock("../../../../hooks/useVenueTill", () => {
  const mutation = (value: () => unknown, spy?: jest.Mock) => ({
    mutateAsync: jest.fn(async (input: unknown) => {
      spy?.(input);
      return value();
    }),
    isPending: false,
  });
  return {
    useTillCatalog: () => ({ data: CATALOG, isLoading: false, isError: false, refetch: jest.fn() }),
    useTillChecks: () => ({ data: { open: [mockCheckRow], paid: [] }, isLoading: false }),
    useTillSale: (_v: string, saleId: string | null) => ({ data: saleId === null ? null : mockState.sale }),
    useTillServers: () => ({ data: [], isLoading: false, isError: false, refetch: jest.fn() }),
    useTillActions: () => ({
      open: mutation(() => mockState.sale),
      addMenu: mutation(() => mockState.sale),
      addOffer: mutation(() => mockState.sale),
      voidLine: mutation(() => mockState.sale),
      send: mutation(() => mockState.sale),
      pay: mutation(() => ({ sale: mockState.sale, paymentId: "p", changeMinor: 0, replayed: false }), mockCalls.pay),
      closeEmpty: {
        isPending: false,
        mutateAsync: async (input: unknown) => {
          mockCalls.closeEmpty(input);
          if (mockState.refuse !== null) throw new (jest.requireMock("../../../../services/venueTillService") as { TillError: new (c: string) => Error }).TillError(mockState.refuse);
          return { ...(mockState.sale as object), state: "voided" };
        },
      },
      receipt: mutation(() => ({ sendsLeft: 2 })),
      refund: mutation(() => mockState.sale),
      refundLine: mutation(() => mockState.sale),
      relabel: mutation(() => mockState.sale),
      setServer: mutation(() => mockState.sale),
      refreshSale: mockCalls.refreshSale,
      // TEST-MOD-APPROVED #4490: useTillActions gained refreshStock (08-O5 fix 2, O5-B2).
      refreshStock: jest.fn(),
    }),
  };
});
jest.mock("../../../../services/venueTillService", () => {
  class TillError extends Error {
    code: string;
    item: string | null = null;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
    freeAt: string | null = null;
    nextAt: string | null = null;
    unitName: string | null = null;
  }
  return {
    TillError,
    cancelTillPayCode: jest.fn(),
    fetchTillPayCode: jest.fn(),
    keepTillLatePayment: jest.fn(),
    startTillScan: jest.fn(async (input: unknown) => {
      mockCalls.startTillScan(input);
      return { paymentId: "p", method: "scan", amountMinor: 0, tipMinor: 0, code: null, payUrl: null, expiresAt: null };
    }),
    startTillTap: jest.fn(),
    textTillPayCode: jest.fn(),
  };
});
jest.mock("../../../../services/venueStationService", () => ({
  runStationAction: jest.fn(),
  StationError: class StationError extends Error {},
}));
jest.mock("../../../../hooks/useVenueOffers", () => ({ useVenueOffers: () => ({ data: { offers: [] } }) }));
jest.mock("../../../../hooks/useStationsEntry", () => ({ useStationsEntry: () => false }));
jest.mock("../../../../hooks/useTapToPayBrandFacts", () => ({ useTapToPayBrandFacts: () => null }));
jest.mock("../../../../hooks/useTapToPayRelease", () => ({ useTapToPayRelease: () => ({ live: false }) }));
jest.mock("../../../../hooks/useUnsavedChangesGuard", () => ({ useUnsavedChangesGuard: () => undefined }));
jest.mock("../../../../services/terminal/tapToPayDevice", () => ({ currentTapToPayDevice: () => null }));
jest.mock("../../../../services/terminal/tapToPaySession", () => ({ setTapToPayScope: () => undefined }));
jest.mock("../../../../utils/floorPdf", () => ({ openFloorPdf: jest.fn() }));
jest.mock("../tillTapAvailability", () => ({ tillTapOffer: () => ({ kind: "hidden" }) }));
jest.mock("../ReceiptStep", () => ({ ReceiptStep: () => null }));
// The card panels' insides (Terminal, QR) are not under test; the id the sheet sends is.
jest.mock("../TillTapPanel", () => ({ TillTapPanel: () => null }));
jest.mock("../TillScanPanel", () => ({ TillScanPanel: () => null }));

// eslint-disable-next-line import/first -- the mocks above must be registered first
import { TillScreen } from "../TillScreen";
// eslint-disable-next-line import/first
import { nothingLeftOnCheck } from "../tillModel";

const payment = (state: string): Record<string, unknown> =>
  ({ id: `p-${state}`, state, method: "cash", amountMinor: 100, tipMinor: 0, refundedMinor: state === "refunded" ? 100 : 0, reference: "T1", lines: [] });
const find = (tree: RenderTree, testID: string): RenderTreeNode => {
  const target = tree.root.findAll((n) => n.props.testID === testID && typeof n.props.onPress === "function")[0];
  expect({ testID, found: target !== undefined }).toEqual({ testID, found: true });
  return target;
};
const press = async (tree: RenderTree, testID: string): Promise<void> => {
  const target = find(tree, testID);
  await TestRenderer.act(async () => {
    (target.props.onPress as () => void)();
  });
};
const settle = async (): Promise<void> => {
  await TestRenderer.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
};
const mount = async (): Promise<RenderTree> => {
  let tree: RenderTree | null = null;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<TillScreen venueId="v1" openChecksOnStart />);
  });
  return tree as unknown as RenderTree;
};
const has = (tree: RenderTree, testID: string): boolean => tree.root.findAll((n) => n.props.testID === testID).length > 0;
const openCheck = async (): Promise<RenderTree> => {
  const t = await mount();
  await press(t, `till-check-${EMPTY_SALE.id}`);
  await settle();
  return t;
};

describe("#5022: Close check on a check with nothing left on it", () => {
  beforeAll(() => {
    Dimensions.set({ window: { width: 375, height: 667, scale: 2, fontScale: 1 }, screen: { width: 375, height: 667, scale: 2, fontScale: 1 } });
  });
  beforeEach(() => {
    for (const spy of Object.values(mockCalls)) spy.mockClear();
    mockState.refuse = null;
  });

  test.each([
    ["every item voided", EMPTY_SALE],
    ["nothing ever added", { ...EMPTY_SALE, lines: [] }],
    ["its payment refunded in full", { ...EMPTY_SALE, payments: [payment("refunded")] }],
  ])("%s: one tap closes it with the check version, says so, and shows a new sale", async (_name, sale) => {
    mockState.sale = sale;
    const t = await openCheck();
    if (!has(t, "till-close-empty")) await press(t, "till-bar-pay");
    // The phone's bottom button opens the check panel, so Close check can be reached again.
    expect(t.root.findAll((n) => n.props.testID === "till-bar-pay" && typeof n.props.label === "string")[0]?.props.disabled).toBe(false);
    const button = t.root.findAll((n) => n.props.testID === "till-close-empty" && typeof n.props.label === "string")[0];
    expect(button?.props.label).toBe("Close check");
    expect(has(t, "till-pay")).toBe(false);
    await press(t, "till-close-empty");
    await settle();
    expect(mockCalls.closeEmpty.mock.calls).toEqual([[{ saleId: EMPTY_SALE.id, expectedVersion: 7 }]]);
    expect(mockCalls.pay).not.toHaveBeenCalled();
    expect(t.root.findAll((n) => n.props.message === "Check closed. Nothing was left on it.").length).toBeGreaterThan(0);
    expect(has(t, "till-close-empty")).toBe(false);
    t.unmount();
  });

  test.each([
    ["till_check_not_empty", "Something is still on this check. A guest may have just ordered. Finish or void what's left, then close it."],
    ["till_refund_not_finished", "A card refund on this check hasn't finished yet. Close the check once it has."],
  ])("%s: the refusal is said, the check is read again and stays on screen", async (code, words) => {
    mockState.sale = EMPTY_SALE;
    mockState.refuse = code;
    const t = await openCheck();
    if (!has(t, "till-close-empty")) await press(t, "till-bar-pay");
    await press(t, "till-close-empty");
    await settle();
    expect(t.root.findAll((n) => n.props.message === words).length).toBeGreaterThan(0);
    expect(mockCalls.refreshSale).toHaveBeenCalledWith(EMPTY_SALE.id);
    expect(has(t, "till-close-empty")).toBe(true);
    t.unmount();
  });

  test.each([
    ["a round is still on it", { lines: [round("committed", false)], subtotalMinor: 1000000, totalDueMinor: 1100000, remainingMinor: 1100000 }],
    ["an unsent round is on it", { lines: [round("held", false)] }],
    ["a payment is waiting", { pendingPayment: true }],
    ["money was taken", { paidMinor: 100, overpaidMinor: 100 }],
    ["a deposit is on it", { creditMinor: 500000 }],
    ["a payment is still held", { payments: [payment("refunded"), payment("paid")] }],
    ["only part of a payment went back", { payments: [payment("partially_refunded")] }],
    ["it is already closed", { state: "voided" }],
  ])("not offered when %s", (_why, change) => {
    expect(nothingLeftOnCheck({ ...EMPTY_SALE, ...change } as never, [])).toBe(false);
    expect(nothingLeftOnCheck(EMPTY_SALE as never, [])).toBe(true);
  });
  test("not offered while new items wait to be added, or with no check", () => {
    expect(nothingLeftOnCheck(EMPTY_SALE as never, [{}] as never)).toBe(false);
    expect(nothingLeftOnCheck(null, [])).toBe(false);
  });
});
