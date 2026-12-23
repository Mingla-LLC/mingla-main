/* eslint-disable @typescript-eslint/no-require-imports, import/first */
/**
 * issue #3281 (bundle 5) — G5: the Tap to Pay sale route
 * (/event/[id]/door/tap/new?draft=) is gated like Door mode. On an event that
 * is cancelled, or whose every date is cancelled, it never creates an intent
 * and never goes on to setup: it says door sales are closed and leads back to
 * the door ledger. An open event still starts the sale (the harness is live).
 *
 * FAILS-ON-REVERT: drop `closed ||` from the start effect → T1 creates an
 * intent; drop the closed branch in renderBody → T1 has no tap-state-closed;
 * drop `!closed` from the setup redirect → T3 goes to setup.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_tap_closed.implementor.test.tsx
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
const mount = async (): Promise<Tree> => {
  let tree: Tree | undefined;
  await act(() => {
    tree = renderer.create(<TapToPaySaleScreen eventId="event-1" saleId="new" rawDraft={DRAFT} />);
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
  mockAvailability = { available: true, needsSetup: false, reason: "ok" };
});

describe("#3281 bundle 5 — the Tap to Pay sale route is closed for a cancelled event", () => {
  test.each([
    ["every date cancelled", { multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20", true)] }],
    ["operator-cancelled", { whenMode: "single", multiDates: null, status: "cancelled" }],
  ])("T1: %s → no intent, no setup redirect; closed copy and a way back to the ledger", async (_label, over) => {
    mockEvent = eventWith(over);
    const tree = await mount();
    expect(mockCreateIntent).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    const closed = byId(tree, "tap-state-closed");
    expect(closed.length).toBeGreaterThan(0);
    expect(textOf(closed[0] as Node)).toContain(DOOR_MODE_COPY.closedTitle);
    expect(textOf(closed[0] as Node)).toContain(DOOR_MODE_COPY.closedBody);
    const back = tree.root.findAll(
      (n) => typeof n.props.onPress === "function" && textOf(n).includes(DOOR_MODE_COPY.closedCta),
    )[0] as Node;
    await act(() => {
      back.props.onPress();
    });
    expect(mockReplace).toHaveBeenCalledWith("/event/event-1/door");
  });

  test("T3: closed on a phone not yet set up → never sent on to Tap to Pay setup", async () => {
    mockAvailability = { available: true, needsSetup: true, checking: false, reason: "ok" };
    mockEvent = eventWith({ multiDates: [night("d1", "2026-12-19", true)] });
    const tree = await mount();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(byId(tree, "tap-state-closed").length).toBeGreaterThan(0);
    // The same phone on an open event does go to setup (the harness is live).
    mockEvent = eventWith();
    await mount();
    expect(String(mockReplace.mock.calls[0]?.[0] ?? "")).toContain("/door/tap/setup");
  });

  test("T2: an open event starts the sale as before", async () => {
    mockEvent = eventWith();
    const tree = await mount();
    expect(mockCreateIntent).toHaveBeenCalledTimes(1);
    expect(byId(tree, "tap-state-closed")).toHaveLength(0);
  });
});
