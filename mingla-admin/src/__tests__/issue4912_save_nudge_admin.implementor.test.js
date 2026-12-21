// #4912 bundle C — Admin › Explorer app › New explorer nudge.
// The model is tested pure; the page's parts are rendered from their real
// source (esbuild + react-dom/server, the #4452 harness) with the service
// stubbed, so no network is touched. The service is run against a stubbed
// supabase client.
//
//   SN-1  the route and the menu: #/explorer-save-nudge in Explorer app, last,
//         staff only (the admin_console default)
//   SN-2  the copy sections: everyone else first, then each live city (two
//         cities with one name show their country), two messages each, each
//         form holding its own saved words or four empty boxes
//   SN-3  the copy check: four empty boxes clear; some empty is refused; each
//         box at its limit passes and one over is refused, counted in
//         characters the way the database counts; changed or not
//   SN-4  the counts: by push, by email, not sent, failed and still trying,
//         per message, zeros shown, states it does not know ignored
//   SN-5  the page's states: loading draws no form; a failed first read says
//         why and draws no form; a failed refresh keeps the forms; switched
//         on and off say so (off links to Feature flags); the no-copy and
//         no-everyone-else warnings; test accounts listed, or the empty words
//   SN-6  the service: the right functions and arguments, a refusal or an
//         empty answer is thrown, and every refusal has words
//   SN-7  what Save, Add and Remove do: the typed boxes are sent, a refused
//         draft is not, a server refusal shows its reason and never "Saved",
//         each write names its own city and message, and the page is read
//         again after a write the server took
//
// Run: node --test src/__tests__/issue4912_save_nudge_admin.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness, readSrc } from "./support/issue4452Harness.js";
import { NAV_GROUPS } from "../lib/constants.js";
import { areaForPage, AREA } from "../lib/access.js";
import * as M from "../lib/explorerSaveNudgeModel.js";

let h;
let svc;
const calls = [];
let answer = { data: null, error: null };

