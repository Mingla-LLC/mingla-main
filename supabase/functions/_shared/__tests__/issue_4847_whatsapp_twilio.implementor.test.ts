// #4847 — WhatsApp through Twilio: signature, mapping, the webhook's Twilio route and the send route.
// Proves I-WEBHOOK-SIGNED-OR-REFUSED (#4847): a Twilio POST with a missing or wrong X-Twilio-Signature
//   is refused with 401 and only the refusal is stored.
//
//   T-1  twilioSignature matches Twilio's published example
//   T-2  mapTwilioInbound / mapTwilioStatus / whatsappConfig
//   T-3  webhook: bad signature → 401, nothing ingested
//   T-4  webhook: signed incoming message → ingested once, TwiML back; a repeat is a duplicate
//   T-5  webhook: signed delivery state → whatsapp_status_update
//   T-6  send: provider twilio sends text from the configured number with the caller's name signed
//   T-7  send: a Twilio template must be a Content SID; params become ContentVariables
//
// Run: deno test --allow-env supabase/functions/_shared/__tests__/issue_4847_whatsapp_twilio.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  mapTwilioInbound,
  mapTwilioStatus,
  twilioSignature,
  whatsappConfig,
} from "../twilioWhatsApp.ts";
import { handleWhatsAppWebhook } from "../../whatsapp-webhook/handler.ts";
import { handleWhatsAppSend } from "../../whatsapp-send/handler.ts";

const CREDS = { sid: "AC00000000000000000000000000000000", token: "test-auth-token" };
const HOOK = "https://example.test/functions/v1/whatsapp-webhook?provider=twilio";
const SID = "SM" + "a".repeat(32);

Deno.test("T-1 twilioSignature matches Twilio's published example", async () => {
  const sig = await twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", {
    CallSid: "CA1234567890ABCDE",
    Caller: "+12349013030",
    Digits: "1234",
    From: "+12349013030",
    To: "+18005551212",
  });
  assertEquals(sig, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
});

Deno.test("T-2 mapping and config", () => {
  const m = mapTwilioInbound({ From: "whatsapp:+2348000000001", MessageSid: SID, Body: "Hello", ProfileName: "Ada" }, new Date("2026-12-14T08:00:00Z"));
  // [TEST-MOD #4847 M48] the mapping also carries the number it was sent to (To), which picks the line.
  assertEquals(m, { wamid: SID, from: "+2348000000001", to_e164: null, name: "Ada", kind: "text", body: "Hello", media_ref: null, occurred_at: "2026-12-14T08:00:00.000Z" });
  const img = mapTwilioInbound({ From: "whatsapp:+2348000000001", MessageSid: "MM" + "b".repeat(32), NumMedia: "1", MediaUrl0: "https://api.twilio.com/media/x", MediaContentType0: "image/jpeg" });
  assertEquals([img?.kind, img?.media_ref, img?.body], ["image", "https://api.twilio.com/media/x", null]);
  assertEquals(mapTwilioInbound({ From: "whatsapp:+2348000000001", MessageSid: "not-a-sid", Body: "x" }), null);
  assertEquals(mapTwilioStatus({ MessageSid: SID, MessageStatus: "undelivered", ErrorCode: "63016" }), { sid: SID, status: "failed", error: "Not delivered (Twilio 63016)" });
  assertEquals(mapTwilioStatus({ MessageSid: SID, MessageStatus: "read" })?.status, "read");
  assertEquals(whatsappConfig({ provider: "twilio", from_e164: "+17165550100" }), { provider: "twilio", from_e164: "+17165550100", phone_number_id: null });
  assertEquals(whatsappConfig({ provider: "other", from_e164: "bad" }).provider, "meta");
});

function rpcRecorder() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const seen = new Set<string>();
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "provider_webhook_record") {
      const key = String(args.p_dedupe_key ?? "");
      const duplicate = key !== "" && seen.has(key);
      seen.add(key);
      return Promise.resolve({ data: { id: calls.length, duplicate }, error: null });
    }
    if (name === "whatsapp_ingest_message") return Promise.resolve({ data: { message_id: "m1" }, error: null });
    return Promise.resolve({ data: true, error: null });
  };
  return { calls, rpc };
}

async function signedPost(fields: Record<string, string>, token = CREDS.token): Promise<Request> {
  const sig = await twilioSignature(token, HOOK, fields);
  return new Request(HOOK, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig },
    body: new URLSearchParams(fields).toString(),
  });
}

const hookDeps = (rpc: ReturnType<typeof rpcRecorder>["rpc"]) => ({
  appSecret: () => null,
  verifyToken: () => Promise.resolve(null),
  rpc,
  twilio: () => CREDS,
  publicUrl: () => HOOK,
  log: () => {},
});

