// MINGLA-INVARIANT: I-5022-FLOOR-REFUSAL-IS-SEEN | issue #5022 | A refused seat or clear on the live floor is said where the person is looking: on its own table's open card, otherwise in a message over everything that names the table; never on another table's card, and never twice. One continued double tap never does two different things.
/**
 * The real live floor with the real hooks, driven by taps on a phone and on a
 * wide screen, against a server whose answers are held until let go.
 * FAILS ON REVERT: write a refusal on the page, hold every table while one is
 * sent, or let the button go before the floor has re-read and a second passed.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

type Answer = { data: unknown; error: unknown };
const mockHeld: { id: string; to: string; answer: (a: Answer) => void }[] = [];
let mockWidth = 390;
let mockPlan: Record<string, unknown> | null = null;
let mockReads = 0;
let mockAssign: Answer = { data: {}, error: null };
/** Each try at giving a table, and the booking version it was sent with. */
const mockGiven: { id: string; version: number }[] = [];
/** Not null: a try waits until the test calls it. */
let mockGiveWaits: (() => void) | null = null;
/** While set, each floor read waits in this list until the test lets it go. */
let mockWaiting: (() => void)[] | null = null;
/** What the phone calls once the sheet's own window has gone. */
let mockSheetGone: (() => void) | null = null;

jest.mock("react-native", () => ({
  ...(jest.requireActual("react-native") as Record<string, unknown>),
  useWindowDimensions: () => ({ width: mockWidth, height: 800, scale: 2, fontScale: 1 }),
}));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ retry: () => ({ maybeSingle: () => Promise.resolve({ data: { version: 1 }, error: null }) }), maybeSingle: () => Promise.resolve({ data: { version: 1 }, error: null }) }) }) }),
    rpc: (name: string, args: Record<string, string>) => {
      if (name === "biz_reservation_transition") {
        return new Promise((answer) => { mockHeld.push({ id: args.p_reservation_id!, to: args.p_to_status!, answer }); });
      }
      if (name === "issue_4490_assign_table") {
        mockGiven.push({ id: args.p_reservation_id!, version: Number(args.p_expected_version) });
        return mockGiveWaits === null ? Promise.resolve(mockAssign) : new Promise((done) => { mockGiveWaits = () => done(mockAssign); });
      }
      if (name === "issue_4490_suggest_tables") return Promise.resolve({ data: { bestFit: { tableIds: ["T9"], names: ["T9"], capacity: 4 } }, error: null });
      if (name !== "issue_4490_floor_plan") return Promise.resolve({ data: {}, error: null });
      mockReads += 1;
      if (mockWaiting !== null) {
        const waiting = mockWaiting;
        return new Promise((done) => { waiting.push(() => done({ data: mockPlan, error: null })); });
      }
      return Promise.resolve(mockPlan === null ? { data: null, error: { message: "Failed to fetch" } } : { data: mockPlan, error: null });
    },
  },
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));
jest.mock("../../../hooks/useBrandCurrency", () => ({ useBrandCurrency: () => "NGN" }));
jest.mock("../../../hooks/useVenueEditAccess", () => ({ useVenueEditAccess: () => ({ canManageTables: true }) }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: "ScrollView" }));
jest.mock("../../ui/Banner", () => ({ Banner: "Banner" }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/Pill", () => ({ Chip: "Chip" }));
jest.mock("../../ui/PickerSheetHead", () => ({ PickerSheetHead: "PickerSheetHead" }));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (p: { visible: boolean; onClose: () => void; onDismissed?: () => void; children?: React.ReactNode }) => {
    mockSheetGone = p.onDismissed ?? null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return p.visible ? (require("react") as typeof import("react")).createElement("OpenSheet", { onClose: p.onClose }, p.children) : null;
  },
}));
jest.mock("../features/floor/FloorMap", () => ({ FloorMap: "FloorMap", FloorLegend: "FloorLegend", groupLineFor: () => null }));

/* eslint-disable import/first */
import { VenueFloorLive } from "../features/floor/VenueFloorLive";
import { runSignOutCleanups } from "../../../utils/signOutCleanups";
import { resetToastStoreForTest, useToastStore } from "../../ui/toastStore";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; children: (Node | string)[]; findAll(p: (n: Node) => boolean): Node[] }
interface Tree { root: Node; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): Tree; act(cb: () => Promise<void> | void): Promise<void> };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const booking = (id: string, guestName: string, status = "confirmed"): Record<string, unknown> => ({
  reservationId: id, guestName, partySize: 2, reservedFor: "2026-12-31T18:00:00.000Z", status,
});
const table = (id: string, now: unknown): Record<string, unknown> => ({ id, name: id, capacity: 4, shape: "rect", planX: 10, planY: 10, now });
const plan = (a: unknown, b: unknown = booking("rB", "Bola Ade")): Record<string, unknown> => ({
  spaces: [{ id: "s1", name: "Main", tables: [table("T4", a), table("T5", b)] }],
});
const ADA = booking("rA", "Ada Obi");
const DONE: Answer = { data: {}, error: null };
const refused = (message: string): Answer => ({ data: null, error: { message } });

