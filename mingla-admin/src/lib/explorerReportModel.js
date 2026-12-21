// #4912 bundle B — Admin › Explorer app › City and event report: the page's
// words, columns and small rules. Pure module (no React, no Supabase) so the
// node tests can hold it to the server's contract
// (supabase/migrations/20290310004912_issue_4912_city_event_report.sql).
//
// The server sends counts; a count it did not send is shown as "—", never 0.

export const PERIODS = Object.freeze([
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
]);

/** A period the server stores, else 7. */
export function periodDays(days) {
  return PERIODS.some((p) => p.value === Number(days)) ? Number(days) : 7;
}

// `csv` is the header a spreadsheet gets: it says which numbers are about the
// people who signed up in the period and which are everything done in it.
export const CITY_COLUMNS = Object.freeze([
  { key: "city", label: "City", csv: "City (where the person is)" },
  { key: "signups", label: "New sign-ups", csv: "New sign-ups (accounts made in the period)", numeric: true },
  { key: "onboarded", label: "Finished onboarding", csv: "Finished onboarding (of the new sign-ups)", numeric: true },
  { key: "activated", label: "Activated", csv: "Activated (of the new sign-ups)", numeric: true },
  { key: "viewers", label: "People viewing", csv: "People who viewed a card (in the period)", numeric: true },
  { key: "cardViews", label: "Card views", csv: "Card views (in the period)", numeric: true },
  { key: "savers", label: "People saving", csv: "People who saved (in the period)", numeric: true },
  { key: "saves", label: "Saves", csv: "Saves (in the period, still saved)", numeric: true },
  { key: "rsvps", label: "I'm going", csv: "I'm going RSVPs (in the period)", numeric: true },
  { key: "tickets", label: "Tickets", csv: "Tickets (in the period)", numeric: true },
]);

export const EVENT_COLUMNS = Object.freeze([
  { key: "title", label: "Event", csv: "Event" },
  { key: "brandName", label: "Host", csv: "Host" },
  { key: "kind", label: "Kind", csv: "Kind" },
  { key: "city", label: "City", csv: "City (where the event is)" },
  { key: "views", label: "Views", csv: "Views (web page views and Explorer opens, in the period)", numeric: true },
  { key: "appImpressions", label: "People shown it", csv: "People shown the card in Explorer, counted once per person per day (in the period)", numeric: true },
  { key: "saves", label: "Saves", csv: "Saves (in the period, still saved)", numeric: true },
  { key: "rsvps", label: "I'm going", csv: "I'm going RSVPs (in the period)", numeric: true },
  { key: "tickets", label: "Tickets", csv: "Tickets (in the period)", numeric: true },
]);

const NUMBER_KEYS = CITY_COLUMNS.filter((c) => c.numeric).map((c) => c.key);
const DAY = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
const PARTIAL_HEADER = " [not the whole period: counting began part-way through]";

export const ROW_LABELS = Object.freeze({
  elsewhere: "Outside live cities",
  unknown: "No location yet",
  totals: "Everyone",
});

export const KIND_WORDS = Object.freeze({ event: "Event", rsvp: "RSVP event", experience: "Experience", trip: "Trip" });

export function kindWords(eventType) {
  return KIND_WORDS[eventType] || "Event";
}

/** A count for the screen: "1,204", "0", or "—" when the server sent none. */
export function countWords(value) {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US") : "—";
}

/** A count for a spreadsheet: the number itself, or empty (never "—"). */
function countCell(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  return Number.isFinite(n) ? n : "";
}

function numbersOf(source) {
  const out = {};
  for (const k of NUMBER_KEYS) out[k] = source ? source[k] ?? null : null;
  return out;
}

/**
 * The By city table's rows, in order: each live city, then people outside
 * every live city, people with no location, and everyone. `kind` is "city",
 * "elsewhere", "unknown" or "totals"; only a city row can filter the events.
 */
