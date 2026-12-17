-- Issue #4847 P1 (M1 ICPs, M2 stages, M3 pipelines/owners/park/grade/outcomes) -- implementor
-- suite on the fully replayed PG17 schema. Everything is rolled back.
--
-- MINGLA-INVARIANT: I-CRM-STAGE-PROOF-FOR-EVERY-WRITER | issue #4847 | crm_4847_stage_proof_guard (crm_records) and crm_4847_pipeline_row_guard (crm_record_pipelines) refuse a forward move without the target stage's proof, for a person, an agent and a direct write.
-- MINGLA-INVARIANT: I-CRM-STAGE-IDS-NEVER-CHANGE | issue #4847 | crm_stage_rename changes only label and hint.
-- MINGLA-INVARIANT: I-CRM-LEGACY-STAGE-NO-ENTRY | issue #4847 | crm_4847_stage_valid refuses any move into a legacy stage.
-- MINGLA-INVARIANT: I-CRM-REASON-ON-EVERY-EDIT | issue #4847 | every #4847 edit RPC raises reason_required without a reason.
-- MINGLA-INVARIANT: I-CRM-ONE-MAIN-ICP-PER-PIPELINE | issue #4847 | crm_record_icps_one_main.
-- MINGLA-INVARIANT: I-CRM-HOME-STAGE-SINGLE-OWNER | issue #4847 | crm_4847_pipeline_row_guard refuses a direct write to the home row's stage.
--
--   SC9   an ICP added with a reason shows in the definition, the connector's config,
--         the add path and targets at once; an agent cannot add one.
--   SC10  retire refuses while a live form or the router uses the ICP (naming it);
--         retire with move_to moves the cards; a retired or unknown ICP is refused.
--   SC11  a stage rename changes the label everywhere and never the id; the cadence
--         dry run plans the same moves before and after.
--   SC12  every edit RPC refuses without a reason and keeps the reason in the audit log.
--   SC13  several ICPs, one main; changing the main needs a reason; two mains is refused.
--   SC14  several owners, one main; the last owner cannot be removed.
--   SC15  a host card joins Creators at a chosen stage, with its own row and tagged history.
--   SC16  Stopped in Creators leaves the card active in Hosts.
--   SC17  "Spoke, follow up" pauses sequences in both pipelines for 7 days.
--   SC18  New lead to Reaching out with no outbound touch is refused for a person, an
--         agent and a direct write; it passes once a touch is logged; no move into a
--         legacy stage; the home row's stage cannot be written directly.
--   SC19  the demo rule still refuses Demo booked without a linked demo.
--   SC20  the six call outcomes apply their rules on the server.
--   SC21  park sets the return date (90 days by default), refuses a second park, and the
--         daily return brings the card back as a Next up item (P2: crm_alerts park_return);
--         from the third round it asks Park again or Lost.
--   SC22  a move "without automations" is logged.
--   REVIEW every card already there sits in Needs review with its old stage; a new card does not.
--
-- FAILS-ON-REVERT: on origin/main (no #4847 M1 to M3) the first block fails (crm_icp_add does
-- not exist). Dropping crm_4847_stage_proof_guard fails SC18; dropping crm_4847_pipeline_row_guard
-- fails SC18 (home row) and SC15 (invalid stage); dropping crm_record_icps_one_main fails SC13.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c000-000000000001', 'seth.p14847@test.local'),
  ('tao',  '48470000-0000-4000-c000-000000000002', 'tao.p14847@test.local'),
  ('kemi', '48470000-0000-4000-c000-000000000003', 'kemi.p14847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.p14847@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who <> 'seth';

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;

create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', v_id::text, true);
    perform set_config('request.jwt.claim.email', v_email, true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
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
create function pg_temp.next_request() returns void
language sql as $fn$
  update public.team_agent_calls set xact_id = '3'::xid8, started_at = started_at - interval '5 minutes' where xact_id <> '3'::xid8
$fn$;
create function pg_temp.person(p_who text, p_sql text) returns text
language plpgsql as $fn$
begin
  perform pg_temp.next_request();
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.agent(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text;
begin
  perform pg_temp.next_request();
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  insert into public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at)
  values (gen_random_uuid(), v_email, v_id, 'claude', 'move_stage', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.raw(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    execute p_sql into v_out;
    return coalesce(v_out, 'ok');
  exception when others then
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_like text) returns void
language plpgsql as $fn$
declare v_ok boolean := coalesce(p_got like p_like, false);
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want like %s', coalesce(p_got, 'NULL'), p_like));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want like ' || p_like || ')' end;
end;
$fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid language sql as $fn$
  insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id
$fn$;
create function pg_temp.rk() returns text language sql as $fn$ select 'p14847-' || gen_random_uuid()::text $fn$;
create function pg_temp.add_card(p_k text, p_pipeline text, p_name text, p_owner text) returns uuid
language plpgsql as $fn$
declare v text;
begin
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline,
         jsonb_build_object('name', p_name, 'owners', jsonb_build_array(p_owner),
                            'identifiers', jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p14847.test'))),
         'seth.p14847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;

-- A card that was there before #4847, written whole (as on merge day).
insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by) values
  ('48470000-0000-4000-d000-000000000001', 'hosts', 'Old Replied Host P1', 'replied', 'seth.p14847@test.local', 'seth.p14847@test.local');
select pg_temp.keep('old', '48470000-0000-4000-d000-000000000001');
select pg_temp.add_card('host', 'hosts', 'Harmattan Club P1', 'tao.p14847@test.local');
select pg_temp.add_card('host2', 'hosts', 'Lantern Room P1', 'tao.p14847@test.local');
select pg_temp.add_card('cre', 'creators', 'Creator Ada P1', 'kemi.p14847@test.local');

-- ───────────────────────────── REVIEW (merge-day shape) ─────────────────────────────
do $t$
begin
  -- The back-fill ran in M3 before these cards existed; reproduce it for the old
  -- card the way M3 did, and check the shape of a card made after #4847.
  perform public.crm_4847_home_sync(true);
  update public.crm_record_pipelines set review_state = 'needs_review', legacy_stage = stage, review_batch = 2
   where record_id = pg_temp.id('old') and is_home;
  perform public.crm_4847_home_sync(false);
  perform pg_temp.chk('REVIEW', 'a card written whole gets its home row with the same stage',
    (select stage || '/' || is_home::text from public.crm_record_pipelines where record_id = pg_temp.id('old')), 'replied/true');
  perform pg_temp.chk('REVIEW', 'needs review keeps the old stage for undo',
    (select review_state || '/' || legacy_stage from public.crm_record_pipelines where record_id = pg_temp.id('old')), 'needs_review/replied');
  perform pg_temp.chk('REVIEW', 'a card made after #4847 is not in Needs review',
    (select coalesce(review_state, 'none') || '/' || stage from public.crm_record_pipelines where record_id = pg_temp.id('host') and is_home), 'none/prospect');
  perform pg_temp.chk('REVIEW', 'the review state is not an edit path for the stage (stage unchanged)',
    (select stage from public.crm_records where id = pg_temp.id('old')), 'replied');
end;
$t$;

-- ───────────────────────────── SC9 add an ICP ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', $q$select public.crm_icp_add('hosts', 'Supper club', null, null, null)::text$q$);
  perform pg_temp.lk('SC9', 'no reason: refused', v, 'ERR:22023:reason_required:%');
  v := pg_temp.agent('tao', $q$select public.crm_icp_add('hosts', 'Supper club', null, null, 'agents try')::text$q$);
  perform pg_temp.lk('SC9', 'an agent cannot change the list', v, 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('tao', $q$select public.crm_icp_add('hosts', 'Supper club', null, null, 'Hosts in Lagos asked for it')::text$q$);
  perform pg_temp.chk('SC9', 'added with its short id', (v::jsonb)->>'id', 'supper_club');
  perform pg_temp.chk('SC9', 'in the definition at once, last',
    (select i->>'label' from jsonb_array_elements(public.crm_pipeline_def('hosts')->'icps') with ordinality t(i, o) order by o desc limit 1), 'Supper club');
  v := pg_temp.person('kemi', $q$select public.crm_config()::text$q$);
  perform pg_temp.chk('SC9', 'the connector''s config (get_started) lists it',
    (select count(*)::text from jsonb_array_elements((v::jsonb)->'pipelines'->'hosts'->'icps') i where i->>'id' = 'supper_club'), '1');
  v := pg_temp.raw(format($q$select public.crm_record_create_core('hosts', %L::jsonb, 'tao.p14847@test.local', NULL)::text$q$,
         jsonb_build_object('name', 'Supper Club Host P1', 'icp', 'supper_club', 'owners', jsonb_build_array('tao.p14847@test.local'))));
  perform pg_temp.chk('SC9', 'the add path accepts it with no deploy', (v::jsonb)->'record'->>'icp', 'supper_club');
  perform pg_temp.chk('SC9', 'and it is the card''s main ICP',
    (select icp from public.crm_record_icps where record_id = ((v::jsonb)->'record'->>'id')::uuid and is_main), 'supper_club');
  perform pg_temp.chk('SC9', 'a target can use it',
    pg_temp.raw($q$insert into public.crm_targets (region_id, icp, monthly_target, created_by, updated_by) values (gen_random_uuid(), 'supper_club', 3, 'system', 'system') returning 'ok'$q$), 'ok');
  perform pg_temp.chk('SC9', 'the reason is in the audit log and the ICP history',
    (select reason from public.admin_audit_log where action = 'crm.icp_add' and target_id = 'hosts:supper_club') || '|' ||
    (select reason from public.crm_icp_events where icp_id = 'supper_club' and action = 'add'), 'Hosts in Lagos asked for it|Hosts in Lagos asked for it');
  v := pg_temp.person('tao', $q$select public.crm_icp_add('hosts', 'supper CLUB', null, null, 'twice')::text$q$);
  perform pg_temp.lk('SC9', 'the same name twice is refused', v, 'ERR:22023:icp_exists:%');
  v := pg_temp.person('tao', $q$select public.crm_icp_similar('hosts', 'super club')::text$q$);
  perform pg_temp.chk('SC9', 'Did you mean finds it', (v::jsonb)->0->>'id', 'supper_club');
end;
$t$;

-- ───────────────────────────── SC10 retire ─────────────────────────────
do $t$
declare v text; v_form uuid := '48470000-0000-4000-e000-000000000010'; v_ver uuid := '48470000-0000-4000-e000-000000000011';
        v_def jsonb := public.forms_default_definition('host', NULL);
begin
  v := pg_temp.person('tao', $q$select public.crm_icp_retire('hosts', 'restaurant_bar', null, 'tidy up')::text$q$);
  perform pg_temp.lk('SC10', 'an ICP the form router writes cannot be retired, and the refusal names it', v, 'ERR:22023:icp_in_use:%form-to-pipeline router%');
  insert into public.forms (id, key, name, audience, status, draft, created_by, updated_by)
  values (v_form, 'p14847-supper', 'Supper club demo', 'host', 'draft', v_def, (select id from tx_people where who = 'seth'), (select id from tx_people where who = 'seth'));
  insert into public.form_versions (id, form_id, version, definition, definition_sha256, published_by)
  values (v_ver, v_form, 1, v_def || '{"routing":{"card":{"on":true,"pipeline":"hosts","icp":"supper_club"}}}', repeat('9', 64), (select id from tx_people where who = 'seth'));
  update public.forms set status = 'live', live_version_id = v_ver where id = v_form;
  v := pg_temp.person('tao', $q$select public.crm_icp_retire('hosts', 'supper_club', null, 'tidy up')::text$q$);
  perform pg_temp.lk('SC10', 'a live form that uses it blocks the retire, by name', v, 'ERR:22023:icp_in_use:%the form Supper club demo%');
  update public.forms set status = 'draft' where id = v_form;

  update public.crm_records set icp = 'supper_club' where id = pg_temp.id('host2');
  v := pg_temp.person('tao', $q$select public.crm_icp_retire('hosts', 'supper_club', 'community_host', null)::text$q$);
  perform pg_temp.lk('SC10', 'retire needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.person('tao', $q$select public.crm_icp_retire('hosts', 'supper_club', 'community_host', 'Folded into community hosts')::text$q$);
  perform pg_temp.chk('SC10', 'retired with its cards moved', (v::jsonb)->>'cards_moved', '2');
  perform pg_temp.chk('SC10', 'the card''s ICP moved, and its main row with it',
    (select c.icp || '/' || x.icp from public.crm_records c join public.crm_record_icps x on x.record_id = c.id and x.is_main where c.id = pg_temp.id('host2')),
    'community_host/community_host');
  perform pg_temp.chk('SC10', 'no card holds the retired ICP', (select count(*)::text from public.crm_record_icps where icp = 'supper_club'), '0');
  perform pg_temp.chk('SC10', 'the move is in the ICP history',
    (select (after->>'cards') from public.crm_icp_events where icp_id = 'supper_club' and action = 'move_cards'), '2');
  perform pg_temp.chk('SC10', 'it leaves the definition', (select count(*)::text from jsonb_array_elements(public.crm_pipeline_def('hosts')->'icps') i where i->>'id' = 'supper_club'), '0');
  perform pg_temp.lk('SC10', 'a retired ICP cannot be set again',
    pg_temp.raw(format($q$update public.crm_records set icp = 'supper_club' where id = %L$q$, pg_temp.id('host'))), 'ERR:22023:icp_retired:%');
  perform pg_temp.lk('SC10', 'a direct write of an unknown ICP is refused',
    pg_temp.raw(format($q$update public.crm_records set icp = 'nonexistent' where id = %L$q$, pg_temp.id('host'))), 'ERR:22023:invalid_icp:%');
end;
$t$;

-- ───────────────────────────── SC11 rename a stage ─────────────────────────────
-- The sweep's team and restart date for this suite (config, as #4571 W6c does).
update public.ops_settings
   set value = value || jsonb_build_object('team', jsonb_build_array('tao.p14847@test.local'),
                                           'since', ((now() at time zone 'Africa/Lagos')::date - 30)::text)
 where key = 'cadence_sweep';
-- A quiet host at Reaching out with a call logged, for the cadence plan.
insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by) values
  ('48470000-0000-4000-d000-000000000011', 'hosts', 'Cadence Host P1', 'prospect', 'tao.p14847@test.local', 'tao.p14847@test.local');
insert into public.crm_record_owners (record_id, owner_email, added_by) values ('48470000-0000-4000-d000-000000000011', 'tao.p14847@test.local', 'seth.p14847@test.local');
insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
values ('48470000-0000-4000-d000-000000000011', 'phone', '+2348035554847', public.crm_ident_key('phone', '+2348035554847'), 'seth.p14847@test.local');
insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, stage_at, occurred_at, created_at)
values ('48470000-0000-4000-d000-000000000011', 'touch', 'tao.p14847@test.local', 'called', 'phone', 'outbound', 'prospect', now() - interval '3 days', now());
do $t$
declare v text; j1 jsonb; j2 jsonb; v_plan1 text; v_plan2 text;
begin
  j1 := public.crm_cadence_sweep(true, 'manual');
  v_plan1 := (select string_agg(record_id::text || action || coalesce(to_stage, ''), ',' order by record_id, action) from public.crm_cadence_sweep_actions where run_id = (j1->>'run_id')::uuid);
  v := pg_temp.person('tao', $q$select public.crm_stage_rename('hosts', 'contacted', 'Reaching out now', null, null)::text$q$);
  perform pg_temp.lk('SC11', 'a rename needs a reason', v, 'ERR:22023:reason_required:%');
  v := pg_temp.agent('tao', $q$select public.crm_stage_rename('hosts', 'contacted', 'Reaching out now', null, 'agent')::text$q$);
  perform pg_temp.lk('SC11', 'an agent cannot rename', v, 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('tao', $q$select public.crm_stage_rename('hosts', 'contacted', 'Reaching out now', null, 'Clearer for the team')::text$q$);
  perform pg_temp.chk('SC11', 'the column title changes', public.crm_stage_def('hosts', 'contacted')->>'label', 'Reaching out now');
  perform pg_temp.chk('SC11', 'the id does not', (select count(*)::text from public.crm_stages where pipeline = 'hosts' and id = 'contacted'), '1');
  v := pg_temp.person('kemi', $q$select public.crm_config()::text$q$);
  perform pg_temp.chk('SC11', 'the connector reads the new label',
    (select s->>'label' from jsonb_array_elements((v::jsonb)->'pipelines'->'hosts'->'stages') s where s->>'id' = 'contacted'), 'Reaching out now');
  j2 := public.crm_cadence_sweep(true, 'manual');
  v_plan2 := (select string_agg(record_id::text || action || coalesce(to_stage, ''), ',' order by record_id, action) from public.crm_cadence_sweep_actions where run_id = (j2->>'run_id')::uuid);
  perform pg_temp.chk('SC11', 'the cadence dry run plans the same moves', v_plan2, v_plan1);
  perform pg_temp.chk('SC11', 'and the same counts', (j2->'counts')::text, (j1->'counts')::text);
  perform pg_temp.chk('SC11', 'the plan includes the first-touch move', (v_plan1 like '%48470000-0000-4000-d000-000000000011contacted%')::text, 'true');
  perform pg_temp.chk('SC11', 'a version was saved with the reason',
    (select reason from public.crm_stage_versions where pipeline = 'hosts' and action = 'rename' order by id desc limit 1), 'Clearer for the team');
end;
$t$;

-- ───────────────────────────── SC12 reasons on every edit ─────────────────────────────
do $t$
declare v text; r record;
begin
  for r in select * from (values
    ('crm_icp_rename',        $q$select public.crm_icp_rename('hosts', 'partner_org', 'Partner', null)::text$q$),
    ('crm_icp_reorder',       $q$select public.crm_icp_reorder('hosts', array['partner_org'], null)::text$q$),
    ('crm_record_icp_set',    format($q$select public.crm_record_icp_set(%L, 'hosts', array['event_organizer'], 'event_organizer', '  ')::text$q$, pg_temp.id('host'))),
    ('crm_stage_add',         $q$select public.crm_stage_add('hosts', 'Contract out', 'setup', null, 'none', null, null)::text$q$),
    ('crm_stage_move',        $q$select public.crm_stage_move('hosts', array['prospect'], null)::text$q$),
    ('crm_stage_retire',      $q$select public.crm_stage_retire('hosts', 'selling', null)::text$q$),
    ('crm_stage_restore',     $q$select public.crm_stage_restore(1, null)::text$q$),
    ('crm_record_owners_set', format($q$select public.crm_record_owners_set(%L, null, array['tao.p14847@test.local'], null, null)::text$q$, pg_temp.id('host'))),
    ('crm_record_set_grade_by_hand', format($q$select public.crm_record_set_grade_by_hand(%L, 'hosts', 'A', null)::text$q$, pg_temp.id('host'))),
    ('crm_record_park',       format($q$select public.crm_record_park(%L, 'hosts', null, null)::text$q$, pg_temp.id('host'))),
    ('crm_record_unpark',     format($q$select public.crm_record_unpark(%L, 'hosts', null)::text$q$, pg_temp.id('host'))),
    ('crm_record_pipeline_add', format($q$select public.crm_record_pipeline_add(%L, 'creators', 'identified', null)::text$q$, pg_temp.id('host')))
  ) as x(fn, q) loop
    v := pg_temp.person('tao', r.q);
    perform pg_temp.lk('SC12', r.fn || ' refuses without a reason', v, 'ERR:22023:reason_required:%');
  end loop;
  -- [TEST-MOD #4847 M55] a demo outcome's note is optional (Seth's S8 outline): with no note it is no longer refused
  -- for the reason; an unlinked demo is still refused (the M55 suite covers the note and the audit).
  perform pg_temp.lk('SC12', 'crm_demo_set_outcome needs no reason now, and still refuses a demo not linked to a card',
    pg_temp.person('tao', $q$select public.crm_demo_set_outcome(gen_random_uuid(), 'yes', null)::text$q$), 'ERR:P0002:not_found:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_set_grade_by_hand(%L, 'hosts', 'B', 'Owns three venues')::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC12', 'with a reason the grade is set by hand',
    (select grade || '/' || grade_source || '/' || grade_reason from public.crm_record_pipelines where record_id = pg_temp.id('host') and pipeline = 'hosts'), 'B/hand/Owns three venues');
  perform pg_temp.chk('SC12', 'and the history names who and why',
    (select admin_email || '|' || reason from public.admin_audit_log where action = 'crm.grade_by_hand' and target_id = pg_temp.id('host')::text order by created_at desc limit 1),
    'tao.p14847@test.local|Owns three venues');
  perform pg_temp.lk('SC12', 'the card''s history shows it',
    (select body from public.crm_activity where record_id = pg_temp.id('host') and body like 'Grade set by hand%' limit 1), 'Grade set by hand to B. Owns three venues');
end;
$t$;

-- ───────────────────────────── SC13 several ICPs, one main ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_icp_set(%L, 'hosts', array['community_host','event_organizer'], 'event_organizer', 'They run events too')::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC13', 'two ICPs on the card',
    (select string_agg(icp || case when is_main then '*' else '' end, ',' order by icp) from public.crm_record_icps where record_id = pg_temp.id('host') and pipeline = 'hosts'),
    'community_host,event_organizer*');
  perform pg_temp.chk('SC13', 'the card''s ICP is the main one', (select icp from public.crm_records where id = pg_temp.id('host')), 'event_organizer');
  v := pg_temp.person('tao', format($q$select public.crm_record_icp_set(%L, 'hosts', array['community_host','event_organizer'], null, 'no main')::text$q$, pg_temp.id('host')));
  perform pg_temp.lk('SC13', 'a list with no main is refused', v, 'ERR:22023:main_required:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_icp_set(%L, 'hosts', array['community_host','event_organizer'], 'community_host', 'Mostly a community')::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC13', 'making another main swaps it', (select string_agg(icp, ',') from public.crm_record_icps where record_id = pg_temp.id('host') and is_main), 'community_host');
  perform pg_temp.chk('SC13', 'the history keeps the old and new main',
    (select (metadata->'before')::text || ' -> ' || (metadata->'after')::text from public.admin_audit_log where action = 'crm.record_icps_set' and reason = 'Mostly a community'),
    '[{"icp": "community_host", "main": false}, {"icp": "event_organizer", "main": true}] -> [{"icp": "community_host", "main": true}, {"icp": "event_organizer", "main": false}]');
  perform pg_temp.lk('SC13', 'two mains is a unique violation',
    pg_temp.raw(format($q$update public.crm_record_icps set is_main = true where record_id = %L and pipeline = 'hosts'$q$, pg_temp.id('host'))), 'ERR:23505:%');
end;
$t$;

-- ───────────────────────────── SC14 several owners, one main ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_owners_set(%L, null, array['tao.p14847@test.local','kemi.p14847@test.local'], 'kemi.p14847@test.local', 'Kemi leads, Tao helps')::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC14', 'two owners, Kemi main',
    (select string_agg(owner_email || case when is_main then '*' else '' end, ',' order by owner_email) from public.crm_record_owners where record_id = pg_temp.id('host')),
    'kemi.p14847@test.local*,tao.p14847@test.local');
  v := pg_temp.person('tao', format($q$select public.crm_record_owners_set(%L, null, array[]::text[], null, 'nobody')::text$q$, pg_temp.id('host')));
  perform pg_temp.lk('SC14', 'removing the last owner is refused', v, 'ERR:22023:last_owner:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_owners_set(%L, null, array['tao.p14847@test.local'], 'kemi.p14847@test.local', 'x')::text$q$, pg_temp.id('host')));
  perform pg_temp.lk('SC14', 'the main must be an owner', v, 'ERR:22023:invalid_main:%');
  -- The legacy writer keeps one main too.
  v := pg_temp.person('tao', format($q$select public.crm_record_set_owners(%L, array['tao.p14847@test.local'])::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC14', 'removing the main promotes the next owner',
    (select string_agg(owner_email || case when is_main then '*' else '' end, ',') from public.crm_record_owners where record_id = pg_temp.id('host')), 'tao.p14847@test.local*');
end;
$t$;

-- ───────────────────────────── SC15 / SC16 two pipelines ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_pipeline_add(%L, 'creators', 'replied', 'She also makes videos')::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC15', 'the host card joins Creators at the chosen stage',
    (select stage || '/' || is_home::text || '/' || joined_reason from public.crm_record_pipelines where record_id = pg_temp.id('host') and pipeline = 'creators'),
    'replied/false/She also makes videos');
  v := pg_temp.person('kemi', format($q$select public.crm_record_pipelines_get(%L)::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC15', 'the chip data: home Hosts at New lead, also Creators at Replied',
    (select string_agg((p->>'pipeline') || ':' || (p->>'stage_label'), ',' order by (p->>'is_home')::boolean desc) from jsonb_array_elements(v::jsonb) p),
    'hosts:New lead,creators:Replied');
  perform pg_temp.chk('SC15', 'the join is in the one history, tagged Creators',
    (select pipeline from public.crm_activity where record_id = pg_temp.id('host') and body like 'Added to Creators%'), 'creators');
  v := pg_temp.person('tao', format($q$select public.crm_record_pipeline_add(%L, 'creators', 'replied', 'again')::text$q$, pg_temp.id('host')));
  perform pg_temp.lk('SC15', 'joining twice is refused', v, 'ERR:22023:already_in_pipeline:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_pipeline_add(%L, 'creators', 'meeting', 'wrong stage')::text$q$, pg_temp.id('host2')));
  perform pg_temp.lk('SC15', 'a stage of the other pipeline is refused', v, 'ERR:%invalid_stage:%');
  perform pg_temp.lk('SC15', 'a non-home row cannot hold another pipeline''s stage',
    pg_temp.raw(format($q$update public.crm_record_pipelines set stage = 'meeting' where record_id = %L and pipeline = 'creators'$q$, pg_temp.id('host'))), 'ERR:23514:invalid_stage:%');

  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'passed', 'Not making videos now', null, 'creators', false)::text$q$, pg_temp.id('host')));
  perform pg_temp.chk('SC16', 'Stopped in Creators', (select stage from public.crm_record_pipelines where record_id = pg_temp.id('host') and pipeline = 'creators'), 'passed');
  perform pg_temp.chk('SC16', 'the card stays active in Hosts',
    (select stage || '/' || coalesce(deleted_at::text, 'live') from public.crm_records where id = pg_temp.id('host')), 'prospect/live');
  perform pg_temp.chk('SC16', 'the move is tagged Creators in the history',
    (select pipeline || ':' || from_stage || '>' || to_stage from public.crm_activity where record_id = pg_temp.id('host') and kind = 'stage_move' order by created_at desc limit 1),
    'creators:replied>passed');
end;
$t$;

-- ───────────────────────────── SC18 / SC19 proof on moves ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.id('host2')));
  perform pg_temp.chk('SC18', 'a person: New lead to Reaching out with no touch is refused', v,
    'ERR:22023:proof_required: Reaching out now needs a first touch. Log it first.');
  v := pg_temp.agent('tao', format($q$select public.crm_record_move_stage(%L, 'contacted', null, 'prospect')::text$q$, pg_temp.id('host2')));
  perform pg_temp.chk('SC18', 'the connector''s move_stage gets the same refusal', v,
    'ERR:22023:proof_required: Reaching out now needs a first touch. Log it first.');
  perform pg_temp.chk('SC18', 'a direct write gets it too',
    pg_temp.raw(format($q$update public.crm_records set stage = 'contacted' where id = %L$q$, pg_temp.id('host2'))),
    'ERR:22023:proof_required: Reaching out now needs a first touch. Log it first.');
  v := pg_temp.person('tao', format($q$select public.crm_record_log(%L, '{"kind":"touch","channel":"whatsapp","direction":"outbound","body":"Hi from Mingla"}'::jsonb, %L)::text$q$,
         pg_temp.id('host2'), pg_temp.rk()));
  perform pg_temp.lk('SC18', 'a first touch is logged', v, '{%');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.id('host2')));
  perform pg_temp.chk('SC18', 'then the move is allowed', (v::jsonb)->'record'->>'stage', 'contacted');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'prospect')::text$q$, pg_temp.id('host2')));
  perform pg_temp.chk('SC18', 'a move down needs no proof', (v::jsonb)->'record'->>'stage', 'prospect');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'replied')::text$q$, pg_temp.id('host2')));
  perform pg_temp.lk('SC18', 'no move into a legacy stage', v, 'ERR:22023:legacy_stage: Replied is kept only for cards that were already there.%');
  perform pg_temp.lk('SC18', 'a card already there keeps it, and can leave it',
    pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.id('old'))), '{%');
  perform pg_temp.lk('SC18', 'the home row''s stage cannot be written directly',
    pg_temp.raw(format($q$update public.crm_record_pipelines set stage = 'contacted' where record_id = %L and is_home$q$, pg_temp.id('host2'))), 'ERR:22023:home_stage_owned:%');
  perform pg_temp.chk('SC18', 'the home row follows every card move',
    (select stage from public.crm_record_pipelines where record_id = pg_temp.id('old') and is_home), 'contacted');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'lost', 'Closed the venue')::text$q$, pg_temp.id('host2')));
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'demo_held')::text$q$, pg_temp.id('host2')));
  perform pg_temp.lk('SC18', 'out of Lost every stage needs its proof', v, 'ERR:22023:proof_required: Demo held needs a linked demo that has taken place.%');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'setup')::text$q$, pg_temp.id('host2')));
  perform pg_temp.lk('SC18', 'Setting up needs a demo with the outcome Yes', v, 'ERR:22023:proof_required: Setting up needs a demo with the outcome Yes.%');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.id('host2')));
  perform pg_temp.chk('SC18', 'back from Lost to Reaching out with the touch on file', (v::jsonb)->'record'->>'stage', 'contacted');

  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'meeting')::text$q$, pg_temp.id('host2')));
  perform pg_temp.lk('SC19', 'the demo rule still refuses Demo booked without a linked demo', v, 'ERR:22023:demo_required:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'booked')::text$q$, pg_temp.id('cre')));
  perform pg_temp.lk('SC19', 'the creator agreement rule still applies', v, 'ERR:22023:agreement_required:%');
end;
$t$;

-- ───────────────────────────── SC20 / SC17 call outcomes ─────────────────────────────
create function pg_temp.call(p_k text, p_outcome text) returns void
language sql as $fn$
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at, call_outcome)
  values (pg_temp.id(p_k), 'touch', 'tao.p14847@test.local', 'call', 'phone', 'outbound', now(), p_outcome)
