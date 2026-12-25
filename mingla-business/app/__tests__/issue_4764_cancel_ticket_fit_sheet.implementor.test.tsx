/* eslint-disable import/first */
/**
 * #4764 — the cancel-ticket sheet fits its content with both buttons pinned.
 * FAILS ON REVERT: the sheet was a plain View in a "half" sheet.
 */
import React from "react";

import { describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<TestInstance | string>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
let mockGuestId = `order-comp-1`;
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: EVENT_ID, guestId: mockGuestId }),
  // issue #3281 — the guests page stops a waiting export when it loses focus.
  useFocusEffect: (): void => undefined,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockEvent = {
  id: EVENT_ID, serverEventId: EVENT_ID, brandId: "brand-1", name: "Rooftop", event_type: "event",
  brandSlug: "b", eventSlug: "e", currency: "GBP", whenMode: "single", tickets: [],
};
jest.mock("../../src/hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: mockEvent, brand: { id: "brand-1", displayName: "Kaycee" }, isLoading: false, replacementEventId: null,
  }),
}));
let mockRank = 40;
jest.mock("../../src/hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: mockRank }),
}));
jest.mock("../../src/context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));
let mockOrders: unknown[] = [];
jest.mock("../../src/hooks/useEventOrders", () => ({
  eventOrdersKeys: { all: ["event-orders"] },
  useEventGuestList: () => ({ data: mockOrders, status: "ready", isRefreshing: false, refetch: jest.fn() }),
  useEventGuestById: (_e: string | null, id: string | null) => ({
    data: (mockOrders as Array<{ id: string }>).find((o) => o.id === id) ?? null,
    status: "ready", isRefreshing: false, refetch: jest.fn(),
  }),
}));
jest.mock("../../src/hooks/useGuestRoster", () => ({
  guestRosterKeys: { all: ["guest-roster"] },
  useGuestRosterAccess: () => ({ isError: false, isPending: false, data: { enabled: false }, refetch: jest.fn() }),
}));
jest.mock("../../src/hooks/usePublicEvents", () => ({
  usePublicEventById: () => ({ data: { occurrences: [] } }),
}));
let mockLegacy: unknown[] = [];
const mockRemoveCompEntry = jest.fn();
jest.mock("../../src/store/guestStore", () => ({
  useGuestStore: Object.assign(
    (sel: (s: { entries: unknown[] }) => unknown) => sel({ entries: mockLegacy }),
    { getState: () => ({ removeCompEntry: mockRemoveCompEntry }) },
  ),
}));
jest.mock("../../src/hooks/useEventDoorSales", () => ({
  useEventDoorSales: () => ({
    data: [], isLoading: false, isError: false, refetch: jest.fn(),
  }),
}));
const mockScanEntries: unknown[] = [];
jest.mock("../../src/store/scanStore", () => ({
  useScanStore: (sel: (s: { entries: unknown[] }) => unknown) => sel({ entries: mockScanEntries }),
}));
jest.mock("../../src/utils/guestCsvExport", () => ({ exportGuestsCsv: jest.fn() }));
jest.mock("../../src/services/guestRosterService", () => ({
  createGuestRosterRequestId: jest.fn(), getGuestRosterExport: jest.fn(), requestGuestRosterExport: jest.fn(),
}));
const mockAdmit = jest.fn<(input: { eventId: string; ticketId: string }) => Promise<unknown>>();
const mockResend = jest.fn<(input: unknown) => Promise<unknown>>();
const mockCancel = jest.fn<(input: unknown) => Promise<unknown>>();
jest.mock("../../src/services/guestListService", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const actual = jest.requireActual("../../src/services/guestListService") as Record<string, unknown>;
  return {
    ...actual,
    admitTicket: (i: { eventId: string; ticketId: string }) => mockAdmit(i),
    resendGuestListTicket: (i: unknown) => mockResend(i),
    cancelGuestListTicket: (i: unknown) => mockCancel(i),
  };
});
jest.mock("../../src/services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() } } }));
jest.mock("../../src/utils/deferAfterDismiss", () => ({ deferAfterDismiss: (fn: () => void) => fn() }));

const probe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
jest.mock("../../src/components/guests/AddCompGuestSheet", () => ({ AddCompGuestSheet: probe("AddSheetProbe") }));
jest.mock("../../src/components/guests/GuestRosterExperience", () => ({ GuestRosterExperience: probe("RosterProbe") }));
jest.mock("../../src/components/door/DoorRefundSheet", () => ({ DoorRefundSheet: (): null => null }));
jest.mock("../../src/components/ui/EmptyState", () => ({ EmptyState: probe("EmptyStateProbe") }));
jest.mock("../../src/components/ui/IconChrome", () => ({ IconChrome: probe("IconChromeProbe") }));
jest.mock("../../src/components/ui/Input", () => ({ Input: probe("InputProbe") }));
jest.mock("../../src/components/ui/Pill", () => ({ Pill: probe("PillProbe") }));
jest.mock("../../src/components/ui/Toast", () => ({ Toast: probe("ToastProbe") }));
jest.mock("../../src/components/ui/Button", () => ({ Button: probe("ButtonProbe") }));
jest.mock("../../src/components/ui/GlassCard", () => ({ GlassCard: probe("GlassCardProbe") }));
jest.mock("../../src/components/ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    props.visible ? require("react").createElement("SheetProbe", null, props.children) : null,
}));
// #4541 harness registration only — no assertion changed. The detail screen now
// lazy-loads "Answers to {form}" from the forms owner (R1.9); not under test here.
jest.mock("../../src/components/forms/formsOwner", () => ({ GuestAnswersCard: (): null => null }));
jest.mock("../../src/wrappers/SmartScrollView", () => ({ ScrollView: probe("ScrollView") }));

