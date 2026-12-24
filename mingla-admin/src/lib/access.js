// Issue #3802 — the single place the admin app decides what a person may open.
//
// Pure module: no React, no Supabase import. Sidebar, command palette and route
// resolution all derive from this file and from the `areas` the server returned
// for the signed-in person. The app never maps a role to areas itself.
//
// Invariant: I-PROPOSED-3802-ADMIN-PAGES-DEFAULT-TO-FULL-ADMIN
// (docs/INVARIANT_REGISTRY.md).

export const ROLE_LABELS = {
  owner: "Owner",
  admin: "Admin",
  growth: "Sales and marketing",
  partner: "Founding partner",
  // #4636 fix 1 (QA P1-2): the Website editor role (#4452). The server grants it
  // role_home and website only (admin_team_role_areas); without this label the
  // app refused the server's answer and sent the person back to sign-in.
  website: "Website editor",
};

export const INVITABLE_ROLES = ["admin", "growth", "partner"];

export const ROLE_HOME_TITLES = { growth: "My day", partner: "Company view" };

// #4636 fix 1: a role whose landing page is a work screen instead of the
// pipelines Home (RoleHomePage reads the CRM, which this role cannot open).
// Its Home entry is hidden and it lands here; it still opens only the pages
// its server-sent areas allow (Website pages and Forms through AREA.WEBSITE).
export const ROLE_LANDING_PAGES = Object.freeze({ website: "website-pages" });

export const AREA = {
  ADMIN_CONSOLE: "admin_console",
  TEAM_MANAGE: "team_manage",
  ROLE_HOME: "role_home",
  // Hosts and Creators (issue #3802, Wave 1). The server decides who holds it.
  CRM: "crm",
  // Beta leads, for the whole team (issue #3802, Wave 1).
  BETA_LEADS: "beta_leads",
  // Shared email drafts and sending, for the whole team (issue #4255, D5).
  EMAIL_DRAFTS: "email_drafts",
  // The Website editor role (#4452 §1.1.1). The server decides who holds it.
  WEBSITE: "website",
};

// Issue #4255 (D3): owner, admin and Founding partner are the full-admin
// seats. The server decides access through the areas it sends; this list only
// says which labels name a full-admin seat in the UI (for example, who sees
// admin-only wording on a card).
export const FULL_ADMIN_ROLES = Object.freeze(["owner", "admin", "partner"]);

/** Is this person an active full admin (owner, admin or Founding partner)? */
export function isFullAdmin(access) {
  return Boolean(
    access &&
      access.status === "active" &&
      FULL_ADMIN_ROLES.includes(access.role) &&
      Array.isArray(access.areas) &&
      access.areas.includes(AREA.ADMIN_CONSOLE),
  );
}

/**
 * #4847 (Seth, 21 Dec 2026): only the Owner exports. Every Export / CSV button in Admin shows for the active Owner
 * only, and the export RPCs refuse anyone else on the server (admin_people_export, admin_leads_export).
 */
export function isOwner(access) {
  return isFullAdmin(access) && access.role === "owner";
}

// Issue #3720 operational capabilities. These are intentionally outside AREA:
// AREA remains the role-to-area contract pinned by #3802, while these values
// come from a separate server-owned capability RPC. They can open only the
// Community & Support console and never imply full admin access.
export const COMMUNITY_SUPPORT_AREA = "community_support";
export const SUPPORT_OPERATIONS_AREA = "community_support_support";
export const COMMUNITY_OPERATIONS_AREA = "community_support_community";
export const TEAM_NOTIFICATIONS_AREA = "team_notifications";
export const DATA_ROOM_AREA = "data_room";
// Issue #4255: the Blog tab, computed by the server from
// issue_4137_blog_can_write (any active teammate).
export const BLOG_AREA = "blog";