$fn$;
do $t$
declare v text; v_next1 date := public.crm_4571_working_days_after(public.ops_today(NULL), 1);
        v_next2 date := public.crm_4571_working_days_after(public.ops_today(NULL), 2);
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_log(%L, '{"kind":"touch","channel":"phone","direction":"outbound","body":"Rang","outcome":"no_answer","duration_seconds":0}'::jsonb, %L)::text$q$,
         pg_temp.id('host2'), pg_temp.rk()));
  -- [TEST-MOD #4847 M42] the next round is the Call schedule's gap (2 working days), not the next working day.
  perform pg_temp.chk('SC20', 'No answer through the log: tries 1, the next round after the schedule''s gap',
    (select x.call_tries::text || '/' || c.due_on::text || '/' || c.next_action from public.crm_record_pipelines x join public.crm_records c on c.id = x.record_id
      where x.record_id = pg_temp.id('host2') and x.is_home),
    '1/' || v_next2::text || '/No answer 1 of 6: call again');
  perform pg_temp.call('host2', 'no_answer'); perform pg_temp.call('host2', 'no_answer');
  perform pg_temp.chk('SC20', 'the third No answer adds a WhatsApp step',
    (select next_action from public.crm_records where id = pg_temp.id('host2')), 'No answer 3 of 6: send a WhatsApp, then call again');
  perform pg_temp.call('host2', 'no_answer'); perform pg_temp.call('host2', 'no_answer'); perform pg_temp.call('host2', 'no_answer');
  -- [TEST-MOD #4847 M42] Seth's decision A: parked 60 days, then one more round.
  perform pg_temp.chk('SC20', 'the sixth parks the card (60 days, round 1)',
    (select (parked_until - public.ops_today(NULL))::text || '/' || park_rounds::text || '/' || parked_reason from public.crm_record_pipelines where record_id = pg_temp.id('host2') and is_home),
    '60/1/No answer 6 times. One more round when the card comes back.');

  perform pg_temp.call('old', 'call_back');
  perform pg_temp.chk('SC20', 'Call back: due the next working day',
    (select due_on::text || '/' || next_action from public.crm_records where id = pg_temp.id('old')), v_next1::text || '/Call them back when they asked');

  -- SC17 on a card in both pipelines.
  perform pg_temp.call('host', 'spoke_follow_up');
  perform pg_temp.chk('SC20', 'Spoke, follow up: due in 2 working days with a WhatsApp recap',
    (select due_on::text || '/' || next_action from public.crm_records where id = pg_temp.id('host')), v_next2::text || '/Send a WhatsApp recap of the call, then follow up');
  perform pg_temp.chk('SC17', 'sequences pause for 7 days in both pipelines',
    (select string_agg(pipeline || ':' || (sequences_paused_until between now() + interval '6 days 23 hours' and now() + interval '7 days 1 minute')::text, ',' order by pipeline)
       from public.crm_record_pipelines where record_id = pg_temp.id('host')), 'creators:true,hosts:true');

  perform pg_temp.call('old', 'wrong_number');
  perform pg_temp.chk('SC20', 'Wrong number with no other number: find another',
    (select next_action from public.crm_records where id = pg_temp.id('old')), 'Wrong number: find another number, or mark Lost');
  perform pg_temp.call('old', 'not_interested');
  perform pg_temp.chk('SC20', 'Not interested: Lost or Park',
    (select next_action from public.crm_records where id = pg_temp.id('old')), 'Not interested: mark Lost or park them');
  perform pg_temp.call('old', 'demo_booked');
  perform pg_temp.chk('SC20', 'Demo booked with no linked demo: the stage stays, and the step says link it',
    (select stage || '/' || next_action from public.crm_records where id = pg_temp.id('old')), 'contacted/Demo booked on the call: link the booking to the card');
end;
$t$;

-- ───────────────────────────── SC21 park and return ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_park(%L, 'hosts', null, 'Opening in March')::text$q$, pg_temp.id('old')));
  perform pg_temp.chk('SC21', 'park defaults to 90 days', ((v::jsonb)->>'parked_until')::date - public.ops_today(NULL) || '', '90');
  v := pg_temp.person('tao', format($q$select public.crm_record_park(%L, 'hosts', null, 'again')::text$q$, pg_temp.id('old')));
  perform pg_temp.lk('SC21', 'a parked card cannot be parked again', v, 'ERR:22023:already_parked:%');
  perform public.crm_4847_home_sync(false);
  update public.crm_record_pipelines set parked_until = public.ops_today(NULL) where record_id = pg_temp.id('old') and is_home;
  perform pg_temp.chk('SC21', 'the daily return brings it back', public.crm_4847_park_returns()::text, '1');
  -- #4847 P2 (M10): the return is a Next up item (crm_alerts park_return), no longer next_action/due_on.
  perform pg_temp.chk('SC21', 'to its owner''s list, unparked',
    (select coalesce(x.parked_until::text, 'none') || '/' || a.title || '/' || (a.due_by <= now())::text
       from public.crm_record_pipelines x join public.crm_alerts a on a.record_id = x.record_id and a.pipeline = x.pipeline and a.kind = 'park_return'
      where x.record_id = pg_temp.id('old') and x.is_home and a.cleared_at is null),
    'none/Back from park: get back in touch/true');
  -- Third round: the question.
  update public.crm_record_pipelines set park_rounds = 2 where record_id = pg_temp.id('old') and is_home;
  v := pg_temp.person('tao', format($q$select public.crm_record_park(%L, 'hosts', %L, 'Still closed')::text$q$, pg_temp.id('old'), public.ops_today(NULL) + 5));
  update public.crm_record_pipelines set parked_until = public.ops_today(NULL) where record_id = pg_temp.id('old') and is_home;
  perform public.crm_4847_park_returns();
  perform pg_temp.chk('SC21', 'from the third return it asks Park again or Lost',
    (select a.title from public.crm_alerts a where a.record_id = pg_temp.id('old') and a.kind = 'park_return' and a.cleared_at is null
      order by a.created_at desc limit 1), 'Back from park again: park again or mark Lost');
