/* eslint-disable @typescript-eslint/no-require-imports, import/first */
/**
 * issue #3281 (bundle 5, Fleet Decision 2 F7) — a Tap to Pay Charge pressed
 * while the Terminal session is still starting waits with no flow and no
 * intent ("Getting ready…"). If the event closes then (every date cancelled),
 * Door mode's closed effect calls `discard`; that must end the waiting
 * attempt and put the tap state back to idle, so Door mode reaches its closed
 * state instead of sticking on "Getting ready…" forever.
 *
 * This runs the REAL useDoorModeTapSale and the real Tap to Pay session store
 * inside the real DoorModeScreen (only the data hooks and leaf UI are mocked).
 *
 *   P1 open event, Terminal still starting: Charge → "Getting ready…" and no
 *      intent (the harness is live);
 *   P2 the event closes while that Charge waits → door-mode-closed, no
 *      "Getting ready…", and a later Terminal "ready" starts no sale.
 *
 * FAILS-ON-REVERT: `discard` returning early when there is no flow (without
 * putting the state back to idle) → P2 stays on "Getting ready…" with no
 * door-mode-closed.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_discard_pending.implementor.test.tsx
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
jest.mock("../DoorModePayCodeSheet", () => ({ DoorModePayCodeSheet: () => null }));
jest.mock("../doorModeMethodMemory", () => ({
  readDoorMethodMemory: async () => ({ method: "tap_to_pay", noted: true }),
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
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }) }));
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
  doorSaleKeys: { byEvent: () => ["door-sales"] },
  useCanTakeDoorPayment: () => ({ data: true }),
  useCreateDoorPayCode: () => ({ mutateAsync: jest.fn() }),
  useDoorPayCodeQuote: () => ({ data: null, error: null }),
  useEventDoorSales: () => ({ data: [] }),
  useRecordDoorSale: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock("../../../hooks/useDoorCashQuote", () => ({
  useDoorCashQuote: () => ({ data: { totalCents: 1000, currency: "GBP", freeByTicketTypeId: {}, freeBlocked: false } }),
}));
jest.mock("../../../services/terminal/doorTapEdge", () => ({
  createDoorTapIntent: (...args: unknown[]) => mockCreateIntent(...args),
  completeDoorTapIntent: jest.fn(),
  cancelDoorTapIntent: jest.fn(async () => undefined),
  markDoorTapOutcomeSeen: jest.fn(async () => undefined),
  DoorTapError: class DoorTapError extends Error {},
}));

let mockEvent: Record<string, unknown> | null = null;
const mockCreateIntent = jest.fn((..._args: unknown[]) => new Promise(() => undefined));

import { DoorModeScreen } from "../DoorModeScreen";
import { DOOR_MODE_COPY } from "../doorModeCopy";
import { resetTapToPaySessionForTests, updateTapToPaySession } from "../../../services/terminal/tapToPaySession";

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
const DRAFT = Buffer.from(JSON.stringify({ lines: [{ ticketTypeId: "tier-1", quantity: 1 }], eventDateId: null })).toString("base64");
const terminalClient = () => ({
  ensureReaderConnected: jest.fn(async () => ({})),
  checkDeviceSupport: async () => ({ supported: true }),
  retrievePaymentIntent: async () => ({}),
  collectPaymentMethod: async () => ({}),
  confirmPaymentIntent: async () => ({}),
  cancelCollectPaymentMethod: async () => ({}),
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const screen = (): React.ReactElement => (
  <DoorModeScreen eventId="event-1" source="test" pick={false} rawDraft={DRAFT} methodParam={null} />
);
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
const pressable = (tree: Tree, id: string): Node =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === "function")[0] as Node;
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(" "));
const GETTING_READY = "Getting Tap to Pay on iPhone ready";

/** Open event, Terminal still starting, Charge pressed: the attempt waits. */
const chargeWhileStarting = async (): Promise<Tree> => {
  updateTapToPaySession({ status: "initializing", client: null, errorMessage: null } as never);
  const tree = await mount();
  await act(() => {
    pressable(tree, "door-mode-charge").props.onPress();
  });
  await settle();
  return tree;
};

beforeEach(() => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  Object.defineProperty(Platform, "Version", { value: "18.1", configurable: true });
  resetTapToPaySessionForTests();
  mockEvent = eventWith();
  mockCreateIntent.mockClear();
  mockPush.mockClear();
});

describe("#3281 F7 — discarding a Charge that waits for Terminal returns Door mode to idle", () => {
  test("P1: a Charge while Terminal is starting shows Getting ready and creates no intent yet", async () => {
    const tree = await chargeWhileStarting();
    expect(textOf(tree.root)).toContain(GETTING_READY);
    expect(byId(tree, "door-mode-closed")).toHaveLength(0);
    expect(mockCreateIntent).not.toHaveBeenCalled();
  });

  test("P2: the event closes while that Charge waits → door-mode-closed; a later ready Terminal starts no sale", async () => {
    const tree = await chargeWhileStarting();
    expect(textOf(tree.root)).toContain(GETTING_READY);
    mockEvent = eventWith(ALL_CANCELLED);
    await act(() => {
      tree.update(screen());
    });
    await settle();
    const closed = byId(tree, "door-mode-closed");
    expect(closed.length).toBeGreaterThan(0);
    expect(textOf(closed[0] as Node)).toContain(DOOR_MODE_COPY.closedBody);
    expect(textOf(tree.root)).not.toContain(GETTING_READY);
    // The waiting Charge is gone: Terminal coming up later never starts it.
    await act(() => {
      updateTapToPaySession({ status: "ready", client: terminalClient(), errorMessage: null } as never);
    });
    await settle();
    expect(mockCreateIntent).not.toHaveBeenCalled();
    expect(byId(tree, "door-mode-closed").length).toBeGreaterThan(0);
  });
});
