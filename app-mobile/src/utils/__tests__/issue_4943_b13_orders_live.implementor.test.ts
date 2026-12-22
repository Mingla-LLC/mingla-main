// Issue #4943 B13 group 3 — the Explorer orders live-update manager (my orders, tickets and passes
// on the private user:<uid> topic beside postgres_changes).
//
// MINGLA-INVARIANT: I-ORDERS-LIVE-CATCHUP | issue #4943 | every join and rejoin of the private
//   user topic re-reads my orders, tickets and passes; a burst of changes is one debounced re-read
//   that restarts on every event and every (re)join; a change both paths deliver is applied once.
// MINGLA-INVARIANT: I-ORDERS-LIVE-KILL-SWITCH | issue #4943 | feature flag realtime_broadcast_orders
//   = false means no listener; sign-out leaves the topic; analytics get counts only.
//
// FAILS-ON-REVERT: drop the SUBSCRIBED catch-up and T2 fails; make the debounce first-wins and T4
// fails; drop the echo check in note() and T1 fails; ignore isEnabled and T5 fails; drop
// closeAll() from stop and T6 fails; trust the payload instead of re-reading and T3 fails; let a
// notification or Chats-list event through and T7 fails; put an id in the report and T8 fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ORDERS_LIVE_ALL_KINDS,
  ORDERS_LIVE_DEBOUNCE_MS,
  ORDERS_LIVE_REPORT_EVERY_MS,
  ORDERS_LIVE_SIDE_BY_SIDE_EVENT,
  acquireOrdersLive,
  createOrdersLive,
  currentOrdersLive,
  notePostgresOrdersChange,
  ordersLiveListsFor,
  stopOrdersLive,
  type OrdersLiveDeps,
  type OrdersLiveKind,
} from "../ordersLive.ts";
import { createUserTopicHub } from "../userTopicHub.ts";

const ME = "a0000000-0000-4000-8000-0000000000a1";
const O1 = "0d000000-0000-4000-8000-000000000001";
const O2 = "0d000000-0000-4000-8000-000000000002";
const T1 = "7c000000-0000-4000-8000-000000000001";
const P1 = "9a000000-0000-4000-8000-000000000001";

interface Rig {
  deps: OrdersLiveDeps;
  emit: (event: string, payload: unknown) => void;
  status: (s: string) => void;
  advance: (ms: number) => Promise<void>;
  setFlag: (on: boolean) => void;
  opened: string[];
  closed: number;
  refreshes: { kinds: OrdersLiveKind[]; reason: string }[];
  reports: { event: string; props: Record<string, string | number> }[];
  /** The server's truth the lists read on refresh: kind -> rows. */
  server: Map<OrdersLiveKind, Map<string, string>>;
  /** What the app shows, as last read from the server. */
  shown: Map<OrdersLiveKind, Map<string, string>>;
  tokenListeners: number;
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function makeRig(): Rig {
  let time = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let flag = true;
  let onMessage: ((event: string, payload: unknown) => void) | null = null;
  let onStatus: ((status: string) => void) | null = null;
  const rig: Rig = {
    deps: undefined as unknown as OrdersLiveDeps,
    emit: (e, p) => onMessage?.(e, p),
    status: (s) => onStatus?.(s),
    advance: async (ms) => {
      const end = time + ms;
      await flush();
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        time = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await flush();
      }
      time = end;
      await flush();
    },
    setFlag: (on) => {
      flag = on;
    },
    opened: [],
    closed: 0,
    refreshes: [],
    reports: [],
    server: new Map(ORDERS_LIVE_ALL_KINDS.map((k) => [k, new Map<string, string>()])),
    shown: new Map(ORDERS_LIVE_ALL_KINDS.map((k) => [k, new Map<string, string>()])),
    tokenListeners: 0,
  };
  rig.deps = {
    userId: ME,
    isEnabled: () => Promise.resolve(flag),
    prepareAuth: () => Promise.resolve(),
    subscribeTokenRefresh: () => {
      rig.tokenListeners += 1;
      return () => {
        rig.tokenListeners -= 1;
      };
    },
    setAuthToken: () => undefined,
    openChannel: (topic, m, s) => {
      rig.opened.push(topic);
      onMessage = m;
      onStatus = s;
      return () => {
        rig.closed += 1;
        onMessage = null;
        onStatus = null;
      };
    },
    refresh: (kinds, reason) => {
      rig.refreshes.push({ kinds: [...kinds], reason });
      // The app re-reads each list through its own RLS'd query: the server is the truth.
      for (const k of kinds) rig.shown.set(k, new Map(rig.server.get(k)));
    },
    report: (event, props) => rig.reports.push({ event, props }),
    now: () => time,
    setTimer: (fn, ms) => {
      const id = nextTimer;
      nextTimer += 1;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };
  return rig;
}

async function started(rig: Rig) {
  const live = createOrdersLive(rig.deps);
  live.start();
  await rig.advance(0);
  return live;
}

Deno.test("T1 dedupe: a change both paths deliver is applied once, in either order", async () => {
  const rig = makeRig();
  const live = await started(rig);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  rig.refreshes.length = 0;

  // postgres first: it applies; the broadcast echo does not re-read.
  assertEquals(live.notePostgres("order", O1), true);
  rig.emit("order_changed", { order_id: O1, event_id: "e", op: "updated" });
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS * 2);
  assertEquals(rig.refreshes.length, 0);

  // broadcast first: it re-reads once; the postgres echo is told not to apply.
  rig.emit("ticket_changed", { ticket_id: T1, order_id: O1, op: "updated" });
  assertEquals(live.notePostgres("ticket", T1), false);
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes, [{ kinds: ["ticket"], reason: "change" }]);

