-- Issue #3802 (Wave 1) — implementor suite for the Hosts and Creators
-- pipelines (PostgreSQL 17).
--
-- Proves, on the fully replayed schema:
--   W1-1   every client function x every caller: the four active roles are
--          let in, everyone else is refused; internal functions are closed
--   W1-2   the area map per caller; admin_console still equals is_admin_user()
--   W1-3   13 kinds of direct statement x 6 callers x 4 tables are all refused
--   W1-4   one name, one record: case, spacing, punctuation, a leading @
--   W1-5   a repeated request changes nothing (request keys)
--   W1-6   bulk create: 45 created, 3 skipped, 2 invalid; 51 is too many
--   W1-7   stage rules (Live sets itself, Lost needs a reason, Booked needs a
--          signed agreement)
--   W1-8   Live: promoted once from the linked brand's public listing
--   W1-9   delete and restore are for owner and admin only
--   W1-10  every write adds exactly one audit row; a no-change call adds none
--   W1-11  a touch keeps channel, direction, message reference and reply
--          classification as separate values
--   W1-12  catalog pins: who writes each table, grants, search_path, policies,
--          the schedule, and the Beta leads reader
--   W1-13  undo: own move, most recent entry, under a minute, stage unchanged
--   W1-14  link search returns only the named keys; % and _ are literal
--   W1-15  the migration's self-check aborts on a wrong grant
--   W1-16  a host is in Live only while linked to a brand with a public
--          listing: a changed or cleared link settles the stage
--   W1-17  an undo back into Live or Booked needs that stage's rule to hold
--   W1-18  a creator in Booked or Posted keeps a signed agreement
--   W1-19  a refusal is always one of the functions' own messages
--   W1-20  a name needs something visible; stored names are trimmed
--   W1-21  a logged time is a real moment inside a fixed window
--   W1-22  a listing with discover visibility is a public listing
--   W1-23  bulk add tells a refused item from a server fault; the scheduled
--          run carries on past a host it cannot promote
--   W1-24  a creator is at Booked or later only with a signed agreement, by
--          every route
--   Part 2 two overlapping creates of one name -> one record; two overlapping
--          moves of one card -> both answered, two log rows (real sessions)
--
-- Part 1 is one transaction, rolled back. Part 2 commits a few rows and
-- removes them. Never run on production.
--
-- Runs as the image's admin role, like the Wave 0 suites: the bare CI image
-- ships an auth.users without email_confirmed_at, and part 2 needs
-- CREATE EXTENSION and session_replication_role. Run from the repository root
-- (W1-15 reads the migration file).
--
-- Checks are RECORDED and reported together.

