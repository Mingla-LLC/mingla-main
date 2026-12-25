// ORCH-0640 ch08: TABLES allow-list scrubbed.
//   Removed: card_pool, card_pool_stops, saves, experiences, saved_experiences,
//            ai_validation_jobs, ai_validation_results, ai_validation_batches.
//   Renamed: ai_validation_jobs → rules_runs, ai_validation_results → rules_run_results.
//   Added:   engagement_metrics, curated_teaser_cache, rules_runs, rules_run_results,
//            place_scores, signal_definitions, signal_definition_versions.
export const TABLES = [
  "profiles",
  "place_pool",
  "place_scores",
  "signal_definitions",
  "signal_definition_versions",
  "engagement_metrics",
  "curated_teaser_cache",
  "rules_runs",
  "rules_run_results",
  "rule_sets",
  "rule_set_versions",
  "rule_entries",
  "rules_versions",
  "saved_card",
  "saved_people",
  "collaboration_sessions",
  "session_participants",
  "board_votes",
  "board_card_rsvps",
  "board_saved_cards",
  "board_user_swipe_states",
  "friends",
  "friend_requests",
  "friend_links",
  "messages",
  "conversations",
  "conversation_participants",
  "user_interactions",
  "user_sessions",
  "user_activity",
  "user_preference_learning",
  "calendar_entries",
  "place_reviews",
  "experience_feedback",
  "app_feedback",
  "user_reports",
  "blocked_users",
  "scheduled_activities",
  "preferences",
  "notification_preferences",
  "admin_email_log",
  "activity_history",
  "discover_daily_cache",
  "google_places_cache",
  "ticketmaster_events_cache",
  "admin_subscription_overrides",
  "admin_backfill_log",
  "admin_config",
  "admin_audit_log",
  "email_templates",
];

export const SEED_SCRIPTS = [
  {
    label: "Seed Demo Profiles",
    description: "Insert 5 test user profiles",
    icon: "UserPlus",
    rpc: "admin_seed_demo_profiles",
  },
  {
    label: "Clear Expired Caches",
    description: "Delete expired cache rows",
    icon: "Trash2",
    rpc: "admin_clear_expired_caches",
  },
  {
    label: "Reset Inactive Sessions",
    description: "Mark old collaboration sessions as inactive",
    icon: "RefreshCw",
    rpc: "admin_reset_inactive_sessions",
  },
  {
    label: "Clear Demo Data",
    description: "Remove all profiles with @mingla.app email",
    icon: "Eraser",
    rpc: "admin_clear_demo_data",
  },
];

// ─── Grouped Sidebar Navigation ──────────────────────────────────────────────
// Issue #3802 (admin shell): the menu is grouped by the job a person came to
// do, from daily work down to rarely touched settings. Every page id appears
// exactly once. Invariant I-3802-ADMIN-SHELL-ONE-FRAME
// (docs/INVARIANT_REGISTRY.md).
//
//   - Who may open what is NOT decided here: lib/access.js owns it, per page
//     id, and prepends the role Home group. Moving an item between groups
//     never changes who sees it.
//   - A group with a label can be folded in the menu. Since #4130 every menu
//     group is named; only the role Home group (lib/access.js) has no label.
//   - `icon` is a key of ICON_MAP in components/layout/Sidebar.jsx. One icon
//     per item, no two items share one, and a name that is not registered
//     there fails src/__tests__/admin_shell_issue3802.implementor.happy.test.js
//     (there is no fallback icon).
//   - #4130: Hosts and creators is the one page still holding older pages
//     as tabs (lib/adminRoutes.js PAGE_HUB_TABS, pages/HostsAndCreatorsHub.jsx);
//     every other merged page is a real page.
//
// History: ORCH-1008 pruned six pages and ORCH-1014 two more; ORCH-1271..1274
// added the Business console; ISSUE-862 / #3697 the ads pages; ISSUE-3534
// Refund operations (a separate page from the read-only Money ledger: it
// retries, escalates and resolves); #3802 Waves 1 and 4 the pipelines, the
// Team dashboard (owner and admin only) and My agent; #3980 the Work board
// and Agent log, with Drafts to send relabelled To review and Content
// calendar relabelled Calendar (page ids unchanged); the #3980 synced program
// relabelled To review Needs you and Work board Work, and folded the Agent log
// into Work as a tab. #4130 Wave 0 cut the menu from 40 entries to 26 pages
// in nine groups (Home first); the retired ids redirect to the page that now
// holds them (lib/adminRoutes.js), My agent and Guide moved to the header.
// #4130 + #3872: the Creator Program pages (Creators, Gigs, Mingla Locals,
// Disputes) sit under Hosts and creators in Outreach: 31 entries.
// #4383: the Communications group (Overview, Push, Email, Blog, Links page)
// sits after Support. #4931: a push is the one kind of message from the team,
// so Announcements left the menu; past ones are in Push, Sent.

