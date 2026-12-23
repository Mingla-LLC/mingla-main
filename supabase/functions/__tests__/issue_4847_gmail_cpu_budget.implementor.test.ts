// #4847 gmail-sync: the scheduled run was stopped by the CPU limit on every run (19-23 Dec), because each message was
// read and its HTML cleaned in full even when it matched no card, and the back-fill saved its place only after a whole
// 100-message page. One mailbox's 12-month import could never move on, and the push retries after it never ran.
//
// Fake mailboxes on usemingla.com and example.test addresses only.
//
// FAILS-ON-REVERT: the old handler reads every message with format=full, saves nothing until 100 messages are done,
// ignores a failed save and runs sweepPush last, so 5 of the 6 handler tests fail on it; wanted.ts does not exist there.
// MINGLA-INVARIANT: I-GMAIL-FULL-READ-ONLY-WHEN-WANTED | issue #4847 | gmail-sync reads message headers first and downloads a full message only when wantedMessages says a card needs it.
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { BACKFILL_BUDGET_MS, BACKFILL_PAGES, handleGmail, HEAD_READS, PAGE_SIZE } from "../gmail-sync/handler.ts";
import { LOOKUP_CHUNK, type MessageHead, type WantedLookups, wantedMessages } from "../gmail-sync/wanted.ts";

const BOX = "kemi@usemingla.com";
const DONE = "info@usemingla.com";
const CARD = "tunde@lantern-cpu.example.test";
const NOW = Date.UTC(2029, 0, 20, 9);
const enc = new TextEncoder();
const b64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

type Box = { mailbox: string; backfill_done_at: string | null; backfill_cursor?: string | null; push_pending?: boolean };
/** Gmail with `total` messages back-fill can list; the ids in `onCard` come from an address on a card. */
function world(opts: {
  boxes?: Box[];
  total?: number;
  onCard?: string[];
  dieAt?: string; // the worker is stopped (nothing after runs) when this message's headers are read
  saveError?: boolean;
  clock?: { t: number };
  msPerPage?: number;
}) {
  const clock = opts.clock ?? { t: NOW };
  const events: string[] = [];
  const reads: { id: string; format: string }[] = [];
  const ingested: string[] = [];
  const saves: Record<string, unknown>[] = [];
  const total = opts.total ?? 0;
  let inFlight = 0, maxInFlight = 0;
  const boxes = opts.boxes ?? [{ mailbox: BOX, backfill_done_at: null, backfill_cursor: null }];
  const rpc = (name: string, args: Record<string, unknown>) => {
    events.push(name);
    if (name === "gmail_sync_mailboxes") return Promise.resolve({ data: boxes.map((b) => ({ backfill_from: "2028-01-20", ...b })), error: null });
    if (name === "gmail_push_claim") return Promise.resolve({ data: { state: "run", token: "00000000-0000-4000-8000-000000000001", history_id: "100" }, error: null });
    if (name === "gmail_push_finish") return Promise.resolve({ data: { state: "done", pending: false }, error: null });
    if (name === "gmail_ingest_message") {
      ingested.push(String((args.p_msg as { gmail_id: string }).gmail_id));
      return Promise.resolve({ data: { logged: 1 }, error: null });
    }
    if (name === "gmail_sync_state_set") {
      const patch = args.p_patch as Record<string, unknown>;
      if (opts.saveError && "backfill_cursor" in patch) return Promise.resolve({ data: null, error: { message: "timeout" } });
      saves.push({ box: args.p_mailbox, ...patch });
    }
    return Promise.resolve({ data: {}, error: null });
  };
  const fetcher = (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/history")) return new Response(JSON.stringify({ history: [], historyId: "100" }));
    if (u.pathname.endsWith("/messages")) {
      events.push("list");
      const q = u.searchParams;
      if (!(q.get("q") ?? "").startsWith("after:")) return new Response(JSON.stringify({ messages: [{ id: "recent1" }] }));
      clock.t += opts.msPerPage ?? 0;
      const from = Number(q.get("pageToken") ?? "0"), size = Number(q.get("maxResults"));
      const ids = Array.from({ length: Math.min(size, total - from) }, (_, i) => ({ id: `m${from + i}` }));
      return new Response(JSON.stringify({ messages: ids, ...(from + size < total ? { nextPageToken: String(from + size) } : {}) }));
    }
    const id = decodeURIComponent(u.pathname.split("/messages/")[1]);
    if (id === opts.dieAt) await new Promise<never>(() => {});
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Promise.resolve();
    await Promise.resolve();
    inFlight--;
    reads.push({ id, format: u.searchParams.get("format") ?? "" });
    const headers = [{ name: "From", value: opts.onCard?.includes(id) ? CARD : `news-${id}@example.test` }, { name: "To", value: BOX }];
    return new Response(JSON.stringify({ id, threadId: `t-${id}`, internalDate: String(NOW), payload: { mimeType: "text/html", headers, body: { data: b64("<p>hi</p>") } } }));
  }) as typeof fetch;
  return {
    events, reads, ingested, saves, clock,
    get maxInFlight() {
      return maxInFlight;
    },
    deps: {
      isCron: () => Promise.resolve(true),
      settings: () => Promise.resolve({}),
      jwks: () => Promise.resolve({ keys: [] }),
      now: () => clock.t,
      rpc,
      token: () => Promise.resolve("gmail-token"),
      wanted: (_box: string, heads: MessageHead[]) =>
        Promise.resolve(new Set(heads.filter((h) => h.addresses.includes(CARD)).map((h) => h.id))),
      fetcher,
      log: () => {},
    },
  };
}
const backfill = () => new Request("https://x.test/functions/v1/gmail-sync?mode=backfill", { method: "POST", headers: { authorization: "Bearer cron" } });

