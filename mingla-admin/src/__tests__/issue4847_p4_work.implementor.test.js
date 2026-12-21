// #4847 P4 — Work's views, the workspace panels, the shared filter bar, the
// menu and the badge (SC-2, SC-3, SC-47, SC-48 in code; the browser
// walkthrough proves the same on screen).
// MINGLA-INVARIANT: I-WORK-PANELS-UNLIMITED-IN-URL | issue #4847 | every open panel is kept, in order, in panels=; there is no panel limit.
//
// FAILS-ON-REVERT: on the code before P4 the imports fail (lib/workspacePanels,
// lib/workFilters and lib/nextUp do not exist), the menu still lists Hosts and
// creators, and WORK_VIEWS is Board/Today/This week/This month.
//
// Run: node --test src/__tests__/issue4847_p4_work.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";
import { redirectHash } from "../lib/adminRoutes.js";
import { carryPanels, closePanel, openPanel, panelValue, parsePanels, positionWords, toPanelsFromLegacy, toggleCollapsed, withPanels } from "../lib/workspacePanels.js";
import { filterRows, parseFilters, resultWords, valueCounts, withFilters } from "../lib/workFilters.js";
import { DEFAULT_WORK_VIEW, WORK_TASK_VIEWS, WORK_VIEWS, parseWorkView, rememberWorkView, rememberedWorkView, workFilter } from "../lib/workViews.js";
import { nextUpBadgeCount } from "../lib/nextUp.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const id = (n) => `48470000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("#4847 SC-2 the menu and the old links", () => {
  it("Outreach shows Automations and Flows (S4: Flows replaced Forms, Grading and Booking), not Hosts and creators, Creators, Mingla Locals or Leads", () => {
    const outreach = NAV_GROUPS.find((g) => g.label === "Outreach").items.map((i) => i.id);
    assert.deepEqual(outreach.slice(0, 2), ["automations", "flows"]);
    for (const gone of ["outreach", "program-creators", "program-locals", "inbound"]) assert.equal(NAV_ITEMS.some((i) => i.id === gone), false, gone);
  });
  it("each old link lands on Work › Pipeline with the right tab or filter", () => {
    assert.equal(redirectHash("#/outreach?tab=creators"), "#/work-board?view=pipeline&tab=creators");
    assert.equal(redirectHash("#/outreach"), "#/work-board?view=pipeline&tab=hosts");
    assert.equal(redirectHash("#/program-creators"), "#/work-board?view=pipeline&tab=creators");
    assert.equal(redirectHash("#/program-locals"), "#/work-board?view=pipeline&tab=locals");
    // [TEST-MOD #4847] M60 (D-2): the Leads list is retired; its address opens Flows › Responses.
    assert.equal(redirectHash("#/inbound"), "#/flows?tab=responses");
    const card = id(1);
    assert.equal(parsePanels(redirectHash(`#/hosts?card=${card}`).split("?")[1])[0].id, card, "an old card link opens it as a panel");
  });
});

describe("#4847 SC-3 the Work badge", () => {
  it("is my Next up count due today or overdue, capped at 99", () => {
    assert.equal(nextUpBadgeCount({ count: 4 }), 4);
    assert.equal(nextUpBadgeCount({ count: 250 }), 99);
    assert.equal(nextUpBadgeCount(null), 0);
    assert.equal(nextUpBadgeCount({ count: "x" }), 0);
    assert.match(read("components/layout/Sidebar.jsx"), /item\.id === "work-board" \? nextUp\.count \|\| 0/);
    assert.doesNotMatch(read("components/layout/Sidebar.jsx"), /reviewCount\.cards/);
  });
});