export const NAV_GROUPS = [
  {
    label: "Home",
    items: [
      { id: "overview",                  label: "Dashboard",          icon: "LayoutDashboard" },
      // #4517: Messages (the page the top-bar button also opens) sits right
      // under Dashboard; its entry carries the unread count.
      { id: "messages",                  label: "Messages",           icon: "MessageSquareText" },
      // #4847 S1.1: the Work entry carries my Next up items due today or
      // overdue (work_next_up count, capped at 99).
      { id: "work-board",                label: "Work",               icon: "SquareKanban" },
    ],
  },
  {
    label: "Outreach",
    items: [
      // #4847 S1: Hosts and creators, Creators, Mingla Locals and Leads left the
      // menu; they live in Work › Pipeline (tabs Hosts, Creators, Locals; Leads
      // is its Needs linking filter), and their old addresses redirect there
      // (lib/adminRoutes.js). Grading and Automations sit before Forms: every
      // door into the pipeline goes through them.
      { id: "automations",               label: "Automations",        icon: "Workflow" },
      // #4847 S4: Flows replaces Forms; Grading and Booking are Flows tabs now
      // (their old addresses redirect: lib/adminRoutes.js).
      { id: "flows",                     label: "Flows",              icon: "FileText" },
      // #4130 + #3872: Gigs and Disputes stay pages for now (S1.4, Q11).
      { id: "program-gigs",              label: "Gigs",               icon: "Clapperboard" },
      { id: "program-disputes",          label: "Disputes",           icon: "Scale" },
      { id: "content-calendar",          label: "Calendar",           icon: "CalendarClock" },
      { id: "team-dashboard",            label: "Team dashboard",     icon: "BarChart3" },
    ],
  },
  // #4677: the Support group is retired. Support lives in Work (the Support
  // toggle and panel) and support roles in Company > Team and roles; #/support
  // redirects (lib/adminRoutes.js).
  {
    // #4383: everything we tell hosts and explorers, each its own screen.
    // Email, Blog and Links page came out of Support and #4420's Feature
    // guide out of Community; each keeps exactly the access its tab had
    // (lib/access.js). Old tab addresses redirect (lib/adminRoutes.js).
    label: "Communications",
    items: [
      { id: "communications",            label: "Overview",           icon: "RadioTower" },
      { id: "push",                      label: "Push",               icon: "Send" },
      // #4931: Announcements and Roadmap are retired; their addresses open Push on Sent.
      { id: "email",                     label: "Email",              icon: "Mail" },
      { id: "blog",                      label: "Blog",               icon: "Newspaper" },
      { id: "links",                     label: "Links page",         icon: "Link" },
      // #4452 §7.2: moved out of Community (old tab addresses redirect).
      { id: "brand-groups",              label: "Brand groups",       icon: "Hand" },
      // #4452 §7.0: the Website pages editor.
      { id: "website-pages",             label: "Website pages",      icon: "LayoutTemplate" },
      // #4962: every host's sender health, holds and sending addresses (full admins). After Website
      // pages: Blog stays beside Email (#4137), Links and Brand groups keep their places (#4318, #4452).
      { id: "email-health",              label: "Email health",       icon: "ShieldCheck" },
      // #4420: moved unchanged out of Community, with the access its tab had.
      { id: "feature-guide",             label: "Feature guide",      icon: "BookOpen" },
    ],
  },
  {
    label: "Business",
    items: [
      { id: "people",                    label: "People",             icon: "Users" },
      { id: "brands",                    label: "Brands",             icon: "Building2" },
      { id: "claims",                    label: "Venue claims",       icon: "MapPinCheck" }, // #4711: opens Brands > Venue claims
      { id: "business-offerings",        label: "Offerings",          icon: "CalendarDays" },
      // #5023: what else is on in each city, for hosts there. (Explorer's own is "City and event report".)
      { id: "host-city-report",          label: "Host city report",   icon: "ScanSearch" },
    ],
  },
  {
    label: "Money",
    items: [
      { id: "mingla-money",              label: "Mingla money",       icon: "Wallet" },
      { id: "business-payments",         label: "Payments",           icon: "CreditCard" },
      // #4928 S6: Checkout recovery (unfinished checkouts across hosts), under Payments. Staff only
      // (the admin_console default in lib/access.js; the server checks is_admin_user again).
      { id: "checkout-recovery",         label: "Checkout recovery",  icon: "ShoppingCart" },
      { id: "business-orders",           label: "Orders",             icon: "Receipt" },
      { id: "business-money-ledger",     label: "Money ledger",       icon: "Landmark" },
      { id: "refund-operations",         label: "Refund operations",  icon: "RotateCcw" },
      { id: "subscriptions",             label: "Subscriptions",      icon: "Repeat" },
      { id: "pricing",                   label: "Pricing and limits", icon: "Percent" },
    ],
  },
  {
    label: "Explorer app",
    items: [
      { id: "placepool",                 label: "Place pool",         icon: "Map" },
      // #4912: views, saves, "I'm going" and sign-ups by city and by event. Staff only
      // (the admin_console default in lib/access.js; the server checks is_admin_user again).
      { id: "explorer-report",           label: "City and event report", icon: "ChartColumn" },
      // #4912: the copy and test accounts of the two messages for new explorers who have
      // saved nothing. Staff only (the admin_console default; is_admin_user on the server).
      { id: "explorer-save-nudge",       label: "New explorer nudge", icon: "BellPlus" },
    ],
  },
  {
    label: "Growth",
    items: [
      { id: "ad-engine",                 label: "Ads",                icon: "Megaphone" },
    ],
  },
  {
    label: "Company",
    items: [
      { id: "admin",                     label: "Team and roles",     icon: "Shield" },
      { id: "careers",                   label: "Careers",            icon: "Briefcase" },
      { id: "data-room",                 label: "Data room",          icon: "FolderLock" },
    ],
  },
  {
    label: "System",
    items: [
      { id: "platform-health",           label: "Platform health",    icon: "HeartPulse" },
      { id: "feature-flags",             label: "Feature flags",      icon: "Flag" },
      // Issue #4273: marketing SMS per country (owner and admins; the page says so to anyone else).
      { id: "sms-countries",             label: "SMS countries",      icon: "MessageSquare" },
      { id: "ari-improvement-lab",       label: "Ari Improvement Lab", icon: "BrainCircuit" },
      { id: "settings",                  label: "Settings",           icon: "Settings" },
      // Issue #4294: owner only; the page says so to anyone else.
      { id: "company-tools",             label: "Company tools",      icon: "KeyRound" },
    ],
  },
];

