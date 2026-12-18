-- Issue #4847 P3 (M6 automations, Spec 7/8 SC-30 to SC-34) -- implementor suite on the
-- fully replayed PG17 schema. Everything is rolled back. Fixtures use the demo brands
-- (Harmattan Club, Lantern Room) and +234 000 numbers only.
--
-- MINGLA-INVARIANT: I-SYSTEM-AUTOMATION-ALWAYS-ON | issue #4847 | automations_system_always_on (with the delete guard) refuses switching off or deleting a booking reminder or demo step.
-- MINGLA-INVARIANT: I-AUTOMATION-ONCE-PER-CARD | issue #4847 | runs_once_per_card: one run per automation, card and pipeline.
-- MINGLA-INVARIANT: I-AUTOMATION-BLANK-NEVER-SENT | issue #4847 | forms_hold_send holds a send with a blank (and the gate holds a card with no email); the owner gets a task.
-- [TEST-MOD #4847 M28] the demo-steps-not-work-cards invariant is retired: the demo tasks are Work cards
-- again, on the board and the host card (demo-task-one-card-two-places, issue_4847_demo_tasks suite).
--
--   SC30  "stage entered: Setting up" starts once per card (moving out and back in does not
--         start it again; a move "without automations" starts nothing); the "What we need"
--         email is due at 10:00 in the card's city on a weekday, from the card's main owner;
--         the step shows sent, opened and clicked counts.
--   SC31  a card with a blank (no email; a blank token found by the sender) is held, not sent;
--         the main owner gets a "Fill the field" task; Sends says why in plain words; after
--         the field is filled a person releases it.
--   SC32  the stored copy of a sent email (rendered_html and subject) is what View email shows;
--         the preview reads the same gate payload (picked card, or the Harmattan Club sample).
--   SC33  booking reminders are listed as System; their words and timing change with a reason
--         as a new version that the reminders then use; switching one off is refused by the
--         RPC and by the database (UPDATE enabled, UPDATE status, DELETE).
--   SC34  (TEST-MOD #4847 M28) a booking makes its "Confirm new demo" Work card on the host card,
--         no demo step alert; the reconfirm comes 2 hours before; the Confirm link in a reminder
--         closes the confirm card; a move and a cancel follow the booking.
--   STOPS a reply stops the card's sequences in both pipelines; a logged call pauses them for
--         7 days (Q28, v21 call 1); a paused send waits, it is not lost; no answer pauses nothing.
--
-- FAILS-ON-REVERT: without M6 the first block fails (public.automations does not exist).
-- Deleting automations_system_always_on fails SC33; deleting runs_once_per_card fails SC30;
-- dropping the Work card insert from booking_lifecycle_start fails SC34 (TEST-MOD #4847 M28).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c300-000000000001', 'seth.p34847@test.local'),
  ('tao',  '48470000-0000-4000-c300-000000000002', 'tao.p34847@test.local'),
  ('kemi', '48470000-0000-4000-c300-000000000003', 'kemi.p34847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.p34847@test.local', 'owner', 'active', now());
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
create function pg_temp.rk() returns text language sql as $fn$ select 'p34847-' || gen_random_uuid()::text $fn$;


-- Cities: Lagos (NG) and New York (US).
insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('48470000-0000-4000-e300-000000000001', 'p34847-lagos', 'Lagos P3', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5),
       ('48470000-0000-4000-e300-000000000002', 'p34847-nyc', 'New York P3', 'United States', 'US', 40.7, -74.0, 40.6, -74.1, 40.8, -73.9);

create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_contact text, p_email text, p_city text, p_owner text) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_strip_nulls(jsonb_build_object('name', p_name, 'icp', case p_pipeline when 'hosts' then 'event_organizer' else 'ambassador' end,
           'contact', p_contact,
           'region_id', case p_city when 'lagos' then '48470000-0000-4000-e300-000000000001' when 'nyc' then '48470000-0000-4000-e300-000000000002' end,
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end,
           'identifiers', case when p_email is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('kind', 'email', 'value', p_email)) end));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p34847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;
-- A booking (fixtures only; the scheduler writes these in production).
create function pg_temp.booking(p_k text, p_name text, p_email text, p_call timestamptz) returns uuid
language sql as $fn$
  with x as (
    insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, social_platform, social_url, call_at, status, scheduler_key)
    values ('p34847:' || p_k, 'host', 'events', p_name, p_email, p_name, 'instagram', 'https://instagram.com/p34847', p_call, 'booked', 'host-demo')
    returning id)
  select pg_temp.keep(p_k, id) from x
$fn$;
-- One sender pass for a run, as forms-automation-sender does it (without the HTTP).
create function pg_temp.tick(p_run uuid) returns jsonb
language plpgsql as $fn$
declare v_s public.form_automation_sends; v_g jsonb; v_out jsonb := '{}'::jsonb;
begin
  update public.form_automation_sends set due_at = now() - interval '1 second' where run_id = p_run and status = 'scheduled';
  for v_s in select * from public.forms_claim_due_sends(50) c where c.run_id = p_run loop
    v_g := public.forms_send_gate(v_s.id);
    if v_g->>'action' = 'send' then
      perform public.forms_finish_send(v_s.id, 'sent', null, null, 'resend-' || v_s.step_id,
        '<html><body>exact copy for ' || (v_g->'card'->>'name') || '</body></html>', 'Let''s get ' || (v_g->'card'->>'name') || ' live');
      v_out := v_out || jsonb_build_object(v_s.step_id, 'sent');
    else
      v_out := v_out || jsonb_build_object(v_s.step_id, (v_g->>'action') || ':' || (v_g->>'reason'));
    end if;
  end loop;
  return v_out;