Deno.test("T-3 webhook refuses a bad Twilio signature", async () => {
  const r = rpcRecorder();
  const req = await signedPost({ From: "whatsapp:+2348000000001", MessageSid: SID, Body: "Hi" }, "wrong-token");
  const res = await handleWhatsAppWebhook(req, hookDeps(r.rpc));
  assertEquals(res.status, 401);
  assertEquals(r.calls.map((c) => c.name), ["provider_webhook_record"]);
  assertEquals(r.calls[0].args.p_signature_ok, false);
});

Deno.test("T-4 webhook ingests a signed incoming message once", async () => {
  const r = rpcRecorder();
  const fields = { From: "whatsapp:+2348000000001", To: "whatsapp:+17165550100", MessageSid: SID, Body: "Hi", SmsStatus: "received" };
  const res = await handleWhatsAppWebhook(await signedPost(fields), hookDeps(r.rpc));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "text/xml");
  const ingest = r.calls.filter((c) => c.name === "whatsapp_ingest_message");
  assertEquals(ingest.length, 1);
  assertEquals((ingest[0].args.p as Record<string, unknown>).wamid, SID);
  await handleWhatsAppWebhook(await signedPost(fields), hookDeps(r.rpc));
  assertEquals(r.calls.filter((c) => c.name === "whatsapp_ingest_message").length, 1, "a repeat is a duplicate");
});

Deno.test("T-5 webhook applies a signed delivery state", async () => {
  const r = rpcRecorder();
  const res = await handleWhatsAppWebhook(await signedPost({ MessageSid: SID, MessageStatus: "delivered" }), hookDeps(r.rpc));
  assertEquals(res.status, 200);
  const st = r.calls.find((c) => c.name === "whatsapp_status_update");
  assertEquals(st?.args, { p_wamid: SID, p_status: "delivered", p_error: null });
});

function sendDeps(fetchCalls: { url: string; body: string }[]) {
  const r = rpcRecorder();
  const fetcher = (input: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(input), body: String(init?.body ?? "") });
    return Promise.resolve(new Response(JSON.stringify({ sid: SID, status: "queued" }), { status: 201 }));
  };
  const userRpc = () => (name: string) =>
    Promise.resolve(name === "outreach_whoami" ? { data: { email: "kemi@example.test", name: "Kemi" }, error: null } : { data: {}, error: null });
  const rpc = (name: string, args: Record<string, unknown>) =>
    name === "whatsapp_send_check" ? Promise.resolve({ data: { ok: true, wa_e164: "+2348000000001" }, error: null }) : r.rpc(name, args);
  return {
    calls: r.calls,
    deps: {
      token: () => null,
      phoneNumberId: () => Promise.resolve(null),
      rpc,
      userRpc,
      sign: () => Promise.resolve(null),
      fetcher: fetcher as typeof fetch,
      log: () => {},
      env: () => undefined,
      config: () => Promise.resolve({ provider: "twilio" as const, from_e164: "+17165550100", phone_number_id: null }),
      twilio: () => CREDS,
      statusCallback: HOOK,
    },
  };
}

const sendReq = (body: unknown) =>
  new Request("https://example.test/functions/v1/whatsapp-send", { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify(body) });

Deno.test("T-6 send goes through Twilio from the configured number", async () => {
  const fetchCalls: { url: string; body: string }[] = [];
  const { calls, deps } = sendDeps(fetchCalls);
  const res = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t1", kind: "text", body: "Hello" }), deps);
  assertEquals(res.status, 200);
  assertEquals(fetchCalls.length, 1);
  assert(fetchCalls[0].url.startsWith("https://api.twilio.com/2010-04-01/Accounts/"));
  const form = new URLSearchParams(fetchCalls[0].body);
  assertEquals(form.get("From"), "whatsapp:+17165550100");
  assertEquals(form.get("To"), "whatsapp:+2348000000001");
  assertEquals(form.get("Body"), "Hello\n\nKemi");
  assertEquals(form.get("StatusCallback"), HOOK);
  const rec = calls.find((c) => c.name === "whatsapp_record_outbound");
  assertEquals([rec?.args.p_wamid, rec?.args.p_status], [SID, "sent"]);
});

Deno.test("T-7 a Twilio template is a Content SID with numbered variables", async () => {
  const fetchCalls: { url: string; body: string }[] = [];
  const { deps } = sendDeps(fetchCalls);
  const bad = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t1", kind: "template", template: { name: "hello_world", params: [] } }), deps);
  assertEquals(bad.status, 400);
  assertEquals(fetchCalls.length, 0);
  const hx = "HX" + "c".repeat(32);
  const ok = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t1", kind: "template", template: { name: hx, params: ["Ada", "Harmattan Club"] } }), deps);
  assertEquals(ok.status, 200);
  const form = new URLSearchParams(fetchCalls[0].body);
  assertEquals(form.get("ContentSid"), hx);
  assertEquals(JSON.parse(form.get("ContentVariables") ?? "{}"), { "1": "Ada", "2": "Harmattan Club" });
});
