/* eslint-disable import/first, @typescript-eslint/no-require-imports */
/**
 * Issue #5022 — a card refund of a phone order that didn't go through, in Orders.
 *
 * The real queue, card, order sheet, reads and mutation run on a real
 * QueryClient against a small server that keeps the database's own rules:
 * one request id is one try, and a try is refused when nothing is owed.
 */
// MINGLA-INVARIANT: I-5022-ORDER-REFUND-RETRY-ONE-ID | issue #5022 | One request id per attempt at sending an order's refund again. It is kept until the server answers, so a lost answer is asked about, never sent twice; only when that attempt has failed since, and money is still owed, does the same tap start a new one
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { id: string; brand_id: string; venue_id: string; created_at: string; refund_failed_minor: number; [k: string]: unknown }
type Loss = "answer" | "request" | null;
const mockDb = {
  rows: [] as Row[],
  older: false,
  tries: [] as string[],
  seen: new Set<string>(),
  bodies: [] as Record<string, unknown>[],
  lose: null as Loss,
};
const mockRead = () => {
  const has: ((r: Row) => boolean)[] = [];
  const orderBy: [string, { ascending: boolean; nullsFirst?: boolean }][] = [];
  let columns = "";
  let most = Infinity;
  const q: Record<string, unknown> = {
    select: (c: string) => { columns = c; return q; },
    eq: (k: string, v: unknown) => { has.push((r) => r[k] === v); return q; },
    gte: (k: string, v: string) => { has.push((r) => String(r[k]) >= v); return q; },
    or: (f: string) => {
      const m = /^created_at\.gte\.([^,]+),refund_failed_minor\.gt\.0,refund_checking\.is\.true$/.exec(f);
      if (m !== null) has.push((r) => r.created_at >= m[1] || r.refund_failed_minor > 0 || r.refund_checking === true);
      return q;
    },
    order: (k: string, o: { ascending: boolean; nullsFirst?: boolean }) => { orderBy.push([k, o]); return q; },
    limit: (n: number) => { most = n; return q; },
    not: () => q,
    returns: () => {
      const asks = columns.includes("refund_failed_minor");
      if (mockDb.older && asks) return Promise.resolve({ data: null, error: { code: "42703", message: "column does not exist" } });
      return Promise.resolve({
        data: mockDb.rows.filter((r) => has.every((f) => f(r))).sort((a, b) => {
          for (const [k, o] of orderBy) {
            const [x, y] = [a[k], b[k]] as (string | number | null)[];
            if (x === y) continue;
            // As Postgres: nulls come first when descending, unless told otherwise.
            if (x === null || y === null) return (x === null) === (o.nullsFirst ?? !o.ascending) ? -1 : 1;
            return (x < y) === o.ascending ? -1 : 1;
          }
          return 0;
        }).slice(0, most).map(({ refund_failed_minor, refund_checking, refund_card_closed, ...r }) => asks ? { ...r, refund_failed_minor, refund_checking, refund_card_closed } : r),
        error: null,
      });
    },
  };
  return q;
};
const mockRetry = (body: Record<string, unknown>): unknown => {
  mockDb.bodies.push(body);
  const lost = mockDb.lose;
  mockDb.lose = null;
  const dropped = { data: null, error: Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError" }) };
  if (lost === "request") return dropped;
  const row = mockDb.rows.find((r) => r.id === body.orderId) as Row;
  const id = String(body.clientRequestId);
  const replayed = mockDb.seen.has(id);
  if (!replayed && row.refund_failed_minor <= 0) {
    return { data: null, error: Object.assign(new Error("non-2xx"), { context: { json: () => Promise.resolve({ error: "order_refund_not_failed", message: "This refund is already sorted out." }) } }) };
  }
  if (!replayed && body.amountMinor !== row.refund_failed_minor) {
    return { data: null, error: Object.assign(new Error("non-2xx"), { context: { json: () => Promise.resolve({ error: "order_refund_amount_changed", message: "The amount to give back has changed. We've refreshed it." }) } }) };
  }
  if (!replayed) { mockDb.seen.add(id); mockDb.tries.push(id); row.refund_failed_minor = 0; }
  return lost === "answer" ? dropped
    : { data: { kind: "refund_retried", orderId: row.id, refundFailedMinor: row.refund_failed_minor, replayed }, error: null };
};
jest.mock("../../../services/supabase", () => ({
  supabase: {
    functions: { invoke: (_n: string, o: { body: Record<string, unknown> }) => Promise.resolve(mockRetry(o.body)) },
    from: () => mockRead(),
    rpc: jest.fn(),
    channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel: jest.fn(),
  },
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }) }));
jest.mock("expo-router", () => ({ __esModule: true, router: { push: jest.fn() } }));
jest.mock("lucide-react-native", () => ({ __esModule: true, ClipboardList: () => null, ChevronRight: () => null }));
let mockRank = 60;
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: mockRank }) }));
jest.mock("../../../hooks/useQrSpots", () => ({ useQrSpotVenues: () => ({ data: [] }), useQrSpots: () => ({ data: [] }) }));
jest.mock("../../../hooks/useVenueListings", () => ({ useVenueListing: () => ({ data: { claimStatus: "verified" } }) }));
jest.mock("../../../hooks/useVenueOrderTabs", () => ({ useVenueTabs: () => ({ data: [] }) }));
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
jest.mock("../../ui/Words", () => ({ Words: mockHost("Words") }));
// 1.3.1's own sheet: a scrolling body with the footer under it.
jest.mock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean }) => props.visible ? (mockHost("Sheet") as (p: unknown) => unknown)(props) : null,
}));
jest.mock("../../ui/SheetScrollLayout", () => ({
  ScrollRevealContext: (require("react") as typeof React).createContext(null),
  SheetScrollLayout: (props: { footer?: React.ReactNode; children?: React.ReactNode }) =>
    (mockHost("Scroll") as (p: unknown) => unknown)({ ...props, children: [props.children, props.footer] }),
}));
jest.mock("../orderPad/VenueOrderPadSheet", () => ({ VenueOrderPadSheet: () => null }));
jest.mock("../orderPad/VenueTabsCard", () => ({ VenueTabsCard: () => null }));
jest.mock("../stock/OrderSoldOutSection", () => ({ OrderSoldOutSection: () => null }));