Deno.test("only mail that may belong on a card is read in full; the rest stops at its headers", async () => {
  const w = world({ total: 20, onCard: ["m3", "m17"] });
  const body = await (await handleGmail(backfill(), w.deps)).json();
  assertEquals(w.reads.filter((r) => r.format === "full").map((r) => r.id), ["m3", "m17"]);
  assertEquals(w.reads.filter((r) => r.format === "metadata").length, 20);
  assertEquals([w.ingested, body.logged], [["m3", "m17"], 2]);
  assert(w.maxInFlight <= HEAD_READS, `at most ${HEAD_READS} header reads at once, saw ${w.maxInFlight}`);
  // Every message counts as seen, on a card or not, and the last page closes the back-fill.
  assertEquals([w.saves[0].seen_add, w.saves[0].backfill_cursor, w.saves[0].backfill_done_at], [20, null, new Date(NOW).toISOString()]);
});

// The stopped run never finishes here either, so its read's timer is still open when the test ends.
Deno.test({ name: "a run stopped part-way keeps the pages it finished", sanitizeOps: false, sanitizeResources: false }, async () => {
  const w = world({ total: 200, dieAt: `m${PAGE_SIZE * 2 + 5}` });
  const stopped = await Promise.race([
    handleGmail(backfill(), w.deps).then(() => "finished"),
    new Promise<string>((r) => setTimeout(() => r("stopped"), 100)),
  ]);
  assertEquals(stopped, "stopped");
  assertEquals(w.saves.map((s) => [s.backfill_cursor, s.seen_add]), [[String(PAGE_SIZE), PAGE_SIZE], [String(PAGE_SIZE * 2), PAGE_SIZE]]);
});

Deno.test("one run does at most BACKFILL_PAGES pages, from the saved place, and leaves the back-fill open", async () => {
  const w = world({ total: 500, boxes: [{ mailbox: BOX, backfill_done_at: null, backfill_cursor: "50" }] });
  const body = await (await handleGmail(backfill(), w.deps)).json();
  assertEquals(body.pages, BACKFILL_PAGES);
  assertEquals(w.reads[0].id, "m50");
  assertEquals(w.saves.at(-1)!.backfill_cursor, String(50 + BACKFILL_PAGES * PAGE_SIZE));
  assertEquals(w.saves.some((s) => "backfill_done_at" in s), false);
});

