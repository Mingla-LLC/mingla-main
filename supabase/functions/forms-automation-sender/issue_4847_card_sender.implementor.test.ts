// #4847 M6 (Spec 7/8 SC-30, SC-31, SC-32): the sender on a card run.
// MINGLA-INVARIANT: I-AUTOMATION-BLANK-NEVER-SENT | issue #4847 | a card run's email with a blank token, a missing country version or no owner is held through db.hold and never posted to Resend.
// Hermetic: the real sender and the real forms-admin preview over a scripted gate and a captured Resend fetch.
//
//   SC-30  a card run's email comes From the card's main owner by name at the Mingla
//          sending address, replies go to the owner, and it is filled from the card.
//   SC-31  a blank token (or a missing Nigeria / US version, or no owner) holds the send:
//          db.hold gets the blank fields, nothing is posted, nothing is finished.
//   SC-32  the stored copy (finish's html and subject) is byte for byte what was posted,
//          and forms-admin's preview renders the same HTML with the same renderer.
//   A form run is unchanged: {first_name} still falls back to "there" and nothing holds.
//
// FAILS-ON-REVERT: on the pre-P3 sender, From is "Mingla" (no owner), the blank is
// posted with a gap (no hold), finish gets no html, and the preview action is a 404.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type GateSend, runSender, type SenderDb } from "./sender.ts";
import { type AdminDeps, handleAdmin } from "../forms-admin/admin.ts";

const SEND = "48470000-0000-4000-8000-000000000301";

function cardGate(
  card: Partial<NonNullable<GateSend["card"]>> = {},
  step: Record<string, unknown> = {},
): GateSend {
  const c = {
    id: "48470000-0000-4000-8000-0000000003c1",
    name: "Lantern Room",
    contact: "Tunde Bello",
    pipeline: "hosts" as const,
    label: "host" as const,
    email: "tunde@lantern.example",
    city: "Lagos",
    country: "NG",
    zone: "Africa/Lagos",
    icp: "event_organizer",
    grade: "A",
    stage: "setup",
    owner_email: "tao@usemingla.com",
    owner_name: "Tao Adebayo",
    ...card,
  };
  return {
    action: "send",
    send_id: SEND,
    run_id: "48470000-0000-4000-8000-0000000003aa",
    attempts: 1,
    email_kind: "follow_up",
    to: c.email ?? "",
    is_test: false,
    step: {
      id: "what-we-need",
      type: "email",
      name: "What we need",
      to: "person",
      from: "owner",
      reply_to: "owner",
      subject: "Let's get {card_name} live",
      doc: [{
        type: "paragraph",
        text: "Hi {first_name}, thanks for today's call in {city}.",
      }],
      show_answers: false,
      action_bar: "off",
      ...step,
    },
    person: {
      email: c.email ?? "",
      name: c.contact,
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
      key: "auto-48470000",
      name: "What we need",
      audience: "host",
      fields: [],
      icp: "event_organizer",
    },
    automation: {
      id: "48470000-0000-4000-8000-0000000003a0",
      name: "What we need",
      origin: "pipeline",
    },
    card: c,
  };
}

function harness(g: GateSend, withHold = true) {
  const finished: Array<
    { status: string; html: string | null; subject: string | null }
  > = [];
  const held: Array<[string, string[]]> = [];
  const posts: Array<Record<string, unknown>> = [];
  const db: SenderDb = {
    claim: () => Promise.resolve([{ id: SEND, run_id: "r" }]),
    gate: () => Promise.resolve(g),
    finish: (_id, status, _e, _p, html, subject) => (
      finished.push({ status, html: html ?? null, subject: subject ?? null }),
        Promise.resolve()
    ),
    ...(withHold
      ? {
        hold: (
          id: string,
          f: string[],
        ) => (held.push([id, f]), Promise.resolve()),
      }
      : {}),
  };
  const fetchImpl = ((_u: string, init: RequestInit) => {
    posts.push(JSON.parse(String(init.body)));
    return Promise.resolve(
      new Response(JSON.stringify({ id: "re_1" }), { status: 200 }),
    );
  }) as unknown as typeof fetch;
  const env: Record<string, string> = {
    SUPABASE_SERVICE_ROLE_KEY: "svc",
    RESEND_API_KEY: "re",
  };
  const deps = {
    db,
    env: (n: string) => env[n],
    fetchImpl,
    trackBase: "https://x/functions/v1/forms-track",
    signUnsubscribe: () => Promise.resolve("TOKEN"),
    log: () => {},
  };
  const req = new Request("https://fn/", {
    method: "POST",
    headers: { authorization: "Bearer svc" },
  });
  return { finished, held, posts, deps, req };
}

Deno.test("SC-30 a card run comes from the card's main owner and is filled from the card", async () => {
  const h = harness(cardGate());
  const out = await (await runSender(h.req, h.deps)).json();
  assertEquals(out.sent, 1);
  assertEquals(h.posts.length, 1);
  const p = h.posts[0];
  assertEquals(p.from, "Tao Adebayo at Mingla <noreply@usemingla.com>");
  assertEquals(p.reply_to, "tao@usemingla.com");
  assertEquals(p.to, ["tunde@lantern.example"]);
  assertEquals(p.subject, "Let's get Lantern Room live");
  assertStringIncludes(
    String(p.html),
    "Hi Tunde, thanks for today&#39;s call in Lagos.",
  );
  assert(
    !/\{[a-z][a-z0-9_.]*\}/.test(String(p.html)),
    "no token left unfilled",
  );
});

