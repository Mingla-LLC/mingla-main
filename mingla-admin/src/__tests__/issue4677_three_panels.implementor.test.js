// Issue #4677 — up to three panels side by side, and Support on the shared panels.
//
// Seth: the Support panel takes the same shape as the Work panels, and up to
// three panels open side by side so nobody ever leaves a screen.
//
// P-1 the address: `third=<kind>:<id>` names panel three; old two-panel
//     addresses read exactly as before.
// P-2 the hook (hooks/usePanelStack.js), driven through a small hook runner:
//     open from panel one / two / three, Back, close, browser Back.
// P-3 the stack (components/ui/PanelStack.jsx): widths per screen tier, the
//     covered panels stay mounted (drafts kept), Back words, per-panel links,
//     Esc order.
// P-4 Support: the list and a request are Drawers in the stack; a request's
//     links open as the next panel; Calendar and Hosts and creators pass panel three.
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PANEL_NARROW_PX,
  PANEL_WIDE_PX,
  SIDE_KINDS,
  linkSide,
  parseSide,
  parseThird,
  sideHref,
  targetSlot,
  visiblePanels,
  withSide,
  withThird,
} from "../lib/panelStack.js";
import { buildCrmSearch, parseCrmSearch } from "../lib/crmUrl.js";
import { requestLinks } from "../lib/supportRequests.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";

async function bundle(contents, name, plugins = []) {
  const esbuild = await import("esbuild");
  const noSupabase = {
    name: "no-supabase",
    setup(build) {
      build.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: "supabase-stub", namespace: "stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const supabase = { rpc: async () => ({ data: null, error: null }) };", loader: "js" }));
    },
  };
  const out = await esbuild.build({
    stdin: { contents, resolveDir: HERE, sourcefile: `${name}.jsx`, loader: "jsx" },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    plugins: [...plugins, noSupabase],
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)), "harness.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

// A minimal React for driving one hook: state, refs, memo, callbacks and
// effects (run after each render when their deps change).
const FAKE_REACT = `
let cells = [], i = 0, pending = [];
export function __render(fn) { i = 0; pending = []; const out = fn(); for (const run of pending) run(); return out; }
function same(a, b) { return a && b && a.length === b.length && a.every((v, k) => Object.is(v, b[k])); }
export function useState(init) {
  const k = i++;
  if (!(k in cells)) cells[k] = { v: typeof init === "function" ? init() : init };
  const cell = cells[k];
  return [cell.v, (next) => { cell.v = typeof next === "function" ? next(cell.v) : next; }];
}
export function useRef(init) { const k = i++; if (!(k in cells)) cells[k] = { current: init }; return cells[k]; }
export function useMemo(fn, deps) { const k = i++; const c = cells[k]; if (c && same(c.deps, deps)) return c.v; cells[k] = { v: fn(), deps }; return cells[k].v; }
export function useCallback(fn, deps) { return useMemo(() => fn, deps); }
export function useEffect(fn, deps) { const k = i++; const c = cells[k]; if (c && same(c.deps, deps)) return; cells[k] = { deps }; pending.push(fn); }
export default { useState, useRef, useMemo, useCallback, useEffect };
`;

const HOOK_HARNESS = `
import { __render } from "react";
import { usePanelStack } from "../hooks/usePanelStack.js";
export function makePage(initial) {
  const page = { search: initial, history: [initial], stack: null };
  const setSearch = (next, opts = {}) => {
    page.search = next;
    if (opts.replace) page.history[page.history.length - 1] = next; else page.history.push(next);
  };
  page.render = () => { page.stack = __render(() => usePanelStack(page.search, setSearch)); for (let n = 0; n < 3; n += 1) page.stack = __render(() => usePanelStack(page.search, setSearch)); return page.stack; };
  page.browserBack = () => { page.history.pop(); page.search = page.history[page.history.length - 1]; return page.render(); };
  page.render();
  return page;
}
`;

