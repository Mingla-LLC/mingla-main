/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-CARD-AT-EVERY-DOOR | issue #5022 | the RSVP scanner, the RSVP guest list, the guest roster and the guest page show the card of the guest just let in and nobody else's; a checked-in guest's card opens by name, only with loyalty on, and is asked for only when pressed; with loyalty off the rows are the rows they always were; the card's buttons clear the phone's bottom bar.
/**
 * #5022 — the guest card at the other doors, on the real screens.
 * FAILS ON REVERT: take the card off a door, leave the last guest's card up
 * while the next check-in runs, or show "Loyalty card" with loyalty off -> red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

interface Found {
  type: unknown;
  props: Record<string, any>;
  children: (Found | string)[];
}
interface Renderer {
  root: { findAll: (match: (node: Found) => boolean) => Found[] };
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockRpc = jest.fn();
const mockScan = jest.fn();
const mockByHand = jest.fn();
const mockRosterIn = jest.fn();
const mockAdmit = jest.fn();
let mockEventId = "ev-0";
let mockBottom = 0;
let mockGuests: unknown[] = [];
let mockRows: unknown[] = [];
let mockOrder: unknown = null;
const mockProbe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
const mockNone: unknown[] = [];
const mockIdle = { data: undefined, isLoading: false, isError: false, refetch: jest.fn() };

jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args), functions: { invoke: jest.fn() } },
}));
jest.mock("../../../services/scanRsvpService", () => ({
  ScanRsvpError: class extends Error {},
  scanRsvp: (...args: unknown[]) => mockScan(...args),
  fetchRsvpCheckinSummary: async () => ({ checkedIn: 1, total: 2 }),
}));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));
jest.mock("expo-camera", () => ({
  CameraView: mockProbe("Camera"),
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn()],
}));
jest.mock("expo-haptics", () => ({
  notificationAsync: async () => undefined,
  NotificationFeedbackType: { Success: "s", Warning: "w", Error: "e" },
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: mockEventId, guestId: "order-o1" }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: () => undefined,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: mockBottom, left: 0, right: 0 }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "u1" } }) }));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: { id: mockEventId, serverEventId: mockEventId, brandId: "b1", name: "Quiz", event_type: "event", currency: "USD", whenMode: "single", tickets: [], timezone: "America/New_York" },
    brand: { id: "b1", displayName: "Lantern Room" },
    isLoading: false,
    replacementEventId: null,
  }),
}));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: 40 }) }));
jest.mock("../../../hooks/useRsvpApprovals", () => ({
  useRsvpGuestList: () => ({ ...mockIdle, data: mockGuests }),
  useRsvpApprovalMode: () => ({ data: "auto" }),
  useSetRsvpStatus: () => ({ mutate: jest.fn(), isPending: false }),
  useBulkApproveRsvps: () => ({ mutate: jest.fn(), isPending: false }),
  useRemoveHeldRsvpGuest: () => ({ mutate: jest.fn(), isPending: false }),
  useCheckInRsvpGuest: () => ({
    isPending: false,
    mutate: (input: unknown, then: any) =>
      mockByHand(input).then(then.onSuccess, then.onError).then(() => then.onSettled()),
  }),
}));
jest.mock("../../../hooks/useRsvpContributionRefunds", () => ({ useEventRsvpContributionRefunds: () => ({ data: [] }) }));
jest.mock("../../../services/sourceRefundService", () => ({ requestRsvpContributionRefund: jest.fn() }));
jest.mock("../../forms/formsOwner", () => ({
  GuestAnswersPanel: () => null, GuestFormRequestRow: () => null, RosterAnswersProbe: () => null,
  GuestAnswersChip: () => null, GuestAnswersCard: () => null,
}));
jest.mock("../../../hooks/useGuestRosterList", () => ({
  useGuestRoster: () => ({
    ...mockIdle,
    data: { rows: mockRows, summary: undefined, nextCursor: null, staleAfter: "", canBulkActions: false, canExport: false },
    isFetching: false, isRefetching: false, isRefetchError: false, isFetchNextPageError: false, isFetchingNextPage: false,
    hasNextPage: false, isStaleTruth: false, isOffline: false, refreshFromFirstPage: jest.fn(), loadMore: jest.fn(), fetchNextPage: jest.fn(),
  }),
}));
jest.mock("../../../services/guestRosterService", () => ({
  checkInRosterRow: (...args: unknown[]) => mockRosterIn(...args),
  undoRosterCheckIn: jest.fn(async () => undefined),
  createGuestRosterRequestId: jest.fn(), executeGuestRosterAction: jest.fn(),
  previewGuestRosterAction: jest.fn(), setGuestRosterRsvpApproval: jest.fn(),
}));
jest.mock("../../../hooks/useOfferingAccountInvites", () => ({ useOfferingAccountInvites: () => ({ data: undefined }) }));
jest.mock("../../../hooks/useEventFreeTickets", () => ({
  useEventFreeTickets: () => ({ data: undefined }), useEventGuestCapacity: () => ({ data: undefined }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../guests/AccountInviteSummaryCard", () => ({ AccountInviteSummaryCard: () => null }));
jest.mock("../../guests/AddCompGuestSheet", () => ({ AddCompGuestSheet: () => null }));
jest.mock("../../money/LazyOrderMoney", () => ({ LazyHostOrderMoney: mockProbe("Money") }));
jest.mock("../../door/DoorRefundSheet", () => ({ DoorRefundSheet: () => null }));
jest.mock("../../refunds/SourceRefundStatusChip", () => ({ SourceRefundStatusChip: () => null }));
jest.mock("../../../hooks/useEventOrders", () => ({
  eventOrdersKeys: { all: ["event-orders"] },
  useEventGuestList: () => ({ data: [mockOrder], status: "ready", isRefreshing: false, refetch: jest.fn() }),
  useEventGuestById: () => ({ data: mockOrder, status: "ready", isRefreshing: false, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useGuestRoster", () => ({
  guestRosterKeys: { all: ["guest-roster"] },
  useGuestRosterAccess: () => ({ isError: false, isPending: false, data: { enabled: false }, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/usePublicEvents", () => ({ usePublicEventById: () => ({ data: { occurrences: [] } }) }));
jest.mock("../../../store/guestStore", () => ({ useGuestStore: (pick: (s: unknown) => unknown) => pick({ entries: mockNone }) }));
jest.mock("../../../store/scanStore", () => ({ useScanStore: (pick: (s: unknown) => unknown) => pick({ entries: mockNone }) }));
jest.mock("../../../hooks/useEventDoorSales", () => ({ useEventDoorSales: () => ({ ...mockIdle, data: mockNone }) }));
jest.mock("../../../services/guestListService", () => ({
  ...(jest.requireActual("../../../services/guestListService") as object),
  admitTicket: (...args: unknown[]) => mockAdmit(...args),
}));
for (const name of ["Button", "Pill", "EmptyState", "Icon", "IconChrome", "Input", "ScreenHeader", "ConfirmDialog", "Toast", "GlassCard"]) {
  jest.doMock(`../../ui/${name}`, () => ({ [name]: mockProbe(name) }));
}
jest.doMock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) => (props.visible ? mockProbe("Sheet")(props as never) : null),
}));
jest.mock("../../../utils/deferAfterDismiss", () => ({ deferAfterDismiss: (run: () => void) => run() }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: mockProbe("ScrollView") }));

const { StyleSheet } = require("react-native");
const { runSignOutCleanups } = require("../../../utils/signOutCleanups");
const { STILL_MS } = require("../loyalty/LoyaltyCardButton");
const { DoorLoyalty } = require("../loyalty/DoorLoyalty");
const { default: RsvpScanner } = require("../../rsvp/RsvpAdmissionScanner.native");
const { RsvpGuestConsole } = require("../../rsvp/RsvpGuestConsole");
const { GuestRosterExperience } = require("../../guests/GuestRosterExperience");
const GuestPage = require("../../../../app/event/[id]/guests/[guestId]").default;

const cardOf = (name: string): any => {
  const answer = JSON.parse(JSON.stringify((examples as any).answers.loyalty_door_card));
  answer.door.name = name;
  answer.door.lines = [`Stamp for ${name}`];
  return answer;
};
const answers = (data: unknown) => Promise.resolve({ data, error: null });
const NOBODY = "person:00000000-0000-0000-0000-000000000000";
/** Loyalty is on: nobody's ref isn't here, and everyone else has a card named after their ref. */
const loyaltyOn = (_name: string, args: any) =>
  answers(args.p_ref === NOBODY ? { ok: false, code: "not_here", message: "Not here." } : cardOf(args.p_ref));
