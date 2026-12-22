// #4912 bundle B — Admin › Explorer app › City and event report.
// The model is tested pure; the page's parts are rendered from their real
// source (esbuild + react-dom/server, the #4452 harness) with the service
// stubbed, so no network is touched. The service is run against a stubbed
// supabase client.
//
//   ER-1  the route and the menu: #/explorer-report in Explorer app, right
//         after Place pool, staff only (the admin_console default), its own
//         icon registered once
//   ER-2  the By city table: the columns, each city, "Outside live cities",
//         "No location yet" and "Everyone", each row with its own numbers; a
//         count the server did not send is "—", a zero is "0"; two cities
//         with one name show their country and are chosen apart (by id); a
//         city with no id cannot be chosen
//   ER-3  the By event table: the columns, each cell its own number, the
//         kind's words, the city filter by id (never by name), the empty
//         words with and without a city and when the list is capped
//   ER-4  the page's states: loading draws no number; a failed first read
//         says why and draws no table; a failed refresh keeps the rows; the
//         period and "Prepared" line; an out-of-date report says so; the
//         500-event notice; the chosen city and its own Show all control
//   ER-5  the CSV rows: headers that say cohort or period, every city row
//         with the three summary rows, raw numbers, never "—"; a title that
//         starts like a formula is neutralised by lib/exportCsv; the file is
//         named by the period of the report on screen
//   ER-6  the service: the right RPC and argument, a period it does not
//         store falls back to 7, a refusal or an empty answer is thrown
//         (never an empty report), and every refusal has words
//   ER-7  the page itself: one read per chosen period; a report held from
//         another period is never shown or exported as the chosen one; each
//         export button saves its own table; the city choice reaches both
//         tables and is cleared when the period changes
//
// Run: node --test src/__tests__/issue4912_explorer_report_admin.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness, readSrc } from "./support/issue4452Harness.js";
import { NAV_GROUPS } from "../lib/constants.js";
import { areaForPage, AREA } from "../lib/access.js";
import * as M from "../lib/explorerReportModel.js";

let h;
let svc;
const calls = [];
let answer = { data: null, error: null };

