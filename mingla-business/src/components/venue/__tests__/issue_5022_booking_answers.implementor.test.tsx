// MINGLA-INVARIANT: I-5022-BOOKING-ANSWER-ITS-OWN-SHEET | issue #5022 | The answer to a change on one booking only ever changes that booking's open sheet. Once it is closed or another is open, nothing opens, closes or changes, and a failure is still told, naming the guest.
/**
 * The real reservations screen, its real sheet and the real hook, driven by taps
 * against a server whose answers are held until the test lets them go.
 * FAILS ON REVERT: act on an answer without asking which booking is open, hold
 * every booking while one is sent, or leave a refused change without words.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import React from "react";

type Answer = { data: unknown; error: unknown };
type Held = { id: string; to: string; answer: (a: Answer) => void };
const mockHeld: Held[] = [];
let mockRows: Record<string, unknown>[] = [];
/** While set, the list's re-read waits, as it does on a slow connection. */
let mockListWaits = false;
const mockHold = (id: string, to: string): Promise<Answer> =>
  new Promise((answer) => { mockHeld.push({ id, to, answer }); });

jest.mock("../../../services/supabase", () => {
  const query: Record<string, unknown> = {};
  for (const step of ["select", "eq", "order"]) query[step] = () => query;
  query.returns = () => (mockListWaits ? new Promise(() => undefined) : Promise.resolve({ data: mockRows, error: null }));
  const channel: Record<string, unknown> = {};
  channel.on = () => channel;
  channel.subscribe = () => channel;
  return {
    supabase: {
      from: () => query,
      channel: () => channel,
      removeChannel: async () => undefined,
      rpc: (name: string, args: Record<string, string>) =>
        name === "biz_reservation_transition"
          ? mockHold(args.p_reservation_id!, args.p_to_status!)
          : Promise.resolve({ data: [], error: null }),
      functions: {
        invoke: (_name: string, options: { body: { reservationId: string } }) => mockHold(options.body.reservationId, "paid cancel"),
      },
    },
  };
});
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: 60 }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: true }) }));
jest.mock("../../../hooks/useVenueTables", () => ({ useVenueTables: () => ({ data: [], isLoading: false, isError: false }) }));
jest.mock("../../../hooks/useVenueAvailability", () => ({
  useVenueAvailabilityConfig: () => ({ data: { ianaTimezone: "Africa/Lagos" }, isLoading: false, isError: false }),
}));
jest.mock("../host/venueHostOwner", () => ({
  loadVenueHostScreens: async () => ({
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    VenueFloorLive: (p: Record<string, unknown>) => (require("react") as typeof import("react")).createElement("FloorProbe", p),
  }),
}));
jest.mock("../../money/LazyOrderMoney", () => ({ LazyHostOrderMoney: (): null => null }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: (p: { children?: React.ReactNode }) => p.children ?? null }));
let mockSwipe: ((event: object) => void)[] = [];
jest.mock("react-native-gesture-handler", () => {
  const pan: Record<string, unknown> = {};
  for (const key of ["onUpdate", "onEnd"]) pan[key] = (run: (event: object) => void) => { mockSwipe.push(run); return pan; };
  for (const key of ["activeOffsetY", "failOffsetX"]) pan[key] = () => pan;
  return { Gesture: { Pan: () => pan }, GestureHandlerRootView: "View" };
});
jest.mock("react-native-reanimated", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const react = require("react") as typeof import("react");
  return {
    __esModule: true,
    default: { View: "AnimatedView" },
    Easing: { out: () => 0, cubic: 0 },
    cancelAnimation: () => undefined,
    runOnJS: (run: unknown) => run,
    useAnimatedStyle: (style: () => object) => style(),
    useReducedMotion: () => true,
    useSharedValue: (value: number) => react.useRef({ value }).current,
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
  };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
jest.mock("../../ui/WebSafeGestureDetector", () => ({ WebSafeGestureDetector: (p: { children: React.ReactNode }) => p.children }));
jest.mock("../../ui/Material", () => ({ Material: (p: { children: React.ReactNode }) => p.children }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return { ...actual, Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default } };
});
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (p: { visible: boolean; onClose: () => void; children?: React.ReactNode; footer?: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return p.visible ? react.createElement("OpenSheet", { onClose: p.onClose }, p.children, p.footer) : null;
  },
}));
jest.mock("../ReservationCalendarToolbar", () => ({ ReservationCalendarToolbar: (): null => null }));
jest.mock("../ReservationCreateSheet", () => ({ ReservationCreateSheet: (): null => null }));

