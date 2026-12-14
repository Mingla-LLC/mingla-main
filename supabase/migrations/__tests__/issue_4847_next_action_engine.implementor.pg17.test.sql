-- Issue #4847 M41 (the next-action engine) -- implementor suite for
-- 20290115204847_issue_4847_m41_next_action_engine.sql on the replayed PG17 schema. Everything is rolled
-- back. Fake people (example.test), the demo brands' names only (Harmattan, Lantern).
--
-- MINGLA-INVARIANT: I-NEXT-ACTION-ONE-OPEN-TASK-PER-CARD | issue #4847 | at most one open engine Work card per host card; a changed action closes the old card with its reason first.
-- MINGLA-INVARIANT: I-NEXT-ACTION-ENGINE-TASK-CLOSES-BY-CONDITION | issue #4847 | an engine Work card is never closed, archived or deleted by hand.
-- MINGLA-INVARIANT: I-NEXT-ACTION-STAGE-MOVES-ON-PROOF | issue #4847 | the engine moves a stage only through the proof guard, with the proof in History.
--
--   RULES    per stage: call round (grade first, new A-lead within the hour), answer (Replied), book or
--            link (Demo booked, no booking), log the demo (2 h after), send setup (Demo held, 18:00),
--            first event (Onboarded), assign (no owner), parked (no action), lost (no row), an open alert wins.
--   TASKS    tasks off: the row, no Work card; on: one Work card, linked to the host card, owned by the
--            card's owner, History "Task made"; a second sync makes no duplicate.
--   CLOSE    a logged call closes the round with "call logged (no answer)" and opens round 2; History
--            "Task closed by itself"; still one open card; a stage change closes as No longer needed.
--   GUARD    an engine card cannot be closed, archived or deleted by hand (and an engine close can).
--   PROOF    a linked booking moves to Demo booked; outcome Yes moves to Demo held with "On proof:" and
--            makes "Send setup request"; the setup request sent moves to Setting up and closes the task
--            with "setup request sent by email"; a no-show goes back to Reaching out with "Rebook the demo".
--   PERSON   push needs a reason and a later time, moves the due and the card's day, History; hand-to
--            changes the task's owner; an agent cannot push.
--   NEXT UP  four boxes in order; mine / team; Team's Needs an owner has the unowned card; a person's
--            Needs a date has the undated round; Work cards with a date show in Team too.
--   READS    crm_next_action_get, crm_next_actions_board (marks and column counts), crm_record_work
--            (auto), ops_card_lite (auto). anon is refused; people cannot read the table.
--
-- FAILS-ON-REVERT: without M41 crm_next_action_sync does not exist and RULES fails at the first check.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474100-0000-4000-c000-000000000001', 'seth.m41@example.test'),
  ('bayo', '48474100-0000-4000-c000-000000000002', 'bayo.m41@example.test'),
  ('chidi', '48474100-0000-4000-c000-000000000003', 'chidi.m41@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at)
  select email, case when who = 'seth' then 'owner' else 'admin' end, 'active', now() from tx_people;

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
create function pg_temp.try(p_sql text) returns text
language plpgsql as $fn$
begin
  begin
    execute p_sql;
    return 'OK';
  exception when others then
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
-- A host card in a stage, with a main owner (or none).
create function pg_temp.card(p_k text, p_name text, p_stage text, p_owner text, p_due date default null, p_grade text default 'B') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into tx_ids (k, id) values (p_k, v_id);
  -- Demo booked and Onboarded need a demo to enter: the card is written whole, like a restore (M18).
  perform set_config('mingla.crm4847_review_restore', case when p_stage in ('meeting', 'onboarded') then 'on' else '' end, true);
  insert into public.crm_records (id, pipeline, name, stage, stage_reason, due_on, created_by, updated_by)
  values (v_id, 'hosts', p_name, case when p_stage in ('meeting', 'onboarded') then 'contacted' else p_stage end,
          case when p_stage in ('lost', 'passed') then 'Not a fit' end, p_due, 'seth.m41@example.test', 'seth.m41@example.test');
  if p_stage in ('meeting', 'onboarded') then
    update public.crm_records set demo_rule_exempt_at = now() where id = v_id;
    update public.crm_records set stage = p_stage where id = v_id;
  end if;
  perform set_config('mingla.crm4847_review_restore', '', true);
  update public.crm_record_pipelines set grade = p_grade, grade_source = case when p_grade is not null then 'score' end, joined_at = now() - interval '3 days'
   where record_id = v_id and pipeline = 'hosts';
  if p_owner is not null then
    insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline, is_main)
    values (v_id, (select email from tx_people where who = p_owner), 'seth.m41@example.test', 'hosts', true);
  end if;
  return v_id;
