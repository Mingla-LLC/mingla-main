-- Issue #3802 (follow-up to Wave 4, second part) -- the normal form of a
-- YouTube video link and of an Argentine or Mexican mobile number, on the
-- fully replayed PG17 schema.
--
-- What it proves:
--   N-1  catalog: crm_ident_key() is the function the follow-up file writes,
--        with the same signature, attributes and grants; crm_phone_national()
--        and is_admin_user() are untouched
--   N-2  the table of examples the admin web's twin is held to (kind | value
--        | normal form, "-" = not usable): a video id keeps its case in both
--        link forms, every other profile handle is lower-cased, the mobile
--        digit after +54 and +52 is dropped only when ten digits follow it
--   N-3  pairs of phone numbers both sides match the same way (exact,
--        national_number or none), asked both ways round
--   N-4  duplicate detection: one video written two ways is one detail; two
--        ids that differ only in case are two
--   N-5  the stored forms are recomputed: rows written under the earlier
--        function are re-keyed with their id, author and time kept; a repeat
--        on one record keeps the row that already held the form (or the
--        earliest); two rows that swap forms do not collide; national and
--        tail9 follow
--   N-6  the self-check passes as shipped and objects to mistakes
--   N-7  an agent's search finds part of an email or a handle whatever its
--        case: a bare YouTube id or a link-in-bio name finds its record
--
-- Run from the repository root as `supabase_admin` (it reads two migration
-- files). One transaction, rolled back. Checks are RECORDED and reported
-- together.