end;
$fn$;
create function pg_temp.run_of(p_auto uuid, p_k text) returns public.form_automation_runs
language sql as $fn$ select * from public.form_automation_runs where automation_id = p_auto and record_id = pg_temp.id(p_k) $fn$;
create function pg_temp.next_up(p_who text) returns jsonb
language sql as $fn$ select pg_temp.person(p_who, 'select public.work_next_up(NULL, ''mine'')::text')::jsonb $fn$;
create function pg_temp.section_items(p_nu jsonb, p_section text, p_k text) returns jsonb
language sql as $fn$
  select coalesce(jsonb_agg(i), '[]'::jsonb) from jsonb_array_elements(p_nu->'sections') s, jsonb_array_elements(s->'items') i
   where s->>'key' = p_section and (i->>'record_id')::uuid = pg_temp.id(p_k)
$fn$;

-- Cards: Lantern Room (Lagos, Tunde, owner tao), Harmattan Club (New York, owner kemi, no
-- email and no contact name), and a creator card for the reply test.
do $t$
begin
  perform pg_temp.card('lantern', 'hosts', 'Lantern Room P3', 'Tunde Bello', 'tunde@lantern.p34847.test', 'lagos', 'tao.p34847@test.local');
  perform pg_temp.card('harmattan', 'hosts', 'Harmattan Club P3', null, null, 'nyc', 'kemi.p34847@test.local');
  perform pg_temp.card('both', 'hosts', 'Harmattan Rooftop P3', 'Ada Okafor', 'ada@harmattan.p34847.test', 'lagos', 'tao.p34847@test.local');
end;
$t$;