const STACK_HARNESS = `
import { renderToStaticMarkup } from "react-dom/server";
import { useState } from "react";
import { Drawer } from "../components/ui/Drawer.jsx";
import { PanelLinksContext, PanelStack, SideLink } from "../components/ui/PanelStack.jsx";
import { usePanelDraft } from "../hooks/usePanelDraft.js";
import * as drafts from "../lib/panelDrafts.js";
export { drafts };
const setters = {};
function Note({ id }) {
  const [value, setValue] = usePanelDraft("work:" + id + ":note", "");
  setters[id] = setValue;
  return <textarea data-note={id} value={value} readOnly />;
}
export function typeNote(id, text) { setters[id](text); }
export const calls = [];
export function stack({ tier = "wide", three = true, trail3 = false, firstSize = "default", over = false } = {}) {
  const noop = () => {};
  const panel = (title, id, link) => (
    <Drawer open onClose={noop} title={title}>
      <Note id={id} />
      <SideLink side={{ kind: "host", id: link }} href="#">{"link-" + id}</SideLink>
    </Drawer>
  );
  const panels = { trail: [], thirdTrail: trail3 ? [{ side: { kind: "card", id: "${D}" }, title: "Older card" }] : [], back: noop, backThird: noop, closeSide: noop, closeThird: noop, titles: { current: {} } };
  const links = { openSide: (s) => calls.push([1, s.kind]), openFrom: (slot, s) => calls.push([slot, s.kind]) };
  return renderToStaticMarkup(
    <PanelLinksContext.Provider value={links}>
      <PanelStack stack={panels} tier={tier} firstSize={firstSize} over={over}
        first={panel("Support requests", "one", "${A}")} second={panel("Late refund", "two", "${B}")} third={three ? panel("Harmattan Club", "three", "${C}") : null} />
    </PanelLinksContext.Provider>
  );
}
`;

let hook;
let ui;
before(async () => {
  const fakeReact = {
    name: "fake-react",
    setup(build) {
      build.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "fake" }));
      build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: FAKE_REACT, loader: "js" }));
    },
  };
  hook = await bundle(HOOK_HARNESS, "issue4677-hook", [fakeReact]);
  ui = await bundle(STACK_HARNESS, "issue4677-stack");
});

describe("P-1 the address names up to three panels", () => {
  it("third=<kind>:<id> is panel three, only while panel two is open", () => {
    assert.deepEqual(parseThird(`card=${A}&side=host:${B}&third=card:${C}`), { kind: "card", id: C });
    assert.equal(parseThird(`card=${A}&third=card:${C}`), null, "no panel two, no panel three");
    assert.equal(parseThird(`side=host:${B}&third=card:../../x`), null, "malformed is dropped");
    assert.equal(withThird(`side=host:${B}`, { kind: "request", id: C }), `side=host%3A${B}&third=request%3A${C}`);
    assert.equal(withThird(`side=host:${B}&third=card:${C}`, null), `side=host%3A${B}`);
  });
  it("old two-panel addresses still parse exactly as before", () => {
    const old = `card=${A}&side=host:${B}`;
    assert.deepEqual(parseSide(old), { kind: "host", id: B });
    assert.equal(parseThird(old), null);
    assert.equal(withSide(old, { kind: "event", id: C }), `card=${A}&side=event%3A${C}`);
  });
  it("Hosts and creators keep panel three in their own address, and drop it with panel two", () => {
    const state = parseCrmSearch(`card=${A}&side=card:${B}&third=host:${C}`);
    assert.equal(state.third, `host:${C}`);
    assert.deepEqual(parseCrmSearch(buildCrmSearch(state)), state, "round trip");
    assert.equal(buildCrmSearch({ ...state, side: "" }).includes("third"), false);
    assert.equal(parseCrmSearch(`card=${A}&side=card:${B}`).third, "", "an old address has no panel three");
  });
  it("a request is a side kind with a Work address; a linked brand opens beside", () => {
    assert.ok(SIDE_KINDS.includes("request"));
    assert.equal(sideHref({ kind: "request", id: A }), `#/work-board?support=open&side=request:${A}`);
    assert.deepEqual(linkSide({ kind: "brand", id: A }), { kind: "brand", id: A });
    assert.equal(targetSlot(1), 2);
    assert.equal(targetSlot(2), 3);
    assert.equal(targetSlot(3), 3);
    assert.equal(PANEL_NARROW_PX, 1024);
    assert.equal(PANEL_WIDE_PX, 1600);
  });
  it("which panels show at each screen width", () => {
    const all = { 1: true, 2: true, 3: true };
    assert.deepEqual(visiblePanels(all, "wide"), { 1: true, 2: true, 3: true });
    assert.deepEqual(visiblePanels(all, "mid"), { 1: true, 2: false, 3: true }, "three over two");
    assert.deepEqual(visiblePanels(all, "narrow"), { 1: false, 2: false, 3: true }, "each covers the one before");
    assert.deepEqual(visiblePanels({ 1: true, 2: true }, "mid"), { 1: true, 2: true, 3: false }, "two panels unchanged");
    assert.deepEqual(visiblePanels({ 1: true, 2: true }, "narrow"), { 1: false, 2: true, 3: false });
    assert.deepEqual(visiblePanels({ 1: true, 2: true, 3: true }, "wide", true), { 1: false, 2: true, 3: true }, "over hides panel one");
    assert.deepEqual(visiblePanels({ 1: true, 2: false, 3: true }, "wide"), { 1: true, 2: false, 3: false }, "no three without two");
  });
});

