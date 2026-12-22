-- Issue #3802 (Wave 4, second part) -- one-time setup codes, the tools an
-- agent uses to add and change, Experience host, searchable identifiers and
-- the contact rule, on the fully replayed PG17 schema.
--
-- What it proves:
--   B-1   catalog: who may run each new function, the two new tables are
--         closed, the counts, and is_admin_user() is unchanged
--   B-2   a setup code: made by a person, stored as a digest, used once, for
--         its maker's key only; every refusal is one answer; the hourly limit
--   B-3   Experience host, and the lead type that maps to it
--   B-4   the normal form of an identifier (the table the admin web's twin is
--         held to), the cleaner, and duplicate detection by identifier
--   B-5   the contact rule: set, carried by every shape, lifted by a person,
--         never lifted or loosened by an agent
--   B-6   what an agent may log, as a truth table of 36 cases
--   B-7   add_records: 50 items in the caller's order, a repeat changes nothing
--   B-8   move_stage, set_owners, update_records, log_activity, record_reply,
--         upsert_record, check_contactable, find_records by identifier
--   B-9   request keys never replay across tools; one refused item never
--         stops the rest; a fault on the server saves nothing
--   B-10  the daily limit on records written
--   B-11  both self-check blocks pass as shipped and object to mistakes
-- Part 2 opens real sessions: two uses of one code at once, the first touch
-- logged twice at once, the same identifier added twice at once, and a
-- request that waits for its key's turn.
--
-- Run from the repository root as `supabase_admin` (it reads the migration
-- file and adds the sign-in columns this image lacks, removing them again).
-- Every key and code here is made at run time and never leaves this run.
-- Checks are RECORDED and reported together.

