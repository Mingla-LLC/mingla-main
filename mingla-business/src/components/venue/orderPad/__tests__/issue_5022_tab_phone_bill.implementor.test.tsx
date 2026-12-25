/* eslint-disable import/first, @typescript-eslint/no-require-imports */
/**
 * Issue #5022 — staff read the exact amount a tab's phone bill will charge, on
 * the tab card and in the step before the bill is sent.
 *
 * The rows go through the real `fetchVenueTabs`, so a field the hook drops is a
 * failure here too.
 *
 * FAILS ON REVERT: stop reading `phoneBill`, or take `VenueTabPhoneBill` off
 * either screen, and P1/P2 lose "On their phone"; drop the null rule and P4/P5
 * show an amount nobody will be charged.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockRow: Record<string, unknown>;
let mockOrders: Record<string, unknown>[] = [];
let mockOrdersFail = false;
const mockClose = jest.fn();
jest.mock("../../../../services/supabase", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: { tabs: [mockRow] }, error: null }),
    // The order rows, filtered as the database would.
    from: () => {
      let rows = mockOrders;
      const value = (r: Record<string, unknown>, key: string): unknown =>
        key === "metadata->>tab_settlement" ? r.tab_settlement : r[key];
      const chain = {
        select: () => chain,
        eq: (key: string, want: unknown) => { rows = rows.filter((r) => value(r, key) === want); return chain; },
        neq: (key: string, not: unknown) => { rows = rows.filter((r) => value(r, key) !== not); return chain; },
        in: (key: string, want: unknown[]) => { rows = rows.filter((r) => want.includes(value(r, key))); return chain; },
        then: (done: (answer: unknown) => unknown) =>
          done(mockOrdersFail ? { data: null, error: { message: "no answer" } } : { data: rows, error: null }),
      };
      return chain;
    },
  },
}));
jest.mock("../../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../../hooks/useVenueOrderTabs", () => {
  const idle = () => ({ mutate: jest.fn(), isPending: false, isError: false });
  return {
    ...(jest.requireActual("../../../../hooks/useVenueOrderTabs") as Record<string, unknown>),
    useCloseVenueTab: () => ({ ...idle(), mutate: mockClose }),
    useOpenVenueTab: idle,
  };
});
jest.mock("../../../../hooks/useVenueOrderPad", () => {
  const idle = () => ({ mutate: jest.fn(), isPending: false, isError: false });
  return {
    useOrderPadMenu: () => ({ data: { items: [], groupsByItemId: {} }, isLoading: false }),
    usePreviewStaffOrder: idle, useCreateStaffOrder: idle, useSettleStaffOrder: idle,
  };
});
jest.mock("../../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => ({ countryCode: "US" }) }));
jest.mock("../../../../hooks/useVenueListings", () => ({ useVenueListing: () => ({ data: { countryCode: "US" } }) }));
const mockHost = (name: string) => (props: Record<string, unknown>) =>
  (require("react") as typeof React).createElement(name, props, props.children as React.ReactNode);
jest.mock("../../../../wrappers/SmartScrollView", () => ({ ScrollView: mockHost("ScrollView") }));
jest.mock("../../../ui/Button", () => ({ Button: mockHost("Button") }));
jest.mock("../../../ui/GlassCard", () => ({ GlassCard: mockHost("GlassCard") }));
jest.mock("../../../ui/Sheet", () => ({ Sheet: mockHost("Sheet") }));
jest.mock("../../../ui/PhoneField", () => ({
  PhoneField: () => null,
  usePhoneEntry: () => ({
    isEmpty: true, result: { ok: false, message: null }, e164: null, text: "", countryIso: "US", reset: jest.fn(),
  }),
}));

import { fetchVenueTabs } from "../../../../hooks/useVenueOrderTabs";
import { VenueOrderPadSheet } from "../VenueOrderPadSheet";
import { VenueTabsCard } from "../VenueTabsCard";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll: (p: (n: Node) => boolean) => Node[];
}
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => { root: Node; unmount: () => void };
  act: (fn: () => void) => void;
};
const { Text } = require("react-native") as { Text: unknown };
const textOf = (n: Node | string): string =>
  typeof n === "string" ? n : n.children.map(textOf).join("");

const BILL = {
  subtotalCents: 5000, serviceChargeCents: 500, feesAndTaxCents: 410,
  tipCents: 500, totalCents: 6410, currency: "USD",
};
const row = (phoneBill: unknown, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  sessionId: "session-1", venueId: "venue-1", qrSpotId: null, spotLabel: "Table 7",
  tabState: "open", currency: "USD", roundCount: 2, outstandingSubtotalCents: 5000,
  outstandingServiceChargeCents: 500, outstandingTipCents: 500, outstandingTotalCents: 6000,
  openedAt: "2028-05-01T18:00:00Z", lastOrderAt: null,
  ...(phoneBill === undefined ? {} : { phoneBill }), ...patch,
});

beforeEach(() => { mockOrders = []; mockOrdersFail = false; mockClose.mockClear(); });

async function open(
  screen: "card" | "step", raw: Record<string, unknown>, canCloseTabs = true,
): Promise<ReturnType<typeof TestRenderer.create>> {
  mockRow = raw;
  const tabs = await fetchVenueTabs("brand-1", "venue-1");
  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      screen === "card"
        ? (
          <VenueTabsCard
            brandId="brand-1" venueId="venue-1" tabs={tabs}
            onAddRound={jest.fn()} onBillTab={jest.fn()} canCloseTabs={canCloseTabs}
          />
        )
        : (
          <VenueOrderPadSheet
            visible onClose={jest.fn()} brandId="brand-1" venueId="venue-1"
            spots={[]} venues={[]} billTab={tabs[0]} canOpenTabs
          />
        ),
    );
  });
  return tree;
}

async function copyOf(
  screen: "card" | "step", raw: Record<string, unknown>, canCloseTabs = true,
): Promise<string[]> {
  const tree = await open(screen, raw, canCloseTabs);
  const copy = tree.root.findAll((n) => n.type === Text).map(textOf);
  TestRenderer.act(() => tree.unmount());
  return copy;
}

/** The phone block's own lines: from the food and drink line to the amount charged. */
const linesOf = (copy: string[]): string[] => {
  const end = copy.findIndex((c) => c.startsWith("On their phone:"));
  const start = copy.lastIndexOf("Food and drink", end);
  return copy.slice(start, end + 1);
};

