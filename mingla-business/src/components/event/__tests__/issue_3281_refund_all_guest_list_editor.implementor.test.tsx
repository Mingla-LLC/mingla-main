/* eslint-disable import/first */
// issue #3281 (bundle 5) — "Refund all & change" and the guest list, on the
// REAL EditPublishedScreen with the REAL orders hook, sold counts, refund plan
// and refund service; only network and chrome leaves are probes (harness of
// issue_3281_cancelled_past_date_editor_save).
//
//   RA-1  a date drop with a guest-list booking → "Cancel the guest list
//         first" (Open Guests); no refund-order call, no save.
//   RA-2  a time change with a guest-list booking → Refund all refunds the
//         buyer only and saves with acknowledgeSoldImpact.
//   RA-3  a cash door sale blocks refund-all ("Refund or cancel these first").
//   RA-4  guest list only, the server refuses the date drop / time change →
//         the guest-list dialog instead of the toast.
//   RA-5  nobody known, the server refuses → the date-drop toast (T-02 copy).
//   RA-6  a booking added between the dialog and the confirm (fresh read) →
//         stops before any refund.
//   RA-7  the fresh read fails → nothing refunded.
//   RA-8  a partial failure → schedule untouched, orders cache invalidated.
//
// FAILS-ON-REVERT: refundAllAndChange back on the four schedule reasons →
// RA-1/RA-3; the fresh read back to the cached orders → RA-6; the guard after
// the fresh read → RA-6; the save-catch guest-list branch → RA-4; the orders
// invalidation → RA-8. (The refund service's own filters are pinned in
// src/services/__tests__/issue_3281_refund_all_plan.implementor.test.ts.)

import React from "react";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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

// ---------------------------------------------------------------------------
// module boundaries (network + chrome leaves only; product logic stays real)
// ---------------------------------------------------------------------------

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
const mockRpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<RpcResult>>();
type InvokeResult = { data: unknown; error: unknown };
const mockInvoke = jest.fn<(name: string, options: { body: Record<string, unknown> }) => Promise<InvokeResult>>();

// The REAL refund service (lazy-loaded by the editor) runs on this client:
// only the edge function call is a probe.
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args),
    functions: {
      invoke: (name: string, options: { body: Record<string, unknown> }) =>
        mockInvoke(name, options),
    },
  },
}));
jest.mock("../../../services/appsFlyerService", () => ({
  logAppsFlyerEvent: jest.fn(),
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, loading: false, session: { user: { id: "host-1" } } }),
}));

