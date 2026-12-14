// #4847 M38 — implementor suite: the signature picker and replies in the same thread (admin-send-email card email,
// setup-request). Fakes only: no network, demo names and example.test addresses.
//
//   S-1 the choice: default is the From's own; "none"; a shared address; someone else's address, HTML or an object
//       is refused and nothing is sent
//   S-2 the signature is read from Gmail: own mailbox first, then the shared mailbox an alias lives on; a signature
//       that can't be read is "unavailable" and the email goes without one
//   S-3 preview and send carry exactly the chosen signature (and the From's own display name); the log row keeps it
//   S-4 card_signatures lists each allowed address as shown / none / unavailable
//   S-5 setup request: preview and send with the chosen signature; the request keeps it; reminders reuse it
//   R-1 reply headers: In-Reply-To and References are "<...>" ids only (no header injection); "Re:" once
//   R-2 a reply goes in the same Gmail thread (same mailbox: the stored thread; another mailbox: looked up by
//       Message-ID), to the card's address, with the thread's subject; the target must be on the card
//
// FAILS-ON-REVERT: without M38's pickSignature / planReply this file does not load; without the signature pick
// S-1 sends with the From's signature; without the reply plan R-2 sends with no thread and no headers.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type CardSendDeps,
  handleCardPreview,
  handleCardSend,
  handleCardSignatures,
} from "./cardSend.ts";
import {
  buildMime,
  type GmailApi,
  isMessageId,
  makeGmailApi,
  messageIds,
  pickSignature,
  planReply,
  reSubject,
  type SenderChoices,
  signatureFor,
} from "./gmailSend.ts";
import { renderSetupEmail } from "../_shared/setupEmail.ts";
import {
  handleSetupRequest,
  runSweep,
  type SetupDeps,
} from "../setup-request/handler.ts";
import type { GateCard } from "../forms-automation-sender/sender.ts";

const REC = "48470038-0000-4000-8000-000000000001";
const KEY = "48470038-0000-4000-8000-0000000000e1";
const PARENT = "48470038-0000-4000-8000-0000000000a1";
const CARD: GateCard = {
  id: REC,
  name: "Lantern Room",
  contact: "Tunde Bello",
  pipeline: "hosts",
  label: "host",
  email: "tunde@lantern.example.test",
  city: "Lagos",
  country: "NG",
  zone: "Africa/Lagos",
  icp: "restaurant_bar",
  grade: "A",
  stage: "contacted",
  owner_email: "ada.owner@usemingla.com",
  owner_name: "Ada Owner",
};
const CHOICES: SenderChoices = {
  own: {
    address: "kemi.growth@usemingla.com",
    name: "Kemi Growth",
    allowed: true,
  },
  shared: [
    { address: "info@usemingla.com", label: "Mingla", enabled: true },
    { address: "hello@usemingla.com", label: "Hello", enabled: false },
  ],
};
const SIGS: Record<
  string,
  { html: string; displayName: string | null } | null
> = {
  "kemi.growth@usemingla.com": {
    html: "<div>Kemi Growth · Mingla</div>",
    displayName: "Kemi Growth",
  },
  "info@usemingla.com": {
    html: "<div>The Mingla team</div>",
    displayName: "Mingla",
  },
};
const DOC = [{ id: "a", type: "rich_text", html: "<p>Hi {first_name},</p>" }];
const BODY = {
  record_id: REC,
  pipeline: "hosts",
  subject: "For {card_name}",
  document: DOC,
  send_key: KEY,
};

function decode(b64: string): string {
  return new TextDecoder().decode(
    Uint8Array.from(atob(b64.replace(/\r\n/g, "")), (c) => c.charCodeAt(0)),
  );
}
function htmlOf(mime: string): string {
  const parts = mime.split(/\r\n--mingla-[^\r\n]*\r\n/);
  const p = parts.find((x) => x.startsWith("Content-Type: text/html")) ?? "";
  return decode(p.split("\r\n\r\n")[1]?.split("\r\n--")[0] ?? "");
}
function head(mime: string): string {
  return mime.split("\r\n\r\n")[0];
}