let tree: Tree | null = null;
let client: QueryClient;
/** Every message shown over the app, oldest first. */
const said = (): string[] => useToastStore.getState().toasts.map((toast) => toast.message);
const opened: string[] = [];
const wait = (ms: number): Promise<void> => TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** Less than a tenth of a second, so the end of a double tap still counts as one. */
const settle = async (work: () => void = () => undefined): Promise<void> => {
  await TestRenderer.act(async () => work());
  for (let i = 0; i < 6; i += 1) await wait(1);
};
const mount = async (width: number, first = plan(ADA)): Promise<void> => {
  mockWidth = width;
  mockPlan = first;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 0 } } });
  await settle(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <VenueFloorLive brandId="b1" venueId="v1" dayKey="2026-12-31" isToday={false} timeZone="Africa/Lagos" onOpenReservation={(id) => opened.push(id)} />
      </QueryClientProvider>,
    );
  });
};
beforeEach(() => { jest.useFakeTimers(); mockHeld.length = 0; mockReads = 0; mockWaiting = null; mockSheetGone = null; mockGiven.length = 0; mockGiveWaits = null; mockAssign = DONE; opened.length = 0; resetToastStoreForTest(); });
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  client.clear();
  jest.useRealTimers();
});

const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
const all = (type: string): Node[] => tree!.root.findAll((n) => n.type === type);
const byId = (id: string): Node | undefined => tree!.root.findAll((n) => typeof n.type === "string" && n.props.testID === id)[0];
const press = (id: string): Promise<void> => settle(() => {
  const at = byId(id)!;
  if (at.props.loading !== true && at.props.disabled !== true) (at.props.onPress as () => void)();
});
const card = (): string | null => { const at = byId("floor-live-card"); return at === undefined ? null : textOf(at); };
const open = (id: string): Promise<void> => settle(() => (all("FloorMap")[0]!.props.onSelect as (t: string) => void)(id));
const close = (): Promise<void> => settle(() => (all("OpenSheet")[0]!.props.onClose as () => void)());
const answer = (id: string, a: Answer): Promise<void> => settle(() => {
  mockHeld.splice(mockHeld.findIndex((h) => h.id === id), 1)[0]!.answer(a);
});
/** Every red line on the floor itself. */
const alerts = (): string[] => tree!.root.findAll((n) => n.type === "Text" && n.props.accessibilityRole === "alert").map(textOf);

const PHONE = 390;
const TRY_AGAIN = "We couldn't update this booking. Try again.";
const MOVED = "That booking has already moved on. Close it and open it again.";

