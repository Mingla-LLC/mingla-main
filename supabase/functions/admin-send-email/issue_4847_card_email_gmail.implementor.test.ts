// #4847: a card email goes through Gmail, from an address the sender may use, with their Gmail signature.
// MINGLA-INVARIANT: I-CARD-EMAIL-FROM-ALLOWED-ONLY | issue #4847 | a card email goes only from the sender's own
//   usemingla.com address or a shared address an admin switched on; never from another person's address, and
//   never through another provider when Gmail can't send.
// Hermetic: cardSend.ts and gmailSend.ts over fakes; Google's token and Gmail endpoints are faked fetchers.
//
//   G-1  the MIME message: multipart/alternative, UTF-8, encoded subject and name, no header injection
//   G-2  From: own address and switched-on shared ones only; someone else's, another domain or a switched-off one is refused
//   G-3  the signature follows the words (cleaned); a signature that can't be read never stops the send
//   G-4  Google's refusals in plain words: not connected, permission missing, not a mailbox; the key is freed to retry
//   G-5  no fallback: nothing but Google is ever called, and a timeout keeps the key (it may have gone)
//   G-6  dedupe with gmail-sync: the log row carries the From mailbox and Gmail's id, the key gmail-sync reads
//   G-7  the preview: exactly the email, blanks marked, nothing tracked, signature status, Gmail connected or not
//   G-8  a retried click with the same send key is not sent twice
//   G-9  the delegated tokens: gmail.send to send, gmail.readonly for the signature, sub = the From mailbox
//   G-10 one layout switch: personal (no Mingla frame) today, branded still available
//
// FAILS-ON-REVERT: without gmailSend.ts this file does not load; with the old Resend send G-2 and G-5 fail.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CARD_EMAIL_LAYOUT,
  type CardSendDeps,
  handleCardPreview,
  handleCardSend,
} from "./cardSend.ts";
import {
  allowedFrom,
  buildMime,
  cleanSignature,
  GMAIL_READ_SCOPE,
  GMAIL_SEND_SCOPE,
  type GmailApi,
  GmailRefusal,
  makeGmailApi,
  pickFrom,
  type SenderChoices,
} from "./gmailSend.ts";
import { parseGmail } from "../gmail-sync/handler.ts";
import {
  type GateCard,
  type GateSend,
  renderFormEmail,
} from "../forms-automation-sender/sender.ts";
import { LOGO_PILL_URL } from "../_shared/email/shell.ts";

const REC = "48470000-0000-4000-8000-0000000026c1";
const KEY = "48470000-0000-4000-8000-0000000026e1";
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
    { address: "hello@usemingla.com", label: "Mingla Hello", enabled: false },
  ],
};
const DOC = [
  {
    id: "a",
    type: "rich_text",
    html:
      '<p>Hi {first_name},</p><p>Your page: <a href="https://usemingla.com/b/lantern">here</a></p>',
  },
];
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
function bodies(mime: string): { text: string; html: string } {
  const parts = mime.split(/\r\n--mingla-[^\r\n]*\r\n/);
  const pick = (type: string) => {
    const p = parts.find((x) => x.startsWith(`Content-Type: ${type}`)) ?? "";
    return decode(p.split("\r\n\r\n")[1]?.split("\r\n--")[0] ?? "");
  };
  return { text: pick("text/plain"), html: pick("text/html") };
}

function fakeGmail(over: Partial<GmailApi> = {}) {
  const sent: Array<{ from: string; mime: string }> = [];
  const api: GmailApi = {
    connected: () => true,
    signature: () =>
      Promise.resolve({
        html:
          '<div><b>Kemi Growth</b><br>Mingla · <a href="https://usemingla.com">usemingla.com</a></div>',
        displayName: "Kemi Growth",
      }),
    send: (from, mime) => {
      sent.push({ from, mime });
      return Promise.resolve({ id: "18c0ffee26", threadId: "18c0ffee26" });
    },
    ...over,
  };
  return { api, sent };
}

function deps(over: Partial<CardSendDeps> = {}, gmail = fakeGmail()) {
  const logged: Array<Record<string, unknown>> = [];
  const claims: Array<{ id: string; release: boolean }> = [];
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
    claim: (id, _r, _b, release = false) => {
      claims.push({ id, release });
      return Promise.resolve(release ? "released" : "claimed");
    },
    log: (row) => {
      logged.push(row);
      return Promise.resolve(true);
    },
    trackBase: "https://project.example.test/functions/v1/forms-track",
    env: (
      n,
    ) => (n === "UNSUBSCRIBE_TOKEN_SECRET" ? "local-test-secret" : undefined),
    newId: () => "48470000-0000-4000-8000-0000000026ff",
    ...over,
  };
  return { d, logged, claims, sent: gmail.sent };
}