  // a LATER change of the same row on the same path is applied again.
  assertEquals(live.notePostgres("ticket", T1), true);
  live.stop();
});

Deno.test("T2 catch-up: every join and rejoin re-reads all three lists; a rejoin re-reads the kill switch", async () => {
  const rig = makeRig();
  const live = await started(rig);
  assertEquals(rig.opened, [`user:${ME}`]);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes, [{ kinds: ["order", "ticket", "pass"], reason: "catchup" }]);
  // a gap: a pass was approved while the socket was away; the rejoin reads it.
  rig.server.get("pass")!.set(P1, "approved");
  rig.status("CHANNEL_ERROR");
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes.length, 2);
  assertEquals(rig.refreshes[1].reason, "catchup");
  assertEquals(rig.shown.get("pass")!.get(P1), "approved");
  // OFF reaches a running app on its next rejoin.
  rig.setFlag(false);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(live.state().off, true);
  assertEquals(rig.closed, 1);
  live.stop();
});

Deno.test("T3 out of order: events in any order end in one read of the server's truth", async () => {
  const rig = makeRig();
  const live = await started(rig);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  rig.refreshes.length = 0;
  // Server: O2 paid, O1 refunded, ticket used, pass gone. Events arrive deleted-before-created,
  // newest before oldest, and with a stale op that the payload claims.
  rig.server.get("order")!.set(O1, "refunded").set(O2, "paid");
  rig.server.get("ticket")!.set(T1, "used");
  rig.emit("pass_changed", { rsvp_id: P1, op: "deleted" });
  rig.emit("order_changed", { order_id: O2, op: "created" });
  rig.emit("ticket_changed", { ticket_id: T1, op: "updated" });
  rig.emit("order_changed", { order_id: O1, op: "created" }); // stale: O1 was refunded since
  rig.emit("pass_changed", { rsvp_id: P1, op: "created" }); // stale: the pass is gone
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes, [{ kinds: ["order", "ticket", "pass"], reason: "change" }]);
  assertEquals([...rig.shown.get("order")!.entries()].sort(), [[O1, "refunded"], [O2, "paid"]]);
  assertEquals(rig.shown.get("ticket")!.get(T1), "used");
  assertEquals(rig.shown.get("pass")!.size, 0);
  live.stop();
});

Deno.test("T4 the debounce restarts on every event and on every (re)join", async () => {
  const rig = makeRig();
  const live = await started(rig);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS - 50);
  rig.emit("order_changed", { order_id: O1, op: "updated" }); // restarts the join's timer
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS - 50);
  assertEquals(rig.refreshes.length, 0);
  rig.emit("order_changed", { order_id: O2, op: "updated" });
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS - 50);
  rig.status("SUBSCRIBED"); // a rejoin restarts it too
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS - 50);
  assertEquals(rig.refreshes.length, 0);
  await rig.advance(50);
  assertEquals(rig.refreshes, [{ kinds: ["order", "ticket", "pass"], reason: "catchup" }]);
  // A refund of ten tickets: one read.
  for (let i = 0; i < 10; i += 1) rig.emit("ticket_changed", { ticket_id: `t${i}`, op: "updated" });
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes.length, 2);
  live.stop();
});

Deno.test("T5 flag off: no listener, nothing re-read, and the postgres path keeps applying", async () => {
  const rig = makeRig();
  rig.setFlag(false);
  const live = await started(rig);
  assertEquals(rig.opened, []);
  assertEquals(live.state().off, true);
  assertEquals(live.notePostgres("order", O1), true);
  assertEquals(live.notePostgres("order", O1), true);
  rig.emit("order_changed", { order_id: O1 });
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes.length, 0);
  live.stop();
  // An unreadable switch is not an OFF.
  const rig2 = makeRig();
  rig2.deps.isEnabled = () => Promise.reject(new Error("offline"));
  const live2 = await started(rig2);
  assertEquals(rig2.opened, [`user:${ME}`]);
  live2.stop();
});

Deno.test("T6 logout stops everything: channel left, timers cleared, token listener gone, no late read", async () => {
  const rig = makeRig();
  const release = acquireOrdersLive(rig.deps);
  const releaseAgain = acquireOrdersLive(rig.deps); // a second mount shares the one manager
  await rig.advance(0);
  assertEquals(rig.opened.length, 1);
  assertEquals(rig.tokenListeners, 1);
  rig.status("SUBSCRIBED");
  rig.emit("order_changed", { order_id: O1 });
  stopOrdersLive(); // SIGNED_OUT
  assertEquals(rig.closed, 1);
  assertEquals(rig.tokenListeners, 0);
  assertEquals(currentOrdersLive(), null);
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS * 4);
  assertEquals(rig.refreshes.length, 0);
  // With no manager the postgres path applies everything.
  assertEquals(notePostgresOrdersChange(ME, "order", O1), true);
  release();
  releaseAgain();
  assertEquals(rig.closed, 1);
});

