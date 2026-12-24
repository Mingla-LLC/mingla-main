// #4943 gmail-sync push: one sync per mailbox at a time, bursts coalesced, Pub/Sub acknowledged once the work is
// recorded, failures kept on the mailbox and retried by the scheduled run (never by Pub/Sub redelivery).
//
// The database is a stateful fake that follows gmail_push_claim / gmail_push_finish
// (20290305504943_issue_4943_gmail_push_single_flight.sql; the SQL itself is proven by
// issue_4943_gmail_push_single_flight.implementor.pg17.test.sql). A local RSA key stands in for Google's.
//
// FAILS-ON-REVERT: the old push path calls gmail_sync_mailboxes / gmail_sync_state_set on every notification, runs
// a full sync for each of them, and answers 500 on a Gmail error, so every count and status below changes.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  bytesToB64url,
  CATCHUP_MARGIN_MS,
  CATCHUP_UNKNOWN_MAX_DAYS,
  handleGmail,
  HISTORY_PAGE_SIZE,
  PUSH_PASS_BUDGET_MS,
} from "../gmail-sync/handler.ts";

const enc = new TextEncoder();
const kp = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1" };
const NOW = 1_800_000_000;
const AUD = "https://example.test/functions/v1/gmail-sync?mode=push";
const SA = "gmail-push@example-project.iam.gserviceaccount.test";
const BOX = "kemi@usemingla.com";
const b64 = (s: string) => bytesToB64url(enc.encode(s));

async function oidc(): Promise<string> {
  const h = b64(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const c = b64(JSON.stringify({
    iss: "https://accounts.google.com", aud: AUD, email: SA, email_verified: true, iat: NOW, exp: NOW + 3600,
  }));
  const s = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, enc.encode(`${h}.${c}`)));
  return `${h}.${c}.${bytesToB64url(s)}`;
}
const TOKEN = await oidc();
const push = (historyId: number, mailbox = BOX) =>
  new Request(AUD, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ message: { data: b64(JSON.stringify({ emailAddress: mailbox, historyId })) } }),
  });
const cron = (mode: string) =>
  new Request(`https://x.test/functions/v1/gmail-sync?mode=${mode}`, { method: "POST", headers: { authorization: "Bearer cron" } });

const msg = (id: string) => ({
  id,
  threadId: `t-${id}`,
  internalDate: String(Date.UTC(2029, 0, 14, 9)),
  payload: {
    mimeType: "text/plain",
    headers: [{ name: "From", value: "Tunde <tunde@lantern-p6.test>" }, { name: "To", value: BOX }, { name: "Subject", value: id }],
    body: { data: b64("hello") },
  },
});

type Row = {
  mailbox: string;
  enabled: boolean;
  history_id: string | null;
  push_pending: boolean;
  push_lease_token: string | null;
  push_lease_until: number | null;
  push_failures: number;
  push_retry_at: number | null;
  push_error: string | null;
  backfill_done_at: string | null;
  push_ok_at: string | null;
  catchup_since: string | null;
  catchup_cursor: string | null;
  catchup_history: string | null;
  gap_since: string | null;
  gap_seconds: number | null;
  gap_closed: boolean;
};