function fakeGmail(sigs = SIGS, over: Partial<GmailApi> = {}) {
  const sent: Array<{ from: string; mime: string; threadId: string | null }> =
    [];
  const asked: Array<{ address: string; hosts: string[] }> = [];
  const api: GmailApi = {
    connected: () => true,
    signature: (address, hosts = []) => {
      asked.push({ address, hosts });
      return Promise.resolve(
        Object.hasOwn(sigs, address) ? sigs[address] : null,
      );
    },
    send: (from, mime, threadId = null) => {
      sent.push({ from, mime, threadId });
      return Promise.resolve({
        id: "18c0ffee38",
        threadId: threadId ?? "18c0ffee38",
      });
    },
    messageHeaders: (_box, id) =>
      Promise.resolve(
        id === "18c0ffee38"
          ? { messageId: "<sent-38@mail.gmail.com>", references: [] }
          : {
            messageId: "<CAparent@mail.gmail.com>",
            references: ["<CAfirst@mail.gmail.com>"],
          },
      ),
    findThread: () => Promise.resolve("t-in-kemi"),
    ...over,
  };
  return { api, sent, asked };
}

function deps(over: Partial<CardSendDeps> = {}, gmail = fakeGmail()) {
  const logged: Array<Record<string, unknown>> = [];
  const meta: Array<
    { id: string; signature: string; messageId: string | null }
  > = [];
  const targets: Array<{ record: string; email: string }> = [];
  const d: CardSendDeps = {
    prepare: () =>
      Promise.resolve({
        data: {
          to: "tunde@lantern.example.test",
          sent_by: "kemi.growth@usemingla.com",
          card: CARD,
        },
        error: null,
      }),
    senders: () => Promise.resolve(CHOICES),
    gmail: gmail.api,
    claim: (_id, _r, _b, release = false) =>
      Promise.resolve(release ? "released" : "claimed"),
    log: (row) => {
      logged.push(row);
      return Promise.resolve(true);
    },
    replyTarget: (record, email) => {
      targets.push({ record, email });
      return Promise.resolve(
        email === PARENT
          ? {
            data: {
              id: PARENT,
              mailbox: "info@usemingla.com",
              gmail_id: "18c0ffee01",
              thread_id: "t-in-info",
              message_id: "18c0ffee01",
              subject: "Your page on Mingla",
            },
            error: null,
          }
          : {
            data: null,
            error:
              "not_found: That email is no longer on this card, so the reply can't go in its thread.",
          },
      );
    },
    sentMeta: (id, signature, messageId) => {
      meta.push({ id, signature, messageId });
      return Promise.resolve();
    },
    trackBase: "https://project.example.test/functions/v1/forms-track",
    env: () => undefined,
    newId: () => "48470038-0000-4000-8000-0000000000ff",
    ...over,
  };
  return { d, logged, meta, targets, sent: gmail.sent, asked: gmail.asked };
}

// ───────────────────────────── signatures ─────────────────────────────
Deno.test("S-1 the choice: the From's own by default, none, a shared one; someone else's, HTML or an object is refused", () => {
  const allowed = [
    {
      address: "kemi.growth@usemingla.com",
      name: "Kemi",
      kind: "own" as const,
    },
    { address: "info@usemingla.com", name: "Mingla", kind: "shared" as const },
  ];
  const from = allowed[0];
  assertEquals(pickSignature(allowed, undefined, from), {
    signature: "kemi.growth@usemingla.com",
  });
  assertEquals(pickSignature(allowed, "", from), {
    signature: "kemi.growth@usemingla.com",
  });
  assertEquals(pickSignature(allowed, "default", allowed[1]), {
    signature: "info@usemingla.com",
  });
  assertEquals(pickSignature(allowed, "NONE", from), { signature: null });
  assertEquals(pickSignature(allowed, " Info@UseMingla.com ", from), {
    signature: "info@usemingla.com",
  });
  for (
    const bad of [
      "ada.owner@usemingla.com",
      "hello@usemingla.com",
      "<b>Evil</b>",
      "tunde@lantern.example.test",
    ]
  ) {
    const r = pickSignature(allowed, bad, from);
    assert("error" in r && r.error === "signature_not_allowed", bad);
  }
  assert("error" in pickSignature(allowed, { html: "<b>x</b>" }, from));
  assert("error" in pickSignature(allowed, 42, from));
});

