-- Issue #4847 M42 (call schedule, escalation, email replies, conversion) -- implementor suite for
-- 20290115214847_issue_4847_m42_call_schedule_escalation.sql on the replayed PG17 schema (M41 first).
-- Everything is rolled back. Fake people (example.test), the demo brands' names only.
--
-- MINGLA-INVARIANT: I-CALL-SCHEDULE-NEVER-SENDS-TO-LOST | issue #4847 | the end of the call schedule parks the card and gives one more round; nothing in the schedule moves a card to Lost.
-- MINGLA-INVARIANT: I-ESCALATION-ONE-MESSAGE-PER-PERSON-PER-DAY | issue #4847 | crm_engine_escalate writes at most one message per (lead, person, local day).
--
--   PARK     the last no-answer of the schedule parks the card for park_days (60), never Lost; back from park
--            it is "Call round 1 of 1"; after that round the owner decides; the rounds come from the settings.
--   NIGHTLY  the nightly sweep (apply) parks a card whose rounds are done instead of Lost, and dates the
--            undated rounds within each person's daily calls (working days only).
--   SETTINGS only the owner, an admin or the lead may change it; turning it off needs a reason (kept, with who
--            and when); on/off drives the nightly sweep's mode; out-of-range values are refused.
--   DAYS     working days: due Friday -> told Monday 09:00; nobody's task -> told 09:00 the same working day.
--   ESCALATE one grouped message per person (and one for nobody's tasks) to the lead through team_mentions
--            ('work_due') and the admin.team_mention outbox; rows are marked Lead told; a second run that day
--            sends nothing; nothing on a weekend, before 09:00, with tasks off or without a lead.
--   EMAIL    an inbound email on a host card raises "They replied by email" (once per stretch) and tells the
--            owner; it becomes the card's next action.
--   CONVERT  cards per stage, overdue per stage, median days to the next stage and the share that moves on.
--   RUNNER   the 5-minute runner's next_actions and escalate steps, off until the runner is on; runs kept.
--
-- FAILS-ON-REVERT: without M42 the sixth no-answer parks for 90 days (PARK fails) and crm_engine_escalate
-- does not exist.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474200-0000-4000-c000-000000000001', 'seth.m42@example.test'),
  ('bayo', '48474200-0000-4000-c000-000000000002', 'bayo.m42@example.test'),
  ('chidi', '48474200-0000-4000-c000-000000000003', 'chidi.m42@example.test'),
  ('kemi', '48474200-0000-4000-c000-000000000004', 'kemi.m42@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at)
  select email, case when who = 'seth' then 'owner' else 'admin' end, 'active', now() from tx_people where who <> 'kemi';
-- Kemi is on the team (growth), not an admin.
insert into public.admin_team_members (email, role, status, accepted_at) values ('kemi.m42@example.test', 'growth', 'active', now());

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
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.anon(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role anon;
    perform set_config('request.jwt.claims', '', true);
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want, format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false), format('got %s, want like %s', coalesce(left(p_got, 600), '<null>'), p_pattern));
$fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.card(p_k text, p_name text, p_stage text, p_owner text, p_due date default null) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into tx_ids (k, id) values (p_k, v_id);
  insert into public.crm_records (id, pipeline, name, stage, due_on, created_by, updated_by, created_at)
  values (v_id, 'hosts', p_name, p_stage, p_due, 'seth.m42@example.test', 'seth.m42@example.test', now() - interval '10 days');
  update public.crm_record_pipelines set grade = 'B', grade_source = 'score' where record_id = v_id and pipeline = 'hosts';
  if p_owner is not null then
    insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline, is_main)
    values (v_id, (select email from tx_people where who = p_owner), 'seth.m42@example.test', 'hosts', true);
  end if;
  return v_id;
end;
$fn$;
create function pg_temp.no_answer(p_k text) returns void language sql as $fn$
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (pg_temp.id(p_k), 'touch', 'bayo.m42@example.test', 'phone', 'outbound', 'no_answer', clock_timestamp(), 'hosts')
$fn$;
create function pg_temp.act(p_k text) returns jsonb language sql as $fn$
  select to_jsonb(n) from public.crm_next_actions n where n.record_id = pg_temp.id(p_k)
$fn$;
create function pg_temp.lagos(p text) returns timestamptz language sql as $fn$ select (p::timestamp) at time zone 'Africa/Lagos' $fn$;

