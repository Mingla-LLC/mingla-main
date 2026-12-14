/**
 * #3988 — the Community & Support tab contract. #4383: the screen and tab
 * contract — every row names the `page` that shows it: "support" for a tab
 * of the Support page, or the row's own page id for a Communications screen
 * (Email, Blog, Links page, Announcements, Overview, Push, Brand groups,
 * Feature guide).
 *
 * #4420: Community and the Roadmap screen are retired, so their rows (ideas,
 * questions, moderation, enquiry-reports, product, roadmap) are gone; the
 * reported-enquiry RPCs are in the support row. Their server data and RPCs
 * stay for Host apps on current builds.
 *
 * #4130 Wave 6: the tabs now sit on two pages, Support and Community
 * (lib/supportCommunityTabs.js); every row keeps its area. The Overview tab
 * was retired (its ticket count disagreed with the inbox).
 *
 * One row per tab: the access area that shows it, the panel file that renders
 * it, and every server RPC / Edge Function that panel reaches (directly or
 * through the service functions it imports). The server computes each area
 * from the same predicate those RPCs use as their guard
 * (issue_3988_capabilities → admin_team_my_operational_areas), so a tab that
 * is shown always loads. The regression suite reads this file and fails when
 * a tab or an RPC is added without updating it.
 *
 * Pure module: no imports, so the Deno suite can load it directly.
 */

const ADMIN = "admin_console";
const SUPPORT = "community_support_support";
// #4255: every active teammate (server: admin_team_role_areas, and
// issue_4137_blog_can_write via admin_team_my_operational_areas).
const EMAIL_DRAFTS = "email_drafts";
const BLOG = "blog";

