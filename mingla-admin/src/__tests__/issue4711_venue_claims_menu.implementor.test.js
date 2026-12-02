// #4711 — the venue claim review queue is reachable: a "Venue claims" menu
// item under Business (right after Brands) with a waiting count, its own page
// at #/claims (the old Brands tab address moves there), a Brands tab row
// (All brands, Websites, Venues, Venue claims with the count), and a
// Dashboard to-do "N venue claims waiting" with a Review claims button.
//
// FAILS-ON-REVERT: removing the claims menu item fails test 1; putting claims
// back in RETIRED_PAGE_REDIRECTS fails test 2; dropping the claims source from
// needsYouToday fails test 4.
//
// Run: node --test src/__tests__/issue4711_venue_claims_menu.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";
import { RETIRED_PAGE_REDIRECTS, isRetiredPageId, redirectHash } from "../lib/adminRoutes.js";
import { canOpenPage, resolveRoute, visibleNavGroups } from "../lib/access.js";
import { breadcrumbFor } from "../lib/shellNav.js";
import { needsYouToday } from "../lib/dashboardToday.js";
import {
  VENUE_CLAIMS_COUNT_EVENT,
  latestVenueClaimsCount,
  publishVenueClaimsCount,
  venueClaimsWaitingState,
  venueClaimsWaitingTitle,
} from "../lib/venueClaimsWaiting.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const admin = { email: "a@example.test", role: "admin", status: "active", areas: ["admin_console", "crm", "beta_leads"] };
const growth = { email: "g@example.test", role: "growth", status: "active", areas: ["role_home", "crm", "beta_leads"] };

describe("#4711 1 — Venue claims is in the menu under Business, right after Brands", () => {
  it("is one item with its own icon", () => {
    const business = NAV_GROUPS.find((g) => g.label === "Business");
    const ids = business.items.map((item) => item.id);
    assert.equal(ids.indexOf("claims"), ids.indexOf("brands") + 1);
    const item = NAV_ITEMS.find((i) => i.id === "claims");
    assert.deepEqual(item, { id: "claims", label: "Venue claims", icon: "MapPinCheck" });
    assert.equal(NAV_ITEMS.filter((i) => i.icon === "MapPinCheck").length, 1, "the icon is used once");
    const sidebar = read("components/layout/Sidebar.jsx");
    assert.match(sidebar, /\n {2}MapPinCheck,\n\};/, "MapPinCheck is registered in ICON_MAP");
  });
  it("shows only to people who may open the queue", () => {
    const has = (access) => visibleNavGroups(NAV_GROUPS, access).some((g) => g.items.some((i) => i.id === "claims"));
    assert.equal(has(admin), true);
    assert.equal(has(growth), false);
  });
  it("carries the waiting count and says it", () => {
    const sidebar = stripComments(read("components/layout/Sidebar.jsx"));
    assert.ok(sidebar.includes("const claimsWaiting = useVenueClaimsWaiting();"));
    assert.ok(sidebar.includes('item.id === "claims" ? claimsWaiting.count || 0'));
    assert.ok(sidebar.includes('item.id === "claims" && waiting > 0 ? `${item.label}, ${waiting} waiting`'));
  });
});

describe("#4711 2 — #/claims is its own page, marked current in the menu", () => {
  it("is an App page, not a retired id", () => {
    assert.equal(Object.hasOwn(RETIRED_PAGE_REDIRECTS, "claims"), false);
    assert.equal(isRetiredPageId("claims"), false);
    assert.equal(redirectHash("#/claims"), null);
    const app = read("App.jsx");
    assert.match(app, /\n {2}claims: VenueClaimsPage,/);
    assert.match(app, /import \{ BrandsPage, VenueClaimsPage \} from "\.\/pages\/BrandsPage";/);
  });
  it("the old Brands tab address moves to it, keeping the rest of the address", () => {
    assert.equal(redirectHash("#/brands?tab=claims"), "#/claims");
    assert.equal(redirectHash("#/brands?tab=claims&venueId=v1"), "#/claims?venueId=v1");
    assert.equal(redirectHash("#/brands?tab=venues"), null, "the other tools stay inside Brands");
  });
  it("opens for an admin, is refused to others, and reads Business › Venue claims", () => {
    const known = ["overview", "brands", "claims", "home"];
    assert.deepEqual(resolveRoute("claims", admin, known), { pageId: "claims", denied: false, requestedId: "claims" });
    assert.equal(resolveRoute("claims", growth, known).denied, true);
    assert.equal(canOpenPage(growth, "claims"), false);
    assert.deepEqual(breadcrumbFor("claims", "Venue claims", NAV_GROUPS), [{ label: "Business" }, { label: "Venue claims" }]);
  });
  it("every link to the queue uses #/claims", () => {
    const brands = read("pages/BrandsPage.jsx");
    assert.ok(brands.includes('label="Venue claims waiting" href="#/claims"'));
    assert.ok(read("components/brands/BrandDrawer.jsx").includes('<PageLink href="#/claims"'));
  });
});

