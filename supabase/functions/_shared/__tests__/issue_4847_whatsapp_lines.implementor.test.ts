// #4847 M48 — two WhatsApp lines: the webhook names each event's line, files phone echoes and history, and
// whatsapp-send picks the provider per line from whatsapp_send_check.
//
//   L-1  Twilio: the To number goes to ingest as to_e164 (Mingla US)
//   L-2  Meta: value.metadata.phone_number_id goes to ingest (Mingla Nigeria)
//   L-3  a number on no line: counted as unknown_line, nothing else done, the event closed with the reason
//   L-4  smb_message_echoes: an outbound 'phone' message for the contact (to), deduped by the database
//   L-5  history: messages mapped (ours when from is the business number), progress reported, a declined share
//        imports nothing; smb_app_state_sync stores only the raw event
//   L-6  send on a Meta line: POST /{line phone_number_id}/messages with the system user token; text and template
//        bodies; the sender is passed to the check
//   L-7  send on the Twilio line: From is the line's number (unchanged route)
//   L-8  a refused token on a line marks that line, a refusal from the check is passed on
//   L-9  metaMessagePayload for a photo and a document
//
// Payload shapes follow Meta's "Onboard WhatsApp Business app users" webhook reference (coexistence):
// https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users
// Demo brands and fake numbers only.
//
// Run: deno test --allow-env supabase/functions/_shared/__tests__/issue_4847_whatsapp_lines.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { twilioSignature } from "../twilioWhatsApp.ts";
import { handleWhatsAppWebhook, mapEcho, mapHistory } from "../../whatsapp-webhook/handler.ts";
import { handleWhatsAppSend, metaMessagePayload, sendRoute } from "../../whatsapp-send/handler.ts";
import { hmacSha256Hex } from "../outreachHttp.ts";

const CREDS = { sid: "AC00000000000000000000000000000000", token: "test-auth-token" };
const HOOK = "https://example.test/functions/v1/whatsapp-webhook?provider=twilio";
const META_HOOK = "https://example.test/functions/v1/whatsapp-webhook";
const SECRET = "test-app-secret";
const NG_ID = "48480000000001";
const NG_NUMBER = "2348000099001";

type Call = { name: string; args: Record<string, unknown> };
function recorder(ingestAnswer: (p: Record<string, unknown>) => unknown = () => ({ message_id: "m1", duplicate: false })) {
  const calls: Call[] = [];
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "provider_webhook_record") return Promise.resolve({ data: { id: 7, duplicate: false }, error: null });
    if (name === "whatsapp_ingest_message") return Promise.resolve({ data: ingestAnswer(args.p as Record<string, unknown>), error: null });
    return Promise.resolve({ data: true, error: null });
  };
  return { calls, rpc };
}
const ingested = (calls: Call[]) =>
  calls.filter((c) => c.name === "whatsapp_ingest_message").map((c) => c.args.p as Record<string, unknown>);

const metaDeps = (rpc: ReturnType<typeof recorder>["rpc"], saved: string[] = []) => ({
  appSecret: () => SECRET,
  verifyToken: () => Promise.resolve(null),
  rpc,
  saveMedia: (id: string) => {
    saved.push(id);
    return Promise.resolve(null);
  },
  log: () => {},
});

async function metaReq(payload: unknown): Promise<Request> {
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  return new Request(META_HOOK, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + await hmacSha256Hex(SECRET, raw) },
    body: raw,
  });
}
const change = (field: string, value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "48480000000009", changes: [{ field, value: { messaging_product: "whatsapp", metadata: { display_phone_number: NG_NUMBER, phone_number_id: NG_ID }, ...value } }] }],
});

Deno.test("L-1 Twilio: the To number names the line", async () => {
  const r = recorder();
  const fields = { From: "whatsapp:+15550111222", To: "whatsapp:+15550109001", MessageSid: "SM" + "a".repeat(32), Body: "Hi from Lantern Room" };
  const sig = await twilioSignature(CREDS.token, HOOK, fields);
  const res = await handleWhatsAppWebhook(
    new Request(HOOK, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig }, body: new URLSearchParams(fields).toString() }),
    { appSecret: () => null, verifyToken: () => Promise.resolve(null), rpc: r.rpc, twilio: () => CREDS, publicUrl: () => HOOK, log: () => {} },
  );
  assertEquals(res.status, 200);
  const p = ingested(r.calls)[0];
  assertEquals([p.from, p.to_e164], ["+15550111222", "+15550109001"]);
});