jest.mock("../../ui/GlassCard", () => ({
  GlassCard: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("GlassCardProbe", props, props.children),
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../ui/IconChrome", () => ({
  IconChrome: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("IconChromeProbe", props),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ButtonProbe", props),
}));
jest.mock("../../ui/ConfirmDialog", () => ({
  ConfirmDialog: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ConfirmDialogProbe", props),
}));
jest.mock("../../ui/Toast", () => ({
  Toast: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ToastProbe", props),
}));
jest.mock("../ChangeSummaryModal", () => ({
  ChangeSummaryModal: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ChangeSummaryModalProbe", props),
}));
// The Basics body is a probe that hands the test the editor's real updateDraft.
jest.mock("../CreatorStep1Basics", () => ({
  CreatorStep1Basics: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("BasicsProbe", props),
}));
jest.mock("../CreatorStep2When", () => ({ CreatorStep2When: (): null => null }));
jest.mock("../CreatorStep3Where", () => ({ CreatorStep3Where: (): null => null }));
jest.mock("../CreatorStep4Cover", () => ({ CreatorStep4Cover: (): null => null }));
jest.mock("../CreatorStep5Tickets", () => ({ CreatorStep5Tickets: (): null => null }));
jest.mock("../EditAfterPublishBanner", () => ({ EditAfterPublishBanner: (): null => null }));
// [TEST-MOD #4514] the lazy "Guest questions" row is not under test here.
jest.mock("../../forms/formsOwner", () => ({ GuestQuestionsRow: (): null => null }));
jest.mock("../EventTicketCheckoutAccessCard", () => ({
  EventTicketCheckoutAccessCard: (): null => null,
}));
jest.mock("../../theme/ThemeControlRow", () => ({ ThemeControlRow: (): null => null }));
jest.mock("../../theme/ThemeSheet", () => ({ ThemeSheet: (): null => null }));
jest.mock("../../rsvp/RsvpStep5Setup", () => ({ RsvpStep5Setup: (): null => null }));
jest.mock("../../../wrappers/SmartScrollView", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react");
  return {
    ScrollView: R.forwardRef((props: Record<string, unknown>, ref: unknown) =>
      R.createElement("ScrollView", { ...props, ref }, props.children),
    ),
  };
});
jest.mock("../../../wrappers/useKeyboardIsVisible", () => ({
  useKeyboardIsVisible: () => false,
}));
const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: jest.fn(() => true),
};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("../../../hooks/useBusinessEvents", () => ({
  businessEventKeys: {
    detail: (id: string) => ["business-event", id],
    list: (id: string) => ["business-events", id],
  },
}));
jest.mock("../../../hooks/usePublicEvents", () => ({
  publicEventKeys: {
    detailById: (id: string) => ["public-event", id],
    detailBySlug: (a: string, b: string) => ["public-event", a, b],
    brandBySlug: (a: string) => ["public-brand", a],
  },
}));
// The REAL orders hook and sold counts read the server orders through this
// probe: `serverOrders` is what the server holds at the moment of each read.
let serverOrders: unknown[] = [];
const mockFetchOrders = jest.fn(async (_eventId: string) => serverOrders);
jest.mock("../../../services/eventOrdersService", () => ({
  fetchEventOrders: (eventId: string) => mockFetchOrders(eventId),
}));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: 100 }),
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrand: () => ({ data: null, isLoading: false, isError: false }),
}));
jest.mock("../../../hooks/useBrandStripeStatus", () => ({
  useBrandStripeStatus: () => ({ data: undefined }),
}));
jest.mock("../../../services/eventCoverMediaService", () => ({
  attestEventCoverSelection: jest.fn(),
  EventCoverMediaError: class EventCoverMediaError extends Error {},
}));
jest.mock("../../../services/pricingSwitchesService", () => ({
  refreshBrandTaxRegistrationAttestation: jest.fn(),
}));
jest.mock("../../../services/rsvpEvents", () => ({ updateLiveRsvp: jest.fn() }));
jest.mock("../../../utils/rsvpHubMetrics", () => ({ rsvpEditNoticeCopy: () => "" }));
const mockUpdateLiveEventFields = jest.fn(() => ({ ok: true, editLogEntryId: "log-1" }));
jest.mock("../../../store/liveEventStore", () => ({
  useLiveEventStore: (selector: (s: unknown) => unknown) =>
    selector({ updateLiveEventFields: mockUpdateLiveEventFields }),
}));

import { PARTY_TYPE_SLUGS } from "../../../constants/eventTaxonomy";
import type { LiveEvent } from "../../../store/liveEventStore";
import type { TicketStub } from "../../../store/draftEventStore";
import type { OrderLineRecord, OrderRecord } from "../../../store/orderStore";
import { EditPublishedScreen } from "../EditPublishedScreen";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const SERVER_EVENT_ID = "server-event-3281";
const REASON = "Moving the run to new nights";
const DATE_DROP_TOAST =
  "This change would drop a date with active tickets. Cancel or refund those tickets first.";

const host = (tree: Renderer, type: string): TestInstance[] =>
  tree.root.findAll((node) => node.type === type);

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const flush = async (ms = 20): Promise<void> => {
  await act(async () => {
    await wait(ms);
  });
};

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };

const ticket: TicketStub = {
  id: "ticket-ga",
  name: "General admission",
  priceGbp: 25,
  capacity: 100,
  isFree: false,
  isUnlimited: false,
  visibility: "public",
  displayOrder: 0,
  approvalRequired: false,
  passwordProtected: false,
  password: null,
  waitlistEnabled: false,
  minPurchaseQty: 1,
  maxPurchaseQty: null,
  allowTransfers: true,
  description: null,
  saleStartAt: null,
  saleEndAt: null,
  availableAt: "both",
};