/** The database fake: gmail_push_claim and gmail_push_finish, as the migration writes them. */
function world(opts: {
  history?: string | null;
  // Gmail's history: record id -> message ids. Only records after startHistoryId are returned.
  records?: { id: string; msgs: string[] }[];
  gmailStatus?: number; // history.list answers this status (e.g. 429)
  claimError?: boolean;
  settingsError?: boolean;
  profileHistory?: string;
  clock?: { t: number };
  pushOkAt?: string;
  catchupPages?: number; // messages.list after:<epoch> pages Gmail has
}) {
  const clock = opts.clock ?? { t: NOW * 1000 };
  const row: Row = {
    mailbox: BOX, enabled: true, history_id: opts.history === undefined ? "100" : opts.history, push_pending: false,
    push_lease_token: null, push_lease_until: null, push_failures: 0, push_retry_at: null, push_error: null,
    backfill_done_at: "2029-01-01T00:00:00Z", push_ok_at: opts.pushOkAt ?? null, catchup_since: null,
    catchup_cursor: null, catchup_history: null, gap_since: null, gap_seconds: null, gap_closed: false,
  };
  const records = opts.records ?? [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const urls: string[] = [];
  let leases = 0;
  let maxConcurrent = 0, running = 0;
  let gate: Promise<void> | null = null;
  const LEASE = 5 * 60_000;
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    const now = clock.t;
    if (name === "gmail_push_claim") {
      if (opts.claimError) return Promise.resolve({ data: null, error: { message: "canceling statement due to statement timeout" } });
      if (String(args.p_mailbox) !== row.mailbox || !row.enabled) return Promise.resolve({ data: { state: "off" }, error: null });
      if (row.push_lease_token && (row.push_lease_until ?? 0) > now) {
        row.push_pending = true;
        return Promise.resolve({ data: { state: "queued" }, error: null });
      }
      if (row.push_retry_at && row.push_retry_at > now) {
        row.push_pending = true;
        return Promise.resolve({ data: { state: "backoff", retry_at: new Date(row.push_retry_at).toISOString() }, error: null });
      }
      leases++;
      row.push_lease_token = `00000000-0000-4000-8000-${String(leases).padStart(12, "0")}`;
      row.push_lease_until = now + LEASE;
      row.push_pending = false;
      return Promise.resolve({
        data: {
          state: "run", token: row.push_lease_token, history_id: row.history_id, push_ok_at: row.push_ok_at,
          backfill_done_at: row.backfill_done_at, backfill_from: null, catchup_since: row.catchup_since,
          catchup_cursor: row.catchup_cursor, catchup_history: row.catchup_history, gap_seconds: row.gap_seconds,
        },
        error: null,
      });
    }
    if (name === "gmail_push_finish") {
      if (args.p_token !== row.push_lease_token) return Promise.resolve({ data: { state: "lost" }, error: null });
      let h = args.p_history_id as string | null;
      const c = args.p_catchup as { since: string; cursor: string | null; history: string; gap_s: number; done: boolean } | null;
      if (c) {
        row.gap_since = c.since;
        row.gap_seconds = c.gap_s;
        row.gap_closed = c.done;
        if (c.done) {
          row.catchup_since = row.catchup_cursor = row.catchup_history = null;
          if (h === null || BigInt(h) < BigInt(c.history)) h = c.history;
        } else {
          [row.catchup_since, row.catchup_cursor, row.catchup_history] = [c.since, c.cursor, c.history];
        }
      }
      if (row.catchup_history !== null) h = null;
      if (h !== null && (row.history_id === null || BigInt(h) > BigInt(row.history_id))) row.history_id = h;
      if (args.p_error !== null) {
        row.push_failures++;
        row.push_error = String(args.p_error);
        row.push_pending = true;
        row.push_retry_at = now + Math.min(60_000 * 2 ** Math.min(row.push_failures - 1, 10), 3_600_000);
        row.push_lease_token = null;
        row.push_lease_until = null;
        return Promise.resolve({
          data: { state: "failed", failures: row.push_failures, retry_at: new Date(row.push_retry_at).toISOString() },
          error: null,
        });
      }
      row.push_failures = 0;
      row.push_error = null;
      row.push_retry_at = null;
      row.push_ok_at = new Date(now).toISOString();
      if (row.push_pending && !args.p_more) {
        row.push_pending = false;
        row.push_lease_until = now + LEASE;
        return Promise.resolve({ data: { state: "again", history_id: row.history_id }, error: null });
      }
      row.push_pending = row.push_pending || args.p_more === true;
      row.push_lease_token = null;
      row.push_lease_until = null;
      return Promise.resolve({ data: { state: "done", pending: row.push_pending }, error: null });
    }
    if (name === "gmail_sync_mailboxes") return Promise.resolve({ data: [{ ...row }], error: null });
    if (name === "gmail_ingest_message") return Promise.resolve({ data: { logged: 1 }, error: null });
    return Promise.resolve({ data: {}, error: null });
  };
  const fetcher = (async (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("/history?")) {
      running++;
      maxConcurrent = Math.max(maxConcurrent, running);
      try {
        if (gate) await gate;
        if (opts.gmailStatus) return new Response("{}", { status: opts.gmailStatus });
        const q = new URL(u).searchParams;
        const start = BigInt(q.get("startHistoryId") ?? "0");
        const after = records.filter((r) => BigInt(r.id) > start);
        const offset = Number(q.get("pageToken") ?? "0");
        const page = after.slice(offset, offset + HISTORY_PAGE_SIZE);
        const next = offset + HISTORY_PAGE_SIZE < after.length ? String(offset + HISTORY_PAGE_SIZE) : undefined;
        const current = records.length ? records[records.length - 1].id : (row.history_id ?? "100");
        return new Response(JSON.stringify({
          history: page.map((r) => ({ id: r.id, messagesAdded: r.msgs.map((id) => ({ message: { id } })) })),
          historyId: current,
          ...(next ? { nextPageToken: next } : {}),
        }));
      } finally {
        running--;
      }
    }
    if (u.endsWith("/profile")) return new Response(JSON.stringify({ historyId: opts.profileHistory ?? "900" }));
    if (u.includes("/messages?")) {
      const q = new URL(u).searchParams;
      if ((q.get("q") ?? "").startsWith("after:")) {
        const page = Number(q.get("pageToken") ?? "0");
        const more = page + 1 < (opts.catchupPages ?? 1);
        return new Response(JSON.stringify({
          messages: [{ id: `c${page}a` }, { id: `c${page}b` }],
          ...(more ? { nextPageToken: String(page + 1) } : {}),
        }));
      }
      return new Response(JSON.stringify({ messages: [{ id: "recent1" }] }));
    }
    const id = decodeURIComponent(u.split("/messages/")[1].split("?")[0]);
    return new Response(JSON.stringify(msg(id)));
  }) as typeof fetch;
  const logs: string[] = [];
  return {
    row, calls, urls, logs, clock,
    hold() {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
    get maxConcurrent() {
      return maxConcurrent;
    },
    deps: {
      isCron: (a: string | null) => Promise.resolve(a === "Bearer cron"),
      settings: () =>
        opts.settingsError
          ? Promise.reject(new Error("ops_settings: canceling statement due to statement timeout"))
          : Promise.resolve({ push_audience: AUD, push_service_account: SA, topic: "projects/x/topics/y" }),
      jwks: () => Promise.resolve({ keys: [jwk] }),
      now: () => clock.t,
      rpc,
      token: () => Promise.resolve("gmail-token"),
      wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
      fetcher,
      log: (l: string) => logs.push(l),
    },
  };
}
const count = (w: ReturnType<typeof world>, name: string) => w.calls.filter((c) => c.name === name).length;
const historyCalls = (w: ReturnType<typeof world>) => w.urls.filter((u) => u.includes("/history?")).length;
async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