import { VenueOrdersModule, type VenueOrdersModuleProps } from "../VenueOrdersModule";
import { fetchVenueOrders } from "../../../hooks/useVenueOrders";
import { flaggedOrders } from "../till/tillSoldOutModel";

interface Node { type: unknown; props: Record<string, unknown>; children: (Node | string)[]; findAll: (p: (n: Node) => boolean) => Node[] }
interface Tree { root: Node; unmount: () => void }
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const settle = (): Promise<void> => TestRenderer.act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const byId = (t: Tree, id: string): Node | undefined => t.root.findAll((n) => n.props.testID === id)[0];
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" ")).replace(/\u00a0/g, " ");

const ORDER = "33333333-5022-4333-8333-333333333333";
const RETRY = `till-refund-retry-${ORDER}`;
const WORDS = `till-refund-words-${ORDER}`;
const SHEET = "venue-order-detail-sheet";
const FAILED = "Refund didn’t go through";
const row = (over: Partial<Row> = {}): Row => ({
  id: ORDER, brand_id: "brand-1", venue_id: "venue-1", session_id: "s", fulfillment_status: "cancelled", payment_status: "paid",
  source: "qr", spot_label_at_order: "Table 7", pickup_code: null, zone_at_order: null, buyer_name: "Ada", currency: "USD",
  total_cents: 900, tip_cents: 0, created_at: new Date().toISOString(), acknowledged_at: null, acknowledged_by_user_id: null,
  ready_at: null, delivered_at: null, refund_requested_at: null, refund_decision: null, escalation_level: 0, sold_out: null,
  venue_order_items: [], refund_failed_minor: 900, refund_checking: false, refund_card_closed: false, ...over,
});

/** The server this update talks to is the one #5078 put live, not this branch's older copy. */
const live = (path: string): string =>
  (require("child_process") as typeof import("child_process")).execFileSync("git", ["show", `07936b4ebd:${path}`], { cwd: __dirname, encoding: "utf8", maxBuffer: 1 << 26 });