Deno.test("G-1 the MIME message: multipart/alternative, UTF-8, encoded subject and name, no header injection", () => {
  const mime = buildMime({
    from: "=?UTF-8?B?" + btoa("x") + "?= <a@usemingla.com>",
    to: "tunde@lantern.example.test\r\nBcc: evil@example.test",
    subject: "Café night\r\nBcc: evil@example.test",
    text: "Bonjour — à bientôt",
    html: "<p>Bonjour — à bientôt</p>",
    boundary: "mingla-1",
    date: new Date("2026-12-11T10:00:00Z"),
  });
  const head = mime.split("\r\n\r\n")[0];
  assert(!/^Bcc:/mi.test(head), "no header can be added");
  assertStringIncludes(
    head,
    'Content-Type: multipart/alternative; boundary="mingla-1"',
  );
  assertStringIncludes(head, "MIME-Version: 1.0");
  const subject = head.match(/^Subject: (.*)$/m)?.[1] ?? "";
  assert(subject.startsWith("=?UTF-8?B?"), subject);
  assertEquals(
    decode(subject.slice(10, -2)),
    "Café night Bcc: evil@example.test",
  );
  const b = bodies(mime);
  assertEquals(b.text, "Bonjour — à bientôt");
  assertEquals(b.html, "<p>Bonjour — à bientôt</p>");
  assertStringIncludes(mime, 'Content-Type: text/plain; charset="UTF-8"');
  assert(mime.trimEnd().endsWith("--mingla-1--"));
});

Deno.test("G-2 From: own and switched-on shared addresses only; anyone else's is refused, nothing sent", async () => {
  assertEquals(allowedFrom(CHOICES).map((c) => c.address), [
    "kemi.growth@usemingla.com",
    "info@usemingla.com",
  ]);
  // Default: their own address.
  const own = deps();
  assertEquals((await handleCardSend(BODY, own.d)).status, 200);
  assertEquals(own.sent[0].from, "kemi.growth@usemingla.com");
  // A shared one switched on.
  const shared = deps();
  assertEquals(
    (await handleCardSend({ ...BODY, from: "INFO@usemingla.com" }, shared.d))
      .status,
    200,
  );
  assertEquals(shared.sent[0].from, "info@usemingla.com");
  assertStringIncludes(shared.sent[0].mime, "<info@usemingla.com>");
  // Someone else's, a switched-off shared one, another domain: refused in words, nothing sent or logged.
  for (
    const from of [
      "ada.owner@usemingla.com",
      "hello@usemingla.com",
      "kemi@example.test",
    ]
  ) {
    const x = deps();
    const r = await handleCardSend({ ...BODY, from }, x.d);
    assertEquals(r.status, 403, from);
    assertEquals(r.json.error, "from_not_allowed");
    assertEquals(x.sent.length + x.logged.length + x.claims.length, 0);
  }
  assertStringIncludes(
    String(
      (pickFrom(CHOICES, "ada.owner@usemingla.com") as { message: string })
        .message,
    ),
    "never from someone else's",
  );
  assertStringIncludes(
    String(
      (pickFrom(CHOICES, "kemi@example.test") as { message: string }).message,
    ),
    "usemingla.com",
  );
  // An own address off the company domain is never offered: the shared one is the default.
  const outside = {
    own: { address: "kemi@example.test", name: "Kemi", allowed: false },
    shared: CHOICES.shared,
  };
  assertEquals(
    (pickFrom(outside, "") as { from: { address: string } }).from.address,
    "info@usemingla.com",
  );
  // Even if the database said "allowed", an outside address is not a From.
  assertEquals(
    allowedFrom({ ...outside, own: { ...outside.own, allowed: true } }).map((
      c,
    ) => c.address),
    ["info@usemingla.com"],
  );
  const none = deps({
    senders: () => Promise.resolve({ own: outside.own, shared: [] }),
  });
  const r = await handleCardSend(BODY, none.d);
  assertEquals([r.status, r.json.error], [403, "no_sender"]);
  assertEquals(none.sent.length, 0);
});