Deno.test("SC-31 a blank token holds the send: the fields go to db.hold, nothing is posted or finished", async () => {
  const h = harness(cardGate({ contact: null, city: "" }));
  const out = await (await runSender(h.req, h.deps)).json();
  assertEquals(out.held, 1);
  assertEquals(out.sent, 0);
  assertEquals(h.posts.length, 0, "never sent with a gap");
  assertEquals(h.finished.length, 0);
  assertEquals(h.held, [[SEND, ["city", "first_name"]]]);
});

Deno.test("SC-31 the card's country picks its version; a missing US version is a blank", async () => {
  const versions = {
    ng: {
      subject: "Naija: {card_name}",
      doc: [{ type: "paragraph", text: "Lagos words" }],
    },
    us: { subject: "", doc: [] },
  };
  const ng = harness(cardGate({}, { versions }));
  await runSender(ng.req, ng.deps);
  assertEquals(ng.posts[0]?.subject, "Naija: Lantern Room");
  const us = harness(
    cardGate({ country: "US", city: "New York" }, { versions }),
  );
  await runSender(us.req, us.deps);
  assertEquals(us.posts.length, 0);
  assertEquals(us.held, [[SEND, ["us_version"]]]);
});

Deno.test("SC-31 From the owner with no owner on the card is a blank too; without a hold function it fails, never sends", async () => {
  const h = harness(cardGate({ owner_email: null, owner_name: null }), false);
  const out = await (await runSender(h.req, h.deps)).json();
  assertEquals(h.posts.length, 0);
  assertEquals(out.held, 1);
  assertEquals(h.finished, [{ status: "failed", html: null, subject: null }]);
});

Deno.test("SC-32 the stored copy is exactly what was posted", async () => {
  const h = harness(cardGate());
  await runSender(h.req, h.deps);
  assertEquals(h.finished.length, 1);
  assertEquals(h.finished[0].status, "sent");
  assertEquals(h.finished[0].html, h.posts[0].html);
  assertEquals(h.finished[0].subject, h.posts[0].subject);
});

Deno.test("SC-32 the preview renders the same HTML with the sender's renderer, and lists blanks", async () => {
  const g = cardGate();
  const sent = harness(g);
  await runSender(sent.req, sent.deps);
  let asked: unknown[] = [];
  const d: AdminDeps = {
    canEdit: () => Promise.resolve(false), // a preview is not a form edit
    callerEmail: () => Promise.resolve("staff@usemingla.com"),
    loadForm: () => Promise.resolve(null),
    sendEmail: () => Promise.resolve(false),
    markTested: () => Promise.resolve(),
    startTestFlow: () => Promise.resolve(null),
    env: () => undefined,
    signUnsubscribe: () => Promise.resolve("TOKEN"),
    trackBase: "https://x/functions/v1/forms-track",
    previewContext: (a, s, r) => {
      asked = [a, s, r];
      return Promise.resolve({ data: g, error: null });
    },
  };
  const post = (b: unknown) =>
    new Request("https://fn/", { method: "POST", body: JSON.stringify(b) });
  const res = await handleAdmin(
    post({
      action: "preview",
      automation_id: g.automation!.id,
      step_id: "what-we-need",
      record_id: g.card!.id,
    }),
    d,
  );
  assertEquals(res.status, 200);
  const out = await res.json();
  assertEquals(asked, [g.automation!.id, "what-we-need", g.card!.id]);
  assertEquals(
    out.html,
    sent.posts[0].html,
    "the preview is the email that goes",
  );
  assertEquals(out.subject, "Let's get Lantern Room live");
  assertEquals(out.blanks, []);
  assertEquals(out.sample, false);

  d.previewContext = () =>
    Promise.resolve({
      data: { ...cardGate({ contact: null }), sample: true },
      error: null,
    });
  const blank = await (await handleAdmin(
    post({
      action: "preview",
      automation_id: g.automation!.id,
      step_id: "what-we-need",
    }),
    d,
  )).json();
  assertEquals(blank.blanks, ["first_name"]);
  assertEquals(blank.sample, true);
  const bad = await handleAdmin(
    post({ action: "preview", automation_id: "x", step_id: "what-we-need" }),
    d,
  );
  assertEquals(bad.status, 400);
});

Deno.test("a form run is unchanged: {first_name} falls back to 'there' and nothing holds", async () => {
  const g = cardGate();
  const form: GateSend = {
    ...g,
    card: null,
    automation: null,
    email_kind: "confirmation",
    to: "ada@example.org",
    person: { ...g.person, email: "ada@example.org", name: null },
    form: {
      ...g.form,
      id: "f",
      key: "creators-join",
      name: "Creators: join",
      audience: "creator",
    },
    step: {
      ...g.step,
      from: "creators",
      reply_to: "team",
      subject: "Hi {first_name}",
    },
  };
  const h = harness(form);
  const out = await (await runSender(h.req, h.deps)).json();
  assertEquals(out.sent, 1);
  assertEquals(h.posts[0].subject, "Hi there");
  assertEquals(h.held.length, 0);
});
