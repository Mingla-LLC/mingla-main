/* eslint-disable import/first */
// issue #3281 (bundle 5) — "Refund all & change" and the guest list, on the
// REAL EditPublishedScreen with the REAL orders hook, sold counts, refund plan
// and refund service; only network and chrome leaves are probes (harness of
// issue_3281_cancelled_past_date_editor_save).
//
//   RA-1  a date drop with a guest-list booking whose days are unknown →
//         "Cancel the guest list first" (Open Guests); no refund, no save.
//   RA-2  a time change with a guest-list booking → Refund all refunds the
//         buyer only and saves with acknowledgeSoldImpact.
//   RA-3  a cash door sale does not block a time change (nothing is removed;
//         it keeps its ticket); a card reader door sale on a dropped day does.
//   RA-4  guest list only, the server refuses a date drop → the guest-list
//         dialog; a time change → the no-money confirm → the save with the
//         acknowledgement and no refund.
//   RA-5  nobody known, the server refuses → the date-drop toast (T-02 copy).
//   RA-6  a booking added between the dialog and the confirm (fresh read) →
//         stops before any refund.
//   RA-7  the fresh read fails → nothing refunded, the failure is reported.
//   RA-8  a partial failure → schedule untouched, orders cache invalidated.
//   RA-9  a comp only on a kept day → refund-all; on the dropped day → block.
//   RA-10 a paid order with a £0 ticket on the dropped day → block before any
//         refund.
//   RA-11 single-date and one-occurrence recurring moves with [paid, comp] →
//         refund-all + acknowledgement (the row is retimed in place).
//   RA-12 recurrence and when-mode changes: the pre-save dialog and the
//         server's refusal map to the same dialogs.
//   RA-13 a buyer added after the confirm → nothing refunded, the dialog again
//         with the new count; the no-money confirm turns into refund-all.
//   RA-14 the no-money save fails → "Nothing was refunded", not "Refunds went
//         through".
//   RA-15 one occurrence before, three after: not a move in place; a comp on
//         the old day blocks.
//   RA-16 a daily run of 82 rows made weekly: a comp on a Sunday past the
//         client's 52 dates blocks (the server removes every row whose day
//         the new schedule lacks).
//   RA-17 the server refuses a recurrence / when-mode change the pre-check let
//         through (a removed row outside the client's own dates), with one
//         buyer: "Refund all & change?" in that change's words ("To change
//         the recurrence," / "To change the schedule,"), then the refund and
//         the acknowledged save.
//   RA-18 a double tap on the plain "Save the change?" reads and saves once.
//   RA-19 an any-day cash door sale with no anchor does not block a date
//         drop; anchored on the dropped day it does.
//
// FAILS-ON-REVERT: refund-all back on every schedule reason → RA-1/RA-3/RA-9;
// "block only a removed date" back to "any guest list blocks a date drop" →
// RA-9/RA-11; the one-occurrence exception → RA-11; the fresh read back to the
// cached orders, or the guard after it → RA-6; the confirmed-set check → RA-13;
// the save-catch verdict → RA-4/RA-12; the orders invalidation → RA-8; the
// reported read failure → RA-7; the one-AFTER condition of the exception →
// RA-15; rows matched against the new schedule's days → RA-16; the catch's
// recurrence / when-mode words → RA-17; the one-run guard → RA-18; the
// anchor → RA-19. (The plan, the removal and the words are
// pinned in src/services/__tests__/issue_3281_refund_all_plan.implementor.test.ts
// and issue_3281_schedule_date_removal.implementor.test.ts.)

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
// The REAL date-keys hook reads event_dates through `from`: `dateRows` is what
// the server holds (null = the read fails).
// Only the columns the read selects come back, as from PostgREST.
let dateRows: Array<Record<string, unknown>> | null = null;
let selectedColumns: string[] = [];
const dateRowsQuery = {
  select: (columns: string) => {
    selectedColumns = columns.split(",");
    return dateRowsQuery;
  },
  eq: async () =>
    dateRows === null
      ? { data: null, error: { message: "offline" } }
      : {
          data: dateRows.map((row) =>
            Object.fromEntries(Object.entries(row).filter(([k]) => selectedColumns.includes(k))),
          ),
          error: null,
        },
};
jest.mock("../../../services/supabase", () => ({
  supabase: {
    from: () => dateRowsQuery,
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

const rowsFor = (ids: string[], dates: string[]) =>
  ids.map((id, i) => ({
    id,
    occurrence_key: id,
    cancelled_at: null,
    start_at: `${dates[i]}T20:00:00Z`,
    end_at: `${dates[i]}T23:30:00Z`,
    timezone: "Europe/London",
  }));
const nightRows = rowsFor(["d_fri", "d_sat", "d_sun"], ["2099-12-18", "2099-12-19", "2099-12-20"]);

const pass = (eventDateIds: string[], ticketTypeId = "ticket-ga") => ({
  ticketId: `pass-${eventDateIds.join("-")}-${ticketTypeId}`,
  ticketTypeId,
  eventDateIds,
  status: "valid",
  usedAt: null,
});

const paidA = order("paid-a");
const paidB = order("paid-b");
const comp = order("comp-1", { source: "comp", paymentMethod: "free", lines: [line("comp-line", 0)] });
const cashDoor = order("cash-1", { source: "door_sale", paymentMethod: "cash" });
const readerDoorSun = order("reader-1", {
  source: "door_sale",
  paymentMethod: "card_reader",
  ticketDays: [pass(["d_sun"])],
});
const compOn = (id: string, days: string[]): OrderRecord =>
  order(id, {
    source: "comp",
    paymentMethod: "free",
    lines: [line(`${id}-line`, 0)],
    ticketDays: [pass(days)],
  });

interface Mounted {
  tree: Renderer;
  client: QueryClient;
}

const mountEditor = async (event: LiveEvent = liveEvent): Promise<Mounted> => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <EditPublishedScreen
          liveEvent={event}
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
  dateRows = nightRows;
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
    expect(String(dialog?.props.description)).toContain(
      "1 guest-list booking keeps its ticket at the new time.",
    );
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

  test("RA-3a a cash door sale does not block a time change: the buyer is refunded, the door sale keeps its ticket", async () => {
    serverOrders = [paidA, cashDoor];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund all & change?");
    expect(String(dialog?.props.description)).toContain(
      "1 door sale taken in cash, by card reader or marked as paid keeps its ticket at the new time.",
    );
    await confirmDialog(tree);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(atomicCalls()).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test("RA-3b a card reader door sale on the dropped day blocks before any refund (Open Orders)", async () => {
    serverOrders = [paidA, readerDoorSun];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund or cancel these first");
    expect(dialog?.props.confirmLabel).toBe("Open Orders");
    expect(String(dialog?.props.description)).toBe(
      "1 door sale taken in cash, by card reader or marked as paid holds tickets for a date this change removes and can't be refunded from here. Refund or cancel it in Orders first. Then saving asks you to refund the buyer in full. No money has moved.",
    );
    await confirmDialog(tree);
    expect(mockRouter.push).toHaveBeenCalledWith("/event/event-3281/orders");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  const serverRefuses = (code: string): void => {
    mockRpc.mockImplementation(async (name, args) => {
      if (name !== "business_update_live_event_atomic") return { data: 0, error: null };
      const when = (args.p_patch as { when?: Record<string, unknown> }).when;
      return when?.acknowledgeSoldImpact === true
        ? { data: { id: SERVER_EVENT_ID }, error: null }
        : { data: null, error: { message: code } };
    });
  };

  test("RA-4a guest list only, the server refuses a date drop → the guest-list dialog, not a toast", async () => {
    serverOrders = [comp];
    serverRefuses("multi_date_remove_with_sales");
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);

    expect(atomicCalls()).toHaveLength(1);
    expect(rejectDialog(tree)?.props.title).toBe("Cancel the guest list first");
    expect(toastMessage(tree)).not.toBe(DATE_DROP_TOAST);
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("RA-4b guest list only, the server refuses a time change → the no-money confirm → saved with the acknowledgement, no refund", async () => {
    serverOrders = [comp, comp];
    serverRefuses("schedule_change_with_sales");
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Save the change?");
    expect(dialog?.props.variant).toBe("simple");
    expect(dialog?.props.destructive).not.toBe(true);
    expect(dialog?.props.confirmLabel).toBe("Save change");
    expect(String(dialog?.props.description)).toBe(
      "Nobody needs a refund. 2 guest-list bookings keep their tickets at the new time. No money moves.",
    );
    await confirmDialog(tree);

    expect(mockInvoke).not.toHaveBeenCalled();
    const atomic = atomicCalls();
    expect(atomic).toHaveLength(2);
    const when = (atomic[1].p_patch as { when: Record<string, unknown> }).when;
    expect(when.acknowledgeSoldImpact).toBe(true);
    expect(when.when).toEqual(expect.objectContaining({ doorsOpen: "21:00" }));
    expect(toastMessage(tree)).toBe("Schedule updated.");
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
    // #4677 A — the words stay; the failure is reported with a reference.
    expect(String(toastMessage(tree))).toMatch(
      /^Couldn't check the latest orders\. Nothing was refunded\. Try again\. .*Reference/,
    );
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
  test("RA-9 a comp only on a kept day does not block a date drop; on the dropped day it does", async () => {
    serverOrders = [paidA, compOn("comp-fri", ["d_fri"])];
    const kept = await mountEditor();
    await saveChange(kept.tree, dropSunday);
    expect(rejectDialog(kept.tree)?.props.title).toBe("Refund all & change?");
    expect(String(rejectDialog(kept.tree)?.props.description)).toContain(
      "1 guest-list booking keeps its ticket on the dates you keep.",
    );
    await confirmDialog(kept.tree);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(((atomicCalls()[0].p_patch as { when: Record<string, unknown> }).when).acknowledgeSoldImpact).toBe(true);
    await act(async () => kept.tree.unmount());

    mockInvoke.mockClear();
    mockRpc.mockClear();
    serverOrders = [paidA, compOn("comp-sun", ["d_sun"])];
    const dropped = await mountEditor();
    await saveChange(dropped.tree, dropSunday);
    expect(rejectDialog(dropped.tree)?.props.title).toBe("Cancel the guest list first");
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => dropped.tree.unmount());
  });

  test("RA-10 a paid order with a £0 ticket on the dropped day blocks before any refund", async () => {
    const mixed = order("mixed-1", {
      lines: [line("mixed-paid", 25), { ...line("mixed-zero", 0), ticketTypeId: "ticket-zero" }],
      ticketDays: [pass(["d_fri"]), pass(["d_sun"], "ticket-zero")],
    });
    serverOrders = [mixed];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund or cancel these first");
    expect(String(dialog?.props.description)).toContain("1 free ticket on a paid order holds tickets for a date this change removes");
    await confirmDialog(tree);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  const singleEvent: LiveEvent = { ...liveEvent, whenMode: "single", multiDates: null };
  const onceRule = { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 1 } };
  const recurringOnce: LiveEvent = { ...liveEvent, whenMode: "recurring", multiDates: null, recurrenceRule: onceRule };

  test.each([
    ["a single-date event", singleEvent],
    ["a one-occurrence recurring event", recurringOnce],
  ])("RA-11 %s moving day with [paid, comp]: refund-all + acknowledgement, no guest-list dialog", async (_label, event) => {
    dateRows = rowsFor(["d_only"], ["2099-12-18"]);
    serverOrders = [paidA, comp];
    const { tree } = await mountEditor(event);
    await saveChange(tree, { date: "2099-12-25" });

    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund all & change?");
    expect(String(dialog?.props.description)).toContain("1 guest-list booking keeps its ticket on the new date.");
    await confirmDialog(tree);
    expect(invokedOrders()).toEqual(["paid-a"]);
    const atomic = atomicCalls();
    expect(atomic).toHaveLength(1);
    const when = (atomic[0].p_patch as { when: Record<string, unknown> }).when;
    expect(when.acknowledgeSoldImpact).toBe(true);
    expect(when.when).toEqual(expect.objectContaining({ date: "2099-12-25" }));
    await act(async () => tree.unmount());
  });

  const fourFridays = { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 4 } };
  const recurringRun: LiveEvent = { ...liveEvent, whenMode: "recurring", multiDates: null, recurrenceRule: fourFridays };
  const recurrenceCase = {
    event: recurringRun,
    change: { recurrenceRule: { ...fourFridays, termination: { kind: "count", count: 2 } } },
    code: "recurrence_drops_occurrence",
    words: "To change the recurrence,",
  };
  const whenModeCase = {
    event: liveEvent,
    change: { whenMode: "single", date: "2099-12-18" },
    code: "when_mode_drops_active_date",
    words: "To change the schedule,",
  };

  test.each([
    ["recurrence", recurrenceCase],
    ["when mode", whenModeCase],
  ])("RA-12 %s: the pre-save dialog names the change, a guest list on a removed date blocks, and the server's refusal gives the same dialog", async (_label, c) => {
    dateRows = null; // days unknown: every holder reads as on a removed date
    serverOrders = [paidA];
    const buyersOnly = await mountEditor(c.event);
    await saveChange(buyersOnly.tree, c.change);
    expect(rejectDialog(buyersOnly.tree)?.props.title).toBe("Refund all & change?");
    expect(String(rejectDialog(buyersOnly.tree)?.props.description)).toContain(c.words);
    await act(async () => buyersOnly.tree.unmount());

    serverOrders = [paidA, comp];
    const preSave = await mountEditor(c.event);
    await saveChange(preSave.tree, c.change);
    expect(rejectDialog(preSave.tree)?.props.title).toBe("Cancel the guest list first");
    expect(atomicCalls()).toHaveLength(0);
    await act(async () => preSave.tree.unmount());

    serverOrders = [comp];
    serverRefuses(c.code);
    const refused = await mountEditor(c.event);
    await saveChange(refused.tree, c.change);
    expect(atomicCalls()).toHaveLength(1);
    expect(rejectDialog(refused.tree)?.props.title).toBe("Cancel the guest list first");
    expect(toastMessage(refused.tree)).not.toBe(DATE_DROP_TOAST);
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => refused.tree.unmount());
  });

  test("RA-13a a buyer added after the confirm: nothing refunded, the dialog again with the new count, then both refunded", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);
    expect(String(rejectDialog(tree)?.props.description)).toMatch(/^1 buyer has tickets/);

    serverOrders = [paidA, paidB];
    await confirmDialog(tree);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    const again = rejectDialog(tree);
    expect(again?.props.title).toBe("Refund all & change?");
    expect(String(again?.props.description)).toMatch(/^2 buyers have tickets/);

    await confirmDialog(tree);
    expect(invokedOrders()).toEqual(["paid-a", "paid-b"]);
    expect(atomicCalls()).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test("RA-13b the no-money confirm, then a buyer appears: the refund-all dialog instead, nothing refunded or saved", async () => {
    serverOrders = [comp];
    serverRefuses("schedule_change_with_sales");
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    expect(rejectDialog(tree)?.props.title).toBe("Save the change?");

    serverOrders = [comp, paidA];
    await confirmDialog(tree);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(1); // the refused save only
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
    expect(String(rejectDialog(tree)?.props.description)).toMatch(/^1 buyer has tickets/);
    await act(async () => tree.unmount());
  });
  test("RA-15 one occurrence before, several after: a comp on the old day blocks (not a move in place)", async () => {
    dateRows = rowsFor(["d_only"], ["2099-12-18"]);
    serverOrders = [paidA, compOn("comp-old", ["d_only"])];
    const { tree } = await mountEditor(recurringOnce);
    await saveChange(tree, {
      date: "2099-12-25",
      recurrenceRule: { ...onceRule, termination: { kind: "count", count: 3 } },
    });

    expect(rejectDialog(tree)?.props.title).toBe("Cancel the guest list first");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  // A daily run with 82 rows from Wed 2 Dec 2099: past the 52 dates the client
  // expands, as a run the server has topped up or materialised in full.
  const dailyNever = { preset: "daily" as const, termination: { kind: "never" as const } };
  const dailyRun: LiveEvent = { ...liveEvent, whenMode: "recurring", date: "2099-12-02", multiDates: null, recurrenceRule: dailyNever };
  const dailyDates = Array.from({ length: 82 }, (_, n) =>
    new Date(Date.UTC(2099, 11, 2 + n)).toISOString().slice(0, 10),
  );
  const dailyRows = rowsFor(dailyDates.map((_, n) => `day${n}`), dailyDates);

  test("RA-16 a daily run made weekly: a comp on a Sunday past the client's 52 dates blocks (the server removes that row)", async () => {
    dateRows = dailyRows;
    expect(dailyDates[60]).toBe("2100-01-31");
    serverOrders = [paidA, compOn("comp-sunday", ["day60"])];
    const { tree } = await mountEditor(dailyRun);
    await saveChange(tree, { recurrenceRule: { preset: "weekly", byDay: "WE", termination: { kind: "never" } } });

    expect(rejectDialog(tree)?.props.title).toBe("Cancel the guest list first");
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  // Drops the pre-check can't see: its dates come from the client's own
  // expansion (52 from the first date), the server matches every row.
  const fourFridays4 = { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 4 } };
  const fridayRun: LiveEvent = { ...liveEvent, whenMode: "recurring", multiDates: null, recurrenceRule: fourFridays4 };
  const fridays = ["2099-12-18", "2099-12-25", "2100-01-01", "2100-01-08"];
  const dropTail = {
    // daily, open-ended → 52 dates: the same 52 the client expands; the
    // server's rows 53-82 go
    recurrence: {
      event: dailyRun,
      rows: dailyRows,
      change: { recurrenceRule: { preset: "daily", termination: { kind: "count", count: 52 } } },
      code: "recurrence_drops_occurrence",
      words: "To change the recurrence,",
    },
    // four Fridays → the same four as dates; the server also holds a fifth
    // Friday row the client's rule doesn't list
    "when mode": {
      event: fridayRun,
      rows: rowsFor(["f1", "f2", "f3", "f4", "f5"], [...fridays, "2100-01-15"]),
      change: {
        whenMode: "multi_date",
        multiDates: fridays.map((date, n) => ({ id: `m${n}`, date, startTime: "20:00", endTime: "23:30", overrides: blank })),
      },
      code: "when_mode_drops_active_date",
      words: "To change the schedule,",
    },
  };

  test.each(Object.entries(dropTail))(
    "RA-17 %s: a drop the pre-check can't see (a row outside the client's dates) reaches the server; its refusal gives Refund all & change in that change's words",
    async (_label, c) => {
      dateRows = c.rows;
      serverOrders = [paidA];
      serverRefuses(c.code);
      const { tree } = await mountEditor(c.event);
      await saveChange(tree, c.change);

      // the pre-check let it through: the refused save is the one server call
      expect(atomicCalls()).toHaveLength(1);
      const dialog = rejectDialog(tree);
      expect(dialog?.props.title).toBe("Refund all & change?");
      expect(dialog?.props.variant).toBe("holdToConfirm");
      expect(String(dialog?.props.description)).toContain(`1 buyer has tickets for this event. ${c.words} all 1 buyer are refunded in full first`);
      expect(toastMessage(tree)).not.toBe(DATE_DROP_TOAST);
      await confirmDialog(tree);
      expect(invokedOrders()).toEqual(["paid-a"]);
      expect(atomicCalls()).toHaveLength(2);
      expect(((atomicCalls()[1].p_patch as { when: Record<string, unknown> }).when).acknowledgeSoldImpact).toBe(true);
      await act(async () => tree.unmount());
    },
  );

  test("RA-18 a double tap on the plain \"Save the change?\" saves once", async () => {
    serverOrders = [comp, comp];
    serverRefuses("schedule_change_with_sales");
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Save the change?");

    const reads = mockFetchOrders.mock.calls.length;
    await act(async () => {
      (dialog?.props.onConfirm as () => void)();
      (dialog?.props.onConfirm as () => void)();
    });
    await flush(800);

    expect(mockFetchOrders.mock.calls.length - reads).toBe(1);
    expect(atomicCalls()).toHaveLength(2); // the refused save, then one save with the acknowledgement
    expect(toastMessage(tree)).toBe("Schedule updated.");
    await act(async () => tree.unmount());
  });

  test("RA-19 a cash door sale of an ordinary ticket (any day, no anchor) does not block a date drop; with an anchor on that day it does", async () => {
    const door = (eventDateId: string | null): OrderRecord =>
      order("cash-any", { source: "door_sale", paymentMethod: "cash", ticketDays: [pass([])], eventDateId });
    serverOrders = [paidA, door(null)];
    const free = await mountEditor();
    await saveChange(free.tree, dropSunday);
    expect(rejectDialog(free.tree)?.props.title).toBe("Refund all & change?");
    await act(async () => free.tree.unmount());

    serverOrders = [paidA, door("d_sun")];
    const held = await mountEditor();
    await saveChange(held.tree, dropSunday);
    expect(rejectDialog(held.tree)?.props.title).toBe("Refund or cancel these first");
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => held.tree.unmount());
  });

  test("RA-14 the no-money save itself fails: the toast says nothing was refunded", async () => {
    serverOrders = [comp];
    mockRpc.mockImplementation(async (name) =>
      name === "business_update_live_event_atomic"
        ? { data: null, error: { message: "schedule_change_with_sales" } }
        : { data: 0, error: null },
    );
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    expect(rejectDialog(tree)?.props.title).toBe("Save the change?");
    await confirmDialog(tree);

    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(2);
    expect(String(toastMessage(tree))).toMatch(/^The schedule change didn't save\. Nothing was refunded\. Try again\./);
    await act(async () => tree.unmount());
  });
});