Deno.test("S-1 a refused signature sends nothing", async () => {
  for (
    const signature of [
      "ada.owner@usemingla.com",
      "<div>Fake signature</div>",
      { address: "info@usemingla.com" },
    ]
  ) {
    const x = deps();
    const r = await handleCardSend({ ...BODY, signature }, x.d);
    assertEquals([r.status, r.json.error], [403, "signature_not_allowed"]);
    assertEquals(x.sent.length, 0);
    assertEquals(x.logged.length, 0);
  }
});

Deno.test("S-2 Gmail: the own mailbox first, then the shared mailbox an alias is on; unreadable is null", async () => {
  const urls: string[] = [];
  const tokens: string[] = [];
  const api = makeGmailApi({
    credentials: () => null,
    token: (box, scope) => {
      tokens.push(`${box}|${scope.split("/").pop()}`);
      return Promise.resolve("tok");
    },
    fetcher: ((u: string) => {
      urls.push(String(u));
      return Promise.resolve(
        String(u).includes(
            "/users/info%40usemingla.com/settings/sendAs/arifat%40usemingla.com",
          )
          ? new Response(
            JSON.stringify({
              signature: "<div>Arifat · Mingla<script>x</script></div>",
              displayName: "Arifat",
            }),
          )
          : new Response("{}", { status: 404 }),
      );
    }) as unknown as typeof fetch,
  });
  const sig = await api.signature("arifat@usemingla.com", [
    "info@usemingla.com",
  ]);
  assertEquals(sig, {
    html: "<div>Arifat · Mingla</div>",
    displayName: "Arifat",
  });
  assertEquals(
    urls.map((u) =>
      u.replace("https://gmail.googleapis.com/gmail/v1/users/", "")
    ),
    [
      "arifat%40usemingla.com/settings/sendAs/arifat%40usemingla.com",
      "info%40usemingla.com/settings/sendAs/arifat%40usemingla.com",
    ],
  );
  assertEquals(tokens, [
    "arifat@usemingla.com|gmail.readonly",
    "info@usemingla.com|gmail.readonly",
  ]);
  assertEquals(await api.signature("nobody@usemingla.com", []), null);
});

Deno.test("S-2 signatureFor: shown, none, unavailable and off", async () => {
  const g = fakeGmail({
    ...SIGS,
    "plain@usemingla.com": { html: "", displayName: null },
  }).api;
  assertEquals(
    (await signatureFor(
      g,
      "kemi.growth@usemingla.com",
      "kemi.growth@usemingla.com",
      [],
    )).state,
    "shown",
  );
  assertEquals(
    (await signatureFor(
      g,
      "kemi.growth@usemingla.com",
      "plain@usemingla.com",
      [],
    )).state,
    "none",
  );
  const un = await signatureFor(
    g,
    "kemi.growth@usemingla.com",
    "gone@usemingla.com",
    [],
  );
  assertEquals([un.state, un.html, un.fromDisplayName], [
    "unavailable",
    "",
    "Kemi Growth",
  ]);
  const off = await signatureFor(g, "kemi.growth@usemingla.com", null, []);
  assertEquals([off.state, off.html, off.address, off.fromDisplayName], [
    "off",
    "",
    null,
    "Kemi Growth",
  ]);
});