\set ON_ERROR_STOP on
\getenv t3802b_pw PGPASSWORD
-- [TEST-MOD-APPROVED #3802] Wave 2 adds one separately guarded sibling gateway;
-- [TEST-MOD-APPROVED #3720] Keep this legacy self-check scoped to the original
-- agent surface while accounting for both separately guarded sibling gateways.
-- [TEST-MOD-APPROVED #3802] Wave 6 carries the newest complete CRM self-check.
-- #4130: crm_team_pulse is a separately guarded dashboard reader, not a
-- pipeline command owned by the historical #3802 self-check.
-- #4255 (D3, D4): a Founding partner is a full-admin seat and team_manage (owner,
-- admin, partner) gates team changes, so the re-run self-check blocks below
-- check growth only for admin areas and accept the team_manage gate.
-- #4571 W3: the pr3 self-check also checks the four new client functions, the three new internal helpers and crm_record_watchers.
-- [TEST-MOD #4847 Flows M52] a flow booking keeps the booker's social on the card (flows_booking_link writes identifiers).
-- [TEST-MOD-APPROVED #4943] B7a: the re-run self-check expects crm_reconcile_live's command with the wake guard.
\set t3802b_check `sed -n '/^DO \$check\$/,/^\$check\$;/p' supabase/migrations/20271023003802_issue_3802_wave6_crm_import.sql | sed "s/btrim(j.command) = 'SELECT public.crm_reconcile_live()'/btrim(j.command) = 'SELECT public.crm_reconcile_live() WHERE public.issue_4943_b7a_wake_guard(''crm_reconcile_live'')'/" | sed "/WHERE n.nspname = 'public' AND p.proname LIKE/ s/$/ AND p.proname <> 'crm_team_pulse'/" | sed -e "s/admin_team_role_areas('partner')/admin_team_role_areas('growth')/g" -e "s/prosrc !~ 'admin_team_role/prosrc !~ 'team_manage|admin_team_role/" | sed -e "s/^    'public.crm_contact_check(text,jsonb)'$/    'public.crm_contact_check(text,jsonb)', 'public.crm_record_set_people(uuid,text\\[\\],text\\[\\],timestamp with time zone)', 'public.crm_record_work(uuid)', 'public.crm_calls_queue(date)', 'public.crm_identifier_set_followers(uuid,integer)', 'public.crm_demo_suggestions(uuid)', 'public.crm_demo_link(uuid,uuid,text)', 'public.crm_demo_create_record(uuid)', 'public.crm_demo_not_a_host(uuid)', 'public.crm_demo_unlink(uuid)', 'public.crm_demo_inbox()', 'public.crm_demo_inbox_count()', 'public.crm_records_archived_list(text)', 'public.crm_record_archive(uuid,text)', 'public.crm_record_unarchive(uuid)', 'public.crm_record_merge(uuid,uuid,text)', 'public.crm_record_unmerge(uuid)', 'public.crm_record_merges_json(uuid)', 'public.crm_duplicate_pairs(text)', 'public.crm_email_log_ingest(text,jsonb)', 'public.crm_outreach_numbers(date,date)', 'public.crm_cadence_state(uuid)', 'public.crm_cadence_sweep_status(uuid)', 'public.crm_cadence_sweep_preview()', 'public.crm_cadence_sweep_configure(text,uuid,text\\[\\],date)'/" -e "s/^    'public.admin_team_directory()',$/    'public.admin_team_directory()', 'public.crm_4571_people_overlap(uuid,text\\[\\],text\\[\\])', 'public.crm_notify_watchers(uuid,uuid,text,text,text)', 'public.crm_record_work_ids(uuid)', 'public.crm_record_has_demo(uuid)', 'public.crm_4571_demo_move_ok(uuid,text,text,text,timestamp with time zone)', 'public.crm_demo_stage_allowed(uuid,text)', 'public.crm_4571_demo_stage_guard()', 'public.crm_record_demos_json(uuid)', 'public.crm_demo_gate(public.crm_records)', 'public.crm_demo_needs_linking(uuid)', 'public.crm_demo_calendar_bits(uuid)', 'public.crm_4571_demo_candidates(uuid,text)', 'public.crm_4571_demo_link_core(public.book_call_leads,public.crm_records,text,text,text)', 'public.crm_demo_link_from_token(text,uuid)', 'public.crm_4571_demo_booking(uuid)', 'public.crm_4571_booking_icp(text)', 'public.crm_4571_w6_json(public.crm_records)', 'public.crm_4571_person_ctx()', 'public.crm_4571_email_of(text)', 'public.crm_4571_stage_at(uuid,timestamp with time zone)', 'public.crm_4571_suggest_replied(public.crm_records)', 'public.crm_4571_numbers_row(integer,integer,integer,integer,integer,integer)', 'public.crm_4571_cadence_config()', 'public.crm_4571_working_days_after(date,integer)', 'public.crm_4571_cadence(public.crm_records,date)', 'public.crm_4571_system_move(uuid,text,text,text)', 'public.crm_cadence_sweep(boolean,text)', 'public.crm_cadence_sweep_cron()', 'public.crm_4571_sweep_reader()', 'public.crm_4571_stage_move_ok(uuid,text,text,text,timestamp with time zone,uuid)', 'public.crm_4571_stage_refusal(text)', 'public.crm_4571_record_work_pairs(uuid\\[\\])', 'public.crm_4571_records_json(uuid\\[\\])',/" -e "s/^    'public.crm_import_receipts'$/    'public.crm_import_receipts', 'public.crm_record_watchers', 'public.crm_record_demos', 'public.crm_record_merges', 'public.crm_email_log', 'public.crm_cadence_sweep_runs', 'public.crm_cadence_sweep_actions'/"`
-- [TEST-MOD-APPROVED #3980] The work gateway (ops_agent_call) writes request rows and the key's last-used marker on the same rail.
-- #4571 W2: crm_record_log marks a wrong number bad, so it is one of the functions that write identifiers.
-- #4571 W3: crm_identifier_set_followers writes a handle's follower count.
-- [TEST-MOD #4847 M29] crm_record_update's field writer (identifiers included) is crm_4847_record_update_fields;
-- crm_record_update now only reads, checks and calls it, so it no longer writes identifiers itself.
\set t3802b_w4check `sed -n '/^DO \$w4check\$/,/^\$w4check\$;/p' supabase/migrations/20271016003802_issue_3802_wave4_drafts.sql | sed -e "s/'crm_record_create_core,crm_record_update'/'crm_4847_record_update_fields,crm_identifier_set_followers,crm_record_create_core,crm_record_log,crm_record_merge,crm_record_unmerge,flows_booking_link,whatsapp_thread_link'/" -e "/WHERE n.nspname = 'public' AND p.proname LIKE/ s/$/ AND p.proname <> 'team_agent_content_call' AND p.proname <> 'team_agent_product_truth_call'/" -e "s/'team_agent_call,team_agent_housekeeping'/'ops_agent_call,team_agent_call,team_agent_content_call,team_agent_housekeeping,team_agent_product_truth_call'/" -e "s/'admin_team_set_member,team_agent_call,team_agent_key_issue,team_agent_key_revoke,team_agent_resolve,team_agent_setup_redeem'/'admin_team_set_member,ops_agent_call,team_agent_call,team_agent_content_call,team_agent_key_issue,team_agent_key_revoke,team_agent_product_truth_call,team_agent_resolve,team_agent_setup_redeem'/" | sed -e "s/admin_team_role_areas('partner')/admin_team_role_areas('growth')/g" -e "s/prosrc !~ 'admin_team_role/prosrc !~ 'team_manage|admin_team_role/"`
\set t3802b_file `cat supabase/migrations/20270831003802_issue_3802_wave4_agent_write_setup.sql`

-- ===========================================================================
-- PART 1 -- one transaction, rolled back.
-- ===========================================================================
begin;
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists phone text;
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists deleted_at timestamptz;
create table if not exists auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  provider text not null,
  identity_data jsonb
);

create temp table t3802b_src (k text primary key, sql text) on commit drop;
insert into t3802b_src values ('check', :'t3802b_check'), ('w4check', :'t3802b_w4check'), ('file', :'t3802b_file');
-- [TEST-MOD #4847] the historical pr3 self-check pins the crm_ functions of its time. The outreach CRM's own
-- functions are vetted by their own self-checks and the #4847 suites, so they are outside its scope here, the
-- way #4130 left out crm_team_pulse.
create temp table t3802b_4847 (name text primary key) on commit drop;
insert into t3802b_4847 values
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
  -- [TEST-MOD #4847] M47 (audit fixes): five more, vetted by M47's suite and the XA-1 catalog check.
  ('crm_card_phone_search'),('crm_4847_norm_subject'),('crm_email_link'),('crm_4847_thread_reply_to'),
  ('crm_review_confirm_unchanged'),
  -- [TEST-MOD-APPROVED #4943] the Admin CRM board paging (20290305304943/20290305314943) adds eight crm_ functions: the client readers crm_board_page and crm_board_stamp (crm_ctx-gated, signed-in callers only, like crm_board_list) and six service-role helpers.
  ('crm_4943_board_bump'),('crm_4943_board_changes_compact'),('crm_4943_board_rows'),('crm_4943_board_stamp_value'),('crm_4943_business_line_refresh'),('crm_4943_business_line_set'),('crm_board_page'),('crm_board_stamp');
-- [TEST-MOD #4847] M60 retires the beta programme (crm_beta_leads_list, crm_beta_lead_to_host) and the booking's
-- direct card maker (crm_demo_create_record), so the historical self-check no longer lists them; its two new city-list
-- helpers (crm_region_choices, crm_region_city_choices) join the #4847 names vetted elsewhere.
update t3802b_src set sql = replace(replace(sql, E'    ''public.crm_beta_leads_list()'',\n    ''public.crm_beta_lead_to_host(uuid)'',\n', ''),
  '''public.crm_demo_create_record(uuid)'', ', '') where k = 'check';
update t3802b_src set sql = regexp_replace(sql, E'  IF has_function_privilege\\(''anon'', ''public\\.admin_beta_leads_list\\(\\)''.*?does not check for a full admin'';\n  END IF;\n', '') where k = 'check';
insert into t3802b_4847 values ('crm_region_choices'), ('crm_region_city_choices');
update t3802b_src set sql = replace(sql, 'AND p.proname <> ''crm_team_pulse''',
  'AND p.proname <> ''crm_team_pulse'' AND p.proname NOT IN (SELECT x.name FROM pg_temp.t3802b_4847 x)') where k = 'check';
-- [TEST-MOD #4847] P1 adds crm_record_move_stage(uuid,text,text,text,text,boolean) (a pipeline and the automation
-- switch) beside the four-argument form the connector still calls.
update t3802b_src set sql = replace(sql, 'IF v_n <> 1 OR (SELECT p.pronargs FROM pg_catalog.pg_proc p', 'IF v_n <> 2 OR (SELECT p.pronargs FROM pg_catalog.pg_proc p') where k = 'check';
-- [TEST-MOD #4847] M1 replaced the ICP CHECK constraints with the table of ICPs and one validating trigger on
-- crm_targets (crm_4847_target_icp_valid); it is the one trigger allowed there.
update t3802b_src set sql = replace(sql, E'AND NOT t.tgisinternal) THEN\n    RAISE EXCEPTION ''issue 3802 pr3 self-check: a trigger exists on a closed CRM evidence table''',
  E'AND NOT t.tgisinternal AND t.tgname <> ''crm_4847_target_icp_valid'') THEN\n    RAISE EXCEPTION ''issue 3802 pr3 self-check: a trigger exists on a closed CRM evidence table''') where k = 'check';

create temp table t3802b_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into t3802b_people (who, id, email) values
  ('owner',   '38020000-0000-4000-b000-000000000001', 'issue3802b-owner@test.local'),
  ('admin',   '38020000-0000-4000-b000-000000000002', 'issue3802b-admin@test.local'),
  ('growth',  '38020000-0000-4000-b000-000000000003', 'issue3802b-growth@test.local'),
  ('partner', '38020000-0000-4000-b000-000000000004', 'issue3802b-partner@test.local'),
  ('growth2', '38020000-0000-4000-b000-000000000005', 'issue3802b-growth2@test.local'),
  ('social',  '38020000-0000-4000-b000-000000000006', 'issue3802b-social@test.local'),
  ('leaver',  '38020000-0000-4000-b000-000000000007', 'issue3802b-leaver@test.local'),
  ('nobody',  '38020000-0000-4000-b000-000000000008', 'issue3802b-nobody@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from t3802b_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('issue3802b-owner@test.local', 'owner', 'active', now()),
  ('issue3802b-admin@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
select email, 'growth', 'active', now()
from t3802b_people where who in ('growth', 'growth2', 'social', 'leaver');
-- #4255: a Founding partner holds an admin_users seat now.
insert into public.admin_users (email, role, status, accepted_at)
select email, 'partner', 'active', now()
from t3802b_people where who = 'partner';

set local session_replication_role = replica;
insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
                                   bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers) values
  ('38020000-0000-4000-b200-000000000001', 'issue3802b-raleigh', 'Issue3802b Raleigh', 'United States', 'US', 35.7, -78.6, 35.6, -78.7, 35.8, -78.5, true);
insert into public.beta_access_leads (id, brand_type, brand_name, contact_name, city, email, consent, source) values
  ('38020000-0000-4000-b400-000000000001', array['experience_tour'], 'Issue3802b Tour One', 'Lead One', 'Nowhere', 'Issue3802b-Lead1@Test.Local', true, 'organiser_marketing'),
  ('38020000-0000-4000-b400-000000000002', array['restaurant'], 'Issue3802b Other Name', 'Lead Two', 'Nowhere', 'Issue3802b-Lead2@test.local', true, 'organiser_marketing');
set local session_replication_role = origin;

create temp table t3802b_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table t3802b_ids (k text primary key, v text) on commit drop;

-- Run one statement as a caller; its single text result, or
-- 'ERR:<sqlstate>:<message>'. A raised statement leaves nothing behind.
create function pg_temp.t3802b_as(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare
  v_id uuid;
  v_email text;
  v_out text;
begin
  if p_who not in ('anon', 'service') then
    select id, email into strict v_id, v_email from t3802b_people where who = p_who;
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
    else
      set local role authenticated;
      perform set_config('request.jwt.claim.sub', v_id::text, true);
      perform set_config('request.jwt.claim.email', v_email, true);
      perform set_config('request.jwt.claims',
        json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    end if;
    perform set_config('request.jwt.claim.role', '', true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;

create function pg_temp.t3802b_check(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
begin
  insert into t3802b_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 400), '<null>'), coalesce(p_want, '<null>')));
end;
$fn$;

create function pg_temp.t3802b_like(p_test text, p_label text, p_got text, p_pattern text) returns void
language plpgsql as $fn$
begin
  insert into t3802b_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 400), '<null>'), p_pattern));
end;
$fn$;

create function pg_temp.t3802b_get(p text, variadic p_path text[]) returns text
language plpgsql as $fn$
begin
  return p::jsonb #>> p_path;
exception when others then
  return p;
end;
$fn$;

create function pg_temp.t3802b_id(p_k text) returns text
language sql as $fn$ select v from t3802b_ids where k = p_k $fn$;

create function pg_temp.t3802b_keep(p_k text, p_v text) returns void
language sql as $fn$
  insert into t3802b_ids (k, v) values (p_k, p_v) on conflict (k) do update set v = excluded.v
$fn$;

-- "The request ended, some minutes ago": request rows written so far look
-- like rows from an earlier transaction, outside the per-minute window.
create function pg_temp.t3802b_next_request() returns void
language sql as $fn$
  update public.team_agent_calls
     set xact_id = '3'::xid8, started_at = started_at - interval '5 minutes'
   where xact_id <> '3'::xid8
$fn$;

-- A person in a browser session, after any agent request has ended.
create function pg_temp.t3802b_person(p_who text, p_sql text) returns text
language plpgsql as $fn$
begin
  perform pg_temp.t3802b_next_request();
  return pg_temp.t3802b_as(p_who, p_sql);
end;
$fn$;

create function pg_temp.t3802b_digest(p text) returns text
language sql as $fn$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $fn$;

create function pg_temp.t3802b_newkey(p_who text, p_agent text, p_label text) returns text
language plpgsql as $fn$
declare
  v text;
begin
  v := pg_temp.t3802b_person(p_who, format('select public.team_agent_key_create(%L)::text', p_agent));
  if v like 'ERR:%' then
    return v;
  end if;
  perform pg_temp.t3802b_keep(p_label, v::jsonb ->> 'key');
  perform pg_temp.t3802b_keep(p_label || '.id', v::jsonb ->> 'key_id');
  return v;
end;
$fn$;

-- One agent request, the way the edge function makes it.
create function pg_temp.t3802b_gw(p_label text, p_tool text, p_args text default '{}') returns text
language plpgsql as $fn$
begin
  perform pg_temp.t3802b_next_request();
  return pg_temp.t3802b_as('service', format('select public.team_agent_call(%L, %L, %L::jsonb, %L)::text',
    pg_temp.t3802b_digest(coalesce(pg_temp.t3802b_id(p_label), p_label)), p_tool, p_args, 'issue3802b-client/1.0'));
end;
$fn$;

-- A record made directly, for fixtures only.
create function pg_temp.t3802b_rec(p_pipe text, p_name text, p_stage text default null, p_rule text default null) returns uuid
language plpgsql as $fn$
declare
  v_id uuid;
begin
  insert into public.crm_records (pipeline, name, stage, stage_reason, created_by, updated_by,
                                  contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  values (p_pipe, p_name, coalesce(p_stage, case p_pipe when 'hosts' then 'prospect' else 'identified' end),
          case when p_stage in ('lost', 'passed') then 'fixture' end,
          'issue3802b-fixture', 'issue3802b-fixture',
          p_rule, case when p_rule is not null then 'Fixture reason' end,
          case when p_rule is not null then 'issue3802b-fixture' end, case when p_rule is not null then now() end)
  returning id into v_id;
  return v_id;
end;
$fn$;

-- One use of a setup code, as the edge function makes it. Any key in the
-- answer is masked, so a failed check never prints one.
create function pg_temp.t3802b_redeem(p_code text) returns text
language sql as $fn$
  select regexp_replace(
    pg_temp.t3802b_as('service', format('select public.team_agent_call(%L, %L, %L::jsonb, %L)::text',
      pg_temp.t3802b_digest(p_code), 'setup:redeem', '{}', 'x')),
    'mgla_[cx]_[A-Za-z0-9_-]{43}', '<a key>', 'g')
$fn$;

select pg_temp.t3802b_newkey('growth', 'claude', 'growth.claude') is not null as key_growth,
       pg_temp.t3802b_newkey('growth2', 'codex', 'growth2.codex') is not null as key_growth2,
       pg_temp.t3802b_newkey('partner', 'claude', 'partner.claude') is not null as key_partner,
       pg_temp.t3802b_newkey('admin', 'claude', 'admin.claude') is not null as key_admin,
       pg_temp.t3802b_newkey('owner', 'claude', 'owner.claude') is not null as key_owner;

-- ---------------------------------------------------------------------------
-- B-1 -- catalog.
-- ---------------------------------------------------------------------------
do $b1$
declare
  f record;
  t text;
begin
  for f in
    select * from (values
      ('public.crm_contact_check(text,jsonb)', true),
      ('public.team_agent_setup_create(text,text)', true),
      ('public.crm_ident_key(text,text)', false),
      ('public.crm_clean_identifiers(jsonb)', false),
      ('public.crm_identifier_hits(text,jsonb,uuid)', false),
      ('public.crm_phone_national(text)', false),
      ('public.crm_identifier_matches(text,jsonb,uuid)', false),
      ('public.crm_request_claim(text,text,jsonb)', false),
      ('public.crm_identifiers_json(uuid)', false),
      ('public.team_agent_person(text)', false),
      ('public.team_agent_key_issue(text,text,text,text)', false),
      ('public.team_agent_setup_redeem(text,text)', false),
      ('public.team_agent_call(text,text,jsonb,text)', false)
    ) as x(fn, client)
  loop
    perform pg_temp.t3802b_check('B-1', f.fn || ': grantees are exactly the expected roles',
      (select string_agg(distinct coalesce(g.rolname, 'PUBLIC'), ',' order by coalesce(g.rolname, 'PUBLIC'))
         from pg_proc p, aclexplode(p.proacl) a left join pg_roles g on g.oid = a.grantee
        where p.oid = f.fn::regprocedure and a.privilege_type = 'EXECUTE'
          and coalesce(g.rolname, 'PUBLIC') in ('PUBLIC', 'anon', 'authenticated', 'service_role')),
      case when f.client then 'authenticated,service_role' else 'service_role' end);
    perform pg_temp.t3802b_check('B-1', f.fn || ': pins an empty search path',
      (select ('search_path=""' = any (p.proconfig))::text from pg_proc p where p.oid = f.fn::regprocedure), 'true');
  end loop;
  foreach t in array array['public.crm_record_identifiers', 'public.team_agent_setup_codes'] loop
    perform pg_temp.t3802b_check('B-1', t || ': row security on, no policy, no trigger, nothing for a client role',
      (select c.relrowsecurity::text from pg_class c where c.oid = t::regclass)
        || '/' || (select count(*) from pg_policy where polrelid = t::regclass)
        -- [TEST-MOD #4847] M60: the card-link recheck (card_link_ident) is the one trigger on the identifiers table.
        || '/' || (select count(*) from pg_trigger where tgrelid = t::regclass and not tgisinternal and tgname <> 'card_link_ident')
        || '/' || (select count(*) from unnest(array['anon', 'authenticated']) r,
                     unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
                    where has_table_privilege(r, t, p)), 'true/0/0/0');
    perform pg_temp.t3802b_like('B-1', t || ': a signed-in person cannot read it',
      pg_temp.t3802b_as('growth', format('select count(*)::text from %s', t)), 'ERR:42501:%');
    perform pg_temp.t3802b_like('B-1', t || ': an anonymous caller cannot read it',
      pg_temp.t3802b_as('anon', format('select count(*)::text from %s', t)), 'ERR:42501:%');
  end loop;
  perform pg_temp.t3802b_check('B-1', 'the setup codes table has no foreign key',
    (select count(*)::text from pg_constraint where contype = 'f' and conrelid = 'public.team_agent_setup_codes'::regclass), '0');
  perform pg_temp.t3802b_check('B-1', 'the only foreign key of the identifiers table points at the records table',
    (select string_agg(confrelid::regclass::text, ',') from pg_constraint
      where contype = 'f' and conrelid = 'public.crm_record_identifiers'::regclass), 'crm_records');
  foreach t in array array['team_agent_setup_redeem(''x'', ''y'')', 'team_agent_key_issue(null, ''claude'', null, ''page'')',
                           'team_agent_person(''x'')', 'crm_ident_key(''email'', ''a@b.co'')',
                           'team_agent_call(''x'', ''setup:redeem'', ''{}''::jsonb, ''y'')'] loop
    perform pg_temp.t3802b_like('B-1', 'a signed-in person cannot run ' || split_part(t, '(', 1),
      pg_temp.t3802b_as('growth', 'select public.' || t || '::text'), 'ERR:42501:%');
    perform pg_temp.t3802b_like('B-1', 'an anonymous caller cannot run ' || split_part(t, '(', 1),
      pg_temp.t3802b_as('anon', 'select public.' || t || '::text'), 'ERR:42501:%');
  end loop;
  -- [TEST-MOD-APPROVED #3720] Wave 5 adds one closed sibling gateway; Wave 6
  -- adds the closed crm_record_sources_json helper.
  -- #4130: the separately guarded Team dashboard aggregate adds exactly one
  -- crm_ reader and does not broaden the agent write surface.
  -- [TEST-MOD #4847] M25 to M44 add a net 100 more crm_ functions, M47 five (named in issue_3802_normal_form_followup N-1).
  perform pg_temp.t3802b_check('B-1', 'there are exactly 18 team_agent_ functions and 372 crm_ functions (#4571 W3 adds seven, W4 twenty, W6 twenty-six, W7 two, the board speed fix two; [TEST-MOD #4847] the outreach CRM 262 with M50; [TEST-MOD-APPROVED #4943] the CRM board paging eight)',
    (select count(*) filter (where p.proname like 'team\_agent\_%')::text || '/' || count(*) filter (where p.proname like 'crm\_%')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'), '18/377'); -- [TEST-MOD #4847] M60: - 5 retired (beta, demo create, lead moves), + 2 city-list helpers
  perform pg_temp.t3802b_check('B-1', 'no agent function takes a person from its caller',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'team\_agent\_%'
        and exists (select 1 from unnest(coalesce(p.proargnames, array[]::text[])) a
                     where a ~* '(actor|email|uid|user|owner|via|role|address|person)')), '0');
  perform pg_temp.t3802b_check('B-1', 'is_admin_user() has the source it had before this migration',
    (select md5(prosrc) from pg_proc where oid = 'public.is_admin_user()'::regprocedure), 'dc5465a20a4246c6921be0469e261a8b');
  perform pg_temp.t3802b_check('B-1', 'the migration file never replaces it or the role functions',
    (select (sql !~* 'function\s+public\.(is_admin_user|admin_team_role|admin_team_can|admin_team_role_areas|admin_team_my_access)\M')::text
       from t3802b_src where k = 'file'), 'true');
  perform pg_temp.t3802b_check('B-1', 'the team writer keeps its signature, its grants and its owner-only gate',
    (select string_agg(distinct coalesce(g.rolname, 'PUBLIC'), ',' order by coalesce(g.rolname, 'PUBLIC'))
       from pg_proc p, aclexplode(p.proacl) a left join pg_roles g on g.oid = a.grantee
      where p.oid = 'public.admin_team_set_member(text,text,text)'::regprocedure and a.privilege_type = 'EXECUTE'
        and coalesce(g.rolname, 'PUBLIC') in ('PUBLIC', 'anon', 'authenticated', 'service_role'))
      || '/' || split_part(pg_temp.t3802b_person('growth', $q$select public.admin_team_set_member('issue3802b-growth2@test.local', 'growth', 'revoked')::text$q$), ':', 3)
      || '/' || (select status from public.admin_team_members where email = 'issue3802b-growth2@test.local'),
    'authenticated,service_role/forbidden/active');
  perform pg_temp.t3802b_check('B-1', 'the gateway writes only its own two tables',
    (select (p.prosrc !~* '(insert\s+into|update|delete\s+from|truncate|merge\s+into)\s+(only\s+)?(public\.)?(crm_|admin_|team_agent_setup)')::text
       from pg_proc p where p.oid = 'public.team_agent_call(text,text,jsonb,text)'::regprocedure), 'true');
  perform pg_temp.t3802b_check('B-1', 'the limits carry the three new numbers',
    (public.team_agent_limits() ->> 'setup_code_minutes') || '/' || (public.team_agent_limits() ->> 'setup_codes_per_hour')
      || '/' || (public.team_agent_limits() ->> 'key_wait_ms') || '/' || (public.team_agent_limits() ->> 'records_written_per_day'),
    '10/10/5000/20000');
end;
$b1$;

-- ---------------------------------------------------------------------------
-- B-2 -- setup codes.
-- ---------------------------------------------------------------------------
do $b2$
declare
  v text;
  v_code text;
  v_code2 text;
  v_old uuid := pg_temp.t3802b_id('growth.claude.id')::uuid;
  v_key text;
  v_refusal constant text := '{"setup": "invalid"}';
  i int;
begin
  v := pg_temp.t3802b_person('growth', $q$select public.team_agent_setup_create('claude', 'America/New_York')::text$q$);
  v_code := v::jsonb ->> 'code';
  perform pg_temp.t3802b_check('B-2', 'a growth person gets a code of the documented shape',
    (v_code ~ '^mgls_c_[A-Za-z0-9_-]{43}$')::text, 'true');
  perform pg_temp.t3802b_check('B-2', 'it ends ten minutes after it was made, and says a key will be replaced',
    (((v::jsonb ->> 'expires_at')::timestamptz - (v::jsonb ->> 'created_at')::timestamptz) = interval '10 minutes')::text
      || '/' || (v::jsonb ->> 'replaces_key') || '/' || (v::jsonb ->> 'agent'), 'true/true/claude');
  perform pg_temp.t3802b_check('B-2', 'the answer carries exactly the named keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v::jsonb) k), 'agent,code,created_at,expires_at,id,replaces_key');
  perform pg_temp.t3802b_check('B-2', 'its id is the row''s, and is neither the code nor its digest',
    (select (c.id::text = v::jsonb ->> 'id')::text from public.team_agent_setup_codes c where c.code_hash = pg_temp.t3802b_digest(v_code)), 'true');
  perform pg_temp.t3802b_check('B-2', 'the table holds its digest and nothing readable',
    (select count(*)::text from public.team_agent_setup_codes c where c.code_hash = pg_temp.t3802b_digest(v_code))
      || '/' || (select count(*) from public.team_agent_setup_codes c where to_jsonb(c)::text like '%' || v_code || '%'), '1/0');
  perform pg_temp.t3802b_check('B-2', 'the audit row holds neither the code nor its digest',
    (select count(*)::text || '/' || count(*) filter (where a.metadata::text like '%' || v_code || '%'
                                                        or a.metadata::text like '%' || pg_temp.t3802b_digest(v_code) || '%'
                                                        or a.target_id like '%mgls%')
       from public.admin_audit_log a where a.action = 'agent.setup_create' and a.admin_email = 'issue3802b-growth@test.local'), '1/0');
  perform pg_temp.t3802b_check('B-2', 'making a code changes nothing for the agent: the key still works',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'get_started'), 'ok'), 'true');
  perform pg_temp.t3802b_check('B-2', 'the person sees one code waiting, with no code in it',
    (pg_temp.t3802b_person('growth', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup' -> 0 ->> 'agent')
      || '/' || (select string_agg(k, ',' order by k)
                   from jsonb_object_keys(pg_temp.t3802b_person('growth', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup' -> 0) k),
    'claude/agent,created_at,expires_at,id,key_id,state,used_at');
  perform pg_temp.t3802b_check('B-2', 'that entry is this code, waiting, with no key yet',
    (select (e ->> 'id' = v::jsonb ->> 'id')::text || '/' || (e ->> 'state') || '/' || coalesce(e ->> 'key_id', 'none') || '/' || coalesce(e ->> 'used_at', 'none')
       from jsonb_array_elements(pg_temp.t3802b_person('growth', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup') e limit 1),
    'true/waiting/none/none');

  -- Refusals that never reach the row.
  perform pg_temp.t3802b_check('B-2', 'a digest that is not a digest is refused',
    pg_temp.t3802b_as('service', $q$select public.team_agent_call('nope', 'setup:redeem', '{}'::jsonb, 'x')::text$q$), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'an unknown code is refused',
    pg_temp.t3802b_as('service', format($q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'x')::text$q$,
      pg_temp.t3802b_digest('mgls_c_' || repeat('a', 43)))), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'a key handed over as a code is refused',
    pg_temp.t3802b_as('service', format($q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'x')::text$q$,
      pg_temp.t3802b_digest(pg_temp.t3802b_id('growth.claude')))), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'a code handed over as a key is refused like any wrong key',
    pg_temp.t3802b_as('service', format($q$select public.team_agent_call(%L, 'get_started', '{}'::jsonb, 'x')::text$q$,
      pg_temp.t3802b_digest(v_code))), '{"auth": "invalid"}');

  -- The exchange.
  perform pg_temp.t3802b_next_request();
  v := pg_temp.t3802b_as('service', format($q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'Setup Client/9')::text$q$,
    pg_temp.t3802b_digest(v_code)));
  v_key := v::jsonb ->> 'key';
  perform pg_temp.t3802b_check('B-2', 'the first use answers a key for the right agent',
    (v::jsonb ->> 'setup') || '/' || (v_key ~ '^mgla_c_[A-Za-z0-9_-]{43}$')::text || '/' || (v::jsonb ->> 'agent')
      || '/' || ((v::jsonb ->> 'key_prefix') = left(v_key, 14))::text, 'ok/true/claude/true');
  perform pg_temp.t3802b_check('B-2', 'the previous key for that agent is replaced at that moment',
    (select revoke_reason || '/' || revoked_by from public.team_agent_keys where id = v_old), 'replaced/issue3802b-growth@test.local');
  perform pg_temp.t3802b_check('B-2', 'the new key belongs to the code''s maker, remembers the zone and what connected',
    (select owner_email || '/' || agent || '/' || time_zone || '/' || last_used_client || '/' || (revoked_at is null)::text
       from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(v_key)),
    'issue3802b-growth@test.local/claude/America/New_York/Setup Client/9/true');
  perform pg_temp.t3802b_check('B-2', 'another person''s key, and this person''s other agent, are untouched',
    (select count(*)::text from public.team_agent_keys where revoked_at is null
      and owner_email in ('issue3802b-growth2@test.local', 'issue3802b-partner@test.local', 'issue3802b-admin@test.local', 'issue3802b-owner@test.local')), '4');
  perform pg_temp.t3802b_check('B-2', 'the key''s audit row says it came from a setup code and holds no key',
    (select (a.metadata ->> 'how') || '/' || (a.metadata::text not like '%' || v_key || '%')::text
       from public.admin_audit_log a where a.action = 'agent.key_create'
        and a.target_id = (select id::text from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(v_key))), 'setup_code/true');
  perform pg_temp.t3802b_check('B-2', 'the code row names the key it made',
    (select (consumed_at is not null)::text || '/' || (consumed_key_id = (select id from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(v_key)))::text
       from public.team_agent_setup_codes where code_hash = pg_temp.t3802b_digest(v_code)), 'true/true');
  perform pg_temp.t3802b_keep('growth.claude', v_key);
  perform pg_temp.t3802b_check('B-2', 'the person now sees that code as used, when, and which key it made; no code or digest is in the list',
    (select (e ->> 'state') || '/' || ((e ->> 'used_at') is not null)::text
              || '/' || (e ->> 'key_id' = (select id::text from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(v_key)))::text
              || '/' || (m.x::text !~ 'mgls_|[0-9a-f]{64}')::text
       from (select pg_temp.t3802b_person('growth', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup' as x) m,
            jsonb_array_elements(m.x) e where e ->> 'id' = (select c.id::text from public.team_agent_setup_codes c where c.code_hash = pg_temp.t3802b_digest(v_code))),
    'used/true/true/true');
  -- A key made by hand afterwards is not that code's doing: the entry does not move.
  perform pg_temp.t3802b_newkey('growth', 'claude', 'growth.claude.byhand');
  perform pg_temp.t3802b_check('B-2', 'a key made by hand later is not reported as that message having been used again',
    (select (e ->> 'state') || '/' || (e ->> 'key_id' = pg_temp.t3802b_id('growth.claude.byhand.id'))::text
       from jsonb_array_elements(pg_temp.t3802b_person('growth', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup') e
      where e ->> 'id' = (select c.id::text from public.team_agent_setup_codes c where c.code_hash = pg_temp.t3802b_digest(v_code))),
    'used/false');
  perform pg_temp.t3802b_keep('growth.claude', pg_temp.t3802b_id('growth.claude.byhand'));
  perform pg_temp.t3802b_check('B-2', 'the key from the exchange works',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'get_started'), 'result', 'me', 'email'), 'issue3802b-growth@test.local');
  perform pg_temp.t3802b_check('B-2', 'no request row was written for an exchange',
    (select count(*)::text from public.team_agent_calls where tool like 'setup%'), '0');

  -- A second use, and the other refusals, all one answer; none makes a key.
  perform pg_temp.t3802b_check('B-2', 'a second use of the same code is refused',
    pg_temp.t3802b_redeem(v_code), v_refusal);

  v_code := pg_temp.t3802b_person('growth2', $q$select public.team_agent_setup_create('codex')::text$q$)::jsonb ->> 'code';
  update public.team_agent_setup_codes set created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes'
   where code_hash = pg_temp.t3802b_digest(v_code);
  perform pg_temp.t3802b_check('B-2', 'a code past its ten minutes is refused',
    pg_temp.t3802b_redeem(v_code), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'the person sees it as expired',
    pg_temp.t3802b_person('growth2', 'select public.team_agent_keys_mine()::text')::jsonb #>> '{setup,0,state}', 'expired');

  v_code := pg_temp.t3802b_person('growth2', $q$select public.team_agent_setup_create('codex')::text$q$)::jsonb ->> 'code';
  v_code2 := pg_temp.t3802b_person('growth2', $q$select public.team_agent_setup_create('codex')::text$q$)::jsonb ->> 'code';
  perform pg_temp.t3802b_check('B-2', 'a newer code for the same agent ends the one before it',
    pg_temp.t3802b_redeem(v_code), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'the person sees the newest one as waiting and the ones before it as ended',
    (select string_agg(e ->> 'state', ',' order by e ->> 'created_at' desc)
       from jsonb_array_elements(pg_temp.t3802b_person('growth2', 'select public.team_agent_keys_mine()::text')::jsonb -> 'setup') e),
    'waiting,ended,ended');
  perform pg_temp.t3802b_check('B-2', 'through all of that growth2''s key was never replaced',
    (select (revoked_at is null)::text from public.team_agent_keys where id = pg_temp.t3802b_id('growth2.codex.id')::uuid), 'true');
  -- Disconnecting ends the code that is waiting.
  perform pg_temp.t3802b_person('growth2', format('select public.team_agent_key_revoke(%L)::text', pg_temp.t3802b_id('growth2.codex.id')));
  perform pg_temp.t3802b_check('B-2', 'disconnecting ends the waiting code too',
    pg_temp.t3802b_redeem(v_code2), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'and no key was made for growth2',
    (select count(*)::text from public.team_agent_keys where owner_email = 'issue3802b-growth2@test.local' and revoked_at is null), '0');

  -- The owner of a code loses access, or gains another way of signing in.
  v_code := pg_temp.t3802b_person('leaver', $q$select public.team_agent_setup_create('claude')::text$q$)::jsonb ->> 'code';
  perform pg_temp.t3802b_person('owner', $q$select public.admin_team_set_member('issue3802b-leaver@test.local', 'growth', 'revoked')::text$q$);
  perform pg_temp.t3802b_check('B-2', 'removing a person ends the code they had not used, without using it',
    (select (voided_at is not null)::text || '/' || (consumed_at is null)::text
       from public.team_agent_setup_codes where code_hash = pg_temp.t3802b_digest(v_code)), 'true/true');
  perform pg_temp.t3802b_check('B-2', 'a code whose maker was removed is refused',
    pg_temp.t3802b_redeem(v_code), v_refusal);
  -- Given access again inside the ten minutes, the old code stays ended.
  perform pg_temp.t3802b_person('owner', $q$select public.admin_team_set_member('issue3802b-leaver@test.local', 'partner', 'active')::text$q$);
  perform pg_temp.t3802b_check('B-2', 'a person given access again cannot use a code from before they were removed',
    pg_temp.t3802b_redeem(v_code) || '/' || (select count(*) from public.team_agent_keys where owner_email = 'issue3802b-leaver@test.local'),
    v_refusal || '/0');
  perform pg_temp.t3802b_person('owner', $q$select public.admin_team_set_member('issue3802b-leaver@test.local', 'growth', 'revoked')::text$q$);
  v_code := pg_temp.t3802b_person('social', $q$select public.team_agent_setup_create('claude')::text$q$)::jsonb ->> 'code';
  insert into auth.identities (user_id, provider) values ('38020000-0000-4000-b000-000000000006', 'google');
  perform pg_temp.t3802b_check('B-2', 'a code whose maker can now sign in another way is refused',
    pg_temp.t3802b_redeem(v_code), v_refusal);
  perform pg_temp.t3802b_check('B-2', 'neither refusal made a key; one code was ended and the other is used up',
    (select count(*)::text from public.team_agent_keys where owner_email in ('issue3802b-leaver@test.local', 'issue3802b-social@test.local'))
      || '/' || (select count(*) from public.team_agent_setup_codes
                  where owner_email = 'issue3802b-leaver@test.local' and voided_at is not null and consumed_at is null)
      || '/' || (select count(*) from public.team_agent_setup_codes
                  where owner_email = 'issue3802b-social@test.local' and consumed_at is not null and consumed_key_id is null), '0/1/1');
  perform pg_temp.t3802b_check('B-2', 'after a refusal nobody is acting',
    pg_temp.t3802b_as('service', format($q$select (public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'x') ->> 'setup')
       || '/' || coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), 'nobody')$q$, pg_temp.t3802b_digest(v_code))), 'invalid/nobody');

  -- A key that stops working because its person can no longer act ends the
  -- codes that person has not used.
  perform pg_temp.t3802b_newkey('growth2', 'claude', 'growth2.claude');
  v_code2 := pg_temp.t3802b_person('growth2', $q$select public.team_agent_setup_create('codex')::text$q$)::jsonb ->> 'code';
  update auth.users set banned_until = now() + interval '1 day' where id = '38020000-0000-4000-b000-000000000005';
  v := pg_temp.t3802b_gw('growth2.claude', 'get_started');
  perform pg_temp.t3802b_check('B-2', 'a key whose person may no longer act is turned off, and the code they had not used ends with it',
    v
      || '/' || (select revoke_reason from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(pg_temp.t3802b_id('growth2.claude')))
      || '/' || (select (voided_at is not null)::text || (consumed_at is null)::text from public.team_agent_setup_codes
                  where code_hash = pg_temp.t3802b_digest(v_code2)),
    '{"auth": "invalid"}/access_removed/truetrue');
  update auth.users set banned_until = null where id = '38020000-0000-4000-b000-000000000005';
  perform pg_temp.t3802b_check('B-2', 'able to act again, that person still cannot use the code from before',
    pg_temp.t3802b_redeem(v_code2), v_refusal);
  -- A key that has only gone unused for too long leaves a waiting code alone.
  perform pg_temp.t3802b_newkey('growth2', 'claude', 'growth2.claude');
  v_code2 := pg_temp.t3802b_person('growth2', $q$select public.team_agent_setup_create('codex')::text$q$)::jsonb ->> 'code';
  update public.team_agent_keys set created_at = now() - interval '91 days' where key_hash = pg_temp.t3802b_digest(pg_temp.t3802b_id('growth2.claude'));
  v := pg_temp.t3802b_gw('growth2.claude', 'get_started');
  perform pg_temp.t3802b_check('B-2', 'a key that went unused too long is turned off, and a waiting code is left alone',
    v
      || '/' || (select revoke_reason from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(pg_temp.t3802b_id('growth2.claude')))
      || '/' || (select (voided_at is null)::text from public.team_agent_setup_codes where code_hash = pg_temp.t3802b_digest(v_code2)),
    '{"auth": "invalid"}/idle/true');
  update public.team_agent_setup_codes set voided_at = now() where code_hash = pg_temp.t3802b_digest(v_code2);

  -- Who may make one.
  perform pg_temp.t3802b_like('B-2', 'a person without the pipelines cannot make a code',
    pg_temp.t3802b_person('nobody', $q$select public.team_agent_setup_create('claude')::text$q$), 'ERR:42501:forbidden:%');
  perform pg_temp.t3802b_like('B-2', 'an agent cannot make a code',
    pg_temp.t3802b_as('service', format($q$select (public.team_agent_call(%L, 'get_started', '{}'::jsonb, 'x') ->> 'ok')
       || '/' || public.team_agent_setup_create('claude')::text$q$, pg_temp.t3802b_digest(pg_temp.t3802b_id('partner.claude')))),
    'ERR:42501:forbidden: An agent cannot manage keys.%');
  perform pg_temp.t3802b_like('B-2', 'an unknown agent is refused in plain words',
    pg_temp.t3802b_person('partner', $q$select public.team_agent_setup_create('gemini')::text$q$), 'ERR:22023:invalid_agent: Choose Claude or Codex.');
  v_code := pg_temp.t3802b_person('partner', $q$select public.team_agent_setup_create('codex', 'Mars/Olympus')::text$q$)::jsonb ->> 'code';
  perform pg_temp.t3802b_check('B-2', 'a zone this server does not know is kept as not known, never as an error',
    (select (c.time_zone is null)::text from public.team_agent_setup_codes c where c.code_hash = pg_temp.t3802b_digest(v_code)), 'true');

  -- The eleventh in an hour.
  for i in 1..9 loop
    v := pg_temp.t3802b_person('partner', $q$select public.team_agent_setup_create('codex')::text$q$);
  end loop;
  perform pg_temp.t3802b_check('B-2', 'the tenth code in an hour is made', (v not like 'ERR:%')::text, 'true');
  perform pg_temp.t3802b_like('B-2', 'the eleventh is refused in plain words',
    pg_temp.t3802b_person('partner', $q$select public.team_agent_setup_create('codex')::text$q$),
    'ERR:22023:too_many_codes: You have copied 10 setup messages in the last hour.%');
  perform pg_temp.t3802b_check('B-2', 'only the newest of them is still waiting',
    (select count(*)::text from public.team_agent_setup_codes
      where owner_email = 'issue3802b-partner@test.local' and consumed_at is null and voided_at is null), '1');

  -- Housekeeping.
  update public.team_agent_setup_codes set created_at = now() - interval '8 days', expires_at = now() - interval '8 days' + interval '10 minutes'
   where owner_email = 'issue3802b-leaver@test.local';
  perform pg_temp.t3802b_as('service', 'select public.team_agent_housekeeping()::text');
  perform pg_temp.t3802b_check('B-2', 'the daily clean-up removes codes older than seven days and nothing younger',
    (select count(*) filter (where owner_email = 'issue3802b-leaver@test.local')::text || '/' || (count(*) filter (where owner_email = 'issue3802b-partner@test.local') > 0)::text
       from public.team_agent_setup_codes), '0/true');
end;
$b2$;

-- ---------------------------------------------------------------------------
-- B-3 -- Experience host.
-- ---------------------------------------------------------------------------
do $b3$
declare
  v text;
begin
  perform pg_temp.t3802b_check('B-3', 'hosts have seven ICPs, Experience host sixth',
    (select string_agg(i ->> 'id', ',' order by ord) from jsonb_array_elements(public.crm_pipeline_def('hosts') -> 'icps') with ordinality as t(i, ord)),
    'restaurant_bar,venue_gallery,event_organizer,community_host,trip_stay_host,experience_host,partner_org');
  perform pg_temp.t3802b_check('B-3', 'its label is Experience host',
    (select i ->> 'label' from jsonb_array_elements(public.crm_pipeline_def('hosts') -> 'icps') i where i ->> 'id' = 'experience_host'), 'Experience host');
  perform pg_temp.t3802b_check('B-3', 'creators still have their two',
    (select string_agg(i ->> 'id', ',') from jsonb_array_elements(public.crm_pipeline_def('creators') -> 'icps') i), 'ambassador,ugc_one_off');
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B3 Kayak Tours", "icp": "experience_host"}', 'b3-create-0001')::text$q$);
  perform pg_temp.t3802b_check('B-3', 'a host is accepted with it',
    pg_temp.t3802b_get(v, 'status') || '/' || pg_temp.t3802b_get(v, 'record', 'icp'), 'created/experience_host');
  perform pg_temp.t3802b_like('B-3', 'a creator is not',
    pg_temp.t3802b_person('growth', $q$select public.crm_record_create('creators', '{"name": "B3 Creator", "icp": "experience_host"}', 'b3-create-0002')::text$q$),
    'ERR:22023:invalid_icp:%');
  v := pg_temp.t3802b_person('admin', $q$select public.crm_target_set('38020000-0000-4000-b200-000000000001', 'experience_host', 5)::text$q$);
  perform pg_temp.t3802b_check('B-3', 'a target is accepted with it', pg_temp.t3802b_get(v, 'changed'), 'true');
  perform pg_temp.t3802b_check('B-3', 'an Experience / Tour lead maps to it',
    public.crm_beta_icp(array['experience_tour']) ->> 'icp', 'experience_host');
  perform pg_temp.t3802b_check('B-3', 'find_records accepts it as a filter',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "icp": ["experience_host"]}'), 'result', 'total'), '1');
  -- [TEST-MOD #4847] M60 retires the beta programme: a beta lead is no longer added to Hosts (a response is graded
  -- into its card from Flows > Responses), and both beta functions are gone.
  perform pg_temp.t3802b_check('B-3', 'the beta lead to host move is retired',
    ((to_regprocedure('public.crm_beta_lead_to_host(uuid)') is null) and (to_regprocedure('public.crm_beta_leads_list()') is null))::text, 'true');
end;
$b3$;

-- ---------------------------------------------------------------------------
-- B-4 -- identifiers. The table below is the one the admin web's twin of
-- crm_ident_key is asserted against (kind | value | normal form, "-" = not
-- usable); keep the two in step. A value written E'...' carries characters
-- nobody can see, as \uXXXX. The second table is the pairs of phone numbers
-- both sides match the same way (exact, national_number or none).
-- ---------------------------------------------------------------------------
create temp table t3802b_forms (kind text, value text, want text) on commit drop;
insert into t3802b_forms values
  ('email', ' A@B.co ', 'a@b.co'),
  ('email', 'Name.Surname+tag@Example.COM', 'name.surname+tag@example.com'),
  ('email', 'no-at-sign.example.com', '-'),
  ('email', 'two@@example.com', '-'),
  ('email', 'name@nodot', '-'),
  ('email', 'has space@example.com', '-'),
  ('email', '@example.com', '-'),
  ('email', 'a@b.c', 'a@b.c'),
  ('phone', '+234 (803) 555-0101', '+2348035550101'),
  ('phone', '00 44 20 7946 0958', '+442079460958'),
  ('phone', '0803 555 0101', '08035550101'),
  ('phone', '555-0101', '5550101'),
  ('phone', '12345', '-'),
  ('phone', '1234567890123456', '-'),
  ('phone', 'call me', '-'),
  ('phone', '+1 (919) 555.0103 ext', '+19195550103'),
  ('handle', 'https://www.instagram.com/Palm.Court/?hl=en', 'palm.court'),
  ('handle', '@Palm.Court', 'palm.court'),
  ('handle', 'palm.court', 'palm.court'),
  ('handle', '@x', '-'),
  ('handle', 'tiktok.com/@Some_Creator', 'some_creator'),
  ('handle', 'http://twitter.com/Mingla#top', 'mingla'),
  ('handle', 'x.com/mingla?s=20', 'mingla'),
  ('handle', 'www.youtube.com/@Chan-Nel', 'chan-nel'),
  ('handle', 'linkedin.com/in/jane-doe/', 'jane-doe'),
  ('handle', 'linkedin.com/company/mingla', 'mingla'),
  ('handle', 'facebook.com/PalmCourt', 'palmcourt'),
  ('handle', 'wa.me/2348035550101', '-'),
  ('handle', 'has space', '-'),
  ('handle', 'name@example.com', '-'),
  ('handle', 'https://example.com/someone', 'example.com/someone'),
  ('handle', 'https://linktr.ee/alice', 'linktr.ee/alice'),
  ('handle', 'https://linktr.ee/bob', 'linktr.ee/bob'),
  ('handle', 'https://linktr.ee', '-'),
  ('handle', 'https://linktr.ee/', '-'),
  ('handle', 'https://www.facebook.com/profile.php?id=100001', '100001'),
  ('handle', 'https://www.facebook.com/profile.php?id=100002', '100002'),
  ('handle', 'facebook.com/profile.php', '-'),
  ('handle', 'https://m.facebook.com/aliceskitchen', 'aliceskitchen'),
  ('handle', 'https://mobile.twitter.com/alice', 'alice'),
  ('handle', 'https://www.youtube.com/channel/UCabc123', 'UCabc123'),
  ('handle', 'https://www.youtube.com/channel/UCxyz789', 'UCxyz789'),
  ('handle', 'https://youtube.com/c/AliceCooks', 'alicecooks'),
  ('handle', 'https://www.youtube.com/user/alice', 'alice'),
  ('handle', 'https://www.instagram.com/p/Cabc123/', '-'),
  ('handle', 'https://www.instagram.com/reel/Cxyz/', '-'),
  ('handle', 'https://instagram.com/stories/alice/123', 'alice'),
  ('handle', 'https://www.instagram.com/explore', '-'),
  ('handle', 'https://www.instagram.com/', '-'),
  ('handle', 'instagram.com', '-'),
  ('handle', 'https://www.facebook.com/pages/Alice-Kitchen/12345', '12345'),
  ('handle', 'https://www.facebook.com/people/Alice/1000', '1000'),
  ('handle', 'https://www.facebook.com/groups/raleighfood', 'raleighfood'),
  ('handle', 'https://www.tiktok.com/@alice/video/123', 'alice'),
  ('handle', 'https://vm.tiktok.com/ZMabc/', 'vm.tiktok.com/ZMabc'),
  ('handle', 'https://t.me/alice', 't.me/alice'),
  ('handle', 'm.me/alice', 'm.me/alice'),
  ('handle', 'https://wa.me/2348035550101', '-'),
  ('handle', 'https://www.threads.net/@alice', 'threads.net/@alice'),
  ('handle', 'https://threads.net/@bob', 'threads.net/@bob'),
  ('handle', 'https://alicekitchen.com/contact', 'alicekitchen.com/contact'),
  ('handle', 'https://alicekitchen.com/a/b/?x=1#top', 'alicekitchen.com/a/b'),
  ('handle', 'https://example.com/profile?ref=1&id=77', 'example.com/profile?id=77'),
  ('handle', 'https://bit.ly/3abc', 'bit.ly/3abc'),
  ('handle', 'https://bit.ly/4xyz', 'bit.ly/4xyz'),
  ('handle', 'https://beacons.ai/alice', 'beacons.ai/alice'),
  ('handle', 'https://beacons.ai/bob', 'beacons.ai/bob'),
  ('handle', 'linkedin.com/in/alice-smith/', 'alice-smith'),
  ('handle', 'https://uk.linkedin.com/in/alice', 'alice'),
  ('handle', 'HTTP://WWW.INSTAGRAM.COM/Alice', 'alice'),
  ('handle', 'instagram.com/@alice', 'alice'),
  ('handle', 'tiktok.com/@@ab', '-'),
  ('handle', '@@alice', '-'),
  ('handle', 'alice@', '-'),
  ('handle', 'al ice', '-'),
  ('handle', 'alice/', 'alice'),
  ('handle', E'\uFF41\uFF4C\uFF49\uFF43\uFF45', '-'),
  ('handle', E'\u0430lice', '-'),
  ('handle', E'@ali\u200Dce', 'alice'),
  ('handle', E'\u202EB-', 'b-'),
  ('handle', E'ab\u000A', 'ab'),
  ('handle', E'https://instagram.com/alice\u200B', 'alice'),
  ('handle', E'\u3000\u202Eyoutube.com/@00zK9', '00zk9'),
  ('email', E'\uFEFFa@b.co', 'a@b.co'),
  ('email', E'a\u200B@b.co', 'a@b.co'),
  ('email', E'a@b.co\u00A0', 'a@b.co'),
  ('email', E'a\u2028b@c.co', '-'),
  ('phone', E'\u00A0+1\u00A0919\u00A0555\u00A00142', '+19195550142'),
  ('phone', '+44 (0)20 7745 7222', '+442077457222'),
  ('phone', '+234 0803 510 4237', '+2348035104237'),
  ('phone', '0044 20 9183 2907', '+442091832907'),
  ('phone', '44 20 5978 1961', '442059781961'),
  ('phone', '(0)803 555 0101', '8035550101'),
  ('phone', '+1 919 528 3273 ext 7', '+19195283273'),
  ('phone', '919-555-0142 x 12', '9195550142'),
  ('phone', 'https://wa.me/2348035550101', '+2348035550101'),
  ('phone', 'https://api.whatsapp.com/send?phone=2348035550101', '+2348035550101'),
  ('handle', 'linktr.ee', '-'),
  ('handle', '@linktr.ee', '-'),
  ('handle', '@instagram.com', '-'),
  ('handle', 'bit.ly', '-'),
  ('handle', 'alicekitchen.com', '-'),
  ('handle', '@palm.co', 'palm.co'),
  ('handle', 'https://bit.ly/3AbC', 'bit.ly/3AbC'),
  ('handle', 'https://bit.ly/3abc', 'bit.ly/3abc'),
  ('handle', 'https://linktr.ee/AliceCooks', 'linktr.ee/AliceCooks'),
  ('handle', 'https://beacons.ai/Alice', 'beacons.ai/Alice'),
  ('handle', 'https://www.youtube.com/watch?v=AbC_123xyz', 'youtube.com/watch?v=AbC_123xyz'),
  ('handle', 'https://www.youtube.com/watch?v=bbbbbbb&t=10', 'youtube.com/watch?v=bbbbbbb'),
  ('handle', 'https://www.youtube.com/watch', '-'),
  ('handle', 'https://x.com/i/status/1', '-'),
  ('handle', 'https://www.facebook.com/sharer.php?u=a', '-'),
  ('handle', 'https://www.facebook.com/pages', '-'),
  ('handle', 'https://www.instagram.com/explore/tags/food/', '-'),
  ('handle', 'https://api.whatsapp.com/send?phone=234803', '-'),
  ('handle', 'https://l.facebook.com/l.php?u=x', '-'),
  ('handle', 'https://t.co/abc', '-'),
  ('handle', 'https://xn--caf-dma.com/a', 'xn--caf-dma.com/a'),
  ('handle', repeat('a', 61), '-'),
  ('handle', repeat('a', 60), repeat('a', 60)),
  ('handle', '', '-');

create temp table t3802b_phones (a text, b text, want text) on commit drop;
insert into t3802b_phones values
  ('+44 (0)20 7745 7222', '+44 20 7745 7222', 'exact'),
  ('+234 0803 510 4237', '+234 803 510 4237', 'exact'),
  ('0044 20 9183 2907', '+44 20 9183 2907', 'exact'),
  ('44 20 5978 1961', '+44 20 5978 1961', 'national_number'),
  ('234 803 531 4648', '0803 531 4648', 'national_number'),
  ('1 919 556 9276', '(919) 556-9276', 'national_number'),
  ('+1 919 516 8305', '919 516 8305', 'national_number'),
  ('+234 803 559 3198', '0803 559 3198', 'national_number'),
  ('+44 20 8436 8694', '020 8436 8694', 'national_number'),
  ('803 576 5827', '0803 576 5827', 'national_number'),
  ('+44 7911 1745635', '07911 1745635', 'national_number'),
  ('+1 919 528 3273', '+1 919 528 3273 ext 7', 'exact'),
  ('+1 919 557 7821', '(219) 557-7821', 'none'),
  ('(919) 544-5600', '(219) 544-5600', 'none'),
  ('+44 7911 1691240', '+234 7911 1691240', 'none'),
  ('07911 1457280', '+234 7911 1457280', 'national_number'),
  ('0803 586 4839', '+44 803 586 4839', 'national_number'),
  ('+1 (219) 555-0142', '+1 (919) 555-0142', 'none'),
  ('+49 30 12345678', '+33 30 12345678', 'none'),
  ('+61 412 345 678', '+64 412 345 678', 'none'),
  ('+234 803 555 0101', '00234 803 555 0101', 'exact'),
  ('+1 919 555 0142', '919-555-0142 ext 7', 'national_number'),
  ('555-0142', '919 555 0142', 'national_number'),
  ('+1 919 555 0142', '+1 919 555 0143', 'none'),
  ('(919) 555-0142', '919.555.0142', 'exact'),
  ('https://wa.me/2348035550101', '+234 803 555 0101', 'exact'),
  ('https://api.whatsapp.com/send?phone=447911123456', '07911 123456', 'national_number'),
  ('+44 7911 123456', '555 3456', 'none'),
  ('+44 7911 123456', '0123456', 'none'),
  ('+44 7911 123456', '1123456', 'national_number'),
  ('44 020 5978 1961', '+44 20 5978 1961', 'national_number'),
  ('44 20 5978 1962', '+44 20 5978 1961', 'none'),
  ('33 20 5978 1961', '+44 20 5978 1961', 'none'),
  ('1 919 557 7821', '(919) 557-7821', 'national_number'),
  ('(219) 557-7821', '(919) 557-7821', 'none'),
  ('555 0142', '919 555 0143', 'none'),
  ('0 919 556 9276', '1 919 556 9276', 'national_number');

do $b4$
declare
  v text;
  v_a uuid;
  v_b uuid;
  v_c uuid;
  p record;
  v_bad text := '';
begin
  -- Phone numbers: every pair, asked both ways round.
  for p in select * from t3802b_phones loop
    v_c := pg_temp.t3802b_rec('creators', 'B4 phone pair ' || md5(p.a || p.b));
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_c, 'phone', p.a, public.crm_ident_key('phone', p.a), 'issue3802b-fixture');
    v := coalesce((select h.rule from public.crm_identifier_hits('creators',
           public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p.b))), null) h
          where h.record_id = v_c), 'none');
    if v is distinct from p.want then
      v_bad := v_bad || format('[%s ~ %s: got %s want %s] ', p.a, p.b, v, p.want);
    end if;
    delete from public.crm_record_identifiers where record_id = v_c;
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_c, 'phone', p.b, public.crm_ident_key('phone', p.b), 'issue3802b-fixture');
    v := coalesce((select h.rule from public.crm_identifier_hits('creators',
           public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p.a))), null) h
          where h.record_id = v_c), 'none');
    if v is distinct from p.want then
      v_bad := v_bad || format('[%s ~ %s: got %s want %s] ', p.b, p.a, v, p.want);
    end if;
    delete from public.crm_records where id = v_c;
  end loop;
  perform pg_temp.t3802b_check('B-4', 'every pair of phone numbers matches as documented, both ways round',
    (select count(*)::text from t3802b_phones) || ' ' || v_bad, '37 ');
  perform pg_temp.t3802b_check('B-4', 'a value of 200 characters is usable and one of 201 is not',
    (public.crm_ident_key('email', repeat('a', 195) || '@b.co') is not null)::text
      || '/' || (public.crm_ident_key('email', repeat('a', 196) || '@b.co') is null)::text, 'true/true');
  perform pg_temp.t3802b_like('B-4', 'a site with nothing after it is refused as a handle, in words that say why',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers('[{"kind": "handle", "value": "https://linktr.ee/"}]')::text$q$),
    'ERR:22023:invalid_identifier: "https://linktr.ee/" is not a usable handle. A handle is 2 to 60 letters, digits, dots or underscores, with or without @, or the link to a profile. A site on its own, a post, a search or a share link names no one.');
  perform pg_temp.t3802b_like('B-4', 'a share link is refused in words that say to paste the profile instead',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers('[{"kind": "handle", "value": "https://www.facebook.com/sharer.php?u=https://palm.example"}]')::text$q$),
    'ERR:22023:invalid_identifier: "https://www.facebook.com/sharer.php?u=https://palm.example" is a link that shares or forwards a page, not a profile. Paste the link to the profile itself instead.');
  perform pg_temp.t3802b_check('B-4', 'a WhatsApp link sent as a handle is kept as the phone number it is',
    public.crm_clean_identifiers('[{"kind": "handle", "value": "https://wa.me/2348035550101"}, {"kind": "handle", "value": "https://api.whatsapp.com/send?phone=447911123456"}]')::text,
    '[{"kind": "phone", "value": "https://wa.me/2348035550101", "platform": null, "value_key": "+2348035550101"}, {"kind": "phone", "value": "https://api.whatsapp.com/send?phone=447911123456", "platform": null, "value_key": "+447911123456"}]');
  perform pg_temp.t3802b_check('B-4', 'two people who each gave a short link of one site, differing only in case, are two keys',
    (public.crm_ident_key('handle', 'https://bit.ly/3AbC') <> public.crm_ident_key('handle', 'https://bit.ly/3abc'))::text
      || '/' || (public.crm_ident_key('handle', 'https://Instagram.com/Palm.Court') = public.crm_ident_key('handle', 'instagram.com/palm.court'))::text, 'true/true');
  perform pg_temp.t3802b_check('B-4', 'the platform is read from the address whatever its prefix',
    (select string_agg(coalesce(e ->> 'platform', '-'), ',' order by e ->> 'value_key')
       from jsonb_array_elements(public.crm_clean_identifiers('[{"kind": "handle", "value": "https://m.facebook.com/a1"}, {"kind": "handle", "value": "https://uk.linkedin.com/in/a2"}, {"kind": "handle", "value": "https://mobile.twitter.com/a3"}, {"kind": "handle", "value": "https://linktr.ee/a4"}]')) e),
    'facebook,linkedin,x,-');
  perform pg_temp.t3802b_check('B-4', 'every row of the normal-form table gives its documented key',
    (select coalesce(string_agg(kind || ':' || value || '=>' || coalesce(public.crm_ident_key(kind, value), '-'), '; '), 'all')
       from t3802b_forms where coalesce(public.crm_ident_key(kind, value), '-') is distinct from want), 'all');
  perform pg_temp.t3802b_check('B-4', 'the table holds at least 24 rows', (select (count(*) >= 24)::text from t3802b_forms), 'true');
  perform pg_temp.t3802b_check('B-4', 'an unknown kind or a missing value has no key',
    coalesce(public.crm_ident_key('fax', '12345678'), '-') || coalesce(public.crm_ident_key('email', null), '-'), '--');

  -- The cleaner.
  perform pg_temp.t3802b_check('B-4', 'the cleaner drops repeats, orders by kind then key, and reads the platform from a profile address',
    public.crm_clean_identifiers('[{"kind": "handle", "value": "https://instagram.com/Palm.Court"}, {"kind": "handle", "value": "@palm.court"},
                                    {"kind": "email", "value": " Hello@Palm.co "}, {"kind": "phone", "value": "+1 919 555 0100"}]')::text,
    '[{"kind": "email", "value": "Hello@Palm.co", "platform": null, "value_key": "hello@palm.co"}, {"kind": "handle", "value": "https://instagram.com/Palm.Court", "platform": "instagram", "value_key": "palm.court"}, {"kind": "phone", "value": "+1 919 555 0100", "platform": null, "value_key": "+19195550100"}]');
  perform pg_temp.t3802b_check('B-4', 'nothing in gives nothing out',
    coalesce(public.crm_clean_identifiers(null)::text, 'null') || '/' || coalesce(public.crm_clean_identifiers('null')::text, 'null')
      || '/' || public.crm_clean_identifiers('[]')::text, 'null/null/[]');
  perform pg_temp.t3802b_like('B-4', 'an unusable value is refused, naming its kind',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers('[{"kind": "email", "value": "nope"}]')::text$q$),
    'ERR:22023:invalid_identifier: "nope" is not a usable email. An email needs a name, an @ and a domain.');
  perform pg_temp.t3802b_like('B-4', 'an extra key is refused',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers('[{"kind": "email", "value": "a@b.co", "key": "a@b.co"}]')::text$q$),
    'ERR:22023:invalid_identifiers: Send identifiers as a list of at most 20 items%');
  perform pg_temp.t3802b_like('B-4', 'more than twenty are refused',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers((select jsonb_agg(jsonb_build_object('kind', 'email', 'value', 'n' || g || '@b.co')) from generate_series(1, 21) g))::text$q$),
    'ERR:22023:invalid_identifiers:%');
  perform pg_temp.t3802b_like('B-4', 'a platform on an email is refused',
    pg_temp.t3802b_as('service', $q$select public.crm_clean_identifiers('[{"kind": "email", "value": "a@b.co", "platform": "instagram"}]')::text$q$),
    'ERR:22023:invalid_identifiers: A platform goes with a handle only%');

  -- Create with identifiers; a second record with the same one.
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts',
    '{"name": "B4 Palm Court", "identifiers": [{"kind": "handle", "value": "@Palm.Court", "platform": "instagram"}, {"kind": "phone", "value": "+234 803 555 0101"}, {"kind": "email", "value": "hello@palmcourt.example"}]}',
    'b4-create-0001')::text$q$);
  v_a := (v::jsonb #>> '{record,id}')::uuid;
  perform pg_temp.t3802b_check('B-4', 'a record is created with its three identifiers, as typed and in their normal form',
    -- #4571 W2: each identifier also carries its id (random here, so left out) and its ok/bad status.
    pg_temp.t3802b_get(v, 'status') || '/' || (select jsonb_agg(i - 'id' order by o) from jsonb_array_elements(v::jsonb #> '{record,identifiers}') with ordinality x(i, o))::text,
    -- #4571 W3: and when it went bad and its follower count (none yet).
    'created/[{"key": "hello@palmcourt.example", "kind": "email", "value": "hello@palmcourt.example", "bad_at": null, "status": "ok", "platform": null, "followers": null, "bad_reason": null, "followers_at": null}, {"key": "palm.court", "kind": "handle", "value": "@Palm.Court", "bad_at": null, "status": "ok", "platform": "instagram", "followers": null, "bad_reason": null, "followers_at": null}, {"key": "+2348035550101", "kind": "phone", "value": "+234 803 555 0101", "bad_at": null, "status": "ok", "platform": null, "followers": null, "bad_reason": null, "followers_at": null}]');
  perform pg_temp.t3802b_check('B-4', 'the audit row counts the identifiers and holds none of them',
    (select (a.metadata ->> 'identifiers') || '/' || (a.metadata::text !~* 'palm\.court|5550101|hello@')::text
       from public.admin_audit_log a where a.action = 'crm.record_create' and a.target_id = v_a::text), '3/true');
  v := pg_temp.t3802b_person('growth2', $q$select public.crm_record_create('hosts',
    '{"name": "B4 Another Name", "identifiers": [{"kind": "handle", "value": "instagram.com/palm.court"}]}', 'b4-create-0002')::text$q$);
  perform pg_temp.t3802b_check('B-4', 'a different name with the same handle, written as a profile address, is a duplicate by identifier',
    pg_temp.t3802b_get(v, 'status') || '/' || pg_temp.t3802b_get(v, 'reason') || '/' || pg_temp.t3802b_get(v, 'existing', 'id')
      || '/' || pg_temp.t3802b_get(v, 'matched_on', '0', 'rule') || '/' || pg_temp.t3802b_get(v, 'others'),
    'duplicate/identifier/' || v_a || '/exact/0');
  v := pg_temp.t3802b_person('growth2', $q$select public.crm_record_create('hosts',
    '{"name": "B4 Local Phone", "identifiers": [{"kind": "phone", "value": "0803 555 0101"}]}', 'b4-create-0003')::text$q$);
  perform pg_temp.t3802b_check('B-4', 'a phone number in its local form matches by its national number',
    pg_temp.t3802b_get(v, 'status') || '/' || pg_temp.t3802b_get(v, 'reason') || '/' || pg_temp.t3802b_get(v, 'matched_on', '0', 'rule'),
    'duplicate/identifier/national_number');
  v := pg_temp.t3802b_person('growth2', $q$select public.crm_record_create('hosts', '{"name": "b4 palm  court"}', 'b4-create-0004')::text$q$);
  perform pg_temp.t3802b_check('B-4', 'a duplicate by name says so', pg_temp.t3802b_get(v, 'status') || '/' || pg_temp.t3802b_get(v, 'reason'), 'duplicate/name');
  perform pg_temp.t3802b_check('B-4', 'none of those made a record',
    (select count(*)::text from public.crm_records where name like 'B4 %'), '1');
  v := pg_temp.t3802b_person('growth2', $q$select public.crm_record_create('hosts',
    '{"name": "B4 Shared Manager", "identifiers": [{"kind": "email", "value": "hello@palmcourt.example"}], "allow_shared_identifier": true}', 'b4-create-0005')::text$q$);
  v_b := (v::jsonb #>> '{record,id}')::uuid;
  perform pg_temp.t3802b_check('B-4', 'a person may add anyway', pg_temp.t3802b_get(v, 'status'), 'created');
  perform pg_temp.t3802b_like('B-4', 'the same in the creators pipeline is not a duplicate of a host',
    pg_temp.t3802b_person('growth', $q$select public.crm_record_create('creators',
      '{"name": "B4 Creator", "identifiers": [{"kind": "handle", "value": "palm.court"}]}', 'b4-create-0006')::text$q$), '%"status": "created"%');

  -- Update.
  perform pg_temp.t3802b_like('B-4', 'adding an identifier another record holds is refused, naming that record',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": [{"kind": "email", "value": "hello@palmcourt.example"}, {"kind": "handle", "value": "palm.court"}]}')::text$q$, v_b)),
    'ERR:22023:duplicate_identifier: "@Palm.Court" already belongs to "B4 Palm Court" in Hosts. Open that record instead.');
  -- A person may keep it anyway; an agent may not.
  v := pg_temp.t3802b_gw('growth.claude', 'update_records', format('{"updates": [{"id": "%s", "changes": {"identifiers": [{"kind": "email", "value": "hello@palmcourt.example"}, {"kind": "handle", "value": "palm.court"}], "allow_shared_identifier": true}}]}', v_b));
  perform pg_temp.t3802b_check('B-4', 'an agent cannot keep a contact detail another record holds, and says who can',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'token') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'message')
      || '/' || (select count(*) from public.crm_record_identifiers where record_id = v_b),
    'field_not_for_agents/Only a person can keep a contact detail that another record also holds. Ask your person./1');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": [{"kind": "email", "value": "hello@palmcourt.example"}, {"kind": "handle", "value": "palm.court"}], "allow_shared_identifier": true}')::text$q$, v_b));
  perform pg_temp.t3802b_check('B-4', 'a person may keep it anyway on a change, as on a new record',
    case when v like 'ERR:%' then v else
      pg_temp.t3802b_get(v, 'changed') || '/' || jsonb_array_length(v::jsonb #> '{record,identifiers}')
        || '/' || (select count(*) from public.crm_record_identifiers where kind = 'handle' and value_key = 'palm.court'
                    and record_id in (v_a, v_b)) end, 'true/2/2');
  perform pg_temp.t3802b_like('B-4', 'the flag takes true or false and nothing else',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"allow_shared_identifier": "yes"}')::text$q$, v_b)),
    'ERR:22023:invalid_value: "allow_shared_identifier" takes true or false.');
  perform pg_temp.t3802b_check('B-4', 'the flag alone changes nothing and is never stored',
    pg_temp.t3802b_get(pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"allow_shared_identifier": true}')::text$q$, v_b)), 'changed'), 'false');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": [{"kind": "email", "value": "hello@palmcourt.example"}, {"kind": "handle", "value": "shared.manager", "platform": "tiktok"}]}')::text$q$, v_b));
  perform pg_temp.t3802b_check('B-4', 'a record that already shares a detail can still gain one of its own',
    pg_temp.t3802b_get(v, 'changed') || '/' || jsonb_array_length(v::jsonb #> '{record,identifiers}'), 'true/2');
  perform pg_temp.t3802b_check('B-4', 'the same list again, in another order, changes nothing',
    pg_temp.t3802b_get(pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": [{"kind": "handle", "value": "@Shared.Manager", "platform": "tiktok"}, {"kind": "email", "value": "HELLO@palmcourt.example"}]}')::text$q$, v_b)), 'changed'), 'false');
  perform pg_temp.t3802b_check('B-4', 'the audit row of the change counts identifiers and holds none',
    (select (a.metadata #>> '{before,identifiers}') || '>' || (a.metadata #>> '{after,identifiers}') || '/' || (a.metadata::text !~* 'shared\.manager|hello@')::text
       from public.admin_audit_log a where a.action = 'crm.record_update' and a.target_id = v_b::text order by a.created_at desc limit 1), '2>2/true');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": []}')::text$q$, v_b));
  perform pg_temp.t3802b_check('B-4', 'removing all identifiers leaves none',
    pg_temp.t3802b_get(v, 'changed') || '/' || (v::jsonb #> '{record,identifiers}')::text
      || '/' || (select count(*) from public.crm_record_identifiers where record_id = v_b), 'true/[]/0');
  perform pg_temp.t3802b_check('B-4', 'the stored key always equals the function''s answer',
    (select count(*)::text from public.crm_record_identifiers i where i.value_key is distinct from public.crm_ident_key(i.kind, i.value)), '0');
  perform pg_temp.t3802b_like('B-4', 'a row whose key is not the normal form cannot be stored',
    pg_temp.t3802b_as('service', format($q$insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by) values (%L, 'email', 'A@B.co', 'A@B.co', 'x') returning id::text$q$, v_b)),
    'ERR:23514:%');
  perform pg_temp.t3802b_keep('b4.a', v_a::text);
  perform pg_temp.t3802b_keep('b4.b', v_b::text);
end;
$b4$;

-- ---------------------------------------------------------------------------
-- B-5 -- the contact rule.
-- ---------------------------------------------------------------------------
do $b5$
declare
  v text;
  v_a uuid := pg_temp.t3802b_id('b4.a')::uuid;
begin
  perform pg_temp.t3802b_like('B-5', 'Do not contact without a reason is refused',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"contact_rule": "do_not_contact"}')::text$q$, v_a)),
    'ERR:22023:reason_required: Say in one line why, so the next person and their agent know.');
  perform pg_temp.t3802b_like('B-5', 'an unknown rule is refused, naming the two',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"contact_rule": "ignore", "contact_rule_reason": "x"}')::text$q$, v_a)),
    'ERR:22023:invalid_contact_rule: ignore is not a contact rule. Use do_not_contact, warm_intro_only, or leave it empty.');
  perform pg_temp.t3802b_like('B-5', 'a reason with no rule is refused',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"contact_rule_reason": "x"}')::text$q$, v_a)),
    'ERR:22023:invalid_contact_rule: A reason goes with a contact rule.%');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"contact_rule": "warm_intro_only", "contact_rule_reason": "  Knows  the founder "}')::text$q$, v_a));
  perform pg_temp.t3802b_check('B-5', 'with a reason it is set, with who and when',
    pg_temp.t3802b_get(v, 'record', 'contact_rule') || '/' || pg_temp.t3802b_get(v, 'record', 'contact_rule_reason')
      || '/' || pg_temp.t3802b_get(v, 'record', 'contact_rule_by') || '/' || (pg_temp.t3802b_get(v, 'record', 'contact_rule_at') is not null)::text,
    'warm_intro_only/Knows the founder/issue3802b-growth@test.local/true');
  -- An agent, on a record that carries a rule: the rule, its reason, the
  -- name and the contact details it holds are a person's to change.
  v := pg_temp.t3802b_gw('partner.claude', 'update_records', format(
    '{"updates": [{"id": "%1$s", "changes": {"contact_rule": "do_not_contact"}},
                  {"id": "%1$s", "changes": {"contact_rule": null}},
                  {"id": "%1$s", "changes": {"contact_rule_reason": "Cleared, fine to contact"}},
                  {"id": "%1$s", "changes": {"name": "B4 Renamed By Agent"}},
                  {"id": "%1$s", "changes": {"identifiers": []}},
                  {"id": "%1$s", "changes": {"identifiers": [{"kind": "handle", "value": "@Palm.Court", "platform": "tiktok"}, {"kind": "phone", "value": "+234 803 555 0101"}, {"kind": "email", "value": "hello@palmcourt.example"}]}},
                  {"id": "%1$s", "changes": {"identifiers": [{"kind": "handle", "value": "@Palm.Court", "platform": "instagram"}, {"kind": "phone", "value": "+234 803 555 0101"}, {"kind": "email", "value": "other@palmcourt.example"}]}}]}', v_a));
  perform pg_temp.t3802b_check('B-5', 'an agent cannot tighten, lift, re-reason, rename, or remove or replace a contact detail',
    (select string_agg(coalesce(e #>> '{error,token}', e ->> 'status'), ',' order by ord)
       from jsonb_array_elements(v::jsonb #> '{result,results}') with ordinality as t(e, ord)),
    'contact_rule_locked,contact_rule_locked,contact_rule_locked,contact_rule_locked,contact_rule_locked,contact_rule_locked,contact_rule_locked');
  perform pg_temp.t3802b_check('B-5', 'the refusal tells the agent what to do',
    pg_temp.t3802b_get(v, 'result', 'results', '1', 'error', 'message'),
    '"B4 Palm Court" carries a contact rule, so its name, its contact details, the rule and its reason are a person''s to change. You can add a contact detail. Tell your person what you would change.');
  perform pg_temp.t3802b_check('B-5', 'through all of that the record is as the person left it',
    (select c.name || '/' || c.contact_rule || '/' || c.contact_rule_reason || '/' || c.contact_rule_by
              || '/' || (select count(*) from public.crm_record_identifiers i where i.record_id = c.id)
       from public.crm_records c where c.id = v_a),
    'B4 Palm Court/warm_intro_only/Knows the founder/issue3802b-growth@test.local/3');
  v := pg_temp.t3802b_gw('partner.claude', 'update_records', format(
    '{"updates": [{"id": "%1$s", "changes": {"identifiers": [{"kind": "handle", "value": "@Palm.Court", "platform": "instagram"}, {"kind": "phone", "value": "+234 803 555 0101"}, {"kind": "email", "value": "hello@palmcourt.example"}, {"kind": "email", "value": "bookings@palmcourt.example"}]}},
                  {"id": "%1$s", "changes": {"contact_rule": "warm_intro_only", "contact_rule_reason": "Knows the founder", "next_action": "Ask Tunde"}}]}', v_a));
  perform pg_temp.t3802b_check('B-5', 'an agent can add a contact detail, and change what is not about who they are or whether to contact them',
    (v::jsonb #>> '{result,results,0,status}') || '/' || jsonb_array_length(v::jsonb #> '{result,results,0,record,identifiers}')
      || '/' || (v::jsonb #>> '{result,results,1,status}') || '/' || (v::jsonb #>> '{result,results,1,record,next_action}')
      || '/' || (v::jsonb #>> '{result,results,1,record,contact_rule_by}'),
    'updated/4/updated/Ask Tunde/issue3802b-growth@test.local');
  v := pg_temp.t3802b_gw('partner.claude', 'update_records', format(
    '{"updates": [{"id": "%s", "changes": {"contact_rule": "warm_intro_only", "contact_rule_reason": "Met at the fair"}}]}', pg_temp.t3802b_id('b4.b')));
  perform pg_temp.t3802b_check('B-5', 'an agent can put a rule on a record that has none',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,0,record,contact_rule_by}'), 'updated/issue3802b-partner@test.local');
  perform pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"contact_rule": null}')::text$q$, pg_temp.t3802b_id('b4.b')));
  -- The person tightens it.
  perform pg_temp.t3802b_person('growth2', format($q$select public.crm_record_update(%L, '{"contact_rule": "do_not_contact", "contact_rule_reason": "Seth''s personal contact"}')::text$q$, v_a));
  -- Every shape carries it.
  v := pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "B4 Palm"}');
  perform pg_temp.t3802b_check('B-5', 'find_records carries it',
    pg_temp.t3802b_get(v, 'result', 'records', '0', 'contact_rule') || '/' || pg_temp.t3802b_get(v, 'result', 'records', '0', 'contact_rule_reason'),
    'do_not_contact/Seth''s personal contact');
  perform pg_temp.t3802b_check('B-5', 'find_records filters by it',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "contact_rule": "do_not_contact"}'), 'result', 'total')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "contact_rule": "any"}'), 'result', 'total')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "contact_rule": "warm_intro_only"}'), 'result', 'total'),
    '1/1/0');
  perform pg_temp.t3802b_like('B-5', 'an unknown filter value is refused',
    pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "contact_rule": "maybe"}'), '%"token": "invalid_arguments"%');
  perform pg_temp.t3802b_check('B-5', 'get_record carries it',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'get_record', format('{"id": "%s"}', v_a)), 'result', 'record', 'contact_rule'), 'do_not_contact');
  perform pg_temp.t3802b_check('B-5', 'check_names carries it',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'check_names', '{"pipeline": "hosts", "names": ["b4 palm court"]}'), 'result', 'names', '0', 'exact', 'contact_rule'), 'do_not_contact');
  v := pg_temp.t3802b_gw('growth.claude', 'check_contactable', '{"pipeline": "hosts", "candidates": [{"name": "B4 PALM COURT"}]}');
  perform pg_temp.t3802b_check('B-5', 'check_contactable says so as its verdict, with the reason',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'verdict') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'record', 'contact_rule_reason')
      || '/' || pg_temp.t3802b_get(v, 'result', 'counts', 'do_not_contact'), 'do_not_contact/Seth''s personal contact/1');
  perform pg_temp.t3802b_person('growth', format($q$select public.crm_record_set_owners(%L, array['issue3802b-growth@test.local'])::text$q$, v_a));
  perform pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"due_on": "2026-01-05"}')::text$q$, v_a));
  perform pg_temp.t3802b_check('B-5', 'a row of my_day carries it',
    (select r ->> 'contact_rule' from jsonb_array_elements(pg_temp.t3802b_gw('growth.claude', 'my_day')::jsonb #> '{result,due,mine,hosts,rows}') r where r ->> 'id' = v_a::text), 'do_not_contact');
  -- An agent's outbound touch on it.
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hi"}], "request_key": "b5-log-00001"}', v_a));
  perform pg_temp.t3802b_check('B-5', 'an agent''s outbound touch on it is refused, with the reason in the words',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'token') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'message'),
    'do_not_contact/"B4 Palm Court" is marked Do not contact: Seth''s personal contact. Nothing was logged. Do not message them; tell your person.');
  -- A person lifts it; the reason goes with it.
  v := pg_temp.t3802b_person('growth2', format($q$select public.crm_record_update(%L, '{"contact_rule": null}')::text$q$, v_a));
  perform pg_temp.t3802b_check('B-5', 'a person can lift it, and the reason, who and when go with it',
    pg_temp.t3802b_get(v, 'changed') || '/' || coalesce(pg_temp.t3802b_get(v, 'record', 'contact_rule'), 'null') || coalesce(pg_temp.t3802b_get(v, 'record', 'contact_rule_reason'), 'null')
      || coalesce(pg_temp.t3802b_get(v, 'record', 'contact_rule_by'), 'null') || coalesce(pg_temp.t3802b_get(v, 'record', 'contact_rule_at'), 'null'), 'true/nullnullnullnull');
  perform pg_temp.t3802b_check('B-5', 'the audit rows of the rule carry it as it was and as it is, with the agent it came through',
    (select string_agg(coalesce(a.metadata #>> '{before,contact_rule}', '-') || '>' || coalesce(a.metadata #>> '{after,contact_rule}', '-')
                       || ':' || coalesce(a.metadata ->> 'via', 'person'), ' ' order by a.created_at)
       from public.admin_audit_log a where a.action = 'crm.record_update' and a.target_id = v_a::text and (a.metadata -> 'after') ? 'contact_rule'),
    '->warm_intro_only:person warm_intro_only>do_not_contact:person do_not_contact>-:person');
  -- Set at creation.
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B5 Marked At Birth", "contact_rule": "do_not_contact", "contact_rule_reason": "Asked us not to"}', 'b5-create-0001')::text$q$);
  perform pg_temp.t3802b_check('B-5', 'a rule can be set when a record is added',
    pg_temp.t3802b_get(v, 'record', 'contact_rule') || '/' || pg_temp.t3802b_get(v, 'record', 'contact_rule_by'), 'do_not_contact/issue3802b-growth@test.local');
  perform pg_temp.t3802b_like('B-5', 'and needs its reason there too',
    pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B5 No Reason", "contact_rule": "do_not_contact"}', 'b5-create-0002')::text$q$),
    'ERR:22023:reason_required:%');
end;
$b5$;

-- ---------------------------------------------------------------------------
-- B-6 -- what an agent may log: 2 callers x 3 entries x touched or not x 3
-- rules = 36 cases. Refused exactly when an agent logs an outbound touch on
-- a record that carries a rule or has been touched before.
-- ---------------------------------------------------------------------------
do $b6$
declare
  c record;
  v_id uuid;
  v text;
  v_got text;
  v_want text;
  v_bad text := '';
  v_n int := 0;
  v_entry text;
begin
  for c in
    select w.who, e.entry, t.touched, r.rule
    from unnest(array['agent', 'person']) as w(who),
         unnest(array['note', 'inbound', 'outbound']) as e(entry),
         unnest(array[false, true]) as t(touched),
         unnest(array['none', 'warm_intro_only', 'do_not_contact']) as r(rule)
  loop
    v_n := v_n + 1;
    v_id := pg_temp.t3802b_rec('hosts', 'B6 case ' || v_n, null, nullif(c.rule, 'none'));
    if c.touched then
      insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at)
      values (v_id, 'touch', 'issue3802b-fixture', 'email', 'inbound', 'They wrote first', now() - interval '400 days');
    end if;
    v_entry := case c.entry
      when 'note' then '"kind": "note", "body": "A note"'
      when 'inbound' then '"kind": "touch", "channel": "email", "direction": "inbound", "body": "Their words"'
      else '"kind": "touch", "channel": "email", "direction": "outbound", "body": "My words"' end;
    if c.who = 'agent' then
      v := pg_temp.t3802b_gw('growth.claude', 'log_activity',
             format('{"entries": [{"id": "%s", %s}], "request_key": "b6-case-%s"}', v_id, v_entry, lpad(v_n::text, 4, '0')));
      v_got := coalesce(pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'token'), pg_temp.t3802b_get(v, 'result', 'results', '0', 'status'));
    else
      v := pg_temp.t3802b_person('growth', format('select public.crm_record_log(%L, %L::jsonb, %L)::text', v_id, '{' || v_entry || '}', 'b6-case-' || lpad(v_n::text, 4, '0')));
      v_got := case when v like 'ERR:%' then split_part(v, ':', 3) else 'logged' end;
    end if;
    v_want := case
      when c.who = 'agent' and c.entry = 'outbound' and c.rule <> 'none' then c.rule
      when c.who = 'agent' and c.entry = 'outbound' and c.touched then 'needs_a_person'
      else 'logged' end;
    if v_got is distinct from v_want then
      v_bad := v_bad || format('[%s %s touched=%s rule=%s: got %s want %s] ', c.who, c.entry, c.touched, c.rule, v_got, v_want);
    end if;
    if v_want = 'logged' then
      -- An answer of "logged" counts only with its one row, written as this
      -- caller and marked with the agent it came through (or with none).
      if (select count(*) from public.crm_activity a
           where a.record_id = v_id and a.actor_email = 'issue3802b-growth@test.local'
             and a.kind = case c.entry when 'note' then 'note' else 'touch' end
             and a.direction is not distinct from case c.entry when 'note' then null else c.entry end
             and a.body = case c.entry when 'note' then 'A note' when 'inbound' then 'Their words' else 'My words' end
             and a.via is not distinct from case c.who when 'agent' then 'claude' end) <> 1
         or (select count(*) from public.crm_activity a
              where a.record_id = v_id and a.actor_email = 'issue3802b-growth@test.local') <> 1 then
        v_bad := v_bad || format('[%s %s touched=%s rule=%s: answered logged without its one row] ', c.who, c.entry, c.touched, c.rule);
      end if;
    elsif exists (select 1 from public.crm_activity a where a.record_id = v_id and a.actor_email = 'issue3802b-growth@test.local') then
      v_bad := v_bad || format('[%s %s: a refused entry was written] ', c.who, c.entry);
    end if;
  end loop;
  perform pg_temp.t3802b_check('B-6', 'all 36 cases of the rule', v_n::text || ' ' || v_bad, '36 ');

  -- The edges of the rule, on one record.
  v_id := pg_temp.t3802b_rec('hosts', 'B6 Edges');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound"}], "request_key": "b6-edge-0001"}', v_id));
  perform pg_temp.t3802b_check('B-6', 'an agent''s outbound touch with no text is refused',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'token') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'message'),
    'invalid_body/Log the message you sent, word for word.');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "First hello"}], "request_key": "b6-edge-0002"}', v_id));
  perform pg_temp.t3802b_check('B-6', 'the first message to someone never contacted is logged, as the person, via the agent',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'status') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'activity', 'via')
      || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'activity', 'actor_email') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'activity', 'body'),
    'logged/claude/issue3802b-growth@test.local/First hello');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "First hello"}], "request_key": "b6-edge-0002"}', v_id));
  perform pg_temp.t3802b_check('B-6', 'the same accepted touch sent again with its key is a replay, not a refusal',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'status') || '/' || (select count(*) from public.crm_activity where record_id = v_id and kind = 'touch'), 'replayed/1');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Following up", "occurred_at": "2021-01-01T00:00:00Z"}], "request_key": "b6-edge-0003"}', v_id));
  perform pg_temp.t3802b_check('B-6', 'a second outbound touch is a person''s, even dated before the first',
    pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'token') || '/' || pg_temp.t3802b_get(v, 'result', 'results', '0', 'error', 'message'),
    -- [TEST-MOD #4794] C-2 wording: the person sends; the agent logs it once confirmed.
    'needs_a_person/"B6 Edges" has already been contacted, so a follow-up or an answer is your person''s to send. Tell them what you would say. Once they tell you it was sent, log it with confirmed_sent.');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "Following up"}', 'b6-edge-0004')::text$q$, v_id));
  perform pg_temp.t3802b_check('B-6', 'the person logs the follow-up, with no via',
    (v::jsonb #>> '{activity,body}') || '/' || coalesce(v::jsonb #>> '{activity,via}', 'none'), 'Following up/none');
  -- A card moved by hand to Contacted, never touched: its first touch is still an agent's to log.
  v_id := pg_temp.t3802b_rec('hosts', 'B6 Moved By Hand', 'contacted');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "whatsapp", "direction": "outbound", "body": "Hello"}], "request_key": "b6-edge-0005"}', v_id));
  perform pg_temp.t3802b_check('B-6', 'the stage is not part of the rule', pg_temp.t3802b_get(v, 'result', 'results', '0', 'status'), 'logged');

  -- The same person on two records: a rule on one stops a first message on
  -- the other, whichever way the agent reaches it.
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B6 Marked Twin", "contact_rule": "do_not_contact", "contact_rule_reason": "Asked us to stop", "identifiers": [{"kind": "email", "value": "twin@b6.example"}]}', 'b6-twin-00001')::text$q$);
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B6 Clean Twin", "identifiers": [{"kind": "email", "value": "twin@b6.example"}, {"kind": "handle", "value": "@b6.clean"}], "allow_shared_identifier": true}', 'b6-twin-00002')::text$q$);
  v_id := (v::jsonb #>> '{record,id}')::uuid;
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "Hello twin"}, {"id": "%s", "kind": "note", "body": "Saw them at the fair"}], "request_key": "b6-twin-00003"}', v_id, v_id));
  perform pg_temp.t3802b_check('B-6', 'a first message is refused when another record with the same contact detail carries a rule; a note is not',
    (v::jsonb #>> '{result,results,0,error,token}') || '/' || (v::jsonb #>> '{result,results,0,error,message}') || '/' || (v::jsonb #>> '{result,results,1,status}')
      || '/' || (select count(*) from public.crm_activity where record_id = v_id and kind = 'touch'),
    'do_not_contact/"B6 Clean Twin" shares a contact detail with "B6 Marked Twin", which is marked Do not contact: Asked us to stop. Nothing was logged. Do not message them; tell your person./logged/0');
  v := pg_temp.t3802b_person('growth', format($q$select public.crm_record_log(%L, '{"kind": "touch", "channel": "email", "direction": "outbound", "body": "The person wrote"}', 'b6-twin-00004')::text$q$, v_id));
  perform pg_temp.t3802b_check('B-6', 'the person is not held to that', (v::jsonb #>> '{activity,body}'), 'The person wrote');
  perform pg_temp.t3802b_like('B-6', 'a refused shared detail names the rule of the record that holds it',
    pg_temp.t3802b_person('growth', format($q$select public.crm_record_update(%L, '{"identifiers": [{"kind": "email", "value": "TWIN@b6.example"}]}')::text$q$,
      pg_temp.t3802b_rec('hosts', 'B6 Third Twin'))),
    'ERR:22023:duplicate_identifier: "twin@b6.example" already belongs to "B6 Marked Twin" in Hosts, which is marked Do not contact: Asked us to stop. Open that record instead.');

  -- A candidate whose name is one record and whose contact detail is on
  -- another: every match is weighed, and the strictest rule is the verdict.
  v := pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B6 Name Only Cafe"}', 'b6-both-00001')::text$q$);
  v := pg_temp.t3802b_gw('growth.claude', 'check_contactable', '{"pipeline": "hosts", "candidates": [{"name": "B6 Name Only Cafe", "identifiers": [{"kind": "email", "value": "TWIN@b6.example"}]}, {"name": "B6 Nobody Yet"}]}');
  perform pg_temp.t3802b_check('B-6', 'the verdict is the strictest rule on any match, its record comes first, and the counts follow',
    (v::jsonb #>> '{result,results,0,verdict}') || '/' || (v::jsonb #>> '{result,results,0,match}') || '/' || (v::jsonb #>> '{result,results,0,record,name}')
      || '/' || (v::jsonb #>> '{result,results,0,other_matches}') || '/' || (v::jsonb #> '{result,counts}')::text,
    'do_not_contact/both/B6 Marked Twin/2/{"new": 1, "exists": 0, "invalid": 0, "do_not_contact": 1, "warm_intro_only": 0}');
  perform pg_temp.t3802b_check('B-6', 'every match is listed with its own rule and what it matched on',
    (select string_agg((m #>> '{record,name}') || '=' || coalesce(m #>> '{record,contact_rule}', 'none') || ':'
                       || case when (m ->> 'name_match')::boolean then 'name' else '' end
                       || coalesce((select string_agg(o ->> 'kind', '+') from jsonb_array_elements(m -> 'matched_on') o), ''), ' ' order by ord)
       from jsonb_array_elements(v::jsonb #> '{result,results,0,matches}') with ordinality as t(m, ord)),
    'B6 Marked Twin=do_not_contact:email B6 Clean Twin=none:email B6 Name Only Cafe=none:name');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B6 Name Only Cafe", "identifiers": [{"kind": "email", "value": "twin@b6.example"}]}, "touch": {"channel": "email", "direction": "outbound", "body": "Hello cafe"}, "request_key": "b6-both-00002"}');
  perform pg_temp.t3802b_check('B-6', 'upsert_record weighs every match: the first message is refused and nothing is logged',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,verdict}') || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,touch,error,token}')
      || '/' || (v::jsonb #>> '{result,touch,error,message}')
      || '/' || (select count(*) from public.crm_activity a join public.crm_records rc on rc.id = a.record_id where rc.name = 'B6 Name Only Cafe' and a.kind = 'touch'),
    'exists/do_not_contact/refused/do_not_contact/"B6 Marked Twin" is marked Do not contact: Asked us to stop. Nothing was logged. Do not message them; tell your person./0');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B6 Name Only Cafe", "identifiers": [{"kind": "email", "value": "twin@b6.example"}]}, "touch": {"channel": "email", "direction": "inbound", "body": "They wrote to us"}, "request_key": "b6-both-00003"}');
  perform pg_temp.t3802b_check('B-6', 'a reply from them is still logged', (v::jsonb #>> '{result,touch,status}'), 'logged');
  v := pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B6 Name Only Cafe", "identifiers": [{"kind": "email", "value": "twin@b6.example"}], "first_touch": {"channel": "email", "direction": "outbound", "body": "Hello"}}], "request_key": "b6-both-00004"}');
  perform pg_temp.t3802b_check('B-6', 'add_records says the same: the strictest rule, every match, and no touch',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,0,verdict}') || '/' || jsonb_array_length(v::jsonb #> '{result,results,0,matches}')
      || '/' || (v::jsonb #>> '{result,results,0,touch,status}'), 'exists/do_not_contact/3/refused');
end;
$b6$;

-- ---------------------------------------------------------------------------
-- B-7 -- add_records: 50 items, of which 3 repeat a name, 2 repeat an
-- identifier (one by the last nine digits of a phone number) and 2 are
-- invalid.
-- ---------------------------------------------------------------------------
do $b7$
declare
  v_args jsonb;
  v text;
  v2 text;
  r jsonb;
begin
  select jsonb_build_object('pipeline', 'hosts', 'request_key', 'b7-batch-0001', 'records', jsonb_agg(x.item order by x.n))
    into v_args
  from (
    select g as n, jsonb_build_object('name', 'B7 Host ' || g, 'icp', 'experience_host',
             'identifiers', jsonb_build_array(
               jsonb_build_object('kind', 'email', 'value', 'b7-' || g || '@hosts.example'),
               jsonb_build_object('kind', 'phone', 'value', '+234 803 555 ' || lpad((1000 + g)::text, 4, '0'))))
           || case when g = 5 then jsonb_build_object('first_touch', jsonb_build_object('channel', 'email', 'direction', 'outbound', 'body', 'Hello five'))
                   when g = 6 then jsonb_build_object('first_touch', jsonb_build_object('channel', 'fax', 'direction', 'outbound', 'body', 'Hello six'))
                   else '{}'::jsonb end as item
      from generate_series(0, 42) g
    union all select 43, '{"name": "b7  HOST 0"}'::jsonb
    union all select 44, '{"name": "B7 Host 1", "first_touch": {"channel": "email", "direction": "outbound", "body": "Hello again"}}'::jsonb
    union all select 45, '{"name": "B7-Host-2"}'::jsonb
    union all select 46, '{"name": "B7 Other Name A", "identifiers": [{"kind": "email", "value": "B7-3@Hosts.Example"}]}'::jsonb
    union all select 47, '{"name": "B7 Other Name B", "identifiers": [{"kind": "phone", "value": "0803 555 1004"}]}'::jsonb
    union all select 48, '{"name": "B7 Bad ICP", "icp": "ambassador"}'::jsonb
    union all select 49, '{"name": "B7 Bad Identifier", "identifiers": [{"kind": "email", "value": "nope"}]}'::jsonb
  ) x;
  v := pg_temp.t3802b_gw('growth.claude', 'add_records', v_args::text);
  r := v::jsonb -> 'result';
  perform pg_temp.t3802b_check('B-7', 'the counts', (r -> 'counts')::text,
    '{"exists": 5, "created": 43, "invalid": 2, "touches_logged": 1, "touches_refused": 2}');
  perform pg_temp.t3802b_check('B-7', 'one result for each item, in the caller''s order',
    jsonb_array_length(r -> 'results')::text || '/' || (select bool_and((e ->> 'index')::int = ord - 1)::text from jsonb_array_elements(r -> 'results') with ordinality as t(e, ord)), '50/true');
  perform pg_temp.t3802b_check('B-7', 'each status sits where its item was',
    (select string_agg(left(e ->> 'status', 1), '' order by ord) from jsonb_array_elements(r -> 'results') with ordinality as t(e, ord)),
    repeat('c', 43) || 'eeeeeii');
  perform pg_temp.t3802b_check('B-7', 'a repeated name says so and names the record that is there',
    (r #>> '{results,43,reason}') || '/' || (r #>> '{results,43,existing,name}') || '/' || (r #>> '{results,45,reason}'), 'name/B7 Host 0/name');
  perform pg_temp.t3802b_check('B-7', 'a repeated email says so, with what matched',
    (r #>> '{results,46,reason}') || '/' || (r #>> '{results,46,existing,name}') || '/' || (r #>> '{results,46,matched_on,0,kind}') || '/' || (r #>> '{results,46,matched_on,0,rule}'),
    'identifier/B7 Host 3/email/exact');
  perform pg_temp.t3802b_check('B-7', 'a phone number in its local form matches by its national number',
    (r #>> '{results,47,reason}') || '/' || (r #>> '{results,47,existing,name}') || '/' || (r #>> '{results,47,matched_on,0,rule}'),
    'identifier/B7 Host 4/national_number');
  perform pg_temp.t3802b_check('B-7', 'an invalid item explains itself with a token and words',
    (r #>> '{results,48,error,token}') || '/' || (r #>> '{results,49,error,token}') || '/' || ((r #>> '{results,49,error,message}') like '"nope" is not a usable email.%')::text,
    'invalid_icp/invalid_identifier/true');
  perform pg_temp.t3802b_check('B-7', 'a first touch is logged on a new record',
    (r #>> '{results,5,touch,status}') || '/' || (r #>> '{results,5,touch,activity,via}') || '/' || (r #>> '{results,5,record,touch_count}'), 'logged/claude/1');
  perform pg_temp.t3802b_check('B-7', 'a first touch that is refused does not undo its record',
    (r #>> '{results,6,status}') || '/' || (r #>> '{results,6,touch,status}') || '/' || (r #>> '{results,6,touch,error,token}'), 'created/refused/invalid_channel');
  perform pg_temp.t3802b_check('B-7', 'a first touch on a record that was already there is not logged, and says why',
    (r #>> '{results,44,status}') || '/' || (r #>> '{results,44,touch,status}') || '/' || (r #>> '{results,44,touch,error,token}'), 'exists/refused/exists');
  perform pg_temp.t3802b_check('B-7', '43 records exist, each added by the person, via the agent',
    (select count(*)::text || '/' || count(*) filter (where c.created_by = 'issue3802b-growth@test.local')
       from public.crm_records c where c.name like 'B7 %' and c.deleted_at is null)
      || '/' || (select count(*) from public.crm_activity a join public.crm_records c on c.id = a.record_id
                  where c.name like 'B7 %' and a.kind = 'created' and a.via = 'claude' and a.actor_email = 'issue3802b-growth@test.local')
      || '/' || (select count(*) from public.admin_audit_log a where a.action = 'crm.record_create' and a.admin_email = 'issue3802b-growth@test.local'
                  and a.metadata ->> 'via' = 'claude' and a.metadata ->> 'name' like 'B7 %'), '43/43/43/43');
  perform pg_temp.t3802b_check('B-7', 'the request row holds counts only',
    (select c.items::text || '/' || c.outcome || '/' || c.summary::text from public.team_agent_calls c where c.tool = 'add_records' order by c.started_at desc limit 1),
    '44/ok/{"exists": 5, "logged": 1, "created": 43, "refused": 4, "replayed": 0}');
  -- The same request again.
  v2 := pg_temp.t3802b_gw('growth.claude', 'add_records', v_args::text);
  perform pg_temp.t3802b_check('B-7', 'the same request key again returns the same results, marked as a replay',
    ((v2::jsonb #> '{result,results}') - 5 = (r -> 'results') - 5)::text || '/' || (v2::jsonb #>> '{result,replayed}')
      || '/' || (v2::jsonb #>> '{result,results,5,touch,status}'), 'true/true/replayed');
  perform pg_temp.t3802b_check('B-7', 'and writes nothing',
    (select count(*)::text from public.crm_records c where c.name like 'B7 %')
      || '/' || (select count(*) from public.crm_activity a join public.crm_records c on c.id = a.record_id where c.name like 'B7 %')
      || '/' || (select c.items::text from public.team_agent_calls c where c.tool = 'add_records' order by c.started_at desc, c.id limit 1), '43/45/0');
  -- [TEST-MOD #4847 M55] 44 to 45: B7 Host 5's first touch moves it to Reaching out by itself (S8), one stage line.
  -- Shape.
  perform pg_temp.t3802b_like('B-7', 'no request key is refused in plain words',
    pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B7 No Key"}]}'), '%"token": "request_key_required"%');
  perform pg_temp.t3802b_like('B-7', 'fifty-one items are refused whole',
    pg_temp.t3802b_gw('growth.claude', 'add_records', jsonb_build_object('pipeline', 'hosts', 'request_key', 'b7-batch-0002',
      'records', (select jsonb_agg(jsonb_build_object('name', 'B7 Over ' || g)) from generate_series(1, 51) g))::text), '%"token": "too_many_items"%');
  perform pg_temp.t3802b_like('B-7', 'an item that is not an object is refused whole',
    pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": ["B7 Text"], "request_key": "b7-batch-0003"}'), '%"token": "invalid_arguments"%');
  perform pg_temp.t3802b_like('B-7', 'an agent cannot add a second record that shares a contact detail',
    pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B7 Shared", "identifiers": [{"kind": "email", "value": "b7-3@hosts.example"}], "allow_shared_identifier": true}], "request_key": "b7-batch-0004"}'),
    '%"token": "field_not_for_agents", "message": "Only a person can add a second record that shares a contact detail. Ask your person."%');
  perform pg_temp.t3802b_check('B-7', 'none of the refused requests made a record',
    (select count(*)::text from public.crm_records c where c.name ~ '^B7 (No Key|Over|Text|Shared)'), '0');
end;
$b7$;

-- ---------------------------------------------------------------------------
-- B-8 -- the other tools.
-- ---------------------------------------------------------------------------
do $b8$
declare
  v text;
  v_c uuid;   -- a Contacted host
  v_m uuid;   -- a Meeting host
  v_l uuid;   -- a Lost host
  v_p uuid;   -- a Prospect
  v_x uuid;
  v_gone constant text := '38020000-0000-4000-bfff-000000000001';
begin
  v_c := pg_temp.t3802b_rec('hosts', 'B8 Contacted', 'contacted');
  v_m := pg_temp.t3802b_rec('hosts', 'B8 Meeting', 'meeting');
  v_l := pg_temp.t3802b_rec('hosts', 'B8 Lost', 'lost');
  v_p := pg_temp.t3802b_rec('hosts', 'B8 Prospect');
  perform pg_temp.t3802b_rec('hosts', 'B8 Untouched');

  -- move_stage.
  -- [TEST-MOD #4847] Reaching out needs a first touch (the proof rule, M2): the Prospect has one logged by a person.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body)
  values (v_p, 'touch', 'issue3802b-growth@test.local', 'instagram_dm', 'outbound', 'First DM');
  -- [TEST-MOD #4847 M55] a first touch now moves New lead to Reaching out by itself (S8); this test moves it by hand,
  -- so the Prospect goes back to New lead first (the review-restore switch M55's own suite uses) and its auto line goes.
  perform set_config('mingla.crm4847_review_restore', 'on', true);
  update public.crm_records set stage = 'prospect' where id = v_p;
  perform set_config('mingla.crm4847_review_restore', '', true);
  delete from public.crm_activity where record_id = v_p and kind = 'stage_move';
  v := pg_temp.t3802b_gw('partner.claude', 'move_stage', format(
    '{"moves": [{"id": "%s", "to": "contacted", "expected_from": "prospect"}, {"id": "%s", "to": "meeting", "expected_from": "prospect"}, {"id": "%s", "to": "meeting", "expected_from": "meeting"}, {"id": "%s", "to": "meeting"}, {"id": "%s", "to": "replied", "expected_from": "prospect"}, {"id": "%s", "to": "live", "expected_from": "contacted"}, {"id": "not-an-id", "to": "replied", "expected_from": "prospect"}]}',
    v_p, v_c, v_m, v_c, v_gone, v_p));
  perform pg_temp.t3802b_check('B-8', 'move_stage: each item has its own answer, in order',
    (select string_agg(coalesce(e #>> '{error,token}', e ->> 'status'), ',' order by ord) from jsonb_array_elements(v::jsonb #> '{result,results}') with ordinality as t(e, ord)),
    'moved,stage_changed,already_there,invalid_arguments,not_found,stage_sets_itself,invalid_id');
  perform pg_temp.t3802b_check('B-8', 'move_stage: a stale stage moves nothing and names where the card is',
    (v::jsonb #>> '{result,results,1,error,message}') || '/' || (select stage from public.crm_records where id = v_c),
    'This card is in Reaching out now, not New lead, so nothing was moved. Read the card again and move it from where it is./contacted'); -- [TEST-MOD #4847] the M2 labels
  perform pg_temp.t3802b_check('B-8', 'move_stage: a move without the stage it was seen in is refused in its place',
    v::jsonb #>> '{result,results,3,error,message}', '"moves[3].expected_from" is missing or the wrong kind. Send the stage you saw the card in.');
  perform pg_temp.t3802b_check('B-8', 'move_stage: the move is logged as the person, via the agent, and the counts add up',
    (select a.actor_email || '/' || a.via || '/' || a.from_stage || '>' || a.to_stage from public.crm_activity a where a.record_id = v_p and a.kind = 'stage_move')
      || '/' || (v::jsonb #> '{result,counts}')::text,
    'issue3802b-partner@test.local/claude/prospect>contacted/{"error": 5, "moved": 1, "already_there": 1}');

  -- set_owners.
  v := pg_temp.t3802b_gw('growth.claude', 'set_owners', format(
    '{"items": [{"id": "%s", "owner_emails": ["issue3802b-partner@test.local", "Issue3802b-Growth@test.local"]}, {"id": "%s", "owner_emails": ["stranger@elsewhere.example"]}, {"id": "%s", "owner_emails": []}]}', v_p, v_c, v_m));
  perform pg_temp.t3802b_check('B-8', 'set_owners: set, refused for someone not on the team, and unchanged for no change',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #> '{result,results,0,record,owners}')::text
      || '/' || (v::jsonb #>> '{result,results,1,error,token}') || '/' || (v::jsonb #>> '{result,results,2,status}'),
    'updated/["issue3802b-growth@test.local", "issue3802b-partner@test.local"]/unknown_owner/unchanged');

  -- update_records.
  v := pg_temp.t3802b_gw('growth.claude', 'update_records', format(
    '{"updates": [{"id": "%s", "changes": {"next_action": "Call Friday", "due_on": "2026-11-02", "identifiers": [{"kind": "handle", "value": "@b8.prospect"}]}}, {"id": "%s", "changes": {"stage": "live"}}, {"id": "%s", "changes": {"next_action": "Call Friday"}}, {"id": "%s", "changes": {"contact": null}, "extra": 1}]}',
    v_p, v_c, v_p, v_c));
  perform pg_temp.t3802b_check('B-8', 'update_records: updated, refused for a field it cannot change, unchanged, and refused for an extra key',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,0,record,next_action}') || '/' || (v::jsonb #>> '{result,results,0,record,identifiers,0,key}')
      || '/' || (v::jsonb #>> '{result,results,1,error,token}') || '/' || (v::jsonb #>> '{result,results,2,status}') || '/' || (v::jsonb #>> '{result,results,3,error,token}'),
    'updated/Call Friday/b8.prospect/unknown_field/unchanged/unknown_field');
  perform pg_temp.t3802b_check('B-8', 'update_records: the audit row carries the agent',
    (select a.metadata ->> 'via' from public.admin_audit_log a where a.action = 'crm.record_update' and a.target_id = v_p::text order by a.created_at desc limit 1), 'claude');

  -- record_reply.
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format(
    '{"replies": [{"id": "%s", "channel": "instagram_dm", "body": "Sure, call me Friday", "reply_class": "interested"}, {"id": "%s", "channel": "email", "body": "See you then"}, {"id": "%s", "channel": "email", "body": "Actually we are back"}, {"id": "%s", "channel": "email", "body": "Not for us", "move_to": "lost"}, {"id": "%s", "channel": "email", "body": "  "}, {"id": "%s", "channel": "email", "body": "x", "extra": true}], "request_key": "b8-reply-0001"}',
    v_c, v_m, v_l, v_p, v_c, v_c));
  -- [TEST-MOD #4847] Replied is a legacy stage (M2): a reply is logged and stops sequences, and never moves a card.
  perform pg_temp.t3802b_check('B-8', 'record_reply: a Contacted host is logged and stays in Reaching out',
    (v::jsonb #>> '{result,results,0,status}') || '/' || coalesce(v::jsonb #>> '{result,results,0,moved_to}', 'null') || '/' || (v::jsonb #>> '{result,results,0,record,stage}')
      || '/' || (v::jsonb #>> '{result,results,0,activity,direction}') || '/' || (v::jsonb #>> '{result,results,0,activity,body}') || '/' || (v::jsonb #>> '{result,results,0,activity,via}'),
    'logged/null/contacted/inbound/Sure, call me Friday/claude');
  perform pg_temp.t3802b_check('B-8', 'record_reply: a Meeting host is logged and stays, saying why',
    (v::jsonb #>> '{result,results,1,status}') || '/' || coalesce(v::jsonb #>> '{result,results,1,moved_to}', 'null') || '/' || (v::jsonb #>> '{result,results,1,move_note}'),
    'logged/null/A reply never moves a card. It stays in Demo booked, and any emails running on it have stopped.');  -- [TEST-MOD #4847] M2 wording
  perform pg_temp.t3802b_check('B-8', 'record_reply: a Lost host is logged and stays, saying why',
    (v::jsonb #>> '{result,results,2,status}') || '/' || coalesce(v::jsonb #>> '{result,results,2,moved_to}', 'null') || '/' || (v::jsonb #>> '{result,results,2,move_note}'),
    'logged/null/This card is in Lost, so it stayed there. Move it yourself if they are back.');
  perform pg_temp.t3802b_check('B-8', 'record_reply: a move to Lost with no reason keeps the reply and says what the move needs',
    (v::jsonb #>> '{result,results,3,status}') || '/' || coalesce(v::jsonb #>> '{result,results,3,moved_to}', 'null') || '/' || ((v::jsonb #>> '{result,results,3,move_note}') like 'reason_required:%')::text
      || '/' || (select count(*) from public.crm_activity a where a.record_id = v_p and a.kind = 'touch' and a.direction = 'inbound')
      || '/' || (select stage from public.crm_records where id = v_p),
    'logged/null/true/1/contacted');
  perform pg_temp.t3802b_check('B-8', 'record_reply: no words, or an extra key, is refused in its place',
    (v::jsonb #>> '{result,results,4,error,token}') || '/' || (v::jsonb #>> '{result,results,5,error,token}'), 'invalid_body/unknown_field');
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format(
    '{"replies": [{"id": "%s", "channel": "instagram_dm", "body": "Sure, call me Friday", "reply_class": "interested"}], "request_key": "b8-reply-0001"}', v_c));
  perform pg_temp.t3802b_check('B-8', 'record_reply: one reply of that request under its key is another request, and is refused',
    (v::jsonb #>> '{error,token}') || '/' || (select count(*) from public.crm_activity a where a.record_id = v_c and a.kind = 'touch'), 'request_key_reused/1');
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format(
    '{"replies": [{"id": "%s", "channel": "instagram_dm", "body": "Sure, call me Friday", "reply_class": "interested"}, {"id": "%s", "channel": "email", "body": "See you then"}, {"id": "%s", "channel": "email", "body": "Actually we are back"}, {"id": "%s", "channel": "email", "body": "Not for us", "move_to": "lost"}, {"id": "%s", "channel": "email", "body": "  "}, {"id": "%s", "channel": "email", "body": "x", "extra": true}], "request_key": "b8-reply-0001"}',
    v_c, v_m, v_l, v_p, v_c, v_c));
  perform pg_temp.t3802b_check('B-8', 'record_reply: the same request again with its key is a replay and logs nothing',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,1,status}')
      || '/' || (select count(*) from public.crm_activity a where a.record_id = v_c and a.kind = 'touch'), 'replayed/replayed/1');
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format(
    '{"replies": [{"id": "%s", "channel": "email", "body": "We closed", "move_to": "lost", "reason": "Closed down"}], "request_key": "b8-reply-0002"}', v_m));
  perform pg_temp.t3802b_check('B-8', 'record_reply: a move that is asked for, with its reason, is made',
    (v::jsonb #>> '{result,results,0,moved_to}') || '/' || (v::jsonb #>> '{result,results,0,record,stage_reason}'), 'lost/Closed down');

  -- upsert_record.
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record',
    '{"pipeline": "creators", "record": {"name": "B8 New Creator", "icp": "ambassador", "identifiers": [{"kind": "handle", "value": "tiktok.com/@b8.creator"}]}, "touch": {"channel": "tiktok_dm", "direction": "outbound", "body": "Love your videos"}, "request_key": "b8-upsert-0001"}');
  v_x := (v::jsonb #>> '{result,record,id}')::uuid;
  perform pg_temp.t3802b_check('B-8', 'upsert_record: a new name is created and its touch logged',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,record,touch_count}')
      || '/' || (v::jsonb #>> '{result,record,identifiers,0,platform}') || '/' || (v::jsonb #>> '{result,replayed}'), 'created/logged/1/tiktok/false');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record',
    '{"pipeline": "creators", "record": {"name": "B8 New Creator", "icp": "ambassador", "identifiers": [{"kind": "handle", "value": "tiktok.com/@b8.creator"}]}, "touch": {"channel": "tiktok_dm", "direction": "outbound", "body": "Love your videos"}, "request_key": "b8-upsert-0001"}');
  perform pg_temp.t3802b_check('B-8', 'upsert_record: the same request again is a replay of both',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,replayed}')
      || '/' || (select count(*) from public.crm_activity a where a.record_id = v_x and a.kind = 'touch'), 'created/replayed/true/1');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record',
    '{"pipeline": "creators", "record": {"name": "A Different Name", "icp": "ugc_one_off", "contact": "changed", "identifiers": [{"kind": "handle", "value": "@B8.Creator"}]}, "touch": {"channel": "tiktok_dm", "direction": "outbound", "body": "Again"}, "request_key": "b8-upsert-0002"}');
  perform pg_temp.t3802b_check('B-8', 'upsert_record: an existing, touched record is found by its handle, left as it is, and the touch is a person''s',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,reason}') || '/' || (v::jsonb #>> '{result,record,id}') || '/' || (v::jsonb #>> '{result,record,name}')
      || '/' || (v::jsonb #>> '{result,record,icp}') || '/' || coalesce(v::jsonb #>> '{result,record,contact}', 'null')
      || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,touch,error,token}'),
    'exists/identifier/' || v_x || '/B8 New Creator/ambassador/null/refused/needs_a_person');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record', format(
    '{"pipeline": "hosts", "record": {"name": "b8 untouched", "icp": "venue_gallery", "next_action": "changed"}, "touch": {"channel": "email", "direction": "outbound", "body": "First words"}, "request_key": "b8-upsert-0003"}'));
  perform pg_temp.t3802b_check('B-8', 'upsert_record: an existing record that was never contacted gets its first touch, and none of its fields change',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,reason}') || '/' || (v::jsonb #>> '{result,touch,status}')
      || '/' || (v::jsonb #>> '{result,record,name}') || '/' || coalesce(v::jsonb #>> '{result,record,icp}', 'null')
      || '/' || coalesce(v::jsonb #>> '{result,record,next_action}', 'null') || '/' || (v::jsonb #>> '{result,record,touch_count}'),
    'exists/name/logged/B8 Untouched/null/null/1');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record',
    '{"pipeline": "hosts", "record": {"name": "B8 Meeting"}, "touch": {"channel": "email", "direction": "inbound", "body": "They wrote"}, "request_key": "b8-upsert-0004"}');
  perform pg_temp.t3802b_check('B-8', 'upsert_record: a reply is always logged on the record that is there',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,touch,activity,direction}'), 'exists/logged/inbound');

  -- check_contactable and search.
  v := pg_temp.t3802b_gw('growth.claude', 'check_contactable',
    '{"pipeline": "creators", "candidates": [{"identifiers": [{"kind": "handle", "value": "https://www.tiktok.com/@B8.Creator?lang=en"}]}, {"name": "Somebody New", "identifiers": [{"kind": "email", "value": "new@creators.example"}]}, {"name": "x", "identifiers": [{"kind": "email", "value": "b8.c"}]}, {}, {"name": "B8 New Creator Two"}]}');
  perform pg_temp.t3802b_check('B-8', 'check_contactable: a handle written as a profile address finds the record that stores it',
    (v::jsonb #>> '{result,results,0,verdict}') || '/' || (v::jsonb #>> '{result,results,0,match}') || '/' || (v::jsonb #>> '{result,results,0,record,id}')
      || '/' || (v::jsonb #>> '{result,results,0,matched_on,0,rule}') || '/' || (v::jsonb #>> '{result,results,0,record,last_touch,text}'),
    'exists/identifier/' || v_x || '/exact/Love your videos');
  perform pg_temp.t3802b_check('B-8', 'check_contactable: someone new is new; a fragment of an email is not an email; an empty candidate is invalid; a close name is offered',
    (v::jsonb #>> '{result,results,1,verdict}') || '/' || (v::jsonb #>> '{result,results,2,verdict}') || '/' || (v::jsonb #>> '{result,results,3,verdict}')
      || '/' || (v::jsonb #>> '{result,results,4,verdict}') || '/' || (v::jsonb #>> '{result,results,4,similar,0,name}') || '/' || (v::jsonb #> '{result,counts}')::text,
    'new/invalid/invalid/new/B8 New Creator/{"new": 2, "exists": 1, "invalid": 2, "do_not_contact": 0, "warm_intro_only": 0}');
  v := pg_temp.t3802b_gw('growth.claude', 'check_contactable',
    '{"pipeline": "hosts", "candidates": [{"name": "Unknown Venue", "identifiers": [{"kind": "phone", "value": "0803 555 1007"}]}, {"name": "B7 Host 9", "identifiers": [{"kind": "email", "value": "b7-10@hosts.example"}]}]}');
  perform pg_temp.t3802b_check('B-8', 'check_contactable: a local phone number finds the record that stores it internationally; a name and an identifier of two records say both',
    (v::jsonb #>> '{result,results,0,verdict}') || '/' || (v::jsonb #>> '{result,results,0,record,name}') || '/' || (v::jsonb #>> '{result,results,0,matched_on,0,rule}')
      || '/' || (v::jsonb #>> '{result,results,1,match}') || '/' || (v::jsonb #>> '{result,results,1,record,name}') || '/' || (v::jsonb #>> '{result,results,1,other_matches}'),
    'exists/B7 Host 7/national_number/both/B7 Host 10/1');
  perform pg_temp.t3802b_check('B-8', 'check_contactable: the browser gets the same answer from the same function',
    (pg_temp.t3802b_person('growth', $q$select public.crm_contact_check('hosts', '[{"name": "Unknown Venue", "identifiers": [{"kind": "phone", "value": "0803 555 1007"}]}]')::text$q$)::jsonb #>> '{results,0,record,name}'), 'B7 Host 7');
  perform pg_temp.t3802b_like('B-8', 'check_contactable: fifty-one candidates are refused whole',
    pg_temp.t3802b_gw('growth.claude', 'check_contactable', jsonb_build_object('pipeline', 'hosts',
      'candidates', (select jsonb_agg(jsonb_build_object('name', 'n' || g)) from generate_series(1, 51) g))::text), '%"token": "too_many"%');
  perform pg_temp.t3802b_check('B-8', 'find_records: an email, the digits of a phone, a handle with or without @, and part of a handle all find the record',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "B7-12@hosts.example"}'), 'result', 'records', '0', 'name')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "08035551013"}'), 'result', 'records', '0', 'name')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "555 1014"}'), 'result', 'records', '0', 'name')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "@B8.Prospect"}'), 'result', 'records', '0', 'name')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "b8.pros"}'), 'result', 'records', '0', 'name')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('growth.claude', 'find_records', '{"pipeline": "hosts", "q": "b8"}'), 'result', 'total'),
    'B7 Host 12/B7 Host 13/B7 Host 14/B8 Prospect/B8 Prospect/5');

  -- Roles and words.
  perform pg_temp.t3802b_check('B-8', 'a partner, an admin and the owner can each write through their own key, as themselves',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('partner.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B8 By Partner"}, "request_key": "b8-role-0001"}'), 'result', 'record', 'created_by')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('admin.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B8 By Admin"}, "request_key": "b8-role-0002"}'), 'result', 'record', 'created_by')
      || '/' || pg_temp.t3802b_get(pg_temp.t3802b_gw('owner.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B8 By Owner"}, "request_key": "b8-role-0003"}'), 'result', 'record', 'created_by'),
    'issue3802b-partner@test.local/issue3802b-admin@test.local/issue3802b-owner@test.local');
  perform pg_temp.t3802b_like('B-8', 'team_summary is still for an owner or admin only',
    pg_temp.t3802b_gw('growth.claude', 'team_summary'), '%"ok": false%"token": "forbidden"%');
  perform pg_temp.t3802b_check('B-8', 'get_started says it reads and writes, and tells the agent nothing about adding a region',
    (pg_temp.t3802b_gw('growth.claude', 'get_started')::jsonb #>> '{result,status}' like 'This connection reads and writes.%')::text
      || '/' || ((pg_temp.t3802b_gw('growth.claude', 'get_started')::jsonb #> '{result,me}') ? 'can_add_region')::text
      || '/' || jsonb_array_length(pg_temp.t3802b_gw('growth.claude', 'get_started')::jsonb #> '{result,rules}')
      || '/' || jsonb_array_length(pg_temp.t3802b_gw('growth.claude', 'get_started')::jsonb #> '{result,routines}'), 'true/false/25/9');  -- [TEST-MOD-APPROVED #3980] the guide gains 9 work rules and 2 routines; the synced program adds 2 rules and the log_this_chat routine
  -- [TEST-MOD-APPROVED #3802] PR-C adds save_drafts to the shipped manifest.
  perform pg_temp.t3802b_check('B-8', 'every routine names only tools that exist',
    (select count(*)::text from jsonb_array_elements(public.team_agent_guide_def() -> 'routines') r,
       lateral regexp_matches(r ->> 'text', '\m([a-z]+_[a-z_]+)\M', 'g') m
      -- [TEST-MOD-APPROVED #3980] the two work routines name the work tools and the request_key they take
      where m[1] not in ('my_day', 'find_records', 'needs_reply', 'count_by', 'list_beta_leads', 'check_contactable', 'add_records', 'record_reply', 'save_drafts',
                         'plan_work', 'add_work', 'my_work', 'read_log', 'claim', 'close_work', 'push_back', 'request_key',
                         -- [TEST-MOD-APPROVED #3980] the synced program's log_this_chat routine also names start_work and update_work
                         'start_work', 'update_work')), '0');
  perform pg_temp.t3802b_check('B-8', 'config tells an owner or admin, and nobody else, that they can add a city',
    (pg_temp.t3802b_person('admin', 'select public.crm_config()::text')::jsonb #>> '{me,can_add_region}')
      || '/' || (pg_temp.t3802b_person('growth', 'select public.crm_config()::text')::jsonb #>> '{me,can_add_region}'), 'true/false');
  perform pg_temp.t3802b_like('B-8', 'a city that is not a Launch City is refused in words that say what to do',
    pg_temp.t3802b_person('growth', $q$select public.crm_record_create('hosts', '{"name": "B8 Nowhere", "region_id": "38020000-0000-4000-b200-0000000000ff"}', 'b8-region-0001')::text$q$),
    'ERR:22023:invalid_region: That city is not in the Launch Cities list. Use an id from crm_config().regions, or leave the region out and ask an owner or admin to add the city.');
end;
$b8$;

-- ---------------------------------------------------------------------------
-- B-9 -- request keys across tools; one refused item; a fault on the server.
-- ---------------------------------------------------------------------------
do $b9$
declare
  v text;
  v_a uuid := pg_temp.t3802b_rec('hosts', 'B9 One');
  v_b uuid := pg_temp.t3802b_rec('hosts', 'B9 Two');
  v_before bigint;
begin
  -- A request key belongs to one request: one tool, one set of arguments.
  v := pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B9 Added", "first_touch": {"channel": "email", "direction": "outbound", "body": "Written for B9 Added"}}], "request_key": "b9-same-key-01"}');
  perform pg_temp.t3802b_check('B-9', 'add_records with the key', v::jsonb #>> '{result,results,0,status}', 'created');
  select count(*) into v_before from public.crm_activity;
  v := pg_temp.t3802b_gw('growth.claude', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B9 Other", "first_touch": {"channel": "email", "direction": "outbound", "body": "Written for B9 Other"}}], "request_key": "b9-same-key-01"}');
  perform pg_temp.t3802b_check('B-9', 'the same key with other arguments is refused whole, in words that say what to do',
    (v::jsonb #>> '{ok}') || '/' || (v::jsonb #>> '{error,token}') || '/' || (v::jsonb #>> '{error,message}'),
    'false/request_key_reused/That request_key was already used for a different request. Nothing was changed. Use a new key.');
  perform pg_temp.t3802b_check('B-9', 'and nothing was written: no record, no log line, and the first record holds only its own message',
    (select count(*)::text from public.crm_records where name = 'B9 Other')
      || '/' || ((select count(*) from public.crm_activity) = v_before)::text
      || '/' || (select string_agg(a.body, '|') from public.crm_activity a join public.crm_records c on c.id = a.record_id where c.name = 'B9 Added' and a.kind = 'touch'),
    '0/true/Written for B9 Added');
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "A note"}], "request_key": "b9-same-key-01"}', v_a));
  perform pg_temp.t3802b_check('B-9', 'the same key under another tool is refused too',
    (v::jsonb #>> '{error,token}') || '/' || (select count(*) from public.crm_activity where record_id = v_a), 'request_key_reused/0');
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format('{"replies": [{"id": "%s", "channel": "email", "body": "A reply"}], "request_key": "b9-same-key-01"}', v_a));
  perform pg_temp.t3802b_check('B-9', 'and under a third', v::jsonb #>> '{error,token}', 'request_key_reused');
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B9 Upserted"}, "touch": {"channel": "email", "direction": "outbound", "body": "Hi"}, "request_key": "b9-same-key-01"}');
  perform pg_temp.t3802b_check('B-9', 'and under a fourth; nothing was added',
    (v::jsonb #>> '{error,token}') || '/' || (select count(*) from public.crm_records where name = 'B9 Upserted'), 'request_key_reused/0');
  perform pg_temp.t3802b_check('B-9', 'a refused reuse is recorded as that outcome, with no counts',
    (select c.outcome || '/' || c.items || '/' || c.summary::text from public.team_agent_calls c where c.tool = 'upsert_record' order by c.started_at desc, c.id limit 1), 'request_key_reused/0/{}');
  -- The same request again, key order and spacing aside, is a repeat.
  v := pg_temp.t3802b_gw('growth.claude', 'add_records', '{"request_key": "b9-same-key-01",   "records": [{"first_touch": {"body": "Written for B9 Added", "direction": "outbound", "channel": "email"}, "name": "B9 Added"}], "pipeline": "hosts"}');
  perform pg_temp.t3802b_check('B-9', 'the same request again is a repeat: the stored answer, and nothing new',
    (v::jsonb #>> '{result,replayed}') || '/' || (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,0,touch,status}')
      || '/' || ((select count(*) from public.crm_activity) = v_before)::text, 'true/created/replayed/true');
  -- From the person's other agent it is the same request; from another person it is theirs.
  v := pg_temp.t3802b_newkey('growth', 'codex', 'growth.codex');
  v := pg_temp.t3802b_gw('growth.codex', 'add_records', '{"pipeline": "hosts", "records": [{"name": "B9 Added", "first_touch": {"channel": "email", "direction": "outbound", "body": "Written for B9 Added"}}], "request_key": "b9-same-key-01"}');
  perform pg_temp.t3802b_check('B-9', 'the person''s other agent repeating it gets the stored answer', v::jsonb #>> '{result,replayed}', 'true');
  v := pg_temp.t3802b_gw('partner.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "Partner note"}], "request_key": "b9-same-key-01"}', v_a));
  perform pg_temp.t3802b_check('B-9', 'another person may use the same key for their own request', v::jsonb #>> '{result,results,0,status}', 'logged');
  -- One key per tool: each stores its own.
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "A note"}], "request_key": "b9-tool-key-l"}', v_a));
  v := pg_temp.t3802b_gw('growth.claude', 'record_reply', format('{"replies": [{"id": "%s", "channel": "email", "body": "A reply"}], "request_key": "b9-tool-key-r"}', v_a));
  v := pg_temp.t3802b_gw('growth.claude', 'upsert_record', '{"pipeline": "hosts", "record": {"name": "B9 Upserted"}, "touch": {"channel": "email", "direction": "outbound", "body": "Hi"}, "request_key": "b9-tool-key-u"}');
  perform pg_temp.t3802b_check('B-9', 'upsert_record with its own key adds and logs',
    (v::jsonb #>> '{result,status}') || '/' || (v::jsonb #>> '{result,touch,status}') || '/' || (v::jsonb #>> '{result,replayed}'), 'created/logged/false');
  perform pg_temp.t3802b_check('B-9', 'each request keeps its claim, and each effect its own key, under the function it was used for',
    (select string_agg(k.request_key || '=' || k.fn, ' ' order by k.request_key) from public.crm_request_keys k
      where k.actor_email = 'issue3802b-growth@test.local' and (k.request_key like 'b9-same-key-01%' or k.request_key like 'b9-tool-key-%')),
    'b9-same-key-01-a=crm_records_bulk_create b9-same-key-01-claim=agent:add_records b9-same-key-01-t0=crm_record_log b9-tool-key-l-claim=agent:log_activity b9-tool-key-l-l0=crm_record_log b9-tool-key-r-claim=agent:record_reply b9-tool-key-r-r0=crm_record_log b9-tool-key-u-c=crm_record_create b9-tool-key-u-claim=agent:upsert_record b9-tool-key-u-u=crm_record_log');
  perform pg_temp.t3802b_check('B-9', 'a claim holds a digest of the arguments and none of them',
    (select (k.response ->> 'arguments_sha256' ~ '^[0-9a-f]{64}$')::text || '/' || (select count(*) from jsonb_object_keys(k.response))
              || '/' || (k.response::text !~* 'B9 Added|Written')::text
       from public.crm_request_keys k where k.actor_email = 'issue3802b-growth@test.local' and k.request_key = 'b9-same-key-01-claim'), 'true/1/true');
  -- A key that looks like another key's derived one never meets it.
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "Direct"}], "request_key": "b9-tool-key-l-l0"}', v_b));
  perform pg_temp.t3802b_check('B-9', 'a key shaped like another request''s stored key is its own request',
    (v::jsonb #>> '{result,results,0,status}') || '/' || (v::jsonb #>> '{result,results,0,activity,body}'), 'logged/Direct');
  perform pg_temp.t3802b_like('B-9', 'the claim is not a client function',
    pg_temp.t3802b_person('growth', $q$select public.crm_request_claim('b9-claim-0001', 'agent:log_activity', '{}'::jsonb)::text$q$), 'ERR:42501:%');
  perform pg_temp.t3802b_like('B-9', 'a request key that is too long to derive from is refused',
    pg_temp.t3802b_gw('growth.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "x"}], "request_key": "%s"}', v_a, repeat('k', 71))),
    '%"token": "request_key_required"%');

  -- One refused item never stops the rest.
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format(
    '{"entries": [{"id": "%s", "kind": "note", "body": "First"}, {"id": "%s", "kind": "shout", "body": "x"}, {"id": "38020000-0000-4000-bfff-000000000002", "kind": "note", "body": "x"}, {"id": "%s", "kind": "note", "body": "Last"}], "request_key": "b9-mixed-0001"}', v_a, v_a, v_b));
  perform pg_temp.t3802b_check('B-9', 'a refused item and a missing record sit beside two that were logged',
    (select string_agg(coalesce(e #>> '{error,token}', e ->> 'status'), ',' order by ord) from jsonb_array_elements(v::jsonb #> '{result,results}') with ordinality as t(e, ord))
      || '/' || (v::jsonb #> '{result,counts}')::text, 'logged,invalid_kind,not_found,logged/{"error": 2, "logged": 2, "replayed": 0}');
  perform pg_temp.t3802b_check('B-9', 'the request row holds those counts and no text',
    (select c.items::text || '/' || c.summary::text from public.team_agent_calls c where c.tool = 'log_activity' order by c.started_at desc, c.id limit 1),
    '2/{"logged": 2, "refused": 2, "replayed": 0}');

  -- A fault on the server at one item saves nothing from the whole request.
  select count(*) into v_before from public.crm_activity;
  create function pg_temp.t3802b_fault() returns trigger language plpgsql as $f$
  begin
    if new.body = 'issue3802b-fault' then
      raise exception 'planted fault' using errcode = 'XX000';
    end if;
    return new;
  end;
  $f$;
  create trigger issue3802b_fault before insert on public.crm_activity for each row execute function pg_temp.t3802b_fault();
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format(
    '{"entries": [{"id": "%s", "kind": "note", "body": "Kept?"}, {"id": "%s", "kind": "note", "body": "issue3802b-fault"}], "request_key": "b9-fault-0001"}', v_a, v_b));
  perform pg_temp.t3802b_check('B-9', 'the answer is try_again, naming the item, in plain words',
    (v::jsonb #>> '{ok}') || '/' || (v::jsonb #>> '{error,token}') || '/' || (v::jsonb #>> '{error,message}'),
    'false/try_again/Something went wrong on our side at item 2, so nothing in this request was saved. Send the same request again.');
  perform pg_temp.t3802b_check('B-9', 'nothing was saved: no log line, no stored key',
    ((select count(*) from public.crm_activity) = v_before)::text || '/' || (select count(*) from public.crm_request_keys where request_key like 'b9-fault-%'), 'true/0');
  perform pg_temp.t3802b_check('B-9', 'so the same key is free for the same request',
    (select count(*)::text from public.crm_request_keys where request_key = 'b9-fault-0001-claim'), '0');
  perform pg_temp.t3802b_check('B-9', 'the request is recorded as that outcome, with no counts',
    (select c.outcome || '/' || c.items || '/' || c.summary::text from public.team_agent_calls c where c.tool = 'log_activity' order by c.started_at desc, c.id limit 1), 'try_again/0/{}');
  drop trigger issue3802b_fault on public.crm_activity;
  v := pg_temp.t3802b_gw('growth.claude', 'log_activity', format(
    '{"entries": [{"id": "%s", "kind": "note", "body": "Kept?"}, {"id": "%s", "kind": "note", "body": "issue3802b-fault"}], "request_key": "b9-fault-0001"}', v_a, v_b));
  perform pg_temp.t3802b_check('B-9', 'the same request sent again goes through', (v::jsonb #> '{result,counts}')::text, '{"error": 0, "logged": 2, "replayed": 0}');
  perform pg_temp.t3802b_check('B-9', 'no text in any agent answer names an internal function of the keys',
    (pg_temp.t3802b_gw('growth.claude', 'get_started') !~ 'team_agent_|admin_team_')::text, 'true');
end;
$b9$;

-- ---------------------------------------------------------------------------
-- B-10 -- the daily limit on records written.
-- ---------------------------------------------------------------------------
do $b10$
declare
  v text;
  v_key uuid := (select id from public.team_agent_keys where key_hash = pg_temp.t3802b_digest(pg_temp.t3802b_id('admin.claude')));
  v_id uuid := pg_temp.t3802b_rec('hosts', 'B10 One');
begin
  perform pg_temp.t3802b_next_request();
  delete from public.team_agent_calls where key_id = v_key;
  insert into public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, outcome, items)
  values (v_key, 'issue3802b-admin@test.local', '38020000-0000-4000-b000-000000000002', 'claude', 'add_records', '3'::xid8,
          date_trunc('day', now() at time zone 'UTC') at time zone 'UTC', 'ok', 19999);
  v := pg_temp.t3802b_gw('admin.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "The last one"}], "request_key": "b10-limit-001"}', v_id));
  perform pg_temp.t3802b_check('B-10', 'one short of the limit, a write is served', v::jsonb #>> '{result,results,0,status}', 'logged');
  v := pg_temp.t3802b_gw('admin.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "One too many"}], "request_key": "b10-limit-002"}', v_id));
  perform pg_temp.t3802b_check('B-10', 'at 20,000 records written the next write is told so',
    (v::jsonb #>> '{limited,token}') || '/' || (v::jsonb #>> '{limited,message}'),
    'daily_limit/Your agent reached today''s limit of 20000 records written. It resets at midnight UTC. Ask the owner if you need more.');
  perform pg_temp.t3802b_check('B-10', 'and nothing was logged',
    (select count(*)::text from public.crm_activity where record_id = v_id), '1');
  perform pg_temp.t3802b_check('B-10', 'reads still work',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('admin.claude', 'find_records', '{"pipeline": "hosts", "q": "B10"}'), 'result', 'total'), '1');
  -- A request that could pass the limit part-way is refused before it writes.
  delete from public.team_agent_calls where key_id = v_key;
  insert into public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, outcome, items)
  values (v_key, 'issue3802b-admin@test.local', '38020000-0000-4000-b000-000000000002', 'claude', 'add_records', '3'::xid8,
          date_trunc('day', now() at time zone 'UTC') at time zone 'UTC', 'ok', 19990);
  v := pg_temp.t3802b_gw('admin.claude', 'add_records', (select jsonb_build_object('pipeline', 'hosts', 'request_key', 'b10-bulk-0001',
         'records', jsonb_agg(jsonb_build_object('name', 'B10 Bulk ' || g)))::text from generate_series(1, 11) g));
  perform pg_temp.t3802b_check('B-10', 'eleven more at 19,990 is refused before anything is written, saying how many are left',
    (v::jsonb #>> '{limited,token}') || '/' || (v::jsonb #>> '{limited,message}') || '/' || (select count(*) from public.crm_records where name like 'B10 Bulk %'),
    'daily_limit/This request could write 11 records and your agent has 10 left of today''s 20000. Nothing was written. Send fewer in one request, or wait: the count starts again at midnight UTC./0');
  v := pg_temp.t3802b_gw('admin.claude', 'add_records', (select jsonb_build_object('pipeline', 'hosts', 'request_key', 'b10-bulk-0002',
         'records', jsonb_agg(jsonb_build_object('name', 'B10 Bulk ' || g) || case when g <= 5 then jsonb_build_object('first_touch', jsonb_build_object('channel', 'email', 'direction', 'outbound', 'body', 'Hi')) else '{}'::jsonb end))::text from generate_series(1, 6) g));
  perform pg_temp.t3802b_check('B-10', 'six records with five first messages count as eleven',
    (v::jsonb #>> '{limited,token}') || '/' || (select count(*) from public.crm_records where name like 'B10 Bulk %'), 'daily_limit/0');
  v := pg_temp.t3802b_gw('admin.claude', 'add_records', (select jsonb_build_object('pipeline', 'hosts', 'request_key', 'b10-bulk-0003',
         'records', jsonb_agg(jsonb_build_object('name', 'B10 Bulk ' || g)))::text from generate_series(1, 10) g));
  perform pg_temp.t3802b_check('B-10', 'exactly what is left is served, and the day ends on the limit, never past it',
    (v::jsonb #>> '{result,counts,created}') || '/' || (select sum(c.items) from public.team_agent_calls c where c.key_id = v_key and c.outcome <> 'limited'), '10/20000');
  perform pg_temp.t3802b_check('B-10', 'another key is unaffected',
    pg_temp.t3802b_get(pg_temp.t3802b_gw('owner.claude', 'log_activity', format('{"entries": [{"id": "%s", "kind": "note", "body": "Owner"}], "request_key": "b10-limit-003"}', v_id)), 'result', 'results', '0', 'status'), 'logged');
end;
$b10$;

-- ---------------------------------------------------------------------------
-- B-11 -- both self-check blocks, as shipped and against mistakes.
-- ---------------------------------------------------------------------------
-- One function with one piece of its source changed. It refuses to run when
-- the piece is not there, so a mistake below can never be planted in vain.
create function pg_temp.t3802b_mutate(p_fn text, p_old text, p_new text) returns void
language plpgsql as $fn$
declare
  v_def text := pg_get_functiondef(p_fn::regprocedure);
begin
  if position(p_old in v_def) = 0 then
    raise exception 'issue3802b: the source of % no longer holds the piece this mistake changes', p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$fn$;

do $b11$
declare
  m record;
  v_got text;
  v_sql text;
begin
  for m in
    select * from (values
      ('check',   'as shipped', null, 'passed'),
      ('w4check', 'as shipped', null, 'passed'),
      ('check',   'the contactable check opened to anon', $q$grant execute on function public.crm_contact_check(text, jsonb) to anon$q$, '%anon can execute public.crm_contact_check(text,jsonb)%'),
      ('check',   'the normal form opened to signed-in users', $q$grant execute on function public.crm_ident_key(text, text) to authenticated$q$, '%authenticated can execute the internal public.crm_ident_key(text,text)%'),
      ('check',   'the identifiers table readable by signed-in users', $q$grant select on public.crm_record_identifiers to authenticated$q$, '%authenticated holds SELECT on public.crm_record_identifiers%'),
      ('check',   'a policy on the identifiers table', $q$create policy issue3802b_planted on public.crm_record_identifiers for select using (true)$q$, '%a policy exists on public.crm_record_identifiers%'),
      ('check',   'a stray pipeline function', $q$create function public.crm_issue3802b_stray() returns int language sql as 'select 1'$q$, '%crm_ function(s) are not in the checked list%'),
      ('w4check', 'the exchange opened to signed-in users', $q$grant execute on function public.team_agent_setup_redeem(text, text) to authenticated$q$, '%authenticated can execute the internal public.team_agent_setup_redeem(text,text)%'),
      ('w4check', 'the key maker opened to signed-in users', $q$grant execute on function public.team_agent_key_issue(text, text, text, text) to authenticated$q$, '%authenticated can execute the internal public.team_agent_key_issue(text,text,text,text)%'),
      ('w4check', 'the access rule opened to anon', $q$grant execute on function public.team_agent_person(text) to anon$q$, '%anon can execute public.team_agent_person(text)%'),
      ('w4check', 'making a code closed to signed-in users', $q$revoke execute on function public.team_agent_setup_create(text, text) from authenticated$q$, '%authenticated cannot execute public.team_agent_setup_create(text,text)%'),
      ('w4check', 'the setup codes readable by signed-in users', $q$grant select on public.team_agent_setup_codes to authenticated$q$, '%authenticated holds SELECT on public.team_agent_setup_codes%'),
      ('w4check', 'one setup codes column readable by anon', $q$grant select (code_hash) on public.team_agent_setup_codes to anon$q$, '%anon holds%on public.team_agent_setup_codes%'),
      ('w4check', 'a policy on the setup codes', $q$create policy issue3802b_planted on public.team_agent_setup_codes for select using (true)$q$, '%a policy exists on public.team_agent_setup_codes%'),
      ('w4check', 'another function that writes setup codes', $q$create function public.issue3802b_unspend() returns void language sql security definer set search_path = '' as 'update public.team_agent_setup_codes set consumed_at = null'$q$, '%the functions that write setup codes are%issue3802b_unspend%'),
      ('w4check', 'another function that writes keys', $q$create function public.issue3802b_revive() returns void language sql security definer set search_path = '' as 'update public.team_agent_keys set revoked_at = null, revoked_by = null, revoke_reason = null'$q$, '%the functions that write keys are%issue3802b_revive%'),
      ('w4check', 'another function that writes identifiers', $q$create function public.issue3802b_plant() returns void language sql security definer set search_path = '' as 'delete from public.crm_record_identifiers'$q$, '%the functions that write identifiers are%issue3802b_plant%'),
      ('w4check', 'the log function with its rule for agents switched off, its words kept', $q$select pg_temp.t3802b_mutate('public.crm_record_log(uuid,jsonb,text)', 'IF v.via IS NOT NULL AND v_kind = ''touch'' AND v_direction = ''outbound'' THEN', 'IF false AND v_kind = ''touch'' AND v_direction = ''outbound'' THEN')$q$, '%an agent could log an outbound touch on a record marked Do not contact%'),
      ('w4check', 'the log function with a follow-up allowed', $q$select pg_temp.t3802b_mutate('public.crm_record_log(uuid,jsonb,text)', /* [TEST-MOD #4794] C-2 body */ 'IF NOT v_confirmed AND EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = v_rec.id AND a.kind = ''touch'') THEN', 'IF false THEN')$q$, '%an agent could log a follow-up%'),
      ('w4check', 'the log function holding a person to the rule for agents', $q$select pg_temp.t3802b_mutate('public.crm_record_log(uuid,jsonb,text)', 'IF v.via IS NOT NULL AND v_kind = ''touch'' AND v_direction = ''outbound'' THEN', 'IF v_kind = ''touch'' AND v_direction = ''outbound'' THEN')$q$, '%a rule for agents was applied to a person%'),
      -- [TEST-MOD #4847 M29] the contact-rule locks moved, word for word, into crm_record_update's field writer
      -- crm_4847_record_update_fields (crm_record_update calls it), so the three mistakes are planted there.
      ('w4check', 'the update function with its lock on a contact rule switched off, its words kept', $q$select pg_temp.t3802b_mutate('public.crm_4847_record_update_fields(uuid,jsonb)', 'IF v.via IS NOT NULL AND v_rec.contact_rule IS NOT NULL', 'IF false AND v_rec.contact_rule IS NOT NULL')$q$, '%an agent could lift a contact rule%'),
      ('w4check', 'the update function letting an agent rename a marked record', $q$select pg_temp.t3802b_mutate('public.crm_4847_record_update_fields(uuid,jsonb)', 'AND (v_after ? ''name'' OR v_after ? ''contact_rule''', 'AND (v_after ? ''contact_rule''')$q$, '%an agent could rename a record that carries a contact rule%'),
      ('w4check', 'the update function letting an agent remove a contact detail from a marked record', $q$select pg_temp.t3802b_mutate('public.crm_4847_record_update_fields(uuid,jsonb)', 'OR (v_ids_changed AND NOT (v_old_ids <@ v_new_ids))', 'OR false')$q$, '%an agent could remove a contact detail from a record that carries a contact rule%'),
      ('w4check', 'an add that no longer looks for a taken contact detail', $q$select pg_temp.t3802b_mutate('public.crm_record_create_core(text,jsonb,text,text)', 'v_hits := public.crm_identifier_matches(p_pipeline, v_idents, NULL);', 'v_hits := ''[]''::jsonb;')$q$, '%an agent could add a second record with a contact detail another record holds%'),
      ('w4check', 'a setup code that can be used twice', $q$select pg_temp.t3802b_mutate('public.team_agent_setup_redeem(text,text)', 'WHERE code_hash = p_code_hash AND consumed_at IS NULL AND voided_at IS NULL', 'WHERE code_hash = p_code_hash AND voided_at IS NULL')$q$, '%a used setup code was not refused with the one answer%'),
      ('w4check', 'the member writer no longer ending unused setup codes', $q$select pg_temp.t3802b_mutate('public.admin_team_set_member(text,text,text)', 'UPDATE public.team_agent_setup_codes', 'UPDATE public.team_agent_keys')$q$, '%the functions that write setup codes are%'),
      -- [TEST-MOD #4847] the two "an ICP the records/targets table does not accept" mistakes are gone with the CHECK
      -- constraints they edited (M1: ICPs are a table; issue_4847_p1_outreach_model proves a retired ICP is refused).
      ('w4check', 'a digest that need not be unique', $q$alter table public.team_agent_setup_codes drop constraint team_agent_setup_codes_hash_key$q$, '%the setup code digest is not unique and checked%'),
      ('w4check', 'a stray agent function', $q$create function public.team_agent_issue3802b_stray() returns int language sql set search_path = '' as 'select 1'$q$, '%team_agent_ function(s) are not in the checked list%')
    ) as v(blk, label, mistake, want)
  loop
    select sql into v_sql from t3802b_src where k = m.blk;
    begin
      if m.mistake is not null then
        execute m.mistake;
      end if;
      execute v_sql;
      v_got := 'passed';
      if m.mistake is not null then
        raise exception 'issue3802b_undo_the_mistake';
      end if;
    exception when others then
      if sqlerrm <> 'issue3802b_undo_the_mistake' then
        v_got := sqlerrm;
      end if;
    end;
    if m.mistake is null then
      perform pg_temp.t3802b_check('B-11', m.blk || ': ' || m.label || ', the self-check passes', v_got, 'passed');
    else
      perform pg_temp.t3802b_like('B-11', m.blk || ': the self-check objects to ' || m.label, v_got, m.want);
    end if;
  end loop;
  select sql into v_sql from t3802b_src where k = 'w4check';
  begin
    execute v_sql;
    v_got := 'passed';
  exception when others then
    v_got := sqlerrm;
  end;
  perform pg_temp.t3802b_check('B-11', 'every mistake was undone: the self-check passes again', v_got, 'passed');
end;
$b11$;

do $verdict$
declare
  v_total int;
  v_failed int;
  r record;
begin
  select count(*), count(*) filter (where not ok) into v_total, v_failed from t3802b_results;
  for r in select * from t3802b_results where not ok order by seq loop
    raise warning 'ISSUE-3802 AGENT WRITE FAILED % | % | %', r.test, r.label, r.detail;
  end loop;
  if v_failed > 0 or v_total < 150 then
    raise exception 'ISSUE-3802 AGENT WRITE FAIL: % of % checks failed (at least 150 must run)', v_failed, v_total;
  end if;
  raise notice 'ISSUE-3802 AGENT WRITE PASS (part 1): % checks across B-1..B-11, 0 failed', v_total;
end;
$verdict$;

rollback;

-- ===========================================================================
-- PART 2 -- real sessions. Two full admins, their keys and a few records are
-- committed and removed. Keys and codes are made here at run time.
-- ===========================================================================
drop schema if exists t3802b_race cascade;
create schema t3802b_race;
select count(*) = 0 as t3802b_made_dblink from pg_extension where extname = 'dblink' \gset
create extension if not exists dblink with schema t3802b_race;
select n.nspname as t3802b_dblink_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
 where e.extname = 'dblink' \gset
select count(*) = 0 as t3802b_made_column from information_schema.columns
 where table_schema = 'auth' and table_name = 'users' and column_name = 'email_confirmed_at' \gset
alter table auth.users add column if not exists email_confirmed_at timestamptz;
set search_path = public, :"t3802b_dblink_schema";
select set_config('t3802b.conn',
  format('host=127.0.0.1 port=%s dbname=%s user=%s password=%s',
         current_setting('port'), current_database(), current_user, :'t3802b_pw'), false) is not null as conn_ready;

create table t3802b_race.results (seq serial primary key, label text, ok boolean, detail text);
create table t3802b_race.keys (n int primary key, key text not null, digest text not null);
insert into t3802b_race.keys (n, key, digest)
select g, k.key, encode(sha256(convert_to(k.key, 'UTF8')), 'hex')
from generate_series(1, 2) g,
     lateral (select 'mgla_' || case g when 1 then 'c' else 'x' end || '_'
                     || left(translate(encode(sha256(convert_to(gen_random_uuid()::text || g, 'UTF8')), 'base64'), '+/=', '-_a'), 43) as key) k;

begin;
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;
-- Records first, with their log lines and identifiers.
delete from public.crm_records where created_by like 'issue3802b-race-%';
set local session_replication_role = replica;
delete from public.crm_request_keys where actor_email like 'issue3802b-race-%';
delete from public.team_agent_calls where owner_email like 'issue3802b-race-%';
delete from public.team_agent_setup_codes where owner_email like 'issue3802b-race-%';
delete from public.team_agent_keys where owner_email like 'issue3802b-race-%';
delete from public.admin_audit_log where admin_email like 'issue3802b-race-%';
delete from public.admin_users where lower(btrim(email)) like 'issue3802b-race-%';
delete from auth.users where email like 'issue3802b-race-%';
insert into auth.users (id, email, email_confirmed_at) values
  ('38020000-0000-4000-b900-000000000001', 'issue3802b-race-1@test.local', now()),
  ('38020000-0000-4000-b900-000000000002', 'issue3802b-race-2@test.local', now());
insert into public.admin_users (email, role, status, accepted_at) values
  ('issue3802b-race-1@test.local', 'admin', 'active', now()),
  ('issue3802b-race-2@test.local', 'admin', 'active', now());
set local session_replication_role = origin;
insert into public.team_agent_keys (owner_email, agent, key_prefix, key_hash)
select 'issue3802b-race-' || n || '@test.local', case n when 1 then 'claude' else 'codex' end, left(key, 14), digest
from t3802b_race.keys;
insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by) values
  ('38020000-0000-4000-b910-000000000001', 'hosts', 'Issue3802b Race Host', 'prospect', 'issue3802b-race-1@test.local', 'issue3802b-race-1@test.local');
alter table public.crm_records enable trigger crm_4571_demo_stage_guard;  -- #4571 W4
commit;

do $race$
declare
  c_conn constant text := current_setting('t3802b.conn');
  d1 text := (select digest from t3802b_race.keys where n = 1);
  d2 text := (select digest from t3802b_race.keys where n = 2);
  c_rec constant text := '38020000-0000-4000-b910-000000000001';
  v_c text;
  v1 text;
  v2 text;
  v_code text;
  v_t timestamptz;
  v_ms numeric;
  i int;
  j int;
  v_kid text;
  v_served int := 0;
  v_together int := 0;
  v_most int := 0;
  v_first_bad text;
begin
  begin
    foreach v_c in array array['t3802b_c1', 't3802b_c2', 't3802b_c3'] loop
      perform dblink_connect(v_c, c_conn);
    end loop;

    -- P-1: one code, used twice at the same moment.
    perform dblink_exec('t3802b_c1', 'begin');
    perform dblink_exec('t3802b_c1', 'set local role authenticated');
    perform * from dblink('t3802b_c1',
      $q$select set_config('request.jwt.claim.sub', '38020000-0000-4000-b900-000000000001', true)$q$) as t(x text);
    perform * from dblink('t3802b_c1',
      $q$select set_config('request.jwt.claims', '{"sub":"38020000-0000-4000-b900-000000000001","role":"authenticated","email":"issue3802b-race-1@test.local"}', true)$q$) as t(x text);
    perform * from dblink('t3802b_c1',
      $q$select set_config('request.jwt.claim.email', 'issue3802b-race-1@test.local', true)$q$) as t(x text);
    select x into v_code from dblink('t3802b_c1', $q$select public.team_agent_setup_create('claude') ->> 'code'$q$) as t(x text);
    perform dblink_exec('t3802b_c1', 'commit');
    insert into t3802b_race.results (label, ok, detail)
    values ('P-1 a code is made in a real signed-in session', v_code ~ '^mgls_c_[A-Za-z0-9_-]{43}$', (v_code is not null)::text);
    foreach v_c in array array['t3802b_c1', 't3802b_c2'] loop
      perform dblink_exec(v_c, 'begin');
      perform dblink_exec(v_c, 'set local role service_role');
    end loop;
    select x into v1 from dblink('t3802b_c1', format(
      $q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'race/1.0') ->> 'setup'$q$,
      encode(sha256(convert_to(v_code, 'UTF8')), 'hex'))) as t(x text);
    perform dblink_send_query('t3802b_c2', format(
      $q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'race/2.0') ->> 'setup'$q$,
      encode(sha256(convert_to(v_code, 'UTF8')), 'hex')));
    perform pg_sleep(0.4);
    insert into t3802b_race.results (label, ok, detail)
    values ('P-1 while the first use is open, the second one waits', dblink_is_busy('t3802b_c2') = 1, v1);
    perform dblink_exec('t3802b_c1', 'commit');
    select x into v2 from dblink_get_result('t3802b_c2') as t(x text);
    perform * from dblink_get_result('t3802b_c2') as t(x text);
    perform dblink_exec('t3802b_c2', 'commit');
    insert into t3802b_race.results (label, ok, detail)
    values ('P-1 of two uses of one code at once, one is served and one is refused',
            v1 = 'ok' and v2 = 'invalid', coalesce(v1, '<null>') || ' / ' || coalesce(v2, '<null>'));
    insert into t3802b_race.results (label, ok, detail)
    select 'P-1 exactly one key was made, and the one before it was replaced',
           count(*) filter (where revoked_at is null) = 1 and count(*) filter (where revoke_reason = 'replaced') = 1, count(*)::text
      from public.team_agent_keys where owner_email = 'issue3802b-race-1@test.local' and agent = 'claude';
    -- The first person's working key is now the one the code made: put the
    -- known digest back for the rest of this part.
    perform dblink_exec('t3802b_c3', $q$update public.team_agent_keys set revoked_at = now(), revoked_by = 'system', revoke_reason = 'owner'
     where owner_email = 'issue3802b-race-1@test.local' and revoked_at is null$q$);
    perform dblink_exec('t3802b_c3', format($q$update public.team_agent_keys set revoked_at = null, revoked_by = null, revoke_reason = null where key_hash = %L$q$, d1));

    -- P-2: two agents log "the first touch" on one record at the same moment.
    foreach v_c in array array['t3802b_c1', 't3802b_c2'] loop
      perform dblink_exec(v_c, 'begin');
      perform dblink_exec(v_c, 'set local role service_role');
    end loop;
    select x into v1 from dblink('t3802b_c1', format(
      $q$select public.team_agent_call(%L, 'log_activity', %L::jsonb, 'race/1.0') #>> '{result,results,0,status}'$q$, d1,
      format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "First, from one"}], "request_key": "race-touch-0001"}', c_rec))) as t(x text);
    perform dblink_send_query('t3802b_c2', format(
      $q$select coalesce(r #>> '{result,results,0,error,token}', r #>> '{result,results,0,status}', r::text)
           from public.team_agent_call(%L, 'log_activity', %L::jsonb, 'race/2.0') as r$q$, d2,
      format('{"entries": [{"id": "%s", "kind": "touch", "channel": "email", "direction": "outbound", "body": "First, from two"}], "request_key": "race-touch-0002"}', c_rec)));
    perform pg_sleep(0.4);
    perform dblink_exec('t3802b_c1', 'commit');
    select x into v2 from dblink_get_result('t3802b_c2') as t(x text);
    perform * from dblink_get_result('t3802b_c2') as t(x text);
    perform dblink_exec('t3802b_c2', 'commit');
    insert into t3802b_race.results (label, ok, detail)
    values ('P-2 of two first touches at once, one is logged and the other is a person''s',
            v1 = 'logged' and v2 = 'needs_a_person', coalesce(v1, '<null>') || ' / ' || coalesce(v2, '<null>'));
    insert into t3802b_race.results (label, ok, detail)
    select 'P-2 the record holds exactly one touch, via the first agent', count(*) = 1 and min(via) = 'claude', count(*)::text
      from public.crm_activity where record_id = c_rec::uuid and kind = 'touch';

    -- P-3: the same handle added under two names at the same moment.
    foreach v_c in array array['t3802b_c1', 't3802b_c2'] loop
      perform dblink_exec(v_c, 'begin');
      perform dblink_exec(v_c, 'set local role service_role');
    end loop;
    select x into v1 from dblink('t3802b_c1', format(
      $q$select public.team_agent_call(%L, 'add_records', %L::jsonb, 'race/1.0') #>> '{result,results,0,status}'$q$, d1,
      '{"pipeline": "hosts", "records": [{"name": "Issue3802b Race Alpha", "identifiers": [{"kind": "handle", "value": "@issue3802b.race"}]}], "request_key": "race-add-00001"}')) as t(x text);
    perform dblink_send_query('t3802b_c2', format(
      $q$select (r #>> '{result,results,0,status}') || '/' || coalesce(r #>> '{result,results,0,reason}', '-') || '/' || coalesce(r #>> '{result,results,0,existing,name}', '-')
           from public.team_agent_call(%L, 'add_records', %L::jsonb, 'race/2.0') as r$q$, d2,
      '{"pipeline": "hosts", "records": [{"name": "Issue3802b Race Beta", "identifiers": [{"kind": "handle", "value": "instagram.com/Issue3802b.Race"}]}], "request_key": "race-add-00002"}'));
    perform pg_sleep(0.4);
    insert into t3802b_race.results (label, ok, detail)
    values ('P-3 while the first add is open, the second one waits', dblink_is_busy('t3802b_c2') = 1, v1);
    perform dblink_exec('t3802b_c1', 'commit');
    select x into v2 from dblink_get_result('t3802b_c2') as t(x text);
    perform * from dblink_get_result('t3802b_c2') as t(x text);
    perform dblink_exec('t3802b_c2', 'commit');
    insert into t3802b_race.results (label, ok, detail)
    values ('P-3 of two adds of one handle at once, one is created and the other is told who holds it',
            v1 = 'created' and v2 = 'exists/identifier/Issue3802b Race Alpha', coalesce(v1, '<null>') || ' / ' || coalesce(v2, '<null>'));
    insert into t3802b_race.results (label, ok, detail)
    select 'P-3 one record holds that handle', count(*) = 1, count(*)::text
      from public.crm_record_identifiers where kind = 'handle' and value_key = 'issue3802b.race';

    -- P-4: a request that waits for its key's turn is told to come back.
    perform dblink_exec('t3802b_c1', 'begin');
    perform dblink_exec('t3802b_c1', 'set local role service_role');
    select x into v1 from dblink('t3802b_c1', format(
      $q$select public.team_agent_call(%L, 'get_started', '{}'::jsonb, 'race/1.0') ->> 'ok'$q$, d1)) as t(x text);
    v_t := clock_timestamp();
    perform dblink_send_query('t3802b_c2', format(
      $q$select public.team_agent_call(%L, 'my_day', '{}'::jsonb, 'race/1.0')::text$q$, d1));
    select x into v2 from dblink('t3802b_c3', format(
      $q$select public.team_agent_call(%L, 'get_started', '{}'::jsonb, 'race/2.0') ->> 'ok'$q$, d2)) as t(x text);
    v_ms := extract(epoch from (clock_timestamp() - v_t)) * 1000;
    insert into t3802b_race.results (label, ok, detail)
    values ('P-4 while one key''s request is open, another key is answered at once', v2 = 'true' and v_ms < 2000, coalesce(v2, '<null>') || ' in ' || round(v_ms) || ' ms');
    -- Wait for its answer for at most twelve seconds: a request that never
    -- gives up is a failed check here, never a suite that never ends.
    for i in 1..120 loop
      exit when dblink_is_busy('t3802b_c2') = 0;
      perform pg_sleep(0.1);
    end loop;
    if dblink_is_busy('t3802b_c2') = 1 then
      perform dblink_cancel_query('t3802b_c2');
      begin
        perform * from dblink_get_result('t3802b_c2') as t(x text);
      exception
        when query_canceled then null;
        when others then null;
      end;
      perform * from dblink_get_result('t3802b_c2') as t(x text);
      v2 := '{"waited":"more than twelve seconds, and was stopped by this suite"}';
    else
      select x into v2 from dblink_get_result('t3802b_c2') as t(x text);
      perform * from dblink_get_result('t3802b_c2') as t(x text);
    end if;
    v_ms := extract(epoch from (clock_timestamp() - v_t)) * 1000;
    insert into t3802b_race.results (label, ok, detail)
    values ('P-4 the request that waited five seconds is told to come back in two, in plain words',
            v2::jsonb #>> '{limited,token}' = 'busy' and v2::jsonb #>> '{limited,retry_after_s}' = '2'
              and v2::jsonb #>> '{limited,message}' = 'Another request from your agent is still running. Wait 2 seconds, then send this one again. Nothing was lost.'
              and v_ms between 4500 and 9000,
            left(coalesce(v2, '<null>'), 200) || ' after ' || round(v_ms) || ' ms');
    select x into v1 from dblink('t3802b_c1', $q$select (select via from public.crm_ctx())$q$) as t(x text);
    perform dblink_exec('t3802b_c1', 'commit');
    insert into t3802b_race.results (label, ok, detail)
    values ('P-4 the request that held the turn is unaffected', v1 is not distinct from 'claude', coalesce(v1, '<null>'));
    insert into t3802b_race.results (label, ok, detail)
    select 'P-4 the request that gave up is recorded as limited, and counts toward nothing',
           count(*) filter (where tool = 'my_day' and outcome = 'limited') = 1 and count(*) filter (where tool = 'my_day' and outcome <> 'limited') = 0,
           string_agg(tool || ':' || outcome, ',')
      from public.team_agent_calls where owner_email = 'issue3802b-race-1@test.local' and tool = 'my_day';
    select x into v2 from dblink('t3802b_c2', format(
      $q$select public.team_agent_call(%L, 'my_day', '{}'::jsonb, 'race/1.0') ->> 'ok'$q$, d1)) as t(x text);
    insert into t3802b_race.results (label, ok, detail)
    values ('P-4 sent again once the turn is free, it is served', v2 is not distinct from 'true', coalesce(v2, '<null>'));
    select x into v2 from dblink('t3802b_c2', $q$select current_setting('lock_timeout')$q$) as t(x text);
    insert into t3802b_race.results (label, ok, detail)
    values ('P-4 the connection''s own lock setting is as it was', v2 is not distinct from '0', coalesce(v2, '<null>'));

    -- P-5: a code is being used while its person makes a new one (30 times),
    -- or turns the key off (10 times). A third session holds the code's row
    -- so that both requests are part-way through at the same moment; then it
    -- lets go. Each must be served: neither may be stopped to free the other.
    for i in 1..40 loop
      perform dblink_exec('t3802b_c3', $q$delete from public.team_agent_setup_codes where owner_email = 'issue3802b-race-1@test.local'$q$);
      perform dblink_exec('t3802b_c3', 'begin');
      perform dblink_exec('t3802b_c3', 'set local role authenticated');
      perform * from dblink('t3802b_c3',
        $q$select set_config('request.jwt.claim.sub', '38020000-0000-4000-b900-000000000001', true),
                  set_config('request.jwt.claims', '{"sub":"38020000-0000-4000-b900-000000000001","role":"authenticated","email":"issue3802b-race-1@test.local"}', true),
                  set_config('request.jwt.claim.email', 'issue3802b-race-1@test.local', true)$q$) as t(x text, y text, z text);
      select x into v_code from dblink('t3802b_c3', $q$select public.team_agent_setup_create('claude') ->> 'code'$q$) as t(x text);
      perform dblink_exec('t3802b_c3', 'commit');
      select x into v_kid from dblink('t3802b_c3',
        $q$select id::text from public.team_agent_keys where owner_email = 'issue3802b-race-1@test.local' and agent = 'claude' and revoked_at is null$q$) as t(x text);
      -- The third session holds the row.
      perform dblink_exec('t3802b_c3', 'begin');
      perform * from dblink('t3802b_c3', format($q$select 1 from public.team_agent_setup_codes where code_hash = %L for update$q$,
        encode(sha256(convert_to(v_code, 'UTF8')), 'hex'))) as t(x int);
      perform dblink_exec('t3802b_c1', 'begin');
      perform dblink_exec('t3802b_c1', 'set local role service_role');
      perform dblink_send_query('t3802b_c1', format(
        $q$select public.team_agent_call(%L, 'setup:redeem', '{}'::jsonb, 'race/5.0') ->> 'setup'$q$,
        encode(sha256(convert_to(v_code, 'UTF8')), 'hex')));
      perform pg_sleep(0.1);
      perform dblink_exec('t3802b_c2', 'begin');
      perform dblink_exec('t3802b_c2', 'set local role authenticated');
      perform * from dblink('t3802b_c2',
        $q$select set_config('request.jwt.claim.sub', '38020000-0000-4000-b900-000000000001', true),
                  set_config('request.jwt.claims', '{"sub":"38020000-0000-4000-b900-000000000001","role":"authenticated","email":"issue3802b-race-1@test.local"}', true),
                  set_config('request.jwt.claim.email', 'issue3802b-race-1@test.local', true)$q$) as t(x text, y text, z text);
      if i <= 30 then
        perform dblink_send_query('t3802b_c2', $q$select (public.team_agent_setup_create('claude') ->> 'code' ~ '^mgls_c_[A-Za-z0-9_-]{43}$')::text$q$);
      else
        perform dblink_send_query('t3802b_c2', format($q$select (public.team_agent_key_revoke(%L) ? 'changed')::text$q$, v_kid));
      end if;
      perform pg_sleep(0.15);
      if dblink_is_busy('t3802b_c1') = 1 and dblink_is_busy('t3802b_c2') = 1 then
        v_together := v_together + 1;
      end if;
      perform dblink_exec('t3802b_c3', 'commit');
      v1 := null;
      v2 := null;
      foreach v_c in array array['t3802b_c1', 't3802b_c2'] loop
        for j in 1..100 loop
          exit when dblink_is_busy(v_c) = 0;
          perform pg_sleep(0.05);
        end loop;
        if dblink_is_busy(v_c) = 1 then
          perform dblink_cancel_query(v_c);
        end if;
        if v_c = 't3802b_c1' then
          select x into v1 from dblink_get_result(v_c, false) as t(x text);
          v1 := coalesce(v1, 'ERR ' || dblink_error_message(v_c));
        else
          select x into v2 from dblink_get_result(v_c, false) as t(x text);
          v2 := coalesce(v2, 'ERR ' || dblink_error_message(v_c));
        end if;
        perform * from dblink_get_result(v_c, false) as t(x text);
        perform dblink_exec(v_c, 'commit');
      end loop;
      if v1 = 'ok' and v2 = 'true' then
        v_served := v_served + 1;
      elsif v_first_bad is null then
        v_first_bad := format('round %s: use=%s other=%s', i, left(v1, 160), left(v2, 160));
      end if;
      select greatest(v_most, x) into v_most from dblink('t3802b_c3',
        $q$select count(*)::int from public.team_agent_keys where owner_email = 'issue3802b-race-1@test.local' and agent = 'claude' and revoked_at is null$q$) as t(x int);
    end loop;
    insert into t3802b_race.results (label, ok, detail)
    values ('P-5 in all 40 rounds the two requests were part-way through at the same moment', v_together = 40, v_together::text);
    insert into t3802b_race.results (label, ok, detail)
    values ('P-5 using a code while its person makes another (30) or turns the key off (10): both served every time',
            v_served = 40, v_served || ' of 40' || coalesce('; ' || v_first_bad, ''));
    insert into t3802b_race.results (label, ok, detail)
    values ('P-5 the person never held more than one working key for that agent', v_most = 1, v_most::text);
  exception when others then
    insert into t3802b_race.results (label, ok, detail)
    values ('part 2 ran without an unexpected error', false, sqlstate || ': ' || sqlerrm);
  end;
  foreach v_c in array coalesce(dblink_get_connections(), '{}') loop
    perform dblink_disconnect(v_c);
  end loop;
end;
$race$;

select count(*) as t3802b_race_total,
       count(*) filter (where not ok) as t3802b_race_failed,
       coalesce(string_agg(label || ' [' || coalesce(detail, '') || ']', '; ' order by seq) filter (where not ok), 'none') as t3802b_race_failures
  from t3802b_race.results \gset

-- Remove the committed rows, whatever the verdict.
begin;
-- #4571 W4: this suite's fixtures and moves predate the Demo booked rule
-- (meeting and later need a linked booked demo; that rule is tested in
-- issue_4571_w4_demo_stage_rule.implementor.pg17.test.sql). Its trigger is off
-- inside this transaction only.
alter table public.crm_records disable trigger crm_4571_demo_stage_guard;
-- Records first, with their log lines and identifiers.
delete from public.crm_records where created_by like 'issue3802b-race-%';
set local session_replication_role = replica;
delete from public.crm_request_keys where actor_email like 'issue3802b-race-%';
delete from public.team_agent_calls where owner_email like 'issue3802b-race-%';
delete from public.team_agent_setup_codes where owner_email like 'issue3802b-race-%';
delete from public.team_agent_keys where owner_email like 'issue3802b-race-%';
delete from public.admin_audit_log where admin_email like 'issue3802b-race-%';
delete from public.admin_users where lower(btrim(email)) like 'issue3802b-race-%';
delete from auth.users where email like 'issue3802b-race-%';
alter table public.crm_records enable trigger crm_4571_demo_stage_guard;  -- #4571 W4
commit;
reset search_path;
\if :t3802b_made_column
alter table auth.users drop column if exists email_confirmed_at;
\endif
\if :t3802b_made_dblink
drop extension if exists dblink;
\endif
drop schema t3802b_race cascade;

select (:t3802b_race_total < 18 or :t3802b_race_failed > 0) as t3802b_race_bad \gset
\if :t3802b_race_bad
  \echo 'ISSUE-3802 AGENT WRITE FAILED (part 2):' :t3802b_race_failures
  do $$ begin raise exception 'ISSUE-3802 AGENT WRITE FAIL: real-session checks failed or did not run'; end $$;
\endif
\echo 'ISSUE-3802 AGENT WRITE PASS (part 2):' :t3802b_race_total 'real-session checks, 0 failed'