-- ───────────────────────────── M6 shape ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('SHAPE', 'form_automations is renamed automations; the old name is a view over form rows',
    (select relkind::text from pg_class where oid = 'public.automations'::regclass) || ':' || (select relkind::text from pg_class where oid = 'public.form_automations'::regclass), 'r:v');
  perform pg_temp.chk('SHAPE', 'no function reads form_automations any more',
    (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosrc ~ 'form_automations\M'), '0');
  perform pg_temp.chk('SHAPE', 'every form automation kept its form, origin forms, and its status follows enabled',
    (select count(*)::text from public.automations where origin = 'forms' and (form_id is null or status <> case when enabled then 'on' when live_version is null then 'draft' else 'off' end)), '0');
  perform pg_temp.chk('SHAPE', 'every version and run belongs to an automation',
    ((select count(*) from public.form_automation_versions where automation_id is null) + (select count(*) from public.form_automation_runs where automation_id is null))::text, '0');
  perform pg_temp.chk('SHAPE', 'six creator and Locals drafts and the What we need draft, all drafts, none running',
    -- [TEST-MOD #4847 M43] the call schedule's follow-up emails are an eighth draft, checked in their own suite.
    -- [TEST-MOD #4847 M55] "No-show: send a rebook link" is a ninth draft (off, not live), checked in the M55 suite.
    (select count(*)::text from public.automations where origin = 'pipeline' and status = 'draft' and not enabled and trigger->>'kind' not in ('call_round', 'demo_outcome')), '7');
  perform pg_temp.chk('SHAPE', 'the outreach runner still ships off', (select value->>'on' from public.ops_settings where key = 'outreach_runner'), 'false');
end;
$t$;

-- ───────────────────────────── SC30 stage entered: Setting up ─────────────────────────────
do $t$
declare v text; v_auto uuid; v_rev integer; v_b uuid; v_run public.form_automation_runs; v_send public.form_automation_sends; v_g jsonb; v_loc timestamp;
begin
  select id, draft_rev into v_auto, v_rev from public.automations where name = 'What we need' and origin = 'pipeline';
  perform pg_temp.keep('wwn', v_auto);
  perform pg_temp.chk('SC30', 'the What we need draft starts on "stage entered: Setting up" in Hosts',
    (select trigger::text from public.automations where id = v_auto), '{"kind": "stage_entered", "stage": "setup", "pipeline": "hosts"}');
  perform pg_temp.lk('SC30', 'saving a version needs a reason',
    pg_temp.person('tao', format('select public.automation_publish(%L::uuid, %s, NULL)::text', v_auto, v_rev)), 'ERR:22023:reason_required:%');
  perform pg_temp.lk('SC30', 'an agent cannot publish it',
    pg_temp.agent('tao', format('select public.automation_publish(%L::uuid, %s, %L)::text', v_auto, v_rev, 'agent try')), 'ERR:%');
  v := pg_temp.person('tao', format('select public.automation_publish(%L::uuid, %s, %L)::text', v_auto, v_rev, 'Approved words for the test'));
  perform pg_temp.chk('SC30', 'a person saves version 1 with a reason', (v::jsonb)->>'version', '1');
  v := pg_temp.person('tao', format('select public.automation_set_on(%L::uuid, true, %L)::text', v_auto, 'Switch on for the test'));
  perform pg_temp.chk('SC30', 'and switches it on', (v::jsonb)->>'status', 'on');
  update public.ops_settings set value = '{"on": true}' where key = 'outreach_runner';

  -- Lantern Room: a held demo with the outcome Yes, graded A, then moved to Setting up.
  v_b := pg_temp.booking('lantern-demo', 'Tunde Bello', 'tunde@lantern.p34847.test', now() - interval '3 hours');
  v := pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('lantern'), 'picked'));
  if v like 'ERR:%' then raise exception 'demo link: %', v; end if;
  v := pg_temp.person('tao', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', v_b, 'yes', 'They said yes on the call'));
  if v like 'ERR:%' then raise exception 'outcome: %', v; end if;
  v := pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, %L)::text', pg_temp.id('lantern'), 'hosts', 'A', 'Sold out last month'));
  if v like 'ERR:%' then raise exception 'grade: %', v; end if;
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'setup')::text$q$, pg_temp.id('lantern')));
  perform pg_temp.chk('SC30', 'Lantern Room moves to Setting up (its proof holds)', (v::jsonb)->'record'->>'stage', 'setup');
  perform pg_temp.chk('SC30', 'the move is an event in the outbox, waiting for the runner',
    (select count(*)::text from public.outreach_events where record_id = pg_temp.id('lantern') and kind = 'stage_entered' and detail->>'stage' = 'setup' and processed_at is null), '1');
  perform pg_temp.chk('SC30', 'the runner step (a) starts one run', (public.outreach_runner_step('automations')->>'done'), '1');
  v_run := pg_temp.run_of(v_auto, 'lantern');
  perform pg_temp.chk('SC30', 'the run is the card''s, in Hosts, in the card''s city clock',
    v_run.pipeline || ':' || v_run.time_zone || ':' || v_run.time_zone_source, 'hosts:Africa/Lagos:card_city');
  perform pg_temp.chk('SC30', 'why it started: the trigger, who caused it',
    (v_run.trigger_event->>'kind') || ':' || (v_run.trigger_event->'detail'->>'stage') || ':' || (v_run.trigger_event->>'by'), 'stage_entered:setup:tao.p34847@test.local');
  select * into v_send from public.form_automation_sends where run_id = v_run.id;
  v_loc := v_send.due_at at time zone 'Africa/Lagos';
  perform pg_temp.chk('SC30', 'the email is due at 10:00 Lagos time, on a weekday, after the 1 hour wait',
    (to_char(v_loc, 'HH24:MI') = '10:00' and extract(isodow from v_loc) < 6 and v_send.due_at >= now() + interval '1 hour')::text, 'true');

  -- Out and back in: still one run.
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'demo_held')::text$q$, pg_temp.id('lantern')));
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'setup')::text$q$, pg_temp.id('lantern')));
  perform pg_temp.chk('SC30', 'moving out of Setting up and back in', (v::jsonb)->'record'->>'stage', 'setup');
  perform public.outreach_runner_step('automations');
  perform pg_temp.chk('SC30', 'starts it once per card (runs_once_per_card)',
    (select count(*)::text from public.form_automation_runs where automation_id = v_auto and record_id = pg_temp.id('lantern')), '1');
  perform pg_temp.chk('SC30', 'every event was handled', (select count(*)::text from public.outreach_events where processed_at is null), '0');
  perform pg_temp.lk('SC30', 'a second run for the same card is refused by the database',
    pg_temp.raw(format($q$insert into public.form_automation_runs (automation_id, record_id, pipeline, started_version, time_zone, time_zone_source) values (%L, %L, 'hosts', 1, 'UTC', 'fallback_utc')$q$, v_auto, pg_temp.id('lantern'))),
    'ERR:23505:%runs_once_per_card%');

  -- The send: from the card's main owner, to the card's email.
  update public.form_automation_sends set due_at = now() - interval '1 second' where id = v_send.id;
  perform public.forms_claim_due_sends(50);
  v_g := public.forms_send_gate(v_send.id);
  perform pg_temp.chk('SC30', 'the gate sends it to the card''s email', (v_g->>'action') || ':' || (v_g->>'to'), 'send:tunde@lantern.p34847.test');
  perform pg_temp.chk('SC30', 'from the card''s main owner (step From = owner; the owner on the card)',
    (v_g->'step'->>'from') || ':' || (v_g->'card'->>'owner_email') || ':' || (v_g->'card'->>'owner_name'), 'owner:tao.p34847@test.local:Tao');
  perform pg_temp.chk('SC30', 'filled from the card (contact, card name, city, country)',
    (v_g->'person'->>'name') || '|' || (v_g->'card'->>'name') || '|' || (v_g->'card'->>'city') || '|' || (v_g->'card'->>'country'), 'Tunde Bello|Lantern Room P3|Lagos P3|NG');
  perform public.forms_finish_send(v_send.id, 'sent', null, null, 'resend-p34847', '<html><body>Let''s get Lantern Room P3 live</body></html>', 'Let''s get Lantern Room P3 live');
  perform public.forms_record_engagement(v_send.id, 'open');
  perform public.forms_record_engagement(v_send.id, 'click');
  v := pg_temp.person('kemi', format('select public.automation_get(%L::uuid)::text', v_auto));
  perform pg_temp.chk('SC30', 'the step shows sent, opened and clicked counts',
    ((v::jsonb)->'steps'->'what-we-need')::text, '{"held": 0, "sent": 1, "opened": 1, "clicked": 1, "waiting": 0}');
  perform pg_temp.chk('SC30', 'the run is done after its last step', (select status from public.form_automation_runs where id = v_run.id), 'completed');
  perform pg_temp.chk('SC30', 'the card''s History shows the automation email',
    (select count(*)::text from jsonb_array_elements((pg_temp.person('kemi', format($q$select public.crm_history(%L::uuid, 'automations', NULL, NULL, 50)::text$q$,
       pg_temp.id('lantern')))::jsonb)->'items') r
      where r->>'kind' = 'automation_send' and r->>'status' = 'sent' and (r->>'has_copy')::boolean), '1');

  -- A move "without automations" starts nothing (S24.6, SC-22).
  v_b := pg_temp.booking('both-demo', 'Ada Okafor', 'ada@harmattan.p34847.test', now() - interval '3 hours');
  perform pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('both'), 'picked'));
  perform pg_temp.person('tao', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', v_b, 'yes', 'Yes on the call'));
  perform pg_temp.person('tao', format('select public.crm_record_set_grade_by_hand(%L::uuid, %L, %L, %L)::text', pg_temp.id('both'), 'hosts', 'B', 'Steady sales'));
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'setup', NULL, NULL, 'hosts', true)::text$q$, pg_temp.id('both')));
  perform pg_temp.chk('SC30', 'a move without automations is made', (v::jsonb)->>'automations', 'skipped');
  perform public.outreach_runner_step('automations');
  perform pg_temp.chk('SC30', 'and starts nothing',
    (select count(*)::text from public.form_automation_runs where record_id = pg_temp.id('both')), '0');

  -- Switched off: the runner does nothing and keeps the events.
  update public.ops_settings set value = '{"on": false}' where key = 'outreach_runner';
  perform pg_temp.chk('SC30', 'with the runner off the step is skipped', public.outreach_runner_step('automations')->>'skipped', 'off');
