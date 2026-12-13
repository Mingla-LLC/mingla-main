// #4847 M40 setup-request: the person's own words for one setup email (the card Email sheet's "Setup request"
// template and the Send setup request composer). Fakes only: no network, demo names and example.test addresses.
//
//   ACCEPTED  preview and send render the edited subject, headline and words; the button, the link and the checklist
//             stay the pack's; send keeps the overrides on the request and logs exactly what went.
//   REFUSED   anything but rich_text blocks, too many blocks, too long, a blank subject or no words at all.
//   BLANKS    a token with no value (or an unknown one, like the card email's {card_name}) stops the send.
//   LINK      the setup link block (button + checklist) is always present, whatever the words.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleSetupRequest,
  type SetupDeps,
  setupOverrides,
  wordsWith,
} from "../setup-request/handler.ts";

const REC = "11111111-2222-4333-8444-555555555555";
const PACK = "48470032-0000-4000-a000-000000000001";
const KEY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const LINK = "https://host.usemingla.com/s/AbCdEfGhJk23";
const WORDS = {
  subject: "Let's get {business} live",
  headline: "Let's get {business} live",
  before: [{ type: "rich_text", html: "<p>Hi {first_name},</p>" }],
  button: "Open your setup page",
  after: [{ type: "rich_text", html: "<p>{owner_first_name}, Mingla</p>" }],
};
const TOKENS = {
  first_name: "Ada",
  business: "Lantern Room",
  owner_first_name: "Sam",
  owner_name: "Sam Demo",
  city: "Lagos",
  name: "Ada Demo",
};
const EDITED = {
  subject: "A quick one for {business}",
  headline: "Your page, your words",
  before: [
    {
      type: "rich_text",
      html: "<p>Hello {first_name}, lovely to meet you.</p>",
    },
    { type: "rich_text", html: "<p><br></p>" },
  ],
  after: [{ type: "rich_text", html: "<p>Speak soon, {owner_first_name}</p>" }],
};

function prepared(over: Record<string, unknown> = {}) {
  return {
    record: { id: REC, name: "Ada Demo" },
    tokens: TOKENS,
    to_email: "ada@lanternroom.example.test",
    pack: {
      id: PACK,
      label: "Restaurant / café",
      icp: "restaurant_bar",
      version: 1,
      draft_only: false,
    },
    version: 1,
    items: [
      {
        key: "about",
        label: "About",
        section: "page",
        kind: "long_text",
        required: true,
        asked: true,
        on_mingla: false,
      },
      {
        key: "tables",
        label: "Tables",
        section: "offering",
        kind: "rows",
        required: true,
        asked: true,
        on_mingla: false,
      },
    ],
    email: WORDS,
    whatsapp: {
      request_template: "mingla_setup_request",
      reminder_template: "mingla_setup_reminder",
      language: "en",
    },
    channels: {
      email: { ok: true, code: null, why: null },
      whatsapp: {
        ok: false,
        manual: false,
        code: null,
        why: "No WhatsApp number on the card.",
        phone: null,
        live: false,
        template_state: "not_submitted",
        price_usd: null,
      },
    },
    default_channels: ["email"],
    ...over,
  };
}

