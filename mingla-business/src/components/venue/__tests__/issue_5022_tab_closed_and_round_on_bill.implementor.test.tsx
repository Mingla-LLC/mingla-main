/* eslint-disable import/first, @typescript-eslint/no-require-imports */
/**
 * Issue #5022 — two answers the staff screens must pass on truthfully.
 *
 *   1. Sending a tab's bill to a phone can answer `tab_closed` with no link,
 *      when every round on it was cancelled. No bill went out.
 *   2. Cancelling a round that is on a bill already sent is refused
 *      (`round_on_sent_bill`), and staff read the server's own sentence.
 *
 * The real pad, Orders queue, order sheet and mutation hooks run on a real
 * QueryClient; only the network and the read hooks are stubbed.
 *
 *   3. In the pad, "−" and "+" are one control: they stay on one line, however
 *      long the item's name is.
 *
 * FAILS ON REVERT: let an order line wrap, and "+" can land under "−"; drop the `tab_closed` branch and T1 reads "The bill has
 * gone"; throw the SDK error from `useVenueOrders` or put the fixed retry line
 * back and T3 loses the server's sentence.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockAnswer: { data: unknown; error: unknown };
const mockInvoke = jest.fn((_name: string, _opts: { body: Record<string, unknown> }) =>
  Promise.resolve(mockAnswer));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    functions: { invoke: (n: string, o: { body: Record<string, unknown> }) => mockInvoke(n, o) },
    rpc: jest.fn(), from: jest.fn(), channel: jest.fn(), removeChannel: jest.fn(),
  },
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));
jest.mock("expo-router", () => ({ __esModule: true, router: { push: jest.fn() } }));
jest.mock("lucide-react-native", () => ({ __esModule: true, ClipboardList: () => null }));

let mockOrders: unknown[] = [];
let mockTabs: unknown[] = [];
let mockItems: unknown[] = [];
jest.mock("../../../hooks/useVenueOrders", () => ({
  ...(jest.requireActual("../../../hooks/useVenueOrders") as Record<string, unknown>),
  useVenueOrders: () => ({ data: mockOrders }),
}));
jest.mock("../../../hooks/useVenueOrderTabs", () => ({
  ...(jest.requireActual("../../../hooks/useVenueOrderTabs") as Record<string, unknown>),
  useVenueTabs: () => ({ data: mockTabs }),
}));
jest.mock("../../../hooks/useVenueOrderPad", () => ({
  useOrderPadMenu: () => ({ data: { items: mockItems, groupsByItemId: {} }, isLoading: false }),
  usePreviewStaffOrder: () => ({ data: undefined, mutate: jest.fn(), isPending: false }),
  useCreateStaffOrder: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
  useSettleStaffOrder: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => ({ countryCode: "US" }) }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: 100 }) }));
jest.mock("../../../hooks/useQrSpots", () => ({
  useQrSpotVenues: () => ({ data: [] }),
  useQrSpots: () => ({ data: [] }),
}));
jest.mock("../../../hooks/useVenueListings", () => ({
  useVenueListing: () => ({ data: { id: "venue-1", countryCode: "US", claimStatus: "verified" } }),
}));
jest.mock("../../../hooks/useStationsEntry", () => ({ useStationsEntry: () => false }));
jest.mock("../../../hooks/useVenueOrderingSettings", () => ({
  useVenueOrderingSettings: () => ({ data: { orderingEnabled: true, paused: false } }),
  useSetVenueOrderingPaused: () => ({ mutate: jest.fn(), isPending: false }),
  useSetVenueOrderingEnabled: () => ({ mutate: jest.fn(), isPending: false }),
}));

const mockHost = (name: string) => (props: Record<string, unknown>) =>
  (require("react") as typeof React).createElement(name, props, props.children as React.ReactNode);
jest.mock("../../ui/BrandSwitch", () => ({ BrandSwitch: () => null }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: mockHost("GlassCard") }));
jest.mock("../../ui/Button", () => ({ Button: mockHost("Button") }));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children?: React.ReactNode }) =>
    props.visible ? (mockHost("Sheet") as (p: unknown) => unknown)(props) : null,
}));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: mockHost("ScrollView") }));
jest.mock("../../ui/PhoneField", () => ({
  PhoneField: () => null,
  usePhoneEntry: () => ({
    isEmpty: false, result: { ok: true, e164: "+15555550100", message: null },
    e164: "+15555550100", text: "5555550100", countryIso: "US", reset: jest.fn(),
  }),
}));
jest.mock("../VenueOrderCard", () => ({ VenueOrderCard: mockHost("VenueOrderCard") }));
jest.mock("../../money/LazyOrderMoney", () => ({ LazyHostOrderMoney: mockHost("Money") }));

import { VenueOrdersModule } from "../VenueOrdersModule";
import { VenueOrderPadSheet } from "../orderPad/VenueOrderPadSheet";
import { venueOrdersKeys } from "../../../hooks/useVenueOrders";
import { venueTabKeys } from "../../../hooks/useVenueOrderTabs";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll: (p: (n: Node) => boolean) => Node[];
}
interface Tree { root: Node; unmount: () => void }
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};

const byId = (t: Tree, id: string): Node | undefined =>
  t.root.findAll((n) => n.props.testID === id)[0];
const textOf = (n: Node | string): string =>
  typeof n === "string" ? n : n.children.map(textOf).join("");
const fire = async (t: Tree, id: string, prop: string, ...args: unknown[]): Promise<void> => {
  const node = byId(t, id);
  if (node === undefined) throw new Error(`missing ${id}`);
  await TestRenderer.act(async () => {
    (node.props[prop] as (...a: unknown[]) => void)(...args);
    await new Promise((r) => setTimeout(r, 5));
  });
};

let client: QueryClient;
const mount = async (el: React.ReactElement): Promise<Tree> => {
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{el}</QueryClientProvider>);
  });
  return tree;
};

const refusal = (body: unknown): unknown =>
  Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    name: "FunctionsHttpError",
    context: { json: () => Promise.resolve(body) },
  });

beforeEach(() => {
  mockInvoke.mockClear();
  mockOrders = [];
  mockTabs = [];
  mockItems = [];
  client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
});

const TAB = {
  sessionId: "session-1", venueId: "venue-1", qrSpotId: null, spotLabel: "Table 7",
  tabState: "open", roundCount: 2, outstandingTotalCents: 4200, outstandingTipCents: 0,
  currency: "USD",
};

async function sendTabBill(data: unknown): Promise<{ tree: Tree; refreshed: unknown[]; onClose: jest.Mock }> {
  mockAnswer = { data, error: null };
  const onClose = jest.fn();
  const spy = jest.spyOn(client, "invalidateQueries");
  const tree = await mount(
    <VenueOrderPadSheet
      visible onClose={onClose} brandId="brand-1" venueId="venue-1"
      spots={[]} venues={[]} billTab={TAB as never} canOpenTabs
    />,
  );
  await fire(tree, "venue-order-pad-tab-bill-name", "onChangeText", "Ada");
  await fire(tree, "venue-order-pad-tab-bill-email", "onChangeText", "ada@example.com");
  await fire(tree, "venue-order-pad-tab-bill-send", "onPress");
  return {
    tree, onClose,
    refreshed: spy.mock.calls.map((c) => (c[0] as { queryKey?: unknown }).queryKey),
  };
}

describe("#5022 a tab with nothing left to pay", () => {
  test("T1 says the tab is closed, not that a bill was sent, and refreshes both lists", async () => {
    const { tree, refreshed, onClose } = await sendTabBill({ kind: "tab_closed", tabState: "closed", totalCents: 0 });
    expect(mockInvoke.mock.calls[0]?.[1].body).toMatchObject({
      action: "tab_close", settlementMethod: "bill_to_phone",
    });
    const text = textOf(tree.root);
    expect(text).toContain("Nothing to pay. The tab is closed.");
    expect(text).not.toContain("The bill has gone");
    expect(byId(tree, "venue-order-pad-tab-bill-send")).toBeUndefined();
    expect(refreshed).toContainEqual(venueTabKeys.list("brand-1"));
    expect(refreshed).toContainEqual(venueOrdersKeys.list("brand-1"));
    await fire(tree, "venue-order-pad-tab-closed-done", "onPress");
    expect(onClose).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test.each([
    ["with a link", "https://pay.example/abc"],
    ["without a link", null],
  ])("T2 a bill that did go out %s still says so", async (_name, url) => {
    const { tree } = await sendTabBill({ kind: "tab_bill", tabState: "settling", authorizationUrl: url, totalCents: 4200 });
    const text = textOf(tree.root);
    expect(text).toContain("The bill has gone");
    expect(text).not.toContain("Nothing to pay");
    if (url !== null) expect(text).toContain(url);
    tree.unmount();
  });
});

test("#5022 T6 the bill step follows the tab when another round lands while it is open", async () => {
  const bill = (totalCents: number): unknown => ({
    ...TAB,
    phoneBill: { subtotalCents: totalCents, serviceChargeCents: 0, feesAndTaxCents: 0, tipCents: 0, totalCents, currency: "USD" },
  });
  mockTabs = [bill(4200)];
  const tree = await mount(<VenueOrdersModule brandId="brand-1" venueId="venue-1" />);
  await fire(tree, "venue-tab-close-session-1", "onPress");
  await fire(tree, "venue-tab-settle-bill_to_phone-session-1", "onPress");
  const step = (): string => {
    const node = byId(tree, "venue-order-pad-step-bill-tab");
    return node === undefined ? "" : textOf(node);
  };
  expect(step()).toContain("On their phone: $42.00");
  mockTabs = [bill(6410)];
  await fire(tree, "venue-order-pad-tab-bill-name", "onChangeText", "Ada");
  // The next list refresh re-renders the queue.
  await TestRenderer.act(async () => {
    (tree as unknown as { update: (el: React.ReactElement) => void }).update(
      <QueryClientProvider client={client}>
        <VenueOrdersModule brandId="brand-1" venueId="venue-1" />
      </QueryClientProvider>,
    );
  });
  expect(step()).toContain("On their phone: $64.10");
  expect(byId(tree, "venue-order-pad-tab-bill-name")?.props.value).toBe("Ada");
  tree.unmount();
});

const order = (id: string): Record<string, unknown> => ({
  id, venueId: "venue-1", qrSpotId: null, spotLabel: "Table 7", zone: null, escalationLevel: 0, itemCount: 0, refundRequestedAt: null, refundDecision: null,
  pickupCode: null, buyerName: null, source: "staff",
  fulfillmentStatus: "placed", paymentStatus: "pending", currency: "USD",
  totalCents: 4200, tipCents: 0, placedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(), acknowledgedAt: null, lines: [],
});

const WORDS =
  "This round is on the bill already sent to the guest's phone, so it can't be cancelled now. Nothing has changed.";
const RETRY = "That didn't go through. Nothing changed. Try it again.";

async function cancelFirstOrder(error: unknown, orderEntry?: "till" | "none"): Promise<Tree> {
  mockOrders = [order("order-1"), order("order-2")];
  mockAnswer = { data: null, error };
  const tree = await mount(
    <VenueOrdersModule brandId="brand-1" venueId="venue-1" initialOrderId="order-1" orderEntry={orderEntry} />,
  );
  await fire(tree, "venue-order-action-cancel", "onPress");
  expect(mockInvoke).not.toHaveBeenCalled();
  await fire(tree, "venue-order-action-cancel", "onPress");
  expect(mockInvoke.mock.calls[0]?.[1].body).toMatchObject({
    action: "transition", orderId: "order-1", to: "cancelled",
  });
  return tree;
}

describe("#5022 cancelling a round that is on a sent bill", () => {
  test("T3 the open order shows the server's own sentence, and so does the queue once it is shut", async () => {
    const tree = await cancelFirstOrder(refusal({ error: "round_on_sent_bill", message: WORDS }));
    const shown = byId(tree, "venue-order-detail-error");
    expect(shown === undefined ? null : textOf(shown)).toBe(WORDS);
    expect(textOf(tree.root)).not.toContain("Try it again");
    await fire(tree, "venue-order-detail-sheet", "onClose");
    const note = byId(tree, "venue-orders-mutation-error");
    expect(note === undefined ? null : textOf(note)).toBe(WORDS);
    tree.unmount();
  });

  test.each([
    ["a refusal with no sentence", refusal({ error: "not_authorized" })],
    ["a dropped connection", Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError" })],
  ])("T4 %s shows the plain retry line, never the raw error", async (_name, error) => {
    const tree = await cancelFirstOrder(error);
    const text = textOf(tree.root);
    expect(text).toContain(RETRY);
    expect(text).not.toMatch(/Edge Function|non-2xx|not_authorized/);
    tree.unmount();
  });

  test("T5 one order's refusal is not shown on another order", async () => {
    const tree = await cancelFirstOrder(refusal({ error: "round_on_sent_bill", message: WORDS }));
    await fire(tree, "venue-order-detail-sheet", "onClose");
    const other = tree.root.findAll(
      (n) => n.type === "VenueOrderCard" && (n.props.order as { id?: string })?.id === "order-2",
    )[0];
    if (other === undefined) throw new Error("missing order-2");
    await TestRenderer.act(async () => {
      (other.props.onPress as (o: unknown) => void)(mockOrders[1]);
    });
    expect(byId(tree, "venue-order-detail-sheet")).toBeDefined();
    expect(byId(tree, "venue-order-detail-error")).toBeUndefined();
    tree.unmount();
  });
});

describe("#5022 cancelling an order that is on an open Till check", () => {
  const ON_CHECK = "This order is on an open check. Void it in the Till.";
  const push = (jest.requireMock("expo-router") as { router: { push: jest.Mock } }).router.push;
  beforeEach(() => {
    push.mockClear();
  });

  test("T7 says where to void it, and Open the Till goes to the open checks", async () => {
    const tree = await cancelFirstOrder(refusal({ error: "order_on_open_check", message: ON_CHECK }), "till");
    expect(textOf(byId(tree, "venue-order-detail-error") as Node)).toBe(ON_CHECK);
    expect(byId(tree, "venue-order-detail-open-till")?.props.label).toBe("Open the Till");
    await fire(tree, "venue-order-detail-open-till", "onPress");
    expect(push.mock.calls).toEqual([["/venue/venue-1/till?checks=1"]]);
    expect(byId(tree, "venue-order-detail-sheet")).toBeUndefined();
    tree.unmount();
  });

  test("T8 someone who may not sell reads the sentence and gets no button", async () => {
    const tree = await cancelFirstOrder(refusal({ error: "order_on_open_check", message: ON_CHECK }), "none");
    expect(textOf(byId(tree, "venue-order-detail-error") as Node)).toBe(ON_CHECK);
    expect(byId(tree, "venue-order-detail-open-till")).toBeUndefined();
    tree.unmount();
  });

  test("T9 any other refusal offers no Till button", async () => {
    const tree = await cancelFirstOrder(refusal({ error: "round_on_sent_bill", message: WORDS }), "till");
    expect(byId(tree, "venue-order-detail-error")).toBeDefined();
    expect(byId(tree, "venue-order-detail-open-till")).toBeUndefined();
    tree.unmount();
  });
});

test("#5022 the order pad keeps minus and plus on one line beside a long name", async () => {
  mockItems = [{
    id: "i-1", name: "Harmattan Club anniversary sharing platter with grilled plantain", priceCents: 1400,
    currency: "USD", sectionId: null, sectionName: null, available: true, isAvailable: true,
  }];
  const tree = await mount(<VenueOrderPadSheet visible onClose={jest.fn()} brandId="brand-1" venueId="venue-1" spots={[]} venues={[]} resumeTab={TAB as never} canOpenTabs />);
  await fire(tree, "venue-order-pad-item-i-1", "onPress");
  const [minus, plus] = ["minus", "plus"].map((one) => byId(tree, `venue-order-pad-line-${one}-i-1`) as Node & { parent: Node & { parent: Node } });
  type Style = { flexDirection?: string; flexWrap?: string; width?: number; flex?: number };
  const flat = (n: Node): Style => Object.assign({}, ...[n.props.style].flat(9).filter(Boolean) as object[]);
  const holds = (n: Node, one: Node): boolean => n.findAll((x) => x === one).length > 0;
  const row = tree.root.findAll((n) => typeof n.type === "string" && holds(n, minus) && holds(n, plus)).pop() as Node;
  expect(flat(row).flexDirection).toBe("row");
  expect(flat(row).flexWrap ?? "nowrap").toBe("nowrap");
  tree.unmount();
});
