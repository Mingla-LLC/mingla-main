// Issue #4847 M44: the email short codes in Admin are the server's list (one definition each side, checked here),
// shown as chips that save as the {token} text, with words for a blank.
//   K-1 the Admin list and the server's agree (names, old names, the pattern)
//   K-2 old names show as the token they mean now; unknown ones are marked
//   K-3 chips round-trip: saved HTML → chips → the same saved HTML (fallbacks too); tokens inside a tag stay put
//   K-4 a one-line field (Subject): text ↔ chips
//   K-5 fallback words are cleaned (one line, no braces, bars or angle brackets, 40 characters)
//   K-6 the menus: the card email shows the real card's values (blank said plainly); automations read the owner
//   K-7 every editor that takes tokens uses chips and offers fallbacks where the server reads them
//   K-8 the brand choice shows only for a person on more than one brand
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  CARD_TOKEN_DEFS, CARD_TOKEN_MENU, chipHtml, chipsToText, chipsToTokens, cleanFallback, SETUP_TOKEN_MENU, TOKEN_ALIASES,
  TOKEN_PATTERN, textToChips, tokenLabel, tokenMenu, tokensToChips, tokenText, tokenUses, tokenWords, unknownTokens,
} from "../lib/mergeTokens.js";
import { brandChoices, CARD_EMAIL_TOKENS, cardEmailTokens } from "../lib/cardEmailModel.js";
import { CARD_TOKENS } from "../lib/automationModel.js";
import { SETUP_TOKENS } from "../lib/setupModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const read = (p) => readFileSync(path.join(root, p), "utf8");