update public.ops_settings set value = value || jsonb_build_object('on', false, 'tasks_on', true, 'rounds', 6, 'park_days', 60, 'gap_days', 2, 'daily_calls', 1,
  'lead', 'seth.m42@example.test') where key = 'call_schedule';
-- The team is the nightly sweep's list.
insert into public.ops_settings (key, value, updated_by) values ('cadence_sweep', jsonb_build_object('mode', 'off', 'team', jsonb_build_array('bayo.m42@example.test', 'chidi.m42@example.test')), 'system')
on conflict (key) do update set value = public.ops_settings.value || excluded.value;

-- ───────────────────────────── PARK ─────────────────────────────
do $t$
declare i integer;
begin
  perform pg_temp.card('six', 'M42 Harmattan Six', 'contacted', 'bayo', current_date);
  for i in 1..5 loop perform pg_temp.no_answer('six'); end loop;
  perform pg_temp.chk('PARK', 'five no-answers: still on the schedule, round 6 of 6', pg_temp.act('six')->>'title', 'Call round 6 of 6');
  perform pg_temp.no_answer('six');
  perform pg_temp.chk('PARK', 'the sixth parks the card for 60 days', (select (parked_until - public.ops_today(null))::text || '|' || park_rounds::text from public.crm_record_pipelines
     where record_id = pg_temp.id('six') and pipeline = 'hosts'), '60|1');
  perform pg_temp.chk('PARK', 'never Lost', (select stage from public.crm_records where id = pg_temp.id('six')), 'contacted');
  -- [TEST-MOD #4847 M55] six calls with no answer are six touches with no reply: "mark Lost?" is the next action, shown even
  -- while parked (Seth's S8 rule; Lost only when a person confirms). With it snoozed, the schedule's own actions are as before.
  perform pg_temp.chk('PARK', 'six touches with no reply: mark Lost? shows, even while parked',
    (pg_temp.act('six')->>'action') || '|' || (pg_temp.act('six')->'meta'->>'parked'), 'suggest_lost|true');
  update public.crm_record_pipelines set lost_suggest_from = 50 where record_id = pg_temp.id('six') and pipeline = 'hosts';
  perform public.crm_next_action_sync(pg_temp.id('six'));
  perform pg_temp.chk('PARK', 'parked: no action, it comes back with one more round', (pg_temp.act('six')->>'action') || '|' || (pg_temp.act('six')->'meta'->>'one_more_round'), 'parked|true');
  update public.crm_record_pipelines set parked_until = public.ops_today(null) - 1 where record_id = pg_temp.id('six') and pipeline = 'hosts';
  perform public.crm_4847_park_returns();
  perform pg_temp.chk('PARK', 'back from park: Call round 1 of 1', pg_temp.act('six')->>'title', 'Call round 1 of 1 · back from park');
  perform pg_temp.no_answer('six');
  perform pg_temp.chk('PARK', 'after the one more round it is not parked again by itself', (select (parked_until is null)::text from public.crm_record_pipelines
     where record_id = pg_temp.id('six') and pipeline = 'hosts'), 'true');
  perform pg_temp.chk('PARK', 'the owner decides: park again or mark Lost', (pg_temp.act('six')->>'action') || '|' || (pg_temp.act('six')->>'title'), 'decide|Schedule finished: park again or mark Lost');
  perform pg_temp.chk('PARK', 'still not Lost', (select stage from public.crm_records where id = pg_temp.id('six')), 'contacted');
  -- The rounds come from the settings.
  perform pg_temp.chk('PARK', 'the owner sets 3 rounds', pg_temp.as_('seth', 'select (public.crm_call_schedule_set(''{"rounds":3}''::jsonb, null)->''config''->>''rounds'')'), '3');
  perform pg_temp.card('three', 'M42 Lantern Three', 'contacted', 'chidi', current_date);
  perform pg_temp.chk('PARK', 'round 1 of 3', pg_temp.act('three')->>'title', 'Call round 1 of 3');
  for i in 1..3 loop perform pg_temp.no_answer('three'); end loop;
  perform pg_temp.chk('PARK', 'the third no-answer parks it', (select (parked_until is not null)::text from public.crm_record_pipelines where record_id = pg_temp.id('three') and pipeline = 'hosts'), 'true');
  perform pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"rounds":6}''::jsonb, null)::text');
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── NIGHTLY ─────────────────────────────
do $t$
declare i integer; j jsonb;
begin
  perform pg_temp.card('done6', 'M42 Harmattan Rounds done', 'contacted', 'bayo', current_date - 1);
  for i in 1..6 loop
    insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
    values (pg_temp.id('done6'), 'touch', 'bayo.m42@example.test', 'email', 'outbound', now() - make_interval(days => 7 - i), 'hosts');
  end loop;
  perform pg_temp.card('undated1', 'M42 Lantern Undated one', 'prospect', 'chidi');
  perform pg_temp.card('undated2', 'M42 Lantern Undated two', 'prospect', 'chidi');
  j := public.crm_cadence_sweep(true, 'manual');
  perform pg_temp.chk('NIGHTLY', 'a dry run plans the park and moves nothing', (j->'counts'->>'parked') || '|' || (select stage from public.crm_records where id = pg_temp.id('done6')), '1|contacted');
  perform pg_temp.chk('NIGHTLY', 'and dates nothing', (select coalesce(due_on::text, 'none') from public.crm_records where id = pg_temp.id('undated1')), 'none');
  j := public.crm_cadence_sweep(false, 'manual');
  perform pg_temp.chk('NIGHTLY', 'the sweep parks the card whose rounds are done, not Lost', (select c.stage || '|' || (x.parked_until is not null)::text
     from public.crm_records c join public.crm_record_pipelines x on x.record_id = c.id and x.pipeline = 'hosts' where c.id = pg_temp.id('done6')), 'contacted|true');
  perform pg_temp.chk('NIGHTLY', 'the action row says parked', (select action || '|' || status from public.crm_cadence_sweep_actions where record_id = pg_temp.id('done6') and run_id = (j->>'run_id')::uuid), 'parked|applied');
  perform pg_temp.chk('NIGHTLY', 'no card went to Lost', (select count(*)::text from public.crm_cadence_sweep_actions where action = 'lost' and run_id = (j->>'run_id')::uuid), '0');
  perform pg_temp.chk('NIGHTLY', 'undated rounds get the next working days, one call a day each', (select string_agg(due_on::text, ',' order by due_on) from public.crm_records
     where id in (pg_temp.id('undated1'), pg_temp.id('undated2'))),
    public.crm_4571_working_days_after((clock_timestamp() at time zone 'Africa/Lagos')::date, 1)::text || ',' || public.crm_4571_working_days_after((clock_timestamp() at time zone 'Africa/Lagos')::date, 2)::text);
  perform pg_temp.chk('NIGHTLY', 'dates are working days', (select bool_and(extract(isodow from due_on) < 6)::text from public.crm_records where id in (pg_temp.id('undated1'), pg_temp.id('undated2'))), 'true');