end;
$t$;

-- ───────────────────────────── SC31 blanks hold ─────────────────────────────
do $t$
declare v text; v_auto uuid := pg_temp.id('wwn'); v_run uuid; v_send uuid; v_g jsonb; v_rows jsonb;
begin
  -- Harmattan Club has no email and no contact name: start the run straight away.
  v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('harmattan'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"prospect"}}');
  select id into v_send from public.form_automation_sends where run_id = v_run;
  perform pg_temp.chk('SC31', 'a card with no city clock falls back to UTC, and New York has one',
    (select time_zone from public.form_automation_runs where id = v_run), 'America/New_York');
  update public.form_automation_sends set due_at = now() - interval '1 second' where id = v_send;
  perform public.forms_claim_due_sends(50);
  v_g := public.forms_send_gate(v_send);
  perform pg_temp.chk('SC31', 'no email on the card: the send is held, not sent', (v_g->>'action') || ':' || (v_g->>'reason'), 'held:blank');
  perform pg_temp.chk('SC31', 'held, with why in plain words',
    (select status || ' | ' || held_reason from public.form_automation_sends where id = v_send), 'held | Held: email is blank on the card. Fill it, then send.');
  perform pg_temp.chk('SC31', 'the main owner gets a "Fill the field" task in Next up',
    -- [TEST-MOD #4847 M41] an open alert is the card's one next action (kind next_action, action alert).
    (select jsonb_agg(i->>'what')::text from jsonb_array_elements(pg_temp.next_up('kemi')->'sections') s, jsonb_array_elements(s->'items') i
      where (i->>'record_id')::uuid = pg_temp.id('harmattan') and i->>'action' = 'alert'), '["Fill the field: email, then send the email"]');
  perform pg_temp.chk('SC31', 'a held send is not claimed again',
    (select count(*)::text from public.forms_claim_due_sends(50) c where c.id = v_send), '0');
  v := pg_temp.person('kemi', format('select public.automation_sends(%L::uuid, %L::uuid, 10)::text', v_auto, pg_temp.id('harmattan')));
  perform pg_temp.chk('SC31', 'the Sends row says why', ((v::jsonb)->0->>'status') || ' | ' || ((v::jsonb)->0->>'why'),
    'held | Held: email is blank on the card. Fill it, then send.');

  -- A blank token found by the sender (first_name here) holds the same way.
  v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('both'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"setup"}}');
  select id into v_send from public.form_automation_sends where run_id = v_run;
  update public.form_automation_sends set due_at = now() - interval '1 second' where id = v_send;
  perform public.forms_claim_due_sends(50);
  perform pg_temp.chk('SC31', 'the sender holds a send with a blank token', public.forms_hold_send(v_send, array['first_name','answers.city'])->>'why',
    'Held: city, first name is blank on the card. Fill it, then send.');
  perform pg_temp.chk('SC31', 'and the owner''s task names the fields',
    (select title from public.crm_alerts where dedupe_key = 'hold:' || v_send), 'Fill the field: city, first name, then send the email');
  perform pg_temp.lk('SC31', 'releasing needs a reason',
    pg_temp.person('tao', format('select public.automation_send_release(%L::uuid, NULL)::text', v_send)), 'ERR:22023:reason_required:%');
  v := pg_temp.person('tao', format('select public.automation_send_release(%L::uuid, %L)::text', v_send, 'Added her first name'));
  perform pg_temp.chk('SC31', 'a person releases it once the field is filled; it goes out at the next pass',
    (select status || ':' || coalesce(held_reason, '-') from public.form_automation_sends where id = v_send), 'scheduled:-');
  perform pg_temp.chk('SC31', 'and the task clears',
    (select (cleared_at is not null)::text from public.crm_alerts where dedupe_key = 'hold:' || v_send), 'true');
end;
$t$;