before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import { CityTable, EventTable, ReportView } from "../../pages/ExplorerReportPage.jsx";
export const cities = (p) => r(<CityTable onSelect={() => {}} {...p} />);
export const events = (p) => r(<EventTable {...p} />);
export const view = (p) => r(<ReportView onCity={() => {}} onExportCities={() => {}} onExportEvents={() => {}} {...p} />);
`, {
    name: "issue4912-explorer-report",
    stubs: {
      "services/explorerReportService": "export const explorerReportErrorWords = (e) => 'WORDS:' + (e?.message || 'x'); export const fetchExplorerReport = () => new Promise(() => {});",
      // [TEST-MOD-APPROVED #4847] the page now asks AuthContext whether the viewer is the Owner (export is the Owner's
      // alone). The real AuthContext builds a live supabase client at import, which needs a native WebSocket (Node 22+)
      // and touches the network; this harness stubs it like the service above, so the suite runs on Node 20 too.
      "context/AuthContext": "export const useIsOwner = () => true;",
    },
  });
  svc = await buildHarness(`export * from "../../services/explorerReportService.js";`, {
    name: "issue4912-explorer-report-svc",
    stubs: {
      "lib/supabase": "export const supabase = { rpc: async (name, params) => { globalThis.__er_calls.push({ name, params }); return globalThis.__er_answer; } };",
    },
  });
  globalThis.__er_calls = calls;
  Object.defineProperty(globalThis, "__er_answer", { get: () => answer, configurable: true });
});

const N = (signups, rest = {}) => ({
  signups, onboarded: 0, activated: 0, cardViews: 0, viewers: 0, saves: 0, savers: 0, rsvps: 0, tickets: 0, ...rest,
});

const DATA = {
  from: "2026-12-13T00:00:00+00:00", to: "2026-12-20T00:00:00+00:00", periodDays: 7,
  cities: [
    { cityId: "c1", city: "Lagos", country: "Nigeria", ...N(1204, { onboarded: 800, activated: 3, cardViews: 5321, viewers: 400, saves: 77, savers: 41, rsvps: 12, tickets: 9 }) },
    { cityId: "c2", city: "Raleigh", country: "United States", ...N(0) },
    { cityId: "c3", city: "Springfield", country: "United States", ...N(2) },
    { cityId: "c4", city: "Springfield", country: "Canada", ...N(1) },
  ],
  elsewhere: N(5, { saves: 61 }),
  unknown: N(55, { saves: 62 }),
  totals: N(1267, { onboarded: 800, activated: 3, cardViews: 5321, viewers: 400, saves: 200, savers: 41, rsvps: 12, tickets: 9 }),
  events: [
    { eventId: "e1", title: "Rooftop Supper", brandName: "Harmattan Club", eventType: "event", cityId: "c1", city: "Lagos", views: 1500, appImpressions: 9000, saves: 14, rsvps: 23, tickets: 31 },
    { eventId: "e2", title: "Garden Party", brandName: "Lantern Room", eventType: "rsvp", cityId: "c2", city: "Raleigh", views: 20, appImpressions: 0, saves: 1, rsvps: 6, tickets: 0 },
    { eventId: "e3", title: "=cmd()", brandName: null, eventType: "trip", cityId: null, city: null, views: 3, appImpressions: 0, saves: 0, rsvps: 0, tickets: 0 },
    { eventId: "e4", title: null, brandName: "Namesake Hall", eventType: "experience", cityId: null, city: "Lagos", views: 2 },
  ],
  eventCount: 4, eventsTruncated: false,
};
const REPORT = { periodDays: 7, snapshotDate: "2026-12-20", asOf: "2026-12-20T10:35:04+00:00", stale: false, data: DATA };
const ready = (data = REPORT) => ({ status: "ready", data, error: null, retry() {} });
const cells = (html, marker) => {
  const row = html.slice(html.indexOf(marker));
  return [...row.slice(0, row.indexOf("</tr>")).matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
};

describe("#4912 ER-1 route, menu and access", () => {
  it("is in the Explorer app menu right after Place pool, with its own registered icon", () => {
    const group = NAV_GROUPS.find((g) => g.label === "Explorer app");
    assert.deepEqual(group.items.map((i) => i.id), ["placepool", "explorer-report", "explorer-save-nudge"]); // [TEST-MOD #4912] bundle C: + New explorer nudge
    const item = group.items[1];
    assert.equal(item.label, "City and event report");
    assert.equal(item.icon, "ChartColumn");
    const sameIcon = NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.icon === "ChartColumn");
    assert.equal(sameIcon.length, 1, "no other menu entry uses this icon");
    const sidebar = readSrc("components/layout/Sidebar.jsx");
    assert.equal((sidebar.match(/\bChartColumn,/g) || []).length, 2, "imported and in the icon map");
  });
  it("opens at #/explorer-report and is staff only (admin_console)", () => {
    const app = readSrc("App.jsx");
    assert.match(app, /"explorer-report": ExplorerReportPage/);
    assert.match(app, /import \{ ExplorerReportPage \} from "\.\/pages\/ExplorerReportPage"/);
    assert.equal(areaForPage("explorer-report"), AREA.ADMIN_CONSOLE);
  });
});

describe("#4912 ER-2 the By city table", () => {
  it("draws every column, every city and the three summary rows, in order, each with its own numbers", () => {
    const html = h.cities({ data: DATA });
    for (const c of M.CITY_COLUMNS) assert.ok(html.includes(`>${c.label.replace("'", "&#x27;")}</th>`), c.label);
    const order = [...html.matchAll(/data-report-city="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, ["city", "city", "city", "city", "elsewhere", "unknown", "totals"]);
    // signups, onboarded, activated, viewers, cardViews, savers, saves, rsvps, tickets
    assert.deepEqual(cells(html, 'data-report-city="city"'), ["1,204", "800", "3", "400", "5,321", "41", "77", "12", "9"]);
    assert.deepEqual(cells(html, 'data-report-city="elsewhere"'), ["5", "0", "0", "0", "0", "0", "61", "0", "0"]);
    assert.deepEqual(cells(html, 'data-report-city="unknown"'), ["55", "0", "0", "0", "0", "0", "62", "0", "0"]);
    assert.deepEqual(cells(html, 'data-report-city="totals"'), ["1,267", "800", "3", "400", "5,321", "41", "200", "12", "9"]);
    assert.match(html, /Outside live cities/);
    assert.match(html, /No location yet/);
    assert.match(html, /Everyone/);
  });
  it("shows a zero as 0 and a missing count as a dash, never the other way round", () => {
    assert.equal(M.countWords(0), "0");
    assert.equal(M.countWords(null), "—");
    assert.equal(M.countWords(undefined), "—");
    assert.equal(M.countWords("abc"), "—");
    assert.equal(M.countWords(1204), "1,204");
    const rows = M.cityRows({ cities: [{ cityId: "c", city: "Lagos", signups: 0 }], totals: { signups: 0 } });
    assert.equal(rows[0].signups, 0);
    assert.equal(rows[0].tickets, null, "a count the server did not send stays unknown");
    assert.equal(rows.find((r) => r.kind === "elsewhere").signups, null, "a missing bucket is unknown, not zero");
    const html = h.cities({ data: { cities: [{ cityId: "c", city: "Lagos", signups: 0 }] } });
    assert.match(html, />0</);
    assert.match(html, />—</);
    assert.deepEqual(M.cityRows(null), []);
  });
  it("two cities with one name show their country; a single name does not", () => {
    const html = h.cities({ data: DATA });
    assert.match(html, /Springfield, United States/);
    assert.match(html, /Springfield, Canada/);
    assert.doesNotMatch(html, /Lagos, Nigeria/);
  });
  it("only a city can be chosen, by its id, and only the chosen one is marked", () => {
    const html = h.cities({ data: DATA, selected: "c3" });
    assert.equal((html.match(/<button/g) || []).length, 4, "one button per city; none on the summary rows");
    assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1, "the namesake city is not marked too");
    assert.match(html, /data-report-city-pick="c3"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-report-city-pick="c3"/);
    assert.match(html, /aria-label="Show all events, not only Springfield, United States"/);
    assert.match(html, /aria-label="Show only events in Raleigh"/);
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /onClick=\{\(\) => onSelect\(on \? "" : r\.cityId\)\}/, "clicking the chosen city clears the choice");
  });
  it("a city the server sent without an id cannot be chosen and is never marked", () => {
    const data = { cities: [{ city: "Nameless", signups: 3 }, { cityId: "c1", city: "Lagos", signups: 1 }] };
    const html = h.cities({ data, selected: "" });
    assert.equal((html.match(/<button/g) || []).length, 1, "only the city with an id has a button");
    assert.doesNotMatch(html, /aria-pressed="true"/, "an empty choice marks no row, the one without an id included");
    assert.doesNotMatch(html, /aria-selected="true"/);
    assert.match(html, /Nameless/);
  });
});

describe("#4912 ER-3 the By event table", () => {
  it("draws the columns, the kind's words and every event, each cell its own number", () => {
    const html = h.events({ data: DATA });
    for (const c of M.EVENT_COLUMNS) assert.ok(html.includes(`>${c.label.replace("'", "&#x27;")}</th>`), c.label);
    assert.equal((html.match(/data-report-event=/g) || []).length, 4);
    // host, kind, city, views, shown, saves, rsvps, tickets
    assert.deepEqual(cells(html, 'data-report-event="e1"'), ["Harmattan Club", "Event", "Lagos", "1,500", "9,000", "14", "23", "31"]);
    assert.deepEqual(cells(html, 'data-report-event="e2"'), ["Lantern Room", "RSVP event", "Raleigh", "20", "0", "1", "6", "0"]);
    assert.deepEqual(cells(html, 'data-report-event="e3"'), ["—", "Trip", "—", "3", "0", "0", "0", "0"], "no host and no city are dashes");
    assert.deepEqual(cells(html, 'data-report-event="e4"'), ["Namesake Hall", "Experience", "Lagos", "2", "—", "—", "—", "—"], "a count not sent is a dash, not 0");
    assert.match(html, />Untitled</);
    assert.equal(M.kindWords("something_new"), "Event");
  });
  it("filters to one city by its id, never by its name", () => {
    assert.deepEqual(M.eventRows(DATA, "c1").map((e) => e.eventId), ["e1"], "the namesake with no city id is not Lagos's");
    assert.deepEqual(M.eventRows(DATA, "c2").map((e) => e.eventId), ["e2"]);
    assert.deepEqual(M.eventRows(DATA, "").map((e) => e.eventId), ["e1", "e2", "e3", "e4"]);
    assert.deepEqual(M.eventRows(DATA, "c3"), []);
    assert.equal(M.cityNameOf(DATA, "c1"), "Lagos");
    assert.equal(M.cityNameOf(DATA, "gone"), "");
    assert.equal(M.cityNameOf(DATA, ""), "");
  });
  it("says so when nothing is left, and does not claim a city is empty when the list is capped", () => {
    assert.match(h.events({ data: DATA, cityId: "c3" }), /No event in this city had views, saves, RSVPs or tickets in this period\./);
    assert.match(h.events({ data: { events: [] } }), /No event had views, saves, RSVPs or tickets in this period\./);
    assert.doesNotMatch(h.events({ data: { events: [] } }), /in this city/);
    const capped = h.events({ data: { ...DATA, eventsTruncated: true }, cityId: "c3" });
    assert.match(capped, /None of the 500 most-viewed events are in this city\./);
    assert.doesNotMatch(capped, /No event in this city had/);
  });
});

describe("#4912 ER-4 the page's states", () => {
  it("loading draws skeletons and no number or table", () => {
    const html = h.view({ state: { status: "loading", data: null, error: null, retry() {} } });
    assert.match(html, /data-report-loading/);
    assert.match(html, /aria-busy="true"/);
    assert.doesNotMatch(html, /<table/);
    assert.doesNotMatch(html, />0</);
  });
  it("a failed first read says why, offers Retry and draws no table or zero", () => {
    const html = h.view({ state: { status: "error", data: null, error: new Error("no_snapshot"), retry() {} } });
    assert.match(html, /Couldn&#x27;t load the report|Couldn't load the report/);
    assert.match(html, /WORDS:no_snapshot/);
    assert.match(html, /Try again|Retry/);
    assert.doesNotMatch(html, /<table/);
    assert.doesNotMatch(html, />0</);
  });
  it("a failed refresh keeps the rows and says the refresh failed", () => {
    const html = h.view({ state: { status: "error", data: REPORT, error: new Error("offline"), retry() {} } });
    assert.match(html, /refresh the report/);
    assert.match(html, /WORDS:offline/);
    assert.match(html, /data-report-cities/);
    assert.match(html, />1,204</);
  });
  it("says the period's first and last full day and when it was prepared", () => {
    assert.equal(M.periodWords(DATA), "13 Dec 2026 to 19 Dec 2026 (UTC days)");
    assert.equal(M.preparedWords(REPORT.asOf), "Prepared 20 Dec 2026, 10:35 UTC");
    assert.equal(M.periodWords({}), "");
    assert.equal(M.preparedWords("nope"), "");
    const html = h.view({ state: ready() });
    assert.match(html, /13 Dec 2026 to 19 Dec 2026 \(UTC days\) · Prepared 20 Dec 2026, 10:35 UTC/);
  });
  it("says when the report is out of date, and only then", () => {
    assert.doesNotMatch(h.view({ state: ready() }), /data-report-stale/);
    const html = h.view({ state: ready({ ...REPORT, stale: true }) });
    assert.match(html, /data-report-stale/);
    assert.match(html, /This report is out of date: the last daily run did not finish\./);
    assert.match(html, />1,204</, "the last numbers are still shown");
  });
  it("draws both tables, the notes, and both export buttons", () => {
    const html = h.view({ state: ready() });
    assert.match(html, /data-report-cities/);
    assert.match(html, /data-report-events/);
    assert.match(html, /Export cities/);
    assert.match(html, /Export events/);
    for (const n of M.PAGE_COPY.notes) assert.ok(html.includes(n.replace(/'/g, "&#x27;")), n);
    assert.ok(M.PAGE_COPY.notes.some((n) => /hosts who have not opened Explorer included/.test(n)), "says who a sign-up is");
    assert.doesNotMatch(html, /data-report-truncated/);
    assert.doesNotMatch(html, /data-report-show-all/);
  });
  it("with a city chosen: its events only, the heading names it, the city is marked and Show all has its own control", () => {
    const html = h.view({ state: ready(), cityId: "c1" });
    assert.match(html, /By event · Lagos/);
    assert.equal((html.match(/data-report-show-all=""/g) || []).length, 1);
    assert.equal((html.match(/data-report-event=/g) || []).length, 1);
    assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1, "the choice reaches the By city table");
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /data-report-show-all="" onClick=\{\(\) => onCity\(""\)\}/, "Show all clears the choice");
  });
  it("says when views do not cover the whole period, on the page and in the export, and only then", () => {
    assert.equal(M.viewsCoverageWords(DATA), "", "the server did not say: no warning");
    assert.equal(M.viewsCoverageWords({ ...DATA, viewsComplete: true, viewsSince: "2026-10-21T00:00:00Z" }), "");
    const partial = { ...DATA, viewsComplete: false, viewsSince: "2026-12-17T09:00:00+00:00" };
    assert.equal(M.viewsCoverageWords(partial),
      "Views and People shown it are counted since 17 Dec 2026, so they do not cover this whole period.");
    assert.match(M.viewsCoverageWords({ ...DATA, viewsComplete: false, viewsSince: null }), /no record of when counting began/);
    assert.doesNotMatch(h.view({ state: ready() }), /data-report-views-partial/);
    const html = h.view({ state: ready({ ...REPORT, data: partial }) });
    assert.match(html, /data-report-views-partial/);
    assert.match(html, /counted since 17 Dec 2026/);
    const labels = Object.fromEntries(M.eventCsv(partial).columns.map((c) => [c.key, c.label]));
    assert.match(labels.views, /\[not the whole period: counting began part-way through\]$/);
    assert.match(labels.appImpressions, /\[not the whole period: counting began part-way through\]$/);
    assert.doesNotMatch(labels.saves, /not the whole period/);
    assert.ok(M.eventCsv(DATA).columns.every((c) => !/not the whole period/.test(c.label)));
  });
  it("calls impressions what they are: people, each counted once a day", () => {
    const col = M.EVENT_COLUMNS.find((c) => c.key === "appImpressions");
    assert.equal(col.label, "People shown it");
    assert.match(col.csv, /counted once per person per day/);
    assert.match(M.PAGE_COPY.byEventHint, /counts each person once a day/);
  });
  it("says when more than 500 events had numbers", () => {
    const html = h.view({ state: ready({ ...REPORT, data: { ...DATA, eventsTruncated: true } }) });
    assert.match(html, /data-report-truncated/);
    assert.match(html, /Showing the 500 events with the most views\./);
  });
});

describe("#4912 ER-5 the CSV rows", () => {
  it("city export: headers say cohort or period; every row; raw numbers; never a dash", () => {
    const { columns, rows } = M.cityCsv(DATA);
    assert.deepEqual(columns.map((c) => c.key), M.CITY_COLUMNS.map((c) => c.key));
    assert.equal(columns[1].label, "New sign-ups (accounts made in the period)");
    assert.equal(columns[3].label, "Activated (of the new sign-ups)");
    assert.equal(columns[5].label, "Card views (in the period)");
    assert.deepEqual(rows.map((r) => r.city),
      ["Lagos", "Raleigh", "Springfield, United States", "Springfield, Canada", "Outside live cities", "No location yet", "Everyone"]);
    assert.equal(rows[0].signups, 1204);
    assert.equal(rows[1].signups, 0);
    assert.equal(rows[4].saves, 61);
    assert.equal(rows[5].saves, 62);
    assert.equal(rows[6].signups, 1267);
    const sparse = M.cityCsv({ cities: [{ cityId: "c", city: "Lagos" }] }).rows;
    assert.equal(sparse[0].signups, "", "an unknown count is an empty cell");
    assert.ok(!JSON.stringify(sparse).includes("—"));
  });
  it("event export: the rows on screen (the chosen city's), with the kind in words and unknown counts empty", () => {
    const all = M.eventCsv(DATA);
    assert.deepEqual(all.columns.map((c) => c.key), M.EVENT_COLUMNS.map((c) => c.key));
    assert.equal(all.rows.length, 4);
    assert.equal(all.rows[1].kind, "RSVP event");
    assert.equal(all.rows[0].views, 1500);
    assert.equal(all.rows[0].rsvps, 23);
    assert.equal(all.rows[0].tickets, 31);
    assert.equal(all.rows[3].tickets, "");
    assert.deepEqual(M.eventCsv(DATA, "c1").rows.map((r) => r.title), ["Rooftop Supper"]);
  });
  it("a title that starts like a formula is neutralised by the export", async () => {
    const { exportCsv } = await import("../lib/exportCsv.js");
    let text = "";
    const saved = { Blob: globalThis.Blob, document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    globalThis.Blob = class { constructor(parts) { text = parts.join(""); } };
    globalThis.document = { createElement: () => ({ click() {} }) };
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    try {
      const file = M.eventsExport(REPORT);
      exportCsv(file.columns, file.rows, file.name);
    } finally {
      globalThis.Blob = saved.Blob;
      globalThis.document = saved.document;
      URL.createObjectURL = saved.create;
      URL.revokeObjectURL = saved.revoke;
    }
    assert.match(text, /"'=cmd\(\)"/);
    assert.doesNotMatch(text, /\n=cmd\(\)/);
    assert.match(text.split("\n")[0], /Views \(web page views and Explorer opens, in the period\)/);
  });
  it("names the file by table, period and city", () => {
    assert.equal(M.exportName("cities", 30), "explorer_cities_30-days");
    assert.equal(M.exportName("events", 7, "New York City"), "explorer_events_7-days_new-york-city");
    assert.equal(M.exportName("events", 12), "explorer_events_7-days");
  });
  it("an export is the report on screen: its own period names the file, and one city's events carry its name", () => {
    const thirty = { ...REPORT, periodDays: 30 };
    const cities = M.citiesExport(thirty);
    assert.equal(cities.name, "explorer_cities_30-days");
    assert.equal(cities.rows.length, 7);
    const events = M.eventsExport(thirty, "c1");
    assert.equal(events.name, "explorer_events_30-days_lagos");
    assert.deepEqual(events.rows.map((r) => r.title), ["Rooftop Supper"]);
    assert.equal(M.eventsExport(thirty).name, "explorer_events_30-days");
    assert.equal(M.eventsExport(thirty).rows.length, 4);
    assert.equal(M.citiesExport(null), null);
    assert.equal(M.eventsExport({ periodDays: 7 }), null, "nothing on screen, nothing to save");
  });
});

describe("#4912 ER-6 the service", () => {
  it("asks for the chosen period, and 7 days for one the server does not store", async () => {
    calls.length = 0;
    answer = { data: REPORT, error: null };
    assert.equal(await svc.fetchExplorerReport(30), REPORT);
    await svc.fetchExplorerReport();
    await svc.fetchExplorerReport(12);
    assert.deepEqual(calls, [
      { name: "admin_explorer_report", params: { p_days: 30 } },
      { name: "admin_explorer_report", params: { p_days: 7 } },
      { name: "admin_explorer_report", params: { p_days: 7 } },
    ]);
    assert.equal(M.periodDays("90"), 90);
  });
  it("throws a refusal with its code and an empty answer as empty (never an empty report)", async () => {
    answer = { data: null, error: { code: "42501", message: "not_authorized" } };
    await assert.rejects(() => svc.fetchExplorerReport(7), (e) => e.code === "42501");
    answer = { data: null, error: null };
    await assert.rejects(() => svc.fetchExplorerReport(7), (e) => e.code === "empty");
    answer = { data: { periodDays: 7 }, error: null };
    await assert.rejects(() => svc.fetchExplorerReport(7), (e) => e.code === "empty", "an answer with no report is not a report");
  });
  it("has words for every refusal, by its code or by its message", () => {
    const w = svc.explorerReportErrorWords;
    assert.match(w({ code: "P0002" }), /first report is being prepared/);
    assert.match(w({ message: "no_snapshot" }), /first report is being prepared/);
    assert.equal(w({ code: "42501" }), "Only Mingla admins can open this report.");
    assert.equal(w({ message: "not_authorized" }), "Only Mingla admins can open this report.");
    assert.match(w({ code: "PGRST202", message: "Could not find the function public.admin_explorer_report(p_days) in the schema cache" }), /not switched on yet/);
    assert.match(w({ code: "42883" }), /not switched on yet/);
    assert.match(w({ code: "22023", message: "invalid_request" }), /7, 30 or 90/);
    assert.match(w({ code: "57014", message: "canceling statement due to statement timeout" }), /too long/);
    assert.match(w({ message: "Failed to fetch" }), /offline/);
    assert.equal(w({ message: "something odd happened" }), "something odd happened", "an unknown reason is shown as it is");
    assert.equal(w({}), "Something went wrong. Try again.");
  });
});

describe("#4912 ER-7 the page itself", () => {
  it("a report held from another period is never shown as the chosen one", () => {
    const held = ready(REPORT);
    assert.equal(M.stateForPeriod(held, 7), held, "the chosen period's own report is shown as it is");
    const waiting = M.stateForPeriod(held, 30);
    assert.equal(waiting.data, null);
    assert.equal(waiting.status, "loading");
    const failed = M.stateForPeriod({ ...held, status: "error", error: new Error("offline") }, 30);
    assert.equal(failed.data, null);
    assert.equal(failed.status, "error", "a failed switch says so; it does not keep the old period's numbers");
    assert.equal(failed.error.message, "offline");
    const html = h.view({ state: failed });
    assert.doesNotMatch(html, /<table/);
    assert.match(html, /WORDS:offline/);
    const loading = { status: "loading", data: null, error: null };
    assert.equal(M.stateForPeriod(loading, 30), loading);
  });
  it("reads once per chosen period and shows only that period's report", () => {
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /const load = useCallback\(\(\) => fetchExplorerReport\(days\), \[days\]\);/);
    assert.match(src, /const state = stateForPeriod\(useServerRead\(load\), days\);/);
    assert.match(src, /<PageHeader title=\{PAGE_COPY\.title\}/);
  });
  it("each export button saves its own table, from the report on screen", () => {
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /const save = \(file\) => \{ if \(file\) exportCsv\(file\.columns, file\.rows, file\.name\); \};/);
    assert.match(src, /const exportCities = \(\) => save\(citiesExport\(state\.data\)\);/);
    assert.match(src, /const exportEvents = \(\) => save\(eventsExport\(state\.data, cityId\)\);/);
    // [TEST-MOD #4847] the export buttons are the Owner's alone: the page hands no handler to anyone else.
    assert.match(src, /onExportCities=\{canExport \? exportCities : undefined\} onExportEvents=\{canExport \? exportEvents : undefined\}/);
    assert.match(src, /icon=\{Download\} onClick=\{onExportCities\}>\{PAGE_COPY\.exportCities\}/);
    assert.match(src, /icon=\{Download\} onClick=\{onExportEvents\}>\{PAGE_COPY\.exportEvents\}/);
  });
  // [TEST-MOD-APPROVED #4847] Seth's rule: only the Owner exports, on every Admin page. The owner gets both export
  // buttons; anyone else gets the tables with no export button at all.
  it("the Owner sees both export buttons; anyone else sees the tables and no export button", () => {
    const owner = h.view({ state: ready() });
    assert.ok(owner.includes(M.PAGE_COPY.exportCities), "owner: Export cities");
    assert.ok(owner.includes(M.PAGE_COPY.exportEvents), "owner: Export events");
    const other = h.view({ state: ready(), onExportCities: undefined, onExportEvents: undefined });
    assert.match(other, /<table/);
    assert.ok(!other.includes(M.PAGE_COPY.exportCities), "non-owner: no Export cities");
    assert.ok(!other.includes(M.PAGE_COPY.exportEvents), "non-owner: no Export events");
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /import \{ useIsOwner \} from "\.\.\/context\/AuthContext";/);
    assert.match(src, /const canExport = useIsOwner\(\);/);
  });
  it("the city choice reaches both tables and is cleared when the period changes", () => {
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /<ReportView state=\{state\} cityId=\{cityId\} onCity=\{setCityId\}/);
    assert.match(src, /<CityTable data=\{data\} selected=\{cityId\} onSelect=\{onCity\} \/>/);
    assert.match(src, /<EventTable data=\{data\} cityId=\{cityId\} \/>/);
    assert.match(src, /setDays\(Number\(e\.target\.value\)\); setCityId\(""\);/);
  });
});
