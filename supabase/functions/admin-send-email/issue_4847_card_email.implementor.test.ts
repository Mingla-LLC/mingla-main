// #4847 E6 (S6.1c, S25): an email from a card goes through Gmail, tracked, and is logged on the card.
// MINGLA-INVARIANT: I-MINGLA-SEND-LOGGED-AND-TRACKED | issue #4847 | a card email is rendered by the automations'
//   renderer with tracked links and the open pixel on the log row's id, is From an address the sender may use,
//   and is logged (outreach_email_log_gmail) only after Gmail accepts it.
// Hermetic: cardSend.ts over a fake prepare, a fake senders list, a captured Gmail send and a captured log call.
// TEST-MOD #4847: E6-1 and E6-3 follow the Gmail send (From the sender's own address, no Mingla frame).
//
//   E6-1  From the sender's own usemingla.com address by name; to the card only; a plain personal email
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
import type { GateCard } from "../forms-automation-sender/sender.ts";

function decodeMime(mime: string): string {
  // The base64 bodies, decoded, after the headers: enough to read what went.
  const parts = mime.split(/\r\n\r\n/);
  const out = [parts[0]];
  for (const p of parts.slice(1)) {
    const b = p.split(/\r\n--/)[0].replace(/\r\n/g, "");
    try {
      out.push(new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))));
    } catch {
      out.push(p);
    }
  }
  return out.join("\n");
}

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
  const sent: Array<{ from: string; mime: string; text: string }> = [];
  const logged: Array<Record<string, unknown>> = [];
  const d: CardSendDeps = {
    prepare: () =>
      Promise.resolve({
        data: {
          to: "tunde@lantern.example.test",
          sent_by: "bola.team@usemingla.com",
          card: CARD,
        },
        error: null,
      }),
    senders: () =>
      Promise.resolve({
        own: { address: "bola.team@usemingla.com", name: "Bola Team", allowed: true },
        shared: [],
      }),
    gmail: {
      connected: () => true,
      signature: () => Promise.resolve({ html: "", displayName: null }),
      send: (from, mime) => {
        sent.push({ from, mime, text: decodeMime(mime) });
        return Promise.resolve({ id: "18c0ffee123", threadId: "18c0ffee123" });
      },
    },
    claim: () => Promise.resolve("claimed"),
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

Deno.test("E6-1 From the sender's own address by name, to the card only, a plain personal email", async () => {
  const { d, sent } = deps();
  const r = await handleCardSend(BODY, d);
  assertEquals(r.status, 200);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].from, "bola.team@usemingla.com");
  assertStringIncludes(sent[0].mime, 'From: "Bola Team" <bola.team@usemingla.com>');
  assertStringIncludes(sent[0].mime, "To: tunde@lantern.example.test\r\n");
  assert(!/^Reply-To:/m.test(sent[0].mime), "no Reply-To when sending as the person");
  assertStringIncludes(sent[0].mime, "Subject: Your page for Lantern Room");
  assertStringIncludes(sent[0].text, "Hi Tunde,");
  assert(!sent[0].text.includes("logo"), "no Mingla frame");
});

Deno.test("E6-2 links go through forms-track with the log id; the open pixel is on that id", async () => {
  const { d, sent } = deps();
  await handleCardSend(BODY, d);
  const html = sent[0].text;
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
  });
  const gmailSend = d.gmail.send;
  d.gmail = {
    ...d.gmail,
    send: (from, mime) => {
      order.push("send");
      return gmailSend(from, mime);
    },
  };
  const inner = d.log;
  d.log = (row) => {
    order.push("log");
    return inner(row);
  };
  const r = await handleCardSend(BODY, d);
  assertEquals(order, ["send", "log"]);
  assertEquals(logged.length, 1);
  assertEquals(logged[0].id, ID);
  assertEquals(logged[0].sent_by, "bola.team@usemingla.com");
  assertEquals(logged[0].from, "bola.team@usemingla.com");
  assertEquals(logged[0].gmail_id, "18c0ffee123");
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
  const refused = deps();
  refused.d.gmail = {
    ...refused.d.gmail,
    send: () => Promise.reject(new Error("boom")),
  };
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
