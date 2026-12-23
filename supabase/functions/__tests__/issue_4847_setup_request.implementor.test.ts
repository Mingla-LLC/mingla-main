// #4847 B2 setup requests — implementor suite for setup-request (preview, send, apply, sweep), the host page's version 2
// actions (host-setup-upload), reply files from WhatsApp (whatsapp-webhook) and Gmail (gmail-sync), and the email
// renderer (_shared/setupEmail.ts). Fakes only: no network, demo names and example.test addresses.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleSetupRequest,
  runSweep,
  type SetupDeps,
} from "../setup-request/handler.ts";
import {
  renderSetupEmail,
  setupBlanks,
  setupWhatsAppText,
  waMeUrl,
} from "../_shared/setupEmail.ts";
import { handleUpload, tokenFrom } from "../host-setup-upload/handler.ts";
import { keepSetupReply } from "../whatsapp-webhook/handler.ts";
import { attachmentsOf, keepSetupAttachments } from "../gmail-sync/handler.ts";
import { sha256Hex } from "../_shared/outreachHttp.ts";
import { GmailRefusal } from "../admin-send-email/gmailSend.ts";

const REC = "11111111-2222-4333-8444-555555555555";
const PACK = "48470032-0000-4000-a000-000000000001";
const KEY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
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
  name: "Ada Okafor",
};

function prepared(over: Record<string, unknown> = {}) {
  return {
    record: { id: REC, name: "Ada Okafor" },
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
        key: "logo",
        label: "Logo",
        section: "page",
        kind: "file",
        required: true,
        asked: false,
        on_mingla: true,
      },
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
        key: "dietary_vibe",
        label: "Dietary and vibe",
        section: "offering",
        kind: "multi",
        required: false,
        asked: false,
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
      {
        key: "team",
        label: "Team",
        section: "team",
        kind: "rows",
        required: true,
        asked: true,
        on_mingla: false,
      },
      {
        key: "payouts",
        label: "Getting paid",
        section: "payouts",
        kind: "pointer",
        required: false,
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
        manual: true,
        code: null,
        why: "WhatsApp isn't switched on yet.",
        phone: "+2348000000001",
        live: false,
        template_state: "not_submitted",
        price_usd: 0.0067,
      },
    },
    default_channels: ["email"],
    ...over,
  };
}