\set ON_ERROR_STOP on
\getenv t3802w_pw PGPASSWORD
-- [TEST-MOD-APPROVED #3802] 2026-10-15: Wave 6 extends the newest
-- complete self-check with the closed import-provenance function and tables.
-- #4130: crm_team_pulse is a separately guarded dashboard reader, not a
-- pipeline command owned by the historical #3802 self-check.
-- #4255 (D3, D4): a Founding partner is a full-admin seat and team_manage (owner,
-- admin, partner) gates team changes, so the re-run self-check blocks below
-- check growth only for admin areas and accept the team_manage gate.
-- #4571 W3: the pr3 self-check also checks the four new client functions, the three new internal helpers and crm_record_watchers.
-- [TEST-MOD-APPROVED #4943] B7a: the re-run self-check expects crm_reconcile_live's command with the wake guard.
\set t3802w_selfcheck `sed -n '/^DO \$check\$/,/^\$check\$;/p' supabase/migrations/20271023003802_issue_3802_wave6_crm_import.sql | sed "s/btrim(j.command) = 'SELECT public.crm_reconcile_live()'/btrim(j.command) = 'SELECT public.crm_reconcile_live() WHERE public.issue_4943_b7a_wake_guard(''crm_reconcile_live'')'/" | sed "/WHERE n.nspname = 'public' AND p.proname LIKE/ s/$/ AND p.proname <> 'crm_team_pulse'/" | sed -e "s/admin_team_role_areas('partner')/admin_team_role_areas('growth')/g" -e "s/prosrc !~ 'admin_team_role/prosrc !~ 'team_manage|admin_team_role/" | sed -e "s/^    'public.crm_contact_check(text,jsonb)'$/    'public.crm_contact_check(text,jsonb)', 'public.crm_record_set_people(uuid,text\\[\\],text\\[\\],timestamp with time zone)', 'public.crm_record_work(uuid)', 'public.crm_calls_queue(date)', 'public.crm_identifier_set_followers(uuid,integer)', 'public.crm_demo_suggestions(uuid)', 'public.crm_demo_link(uuid,uuid,text)', 'public.crm_demo_create_record(uuid)', 'public.crm_demo_not_a_host(uuid)', 'public.crm_demo_unlink(uuid)', 'public.crm_demo_inbox()', 'public.crm_demo_inbox_count()', 'public.crm_records_archived_list(text)', 'public.crm_record_archive(uuid,text)', 'public.crm_record_unarchive(uuid)', 'public.crm_record_merge(uuid,uuid,text)', 'public.crm_record_unmerge(uuid)', 'public.crm_record_merges_json(uuid)', 'public.crm_duplicate_pairs(text)', 'public.crm_email_log_ingest(text,jsonb)', 'public.crm_outreach_numbers(date,date)', 'public.crm_cadence_state(uuid)', 'public.crm_cadence_sweep_status(uuid)', 'public.crm_cadence_sweep_preview()', 'public.crm_cadence_sweep_configure(text,uuid,text\\[\\],date)'/" -e "s/^    'public.admin_team_directory()',$/    'public.admin_team_directory()', 'public.crm_4571_people_overlap(uuid,text\\[\\],text\\[\\])', 'public.crm_notify_watchers(uuid,uuid,text,text,text)', 'public.crm_record_work_ids(uuid)', 'public.crm_record_has_demo(uuid)', 'public.crm_4571_demo_move_ok(uuid,text,text,text,timestamp with time zone)', 'public.crm_demo_stage_allowed(uuid,text)', 'public.crm_4571_demo_stage_guard()', 'public.crm_record_demos_json(uuid)', 'public.crm_demo_gate(public.crm_records)', 'public.crm_demo_needs_linking(uuid)', 'public.crm_demo_calendar_bits(uuid)', 'public.crm_4571_demo_candidates(uuid,text)', 'public.crm_4571_demo_link_core(public.book_call_leads,public.crm_records,text,text,text)', 'public.crm_demo_link_from_token(text,uuid)', 'public.crm_4571_demo_booking(uuid)', 'public.crm_4571_booking_icp(text)', 'public.crm_4571_w6_json(public.crm_records)', 'public.crm_4571_person_ctx()', 'public.crm_4571_email_of(text)', 'public.crm_4571_stage_at(uuid,timestamp with time zone)', 'public.crm_4571_suggest_replied(public.crm_records)', 'public.crm_4571_numbers_row(integer,integer,integer,integer,integer,integer)', 'public.crm_4571_cadence_config()', 'public.crm_4571_working_days_after(date,integer)', 'public.crm_4571_cadence(public.crm_records,date)', 'public.crm_4571_system_move(uuid,text,text,text)', 'public.crm_cadence_sweep(boolean,text)', 'public.crm_cadence_sweep_cron()', 'public.crm_4571_sweep_reader()', 'public.crm_4571_stage_move_ok(uuid,text,text,text,timestamp with time zone,uuid)', 'public.crm_4571_stage_refusal(text)', 'public.crm_4571_record_work_pairs(uuid\\[\\])', 'public.crm_4571_records_json(uuid\\[\\])',/" -e "s/^    'public.crm_import_receipts'$/    'public.crm_import_receipts', 'public.crm_record_watchers', 'public.crm_record_demos', 'public.crm_record_merges', 'public.crm_email_log', 'public.crm_cadence_sweep_runs', 'public.crm_cadence_sweep_actions'/"`

-- ===========================================================================
-- PART 1 — one transaction, rolled back.
-- ===========================================================================
begin;
-- [TEST-MOD-APPROVED #4847] pg_cron's own admin_people_cache_tick runs every minute in the replay database and reads
-- crm_records and auth.users, which this transaction locks one after the other. Take the refresh's own lock BEFORE
-- anything else: a running refresh finishes first, and a later one skips instead of waiting on this transaction.
-- (Without it the two could wait on each other: a deadlock at W1-23 that failed unrelated PRs.)
select pg_advisory_xact_lock(4847, 20291221);
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;
-- #4571 W4: this suite proves brand linking and Live, which predate the Demo
-- booked rule; the rule (tested in issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql
-- and, for the brand path, issue_3980_synced_w3.implementor.happy.pg17.test.sql)
-- is answered yes inside this rolled-back transaction only.
create or replace function public.crm_4571_demo_move_ok(p_record_id uuid, p_pipeline text, p_from text, p_to text, p_exempt_at timestamptz) returns boolean
language sql stable set search_path = '' as $ov$ select true $ov$;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table t3802w_selfcheck (sql text) on commit drop;
insert into t3802w_selfcheck values (:'t3802w_selfcheck');
-- [TEST-MOD #4847] the historical pr3 self-check pins the crm_ functions and shapes of its time. The outreach
-- CRM's own functions are vetted by their own self-checks and the #4847 suites, so they are outside its scope;
-- P1 added crm_record_move_stage's pipeline form beside the four-argument one; M1's ICP trigger on crm_targets
-- (crm_4847_target_icp_valid) replaces the CHECK constraint.
create temp table t4847_crm_fns (name text primary key) on commit drop;
insert into t4847_crm_fns values
  ('crm_4847_a_lead_raise'),('crm_4847_a_lead_sweep'),('crm_4847_ad_subject'),('crm_4847_alert_clear'),
  ('crm_4847_alert_notify'),('crm_4847_alert_raise'),('crm_4847_alerts_on_answer'),('crm_4847_alerts_on_pipeline'),
  ('crm_4847_alerts_on_touch'),('crm_4847_answers_save_core'),('crm_4847_apply_call_outcome'),('crm_4847_audit'),
  ('crm_4847_call_by'),('crm_4847_call_row'),('crm_4847_call_touch'),('crm_4847_can_hear'),
  ('crm_4847_card_country'),('crm_4847_card_zone'),('crm_4847_cards_for_phone'),('crm_4847_channel_words'),
  ('crm_4847_check_pipeline'),('crm_4847_demo_answers'),('crm_4847_demo_steps_on_link'),
  ('crm_4847_demo_steps_sync'),('crm_4847_door_icp'),('crm_4847_flow_first'),('crm_4847_home_mirror'),
  ('crm_4847_home_sync'),('crm_4847_icp_mirror'),('crm_4847_icp_rubric_copy'),('crm_4847_icp_valid'),
  ('crm_4847_icps_json'),('crm_4847_lead_idents'),('crm_4847_lead_link'),('crm_4847_main_icp_regrade'),
  ('crm_4847_match_leads'),('crm_4847_move_admin'),('crm_4847_move_demo_cards'),('crm_4847_move_runs'),
  ('crm_4847_move_undo'),('crm_4847_owner_fill'),('crm_4847_owner_promote'),('crm_4847_park_core'),
  ('crm_4847_park_returns'),('crm_4847_person'),('crm_4847_pipeline_row_guard'),('crm_4847_proof_refusal'),
  ('crm_4847_proof_words'),('crm_4847_qualified_lead'),('crm_4847_reason'),('crm_4847_record_icp_set_core'),
  ('crm_4847_record_in'),('crm_4847_regrade'),('crm_4847_restoring'),('crm_4847_review_apply'),
  ('crm_4847_review_batch_label'),('crm_4847_review_counts'),('crm_4847_review_evidence'),
  ('crm_4847_review_person'),('crm_4847_review_proof_text'),('crm_4847_review_restore'),('crm_4847_review_suggest'),
  ('crm_4847_review_total'),('crm_4847_review_undo_core'),('crm_4847_rotation_country'),
  ('crm_4847_rotation_everyone'),('crm_4847_rotation_json'),('crm_4847_rotation_log'),('crm_4847_row'),
  ('crm_4847_stage_check'),('crm_4847_stage_json'),('crm_4847_stage_pipeline'),('crm_4847_stage_proof_guard'),
  ('crm_4847_stage_snapshot'),('crm_4847_stage_valid'),('crm_4847_stage_version'),('crm_4847_stages_json'),
  ('crm_4847_stale_answers'),('crm_4847_submission_country'),('crm_4847_target_icp_valid'),
  ('crm_4847_upload_items'),('crm_4847_upload_mark'),('crm_4847_upload_token'),('crm_4847_upload_view'),
  ('crm_alert_clear'),('crm_board_list'),('crm_call_ai_context'),('crm_call_ai_result'),('crm_call_ingest'),('crm_pressone_contacts_sync'),
  ('crm_call_link'),('crm_call_recording_access'),('crm_call_recording_ready'),('crm_call_recording_set'),
  ('crm_call_transcript'),('crm_call_undo'),('crm_calls_ai_due'),('crm_calls_list'),('crm_calls_recordings_due'),
  ('crm_calls_unlinked'),('crm_card_email_log'),('crm_card_email_prepare'),('crm_demo_set_outcome'),
  ('crm_email_backfill_status'),('crm_history'),('crm_icp_add'),('crm_icp_create_and_set'),('crm_icp_rename'),
  ('crm_icp_reorder'),('crm_icp_retire'),('crm_icp_similar'),('crm_icp_users'),('crm_move_preview'),
  ('crm_owner_loads'),('crm_place_pool_load'),('crm_qualified_lead_finish'),('crm_qualified_leads_claim'),
  ('crm_record_assign'),('crm_record_calls'),('crm_record_demo_steps'),('crm_record_icp_set'),
  ('crm_record_move_stage'),('crm_record_owners_set'),('crm_record_park'),('crm_record_pick_up'),
  ('crm_record_pipeline_add'),('crm_record_pipelines_get'),('crm_record_pipelines_json'),
  ('crm_record_set_grade_by_hand'),('crm_record_unpark'),('crm_review_card'),('crm_review_confirm'),
  ('crm_review_confirm_bulk'),('crm_review_queue'),('crm_review_undo'),('crm_review_undo_batch'),
  ('crm_rotation_add'),('crm_rotation_get'),('crm_rotation_move'),('crm_rotation_next'),('crm_rotation_pause'),
  ('crm_rotation_remove'),('crm_rotation_unpause'),('crm_stage_add'),('crm_stage_move'),('crm_stage_proof_allowed'),
  ('crm_stage_proof_missing'),('crm_stage_rename'),('crm_stage_restore'),('crm_stage_retire'),('crm_stages_admin'),
  ('crm_upload_answer'),('crm_upload_file_add'),('crm_upload_file_done'),('crm_upload_get'),
  ('crm_upload_link_create'),('crm_winback'),
  -- [TEST-MOD #4847] M25 to M44: 100 more crm_ functions (named in issue_3802_normal_form_followup N-1), vetted
  -- by their own migrations' self-checks, the #4847 suites and the XA-1 catalog check.
  ('crm_stage_set_proof'),('crm_4847_links_sync'),('crm_duplicate_candidates'),('crm_duplicate_dismiss'),
  ('crm_duplicate_undismiss'),('crm_identifier_accounts'),('crm_link_target_name'),('crm_links_add_core'),
  ('crm_links_answer'),('crm_links_apply_main'),('crm_links_json'),('crm_links_next_main'),('crm_links_person_card'),
  ('crm_links_promote_live'),('crm_record_account_ids'),('crm_record_duplicates_json'),('crm_record_link_add'),
  ('crm_record_link_remove'),('crm_record_link_set_main'),('crm_4847_business_line'),('crm_4847_clean_business'),
  ('crm_4847_demo_person'),('crm_4847_person_cards_convert'),('crm_4847_person_effective'),('crm_4847_person_name'),
  ('crm_4847_person_review_row'),('crm_4847_person_sync'),('crm_4847_record_update_fields'),
  ('crm_4847_set_person_core'),('crm_person_review_confirm'),('crm_person_review_fix'),('crm_person_review_queue'),
  ('crm_record_set_person'),('crm_host_contacts'),('crm_4847_email_who'),('crm_4847_thread_key'),
  ('crm_card_email_reply_target'),('crm_card_email_thread'),('crm_card_email_thread_read'),
  -- [TEST-MOD #4847 M47] phone search, email linking, the shared subject rule, reply-to and the review bulk confirm.
  ('crm_card_phone_search'),('crm_4847_norm_subject'),('crm_email_link'),('crm_4847_thread_reply_to'),('crm_review_confirm_unchanged'),
  -- [TEST-MOD-APPROVED #4943] the Admin CRM board paging (20290305304943/20290305314943) adds eight crm_ functions: the client readers crm_board_page and crm_board_stamp (crm_ctx-gated, signed-in callers only, like crm_board_list) and six service-role helpers.
  ('crm_4943_board_bump'),('crm_4943_board_changes_compact'),('crm_4943_board_rows'),('crm_4943_board_stamp_value'),('crm_4943_business_line_refresh'),('crm_4943_business_line_set'),('crm_board_page'),('crm_board_stamp'),
  ('crm_card_email_threads'),('crm_card_email_html_source'),('crm_email_html_keep'),('crm_call_schedule_cfg'),
  ('crm_engine_at'),('crm_engine_card_close'),('crm_engine_card_people'),('crm_engine_card_title'),
  ('crm_engine_close_reason'),('crm_engine_demo'),('crm_engine_history'),('crm_engine_move'),('crm_engine_paid'),
  ('crm_engine_stage_since'),('crm_engine_touch'),('crm_engine_wd_after'),('crm_engine_when'),
  ('crm_engine_window_end'),('crm_engine_zone'),('crm_next_action_compute'),('crm_next_action_get'),
  ('crm_next_action_hand'),('crm_next_action_json'),('crm_next_action_push'),('crm_next_action_sync'),
  ('crm_next_actions_board'),('crm_zz_next_action_on_activity'),('crm_zz_next_action_on_alert'),
  ('crm_zz_next_action_on_apply'),('crm_zz_next_action_on_booking'),('crm_zz_next_action_on_card'),
  ('crm_zz_next_action_on_demo'),('crm_zz_next_action_on_owner'),('crm_zz_next_action_on_pipeline'),
  ('crm_zz_next_action_on_record'),('crm_zz_next_action_on_setup'),('crm_4847_email_reply_alert'),
  ('crm_call_schedule_get'),('crm_call_schedule_plan'),('crm_call_schedule_set'),('crm_conversion'),
  ('crm_engine_escalate'),('crm_engine_on_team'),('crm_engine_sweep'),('crm_engine_tell_at'),
  ('crm_booking_move_undo'),('crm_engine_book_move'),('crm_round_email_after_call'),('crm_round_email_finish'),
  ('crm_round_email_flow_ok'),('crm_round_email_history'),('crm_round_email_live'),('crm_round_email_live_step'),
  ('crm_round_email_note'),('crm_round_email_on_call'),('crm_round_email_stop'),('crm_round_email_window'),
  ('crm_round_email_words'),('crm_round_emails_claim'),('crm_4847_card_tokens'),('crm_4847_greeting_name'),
  ('crm_region_choices'),('crm_region_city_choices') /* [TEST-MOD #4847] M60: the one city list */;
update t3802w_selfcheck set sql = replace(sql, 'WHERE n.nspname = ''public'' AND p.proname LIKE ''crm\_%''',
  'WHERE n.nspname = ''public'' AND p.proname LIKE ''crm\_%'' AND p.proname NOT IN (SELECT x.name FROM pg_temp.t4847_crm_fns x)');
update t3802w_selfcheck set sql = replace(sql, 'IF v_n <> 1 OR (SELECT p.pronargs FROM pg_catalog.pg_proc p', 'IF v_n <> 2 OR (SELECT p.pronargs FROM pg_catalog.pg_proc p');
-- [TEST-MOD #4847] M60 retires the beta programme (crm_beta_leads_list, crm_beta_lead_to_host, admin_beta_leads_list)
-- and the booking's direct card maker (crm_demo_create_record): the historical self-check no longer lists or checks
-- them. Every other check in it is unchanged.
update t3802w_selfcheck set sql = replace(replace(sql, E'    ''public.crm_beta_leads_list()'',\n    ''public.crm_beta_lead_to_host(uuid)'',\n', ''),
  '''public.crm_demo_create_record(uuid)'', ', '');
update t3802w_selfcheck set sql = regexp_replace(sql, E'  IF has_function_privilege\\(''anon'', ''public\\.admin_beta_leads_list\\(\\)''.*?does not check for a full admin'';\n  END IF;\n', '');
update t3802w_selfcheck set sql = replace(sql, E'AND NOT t.tgisinternal) THEN\n    RAISE EXCEPTION ''issue 3802 pr3 self-check: a trigger exists on a closed CRM evidence table''',
  E'AND NOT t.tgisinternal AND t.tgname <> ''crm_4847_target_icp_valid'') THEN\n    RAISE EXCEPTION ''issue 3802 pr3 self-check: a trigger exists on a closed CRM evidence table''');

create temp table t3802w_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into t3802w_people (who, id, email) values
  ('owner',    '38020000-0000-4000-c000-000000000001', 'issue3802w-owner@test.local'),
  ('admin',    '38020000-0000-4000-c000-000000000002', 'issue3802w-admin@test.local'),
  ('growth',   '38020000-0000-4000-c000-000000000003', 'issue3802w-growth@test.local'),
  ('partner',  '38020000-0000-4000-c000-000000000004', 'issue3802w-partner@test.local'),
  ('invited',  '38020000-0000-4000-c000-000000000005', 'issue3802w-invited@test.local'),
  ('revoked',  '38020000-0000-4000-c000-000000000006', 'issue3802w-revoked@test.local'),
  ('consumer', '38020000-0000-4000-c000-000000000007', 'issue3802w-consumer@test.local'),
  ('growth2',  '38020000-0000-4000-c000-000000000008', 'tunde.a@issue3802w.test.local');

insert into auth.users (id, email, email_confirmed_at)
select id, email, now() from t3802w_people;

insert into public.admin_users (email, role, status, accepted_at) values
  ('issue3802w-owner@test.local', 'owner', 'active', now()),
  ('issue3802w-admin@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('issue3802w-growth@test.local',   'growth',  'active',  now()),
  ('issue3802w-invited@test.local',  'growth',  'invited', null),
  ('issue3802w-revoked@test.local',  'partner', 'revoked', now()),
  ('tunde.a@issue3802w.test.local',  'growth',  'active',  now());
-- #4255: a Founding partner holds an admin_users seat now.
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES
  ('issue3802w-partner@test.local', 'partner', 'active', now());

-- Things a host can be linked to. Triggers and foreign keys are off for the
-- fixture rows only (they need none of the product's side effects).
set local session_replication_role = replica;
insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
                                   bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers) values
  ('38020000-0000-4000-c200-000000000001', 'issue3802w-lagos',   'Issue3802w Lagos',   'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5, true),
  ('38020000-0000-4000-c200-000000000002', 'issue3802w-chicago', 'Issue3802w Chicago', 'United States', 'US', 41.8, -87.6, 41.7, -87.7, 41.9, -87.5, false);
insert into public.brands (id, account_id, name, slug, city) values
  ('38020000-0000-4000-c100-000000000001', '38020000-0000-4000-c300-000000000001', 'Issue3802w Live Brand',  'issue3802w-live-brand',  'Lagos'),
  ('38020000-0000-4000-c100-000000000002', '38020000-0000-4000-c300-000000000001', 'Issue3802w Quiet Brand', 'issue3802w-quiet-brand', 'Lagos'),
  ('38020000-0000-4000-c100-000000000003', '38020000-0000-4000-c300-000000000001', 'Issue3802w Gone Brand',  'issue3802w-gone-brand',  'Lagos'),
  ('38020000-0000-4000-c100-000000000004', '38020000-0000-4000-c300-000000000001', 'Issue3802w 100% Fun_Co', 'issue3802w-fun-co',      'Lagos'),
  ('38020000-0000-4000-c100-000000000005', '38020000-0000-4000-c300-000000000001', 'Issue3802w 1000 FunXCo', 'issue3802w-funxco',      'Lagos'),
  ('38020000-0000-4000-c100-000000000006', '38020000-0000-4000-c300-000000000001', 'Issue3802w Venue Brand', 'issue3802w-venue-brand', 'Lagos');
update public.brands set deleted_at = now() where id = '38020000-0000-4000-c100-000000000003';
update public.brands set claim_status = 'verified' where id = '38020000-0000-4000-c100-000000000006';
insert into public.brands (id, account_id, name, slug, city)
select ('38020000-0000-4000-c110-' || lpad(g::text, 12, '0'))::uuid, '38020000-0000-4000-c300-000000000001',
       'Issue3802w Limit Brand ' || lpad(g::text, 2, '0'), 'issue3802w-limit-' || g, 'Lagos'
from generate_series(1, 12) g;
insert into public.events (id, brand_id, title, slug, visibility, status) values
  ('38020000-0000-4000-c400-000000000001', '38020000-0000-4000-c100-000000000001', 'Issue3802w public night', 'issue3802w-public-night', 'public', 'scheduled');
insert into public.place_pool (id, name, lat, lng, city, is_active) values
  ('38020000-0000-4000-c500-000000000001', 'Issue3802w Palm Place',   6.5, 3.4, 'Lagos', true),
  ('38020000-0000-4000-c500-000000000002', 'Issue3802w Closed Place', 6.5, 3.4, 'Lagos', false);
set local session_replication_role = origin;

create temp table t3802w_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table t3802w_ids (k text primary key, v text) on commit drop;

-- Run one statement as a caller; return its single text result, or
-- 'ERR:<sqlstate>:<message>'. A raised statement leaves nothing behind.
create function pg_temp.t3802w_as(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare
  v_id uuid;
  v_email text;
  v_out text;
begin
  if p_who not in ('anon', 'postgres', 'service') then
    select id, email into strict v_id, v_email from t3802w_people where who = p_who;
  end if;
  begin
    if p_who = 'anon' then
      set local role anon;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.email', '', true);
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    elsif p_who = 'service' then
      set local role service_role;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.email', '', true);
      perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    elsif p_who = 'postgres' then
      set local role postgres;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.email', '', true);
      perform set_config('request.jwt.claims', '', true);
    else
      set local role authenticated;
      perform set_config('request.jwt.claim.sub', v_id::text, true);
      perform set_config('request.jwt.claim.email', v_email, true);
      perform set_config('request.jwt.claims',
        json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    end if;
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;

create function pg_temp.t3802w_check(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
begin
  insert into t3802w_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 400), '<null>'), coalesce(p_want, '<null>')));
end;
$fn$;

create function pg_temp.t3802w_like(p_test text, p_label text, p_got text, p_pattern text) returns void
language plpgsql as $fn$
begin
  insert into t3802w_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 400), '<null>'), p_pattern));
end;
$fn$;

-- One value out of a JSON answer; a non-JSON answer (a captured error) comes
-- back as it is, so a refusal is recorded as a failed check, not a crash.
create function pg_temp.t3802w_get(p text, variadic p_path text[]) returns text
language plpgsql as $fn$
begin
  return p::jsonb #>> p_path;
exception when others then
  return p;
end;
$fn$;

-- A JSON answer as JSON; a captured error becomes an empty object, so the
-- checks that follow are recorded as failed instead of stopping the suite.
create function pg_temp.t3802w_jb(p text) returns jsonb
language plpgsql as $fn$
begin
  return coalesce(p::jsonb, '{}'::jsonb);
exception when others then
  return '{}'::jsonb;
end;
$fn$;

create function pg_temp.t3802w_uuid(p text) returns uuid
language plpgsql as $fn$
begin
  return p::uuid;
exception when others then
  return null;
end;
$fn$;

create function pg_temp.t3802w_id(p_k text) returns text
language sql as $fn$ select v from t3802w_ids where k = p_k $fn$;

create function pg_temp.t3802w_keep(p_k text, p_v text) returns void
language sql as $fn$
  insert into t3802w_ids (k, v) values (p_k, p_v) on conflict (k) do update set v = excluded.v
$fn$;

create function pg_temp.t3802w_snapshot() returns text
language sql as $fn$
  select md5(coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.crm_records r), '[]'::jsonb)::text)
      || md5(coalesce((select jsonb_agg(to_jsonb(o) order by o.record_id, o.owner_email) from public.crm_record_owners o), '[]'::jsonb)::text)
      || md5(coalesce((select jsonb_agg(to_jsonb(a) order by a.id) from public.crm_activity a), '[]'::jsonb)::text)
      || md5(coalesce((select jsonb_agg(to_jsonb(k) order by k.actor_email, k.request_key) from public.crm_request_keys k), '[]'::jsonb)::text)
$fn$;

create function pg_temp.t3802w_audit() returns int
language sql as $fn$
  select count(*)::int from public.admin_audit_log where action like 'crm.%'
$fn$;

-- Create a record as a caller and remember its id under a short name.
create function pg_temp.t3802w_make(p_k text, p_who text, p_pipeline text, p_fields text) returns text
language plpgsql as $fn$
declare
  r text;
begin
  r := pg_temp.t3802w_as(p_who, format($q$select public.crm_record_create(%L, %L::jsonb, %L)::text$q$,
                                        p_pipeline, p_fields, 'mk-' || p_k || '-' || p_who));
  perform pg_temp.t3802w_keep(p_k, pg_temp.t3802w_get(r, 'record', 'id'));
  -- [TEST-MOD #4847] Reaching out and Contacted need a first touch (M2): each card made here has one, logged
  -- two months back so this suite's counts of today's lines are untouched.
  if pg_temp.t3802w_get(r, 'record', 'id') is not null then
    insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, created_at)
    values (pg_temp.t3802w_get(r, 'record', 'id')::uuid, 'touch', 'issue3802w-' || p_who || '@test.local', 'whatsapp', 'outbound',
            now() - interval '60 days', now() - interval '60 days');
  end if;
  return r;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- W1-2 — areas per caller. admin_console still equals is_admin_user().
-- ---------------------------------------------------------------------------
do $w2$
declare
  c record;
begin
  for c in
    select * from (values
      -- #4255 (D3, D4): admin and partner hold team_manage; partner is a full admin.
      ('owner',    'true',  'true',  'true',  'true',  'false'),
      ('admin',    'true',  'true',  'true',  'true',  'false'),
      ('growth',   'false', 'false', 'true',  'true',  'true'),
      ('partner',  'true',  'true',  'true',  'true',  'false'),
      ('growth2',  'false', 'false', 'true',  'true',  'true'),
      ('invited',  'false', 'false', 'false', 'false', 'false'),
      ('revoked',  'false', 'false', 'false', 'false', 'false'),
      ('consumer', 'false', 'false', 'false', 'false', 'false')
    ) as v(who, console, manage, crm, leads, home)
  loop
    perform pg_temp.t3802w_check('W1-2', c.who || ' admin_console',
      pg_temp.t3802w_as(c.who, $q$select public.admin_team_can('admin_console')::text$q$), c.console);
    perform pg_temp.t3802w_check('W1-2', c.who || ' admin_console equals is_admin_user()',
      pg_temp.t3802w_as(c.who, $q$select (public.admin_team_can('admin_console') = public.is_admin_user())::text$q$), 'true');
    perform pg_temp.t3802w_check('W1-2', c.who || ' team_manage',
      pg_temp.t3802w_as(c.who, $q$select public.admin_team_can('team_manage')::text$q$), c.manage);
    perform pg_temp.t3802w_check('W1-2', c.who || ' crm',
      pg_temp.t3802w_as(c.who, $q$select public.admin_team_can('crm')::text$q$), c.crm);
    perform pg_temp.t3802w_check('W1-2', c.who || ' beta_leads',
      pg_temp.t3802w_as(c.who, $q$select public.admin_team_can('beta_leads')::text$q$), c.leads);
    perform pg_temp.t3802w_check('W1-2', c.who || ' role_home',
      pg_temp.t3802w_as(c.who, $q$select public.admin_team_can('role_home')::text$q$), c.home);
  end loop;

  perform pg_temp.t3802w_check('W1-2', 'areas: owner',
    public.admin_team_role_areas('owner')::text, '{admin_console,team_manage,crm,beta_leads,email_drafts,website}');
  perform pg_temp.t3802w_check('W1-2', 'areas: admin',
    public.admin_team_role_areas('admin')::text, '{admin_console,team_manage,crm,beta_leads,email_drafts,website}');
  perform pg_temp.t3802w_check('W1-2', 'areas: growth',
    public.admin_team_role_areas('growth')::text, '{role_home,crm,beta_leads,email_drafts}');
  perform pg_temp.t3802w_check('W1-2', 'areas: partner',
    public.admin_team_role_areas('partner')::text, '{admin_console,team_manage,crm,beta_leads,email_drafts,website}');
  perform pg_temp.t3802w_check('W1-2', 'areas: anything else',
    public.admin_team_role_areas('nope')::text || public.admin_team_role_areas(null)::text, '{}{}');
  perform pg_temp.t3802w_check('W1-2', 'growth access lists its areas in order',
    pg_temp.t3802w_as('growth', $q$select public.admin_team_my_access()->>'areas'$q$),
    '["role_home", "crm", "beta_leads", "email_drafts"]');
  perform pg_temp.t3802w_check('W1-2', 'invited growth still has no areas',
    pg_temp.t3802w_as('invited', $q$select public.admin_team_my_access()->>'areas'$q$), '[]');
  -- The full-admin authority was not touched by this work.
  perform pg_temp.t3802w_check('W1-2', 'is_admin_user() body is unchanged',
    (select md5(p.prosrc) from pg_proc p where p.oid = 'public.is_admin_user()'::regprocedure),
    'dc5465a20a4246c6921be0469e261a8b');
end;
$w2$;

-- ---------------------------------------------------------------------------
-- W1-1 — every client function x every caller.
-- ---------------------------------------------------------------------------
do $w1$
declare
  r text;
  v_who text;
  f record;
  v_sql text;
  v_got text;
  v_before text;
  v_audit int;
  v_email text;
begin
  r := pg_temp.t3802w_make('base', 'owner', 'hosts', '{"name": "W1-1 Base Host"}');
  perform pg_temp.t3802w_check('W1-1', 'owner creates the base host', pg_temp.t3802w_get(r, 'status'), 'created');
  perform pg_temp.t3802w_check('W1-1', 'a new host starts in Prospect', pg_temp.t3802w_get(r, 'record', 'stage'), 'prospect');
  perform pg_temp.t3802w_check('W1-1', 'the person who adds it owns it',
    pg_temp.t3802w_get(r, 'record', 'owners'), '["issue3802w-owner@test.local"]');
  perform pg_temp.t3802w_check('W1-1', 'a new record gets a created log line',
    (select kind || '/' || actor_email || '/' || coalesce(via, '<person>') || '/' || body
       from public.crm_activity where record_id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('base')) and kind = 'created'),  -- [TEST-MOD #4847] beside the fixture touch
    'created/issue3802w-owner@test.local/<person>/Added to the pipeline.');

  -- Allowed callers. Each function is called with a request that is valid
  -- for that person; the answer must not be a refusal.
  foreach v_who in array array['owner', 'admin', 'growth', 'partner'] loop
    select email into v_email from t3802w_people where who = v_who;
    for f in
      select * from (values
        ('crm_config',                $q$select public.crm_config()::text$q$, 'ok'),
        ('crm_records_list',          $q$select public.crm_records_list('hosts')::text$q$, 'ok'),
        ('crm_record_get',            format($q$select public.crm_record_get(%L)::text$q$, pg_temp.t3802w_id('base')), 'ok'),
        ('crm_duplicate_check',       $q$select public.crm_duplicate_check('hosts', 'zz nothing')::text$q$, 'ok'),
        ('crm_link_search',           $q$select public.crm_link_search('brand', 'Issue3802w')::text$q$, 'ok'),
        ('crm_record_create',         format($q$select public.crm_record_create('hosts', %L::jsonb, %L)::text$q$, json_build_object('name', 'W1-1 by ' || v_who)::text, 'w11-create-' || v_who), 'ok'),
        ('crm_records_bulk_create',   format($q$select public.crm_records_bulk_create('creators', %L::jsonb, %L)::text$q$, json_build_array(json_build_object('name', '@w11bulk' || v_who))::text, 'w11-bulk-' || v_who), 'ok'),
        ('crm_record_update',         format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, pg_temp.t3802w_id('base'), json_build_object('next_action', 'ping from ' || v_who)::text), 'ok'),
        ('crm_record_move_stage',     format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.t3802w_id('base')), 'ok'),
        ('crm_record_undo_stage_move', $q$select public.crm_record_undo_stage_move('38020000-0000-4000-cfff-000000000001')::text$q$, 'ERR:22023:undo_expired:%'),
        ('crm_record_set_owners',     format($q$select public.crm_record_set_owners(%L, array[%L])::text$q$, pg_temp.t3802w_id('base'), v_email), 'ok'),
        ('crm_record_log',            format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "hello"}'::jsonb, %L)::text$q$, pg_temp.t3802w_id('base'), 'w11-log-' || v_who), 'ok'),
        ('crm_record_delete',         $q$select public.crm_record_delete('38020000-0000-4000-cfff-000000000002')::text$q$,
                                      case when v_who in ('owner', 'admin', 'partner') then 'ERR:P0002:not_found:%' else 'ERR:42501:forbidden: Only an owner or admin can delete. Mark it as lost instead.' end),
        ('crm_record_restore',        $q$select public.crm_record_restore('38020000-0000-4000-cfff-000000000002')::text$q$,
                                      case when v_who in ('owner', 'admin', 'partner') then 'ERR:P0002:not_found:%' else 'ERR:42501:forbidden: Only an owner or admin can restore a deleted record.' end)
      ) as v(fn, sql, want)
    loop
      v_got := pg_temp.t3802w_as(v_who, f.sql);
      if f.want = 'ok' then
        perform pg_temp.t3802w_check('W1-1', v_who || ' may call ' || f.fn || ' (' || left(coalesce(v_got, '<null>'), 60) || ')',
          (v_got is not null and v_got not like 'ERR:%')::text, 'true');
      else
        perform pg_temp.t3802w_like('W1-1', v_who || ' calling ' || f.fn, v_got, f.want);
      end if;
    end loop;
  end loop;

  -- Refused callers. Nothing they send changes anything.
  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  foreach v_who in array array['invited', 'revoked', 'consumer', 'anon', 'service'] loop
    for f in
      select * from (values
        ('crm_config',                $q$select public.crm_config()::text$q$),
        ('crm_records_list',          $q$select public.crm_records_list('hosts')::text$q$),
        ('crm_record_get',            format($q$select public.crm_record_get(%L)::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_duplicate_check',       $q$select public.crm_duplicate_check('hosts', 'W1-1 Base Host')::text$q$),
        ('crm_link_search',           $q$select public.crm_link_search('brand', 'Issue3802w')::text$q$),
        ('crm_record_create',         format($q$select public.crm_record_create('hosts', '{"name": "W1-1 refused"}'::jsonb, %L)::text$q$, 'w11-refused-' || v_who)),
        ('crm_records_bulk_create',   format($q$select public.crm_records_bulk_create('hosts', '[{"name": "W1-1 refused bulk"}]'::jsonb, %L)::text$q$, 'w11-refusedb-' || v_who)),
        ('crm_record_update',         format($q$select public.crm_record_update(%L, '{"next_action": "refused"}'::jsonb)::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_record_move_stage',     format($q$select public.crm_record_move_stage(%L, 'replied')::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_record_undo_stage_move', $q$select public.crm_record_undo_stage_move('38020000-0000-4000-cfff-000000000001')::text$q$),
        ('crm_record_set_owners',     format($q$select public.crm_record_set_owners(%L, array[]::text[])::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_record_log',            format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "refused"}'::jsonb, %L)::text$q$, pg_temp.t3802w_id('base'), 'w11-refusedl-' || v_who)),
        ('crm_record_delete',         format($q$select public.crm_record_delete(%L)::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_record_restore',        format($q$select public.crm_record_restore(%L)::text$q$, pg_temp.t3802w_id('base')))
      ) as v(fn, sql)
    loop
      v_got := pg_temp.t3802w_as(v_who, f.sql);
      perform pg_temp.t3802w_like('W1-1', v_who || ' is refused by ' || f.fn, v_got,
        case when v_who = 'anon' then 'ERR:42501:permission denied for function %' else 'ERR:42501:forbidden:%' end);
    end loop;
  end loop;
  perform pg_temp.t3802w_check('W1-1', 'refused requests changed nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-10', 'refused requests wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  -- Internal functions cannot be called by any client, whatever their role.
  foreach v_who in array array['owner', 'growth', 'consumer', 'anon'] loop
    for f in
      select * from (values
        ('crm_ctx',                $q$select actor_email from public.crm_ctx()$q$),
        ('admin_team_directory',   $q$select count(*)::text from public.admin_team_directory()$q$),
        ('crm_reconcile_live',     $q$select public.crm_reconcile_live()::text$q$),
        ('crm_brand_is_live',      $q$select public.crm_brand_is_live('38020000-0000-4000-c100-000000000001')::text$q$),
        ('crm_audit',              $q$select public.crm_audit('x@test.local', 'crm.forged', 'crm_record', 'x', '{}'::jsonb)::text$q$),
        ('crm_record_create_core', $q$select public.crm_record_create_core('hosts', '{"name": "forged"}'::jsonb, 'x@test.local', 'agent')::text$q$),
        ('crm_request_finish',     $q$select public.crm_request_finish('x@test.local', 'forged-key-1', 'crm_record_create', '{}'::jsonb)::text$q$),
        ('crm_apply_brand_link',   format($q$select public.crm_apply_brand_link(%L)::text$q$, pg_temp.t3802w_id('base'))),
        ('crm_validate_fields',    $q$select public.crm_validate_fields('hosts', '{"name": "x"}'::jsonb, 'create')::text$q$),
        ('crm_name_key',           $q$select public.crm_name_key('x')$q$)
      ) as v(fn, sql)
    loop
      perform pg_temp.t3802w_like('W1-1', v_who || ' cannot call the internal ' || f.fn,
        pg_temp.t3802w_as(v_who, f.sql), 'ERR:42501:permission denied for function %');
    end loop;
  end loop;

  -- The config a person (later, an agent) is handed.
  r := pg_temp.t3802w_as('growth2', $q$select public.crm_config()::text$q$);
  perform pg_temp.t3802w_check('W1-1', 'config: me',
    pg_temp.t3802w_get(r, 'me'),
    '{"role": "growth", "email": "tunde.a@issue3802w.test.local", "can_delete": false, "display_name": "Tunde", "can_add_region": false}');
  perform pg_temp.t3802w_check('W1-1', 'config: an owner can delete',
    pg_temp.t3802w_get(pg_temp.t3802w_as('owner', $q$select public.crm_config()::text$q$), 'me', 'can_delete'), 'true');
  perform pg_temp.t3802w_check('W1-1', 'config: host stages in order',
    (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) #> '{pipelines,hosts,stages}') with ordinality x(s, o)),
    'prospect,contacted,replied,meeting,demo_held,setup,onboarded,live,first_sale,selling,lost');  -- [TEST-MOD #4847] the spec'd value
  perform pg_temp.t3802w_check('W1-1', 'config: creator stages in order',
    (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) #> '{pipelines,creators,stages}') with ordinality x(s, o)),
    'identified,contacted,replied,negotiating,booked,posted,passed');
  -- [TEST-MOD #4847] dropped "config: Live is automatic and Lost is terminal": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-1', 'config: host ICPs',
    (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) #> '{pipelines,hosts,icps}') with ordinality x(s, o)),
    'restaurant_bar,venue_gallery,event_organizer,community_host,trip_stay_host,experience_host,partner_org');
  perform pg_temp.t3802w_check('W1-1', 'config: creator ICPs and reached stages',
    (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) #> '{pipelines,creators,icps}') with ordinality x(s, o))
      || '|' || (pg_temp.t3802w_jb(r) #>> '{pipelines,creators,reached_stages}') || '|' || (pg_temp.t3802w_jb(r) #>> '{pipelines,hosts,reached_stages}'),
    'ambassador,ugc_one_off|["booked", "posted"]|["onboarded", "live"]');
  perform pg_temp.t3802w_check('W1-1', 'config: pick-lists',
    (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'channels') with ordinality x(s, o))
      || '|' || (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'sources') with ordinality x(s, o))
      || '|' || (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'reply_classes') with ordinality x(s, o))
      || '|' || (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'agreements') with ordinality x(s, o)),
    'email,whatsapp,instagram_dm,tiktok_dm,phone,in_person|place_pool,instagram,tiktok,referral,event,inbound,winback,booking,ad,free_tool,unfinished_form,outreach,host_app,scheduler,website,call,agent,qr,flow,creator_program|interested,question,not_now,wrong_contact|none,sent,signed');  -- [TEST-MOD #4847] the spec'd value; Flows M51 adds the website, call, agent, qr and flow sources (gap 15); M60 the creator_program source
  perform pg_temp.t3802w_check('W1-1', 'config: regions list live cities first',
    (select string_agg((s->>'name') || '=' || (s->>'is_live'), ',' order by o)
       from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'regions') with ordinality x(s, o)
      where s->>'name' like 'Issue3802w %'),
    'Issue3802w Lagos=true,Issue3802w Chicago=false');
  perform pg_temp.t3802w_check('W1-1', 'config: region keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(r) #> '{regions,0}') k), 'country_code,id,is_live,name');
  perform pg_temp.t3802w_check('W1-1', 'config: team is everyone who is not revoked',
    (select string_agg((s->>'email') || '=' || (s->>'role') || '/' || (s->>'status'), ',' order by s->>'email')
       from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'team') s where s->>'email' like '%issue3802w%'),
    'issue3802w-admin@test.local=admin/active,issue3802w-growth@test.local=growth/active,issue3802w-invited@test.local=growth/invited,issue3802w-owner@test.local=owner/active,issue3802w-partner@test.local=partner/active,tunde.a@issue3802w.test.local=growth/active');
  perform pg_temp.t3802w_check('W1-1', 'config: bulk limit', pg_temp.t3802w_get(r, 'limits', 'bulk_max'), '50');
  perform pg_temp.t3802w_check('W1-1', 'display names',
    public.crm_display_name('tunde.a@x.test') || ',' || public.crm_display_name('seth@x.test') || ','
      || public.crm_display_name('mary_jane+crm@x.test') || ',' || public.crm_display_name('a-b@x.test')
      || ',' || coalesce(public.crm_display_name(null), '<null>'),
    'Tunde,Seth,Mary,A,<null>');
  perform pg_temp.t3802w_like('W1-1', 'list: unknown pipeline',
    pg_temp.t3802w_as('growth', $q$select public.crm_records_list('venues')::text$q$), 'ERR:22023:invalid_pipeline:%');
  perform pg_temp.t3802w_check('W1-1', 'list: shape',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(pg_temp.t3802w_as('partner', $q$select public.crm_records_list('hosts')::text$q$))) k),
    'archived_count,pipeline,records,truncated');
  perform pg_temp.t3802w_check('W1-1', 'record: exactly the documented keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(pg_temp.t3802w_as('partner', format($q$select public.crm_record_get(%L)::text$q$, pg_temp.t3802w_id('base')))) -> 'record') k),
    -- #4571 W3: the card carries its watchers, last touch and open Work count.
    -- #4571 W4: a host carries demo_gate and next_demo.
    -- #4571 W6: archive state, merged_into, suggest_replied and cadence.
    -- [TEST-MOD #4847 M29] a host card is a person: business, business_name and person_known.
    -- [TEST-MOD #4847 Flows final test P2-1] the card read carries its grade and grade_source (crm_record_pipelines).
    'agreement,archived_at,archived_by,archived_reason,beta_lead_id,brand_id,brand_name,business,business_name,cadence,channel,contact,contact_rule,contact_rule_at,contact_rule_by,contact_rule_reason,created_at,created_by,demo_gate,due_on,followers,grade,grade_source,icp,id,identifiers,last_touch,last_touch_at,merged_into,name,next_action,next_demo,open_work,owners,person_known,pipeline,place_name,place_pool_id,rate,region_id,source,stage,stage_reason,suggest_replied,touch_count,updated_at,watchers,went_live_at');
end;
$w1$;

-- ---------------------------------------------------------------------------
-- W1-3 — the tables answer no client directly. 13 statements x 6 callers x 4
-- tables, and the tables are byte-identical afterwards.
-- ---------------------------------------------------------------------------
do $w3$
declare
  v_before text := pg_temp.t3802w_snapshot();
  t record;
  s record;
  v_who text;
  v_got text;
begin
  for t in
    select * from (values
      ('public.crm_records',       'name',       $q$(pipeline, name, stage, created_by, updated_by) values ('hosts', 'planted', 'prospect', 'x', 'x')$q$),
      ('public.crm_record_owners', 'added_by',   format($q$(record_id, owner_email, added_by) values (%L, 'planted@test.local', 'x')$q$, pg_temp.t3802w_id('base'))),
      ('public.crm_activity',      'kind',       format($q$(record_id, kind, actor_email, body) values (%L, 'note', 'planted@test.local', 'planted')$q$, pg_temp.t3802w_id('base'))),
      ('public.crm_request_keys',  'fn',         $q$(actor_email, request_key, fn, response) values ('planted@test.local', 'planted-key-1', 'crm_record_create', '{}'::jsonb)$q$)
    ) as v(tbl, col, ins)
  loop
    for s in
      select * from (values
        ('count',             format($q$select count(*)::text from %s$q$, t.tbl)),
        ('read a row',        format($q$select to_jsonb(x)::text from %s x limit 1$q$, t.tbl)),
        ('read one column',   format($q$select max(%I::text) from %s$q$, t.col, t.tbl)),
        ('lock rows',         format($q$select count(*)::text from (select 1 from %s for update) q$q$, t.tbl)),
        ('share-lock rows',   format($q$select count(*)::text from (select 1 from %s for share) q$q$, t.tbl)),
        ('insert',            format($q$with x as (insert into %s %s returning 1) select count(*)::text from x$q$, t.tbl, t.ins)),
        ('insert, no return', format($q$insert into %s %s$q$, t.tbl, t.ins)),
        ('upsert',            format($q$with x as (insert into %s %s on conflict do nothing returning 1) select count(*)::text from x$q$, t.tbl, t.ins)),
        ('update',            format($q$with x as (update %s set %I = %I returning 1) select count(*)::text from x$q$, t.tbl, t.col, t.col)),
        ('update, no return', format($q$update %s set %I = %I$q$, t.tbl, t.col, t.col)),
        ('delete',            format($q$with x as (delete from %s returning 1) select count(*)::text from x$q$, t.tbl)),
        ('truncate',          format($q$truncate %s cascade$q$, t.tbl)),
        ('switch security off', format($q$alter table %s disable row level security$q$, t.tbl))
      ) as v(label, sql)
    loop
      foreach v_who in array array['owner', 'admin', 'growth', 'partner', 'consumer', 'anon'] loop
        v_got := pg_temp.t3802w_as(v_who, s.sql);
        perform pg_temp.t3802w_like('W1-3', v_who || ': ' || s.label || ' on ' || t.tbl, v_got, 'ERR:42501:%');
      end loop;
    end loop;
  end loop;
  perform pg_temp.t3802w_check('W1-3', 'tables unchanged after every direct statement', pg_temp.t3802w_snapshot(), v_before);
end;
$w3$;

-- ---------------------------------------------------------------------------
-- W1-4 — one name, one record.
-- ---------------------------------------------------------------------------
do $w4$
declare
  k record;
  r text;
  v_n int;
  v_audit int;
  v_variant text;
begin
  -- The same twelve inputs the admin web client is tested against.
  for k in
    select * from (values
      ('Palm Court Kitchen',     'palmcourtkitchen'),
      ('palm-court kitchen',     'palmcourtkitchen'),
      ('@PalmCourtKitchen',      'palmcourtkitchen'),
      ('  PALM   COURT  KITCHEN ', 'palmcourtkitchen'),
      ('Palm Court Kitchen.',    'palmcourtkitchen'),
      ('Palm_Court/Kitchen!',    'palmcourtkitchen'),
      ('Palm Court Kitchen 2',   'palmcourtkitchen2'),
      ('@lagos.eats',            'lagoseats'),
      ('Lagos Eats',             'lagoseats'),
      ('100% Fun',               '100fun'),
      ('!!!',                    '!!!'),
      ('A',                      'a')
    ) as v(input, want)
  loop
    perform pg_temp.t3802w_check('W1-4', 'name key of [' || k.input || ']', public.crm_name_key(k.input), k.want);
  end loop;

  r := pg_temp.t3802w_make('palm', 'growth', 'hosts', '{"name": "Palm Court Kitchen"}');
  perform pg_temp.t3802w_check('W1-4', 'first Palm Court Kitchen is created', pg_temp.t3802w_get(r, 'status'), 'created');
  select count(*) into v_n from public.crm_records;
  v_audit := pg_temp.t3802w_audit();

  foreach v_variant in array array['palm court kitchen', 'PALM  COURT   KITCHEN', 'palm-court kitchen', '@PalmCourtKitchen', ' Palm Court Kitchen. '] loop
    r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_create('hosts', %L::jsonb, %L)::text$q$,
           json_build_object('name', v_variant)::text, 'w14-' || md5(v_variant)));
    perform pg_temp.t3802w_check('W1-4', 'adding [' || v_variant || '] answers duplicate', pg_temp.t3802w_get(r, 'status'), 'duplicate');
    perform pg_temp.t3802w_check('W1-4', 'and names the existing record for [' || v_variant || ']',
      pg_temp.t3802w_get(r, 'existing', 'id') || '/' || pg_temp.t3802w_get(r, 'existing', 'name') || '/' || pg_temp.t3802w_get(r, 'existing', 'stage')
        || '/' || pg_temp.t3802w_get(r, 'existing', 'owners'),
      pg_temp.t3802w_id('palm') || '/Palm Court Kitchen/prospect/["issue3802w-growth@test.local"]');
  end loop;
  perform pg_temp.t3802w_check('W1-4', 'duplicates wrote no record', (select count(*)::text from public.crm_records), v_n::text);
  perform pg_temp.t3802w_check('W1-4', 'duplicates wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);
  perform pg_temp.t3802w_check('W1-4', 'duplicates stored no request key',
    (select count(*)::text from public.crm_request_keys where request_key like 'w14-%'), '0');

  -- The index itself, for a writer that skips the function.
  perform pg_temp.t3802w_like('W1-4', 'the table refuses a second live record with the same key',
    pg_temp.t3802w_as('postgres', $q$with x as (insert into public.crm_records (pipeline, name, stage, created_by, updated_by) values ('hosts', 'palm court-kitchen', 'prospect', 'x', 'x') returning 1) select count(*)::text from x$q$),
    'ERR:23505:%crm_records_live_name_key%');

  -- The same name in the other pipeline is a different record.
  r := pg_temp.t3802w_make('palmc', 'partner', 'creators', '{"name": "@PalmCourtKitchen"}');
  perform pg_temp.t3802w_check('W1-4', 'the same name is allowed in the other pipeline',
    pg_temp.t3802w_get(r, 'status') || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), 'created/identified');

  -- Renaming into a taken name.
  r := pg_temp.t3802w_make('sunset', 'growth', 'hosts', '{"name": "Sunset Bar"}');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"name": "PALM COURT-KITCHEN"}'::jsonb)::text$q$, pg_temp.t3802w_id('sunset')));
  perform pg_temp.t3802w_check('W1-4', 'rename into a taken name is refused', r,
    'ERR:22023:duplicate_name: "Palm Court Kitchen" is already in Hosts. Open it instead.');
  perform pg_temp.t3802w_check('W1-4', 'the refused rename changed nothing',
    (select name from public.crm_records where id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('sunset'))), 'Sunset Bar');
  -- Re-spelling your own name is not a duplicate.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"name": "  Sunset   BAR "}'::jsonb)::text$q$, pg_temp.t3802w_id('sunset')));
  perform pg_temp.t3802w_check('W1-4', 're-spelling the same name is allowed and tidied',
    pg_temp.t3802w_get(r, 'changed') || '/' || pg_temp.t3802w_get(r, 'record', 'name'), 'true/Sunset BAR');

  -- Restoring into a taken name.
  r := pg_temp.t3802w_as('owner', format($q$select public.crm_record_delete(%L)::text$q$, pg_temp.t3802w_id('sunset')));
  perform pg_temp.t3802w_check('W1-4', 'owner deletes Sunset Bar', pg_temp.t3802w_get(r, 'changed'), 'true');
  r := pg_temp.t3802w_make('sunset2', 'partner', 'hosts', '{"name": "sunset bar"}');
  perform pg_temp.t3802w_check('W1-4', 'a deleted record frees its name', pg_temp.t3802w_get(r, 'status'), 'created');
  r := pg_temp.t3802w_as('owner', format($q$select public.crm_record_restore(%L)::text$q$, pg_temp.t3802w_id('sunset')));
  perform pg_temp.t3802w_check('W1-4', 'restore into a taken name is refused', r,
    'ERR:22023:duplicate_name: "sunset bar" is already in Hosts. Open it instead.');
  perform pg_temp.t3802w_check('W1-4', 'the refused restore left it deleted',
    (select (deleted_at is not null)::text from public.crm_records where id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('sunset'))), 'true');

  -- The check a form runs while someone types.
  r := pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', '  palm COURT kitchen')::text$q$);
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: exact', pg_temp.t3802w_get(r, 'exact', 'id'), pg_temp.t3802w_id('palm'));
  r := pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', 'Palm Court')::text$q$);
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: a shorter name finds the similar one',
    coalesce(pg_temp.t3802w_get(r, 'exact'), '<none>') || '/' || pg_temp.t3802w_get(r, 'similar', '0', 'name'), '<none>/Palm Court Kitchen');
  r := pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', 'The Palm Court Kitchen Lagos')::text$q$);
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: a longer name finds the similar one',
    pg_temp.t3802w_get(r, 'similar', '0', 'id'), pg_temp.t3802w_id('palm'));
  r := pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', 'pa')::text$q$);
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: two letters match nothing', r, '{"exact": null, "similar": []}');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_duplicate_check('hosts', 'Palm Court Kitchen', %L)::text$q$, pg_temp.t3802w_id('palm')));
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: the record being edited is left out', r, '{"exact": null, "similar": []}');
  r := pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', 'Sunset BAR')::text$q$);
  perform pg_temp.t3802w_check('W1-4', 'duplicate check: a deleted record is never the match',
    pg_temp.t3802w_get(r, 'exact', 'id'), pg_temp.t3802w_id('sunset2'));
end;
$w4$;

-- ---------------------------------------------------------------------------
-- W1-5 — a repeated request changes nothing.
-- ---------------------------------------------------------------------------
do $w5$
declare
  r1 text;
  r2 text;
  v_before text;
  v_audit int;