let client: QueryClient;
/** The next poll. */
const refresh = async (): Promise<void> => { await TestRenderer.act(async () => { await client.invalidateQueries(); }); await settle(); };
const mount = async (props: Partial<VenueOrdersModuleProps> = {}): Promise<Tree> => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <VenueOrdersModule brandId="brand-1" venueId="venue-1" initialOrderId={ORDER} {...props} />
      </QueryClientProvider>,
    );
  });
  await settle();
  await settle();
  return tree;
};
const tap = async (t: Tree, times = 1): Promise<void> => {
  const press = byId(t, RETRY)?.props.onPress as (() => void) | undefined;
  if (press === undefined) throw new Error("no Try the card again");
  await TestRenderer.act(async () => { for (let i = 0; i < times; i += 1) press(); });
  await settle();
};
const sheet = (t: Tree): string => { const n = byId(t, SHEET); return n === undefined ? "" : textOf(n); };

beforeEach(() => {
  mockRank = 60;
  Object.assign(mockDb, { rows: [row()], older: false, tries: [], seen: new Set(), bodies: [], lose: null });
});

test("#5022 another amount is owed than the screen said: nothing is sent, it shows the new one, and the next tap sends that", async () => {
  const t = await mount();
  (mockDb.rows[0] as Row).refund_failed_minor = 700;
  await tap(t);
  await settle();
  expect(mockDb.tries).toHaveLength(0);
  expect(sheet(t)).toContain("The amount to give back has changed. We've refreshed it.");
  expect(byId(t, WORDS)?.props.accessibilityLabel).toBe(`${FAILED}. The guest still needs their $7.00 back.`);
  await tap(t);
  expect(mockDb.bodies.map((b) => b.amountMinor)).toEqual([900, 700]);
  expect(mockDb.tries).toHaveLength(1);
  t.unmount();
});

