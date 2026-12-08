// #4809 — "Guests who unsubscribe from a host's email see raw page code".
// Supabase serves edge-function GET responses as text/plain, so the HTML page
// showed as code. Now (mirroring #4273's SMS fix):
//   E-1 GET (mail scanner, preview, the link in an email) changes nothing and
//       redirects to usemingla.com/unsubscribe/email/<token>.
//   E-2 POST opts out at brand scope and answers JSON {ok, scope, brandName}.
//   E-3 POST with ?scope=global or JSON {"scope":"global"} writes a global row.
//   E-4 a mail client's RFC 8058 body (List-Unsubscribe=One-Click) is brand scope.
//   E-5 a bad token answers link_invalid (400) and writes nothing; a token with
//       no brand (#4452) is refused too; a missing secret is 503 unavailable.
//   E-6 the mingla-marketing page exists, is noindex, never measured, and has
//       no page at app/unsubscribe/[token] (it would steal the one-click POST).
// MINGLA-INVARIANT: I-4809-EMAIL-OPT-OUT-ONLY-ON-POST | issue #4809 | An email unsubscribe link never opts out on GET; the opt-out is a POST (the page's button or a mail client's one-click) and the function answers JSON, never HTML.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { EMAIL_OPT_OUT_PAGE, handleEmailOptOut } from "./emailOptOut.ts";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";

const SECRET = "x".repeat(40);
Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", SECRET);

const CAMPAIGN = "48090000-0000-4000-8000-0000000000c1";
const BRAND = "48090000-0000-4000-8000-0000000000b1";
const EMAIL = "guest@example.com";
type Write = { table: string; op: string; payload: unknown };

function fakeAdmin(writes: Write[], opts: { insertError?: { code: string } } = {}) {
  const builder = (table: string) => {
    let op = "select";
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    for (const kind of ["insert", "update"]) {
      chain[kind] = (p?: unknown) => {
        op = kind;
        writes.push({ table, op: kind, payload: p ?? null });
        return chain;
      };
    }
    chain.maybeSingle = () =>
      Promise.resolve({ data: table === "brands" ? { name: "Harmattan Club" } : null, error: null });
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve({
        data: null,
        error: op === "insert" && table === "marketing_unsubscribes" ? opts.insertError ?? null : null,
      }).then(resolve, reject);
    return chain;
  };
  return { from: builder };
}

const token = await signUnsubscribeToken({ campaign_id: CAMPAIGN, recipient_email: EMAIL, brand_id: BRAND });
const url = `https://usemingla.com/unsubscribe/${token}`;
const unsubWrites = (w: Write[]) => w.filter((x) => x.table === "marketing_unsubscribes");

Deno.test("#4809 E-1 GET redirects to the web page and writes nothing", async () => {
  for (const method of ["GET", "HEAD"]) {
    const writes: Write[] = [];
    const res = await handleEmailOptOut(new Request(url, { method }), fakeAdmin(writes), token);
    assertEquals(res.status, 302);
    assertEquals(res.headers.get("location"), `${EMAIL_OPT_OUT_PAGE}/${encodeURIComponent(token)}`);
    assertEquals(res.headers.get("cache-control"), "no-store");
    assertEquals(writes, []);
  }
  // A GET never even needs a database client.
  assertEquals((await handleEmailOptOut(new Request(url), null, token)).status, 302);
});

Deno.test("#4809 E-2 POST writes a brand row and answers JSON", async () => {
  const writes: Write[] = [];
  const res = await handleEmailOptOut(new Request(url, { method: "POST" }), fakeAdmin(writes), token);
  assertEquals(res.status, 200);
  assert(res.headers.get("content-type")!.startsWith("application/json"));
  assertEquals(await res.json(), { ok: true, scope: "brand", brandName: "Harmattan Club" });
  assertEquals(unsubWrites(writes).length, 1);
  assertEquals(unsubWrites(writes)[0].payload, {
    contact_email: EMAIL, channel: "email", scope: "brand",
    reason: "one_click_unsubscribe_link", brand_id: BRAND,
  });
  assert(writes.some((w) => w.table === "marketing_messages" && w.op === "update"));
});

