/* eslint-disable @typescript-eslint/no-require-imports, import/first */
/**
 * issue #3281 (bundle 5, Fleet Decision 2 F9) — the Tap to Pay sale route
 * shows its closed state only before a tap has started. When the event closes
 * (every date cancelled) while a charge is in flight (the card being read, the
 * sale being saved) or after the card may have been charged (save_failed,
 * unknown_result), the screen keeps that progress or recovery: never
 * tap-state-closed over a charged card.
 *
 * The sale flow is a stand-in that hands its onState to the test, so each
 * state is reached exactly; the screen, its gate and the session are real.
 *
 *   R1 reading / saving → the progress stays after the event closes;
 *   R2 save_failed → "Paid, still saving" and Save again stay;
 *   R3 unknown_result → Check again stays;
 *   R0 the harness is live: closed while still idle → tap-state-closed.
 *
 * FAILS-ON-REVERT: drop `state.kind === "idle"` from the closed branch in
 * renderBody → R1, R2, R3 show tap-state-closed.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_tap_closed_recovery.implementor.test.tsx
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

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    Button: (p: { label: string; onPress: () => void; disabled?: boolean; testID?: string }) =>
      R.createElement(Pressable, { onPress: p.onPress, disabled: p.disabled, testID: p.testID }, R.createElement(Text, null, p.label)),
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual<Record<string, unknown>>("@tanstack/react-query"),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("../../../hooks/useEventDoorSales", () => ({ doorSaleKeys: { byEvent: () => ["door-sales"] } }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { success: () => undefined } }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: () => undefined } }));
jest.mock("../../../diagnostics/reportNonFatal", () => ({ reportNonFatal: () => undefined }));
jest.mock("../../../services/terminal/tapToPayIosLocation", () => ({ tapLocationReadyForSale: () => true }));
jest.mock("../../../hooks/useTapToPayAvailability", () => ({
  ...jest.requireActual<Record<string, unknown>>("../../../hooks/useTapToPayAvailability"),
  useTapToPayAvailability: () => mockAvailability,
}));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: mockEvent,
    brand: { id: "brand-1", displayName: "Door Brand", defaultCurrency: "GBP" },
  }),
}));
jest.mock("../../../services/terminal/doorTapEdge", () => ({
  createDoorPayCodeForLines: jest.fn(),
  createDoorTapIntent: (...args: unknown[]) => mockCreateIntent(...args),
  completeDoorTapIntent: jest.fn(),
  cancelDoorTapIntent: jest.fn(async () => undefined),
  markDoorTapOutcomeSeen: jest.fn(async () => undefined),
  DoorTapError: class DoorTapError extends Error {},
}));

jest.mock("../../../services/terminal/tapToPayFlow", () => {
  const actual = jest.requireActual<Record<string, unknown>>("../../../services/terminal/tapToPayFlow");
  class FakeTapToPaySaleFlow {
    constructor(input: { onState: (state: unknown) => void }) {
      mockFlows.push(input);
    }
    start = async (): Promise<void> => undefined;
    closeSale = async (): Promise<void> => undefined;
    recheckOnForeground = async (): Promise<void> => undefined;
    retryConfirm = async (): Promise<void> => undefined;
    retrySave = async (): Promise<void> => undefined;
    tryAnotherCard = async (): Promise<void> => undefined;
    getReceiptFacts = (): null => null;
  }
  return { ...actual, TapToPaySaleFlow: FakeTapToPaySaleFlow };
});
const mockFlows: { onState: (state: unknown) => void }[] = [];

let mockEvent: Record<string, unknown> | null = null;
let mockAvailability: Record<string, unknown> = { available: true, needsSetup: false, reason: "ok" };
const mockCreateIntent = jest.fn((..._args: unknown[]) => new Promise(() => undefined));

import { TapToPaySaleScreen } from "../tap/TapToPaySaleScreen";
import { DOOR_MODE_COPY } from "../doorModeCopy";
import { encodeTapToPayDraft } from "../../../services/terminal/tapToPayDraft";
import { resetTapToPaySessionForTests, updateTapToPaySession } from "../../../services/terminal/tapToPaySession";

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
const DRAFT = encodeTapToPayDraft({
  lines: [{ ticketTypeId: "tier-1", quantity: 1 }],
  eventDateId: null,
  buyerPhone: null,
  phoneCountryIso: null,
} as never);
const terminalClient = () => ({
  ensureReaderConnected: jest.fn(async () => ({})),
  checkDeviceSupport: async () => ({ supported: true }),
  retrievePaymentIntent: async () => ({}),
  collectPaymentMethod: async () => ({}),
  confirmPaymentIntent: async () => ({}),
  cancelCollectPaymentMethod: async () => ({}),
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const screen = (): React.ReactElement => <TapToPaySaleScreen eventId="event-1" saleId="new" rawDraft={DRAFT} />;
const mount = async (): Promise<Tree> => {
  let tree: Tree | undefined;
  await act(() => {
    tree = renderer.create(screen());
  });
  mounted.push(tree as Tree);
  await settle();
  return tree as Tree;
};
const byId = (tree: Tree, id: string): Node[] => tree.root.findAll((n) => n.props.testID === id);
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(" "));

beforeEach(() => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  Object.defineProperty(Platform, "Version", { value: "18.1", configurable: true });
  resetTapToPaySessionForTests();
  updateTapToPaySession({ status: "ready", client: terminalClient(), errorMessage: null } as never);
  mockCreateIntent.mockClear();
  mockReplace.mockClear();
  mockFlows.length = 0;
  mockAvailability = { available: true, needsSetup: false, reason: "ok" };
});

const AMOUNT = { totalCents: 1000, currency: "GBP" };
const ALL_CANCELLED = { multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20", true)] };

/** Open event, the flow started, the test moves it to `state`, then every date is cancelled. */
const closeDuring = async (state: Record<string, unknown> | null): Promise<Tree> => {
  mockEvent = eventWith();
  const tree = await mount();
  expect(mockFlows).toHaveLength(1);
  if (state !== null) {
    await act(() => {
      (mockFlows[0] as { onState: (s: unknown) => void }).onState(state);
    });
    expect(byId(tree, `tap-state-${String(state.kind)}`).length).toBeGreaterThan(0);
  }
  mockEvent = eventWith(ALL_CANCELLED);
  await act(() => {
    tree.update(screen());
  });
  await settle();
  return tree;
};

