// Issue #4130 (Wave 0) — the admin menu, routing and access match the approved
// polish design, and the shared fixes later waves build on.
//
//   W0-1  the menu: nine groups, 32 pages, in the approved order; Needs you,
//         My agent and Guide are not menu entries
//   W0-2  every retired page id redirects to its new home, keeping its query
//   W0-3  every redirect lands on a real page and, for a hub, a real tab;
//         no retired id is still a page or a menu entry
//   W0-4  access: a merged page opens for the union of the pages it replaced,
//         never wider, and each tab only for whoever could open its old page
//   W0-5  a hosted page reads and writes its own query inside the hub address
//   W0-6  every page lights its own menu entry (#4130 Wave 6: Support and
//         Community are real pages; was: lit by the console's tab)
//   W0-7  the Work entry counts only this person's own waiting cards
//   W0-8  a stat card's trend is green when up, red when down, grey when level
//   W0-9  list export and sort cover every filtered row, with a stated cap;
//         a failed load is the shared LoadError with Retry
//
// Run: node --test src/__tests__/issue_4130_wave0_shell.implementor.test.js
// (from mingla-admin). Hermetic: pure modules and source text only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HEADER_PAGE_ITEMS, NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";
import { AREA, PAGE_ACCESS_UNION, canOpenOwnPage, canOpenPage, visibleNavGroups } from "../lib/access.js";
import {
  PAGE_HUB_TABS,
  RETIRED_PAGE_REDIRECTS,
  hostedHash,
  hostedSearch,
  hubTabFromHash,
  hubTabHash,
  redirectHash,
} from "../lib/adminRoutes.js";
import { TREND_TONES, trendTone, trendUpFromDirection } from "../lib/trendTone.js";
import { CLIENT_SORT_ROW_CAP, EXPORT_ROW_CAP, fetchAllRows, sortRowsBy } from "../lib/listAll.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const APP = read("App.jsx");
function pageIds() {
  const block = APP.match(/const PAGES = \{([\s\S]*?)\n\};/);
  assert.ok(block, "App.jsx must define PAGES");
  return [...stripComments(block[1]).matchAll(/^\s*(?:"([^"]+)"|([A-Za-z][\w]*))\s*:/gm)].map((m) => m[1] || m[2]);
}
const PAGE_IDS = pageIds();

// The approved sidebar (~/.mingla-private/4130 design, "sidebar").
const MENU = [
  // #4255 W4: Notifications left the menu for Messages in the top bar.
  ["Home", ["overview:Dashboard", "messages:Messages", "work-board:Work"]],
  // #4130 + #3872: the Creator Program pages sit right under Hosts and creators.
  // [TEST-MOD #4847] S1: Hosts and creators, Creators, Mingla Locals and Leads live in Work › Pipeline now.
  // [TEST-MOD #4847] S4: Flows replaces Grading, Forms and Booking (their addresses open Flows tabs).
  ["Outreach", ["automations:Automations", "flows:Flows", "program-gigs:Gigs", "program-disputes:Disputes", "content-calendar:Calendar", "team-dashboard:Team dashboard"]] /* [TEST-MOD] #4820 */,
  // [TEST-MOD #4677] the Support group is retired: Support lives in Work.
  // #4383: what we tell hosts and explorers, each its own screen.
  ["Communications", ["communications:Overview", "push:Push", "email:Email", "blog:Blog", "links:Links page", "brand-groups:Brand groups", "website-pages:Website pages", "email-health:Email health", "feature-guide:Feature guide"]], // [TEST-MOD #4962] + Email health // [TEST-MOD #4420] Roadmap retired, Feature guide added // #4452 §7.2; §7.0 Website pages
  ["Business", ["people:People", "brands:Brands", "claims:Venue claims", "business-offerings:Offerings", "host-city-report:Host city report"]], // #4711: + Venue claims
  ["Money", ["mingla-money:Mingla money", "business-payments:Payments", "checkout-recovery:Checkout recovery", "business-orders:Orders", "business-money-ledger:Money ledger", "refund-operations:Refund operations", "subscriptions:Subscriptions", "pricing:Pricing and limits"]],
  ["Explorer app", ["placepool:Place pool", "explorer-report:City and event report", "explorer-save-nudge:New explorer nudge"]], // [TEST-MOD #4912] + City and event report, + New explorer nudge
  ["Growth", ["ad-engine:Ads"]],
  // #4130 (Seth): Careers is its own menu item again, between Team and roles and Data room.
  ["Company", ["admin:Team and roles", "careers:Careers", "data-room:Data room"]],
  // [TEST-MOD-APPROVED #3355] The guarded Ari Improvement Lab is a first-class
  // System destination and must remain in the approved sidebar order.
  // #4294: Company tools (owner only) joins System.
  // #4273: SMS countries sits right after Feature flags.
  ["System", ["platform-health:Platform health", "feature-flags:Feature flags", "sms-countries:SMS countries", "ari-improvement-lab:Ari Improvement Lab", "settings:Settings", "company-tools:Company tools"]],
];

// The approved "Retired and merged" table, as the spec's redirect list.
const REDIRECTS = {
  drafts: ["work-board", undefined],
  users: ["people", "explorers"],
  "business-people": ["people", "hosts"],
  "business-brands": ["brands", "brands"],
  "brand-sites": ["brands", "websites"],
  "business-venues": ["brands", "venues"],
  // #4711: claims is its own page again (#/brands?tab=claims moves to it).
  // [TEST-MOD #4847] S1 (E2, E4): the boards, Creators, Mingla Locals and the Leads list open Work › Pipeline
  // (view=pipeline; the Leads addresses with the Needs linking filter).
  outreach: ["work-board", "hosts"],
  hosts: ["work-board", "hosts"],
  creators: ["work-board", "creators"],
  "program-creators": ["work-board", "creators"],
  "program-locals": ["work-board", "locals"],
  // [TEST-MOD #4847] M60 (D-2): the Leads addresses open Flows › Responses, the one lead list.
  inbound: ["flows", undefined],
  leads: ["flows", undefined],
  "beta-leads": ["flows", undefined],
  "tool-leads": ["flows", undefined],
  "launch-cities": ["placepool", "cities"],
  signals: ["placepool", "pipeline"],
  // #4130 (Wave 4b): the Deck tuner is an action on a place in Browse and map.
  "deck-tuner": ["placepool", "browse"],
  // #4276: Intelligence is part of the Place pool pipeline again, not a retired
  // research tool parked in Settings.
  "place-intelligence-trial": ["placepool", "pipeline"],
  "stripe-mode": ["platform-health", "stripe"],
  "api-health": ["platform-health", "providers"],
  "queue-health": ["platform-health", "queue"],
  // #4130 Wave 6: #/community-support is redirected by its tab
  // (issue_4130_wave6_support_community.implementor.test.js). #4383: #/email
  // is the Communications Email screen again, so it is not here.
  // #4130 + #3872: the old one-page Creator gigs queue opens Disputes.
  "gig-queue": ["program-disputes", undefined],
  // #4255 W4: Notifications is the Messages full page.
  notifications: ["messages", undefined],
};

const owner = { email: "o@example.test", role: "owner", status: "active", areas: ["admin_console", "team_manage", "crm", "beta_leads"] };
const admin = { email: "a@example.test", role: "admin", status: "active", areas: ["admin_console", "crm", "beta_leads"] };
const growth = { email: "g@example.test", role: "growth", status: "active", areas: ["role_home", "crm", "beta_leads"] };

describe("#4130 W0-1: the menu is the approved sidebar", () => {
  it("nine groups, labels and order exactly as approved", () => {
    assert.deepEqual(NAV_GROUPS.map((g) => g.label), MENU.map(([label]) => label));
    for (const [i, [label, items]] of MENU.entries()) {
      assert.deepEqual(NAV_GROUPS[i].items.map((it) => `${it.id}:${it.label}`), items, label);
    }
    // #4130: Careers is back as its own page (27). #4130 + #3872: + the four
    // Creator Program pages. #3355: + the guarded Ari Improvement Lab.
    // #4255 W4: - Notifications (Messages is in the top bar).
    // #4383: + the Communications group (Overview, Push, Announcements,
    // Roadmap, Email, Blog, Links page).
    assert.equal(NAV_ITEMS.length, 44); // [TEST-MOD #4931] - Announcements. [TEST-MOD #5023] + Host city report. [TEST-MOD #4962] + Email health. [TEST-MOD #4912] + City and event report, + New explorer nudge. [TEST-MOD #4928] S6: + Checkout recovery. // [TEST-MOD #4847] S4: + Flows, - Grading, - Forms, - Booking. S1: - 4 boards and lists, + Grading, + Automations.
    // [TEST-MOD] #4820: + Booking; // #4711: + Venue claims; [TEST-MOD #4677] - Support; [TEST-MOD #4420] - Community, - Roadmap, + Feature guide; #4517: + Messages; // #4294: + Company tools; #4273: + SMS countries; #4452: + Brand groups, + Forms, + Website pages
  });
  it("Needs you, My agent and Guide are not menu entries; My agent and Guide keep their pages in the header", () => {
    const ids = NAV_ITEMS.map((i) => i.id);
    for (const gone of ["drafts", "agent", "guide"]) assert.equal(ids.includes(gone), false, gone);
    // #4255 W4: + Messages (its button in the top bar, #/messages its full page).
    assert.deepEqual(HEADER_PAGE_ITEMS.map((i) => i.id), ["agent", "guide", "work-settings", "work-review"]); // #4517: Messages is a menu entry now; [TEST-MOD #4847] S35, S41
    for (const id of ["agent", "guide"]) assert.ok(PAGE_IDS.includes(id), `${id} keeps its route`);
    const header = stripComments(read("components/layout/Header.jsx"));
    assert.ok(header.includes('openPage("guide")') && header.includes('openPage("agent")'));
  });
  // #4130 (Wave 4b): the last placeholder (Feature flags) is a real page now,
  // so no page says it is coming.
  // #4130 (integration): the Wave 0 hub file (pages/shellHubs.jsx) is retired;
  // no page file, and nothing App draws, is a "coming soon" placeholder.
  it("no menu page is a placeholder any more", () => {
    assert.ok(/"mingla-money": MinglaMoneyPage/.test(APP));
    assert.ok(/"feature-flags": FeatureFlagsPage/.test(APP));
    assert.equal(fs.existsSync(path.join(SRC, "pages", "shellHubs.jsx")), false, "the Wave 0 hub file is gone");
    assert.equal(/shellHubs|Placeholder\b/.test(stripComments(APP)), false, "App draws no placeholder");
    for (const file of fs.readdirSync(path.join(SRC, "pages")).filter((f) => /\.jsx?$/.test(f))) {
      assert.equal(/Coming in this release/.test(stripComments(read(`pages/${file}`))), false, file);
    }
  });
});

describe("#4130 W0-2: retired page ids redirect to their new homes", () => {
  it("the map is exactly the approved one", () => {
    assert.deepEqual(
      Object.fromEntries(Object.entries(RETIRED_PAGE_REDIRECTS).map(([id, t]) => [id, [t.page, t.tab]])),
      REDIRECTS
    );
  });
  it("each old address lands on its page and tab", () => {
    for (const [id, [page, tab]] of Object.entries(REDIRECTS)) {
      // [TEST-MOD #4847] fixed values on the new address (view=pipeline, a filter) come first.
      const fixed = new URLSearchParams(RETIRED_PAGE_REDIRECTS[id].params || {}).toString();
      const q = [fixed, tab ? `tab=${tab}` : ""].filter(Boolean).join("&");
      assert.equal(redirectHash(`#/${id}`), q ? `#/${page}?${q}` : `#/${page}`, id);
    }
  });
  it("deep links keep every query value; a stale tab gives way to the new one", () => {
    assert.equal(redirectHash("#/business-venues?venueId=v1"), "#/brands?tab=venues&venueId=v1");
    assert.equal(redirectHash("#/users?userId=u1"), "#/people?tab=explorers&userId=u1");
    // [TEST-MOD #4847] the old view gives way to view=pipeline; a card id opens as a panel (S14).
    assert.equal(redirectHash("#/hosts?view=list&card=new"), "#/work-board?view=pipeline&tab=hosts&card=new");
    assert.equal(redirectHash("#/outreach?tab=creators&card=11111111-1111-4111-8111-111111111111"), "#/work-board?view=pipeline&tab=creators&panels=creator%3A11111111-1111-4111-8111-111111111111");
    // #4130 (Seth): #/careers is a page again; an old Team and roles Careers-tab link moves to it.
    assert.equal(redirectHash("#/careers?tab=roles&x=1"), null);
    assert.equal(redirectHash("#/admin?tab=careers&x=1"), "#/careers?x=1");
    assert.equal(redirectHash("#/admin?tab=careers"), "#/careers");
    assert.equal(redirectHash("#/admin?tab=invited"), null);
    assert.equal(redirectHash("#/admin"), null);
    assert.equal(redirectHash("#/drafts?record=r1"), "#/work-board?record=r1");
  });
  it("a live page, an unknown address or a hostile one is left alone", () => {
    // [TEST-MOD #4931] #/announcements is retired: it opens Push on Sent.
    // [TEST-MOD #4420] #/community?tab=ideas and #/roadmap?card=x are retired addresses now (redirected; issue4420_admin_redirects pins them).
    // [TEST-MOD #4677] #/support is a retired address now (it opens Work's Support panel).
    for (const hash of ["#/overview", "#/feature-guide", "#/email", "#/people?tab=hosts", "#/brands", "", "#/", "#/__proto__", "#/constructor", "#/toString", "#/Hosts", null, undefined, 7]) {
      assert.equal(redirectHash(hash), null, String(hash));
    }
  });
  it("App rewrites the address through the map before any page is chosen", () => {
    const code = stripComments(APP);
    assert.ok(code.includes("const next = redirectHash(window.location.hash);"));
    assert.ok(code.includes("if (isRetiredPageId(page)) return true;"));
    const getTab = code.slice(code.indexOf("function getTabFromHash()"));
    assert.ok(getTab.indexOf("canonicalizeLegacyCommunityHashes();") < getTab.indexOf("requestedPageId()"));
  });
});

describe("#4130 W0-3: every redirect lands somewhere real", () => {
  it("each target is a page, and each target tab is one of its hub's tabs", () => {
    for (const [id, { page, tab }] of Object.entries(RETIRED_PAGE_REDIRECTS)) {
      assert.ok(PAGE_IDS.includes(page), `${id} -> ${page} is not a page`);
      if (tab && Object.hasOwn(PAGE_HUB_TABS, page)) {
        assert.ok(PAGE_HUB_TABS[page].some((t) => t.id === tab), `${id} -> ${page}?tab=${tab} is not a tab`);
      }
    }
  });
  it("no retired id is still a page or a menu entry", () => {
    for (const id of Object.keys(RETIRED_PAGE_REDIRECTS)) {
      assert.equal(PAGE_IDS.includes(id), false, `${id} is still a page`);
    }
    const menu = NAV_ITEMS.map((i) => i.id).filter((id) => Object.hasOwn(RETIRED_PAGE_REDIRECTS, id));
    // #4130 Wave 6: was ["support", "community"], the two console entries.
    assert.deepEqual(menu, []);
  });
  it("every page the old menu opened is still drawn by its own component, inside a hub tab", () => {
    // #4130 (Wave 4a): Hosts and creators is built (pages/HostsAndCreatorsHub.jsx)
    // and still draws each old board as a tab; Inbound leads is one page now.
    // #4130 (integration): every other hub became a real page, so Hosts and
    // creators is the only page still holding old pages as tabs.
    // [TEST-MOD #4847] S1: Hosts and creators is Work › Pipeline, so no page holds old pages as tabs any more.
    assert.deepEqual(Object.keys(PAGE_HUB_TABS), []);
  });
});

describe("#4130 W0-4: access is the union of the replaced pages, never wider", () => {
  const AREAS = Object.values(AREA);
  const everyone = () => {
    const out = [];
    for (let mask = 0; mask < 1 << AREAS.length; mask++) {
      const areas = AREAS.filter((_, i) => mask & (1 << i));
      for (const role of ["owner", "admin", "growth", "partner"]) out.push({ email: "x@example.test", role, status: "active", areas });
    }
    return out;
  };
  it("the union lists and the hub tabs name the same old pages", () => {
    for (const [hub, tabs] of Object.entries(PAGE_HUB_TABS)) {
      assert.deepEqual([...PAGE_ACCESS_UNION[hub]].sort(), tabs.map((t) => t.hosts).sort(), hub);
    }
    // #4255 / #4383: Email and Blog are their own Communications screens, so
    // Support carries the console's access exactly, like Community.
    // [TEST-MOD #4677] the Support page is retired: it has no union either.
    assert.equal(Object.hasOwn(PAGE_ACCESS_UNION, "support"), false);
    // [TEST-MOD #4420] Community is retired: it has no union and no page.
    assert.equal(Object.hasOwn(PAGE_ACCESS_UNION, "community"), false);
  });
  it("for every combination of areas, a merged page opens exactly when one of its old pages did", () => {
    for (const who of everyone()) {
      for (const [hub, olds] of Object.entries(PAGE_ACCESS_UNION)) {
        assert.equal(canOpenPage(who, hub), olds.some((old) => canOpenOwnPage(who, old)), `${who.role}/${who.areas.join("+")} ${hub}`);
      }
    }
  });
  it("Team and roles is the owner's; Careers is its own page, open to admins as before", () => {
    // #4130 (Seth): an admin (not the owner) sees Careers but not Team and roles.
    assert.equal(canOpenOwnPage(admin, "admin"), false);
    assert.equal(canOpenPage(admin, "admin"), false);
    assert.equal(canOpenPage(admin, "careers"), true);
    assert.equal(canOpenPage(owner, "admin"), true);
    assert.equal(canOpenPage(owner, "careers"), true);
    assert.equal(canOpenPage(growth, "admin"), false);
    assert.equal(canOpenPage(growth, "careers"), false);
    const adminMenu = visibleNavGroups(NAV_GROUPS, admin).flatMap((g) => g.items.map((i) => i.id));
    assert.ok(adminMenu.includes("careers"), "an admin sees Careers");
    assert.equal(adminMenu.includes("admin"), false, "an admin does not see Team and roles");
    // #4130 (integration): the generic PageHub is retired with shellHubs; the
    // one hub left (Hosts and creators) applies the same per-tab rule.
  });
  it("the two non-admin roles see Home, Work, Hosts and creators, Inbound leads and Calendar", () => {
    const ids = visibleNavGroups(NAV_GROUPS, growth).flatMap((g) => g.items.map((i) => i.id));
    // #4452 §7.0: Forms (after Leads) and Website pages (Communications) are open to whoever works the pipelines or beta leads, view-only for them.
    // [TEST-MOD #4847] S1: the boards and Leads are Work › Pipeline; Grading and Automations are crm pages.
    // [TEST-MOD #4847] S4: Flows (the union of Grading and Forms, never wider) in place of the two.
    assert.deepEqual(ids, ["home", "work-board", "automations", "flows", "content-calendar", "website-pages"]);
    assert.deepEqual(visibleNavGroups(NAV_GROUPS, owner).flatMap((g) => g.items.map((i) => i.id)), NAV_ITEMS.map((i) => i.id));
  });
  // #4847 S4: Flows replaced Grading, Forms and Booking, so it opens to exactly
  // whoever could open any of the three (the union, never wider), for every
  // combination of the server's areas and every role.
  it("Flows opens to exactly the union of Grading, Forms and Booking", () => {
    const areas = ["admin_console", "team_manage", "role_home", "crm", "beta_leads", "email_drafts", "website"];
    for (const role of ["owner", "admin", "growth", "partner", "website"]) {
      for (let mask = 0; mask < 1 << areas.length; mask += 1) {
        const who = { email: "x@example.test", role, status: "active", areas: areas.filter((_, i) => mask & (1 << i)) };
        const union = ["grading", "forms", "booking"].some((id) => canOpenPage(who, id));
        assert.equal(canOpenPage(who, "flows"), union, `${role} ${who.areas.join(",")}`);
      }
    }
    assert.equal(canOpenPage({ email: "x@example.test", role: "growth", status: "invited", areas: ["crm"] }, "flows"), false);
  });
});

describe("#4130 W0-5: a hosted page keeps its own address inside the hub", () => {
  const alias = { page: "outreach", tab: "hosts", hosts: "hosts" };
  it("reads its query without the hub's tab, from the hub address or its old one", () => {
    assert.equal(hostedSearch("#/outreach?tab=hosts&view=list&card=c1", alias), "view=list&card=c1");
    assert.equal(hostedSearch("#/hosts?card=c1", alias), "card=c1");
    assert.equal(hostedSearch("#/people?tab=hosts", alias), null);
  });
  it("writes its query inside the hub address", () => {
    assert.equal(hostedHash(alias, "view=list"), "#/outreach?tab=hosts&view=list");
    assert.equal(hostedHash(alias, ""), "#/outreach?tab=hosts");
  });
  it("the hub reads its tab from its own address or an old one that redirects into it", () => {
    assert.equal(hubTabFromHash("#/brands?tab=venues&venueId=1", "brands"), "venues");
    assert.equal(hubTabFromHash("#/business-venues?venueId=1", "brands"), "venues");
    assert.equal(hubTabFromHash("#/people?tab=hosts", "brands"), "");
    assert.equal(hubTabHash("people", "hosts"), "#/people?tab=hosts");
  });
  it("useHashQuery uses the hub address while hosted, and the page's own otherwise", () => {
    const hook = stripComments(read("hooks/useHashQuery.js"));
    assert.ok(hook.includes("useContext(HostedPageContext)"));
    assert.ok(hook.includes("hostedHash({ page: aliasPage, tab: aliasTab, hosts: pageId }, value)"));
    assert.ok(hook.includes("`#/${pageId}${value ? `?${value}` : \"\"}`"));
  });
});

// #4130 Wave 6: was "Support and Community light up by the console's tab";
// they are real pages now, so every page lights its own entry.
describe("#4130 W0-6: every page lights its own menu entry", () => {
  it("the shell titles and lights the page on screen", () => {
    const shell = stripComments(read("components/layout/AppShell.jsx"));
    assert.ok(shell.includes("pageTitle(activeTab, access, [...NAV_ITEMS, ...HEADER_PAGE_ITEMS])"));
    assert.equal(shell.includes("activeMenuId"), false);
    // [TEST-MOD #4420] Community retired; Support and the Feature guide light their own entries.
    // [TEST-MOD #4677] the Support page is retired (Support lives in Work).
    assert.ok(!NAV_ITEMS.some((i) => i.id === "support") && NAV_ITEMS.some((i) => i.id === "feature-guide"));
    assert.ok(!PAGE_IDS.includes("support") && PAGE_IDS.includes("feature-guide"));
  });
});

describe("#4130 W0-7: the Work entry counts only your own waiting cards", () => {
  it("the badge sits on Work and reads cards, not drafts", () => {
    const sidebar = stripComments(read("components/layout/Sidebar.jsx"));
    // #4452 §7.2: + Brand groups' waiting count, from its own panel.
    // #4711: + Venue claims' waiting count.
    // [TEST-MOD #4847] S1.1: Work counts my Next up items due today or overdue (useNextUpBadge); S23.1: Automations counts the failing ones.
    assert.ok(sidebar.includes('const waiting = item.id === "claims" ? claimsWaiting.count || 0 : item.id === "automations" ? automationsFailing : item.id === "work-board" ? nextUp.count || 0 : item.id === "brand-groups" ? groupsWaiting : item.id === "messages" ? messages.count || 0 : 0;'));
    assert.ok(sidebar.includes("const nextUp = useNextUpBadge();"));
    assert.equal(sidebar.includes('item.id === "drafts"'), false);
    const hook = stripComments(read("hooks/useReviewCount.js"));
    // #4270 (D20): the count is your own open cards due today or overdue.
    assert.ok(hook.includes('cards: work.status === "ready" ? workMenuCount(work.dueToday + work.overdue, ticketsNew) : null,'));
    assert.ok(hook.includes("dueTodayState({ enabled, data: counts.data, error: counts.error })"));
    assert.ok(hook.includes('canOpenPage(access, "work-board")'));
    // [TEST-MOD #4794] the Draft needed count is retired (choice B-1).
    assert.ok(/needs_person_mine/.test(hook) && /wording_mine/.test(hook), "only the _mine counts");
    assert.ok(!/draft_needed_mine|useDraftCount/.test(hook), "no draft counts");
  });
});

describe("#4130 W0-8: a stat card's trend colour follows its direction", () => {
  it("up is green and rising, down is red and falling, anything else is grey and level", () => {
    assert.equal(trendTone(true), TREND_TONES.up);
    assert.equal(trendTone(false), TREND_TONES.down);
    for (const other of [undefined, null, 0, 1, "up", "true"]) assert.equal(trendTone(other), TREND_TONES.flat, String(other));
    assert.match(TREND_TONES.up.className, /success/);
    assert.match(TREND_TONES.down.className, /error/);
    assert.equal(/success|error/.test(TREND_TONES.flat.className), false);
  });
  it("the Dashboard's directions become trendUp", () => {
    assert.equal(trendUpFromDirection("up"), true);
    assert.equal(trendUpFromDirection("down"), false);
    assert.equal(trendUpFromDirection("flat"), undefined);
    assert.equal(trendUpFromDirection(undefined), undefined);
  });
  it("the card draws the tone, and the Dashboard passes the direction", () => {
    const card = stripComments(read("components/ui/Card.jsx"));
    assert.ok(card.includes("trendTone(trendUp).className"));
    assert.equal(/#ef4444"\s*\}|"text-\[#ef4444\]"/.test(card.slice(card.indexOf("export function StatCard"), card.indexOf("export function SectionCard"))), false);
    const overview = stripComments(read("pages/OverviewPage.jsx"));
    // #4130 (Wave 4a): the rebuilt Dashboard draws its own tiles and colours
    // each trend through the same tone, from the same direction.
    assert.ok(overview.includes("trendTone(trendUpFromDirection(signups.direction))"));
    assert.ok(overview.includes("trendTone(trendUpFromDirection(tickets.direction))"));
  });
});

describe("#4130 W0-9: export and sort cover every filtered row", () => {
  // A fake server: `total` rows, paged, counting its calls.
  const server = (total) => {
    const calls = [];
    const fetchPage = async ({ page, pageSize, search, filters }) => {
      calls.push({ page, pageSize, search, filters });
      const from = page * pageSize;
      const rows = Array.from({ length: Math.max(0, Math.min(pageSize, total - from)) }, (_, i) => ({ id: from + i, n: (from + i) % 7 }));
      return { rows, total };
    };
    return { fetchPage, calls };
  };
  it("walks every page with the same search and filters", async () => {
    const s = server(1234);
    const all = await fetchAllRows(s.fetchPage, { search: "palm", filters: { status: "paid" } }, { pageSize: 500, cap: 5000 });
    assert.equal(all.rows.length, 1234);
    assert.equal(all.total, 1234);
    assert.equal(all.truncated, false);
    assert.deepEqual(s.calls.map((c) => c.page), [0, 1, 2]);
    for (const c of s.calls) assert.deepEqual([c.search, c.filters], ["palm", { status: "paid" }]);
  });
  it("stops at the cap and says so", async () => {
    const all = await fetchAllRows(server(12000).fetchPage, {}, { pageSize: 500, cap: EXPORT_ROW_CAP });
    assert.equal(all.rows.length, EXPORT_ROW_CAP);
    assert.equal(all.total, 12000);
    assert.equal(all.truncated, true);
  });
  it("an empty list is one request; a failed request throws instead of exporting a part", async () => {
    const s = server(0);
    assert.deepEqual(await fetchAllRows(s.fetchPage, {}), { rows: [], total: 0, truncated: false });
    assert.equal(s.calls.length, 1);
    let n = 0;
    const flaky = async ({ page, pageSize }) => {
      n += 1;
      if (page === 1) throw new Error("network");
      return { rows: Array.from({ length: pageSize }, (_, i) => ({ id: i })), total: pageSize * 3 };
    };
    await assert.rejects(fetchAllRows(flaky, {}, { pageSize: 10 }), /network/);
    assert.equal(n, 2);
  });
  it("sorts numbers as numbers, text in reading order, empty values last both ways", () => {
    const rows = [{ v: 10 }, { v: null }, { v: 2 }, { v: "" }, { v: 33 }];
    assert.deepEqual(sortRowsBy(rows, "v", "asc").map((r) => r.v), [2, 10, 33, null, ""]);
    assert.deepEqual(sortRowsBy(rows, "v", "desc").map((r) => r.v), [33, 10, 2, null, ""]);
    const names = [{ n: "Brand 10" }, { n: "brand 2" }, { n: "Alpha" }];
    assert.deepEqual(sortRowsBy(names, "n", "asc").map((r) => r.n), ["Alpha", "brand 2", "Brand 10"]);
    assert.deepEqual(sortRowsBy(rows, "v", null), rows, "no direction leaves the order alone");
    assert.notEqual(sortRowsBy(rows, "v", "asc"), rows, "never sorts the list it was given");
  });
  it("EntityListView exports and sorts the whole filtered list and uses the shared load error", () => {
    const view = stripComments(read("components/entity/EntityListView.jsx"));
    assert.ok(view.includes("{ cap: EXPORT_ROW_CAP }"));
    assert.ok(view.includes("{ cap: CLIENT_SORT_ROW_CAP }"));
    assert.ok(view.includes("exportCsv(csv.columns, out, csv.filename);"));
    assert.equal(view.includes("exportCsv(csv.columns, rows, csv.filename)"), false, "never just the page on screen");
    assert.ok(view.includes("Export all"));
    assert.ok(view.includes("if (sortKey && sortDir && !serverSort)"));
    assert.ok(view.includes('<LoadError title="Couldn\'t load this list" message={error} onRetry={load} />'));
    assert.ok(CLIENT_SORT_ROW_CAP > 0 && EXPORT_ROW_CAP >= CLIENT_SORT_ROW_CAP);
    for (const page of ["PeopleConsolePage.jsx", "BrandsConsolePage.jsx", "OfferingsConsolePage.jsx"]) {
      assert.ok(/fetchPage=\{\w+\}\s*serverSort/.test(read(`pages/${page}`)), `${page} sorts on its server`);
    }
  });
  it("LoadError says what failed and offers Retry", () => {
    const err = stripComments(read("components/ui/LoadError.jsx"));
    assert.ok(err.includes('role="alert"'));
    assert.ok(err.includes("Retry"));
    // #4423 rework 2: the variant comes from loadErrorView ("error" unless the ceiling pause holds).
    assert.ok(err.includes("variant={view.variant}"));
    assert.ok(/return \{ title, message, variant: "error", paused: false \};/.test(read("lib/pollGate.js")));
  });
});