Deno.test("past its time budget a run starts no new page", async () => {
  const w = world({ total: 500, msPerPage: BACKFILL_BUDGET_MS });
  assertEquals((await (await handleGmail(backfill(), w.deps)).json()).pages, 1);
  assertEquals(w.saves.length, 1);
});

Deno.test("a place that could not be saved stops the mailbox with its error, never a silent repeat", async () => {
  const w = world({ total: 200, saveError: true });
  assertEquals((await (await handleGmail(backfill(), w.deps)).json()).pages, 1);
  assertEquals(w.saves.map((s) => s.error), ["save: timeout"]);
});

Deno.test("push work owed is retried before the recent pass and the back-fill", async () => {
  const w = world({ total: 10, boxes: [{ mailbox: DONE, backfill_done_at: "2029-01-10T00:00:00Z", push_pending: true }, { mailbox: BOX, backfill_done_at: null }] });
  const body = await (await handleGmail(backfill(), w.deps)).json();
  assertEquals([body.push.claimed, body.recent.mailboxes, body.pages], [1, 1, 1]);
  assert(w.events.indexOf("gmail_push_finish") < w.events.indexOf("list"), "the push pass finished before any list");
});

// ---- wanted.ts ----
function looks(over: Partial<WantedLookups> = {}) {
  const asked: string[][] = [];
  const l: WantedLookups = {
    cards: (a) => {
      asked.push(a);
      return Promise.resolve(a.includes(CARD) ? [{ address: CARD, record: "r1" }, { address: CARD, record: "r2" }] : []);
    },
    logged: () => Promise.resolve([]),
    openSetups: () => Promise.resolve([]),
    ...over,
  };
  return { l, asked };
}
const head = (id: string, ...addresses: string[]): MessageHead => ({ id, thread: `t-${id}`, addresses });
const ids = async (l: WantedLookups, ...heads: MessageHead[]) => [...await wantedMessages(l, BOX, heads)].sort();

Deno.test("wanted: a message to or from a card's address, on any side; nothing else", async () => {
  assertEquals(await ids(looks().l, head("a", CARD, BOX), head("b", "x@example.test", BOX), head("c", BOX, CARD)), ["a", "c"]);
});

Deno.test("wanted: once every matching card has it, not again; a card added later still gets it", async () => {
  const both = looks({ logged: () => Promise.resolve([{ id: "a", record: "r1" }, { id: "a", record: "r2" }]) });
  assertEquals(await ids(both.l, head("a", CARD)), []);
  const one = looks({ logged: () => Promise.resolve([{ id: "a", record: "r1" }]) });
  assertEquals(await ids(one.l, head("a", CARD)), ["a"]);
});

Deno.test("wanted: an open setup request keeps its thread and its card's mail, even from an unknown sender or already logged", async () => {
  const byThread = looks({ openSetups: (t) => Promise.resolve(t.includes("t-b") ? [{ thread: "t-b", record: "r9" }] : []) });
  assertEquals(await ids(byThread.l, head("a", "x@example.test"), head("b", "new@example.test")), ["b"]);
  const byCard = looks({
    logged: () => Promise.resolve([{ id: "a", record: "r1" }, { id: "a", record: "r2" }]),
    openSetups: (_t, r) => Promise.resolve(r.includes("r2") ? [{ thread: "other", record: "r2" }] : []),
  });
  assertEquals(await ids(byCard.l, head("a", CARD)), ["a"]);
});

Deno.test("wanted: an address outside plain ASCII is left to the database", async () => {
  const { l, asked } = looks();
  assertEquals(await ids(l, head("a", "tu\u200bnde@example.test")), ["a"]);
  assertEquals(asked.flat(), []);
});

Deno.test("wanted: lookups are cut into short requests, and a failed one fails the pass", async () => {
  const { l, asked } = looks();
  await ids(l, head("a", ...Array.from({ length: LOOKUP_CHUNK + 1 }, (_, i) => `p${i}@example.test`)));
  assertEquals(asked.map((a) => a.length), [LOOKUP_CHUNK, 1]);
  await assertRejects(() => wantedMessages(looks({ cards: () => Promise.reject(new Error("cards: timeout")) }).l, BOX, [head("a", CARD)]), Error, "cards: timeout");
});
