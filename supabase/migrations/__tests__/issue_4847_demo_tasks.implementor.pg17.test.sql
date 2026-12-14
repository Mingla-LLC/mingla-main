-- Issue #4847 M28 (demo tasks: one Work card, on the board and on the host card) --
-- implementor suite for 20290115074847_issue_4847_m28_demo_tasks.sql on the fully replayed
-- PG17 schema. Everything is rolled back. Fixtures use the demo brands (Harmattan, Lantern)
-- and +234 000 numbers only.
--
-- MINGLA-INVARIANT: I-DEMO-TASK-ONE-CARD-TWO-PLACES | issue #4847 | issue_4847_demo_task_apply links a demo's Work card to the booking's host card, so the host card's Tasks and plans lists the same card.
-- MINGLA-INVARIANT: I-DEMO-TASK-NO-DEMO-STEP-ALERT | issue #4847 | crm_4847_demo_steps_sync raises no 'demo_step' alert; the demo's tasks are Work cards.
--
--   PEOPLE   a linked booking: the host card's main owner owns, its other owners watch; no
--            host card: whoever took the call owns, Seth watches; nobody: Kunle owns, Seth
--            watches; the host card's owners change and the open task follows.
--   TITLE    "Confirm new demo · <venue> · Wed 6 Mar, 3:30 pm" and "Reconfirm demo · <venue> ·
--            3:30 pm" in the team's time zone (not UTC); Done when has no name in it.
--   TIMING   the reconfirm appears 2 hours before the call (its action is due then) and is
--            due the day of 1 hour before; a reschedule moves and retitles it.
--   CANCEL   a cancel closes both tasks with "The demo was cancelled."
--   LINK     a demo booked with no host card is on the board only; linking it later attaches
--            the task to that host card (its Tasks and plans) and its people re-resolve;
--            unlinking takes it off again.
--   OUTCOME  closing asks how it went: ops_work_demo_outcome writes the host card's History
--            in plain words; refused while the task is open, for a non-demo card, for a bad
--            choice and for an agent; anon cannot call it.
--   ALERTS   no 'demo_step' alert is raised for any of it; the host's Confirm by email closes
--            "Confirm new demo".
--   READS    ops_work_get and crm_record_work carry the demo (step, call time, host card).
--   RETIRED  the two demo-step system automations are named Retired and refuse edits; the P7
--            demo move moves nothing.
--
-- FAILS-ON-REVERT: without M28 a booking makes no Work card (PEOPLE fails at the first check)
-- and crm_4847_demo_steps_sync raises demo_step alerts (ALERTS fails).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c280-000000000001', 'seth.m284847@test.local'),
  ('tao',  '48470000-0000-4000-c280-000000000002', 'tao.m284847@test.local'),
  ('kemi', '48470000-0000-4000-c280-000000000003', 'kemi.m284847@test.local'),
  ('bola', '48470000-0000-4000-c280-000000000004', 'bola.m284847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.m284847@test.local', 'owner', 'active', now());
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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'close_work', pg_current_xact_id(), clock_timestamp());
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