export function cityRows(data) {
  if (!data) return [];
  const cities = Array.isArray(data.cities) ? data.cities : [];
  const rows = cities.map((c) => ({
    kind: "city",
    cityId: c.cityId || "",
    key: `city:${c.cityId || c.city}`,
    city: c.city || "Unnamed city",
    country: c.country || "",
    ...numbersOf(c),
  }));
  rows.push({ kind: "elsewhere", key: "elsewhere", city: ROW_LABELS.elsewhere, country: "", ...numbersOf(data.elsewhere) });
  rows.push({ kind: "unknown", key: "unknown", city: ROW_LABELS.unknown, country: "", ...numbersOf(data.unknown) });
  rows.push({ kind: "totals", key: "totals", city: ROW_LABELS.totals, country: "", ...numbersOf(data.totals) });
  return rows;
}

/** City names more than one listed city has: those rows show their country. */
export function repeatedCityNames(data) {
  const seen = new Map();
  for (const c of Array.isArray(data?.cities) ? data.cities : []) {
    const k = String(c.city || "").trim().toLowerCase();
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
}

/** "Lagos", or "Springfield, United States" when two listed cities share the name. */
export function cityNameWords(row, repeated) {
  if (row.kind !== "city") return row.city;
  return repeated && repeated.has(String(row.city).trim().toLowerCase()) && row.country ? `${row.city}, ${row.country}` : row.city;
}

/** The listed city with this id's name ("" when it is not listed). */
export function cityNameOf(data, cityId) {
  if (!cityId) return "";
  const hit = (Array.isArray(data?.cities) ? data.cities : []).find((c) => c.cityId === cityId);
  return hit ? hit.city || "" : "";
}

/**
 * The By event rows, optionally only the events in one live city. The match is
 * by the city's id, which the server gives an event by the same rule it gives
 * a person's city (never by comparing names).
 */
export function eventRows(data, cityId = "") {
  const rows = Array.isArray(data?.events) ? data.events : [];
  const kept = cityId ? rows.filter((e) => e.cityId === cityId) : rows;
  return kept.map((e) => ({
    eventId: e.eventId,
    title: e.title || "Untitled",
    brandName: e.brandName || "",
    kind: kindWords(e.eventType),
    cityId: e.cityId || "",
    city: e.city || "",
    views: e.views ?? null,
    appImpressions: e.appImpressions ?? null,
    saves: e.saves ?? null,
    rsvps: e.rsvps ?? null,
    tickets: e.tickets ?? null,
  }));
}

/** What the By event table says when it has no rows. */
export function noEventsWords(data, cityId = "") {
  if (!cityId) return PAGE_COPY.noEvents;
  return data?.eventsTruncated ? PAGE_COPY.noEventsInCityTruncated : PAGE_COPY.noEventsInCity;
}

/** { columns, rows } for lib/exportCsv: the By city table, every row. */
export function cityCsv(data) {
  const repeated = repeatedCityNames(data);
  return {
    columns: CITY_COLUMNS.map((c) => ({ key: c.key, label: c.csv })),
    rows: cityRows(data).map((r) => {
      const out = { city: cityNameWords(r, repeated) };
      for (const k of NUMBER_KEYS) out[k] = countCell(r[k]);
      return out;
    }),
  };
}

/** "Views and People shown it are counted since 17 Dec 2026, so they do not cover this whole period.", or "". */
export function viewsCoverageWords(data) {
  if (!data || data.viewsComplete !== false) return "";
  // new Date(null) is 1970, not "unknown": check for a value first.
  const since = data.viewsSince ? new Date(data.viewsSince) : null;
  if (!since || Number.isNaN(since.getTime())) return PAGE_COPY.viewsUnknownSince;
  return `Views and People shown it are counted since ${since.toLocaleDateString("en-GB", DAY)}, so they do not cover this whole period.`;
}

/** { columns, rows } for lib/exportCsv: the By event rows on screen. */
export function eventCsv(data, cityId = "") {
  // A spreadsheet has no page note: the two counted-from-a-date columns say so in their header.
  const partial = viewsCoverageWords(data) ? PARTIAL_HEADER : "";
  return {
    columns: EVENT_COLUMNS.map((c) => ({
      key: c.key,
      label: partial && (c.key === "views" || c.key === "appImpressions") ? `${c.csv}${partial}` : c.csv,
    })),
    rows: eventRows(data, cityId).map((r) => ({
      ...r,
      views: countCell(r.views),
      appImpressions: countCell(r.appImpressions),
      saves: countCell(r.saves),
      rsvps: countCell(r.rsvps),
      tickets: countCell(r.tickets),
    })),
  };
}


/** "13 Dec 2026 to 19 Dec 2026 (UTC days)": the period's first and last full day. */
export function periodWords(data) {
  const from = new Date(data?.from);
  const to = new Date(data?.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return "";
  const last = new Date(to.getTime() - 24 * 60 * 60 * 1000);
  return `${from.toLocaleDateString("en-GB", DAY)} to ${last.toLocaleDateString("en-GB", DAY)} (UTC days)`;
}

/** "Prepared 20 Dec 2026, 00:35 UTC": when the stored report was made. */
export function preparedWords(asOf) {
  const at = new Date(asOf);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return `Prepared ${at.toLocaleDateString("en-GB", DAY)}, ${time} UTC`;
}

/** A file name: "explorer_cities_7-days", or "explorer_events_7-days_lagos" for one city. */
export function exportName(kind, days, cityName = "") {
  const slug = String(cityName || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `explorer_${kind}_${periodDays(days)}-days${slug ? `_${slug}` : ""}`;
}

/**
 * The read's state for the period now chosen. A report held from another
 * period is not shown as this one: until the new read lands the page is
 * loading, and if that read fails the page says so instead of keeping the old
 * period's numbers under the new period's name.
 */
export function stateForPeriod(state, days) {
  const held = state?.data;
  if (!held || Number(held.periodDays) === periodDays(days)) return state;
  return { ...state, data: null, status: state.status === "error" ? "error" : "loading" };
}

/** The By city export of the report on screen: its own period names the file. */
export function citiesExport(report) {
  if (!report?.data) return null;
  return { ...cityCsv(report.data), name: exportName("cities", report.periodDays) };
}

/** The By event export of the rows on screen (one city's when one is chosen). */
export function eventsExport(report, cityId = "") {
  if (!report?.data) return null;
  return { ...eventCsv(report.data, cityId), name: exportName("events", report.periodDays, cityNameOf(report.data, cityId)) };
}

export const PAGE_COPY = Object.freeze({
  title: "City and event report",
  description: "What explorers did, by the city they are in and by event. Prepared once a day; staff and test accounts are left out.",
  byCity: "By city",
  byCityHint: "The city is where the person is: the city they chose, or their last location. Click a city to see the events in it.",
  byEvent: "By event",
  byEventHint: "The city here is where the event is. Views are anonymous: web page views plus opens in Explorer, by the host's local day. People shown it counts each person once a day.",
  viewsUnknownSince: "Views and People shown it may not cover this whole period: there is no record of when counting began.",
  notes: Object.freeze([
    "New sign-ups, Finished onboarding and Activated are about accounts made in the period. Everything else is what anyone did in the period.",
    "New sign-ups counts every new account, hosts who have not opened Explorer included.",
    "Activated stays at 0 until the Explorer release that records it is on phones.",
    "Card views are deck cards swiped (places and curated cards). Event views are in the By event table.",
    "Saves count cards a person saved for themselves in the period and still has saved. Saves a group confirms on a shared board are not counted yet.",
    "Sign-ups by event are not shown: nothing records which event a sign-up came from.",
  ]),
  noEvents: "No event had views, saves, RSVPs or tickets in this period.",
  noEventsInCity: "No event in this city had views, saves, RSVPs or tickets in this period.",
  noEventsInCityTruncated: "None of the 500 most-viewed events are in this city. Events with fewer views are not listed, so this city may still have some.",
  stale: "This report is out of date: the last daily run did not finish. The numbers below are the last ones prepared.",
  truncated: "Showing the 500 events with the most views. More events had numbers in this period.",
  exportCities: "Export cities",
  exportEvents: "Export events",
  showAll: "Show all events",
});