Deno.test("S-3 preview: exactly the chosen signature, the From's own name; none shows none", async () => {
  const x = deps();
  const p = await handleCardPreview({
    ...BODY,
    signature: "info@usemingla.com",
  }, x.d);
  assertEquals(p.status, 200);
  assertStringIncludes(String(p.json.html), "The Mingla team");
  assert(
    !String(p.json.html).includes("Kemi Growth · Mingla"),
    "only the chosen signature",
  );
  assertEquals([p.json.signature, p.json.signature_address], [
    "shown",
    "info@usemingla.com",
  ]);
  assertEquals(p.json.from, '"Kemi Growth" <kemi.growth@usemingla.com>');
  // The alias lookup is offered the shared mailboxes this person may use.
  assertEquals(
    x.asked.find((a) => a.address === "info@usemingla.com")?.hosts,
    [],
  );
  assertEquals(
    x.asked.find((a) => a.address === "kemi.growth@usemingla.com")?.hosts,
    ["info@usemingla.com"],
  );
  const none = await handleCardPreview(
    { ...BODY, signature: "none" },
    deps().d,
  );
  assertEquals([none.json.signature, none.json.signature_address], [
    "off",
    null,
  ]);
  assert(!String(none.json.html).includes("gmail_signature"));
  const dflt = await handleCardPreview(BODY, deps().d);
  assertEquals([dflt.json.signature, dflt.json.signature_address], [
    "shown",
    "kemi.growth@usemingla.com",
  ]);
  // A signature that can't be read: the preview says so and the email shows none.
  const un = await handleCardPreview({
    ...BODY,
    signature: "info@usemingla.com",
  }, deps({}, fakeGmail({ ...SIGS, "info@usemingla.com": null })).d);
  assertEquals(un.json.signature, "unavailable");
  assert(!String(un.json.html).includes("gmail_signature"));
});

Deno.test("S-3 send: the chosen signature goes and is kept on the log row with the email's Message-ID", async () => {
  const x = deps();
  const r = await handleCardSend(
    { ...BODY, signature: "info@usemingla.com" },
    x.d,
  );
  assertEquals(r.status, 200);
  const html = htmlOf(x.sent[0].mime);
  assertStringIncludes(html, "The Mingla team");
  assert(!html.includes("Kemi Growth · Mingla"));
  assertEquals(x.meta, [{
    id: "48470038-0000-4000-8000-0000000000e1",
    signature: "info@usemingla.com",
    messageId: "<sent-38@mail.gmail.com>",
  }]);
  const n = deps();
  await handleCardSend({ ...BODY, signature: "none" }, n.d);
  assert(!htmlOf(n.sent[0].mime).includes("gmail_signature"));
  assertEquals(n.meta[0].signature, "none");
  // Unavailable: sent without one (as before the picker), kept as the address asked for.
  const u = deps({}, fakeGmail({ ...SIGS, "kemi.growth@usemingla.com": null }));
  assertEquals((await handleCardSend(BODY, u.d)).status, 200);
  assert(!htmlOf(u.sent[0].mime).includes("gmail_signature"));
});

Deno.test("S-4 card_signatures: each address this person may use, shown / none / unavailable", async () => {
  const x = deps(
    {},
    fakeGmail({
      "kemi.growth@usemingla.com": null,
      "info@usemingla.com": { html: "", displayName: null },
    }),
  );
  const r = await handleCardSignatures(x.d);
  assertEquals(r.json.signatures, [
    {
      address: "kemi.growth@usemingla.com",
      name: "Kemi Growth",
      kind: "own",
      state: "unavailable",
    },
    {
      address: "info@usemingla.com",
      name: "Mingla",
      kind: "shared",
      state: "none",
    },
  ]);
});

// ───────────────────────────── setup request ─────────────────────────────
const WORDS = {
  subject: "Let's get {business} live",
  headline: "Let's get {business} live",
  before: [{ type: "rich_text", html: "<p>Hi {first_name},</p>" }],
  button: "Open your setup page",
  after: [{ type: "rich_text", html: "<p>Mingla</p>" }],
};
const TOKENS = {
  first_name: "Ada",
  business: "Lantern Room",
  owner_first_name: "Sam",
  owner_name: "Sam Demo",
  city: "Lagos",
  name: "Ada Okafor",
};

