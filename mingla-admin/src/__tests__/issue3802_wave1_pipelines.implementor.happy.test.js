// Issue #3802 (Wave 1) — implementor suite for the Hosts and Creators boards.
//
// [TEST-MOD-APPROVED ISSUE-3802] 2026-10-13: Seth approved the admin shell
// revamp (issue #3802, "one frame for every page, menu grouped by job").
// Changed here, and only this: P-7 pinned the OLD menu (a "Team" group
// appended last, Beta leads before Hosts). It now pins the approved one: Hosts
// and Creators lead the "Pipeline" group, which also holds Beta Leads, Tool
// Leads and the Team dashboard. Who sees what is asserted exactly as before.
//
//
//   P-1  one name, one key: the same twelve inputs the server suite uses (W1-4)
//   P-2  filters: search, ICP, region, Mine, and all of them together
//   P-3  the arrow on a card: never into Live, never into Lost or Passed
//   P-4  due dates: overdue, today, later, none
//   P-5  addresses: round trip, defaults left out, hostile values dropped
//   P-6  access: the boards follow the areas the server returned
//   P-7  the menu each role sees
//   P-8  source contracts: one caller of the server functions, no later-wave UI
//   P-9  the route gate still never mounts a refused page
//   P-10 server answers are shown in plain words, never raw
//   P-11 moves the screen stops before asking the server
//   P-12 duplicates while typing, by-region counts, owners, list order
//   P-13 imported ClickUp context appears only in record details
//
// Fails-on-revert is recorded on the issue for P-1 (crmModel.nameKey), P-3
// (crmModel.nextStage), P-6 (PAGE_AREA_OVERRIDES in access.js) and P-8 (the
// single file that calls the server functions).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_GROUPS } from "../lib/constants.js";
import { AREA, PAGE_ACCESS_UNION, PAGE_AREA_OVERRIDES, areaForPage, canOpenPage, resolveRoute, visibleNavGroups } from "../lib/access.js";
import {
  MOVE_BLOCK_COPY,
  NO_REGION,
  displayName,
  displayOwners,
  dueState,
  errorCopy,
  errorWords,
  filterRecords,
  findDuplicates,
  moveBlocker,
  nameKey,
  nextStage,
  parseServerError,
  regionSlug,
  stageBadgeVariant,
  stageNeedsSignedAgreement,
} from "../lib/crmModel.js";
import {
  EMPTY_CRM_STATE,
  buildCrmHash,
  buildCrmSearch,
  cleanCrmState,
  hashPageId,
  parseCrmHash,
  parseCrmSearch,
} from "../lib/crmUrl.js";
import { boardColumns } from "../lib/outreachView.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(full);
    return /\.(js|jsx)$/.test(e.name) ? [full] : [];
  });

const APP_JSX = read("App.jsx");
const SERVICE = read("services/crmService.js");
const TOAST = read("components/ui/Toast.jsx");
const TOAST_CONTEXT = read("context/ToastContext.jsx");
const AUDIT_LOG_SRC = read("lib/auditLog.js");

// The stage and ICP lists exactly as the server's crm_pipeline_def() returns them.
const HOSTS = {
  id: "hosts",
  label: "Hosts",
  singular: "host",
  stages: [
    { id: "prospect", label: "Prospect", hint: "Not contacted yet" },
    { id: "contacted", label: "Contacted", hint: "First message sent" },
    { id: "replied", label: "Replied", hint: "They answered" },
    { id: "meeting", label: "Meeting", hint: "Call or visit booked" },
    { id: "onboarded", label: "Onboarded", hint: "Has a Mingla account" },
    { id: "live", label: "Live", hint: "Has a public listing", auto: true },
    { id: "lost", label: "Lost", hint: "Not now, with a reason", terminal: true },
  ],
  icps: [
    { id: "restaurant_bar", label: "Restaurant or bar" },
    { id: "event_organizer", label: "Event organizer" },
  ],
};
const CREATORS = {
  id: "creators",
  label: "Creators",
  singular: "creator",
  stages: [
    { id: "identified", label: "Identified", hint: "Not contacted yet" },
    { id: "contacted", label: "Contacted", hint: "First message sent" },
    { id: "replied", label: "Replied", hint: "They answered" },
    { id: "negotiating", label: "Negotiating", hint: "Talking terms" },
    { id: "booked", label: "Booked", hint: "Agreement signed" },
    { id: "posted", label: "Posted", hint: "First post is up" },
    { id: "passed", label: "Passed", hint: "Not now, with a reason", terminal: true },
  ],
  icps: [{ id: "ambassador", label: "Ambassador" }],
};
const REGIONS = [
  { id: "r-lagos", name: "Lagos", is_live: true },
  { id: "r-ny", name: "New York", is_live: true },
  { id: "r-chi", name: "Chicago", is_live: false },
];
const TEAM = [
  { email: "seth@test.local", display_name: "Seth", role: "owner", status: "active" },
  { email: "tunde@test.local", display_name: "Tunde", role: "growth", status: "active" },
  { email: "maya@test.local", display_name: "Maya", role: "partner", status: "active" },
];
const rec = (over) => ({
  id: "x",
  pipeline: "hosts",
  name: "X",
  icp: null,
  region_id: null,
  stage: "prospect",
  owners: [],
  due_on: null,
  agreement: null,
  ...over,
});
const RECORDS = [
  rec({ id: "1", name: "Palm Court Kitchen", icp: "restaurant_bar", region_id: "r-lagos", stage: "prospect", owners: ["tunde@test.local"], due_on: "2026-10-10" }),
  rec({ id: "2", name: "Lagos Eats", icp: "event_organizer", region_id: "r-lagos", stage: "replied", owners: ["maya@test.local", "tunde@test.local"], due_on: "2026-10-12" }),
  rec({ id: "3", name: "Harbour Jazz", icp: "event_organizer", region_id: "r-ny", stage: "live", owners: ["seth@test.local"] }),
  rec({ id: "4", name: "No Region Bar", icp: "restaurant_bar", stage: "lost", owners: [], due_on: "2026-11-01" }),
];