export const COMMUNITY_SUPPORT_TAB_CONTRACT = Object.freeze({
  announcements: Object.freeze({
    page: "announcements",
    area: ADMIN,
    panel: "components/community/AnnouncementsPanel.jsx",
    rpcs: Object.freeze([
      "community_archive_announcement",
      "community_publish_announcement",
      "community_upsert_announcement",
      "issue_3720_admin_announcement_deliveries",
      "issue_3720_admin_list_roadmap_cards",
      "issue_3720_admin_retry_announcement",
      "issue_3720_admin_upsert_announcement",
      // #4383: Publish now or Schedule, and Unschedule.
      "issue_4383_announcement_schedule",
      "issue_4383_announcement_unschedule",
    ]),
    functions: Object.freeze([]),
  }),
  support: Object.freeze({
    // #4677: Support lives in Work. The Support page and its desk are retired;
    // requests (a Work ticket card and its host conversation) are listed and
    // worked in the Work Support panel. support-send is reached by the
    // panel's composer (components/support/SupportComposer.jsx). Reported
    // enquiries (#4111) stay in the panel with Dismiss and Block everywhere.
    page: "work-board",
    area: SUPPORT,
    panel: "components/ops/SupportPanel.jsx",
    rpcs: Object.freeze([
      "admin_enquiry_block_everywhere",
      "admin_enquiry_dismiss_report",
      "admin_list_reported_enquiries",
      "admin_people_lookup",
      "issue_4453_website_request_ready",
      // The "Available for support" switch moved here from the Support page.
      "support_set_available",
    ]),
    // The request list itself is issue_4677_requests, read by the Work page
    // (services/opsService.js listRequests) and handed to this panel.
    // #4677 live support: Take it and Take over call support-claim
    // (services/supportDeskService.js claimSupportConversation), which
    // re-checks Support staff or admin on the server: the same area.
    functions: Object.freeze(["support-claim", "support-send"]),
  }),
  // #4420: its own Communications screen (was a Community tab), same area.
  "feature-guide": Object.freeze({
    page: "feature-guide",
    area: SUPPORT,
    panel: "components/community/FeatureGuidePanel.jsx",
    // Writing evidence and capabilities stays Admin-only (canManage).
    adminOnlyRpcs: Object.freeze(["issue_3720_record_feature_evidence", "issue_3720_save_feature_capability"]),
    rpcs: Object.freeze([
      "issue_3720_list_feature_guide",
      "issue_3720_record_feature_evidence",
      "issue_3720_save_feature_capability",
      "issue_4179_feature_guide_freshness",
    ]),
    functions: Object.freeze([]),
  }),
  "brand-groups": Object.freeze({
    // #4452 §7.2: its own Communications screen (was a Community tab).
    page: "brand-groups",
    area: SUPPORT,
    panel: "components/community/BrandGroupsPanel.jsx",
    // #4270 W7: the staff inbox (who waits, the brand team) and #4304's
    // Seen by. Host card, plan and Calendar reads stay in the rail and the
    // side panel (Hosts and Creators access), not in this tab's own calls.
    rpcs: Object.freeze([
      "issue_3720_list_brand_group_messages",
      "issue_3720_list_brand_groups",
      "issue_3720_mark_brand_group_read",
      "issue_3720_prepare_brand_group_files",
      // #4847: saving a chat file to the host library makes its thumbnail.
      "host_file_thumb_prepare",
      "issue_3720_send_brand_group_message",
      "issue_3988_set_brand_group_muted",
      "issue_4270_brand_group_inbox",
      "issue_4270_brand_group_people",
      "issue_4304_list_brand_group_read_state",
    ]),
    functions: Object.freeze(["brand-group-files"]),
  }),
  email: Object.freeze({
    page: "email",
    area: EMAIL_DRAFTS,
    panel: "pages/EmailPage.jsx",
    // The panel reaches admin-send-email through its own fetch helper and the
    // shared drafts through components/email (lib/emailDrafts.js); both let
    // any active teammate in (#4255 D5). #4419: the Emails tab (which
    // replaced #4383's Scheduled list and its issue_4383_email_scheduled_list
    // read) reaches everything through admin-send-email: list_campaigns,
    // get_campaign_detail, send_test, reschedule_campaign,
    // update_scheduled_campaign, cancel_campaign. The function checks the
    // team (and admin for sent emails) before its service-role reads.
    rpcs: Object.freeze([]),
    functions: Object.freeze([]),
  }),
  blog: Object.freeze({
    page: "blog",
    area: BLOG,
    panel: "components/blog/BlogPanel.jsx",
    rpcs: Object.freeze([
      "issue_4137_blog_create_post",
      "issue_4137_blog_create_preview_token",
      "issue_4137_blog_delete_media",
      "issue_4137_blog_delete_post",
      "issue_4137_blog_featured_now",
      "issue_4137_blog_get_post",
      "issue_4137_blog_list_media",
      "issue_4137_blog_list_posts",
      "issue_4137_blog_my_permissions",
      "issue_4137_blog_publish",
      "issue_4137_blog_register_media",
      "issue_4137_blog_request_changes",
      "issue_4137_blog_save_draft",
      "issue_4137_blog_search_link_targets",
      "issue_4137_blog_set_featured",
      "issue_4137_blog_submit_for_review",
      "issue_4137_blog_unpublish",
      "issue_4137_blog_update_media",
    ]),
    functions: Object.freeze(["admin-blog"]),
  }),
  // #4318 — Links page strips. Its admin_links_* RPCs guard on
  // is_support_staff (the Support area's own predicate), so the tab follows
  // the Support area; the blog picker reuses the Blog tab's post reader,
  // which every active teammate may call.
  links: Object.freeze({
    page: "links",
    area: SUPPORT,
    panel: "components/links/LinksPagePanel.jsx",
    rpcs: Object.freeze([
      "admin_links_strip_delete",
      "admin_links_strip_save",
      "admin_links_strips_list",
      "admin_links_strips_reorder",
      "issue_4137_blog_list_posts",
    ]),
    // refreshLinksPage: admin-blog "revalidate_links" after each saved change.
    functions: Object.freeze(["admin-blog"]),
  }),
  // #4383 — the Communications Overview screen. Its area is only the default
  // (admin_console); lib/access.js opens it to whoever can open any of its
  // screens and the server lists only the kinds that person may see.
  communications: Object.freeze({
    page: "communications",
    area: ADMIN,
    panel: "pages/communications/CommunicationsOverviewPage.jsx",
    // The list and its cancels. Each RPC checks the caller first and only
    // returns or changes the kinds that person may open; email cancel goes
    // through admin-send-email (any active teammate, its own fetch helper).
    rpcs: Object.freeze([
      "issue_3720_admin_retry_announcement",
      "issue_4383_announcement_unschedule",
      "issue_4383_communications_failures",
      "issue_4383_push_cancel",
      "issue_4383_roadmap_cancel_notice",
      "issue_4383_roadmap_unschedule_card",
      "issue_4383_scheduled_communications",
    ]),
    functions: Object.freeze([]),
  }),
  // #4383 — Communications › Push (full admins, the default area).
  push: Object.freeze({
    page: "push",
    area: ADMIN,
    panel: "pages/communications/PushPage.jsx",
    rpcs: Object.freeze([
      "issue_3720_admin_retry_announcement",
      "issue_4383_push_cancel",
      "issue_4383_push_list",
      "issue_4383_push_preview",
      "issue_4383_push_save",
      "issue_4383_push_send_now",
      "issue_4383_push_test_to_me",
    ]),
    functions: Object.freeze([]),
  }),
  // #4677: support roles moved to Company > Team and roles (one place).
  team: Object.freeze({
    page: "admin",
    area: ADMIN,
    panel: "pages/AdminPage.jsx",
    // Team and roles' own reads and writes, plus the support role pair.
    // (issue_3988_remove_orphan_staff stays on the server; nothing in Admin
    // calls it since the People and roles tab was retired.)
    rpcs: Object.freeze([
      "admin_team_invite_states",
      "admin_team_list",
      "admin_team_set_member",
      "issue_3988_admin_people",
      "issue_3988_set_permissions",
      "team_agent_key_revoke",
    ]),
    functions: Object.freeze(["admin-team-invite"]),
  }),
});

/** #4383: the rows that are a tab of the Support page (#4420: Community is retired; #4677: so is Support, so none). */
export const SUPPORT_COMMUNITY_TAB_ROWS = Object.freeze(
  Object.keys(COMMUNITY_SUPPORT_TAB_CONTRACT).filter((id) =>
    COMMUNITY_SUPPORT_TAB_CONTRACT[id].page === "support"),
);

/** #4383: the rows that are a Communications screen of their own (#4677: a row whose page is its own id). */
export const COMMUNICATIONS_SCREEN_ROWS = Object.freeze(
  Object.keys(COMMUNITY_SUPPORT_TAB_CONTRACT).filter((id) =>
    COMMUNITY_SUPPORT_TAB_CONTRACT[id].page === id),
);

/** tab id → the access area that shows it (used by communitySupportAccess). */
export const COMMUNITY_SUPPORT_TAB_AREA = Object.freeze(
  Object.fromEntries(
    Object.entries(COMMUNITY_SUPPORT_TAB_CONTRACT).map(([tab, row]) => [tab, row.area]),
  ),
);