/* eslint-disable import/first */
import { lateRefusalMessage, transitionErrorMessage } from "../reservationPaidCancelNote";
import { VenueReservationsModule } from "../VenueReservationsModule";
import { ToastHost } from "../../ui/ToastHost";
import { resetToastStoreForTest, useToastStore } from "../../ui/toastStore";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; children: (Node | string)[]; findAll(p: (n: Node) => boolean): Node[] }
interface Tree { root: Node; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): Tree; act(cb: () => Promise<void> | void): Promise<void> };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GUEST: Record<string, string> = { A: "Ada Obi", B: "Bola Ade" };
const row = (id: string, change: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, brand_id: "b1", venue_id: "v1", place_pool_id: null, table_id: null, joined_table_ids: [],
  reserved_for: new Date().toISOString(), party_size: 2, status: "confirmed", source: "mingla", created_via: "consumer",
  guest_name: GUEST[id] ?? null, guest_phone_e164: null, guest_email: null, consumer_user_id: null, occasion: null, guest_notes: null,
  tags: [], fee_cents: null, fee_currency: null, payment_status: "none", created_at: "2026-08-01T00:00:00.000Z", ...change,
});
const PAID = { payment_status: "paid", fee_cents: 500000, fee_currency: "NGN" };
const REFUNDED: Answer = {
  data: { refund: {
    refund_id: "r1", source_type: "venue_reservation", subject_id: "A", refund_kind: "venue_staff_cancel", buyer_state: "queued",
    fee_state: "queued", financial_state: "pending", amount_cents: 500000, currency: "NGN", requested_at: "2026-12-31T10:00:00.000Z",
    updated_at: "2026-12-31T10:00:00.000Z", processed_at: null, ops_status: "none", can_retry: false,
  } },
  error: null,
};
const DONE: Answer = { data: {}, error: null };
const refused = (message: string, code = "P0001"): Answer => ({ data: null, error: { message, code, details: null, hint: null } });
const paidRefused = (code: string): Answer => ({ data: null, error: { name: "FunctionsHttpError", context: { json: async () => ({ error: code }) } } });

let tree: Tree | null = null;
let client: QueryClient;
/** Do it, then let what it set off run. React draws only as each act ends. */
const settle = async (work: () => void = () => undefined): Promise<void> => {
  await TestRenderer.act(async () => work());
  for (let i = 0; i < 6; i += 1) {
    await TestRenderer.act(async () => { await new Promise<void>((next) => { setTimeout(next, 0); }); });
  }
};
const mount = async (rows: Record<string, unknown>[]): Promise<void> => {
  mockRows = rows;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 0 } } });
  await settle(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}><VenueReservationsModule brandId="b1" venueId="v1" floorPlanOn /><ToastHost layer="root" /></QueryClientProvider>,
    );
  });
};
beforeEach(() => { resetToastStoreForTest(); mockSwipe = []; mockHeld.length = 0; mockListWaits = false; });
afterEach(async () => {
  onlineManager.setOnline(true);
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  client.clear();
});

const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
const node = (id: string): Node | undefined => tree!.root.findAll((n) => n.type === "Pressable" && n.props.testID === id)[0];
const sheets = (): Node[] => tree!.root.findAll((n) => n.type === "OpenSheet");
/** Everything written on the open sheet, or null when none is open. */
const sheet = (): string | null => (sheets().length === 0 ? null : textOf(sheets()[0]!));
const open = (id: string): Promise<void> => settle(() => (node(`reservation-week-entry-${id}`)!.props.onPress as () => void)());
const close = (): Promise<void> => settle(() => (sheets()[0]!.props.onClose as () => void)());
const button = (action: string): Node | undefined => node(`reservation-action-${action}`);
const tap = (action: string): Promise<void> => settle(() => {
  const found = button(action)!;
  if (found.props.disabled !== true) (found.props.onPress as () => void)();
});
const cancel = async (): Promise<void> => { await tap("cancel"); await tap("cancel"); };
const answer = (id: string, a: Answer): Promise<void> => settle(() => {
  const at = mockHeld.findIndex((h) => h.id === id);
  mockHeld.splice(at, 1)[0]!.answer(a);
});
/** Every message shown over the app, oldest first. */
const toasts = (): string[] => useToastStore.getState().toasts.map((toast) => toast.message);
const dismiss = (): void => useToastStore.getState().toasts.at(-1)!.onDismiss();