end;
$t$;

-- ───────────────────────────── SETTINGS ─────────────────────────────
do $t$
declare j jsonb;
begin
  perform pg_temp.lk('SETTINGS', 'someone not owner, admin or lead cannot change it',
    pg_temp.as_('kemi', 'select public.crm_call_schedule_set(''{"rounds":4}''::jsonb, null)::text'), 'ERR:%');
  j := pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"on":true}''::jsonb, null)::text')::jsonb;
  perform pg_temp.chk('SETTINGS', 'turning on runs the nightly sweep for real', (select value->>'mode' from public.ops_settings where key = 'cadence_sweep'), 'apply');
  perform pg_temp.lk('SETTINGS', 'turning off without a reason is refused',
    pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"on":false}''::jsonb, null)::text'), 'ERR:22023:reason_required:%');
  j := pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"on":false}''::jsonb, ''holiday week'')::text')::jsonb;
  perform pg_temp.chk('SETTINGS', 'off keeps why, who and when', (j->'config'->>'off_reason') || '|' || (j->'config'->>'off_by') || '|' || ((j->'config'->>'off_at') is not null)::text,
    'holiday week|seth.m42@example.test|true');
  perform pg_temp.chk('SETTINGS', 'and stops the nightly sweep', (select value->>'mode' from public.ops_settings where key = 'cadence_sweep'), 'off');
  perform pg_temp.lk('SETTINGS', '11 rounds is refused', pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"rounds":11}''::jsonb, null)::text'), 'ERR:22023:invalid_setting:%');
  perform pg_temp.lk('SETTINGS', 'park 200 days is refused', pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"park_days":200}''::jsonb, null)::text'), 'ERR:22023:invalid_setting:%');
  perform pg_temp.lk('SETTINGS', 'an unknown setting is refused', pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"lost_after":3}''::jsonb, null)::text'), 'ERR:22023:invalid_setting:%');
  perform pg_temp.lk('SETTINGS', 'a lead off the team is refused', pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"lead":"stranger@example.test"}''::jsonb, null)::text'), 'ERR:22023:invalid_setting:%');
  perform pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"lead":"kemi.m42@example.test"}''::jsonb, null)::text');
  perform pg_temp.chk('SETTINGS', 'the lead may change it', pg_temp.as_('kemi', 'select (public.crm_call_schedule_set(''{"daily_calls":2}''::jsonb, null)->''config''->>''daily_calls'')'), '2');
  j := pg_temp.as_('kemi', 'select public.crm_call_schedule_get()::text')::jsonb;
  perform pg_temp.chk('SETTINGS', 'the read has the lead, the team, the last runs and tomorrow', (j->'config'->>'lead_name') || '|' || jsonb_array_length(j->'team')::text || '|' || (j ? 'nightly')::text || '|' || (j->'tomorrow' ? 'people')::text,
    'Kemi|2|true|true');
  perform pg_temp.lk('SETTINGS', 'anon cannot read it', pg_temp.anon('select public.crm_call_schedule_get()::text'), 'ERR:%');
  perform pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"lead":"seth.m42@example.test","daily_calls":1}''::jsonb, null)::text');