begin
  r1 := pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "Replay Venue", "icp": "restaurant_bar"}'::jsonb, 'w15-create-0001')::text$q$);
  perform pg_temp.t3802w_check('W1-5', 'first create', pg_temp.t3802w_get(r1, 'status') || '/' || coalesce(pg_temp.t3802w_get(r1, 'replayed'), '<first>'), 'created/<first>');
  perform pg_temp.t3802w_keep('replay', pg_temp.t3802w_get(r1, 'record', 'id'));
  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();

  r2 := pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "Replay Venue", "icp": "restaurant_bar"}'::jsonb, 'w15-create-0001')::text$q$);
  perform pg_temp.t3802w_check('W1-5', 'replayed create is marked', pg_temp.t3802w_get(r2, 'replayed'), 'true');
  perform pg_temp.t3802w_check('W1-5', 'replayed create returns the first answer',
    (pg_temp.t3802w_jb(r2) - 'replayed')::text, pg_temp.t3802w_jb(r1)::text);
  -- A replay with different words still answers with the first result.
  r2 := pg_temp.t3802w_as('growth', $q$select public.crm_record_create('creators', '{"name": "Something Else"}'::jsonb, 'w15-create-0001')::text$q$);
  perform pg_temp.t3802w_check('W1-5', 'a replay never runs a second request',
    pg_temp.t3802w_get(r2, 'record', 'id') || '/' || pg_temp.t3802w_get(r2, 'replayed'), pg_temp.t3802w_id('replay') || '/true');
  perform pg_temp.t3802w_check('W1-5', 'replays wrote nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-5', 'replays wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  -- Another person may use the same key: keys are per person.
  r2 := pg_temp.t3802w_as('partner', $q$select public.crm_record_create('hosts', '{"name": "Replay Venue Two"}'::jsonb, 'w15-create-0001')::text$q$);
  perform pg_temp.t3802w_check('W1-5', 'the same key from another person is its own request',
    pg_temp.t3802w_get(r2, 'status') || '/' || coalesce(pg_temp.t3802w_get(r2, 'replayed'), '<first>'), 'created/<first>');

  -- Log entries.
  r1 := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "Called, no answer."}'::jsonb, 'w15-log-0001')::text$q$, pg_temp.t3802w_id('replay')));
  perform pg_temp.t3802w_check('W1-5', 'first log entry', pg_temp.t3802w_get(r1, 'activity', 'body'), 'Called, no answer.');
  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  r2 := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "Called, no answer."}'::jsonb, 'w15-log-0001')::text$q$, pg_temp.t3802w_id('replay')));
  perform pg_temp.t3802w_check('W1-5', 'replayed log entry is marked and identical',
    pg_temp.t3802w_get(r2, 'replayed') || '/' || ((pg_temp.t3802w_jb(r2) - 'replayed') = pg_temp.t3802w_jb(r1))::text, 'true/true');
  perform pg_temp.t3802w_check('W1-5', 'the log has one such line',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('replay')) and kind = 'note'), '1');
  perform pg_temp.t3802w_check('W1-5', 'the replayed log entry wrote nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-5', 'the replayed log entry wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  -- A key belongs to one kind of request.
  perform pg_temp.t3802w_like('W1-5', 'a create key cannot be reused for a log entry',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "x"}'::jsonb, 'w15-create-0001')::text$q$, pg_temp.t3802w_id('replay'))),
    'ERR:22023:request_key_reused:%');
  perform pg_temp.t3802w_like('W1-5', 'a log key cannot be reused for a create',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "Key Reuse"}'::jsonb, 'w15-log-0001')::text$q$),
    'ERR:22023:request_key_reused:%');
  perform pg_temp.t3802w_like('W1-5', 'a create key cannot be reused for a bulk create',
    pg_temp.t3802w_as('growth', $q$select public.crm_records_bulk_create('hosts', '[{"name": "Key Reuse"}]'::jsonb, 'w15-create-0001')::text$q$),
    'ERR:22023:request_key_reused:%');

  -- A key is required and has a shape.
  perform pg_temp.t3802w_like('W1-5', 'create without a key',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "No Key"}'::jsonb, null)::text$q$),
    'ERR:22023:request_key_required: Send a request key (8 to 80 letters, digits, - or _) so a repeat changes nothing.');
  perform pg_temp.t3802w_like('W1-5', 'create with a short key',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "No Key"}'::jsonb, 'short')::text$q$),
    'ERR:22023:request_key_required:%');
  perform pg_temp.t3802w_like('W1-5', 'create with a key that has other characters',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_create('hosts', '{"name": "No Key"}'::jsonb, 'has spaces in it')::text$q$),
    'ERR:22023:request_key_required:%');
  perform pg_temp.t3802w_like('W1-5', 'log without a key',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "x"}'::jsonb, null)::text$q$, pg_temp.t3802w_id('replay'))),
    'ERR:22023:request_key_required:%');
  perform pg_temp.t3802w_like('W1-5', 'bulk create without a key',
    pg_temp.t3802w_as('growth', $q$select public.crm_records_bulk_create('hosts', '[{"name": "No Key"}]'::jsonb, '')::text$q$),
    'ERR:22023:request_key_required:%');
  perform pg_temp.t3802w_check('W1-5', 'nothing called No Key or Key Reuse exists',
    (select count(*)::text from public.crm_records where name in ('No Key', 'Key Reuse', 'Something Else')), '0');
end;
$w5$;

-- ---------------------------------------------------------------------------
-- W1-6 — bulk create.
-- ---------------------------------------------------------------------------
do $w6$
declare
  v_items jsonb;
  r text;
  r2 text;
  v_n int;
  v_audit int;
  v_before text;
begin
  -- 45 new names, 3 duplicates (two of a record that exists, one repeated
  -- inside this request), 2 invalid. 50 in all.
  select jsonb_agg(x.item order by x.ord) into v_items from (
    select g as ord, jsonb_build_object('name', 'Bulk Host ' || lpad(g::text, 2, '0'), 'icp', 'venue_gallery') as item
      from generate_series(1, 45) g
    union all select 46, '{"name": "palm court kitchen"}'::jsonb
    union all select 47, '{"name": "@PalmCourtKitchen", "source": "instagram"}'::jsonb
    union all select 48, '{"name": "BULK-HOST 01"}'::jsonb
    union all select 49, '{"name": "   "}'::jsonb
    union all select 50, '{"name": "Bulk Bad ICP", "icp": "ambassador"}'::jsonb
  ) x;
  select count(*) into v_n from public.crm_records;
  v_audit := pg_temp.t3802w_audit();

  r := pg_temp.t3802w_as('partner', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w16-bulk-0001')::text$q$, v_items::text));
  perform pg_temp.t3802w_check('W1-6', '50 items: 45 created, 3 skipped, 2 invalid',
    jsonb_array_length(pg_temp.t3802w_jb(r) -> 'created') || '/' || jsonb_array_length(pg_temp.t3802w_jb(r) -> 'skipped') || '/' || jsonb_array_length(pg_temp.t3802w_jb(r) -> 'invalid'),
    '45/3/2');
  perform pg_temp.t3802w_check('W1-6', '45 records were written', (select (count(*) - v_n)::text from public.crm_records), '45');
  perform pg_temp.t3802w_check('W1-6', 'skipped items say which and why',
    (select string_agg((s->>'index') || ':' || (s->>'reason') || ':' || (s #>> '{existing,name}'), ',' order by (s->>'index')::int)
       from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'skipped') s),
    '45:duplicate:Palm Court Kitchen,46:duplicate:Palm Court Kitchen,47:duplicate:Bulk Host 01');
  perform pg_temp.t3802w_check('W1-6', 'invalid items say which and why',
    (select string_agg((s->>'index') || ':' || split_part(s->>'error', ':', 1), ',' order by (s->>'index')::int)
       from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'invalid') s),
    '48:invalid_name,49:invalid_icp');
  perform pg_temp.t3802w_check('W1-6', 'an invalid item explains itself',
    pg_temp.t3802w_jb(r) #>> '{invalid,1,error}',
    'invalid_icp: ambassador is not an ICP for hosts. Use one of: restaurant_bar, venue_gallery, event_organizer, community_host, trip_stay_host, experience_host, partner_org.');
  perform pg_temp.t3802w_check('W1-6', 'created items keep their position and are owned by the sender',
    (pg_temp.t3802w_jb(r) #>> '{created,0,index}') || '/' || (pg_temp.t3802w_jb(r) #>> '{created,44,index}') || '/' || (pg_temp.t3802w_jb(r) #>> '{created,44,record,name}')
      || '/' || (pg_temp.t3802w_jb(r) #>> '{created,44,record,owners}') || '/' || (pg_temp.t3802w_jb(r) #>> '{created,44,record,icp}'),
    '0/44/Bulk Host 45/["issue3802w-partner@test.local"]/venue_gallery');
  perform pg_temp.t3802w_check('W1-10', 'bulk: one summary audit row plus one per record',
    (pg_temp.t3802w_audit() - v_audit)::text, '46');
  perform pg_temp.t3802w_check('W1-10', 'bulk: the summary row carries the three counts',
    (select (metadata->>'created') || '/' || (metadata->>'skipped') || '/' || (metadata->>'invalid') || '/' || admin_email
       from public.admin_audit_log where action = 'crm.bulk_create' and target_id = 'hosts'
       order by created_at desc limit 1),
    '45/3/2/issue3802w-partner@test.local');

  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  r2 := pg_temp.t3802w_as('partner', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w16-bulk-0001')::text$q$, v_items::text));
  perform pg_temp.t3802w_check('W1-6', 'a repeated bulk request returns the first answer',
    pg_temp.t3802w_get(r2, 'replayed') || '/' || ((pg_temp.t3802w_jb(r2) - 'replayed') = pg_temp.t3802w_jb(r))::text, 'true/true');
  perform pg_temp.t3802w_check('W1-6', 'a repeated bulk request wrote nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-10', 'a repeated bulk request wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  -- 51 items.
  select jsonb_agg(jsonb_build_object('name', 'Too Many ' || g)) into v_items from generate_series(1, 51) g;
  perform pg_temp.t3802w_check('W1-6', '51 items are refused',
    pg_temp.t3802w_as('partner', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w16-bulk-0002')::text$q$, v_items::text)),
    'ERR:22023:too_many: Send at most 50 records in one request.');
  perform pg_temp.t3802w_check('W1-6', 'and none of the 51 was written',
    (select count(*)::text from public.crm_records where name like 'Too Many %'), '0');
  perform pg_temp.t3802w_like('W1-6', 'an empty list is refused',
    pg_temp.t3802w_as('partner', $q$select public.crm_records_bulk_create('hosts', '[]'::jsonb, 'w16-bulk-0003')::text$q$), 'ERR:22023:invalid_items:%');
  perform pg_temp.t3802w_like('W1-6', 'something that is not a list is refused',
    pg_temp.t3802w_as('partner', $q$select public.crm_records_bulk_create('hosts', '{"name": "x"}'::jsonb, 'w16-bulk-0004')::text$q$), 'ERR:22023:invalid_items:%');
  perform pg_temp.t3802w_like('W1-6', 'an unknown pipeline is refused',
    pg_temp.t3802w_as('partner', $q$select public.crm_records_bulk_create('venues', '[{"name": "x"}]'::jsonb, 'w16-bulk-0005')::text$q$), 'ERR:22023:invalid_pipeline:%');
  -- One item that is not an object does not stop the others.
  r := pg_temp.t3802w_as('partner', $q$select public.crm_records_bulk_create('creators', '[{"name": "@bulkone"}, "just text", {"name": "@bulktwo", "stage": "booked"}]'::jsonb, 'w16-bulk-0006')::text$q$);
  perform pg_temp.t3802w_check('W1-6', 'a bad item never stops the rest',
    jsonb_array_length(pg_temp.t3802w_jb(r) -> 'created') || '/' || jsonb_array_length(pg_temp.t3802w_jb(r) -> 'invalid') || '/'
      || split_part(pg_temp.t3802w_jb(r) #>> '{invalid,0,error}', ':', 1) || '/' || split_part(pg_temp.t3802w_jb(r) #>> '{invalid,1,error}', ':', 1),
    '1/2/invalid_fields/unknown_field');
end;
$w6$;

-- ---------------------------------------------------------------------------
-- Field validation (shared by create, bulk create and update).
-- ---------------------------------------------------------------------------
do $fields$
declare
  r text;
  f record;
begin
  r := pg_temp.t3802w_make('full', 'growth', 'hosts', format(
    '{"name": " Full   Host ", "icp": "event_organizer", "region_id": "38020000-0000-4000-c200-000000000001", "contact": " Ada · ada@example.com ", "channel": "whatsapp", "source": "referral", "next_action": "Send deck", "due_on": "2026-10-31", "place_pool_id": "38020000-0000-4000-c500-000000000001", "owners": ["ISSUE3802W-partner@test.local ", "issue3802w-growth@test.local", "issue3802w-partner@test.local"]}'));
  perform pg_temp.t3802w_check('W1-4', 'create stores every field, tidied',
    concat_ws('|', pg_temp.t3802w_get(r, 'record', 'name'), pg_temp.t3802w_get(r, 'record', 'icp'), pg_temp.t3802w_get(r, 'record', 'region_id'),
      pg_temp.t3802w_get(r, 'record', 'contact'), pg_temp.t3802w_get(r, 'record', 'channel'), pg_temp.t3802w_get(r, 'record', 'source'),
      pg_temp.t3802w_get(r, 'record', 'next_action'), pg_temp.t3802w_get(r, 'record', 'due_on'), pg_temp.t3802w_get(r, 'record', 'place_name'),
      pg_temp.t3802w_get(r, 'record', 'owners'), pg_temp.t3802w_get(r, 'record', 'stage')),
    -- [TEST-MOD #4847 M29] a host card is a person: the person in "contact" (Ada) is the title; the typed name is the business.
    'Ada|event_organizer|38020000-0000-4000-c200-000000000001|Ada|whatsapp|referral|Send deck|2026-10-31|Issue3802w Palm Place|["issue3802w-growth@test.local", "issue3802w-partner@test.local"]|prospect');
  perform pg_temp.t3802w_check('W1-4', '[TEST-MOD #4847 M29] the typed name is kept as the business', pg_temp.t3802w_get(r, 'record', 'business_name'), 'Full Host');
  r := pg_temp.t3802w_make('unowned', 'growth', 'hosts', '{"name": "Unassigned Host", "owners": []}');
  perform pg_temp.t3802w_check('W1-4', 'an empty owners list means unassigned', pg_temp.t3802w_get(r, 'record', 'owners'), '[]');

  for f in
    select * from (values
      ('hosts',    '{"name": "V1", "stage": "live"}',                         'ERR:22023:unknown_field:%'),
      ('hosts',    '{"name": "V2", "icp": "ambassador"}',                     'ERR:22023:invalid_icp:%'),
      ('hosts',    '{"name": "V3", "region_id": "38020000-0000-4000-cfff-00000000dead"}', 'ERR:22023:invalid_region:%'),
      ('hosts',    '{"name": "V4", "region_id": "not-a-uuid"}',               'ERR:22023:invalid_region:%'),
      ('hosts',    '{"name": "V5", "channel": "fax"}',                        'ERR:22023:invalid_channel: fax is not a known channel. Use one of: email, whatsapp, instagram_dm, tiktok_dm, phone, in_person.'),
      ('hosts',    '{"name": "V6", "source": "billboard"}',                   'ERR:22023:invalid_source:%'),
      ('hosts',    '{"name": "V7", "due_on": "31/10/2026"}',                  'ERR:22023:invalid_due_on:%'),
      ('hosts',    '{"name": "V8", "due_on": "2026-13-45"}',                  'ERR:22023:invalid_due_on:%'),
      ('hosts',    '{"name": "V9", "brand_id": "38020000-0000-4000-c100-000000000003"}', 'ERR:22023:invalid_brand:%'),
      ('hosts',    '{"name": "V10", "brand_id": "38020000-0000-4000-cfff-00000000dead"}', 'ERR:22023:invalid_brand:%'),
      ('hosts',    '{"name": "V11", "place_pool_id": "38020000-0000-4000-cfff-00000000dead"}', 'ERR:22023:invalid_place:%'),
      ('hosts',    '{"name": "V12", "followers": 10}',                        'ERR:22023:field_not_for_pipeline: "followers" only applies to Creators. Leave it out for a host.'),
      ('hosts',    '{"name": "V13", "agreement": "signed"}',                  'ERR:22023:field_not_for_pipeline:%'),
      ('creators', '{"name": "V14", "brand_id": "38020000-0000-4000-c100-000000000001"}', 'ERR:22023:field_not_for_pipeline: "brand_id" only applies to Hosts. Leave it out for a creator.'),
      ('creators', '{"name": "V15", "followers": -1}',                        'ERR:22023:invalid_followers:%'),
      ('creators', '{"name": "V16", "followers": "lots"}',                    'ERR:22023:invalid_followers:%'),
      ('creators', '{"name": "V17", "agreement": "verbal"}',                  'ERR:22023:invalid_agreement:%'),
      ('creators', '{"name": "V18", "icp": "restaurant_bar"}',                'ERR:22023:invalid_icp:%'),
      ('hosts',    '{"icp": "restaurant_bar"}',                               'ERR:22023:invalid_name:%'),
      ('hosts',    '{"name": ["a", "b"]}',                                    'ERR:22023:invalid_value:%'),
      ('hosts',    '{"name": "V21", "owners": ["nobody@test.local"]}',        'ERR:22023:unknown_owner: nobody@test.local is not on the team.%'),
      ('hosts',    '{"name": "V22", "owners": ["issue3802w-revoked@test.local"]}', 'ERR:22023:unknown_owner:%'),
      ('hosts',    '{"name": "V23", "owners": "issue3802w-growth@test.local"}', 'ERR:22023:invalid_owners:%'),
      ('venues',   '{"name": "V24"}',                                         'ERR:22023:invalid_pipeline:%')
    ) as v(pipeline, fields, want)
  loop
    perform pg_temp.t3802w_like('W1-4', 'create refuses ' || f.fields,
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_create(%L, %L::jsonb, %L)::text$q$, f.pipeline, f.fields, 'wf-' || md5(f.fields))),
      f.want);
  end loop;
  perform pg_temp.t3802w_like('W1-4', 'a 161-character name is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('hosts', %L::jsonb, 'wf-long-name-1')::text$q$, json_build_object('name', repeat('n', 161))::text)),
    'ERR:22023:invalid_name:%');
  perform pg_temp.t3802w_check('W1-4', 'no refused create left a record',
    (select count(*)::text from public.crm_records where name ~ '^V[0-9]+$' or name like 'nnnn%'), '0');

  -- Update: patch, clear, no change, unknown key.
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"contact": "", "channel": null, "due_on": "2026-11-05", "icp": "partner_org"}'::jsonb)::text$q$, pg_temp.t3802w_id('full')));
  perform pg_temp.t3802w_check('W1-4', 'update patches and clears',
    concat_ws('|', pg_temp.t3802w_get(r, 'changed'), coalesce(pg_temp.t3802w_get(r, 'record', 'contact'), '<null>'),
      coalesce(pg_temp.t3802w_get(r, 'record', 'channel'), '<null>'), pg_temp.t3802w_get(r, 'record', 'due_on'),
      pg_temp.t3802w_get(r, 'record', 'icp'), pg_temp.t3802w_get(r, 'record', 'source')),
    'true|<null>|<null>|2026-11-05|partner_org|referral');
  perform pg_temp.t3802w_check('W1-10', 'update audit row holds only the changed keys, before and after',
    (select (metadata->'before')::text || ' -> ' || (metadata->'after')::text || ' by ' || admin_email
       from public.admin_audit_log where action = 'crm.record_update' and target_id = pg_temp.t3802w_id('full')
       order by created_at desc limit 1),
    -- [TEST-MOD #4847 M29] the card's contact is its person (Ada).
    '{"icp": "event_organizer", "due_on": "2026-10-31", "channel": "whatsapp", "contact": "Ada"} -> {"icp": "partner_org", "due_on": "2026-11-05", "channel": null, "contact": null} by issue3802w-partner@test.local');
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"place_pool_id": null}'::jsonb)::text$q$, pg_temp.t3802w_id('full')));
  perform pg_temp.t3802w_check('W1-4', 'update removes the place link',
    pg_temp.t3802w_get(r, 'changed') || '/' || coalesce(pg_temp.t3802w_get(r, 'record', 'place_pool_id'), '<none>') || '/' || coalesce(pg_temp.t3802w_get(r, 'record', 'place_name'), '<none>'),
    'true/<none>/<none>');
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"place_pool_id": "38020000-0000-4000-c500-000000000001"}'::jsonb)::text$q$, pg_temp.t3802w_id('full')));
  perform pg_temp.t3802w_check('W1-4', 'update sets the place link, and says so in the audit row',
    pg_temp.t3802w_get(r, 'record', 'place_pool_id') || '/' || pg_temp.t3802w_get(r, 'record', 'place_name') || '/'
      || (select (metadata->'before')::text || ' -> ' || (metadata->'after')::text from public.admin_audit_log
           where action = 'crm.record_update' and target_id = pg_temp.t3802w_id('full') order by created_at desc limit 1),
    '38020000-0000-4000-c500-000000000001/Issue3802w Palm Place/{"place_pool_id": null} -> {"place_pool_id": "38020000-0000-4000-c500-000000000001"}');
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"place_pool_id": "38020000-0000-4000-c500-000000000001"}'::jsonb)::text$q$, pg_temp.t3802w_id('full')));
  perform pg_temp.t3802w_check('W1-4', 'the same place link again changes nothing', pg_temp.t3802w_get(r, 'changed'), 'false');
  perform pg_temp.t3802w_check('W1-4', 'update refuses stage',
    pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"stage": "live"}'::jsonb)::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:unknown_field: "stage" cannot be changed here. Use crm_record_move_stage for stage and crm_record_set_owners for owners.');
  perform pg_temp.t3802w_like('W1-4', 'update refuses owners',
    pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"owners": []}'::jsonb)::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:unknown_field: "owners" cannot be changed here.%');
  perform pg_temp.t3802w_like('W1-4', 'update refuses an internal column',
    pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"deleted_at": null, "went_live_at": "2026-01-01", "beta_lead_id": null}'::jsonb)::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:unknown_field:%');
  perform pg_temp.t3802w_like('W1-4', 'update cannot blank the name',
    pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"name": ""}'::jsonb)::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:invalid_name:%');
  perform pg_temp.t3802w_like('W1-4', 'update of a record that is not there',
    pg_temp.t3802w_as('partner', $q$select public.crm_record_update('38020000-0000-4000-cfff-000000000009', '{"contact": "x"}'::jsonb)::text$q$),
    'ERR:P0002:not_found:%');

  -- Owners.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_set_owners(%L, array[' Issue3802W-Admin@test.local', 'issue3802w-invited@test.local', 'issue3802w-admin@test.local'])::text$q$, pg_temp.t3802w_id('full')));
  perform pg_temp.t3802w_check('W1-4', 'owners are replaced, normalised and de-duplicated',
    pg_temp.t3802w_get(r, 'changed') || '/' || pg_temp.t3802w_get(r, 'record', 'owners'),
    'true/["issue3802w-admin@test.local", "issue3802w-invited@test.local"]');
  perform pg_temp.t3802w_check('W1-10', 'owners audit row has before and after',
    (select (metadata->'before')::text || ' -> ' || (metadata->'after')::text
       from public.admin_audit_log where action = 'crm.owners_set' and target_id = pg_temp.t3802w_id('full')
       order by created_at desc limit 1),
    '["issue3802w-growth@test.local", "issue3802w-partner@test.local"] -> ["issue3802w-admin@test.local", "issue3802w-invited@test.local"]');
  perform pg_temp.t3802w_like('W1-4', 'an owner who is not on the team is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_set_owners(%L, array['issue3802w-consumer@test.local'])::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:unknown_owner: issue3802w-consumer@test.local is not on the team.%');
  perform pg_temp.t3802w_like('W1-4', 'more than 10 owners is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_set_owners(%L, (select array_agg('p' || g || '@test.local') from generate_series(1, 11) g))::text$q$, pg_temp.t3802w_id('full'))),
    'ERR:22023:too_many_owners:%');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_set_owners(%L, null)::text$q$, pg_temp.t3802w_id('full')));
  -- [TEST-MOD-APPROVED #3980] #3980 R9 / proof fix P2-5: a card that has
  -- owners keeps at least one, like a work card; clearing every owner is
  -- refused in plain words and the owners stay (a card with none stays valid).
  perform pg_temp.t3802w_check('W1-4', 'no owners means unassigned',
    split_part(r, ':', 3) || '/' || (select count(*)::text from public.crm_record_owners o where o.record_id = pg_temp.t3802w_id('full')::uuid),
    'last_owner/2');
end;
$fields$;

-- ---------------------------------------------------------------------------
-- W1-7 — stage rules.
-- ---------------------------------------------------------------------------
do $w7$
declare
  r text;
  v_id text;
  v_cid text;
begin
  r := pg_temp.t3802w_make('stage', 'growth', 'hosts', '{"name": "Stage Rules Host"}');
  v_id := pg_temp.t3802w_id('stage');
  perform pg_temp.t3802w_check('W1-7', 'a stage of the other pipeline is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'booked')::text$q$, v_id)),
    'ERR:22023:invalid_stage: booked is not a stage of hosts. Use one of: prospect, contacted, meeting, demo_held, setup, live, first_sale, selling, lost.');  -- [TEST-MOD #4847] the spec'd value
  perform pg_temp.t3802w_like('W1-7', 'no stage at all is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, null)::text$q$, v_id)), 'ERR:22023:invalid_stage:%');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'prospect')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-7', 'moving to the same stage changes nothing',
    pg_temp.t3802w_get(r, 'changed') || '/' || coalesce(pg_temp.t3802w_get(r, 'activity_id'), '<none>'), 'false/<none>');
  perform pg_temp.t3802w_check('W1-7', 'a person can never set Live',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'live')::text$q$, v_id)),
    'ERR:22023:stage_sets_itself: Live sets itself when the linked brand has a public listing. Move the card to Setting up and link the brand instead.');  -- [TEST-MOD #4847] the spec'd value
  perform pg_temp.t3802w_check('W1-7', 'nor can the owner',
    left(pg_temp.t3802w_as('owner', format($q$select public.crm_record_move_stage(%L, 'live', 'please')::text$q$, v_id)), 27),
    'ERR:22023:stage_sets_itself');
  perform pg_temp.t3802w_check('W1-7', 'Lost without a reason is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost')::text$q$, v_id)),
    'ERR:22023:reason_required: Add one line saying why, so the next person knows.');
  perform pg_temp.t3802w_like('W1-7', 'Lost with only spaces is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', '   ')::text$q$, v_id)), 'ERR:22023:reason_required:%');
  perform pg_temp.t3802w_like('W1-7', 'Lost with a 301-character reason is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', repeat('x', 301))::text$q$, v_id)), 'ERR:22023:reason_required:%');
  perform pg_temp.t3802w_check('W1-7', 'still in Prospect after every refusal',
    (select stage || '/' || coalesce(stage_reason, '<none>') from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'prospect/<none>');

  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'meeting', 'not a terminal stage')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-7', 'a normal move stores no reason',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || coalesce(pg_temp.t3802w_get(r, 'record', 'stage_reason'), '<none>'), 'meeting/<none>');
  perform pg_temp.t3802w_check('W1-7', 'the move is logged with both stages',
    (select from_stage || '>' || to_stage || '/' || actor_email || '/' || coalesce(body, '<none>')
       from public.crm_activity where id = pg_temp.t3802w_uuid(pg_temp.t3802w_get(r, 'activity_id'))),
    'prospect>meeting/issue3802w-growth@test.local/<none>');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', '  Closed for the season  ')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-7', 'Lost with a reason stores it',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || pg_temp.t3802w_get(r, 'record', 'stage_reason'), 'lost/Closed for the season');
  perform pg_temp.t3802w_check('W1-7', 'and logs it',
    (select from_stage || '>' || to_stage || '/' || body from public.crm_activity where id = pg_temp.t3802w_uuid(pg_temp.t3802w_get(r, 'activity_id'))),
    'meeting>lost/Closed for the season');
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-7', 'moving out of Lost clears the reason',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || coalesce(pg_temp.t3802w_get(r, 'record', 'stage_reason'), '<none>'), 'contacted/<none>');
  perform pg_temp.t3802w_like('W1-7', 'moving a record that is not there',
    pg_temp.t3802w_as('partner', $q$select public.crm_record_move_stage('38020000-0000-4000-cfff-000000000009', 'contacted')::text$q$), 'ERR:P0002:not_found:%');

  -- Creators: Booked needs the agreement marked signed.
  r := pg_temp.t3802w_make('creator', 'growth', 'creators', '{"name": "@stagecreator", "followers": 12000, "agreement": "sent", "rate": "$200 a post"}');
  v_cid := pg_temp.t3802w_id('creator');
  perform pg_temp.t3802w_check('W1-7', 'a creator keeps its deal fields',
    pg_temp.t3802w_get(r, 'record', 'followers') || '/' || pg_temp.t3802w_get(r, 'record', 'agreement') || '/' || pg_temp.t3802w_get(r, 'record', 'rate')
      || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), '12000/sent/$200 a post/identified');
  perform pg_temp.t3802w_check('W1-7', 'Booked without a signed agreement is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'booked')::text$q$, v_cid)),
    'ERR:22023:agreement_required: Mark the agreement as signed before moving to Booked.');
  perform pg_temp.t3802w_like('W1-7', 'a host stage is not a creator stage',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'onboarded')::text$q$, v_cid)), 'ERR:22023:invalid_stage:%');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "signed"}'::jsonb)::text$q$, v_cid));
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'booked')::text$q$, v_cid));
  perform pg_temp.t3802w_check('W1-7', 'Booked with a signed agreement is allowed', pg_temp.t3802w_get(r, 'record', 'stage'), 'booked');
  perform pg_temp.t3802w_like('W1-7', 'Passed without a reason is refused',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'passed')::text$q$, v_cid)), 'ERR:22023:reason_required:%');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'passed', 'Rate too high')::text$q$, v_cid));
  perform pg_temp.t3802w_check('W1-7', 'Passed with a reason stores it',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || pg_temp.t3802w_get(r, 'record', 'stage_reason'), 'passed/Rate too high');

  -- The table agrees, for a writer that skips the functions.
  perform pg_temp.t3802w_like('W1-7', 'the table refuses Lost without a reason',
    pg_temp.t3802w_as('postgres', format($q$with x as (update public.crm_records set stage = 'lost', stage_reason = null where id = %L returning 1) select count(*)::text from x$q$, v_id)),
    'ERR:23514:%crm_records_reason_check%');
  perform pg_temp.t3802w_like('W1-7', 'the table refuses a reason on a stage that is not terminal',
    pg_temp.t3802w_as('postgres', format($q$with x as (update public.crm_records set stage_reason = 'why' where id = %L returning 1) select count(*)::text from x$q$, v_id)),
    'ERR:23514:%crm_records_reason_check%');
  perform pg_temp.t3802w_like('W1-7', 'the table refuses a creator stage on a host',
    pg_temp.t3802w_as('postgres', format($q$with x as (update public.crm_records set stage = 'booked' where id = %L returning 1) select count(*)::text from x$q$, v_id)),
    'ERR:23514:invalid_stage: booked is not a stage of hosts. Use one of: prospect, contacted, meeting, demo_held, setup, live, first_sale, selling, lost.');  -- [TEST-MOD #4847] the spec'd value
  perform pg_temp.t3802w_like('W1-7', 'the table refuses a brand on a creator',
    pg_temp.t3802w_as('postgres', format($q$with x as (update public.crm_records set brand_id = '38020000-0000-4000-c100-000000000001' where id = %L returning 1) select count(*)::text from x$q$, v_cid)),
    'ERR:23514:%crm_records_host_only%');
end;
$w7$;

-- ---------------------------------------------------------------------------
-- W1-8 — Live sets itself from the linked brand's public listing.
-- ---------------------------------------------------------------------------
do $w8$
declare
  r text;
  v_q text;
  v_l text;
  v_lost text;
  v_un text;
  v_venue text;
  v_audit int;
  v_before text;
begin
  perform pg_temp.t3802w_check('W1-8', 'what counts as a public listing',
    concat_ws(',', public.crm_brand_is_live('38020000-0000-4000-c100-000000000001')::text,
      public.crm_brand_is_live('38020000-0000-4000-c100-000000000002')::text,
      public.crm_brand_is_live('38020000-0000-4000-c100-000000000003')::text,
      public.crm_brand_is_live('38020000-0000-4000-c100-000000000006')::text,
      public.crm_brand_is_live('38020000-0000-4000-cfff-00000000dead')::text,
      public.crm_brand_is_live(null)::text),
    'true,false,false,true,false,false');

  -- Linking a brand with no listing moves a Prospect to Onboarded.
  r := pg_temp.t3802w_make('quiet', 'growth', 'hosts', '{"name": "Quiet Host"}');
  v_q := pg_temp.t3802w_id('quiet');
  v_audit := pg_temp.t3802w_audit();
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": "38020000-0000-4000-c100-000000000002"}'::jsonb)::text$q$, v_q));
  -- [TEST-MOD #4847] dropped "linking a brand moves Prospect to Onboarded": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "with a system log line": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "the link wrote one audit row, with the move noted": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-8', 'the record view shows the brand has no listing yet',
    -- [TEST-MOD #4847] M27: links is the list of every brand and place; the main brand is its first brand.
    (select jsonb_build_object('id', e->'target_id', 'name', e->'name', 'slug', e->'slug', 'is_live', e->'is_live')::text
       from jsonb_array_elements(pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_get(%L)::text$q$, v_q)), 'links')::jsonb) e
      where e->>'kind' = 'brand' and (e->>'is_main')::boolean),
    '{"id": "38020000-0000-4000-c100-000000000002", "name": "Issue3802w Quiet Brand", "slug": "issue3802w-quiet-brand", "is_live": false}');

  -- Nothing to promote yet. Run the way the schedule runs it: no signed-in
  -- person, no request claims.
  perform pg_temp.t3802w_check('W1-8', 'the scheduled run promotes nothing while there is no listing',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '0');

  -- The brand publishes its first event.
  set local session_replication_role = replica;
  insert into public.events (id, brand_id, title, slug, visibility, status) values
    ('38020000-0000-4000-c400-000000000002', '38020000-0000-4000-c100-000000000002', 'Issue3802w first listing', 'issue3802w-first-listing', 'public', 'live');
  set local session_replication_role = origin;
  v_audit := pg_temp.t3802w_audit();
  perform pg_temp.t3802w_check('W1-8', 'the scheduled run promotes the host once',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '1');
  perform pg_temp.t3802w_check('W1-8', 'the host is Live, with the time it went live',
    (select stage || '/' || (went_live_at is not null)::text || '/' || updated_by from public.crm_records where id = pg_temp.t3802w_uuid(v_q)), 'live/true/system');
  -- [TEST-MOD #4847] dropped "with one system log line for Live": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "and one audit row by the system": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  perform pg_temp.t3802w_check('W1-8', 'a second run promotes nothing',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '0');
  perform pg_temp.t3802w_check('W1-8', 'a second run as the service role promotes nothing either',
    pg_temp.t3802w_as('service', $q$select public.crm_reconcile_live()::text$q$), '0');
  perform pg_temp.t3802w_check('W1-8', 'a second run wrote nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-10', 'a second run wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  -- A Live host only moves to Lost.
  perform pg_temp.t3802w_check('W1-7', 'a Live host cannot be moved back',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'onboarded')::text$q$, v_q)),
    'ERR:22023:stage_is_live: This host has a public listing, so it stays in Live. Mark it as lost if the relationship ended.');
  perform pg_temp.t3802w_like('W1-7', 'nor to the first stage',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_move_stage(%L, 'prospect')::text$q$, v_q)), 'ERR:22023:stage_is_live:%');
  perform pg_temp.t3802w_like('W1-7', 'Lost from Live still needs a reason',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost')::text$q$, v_q)), 'ERR:22023:reason_required:%');

  -- The listing ends: the host is not demoted.
  set local session_replication_role = replica;
  delete from public.events where id = '38020000-0000-4000-c400-000000000002';
  set local session_replication_role = origin;
  perform pg_temp.t3802w_check('W1-8', 'a host is not demoted when the listing ends',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$) || '/' || (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_q)), '0/live');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Stopped hosting')::text$q$, v_q));
  perform pg_temp.t3802w_check('W1-7', 'a Live host can be marked Lost', pg_temp.t3802w_get(r, 'record', 'stage'), 'lost');

  -- Linking a brand that already has a listing: Onboarded, then Live, at once.
  r := pg_temp.t3802w_make('linked', 'partner', 'hosts', '{"name": "Linked Host", "brand_id": "38020000-0000-4000-c100-000000000001"}');
  v_l := pg_temp.t3802w_id('linked');
  perform pg_temp.t3802w_check('W1-8', 'a host added with a live brand goes to Live at once',
    pg_temp.t3802w_get(r, 'moved_to') || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), 'live/live');
  -- [TEST-MOD #4847] dropped "through Onboarded, both by the system": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-8', 'a verified venue counts as a listing',
    pg_temp.t3802w_get(pg_temp.t3802w_make('venue', 'partner', 'hosts', '{"name": "Venue Host", "brand_id": "38020000-0000-4000-c100-000000000006"}'), 'record', 'stage'), 'live');

  -- A Lost host is never promoted.
  r := pg_temp.t3802w_make('losthost', 'growth', 'hosts', '{"name": "Lost Host"}');
  v_lost := pg_temp.t3802w_id('losthost');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Not interested')::text$q$, v_lost));
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": "38020000-0000-4000-c100-000000000001"}'::jsonb)::text$q$, v_lost));
  perform pg_temp.t3802w_check('W1-8', 'linking a live brand to a Lost host leaves it Lost',
    coalesce(pg_temp.t3802w_get(r, 'moved_to'), '<none>') || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), '<none>/lost');
  -- An unlinked host is never promoted; nor is a creator.
  r := pg_temp.t3802w_make('unlinked', 'growth', 'hosts', '{"name": "Unlinked Host"}');
  v_un := pg_temp.t3802w_id('unlinked');
  perform pg_temp.t3802w_check('W1-8', 'a full run leaves Lost and unlinked hosts alone',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$) || '/'
      || (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_lost)) || '/' || (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_un)),
    '0/lost/prospect');
  -- A host past Onboarded keeps its stage when a quiet brand is linked.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'meeting')::text$q$, v_un));
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": "38020000-0000-4000-c100-000000000004"}'::jsonb)::text$q$, v_un));
  -- [TEST-MOD #4847] dropped "a Meeting host linked to a quiet brand moves to Onboarded": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": null}'::jsonb)::text$q$, v_un));
  -- [TEST-MOD #4847] dropped "removing the link moves nothing": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- A deleted host is never promoted.
  r := pg_temp.t3802w_make('delhost', 'growth', 'hosts', '{"name": "Deleted Linked Host"}');
  r := pg_temp.t3802w_as('owner', format($q$select public.crm_record_delete(%L)::text$q$, pg_temp.t3802w_id('delhost')));
  update public.crm_records set brand_id = '38020000-0000-4000-c100-000000000001' where id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('delhost'));
  perform pg_temp.t3802w_check('W1-8', 'a deleted host is never promoted',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$) || '/' || (select stage from public.crm_records where id = pg_temp.t3802w_uuid(pg_temp.t3802w_id('delhost'))),
    '0/prospect');

  -- The scheduled run also clears request keys older than 30 days.
  insert into public.crm_request_keys (actor_email, request_key, fn, response, created_at) values
    ('issue3802w-growth@test.local', 'w18-old-key-0001', 'crm_record_create', '{}'::jsonb, now() - interval '31 days'),
    ('issue3802w-growth@test.local', 'w18-new-key-0001', 'crm_record_create', '{}'::jsonb, now() - interval '29 days');
  perform pg_temp.t3802w_as('postgres', format($q$select public.crm_reconcile_live(%L)::text$q$, v_un));
  perform pg_temp.t3802w_check('W1-8', 'a one-record run clears no keys',
    (select count(*)::text from public.crm_request_keys where request_key like 'w18-%'), '2');
  perform pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$);
  perform pg_temp.t3802w_check('W1-8', 'the scheduled run clears keys older than 30 days only',
    (select string_agg(request_key, ',') from public.crm_request_keys where request_key like 'w18-%'), 'w18-new-key-0001');