const MOVED = "That booking has already moved on. Close it and open it again.";
const TRY_AGAIN = "We couldn't update this booking. Try again.";

describe("#5022 the open booking's own answer", () => {
  test("a paid cancel stays open and shows the refund; any other change closes the sheet", async () => {
    await mount([row("A", PAID), row("B")]);
    await open("A");
    await cancel();
    await answer("A", REFUNDED);
    expect(sheet()).toContain("Status: Canceled");
    expect(sheet()).not.toContain("No refund has been requested");
    expect(button("cancel")).toBeUndefined();
    await close();
    await open("B");
    await tap("seat");
    await answer("B", DONE);
    expect(sheet()).toBeNull();
    expect(toasts()).toEqual([]);
  });
});

describe("#5022 an answer that comes back late", () => {
  test("A closed: a paid cancel doesn't open it again", async () => {
    await mount([row("A", PAID)]);
    await open("A");
    await cancel();
    await close();
    await answer("A", REFUNDED);
    expect(sheet()).toBeNull();
    expect(toasts()).toEqual([]);
  });

  test.each([
    ["a paid cancel", PAID, REFUNDED],
    ["a free cancel", {}, DONE],
  ])("B open: %s of A leaves B's sheet as it was", async (_what, money, reply) => {
    await mount([row("A", money), row("B")]);
    await open("A");
    await cancel();
    await close();
    await open("B");
    await tap("cancel");
    const before = sheet();
    expect(before).toContain("Tap again to confirm");
    await answer("A", reply);
    expect(sheet()).toBe(before);
    expect(sheet()).toContain("Bola Ade");
  });

  test.each([
    ["a paid cancel", PAID, paidRefused("payout_in_flight")],
    ["a free cancel", {}, refused("reservation_deposit_used")],
  ])("B open: %s of A that fails says so by name, and not on B", async (_what, money, reply) => {
    await mount([row("A", money), row("B")]);
    await open("A");
    await cancel();
    await close();
    await open("B");
    const before = sheet();
    await answer("A", reply);
    expect(sheet()).toBe(before);
    expect(toasts()).toEqual(["Ada Obi's booking may not have changed."]);
  });

  test("the change was made but its answer was lost: it only says it may not have changed", async () => {
    await mount([row("A")]);
    await open("A");
    await cancel();
    await close();
    mockRows = [row("A", { status: "cancelled_by_venue" })];
    await answer("A", refused("TypeError: Network request failed", ""));
    expect(node("reservation-week-entry-A")).toBeUndefined();
    expect(toasts()).toEqual(["Ada Obi's booking may not have changed."]);
  });

  test.each([
    ["any length: named in full", "Oluwaseun Adebayo-Williams", true],
    ["spaces around: trimmed", " Ada Obi ", true],
    ["blank: by its time", "  ", false],
    ["none: by its time", null, false],
  ])("a guest name of %s", async (_what, name, named) => {
    const booked = row("A", { guest_name: name });
    await mount([booked]);
    await open("A");
    await tap("seat");
    await close();
    await answer("A", refused("x"));
    const at = new Date(booked.reserved_for as string);
    const part = (options: Intl.DateTimeFormatOptions): string =>
      new Intl.DateTimeFormat(undefined, { timeZone: "Africa/Lagos", ...options }).format(at);
    const when = `${part({ month: "short", day: "numeric" })}, ${part({ hour: "numeric", minute: "2-digit" })}`;
    const whose = named ? `${name!.trim()}'s` : `The ${when}`;
    expect(toasts()).toEqual([`${whose} booking may not have changed.`]);
    expect(toasts()[0]).not.toMatch(/\.\.\.|…/);
  });

  test("one of two messages swiped away: the other sits where it should, not shifted up", async () => {
    await mount([row("A"), row("B")]);
    for (const id of ["A", "B"]) {
      await open(id);
      await tap("seat");
      await close();
    }
    await answer("A", refused("x"));
    await answer("B", refused("x"));
    const [drag, letGo] = mockSwipe.slice(-2) as [(e: object) => void, (e: object) => void];
    await settle(() => { drag({ translationY: -100 }); letGo({ translationY: -100, velocityY: 0 }); });
    const left = tree!.root.findAll((n) => n.type === "AnimatedView");
    expect(left).toHaveLength(1);
    const style = Object.assign({}, ...(left[0]!.props.style as object[])) as { transform: { translateY: number }[] };
    expect(style.transform[0]!.translateY).toBeCloseTo(0);
  });

  test("Reservations left with the sheet still open: a failure is said, naming the guest", async () => {
    await mount([row("A")]);
    await open("A");
    await tap("seat");
    await TestRenderer.act(() => tree!.unmount());
    await answer("A", refused("x"));
    expect(toasts()).toEqual([lateRefusalMessage("Ada Obi", "")]);
  });

  test("every sheet closed: two failures are both told, and dismissed one by one", async () => {
    await mount([row("A"), row("B")]);
    for (const id of ["A", "B"]) {
      await open(id);
      await tap("seat");
      await close();
    }
    await answer("A", refused("x"));
    await answer("B", refused("x"));
    expect(sheet()).toBeNull();
    expect(toasts()).toEqual([lateRefusalMessage("Ada Obi", ""), lateRefusalMessage("Bola Ade", "")]);
    dismiss();
    expect(toasts()).toEqual([lateRefusalMessage("Ada Obi", "")]);
    dismiss();
    expect(toasts()).toEqual([]);
  });

  test.each([
    ["a paid cancel", PAID, REFUNDED],
    ["a free cancel", {}, DONE],
  ])("A closed and opened again: held while %s is on its way, then shown cancelled", async (_what, money, reply) => {
    await mount([row("A", money)]);
    await open("A");
    await cancel();
    await close();
    await open("A");
    await cancel();
    expect(button("cancel")!.props.disabled).toBe(true);
    expect(mockHeld).toHaveLength(1);
    await answer("A", reply);
    expect(sheet()).toContain("Status: Canceled");
    expect(button("cancel")).toBeUndefined();
  });

  test("A closed and opened again: a refusal is said in the sheet", async () => {
    await mount([row("A")]);
    await open("A");
    await tap("seat");
    await close();
    await open("A");
    await answer("A", refused("illegal_transition_completed_to_seated", "23514"));
    expect(sheet()).toContain(MOVED);
    expect(toasts()).toEqual([]);
  });

  test("A looked for after the answer but before the list re-reads: the list already has it cancelled", async () => {
    await mount([row("A", PAID)]);
    await open("A");
    await cancel();
    await close();
    mockListWaits = true;
    await answer("A", REFUNDED);
    // Cancelled, so it has already left the active list.
    expect(node("reservation-week-entry-A")).toBeUndefined();
    const cached = client.getQueryData<{ status: string; refund: unknown }[]>(["venueReservations", "b1", "v1"])!;
    expect(cached[0]).toMatchObject({ status: "cancelled_by_venue", refund: { refundId: "r1" } });
  });
});