before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import { CopyForm, CountsTable, NudgeView, TestAccounts } from "../../pages/ExplorerSaveNudgePage.jsx";
export const counts = (p) => r(<CountsTable {...p} />);
export const form = (p) => r(<CopyForm onSave={() => {}} {...p} />);
export const tests = (p) => r(<TestAccounts onSet={() => {}} {...p} />);
export const view = (p) => r(<NudgeView onSaveCopy={() => {}} onSetTestAccount={() => {}} {...p} />);
// NudgeView has no state of its own, so its element tree can be read: which form gets which handler.
export const tree = (p) => NudgeView(p);
export const kinds = { CopyForm, TestAccounts };
`, {
    name: "issue4912-save-nudge",
    stubs: {
      "services/explorerSaveNudgeService": "export const explorerSaveNudgeErrorWords = (e) => 'WORDS:' + (e?.message || 'x'); export const fetchExplorerSaveNudge = () => new Promise(() => {}); export const saveExplorerSaveNudgeCopy = async () => ({}); export const setExplorerSaveNudgeTestAccount = async () => ({});",
    },
  });
  svc = await buildHarness(`export * from "../../services/explorerSaveNudgeService.js";`, {
    name: "issue4912-save-nudge-svc",
    stubs: {
      "lib/supabase": "export const supabase = { rpc: async (name, params) => { globalThis.__sn_calls.push({ name, params }); return globalThis.__sn_answer; } };",
    },
  });
  globalThis.__sn_calls = calls;
  Object.defineProperty(globalThis, "__sn_answer", { get: () => answer, configurable: true });
});

const COPY = (cityId, step, word, updatedAt = "2026-12-21T14:05:00+00:00") => ({
  cityId, step, pushTitle: `${word} title`, pushBody: `${word} body`, emailSubject: `${word} subject`, emailBody: `${word} mail`, updatedAt,
});

const DATA = {
  on: false,
  cities: [
    { id: "c1", name: "Lagos", country: "Nigeria" },
    { id: "c2", name: "Springfield", country: "United States" },
    { id: "c3", name: "Springfield", country: "Canada" },
  ],
  copy: [COPY(null, 24, "everyone24"), COPY(null, 72, "everyone72"), COPY("c1", 24, "lagos24")],
  counts: [
    { step: 24, state: "sent", channel: "push", n: 41 },
    { step: 24, state: "sent", channel: "email", n: 7 },
    { step: 24, state: "skipped", channel: null, n: 5 },
    { step: 24, state: "failed", channel: null, n: 2 },
    { step: 24, state: "claimed", channel: null, n: 1 },
    { step: 24, state: "retry", channel: null, n: 3 },
    { step: 24, state: "mystery", channel: null, n: 99 },
    { step: 72, state: "sent", channel: "push", n: 12 },
  ],
  testAccounts: [{ userId: "u1", email: "seth@usemingla.com", addedAt: "2026-12-21T10:00:00+00:00" }],
};
const ready = (data = DATA) => ({ status: "ready", data, error: null, retry() {} });
const values = (html) => [...html.matchAll(/<(?:input|textarea)[^>]*?(?:value="([^"]*)"[^>]*>|>([^<]*)<\/textarea>)/g)].map((m) => m[1] ?? m[2] ?? "");

describe("#4912 SN-1 route, menu and access", () => {
  it("is the last entry of the Explorer app menu", () => {
    const group = NAV_GROUPS.find((g) => g.label === "Explorer app");
    assert.deepEqual(group.items.map((i) => i.id), ["placepool", "explorer-report", "explorer-save-nudge"]);
    const item = group.items[2];
    assert.equal(item.label, "New explorer nudge");
    assert.equal(item.icon, "BellPlus");
    const sameIcon = NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.icon === "BellPlus");
    assert.equal(sameIcon.length, 1, "no other menu entry uses this icon");
    assert.equal((readSrc("components/layout/Sidebar.jsx").match(/\bBellPlus,/g) || []).length, 2, "imported and in the icon map");
  });
  it("opens at #/explorer-save-nudge and is staff only (admin_console)", () => {
    const app = readSrc("App.jsx");
    assert.match(app, /"explorer-save-nudge": ExplorerSaveNudgePage/);
    assert.match(app, /import \{ ExplorerSaveNudgePage \} from "\.\/pages\/ExplorerSaveNudgePage"/);
    assert.equal(areaForPage("explorer-save-nudge"), AREA.ADMIN_CONSOLE);
  });
});

describe("#4912 SN-2 the copy sections", () => {
  it("lists everyone else first, then each live city, with two messages each", () => {
    const groups = M.copyGroups(DATA);
    assert.deepEqual(groups.map((g) => g.name), ["Everyone else", "Lagos", "Springfield, United States", "Springfield, Canada"]);
    assert.deepEqual(groups.map((g) => g.cityId), [null, "c1", "c2", "c3"]);
    for (const g of groups) assert.deepEqual(g.steps.map((s) => s.step), [24, 72]);
    assert.equal(groups[0].steps[0].copy.pushTitle, "everyone24 title");
    assert.equal(groups[0].steps[1].copy.pushTitle, "everyone72 title");
    assert.equal(groups[1].steps[0].copy.pushTitle, "lagos24 title");
    assert.equal(groups[1].steps[1].copy, null, "a city's missing message is empty, not everyone else's words");
    assert.equal(groups[2].steps[0].copy, null);
  });
  it("copes with an answer that has no cities or copy", () => {
    assert.deepEqual(M.copyGroups({}).map((g) => g.name), ["Everyone else"]);
    assert.deepEqual(M.copyGroups(null)[0].steps.map((s) => s.copy), [null, null]);
  });
  it("each form holds its own saved words, or four empty boxes", () => {
    const groups = M.copyGroups(DATA);
    const saved = h.form({ groupName: "Lagos", step: groups[1].steps[0] });
    assert.deepEqual(values(saved), ["lagos24 title", "lagos24 body", "lagos24 subject", "lagos24 mail"]);
    assert.match(saved, /about 24 hours after sign-up · saved 21 Dec 2026, 14:05 UTC/);
    assert.match(saved, /aria-label="Lagos, First message: Push title"/);
    const empty = h.form({ groupName: "Lagos", step: groups[1].steps[1] });
    assert.deepEqual(values(empty), ["", "", "", ""]);
    assert.match(empty, /about 72 hours after sign-up · no copy yet/);
    assert.match(empty, /<button[^>]*disabled[^>]*>Save<\/button>/, "nothing to save until something is typed");
    for (const f of M.FIELDS) assert.ok(empty.includes(`>${f.label}</label>`), f.label);
    assert.match(empty, />0 of 65</);
    assert.match(empty, />0 of 2000</);
  });
  it("a box over its limit says so; clearing a saved message offers to remove it", () => {
    const step = M.copyGroups(DATA)[1].steps[0];
    const over = h.form({ groupName: "Lagos", step, initialDraft: { ...M.draftFor(step.copy), pushTitle: "x".repeat(66) } });
    assert.match(over, /66 of 65: too long/);
    const cleared = h.form({ groupName: "Lagos", step, initialDraft: M.draftFor(null) });
    assert.match(cleared, />Remove this message<\/button>/);
    assert.doesNotMatch(cleared, /<button[^>]*disabled[^>]*>Remove this message/);
  });
  it("says when a message was last saved, in UTC", () => {
    assert.equal(M.savedWords("2026-12-21T23:59:00-05:00"), "22 Dec 2026, 04:59 UTC");
    assert.equal(M.savedWords("nonsense"), "");
  });
});

describe("#4912 SN-3 the copy check", () => {
  const full = { pushTitle: "a", pushBody: "b", emailSubject: "c", emailBody: "d" };
  it("four empty boxes clear the message; some empty is refused", () => {
    assert.deepEqual(M.checkDraft({ pushTitle: " ", pushBody: "", emailSubject: "\n", emailBody: "" }), { ok: true, clear: true });
    assert.deepEqual(M.checkDraft(null), { ok: true, clear: true });
    for (const f of M.FIELDS) {
      const r = M.checkDraft({ ...full, [f.key]: "  " });
      assert.equal(r.ok, false, f.key);
      assert.match(r.error, /Fill in all four boxes/);
    }
    assert.deepEqual(M.checkDraft(full), { ok: true, clear: false });
  });
  it("each box passes at its limit and is refused one over", () => {
    assert.deepEqual(M.FIELDS.map((f) => [f.key, f.max]), [["pushTitle", 65], ["pushBody", 180], ["emailSubject", 120], ["emailBody", 2000]]);
    for (const f of M.FIELDS) {
      assert.deepEqual(M.checkDraft({ ...full, [f.key]: "x".repeat(f.max) }), { ok: true, clear: false }, f.key);
      const r = M.checkDraft({ ...full, [f.key]: "x".repeat(f.max + 1) });
      assert.equal(r.ok, false, f.key);
      assert.equal(r.error, `${f.label} is 1 character over ${f.max}.`);
    }
    assert.equal(M.checkDraft({ ...full, pushTitle: "x".repeat(70) }).error, "Push title is 5 characters over 65.");
    assert.deepEqual(M.checkDraft({ ...full, pushTitle: `  ${"x".repeat(65)}  ` }), { ok: true, clear: false }, "spaces at the ends are not counted (the server trims)");
  });
  it("counts characters the way the database does", () => {
    assert.equal(M.charCount("é".repeat(65)), 65);
    assert.equal(M.charCount("😀"), 1, "one emoji is one character, not two");
    assert.equal(M.charCount(null), 0);
    assert.deepEqual(M.checkDraft({ ...full, pushTitle: "😀".repeat(65) }), { ok: true, clear: false });
    assert.equal(M.checkDraft({ ...full, pushTitle: "😀".repeat(66) }).ok, false);
  });
  it("knows whether the boxes differ from what is saved", () => {
    const row = COPY(null, 24, "w");
    assert.equal(M.isDirty(M.draftFor(row), row), false);
    assert.equal(M.isDirty({ ...M.draftFor(row), pushTitle: " w title " }, row), false, "only spaces at the ends changed");
    assert.equal(M.isDirty({ ...M.draftFor(row), emailBody: "new" }, row), true);
    assert.equal(M.isDirty(M.draftFor(null), null), false);
    assert.equal(M.isDirty({ ...M.draftFor(null), pushBody: "x" }, null), true);
    assert.deepEqual(M.draftFor({ pushTitle: 5 }), { pushTitle: "", pushBody: "", emailSubject: "", emailBody: "" });
  });
});

describe("#4912 SN-4 the counts", () => {
  it("adds up each message's sends by channel and state", () => {
    assert.deepEqual(M.countRows(DATA), [
      { step: 24, label: "First message", push: 41, email: 7, skipped: 5, failed: 2, open: 4 },
      { step: 72, label: "Second message", push: 12, email: 0, skipped: 0, failed: 0, open: 0 },
    ]);
    assert.deepEqual(M.countRows({}).map((r) => r.push + r.email + r.skipped + r.failed + r.open), [0, 0]);
  });
  it("draws them, zeros included", () => {
    const html = h.counts({ data: DATA });
    for (const c of M.COUNT_COLUMNS) assert.ok(html.includes(`>${c.label}</th>`), c.label);
    const cells = (step) => {
      const row = html.slice(html.indexOf(`data-nudge-count-step="${step}"`));
      return [...row.slice(0, row.indexOf("</tr>")).matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    };
    assert.deepEqual(cells(24), ["41", "7", "5", "2", "4"]);
    assert.deepEqual(cells(72), ["12", "0", "0", "0", "0"]);
  });
});

describe("#4912 SN-5 the page's states", () => {
  it("loading draws no form and no count", () => {
    const html = h.view({ state: { status: "loading", data: null, error: null } });
    assert.match(html, /data-nudge-loading/);
    assert.doesNotMatch(html, /<form|<table/);
  });
  it("a failed first read says why and draws no form", () => {
    const html = h.view({ state: { status: "error", data: null, error: new Error("offline"), retry() {} } });
    assert.match(html, /Couldn(&#x27;|')t load the nudge/);
    assert.match(html, /WORDS:offline/);
    assert.doesNotMatch(html, /<form|<table/);
  });
  it("a failed refresh keeps the forms and says so", () => {
    const html = h.view({ state: { ...ready(), status: "error", error: new Error("slow") } });
    assert.match(html, /Couldn(&#x27;|')t refresh the nudge/);
    assert.match(html, /WORDS:slow/);
    assert.equal((html.match(/data-nudge-copy-form=/g) || []).length, 8);
  });
  it("switched off says so and links to Feature flags; switched on says who gets it", () => {
    const off = h.view({ state: ready() });
    assert.match(off, /data-nudge-switch="off"/);
    assert.match(off, /Only the test accounts below get these messages/);
    assert.match(off, /<a href="#\/feature-flags"[^>]*>Feature flags<\/a> \(explorer_save_nudge\)/);
    const on = h.view({ state: ready({ ...DATA, on: true }) });
    assert.match(on, /data-nudge-switch="on"/);
    assert.ok(on.includes(M.PAGE_COPY.on));
    assert.doesNotMatch(on, /Only the test accounts below/);
  });
  it("warns when nothing can be sent, or when people outside the cities with copy get nothing", () => {
    assert.deepEqual(M.warnings(DATA), []);
    assert.deepEqual(M.warnings({ ...DATA, copy: [] }), [M.PAGE_COPY.noCopy]);
    assert.deepEqual(M.warnings({ ...DATA, copy: [COPY("c1", 24, "x")] }), [M.PAGE_COPY.noDefault]);
    assert.deepEqual(M.warnings({ ...DATA, copy: [COPY("c1", 24, "x"), COPY("c1", 72, "y")] }), [M.PAGE_COPY.noDefault],
      "a city with both messages is not the copy for everyone else");
    assert.deepEqual(M.warnings({ ...DATA, copy: [COPY(null, 24, "x")] }), [M.PAGE_COPY.noDefault], "one of the two messages is missing");
    const html = h.view({ state: ready({ ...DATA, copy: [] }) });
    assert.equal((html.match(/data-nudge-warning/g) || []).length, 1);
    assert.ok(html.includes(M.PAGE_COPY.noCopy));
    assert.doesNotMatch(h.view({ state: ready() }), /data-nudge-warning/);
  });
  it("draws a section per group, the notes and the test accounts", () => {
    const html = h.view({ state: ready() });
    const groups = [...html.matchAll(/data-nudge-group="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(groups, ["everyone-else", "c1", "c2", "c3"]);
    assert.match(html, /aria-label="Copy for Springfield, Canada"/);
    for (const n of M.PAGE_COPY.notes) assert.ok(html.includes(n.replace(/"/g, "&quot;").replace(/'/g, "&#x27;")), n);
    assert.match(html, /data-nudge-test-account="u1"/);
    assert.match(html, /seth@usemingla\.com/);
    assert.match(html, /aria-label="Remove seth@usemingla\.com from the test accounts"/);
  });
  it("says when there are no test accounts", () => {
    const html = h.tests({ data: { ...DATA, testAccounts: [] } });
    assert.match(html, /data-nudge-test-empty/);
    assert.ok(html.includes(M.PAGE_COPY.testEmpty));
    assert.match(html, /<button[^>]*disabled[^>]*>Add<\/button>/, "nothing to add until an email is typed");
    assert.deepEqual(M.testAccounts({ testAccounts: [null, { email: "x" }, { userId: "u9" }] }), [{ userId: "u9" }]);
  });
});

describe("#4912 SN-6 the service", () => {
  const run = async (fn, ans) => { calls.length = 0; answer = ans; return fn(); };
  it("reads the page with the right function and throws a refusal or an empty answer", async () => {
    const got = await run(() => svc.fetchExplorerSaveNudge(), { data: DATA, error: null });
    assert.equal(got, DATA);
    assert.deepEqual(calls, [{ name: "admin_explorer_save_nudge", params: undefined }]);
    await assert.rejects(run(() => svc.fetchExplorerSaveNudge(), { data: null, error: { message: "not_authorized", code: "42501" } }),
      (e) => e.code === "42501" && e.message === "not_authorized");
    await assert.rejects(run(() => svc.fetchExplorerSaveNudge(), { data: null, error: null }), (e) => e.code === "empty");
  });
  it("saves copy with every argument named as the server names it", async () => {
    await run(() => svc.saveExplorerSaveNudgeCopy("c1", 72, { pushTitle: "t", pushBody: "b", emailSubject: "s", emailBody: "m" }),
      { data: { saved: true }, error: null });
    assert.deepEqual(calls, [{
      name: "admin_explorer_save_nudge_set_copy",
      params: { p_city_id: "c1", p_step: 72, p_push_title: "t", p_push_body: "b", p_email_subject: "s", p_email_body: "m" },
    }]);
    await run(() => svc.saveExplorerSaveNudgeCopy(null, 24, {}), { data: { cleared: true }, error: null });
    assert.deepEqual(calls[0].params, { p_city_id: null, p_step: 24, p_push_title: "", p_push_body: "", p_email_subject: "", p_email_body: "" });
    await assert.rejects(run(() => svc.saveExplorerSaveNudgeCopy(null, 24, {}), { data: null, error: { message: "copy_too_long", code: "22023" } }),
      (e) => e.message === "copy_too_long");
  });
  it("adds and removes a test account by email", async () => {
    await run(() => svc.setExplorerSaveNudgeTestAccount("  a@b.co ", true), { data: {}, error: null });
    assert.deepEqual(calls, [{ name: "admin_explorer_save_nudge_set_test_account", params: { p_email: "a@b.co", p_on: true } }]);
    await run(() => svc.setExplorerSaveNudgeTestAccount("a@b.co", false), { data: {}, error: null });
    assert.equal(calls[0].params.p_on, false);
    await assert.rejects(run(() => svc.setExplorerSaveNudgeTestAccount("x@y.z", true), { data: null, error: { message: "no_account", code: "P0002" } }));
  });
  it("has words for every refusal", () => {
    const w = svc.explorerSaveNudgeErrorWords;
    assert.equal(w({ code: "42501", message: "not_authorized" }), "Only Mingla admins can open or change this.");
    assert.match(w({ code: "PGRST202", message: "Could not find the function" }), /needs its database update first/);
    assert.equal(w({ code: "P0002", message: "no_account" }), "No account uses that email.");
    assert.match(w({ message: "too_many_test_accounts" }), /already 20 test accounts/);
    assert.match(w({ message: "copy_incomplete" }), /Fill in all four boxes/);
    assert.equal(w({ message: "copy_too_long" }), "One of the boxes is too long.");
    assert.match(w({ message: "city_not_live" }), /no longer live/);
    assert.match(w({ message: "invalid_step" }), /could not be saved/);
    assert.match(w({ code: "57014", message: "canceling statement due to statement timeout" }), /took too long/);
    assert.match(w({ message: "TypeError: Failed to fetch" }), /offline/);
    assert.equal(w({ message: "odd" }), "odd");
    assert.equal(w(null), "Something went wrong. Try again.");
  });
});

describe("#4912 SN-7 what Save, Add and Remove do", () => {
  const words = (e) => `WORDS:${e?.message}`;
  const full = { pushTitle: "a", pushBody: "b", emailSubject: "c", emailBody: "d" };
  it("Save sends the boxes as typed and says Saved; four empty boxes say Removed", async () => {
    const sent = [];
    const typed = { ...full, emailBody: "typed just now" };
    assert.deepEqual(await M.submitDraft(typed, async (d) => { sent.push(d); }, words), { kind: "saved", words: "Saved." });
    assert.deepEqual(sent, [typed], "the typed boxes, not the saved copy");
    assert.deepEqual(await M.submitDraft(M.draftFor(null), async (d) => { sent.push(d); }, words), { kind: "saved", words: "Removed." });
    assert.equal(sent.length, 2);
  });
  it("a refused draft never reaches the server", async () => {
    let called = 0;
    const r = await M.submitDraft({ ...full, pushTitle: "" }, async () => { called += 1; }, words);
    assert.equal(r.kind, "error");
    assert.match(r.words, /Fill in all four boxes/);
    const long = await M.submitDraft({ ...full, pushBody: "x".repeat(181) }, async () => { called += 1; }, words);
    assert.equal(long.words, "Push text is 1 character over 180.");
    assert.equal(called, 0);
  });
  it("a save the server refused shows why, never Saved", async () => {
    const r = await M.submitDraft(full, async () => { throw new Error("copy_too_long"); }, words);
    assert.deepEqual(r, { kind: "error", words: "WORDS:copy_too_long" });
  });
  it("Add and Remove send the trimmed email with the right switch", async () => {
    const sent = [];
    const onSet = async (email, on) => { sent.push([email, on]); };
    assert.deepEqual(await M.changeTestAccount("  a@b.co ", true, onSet, words), { kind: "saved", words: "Added." });
    assert.deepEqual(await M.changeTestAccount("a@b.co", false, onSet, words), { kind: "saved", words: "Removed." });
    assert.deepEqual(sent, [["a@b.co", true], ["a@b.co", false]]);
    assert.equal((await M.changeTestAccount("   ", true, onSet, words)).kind, "error");
    assert.equal(sent.length, 2, "an empty email is not sent");
    assert.deepEqual(await M.changeTestAccount("x@y.z", true, async () => { throw new Error("no_account"); }, words),
      { kind: "error", words: "WORDS:no_account" });
  });
  it("typing in a box changes that box and no other", () => {
    for (const f of M.FIELDS) {
      const next = M.changeField(full, f.key, "typed");
      assert.equal(next[f.key], "typed");
      for (const g of M.FIELDS) if (g.key !== f.key) assert.equal(next[g.key], full[g.key], `${f.key} left ${g.key} alone`);
    }
    assert.deepEqual(M.changeField(null, "pushBody", "x"), { pushTitle: "", pushBody: "x", emailSubject: "", emailBody: "" });
  });
  it("typing while a save is in flight does not switch Save back on", () => {
    const saving = { kind: "saving", words: "" };
    assert.equal(M.statusAfterTyping(saving), saving, "still saving: the button stays off and a second save cannot start");
    assert.deepEqual(M.statusAfterTyping({ kind: "saved", words: "Saved." }), { kind: "idle", words: "" });
    assert.deepEqual(M.statusAfterTyping({ kind: "error", words: "x" }), { kind: "idle", words: "" });
    const src = readSrc("pages/ExplorerSaveNudgePage.jsx");
    assert.match(src, /setStatus\(statusAfterTyping\);/);
    assert.match(src, /if \(status\.kind === "saving"\) return;\n\s+setStatus\(\{ kind: "saving", words: "" \}\);\n\s+setStatus\(await submitDraft/);
    assert.match(src, /disabled=\{!dirty \|\| status\.kind === "saving"\}/);
  });
  it("when the page is read again, typed boxes are kept and untouched boxes take the new copy", () => {
    const a = COPY(null, 24, "a", "2026-12-21T10:00:00+00:00");
    const b = COPY(null, 24, "b", "2026-12-21T11:00:00+00:00");
    // Untouched: the newly read copy is shown.
    assert.deepEqual(M.reconcileDraft(M.draftFor(a), a, b), { draft: M.draftFor(b), base: b });
    // Saved A, typed more before the reload came back with A: the typing is kept.
    const typing = { ...M.draftFor(a), emailBody: "a mail, and more" };
    const kept = M.reconcileDraft(typing, a, a);
    assert.equal(kept.draft, typing);
    assert.equal(kept.base, a);
    // The reload brought exactly what was typed (the save itself): nothing is dirty afterwards.
    const same = M.reconcileDraft(M.draftFor(a), null, a);
    assert.deepEqual(same.draft, M.draftFor(a));
    assert.equal(M.isDirty(same.draft, same.base), false);
    // Cleared elsewhere while untouched: the boxes empty.
    assert.deepEqual(M.reconcileDraft(M.draftFor(a), a, null), { draft: M.draftFor(null), base: null });
    // Typed over a copy that was then cleared elsewhere: the typed box is kept, the others empty.
    assert.deepEqual(M.reconcileDraft(typing, a, null).draft, { ...M.draftFor(null), emailBody: "a mail, and more" });
    // I changed the push title; a teammate fixed the email text meanwhile: both survive.
    const mine = { ...M.draftFor(a), pushTitle: "my title" };
    const theirs = { ...a, emailBody: "their fixed mail", updatedAt: "2026-12-21T12:00:00+00:00" };
    const merged = M.reconcileDraft(mine, a, theirs);
    assert.deepEqual(merged.draft, { pushTitle: "my title", pushBody: "a body", emailSubject: "a subject", emailBody: "their fixed mail" });
    assert.equal(merged.base, theirs);
    // We both changed the same box: mine is kept on screen (and Save will send it).
    assert.equal(M.reconcileDraft(mine, a, { ...a, pushTitle: "their title" }).draft.pushTitle, "my title");
  });
  it("every form on the page reaches the right writer with its own city and message", async () => {
    const log = [];
    const el = h.tree({
      state: ready(),
      onSaveCopy: async (...a) => { log.push(["copy", ...a]); },
      onSetTestAccount: async (...a) => { log.push(["test", ...a]); },
    });
    const found = [];
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      if (node.type === h.kinds.CopyForm || node.type === h.kinds.TestAccounts) found.push(node);
      walk(node.props?.children);
    };
    walk(el);
    const forms = found.filter((n) => n.type === h.kinds.CopyForm);
    const tests = found.filter((n) => n.type === h.kinds.TestAccounts);
    assert.equal(forms.length, 8, "two messages for everyone else and for each of three cities");
    assert.equal(tests.length, 1);
    const typed = { pushTitle: "t", pushBody: "b", emailSubject: "s", emailBody: "m" };
    for (const f of forms) await f.props.onSave(typed);
    assert.deepEqual(log.map((l) => l.slice(0, 3)), [
      ["copy", null, 24], ["copy", null, 72], ["copy", "c1", 24], ["copy", "c1", 72],
      ["copy", "c2", 24], ["copy", "c2", 72], ["copy", "c3", 24], ["copy", "c3", 72],
    ]);
    assert.ok(log.every((l) => l[3] === typed), "the boxes as typed");
    assert.deepEqual(forms.map((f) => [f.props.groupName, f.props.step.step]).slice(2, 4), [["Lagos", 24], ["Lagos", 72]]);
    log.length = 0;
    await tests[0].props.onSet("a@b.co", false);
    assert.deepEqual(log, [["test", "a@b.co", false]]);
    assert.equal(tests[0].props.data, DATA);
  });
  it("each write goes to its own city and message, then the page is read again; a refusal does not re-read", async () => {
    const log = [];
    const a = M.pageActions({
      saveCopy: async (...args) => { log.push(["copy", ...args]); },
      setTestAccount: async (...args) => { log.push(["test", ...args]); },
      retry: () => { log.push(["retry"]); },
    });
    await a.onSaveCopy("c1", 72, full);
    await a.onSetTestAccount("a@b.co", true);
    await a.onSetTestAccount("a@b.co", false);
    assert.deepEqual(log, [["copy", "c1", 72, full], ["retry"], ["test", "a@b.co", true], ["retry"], ["test", "a@b.co", false], ["retry"]]);
    const bad = M.pageActions({ saveCopy: async () => { throw new Error("x"); }, setTestAccount: async () => { throw new Error("y"); }, retry: () => { log.push(["retry"]); } });
    await assert.rejects(bad.onSaveCopy(null, 24, full));
    await assert.rejects(bad.onSetTestAccount("a@b.co", false));
    assert.equal(log.length, 6, "nothing was re-read after a refusal");
  });
  it("the page is wired to those: one read, the real service calls, each form its own city and message", () => {
    const s = readSrc("pages/ExplorerSaveNudgePage.jsx");
    assert.match(s, /const load = useCallback\(\(\) => fetchExplorerSaveNudge\(\), \[\]\);/);
    assert.match(s, /pageActions\(\{ saveCopy: saveExplorerSaveNudgeCopy, setTestAccount: setExplorerSaveNudgeTestAccount, retry \}\)/);
    assert.match(s, /<NudgeView state=\{state\} onSaveCopy=\{actions\.onSaveCopy\} onSetTestAccount=\{actions\.onSetTestAccount\} \/>/);
    assert.match(s, /setDraft\(\(d\) => changeField\(d, f\.key, e\.target\.value\)\)/);
    assert.match(s, /setStatus\(result\);/);
    assert.match(s, /<CopyForm key=\{`\$\{g\.key\}:\$\{s\.step\}`\}/, "a form keeps its identity when its copy is saved, so typing is not thrown away");
    assert.match(s, /setForm\(\(f\) => reconcileDraft\(f\.draft, f\.base, step\.copy\)\);/);
    assert.match(s, /setStatus\(await submitDraft\(draft, onSave, explorerSaveNudgeErrorWords\)\);/);
    assert.match(s, /await changeTestAccount\(address, on, onSet, explorerSaveNudgeErrorWords\)/);
    assert.match(s, /onSave=\{\(draft\) => onSaveCopy\(g\.cityId, s\.step, draft\)\}/);
    assert.match(s, /onClick=\{\(\) => run\(t\.email, false\)\}/);
    assert.match(s, /run\(email, true\)/);
  });
});
