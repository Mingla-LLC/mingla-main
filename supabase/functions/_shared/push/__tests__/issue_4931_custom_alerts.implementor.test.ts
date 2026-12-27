// MINGLA-INVARIANT: I-4931-NEWS-LANE-APART | issue #4931 | News and custom alerts are sent by a run of their own, ten people at a time, at the pace the database hands them out. It answers before it sends, because the database's web caller waits for a whole batch of answers before it makes the next call.
// #4931: an alert the team built, from the queue to the phone and the list. And the news lane that
// carries it: ten people at a time, at the database's pace, in a run of its own.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, calls, db, id, post, queued, reset, type Row, rpcs, SERVICE, start, test } from "./issue_4931_inbox_harness.ts";
import { CUSTOM_ALERT_CATEGORIES, customAlertDeepLinkValid } from "../../adminPushDestinations.ts";
import { parseDeepLink } from "../../../../../app-mobile/src/services/deepLinkService.ts";

await start("notify-dispatch");
const drain = await import("../../../notify-outbox-drain/index.ts");
const EXPLORER = "custom_alert";
const HOST = "business.custom_alert";
const [EVENT, BRAND, ALERT] = [id(70), id(71), id(72)];

function ready() {
  reset();
  db.notification_categories = [EXPLORER, HOST].map((key) => ({ key, active: true, is_transactional: true, default_channels: ["inapp", "push"] }));
  rpcs.issue_3720_claim_notification_channel = () => ({ outcome: "claimed", deliveryId: id(80), status: "queued", providerMessageId: null });
  rpcs.issue_3720_complete_notification_channel = () => true;
  rpcs.push_alert_rule_v1 = () => null;
}
const alert = (payload: Row = {}, category = EXPLORER, link = `mingla://event/${EVENT}`): Row => ({
  category_key: category, user_id: ANNA, idempotency_key: `custom_alert:${payload.person_id ?? 1}`, deep_link: link,
  payload: { alert_id: ALERT, person_id: 1, title: "Rooftop is tomorrow", body: "Doors open at 8.\n\nSee you there.", sound: "sound", deep_link: link, eventId: EVENT, brandId: BRAND, ...payload },
});
const send = (...from: Parameters<typeof alert>) => (ready(), post("notify-dispatch", alert(...from)));

test("Sound rings, Quiet does not, List only is saved and never pushed", async () => {
  for (const category of [EXPLORER, HOST]) {
    const link = category === HOST ? `mingla-business://event/${EVENT}` : undefined;
    const got: unknown[] = [];
    for (const sound of ["sound", "quiet", "list"]) {
      assertEquals((await send({ sound }, category, link)).success, true);
      got.push([db.notifications.length, queued.length, queued[0]?.silent]);
    }
    assertEquals(got, [[1, 1, false], [1, 1, true], [1, 0, undefined]], category);
  }
});

test("a sound nobody knows is refused, not guessed", async () => {
  ready();
  const answer = await post("notify-dispatch", alert({ sound: "loud" }), 400);
  assertEquals([answer.success, (db.notifications ?? []).length, queued.length], [false, 0, 0]);
});

test("the row keeps the whole message and the alert it came from; the phone gets ids and the start of it", async () => {
  await send({ body: `First line.\n\n${"More words here. ".repeat(20)}` });
  const [row] = db.notifications;
  assert(row.body.includes("\n\n") && row.body.length > 300);
  assertEquals([row.data.alert_id, row.stack ?? null, row.deep_link], [ALERT, null, `mingla://event/${EVENT}`]);
  assert(queued[0].body.length <= 178 && !queued[0].body.includes("\n"));
  assertEquals(queued[0].purpose, "promo");
  for (const word of ["title", "body", "person_id", "sound"]) assert(!(word in queued[0].data), word);
});

test("a test carries no alert, so it counts nowhere", async () => {
  await send({ test: true, title: "Test: Hi Ada", alert_id: undefined, person_id: undefined });
  assertEquals([db.notifications[0].title, "alert_id" in db.notifications[0].data], ["Test: Hi Ada", false]);
});

test("someone who switched news off keeps the row and gets no push", async () => {
  ready();
  rpcs.can_send = (args) => args.p_channel !== "push";
  await post("notify-dispatch", alert());
  assertEquals([db.notifications.length, queued.length], [1, 0]);
});

test("the same person's message sent twice is one row and one push", async () => {
  await send();
  await post("notify-dispatch", alert());
  assertEquals([db.notifications.length, queued.length], [1, 1]);
});

test("only its own pages open, in its own app", async () => {
  const good: Record<string, string[]> = {
    [EXPLORER]: [`mingla://event/${EVENT}`, "mingla://b/lantern-room", "mingla://likes?tab=calendar"],
    [HOST]: [...["event", "experience", "trip", "rsvp", "brand"].map((at) => `mingla-business://${at}/${EVENT}`), `mingla-business://brand/${BRAND}/payments`],
  };
  for (const [category, links] of Object.entries(good)) {
    for (const link of links) {
      assert(customAlertDeepLinkValid(category, link), link);
      const other = category === HOST ? EXPLORER : HOST;
      assert(!customAlertDeepLinkValid(other, link), `${other} ${link}`);
    }
  }
  for (const link of [null, "", "https://usemingla.com", "mingla://event/", `mingla://event/${EVENT}/pay`, "mingla://b/", "mingla://b/a?x=1", "mingla://b/a/b", "mingla-business://brand/<brand>"]) {
    assert(![...CUSTOM_ALERT_CATEGORIES].some((category) => customAlertDeepLinkValid(category, link)), String(link));
  }
  ready();
  assertEquals((await post("notify-dispatch", alert({}, EXPLORER, "https://usemingla.com"), 400)).reason, "deep_link_invalid");
  assert(parseDeepLink(`mingla://event/${EVENT}`));
});

