-- Issue #4847 M55 (demo outcomes and every-channel touches, Flows build stage S8) -- implementor suite for
-- 20290206104847_issue_4847_m55_demo_outcomes_touches.sql on the replayed PG17 schema. Everything is rolled back.
-- Fake people (example.test) and the demo brands' names only (Harmattan, Lantern).
--
-- MINGLA-INVARIANT: I-4847-EVERY-CHANNEL-TOUCH-ONCE | issue #4847 | an outbound call (live only), email or message counts as one touch; a hand-logged email within 2 hours of a logged email is the same send; history (before counting_since, back-filled or linked late) never counts.
-- MINGLA-INVARIANT: I-4847-LOST-ONLY-BY-A-PERSON | issue #4847 | six touches with no reply only suggest Lost (a next action and one History line); a person confirms it or dismisses it (snoozed for more touches); nothing moves a card to Lost by itself.
--
--   O-1..O-10  demo outcomes: a non-CRM role is refused; Held and yes moves to Demo held with its proof (demo outcome Yes)
--              and Setting up no longer misses that proof; Held and not now gives the follow-up; No-show goes back to
--              Reaching out with Rebook and a No-show on the card's demo list; Held or No-show before the demo started
--              is refused; the note is optional; Log how the demo went from the END time, at Reaching out too; the
--              automation event; Needs an outcome (mine, team); the rebook automation ships off and matches No-show.
--   T-1..T-14  touches: an email moves New lead to Reaching out on its proof; a hand-logged email beside it is the same
--              touch; WhatsApp and a live call count; a back-filled or linked-late call does not; mail before
--              counting_since does not; a reply resets; an out-of-office (headers or sender list) does not; the 6th
--              touch suggests Lost (once in History, never a stage change); dismissal snoozes 3 more; confirm is Lost
--              with the prefilled reason; refusals; one open task per card; the settings; the park reads the count.
--   CL-1       (final gate 3) six no-answer calls make "mark Lost?" the next action before any park; a dismissal lets the
--              next no-answer call park the card.
--
-- FAILS-ON-REVERT: on the chain without M55 the suite fails at once (touches_summary missing). Single-line deletions
-- proven in the S8 report on #4847: the crm_email_log trigger (T-1), the 2-hour hand-log rule (T-2), the history call
-- rule in touches_counts (T-4), the auto_reply filter (T-7), the suggest_lost rule in crm_next_action_compute (T-8),
-- the snooze in touches_lost_decide (T-9), the started-demo guard (O-5).

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48475500-0000-4000-c000-000000000001', 'seth.m55@example.test'),
  ('bayo', '48475500-0000-4000-c000-000000000002', 'bayo.m55@example.test'),
  ('gro',  '48475500-0000-4000-c000-000000000003', 'gro.m55@example.test'),
  ('web',  '48475500-0000-4000-c000-000000000004', 'web.m55@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at)
  select email, case when who = 'seth' then 'owner' else 'admin' end, 'active', now() from tx_people where who in ('seth', 'bayo');
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('gro.m55@example.test', 'growth', 'active', now()), ('web.m55@example.test', 'website', 'active', now());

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
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return v_out;
  exception when others then
    reset role;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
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
-- A host card in a stage, with a main owner, a grade and an email address.
create function pg_temp.card(p_k text, p_name text, p_stage text, p_owner text default 'bayo') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into tx_ids (k, id) values (p_k, v_id);
  perform set_config('mingla.crm4847_review_restore', case when p_stage in ('meeting', 'demo_held') then 'on' else '' end, true);
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, case when p_stage in ('meeting', 'demo_held') then 'contacted' else p_stage end, 'seth.m55@example.test', 'seth.m55@example.test');
  if p_stage in ('meeting', 'demo_held') then
    update public.crm_records set demo_rule_exempt_at = now() where id = v_id;
    update public.crm_records set stage = p_stage where id = v_id;
  end if;
  perform set_config('mingla.crm4847_review_restore', '', true);
  update public.crm_record_pipelines set grade = 'B', grade_source = 'score', joined_at = now() - interval '3 days'
   where record_id = v_id and pipeline = 'hosts';
  insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline, is_main)
  values (v_id, (select email from tx_people where who = p_owner), 'seth.m55@example.test', 'hosts', true);
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_k || '@m55-host.example.test', public.crm_ident_key('email', p_k || '@m55-host.example.test'), 'seth.m55@example.test');
  return v_id;
end;
$fn$;
create function pg_temp.stage(p_k text) returns text language sql as $fn$ select stage from public.crm_records where id = pg_temp.id(p_k) $fn$;
create function pg_temp.act(p_k text) returns jsonb language sql as $fn$
  select to_jsonb(n) from public.crm_next_actions n where n.record_id = pg_temp.id(p_k)
$fn$;
create function pg_temp.sync(p_k text) returns jsonb language sql as $fn$ select public.crm_next_action_sync(pg_temp.id(p_k)) $fn$;
create function pg_temp.hist(p_k text, p_like text) returns text language sql as $fn$
  select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id(p_k) and a.body like p_like
$fn$;
create function pg_temp.touches(p_k text) returns text language sql as $fn$
  select (s->>'touches') || '/' || (s->>'total') from public.touches_summary(pg_temp.id(p_k), null) s
