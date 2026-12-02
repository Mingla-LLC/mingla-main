import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  AREA,
  BLOG_AREA,
  canOpenPage,
  COMMUNITY_OPERATIONS_AREA,
  COMMUNITY_SUPPORT_AREA,
  SUPPORT_OPERATIONS_AREA,
} from "../lib/access.js";
import { communitySupportTabsForAccess } from "../lib/communitySupportAccess.js";
import { SUPPORT_PAGE_TABS } from "../lib/supportCommunityTabs.js";

const read = (relative: string) =>
  Deno.readTextFile(new URL(`../${relative}`, import.meta.url));
// [TEST-MOD #4677] the Support page and desk are retired: Support is Work's
// Support panel, support roles are set in Team and roles.
const page = await read("components/ops/SupportPanel.jsx");
const team = await read("pages/AdminPage.jsx");
const auth = await read("context/AuthContext.jsx");

const tabs = [
  "overview",
  "announcements",
  "roadmap",
  "moderation",
  "support",
  "blog",
  "email",
  "team",
  "availability",
  "cutover",
].map((id) => ({ id, label: id }));
const access = (...areas: string[]) => ({
  email: "staff@example.test",
  role: "growth",
  status: "active",
  areas,
});

Deno.test("operational capability opens only Community & Support", () => {
  const supportAccess = access(
    AREA.ROLE_HOME,
    COMMUNITY_SUPPORT_AREA,
    SUPPORT_OPERATIONS_AREA,
  );
  assert(canOpenPage(supportAccess, "community-support"));
  assertEquals(canOpenPage(supportAccess, "overview"), false);
  assertEquals(canOpenPage(supportAccess, "admin"), false);
  assertEquals(canOpenPage(supportAccess, "email"), false);
});

Deno.test("full admins retain all tabs while scoped assignments see only safe tabs", () => {
  // [TEST-MOD-APPROVED #3720] Wave 7 adds the scoped moderation tab and keeps cutover Admin-only.
  assertEquals(
    communitySupportTabsForAccess(access(AREA.ADMIN_CONSOLE), tabs)
      .map((tab: { id: string }) => tab.id),
    tabs.map((tab) => tab.id),
  );
  // #4255: Blog follows its own area (blog), which the server gives every
  // active teammate; a Support row alone no longer shows it.
  assertEquals(
    communitySupportTabsForAccess(
      access(COMMUNITY_SUPPORT_AREA, SUPPORT_OPERATIONS_AREA, BLOG_AREA),
      tabs,
    )
      .map((tab: { id: string }) => tab.id),
    // #4130 Wave 6: Availability is the header switch and Overview was
    // retired, so no area grants either as a tab any more. #4383: Blog and
    // Email are Communications screens, not tabs.
    ["support"],
  );
  assertEquals(
    communitySupportTabsForAccess(
      access(COMMUNITY_SUPPORT_AREA, COMMUNITY_OPERATIONS_AREA),
      tabs,
    )
      .map((tab: { id: string }) => tab.id),
    [] /* [TEST-MOD #4420] Moderation retired with Community */,
  );
  assertEquals(
    communitySupportTabsForAccess(
      access(
        COMMUNITY_SUPPORT_AREA,
        SUPPORT_OPERATIONS_AREA,
        COMMUNITY_OPERATIONS_AREA,
        BLOG_AREA,
      ),
      tabs,
    ).map((tab: { id: string }) => tab.id),
    ["support"], // [TEST-MOD #4420] Moderation retired with Community
  );
  // #4130 Wave 6: a page opens on its first tab the person may see; for
  // Support staff that is the inbox.
  // [TEST-MOD #4677] the Support page has no tabs; Support staff open Work's Support panel.
  assertEquals(SUPPORT_PAGE_TABS.length, 0);
  assertEquals(canOpenPage(access(SUPPORT_OPERATIONS_AREA), "work-board"), true);
});

Deno.test("the page applies scoped tabs and keeps staff-management admin-only", () => {
  // [TEST-MOD #4677] the Support panel shows Support-only things (the rota switch,
  // reported enquiries) only when the server says the reader is Support staff;
  // support roles are set in Team and roles through the admin-only RPC.
  assertMatch(page, /\{read\?\.data\?\.support && <AvailabilitySwitch \/>\}/);
  // [TEST-MOD #4677 app error requests] reported enquiries step aside while a search shows its results.
  assertMatch(page, /\{read\?\.data\?\.support && filter !== "closed" && !searching && <ReportedSection \/>\}/);
  assertMatch(team, /setPeoplePermissions\(\{ userId: row\.user_id, role: value \}\)/);
  assertNotMatch(team, /canManageAgents\s*\|\|\s*public\.is_admin_user/);
});

Deno.test("operational access stays server-owned and refreshes without sign-out", () => {
  assertMatch(auth, /rpc\("admin_team_my_operational_areas"\)/);
  // #4423: the page coming back (lib/pageReturn) and a 30 s timer re-read
  // access, both through lib/pollGate key "auth-access".
  assertMatch(auth, /const ACCESS_REFRESH_MS = 30_000;/);
  assertMatch(auth, /refresh: \(options\) => refreshCurrentAccess\(options\),\s*intervalMs: ACCESS_REFRESH_MS,\s*pageReturn,/);
  assertMatch(auth, /refreshCurrentAccess,/);
  assert(!/role\s*===\s*["'](?:owner|admin|growth|partner)["']/.test(auth));
});