describe("#4711 3 — Brands shows its tab row, with the count on Venue claims", () => {
  const brands = stripComments(read("pages/BrandsPage.jsx"));
  it("All brands, then each tool the person may open, over the existing addresses", () => {
    assert.ok(brands.includes('{ id: ALL_BRANDS_TAB, label: "All brands" }'));
    assert.ok(brands.includes(".filter(([, tool]) => canOpenOwnPage(access, tool.hosts))"));
    assert.ok(brands.includes('if (id === "claims") return "#/claims";'));
    assert.ok(brands.includes("return `#/brands?tab=${encodeURIComponent(id)}`;"));
  });
  it("is drawn on the list, on each tool and on the Venue claims page", () => {
    assert.ok(brands.includes("tabs={<BrandsTabs current={ALL_BRANDS_TAB} />}"));
    assert.ok(brands.includes("<BrandsTabs current={tab} />"));
    assert.ok(brands.includes('<BrandsTabs current="claims" />'));
    assert.equal(brands.includes("Back to Brands"), false, "the tab row is the way back");
  });
  it("the Venue claims tab shows the waiting count only when it has loaded", () => {
    assert.ok(brands.includes('const n = claims.status === "ready" ? claims.count : 0;'));
    assert.ok(brands.includes("<span className=\"sr-only\">, {n} waiting</span>"));
  });
});

describe("#4711 4 — the Dashboard to-do", () => {
  it("N venue claims waiting, with a Review claims button to the queue", () => {
    const items = needsYouToday({ claims: { status: "ready", count: 2 } });
    const item = items.find((i) => i.id === "venue-claims-waiting");
    assert.ok(item);
    assert.equal(item.title, "2 venue claims waiting");
    assert.equal(item.href, "#/claims");
    assert.equal(item.actionLabel, "Review claims");
    assert.equal(item.areaLabel, "Business");
    assert.equal(needsYouToday({ claims: { status: "ready", count: 1 } })[0].title, "1 venue claim waiting");
  });
  it("nothing when none wait, or while loading", () => {
    assert.equal(needsYouToday({ claims: { status: "ready", count: 0 } }).length, 0);
    assert.equal(needsYouToday({ claims: { status: "loading", count: null } }).length, 0);
  });
  it("a failed read is a failed item with Retry, never nothing", () => {
    const [item] = needsYouToday({ claims: { status: "error", count: null } });
    assert.equal(item.id, "claims-failed");
    assert.equal(item.retry, "claims");
    assert.equal(item.title, "Couldn't check venue claims");
  });
  it("the page passes the count, its Retry and the button's words", () => {
    const page = stripComments(read("pages/OverviewPage.jsx"));
    assert.ok(page.includes("const claims = useVenueClaimsWaiting();"));
    assert.ok(page.includes("announcements: isAdmin ? pushes : undefined, claims });"));
    assert.ok(page.includes("claims: () => claims.refetch?.()"));
    assert.ok(page.includes('{item.actionLabel || "Open"}'));
  });
});

