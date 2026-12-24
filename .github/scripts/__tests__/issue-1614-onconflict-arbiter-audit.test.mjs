import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import test from "node:test";
import path from "node:path";
import { selectSuites } from "../ci-batch/run-suite-batch.mjs";

import {
  emitExplainSql,
  enumerateRepository,
  enumerateSource,
  manifestFor,
  quoteIdentifier,
} from "../issue-1614-onconflict-arbiter-audit.mjs";

test("discovers the post-#1614 runtime bootstrap and excludes comments/tests", () => {
  const sites = enumerateRepository();
  // Census counter, not a behavioural pin — the same class as MANIFEST.json's
  // expectedStrictGrepMjsFiles, and designed to move when the census genuinely
  // moves. It is computed FROM THE REPO, so it is also the one line two
  // concurrent branches will always collide on; the house rule is
  // `origin + delta`, never carrying an absolute number across a rebase.
  //
  // Current derivation:
  //     83  pre-#679 targets
  //   +  1  #679  brand_follows (user_id,brand_id)
  //          — app-mobile/src/services/brandFollowsService.ts
  //   +  2  #1789 menu_modifier_groups (id) + menu_modifiers (id)
  //          — mingla-business/src/hooks/useMenuModifiers.ts:206 and :232
  //   -  2  #3563 menu_modifier_groups (id) + menu_modifiers (id) call sites
  //          — mingla-business/src/hooks/useMenuModifiers.ts, REMOVED
  //   -  1  #3564 menu_items (id) call site
  //          — mingla-business/src/hooks/useMenus.ts, REMOVED
  //   +  1  #1974 brand_tax_registration_attestations (brand_id)
  //          — supabase/functions/brand-tax-registrations-list/index.ts
  //   +  1  #1979 venue_reservation_settings (venue_id) call site
  //          — supabase/functions/_shared/agentDomainTools.ts
  //            (same ORCH-1255 venue_id PK already used by Business hooks)
  //   -  1  #1971 trip_intake_schemas (event_id,ticket_type_id) call site
  //          — mingla-business/src/services/intakeSchemaService.ts:415, REMOVED
  //   +  1  #2725 tool_competitor_observations (job_id,source_id)
  //          — supabase/functions/competitor-intel-worker/index.ts
  //   +  1  #1983 business_notification_type_preferences (user_id,channel,type)
  //          — supabase/functions/_shared/agentDomainTools.ts updateNotificationPrefs
  //            (Host hook already counted; this is the Ari call site)
  //   +  1  #3429 agent_attachment_cleanup_jobs (storage_path)
  //          — supabase/functions/_shared/agentAttachmentFinalize.ts:501
  //   +  1  #3429 agent_turn_claim_guards (user_id,client_turn_id)
  //          — supabase/functions/agent-turn-control/index.ts:95
  //   = 88
  //
  // [TEST-MOD-APPROVED #3429] Census +2, both new Ari call sites, both with a
  // real non-partial arbiter. Verified by reading pg_indexes on the live #3429
  // PostgreSQL 17 stack rather than the migration text:
  //   agent_attachment_cleanup_jobs_storage_path_key
  //     UNIQUE btree (storage_path)            indpred IS NULL
  //   agent_turn_claim_guards_pkey
  //     UNIQUE btree (user_id, client_turn_id) indpred IS NULL
  // Both upserts pass `ignoreDuplicates: true`, so the arbiter is doing
  // dedupe: the cleanup job queues one row per storage path however many times
  // a derivative is re-finalized, and the stop guard records one claim per
  // (user, client turn) however many times Stop is tapped. Neither adds an
  // arbiter column; the partial index on that first table
  // (idx_..._ready WHERE completed_at IS NULL) is a lookup index and is NOT
  // the conflict target.
  //
  // [TEST-MOD-APPROVED #1789] Both #1789 sites resolve to a real, non-partial
  // arbiter — `PRIMARY KEY (id)` on each table, created at
  // supabase/migrations/20270305001789_issue_1789_qr_spots_menu_depth_and_ordering_settings.sql:544
  // and :565. Verified on PostgreSQL 17, which reported
  // `Conflict Arbiter Indexes: menu_modifier_groups_pkey` and
  // `Conflict Arbiter Indexes: menu_modifiers_pkey` for this audit's own
  // EXPLAIN.
  // [TEST-MOD-APPROVED #1974] The #1974 site resolves to the table's
  // `PRIMARY KEY (brand_id)` in its issue-owned migration. Every behavioral
  // assertion in this file is untouched; only the additive census advances.
  // [TEST-MOD-APPROVED #1979] Additive call site on the existing venue_id PK
  // (ORCH-1255). No new arbiter columns; census +1 for the Ari upsert only.
  //
  // [TEST-MOD-APPROVED #1971] The FIRST subtraction this census has taken, so it
  // is worth being explicit about what went and why. The removed site is
  //     .from("trip_intake_schemas").upsert(..., { onConflict: "event_id,ticket_type_id" })
  // at mingla-business/src/services/intakeSchemaService.ts:415 — the draft-path
  // branch of `upsertTripIntakeSchema`. #1971 moved trip draft-graph authoring
  // behind `biz_apply_trip_draft_graph`, which owns the intake write inside the
  // same transaction as the rest of the graph (and validates the schema and
  // proves the tier belongs to the trip, which the client upsert could not).
  // So the client does not need an arbiter here any more: it no longer writes
  // the table at all. The arbiter ITSELF is unchanged — the unique index
  // `(event_id, ticket_type_id)` still exists and is still the conflict target;
  // only the CALL SITE moved from TypeScript into SQL, and this audit
  // enumerates call sites, not indexes.
  //
  // [TEST-MOD-APPROVED #3563] The two #1789 client call sites were removed:
  // `useSaveModifierGroup` now makes one authenticated
  // `biz_save_menu_modifier_group_v1` RPC call instead of separately upserting
  // `menu_modifier_groups` and `menu_modifiers`. The table arbiters themselves
  // are unchanged — `menu_modifier_groups_pkey` and `menu_modifiers_pkey` remain
  // the non-partial `PRIMARY KEY (id)` indexes proved above. Like #1971, this is
  // a call-site census subtraction, not an arbiter removal or behavior change.
  //
  // [TEST-MOD-APPROVED #3564] The menu-item reorder call site was removed:
  // `useReorderMenuItems` now makes one authenticated
  // `biz_reorder_menu_items_v1` RPC call instead of partially upserting
  // `menu_items` on `id`. The table primary key is unchanged. This is another
  // call-site census subtraction, not an arbiter removal or behavior change.
  //
  // [TEST-MOD-APPROVED #1983] Additive Ari call site on the existing
  // `(user_id, channel, type)` unique key already used by Host
  // `useNotificationTypePrefs`. No new arbiter columns; census +1 only.
  //
  // [TEST-MOD-APPROVED #3682] Host `brandFollowsService.followBrand` upserts
  // `brand_follows` on `(user_id,brand_id)` — same arbiter Consumer Wave 2.1
  // already counted; census +1 for the Host twin call site only (token
  // restated so append-only CI sees it on the commit that modified this file).
  //
  // [TEST-MOD-APPROVED #3682] Wave 2.4 `brand-follow-action` edge upserts
  // `brand_follows` on `(user_id,brand_id)` for one-tap email Follow — same
  // arbiter; census +1 for the edge call site (90).
  //
  // [TEST-MOD-APPROVED #3682] Wave 2.5 `public-follow-request` upserts
  // `brand_follow_email_pending` on `(email_normalized,brand_id)` twice
  // (confirm + invite arms) — new arbiter; census +2 (92).
  // Wave 2.6 channel prefs write via `biz_brand_follow_set_channel_v1` RPC
  // (no client upsert) — census unchanged at 92.
  //
  // [TEST-MOD-APPROVED #3697] Wave 2 `admin-ad-spend-sync` upserts
  // `ad_spend_daily` on `(campaign_id,platform,spend_date)` — new arbiter;
  // census +1 (93).
  //
  // [TEST-MOD-APPROVED #3720] `notify-dispatch` quiet-hours defer upserts
  // `notification_outbox` on `idempotency_key` — the same arbiter
  // `sourceRefundNotifications` already uses; census +1 for the new call
  // site only (94).
  //
  // [TEST-MOD-APPROVED #3697] staged-plan snapshots and daily stage metrics
  // upsert on their matching migration-backed unique arbiters; census +2 (96).
  //
  // [TEST-MOD-APPROVED #4073] Discover v2 persists its Ticketmaster L2 pool in
  // `discover_merged_events_cache` with `cache_key` as the conflict target.
  // That column is the table's non-partial primary key from
  // `20260612000000_orch_426_discover_scale.sql`; census +1 (97).
  //
  // [TEST-MOD-APPROVED #4111] Explorer enquiry threads mark brand replies read
  // via `brandEnquiryService.markEnquiryMessagesRead`, upserting
  // `message_reads` on `(message_id,user_id)` — the same arbiter
  // `useMessages` already uses for chat read receipts. No new arbiter columns;
  // census +1 for the new call site only (98).
  //
  // #4114 Chats polish, net +1 (99):
  //   -1  onboarding `OnboardingFriendsAndPairingStep` no longer upserts
  //       `friend_requests` on `(sender_id,receiver_id)` from the client; Add a
  //       friend now goes through the one server path. Call-site subtraction
  //       only; the arbiter and the other call site are unchanged.
  //   +1  `messagingService` mark-read for the unread chunk upserts
  //       `message_reads` on `(message_id,user_id)` — the same non-partial
  //       `message_reads_message_id_user_id_key` UNIQUE constraint that
  //       `useMessages` already uses. No new arbiter columns.
  //   +1  new `open-view-once` edge function records the first open in
  //       `message_media_views` on `(message_id,user_id)` with
  //       `ignoreDuplicates: true`. New arbiter: the table's non-partial
  //       `PRIMARY KEY (message_id, user_id)` from
  //       `20271230034114_issue_4114_chat_media.sql`.
  //
  // [TEST-MOD-APPROVED #3872] Creator Program payees: `payee-account-stripe-link`
  // and `payee-account-paystack-recipient` upsert `payee_accounts` on
  // `user_id`, the table's non-partial PRIMARY KEY from
  // `20271219003872_issue_3872_r2_referrals_foundation.sql`; census +2 (101).
  //
  // #3355 Ari message feedback adds one service upsert on
  // `ari_message_feedback(user_id,assistant_message_id)`, backed by the
  // migration's unique constraint; census +1 (102).
  //
  // #4238 Host ad list audiences, census +5 (107). Every arbiter is a
  // non-partial key from `20280318004238_issue_4238_ad_list_audiences.sql`:
  //   +1  `ad_list_audiences (audience_key)` — admin-ad-audiences/index.ts;
  //       arbiter: the column's non-partial `UNIQUE` constraint.
  //   +1  `ad_list_audience_platforms (audience_id,platform)` —
  //       _shared/adListAudienceProvider.ts; arbiter: the table's
  //       `PRIMARY KEY (audience_id, platform)`.
  //   +3  `ad_platform_audience_terms (connection_id)` — one call site in
  //       _shared/adListAudienceProvider.ts and two in admin-ad-audiences;
  //       arbiter: `connection_id uuid PRIMARY KEY`.
  //
  // #4276 Place pool pipeline, census net +1 (108):
  //   -1  admin-seed-places/index.ts drops one of its three
  //       `place_pool (google_place_id)` seed upserts (the paths merged).
  //   +1  `seeding_filtered_results (city_id,google_place_id,reason)` —
  //       admin-seed-places/index.ts; arbiter: that table's `PRIMARY KEY`
  //       in 20280410024276_issue_4276_tile_completeness.sql.
  //   +1  `place_review_fetch_state (place_id)` —
  //       run-place-intelligence-trial/index.ts; arbiter: `place_id uuid PRIMARY
  //       KEY` in 20280410014276_issue_4276_place_merge_and_review_state.sql.
  //
  // #4271 Tap to Pay at the door, census +1 (109, after #4276): _shared/doorTerminal.ts
  //   stores the brand's Stripe Terminal Location in `brand_terminal_locations`
  //   on `(brand_id,country_code,stripe_account_id)` with
  //   `ignoreDuplicates: true`; arbiter: the table's non-partial
  //   `UNIQUE (brand_id, country_code, stripe_account_id)` from
  //   `20280404004271_issue_4271_door_pay.sql`.
  //
  // #4273 SMS to every payout country, census +2 (111, after #4271):
  //   +1  `sms_country_prices (country)` — sms-price-refresh/index.ts writes
  //       the daily Twilio price; arbiter: `country text PRIMARY KEY` in
  //       20280522004273_issue_4273_sms_unpriced_country_skips.sql.
  //   +1  `marketing_messages (campaign_id,recipient_phone)` —
  //       marketing-send/index.ts records a legacy (unsealed) SMS recipient
  //       whose country can't be texted or priced as `failed`; arbiter: the
  //       existing non-partial unique index `uq_mkt_msg_campaign_phone`, the
  //       same one its three sibling upserts in that file already use.
  //
  // #4423 database overload, census +1 (112, after #4273):
  //   `issue_4423_db_health_state (id)` — api-health-probe/index.ts marks the
  //   deploy ready for the 5-minute database cron with `ignoreDuplicates: true`;
  //   arbiter: `id boolean PRIMARY KEY` in
  //   20280707114423_issue_4423_w3_db_health_probe.sql.
  //
  // #4238 tracking airtight, census +4 (116, after #4423):
  //   +3  `ad_conversions (event_id)` — _shared/adConversionFire.ts writes the
  //       native-purchase, host first-sale and unshared-conversion rows with
  //       `ignoreDuplicates: true`; arbiter: `event_id text NOT NULL UNIQUE`
  //       in 20270105000865_issue_865_attribution_conversion_schema.sql.
  //   +1  `ad_tracking_health (channel,lane)` — _shared/adTrackingHealth.ts
  //       records the hourly key-presence row; arbiter: `PRIMARY KEY
  //       (channel, lane)` in 20280708014238_issue_4238_click_id_type_and_health.sql.
  //   (`brand_appsflyer_milestones (brand_id)` moved from appsFlyerS2S.ts to
  //   appsFlyerDevice.ts: same site, count unchanged.)
  //
  // #4435 group lifecycle, census -1 (115, after #4238):
  //   -1  `collaboration_invites (session_id,invited_user_id)` — the client
  //       upsert in app-mobile/src/services/boardInviteService.ts is removed;
  //       adding people to a group now goes through the server RPC, so the
  //       client no longer writes invites directly. No new site is added.
  //
  // #4238 Host ads per-ad metrics, census +1 (116):
  //   +1  `ad_creative_metrics_daily (campaign_id,provider_ad_id,metric_date)` —
  //       admin-ad-spend-sync/index.ts records each ad's daily spend row;
  //       arbiter: `UNIQUE (campaign_id, provider_ad_id, metric_date)` in
  //       20280802004238_issue_4238_builder_intelligence.sql.
  //
  // #4574 Sites recovery watch, census +1 (117):
  //   +1  `brand_site_recovery_watch_state (id)` — api-health-probe/index.ts
  //       marks the 15-minute Sites recovery watch ready; arbiter: `id boolean
  //       PRIMARY KEY` in 20281128004574_issue_4574_sites_backup_budget_and_alerts.sql.
  //
  // #4522 trip payment plans, census +1 (118):
  //   +1  `refund_line_items (refund_id,order_line_item_id,installment_id)` —
  //       cancel-trip-booking/index.ts resumes a half-written cancel by writing
  //       only the missing refund lines (G-3); arbiter: `UNIQUE NULLS NOT
  //       DISTINCT (refund_id, order_line_item_id, installment_id)` in
  //       20260612000000_tr4_refund_tiers_booking_deadline.sql.
  //
  // #4892 SMS Blast reach, census +1 (119):
  //   +1  `marketing_messages (campaign_id,recipient_phone)` — marketing-send/
  //       index.ts records a non-E.164 phone as failed('invalid_recipient')
  //       (defensive backstop) instead of dropping it from every count;
  //       arbiter: `uq_mkt_msg_campaign_phone` in
  //       20261203000000_orch_1270_sms_quiet_hours_defer.sql.
  //
  // #4943 step B retires dead Boards / social code, census -7 (112):
  //   -2  `board_message_reads` + `board_card_message_reads (message_id,user_id)`
  //       — app-mobile/src/services/boardMessageService.ts (deleted)
  //   -1  `board_collaborators (board_id,user_id)` — collaborationInviteService.ts
  //   -2  `board_collaborators` + `session_participants` — accept-tag-along (deleted)
  //   -1  `user_taste_matches (user_a_id,user_b_id)` — get-nearby-people (deleted)
  //   -1  `leaderboard_presence (user_id)` — upsert-leaderboard-presence (deleted)
  //
  // #4931 — census +1 (113):
  //   +1  `business_notification_type_preferences (user_id,category_key,channel)`
  //       — mingla-business/src/hooks/useNotificationTypePrefs.ts saves a whole
  //       group of switches in one write; arbiter: the table's primary key.
  //
  // #4931 — no quiet hours: census -4 (109). Gone with the holds they wrote:
  //   -1  `notification_outbox (idempotency_key)` — notify-dispatch
  //   -1  `marketing_messages (campaign_id,recipient_phone)` — marketing-send (the give-up row)
  //   -1  the same target — marketing-send (the held Nigerian row)
  //   -1  `notification_preferences (user_id)` — AccountSettings.tsx (the quiet-hours switch)
  //
  // Every behavioural assertion below is untouched; only the census moves, and
  // the derivation comment above moves with it so the figure stays checkable.
  assert.equal(sites.length, 109);
  assert.equal(
    sites.some((site) =>
      site.table === "brand_follow_email_pending" &&
      site.columns.join(",") === "email_normalized,brand_id"
    ),
    true,
  );
  assert.equal(sites.some((site) => site.table === "user_stats"), false);
  assert.equal(sites.some((site) => site.table === "saved_experience_privacy"), false);
  assert.equal(sites.some((site) => site.table === "business_notification_type_preferences"), true);
  assert.equal(sites.some((site) => site.table === "brand_follows"), true);
  assert.equal(
    sites.some((site) =>
      site.table === "ad_spend_daily" &&
      site.columns.join(",") === "campaign_id,platform,spend_date"
    ),
    true,
  );
  assert.equal(
    sites.some((site) =>
      site.table === "ad_plan_stage_snapshots" &&
      site.columns.join(",") === "plan_version_id,platform,stage"
    ),
    true,
  );
  assert.equal(
    sites.some((site) =>
      site.table === "ad_stage_metrics_daily" &&
      site.columns.join(",") === "ad_set_id,metric_date"
    ),
    true,
  );
  assert.equal(
    sites.some((site) =>
      site.table === "tool_competitor_observations" &&
      site.columns.join(",") === "job_id,source_id"
    ),
    true,
  );
  assert.equal(
    sites.some((site) =>
      site.table === "brand_tax_registration_attestations" &&
      site.columns.join(",") === "brand_id"
    ),
    true,
  );
});