Deno.test("S-5 the setup email carries the signature under the words, in HTML and text", () => {
  const e = renderSetupEmail({
    words: WORDS,
    values: TOKENS,
    link: "https://host.usemingla.com/s/abcdefabcdef",
    summary: [],
    markBlanks: false,
    signatureHtml: "<div>The Mingla team<br>usemingla.com</div>",
  });
  assertStringIncludes(e.html, 'class="gmail_signature"');
  assertStringIncludes(e.html, "The Mingla team");
  assertStringIncludes(e.text, "-- \nThe Mingla team\nusemingla.com");
  const none = renderSetupEmail({
    words: WORDS,
    values: TOKENS,
    link: null,
    summary: [],
    markBlanks: false,
  });
  assert(!none.html.includes("gmail_signature"));
});

function setupDeps(gmail = fakeGmail(), kept: string | null = null) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const prepared = {
    record: { id: REC, name: "Ada Okafor" },
    tokens: TOKENS,
    to_email: "ada@lanternroom.example.test",
    pack: {
      id: "48470032-0000-4000-a000-000000000001",
      label: "Restaurant / café",
      icp: "restaurant_bar",
      version: 1,
      draft_only: false,
    },
    version: 1,
    items: [{
      key: "about",
      label: "About",
      section: "page",
      kind: "long_text",
      required: true,
      asked: true,
      on_mingla: false,
    }],
    email: WORDS,
    whatsapp: {
      request_template: "setup_request",
      reminder_template: "setup_reminder",
      language: "en",
    },
    channels: {
      email: { ok: true, code: null, why: null },
      whatsapp: {
        ok: false,
        manual: false,
        code: "no_phone",
        why: "No phone.",
        phone: null,
        live: false,
        template_state: "not_submitted",
        price_usd: null,
      },
    },
    default_channels: ["email"],
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "setup_send_prepare") {
      return Promise.resolve({ data: prepared, error: null });
    }
    if (name === "outreach_email_senders") {
      return Promise.resolve({ data: CHOICES, error: null });
    }
    if (name === "setup_request_create") {
      return Promise.resolve({
        data: {
          request: { id: "48470038-0000-4000-8000-0000000000c1" },
          code: "abcdefabcdef",
          url: "https://host.usemingla.com/s/abcdefabcdef",
          existing: false,
          sent: false,
          sent_via: [],
        },
        error: null,
      });
    }
    if (name === "outreach_whoami") {
      return Promise.resolve({
        data: { email: "kemi.growth@usemingla.com" },
        error: null,
      });
    }
    if (name === "setup_request_signature_get") {
      return Promise.resolve({
        data: { signature: kept, hosts: ["info@usemingla.com"] },
        error: null,
      });
    }
    if (name === "setup_sweep_claim") {
      return Promise.resolve({
        data: {
          reminders: [{
            request_id: "48470038-0000-4000-8000-0000000000c1",
            n: 1,
            channels: ["email"],
            sender_email: "kemi.growth@usemingla.com",
            url: "https://host.usemingla.com/s/abcdefabcdef",
            code: "abcdefabcdef",
            tokens: TOKENS,
            to_email: "ada@lanternroom.example.test",
            reminder: { ...WORDS, subject: "Still open" },
            whatsapp: { reminder_template: "setup_reminder", language: "en" },
            summary: [],
            wa_e164: null,
            whatsapp_live: false,
            contact_rule: null,
            record_id: REC,
          }],
          call_tasks: 0,
          expiry_tasks: 0,
          stopped: 0,
        },
        error: null,
      });
    }
    return Promise.resolve({ data: {}, error: null });
  };
  const d: SetupDeps = {
    rpc,
    userRpc: () => rpc,
    gmail: gmail.api,
    copyObject: () => Promise.resolve(true),
    publicUrl: (b, p) => `https://storage.example.test/${b}/${p}`,
    isCron: () => Promise.resolve(false),
    env: () => undefined,
    newId: () => "48470038-0000-4000-8000-0000000000d1",
    log: () => {},
  };
  return { d, calls, sent: gmail.sent };
}
const req = (body: Record<string, unknown>) =>
  new Request("https://x.example.test/setup-request", {
    method: "POST",
    headers: { authorization: "Bearer user" },
    body: JSON.stringify(body),
  });

