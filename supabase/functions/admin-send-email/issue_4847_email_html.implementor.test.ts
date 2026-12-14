// #4847 M39 — implementor suite: a card's emails keep their real HTML (admin-send-email card email, setup-request,
// gmail-sync ingest, the on-demand fetch). Fakes only: no network, demo names and example.test addresses.
// MINGLA-INVARIANT: I-CARD-EMAIL-HTML-CLEANED | issue #4847 | HTML from outside is scrubbed (scripts, frames, handlers, remote styles) before it is kept or shown.
//
//   K-1 a card email keeps its HTML exactly as sent (the MIME text/html part) with its log row
//   K-2 a setup request and its reminder keep their HTML exactly as sent
//   I-1 gmail-sync keeps the text/html part (cleaned), the plain words, attachments with sizes; an HTML-only email
//       gets its words from the HTML; no HTML: text_only
//   I-2 over 512 KB the HTML is not kept: too_large (shown as text)
//   C-1 cleaning: scripts, frames, forms, meta/base/link, event handlers, javascript:/vbscript:/data: links and
//       style expressions go; tracking pixels (1x1, hidden, known trackers, our forms-track pixel) go; our tracked
//       links point at their target again; cid: pictures become an honest placeholder; the look (style) stays
//   F-1 on-demand fetch: staff only (the source RPC as the caller refuses others, nothing is read from Gmail), the
//       mailbox and id come from the database, the HTML is cleaned and kept on the row (cached: a second ask does not
//       call Gmail); gone (404) is kept as gone; Gmail down is not cached
//
// FAILS-ON-REVERT: without emailHtml.ts this file does not load; without keepHtml in handleCardSend K-1 fails;
// without keepSentHtml in setup-request K-2 fails; without the html fields in parseGmail I-1 fails.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type CardSendDeps,
  handleCardEmailHtml,
  handleCardSend,
  type HtmlSource,
} from "./cardSend.ts";
import {
  type GmailApi,
  type GmailPayload,
  type SenderChoices,
} from "./gmailSend.ts";
import {
  HTML_CAP_BYTES,
  htmlToText,
  isTrackingPixel,
  keepableHtml,
  messageParts,
  scrubEmailHtml,
  sentHtml,
  untrackedHref,
} from "../_shared/email/emailHtml.ts";
import { displayName, parseGmail } from "../gmail-sync/handler.ts";
import {
  handleSetupRequest,
  runSweep,
  type SetupDeps,
} from "../setup-request/handler.ts";
import type { GateCard } from "../forms-automation-sender/sender.ts";