type Call = { name: string; args: Record<string, unknown>; as?: string };
function fakeDeps(
  opts: {
    prep?: Record<string, unknown>;
    create?: Record<string, unknown>;
    sendFails?: boolean;
    env?: string;
  } = {},
) {
  const calls: Call[] = [];
  const mails: { from: string; mime: string }[] = [];
  const copies: string[] = [];
  const answer = (name: string, args: Record<string, unknown>) => {
    if (name === "setup_send_prepare") {
      return { data: prepared(opts.prep), error: null };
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
      return {
        data: { email: "sam@usemingla.com", name: "Sam Demo" },
        error: null,
      };
    }
    if (name === "setup_request_create") {
      return {
        data: opts.create ??
          {
            request: { id: "req-1" },
            code: "AbCdEfGhJk23",
            url: "https://host.usemingla.com/s/AbCdEfGhJk23",
            existing: false,
            sent: false,
            sent_via: [],
          },
        error: null,
      };
    }
    if (name === "setup_review_get") {
      return {
        data: { brand: { id: "b-1", name: "Lantern Room" } },
        error: null,
      };
    }
    if (name === "host_file_sign") {
      return {
        data: [{
          bucket: "host-library",
          path: "r/x/y/source",
          mime: "image/png",
          kind: "image",
        }],
        error: null,
      };
    }
    if (name === "setup_apply") {
      return { data: { apply_id: "a-1", fields: args.p_changes }, error: null };
    }
    if (name === "setup_sweep_claim") {
      return {
        data: {
          reminders: [{
            request_id: "req-9",
            record_id: REC,
            n: 1,
            channels: ["email", "whatsapp"],
            sender_email: "sam@usemingla.com",
            url: "https://host.usemingla.com/s/ZzZzZzZzZz23",
            code: "ZzZzZzZzZz23",
            tokens: TOKENS,
            to_email: "ada@lanternroom.example.test",
            reminder: WORDS,
            whatsapp: {
              reminder_template: "mingla_setup_reminder",
              language: "en",
            },
            summary: [{ label: "Your page", count: 2 }],
            wa_e164: "+2348000000001",
            whatsapp_live: false,
            contact_rule: null,
          }],
          call_tasks: 1,
          expiry_tasks: 0,
          stopped: 0,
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
        if (opts.sendFails) {
          return Promise.reject(
            new GmailRefusal(
              "gmail_refused",
              "Gmail didn't take the email.",
              502,
            ),
          );
        }
        mails.push({ from, mime });
        return Promise.resolve({ id: "gm-1", threadId: "th-1" });
      },
    },
    copyObject: (fb, fp, tb, tp) => {
      copies.push(`${fb}/${fp}->${tb}/${tp}`);
      return Promise.resolve(true);
    },
    publicUrl: (b, p) => `https://storage.test/public/${b}/${p}`,
    isCron: (a) => Promise.resolve(a === "Bearer service"),
    env: (n) => (n === "MINGLA_SEND_ALLOWLIST" ? opts.env : undefined),
    newId: () => "99999999-8888-4777-8666-555555555555",
    log: () => {},
  };
  return { deps, calls, mails, copies };
}
const post = (body: Record<string, unknown>, auth = "Bearer user") =>
  new Request("https://x.test/functions/v1/setup-request", {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

Deno.test("the email is the house frame: serif headline, one solid ink button to the link, the section lines, no orange ring", () => {
  const e = renderSetupEmail({
    words: WORDS,
    values: TOKENS,
    link: "https://host.usemingla.com/s/AbCdEfGhJk23",
    summary: [{ label: "Your page", count: 8 }],
    markBlanks: false,
  });
  assertEquals(e.subject, "Let's get Lantern Room live");
  assertStringIncludes(e.html, "Instrument Serif");
  assertStringIncludes(
    e.html,
    'href="https://host.usemingla.com/s/AbCdEfGhJk23"',
  );
  assertStringIncludes(e.html, "Your page");
  assertStringIncludes(e.html, "8 things");
  assert(!/box-shadow:0 0 0 3px #EB7825/.test(e.html), "no orange ring");
  assertEquals(e.blanks, []);
});

Deno.test("a token with no value is a blank: marked in the preview, listed for the send", () => {
  const e = renderSetupEmail({
    words: WORDS,
    values: { ...TOKENS, first_name: "" },
    link: null,
    summary: [],
    markBlanks: true,
  });
  assertEquals(e.blanks, ["first_name"]);
  assertStringIncludes(e.html, 'data-blank="first_name"');
  assertEquals(setupBlanks({ ...WORDS, subject: "{unknown}" }, TOKENS), [
    "unknown",
  ]);
});

Deno.test("the WhatsApp words carry the link and open in wa.me with the text written in", () => {
  const t = setupWhatsAppText(
    "request",
    TOKENS,
    "https://host.usemingla.com/s/AbCdEfGhJk23",
  );
  assertStringIncludes(
    t,
    "Hi Ada, here's your Mingla setup page for Lantern Room",
  );
  assertStringIncludes(t, "https://host.usemingla.com/s/AbCdEfGhJk23");
  assertEquals(
    waMeUrl("+234 800 000 0001", "hi there").startsWith(
      "https://wa.me/2348000000001?text=hi%20there",
    ),
    true,
  );
});

Deno.test("preview: the server's render with the sheet's toggles, the channels and the From; nothing is made", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({ action: "preview", record_id: REC, on: ["dietary_vibe"] }),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertEquals(
    (r.json.email as { subject: string }).subject,
    "Let's get Lantern Room live",
  );
  assertEquals(
    (r.json.summary as { label: string; count: number }[]).map((s) =>
      `${s.label}:${s.count}`
    ),
    ["Your page:1", "Your first offering:2", "Your team:1"],
  );
  assertEquals(r.json.from_address, "sam@usemingla.com");
  assertEquals(f.calls.some((c) => c.name === "setup_request_create"), false);
  assertEquals(f.mails.length, 0);
});

Deno.test("send by email: the request is made as the caller, the email goes through Gmail with the link, it is logged and marked sent", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertEquals(r.json.url, "https://host.usemingla.com/s/AbCdEfGhJk23");
  const create = f.calls.find((c) => c.name === "setup_request_create")!;
  assertEquals(create.as, "user");
  assertEquals(create.args.p_send_key, KEY);
  assertEquals(f.mails.length, 1);
  assertEquals(f.mails[0].from, "sam@usemingla.com");
  assertStringIncludes(f.mails[0].mime, "To: ada@lanternroom.example.test");
  const sent = f.calls.find((c) => c.name === "setup_request_sent")!;
  assertEquals([sent.args.p_via, sent.args.p_thread, sent.as], [
    "email",
    "th-1",
    undefined,
  ]);
  assert(
    f.calls.some((c) =>
      c.name === "outreach_email_log_gmail" && c.args.p_gmail_id === "gm-1"
    ),
  );
});

Deno.test("the test send lock refuses an address off the list before anything is made", async () => {
  const f = fakeDeps({ env: "@usemingla.com" });
  const r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals(r.status, 403);
  assertEquals(r.json.error, "blocked_by_test_allowlist");
  assertEquals(f.calls.some((c) => c.name === "setup_request_create"), false);
  assertEquals(f.mails.length, 0);
});

Deno.test("a blank token blocks Send; a draft pack is refused; a blocked channel says why", async () => {
  let f = fakeDeps({ prep: { tokens: { ...TOKENS, first_name: "" } } });
  let r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals([r.status, r.json.error], [409, "blanks"]);
  f = fakeDeps({
    prep: {
      pack: {
        id: PACK,
        label: "Bar, lounge or club",
        icp: "restaurant_bar",
        version: null,
        draft_only: true,
      },
    },
  });
  r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals([r.status, r.json.error], [409, "pack_draft"]);
  f = fakeDeps({
    prep: {
      channels: {
        email: {
          ok: false,
          code: "do_not_contact",
          why: "This card is marked Do not contact.",
        },
        whatsapp: {
          ok: false,
          manual: false,
          code: "do_not_contact",
          why: "x",
          phone: null,
          live: false,
          template_state: "x",
          price_usd: null,
        },
      },
    },
  });
  r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals([r.status, r.json.error], [409, "do_not_contact"]);
  assertEquals(f.mails.length, 0);
});

Deno.test("WhatsApp not live: Open in WhatsApp with the words and the link, logged as sent by hand", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["whatsapp"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertStringIncludes(
    String(r.json.wa_url),
    "https://wa.me/2348000000001?text=",
  );
  assertStringIncludes(
    decodeURIComponent(String(r.json.wa_url)),
    "https://host.usemingla.com/s/AbCdEfGhJk23",
  );
  assertEquals(
    f.calls.find((c) => c.name === "setup_request_sent")!.args.p_via,
    "whatsapp_manual",
  );
});

Deno.test("the same send key twice never sends twice", async () => {
  const f = fakeDeps({
    create: {
      request: { id: "req-1" },
      code: "AbCdEfGhJk23",
      url: "https://host.usemingla.com/s/AbCdEfGhJk23",
      existing: true,
      sent: true,
      sent_via: ["email"],
    },
  });
  const r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals([r.status, r.json.error], [409, "already_sent"]);
  assertEquals(f.mails.length, 0);
});

Deno.test("Gmail refusing leaves the request unsent and says so", async () => {
  const f = fakeDeps({ sendFails: true });
  const r = await handleSetupRequest(
    post({
      action: "send",
      record_id: REC,
      pack_id: PACK,
      channels: ["email"],
      send_key: KEY,
    }),
    f.deps,
  );
  assertEquals(r.status, 502);
  assertEquals(f.calls.some((c) => c.name === "setup_request_sent"), false);
});

Deno.test("apply: a chosen logo is copied into the brand's public bucket, then the ticked fields are written as the caller", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({
      action: "apply",
      record_id: REC,
      changes: [
        { field: "logo", file_id: "77777777-6666-4555-8444-333333333333" },
        { field: "bio", value: "Six courses." },
      ],
    }),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertEquals(f.copies, [
    "host-library/r/x/y/source->brand_avatars/b-1/setup-99999999-8888-4777-8666-555555555555.png",
  ]);
  const apply = f.calls.find((c) => c.name === "setup_apply")!;
  assertEquals(apply.as, "user");
  assertEquals(apply.args.p_changes, [
    {
      field: "logo",
      value: {
        url:
          "https://storage.test/public/brand_avatars/b-1/setup-99999999-8888-4777-8666-555555555555.png",
        type: "image",
      },
    },
    { field: "bio", value: "Six courses." },
  ]);
});

Deno.test("sweep: the scheduled caller sends the due reminder by email, WhatsApp waits while not live, History is told", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({ action: "sweep" }, "Bearer service"),
    f.deps,
  );
  assertEquals(r.status, 200);
  assertEquals([r.json.reminders, r.json.sent, r.json.call_tasks], [1, 1, 1]);
  assertEquals(f.mails.length, 1);
  assertStringIncludes(f.mails[0].mime, "To: ada@lanternroom.example.test");
  const done = f.calls.find((c) => c.name === "setup_reminder_done")!;
  assertEquals([done.args.p_n, done.args.p_via], [1, ["email"]]);
});

