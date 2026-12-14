// #4847: the test send lock. With MINGLA_SEND_ALLOWLIST set, no email or WhatsApp leaves for anyone off it;
// with it unset (production), nothing changes.
// MINGLA-INVARIANT: I-TEST-SEND-ALLOWLIST | issue #4847 | when MINGLA_SEND_ALLOWLIST is set, every outbound email
//   (Resend, Gmail) and WhatsApp message is refused unless every recipient is allowed; unset, sends are untouched.
// Hermetic: fake fetchers and an injected env.
//
//   SG-1 parse: exact emails, @domain suffixes, E.164 numbers; blank means off
//   SG-2 checkRecipients: off allows all; on needs EVERY recipient; empty list is refused (fail closed)
//   SG-3 guardFetch on Resend (single and batch, to/cc/bcc), Gmail raw MIME, WhatsApp Graph messages
//   SG-4 non-send requests pass (reads, other hosts, WhatsApp read receipts)
//   SG-5 unset env: the inner fetch is called untouched; installSendGuard does not patch globalThis.fetch
//   SG-6 the card email Gmail send is refused before any token call, with code blocked_by_test_allowlist
//   SG-7 the WhatsApp handler refuses an off-list number before Meta is called
//
// FAILS-ON-REVERT: without sendGuard.ts this file does not load; without the gmailSend / whatsapp-send wiring
//   SG-6 and SG-7 fail (the fake provider is called).
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  BLOCKED_BY_TEST_ALLOWLIST,
  checkRecipients,
  guardFetch,
  installSendGuard,
  parseAllowlist,
  recipientsFromMime,
} from "./sendGuard.ts";
import { buildMime, GmailRefusal, makeGmailApi } from "../admin-send-email/gmailSend.ts";
import { handleWhatsAppSend } from "../whatsapp-send/handler.ts";

const ON = (n: string) =>
  n === "MINGLA_SEND_ALLOWLIST" ? "@usemingla.com, guest@example.org ,+234 801 234 5678" : undefined;
const OFF = (_n: string) => undefined;
const quiet = () => {};

function recorder() {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    calls.push(input instanceof Request ? input.url : String(input));
    return new Response(JSON.stringify({ id: "sent-1", messages: [{ id: "wamid.1" }] }), {
      status: 200,
    });
  }) as typeof fetch;
  return { calls, f };
}

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
const b64url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "");

Deno.test("SG-1 parse the allowlist", () => {
  assertEquals(parseAllowlist(undefined), null);
  assertEquals(parseAllowlist("  "), null);
  const l = parseAllowlist("Seth@UseMingla.com,@usemingla.com,+2348012345678")!;
  assert(l.emails.has("seth@usemingla.com"));
  assertEquals(l.domains, ["@usemingla.com"]);
  assert(l.phones.has("2348012345678"));
});

Deno.test("SG-2 every recipient must be allowed; off allows all; empty is refused", () => {
  assertEquals(checkRecipients(["anyone@gmail.com"], { env: OFF }), { ok: true, locked: false });
  assertEquals(checkRecipients(["a@usemingla.com", "GUEST@example.org"], { env: ON, log: quiet }).ok, true);
  assertEquals(checkRecipients(["Seth <x@usemingla.com>"], { env: ON, log: quiet }).ok, true);
  assertEquals(checkRecipients(["+2348012345678", "2348012345678"], { env: ON, log: quiet }).ok, true);
  const r = checkRecipients(["a@usemingla.com", "host@gmail.com"], { env: ON, log: quiet });
  assert(!r.ok);
  if (!r.ok) {
    assertEquals(r.code, BLOCKED_BY_TEST_ALLOWLIST);
    assertEquals(r.blocked, ["host@gmail.com"]);
  }
  // A look-alike domain is not the domain.
  assertEquals(checkRecipients(["x@evilusemingla.com.attacker.io"], { env: ON, log: quiet }).ok, false);
  assertEquals(checkRecipients(["x@notusemingla.com"], { env: ON, log: quiet }).ok, false);
  assertEquals(checkRecipients([], { env: ON, log: quiet }).ok, false);
  assertEquals(checkRecipients(["+2348000000000"], { env: ON, log: quiet }).ok, false);
});