-- A host card with owners (the first is the main owner).
create function pg_temp.card(p_k text, p_name text, p_owners text[]) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb;
begin
  v_f := jsonb_build_object('name', p_name, 'icp', 'event_organizer', 'owners', to_jsonb(p_owners),
           'identifiers', jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', '+2340002848' || lpad((length(p_k))::text, 3, '0'))));
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', 'hosts', v_f, 'seth.m284847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  perform pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
  update public.crm_record_owners set is_main = false where record_id = pg_temp.id(p_k);
  update public.crm_record_owners set is_main = true where record_id = pg_temp.id(p_k) and owner_email = p_owners[1];
  return pg_temp.id(p_k);
end;
$fn$;
-- A Host demo booking (the scheduler writes these in production), started like the scheduler does.
create function pg_temp.booking(p_k text, p_venue text, p_call timestamptz) returns uuid
language plpgsql as $fn$
declare v_id uuid;
begin
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, phone_e164, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone)
  values ('m284847:' || p_k, 'host', 'events', 'Booker ' || p_k, p_k || '@m284847.test', p_venue, '+234000284800' || length(p_k), 'instagram',
          'https://instagram.com/m284847', p_call, 'booked', 'host-demo', 'Africa/Lagos')
  returning id into v_id;
  perform public.booking_lifecycle_start('m284847:' || p_k);
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.card_of(p_booking uuid, p_kind text) returns uuid
language sql as $fn$ select card_id from public.booking_work_actions where booking_id = p_booking and automation_kind = p_kind $fn$;
create function pg_temp.people(p_card uuid) returns text
language sql as $fn$
  select coalesce((select string_agg(email, ',' order by email) from public.ops_work_people where card_id = p_card and role = 'owner'), '') || '|' ||
         coalesce((select string_agg(email, ',' order by email) from public.ops_work_people where card_id = p_card and role = 'watcher'), '')
$fn$;
create function pg_temp.host_links(p_card uuid) returns text
language sql as $fn$
  select coalesce(string_agg(r.name, ',' order by r.name), 'none') from public.ops_work_links l join public.crm_records r on r.id = l.target_id
   where l.card_id = p_card and l.kind = 'host'