$fn$;
-- An email on the card (what every writer leaves in crm_email_log), at a minute of the test's clock.
create function pg_temp.mail(p_k text, p_dir text, p_min integer, p_auto boolean default false) returns uuid
language plpgsql as $fn$
declare v uuid;
begin
  insert into public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, subject, sent_at, stage_at,
                                    logged_by, logged_via, gmail_id, source, auto_reply)
  values ('m55-' || p_k || '-' || p_dir || '-' || p_min, pg_temp.id(p_k), p_k || '@m55-host.example.test', p_dir, 'kemi@usemingla.com',
          case when p_dir = 'outbound' then 'kemi@usemingla.com' else p_k || '@m55-host.example.test' end, 'M55 ' || p_dir,
          now() - interval '20 hours' + make_interval(mins => p_min), (select stage from public.crm_records where id = pg_temp.id(p_k)),
          'kemi@usemingla.com', 'gmail_sync', 'g55' || replace(p_k, '_', '') || p_dir || p_min, 'gmail_sync', p_auto)
  returning id into v;
  return v;
end;
$fn$;
-- A touch row (WhatsApp, a hand-logged call or email, a reply), at a minute of the test's clock.
create function pg_temp.touch(p_k text, p_channel text, p_dir text, p_min integer, p_outcome text default null) returns uuid
language plpgsql as $fn$
declare v uuid;
begin
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline, call_outcome)
  values (pg_temp.id(p_k), 'touch', 'bayo.m55@example.test', p_channel, p_dir, now() - interval '20 hours' + make_interval(mins => p_min), 'hosts', p_outcome)
  returning id into v;
  return v;
end;
$fn$;
create function pg_temp.booking(p_k text, p_call timestamptz, p_minutes integer default 30) returns uuid
language plpgsql as $fn$
declare v uuid;
begin
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone, duration_minutes)
  values ('m55:' || p_k, 'host', 'events', 'Booker ' || p_k, p_k || '@m55.example.test', 'Lantern Room', 'instagram', 'https://instagram.com/m55', p_call, 'booked', 'host-demo', 'Africa/Lagos', p_minutes)
  returning id into v;
  insert into tx_ids (k, id) values ('bk_' || p_k, v);
  return v;
end;
$fn$;