Deno.test("S-5 setup preview and send: the chosen signature; refused when not allowed; kept on the request", async () => {
  const x = setupDeps();
  const p = await handleSetupRequest(
    req({ action: "preview", record_id: REC, signature: "info@usemingla.com" }),
    x.d,
  );
  assertEquals([p.status, p.json.signature, p.json.signature_address], [
    200,
    "shown",
    "info@usemingla.com",
  ]);
  assertStringIncludes(
    String((p.json.email as { html: string }).html),
    "The Mingla team",
  );
  const bad = await handleSetupRequest(
    req({
      action: "send",
      record_id: REC,
      pack_id: "48470032-0000-4000-a000-000000000001",
      channels: ["email"],
      send_key: KEY,
      signature: "ada.owner@usemingla.com",
    }),
    x.d,
  );
  assertEquals([bad.status, bad.json.error], [403, "signature_not_allowed"]);
  assertEquals(x.sent.length, 0);
  assert(
    !x.calls.some((c) => c.name === "setup_request_create"),
    "nothing made",
  );
  const s = await handleSetupRequest(
    req({
      action: "send",
      record_id: REC,
      pack_id: "48470032-0000-4000-a000-000000000001",
      channels: ["email"],
      send_key: KEY,
      signature: "none",
    }),
    x.d,
  );
  assertEquals(s.status, 200);
  assert(!htmlOf(x.sent[0].mime).includes("gmail_signature"));
  assertEquals(
    x.calls.find((c) => c.name === "setup_request_signature_set")?.args
      .p_signature,
    "none",
  );
  assertEquals(
    x.calls.find((c) => c.name === "outreach_email_sent_meta")?.args
      .p_signature,
    "none",
  );
});

Deno.test("S-5 reminders reuse the signature kept on the request (none, another address, or the sender's own)", async () => {
  const none = setupDeps(fakeGmail(), "none");
  await runSweep(none.d, "2026-12-13T10:00:00Z");
  assertEquals(none.sent.length, 1);
  assert(!htmlOf(none.sent[0].mime).includes("gmail_signature"));
  const info = setupDeps(fakeGmail(), "info@usemingla.com");
  await runSweep(info.d, "2026-12-13T10:00:00Z");
  assertStringIncludes(htmlOf(info.sent[0].mime), "The Mingla team");
  assertStringIncludes(
    head(info.sent[0].mime),
    '"Kemi Growth" <kemi.growth@usemingla.com>',
  );
  const legacy = setupDeps(fakeGmail(), null);
  await runSweep(legacy.d, "2026-12-13T10:00:00Z");
  assertStringIncludes(htmlOf(legacy.sent[0].mime), "Kemi Growth · Mingla");
});

