// Issue #5023: Host city report (Business) and its line on Platform health.
// Run: node --test src/__tests__/issue_5023_city_report_admin.implementor.test.js
import { before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildHarness } from "./support/issue4452Harness.js";
import { AREA, areaForPage } from "../lib/access.js";
import * as M from "../lib/cityReportAdmin.js";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../../../supabase/migrations/20290320004023_issue_5023_city_report.sql");
const site = (host, searches, over) => ({ host, name: host, searches, events: 0, ...over });
const city = (over) => ({
  id: "1", name: "Lagos", country_code: "NG", origin: "launched", state: "active", is_on: true, shared_with: null, events: 12, scan: { state: "done" }, failed_dates: 0, scanned_today: false,
  recent_scans: 1, list: "ng-lagos", country_list: "ng", general_searches: 6, shared_searches: 2, rev: "a", sites: [site("tix.africa", 2, { name: "Tix Africa", events: 4 })], pages: [], pages_read: [], suggested: [], ...over,
});
const overview = (over) => ({ visible: true, scanning: true, cap_microusd: 10_000_000, spent_microusd: 1_034_000, can_scan: true, can_check_dates: true, cities: [], lists: [], changes: [], addable: [], ...over });

let h;
before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import { Changes, CityList, CountryLists } from "../../pages/HostCityReportPage.jsx";
const nothing = () => {};
export const cities = (p) => r(<CityList search="" filter="all" onSearch={nothing} onFilter={nothing} onSwitch={nothing} onRetry={nothing} onOpen={nothing} onAdd={nothing} {...p} />);
export const lists = (p) => r(<CountryLists onOpen={nothing} {...p} />);
export const changes = (p) => r(<Changes onUndo={nothing} {...p} />);
`, { name: "issue5023-host-city-report", stubs: { "lib/supabase": "export const supabase = { rpc: async () => ({ data: null, error: null }) };", "context/AuthContext": "export const useAuth = () => ({ access: {} });" } });
});

test("a city says what is wrong, and only a failed one can be tried again", () => {
  const status = (over, all) => M.cityStatus(city(over), overview(all));
  assert.deepEqual([status({}).label, status({}).canRetry], ["Up to date", false]);
  const failed = status({ scan: { state: "failed", error: "search_failed:serper_403" } });
  assert.deepEqual([failed.label, failed.detail, failed.canRetry], ["Scan failed", "Search credits may have run out", true]);
  assert.deepEqual([status({ scan: { state: "queued" } }, { can_scan: false }).label, status({ scan: { state: "queued" } }, { can_scan: false, scanning: false }).detail], ["On hold", "Scanning is off"]);
  assert.equal(status({ state: "paused" }).label, "Resting");
  assert.equal(status({ is_on: false, state: "paused", scan: { state: "failed" } }).label, "Off", "off wins over everything else");
});

test("problems come first, then A to Z; the filters count what they show", () => {
  const data = overview({ cities: [city({}), city({ id: "2", name: "Abuja", is_on: false }), city({ id: "3", name: "Paris", country_code: "FR", scan: { state: "failed", error: "x" } }), city({ id: "4", name: "Raleigh", country_code: "US", shared_with: "Cary" })] });
  assert.deepEqual(M.cityRows(data).map((r) => r.name), ["Paris", "Abuja", "Lagos", "Raleigh"]);
  assert.deepEqual(M.filterCounts(data), { all: 4, on: 3, off: 1, look: 1 });
  assert.deepEqual(M.cityRows(data, { search: "cary" }).map((r) => r.name), ["Raleigh"], "a shared city is found by its own name");
  assert.deepEqual(M.cityRows(data, { search: "nigeria" }).map((r) => r.name), ["Abuja", "Lagos"]);
  assert.equal(M.cityAndShared(city({ name: "Raleigh", shared_with: "Cary" })), "Raleigh and Cary");
});

test("scanning now is held back, with the reason", () => {
  const now = (over, all) => M.scanNowState(city(over), overview(all));
  assert.equal(now({}).can, true);
  for (const [over, all, words] of [[{ is_on: false }, {}, /Turn the report on/], [{ scanned_today: true }, {}, /tomorrow/], [{ scan: { state: "running" } }, {}, /on its way/], [{}, { scanning: false }, /Scanning is off/], [{}, { can_scan: false }, /limit is reached/]]) {
    assert.equal(now(over, all).can, false);
    assert.match(now(over, all).words, words);
  }
});

test("the search count is the database's: small sites share, five to a search", () => {
  const list = { general_searches: 6, shared_searches: 2 };
  const small = (n) => Array.from({ length: n }, (_, i) => site(`s${i}.com`, 0));
  assert.equal(M.searchCount(list, [site("a.com", 2), site("b.com", 3)]), 11);
  assert.equal(M.searchCount(list, [site("a.com", 2), ...small(4)]), 10);
  assert.equal(M.searchCount(list, small(11)), 9);
});

test("a pasted link becomes a site or a page, or is refused in words", () => {
  const sites = [site("tix.africa", 2)];
  assert.equal(M.siteAddress("https://www.AllEvents.in/abuja?x=1"), "allevents.in");
  assert.equal(M.siteProblem("allevents.in", sites), "");
  for (const [text, words] of [["abuja", /isn't a site address/], ["www.tix.africa/x", /already on this list/], ["host.usemingla.com", /always included/], ["google.com/maps", /Google/]]) assert.match(M.siteProblem(text, sites), words);
  const known = new Set(M.TICKET_SITES);
  assert.equal(M.pageLink("http://visitabuja.org/whats-on"), "https://visitabuja.org/whats-on");
  assert.equal(M.pageProblem("visitabuja.org/whats-on", [], known), "");
  for (const [text, pages, words] of [["whats on", [], /isn't a page link/], ["https://www.eventbrite.com/d/nigeria", [], /never open their pages/], ["a.com/x", ["https://a.com/x"], /already on the list/], ["b.com", ["1", "2", "3", "4"], /4 pages/]]) assert.match(M.pageProblem(text, pages, known), words);
});

test("the ticket and social sites are the same on the page and in the database", () => {
  const body = migration.split("CREATE FUNCTION public.city_report_platform(")[1].split("$f$;")[0];
  assert.deepEqual([...M.TICKET_SITES].sort(), [...body.matchAll(/\('([a-z0-9.-]+\.[a-z]+)', '/g)].map((match) => match[1]).sort());
});

test("a try says plainly whether the site is worth adding", () => {
  const events = [{ title: "A" }, { title: "B" }, { title: "C" }];
  assert.deepEqual(M.tryWords("a.com", "Lagos", { results: 8, found: 5, events }), { good: true, title: "Worth adding", text: "5 events in Lagos in the next four weeks, from 8 results on a.com." });
  assert.equal(M.tryWords("a.com", "Lagos", { results: 9, found: 1, events: events.slice(1) }).good, false);
  assert.match(M.tryWords("a.com", "Lagos", { results: 0, found: 0, events: [] }).text, /Nothing from a\.com/);
});

test("the next scan is always a coming Monday", () => {
  assert.equal(M.nextMonday(new Date(2026, 11, 24, 12)), "Monday 28 December");
  assert.equal(M.nextMonday(new Date(2026, 11, 28, 3)), "Monday 28 December");
  assert.equal(M.nextMonday(new Date(2026, 11, 28, 5)), "Monday 4 January");
  assert.equal(M.nextMonday(new Date(2026, 11, 27, 23)), "Monday 28 December");
});

test("a change is told in words", () => {
  const change = (over) => M.changeWords({ city: "Abuja", list: null, before: null, after: null, ...over });
  assert.equal(change({ kind: "on", after: false }), "Turned off Abuja");
  assert.equal(change({ kind: "undo", undid: { kind: "on", before: true, after: false } }), "Undid: Turned off Abuja");
  assert.equal(change({ kind: "list", list: "ng", before: [site("a.com", 1)], after: [site("a.com", 2), site("b.com", 0)] }), "Nigeria list: added b.com and set a.com to 2 searches");
  assert.equal(change({ kind: "sites", before: { list: "r-1", sites: [], pages: [] }, after: { list: "ng", pages: ["https://a.com/x"] } }), "Abuja: went back to the Nigeria list and added the page a.com/x");
});

test("every refusal of the database has words of its own", () => {
  const raised = new Set([...migration.split("CREATE FUNCTION public.admin_city_report_overview")[1].matchAll(/RAISE EXCEPTION '(city_report_[a-z_]+)'/g), ...migration.matchAll(/RAISE EXCEPTION '(city_report_(?:bad|too|duplicate)[a-z_]*)'/g)].map((match) => match[1]));
  assert.ok(raised.size >= 8, [...raised].join());
  for (const message of raised) assert.doesNotMatch(M.cityReportErrorWords({ message }), /didn't answer/, message);
  assert.match(M.cityReportErrorWords({ code: "42501" }), /Only Mingla admins/);
  assert.match(M.cityReportErrorWords({ code: "PGRST202" }), /database update/);
  assert.match(M.cityReportErrorWords({ message: "Failed to fetch" }), /offline/);
  assert.equal(M.isStale({ message: "city_report_changed" }), true);
});

test("an edit holds only what was touched, from the first page it was seen on", () => {
  const first = M.draftWith(null, "one", { pages: ["https://a.com/x"] });
  assert.deepEqual(first, { sites: null, pages: ["https://a.com/x"], rev: "one" });
  assert.equal(M.draftWith(first, "two", { pages: [] }).rev, "one");
});

test("the city list: a labelled switch per city, no numbers for a city that is off, and a way on when nothing matches", () => {
  const data = overview({ cities: [city({}), city({ id: "2", name: "Kano", is_on: false, events: 99 })] });
  const html = h.cities({ data });
  assert.match(html, /role="switch" aria-checked="true" aria-label="Lagos report"/);
  assert.match(html, /role="switch" aria-checked="false" aria-label="Kano report"/);
  assert.doesNotMatch(html, />99</);
  const none = h.cities({ data, search: "Enugu" });
  assert.match(none, /No city matches &quot;Enugu&quot;/);
  assert.match(none, /Add a city/);
  assert.match(h.cities({ data, filter: "look" }), /Every city is working/);
});

test("country lists name their cities; a change can be undone only while the server says so", () => {
  assert.match(h.lists({ lists: [{ key: "ng", sites: [site("a.com", 1)], used_by: [{ id: "1", name: "Kaduna" }, { id: "2", name: "Kano" }] }] }), /Used by Kaduna and Kano/);
  const entry = { id: 1, kind: "on", city: "Kano", after: false, at: "2026-12-24T09:00:00Z", mine: true };
  assert.match(h.changes({ changes: [{ ...entry, can_undo: true }] }), /aria-label="Undo: Turned off Kano"/);
  assert.doesNotMatch(h.changes({ changes: [{ ...entry, can_undo: false, undone: true }] }), /<button/);
});

test("the page is in the menu for staff only, Platform health links to it, and both call only what the migration defines", () => {
  assert.match(read("../App.jsx"), /"host-city-report": HostCityReportPage/);
  assert.equal(areaForPage("host-city-report"), AREA.ADMIN_CONSOLE);
  assert.match(read("../pages/PlatformHealthPage.jsx"), /<CityReportPanel \/>/);
  assert.match(read("../components/CityReportPanel.jsx"), /href="#\/host-city-report"/);
  const calls = [...read("../services/cityReportAdminService.js").matchAll(/call\("([a-z_]+)"/g)].map((match) => match[1]);
  assert.equal(calls.length, 12);
  for (const name of calls) assert.match(migration, new RegExp(`CREATE FUNCTION public\\.${name}\\(`));
});

test("#5023 a page that opened but could not be read is not called unopened", () => {
  assert.equal(M.pageReadWords("page_unread"), "This page opened, but its events couldn't be read this time. The scan carried on without it.");
  assert.match(M.pageReadWords("page_elsewhere"), /^This page is about another place\./);
  assert.match(M.pageReadWords("something_new"), /^This page didn't open\./);
});