end;
$fn$;
create function pg_temp.act(p_k text) returns jsonb language sql as $fn$
  select to_jsonb(n) from public.crm_next_actions n where n.record_id = pg_temp.id(p_k)
$fn$;
create function pg_temp.sync(p_k text) returns jsonb language sql as $fn$ select public.crm_next_action_sync(pg_temp.id(p_k)) $fn$;
create function pg_temp.open_cards(p_k text) returns text language sql as $fn$
  select count(*)::text from public.ops_work_cards w where w.engine_record_id = pg_temp.id(p_k) and w.status <> 'done' and w.archived_at is null
$fn$;
create function pg_temp.hist(p_k text, p_like text) returns text language sql as $fn$
  select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id(p_k) and a.body like p_like
$fn$;
create function pg_temp.booking(p_k text, p_call timestamptz) returns uuid
language plpgsql as $fn$
declare v uuid;
begin
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone)
  values ('m41:' || p_k, 'host', 'events', 'Booker ' || p_k, p_k || '@m41.example.test', 'Lantern Room', 'instagram', 'https://instagram.com/m41', p_call, 'booked', 'host-demo', 'Africa/Lagos')
  returning id into v;
  insert into tx_ids (k, id) values ('bk_' || p_k, v);
  return v;
end;
$fn$;

update public.ops_settings set value = value || '{"tasks_on": false}'::jsonb where key = 'call_schedule';

