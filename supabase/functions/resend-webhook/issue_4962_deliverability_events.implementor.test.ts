// #4962 — the webhook keeps the deliverability signals Resend sends: email.delivery_delayed (back-off),
// email.suppressed (the provider dropped the email) and suppression.added (Admin counts, no email id).
// Unknown types are still acked and never stored. (supabase-js starts its own timers: sanitizers off.) Driven through handleResendWebhook with a real
// Svix signature; the ingest RPC call is captured from the stubbed fetch.
//
// FAILS-ON-REVERT: removing a type from HANDLED fails W-1/W-2; requiring an email id for
// suppression.added fails W-3.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HANDLED, handleResendWebhook } from "./index.ts";

const SECRET_BYTES = new Uint8Array(32).fill(9);
const SECRET = "whsec_" + btoa(String.fromCharCode(...SECRET_BYTES));

async function sign(id: string, ts: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", SECRET_BYTES, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return "v1," + btoa(String.fromCharCode(...mac));
}

async function deliver(payload: Record<string, unknown>, ingestAnswer: unknown = "delivered") {
  Deno.env.set("RESEND_WEBHOOK_SECRET", SECRET);
  Deno.env.set("SUPABASE_URL", "https://stub.supabase.test");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test");
  const body = JSON.stringify(payload);
  const id = `msg_${crypto.randomUUID()}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify(ingestAnswer), { status: 200, headers: { "Content-Type": "application/json" } }));
    // deno-lint-ignore no-explicit-any
  }) as any;
  try {
    const res = await handleResendWebhook(new Request("https://x.test/", {
      method: "POST",
      body,
      headers: { "svix-id": id, "svix-timestamp": ts, "svix-signature": await sign(id, ts, body) },
    }));
    return { status: res.status, json: await res.json(), calls };
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test({ name: "W-1 email.delivery_delayed is stored through the ingest (status is the database's call)", sanitizeOps: false, sanitizeResources: false }, async () => {
  assert(HANDLED.has("email.delivery_delayed"));
  const r = await deliver({
    type: "email.delivery_delayed",
    created_at: "2026-12-19T10:00:00.000Z",
    data: { email_id: "re_1", from: "Lantern Room <lanternroom@updates.usemingla.com>", to: ["ada@icloud.com"] },
  });
  assertEquals(r.status, 200);
  assertEquals(r.calls.length, 1);
  assert(r.calls[0].url.endsWith("/rest/v1/rpc/mkt_ingest_email_event"), r.calls[0].url);
  assertEquals([r.calls[0].body.p_event_type, r.calls[0].body.p_provider_message_id], ["email.delivery_delayed", "re_1"]);
});

Deno.test({ name: "W-2 email.suppressed is stored through the ingest", sanitizeOps: false, sanitizeResources: false }, async () => {
  assert(HANDLED.has("email.suppressed"));
  const r = await deliver({ type: "email.suppressed", data: { email_id: "re_2", to: ["gone@yahoo.com"] } }, "failed");
  assertEquals(r.status, 200);
  assertEquals(r.calls[0].body.p_event_type, "email.suppressed");
});

Deno.test({ name: "W-3 suppression.added carries no email id and is still stored (Admin counts)", sanitizeOps: false, sanitizeResources: false }, async () => {
  const r = await deliver({ type: "suppression.added", data: { email: "gone@yahoo.com" } }, "stored");
  assertEquals(r.status, 200);
  assertEquals(r.calls.length, 1);
  assertEquals([r.calls[0].body.p_event_type, r.calls[0].body.p_provider_message_id], ["suppression.added", null]);
});

Deno.test({ name: "W-4 an unknown type is acked and never stored; an email event without an id is acked", sanitizeOps: false, sanitizeResources: false }, async () => {
  const unknown = await deliver({ type: "domain.updated", data: {} });
  assertEquals([unknown.status, unknown.json.ignored, unknown.calls.length], [200, "domain.updated", 0]);
  const noId = await deliver({ type: "email.suppressed", data: {} });
  assertEquals([noId.status, noId.json.ignored, noId.calls.length], [200, "no_email_id", 0]);
});