$fn$;
-- A person closes the task (the watcher's confirm, as ops_work_confirm marks it).
create function pg_temp.close_card(p_card uuid) returns void
language sql as $fn$
  select set_config('ops.review_confirmed', p_card::text, true);
  update public.ops_work_cards w set status = 'done',
         status_id = coalesce((select s.id from public.ops_work_statuses s where s.grp = 'done' and s.archived_at is null order by s.position limit 1), w.status_id),
         close_kind = 'done', close_reason = 'test', result = 'test', closed_at = now(), closed_by = 'tao.m284847@test.local', closed_via = null
   where w.id = p_card
$fn$;

-- The team works in New York time for this suite (the Host demo scheduler's zone).
update public.booking_scheduler_profiles set time_zone = 'America/New_York' where key = 'host-demo';
do $t$
begin
  perform pg_temp.card('lantern', 'Lantern Room M28', array['tao.m284847@test.local', 'kemi.m284847@test.local']);
  perform pg_temp.card('harmattan', 'Harmattan Club M28', array['bola.m284847@test.local']);
end;
$t$;

-- ───────────────────────────── PEOPLE, LINK, TITLE ─────────────────────────────
do $t$
declare v text; v_b uuid; v_c uuid; v_alerts integer := (select count(*) from public.crm_alerts where kind = 'demo_step');
begin
  -- Booked with no host card: the task is on the board only, Kunle owns, Seth watches.
  v_b := pg_temp.booking('link', 'Lantern Rooftop M28', timestamptz '2030-03-06 20:30:00+00');
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  perform pg_temp.chk('PEOPLE', 'a booking makes its "Confirm new demo" Work card at once', (v_c is not null)::text, 'true');
  perform pg_temp.chk('PEOPLE', 'nobody has the call and no host card: Kunle owns, Seth watches',
    pg_temp.people(v_c), 'kunle@usemingla.com|seth@usemingla.com');
  perform pg_temp.chk('LINK', 'with no host card it is linked to the booking only',
    (select string_agg(kind, ',' order by kind) from public.ops_work_links where card_id = v_c), 'booking');
  perform pg_temp.chk('TITLE', 'the confirm title is in the team''s time (3:30 pm New York, not 20:30 UTC)',
    (select title from public.ops_work_cards where id = v_c), 'Confirm new demo · Lantern Rooftop M28 · Wed 6 Mar, 3:30 pm');
  perform pg_temp.chk('TITLE', 'Done when is plain and names nobody; nobody has the call yet',
    (select done_means from public.ops_work_cards where id = v_c),
    'You reached them and they''re still coming. Nobody has taken this call yet — pick it up in Calendar.');
  perform pg_temp.chk('TITLE', 'the instructions never hard-code a teammate and give the team time',
    (select (instructions not ilike '%kunle%' and instructions like '%Wednesday 6 Mar at 3:30 pm (New York time)%')::text from public.ops_work_cards where id = v_c), 'true');
  perform pg_temp.chk('TIMING', 'the reconfirm is not made yet: it is due 2 hours before the call',
    (select (card_id is null)::text || '|' || (due_at = timestamptz '2030-03-06 18:30:00+00')::text from public.booking_work_actions
      where booking_id = v_b and automation_kind = 'one_hour_confirmation'), 'true|true');

  -- Linked later (a person picks the host card): the same card attaches and its people re-resolve.
  v := pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('lantern'), 'picked'));
  if v like 'ERR:%' then raise exception 'link failed: %', v; end if;
  perform pg_temp.chk('LINK', 'linking the booking attaches the same task to the host card',
    pg_temp.host_links(v_c), 'Lantern Room M28');
  perform pg_temp.chk('PEOPLE', 'the host card''s main owner owns it, its other owner watches (Seth drops off)',
    pg_temp.people(v_c), 'tao.m284847@test.local|kemi.m284847@test.local');
  perform pg_temp.chk('LINK', 'the host card''s Tasks and plans lists that card (crm_record_work), with its demo',
    (select (c->>'id') || '|' || (c->'demo'->>'step') || '|' || (c->'demo'->>'time_label')
       from jsonb_array_elements((pg_temp.person('tao', format('select public.crm_record_work(%L::uuid)::text', pg_temp.id('lantern')))::jsonb)->'cards') c
      where (c->>'id')::uuid = v_c), v_c || '|confirm|3:30 pm');
  perform pg_temp.chk('READS', 'the card detail carries the demo and its host card (ops_work_get)',
    (select (j->'demo'->>'step') || '|' || (j->'demo'->'record'->>'name') || '|' || (j->'demo'->>'can_link')
       from (select pg_temp.person('tao', format('select public.ops_work_get(%L::uuid)::text', v_c))::jsonb j) x),
    'confirm|Lantern Room M28|false');

  -- The host card's owners change: the open task follows.
  delete from public.crm_record_owners where record_id = pg_temp.id('lantern') and owner_email = 'tao.m284847@test.local';
  perform pg_temp.chk('PEOPLE', 'the main owner leaves the host card: the next owner owns the task, Seth watches',
    pg_temp.people(v_c), 'kemi.m284847@test.local|seth@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline)
  values (pg_temp.id('lantern'), 'tao.m284847@test.local', 'seth.m284847@test.local', 'hosts');
  perform pg_temp.chk('PEOPLE', 'an owner added to the host card watches the task',
    pg_temp.people(v_c), 'kemi.m284847@test.local|tao.m284847@test.local');
  -- A watcher added by hand stays through a re-resolve.
  perform public.ops_people_set(v_c, array['kemi.m284847@test.local'], array['tao.m284847@test.local', 'bola.m284847@test.local'], 'system@usemingla.com', null);
  update public.crm_record_owners set is_main = false where record_id = pg_temp.id('lantern');
  update public.crm_record_owners set is_main = true where record_id = pg_temp.id('lantern') and owner_email = 'tao.m284847@test.local';
  perform pg_temp.chk('PEOPLE', 'a new main owner takes it; the watcher added by hand stays',
    pg_temp.people(v_c), 'tao.m284847@test.local|bola.m284847@test.local,kemi.m284847@test.local');

  -- Unlinked: off the host card, people fall back.
  v := pg_temp.person('tao', format('select public.crm_demo_unlink(%L::uuid)::text', v_b));
  if v like 'ERR:%' then raise exception 'unlink failed: %', v; end if;
  perform pg_temp.chk('LINK', 'unlinking takes the task off the host card (it stays on the board)',
    pg_temp.host_links(v_c) || '|' || (select status from public.ops_work_cards where id = v_c), 'none|todo');
  perform pg_temp.chk('PEOPLE', 'unlinked: Kunle owns again; the hand-added watcher stays',
    pg_temp.people(v_c), 'kunle@usemingla.com|bola.m284847@test.local');
  perform pg_temp.chk('READS', 'an unlinked demo task offers Link to a host card (can_link)',
    (pg_temp.person('tao', format('select public.ops_work_get(%L::uuid)::text', v_c))::jsonb)->'demo'->>'can_link', 'true');

  -- Whoever took the call owns a task with no host card.
  v_b := pg_temp.booking('taken', 'Harmattan Pop-up M28', timestamptz '2030-03-07 15:00:00+00');
  update public.book_call_leads set assigned_to = 'kemi.m284847@test.local' where id = v_b;
  perform public.issue_4743_booking_cards_follow(v_b, null, 'kemi.m284847@test.local');
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  perform pg_temp.chk('PEOPLE', 'no host card: whoever took the call owns it, Seth watches',
    pg_temp.people(v_c), 'kemi.m284847@test.local|seth@usemingla.com');
  perform pg_temp.chk('TITLE', 'once someone has the call, Done when drops the pick-up line',
    (select done_means from public.ops_work_cards where id = v_c), 'You reached them and they''re still coming.');
  -- Linked to a card whose owner is someone else: the card owner owns, the call taker watches.
  v := pg_temp.person('bola', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('harmattan'), 'picked'));
  if v like 'ERR:%' then raise exception 'link failed: %', v; end if;
  perform pg_temp.chk('PEOPLE', 'linked: the host card owner owns it, the person taking the call watches',
    pg_temp.people(v_c), 'bola.m284847@test.local|kemi.m284847@test.local');

  perform pg_temp.chk('ALERTS', 'no demo_step alert was raised for any of it',
    ((select count(*) from public.crm_alerts where kind = 'demo_step') - v_alerts)::text, '0');