describe("P-2 the hook opens, replaces and goes back in every panel", () => {
  it("from panel two opens three; from three replaces three and keeps Back; from one replaces two and closes three", () => {
    const page = hook.makePage(`support=open`);
    page.stack.openFrom(1, { kind: "request", id: A });
    let s = page.render();
    assert.deepEqual(s.side, { kind: "request", id: A });
    assert.equal(s.third, null);
    s.titles.current[2] = "Late refund";
    s.openFrom(2, { kind: "card", id: B });
    s = page.render();
    assert.deepEqual(s.third, { kind: "card", id: B });
    assert.deepEqual(s.thirdTrail, [], "a link from panel two starts panel three fresh");
    s.titles.current[3] = "Card 12";
    s.openFrom(3, { kind: "host", id: C });
    s = page.render();
    assert.deepEqual(s.third, { kind: "host", id: C }, "panel three replaced");
    assert.deepEqual(s.side, { kind: "request", id: A }, "panel two untouched");
    assert.deepEqual(s.thirdTrail.map((t) => t.title), ["Card 12"], "Back trail kept");
    s.backThird();
    s = page.render();
    assert.deepEqual(s.third, { kind: "card", id: B }, "Back shows panel three's last item");
    assert.deepEqual(s.thirdTrail, []);
    s.openFrom(1, { kind: "request", id: D });
    s = page.render();
    assert.deepEqual(s.side, { kind: "request", id: D }, "from panel one: panel two replaced");
    assert.equal(s.third, null, "and panel three closed");
    assert.equal(s.trail.length, 1, "panel two keeps its own Back trail");
    assert.equal(new URLSearchParams(page.search).get("support"), "open", "panel one stays as the page named it");
  });
  it("close three, close two (closes three with it), and the browser's Back", () => {
    const page = hook.makePage(`card=${A}&side=host:${B}`);
    page.stack.openFrom(2, { kind: "card", id: C });
    let s = page.render();
    assert.equal(new URLSearchParams(page.search).get("third"), `card:${C}`, "the address carries all three");
    s = page.browserBack();
    assert.equal(s.third, null, "the browser's Back closes panel three");
    assert.deepEqual(s.side, { kind: "host", id: B });
    s.openFrom(2, { kind: "card", id: C });
    s = page.render();
    s.closeThird();
    s = page.render();
    assert.equal(s.third, null);
    assert.deepEqual(s.side, { kind: "host", id: B });
    s.openFrom(2, { kind: "card", id: C });
    s = page.render();
    s.closeSide();
    s = page.render();
    assert.equal(s.side, null);
    assert.equal(s.third, null);
    assert.equal(page.search, `card=${A}`);
  });
  it("opening panel two's own item in panel three, or from three with no two, does nothing odd", () => {
    const page = hook.makePage(`side=request:${A}`);
    page.stack.openFrom(2, { kind: "request", id: A });
    let s = page.render();
    assert.equal(s.third, null, "panel two's own item does not open again in three");
    const bare = hook.makePage("");
    bare.stack.openFrom(2, { kind: "host", id: B });
    s = bare.render();
    assert.deepEqual(s.side, { kind: "host", id: B }, "with no panel two, the link opens panel two");
    assert.equal(s.third, null);
  });
  it("an old two-panel address opens exactly as before", () => {
    const page = hook.makePage(`card=${A}&side=event:${B}`);
    assert.deepEqual(page.stack.side, { kind: "event", id: B });
    assert.equal(page.stack.third, null);
    page.stack.openSide({ kind: "host", id: C });
    const s = page.render();
    assert.deepEqual(s.side, { kind: "host", id: C });
    assert.equal(s.trail.length, 1);
  });
  it("retest P3-3: a row in the panel-one list replaces panel two with no Back trail", () => {
    const page = hook.makePage(`support=open&side=request:${A}`);
    page.stack.openSide({ kind: "request", id: B }, { fresh: true });
    const s = page.render();
    assert.deepEqual(s.side, { kind: "request", id: B });
    assert.equal(s.trail.length, 0, "no Back to the previous request");
  });
});