Deno.test("T6b refcount: the last release stops it; a different account replaces it", async () => {
  const rig = makeRig();
  const a = acquireOrdersLive(rig.deps);
  const b = acquireOrdersLive(rig.deps);
  await rig.advance(0);
  a();
  assertEquals(currentOrdersLive()?.state().live, true);
  b();
  assertEquals(currentOrdersLive(), null);
  assertEquals(rig.closed, 1);
  const rig2 = makeRig();
  const c = acquireOrdersLive(rig2.deps);
  const rig3 = makeRig();
  rig3.deps.userId = "b0000000-0000-4000-8000-0000000000b2";
  const d = acquireOrdersLive(rig3.deps);
  await rig3.advance(0);
  assertEquals(notePostgresOrdersChange(ME, "order", O1), true); // not the running account
  c();
  d();
  stopOrdersLive();
});

Deno.test("T7 only its own events: notifications, the Chats list and malformed payloads are ignored", async () => {
  const rig = makeRig();
  const live = await started(rig);
  rig.status("SUBSCRIBED");
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  rig.refreshes.length = 0;
  rig.emit("notification_created", { notification_id: O1, app: "explorer" });
  rig.emit("chat_list_changed", { conversation_id: O1 });
  rig.emit("media_viewed", { message_id: O1 });
  rig.emit("order_changed", {});
  rig.emit("order_changed", { order_id: 42 });
  rig.emit("ticket_changed", { order_id: O1 }); // no ticket_id
  rig.emit("pass_changed", null);
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS * 2);
  assertEquals(rig.refreshes.length, 0);
  assertEquals(live.state().tracked, 0);
  live.stop();
});

Deno.test("T8 analytics get counts only (group, app and numbers; no ids)", async () => {
  const rig = makeRig();
  const live = await started(rig);
  rig.status("SUBSCRIBED");
  rig.emit("order_changed", { order_id: O1 });
  live.notePostgres("order", O1);
  live.notePostgres("pass", P1); // postgres only: the broadcast missed it
  await rig.advance(ORDERS_LIVE_REPORT_EVERY_MS);
  assertEquals(rig.reports.length, 1);
  const { event, props } = rig.reports[0];
  assertEquals(event, ORDERS_LIVE_SIDE_BY_SIDE_EVENT);
  assertEquals(props.group, "orders");
  assertEquals(props.app, "explorer");
  for (const [k, v] of Object.entries(props)) {
    if (k === "group" || k === "app") continue;
    assertEquals(typeof v, "number", k);
  }
  assert(!JSON.stringify(props).includes(O1) && !JSON.stringify(props).includes(ME));
  assertEquals(props.items, 2);
  assertEquals(props.both_paths, 1);
  assertEquals(props.broadcast_missed, 1);
  assertEquals(props.first_broadcast, 1);
  live.stop();
});

Deno.test("T9 the shared user topic: notifications and orders share one channel; a late listener still catches up", async () => {
  const opens: string[] = [];
  let status: ((s: string) => void) | null = null;
  let message: ((e: string, p: unknown) => void) | null = null;
  let closes = 0;
  const hub = createUserTopicHub((topic, m, s) => {
    opens.push(topic);
    message = m;
    status = s;
    return () => {
      closes += 1;
    };
  });
  const notifications: string[] = [];
  const leaveNotifications = hub.acquire(`user:${ME}`, (e) => notifications.push(e), () => undefined);
  (status as unknown as (s: string) => void)("SUBSCRIBED");
  const rig = makeRig();
  rig.deps.openChannel = hub.acquire;
  const live = await started(rig);
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(opens.length, 1);
  assertEquals(rig.refreshes, [{ kinds: ["order", "ticket", "pass"], reason: "catchup" }]);
  (message as unknown as (e: string, p: unknown) => void)("order_changed", { order_id: O1 });
  (message as unknown as (e: string, p: unknown) => void)("notification_created", { notification_id: O2 });
  await rig.advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(rig.refreshes.length, 2);
  assertEquals(notifications, ["order_changed", "notification_created"]);
  live.stop();
  assertEquals(closes, 0); // notifications still listen
  leaveNotifications();
  assertEquals(closes, 1);
});

Deno.test("T10 an order change (a hard delete included) re-reads the calendar too; tickets and passes their own lists", () => {
  assertEquals(ordersLiveListsFor(["order"]).sort(), ["calendar", "circle", "orders", "purchases"]);
  assertEquals(ordersLiveListsFor(["ticket"]).sort(), ["calendar", "orders"]);
  assertEquals(ordersLiveListsFor(["pass"]), ["passes"]);
  assertEquals(ordersLiveListsFor(["order", "ticket", "pass"]).length, 5);
});