Deno.test("sweep: anonymous callers are refused; the lock holds reminders too", async () => {
  let f = fakeDeps();
  const r = await handleSetupRequest(
    new Request("https://x.test/", {
      method: "POST",
      body: JSON.stringify({ action: "sweep" }),
    }),
    f.deps,
  );
  assertEquals(r.status, 401);
  f = fakeDeps({ env: "@usemingla.com" });
  const out = await runSweep(f.deps);
  assertEquals(out.sent, 0);
  assertEquals(f.mails.length, 0);
  assertStringIncludes(
    String(f.calls.find((c) => c.name === "setup_reminder_done")!.args.p_error),
    "test copy",
  );
});

// ───────── the host page (host-setup-upload version 2) ─────────
const CODE = "AbCdEfGhJk23";
function pageDeps(
  answer: (
    name: string,
    args: Record<string, unknown>,
  ) => { data: unknown; error: { message: string } | null },
) {
  const calls: Call[] = [];
  return {
    calls,
    deps: {
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return Promise.resolve(answer(name, args));
      },
      signUpload: (_b: string, p: string) =>
        Promise.resolve({
          url: `https://storage.test/upload/${p}`,
          token: "t",
        }),
      signRead: (_b: string, p: string) =>
        Promise.resolve(`https://storage.test/read/${p}`),
      limiter: new Map<string, number[]>(),
      now: () => 1_800_000_000_000,
    },
  };
}

