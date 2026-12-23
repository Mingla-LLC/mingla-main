// #4847 gmail-sync push: one message that no longer exists (Gmail answers 404 on messages.get because it was
// deleted after history named it) is skipped, so the pass finishes, the history id moves on and the lease is
// released. Before this, every retry stopped on the same gone message and the mailbox's sync stuck for days
// (push_error 'gmail 404', history id frozen). Any other Gmail error still fails the pass, and the recorded error
// names the call that failed.
//
// The database is a small stateful fake of gmail_push_finish (as in issue_4943_gmail_push_single_flight).
// Fake mailbox on usemingla.com and example.test addresses only.
//
// FAILS-ON-REVERT: the old ingestIds throws on the 404, so (a) and (b) record "gmail 404" and keep the old history
// id; the old error text is "gmail 500" without the call, so (c) fails; the old later-page 404 is thrown, so (d) fails.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HISTORY_PAGE_SIZE, type PushClaim, runPush } from "../gmail-sync/handler.ts";

const BOX = "info@usemingla.com";
const LEASE = "00000000-0000-4000-8000-000000004847";
const NOW = Date.UTC(2029, 0, 20, 9);
const GONE = "goneMSG0000secret";
const enc = new TextEncoder();
const b64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const msg = (id: string) => ({
  id,
  threadId: `t-${id}`,
  internalDate: String(NOW),
  payload: {
    mimeType: "text/plain",
    headers: [{ name: "From", value: "Tunde <tunde@lantern-4847.example.test>" }, { name: "To", value: BOX }, { name: "Subject", value: id }],
    body: { data: b64("hello") },
  },
});

function world(opts: {
  records?: { id: string; msgs: string[] }[];
  messageStatus?: Record<string, number>; // messages.get answers this status for this id
  historyStatus?: Record<number, number>; // history.list answers this status on this page (1-based)
  catchupIds?: string[][]; // messages.list after:<epoch> pages
}) {
  const row = {
    history_id: "100" as string | null,
    push_pending: false,
    push_lease_token: LEASE as string | null,
    push_failures: 0,
    push_error: null as string | null,
    catchup_history: null as string | null,
  };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "gmail_push_finish") {
      if (args.p_token !== row.push_lease_token) return Promise.resolve({ data: { state: "lost" }, error: null });
      let h = args.p_history_id as string | null;
      const c = args.p_catchup as { history: string; done: boolean } | null;
      if (c) {
        if (c.done) {
          row.catchup_history = null;
          if (h === null || BigInt(h) < BigInt(c.history)) h = c.history;
        } else row.catchup_history = c.history;
      }
      if (row.catchup_history !== null) h = null;
      if (h !== null && (row.history_id === null || BigInt(h) > BigInt(row.history_id))) row.history_id = h;
      row.push_lease_token = null;
      if (args.p_error !== null) {
        row.push_failures++;
        row.push_error = String(args.p_error);
        row.push_pending = true;
        return Promise.resolve({ data: { state: "failed", failures: row.push_failures, retry_at: null }, error: null });
      }
      row.push_failures = 0;
      row.push_error = null;
      row.push_pending = args.p_more === true;
      return Promise.resolve({ data: { state: "done", pending: row.push_pending }, error: null });
    }
    if (name === "gmail_ingest_message") return Promise.resolve({ data: { logged: 1 }, error: null });
    return Promise.resolve({ data: {}, error: null });
  };
  const records = opts.records ?? [];
  const fetcher = ((url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/history?")) {
      const q = new URL(u).searchParams;
      const offset = Number(q.get("pageToken") ?? "0");
      const pageNo = offset / HISTORY_PAGE_SIZE + 1;
      const status = opts.historyStatus?.[pageNo];
      if (status) return Promise.resolve(new Response("{}", { status }));
      const after = records.filter((r) => BigInt(r.id) > BigInt(q.get("startHistoryId") ?? "0"));
      const page = after.slice(offset, offset + HISTORY_PAGE_SIZE);
      const next = offset + HISTORY_PAGE_SIZE < after.length ? String(offset + HISTORY_PAGE_SIZE) : undefined;
      return Promise.resolve(new Response(JSON.stringify({
        history: page.map((r) => ({ id: r.id, messagesAdded: r.msgs.map((id) => ({ message: { id } })) })),
        historyId: records.length ? records[records.length - 1].id : "100",
        ...(next ? { nextPageToken: next } : {}),
      })));
    }
    if (u.endsWith("/profile")) return Promise.resolve(new Response(JSON.stringify({ historyId: "900" })));
    if (u.includes("/messages?")) {
      const pages = opts.catchupIds ?? [];
      const n = Number(new URL(u).searchParams.get("pageToken") ?? "0");
      return Promise.resolve(new Response(JSON.stringify({
        messages: (pages[n] ?? []).map((id) => ({ id })),
        ...(n + 1 < pages.length ? { nextPageToken: String(n + 1) } : {}),
      })));
    }
    const id = decodeURIComponent(u.split("/messages/")[1].split("?")[0]);
    const status = opts.messageStatus?.[id];
    if (status) return Promise.resolve(new Response("{}", { status }));
    return Promise.resolve(new Response(JSON.stringify(msg(id))));
  }) as typeof fetch;
  return {
    row, calls, logs,
    deps: {
      isCron: () => Promise.resolve(false),
      settings: () => Promise.resolve({}),
      jwks: () => Promise.resolve({ keys: [] }),
      now: () => NOW,
      rpc,
      token: () => Promise.resolve("gmail-token"),
      wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
      fetcher,
      log: (l: string) => logs.push(l),
    },
  };
}
// deno-lint-ignore no-explicit-any
const run = (w: ReturnType<typeof world>, claim: PushClaim) => runPush(w.deps as any, BOX, LEASE, claim);
const ingested = (w: ReturnType<typeof world>) =>
  w.calls.filter((c) => c.name === "gmail_ingest_message").map((c) => (c.args.p_msg as { gmail_id: string }).gmail_id);