end;
$t$;

-- ───────────────────────────── TIMING, RESCHEDULE, CANCEL ─────────────────────────────
do $t$
declare v_b uuid; v_c uuid; v_h uuid; v_hc uuid; v_call timestamptz; v_want text;
begin
  v_b := pg_temp.booking('soon', 'Lantern Terrace M28', now() + interval '3 days');
  perform pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('lantern'), 'picked'));
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  select id into v_h from public.booking_work_actions where booking_id = v_b and automation_kind = 'one_hour_confirmation';
  perform public.booking_work_claim(30);
  perform pg_temp.chk('TIMING', '3 days ahead the reconfirm is not on the board yet',
    (select (card_id is null)::text || ':' || state from public.booking_work_actions where id = v_h), 'true:pending');
  -- The call moves to 90 minutes from now: the reconfirm is due (2 hours before) and is made.
  v_call := date_trunc('minute', now()) + interval '90 minutes';
  update public.book_call_leads set call_at = v_call, status = 'moved' where id = v_b;
  perform pg_temp.chk('TIMING', 'a move re-times the reconfirm to 2 hours before the new time',
    (select (due_at = v_call - interval '2 hours')::text from public.booking_work_actions where id = v_h), 'true');
  perform public.booking_work_finish(x::uuid) from jsonb_array_elements_text(public.booking_work_claim(30)) j(x) where x::uuid = v_h;
  v_hc := pg_temp.card_of(v_b, 'one_hour_confirmation');
  perform pg_temp.chk('TIMING', 'within 2 hours of the call the "Reconfirm demo" card is made', (v_hc is not null)::text, 'true');
  v_want := 'Reconfirm demo · Lantern Terrace M28 · ' || to_char(v_call at time zone 'America/New_York', 'FMHH12:MI am');
  perform pg_temp.chk('TITLE', 'the reconfirm title carries the call time in team time',
    (select title from public.ops_work_cards where id = v_hc), v_want);
  perform pg_temp.chk('TIMING', 'it is due the day of 1 hour before the call (team time)',
    (select due_on::text from public.ops_work_cards where id = v_hc), ((v_call - interval '1 hour') at time zone 'America/New_York')::date::text);
  perform pg_temp.chk('LINK', 'the reconfirm is on the host card and the board too, with the same people',
    pg_temp.host_links(v_hc) || '|' || pg_temp.people(v_hc), 'Lantern Room M28|' || pg_temp.people(v_c));

  -- Reschedule: both tasks move and are retitled.
  update public.book_call_leads set call_at = v_call + interval '1 day 30 minutes' where id = v_b;
  perform pg_temp.chk('TIMING', 'a reschedule retitles the reconfirm with the new time',
    (select title from public.ops_work_cards where id = v_hc),
    'Reconfirm demo · Lantern Terrace M28 · ' || to_char((v_call + interval '1 day 30 minutes') at time zone 'America/New_York', 'FMHH12:MI am'));
  perform pg_temp.chk('TIMING', 'and moves its due date',
    (select due_on::text from public.ops_work_cards where id = v_hc),
    ((v_call + interval '1 day 30 minutes' - interval '1 hour') at time zone 'America/New_York')::date::text);
  perform pg_temp.chk('TIMING', 'the confirm task shows the new day and time too',
    (select title from public.ops_work_cards where id = v_c),
    'Confirm new demo · Lantern Terrace M28 · ' || to_char((v_call + interval '1 day 30 minutes') at time zone 'America/New_York', 'Dy FMDD Mon, FMHH12:MI am'));
  perform pg_temp.chk('TIMING', 'the card''s history says the demo moved',
    (select count(*)::text from public.ops_work_events where card_id = v_hc and body = 'The demo moved; this task moved with it.'), '1');

  -- Cancelled: both close by themselves, with the reason.
  update public.book_call_leads set status = 'cancelled' where id = v_b;
  perform pg_temp.chk('CANCEL', 'a cancel closes both tasks with "The demo was cancelled."',
    (select string_agg(status || ':' || close_reason, ',' order by number) from public.ops_work_cards where id in (v_c, v_hc)),
    'done:The demo was cancelled.,done:The demo was cancelled.');