Deno.test("a 12-character code from /s/<code> is a key; only its hash reaches the database; thumbnails are signed", async () => {
  assertEquals(
    tokenFrom(
      new Request(
        `https://x.test/functions/v1/host-setup-upload?token=${CODE}`,
      ),
      null,
    ),
    CODE,
  );
  assertEquals(
    tokenFrom(
      new Request(`https://x.test/functions/v1/host-setup-upload?token=short`),
      null,
    ),
    null,
  );
  const p = pageDeps((name) =>
    name === "crm_upload_get"
      ? {
        data: { version: 2, business: "Lantern Room", sections: [] },
        error: null,
      }
      : {
        data: [{ id: "f1", bucket: "host-library", path: "r/x/f1/thumb.jpg" }],
        error: null,
      }
  );
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?token=${CODE}`),
    p.deps,
  );
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.thumbs, {
    f1: "https://storage.test/read/r/x/f1/thumb.jpg",
  });
  assertEquals(p.calls[0].args.p_hash, await sha256Hex(CODE));
  assertEquals(JSON.stringify(p.calls).includes(CODE), false);
});

Deno.test("version 2 actions: answer as JSON, skip, file with its thumbnail, finish; a replaced link is 410", async () => {
  const p = pageDeps((name) => {
    if (name === "setup_file_add") {
      return {
        data: {
          file_id: "f2",
          bucket: "host-library",
          path: "r/x/f2/source",
          thumb_path: "r/x/f2/thumb.jpg",
        },
        error: null,
      };
    }
    if (name === "setup_finish") {
      return {
        data: null,
        error: { message: "not_finished: A few needed items are still empty." },
      };
    }
    return { data: { version: 2 }, error: null };
  });
  const send = (b: Record<string, unknown>) =>
    handleUpload(
      new Request("https://x.test/functions/v1/host-setup-upload", {
        method: "POST",
        body: JSON.stringify({ token: CODE, v: 2, ...b }),
      }),
      p.deps,
    );
  assertEquals(
    (await send({
      action: "answer",
      item: "tables",
      value: [{ seats: 2, count: 6 }],
    })).status,
    200,
  );
  assertEquals(p.calls.find((c) => c.name === "setup_answer")!.args.p_value, [{
    seats: 2,
    count: 6,
  }]);
  assertEquals((await send({ action: "skip", item: "deposit" })).status, 200);
  const file = await (await send({
    action: "file",
    item: "cover",
    name: "hall.jpg",
    mime: "image/jpeg",
    size: 100,
    thumb: true,
  })).json();
  assertEquals([file.upload_url, file.thumb_upload_url], [
    "https://storage.test/upload/r/x/f2/source",
    "https://storage.test/upload/r/x/f2/thumb.jpg",
  ]);
  assertEquals(
    p.calls.find((c) => c.name === "setup_file_add")!.args.p_has_thumb,
    true,
  );
  const fin = await send({ action: "finish" });
  assertEquals([fin.status, (await fin.json()).code], [400, "not_finished"]);
  const gone = pageDeps(() => ({
    data: null,
    error: { message: "revoked: This link was replaced by a newer one." },
  }));
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?token=${CODE}`),
    gone.deps,
  );
  assertEquals([res.status, (await res.json()).code], [410, "revoked"]);
});