// The lane --------------------------------------------------------------------------------------------
const people = (from: number, count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: id(500 + from + i), status: "processing", attempts: 0, ...alert({ person_id: from + i }) }));
/** A database that hands out these answers in turn, and a clock that only moves when the lane waits. */
function lane(answers: Row[]) {
  ready();
  const waits: number[] = [];
  const left = [...answers];
  let now = 1_000_000;
  rpcs.claim_notification_news_v1 = () => {
    const next = left.shift() ?? { on: true, rows: [], next_in_ms: null };
    db.notification_outbox = [...(db.notification_outbox ?? []), ...next.rows];
    return next;
  };
  return { waits, clock: { now: () => now, sleep: (ms: number) => (waits.push(ms), now += ms, Promise.resolve()) } };
}
// deno-lint-ignore no-explicit-any
const client = { rpc: (fn: string, args: Row) => Promise.resolve({ data: rpcs[fn](args), error: null }), from: (name: string): any => ({
  update: (to: Row) => ({ eq: (_: string, row: string) => (Object.assign(db[name].find((r) => r.id === row)!, to), Promise.resolve({ error: null })) }),
}) };
const drainWith = async (body: Row) => {
  const res = await drain.handleNotifyOutboxDrain(new Request("https://db.example.test/", {
    method: "POST", headers: { authorization: `Bearer ${SERVICE}` }, body: JSON.stringify(body),
  }));
  return [res.status, await res.json()];
};
const run = (clock: Parameters<typeof drain.runNewsLane>[3]) => drain.runNewsLane(client, "https://db.example.test", SERVICE, clock);

test("the lane sends each batch, waits as long as the database says, and stops when nobody is left", async () => {
  const { waits, clock } = lane([
    { on: true, rows: people(1, 10), next_in_ms: 4000 }, { on: true, rows: people(11, 5), next_in_ms: 2000 }, { on: true, rows: [], next_in_ms: null },
  ]);
  assertEquals(await run(clock), { processed: 15, failed: 0 });
  assertEquals([waits, db.notifications.length, queued.length], [[4000, 2000], 15, 15]);
  assertEquals([...new Set(db.notification_outbox.map((row) => row.status))], ["done"]);
});

test("ten people go together, not one after the other", async () => {
  const { clock } = lane([{ on: true, rows: people(1, 10), next_in_ms: null }]);
  let open = 0, most = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    const dispatch = String(args[0] instanceof Request ? args[0].url : args[0]).endsWith("/functions/v1/notify-dispatch");
    if (dispatch) most = Math.max(most, ++open);
    try { return await real(...args); } finally { if (dispatch) open--; }
  }) as typeof fetch;
  try { await run(clock); } finally { globalThis.fetch = real; }
  assertEquals(most, 10);
});

test("one person's failure is tried again later and holds nobody else back", async () => {
  const rows = people(1, 3);
  rows[1].payload.sound = "loud";
  const { clock } = lane([{ on: true, rows, next_in_ms: null }]);
  assertEquals(await run(clock), { processed: 2, failed: 1 });
  assertEquals(db.notification_outbox.map((row) => [row.status, row.attempts]), [["done", 0], ["retry_wait", 1], ["done", 0]]);
});

test("the lane stops at once when it is switched off, and hands over to the next minute's run without a gap", async () => {
  const off = lane([{ on: false, rows: [], next_in_ms: null }]);
  assertEquals([await run(off.clock), off.waits], [{ processed: 0, failed: 0 }, []]);
  const slow = lane(Array.from({ length: 9 }, (_, i) => ({ on: true, rows: people(i * 10 + 1, 1), next_in_ms: 20_000 })));
  assertEquals((await run(slow.clock)).processed, 4);
  const ran = slow.waits.reduce((a, b) => a + b, 0);
  assert(ran < drain.NEWS_RUN_MS && drain.NEWS_RUN_MS > 60_000 && drain.NEWS_RUN_MS < 120_000);
});

test("news mode never touches the ordinary queue, and answers before it sends", async () => {
  lane([{ on: true, rows: [], next_in_ms: null }]);
  await drainWith({ mode: "news" });
  assertEquals(calls.map((call) => call.fn), ["claim_notification_news_v1"]);

  lane([{ on: true, rows: people(1, 1), next_in_ms: null }]);
  const waiting: Promise<unknown>[] = [];
  const scope = globalThis as { EdgeRuntime?: unknown };
  scope.EdgeRuntime = { waitUntil: (work: Promise<unknown>) => waiting.push(work) };
  try {
    assertEquals(await drainWith({ mode: "news" }), [202, { ok: true, started: true }]);
  } finally {
    delete scope.EdgeRuntime;
  }
  await Promise.all(waiting);
  assertEquals([waiting.length, queued.length], [1, 1]);

  ready();
  rpcs.claim_notification_outbox = rpcs.claim_source_refund_notification_outbox = () => [];
  await drainWith({});
  assert(!calls.some((call) => call.fn === "claim_notification_news_v1"));
});