Deno.test("G-3 the signature follows the words, cleaned; a signature that can't be read never stops the send", async () => {
  const x = deps();
  await handleCardSend(BODY, x.d);
  const { text, html } = bodies(x.sent[0].mime);
  const words = html.indexOf("Hi Tunde,");
  const sig = html.indexOf('class="gmail_signature"');
  assert(words > 0 && sig > words, "words, then the signature");
  assertStringIncludes(html, "<b>Kemi Growth</b>");
  assertStringIncludes(text, "Hi Tunde,");
  assertStringIncludes(text, "-- \nKemi Growth");
  assertStringIncludes(
    x.sent[0].mime,
    'From: "Kemi Growth" <kemi.growth@usemingla.com>',
  );
  assertEquals(
    cleanSignature(
      '<p onclick="x()">Hi<script>alert(1)</script><a href="javascript:x">l</a><img src="https://e.test/a.png"></p>',
    ),
    '<p>Hi<a>l</a><img src="https://e.test/a.png"></p>',
  );
  const noSig = deps({}, fakeGmail({ signature: () => Promise.resolve(null) }));
  const r = await handleCardSend(BODY, noSig.d);
  assertEquals(r.status, 200);
  assert(!bodies(noSig.sent[0].mime).html.includes("gmail_signature"));
  const p = await handleCardPreview(
    BODY,
    deps({}, fakeGmail({ signature: () => Promise.resolve(null) })).d,
  );
  assertEquals(p.json.signature, "unavailable");
});

Deno.test("G-4 Google's refusals are plain words; the key is freed to try again", async () => {
  const cases: Array<[unknown, string, number]> = [
    [
      {
        status: 401,
        google: "unauthorized_client",
        googleDescription: "Client is unauthorized to retrieve access tokens",
      },
      "gmail_not_allowed",
      503,
    ],
    [
      {
        status: 400,
        google: "invalid_grant",
        googleDescription: "Invalid email or User ID",
      },
      "gmail_no_mailbox",
      409,
    ],
  ];
  for (const [err, code, status] of cases) {
    const api = makeGmailApi({
      credentials: () => ({
        client_email: "sa@example.iam.test",
        private_key: "x",
      }),
      token: () => Promise.reject(err),
    });
    const x = deps({}, { api, sent: [] });
    const r = await handleCardSend(
      { ...BODY, from: "info@usemingla.com" },
      x.d,
    );
    assertEquals([r.status, r.json.error], [status, code]);
    assertStringIncludes(String(r.json.message), "info@usemingla.com");
    assertStringIncludes(String(r.json.message), "Nothing was sent");
    assertEquals(x.logged.length, 0);
    assertEquals(x.claims.map((c) => c.release), [false, true]);
  }
  // No service account at all.
  const off = makeGmailApi({ credentials: () => null });
  const x = deps({}, { api: off, sent: [] });
  const r = await handleCardSend(BODY, x.d);
  assertEquals([r.status, r.json.error], [503, "gmail_not_connected"]);
  assertStringIncludes(String(r.json.message), "isn't connected");
  // Gmail itself refuses the send: a missing scope, a mailbox without Gmail.
  const scoped = makeGmailApi({
    credentials: () => null,
    token: () => Promise.resolve("tok"),
    fetcher: (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              message: "Request had insufficient authentication scopes.",
            },
          }),
          { status: 403 },
        ),
      )) as unknown as typeof fetch,
  });
  assertEquals(
    (await handleCardSend(BODY, deps({}, { api: scoped, sent: [] }).d)).json
      .error,
    "gmail_not_allowed",
  );
  const noMail = makeGmailApi({
    credentials: () => null,
    token: () => Promise.resolve("tok"),
    fetcher: (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { message: "Mail service not enabled" } }),
          { status: 400 },
        ),
      )) as unknown as typeof fetch,
  });
  assertEquals(
    (await handleCardSend(BODY, deps({}, { api: noMail, sent: [] }).d)).json
      .error,
    "gmail_no_mailbox",
  );
});