const nights = [
  { id: "d_fri", date: "2099-12-18", startTime: "20:00", endTime: "23:30", overrides: blank },
  { id: "d_sat", date: "2099-12-19", startTime: "20:00", endTime: "23:30", overrides: blank },
  { id: "d_sun", date: "2099-12-20", startTime: "20:00", endTime: "23:30", overrides: blank },
];

const liveEvent: LiveEvent = {
  id: "event-3281",
  serverEventId: SERVER_EVENT_ID,
  brandId: "brand-3281",
  brandSlug: "sunset",
  eventSlug: "rooftop-sessions",
  status: "scheduled",
  publishedAt: "2026-09-01T12:00:00.000Z",
  cancelledAt: null,
  endedAt: null,
  event_type: "event",
  name: "Rooftop Sessions",
  description: "Late sets on the roof.",
  format: "in_person",
  category: null,
  partyTypes: [PARTY_TYPE_SLUGS[0]],
  vibeTags: [],
  musicGenres: [],
  city: "London",
  locationGeo: { lat: 51.5, lng: -0.12 },
  whenMode: "multi_date",
  date: "2099-12-18",
  doorsOpen: "20:00",
  endsAt: "23:30",
  timezone: "Europe/London",
  recurrenceRule: null,
  multiDates: nights,
  venueName: "The Roof",
  address: "1 High Street, London",
  onlineUrl: null,
  hideAddressUntilTicket: false,
  coverHue: 25,
  coverMediaUrl: null,
  coverMediaPosterUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaSourceUrl: null,
  coverMediaCredit: null,
  coverMediaCreditUrl: null,
  coverMediaAlt: null,
  currency: "GBP",
  tickets: [ticket],
  visibility: "public",
  requireApproval: false,
  allowTransfers: true,
  hideRemainingCount: false,
  passwordProtected: false,
  privateGuestList: false,
  inPersonPaymentsEnabled: false,
  pricingSwitches: { passTax: null, passMinglaFee: null, passServiceFee: null },
  themeOverrides: null,
  refundPolicy: null,
  orders: [],
  createdAt: "2026-09-01T11:00:00.000Z",
  updatedAt: "2026-09-01T12:00:00.000Z",
};

const line = (id: string, unit: number): OrderLineRecord => ({
  orderLineItemId: id,
  ticketTypeId: "ticket-ga",
  ticketNameAtPurchase: "General admission",
  unitPriceGbpAtPurchase: unit,
  isFreeAtPurchase: unit === 0,
  quantity: 1,
  refundedQuantity: 0,
  refundedAmountGbp: 0,
});

const order = (id: string, extra: Partial<OrderRecord> = {}): OrderRecord =>
  ({
    id,
    eventId: SERVER_EVENT_ID,
    brandId: "brand-3281",
    buyer: { name: `Buyer ${id}`, email: `${id}@example.com`, phone: "", marketingOptIn: false },
    lines: [line(`${id}-line`, 25)],
    totalGbpAtPurchase: 25,
    currency: "GBP",
    paymentMethod: "card",
    paidAt: "2026-12-01T10:00:00.000Z",
    status: "paid",
    refundedAmountGbp: 0,
    refunds: [],
    cancelledAt: null,
    source: "online_checkout",
    ...extra,
  }) as OrderRecord;

const paidA = order("paid-a");
const paidB = order("paid-b");
const comp = order("comp-1", { source: "comp", paymentMethod: "free", lines: [line("comp-line", 0)] });
const cashDoor = order("cash-1", { source: "door_sale", paymentMethod: "cash" });

interface Mounted {
  tree: Renderer;
  client: QueryClient;
}

