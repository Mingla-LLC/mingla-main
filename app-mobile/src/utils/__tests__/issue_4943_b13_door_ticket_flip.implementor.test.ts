// Issue #4943 B13 group 4 (door) — the Explorer side of a door scan. A scan sets the ticket to
// 'used'; the orders group (migration 20290315164943) already sends ticket_changed
// {ticket_id, order_id, event_id, op: 'updated'} to user:<holder> for that update, and the door
// group sends nothing to user topics (its pg17 suite proves both). This suite proves the Explorer's
// orders manager turns that message into a re-read of the lists the ticket is shown in, so the
// ticket on the guest's phone flips to used, also after the phone was offline during the scan.
//
// MINGLA-INVARIANT: I-DOOR-SCAN-FLIPS-EXPLORER-TICKET | issue #4943 | a door scan's ticket_changed
//   on user:<holder> re-reads the Explorer's tickets (orders + calendar); a rejoin after a gap
//   re-reads them too; door-only events (roster_changed, door_pay_code_changed) are ignored there.
//
// FAILS-ON-REVERT: drop 'calendar' from the ticket lists in ordersLiveListsFor and F1 fails; drop
// the SUBSCRIBED catch-up and F2 fails; let an unknown event through onMessage and F3 fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createOrdersLive, ordersLiveListsFor, ORDERS_LIVE_DEBOUNCE_MS, type OrdersLiveDeps, type OrdersLiveKind } from "../ordersLive.ts";

const HOLDER = "49430000-0000-4000-b13d-000000000108";
const TICKET = "7c000000-0000-4000-8000-0000000000d1";
const ORDER = "0d000000-0000-4000-8000-0000000000d1";
const EVENT = "49430000-0000-4000-b13d-0000000001e1";

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function rig() {
  let time = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let onMessage: ((event: string, payload: unknown) => void) | null = null;
  let onStatus: ((status: string) => void) | null = null;
  // The server's truth (the ticket's status) and what the phone shows, as last read.
  const r = { serverStatus: "valid", shown: "valid", refreshes: [] as OrdersLiveKind[][], opened: [] as string[] };
  const deps: OrdersLiveDeps = {
    userId: HOLDER,
    isEnabled: () => Promise.resolve(true),
    prepareAuth: () => Promise.resolve(),
    openChannel: (topic, m, s) => {
      r.opened.push(topic);
      onMessage = m;
      onStatus = s;
      return () => {
        onMessage = null;
        onStatus = null;
      };
    },
    refresh: (kinds) => {
      r.refreshes.push([...kinds]);
      // The ticket is shown in the calendar list: re-reading it shows the server's status.
      if (ordersLiveListsFor(kinds).includes("calendar")) r.shown = r.serverStatus;
    },
    report: () => undefined,
    now: () => time,
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };
  const advance = async (ms: number) => {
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
  };
  return { r, deps, advance, emit: (e: string, p: unknown) => onMessage?.(e, p), status: (s: string) => onStatus?.(s) };
}

Deno.test("F1 a door scan's ticket_changed flips the ticket on the guest's phone to used", async () => {
  const { r, deps, advance, emit, status } = rig();
  const live = createOrdersLive(deps);
  live.start();
  await flush();
  assertEquals(r.opened, [`user:${HOLDER}`]);
  status("SUBSCRIBED");
  await advance(ORDERS_LIVE_DEBOUNCE_MS);
  r.refreshes.length = 0;
  r.serverStatus = "used"; // biz_ticket_scan: status = 'used'
  emit("ticket_changed", { ticket_id: TICKET, order_id: ORDER, event_id: EVENT, op: "updated", id: "m1" });
  await advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(r.refreshes, [["ticket"]]);
  assert(ordersLiveListsFor(["ticket"]).includes("calendar"));
  assert(ordersLiveListsFor(["ticket"]).includes("orders"));
  assertEquals(r.shown, "used");
  live.stop();
});

Deno.test("F2 scanned while the phone was offline: the rejoin re-reads and shows used", async () => {
  const { r, deps, advance, status } = rig();
  const live = createOrdersLive(deps);
  live.start();
  await flush();
  status("SUBSCRIBED");
  await advance(ORDERS_LIVE_DEBOUNCE_MS);
  // Offline: the message for the scan never arrives.
  r.serverStatus = "used";
  assertEquals(r.shown, "valid");
  status("SUBSCRIBED"); // back online: Realtime rejoins the topic
  await advance(ORDERS_LIVE_DEBOUNCE_MS);
  assertEquals(r.shown, "used");
  live.stop();
});

Deno.test("F3 door-only events on the user topic are not the Explorer's: no re-read", async () => {
  const { r, deps, advance, emit, status } = rig();
  const live = createOrdersLive(deps);
  live.start();
  await flush();
  status("SUBSCRIBED");
  await advance(ORDERS_LIVE_DEBOUNCE_MS);
  r.refreshes.length = 0;
  emit("roster_changed", { change_id: "1", event_id: EVENT });
  emit("door_pay_code_changed", { code_id: "c1", event_id: EVENT, op: "updated" });
  await advance(ORDERS_LIVE_DEBOUNCE_MS * 2);
  assertEquals(r.refreshes, []);
  live.stop();
});
