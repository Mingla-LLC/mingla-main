// Issue #4130 (Wave 0) — where every admin address goes after the menu moved
// from 40 entries to 26 pages.
//
// Pure module: no React, no Supabase. App.jsx, the menu, the page hubs and
// useHashQuery all read it, and a plain node test runs it.
//
//   - RETIRED_PAGE_REDIRECTS: an old page id and the page (and tab) that now
//     holds it. Old bookmarks and in-app links keep working: the address is
//     rewritten in place, its other query values kept, before any page is
//     chosen.
//   - PAGE_HUB_TABS: the pages that, until their own wave rebuilds them, show
//     the existing pages they replace as tabs. `hosts` is the old page id the
//     tab shows; who may see a tab is that old page's access (lib/access.js).

import { hashPageId, hashSearch } from "./crmUrl.js";
import { bookingRedirectHash, formsRedirectHash, gradingRedirectHash, workLinkRedirectHash } from "./flowsModel.js";
import { COMMUNICATIONS_TAB_PAGES, RETIRED_TAB_REDIRECTS, consoleRedirectFallback, consoleRedirectHash, sentPushesRedirectHash, supportPageRedirectHash } from "./supportCommunityTabs.js";

/** The query value a hub uses to say which tab is open. */
export const HUB_TAB_PARAM = "tab";

// Old page id -> { page, tab }. `tab` is optional (the page's first tab).
// #4130 Wave 6: Support and Community are real pages now. The old
// Community & Support console (community-support) is retired too, but its
// tab decides which page it lands on, so it is not in this map: see
// SPLIT_PAGE_REDIRECTS below.
export const RETIRED_PAGE_REDIRECTS = Object.freeze({
  drafts: Object.freeze({ page: "work-board" }),
  users: Object.freeze({ page: "people", tab: "explorers" }),
  "business-people": Object.freeze({ page: "people", tab: "hosts" }),
  "business-brands": Object.freeze({ page: "brands", tab: "brands" }),
  "brand-sites": Object.freeze({ page: "brands", tab: "websites" }),
  "business-venues": Object.freeze({ page: "brands", tab: "venues" }),
  // #4711: Venue claims is its own page again (#/claims, in the menu); the
  // Brands tab address moves there (TAB_PAGE_REDIRECTS below).
  // #4847 S1 (E2, E4): Hosts and creators, its Creators and Locals pages and
  // the Leads list live in Work › Pipeline now. `params` are set on the new
  // address; `keepTab` keeps the old address's own tab (hosts or creators).
  // A link that named a card (`card=<id>`) opens it as a panel there.
  outreach: Object.freeze({ page: "work-board", params: Object.freeze({ view: "pipeline" }), tab: "hosts", keepTab: Object.freeze(["hosts", "creators"]) }),
  hosts: Object.freeze({ page: "work-board", params: Object.freeze({ view: "pipeline" }), tab: "hosts" }),
  creators: Object.freeze({ page: "work-board", params: Object.freeze({ view: "pipeline" }), tab: "creators" }),
  "program-creators": Object.freeze({ page: "work-board", params: Object.freeze({ view: "pipeline" }), tab: "creators" }),
  "program-locals": Object.freeze({ page: "work-board", params: Object.freeze({ view: "pipeline" }), tab: "locals" }),
  // #4847 M60 (D-2): the Leads list is retired; Flows › Responses is the one lead list. The beta programme is retired.
  inbound: Object.freeze({ page: "flows", params: Object.freeze({ tab: "responses" }) }),
  leads: Object.freeze({ page: "flows", params: Object.freeze({ tab: "responses" }) }),
  "beta-leads": Object.freeze({ page: "flows", params: Object.freeze({ tab: "responses" }) }),
  "tool-leads": Object.freeze({ page: "flows", params: Object.freeze({ tab: "responses" }) }),
  "launch-cities": Object.freeze({ page: "placepool", tab: "cities" }),
  signals: Object.freeze({ page: "placepool", tab: "pipeline" }),
  // #4130 (Wave 4b): the Deck tuner is now an action on a place in Browse and map.
  "deck-tuner": Object.freeze({ page: "placepool", tab: "browse" }),
  // #4276: Intelligence runs are part of the Place pool pipeline again (it was
  // wrongly treated as a retired research tool and parked read-only in Settings).
  "place-intelligence-trial": Object.freeze({ page: "placepool", tab: "pipeline" }),
  "stripe-mode": Object.freeze({ page: "platform-health", tab: "stripe" }),
  "api-health": Object.freeze({ page: "platform-health", tab: "providers" }),
  "queue-health": Object.freeze({ page: "platform-health", tab: "queue" }),
  // #4383: `email` is no longer here: #/email is the Communications Email
  // screen again, so old #3720 Email bookmarks open it directly.
  // #4130 + #3872: the old one-page "Creator gigs" queue was split into the
  // Creator Program pages; its bookmarks open Disputes, which it mostly held.
  "gig-queue": Object.freeze({ page: "program-disputes" }),
  // #4255 W4: Notifications is the Messages full page now (old email links).
  notifications: Object.freeze({ page: "messages" }),
});