const finishes = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.name === "gmail_push_finish").map((c) => c.args);

Deno.test("(a) push: the middle of 3 messages is gone (404): the other 2 are logged, the history id moves, the lease is released", async () => {
  const w = world({
    records: [{ id: "101", msgs: ["keep1"] }, { id: "102", msgs: [GONE] }, { id: "103", msgs: ["keep3"] }],
    messageStatus: { [GONE]: 404 },
  });
  const r = await run(w, { state: "run", token: LEASE, history_id: "100" });
  assertEquals(r.error, undefined);
  assertEquals(ingested(w), ["keep1", "keep3"]);
  assertEquals(w.row.history_id, "103");
  // The single-flight lease (#4943) is finished with the lease token and no error, so a skip never leaves it held.
  const fin = finishes(w);
  assertEquals(fin.length, 1);
  assertEquals([fin[0].p_token, fin[0].p_error, fin[0].p_history_id, fin[0].p_more], [LEASE, null, "103", false]);
  assertEquals([w.row.push_lease_token, w.row.push_pending, w.row.push_error, w.row.push_failures], [null, false, null, 0]);
  // The skip is logged with only the first 6 characters of the id.
  assert(w.logs.some((l) => l.includes(`message ${GONE.slice(0, 6)} is gone (404)`)), "the skip is logged");
  assert(!w.logs.some((l) => l.includes(GONE) || l.includes("tunde@")), "no full id or address in the logs");
});

Deno.test("(b) catch-up: a gone message (404) is skipped and the catch-up finishes, moving the history id", async () => {
  const w = world({ catchupIds: [["c1", GONE], ["c3"]], messageStatus: { [GONE]: 404 } });
  w.row.catchup_history = "900";
  const r = await run(w, {
    state: "run", token: LEASE, history_id: "100",
    catchup_since: new Date(NOW - 86_400_000).toISOString(), catchup_cursor: null, catchup_history: "900", gap_seconds: 86_400,
  });
  assertEquals(r.error, undefined);
  assertEquals(ingested(w), ["c1", "c3"]);
  assertEquals([w.row.history_id, w.row.catchup_history, w.row.push_lease_token, w.row.push_error], ["900", null, null, null]);
  assertEquals((finishes(w)[0].p_catchup as { done: boolean }).done, true);
});

Deno.test("(c) a 500 on messages.get still fails the pass; the history id stays and the error names the call", async () => {
  const w = world({
    records: [{ id: "101", msgs: ["keep1"] }, { id: "102", msgs: ["boom"] }, { id: "103", msgs: ["keep3"] }],
    messageStatus: { boom: 500 },
  });
  const r = await run(w, { state: "run", token: LEASE, history_id: "100" });
  assertEquals(r.error, "gmail 500 (message)");
  assertEquals([w.row.history_id, w.row.push_error, w.row.push_pending], ["100", "gmail 500 (message)", true]);
  assertEquals(w.row.push_lease_token, null); // a failure releases the lease too; the scheduled run retries
  assert(w.logs.some((l) => l.includes("push failed") && l.includes("gmail 500 (message)")));
});

Deno.test("(d) a 404 on a later history page keeps what earlier pages covered and leaves the rest pending; a 500 names the page", async () => {
  const records = Array.from({ length: HISTORY_PAGE_SIZE + 5 }, (_, i) => ({ id: String(101 + i), msgs: [`m${i}`] }));
  const w = world({ records, historyStatus: { 2: 404 } });
  const r = await run(w, { state: "run", token: LEASE, history_id: "100" });
  assertEquals(r.error, undefined);
  assertEquals(ingested(w).length, HISTORY_PAGE_SIZE);
  const fin = finishes(w)[0];
  assertEquals([fin.p_error, fin.p_history_id, fin.p_more], [null, String(100 + HISTORY_PAGE_SIZE), true]);
  assertEquals([w.row.history_id, w.row.push_pending, w.row.push_lease_token], [String(100 + HISTORY_PAGE_SIZE), true, null]);

  const w2 = world({ records, historyStatus: { 2: 500 } });
  const r2 = await run(w2, { state: "run", token: LEASE, history_id: "100" });
  assertEquals([r2.error, w2.row.history_id], ["gmail 500 (history page 2)", "100"]);
});
