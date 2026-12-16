/* eslint-disable import/first */
// issue #4928 S2 — the "Checkout reminders" row on the published-event edit screen.
//
// WHAT THIS FILE PROVES (the REAL EditPublishedScreen and the REAL row; only the settings RPC is mocked)
//   CR-E1  a ticketed event shows the "Checkout reminders" row after Tickets, with "On · 1 h and 24 h"
//   CR-E2  settings off -> the row says "Off"
//   CR-E3  tapping it opens /event/<id>/edit?mode=edit-published&section=checkout-reminders
//   CR-E5  with unsaved edits the tap shows the existing discard dialog and does not navigate until
//          Discard (Keep editing stays); a clean form navigates straight away (CR-E3)
//   CR-E4  an RSVP has no checkout, so no row (pure order rule)
//
// FAILS-ON-REVERT: drop the row from EditPublishedScreen and CR-E1/E3 go red; drop
// checkoutRemindersAfterSection and CR-E4 goes red.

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

jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args),
  },
}));
jest.mock("../../../services/appsFlyerService", () => ({
  logAppsFlyerEvent: jest.fn(),
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true }),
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
jest.mock("../CreatorStep1Basics", () => ({ CreatorStep1Basics: (): null => null }));
jest.mock("../CreatorStep2When", () => ({ CreatorStep2When: (): null => null }));
jest.mock("../CreatorStep3Where", () => ({ CreatorStep3Where: (): null => null }));
jest.mock("../CreatorStep4Cover", () => ({ CreatorStep4Cover: (): null => null }));
jest.mock("../CreatorStep5Tickets", () => ({ CreatorStep5Tickets: (): null => null }));
jest.mock("../EditAfterPublishBanner", () => ({ EditAfterPublishBanner: (): null => null }));
// the lazy "Guest questions" row is not under test here.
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
const mockOrdersRead = { status: "ready", data: [], refetch: jest.fn() };
jest.mock("../../../hooks/useEventOrders", () => ({
  useEventReconciliation: () => mockOrdersRead,
  useEventHasWebPurchases: () => false,
}));
const mockSoldCtx = { soldCountByTier: {}, soldCountForEvent: 0 };
// #4830 page-size pass: EditPublishedScreen reads the aggregates module.
jest.mock("../../../services/eventOrdersAggregates", () => ({
  buildSoldCountContextFromOrders: () => mockSoldCtx,
  // issue #3281 (bundle 2) — the editor also counts ticket holders.
  holdsTicket: () => false,
}));
jest.mock("../../../services/orderRefundService", () => ({
  refundAllEventOrders: jest.fn(),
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
import { EditPublishedScreen } from "../EditPublishedScreen";
import { checkoutRemindersAfterSection } from "../editPublishedSections";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const SERVER_EVENT_ID = "server-event-3827";

const host = (tree: Renderer, type: string): TestInstance[] =>
  tree.root.findAll((node) => node.type === type);

const press = async (node: TestInstance): Promise<void> => {
  await act(async () => {
    (node.props.onPress as () => void)();
  });
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const flush = async (): Promise<void> => {
  await act(async () => {
    await wait(20);
  });
};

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

const liveEvent: LiveEvent = {
  id: "event-3827",
  serverEventId: SERVER_EVENT_ID,
  brandId: "brand-3827",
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
  whenMode: "single",
  date: "2030-06-01",
  doorsOpen: "20:00",
  endsAt: "23:30",
  timezone: "Europe/London",
  recurrenceRule: null,
  multiDates: null,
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

const mountEditor = async (): Promise<Renderer> => {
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
          buyerCount={{ count: 0, isLoading: false, isError: false, refetch: jest.fn() } as never}
        />
      </QueryClientProvider>,
    );
  });
  await flush();
  return tree;
};


const reminderAnswer = (enabled: boolean): RpcResult => ({
  data: {
    brand: { enabled, firstAfterMin: 60, secondAfterMin: 1440 },
    event: null,
    codes: [],
  },
  error: null,
});

const row = (tree: Renderer): TestInstance | undefined =>
  host(tree, "Pressable").find((n) => n.props.testID === "edit-checkout-reminders-row");
const rowState = (tree: Renderer): string => {
  const t = host(tree, "Text").find((n) => n.props.testID === "edit-checkout-reminders-row-state");
  return (t?.children ?? []).join("");
};

describe("#4928 S2 Checkout reminders row on the event edit screen", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockRouter.push.mockReset();
  });

  test("CR-E1 shows the row with the On state", async () => {
    mockRpc.mockResolvedValue(reminderAnswer(true));
    const tree = await mountEditor();
    await flush();
    expect(row(tree)).toBeDefined();
    expect(rowState(tree)).toBe("On · 1 h and 24 h");
    expect(mockRpc).toHaveBeenCalledWith(
      "biz_checkout_reminder_settings_get",
      expect.objectContaining({ p_brand_id: "brand-3827", p_event_id: SERVER_EVENT_ID }),
    );
    tree.unmount();
  });

  test("CR-E2 says Off when reminders are off", async () => {
    mockRpc.mockResolvedValue(reminderAnswer(false));
    const tree = await mountEditor();
    await flush();
    expect(rowState(tree)).toBe("Off");
    tree.unmount();
  });

  test("CR-E3 tapping opens the checkout-reminders section", async () => {
    mockRpc.mockResolvedValue(reminderAnswer(true));
    const tree = await mountEditor();
    await flush();
    await press(row(tree) as TestInstance);
    expect(mockRouter.push).toHaveBeenCalledWith(
      "/event/event-3827/edit?mode=edit-published&section=checkout-reminders",
    );
    tree.unmount();
  });

  test("CR-E4 the row follows Tickets on an event and is absent on an RSVP", () => {
    expect(checkoutRemindersAfterSection(false)).toBe("tickets");
    expect(checkoutRemindersAfterSection(true)).toBeNull();
  });

  test("CR-E5 unsaved edits hold the tap behind the discard dialog", async () => {
    mockRpc.mockResolvedValue(reminderAnswer(true));
    const tree = await mountEditor();
    await flush();
    await press(
      host(tree, "Pressable").find((n) => n.props.accessibilityLabel === "Settings section (collapsed)") as TestInstance,
    );
    await press(
      host(tree, "Pressable").find((n) => n.props.accessibilityLabel === "Approve each guest") as TestInstance,
    );
    const dialog = (): TestInstance =>
      host(tree, "ConfirmDialogProbe").find((n) => n.props.testID === "edit-published-discard-dialog") as TestInstance;
    expect(dialog().props.visible).toBe(false);
    await press(row(tree) as TestInstance);
    expect(dialog().props.visible).toBe(true);
    expect(mockRouter.push).not.toHaveBeenCalled();
    await act(async () => {
      (dialog().props.onClose as () => void)();
    });
    expect(dialog().props.visible).toBe(false);
    expect(mockRouter.push).not.toHaveBeenCalled();
    await press(row(tree) as TestInstance);
    await act(async () => {
      (dialog().props.onConfirm as () => void)();
    });
    expect(mockRouter.push).toHaveBeenCalledWith(
      "/event/event-3827/edit?mode=edit-published&section=checkout-reminders",
    );
    expect(mockRouter.back).not.toHaveBeenCalled();
    tree.unmount();
  });
});