Deno.test("L-2 Meta: metadata.phone_number_id names the line", async () => {
  const r = recorder();
  const res = await handleWhatsAppWebhook(await metaReq(change("messages", {
    contacts: [{ profile: { name: "Harmattan Club" }, wa_id: "2348000011111" }],
    messages: [{ from: "2348000011111", id: "wamid.L2", timestamp: "1799913600", type: "text", text: { body: "Can we move the tasting to Saturday?" } }],
  })), metaDeps(r.rpc));
  assertEquals(res.status, 200);
  const p = ingested(r.calls)[0];
  assertEquals([p.from, p.phone_number_id, p.name, p.body], ["+2348000011111", NG_ID, "Harmattan Club", "Can we move the tasting to Saturday?"]);
});

Deno.test("L-3 a number on no line is counted, not filed", async () => {
  const r = recorder(() => ({ ok: false, reason: "unknown_line" }));
  const saved: string[] = [];
  const res = await handleWhatsAppWebhook(await metaReq(change("messages", {
    messages: [{ from: "2348000011111", id: "wamid.L3", timestamp: "1799913600", type: "image", image: { id: "MEDIA-L3" } }],
  })), metaDeps(r.rpc, saved));
  const out = await res.json();
  assertEquals([res.status, out.messages, out.unknown_line], [200, 0, 1]);
  assertEquals(saved.length, 0, "no media is fetched for a message that was not filed");
  const done = r.calls.find((c) => c.name === "provider_webhook_done");
  assertEquals(done?.args.p_error, "unknown_line x1");
});

Deno.test("L-4 an echo from the phone is an outbound phone message for the contact", async () => {
  const r = recorder();
  const res = await handleWhatsAppWebhook(await metaReq(change("smb_message_echoes", {
    message_echoes: [
      { from: NG_NUMBER, to: "2348000011111", id: "wamid.L4", timestamp: "1799913660", type: "text", text: { body: "Yes, Saturday works." } },
      // A contact known only by a business-scoped user id has no number to file on.
      { from: NG_NUMBER, to_user_id: "NG.bsuid.1", id: "wamid.L4b", timestamp: "1799913661", type: "text", text: { body: "x" } },
    ],
  })), metaDeps(r.rpc));
  const out = await res.json();
  assertEquals(out.echoes, 1);
  const p = ingested(r.calls)[0];
  assertEquals([p.source, p.from, p.contact, p.phone_number_id, p.kind, p.body],
    ["phone", "+" + NG_NUMBER, "+2348000011111", NG_ID, "text", "Yes, Saturday works."]);
  assertEquals(mapEcho({ from: NG_NUMBER, id: "x", type: "text", text: { body: "y" } }, NG_ID), null, "no `to`, no chat");
});

