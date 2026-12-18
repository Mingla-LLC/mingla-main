// Issue #4847 S4 — Admin › Flows (the builder, Responses, side panels, redirects, card buttons, Next up).
//
//   F-1  tabs and addresses; the old Forms, Grading and Booking addresses redirect (ids and other values kept)
//   F-2  the calendar invite's links: response=<id> opens the response panel, demos=1 opens Demos to link
//   F-3  who may open which tab (Website, CRM, owners and admins)
//   F-4  the six starts; adding, removing and moving steps keep every step pointing forward
//   F-5  the Route editor: Otherwise last and undeletable, no stage action, dead ends found
//   F-6  the server's checks in words; responses filters; compare; leads waiting goes first
//   F-7  wiring: menu, page map, panel kinds, card actions, History filter, Next up, score locked off, M53 shape
//
// Run: node --test src/__tests__/issue4847_flows_admin.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FLOWS_TABS, FLOW_BUILDER_TABS, FLOW_STARTS, STEP_TYPE_LIST, addAction, addPath, addStep, bookingRedirectHash, compareDefinitions, deadEnds, describeProblems,
  flowsHash, flowsRoute, flowsTabsFor, formsRedirectHash, gradingRedirectHash, madeOfWords, moveStep, movePath, normalizeRoute, outreachUrl, problemWords,
  removePath, removeStep, responseFiltersFromParams, responsesParams, responsesQuery, routePaths, startDefinition, updateStep, withLeadsWaiting, workLinkRedirectHash,
} from "../lib/flowsModel.js";
import { redirectHash } from "../lib/adminRoutes.js";
import { NAV_GROUPS } from "../lib/constants.js";
import { PANEL_NARROW_PX } from "../lib/panelStack.js";
import { WORKSPACE_KINDS, parsePanels } from "../lib/workspacePanels.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const repo = (p) => fs.readFileSync(path.resolve(ROOT, "../..", p), "utf8");
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const owner = { status: "active", role: "owner", areas: ["admin_console", "crm", "website", "beta_leads"] };
const website = { status: "active", role: "website", areas: ["website"] };
const growth = { status: "active", role: "growth", areas: ["crm", "beta_leads"] };
const partner = { status: "active", role: "partner", areas: ["admin_console", "crm", "website", "beta_leads"] };

