// Issue #5023: Host city report. The words, numbers and rules of the page; no React and no network.
import { timeAgo } from "./formatters.js";

export const dollars = (micro) => `$${(Number(micro || 0) / 1_000_000).toFixed(2)}`;
export const and = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

const LIST_NAMES = { ng: "Nigeria", us: "United States", gb: "United Kingdom", fr: "France", be: "Belgium", any: "Everywhere else" };
export const listName = (key) => LIST_NAMES[key] || String(key || "").toUpperCase();
/** "NG" -> "Nigeria". */
export function countryName(code) {
  try {
    return code ? new Intl.DisplayNames(["en"], { type: "region" }).of(code) : "";
  } catch {
    return code;
  }
}
export const MAX_SEARCHES = 20;
export const MAX_PAGES = 4;
/** Ticket and social sites, whose own pages are never opened: the same hosts as city_report_platform (a test compares them). */
export const TICKET_SITES = [
  "eventbrite.com", "eventbrite.co.uk", "eventbrite.fr", "eventbrite.be", "eventbrite.ca", "eventbrite.de", "eventbrite.es", "eventbrite.ie", "posh.vip", "tix.africa",
  "jetronticket.com", "egotickets.com", "tikkets.io", "ariiyatickets.com", "fixr.co", "ticketmaster.com", "ticketmaster.co.uk", "ticketmaster.ca", "ticketmaster.fr", "ticketmaster.be",
  "axs.com", "etix.com", "luma.com", "lu.ma", "partiful.com", "dice.fm", "ra.co", "shotgun.live", "skiddle.com", "designmynight.com", "fatsoma.com", "billetweb.fr", "helloasso.com",
  "instagram.com", "facebook.com", "tiktok.com", "allevents.in", "bandsintown.com", "songkick.com", "seatgeek.com",
];
/** The day of the next weekly scan: "Monday 28 December". */
export function nextMonday(now = new Date()) {
  const ahead = (8 - now.getDay()) % 7 || (now.getHours() < 4 ? 0 : 7);
  return `Monday ${new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
}

// Cities ------------------------------------------------------------------------------------------------------------

const SCAN_WORDS = {
  queued: "Waiting to start", running: "Scanning now", prepared: "Reading results", waiting: "Reading results", done: "Up to date",
};
const ERROR_WORDS = [
  [/^search_failed:serper_4(00|02|03)/, "Search credits may have run out"],
  [/^search_/, "Search didn't answer"],
  [/^ai_/, "The AI didn't finish"],
  [/^worker_stopped/, "The scan was cut off"],
];

export const errorWords = (error) => ERROR_WORDS.find(([re]) => re.test(error || ""))?.[1] || (error ? "Something went wrong" : "");

/** What one city's row says: { kind, label, tone, detail, canRetry } */
export function cityStatus(city, overview) {
  if (city.is_on === false) return { kind: "off", label: "Off", tone: "default", detail: "Not scanned, not shown", canRetry: false };
  if (city.state === "paused") return { kind: "rest", label: "Resting", tone: "default", detail: "Wakes when a host needs it", canRetry: false };
  const scan = city.scan;
  if (!scan) return { kind: "wait", label: "Waiting to start", tone: "info", detail: "First scan", canRetry: false };
  if (scan.state === "failed") return { kind: "fail", label: "Scan failed", tone: "error", detail: errorWords(scan.error), canRetry: true };
  if (scan.state === "queued" && !overview.can_scan) {
    return { kind: "hold", label: "On hold", tone: "warning", detail: overview.scanning ? "Waits until the 1st" : "Scanning is off", canRetry: false };
  }
  if (scan.state === "done") return { kind: "done", label: SCAN_WORDS.done, tone: "success", detail: city.last_scanned_at ? `Scanned ${timeAgo(city.last_scanned_at)}` : "", canRetry: false };
  return {
    kind: "busy", label: SCAN_WORDS[scan.state] || scan.state, tone: "info", canRetry: false,
    detail: scan.error ? `Trying again. ${errorWords(scan.error)}.` : { queued: city.last_scanned_at ? "Starts within 15 minutes" : "First scan", running: "About a minute" }[scan.state] ?? "Up to an hour",
  };
}

const ORDER = { error: 0, warning: 1, info: 2, success: 3, default: 3 };
export function cityRows(overview, { search = "", filter = "all" } = {}) {
  const wanted = search.trim().toLowerCase();
  return (overview?.cities || [])
    .map((city) => ({ ...city, status: cityStatus(city, overview) }))
    .filter((city) => `${city.name} ${city.shared_with || ""} ${countryName(city.country_code)}`.toLowerCase().includes(wanted))
    .filter((city) => filter === "all" || (filter === "on" ? city.is_on : filter === "off" ? !city.is_on : needsLook(city)))
    .sort((a, b) => ORDER[a.status.tone] - ORDER[b.status.tone] || a.name.localeCompare(b.name));
}
const needsLook = (city) => ["fail", "hold"].includes(city.status.kind) || Number(city.failed_dates) > 0;
export const filterCounts = (overview) => Object.fromEntries(["all", "on", "off", "look"].map((filter) => [filter, cityRows(overview, { filter }).length]));
/** A scan that ends within a minute or two, so the page looks again by itself. */
export const isBusy = (overview) => cityRows(overview).some((city) => city.status.kind === "busy" && ["queued", "running"].includes(city.scan.state));

const ORIGIN = { launched: "Launch city", host: "Opened by a host", admin: "Added by Mingla" };
export const originWords = (city) => `${ORIGIN[city.origin] || ""}${city.shared_with ? `, shared with ${city.shared_with}` : ""}`;
export const cityAndShared = (city) => and([city.name, ...String(city.shared_with || "").split(", ").filter(Boolean)]);

export function spendNotice(overview) {
  if (!overview.scanning) return "Scanning is off for every city. Reports stay as they are until you turn it back on.";
  if (!overview.can_scan) return `This month's ${dollars(overview.cap_microusd)} limit is reached. Scans start again on the 1st. Hosts still see the last reports.`;
  return overview.can_check_dates ? "" : "One-off date checks wait until the 1st. Monday scans carry on.";
}