const REC = "48470039-0000-4000-8000-000000000001";
const KEY = "48470039-0000-4000-8000-0000000000e1";
const EMAIL = "48470039-0000-4000-8000-0000000000a1";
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
  shared: [{ address: "info@usemingla.com", label: "Mingla", enabled: true }],
};
const b64u = (s: string) => {
  let bin = "";
  for (const x of new TextEncoder().encode(s)) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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

const REPLY_HTML =
  `<html><head><style>.sig{color:gray} @import url(https://evil.example.test/x.css); p{width:expression(alert(1))}</style>
<meta http-equiv="refresh" content="0;url=https://evil.example.test"><base href="https://evil.example.test/"></head>
<body onload="alert(1)"><div dir="ltr">Hi Kemi,<br><br>Photos attached. <a href="javascript:alert(1)">bad</a>
<a href="https://lantern.example.test/menu" onclick="steal()">Our menu</a><script>alert(1)</script>
<iframe src="https://evil.example.test"></iframe><form action="https://evil.example.test"><input name="x"></form>
<img src="https://lantern.example.test/logo.png" alt="Lantern Room" width="120">
<img src="https://tracker.example.test/open.gif" width="1" height="1">
<img src="https://img.example.test/x.png" style="width:1px;height:1px">
<img src="cid:ii_logo123" alt="Logo">
<img src="data:text/html;base64,PHNjcmlwdD4=" alt="x"><img src=x onerror=alert(1)>
<a href="jav&#x61;script:alert(1)">enc</a><a href=" vbscript:msgbox(1)">vb</a>
<p style="color:red;background:url(javascript:alert(1))">styled</p>
<div class="gmail_signature">Tola · Lantern Room<br><a href="https://lantern.example.test">lantern.example.test</a></div>
<div class="gmail_quote"><div class="gmail_attr">On Thu, Kemi wrote:</div><blockquote>Can you send photos?</blockquote></div>
</div></body></html>`;

function gmailWith(
  messages: Record<string, { payload?: GmailPayload } | "gone" | null>,
) {
  const read: string[] = [];
  const sent: Array<{ from: string; mime: string }> = [];
  const api: GmailApi = {
    connected: () => true,
    signature: () =>
      Promise.resolve({
        html: "<div>Kemi Growth · Mingla</div>",
        displayName: "Kemi Growth",
      }),
    send: (from, mime) => {
      sent.push({ from, mime });
      return Promise.resolve({ id: "18c0ffee39", threadId: "18c0ffee39" });
    },
    messageHeaders: () =>
      Promise.resolve({
        messageId: "<sent-39@mail.gmail.com>",
        references: [],
      }),
    message: (box, id) => {
      read.push(`${box}/${id}`);
      return Promise.resolve(Object.hasOwn(messages, id) ? messages[id] : null);
    },
  };
  return { api, read, sent };
}

function deps(
  gmail = gmailWith({}),
  source: (id: string) => { data: HtmlSource | null; error: string | null } =
    () => ({
      data: {
        id: EMAIL,
        mailbox: "info@usemingla.com",
        gmail_id: "18c0ffee01",
        fetchable: true,
      },
      error: null,
    }),
) {
  const kept: Array<
    {
      id: string;
      html: string | null;
      state: string;
      attachments?: unknown;
      text?: unknown;
    }
  > = [];
  const store = new Map<string, string>();
  const d: CardSendDeps = {
    prepare: () =>
      Promise.resolve({
        data: {
          to: CARD.email!,
          sent_by: "kemi.growth@usemingla.com",
          card: CARD,
        },
        error: null,
      }),
    senders: () => Promise.resolve(CHOICES),
    gmail: gmail.api,
    claim: (_id, _r, _b, release = false) =>
      Promise.resolve(release ? "released" : "claimed"),
    log: () => Promise.resolve(true),
    sentMeta: () => Promise.resolve(),
    keepHtml: (id, html, state, attachments = null, text = null) => {
      kept.push({ id, html, state, attachments, text });
      if (html) store.set(id, html);
      return Promise.resolve({
        state: html ? "kept" : state,
        kept: Boolean(html),
      });
    },
    htmlSource: (id) => {
      const s = source(id);
      // As the database does: once kept, there is nothing left to fetch.
      if (s.data && store.has(id)) {
        return Promise.resolve({
          data: { ...s.data, state: "kept", has_html: true, fetchable: false },
          error: null,
        });
      }
      return Promise.resolve(s);
    },
    trackBase: "https://project.example.test/functions/v1/forms-track",
    env: (
      n,
    ) => (n === "UNSUBSCRIBE_TOKEN_SECRET"
      ? "test-secret-not-real"
      : undefined),
    newId: () => "48470039-0000-4000-8000-0000000000ff",
  };
  return { d, kept, read: gmail.read, sent: gmail.sent };
}

// ───────────────────────────── keep on send ─────────────────────────────
Deno.test("K-1 a card email keeps its HTML exactly as sent (the MIME text/html part) with its log row", async () => {
  const x = deps();
  const r = await handleCardSend({
    record_id: REC,
    pipeline: "hosts",
    subject: "Your page",
    send_key: KEY,
    document: [{
      type: "rich_text",
      html:
        '<p>Hi {first_name}, see <a href="https://usemingla.com">Mingla</a></p>',
    }],
  }, x.d);
  assertEquals(r.status, 200);
  assertEquals(x.kept.length, 1);
  assertEquals(x.kept[0].id, KEY);
  assertEquals(x.kept[0].state, "kept");
  assertEquals(
    x.kept[0].html,
    htmlOf(x.sent[0].mime),
    "the HTML kept is byte for byte the HTML that went",
  );
  assertStringIncludes(x.kept[0].html!, "Kemi Growth · Mingla");
});

Deno.test("K-1 a send whose log failed keeps nothing; a keep that fails never fails the send", async () => {
  const x = deps();
  x.d.log = () => Promise.resolve(false);
  const r = await handleCardSend({
    record_id: REC,
    subject: "Hi",
    body: "Hello",
    send_key: KEY,
  }, x.d);
  assertEquals([r.status, x.kept.length], [200, 0]);
  const y = deps();
  y.d.keepHtml = () => Promise.reject(new Error("db down"));
  const r2 = await handleCardSend({
    record_id: REC,
    subject: "Hi",
    body: "Hello",
    send_key: KEY,
  }, y.d);
  assertEquals([r2.status, r2.json.sent], [200, 1]);
});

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
function setupDeps(gmail = gmailWith({}), kept: string | null = null) {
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
          request: { id: "48470039-0000-4000-8000-0000000000c1" },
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
            request_id: "48470039-0000-4000-8000-0000000000c1",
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
    newId: () => "48470039-0000-4000-8000-0000000000d1",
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

Deno.test("K-2 a setup request and its reminder keep their HTML exactly as sent", async () => {
  const x = setupDeps();
  const s = await handleSetupRequest(
    req({
      action: "send",
      record_id: REC,
      pack_id: "48470032-0000-4000-a000-000000000001",
      channels: ["email"],
      send_key: KEY,
    }),
    x.d,
  );
  assertEquals(s.status, 200);
  const keep = x.calls.find((c) => c.name === "crm_email_html_keep");
  assert(keep, "the setup email's HTML is kept");
  assertEquals(keep.args.p_html, htmlOf(x.sent[0].mime));
  assertEquals([keep.args.p_id, keep.args.p_state], [
    "48470039-0000-4000-8000-0000000000d1",
    "kept",
  ]);
  const r = setupDeps(gmailWith({}), "none");
  await runSweep(r.d, "2026-12-13T10:00:00Z");
  const k2 = r.calls.find((c) => c.name === "crm_email_html_keep");
  assert(k2, "the reminder's HTML is kept");
  assertEquals(k2.args.p_html, htmlOf(r.sent[0].mime));
});

// ───────────────────────────── ingest ─────────────────────────────
const gm = (payload: GmailPayload) => ({
  id: "18c0ffee77",
  threadId: "18c0ffee70",
  internalDate: "1765600000000",
  payload: {
    ...payload,
    headers: [
      { name: "From", value: "Tola Testcard <tola.testcard@example.com>" },
      { name: "To", value: "info@usemingla.com" },
      { name: "Subject", value: "Re: Photos" },
      { name: "Message-ID", value: "<CAtola77@mail.example.com>" },
    ],
  },
});

Deno.test("I-1 gmail-sync keeps the cleaned HTML, the plain words and attachments with sizes", () => {
  const m = parseGmail(gm({
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          {
            mimeType: "text/plain",
            body: { data: b64u("Hi Kemi,\n\nPhotos attached.") },
          },
          { mimeType: "text/html", body: { data: b64u(REPLY_HTML) } },
        ],
      },
      {
        mimeType: "image/jpeg",
        filename: "rooftop-night-1.jpg",
        body: { attachmentId: "a1", size: 245760 },
      },
      {
        mimeType: "application/pdf",
        filename: "menu-december.pdf",
        body: { attachmentId: "a2", size: 1048576 },
      },
    ],
  }));
  assertEquals(m.body, "Hi Kemi,\n\nPhotos attached.");
  assertEquals(m.html_state, "kept");
  assertStringIncludes(String(m.html), "Our menu");
  assertStringIncludes(String(m.html), "gmail_signature");
  assert(
    !/<script|onload|onclick|onerror|javascript:/i.test(String(m.html)),
    String(m.html),
  );
  assertEquals(m.attachments, [{ name: "rooftop-night-1.jpg", size: 245760 }, {
    name: "menu-december.pdf",
    size: 1048576,
  }]);
  assertEquals(m.attachment_names, [
    "rooftop-night-1.jpg",
    "menu-december.pdf",
  ]);
});