const mountEditor = async (): Promise<Mounted> => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <EditPublishedScreen
          liveEvent={liveEvent}
          disableLocalSaveReason="Server-loaded events are readable here."
          buyerCount={{ count: 1, isLoading: false, isError: false, refetch: jest.fn() } as never}
        />
      </QueryClientProvider>,
    );
  });
  await flush(50);
  return { tree, client };
};

/** Stage a change through the editor's real draft updater, then Save → Review → confirm. */
const saveChange = async (tree: Renderer, change: Record<string, unknown>): Promise<void> => {
  const basics = host(tree, "BasicsProbe")[0];
  expect(basics).toBeDefined();
  await act(async () => {
    (basics.props.updateDraft as (p: Record<string, unknown>) => void)(change);
  });
  const save = host(tree, "ButtonProbe").find((n) => n.props.label === "Save changes");
  await act(async () => {
    (save?.props.onPress as () => void)();
  });
  const modal = host(tree, "ChangeSummaryModalProbe")[0];
  expect(modal.props.visible).toBe(true);
  await act(async () => {
    await (modal.props.onConfirm as (reason: string) => Promise<void>)(REASON);
  });
  // the reject dialog is handed off after the reason sheet closes
  await flush(600);
};

const dropSunday = { multiDates: nights.slice(0, 2) };
const laterDoors = { doorsOpen: "21:00" };

const rejectDialog = (tree: Renderer): TestInstance | undefined =>
  host(tree, "ConfirmDialogProbe").find((n) => n.props.visible === true);

const confirmDialog = async (tree: Renderer): Promise<void> => {
  const dialog = rejectDialog(tree);
  expect(dialog).toBeDefined();
  await act(async () => {
    (dialog?.props.onConfirm as () => void)();
  });
  await flush(800);
};

const toastMessage = (tree: Renderer): unknown => host(tree, "ToastProbe")[0]?.props.message;
const invokedOrders = (): string[] => mockInvoke.mock.calls.map((c) => String(c[1].body.order_id));
const atomicCalls = (): Array<Record<string, unknown>> =>
  mockRpc.mock.calls.filter((c) => c[0] === "business_update_live_event_atomic").map((c) => c[1]);

const refundOk = async (
  _name: string,
  options: { body: Record<string, unknown> },
): Promise<InvokeResult> => ({
  data: {
    refund_id: `refund-${String(options.body.order_id)}`,
    order_id: options.body.order_id,
    amount_cents: 2500,
    currency: "GBP",
    status: "succeeded_positive",
    application_fee_refund_status: "succeeded_positive",
    buyer_refund_status: "succeeded",
    stripe_refund_id: "re_1",
  },
  error: null,
});

beforeEach(() => {
  serverOrders = [];
  mockFetchOrders.mockClear();
  mockRouter.push.mockClear();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(refundOk);
  mockRpc.mockReset();
  mockRpc.mockImplementation(async (name) =>
    name === "business_update_live_event_atomic"
      ? { data: { id: SERVER_EVENT_ID }, error: null }
      : { data: 0, error: null },
  );
});

