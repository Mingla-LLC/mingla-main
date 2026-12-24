/* eslint-disable import/first */
// issue #3281 (bundle 5) — "Refund all & change" and every ticket holder it
// can't refund, on the REAL EditPublishedScreen with the REAL orders hook,
// sold counts, refund plan and refund service; only network and chrome leaves
// are probes (harness of issue_3281_cancelled_past_date_editor_save).
//
// The rule (Copilot finding 5 on #5004): a save with acknowledgeSoldImpact
// makes the server hold the schedule-change email for everyone as
// `refund_all`, so it runs ONLY when refund-all refunds every ticket holder in
// full. Any holder it can't (guest list, door sale, free booking, a paid
// order's £0 ticket, extras on a free ticket) blocks, time change and date
// change alike, and no money moves.
//
//   RA-1  each residual kind beside a buyer, on a time change and on a date
//         drop → its blocking dialog (guest list → Open Guests; else Open
//         Orders / Refund the extras first); zero refunds, zero saves.
//   RA-2  the guest-list dialog names the other holders too.
//   RA-3  guest list only, the server refuses with each of the four codes →
//         the guest-list dialog; no refund, no acknowledged save.
//   RA-4  nobody known, the server refuses → the date-drop toast (T-02 copy).
//   RA-5  buyers only (time change, date drop, single-date and one-occurrence
//         moves) → Refund all & change → refunds → save with the
//         acknowledgement.
//   RA-6  a guest-list booking / a door sale added between the dialog and the
//         confirm (fresh read) → blocks before any refund.
//   RA-7  the fresh read fails → nothing refunded, the failure is reported.
//   RA-8  a partial failure → schedule untouched, orders cache invalidated.
//   RA-9  recurrence and when-mode: the pre-save dialog's words; a guest list
//         blocks.
//   RA-10 a buyer added after the confirm → nothing refunded, the dialog
//         again with the new count.
//   RA-11 the acknowledged save fails after refunds → "Refunds went through".
//   RA-12 a server refusal the pre-check let through, buyers only → Refund
//         all & change in that change's words → refund → acknowledged save.
//   RA-13 a double tap reads, refunds and saves once.
//   RA-14 a name changed with the time: the whole edit is saved, pre-save and
//         after a server refusal.
//   RA-15 the rest of the edit is checked before money moves.
//   RA-16 a visibility leg already written is not sent again.
//
// Bundle 7c — the server is asked before any refund:
//   RA-17 the check carries the exact save and the exact refunds that follow,
//         and comes first.
//   RA-18 each refusal → no refund, no save, its own words; the host can try
//         again.
//   RA-19 no clear answer (missing function, offline, null, malformed) → no
//         refund, no save, reported.
//   RA-20 not allowed → says so; nothing refunded.
//   RA-21 every leg saved on its own (visibility, refund terms, the cover's
//         check, the tax check) runs before the check and the refunds; one
//         that fails refunds nobody.
//   RA-22 the save stops after visibility was saved → the host is told so.
//   RA-23 lower refund terms with the change → told to lower them afterwards.
//
// FAILS-ON-REVERT: any residual kind left out of the block (or the block
// narrowed to date drops) → RA-1/RA-2; the save-catch verdict → RA-3; the
// "none" verdict back to a dialog → RA-4; the fresh read back to the cached
// orders, or the guard after it → RA-6; the reported read failure → RA-7; the
// orders invalidation → RA-8; the catch's recurrence words → RA-12; the
// confirmed-set check → RA-10; the one-run guard → RA-13; the whole edit
// resumed → RA-14; the rest of the edit validated before any refund → RA-15;
// the written visibility leg left out of the resume → RA-16; the check
// skipped, moved after the refunds or read as a yes → RA-17/18/19; the refunds
// back before the save's own legs → RA-21; the "was saved" note dropped from
// any stop → RA-22. (The plan and
// the words are pinned in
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
const mockPreflight = jest.fn<(args: Record<string, unknown>) => Promise<RpcResult>>();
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
    // issue #3281 (bundle 7c) — the check has its own probe, a yes unless a
    // test says otherwise.
    rpc: (name: string, args: Record<string, unknown>) =>
      name === "business_preflight_refund_all_save" ? mockPreflight(args) : mockRpc(name, args),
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
const mockAttestCover = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAttestTax = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../services/eventCoverMediaService", () => ({
  attestEventCoverSelection: (...args: unknown[]) => mockAttestCover(...args),
  EventCoverMediaError: class EventCoverMediaError extends Error {},
}));
jest.mock("../../../services/pricingSwitchesService", () => ({
  refreshBrandTaxRegistrationAttestation: (...args: unknown[]) => mockAttestTax(...args),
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
  mockPreflight.mockReset();
  mockPreflight.mockImplementation(async () => ({ data: { ok: true }, error: null }));
  mockAttestCover.mockReset();
  mockAttestTax.mockReset();
  mockAttestTax.mockImplementation(async () => undefined);
  mockRpc.mockReset();
  mockRpc.mockImplementation(async (name) =>
    name === "business_update_live_event_atomic"
      ? { data: { id: SERVER_EVENT_ID }, error: null }
      : { data: 0, error: null },
  );
});

describe("#3281 bundle 5 — refund-all runs only when it refunds every ticket holder in full", () => {
  const serverRefuses = (code: string): void => {
    mockRpc.mockImplementation(async (name, args) => {
      if (name !== "business_update_live_event_atomic") return { data: 0, error: null };
      const when = (args.p_patch as { when?: Record<string, unknown> }).when;
      return when?.acknowledgeSoldImpact === true
        ? { data: { id: SERVER_EVENT_ID }, error: null }
        : { data: null, error: { message: code } };
    });
  };
  const ackSaves = (): Array<Record<string, unknown>> =>
    atomicCalls().filter(
      (c) => (c.p_patch as { when?: Record<string, unknown> }).when?.acknowledgeSoldImpact === true,
    );
  const lastSave = (): { core: Record<string, unknown>; when: Record<string, unknown> } => {
    const calls = atomicCalls();
    return calls[calls.length - 1].p_patch as { core: Record<string, unknown>; when: Record<string, unknown> };
  };

  const fourFridays = { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 4 } };
  const recurringRun: LiveEvent = { ...liveEvent, whenMode: "recurring", multiDates: null, recurrenceRule: fourFridays };
  const singleEvent: LiveEvent = { ...liveEvent, whenMode: "single", multiDates: null };
  const onceRule = { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 1 } };
  const recurringOnce: LiveEvent = { ...liveEvent, whenMode: "recurring", multiDates: null, recurrenceRule: onceRule };
  const recurrenceCase = {
    event: recurringRun,
    change: { recurrenceRule: { ...fourFridays, termination: { kind: "count", count: 2 } } } as Record<string, unknown>,
    code: "recurrence_drops_occurrence",
    words: "To change the recurrence,",
  };
  const whenModeCase = {
    event: liveEvent,
    change: { whenMode: "single", date: "2099-12-18" } as Record<string, unknown>,
    code: "when_mode_drops_active_date",
    words: "To change the schedule,",
  };
  // A daily open-ended run made a 52-date run: the client's own 52 dates stay,
  // so its pre-check lets the save through; the server holds more rows and
  // refuses (its refusal is the only way to the catch with buyers alone).
  const dailyRun: LiveEvent = {
    ...liveEvent,
    whenMode: "recurring",
    date: "2099-12-02",
    multiDates: null,
    recurrenceRule: { preset: "daily", termination: { kind: "never" } },
  };
  const to52 = { recurrenceRule: { preset: "daily", termination: { kind: "count", count: 52 } } };

  const mixed = order("mixed-1", {
    lines: [line("mixed-paid", 25), { ...line("mixed-zero", 0), ticketTypeId: "ticket-zero" }],
    ticketDays: [pass(["d_fri"]), pass(["d_sun"], "ticket-zero")],
  });
  const extras = order("extras-1", { lines: [line("extras-line", 0)], totalGbpAtPurchase: 12, totalCents: 1200 });
  const freeOnline = order("free-1", {
    paymentMethod: "free",
    totalGbpAtPurchase: 0,
    totalCents: 0,
    lines: [line("free-line", 0)],
  });
  const manualDoor = order("manual-1", { source: "door_sale", paymentMethod: "manual" });

  const ORDERS_ONE_DOOR =
    "1 door sale taken in cash, by card reader or marked as paid holds tickets for this event and can't be refunded from here. Refund or cancel it in Orders first. Then saving asks you to refund the buyer in full. No money has moved.";
  const residualCases: Array<[string, OrderRecord, string, string, string | null]> = [
    ["a guest-list booking", comp, "Cancel the guest list first", "Open Guests",
      "1 guest-list booking holds tickets for this event, and Refund all can't cancel it. This change can only be saved after it's cancelled in Guests. Then saving asks you to refund the buyer in full. No money has moved."],
    ["a guest-list booking on a day the change keeps", compOn("comp-fri", ["d_fri"]), "Cancel the guest list first", "Open Guests", null],
    ["a cash door sale", cashDoor, "Refund or cancel these first", "Open Orders", ORDERS_ONE_DOOR],
    ["a card reader door sale", readerDoorSun, "Refund or cancel these first", "Open Orders", ORDERS_ONE_DOOR],
    ["a door sale marked as paid", manualDoor, "Refund or cancel these first", "Open Orders", ORDERS_ONE_DOOR],
    ["a free booking", freeOnline, "Refund or cancel these first", "Open Orders",
      "1 free booking holds tickets for this event and can't be refunded from here. Refund or cancel it in Orders first. Then saving asks you to refund the buyer in full. No money has moved."],
    ["a paid order's live £0 ticket", mixed, "Refund or cancel these first", "Open Orders",
      "1 free ticket on a paid order holds tickets for this event and can't be refunded from here. Refund or cancel it in Orders first. Then saving asks you to refund all 2 buyers in full. No money has moved."],
    ["a free ticket with paid extras", extras, "Refund the extras first", "Open Orders",
      "1 booking on a free ticket paid for extras, which can't be refunded from here. Ask Mingla Support to refund those extras, then save again. Then saving asks you to refund the buyer in full. No money has moved."],
  ];
  const changes: Array<[string, Record<string, unknown>]> = [
    ["a time change", laterDoors],
    ["a date drop", dropSunday],
  ];

  describe.each(changes)("RA-1 %s with a buyer", (_change, change) => {
    test.each(residualCases)(
      "and %s: blocked before any money moves",
      async (_label, holder, title, label, body) => {
        serverOrders = [paidA, holder];
        const { tree } = await mountEditor();
        await saveChange(tree, change);

        const dialog = rejectDialog(tree);
        expect(dialog?.props.title).toBe(title);
        expect(dialog?.props.confirmLabel).toBe(label);
        expect(dialog?.props.variant).toBe("simple");
        expect(dialog?.props.destructive).not.toBe(true);
        if (body !== null) expect(String(dialog?.props.description)).toBe(body);
        await confirmDialog(tree);
        expect(mockRouter.push).toHaveBeenCalledWith(
          label === "Open Guests" ? "/event/event-3281/guests" : "/event/event-3281/orders",
        );
        expect(mockInvoke).not.toHaveBeenCalled();
        expect(atomicCalls()).toHaveLength(0);
        expect(rejectDialog(tree)).toBeUndefined();
        await act(async () => tree.unmount());
      },
    );
  });

  test("RA-2 the guest-list dialog names every other holder refund-all can't refund", async () => {
    serverOrders = [paidA, paidB, comp, comp, cashDoor, freeOnline, extras];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    expect(rejectDialog(tree)?.props.title).toBe("Cancel the guest list first");
    expect(String(rejectDialog(tree)?.props.description)).toBe(
      "2 guest-list bookings hold tickets for this event, and Refund all can't cancel them. This change can only be saved after they're cancelled in Guests. 1 free booking and 1 door sale taken in cash, by card reader or marked as paid also need refunding or cancelling in Orders. 1 booking on a free ticket paid for extras that can't be refunded from here: ask Mingla Support to refund them. Then saving asks you to refund all 2 buyers in full. No money has moved.",
    );
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  const refusals: Array<[string, LiveEvent, Record<string, unknown>]> = [
    ["schedule_change_with_sales", liveEvent, laterDoors],
    ["multi_date_remove_with_sales", liveEvent, dropSunday],
    ["when_mode_drops_active_date", whenModeCase.event, whenModeCase.change],
    ["recurrence_drops_occurrence", recurrenceCase.event, recurrenceCase.change],
  ];

  test.each(refusals)(
    "RA-3 guest list only, the server refuses with %s → the guest-list dialog, never a save or a refund",
    async (code, event, change) => {
      serverOrders = [comp, comp];
      serverRefuses(code);
      const { tree } = await mountEditor(event);
      await saveChange(tree, change);

      // the pre-check (buyers only) let it through: the refused save is the one call
      expect(atomicCalls()).toHaveLength(1);
      const dialog = rejectDialog(tree);
      expect(dialog?.props.title).toBe("Cancel the guest list first");
      expect(dialog?.props.confirmLabel).toBe("Open Guests");
      expect(String(dialog?.props.description)).toBe(
        "2 guest-list bookings hold tickets for this event, and Refund all can't cancel them. This change can only be saved after they're cancelled in Guests. No money has moved.",
      );
      expect(toastMessage(tree)).not.toBe(DATE_DROP_TOAST);
      await confirmDialog(tree);
      expect(mockRouter.push).toHaveBeenCalledWith("/event/event-3281/guests");
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(ackSaves()).toHaveLength(0);
      await act(async () => tree.unmount());
    },
  );

  test("RA-4 nobody this screen knows of: the server's date-drop refusal keeps the toast", async () => {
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

  const buyerOnlyMoves: Array<[string, LiveEvent, Record<string, unknown>]> = [
    ["a time change", liveEvent, laterDoors],
    ["a date drop", liveEvent, dropSunday],
    ["a single-date move", singleEvent, { date: "2099-12-25" }],
    ["a one-occurrence recurring move", recurringOnce, { date: "2099-12-25" }],
  ];

  test.each(buyerOnlyMoves)(
    "RA-5 buyers only, %s: Refund all & change refunds every buyer, then saves with the acknowledgement",
    async (_label, event, change) => {
      serverOrders = [paidA, paidB];
      const { tree } = await mountEditor(event);
      await saveChange(tree, change);

      const dialog = rejectDialog(tree);
      expect(dialog?.props.title).toBe("Refund all & change?");
      expect(dialog?.props.variant).toBe("holdToConfirm");
      expect(dialog?.props.destructive).toBe(true);
      expect(String(dialog?.props.description)).toMatch(
        /^2 buyers have tickets for this event\. To change the (time|dates|schedule), all 2 buyers are refunded in full first — this is permanent\. If any refund fails, nothing changes and you'll see who still needs refunding\. Hold to confirm\.$/,
      );
      await confirmDialog(tree);

      expect(invokedOrders()).toEqual(["paid-a", "paid-b"]);
      expect(atomicCalls()).toHaveLength(1);
      expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
      expect(toastMessage(tree)).toBe("Refunded all 2 buyers. Schedule updated.");
      await act(async () => tree.unmount());
    },
  );

  test("RA-6 a holder added between the dialog and the confirm (fresh read) stops before any refund", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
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

  test("RA-6b a cash door sale since the dialog: Refund or cancel these first, nothing refunded", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, dropSunday);
    serverOrders = [paidA, cashDoor];
    await confirmDialog(tree);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    expect(rejectDialog(tree)?.props.title).toBe("Refund or cancel these first");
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

  test.each([
    ["recurrence", recurrenceCase],
    ["when mode", whenModeCase],
  ])("RA-9 %s: the pre-save dialog names the change; a guest list blocks it", async (_label, c) => {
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
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => preSave.tree.unmount());
  });

  test("RA-10 a buyer added after the confirm: nothing refunded, the dialog again with the new count, then both refunded", async () => {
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

  test("RA-11 the acknowledged save fails after the refunds: the toast says refunds went through", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_update_live_event_atomic"
        ? { data: null, error: { message: "event_revision_conflict" } }
        : { data: 0, error: null },
    );
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    await confirmDialog(tree);

    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(ackSaves()).toHaveLength(1);
    expect(String(toastMessage(tree))).toMatch(/^Refunds went through, but the schedule change didn't save\. Check Orders\./);
    expect(rejectDialog(tree)).toBeUndefined();
    await act(async () => tree.unmount());
  });

  test("RA-12 the server refuses a change the pre-check let through, buyers only: Refund all & change in that change's words, then the refund and the acknowledged save", async () => {
    serverOrders = [paidA];
    serverRefuses("recurrence_drops_occurrence");
    const { tree } = await mountEditor(dailyRun);
    await saveChange(tree, to52);

    expect(atomicCalls()).toHaveLength(1);
    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund all & change?");
    expect(String(dialog?.props.description)).toContain(
      "1 buyer has tickets for this event. To change the recurrence, all 1 buyer are refunded in full first",
    );
    expect(toastMessage(tree)).not.toBe(DATE_DROP_TOAST);
    await confirmDialog(tree);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(atomicCalls()).toHaveLength(2);
    expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
    await act(async () => tree.unmount());
  });

  test("RA-13 a double tap on Refund all & change reads, refunds and saves once", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    const dialog = rejectDialog(tree);
    expect(dialog?.props.title).toBe("Refund all & change?");

    const reads = mockFetchOrders.mock.calls.length;
    // the fresh reads made before the refund (the refund's own cache
    // invalidation reads again afterwards)
    const readsAtRefund: number[] = [];
    mockInvoke.mockImplementation(async (name, options) => {
      readsAtRefund.push(mockFetchOrders.mock.calls.length - reads);
      return refundOk(name, options);
    });
    await act(async () => {
      (dialog?.props.onConfirm as () => void)();
      (dialog?.props.onConfirm as () => void)();
    });
    await flush(800);

    expect(readsAtRefund).toEqual([1]);
    expect(mockPreflight).toHaveBeenCalledTimes(1);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(atomicCalls()).toHaveLength(1);
    expect(toastMessage(tree)).toBe("Refunded all 1 buyer. Schedule updated.");
    await act(async () => tree.unmount());
  });

  test("RA-14 a name changed with the time: the save after Refund all sends the whole edit, with the acknowledgement", async () => {
    const renamed = { name: "Rooftop Sessions Late", doorsOpen: "21:00" };
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, renamed);
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
    await confirmDialog(tree);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(atomicCalls()).toHaveLength(1);
    expect(lastSave().core.name).toBe("Rooftop Sessions Late");
    expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
    expect(lastSave().when.when).toEqual(expect.objectContaining({ doorsOpen: "21:00" }));
    expect(toastMessage(tree)).toBe("Refunded all 1 buyer. Schedule updated.");
    await act(async () => tree.unmount());

    // after the server's refusal: the refused edit, name included, is resumed
    mockInvoke.mockClear();
    mockRpc.mockClear();
    serverRefuses("recurrence_drops_occurrence");
    const refused = await mountEditor(dailyRun);
    await saveChange(refused.tree, { ...to52, name: "Daily Late" });
    expect(rejectDialog(refused.tree)?.props.title).toBe("Refund all & change?");
    await confirmDialog(refused.tree);
    expect(atomicCalls()).toHaveLength(2);
    expect(lastSave().core.name).toBe("Daily Late");
    expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
    await act(async () => refused.tree.unmount());
  });

  test("RA-15 the rest of the edit is checked before money moves: a sold ticket's price change stops at Refund first", async () => {
    serverOrders = [paidA];
    const { tree } = await mountEditor();
    await saveChange(tree, { doorsOpen: "21:00", tickets: [{ ...ticket, priceGbp: 30 }] });
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
    await confirmDialog(tree);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(atomicCalls()).toHaveLength(0);
    expect(rejectDialog(tree)?.props.title).toBe("Refund first");
    await act(async () => tree.unmount());
  });

  test("RA-16 visibility with a refused schedule: the acknowledged save does not write the visibility again", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name, args) => {
      if (name === "business_set_event_visibility") {
        return {
          data: { eventId: SERVER_EVENT_ID, requestedVisibility: "unlisted", storedVisibility: "hidden" },
          error: null,
        };
      }
      if (name !== "business_update_live_event_atomic") return { data: 0, error: null };
      const when = (args.p_patch as { when?: Record<string, unknown> }).when;
      return when?.acknowledgeSoldImpact === true
        ? { data: { id: SERVER_EVENT_ID }, error: null }
        : { data: null, error: { message: "recurrence_drops_occurrence" } };
    });
    const { tree } = await mountEditor(dailyRun);
    await saveChange(tree, { ...to52, visibility: "unlisted" });
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
    await confirmDialog(tree);

    const visibilityWrites = mockRpc.mock.calls.filter((c) => c[0] === "business_set_event_visibility");
    expect(visibilityWrites).toHaveLength(1);
    expect(invokedOrders()).toEqual(["paid-a"]);
    expect(atomicCalls()).toHaveLength(2);
    expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
    expect(lastSave().core).not.toHaveProperty("visibility");
    expect(toastMessage(tree)).toBe("Refunded all 1 buyer. Schedule updated.");
    await act(async () => tree.unmount());
  });

  // ── bundle 7c: the server is asked before any refund ──────────────────────

  const heldSunday = { held_start_at: "2099-12-20T20:00:00+00:00", held_timezone: "Europe/London" };
  const nothingMoved = (): void => {
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(ackSaves()).toHaveLength(0);
  };
  /** What reached the server, in order. */
  const recordSteps = (): string[] => {
    const steps: string[] = [];
    const rpc = mockRpc.getMockImplementation();
    mockRpc.mockImplementation(async (name, args) => {
      if (name.startsWith("business_")) steps.push(name);
      return rpc?.(name, args) ?? { data: 0, error: null };
    });
    mockPreflight.mockImplementation(async () => {
      steps.push("check");
      return { data: { ok: true }, error: null };
    });
    mockInvoke.mockImplementation(async (name, options) => {
      steps.push(`refund ${String(options.body.order_id)}`);
      return refundOk(name, options);
    });
    return steps;
  };

  test("RA-17 the check comes first and carries the very save and refunds that follow", async () => {
    serverOrders = [
      paidA,
      order("bogo", {
        lines: [
          { ...line("bogo-paid", 25), quantity: 3, refundedQuantity: 1 },
          { ...line("bogo-free", 0), freeWithOrderLineItemId: "bogo-paid" },
        ],
      }),
    ];
    const steps = recordSteps();
    const { tree } = await mountEditor({ ...liveEvent, clientRevision: 6 });
    await saveChange(tree, {
      ...dropSunday,
      name: "Rooftop Sessions Late",
      themeOverrides: { color: "#112233", color2: "#445566" },
    });
    await confirmDialog(tree);

    expect(steps).toEqual(["check", "refund paid-a", "refund bogo", "business_update_live_event_atomic"]);
    const { p_orders: orders, ...asked } = mockPreflight.mock.calls[0][0];
    expect(asked).toEqual(atomicCalls()[0]);
    expect(asked.p_client_revision).toBe(7);
    expect(lastSave().core.name).toBe("Rooftop Sessions Late");
    expect(lastSave().when.acknowledgeSoldImpact).toBe(true);
    expect(orders).toEqual(
      mockInvoke.mock.calls.map((c) => ({ order_id: c[1].body.order_id, lines: c[1].body.lines })),
    );
    expect((orders as Array<{ lines: unknown }>)[1].lines).toEqual([
      { order_line_item_id: "bogo-paid", quantity: 2, amount_cents: 5000 },
    ]);
    expect(mockInvoke.mock.calls.every((c) => c[1].body.reason === asked.p_reason)).toBe(true);
    await act(async () => tree.unmount());
  });

  const refusedCases: Array<[string, Record<string, unknown>, string, string, string]> = [
    ["a pass that outlives its refund",
      { stage: "save", code: "multi_date_remove_with_sales", hold: "live_pass", ...heldSunday },
      "This date has to stay", "Open Orders",
      "Sun 20 Dec can't be removed: a ticket for it would still be live after the refunds. It may have been scanned already or sent to someone else. Keep that date and save again. No money has moved."],
    ["an order still open",
      { stage: "save", code: "multi_date_remove_with_sales", hold: "live_order", ...heldSunday },
      "This date has to stay", "Open Orders",
      "Sun 20 Dec can't be removed: an order for it would still be open after the refunds. Someone may be paying right now, or the order may include a free ticket. Keep that date and save again. No money has moved."],
    ["a scan",
      { stage: "save", code: "multi_date_remove_with_sales", hold: "scan_recorded", ...heldSunday },
      "This date has to stay", "OK",
      "Sun 20 Dec can't be removed: tickets have already been scanned for it. Keep that date and save again. No money has moved."],
    ["a payout, its date unread",
      { stage: "save", code: "event_date_match_ambiguous", hold: "payout_release" },
      "This date has to stay", "OK",
      "One of these dates can't be changed this way: money from it is already being paid out. Put its times back and save again. No money has moved."],
    ["an order that can't be refunded",
      { stage: "refund", code: "line_overrefund", order_id: "paid-b" },
      "An order can't be refunded", "Open Orders",
      "Buyer paid-b's order can't be refunded in full right now. A refund may already be on its way, or part of it may already be refunded. Check it in Orders, then save again. No money has moved."],
    ["a brand with no payment account",
      { stage: "refund", code: "missing_connected_account", order_id: "paid-a" },
      "Refunds aren't set up", "OK",
      "This brand's payment account isn't connected, so buyers can't be refunded. Connect it in Payments, then save again. No money has moved."],
    ["a time the clocks skip",
      { stage: "save", code: "event_date_dst_invalid" },
      "This change can't be saved", "OK",
      "That local time doesn't exist or occurs twice. Pick another time. No money has moved."],
    ["the same night twice",
      { stage: "save", code: "event_date_duplicate" },
      "This change can't be saved", "OK",
      "Two of the dates have the same day and time. Change or remove one. No money has moved."],
    ["someone else's edit",
      { stage: "save", code: "stale_client_revision" },
      "This event has changed", "OK",
      "Someone else updated this event while you had it open. Reopen it and make your change again. No money has moved."],
    ["a ticket left with no day",
      { stage: "save", code: "tier_day_scope_empty" },
      "This change can't be saved", "OK",
      "A ticket has no days left. Pick at least one day, or choose All dates. No money has moved."],
  ];

  test.each(refusedCases)(
    "RA-18 the check refuses for %s: nobody is refunded, and the host can try again",
    async (_label, answer, title, label, body) => {
      serverOrders = [paidA, paidB];
      mockPreflight.mockImplementationOnce(async () => ({ data: { ok: false, ...answer }, error: null }));
      const { tree } = await mountEditor();
      await saveChange(tree, dropSunday);
      expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
      await confirmDialog(tree);

      nothingMoved();
      const dialog = rejectDialog(tree);
      expect(dialog?.props.title).toBe(title);
      expect(dialog?.props.confirmLabel).toBe(label);
      expect(String(dialog?.props.description)).toBe(body);
      expect(dialog?.props.variant).toBe("simple");
      await confirmDialog(tree);
      expect(rejectDialog(tree)).toBeUndefined();
      expect(mockRouter.push.mock.calls).toEqual(
        label === "Open Orders" ? [["/event/event-3281/orders"]] : [],
      );
      nothingMoved();

      // The run is over: the same change can be sent again.
      await saveChange(tree, dropSunday);
      await confirmDialog(tree);
      expect(invokedOrders()).toEqual(["paid-a", "paid-b"]);
      expect(ackSaves()).toHaveLength(1);
      await act(async () => tree.unmount());
    },
  );

  const unclear: Array<[string, () => Promise<RpcResult>]> = [
    ["the function is missing", async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } })],
    ["the network is down", async () => { throw new Error("Network request failed"); }],
    ["the server times out", async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } })],
    ["the answer is empty", async () => ({ data: null, error: null })],
    ["the answer is not a yes", async () => ({ data: { ok: "true" }, error: null })],
    ["the answer has no reason", async () => ({ data: { ok: false }, error: null })],
  ];
  test.each(unclear)("RA-19 %s: nobody is refunded and nothing is saved", async (_label, reply) => {
    serverOrders = [paidA];
    mockPreflight.mockImplementation(reply);
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    await confirmDialog(tree);
    nothingMoved();
    expect(String(toastMessage(tree))).toMatch(
      /^Couldn't check that this change can be saved\. Nothing was refunded\. Try again\. .*Reference/,
    );
    expect(rejectDialog(tree)).toBeUndefined();
    await act(async () => tree.unmount());
  });

  test("RA-20 a member who may not do both is told so, and nobody is refunded", async () => {
    serverOrders = [paidA];
    mockPreflight.mockImplementation(async () => ({ data: null, error: { code: "42501", message: "permission_denied" } }));
    const { tree } = await mountEditor();
    await saveChange(tree, laterDoors);
    await confirmDialog(tree);
    nothingMoved();
    expect(String(toastMessage(tree))).toMatch(/^You need permission to refund buyers and to edit this event\. Nothing was refunded\./);
    await act(async () => tree.unmount());
  });

  const newCover = {
    coverMediaUrl: "https://images.pexels.com/photos/1/new.jpg",
    coverMediaType: "image",
    coverMediaProvider: "pexels",
  };

  test("RA-21 the legs saved on their own come before the check and the refunds", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_set_event_visibility"
        ? { data: { eventId: SERVER_EVENT_ID, requestedVisibility: "unlisted", storedVisibility: "hidden" }, error: null }
        : name === "business_update_live_event_atomic"
          ? { data: { id: SERVER_EVENT_ID }, error: null }
          : { data: 0, error: null },
    );
    const steps = recordSteps();
    mockAttestCover.mockImplementation(async () => {
      steps.push("cover");
      return { selectionRef: "cover-ref-1" };
    });
    mockAttestTax.mockImplementation(async () => { steps.push("tax"); });
    const { tree } = await mountEditor();
    await saveChange(tree, {
      ...laterDoors,
      ...newCover,
      visibility: "unlisted",
      pricingSwitches: { passTax: true, passMinglaFee: null, passServiceFee: null },
    });
    await confirmDialog(tree);
    expect(steps).toEqual([
      "business_set_event_visibility", "tax", "cover", "check", "refund paid-a", "business_update_live_event_atomic",
    ]);
    expect(mockPreflight.mock.calls[0][0].p_patch).toEqual(
      expect.objectContaining({ cover: { selectionRef: "cover-ref-1" } }),
    );
    expect(toastMessage(tree)).toBe("Refunded all 1 buyer. Schedule updated.");
    await act(async () => tree.unmount());
  });

  const lowerTerms = { refundPolicy: { kind: "custom", tiers: [{ days_before_start: 7, refund_pct: 50 }] } };
  const setVisibility = { eventId: SERVER_EVENT_ID, requestedVisibility: "unlisted", storedVisibility: "hidden" };

  test("RA-22 the save stops after visibility went live: the host is told it was saved", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_set_event_visibility" ? { data: setVisibility, error: null } : { data: 0, error: null });
    mockPreflight.mockImplementationOnce(async () => ({
      data: { ok: false, stage: "save", code: "a_rule_nobody_mapped" }, error: null,
    }));
    const { tree } = await mountEditor();
    await saveChange(tree, { ...laterDoors, visibility: "unlisted" });
    await confirmDialog(tree);
    nothingMoved();
    const body = String(rejectDialog(tree)?.props.description);
    expect(body).toMatch(
      /^Your visibility change was saved\. This change isn't allowed right now\. .*Reference.* No money has moved\.$/,
    );
    expect(body).not.toMatch(/not changed|a_rule_nobody_mapped/);
    await act(async () => tree.unmount());
  });

  test("RA-22 visibility saved by the first save, then the resumed one stops: the host is still told", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_set_event_visibility"
        ? { data: setVisibility, error: null }
        : name === "business_update_live_event_atomic"
          ? { data: null, error: { message: "recurrence_drops_occurrence" } }
          : { data: 0, error: null });
    mockPreflight.mockImplementationOnce(async () => ({
      data: { ok: false, stage: "save", code: "event_date_dst_invalid" }, error: null,
    }));
    const { tree } = await mountEditor(dailyRun);
    await saveChange(tree, { ...to52, visibility: "unlisted" });
    await confirmDialog(tree);
    nothingMoved();
    expect(String(rejectDialog(tree)?.props.description)).toBe(
      "Your visibility change was saved. That local time doesn't exist or occurs twice. Pick another time. No money has moved.",
    );
    await act(async () => tree.unmount());
  });

  test("RA-22 no answer after visibility went live: the host is told it was saved", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_set_event_visibility" ? { data: setVisibility, error: null } : { data: 0, error: null });
    mockPreflight.mockImplementationOnce(async () => ({ data: null, error: null }));
    const { tree } = await mountEditor();
    await saveChange(tree, { ...laterDoors, visibility: "unlisted" });
    await confirmDialog(tree);
    nothingMoved();
    expect(String(toastMessage(tree))).toMatch(
      /^Your visibility change was saved\. Couldn't check that this change can be saved\./,
    );
    await act(async () => tree.unmount());
  });

  const failsAfterVisibility: Array<[string, () => void, Record<string, unknown>, RegExp]> = [
    ["a refund fails",
      () => mockInvoke.mockImplementation(async () => ({ data: null, error: new Error("declined") })), {},
      /^Your visibility change was saved\. Refunds incomplete — 1 failed/],
    ["the tax check fails",
      () => mockAttestTax.mockImplementation(async () => { throw new Error("tax_registration_required"); }),
      { pricingSwitches: { passTax: true, passMinglaFee: null, passServiceFee: null } },
      /^Your visibility change was saved\. The schedule change didn't save\. Nothing was refunded\./],
  ];
  test.each(failsAfterVisibility)("RA-22 %s after visibility went live: the host is told it was saved", async (_label, fail, change, toast) => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name === "business_set_event_visibility" ? { data: setVisibility, error: null } : { data: 0, error: null });
    fail();
    const { tree } = await mountEditor();
    await saveChange(tree, { ...laterDoors, visibility: "unlisted", ...change });
    await confirmDialog(tree);
    expect(ackSaves()).toHaveLength(0);
    expect(String(toastMessage(tree))).toMatch(toast);
    await act(async () => tree.unmount());
  });

  test("RA-23 lower refund terms in the same edit: told to lower them after the refunds", async () => {
    serverOrders = [paidA];
    mockRpc.mockImplementation(async (name) =>
      name.includes("refund_policy")
        ? { data: { ok: false, reason: "refund_policy_downgrade_with_sales", affected_order_count: 1 }, error: null }
        : { data: 0, error: null });
    const { tree } = await mountEditor();
    await saveChange(tree, { ...laterDoors, ...lowerTerms });
    await confirmDialog(tree);
    expect(mockPreflight).not.toHaveBeenCalled();
    nothingMoved();
    expect(rejectDialog(tree)?.props.title).toBe("Change the refund terms after");
    expect(String(rejectDialog(tree)?.props.description)).toBe(
      "Lower refund terms can't be saved while buyers hold tickets. Put the refund terms back, save this change with Refund all & change, then lower the terms. No money has moved.",
    );
    await act(async () => tree.unmount());
  });

  const failingLegs: Array<[string, Record<string, unknown>, () => void, RegExp]> = [
    ["visibility", { visibility: "unlisted" },
      () => mockRpc.mockImplementation(async (name) =>
        name === "business_set_event_visibility"
          ? { data: null, error: { message: "stale_event_visibility" } }
          : { data: 0, error: null }), /./],
    ["the refund terms", { refundPolicy: { kind: "custom", tiers: [{ days_before_start: 7, refund_pct: 100 }] } },
      () => mockRpc.mockImplementation(async (name) =>
        name.includes("refund_policy")
          ? { data: null, error: { message: "refund_policy_save_failed" } }
          : { data: 0, error: null }), /./],
    ["the new cover", newCover,
      () => mockAttestCover.mockImplementation(async () => { throw new Error("attest_failed"); }),
      /^The schedule change didn't save\. Nothing was refunded\. Try again\./],
    ["the tax check", { pricingSwitches: { passTax: true, passMinglaFee: null, passServiceFee: null } },
      () => mockAttestTax.mockImplementation(async () => { throw new Error("tax_registration_required"); }),
      /^The schedule change didn't save\. Nothing was refunded\. Try again\./],
  ];
  test.each(failingLegs)("RA-21 %s fails: nobody is refunded", async (_label, change, fail, toast) => {
    serverOrders = [paidA];
    fail();
    const { tree } = await mountEditor();
    await saveChange(tree, { ...laterDoors, ...change });
    expect(rejectDialog(tree)?.props.title).toBe("Refund all & change?");
    await confirmDialog(tree);
    expect(mockPreflight).not.toHaveBeenCalled();
    nothingMoved();
    expect(String(toastMessage(tree) ?? "")).toMatch(toast);
    await act(async () => tree.unmount());
  });
});