-- ───────────────────────────── SC32 the stored copy and the preview ─────────────────────────────
do $t$
declare v text; v_send uuid; v_auto uuid := pg_temp.id('wwn');
begin
  select s.id into v_send from public.form_automation_sends s join public.form_automation_runs r on r.id = s.run_id
   where r.record_id = pg_temp.id('lantern') and s.status = 'sent';
  v := pg_temp.person('kemi', format('select public.automation_send_view(%L::uuid)::text', v_send));
  perform pg_temp.chk('SC32', 'View email shows the stored copy, exactly as it went',
    ((v::jsonb)->>'subject') || ' | ' || ((v::jsonb)->>'html'), 'Let''s get Lantern Room P3 live | <html><body>Let''s get Lantern Room P3 live</body></html>');
  perform pg_temp.chk('SC32', 'a send that did not go has no stored copy',
    (pg_temp.person('kemi', format('select public.automation_send_view(%L::uuid)::text',
       (select s.id from public.form_automation_sends s join public.form_automation_runs r on r.id = s.run_id where r.record_id = pg_temp.id('harmattan'))))::jsonb->>'stored'), 'false');
  v := pg_temp.person('kemi', format('select public.automation_preview_context(%L::uuid, %L, %L::uuid)::text', v_auto, 'what-we-need', pg_temp.id('lantern')));
  perform pg_temp.chk('SC32', 'the preview is filled from a picked card like the real send (same payload shape)',
    ((v::jsonb)->>'action') || '|' || ((v::jsonb)->>'to') || '|' || ((v::jsonb)->'card'->>'owner_email') || '|' || ((v::jsonb)->'step'->>'id') || '|' || ((v::jsonb)->>'sample'),
    'send|tunde@lantern.p34847.test|tao.p34847@test.local|what-we-need|false');
  v := pg_temp.person('kemi', format('select public.automation_preview_context(%L::uuid, %L, NULL)::text', v_auto, 'what-we-need'));
  perform pg_temp.chk('SC32', 'with no card picked: the Harmattan Club sample card, labelled Sample',
    ((v::jsonb)->'card'->>'name') || '|' || ((v::jsonb)->>'sample'), 'Harmattan Club|true');
  perform pg_temp.lk('SC32', 'a wait step has no preview',
    pg_temp.person('kemi', format('select public.automation_preview_context(%L::uuid, %L, NULL)::text', v_auto, 'wait-1h')), 'ERR:22023:step_not_found:%');
  perform pg_temp.lk('SC32', 'nobody outside Hosts and Creators reads a stored email',
    pg_temp.raw(format('set local role anon; select public.automation_send_view(%L::uuid)::text', v_send)), 'ERR:42501:%');
end;
$t$;
reset role;

-- ───────────────────────────── SC33 system booking reminders ─────────────────────────────
do $t$
declare v text; v_id uuid; v_b uuid; v_due timestamptz; v_claim jsonb;
begin
  perform pg_temp.chk('SC33', 'booking reminders and demo steps are listed under System, all on',
    (select string_agg(system_key || ':' || status, ',' order by system_key) from public.automations where origin = 'system'),
    'booking_confirmation:on,booking_reminder_15m:on,booking_reminder_24h:on,booking_reminder_2h:on,one_hour_confirmation:on');
  select id into v_id from public.automations where system_key = 'booking_reminder_24h';
  v := pg_temp.person('kemi', format('select public.automation_get(%L::uuid)::text', v_id));
  perform pg_temp.chk('SC33', 'a system automation cannot be switched off (the page shows no switch)', (v::jsonb)->>'can_switch_off', 'false');

  -- A booking two days out has its 24 h reminder at call - 24 h.
  v_b := pg_temp.booking('remind', 'Kola Adeyemi', 'kola@lantern.p34847.test', date_trunc('minute', now()) + interval '2 days');
  perform public.booking_lifecycle_start('p34847:remind');
  perform pg_temp.chk('SC33', 'the 24 h reminder is due 24 h before',
    (select (due_at = (select call_at from public.book_call_leads where id = v_b) - interval '24 hours')::text from public.booking_reminder_jobs where booking_id = v_b and kind = '24h'), 'true');

  -- Words and timing change with a reason, as version 2.
  perform pg_temp.lk('SC33', 'a change needs a reason',
    pg_temp.person('tao', $q$select public.automation_system_save('booking_reminder_24h', '{"subject":"See you tomorrow"}', NULL, NULL)::text$q$), 'ERR:22023:reason_required:%');
  perform pg_temp.lk('SC33', 'an agent cannot change it',
    pg_temp.agent('tao', $q$select public.automation_system_save('booking_reminder_24h', '{"subject":"See you tomorrow"}', NULL, 'agent')::text$q$), 'ERR:%');
  perform pg_temp.lk('SC33', 'only words and timing can change',
    pg_temp.person('tao', $q$select public.automation_system_save('booking_reminder_24h', '{"from":"seth"}', NULL, 'Try the sender')::text$q$), 'ERR:22023:system_words_only:%');
  perform pg_temp.lk('SC33', 'a timing outside 5 minutes to 7 days is refused',
    pg_temp.person('tao', $q$select public.automation_system_save('booking_reminder_24h', NULL, '{"minutes_before":2}', 'Too close')::text$q$), 'ERR:22023:bad_timing:%');
  v := pg_temp.person('tao', $q$select public.automation_system_save('booking_reminder_24h', '{"subject":"See you tomorrow at Mingla","lead":"Your Mingla call is tomorrow."}', '{"minutes_before":1500}', 'Friendlier words, a bit earlier')::text$q$);
  perform pg_temp.chk('SC33', 'saved as version 2', (v::jsonb)->>'version', '2');
  perform pg_temp.chk('SC33', 'the reason is kept on the version and in the audit',
    (select reason from public.form_automation_versions where automation_id = v_id and version = 2) || ' | ' ||
    (select reason from public.admin_audit_log where action = 'automation.system_save' and target_id = v_id::text order by created_at desc limit 1),
    'Friendlier words, a bit earlier | Friendlier words, a bit earlier');
  perform pg_temp.chk('SC33', 'a waiting reminder moves to the new timing',
    (select (due_at = (select call_at from public.book_call_leads where id = v_b) - interval '1500 minutes')::text from public.booking_reminder_jobs where booking_id = v_b and kind = '24h'), 'true');
  update public.booking_reminder_jobs set due_at = now() - interval '1 minute' where booking_id = v_b and kind = '24h';
  v_claim := public.booking_reminder_claim(30);
  perform pg_temp.chk('SC33', 'the reminder sender gets the new words from the system automation (not from code)',
    (select (e->>'subject') || ' | ' || (e->>'lead') from jsonb_array_elements(v_claim) e where (e->>'booking_id')::uuid = v_b),
    'See you tomorrow at Mingla | Your Mingla call is tomorrow.');
  perform pg_temp.keep('remind_token_job', (select (e->>'id')::uuid from jsonb_array_elements(v_claim) e where (e->>'booking_id')::uuid = v_b));
  perform set_config('p34847.token', (select e->>'confirm_token' from jsonb_array_elements(v_claim) e where (e->>'booking_id')::uuid = v_b), true);

  -- Never off.
  perform pg_temp.lk('SC33', 'switching it off is refused by the RPC',
    pg_temp.person('tao', format('select public.automation_set_on(%L::uuid, false, %L)::text', v_id, 'Too many emails')), 'ERR:22023:system_always_on:%');
  perform pg_temp.lk('SC33', 'and by the database (enabled = false)',
    pg_temp.raw(format('update public.automations set enabled = false where id = %L', v_id)), 'ERR:23514:%automations_system_always_on%');
  perform pg_temp.lk('SC33', 'and by the database (status = off)',
    pg_temp.raw(format($q$update public.automations set status = 'off' where id = %L$q$, v_id)), 'ERR:23514:%automations_system_always_on%');
  perform pg_temp.lk('SC33', 'and it cannot be deleted',
    pg_temp.raw(format('delete from public.automations where id = %L', v_id)), 'ERR:23514:system_always_on:%');
  perform pg_temp.chk('SC33', 'still on', (select status from public.automations where id = v_id), 'on');