describe("P-3 the stack draws three panels without losing anything", () => {
  it("1600px and up: three docked side by side, a third each", () => {
    const html = ui.stack({ tier: "wide" });
    assert.match(html, /data-panel-stack="side-by-side" data-panel-count="3" data-panel-tier="wide"/);
    assert.equal((html.match(/w-\[min\(440px,33\.33vw\)\]/g) || []).length, 3);
    assert.equal((html.match(/role="dialog" aria-modal="false"/g) || []).length, 3, "non-modal, every panel");
    assert.ok(!/aria-hidden="true" class="pointer-events-auto/.test(html), "none hidden");
    assert.ok(!/bg-black\/40/.test(html), "no scrim");
  });
  it("1024-1599px: panel three is drawn over panel two, which stays mounted, with Back to it", () => {
    ui.drafts.clearPanelDrafts();
    ui.stack({ tier: "mid" });
    ui.typeNote("two", "Asked for the receipt");
    const html = ui.stack({ tier: "mid" });
    assert.match(html, /data-panel-stack="covered"/);
    assert.match(html, /data-panel-slot="2" aria-hidden="true" class="[^"]*\bhidden\b[^"]*">[\s\S]*Asked for the receipt/, "panel two kept, typed text and all");
    // Server rendering runs no effects, so the Drawer has not registered its
    // title yet: the Back words use their fallback here ("Back to <title>" live).
    assert.match(html, /data-panel-slot="3"[\s\S]*data-panel-back=""[\s\S]*Back to the last panel/);
    assert.match(html, /data-panel-slot="1" class="pointer-events-auto[^"]*w-\[min\(440px,50vw\)\]/, "panel one still docked beside");
  });
  it("below 1024px: each panel covers the one before, with Back", () => {
    ui.drafts.clearPanelDrafts();
    ui.stack({ tier: "narrow" });
    ui.typeNote("one", "Draft on the list");
    const html = ui.stack({ tier: "narrow" });
    assert.match(html, /data-panel-slot="1" aria-hidden="true" class="[^"]*\bhidden\b[^"]*"[^>]*>[\s\S]*Draft on the list/);
    assert.match(html, /data-panel-slot="2" aria-hidden="true" class="[^"]*\bhidden\b/);
    assert.match(html, /data-panel-slot="3" class="pointer-events-auto h-full min-w-0 w-full sm:w-\[440px\]/);
    assert.match(html, /data-panel-slot="3"[\s\S]*Back to the last panel/);
    assert.equal(ui.drafts.hasPanelDrafts("work:one:"), true, "drafts are kept per item");
  });
  it("panel three's own Back trail wins over Back to panel two", () => {
    const html = ui.stack({ tier: "mid", trail3: true });
    assert.match(html, /data-panel-slot="3"[\s\S]*Back to Older card/);
  });
  it("two panels draw exactly as before at every width", () => {
    assert.match(ui.stack({ tier: "wide", three: false }), /data-panel-stack="side-by-side" data-panel-count="2"/);
    assert.match(ui.stack({ tier: "mid", three: false }), /data-panel-stack="side-by-side"/);
    assert.match(ui.stack({ tier: "narrow", three: false }), /data-panel-stack="covered"/);
    assert.equal((ui.stack({ tier: "wide", three: false }).match(/w-\[min\(440px,50vw\)\]/g) || []).length, 2);
  });
  it("a work card in panel one gives way by 400px per docked panel", () => {
    const html = ui.stack({ tier: "wide", firstSize: "card" });
    assert.match(html, /data-panel-slot="1" class="[^"]*w-\[min\(720px,calc\(100vw-800px\)\)\]/);
    assert.equal((html.match(/w-\[400px\] max-w-\[30vw\]/g) || []).length, 2);
  });
  it("each panel's links know which panel they are in", () => {
    const code = read("components/ui/PanelStack.jsx");
    assert.match(code, /openSide: \(side\) => \(typeof pageLinks\.openFrom === "function" \? pageLinks\.openFrom\(slot, side\) : pageLinks\.openSide\?\.\(side\)\)/);
    for (const slot of ["first", "second", "third"]) assert.match(code, new RegExp(`<PanelLinksContext\\.Provider value=\\{${slot}Links\\}>`));
  });
  it("Esc leaves a field first, then closes panel three, then two, then one", () => {
    const code = read("components/ui/PanelStack.jsx");
    const esc = code.slice(code.indexOf("const onKeyDown = (e) =>"), code.indexOf('document.addEventListener("keydown", onKeyDown)'));
    assert.ok(esc.indexOf("active.blur()") < esc.indexOf("const top ="), "a field lets go first");
    assert.match(esc, /const top = hasThird \? entries\.current\[3\] : hasSecond \? entries\.current\[2\] : entries\.current\[1\];/);
  });
});