end;
$w8$;

-- ---------------------------------------------------------------------------
-- W1-9 — delete and restore are for owner and admin.
-- ---------------------------------------------------------------------------
do $w9$
declare
  r text;
  v_id text;
  v_who text;
  v_before text;
  v_audit int;
begin
  r := pg_temp.t3802w_make('del', 'growth', 'hosts', '{"name": "Delete Me Host", "owners": ["issue3802w-growth@test.local"]}');
  v_id := pg_temp.t3802w_id('del');
  v_before := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  -- #4255 (D3): a Founding partner is a full admin and may delete; growth may not.
  foreach v_who in array array['growth', 'growth2'] loop
    perform pg_temp.t3802w_check('W1-9', v_who || ' cannot delete, even their own record',
      pg_temp.t3802w_as(v_who, format($q$select public.crm_record_delete(%L)::text$q$, v_id)),
      'ERR:42501:forbidden: Only an owner or admin can delete. Mark it as lost instead.');
    perform pg_temp.t3802w_check('W1-9', v_who || ' cannot restore',
      pg_temp.t3802w_as(v_who, format($q$select public.crm_record_restore(%L)::text$q$, v_id)),
      'ERR:42501:forbidden: Only an owner or admin can restore a deleted record.');
  end loop;
  foreach v_who in array array['invited', 'revoked', 'consumer'] loop
    perform pg_temp.t3802w_like('W1-9', v_who || ' cannot delete',
      pg_temp.t3802w_as(v_who, format($q$select public.crm_record_delete(%L)::text$q$, v_id)), 'ERR:42501:forbidden:%');
  end loop;
  perform pg_temp.t3802w_check('W1-9', 'refused deletes changed nothing', pg_temp.t3802w_snapshot(), v_before);
  perform pg_temp.t3802w_check('W1-10', 'refused deletes wrote no audit row', pg_temp.t3802w_audit()::text, v_audit::text);

  r := pg_temp.t3802w_as('admin', format($q$select public.crm_record_delete(%L)::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-9', 'an admin deletes', pg_temp.t3802w_jb(r)::text,
    format('{"id": "%s", "name": "Delete Me Host", "changed": true, "pipeline": "hosts"}', v_id));
  perform pg_temp.t3802w_check('W1-9', 'the row is kept, marked deleted by them',
    (select deleted_by || '/' || (deleted_at is not null)::text from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'issue3802w-admin@test.local/true');
  perform pg_temp.t3802w_check('W1-10', 'delete wrote one audit row with name and pipeline',
    (pg_temp.t3802w_audit() - v_audit)::text || '/' || (select admin_email || '/' || (metadata->>'name') || '/' || (metadata->>'pipeline')
       from public.admin_audit_log where action = 'crm.record_delete' and target_id = v_id), '1/issue3802w-admin@test.local/Delete Me Host/hosts');
  perform pg_temp.t3802w_check('W1-9', 'deleting again changes nothing',
    pg_temp.t3802w_get(pg_temp.t3802w_as('owner', format($q$select public.crm_record_delete(%L)::text$q$, v_id)), 'changed'), 'false');
  perform pg_temp.t3802w_check('W1-10', 'deleting again wrote no audit row', (pg_temp.t3802w_audit() - v_audit)::text, '1');

  -- A deleted record is gone from every read and every write.
  perform pg_temp.t3802w_check('W1-9', 'gone from the list',
    (select count(*)::text from jsonb_array_elements(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_records_list('hosts')::text$q$)) -> 'records') x where x->>'id' = v_id), '0');
  perform pg_temp.t3802w_like('W1-9', 'gone from get',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_get(%L)::text$q$, v_id)), 'ERR:P0002:not_found:%');
  perform pg_temp.t3802w_check('W1-9', 'gone from the duplicate check',
    pg_temp.t3802w_as('growth', $q$select public.crm_duplicate_check('hosts', 'Delete Me Host')::text$q$), '{"exact": null, "similar": []}');
  perform pg_temp.t3802w_like('W1-9', 'cannot be edited',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_update(%L, '{"contact": "x"}'::jsonb)::text$q$, v_id)), 'ERR:P0002:not_found:%');
  perform pg_temp.t3802w_like('W1-9', 'cannot be moved',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id)), 'ERR:P0002:not_found:%');
  perform pg_temp.t3802w_like('W1-9', 'cannot be logged against',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "x"}'::jsonb, 'w19-log-0001')::text$q$, v_id)), 'ERR:P0002:not_found:%');
  perform pg_temp.t3802w_like('W1-9', 'cannot be given owners',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_set_owners(%L, array[]::text[])::text$q$, v_id)), 'ERR:P0002:not_found:%');

  r := pg_temp.t3802w_as('owner', format($q$select public.crm_record_restore(%L)::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-9', 'the owner restores it, as it was',
    pg_temp.t3802w_get(r, 'changed') || '/' || pg_temp.t3802w_get(r, 'record', 'name') || '/' || pg_temp.t3802w_get(r, 'record', 'owners'),
    'true/Delete Me Host/["issue3802w-growth@test.local"]');
  perform pg_temp.t3802w_check('W1-9', 'restoring again changes nothing',
    pg_temp.t3802w_get(pg_temp.t3802w_as('admin', format($q$select public.crm_record_restore(%L)::text$q$, v_id)), 'changed'), 'false');
  perform pg_temp.t3802w_check('W1-10', 'restore wrote one audit row',
    (pg_temp.t3802w_audit() - v_audit)::text || '/' || (select admin_email from public.admin_audit_log where action = 'crm.record_restore' and target_id = v_id),
    '2/issue3802w-owner@test.local');
  perform pg_temp.t3802w_check('W1-9', 'and it is back in the list',
    (select count(*)::text from jsonb_array_elements(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_records_list('hosts')::text$q$)) -> 'records') x where x->>'id' = v_id), '1');
end;
$w9$;

-- ---------------------------------------------------------------------------
-- W1-10 — one audit row per write, none for a call that changes nothing, and
-- what was said never reaches the audit log.
-- ---------------------------------------------------------------------------
do $w10$
declare
  r text;
  v_id text;
  v_a int;
  s record;
begin
  v_a := pg_temp.t3802w_audit();
  r := pg_temp.t3802w_make('audit', 'partner', 'creators', '{"name": "@auditcreator"}');
  v_id := pg_temp.t3802w_id('audit');
  perform pg_temp.t3802w_check('W1-10', 'create: +1', (pg_temp.t3802w_audit() - v_a)::text, '1');

  for s in
    select * from (values
      (1,  'update, real change',      format($q$select public.crm_record_update(%L, '{"contact": "dm only"}'::jsonb)::text$q$, v_id), 1, 'crm.record_update'),
      (2,  'update, same value',       format($q$select public.crm_record_update(%L, '{"contact": " dm only "}'::jsonb)::text$q$, v_id), 0, null),
      (3,  'update, nothing sent',     format($q$select public.crm_record_update(%L, '{}'::jsonb)::text$q$, v_id), 0, null),
      (4,  'move',                     format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id), 1, 'crm.stage_move'),
      (5,  'move to the same stage',   format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id), 0, null),
      (6,  'set owners',               format($q$select public.crm_record_set_owners(%L, array['issue3802w-growth@test.local'])::text$q$, v_id), 1, 'crm.owners_set'),
      (7,  'set the same owners',      format($q$select public.crm_record_set_owners(%L, array[' ISSUE3802W-growth@test.local'])::text$q$, v_id), 0, null),
      (8,  'log a note',               format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "W1-10-PRIVATE-WORDS said in confidence"}'::jsonb, 'w110-log-0001')::text$q$, v_id), 1, 'crm.log_add'),
      (9,  'log a touch',              format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "instagram_dm", "direction": "inbound", "body": "W1-10-PRIVATE-WORDS again", "message_ref": "W1-10-PRIVATE-REF", "reply_class": "question"}'::jsonb, 'w110-log-0002')::text$q$, v_id), 1, 'crm.log_add'),
      (10, 'a refused move',           format($q$select public.crm_record_move_stage(%L, 'passed')::text$q$, v_id), 0, null),
      (11, 'a refused update',         format($q$select public.crm_record_update(%L, '{"icp": "nope"}'::jsonb)::text$q$, v_id), 0, null)
    ) as v(ord, label, sql, want, action)
    order by 1
  loop
    v_a := pg_temp.t3802w_audit();
    r := pg_temp.t3802w_as('partner', s.sql);
    perform pg_temp.t3802w_check('W1-10', s.label || ': +' || s.want, (pg_temp.t3802w_audit() - v_a)::text, s.want::text);
    if s.want = 1 then
      perform pg_temp.t3802w_check('W1-10', s.label || ': the row names the person and the action',
        (select admin_email || '/' || action || '/' || target_type || '/' || (actor_uid = '38020000-0000-4000-c000-000000000004')::text
           from public.admin_audit_log where action like 'crm.%' and target_id = v_id order by created_at desc limit 1),
        'issue3802w-partner@test.local/' || s.action || '/crm_record/true');
    end if;
  end loop;

  perform pg_temp.t3802w_check('W1-10', 'what was said is in the log',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id) and body like '%W1-10-PRIVATE-WORDS%'), '2');
  perform pg_temp.t3802w_check('W1-10', 'and never in the audit log',
    (select count(*)::text from public.admin_audit_log where metadata::text like '%W1-10-PRIVATE-%' or coalesce(reason, '') like '%W1-10-PRIVATE-%'), '0');
  perform pg_temp.t3802w_check('W1-10', 'the touch audit row carries kind, channel and direction only',
    (select (metadata - 'activity_id')::text from public.admin_audit_log where action = 'crm.log_add' and target_id = v_id order by created_at desc limit 1),
    '{"kind": "touch", "channel": "instagram_dm", "direction": "inbound"}');
  perform pg_temp.t3802w_check('W1-10', 'every pipeline audit row names a real team member or the system',
    (select count(*)::text from public.admin_audit_log l
      where l.action like 'crm.%' and l.admin_email <> 'system'
        -- [TEST-MOD #4847] M20: a host or creator form makes a card by default, written by the forms router as
        -- forms@usemingla.com (an earlier suite in the lane leaves one), so that system writer is named too.
        and l.admin_email <> 'forms@usemingla.com'
        and not exists (select 1 from t3802w_people p where p.email = l.admin_email)), '0');
  perform pg_temp.t3802w_check('W1-10', 'no pipeline row was written by a person as the system',
    (select count(*)::text from public.admin_audit_log l where l.action like 'crm.%' and l.admin_email = 'system' and l.action <> 'crm.stage_auto_live'
       -- #4571 W4: the migration's grandfathering count and a booking that links itself are the system's own.
       and l.action not in ('crm.demo_rule_grandfathered', 'crm.demo_link')
       -- [TEST-MOD #4847 M29] the migration's one conversion row (host cards are people).
       and l.action <> 'crm.person_cards_convert'), '0');
end;
$w10$;

-- ---------------------------------------------------------------------------
-- W1-11 — touches and notes.
-- ---------------------------------------------------------------------------
do $w11$
declare
  r text;
  v_id text;
  v_n int;
  f record;
begin
  r := pg_temp.t3802w_make('touch', 'growth', 'hosts', '{"name": "Touch Host", "channel": "email"}');
  v_id := pg_temp.t3802w_id('touch');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "whatsapp", "direction": "outbound", "body": " Sent the intro. "}'::jsonb, 'w111-log-0001')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-11', 'an outbound touch',
    concat_ws('|', pg_temp.t3802w_get(r, 'activity', 'kind'), pg_temp.t3802w_get(r, 'activity', 'channel'), pg_temp.t3802w_get(r, 'activity', 'direction'),
      pg_temp.t3802w_get(r, 'activity', 'body'), pg_temp.t3802w_get(r, 'activity', 'actor_name'), coalesce(pg_temp.t3802w_get(r, 'activity', 'via'), '<person>'),
      pg_temp.t3802w_get(r, 'record', 'touch_count')),
    'touch|whatsapp|outbound|Sent the intro.|Issue3802w|<person>|2');  -- [TEST-MOD #4847] the spec'd value
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "instagram_dm", "direction": "inbound", "message_ref": "https://example.com/dm/42", "reply_class": "interested", "occurred_at": "2026-10-01T09:30:00Z"}'::jsonb, 'w111-log-0002')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-11', 'an inbound touch keeps each value in its own column',
    (select concat_ws('|', kind, channel, direction, message_ref, reply_class, coalesce(body, '<none>'), occurred_at at time zone 'UTC')
       from public.crm_activity where id = pg_temp.t3802w_uuid(pg_temp.t3802w_get(r, 'activity', 'id'))),
    'touch|instagram_dm|inbound|https://example.com/dm/42|interested|<none>|2026-10-01 09:30:00');
  perform pg_temp.t3802w_check('W1-11', 'the record counts its touches and knows the latest',
    pg_temp.t3802w_get(r, 'record', 'touch_count') || '/' || (pg_temp.t3802w_get(r, 'record', 'last_touch_at') is not null)::text, '3/true');  -- [TEST-MOD #4847] the spec'd value
  select count(*) into v_n from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id);

  for f in
    select * from (values
      ('a reply classification on a message you sent', '{"kind": "touch", "channel": "email", "direction": "outbound", "reply_class": "interested"}',
        'ERR:22023:invalid_reply_class: A reply classification only applies to a message they sent you.'),
      ('an unknown reply classification', '{"kind": "touch", "channel": "email", "direction": "inbound", "reply_class": "angry"}', 'ERR:22023:invalid_reply_class:%'),
      ('a touch without a channel',       '{"kind": "touch", "direction": "outbound"}', 'ERR:22023:invalid_channel:%'),
      ('a touch on an unknown channel',   '{"kind": "touch", "channel": "fax", "direction": "outbound"}', 'ERR:22023:invalid_channel:%'),
      ('a touch without a direction',     '{"kind": "touch", "channel": "email"}', 'ERR:22023:invalid_direction:%'),
      ('a touch with a wrong direction',  '{"kind": "touch", "channel": "email", "direction": "sideways"}', 'ERR:22023:invalid_direction:%'),
      ('a note without words',            '{"kind": "note"}', 'ERR:22023:invalid_body: Write what happened first.'),
      ('a note of only spaces',           '{"kind": "note", "body": "   "}', 'ERR:22023:invalid_body:%'),
      ('a note with a channel',           '{"kind": "note", "body": "x", "channel": "email"}', 'ERR:22023:field_not_for_kind:%'),
      ('an unknown kind',                 '{"kind": "call", "body": "x"}', 'ERR:22023:invalid_kind:%'),
      ('a stage move through the log',    '{"kind": "stage_move", "from_stage": "prospect", "to_stage": "live"}', 'ERR:22023:unknown_field:%'),
      ('no kind',                         '{"body": "x"}', 'ERR:22023:invalid_kind:%'),
      ('an unknown key',                  '{"kind": "note", "body": "x", "via": "agent"}', 'ERR:22023:unknown_field: "via" is not part of a log entry.%'),
      ('a claimed author',                '{"kind": "note", "body": "x", "actor_email": "issue3802w-owner@test.local"}', 'ERR:22023:unknown_field:%'),
      ('a time that is not a time',       '{"kind": "note", "body": "x", "occurred_at": "yesterday-ish"}', 'ERR:22023:invalid_occurred_at:%'),
      ('something that is not an object', '"just text"', 'ERR:22023:invalid_entry:%')
    ) as v(label, entry, want)
  loop
    perform pg_temp.t3802w_like('W1-11', 'log refuses ' || f.label,
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, %L)::text$q$, v_id, f.entry, 'w111-' || md5(f.entry))), f.want);
  end loop;
  perform pg_temp.t3802w_like('W1-11', 'log refuses a time more than 5 minutes ahead',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, 'w111-future-0001')::text$q$, v_id,
      json_build_object('kind', 'note', 'body', 'x', 'occurred_at', clock_timestamp() + interval '10 minutes')::text)),
    'ERR:22023:invalid_occurred_at: That time is in the future.%');
  perform pg_temp.t3802w_like('W1-11', 'log refuses 4001 characters',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, 'w111-long-0001')::text$q$, v_id,
      json_build_object('kind', 'note', 'body', repeat('x', 4001))::text)), 'ERR:22023:invalid_body:%');
  perform pg_temp.t3802w_check('W1-11', 'no refused entry was written',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id)), v_n::text);
  perform pg_temp.t3802w_check('W1-11', 'no refused entry kept its request key',
    (select count(*)::text from public.crm_request_keys where request_key like 'w111-%' and request_key not in ('w111-log-0001', 'w111-log-0002')), '0');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, 'w111-soon-0001')::text$q$, v_id,
    json_build_object('kind', 'note', 'body', 'clock skew', 'occurred_at', clock_timestamp() + interval '2 minutes')::text));
  perform pg_temp.t3802w_check('W1-11', 'a time two minutes ahead is accepted (clock skew)', pg_temp.t3802w_get(r, 'activity', 'body'), 'clock skew');

  -- The table agrees, for a writer that skips the function.
  perform pg_temp.t3802w_like('W1-11', 'the table refuses a reply classification on an outbound touch',
    pg_temp.t3802w_as('postgres', format($q$insert into public.crm_activity (record_id, kind, actor_email, channel, direction, reply_class) values (%L, 'touch', 'x@test.local', 'email', 'outbound', 'interested')$q$, v_id)),
    'ERR:23514:%crm_activity_reply_check%');
  perform pg_temp.t3802w_like('W1-11', 'the table refuses a note without words',
    pg_temp.t3802w_as('postgres', format($q$insert into public.crm_activity (record_id, kind, actor_email, body) values (%L, 'note', 'x@test.local', '  ')$q$, v_id)),
    'ERR:23514:%crm_activity_note_check%');
  perform pg_temp.t3802w_like('W1-11', 'the table refuses a touch without a direction',
    pg_temp.t3802w_as('postgres', format($q$insert into public.crm_activity (record_id, kind, actor_email, channel) values (%L, 'touch', 'x@test.local', 'email')$q$, v_id)),
    'ERR:23514:%crm_activity_touch_check%');
  perform pg_temp.t3802w_like('W1-11', 'the table refuses a line with no author that is not the system',
    pg_temp.t3802w_as('postgres', format($q$insert into public.crm_activity (record_id, kind, body) values (%L, 'note', 'anonymous')$q$, v_id)),
    'ERR:23514:%crm_activity_actor_check%');

  -- The record view lists the log newest first.
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_get(%L)::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-11', 'record view: log entry keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(r) #> '{activity,0}') k),
    -- #4571 W2: a call carries its outcome and length; every entry its stage_at.
    'actor_email,actor_name,body,channel,direction,duration_seconds,from_stage,id,kind,message_ref,occurred_at,outcome,reply_class,stage_at,to_stage,via');
  perform pg_temp.t3802w_check('W1-11', 'record view: newest first, the dated reply last but one',
    (select string_agg(coalesce(a->>'body', a->>'reply_class'), ' < ' order by o) from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'activity') with ordinality x(a, o)),
    -- [TEST-MOD #4847 M55] a first touch moves New lead to Reaching out on its proof (Seth's S8 rule: contacted means any
    -- channel), so the WhatsApp intro adds its stage move line after it.
    'clock skew < On proof: a first touch (a WhatsApp message sent) < Sent the intro. < Added to the pipeline. < interested');
  -- [TEST-MOD-APPROVED #3802] 2026-10-15: Wave 6 appends one safe,
  -- read-only imports key to record details; the record/list shapes stay exact.
  perform pg_temp.t3802w_check('W1-11', 'record view: top-level keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(r)) k), -- #4571 W3: and the record's files (the Work card files model).
    -- #4571 W4: a host's read carries its demos and its scheduler token.
    -- [TEST-MOD #4847] M27: the card's possible duplicates.
    'activity,demos,duplicates,files,imports,links,record,schedule_token,undoable_activity_id');
end;
$w11$;

-- ---------------------------------------------------------------------------
-- W1-13 — undo.
-- ---------------------------------------------------------------------------
do $w13$
declare
  r text;
  v_id text;
  v_act text;
  v_audit int;
  v_n int;
begin
  r := pg_temp.t3802w_make('undo', 'growth', 'hosts', '{"name": "Undo Host"}');
  v_id := pg_temp.t3802w_id('undo');

  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  perform pg_temp.t3802w_check('W1-13', 'the mover is offered the undo',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_get(%L)::text$q$, v_id)), 'undoable_activity_id'), v_act);
  perform pg_temp.t3802w_check('W1-13', 'nobody else is',
    coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth2', format($q$select public.crm_record_get(%L)::text$q$, v_id)), 'undoable_activity_id'), '<none>'), '<none>');
  perform pg_temp.t3802w_check('W1-13', 'another person cannot undo it',
    pg_temp.t3802w_as('growth2', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)),
    'ERR:22023:undo_expired: That move can no longer be undone. Move the card back by hand.');
  perform pg_temp.t3802w_like('W1-13', 'not even the owner',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_expired:%');
  perform pg_temp.t3802w_check('W1-13', 'still Contacted', (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'contacted');

  v_audit := pg_temp.t3802w_audit();
  select count(*) into v_n from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id);
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act));
  perform pg_temp.t3802w_check('W1-13', 'the mover undoes it',
    pg_temp.t3802w_get(r, 'changed') || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), 'true/prospect');
  perform pg_temp.t3802w_check('W1-13', 'the log line is gone',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id)) || '/' || (select count(*)::text from public.crm_activity where id = pg_temp.t3802w_uuid(v_act)),
    (v_n - 1)::text || '/0');
  perform pg_temp.t3802w_check('W1-10', 'undo wrote one audit row',
    (pg_temp.t3802w_audit() - v_audit)::text || '/' || (select admin_email || '/' || (metadata #>> '{before,stage}') || '>' || (metadata #>> '{after,stage}')
       from public.admin_audit_log where action = 'crm.stage_undo' and target_id = v_id), '1/issue3802w-growth@test.local/contacted>prospect');
  perform pg_temp.t3802w_like('W1-13', 'it cannot be undone twice',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_expired:%');

  -- After a later log entry.
  -- [TEST-MOD #4847] Replied, Onboarded and a Demo booked with no demo are refused now (M2), so this card moves
  -- between New lead and Reaching out.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "They called back."}'::jsonb, 'w113-log-0001')::text$q$, v_id));
  perform pg_temp.t3802w_like('W1-13', 'not after something else was logged',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_expired:%');
  perform pg_temp.t3802w_check('W1-13', 'and the record view no longer offers it',
    coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_get(%L)::text$q$, v_id)), 'undoable_activity_id'), '<none>'), '<none>');

  -- After a minute.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'prospect')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  -- (Every line of this card is aged together, so the move stays the newest.)
  update public.crm_activity set created_at = created_at - interval '61 seconds' where record_id = pg_temp.t3802w_uuid(v_id);
  perform pg_temp.t3802w_like('W1-13', 'not after a minute',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_expired:%');
  update public.crm_activity set created_at = created_at + interval '10 seconds' where record_id = pg_temp.t3802w_uuid(v_id);
  -- (51 seconds old now: still inside the window; the next case reuses it.)

  -- After the stage changed underneath it.
  update public.crm_records set stage = 'lost', stage_reason = 'x' where id = pg_temp.t3802w_uuid(v_id);
  perform pg_temp.t3802w_like('W1-13', 'not when the card has moved since',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_expired:%');
  update public.crm_records set stage = 'prospect', stage_reason = null where id = pg_temp.t3802w_uuid(v_id);
  perform pg_temp.t3802w_check('W1-13', 'inside the minute, with the stage as it was, it works',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'record', 'stage'), 'contacted');

  -- Undoing a move to Lost, and a move out of Lost.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Wrong number')::text$q$, v_id));
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, pg_temp.t3802w_get(r, 'activity_id')));
  perform pg_temp.t3802w_check('W1-13', 'undoing a move to Lost clears the reason',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || coalesce(pg_temp.t3802w_get(r, 'record', 'stage_reason'), '<none>'), 'contacted/<none>');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Wrong number')::text$q$, v_id));
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, v_id));
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, pg_temp.t3802w_get(r, 'activity_id')));
  perform pg_temp.t3802w_check('W1-13', 'undoing a move out of Lost puts the reason back',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || pg_temp.t3802w_get(r, 'record', 'stage_reason'), 'lost/Wrong number');

  -- Only stage moves can be undone, and only a person's.
  perform pg_temp.t3802w_like('W1-13', 'a note is not a move',
    pg_temp.t3802w_as('partner', format($q$select public.crm_record_undo_stage_move(%L)::text$q$,
      (select id from public.crm_activity where record_id = pg_temp.t3802w_uuid(v_id) and kind = 'note' limit 1))), 'ERR:22023:undo_expired:%');
  perform pg_temp.t3802w_like('W1-13', 'a system move cannot be undone by anyone',
    pg_temp.t3802w_as('owner', format($q$select public.crm_record_undo_stage_move(%L)::text$q$,
      (select id from public.crm_activity where via = 'system' and to_stage = 'live' order by created_at desc limit 1))), 'ERR:22023:undo_expired:%');
  perform pg_temp.t3802w_like('W1-13', 'no id at all',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_undo_stage_move(null)::text$q$), 'ERR:22023:undo_expired:%');