describe("#4847 M44 email short codes", () => {
  it("K-1 the Admin list and the server's agree", () => {
    const server = read("supabase/functions/_shared/mergeTokens.ts");
    const keys = [...server.slice(server.indexOf("CARD_TOKEN_KEYS = ["), server.indexOf("] as const")).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(CARD_TOKEN_DEFS.map((d) => d.key), keys);
    const aliases = Object.fromEntries([...server.slice(server.indexOf("TOKEN_ALIASES"), server.indexOf("});", server.indexOf("TOKEN_ALIASES"))).matchAll(/([a-z_]+): "([a-z_]+)"/g)].map((m) => [m[1], m[2]]));
    assert.deepEqual(aliases, { ...TOKEN_ALIASES });
    assert.ok(server.includes(TOKEN_PATTERN.source), "the same {token|words} pattern");
    // The database accepts the same names (automation_validate_flow, M44).
    const m44 = read("supabase/migrations/20290115234847_issue_4847_m44_card_tokens.sql");
    for (const k of [...keys, ...Object.keys(TOKEN_ALIASES)]) assert.match(m44, new RegExp(`'${k}'`));
  });

  it("K-2 old names show as the token they mean now; unknown ones are marked", () => {
    assert.equal(tokenLabel("card_name"), "Business name");
    assert.equal(tokenLabel("business"), "Business name");
    assert.equal(tokenLabel("owner_first_name"), "Your first name");
    assert.equal(tokenLabel("owner_first_name", CARD_TOKENS), "Owner's first name");
    assert.equal(tokenLabel("nope"), null);
    assert.equal(tokenWords("Mingla Host for {card_name|your events}"), "Mingla Host for [Business name]");
    assert.match(chipHtml("nope"), /mingla-token-chip--unknown/);
    assert.deepEqual(unknownTokens(["Hi {first_name|there} {card_name} {nope}"], CARD_TOKEN_MENU), ["nope"]);
    assert.deepEqual(tokenUses("{owner_name} {first_name|there}"), [
      { token: "sender_name", fallback: null }, { token: "first_name", fallback: "there" },
    ]);
  });

  it("K-3 chips round-trip to the same saved HTML", () => {
    for (const html of [
      "<p>Hi {first_name},</p><p>About {card_name} in {city}.</p>",
      "<p>Hi {first_name|there}, from {sender_first_name}</p>",
      "<p><strong>{business_name|your events}</strong> &amp; more</p>",
      "<p>No tokens at all</p>",
    ]) {
      const chips = tokensToChips(html);
      assert.equal(chipsToTokens(chips), html);
    }
    const one = tokensToChips("<p>Hi {first_name|there}</p>");
    assert.match(one, /contenteditable="false" data-token="first_name" data-fallback="there"/);
    assert.match(one, /First name · or “there”/);
    assert.match(one, /data-token-x=""/);
    // a token inside an attribute (a link) is never turned into a chip
    const link = '<p><a href="https://usemingla.com/{city}">x</a></p>';
    assert.equal(tokensToChips(link), link);
  });

  it("K-4 a one-line field: text ↔ chips", () => {
    for (const text of ["Mingla Host for {business_name|your events}", "15 minutes this week, {first_name}?", "Tom & Jerry <3 {city}"]) {
      assert.equal(chipsToText(textToChips(text)), text);
    }
  });

  it("K-5 fallback words are cleaned", () => {
    assert.equal(cleanFallback("  there  "), "there");
    assert.equal(cleanFallback("a{b}|c<d>\ne"), "abcd e");
    assert.equal(cleanFallback("x".repeat(60)).length, 40);
    assert.equal(tokenText("first_name", ""), "{first_name}");
    assert.equal(tokenText("first_name", "there"), "{first_name|there}");
  });

  it("K-6 the menus", () => {
    assert.deepEqual(CARD_EMAIL_TOKENS.map((t) => t.label), ["First name", "Full name", "Business name", "Brand name", "City", "Your first name", "Your full name"]);
    const real = cardEmailTokens({ first_name: "", business_name: "Lantern Room", brand_name: "Lantern Room", city: "Lagos", sender_first_name: "Kemi" });
    assert.equal(real.find((t) => t.value === "{first_name}").blank, true);
    assert.equal(real.find((t) => t.value === "{business_name}").example, "Lantern Room");
    assert.deepEqual(CARD_TOKENS.find((t) => t.value === "{sender_first_name}").label, "Owner's first name");
    assert.ok(SETUP_TOKENS.some((t) => t.value === "{setup_link}"));
    assert.equal(SETUP_TOKENS, SETUP_TOKEN_MENU);
    assert.equal(tokenMenu(CARD_TOKEN_DEFS).length, 7);
  });

  it("K-7 every editor that takes tokens uses chips; fallbacks where the server reads them", () => {
    const body = read("mingla-admin/src/components/email/EmailBodyEditor.jsx");
    assert.match(body, /chips=\{tokens\}/);
    assert.match(body, /chipHtml\(name, "", tokens\)/);
    assert.match(body, /onPaste=\{\(event\) => chipPaste\(event, tokens\)\}/);
    assert.match(read("mingla-admin/src/components/email/EditableRichBlock.jsx"), /chips \? chipsToTokens\(event\.currentTarget\.innerHTML\)/);
    const card = read("mingla-admin/src/components/work/CardEmailSheet.jsx");
    assert.match(card, /<TokenLine data-card-email-subject="" label="Subject"[^\n]*fallbacks/);
    assert.match(card, /<TokenLine data-card-email-headline=""[^\n]*fallbacks/);
    const auto = read("mingla-admin/src/pages/AutomationsPage.jsx");
    assert.match(auto, /<TokenLine data-email-subject=""[^\n]*tokens=\{CARD_TOKENS\} fallbacks/);
    assert.match(auto, /tokens=\{CARD_TOKENS\} fallbacks/);
    const packs = read("mingla-admin/src/components/setup/SetupPacksSection.jsx");
    assert.equal((packs.match(/fallbacks/g) || []).length >= 4, true);
    const send = read("mingla-admin/src/components/setup/SendSetupSheet.jsx");
    assert.match(send, /<TokenLine data-setup-subject=""/);
    assert.match(send, /tokens=\{menu\} fallbacks noDivider/);
    // the campaign composer gets chips but no fallbacks (its sender does not read them)
    assert.doesNotMatch(read("mingla-admin/src/components/email/EmailComposer.jsx"), /fallbacks/);
  });

  it("K-8 the brand choice shows only for a person on more than one brand", () => {
    assert.deepEqual(brandChoices([{ id: "b1", name: "Harmattan Club", main: true }]), []);
    assert.deepEqual(brandChoices([
      { id: "b1", name: "Harmattan Club", main: true }, { id: "b2", name: "Lantern Room", team: true },
    ]).map((b) => b.label), ["Harmattan Club · main", "Lantern Room · on their team"]);
    assert.deepEqual(brandChoices(null), []);
  });
});