describe("#5022 what Orders says", () => {
  test("the approved words, and one button", async () => {
    const t = await mount();
    expect(byId(t, WORDS)?.props.accessibilityLabel).toBe(`${FAILED}. The guest still needs their $9.00 back.`);
    expect(byId(t, RETRY)?.props.label).toBe("Try the card again");
    expect(byId(t, `till-refund-give-back-${ORDER}`)).toBeUndefined();
    expect(sheet(t)).not.toContain("nothing left to do");
    t.unmount();
  });

  test("it is found under Refunds, and its card says so", async () => {
    const t = await mount({ initialOrderId: null });
    await TestRenderer.act(async () => { (byId(t, "venue-orders-view-refunds")?.props.onPress as () => void)(); });
    expect(textOf(byId(t, `venue-order-refund-failed-flag-${ORDER}`) as Node)).toBe(FAILED);
    t.unmount();
  });

  test("it stays under Refunds however old it is, until the guest is paid", async () => {
    mockDb.rows = [row({ created_at: "2026-01-05T20:00:00.000Z" })];
    const t = await mount({ initialOrderId: null });
    await TestRenderer.act(async () => { (byId(t, "venue-orders-view-refunds")?.props.onPress as () => void)(); });
    expect(textOf(byId(t, `venue-order-refund-failed-flag-${ORDER}`) as Node)).toBe(FAILED);
    (mockDb.rows[0] as Row).refund_failed_minor = 0;
    await refresh();
    expect(byId(t, `venue-order-refund-failed-flag-${ORDER}`)).toBeUndefined();
    t.unmount();
  });

  test.each([
    ["seven minutes", 7, "7 min ago"],
    ["just under a day", 24 * 60 - 1, "1439 min ago"],
    ["a day", 24 * 60, "yesterday"],
    ["six days", 6 * 24 * 60, "6 days ago"],
  ])("an order placed %s ago says so, on its card and aloud", async (_age, minutes, says) => {
    mockDb.rows = [row({ created_at: new Date(Date.now() - minutes * 60_000 - 5_000).toISOString() })];
    const t = await mount({ initialOrderId: null });
    await TestRenderer.act(async () => { (byId(t, "venue-orders-view-refunds")?.props.onPress as () => void)(); });
    const card = byId(t, `venue-order-card-${ORDER}`) as Node;
    expect(textOf(card)).toContain(` ${says} `);
    expect(card.props.accessibilityLabel).toBe(`Order for Table 7, Canceled, ${says}`);
    t.unmount();
  });

  test("an old order still marked new shows under Refunds alone and is never counted as new", async () => {
    mockDb.rows = [row({ created_at: "2026-01-05T20:00:00.000Z", fulfillment_status: "placed", sold_out: true })];
    const t = await mount({ initialOrderId: null });
    const says = (view: string) => byId(t, `venue-orders-view-${view}`)?.props.accessibilityLabel;
    expect([says("new"), says("refunds")]).toEqual(["New orders, 0", "Refunds orders, 1"]);
    expect(textOf(t.root)).toContain("Every order at this venue, live.");
    expect(flaggedOrders(await fetchVenueOrders("brand-1", "venue-1"))).toEqual([]);
    t.unmount();
    // The same order from today is new, as ever.
    mockDb.rows = [row({ fulfillment_status: "placed", sold_out: true })];
    const today = await mount({ initialOrderId: null });
    expect(byId(today, "venue-orders-view-new")?.props.accessibilityLabel).toBe("New orders, 1");
    expect(flaggedOrders(await fetchVenueOrders("brand-1", "venue-1"))).toHaveLength(1);
    today.unmount();
  });

  test.each([["six days", 6, false], ["an hour", 1 / 24, true]])("an order still marked new after %s: says New %s", async (_age, days, isNew) => {
    mockDb.rows = [row({ created_at: new Date(Date.now() - days * 86_400_000).toISOString(), fulfillment_status: "placed" })];
    const t = await mount();
    await TestRenderer.act(async () => { (byId(t, "venue-orders-view-refunds")?.props.onPress as () => void)(); });
    const card = byId(t, `venue-order-card-${ORDER}`) as Node;
    expect(/\bNew\b/.test(textOf(card))).toBe(isNew);
    expect(/\bNew\b/.test(String(card.props.accessibilityLabel))).toBe(isNew);
    expect(/Status:\s+New\b/.test(textOf(byId(t, SHEET) as Node))).toBe(isNew);
    t.unmount();
  });

  test.each([
    ["stripe", 0], [null, 900], ["paystack", 0],
  ])("the provider (%s) has not answered: one sentence, no button that moves money, until it does", async (provider, owed) => {
    const words = "We’re still checking this refund with our payment partner. Don’t pay the guest again yet.";
    const open = { fulfillment_status: "placed", refund_requested_at: new Date().toISOString(), provider };
    mockDb.rows = [row({ ...open, refund_checking: true, refund_failed_minor: owed, created_at: "2026-01-05T20:00:00.000Z" }),
      ...Array.from({ length: 320 }, (_, i) => row({ id: `today-${i}`, created_at: new Date(Date.now() - i * 1000).toISOString(), refund_failed_minor: 0 }))];
    const t = await mount();
    expect(textOf(byId(t, WORDS) as Node)).toBe(words);
    await TestRenderer.act(async () => { (byId(t, "venue-orders-view-refunds")?.props.onPress as () => void)(); });
    expect(textOf(byId(t, `venue-order-refund-checking-flag-${ORDER}`) as Node)).toBe(words);
    for (const id of [RETRY, "venue-order-action-cancel", "venue-order-refund-decision", `venue-order-refund-failed-flag-${ORDER}`]) expect(byId(t, id)).toBeUndefined();
    // The kitchen carries on.
    expect(byId(t, "venue-order-action-acknowledge")).toBeDefined();
    mockDb.rows = [row({ ...open, refund_checking: false, refund_failed_minor: 900_000 })];
    await refresh();
    expect(sheet(t)).toContain(FAILED);
    for (const id of [RETRY, "venue-order-action-cancel", "venue-order-refund-decision"]) expect(byId(t, id)).toBeDefined();
    t.unmount();
  });

  test("a full list keeps the owed order, stays newest first and stays with its own venue", async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    mockDb.rows = [
      row({ created_at: "2026-01-05T20:00:00.000Z" }),
      row({ id: "other-venue", venue_id: "venue-2", created_at: "2026-01-05T20:00:00.000Z" }),
      row({ id: "other-brand", brand_id: "brand-2", created_at: "2026-01-05T20:00:00.000Z" }),
      row({ id: "old-settled", created_at: "2026-01-05T20:00:00.000Z", refund_failed_minor: 0 }),
      row({ id: "no-figure", created_at: at(400), refund_failed_minor: null as never }),
      ...Array.from({ length: 320 }, (_, i) => row({ id: `today-${i}`, created_at: at(i + 1), refund_failed_minor: 0 })),
    ];
    const ids = (await fetchVenueOrders("brand-1", "venue-1")).map((o) => o.id);
    expect(ids).toEqual([...Array.from({ length: 299 }, (_, i) => `today-${i}`), ORDER]);
    mockDb.older = true;
    const before = (await fetchVenueOrders("brand-1", "venue-1")).map((o) => o.id);
    expect(before).toEqual(Array.from({ length: 300 }, (_, i) => `today-${i}`));
  });

  test.each([
    ["a finance manager", 30, undefined, true, false],
    ["the owner", 60, true, true, false],
    ["venue staff given the right to refund", -1, true, true, false],
    ["a marketing manager", 20, undefined, false, true],
    ["a scanner", 10, false, false, true],
  ])("%s", async (_who, rank, canManageMoney, may, works) => {
    mockRank = rank;
    mockDb.rows = [row({ fulfillment_status: "placed" })];
    const t = await mount({ canManageMoney });
    expect(sheet(t)).toContain(FAILED);
    expect(byId(t, RETRY) !== undefined).toBe(may);
    if (works || rank < 0) expect(byId(t, "venue-order-action-acknowledge") !== undefined).toBe(works);
    t.unmount();
  });

  test("an older server: the queue loads as before, with none of it", async () => {
    mockDb.older = true;
    const t = await mount();
    expect(sheet(t)).toContain("Table 7");
    expect(sheet(t)).toContain("nothing left to do");
    expect(textOf(t.root)).not.toContain(FAILED);
    expect(byId(t, "venue-orders-retry")).toBeUndefined();
    t.unmount();
  });
});