end;
$t$;

-- ───────────────────────────── SC22 move without automations ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'prospect', null, null, null, true)::text$q$, pg_temp.id('old')));
  perform pg_temp.chk('SC22', 'the answer says automations were skipped', (v::jsonb)->>'automations', 'skipped');
  perform pg_temp.chk('SC22', 'and the history logs it',
    (select metadata->>'automations' from public.admin_audit_log where action = 'crm.stage_move' and target_id = pg_temp.id('old')::text order by created_at desc limit 1), 'skipped');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
declare v_t text;
begin
  foreach v_t in array array['public.crm_icps','public.crm_icp_events','public.crm_record_icps','public.crm_stages','public.crm_stage_versions','public.crm_record_pipelines'] loop
    perform pg_temp.chk('GRANTS', v_t || ' has no client access and no policy',
      (has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon', v_t, 'SELECT')
       or exists (select 1 from pg_policies p where p.schemaname || '.' || p.tablename = v_t))::text, 'false');
  end loop;
  perform pg_temp.chk('GRANTS', 'internal helpers are the server''s only',
    (has_function_privilege('authenticated', 'public.crm_4847_park_returns()', 'execute')
     or has_function_privilege('authenticated', 'public.crm_stage_proof_missing(uuid,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_icp_add(text,text,text,text,text,boolean)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 90 then raise exception 'ISSUE-4847 P1 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P1 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P1 PASS: % checks', v_n;
end;
$t$;

rollback;