describe("#3281 bundle 5 — refund-all and the guest list", () => {
  test("RA-1 a date drop with a guest list opens the guest-list dialog; no refund is sent", async () => {
    serverOrders = [paidA, comp];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Cancel the guest list first");
    expect(dialog?.props.confirmLabel).toBe("Open Guests");
    expect(dialog?.props.variant).toBe("simple");
    expect(String(dialog?.props.description)).toContain("1 guest-list booking is issued");
    expect(String(dialog?.props.description)).toContain("Then saving asks you to refund the buyer in full.");
    await confirmDialog(tree);
    expect(mockRouter.push).toHaveBeenCalledWith("/event/event-3281/guests");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("RA-2 a time change with a guest list refunds the buyers only, then saves with acknowledgeSoldImpact", async () => {
    serverOrders = [paidA, comp];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund all & change?");
    expect(dialog?.props.variant).toBe("holdToConfirm");
    expect(String(dialog?.props.description)).toMatch(/^1 buyer has tickets/);
    await confirmDialog(tree);

    expect(invokedOrders()).toEqual(["paid-a"]);
    const atomic = atomicCalls();
    expect(atomic).toHaveLength(1);
    const when = (atomic[0].p_patch as { when: Record<string, unknown> }).when;
    expect(when.acknowledgeSoldImpact).toBe(true);
    expect(when.when).toEqual(expect.objectContaining({ doorsOpen: "21:00" }));
    expect(toastMessage(tree)).toBe("Refunded all 1 buyer. Schedule updated.");
    await act(async () => tree.unmount());
  });

  test("RA-3 a cash door sale blocks refund-all on a time change (refund-order can't refund it)", async () => {
    serverOrders = [paidA, cashDoor];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund or cancel these first");
    expect(dialog?.props.confirmLabel).toBe("Open Orders");
    expect(String(dialog?.props.description)).toContain("1 cash or manual door sale can't be refunded from here.");
    await confirmDialog(tree);
    expect(mockRouter.push).toHaveBeenCalledWith("/event/event-3281/orders");
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test.each([
    ["a dropped date", dropSunday, "multi_date_remove_with_sales"],
    ["a time change", laterDoors, "schedule_change_with_sales"],
  ])("RA-4 guest list only: the server refuses %s → the guest-list dialog, not a toast", async (_label, change, code) => {
    serverOrders = [comp];
    mockRpc.mockImplementation(async (name) =>
      name === "business_update_live_event_atomic"
        ? { data: null, error: { message: code } }
        : { data: 0, error: null },
    );
    const { tree } = await mountEditor();
    await saveChange(tree, change);

    expect(atomicCalls()).toHaveLength(1);
    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Cancel the guest list first");
    expect(toastMessage(tree)).not.toBe(DATE_DROP_TOAST);
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("RA-5 nobody this screen knows of: the server's date-drop refusal keeps the toast", async () => {
    serverOrders = [];
    mockRpc.mockImplementation(async (name) =>
      name === "business_update_live_event_atomic"
        ? { data: null, error: { message: "multi_date_remove_with_sales" } }
        : { data: 0, error: null },
    );
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);

    expect(rejectDialog(tree)).toBeUndefined();
    expect(toastMessage(tree)).toBe(DATE_DROP_TOAST);
    await act(async () => tree.unmount());
  });

  test("RA-6 a guest-list booking added after the dialog opened stops refund-all before any refund", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");

    // the host adds a guest-list booking elsewhere before holding to confirm
    serverOrders = [paidA, comp];
    const readsBefore = mockFetchOrders.mock.calls.length;
    await confirmDialog(tree);

    expect(mockFetchOrders.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    expect(rejectDialog(tree)?.props.title).toBe("Cancel the guest list first");
    await act(async () => tree.unmount());
  });

  test("RA-7 the orders can't be re-read: nothing is refunded", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);
    mockFetchOrders.mockRejectedValueOnce(new Error("offline"));
    await confirmDialog(tree);

    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    expect(toastMessage(tree)).toBe("Couldn't check the latest orders. Nothing was refunded. Try again.");
    await act(async () => tree.unmount());
  });

  test("RA-8 a partial failure leaves the schedule and refreshes the orders", async () => {
    serverOrders = [paidA, paidB];
    mockInvoke.mockImplementation(async (name, options) => {
      if (options.body.order_id !== "paid-a") return refundOk(name, options);
      const error = new Error("Edge Function returned a non-2xx status code");
      Object.assign(error, {
        context: { status: 502, text: async () => JSON.stringify({ error: "stripe_declined" }) },
      });
      return { data: null, error };
    });
    const { tree, client } = await mountEditor();
    await saveChange(tree, dropSunday);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    await confirmDialog(tree);

    expect(invokedOrders()).toEqual(["paid-a", "paid-b"]);
    expect(atomicCalls()).toHaveLength(0);
    expect(String(toastMessage(tree))).toMatch(/^Refunds incomplete — 1 failed \(Buyer paid-a\)\. Schedule NOT changed\./);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["event-orders", SERVER_EVENT_ID] });
    await act(async () => tree.unmount());
  });
});
