// Issue #4130 (Wave 6) — the old Community & Support console became two pages,
// Support and Community. Issue #4420 retired Community and the Roadmap screen:
// Support keeps the inbox and People and roles; the Feature guide is its own
// Communications screen; what hosts suggest and report becomes a ticket on the
// Work board.
//
// Issue #4383 — what we TELL hosts and explorers (Email, Blog, Links page,
// Announcements) has its own Communications screens. COMMUNICATIONS_TAB_PAGES
// below is how an old tab address finds its new screen.
//
// Pure module: no React, no Supabase. The Support page, the address redirects
// in lib/adminRoutes.js and the plain node / Deno tests all read it.
//
// Every redirect below is data: delete a row and old bookmarks, email alerts
// and Work links to that tab land on the wrong page (the #4420 redirect test
// walks every row).

/**
 * The Support page's tabs. #4677: the Support page is retired. Support lives
 * in Work (the Support panel, #/work-board?support=open) and support roles in
 * Company > Team and roles (#/admin), so the page has no tabs left; its old
 * tab addresses redirect through RETIRED_TAB_REDIRECTS below.
 */
export const SUPPORT_PAGE_TABS = Object.freeze([]);

/**
 * #4383 — an old Support / Community / console tab id -> the Communications
 * screen (page id) that now holds it. Each screen is a single page, so the
 * old `tab` is dropped and every other query value is kept:
 *   "#/support?tab=blog&view=editor&post=X" -> "#/blog?view=editor&post=X"
 * lib/adminRoutes.js TAB_PAGE_REDIRECTS reads this map; do not restate it.
 * #4420: Roadmap left this map (its screen is retired; see
 * RETIRED_TAB_REDIRECTS).
 */
export const COMMUNICATIONS_TAB_PAGES = Object.freeze({
  email: "email",
  blog: "blog",
  links: "links",
  announcements: "announcements",
  // #4452 §7.2: Brand groups left Community for its own screen.
  "brand-groups": "brand-groups",
});

/** The Communications screen that now holds an old tab, or null. */
export function communicationsPageForTab(tabId) {
  return typeof tabId === "string" && Object.hasOwn(COMMUNICATIONS_TAB_PAGES, tabId)
    ? COMMUNICATIONS_TAB_PAGES[tabId]
    : null;
}

// #4420 — where the Community page's retired tabs (and the retired Roadmap
// screen) send an old address. `page` is the new page, `set` the query values
// it opens with, and `keep` whether the old address's other query values are
// carried over (only where the new page reads the same values). `fallback`
// is where the address goes instead when the person may not open `page`.
//   - Ideas, Questions and Moderation: hosts bring these to Support now.
//   - Product board: its work is a Ticket on the Work board; someone without
//     the Work board lands on Support instead of being turned away.
//   - Reported enquiries: they arrive in the Support inbox, under Reported.
//   - Feature guide: moved unchanged to its own Communications screen.
//   - Roadmap: the screen is retired; what we tell hosts is Announcements.
// #4677: "Support" is the Support panel in Work now.
const TO_SUPPORT = Object.freeze({ page: "work-board", set: Object.freeze({ support: "open" }), keep: false });

export const RETIRED_TAB_REDIRECTS = Object.freeze({
  ideas: TO_SUPPORT,
  questions: TO_SUPPORT,
  moderation: TO_SUPPORT,
  product: Object.freeze({ page: "work-board", set: Object.freeze({ type: "tickets" }), keep: false }),
  "enquiry-reports": TO_SUPPORT,
  "feature-guide": Object.freeze({ page: "feature-guide", set: Object.freeze({}), keep: true }),
  roadmap: Object.freeze({ page: "announcements", set: Object.freeze({}), keep: false, fallback: "work-board" }),
  // #4677: the retired Support page's own tabs. The inbox is the Support panel
  // in Work; People and roles moved to Company > Team and roles.
  support: TO_SUPPORT,
  team: Object.freeze({ page: "admin", set: Object.freeze({}), keep: false }),
});

/** Where an address with no usable tab lands: the Support panel in Work (#4677). */
export const RETIRED_DEFAULT_REDIRECT = TO_SUPPORT;

// #4677: no page has console tabs any more (the Support page is retired).
export const SUPPORT_COMMUNITY_PAGE_TABS = Object.freeze({});

/** The tabs of the Support page, or null for any other page. */
export function pageTabsFor(pageId) {
  return typeof pageId === "string" && Object.hasOwn(SUPPORT_COMMUNITY_PAGE_TABS, pageId)
    ? SUPPORT_COMMUNITY_PAGE_TABS[pageId]
    : null;
}

/**
 * The page that now holds a console tab, or null: "support", a
 * Communications screen, or (#4420) the page a retired tab redirects to.
 */