export const PAGE_ADDITIONAL_AREAS = Object.freeze({
  "community-support": Object.freeze([COMMUNITY_SUPPORT_AREA]),
  // #4255 W4: Messages (the top-bar button and #/messages) took over the
  // Notifications page and its access.
  messages: Object.freeze([TEAM_NOTIFICATIONS_AREA]),
  "data-room": Object.freeze([DATA_ROOM_AREA]),
  // Issue #4383: Email and Blog are their own Communications screens, for
  // every teammate (#4255 D5, exactly what the old Support tabs had), and the
  // Links page for the Support area (its admin_links_* RPCs guard on
  // is_support_staff). Admins open all three through admin_console. The old
  // "support-content" pseudo page is gone: Support no longer holds them.
  // Invariant I-4383-COMMS-ACCESS-UNCHANGED (persona table in
  // src/__tests__/issue_4383_communications.implementor.test.js).
  email: Object.freeze([AREA.EMAIL_DRAFTS]),
  blog: Object.freeze([BLOG_AREA]),
  links: Object.freeze([SUPPORT_OPERATIONS_AREA]),
  // #4452 §7.2: Brand groups keeps exactly the access its Community tab had
  // (the Support area; its issue_3720_* / issue_4270_* RPCs gate on it).
  "brand-groups": Object.freeze([SUPPORT_OPERATIONS_AREA]),
  // #4420: the Feature guide left Community for its own Communications
  // screen with exactly the access its tab had: the Support area (and full
  // admins through admin_console). Writing evidence stays admin-only inside
  // the screen (canManage), as before.
  "feature-guide": Object.freeze([SUPPORT_OPERATIONS_AREA]),
  // #4677: Support lives in Work. Support staff without the Work board open
  // Work to see the Support panel alone (the board itself stays crm-only:
  // ops_work_list refuses them, and WorkBoardPage does not ask).
  "work-board": Object.freeze([SUPPORT_OPERATIONS_AREA]),
  // #4452 §7.0: Forms and Website pages open to forms_can_view (admins and
  // partners through admin_console, the Website editor role, and growth /
  // beta_leads read-only). Every write RPC checks forms_can_edit again; the
  // view-only state is drawn from the RPC's can_edit, never from here.
  forms: Object.freeze([AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS]),
  // #4847 S4: Flows is Forms grown up; same access. Its tabs narrow it again
  // (lib/flowsModel.js flowsTabsFor): question sets and host types are the CRM
  // area (grading), Calendars are owners and admins (booking).
  flows: Object.freeze([AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS]),
  "website-pages": Object.freeze([AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS]),
});

// Every page id NOT listed here needs AREA.ADMIN_CONSOLE. A page added by any
// other piece of work is therefore owner/admin-only without touching this file.
// The default is admin_console. NEVER invert this default.
export const PAGE_AREA_OVERRIDES = {
  home: AREA.ROLE_HOME,
  admin: AREA.TEAM_MANAGE,
  hosts: AREA.CRM,
  creators: AREA.CRM,
  drafts: AREA.CRM,
  "content-calendar": AREA.CRM,
  // Work board and Agent log (issue #3980): everyone who works the pipelines.
  "work-board": AREA.CRM,
  "agent-log": AREA.CRM,
  // My agent (issue #3802, Wave 4): everyone who works the pipelines.
  agent: AREA.CRM,
  // #4847 S1.9, S23, S35: Grading, Automations and Work › Settings are for
  // everyone with the Hosts and Creators area (Q15, Q21, Q30); every write
  // asks a reason on the server.
  grading: AREA.CRM,
  automations: AREA.CRM,
  "work-settings": AREA.CRM,
  // #4847 S41: the Review queue; confirms are a person's, the moves an admin's (server).
  "work-review": AREA.CRM,
  guide: AREA.CRM,
};

// Issue #4130 (Wave 0) — a page that replaced older pages is open to whoever
// could open any of them (the union, never wider), and each of its tabs only
// to whoever could open the page that tab shows. The old ids keep their area
// above: they are how this union is worked out. Support and Community
// (#4130 Wave 6) were split from the Community & Support console, so they
// carry its access exactly; each tab inside stays gated by its own area
// (lib/communitySupportAccess.js). Kept in step with PAGE_HUB_TABS in lib/adminRoutes.js (tested).
export const PAGE_ACCESS_UNION = Object.freeze({
  people: Object.freeze(["users", "business-people"]),
  brands: Object.freeze(["business-brands", "brand-sites", "business-venues", "claims"]),
  placepool: Object.freeze(["placepool", "launch-cities", "signals", "deck-tuner", "place-intelligence-trial"]),
  "platform-health": Object.freeze(["api-health", "stripe-mode", "queue-health"]),
  settings: Object.freeze(["settings"]),
  // #4130 (Seth): Team and roles is the owner's again (team_manage only);
  // Careers is its own page with its own access, so it is not merged here.
  // #4383: Support keeps the inbox and People and roles only, so it carries
  // the console's access exactly. A teammate who only writes email and blog
  // no longer sees a Support entry: nothing left in it was theirs.
  // #4420: Community is retired (its old addresses redirect).
  // #4677: the Support page is retired too (Support lives in Work).
  // #4383: the Communications Overview is open to whoever can open any of
  // its screens, and lists only the kinds that person may open. #4420: the
  // Roadmap screen is retired. The Overview keeps its own access: Roadmap was
  // full admins only (the default), and full admins still open Push (#4931:
  // Announcements are part of it), so nobody loses the Overview. The Feature guide joins the
  // list; it is the Support area, which Links page already admits, so
  // nobody gains it either (tested).
  communications: Object.freeze(["push", "email", "blog", "links", "feature-guide"]),
});

export const TEAM_NAV_GROUP = {
  label: null,
  items: [{ id: "home", label: "Home", icon: "Home" }],
};

/**
 * The server's answer, checked. Returns { email, role, status, areas } or null.
 * `areas` is exactly what the server sent; it is never derived from the role.
 */