\set ON_ERROR_STOP on
\set t3802c_new_file `cat supabase/migrations/20271015003802_issue_3802_normal_form_followup.sql`
-- #4571 W3 replaces crm_ident_key with the same body plus the website kind.
\set t3802c_w3_file `cat supabase/migrations/20281130034571_issue_4571_w3_crm_card_watchers_contacts.sql`
\set t3802c_body `sed '/^BEGIN;$/d; /^COMMIT;$/d' supabase/migrations/20271015003802_issue_3802_normal_form_followup.sql`
-- #4255 (D3, D4): a Founding partner is a full-admin seat and team_manage (owner,
-- admin, partner) gates team changes, so the re-run self-check blocks below
-- check growth only for admin areas and accept the team_manage gate.
\set t3802c_check `sed -n '/^DO \$nfcheck\$/,/^\$nfcheck\$;/p' supabase/migrations/20271015003802_issue_3802_normal_form_followup.sql | sed -e "s/admin_team_role_areas('partner')/admin_team_role_areas('growth')/g" -e "s/prosrc !~ 'admin_team_role/prosrc !~ 'team_manage|admin_team_role/"`
\set t3802c_old_fn `sed -n '/^CREATE FUNCTION public.crm_ident_key(/,/^\$\$;/p' supabase/migrations/20270831003802_issue_3802_wave4_agent_write_setup.sql | sed '1s/^CREATE FUNCTION/CREATE OR REPLACE FUNCTION/'`
\set t3802c_old_hits `sed -n '/^CREATE FUNCTION public.crm_identifier_hits(/,/^\$\$;/p' supabase/migrations/20270831003802_issue_3802_wave4_agent_write_setup.sql | sed '1s/^CREATE FUNCTION/CREATE OR REPLACE FUNCTION/'`
\set t3802c_old_file `cat supabase/migrations/20270831003802_issue_3802_wave4_agent_write_setup.sql`
-- [TEST-MOD #4847] M29 (host cards are people) replaces team_agent_records_find so find_records searches a card's
-- business too; its body is now the one M29 writes.
\set t3802c_m29_file `cat supabase/migrations/20290115084847_issue_4847_m29_person_cards.sql`

begin;

create temp table t3802c_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table t3802c_src (k text primary key, sql text) on commit drop;
insert into t3802c_src values ('new_file', :'t3802c_new_file'), ('w3_file', :'t3802c_w3_file'), ('check', :'t3802c_check'),
  ('old_fn', :'t3802c_old_fn'), ('old_file', :'t3802c_old_file'), ('old_hits', :'t3802c_old_hits'),
  ('m29_file', :'t3802c_m29_file');  -- [TEST-MOD #4847] M29's team_agent_records_find

create function pg_temp.t3802c_check(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
begin
  insert into t3802c_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
end;
$fn$;

-- The body of a function as a file writes it, between its AS $$ and $$;.
create function pg_temp.t3802c_body_of(p_sql text, p_head text) returns text
language plpgsql as $fn$
declare
  v text := substring(p_sql from position(p_head in p_sql));
begin
  v := substring(v from position(E'AS $$' in v) + 5);
  return substring(v from 1 for position(E'\n$$;' in v));
end;
$fn$;

-- [TEST-MOD #4847] the same, for a file that quotes a body with $function$ (M29 writes team_agent_records_find so).
create function pg_temp.t3802c_body_of_fn(p_sql text, p_head text) returns text
language plpgsql as $fn$
declare
  v text := substring(p_sql from position(p_head in p_sql));
begin
  v := substring(v from position(E'AS $function$' in v) + 13);
  return substring(v from 1 for position(E'\n$function$' in v));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- N-1 -- catalog.
-- ---------------------------------------------------------------------------
do $n1$
begin
  perform pg_temp.t3802c_check('N-1', 'crm_ident_key() is the function the follow-up file writes, with #4571 W3''s website kind added',
    ((select prosrc from pg_proc where oid = 'public.crm_ident_key(text,text)'::regprocedure)
       = pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'w3_file'), 'CREATE OR REPLACE FUNCTION public.crm_ident_key('))::text, 'true');
  perform pg_temp.t3802c_check('N-1', '#4571 W3 changed only the website branch of the follow-up body',
    (replace(pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'w3_file'), 'CREATE OR REPLACE FUNCTION public.crm_ident_key('),
             substring((select sql from t3802c_src where k = 'w3_file') from '(  -- #4571 W3: a website is an http.*?    RETURN v_key;\n  END IF;\n)'), '')
       = pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'new_file'), 'CREATE OR REPLACE FUNCTION public.crm_ident_key('))::text, 'true');
  perform pg_temp.t3802c_check('N-1', 'crm_phone_national() is still the function the Wave 4 file wrote',
    ((select prosrc from pg_proc where oid = 'public.crm_phone_national(text)'::regprocedure)
       = pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'old_file'), 'CREATE FUNCTION public.crm_phone_national('))::text, 'true');
  perform pg_temp.t3802c_check('N-1', 'crm_ident_key() keeps its arguments, result and attributes',
    (select format('%s|%s|%s|%s|%s|%s|%s', pg_get_function_identity_arguments(p.oid), p.prorettype::regtype, l.lanname,
                   p.provolatile, p.proisstrict, p.prosecdef, array_to_string(p.proconfig, ','))
       from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.crm_ident_key(text,text)'::regprocedure),
    'p_kind text, p_value text|text|plpgsql|i|t|f|search_path=""');
  perform pg_temp.t3802c_check('N-1', 'crm_ident_key() can be run by the trusted server role only',
    (select string_agg(distinct coalesce(g.rolname, 'PUBLIC'), ',' order by coalesce(g.rolname, 'PUBLIC'))
       from pg_proc p, aclexplode(p.proacl) a left join pg_roles g on g.oid = a.grantee
      where p.oid = 'public.crm_ident_key(text,text)'::regprocedure and a.privilege_type = 'EXECUTE'
        and coalesce(g.rolname, 'PUBLIC') <> (select r.rolname from pg_roles r where r.oid = p.proowner)),
    'service_role');
  perform pg_temp.t3802c_check('N-1', 'the signed-in and anonymous roles cannot run it',
    (has_function_privilege('authenticated', 'public.crm_ident_key(text,text)', 'EXECUTE')
       or has_function_privilege('anon', 'public.crm_ident_key(text,text)', 'EXECUTE'))::text, 'false');
  perform pg_temp.t3802c_check('N-1', 'the follow-up file never replaces is_admin_user(), the role functions or crm_phone_national()',
    (select (sql !~* 'function\s+public\.(is_admin_user|admin_team_role|admin_team_can|admin_team_role_areas|admin_team_my_access|crm_phone_national)\M')::text
       from t3802c_src where k = 'new_file'), 'true');
  perform pg_temp.t3802c_check('N-1', 'the follow-up file replaces these three functions and adds none',
    (select string_agg(m[1] || m[2], ',' order by m[2]) from regexp_matches((select sql from t3802c_src where k = 'new_file'),
       '^CREATE (OR REPLACE )?FUNCTION public\.([a-z_]+)\(', 'gn') as m),
    'OR REPLACE crm_ident_key,OR REPLACE crm_identifier_hits,OR REPLACE team_agent_records_find');
  -- [TEST-MOD #4847] team_agent_records_find is now the function #4847 M29 writes (it also searches a card's business).
  perform pg_temp.t3802c_check('N-1', 'crm_identifier_hits() is the function the follow-up file writes, team_agent_records_find() the one #4847 M29 writes',
    (select string_agg(((select prosrc from pg_proc where oid = f::regprocedure)
       = case when src = 'm29_file' then pg_temp.t3802c_body_of_fn((select sql from t3802c_src where k = src), h)
              else pg_temp.t3802c_body_of((select sql from t3802c_src where k = src), h) end)::text, ',' order by f)
       from (values ('public.crm_identifier_hits(text,jsonb,uuid)', 'CREATE OR REPLACE FUNCTION public.crm_identifier_hits(', 'new_file'),
                    ('public.team_agent_records_find(jsonb)', 'CREATE OR REPLACE FUNCTION public.team_agent_records_find(', 'm29_file')) v(f, h, src)),
    'true,true');
  perform pg_temp.t3802c_check('N-1', 'the agent search is the Wave 4 body with one change: part of an email or a handle, whatever its case',
    (replace(pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'new_file'), 'CREATE OR REPLACE FUNCTION public.team_agent_records_find('),
             E'AND (position(v_qf IN lower(i.value_key)) > 0\n                                     OR position(v_qf IN lower(i.value)) > 0)))))',
             'AND position(v_qf IN i.value_key) > 0))))')
       = pg_temp.t3802c_body_of((select sql from t3802c_src where k = 'old_file'), 'CREATE OR REPLACE FUNCTION public.team_agent_records_find('))::text, 'true');
  perform pg_temp.t3802c_check('N-1', 'the two other replaced functions keep their attributes, and only the trusted server role runs them',
    (select string_agg(format('%s:%s%s%s:%s', p.proname, p.provolatile, p.proisstrict::int, p.prosecdef::int,
              (select string_agg(distinct coalesce(g.rolname, 'PUBLIC'), '+' order by coalesce(g.rolname, 'PUBLIC'))
                 from aclexplode(p.proacl) a left join pg_roles g on g.oid = a.grantee
                where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner)), ',' order by p.proname)
       from pg_proc p where p.oid in ('public.crm_identifier_hits(text,jsonb,uuid)'::regprocedure,
                                      'public.team_agent_records_find(jsonb)'::regprocedure)),
    'crm_identifier_hits:s00:service_role,team_agent_records_find:s01:service_role');
  -- [TEST-MOD-APPROVED #3802] Wave 6 adds one closed source-summary helper.
  -- #4130: the separately guarded Team dashboard aggregate adds exactly one
  -- crm_ reader without changing identifier normalization.
  -- #4571 rework: the exact crm_ catalog, by signature, not a bare count, so
  -- a new or dropped function shows by name. It is the same inventory as
  -- issue_3802_wave1_crm_pipelines W1-12 (c_client || c_internal ||
  -- c_later_readers): 53 before #4571, then W3 seven, W4 twenty, W6 twenty-six, W7 two, the board speed fix two.
  perform pg_temp.t3802c_check('N-1', 'the crm_ functions are exactly the named ones (53 before #4571, W3 7, W4 20, W6 26, W7 2, speed 2, #4847 262 with M50, #4943 8, [TEST-MOD #4847] M60 -5 +2: 377)',
    (select string_agg(p.oid::regprocedure::text, ' ' order by p.oid::regprocedure::text)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'crm\_%'),
    (select string_agg(x, ' ' order by x) from unnest(array[
      -- before #4571 (#3802 waves, #4130)
      'crm_activity_json(crm_activity)', 'crm_apply_brand_link(uuid)', 'crm_audit(text,text,text,text,jsonb)',
      'crm_beta_icp(text[])', /* [TEST-MOD #4847] M60: the two beta functions retired */ 'crm_brand_is_live(uuid)',
      'crm_city_region(text)', 'crm_clean_identifiers(jsonb)', 'crm_clean_owners(jsonb)', 'crm_config()',
      'crm_contact_check(text,jsonb)', 'crm_ctx()', 'crm_display_name(text)', 'crm_due_json(text,date,integer)',
      'crm_duplicate_check(text,text,uuid)', 'crm_home_summary(date)', 'crm_ident_key(text,text)',
      'crm_identifier_hits(text,jsonb,uuid)', 'crm_identifier_matches(text,jsonb,uuid)',
      'crm_identifiers_json(uuid)', 'crm_link_search(text,text)', 'crm_name_key(text)', 'crm_phone_national(text)',
      'crm_pipeline_def(text)', 'crm_reconcile_live(uuid)', 'crm_record_create(text,jsonb,text)',
      'crm_record_create_core(text,jsonb,text,text)', 'crm_record_delete(uuid)', 'crm_record_get(uuid)',
      'crm_record_json(crm_records)', 'crm_record_lite_json(crm_records)', 'crm_record_log(uuid,jsonb,text)',
      'crm_record_move_stage(uuid,text,text,text)', 'crm_record_restore(uuid)', 'crm_record_set_owners(uuid,text[])',
      'crm_record_sources_json(uuid)', 'crm_record_undo_stage_move(uuid)', 'crm_record_update(uuid,jsonb)',
      'crm_records_bulk_create(text,jsonb,text)', 'crm_records_list(text)', 'crm_request_begin(text,text,text)',
      'crm_request_claim(text,text,jsonb)', 'crm_request_finish(text,text,text,jsonb)', 'crm_stage_counts_json()',
      'crm_stage_def(text,text)', 'crm_target_set(uuid,text,integer)', 'crm_targets_json(date)',
      'crm_team_pulse(timestamp with time zone,timestamp with time zone)', 'crm_team_summary(date)',
      'crm_undoable_activity(uuid,text)', 'crm_validate_fields(text,jsonb,text)', 'crm_vocab()',
      -- #4571 W3
      'crm_4571_people_overlap(uuid,text[],text[])', 'crm_calls_queue(date)',
      'crm_identifier_set_followers(uuid,integer)', 'crm_notify_watchers(uuid,uuid,text,text,text)',
      'crm_record_set_people(uuid,text[],text[],timestamp with time zone)', 'crm_record_work(uuid)',
      'crm_record_work_ids(uuid)',
      -- #4571 W4
      'crm_4571_booking_icp(text)', 'crm_4571_demo_booking(uuid)', 'crm_4571_demo_candidates(uuid,text)',
      'crm_4571_demo_link_core(book_call_leads,crm_records,text,text,text)',
      'crm_4571_demo_move_ok(uuid,text,text,text,timestamp with time zone)', 'crm_4571_demo_stage_guard()',
      'crm_demo_calendar_bits(uuid)', /* [TEST-MOD #4847] M60: crm_demo_create_record retired */ 'crm_demo_gate(crm_records)',
      'crm_demo_inbox()', 'crm_demo_inbox_count()', 'crm_demo_link(uuid,uuid,text)',
      'crm_demo_link_from_token(text,uuid)', 'crm_demo_needs_linking(uuid)', 'crm_demo_not_a_host(uuid)',
      'crm_demo_stage_allowed(uuid,text)', 'crm_demo_suggestions(uuid)', 'crm_demo_unlink(uuid)',
      'crm_record_demos_json(uuid)', 'crm_record_has_demo(uuid)',
      -- #4571 W6
      'crm_4571_cadence(crm_records,date)', 'crm_4571_cadence_config()', 'crm_4571_email_of(text)',
      'crm_4571_numbers_row(integer,integer,integer,integer,integer,integer)', 'crm_4571_person_ctx()',
      'crm_4571_stage_at(uuid,timestamp with time zone)', 'crm_4571_suggest_replied(crm_records)',
      'crm_4571_sweep_reader()', 'crm_4571_system_move(uuid,text,text,text)', 'crm_4571_w6_json(crm_records)',
      'crm_4571_working_days_after(date,integer)', 'crm_cadence_state(uuid)', 'crm_cadence_sweep(boolean,text)',
      'crm_cadence_sweep_configure(text,uuid,text[],date)', 'crm_cadence_sweep_cron()',
      'crm_cadence_sweep_preview()', 'crm_cadence_sweep_status(uuid)', 'crm_duplicate_pairs(text)',
      'crm_email_log_ingest(text,jsonb)', 'crm_outreach_numbers(date,date)', 'crm_record_archive(uuid,text)',
      'crm_record_merge(uuid,uuid,text)', 'crm_record_merges_json(uuid)', 'crm_record_unarchive(uuid)',
      'crm_record_unmerge(uuid)', 'crm_records_archived_list(text)',
      -- #4571 W7
      'crm_4571_stage_move_ok(uuid,text,text,text,timestamp with time zone,uuid)', 'crm_4571_stage_refusal(text)',
    -- #4571 hosts board speed
    'crm_4571_record_work_pairs(uuid[])', 'crm_4571_records_json(uuid[])',
    -- [TEST-MOD #4847] the outreach CRM (M1 to M23): 156 crm_ functions for ICPs, stages, pipelines, grading,
    -- rotation, Next up, automations, calls, email, WhatsApp, the upload link, review and the data moves.
    'crm_4847_a_lead_raise(uuid,text)', 'crm_4847_a_lead_sweep()', 'crm_4847_ad_subject(uuid)',
    'crm_4847_alert_clear(uuid,text,text[],text,text)', 'crm_4847_alert_notify(uuid,text[],text,text)',
    'crm_4847_alert_raise(uuid,text,text,text,timestamp with time zone,text,jsonb)', 'crm_4847_alerts_on_answer()',
    'crm_4847_alerts_on_pipeline()', 'crm_4847_alerts_on_touch()',
    'crm_4847_answers_save_core(uuid,text,jsonb,text,jsonb,text,text)', 'crm_4847_apply_call_outcome()',
    'crm_4847_audit(text,text,text,text,jsonb,text)', 'crm_4847_call_by(timestamp with time zone,text,integer)',
    'crm_4847_call_row(crm_calls)', 'crm_4847_call_touch(crm_calls)', 'crm_4847_can_hear(uuid)',
    'crm_4847_card_country(uuid)', 'crm_4847_card_zone(uuid)', 'crm_4847_cards_for_phone(text)',
    'crm_4847_channel_words(text)', 'crm_4847_check_pipeline(text)', 'crm_4847_demo_answers()',
    'crm_4847_demo_steps_on_link()', 'crm_4847_demo_steps_sync(uuid)', 'crm_4847_door_icp(text,text,text)',
    'crm_4847_flow_first(jsonb)', 'crm_4847_home_mirror()', 'crm_4847_home_sync(boolean)', 'crm_4847_icp_mirror()',
    'crm_4847_icp_rubric_copy()', 'crm_4847_icp_valid()', 'crm_4847_icps_json(text)', 'crm_4847_lead_idents(uuid)',
    /* [TEST-MOD #4847] M60: crm_4847_lead_link and crm_4847_match_leads retired; the one city list added */ 'crm_region_choices()', 'crm_region_city_choices()', 'crm_4847_main_icp_regrade()',
    'crm_4847_move_admin()', 'crm_4847_move_demo_cards(boolean)', 'crm_4847_move_runs()',
    'crm_4847_move_undo(uuid,text)', 'crm_4847_owner_fill()', 'crm_4847_owner_promote()',
    'crm_4847_park_core(uuid,text,date,text,text,text)', 'crm_4847_park_returns()', 'crm_4847_person()',
    'crm_4847_pipeline_row_guard()', 'crm_4847_proof_refusal(text,text,text)', 'crm_4847_proof_words(text)',
    'crm_4847_qualified_lead()', 'crm_4847_reason(text)', 'crm_4847_record_icp_set_core(uuid,text,text[],text,text)',
    'crm_4847_record_in(uuid,text)', 'crm_4847_regrade(uuid,text,uuid,text,text,text)', 'crm_4847_restoring()',
    'crm_4847_review_apply(text,uuid,text,text,jsonb,text,uuid)', 'crm_4847_review_batch_label(smallint)',
    'crm_4847_review_counts(uuid)', 'crm_4847_review_evidence(uuid,integer)', 'crm_4847_review_person()',
    'crm_4847_review_proof_text(uuid,text)', 'crm_4847_review_restore(boolean)', 'crm_4847_review_suggest(uuid,text)',
    'crm_4847_review_total(jsonb)', 'crm_4847_review_undo_core(text,uuid,text,text)',
    'crm_4847_rotation_country(text)', 'crm_4847_rotation_everyone(text)', 'crm_4847_rotation_json(text)',
    'crm_4847_rotation_log(text,text,text,jsonb,text,text)', 'crm_4847_row(uuid,text)',
    'crm_4847_stage_check(text,text,text,boolean)', 'crm_4847_stage_json(crm_stages)',
    'crm_4847_stage_pipeline(text)', 'crm_4847_stage_proof_guard()', 'crm_4847_stage_snapshot(text)',
    'crm_4847_stage_valid()', 'crm_4847_stage_version(text,text,text,text)', 'crm_4847_stages_json(text)',
    'crm_4847_stale_answers()', 'crm_4847_submission_country(form_submissions)', 'crm_4847_target_icp_valid()',
    'crm_4847_upload_items()', 'crm_4847_upload_mark(text,text,jsonb)', 'crm_4847_upload_token(text,boolean)',
    'crm_4847_upload_view(crm_upload_tokens)', 'crm_alert_clear(uuid,text)', 'crm_board_list(text)',
    'crm_call_ai_context(uuid)', 'crm_call_ai_result(uuid,text,text,text,jsonb,text)',
    'crm_call_ingest(text,jsonb,text)', 'crm_pressone_contacts_sync(jsonb)', 'crm_call_link(uuid,uuid)', 'crm_call_recording_access(uuid)',
    'crm_call_recording_ready(text,text,text)', 'crm_call_recording_set(uuid,text,text,bigint,text)',
    'crm_call_transcript(uuid)', 'crm_call_undo(uuid,text)', 'crm_calls_ai_due(integer)',
    'crm_calls_list(text,text,text)', 'crm_calls_recordings_due(integer)', 'crm_calls_unlinked(integer)',
    'crm_card_email_log(uuid,uuid,text,text,text,text,text,text,text)',
    'crm_demo_set_outcome(uuid,text,text)', 'crm_email_backfill_status()',
    'crm_history(uuid,text,text,timestamp with time zone,integer)', 'crm_icp_add(text,text,text,text,text,boolean)',
    'crm_icp_create_and_set(uuid,text,text,text)', 'crm_icp_rename(text,text,text,text)',
    'crm_icp_reorder(text,text[],text)', 'crm_icp_retire(text,text,text,text)', 'crm_icp_similar(text,text)',
    'crm_icp_users(text,text)', 'crm_move_preview(uuid,text,text)', 'crm_owner_loads()',
    'crm_place_pool_load(uuid,numeric,integer,text,boolean)', 'crm_qualified_lead_finish(text,text,text)',
    'crm_qualified_leads_claim(integer)', 'crm_record_assign(uuid,text,text,text)', 'crm_record_calls(uuid)',
    'crm_record_demo_steps(uuid)', 'crm_record_icp_set(uuid,text,text[],text,text)',
    'crm_record_move_stage(uuid,text,text,text,text,boolean)', 'crm_record_owners_set(uuid,text,text[],text,text)',
    'crm_record_park(uuid,text,date,text)', 'crm_record_pick_up(uuid,text)',
    'crm_record_pipeline_add(uuid,text,text,text)', 'crm_record_pipelines_get(uuid)',
    'crm_record_pipelines_json(uuid)', 'crm_record_set_grade_by_hand(uuid,text,text,text)',
    'crm_record_unpark(uuid,text,text)', 'crm_review_card(uuid,text)',
    'crm_review_confirm_bulk(uuid[],text,text,text)', 'crm_review_confirm(uuid,text,text,jsonb,text)',
    'crm_review_queue(smallint,text,text,integer,integer)',
    'crm_review_undo_batch(smallint,timestamp with time zone,integer,text)', 'crm_review_undo(uuid,text,text)',
    'crm_rotation_add(text,text,text)', 'crm_rotation_get(text)', 'crm_rotation_move(text,text,integer,text)',
    'crm_rotation_next(text,boolean,timestamp with time zone)', 'crm_rotation_pause(text,text,date,text)',
    'crm_rotation_remove(text,text,text)', 'crm_rotation_unpause(text,text,text)',
    'crm_stage_add(text,text,text,text,text,text,text)', 'crm_stage_move(text,text[],text)',
    'crm_stage_proof_allowed(uuid,text,text)', 'crm_stage_proof_missing(uuid,text,text,text)',
    'crm_stage_rename(text,text,text,text,text)', 'crm_stage_restore(bigint,text)',
    'crm_stage_retire(text,text,text)', 'crm_stages_admin(text)', 'crm_upload_answer(text,text,text)',
    'crm_upload_file_add(text,text,text,text,bigint)', 'crm_upload_file_done(text,text,uuid)', 'crm_upload_get(text)',
    'crm_upload_link_create(uuid)', 'crm_winback(text[],integer,text,boolean)',
    -- [TEST-MOD #4847] the outreach CRM (M25 to M44): 101 more crm_ functions (stage proof, many brands and places
    -- on a card and duplicates, host cards are people, host contacts, email threads and HTML, the next action
    -- engine, the call schedule and escalation, round emails and booking moves, card tokens). M44 replaces
    -- crm_card_email_prepare(uuid,text) with crm_card_email_prepare(uuid,text,uuid), so the net is 100.
    'crm_stage_set_proof(text,text,text,text)', 'crm_4847_links_sync()', 'crm_duplicate_candidates(text,uuid)',
    'crm_duplicate_dismiss(uuid,uuid,text)', 'crm_duplicate_undismiss(uuid,uuid)',
    'crm_identifier_accounts(text,uuid)', 'crm_link_target_name(text,uuid)',
    'crm_links_add_core(uuid,text,uuid,text,text,text,text,text)', 'crm_links_answer(uuid,jsonb)',
    'crm_links_apply_main(uuid,text,uuid,text)', 'crm_links_json(uuid)', 'crm_links_next_main(uuid,text)',
    'crm_links_person_card(uuid)', 'crm_links_promote_live(uuid)', 'crm_record_account_ids(uuid)',
    'crm_record_duplicates_json(crm_records)', 'crm_record_link_add(uuid,text,uuid,text)',
    'crm_record_link_remove(uuid,uuid,text)', 'crm_record_link_set_main(uuid,uuid)',
    'crm_4847_business_line(text,uuid,uuid,text)', 'crm_4847_clean_business(jsonb)', 'crm_4847_demo_person()',
    'crm_4847_person_cards_convert(uuid[])', 'crm_4847_person_effective(text,text,text,text,boolean,text,uuid,uuid)',
    'crm_4847_person_name(text)', 'crm_4847_person_review_row(crm_person_reviews)', 'crm_4847_person_sync()',
    'crm_4847_record_update_fields(uuid,jsonb)', 'crm_4847_set_person_core(uuid,jsonb,text,text)',
    'crm_person_review_confirm(uuid[])', 'crm_person_review_fix(uuid,text)',
    'crm_person_review_queue(text,integer,integer)', 'crm_record_set_person(uuid,jsonb)', 'crm_host_contacts(uuid)',
    'crm_4847_email_who(crm_email_log)', 'crm_4847_thread_key(crm_email_log)',
    'crm_card_email_reply_target(uuid,uuid)', 'crm_card_email_thread(uuid)', 'crm_card_email_thread_read(uuid)',
    'crm_card_email_threads(uuid)', 'crm_card_email_html_source(uuid)',
    'crm_email_html_keep(uuid,text,text,jsonb,text)', 'crm_call_schedule_cfg()', 'crm_engine_at(date,time without time zone,text)', 'crm_engine_card_close(uuid,text)', 'crm_engine_card_people(uuid,text)',
    'crm_engine_card_title(text,text,uuid,uuid)', 'crm_engine_close_reason(crm_next_actions,jsonb)',
    'crm_engine_demo(uuid)', 'crm_engine_history(uuid,text)', 'crm_engine_move(uuid,text[],text,text,text)',
    'crm_engine_paid(uuid,timestamp with time zone)', 'crm_engine_stage_since(uuid,text)', 'crm_engine_touch(uuid)',
    'crm_engine_wd_after(timestamp with time zone,integer,text)', 'crm_engine_when(timestamp with time zone,text)',
    'crm_engine_window_end(text,timestamp with time zone)', 'crm_engine_zone(uuid)', 'crm_next_action_compute(uuid)',
    'crm_next_action_get(uuid)', 'crm_next_action_hand(uuid,text,text)', 'crm_next_action_json(crm_next_actions)',
    'crm_next_action_push(uuid,timestamp with time zone,text)', 'crm_next_action_sync(uuid)',
    'crm_next_actions_board()', 'crm_zz_next_action_on_activity()', 'crm_zz_next_action_on_alert()',
    'crm_zz_next_action_on_apply()', 'crm_zz_next_action_on_booking()', 'crm_zz_next_action_on_card()',
    'crm_zz_next_action_on_demo()', 'crm_zz_next_action_on_owner()', 'crm_zz_next_action_on_pipeline()',
    'crm_zz_next_action_on_record()', 'crm_zz_next_action_on_setup()', 'crm_4847_email_reply_alert()',
    'crm_call_schedule_get()', 'crm_call_schedule_plan(boolean)', 'crm_call_schedule_set(jsonb,text)',
    'crm_conversion(integer)', 'crm_engine_escalate(timestamp with time zone)', 'crm_engine_on_team(text)',
    'crm_engine_sweep(integer)', 'crm_engine_tell_at(timestamp with time zone,text,boolean)',
    'crm_booking_move_undo(uuid,uuid,text,text)', 'crm_engine_book_move(uuid,uuid,text,text)',
    'crm_round_email_after_call()', 'crm_round_email_finish(uuid,text,text,text,text,text)',
    'crm_round_email_flow_ok(jsonb)', 'crm_round_email_history(crm_round_emails)', 'crm_round_email_live()',
    'crm_round_email_live_step(integer)', 'crm_round_email_note(uuid)', 'crm_round_email_on_call()',
    'crm_round_email_stop(uuid,timestamp with time zone,integer,boolean)', 'crm_round_email_window(timestamp with time zone,text)', 'crm_round_email_words(crm_round_emails)', 'crm_round_emails_claim(integer,timestamp with time zone)', 'crm_4847_card_tokens(uuid,text,uuid,text)', 'crm_4847_greeting_name(text,text)',
    'crm_card_email_prepare(uuid,text,uuid)',
    -- [TEST-MOD #4847] M47 (audit fixes)
    'crm_card_phone_search(text)', 'crm_email_link(uuid,uuid)', 'crm_review_confirm_unchanged(text,integer)',
    'crm_4847_norm_subject(text)', 'crm_4847_thread_reply_to(uuid,text)',
    -- [TEST-MOD-APPROVED #4943] the Admin CRM board paging (20290305304943/20290305314943) adds eight crm_ functions: the client readers crm_board_page and crm_board_stamp (crm_ctx-gated, signed-in callers only, like crm_board_list) and six service-role helpers.
    'crm_4943_board_bump()', 'crm_4943_board_changes_compact()', 'crm_4943_board_rows(text,integer,timestamp with time zone,uuid)', 'crm_4943_board_stamp_value()', 'crm_4943_business_line_refresh()', 'crm_4943_business_line_set()', 'crm_board_page(text,integer,timestamp with time zone,uuid)', 'crm_board_stamp()'
    ]::text[]) x));
  -- [TEST-MOD #4847] M1 to M23 add 156, M25 to M44 a net 100 more, M47 five (named above).
  perform pg_temp.t3802c_check('N-1', 'and that is 380 crm_ functions (#4847 adds 262 with M50, TEST-MOD; [TEST-MOD-APPROVED #4943] the CRM board paging eight)',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'crm\_%'), '377'); -- [TEST-MOD #4847] M60
  perform pg_temp.t3802c_check('N-1', 'is_admin_user() has the source it had before Wave 4',
    (select md5(prosrc) from pg_proc where oid = 'public.is_admin_user()'::regprocedure), 'dc5465a20a4246c6921be0469e261a8b');
end;
$n1$;

-- ---------------------------------------------------------------------------
-- N-2 -- the normal form. The table below is the one the admin web's twin of
-- crm_ident_key is asserted against (kind | value | normal form, "-" = not
-- usable); keep the two in step. The second table is the pairs of phone
-- numbers both sides match the same way.
-- ---------------------------------------------------------------------------
create temp table t3802c_forms (kind text, value text, want text) on commit drop;
insert into t3802c_forms values
  ('phone', '+54 9 11 1234 5678', '+541112345678'),
  ('phone', '+54 11 1234 5678', '+541112345678'),
  ('phone', '+54 9 351 123 4567', '+543511234567'),
  ('phone', '0054 9 11 1234-5678', '+541112345678'),
  ('phone', '+54 (0)11 1234 5678', '+541112345678'),
  ('phone', '+54 9 11 1234 5678 ext 5', '+541112345678'),
  ('phone', 'https://wa.me/5491112345678', '+541112345678'),
  ('phone', 'https://api.whatsapp.com/send?phone=5215512345678', '+525512345678'),
  ('phone', '+52 1 55 1234 5678', '+525512345678'),
  ('phone', '+52 55 1234 5678', '+525512345678'),
  ('phone', '+52 1 33 1234 5678', '+523312345678'),
  ('phone', '00 52 1 55 1234 5678', '+525512345678'),
  ('phone', '+54 9 11 1234 567', '+549111234567'),
  ('phone', '+54 9 11 1234 56789', '+54911123456789'),
  ('phone', '+52 1 55 1234 567', '+521551234567'),
  ('phone', '+52 1 55 1234 56789', '+52155123456789'),
  ('phone', '549 11 1234 5678', '5491112345678'),
  ('phone', '521 55 1234 5678', '5215512345678'),
  ('phone', '+254 9 11 1234 5678', '+25491112345678'),
  ('phone', '+55 9 11 1234 5678', '+5591112345678'),
  ('phone', '+352 1 55 1234 567', '+3521551234567'),
  ('phone', '+1 549 111 2345', '+15491112345'),
  ('phone', '+54 9', '-'),
  ('phone', '+54 11 15 1234 5678', '+541112345678'),
  ('phone', '+54 (011) 15 1234-5678', '+541112345678'),
  ('phone', '0054 11 15 1234 5678', '+541112345678'),
  ('phone', '+54 351 15 123 4567', '+543511234567'),
  ('phone', '+54 221 15 123 4567', '+542211234567'),
  ('phone', '+54 2954 15 12 3456', '+542954123456'),
  ('phone', '+54 3541 15 12 3456', '+543541123456'),
  ('phone', '+54 11 15 1234 567', '+5411151234567'),
  ('phone', '+54 9 11 15 1234 5678', '+549111512345678'),
  ('phone', '+55 11 15 1234 5678', '+55111512345678'),
  ('phone', '+54 41 15 1234 5678', '+54411512345678'),
  ('phone', '011 15 1234-5678', '0111512345678'),
  ('phone', '044 55 1234 5678', '0445512345678'),
  ('phone', '045 55 1234 5678', '0455512345678'),
  ('handle', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://youtu.be/dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'youtu.be/dQw4w9WgXcQ?si=Ab12', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'HTTPS://YOUTU.BE/dQw4w9WgXcQ/', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtu.be/dQw4w9WgXcQ#t=1', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'HTTPS://WWW.YOUTUBE.COM/WATCH?V=dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtube.com/watch?v=DQW4W9WGXCQ', 'youtube.com/watch?v=DQW4W9WGXCQ'),
  ('handle', 'https://youtu.be/dqw4w9wgxcq', 'youtube.com/watch?v=dqw4w9wgxcq'),
  ('handle', 'https://www.youtube.com/watch?v=Ab-_9', '-'),
  ('handle', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ%21', '-'),
  ('handle', 'https://youtu.be/Ab-_9', 'youtu.be/Ab-_9'),
  ('handle', 'https://youtu.be/dQw4w9WgXcQ/extra', 'youtu.be/dQw4w9WgXcQ/extra'),
  ('handle', 'https://youtu.be/', '-'),
  ('handle', 'youtu.be', '-'),
  ('handle', 'https://www.youtube.com/@AliceCooks', 'alicecooks'),
  ('handle', 'https://www.youtube.com/channel/UCabcDEF123', 'UCabcDEF123'),
  ('handle', 'https://www.youtube.com/channel/UCabcDEF123/videos', 'UCabcDEF123'),
  ('handle', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://youtube.com/shorts/dQw4w9WgXcQ?si=x', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtube.com/embed/dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtube.com/live/dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://m.youtube.com/shorts/DQW4W9WGXCQ', 'youtube.com/watch?v=DQW4W9WGXCQ'),
  ('handle', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=5', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM', 'youtube.com/watch?v=dQw4w9WgXcQ'),
  ('handle', 'https://music.youtube.com/watch', '-'),
  ('handle', 'https://www.youtube.com/shorts/Ab-_9', '-'),
  ('handle', 'https://www.youtube.com/shorts', '-'),
  ('handle', 'https://www.youtube.com/shorts/dQw4w9WgXcQ/extra', '-'),
  ('handle', 'https://www.youtube-nocookie.com/embed/Ab-_9', 'youtube-nocookie.com/embed/ab-_9'),
  ('handle', 'https://music.youtube.com/channel/UCabc', 'music.youtube.com/channel/ucabc'),
  ('handle', 'https://www.youtube.com/c/AliceCooks', 'alicecooks'),
  ('handle', 'https://www.instagram.com/Palm.Court/', 'palm.court'),
  ('handle', 'https://www.tiktok.com/@Some_Creator', 'some_creator'),
  ('handle', 'HTTPS://X.COM/Mingla', 'mingla'),
  ('handle', 'https://www.facebook.com/profile.php?id=ABC123', 'abc123'),
  ('handle', 'https://bit.ly/3AbC', 'bit.ly/3AbC'),
  ('handle', '@Palm.Court', 'palm.court'),
  ('email', 'Alice@Example.COM', 'alice@example.com');

create temp table t3802c_phones (a text, b text, want text) on commit drop;
insert into t3802c_phones values
  ('+54 9 11 1234 5678', '+54 11 1234 5678', 'exact'),
  ('+52 1 55 1234 5678', '+52 55 1234 5678', 'exact'),
  ('https://wa.me/5491112345678', '+54 11 1234 5678', 'exact'),
  ('0054 9 11 1234 5678', '+54 11 1234 5678', 'exact'),
  ('5491112345678', '+54 11 1234 5678', 'national_number'),
  ('5215512345678', '+52 55 1234 5678', 'national_number'),
  ('011 1234 5678', '+54 9 11 1234 5678', 'national_number'),
  ('55 1234 5678', '+52 1 55 1234 5678', 'national_number'),
  ('+54 9 11 1234 5678', '+52 1 11 1234 5678', 'none'),
  ('+54 9 11 1234 567', '+54 11 1234 567', 'none'),
  ('+55 9 11 1234 5678', '+55 11 1234 5678', 'none'),
  ('+52 1 55 1234 5678', '+52 1 55 1234 5679', 'none'),
  ('+54 9 11 1234 5678', '+54 9 11 1234 5679', 'none'),
  ('9 11 1234 5678', '+54 9 11 1234 5678', 'national_number'),
  ('9 11 1234 5678', '+54 11 1234 5678', 'national_number'),
  ('1 55 1234 5678', '+52 55 1234 5678', 'national_number'),
  ('01 55 1234 5678', '+52 1 55 1234 5678', 'national_number'),
  ('011 15 1234-5678', '+54 9 11 1234 5678', 'national_number'),
  ('11 15 1234 5678', '+54 9 11 1234 5678', 'national_number'),
  ('+54 11 15 1234 5678', '+54 9 11 1234 5678', 'exact'),
  ('0351 15 123-4567', '+54 9 351 123-4567', 'national_number'),
  ('02954 15 12-3456', '+54 9 2954 12-3456', 'national_number'),
  ('54 11 15 1234 5678', '+54 11 1234 5678', 'national_number'),
  ('044 55 1234 5678', '+52 1 55 1234 5678', 'none'),
  ('045 55 1234 5678', '+52 55 1234 5678', 'none'),
  ('15 1234 5678', '+54 9 11 1234 5678', 'none'),
  ('9 11 1234 5679', '+54 9 11 1234 5678', 'none'),
  ('011 15 1234-5678', '+52 55 1234 5678', 'none');

do $n2$
declare
  v text;
  v_c uuid;
  p record;
  v_bad text := '';
begin
  perform pg_temp.t3802c_check('N-2', 'every row of the normal-form table gives its documented key',
    (select coalesce(string_agg(kind || ':' || value || '=>' || coalesce(public.crm_ident_key(kind, value), '-'), '; '), 'all')
       from t3802c_forms where coalesce(public.crm_ident_key(kind, value), '-') is distinct from want), 'all');
  perform pg_temp.t3802c_check('N-2', 'the table holds at least 45 rows, of both changed kinds',
    (select (count(*) >= 45 and count(*) filter (where kind = 'phone') >= 20 and count(*) filter (where kind = 'handle') >= 20)::text
       from t3802c_forms), 'true');
  perform pg_temp.t3802c_check('N-2', 'a video written either way is one key; ids differing only in case are two',
    (public.crm_ident_key('handle', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') = public.crm_ident_key('handle', 'https://youtu.be/dQw4w9WgXcQ'))::text
      || '/' || (public.crm_ident_key('handle', 'https://youtu.be/dQw4w9WgXcQ') <> public.crm_ident_key('handle', 'https://youtu.be/dqw4w9wgxcq'))::text
      || '/' || (public.crm_ident_key('handle', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') <> public.crm_ident_key('handle', 'https://www.youtube.com/watch?v=DQW4W9WGXCQ'))::text,
    'true/true/true');
  perform pg_temp.t3802c_check('N-2', 'every other known profile handle is still the same whatever its case',
    (public.crm_ident_key('handle', 'https://www.YouTube.com/@AliceCooks') = public.crm_ident_key('handle', 'youtube.com/@alicecooks'))::text
      || '/' || (public.crm_ident_key('handle', 'https://Instagram.com/Palm.Court') = public.crm_ident_key('handle', 'instagram.com/palm.court'))::text
      -- [TEST-MOD-APPROVED #3802] a YouTube channel id now keeps its case, like a video id.
      || '/' || (public.crm_ident_key('handle', 'https://www.youtube.com/channel/UCabc') <> public.crm_ident_key('handle', 'https://www.youtube.com/channel/ucABC'))::text,
    'true/true/true');

  for p in select * from t3802c_phones loop
    insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
    values ('creators', 'N2 phone pair ' || md5(p.a || p.b), 'identified', 'issue3802c-fixture', 'issue3802c-fixture')
    returning id into v_c;
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_c, 'phone', p.a, public.crm_ident_key('phone', p.a), 'issue3802c-fixture');
    v := coalesce((select h.rule from public.crm_identifier_hits('creators',
           public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p.b))), null) h
          where h.record_id = v_c), 'none');
    if v is distinct from p.want then
      v_bad := v_bad || format('[%s ~ %s: got %s want %s] ', p.a, p.b, v, p.want);
    end if;
    delete from public.crm_record_identifiers where record_id = v_c;
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_c, 'phone', p.b, public.crm_ident_key('phone', p.b), 'issue3802c-fixture');
    v := coalesce((select h.rule from public.crm_identifier_hits('creators',
           public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p.a))), null) h
          where h.record_id = v_c), 'none');
    if v is distinct from p.want then
      v_bad := v_bad || format('[%s ~ %s: got %s want %s] ', p.b, p.a, v, p.want);
    end if;
    delete from public.crm_records where id = v_c;
  end loop;
  perform pg_temp.t3802c_check('N-3', 'every pair of phone numbers matches as documented, both ways round',
    (select count(*)::text from t3802c_phones) || ' ' || v_bad, '28 ');
end;
$n2$;

-- ---------------------------------------------------------------------------
-- N-4 -- duplicate detection by a video link.
-- ---------------------------------------------------------------------------
do $n4$
declare
  v_c uuid;
begin
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
  values ('creators', 'N4 Video Creator', 'identified', 'issue3802c-fixture', 'issue3802c-fixture')
  returning id into v_c;
  insert into public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by)
  select v_c, e->>'kind', e->>'platform', e->>'value', e->>'value_key', 'issue3802c-fixture'
  from jsonb_array_elements(public.crm_clean_identifiers(
    '[{"kind": "handle", "value": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}, {"kind": "phone", "value": "+54 9 11 4321 8765"}]')) e;
  perform pg_temp.t3802c_check('N-4', 'the short link of a stored video finds it, exactly',
    (select string_agg(h.rule, ',') from public.crm_identifier_hits('creators',
       public.crm_clean_identifiers('[{"kind": "handle", "value": "https://youtu.be/dQw4w9WgXcQ?si=x"}]'), null) h where h.record_id = v_c), 'exact');
  perform pg_temp.t3802c_check('N-4', 'a video id that differs only in case is another video',
    (select count(*)::text from public.crm_identifier_hits('creators',
       public.crm_clean_identifiers('[{"kind": "handle", "value": "https://youtu.be/dqw4w9wgxcq"}]'), null) h where h.record_id = v_c), '0');
  perform pg_temp.t3802c_check('N-4', 'the number written without the mobile 9 finds it, exactly',
    (select string_agg(h.rule, ',') from public.crm_identifier_hits('creators',
       public.crm_clean_identifiers('[{"kind": "phone", "value": "+54 11 4321 8765"}]'), null) h where h.record_id = v_c), 'exact');
  perform pg_temp.t3802c_check('N-4', 'the cleaner treats both ways of writing one video, and of one number, as one detail',
    (select jsonb_agg(e->>'value_key' order by e->>'value_key')::text from jsonb_array_elements(public.crm_clean_identifiers(
       '[{"kind": "handle", "value": "https://youtu.be/dQw4w9WgXcQ"}, {"kind": "handle", "value": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
         {"kind": "phone", "value": "+52 1 55 1234 5678"}, {"kind": "phone", "value": "+52 55 1234 5678"}]')) e),
    '["+525512345678", "youtube.com/watch?v=dQw4w9WgXcQ"]');
  perform pg_temp.t3802c_check('N-4', 'the short, embed, live, no-cookie and Music links of a stored video find it, exactly',
    (select string_agg(coalesce((select string_agg(h.rule, ',') from public.crm_identifier_hits('creators',
       public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'handle', 'value', l))), null) h where h.record_id = v_c), 'none'), '/' order by l)
       from unnest(array['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/embed/dQw4w9WgXcQ',
                         'https://www.youtube.com/live/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                         'https://music.youtube.com/watch?v=dQw4w9WgXcQ']) l),
    'exact/exact/exact/exact/exact');
  perform pg_temp.t3802c_check('N-4', 'the national form with the mobile 9, and the 15 form, find the stored number',
    (select string_agg(coalesce((select string_agg(h.rule, ',') from public.crm_identifier_hits('creators',
       public.crm_clean_identifiers(jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', l))), null) h where h.record_id = v_c), 'none'), '/' order by l)
       from unnest(array['9 11 4321 8765', '011 15 4321-8765', '11 15 4321 8765', '+54 11 15 4321 8765']) l),
    'exact/national_number/national_number/national_number');
  delete from public.crm_records where id = v_c;
end;
$n4$;

-- ---------------------------------------------------------------------------
-- N-5 -- the stored forms. The earlier function is put back for the length
-- of this block, rows are written as it wrote them, and then the follow-up
-- file runs as it will in production.
-- ---------------------------------------------------------------------------
do $n5setup$
begin
  execute (select sql from t3802c_src where k = 'old_fn');
end;
$n5setup$;

create temp table t3802c_before on commit drop as select 1 as n where false;
do $n5rows$
declare
  v_a uuid;
  v_b uuid;
  v_c uuid;
  v_d uuid;
begin
  if public.crm_ident_key('handle', 'https://www.youtube.com/watch?v=AbCdEf1') <> 'youtube.com/watch?v=abcdef1' then
    raise exception 'N-5 setup: the earlier function was not put back';
  end if;
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by) values
    ('creators', 'N5 A swap', 'identified', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_a;
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by) values
    ('creators', 'N5 B one video twice', 'identified', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_b;
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by) values
    ('hosts', 'N5 C one number twice', 'prospect', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_c;
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by) values
    ('hosts', 'N5 D untouched', 'prospect', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_d;
  -- id, record, kind, value, author, time: written with the earlier key.
  insert into public.crm_record_identifiers (id, record_id, kind, platform, value, value_key, created_by, created_at)
  select x.id::uuid, x.rec, x.kind, x.platform, x.value, public.crm_ident_key(x.kind, x.value), x.who, x.at::timestamptz
  from (values
    -- A: the long link of one video already holds the key the short link of another becomes.
    ('3802c000-0000-4000-a000-000000000001', v_a, 'handle', 'youtube', 'https://www.youtube.com/watch?v=ABCdef1', 'n5-a1', '2026-01-01 10:00+00'),
    ('3802c000-0000-4000-a000-000000000002', v_a, 'handle', null,      'https://youtu.be/abcdef1',               'n5-a2', '2026-01-02 10:00+00'),
    -- B: one video written two ways, both re-keyed to one form; the earlier is kept.
    ('3802c000-0000-4000-a000-000000000003', v_b, 'handle', null,      'https://youtu.be/XyZ12345',              'n5-b1', '2026-01-03 10:00+00'),
    ('3802c000-0000-4000-a000-000000000004', v_b, 'handle', 'youtube', 'https://www.youtube.com/watch?v=XyZ12345', 'n5-b2', '2026-01-04 10:00+00'),
    -- C: one number written two ways; the row that already holds the form is kept, though it is newer.
    ('3802c000-0000-4000-a000-000000000005', v_c, 'phone',  null,      '+54 9 11 1234 5678',                     'n5-c1', '2026-01-05 10:00+00'),
    ('3802c000-0000-4000-a000-000000000006', v_c, 'phone',  null,      '+54 11 1234 5678',                       'n5-c2', '2026-01-06 10:00+00'),
    ('3802c000-0000-4000-a000-000000000007', v_c, 'phone',  null,      '+52 1 55 1234 5678',                     'n5-c3', '2026-01-07 10:00+00'),
    -- D: nothing here changes.
    ('3802c000-0000-4000-a000-000000000008', v_d, 'handle', 'instagram', 'https://www.instagram.com/Palm.Court/', 'n5-d1', '2026-01-08 10:00+00'),
    ('3802c000-0000-4000-a000-000000000009', v_d, 'phone',  null,      '+54 9 11 1234 567',                      'n5-d2', '2026-01-09 10:00+00'),
    ('3802c000-0000-4000-a000-00000000000a', v_d, 'email',  null,      'N5@Example.com',                         'n5-d3', '2026-01-10 10:00+00'),
    -- E: a channel id and an Argentine 15 form, re-keyed to their new forms.
    ('3802c000-0000-4000-a000-00000000000b', v_d, 'handle', 'youtube', 'https://www.youtube.com/channel/UCuAXFkgsw1L7x', 'n5-e1', '2026-01-11 10:00+00'),
    ('3802c000-0000-4000-a000-00000000000c', v_d, 'phone',  null,      '+54 351 15 123 4567',                    'n5-e2', '2026-01-12 10:00+00')
  ) as x(id, rec, kind, platform, value, who, at);
end;
$n5rows$;

drop table t3802c_before;
create temp table t3802c_before on commit drop as
  select i.id, i.record_id, i.kind, i.value, i.value_key, i.national, i.tail9, i.created_by, i.created_at
  from public.crm_record_identifiers i where i.created_by like 'n5-%';

-- The follow-up file, without its own BEGIN and COMMIT.
:t3802c_body

do $n5$
begin
  perform pg_temp.t3802c_check('N-5', 'the rows written by the earlier function had its keys',
    (select string_agg(value_key, ' ' order by created_by) from t3802c_before),
    'youtube.com/watch?v=abcdef1 youtu.be/abcdef1 youtu.be/XyZ12345 youtube.com/watch?v=xyz12345 +5491112345678 +541112345678 +5215512345678 palm.court +549111234567 n5@example.com ucuaxfkgsw1l7x +54351151234567');
  perform pg_temp.t3802c_check('N-5', 'after the file: each row and its key, in the order written',
    (select string_agg(i.created_by || '=' || i.value_key, ' ' order by i.created_by)
       from public.crm_record_identifiers i where i.created_by like 'n5-%'),
    'n5-a1=youtube.com/watch?v=ABCdef1 n5-a2=youtube.com/watch?v=abcdef1 n5-b1=youtube.com/watch?v=XyZ12345 n5-c2=+541112345678 n5-c3=+525512345678 n5-d1=palm.court n5-d2=+549111234567 n5-d3=n5@example.com n5-e1=UCuAXFkgsw1L7x n5-e2=+543511234567');
  perform pg_temp.t3802c_check('N-5', 'a re-keyed row keeps its id, record, value, author and time',
    (select count(*)::text from public.crm_record_identifiers i join t3802c_before b on b.id = i.id
      where i.record_id = b.record_id and i.value = b.value and i.created_by = b.created_by and i.created_at = b.created_at
        and i.kind = b.kind), '10');
  perform pg_temp.t3802c_check('N-5', 'a row whose key did not change is the same row, untouched',
    (select string_agg(i.created_by, ',' order by i.created_by) from public.crm_record_identifiers i join t3802c_before b on b.id = i.id
      where i.value_key = b.value_key and i.national is not distinct from b.national and i.tail9 is not distinct from b.tail9), 'n5-c2,n5-d1,n5-d2,n5-d3');
  perform pg_temp.t3802c_check('N-5', 'national and tail9 follow the new key',
    (select string_agg(i.created_by || '=' || coalesce(i.national, '-') || '/' || coalesce(i.tail9, '-'), ' ' order by i.created_by)
       from public.crm_record_identifiers i where i.created_by in ('n5-c2', 'n5-c3')),
    'n5-c2=1112345678/112345678 n5-c3=5512345678/512345678');
  perform pg_temp.t3802c_check('N-5', 'every stored row now holds the form the function gives',
    (select count(*)::text from public.crm_record_identifiers i where i.value_key is distinct from public.crm_ident_key(i.kind, i.value)), '0');
end;
$n5$;

-- ---------------------------------------------------------------------------
-- N-6 -- the self-check, as shipped and against mistakes.
-- ---------------------------------------------------------------------------
create function pg_temp.t3802c_try_check() returns text
language plpgsql as $fn$
begin
  execute (select sql from t3802c_src where k = 'check');
  return 'passed';
exception when others then
  return sqlerrm;
end;
$fn$;

do $n6$
declare
  v_new text;
  v text;
begin
  perform pg_temp.t3802c_check('N-6', 'the self-check passes as shipped', pg_temp.t3802c_try_check(), 'passed');
  v_new := pg_get_functiondef('public.crm_ident_key(text,text)'::regprocedure);

  -- The earlier function: the documented forms are not given.
  begin
    execute (select sql from t3802c_src where k = 'old_fn');
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to the earlier normal form', split_part(v, ' (', 1),
    'issue 3802 normal form follow-up self-check: crm_ident_key() does not give the normal form it is documented to give');

  -- A video id lower-cased again.
  begin
    execute replace(v_new, 'c_video  constant text := ''[A-Za-z0-9_-]{6,20}'';', 'c_video  constant text := ''[a-z0-9_-]{6,20}'';');
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a video id that loses its case', split_part(v, ' (', 1),
    'issue 3802 normal form follow-up self-check: crm_ident_key() does not give the normal form it is documented to give');

  -- The mobile digit dropped whatever follows it.
  begin
    execute replace(v_new, '^[+]549[0-9]{10}$', '^[+]549[0-9]{6,}$');
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a mobile digit dropped from a number that is too short', split_part(v, ' (', 1),
    'issue 3802 normal form follow-up self-check: crm_ident_key() does not give the normal form it is documented to give');

  -- A grant to the signed-in role.
  begin
    grant execute on function public.crm_ident_key(text, text) to authenticated;
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a grant to the signed-in role', v,
    'issue 3802 normal form follow-up self-check: crm_ident_key() grants changed');

  -- Another attribute.
  begin
    alter function public.crm_ident_key(text, text) stable;
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a changed attribute', v,
    'issue 3802 normal form follow-up self-check: crm_ident_key() lost its signature or attributes');

  -- A stored row left with a key that is not its normal form.
  begin
    alter table public.crm_record_identifiers drop constraint crm_record_identifiers_key_check;
    update public.crm_record_identifiers set value_key = 'youtube.com/watch?v=abcdef2' where created_by = 'n5-a2';
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a stored row that does not hold its normal form', v,
    'issue 3802 normal form follow-up self-check: 1 stored contact detail(s) do not hold their normal form');

  -- A re-keyed row that went missing.
  begin
    delete from public.crm_record_identifiers where created_by = 'n5-b1';
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a contact detail lost while re-keying', v,
    'issue 3802 normal form follow-up self-check: 2 contact detail(s) were lost while re-keying');

  -- The earlier matcher, which reads no number in its country.
  begin
    execute (select sql from t3802c_src where k = 'old_hits');
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a matcher that misses a way of writing a number', split_part(v, ' (', 1),
    'issue 3802 normal form follow-up self-check: crm_identifier_hits() misses a way of writing a number');

  -- A grant on the replaced matcher.
  begin
    grant execute on function public.crm_identifier_hits(text, jsonb, uuid) to authenticated;
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a grant on a replaced function', v,
    'issue 3802 normal form follow-up self-check: crm_identifier_hits() grants changed');

  -- The agent search turned into a function that runs as its caller.
  begin
    alter function public.team_agent_records_find(jsonb) security invoker;
    v := pg_temp.t3802c_try_check();
    raise exception 'n6-undo' using errcode = 'P3802';
  exception when sqlstate 'P3802' then null;
  end;
  perform pg_temp.t3802c_check('N-6', 'it objects to a replaced function that lost an attribute', v,
    'issue 3802 normal form follow-up self-check: public.team_agent_records_find(jsonb) lost its signature or attributes');

  perform pg_temp.t3802c_check('N-6', 'every mistake was undone: it passes again', pg_temp.t3802c_try_check(), 'passed');
end;
$n6$;

-- ---------------------------------------------------------------------------
-- N-7 -- an agent's search, as a teammate with the pipelines. Part of an email
-- or a handle is found whatever its case, in the normal form and as typed.
-- ---------------------------------------------------------------------------
alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users (id, email, email_confirmed_at) values ('3802c000-0000-4000-c000-000000000001', 'issue3802c-growth@test.local', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('issue3802c-growth@test.local', 'growth', 'active', now());

create function pg_temp.t3802c_find(p_q text) returns text
language plpgsql as $fn$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claim.sub', '3802c000-0000-4000-c000-000000000001', true);
  perform set_config('request.jwt.claim.email', 'issue3802c-growth@test.local', true);
  perform set_config('request.jwt.claims', '{"sub": "3802c000-0000-4000-c000-000000000001", "email": "issue3802c-growth@test.local", "role": "authenticated"}', true);
  v := public.team_agent_records_find(jsonb_build_object('pipeline', 'creators', 'q', p_q));
  return coalesce((select string_agg(r->>'name', ',' order by r->>'name') from jsonb_array_elements(v->'records') r), '-');
exception when others then
  return 'ERR:' || sqlerrm;
end;
$fn$;

do $n7$
declare
  v_v uuid;
  v_l uuid;
begin
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
  values ('creators', 'N7 Video', 'identified', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_v;
  insert into public.crm_records (pipeline, name, stage, created_by, updated_by)
  values ('creators', 'N7 Linktree', 'identified', 'issue3802c-fixture', 'issue3802c-fixture') returning id into v_l;
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_v, 'handle', 'https://youtu.be/dQw4w9WgXcQ', public.crm_ident_key('handle', 'https://youtu.be/dQw4w9WgXcQ'), 'issue3802c-fixture'),
         (v_l, 'handle', 'https://linktr.ee/AliceCooks', public.crm_ident_key('handle', 'https://linktr.ee/AliceCooks'), 'issue3802c-fixture');
  perform pg_temp.t3802c_check('N-7', 'a bare video id, any part of it, in any case, finds the record',
    concat_ws('|', pg_temp.t3802c_find('dQw4w9WgXcQ'), pg_temp.t3802c_find('dqw4w9wgxcq'), pg_temp.t3802c_find('dQw4w'),
                   pg_temp.t3802c_find('https://www.youtube.com/shorts/dQw4w9WgXcQ')),
    'N7 Video|N7 Video|N7 Video|N7 Video');
  perform pg_temp.t3802c_check('N-7', 'a link-in-bio name, in any case, finds the record',
    concat_ws('|', pg_temp.t3802c_find('AliceCooks'), pg_temp.t3802c_find('alicecooks'), pg_temp.t3802c_find('@AliceCooks'),
                   pg_temp.t3802c_find('linktr.ee/alicecooks')),
    'N7 Linktree|N7 Linktree|N7 Linktree|N7 Linktree');
  perform pg_temp.t3802c_check('N-7', 'text that is in neither finds neither, and a short search finds nothing by part',
    concat_ws('|', pg_temp.t3802c_find('zzqx9'), pg_temp.t3802c_find('dQ')), '-|-');
  delete from public.crm_records where id in (v_v, v_l);
end;
$n7$;

-- ---------------------------------------------------------------------------
-- Verdict.
-- ---------------------------------------------------------------------------
do $verdict$
declare
  v_total int;
  v_failed int;
  r record;
begin
  select count(*), count(*) filter (where not ok) into v_total, v_failed from t3802c_results;
  for r in select * from t3802c_results where not ok order by seq loop
    raise warning 'ISSUE-3802 NORMAL FORM FAILED % | % | %', r.test, r.label, r.detail;
  end loop;
  if v_failed > 0 or v_total < 40 then
    raise exception 'ISSUE-3802 NORMAL FORM FAIL: % of % checks failed (at least 40 must run)', v_failed, v_total;
  end if;
  raise notice 'ISSUE-3802 NORMAL FORM PASS: % checks across N-1..N-7, 0 failed', v_total;
end;
$verdict$;

rollback;
