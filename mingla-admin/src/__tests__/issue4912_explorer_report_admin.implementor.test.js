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
//         "No location yet" and "Everyone"; a count the server did not send
//         is "—", a zero is "0"; two cities with one name show their country
//   ER-3  the By event table: the columns, the kind's words, the city filter
//         (any case), the empty words with and without a city
//   ER-4  the page's states: loading draws no number; a failed first read
//         says why and draws no table; a failed refresh keeps the rows; the
//         period and "Prepared" line; the 500-event notice; the chosen city
//   ER-5  the CSV rows: headers that say cohort or period, every city row
//         with the three summary rows, raw numbers, never "—"; a title that
//         starts like a formula is neutralised by lib/exportCsv
//   ER-6  the service: the right RPC and argument, a period it does not
//         store falls back to 7, a refusal or an empty answer is thrown
//         (never an empty report), and every refusal has words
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
  elsewhere: N(5),
  unknown: N(55),
  totals: N(1267, { onboarded: 800, activated: 3, cardViews: 5321, viewers: 400, saves: 77, savers: 41, rsvps: 12, tickets: 9 }),
  events: [
    { eventId: "e1", title: "Rooftop Supper", brandName: "Harmattan Club", eventType: "event", city: "Lagos", views: 1500, appImpressions: 9000, saves: 14, rsvps: 0, tickets: 31 },
    { eventId: "e2", title: "Garden Party", brandName: "Lantern Room", eventType: "rsvp", city: "raleigh", views: 20, appImpressions: 0, saves: 1, rsvps: 6, tickets: 0 },
    { eventId: "e3", title: "=cmd()", brandName: null, eventType: "trip", city: null, views: 3, appImpressions: 0, saves: 0, rsvps: 0, tickets: 0 },
  ],
  eventCount: 3, eventsTruncated: false,
};
const REPORT = { periodDays: 7, snapshotDate: "2026-12-20", asOf: "2026-12-20T00:35:04+00:00", data: DATA };
const ready = (data = REPORT) => ({ status: "ready", data, error: null, retry() {} });

