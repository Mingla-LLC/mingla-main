/* eslint-disable @typescript-eslint/no-require-imports, import/first */
/**
 * issue #3281 (bundle 5) — G5: per-event door entry has a lifecycle gate.
 * Door mode (/event/[id]/door/sell, reached from the ledger, deep links, Ari
 * and "Sell another") shows a closed state for an event that is cancelled or
 * whose every date is cancelled: no tiles, no chips, no quote, no Tap to Pay
 * scope, no sale. A charged card's recovery (unknown result, still saving) is
 * never hidden behind it, and the server's door_event_unavailable reads as
 * the same closed sentence on a cash sale.
 *
 *   D1 an open event: tiles, chips and the Tap to Pay scope as before;
 *   D2 every date cancelled (after the last night too) / operator-cancelled:
 *      door-mode-closed, no tiles or chips, no quote enabled, no scope; its
 *      button opens the ledger;
 *   D3 closed while a tap is in unknown_result / save_failed: the recovery
 *      stays on screen, the closed state does not;
 *   D4 closed while a tap ended without a charge: Charge never starts a tap,
 *      and (D4b) an event that closes while open closes the tap attempt;
 *   D5 a cash sale refused with door_event_unavailable shows the closed body;
 *   D6 the event closes while the Paid confirmation shows (a cash sale, and a
 *      tap whose approved attempt the closed effect discards back to idle):
 *      the confirmation stays and the closed state does not cover it;
 *   D7 the event closes while a pay code is open (Tap to Pay idle): the code
 *      can still be paid, so its sheet stays mounted until it settles (the
 *      Paid confirmation follows) or is cancelled (then the closed state).
 *
 * FAILS-ON-REVERT: drop `closed` from the render branch → D2; drop the
 * idle/paid condition → D3; drop the scope or quote `!closed` → D2; drop the
 * handleCharge `closed` guard → D4; drop the closed discard effect → D4b;
 * drop the cash error branch → D5; drop `&& paid === null` from the closed
 * render branch → D6; drop `overlay !== "code"` from it → D7.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_closed.implementor.test.tsx
 */
import React from "react";
import { Platform } from "react-native";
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
  update: (element: React.ReactElement) => void;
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

// ---- Mocks (module factories may only read `mock*` names).
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    Button: (p: { label: string; onPress: () => void; disabled?: boolean; testID?: string }) =>
      R.createElement(Pressable, { onPress: p.onPress, disabled: p.disabled, testID: p.testID }, R.createElement(Text, null, p.label)),
  };
});
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? children : null),
}));
jest.mock("../../ui/SheetScrollLayout", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    SheetScrollLayout: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) =>
      R.createElement(R.Fragment, null, children, footer),
  };
});
jest.mock("../../ui/PhoneField", () => ({
  usePhoneEntry: () => ({ e164: null, isEmpty: true, countryIso: "GB", reset: () => undefined }),
}));
jest.mock("../DoorModeBuyerSheet", () => ({ DoorModeBuyerSheet: () => null, isValidDoorEmail: () => true }));
// The pay code sheet stands in as a node while it is open (D7 presses its callbacks).
jest.mock("../DoorModePayCodeSheet", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    DoorModePayCodeSheet: (p: { visible: boolean; codeId: string | null; onPaid: unknown; onDone: unknown }) =>
      p.visible ? R.createElement(View as unknown as string, { testID: "door-mode-pay-code-sheet", codeId: p.codeId, onPaid: p.onPaid, onDone: p.onDone }) : null,
  };
});
jest.mock("../doorModeMethodMemory", () => ({
  readDoorMethodMemory: async () => mockMemory,
  writeDoorMethodMemory: async () => undefined,
}));
jest.mock("../../brand/brandSetupAnalytics", () => ({ trackBrandSetup: () => undefined }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: () => undefined } }));
jest.mock("../../../diagnostics/reportNonFatal", () => ({ reportNonFatal: () => undefined }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { success: () => undefined } }));
jest.mock("../../../services/doorPayCodeService", () => ({ DoorPayCodeError: class DoorPayCodeError extends Error {} }));
jest.mock("../../../services/terminal/tapToPayIosLocation", () => ({ tapLocationReadyForSale: () => true }));
jest.mock("../../../lib/netinfoSafe", () => ({ useNetInfoSafe: () => ({ isConnected: true }) }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: (fn: () => void) => {
    const R = jest.requireActual<typeof import("react")>("react");
    R.useEffect(fn, [fn]);
  },
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: mockEvent,
    brand: { id: "brand-1", displayName: "Door Brand", defaultCurrency: "GBP" },
    isLoading: false,
  }),
}));
jest.mock("../../../hooks/useBusinessEvents", () => ({ useBusinessEventsForBrand: () => ({ data: [] }) }));
jest.mock("../../../hooks/useEventDateKeys", () => ({ useEventDateKeys: () => ({ data: [], isLoading: false }) }));
jest.mock("../../../hooks/useTapToPayAvailability", () => ({
  useTapToPayAvailability: () => ({ available: true, needsSetup: false, reason: "ok" }),
}));
jest.mock("../../../hooks/useEventDoorSales", () => ({
  useCanTakeDoorPayment: () => ({ data: true }),
  useCreateDoorPayCode: () => ({ mutateAsync: mockCreatePayCode }),
  useDoorPayCodeQuote: (input: { enabled: boolean }) => {
    mockQuoteEnabled.push(input.enabled);
    return { data: null, error: null };
  },
  useEventDoorSales: () => ({ data: [] }),
  useRecordDoorSale: () => ({ mutateAsync: mockRecordSale }),
}));
jest.mock("../../../hooks/useDoorCashQuote", () => ({
  useDoorCashQuote: (input: { enabled: boolean }) => {
    mockCashQuoteEnabled.push(input.enabled);
    return { data: { totalCents: 1000, currency: "GBP", freeByTicketTypeId: {}, freeBlocked: false } };
  },
}));
jest.mock("../../../services/terminal/tapToPaySession", () => ({
  setTapToPayScope: (scope: unknown) => mockScopes.push(scope),
  useTapToPayTerminal: () => ({ scope: null }),
}));
jest.mock("../useDoorModeTapSale", () => ({
  formatTapAmount: () => "£10.00",
  useDoorModeTapSale: () => ({
    state: mockTapState,
    charge: mockTapCharge,
    discard: mockTapDiscard,
    reset: () => undefined,
    checkAgain: async () => undefined,
    saveAgain: async () => undefined,
    receiptFacts: () => ({ paymentIntentId: null, feeCents: null }),
    busy: false,
  }),
}));