describe("#4711 5 — one count, refreshed after a review", () => {
  it("a failed read is an error, never 0; no access reads 0", () => {
    assert.deepEqual(venueClaimsWaitingState({ enabled: true, data: null, error: new Error("x") }).status, "error");
    assert.equal(venueClaimsWaitingState({ enabled: true, data: null, error: new Error("x") }).count, null);
    assert.deepEqual(venueClaimsWaitingState({ enabled: true, data: null, error: null }), { status: "loading", count: null, error: null });
    assert.deepEqual(venueClaimsWaitingState({ enabled: true, data: 3 }), { status: "ready", count: 3, error: null });
    assert.deepEqual(venueClaimsWaitingState({ enabled: true, data: 0 }), { status: "ready", count: 0, error: null });
    assert.equal(venueClaimsWaitingState({ enabled: true, data: "nope" }).status, "error");
    assert.deepEqual(venueClaimsWaitingState({ enabled: false, data: null, error: null }), { status: "ready", count: 0, error: null });
    assert.equal(venueClaimsWaitingTitle(1), "1 venue claim waiting");
    assert.equal(venueClaimsWaitingTitle(4), "4 venue claims waiting");
  });
  it("counts pending_review claims on the server and throws on a failed read", () => {
    const service = read("services/adminClaimsService.js");
    const fn = service.slice(service.indexOf("export async function countPendingClaims"), service.indexOf("export async function listVerifiedClaims"));
    assert.ok(fn.includes('.select("id", { count: "exact", head: true })'));
    assert.ok(fn.includes('.eq("claim_status", "pending_review")'));
    assert.ok(fn.includes("if (error) throw error;"));
  });
  it("the hook polls only for people who may open the queue, and the queue refreshes it after a review", () => {
    const hook = stripComments(read("hooks/useVenueClaimsWaiting.js"));
    assert.ok(hook.includes('const enabled = canOpenPage(access, "claims");'));
    assert.ok(hook.includes("window.addEventListener(VENUE_CLAIMS_CHANGED, refresh);"));
    const claims = stripComments(read("pages/ClaimsPage.jsx"));
    assert.match(claims, /const data = await reviewClaim\(venueId, action, opts\);\s*announceVenueClaimsChange\(\);/);
  });
});

// #4711 rework (tester P2-1): the menu badge and the Brands tab used to keep
// their own answers, so after a review the copy that lost the in-flight race
// kept the old number for up to 60 s. Now every answer goes to one count.
// FAILS-ON-REVERT: a hook that shows only its own poll.data fails the source
// check; a publish that does not tell every listener fails the store check.
describe("#4711 6 — one shared count: after a review every badge updates together", () => {
  it("a published count reaches every surface at once, and only real changes are announced", () => {
    const hadWindow = Object.hasOwn(globalThis, "window");
    const previous = globalThis.window;
    globalThis.window = new EventTarget();
    try {
      const menuBadge = [];
      const brandsTab = [];
      window.addEventListener(VENUE_CLAIMS_COUNT_EVENT, (e) => menuBadge.push(e.detail));
      window.addEventListener(VENUE_CLAIMS_COUNT_EVENT, (e) => brandsTab.push(e.detail));
      publishVenueClaimsCount(3);
      publishVenueClaimsCount(3); // the second copy's identical answer: no event
      publishVenueClaimsCount(2); // a claim was approved
      publishVenueClaimsCount("nope");
      publishVenueClaimsCount(-1);
      assert.deepEqual(menuBadge, [3, 2]);
      assert.deepEqual(brandsTab, [3, 2]);
      assert.equal(latestVenueClaimsCount(), 2);
    } finally {
      if (hadWindow) globalThis.window = previous;
      else delete globalThis.window;
    }
  });
  it("every copy of the hook publishes what it reads and shows the shared count", () => {
    const hook = stripComments(read("hooks/useVenueClaimsWaiting.js"));
    assert.match(hook, /async function loadAndPublish\(\) \{\s*const count = await countPendingClaims\(\);\s*publishVenueClaimsCount\(count\);\s*return count;\s*\}/);
    assert.ok(hook.includes("useOpsPoll(loadAndPublish,"));
    assert.ok(hook.includes("const [shared, setShared] = useState(latestVenueClaimsCount);"));
    assert.ok(hook.includes("window.addEventListener(VENUE_CLAIMS_COUNT_EVENT, onCount);"));
    assert.ok(hook.includes("data: shared ?? poll.data"));
    // The menu, the Brands tab and the Dashboard all read this one hook.
    for (const file of ["components/layout/Sidebar.jsx", "pages/BrandsPage.jsx", "pages/OverviewPage.jsx"]) {
      assert.ok(read(file).includes("useVenueClaimsWaiting()"), file);
    }
  });
});