export function scanNowState(city, overview) {
  const kind = cityStatus(city, overview).kind;
  if (!city.is_on) return { can: false, words: "Turn the report on first." };
  if (kind === "busy" || kind === "wait") return { can: false, words: "A scan is on its way." };
  if (!overview.scanning) return { can: false, words: "Scanning is off." };
  if (!overview.can_scan) return { can: false, words: "This month's limit is reached." };
  if (city.scanned_today) return { can: false, words: "Done for today. You can scan again tomorrow." };
  return { can: true, words: "About 2 cents. Once a day." };
}

// Site lists ----------------------------------------------------------------------------------------------------------

/** The same sum as city_report_count: whole-web searches, each site's own, and the ones small sites share. */
export function searchCount({ general_searches: general, shared_searches: shared }, sites) {
  const small = sites.filter((site) => !site.searches).length;
  return general + sites.reduce((sum, site) => sum + site.searches, 0) + (small ? Math.max(shared, Math.ceil(small / 5)) : 0);
}
/** Searches, one more to find pages, and the AI reading, over the Mondays of a month. */
export const centsAMonth = (searches) => Math.round((searches * 0.1 + 0.4) * 4.33);
export const searchesWords = (count, isCity) => `${count} searches a scan${isCity ? `, about ${centsAMonth(count)} cents a month` : ""}`;

export const foundWords = (site, city) =>
  !city?.recent_scans ? "" : site.events ? `${site.events} ${site.events === 1 ? "event" : "events"} in the last 4 weeks` : "Found nothing in the last 4 weeks";