Deno.test("I-1 the From's display name, quoted or not; none for a bare address", () => {
  assertEquals(
    displayName('"Bello, Tunde" <tunde@lantern.example.test>'),
    "Bello, Tunde",
  );
  assertEquals(
    displayName("Tola Testcard <tola.testcard@example.com>"),
    "Tola Testcard",
  );
  assertEquals(displayName("tola.testcard@example.com"), null);
  assertEquals(displayName("<tola.testcard@example.com>"), null);
});

Deno.test("I-1 an HTML-only email gets its words from the HTML; a plain-only email is text_only", () => {
  const only = parseGmail(
    gm({
      mimeType: "text/html",
      body: {
        data: b64u(
          "<p>Hello&nbsp;there</p><p>Second &amp; last</p><style>p{}</style>",
        ),
      },
    }),
  );
  assertEquals(only.body, "Hello there\nSecond & last");
  assertEquals(only.html_state, "kept");
  const plain = parseGmail(
    gm({ mimeType: "text/plain", body: { data: b64u("Just words") } }),
  );
  assertEquals([plain.body, plain.html, plain.html_state], [
    "Just words",
    null,
    "text_only",
  ]);
});

Deno.test("I-2 over 512 KB the HTML is not kept: too_large, and the words stay", () => {
  const big = `<div>${"x".repeat(HTML_CAP_BYTES + 10)}</div>`;
  const m = parseGmail(gm({
    mimeType: "multipart/alternative",
    parts: [
      { mimeType: "text/plain", body: { data: b64u("Short words") } },
      { mimeType: "text/html", body: { data: b64u(big) } },
    ],
  }));
  assertEquals([m.html, m.html_state, m.body], [
    null,
    "too_large",
    "Short words",
  ]);
  assertEquals(
    keepableHtml(`<p>${"é".repeat(HTML_CAP_BYTES / 2)}</p>`).state,
    "too_large",
    "the cap counts bytes, not characters",
  );
  assertEquals(sentHtml("x".repeat(HTML_CAP_BYTES + 1)).state, "too_large");
  assertEquals(sentHtml("<p>ok</p>"), { html: "<p>ok</p>", state: "kept" });
});