-- ───────────────────────────── RULES ─────────────────────────────
do $t$
declare j jsonb;
begin
  perform pg_temp.card('pro', 'M41 Harmattan Prospect', 'prospect', 'bayo', (now() at time zone 'Africa/Lagos')::date + 1, null);
  perform pg_temp.card('con', 'M41 Lantern Contacted', 'contacted', 'bayo', (now() at time zone 'Africa/Lagos')::date - 2);
  perform pg_temp.card('alead', 'M41 Harmattan A lead', 'prospect', 'chidi', null, 'A');
  perform pg_temp.card('rep', 'M41 Lantern Replied', 'replied', 'bayo');
  perform pg_temp.card('mtg', 'M41 Harmattan Booked', 'meeting', 'bayo');
  perform pg_temp.card('held', 'M41 Lantern Held', 'demo_held', 'bayo');
  perform pg_temp.card('onb', 'M41 Harmattan Onboarded', 'onboarded', 'chidi');
  perform pg_temp.card('nobody', 'M41 Lantern Nobody', 'contacted', null);
  perform pg_temp.card('park', 'M41 Harmattan Parked', 'contacted', 'bayo');
  perform pg_temp.card('lost', 'M41 Lantern Lost', 'lost', 'bayo');
  update public.crm_record_pipelines set parked_until = current_date + 30, parked_reason = 'later', parked_at = now(), parked_by = 'seth.m41@example.test'
   where record_id = pg_temp.id('park');

  j := pg_temp.sync('pro');
  perform pg_temp.chk('RULES', 'an ungraded prospect: call round 1 of 6, grade first', j->>'title', 'Call round 1 of 6 · grade first');
  perform pg_temp.chk('RULES', 'its verb is grade', j->>'verb', 'grade');
  perform pg_temp.chk('RULES', 'due on the schedule''s date at 17:00 in the card''s zone', (j->>'due_at')::timestamptz::text,
    public.crm_engine_at((now() at time zone 'Africa/Lagos')::date + 1, time '17:00', 'Africa/Lagos')::text);
  perform pg_temp.chk('RULES', 'the owner is the card''s main owner', j->>'owner_email', 'bayo.m41@example.test');
  j := pg_temp.sync('con');
  perform pg_temp.chk('RULES', 'a graded contacted card: call round 1 of 6, verb call', (j->>'title') || '|' || (j->>'verb'), 'Call round 1 of 6|call');
  j := pg_temp.sync('alead');
  perform pg_temp.chk('RULES', 'a new A-lead never called is due within the hour of arriving', (j->>'title'), 'Call round 1 of 6 · new A-lead');
  perform pg_temp.chk('RULES', 'its due is joined + 1 hour (no date set)', ((j->>'due_at')::timestamptz <= now()  - interval '3 days' + interval '1 hour' + interval '1 minute')::text, 'true');
  j := pg_temp.sync('rep');
  perform pg_temp.chk('RULES', 'Replied: answer them and book the demo', (j->>'action') || '|' || (j->>'title'), 'answer|Answer them and book the demo');
  perform pg_temp.chk('RULES', 'due 1 working day after', ((j->>'due_at')::timestamptz > now() - interval '3 days')::text, 'true');
  j := pg_temp.sync('mtg');
  perform pg_temp.chk('RULES', 'Demo booked with no booking: book or link it', j->>'action', 'link_demo');
  j := pg_temp.sync('held');
  perform pg_temp.chk('RULES', 'Demo held: Send setup request', (j->>'action') || '|' || (j->>'title') || '|' || (j->>'verb'), 'send_setup|Send setup request|send_setup');
  perform pg_temp.chk('RULES', 'due at 18:00 in the card''s zone', to_char((j->>'due_at')::timestamptz at time zone 'Africa/Lagos', 'HH24:MI'), '18:00');
  j := pg_temp.sync('onb');
  perform pg_temp.chk('RULES', 'Onboarded: Get the first event live', j->>'action', 'first_event');
  j := pg_temp.sync('nobody');
  perform pg_temp.chk('RULES', 'no owner: Assign it, due from when it started', (j->>'action') || '|' || coalesce(j->>'owner_email', 'none') || '|' || ((j->>'due_at') is not null)::text, 'assign|none|true');
  j := pg_temp.sync('park');
  perform pg_temp.chk('RULES', 'parked: no action', j->>'action', 'parked');
  perform pg_temp.chk('RULES', 'lost: no row at all', coalesce(pg_temp.sync('lost')::text, 'null') || '|' || (select count(*)::text from public.crm_next_actions where record_id = pg_temp.id('lost')), 'null|0');
  -- An open alert is the action while it is open.
  perform public.crm_4847_alert_raise(pg_temp.id('rep'), 'hosts', 'follow_up', 'Reply on WhatsApp: M41 Lantern Replied', now(), 'm41:wa:rep', '{"verb":"whatsapp"}'::jsonb);
  perform pg_temp.chk('RULES', 'an open alert wins (They replied)', pg_temp.act('rep')->>'action', 'alert');
  perform public.crm_4847_alert_clear(pg_temp.id('rep'), 'hosts', array['follow_up'], 'bayo.m41@example.test', 'Got back in touch (whatsapp).');
  perform pg_temp.chk('RULES', 'cleared: back to the stage''s action', pg_temp.act('rep')->>'action', 'answer');
  perform pg_temp.chk('RULES', 'tasks off: no Work card is made', pg_temp.open_cards('con'), '0');
end;
$t$;