// Retired page id -> the function that works out its new address from the
// whole old one (#4130 Wave 6: the Community & Support console's tab picks
// the page; lib/supportCommunityTabs.js). #4420: Community and the Roadmap
// screen are retired too; Community's tab picks the page the same way. #4931:
// every Roadmap and Announcements address opens Push on Sent.
const SPLIT_PAGE_REDIRECTS = Object.freeze({
  "community-support": consoleRedirectHash,
  community: consoleRedirectHash,
  roadmap: sentPushesRedirectHash,
  announcements: sentPushesRedirectHash,
  // #4677: the Support page is retired. Its inbox is the Support panel in
  // Work, People and roles is in Team and roles. (Its Email, Blog and Links
  // tabs still go to their screens: TAB_PAGE_REDIRECTS runs first.)
  support: supportPageRedirectHash,
  // #4847 S4: Forms became Flows; Grading's tabs are Flows tabs (Host types,
  // Question sets, Results, Responses); Booking is Flows › Calendars. The
  // address is rewritten in place (lib/flowsModel.js), ids and other values kept.
  forms: formsRedirectHash,
  grading: gradingRedirectHash,
  booking: bookingRedirectHash,
});

function splitRedirectFor(pageId) {
  return typeof pageId === "string" && Object.hasOwn(SPLIT_PAGE_REDIRECTS, pageId)
    ? SPLIT_PAGE_REDIRECTS[pageId]
    : null;
}

// Hub page id -> its tabs, in order. The first tab is the default.
export const PAGE_HUB_TABS = Object.freeze({
  // #4847: Hosts and creators is no longer a hub (Work › Pipeline holds both).
  // #4130 Wave 3: People and Brands are real pages now (PeoplePage,
  // BrandsPage), not hubs. Their tab values above stay valid addresses:
  // People reads explorers/hosts/..., Brands opens websites/venues/claims as
  // the tools folded inside it (lib/peopleSegments.js BRAND_TOOL_TABS).
  // #4130 (Wave 4b): Place pool, Platform health, Settings and Team and
  // roles are real pages now (PlacePoolPage, PlatformHealthPage, SettingsPage,
  // AdminPage), not hubs. Their tab values stay valid addresses: each page
  // reads its own (lib/systemPages.js PLACE_POOL_TABS, TEAM_TABS,
  // PLATFORM_HEALTH_SECTIONS, SETTINGS_SECTIONS).
});

/** The redirect for an old page id, or null. Never resolves inherited keys. */
export function redirectFor(pageId) {
  return typeof pageId === "string" && Object.hasOwn(RETIRED_PAGE_REDIRECTS, pageId)
    ? RETIRED_PAGE_REDIRECTS[pageId]
    : null;
}

// A tab of a live page that became its own page again (#4130, Seth's call:
// Careers is its own menu item). page -> tab -> new page. The page itself is
// not retired: only an address naming that tab moves.
// #4383: Email, Blog and Links page left Support for their own
// Communications screens (lib/supportCommunityTabs.js COMMUNICATIONS_TAB_PAGES
// is the one list). #4420: Community is a retired page now, so its tabs are
// redirected by SPLIT_PAGE_REDIRECTS above.
function communicationsTabsOn(pageTabIds) {
  return Object.freeze(Object.fromEntries(pageTabIds.map((tab) => [tab, COMMUNICATIONS_TAB_PAGES[tab]])));
}

export const TAB_PAGE_REDIRECTS = Object.freeze({
  admin: Object.freeze({ careers: "careers" }),
  // #4711: #/brands?tab=claims opens the Venue claims page.
  brands: Object.freeze({ claims: "claims" }),
  support: communicationsTabsOn(["email", "blog", "links"]),
});

function tabRedirect(hash) {
  const page = hashPageId(hash);
  if (typeof page !== "string" || !Object.hasOwn(TAB_PAGE_REDIRECTS, page)) return null;
  let params;
  try {
    params = new URLSearchParams(hashSearch(hash));
  } catch {
    return null;
  }
  const tab = params.get(HUB_TAB_PARAM);
  const tabs = TAB_PAGE_REDIRECTS[page];
  if (!tab || !Object.hasOwn(tabs, tab)) return null;
  params.delete(HUB_TAB_PARAM);
  const query = params.toString();
  return `#/${tabs[tab]}${query ? `?${query}` : ""}`;
}

/**
 * The address an old address now lives at, or null when it is not retired.
 *   "#/business-venues?venueId=v1" -> "#/brands?tab=venues&venueId=v1"
 * Every other query value is kept; the old address's own `tab` (if any) gives
 * way to the new one, since it named a tab of a page that no longer exists.
 */