const loyaltyOff = () => answers({ ok: true, door: { state: "nothing", name: null, lines: [], programs: [], rewards: [], now: "" } });
const refs = (): string[] => mockRpc.mock.calls.filter(([name]) => name === "loyalty_door_card").map(([, args]) => args.p_ref);

let screen: Renderer | undefined;
let nth = 0;
beforeEach(() => {
  mockEventId = `ev-${(nth += 1)}`; // Whether loyalty is on is remembered for each event.
  for (const mock of [mockScan, mockByHand, mockRosterIn, mockAdmit]) mock.mockReset();
  mockRpc.mockReset().mockImplementation(loyaltyOn);
  mockBottom = 0;
  mockGuests = [rsvp("r1", "Ada O.", { checkedInAt: "2026-12-24T20:00:00Z" }), rsvp("r2", "Jo P.", {})];
  mockRows = [row("person:p1", "Ada O.", 1), row("person:p2", "Jo P.", 0)];
  mockOrder = order();
});
afterEach(async () => {
  await act(async () => screen?.unmount());
  screen = undefined;
});

const wait = async (ms = 0): Promise<void> => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await wait(2);
};
const words = (): string => {
  const read = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(read).join(""));
  return screen!.root.findAll((node) => node.type === "Text").map(read).join(" | ").replace(/\u00a0/g, " ");
};
const shows = async (part: string): Promise<void> => {
  for (let i = 0; i < 400 && !words().includes(part); i += 1) await wait(10);
  expect(words()).toContain(part);
};
const byId = (id: string): Found[] => screen!.root.findAll((node) => node.props.testID === id && typeof node.type === "string");
const byLabel = (label: string): Found[] =>
  screen!.root.findAll((node) => node.props.accessibilityLabel === label && typeof node.type === "string");