-- ───────────────────────────── TASKS and CLOSE ─────────────────────────────
update public.ops_settings set value = value || '{"tasks_on": true}'::jsonb where key = 'call_schedule';
do $t$
declare j jsonb; v_card uuid; v_card2 uuid;
begin
  j := pg_temp.sync('con');
  v_card := (j->>'card_id')::uuid;
  perform pg_temp.chk('TASKS', 'tasks on: one Work card for the overdue round', pg_temp.open_cards('con'), '1');
  perform pg_temp.chk('TASKS', 'the card is titled with the action and the host', (select title from public.ops_work_cards where id = v_card), 'Call round 1 of 6 · M41 Lantern Contacted');
  perform pg_temp.chk('TASKS', 'linked to the host card', (select count(*)::text from public.ops_work_links where card_id = v_card and kind = 'host' and target_id = pg_temp.id('con')), '1');
  perform pg_temp.chk('TASKS', 'owned by the card''s owner', (select string_agg(email, ',') from public.ops_work_people where card_id = v_card and role = 'owner'), 'bayo.m41@example.test');
  perform pg_temp.chk('TASKS', 'and watched by someone else (every open Work card has an owner and a watcher)',
    (select count(*)::text from public.ops_work_people where card_id = v_card and role = 'watcher' and email <> 'bayo.m41@example.test'), '1');
  perform pg_temp.chk('TASKS', 'History says the task was made', pg_temp.hist('con', 'Task made: Call round 1 of 6, due %'), '1');
  perform pg_temp.sync('con'); perform pg_temp.sync('con');
  perform pg_temp.chk('TASKS', 'syncing again makes no duplicate', pg_temp.open_cards('con') || '|' || pg_temp.hist('con', 'Task made:%'), '1|1');
  perform pg_temp.chk('TASKS', 'a round due beyond 5 working days has no card yet', (select count(*)::text from public.ops_work_cards w
     where w.engine_record_id = pg_temp.id('park')), '0');

  -- A call is logged: the round closes by itself and round 2 opens.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (pg_temp.id('con'), 'touch', 'bayo.m41@example.test', 'phone', 'outbound', 'no_answer', clock_timestamp(), 'hosts');
  perform pg_temp.chk('CLOSE', 'the old card closed by itself, with the reason',
    -- [TEST-MOD #4847 M43] the round task also says what happens to its follow-up email (here: not approved yet).
    (select status || '|' || close_kind || '|' || close_reason from public.ops_work_cards where id = v_card), 'done|system|Closed by: call logged (no answer) by Bayo · follow-up emails wait for approval');
  perform pg_temp.lk('CLOSE', 'round 2 is the action now', pg_temp.act('con')->>'title', 'Call round 2 of 6%');
  perform pg_temp.chk('CLOSE', 'still exactly one open card', pg_temp.open_cards('con'), '1');
  perform pg_temp.chk('CLOSE', 'History: task closed by itself', pg_temp.hist('con', 'Task closed by itself: Call round 1 of 6 · closed because: call logged%'), '1');
  -- A call back on the same round closes it too (same key, its condition met again).
  v_card2 := (pg_temp.act('con')->>'card_id')::uuid;
  update public.crm_records set due_on = (now() at time zone 'Africa/Lagos')::date where id = pg_temp.id('con');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (pg_temp.id('con'), 'touch', 'bayo.m41@example.test', 'phone', 'outbound', 'call_back', clock_timestamp(), 'hosts');
  perform pg_temp.chk('CLOSE', 'a call-back closes the same round''s card', (select status from public.ops_work_cards where id = v_card2), 'done');
  perform pg_temp.chk('CLOSE', 'and one open card remains', pg_temp.open_cards('con'), '1');
  -- The stage changes by hand: the old action is no longer needed.
  v_card2 := (pg_temp.sync('onb')->>'card_id')::uuid;
  perform pg_temp.chk('CLOSE', 'Onboarded has its task card', (v_card2 is not null)::text, 'true');
  update public.crm_records set stage = 'setup', updated_by = 'chidi.m41@example.test' where id = pg_temp.id('onb');
  perform pg_temp.chk('CLOSE', 'a stage change closes the old card as no longer needed', (select close_reason from public.ops_work_cards where id = v_card2),
    'Closed by: No longer needed: the card moved to Setting up');
  perform pg_temp.chk('CLOSE', 'and the new stage''s action opens', pg_temp.act('onb')->>'action', 'send_setup');
  perform pg_temp.chk('CLOSE', 'the unique index allows only one open engine card per host card',
    (pg_temp.try(format($q$insert into public.ops_work_cards (title, instructions, done_means, status, due_on, due_source, sprint_id, plan, created_by, updated_by, engine_record_id, engine_action_key)
      values ('M41 a second one', 'A second engine card for the same host', 'It cannot be made', 'todo', current_date, 'explicit', public.ops_sprint_ensure(current_date), '[]', 'system@usemingla.com', 'system@usemingla.com', %L, 'x:1')$q$, pg_temp.id('con'))) like 'ERR:23505:%')::text, 'true');
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── GUARD ─────────────────────────────
do $t$
declare v_card uuid := (pg_temp.act('con')->>'card_id')::uuid;
begin
  perform pg_temp.lk('GUARD', 'closing an engine card by hand is refused',
    pg_temp.try(format('update public.ops_work_cards set status = ''done'', close_kind = ''done'', closed_at = now(), closed_by = ''bayo.m41@example.test'' where id = %L', v_card)), 'ERR:22023:engine_task: This task closes by itself.%');
  perform pg_temp.lk('GUARD', 'archiving it is refused',
    pg_temp.try(format('update public.ops_work_cards set archived_at = now(), archived_by = ''bayo.m41@example.test'', archive_reason = ''tidy up'' where id = %L', v_card)), 'ERR:22023:engine_task:%');
  perform pg_temp.lk('GUARD', 'deleting it is refused', pg_temp.try(format('delete from public.ops_work_cards where id = %L', v_card)), 'ERR:22023:engine_task:%');
  perform pg_temp.chk('GUARD', 'the engine''s own close goes through', public.crm_engine_card_close(v_card, 'test close')::text, 'true');
  perform pg_temp.sync('con');
  perform pg_temp.chk('GUARD', 'and the next sync opens a fresh one', pg_temp.open_cards('con'), '1');
end;
$t$;

-- ───────────────────────────── PROOF (stage moves) ─────────────────────────────
do $t$
declare v_bk uuid; v_bk2 uuid; v_card uuid;
begin
  perform pg_temp.card('flow', 'M41 Harmattan Flow', 'contacted', 'bayo');
  -- Setting up needs an ICP, a grade, a region and an owner (its required fields).
  insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  values ('48474100-0000-4000-d000-000000000001', 'm41-lagos', 'M41 Lagos', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
  update public.crm_records set region_id = '48474100-0000-4000-d000-000000000001' where id = pg_temp.id('flow');
  insert into public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) values (pg_temp.id('flow'), 'hosts', 'event_organizer', true, 'seth.m41@example.test');
  update public.crm_record_pipelines set grade = 'A', grade_source = 'score' where record_id = pg_temp.id('flow') and pipeline = 'hosts';  -- a new ICP regrades
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('flow'), 'touch', 'bayo.m41@example.test', 'email', 'outbound', now() - interval '2 days', 'hosts');
  v_bk := pg_temp.booking('flow', now() - interval '3 hours');
  -- [TEST-MOD #4847 M43] a booking linked by hand (Needs linking) moves the card too (any link is the proof).
  perform pg_temp.card('handlink', 'M41 Lantern Hand link', 'contacted', 'chidi');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (pg_temp.booking('handlink', now() + interval '2 days'), pg_temp.id('handlink'), 'picked', 'chidi.m41@example.test');
  perform pg_temp.chk('PROOF', 'a hand link moves the card to Demo booked too', (select stage from public.crm_records where id = pg_temp.id('handlink')) || '|' || (pg_temp.act('handlink')->>'action'), 'meeting|hold_demo');
  insert into public.crm_record_demos (booking_id, record_id, link_source) values (v_bk, pg_temp.id('flow'), 'card_link');
  perform pg_temp.chk('PROOF', 'a booking through the card''s scheduler link moves the card to Demo booked', (select stage from public.crm_records where id = pg_temp.id('flow')), 'meeting');
  perform pg_temp.chk('PROOF', 'History says what proved it', pg_temp.hist('flow', 'On proof: they booked a demo through the card''s scheduler link'), '1');
  perform pg_temp.chk('PROOF', 'the demo time passed: Log how the demo went', pg_temp.act('flow')->>'action', 'log_demo');
  perform pg_temp.chk('PROOF', 'due 2 hours after the demo', ((pg_temp.act('flow')->>'due_at')::timestamptz = (select call_at + interval '2 hours' from public.book_call_leads where id = v_bk))::text, 'true');
  v_card := (pg_temp.act('flow')->>'card_id')::uuid;
  update public.crm_record_demos set outcome = 'yes', outcome_at = now(), outcome_by = 'bayo.m41@example.test' where booking_id = v_bk;
  perform pg_temp.chk('PROOF', 'outcome Yes moves the card to Demo held', (select stage from public.crm_records where id = pg_temp.id('flow')), 'demo_held');
  perform pg_temp.chk('PROOF', 'on proof: Bayo logged the demo as held', pg_temp.hist('flow', 'On proof: Bayo logged the demo as held%'), '1');
  perform pg_temp.chk('PROOF', 'Log how the demo went closed by itself', (select close_reason from public.ops_work_cards where id = v_card), 'Closed by: demo outcome set');
  perform pg_temp.chk('PROOF', 'Send setup request is the task now', pg_temp.act('flow')->>'action', 'send_setup');
  v_card := (pg_temp.act('flow')->>'card_id')::uuid;
  insert into public.crm_upload_tokens (id, token_sha256, record_id, expires_at, created_by, kind, pack_version, link_code)
  values ('48474100-0000-4000-b000-0000000000b1', repeat('c', 64), pg_temp.id('flow'), now() + interval '30 days', 'bayo.m41@example.test', 'setup', 1, 'M41abcdefgh1');
  update public.crm_upload_tokens set sent_at = clock_timestamp(), sent_via = array['email'] where id = '48474100-0000-4000-b000-0000000000b1';
  perform pg_temp.chk('PROOF', 'the setup request sent moves the card to Setting up', (select stage from public.crm_records where id = pg_temp.id('flow')), 'setup');
  perform pg_temp.chk('PROOF', 'Send setup request closed by itself (sent by email)', (select close_reason from public.ops_work_cards where id = v_card), 'Closed by: setup request sent by email');
  perform pg_temp.chk('PROOF', 'Chase what''s missing is next', pg_temp.act('flow')->>'action', 'chase_setup');
  perform pg_temp.chk('PROOF', 'the chase (day 10) has no Work card until it is within 5 working days', pg_temp.open_cards('flow'), '0');

  -- A no-show goes back to Reaching out (Replied is legacy) with Rebook the demo.
  perform pg_temp.card('noshow', 'M41 Lantern No show', 'contacted', 'chidi');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('noshow'), 'touch', 'chidi.m41@example.test', 'email', 'outbound', now() - interval '2 days', 'hosts');
  v_bk2 := pg_temp.booking('noshow', now() - interval '5 hours');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk2, pg_temp.id('noshow'), 'picked', 'chidi.m41@example.test');
  update public.crm_record_demos set outcome = 'no_show', outcome_at = now(), outcome_by = 'chidi.m41@example.test' where booking_id = v_bk2;
  perform pg_temp.chk('PROOF', 'a no-show goes back to Reaching out', (select stage from public.crm_records where id = pg_temp.id('noshow')), 'contacted');
  perform pg_temp.chk('PROOF', 'with Rebook the demo', pg_temp.act('noshow')->>'action', 'rebook');
  -- A move the proof guard refuses stays put and says why.
  perform pg_temp.card('noproof', 'M41 Harmattan No proof', 'demo_held', 'bayo');
  insert into public.crm_upload_tokens (id, token_sha256, record_id, expires_at, created_by, kind, pack_version, link_code)
  values ('48474100-0000-4000-b000-0000000000b2', repeat('d', 64), pg_temp.id('noproof'), now() + interval '30 days', 'bayo.m41@example.test', 'setup', 1, 'M41abcdefgh2');
  update public.crm_upload_tokens set sent_at = clock_timestamp(), sent_via = array['link'] where id = '48474100-0000-4000-b000-0000000000b2';
  perform pg_temp.chk('PROOF', 'no demo Yes: the guard keeps it in Demo held', (select stage from public.crm_records where id = pg_temp.id('noproof')), 'demo_held');
  perform pg_temp.chk('PROOF', 'and History says it stayed, and why', pg_temp.hist('noproof', 'The card stays in Demo held: setup request sent by link did not move it (it needs a demo with the outcome Yes).'), '1');
  perform pg_temp.chk('PROOF', 'the send still closed the task (setup request sent by link)', (select close_reason from public.ops_work_cards w where w.engine_record_id = pg_temp.id('noproof') and w.status = 'done' order by w.closed_at desc limit 1),
    'Closed by: setup request sent by link');
  perform pg_temp.chk('PROOF', 'a new card''s first owner closes nothing (no Assign card for a moment)', (select count(*)::text from public.ops_work_cards w
     where w.engine_record_id = pg_temp.id('noproof') and w.title like 'Assign it%'), '0');
  perform pg_temp.chk('PROOF', 'Send setup request is due today at 18:00 from the move, not the card''s age', pg_temp.hist('flow', 'Task made: Send setup request, due ' || to_char((now() - interval '3 days') at time zone 'Africa/Lagos', 'FMDy FMDD Mon') || '%')
    || '|' || pg_temp.hist('flow', 'Task made: Send setup request%'), '0|1');
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── PERSON (push, hand) ─────────────────────────────
do $t$
declare v text; v_due timestamptz := date_trunc('hour', now()) + interval '3 days';
begin
  perform pg_temp.lk('PERSON', 'a push needs a reason', pg_temp.as_('bayo', format('select public.crm_next_action_push(%L, %L, null)::text', pg_temp.id('rep'), v_due)), 'ERR:%');
  perform pg_temp.lk('PERSON', 'a push to the past is refused', pg_temp.as_('bayo', format('select public.crm_next_action_push(%L, %L, %L)::text', pg_temp.id('rep'), now() - interval '1 hour', 'They asked for Friday')), 'ERR:22023:invalid_due:%');
  v := pg_temp.as_('bayo', format('select public.crm_next_action_push(%L, %L, %L)::text', pg_temp.id('rep'), v_due, 'They asked for Friday'));
  perform pg_temp.chk('PERSON', 'a push moves the due', ((v::jsonb->>'due')::timestamptz = v_due)::text, 'true');
  perform pg_temp.chk('PERSON', 'and keeps the reason', v::jsonb->'pushed'->>'reason', 'They asked for Friday');
  perform pg_temp.chk('PERSON', 'History has the push', pg_temp.hist('rep', 'Task pushed: Answer them and book the demo, to % Why: They asked for Friday'), '1');
  perform pg_temp.chk('PERSON', 'the Work card''s day follows', (select (w.due_on = (v_due at time zone 'Africa/Lagos')::date)::text from public.ops_work_cards w where w.id = (pg_temp.act('rep')->>'card_id')::uuid), 'true');
  v := pg_temp.as_('bayo', format('select public.crm_next_action_hand(%L, %L, %L)::text', pg_temp.id('rep'), 'chidi.m41@example.test', 'Chidi speaks to them'));
  perform pg_temp.chk('PERSON', 'hand-to makes Chidi the task''s owner', pg_temp.act('rep')->>'owner_email', 'chidi.m41@example.test');
  perform pg_temp.chk('PERSON', 'the Work card follows', (select string_agg(email, ',') from public.ops_work_people where card_id = (pg_temp.act('rep')->>'card_id')::uuid and role = 'owner'), 'chidi.m41@example.test');
  perform pg_temp.lk('PERSON', 'hand-to someone off the team is refused', pg_temp.as_('bayo', format('select public.crm_next_action_hand(%L, %L)::text', pg_temp.id('rep'), 'stranger@example.test')), 'ERR:22023:invalid_person:%');