Deno.test("G-5 no fallback: only Google is called; a timeout keeps the key because the email may have gone", async () => {
  const urls: string[] = [];
  const fetcher = ((u: string) => {
    urls.push(String(u));
    return Promise.reject(
      Object.assign(new Error("timed out"), { name: "AbortError" }),
    );
  }) as unknown as typeof fetch;
  const api = makeGmailApi({
    credentials: () => null,
    token: () => Promise.resolve("tok"),
    fetcher,
  });
  const x = deps({}, { api, sent: [] });
  const r = await handleCardSend(BODY, x.d);
  assertEquals([r.status, r.json.error], [504, "gmail_unsure"]);
  assertStringIncludes(String(r.json.message), "may have gone");
  assertEquals(x.claims.map((c) => c.release), [false], "the key is kept");
  assertEquals(x.logged.length, 0);
  // The signature (own mailbox, then #4847 M38: the shared info@ it may be an alias on), then the send.
  assert(
    urls.length === 3 &&
      urls.every((u) => u.startsWith("https://gmail.googleapis.com/")),
    urls.join(","),
  );
  // The not-connected path calls nobody at all.
  const none: string[] = [];
  const off = makeGmailApi({
    credentials: () => null,
    fetcher: ((u: string) => {
      none.push(String(u));
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch,
  });
  await handleCardSend(BODY, deps({}, { api: off, sent: [] }).d);
  assertEquals(none, []);
  const src = await Deno.readTextFile(
    new URL("./cardSend.ts", import.meta.url),
  );
  assert(
    !/api\.resend\.com|RESEND_API_KEY/.test(src),
    "the card email has no Resend path",
  );
});

Deno.test("G-6 dedupe with gmail-sync: the log carries the From mailbox and Gmail's id", async () => {
  const x = deps();
  await handleCardSend({ ...BODY, from: "info@usemingla.com" }, x.d);
  assertEquals(x.logged[0].id, KEY);
  assertEquals(x.logged[0].from, "info@usemingla.com");
  assertEquals(x.logged[0].gmail_id, "18c0ffee26");
  assertEquals(x.logged[0].thread_id, "18c0ffee26");
  // What gmail-sync reads from info@'s Sent folder for the same message: the same mailbox and gmail id,
  // the key of crm_email_log's unique (mailbox, gmail_id, record) index, so it is never logged twice.
  const synced = parseGmail({
    id: "18c0ffee26",
    threadId: "18c0ffee26",
    payload: {
      headers: [{ name: "From", value: '"Mingla" <info@usemingla.com>' }, {
        name: "To",
        value: "tunde@lantern.example.test",
      }],
    },
  } as never);
  assertEquals(synced.gmail_id, x.logged[0].gmail_id);
  assertEquals(synced.from, x.logged[0].from);
});

Deno.test("G-7 the preview is exactly the email: From, To, subject, signature, blanks marked, nothing tracked", async () => {
  const x = deps();
  const p = await handleCardPreview(
    { ...BODY, from: "info@usemingla.com" },
    x.d,
  );
  assertEquals(p.status, 200);
  assertEquals(p.json.from, '"Kemi Growth" <info@usemingla.com>');
  assertEquals(p.json.to, "tunde@lantern.example.test");
  assertEquals(p.json.subject, "For Lantern Room");
  assertEquals(p.json.signature, "shown");
  assertEquals(p.json.gmail_connected, true);
  assert(
    !String(p.json.html).includes("forms-track"),
    "no tracked links or pixel in a preview",
  );
  assertStringIncludes(
    String(p.json.html),
    'href="https://usemingla.com/b/lantern"',
  );
  assertEquals(
    (p.json.senders as Array<{ address: string }>).map((s) => s.address),
    ["kemi.growth@usemingla.com", "info@usemingla.com"],
  );
  assertEquals(
    x.sent.length + x.logged.length + x.claims.length,
    0,
    "a preview sends, logs and claims nothing",
  );
  const blank = deps({
    prepare: () =>
      Promise.resolve({
        data: {
          to: "t@e.test",
          sent_by: "kemi.growth@usemingla.com",
          card: { ...CARD, city: null },
        },
        error: null,
      }),
  });
  const pb = await handleCardPreview({
    ...BODY,
    document: [{ type: "rich_text", html: "<p>See you in {city}</p>" }],
  }, blank.d);
  assertEquals(pb.json.blanks, ["city"]);
  assertStringIncludes(String(pb.json.html), 'data-blank="city"');
  assertStringIncludes(String(pb.json.text), "[city]");
  // The same email would be refused on send.
  const sb = await handleCardSend({
    ...BODY,
    document: [{ type: "rich_text", html: "<p>See you in {city}</p>" }],
  }, blank.d);
  assertEquals([sb.status, sb.json.error], [409, "blanks"]);
  assertEquals(blank.sent.length, 0);
});

Deno.test("G-8 a retried click with the same send key is not sent twice", async () => {
  const x = deps({ claim: () => Promise.resolve("sending") });
  const r = await handleCardSend(BODY, x.d);
  assertEquals([r.status, r.json.error], [409, "already_sending"]);
  assertEquals(x.sent.length, 0);
  const y = deps({ claim: () => Promise.resolve("sent") });
  assertEquals((await handleCardSend(BODY, y.d)).json.error, "already_sent");
  assertEquals(y.sent.length, 0);
});

Deno.test("G-9 the delegated tokens: gmail.send to send, gmail.readonly for the signature, sub = the From", async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const pem = `-----BEGIN PRIVATE KEY-----\n${
    btoa(String.fromCharCode(...pkcs8))
  }\n-----END PRIVATE KEY-----\n`;
  const seen: Array<
    { url: string; scope?: string; sub?: string; raw?: string }
  > = [];
  const fetcher = ((u: string, init?: RequestInit) => {
    const url = String(u);
    if (url.includes("oauth2.googleapis.com")) {
      const a =
        new URLSearchParams(String(init?.body ?? "")).get("assertion") ?? "";
      const claims = JSON.parse(
        atob(a.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      );
      seen.push({ url, scope: claims.scope, sub: claims.sub });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: `tok-${claims.scope.split("/").pop()}`,
          }),
        ),
      );
    }
    if (url.includes("/settings/sendAs/")) {
      seen.push({ url });
      return Promise.resolve(
        new Response(
          JSON.stringify({ signature: "<b>Info</b>", displayName: "Mingla" }),
        ),
      );
    }
    seen.push({ url, raw: JSON.parse(String(init?.body ?? "{}")).raw });
    return Promise.resolve(
      new Response(
        JSON.stringify({ id: "18c0ffee99", threadId: "18c0ffee99" }),
      ),
    );
  }) as unknown as typeof fetch;
  const api = makeGmailApi({
    credentials: () => ({
      client_email: "sa@example.iam.test",
      private_key: pem,
    }),
    fetcher,
  });
  const x = deps({}, { api, sent: [] });
  const r = await handleCardSend({ ...BODY, from: "info@usemingla.com" }, x.d);
  assertEquals(r.status, 200);
  const tokens = seen.filter((s) => s.scope);
  assertEquals(tokens.map((t) => [t.scope, t.sub]), [
    [GMAIL_READ_SCOPE, "info@usemingla.com"],
    [GMAIL_SEND_SCOPE, "info@usemingla.com"],
  ]);
  const send = seen.find((s) => s.raw)!;
  assertEquals(
    send.url,
    "https://gmail.googleapis.com/gmail/v1/users/info%40usemingla.com/messages/send",
  );
  const mime = decode(
    send.raw!.replace(/-/g, "+").replace(/_/g, "/").padEnd(
      Math.ceil(send.raw!.length / 4) * 4,
      "=",
    ),
  );
  assertStringIncludes(mime, 'From: "Mingla" <info@usemingla.com>');
  assertStringIncludes(bodies(mime).html, "<b>Info</b>");
  assertEquals(x.logged[0].gmail_id, "18c0ffee99");
  assert(GmailRefusal.name === "GmailRefusal");
});

