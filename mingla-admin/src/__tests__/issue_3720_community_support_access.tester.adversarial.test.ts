import {
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  AREA,
  BLOG_AREA,
  COMMUNITY_OPERATIONS_AREA,
  COMMUNITY_SUPPORT_AREA,
  DATA_ROOM_AREA,
  PAGE_ADDITIONAL_AREAS,
  SUPPORT_OPERATIONS_AREA,
  TEAM_NOTIFICATIONS_AREA,
  canOpenPage,
} from "../lib/access.js";
import { communitySupportTabsForAccess } from "../lib/communitySupportAccess.js";

const tabs = [
  "overview", "announcements", "roadmap", "support", "email", "team", "availability",
].map((id) => ({ id, label: id }));
const access = (...areas: string[]) => ({
  email: "adversary@example.test",
  role: "growth",
  status: "active",
  areas,
});

Deno.test("a sub-capability alone cannot open any Admin page", () => {
  for (const area of [SUPPORT_OPERATIONS_AREA, COMMUNITY_OPERATIONS_AREA]) {
    const candidate = access(area);
    // #4130 Wave 6: the Support and Community pages carry the console's access.
    for (const page of ["community-support", "support", "community", "overview", "admin", "email", "__proto__", "constructor"]) {
      assertEquals(canOpenPage(candidate, page), false, `${area} unexpectedly opened ${page}`);
    }
  }
});

Deno.test("additional page exceptions stay one-to-one with server capabilities", () => {
  assertEquals(PAGE_ADDITIONAL_AREAS, {
    "community-support": [COMMUNITY_SUPPORT_AREA],
    // #4255 W4: Messages took over the Notifications page and its access.
    messages: [TEAM_NOTIFICATIONS_AREA],
    "data-room": [DATA_ROOM_AREA],
    // #4383: the Email, Blog and Links page screens, each with the area its
    // old tab had (the #4255 support-content pseudo page is gone).
    email: [AREA.EMAIL_DRAFTS],
    blog: [BLOG_AREA],
    links: [SUPPORT_OPERATIONS_AREA],
    // #4452 §7.0/§7.2: Brand groups keeps its old tab's Support area; Forms and
    // Website pages open to forms_can_view (Website editor, crm, beta_leads).
    "brand-groups": [SUPPORT_OPERATIONS_AREA],
    // [TEST-MOD #4420] the Feature guide's own screen keeps its old tab's Support area.
    "feature-guide": [SUPPORT_OPERATIONS_AREA],
    forms: [AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS],
    "website-pages": [AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS],
    // [TEST-MOD #4847] Flows is Forms grown up: exactly Forms' areas, never a Support area.
    flows: [AREA.WEBSITE, AREA.CRM, AREA.BETA_LEADS],
    // [TEST-MOD #4677] Support lives in Work: the Support area opens Work for its Support panel.
    "work-board": [SUPPORT_OPERATIONS_AREA],
  });
  const candidate = access(COMMUNITY_SUPPORT_AREA, SUPPORT_OPERATIONS_AREA);
  assertEquals(canOpenPage(candidate, "community-support"), true);
  for (const page of ["overview", "announcements", "roadmap", "email", "team", "availability", "push"]) {
    assertEquals(canOpenPage(candidate, page), false, `scoped staff unexpectedly opened ${page}`);
  }
  // #4383: Support staff open the Links page, as they opened its tab.
  assertEquals(canOpenPage(candidate, "links"), true);
  // #4847: Support and Community staff do not open Flows (it needs Website, CRM or Beta leads).
  assertEquals(canOpenPage(candidate, "flows"), false);
  // #4255 W4: Notifications is the Messages page now.
  assertEquals(canOpenPage(access(TEAM_NOTIFICATIONS_AREA), "messages"), true);
  assertEquals(canOpenPage(access(TEAM_NOTIFICATIONS_AREA), "data-room"), false);
  assertEquals(canOpenPage(access(DATA_ROOM_AREA), "data-room"), true);
  assertEquals(canOpenPage(access(DATA_ROOM_AREA), "messages"), false);
});

Deno.test("hash manipulation cannot add a forbidden tab", () => {
  const supportTabs = communitySupportTabsForAccess(
    access(COMMUNITY_SUPPORT_AREA, SUPPORT_OPERATIONS_AREA),
    tabs,
  ).map((tab: { id: string }) => tab.id);
  // #4130 Wave 6: Availability is the Support header switch, not a tab, and
  // Overview was retired; neither is granted by any area any more.
  assertEquals(supportTabs, ["support"]);

  const communityTabs = communitySupportTabsForAccess(
    access(COMMUNITY_SUPPORT_AREA, COMMUNITY_OPERATIONS_AREA),
    tabs,
  ).map((tab: { id: string }) => tab.id);
  assertEquals(communityTabs, []);
});

Deno.test("full-admin tabs still depend only on the original admin_console area", () => {
  assertEquals(
    communitySupportTabsForAccess(access(AREA.ADMIN_CONSOLE), tabs)
      .map((tab: { id: string }) => tab.id),
    tabs.map((tab) => tab.id),
  );
  assertEquals(
    communitySupportTabsForAccess(access(COMMUNITY_SUPPORT_AREA), tabs),
    [],
  );
});