describe.each([["a phone", PHONE], ["a wide screen", 1280]])("#5022 a refused change on the floor, on %s", (_name, width) => {
  test.each([
    ["Seat them", "floor-live-seat", "confirmed"],
    ["Clear table", "floor-live-clear", "seated"],
  ])("%s: said once, on the card, right above the button", async (_what, id, status) => {
    await mount(width, plan(booking("rA", "Ada Obi", status)));
    await open("T4");
    await press(id);
    await answer("rA", refused("something_else"));
    expect(alerts()).toEqual([TRY_AGAIN]);
    const inside = byId("floor-live-card")!.children as Node[];
    const at = inside.findIndex((n) => n.props.testID === id);
    expect(textOf(inside[at - 1]!)).toBe(TRY_AGAIN);
    expect(said()).toEqual([]);
    // It works again, and the words go once it is tried again.
    await wait(1000);
    await press(id);
    expect(mockHeld).toHaveLength(1);
    expect(alerts()).toEqual([]);
  });

  test("the floor re-reads after a refusal, and the words stay when the booking has left the table", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    const before = mockReads;
    mockPlan = plan(null);
    await answer("rA", refused("illegal_transition_cancelled_by_guest_to_seated"));
    expect(mockReads).toBeGreaterThan(before);
    expect(card()).toContain("Free");
    expect(card()).toContain(MOVED);
    expect(alerts()).toEqual([MOVED]);
  });

  test("another table open: its card stays clean, its button works, and the message names the refused one", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await open("T5");
    expect(byId("floor-live-seat")!.props.loading).toBe(false);
    await press("floor-live-seat");
    expect(mockHeld.map((h) => h.id)).toEqual(["rA", "rB"]);
    await answer("rA", refused("x"));
    expect(card()).not.toContain(TRY_AGAIN);
    expect(alerts()).toEqual([]);
    expect(said()).toEqual([`T4: ${TRY_AGAIN}`]);
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await answer("rB", refused("x"));
    expect(alerts()).toEqual([TRY_AGAIN]);
    expect(said()).toHaveLength(1);
  });

  test("opening another table clears old words", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    await answer("rA", refused("x"));
    await open("T5");
    expect(alerts()).toEqual([]);
  });

  test("two taps in the same moment send one change", async () => {
    await mount(width);
    await open("T4");
    const tap = byId("floor-live-seat")!.props.onPress as () => void;
    await settle(() => { tap(); tap(); });
    expect(mockHeld).toHaveLength(1);
    await answer("rA", DONE);
    expect(alerts()).toEqual([]);
    expect(textOf(byId("floor-live-notice")!)).toBe("Ada Obi seated");
  });

  test("the re-read fails as well: the words are still there", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    mockPlan = null;
    await answer("rA", refused("Failed to fetch"));
    expect(byId("floor-live-error")).toBeDefined();
    expect(said()).toEqual([`T4: ${TRY_AGAIN}`]);
  });

  test("after a yes, the button is held until the floor has re-read and a second has passed", async () => {
    await mount(width);
    await open("T4");
    mockWaiting = [];
    await press("floor-live-seat");
    await answer("rA", DONE);
    await wait(5000);
    // The floor still says confirmed: a second tap would be refused.
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await press("floor-live-seat");
    mockPlan = plan(booking("rA", "Ada Obi", "seated"));
    await settle(() => mockWaiting!.forEach((go) => go()));
    // "Clear table" is now where "Seat them" was.
    expect(byId("floor-live-clear")!.props.loading).toBe(true);
    await wait(400);
    await press("floor-live-clear");
    expect(mockHeld).toEqual([]);
    await wait(600);
    expect(byId("floor-live-clear")!.props.loading).toBe(false);
    await press("floor-live-clear");
    expect(mockHeld.map((h) => h.to)).toEqual(["completed"]);
  });

  test("a re-read that fails lets the button go too", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    mockPlan = null;
    await answer("rA", DONE);
    mockPlan = plan(booking("rA", "Ada Obi", "seated"));
    await settle(() => (all("Button").find((n) => n.props.label === "Try again")!.props.onPress as () => void)());
    await wait(1000);
    expect(byId("floor-live-clear")!.props.loading).toBe(false);
  });

  test("a re-read that never answers holds the button about ten seconds, not for good", async () => {
    await mount(width);
    await open("T4");
    mockWaiting = [];
    await press("floor-live-seat");
    await answer("rA", DONE);
    await wait(9000);
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await wait(2100);
    expect(byId("floor-live-seat")!.props.loading).toBe(false);
  });

  test("the floor was left with the card open: the refusal is said over everything", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-seat");
    await TestRenderer.act(() => tree!.unmount());
    await answer("rA", refused("x"));
    expect(said()).toEqual([`T4: ${TRY_AGAIN}`]);
  });

  test("the floor was left while a guest was given a table: that refusal is said too", async () => {
    mockAssign = { data: null, error: { message: "table_taken" } };
    await mount(width);
    await open("T4");
    await press("floor-live-move");
    await TestRenderer.act(async () => {
      (byId("floor-live-best-fit")!.props.onPress as () => void)();
      tree!.unmount();
    });
    await settle();
    expect(said()).toEqual(["That table is taken at that time. Pick another."]);
  });

  test("after signing out, nothing said before is left and a late answer says nothing", async () => {
    await mount(width);
    for (const id of ["T4", "T5"]) {
      await open(id);
      await press("floor-live-seat");
    }
    await answer("rA", refused("x"));
    expect(said()).toHaveLength(1);
    await TestRenderer.act(() => { tree!.unmount(); runSignOutCleanups(); });
    expect(said()).toEqual([]);
    await answer("rB", refused("x"));
    expect(said()).toEqual([]);
  });

  test("a table cleared for the next booking: the same double tap doesn't seat that one", async () => {
    await mount(width, plan(booking("rA", "Ada Obi", "seated")));
    await open("T4");
    await press("floor-live-clear");
    mockPlan = plan(booking("rC", "Chi Eze"));
    await answer("rA", DONE);
    expect(card()).toContain("Chi Eze");
    await press("floor-live-seat");
    expect(mockHeld).toEqual([]);
    await wait(1000);
    await press("floor-live-seat");
    expect(mockHeld.map((h) => h.id)).toEqual(["rC"]);
  });

  test("a refused Give is tried again with what the re-read floor says", async () => {
    const waitingFor = (version: number): Record<string, unknown> => ({ ...plan(ADA), unassigned: [{ ...booking("rU", "Uma"), version }] });
    await mount(width, waitingFor(1));
    await settle(() => (all("Banner")[0]!.props.action as { onPress: () => void }).onPress());
    mockAssign = refused("stale_write");
    mockPlan = waitingFor(2);
    await press("floor-live-best-fit");
    mockAssign = DONE;
    await press("floor-live-best-fit");
    expect(mockGiven).toEqual([{ id: "rU", version: 1 }, { id: "rU", version: 2 }]);
  });

  test("a Move that lands after it was cancelled leaves the next choice alone", async () => {
    await mount(width);
    await open("T4");
    await press("floor-live-move");
    mockGiveWaits = () => undefined;
    await press("floor-live-best-fit");
    await press("floor-live-seat-cancel");
    await open("T5");
    await press("floor-live-move");
    await settle(() => mockGiveWaits!());
    expect(textOf(byId("floor-live-notice")!)).toContain("Ada Obi is on");
    expect(tree!.root.findAll((n) => n.type === "Text").map(textOf)).toContain("Move Bola Ade · party of 2");
  });

  test("a refused table for a guest, and one that doesn't fit, are said over everything", async () => {
    mockAssign = { data: null, error: { message: "table_taken" } };
    await mount(width);
    await open("T4");
    await press("floor-live-move");
    await open("T5");
    expect(said()).toEqual(["That table doesn't fit this party or is taken then. Pick an outlined one."]);
    await press("floor-live-best-fit");
    expect(said()[1]).toBe("That table is taken at that time. Pick another.");
    expect(alerts()).toEqual([]);
  });
});