// ───────────────────────────── cleaning ─────────────────────────────
Deno.test("C-1 cleaning: scripts, frames, forms, meta, base, handlers and script links go; the look stays", () => {
  const out = scrubEmailHtml(REPLY_HTML);
  for (
    const bad of [
      "<script",
      "alert(1)</script>",
      "<iframe",
      "<form",
      "<input",
      "<meta",
      "<base",
      "onload",
      "onclick",
      "onerror",
      "javascript:",
      "vbscript:",
      "data:text/html",
      "@import",
      "expression(",
      "jav&#x61;script",
    ]
  ) {
    assert(!out.toLowerCase().includes(bad.toLowerCase()), `${bad} is gone`);
  }
  assertStringIncludes(out, "<style>.sig{color:gray}");
  assertStringIncludes(out, 'href="https://lantern.example.test/menu"');
  assertStringIncludes(out, 'src="https://lantern.example.test/logo.png"');
  assertStringIncludes(out, 'class="gmail_quote"');
  assertStringIncludes(out, '<span data-mingla-cid="">[Image: Logo]</span>');
});

Deno.test("C-1 tracking pixels go (1x1, hidden, known trackers, our forms-track pixel); real pictures stay", () => {
  assert(
    isTrackingPixel(
      '<img src="https://a.example.test/x.gif" width="1" height="1">',
    ),
  );
  assert(
    isTrackingPixel(
      '<img src="https://a.example.test/x.gif" width=0 height=0>',
    ),
  );
  assert(
    isTrackingPixel(
      '<img src="https://a.example.test/x.png" style="width:1px;height:1px;border:0">',
    ),
  );
  assert(
    isTrackingPixel(
      '<img src="https://project.example.test/functions/v1/forms-track?o=48470039-0000-4000-8000-0000000000ff.sig">',
    ),
  );
  assert(
    isTrackingPixel(
      '<img src="https://us1.list-manage.com/track/open.php?u=1">',
    ),
  );
  assert(
    isTrackingPixel('<img src="https://mailtrack.io/trace/mail/abc.png">'),
  );
  assert(
    !isTrackingPixel(
      '<img src="https://lantern.example.test/logo.png" alt="Lantern Room" width="120" height="40">',
    ),
  );
  const out = scrubEmailHtml(
    '<p>Hi</p><img src="https://a.example.test/o.gif" width="1" height="1"><img src="https://lantern.example.test/logo.png" alt="L">',
  );
  assertEquals(
    out,
    '<p>Hi</p><img src="https://lantern.example.test/logo.png" alt="L">',
  );
});

Deno.test("C-1 our tracked links point at their target again (opening the thread never counts a click)", () => {
  const tracked =
    "https://project.example.test/functions/v1/forms-track?s=48470039-0000-4000-8000-0000000000ff&amp;u=https%3A%2F%2Fusemingla.com%2Fhost%3Fa%3D1%26b%3D2&amp;h=sig";
  assertEquals(
    untrackedHref(tracked),
    "https://usemingla.com/host?a=1&amp;b=2",
  );
  assertEquals(
    untrackedHref("https://lantern.example.test/x"),
    "https://lantern.example.test/x",
  );
  // A tracked link to a non-web target is left as it was (an https link), never turned into javascript:.
  assert(
    untrackedHref(
      "https://project.example.test/functions/v1/forms-track?s=1&u=javascript%3Aalert(1)&h=x",
    ).startsWith("https://project.example.test/"),
  );
  const out = scrubEmailHtml(`<a href="${tracked}">Open</a>`);
  assertEquals(
    out,
    '<a href="https://usemingla.com/host?a=1&amp;b=2">Open</a>',
  );
});