describe("#5022 a card that takes no more money back", () => {
  const LINE = "This can’t go back on the card. Give it to the guest another way, then contact Mingla support to close it.";

  test("there is no button, what is owed stays, and the way forward is there", async () => {
    mockDb.rows = [row({ provider: "stripe", refund_card_closed: true })];
    const t = await mount();
    expect(byId(t, RETRY)).toBeUndefined();
    expect(sheet(t)).toContain(LINE);
    expect(byId(t, WORDS)?.props.accessibilityLabel).toBe(`${FAILED}. The guest still needs their $9.00 back. ${LINE}`);
    t.unmount();
  });

  test("with nothing owed it says nothing", async () => {
    mockDb.rows = [row({ provider: "stripe", refund_card_closed: true, refund_failed_minor: 0 })];
    const t = await mount();
    expect(textOf(t.root)).not.toContain("go back on the card");
    t.unmount();
  });

  test("it is what the server answers to a try from an older app", () => {
    expect(live("supabase/functions/venue-order-staff/index.ts")).toContain(`"${LINE.replace("’", "'")}"`);
  });
});

describe("#5022 too little for the card", () => {
  const LINE = "This is too small to go back on the card. Give it to the guest another way, then contact Mingla support to close it.";
  const naira = (over: Partial<Row> = {}): Row => row({ currency: "NGN", provider: "paystack", refund_failed_minor: 4_999, ...over });

  test("under Paystack's least amount there is no button, and the way forward is there at once", async () => {
    mockDb.rows = [naira()];
    const t = await mount();
    expect(byId(t, RETRY)).toBeUndefined();
    expect(sheet(t)).toContain(LINE);
    expect(byId(t, WORDS)?.props.accessibilityLabel).toBe(`${FAILED}. The guest still needs their \u20a649.99 back. ${LINE}`);
    t.unmount();
  });

  test.each([
    ["exactly Paystack's least amount", naira({ refund_failed_minor: 5_000 })],
    ["a small Stripe refund", row({ provider: "stripe", refund_failed_minor: 100 })],
    ["an order with no provider on it", row({ provider: null, refund_failed_minor: 100 })],
  ])("%s: the card can be tried again, as before", async (_what, one) => {
    mockDb.rows = [one];
    const t = await mount();
    expect(byId(t, RETRY)?.props.label).toBe("Try the card again");
    expect(sheet(t)).not.toContain("too small");
    t.unmount();
  });

  test("someone who may not refund there isn't told to give money", async () => {
    mockRank = 20;
    mockDb.rows = [naira()];
    const t = await mount();
    expect(sheet(t)).toContain(FAILED);
    expect(sheet(t)).not.toContain("too small");
    t.unmount();
  });

  test("it is word for word what the server answers to a try, and the server has the same least amount", () => {
    const server = (file: string) => live(`supabase/functions/${file}`);
    expect(server("venue-order-staff/index.ts")).toContain(`"${LINE}"`);
    expect(server("_shared/paystackRefunds.ts")).toContain("offering-rendering/paystackRefundMinimum.ts");
  });
});