Deno.test("#4809 E-3 global scope by query and by JSON body", async () => {
  for (const req of [
    new Request(`${url}?scope=global`, { method: "POST" }),
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "global" }),
    }),
  ]) {
    const writes: Write[] = [];
    const res = await handleEmailOptOut(req, fakeAdmin(writes), token);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { ok: true, scope: "global", brandName: null });
    const row = unsubWrites(writes)[0].payload as Record<string, unknown>;
    assertEquals(row.scope, "global");
    assert(!("brand_id" in row), "a global row carries no brand");
  }
});

Deno.test("#4809 E-4 RFC 8058 one-click body stays brand scope", async () => {
  const writes: Write[] = [];
  const res = await handleEmailOptOut(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
    fakeAdmin(writes),
    token,
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).scope, "brand");
  assertEquals((unsubWrites(writes)[0].payload as Record<string, unknown>).scope, "brand");
});

Deno.test("#4809 E-5 a duplicate tap is fine; a failed write is a 500", async () => {
  const dup = await handleEmailOptOut(
    new Request(url, { method: "POST" }), fakeAdmin([], { insertError: { code: "23505" } }), token,
  );
  assertEquals(dup.status, 200);
  const bad = await handleEmailOptOut(
    new Request(url, { method: "POST" }), fakeAdmin([], { insertError: { code: "XX000" } }), token,
  );
  assertEquals(bad.status, 500);
  assertEquals(await bad.json(), { ok: false, error: "server" });
});

Deno.test("#4809 E-5 bad, brandless and unconfigured tokens write nothing", async () => {
  const writes: Write[] = [];
  const bad = await handleEmailOptOut(new Request(url, { method: "POST" }), fakeAdmin(writes), "abc.def");
  assertEquals(bad.status, 400);
  assertEquals(await bad.json(), { ok: false, error: "link_invalid" });
  const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
  assertEquals((await handleEmailOptOut(new Request(url, { method: "POST" }), fakeAdmin(writes), tampered)).status, 400);
  const platform = await signUnsubscribeToken({ campaign_id: "form:host-demo", recipient_email: EMAIL, brand_id: null });
  const refused = await handleEmailOptOut(new Request(url, { method: "POST" }), fakeAdmin(writes), platform);
  assertEquals(refused.status, 400);
  assertEquals(await refused.json(), { ok: false, error: "link_invalid" });
  assertEquals(writes, []);
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "short");
  try {
    const down = await handleEmailOptOut(new Request(url, { method: "POST" }), fakeAdmin(writes), token);
    assertEquals(down.status, 503);
    assertEquals(await down.json(), { ok: false, error: "unavailable" });
  } finally {
    Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", SECRET);
  }
  assertEquals(writes, []);
});

const repo = (path: string) => Deno.readTextFile(new URL(`../../../${path}`, import.meta.url));

Deno.test("#4809 E-6 the page exists, is noindex, one button POSTs, no [token] page", async () => {
  const dir = "mingla-marketing/app/unsubscribe/email/[token]";
  const page = await repo(`${dir}/page.tsx`);
  const button = await repo(`${dir}/EmailOptOutButton.tsx`);
  assert(page.includes("publicNoindexMetadata('/unsubscribe'"));
  assert(page.includes("<EmailOptOutButton"));
  assert(!/fetch\(|action=/.test(page), "the server page makes no opt-out call");
  assert(button.startsWith("'use client'"));
  assert(!/useEffect|useLayoutEffect|<form/.test(button), "no request on load");
  assertEquals((button.match(/fetch\(/g) ?? []).length, 1, "exactly one request");
  assert(button.includes("fetch(`/unsubscribe/${encodeURIComponent(token)}`"));
  assert(button.includes("method: 'POST'"));
  assert(button.includes("optOut('global')"));
  for (const copy of [
    "Unsubscribe from all brands", "You’re unsubscribed.", "You’re off every list.",
    "This link isn’t valid.", "Stop emails from this host", "Manage your emails",
  ]) assert((page + button).includes(copy), copy);
  let stolen = true;
  try { await repo("mingla-marketing/app/unsubscribe/[token]/page.tsx"); } catch { stolen = false; }
  assert(!stolen, "a /unsubscribe/[token] page would steal the mail clients' one-click POST");
  const priv = await import("../../../mingla-marketing/lib/analytics-private-routes.ts");
  assertEquals(priv.isAnalyticsPrivatePathname(`/unsubscribe/email/${token}`), true);
  assertEquals(priv.analyticsSafePathname(`/unsubscribe/email/${token}`), "/unsubscribe/email");
});