let mockEvent: Record<string, unknown> | null = null;
let mockMemory: { method: string; noted: boolean } = { method: "cash", noted: true };
let mockTapState: Record<string, unknown> = { kind: "idle" };
const mockTapCharge = jest.fn();
const mockTapDiscard = jest.fn();
const mockRecordSale = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreatePayCode = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockScopes: unknown[] = [];
const mockQuoteEnabled: boolean[] = [];
const mockCashQuoteEnabled: boolean[] = [];

import { DoorModeScreen } from "../DoorModeScreen";
import { DOOR_MODE_COPY } from "../doorModeCopy";
import { DoorSaleError } from "../../../services/doorSaleErrors";

const AMOUNT = { totalCents: 1000, currency: "GBP" };
const TIER = {
  id: "tier-1",
  name: "General",
  isFree: false,
  priceGbp: 10,
  visibility: "public",
  availableAt: "both",
  displayOrder: 0,
  validDayIds: null,
};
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
  tickets: [TIER],
  ...over,
});
const ALL_CANCELLED = { multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20", true)] };
// tapToPayDraft's own format: base64 JSON with the lines.
const DRAFT = Buffer.from(JSON.stringify({ lines: [{ ticketTypeId: "tier-1", quantity: 1 }], eventDateId: null })).toString("base64");

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const mount = async (methodParam: string | null = "cash"): Promise<Tree> => {
  let tree: Tree | undefined;
  await act(() => {
    tree = renderer.create(
      <DoorModeScreen eventId="event-1" source="test" pick={false} rawDraft={DRAFT} methodParam={methodParam} />,
    );
  });
  mounted.push(tree as Tree);
  await settle();
  return tree as Tree;
};
const byId = (tree: Tree, id: string): Node[] => tree.root.findAll((n) => n.props.testID === id);
const pressable = (tree: Tree, id: string): Node =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === "function")[0] as Node;
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(" "));

beforeEach(() => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  mockEvent = eventWith();
  mockMemory = { method: "cash", noted: true };
  mockTapState = { kind: "idle" };
  mockTapCharge.mockClear();
  mockTapDiscard.mockClear();
  mockRecordSale.mockReset();
  mockCreatePayCode.mockReset();
  mockPush.mockClear();
  mockScopes.length = 0;
  mockQuoteEnabled.length = 0;
  mockCashQuoteEnabled.length = 0;
});