end;
$t$;

-- ───────────────────────────── OUTCOME and the email Confirm ─────────────────────────────
do $t$
declare v text; v_b uuid; v_c uuid; v_other uuid;
begin
  v_b := pg_temp.booking('out', 'Harmattan Garden M28', now() + interval '4 days');
  perform pg_temp.person('bola', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b, pg_temp.id('harmattan'), 'picked'));
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  perform pg_temp.lk('OUTCOME', 'refused while the task is still open',
    pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_c, 'confirmed')), 'ERR:22023:not_closed:%');
  perform pg_temp.close_card(v_c);
  perform pg_temp.lk('OUTCOME', 'a choice that is not Confirmed, Moved or No answer is refused',
    pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_c, 'maybe')), 'ERR:22023:invalid_arguments:%');
  perform pg_temp.lk('OUTCOME', 'an agent cannot say how it went',
    pg_temp.agent('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_c, 'confirmed')), 'ERR:42501:needs_a_person:%');
  v := pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_c, 'confirmed'));
  perform pg_temp.chk('OUTCOME', 'Confirmed: the host card''s History says so in plain words',
    (select body || '|' || actor_email from public.crm_activity where record_id = pg_temp.id('harmattan') order by created_at desc, id desc limit 1),
    'Confirmed the new demo: they''re still coming.|bola.m284847@test.local');
  perform pg_temp.chk('OUTCOME', 'saying it again writes nothing new',
    (pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_c, 'confirmed'))::jsonb->>'already') || '|' ||
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and body like 'Confirmed the new demo%'), 'true|1');
  -- The reconfirm, with no answer.
  update public.book_call_leads set call_at = date_trunc('minute', now()) + interval '100 minutes', status = 'moved' where id = v_b;
  perform public.booking_work_finish(x::uuid) from jsonb_array_elements_text(public.booking_work_claim(30)) j(x);
  perform pg_temp.close_card(pg_temp.card_of(v_b, 'one_hour_confirmation'));
  v := pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', pg_temp.card_of(v_b, 'one_hour_confirmation'), 'no_answer'));
  perform pg_temp.chk('OUTCOME', 'No answer on the reconfirm: History says so',
    ((v::jsonb)->>'words') || '|' || (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and body = 'Tried to reconfirm the demo: no answer.'),
    'Tried to reconfirm the demo: no answer.|1');
  -- Not a demo task.
  select id into v_other from public.ops_work_cards where id not in (select card_id from public.booking_work_actions where card_id is not null) limit 1;
  if v_other is not null then
    perform pg_temp.lk('OUTCOME', 'a card that is not a demo task is refused',
      pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', v_other, 'confirmed')), 'ERR:22023:not_a_demo_task:%');
  else
    perform pg_temp.lk('OUTCOME', 'a card that is not a demo task is refused',
      pg_temp.person('bola', format('select public.ops_work_demo_outcome(%L::uuid, %L)::text', gen_random_uuid(), 'confirmed')), 'ERR:22023:not_a_demo_task:%');
  end if;

  -- The host presses Confirm in a reminder email: "Confirm new demo" closes by itself, no alert.
  v_b := pg_temp.booking('mail', 'Lantern Loft M28', now() + interval '5 days');
  v_c := pg_temp.card_of(v_b, 'booking_confirmation');
  update public.book_call_leads set host_confirmed_at = now() where id = v_b;
  perform public.crm_4847_demo_steps_sync(v_b);
  perform pg_temp.chk('ALERTS', 'the host''s Confirm by email closes "Confirm new demo"',
    (select status || ':' || close_reason from public.ops_work_cards where id = v_c), 'done:They confirmed the demo from the reminder email.');
  perform pg_temp.chk('ALERTS', 'and still no demo_step alert exists for these bookings',
    (select count(*)::text from public.crm_alerts a where a.kind = 'demo_step' and a.cleared_at is null
      and (a.meta->>'booking_id')::uuid in (select id from public.book_call_leads where booking_key like 'm284847:%')), '0');
end;
$t$;

-- ───────────────────────────── RETIRED and GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('RETIRED', 'the two demo-step system automations are named Retired',
    (select string_agg(name, ' / ' order by system_key) from public.automations where system_key in ('booking_confirmation', 'one_hour_confirmation')),
    'Retired: Confirm new demo is a Work card now / Retired: Reconfirm demo is a Work card now');
  perform pg_temp.lk('RETIRED', 'and refuse edits',
    pg_temp.person('tao', $q$select public.automation_system_save('one_hour_confirmation', '{"title":"Call them"}', NULL, 'New words please')::text$q$),
    'ERR:22023:retired:%');
  perform pg_temp.chk('RETIRED', 'the P7 demo move moves nothing',
    (pg_temp.person('seth', 'select public.crm_4847_move_demo_cards(false)::text')::jsonb->>'retired') || '|' ||
    (pg_temp.person('seth', 'select public.crm_4847_move_demo_cards(false)::text')::jsonb->>'moved'), 'true|0');
  perform pg_temp.chk('GRANTS', 'ops_work_demo_outcome: signed-in people yes, anon no',
    has_function_privilege('authenticated', 'public.ops_work_demo_outcome(uuid,text)', 'execute')::text || '|' ||
    has_function_privilege('anon', 'public.ops_work_demo_outcome(uuid,text)', 'execute')::text, 'true|false');
  perform pg_temp.chk('GRANTS', 'the demo task helpers are the server''s only',
    (select string_agg(p.proname, ',' order by p.proname) from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname like 'issue_4847_demo%'
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), null);
  perform pg_temp.chk('GRANTS', 'every new definer function pins its search_path',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef and (p.proname like 'issue_4847_demo%' or p.proname = 'ops_work_demo_outcome')
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)), 'none');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 40 then raise exception 'ISSUE-4847 M28 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 M28 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 M28 PASS: % checks', v_n;
end;
$t$;

rollback;