// ───────────────────────────── replies ─────────────────────────────
Deno.test("R-1 reply headers: only <...> ids, no header injection; Re: once", () => {
  assertEquals(messageIds("<a@b.example> junk <c@d.example>"), [
    "<a@b.example>",
    "<c@d.example>",
  ]);
  assertEquals(messageIds("<a@b>\r\nBcc: evil@example.test"), ["<a@b>"]);
  assert(isMessageId("<CAx+1=y@mail.gmail.com>"));
  assert(!isMessageId("18c0ffee01"));
  assert(!isMessageId("<a@b> <c@d>"));
  assertEquals(reSubject("Your page"), "Re: Your page");
  assertEquals(reSubject("RE: Your page"), "RE: Your page");
  assertEquals(reSubject("Line\r\nBcc: x"), "Re: Line Bcc: x");
  assertEquals(reSubject(null), "Re: (no subject)");
  const mime = buildMime({
    from: "a@usemingla.com",
    to: "t@example.test",
    subject: "Re: x",
    text: "t",
    html: "<p>t</p>",
    boundary: "mingla-r",
    inReplyTo: "<p@x.example>\r\nBcc: evil@example.test",
    references: "<f@x.example> <p@x.example>\r\nX-Evil: 1",
  });
  const h = head(mime);
  assertStringIncludes(h, "In-Reply-To: <p@x.example>\r\n");
  assertStringIncludes(h, "References: <f@x.example> <p@x.example>\r\n");
  assert(!/^(Bcc|X-Evil):/mi.test(h), h);
  assert(
    !/^In-Reply-To:/m.test(
      head(
        buildMime({
          from: "a@usemingla.com",
          to: "t@example.test",
          subject: "x",
          text: "t",
          html: "t",
          boundary: "b",
        }),
      ),
    ),
  );
});

Deno.test("R-2 planReply: same mailbox keeps the stored thread; another mailbox looks it up by Message-ID", async () => {
  const g = fakeGmail().api;
  const t = {
    id: PARENT,
    mailbox: "info@usemingla.com",
    gmail_id: "18c0ffee01",
    thread_id: "t-in-info",
    message_id: "18c0ffee01",
    subject: "Your page",
  };
  assertEquals(await planReply(g, t, "info@usemingla.com"), {
    subject: "Re: Your page",
    inReplyTo: "<CAparent@mail.gmail.com>",
    references: "<CAfirst@mail.gmail.com> <CAparent@mail.gmail.com>",
    threadId: "t-in-info",
  });
  assertEquals(
    (await planReply(g, t, "kemi.growth@usemingla.com")).threadId,
    "t-in-kemi",
  );
  // Gmail can't be read: the stored Message-ID (a synced email) still threads it.
  const blind = fakeGmail(SIGS, {
    messageHeaders: () => Promise.resolve(null),
    findThread: () => Promise.resolve(null),
  }).api;
  assertEquals(
    await planReply(
      blind,
      { ...t, message_id: "<CAstored@mail.gmail.com>" },
      "kemi.growth@usemingla.com",
    ),
    {
      subject: "Re: Your page",
      inReplyTo: "<CAstored@mail.gmail.com>",
      references: "<CAstored@mail.gmail.com>",
      threadId: null,
    },
  );
});

Deno.test("R-2 a reply from the card: same thread, Re: subject (whatever the screen sent), to the card's address", async () => {
  const x = deps();
  const r = await handleCardSend({
    ...BODY,
    subject: "Something else",
    from: "info@usemingla.com",
    reply_to: PARENT,
  }, x.d);
  assertEquals(r.status, 200);
  assertEquals(x.targets, [{ record: REC, email: PARENT }]);
  assertEquals(x.sent[0].threadId, "t-in-info");
  const h = head(x.sent[0].mime);
  assertStringIncludes(h, "Subject: Re: Your page on Mingla\r\n");
  assertStringIncludes(h, "To: tunde@lantern.example.test\r\n");
  assertStringIncludes(h, "In-Reply-To: <CAparent@mail.gmail.com>\r\n");
  assertStringIncludes(
    h,
    "References: <CAfirst@mail.gmail.com> <CAparent@mail.gmail.com>\r\n",
  );
  assertEquals([x.logged[0].thread_id, x.logged[0].subject], [
    "t-in-info",
    "Re: Your page on Mingla",
  ]);
  assertEquals([r.json.reply, r.json.thread_id], [true, "t-in-info"]);
  // The preview shows the reply's subject too.
  const p = await handleCardPreview({ ...BODY, reply_to: PARENT }, deps().d);
  assertEquals([p.json.subject, p.json.reply], [
    "Re: Your page on Mingla",
    true,
  ]);
});