Deno.test("L-5 history: ours and theirs, progress, a declined share, contact sync", async () => {
  const h = {
    metadata: { phase: 0, chunk_order: 1, progress: 62 },
    threads: [{
      id: "2348000033333",
      context: { wa_id: "2348000033333" },
      messages: [
        { from: "2348000033333", from_user_id: "NG.bsuid.2", id: "wamid.H1", timestamp: "1799000000", type: "text", text: { body: "Is the venue confirmed?" }, history_context: { status: "read" } },
        { from: NG_NUMBER, id: "wamid.H2", timestamp: "1799000180", type: "text", text: { body: "Confirmed, see you there" }, history_context: { status: "read" } },
        { from: NG_NUMBER, id: "wamid.H3", timestamp: "1799000240", type: "media_placeholder", history_context: { status: "sent" } },
      ],
    }],
  };
  const mapped = mapHistory(h, NG_ID, "+" + NG_NUMBER);
  assertEquals(mapped.map((m) => [m.direction, m.contact, m.source, m.kind]), [
    ["inbound", "+2348000033333", "history", "text"],
    ["outbound", "+2348000033333", "history", "text"],
    ["outbound", "+2348000033333", "history", "system"],
  ]);
  assertEquals(mapped[0].occurred_at, new Date(1799000000 * 1000).toISOString());

  const r = recorder();
  const res = await handleWhatsAppWebhook(await metaReq(change("history", { history: [h] })), metaDeps(r.rpc));
  const out = await res.json();
  assertEquals([out.history, ingested(r.calls).length], [3, 3]);
  const prog = r.calls.find((c) => c.name === "whatsapp_line_history_progress");
  assertEquals(prog?.args, { p: { phone_number_id: NG_ID }, p_progress: 62 });

  // The database skips a row the export already has: it is not counted.
  const skip = recorder(() => ({ ok: true, duplicate: true, skipped: "already_imported" }));
  const again = await (await handleWhatsAppWebhook(await metaReq(change("history", { history: [h] })), metaDeps(skip.rpc))).json();
  assertEquals(again.history, 0);

  const declined = recorder();
  const d = await (await handleWhatsAppWebhook(await metaReq(change("history", {
    history: [{ errors: [{ code: 2593109, title: "History sync is turned off", message: "x", error_data: { details: "x" } }] }],
  })), metaDeps(declined.rpc))).json();
  assertEquals([d.history, ingested(declined.calls).length], [0, 0]);

  const sync = recorder();
  const s = await handleWhatsAppWebhook(await metaReq(change("smb_app_state_sync", {
    state_sync: [{ type: "contact", contact: { full_name: "Lantern Room", phone_number: "2348000044444" }, action: "add", metadata: { timestamp: "1799000300" } }],
  })), metaDeps(sync.rpc));
  assertEquals(s.status, 200);
  assertEquals(sync.calls.map((c) => c.name), ["provider_webhook_record", "provider_webhook_done"]);
});

function sendDeps(check: Record<string, unknown>, fetchCalls: { url: string; body: string; auth: string }[], status = 200, reply: unknown = { messages: [{ id: "wamid.OUT1" }] }) {
  const r = recorder();
  const fetcher = (input: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(input), body: String(init?.body ?? ""), auth: String((init?.headers as Record<string, string>)?.authorization ?? "") });
    return Promise.resolve(new Response(JSON.stringify(reply), { status }));
  };
  const rpc = (name: string, args: Record<string, unknown>) =>
    name === "whatsapp_send_check" ? (r.calls.push({ name, args }), Promise.resolve({ data: check, error: null })) : r.rpc(name, args);
  return {
    calls: r.calls,
    deps: {
      token: () => "system-user-token",
      phoneNumberId: () => Promise.resolve("ops-settings-id"),
      rpc,
      userRpc: () => (name: string) =>
        Promise.resolve(name === "outreach_whoami" ? { data: { email: "kunle@example.test", name: "Kunle" }, error: null } : { data: {}, error: null }),
      sign: () => Promise.resolve(null),
      fetcher: fetcher as typeof fetch,
      log: () => {},
      env: () => undefined,
      config: () => Promise.resolve({ provider: "twilio" as const, from_e164: "+15550109001", phone_number_id: null }),
      twilio: () => CREDS,
      statusCallback: HOOK,
    },
  };
}
const sendReq = (body: unknown) =>
  new Request("https://example.test/functions/v1/whatsapp-send", { method: "POST", headers: { authorization: "Bearer x" }, body: JSON.stringify(body) });
const NG_CHECK = { ok: true, wa_e164: "+2348000011111", line_key: "ng", provider: "meta", from_e164: "+2348000099001", phone_number_id: NG_ID };