const press = async (node: Found | undefined): Promise<void> => {
  await act(async () => void node!.props.onPress());
  await settle();
};
const open = async (element: React.ReactElement): Promise<void> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    screen = TestRenderer.create(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  });
  await settle();
};
const defer = () => {
  let go: (value: unknown) => void = () => undefined;
  const promise = new Promise((done) => { go = done; });
  return { promise, go };
};

const plus = (id: string, name: string, over: object = {}) => ({
  id, name, checkedInAt: null, invitedByName: "Ada O.", claimed: false, checkInMethod: null, plusIndex: 1, ...over,
});
const rsvp = (id: string, name: string, over: object) => ({
  id, eventId: "e", userId: null, guestName: name, guestEmail: null, guestPhone: null, rsvpStatus: "going", approvalStatus: "approved",
  plusCount: 0, waitlistedAt: null, promotedAt: null, createdAt: "2026-12-01T00:00:00Z", displayName: name, username: null, avatarUrl: null,
  email: null, phone: null, source: "web", checkedInAt: null, checkedInBy: null, plusCheckedInCount: 0, plusCheckins: [], ...over,
});
const row = (rosterKey: string, displayName: string, checkedIn: number) => ({
  rosterKey, personId: rosterKey, displayName, avatarUrl: null, contactLabel: null, primaryStatus: "going", invitationStatus: "none",
  invitationLabel: null, attempts: [], party: { size: 1, activeTickets: 1, refundedTickets: 0, transferredTickets: 0, checkedIn },
  rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: ["o1"], bookedStarts: [], latestActivityAt: "2026-12-10T19:00:00Z",
  checkedIn: checkedIn > 0, canCheckIn: checkedIn === 0, canRemind: false, canRetry: false, canApprove: false, canDeny: false,
  isExportable: false, paymentMethods: [], eventDateIds: [],
});
const order = () => ({
  id: "o1", eventId: mockEventId, brandId: "b1", buyer: { name: "Ada O.", email: "ada@example.com", phone: "", marketingOptIn: false },
  lines: [{ ticketTypeId: "tt", ticketNameAtPurchase: "GA", unitPriceGbpAtPurchase: 0, isFreeAtPurchase: true, quantity: 2, refundedQuantity: 0, refundedAmountGbp: 0 }],
  ticketDays: [
    { ticketId: "tk1", ticketTypeId: "tt", eventDateIds: [], status: "used", usedAt: "2026-12-24T20:00:00Z" },
    { ticketId: "tk2", ticketTypeId: "tt", eventDateIds: [], status: "valid", usedAt: null },
  ],
  totalGbpAtPurchase: 0, currency: "USD", paymentMethod: "free", paidAt: "2026-12-01T10:00:00Z", status: "paid", refundedAmountGbp: 0,
  refunds: [], cancelledAt: null, source: "comp", compReason: null, partyLeadOrderId: null, partyLeadName: null, lastSeenEventUpdatedAt: "",
});