/** "https://www.allevents.in/abuja?x=1" -> "allevents.in", or "" when it is not an address. */
export function siteAddress(text) {
  const host = String(text || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#:]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(host) && host.length <= 80 ? host : "";
}
export function siteProblem(text, sites) {
  const host = siteAddress(text);
  if (!host) return "That isn't a site address. Paste a link, such as allevents.in.";
  if (/(^|\.)(usemingla\.com|mingla\.[a-z]+)$/.test(host)) return "Mingla events are always included, so there's nothing to add.";
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return "Every search already goes through Google. Paste the site itself.";
  return sites.some((site) => site.host === host) ? `${host} is already on this list.` : "";
}

/** A pasted page link as it is stored, or "". */
export function pageLink(text) {
  try {
    const url = new URL(String(text || "").trim().replace(/^(http:\/\/)?(?!https?:\/\/)/i, "https://"));
    return siteAddress(url.hostname) && url.protocol === "https:" && !url.port && !url.username ? `https://${url.hostname}${url.pathname}${url.search}` : "";
  } catch {
    return "";
  }
}
export function pageProblem(text, pages, knownSites) {
  const link = pageLink(text);
  if (!link) return "That isn't a page link. Paste the full link.";
  const host = siteAddress(link);
  if (knownSites.has(host)) return "That's a ticket or social site, and we never open their pages. Add it under Sites to search.";
  if (link.length > 300) return "That link is too long. Try the page's shorter address.";
  if (pages.includes(link)) return "That page is already on the list.";
  return pages.length >= MAX_PAGES ? `${MAX_PAGES} pages is the most a city can have. Remove one first.` : "";
}
const PAGE_WORDS = [
  [/^page_refused/, "We never open this kind of site"], [/^page_not_allowed/, "This site doesn't allow its page to be read"], [/^page_http_4(04|10)/, "This page isn't there any more"],
  [/^page_empty/, "There was no text to read on this page"], [/^page_not_text/, "This link isn't a web page"], [/^page_elsewhere/, "This page is about another place"], [/^page_too_slow/, "This page took too long to open"], [/^page_unread/, "This page opened, but its events couldn't be read this time"],
];
export const pageReadWords = (error) => `${PAGE_WORDS.find(([re]) => re.test(error))?.[1] || "This page didn't open"}. The scan carried on without it.`;
export const shortLink = (link) => String(link).replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");

/** What a try found: is the site worth adding, and why. */
export function tryWords(site, place, result) {
  const found = result.found ?? result.events.length;
  const good = found >= 3 || (found === 2 && result.results <= 6);
  if (!found) {
    return { good: false, title: "Not much here", text: result.results ? `None of the ${result.results} results from ${site} is an event in ${place} in the next four weeks.` : `Nothing from ${site} came up for ${place}.` };
  }
  const events = `${found} ${found === 1 ? "event" : "events"} in ${place} in the next four weeks, from ${result.results} ${result.results === 1 ? "result" : "results"} on ${site}.`;
  return good ? { good, title: "Worth adding", text: events } : { good, title: "Not much here", text: `Only ${events}` };
}

// Changes ----------------------------------------------------------------------------------------------------------

function siteChanges(before, after) {
  const was = new Map((before || []).map((site) => [site.host, site]));
  const now = new Map((after || []).map((site) => [site.host, site]));
  return [
    ...[...now.values()].filter((site) => !was.has(site.host)).map((site) => `added ${site.name}`),
    ...[...was.values()].filter((site) => !now.has(site.host)).map((site) => `removed ${site.name}`),
    ...[...now.values()].filter((site) => was.has(site.host) && was.get(site.host).searches !== site.searches)
      .map((site) => `set ${site.name} to ${site.searches ? `${site.searches} ${site.searches === 1 ? "search" : "searches"}` : "be checked with others"}`),
  ];
}
const sentence = (parts, place) => {
  const text = parts.length > 3 ? `${parts.slice(0, 2).join(", ")} and ${parts.length - 2} more` : and(parts);
  return `${place}: ${text || "changed the sites"}`;
};

export function changeWords(change) {
  const { kind, before, after, city } = change;
  if (kind === "undo") return `Undid: ${changeWords({ ...change, ...change.undid, undid: null })}`;
  if (kind === "visible") return after ? "Showed the report to hosts" : "Hid the report from hosts";
  if (kind === "scanning") return after ? "Turned scanning on" : "Stopped every scan";
  if (kind === "on") return `${after ? "Turned on" : "Turned off"} ${city}`;
  if (kind === "added") return `Added ${city}`;
  if (kind === "list") return sentence(siteChanges(before, after), `${listName(change.list)} list`);
  const parts = [];
  if (before?.sites && after?.sites) parts.push(...siteChanges(before.sites, after.sites));
  else if (before?.sites) parts.push(`went back to the ${listName(after?.list)} list`);
  else if (after?.sites) parts.push("got its own site list");
  parts.push(...(after?.pages || []).filter((page) => !before?.pages?.includes(page)).map((page) => `added the page ${shortLink(page)}`));
  parts.push(...(before?.pages || []).filter((page) => !after?.pages?.includes(page)).map((page) => `removed the page ${shortLink(page)}`));
  return sentence(parts, city);
}
export const changedBy = (change) => (change.mine ? "You" : change.by || "Mingla");

// Refusals ----------------------------------------------------------------------------------------------------------

const REFUSALS = [
  [/city_report_changed/, "Someone else changed this first. Look at how it stands now, then try again."],
  [/city_report_bad_site/, "One of the sites isn't a site address."],
  [/city_report_duplicate_site/, "A site is on the list twice."],
  [/city_report_too_many_tries/, "That's 40 tries today, the most we allow. Try again tomorrow."],
  [/city_report_too_many/, `That's more than ${MAX_SEARCHES} searches. Lower one site, or check it with others.`],
  [/city_report_bad_page/, "One of the pages can't be used. It has to be a full https link, and never a ticket or social site."],
  [/city_report_scanned_today/, "This city was already scanned today. You can scan again tomorrow."],
  [/city_report_scanning/, "A scan is already on its way."],
  [/city_report_off/, "This city's report is off. Turn it on first."],
  [/city_report_no_money/, "There isn't enough left this month. What's left is kept for the Monday scans."],
  [/city_report_near/, "This city is close enough to share a report that already exists."],
  [/city_report_not_found/, "That's no longer there. Reload the page."],
];
export function cityReportErrorWords(error) {
  const message = String(error?.message || "");
  if (error?.code === "42501") return "Only Mingla admins can open or change this.";
  if (error?.code === "PGRST202" || /could not find the function/i.test(message)) return "City report needs its database update first.";
  if (/city_report_near/.test(message) && error?.details) return `This city shares ${error.details}'s report.`;
  const refusal = REFUSALS.find(([re]) => re.test(message));
  if (refusal) return refusal[1];
  if (/failed to fetch|network/i.test(message)) return "You look offline. Check your connection and try again.";
  return "The server didn't answer. Try again.";
}
/** What is being edited. A part nobody touched stays null, so saving it can never bring back an older copy of it. */
export const draftWith = (draft, rev, next) => ({ sites: null, pages: null, rev, ...draft, ...next });

export const isStale = (error) => /city_report_changed/.test(String(error?.message || ""));