export function pageForConsoleTab(tabId) {
  const screen = communicationsPageForTab(tabId);
  if (screen) return screen;
  if (typeof tabId === "string" && Object.hasOwn(RETIRED_TAB_REDIRECTS, tabId)) return RETIRED_TAB_REDIRECTS[tabId].page;
  return null;
}

function queryOf(hash) {
  const text = typeof hash === "string" ? hash : "";
  const at = text.indexOf("?");
  try {
    return new URLSearchParams(at < 0 ? "" : text.slice(at + 1));
  } catch {
    return new URLSearchParams();
  }
}

function hashFor(page, setValues, rest) {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(setValues || {})) next.set(key, value);
  if (rest) for (const [key, value] of rest) if (!next.has(key)) next.append(key, value);
  const query = next.toString();
  return `#/${page}${query ? `?${query}` : ""}`;
}

/**
 * The new address of an old Support / Community / console address, from its
 * tab. Never null: an unknown or missing tab opens the Support inbox.
 *   "#/community-support?tab=support&ticket=t" -> "#/work-board?support=open"
 *   "#/community?tab=ideas&post=p"              -> "#/work-board?support=open"
 *   "#/community?tab=product&signal=s"          -> "#/work-board?type=tickets" (Support without the Work board)
 *   "#/community?tab=feature-guide"             -> "#/feature-guide"
 */
export function consoleRedirectHash(hash) {
  const params = queryOf(hash);
  const tab = params.get("tab") || "";
  params.delete("tab");
  // #4383: a Communications screen has no tabs, so its old tab is dropped.
  const screen = communicationsPageForTab(tab);
  if (screen) return hashFor(screen, null, params);
  if (Object.hasOwn(RETIRED_TAB_REDIRECTS, tab)) {
    const rule = RETIRED_TAB_REDIRECTS[tab];
    return hashFor(rule.page, rule.set, rule.keep ? params : null);
  }
  // #4452 (B1): Brand groups once wrote #/community?group=… with no tab.
  if (!tab && (params.has("group") || params.has("brand"))) return hashFor("brand-groups", null, params);
  return hashFor(RETIRED_DEFAULT_REDIRECT.page, RETIRED_DEFAULT_REDIRECT.set, RETIRED_DEFAULT_REDIRECT.keep ? params : null);
}

/**
 * #4420 — the page an old address falls back to when the person may not open
 * the page it redirects to, or null. The Product board (tickets live on the
 * Work board) and the old Roadmap (Announcements) each fall back to Support;
 * without Support either, the standard "not part of your access" notice shows.
 */
export function consoleRedirectFallback(hash) {
  const tab = queryOf(hash).get("tab") || "";
  return Object.hasOwn(RETIRED_TAB_REDIRECTS, tab) ? RETIRED_TAB_REDIRECTS[tab].fallback || null : null;
}

/**
 * #4420 — an old Roadmap screen address (#/roadmap, #/roadmap?card=…) opens
 * Announcements; the roadmap card it named has no screen any more.
 */
export function roadmapRedirectHash() {
  const rule = RETIRED_TAB_REDIRECTS.roadmap;
  return hashFor(rule.page, rule.set, null);
}

/**
 * The tab an address asks the Support page for, or its first tab when it
 * names none or names one that page does not have.
 */
export function pageTabFromHash(hash, pageId) {
  const tabs = pageTabsFor(pageId);
  if (!tabs) return null;
  const requested = queryOf(hash).get("tab");
  return tabs.some((tab) => tab.id === requested) ? requested : tabs[0].id;
}

/** The address of one tab of the Support page. */
export function pageTabHash(pageId, tabId) {
  const tabs = pageTabsFor(pageId) || [];
  if (!tabs.some((tab) => tab.id === tabId) || tabs[0]?.id === tabId) return `#/${pageId}`;
  return `#/${pageId}?tab=${encodeURIComponent(tabId)}`;
}

/**
 * #4677 — the retired Support page's address, from its tab. People and roles
 * opens Team and roles; the inbox (and any other value) opens the Support
 * panel in Work. A conversation it named is kept, so the panel opens that
 * request:
 *   "#/support"                         -> "#/work-board?support=open"
 *   "#/support?conversation=c"          -> "#/work-board?support=open&conversation=c"
 *   "#/support?ticket=c"                -> "#/work-board?support=open&conversation=c"
 *   "#/support?tab=team"                -> "#/admin"
 */
export function supportPageRedirectHash(hash) {
  const params = queryOf(hash);
  if (params.get("tab") === "team") return "#/admin";
  const conversation = params.get("conversation") || params.get("ticket");
  return hashFor("work-board", { support: "open", ...(conversation ? { conversation } : {}) }, null);
}
