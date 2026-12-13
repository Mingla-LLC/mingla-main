/* eslint-disable import/first */
// issue #3281 (bundle 2) — Edit → When on a published multi-date event whose
// dates could not be read (LiveEvent.multiDatesUnverified):
//
//   DU-1  the When step is told the dates are unverified, and "Try again"
//         refetches the event (businessEventKeys.detail);
//   DU-2  a read that then works comes back with the SAME updatedAt, so the
//         guarded re-seed skips it — the editor refills the dates itself: the
//         When step gets the cancelled mark and unlocks, and nothing reads as
//         an unsaved change;
//   DU-3  edits in another section survive the refill;
//   DU-4  date edits made before a refetch locked the dates are never
//         overwritten by the refill;
//   DU-5  Try again shows it is working, then "Still couldn't load" state;
//   DU-6  Save holds a staged schedule change (here, a switch to one day)
//         while the dates are unread — nothing is sent, the edit stays;
//   DU-7  a read that fails AFTER one that worked drops the cancelled marks
//         from the source only: a name-only save is not held.
//
// FAILS-ON-REVERT: drop the refill effect and DU-2 keeps the copy's unmarked
// dates. Harness shared with issue_3281_cancelled_past_date_editor_save.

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
// The Basics body is a probe that hands the test the editor's real updateDraft.
jest.mock("../CreatorStep1Basics", () => ({
  CreatorStep1Basics: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("BasicsProbe", props),
}));
jest.mock("../CreatorStep2When", () => ({
  CreatorStep2When: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("WhenProbe", props),
}));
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
  // issue #3281 — the reported shape: a cancelled date that has passed, beside
  // two live ones still to come.
  whenMode: "multi_date",
  date: "2020-12-04",
  doorsOpen: "20:00",
  endsAt: "23:30",
  timezone: "Europe/London",
  recurrenceRule: null,
  multiDates: [
    { id: "d_past", date: "2020-12-04", startTime: "20:00", endTime: "23:30", overrides: blank, cancelled: true },
    { id: "d_sat", date: "2099-12-19", startTime: "20:00", endTime: "23:30", overrides: blank },
    { id: "d_sun", date: "2099-12-20", startTime: "20:00", endTime: "23:30", overrides: blank },
  ],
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


// The published copy: no cancelled mark (it never carries one).
const copyDates = liveEvent.multiDates!.map(({ cancelled: _c, ...d }) => d);
const unverified: LiveEvent = { ...liveEvent, multiDates: copyDates, multiDatesUnverified: true };
const verified: LiveEvent = { ...liveEvent };

const editor = (event: LiveEvent, client: QueryClient): React.ReactElement => (
  <QueryClientProvider client={client}>
    <EditPublishedScreen
      liveEvent={event}
      initialSection="when"
      disableLocalSaveReason="Server-loaded events are readable here."
      buyerCount={{ count: 0, isLoading: false, isError: false, refetch: jest.fn() } as never}
    />
  </QueryClientProvider>
);

const mountWith = async (event: LiveEvent): Promise<{ tree: Renderer & { update: (el: React.ReactElement) => void }; client: QueryClient }> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let tree!: Renderer & { update: (el: React.ReactElement) => void };
  await act(async () => {
    tree = TestRenderer.create(editor(event, client)) as typeof tree;
  });
  await flush();
  return { tree, client };
};

// Polls instead of one fixed delay: under a loaded CI runner the refill can
// take more than one tick to land.
const waitUntil = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !check(); i += 1) await flush();
};

const whenProps = (tree: Renderer): Record<string, unknown> => {
  const probe = host(tree, "WhenProbe")[0];
  if (probe === undefined) throw new Error("When step not rendered");
  return probe.props;
};
const marks = (props: Record<string, unknown>): Array<[string, boolean]> =>
  ((props.draft as { multiDates: Array<{ id: string; cancelled?: boolean }> }).multiDates).map((d) => [
    d.id,
    d.cancelled === true,
  ]);
const saveButton = (tree: Renderer): TestInstance | undefined =>
  host(tree, "ButtonProbe").find((n) => n.props.label === "Save changes");