Deno.test("SG-3 guardFetch refuses Resend, Gmail and WhatsApp sends off the list", async () => {
  const { calls, f } = recorder();
  const g = guardFetch(f, ON);
  const blocked = async (res: Response) => {
    assertEquals(res.status, 403);
    const j = await res.json();
    assertEquals(j.code, BLOCKED_BY_TEST_ALLOWLIST);
  };
  await blocked(await g("https://api.resend.com/emails", post({ to: ["a@usemingla.com"], bcc: "x@gmail.com" })));
  await blocked(await g("https://api.resend.com/emails/batch", post([{ to: "a@usemingla.com" }, { to: "b@yahoo.com" }])));
  const mime = buildMime({
    from: "info@usemingla.com",
    to: "host@gmail.com",
    subject: "Hi",
    text: "t",
    html: "<p>t</p>",
    boundary: "b1",
  });
  await blocked(
    await g("https://gmail.googleapis.com/gmail/v1/users/info%40usemingla.com/messages/send", post({ raw: b64url(mime) })),
  );
  await blocked(
    await g("https://graph.facebook.com/v21.0/123/messages", post({ messaging_product: "whatsapp", to: "2348000000000" })),
  );
  await blocked(await g(new Request("https://api.resend.com/emails", post({ to: "z@gmail.com" }))));
  assertEquals(calls.length, 0);

  // Allowed ones go through.
  assertEquals((await g("https://api.resend.com/emails", post({ to: "Seth <seth@usemingla.com>" }))).status, 200);
  const okMime = mime.replace("To: host@gmail.com", "To: seth@usemingla.com");
  assertEquals(recipientsFromMime(okMime), ["seth@usemingla.com"]);
  assertEquals(
    (await g("https://gmail.googleapis.com/gmail/v1/users/info%40usemingla.com/messages/send", post({ raw: b64url(okMime) })))
      .status,
    200,
  );
  assertEquals(
    (await g("https://graph.facebook.com/v21.0/123/messages", post({ messaging_product: "whatsapp", to: "2348012345678" })))
      .status,
    200,
  );
  assertEquals(calls.length, 3);
});

Deno.test("SG-4 non-send requests pass", async () => {
  const { calls, f } = recorder();
  const g = guardFetch(f, ON);
  await g("https://api.resend.com/domains");
  await g("https://gmail.googleapis.com/gmail/v1/users/a/messages?q=x");
  await g("https://graph.facebook.com/v21.0/123/messages", post({ messaging_product: "whatsapp", status: "read", message_id: "w" }));
  await g("https://oauth2.googleapis.com/token", post({ a: 1 }));
  await g("https://graph.facebook.com/v21.0/123/events", post({ data: [] }));
  assertEquals(calls.length, 5);
});

Deno.test("SG-5 unset: untouched fetch, no global patch", async () => {
  const { calls, f } = recorder();
  const g = guardFetch(f, OFF);
  assertEquals((await g("https://api.resend.com/emails", post({ to: "anyone@gmail.com" }))).status, 200);
  assertEquals(calls.length, 1);
  const before = globalThis.fetch;
  assertEquals(installSendGuard(OFF), false);
  assert(globalThis.fetch === before);
});

Deno.test("SG-6 card email via Gmail: refused before any token call", async () => {
  let tokens = 0;
  const { calls, f } = recorder();
  const api = makeGmailApi({
    credentials: () => ({ client_email: "sa@x.iam.gserviceaccount.com", private_key: "k" }),
    token: async () => {
      tokens++;
      return "t";
    },
    fetcher: f,
    env: ON,
  });
  const mime = buildMime({
    from: "info@usemingla.com",
    to: "host@gmail.com",
    subject: "Hi",
    text: "t",
    html: "<p>t</p>",
    boundary: "b1",
  });
  let err: unknown = null;
  const origWarn = console.warn;
  console.warn = quiet;
  try {
    await api.send("info@usemingla.com", mime);
  } catch (e) {
    err = e;
  } finally {
    console.warn = origWarn;
  }
  assert(err instanceof GmailRefusal);
  assertEquals((err as GmailRefusal).code, BLOCKED_BY_TEST_ALLOWLIST);
  assertStringIncludes((err as GmailRefusal).words, "host@gmail.com");
  assertEquals(tokens, 0);
  assertEquals(calls.length, 0);
  // An allowed recipient is sent.
  const sent = await api.send("info@usemingla.com", mime.replace("To: host@gmail.com", "To: kunle@usemingla.com"));
  assertEquals(sent.id, "sent-1");
  assertEquals(tokens, 1);
});

Deno.test("SG-7 WhatsApp send refuses an off-list number before Meta", async () => {
  const { calls, f } = recorder();
  const rpcOk = async (name: string) => {
    if (name === "outreach_whoami") return { data: { email: "a@usemingla.com", name: "A" }, error: null };
    if (name === "whatsapp_thread") return { data: {}, error: null };
    if (name === "whatsapp_send_check") return { data: { ok: true, wa_e164: "+2348000000000" }, error: null };
    return { data: null, error: null };
  };
  const req = () =>
    new Request("http://x/functions/v1/whatsapp-send", {
      method: "POST",
      headers: { authorization: "Bearer u" },
      body: JSON.stringify({ action: "send", thread_id: "t1", kind: "text", body: "hello" }),
    });
  const deps = {
    token: () => "tok",
    phoneNumberId: async () => "123",
    rpc: rpcOk,
    userRpc: () => rpcOk,
    sign: async () => null,
    fetcher: f,
    log: quiet,
    env: ON,
  };
  const res = await handleWhatsAppSend(req(), deps);
  assertEquals(res.status, 403);
  assertEquals((await res.json()).code, BLOCKED_BY_TEST_ALLOWLIST);
  assertEquals(calls.length, 0);
});