describe.each(["card", "step"] as const)("#5022 the phone bill on the %s", (screen) => {
  test("P1 shows the exact charge, and lines that add up to it", async () => {
    const copy = await copyOf(screen, row(BILL));
    expect(linesOf(copy)).toEqual([
      "Food and drink", "$50.00", "Service charge", "$5.00", "Fees and tax", "$4.10",
      "Tip (all yours)", "$5.00", "On their phone: $64.10",
    ]);
    expect(copy.join(" ")).not.toContain("yours, untouched");
  });

  test("P2 a line that adds nothing is left out", async () => {
    const copy = await copyOf(screen, row(
      { ...BILL, serviceChargeCents: 0, tipCents: 0, totalCents: 5410 },
      { outstandingTipCents: 0 },
    ));
    expect(linesOf(copy)).toEqual(["Food and drink", "$50.00", "Fees and tax", "$4.10", "On their phone: $54.10"]);
  });

  test("P3 with nothing added there is only the charge, in the bill's own currency", async () => {
    const copy = await copyOf(screen, row(
      { subtotalCents: 1250000, serviceChargeCents: 0, feesAndTaxCents: 0, tipCents: 0, totalCents: 1250000, currency: "NGN" },
      { outstandingTipCents: 0 },
    ));
    const text = copy.join(" | ");
    expect(text).toContain("On their phone: ₦12,500.00");
    expect(text).not.toMatch(/Food and drink|Service charge|Fees and tax|Tip/);
  });

  test.each([
    ["missing (older server)", undefined],
    ["null", null],
    ["missing its total", { ...BILL, totalCents: undefined }],
    ["without a currency", { ...BILL, currency: null }],
    ["for nothing", { ...BILL, subtotalCents: 0, serviceChargeCents: 0, feesAndTaxCents: 0, tipCents: 0, totalCents: 0 }],
  ])("P4 a bill %s keeps the earlier display", async (_name, bill) => {
    const copy = await copyOf(screen, row(bill));
    const text = copy.join(" | ");
    expect(text).not.toMatch(/On their phone:|Service charge|Fees and tax/);
    expect(copy).toContain("$60.00");
    expect(text).toContain("Includes $5.00 tip — yours, untouched.");
  });
});