end;
$w13$;

-- ---------------------------------------------------------------------------
-- W1-14 — link search.
-- ---------------------------------------------------------------------------
do $w14$
declare
  r text;
begin
  r := pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', 'issue3802w live')::text$q$);
  perform pg_temp.t3802w_check('W1-14', 'brand rows carry exactly the named keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.t3802w_jb(r) #> '{results,0}') k), 'city,id,is_live,name,slug');
  perform pg_temp.t3802w_check('W1-14', 'a brand row',
    (pg_temp.t3802w_jb(r) #> '{results,0}')::text,
    '{"id": "38020000-0000-4000-c100-000000000001", "city": "Lagos", "name": "Issue3802w Live Brand", "slug": "issue3802w-live-brand", "is_live": true}');
  r := pg_temp.t3802w_as('growth', $q$select public.crm_link_search('place', 'issue3802w')::text$q$);
  perform pg_temp.t3802w_check('W1-14', 'place rows carry exactly the named keys, active places only',
    (pg_temp.t3802w_jb(r) -> 'results')::text, '[{"id": "38020000-0000-4000-c500-000000000001", "city": "Lagos", "name": "Issue3802w Palm Place"}]');
  perform pg_temp.t3802w_check('W1-14', 'a deleted brand is never offered',
    jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', 'Issue3802w Gone')::text$q$)) -> 'results')::text, '0');

  -- % and _ mean themselves.
  r := pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', '100% Fun')::text$q$);
  perform pg_temp.t3802w_check('W1-14', '% is searched for as typed',
    (select string_agg(x->>'name', ',') from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'results') x), 'Issue3802w 100% Fun_Co');
  r := pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', 'Fun_Co')::text$q$);
  perform pg_temp.t3802w_check('W1-14', '_ is searched for as typed',
    (select string_agg(x->>'name', ',') from jsonb_array_elements(pg_temp.t3802w_jb(r) -> 'results') x), 'Issue3802w 100% Fun_Co');
  perform pg_temp.t3802w_check('W1-14', 'a search of only wildcards finds nothing',
    jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', '%%')::text$q$)) -> 'results')::text
      || '/' || jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('place', '__')::text$q$)) -> 'results')::text,
    '0/0');
  perform pg_temp.t3802w_check('W1-14', 'a backslash is searched for as typed',
    jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', 'Fun\Co')::text$q$)) -> 'results')::text
      || '/' || jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', '100\')::text$q$)) -> 'results')::text,
    '0/0');
  perform pg_temp.t3802w_check('W1-14', 'one letter finds nothing',
    pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', ' i ')::text$q$), '{"kind": "brand", "results": []}');
  perform pg_temp.t3802w_check('W1-14', 'at most ten',
    jsonb_array_length(pg_temp.t3802w_jb(pg_temp.t3802w_as('growth', $q$select public.crm_link_search('brand', 'Issue3802w Limit Brand')::text$q$)) -> 'results')::text, '10');
  perform pg_temp.t3802w_like('W1-14', 'only brands and places can be searched',
    pg_temp.t3802w_as('growth', $q$select public.crm_link_search('users', 'seth')::text$q$), 'ERR:22023:invalid_kind:%');
end;
$w14$;

-- ---------------------------------------------------------------------------
-- W1-12 — catalog pins. A new writer, grant or policy must be added here
-- deliberately.
-- ---------------------------------------------------------------------------
-- [TEST-MOD-APPROVED #3802] 2026-10-15: Wave 6 adds the one closed
-- provenance summary reader and the two closed import-evidence tables to this
-- exact catalog. Existing privilege and mutation assertions are preserved.
do $w12$
declare
  c_client constant text[] := array[
    'crm_config()', 'crm_duplicate_check(text,text,uuid)', 'crm_link_search(text,text)',
    'crm_record_create(text,jsonb,text)', 'crm_record_delete(uuid)', 'crm_record_get(uuid)',
    'crm_record_log(uuid,jsonb,text)', 'crm_record_move_stage(uuid,text,text,text)', 'crm_record_restore(uuid)',
    'crm_record_set_owners(uuid,text[])', 'crm_record_undo_stage_move(uuid)', 'crm_record_update(uuid,jsonb)',
    'crm_records_bulk_create(text,jsonb,text)', 'crm_records_list(text)',
    /* [TEST-MOD #4847] M60: crm_beta_lead_to_host and crm_beta_leads_list retired */ 'crm_home_summary(date)',
    'crm_target_set(uuid,text,integer)', 'crm_team_summary(date)', 'crm_contact_check(text,jsonb)',
    -- #4571 W3: people on a record, its Work, My calls today, follower counts.
    'crm_record_set_people(uuid,text[],text[],timestamp with time zone)', 'crm_record_work(uuid)', 'crm_calls_queue(date)',
    'crm_identifier_set_followers(uuid,integer)',
    -- #4571 W4: Needs linking and a person's link decisions.
    'crm_demo_suggestions(uuid)', 'crm_demo_link(uuid,uuid,text)', /* [TEST-MOD #4847] M60: crm_demo_create_record retired */ 'crm_demo_not_a_host(uuid)',
    'crm_demo_unlink(uuid)', 'crm_demo_inbox()', 'crm_demo_inbox_count()',
    -- #4571 W6: archive and merge, the email log, the weekly numbers, the cadence.
    'crm_records_archived_list(text)', 'crm_record_archive(uuid,text)', 'crm_record_unarchive(uuid)', 'crm_record_merge(uuid,uuid,text)', 'crm_record_unmerge(uuid)', 'crm_record_merges_json(uuid)', 'crm_duplicate_pairs(text)', 'crm_email_log_ingest(text,jsonb)', 'crm_outreach_numbers(date,date)', 'crm_cadence_state(uuid)', 'crm_cadence_sweep_status(uuid)', 'crm_cadence_sweep_preview()', 'crm_cadence_sweep_configure(text,uuid,text[],date)'];
  c_internal constant text[] := array[
    'admin_team_directory()', 'crm_activity_json(crm_activity)', 'crm_apply_brand_link(uuid)',
    'crm_audit(text,text,text,text,jsonb)', 'crm_brand_is_live(uuid)', 'crm_clean_owners(jsonb)', 'crm_ctx()',
    'crm_display_name(text)', 'crm_name_key(text)', 'crm_pipeline_def(text)', 'crm_reconcile_live(uuid)',
    'crm_record_create_core(text,jsonb,text,text)', 'crm_record_json(crm_records)', 'crm_record_lite_json(crm_records)',
    'crm_request_begin(text,text,text)', 'crm_request_finish(text,text,text,jsonb)', 'crm_stage_def(text,text)',
    'crm_undoable_activity(uuid,text)', 'crm_validate_fields(text,jsonb,text)', 'crm_vocab()',
    'crm_beta_icp(text[])', 'crm_city_region(text)', 'crm_due_json(text,date,integer)',
    'crm_stage_counts_json()', 'crm_targets_json(date)',
    'crm_ident_key(text,text)', 'crm_clean_identifiers(jsonb)', 'crm_identifier_matches(text,jsonb,uuid)',
    'crm_identifiers_json(uuid)', 'crm_identifier_hits(text,jsonb,uuid)', 'crm_request_claim(text,text,jsonb)',
    'crm_phone_national(text)', 'crm_record_sources_json(uuid)',
    -- #4571 W3
    'crm_4571_people_overlap(uuid,text[],text[])', 'crm_notify_watchers(uuid,uuid,text,text,text)', 'crm_record_work_ids(uuid)',
    -- #4571 W4: the Demo booked rule, demo reads and the link core.
    'crm_record_has_demo(uuid)', 'crm_4571_demo_move_ok(uuid,text,text,text,timestamp with time zone)', 'crm_demo_stage_allowed(uuid,text)',
    'crm_4571_demo_stage_guard()', 'crm_record_demos_json(uuid)', 'crm_demo_gate(crm_records)', 'crm_demo_needs_linking(uuid)',
    'crm_demo_calendar_bits(uuid)', 'crm_4571_demo_candidates(uuid,text)',
    'crm_4571_demo_link_core(book_call_leads,crm_records,text,text,text)', 'crm_demo_link_from_token(text,uuid)',
    'crm_4571_demo_booking(uuid)', 'crm_4571_booking_icp(text)',
    -- #4571 W6
    'crm_4571_w6_json(crm_records)', 'crm_4571_person_ctx()', 'crm_4571_email_of(text)', 'crm_4571_stage_at(uuid,timestamp with time zone)', 'crm_4571_suggest_replied(crm_records)', 'crm_4571_numbers_row(integer,integer,integer,integer,integer,integer)', 'crm_4571_cadence_config()', 'crm_4571_working_days_after(date,integer)', 'crm_4571_cadence(crm_records,date)', 'crm_4571_system_move(uuid,text,text,text)', 'crm_cadence_sweep(boolean,text)', 'crm_cadence_sweep_cron()', 'crm_4571_sweep_reader()',
    -- #4571 W7
    'crm_4571_stage_move_ok(uuid,text,text,text,timestamp with time zone,uuid)', 'crm_4571_stage_refusal(text)',
    -- #4571 hosts board speed
    'crm_4571_record_work_pairs(uuid[])', 'crm_4571_records_json(uuid[])'];
  -- #4130: this owner-only Team dashboard aggregate deliberately uses the
  -- public, pg_temp path required by its aggregate RPC contract. Keep it in
  -- the exact function inventory without pretending it is a pipeline command.
  c_later_readers constant text[] := array['crm_team_pulse(timestamp with time zone,timestamp with time zone)'];
  v_fn text;
  v_tbl text;
  v_role text;
  v_priv text;
  w record;
  v_guard text;
  v_who text;
begin
  perform pg_temp.t3802w_check('W1-12', 'every pipeline function is one of the named ones',
    (select string_agg(p.oid::regprocedure::text, ' ' order by p.oid::regprocedure::text)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and (p.proname like 'crm\_%' or p.proname = 'admin_team_directory')),
    -- [TEST-MOD #4847] + the outreach CRM's 156 crm_ functions (named in issue_3802_normal_form_followup N-1).
    -- [TEST-MOD #4847] M60 retires crm_4847_lead_link and crm_4847_match_leads and adds the one city list.
    (select string_agg(x, ' ' order by x) from unnest(c_client || c_internal || c_later_readers || array[
      'crm_region_choices()', 'crm_region_city_choices()',
      'crm_4847_a_lead_raise(uuid,text)',
      'crm_4847_a_lead_sweep()',
      'crm_4847_ad_subject(uuid)',
      'crm_4847_alert_clear(uuid,text,text[],text,text)',
      'crm_4847_alert_notify(uuid,text[],text,text)',
      'crm_4847_alert_raise(uuid,text,text,text,timestamp with time zone,text,jsonb)',
      'crm_4847_alerts_on_answer()',
      'crm_4847_alerts_on_pipeline()',
      'crm_4847_alerts_on_touch()',
      'crm_4847_answers_save_core(uuid,text,jsonb,text,jsonb,text,text)',
      'crm_4847_apply_call_outcome()',
      'crm_4847_audit(text,text,text,text,jsonb,text)',
      'crm_4847_call_by(timestamp with time zone,text,integer)',
      'crm_4847_call_row(crm_calls)',
      'crm_4847_call_touch(crm_calls)',
      'crm_4847_can_hear(uuid)',
      'crm_4847_card_country(uuid)',
      'crm_4847_card_zone(uuid)',
      'crm_4847_cards_for_phone(text)',
      'crm_4847_channel_words(text)',
      'crm_4847_check_pipeline(text)',
      'crm_4847_demo_answers()',
      'crm_4847_demo_steps_on_link()',
      'crm_4847_demo_steps_sync(uuid)',
      'crm_4847_door_icp(text,text,text)',
      'crm_4847_flow_first(jsonb)',
      'crm_4847_home_mirror()',
      'crm_4847_home_sync(boolean)',
      'crm_4847_icp_mirror()',
      'crm_4847_icp_rubric_copy()',
      'crm_4847_icp_valid()',
      'crm_4847_icps_json(text)',
      'crm_4847_lead_idents(uuid)',
      'crm_4847_main_icp_regrade()',
      'crm_4847_move_admin()',
      'crm_4847_move_demo_cards(boolean)',
      'crm_4847_move_runs()',
      'crm_4847_move_undo(uuid,text)',
      'crm_4847_owner_fill()',
      'crm_4847_owner_promote()',
      'crm_4847_park_core(uuid,text,date,text,text,text)',
      'crm_4847_park_returns()',
      'crm_4847_person()',
      'crm_4847_pipeline_row_guard()',
      'crm_4847_proof_refusal(text,text,text)',
      'crm_4847_proof_words(text)',
      'crm_4847_qualified_lead()',
      'crm_4847_reason(text)',
      'crm_4847_record_icp_set_core(uuid,text,text[],text,text)',
      'crm_4847_record_in(uuid,text)',
      'crm_4847_regrade(uuid,text,uuid,text,text,text)',
      'crm_4847_restoring()',
      'crm_4847_review_apply(text,uuid,text,text,jsonb,text,uuid)',
      'crm_4847_review_batch_label(smallint)',
      'crm_4847_review_counts(uuid)',
      'crm_4847_review_evidence(uuid,integer)',
      'crm_4847_review_person()',
      'crm_4847_review_proof_text(uuid,text)',
      'crm_4847_review_restore(boolean)',
      'crm_4847_review_suggest(uuid,text)',
      'crm_4847_review_total(jsonb)',
      'crm_4847_review_undo_core(text,uuid,text,text)',
      'crm_4847_rotation_country(text)',
      'crm_4847_rotation_everyone(text)',
      'crm_4847_rotation_json(text)',
      'crm_4847_rotation_log(text,text,text,jsonb,text,text)',
      'crm_4847_row(uuid,text)',
      'crm_4847_stage_check(text,text,text,boolean)',
      'crm_4847_stage_json(crm_stages)',
      'crm_4847_stage_pipeline(text)',
      'crm_4847_stage_proof_guard()',
      'crm_4847_stage_snapshot(text)',
      'crm_4847_stage_valid()',
      'crm_4847_stage_version(text,text,text,text)',
      'crm_4847_stages_json(text)',
      'crm_4847_stale_answers()',
      'crm_4847_submission_country(form_submissions)',
      'crm_4847_target_icp_valid()',
      'crm_4847_upload_items()',
      'crm_4847_upload_mark(text,text,jsonb)',
      'crm_4847_upload_token(text,boolean)',
      'crm_4847_upload_view(crm_upload_tokens)',
      'crm_alert_clear(uuid,text)',
      'crm_board_list(text)',
      'crm_call_ai_context(uuid)',
      'crm_call_ai_result(uuid,text,text,text,jsonb,text)',
      'crm_call_ingest(text,jsonb,text)',
      'crm_call_link(uuid,uuid)',
      'crm_call_recording_access(uuid)',
      'crm_call_recording_ready(text,text,text)',
      'crm_call_recording_set(uuid,text,text,bigint,text)',
      'crm_call_transcript(uuid)',
      'crm_call_undo(uuid,text)',
      'crm_calls_ai_due(integer)',
      'crm_calls_list(text,text,text)',
      'crm_calls_recordings_due(integer)',
      'crm_calls_unlinked(integer)',
      'crm_card_email_log(uuid,uuid,text,text,text,text,text,text,text)',
      'crm_demo_set_outcome(uuid,text,text)',
      'crm_email_backfill_status()',
      'crm_history(uuid,text,text,timestamp with time zone,integer)',
      'crm_icp_add(text,text,text,text,text,boolean)',
      'crm_icp_create_and_set(uuid,text,text,text)',
      'crm_icp_rename(text,text,text,text)',
      'crm_icp_reorder(text,text[],text)',
      'crm_icp_retire(text,text,text,text)',
      'crm_icp_similar(text,text)',
      'crm_icp_users(text,text)',
      'crm_move_preview(uuid,text,text)',
      'crm_owner_loads()',
      'crm_place_pool_load(uuid,numeric,integer,text,boolean)',
      'crm_pressone_contacts_sync(jsonb)',
      'crm_qualified_lead_finish(text,text,text)',
      'crm_qualified_leads_claim(integer)',
      'crm_record_assign(uuid,text,text,text)',
      'crm_record_calls(uuid)',
      'crm_record_demo_steps(uuid)',
      'crm_record_icp_set(uuid,text,text[],text,text)',
      'crm_record_move_stage(uuid,text,text,text,text,boolean)',
      'crm_record_owners_set(uuid,text,text[],text,text)',
      'crm_record_park(uuid,text,date,text)',
      'crm_record_pick_up(uuid,text)',
      'crm_record_pipeline_add(uuid,text,text,text)',
      'crm_record_pipelines_get(uuid)',
      'crm_record_pipelines_json(uuid)',
      'crm_record_set_grade_by_hand(uuid,text,text,text)',
      'crm_record_unpark(uuid,text,text)',
      'crm_review_card(uuid,text)',
      'crm_review_confirm_bulk(uuid[],text,text,text)',
      'crm_review_confirm(uuid,text,text,jsonb,text)',
      'crm_review_queue(smallint,text,text,integer,integer)',
      'crm_review_undo_batch(smallint,timestamp with time zone,integer,text)',
      'crm_review_undo(uuid,text,text)',
      'crm_rotation_add(text,text,text)',
      'crm_rotation_get(text)',
      'crm_rotation_move(text,text,integer,text)',
      'crm_rotation_next(text,boolean,timestamp with time zone)',
      'crm_rotation_pause(text,text,date,text)',
      'crm_rotation_remove(text,text,text)',
      'crm_rotation_unpause(text,text,text)',
      'crm_stage_add(text,text,text,text,text,text,text)',
      'crm_stage_move(text,text[],text)',
      'crm_stage_proof_allowed(uuid,text,text)',
      'crm_stage_proof_missing(uuid,text,text,text)',
      'crm_stage_rename(text,text,text,text,text)',
      'crm_stage_restore(bigint,text)',
      'crm_stage_retire(text,text,text)',
      'crm_stages_admin(text)',
      'crm_upload_answer(text,text,text)',
      'crm_upload_file_add(text,text,text,text,bigint)',
      'crm_upload_file_done(text,text,uuid)',
      'crm_upload_get(text)',
      'crm_upload_link_create(uuid)',
      'crm_winback(text[],integer,text,boolean)',
      -- [TEST-MOD #4847] M25 to M44: 101 more (M44 replaces crm_card_email_prepare(uuid,text) with the
      -- three-argument form, so the net is 100), named as in issue_3802_normal_form_followup N-1.
      'crm_stage_set_proof(text,text,text,text)',
      'crm_4847_links_sync()',
      'crm_duplicate_candidates(text,uuid)',
      'crm_duplicate_dismiss(uuid,uuid,text)',
      'crm_duplicate_undismiss(uuid,uuid)',
      'crm_identifier_accounts(text,uuid)',
      'crm_link_target_name(text,uuid)',
      'crm_links_add_core(uuid,text,uuid,text,text,text,text,text)',
      'crm_links_answer(uuid,jsonb)',
      'crm_links_apply_main(uuid,text,uuid,text)',
      'crm_links_json(uuid)',
      'crm_links_next_main(uuid,text)',
      'crm_links_person_card(uuid)',
      'crm_links_promote_live(uuid)',
      'crm_record_account_ids(uuid)',
      'crm_record_duplicates_json(crm_records)',
      'crm_record_link_add(uuid,text,uuid,text)',
      'crm_record_link_remove(uuid,uuid,text)',
      'crm_record_link_set_main(uuid,uuid)',
      'crm_4847_business_line(text,uuid,uuid,text)',
      'crm_4847_clean_business(jsonb)',
      'crm_4847_demo_person()',
      'crm_4847_person_cards_convert(uuid[])',
      'crm_4847_person_effective(text,text,text,text,boolean,text,uuid,uuid)',
      'crm_4847_person_name(text)',
      'crm_4847_person_review_row(crm_person_reviews)',
      'crm_4847_person_sync()',
      'crm_4847_record_update_fields(uuid,jsonb)',
      'crm_4847_set_person_core(uuid,jsonb,text,text)',
      'crm_person_review_confirm(uuid[])',
      'crm_person_review_fix(uuid,text)',
      'crm_person_review_queue(text,integer,integer)',
      'crm_record_set_person(uuid,jsonb)',
      'crm_host_contacts(uuid)',
      'crm_4847_email_who(crm_email_log)',
      'crm_4847_thread_key(crm_email_log)',
      'crm_card_phone_search(text)',
      'crm_4847_norm_subject(text)',
      'crm_email_link(uuid,uuid)',
      'crm_4847_thread_reply_to(uuid,text)',
      'crm_review_confirm_unchanged(text,integer)',
      -- [TEST-MOD-APPROVED #4943] the Admin CRM board paging (20290305304943/20290305314943) adds eight crm_ functions: the client readers crm_board_page and crm_board_stamp (crm_ctx-gated, signed-in callers only, like crm_board_list) and six service-role helpers.
      'crm_4943_board_bump()',
      'crm_4943_board_changes_compact()',
      'crm_4943_board_rows(text,integer,timestamp with time zone,uuid)',
      'crm_4943_board_stamp_value()',
      'crm_4943_business_line_refresh()',
      'crm_4943_business_line_set()',
      'crm_board_page(text,integer,timestamp with time zone,uuid)',
      'crm_board_stamp()',
      'crm_card_email_reply_target(uuid,uuid)',
      'crm_card_email_thread(uuid)',
      'crm_card_email_thread_read(uuid)',
      'crm_card_email_threads(uuid)',
      'crm_card_email_html_source(uuid)',
      'crm_email_html_keep(uuid,text,text,jsonb,text)',
      'crm_call_schedule_cfg()',
      'crm_engine_at(date,time without time zone,text)',
      'crm_engine_card_close(uuid,text)',
      'crm_engine_card_people(uuid,text)',
      'crm_engine_card_title(text,text,uuid,uuid)',
      'crm_engine_close_reason(crm_next_actions,jsonb)',
      'crm_engine_demo(uuid)',
      'crm_engine_history(uuid,text)',
      'crm_engine_move(uuid,text[],text,text,text)',
      'crm_engine_paid(uuid,timestamp with time zone)',
      'crm_engine_stage_since(uuid,text)',
      'crm_engine_touch(uuid)',
      'crm_engine_wd_after(timestamp with time zone,integer,text)',
      'crm_engine_when(timestamp with time zone,text)',
      'crm_engine_window_end(text,timestamp with time zone)',
      'crm_engine_zone(uuid)',
      'crm_next_action_compute(uuid)',
      'crm_next_action_get(uuid)',
      'crm_next_action_hand(uuid,text,text)',
      'crm_next_action_json(crm_next_actions)',
      'crm_next_action_push(uuid,timestamp with time zone,text)',
      'crm_next_action_sync(uuid)',
      'crm_next_actions_board()',
      'crm_zz_next_action_on_activity()',
      'crm_zz_next_action_on_alert()',
      'crm_zz_next_action_on_apply()',
      'crm_zz_next_action_on_booking()',
      'crm_zz_next_action_on_card()',
      'crm_zz_next_action_on_demo()',
      'crm_zz_next_action_on_owner()',
      'crm_zz_next_action_on_pipeline()',
      'crm_zz_next_action_on_record()',
      'crm_zz_next_action_on_setup()',
      'crm_4847_email_reply_alert()',
      'crm_call_schedule_get()',
      'crm_call_schedule_plan(boolean)',
      'crm_call_schedule_set(jsonb,text)',
      'crm_conversion(integer)',
      'crm_engine_escalate(timestamp with time zone)',
      'crm_engine_on_team(text)',
      'crm_engine_sweep(integer)',
      'crm_engine_tell_at(timestamp with time zone,text,boolean)',
      'crm_booking_move_undo(uuid,uuid,text,text)',
      'crm_engine_book_move(uuid,uuid,text,text)',
      'crm_round_email_after_call()',
      'crm_round_email_finish(uuid,text,text,text,text,text)',
      'crm_round_email_flow_ok(jsonb)',
      'crm_round_email_history(crm_round_emails)',
      'crm_round_email_live()',
      'crm_round_email_live_step(integer)',
      'crm_round_email_note(uuid)',
      'crm_round_email_on_call()',
      'crm_round_email_stop(uuid,timestamp with time zone,integer,boolean)',
      'crm_round_email_window(timestamp with time zone,text)',
      'crm_round_email_words(crm_round_emails)',
      'crm_round_emails_claim(integer,timestamp with time zone)',
      'crm_4847_card_tokens(uuid,text,uuid,text)',
      'crm_4847_greeting_name(text,text)',
      'crm_card_email_prepare(uuid,text,uuid)'
    ]::text[]) x));
  perform pg_temp.t3802w_check('W1-12', 'no pipeline function lives outside public',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname <> 'public' and n.nspname !~ '^pg_' and p.proname like 'crm\_%'), '0');

  foreach v_fn in array c_client loop
    perform pg_temp.t3802w_check('W1-12', 'grants on the client function ' || v_fn,
      has_function_privilege('anon', 'public.' || v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', 'public.' || v_fn, 'EXECUTE')::text
        || '/' || has_function_privilege('service_role', 'public.' || v_fn, 'EXECUTE')::text, 'false/true/true');
    perform pg_temp.t3802w_check('W1-12', v_fn || ' runs as its owner',
      (select prosecdef::text from pg_proc where oid = ('public.' || v_fn)::regprocedure), 'true');
  end loop;
  foreach v_fn in array c_internal loop
    perform pg_temp.t3802w_check('W1-12', 'grants on the internal function ' || v_fn,
      has_function_privilege('anon', 'public.' || v_fn, 'EXECUTE')::text || '/' || has_function_privilege('authenticated', 'public.' || v_fn, 'EXECUTE')::text
        || '/' || has_function_privilege('service_role', 'public.' || v_fn, 'EXECUTE')::text, 'false/false/true');
  end loop;
  foreach v_fn in array c_client || c_internal loop
    perform pg_temp.t3802w_check('W1-12', v_fn || ' holds nothing for PUBLIC and pins an empty search_path',
      (select (not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))::text || '/' || (p.proacl is not null)::text
              || '/' || coalesce(array_to_string(p.proconfig, ','), '<none>')
         from pg_proc p where p.oid = ('public.' || v_fn)::regprocedure),
      'true/true/search_path=""');
  end loop;
  foreach v_fn in array c_later_readers loop
    perform pg_temp.t3802w_check('W1-12', 'the later aggregate reader has only its signed-in grant ' || v_fn,
      (select string_agg(g.rolname, ',' order by g.rolname)
         from pg_proc p, aclexplode(p.proacl) a join pg_roles g on g.oid = a.grantee
        where p.oid = ('public.' || v_fn)::regprocedure and a.grantee <> p.proowner),
      'authenticated,service_role');
    perform pg_temp.t3802w_check('W1-12', v_fn || ' runs as its owner and pins the aggregate RPC path',
      (select p.prosecdef::text || '/' || array_to_string(p.proconfig, ',')
         from pg_proc p where p.oid = ('public.' || v_fn)::regprocedure),
      'true/search_path=public, pg_temp');
  end loop;

  foreach v_tbl in array array['public.crm_records', 'public.crm_record_owners', 'public.crm_activity', 'public.crm_request_keys',
    'public.crm_record_sources', 'public.crm_import_receipts', 'public.crm_record_watchers', 'public.crm_record_demos'] loop  -- #4571 W3: watchers; W4: demo links
    foreach v_role in array array['anon', 'authenticated'] loop
      foreach v_priv in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
        perform pg_temp.t3802w_check('W1-12', v_role || ' ' || v_priv || ' on ' || v_tbl,
          has_table_privilege(v_role, v_tbl, v_priv)::text, 'false');
      end loop;
      perform pg_temp.t3802w_check('W1-12', v_role || ' has no column privilege on ' || v_tbl,
        (select count(*)::text from information_schema.column_privileges
          where table_schema = 'public' and 'public.' || table_name = v_tbl and grantee = v_role), '0');
    end loop;
    perform pg_temp.t3802w_check('W1-12', 'the trusted server role keeps ' || v_tbl,
      has_table_privilege('service_role', v_tbl, 'SELECT')::text || '/' || has_table_privilege('service_role', v_tbl, 'INSERT')::text, 'true/true');
    perform pg_temp.t3802w_check('W1-12', 'row security is on and there is no policy on ' || v_tbl,
      (select relrowsecurity::text from pg_class where oid = v_tbl::regclass) || '/'
        || (select count(*)::text from pg_policy where polrelid = v_tbl::regclass), 'true/0');
    perform pg_temp.t3802w_check('W1-12', 'no trigger on ' || v_tbl,
      -- #4571 W2: the one stage_at trigger on crm_activity (INVARIANT crm-activity-stage-at-written) is expected.
      (select count(*)::text from pg_trigger where tgrelid = v_tbl::regclass and not tgisinternal
          and not (v_tbl = 'public.crm_activity' and tgname = 'ops_4571_activity_stage_at')
          -- #4571 W4: the Demo booked rule (INVARIANT crm-demo-before-demo-booked) is expected.
          and not (v_tbl = 'public.crm_records' and tgname = 'crm_4571_demo_stage_guard')
          -- [TEST-MOD #4847] the outreach CRM's triggers: ICP and stage validity and the proof guard (M1, M2), the home
          -- pipeline and ICP mirrors (M1, M3), owner fill and promotion (M3), alerts, call outcomes and automation
          -- events on a touch (M6, M7, M10), demo steps and scheduler answers on a link (M14, M15).
          and tgname not like 'crm\_4847\_%' and tgname not like 'automation\_4847\_%'
          -- [TEST-MOD #4847] M41 the next action engine's triggers (crm_zz_next_action_on_*), M43 the round email
          -- after a call (crm_zzz_round_email_note, _later), M30 the Host library's card-gone trigger.
          and tgname not like 'crm\_zz\_next\_action\_on\_%' and tgname not like 'crm\_zzz\_round\_email\_note%'
          and tgname <> 'host_library_record_gone'
          -- [TEST-MOD-APPROVED #4943] the stored business line (crm_zz_4943_business_line) and the board change
          -- stamp's insert-only log (crm_4943_board_rev_*) on crm_records and crm_record_owners.
          and tgname not like 'crm\_4943\_board\_rev\_%' and tgname <> 'crm_zz_4943_business_line'
          -- [TEST-MOD-APPROVED #4943] B7a: the wake triggers that mark crm_reconcile_live wanted when a host's brand may go live
          -- (ops_wake_crm_*; AFTER, exception-wrapped, never fail the write).
          -- [TEST-MOD-APPROVED #4943] B7c: the call AI wake triggers on crm_calls (ops_wake_b7c_call_ai_*; AFTER,
          -- exception-wrapped, never fail the write).
          and tgname not like 'ops\_wake\_crm\_%' and tgname not like 'ops\_wake\_b7c\_%'
          -- [TEST-MOD #4847] M60: the card-link rechecks (card_link_card on crm_records, card_link_demo on crm_record_demos)
          -- and the graded-card check on crm_records (card_made_graded_check).
          and tgname not like 'card\_link\_%' and tgname <> 'card_made_graded_check'), '0');
  end loop;

  -- Who writes each table, by name, in every schema.
  for w in
    select * from (values
      -- [TEST-MOD #4847] the writer lists name the outreach CRM's writers (stage proof, review, data moves, call
      -- outcomes, alerts, automations, owners per pipeline), each a reviewed #4847 function.
      -- [TEST-MOD-APPROVED #3980] D-9: brand auto-link (ops_brand_autolink_one) is the one new writer of crm_records and crm_activity.
      -- #4130: the approved stale-card bulk reset is an admin-only, audited
      -- writer. Naming it keeps the exact-writer guard closed to every other function.
      -- #4452: forms routing (a submission makes or updates a card and logs it) and the
      -- automation "move stage" step are the approved new writers; all three are
      -- service-role only and log every change to crm_activity.
      -- #4571 W3: setting people or a follower count stamps the record's updated_at.
      -- [TEST-MOD #4847 M29] crm_record_update's field writer is crm_4847_record_update_fields; the person is set by crm_4847_set_person_core; the one-off conversion is crm_4847_person_cards_convert.
      -- [TEST-MOD #4847 Flows] M52-M58: a flow response makes or matches a card (flows_card_for_response, flows_step: owners,
      -- History notes via flows_note, a returning person's stage), a flow booking links its demo and the booker's social
      -- (flows_booking_link), Book it for them links the demo (flows_staff_book_link), a tool report makes a card (tool_report_card).
      -- [TEST-MOD #4847] M41/M43 the next action engine moves a card when a booking moves it (crm_engine_move) and a
      -- person can undo that (crm_booking_move_undo); M42 the call schedule sets a card's due day (crm_call_schedule_plan).
      -- [TEST-MOD-APPROVED #4943] crm_4943_business_line_refresh rewrites crm_records.business_line after a brand or place rename.
      -- [TEST-MOD #4847] M60: a graded card is made by card_make_graded alone and linked by card_link_write (History);
      -- flows_response_make_card / flows_response_link_card note on the card; the retired lead moves
      -- (crm_beta_lead_to_host, crm_4847_match_leads, crm_4847_lead_link) and the direct makers' writes are gone.
      -- [TEST-MOD-APPROVED #4959] 20290312004959: the list upload makes a card for a new address through admin_list_route_to_crm (via crm_record_create_core, one card per person).
      ('crm_records',       'public.admin_list_route_to_crm,public.card_make_graded,public.crm_4571_system_move,public.crm_4847_apply_call_outcome,public.crm_4847_move_undo,public.crm_4847_person_cards_convert,public.crm_4847_record_icp_set_core,public.crm_4847_record_update_fields,public.crm_4847_review_apply,public.crm_4847_review_undo_core,public.crm_4847_set_person_core,public.crm_4943_business_line_refresh,public.crm_apply_brand_link,public.crm_booking_move_undo,public.crm_cadence_sweep,public.crm_call_schedule_plan,public.crm_call_undo,public.crm_engine_move,public.crm_icp_retire,public.crm_identifier_set_followers,public.crm_links_apply_main,public.crm_links_promote_live,public.crm_reconcile_live,public.crm_record_archive,public.crm_record_create_core,public.crm_record_delete,public.crm_record_log,public.crm_record_merge,public.crm_record_move_stage,public.crm_record_owners_set,public.crm_record_park,public.crm_record_pipeline_add,public.crm_record_restore,public.crm_record_set_owners,public.crm_record_set_people,public.crm_record_unarchive,public.crm_record_undo_stage_move,public.crm_record_unmerge,public.crm_winback,public.flows_card_for_response,public.forms_move_stage,public.grading_answers_save,public.ops_brand_autolink_one,public.outreach_reset_stale_due'),
      ('crm_record_owners', 'public.crm_4847_a_lead_raise,public.crm_4847_owner_promote,public.crm_record_create_core,public.crm_record_merge,public.crm_record_owners_set,public.crm_record_pipeline_add,public.crm_record_set_owners,public.crm_record_set_people,public.crm_record_unmerge,public.flows_step'),  -- #4571 W3
      ('crm_record_watchers', 'public.crm_record_merge,public.crm_record_set_people,public.crm_record_unmerge'),  -- #4571 W3
      ('crm_record_demos', 'public.crm_4571_demo_link_core,public.crm_demo_set_outcome,public.crm_demo_unlink,public.crm_record_merge,public.crm_record_unmerge,public.flows_booking_link,public.flows_staff_book_link'),  -- #4571 W4
      -- #4571 W2: crm_record_log marks a wrong number bad.
      -- #4571 W3: crm_identifier_set_followers writes a handle's follower count.
      -- [TEST-MOD #4847 M29] crm_record_update's field writer is crm_4847_record_update_fields.
      -- [TEST-MOD #4847 M47] linking a WhatsApp chat to a card saves its number on the card.
      ('crm_record_identifiers', 'public.crm_4847_record_update_fields,public.crm_identifier_set_followers,public.crm_record_create_core,public.crm_record_log,public.crm_record_merge,public.crm_record_unmerge,public.flows_booking_link,public.whatsapp_thread_link'),
      -- #4571 W4: a demo link or unlink writes a note on the card.
      -- [TEST-MOD #4238] the unfinished-forms sweep (service role, pg_cron) notes on a matching pipeline record
      -- that the person started a form and stopped (spec #4238 §6, approved by Seth 30 Nov 2026).
      -- [TEST-MOD #4847 M28] the retired P7 demo move no longer writes History; a demo task's outcome (ops_work_demo_outcome) does.
      -- [TEST-MOD #4847 M29] setting a card's person writes one History line (crm_4847_set_person_core); so does the one-off conversion (crm_4847_person_cards_convert).
      -- [TEST-MOD #4847] M41/M43 the next action engine's History lines (crm_engine_history), its booking moves and
      -- their undo (crm_engine_move, crm_booking_move_undo); M30 a Host library note (host_library_note).
      -- [TEST-MOD-APPROVED #4959] 20290312004959: a card already in the pipeline gets one 'On list' note from admin_list_card_note.
      ('crm_activity',      'public.admin_list_card_note,public.booking_host_confirm,public.card_link_write,public.crm_4571_demo_link_core,public.crm_4571_system_move,public.crm_4847_a_lead_raise,public.crm_4847_apply_call_outcome,public.crm_4847_call_touch,public.crm_4847_move_undo,public.crm_4847_park_core,public.crm_4847_park_returns,public.crm_4847_person_cards_convert,public.crm_4847_regrade,public.crm_4847_review_apply,public.crm_4847_review_undo_core,public.crm_4847_set_person_core,public.crm_apply_brand_link,public.crm_booking_move_undo,public.crm_call_ai_result,public.crm_call_undo,public.crm_demo_set_outcome,public.crm_demo_unlink,public.crm_duplicate_dismiss,public.crm_duplicate_undismiss,public.crm_engine_history,public.crm_engine_move,public.crm_links_add_core,public.crm_links_promote_live,public.crm_reconcile_live,public.crm_record_archive,public.crm_record_create_core,public.crm_record_link_remove,public.crm_record_link_set_main,public.crm_record_log,public.crm_record_merge,public.crm_record_move_stage,public.crm_record_pipeline_add,public.crm_record_set_grade_by_hand,public.crm_record_unarchive,public.crm_record_undo_stage_move,public.crm_record_unmerge,public.crm_record_unpark,public.crm_upload_answer,public.crm_upload_file_done,public.flows_card_for_response,public.flows_note,public.flows_response_link_card,public.flows_response_make_card,public.flows_staff_book_link,public.forms_move_stage,public.forms_route_submission,public.forms_session_finish,public.forms_session_make_card,public.forms_submit_core,public.gmail_ingest_message,public.host_library_note,public.ops_brand_autolink_one,public.ops_work_demo_outcome,public.tool_report_card,public.whatsapp_4847_touch,public.whatsapp_ingest_message'),  -- [TEST-MOD #4794] Phase 2 dropped team_draft_unsend
      ('crm_request_keys',  'public.crm_reconcile_live,public.crm_request_claim,public.crm_request_finish')
    ) as v(tbl, want)
  loop
    perform pg_temp.t3802w_check('W1-12', 'functions that write ' || w.tbl,
      (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname, p.proname)
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prokind in ('f', 'p') and n.nspname !~ '^pg_temp'
          and p.prosrc ~* ('(insert\s+into|update|delete\s+from|merge\s+into|truncate(\s+table)?)\s+(only\s+)?(public\.)?"?' || w.tbl || '\M')),
      w.want);
  end loop;
  -- [TEST-MOD #5022] only functions that mention crm_records: a loyalty program has a stage called live too, and it is not a host's.
  perform pg_temp.t3802w_check('W1-12', 'the one function that sets a host to Live',
    (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname, p.proname)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname !~ '^pg_temp' and p.prosrc ~* 'crm_records' and p.prosrc ~* 'set\s+stage\s*=\s*''live'''),
    'public.crm_reconcile_live');
  perform pg_temp.t3802w_check('W1-12', 'the functions that change a stage at all',
    (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname, p.proname)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname !~ '^pg_temp' and p.prosrc ~* 'update\s+public\.crm_records\s+set\s+stage\s*='),
    -- #4452: the automation "move stage" step (forms_move_stage) is the one new stage writer.
    -- [TEST-MOD #4847] M43: a booked demo moves its card to Demo booked (crm_engine_move); a person can undo that
    -- (crm_booking_move_undo), and undoing a merge sends the kept card back (crm_record_unmerge).
    'public.crm_4571_system_move,public.crm_4847_apply_call_outcome,public.crm_4847_review_apply,public.crm_4847_review_undo_core,public.crm_apply_brand_link,public.crm_booking_move_undo,public.crm_engine_move,public.crm_reconcile_live,public.crm_record_move_stage,public.crm_record_undo_stage_move,public.crm_record_unmerge,public.flows_card_for_response,public.forms_move_stage');  -- [TEST-MOD #4847] the spec'd value; Flows M52: a returning Lost person is back at the first stage (flows_card_for_response)
  -- [TEST-MOD #4794] Phase 2 dropped team_draft_unsend, so one Undo function is left.
  perform pg_temp.t3802w_check('W1-12', 'only the exact Undo function removes a log line',
    (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname, p.proname)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname !~ '^pg_temp' and p.prosrc ~* 'delete\s+from\s+(public\.)?crm_activity\M'),
    'public.crm_record_undo_stage_move');
  perform pg_temp.t3802w_check('W1-12', 'no pipeline function builds a statement at run time',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'crm\_%' and p.prosrc ~* '\mexecute\s'), '0');
  perform pg_temp.t3802w_check('W1-12', 'every client function gates before anything else',
    (select string_agg(p.proname, ',' order by p.proname)
       from pg_proc p
      where p.oid = any (select ('public.' || x)::regprocedure::oid from unnest(c_client) x)
        -- [TEST-MOD #4847] the four-argument crm_record_move_stage only calls the gated six-argument form (P1).
        and p.oid <> 'public.crm_record_move_stage(uuid,text,text,text)'::regprocedure
        and p.prosrc !~* '^\s*declare.*?\mbegin\s+(--[^\n]*\n\s*)*(select \* into v from public\.crm_ctx\(\);|if not public\.is_admin_user\(\) then\s+raise exception ''forbidden:[^;]*;\s+end if;\s+select \* into v from public\.crm_ctx\(\);)'),
    null);
  perform pg_temp.t3802w_check('W1-12', 'no policy on any table mentions a pipeline or team function or table',
    (select count(*)::text from pg_policies
      where coalesce(qual, '') || ' ' || coalesce(with_check, '') ~* '\m(crm_|admin_team_)'), '0');
  perform pg_temp.t3802w_check('W1-12', 'no view reads a pipeline table',
    (select count(*)::text from pg_views where schemaname not in ('pg_catalog', 'information_schema') and definition ~* '\mcrm_(records|record_owners|activity|request_keys)\M'), '0');
  perform pg_temp.t3802w_check('W1-12', 'no foreign key points from a pipeline table at another table, or the other way',
    (select count(*)::text from pg_constraint c
      where c.contype = 'f'
        and (c.conrelid::regclass::text like 'crm\_%') <> (c.confrelid::regclass::text like 'crm\_%')
        -- #4571 W4: a demo link points at its book_call_leads booking (INVARIANT crm-booking-one-card).
        and c.conname <> 'crm_record_demos_booking_id_fkey'), '19');  -- [TEST-MOD #4847] M60: card_links and creator_program_cards point at crm_records  -- [TEST-MOD #4847] the spec'd value; Flows M51 flow_link_tokens and M58 tool_report_cards (to crm_records)
  -- [TEST-MOD #4847] 6 to 15: M30 to M43 add host_files, setup_applies, host_upload_links, host_file_shares, the two
  -- host_library_import_folders keys and ops_work_cards.engine_record_id (all to crm_records), crm_upload_tokens.pack_id
  -- (to setup_packs) and crm_booking_moves.booking_id (to book_call_leads).
  -- Other work inventories every table that has a column with one of these
  -- names; a pipeline link must not enter that inventory.
  perform pg_temp.t3802w_check('W1-12', 'no pipeline column uses a name the venue-identity inventory keys on',
    (select count(*)::text from pg_attribute a join pg_class c on c.oid = a.attrelid
      where c.relnamespace = 'public'::regnamespace and c.relname like 'crm\_%' and a.attnum > 0 and not a.attisdropped
        and a.attname in ('venue_id', 'serving_venue_id', 'duplicate_of_venue_id', 'place_pool_id')), '0');
  perform pg_temp.t3802w_check('W1-12', 'the two unique rules exist',
    (select string_agg(c.relname || ':' || pg_get_expr(i.indpred, i.indrelid), ' | ' order by c.relname)
       from pg_index i join pg_class c on c.oid = i.indexrelid
      where i.indrelid = 'public.crm_records'::regclass and i.indisunique and not i.indisprimary and i.indisvalid),
    'crm_records_live_beta_lead:((beta_lead_id IS NOT NULL) AND (deleted_at IS NULL)) | crm_records_live_name_key:(deleted_at IS NULL)');

  -- Asked as the migration role, the way the grant guard is run in CI.
  set local role postgres;
  select count(*)::text into v_guard from public.audit_overbroad_table_grants() where not is_baselined;
  reset role;
  perform pg_temp.t3802w_check('W1-12', 'grant guard reports nothing new', v_guard, '0');

  -- The schedule, where the scheduler exists.
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform pg_temp.t3802w_check('W1-12', 'one scheduled job, every 10 minutes, calling the one function',
      (select string_agg(j.schedule || ' | ' || btrim(j.command) || ' | ' || j.active::text, ' ;; ') from cron.job j where j.jobname = 'crm_reconcile_live'),
      -- [TEST-MOD-APPROVED #4943] B7a: the command is its exact prior statement plus the wake guard (schedule unchanged).
      '6,16,26,36,46,56 * * * * | SELECT public.crm_reconcile_live() WHERE public.issue_4943_b7a_wake_guard(''crm_reconcile_live'') | true');
  else
    perform pg_temp.t3802w_check('W1-12', 'no scheduler on this database (nothing to check)', 'skipped', 'skipped');
  end if;

  -- [TEST-MOD #4847] M60 retires the beta programme: the Beta leads reader is gone (its history table stays).
  perform pg_temp.t3802w_check('W1-12', 'the beta leads reader is retired, its table kept',
    ((to_regprocedure('public.admin_beta_leads_list()') is null) and (to_regclass('public.beta_access_leads') is not null))::text, 'true');
end;
$w12$;

-- ---------------------------------------------------------------------------
-- W1-15 — the migration's self-check, run against deliberate mistakes. Each
-- mistake is made inside a block that is undone when the self-check objects.
-- ---------------------------------------------------------------------------
do $w15$
declare
  v_sql text := (select sql from t3802w_selfcheck);
  m record;
  v_got text;
begin
  perform pg_temp.t3802w_check('W1-15', 'the self-check block was read from the migration file',
    (v_sql like 'DO $check$%' and v_sql like '%$check$;%' and length(v_sql) > 2000)::text, 'true');
  if v_sql is null or v_sql not like 'DO $check$%' then
    return;
  end if;

  begin
    execute v_sql;
    v_got := 'passed';
  exception when others then
    v_got := 'ERR:' || sqlerrm;
  end;
  perform pg_temp.t3802w_check('W1-15', 'as shipped, the self-check passes', v_got, 'passed');

  for m in
    select * from (values
      ('an internal function opened to signed-in users', $q$grant execute on function public.crm_ctx() to authenticated$q$, '%authenticated can execute the internal public.crm_ctx()%'),
      ('the promoter opened to signed-in users',         $q$grant execute on function public.crm_reconcile_live(uuid) to authenticated$q$, '%authenticated can execute the internal public.crm_reconcile_live(uuid)%'),
      ('the directory opened to signed-in users',        $q$grant execute on function public.admin_team_directory() to authenticated$q$, '%authenticated can execute the internal public.admin_team_directory()%'),
      ('a client function opened to anon',               $q$grant execute on function public.crm_records_list(text) to anon$q$, '%anon can execute public.crm_records_list(text)%'),
      ('a client function opened to everyone',           $q$grant execute on function public.crm_record_get(uuid) to public$q$, '%can execute public.crm_record_get(uuid)%'),
      ('a client function closed to signed-in users',    $q$revoke execute on function public.crm_config() from authenticated$q$, '%authenticated cannot execute public.crm_config()%'),
      ('a table readable by signed-in users',            $q$grant select on public.crm_records to authenticated$q$, '%authenticated holds SELECT on public.crm_records%'),
      ('a table writable by anon',                       $q$grant insert on public.crm_activity to anon$q$, '%anon holds INSERT on public.crm_activity%'),
      ('one column readable by signed-in users',         $q$grant select (name) on public.crm_records to authenticated$q$, '%authenticated holds%on public.crm_records%'),
      ('a policy on a pipeline table',                   $q$create policy issue3802w_planted on public.crm_record_owners for select using (true)$q$, '%a policy exists on public.crm_record_owners%'),
      ('row security switched off',                      $q$alter table public.crm_request_keys disable row level security$q$, '%row security is off on public.crm_request_keys%'),
      ('a stray pipeline function',                      $q$create function public.crm_issue3802w_stray() returns int language sql as 'select 1'$q$, '%crm_ function(s) are not in the checked list%'),
      ('the name rule dropped',                          $q$drop index public.crm_records_live_name_key$q$, '%expected 2 valid unique partial indexes%'),
      ('a non-admin role given the admin console',       $q$create or replace function public.admin_team_role_areas(p_role text) returns text[] language sql immutable set search_path = '' as $f$ select case p_role when 'growth' then array['role_home','crm','admin_console'] else array[]::text[] end $f$$q$, '%a non-admin role was given an admin area%')  -- [TEST-MOD #4847] M60: the beta leads reader is retired, so its mistake row is gone  -- [TEST-MOD #4847] the 'a stage the table does not accept' mistake left with the stage CHECK (M2: stages are a table)
    ) as v(label, mistake, want)
  loop
    begin
      execute m.mistake;
      execute v_sql;
      v_got := 'passed';
      raise exception 'issue3802w_undo_the_mistake';
    exception when others then
      if sqlerrm = 'issue3802w_undo_the_mistake' then
        v_got := 'the self-check did not object';
      else
        v_got := sqlerrm;
      end if;
    end;
    perform pg_temp.t3802w_like('W1-15', 'the self-check objects to ' || m.label, v_got, m.want);
  end loop;

  begin
    execute v_sql;
    v_got := 'passed';
  exception when others then
    v_got := 'ERR:' || sqlerrm;
  end;
  perform pg_temp.t3802w_check('W1-15', 'every mistake was undone: the self-check passes again', v_got, 'passed');
end;
$w15$;

-- ---------------------------------------------------------------------------
-- W1-16 .. W1-23 — the rules added after the first tester pass.
--
--   W1-16  a host is in Live only while linked to a brand with a public
--          listing: a changed or cleared link settles the stage
--   W1-17  an undo cannot put a host back into Live unless that rule holds,
--          nor a creator back into Booked without a signed agreement
--   W1-18  a creator in Booked or Posted keeps a signed agreement
--   W1-19  a refusal is always one of the functions' own messages; a table
--          constraint is never what the caller sees
--   W1-20  a name needs something visible; stored names are trimmed; the
--          duplicate key ignores what nobody can see
--   W1-21  a logged time is a real moment inside a fixed window
--   W1-22  a listing with discover visibility is a public listing
--   W1-23  bulk add tells a refused item from a fault on the server; the
--          scheduled run carries on past a host it cannot promote
--
-- Extra listings for these sections (same fixture switch as above).
-- ---------------------------------------------------------------------------
set local session_replication_role = replica;
insert into public.brands (id, account_id, name, slug, city) values
  ('38020000-0000-4000-c120-000000000001', '38020000-0000-4000-c300-000000000001', 'Issue3802w Steady Brand',   'issue3802w-steady',   'Lagos'),
  ('38020000-0000-4000-c120-000000000002', '38020000-0000-4000-c300-000000000001', 'Issue3802w Other Brand',    'issue3802w-other',    'Lagos'),
  ('38020000-0000-4000-c120-000000000003', '38020000-0000-4000-c300-000000000001', 'Issue3802w Fading Brand',   'issue3802w-fading',   'Lagos'),
  ('38020000-0000-4000-c120-000000000004', '38020000-0000-4000-c300-000000000001', 'Issue3802w Bare Brand',     'issue3802w-bare',     'Lagos'),
  ('38020000-0000-4000-c120-000000000011', '38020000-0000-4000-c300-000000000001', 'Issue3802w Discover Brand', 'issue3802w-discover', 'Lagos'),
  ('38020000-0000-4000-c120-000000000012', '38020000-0000-4000-c300-000000000001', 'Issue3802w Draft Brand',    'issue3802w-draftd',   'Lagos'),
  ('38020000-0000-4000-c120-000000000013', '38020000-0000-4000-c300-000000000001', 'Issue3802w Ended Brand',    'issue3802w-endedd',   'Lagos'),
  ('38020000-0000-4000-c120-000000000014', '38020000-0000-4000-c300-000000000001', 'Issue3802w Removed Brand',  'issue3802w-removedd', 'Lagos'),
  ('38020000-0000-4000-c120-000000000015', '38020000-0000-4000-c300-000000000001', 'Issue3802w Hidden Brand',   'issue3802w-hiddend',  'Lagos'),
  ('38020000-0000-4000-c120-000000000016', '38020000-0000-4000-c300-000000000001', 'Issue3802w Private Brand',  'issue3802w-privated', 'Lagos'),
  ('38020000-0000-4000-c120-000000000021', '38020000-0000-4000-c300-000000000001', 'Issue3802w Run Brand A',    'issue3802w-run-a',    'Lagos'),
  ('38020000-0000-4000-c120-000000000022', '38020000-0000-4000-c300-000000000001', 'Issue3802w Run Brand B',    'issue3802w-run-b',    'Lagos'),
  ('38020000-0000-4000-c120-000000000023', '38020000-0000-4000-c300-000000000001', 'Issue3802w Run Brand C',    'issue3802w-run-c',    'Lagos');
insert into public.events (id, brand_id, title, slug, visibility, status, deleted_at) values
  ('38020000-0000-4000-c420-000000000001', '38020000-0000-4000-c120-000000000001', 'Issue3802w steady night',  'issue3802w-steady-night',  'public',   'scheduled', null),
  ('38020000-0000-4000-c420-000000000002', '38020000-0000-4000-c120-000000000002', 'Issue3802w other night',   'issue3802w-other-night',   'public',   'live',      null),
  ('38020000-0000-4000-c420-000000000003', '38020000-0000-4000-c120-000000000003', 'Issue3802w fading night',  'issue3802w-fading-night',  'public',   'scheduled', null),
  ('38020000-0000-4000-c420-000000000011', '38020000-0000-4000-c120-000000000011', 'Issue3802w discover one',  'issue3802w-discover-one',  'discover', 'scheduled', null),
  ('38020000-0000-4000-c420-000000000012', '38020000-0000-4000-c120-000000000012', 'Issue3802w discover two',  'issue3802w-discover-two',  'discover', 'draft',     null),
  ('38020000-0000-4000-c420-000000000013', '38020000-0000-4000-c120-000000000013', 'Issue3802w discover tri',  'issue3802w-discover-tri',  'discover', 'ended',     null),
  ('38020000-0000-4000-c420-000000000014', '38020000-0000-4000-c120-000000000014', 'Issue3802w discover four', 'issue3802w-discover-four', 'discover', 'live',      now()),
  ('38020000-0000-4000-c420-000000000015', '38020000-0000-4000-c120-000000000015', 'Issue3802w hidden one',    'issue3802w-hidden-one',    'hidden',   'scheduled', null),
  ('38020000-0000-4000-c420-000000000016', '38020000-0000-4000-c120-000000000016', 'Issue3802w private one',   'issue3802w-private-one',   'private',  'scheduled', null);
set local session_replication_role = origin;

-- Hosts in Live whose linked brand has no public listing, other than the ones
-- named (a listing that went away later, with the link unchanged).
create function pg_temp.t3802w_live_without_listing(variadic p_except uuid[]) returns text
language sql as $fn$
  select count(*)::text from public.crm_records r
   where r.pipeline = 'hosts' and r.stage = 'live' and r.deleted_at is null
     and not public.crm_brand_is_live(r.brand_id)
     and not (r.id = any (p_except))
     and r.name like 'W1-1%'
$fn$;

-- ---------------------------------------------------------------------------
-- W1-16 — Live holds only while the link points at a brand with a public
-- listing.
-- ---------------------------------------------------------------------------
do $w16$
declare
  c_steady constant text := '38020000-0000-4000-c120-000000000001';
  c_other  constant text := '38020000-0000-4000-c120-000000000002';
  c_fading constant text := '38020000-0000-4000-c120-000000000003';
  c_bare   constant text := '38020000-0000-4000-c120-000000000004';
  r text;
  v_id text;
  v_sticky text;
  v_lost text;
  v_audit int;
  v_went timestamptz;
begin
  r := pg_temp.t3802w_make('w16', 'growth', 'hosts', json_build_object('name', 'W1-16 Linked Host', 'brand_id', c_steady)::text);
  v_id := pg_temp.t3802w_id('w16');
  perform pg_temp.t3802w_check('W1-16', 'a host added with a brand that has a listing starts in Live',
    pg_temp.t3802w_get(r, 'record', 'stage') || '/' || pg_temp.t3802w_get(r, 'moved_to'), 'live/live');
  select went_live_at into v_went from public.crm_records where id = pg_temp.t3802w_uuid(v_id);

  -- The link is changed to a brand with no listing.
  v_audit := pg_temp.t3802w_audit();
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, json_build_object('brand_id', c_bare)::text));
  -- [TEST-MOD #4847] dropped "changing the link to a brand with no listing moves the host back to Onboarded": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "with a system log line saying why": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "one audit row, with the move noted": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-16', 'the time it first went Live is kept',
    (select (went_live_at = v_went)::text from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'true');

  -- Back to a brand with a listing: Live sets itself again.
  r := pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, json_build_object('brand_id', c_steady)::text));
  perform pg_temp.t3802w_check('W1-16', 'linking a brand with a listing again sets Live again',
    pg_temp.t3802w_get(r, 'moved_to') || '/' || pg_temp.t3802w_get(r, 'record', 'stage'), 'live/live');
  perform pg_temp.t3802w_check('W1-16', 'and the first Live time is still the first one',
    (select (went_live_at = v_went)::text from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'true');

  -- Live host re-linked to another brand that also has a listing: stays Live.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, json_build_object('brand_id', c_other)::text));
  perform pg_temp.t3802w_check('W1-16', 'a Live host re-linked to another brand with a listing stays Live',
    coalesce(pg_temp.t3802w_get(r, 'moved_to'), '<none>') || '/' || pg_temp.t3802w_get(r, 'record', 'stage') || '/' || pg_temp.t3802w_get(r, 'record', 'brand_name'),
    '<none>/live/Issue3802w Other Brand');

  -- The link is cleared.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": null}'::jsonb)::text$q$, v_id));
  -- [TEST-MOD #4847] dropped "clearing the link of a Live host moves it back to Onboarded": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "with its own log line": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  -- [TEST-MOD #4847] dropped "clearing the link of a host that is not Live moves nothing": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).

  -- A Lost host is never moved by a link change.
  r := pg_temp.t3802w_make('w16lost', 'growth', 'hosts', json_build_object('name', 'W1-16 Lost Host', 'brand_id', c_steady)::text);
  v_lost := pg_temp.t3802w_id('w16lost');
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Closed for good')::text$q$, v_lost));
  perform pg_temp.t3802w_check('W1-16', 'a Lost host stays Lost when its link is changed or cleared',
    coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_lost, json_build_object('brand_id', c_bare)::text)), 'record', 'stage'), '?')
      || '/' || coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_lost, json_build_object('brand_id', c_other)::text)), 'record', 'stage'), '?')
      || '/' || coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": null}'::jsonb)::text$q$, v_lost)), 'record', 'stage'), '?'),
    'lost/lost/lost');

  -- A listing that goes away later, link unchanged: Live stays.
  r := pg_temp.t3802w_make('w16sticky', 'growth', 'hosts', json_build_object('name', 'W1-16 Sticky Host', 'brand_id', c_fading)::text);
  v_sticky := pg_temp.t3802w_id('w16sticky');
  set local session_replication_role = replica;
  update public.events set deleted_at = now() where id = '38020000-0000-4000-c420-000000000003';
  set local session_replication_role = origin;
  perform pg_temp.t3802w_check('W1-16', 'the brand no longer has a public listing',
    public.crm_brand_is_live(c_fading::uuid)::text, 'false');
  perform pg_temp.t3802w_check('W1-16', 'a listing that goes away later does not move a Live host: the run promotes nothing',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '0');
  perform pg_temp.t3802w_check('W1-16', 'and leaves the host in Live',
    (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_sticky)), 'live');
  perform pg_temp.t3802w_check('W1-16', 'nor does a change to another field',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"contact": "Ada, front desk"}'::jsonb)::text$q$, v_sticky)), 'record', 'stage'), 'live');
  perform pg_temp.t3802w_check('W1-16', 'nor sending the same link again',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_sticky, json_build_object('brand_id', c_fading)::text)), 'record', 'stage'), 'live');

  perform pg_temp.t3802w_check('W1-16', 'no other host is in Live without a linked brand that has a listing',
    pg_temp.t3802w_live_without_listing(pg_temp.t3802w_uuid(v_sticky)), '0');
end;
$w16$;

-- ---------------------------------------------------------------------------
-- W1-17 — an undo puts a card back into a stage, so that stage's rule must
-- hold at that moment.
-- ---------------------------------------------------------------------------
do $w17$
declare
  c_steady constant text := '38020000-0000-4000-c120-000000000001';
  c_bare   constant text := '38020000-0000-4000-c120-000000000004';
  r text;
  v_id text;
  v_act text;
  v_snap text;
begin
  r := pg_temp.t3802w_make('w17', 'growth', 'hosts', json_build_object('name', 'W1-17 Undo Host', 'brand_id', c_steady)::text);
  v_id := pg_temp.t3802w_id('w17');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', 'Marked by mistake')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  perform pg_temp.t3802w_check('W1-17', 'a Live host was marked Lost', pg_temp.t3802w_get(r, 'record', 'stage'), 'lost');

  -- The link is cleared, then the move is undone inside the minute.
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"brand_id": null}'::jsonb)::text$q$, v_id));
  v_snap := pg_temp.t3802w_snapshot();
  perform pg_temp.t3802w_like('W1-17', 'an undo cannot put a host with no linked brand back into Live',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:undo_not_live:%');
  perform pg_temp.t3802w_check('W1-17', 'the refused undo changed nothing', pg_temp.t3802w_snapshot(), v_snap);

  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, json_build_object('brand_id', c_bare)::text));
  -- [TEST-MOD #4847] dropped "nor a host linked to a brand with no listing": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-17', 'the host is still Lost, with its reason',
    (select stage || '/' || stage_reason from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'lost/Marked by mistake');

  -- With the rule holding again, the same undo works.
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, json_build_object('brand_id', c_steady)::text));
  perform pg_temp.t3802w_check('W1-17', 'a Lost host is not promoted by the link alone',
    (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'lost');
  -- [TEST-MOD #4847] dropped "once the host is linked to a brand with a listing, the undo puts it back into Live": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-17', 'no host is in Live without a linked brand that has a listing',
    pg_temp.t3802w_live_without_listing(pg_temp.t3802w_uuid(pg_temp.t3802w_id('w16sticky'))), '0');

  -- A creator goes back into Booked only with a signed agreement.
  r := pg_temp.t3802w_make('w17c', 'growth', 'creators', '{"name": "W1-17 Undo Creator", "agreement": "signed"}');
  v_id := pg_temp.t3802w_id('w17c');
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'booked')::text$q$, v_id));
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'passed', 'Went with another app')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  perform pg_temp.t3802w_check('W1-17', 'a Passed creator may have its agreement changed',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "none"}'::jsonb)::text$q$, v_id)), 'record', 'agreement'), 'none');
  perform pg_temp.t3802w_like('W1-17', 'an undo cannot put a creator back into Booked without a signed agreement',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:agreement_required:%');
  perform pg_temp.t3802w_check('W1-17', 'the creator is still Passed',
    (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_id)), 'passed');
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "signed"}'::jsonb)::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-17', 'with the agreement signed again, the undo works',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'record', 'stage'), 'booked');
end;
$w17$;

-- ---------------------------------------------------------------------------
-- W1-18 — a creator in Booked or Posted keeps a signed agreement.
-- ---------------------------------------------------------------------------
do $w18$
declare
  r text;
  v_id text;
  v_stage text;
  v_to text;
  v_snap text;
  v_audit int;
begin
  r := pg_temp.t3802w_make('w18', 'growth', 'creators', '{"name": "W1-18 Booked Creator", "agreement": "signed", "rate": "200 per post"}');
  v_id := pg_temp.t3802w_id('w18');
  foreach v_stage in array array['booked', 'posted'] loop
    perform pg_temp.t3802w_check('W1-18', 'the creator moved to ' || v_stage,
      pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, %L)::text$q$, v_id, v_stage)), 'record', 'stage'), v_stage);
    v_snap := pg_temp.t3802w_snapshot();
    v_audit := pg_temp.t3802w_audit();
    foreach v_to in array array['"none"', '"sent"', 'null', '""'] loop
      perform pg_temp.t3802w_like('W1-18', format('in %s the agreement cannot be changed to %s', v_stage, v_to),
        pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_id, '{"agreement": ' || v_to || '}')),
        'ERR:22023:agreement_required:%');
    end loop;
    perform pg_temp.t3802w_like('W1-18', format('in %s the refusal covers a change sent along with other fields', v_stage),
      pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"agreement": "none", "rate": "300 per post"}'::jsonb)::text$q$, v_id)),
      'ERR:22023:agreement_required:%');
    perform pg_temp.t3802w_check('W1-18', format('in %s the refusals changed nothing and wrote no audit row', v_stage),
      pg_temp.t3802w_snapshot() || '/' || (pg_temp.t3802w_audit() - v_audit)::text, v_snap || '/0');
    perform pg_temp.t3802w_check('W1-18', format('in %s sending signed again is not a change', v_stage),
      pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"agreement": "signed"}'::jsonb)::text$q$, v_id)), 'changed'), 'false');
  end loop;
  perform pg_temp.t3802w_check('W1-18', 'other fields of a Posted creator can still be changed',
    pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"rate": "300 per post"}'::jsonb)::text$q$, v_id)), 'record', 'rate'), '300 per post');
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'negotiating')::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-18', 'back in Negotiating the agreement can be changed',
    pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_update(%L, '{"agreement": "none"}'::jsonb)::text$q$, v_id)), 'record', 'agreement'), 'none');
  perform pg_temp.t3802w_check('W1-18', 'no creator is in Booked without a signed agreement',
    (select count(*)::text from public.crm_records where pipeline = 'creators' and stage = 'booked' and deleted_at is null
        and agreement is distinct from 'signed' and name like 'W1-1%'), '0');