Deno.test("G-10 one layout switch: personal today (no Mingla frame), branded still available", async () => {
  assertEquals(CARD_EMAIL_LAYOUT, "personal");
  const g: GateSend = {
    action: "send",
    card: CARD,
    send_id: KEY,
    run_id: "card",
    attempts: 1,
    email_kind: "confirmation",
    is_test: false,
    to: "tunde@lantern.example.test",
    step: {
      id: "card",
      type: "email",
      subject: "Hi",
      doc: DOC,
      from: "owner",
      reply_to: "owner",
      action_bar: "off",
    },
    person: {
      email: "tunde@lantern.example.test",
      name: "Tunde Bello",
      answers: {},
      page: "",
      spot: null,
      utm_source: null,
      utm_campaign: null,
      label: "host",
      ads_allowed: false,
      click_source: null,
      time_zone: "Africa/Lagos",
    },
    form: {
      id: "",
      key: "card",
      name: "Email from the card",
      audience: "host",
      fields: [],
      icp: null,
    },
  };
  const d = {
    trackBase: "https://t.example.test",
    env: () => undefined,
    signUnsubscribe: () => Promise.resolve(""),
  };
  const personal = await renderFormEmail(g, d, {
    layout: "personal",
    signatureHtml: "<i>Sig</i>",
  });
  const branded = await renderFormEmail(g, d, { layout: "branded" });
  assert(!personal.html.includes(LOGO_PILL_URL), "personal: no logo header");
  assertStringIncludes(personal.html, "<i>Sig</i>");
  assert(branded.html.includes(LOGO_PILL_URL), "branded: the Mingla frame");
});