type Call = { name: string; args: Record<string, unknown>; as?: string };
function fakeDeps(prep: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const mails: { from: string; mime: string }[] = [];
  const answer = (name: string, _args: Record<string, unknown>) => {
    if (name === "setup_send_prepare") {
      return { data: prepared(prep), error: null };
    }
    if (name === "outreach_email_senders") {
      return {
        data: {
          own: {
            address: "sam@usemingla.com",
            name: "Sam Demo",
            allowed: true,
          },
          shared: [],
        },
        error: null,
      };
    }
    if (name === "outreach_whoami") {
      return { data: { email: "sam@usemingla.com" }, error: null };
    }
    if (name === "setup_request_create") {
      return {
        data: {
          request: { id: "req-1" },
          code: "AbCdEfGhJk23",
          url: LINK,
          existing: false,
          sent: false,
          sent_via: [],
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };
  const deps: SetupDeps = {
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve(answer(name, args));
    },
    userRpc: () => (name, args) => {
      calls.push({ name, args, as: "user" });
      return Promise.resolve(answer(name, args));
    },
    gmail: {
      connected: () => true,
      signature: () => Promise.resolve({ html: "", displayName: "Sam Demo" }),
      send: (from, mime) => {
        mails.push({ from, mime });
        return Promise.resolve({ id: "gm-1", threadId: "th-1" });
      },
    },
    copyObject: () => Promise.resolve(true),
    publicUrl: (b, p) => `https://storage.test/public/${b}/${p}`,
    isCron: () => Promise.resolve(false),
    env: () => undefined,
    newId: () => "99999999-8888-4777-8666-555555555555",
    log: () => {},
  };
  return { deps, calls, mails };
}
const post = (body: Record<string, unknown>) =>
  new Request("https://x.test/functions/v1/setup-request", {
    method: "POST",
    headers: {
      authorization: "Bearer user",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
const send = (extra: Record<string, unknown>) =>
  post({
    action: "send",
    record_id: REC,
    pack_id: PACK,
    channels: ["email"],
    send_key: KEY,
    ...extra,
  });

Deno.test("no overrides: the pack's own words go, as before", () => {
  assertEquals(setupOverrides({ action: "preview" }), { overrides: null });
  assertEquals(wordsWith(WORDS, null), WORDS);
});

Deno.test("preview renders the edited words and returns the pack's own words to reset to", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({ action: "preview", record_id: REC, ...EDITED }),
    f.deps,
  );
  assertEquals(r.status, 200);
  const email = r.json.email as { subject: string; html: string };
  assertEquals(email.subject, "A quick one for Lantern Room");
  assertStringIncludes(email.html, "Hello Ada, lovely to meet you.");
  assertStringIncludes(email.html, "Your page, your words");
  assertStringIncludes(email.html, "Speak soon, Sam");
  assertEquals(r.json.words, WORDS);
  assertEquals(r.json.edited, true);
  assertEquals(f.calls.some((c) => c.name === "setup_request_create"), false);
});

Deno.test("send: the edited words go, kept on the request; the link, button and checklist stay the pack's", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    send({ ...EDITED, button: "Click me", channels: ["email"] }),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertEquals(f.mails.length, 1);
  const kept = f.calls.find((c) => c.name === "setup_request_words_set")!;
  assertEquals(kept.as, undefined, "kept by the service role");
  assertEquals(kept.args.p_request, "req-1");
  const words = kept.args.p_words as Record<string, unknown>;
  assertEquals(words.subject, "A quick one for {business}");
  assertEquals(words.before, [
    {
      type: "rich_text",
      html: "<p>Hello {first_name}, lovely to meet you.</p>",
    },
  ], "an empty block is dropped");
  assertEquals("button" in words, false);
  const log = f.calls.find((c) => c.name === "outreach_email_log_gmail")!;
  assertEquals(log.args.p_subject, "A quick one for Lantern Room");
  assertStringIncludes(
    String(log.args.p_body),
    "Hello Ada, lovely to meet you.",
  );
  assertStringIncludes(
    String(log.args.p_body),
    `Open your setup page: ${LINK}`,
  );
  const html = f.calls.find((c) => c.name === "crm_email_html_keep")!;
  assertStringIncludes(String(html.args.p_html), `href="${LINK}"`);
  assertStringIncludes(String(html.args.p_html), "Open your setup page");
  assert(
    !String(html.args.p_html).includes("Click me"),
    "the button is the pack's",
  );
  assertStringIncludes(String(html.args.p_html), "1 thing");
});

Deno.test("refused: not rich_text, too many blocks, too long, a blank subject, no words", async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [
      { before: [{ type: "image", url: "https://x.test/a.png", alt: "a" }] },
      "text only",
    ],
    [{ after: [{ type: "blog_post", postId: "p" }] }, "text only"],
    [{ before: "<p>hi</p>" }, "didn't come through"],
    [{
      before: Array.from(
        { length: 41 },
        () => ({ type: "rich_text", html: "<p>a</p>" }),
      ),
    }, "40 blocks"],
    [
      { before: [{ type: "rich_text", html: `<p>${"a".repeat(40_001)}</p>` }] },
      "too long",
    ],
    [{ subject: "   " }, "subject"],
    [{ headline: "x".repeat(201) }, "headline"],
    [
      { before: [{ type: "rich_text", html: "<p><br></p>" }], after: [] },
      "Write the email first",
    ],
  ];
  for (const [over, words] of cases) {
    const f = fakeDeps();
    const r = await handleSetupRequest(send(over), f.deps);
    assertEquals(r.status, 400, words);
    assertStringIncludes(String(r.json.message), words);
    assertEquals(f.mails.length, 0);
    assertEquals(f.calls.some((c) => c.name === "setup_request_create"), false);
    const p = await handleSetupRequest(
      post({ action: "preview", record_id: REC, ...over }),
      fakeDeps().deps,
    );
    assertEquals(p.status, 400, `preview: ${words}`);
  }
});

Deno.test("a blank or unknown token in the edited words stops the send before anything is made", async () => {
  for (
    const over of [
      { before: [{ type: "rich_text", html: "<p>Hi {first_name}</p>" }] },
      // #4847 M44: {card_name} is a known name now ({business_name}); an unknown one still stops the send.
      { before: [{ type: "rich_text", html: "<p>About {card_title}</p>" }] },
      { subject: "For {city}" },
    ]
  ) {
    const f = fakeDeps({
      tokens: { ...TOKENS, first_name: "", city: "" },
    });
    const r = await handleSetupRequest(send(over), f.deps);
    assertEquals(r.status, 409);
    assertEquals(r.json.error, "blanks");
    assertEquals(f.calls.some((c) => c.name === "setup_request_create"), false);
    assertEquals(f.mails.length, 0);
  }
  const p = await handleSetupRequest(
    post({
      action: "preview",
      record_id: REC,
      before: [{ type: "rich_text", html: "<p>About {card_title}</p>" }],
    }),
    fakeDeps().deps,
  );
  assertEquals((p.json.email as { blanks: string[] }).blanks, ["card_title"]);
  assertStringIncludes(
    (p.json.email as { html: string }).html,
    'data-blank="card_title"',
  );
});

Deno.test("the setup link block is always there, even when only the subject changes or the words never mention it", () => {
  const w = wordsWith(WORDS, { subject: "Hello", before: [], after: [] });
  assertEquals(w.button, "Open your setup page");
  assertEquals(w.before, []);
  const r = setupOverrides({
    after: [{ type: "rich_text", html: "<p>Thanks</p>" }],
  });
  assert("overrides" in r && r.overrides !== null);
  assertEquals(r.overrides.before, undefined, "before stays the pack's");
});