end;
$w18$;

-- ---------------------------------------------------------------------------
-- W1-19 — a refusal is always one of the functions' own messages.
-- W1-20 — a name needs something visible; stored names are trimmed; the
--         duplicate key ignores what nobody can see.
-- ---------------------------------------------------------------------------
do $w19$
declare
  -- Values with nothing visible in them, each built from code points.
  c_blank constant text[] := array[
    chr(160),                                  -- non-breaking space
    chr(160) || ' ' || chr(160),
    chr(9) || chr(10) || chr(13),              -- tab, line feed, carriage return
    chr(8195) || chr(12288) || chr(8239),      -- em space, ideographic space, narrow no-break space
    chr(8232) || chr(8233) || chr(133)         -- line and paragraph separators, next line
  ];
  c_unseen constant text[] := array[
    chr(8203),                                 -- zero-width space
    chr(8204), chr(8205),                      -- zero-width non-joiner and joiner
    chr(65279),                                -- byte-order mark
    chr(8288),                                 -- word joiner
    chr(173),                                  -- soft hyphen
    chr(8206) || chr(8207) || chr(8238),       -- direction marks and an override
    chr(4447) || chr(12644) || chr(65440),     -- blank fillers
    chr(1) || chr(27) || chr(127),             -- control characters
    chr(65039),                                -- a variation mark on its own
    ' ' || chr(8203) || chr(160) || chr(8205) || chr(9)
  ];
  v text;
  r text;
  v_id text;
  v_host text;
  v_snap text;
  v_n int := 0;
  v_calls text[];
  v_call text;