end;
$t$;

-- ───────────────────────────── DAYS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('DAYS', 'due Friday: told Monday 09:00', public.crm_engine_tell_at(pg_temp.lagos('2027-01-01 15:00'), 'Africa/Lagos', true)::text, pg_temp.lagos('2027-01-04 09:00')::text);
  perform pg_temp.chk('DAYS', 'due Wednesday: told Thursday 09:00', public.crm_engine_tell_at(pg_temp.lagos('2026-12-30 11:00'), 'Africa/Lagos', true)::text, pg_temp.lagos('2026-12-31 09:00')::text);
  perform pg_temp.chk('DAYS', 'nobody''s task due Wednesday: told Wednesday 09:00', public.crm_engine_tell_at(pg_temp.lagos('2026-12-30 11:00'), 'Africa/Lagos', false)::text, pg_temp.lagos('2026-12-30 09:00')::text);
  perform pg_temp.chk('DAYS', 'nobody''s task due Saturday: told Monday 09:00', public.crm_engine_tell_at(pg_temp.lagos('2027-01-02 11:00'), 'Africa/Lagos', false)::text, pg_temp.lagos('2027-01-04 09:00')::text);
  perform pg_temp.chk('DAYS', 'in the card''s own zone (New York)', public.crm_engine_tell_at(('2027-01-01 15:00'::timestamp at time zone 'America/New_York'), 'America/New_York', true)::text,
    ('2027-01-04 09:00'::timestamp at time zone 'America/New_York')::text);
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── ESCALATE ─────────────────────────────
do $t$
declare j jsonb; v_lead uuid := (select id from tx_people where who = 'seth');
begin
  perform pg_temp.card('b1', 'M42 Harmattan Late one', 'contacted', 'bayo', current_date);
  perform pg_temp.card('b2', 'M42 Lantern Late two', 'replied', 'bayo');
  perform pg_temp.card('c1', 'M42 Harmattan Chidi late', 'contacted', 'chidi', current_date);
  perform pg_temp.card('nob', 'M42 Lantern Nobody', 'contacted', null);
  update public.crm_record_pipelines set grade = 'B', grade_source = 'score' where record_id = pg_temp.id('nob');
  perform public.crm_next_action_sync(pg_temp.id('nob'));
  -- Everything else is due later; four tasks are late by Monday 4 Jan 2027, 10:00 Lagos.
  update public.crm_next_actions set due_at = pg_temp.lagos('2027-02-01 10:00'), lead_told_at = null;
  update public.crm_next_actions set due_at = pg_temp.lagos('2026-12-31 12:00') where record_id in (pg_temp.id('b1'), pg_temp.id('b2'));
  update public.crm_next_actions set due_at = pg_temp.lagos('2027-01-01 12:00') where record_id = pg_temp.id('c1');
  update public.crm_next_actions set due_at = pg_temp.lagos('2027-01-04 08:00') where record_id = pg_temp.id('nob');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-02 10:00'));
  perform pg_temp.chk('ESCALATE', 'nothing on a Saturday', j->>'messages', '0');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-04 08:30'));
  perform pg_temp.chk('ESCALATE', 'nothing before 09:00', j->>'messages', '0');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-04 10:00'));
  perform pg_temp.chk('ESCALATE', 'one message per person, and one for nobody''s tasks', (j->>'messages') || '|' || (j->>'tasks'), '3|4');
  perform pg_temp.lk('ESCALATE', 'Bayo''s is grouped', (select body from public.crm_engine_escalations where person = 'bayo.m42@example.test'), '2 of Bayo''s actions are a working day late: %');
  perform pg_temp.lk('ESCALATE', 'nobody''s says so', (select body from public.crm_engine_escalations where person = ''), '1 task nobody owns: %');
  perform pg_temp.chk('ESCALATE', 'the lead gets them in Messages (team_mentions, Mingla)', (select count(*)::text from public.team_mentions where target_user_id = v_lead and source_kind = 'work_due' and event_kind = 'alert'), '3');
  perform pg_temp.chk('ESCALATE', 'and as a push through the outbox', (select count(*)::text from public.notification_outbox where user_id = v_lead and category_key = 'admin.team_mention' and payload->>'source_kind' = 'work_due'), '3');
  perform pg_temp.chk('ESCALATE', 'the rows say Lead told', (select count(*)::text from public.crm_next_actions where lead_told_to = 'seth.m42@example.test'), '4');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-04 11:00'));
  perform pg_temp.chk('ESCALATE', 'a second run that morning sends nothing', j->>'messages', '0');
  update public.crm_next_actions set due_at = pg_temp.lagos('2027-01-01 13:00'), lead_told_at = null, lead_told_to = null where record_id = pg_temp.id('b1');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-04 12:00'));
  perform pg_temp.chk('ESCALATE', 'one message per person per day: a later one waits for tomorrow', j->>'messages', '0');
  j := public.crm_engine_escalate(pg_temp.lagos('2027-01-05 09:05'));
  perform pg_temp.chk('ESCALATE', 'and goes the next morning', j->>'messages', '1');
  update public.ops_settings set value = value || '{"tasks_on": false}'::jsonb where key = 'call_schedule';
  perform pg_temp.chk('ESCALATE', 'tasks off: nothing', public.crm_engine_escalate(pg_temp.lagos('2027-01-06 10:00'))->>'skipped', 'tasks_off');
  update public.ops_settings set value = value || '{"tasks_on": true, "lead": null}'::jsonb where key = 'call_schedule';
  perform pg_temp.chk('ESCALATE', 'no lead: nothing', public.crm_engine_escalate(pg_temp.lagos('2027-01-06 10:00'))->>'skipped', 'no_lead');
  update public.ops_settings set value = value || '{"lead": "seth.m42@example.test"}'::jsonb where key = 'call_schedule';