describe("#3281 bundle 2: dates that could not be read", () => {
  test("DU-1 the When step is locked and Try again refetches the event", async () => {
    const { tree, client } = await mountWith(unverified);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const props = whenProps(tree);
    expect(props.datesUnverified).toBe(true);
    await act(async () => {
      (props.onRetryDates as () => void)();
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["business-event", liveEvent.id] });
    await act(async () => tree.unmount());
  });

  test("DU-2 a read that works (same updatedAt) refills the dates: marked, unlocked, no unsaved change", async () => {
    const { tree, client } = await mountWith(unverified);
    expect(marks(whenProps(tree))).toEqual([
      ["d_past", false],
      ["d_sat", false],
      ["d_sun", false],
    ]);
    await act(async () => {
      tree.update(editor(verified, client));
    });
    await waitUntil(() => marks(whenProps(tree))[0]?.[1] === true);
    const props = whenProps(tree);
    expect(props.datesUnverified).toBe(false);
    expect(marks(props)).toEqual([
      ["d_past", true],
      ["d_sat", false],
      ["d_sun", false],
    ]);
    expect(saveButton(tree)?.props.disabled).toBe(true);
    await act(async () => tree.unmount());
  });

  test("DU-3 an edit in another section survives the refill", async () => {
    const { tree, client } = await mountWith(unverified);
    const update = whenProps(tree).updateDraft as (p: Record<string, unknown>) => void;
    await act(async () => {
      update({ name: "Rooftop Sessions: Winter" });
    });
    await act(async () => {
      tree.update(editor(verified, client));
    });
    await waitUntil(() => marks(whenProps(tree))[0]?.[1] === true);
    const props = whenProps(tree);
    expect((props.draft as { name: string }).name).toBe("Rooftop Sessions: Winter");
    expect(marks(props)[0]).toEqual(["d_past", true]);
    await act(async () => tree.unmount());
  });

  test("DU-4 dates edited before a refetch locked them are kept, not overwritten", async () => {
    const { tree, client } = await mountWith(verified);
    const edited = liveEvent.multiDates!.map((d) => (d.id === "d_sun" ? { ...d, startTime: "21:00" } : d));
    await act(async () => {
      (whenProps(tree).updateDraft as (p: Record<string, unknown>) => void)({ multiDates: edited });
    });
    await act(async () => {
      tree.update(editor(unverified, client));
    });
    await flush();
    expect(whenProps(tree).datesUnverified).toBe(true);
    await act(async () => {
      tree.update(editor(verified, client));
    });
    await waitUntil(() => whenProps(tree).datesUnverified === false);
    await flush();
    const dates = (whenProps(tree).draft as { multiDates: Array<{ id: string; startTime: string }> }).multiDates;
    expect(dates.find((d) => d.id === "d_sun")?.startTime).toBe("21:00");
    await act(async () => tree.unmount());
  });

  test("DU-5 Try again is busy while it runs, then reports the read still failed", async () => {
    const { tree, client } = await mountWith(unverified);
    let finish!: () => void;
    jest.spyOn(client, "invalidateQueries").mockImplementation(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );
    expect(whenProps(tree).datesRetryFailed).toBe(false);
    await act(async () => {
      (whenProps(tree).onRetryDates as () => void)();
    });
    expect(whenProps(tree).datesRetrying).toBe(true);
    await act(async () => {
      finish();
    });
    await waitUntil(() => whenProps(tree).datesRetrying === false);
    expect(whenProps(tree).datesRetryFailed).toBe(true);
    await act(async () => tree.unmount());
  });

  test("DU-6 Save holds a staged switch to one day while the dates are unread", async () => {
    const { tree } = await mountWith(unverified);
    mockRpc.mockClear();
    mockUpdateLiveEventFields.mockClear();
    await act(async () => {
      (whenProps(tree).updateDraft as (p: Record<string, unknown>) => void)({ whenMode: "single" });
    });
    await flush();
    expect(whenProps(tree).datesUnverified).toBe(true);
    const save = saveButton(tree);
    expect(save?.props.disabled).not.toBe(true);
    await act(async () => {
      (save!.props.onPress as () => void)();
    });
    await flush();
    expect(String(host(tree, "ToastProbe")[0]?.props.message)).toContain("couldn't load this event's dates");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockUpdateLiveEventFields).not.toHaveBeenCalled();
    expect((whenProps(tree).draft as { whenMode: string }).whenMode).toBe("single");
    await act(async () => tree.unmount());
  });

  test("DU-7 a later failed read does not hold a name-only save", async () => {
    const { tree, client } = await mountWith(verified);
    await act(async () => {
      tree.update(editor(unverified, client));
    });
    await flush();
    expect(whenProps(tree).datesUnverified).toBe(true);
    await act(async () => {
      (whenProps(tree).updateDraft as (p: Record<string, unknown>) => void)({ name: "Rooftop Sessions: Winter" });
    });
    await flush();
    await act(async () => {
      (saveButton(tree)!.props.onPress as () => void)();
    });
    await flush();
    expect(String(host(tree, "ToastProbe")[0]?.props.message ?? "")).not.toContain("couldn't load this event's dates");
    expect(host(tree, "ChangeSummaryModalProbe")[0]?.props.visible).toBe(true);
    await act(async () => tree.unmount());
  });
});