describe("#5022 Try the card again", () => {
  test("two taps at once send it once, and then it says it was sent", async () => {
    const t = await mount();
    await tap(t, 2);
    expect(mockDb.bodies).toEqual([{ action: "refund_retry", orderId: ORDER, amountMinor: 900, clientRequestId: mockDb.tries[0] }]);
    expect(mockDb.tries[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(byId(t, WORDS)?.props.accessibilityLabel).toBe("Refund sent, $9.00. It can take a few days to reach the guest.");
    expect(byId(t, RETRY)).toBeUndefined();
    t.unmount();
  });

  test("no answer, and the request never arrived: the same id is sent, once", async () => {
    const t = await mount();
    mockDb.lose = "request";
    await tap(t);
    expect(textOf(byId(t, "venue-order-detail-error") as Node)).toBe("That didn't go through. Try again.");
    await tap(t);
    expect(mockDb.bodies[1]?.clientRequestId).toBe(mockDb.bodies[0]?.clientRequestId);
    expect(mockDb.tries).toHaveLength(1);
    expect(sheet(t)).toContain("Refund sent, $9.00");
    t.unmount();
  });

  test("a lost answer, then the card refused it again: one tap asks about the old try, then starts one new one", async () => {
    const t = await mount();
    mockDb.lose = "answer";
    await tap(t);
    // The order itself says the money is on its way, so that is what is said.
    expect(sheet(t)).toContain("Refund sent, $9.00");
    expect(byId(t, "venue-order-detail-error")).toBeUndefined();
    (mockDb.rows[0] as Row).refund_failed_minor = 900;
    await refresh();
    await tap(t);
    expect(mockDb.bodies).toHaveLength(3);
    expect(mockDb.bodies[1]?.clientRequestId).toBe(mockDb.bodies[0]?.clientRequestId);
    expect(mockDb.bodies[2]?.clientRequestId).not.toBe(mockDb.bodies[0]?.clientRequestId);
    expect(mockDb.tries).toHaveLength(2);
    t.unmount();
  });

  test("sorted out somewhere else: the server's own words, and the button goes", async () => {
    const t = await mount();
    (mockDb.rows[0] as Row).refund_failed_minor = 0;
    await tap(t);
    expect(textOf(byId(t, "venue-order-detail-error") as Node)).toBe("This refund is already sorted out.");
    expect(byId(t, RETRY)).toBeUndefined();
    expect(mockDb.tries).toHaveLength(0);
    t.unmount();
  });
});

describe("#5022 the alert's order", () => {
  test("opens however old it is, and can be sorted out there", async () => {
    mockDb.rows = [row({ created_at: "2026-01-05T20:00:00.000Z" })];
    const t = await mount();
    expect(sheet(t)).toContain("The guest still needs their $9.00 back.");
    await tap(t);
    expect(sheet(t)).toContain("Refund sent, $9.00");
    t.unmount();
  });

  test.each([["gone", []], ["another venue's", [row({ venue_id: "venue-2" })]]])("one that is %s opens nothing, and says so", async (_why, rows) => {
    mockDb.rows = rows as Row[];
    const t = await mount();
    expect(byId(t, SHEET)).toBeUndefined();
    expect(textOf(byId(t, "venue-orders-scope-error") as Node)).toBe("That order isn't in this list any more.");
    t.unmount();
  });
});

describe("#5022 the 1.3.1 order sheet keeps its buttons in reach", () => {
  const placed = (): Row => row({ fulfillment_status: "placed", refund_failed_minor: 0, refund_requested_at: new Date().toISOString() });
  const size = require("react-native") as { useWindowDimensions: () => { width: number; height: number; fontScale: number; scale: number } };
  const cancel = "venue-order-action-cancel";
  const pinned = (t: Tree): boolean => t.root.findAll((n) => n.type === "Scroll")[0]?.props.footer !== null;

  test.each([
    ["at the usual text size they are pinned under the scrolling order", 1, true],
    ["with large text on a small phone they scroll with it, so none is squeezed out", 3.1, false],
  ])("%s", async (_what, fontScale, isPinned) => {
    const was = size.useWindowDimensions;
    size.useWindowDimensions = () => ({ width: 320, height: 568, fontScale, scale: 2 });
    try {
      mockDb.rows = [placed()];
      const t = await mount();
      expect(byId(t, cancel)).toBeDefined();
      expect(pinned(t)).toBe(isPinned);
      t.unmount();
    } finally {
      size.useWindowDimensions = was;
    }
  });
});