-- Count from a day ago (the migration's apply time is its own counting_since); tasks off unless a check turns them on.
update public.ops_settings set value = value || jsonb_build_object('counting_since', now() - interval '1 day') where key = 'touch_rules';
update public.ops_settings set value = value || '{"tasks_on": false, "on": false}'::jsonb where key = 'call_schedule';

-- ───────────────────────────── O: demo outcomes ─────────────────────────────
do $t$
declare v_bk uuid; j jsonb; r text;
begin
  perform pg_temp.card('yes', 'M55 Harmattan Yes', 'meeting');
  v_bk := pg_temp.booking('yes', now() - interval '3 hours');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('yes'), 'picked', 'bayo.m55@example.test');

  -- O-1 a non-CRM role is refused.
  perform pg_temp.lk('O-1', 'a website-only person cannot set a demo outcome',
    pg_temp.as_('web', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'yes')), 'ERR:42501:%');
  perform pg_temp.chk('O-1', 'and nothing changed', (select coalesce(outcome, 'none') from public.crm_record_demos where booking_id = v_bk), 'none');

  -- O-2 Held and yes: Demo held with its proof; the note is optional (O-6).
  r := pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'yes'));
  perform pg_temp.lk('O-6', 'no note needed', r, '%"outcome": "yes"%');
  perform pg_temp.chk('O-2', 'Held and yes moves the card to Demo held', pg_temp.stage('yes'), 'demo_held');
  perform pg_temp.chk('O-2', 'History carries the proof: demo outcome Yes', pg_temp.hist('yes', 'On proof: % logged the demo as held (they want to go ahead): demo outcome Yes'), '1');
  perform pg_temp.chk('O-2', 'Setting up no longer misses the Yes proof', (coalesce(public.crm_stage_proof_missing(pg_temp.id('yes'), 'hosts', 'demo_held', 'setup'), 'none') <> 'demo_outcome_yes')::text, 'true');
  perform pg_temp.chk('O-2', 'an audit row with the person', (select admin_email from public.admin_audit_log where action = 'crm.demo_outcome' and target_id = pg_temp.id('yes')::text), 'bayo.m55@example.test');
  perform pg_temp.chk('O-2', 'the History note says Held', pg_temp.hist('yes', 'Demo outcome: Held, they want to go ahead.'), '1');
  -- O-8 the automation event, with the outcome.
  perform pg_temp.chk('O-8', 'a demo_outcome event with the outcome', (select string_agg(detail->>'outcome', ',') from public.outreach_events where record_id = pg_temp.id('yes') and kind = 'demo_outcome'), 'yes');
  r := pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'yes'));
  perform pg_temp.lk('O-2', 'the same outcome again changes nothing', r, '%"unchanged": true%');
  perform pg_temp.chk('O-8', 'and writes no second event', (select count(*)::text from public.outreach_events where record_id = pg_temp.id('yes') and kind = 'demo_outcome'), '1');

  -- O-3 Held and not now: Demo held, then the follow-up.
  perform pg_temp.card('notnow', 'M55 Lantern Not now', 'meeting');
  v_bk := pg_temp.booking('notnow', now() - interval '3 hours');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('notnow'), 'picked', 'bayo.m55@example.test');
  perform pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', v_bk, 'not_now', 'Busy until March'));
  perform pg_temp.chk('O-3', 'Held and not now: Demo held', pg_temp.stage('notnow'), 'demo_held');
  perform pg_temp.chk('O-3', 'the next action is the follow-up', pg_temp.act('notnow')->>'action', 'not_now');
  perform pg_temp.chk('O-3', 'the note is kept', (select outcome_reason from public.crm_record_demos where booking_id = v_bk), 'Busy until March');

  -- O-4 No-show: back to Reaching out (the existing machine), Rebook, and No-show on the card's demo list.
  perform pg_temp.card('noshow', 'M55 Harmattan No show', 'meeting');
  v_bk := pg_temp.booking('noshow', now() - interval '3 hours');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('noshow'), 'picked', 'bayo.m55@example.test');
  perform pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'no_show'));
  perform pg_temp.chk('O-4', 'No-show goes back to Reaching out', pg_temp.stage('noshow'), 'contacted');
  perform pg_temp.chk('O-4', 'History names the No-show', pg_temp.hist('noshow', 'On proof: % (demo outcome No-show); rebook it'), '1');
  perform pg_temp.chk('O-4', 'the next action is Rebook', pg_temp.act('noshow')->>'action', 'rebook');
  perform pg_temp.chk('O-4', 'the card''s demo list says no_show', public.crm_record_demos_json(pg_temp.id('noshow'))->0->>'outcome', 'no_show');
  perform pg_temp.chk('O-8', 'a no_show event', (select detail->>'outcome' from public.outreach_events where record_id = pg_temp.id('noshow') and kind = 'demo_outcome'), 'no_show');

  -- O-5 Held or No-show before the demo started is refused.
  perform pg_temp.card('future', 'M55 Lantern Future', 'meeting');
  v_bk := pg_temp.booking('future', now() + interval '2 days');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('future'), 'picked', 'bayo.m55@example.test');
  perform pg_temp.lk('O-5', 'No-show before the demo is refused', pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'no_show')), 'ERR:22023:demo_not_held%');
  perform pg_temp.lk('O-5', 'Held, not now before the demo is refused', pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, null)::text', v_bk, 'not_now')), 'ERR:22023:demo_not_held%');
  perform pg_temp.lk('O-6', 'a note over 300 characters is refused', pg_temp.as_('bayo', format('select public.crm_demo_set_outcome(%L::uuid, %L, %L)::text', pg_temp.id('bk_yes'), 'not_now', repeat('x', 301))), 'ERR:22023:note_too_long%');

  -- O-7 Log how the demo went from the demo's END time, not its start; at Reaching out too.
  perform pg_temp.card('during', 'M55 Harmattan During', 'meeting');
  v_bk := pg_temp.booking('during', now() - interval '10 minutes', 45);
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('during'), 'picked', 'bayo.m55@example.test');
  perform pg_temp.chk('O-7', 'during the demo: not yet Log how the demo went', ((pg_temp.sync('during')->>'action') <> 'log_demo')::text, 'true');
  update public.book_call_leads set call_at = now() - interval '50 minutes' where id = v_bk;
  perform pg_temp.chk('O-7', 'after its end: Log how the demo went', pg_temp.sync('during')->>'action', 'log_demo');
  perform pg_temp.card('reach', 'M55 Lantern Reaching', 'contacted');
  v_bk := pg_temp.booking('reach', now() - interval '4 hours');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('reach'), 'picked', 'bayo.m55@example.test');
  perform set_config('mingla.crm4847_review_restore', 'on', true);
  update public.crm_records set stage = 'contacted' where id = pg_temp.id('reach');
  perform set_config('mingla.crm4847_review_restore', '', true);
  perform pg_temp.chk('O-7', 'a card still at Reaching out with a past demo: Log how the demo went', pg_temp.sync('reach')->>'action', 'log_demo');

  -- O-9 Needs an outcome.
  j := pg_temp.as_('bayo', 'select public.demo_outcome_needing(''mine'')::text')::jsonb;
  perform pg_temp.chk('O-9', 'mine lists the past demos with no outcome (not the future one, not the set ones)',
    (select string_agg(e->>'name', ',' order by e->>'name') from jsonb_array_elements(j->'items') e where e->>'name' like 'M55 %'),
    'M55 Harmattan During,M55 Lantern Reaching');
  j := pg_temp.as_('gro', 'select public.demo_outcome_needing(''mine'')::text')::jsonb;
  perform pg_temp.chk('O-9', 'someone else''s mine has none of them', (select count(*)::text from jsonb_array_elements(j->'items') e where e->>'name' like 'M55 %'), '0');
  j := pg_temp.as_('gro', 'select public.demo_outcome_needing(''team'')::text')::jsonb;
  perform pg_temp.chk('O-9', 'team has both', (select count(*)::text from jsonb_array_elements(j->'items') e where e->>'name' like 'M55 %'), '2');
  perform pg_temp.chk('O-9', 'an owned card names its owner', (select e->>'owner_name' is not null and e->>'owner_name' <> 'A teammate' from jsonb_array_elements(j->'items') e where e->>'name' = 'M55 Lantern Reaching')::text, 'true');
  -- Final test P3: an unowned card says it has no owner (no name), never "A teammate". Undone by the sub-block.
  begin
    delete from public.crm_record_owners where record_id = pg_temp.id('reach');
    j := pg_temp.as_('gro', 'select public.demo_outcome_needing(''team'')::text')::jsonb;
    raise exception 'o9_undo' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null;   -- the owners come back; j keeps the answer
  end;
  perform pg_temp.chk('O-9', 'an unowned card has no owner name (Admin says no owner)',
    (select coalesce(e->>'owner_name', 'none') from jsonb_array_elements(j->'items') e where e->>'name' = 'M55 Lantern Reaching'), 'none');
  perform pg_temp.lk('O-9', 'a website-only person cannot read it', pg_temp.as_('web', 'select public.demo_outcome_needing(''team'')::text'), 'ERR:42501:%');
  perform pg_temp.chk('O-9', 'the card''s demo list says it needs an outcome', public.crm_record_demos_json(pg_temp.id('reach'))->0->>'needs_outcome', 'true');

  -- O-10 the rebook automation ships off, and matches a No-show.
  perform pg_temp.chk('O-10', 'one rebook automation: off, a draft, not live',
    (select string_agg(a.enabled::text || '|' || a.status || '|' || coalesce(a.live_version::text, 'not live'), ',') from public.automations a
      where a.name = 'No-show: send a rebook link' and a.trigger->>'kind' = 'demo_outcome' and a.trigger->>'outcome' = 'no_show'),
    'false|draft|not live');
  perform pg_temp.chk('O-10', 'it matches a No-show event, not a Held one',
    (select public.automation_4847_matches(a, 'demo_outcome', 'hosts', '{"outcome":"no_show"}', '{}')::text || '|'
         || public.automation_4847_matches(a, 'demo_outcome', 'hosts', '{"outcome":"yes"}', '{}')::text
       from public.automations a where a.name = 'No-show: send a rebook link'), 'true|false');
  perform pg_temp.chk('O-10', 'so a No-show event starts no run while it is off',
    (select count(*)::text from public.form_automation_runs ru join public.automations a on a.id = ru.automation_id where a.name = 'No-show: send a rebook link'), '0');
  perform public.automation_4847_process_events(500);
  perform pg_temp.chk('O-10', 'even after the runner reads the events',
    (select count(*)::text from public.form_automation_runs ru join public.automations a on a.id = ru.automation_id where a.name = 'No-show: send a rebook link'), '0');
  perform pg_temp.lk('O-10', 'a person can make a demo outcome automation',
    pg_temp.as_('bayo', $q$select public.automation_save(null, 'M55 Held yes note', 'pipeline', '{"kind":"demo_outcome","pipeline":"hosts","outcome":"yes"}',
      '{}', '{"v":1,"steps":[{"id":"t1","type":"task","name":"Thank them","title":"Thank them"}]}', '{}', 0, 'M55 test')::text$q$), '{"id"%');
  perform pg_temp.lk('O-10', 'but not on "rescheduled"',
    pg_temp.as_('bayo', $q$select public.automation_save(null, 'M55 bad', 'pipeline', '{"kind":"demo_outcome","pipeline":"hosts","outcome":"rescheduled"}',
      '{}', '{"v":1,"steps":[{"id":"t1","type":"task","name":"x","title":"x"}]}', '{}', 0, 'M55 test')::text$q$), 'ERR:22023:bad_trigger%');