test("#5022 two tables changed together: the first stays held when the second's re-read takes over", async () => {
  await mount(1280);
  await open("T4");
  await press("floor-live-seat");
  await open("T5");
  await press("floor-live-seat");
  mockWaiting = [];
  await answer("rA", DONE);
  await answer("rB", DONE);
  await wait(3000);
  await open("T4");
  expect(byId("floor-live-seat")!.props.loading).toBe(true);
  mockPlan = plan(booking("rA", "Ada Obi", "seated"), booking("rB", "Bola Ade", "seated"));
  await settle(() => mockWaiting!.forEach((go) => go()));
  await wait(1000);
  expect(byId("floor-live-clear")!.props.loading).toBe(false);
});

test("#5022 wide: a booking opens at once, beside the card", async () => {
  await mount(1280);
  await open("T4");
  await press("floor-live-open");
  expect(opened).toEqual(["rA"]);
  expect(card()).not.toBeNull();
});

describe("#5022 a phone's table sheet", () => {
  // iOS drops a window presented while another is still up, and the screen is dead.
  test("a booking opens only once the table's sheet has gone", async () => {
    const at = booking("rA", "Ada Obi");
    const both = { spaces: [{ id: "s1", name: "Main", tables: [{ ...table("T4", at), next: booking("rN", "Nia") }] }] };
    for (const [button, id] of [["floor-live-open", "rA"], ["floor-live-open-next", "rN"]] as const) {
      await mount(PHONE, both);
      await open("T4");
      await press(button);
      expect(all("OpenSheet").length).toBe(0);
      expect(opened).toEqual([]);
      await settle(() => mockSheetGone?.());
      expect(opened).toEqual([id]);
      opened.length = 0;
      await TestRenderer.act(() => tree!.unmount());
    }
  });

  test("the sheet closed without that opens nothing", async () => {
    await mount(PHONE);
    await open("T4");
    await close();
    await settle(() => mockSheetGone?.());
    expect(opened).toEqual([]);
  });

  test("closed before the answer: said over everything, with the table's name, and not again on the card", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await close();
    await answer("rA", refused("x"));
    expect(said()).toEqual([`T4: ${TRY_AGAIN}`]);
    await open("T4");
    expect(alerts()).toEqual([]);
  });

  test("closed after it was read: the words are gone when it is opened again", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await answer("rA", refused("x"));
    await close();
    await open("T4");
    expect(alerts()).toEqual([]);
    expect(said()).toEqual([]);
  });

  test("closed and opened again before the answer: the card says it", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await close();
    await open("T4");
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await answer("rA", refused("x"));
    expect(alerts()).toEqual([TRY_AGAIN]);
    expect(said()).toEqual([]);
  });
});

test("#5022 wide: a refusal is not said about another day's booking, before or after the answer", async () => {
  const other = plan(booking("rZ", "Zed"));
  await mount(1280);
  await open("T4");
  await press("floor-live-seat");
  mockPlan = other;
  await press("floor-live-next-day");
  await answer("rA", refused("x"));
  expect(alerts()).toEqual([]);
  expect(said()).toEqual([`T4: ${TRY_AGAIN}`]);
  await wait(1000);
  await press("floor-live-seat");
  await answer("rZ", refused("x"));
  expect(alerts()).toEqual([TRY_AGAIN]);
  await press("floor-live-prev-day");
  expect(alerts()).toEqual([]);
});
