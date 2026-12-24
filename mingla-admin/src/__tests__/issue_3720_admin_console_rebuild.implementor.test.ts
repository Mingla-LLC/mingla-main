import {
  assert,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

const read = (relative: string) => Deno.readTextFile(new URL(`../${relative}`, import.meta.url));

// MINGLA-INVARIANT: I-3720-ADMIN-COMMUNITY-CONSOLE | issue #3720 | The Admin console retains the approved grouped navigation, human-action queues, audited Community workflows, safe email audience, responsive support list, and evidence-packet review.
// [TEST-MOD #4420] Community (Ideas, Questions, Moderation, Product board) and
// the Roadmap screen are retired, and their panels deleted; this keeps
// pinning every surviving screen of the rebuild: Support, Email,
// [TEST-MOD #4931] Push (which replaced Announcements), People and roles, the Feature guide and Brand groups.
Deno.test("#3720 Admin Community and Support rebuild stays complete", async () => {
  const [page, tabs, sent, support, email, composer, team, guide, groups, service] = await Promise.all([
    // [TEST-MOD #4677] the Support page and desk are retired: Support is the Work Support panel.
    read("components/ops/SupportPanel.jsx"),
    read("lib/supportCommunityTabs.js"),
    read("components/push/SentTab.jsx"),
    read("components/ops/SupportPanel.jsx"),
    read("pages/EmailPage.jsx"),
    Promise.all([read("components/email/EmailComposer.jsx"), read("lib/emailAudience.js")]).then((parts) => parts.join("\n")),
    read("pages/AdminPage.jsx"), // [TEST-MOD #4677] People and roles moved to Team and roles
    read("components/community/FeatureGuidePanel.jsx"),
    Promise.all([read("components/community/BrandGroupsPanel.jsx"), read("components/community/BrandGroupList.jsx"), read("lib/brandGroupInbox.js")]).then((parts) => parts.join("\n")),
    read("services/communityService.js"),
  ]);

  // [TEST-MOD #4677] the Support page's tabs are retired (their addresses redirect).
  assert(tabs.includes("export const SUPPORT_PAGE_TABS = Object.freeze([]);"), "no Support page tabs");
  for (const gone of ["Ideas from hosts", "Moderation", "Product board", "Brand groups"]) assert(!tabs.includes(`label: "${gone}"`), gone);
  assert(tabs.includes('"brand-groups": "brand-groups"'), "the old Brand groups tab lands on its own screen");
  assertMatch(page, /Available for support/);
  assertNotMatch(page, /CutoverPanel|activeTab === "availability"|OverviewPanel/);
  assertMatch(await read("lib/pushPage.js"), /was an announcement/); // [TEST-MOD #4931] past announcements stay readable
  assertMatch(sent, /Retry \{count\(r\.failed\)\}/);
  assertMatch(support, /<SupportThread/); // [TEST-MOD #4677] the thread and composer, in the Work Support panel
  assertMatch(support, /<SupportComposer/);
  // [TEST-MOD #4677] Support is drawn in the shared Work panels (a Drawer docked by PanelStack at 440px), not a bespoke 440px aside.
  assertMatch(support, /<Drawer open onClose=\{onClose\} title="Support requests" bare>/);
  assertMatch(email, /emailViewsFor\(access\)/);
  // [TEST-MOD-APPROVED #4959] spec §8.10 replaced the Hosts default with "nothing chosen"; the stricter rule is proved in
  // issue_3720_email_draft_audience. Explorers are still a named group that can only be picked on purpose.
  assertNotMatch(composer, /userType: "host"/);
  assertMatch(composer, /label: "Explorers"/);
  // [TEST-MOD-APPROVED #4959] Admin texts spec §5.3 row 2: the subject's "Insert ▾" menu became the { } button inside
  // the Subject field, titled "Insert a name or detail"; it opens the same token menu.
  assertMatch(composer, /title="Insert a name or detail"/);
  assertMatch(team, /Support<\/th>[\s\S]+Last active/); // [TEST-MOD #4677] the Support column in Team and roles
  assertNotMatch(team, />\{row[.]user_id\}</);
  assertMatch(guide, /Apply evidence packet/);
  assertMatch(guide, /pinned Mingla GitHub URL/);
  assertMatch(guide, /before[\s\S]+after/);
  assertMatch(groups, /Search brand groups/);
  assertMatch(groups, /n === 1 \? "teammate" : "teammates"/);

  // The server's Community RPCs stay reachable from the service (Host apps on
  // current builds still use the data).
  for (const rpc of [
    "issue_3720_admin_list_posts", "issue_3720_admin_update_idea",
    "issue_3720_admin_question_action", "issue_3720_admin_moderation_workspace",
    "issue_3720_admin_moderate",
    // [TEST-MOD #4931] deliveries and Retry are the Push page's now (admin_push_sent_v1, communicationsService).
    "issue_3720_admin_team_roster",
    "issue_3720_admin_overview",
  ]) assert(service.includes(rpc), rpc);
});

Deno.test("#3720 console migration keeps audited staff writes and posting-pause read access", async () => {
  const sql = await Deno.readTextFile(new URL("../../../supabase/migrations/20271108063720_issue_3720_community_console_rebuild.sql", import.meta.url));
  assertMatch(sql, /community_posting_pauses/);
  assertMatch(sql, /community_audit_log/);
  assertMatch(sql, /p_action LIKE 'pause_%'/);
  assertMatch(sql, /host_visible_reason_required/);
  assertMatch(sql, /community_post_votes/);
  assertMatch(sql, /business[.]community[.]staff_answer/);
  assertMatch(sql, /lane IN \('now','next','later','shipped'\)/);
  assertNotMatch(sql, /CREATE OR REPLACE FUNCTION public[.]find_capabilities/);
});