begin
  r := pg_temp.t3802w_make('w19', 'growth', 'hosts', '{"name": "W1-19 Plain Host"}');
  v_host := pg_temp.t3802w_id('w19');

  -- W1-19: blank-space names end in the name message, on every path.
  v_snap := pg_temp.t3802w_snapshot();
  foreach v in array c_blank loop
    v_n := v_n + 1;
    perform pg_temp.t3802w_like('W1-19', format('add: a name of only blank space (%s) gets the name message', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('hosts', %L::jsonb, %L)::text$q$, json_build_object('name', v)::text, 'w19-blank-' || v_n)),
      'ERR:22023:invalid_name:%');
    perform pg_temp.t3802w_like('W1-19', format('edit: a name of only blank space (%s) gets the name message', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host, json_build_object('name', v)::text)),
      'ERR:22023:invalid_name:%');
    perform pg_temp.t3802w_like('W1-19', format('mark as lost: a reason of only blank space (%s) gets the reason message', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host, v)),
      'ERR:22023:reason_required:%');
    perform pg_temp.t3802w_like('W1-19', format('note: text of only blank space (%s) gets the text message', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, %L)::text$q$, v_host, json_build_object('kind', 'note', 'body', v)::text, 'w19-note-' || v_n)),
      'ERR:22023:invalid_body:%');
  end loop;
  perform pg_temp.t3802w_like('W1-19', 'a reason longer than 300 characters gets the reason message',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host, repeat('r', 301))),
    'ERR:22023:reason_required:%300 characters%');
  perform pg_temp.t3802w_like('W1-19', 'so does one that is too long once its blank ends are trimmed',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host, chr(160) || repeat('é', 301) || chr(8195))),
    'ERR:22023:reason_required:%300 characters%');
  perform pg_temp.t3802w_check('W1-19', 'none of those refusals changed anything', pg_temp.t3802w_snapshot(), v_snap);

  -- What is kept is the trimmed value.
  perform pg_temp.t3802w_check('W1-19', 'a reason is stored trimmed, with one space between words',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host,
      chr(160) || chr(9) || 'Closed' || chr(8203) || chr(160) || chr(8195) || 'for the season ' || chr(12288))), 'record', 'stage_reason'),
    'Closed for the season');
  perform pg_temp.t3802w_check('W1-19', 'a reason of exactly 300 characters inside blank ends is accepted whole',
    char_length(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$,
      pg_temp.t3802w_get(pg_temp.t3802w_make('w19b', 'growth', 'hosts', '{"name": "W1-19 Second Host"}'), 'record', 'id'),
      chr(160) || repeat('é', 300) || chr(160))), 'record', 'stage_reason'))::text, '300');
  perform pg_temp.t3802w_check('W1-19', 'a contact of only blank space is stored as empty',
    coalesce(pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host,
      json_build_object('contact', chr(160) || chr(8203))::text)), 'record', 'contact'), '<empty>'), '<empty>');
  perform pg_temp.t3802w_check('W1-19', 'a note keeps its line breaks and loses only its blank ends',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-note-lines')::text$q$, v_host,
      json_build_object('kind', 'note', 'body', chr(160) || E'\n Line one\nLine two' || chr(8203) || E' \n' || chr(8195))::text)), 'activity', 'body'),
    E'Line one\nLine two');

  -- Whatever is sent, the answer is a result or one of the functions' own
  -- refusals; a constraint or any other raw database error never comes back.
  v_calls := array[
    format($q$select public.crm_record_create('hosts', %L::jsonb, 'w19-sweep-01')::text$q$, json_build_object('name', repeat(chr(160), 200))::text),
    format($q$select public.crm_record_create('hosts', %L::jsonb, 'w19-sweep-02')::text$q$, json_build_object('name', 'W1-19 x' || repeat(chr(8203), 400))::text),
    format($q$select public.crm_record_create('hosts', %L::jsonb, 'w19-sweep-03')::text$q$, json_build_object('name', repeat('n', 160) || chr(160) || 'n')::text),
    format($q$select public.crm_record_create('creators', %L::jsonb, 'w19-sweep-04')::text$q$, json_build_object('name', 'W1-19 Sweep Creator', 'rate', repeat(chr(8195), 121), 'followers', '  12 ')::text),
    format($q$select public.crm_record_create('creators', %L::jsonb, 'w19-sweep-05')::text$q$, json_build_object('name', 'W1-19 Sweep Creator 2', 'rate', repeat('r', 121))::text),
    format($q$select public.crm_record_create('hosts', %L::jsonb, 'w19-sweep-06')::text$q$, json_build_object('name', 'W1-19 Sweep Host', 'contact', repeat('c', 300) || chr(160), 'next_action', repeat(chr(160), 201), 'due_on', chr(160) || '2026-10-31')::text),
    format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host, json_build_object('name', chr(8203) || chr(160))::text),
    format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host, json_build_object('contact', repeat('c', 301))::text),
    format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host, json_build_object('icp', chr(160), 'channel', chr(8203), 'source', chr(9))::text),
    format($q$select public.crm_record_move_stage(%L, 'contacted', %L)::text$q$, v_host, repeat('r', 5000)),
    format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host, repeat(chr(8203), 301)),
    format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, v_host, repeat('r', 300) || chr(8205)),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-13')::text$q$, v_host, json_build_object('kind', chr(160) || 'note', 'body', repeat('b', 4001))::text),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-14')::text$q$, v_host, json_build_object('kind', 'touch', 'channel', 'email', 'direction', 'inbound', 'message_ref', repeat('m', 501))::text),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-15')::text$q$, v_host, json_build_object('kind', 'touch', 'channel', ' email' || chr(160), 'direction', chr(8203) || 'outbound', 'body', chr(8203))::text),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-16')::text$q$, v_host, json_build_object('kind', 'note', 'body', 'x', 'occurred_at', 'infinity')::text),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-17')::text$q$, v_host, json_build_object('kind', 'note', 'body', 'x', 'occurred_at', '-infinity')::text),
    format($q$select public.crm_record_log(%L, %L::jsonb, 'w19-sweep-18')::text$q$, v_host, json_build_object('kind', 'note', 'body', 'x', 'occurred_at', 12345)::text),
    format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w19-sweep-19')::text$q$, json_build_array(json_build_object('name', chr(160)), json_build_object('name', chr(8203)), 7, null, json_build_object('name', repeat('n', 161)))::text),
    format($q$select public.crm_record_set_owners(%L, %L::text[])::text$q$, v_host, array[chr(160), null, '']),
    format($q$select public.crm_duplicate_check('hosts', %L)::text$q$, chr(8203) || chr(160))
  ];
  v_n := 0;
  foreach v_call in array v_calls loop
    v_n := v_n + 1;
    r := pg_temp.t3802w_as('growth', v_call);
    perform pg_temp.t3802w_check('W1-19', format('odd input %s is answered or refused in plain words, never with a raw database error', v_n),
      case when r like 'ERR:%' and r not like 'ERR:22023:%' then left(r, 120) else 'plain' end, 'plain');
  end loop;

  -- The table rule is still there underneath, as a backstop for anything that
  -- skips the functions.
  begin
    insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
    values ('hosts', chr(8203) || chr(8205), 'prospect', 'system', 'system');
    r := 'accepted';
  exception when check_violation then
    r := 'refused by the table';
  end;
  perform pg_temp.t3802w_check('W1-19', 'underneath, the table itself refuses a name with nothing visible', r, 'refused by the table');

  -- The two functions that name those characters spell each one out as a code
  -- point; none is typed into the source, where nobody could see or review it.
  perform pg_temp.t3802w_check('W1-19', 'the functions that list unseen characters contain none themselves',
    (select string_agg(p.proname || ':' || (octet_length(p.prosrc) = char_length(p.prosrc)
                                            and translate(p.prosrc, chr(10) || chr(9), '') !~ '[[:cntrl:]]')::text, ' ' order by p.proname)
       from pg_proc p where p.oid in ('public.crm_validate_fields(text,jsonb,text)'::regprocedure, 'public.crm_name_key(text)'::regprocedure)),
    'crm_name_key:true crm_validate_fields:true');

  -- W1-20: names with nothing visible in them.
  v_snap := pg_temp.t3802w_snapshot();
  v_n := 0;
  foreach v in array c_unseen loop
    v_n := v_n + 1;
    perform pg_temp.t3802w_like('W1-20', format('add: a name with nothing visible in it (%s) is refused', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('creators', %L::jsonb, %L)::text$q$, json_build_object('name', v)::text, 'w20-unseen-' || v_n)),
      'ERR:22023:invalid_name:%');
    perform pg_temp.t3802w_like('W1-20', format('edit: a name with nothing visible in it (%s) is refused', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, v_host, json_build_object('name', v)::text)),
      'ERR:22023:invalid_name:%');
    perform pg_temp.t3802w_check('W1-20', format('the name key of nothing visible (%s) is empty', v_n), public.crm_name_key(v), '');
    perform pg_temp.t3802w_like('W1-20', format('mark as lost: a reason with nothing visible in it (%s) is refused', v_n),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'lost', %L)::text$q$, pg_temp.t3802w_id('w16'), v)),
      'ERR:22023:reason_required:%');
  end loop;
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_records_bulk_create('creators', %L::jsonb, 'w20-bulk-unseen')::text$q$,
         (select json_agg(json_build_object('name', u)) from unnest(c_unseen) u)::text));
  perform pg_temp.t3802w_check('W1-20', 'bulk add lists every such name as invalid and adds none',
    jsonb_array_length(pg_temp.t3802w_jb(r)->'created')::text || '/' || jsonb_array_length(pg_temp.t3802w_jb(r)->'invalid')::text
      || '/' || (select bool_and(i->>'error' like 'invalid_name:%')::text from jsonb_array_elements(pg_temp.t3802w_jb(r)->'invalid') i),
    '0/' || cardinality(c_unseen)::text || '/true');
  perform pg_temp.t3802w_check('W1-20', 'none of those refusals added a record',
    (select count(*)::text from public.crm_records where pipeline = 'creators' and public.crm_name_key(name) = ''), '0');

  -- Stored names are trimmed; unseen characters are dropped.
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('creators', %L::jsonb, 'w20-trimmed-1')::text$q$,
         json_build_object('name', chr(160) || chr(8203) || ' W1-20' || chr(8195) || chr(9) || 'Zed' || chr(8203) || chr(160) || chr(160) || 'Café ' || chr(65279) || chr(12288))::text));
  v_id := pg_temp.t3802w_get(r, 'record', 'id');
  perform pg_temp.t3802w_check('W1-20', 'a name is stored trimmed, with one space between words and nothing unseen in it',
    pg_temp.t3802w_get(r, 'record', 'name'), 'W1-20 Zed Café');
  perform pg_temp.t3802w_check('W1-20', 'a name that is only long because of blank ends is accepted',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('creators', %L::jsonb, 'w20-trimmed-2')::text$q$,
      json_build_object('name', repeat(chr(160), 40) || 'W1-20 ' || repeat('n', 154) || repeat(chr(8203), 40))::text)), 'status'), 'created');
  perform pg_temp.t3802w_check('W1-20', 'a name keeps the joiners that shape an emoji',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('creators', %L::jsonb, 'w20-trimmed-3')::text$q$,
      json_build_object('name', 'W1-20 Fam ' || chr(128104) || chr(8205) || chr(128105) || chr(8205) || chr(128103))::text)), 'record', 'name'),
    'W1-20 Fam ' || chr(128104) || chr(8205) || chr(128105) || chr(8205) || chr(128103));

  -- The duplicate key uses the same normalisation.
  foreach v in array array[
    'W1-20' || chr(8203) || ' Zed' || chr(8203) || ' Café',
    chr(65279) || 'w1-20 zed' || chr(160) || 'CAFÉ' || chr(8205),
    'W1-20' || chr(8195) || 'Z' || chr(173) || 'ed' || chr(12288) || 'Café',
    'W' || chr(8288) || '1-20-Zed-Café' || chr(8206)
  ] loop
    perform pg_temp.t3802w_check('W1-20', 'the same name with unseen characters or other blank space is the same record',
      pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_create('creators', %L::jsonb, %L)::text$q$,
        json_build_object('name', v)::text, 'w20-dup-' || md5(v))), 'status')
        || '/' || pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_duplicate_check('creators', %L)::text$q$, v)), 'exact', 'id'),
      'duplicate/' || v_id);
  end loop;
  perform pg_temp.t3802w_like('W1-20', 'and an edit cannot take that name by adding unseen characters',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, %L::jsonb)::text$q$, pg_temp.t3802w_id('w18'),
      json_build_object('name', 'W1-20 Zed' || chr(8203) || ' Café' || chr(160))::text)),
    'ERR:22023:duplicate_name:%');
  perform pg_temp.t3802w_check('W1-20', 'names with no letters or digits are still told apart, and blank space in them does not matter',
    public.crm_name_key('@ @') || '/' || public.crm_name_key(chr(160) || '@' || chr(8203) || '@') || '/' || (public.crm_name_key('@@') <> public.crm_name_key('@!'))::text,
    '@@/@@/true');
end;
$w19$;

-- ---------------------------------------------------------------------------
-- W1-21 — a logged time is a real moment, on or after 1 January 2020 and no
-- more than 5 minutes ahead.
-- ---------------------------------------------------------------------------
do $w21$
declare
  v_host text := pg_temp.t3802w_id('w19');
  v text;
  r text;
  v_n int := 0;
  v_snap text := pg_temp.t3802w_snapshot();
