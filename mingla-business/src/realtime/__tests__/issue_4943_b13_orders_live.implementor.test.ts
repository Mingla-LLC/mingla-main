/**
 * #4943 B13 group 3 — the Host orders feed's private event:<id>:host broadcast side
 * (./ordersLive.ts, wired in ./ordersFeed.ts) beside the #4888 postgres_changes channel, with the
 * real feed and React Query cache and Supabase faked.
 *
 *   H1  dedupe: a change both paths deliver is ONE flush (one read per key), in either order and
 *       across the 5 s flush window
 *   H2  catch-up: every join and rejoin of an event topic re-reads that event (one throttled flush)
 *   H3  out of order: deleted-before-created and stale ops for several events still end in one
 *       flush that re-reads exactly the touched events
 *   H4  joins are gated on known access: only events the server check returns are joined (at most
 *       ORDERS_LIVE_MAX_EVENTS); an explicit denial stops that event for good; transient join
 *       errors back off 5 s, 15 s, 60 s, 300 s
 *   H5  logout (SIGNED_OUT) leaves every event topic at once; the last leave closes them too
 *   H6  flag OFF: no event topic is joined, postgres_changes still flushes; OFF on a rejoin closes
 *   H7  the channels are private, setAuth runs before the first join, and analytics get counts only
 *   H9  the 20-event cap keeps a live event however old it is: live first, then the soonest
 *   H10 a failed access check is asked again after 5 s, 15 s, 60 s, then every 5 min, with no
 *       event-set change (the tester's probe)
 *   H11 a denial after a successful join stops that event for good
 *   H8  I-4888 single feed: one orders feed per account however many subscribers; the broadcast
 *       side rides it (one event topic per event, no per-hook channel)
 *
 * Fails on revert: drop the echo check in ordersLive note() (H1), the SUBSCRIBED onCatchUp (H2),
 * the canReceive filter or the denial stop (H4), stopAllOrdersLive on SIGNED_OUT (H5), or the
 * isEnabled read (H6).
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QueryClient, QueryObserver } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");

const ACC = "49430000-0000-4000-b130-0000000000a1";
const B1 = "49430000-0000-4000-b130-0000000000b1";
const E = (n: number): string => `49430000-0000-4000-b130-${n.toString(16).padStart(12, "0")}`;
const O = (n: number): string => `0d000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

type Handler = (payload: unknown) => void;
interface FakeChannel {
  topic: string;
  opts: unknown;
  bindings: { type: string; filter: Record<string, unknown>; handler: Handler }[];
  status?: (s: string, err?: Error) => void;
  removed: boolean;
}

const fake = {
  flag: true as boolean | null,
  /** The events the server says this person may hear (null: every asked one). */
  allowed: null as string[] | null,
  rpcCalls: [] as string[][],
  rpcFails: false,
  channels: [] as FakeChannel[],
  setAuth: [] as (string | null)[],
  authListeners: [] as ((event: string, session: { access_token: string } | null) => void)[],
  order: [] as string[],
};

jest.mock("../../services/supabase", () => ({
  supabase: {
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) b[m] = () => b;
      b.maybeSingle = async () => ({ data: fake.flag === null ? null : { is_enabled: fake.flag }, error: null });
      return b;
    },
    rpc: async (_fn: string, args: { p_event_ids: string[] }) => {
      fake.rpcCalls.push([...args.p_event_ids]);
      if (fake.rpcFails) return { data: null, error: new Error("timeout") };
      const allowed = fake.allowed;
      return { data: args.p_event_ids.filter((id) => allowed === null || allowed.includes(id)), error: null };
    },
    channel: (topic: string, opts?: unknown) => {
      const existing = fake.channels.find((c) => c.topic === topic && !c.removed);
      if (existing) return chanApi(existing);
      const ch: FakeChannel = { topic, opts, bindings: [], removed: false };
      fake.channels.push(ch);
      fake.order.push(`open ${topic}`);
      return chanApi(ch);
    },
    removeChannel: async (api: { __ch: FakeChannel }) => {
      api.__ch.removed = true;
      fake.order.push(`close ${api.__ch.topic}`);
      return "ok";
    },
    realtime: {
      setAuth: async (token: string | null) => {
        fake.order.push("setAuth");
        fake.setAuth.push(token);
      },
    },
    auth: {
      getSession: async () => ({ data: { session: { access_token: "first-token" } }, error: null }),
      onAuthStateChange: (cb: (event: string, session: { access_token: string } | null) => void) => {
        fake.authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
  },
}));

