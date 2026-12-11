// #4847 E6 (S6.1c, S25): an email from a card goes through Mingla, tracked, and is logged on the card.
// MINGLA-INVARIANT: mingla-send-logged-and-tracked | issue #4847 | a card email is rendered by the automations'
//   renderer with tracked links and the open pixel on the log row's id, is From the card's main owner, and is
//   logged (crm_card_email_log) only after the provider accepts it.
// Hermetic: cardSend.ts over a fake prepare, a captured provider call and a captured log call.
//
//   E6-1  From the card's main owner by name at the Mingla sending address; replies to the owner; to the card only
//   E6-2  every link goes through forms-track carrying the log id; the open pixel is on that id
//   E6-3  logged once, after the provider accepted it, with the person who sent it and the typed words
//   E6-4  a refusal from the database (Do not contact, no email, unsubscribed) is the person's words, nothing sent
//   E6-5  a blank token is refused, nothing sent; the provider refusing logs nothing
//   E6-6  bad input is refused before anything is read
//
// FAILS-ON-REVERT: without cardSend.ts this file does not load; with the old renderer call (no trackBase) E6-2 fails.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type CardSendDeps, handleCardSend, paragraphsOf } from "./cardSend.ts";
import type {
  GateCard,
  RenderedEmail,
} from "../forms-automation-sender/sender.ts";

const REC = "48470000-0000-4000-8000-0000000007c1";
const ID = "48470000-0000-4000-8000-0000000007e1";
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
  owner_email: "ada.owner@example.test",
  owner_name: "Ada Owner",
};

function deps(over: Partial<CardSendDeps> = {}) {
  const sent: Array<{ email: RenderedEmail; key: string }> = [];
  const logged: Array<Record<string, unknown>> = [];
  const d: CardSendDeps = {
    prepare: () =>
      Promise.resolve({
        data: {
          to: "tunde@lantern.example.test",
          sent_by: "bola.team@example.test",
          card: CARD,
        },
        error: null,
      }),
    send: (email, key) => {
      sent.push({ email, key });
      return Promise.resolve("re_123");
    },
    log: (row) => {
      logged.push(row);
      return Promise.resolve(true);
    },
    trackBase: "https://project.example.test/functions/v1/forms-track",
    env: (
      n,
    ) => (n === "UNSUBSCRIBE_TOKEN_SECRET" ? "local-test-secret" : undefined),
    newId: () => ID,
    ...over,
  };
  return { d, sent, logged };
}

const BODY = {
  record_id: REC,
  pipeline: "hosts",
  subject: "Your page for {card_name}",
  body:
    "Hi {first_name},\n\nHere is the draft: https://usemingla.com/b/lantern-room\n\nAda",
};

Deno.test("E6-1 From the card's main owner, replies to the owner, to the card only", async () => {
  const { d, sent } = deps();
  const r = await handleCardSend(BODY, d);
  assertEquals(r.status, 200);
  assertEquals(sent.length, 1);
  assertEquals(
    sent[0].email.from,
    "Ada Owner at Mingla <noreply@usemingla.com>",
  );
  assertEquals(sent[0].email.replyTo, "ada.owner@example.test");
  assertEquals(sent[0].email.to, ["tunde@lantern.example.test"]);
  assertEquals(sent[0].email.subject, "Your page for Lantern Room");
  assertStringIncludes(sent[0].email.html, "Hi Tunde,");
  assertEquals(sent[0].key, `card-email-${ID}`);
});

Deno.test("E6-2 links go through forms-track with the log id; the open pixel is on that id", async () => {
  const { d, sent } = deps();
  await handleCardSend(BODY, d);
  const html = sent[0].email.html;
  assertStringIncludes(
    html,
    `https://project.example.test/functions/v1/forms-track?s=${ID}&amp;u=${
      encodeURIComponent("https://usemingla.com/b/lantern-room")
    }`,
  );
  assertStringIncludes(html, `forms-track?o=${ID}.`);
  assert(
    !/href="https:\/\/usemingla\.com\/b\/lantern-room"/.test(html),
    "no untracked copy of the link",
  );
});

Deno.test("E6-3 logged once, after the provider accepted it, with who sent it and the typed words", async () => {
  const order: string[] = [];
  const { d, logged } = deps({
    send: () => {
      order.push("send");
      return Promise.resolve("re_9");
    },
  });
  const inner = d.log;
  d.log = (row) => {
    order.push("log");
    return inner(row);
  };
  const r = await handleCardSend(BODY, d);
  assertEquals(order, ["send", "log"]);
  assertEquals(logged.length, 1);
  assertEquals(logged[0].id, ID);
  assertEquals(logged[0].sent_by, "bola.team@example.test");
  assertEquals(logged[0].from, "noreply@usemingla.com");
  assertEquals(logged[0].provider_id, "re_9");
  // The words as sent (the card's values filled in), never the raw {tokens}.
  assertStringIncludes(String(logged[0].body), "Hi Tunde,");
  assert(!String(logged[0].body).includes("{first_name}"));
  assertEquals((r.json as { email_id: string }).email_id, ID);
});

Deno.test("E6-4 a database refusal is the person's words; nothing is sent or logged", async () => {
  const { d, sent, logged } = deps({
    prepare: () =>
      Promise.resolve({
        data: null,
        error:
          "do_not_contact: This card is marked Do not contact, so no email goes from Mingla.",
      }),
  });
  const r = await handleCardSend(BODY, d);
  assertEquals(r.status, 409);
  assertEquals(r.json.error, "do_not_contact");
  assertStringIncludes(String(r.json.message), "Do not contact");
  assertEquals(sent.length + logged.length, 0);
});

Deno.test("E6-5 a blank token is refused; a provider refusal logs nothing", async () => {
  const noCity = deps({
    prepare: () =>
      Promise.resolve({
        data: {
          to: "x@e6.test",
          sent_by: "b@e6.test",
          card: { ...CARD, city: null },
        },
        error: null,
      }),
  });
  const r = await handleCardSend(
    { ...BODY, body: "See you in {city}." },
    noCity.d,
  );
  assertEquals(r.status, 409);
  assertEquals(r.json.error, "blanks");
  assertEquals(noCity.sent.length, 0);
  const refused = deps({ send: () => Promise.resolve(null) });
  const r2 = await handleCardSend(BODY, refused.d);
  assertEquals(r2.status, 502);
  assertEquals(refused.logged.length, 0);
});

Deno.test("E6-6 bad input is refused before the card is read", async () => {
  let asked = 0;
  const { d } = deps({
    prepare: () => {
      asked += 1;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assertEquals(
    (await handleCardSend({ ...BODY, record_id: "nope" }, d)).status,
    400,
  );
  assertEquals((await handleCardSend({ ...BODY, subject: "" }, d)).status, 400);
  assertEquals(
    (await handleCardSend({ ...BODY, body: "x".repeat(5001) }, d)).status,
    400,
  );
  assertEquals(asked, 0);
  assertEquals(paragraphsOf("One\n\n\nTwo\r\n\r\nThree").map((p) => p.text), [
    "One",
    "Two",
    "Three",
  ]);
});