Deno.test("a burst of 20 notifications during one sync: one sync, exactly one follow-up pass, all acknowledged", async () => {
  const w = world({ records: [{ id: "101", msgs: ["g1"] }] });
  const release = w.hold();
  const first = handleGmail(push(101), w.deps);
  await until(() => w.urls.some((u) => u.includes("/history?")), "the first pass is reading Gmail");
  const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => handleGmail(push(102 + i), w.deps)));
  // Every notification in the burst is acknowledged at once (2xx), so Pub/Sub never redelivers it.
  assertEquals(burst.map((r) => r.status), Array(20).fill(200));
  assertEquals((await burst[0].json()).queued, true);
  release();
  const res = await first;
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.passes, 2); // the first pass and exactly one more for the whole burst
  assertEquals(historyCalls(w), 2);
  assertEquals(w.maxConcurrent, 1);
  // Database calls for the whole burst of 21: 21 claims + 2 finishes + 1 ingest. Before #4943 it was 21 x
  // (settings + gmail_sync_mailboxes + gmail_sync_state_set) plus an ingest per message per run.
  assertEquals([count(w, "gmail_push_claim"), count(w, "gmail_push_finish"), count(w, "gmail_ingest_message")], [21, 2, 1]);
  assertEquals(count(w, "gmail_sync_mailboxes") + count(w, "gmail_sync_state_set"), 0);
  assertEquals([w.row.push_pending, w.row.push_lease_token, w.row.history_id], [false, null, "101"]);
});

Deno.test("a notification during a sync gets exactly one more pass, which reads the mail that came meanwhile", async () => {
  const records = [{ id: "101", msgs: ["g1"] }];
  const w = world({ records });
  const release = w.hold();
  const first = handleGmail(push(101), w.deps);
  await until(() => w.urls.some((u) => u.includes("/history?")), "the first pass is reading Gmail");
  records.push({ id: "102", msgs: ["g2"] }); // new mail lands while the first pass is reading
  assertEquals((await handleGmail(push(102), w.deps)).status, 200);
  release();
  const body = await (await first).json();
  assertEquals(body.passes, 2);
  const ingested = w.calls.filter((c) => c.name === "gmail_ingest_message").map((c) => (c.args.p_msg as { gmail_id: string }).gmail_id);
  assert(ingested.includes("g2"), "the follow-up pass read the message that arrived during the first pass");
  assertEquals(w.row.history_id, "102");
  assertEquals(w.row.push_pending, false);
});

