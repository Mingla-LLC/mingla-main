// Issue #5022 -- the Loyalty panel in Mingla Admin: words, who may change what,
// which changes are offered, the server's own refusals, and the panel rendered.
//
// FAILS-ON-REVERT: show the buttons to a partner, offer "Stop the clock" while
// it is stopped, look for a guest on every key press, let a visit go without a
// picked guest, swallow a refusal, or send a change without its reason -> red.
//
// Run: node --test src/__tests__/issue5022_loyalty_admin.implementor.test.js
import { before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ACTION_WORDS, alertHelp, alertWords, guestWords, LOYALTY_PHASES, loyaltyActions, mayChangeLoyalty, phaseWords, readGuestSearch, visitArgs } from "../lib/loyaltyAdmin.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const examples = JSON.parse(fs.readFileSync(path.join(HERE, "../../../packages/loyalty-contract/src/examples.json"), "utf8"));
const good = () => structuredClone(examples.answers.loyalty_admin);

let h;
before(async () => {
  let esbuild;
  try { esbuild = await import("esbuild"); } catch { assert.fail("esbuild is not installed: run `npm ci` in mingla-admin"); }
  const out = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
import { GuestList, GuestPicker, LoyaltyBrand } from "../components/loyalty/LoyaltyPanel.jsx";
import { findLoyaltyGuests, loyaltyAdmin } from "../services/loyaltyAdminService.js";
export { findLoyaltyGuests, loyaltyAdmin };
export const showGuests = (people) => renderToStaticMarkup(<GuestList people={people} onPick={() => {}} />);
export const showPicker = (guest, onFind) => renderToStaticMarkup(<GuestPicker guest={guest} onPick={() => {}} onFind={onFind} />);
export const show = (brand, mayChange) => renderToStaticMarkup(<LoyaltyBrand name="Lantern Room" brand={brand} mayChange={mayChange} onAct={() => {}} onClose={() => {}} />);`,
      resolveDir: HERE, sourcefile: "issue5022.harness.jsx", loader: "jsx",
    },
    bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic", logLevel: "silent",
    loader: { ".js": "jsx", ".css": "empty" },
    alias: {
      "@mingla/calendar-web": path.join(HERE, "../../../packages/calendar-web/src/index.ts"),
      react: path.join(HERE, "../../node_modules/react"),
      "react-dom": path.join(HERE, "../../node_modules/react-dom"),
    },
    plugins: [{
      name: "stub-admin-write",
      setup(build) {
        build.onResolve({ filter: /adminWriteService$/ }, () => ({ path: "admin-write", namespace: "stub" }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const callAdminWriteRpc = (name, params) => globalThis.ADMIN_WRITE(name, params);",
        }));
      },
    }],
    banner: { js: 'import { createRequire as __r } from "node:module"; const require = __r(import.meta.url); if (typeof globalThis.WebSocket === "undefined") globalThis.WebSocket = class { constructor() { throw new Error("issue5022 render test: no network"); } };' },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"VITE_SUPABASE_URL":"https://x.supabase.test","VITE_SUPABASE_ANON_KEY":"test"}' },
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "issue5022-")), "harness.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  h = await import(pathToFileURL(file).href);
});

let sent;
beforeEach(() => {
  sent = [];
  globalThis.ADMIN_WRITE = async (...call) => { sent.push(call); return { data: good(), error: null }; };
});
const text = (html) => html.replaceAll(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll(/\s+/g, " ");

describe("who may change loyalty", () => {
  it("owners and admins only, and only while they're active", () => {
    assert.equal(mayChangeLoyalty({ status: "active", role: "owner" }), true);
    assert.equal(mayChangeLoyalty({ status: "active", role: "admin" }), true);
    for (const access of [null, undefined, {}, { status: "active", role: "partner" }, { status: "active", role: "sales" }, { status: "revoked", role: "admin" }]) {
      assert.equal(mayChangeLoyalty(access), false);
    }
  });
  it("anyone else sees the brand and no way to change it", () => {
    const seen = text(h.show(good(), false));
    assert.match(seen, /You can look/);
    assert.match(seen, /210 people collecting/);
    for (const label of ["Change who has loyalty", "Stop new people ", "Stop the clock", "Add a visit", "Give it back"]) assert.doesNotMatch(seen, new RegExp(label));
  });
});

describe("what's offered fits what's there", () => {
  it("a live brand can be stopped, not started", () => {
    assert.deepEqual(loyaltyActions(good()), { stopNewPeople: true, resume: false, stopClock: true, startClock: false, visits: true });
  });
  it("a stopped clock can only be started", () => {
    const brand = { ...good(), clockStoppedSince: "2026-12-20T10:00:00Z" };
    assert.equal(loyaltyActions(brand).stopClock, false);
    assert.equal(loyaltyActions(brand).startClock, true);
    assert.match(text(h.show(brand, true)), /Clock stopped .*Nothing can be used, and nothing runs out of time/);
  });
  it("paused by refusals or by Mingla can be let in again; paused by the host can't", () => {
    for (const [by, resume] of [["refusals", true], ["mingla", true], ["host", false]]) {
      const brand = good();
      for (const program of brand.card.programs) Object.assign(program, { stage: "stopped", stoppedBy: by });
      assert.equal(loyaltyActions(brand).resume, resume, by);
    }
  });
  it("a brand with no card still opens, and only the switch makes sense", () => {
    const brand = { ...good(), phase: null, card: null, refused: [], alerts: [], queue: { waiting: 0, stuck: 0 } };
    assert.deepEqual(Object.values(loyaltyActions(brand)), [false, false, false, false, false]);
    const seen = text(h.show(brand, true));
    for (const part of [/Off/, /No programs yet/, /Change who has loyalty/, /Every check-in is on a card/]) assert.match(seen, part);
  });
  it("shows refusals, alerts and the queue in words", () => {
    const brand = good();
    brand.refused = [{ rewardId: "r", title: "A free cocktail", kind: "missing", at: "2026-12-20T10:00:00Z", note: "Bar said no" }];
    brand.alerts = [{ kind: "refusals", about: "x", at: "2026-12-20T10:00:00Z" }, { kind: "some_new_thing", about: "x", at: "2026-12-20T10:00:00Z" }];
    brand.queue = { waiting: 3, stuck: 1 };
    const seen = text(h.show(brand, true));
    for (const part of [/Guest says they never got it/, /Bar said no/, /Give it back/, /rewards kept being refused/, /Something to look at: some new thing/, /3 check-ins waiting, 1 stuck after 5 tries/]) assert.match(seen, part);
    assert.doesNotMatch(seen, /US\$|undefined|NaN/);
  });
  it("has its own words for every alert the database can raise", () => {
    assert.ok(examples.alertKinds.length > 10);
    for (const kind of examples.alertKinds) assert.doesNotMatch(alertWords(kind), /Something to look at/, kind);
  });
  it("a payment that never reached a card says what happened and what to do", () => {
    const brand = good();
    brand.alerts = [{ kind: "payment_not_counted", about: "x", at: "2026-12-20T10:00:00Z" }, { kind: "refusals", about: "x", at: "2026-12-20T10:00:00Z" }];
    const seen = text(h.show(brand, true));
    for (const part of [/A guest paid, but it never reached their card/, /often a later part of the price/, /If this keeps coming back, tell engineering/]) assert.match(seen, part);
    assert.equal(alertHelp("refusals"), null);
    assert.equal(alertHelp("toString"), null);
  });
});

describe("asking the server", () => {
  it("sends the brand, the reason and nothing it wasn't given", async () => {
    await h.loyaltyAdmin({ action: "switch", brandId: "b1", reason: "Pilot starts", args: { phase: "pilot" } });
    await h.loyaltyAdmin({ action: "look_up", brandId: "b1", reason: "Host asked" });
    assert.deepEqual(sent, [
      ["loyalty_admin", { p_action: "switch", p_reason: "Pilot starts", p_brand_id: "b1", p_args: { phase: "pilot" } }],
      ["loyalty_admin", { p_action: "look_up", p_reason: "Host asked", p_brand_id: "b1", p_args: {} }],
    ]);
  });
  it("a refusal comes back in the server's words", async () => {
    for (const code of ["day_taken", "wrong_stage", "not_allowed", "too_late"]) {
      globalThis.ADMIN_WRITE = async () => ({ data: { ok: false, code, message: examples.refusals[code] }, error: null });
      await assert.rejects(h.loyaltyAdmin({ action: "add_visit", brandId: "b", reason: "r" }), { message: examples.refusals[code] });
    }
  });
  it("missing calls, dropped calls and nonsense are never read as done", async () => {
    for (const [answer, words] of [
      [{ data: null, error: { code: "PGRST202" } }, /isn't here yet/],
      [{ data: null, error: { code: "x" } }, /Check your connection/],
      [{ data: null, error: null }, /didn't go through/],
      [{ data: { ok: "yes" }, error: null }, /didn't go through/],
    ]) {
      globalThis.ADMIN_WRITE = async () => answer;
      await assert.rejects(h.loyaltyAdmin({ action: "switch", brandId: "b", reason: "r" }), words);
    }
  });
});

describe("opening a brand", () => {
  // The modal calls onClose after a good answer too, with the screen as it was
  // before that answer. Anything but closing there once threw the brand away.
  it("closing the question never lets go of the brand that just opened", () => {
    const source = fs.readFileSync(path.join(HERE, "../components/loyalty/LoyaltyPanel.jsx"), "utf8");
    const modal = source.slice(source.indexOf("open={asking !== null}"), source.indexOf("onConfirm={look}"));
    assert.match(modal, /onClose=\{\(\) => setAsking\(null\)\}/);
    assert.match(source, /const look = async[\s\S]{0,200}setPicked\(asking\)/);
  });
});

describe("finding a guest", () => {
  const ada = examples.answers.loyalty_admin.people[0];
  it("asks by name, with the reason the brand was opened, and hands back only the people", async () => {
    assert.deepEqual(await h.findLoyaltyGuests({ brandId: "b1", reason: "Host asked", search: "Ada" }), [ada]);
    assert.deepEqual(sent, [["loyalty_admin", { p_action: "look_up", p_reason: "Host asked", p_brand_id: "b1", p_args: { search: "Ada" } }]]);
  });
  it("a refusal, or an answer with no people in it, is never shown as nobody", async () => {
    globalThis.ADMIN_WRITE = async () => ({ data: { ok: false, code: "no_reason", message: examples.refusals.no_reason }, error: null });
    await assert.rejects(h.findLoyaltyGuests({ brandId: "b", reason: "", search: "Ada" }), { message: examples.refusals.no_reason });
    globalThis.ADMIN_WRITE = async () => ({ data: { ...good(), people: null }, error: null });
    await assert.rejects(h.findLoyaltyGuests({ brandId: "b", reason: "r", search: "Ada" }), /didn't go through/);
  });
  it("one letter is never sent", () => {
    assert.deepEqual(["", " a ", null, " Ad ", "Ada"].map(readGuestSearch), [null, null, null, "Ad", "Ada"]);
  });
  it("shows names to pick from, never an id to paste", () => {
    const html = h.showGuests([ada, { holderId: "x", name: "Ada Obi", lastVisitOn: null, visits: 1 }]);
    assert.match(text(html), /Ada Okafor 4 visits, last on Dec 18, 2026 Ada Obi 1 visit $/);
    assert.equal(html.match(/<button/g).length, 2);
    assert.ok(!html.includes(ada.holderId));
    assert.match(text(h.showGuests([])), /Nobody on this brand's card has that name/);
    assert.match(text(h.showGuests(Array.from({ length: 20 }, (_, n) => ({ ...ada, holderId: String(n) })))), /Showing the first 20/);
    assert.doesNotMatch(h.showPicker(null, () => {}), /card id|page address/);
    assert.match(text(h.showPicker(ada, () => {})), /Ada Okafor .*Change/);
  });
  it("each search is written down, so only Find or Enter sends one", () => {
    const source = fs.readFileSync(path.join(HERE, "../components/loyalty/LoyaltyPanel.jsx"), "utf8");
    const picker = source.slice(source.indexOf("export function GuestPicker"), source.indexOf("function GuestLine"));
    assert.equal(picker.match(/onFind\(/g).length, 1);
    assert.match(picker, /onClick=\{find\}/);
    assert.doesNotMatch(picker, /useEffect|setTimeout/);
    const typing = picker.slice(picker.indexOf("onChange="), picker.indexOf("onKeyDown="));
    assert.doesNotMatch(typing, /find\(/);
  });
  it("a visit can't be sent without a picked guest and a day", () => {
    assert.deepEqual(visitArgs(ada, "2026-12-18"), { holderId: ada.holderId, on: "2026-12-18" });
    assert.throws(() => visitArgs(null, "2026-12-18"), /pick them first/);
    assert.throws(() => visitArgs({ name: "Ada" }, "2026-12-18"), /pick them first/);
    assert.throws(() => visitArgs(ada, ""), /Choose the day/);
    assert.equal(guestWords({ visits: 0, lastVisitOn: null }), "0 visits");
  });
});

describe("tapping", () => {
  const source = (file) => fs.readFileSync(path.join(HERE, "../components", file), "utf8");
  it("every loyalty button is at least 44 high", () => {
    const html = [h.show(good(), true), h.showPicker(null, () => {}), h.showPicker(good().people[0], () => {}), h.showGuests(good().people)].join("");
    const buttons = html.match(/<button[^>]*>/g);
    assert.ok(buttons.length > 5);
    for (const button of buttons) assert.match(button, /min-h-11/);
    // The panel has no other way to draw one.
    assert.equal(source("loyalty/LoyaltyPanel.jsx").match(/<PlainButton/g).length, 1);
  });
  it("the question's own buttons are too, and only for loyalty", () => {
    const panel = source("loyalty/LoyaltyPanel.jsx");
    // One wrapper draws the shared question, and it makes every button in it tall.
    assert.equal(panel.match(/<HighRiskActionModal/g).length, 1);
    assert.match(panel, /<div className="contents \[&_button\]:min-h-11">\s*<HighRiskActionModal \{\.\.\.props\} \/>/);
    assert.equal(panel.match(/<TallQuestion/g).length, 2);
    // The shared question keeps its own size everywhere else.
    assert.doesNotMatch(source("entity/HighRiskActionModal.jsx"), /min-h-11/);
  });
});

describe("small words", () => {
  it("every phase and action has words, and none uses an em dash", () => {
    assert.deepEqual(["dark", "pilot", "ga", null].map(phaseWords), ["Off", "Pilot", "On", "Off"]);
    assert.doesNotMatch(JSON.stringify([ACTION_WORDS, LOYALTY_PHASES]), /\u2014/);
    assert.equal(alertWords("toString"), "Something to look at: toString");
  });
});