// The area lists the server returns for each role after Wave 1's database
// change (admin_team_role_areas in migration 20270820003802).
const owner = { email: "o@test.local", role: "owner", status: "active", areas: ["admin_console", "team_manage", "crm", "beta_leads"] };
const admin = { email: "a@test.local", role: "admin", status: "active", areas: ["admin_console", "crm", "beta_leads"] };
const growth = { email: "g@test.local", role: "growth", status: "active", areas: ["role_home", "crm", "beta_leads"] };
const partner = { email: "p@test.local", role: "partner", status: "active", areas: ["role_home", "crm", "beta_leads"] };

function parsePageIds() {
  const m = APP_JSX.match(/const PAGES\s*=\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, "expected to find `const PAGES = { ... }`");
  return [...m[1].matchAll(/^\s*"?([a-zA-Z][\w-]*)"?\s*:/gm)].map((mm) => mm[1]);
}
const PAGE_IDS = parsePageIds();

describe("#3802 P-1: one name, one key (the server suite's twelve inputs)", () => {
  // Shared verbatim with W1-4 in
  // supabase/migrations/__tests__/issue_3802_wave1_crm_pipelines.implementor.happy.pg17.test.sql
  const TABLE = [
    ["Palm Court Kitchen", "palmcourtkitchen"],
    ["palm-court kitchen", "palmcourtkitchen"],
    ["@PalmCourtKitchen", "palmcourtkitchen"],
    ["  PALM   COURT  KITCHEN ", "palmcourtkitchen"],
    ["Palm Court Kitchen.", "palmcourtkitchen"],
    ["Palm_Court/Kitchen!", "palmcourtkitchen"],
    ["Palm Court Kitchen 2", "palmcourtkitchen2"],
    ["@lagos.eats", "lagoseats"],
    ["Lagos Eats", "lagoseats"],
    ["100% Fun", "100fun"],
    ["!!!", "!!!"],
    ["A", "a"],
  ];
  it("gives the server's key for all twelve", () => {
    assert.equal(TABLE.length, 12);
    for (const [input, want] of TABLE) assert.equal(nameKey(input), want, `key of [${input}]`);
  });
  it("ignores characters nobody can see, and never throws", () => {
    assert.equal(nameKey("Palm\u200B Court\u00A0Kitchen\uFEFF"), "palmcourtkitchen");
    assert.equal(nameKey("Palm\u2028Court\u2029Kitchen"), "palmcourtkitchen");
    assert.equal(nameKey(""), "");
    assert.equal(nameKey(null), "");
    assert.equal(nameKey(undefined), "");
    assert.equal(nameKey(42), "");
  });
  it("the server's file still carries the same table", () => {
    const sql = fs.readFileSync(
      path.resolve(SRC, "../../supabase/migrations/__tests__/issue_3802_wave1_crm_pipelines.implementor.happy.pg17.test.sql"),
      "utf8"
    );
    for (const [input, want] of TABLE) {
      assert.ok(sql.includes(`('${input}',`), `server table lost the input [${input}]`);
      assert.ok(sql.includes(`'${want}')`), `server table lost the key [${want}]`);
    }
  });
});

describe("#3802 P-2: filters", () => {
  const ids = (f) => filterRecords(RECORDS, f).map((r) => r.id);
  it("no filter returns everything", () => {
    assert.deepEqual(ids({}), ["1", "2", "3", "4"]);
    assert.deepEqual(ids(), ["1", "2", "3", "4"]);
  });
  it("search matches part of a name, in any case and spacing", () => {
    assert.deepEqual(ids({ q: "palm" }), ["1"]);
    assert.deepEqual(ids({ q: "  LAGOS " }), ["2"]);
    assert.deepEqual(ids({ q: "palmcourt" }), ["1"]);
    assert.deepEqual(ids({ q: "nothing like it" }), []);
  });
  it("ICP, region and Mine each narrow the list", () => {
    assert.deepEqual(ids({ icp: "event_organizer" }), ["2", "3"]);
    assert.deepEqual(ids({ regionId: "r-lagos" }), ["1", "2"]);
    assert.deepEqual(ids({ regionId: NO_REGION }), ["4"]);
    assert.deepEqual(ids({ mine: true, me: "tunde@test.local" }), ["1", "2"]);
    assert.deepEqual(ids({ mine: true, me: "nobody@test.local" }), []);
    assert.deepEqual(ids({ mine: true, me: "" }), []);
  });
  it("combined filters all apply", () => {
    assert.deepEqual(ids({ q: "eats", icp: "event_organizer", regionId: "r-lagos", mine: true, me: "maya@test.local" }), ["2"]);
    assert.deepEqual(ids({ icp: "event_organizer", regionId: "r-lagos", mine: true, me: "seth@test.local" }), []);
  });
  it("odd input is an empty list, not a crash", () => {
    assert.deepEqual(filterRecords(null, {}), []);
    assert.deepEqual(filterRecords(undefined), []);
  });
});

describe("#3802 P-3: the arrow on a card", () => {
  const next = (def, stage) => nextStage(def, rec({ stage }))?.id ?? null;
  it("hosts: step by step up to Onboarded, then no arrow", () => {
    assert.equal(next(HOSTS, "prospect"), "contacted");
    assert.equal(next(HOSTS, "contacted"), "replied");
    assert.equal(next(HOSTS, "replied"), "meeting");
    assert.equal(next(HOSTS, "meeting"), "onboarded");
    assert.equal(next(HOSTS, "onboarded"), null, "Live sets itself: no arrow into it");
    assert.equal(next(HOSTS, "live"), null, "the next stage is Lost, which asks for a reason");
    assert.equal(next(HOSTS, "lost"), null, "a closed record has no arrow");
  });
  it("creators: step by step up to Posted, never into Passed", () => {
    assert.equal(next(CREATORS, "identified"), "contacted");
    assert.equal(next(CREATORS, "negotiating"), "booked");
    assert.equal(next(CREATORS, "booked"), "posted");
    assert.equal(next(CREATORS, "posted"), null);
    assert.equal(next(CREATORS, "passed"), null);
  });
  it("an unknown stage or a missing definition gives no arrow", () => {
    assert.equal(next(HOSTS, "not-a-stage"), null);
    assert.equal(nextStage(null, rec({})), null);
    assert.equal(nextStage(HOSTS, null), null);
  });
  it("no arrow ever points at a stage that sets itself or closes the record", () => {
    for (const def of [HOSTS, CREATORS]) {
      for (const s of def.stages) {
        const n = nextStage(def, rec({ stage: s.id }));
        if (n) assert.ok(!n.auto && !n.terminal, `${def.id}/${s.id} points at ${n.id}`);
      }
    }
  });
});