describe("#4847 S4 Flows: addresses and redirects", () => {
  it("F-1 the tabs, in the order the design gives", () => {
    assert.deepEqual(FLOWS_TABS.map((t) => t.id), ["flows", "responses", "host-types", "question-sets", "calendars", "pages", "results"]);
    assert.deepEqual(FLOW_BUILDER_TABS.map((t) => t.id), ["build", "design", "where", "ads", "preview", "publish", "results", "history"]);
  });
  it("F-1 flowsRoute and flowsHash round-trip and refuse a tab that does not exist", () => {
    assert.deepEqual({ ...flowsRoute(`#/flows/${ID}?tab=design`), params: undefined }, { id: ID, tab: "design", params: undefined });
    assert.equal(flowsRoute(`#/flows/${ID}?tab=responses`).tab, null);
    assert.equal(flowsRoute("#/flows?tab=responses").tab, "responses");
    assert.equal(flowsRoute("#/flows?tab=nope").tab, null);
    assert.equal(flowsRoute("#/forms").id, null);
    assert.equal(flowsHash(ID, "build"), `#/flows/${ID}?tab=build`);
    assert.equal(flowsHash(null, "responses", { status: "unfinished", grade: "" }), "#/flows?tab=responses&status=unfinished");
  });
  it("F-1 #/forms goes to #/flows; a form keeps its id; Submissions and Unfinished become Responses", () => {
    assert.equal(formsRedirectHash("#/forms"), "#/flows");
    assert.equal(formsRedirectHash(`#/forms/${ID}?tab=fields`), `#/flows/${ID}?tab=build`);
    assert.equal(formsRedirectHash(`#/forms/${ID}?tab=ownpage`), `#/flows/${ID}?tab=where`);
    assert.equal(formsRedirectHash(`#/forms/${ID}?tab=publish&x=1`), `#/flows/${ID}?tab=publish&x=1`);
    assert.equal(formsRedirectHash("#/forms?tab=submissions"), "#/flows?tab=responses");
    assert.equal(formsRedirectHash("#/forms?tab=unfinished"), "#/flows?tab=responses&status=unfinished");
  });
  it("F-1 #/grading goes to Host types, Question sets, Results or Responses by its tab; #/booking to Calendars", () => {
    assert.equal(gradingRedirectHash("#/grading?tab=icps"), "#/flows?tab=host-types");
    assert.equal(gradingRedirectHash("#/grading?tab=rubrics&rubric=hosts:events"), "#/flows?tab=question-sets&rubric=hosts%3Aevents");
    assert.equal(gradingRedirectHash("#/grading"), "#/flows?tab=question-sets");
    assert.equal(gradingRedirectHash("#/grading?tab=bank"), "#/flows?tab=question-sets&view=bank");
    assert.equal(gradingRedirectHash("#/grading?tab=outcomes"), "#/flows?tab=results&view=outcomes");
    assert.equal(gradingRedirectHash("#/grading?tab=unfinished"), "#/flows?tab=responses&status=unfinished");
    assert.equal(bookingRedirectHash("#/booking"), "#/flows?tab=calendars");
  });
  it("F-1 the app's redirect function applies all of them", () => {
    assert.equal(redirectHash("#/forms"), "#/flows");
    assert.equal(redirectHash("#/grading?tab=icps"), "#/flows?tab=host-types");
    assert.equal(redirectHash("#/booking"), "#/flows?tab=calendars");
    assert.equal(redirectHash("#/flows?tab=responses"), null);
  });
  it("F-2 the invite's response link opens the response panel beside the pipeline, other values kept", () => {
    const to = workLinkRedirectHash(`#/work-board?view=pipeline&tab=hosts&response=${ID}`);
    assert.equal(to, `#/work-board?view=pipeline&tab=hosts&panels=response%3A${ID}`);
    assert.deepEqual(parsePanels(to.split("?")[1]).map((p) => `${p.kind}:${p.id}`), [`response:${ID}`]);
    assert.equal(redirectHash(`#/work-board?view=pipeline&tab=creators&response=${ID.toUpperCase()}`), `#/work-board?view=pipeline&tab=creators&panels=response%3A${ID}`);
    const other = workLinkRedirectHash(`#/work-board?view=pipeline&tab=hosts&panels=host%3A${ID}&response=${ID}`);
    assert.ok(other.includes(`panels=host%3A${ID}%2Cresponse%3A${ID}`), other);
  });
  it("F-2 demos=1 opens Demos to link; a bad id and other addresses are left alone", () => {
    assert.equal(workLinkRedirectHash("#/work-board?view=pipeline&tab=hosts&demos=1"), "#/work-board?view=pipeline&tab=hosts&filter=needs_linking");
    assert.equal(workLinkRedirectHash("#/work-board?view=pipeline&tab=hosts&response=not-a-uuid"), null);
    assert.equal(workLinkRedirectHash("#/work-board?view=pipeline&tab=hosts"), null);
    assert.equal(workLinkRedirectHash(`#/forms?response=${ID}`), null);
  });
});

describe("#4847 S4 Flows: who may open what", () => {
  it("F-3 the Website editor opens All flows, Responses and Pages, not question sets, host types or calendars", () => {
    assert.deepEqual(flowsTabsFor(website).map((t) => t.id), ["flows", "responses", "pages", "results"]);
  });
  it("F-3 a CRM person opens question sets and host types, not calendars", () => {
    const ids = flowsTabsFor(growth).map((t) => t.id);
    assert.ok(ids.includes("host-types") && ids.includes("question-sets") && ids.includes("responses"));
    assert.ok(!ids.includes("calendars"));
  });
  it("F-3 owners see every tab; a partner is not an owner or admin, so no Calendars; nobody signed out sees any", () => {
    assert.equal(flowsTabsFor(owner).length, 7);
    assert.ok(!flowsTabsFor(partner).some((t) => t.id === "calendars"));
    assert.deepEqual(flowsTabsFor(null), []);
    assert.deepEqual(flowsTabsFor({ ...owner, status: "suspended" }), []);
  });
});

