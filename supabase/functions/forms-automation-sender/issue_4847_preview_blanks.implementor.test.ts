// #4847 P6 (S25.5) — blanks are highlighted INSIDE the preview frame, never sent.
// MINGLA-INVARIANT: I-PREVIEW-BLANKS-MARKED-NEVER-SENT | issue #4847 | the preview's marked copy shows
//   each blank where it sits; the sender's copy never carries a marker (a blank holds the send).
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { BLANK_OPEN, type GateSend, renderFormEmail } from "./sender.ts";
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

const deps = {
  signUnsubscribe: () => Promise.resolve("TOKEN"),
  trackBase: "https://x/functions/v1/forms-track",
  env: () => undefined,
};

Deno.test("a blank is marked where it sits in the preview, and the plain render has no marker", async () => {
  const g = cardGate({ contact: null, city: null });
  const plain = await renderFormEmail(g, deps);
  const marked = await renderFormEmail(g, deps, { markBlanks: true });
  assertEquals(plain.blanks, ["city", "first_name"]);
  assert(
    !plain.html.includes(BLANK_OPEN) && !plain.html.includes("data-blank"),
  );
  assert(
    marked.html.includes('<mark data-blank="first_name"'),
    "first name is marked",
  );
  assert(marked.html.includes('<mark data-blank="city"'), "city is marked");
  assert(!marked.html.includes(BLANK_OPEN), "no raw marker left");
});

Deno.test("a filled card shows no marks", async () => {
  const marked = await renderFormEmail(cardGate(), deps, { markBlanks: true });
  assertEquals(marked.blanks, []);
  assert(!marked.html.includes("data-blank"));
});

Deno.test("forms-admin preview returns the marked copy beside the exact one", async () => {
  const g = cardGate({ contact: null });
  const d: AdminDeps = {
    canEdit: () => Promise.resolve(false),
    callerEmail: () => Promise.resolve("staff@usemingla.com"),
    loadForm: () => Promise.resolve(null),
    sendEmail: () => Promise.resolve(false),
    markTested: () => Promise.resolve(),
    startTestFlow: () => Promise.resolve(null),
    env: () => undefined,
    signUnsubscribe: () => Promise.resolve("TOKEN"),
    trackBase: "https://x/functions/v1/forms-track",
    previewContext: () => Promise.resolve({ data: g, error: null }),
  };
  const res = await handleAdmin(
    new Request("https://fn/", {
      method: "POST",
      body: JSON.stringify({
        action: "preview",
        automation_id: "48470000-0000-4000-8000-0000000003ab",
        step_id: "what-we-need",
      }),
    }),
    d,
  );
  const out = await res.json();
  assertEquals(out.blanks, ["first_name"]);
  assert(
    !String(out.html).includes("data-blank"),
    "the exact copy is untouched",
  );
  assert(String(out.marked_html).includes('<mark data-blank="first_name"'));
});

Deno.test("Send me a test: a card automation's email goes only to the caller, [Test] first; a blank is refused", async () => {
  const sent: { to: string[]; subject: string }[] = [];
  const mk = (g: GateSend): AdminDeps => ({
    canEdit: () => Promise.resolve(false),
    callerEmail: () => Promise.resolve("staff@usemingla.com"),
    loadForm: () => Promise.resolve(null),
    sendEmail: (e) => {
      sent.push({ to: e.to, subject: e.subject });
      return Promise.resolve(true);
    },
    markTested: () => Promise.resolve(),
    startTestFlow: () => Promise.resolve(null),
    env: () => undefined,
    signUnsubscribe: () => Promise.resolve("TOKEN"),
    trackBase: "https://x/functions/v1/forms-track",
    previewContext: () => Promise.resolve({ data: g, error: null }),
  });
  const req = () =>
    new Request("https://fn/", {
      method: "POST",
      body: JSON.stringify({
        action: "test_card_email",
        automation_id: "48470000-0000-4000-8000-0000000003ab",
        step_id: "what-we-need",
      }),
    });
  const ok = await handleAdmin(req(), mk(cardGate()));
  assertEquals(ok.status, 200);
  assertEquals(sent, [{
    to: ["staff@usemingla.com"],
    subject: "[Test] Let's get Lantern Room live",
  }]);
  const blank = await handleAdmin(req(), mk(cardGate({ contact: null })));
  assertEquals(blank.status, 409);
  assertEquals((await blank.json()).blanks, ["first_name"]);
  assertEquals(sent.length, 1);
  const anon = await handleAdmin(req(), {
    ...mk(cardGate()),
    callerEmail: () => Promise.resolve(null),
  });
  assertEquals(anon.status, 403);
});
