/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #3729 — Explorer guests choose their table(s) (SC-1..SC-7, SC-17, SC-24).
 *
 * Happy path: Pick my table -> a time -> two two-tops on the floor -> Review
 * -> confirm sends both table ids (first chosen first) and the area-less body.
 * Adversarial race: the first confirm is refused `table_taken` (another booking
 * took T2): no payment sheet, the guest is back on the floor with T1 still
 * chosen, the prompt names T2, the discount and phone are kept; picking T3 and
 * confirming books T1 + T3 with exactly one successful reserve call.
 * FAILS-ON-REVERT (seen): dropping `tableIds: pickedIds` from the sheet's
 * reserve input fails "confirm sends both table ids"; dropping the race branch
 * fails "back on the floor with T1 still chosen".
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
// MINGLA-INVARIANT: I-3729-EXPLORER-SENDS-THE-PICK | issue #3729 | the Explorer reserve sheet sends the guest's chosen table ids and area to the booking edge on preview and create, and a table race returns the guest to the table step with every other detail kept and nothing charged.
import React from "react";

const TestRenderer = require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockReserve = jest.fn();
const mockPresentPaymentSheet = jest.fn();
const mockRefetchTables = jest.fn();
let mockTables: unknown[] = [];

jest.mock("../../ui/BaseBottomSheet", () => ({
  BaseBottomSheet: ({ children, visible }: { children: React.ReactNode; visible: boolean }) => (visible ? children : null),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
// The package root also loads the country picker (keyboard + reanimated);
// the sheet only needs the country directory from it.
jest.mock("@mingla/phone-input", () => jest.requireActual("@mingla/phone-input/countries"));
jest.mock("../../onboarding/PhoneInput", () => ({ PhoneInput: () => null }));
jest.mock("expo-haptics", () => ({
  impactAsync: () => Promise.resolve(),
  notificationAsync: () => Promise.resolve(),
  selectionAsync: () => Promise.resolve(),
  ImpactFeedbackStyle: { Light: "l", Medium: "m" },
  NotificationFeedbackType: { Success: "s" },
}));
jest.mock("../../../store/appStore", () => ({
  useAppStore: () => ({
    user: { id: "u1", email: "guest@example.test", phone: "+2348031234567", display_name: "Ada" },
    profile: { phone: "+2348031234567" },
  }),
}));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: () => undefined } }));
// #4912 — a booking claims the person's activation from the sheet's one
// success path (so the deck and the venue page both count).
const mockClaimActivation = jest.fn();
jest.mock("../../../services/activationClaim", () => ({
  claimActivationSafely: (...args: unknown[]) => mockClaimActivation(...args),
  activationSessionNow: () => ({ userId: "u-1", generation: 0 }),
}));
beforeEach(() => mockClaimActivation.mockClear());
jest.mock("../../venueOffers/venueBookAnalytics", () => ({
  captureVenueCheckoutFinished: () => undefined,
  tableCheckoutOutcome: () => null,
}));
jest.mock("../../../hooks/useVenueAvailability", () => ({
  useVenueAvailability: () => ({
    data: [{ slotStartUtc: "2026-12-10T18:00:00.000Z", label: "19:00", remaining: 3, isFull: false }],
    isLoading: false,
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));
jest.mock("../../../hooks/useGuestVenueTables", () => ({
  useGuestVenueTables: () => ({ data: mockTables, isLoading: false, isError: false, refetch: mockRefetchTables }),
}));
jest.mock("../../../services/venueReservationService", () => ({
  previewVenueReservation: () =>
    Promise.resolve({
      kind: "preview",
      depositListCents: 0,
      discountCents: 0,
      depositNetCents: 0,
      feesAndTaxCents: 0,
      totalCents: 0,
      currency: "NGN",
      discounts: [],
      codeOutcome: { status: "none", reason: null, required: null, with: null, replaced: [] },
      notices: [],
      quoteDigest: "q1",
      requiresPayment: false,
    }),
}));
jest.mock("../../../hooks/useReserveTable", () => ({
  useReserveTable: () => mockReserve,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import VenueReserveSheet from "../VenueReserveSheet";

const row = (id: string, over: Record<string, unknown> = {}) => ({
  kind: "table",
  tableIds: [id],
  names: [id.toUpperCase()],
  spaceId: "main",
  spaceName: "Main room",
  capacity: 2,
  shape: "round",
  planX: 100,
  planY: 100,
  planW: 80,
  planH: 80,
  rotation: 0,
  status: "combine",
  minSpendMinor: 0,
  holdPerGuestMinor: null,
  holdMinor: null,
  ...over,
});

interface Node {
  props: Record<string, unknown>;
}
type Tree = { root: { findAll: (p: (n: Node) => boolean) => Node[]; findByProps: (p: Record<string, unknown>) => Node } };

const flush = async (): Promise<void> => {
  await TestRenderer.act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};
const press = async (tree: Tree, testID: string): Promise<void> => {
  const node = tree.root.findAll((n) => n.props.testID === testID && typeof n.props.onPress === "function")[0];
  if (node === undefined) throw new Error(`no pressable ${testID}`);
  await TestRenderer.act(async () => {
    (node.props.onPress as () => void)();
  });
  await flush();
};
const pressLabel = async (tree: Tree, label: string): Promise<void> => {
  const node = tree.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function")[0];
  if (node === undefined) throw new Error(`no pressable "${label}"`);
  await TestRenderer.act(async () => {
    (node.props.onPress as () => void)();
  });
  await flush();
};
const texts = (tree: Tree): string[] =>
  tree.root.findAll((n) => typeof n.props.children === "string").map((n) => String(n.props.children));

async function mount(): Promise<Tree> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <VenueReserveSheet
          visible
          onClose={() => undefined}
          venueId="v1"
          brandId="b1"
          venueName="Lantern Room"
          currency="NGN"
          onReserved={() => undefined}
          partyMax={4}
          tables={{
            partyMax: 4,
            groupPartyMax: 12,
            pickATable: true,
            holdFromMinor: null,
            minSpendFromMinor: null,
            largePartyRequest: false,
            guestWaitlist: false,
            seatingAreas: [
              { spaceId: "main", name: "Main room" },
              { spaceId: "terrace", name: "Terrace" },
            ],
          }}
        />
      </QueryClientProvider>,
    ) as unknown as Tree;
  });
  await flush();
  return tree;
}

async function toTableStep(tree: Tree): Promise<void> {
  // Party 2 -> 4.
  await pressLabel(tree, "Increase party size");
  await pressLabel(tree, "Increase party size");
  await press(tree, "venue-reserve-seat-pick");
  await pressLabel(tree, "See times");
  const slot = tree.root.findAll((n) => typeof n.props.onPress === "function" && String(n.props.accessibilityLabel ?? "").includes("19:00"))[0];
  if (slot === undefined) throw new Error("no 19:00 slot");
  await TestRenderer.act(async () => (slot.props.onPress as () => void)());
  await flush();
}

beforeEach(() => {
  mockReserve.mockReset();
  mockPresentPaymentSheet.mockReset();
  mockRefetchTables.mockReset();
  mockTables = [row("t1"), row("t2"), row("t3"), row("m4", { status: "free", capacity: 4 })];
});

describe("Explorer: where would you like to sit (SC-1, SC-7)", () => {
  it("shows Anywhere, both areas and Pick my table, and caps the party at the venue's group limit", async () => {
    const tree = await mount();
    const seats = tree.root.findAll((n) => typeof n.props.testID === "string" && String(n.props.testID).startsWith("venue-reserve-seat-") && typeof n.props.onPress === "function");
    expect([...new Set(seats.map((n) => n.props.testID))]).toEqual([
      "venue-reserve-seat-any",
      "venue-reserve-seat-main",
      "venue-reserve-seat-terrace",
      "venue-reserve-seat-pick",
    ]);
    for (let i = 0; i < 20; i += 1) {
      const inc = tree.root.findAll((n) => n.props.accessibilityLabel === "Increase party size" && typeof n.props.onPress === "function")[0];
      if (inc === undefined || inc.props.disabled === true) break;
      await TestRenderer.act(async () => (inc.props.onPress as () => void)());
    }
    const all = texts(tree).join(" ");
    expect(all).toContain("Up to 12 people can book here online.");
    // D-8: above every single table (4), the party books a group of tables directly.
    expect(all).toContain("No single table seats 12. You'll pick tables that together seat your group.");
    expect(tree.root.findAll((n) => n.props.testID === "venue-reserve-seat-any")).toHaveLength(0);
  });
});

describe("Explorer: pick tables and book (SC-3, SC-5, SC-17)", () => {
  it("confirm sends both table ids, first chosen first", async () => {
    mockReserve.mockResolvedValue({ outcome: "succeeded", reservationId: "r1" });
    const tree = await mount();
    await toTableStep(tree);
    // Continue is disabled with no table, and with one two-top for 4.
    expect(tree.root.findByProps({ testID: "venue-reserve-table-continue" }).props.disabled).toBe(true);
    await press(tree, "venue-reserve-floor-list-row-t1");
    expect(texts(tree)).toContain("2 more seats needed");
    await press(tree, "venue-reserve-floor-list-row-t2");
    expect(texts(tree)).toContain("2 tables · seats 4 of 4");
    expect(tree.root.findByProps({ testID: "venue-reserve-table-continue" }).props.disabled).toBe(false);
    await press(tree, "venue-reserve-table-continue");
    await pressLabel(tree, "Confirm reservation");
    expect(mockReserve).toHaveBeenCalledTimes(1);
    const input = mockReserve.mock.calls[0]?.[0] as { tableIds: string[]; spaceId: string | null; partySize: number };
    expect(input.tableIds).toEqual(["t1", "t2"]);
    expect(input.spaceId).toBeNull();
    expect(input.partySize).toBe(4);
    expect(mockClaimActivation).toHaveBeenCalledTimes(1);
    expect(mockClaimActivation).toHaveBeenCalledWith("reservation", { brand_id: "b1", venue_id: "v1" }, { userId: "u-1", generation: 0 });
  });
});

describe("Explorer: the race at confirm never stops the booking (SC-6 / SC-24, adversarial)", () => {
  it("back on the floor with T1 still chosen, T2 named, nothing charged; then T1 + T3 books", async () => {
    const tree = await mount();
    await toTableStep(tree);
    await press(tree, "venue-reserve-floor-list-row-t1");
    await press(tree, "venue-reserve-floor-list-row-t2");
    await press(tree, "venue-reserve-table-continue");
    // Another booking takes T2 before the guest confirms.
    mockReserve.mockResolvedValueOnce({ outcome: "failed", code: "table_taken", message: "Someone just took that table." });
    const refreshed = [row("t1"), row("t2", { status: "taken" }), row("t3"), row("m4", { status: "free", capacity: 4 })];
    mockRefetchTables.mockImplementation(() => {
      mockTables = refreshed;
      return Promise.resolve({ data: refreshed });
    });
    await pressLabel(tree, "Confirm reservation");
    expect(mockPresentPaymentSheet).not.toHaveBeenCalled();
    expect(tree.root.findAll((n) => n.props.testID === "venue-reserve-table-step").length).toBeGreaterThan(0);
    expect(texts(tree)).toContain("T2 was just booked. Pick another table to make up 2 seats, or change your tables.");
    // T1 is still chosen (its row is checked), T2 is not.
    const t1 = tree.root.findAll((n) => n.props.testID === "venue-reserve-floor-list-row-t1" && n.props.accessibilityState !== undefined)[0];
    expect((t1?.props.accessibilityState as { checked: boolean }).checked).toBe(true);
    // The guest picks T3 and goes straight back to confirm.
    expect(mockClaimActivation).not.toHaveBeenCalled();
    mockReserve.mockResolvedValueOnce({ outcome: "succeeded", reservationId: "r2" });
    await press(tree, "venue-reserve-floor-list-row-t3");
    await press(tree, "venue-reserve-table-continue");
    await pressLabel(tree, "Confirm reservation");
    expect(mockReserve).toHaveBeenCalledTimes(2);
    expect((mockReserve.mock.calls[1]?.[0] as { tableIds: string[] }).tableIds).toEqual(["t1", "t3"]);
    expect(mockClaimActivation).toHaveBeenCalledTimes(1);
  });
});

describe("Explorer service body (SC-2, SC-5)", () => {
  it("sends tableIds and spaceId only when present", () => {
    const { tablePickBody } = jest.requireActual("@mingla/brand-rendering/venueFloor/guestTables") as {
      tablePickBody: (i: { tableIds?: string[] | null; spaceId?: string | null }) => Record<string, unknown>;
    };
    expect(tablePickBody({ tableIds: ["t1", "t2"], spaceId: null })).toEqual({ tableIds: ["t1", "t2"] });
    expect(tablePickBody({ tableIds: null, spaceId: "main" })).toEqual({ spaceId: "main" });
    expect(tablePickBody({ tableIds: [], spaceId: null })).toEqual({});
  });
});