Deno.test("no notification during a sync: one pass, no follow-up", async () => {
  const w = world({ records: [{ id: "101", msgs: ["g1"] }] });
  const body = await (await handleGmail(push(101), w.deps)).json();
  assertEquals([body.passes, historyCalls(w), count(w, "gmail_push_finish")], [1, 1, 1]);
});

Deno.test("concurrent invocations for one mailbox: one runs, the other records pending and returns 200", async () => {
  const w = world({ records: [{ id: "101", msgs: ["g1"] }] });
  const release = w.hold();
  const a = handleGmail(push(101), w.deps);
  const b = handleGmail(push(101), w.deps);
  await until(() => w.row.push_pending, "the second invocation recorded pending");
  release();
  const [ra, rb] = await Promise.all([a, b]);
  const bodies = [await ra.json(), await rb.json()];
  assertEquals([ra.status, rb.status], [200, 200]);
  assertEquals(bodies.filter((x) => x.queued === true).length, 1);
  assertEquals(w.maxConcurrent, 1);
});

Deno.test("Gmail 429: recorded on the mailbox with a back-off, acknowledged (202), and later pushes wait without touching Gmail", async () => {
  const w = world({ gmailStatus: 429 });
  const res = await handleGmail(push(101), w.deps);
  assertEquals(res.status, 202); // 2xx: Pub/Sub does not redeliver; the retry is ours
  const body = await res.json();
  assertEquals([body.ok, body.code], [false, "sync_failed"]);
  // [TEST-MOD-APPROVED #4847] the recorded error now names the Gmail call that failed.
  assertEquals([w.row.push_failures, w.row.push_error, w.row.push_pending, w.row.push_lease_token], [1, "gmail 429 (history page 1)", true, null]);
  assertEquals(w.row.push_retry_at, NOW * 1000 + 60_000);
  assert(w.logs.some((l) => l.includes("push failed") && l.includes("gmail 429")), "the failure is logged");
  // Ten more notifications inside the back-off: all acknowledged, no Gmail call, no sync.
  const before = historyCalls(w);
  const more = await Promise.all(Array.from({ length: 10 }, () => handleGmail(push(102), w.deps)));
  assertEquals(more.map((r) => r.status), Array(10).fill(200));
  assertEquals(historyCalls(w), before);
  assertEquals(count(w, "gmail_push_finish"), 1);
});