end;
$t$;

-- ───────────────────────────── EMAIL ─────────────────────────────
do $t$
begin
  perform pg_temp.card('mail', 'M42 Lantern Mail', 'contacted', 'bayo', current_date + 3);
  insert into public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, subject, sent_at, stage_at, logged_by)
  values ('m42-in-1', pg_temp.id('mail'), 'host@m42.example.test', 'inbound', 'bayo.m42@example.test', 'host@m42.example.test', 'Re: Lantern Room', now(), 'contacted', 'system');
  perform pg_temp.chk('EMAIL', 'an email reply raises They replied', (select title from public.crm_alerts where record_id = pg_temp.id('mail') and kind = 'follow_up' and cleared_at is null),
    'They replied by email: M42 Lantern Mail');
  perform pg_temp.chk('EMAIL', 'it is the card''s next action', (pg_temp.act('mail')->>'action') || '|' || (pg_temp.act('mail')->>'verb'), 'alert|reply');
  perform pg_temp.chk('EMAIL', 'the owner is told', (select count(*)::text from public.team_mentions where source_kind = 'crm_record' and event_kind = 'alert'
     and target_user_id = (select id from tx_people where who = 'bayo')), '1');
  insert into public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, subject, sent_at, stage_at, logged_by)
  values ('m42-in-2', pg_temp.id('mail'), 'host@m42.example.test', 'inbound', 'bayo.m42@example.test', 'host@m42.example.test', 'Re: Lantern Room again', now(), 'contacted', 'system');
  perform pg_temp.chk('EMAIL', 'a second email in the same stretch raises nothing new', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('mail') and kind = 'follow_up'), '1');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('mail'), 'touch', 'bayo.m42@example.test', 'email', 'outbound', clock_timestamp(), 'hosts');
  perform pg_temp.chk('EMAIL', 'answering clears it and the round is back', pg_temp.act('mail')->>'action', 'call_round');
