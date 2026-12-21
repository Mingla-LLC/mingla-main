// Issue #4847 — People on one screen, one call, leads, and Export for the Owner only.
//
//   O-1  The filter: multi-value keys keep arrays; the old track reads as Who; old tab addresses land on the same
//        people; a view's address keeps its id; a chip value flips in and out.
//   O-2  The page is one fixed screen (data-fit-view) and reads ONE call (admin_people_page); the last rows stay while
//        a filter changes; leads read "Lead, no app".
//   O-3  Export is the Owner's alone on every Admin page: EntityListView, People, the Explorer report and the email and
//        text "Export counts" show it only to the Owner; the People export reads an Owner-only RPC.
//   O-4  The JS filter keys equal the server's (admin_people_filter_check in 20290312104847).
//
// Run: node --test src/__tests__/issue4847_people_one_screen.implementor.test.js (from mingla-admin). Hermetic.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MULTI_KEYS,
  PEOPLE_FILTER_KEYS,
  PEOPLE_VIEWS,
  chipText,
  cleanFilter,
  csvRow,
  decodeFilter,
  emailHrefFor,
  emailStatusLabel,
  flipFilterValue,
  filterChips,
  panelTabsFor,
  peopleFilterFromHash,
  peopleHash,
  readPeopleHash,
  sameFilter,
  stageLabel,
  viewForFilter,
  whoFromTrack,
  whoOfRow,
} from "../lib/peopleFilter.js";
import { isOwner } from "../lib/access.js";
import { actionsFor } from "../components/email/campaigns/campaignModel.js";
import { appStatusLabel } from "../lib/peopleSegments.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SRC, "../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("O-1 the one filter, multi-valued", () => {
  it("multi-value keys keep arrays; single keys keep one value; blanks go", () => {
    assert.deepEqual(cleanFilter({ who: [" host ", "", "host", "lead"], track: ["hosts", "both"], city: "all", via: [] }),
      { who: ["host", "lead"], track: "hosts" });
    assert.ok(MULTI_KEYS.includes("who") && !MULTI_KEYS.includes("track"));
    assert.ok(sameFilter({ who: ["lead", "host"] }, { who: ["host", "lead"] }), "the order of values does not matter");
    assert.equal(filterChips({ who: ["host", "lead"] })[0].label, "Who: Host, Lead, no app");
    assert.equal(chipText("who", ["host", "lead"]), "Who: 2 chosen");
    assert.equal(chipText("via", ["upload"]), "Came in via: Upload");
  });

  it("the track reads as Who, and every old tab address lands on the same people", () => {
    assert.deepEqual(whoFromTrack({ track: "no_account", country: "NG" }), { who: ["buyer", "contact", "lead"], country: "NG" });
    assert.deepEqual(readPeopleHash("#/people?tab=noaccount").filter, { who: ["buyer", "contact"] });
    assert.deepEqual(readPeopleHash("#/people?tab=staff").filter, { who: ["internal"] });
    assert.deepEqual(readPeopleHash("#/people?tab=incomplete").filter, { who: ["signing_up"] });
    assert.deepEqual(readPeopleHash("#/people?tab=both").filter, { who: ["both"] });
    assert.deepEqual(readPeopleHash("#/people?tab=leads").filter, { who: ["lead"] });
    const fromEmail = readPeopleHash(`#/people?tab=hosts&f=${encodeURIComponent(JSON.stringify({ track: "hosts", host_next_step: "publish" }))}&person=e:a@b.org`);
    assert.deepEqual(fromEmail.filter, { who: ["host"], host_next_step: "publish" });
    assert.equal(fromEmail.personKey, "e:a@b.org");
    assert.equal(readPeopleHash("#/people?userId=11111111-1111-4111-8111-111111111111").personKey, "u:11111111-1111-4111-8111-111111111111");
    assert.equal(readPeopleHash("#/people?view=record&userId=x").personKey, null, "the full record is not the panel");
  });

  it("a view keeps its id in the address; any other filter is carried whole; Email gets the same filter", () => {
    assert.equal(peopleHash({ viewId: "leads", filter: { who: ["lead"] } }), "#/people?tab=leads");
    const custom = { who: ["lead", "host"], via: ["upload"] };
    const href = peopleHash({ viewId: null, filter: custom, personKey: "e:x@y.org" });
    assert.deepEqual(readPeopleHash(href).filter, custom);
    assert.deepEqual(peopleFilterFromHash(emailHrefFor(custom)), custom);
    assert.deepEqual(decodeFilter(JSON.stringify(custom)), custom);
    assert.equal(viewForFilter({ who: ["buyer", "contact"] }).id, "buyers");
    assert.equal(viewForFilter({ who: ["buyer"] }), null);
    assert.deepEqual(PEOPLE_VIEWS.map((v) => v.label),
      ["Everyone", "Explorers", "Hosts", "Leads, no app", "Uploaded", "Signing up", "Buyers and contacts"]);
  });

  it("a chip value flips in and out; a single-value key is set or cleared", () => {
    let f = flipFilterValue({}, "who", "lead");
    f = flipFilterValue(f, "who", "host");
    assert.deepEqual(f, { who: ["lead", "host"] });
    assert.deepEqual(flipFilterValue(flipFilterValue(f, "who", "lead"), "who", "host"), {});
    assert.deepEqual(flipFilterValue({ joined_window: "7d" }, "joined_window", "30d"), { joined_window: "30d" });
    assert.deepEqual(flipFilterValue({ joined_window: "7d" }, "joined_window", "7d"), {});
  });
});

