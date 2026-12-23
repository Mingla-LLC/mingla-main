// #4847 M47 gmail-sync ?mode=recent — with Gmail push (Pub/Sub) not set up, new mail still arrives: the */5 back-fill
// job also reads the last two days of every mailbox whose back-fill is done, and ?mode=recent does it on its own.
// Fake mailboxes on usemingla.com and example.test addresses only.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleGmail, RECENT_MAX_PAGES, RECENT_QUERY } from "../gmail-sync/handler.ts";

type Call = { name: string; args: Record<string, unknown> };
const enc = new TextEncoder();
const b64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const message = (id: string) => ({
  id,
  threadId: "t-" + id,
  internalDate: String(Date.UTC(2029, 0, 16, 9)),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: "Harmattan Club <hello@harmattan-m47.example.test>" },
      { name: "To", value: "info@usemingla.com" },
      { name: "Subject", value: "Re: Friday" },
    ],
    body: { data: b64("See you Friday.") },
  },
});

function deps(opts: {
  cron?: boolean;
  boxes: Array<{ mailbox: string; backfill_done_at: string | null; backfill_cursor?: string | null }>;
  failMailbox?: string;
  pages?: number; // how many pages Gmail has for recent
}) {
  const calls: Call[] = [];
  const urls: string[] = [];
  return {
    calls,
    urls,
    d: {
      isCron: () => Promise.resolve(opts.cron ?? true),
      settings: () => Promise.resolve({}),
      jwks: () => Promise.resolve({ keys: [] }),
      now: () => Date.UTC(2029, 0, 16, 10),
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "gmail_sync_mailboxes") {
          return Promise.resolve({
            data: opts.boxes.map((b) => ({ backfill_from: null, backfill_cursor: null, ...b })),
            error: null,
          });
        }
        if (name === "gmail_ingest_message") return Promise.resolve({ data: { logged: 1 }, error: null });
        return Promise.resolve({ data: {}, error: null });
      },
      token: () => Promise.resolve("gmail-token"),
      wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
      fetcher: ((url: string | URL | Request) => {
        const u = String(url);
        urls.push(u);
        if (opts.failMailbox && u.includes(encodeURIComponent(opts.failMailbox))) {
          return Promise.resolve(new Response("{}", { status: 500 }));
        }
        if (u.includes("/messages?")) {
          const q = new URL(u).searchParams;
          const page = Number(q.get("pageToken") ?? "0");
          const more = page + 1 < (opts.pages ?? 1);
          return Promise.resolve(new Response(JSON.stringify({
            messages: [{ id: `m${page}a` }, { id: `m${page}b` }],
            ...(more ? { nextPageToken: String(page + 1) } : {}),
          })));
        }
        const id = decodeURIComponent(u.split("/messages/")[1].split("?")[0]);
        return Promise.resolve(new Response(JSON.stringify(message(id))));
      }) as typeof fetch,
      log: () => {},
    },
  };
}
const req = (mode: string) => new Request(`https://x.test/functions/v1/gmail-sync?mode=${mode}`, { method: "POST", headers: { authorization: "Bearer cron" } });

Deno.test("recent: each enabled mailbox reads newer_than:2d, ingests and marks last_ok_at", async () => {
  const t = deps({ boxes: [{ mailbox: "info@usemingla.com", backfill_done_at: "2029-01-10T00:00:00Z" }, { mailbox: "kemi@usemingla.com", backfill_done_at: null }] });
  const res = await handleGmail(req("recent"), t.d);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals([body.mailboxes, body.logged, body.failed], [2, 4, 0]);
  const lists = t.urls.filter((u) => u.includes("/messages?"));
  assertEquals(lists.every((u) => new URL(u).searchParams.get("q") === RECENT_QUERY && new URL(u).searchParams.get("maxResults") === "100"), true);
  const states = t.calls.filter((c) => c.name === "gmail_sync_state_set");
  assertEquals(states.map((c) => [c.args.p_mailbox, c.args.p_patch]), [["info@usemingla.com", {}], ["kemi@usemingla.com", {}]]);
});

Deno.test("recent: at most two pages a mailbox", async () => {
  const t = deps({ boxes: [{ mailbox: "info@usemingla.com", backfill_done_at: "2029-01-10T00:00:00Z" }], pages: 5 });
  await handleGmail(req("recent"), t.d);
  assertEquals(t.urls.filter((u) => u.includes("/messages?")).length, RECENT_MAX_PAGES);
});

Deno.test("recent: a mailbox that fails keeps its error, the others still run", async () => {
  const t = deps({ boxes: [{ mailbox: "info@usemingla.com", backfill_done_at: null }, { mailbox: "kemi@usemingla.com", backfill_done_at: null }], failMailbox: "info@usemingla.com" });
  const body = await (await handleGmail(req("recent"), t.d)).json();
  assertEquals([body.mailboxes, body.failed], [1, 1]);
  const info = t.calls.find((c) => c.name === "gmail_sync_state_set" && c.args.p_mailbox === "info@usemingla.com")!;
  assertEquals(String((info.args.p_patch as { error?: string }).error).startsWith("recent: gmail 500"), true);
});

Deno.test("backfill: a mailbox already back-filled gets the recent pass in the same run", async () => {
  const t = deps({ boxes: [{ mailbox: "info@usemingla.com", backfill_done_at: "2029-01-10T00:00:00Z" }, { mailbox: "kemi@usemingla.com", backfill_done_at: null }] });
  const body = await (await handleGmail(req("backfill"), t.d)).json();
  assertEquals(body.recent.mailboxes, 1);
  const lists = t.urls.filter((u) => u.includes("/messages?"));
  const recentLists = lists.filter((u) => new URL(u).searchParams.get("q") === RECENT_QUERY);
  assertEquals(recentLists.length, 1);
  assertEquals(recentLists[0].includes(encodeURIComponent("info@usemingla.com")), true);
  // kemi's back-fill page still runs (after:...)
  assertEquals(lists.some((u) => u.includes(encodeURIComponent("kemi@usemingla.com")) && (new URL(u).searchParams.get("q") ?? "").startsWith("after:")), true);
});

Deno.test("recent needs the scheduled caller", async () => {
  const t = deps({ cron: false, boxes: [{ mailbox: "info@usemingla.com", backfill_done_at: null }] });
  const res = await handleGmail(req("recent"), t.d);
  assertEquals(res.status, 401);
  assertEquals(t.calls.length, 0);
});