// #4130: pages that are not in the menu but have a place in the header (My
// agent in the profile menu, Guide behind the ? help button). They keep
// their routes and their titles, and search still finds them.
export const HEADER_PAGE_ITEMS = [
  { id: "agent", label: "My agent" },
  { id: "guide", label: "Guide" },
  // #4847 S35/S38: Work › Settings (Stages, Lead rotation), opened from Work.
  { id: "work-settings", label: "Work settings" },
  // #4847 S41: Work › Review (the data move), opened from Work and the Pipeline.
  { id: "work-review", label: "Review" },
];

// Backward-compatible flat list (used by AppShell.currentTitle)
export const NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

export const STATUS_COLORS = {
  pending: "warning",
  reviewed: "info",
  resolved: "success",
  dismissed: "default",
};

// ORCH-0640 ch08: TABLE_CATEGORIES rescoped.
export const TABLE_CATEGORIES = [
  {
    label: "Users & Profiles",
    tables: ["profiles", "preferences", "notification_preferences", "saved_card", "saved_people"],
  },
  {
    label: "Places & Serving",
    tables: ["place_pool", "place_scores", "signal_definitions", "signal_definition_versions", "curated_teaser_cache"],
  },
  {
    label: "Engagement",
    tables: ["engagement_metrics", "user_interactions", "user_sessions", "user_activity", "place_reviews"],
  },
  {
    label: "Rules Engine",
    tables: ["rule_sets", "rule_set_versions", "rule_entries", "rules_versions", "rules_runs", "rules_run_results"],
  },
  {
    label: "Social & Messaging",
    tables: ["friends", "friend_requests", "friend_links", "messages", "conversations", "conversation_participants", "blocked_users"],
  },
  {
    label: "Collaboration & Boards",
    tables: ["collaboration_sessions", "session_participants", "board_votes", "board_card_rsvps", "board_saved_cards", "board_user_swipe_states"],
  },
  {
    label: "Calendar & Safety",
    tables: ["calendar_entries", "experience_feedback", "scheduled_activities", "user_reports", "app_feedback", "activity_history", "admin_email_log"],
  },
  {
    label: "Caches & Admin",
    tables: ["discover_daily_cache", "google_places_cache", "ticketmaster_events_cache", "admin_backfill_log", "admin_config", "admin_audit_log", "email_templates"],
  },
];

// #4452 §7.0: pages that wear a "New" tag in the menu until this date (14 days
// after they ship). Kept apart from NAV_GROUPS, whose items are id, label and icon only.
export const NAV_NEW_UNTIL = Object.freeze({ flows: "2027-01-06", forms: "2026-12-07", "website-pages": "2026-12-07" });