end;
$t$;

-- ───────────────────────────── SC34 demo tasks (TEST-MOD #4847 M28) ─────────────────────────────
-- TEST-MOD #4847 M28: M6's demo steps (crm_alerts 'demo_step') are retired. A booking makes its
-- "Confirm new demo" Work card, linked to the host card; "Reconfirm demo" comes 2 hours before
-- the call; the Confirm link in a reminder closes the confirm card; a move and a cancel follow
-- the booking. issue_4847_demo_tasks.implementor.pg17.test.sql proves the rest.
do $t$
declare v text; v_b uuid; v_cards integer := (select count(*) from public.ops_work_cards); v_nu jsonb; v_tok text; v_a uuid; v_c uuid; v_hc uuid;
begin
  v_b := pg_temp.booking('steps', 'Tunde Bello', 'tunde@lantern.p34847.test', date_trunc('minute', now()) + interval '3 days');
  v := pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('lantern'), 'picked'));
  perform public.booking_lifecycle_start('p34847:steps');
  perform pg_temp.chk('SC34', 'a booking makes one demo Work card ("Confirm new demo")', ((select count(*) from public.ops_work_cards) - v_cards)::text, '1');
  perform pg_temp.chk('SC34', 'and queues both demo actions', (select count(*)::text from public.booking_work_actions where booking_id = v_b), '2');
  v_c := (select card_id from public.booking_work_actions where booking_id = v_b and automation_kind = 'booking_confirmation');
  perform pg_temp.chk('SC34', 'the card is on the host card too (linked to it)',
    (select count(*)::text from public.ops_work_links where card_id = v_c and kind = 'host' and target_id = pg_temp.id('lantern')), '1');
  perform pg_temp.chk('SC34', 'no demo step alert is raised on the host card',
    (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('lantern') and kind = 'demo_step' and meta->>'booking_id' = v_b::text and cleared_at is null), '0');
  perform pg_temp.chk('SC34', 'the reconfirm is due 2 hours before the call (when its card appears)',
    (select (due_at = (select call_at from public.book_call_leads where id = v_b) - interval '2 hours')::text from public.booking_work_actions
      where booking_id = v_b and automation_kind = 'one_hour_confirmation'), 'true');
  v_nu := pg_temp.next_up('tao');
  perform pg_temp.chk('SC34', 'Next up no longer lists a "Confirm the booking" step for the card',
    (select count(*)::text from jsonb_array_elements(pg_temp.section_items(v_nu, 'confirm_demos', 'lantern')) i), '0');
  -- [TEST-MOD #4847 M41] Next up is four boxes now (Overdue, Due today, Coming up, Needs a date); the demo's own
  -- Work card is the card's next action (demo_task), never doubled by a step.
  perform pg_temp.chk('SC34', 'Next up is the four boxes',
    (select string_agg(s->>'key', ',' order by o) from jsonb_array_elements(v_nu->'sections') with ordinality t(s, o)), 'overdue,today,soon,need');

  -- The reconfirm action falls due: its card is made.
  select id into v_a from public.booking_work_actions where booking_id = v_b and automation_kind = 'one_hour_confirmation';
  update public.booking_work_actions set due_at = now() - interval '1 minute' where id = v_a;
  perform public.booking_work_claim(30);
  v_hc := public.booking_work_finish(v_a);
  perform pg_temp.chk('SC34', 'a due reconfirm action makes its "Reconfirm demo" card',
    (select title like 'Reconfirm demo · %' from public.ops_work_cards where id = v_hc)::text || ':' || (select state from public.booking_work_actions where id = v_a), 'true:created');

  -- The Confirm link in a reminder closes "Confirm new demo".
  update public.booking_reminder_jobs set due_at = now() - interval '1 minute' where booking_id = v_b and kind = '24h';
  select e->>'confirm_token' into v_tok from jsonb_array_elements(public.booking_reminder_claim(30)) e where (e->>'booking_id')::uuid = v_b;
  perform pg_temp.chk('SC34', 'the reminder carries a one-use Confirm token; only its hash is kept',
    (v_tok ~ '^[0-9a-f]{64}$' and not exists (select 1 from public.booking_reminder_jobs where confirm_token_sha256 = v_tok))::text, 'true');
  perform pg_temp.chk('SC34', 'a made-up token confirms nothing', public.booking_host_confirm(repeat('a', 64))->>'reason', 'unknown');
  v := public.booking_host_confirm(v_tok)::text;
  perform pg_temp.chk('SC34', 'the host presses Confirm in the reminder', ((v::jsonb)->>'ok') || ':' || ((v::jsonb)->>'first_name'), 'true:Tunde');
  perform pg_temp.chk('SC34', 'the "Confirm new demo" card closes itself',
    (select status || ':' || close_kind || ':' || close_reason from public.ops_work_cards where id = v_c),
    'done:system:They confirmed the demo from the reminder email.');
  perform pg_temp.chk('SC34', 'the card''s History says so',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('lantern') and body = 'They confirmed the demo from the reminder email.'), '1');
  perform pg_temp.chk('SC34', 'pressing it again is harmless', public.booking_host_confirm(v_tok)->>'already', 'true');
  update public.booking_reminder_jobs set due_at = now() - interval '1 minute' where booking_id = v_b and kind = '2h';
  perform pg_temp.chk('SC34', 'later reminders carry no Confirm link once confirmed',
    (select coalesce(e->>'confirm_token', 'none') from jsonb_array_elements(public.booking_reminder_claim(30)) e where (e->>'booking_id')::uuid = v_b), 'none');

  -- The call moves: the reconfirm moves with it. Cancelled: it closes.
  update public.book_call_leads set call_at = call_at + interval '1 day' where id = v_b;
  perform pg_temp.chk('SC34', 'a moved call moves the reconfirm (2 hours before the new time)',
    (select (due_at = (select call_at from public.book_call_leads where id = v_b) - interval '2 hours')::text from public.booking_work_actions where id = v_a), 'true');
  update public.book_call_leads set status = 'cancelled' where id = v_b;
  perform pg_temp.chk('SC34', 'a cancelled call closes the reconfirm task',
    (select status || ':' || close_reason from public.ops_work_cards where id = v_hc), 'done:The demo was cancelled.');
  perform pg_temp.chk('SC34', 'and still no demo step alert',
    (select count(*)::text from public.crm_alerts where meta->>'booking_id' = v_b::text and kind = 'demo_step' and cleared_at is null), '0');