function chanApi(ch: FakeChannel) {
  const api = {
    __ch: ch,
    on: (type: string, filter: Record<string, unknown>, handler: Handler) => {
      ch.bindings.push({ type, filter, handler });
      return api;
    },
    subscribe: (cb?: (s: string, err?: Error) => void) => {
      ch.status = cb;
      return api;
    },
  };
  return api;
}

const captured: { event: string; props: Record<string, unknown> }[] = [];
jest.mock("../../services/postHogService", () => ({
  postHogService: {
    capture: (event: string, props: Record<string, unknown>) => captured.push({ event, props }),
  },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({ reportNonFatal: () => undefined }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const feed = require("../ordersFeed") as typeof import("../ordersFeed");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const core = require("../ordersLive") as typeof import("../ordersLive");

const hostTopics = (): FakeChannel[] => fake.channels.filter((c) => !c.removed && c.topic.endsWith(":host"));
const ordersChannels = (): FakeChannel[] =>
  fake.channels.filter((c) => !c.removed && c.bindings.some((b) => b.filter.table === "orders"));
const topicOf = (eventId: string): FakeChannel | undefined => hostTopics().find((c) => c.topic === `event:${eventId}:host`);
const broadcast = (eventId: string, event: string, payload: unknown): void => {
  const ch = topicOf(eventId);
  if (!ch) throw new Error(`no channel for ${eventId}`);
  for (const b of ch.bindings) if (b.type === "broadcast") b.handler({ event, payload });
};
const postgres = (eventId: string, orderId: string | null): void => {
  for (const ch of ordersChannels()) {
    for (const b of ch.bindings) b.handler({ new: orderId === null ? { event_id: eventId } : { id: orderId, event_id: eventId }, old: {} });
  }
};

const tick = async (ms: number): Promise<void> => {
  await jest.advanceTimersByTimeAsync(ms);
};

let reads: Record<string, number>;
let client: InstanceType<typeof QueryClient>;
const eventOrdersKey = (id: string) => ["event-orders", id] as const;

const watch = (eventId: string): void => {
  new QueryObserver(client, {
    queryKey: [...eventOrdersKey(eventId)],
    queryFn: async () => {
      reads[eventId] = (reads[eventId] ?? 0) + 1;
      return [];
    },
    staleTime: 60_000,
  }).subscribe(() => undefined);
};

type Ev = { eventId: string; brandId: string; status?: string; nextStartAt?: string | null };
let meta: Record<string, Partial<Ev>> = {};
const join = (events: string[]) =>
  feed.subscribeOrdersFeed(ACC, {
    queryClient: client,
    eventOrdersKey,
    brandId: B1,
    loadEvents: async () => events.map((eventId): Ev => ({ eventId, brandId: B1, ...meta[eventId] })),
  });

/** Subscribes, lets the feed load its events, the server check answer and the joins settle. */
const mount = async (events: string[]): Promise<() => void> => {
  for (const e of events) watch(e);
  const leave = join(events);
  await tick(50);
  for (const e of events) reads[e] = 0;
  return leave;
};

beforeEach(() => {
  jest.useFakeTimers();
  feed.__resetOrdersFeedsForTests();
  fake.flag = true;
  fake.allowed = null;
  fake.rpcCalls = [];
  fake.rpcFails = false;
  fake.channels = [];
  fake.setAuth = [];
  fake.order = [];
  captured.length = 0;
  reads = {};
  meta = {};
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  feed.__resetOrdersFeedsForTests();
  client.clear();
  jest.useRealTimers();
});

describe("#4943 B13 orders: the Host feed's private event:<id>:host side", () => {
  test("H1 dedupe: a change both paths deliver is one flush, in either order and across the flush window", async () => {
    const leave = await mount([E(1)]);
    const ch = topicOf(E(1))!;
    ch.status?.("SUBSCRIBED");
    await tick(core.ORDERS_LIVE_SETTLE_MS); // the join's catch-up flush settles
    reads[E(1)] = 0;

    // broadcast first, postgres echo 4 s later (inside the window): one flush.
    broadcast(E(1), "order_changed", { order_id: O(1), event_id: E(1), op: "created" });
    await tick(4_000);
    postgres(E(1), O(1));
    await tick(feed.ORDERS_FEED_FLUSH_MS * 3);
    expect(reads[E(1)]).toBe(1);

    // postgres first, broadcast echo after the flush already ran: still one read.
    postgres(E(1), O(2));
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads[E(1)]).toBe(2);
    broadcast(E(1), "order_changed", { order_id: O(2), event_id: E(1), op: "updated" });
    await tick(feed.ORDERS_FEED_FLUSH_MS * 3);
    expect(reads[E(1)]).toBe(2);
    leave();
  });

  test("H2 catch-up: every join and rejoin of an event topic re-reads that event once", async () => {
    const leave = await mount([E(1), E(2)]);
    topicOf(E(1))!.status?.("SUBSCRIBED");
    topicOf(E(2))!.status?.("SUBSCRIBED");
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    // both joins in one throttled flush
    expect(reads).toEqual({ [E(1)]: 1, [E(2)]: 1 });
    // a gap, then a rejoin of E(2) only
    topicOf(E(2))!.status?.("CHANNEL_ERROR");
    topicOf(E(2))!.status?.("SUBSCRIBED");
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads).toEqual({ [E(1)]: 1, [E(2)]: 2 });
    leave();
  });

  test("H3 out of order: stale and reordered ops for several events end in one flush of exactly those events", async () => {
    const leave = await mount([E(1), E(2), E(3)]);
    for (const e of [E(1), E(2), E(3)]) topicOf(e)!.status?.("SUBSCRIBED");
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    for (const e of [E(1), E(2), E(3)]) reads[e] = 0;
    broadcast(E(2), "order_changed", { order_id: O(9), event_id: E(2), op: "deleted" });
    broadcast(E(1), "order_changed", { order_id: O(8), event_id: E(1), op: "updated" });
    broadcast(E(2), "order_changed", { order_id: O(9), event_id: E(2), op: "created" });
    broadcast(E(1), "order_changed", { order_id: O(7), event_id: E(1), op: "created" });
    // a payload naming another event than its topic is not this channel's to apply
    broadcast(E(1), "order_changed", { order_id: O(6), event_id: E(3), op: "created" });
    // not an order event
    broadcast(E(1), "roster_changed", { order_id: O(5) });
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads).toEqual({ [E(1)]: 1, [E(2)]: 1, [E(3)]: 0 });
    leave();
  });

  test("H4 joins only events the server check allows; a denial stops that event; transient errors back off", async () => {
    fake.allowed = [E(1), E(2)];
    const many = Array.from({ length: 30 }, (_, i) => E(i + 1));
    const leave = await mount(many);
    // at most ORDERS_LIVE_MAX_EVENTS asked, the newest first; only the allowed joined
    expect(fake.rpcCalls[fake.rpcCalls.length - 1]).toEqual(many.slice(0, core.ORDERS_LIVE_MAX_EVENTS));
    expect(hostTopics().map((c) => c.topic).sort()).toEqual([`event:${E(1)}:host`, `event:${E(2)}:host`]);
    // explicit denial on E(2): closed, never retried
    topicOf(E(2))!.status?.("CHANNEL_ERROR", new Error("Unauthorized: You do not have permissions to read from this Channel topic"));
    await tick(400_000);
    expect(topicOf(E(2))).toBeUndefined();
    // the event set changes (a new event on top): the denied event is not asked about again
    fake.allowed = [E(1), E(2), E(50)];
    many.unshift(E(50));
    feed.setOrdersFeedBrands(ACC, [B1], 2);
    await tick(50);
    expect(fake.rpcCalls[fake.rpcCalls.length - 1]).not.toContain(E(2));
    expect(topicOf(E(50))).toBeDefined();
    expect(topicOf(E(2))).toBeUndefined();
    // transient errors on E(1): three failed first joins close it; retried after 5 s
    const first = topicOf(E(1))!;
    for (let i = 0; i < 3; i += 1) first.status?.("CHANNEL_ERROR", new Error("timeout"));
    expect(first.removed).toBe(true);
    await tick(4_900);
    expect(topicOf(E(1))).toBeUndefined();
    await tick(200);
    const second = topicOf(E(1))!;
    expect(second).toBeDefined();
    for (let i = 0; i < 3; i += 1) second.status?.("CHANNEL_ERROR", new Error("timeout"));
    await tick(14_900);
    expect(topicOf(E(1))).toBeUndefined();
    await tick(200);
    expect(topicOf(E(1))).toBeDefined();
    // an unreadable access check joins nothing new
    feed.__resetOrdersFeedsForTests();
    fake.channels = [];
    fake.rpcFails = true;
    const leave2 = await mount([E(40)]);
    expect(hostTopics()).toEqual([]);
    leave2();
    leave();
  });

  test("H5 logout leaves every event topic at once; the last leave closes them too", async () => {
    const leave = await mount([E(1), E(2)]);
    expect(hostTopics()).toHaveLength(2);
    for (const cb of fake.authListeners) cb("SIGNED_OUT", null);
    await tick(0);
    expect(hostTopics()).toHaveLength(0);
    // a broadcast arriving on a stale handler does nothing
    postgres(E(1), O(1));
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads[E(1)]).toBe(1); // postgres_changes still works until the hooks unmount
    leave();
    await tick(feed.ORDERS_FEED_RELEASE_GRACE_MS + 100);
    expect(ordersChannels()).toHaveLength(0);

    // the last leave (no sign-out) closes the event topics too
    const leave2 = await mount([E(3)]);
    expect(hostTopics()).toHaveLength(1);
    leave2();
    await tick(feed.ORDERS_FEED_RELEASE_GRACE_MS + 100);
    expect(hostTopics()).toHaveLength(0);
  });

  test("H6 flag OFF: no event topic, postgres_changes still flushes; OFF read on a rejoin closes them", async () => {
    fake.flag = false;
    const leave = await mount([E(1)]);
    expect(hostTopics()).toHaveLength(0);
    expect(fake.rpcCalls).toEqual([]);
    expect(ordersChannels()).toHaveLength(1);
    postgres(E(1), O(1));
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads[E(1)]).toBe(1);
    leave();
    await tick(feed.ORDERS_FEED_RELEASE_GRACE_MS + 100);

    fake.flag = true;
    const leave2 = await mount([E(2)]);
    const ch = topicOf(E(2))!;
    ch.status?.("SUBSCRIBED");
    fake.flag = false;
    ch.status?.("SUBSCRIBED");
    await tick(10);
    expect(hostTopics()).toHaveLength(0);
    leave2();
  });

  test("H7 private channels, setAuth before the first join, counts-only analytics", async () => {
    const leave = await mount([E(1)]);
    const ch = topicOf(E(1))!;
    expect(ch.opts).toEqual({ config: { private: true } });
    expect(fake.order.indexOf("setAuth")).toBeLessThan(fake.order.indexOf(`open event:${E(1)}:host`));
    expect(fake.setAuth).toEqual(["first-token"]);
    for (const cb of fake.authListeners) cb("TOKEN_REFRESHED", { access_token: "second-token" });
    await tick(0);
    expect(fake.setAuth).toContain("second-token");
    ch.status?.("SUBSCRIBED");
    broadcast(E(1), "order_changed", { order_id: O(1), event_id: E(1), op: "created" });
    postgres(E(1), O(1));
    postgres(E(1), O(2)); // the broadcast never came: a miss
    await tick(core.ORDERS_LIVE_REPORT_EVERY_MS);
    const report = captured.find((c) => c.event === core.ORDERS_LIVE_SIDE_BY_SIDE_EVENT)!;
    expect(report.props.group).toBe("orders");
    expect(report.props.app).toBe("host");
    for (const [k, v] of Object.entries(report.props)) {
      if (k !== "group" && k !== "app") expect(typeof v).toBe("number");
    }
    expect(JSON.stringify(report.props)).not.toMatch(/0d000000|49430000/);
    expect(report.props.items).toBe(2);
    expect(report.props.both_paths).toBe(1);
    expect(report.props.broadcast_missed).toBe(1);
    leave();
  });

  test("H8 I-4888 single feed: 17 subscribers share one orders channel and one topic per event", async () => {
    watch(E(1));
    watch(E(2));
    const leaves = Array.from({ length: 17 }, () => join([E(1), E(2)]));
    await tick(50);
    expect(ordersChannels()).toHaveLength(1);
    expect(hostTopics().map((c) => c.topic).sort()).toEqual([`event:${E(1)}:host`, `event:${E(2)}:host`]);
    expect(fake.channels.filter((c) => c.topic.endsWith(":host"))).toHaveLength(2);
    // one broadcast change -> one read, however many subscribers
    reads[E(1)] = 0;
    broadcast(E(1), "order_changed", { order_id: O(3), event_id: E(1), op: "created" });
    await tick(feed.ORDERS_FEED_FLUSH_MS + 100);
    expect(reads[E(1)]).toBe(1);
    for (const l of leaves) l();
  });

  test("H9 the 20-event cap keeps a live event however old it is: live first, then the soonest", async () => {
    // 29 events, newest first; the live one (E(29)) is the oldest, and E(28) starts soonest.
    const events = Array.from({ length: 29 }, (_, i) => E(i + 1));
    for (const [i, e] of events.entries()) {
      meta[e] = { status: "scheduled", nextStartAt: new Date(Date.UTC(2027, 0, 1 + 29 - i)).toISOString() };
    }
    meta[E(29)] = { status: "live", nextStartAt: null };
    meta[E(28)] = { status: "scheduled", nextStartAt: new Date(Date.UTC(2026, 11, 31)).toISOString() };
    const leave = await mount(events);
    const asked = fake.rpcCalls[fake.rpcCalls.length - 1];
    expect(asked).toHaveLength(core.ORDERS_LIVE_MAX_EVENTS);
    expect(asked[0]).toBe(E(29));
    expect(asked[1]).toBe(E(28));
    expect(topicOf(E(29))).toBeDefined();
    // the farthest-away scheduled events are the ones left to postgres_changes
    expect(asked).not.toContain(E(1));
    expect(feed.ordersLiveEventOrder([
      { eventId: "a", brandId: B1, status: "scheduled", nextStartAt: "2027-01-02T00:00:00Z" },
      { eventId: "b", brandId: B1, status: "scheduled", nextStartAt: null },
      { eventId: "c", brandId: B1, status: "live" },
      { eventId: "d", brandId: B1, status: "scheduled", nextStartAt: "2027-01-01T00:00:00Z" },
    ])).toEqual(["c", "d", "a", "b"]);
    leave();
  });

  test("H10 a failed access check is retried with back-off, with no event-set change (tester probe)", async () => {
    let calls = 0;
    const opened: string[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const live = core.createOrdersHostLive({
      isEnabled: async () => true,
      canReceive: async (ids) => {
        calls += 1;
        if (calls <= 3) throw new Error("network");
        return ids;
      },
      prepareAuth: async () => undefined,
      openChannel: (t) => {
        opened.push(t);
        return () => undefined;
      },
      onOrderChange: () => undefined,
      onCatchUp: () => undefined,
      report: () => undefined,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: () => undefined,
    });
    live.start();
    live.setEvents(["e1", "e2"]);
    await tick(0);
    const waits: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      expect(opened).toHaveLength(0);
      const next = timers.splice(0).find((t) => t.ms !== core.ORDERS_LIVE_REPORT_EVERY_MS)!;
      waits.push(next.ms);
      next.fn();
      await tick(0);
    }
    expect(waits).toEqual([5_000, 15_000, 60_000]);
    expect(calls).toBe(4);
    expect(opened.sort()).toEqual(["event:e1:host", "event:e2:host"]);
    live.stop();
  });

  test("H11 a denial after a successful join stops that event for good", async () => {
    const events = [E(1)];
    const leave = await mount(events);
    const ch = topicOf(E(1))!;
    ch.status?.("SUBSCRIBED");
    ch.status?.("CHANNEL_ERROR", new Error("Unauthorized: You do not have permissions to read from this Channel topic"));
    expect(topicOf(E(1))).toBeUndefined();
    await tick(400_000);
    expect(topicOf(E(1))).toBeUndefined();
    // the event set changes: the denied event is not asked about again
    events.push(E(2));
    feed.setOrdersFeedBrands(ACC, [B1], 3);
    await tick(50);
    expect(fake.rpcCalls[fake.rpcCalls.length - 1]).toEqual([E(2)]);
    expect(topicOf(E(1))).toBeUndefined();
    leave();
  });
});