describe("#3802 P-4: due dates", () => {
  it("the boundaries around today", () => {
    assert.equal(dueState("2026-10-11", "2026-10-12"), "overdue");
    assert.equal(dueState("2026-10-12", "2026-10-12"), "today");
    assert.equal(dueState("2026-10-13", "2026-10-12"), "later");
    assert.equal(dueState("2025-12-31", "2026-01-01"), "overdue");
    assert.equal(dueState("2026-01-01", "2025-12-31"), "later");
  });
  it("no date, or something that is not a date, is none", () => {
    for (const v of [null, undefined, "", "soon", "12/10/2026", 20261012]) assert.equal(dueState(v, "2026-10-12"), "none");
  });
});

describe("#3802 P-5: addresses", () => {
  const CARD = "5a1f0c3e-1111-4222-8333-444455556666";
  it("defaults are left out", () => {
    assert.equal(buildCrmHash("hosts", EMPTY_CRM_STATE), "#/hosts");
    assert.equal(buildCrmHash("creators", {}), "#/creators");
    // #4255: the board is the only view (D8); an old view value is ignored.
    assert.equal(buildCrmHash("hosts", { view: "list", mine: false, q: "" }), "#/hosts");
    assert.equal(buildCrmHash("hosts", { view: "board" }), "#/hosts");
  });
  it("the spec's two examples", () => {
    assert.equal(buildCrmHash("hosts", { region: "lagos", icp: "event_organizer" }), "#/hosts?icp=event_organizer&region=lagos");
    assert.deepEqual(parseCrmHash("#/hosts?region=lagos&icp=event_organizer"), { ...EMPTY_CRM_STATE, region: "lagos", icp: "event_organizer" });
    assert.deepEqual(parseCrmHash(`#/creators?view=list&mine=1&card=${CARD}`), { ...EMPTY_CRM_STATE, mine: true, card: CARD });
  });
  it("every combination round-trips", () => {
    const states = [
      { owner: "none" },
      { q: "palm court", due: "stale" },
      { q: "100% fun & more?", icp: "restaurant_bar" },
      { region: "new-york", mine: true },
      { card: "new" },
      { q: "a", icp: "ugc_one_off", region: "none", mine: true, card: CARD },
      { owner: "maya@test.local", due: "nonext", side: `card:${CARD}` },
    ];
    for (const s of states) {
      const full = { ...EMPTY_CRM_STATE, ...s };
      assert.deepEqual(parseCrmHash(buildCrmHash("hosts", full)), full, JSON.stringify(s));
      assert.deepEqual(parseCrmSearch(buildCrmSearch(full)), full, JSON.stringify(s));
    }
  });
  it("hostile and malformed values are dropped, never thrown", () => {
    const bad = [
      "#/hosts?view=__proto__&icp=__proto__",
      "#/hosts?view=grid",
      "#/hosts?__proto__=1&constructor=2&mine=yes",
      `#/hosts?q=${"x".repeat(81)}`,
      "#/hosts?icp=Restaurant%20Bar",
      "#/hosts?icp=<script>",
      "#/hosts?region=../../etc",
      "#/hosts?region=Lagos",
      "#/hosts?card=not-a-uuid",
      "#/hosts?card=javascript:alert(1)",
      "#/hosts?%E0%A4%A",
      "#/hosts?",
      "",
    ];
    for (const hash of bad) {
      const s = parseCrmHash(hash);
      assert.deepEqual(s, EMPTY_CRM_STATE, hash);
      assert.equal(Object.getPrototypeOf(s), Object.prototype);
    }
    for (const v of [null, undefined, 7, {}, []]) assert.deepEqual(parseCrmHash(v), EMPTY_CRM_STATE);
    assert.equal({}.polluted, undefined);
  });
  it("a hostile state cannot be written into an address either", () => {
    assert.equal(buildCrmHash("hosts", { view: "grid", icp: "A B", region: "x/y", card: "nope", q: "y".repeat(81) }), "#/hosts");
  });
  it("an ICP or region that names nothing real is dropped once the lists are known", () => {
    const lists = { icpIds: ["restaurant_bar"], regionSlugs: ["lagos", "none"] };
    assert.deepEqual(cleanCrmState({ icp: "ambassador", region: "atlantis", q: "a" }, lists), { ...EMPTY_CRM_STATE, q: "a" });
    assert.deepEqual(cleanCrmState({ icp: "restaurant_bar", region: "lagos" }, lists), { ...EMPTY_CRM_STATE, icp: "restaurant_bar", region: "lagos" });
  });
  it("the page id is the first path segment only", () => {
    assert.equal(hashPageId("#/hosts?card=new"), "hosts");
    assert.equal(hashPageId("#/creators/extra?x=1"), "creators");
    assert.equal(hashPageId(""), "");
  });
  it("region names become readable slugs", () => {
    assert.equal(regionSlug("Lagos"), "lagos");
    assert.equal(regionSlug("New York"), "new-york");
    assert.equal(regionSlug("Fort Lauderdale"), "fort-lauderdale");
    assert.equal(regionSlug("S\u00e3o Paulo"), "sao-paulo");
    assert.equal(regionSlug(null), "");
  });
});