describe("#4912 ER-1 route, menu and access", () => {
  it("is in the Explorer app menu right after Place pool, with its own registered icon", () => {
    const group = NAV_GROUPS.find((g) => g.label === "Explorer app");
    assert.deepEqual(group.items.map((i) => i.id), ["placepool", "explorer-report"]);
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
  it("draws every column, every city and the three summary rows, in order", () => {
    const html = h.cities({ data: DATA });
    for (const c of M.CITY_COLUMNS) assert.ok(html.includes(`>${c.label.replace("'", "&#x27;")}</th>`), c.label);
    const order = [...html.matchAll(/data-report-city="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, ["city", "city", "city", "city", "elsewhere", "unknown", "totals"]);
    assert.match(html, /Outside live cities/);
    assert.match(html, /No location yet/);
    assert.match(html, /Everyone/);
    assert.match(html, />1,204</);
    assert.match(html, />5,321</);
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
  it("only a city can be chosen, and the chosen one is marked", () => {
    const html = h.cities({ data: DATA, selected: "Lagos" });
    assert.equal((html.match(/<button/g) || []).length, 4, "one button per city; none on the summary rows");
    assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
    assert.match(html, /aria-label="Show all events, not only Lagos"/);
    assert.match(html, /aria-label="Show only events in Raleigh"/);
  });
});

describe("#4912 ER-3 the By event table", () => {
  it("draws the columns, the kind's words and every event", () => {
    const html = h.events({ data: DATA });
    for (const c of M.EVENT_COLUMNS) assert.ok(html.includes(`>${c.label.replace("'", "&#x27;")}</th>`), c.label);
    assert.equal((html.match(/data-report-event=/g) || []).length, 3);
    assert.match(html, /Rooftop Supper/);
    assert.match(html, /Harmattan Club/);
    assert.match(html, />RSVP event</);
    assert.match(html, />Trip</);
    assert.match(html, />1,500</);
    assert.match(html, />9,000</);
    assert.equal(M.kindWords("experience"), "Experience");
    assert.equal(M.kindWords("something_new"), "Event");
  });
  it("filters to one city by name, whatever the case, and says so when nothing is left", () => {
    assert.deepEqual(M.eventRows(DATA, "Raleigh").map((e) => e.eventId), ["e2"]);
    assert.deepEqual(M.eventRows(DATA, " LAGOS ").map((e) => e.eventId), ["e1"]);
    assert.deepEqual(M.eventRows(DATA, "").map((e) => e.eventId), ["e1", "e2", "e3"]);
    assert.deepEqual(M.eventRows(DATA, "Springfield"), []);
    assert.match(h.events({ data: DATA, city: "Springfield" }), /No event in this city had views, saves, RSVPs or tickets in this period\./);
    assert.match(h.events({ data: { events: [] } }), /No event had views, saves, RSVPs or tickets in this period\./);
    assert.doesNotMatch(h.events({ data: { events: [] } }), /in this city/);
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
    assert.equal(M.preparedWords(REPORT.asOf), "Prepared 20 Dec 2026, 00:35 UTC");
    assert.equal(M.periodWords({}), "");
    assert.equal(M.preparedWords("nope"), "");
    const html = h.view({ state: ready() });
    assert.match(html, /13 Dec 2026 to 19 Dec 2026 \(UTC days\) · Prepared 20 Dec 2026, 00:35 UTC/);
  });
  it("draws both tables, the notes, and both export buttons", () => {
    const html = h.view({ state: ready() });
    assert.match(html, /data-report-cities/);
    assert.match(html, /data-report-events/);
    assert.match(html, /Export cities/);
    assert.match(html, /Export events/);
    for (const n of M.PAGE_COPY.notes) assert.ok(html.includes(n.replace(/'/g, "&#x27;")), n);
    assert.doesNotMatch(html, /data-report-truncated/);
    assert.doesNotMatch(html, /Show all events/);
  });
  it("with a city chosen, the events are that city's, the heading names it and Show all is offered", () => {
    const html = h.view({ state: ready(), city: "Lagos" });
    assert.match(html, /By event · Lagos/);
    assert.match(html, /Show all events/);
    assert.equal((html.match(/data-report-event=/g) || []).length, 1);
  });
  it("says when more than 500 events had numbers", () => {
    const html = h.view({ state: ready({ ...REPORT, data: { ...DATA, eventsTruncated: true } }) });
    assert.match(html, /data-report-truncated/);
    assert.match(html, /Showing the 500 events with the most views\./);
  });
  it("the page draws the one header and resets the city when the period changes", () => {
    const src = readSrc("pages/ExplorerReportPage.jsx");
    assert.match(src, /<PageHeader title=\{PAGE_COPY\.title\}/);
    assert.match(src, /setDays\(Number\(e\.target\.value\)\); setCity\(""\);/);
    assert.match(src, /useServerRead\(load\)/);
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
    assert.equal(rows[6].signups, 1267);
    const sparse = M.cityCsv({ cities: [{ cityId: "c", city: "Lagos" }] }).rows;
    assert.equal(sparse[0].signups, "", "an unknown count is an empty cell");
    assert.ok(!JSON.stringify(sparse).includes("—"));
  });
  it("event export: the rows on screen (the chosen city's), with the kind in words", () => {
    const all = M.eventCsv(DATA);
    assert.deepEqual(all.columns.map((c) => c.key), M.EVENT_COLUMNS.map((c) => c.key));
    assert.equal(all.rows.length, 3);
    assert.equal(all.rows[1].kind, "RSVP event");
    assert.equal(all.rows[0].views, 1500);
    assert.deepEqual(M.eventCsv(DATA, "lagos").rows.map((r) => r.title), ["Rooftop Supper"]);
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
      const { columns, rows } = M.eventCsv(DATA);
      exportCsv(columns, rows, M.exportName("events", 7));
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
  it("has words for every refusal", () => {
    const w = svc.explorerReportErrorWords;
    assert.match(w({ code: "P0002", message: "no_snapshot" }), /first report is prepared tonight/);
    assert.equal(w({ code: "42501", message: "not_authorized" }), "Only Mingla admins can open this report.");
    assert.match(w({ code: "PGRST202", message: "Could not find the function public.admin_explorer_report(p_days) in the schema cache" }), /not switched on yet/);
    assert.match(w({ code: "22023", message: "invalid_request" }), /7, 30 or 90/);
    assert.match(w({ code: "57014", message: "canceling statement due to statement timeout" }), /too long/);
    assert.match(w({ message: "Failed to fetch" }), /offline/);
    assert.equal(w({}), "Something went wrong. Try again.");
  });
});