describe("O-2 one screen, one call, leads", () => {
  const page = read("pages/PeoplePage.jsx");
  it("the page is one fixed screen; only the list scrolls", () => {
    assert.match(page, /data-fit-view=""/);
    assert.match(page, /relative min-h-0 flex-1 overflow-auto/, "the list is the one scroll box");
    assert.match(page, /flex shrink-0 flex-nowrap items-center gap-2 overflow-x-auto/, "the filter row scrolls sideways, never wraps");
  });
  it("everything comes from one call, and the last rows stay (dimmed) while a filter changes", () => {
    assert.equal((page.match(/getPeoplePage\(/g) || []).length, 1);
    assert.doesNotMatch(page, /getPeopleFacets|getPeopleFilterCounts|listPeopleByFilter/);
    assert.match(page, /loading && data \? "opacity-60" : ""/);
    assert.doesNotMatch(page, /setData\(null\)/, "never blanks the list");
    const svc = read("services/peopleService.js");
    assert.match(svc, /rpc\("admin_people_page", \{/);
    assert.match(svc, /rpc\("admin_people_export", \{/);
  });
  it("a write in the panel refreshes People before the panel reads again", () => {
    assert.match(page, /onChanged=\{async \(\) => \{[\s\S]*?await requestPeopleRefresh\(\);[\s\S]*?setVersion/);
    assert.match(read("components/people/PersonDrawer.jsx"), /await onChanged\?\.\(\);\s*await load\(\);/);
  });
  it("leads read Lead, no app everywhere", () => {
    const lead = { app_status: "lead_no_app", person_kind: "lead_no_app", is_internal: false, email_status: "no_consent" };
    assert.equal(whoOfRow(lead), "Lead, no app");
    assert.equal(stageLabel(lead), "Lead, no app");
    assert.equal(appStatusLabel("lead_no_app"), "Lead, no app");
    assert.deepEqual(panelTabsFor("lead_no_app").map((t) => t.id), ["details"]);
    assert.equal(emailStatusLabel("do_not_contact"), "Do not contact");
    assert.equal(csvRow(lead).email_label, "Didn't agree to marketing");
  });
});

describe("O-3 Export is the Owner's alone", () => {
  const owner = { status: "active", role: "owner", areas: ["admin_console"] };
  const admin = { status: "active", role: "admin", areas: ["admin_console"] };
  it("isOwner: the active Owner only", () => {
    assert.equal(isOwner(owner), true);
    assert.equal(isOwner(admin), false);
    assert.equal(isOwner({ ...owner, status: "revoked" }), false);
    assert.equal(isOwner(null), false);
  });
  it("every list's Export button is behind the Owner check", () => {
    const view = read("components/entity/EntityListView.jsx");
    assert.match(view, /const canExport = useIsOwner\(\);/);
    assert.match(view, /\{csv && canExport && \(/);
    assert.match(view, /if \(!csv \|\| !canExport \|\| total === 0\) return;/);
    assert.match(read("context/AuthContext.jsx"), /export function useIsOwner\(\) \{\s*const context = useContext\(AuthContext\);\s*return isOwner\(context\?\.access\);/);
    // Every page that exports through the list (csv=) gets the gate from EntityListView; none draws its own button.
    for (const file of ["PeopleConsolePage", "BrandsPage", "BrandsConsolePage", "BusinessOrdersPage", "BusinessPaymentsPage",
      "BusinessMoneyLedgerPage", "OfferingsConsolePage", "VenuesConsolePage"]) {
      const src = read(`pages/${file}.jsx`);
      assert.match(src, /csv=\{/, `${file} exports through EntityListView`);
      assert.doesNotMatch(src, /exportCsv\(/, `${file} has no Export of its own`);
    }
  });
  it("People, the Explorer report and the email and text counts show Export to the Owner only", () => {
    const page = read("pages/PeoplePage.jsx");
    assert.match(page, /const canExport = isOwner\(access\);/);
    assert.match(page, /\{canExport && <Button[^>]*onClick=\{\(\) => void runExport\(\)\}/);
    const report = read("pages/ExplorerReportPage.jsx");
    assert.match(report, /onExportCities=\{canExport \? exportCities : undefined\}/);
    assert.match(report, /\{onExportCities \? <Button/);
    const text = read("components/email/campaigns/TextDetailPage.jsx");
    assert.match(text, /onExport=\{canExport \? \(\) =>/);
    assert.match(text, /\{onExport \? <Button/);
    const sent = { campaign: { state: "sent" } };
    assert.equal(actionsFor(sent, { isAdmin: true }).some((a) => a.id === "export"), false);
    assert.equal(actionsFor(sent, { isAdmin: true, canExport: true }).some((a) => a.id === "export"), true);
    assert.match(read("components/email/campaigns/EmailDetailPage.jsx"), /\} else if \(id === "export" && canExport\) \{/);
  });
  it("the server refuses a People or Leads export to anyone but the Owner", () => {
    const sql = fs.readFileSync(path.join(REPO, "supabase/migrations/20290312104847_issue_4847_people_one_screen.sql"), "utf8");
    assert.match(sql, /IF NOT public\.admin_people_is_owner\(\) THEN\s*RAISE EXCEPTION 'not_authorized/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.leads_can_export\(\)[\s\S]*?admin_team_role\(\) = 'owner'/);
  });
});

describe("O-4 the keys match the server", () => {
  it("PEOPLE_FILTER_KEYS equals admin_people_filter_check's list", () => {
    const sql = fs.readFileSync(path.join(REPO, "supabase/migrations/20290312104847_issue_4847_people_one_screen.sql"), "utf8");
    const list = sql.match(/IF v_key NOT IN \(([^)]*)\)/);
    assert.deepEqual([...PEOPLE_FILTER_KEYS].sort(), [...list[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort());
    const multi = sql.match(/v_multi constant text\[\] := ARRAY\[([^\]]*)\]/);
    assert.deepEqual([...MULTI_KEYS].sort(), [...multi[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort());
  });
});