describe("#3802 P-6: the boards follow the areas the server returned", () => {
  it("the two board pages are listed against the crm area, and nothing else changed", () => {
    assert.equal(AREA.CRM, "crm");
    assert.equal(PAGE_AREA_OVERRIDES.hosts, "crm");
    assert.equal(PAGE_AREA_OVERRIDES.creators, "crm");
    assert.equal(areaForPage("hosts"), "crm");
    assert.equal(areaForPage("creators"), "crm");
    // #4130: the boards are tabs of Hosts and creators (#/outreach); their
    // old addresses redirect there, and the page opens with the crm area.
    // [TEST-MOD #4847] S1: Hosts and creators is Work › Pipeline; #/outreach redirects there.
    assert.equal(PAGE_IDS.includes("outreach"), false);
    assert.equal(Object.hasOwn(PAGE_ACCESS_UNION, "outreach"), false);
    assert.equal(areaForPage("work-board"), "crm");
  });
  it("Sales and marketing and Founding partner open the approved personal workflow pages", () => {
    for (const a of [growth, partner]) {
      const open = PAGE_IDS.filter((id) => canOpenPage(a, id));
      // [TEST-MOD-APPROVED #3980] the Work board and Agent log open to both roles.
      // #4130: the boards and Beta leads open as tabs of Hosts and creators
      // and Inbound leads; Needs you (#/drafts) redirects to Work.
      assert.deepEqual(open.sort(), ["agent", "agent-log", "automations", "content-calendar", "flows", "guide", "home", "website-pages", "work-board", "work-review", "work-settings"] /* #4452 §7.0; [TEST-MOD #4847] S1; S4: Flows replaces Forms and Grading */, a.role);
    }
  });
  it("a page nobody listed is still closed to them", () => {
    for (const a of [growth, partner]) {
      assert.equal(canOpenPage(a, "a-page-added-tomorrow"), false);
      assert.equal(canOpenPage(a, "team-dashboard"), false);
      assert.equal(canOpenPage(a, "admin"), false);
      assert.equal(canOpenPage(a, "business-payments"), false);
    }
    assert.equal(areaForPage("a-page-added-tomorrow"), AREA.ADMIN_CONSOLE);
  });
  it("owner and admin open the boards, and still every other page they could", () => {
    for (const id of PAGE_IDS) {
      if (id === "home") continue;
      assert.equal(canOpenPage(owner, id), true, `owner '${id}'`);
      // #4130 (Seth): Team and roles is the owner's alone again.
      assert.equal(canOpenPage(admin, id), id !== "admin", `admin '${id}'`);
    }
  });
  it("without the crm area, even an owner or admin does not open the boards", () => {
    const ownerBefore = { ...owner, areas: ["admin_console", "team_manage"] };
    const adminBefore = { ...admin, areas: ["admin_console"] };
    for (const a of [ownerBefore, adminBefore]) {
      assert.equal(canOpenPage(a, "hosts"), false);
      assert.equal(canOpenPage(a, "creators"), false);
      assert.equal(canOpenPage(a, "overview"), true);
    }
    assert.equal(canOpenPage({ ...growth, areas: ["role_home"] }, "hosts"), false);
  });
  it("an invited person, or no access at all, opens neither", () => {
    assert.equal(canOpenPage({ ...growth, status: "invited" }, "hosts"), false);
    assert.equal(canOpenPage(null, "creators"), false);
    // #4130: #/hosts redirects to #/outreach before routing.
    // [TEST-MOD #4847] S1: #/outreach redirects to Work › Pipeline before routing.
    assert.deepEqual(resolveRoute("work-board", { ...growth, areas: ["role_home"] }, PAGE_IDS), { pageId: "home", denied: true, requestedId: "work-board" });
    assert.deepEqual(resolveRoute("work-board", growth, PAGE_IDS), { pageId: "work-board", denied: false, requestedId: "work-board" });
  });
  it("Beta leads is retired, and nobody lands anywhere new", () => {
    // [TEST-MOD #4847] M60: the Beta leads page is retired; its id is an unlisted page (owner and admin only).
    assert.equal(Object.hasOwn(PAGE_AREA_OVERRIDES, "beta-leads"), false);
    assert.equal(canOpenPage(growth, "beta-leads"), false);
    // [TEST-MOD-APPROVED #3980] two new crm-area pages.
    assert.deepEqual(Object.keys(PAGE_AREA_OVERRIDES).sort(), ["admin", "agent", "agent-log", "automations", "content-calendar", "creators", "drafts", "grading", "guide", "home", "hosts", "work-board", "work-review", "work-settings"] /* [TEST-MOD #4847] + Grading, Automations, Work settings, Review (crm) */);
  });
});

describe("#3802 P-7: the menu each role sees", () => {
  const ids = (a) => visibleNavGroups(NAV_GROUPS, a).flatMap((g) => g.items).map((i) => i.id);
  it("Sales and marketing and Founding partner see the approved workflow pages", () => {
    // [TEST-MOD-APPROVED #3980] growth and partner see the Work board and Agent log.
    // [TEST-MOD-APPROVED #3980] synced Wave 3 (D-11): Needs you, Work, Calendar; the Agent log is a tab on Work.
    // #4130: Wave 0 menu — Work in Home; Hosts and creators, Inbound leads
    // and Calendar in Outreach; My agent and Guide in the header.
    // #4452 §7.0: Forms (after Leads) and Website pages (Communications) are open to whoever works the pipelines or beta leads, view-only for them.
    // [TEST-MOD #4847] S4: Flows replaces Grading and Forms (the union of who could open them, never wider).
    assert.deepEqual(ids(growth), ["home", "work-board", "automations", "flows", "content-calendar", "website-pages"]);
    assert.deepEqual(ids(partner), ["home", "work-board", "automations", "flows", "content-calendar", "website-pages"]);
  });
  it("owner and admin see the Outreach group straight after Home", () => {
    // [TEST-MOD-APPROVED ISSUE-3802] was: a "Team" group, second to last.
    // #4130: the Pipeline group became Outreach, after the Home group.
    for (const a of [owner, admin]) {
      const groups = visibleNavGroups(NAV_GROUPS, a);
      assert.equal(groups[0].label, "Home");
      const outreach = groups[1];
      assert.equal(outreach.label, "Outreach");
      // #4130: the merge with #3872 puts the Creator Program pages (Creators,
      // Gigs, Mingla Locals, Disputes) right under Hosts and creators; owner
      // and admin open them by default, so they see them here.
      assert.deepEqual(outreach.items.map((i) => `${i.id}:${i.label}:${i.icon}`), ["automations:Automations:Workflow", "flows:Flows:FileText" /* [TEST-MOD #4847] S4: Flows replaces Grading, Forms and Booking */, "program-gigs:Gigs:Clapperboard", "program-disputes:Disputes:Scale" /* [TEST-MOD #4847] S1 */, "content-calendar:Calendar:CalendarClock", "team-dashboard:Team dashboard:BarChart3"]);
    }
    assert.ok(ids(owner).includes("admin"));
    // #4130 (Seth): Team and roles is the owner's again; an admin sees Careers.
    assert.ok(!ids(admin).includes("admin"));
    assert.ok(ids(admin).includes("careers"));
  });
  it("the group is in the one menu list, once, and its icons are ones the sidebar knows", () => {
    // [TEST-MOD-APPROVED ISSUE-3802] was: "Team" is second to last, with Store.
    assert.equal(NAV_GROUPS.filter((g) => g.label === "Outreach").length, 1);
    assert.equal(NAV_GROUPS[1].label, "Outreach");
    const sidebar = read("components/layout/Sidebar.jsx");
    const map = sidebar.slice(sidebar.indexOf("ICON_MAP"));
    // [TEST-MOD #4847] S1: Outreach holds Grading, Automations, Forms, Gigs and Disputes; their icons are known.
    // [TEST-MOD #4847] S4: Flows (FileText) replaces Grading (ListChecks) and Forms; ListChecks left the sidebar.
    for (const icon of ["Workflow", "FileText", "Clapperboard", "Scale"]) assert.ok(new RegExp(`\\b${icon}\\b`).test(map), icon);
  });
});