Deno.test("C-1 the words of an HTML email", () => {
  assertEquals(
    htmlToText(
      "<div>Hi<br>there</div><script>x()</script><p>A &lt;b&gt; &#233;</p>",
    ),
    "Hi\nthere\nA <b> é",
  );
  assertEquals(
    messageParts({ mimeType: "text/html", body: { data: b64u("<b>Bold</b>") } })
      .text,
    "Bold",
  );
});

// ───────────────────────────── on-demand fetch ─────────────────────────────
const FULL: { payload: GmailPayload } = {
  payload: {
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data: b64u("Hi Tola") } },
          {
            mimeType: "text/html",
            body: {
              data: b64u(
                '<p>Hi Tola</p><img src="https://project.example.test/functions/v1/forms-track?o=x.sig" width="1" height="1">',
              ),
            },
          },
        ],
      },
      {
        mimeType: "application/pdf",
        filename: "pack.pdf",
        body: { attachmentId: "p1", size: 2048 },
      },
    ],
  },
};

Deno.test("F-1 the HTML is fetched from Gmail as the mailbox the database names, cleaned and kept (then cached)", async () => {
  const g = gmailWith({ "18c0ffee01": FULL });
  const x = deps(g);
  const r = await handleCardEmailHtml({
    email_id: EMAIL,
    mailbox: "evil@example.test",
    gmail_id: "other",
  }, x.d);
  assertEquals(r.status, 200);
  assertEquals(
    g.read,
    ["info@usemingla.com/18c0ffee01"],
    "the database's mailbox and id, never the screen's",
  );
  assertEquals(
    r.json.html,
    "<p>Hi Tola</p>",
    "our open pixel is not kept (opening it here never counts an open)",
  );
  assertEquals(r.json.html_state, "kept");
  assertEquals(r.json.files, [{ name: "pack.pdf", size: 2048 }]);
  assertEquals(x.kept[0], {
    id: EMAIL,
    html: "<p>Hi Tola</p>",
    state: "kept",
    attachments: [{ name: "pack.pdf", size: 2048 }],
    text: "Hi Tola",
  });
  const again = await handleCardEmailHtml({ email_id: EMAIL }, x.d);
  assertEquals([again.status, again.json.fetched, again.json.html_state], [
    200,
    false,
    "kept",
  ]);
  assertEquals(
    g.read.length,
    1,
    "kept on the row: a second open does not ask Gmail",
  );
});

Deno.test("F-1 staff only: the source refuses others and Gmail is never read", async () => {
  const g = gmailWith({ "18c0ffee01": FULL });
  const x = deps(
    g,
    () => ({
      data: null,
      error:
        "forbidden: Your account cannot use Hosts and Creators. Ask the owner to give you team access.",
    }),
  );
  const r = await handleCardEmailHtml({ email_id: EMAIL }, x.d);
  assertEquals([r.status, r.json.error], [403, "forbidden"]);
  const gone = deps(
    g,
    () => ({
      data: null,
      error: "not_found: That email is no longer on a card.",
    }),
  );
  assertEquals(
    (await handleCardEmailHtml({ email_id: EMAIL }, gone.d)).status,
    404,
  );
  assertEquals(
    (await handleCardEmailHtml({ email_id: "not-a-uuid" }, x.d)).status,
    400,
  );
  assertEquals(g.read.length, 0);
  assertEquals(x.kept.length + gone.kept.length, 0);
});

Deno.test("F-1 gone in Gmail is kept as gone; Gmail down is not cached; nothing to fetch asks nothing", async () => {
  const g = gmailWith({ "18c0ffee01": "gone" });
  const x = deps(g);
  const r = await handleCardEmailHtml({ email_id: EMAIL }, x.d);
  assertEquals([r.json.html, r.json.html_state], [null, "gone"]);
  assertEquals(x.kept[0].state, "gone");
  const down = deps(gmailWith({ "18c0ffee01": null }));
  const r2 = await handleCardEmailHtml({ email_id: EMAIL }, down.d);
  assertEquals([r2.status, r2.json.error, down.kept.length], [
    502,
    "gmail_unavailable",
    0,
  ]);
  const none = deps(
    gmailWith({}),
    () => ({
      data: { id: EMAIL, state: "text_only", fetchable: false },
      error: null,
    }),
  );
  const r3 = await handleCardEmailHtml({ email_id: EMAIL }, none.d);
  assertEquals(
    [r3.status, r3.json.html, r3.json.html_state, none.read.length],
    [200, null, "text_only", 0],
  );
});