describe("the RSVP scanner", () => {
  const passed = (over: object = {}) => ({
    result: "success", entityType: "primary", entityId: "r1", attendeeDisplayName: "Ada O.", guestName: "Ada O.", invitedByName: null,
    doorAnswers: null, addOnsLine: null, ...over,
  });
  let code = 0;
  const scan = async (): Promise<void> => {
    code += 1;
    await act(async () => screen!.root.findAll((node) => node.type === "Camera")[0].props.onBarcodeScanned({ data: `code-${code}` }));
    await settle();
  };
  const next = async (): Promise<void> => {
    await press(byLabel("Dismiss scan result")[0]);
    await wait(300);
  };

  it.each([
    ["the person who RSVP'd", { entityType: "primary", entityId: "r1" }, "rsvp:r1"],
    ["someone they brought", { entityType: "guest", entityId: "g1" }, "guest:g1"],
    ["a pass already used", { result: "duplicate" }, "rsvp:r1"],
  ])("shows the card for %s", async (_who, over, ref) => {
    mockScan.mockResolvedValue(passed(over));
    await open(<RsvpScanner />);
    await scan();
    await shows(`Stamp for ${ref}`);
    expect(refs()).toEqual([ref]);
  });

  it("clears it the moment the next pass is scanned, and a refused pass asks for nothing", async () => {
    mockScan.mockResolvedValueOnce(passed());
    await open(<RsvpScanner />);
    await scan();
    await shows("Stamp for rsvp:r1");
    await next();
    const later = defer();
    mockScan.mockImplementationOnce(() => later.promise);
    await scan();
    expect(words()).not.toContain("Stamp for");
    expect(byId("door-loyalty-given")).toHaveLength(0);
    later.go(passed({ result: "not_eligible", entityId: "r9" }));
    await settle();
    expect(refs()).toEqual(["rsvp:r1"]);
  });

  it("lets everyone in while the card hangs, and copes with an answer that names nobody", async () => {
    mockRpc.mockImplementation(() => new Promise(() => undefined));
    mockScan.mockResolvedValueOnce(passed()).mockResolvedValueOnce(passed({ entityId: null }));
    await open(<RsvpScanner />);
    await scan();
    await next();
    await scan();
    expect(mockScan).toHaveBeenCalledTimes(2);
    await shows("checked in");
    expect(refs()).toEqual(["rsvp:r1"]);
  });
});