jest.mock("../../src/components/ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));
import GuestDetailRoute from "../event/[id]/guests/[guestId]";

const compOrder = (patch: Record<string, unknown> = {}) => ({
  id: "comp-1",
  eventId: EVENT_ID,
  brandId: "brand-1",
  buyer: { name: "DJ Kaycee", email: "dj@kayceemusic.com", phone: "", marketingOptIn: false },
  lines: [{
    ticketTypeId: "tt-gl", ticketNameAtPurchase: "Guest list", unitPriceGbpAtPurchase: 0,
    isFreeAtPurchase: true, quantity: 2, refundedQuantity: 0, refundedAmountGbp: 0,
  }],
  ticketDays: [
    { ticketId: "tk-1", ticketTypeId: "tt-gl", eventDateIds: [], status: "used", usedAt: "2026-11-01T20:58:00Z" },
    { ticketId: "tk-2", ticketTypeId: "tt-gl", eventDateIds: [], status: "valid", usedAt: null },
  ],
  totalGbpAtPurchase: 0, currency: "GBP", paymentMethod: "free", paidAt: "2026-10-20T10:00:00Z",
  status: "paid", refundedAmountGbp: 0, refunds: [], cancelledAt: null,
  source: "comp", compReason: "DJ set + plus-ones", partyLeadOrderId: null, partyLeadName: null,
  lastSeenEventUpdatedAt: "2026-10-20T10:00:00Z",
  ...patch,
});

describe("#4764 cancel a guest-list ticket", () => {
  test("both buttons are pinned; the sheet cannot be dismissed while cancelling", async () => {
    mockOrders = [compOrder({ ticketDays: [
      { ticketId: "tk-1", ticketTypeId: "tt-gl", eventDateIds: [], status: "valid", usedAt: null },
      { ticketId: "tk-2", ticketTypeId: "tt-gl", eventDateIds: [], status: "valid", usedAt: null },
    ] })];
    mockCancel.mockReturnValue(new Promise(() => undefined));
    let r!: Renderer;
    await act(async () => {
      r = TestRenderer.create(<QueryClientProvider client={new QueryClient()}><GuestDetailRoute /></QueryClientProvider>);
    });
    const one = (type: string): TestInstance => r.root.findAll((n) => n.type === type)[0];
    const buttons = (type: string): unknown[] => one(type).findAll((n) => n.type === "ButtonProbe").map((n) => n.props.label);
    const [open] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.label === "Cancel guest-list ticket");
    await act(async () => { (open.props.onPress as () => void)(); });
    expect(one("FitSheetProbe").props.visible).toBe(true);
    expect(one("FitSheetProbe").props.keyboardAware).toBe(true);
    expect(one("FitSheetProbe").props.dismissDisabled).toBe(false);
    expect(buttons("FitFooter")).toEqual(["Cancel ticket", "Keep ticket"]);
    expect(buttons("FitScroll")).toEqual([]);
    const [confirm] = one("FitFooter").findAll((n) => n.props.label === "Cancel ticket");
    await act(async () => { (confirm.props.onPress as () => void)(); });
    expect(one("FitSheetProbe").props.dismissDisabled).toBe(true);
    await act(async () => { (one("FitSheetProbe").props.onClose as () => void)(); });
    expect(one("FitSheetProbe").props.visible).toBe(true);
  });
});