// ───────── replies ─────────
Deno.test("a WhatsApp reply photo on an open setup request is copied into To sort; no open request keeps nothing", async () => {
  const calls: string[] = [];
  const copies: string[] = [];
  const deps = {
    rpc: (name: string) => {
      calls.push(name);
      if (name === "setup_reply_whatsapp") {
        return Promise.resolve({
          data: {
            file_id: "f9",
            bucket: "host-library",
            path: "r/x/f9/source",
            from_bucket: "whatsapp-media",
            from_path: "2026/12/m1",
          },
          error: null,
        });
      }
      return Promise.resolve({ data: true, error: null });
    },
    copyObject: (fb: string, fp: string, tb: string, tp: string) => {
      copies.push(`${fb}/${fp}->${tb}/${tp}`);
      return Promise.resolve(true);
    },
  };
  assertEquals(await keepSetupReply("m-1", deps), true);
  assertEquals(copies, [
    "whatsapp-media/2026/12/m1->host-library/r/x/f9/source",
  ]);
  assertEquals(calls, ["setup_reply_whatsapp", "setup_reply_file_done"]);
  const none = {
    rpc: () => Promise.resolve({ data: null, error: null }),
    copyObject: () => Promise.resolve(true),
  };
  assertEquals(await keepSetupReply("m-2", none), false);
});