describe("#3281 bundle 5 — Door mode is closed for a cancelled event", () => {
  test("D1: an open event shows its tiles and chips and serves Tap to Pay", async () => {
    const tree = await mount();
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
    expect(byId(tree, "door-mode-tiles").length).toBeGreaterThan(0);
    expect(byId(tree, "door-mode-chips").length).toBeGreaterThan(0);
    expect(mockScopes).toContainEqual({ brandId: "brand-1", eventId: "event-1", merchantDisplayName: "Door Brand" });
    expect(mockCashQuoteEnabled).toContain(true);
  });

  test.each([
    ["every date cancelled", ALL_CANCELLED],
    ["every date cancelled, long after the last night", { ...ALL_CANCELLED, multiDates: [night("d1", "2020-01-01", true)], date: "2020-01-01" }],
    ["operator-cancelled", { whenMode: "single", multiDates: null, status: "cancelled" }],
  ])("D2: %s → door-mode-closed; no tiles, chips, quote or Tap to Pay scope", async (_label, over) => {
    mockEvent = eventWith(over);
    // A card method (the pay code quote) and cash (the server's cash quote).
    mockMemory = { method: "pay_code", noted: true };
    await mount(null);
    const tree = await mount("cash");
    const closed = byId(tree, "door-mode-closed");
    expect(closed.length).toBeGreaterThan(0);
    expect(textOf(closed[0] as Node)).toContain(DOOR_MODE_COPY.closedTitle);
    expect(textOf(closed[0] as Node)).toContain(DOOR_MODE_COPY.closedBody);
    expect(byId(tree, "door-mode-tiles")).toHaveLength(0);
    expect(byId(tree, "door-mode-chips")).toHaveLength(0);
    expect(byId(tree, "door-mode-charge")).toHaveLength(0);
    expect(mockQuoteEnabled).not.toContain(true);
    expect(mockCashQuoteEnabled).not.toContain(true);
    expect(mockScopes.filter((s) => s !== null)).toEqual([]);
    await act(() => {
      pressable(tree, "door-mode-closed-sales").props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith("/event/event-1/door");
  });

  test.each(["unknown_result", "save_failed"])(
    "D3: closed while a tap is in %s → the recovery stays; the closed state does not cover it",
    async (kind) => {
      mockEvent = eventWith(ALL_CANCELLED);
      mockTapState = kind === "unknown_result" ? { kind, amount: AMOUNT } : { kind, amount: AMOUNT, message: "Paid, still saving." };
      const tree = await mount();
      expect(byId(tree, "door-mode-closed")).toHaveLength(0);
      expect(byId(tree, "door-mode-tap-blocking").length).toBeGreaterThan(0);
      expect(byId(tree, kind === "unknown_result" ? "door-mode-tap-unknown" : "door-mode-tap-save-failed").length).toBeGreaterThan(0);
    },
  );

  test("D4: closed while a tap ended without a charge → the attempt is closed and Charge never starts a tap", async () => {
    mockEvent = eventWith(ALL_CANCELLED);
    mockMemory = { method: "tap_to_pay", noted: true };
    mockTapState = { kind: "declined", amount: AMOUNT, cardLabel: null };
    const tree = await mount(null);
    await act(() => {
      pressable(tree, "door-mode-charge").props.onPress();
    });
    expect(mockTapCharge).not.toHaveBeenCalled();
    // The same press on an open event does start the tap (the harness is live).
    mockEvent = eventWith();
    const open = await mount(null);
    await act(() => {
      pressable(open, "door-mode-charge").props.onPress();
    });
    expect(mockTapCharge).toHaveBeenCalledTimes(1);
  });

  test("D4b: an event that closes while the screen is open closes the open tap attempt", async () => {
    mockMemory = { method: "tap_to_pay", noted: true };
    mockTapState = { kind: "declined", amount: AMOUNT, cardLabel: null };
    const tree = await mount(null);
    mockTapDiscard.mockClear();
    mockEvent = eventWith(ALL_CANCELLED);
    await act(() => {
      tree.update(<DoorModeScreen eventId="event-1" source="test" pick={false} rawDraft={DRAFT} methodParam={null} />);
    });
    await settle();
    expect(mockTapDiscard).toHaveBeenCalled();
  });

  test("D5: a cash sale refused with door_event_unavailable says the event is closed", async () => {
    mockRecordSale.mockRejectedValue(new DoorSaleError("door_event_unavailable"));
    const tree = await mount("cash");
    await act(() => {
      pressable(tree, "door-mode-charge").props.onPress();
    });
    await act(() => {
      pressable(tree, "door-mode-confirm-cash").props.onPress();
    });
    await settle();
    expect(mockRecordSale).toHaveBeenCalledTimes(1);
    const banner = byId(tree, "door-mode-banner");
    expect(banner.length).toBeGreaterThan(0);
    expect(textOf(banner[0] as Node)).toContain(DOOR_MODE_COPY.closedBody);
  });

  const closeEvent = async (tree: Tree): Promise<void> => {
    mockEvent = eventWith(ALL_CANCELLED);
    await act(() => {
      tree.update(<DoorModeScreen eventId="event-1" source="test" pick={false} rawDraft={DRAFT} methodParam={null} />);
    });
    await settle();
  };

  test("D6: the event closes while a cash sale's Paid confirmation shows → the confirmation stays", async () => {
    mockRecordSale.mockResolvedValue({ orderId: "order-1", ticketIds: ["t-1"] });
    const tree = await mount(null);
    await act(() => {
      pressable(tree, "door-mode-charge").props.onPress();
    });
    await act(() => {
      pressable(tree, "door-mode-confirm-cash").props.onPress();
    });
    await settle();
    expect(byId(tree, "door-mode-paid").length).toBeGreaterThan(0);
    await closeEvent(tree);
    expect(byId(tree, "door-mode-paid").length).toBeGreaterThan(0);
    expect(textOf(byId(tree, "door-mode-paid")[0] as Node)).toContain(DOOR_MODE_COPY.paid("£10.00"));
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
  });

  test("D6b: the event closes while a tap's Paid confirmation shows → the confirmation stays after the discard", async () => {
    mockMemory = { method: "tap_to_pay", noted: true };
    mockTapState = {
      kind: "approved",
      amount: AMOUNT,
      result: { orderId: "order-1", ticketIds: ["t-1"] },
      cardLabel: "Visa •• 4242",
    };
    const tree = await mount(null);
    expect(byId(tree, "door-mode-paid").length).toBeGreaterThan(0);
    // The closed effect discards the approved attempt (DISCARDABLE): the hook is idle again.
    mockTapState = { kind: "idle" };
    await closeEvent(tree);
    expect(mockTapDiscard).toHaveBeenCalled();
    expect(byId(tree, "door-mode-paid").length).toBeGreaterThan(0);
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
  });
  const openPayCode = async (): Promise<Tree> => {
    mockMemory = { method: "pay_code", noted: true };
    mockCreatePayCode.mockResolvedValue({ codeId: "code-1" });
    const tree = await mount(null);
    await act(() => {
      pressable(tree, "door-mode-charge").props.onPress();
    });
    await settle();
    expect(mockCreatePayCode).toHaveBeenCalledTimes(1);
    expect(byId(tree, "door-mode-pay-code-sheet").length).toBeGreaterThan(0);
    return tree;
  };
  const sheet = (tree: Tree): Node => byId(tree, "door-mode-pay-code-sheet")[0] as Node;

  test("D7: the event closes while a pay code is open → its sheet stays until the code is paid", async () => {
    const tree = await openPayCode();
    await closeEvent(tree);
    expect(byId(tree, "door-mode-pay-code-sheet").length).toBeGreaterThan(0);
    expect(sheet(tree).props.codeId).toBe("code-1");
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
    // The buyer pays the code after the close: the sale settles and is confirmed.
    await act(() => {
      sheet(tree).props.onPaid({ total: "£10.00", ticketCount: 1 });
    });
    await settle();
    expect(byId(tree, "door-mode-pay-code-sheet")).toHaveLength(0);
    expect(byId(tree, "door-mode-paid").length).toBeGreaterThan(0);
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
  });

  test("D7b: the event closes while a pay code is open → once the code is cancelled, the closed state shows", async () => {
    const tree = await openPayCode();
    await closeEvent(tree);
    expect(byId(tree, "door-mode-pay-code-sheet").length).toBeGreaterThan(0);
    await act(() => {
      sheet(tree).props.onDone();
    });
    await settle();
    expect(byId(tree, "door-mode-pay-code-sheet")).toHaveLength(0);
    expect(byId(tree, "door-mode-closed").length).toBeGreaterThan(0);
  });
});