describe("#4847 S4 Flows: starts and steps", () => {
  it("F-4 six starts; each makes a flow the server's shape accepts (flow/1, ids unique, steps forward)", () => {
    assert.equal(FLOW_STARTS.length, 6);
    for (const s of FLOW_STARTS) {
      const d = startDefinition(s.id, { audience: "host", adGoal: "leads" });
      assert.equal(d.schema, "flow/1");
      assert.equal(new Set(d.steps.map((x) => x.id)).size, d.steps.length);
      assert.ok(d.steps.length >= 1);
      assert.deepEqual(d.steps.map((x) => x.type), s.steps);
      d.steps.forEach((st, i) => { if (st.next) assert.ok(d.steps.findIndex((x) => x.id === st.next) > i, `${s.id} ${st.id}`); });
      assert.equal(d.tracking.ad_goal, "leads");
    }
  });
  it("F-4 adding a step puts it after the open one and keeps every Next pointing forward", () => {
    let d = startDefinition("lead_form");
    const r = addStep(d, "questions", d.steps[0].id);
    assert.deepEqual(r.draft.steps.map((s) => s.type), ["details", "questions", "page"]);
    assert.equal(r.draft.steps[0].next, r.id);
    assert.equal(r.draft.steps[2].next, undefined);
    assert.throws(() => addStep(d, "nonsense"), /unknown step type/);
  });
  it("F-4 removing keeps at least one step, drops links to it and re-chains", () => {
    const d = startDefinition("qualify_route");
    const removed = removeStep(d, "questions");
    assert.ok(!removed.steps.some((s) => s.id === "questions"));
    assert.equal(removed.steps[0].next, removed.steps[1].id);
    const one = startDefinition("blank");
    assert.equal(removeStep(one, one.steps[0].id).steps.length, 1);
  });
  it("F-4 moving a step re-chains; the ends do not move off the list", () => {
    const d = startDefinition("lead_form");
    const moved = moveStep(d, d.steps[0].id, 1);
    assert.deepEqual(moved.steps.map((s) => s.type), ["page", "details"]);
    assert.equal(moved.steps[0].next, moved.steps[1].id);
    assert.equal(moveStep(d, d.steps[0].id, -1), d);
  });
  it("F-4 a step's type and id never change through updateStep; the flow caps at 40 steps", () => {
    const d = startDefinition("lead_form");
    const u = updateStep(d, d.steps[0].id, { type: "page", id: "x", contact_first: false });
    assert.equal(u.steps[0].type, "details");
    assert.equal(u.steps[0].id, d.steps[0].id);
    assert.equal(u.steps[0].contact_first, false);
    let big = d;
    for (let i = 0; i < 60; i += 1) big = addStep(big, "page").draft;
    assert.equal(big.steps.length, 40);
    assert.ok(STEP_TYPE_LIST.length === 6);
  });
  it("F-4 ids stay unique when the same type is added twice", () => {
    let d = startDefinition("blank");
    d = addStep(d, "page").draft; d = addStep(d, "page").draft;
    assert.equal(new Set(d.steps.map((s) => s.id)).size, 3);
  });
  it("F-4 made-of words", () => {
    assert.equal(madeOfWords(["details", "route", "booking"]), "About you → Route → Booking");
    assert.equal(madeOfWords(null), "Not a flow yet");
  });
});