describe("#3281 F9 — the Tap to Pay sale route never hides a started tap behind the closed state", () => {
  test("R0: closed while the tap is still idle → tap-state-closed (the harness is live)", async () => {
    const tree = await closeDuring(null);
    expect(byId(tree, "tap-state-closed").length).toBeGreaterThan(0);
  });

  test.each(["reading", "saving"])("R1: closed while the charge is %s → the progress stays", async (kind) => {
    const tree = await closeDuring({ kind, amount: AMOUNT });
    expect(byId(tree, "tap-state-closed")).toHaveLength(0);
    expect(byId(tree, `tap-state-${kind}`).length).toBeGreaterThan(0);
    expect(textOf(tree.root)).not.toContain(DOOR_MODE_COPY.closedBody);
  });

  test("R2: closed while save_failed → Paid, still saving and Save again stay", async () => {
    const tree = await closeDuring({ kind: "save_failed", amount: AMOUNT, message: "Couldn't save the sale yet." });
    expect(byId(tree, "tap-state-closed")).toHaveLength(0);
    expect(byId(tree, "tap-state-save_failed").length).toBeGreaterThan(0);
    expect(byId(tree, "tap-save-failed-paid-line").length).toBeGreaterThan(0);
    expect(byId(tree, "tap-save-again").length).toBeGreaterThan(0);
  });

  test("R3: closed while unknown_result → Check again stays", async () => {
    const tree = await closeDuring({ kind: "unknown_result", amount: AMOUNT });
    expect(byId(tree, "tap-state-closed")).toHaveLength(0);
    expect(byId(tree, "tap-state-unknown_result").length).toBeGreaterThan(0);
    expect(byId(tree, "tap-unknown-retry").length).toBeGreaterThan(0);
  });
});