begin
  foreach v in array array[
    '-infinity', 'infinity', ' -Infinity ', '2019-12-31T23:59:59.999999Z', '1999-06-01T12:00:00Z', '0001-01-01T00:00:00Z',
    '4713-01-01T00:00:00Z BC', '2020-01-01T00:59:59+01:00', '9999-12-31T23:59:59Z', '294276-01-01T00:00:00Z',
    (now() + interval '6 minutes')::text, (now() + interval '1 day')::text, 'epoch', 'yesterday at noon', '2026-13-45'
  ] loop
    v_n := v_n + 1;
    perform pg_temp.t3802w_like('W1-21', format('a time outside the window or not a time (%s) is refused', v),
      pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, %L)::text$q$, v_host,
        json_build_object('kind', 'touch', 'channel', 'phone', 'direction', 'outbound', 'occurred_at', v)::text, 'w21-bad-' || lpad(v_n::text, 3, '0'))),
      'ERR:22023:invalid_occurred_at:%');
  end loop;
  perform pg_temp.t3802w_check('W1-21', 'none of those refusals changed anything', pg_temp.t3802w_snapshot(), v_snap);
  perform pg_temp.t3802w_check('W1-21', 'no log line sits outside the window',
    (select count(*)::text from public.crm_activity
      where not isfinite(occurred_at) or occurred_at < '2020-01-01 00:00:00+00' or occurred_at > clock_timestamp() + interval '5 minutes'), '0');

  v_n := 0;
  foreach v in array array[
    '2020-01-01T00:00:00Z', '2020-01-01T01:00:00+01:00', '2024-02-29T08:30:00-05:00',
    (now() - interval '1 day')::text, (now() + interval '4 minutes')::text
  ] loop
    v_n := v_n + 1;
    r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, %L::jsonb, %L)::text$q$, v_host,
           json_build_object('kind', 'touch', 'channel', 'phone', 'direction', 'outbound', 'occurred_at', v)::text, 'w21-good-' || lpad(v_n::text, 3, '0')));
    perform pg_temp.t3802w_check('W1-21', format('a time inside the window (%s) is kept exactly', v),
      (pg_temp.t3802w_get(r, 'activity', 'occurred_at')::timestamptz = v::timestamptz)::text, 'true');
  end loop;
  perform pg_temp.t3802w_check('W1-21', 'with no time sent, the entry is stamped now',
    (pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_log(%L, '{"kind": "note", "body": "Rang twice"}'::jsonb, 'w21-now-001')::text$q$, v_host)),
       'activity', 'occurred_at')::timestamptz between now() - interval '1 minute' and clock_timestamp() + interval '1 minute')::text, 'true');
end;
$w21$;

-- ---------------------------------------------------------------------------
-- W1-22 — a listing with discover visibility is a public listing.
-- ---------------------------------------------------------------------------
do $w22$
declare
  b record;
  r text;
begin
  for b in
    select * from (values
      ('38020000-0000-4000-c120-000000000011', 'a scheduled listing with discover visibility',         true),
      ('38020000-0000-4000-c120-000000000012', 'a draft with discover visibility',                      false),
      ('38020000-0000-4000-c120-000000000013', 'an ended listing with discover visibility',             false),
      ('38020000-0000-4000-c120-000000000014', 'a removed listing with discover visibility',            false),
      ('38020000-0000-4000-c120-000000000015', 'a scheduled listing with hidden (unlisted) visibility', false),
      ('38020000-0000-4000-c120-000000000016', 'a scheduled listing with private visibility',           false),
      ('38020000-0000-4000-c120-000000000004', 'no listing at all',                                     false)
    ) as v(id, label, want)
  loop
    perform pg_temp.t3802w_check('W1-22', 'is a brand with ' || b.label || ' a brand with a public listing',
      public.crm_brand_is_live(b.id::uuid)::text, b.want::text);
    r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_create('hosts', %L::jsonb, %L)::text$q$,
           json_build_object('name', 'W1-22 Host ' || right(b.id, 2), 'brand_id', b.id)::text, 'w22-host-' || right(b.id, 4)));
    -- [TEST-MOD #4847] M17: a host made with a brand starts at New lead whatever the listing; the scheduled run
    -- moves a brand with a public listing to Live. Only the start is checked here.
    perform pg_temp.t3802w_check('W1-22', 'a host linked to a brand with ' || b.label || ' starts at New lead (Live with a public listing)',
      pg_temp.t3802w_get(r, 'record', 'stage'), case when b.want then 'live' else 'prospect' end);
  end loop;
  perform pg_temp.t3802w_check('W1-22', 'the scheduled run agrees: nothing more to promote',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '0');
  perform pg_temp.t3802w_check('W1-22', 'the record view shows the linked brand has a listing',
    -- [TEST-MOD #4847] M27: links is the list of every brand and place; the main brand is its first brand.
    (select e->>'is_live' from jsonb_array_elements(pg_temp.t3802w_get(pg_temp.t3802w_as('partner', format($q$select public.crm_record_get(%L)::text$q$,
      (select id from public.crm_records where name = 'W1-22 Host 11'))), 'links')::jsonb) e where e->>'kind' = 'brand' and (e->>'is_main')::boolean), 'true');
end;
$w22$;

-- ---------------------------------------------------------------------------
-- W1-23 — a fault on the server is never recorded as a caller's mistake, and
-- one host that cannot be promoted does not stop the run. The fault is
-- planted with a trigger that exists only inside this block.
-- ---------------------------------------------------------------------------
create function pg_temp.t3802w_fault() returns trigger
language plpgsql as $fn$
begin
  if new.name = current_setting('t3802w.fault_name', true)
     and (tg_op = 'INSERT' or new.stage = 'live') then
    raise exception 'issue3802w planted fault' using errcode = '55000';
  end if;
  return new;
end;
$fn$;

do $w23$
declare
  c_items constant text := '[{"name": "W1-23 Bulk One"}, {"name": "W1-23 Bulk Two"}, {"name": ""}, {"name": "W1-23 Bulk Three"}]';
  r text;
  v_audit int;
  v_snap text;
  v_a text;
  v_b text;
  v_c text;
begin
  create trigger t3802w_fault before insert or update on public.crm_records
    for each row execute function pg_temp.t3802w_fault();

  -- Bulk add: a refused item is "invalid"; a fault stops the call.
  perform set_config('t3802w.fault_name', 'W1-23 Bulk Two', true);
  v_snap := pg_temp.t3802w_snapshot();
  v_audit := pg_temp.t3802w_audit();
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w23-bulk-0001')::text$q$, c_items));
  perform pg_temp.t3802w_like('W1-23', 'a fault on the server stops bulk add with a plain try-again message', r, 'ERR:PT409:try_again:%nothing was saved%');
  perform pg_temp.t3802w_check('W1-23', 'the message does not carry the database error', (r not like '%planted fault%' and r not like '%55000%')::text, 'true');
  perform pg_temp.t3802w_check('W1-23', 'nothing was saved, nothing was kept under the request key, and no audit row was written',
    pg_temp.t3802w_snapshot() || '/' || (pg_temp.t3802w_audit() - v_audit)::text
      || '/' || (select count(*)::text from public.crm_request_keys where request_key = 'w23-bulk-0001'), v_snap || '/0/0');

  -- The fault is gone: the SAME request, with the same key, now goes through.
  perform set_config('t3802w.fault_name', '', true);
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w23-bulk-0001')::text$q$, c_items));
  perform pg_temp.t3802w_check('W1-23', 'sent again with the same key, the request is carried out for real',
    jsonb_array_length(pg_temp.t3802w_jb(r)->'created')::text || '/' || jsonb_array_length(pg_temp.t3802w_jb(r)->'invalid')::text
      || '/' || coalesce(pg_temp.t3802w_jb(r)->>'replayed', 'not a replay'), '3/1/not a replay');
  perform pg_temp.t3802w_like('W1-23', 'the refused item is listed as invalid, with the reason',
    pg_temp.t3802w_jb(r)->'invalid'->0->>'error', 'invalid_name:%');
  perform pg_temp.t3802w_check('W1-23', 'and a third send is a replay of that answer',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_records_bulk_create('hosts', %L::jsonb, 'w23-bulk-0001')::text$q$, c_items)), 'replayed'), 'true');

  -- The scheduled run: three hosts are ready for Live; one cannot be saved.
  v_a := pg_temp.t3802w_get(pg_temp.t3802w_make('w23a', 'growth', 'hosts', '{"name": "W1-23 Run A", "brand_id": "38020000-0000-4000-c120-000000000021"}'), 'record', 'id');
  v_b := pg_temp.t3802w_get(pg_temp.t3802w_make('w23b', 'growth', 'hosts', '{"name": "W1-23 Run B", "brand_id": "38020000-0000-4000-c120-000000000022"}'), 'record', 'id');
  v_c := pg_temp.t3802w_get(pg_temp.t3802w_make('w23c', 'growth', 'hosts', '{"name": "W1-23 Run C", "brand_id": "38020000-0000-4000-c120-000000000023"}'), 'record', 'id');
  set local session_replication_role = replica;
  insert into public.events (id, brand_id, title, slug, visibility, status) values
    ('38020000-0000-4000-c420-000000000021', '38020000-0000-4000-c120-000000000021', 'Issue3802w run a', 'issue3802w-run-a-night', 'public', 'scheduled'),
    ('38020000-0000-4000-c420-000000000022', '38020000-0000-4000-c120-000000000022', 'Issue3802w run b', 'issue3802w-run-b-night', 'public', 'scheduled'),
    ('38020000-0000-4000-c420-000000000023', '38020000-0000-4000-c120-000000000023', 'Issue3802w run c', 'issue3802w-run-c-night', 'public', 'scheduled');
  set local session_replication_role = origin;
  -- [TEST-MOD #4847] dropped "three hosts are waiting for the run": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).

  perform set_config('t3802w.fault_name', 'W1-23 Run B', true);
  v_audit := pg_temp.t3802w_audit();
  perform pg_temp.t3802w_check('W1-23', 'the run promotes the two hosts it can and reports them',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '2');
  -- [TEST-MOD #4847] dropped "the host it could not promote is left exactly as it was": superseded by M17/M2 (issue_4847_brand_link and p1_outreach_model prove the new rule).
  perform pg_temp.t3802w_check('W1-23', 'the run recorded how many it skipped and how many it promoted',
    (select count(*)::text || '/' || max(admin_email) || '/' || max(metadata->>'failed') || '/' || max(metadata->>'promoted')
       from public.admin_audit_log where action = 'crm.reconcile_failed'), '1/system/1/2');
  perform pg_temp.t3802w_check('W1-23', 'audit rows for that run: one per promoted host and one for the skipped count',
    (pg_temp.t3802w_audit() - v_audit)::text, '3');

  -- A run for that one host fails the same quiet way and the link is untouched.
  perform pg_temp.t3802w_check('W1-23', 'a run for the one host promotes nothing and still answers',
    pg_temp.t3802w_as('postgres', format($q$select public.crm_reconcile_live(%L)::text$q$, v_b)), '0');

  -- The fault is gone: the next run picks the host up.
  perform set_config('t3802w.fault_name', '', true);
  v_audit := pg_temp.t3802w_audit();
  perform pg_temp.t3802w_check('W1-23', 'the next run promotes the host that was skipped',
    pg_temp.t3802w_as('postgres', $q$select public.crm_reconcile_live()::text$q$), '1');
  perform pg_temp.t3802w_check('W1-23', 'and that host is now Live',
    (select stage from public.crm_records where id = pg_temp.t3802w_uuid(v_b)), 'live');
  perform pg_temp.t3802w_check('W1-23', 'a clean run records no skipped count',
    (pg_temp.t3802w_audit() - v_audit)::text || '/' || (select count(*)::text from public.admin_audit_log where action = 'crm.reconcile_failed'), '1/2');

  drop trigger t3802w_fault on public.crm_records;
end;
$w23$;

-- ---------------------------------------------------------------------------
-- W1-24 — one rule for a creator at Booked or later: the agreement is marked
-- signed, whichever stage the card comes from and whichever route it takes
-- (a move, a skip over Booked, an undo, an add).
-- ---------------------------------------------------------------------------
do $w24$
declare
  v_from text;
  v_to text;
  v_agree text;
  v_n int := 0;
  v_id text;
  r text;
  v_act text;
  v_snap text;
  v_audit int;
begin
  foreach v_from in array array['identified', 'contacted', 'replied', 'negotiating', 'passed'] loop
    foreach v_agree in array array['<not set>', 'none', 'sent'] loop
      v_n := v_n + 1;
      r := pg_temp.t3802w_make('w24-' || v_n, 'growth', 'creators',
             (jsonb_build_object('name', 'W1-24 Creator ' || v_n)
                || case when v_agree = '<not set>' then '{}'::jsonb else jsonb_build_object('agreement', v_agree) end)::text);
      v_id := pg_temp.t3802w_id('w24-' || v_n);
      if v_from <> 'identified' then
        perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, %L, %L)::text$q$, v_id, v_from, 'Not this season'));
      end if;
      v_snap := pg_temp.t3802w_snapshot();
      v_audit := pg_temp.t3802w_audit();
      foreach v_to in array array['booked', 'posted'] loop
        perform pg_temp.t3802w_like('W1-24', format('from %s with the agreement %s, a move to %s is refused', v_from, v_agree, v_to),
          pg_temp.t3802w_as((array['growth', 'partner', 'admin', 'owner'])[1 + v_n % 4],
            format($q$select public.crm_record_move_stage(%L, %L)::text$q$, v_id, v_to)),
          'ERR:22023:agreement_required:%' || initcap(v_to) || '%');
      end loop;
      perform pg_temp.t3802w_check('W1-24', format('from %s with the agreement %s, the refusals changed nothing', v_from, v_agree),
        pg_temp.t3802w_snapshot() || '/' || (pg_temp.t3802w_audit() - v_audit)::text, v_snap || '/0');

      -- With the agreement signed, the same card goes straight to Posted.
      perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "signed"}'::jsonb)::text$q$, v_id));
      perform pg_temp.t3802w_check('W1-24', format('from %s, once the agreement is signed the card can go straight to Posted', v_from),
        pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'posted')::text$q$, v_id)), 'record', 'stage'), 'posted');
    end loop;
  end loop;

  -- Undo back into Posted needs it too.
  v_id := pg_temp.t3802w_id('w24-1');
  r := pg_temp.t3802w_as('growth', format($q$select public.crm_record_move_stage(%L, 'passed', 'Stopped posting')::text$q$, v_id));
  v_act := pg_temp.t3802w_get(r, 'activity_id');
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "sent"}'::jsonb)::text$q$, v_id));
  v_snap := pg_temp.t3802w_snapshot();
  perform pg_temp.t3802w_like('W1-24', 'an undo cannot put a creator back into Posted without a signed agreement',
    pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'ERR:22023:agreement_required:%Posted%');
  perform pg_temp.t3802w_check('W1-24', 'the refused undo changed nothing', pg_temp.t3802w_snapshot(), v_snap);
  perform pg_temp.t3802w_as('growth', format($q$select public.crm_record_update(%L, '{"agreement": "signed"}'::jsonb)::text$q$, v_id));
  perform pg_temp.t3802w_check('W1-24', 'with the agreement signed again, the undo puts the card back into Posted',
    pg_temp.t3802w_get(pg_temp.t3802w_as('growth', format($q$select public.crm_record_undo_stage_move(%L)::text$q$, v_act)), 'record', 'stage'), 'posted');

  -- Adding never places a card at Booked or later, one at a time or in bulk.
  perform pg_temp.t3802w_like('W1-24', 'an add cannot name a stage',
    pg_temp.t3802w_as('growth', $q$select public.crm_record_create('creators', '{"name": "W1-24 Staged", "stage": "posted"}'::jsonb, 'w24-add-stage')::text$q$),
    'ERR:22023:unknown_field:%');
  r := pg_temp.t3802w_as('growth', $q$select public.crm_records_bulk_create('creators',
         '[{"name": "W1-24 Bulk A", "agreement": "none"}, {"name": "W1-24 Bulk B", "agreement": "signed"}, {"name": "W1-24 Bulk C", "stage": "posted"}, {"name": "W1-24 Bulk D", "stage": "booked", "agreement": "signed"}]'::jsonb,
         'w24-bulk-0001')::text$q$);
  perform pg_temp.t3802w_check('W1-24', 'bulk add starts every card in the first stage and refuses an item that names a stage',
    (select string_agg(c->'record'->>'stage', '/' order by c->'record'->>'name') from jsonb_array_elements(pg_temp.t3802w_jb(r)->'created') c)
      || ' ' || jsonb_array_length(pg_temp.t3802w_jb(r)->'invalid')::text
      || ' ' || (select bool_and(i->>'error' like 'unknown_field:%')::text from jsonb_array_elements(pg_temp.t3802w_jb(r)->'invalid') i),
    'identified/identified 2 true');

  perform pg_temp.t3802w_check('W1-24', 'no creator is at Booked or later without a signed agreement',
    (select count(*)::text from public.crm_records where pipeline = 'creators' and stage in ('booked', 'posted') and deleted_at is null
        and agreement is distinct from 'signed' and name like 'W1-%'), '0');
  perform pg_temp.t3802w_check('W1-24', 'and the cards that got there all carry one',
    (select count(*)::text from public.crm_records where pipeline = 'creators' and stage = 'posted' and deleted_at is null
        and agreement = 'signed' and name like 'W1-24 Creator %'), '15');
end;
$w24$;

-- ---------------------------------------------------------------------------
-- Verdict (part 1). Every failed check is listed; one or more fails the suite.
-- ---------------------------------------------------------------------------
do $verdict$
declare
  v_total int;
  v_failed int;
  v_tests text;
  r record;
begin
  select count(*), count(*) filter (where not ok) into v_total, v_failed from t3802w_results;
  if v_total < 1000 then
    raise exception 'ISSUE-3802 WAVE1 FAIL: only % checks ran; the suite did not execute fully', v_total;
  end if;
  if v_failed > 0 then
    for r in select * from t3802w_results where not ok order by seq limit 80 loop
      raise warning 'ISSUE-3802 WAVE1 FAILED % | % | %', r.test, r.label, r.detail;
    end loop;
    select string_agg(distinct test, ', ' order by test) into v_tests from t3802w_results where not ok;
    raise exception 'ISSUE-3802 WAVE1 FAIL: % of % checks failed in: %', v_failed, v_total, v_tests;
  end if;
  raise notice 'ISSUE-3802 WAVE1 PASS (part 1): % checks across W1-1..W1-15, 0 failed', v_total;
end;
$verdict$;

rollback;

-- ===========================================================================
-- PART 2 — real concurrency. Two team rows, two accounts and a few pipeline
-- records are committed and removed.
-- ===========================================================================
create schema t3802w_race;
select count(*) = 0 as t3802w_made_dblink from pg_extension where extname = 'dblink' \gset
create extension if not exists dblink with schema t3802w_race;
select n.nspname as t3802w_dblink_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
 where e.extname = 'dblink' \gset
set search_path = public, :"t3802w_dblink_schema";
select set_config('t3802w.conn',
  format('host=127.0.0.1 port=%s dbname=%s user=%s password=%s',
         current_setting('port'), current_database(), current_user, :'t3802w_pw'), false) is not null as conn_ready;

create table t3802w_race.results (seq serial primary key, label text, ok boolean, detail text);

-- Leftovers from an interrupted earlier run, then this run's people. Two full
-- admins: that role needs no confirmed-mailbox column, which this image lacks
-- outside part 1.
begin;
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;
delete from public.crm_activity where actor_email like 'issue3802w-race-%'
   or record_id in (select id from public.crm_records where created_by like 'issue3802w-race-%');
delete from public.crm_record_owners where owner_email like 'issue3802w-race-%'
   or record_id in (select id from public.crm_records where created_by like 'issue3802w-race-%');
delete from public.crm_records where created_by like 'issue3802w-race-%';
delete from public.crm_request_keys where actor_email like 'issue3802w-race-%';
set local session_replication_role = replica;
delete from public.admin_audit_log where admin_email like 'issue3802w-race-%';
delete from public.admin_users where lower(btrim(email)) like 'issue3802w-race-%';
delete from auth.users where email like 'issue3802w-race-%';
insert into auth.users (id, email) values
  ('38020000-0000-4000-c900-000000000001', 'issue3802w-race-1@test.local'),
  ('38020000-0000-4000-c900-000000000002', 'issue3802w-race-2@test.local');
insert into public.admin_users (email, role, status, accepted_at) values
  ('issue3802w-race-1@test.local', 'admin', 'active', now()),
  ('issue3802w-race-2@test.local', 'admin', 'active', now());
insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by) values
  ('38020000-0000-4000-c910-000000000001', 'hosts', 'Issue3802w Race Card', 'prospect', 'issue3802w-race-1@test.local', 'issue3802w-race-1@test.local');
-- [TEST-MOD #4847] Reaching out needs a first touch (M2); Replied is legacy, so the later move is to Lost.
insert into public.crm_activity (record_id, kind, actor_email, channel, direction) values
  ('38020000-0000-4000-c910-000000000001', 'touch', 'issue3802w-race-1@test.local', 'whatsapp', 'outbound');
alter table public.crm_records enable trigger crm_4571_demo_stage_guard;  -- #4571 W4
commit;

do $race$
declare
  c_conn constant text := current_setting('t3802w.conn');
  v_c text;
  v_n int;
  v_pid int;
  v_waited boolean;
  v_r1 text;
  v_r2 text;
  v_err text;
  i int;
begin
  -- R-1: two people add the same name at the same moment.
  begin
    v_n := 0;
    foreach v_c in array array['t3802w_c1', 't3802w_c2'] loop
      v_n := v_n + 1;
      perform dblink_connect(v_c, c_conn);
      perform dblink_exec(v_c, 'begin');
      perform dblink_exec(v_c, 'set local role authenticated');
      perform * from dblink(v_c, format(
        $q$select set_config('request.jwt.claim.sub', '38020000-0000-4000-c900-00000000000%s', true) || set_config('request.jwt.claims', '{"sub":"38020000-0000-4000-c900-00000000000%s","role":"authenticated"}', true)$q$,
        v_n, v_n)) as t(x text);
    end loop;

    select x into v_r1 from dblink('t3802w_c1',
      $q$select public.crm_record_create('hosts', '{"name": "Issue3802w Race Venue"}'::jsonb, 'race-create-0001')::text$q$) as t(x text);
    select x into v_pid from dblink('t3802w_c2', 'select pg_backend_pid()') as t(x int);
    perform dblink_send_query('t3802w_c2',
      $q$select public.crm_record_create('hosts', '{"name": "issue3802w-race venue"}'::jsonb, 'race-create-0002')::text$q$);
    v_waited := false;
    for i in 1..200 loop
      select exists (select 1 from pg_locks l where l.pid = v_pid and not l.granted) into v_waited;
      exit when v_waited or dblink_is_busy('t3802w_c2') = 0;
      perform pg_sleep(0.05);
    end loop;
    insert into t3802w_race.results (label, ok, detail)
    values ('R-1 the second add waits for the first', v_waited, 'waited=' || v_waited::text);

    perform dblink_exec('t3802w_c1', 'commit');
    select x into v_r2 from dblink_get_result('t3802w_c2', false) as t(x text);
    v_err := coalesce(dblink_error_message('t3802w_c2'), '');
    perform * from dblink_get_result('t3802w_c2', false) as t(x text);
    perform dblink_exec('t3802w_c2', 'commit');

    insert into t3802w_race.results (label, ok, detail)
    values ('R-1 the first add is created', (v_r1::jsonb ->> 'status') = 'created', left(v_r1, 120));
    insert into t3802w_race.results (label, ok, detail)
    values ('R-1 the second add is told it is a duplicate of the first',
            coalesce((v_r2::jsonb ->> 'status') = 'duplicate' and (v_r2::jsonb #>> '{existing,id}') = (v_r1::jsonb #>> '{record,id}'), false),
            coalesce(left(v_r2, 160), '<null>') || ' ' || v_err);
    insert into t3802w_race.results (label, ok, detail)
    select 'R-1 exactly one record exists', count(*) = 1, count(*)::text
      from public.crm_records where pipeline = 'hosts' and name_key = 'issue3802wracevenue' and deleted_at is null;
  exception when others then
    insert into t3802w_race.results (label, ok, detail)
    values ('R-1 ran without an unexpected error', false, sqlstate || ': ' || sqlerrm);
  end;
  foreach v_c in array array['t3802w_c1', 't3802w_c2'] loop
    if v_c = any (coalesce(dblink_get_connections(), '{}')) then
      perform dblink_disconnect(v_c);
    end if;
  end loop;

  -- R-2: two people move the same card at the same moment.
  begin
    v_n := 0;
    foreach v_c in array array['t3802w_c1', 't3802w_c2'] loop
      v_n := v_n + 1;
      perform dblink_connect(v_c, c_conn);
      perform dblink_exec(v_c, 'begin');
      perform dblink_exec(v_c, 'set local role authenticated');
      perform * from dblink(v_c, format(
        $q$select set_config('request.jwt.claim.sub', '38020000-0000-4000-c900-00000000000%s', true) || set_config('request.jwt.claims', '{"sub":"38020000-0000-4000-c900-00000000000%s","role":"authenticated"}', true)$q$,
        v_n, v_n)) as t(x text);
    end loop;

    select x into v_r1 from dblink('t3802w_c1',
      $q$select public.crm_record_move_stage('38020000-0000-4000-c910-000000000001', 'contacted')::text$q$) as t(x text);
    select x into v_pid from dblink('t3802w_c2', 'select pg_backend_pid()') as t(x int);
    perform dblink_send_query('t3802w_c2',
      $q$select public.crm_record_move_stage('38020000-0000-4000-c910-000000000001', 'lost', 'Closed')::text$q$);
    v_waited := false;
    for i in 1..200 loop
      select exists (select 1 from pg_locks l where l.pid = v_pid and not l.granted) into v_waited;
      exit when v_waited or dblink_is_busy('t3802w_c2') = 0;
      perform pg_sleep(0.05);
    end loop;
    insert into t3802w_race.results (label, ok, detail)
    values ('R-2 the second move waits for the first', v_waited, 'waited=' || v_waited::text);

    perform dblink_exec('t3802w_c1', 'commit');
    select x into v_r2 from dblink_get_result('t3802w_c2', false) as t(x text);
    v_err := coalesce(dblink_error_message('t3802w_c2'), '');
    perform * from dblink_get_result('t3802w_c2', false) as t(x text);
    perform dblink_exec('t3802w_c2', 'commit');

    insert into t3802w_race.results (label, ok, detail)
    values ('R-2 both moves are answered',
            coalesce((v_r1::jsonb ->> 'changed') = 'true' and (v_r2::jsonb ->> 'changed') = 'true', false),
            coalesce(left(v_r1, 60), '<null>') || ' / ' || coalesce(left(v_r2, 60), '<null>') || ' ' || v_err);
    insert into t3802w_race.results (label, ok, detail)
    select 'R-2 the card ends in the later stage', stage = 'lost', stage
      from public.crm_records where id = '38020000-0000-4000-c910-000000000001';
    insert into t3802w_race.results (label, ok, detail)
    select 'R-2 the log has both moves, in order, each from the stage before it',
           coalesce(string_agg(from_stage || '>' || to_stage || ':' || actor_email, ',' order by created_at), '')
             = 'prospect>contacted:issue3802w-race-1@test.local,contacted>lost:issue3802w-race-2@test.local',
           coalesce(string_agg(from_stage || '>' || to_stage || ':' || actor_email, ',' order by created_at), '<none>')
      from public.crm_activity where record_id = '38020000-0000-4000-c910-000000000001' and kind = 'stage_move';
  exception when others then
    insert into t3802w_race.results (label, ok, detail)
    values ('R-2 ran without an unexpected error', false, sqlstate || ': ' || sqlerrm);
  end;
  foreach v_c in array array['t3802w_c1', 't3802w_c2'] loop
    if v_c = any (coalesce(dblink_get_connections(), '{}')) then
      perform dblink_disconnect(v_c);
    end if;
  end loop;
end;
$race$;

select count(*) as t3802w_race_total,
       count(*) filter (where not ok) as t3802w_race_failed,
       coalesce(string_agg(label || ' [' || coalesce(detail, '') || ']', '; ' order by seq) filter (where not ok), 'none') as t3802w_race_failures
  from t3802w_race.results \gset

-- Remove the committed rows, whatever the verdict.
begin;
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;
delete from public.crm_activity where actor_email like 'issue3802w-race-%'
   or record_id in (select id from public.crm_records where created_by like 'issue3802w-race-%');
delete from public.crm_record_owners where owner_email like 'issue3802w-race-%'
   or record_id in (select id from public.crm_records where created_by like 'issue3802w-race-%');
delete from public.crm_records where created_by like 'issue3802w-race-%';
delete from public.crm_request_keys where actor_email like 'issue3802w-race-%';
set local session_replication_role = replica;
delete from public.admin_audit_log where admin_email like 'issue3802w-race-%';
delete from public.admin_users where lower(btrim(email)) like 'issue3802w-race-%';
delete from auth.users where email like 'issue3802w-race-%';
alter table public.crm_records enable trigger crm_4571_demo_stage_guard;  -- #4571 W4
commit;
reset search_path;
\if :t3802w_made_dblink
drop extension if exists dblink;
\endif
drop schema t3802w_race cascade;

select (:t3802w_race_total < 7 or :t3802w_race_failed > 0) as t3802w_race_bad \gset
\if :t3802w_race_bad
  \echo 'ISSUE-3802 WAVE1 FAILED (part 2):' :t3802w_race_failures
  do $$ begin raise exception 'ISSUE-3802 WAVE1 FAIL: concurrency checks failed or did not run'; end $$;
\endif
\echo 'ISSUE-3802 WAVE1 PASS (part 2):' :t3802w_race_total 'concurrency checks, 0 failed'