describe("the RSVP guest list", () => {
  it("opens a checked-in guest's card by name, and asks for it only then", async () => {
    await open(<RsvpGuestConsole eventId={mockEventId} />);
    expect(byId("door-loyalty-open")).toHaveLength(1);
    expect(refs()).toEqual([NOBODY]);
    await press(byLabel("Open Ada O.’s loyalty card")[0]);
    await shows("Stamp for rsvp:r1");
  });

  it("checking in someone they brought shows that person's card inside the sheet", async () => {
    mockGuests = [rsvp("r1", "Ada O.", { plusCount: 2, plusCheckins: [plus("g1", "Kofi M."), plus("g2", "Jo P.")] })];
    await open(<RsvpGuestConsole eventId={mockEventId} />);
    await press(screen!.root.findAll((node) => typeof node.type === "string" && typeof node.props.onPress === "function" && /^Ada O\./.test(node.props.accessibilityLabel ?? ""))[0]);
    mockByHand.mockResolvedValueOnce({ result: "success", checkedInAt: "2026-12-24T20:05:00Z" });
    await press(byId("rsvp-plus-checkin-g1")[0]);
    await shows("Stamp for guest:g1");
    const [sheet] = screen!.root.findAll((node) => node.type === "Sheet");
    expect((sheet as any).findAll((node: Found) => node.props.testID === "door-loyalty-reward").length).toBeGreaterThan(0);
    // The next one fails: the first guest's card doesn't come back beside it.
    mockByHand.mockRejectedValueOnce(new Error("offline"));
    await press(byId("rsvp-plus-checkin-g2")[0]);
    expect(words()).not.toContain("Stamp for");
    expect(byLabel("Open Kofi M.’s loyalty card")).toHaveLength(1);
  });
});

describe("the guest roster", () => {
  const roster = () => <GuestRosterExperience eventId={mockEventId} onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />;

  it("has the button on checked-in people only, and opens that person's card", async () => {
    await open(roster());
    expect(byId("door-loyalty-open")).toHaveLength(1);
    expect(refs()).toEqual([NOBODY]);
    await press(byLabel("Open Ada O.’s loyalty card")[0]);
    await shows("Stamp for person:p1");
  });

  it("a second check-in clears the first card at once, and an already checked-in answer shows theirs", async () => {
    await open(roster());
    await press(byLabel("Open Ada O.’s loyalty card")[0]);
    await shows("Stamp for person:p1");
    const later = defer();
    mockRosterIn.mockImplementationOnce(() => later.promise);
    await press(byId("roster-check-in-person:p2")[0]);
    expect(words()).not.toContain("Stamp for");
    later.go({ result: "duplicate", checkInId: null });
    await shows("Stamp for person:p2");
  });
});

describe("the guest page", () => {
  // FAILS ON REVERT: show the ticket's list price and what was paid with no discount between them.
  it("shows the order's own money lines, with what was paid when they can't be read", async () => {
    mockOrder = { ...order(), source: "online", paymentMethod: "card", totalGbpAtPurchase: 36 };
    await open(<GuestPage />);
    const [money, ...more] = screen!.root.findAll((node) => node.type === "Money");
    expect(more).toHaveLength(0);
    expect(money.props).toMatchObject({ kind: "ticket", id: (mockOrder as any).id });
    expect(money.props.version).toContain((mockOrder as any).status);
    const inside = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(inside).join(" "));
    expect(inside(money)).toContain("Paid");
  });

  it("opens the card of the ticket that's in, and a failed admit leaves nobody's card up", async () => {
    await open(<GuestPage />);
    expect(refs()).toEqual([NOBODY]);
    await press(byId("door-loyalty-open")[0]);
    await shows("Stamp for ticket:tk1");
    mockAdmit.mockRejectedValueOnce(new Error("offline"));
    await press(screen!.root.findAll((node) => node.type === "Button" && /^Admit/.test(node.props.label ?? ""))[0]);
    expect(mockAdmit).toHaveBeenCalledWith({ eventId: mockEventId, ticketId: "tk2" });
    expect(words()).not.toContain("Stamp for");
  });
});

