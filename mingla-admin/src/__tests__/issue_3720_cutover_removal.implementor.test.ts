import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { redirectHash } from "../lib/adminRoutes.js";
import { pageTabFromHash } from "../lib/supportCommunityTabs.js";

// MINGLA-INVARIANT: I-3720-CUTOVER-ROUTE-RETIREMENT | issue #3720 | Cutover deep links resolve to a safe page instead of rendering an unavailable panel (#4130 Wave 6: the Support inbox, since the Overview tab was removed).
Deno.test("#3720 retired Cutover links land on the Support inbox", () => {
  // #4130 Wave 6: was "land on Overview"; the console split into Support and
  // Community, and an unknown or retired console tab opens Support's inbox.
  // [TEST-MOD #4677] the Support inbox is the Support panel in Work now.
  assertEquals(redirectHash("#/community-support?tab=cutover"), "#/work-board?support=open");
  assertEquals(redirectHash("#/support?tab=cutover"), "#/work-board?support=open");
  assertEquals(pageTabFromHash("#/support?tab=cutover", "support"), null);
  // #4383: Community opens on Ideas.
  // [TEST-MOD #4420] Community is retired: its address (any tab) opens Support.
  assertEquals(redirectHash("#/community?tab=cutover"), "#/work-board?support=open");
  assertEquals(redirectHash("#/community-support?tab=support"), "#/work-board?support=open");
});