test("#5022 the live floor opens a booking from the list, and says so when it isn't loaded yet", async () => {
  await mount([row("A")]);
  await settle(() => (tree!.root.findAll((n) => n.props.showFloor === true)[0]!.props.onChange as (v: string) => void)("floor"));
  const from = (id: string): Promise<void> => settle(() =>
    (tree!.root.findAll((n) => n.type === "FloorProbe")[0]!.props.onOpenReservation as (id: string) => void)(id));
  mockRows = [row("A"), row("B")];
  await from("B");
  expect(sheet()).toBeNull();
  expect(toasts()).toEqual(["That booking isn't loaded yet. Try again in a moment."]);
  await from("B");
  expect(sheet()).toContain("Bola Ade");
});

describe("#5022 one booking's change never holds another", () => {
  test("B can be changed while A is on its way, and both answers count", async () => {
    await mount([row("A"), row("B")]);
    await open("A");
    await tap("seat");
    expect(button("seat")!.props.disabled).toBe(true);
    await close();
    await open("B");
    expect(button("seat")!.props.disabled).toBe(false);
    await tap("seat");
    expect(mockHeld.map((h) => h.id)).toEqual(["A", "B"]);
    await answer("A", refused("x"));
    expect(toasts()).toEqual([lateRefusalMessage("Ada Obi", "")]);
    expect(button("seat")!.props.disabled).toBe(true);
    await answer("B", DONE);
    expect(sheet()).toBeNull();
  });

  test("two taps in the same moment send one change", async () => {
    await mount([row("A")]);
    await open("A");
    const press = button("seat")!.props.onPress as () => void;
    await settle(() => { press(); press(); });
    expect(mockHeld).toHaveLength(1);
  });
});