Deno.test("L-6 a Meta line sends from its own phone number id, text and template", async () => {
  const fetchCalls: { url: string; body: string; auth: string }[] = [];
  const { calls, deps } = sendDeps(NG_CHECK, fetchCalls);
  const res = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t-ng", kind: "text", body: "I've moved it." }), deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).line_key, "ng");
  assertEquals(calls.find((c) => c.name === "whatsapp_send_check")?.args, { p_thread: "t-ng", p_kind: "text", p_sender: "kunle@example.test" });
  assertEquals(fetchCalls[0].url, `https://graph.facebook.com/v21.0/${NG_ID}/messages`);
  assertEquals(fetchCalls[0].auth, "Bearer system-user-token");
  assertEquals(JSON.parse(fetchCalls[0].body), {
    messaging_product: "whatsapp", recipient_type: "individual", to: "2348000011111",
    type: "text", text: { body: "I've moved it.\n\nKunle", preview_url: false },
  });
  const rec = calls.find((c) => c.name === "whatsapp_record_outbound");
  assertEquals([rec?.args.p_wamid, rec?.args.p_status], ["wamid.OUT1", "sent"]);

  await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t-ng", kind: "template", template: { name: "mingla_follow_up", language: "en", params: ["Harmattan Club"] } }), deps);
  assertEquals(JSON.parse(fetchCalls[1].body).template, {
    name: "mingla_follow_up", language: { code: "en" },
    components: [{ type: "body", parameters: [{ type: "text", text: "Harmattan Club" }] }],
  });
});

Deno.test("L-7 the Twilio line still sends from its number through Twilio", async () => {
  const fetchCalls: { url: string; body: string; auth: string }[] = [];
  const { deps } = sendDeps({ ok: true, wa_e164: "+15550111222", line_key: "us", provider: "twilio", from_e164: "+15550109001", phone_number_id: null },
    fetchCalls, 201, { sid: "SM" + "b".repeat(32) });
  const res = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t-us", kind: "text", body: "Hello" }), deps);
  assertEquals(res.status, 200);
  assert(fetchCalls[0].url.startsWith("https://api.twilio.com/2010-04-01/Accounts/"));
  const form = new URLSearchParams(fetchCalls[0].body);
  assertEquals([form.get("From"), form.get("To")], ["whatsapp:+15550109001", "whatsapp:+15550111222"]);
  // An old check without line fields falls back to ops_settings (the US line on Twilio).
  assertEquals(sendRoute({ ok: true }, { provider: "twilio", from_e164: "+15550109001", phone_number_id: null }),
    { provider: "twilio", from_e164: "+15550109001", phone_number_id: null, line_key: null });
});

Deno.test("L-8 a refusal from the check is passed on; a refused token marks that line", async () => {
  const none: { url: string; body: string; auth: string }[] = [];
  const refused = sendDeps({ ok: false, code: "not_a_sender", message: "Only the line's senders can send from Mingla Nigeria." }, none);
  const res = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t-ng", kind: "text", body: "Hi" }), refused.deps);
  assertEquals(res.status, 409);
  assertEquals((await res.json()).code, "not_a_sender");
  assertEquals(none.length, 0);

  const fetchCalls: { url: string; body: string; auth: string }[] = [];
  const { calls, deps } = sendDeps(NG_CHECK, fetchCalls, 401, { error: { code: 190, message: "Invalid OAuth access token" } });
  const bad = await handleWhatsAppSend(sendReq({ action: "send", thread_id: "t-ng", kind: "text", body: "Hi" }), deps);
  assertEquals(bad.status, 502);
  assertEquals(calls.find((c) => c.name === "whatsapp_set_connection")?.args,
    { p_ok: false, p_reason: "Meta refused the token.", p_line_key: "ng" });
});

Deno.test("L-9 Meta bodies for a photo and a document", () => {
  assertEquals(metaMessagePayload("+2348000011111", { kind: "image", link: "https://example.test/menu.jpg", caption: "Our menu" }), {
    messaging_product: "whatsapp", recipient_type: "individual", to: "2348000011111",
    type: "image", image: { link: "https://example.test/menu.jpg", caption: "Our menu" },
  });
  assertEquals(metaMessagePayload("+2348000011111", { kind: "document", link: "https://example.test/pack.pdf", filename: "Setup pack.pdf" }).document,
    { link: "https://example.test/pack.pdf", filename: "Setup pack.pdf" });
});
