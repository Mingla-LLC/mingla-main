// MINGLA-INVARIANT: I-5022-FLOOR-REFUSAL-IS-SEEN | issue #5022 | A refused seat or clear on the live floor is said where the person is looking: on its own table's open card, otherwise on the page with the table's name; never on another table's card, and never twice.
/**
 * The real live floor with the real hooks, driven by taps on a phone and on a
 * wide screen, against a server whose answers are held until let go.
 * FAILS ON REVERT: write the refusal on the page under the phone's sheet, hold
 * every table while one is sent, or re-read the floor only after a yes.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

type Answer = { data: unknown; error: unknown };
const mockHeld: { id: string; to: string; answer: (a: Answer) => void }[] = [];
let mockWidth = 390;
let mockPlan: Record<string, unknown> | null = null;
let mockReads = 0;

jest.mock("react-native", () => ({
  ...(jest.requireActual("react-native") as Record<string, unknown>),
  useWindowDimensions: () => ({ width: mockWidth, height: 800, scale: 2, fontScale: 1 }),
}));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, string>) => {
      if (name === "biz_reservation_transition") {
        return new Promise((answer) => { mockHeld.push({ id: args.p_reservation_id!, to: args.p_to_status!, answer }); });
      }
      if (name !== "issue_4490_floor_plan") return Promise.resolve({ data: {}, error: null });
      mockReads += 1;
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
  Sheet: (p: { visible: boolean; onClose: () => void; children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    p.visible ? (require("react") as typeof import("react")).createElement("OpenSheet", { onClose: p.onClose }, p.children) : null,
}));
jest.mock("../features/floor/FloorMap", () => ({ FloorMap: "FloorMap", FloorLegend: "FloorLegend", groupLineFor: () => null }));

/* eslint-disable import/first */
import { VenueFloorLive } from "../features/floor/VenueFloorLive";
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
const settle = async (work: () => void = () => undefined): Promise<void> => {
  await TestRenderer.act(async () => work());
  for (let i = 0; i < 6; i += 1) {
    await TestRenderer.act(async () => { await new Promise<void>((next) => { setTimeout(next, 0); }); });
  }
};
const mount = async (width: number, first = plan(ADA)): Promise<void> => {
  mockWidth = width;
  mockPlan = first;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 0 } } });
  await settle(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <VenueFloorLive brandId="b1" venueId="v1" dayKey="2026-12-31" isToday={false} timeZone="Africa/Lagos" onOpenReservation={() => undefined} />
      </QueryClientProvider>,
    );
  });
};
beforeEach(() => { mockHeld.length = 0; mockReads = 0; });
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  client.clear();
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
/** Every red line, wherever it is drawn. */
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
    // It works again, and the words go once it is tried again.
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

  test("another table open: its card stays clean, its button works, and the page names the refused one", async () => {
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
    expect(alerts()).toEqual([`T4: ${TRY_AGAIN}`]);
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await answer("rB", refused("x"));
    expect(card()).toContain(TRY_AGAIN);
    expect(alerts().sort()).toEqual([`T4: ${TRY_AGAIN}`, TRY_AGAIN]);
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
    expect(alerts()).toEqual([`T4: ${TRY_AGAIN}`]);
  });
});

describe("#5022 a phone's table sheet", () => {
  test("closed before the answer: the page says it, with the table's name; closed after: the words go", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await close();
    await answer("rA", refused("x"));
    expect(card()).toBeNull();
    expect(alerts()).toEqual([`T4: ${TRY_AGAIN}`]);
    await open("T4");
    expect(alerts()).toEqual([]);
    await press("floor-live-seat");
    await answer("rA", refused("x"));
    await close();
    expect(alerts()).toEqual([]);
  });

  test("closed and opened again before the answer: the card says it", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await close();
    await open("T4");
    expect(byId("floor-live-seat")!.props.loading).toBe(true);
    await answer("rA", refused("x"));
    expect(card()).toContain(TRY_AGAIN);
    expect(alerts()).toEqual([TRY_AGAIN]);
  });

  test("a refusal that came in under another table's sheet is still there once that sheet is used and closed", async () => {
    await mount(PHONE);
    await open("T4");
    await press("floor-live-seat");
    await open("T5");
    await answer("rA", refused("x"));
    await press("floor-live-seat");
    await answer("rB", DONE);
    await close();
    expect(alerts()).toEqual([`T4: ${TRY_AGAIN}`]);
  });
});

test("#5022 wide: a refusal is not said about another moment's booking", async () => {
  await mount(1280);
  await open("T4");
  await press("floor-live-seat");
  await press("floor-live-next-day");
  await answer("rA", refused("x"));
  expect(card()).not.toContain(TRY_AGAIN);
  expect(alerts()).toEqual([`T4: ${TRY_AGAIN}`]);
});
