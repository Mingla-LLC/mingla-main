// MINGLA-INVARIANT: I-4420-OLD-ADDRESSES-LAND | issue #4420 | every old Community, console and Roadmap address is rewritten to a page that exists, never a blank page; the table in lib/supportCommunityTabs.js RETIRED_TAB_REDIRECTS is the one source.
// MINGLA-INVARIANT: I-4420-FEATURE-GUIDE-ACCESS-UNCHANGED | issue #4420 | the Feature guide screen opens to exactly who could open its old Community tab (full admins and the Support area), and nobody gains or loses Support, Announcements or the Communications Overview.
// MINGLA-INVARIANT: I-4420-NO-DEAD-ROUTE | issue #4420 | every menu id and every App route names a page component imported from a file that exists.
//
// Issue #4420 (step 6) — Community and the Roadmap screen are retired, the
// Feature guide is its own Communications screen, Brand groups "Send to
// Product" became "Create ticket".
//
//   R-1  the full old-address table (#/community and every tab, the console
//        #/community-support and every tab, #/roadmap and its card, with the
//        query values each carried), through App's own redirectHash
//   R-2  the menu: no Community, no Roadmap; Feature guide under Communications
//   R-3  access: the Feature guide screen per persona equals its old tab; the
//        pages around it are unchanged
//   R-4  no route or menu id points at a missing page component; retired
//        files are gone; the capability contract names live panels only
//   R-5  shipped-wording approval stays completable on the Work card; nothing
//        links to the retired Roadmap screen
//   R-6  Brand groups Create ticket: brand linked, messages quoted, made from
//        brand_group; no Send to Product left
//
// FAILS-ON-REVERT: before this change `#/community?tab=feature-guide` has no
// redirect and lib/supportCommunityTabs.js has no RETIRED_TAB_REDIRECTS, so
// the import below fails and every block reds.
//
// Run: node --test src/__tests__/issue4420_admin_redirects.implementor.test.js
// (from mingla-admin; pure logic and source assertions: no install needed).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { redirectFallback, redirectHash, isRetiredPageId } from "../lib/adminRoutes.js";
import {
  RETIRED_TAB_REDIRECTS,
  consoleRedirectHash,
  pageTabsFor,
} from "../lib/supportCommunityTabs.js";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";
import {
  AREA,
  COMMUNITY_OPERATIONS_AREA,
  COMMUNITY_SUPPORT_AREA,
  SUPPORT_OPERATIONS_AREA,
  canOpenPage,
  applyRouteFallback,
  resolveRoute,
} from "../lib/access.js";
import { communitySupportTabsForAccess } from "../lib/communitySupportAccess.js";
import { COMMUNITY_SUPPORT_TAB_CONTRACT } from "../lib/communitySupportCapabilityContract.js";
import { brandGroupTicketPrefill } from "../lib/supportInboxModel.js";
import { buildTicketPayload } from "../lib/ticketModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..");
const read = (rel) => fs.readFileSync(path.join(src, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(src, rel));

// Every page id App.jsx mounts, and the file each component is imported from.
function appRoutes() {
  const app = read("App.jsx");
  const imports = new Map();
  for (const m of app.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(\.\/pages\/[^"]+)"/g)) {
    for (const name of m[1].split(",").map((s) => s.trim()).filter(Boolean)) imports.set(name, m[2]);
  }
  const block = app.slice(app.indexOf("const PAGES = {"), app.indexOf("};", app.indexOf("const PAGES = {")));
  const routes = new Map();
  for (const m of block.matchAll(/^\s*("?[a-z][a-z0-9-]*"?):\s*([A-Za-z]+),/gm)) routes.set(m[1].replace(/"/g, ""), m[2]);
  return { imports, routes };
}
const ROUTE_IDS = [...appRoutes().routes.keys()];

const persona = (areas, role = "growth") => ({ email: "p@x.test", role, status: "active", areas });
const PERSONAS = {
  fullAdmin: persona([AREA.ADMIN_CONSOLE, AREA.TEAM_MANAGE, AREA.CRM, COMMUNITY_SUPPORT_AREA, SUPPORT_OPERATIONS_AREA, COMMUNITY_OPERATIONS_AREA], "admin"),
  supportStaff: persona([COMMUNITY_SUPPORT_AREA, SUPPORT_OPERATIONS_AREA]),
  communityOnly: persona([COMMUNITY_SUPPORT_AREA, COMMUNITY_OPERATIONS_AREA]),
  emailWriter: persona([AREA.EMAIL_DRAFTS, "blog"]),
  crmOnly: persona([AREA.CRM, AREA.BETA_LEADS]),
  nothing: persona([]),
};

describe("R-1 every old address lands on a page that exists", () => {
  const TABLE = [
    // [TEST-MOD #4677] every address that opened the Support inbox opens the Support panel in Work.
    // #/community and each of its six tabs (plus the query values they carried)
    ["#/community", "#/work-board?support=open"],
    ["#/community?tab=ideas", "#/work-board?support=open"],
    ["#/community?tab=ideas&post=p1", "#/work-board?support=open"],
    ["#/community?tab=questions&post=q1", "#/work-board?support=open"],
    ["#/community?tab=moderation&report=r1", "#/work-board?support=open"],
    ["#/community?tab=product", "#/work-board?type=tickets"],
    ["#/community?tab=product&signal=11111111-1111-1111-1111-111111111111", "#/work-board?type=tickets"],
    ["#/community?tab=enquiry-reports", "#/work-board?support=open"],
    ["#/community?tab=enquiry-reports&reported=e1", "#/work-board?support=open"],
    ["#/community?tab=feature-guide", "#/feature-guide"],
    ["#/community?tab=feature-guide&capability=checkout-tickets", "#/feature-guide?capability=checkout-tickets"],
    // tabs that moved earlier (#4383, #4452) keep working from #/community
    ["#/community?tab=announcements", "#/push?tab=sent"],
    ["#/community?tab=brand-groups&group=g1", "#/brand-groups?group=g1"],
    ["#/community?group=g1", "#/brand-groups?group=g1"],
    ["#/community?brand=b1", "#/brand-groups?brand=b1"],
    ["#/community?tab=roadmap", "#/push?tab=sent"],
    ["#/community?tab=roadmap&card=c1", "#/push?tab=sent"],
    ["#/community?tab=nonsense", "#/work-board?support=open"],
    // the console's server-built alert links
    ["#/community-support", "#/work-board?support=open"],
    ["#/community-support?tab=support&ticket=t1", "#/work-board?support=open"],
    ["#/community-support?tab=team", "#/admin"],
    ["#/community-support?tab=ideas", "#/work-board?support=open"],
    ["#/community-support?tab=questions", "#/work-board?support=open"],
    ["#/community-support?tab=moderation", "#/work-board?support=open"],
    ["#/community-support?tab=product&signal=s1", "#/work-board?type=tickets"],
    ["#/community-support?tab=enquiry-reports", "#/work-board?support=open"],
    ["#/community-support?tab=feature-guide", "#/feature-guide"],
    ["#/community-support?tab=roadmap&card=c1", "#/push?tab=sent"],
    ["#/community-support?tab=email", "#/email"],
    ["#/community-support?tab=overview", "#/work-board?support=open"],
    ["#/community-support?tab=availability", "#/work-board?support=open"],
    ["#/community-support?tab=", "#/work-board?support=open"],
    // the Roadmap screen and its card links ([TEST-MOD #4931] they and every Announcements address open Push on Sent)
    ["#/announcements", "#/push?tab=sent"],
    ["#/announcements?x=1", "#/push?tab=sent"],
    ["#/roadmap", "#/push?tab=sent"],
    ["#/roadmap?card=c1", "#/push?tab=sent"],
    ["#/roadmap?card=c1&view=scheduled", "#/push?tab=sent"],
    // [TEST-MOD #4677] the Support page is retired: its inbox opens the Work Support panel,
    // People and roles opens Team and roles; its Email, Blog and Links tabs still go to their screens.
    ["#/support", "#/work-board?support=open"],
    ["#/support?conversation=c1", "#/work-board?support=open&conversation=c1"],
    ["#/support?ticket=c1", "#/work-board?support=open&conversation=c1"],
    ["#/support?tab=team", "#/admin"],
    ["#/support?tab=blog&post=x", "#/blog?post=x"],
  ];

  for (const [from, to] of TABLE) {
    it(`${from} -> ${to}`, () => {
      assert.equal(redirectHash(from), to);
    });
  }

  it("every target is a page App mounts (never a blank page)", () => {
    for (const [from] of TABLE) {
      const page = redirectHash(from).slice(2).split("?")[0];
      assert.ok(ROUTE_IDS.includes(page), `${from} lands on ${page}, which App does not mount`);
    }
  });

  it("community, roadmap and community-support are retired ids; live pages are not rewritten", () => {
    // [TEST-MOD #4677] support is a retired id too.
    for (const id of ["community", "roadmap", "announcements", "community-support", "support"]) assert.equal(isRetiredPageId(id), true, id);
    for (const hash of ["#/feature-guide", "#/push?tab=sent", "#/work-board?type=tickets", "#/work-board?support=open"]) {
      assert.equal(redirectHash(hash), null, hash);
    }
    assert.equal(ROUTE_IDS.includes("community"), false);
    assert.equal(ROUTE_IDS.includes("roadmap"), false);
    assert.equal(ROUTE_IDS.includes("announcements"), false);
    assert.equal(ROUTE_IDS.includes("support"), false);
  });

  it("every retired-tab row points at a mounted page (the table is data)", () => {
    for (const [tab, rule] of Object.entries(RETIRED_TAB_REDIRECTS)) {
      assert.ok(ROUTE_IDS.includes(rule.page), `${tab} -> ${rule.page}`);
      assert.equal(consoleRedirectHash(`#/community?tab=${tab}`).split("?")[0], `#/${rule.page}`);
    }
  });

  it("adversarial: hostile or odd tab values still land on Support", () => {
    for (const tab of ["__proto__", "constructor", "toString", "%00", "feature-guide%20"]) {
      const out = redirectHash(`#/community?tab=${tab}`);
      assert.ok(out.startsWith("#/work-board?support=open"), `${tab} -> ${out}`); // [TEST-MOD #4677]
    }
  });
});

describe("R-1b Product board addresses fall back to Support without the Work board", () => {
  // Real seats always hold a home (role_home or admin_console).
  const home = (p) => ({ ...p, areas: [...p.areas, AREA.ROLE_HOME] });
  it("only Product board addresses carry a fallback", () => {
    // [TEST-MOD #4677] Support staff open Work now (its Support panel), so the Product board
    // needs no fallback; only the old Roadmap address keeps one (Work).
    for (const hash of ["#/community?tab=product", "#/community?tab=product&signal=s1", "#/community-support?tab=product"]) {
      assert.equal(redirectFallback(hash), null, hash);
    }
    for (const hash of ["#/community?tab=ideas", "#/community", "#/community?tab=feature-guide", "#/work-board?type=tickets", "#/support", "", null]) {
      assert.equal(redirectFallback(hash), null, String(hash));
    }
  });
  it("F6: the old Roadmap address falls back to Support, then to the standard refusal", () => {
    // [TEST-MOD #4677] the fallback is Work (its Support panel), the Support page being retired.
    for (const hash of ["#/roadmap", "#/roadmap?card=c1", "#/community?tab=roadmap", "#/announcements", "#/community?tab=announcements"]) assert.equal(redirectFallback(hash), "work-board", hash);
    const ann = resolveRoute("push", home(PERSONAS.supportStaff), ROUTE_IDS);
    assert.equal(ann.denied, true);
    assert.equal(applyRouteFallback(ann, "work-board", home(PERSONAS.supportStaff), ROUTE_IDS).pageId, "work-board");
    const none = applyRouteFallback(resolveRoute("push", home(PERSONAS.emailWriter), ROUTE_IDS), "work-board", home(PERSONAS.emailWriter), ROUTE_IDS);
    assert.equal(none.denied, true);
    assert.notEqual(none.pageId, "work-board");
  });
  it("Support staff without the Work board land on Support, not a refusal", () => {
    // [TEST-MOD #4677] Support staff without the Work board open Work itself (the Support panel alone).
    const route = resolveRoute("work-board", home(PERSONAS.supportStaff), ROUTE_IDS);
    assert.deepEqual([route.pageId, route.denied], ["work-board", false]);
  });
  it("Work board users still land on Work; nobody is widened", () => {
    assert.equal(resolveRoute("work-board", home(PERSONAS.crmOnly), ROUTE_IDS).pageId, "work-board");
    assert.equal(resolveRoute("work-board", PERSONAS.fullAdmin, ROUTE_IDS).pageId, "work-board");
    // Neither the Work board nor Support: the usual refusal.
    const none = resolveRoute("work-board", home(PERSONAS.emailWriter), ROUTE_IDS);
    assert.equal(none.denied, true);
    // [TEST-MOD #4677] the only widening is the Support area onto Work (for the Support panel).
    assert.equal(resolveRoute("work-board", home(PERSONAS.communityOnly), ROUTE_IDS).denied, true);
  });
  it("App hands the fallback from the old address to the route", () => {
    const app = read("App.jsx");
    assert.match(app, /const fallback = redirectFallback\(window\.location\.hash\);\n\s+const requested = getTabFromHash\(\);/);
    assert.match(app, /applyRouteFallback\(resolved, nav\.fallback, access, PAGE_IDS\)/);
  });
});

describe("R-2 the menu", () => {
  const ids = NAV_ITEMS.map((i) => i.id);
  it("lists neither Community nor Roadmap", () => {
    assert.equal(ids.includes("community"), false);
    assert.equal(ids.includes("roadmap"), false);
  });
  it("lists the Feature guide under Communications, and Support under Support", () => {
    const comms = NAV_GROUPS.find((g) => g.label === "Communications");
    assert.ok(comms.items.some((i) => i.id === "feature-guide" && i.label === "Feature guide"));
    assert.equal(comms.items.some((i) => i.id === "announcements"), false); // [TEST-MOD #4931] a push is the one kind of message
    assert.ok(comms.items.some((i) => i.id === "push"));
    // [TEST-MOD #4677] the Support group is retired: Support lives in Work.
    assert.equal(NAV_GROUPS.some((g) => g.label === "Support"), false);
  });
  it("Support keeps Inbox and People and roles", () => {
    // [TEST-MOD #4677] the Support page is retired, so no page has console tabs.
    assert.equal(pageTabsFor("support"), null);
    assert.equal(pageTabsFor("community"), null);
  });
});

describe("R-3 access is unchanged around the move", () => {
  // The old Feature guide tab: open to whoever could open the Community page
  // (the console's union) AND see the tab (full admins or the Support area).
  const oldFeatureGuide = (access) =>
    canOpenPage(access, "community-support") &&
    (access.areas.includes(AREA.ADMIN_CONSOLE) || access.areas.includes(SUPPORT_OPERATIONS_AREA));
  // [TEST-MOD #4677] the Support page is retired: nobody opens #/support (it
  // redirects); Support staff open Work for its Support panel instead.
  const EXPECT = {
    fullAdmin: { "feature-guide": true, support: true /* the admin default area; #/support itself redirects */, "work-board": true, push: true, communications: true },
    supportStaff: { "feature-guide": true, support: false, "work-board": true, push: false, communications: true },
    communityOnly: { "feature-guide": false, support: false, push: false, communications: false },
    emailWriter: { "feature-guide": false, support: false, push: false, communications: true },
    crmOnly: { "feature-guide": false, support: false, push: false, communications: false },
    nothing: { "feature-guide": false, support: false, push: false, communications: false },
  };
  for (const [name, access] of Object.entries(PERSONAS)) {
    it(`${name}: Feature guide equals the old tab; Support, Push, Overview as before`, () => {
      assert.equal(canOpenPage(access, "feature-guide"), oldFeatureGuide(access), "Feature guide vs old tab");
      for (const [page, want] of Object.entries(EXPECT[name])) {
        assert.equal(canOpenPage(access, page), want, `${name} ${page}`);
      }
    });
  }
  it("invited (not active) people open none of them", () => {
    const invited = { ...PERSONAS.fullAdmin, status: "invited" };
    for (const page of ["feature-guide", "support", "push", "communications"]) assert.equal(canOpenPage(invited, page), false, page);
  });
  it("the Support page shows the inbox to the Support area and People and roles to admins only", () => {
    // [TEST-MOD #4677] the Support page is retired. The inbox is the Work Support panel
    // (the Support area and admins); support roles are set in Team and roles (admins).
    assert.equal(COMMUNITY_SUPPORT_TAB_CONTRACT.support.page, "work-board");
    assert.equal(COMMUNITY_SUPPORT_TAB_CONTRACT.team.page, "admin");
    assert.equal(canOpenPage(PERSONAS.supportStaff, "work-board"), true);
    assert.equal(canOpenPage(PERSONAS.communityOnly, "work-board"), false);
  });
  it("the Feature guide screen passes canManage only to full admins, as the tab did", () => {
    const page = read("pages/communications/FeatureGuidePage.jsx");
    assert.match(page, /<FeatureGuidePanel canManage=\{isAdmin\} \/>/);
  });
});

describe("R-4 no dead routes, no dead files, a contract of live panels", () => {
  it("every App route names a component imported from a page file that exists and exports it", () => {
    const { imports, routes } = appRoutes();
    assert.ok(routes.size > 30, `parsed ${routes.size} routes`);
    for (const [id, component] of routes) {
      const from = imports.get(component);
      assert.ok(from, `${id}: ${component} is not imported from ./pages`);
      const file = `${from.replace(/^\.\//, "")}.jsx`;
      assert.ok(exists(file), `${id}: ${file} is missing`);
      assert.match(read(file), new RegExp(`export (function|const) ${component}\\b`), `${id}: ${file} does not export ${component}`);
    }
  });
  it("every menu id is an App route", () => {
    for (const item of NAV_ITEMS) assert.ok(ROUTE_IDS.includes(item.id), `menu ${item.id} has no route`);
  });
  it("every menu icon is in the Sidebar's icon map", () => {
    const sidebar = read("components/layout/Sidebar.jsx");
    for (const item of NAV_ITEMS) assert.match(sidebar, new RegExp(`\\b${item.icon.replace("Map", "Map(: MapIcon)?")}\\b`), item.icon);
  });
  it("the retired files are gone", () => {
    for (const rel of [
      "pages/CommunitySupportPage.jsx",
      "pages/communications/RoadmapPage.jsx",
      "components/community/RoadmapPanel.jsx",
      "components/community/IdeasPanel.jsx",
      "components/community/QuestionsPanel.jsx",
      "components/community/ModerationPanel.jsx",
      "components/community/ReportedEnquiriesPanel.jsx",
      "components/community/CommunitySupportNavigation.jsx",
      "components/community/CutoverPanel.jsx",
      "components/community/AvailabilityPanel.jsx",
      "components/support/SendToProductModal.jsx",
    ]) assert.equal(exists(rel), false, rel);
  });
  it("the capability contract has no retired rows and every panel it names exists", () => {
    for (const id of ["ideas", "questions", "moderation", "enquiry-reports", "product", "roadmap"]) {
      assert.equal(Object.hasOwn(COMMUNITY_SUPPORT_TAB_CONTRACT, id), false, id);
    }
    const fg = COMMUNITY_SUPPORT_TAB_CONTRACT["feature-guide"];
    assert.equal(fg.page, "feature-guide");
    assert.equal(fg.area, SUPPORT_OPERATIONS_AREA);
    assert.equal(fg.panel, "components/community/FeatureGuidePanel.jsx");
    for (const rpc of ["admin_list_reported_enquiries", "admin_enquiry_dismiss_report", "admin_enquiry_block_everywhere"]) {
      assert.ok(COMMUNITY_SUPPORT_TAB_CONTRACT.support.rpcs.includes(rpc), rpc);
    }
    for (const [id, row] of Object.entries(COMMUNITY_SUPPORT_TAB_CONTRACT)) {
      assert.ok(exists(row.panel), `${id}: ${row.panel}`);
      assert.ok(row.page === "support" || ROUTE_IDS.includes(row.page), `${id}: page ${row.page}`);
    }
  });
  it("the Feature guide impact contract names the new screen", () => {
    const contract = JSON.parse(fs.readFileSync(path.resolve(src, "../../docs/contracts/feature-guide-impact.json"), "utf8"));
    const guide = contract.mappings.find((m) => m.capability_key === "staff-feature-guide");
    assert.ok(guide.paths.includes("mingla-admin/src/components/community/FeatureGuidePanel.jsx"));
    assert.ok(guide.paths.includes("mingla-admin/src/pages/communications/FeatureGuidePage.jsx"));
    // [TEST-MOD #4420] The earlier "names no deleted file" assertion is gone:
    // the PR links check needs an owner in this contract for every path a pull
    // request changes, deleted files included, so the files this pass deletes
    // stay listed until a later change prunes them.
    for (const p of ["pages/SupportPage.jsx", "components/community/BrandGroupTicketModal.jsx"]) {
      assert.ok(contract.mappings.some((m) => m.paths.includes(`mingla-admin/src/${p}`)), p);
    }
  });
});

describe("R-5 shipped-wording approval still works without the Roadmap screen", () => {
  it("the Work card's own wording editor is still mounted for roadmap approval cards", () => {
    assert.match(read("components/ops/WorkDetail.jsx"), /<CardWording card=\{card\}/);
    const panels = read("components/ops/CardPersonPanels.jsx");
    assert.match(panels, /isRoadmapApproval\(card\)/);
    assert.match(panels, /<WordingCard /);
    const wording = read("components/ops/WordingQueue.jsx");
    assert.match(wording, /upsertRoadmapCard\(/);
    assert.match(wording, />Publish</);
    assert.match(wording, />Not needed</);
  });
  it("nothing in Admin links to the retired Roadmap screen", () => {
    for (const rel of ["components/ops/WorkDetail.jsx", /* [TEST-MOD #4794] ReviewQueue.jsx deleted */ "components/ops/WordingQueue.jsx", "lib/opsModel.js"]) {
      const text = read(rel);
      assert.doesNotMatch(text, /#\/roadmap/, rel);
      assert.doesNotMatch(text, /roadmapDraftHref|Open the draft in Roadmap|open the Roadmap/, rel);
    }
  });
});

describe("R-6 Brand groups make tickets", () => {
  it("the pre-fill links the brand, quotes the messages and fits the ticket limits", () => {
    const out = brandGroupTicketPrefill({ brandId: "b-1", brandName: "Lagos Lights", lines: ["Ada: The checkout page\nfreezes", "Tobi: same here"] });
    assert.equal(out.brandId, "b-1");
    assert.equal(out.title, "Lagos Lights: The checkout page freezes");
    assert.equal(out.whatIsWrong, "From the Lagos Lights Brand group:\n> Ada: The checkout page freezes\n> Tobi: same here");
    const long = brandGroupTicketPrefill({ brandId: "b-1", brandName: "B", lines: ["x".repeat(9000)] });
    assert.ok(long.title.length <= 160);
    assert.ok(long.whatIsWrong.length <= 4000);
  });
  it("adversarial: no brand means no ticket (the server would refuse brand_group without one)", () => {
    assert.equal(brandGroupTicketPrefill({ brandId: "", brandName: "X", lines: ["a"] }), null);
    assert.equal(brandGroupTicketPrefill({}), null);
  });
  it("the payload is made from brand_group with the brand id and no conversation", () => {
    const payload = buildTicketPayload({ type: "bug", title: "T", whatIsWrong: "W", productArea: "Checkout", owners: ["a@x.test"], due: "", conversationIds: [], brandId: "b-1" }, { createdFrom: "brand_group" });
    assert.equal(payload.created_from, "brand_group");
    assert.equal(payload.brand_id, "b-1");
    assert.equal(Object.hasOwn(payload, "conversation_ids"), false);
  });
  it("the panel opens the ticket form, not Send to Product", () => {
    const panel = read("components/community/BrandGroupsPanel.jsx");
    assert.match(panel, /<BrandGroupTicketModal/);
    assert.doesNotMatch(panel, /SendToProductModal|listProductSignals|Sent to Product/);
    const modal = read("components/community/BrandGroupTicketModal.jsx");
    assert.match(modal, /createdFrom="brand_group"/);
    assert.match(modal, /brandId=\{prefill\.brandId\}/);
    for (const rel of ["components/community/BrandGroupComposer.jsx", "components/community/BrandGroupThread.jsx"]) {
      const text = read(rel);
      assert.match(text, />Create ticket</, rel);
      assert.doesNotMatch(text, />Create product signal</, rel);
    }
  });
});