describe("#4847 S4 Flows: the Route editor", () => {
  const route = () => startDefinition("qualify_route").steps.find((s) => s.type === "route");
  it("F-5 a new Route has only Otherwise; a new path goes before it; Otherwise stays last", () => {
    let r = route();
    assert.equal(routePaths(r).length, 1);
    assert.equal(routePaths(r)[0].otherwise, true);
    r = addPath(addPath(r));
    const paths = routePaths(r);
    assert.equal(paths.length, 3);
    assert.equal(paths[2].otherwise, true);
    assert.equal(paths.filter((p) => p.otherwise).length, 1);
  });
  it("F-5 Otherwise cannot be deleted; another path can", () => {
    let r = addPath(route());
    const other = routePaths(r).find((p) => p.otherwise);
    assert.equal(removePath(r, other.id), r);
    const first = routePaths(r)[0];
    assert.equal(routePaths(removePath(r, first.id)).length, 1);
  });
  it("F-5 moving a path never moves Otherwise out of last place", () => {
    let r = addPath(addPath(route()));
    const [a, b] = routePaths(r);
    r = movePath(r, a.id, 1);
    assert.deepEqual(routePaths(r).map((p) => p.id).slice(0, 2), [b.id, a.id]);
    assert.equal(routePaths(r)[2].otherwise, true);
    assert.equal(movePath(r, a.id, 1).paths[2].otherwise, true);
    const broken = normalizeRoute({ ...r, paths: [routePaths(r)[2], ...routePaths(r).slice(0, 2)] });
    assert.equal(broken.paths[2].otherwise, true);
  });
  it("F-5 a path can start an automation, give an owner or send an ad event; it cannot set a stage", () => {
    let r = addPath(route());
    const id = routePaths(r)[0].id;
    r = addAction(r, id, "start_automation");
    r = addAction(r, id, "start_automation");
    assert.deepEqual(routePaths(r)[0].actions, [{ kind: "start_automation" }]);
    assert.equal(addAction(r, id, "set_stage"), r);
    assert.equal(addAction(r, id, "move_stage"), r);
  });
  it("F-5 dead ends are found: a path with nowhere to go, and a last step that is not an ending", () => {
    const d0 = startDefinition("qualify_route");
    const d = updateStep(d0, "route", { paths: d0.steps.find((s) => s.type === "route").paths.map((p) => ({ ...p, next: null })) });
    const dead = deadEnds(d);
    assert.ok(dead.some((x) => x.step === "route" && x.path === "path_otherwise"));
    const wired = updateStep(d, "route", { paths: d.steps.find((s) => s.type === "route").paths.map((p) => ({ ...p, next: "page" })) });
    assert.deepEqual(deadEnds(wired), []);
    const open = { steps: [{ id: "q", type: "questions" }] };
    assert.equal(deadEnds(open).length, 1);
  });
});

describe("#4847 S4 Flows: server checks in words, Responses, History, Next up", () => {
  it("F-6 every code the server can raise has words, and unknown ones still say something", () => {
    const src = repo("supabase/migrations/20290218104847_issue_4847_m51_flows_foundation.sql") + repo("supabase/migrations/20290219104847_issue_4847_m52_flows_server_rules.sql");
    const codes = [...new Set([...src.matchAll(/'code', '([a-z_]+)'/g)].map((m) => m[1]))].filter((c) => c !== "bad_");
    for (const c of codes) assert.notEqual(problemWords(c), problemWords("zzz"), `no words for ${c}`);
    assert.equal(problemWords("zzz"), "Something in this flow is not valid yet.");
    const d = describeProblems([{ path: "steps.1.next", code: "bad_next" }, { path: "steps", code: "no_ending" }], { steps: [{ id: "a", type: "details" }, { id: "b", type: "questions" }] });
    assert.equal(d[0].stepId, "b");
    assert.equal(d[0].stepLabel, "Questions");
    assert.equal(d[1].stepId, null);
    assert.deepEqual(describeProblems(null, {}), []);
  });
  it("F-6 Responses filters: status, flow, grade, entry point and dates; bad values fall back", () => {
    const f = responseFiltersFromParams("status=no_card&flow=abc&grade=A&entry=ad&from=2026-12-01");
    assert.deepEqual(responsesQuery(f), { status: "no_card", form_id: "abc", grade: "A", entry_point: "ad", from: "2026-12-01" });
    assert.deepEqual(responsesQuery(responseFiltersFromParams("status=zzz&grade=Q")), {});
    assert.deepEqual(responsesParams(f), { status: "no_card", flow: "abc", grade: "A", entry: "ad", from: "2026-12-01" });
  });
  it("F-6 compare says what changed between a version and the draft", () => {
    const a = startDefinition("lead_form");
    const b = addStep(a, "questions", "about_you").draft;
    assert.ok(compareDefinitions(a, b).some((l) => l.startsWith("Added Questions")));
    assert.deepEqual(compareDefinitions(a, a), []);
  });
  it("F-6 Leads waiting is pinned first and sorted by due, no due last", () => {
    const boxes = [{ key: "overdue", items: [] }];
    const out = withLeadsWaiting(boxes, [{ due: "2026-12-20T10:00:00Z" }, { due: null }, { due: "2026-12-18T10:00:00Z" }]);
    assert.equal(out[0].key, "leads_waiting");
    assert.deepEqual(out[0].items.map((i) => i.due), ["2026-12-18T10:00:00Z", "2026-12-20T10:00:00Z", null]);
    assert.equal(out[1].key, "overdue");
    assert.equal(withLeadsWaiting(boxes, []), boxes);
  });
  it("F-6 an outreach link carries the token and nothing about the person", () => {
    assert.equal(outreachUrl("hosts-qualify", "tok-1_x"), "https://usemingla.com/apply/hosts-qualify?t=tok-1_x");
  });
});