end;
$t$;

-- ───────────────────────────── CONVERT ─────────────────────────────
do $t$
declare j jsonb; s jsonb;
begin
  perform pg_temp.card('cv1', 'M42 Harmattan Convert one', 'demo_held', 'bayo');
  perform pg_temp.card('cv2', 'M42 Lantern Convert two', 'contacted', 'bayo');
  insert into public.crm_activity (record_id, kind, via, body, from_stage, to_stage, occurred_at, pipeline) values
    (pg_temp.id('cv1'), 'stage_move', 'system', 'test', 'prospect', 'contacted', now() - interval '20 days', 'hosts'),
    (pg_temp.id('cv1'), 'stage_move', 'system', 'test', 'contacted', 'meeting', now() - interval '16 days', 'hosts'),
    (pg_temp.id('cv2'), 'stage_move', 'system', 'test', 'prospect', 'contacted', now() - interval '14 days', 'hosts');
  j := pg_temp.as_('bayo', 'select public.crm_conversion(0)::text')::jsonb;
  select x into s from jsonb_array_elements(j->'stages') x where x->>'stage' = 'contacted';
  perform pg_temp.chk('CONVERT', 'Reaching out: entered twice, moved once', (s->>'entered') || '|' || (s->>'moved') || '|' || (s->>'moves_on'), '2|1|50');
  perform pg_temp.chk('CONVERT', 'median days to the next stage', s->>'median_days', '4.0');
  perform pg_temp.chk('CONVERT', 'cards in the stage now', ((s->>'cards')::integer >= 1)::text, 'true');
  perform pg_temp.chk('CONVERT', 'the stuck stage is named', ((j->>'stuck') is not null)::text, 'true');
  j := pg_temp.as_('bayo', 'select public.crm_conversion(7)::text')::jsonb;
  select x into s from jsonb_array_elements(j->'stages') x where x->>'stage' = 'contacted';
  perform pg_temp.chk('CONVERT', 'a 7-day window leaves the older moves out', s->>'entered', '0');
  perform pg_temp.lk('CONVERT', 'anon is refused', pg_temp.anon('select public.crm_conversion(30)::text'), 'ERR:%');
end;
$t$;

-- ───────────────────────────── RUNNER ─────────────────────────────
do $t$
declare j jsonb;
begin
  update public.ops_settings set value = '{"on": false}'::jsonb where key = 'outreach_runner';
  perform pg_temp.chk('RUNNER', 'off: the sweep step skips', public.outreach_runner_step('next_actions')->>'skipped', 'off');
  update public.ops_settings set value = '{"on": true}'::jsonb where key = 'outreach_runner';
  j := public.outreach_runner_step('next_actions');
  perform pg_temp.chk('RUNNER', 'on: every open host card is re-worked', ((j->>'done')::integer >= 10)::text, 'true');
  perform pg_temp.chk('RUNNER', 'the run is kept (Last run)', (select count(*)::text from public.crm_engine_runs where kind = 'sweep'), '1');
  j := public.outreach_runner_step('escalate');
  perform pg_temp.chk('RUNNER', 'the escalate step runs', (j ? 'done')::text, 'true');
  begin
    perform public.outreach_runner_step('nope');
    perform pg_temp.chk('RUNNER', 'an unknown step is refused', 'ran', 'refused');
  exception when others then
    perform pg_temp.lk('RUNNER', 'an unknown step is refused', sqlerrm, 'invalid_step:%');
  end;
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── report ─────────────────────────────
do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 55 then raise exception '#4847 M42 call schedule implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M42 call schedule implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M42 call schedule implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