end;
$t$;

-- ───────────────────────────── STOPS: replies and calls ─────────────────────────────
do $t$
declare v text; v_auto uuid; v_run_h uuid; v_run_c uuid; v_send uuid; v_g jsonb; v_until timestamptz;
begin
  -- A creators automation for the Rooftop card, which is also in Creators.
  v := pg_temp.person('tao', format($q$select public.crm_record_pipeline_add(%L, 'creators', 'identified', 'Also a creator')::text$q$, pg_temp.id('both')));
  if v like 'ERR:%' then raise exception 'pipeline add: %', v; end if;
  v := pg_temp.person('tao', $q$select public.automation_save(NULL, 'Creators nudge P3', 'pipeline', '{"kind":"stage_entered","pipeline":"creators","stage":"identified"}',
         '{}', '{"v":1,"steps":[{"id":"wait-2d","type":"wait","n":2,"unit":"days","at10":true,"skip_weekends":true},{"id":"nudge","type":"email","name":"Nudge","to":"person","from":"owner","reply_to":"owner","subject":"Hi {first_name}","doc":[{"type":"paragraph","text":"Checking in."}],"show_answers":false},{"id":"call","type":"task","name":"Call","title":"Call them","due_hours":24}]}',
         NULL, NULL, 'A nudge for creators')::text$q$);
  v_auto := ((v::jsonb)->>'id')::uuid;
  perform pg_temp.person('tao', format('select public.automation_publish(%L::uuid, 1, %L)::text', v_auto, 'Go'));
  perform pg_temp.person('tao', format('select public.automation_set_on(%L::uuid, true, %L)::text', v_auto, 'Go'));
  v_run_c := public.automation_4847_start_card_run(v_auto, pg_temp.id('both'), 'creators', '{"kind":"stage_entered","detail":{"stage":"identified"}}');
  select r.id into v_run_h from public.form_automation_runs r where r.record_id = pg_temp.id('both') and r.pipeline = 'hosts' and r.status = 'active';
  perform pg_temp.chk('STOPS', 'the card has a run in each pipeline', (v_run_h is not null and v_run_c is not null)::text, 'true');

  -- A logged call where they were reached pauses both for 7 days.
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at, call_outcome, pipeline)
  values (pg_temp.id('both'), 'touch', 'tao.p34847@test.local', 'Rang, no answer', 'phone', 'outbound', now(), 'no_answer', 'hosts');
  perform pg_temp.chk('STOPS', 'no answer pauses nothing',
    (select count(*)::text from public.crm_record_pipelines where record_id = pg_temp.id('both') and sequences_paused_until > now()), '0');
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at, call_outcome, pipeline)
  values (pg_temp.id('both'), 'touch', 'tao.p34847@test.local', 'Spoke, call back Friday', 'phone', 'outbound', now(), 'call_back', 'hosts');
  perform pg_temp.chk('STOPS', 'a logged call pauses sequences for 7 days in both pipelines',
    (select string_agg(pipeline || ':' || (sequences_paused_until between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days' + interval '1 minute')::text, ',' order by pipeline)
       from public.crm_record_pipelines where record_id = pg_temp.id('both')), 'creators:true,hosts:true');
  select id into v_send from public.form_automation_sends where run_id = v_run_c;
  update public.form_automation_sends set due_at = now() - interval '1 second' where id = v_send;
  perform public.forms_claim_due_sends(50);
  v_g := public.forms_send_gate(v_send);
  perform pg_temp.chk('STOPS', 'a due send in the pause waits (it is not lost)', (v_g->>'action') || ':' || (v_g->>'reason'), 'skip:paused');
  perform pg_temp.chk('STOPS', 'it is scheduled for the end of the pause',
    (select status || ':' || (due_at = (select max(sequences_paused_until) from public.crm_record_pipelines where record_id = pg_temp.id('both')))::text
       from public.form_automation_sends where id = v_send), 'scheduled:true');

  -- A reply stops both pipelines' sequences.
  insert into public.crm_activity (record_id, kind, actor_email, body, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('both'), 'touch', 'tao.p34847@test.local', 'They replied on WhatsApp', 'whatsapp', 'inbound', now(), 'creators');
  perform pg_temp.chk('STOPS', 'a reply stops the runs in both pipelines',
    (select string_agg(pipeline || ':' || status || ':' || coalesce(stop_reason, '-'), ',' order by pipeline) from public.form_automation_runs where record_id = pg_temp.id('both')),
    'creators:stopped:replied,hosts:stopped:replied');
  perform pg_temp.chk('STOPS', 'the waiting email is cancelled with the reason and who logged it',
    (select status || ':' || skip_reason || ':' || skip_by from public.form_automation_sends where id = v_send), 'cancelled:replied:tao.p34847@test.local');
  v := pg_temp.person('kemi', format('select public.automation_sends(%L::uuid, NULL, 10)::text', v_auto));
  perform pg_temp.chk('STOPS', 'Sends says why in plain words', (v::jsonb)->0->>'why', 'They replied (logged by Tao).');
end;
$t$;

-- ───────────────────────────── The builder's server check ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('FLOW', 'a task step and From the owner are accepted on a card flow',
    public.automation_validate_flow('{"v":1,"steps":[{"id":"t1","type":"task","name":"Call","title":"Call them","due_hours":4},{"id":"e1","type":"email","name":"Hi","to":"person","from":"owner","reply_to":"owner","subject":"Hi {first_name} at {card_name}","doc":[{"type":"paragraph","text":"Hi"}],"show_answers":false,"versions":{"ng":{"subject":"Hi"},"us":{"subject":"Hi"}}}]}', 'hosts')->>'ok', 'true');
  perform pg_temp.chk('FLOW', 'an unknown token is refused and named',
    public.automation_validate_flow('{"v":1,"steps":[{"id":"e1","type":"email","name":"Hi","to":"person","from":"owner","reply_to":"owner","subject":"Hi {answers.city}","doc":[{"type":"paragraph","text":"Hi"}],"show_answers":false}]}', 'hosts')->'errors'->0->>'code',
    'unknown_token:answers.city');
  perform pg_temp.chk('FLOW', 'a task with no title is refused',
    public.automation_validate_flow('{"v":1,"steps":[{"id":"t1","type":"task","name":"Call"}]}', 'hosts')->'errors'->0->>'code', 'bad_step:t1');
  perform pg_temp.lk('FLOW', 'a form automation cannot be saved through the card builder',
    pg_temp.person('tao', $q$select public.automation_save(NULL, 'x', 'forms', '{"kind":"stage_entered","pipeline":"hosts","stage":"setup"}', '{}', '{"v":1,"steps":[]}', NULL, NULL, 'x')::text$q$),
    'ERR:22023:bad_origin:%');
end;
$t$;

-- ───────────────────────────── Grants ─────────────────────────────
do $t$
declare v_t text;
begin
  foreach v_t in array array['public.automations','public.outreach_events','public.form_automation_runs','public.form_automation_sends','public.form_automations'] loop
    perform pg_temp.chk('GRANTS', v_t || ' has no client access and no policy',
      (has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon', v_t, 'SELECT')
       or exists (select 1 from pg_policies p where p.schemaname || '.' || p.tablename = v_t))::text, 'false');
  end loop;
  perform pg_temp.chk('GRANTS', 'holding, confirming and starting runs are the server''s only',
    (has_function_privilege('authenticated', 'public.forms_hold_send(uuid,text[])', 'execute')
     or has_function_privilege('anon', 'public.booking_host_confirm(text)', 'execute')
     or has_function_privilege('authenticated', 'public.booking_host_confirm(text)', 'execute')
     or has_function_privilege('authenticated', 'public.automation_4847_start_card_run(uuid,uuid,text,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.automation_get(uuid)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 70 then raise exception 'ISSUE-4847 P3 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P3 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P3 PASS: % checks', v_n;
end;
$t$;

rollback;