end;
$t$;

-- ───────────────────────────── NEXT UP ─────────────────────────────
do $t$
declare j jsonb; v_keys text; v_card uuid;
begin
  -- A Work card with a due date, owned by Chidi (not an engine card).
  insert into public.ops_work_cards (title, instructions, done_means, status, due_on, due_source, sprint_id, plan, created_by, updated_by)
  values ('M41 Plan the Lantern launch night', 'Plan the launch night with the venue', 'The plan is agreed', 'todo', current_date - 1, 'explicit', public.ops_sprint_ensure(current_date), '[]', 'seth.m41@example.test', 'seth.m41@example.test')
  returning id into v_card;
  perform public.ops_people_set(v_card, array['chidi.m41@example.test'], array['seth.m41@example.test'], 'seth.m41@example.test', null);

  j := pg_temp.as_('bayo', 'select public.work_next_up(null, ''mine'')::text')::jsonb;
  select string_agg(b->>'key', ',' order by o) into v_keys from jsonb_array_elements(j->'boxes') with ordinality x(b, o);
  perform pg_temp.chk('NEXT UP', 'four boxes in order', v_keys, 'overdue,today,soon,need');
  perform pg_temp.chk('NEXT UP', 'the old sections key carries the same boxes', (j->'sections' = j->'boxes')::text, 'true');
  perform pg_temp.chk('NEXT UP', 'mine: the last box is Needs a date', j->'boxes'->3->>'title', 'Needs a date');
  perform pg_temp.chk('NEXT UP', 'mine shows only my actions', (select count(*)::text from jsonb_array_elements(j->'boxes') b, jsonb_array_elements(b->'items') i
     where i->>'kind' = 'next_action' and i->'owner'->>'email' <> 'bayo.m41@example.test'), '0');
  perform pg_temp.chk('NEXT UP', 'the overdue round is in Overdue', (select count(*)::text from jsonb_array_elements(j->'boxes'->0->'items') i where i->>'record_id' = pg_temp.id('pro')::text), '0');
  j := pg_temp.as_('seth', 'select public.work_next_up(null, ''team'')::text')::jsonb;
  perform pg_temp.chk('NEXT UP', 'team: the last box is Needs an owner', j->'boxes'->3->>'title', 'Needs an owner');
  perform pg_temp.chk('NEXT UP', 'and it has the card nobody owns', (select count(*)::text from jsonb_array_elements(j->'boxes'->3->'items') i where i->>'record_id' = pg_temp.id('nobody')::text), '1');
  perform pg_temp.chk('NEXT UP', 'team shows Work cards with a date too', (select count(*)::text from jsonb_array_elements(j->'boxes'->0->'items') i where i->>'card_id' = v_card::text and i->>'kind' = 'work_card'), '1');
  perform pg_temp.chk('NEXT UP', 'a team view has no badge count', j->>'count', '0');
  j := pg_temp.as_('bayo', format('select public.work_next_up(%L, ''person'')::text', 'chidi.m41@example.test'))::jsonb;
  perform pg_temp.chk('NEXT UP', 'a person: Chidi''s Work card shows', (select count(*)::text from jsonb_array_elements(j->'boxes'->0->'items') i where i->>'card_id' = v_card::text), '1');
  perform pg_temp.chk('NEXT UP', 'a person: their undated A-lead is not in Needs a date (it is due)', (select count(*)::text from jsonb_array_elements(j->'boxes'->3->'items') i where i->>'record_id' = pg_temp.id('alead')::text), '0');
  perform pg_temp.lk('NEXT UP', 'anon is refused', pg_temp.anon('select public.work_next_up(null, ''mine'')::text'), 'ERR:%');
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── READS ─────────────────────────────
do $t$
declare j jsonb;
begin
  perform pg_temp.sync('held');
  j := pg_temp.as_('bayo', format('select public.crm_next_action_get(%L)::text', pg_temp.id('held')))::jsonb;
  perform pg_temp.chk('READS', 'the host card''s Next line: the action, its verb and what closes it',
    (j->>'what') || '|' || (j->>'verb') || '|' || (j->>'closes'), 'Send setup request|send_setup|Closes by itself when the setup request is sent. The card then moves to Setting up.');
  perform pg_temp.chk('READS', 'with the owner''s name', j->'owner'->>'name', 'Bayo');
  j := pg_temp.as_('bayo', 'select public.crm_next_actions_board()::text')::jsonb;
  perform pg_temp.chk('READS', 'the board knows each card''s next action', j->'cards'->(pg_temp.id('held')::text)->>'what', 'Send setup request');
  perform pg_temp.chk('READS', 'and counts overdue per stage', ((j->'stages'->'replied'->>'overdue') is not null)::text, 'true');
  j := pg_temp.as_('bayo', format('select public.crm_record_work(%L)::text', pg_temp.id('held')))::jsonb;
  perform pg_temp.chk('READS', 'the card''s Tasks mark the engine task Auto', (select string_agg((c->>'auto') || ':' || coalesce(c->>'closes', '-'), ',') from jsonb_array_elements(j->'cards') c where c->>'status' <> 'done'),
    'true:Closes by itself when the setup request is sent. The card then moves to Setting up.');
  perform pg_temp.chk('READS', 'ops_card_lite says auto', (select public.ops_card_lite(w)->>'auto' from public.ops_work_cards w where w.engine_record_id = pg_temp.id('held') and w.status <> 'done'), 'true');
  perform pg_temp.lk('READS', 'anon cannot read the Next line', pg_temp.anon(format('select public.crm_next_action_get(%L)::text', pg_temp.id('held'))), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'a person cannot read the table', pg_temp.as_('bayo', 'select count(*)::text from public.crm_next_actions'), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'a person cannot call sync', pg_temp.as_('bayo', format('select public.crm_next_action_sync(%L)::text', pg_temp.id('held'))), 'ERR:42501:%');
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
  if v_all < 60 then raise exception '#4847 M41 next-action engine implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M41 next-action engine implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M41 next-action engine implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