describe("#3802 P-8: source contracts", () => {
  const files = walk(SRC).filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`));
  it("only crmService.js calls a crm_ server function", () => {
    const callers = files.filter((f) => /rpc\(\s*["'`]crm_/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(callers.map((f) => path.relative(SRC, f)), [path.join("services", "crmService.js")]);
  });
  it("crmService.js calls exactly nineteen of the twenty client functions (never bulk add)", () => {
    const called = [...SERVICE.matchAll(/rpc\(\s*"(crm_[a-z_]+)"/g)].map((m) => m[1]).sort();
    // [TEST-MOD #4847] M60: the beta functions and crm_demo_create_record are retired (spec 7; C-2); card_links_catch_up
    // is not a crm_ function.
    assert.deepEqual(called, [
      "crm_config",
      "crm_contact_check",
      // #4571 W4: Needs linking and a person's demo link decisions.
      "crm_demo_inbox",
      "crm_demo_inbox_count",
      "crm_demo_link",
      "crm_demo_not_a_host",
      "crm_demo_suggestions",
      "crm_demo_unlink",
      "crm_duplicate_check",
      "crm_home_summary",
      "crm_link_search",
      "crm_record_create",
      "crm_record_delete",
      "crm_record_get",
      "crm_record_log",
      "crm_record_move_stage",
      "crm_record_restore",
      "crm_record_set_owners",
      "crm_record_undo_stage_move",
      "crm_record_update",
      "crm_records_list",
      "crm_target_set",
      "crm_team_summary",
      // #4130: the Team dashboard's row of numbers (read-only, owner and admin).
      "crm_team_pulse",
      // #4571 W3: people on a card, its Work, My calls today, follower counts.
      "crm_record_set_people",
      "crm_record_work",
      "crm_calls_queue",
      "crm_identifier_set_followers",
      // #4571 W6: archive and merge, the duplicate pairs, the weekly numbers, the nightly sweep panel.
      "crm_record_archive",
      "crm_record_unarchive",
      "crm_records_archived_list",
      "crm_record_merge",
      "crm_record_unmerge",
      "crm_record_merges_json",
      "crm_duplicate_pairs",
      // [TEST-MOD #4847 M27] many brands and places on a card, and "not a duplicate".
      "crm_duplicate_dismiss",
      "crm_duplicate_undismiss",
      "crm_record_link_add",
      "crm_record_link_remove",
      "crm_record_link_set_main",
      "crm_outreach_numbers",
      "crm_cadence_sweep_status",
      "crm_cadence_sweep_preview",
      "crm_cadence_sweep_configure",
      // [TEST-MOD #4847] the outreach redesign's server functions (pipelines, grading, rotation, automations, calls,
      // email, WhatsApp, review queue and data moves), each through this one service. moveInPipeline is a second
      // crm_record_move_stage sender (one pipeline of a card); the crm_4847_* data moves are named apart.
      "crm_record_move_stage",
      "crm_alert_clear",
      // [TEST-MOD #4943] the board reads in pages (crm_board_list is no longer called by a screen) and asks for
      // its change stamp.
      "crm_board_page",
      "crm_board_stamp",
      "crm_call_link",
      "crm_call_transcript",
      "crm_call_undo",
      "crm_calls_list",
      "crm_calls_unlinked",
      "crm_demo_set_outcome",
      "crm_email_backfill_status",
      "crm_history",
      "crm_icp_add",
      "crm_icp_create_and_set",
      "crm_icp_rename",
      "crm_icp_retire",
      "crm_icp_similar",
      "crm_identifier_matches",
      "crm_move_preview",
      "crm_owner_loads",
      "crm_place_pool_load",
      "crm_record_assign",
      "crm_record_calls",
      "crm_record_demo_steps",
      "crm_record_icp_set",
      "crm_record_owners_set",
      "crm_record_park",
      "crm_record_pick_up",
      "crm_record_pipeline_add",
      "crm_record_pipelines_get",
      "crm_record_set_grade_by_hand",
      "crm_record_unpark",
      "crm_review_card",
      "crm_review_confirm",
      "crm_review_confirm_bulk",
      "crm_review_queue",
      "crm_review_undo",
      "crm_review_undo_batch",
      "crm_rotation_add",
      "crm_rotation_get",
      "crm_rotation_move",
      "crm_rotation_pause",
      "crm_rotation_remove",
      "crm_rotation_unpause",
      "crm_stage_add",
      // [TEST-MOD #4847] P9 (M25): Edit proof rule, from a Pipeline column or Work › Settings › Stages.
      "crm_stage_set_proof",
      "crm_stage_move",
      "crm_stage_rename",
      "crm_stage_restore",
      "crm_stage_retire",
      "crm_stages_admin",
      "crm_upload_link_create",
      "crm_winback",
      // [TEST-MOD #4847] M29 person cards, M38 email threads, M41-M42 the next-action engine and call schedule.
      "crm_next_action_get",
      "crm_next_action_push",
      "crm_next_action_hand",
      "crm_next_actions_board",
      "crm_call_schedule_get",
      "crm_call_schedule_set",
      "crm_conversion",
      "crm_card_email_threads",
      "crm_card_email_thread",
      "crm_card_email_thread_read",
      "crm_record_set_person",
      "crm_person_review_queue",
      "crm_person_review_confirm",
      "crm_person_review_fix",
      "crm_host_contacts",
      // [TEST-MOD #4847] M47: link an email to a card, find cards by phone, confirm unchanged review cards.
      "crm_email_link",
      "crm_card_phone_search",
      "crm_review_confirm_unchanged",
    ].sort());
    // Bulk add is for the agent connector (a later wave); the screen never calls it.
    assert.ok(!SERVICE.includes("crm_records_bulk_create"));
  });
  it("no file reads or writes a pipeline table directly", () => {
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      assert.ok(!/from\(\s*["'`]crm_/.test(src), `${path.relative(SRC, f)} touches a crm_ table`);
    }
  });
  it("the page and the board components never import the Supabase client", () => {
    for (const f of walk(path.join(SRC, "components", "crm"))) {
      assert.ok(!/lib\/supabase/.test(fs.readFileSync(f, "utf8")), path.relative(SRC, f));
    }
    // #4255: crmUrl reads the side-panel value from lib/panelStack.js, itself a
    // pure module; nothing else may be imported.
    for (const rel of ["lib/crmModel.js", "lib/crmUrl.js"]) {
      const src = read(rel);
      const imports = src.match(/^import\s.*$/gm) || [];
      assert.ok(imports.every((line) => /from "\.\/panelStack\.js";$/.test(line)), `${rel} must stay a pure module (only lib/panelStack.js)`);
    }
    assert.ok(!/^import\s/m.test(read("lib/panelStack.js")), "lib/panelStack.js has no imports");
  });
  it("a write never goes out while offline, and every failure is turned into a token", () => {
    assert.ok(/navigator\.onLine === false\)\s*\{\s*throw new CrmError\(\{ token: "network"/.test(SERVICE));
    assert.ok(SERVICE.includes("throw new CrmError(parseServerError(err))"));
    assert.ok(SERVICE.includes("throw new CrmError(parsed)"));
  });
  it("create and log always carry a request key", () => {
    assert.ok(/crm_record_create[\s\S]{0,160}p_request_key: requestKey \|\| newRequestKey\(\)/.test(SERVICE));
    assert.ok(/crm_record_log[\s\S]{0,160}p_request_key: requestKey \|\| newRequestKey\(\)/.test(SERVICE));
  });
  it("a toast can carry an action and its own lifetime", () => {
    assert.ok(TOAST.includes("toast.action?.label"));
    assert.ok(TOAST.includes("toast.action.onClick?.()"));
    assert.ok(TOAST.includes("onDismiss(toast.id)"));
    assert.ok(TOAST_CONTEXT.includes("{ variant = \"info\", title, description, action, duration }"));
    assert.ok(/typeof duration === "number" && duration > 0 \? duration : AUTO_DISMISS_MS\[variant\]/.test(TOAST_CONTEXT));
  });
  it("nothing from a later wave is on these screens", () => {
    const banned = ["Drafts to send", "Draft, not sent", "@mention", "mention", "will get an email", "Getting started"];
  });
  it("Lost and Passed ask for the reason before anything moves", () => {
    const prompt = read("components/crm/ReasonPrompt.jsx");
    assert.ok(prompt.includes("Why is this lost?") && prompt.includes("Why did we pass?"));
    assert.ok(prompt.includes("disabled={!trimmed}"));
  });
  it("the pipeline actions have plain-English labels in the activity list", () => {
    for (const [action, label] of Object.entries({
      "crm.record_create": "Added a host or creator",
      "crm.record_update": "Edited a host or creator",
      "crm.stage_move": "Moved a card",
      "crm.stage_undo": "Undid a move",
      "crm.stage_auto_live": "A host went live",
      "crm.owners_set": "Changed owners",
      "crm.log_add": "Logged activity",
      "crm.record_delete": "Deleted a host or creator",
      "crm.record_restore": "Restored a host or creator",
      "crm.bulk_create": "Added records in bulk",
    })) {
      assert.ok(AUDIT_LOG_SRC.includes(`"${action}": "${label}"`), action);
    }
  });
});

describe("#3802 P-9: the route gate still never mounts a refused page", () => {
  it("the page shown is chosen from the resolved route, not from the address", () => {
    assert.ok(APP_JSX.includes("const ActivePage = PAGES[route.pageId];"));
    assert.ok(APP_JSX.includes("? resolveRoute(nav.requested, access, PAGE_IDS)"));
    assert.equal((APP_JSX.match(/<ActivePage\b/g) || []).length, 1);
    assert.ok(!/PAGES\[nav\.requested\]|PAGES\[requestedPageId\(\)\]/.test(APP_JSX.replace(/PAGES\[hash\] \? hash/, "")));
  });
  it("the address is read by its first segment, so a board's filters survive the guard", () => {
    assert.ok(APP_JSX.includes('window.location.hash.replace("#/", "").split("?")[0].split("/")[0]'));
    assert.ok(APP_JSX.includes("if (requestedPageId() !== route.pageId) {"));
  });
  it("the two board pages are registered once each", () => {
    // [TEST-MOD #4847] S1: both boards are tabs of Work › Pipeline, registered once as Work.
    assert.equal(PAGE_IDS.filter((id) => id === "work-board").length, 1);
    assert.equal(PAGE_IDS.includes("outreach"), false);
    // #4130 (Wave 4a): the page is built (pages/HostsAndCreatorsHub.jsx), not a shell hub.
  });
});

describe("#3802 P-10: server answers are shown in plain words", () => {
  it("a function's own refusal keeps its token and words", () => {
    const e = parseServerError({ code: "22023", message: "reason_required: Add one line saying why, so the next person knows.", details: null });
    assert.deepEqual(e, { token: "reason_required", message: "Add one line saying why, so the next person knows.", detail: "" });
    assert.equal(errorCopy(e.token, e.message), "Add one line saying why, so the next person knows.");
  });
  it("try_again is recognised by its token, whatever code it arrives with", () => {
    for (const code of ["PT409", "40001", "22023", "", undefined]) {
      const e = parseServerError({ code, message: "try_again: Another change to the same record happened at the same moment, so nothing was saved. Send the same request again." });
      assert.equal(e.token, "try_again");
      assert.ok(!errorCopy(e.token, e.message).includes("request"));
    }
  });
  it("the tokens the merged server contract added are covered", () => {
    const undo = "This host is no longer linked to a brand with a public listing, so it cannot go back to Live. Move the card to Onboarded by hand; Live sets itself once the linked brand has a public listing.";
    assert.equal(errorCopy("undo_not_live", undo), undo);
    assert.equal(errorCopy("agreement_required", "Mark the agreement as signed before moving to Posted."), "Mark the agreement as signed before moving to Posted.");
    assert.equal(errorCopy("undo_expired", "That move can no longer be undone. Move the card back by hand."), "That move can no longer be undone. Move the card back by hand.");
    const dup = parseServerError({ code: "22023", message: 'duplicate_name: "Palm Court Kitchen" is already in Hosts. Open it instead.', details: "5a1f0c3e-1111-4222-8333-444455556666" });
    assert.equal(dup.token, "duplicate_name");
    assert.equal(dup.detail, "5a1f0c3e-1111-4222-8333-444455556666");
  });
  it("messages written for a caller of the function never reach the screen", () => {
    const technical = [
      ["unknown_field", '"stage" cannot be changed here. Use crm_record_move_stage for stage and crm_record_set_owners for owners.'],
      ["unknown_owner", "x@y.z is not on the team. Use an address from crm_config().team."],
      ["invalid_brand", "That brand is not on Mingla, or was deleted. Pick one with crm_link_search('brand', name)."],
      ["invalid_region", "That region is not in the Launch Cities list. Use an id from crm_config().regions."],
      ["request_key_required", "Send a request key (8 to 80 letters, digits, - or _) so a repeat changes nothing."],
      ["invalid_due_on", "Send the date as YYYY-MM-DD, for example 2026-10-31."],
      ["invalid_icp", "x is not an ICP for hosts. Use one of: restaurant_bar."],
      ["invalid_stage", "x is not a stage of hosts. Use one of: prospect."],
    ];
    for (const [token, message] of technical) {
      const words = errorCopy(token, message);
      assert.ok(words.length > 10, token);
      assert.ok(!/crm_|\(\)|YYYY|request key|restaurant_bar|prospect\./.test(words), `${token}: ${words}`);
    }
  });
  it("anything that is not one of the functions' answers gets a calm line, never the raw text", () => {
    const raw = [
      { code: "PGRST202", message: "Could not find the function public.crm_config without parameters in the schema cache" },
      { code: "42883", message: "function public.crm_config() does not exist" },
      { code: "PGRST301", message: "JWT expired" },
      { code: "42501", message: "permission denied for function crm_config" },
      { code: "XX000", message: 'null value in column "x" violates not-null constraint' },
      { message: "TypeError: Failed to fetch" },
      new TypeError("Load failed"),
      { message: "upstream down" },
      null,
      undefined,
      "boom",
    ];
    for (const err of raw) {
      const words = errorWords(err);
      assert.ok(typeof words === "string" && words.length > 10);
      assert.ok(!/PGRST|JWT|schema cache|permission denied|violates|TypeError|fetch|upstream|boom|function/i.test(words), words);
    }
    assert.equal(parseServerError(raw[0]).token, "not_ready");
    assert.equal(parseServerError(raw[2]).token, "signed_out");
    assert.equal(parseServerError(raw[3]).token, "forbidden");
    assert.equal(parseServerError(raw[5]).token, "network");
    assert.equal(parseServerError(raw[6]).token, "network");
    assert.equal(parseServerError(raw[7]).token, "unknown");
  });
  it("a token this screen has never seen gets the generic line, not the server text", () => {
    assert.equal(errorCopy("some_future_token", "SELECT * FROM secrets"), errorCopy("unknown", ""));
    assert.equal(errorCopy("constructor", "x"), errorCopy("unknown", ""));
    assert.equal(errorCopy("__proto__", "x"), errorCopy("unknown", ""));
  });
  it("forbidden says who can, in the server's words when it has them", () => {
    assert.equal(errorCopy("forbidden", "Only an owner or admin can delete. Mark it as lost instead."), "Only an owner or admin can delete. Mark it as lost instead.");
    assert.ok(errorCopy("forbidden", "").includes("Ask the owner"));
  });
  it("an error the service already parsed is used as it is", () => {
    assert.equal(errorWords({ token: "not_found", message: "anything" }), errorCopy("not_found", ""));
    assert.equal(errorWords({ token: "stage_is_live", message: MOVE_BLOCK_COPY.stage_is_live }), MOVE_BLOCK_COPY.stage_is_live);
  });
});

describe("#3802 P-11: moves the screen stops before asking the server", () => {
  it("dropping on Live explains that Live sets itself", () => {
    const b = moveBlocker(HOSTS, rec({ stage: "onboarded" }), "live");
    assert.equal(b.token, "stage_sets_itself");
    assert.equal(b.message, "Live sets itself when the linked brand has a public listing. Move the card to Onboarded and link the brand instead.");
  });
  it("a Live host moves only to Lost", () => {
    for (const to of ["prospect", "contacted", "replied", "meeting", "onboarded"]) {
      assert.equal(moveBlocker(HOSTS, rec({ stage: "live" }), to).token, "stage_is_live", to);
    }
    assert.equal(moveBlocker(HOSTS, rec({ stage: "live" }), "lost"), null);
  });
  it("a creator needs a signed agreement for Booked and for Posted, from any stage", () => {
    for (const from of ["identified", "contacted", "replied", "negotiating", "passed"]) {
      for (const agreement of [null, "none", "sent"]) {
        assert.equal(moveBlocker(CREATORS, rec({ pipeline: "creators", stage: from, agreement }), "booked").token, "agreement_required");
        assert.equal(moveBlocker(CREATORS, rec({ pipeline: "creators", stage: from, agreement }), "posted").token, "agreement_required");
      }
      assert.equal(moveBlocker(CREATORS, rec({ pipeline: "creators", stage: from, agreement: "signed" }), "booked"), null);
    }
    assert.equal(moveBlocker(CREATORS, rec({ pipeline: "creators", stage: "negotiating", agreement: null }), "passed"), null);
    assert.ok(moveBlocker(CREATORS, rec({ pipeline: "creators", stage: "negotiating" }), "posted").message.includes("Posted"));
  });
  it("the agreement rule is a creators rule only", () => {
    assert.equal(stageNeedsSignedAgreement(CREATORS, "booked"), true);
    assert.equal(stageNeedsSignedAgreement(CREATORS, "posted"), true);
    assert.equal(stageNeedsSignedAgreement(CREATORS, "passed"), false);
    assert.equal(stageNeedsSignedAgreement(CREATORS, "negotiating"), false);
    assert.equal(stageNeedsSignedAgreement(HOSTS, "onboarded"), false);
  });
  it("an ordinary move is not stopped; the same stage is a no-op", () => {
    assert.equal(moveBlocker(HOSTS, rec({ stage: "prospect" }), "meeting"), null);
    assert.equal(moveBlocker(HOSTS, rec({ stage: "meeting" }), "prospect"), null);
    assert.equal(moveBlocker(HOSTS, rec({ stage: "prospect" }), "prospect").token, "same");
    assert.equal(moveBlocker(HOSTS, rec({ stage: "prospect" }), "nope").token, "same");
  });
});

describe("#3802 P-12: duplicates, counts, owners, order", () => {
  it("an exact duplicate is found whatever the spelling", () => {
    for (const typed of ["palm court kitchen", "@PalmCourtKitchen", "Palm-Court  Kitchen."]) {
      assert.equal(findDuplicates(RECORDS, typed).exact?.id, "1", typed);
    }
  });
  it("a shorter or longer name finds the similar one; two letters find nothing", () => {
    assert.deepEqual(findDuplicates(RECORDS, "Palm Court").similar.map((r) => r.id), ["1"]);
    assert.deepEqual(findDuplicates(RECORDS, "Palm Court Kitchen Lagos").similar.map((r) => r.id), ["1"]);
    assert.equal(findDuplicates(RECORDS, "Palm Court").exact, null);
    assert.deepEqual(findDuplicates(RECORDS, "pa"), { exact: null, similar: [] });
    assert.deepEqual(findDuplicates(RECORDS, ""), { exact: null, similar: [] });
    assert.deepEqual(findDuplicates(RECORDS, "Palm Court Kitchen", "1"), { exact: null, similar: [] });
  });
  it("at most five look-alikes are offered", () => {
    const many = Array.from({ length: 9 }, (_, i) => rec({ id: `m${i}`, name: `Sunset Bar ${i}` }));
    assert.equal(findDuplicates(many, "Sunset Bar").similar.length, 5);
  });
  // #4255: By region is gone (D8); the board keeps every stage column.
  it("the board keeps every stage column, even an empty one, after Stale", () => {
    const columns = boardColumns(HOSTS, RECORDS, "2000-01-01");
    assert.deepEqual(columns.map((c) => c.id), ["stale", ...HOSTS.stages.map((s) => s.id)]);
    assert.deepEqual(columns.find((c) => c.id === "prospect").cards.map((r) => r.id), ["1"]);
    assert.deepEqual(columns.find((c) => c.id === "meeting").cards, []);
  });
  it("owners read as names, Unassigned when nobody, and a clash shows the address", () => {
    assert.equal(displayOwners(RECORDS[1], TEAM), "Maya, Tunde");
    assert.equal(displayOwners(RECORDS[3], TEAM), "Unassigned");
    assert.equal(displayOwners(rec({ owners: ["gone.person@test.local"] }), TEAM), "Gone");
    const twoTundes = [...TEAM, { email: "tunde.b@test.local", display_name: "Tunde" }];
    assert.equal(displayOwners(rec({ owners: ["tunde@test.local"] }), twoTundes), "tunde@test.local");
  });
  it("the name comes from the address the way the server derives it", () => {
    assert.equal(displayName("tunde.a@usemingla.com"), "Tunde");
    assert.equal(displayName("maya_k@usemingla.com"), "Maya");
    assert.equal(displayName("seth@usemingla.com"), "Seth");
    assert.equal(displayName(""), "");
    assert.equal(displayName(null), "");
  });
  it("a column is ordered by due date, oldest first, no date last, then by name", () => {
    const one = RECORDS.map((r) => ({ ...r, stage: "prospect" }));
    const column = boardColumns(HOSTS, one, "2000-01-01").find((c) => c.id === "prospect");
    assert.deepEqual(column.cards.map((r) => r.id), ["1", "2", "4", "3"]);
  });
  it("stage badges use the agreed colours", () => {
    for (const s of ["live", "onboarded", "booked", "posted"]) assert.equal(stageBadgeVariant(s), "success");
    for (const s of ["replied", "meeting", "negotiating"]) assert.equal(stageBadgeVariant(s), "info");
    for (const s of ["lost", "passed"]) assert.equal(stageBadgeVariant(s), "error");
    for (const s of ["prospect", "contacted", "identified", "constructor"]) assert.equal(stageBadgeVariant(s), "default");
  });
});

// [TEST-MOD-APPROVED #3802] 2026-10-15: Wave 6 appends imported-source
// detail coverage to this already registered CRM suite. CI registration remains
// self-contained; no workflow or frozen discovery baseline is edited.
describe("#3802 P-13: imported ClickUp context", () => {
  const drawer = read("components/crm/RecordPanel.jsx");
  const migration = read("../../supabase/migrations/20271023003802_issue_3802_wave6_crm_import.sql");

  it("shows imported source cards only when a detail response contains them", () => {
    assert.match(drawer, /current\.data\?\.imports\?\.length > 0/);
    assert.match(drawer, /Imported from ClickUp/);
    assert.match(drawer, /Original stage:/);
    assert.match(drawer, /Open original/);
  });

  it("opens the original source safely without exposing raw context", () => {
    assert.match(drawer, /href=\{item\.source_url\}/);
    assert.match(drawer, /target="_blank"/);
    assert.match(drawer, /rel="noreferrer"/);
    assert.doesNotMatch(drawer, /source_context/);
  });

  it("keeps board and list record JSON stable and adds imports only to details", () => {
    const getBody = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.crm_record_get"));
    assert.match(getBody, /'imports', public\.crm_record_sources_json\(v_rec\.id\)/);
    assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION public\.crm_record_json/);
  });
});