describe("the button itself", () => {
  it.each<[string, () => unknown]>([
    ["loyalty is off", loyaltyOff],
    ["it isn't there yet", () => Promise.resolve({ data: null, error: { code: "PGRST202" } })],
    ["the question fails", () => Promise.reject(new Error("down"))],
    ["they may not give rewards", () => answers({ ok: false, code: "not_allowed", message: "x" })],
  ])("never shows when %s, and asks once for the whole list", async (_why, call) => {
    mockRpc.mockImplementation(call);
    mockRows = Array.from({ length: 12 }, (_, i) => row(`person:x${i}`, `Guest ${i}`, 1));
    await open(<GuestRosterExperience eventId={mockEventId} onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />);
    expect(byId("door-loyalty-open")).toHaveLength(0);
    expect(refs()).toEqual([NOBODY]);
  });

  it("asks nothing while nobody is in", async () => {
    mockRows = [row("person:p2", "Jo P.", 0)];
    await open(<GuestRosterExperience eventId={mockEventId} onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("says why when a card can't be shown", async () => {
    await open(<RsvpGuestConsole eventId={mockEventId} />);
    const { data: empty } = await loyaltyOff();
    mockRpc.mockImplementation((_name: string, args: any) => (args.p_ref === NOBODY ? loyaltyOn(_name, args) : answers(empty)));
    await press(byId("door-loyalty-open")[0]);
    await shows("They don’t have a loyalty card here yet.");
    await press(byId("door-loyalty-close")[0]);
    expect(byId("door-loyalty-none")).toHaveLength(0);
    mockRpc.mockImplementation(() => Promise.reject(new Error("down")));
    await press(byId("door-loyalty-open")[0]);
    await shows("Check your connection");
  });
});

const doors: [string, () => React.ReactElement][] = [
  ["the RSVP guest list", () => <RsvpGuestConsole eventId={mockEventId} />],
  ["the guest roster", () => <GuestRosterExperience eventId={mockEventId} onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />],
  ["the guest page", () => <GuestPage />],
];

describe.each(doors)("%s", (_name, element) => {
  it.each([0, 34, 48])("keeps the card's buttons clear of a bottom bar %s high", async (bar) => {
    mockBottom = bar;
    await open(element());
    await press(byId("door-loyalty-open")[0]);
    await shows("Stamp for");
    expect(StyleSheet.flatten(byId("door-loyalty-scroll")[0].props.contentContainerStyle).paddingBottom).toBe(16 + bar);
  });

  /** Boxes that hold nothing and still push the row taller. */
  const emptyBoxes = (): Found[] =>
    screen!.root.findAll(
      (node) => node.type === "View" && node.children.length === 0 && StyleSheet.flatten(node.props.style)?.marginTop > 0,
    );

  it.each<[string, () => unknown]>([
    ["off", loyaltyOff],
    ["not answered yet", () => new Promise(() => undefined)],
    ["not answering", () => Promise.reject(new Error("down"))],
  ])("adds nothing to a checked-in row while loyalty is %s", async (_why, call) => {
    mockRpc.mockImplementation(call);
    await open(element());
    expect(refs()).toEqual([NOBODY]);
    expect(byId("door-loyalty-open")).toHaveLength(0);
    expect(emptyBoxes()).toHaveLength(0);
  });

  it("a late yes waits until the list has been left alone, and the touch still reaches the list", async () => {
    const later = defer();
    mockRpc.mockImplementation(() => later.promise);
    await open(element());
    const watched = (): Found[] =>
      screen!.root.findAll((node) => node.type === "View" && node.props.onStartShouldSetResponderCapture !== undefined);
    expect(watched()).toHaveLength(0);
    await wait(1100);
    later.go(await loyaltyOn("", { p_ref: NOBODY }));
    await settle();
    expect(byId("door-loyalty-open")).toHaveLength(0);
    const [root] = watched();
    expect(root.props.onStartShouldSetResponderCapture()).toBe(false);
    await wait(STILL_MS - 400);
    expect(root.props.onMoveShouldSetResponderCapture()).toBe(false);
    await wait(600);
    expect(byId("door-loyalty-open")).toHaveLength(0);
    await wait(STILL_MS);
    expect(byId("door-loyalty-open")).toHaveLength(1);
  });
});

it("under the camera the card leaves the bottom bar to the scan log below it", async () => {
  mockBottom = 48;
  mockScan.mockResolvedValue({
    result: "success", entityType: "primary", entityId: "r1", attendeeDisplayName: "Ada O.", guestName: "Ada O.", invitedByName: null, doorAnswers: null, addOnsLine: null,
  });
  await open(<RsvpScanner />);
  await act(async () => screen!.root.findAll((node) => node.type === "Camera")[0].props.onBarcodeScanned({ data: "bar" }));
  await shows("Stamp for rsvp:r1");
  expect(StyleSheet.flatten(byId("door-loyalty-scroll")[0].props.contentContainerStyle).paddingBottom).toBe(16);
});

describe("the button, later on", () => {
  const setWatch = jest.fn();
  const button = (isIn = true) => <DoorLoyalty part="LoyaltyCardButton" eventId={mockEventId} guestName="Ada O." isIn={isIn} setWatch={setWatch} onPress={jest.fn()} />;

  it("asks again a minute after nobody answered, and not after a no", async () => {
    jest.useFakeTimers();
    try {
      const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
      mockRpc.mockImplementation(() => Promise.reject(new Error("down")));
      await act(async () => { screen = TestRenderer.create(button()); });
      await pass(59_000);
      expect(refs()).toHaveLength(1);
      mockRpc.mockImplementation(loyaltyOn);
      await pass(3_000);
      await pass(2_000);
      expect(refs()).toHaveLength(2);
      expect(byId("door-loyalty-open")).toHaveLength(1);
      await act(async () => screen!.unmount());
      mockEventId += "-off";
      mockRpc.mockReset().mockImplementation(loyaltyOff);
      await act(async () => { screen = TestRenderer.create(button()); });
      await pass(200_000);
      expect(refs()).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("a guest checked in while the list is open gets it once the list is still, so the row below doesn't move first", async () => {
    await open(button());
    await act(async () => screen!.unmount());
    await act(async () => { screen = TestRenderer.create(button(false)); });
    await wait(1100);
    await act(async () => void (screen as any).update(button(true)));
    await wait(STILL_MS - 500);
    expect(byId("door-loyalty-open")).toHaveLength(0);
    await wait(700);
    expect(byId("door-loyalty-open")).toHaveLength(1);
  });

  it("forgets at sign-out, and an answer for the last person is dropped", async () => {
    await open(button());
    expect(byId("door-loyalty-open")).toHaveLength(1);
    await act(async () => runSignOutCleanups());
    await settle();
    expect(byId("door-loyalty-open")).toHaveLength(0);
    await act(async () => screen!.unmount());
    const later = defer();
    mockRpc.mockImplementation(() => later.promise);
    await open(button());
    await act(async () => runSignOutCleanups());
    later.go(await loyaltyOn("", { p_ref: NOBODY }));
    await settle();
    expect(byId("door-loyalty-open")).toHaveLength(0);
  });

  it("goes once a card comes back empty because loyalty was switched off", async () => {
    await open(<RsvpGuestConsole eventId={mockEventId} />);
    mockRpc.mockImplementation(loyaltyOff);
    await press(byId("door-loyalty-open")[0]);
    await shows("They don’t have a loyalty card here yet.");
    await wait(STILL_MS + 200);
    expect(byId("door-loyalty-open")).toHaveLength(0);
  });
});