Deno.test("Gmail: attachments are kept only for a card with an open setup request, never our own mail", async () => {
  const msg = {
    id: "gm123456789",
    threadId: "th-setup",
    payload: {
      headers: [{ name: "From", value: "Ada <ada@lanternroom.example.test>" }],
      parts: [
        { mimeType: "text/plain", body: { data: "aGk" } },
        {
          mimeType: "application/pdf",
          filename: "menu.pdf",
          body: { attachmentId: "att-1", size: 3 },
        },
      ],
    },
  };
  assertEquals(attachmentsOf(msg), [{
    name: "menu.pdf",
    mime: "application/pdf",
    size: 3,
    id: "att-1",
  }]);
  const puts: string[] = [];
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const base = (match: string | null) => ({
    isCron: () => Promise.resolve(false),
    settings: () => Promise.resolve({}),
    jwks: () => Promise.resolve({ keys: [] }),
    token: () => Promise.resolve("t"),
    wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      if (name === "setup_reply_email_match") {
        return Promise.resolve({ data: match, error: null });
      }
      if (name === "setup_reply_file_prepare") {
        return Promise.resolve({
          data: {
            file_id: "f1",
            bucket: "host-library",
            path: "r/x/f1/source",
          },
          error: null,
        });
      }
      return Promise.resolve({ data: true, error: null });
    },
    putObject: (b: string, p: string, bytes: Uint8Array) => {
      puts.push(`${b}/${p}:${bytes.length}`);
      return Promise.resolve(true);
    },
    fetcher: (() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: "YWJj" })),
      )) as unknown as typeof fetch,
    log: () => {},
  });
  assertEquals(
    await keepSetupAttachments(base(REC), "t", "sam@usemingla.com", msg),
    1,
  );
  assertEquals(puts, ["host-library/r/x/f1/source:3"]);
  assertEquals(
    rpcCalls.find((c) => c.name === "setup_reply_file_prepare")!.args.p_key,
    "gm_gm123456789_0",
  );
  puts.length = 0;
  assertEquals(
    await keepSetupAttachments(base(null), "t", "sam@usemingla.com", msg),
    0,
  );
  assertEquals(puts.length, 0);
  const ours = {
    ...msg,
    payload: {
      ...msg.payload,
      headers: [{ name: "From", value: "sam@usemingla.com" }],
    },
  };
  assertEquals(
    await keepSetupAttachments(base(REC), "t", "sam@usemingla.com", ours),
    0,
  );
});

Deno.test("apply: #4847 B3 the logo written to the brand is recorded as Used on, as the caller, after the apply", async () => {
  const f = fakeDeps();
  const r = await handleSetupRequest(
    post({
      action: "apply",
      record_id: REC,
      changes: [{
        field: "logo",
        file_id: "77777777-6666-4555-8444-333333333333",
      }],
    }),
    f.deps,
  );
  assertEquals(r.status, 200);
  const names = f.calls.map((c) => c.name);
  const use = f.calls.find((c) => c.name === "host_file_use_add")!;
  assertEquals(
    names.indexOf("host_file_use_add") > names.indexOf("setup_apply"),
    true,
  );
  assertEquals(use.as, "user");
  assertEquals(use.args, {
    p_file: "77777777-6666-4555-8444-333333333333",
    p_use: "brand_logo",
    p_target: "b-1",
    p_url:
      "https://storage.test/public/brand_avatars/b-1/setup-99999999-8888-4777-8666-555555555555.png",
  });
});

Deno.test("apply: #4847 B3 a text-only apply records no use", async () => {
  const f = fakeDeps();
  await handleSetupRequest(
    post({
      action: "apply",
      record_id: REC,
      changes: [{ field: "bio", value: "Six courses." }],
    }),
    f.deps,
  );
  assertEquals(f.calls.some((c) => c.name === "host_file_use_add"), false);
});