export function redirectHash(hash) {
  // #4847 S4: a booking invite's link to a response or to Demos to link.
  const invite = workLinkRedirectHash(hash);
  if (invite) return invite;
  const moved = tabRedirect(hash);
  if (moved) return moved;
  const split = splitRedirectFor(hashPageId(hash));
  if (split) return split(hash);
  const target = redirectFor(hashPageId(hash));
  if (!target) return null;
  let params;
  try {
    params = new URLSearchParams(hashSearch(hash));
  } catch {
    params = new URLSearchParams();
  }
  const oldTab = params.get(HUB_TAB_PARAM);
  params.delete(HUB_TAB_PARAM);
  const next = new URLSearchParams();
  // #4847: fixed values for the new address first (view=pipeline, a filter).
  for (const [key, value] of Object.entries(target.params || {})) { next.set(key, value); params.delete(key); }
  const tab = target.keepTab && oldTab && target.keepTab.includes(oldTab) ? oldTab : target.tab;
  if (tab) next.set(HUB_TAB_PARAM, tab);
  // #4847 S14: an old `card=<id>` opens that card as a workspace panel.
  const card = params.get("card");
  if (target.page === "work-board" && card && /^[0-9a-f-]{36}$/i.test(card)) {
    params.delete("card");
    const kind = tab === "creators" ? "creator" : "host";
    const panels = params.get("panels");
    params.delete("panels");
    next.set("panels", [panels, `${kind}:${card.toLowerCase()}`].filter(Boolean).join(","));
  }
  // #4847 M60: an old Creator Program record (`creatorId=<id>`) opens that member's panel on the Creators board.
  const creator = params.get("creatorId");
  if (target.page === "work-board" && creator && /^[0-9a-f-]{36}$/i.test(creator)) {
    params.delete("creatorId");
    const panels = params.get("panels");
    params.delete("panels");
    next.set("panels", [panels, `program-creator:${creator.toLowerCase()}`].filter(Boolean).join(","));
  }
  for (const [key, value] of params) next.append(key, value);
  const query = next.toString();
  return `#/${target.page}${query ? `?${query}` : ""}`;
}

/**
 * #4420 — where an old address goes instead when the person may not open the
 * page redirectHash sends it to, or null (then the usual refusal applies).
 *   "#/roadmap?card=1"        -> "work-board" (when Push is refused, #4677)
 */
export function redirectFallback(hash) {
  const page = hashPageId(hash);
  // #4420 rework 4 (F6): these addresses open Push, else the Work board.
  if (page === "roadmap" || page === "announcements") return RETIRED_TAB_REDIRECTS[page].fallback;
  if (page !== "community" && page !== "community-support") return null;
  return consoleRedirectFallback(hash);
}

/** Was this page id retired into another page? */
export function isRetiredPageId(pageId) {
  return redirectFor(pageId) !== null || splitRedirectFor(pageId) !== null;
}

/** The tabs of a hub page, or null when the page is not a hub. */
export function hubTabs(pageId) {
  return typeof pageId === "string" && Object.hasOwn(PAGE_HUB_TABS, pageId) ? PAGE_HUB_TABS[pageId] : null;
}

/**
 * The tab id an address asks a hub for, or "" when it names none. An old
 * address that redirects into this hub counts as naming its tab, so a hub that
 * is already on screen follows an in-page link before App rewrites it.
 */
export function hubTabFromHash(hash, hubId) {
  const resolved = redirectHash(hash) ?? hash;
  if (hashPageId(resolved) !== hubId) return "";
  try {
    return new URLSearchParams(hashSearch(resolved)).get(HUB_TAB_PARAM) || "";
  } catch {
    return "";
  }
}

/** The address of one tab of a hub. */
export function hubTabHash(hubId, tabId) {
  return `#/${hubId}?${HUB_TAB_PARAM}=${encodeURIComponent(tabId)}`;
}

/**
 * The query string a hosted page sees, with the hub's own `tab` taken out, or
 * null when the address belongs to neither the hub nor the hosted page.
 * `alias` is { page, tab, hosts } (see pages/HostsAndCreatorsHub.jsx).
 */
export function hostedSearch(hash, alias) {
  const page = hashPageId(hash);
  if (page !== alias.page && page !== alias.hosts) return null;
  let params;
  try {
    params = new URLSearchParams(hashSearch(hash));
  } catch {
    return "";
  }
  params.delete(HUB_TAB_PARAM);
  return params.toString();
}

/** The address a hosted page writes for its own query string. */
export function hostedHash(alias, search) {
  const value = typeof search === "string" ? search : "";
  return `${hubTabHash(alias.page, alias.tab)}${value ? `&${value}` : ""}`;
}