Deno.test("R-2 a reply to an email not on this card, or a bad id, sends nothing", async () => {
  const x = deps();
  const r = await handleCardSend({
    ...BODY,
    reply_to: "48470038-0000-4000-8000-0000000000a9",
  }, x.d);
  assertEquals([r.status, r.json.error], [404, "not_found"]);
  assertStringIncludes(String(r.json.message), "no longer on this card");
  const bad = await handleCardSend({ ...BODY, reply_to: "t-in-info" }, x.d);
  assertEquals(bad.status, 400);
  const noDeps = deps({ replyTarget: undefined });
  assertEquals(
    (await handleCardSend({ ...BODY, reply_to: PARENT }, noDeps.d)).status,
    400,
  );
  assertEquals(x.sent.length + noDeps.sent.length, 0);
  // A new email (no reply_to) never carries reply headers or a thread.
  const n = deps();
  await handleCardSend(BODY, n.d);
  assertEquals(n.sent[0].threadId, null);
  assert(!/^In-Reply-To:/m.test(head(n.sent[0].mime)));
});

Deno.test("R-2 a thread Gmail no longer knows: sent once more without it (4xx means nothing went)", async () => {
  const posts: Array<Record<string, unknown>> = [];
  const api = makeGmailApi({
    credentials: () => null,
    token: () => Promise.resolve("tok"),
    env: () => undefined,
    fetcher: ((_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}"));
      posts.push(b);
      return Promise.resolve(
        b.threadId
          ? new Response(
            JSON.stringify({ error: { message: "Invalid thread_id value" } }),
            { status: 400 },
          )
          : new Response(
            JSON.stringify({ id: "18c0ffee39", threadId: "18c0ffee39" }),
          ),
      );
    }) as unknown as typeof fetch,
  });
  const mime = buildMime({
    from: "info@usemingla.com",
    to: "info@usemingla.com",
    subject: "Re: x",
    text: "t",
    html: "t",
    boundary: "b",
    inReplyTo: "<p@x.example>",
  });
  assertEquals(await api.send("info@usemingla.com", mime, "gone-thread"), {
    id: "18c0ffee39",
    threadId: "18c0ffee39",
  });
  assertEquals(posts.map((p) => p.threadId ?? null), ["gone-thread", null]);
  // A thread Gmail knows: one call.
  posts.length = 0;
  const ok = makeGmailApi({
    credentials: () => null,
    token: () => Promise.resolve("tok"),
    env: () => undefined,
    fetcher: ((_u: string, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body ?? "{}")));
      return Promise.resolve(
        new Response(JSON.stringify({ id: "18c0ffee40", threadId: "t-live" })),
      );
    }) as unknown as typeof fetch,
  });
  assertEquals(
    (await ok.send("info@usemingla.com", mime, "t-live")).threadId,
    "t-live",
  );
  assertEquals(posts.length, 1);
});

Deno.test("R-3 (#4847 M47) a reply goes to whoever last wrote to us in the thread; a bad address falls back to the card's", async () => {
  const target = (reply_to: string) => (_record: string, _email: string) =>
    Promise.resolve({
      data: {
        id: PARENT, mailbox: "info@usemingla.com", gmail_id: "18c0ffee01", thread_id: "t-in-info",
        message_id: "18c0ffee01", subject: "Your page on Mingla", reply_to,
      },
      error: null,
    });
  const x = deps({ replyTarget: target("Partner@Harmattan.example.test") });
  const r = await handleCardSend({ ...BODY, from: "info@usemingla.com", reply_to: PARENT }, x.d);
  assertEquals(r.status, 200);
  assertStringIncludes(head(x.sent[0].mime), "To: partner@harmattan.example.test\r\n");
  const y = deps({ replyTarget: target("not an address\r\nBcc: someone@example.test") });
  const r2 = await handleCardSend({ ...BODY, from: "info@usemingla.com", reply_to: PARENT }, y.d);
  assertEquals(r2.status, 200);
  assertStringIncludes(head(y.sent[0].mime), "To: tunde@lantern.example.test\r\n");
});
