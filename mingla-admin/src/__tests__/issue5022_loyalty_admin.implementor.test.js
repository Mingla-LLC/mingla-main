// Issue #5022 -- the Loyalty panel in Mingla Admin: words, who may change what,
// which changes are offered, the server's own refusals, and the panel rendered.
//
// FAILS-ON-REVERT: show the buttons to a partner, offer "Stop the clock" while
// it is stopped, swallow a refusal, or send a change without its reason -> red.
//
// Run: node --test src/__tests__/issue5022_loyalty_admin.implementor.test.js
import { before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ACTION_WORDS, alertWords, LOYALTY_PHASES, loyaltyActions, mayChangeLoyalty, phaseWords, readHolderId } from "../lib/loyaltyAdmin.js";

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
import { LoyaltyBrand } from "../components/loyalty/LoyaltyPanel.jsx";
import { loyaltyAdmin } from "../services/loyaltyAdminService.js";
export { loyaltyAdmin };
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
    banner: { js: 'import { createRequire as __r } from "node:module"; const require = __r(import.meta.url);' },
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

describe("small words", () => {
  it("a guest is found from their page address or their id, and nothing else", () => {
    const id = "50220000-0000-4000-8000-000000000006";
    for (const from of [id, ` ${id.toUpperCase()} `, `https://example.test/brand/b/loyalty/regulars/${id}/?x=1`]) assert.equal(readHolderId(from), id);
    for (const from of ["", null, "Ada", "https://example.test/brand/b/loyalty/regulars", `${id}0`]) assert.equal(readHolderId(from), null);
  });
  it("every phase and action has words, and none uses an em dash", () => {
    assert.deepEqual(["dark", "pilot", "ga", null].map(phaseWords), ["Off", "Pilot", "On", "Off"]);
    assert.doesNotMatch(JSON.stringify([ACTION_WORDS, LOYALTY_PHASES]), /\u2014/);
    assert.equal(alertWords("toString"), "Something to look at: toString");
  });
});
