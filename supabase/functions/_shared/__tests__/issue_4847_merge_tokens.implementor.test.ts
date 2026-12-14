// #4847 M44: one set of email short codes for the card email, setup requests and card automations (round emails
// included): the new names, the old ones they replace, fallback words, and blanks that hold.
import {
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  blankTokens,
  canonicalToken,
  CARD_TOKEN_KEYS,
  fillTokens,
  tokenUses,
  tokenValue,
  withAliases,
} from "../mergeTokens.ts";
import {
  blanksFor,
  cardTokenValues,
  type GateCard,
  type GateSend,
  renderFormEmail,
} from "../../forms-automation-sender/sender.ts";
import { renderSetupEmail, setupBlanks } from "../setupEmail.ts";

const VALUES = {
  first_name: "Ada",
  name: "Ada Demo",
  business_name: "Lantern Room",
  brand_name: "Lantern Room",
  city: "Lagos",
  sender_first_name: "Kemi",
  sender_name: "Kemi Demo",
};
const NO_NAME = { ...VALUES, first_name: "", name: "", city: "" };

Deno.test("the token list is the seven card names, in order", () => {
  assertEquals([...CARD_TOKEN_KEYS], [
    "first_name",
    "name",
    "business_name",
    "brand_name",
    "city",
    "sender_first_name",
    "sender_name",
  ]);
});

Deno.test("old names keep working: {card_name} and {business} are the business, {owner_*} the sender", () => {
  assertEquals(canonicalToken("card_name"), "business_name");
  assertEquals(canonicalToken("business"), "business_name");
  assertEquals(canonicalToken("owner_first_name"), "sender_first_name");
  assertEquals(canonicalToken("owner_name"), "sender_name");
  assertEquals(
    fillTokens("{card_name} · {business} · {owner_first_name}", VALUES),
    "Lantern Room · Lantern Room · Kemi",
  );
  // values that only carry an old name still fill the new one
  assertEquals(
    tokenValue({ business: "Harmattan Club" }, "business_name"),
    "Harmattan Club",
  );
  assertEquals(withAliases(VALUES).card_name, "Lantern Room");
});

Deno.test("{token|words}: the words stand in when it is blank, never when it has a value", () => {
  assertEquals(fillTokens("Hi {first_name|there},", VALUES), "Hi Ada,");
  assertEquals(fillTokens("Hi {first_name|there},", NO_NAME), "Hi there,");
  assertEquals(
    fillTokens("for {business_name|your events} in {city|your city}", {
      ...NO_NAME,
      business_name: "",
    }),
    "for your events in your city",
  );
  assertEquals(tokenUses("Hi {first_name|there} {card_name}"), [
    { token: "first_name", fallback: "there" },
    { token: "business_name", fallback: null },
  ]);
});

Deno.test("a blank holds unless it has words; an unknown name always holds", () => {
  const known = CARD_TOKEN_KEYS;
  assertEquals(blankTokens(["Hi {first_name}"], NO_NAME, known), [
    "first_name",
  ]);
  assertEquals(blankTokens(["Hi {first_name|there}"], NO_NAME, known), []);
  assertEquals(blankTokens(["{card_title|x}"], VALUES, known), ["card_title"]);
  assertEquals(blankTokens(["{owner_first_name}"], VALUES, known), []);
});

Deno.test("values are escaped in HTML; a value is never expanded again", () => {
  const html = fillTokens("<p>{business_name}</p>", {
    business_name: "<b>{first_name}</b>",
  }, {
    escape: (v) => v.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  });
  assertEquals(html, "<p>&lt;b&gt;{first_name}&lt;/b&gt;</p>");
});

function card(tokens: Record<string, string> | null): GateCard {
  return {
    id: "00000000-0000-4000-8000-000000004847",
    name: "Ada Demo",
    contact: "Abuja",
    pipeline: "hosts",
    label: "host",
    email: "ada@example.test",
    city: null,
    country: "NG",
    zone: "Africa/Lagos",
    icp: null,
    grade: null,
    stage: "reaching_out",
    owner_email: "kunle@usemingla.com",
    owner_name: "Kunle Demo",
    tokens,
  };
}

function gate(c: GateCard, subject: string, html: string): GateSend {
  return {
    action: "send",
    card: c,
    send_id: "s1",
    run_id: "round",
    attempts: 1,
    email_kind: "confirmation",
    is_test: false,
    to: "ada@example.test",
    step: {
      id: "round_1",
      type: "email",
      subject,
      doc: [{ type: "rich_text", html }],
      from: "owner",
      reply_to: "owner",
      action_bar: "off",
      show_answers: false,
    },
    person: {
      email: "ada@example.test",
      name: null,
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
      key: "round",
      name: "Round",
      audience: "host",
      fields: [],
      icp: null,
    },
  };
}

Deno.test("a card run reads the database's values (never 'Hi Abuja,'), with fallbacks", async () => {
  // The database left first_name blank: "Abuja" is a city, not a name.
  const c = card({ ...NO_NAME, business_name: "", brand_name: "" });
  assertEquals(cardTokenValues(c).first_name, "");
  const g = gate(
    c,
    "Mingla Host for {business_name|your events}",
    "<p>Hi {first_name|there},</p><p>I'm {sender_first_name}, writing about {card_name|your events} in {city|your city}.</p>",
  );
  assertEquals(blanksFor(g), []);
  const e = await renderFormEmail(g, {
    trackBase: "",
    env: () => undefined,
    signUnsubscribe: () => Promise.resolve(""),
  }, { layout: "personal" });
  assertEquals(e.subject, "Mingla Host for your events");
  assertStringIncludes(e.html, "Hi there,");
  assertStringIncludes(
    e.html,
    "I'm Kemi, writing about your events in your city.",
  );
  assertEquals(e.html.includes("Abuja"), false);
});

Deno.test("a card run without fallback words holds on a blank, naming the token as it is now", () => {
  const g = gate(
    card(NO_NAME),
    "Hi {first_name}",
    "<p>About {card_name} in {city}</p>",
  );
  assertEquals(blanksFor(g), ["city", "first_name"]);
});

Deno.test("the setup email takes the same names, the old ones and fallbacks", () => {
  const words = {
    subject: "Let's get {business} live",
    headline: "Hi {first_name|there}",
    before: [{
      type: "rich_text",
      html: "<p>{brand_name|Your brand} in {city}. {owner_first_name}</p>",
    }],
    button: "Open",
    after: [],
  };
  assertEquals(setupBlanks(words, { ...NO_NAME, business: "Lantern Room" }), [
    "city",
  ]);
  const r = renderSetupEmail({
    words,
    values: { ...VALUES, first_name: "" },
    link: "https://host.usemingla.com/s/abc",
    summary: [],
    markBlanks: false,
  });
  assertEquals(r.subject, "Let's get Lantern Room live");
  assertStringIncludes(r.html, "Hi there");
  assertStringIncludes(r.html, "Lantern Room in Lagos. Kemi");
  assertEquals(r.blanks, []);
});