describe("#4847 S4 Flows: wiring", () => {
  it("F-7 the menu has Flows and no Forms, Grading or Booking", () => {
    const ids = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));
    assert.ok(ids.includes("flows"));
    for (const gone of ["forms", "grading", "booking"]) assert.ok(!ids.includes(gone), gone);
  });
  it("F-7 the app routes Flows, and the three old pages are not routed (they redirect)", () => {
    const app = read("App.jsx");
    assert.match(app, /flows: FlowsPage/);
    assert.doesNotMatch(app, /grading: GradingPage|booking: BookingSettingsPage|forms: FormsPage/);
  });
  it("F-7 the five Flows panel kinds and the call-grading panel are workspace kinds and SidePanel draws them", () => {
    for (const k of ["flowpanel", "qset", "response", "flowauto", "callgrade"]) assert.ok(WORKSPACE_KINDS.includes(k), k);
    assert.deepEqual(parsePanels("panels=flowpanel%3Ahost-types,flowpanel%3Abogus").map((p) => p.id), ["host-types"]);
    const side = read("components/panels/SidePanel.jsx");
    for (const k of ["flowpanel", "qset", "response", "flowauto", "callgrade"]) assert.match(side, new RegExp(`case "${k}"`));
    assert.ok(PANEL_NARROW_PX > 0);
  });
  it("F-7 the card's menu has Send a flow, Grade on a call and Book it for them (live since S4b)", () => {
    const rp = read("components/crm/RecordPanel.jsx");
    assert.match(rp, /Send a flow…/);
    assert.match(rp, /onOpenSide\("callgrade", record\.id\)/);
    // #4847 S4b: Book it for them is live (issue4847_flows_s4b.implementor.test.js B-2 checks the dialog).
    assert.match(rp, /setBookFor\(true\); \}\}>Book it for them…/);
    assert.match(read("services/crmService.js"), /saveAnswers\(recordId, pipeline, answers, source = "panel"\)/);
    assert.match(read("components/flows/CallGradePanel.jsx"), /, "call"\)/);
  });
  it("F-7 History has a Flows filter and Next up pins Leads waiting", () => {
    assert.match(read("components/work/HostOverview.jsx"), /\["flows", "Flows"\]/);
    const nu = read("components/work/NextUp.jsx");
    assert.match(nu, /leadsWaiting\(/);
    assert.match(nu, /data-leads-waiting/);
  });
  it("F-7 the score is never shown: Questions locks Show score off and has no control that turns it on", () => {
    const q = read("components/flows/StepEditors.jsx");
    assert.match(q, /Show the score to the visitor/);
    assert.match(q, /Locked off/);
    assert.doesNotMatch(q, /show_score: true|onPatch\(\{ show_score/);
  });
  it("F-7 Ads and tracking switches nothing on (no write call in it)", () => {
    const tabs = read("components/flows/FlowTabs.jsx");
    const ads = tabs.slice(tabs.indexOf("export function AdsTab"), tabs.indexOf("// ── Preview"));
    assert.ok(ads.length > 200, "AdsTab window collapsed - boundary comment gone");
    assert.doesNotMatch(ads, /createGoogleConversion|Toggle|onChange|saveFlow|publish/);
  });
  it("F-7 M53 is read-only flows_* functions behind a gate, and adds no crm_ function or table", () => {
    const sql = repo("supabase/migrations/20290220104847_issue_4847_m53_flows_admin_reads.sql").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const fns = [...sql.matchAll(/CREATE FUNCTION public\.([a-z_0-9]+)/g)].map((m) => m[1]);
    assert.ok(fns.length >= 8);
    for (const f of fns) assert.match(f, /^flows_/);
    assert.doesNotMatch(sql, /CREATE TABLE|ALTER TABLE|INSERT INTO public|UPDATE public|DELETE FROM public|DROP /);
    assert.match(sql, /FROM PUBLIC, anon/);
    assert.equal((sql.match(/flows_read_gate\(\)/g) || []).length >= 6, true);
  });
});