end;
$t$;

-- ───────────────────────────── T: touches ─────────────────────────────
do $t$
declare v_c public.crm_calls; r text; i integer; j jsonb; v_cards text;
begin
  -- T-1 an email moves New lead to Reaching out, on its proof.
  perform pg_temp.card('em', 'M55 Harmattan Email', 'prospect');
  perform pg_temp.mail('em', 'outbound', 10);
  perform pg_temp.chk('T-1', 'an outbound email moves New lead to Reaching out', pg_temp.stage('em'), 'contacted');
  perform pg_temp.chk('T-1', 'History carries the proof', pg_temp.hist('em', 'On proof: a first touch (an email sent)'), '1');
  perform pg_temp.chk('T-1', 'it is one touch', pg_temp.touches('em'), '1/1');
  -- T-2 a hand-logged email within 2 hours is the same send; one 3 hours later is another.
  perform pg_temp.touch('em', 'email', 'outbound', 12);
  perform pg_temp.chk('T-2', 'a hand-logged email 2 minutes after the logged one is not a second touch', pg_temp.touches('em'), '1/1');
  perform pg_temp.touch('em', 'email', 'outbound', 200);
  perform pg_temp.chk('T-2', 'one three hours later is', pg_temp.touches('em'), '2/2');
  -- The same Gmail message logged twice (the sync and the composer) is one touch.
  insert into public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, sent_at, stage_at, logged_by, gmail_id, source)
  values ('<rfc-m55@mail>', pg_temp.id('em'), 'em@m55-host.example.test', 'outbound', 'ade@usemingla.com', 'ade@usemingla.com',
          now() - interval '20 hours' + interval '500 minutes', 'contacted', 'ade@usemingla.com', 'g55same', 'gmail_sync'),
         ('g55same', pg_temp.id('em'), 'em@m55-host.example.test', 'outbound', 'kemi@usemingla.com', 'ade@usemingla.com',
          now() - interval '20 hours' + interval '500 minutes', 'contacted', 'ade@usemingla.com', 'g55same', 'mingla_send');
  perform pg_temp.chk('T-2', 'one Gmail message logged twice is one touch', pg_temp.touches('em'), '3/3');

  -- T-3 WhatsApp and a live call count; T-1 a WhatsApp first touch moves the stage too.
  perform pg_temp.card('wa', 'M55 Lantern WhatsApp', 'prospect');
  perform pg_temp.touch('wa', 'whatsapp', 'outbound', 5);
  perform pg_temp.chk('T-3', 'a WhatsApp message moves New lead to Reaching out', pg_temp.stage('wa') || '|' || pg_temp.hist('wa', 'On proof: a first touch (a WhatsApp message sent)'), 'contacted|1');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (pg_temp.id('wa'), 'phone', '+2348035550101', public.crm_ident_key('phone', '+2348035550101'), 'seth.m55@example.test');
  perform public.crm_call_ingest('pressone', jsonb_build_object('call_id', 'm55-live-1', 'direction', 'outbound', 'number', '+2348035550101',
                                                                'started_at', now() - interval '20 hours' + interval '30 minutes', 'answered', false));
  perform pg_temp.chk('T-3', 'a live no-answer call is a touch', pg_temp.touches('wa'), '2/2');
  perform pg_temp.chk('T-3', 'and still a call try (M42 unchanged)', (select call_tries::text from public.crm_record_pipelines where record_id = pg_temp.id('wa') and pipeline = 'hosts'), '1');

  -- T-4 a back-filled or linked-late call does not count, and does not move New lead.
  perform pg_temp.card('old', 'M55 Harmattan Old calls', 'prospect');
  for i in 1 .. 3 loop
    insert into public.crm_calls (provider, provider_call_id, direction, counterpart_e164, started_at, answered, via, created_at, updated_at)
    values ('pressone', 'm55-old-' || i, 'outbound', '+2348035550202', now() - interval '20 hours' + make_interval(mins => i), false,
            case when i = 1 then 'backfill' else 'webhook' end, now() - interval '30 hours', now() - interval '30 hours')
    returning * into v_c;
    update public.crm_calls set record_id = pg_temp.id('old'), pipeline = 'hosts' where id = v_c.id returning * into v_c;
    update public.crm_calls set activity_id = public.crm_4847_call_touch(v_c) where id = v_c.id;
  end loop;
  perform pg_temp.chk('T-4', 'three back-filled or late-linked calls: no touch', pg_temp.touches('old'), '0/0');
  perform pg_temp.chk('T-4', 'and the card stays at New lead', pg_temp.stage('old'), 'prospect');
  -- A hand log written three days after it happened is history too.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, created_at, pipeline)
  values (pg_temp.id('old'), 'touch', 'bayo.m55@example.test', 'phone', 'outbound', now() - interval '20 hours', now() + interval '3 days', 'hosts');
  perform pg_temp.chk('T-4', 'a hand log written days later is not a touch', pg_temp.touches('old') || '|' || pg_temp.stage('old'), '0/0|prospect');

  -- T-5 mail before counting_since is history: no touch, no move.
  perform pg_temp.card('hist', 'M55 Lantern History', 'prospect');
  insert into public.crm_email_log (message_id, record_id, matched_address, direction, mailbox, from_address, sent_at, stage_at, logged_by, gmail_id, source)
  values ('m55-hist', pg_temp.id('hist'), 'hist@m55-host.example.test', 'outbound', 'kemi@usemingla.com', 'kemi@usemingla.com',
          now() - interval '5 days', 'prospect', 'kemi@usemingla.com', 'g55hist', 'gmail_sync');
  perform pg_temp.chk('T-5', 'an email from before counting_since: no touch, still New lead', pg_temp.touches('hist') || '|' || pg_temp.stage('hist'), '0/0|prospect');
  perform pg_temp.chk('T-5', 'the dry run would count it from an earlier date, and changes nothing',
    ((public.touches_dry_run(now() - interval '10 days')->>'would_move_to_reaching_out')::integer >= 1 and pg_temp.stage('hist') = 'prospect')::text, 'true');

  -- T-6 an inbound reply resets the count; T-7 an out-of-office does not.
  perform pg_temp.card('rep', 'M55 Harmattan Reply', 'contacted');
  perform pg_temp.mail('rep', 'outbound', 1); perform pg_temp.touch('rep', 'whatsapp', 'outbound', 2); perform pg_temp.mail('rep', 'outbound', 3);
  perform pg_temp.chk('T-6', 'three touches', pg_temp.touches('rep'), '3/3');
  perform pg_temp.mail('rep', 'inbound', 4, true);
  perform pg_temp.chk('T-7', 'an automatic reply does not reset the count', pg_temp.touches('rep'), '3/3');
  perform public.gmail_ingest_message('kemi@usemingla.com', jsonb_build_object('gmail_id', 'g55ooo', 'from', 'Rep <rep@m55-host.example.test>',
    'to', jsonb_build_array('kemi@usemingla.com'), 'subject', 'Out of office', 'sent_at', now() - interval '20 hours' + interval '5 minutes',
    'auto', jsonb_build_object('auto_submitted', 'auto-replied')));
  perform pg_temp.chk('T-7', 'the ingest marks an Auto-Submitted email auto_reply', (select auto_reply::text from public.crm_email_log where gmail_id = 'g55ooo'), 'true');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (pg_temp.id('rep'), 'email', 'no-reply@m55-host.example.test', public.crm_ident_key('email', 'no-reply@m55-host.example.test'), 'seth.m55@example.test');
  perform public.gmail_ingest_message('kemi@usemingla.com', jsonb_build_object('gmail_id', 'g55ticket', 'from', 'no-reply@m55-host.example.test',
    'to', jsonb_build_array('kemi@usemingla.com'), 'subject', 'Ticket 123', 'sent_at', now() - interval '20 hours' + interval '6 minutes'));
  perform pg_temp.chk('T-7', 'a no-reply sender (the touch rules'' list) is automatic too', (select coalesce(string_agg(auto_reply::text, ','), 'not logged') from public.crm_email_log where gmail_id = 'g55ticket'), 'true');
  perform pg_temp.chk('T-7', 'still three touches with no reply', pg_temp.touches('rep'), '3/3');
  perform pg_temp.chk('T-7', 'the sender list is read', public.touches_is_auto_reply('no-reply@zoom.us', '{}')::text || '|' || public.touches_is_auto_reply('tola@lantern.test', '{}')::text
    || '|' || public.touches_is_auto_reply('tola@lantern.test', '{"auto_submitted":"no"}')::text || '|' || public.touches_is_auto_reply('tola@lantern.test', '{"precedence":"bulk"}')::text,
    'true|false|false|true');
  perform public.gmail_ingest_message('kemi@usemingla.com', jsonb_build_object('gmail_id', 'g55real', 'from', 'Rep <rep@m55-host.example.test>',
    'to', jsonb_build_array('kemi@usemingla.com'), 'subject', 'Re: Mingla', 'sent_at', now() - interval '20 hours' + interval '7 minutes'));
  perform pg_temp.chk('T-6', 'a real reply resets the count (the total stays)', pg_temp.touches('rep'), '0/3');
  perform pg_temp.mail('rep', 'outbound', 8);
  perform pg_temp.chk('T-6', 'and the next touch counts from 1', pg_temp.touches('rep'), '1/4');
  perform pg_temp.touch('rep', 'whatsapp', 'inbound', 9);
  perform pg_temp.chk('T-6', 'a WhatsApp reply resets it too', pg_temp.touches('rep'), '0/4');

  -- T-8 the 6th touch suggests Lost; never a stage change.
  perform pg_temp.card('six', 'M55 Lantern Six', 'contacted');
  for i in 1 .. 5 loop
    if i % 2 = 0 then perform pg_temp.touch('six', 'whatsapp', 'outbound', i * 10); else perform pg_temp.mail('six', 'outbound', i * 10); end if;
  end loop;
  perform pg_temp.chk('T-8', 'five touches: no suggestion', (coalesce(pg_temp.act('six')->>'action', '') <> 'suggest_lost')::text, 'true');
  perform pg_temp.touch('six', 'phone', 'outbound', 60, 'no_answer');
  perform pg_temp.chk('T-8', 'the 6th touch: the next action is "mark Lost?"', (pg_temp.act('six')->>'action') || '|' || (pg_temp.act('six')->>'title'), 'suggest_lost|No reply after 6 touches: mark Lost?');
  perform pg_temp.chk('T-8', 'the reason is prefilled', pg_temp.act('six')->'meta'->>'reason', 'No reply after 6 touches (calls, emails, WhatsApp)');
  perform pg_temp.chk('T-8', 'the stage did not change', pg_temp.stage('six'), 'contacted');
  perform pg_temp.chk('T-8', 'History says it once', pg_temp.hist('six', 'No reply after 6 touches (calls, emails, WhatsApp): Mark Lost is suggested.%'), '1');
  perform pg_temp.mail('six', 'outbound', 70);
  perform pg_temp.chk('T-8', 'a 7th touch: still a suggestion, no second History line, still Reaching out',
    pg_temp.hist('six', 'No reply after % touches (calls, emails, WhatsApp): Mark Lost is suggested.%') || '|' || pg_temp.stage('six') || '|' || (pg_temp.act('six')->>'action'), '1|contacted|suggest_lost');
  perform pg_temp.chk('T-8', 'History shows the suggestion once (its audit row names its History line, so History skips the audit row)',
    (select count(*)::text from public.admin_audit_log l join public.crm_activity a on a.id::text = l.metadata->>'activity_id'
      where l.action = 'crm.lost_suggested' and l.target_id = pg_temp.id('six')::text and a.body like 'No reply after 6 touches%'), '1');

  -- T-11 refusals.
  perform pg_temp.lk('T-11', 'a website-only person cannot decide', pg_temp.as_('web', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('six'), 'dismiss')), 'ERR:42501:%');
  perform pg_temp.lk('T-11', 'not suggested yet on another card', pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('rep'), 'confirm')), 'ERR:22023:not_suggested%');
  perform pg_temp.lk('T-11', 'a decision is confirm or dismiss', pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('six'), 'park')), 'ERR:22023:invalid_decision%');

  -- T-9 dismissal snoozes for 3 more touches.
  r := pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, %L)::text', pg_temp.id('six'), 'dismiss', 'They are travelling'));
  perform pg_temp.lk('T-9', 'dismissed: it comes back at 10 touches', r, '%"comes_back_at": 10%');
  perform pg_temp.chk('T-9', 'the suggestion is gone', (coalesce(pg_temp.act('six')->>'action', '') <> 'suggest_lost')::text, 'true');
  perform pg_temp.chk('T-9', 'History with the person and the reason', pg_temp.hist('six', 'Bayo%dismissed "Mark Lost" after 7 touches: it comes back after 10 touches with no reply. They are travelling'), '1');
  perform pg_temp.chk('T-9', 'an audit row with the person', (select admin_email from public.admin_audit_log where action = 'crm.lost_suggestion_dismissed' and target_id = pg_temp.id('six')::text), 'bayo.m55@example.test');
  perform pg_temp.mail('six', 'outbound', 80); perform pg_temp.touch('six', 'whatsapp', 'outbound', 90);
  perform pg_temp.chk('T-9', '9 touches: still snoozed', (coalesce(pg_temp.act('six')->>'action', '') <> 'suggest_lost')::text, 'true');
  perform pg_temp.mail('six', 'outbound', 100);
  perform pg_temp.chk('T-9', '10 touches: suggested again, with a new History line', (pg_temp.act('six')->>'action') || '|' || pg_temp.hist('six', 'No reply after % touches (calls, emails, WhatsApp): Mark Lost is suggested.%'), 'suggest_lost|2');

  -- T-10 confirm: Lost through the normal move, the reason prefilled.
  r := pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('six'), 'confirm'));
  perform pg_temp.lk('T-10', 'confirmed', r, '%"stage": "lost"%');
  perform pg_temp.chk('T-10', 'the card is Lost with the prefilled reason', (select stage || '|' || stage_reason from public.crm_records where id = pg_temp.id('six')), 'lost|No reply after 10 touches (calls, emails, WhatsApp)');
  perform pg_temp.chk('T-10', 'by the person (the stage move History line)', (select actor_email from public.crm_activity where record_id = pg_temp.id('six') and kind = 'stage_move' and to_stage = 'lost'), 'bayo.m55@example.test');

  -- T-6 a reply clears an open suggestion.
  perform pg_temp.card('clr', 'M55 Harmattan Clear', 'contacted');
  for i in 1 .. 6 loop perform pg_temp.mail('clr', 'outbound', i); end loop;
  perform pg_temp.chk('T-6', 'six emails: suggested', pg_temp.act('clr')->>'action', 'suggest_lost');
  perform pg_temp.touch('clr', 'phone', 'inbound', 30);
  perform pg_temp.chk('T-6', 'they called back: no suggestion', (coalesce(pg_temp.act('clr')->>'action', '') <> 'suggest_lost')::text, 'true');

  -- T-12 one open task per card (tasks on).
  update public.ops_settings set value = value || '{"tasks_on": true}'::jsonb where key = 'call_schedule';
  perform pg_temp.card('task', 'M55 Lantern Task', 'contacted');
  for i in 1 .. 6 loop perform pg_temp.mail('task', 'outbound', i); end loop;
  perform pg_temp.sync('task');
  perform pg_temp.lk('T-12', 'one open engine task, the suggestion', (select count(*)::text || '|' || min(title) from public.ops_work_cards w
     where w.engine_record_id = pg_temp.id('task') and w.status <> 'done' and w.archived_at is null), '1|No reply after 6 touches: mark Lost?%');
  perform pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('task'), 'dismiss'));
  perform pg_temp.chk('T-12', 'dismissed: at most one open task, and the suggestion''s closed as dismissed',
    ((select count(*) from public.ops_work_cards w where w.engine_record_id = pg_temp.id('task') and w.status <> 'done' and w.archived_at is null) <= 1)::text
    || '|' || (select close_reason from public.ops_work_cards w where w.engine_record_id = pg_temp.id('task') and w.status = 'done' order by w.closed_at desc limit 1),
    'true|Closed by: dismissed: it comes back after more touches with no reply');
  perform pg_temp.chk('T-12', 'no card ever has two open engine tasks',
    (select count(*)::text from (select w.engine_record_id from public.ops_work_cards w where w.engine_record_id is not null and w.status <> 'done' and w.archived_at is null
                                  group by 1 having count(*) > 1) z), '0');
  update public.ops_settings set value = value || '{"tasks_on": false}'::jsonb where key = 'call_schedule';

  -- T-13 the settings: a person with a reason, the owner, an admin or the team lead only.
  perform pg_temp.lk('T-13', 'a growth person cannot change the rules', pg_temp.as_('gro', $q$select public.touches_rules_set('{"lost_after": 5}', 'try')::text$q$), 'ERR:42501:forbidden%');
  perform pg_temp.lk('T-13', 'a reason is needed', pg_temp.as_('seth', $q$select public.touches_rules_set('{"lost_after": 5}', ' ')::text$q$), 'ERR:22023:reason_required%');
  perform pg_temp.lk('T-13', 'a bad pattern is refused', pg_temp.as_('seth', $q$select public.touches_rules_set('{"auto_reply_senders": ["(["]}', 'patterns')::text$q$), 'ERR:22023:invalid_setting%');
  perform pg_temp.lk('T-13', 'an unknown rule is refused', pg_temp.as_('seth', $q$select public.touches_rules_set('{"counting_since": "2020-01-01"}', 'try')::text$q$), 'ERR:22023:invalid_setting%');
  r := pg_temp.as_('seth', $q$select public.touches_rules_set('{"lost_after": 5}', 'Seth: five is enough')::text$q$);
  perform pg_temp.chk('T-13', 'the owner sets 5 with a reason', (r::jsonb)->'config'->>'lost_after', '5');
  perform pg_temp.chk('T-13', 'counting_since is kept', ((public.touches_rules_cfg()->>'counting_since')::timestamptz = now() - interval '1 day')::text, 'true');
  perform pg_temp.chk('T-13', 'an audit row with the reason', (select reason from public.admin_audit_log where action = 'crm.touch_rules' order by created_at desc limit 1), 'Seth: five is enough');
  perform pg_temp.card('five', 'M55 Harmattan Five', 'contacted');
  for i in 1 .. 5 loop perform pg_temp.mail('five', 'outbound', i); end loop;
  perform pg_temp.chk('T-13', 'the card reads the new count', pg_temp.act('five')->>'title', 'No reply after 5 touches: mark Lost?');
  perform pg_temp.chk('T-13', 'any CRM person reads the rules', (pg_temp.as_('gro', 'select public.touches_rules_get()::text')::jsonb)->>'can_edit', 'false');
  perform pg_temp.as_('seth', $q$select public.touches_rules_set('{"lost_after": 6}', 'back to six')::text$q$);

  -- T-14 the call schedule's park reads the same count (while the schedule is on), but never before "mark Lost?" can be
  -- seen. [TEST-MOD #4847 final gate 3 P3-F4-8] was: six emails park the card and the suggestion shows while parked (a
  -- parked card leaves the board, so nobody could reach it). Now: the suggestion comes first and the card stays; a
  -- dismissal lets the next touch park it.
  update public.ops_settings set value = value || '{"on": true, "rounds": 6}'::jsonb where key = 'call_schedule';
  perform pg_temp.card('park', 'M55 Lantern Park', 'contacted');
  for i in 1 .. 6 loop perform pg_temp.mail('park', 'outbound', i); end loop;
  perform pg_temp.chk('T-14', 'six emails do not park the card while mark Lost? is due', (select (parked_until is null)::text from public.crm_record_pipelines where record_id = pg_temp.id('park') and pipeline = 'hosts'), 'true');
  perform pg_temp.chk('T-14', 'the suggestion is the next action, on the board', (pg_temp.act('park')->>'action') || '|' || (pg_temp.act('park')->'meta'->>'parked'), 'suggest_lost|false');
  perform pg_temp.chk('T-14', 'still never Lost', pg_temp.stage('park'), 'contacted');
  perform pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, %L)::text', pg_temp.id('park'), 'dismiss', 'Still worth a try'));
  perform pg_temp.mail('park', 'outbound', 7);
  perform pg_temp.chk('T-14', 'after a dismissal the next touch parks the card (the schedule reads the touches)', (select (parked_until is not null)::text from public.crm_record_pipelines where record_id = pg_temp.id('park') and pipeline = 'hosts'), 'true');

  -- CL-1 (final gate 3 P3-F4-8): six no-answer calls (the schedule's six rounds) make "mark Lost?" the next action; the
  -- card is not parked and stays on the board. A dismissal, then one more no-answer call, parks it as before.
  perform pg_temp.card('calls', 'M55 Harmattan Calls', 'contacted');
  for i in 1 .. 6 loop perform pg_temp.touch('calls', 'phone', 'outbound', 100 + i, 'no_answer'); end loop;
  perform pg_temp.chk('CL-1', 'six no-answer calls do not park the card', (select (parked_until is null)::text || '|' || call_tries from public.crm_record_pipelines where record_id = pg_temp.id('calls') and pipeline = 'hosts'), 'true|6');
  perform pg_temp.chk('CL-1', 'mark Lost? is the next action', (pg_temp.act('calls')->>'action') || '|' || (pg_temp.act('calls')->>'title'), 'suggest_lost|No reply after 6 touches: mark Lost?');
  perform pg_temp.chk('CL-1', 'the card''s next action line says so (never "Parked after 6 calls")', (select next_action from public.crm_records where id = pg_temp.id('calls')), 'No reply after 6 touches: mark Lost?');
  perform pg_temp.chk('CL-1', 'never Lost by itself', pg_temp.stage('calls'), 'contacted');
  perform pg_temp.as_('bayo', format('select public.touches_lost_decide(%L::uuid, %L, null)::text', pg_temp.id('calls'), 'dismiss'));
  perform pg_temp.touch('calls', 'phone', 'outbound', 120, 'no_answer');
  perform pg_temp.chk('CL-1', 'after a dismissal the next no-answer call parks it', (select (parked_until is not null)::text from public.crm_record_pipelines where record_id = pg_temp.id('calls') and pipeline = 'hosts'), 'true');
  perform pg_temp.chk('CL-1', 'the parked line names the calls', ((select next_action from public.crm_records where id = pg_temp.id('calls')) like 'Parked after 7 calls with no answer%')::text, 'true');
  update public.ops_settings set value = value || '{"on": false}'::jsonb where key = 'call_schedule';

  -- The card line.
  j := pg_temp.as_('gro', format('select public.touches_card(%L::uuid)::text', pg_temp.id('rep')))::jsonb;
  perform pg_temp.chk('LINE', 'touches, total, last channel and the threshold', (j->>'touches') || '|' || (j->>'total') || '|' || (j->>'last_channel') || '|' || (j->>'threshold'), '0|4|email|6');
  perform pg_temp.lk('LINE', 'a website-only person cannot read it', pg_temp.as_('web', format('select public.touches_card(%L::uuid)::text', pg_temp.id('rep'))), 'ERR:42501:%');
  perform pg_temp.lk('LINE', 'anon cannot run the counter', (select case when has_function_privilege('anon', 'public.touches_summary(uuid,timestamptz)', 'EXECUTE') then 'yes' else 'no' end), 'no');
  perform pg_temp.chk('LINE', 'people cannot run the counter or the apply step directly',
    has_function_privilege('authenticated', 'public.touches_summary(uuid,timestamptz)', 'EXECUTE')::text || '|'
    || has_function_privilege('authenticated', 'public.touches_apply(uuid,boolean,boolean,text)', 'EXECUTE')::text, 'false|false');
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
  if v_all < 80 then raise exception '#4847 M55 demo outcomes and touches implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M55 demo outcomes and touches implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M55 demo outcomes and touches implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