describe("P-4 Support on the shared panels; Calendar and Hosts and creators gain panel three", () => {
  const panel = read("components/ops/SupportPanel.jsx");
  const work = read("pages/WorkBoardPage.jsx");
  it("the list and a request are Drawers in the stack, no bespoke aside", () => {
    assert.match(panel, /<Drawer open onClose=\{onClose\} title="Support requests" bare>/);
    assert.match(panel, /<Drawer open onClose=\{onClose\} title=\{title\} bare>/);
    assert.doesNotMatch(panel, /fixed inset-y-0 right-0/, "no hand-made side panel");
    assert.match(panel, /text-lg font-semibold text-\[var\(--color-text-primary\)\]/, "the Work panel title");
    assert.match(panel, /h-11 w-11/, "the Work panel close button");
  });
  it("everything the panel did is still there", () => {
    for (const piece of ["<AvailabilitySwitch />", "<ReportedSection />", "<SupportComposer", "<SupportThread", "<CardNotes", "REQUEST_FILTERS.map", "finishClose(true)", "<WebsiteRequestBox"]) {
      assert.ok(panel.includes(piece), piece);
    }
  });
  it("Work: the list is panel one, a request opens next, and links open the panel after", () => {
    assert.match(work, /const FIRST_PANEL_KEYS = \[[^\]]*"support", "request"\]/);
    // [TEST-MOD #4847] M60 (spec 6.4): the row opens through openRequest, which marks it viewed for Previous / Next.
    assert.match(work, /onOpenRequest=\{\(id\) => openRequest\(id\)\}/);
    assert.match(work, /const openRequest = \(id\) => \{ if \(!id\) return; listNav\.viewed\("support", `request:\$\{id\}`\); stack\.openSide\(\{ kind: "request", id \}, \{ fresh: true \}\); \};/);
    assert.match(work, /second=\{stack\.side \? sidePanel\(stack\.side, stack\.closeSide\) : null\}/);
    assert.match(work, /third=\{stack\.third \? sidePanel\(stack\.third, stack\.closeThird\) : null\}/);
    assert.match(work, /p\.set\("side", `request:\$\{oldRequestParam\}`\)/, "an old ?req= address still opens the request");
    assert.match(panel, /<SideLink side=\{\{ kind: "card", id: cardId \}\}/, "Open card opens beside");
    assert.match(panel, /<SideLink key=\{r\.card_id\} side=\{\{ kind: "request", id: r\.card_id \}\}/, "another request opens beside");
  });
  it("Calendar and Hosts and creators pass panel three and route its links", () => {
    assert.match(read("pages/ContentCalendarPage.jsx"), /third=\{third\}/);
  });
});

describe("P-4 a request's links", () => {
  it("host, brand and a linked card open beside; its own card and conversations do not; the brand's other requests are listed", () => {
    const card = { links: [
      { kind: "host", id: A, label: "Harmattan Club", exists: true },
      { kind: "support_conversation", id: B, label: "Conversation 9", exists: true },
      { kind: "work_card", id: D, label: "Fix refunds", exists: true },
      { kind: "card", id: C, label: "This card", exists: true },
      { kind: "host", id: B, label: "Gone", exists: false },
    ] };
    const row = { brand_id: B, brand_name: "Lantern Room" };
    const rows = [{ card_id: C, brand_id: B }, { card_id: D, brand_id: B, title: "Payout late" }, { card_id: A, brand_id: A }];
    const out = requestLinks({ cardId: C, card, row, rows, canBoard: true });
    assert.deepEqual(out.items.map((l) => `${l.prefix}:${l.side.kind}:${l.label}`), ["Host:host:Harmattan Club", "Work card:card:Fix refunds", "Brand:brand:Lantern Room"]);
    assert.deepEqual(out.others.map((r) => r.card_id), [D]);
    const staff = requestLinks({ cardId: C, card, row, rows, canBoard: false });
    assert.deepEqual(staff.items, [], "Support staff without the Work board get no board links");
    assert.deepEqual(staff.others.map((r) => r.card_id), [D], "but other requests still open");
  });
});