describe("#5022 a refused change always says something", () => {
  const DENIED = "You don't have access to change bookings here. Ask a manager or owner.";
  const CASES: [string, Answer, string][] = [
    ["already moved on", refused("illegal_transition_cancelled_by_guest_to_seated", "23514"), MOVED],
    ["not allowed", refused("not_authorized", "42501"), DENIED],
    ["gone", refused("reservation_not_found", "P0002"), "This booking isn't here any more."],
    ["deposit used", refused("reservation_deposit_used"), "This deposit was used on the bill at the venue."],
    ["another venue's table", refused("table_brand_mismatch: table t does not belong to venue v", "23514"), TRY_AGAIN],
    ["unknown", refused("something_else"), TRY_AGAIN],
    ["no connection", refused("TypeError: Network request failed", ""), TRY_AGAIN],
  ];
  test.each(CASES)("%s", async (_what, reply, words) => {
    await mount([row("A")]);
    await open("A");
    await tap("seat");
    await answer("A", reply);
    expect(sheet()).toContain(words);
    expect(button("seat")!.props.disabled).toBe(false);
    // The buttons work again, and the words go once it is tried again.
    await tap("seat");
    expect(sheet()).not.toContain(words);
  });

  test("a seated paid cancel that is refused says so too", async () => {
    await mount([row("A", { ...PAID, status: "seated" })]);
    await open("A");
    await cancel();
    await answer("A", refused("illegal_transition_completed_to_cancelled_by_venue", "23514"));
    expect(sheet()).toContain(MOVED);
  });

  test("after a refusal, opening it again shows where it is now", async () => {
    await mount([row("A")]);
    await open("A");
    await tap("seat");
    mockRows = [row("A", { status: "completed" })];
    await answer("A", refused("illegal_transition_completed_to_seated", "23514"));
    const cached = client.getQueryData<{ status: string }[]>(["venueReservations", "b1", "v1"])!;
    expect(cached[0]!.status).toBe("completed");
  });

  test("offline, the change is sent and refused now, not kept for later", async () => {
    await mount([row("A")]);
    onlineManager.setOnline(false);
    await open("A");
    await tap("seat");
    expect(mockHeld).toHaveLength(1);
    await answer("A", refused("TypeError: Failed to fetch", ""));
    expect(sheet()).toContain(TRY_AGAIN);
  });

  test("a cancel the server finds is a paid one keeps its own reason, and no code is ever shown", () => {
    expect(transitionErrorMessage({ message: "payout_in_flight" })).toMatch(/payout is being sent/);
    expect(transitionErrorMessage({ message: "already_refunded" })).toBe("This guest has already been refunded.");
    expect(transitionErrorMessage({ message: "cancel_not_allowed" })).toBe(MOVED);
    for (const error of [null, undefined, "x", {}, new Error("boom"), { message: "illegal_transition_a_to_b" }, { message: "paid_venue_cancel_requires_refund" }]) {
      expect(transitionErrorMessage(error)).not.toMatch(/_|boom|undefined/);
    }
  });
});