export function normalizeAccess(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.role !== "string" || !Object.hasOwn(ROLE_LABELS, raw.role)) return null;
  if (raw.status !== "active" && raw.status !== "invited") return null;
  return {
    email: typeof raw.email === "string" ? raw.email : "",
    role: raw.role,
    status: raw.status,
    areas: Array.isArray(raw.areas) ? raw.areas.filter((a) => typeof a === "string") : [],
  };
}

export function areaForPage(pageId) {
  // Object.hasOwn on purpose: "constructor", "__proto__" and friends fall to
  // the default instead of resolving to something inherited.
  return typeof pageId === "string" && Object.hasOwn(PAGE_AREA_OVERRIDES, pageId)
    ? PAGE_AREA_OVERRIDES[pageId]
    : AREA.ADMIN_CONSOLE;
}

/**
 * May this person open the page as it stood before #4130 merged pages? A hub
 * uses this for each of its tabs: a tab is shown only to whoever could open
 * the old page it shows.
 */
export function canOpenOwnPage(access, pageId) {
  if (!access || access.status !== "active" || !Array.isArray(access.areas)) return false;
  if (pageId === "home" && Object.hasOwn(ROLE_LANDING_PAGES, access.role)) return false;
  if (access.areas.includes(areaForPage(pageId))) return true;
  const additional =
    typeof pageId === "string" && Object.hasOwn(PAGE_ADDITIONAL_AREAS, pageId)
      ? PAGE_ADDITIONAL_AREAS[pageId]
      : [];
  return additional.some((area) => access.areas.includes(area));
}

/**
 * #4820: pages for owners and admins only. Founding partners hold
 * admin_console too, so the default area rule would let them in; these pages
 * also check the role (the server checks the same: scheduler_settings_can_edit).
 */
export const OWNER_ADMIN_PAGES = Object.freeze(["booking"]);
const OWNER_ADMIN_ROLES = Object.freeze(["owner", "admin"]);

export function canOpenPage(access, pageId) {
  if (typeof pageId === "string" && OWNER_ADMIN_PAGES.includes(pageId)) {
    return canOpenOwnPage(access, pageId) && OWNER_ADMIN_ROLES.includes(access.role);
  }
  if (typeof pageId === "string" && Object.hasOwn(PAGE_ACCESS_UNION, pageId)) {
    return PAGE_ACCESS_UNION[pageId].some((oldId) => canOpenOwnPage(access, oldId));
  }
  return canOpenOwnPage(access, pageId);
}

/** Where this person lands: their role home, else the dashboard, else nowhere. */
export function homePageFor(access) {
  if (canOpenPage(access, "home")) return "home";
  const landing = access && Object.hasOwn(ROLE_LANDING_PAGES, access.role) ? ROLE_LANDING_PAGES[access.role] : null;
  if (landing && canOpenPage(access, landing)) return landing;
  if (canOpenPage(access, "overview")) return "overview";
  return null;
}

/**
 * Which page to show for a requested address.
 *   unknown address     -> home, quietly
 *   allowed             -> the page
 *   known, not allowed  -> home, denied: true (the caller says so on screen)
 */
export function resolveRoute(requestedId, access, knownPageIds) {
  const home = homePageFor(access);
  if (home === null) return { pageId: null, denied: false, requestedId };
  const known = Array.isArray(knownPageIds) && knownPageIds.includes(requestedId);
  if (!known) return { pageId: home, denied: false, requestedId };
  if (canOpenPage(access, requestedId)) return { pageId: requestedId, denied: false, requestedId };
  return { pageId: home, denied: true, requestedId };
}

/**
 * #4420 — a route from resolveRoute, except that a refused page that came from an old address with
 * a fallback (lib/adminRoutes.js redirectFallback) opens the fallback instead,
 * when this person may open it. Never wider: the fallback is checked the same way.
 */
export function applyRouteFallback(route, fallbackId, access, knownPageIds) {
  if (!route?.denied || typeof fallbackId !== "string" || !fallbackId) return route;
  const alt = resolveRoute(fallbackId, access, knownPageIds);
  return !alt.denied && alt.pageId === fallbackId ? { ...alt, requestedId: route.requestedId } : route;
}

/** The menu for this person: only items they may open; empty groups dropped. */
export function visibleNavGroups(navGroups, access) {
  return [TEAM_NAV_GROUP, ...(Array.isArray(navGroups) ? navGroups : [])]
    .map((group) => ({
      ...group,
      items: (group.items || []).filter((item) => canOpenPage(access, item.id)),
    }))
    .filter((group) => group.items.length > 0);
}

export function pageTitle(pageId, access, navItems) {
  if (pageId === "home") {
    return (access && ROLE_HOME_TITLES[access.role]) || TEAM_NAV_GROUP.items[0].label;
  }
  const item = Array.isArray(navItems) ? navItems.find((t) => t.id === pageId) : null;
  return item?.label || "Dashboard";
}