describe("#4847 SC-47 panels: no limit, in the address, kept across views", () => {
  it("six panels stay, in order, and a reload reads the same row", () => {
    let list = [];
    for (let i = 1; i <= 6; i++) list = openPanel(list, { kind: "host", id: id(i) }).panels;
    const search = withPanels("view=pipeline", list);
    assert.equal(parsePanels(search).length, 6);
    assert.deepEqual(parsePanels(search).map((p) => p.id), [1, 2, 3, 4, 5, 6].map(id));
  });
  it("a panel opened from panel n goes straight after it; one already open is not copied", () => {
    let list = [1, 2, 3].map((n) => ({ kind: "host", id: id(n) }));
    const r = openPanel(list, { kind: "card", id: id(9) }, 0);
    assert.equal(r.index, 1);
    assert.deepEqual(r.panels.map((p) => p.id), [id(1), id(9), id(2), id(3)]);
    const again = openPanel(r.panels, { kind: "host", id: id(3) }, 0);
    assert.equal(again.existed, true);
    assert.equal(again.panels.length, 4);
    list = closePanel(again.panels, 1);
    assert.deepEqual(list.map((p) => p.id), [id(1), id(2), id(3)]);
  });
  it("!c marks a collapsed panel; odd values never open anything", () => {
    const list = toggleCollapsed([{ kind: "host", id: id(1) }], 0);
    assert.equal(panelValue(list[0]), `host:${id(1)}!c`);
    assert.equal(parsePanels(withPanels("", list))[0].collapsed, true);
    assert.deepEqual(parsePanels("panels=host:nope,job:" + id(1) + ",inbox:all,inbox:everything"), [{ kind: "inbox", id: "all", collapsed: false }]);
    assert.equal(positionWords(1, 4), "2 of 4");
  });
  it("switching views or pages keeps the panels; old side= and third= links are read once", () => {
    const from = `#/work-board?view=pipeline&${withPanels("", [{ kind: "host", id: id(1) }])}`;
    assert.equal(parsePanels(carryPanels("#/grading", from).split("?")[1]).length, 1);
    assert.equal(parsePanels(carryPanels("#/work-board?view=calls", from).split("?")[1])[0].id, id(1));
    const converted = toPanelsFromLegacy(`side=host:${id(1)}&third=card:${id(2)}`);
    assert.deepEqual(parsePanels(converted).map((p) => p.kind), ["host", "card"]);
    assert.equal(toPanelsFromLegacy(`side=request:${id(1)}`), null, "a Support request stays beside the Support list");
    assert.doesNotMatch(read("lib/panelStack.js"), /export const PANEL_MAX/);
  });
  it("the panels live in the app shell and Messages opens as one", () => {
    assert.match(read("components/layout/AppShell.jsx"), /<WorkspacePanels \/>/);
    assert.match(read("components/messages/MessagesButton.jsx"), /workspace\.open\(\{ kind: "inbox", id: "all" \}\)/);
    assert.match(read("hooks/useHashQuery.js"), /carryPanels\(/);
  });
});

describe("#4847 SC-48 filters combine and the address reproduces the board", () => {
  const rows = [
    { id: "a", grade: "A", owners: [{ email: "ada@x" }], stage: "prospect", source: "booking", country: "NG" },
    { id: "b", grade: "B", owners: [{ email: "bola@x" }], stage: "contacted", source: "ad", country: "NG" },
    { id: "c", grade: "C", owners: [], stage: "contacted", source: "ad", country: "US" },
    { id: "d", grade: null, owners: [{ email: "ada@x" }], stage: "lost", source: "ad", country: "NG" },
    { id: "e", grade: "A", owners: [{ email: "ada@x" }], stage: "prospect", parked_until: "2027-01-01", source: "ad", country: "NG" },
  ];
  it("any value within a filter, every filter together; Parked and Lost hide unless switched on", () => {
    const ids = (f) => filterRows(rows, f, { me: "ada@x" }).map((r) => r.id);
    assert.deepEqual(ids({}), ["a", "b", "c"]);
    assert.deepEqual(ids({ grade: ["A", "B"] }), ["a", "b"]);
    assert.deepEqual(ids({ grade: ["A", "B"], owner: ["me"] }), ["a"]);
    assert.deepEqual(ids({ owner: ["none"] }), ["c"]);
    assert.deepEqual(ids({ parked: true, grade: ["A"] }), ["a", "e"]);
    assert.deepEqual(ids({ lost: true, owner: ["me"] }), ["a", "d"]);
  });
  it("live counts beside each value; x of y; share link round trip", () => {
    const counts = valueCounts(rows, { source: ["ad"] }, "grade", { me: "ada@x" });
    assert.equal(counts.get("B"), 1);
    assert.equal(counts.get("C"), 1);
    assert.equal(counts.get("A"), undefined, "booking and parked cards are not counted");
    const own = valueCounts(rows, { grade: ["B"] }, "grade", { me: "ada@x" });
    assert.equal(own.get("A"), 1, "a filter's own counts ignore that filter, so the other values stay pickable");
    assert.equal(resultWords(9, 14), "9 of 14 cards");
    const f = { grade: ["A", "B"], owner: ["me"], overdue: true, q: "lantern" };
    assert.deepEqual(parseFilters(withFilters("view=pipeline", f)), { ...parseFilters(""), ...f });
  });
});

describe("#4847 S2.1 / S5 Work's views", () => {
  it("Next up, Pipeline, Calls and Tasks; Tasks is the default; old tabs are Tasks' sub-views", () => {
    // [TEST-MOD #4847 B1] Library is the last Work tab (Seth, 12 Dec).
    assert.deepEqual(WORK_VIEWS.map((v) => v.value), ["next_up", "pipeline", "calls", "tasks", "library"]);
    assert.equal(DEFAULT_WORK_VIEW, "tasks");
    assert.deepEqual(WORK_TASK_VIEWS.map((v) => v.label), ["Board", "Standup", "This week", "This month"]);
    assert.deepEqual([parseWorkView("view=week").view, parseWorkView("view=week").sub], ["tasks", "week"]);
    assert.equal(parseWorkView("", "calls").view, "calls");
  });
  it("each person's last view is remembered", () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    assert.equal(rememberedWorkView(storage, "ada@x"), "tasks");
    rememberWorkView(storage, "ada@x", "next_up");
    assert.equal(rememberedWorkView(storage, "ada@x"), "next_up");
    assert.equal(rememberedWorkView(storage, "bola@x"), "tasks");
  });
  it("Type defaults to Ops: engineering cards are hidden until asked for", () => {
    const cards = [{ id: "1", links: [] }, { id: "2", links: [{ kind: "github", id: "x" }] }];
    assert.deepEqual(workFilter(cards, {}).map((c) => c.id), ["1"]);
    assert.deepEqual(workFilter(cards, { type: "engineering" }).map((c) => c.id), ["2"]);
    assert.deepEqual(workFilter(cards, { type: "all" }).map((c) => c.id), ["1", "2"]);
  });
});