describe("#5022 P6 the link in the guest's hand is for an earlier sum", () => {
  // The bill below was declined, then a round came off the tab.
  const changed = { tabState: "settling", roundCount: 1, outstandingSubtotalCents: 3200, outstandingServiceChargeCents: 320, outstandingTotalCents: 4020 };

  test.each(["card", "step"] as const)("the %s says so and gives the tab's sum now", async (screen) => {
    const copy = await copyOf(screen, row(BILL, changed));
    expect(copy).toContain("On their phone: $64.10");
    expect(copy).toContain(
      "Their link still shows the earlier sum. The tab is now $40.20. Take payment here, then close the tab.",
    );
    // The earlier bill's lines are not shown as if they were this tab's.
    expect(copy).not.toContain("Food and drink");
  });

  test("with every round cancelled it says nothing is owed", async () => {
    const copy = await copyOf("card", row(BILL, {
      ...changed, roundCount: 0, outstandingSubtotalCents: 0, outstandingServiceChargeCents: 0,
      outstandingTipCents: 0, outstandingTotalCents: 0,
    }));
    expect(copy).toContain("Their link still shows the earlier sum. Nothing is owed now, so close the tab.");
  });

  test.each([
    ["a bill for the tab as it is", row(BILL, { tabState: "settling" })],
    ["a tab with no bill out", row(BILL)],
    ["an older server", row(undefined, changed)],
  ])("%s says nothing about an earlier sum", async (_name, raw) => {
    expect((await copyOf("card", raw)).join(" ")).not.toContain("earlier sum");
  });
});

describe("#5022 P8 a bill that failed is never offered to the phone again", () => {
  const REASON = "Their last bill didn't go through, so it can't be sent again.";
  const settling = row(BILL, { tabState: "settling" });
  const bill = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
    session_id: "session-1", brand_id: "brand-1", tab_settlement: "true",
    money_path: "mingla", payment_status: "failed", ...patch,
  });
  type Tree = Awaited<ReturnType<typeof open>>;
  const byId = (tree: Tree, id: string): Node | undefined => tree.root.findAll((n) => n.props.testID === id)[0];
  const press = (tree: Tree, id: string): void =>
    TestRenderer.act(() => { (byId(tree, id)!.props.onPress as () => void)(); });
  const FORM = ["venue-order-pad-tab-bill-name", "venue-order-pad-tab-bill-email", "venue-order-pad-tab-bill-send"];

  test.each(["failed", "cancelled"])("%s: the choice is off and says why; taking the money works", async (payment_status) => {
    mockOrders = [bill({ payment_status })];
    const tree = await open("card", settling);
    expect(tree.root.findAll((n) => n.type === Text).map(textOf)).toContain("2 rounds · bill didn't go through");
    press(tree, "venue-tab-close-session-1");
    expect(byId(tree, "venue-tab-settle-bill_to_phone-session-1")?.props.disabled).toBe(true);
    expect(textOf(byId(tree, "venue-tab-settle-bill_to_phone-session-1")!)).toContain(REASON);
    expect(byId(tree, "venue-tab-settle-venue_collected-session-1")?.props.disabled).toBe(false);
    press(tree, "venue-tab-settle-venue_collected-session-1");
    expect(mockClose.mock.calls[0]?.[0]).toEqual({ sessionId: "session-1", method: "venue_collected" });
  });

  test("the bill step has no form or send button, only the tab's sum and taking the money", async () => {
    mockOrders = [bill()];
    const tree = await open("step", settling);
    for (const id of FORM) expect(byId(tree, id)).toBeUndefined();
    expect(textOf(byId(tree, "venue-order-pad-tab-bill-off")!)).toBe(REASON);
    expect(textOf(byId(tree, "venue-order-pad-tab-owed")!)).toBe("$60.00");
    expect(byId(tree, "venue-order-pad-tab-paid-here")?.props.label).toBe("You took the money");
    press(tree, "venue-order-pad-tab-paid-here");
    expect(mockClose.mock.calls[0]?.[0]).toEqual({ sessionId: "session-1", method: "venue_collected" });
  });

  test("with nothing owed the step only closes the tab", async () => {
    mockOrders = [bill()];
    const tree = await open("step", row(BILL, {
      tabState: "settling", roundCount: 0, outstandingSubtotalCents: 0,
      outstandingServiceChargeCents: 0, outstandingTipCents: 0, outstandingTotalCents: 0,
    }));
    expect(byId(tree, "venue-order-pad-tab-paid-here")?.props.label).toBe("Close the tab");
  });

  test.each<[string, Record<string, unknown>[], Record<string, unknown>, boolean]>([
    ["an open tab", [], row(BILL), false],
    ["a bill still waiting for payment", [bill({ payment_status: "pending" })], settling, false],
    ["a bill that never left the venue's own rail", [bill({ money_path: "venue_collected", payment_status: "cancelled" })], settling, false],
    ["a guest's own order that failed", [bill({ tab_settlement: null })], settling, false],
    ["another tab's failed bill", [bill({ session_id: "session-2" })], settling, false],
    // The sums differ, but the server has not said the bill failed.
    ["sums that differ on their own", [], { ...settling, outstandingSubtotalCents: 3200 }, false],
    ["a status that can't be read", [bill()], settling, true],
  ])("%s keeps the phone choice, the form and the button", async (_name, orders, raw, unreadable) => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockOrders = orders; mockOrdersFail = unreadable;
    const card = await open("card", raw);
    press(card, "venue-tab-close-session-1");
    expect(byId(card, "venue-tab-settle-bill_to_phone-session-1")?.props.disabled).toBe(false);
    const step = await open("step", raw);
    for (const id of FORM) expect(byId(step, id)).toBeDefined();
    expect(byId(step, "venue-order-pad-tab-paid-here")).toBeUndefined();
  });
});