test("does not treat generated Expo web bundles as runtime source", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "issue-1614-generated-bundle-"));
  try {
    const source = path.join(root, "mingla-business", "src", "runtime.ts");
    const generated = path.join(root, "mingla-business", "web-build", "_expo", "static", "js", "web", "bundle.js");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.dirname(generated), { recursive: true });
    fs.writeFileSync(source, `db.from("runtime_table").upsert({}, { onConflict: "id" });`);
    fs.writeFileSync(generated, `db.from("bundle_table").upsert({}, { onConflict: value });`);

    assert.deepEqual(
      enumerateRepository(root).map(({ table }) => table),
      ["runtime_table"],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("discovers future literals and rejects dynamic/unresolved/duplicate targets", () => {
  assert.deepEqual(
    enumerateSource(`db.from('future_table').upsert({}, { onConflict: \`tenant,id\` })`)[0],
    { table: "future_table", columns: ["tenant", "id"], file: "fixture.ts", line: 1 },
  );
  for (const source of [
    `db.from(table).upsert({}, { onConflict: "id" })`,
    `db.from("x").upsert({}, { onConflict: target })`,
    `db.from("x").upsert({}, { onConflict: "id,id" })`,
  ]) assert.throws(() => enumerateSource(source));
});

test("deduplicates targets and emits safely quoted non-mutating EXPLAIN statements", () => {
  const sites = enumerateSource(`
    db.from('odd"table').upsert({}, { onConflict: 'a,b' });
    db.from('odd"table').upsert({}, { onConflict: 'a,b' });
  `);
  const manifest = manifestFor(sites);
  assert.equal(manifest.length, 1);
  assert.equal(quoteIdentifier('odd"table'), '"odd""table"');
  assert.match(
    emitExplainSql(manifest),
    /EXPLAIN INSERT INTO public\."odd""table" \("a", "b"\) VALUES \(NULL, NULL\) ON CONFLICT \("a", "b"\) DO NOTHING;/,
  );
});

test("always-run workflow wires every implementor and tester contract", () => {
  const workflow = fs.readFileSync(
    path.join(".github", "workflows", ["ci", "batch.yml"].join("-")),
    "utf8",
  );
  const registry = JSON.parse(fs.readFileSync(".github/ci-batch/MANIFEST.json", "utf8"));
  const suite = registry.suites.find((suite) => suite.id === "issue-1614-onconflict-arbiter-audit");
  assert.equal(suite.migrationWave, "phase3e-postgres-fold-wave");
  assert.match(workflow, /pull_request:\s*\n\s*push:\s*\n\s*branches: \[main\]/);
  assert.doesNotMatch(workflow, /\n\s+paths:/);
  assert.match(workflow, /image: .*'supabase\/postgres:17\.4\.1\.075'/);
  assert.equal(suite.timeoutSeconds, 20 * 60);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  assert.deepEqual(selectSuites(registry, [suite], { mode: "routed", changedPaths: ["README.md"] }).suites, [suite],
    "an unrelated docs-only PR must still run the original always-on audit");
  const commands = suite.steps.map((step) => step.run).join("\n");
  for (const required of [
    "issue_1614_upsert_and_notification_prefs.test.sql",
    "issue_1614_upsert_and_notification_prefs.tester_adversarial.test.sql",
    "issue_1614_person_impressions.test.ts",
    "issue_1614_person_impressions.tester_adversarial.test.ts",
    "issue_1614_business_type_preferences.test.ts",
    "issue_1614_business_type_preferences.tester_adversarial.test.ts",
    "issue1614NotificationTypePrefs.test.tsx",
    "issue1614NotificationTypePrefs.testerAdversarial.test.tsx",
    "issue-1614-onconflict-arbiter-audit.test.mjs",
    "issue-1614-onconflict-arbiter-audit.tester-adversarial.test.mjs",
  ]) assert.match(commands, new RegExp(required.replaceAll(".", "\\.")));
});

test("enumerates every exact literal key spelling without scanning string contents", () => {
  const fixture = `
    const documentation = '\"onConflict\": \"not_a_property\"';
    // db.from("commented").upsert({}, { "onConflict": "ignored" });
    /* db.from("commented_computed").upsert({}, { ["onConflict"]: "ignored" }); */
    db.from("future_identifier").upsert({}, { onConflict: "tenant,id" });
    db.from("future_quoted").upsert({}, { "onConflict": "tenant,id" });
    db.from("future_single_quoted").upsert({}, { 'onConflict': 'tenant,id' });
    db.from("future_computed").upsert({}, { ["onConflict"]: "tenant,id" });
    db.from("future_computed_single").upsert({}, { ['onConflict']: 'tenant,id' });
    db.from("future_computed_backtick").upsert({}, { [\`onConflict\`]: \`tenant,id\` });
  `;
  const sites = enumerateSource(fixture, "future-key-spellings.ts");
  assert.equal(sites.length, 6);
  assert.deepEqual(
    sites.map((site) => site.table),
    [
      "future_identifier",
      "future_quoted",
      "future_single_quoted",
      "future_computed",
      "future_computed_single",
      "future_computed_backtick",
    ],
  );

  const manifest = manifestFor(sites);
  const sql = emitExplainSql(manifest);
  assert.equal(manifest.length, 6);
  assert.match(sql, /future-key-spellings\.ts:\d+/);
  assert.match(sql, /public\."future_quoted" \("tenant", "id"\)/);
  assert.match(sql, /public\."future_computed" \("tenant", "id"\)/);

  assert.throws(() =>
    enumerateSource(`db.from("dynamic").upsert({}, { "onConflict": target })`)
  );
  assert.throws(() =>
    enumerateSource(`db.from(table).upsert({}, { ["onConflict"]: "id" })`)
  );
});

test("scans template expressions and semantic escaped keys while excluding regex bodies", () => {
  const fixture = [
    'const receipt = `${db.from("template_expression").upsert({}, { onConflict: "id" })}`;',
    String.raw`db.from("escaped_unicode").upsert({}, { ["on\u0043onflict"]: "tenant,id" });`,
    String.raw`db.from("escaped_hex").upsert({}, { ["on\x43onflict"]: "id" });`,
    String.raw`const regex = /db\.from\("ignored"\)\.upsert\(\{\}, \{ "onConflict": "id" \}\)/;`,
  ].join("\n");
  assert.deepEqual(
    enumerateSource(fixture, "lexical-completeness.ts").map(({ table, columns }) => ({
      table,
      columns,
    })),
    [
      { table: "template_expression", columns: ["id"] },
      { table: "escaped_unicode", columns: ["tenant", "id"] },
      { table: "escaped_hex", columns: ["id"] },
    ],
  );
});