Deno.test("back-off doubles on each failure and is capped at 60 minutes", async () => {
  const w = world({ gmailStatus: 429 });
  const waits: number[] = [];
  for (let i = 0; i < 9; i++) {
    await handleGmail(push(101), w.deps);
    waits.push((w.row.push_retry_at! - w.clock.t) / 60_000);
    w.row.push_retry_at = w.clock.t - 1; // the back-off has passed (the clock stays inside the push token's life)
  }
  assertEquals(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
});

Deno.test("the scheduled run retries a pending mailbox after its back-off, and success clears the error", async () => {
  const opts = { records: [{ id: "101", msgs: ["g1"] }], gmailStatus: 429 as number | undefined };
  const w = world(opts);
  await handleGmail(push(101), w.deps);
  assertEquals(w.row.push_pending, true);
  opts.gmailStatus = undefined;
  // Too early: the sweep claims, the claim answers back-off, nothing runs.
  let body = await (await handleGmail(cron("backfill"), w.deps)).json();
  assertEquals([body.push.claimed, historyCalls(w)], [0, 1]);
  w.clock.t += 61_000;
  body = await (await handleGmail(cron("backfill"), w.deps)).json();
  assertEquals(body.push.claimed, 1);
  assertEquals([w.row.push_pending, w.row.push_failures, w.row.push_error, w.row.history_id], [false, 0, null, "101"]);
});

Deno.test("a pass that died (lease never finished) is taken over by the scheduled run once its lease expires", async () => {
  const w = world({ records: [{ id: "101", msgs: ["g1"] }] });
  w.row.push_lease_token = "00000000-0000-4000-8000-00000000dead";
  w.row.push_lease_until = w.clock.t - 1;
  const body = await (await handleGmail(cron("recent"), w.deps)).json();
  assertEquals(body.push.claimed, 1);
  assertEquals([w.row.push_lease_token, w.row.history_id], [null, "101"]);
});

Deno.test("Gmail 404 with the last success 10 days ago: every page since then is read, then the history id moves", async () => {
  const tenDaysAgo = new Date(NOW * 1000 - 10 * 86_400_000).toISOString();
  const w = world({ gmailStatus: 404, profileHistory: "900", pushOkAt: tenDaysAgo, catchupPages: 4 });
  const res = await handleGmail(push(101), w.deps);
  assertEquals(res.status, 200);
  const lists = w.urls.filter((u) => u.includes("/messages?")).map((u) => new URL(u).searchParams);
  const after = Math.floor((Date.parse(tenDaysAgo) - CATCHUP_MARGIN_MS) / 1000);
  assertEquals(lists.map((q) => q.get("q")), Array(4).fill(`after:${after}`));
  assertEquals(lists.map((q) => q.get("pageToken")), [null, "1", "2", "3"]);
  const ingested = w.calls.filter((c) => c.name === "gmail_ingest_message").map((c) => (c.args.p_msg as { gmail_id: string }).gmail_id);
  assertEquals(ingested, ["c0a", "c0b", "c1a", "c1b", "c2a", "c2b", "c3a", "c3b"]);
  assertEquals([w.row.history_id, w.row.push_error, w.row.catchup_history], ["900", null, null]);
  assertEquals([w.row.gap_seconds, w.row.gap_closed], [10 * 86_400 + CATCHUP_MARGIN_MS / 1000, true]);
  assert(w.logs.some((l) => l.includes("history id expired")));
});

Deno.test("a catch-up longer than one pass keeps the old history id until its last page, then moves it", async () => {
  const tenDaysAgo = new Date(NOW * 1000 - 10 * 86_400_000).toISOString();
  const clock = { t: NOW * 1000 };
  const w = world({ gmailStatus: 404, profileHistory: "900", pushOkAt: tenDaysAgo, catchupPages: 3, clock });
  const realFetch = w.deps.fetcher;
  w.deps.fetcher = (async (u: string | URL | Request, i?: RequestInit) => {
    if ((new URL(String(u)).searchParams.get("q") ?? "").startsWith("after:")) clock.t += PUSH_PASS_BUDGET_MS;
    return await realFetch(u, i);
  }) as typeof fetch;
  await handleGmail(push(101), w.deps);
  // Budget spent after page 1: progress stored, the history id has NOT moved.
  assertEquals([w.row.history_id, w.row.catchup_history, w.row.catchup_cursor, w.row.push_pending], ["100", "900", "1", true]);
  assertEquals(w.row.gap_closed, false);
  // The scheduled run continues from the stored page (no new 404 needed), page by page.
  await handleGmail(cron("recent"), w.deps);
  assertEquals([w.row.history_id, w.row.catchup_cursor], ["100", "2"]);
  await handleGmail(cron("recent"), w.deps);
  assertEquals([w.row.history_id, w.row.catchup_history, w.row.gap_closed], ["900", null, true]);
  const pages = w.urls.filter((u) => (new URL(u).searchParams.get("q") ?? "").startsWith("after:"))
    .map((u) => new URL(u).searchParams.get("pageToken"));
  assertEquals(pages, [null, "1", "2"]);
});

Deno.test("Gmail 404 with no last success: the catch-up starts at the connect time, limited to 30 days and logged", async () => {
  const w = world({ gmailStatus: 404, profileHistory: "900" });
  w.row.backfill_done_at = new Date(NOW * 1000 - 90 * 86_400_000).toISOString();
  await handleGmail(push(101), w.deps);
  const q = w.urls.map((u) => new URL(u).searchParams.get("q")).find((x) => x?.startsWith("after:"));
  assertEquals(q, `after:${Math.floor((NOW * 1000 - CATCHUP_UNKNOWN_MAX_DAYS * 86_400_000) / 1000)}`);
  assert(w.logs.some((l) => l.includes(`limited to ${CATCHUP_UNKNOWN_MAX_DAYS} days`)));
  assertEquals(w.row.history_id, "900");
  // Connected 5 days ago: that is where it starts, no limit needed.
  const w2 = world({ gmailStatus: 404, profileHistory: "900" });
  w2.row.backfill_done_at = new Date(NOW * 1000 - 5 * 86_400_000).toISOString();
  await handleGmail(push(101), w2.deps);
  const q2 = w2.urls.map((u) => new URL(u).searchParams.get("q")).find((x) => x?.startsWith("after:"));
  assertEquals(q2, `after:${Math.floor((NOW * 1000 - 5 * 86_400_000 - CATCHUP_MARGIN_MS) / 1000)}`);
  assertEquals(w2.logs.some((l) => l.includes("limited to")), false);
});

Deno.test("a long history stops at the time budget, saves what it covered, and leaves the rest pending", async () => {
  const records = Array.from({ length: HISTORY_PAGE_SIZE * 3 }, (_, i) => ({ id: String(101 + i), msgs: [`m${i}`] }));
  const clock = { t: NOW * 1000 };
  const w = world({ records, clock });
  const realFetch = w.deps.fetcher;
  w.deps.fetcher = (async (u: string | URL | Request, i?: RequestInit) => {
    if (String(u).includes("/history?")) clock.t += PUSH_PASS_BUDGET_MS; // each page takes the whole budget
    return await realFetch(u, i);
  }) as typeof fetch;
  const res = await handleGmail(push(101), w.deps);
  assertEquals(res.status, 200);
  const fin = w.calls.find((c) => c.name === "gmail_push_finish")!.args;
  assertEquals([fin.p_more, fin.p_history_id], [true, String(100 + HISTORY_PAGE_SIZE)]);
  assertEquals([w.row.push_pending, w.row.push_lease_token, w.row.history_id], [true, null, String(100 + HISTORY_PAGE_SIZE)]);
});

Deno.test("the claim cannot be recorded (database error): 503 so Pub/Sub keeps the notification; nothing is read", async () => {
  const w = world({ claimError: true });
  const res = await handleGmail(push(101), w.deps);
  assertEquals(res.status, 503);
  assertEquals((await res.json()).code, "claim_failed");
  assertEquals(w.urls.length, 0);
  assert(w.logs.some((l) => l.includes("claim failed")));
});

Deno.test("an unreadable ops_settings is a logged 503 settings_unavailable, never 'not set up'", async () => {
  const w = world({ settingsError: true });
  const res = await handleGmail(push(101), w.deps);
  assertEquals(res.status, 503);
  assertEquals((await res.json()).code, "settings_unavailable");
  assertEquals(w.calls.length, 0);
  assert(w.logs.some((l) => l.includes("settings unreadable")));
});

Deno.test("a mailbox that is off is acknowledged and nothing runs", async () => {
  const w = world({});
  w.row.enabled = false;
  const res = await handleGmail(push(101), w.deps);
  assertEquals([res.status, (await res.json()).ignored, w.urls.length], [200, "mailbox_off", 0]);
});

Deno.test("renew keeps an existing history id; only a mailbox with none takes the watch's", async () => {
  for (const [have, want] of [["100", undefined], [null, "555"]] as const) {
    const w = world({ history: have });
    const calls: Record<string, unknown>[] = [];
    const rpc = w.deps.rpc;
    w.deps.rpc = (name: string, args: Record<string, unknown>) => {
      if (name === "gmail_sync_state_set") calls.push(args.p_patch as Record<string, unknown>);
      return rpc(name, args);
    };
    w.deps.fetcher = (() =>
      Promise.resolve(new Response(JSON.stringify({ historyId: "555", expiration: String(NOW * 1000 + 7 * 86_400_000) })))) as typeof fetch;
    assertEquals((await handleGmail(cron("renew"), w.deps)).status, 200);
    assertEquals(calls[0].history_id, want);
  }
});

Deno.test("on the edge runtime the push is acknowledged at once and the pass finishes in the background", async () => {
  const w = world({ records: [{ id: "101", msgs: ["g1"] }] });
  const release = w.hold();
  const pending: Promise<unknown>[] = [];
  const res = await handleGmail(push(101), { ...w.deps, background: (p: Promise<unknown>) => void pending.push(p) });
  assertEquals([res.status, (await res.json()).running], [200, true]);
  assertEquals(w.row.push_lease_token !== null, true); // still syncing after the answer
  release();
  await Promise.all(pending);
  assertEquals([w.row.push_lease_token, w.row.history_id, count(w, "gmail_push_finish")], [null, "101", 1]);
});