describe("#5022 P10 a round was cancelled, then the guest paid the old link", () => {
  const PAID = "They paid an earlier bill, and that money goes back to them.";
  // The server prices the tab afresh once the old bill is paid.
  const changed = row({ ...BILL, subtotalCents: 2000, serviceChargeCents: 200, feesAndTaxCents: 180, tipCents: 400, totalCents: 2780 }, {
    tabState: "settling", roundCount: 1, outstandingSubtotalCents: 2000,
    outstandingServiceChargeCents: 200, outstandingTipCents: 400, outstandingTotalCents: 2600,
  });
  const nothingOwed = { ...changed, roundCount: 0, outstandingSubtotalCents: 0,
    outstandingServiceChargeCents: 0, outstandingTipCents: 0, outstandingTotalCents: 0 };
  const byId = (tree: Awaited<ReturnType<typeof open>>, id: string): Node | undefined =>
    tree.root.findAll((n) => n.props.testID === id)[0];
  const press = (tree: Awaited<ReturnType<typeof open>>, id: string): void =>
    TestRenderer.act(() => { (byId(tree, id)!.props.onPress as () => void)(); });
  beforeEach(() => {
    mockOrders = [{ session_id: "session-1", brand_id: "brand-1", tab_settlement: "true", money_path: "mingla", payment_status: "paid" }];
  });

  test.each(["paid", "partial_refund", "refunded"])("%s: sending is off with the reason, taking the money works", async (payment_status) => {
    mockOrders[0]!.payment_status = payment_status;
    const tree = await open("card", changed);
    const copy = tree.root.findAll((n) => n.type === Text).map(textOf);
    expect(copy).toContain("1 round · bill changed");
    expect(copy).toContain(`${PAID} The tab is now $26.00. Take payment here, then close the tab.`);
    // Nothing is on their phone any more, so no phone amount is shown.
    expect(copy.join(" ")).not.toContain("On their phone");
    press(tree, "venue-tab-close-session-1");
    const send = byId(tree, "venue-tab-settle-bill_to_phone-session-1")!;
    expect(send.props.disabled).toBe(true);
    expect(textOf(send)).toContain(`${PAID} A new one can't be sent.`);
    press(tree, "venue-tab-settle-venue_collected-session-1");
    expect(mockClose.mock.calls[0]?.[0]).toEqual({ sessionId: "session-1", method: "venue_collected" });
  });

  test("the bill step has no form or send button", async () => {
    const tree = await open("step", changed);
    for (const id of ["venue-order-pad-tab-bill-name", "venue-order-pad-tab-bill-email", "venue-order-pad-tab-bill-send"]) {
      expect(byId(tree, id)).toBeUndefined();
    }
    expect(textOf(byId(tree, "venue-order-pad-tab-owed")!)).toBe("$26.00");
    expect(textOf(byId(tree, "venue-order-pad-tab-bill-off")!)).toBe(`${PAID} A new one can't be sent.`);
    expect(byId(tree, "venue-order-pad-tab-paid-here")?.props.label).toBe("You took the money");
  });

  test("the words fit someone who can't close tabs, and a tab owing nothing", async () => {
    expect(await copyOf("card", changed, false)).toContain(`${PAID} The tab is now $26.00. Ask a manager to take payment.`);
    expect(await copyOf("card", nothingOwed)).toContain(`${PAID} Nothing is owed now, so close the tab.`);
  });
});

test("P9 staff who can't close a tab are sent to a manager", async () => {
  const copy = await copyOf("card", row(BILL, {
    tabState: "settling", outstandingSubtotalCents: 3200, outstandingTotalCents: 4200,
  }), false);
  expect(copy).toContain("Their link still shows the earlier sum. The tab is now $42.00. Ask a manager to take payment.");
});

test("P7 the large sum on the card is labelled", async () => {
  const copy = await copyOf("card", row(BILL));
  expect(copy[copy.indexOf("$60.00") - 1]).toBe("Tab total");
});

test("P5 a bill already sent shows what that bill charges", async () => {
  const copy = await copyOf("card", row(BILL, { tabState: "settling" }));
  expect(copy).toContain("On their phone: $64.10");
  expect(copy).toContain("2 rounds · bill sent");
});
