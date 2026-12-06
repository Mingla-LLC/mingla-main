-- INVARIANT team-draft-one-touch | gate team_draft_link_logged_touch + team_drafts_sent_activity_once | test this file
--
-- Issue #4794 -- tester adversarial suite for
-- 20290103004794_issue_4794_logged_touch_closes_draft.sql on the fully
-- replayed PG17 schema. Everything is rolled back. Angles the implementor
-- suite does not take:
--   TA-1  a replayed crm_record_log (same request key) closes no second draft
--   TA-2  the mark-sent guard does not leak: a mark-sent that fails after
--         setting it, caught in a savepoint, leaves later logs linking
--   TA-3  M6 boundary: occurred_at = draft created_at links; 1 ms earlier not
--   TA-4  a touch with NULL channel or NULL actor is refused by the table
--         checks (not by the trigger) and links nothing
--   TA-5  a soft-deleted record: logging and mark-sent refuse, draft untouched
--   TA-6  Undo of a matched draft by another owner is refused (not_found)
--   TA-7  Undo of a matched draft after 60 s is refused; touch and link kept
--   TA-8  after Undo on matched, a NEW later touch closes the draft (trigger),
--         never the declined one; the declined touch stays free for another
--         draft (declines are per draft)
--   TA-9  a later outbound touch from mark-sent's own insert never closes an
--         older waiting sibling (guard), and the sibling then takes the next
--         logged touch
--   TA-10 the backfill run twice links nothing the second time
--   TA-11 grants: anon/authenticated cannot EXECUTE the three helpers
--   TA-12 check constraints: sent without sent_link, matched with a stage
--         move, waiting with a sent_link, unknown sent_link all refused 23514
--   TA-13 a touch updated into an outbound email does not link (INSERT only)
--
-- FAILS-ON-REVERT: removing M8 (declined_activity_ids) from
-- team_draft_match_touch fails TA-8; removing the mingla.team_draft_marking
-- early return from team_draft_link_logged_touch fails TA-9.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '47941111-0000-4000-c000-000000000001', 'seth.t4794@test.local'),
  ('tao',  '47941111-0000-4000-c000-000000000002', 'tao.t4794@test.local'),
  ('kemi', '47941111-0000-4000-c000-000000000003', 'kemi.t4794@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.t4794@test.local', 'owner', 'active', now());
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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'log_activity', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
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
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 600), '<null>'), p_pattern));
$fn$;
-- A result as JSON; a refusal stays readable in the failure detail.
create function pg_temp.j(p text) returns jsonb
language sql as $fn$ select case when p like '{%' then p::jsonb else jsonb_build_object('error', p) end $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;
create function pg_temp.stage(p_k text) returns text language sql as $fn$ select stage from public.crm_records where id = pg_temp.id(p_k) $fn$;
create function pg_temp.rk() returns text language sql as $fn$ select 't4794-' || md5(random()::text || clock_timestamp()::text) $fn$;
-- A host card owned by tao and kemi.
create function pg_temp.host(p_k text, p_name text, p_stage text default 'prospect') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, 'seth.t4794@test.local', 'seth.t4794@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by)
  values (v_id, 'tao.t4794@test.local', 'seth.t4794@test.local'), (v_id, 'kemi.t4794@test.local', 'seth.t4794@test.local');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
-- A waiting draft written by an agent for p_who, made p_age ago.
create function pg_temp.draft(p_k text, p_card text, p_who text default 'tao', p_channel text default 'email',
                              p_age interval default interval '1 hour') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.team_drafts (id, owner_email, record_id, channel, body, original_body, created_via, created_at, updated_at, request_key)
  values (v_id, pg_temp.email(p_who), pg_temp.id(p_card), p_channel, 'Hello from Mingla ' || p_k, 'Hello from Mingla ' || p_k,
          'claude', clock_timestamp() - p_age, clock_timestamp() - p_age, 't4794' || replace(v_id::text, '-', ''));
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.dstate(p_k text) returns text
language sql as $fn$ select state || '/' || coalesce(sent_link, '-') from public.team_drafts where id = pg_temp.id(p_k) $fn$;
create function pg_temp.dact(p_k text) returns uuid
language sql as $fn$ select sent_activity_id from public.team_drafts where id = pg_temp.id(p_k) $fn$;
-- Log an entry on a card through crm_record_log, as a person or as their agent.
create function pg_temp.log(p_who text, p_card text, p_entry jsonb, p_agent boolean default false) returns text
language plpgsql as $fn$
declare v_sql text := format('select public.crm_record_log(%L::uuid, %L::jsonb, %L)::text', pg_temp.id(p_card), p_entry, pg_temp.rk());
begin
  if p_agent then return pg_temp.agent(p_who, v_sql); end if;
  return pg_temp.person(p_who, v_sql);
end;
$fn$;
create function pg_temp.email_touch(p_body text, p_at timestamptz default null) returns jsonb
language sql as $fn$
  select jsonb_strip_nulls(jsonb_build_object('kind', 'touch', 'channel', 'email', 'direction', 'outbound', 'body', p_body, 'occurred_at', p_at))
$fn$;
create function pg_temp.touches(p_card text) returns integer
language sql as $fn$ select count(*)::integer from public.crm_activity where record_id = pg_temp.id(p_card) and kind = 'touch' and direction = 'outbound' $fn$;
create function pg_temp.rows_(p_card text) returns integer
language sql as $fn$ select count(*)::integer from public.crm_activity where record_id = pg_temp.id(p_card) $fn$;
create function pg_temp.mark(p_who text, p_k text, p_body text default 'The message as sent') returns text
language sql as $fn$ select pg_temp.person(p_who, format('select public.team_draft_mark_sent(%L::uuid, %L)::text', pg_temp.id(p_k), p_body)) $fn$;
create function pg_temp.unsend(p_who text, p_k text) returns text
language sql as $fn$ select pg_temp.person(p_who, format('select public.team_draft_unsend(%L::uuid)::text', pg_temp.id(p_k))) $fn$;
-- Log with a fixed request key (to replay it).
create function pg_temp.logk(p_who text, p_card text, p_entry jsonb, p_key text) returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_record_log(%L::uuid, %L::jsonb, %L)::text', pg_temp.id(p_card), p_entry, p_key))
$fn$;
-- The migration's backfill block, verbatim, returning how many drafts it linked.
create function pg_temp.backfill() returns integer
language plpgsql as $fn$
declare d public.team_drafts; a public.crm_activity; n integer := 0;
begin
  for d in select x.* from public.team_drafts x where x.state = 'waiting' order by x.created_at, x.id for update loop
    select y.* into a from public.crm_activity y
     where y.record_id = d.record_id and public.team_draft_match_touch(d, y)
     order by y.occurred_at, y.id limit 1;
    if found then
      perform public.team_draft_link_existing(d.id, a, a.actor_email, a.via);
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$fn$;

-- ───────────────────────────── TA-1 request-key replay ─────────────────────────────
do $t$
declare v text; k text := 'ta1-' || md5(random()::text);
begin
  perform pg_temp.host('r1', 'Replay t4794');
  perform pg_temp.draft('d1a', 'r1', 'tao', 'email', interval '3 hours');
  v := pg_temp.logk('tao', 'r1', pg_temp.email_touch('The one email'), k);
  perform pg_temp.chk('TA-1', 'the first log closes the older draft', pg_temp.dstate('d1a'), 'sent/matched');
  perform pg_temp.draft('d1b', 'r1', 'tao', 'email', interval '2 hours');
  v := pg_temp.logk('tao', 'r1', pg_temp.email_touch('The one email'), k);
  perform pg_temp.chk('TA-1', 'the repeat is answered as a replay', pg_temp.j(v)->>'replayed', 'true');
  perform pg_temp.chk('TA-1', 'the replay writes no second touch', pg_temp.touches('r1')::text, '1');
  perform pg_temp.chk('TA-1', 'the replay closes no second draft', pg_temp.dstate('d1b'), 'waiting/-');
end;
$t$;

-- ───────────────────────────── TA-2 guard does not leak ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r2', 'Guard Ok t4794');
  perform pg_temp.host('r2x', 'Guard Dnc t4794');
  perform pg_temp.draft('d2', 'r2');
  perform pg_temp.draft('d2x', 'r2x');
  -- mark-sent's request key for attempt 1 is already taken by another action,
  -- so crm_record_log refuses AFTER mark-sent has set the guard; the refusal
  -- is caught in a savepoint (pg_temp.as_).
  insert into public.crm_request_keys (actor_email, request_key, fn, response)
  values (pg_temp.email('tao'), 'draft_' || replace(pg_temp.id('d2x')::text, '-', '') || '_a1', 'crm_record_upsert', '{}'::jsonb);
  v := pg_temp.mark('tao', 'd2x');
  perform pg_temp.lk('TA-2', 'mark-sent fails after setting the guard', v, 'ERR:22023:request_key_reused%');
  perform pg_temp.chk('TA-2', 'the failed draft is still waiting', pg_temp.dstate('d2x'), 'waiting/-');
  perform pg_temp.chk('TA-2', 'the guard is empty after the caught failure',
    coalesce(current_setting('mingla.team_draft_marking', true), ''), '');
  v := pg_temp.log('tao', 'r2', pg_temp.email_touch('Logged later in the same transaction'));
  perform pg_temp.chk('TA-2', 'a later log in the same transaction still closes its draft', pg_temp.dstate('d2'), 'sent/matched');
  -- And after a successful mark-sent the guard is cleared too.
  perform pg_temp.host('r2y', 'Guard After t4794');
  perform pg_temp.draft('d2y', 'r2y', 'tao', 'email', interval '3 hours');
  perform pg_temp.draft('d2z', 'r2y', 'tao', 'email', interval '2 hours');
  v := pg_temp.mark('tao', 'd2y');
  perform pg_temp.chk('TA-2', 'the guard is empty after a successful mark-sent',
    coalesce(current_setting('mingla.team_draft_marking', true), ''), '');
  v := pg_temp.log('tao', 'r2y', pg_temp.email_touch('Next email'));
  perform pg_temp.chk('TA-2', 'the next log after a mark-sent links the sibling', pg_temp.dstate('d2z'), 'sent/matched');
end;
$t$;

-- ───────────────────────────── TA-3 M6 boundary ─────────────────────────────
do $t$
declare v text; t0 timestamptz := date_trunc('milliseconds', clock_timestamp() - interval '90 minutes');
begin
  perform pg_temp.host('r3', 'Boundary Equal t4794');
  perform pg_temp.host('r3b', 'Boundary Before t4794');
  perform pg_temp.draft('d3', 'r3');
  perform pg_temp.draft('d3b', 'r3b');
  update public.team_drafts set created_at = t0, updated_at = t0 where id in (pg_temp.id('d3'), pg_temp.id('d3b'));
  v := pg_temp.log('tao', 'r3b', pg_temp.email_touch('One millisecond early', t0 - interval '1 millisecond'));
  perform pg_temp.chk('TA-3', 'the early log was accepted', (v like '{%')::text, 'true');
  perform pg_temp.chk('TA-3', 'a touch 1 ms before the draft leaves it waiting', pg_temp.dstate('d3b'), 'waiting/-');
  v := pg_temp.log('tao', 'r3', pg_temp.email_touch('Exactly at creation', t0));
  perform pg_temp.chk('TA-3', 'the touch carries exactly the draft time',
    (select (max(occurred_at) = t0)::text from public.crm_activity where record_id = pg_temp.id('r3') and kind = 'touch'), 'true');
  perform pg_temp.chk('TA-3', 'a touch at exactly the draft time closes it', pg_temp.dstate('d3'), 'sent/matched');
end;
$t$;

-- ───────────────────────────── TA-4 NULL channel / NULL actor ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r4', 'Nulls t4794');
  perform pg_temp.draft('d4', 'r4');
  v := pg_temp.try(format($q$insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
        values (%L, 'touch', %L, null, 'outbound', 'No channel', clock_timestamp(), clock_timestamp())$q$, pg_temp.id('r4'), pg_temp.email('tao')));
  perform pg_temp.lk('TA-4', 'a NULL-channel outbound touch is refused by the table check, not the trigger', v, 'ERR:23514:%crm_activity_touch_check%');
  perform pg_temp.chk('TA-4', 'a NULL-channel touch links nothing', pg_temp.dstate('d4'), 'waiting/-');
  v := pg_temp.try(format($q$insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
        values (%L, 'touch', null, 'email', 'outbound', 'No actor', clock_timestamp(), clock_timestamp())$q$, pg_temp.id('r4')));
  perform pg_temp.lk('TA-4', 'a NULL-actor outbound touch is refused by the table check, not the trigger', v, 'ERR:23514:%crm_activity_actor_check%');
  perform pg_temp.chk('TA-4', 'a NULL-actor touch links nothing', pg_temp.dstate('d4'), 'waiting/-');
end;
$t$;

-- ───────────────────────────── TA-5 soft-deleted record ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r5', 'Deleted t4794');
  perform pg_temp.draft('d5', 'r5');
  update public.crm_records set deleted_at = now(), deleted_by = 'seth.t4794@test.local' where id = pg_temp.id('r5');
  v := pg_temp.log('tao', 'r5', pg_temp.email_touch('To a deleted card'));
  perform pg_temp.lk('TA-5', 'logging on a deleted card is refused', v, 'ERR:P0002:not_found%');
  v := pg_temp.mark('tao', 'd5');
  perform pg_temp.lk('TA-5', 'mark-sent on a deleted card is refused', v, 'ERR:P0002:not_found%');
  perform pg_temp.chk('TA-5', 'the draft stays waiting with no touch', pg_temp.dstate('d5') || '/' || pg_temp.touches('r5'), 'waiting/-/0');
end;
$t$;

-- ───────────────────────────── TA-6 Undo by another owner ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r6', 'Other Owner Undo t4794');
  perform pg_temp.draft('d6', 'r6');
  v := pg_temp.log('tao', 'r6', pg_temp.email_touch('Tao sent it'));
  perform pg_temp.chk('TA-6', 'the draft is matched', pg_temp.dstate('d6'), 'sent/matched');
  v := pg_temp.unsend('kemi', 'd6');
  perform pg_temp.lk('TA-6', 'a co-owner of the card cannot Undo tao''s matched draft', v, 'ERR:P0002:not_found%');
  perform pg_temp.chk('TA-6', 'the draft stays matched and the touch stays', pg_temp.dstate('d6') || '/' || pg_temp.touches('r6'), 'sent/matched/1');
  v := pg_temp.person('kemi', format('select public.team_draft_mark_sent(%L::uuid, %L)::text', pg_temp.id('d6'), 'x'));
  perform pg_temp.lk('TA-6', 'a co-owner cannot mark tao''s draft sent', v, 'ERR:P0002:not_found%');
end;
$t$;

-- ───────────────────────────── TA-7 Undo after 60 s ─────────────────────────────
do $t$
declare v text; a uuid;
begin
  perform pg_temp.host('r7', 'Late Undo t4794');
  perform pg_temp.draft('d7', 'r7');
  v := pg_temp.log('tao', 'r7', pg_temp.email_touch('Sent a while ago'));
  a := pg_temp.dact('d7');
  update public.team_drafts set sent_at = clock_timestamp() - interval '61 seconds' where id = pg_temp.id('d7');
  v := pg_temp.unsend('tao', 'd7');
  perform pg_temp.lk('TA-7', 'Undo after 60 s is refused', v, 'ERR:22023:undo_expired%');
  perform pg_temp.chk('TA-7', 'the link, the touch and no decline are kept',
    pg_temp.dstate('d7') || '/' || (pg_temp.dact('d7') = a) || '/' || pg_temp.touches('r7') || '/' ||
    (select cardinality(declined_activity_ids) from public.team_drafts where id = pg_temp.id('d7')), 'sent/matched/true/1/0');
end;
$t$;

-- ───────────────────────────── TA-8 re-link after Undo ─────────────────────────────
do $t$
declare v text; t1 uuid; t2 uuid;
begin
  perform pg_temp.host('r8', 'Relink t4794');
  perform pg_temp.draft('d8', 'r8', 'tao', 'email', interval '3 hours');
  v := pg_temp.log('tao', 'r8', pg_temp.email_touch('A different email to the same host'));
  t1 := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  perform pg_temp.chk('TA-8', 'the wrong email closes the draft first', (pg_temp.dact('d8') = t1)::text, 'true');
  v := pg_temp.unsend('tao', 'd8');
  perform pg_temp.chk('TA-8', 'Undo reopens it and declines that touch',
    pg_temp.dstate('d8') || '/' || (select (declined_activity_ids = array[t1])::text from public.team_drafts where id = pg_temp.id('d8')), 'waiting/-/true');
  v := pg_temp.unsend('tao', 'd8');
  perform pg_temp.lk('TA-8', 'a second Undo on the reopened draft is refused', v, 'ERR:22023:undo_expired%');
  v := pg_temp.log('tao', 'r8', pg_temp.email_touch('The draft itself, sent later'));
  t2 := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  perform pg_temp.chk('TA-8', 'a new later touch closes the draft (not the declined one)',
    pg_temp.dstate('d8') || '/' || (pg_temp.dact('d8') = t2) || '/' || (pg_temp.dact('d8') = t1), 'sent/matched/true/false');
  perform pg_temp.draft('d8b', 'r8', 'tao', 'email', interval '2 hours');
  v := pg_temp.mark('tao', 'd8b');
  perform pg_temp.chk('TA-8', 'the declined touch stays free for another draft (declines are per draft)',
    (pg_temp.j(v)->>'linked_existing') || '/' || (pg_temp.dact('d8b') = t1), 'true/true');
  perform pg_temp.chk('TA-8', 'still two touches in all', pg_temp.touches('r8')::text, '2');
end;
$t$;

-- ───────────────────────────── TA-9 mark-sent's own touch skips an older sibling ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r9', 'Sibling t4794');
  perform pg_temp.draft('d9old', 'r9', 'tao', 'email', interval '3 hours');
  perform pg_temp.draft('d9new', 'r9', 'tao', 'email', interval '1 hour');
  v := pg_temp.mark('tao', 'd9new', 'The newer draft, sent');
  perform pg_temp.chk('TA-9', 'mark-sent on the newer draft succeeds and creates its touch',
    coalesce(pg_temp.j(v)->>'linked_existing', v) || '/' || pg_temp.dstate('d9new'), 'false/sent/created');
  perform pg_temp.chk('TA-9', 'the older sibling is not closed by that touch', pg_temp.dstate('d9old'), 'waiting/-');
  v := pg_temp.log('tao', 'r9', pg_temp.email_touch('The older draft, sent from Gmail'));
  perform pg_temp.chk('TA-9', 'the next logged touch closes the older sibling', pg_temp.dstate('d9old'), 'sent/matched');
  perform pg_temp.chk('TA-9', 'two drafts, two touches', pg_temp.touches('r9')::text, '2');
end;
$t$;

-- ───────────────────────────── TA-10 backfill twice ─────────────────────────────
do $t$
declare v text; n1 integer; n2 integer; t1 uuid;
begin
  perform pg_temp.host('r10', 'Backfill t4794');
  perform pg_temp.host('r10b', 'Backfill Declined t4794');
  perform pg_temp.draft('d10', 'r10');
  perform pg_temp.draft('d10b', 'r10b');
  -- A touch logged before the trigger existed (trigger off for this insert).
  set local session_replication_role = replica;
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
  values (pg_temp.id('r10'), 'touch', pg_temp.email('tao'), 'email', 'outbound', 'Before the trigger', clock_timestamp(), clock_timestamp());
  set local session_replication_role = origin;
  perform pg_temp.chk('TA-10', 'the pre-trigger touch left the draft waiting', pg_temp.dstate('d10'), 'waiting/-');
  -- A draft whose only match was declined by Undo.
  v := pg_temp.log('tao', 'r10b', pg_temp.email_touch('Wrong email'));
  t1 := pg_temp.dact('d10b');
  v := pg_temp.unsend('tao', 'd10b');
  perform pg_temp.chk('TA-10', 'the declined draft is waiting', pg_temp.dstate('d10b'), 'waiting/-');
  n1 := pg_temp.backfill();
  perform pg_temp.chk('TA-10', 'the first backfill links the pre-trigger touch', pg_temp.dstate('d10'), 'sent/matched');
  perform pg_temp.chk('TA-10', 'the backfill never relinks a declined touch (M8)', pg_temp.dstate('d10b'), 'waiting/-');
  perform pg_temp.chk('TA-10', 'the first backfill linked at least one', (n1 >= 1)::text, 'true');
  n2 := pg_temp.backfill();
  perform pg_temp.chk('TA-10', 'a second backfill links nothing', n2::text, '0');
end;
$t$;

-- ───────────────────────────── TA-11 grants ─────────────────────────────
do $t$
declare r text; f text;
begin
  foreach f in array array['public.team_draft_match_touch(public.team_drafts, public.crm_activity)',
                           'public.team_draft_link_existing(uuid, public.crm_activity, text, text)',
                           'public.team_draft_link_logged_touch()'] loop
    foreach r in array array['anon', 'authenticated', 'public'] loop
      perform pg_temp.chk('TA-11', format('%s cannot EXECUTE %s', r, f),
        case when r = 'public'
             then (exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) e
                           where p.oid = f::regprocedure and e.grantee = 0 and e.privilege_type = 'EXECUTE'))::text
             else has_function_privilege(r, f, 'EXECUTE')::text end, 'false');
    end loop;
  end loop;
  perform pg_temp.chk('TA-11', 'authenticated can still EXECUTE mark-sent and Undo',
    (has_function_privilege('authenticated', 'public.team_draft_mark_sent(uuid,text)', 'EXECUTE')
     and has_function_privilege('authenticated', 'public.team_draft_unsend(uuid)', 'EXECUTE'))::text, 'true');
  perform pg_temp.lk('TA-11', 'an authenticated caller is refused the link helper',
    pg_temp.person('tao', format('select (public.team_draft_link_existing(%L::uuid, null::public.crm_activity, %L, null)).id::text',
      gen_random_uuid(), pg_temp.email('tao'))), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── TA-12 check constraints ─────────────────────────────
do $t$
begin
  perform pg_temp.host('r12', 'Constraints t4794');
  perform pg_temp.draft('d12', 'r12');
  perform pg_temp.chk('TA-12', 'every sent draft has a sent_link',
    (select count(*)::text from public.team_drafts where state = 'sent' and sent_link is null), '0');
  perform pg_temp.lk('TA-12', 'sent with NULL sent_link is refused',
    pg_temp.try(format($q$update public.team_drafts set state='sent', sent_at=now(), sent_activity_id=gen_random_uuid(), sent_link=null where id=%L$q$, pg_temp.id('d12'))), 'ERR:23514:%');
  perform pg_temp.lk('TA-12', 'matched with a stage move is refused',
    pg_temp.try(format($q$update public.team_drafts set state='sent', sent_at=now(), sent_activity_id=gen_random_uuid(), sent_move_activity_id=gen_random_uuid(), sent_link='matched' where id=%L$q$, pg_temp.id('d12'))), 'ERR:23514:%');
  perform pg_temp.lk('TA-12', 'waiting with a sent_link is refused',
    pg_temp.try(format($q$update public.team_drafts set sent_link='created' where id=%L$q$, pg_temp.id('d12'))), 'ERR:23514:%');
  perform pg_temp.lk('TA-12', 'an unknown sent_link is refused',
    pg_temp.try(format($q$update public.team_drafts set state='sent', sent_at=now(), sent_activity_id=gen_random_uuid(), sent_link='guessed' where id=%L$q$, pg_temp.id('d12'))), 'ERR:23514:%');
  perform pg_temp.chk('TA-12', 'created with a stage move is allowed',
    pg_temp.try(format($q$update public.team_drafts set state='sent', sent_at=now(), sent_activity_id=gen_random_uuid(), sent_move_activity_id=gen_random_uuid(), sent_link='created' where id=%L$q$, pg_temp.id('d12'))), 'OK');
end;
$t$;

-- ───────────────────────────── TA-13 INSERT only ─────────────────────────────
do $t$
declare a uuid;
begin
  perform pg_temp.host('r13', 'Update Only t4794');
  perform pg_temp.draft('d13', 'r13');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
  values (pg_temp.id('r13'), 'touch', pg_temp.email('tao'), 'email', 'inbound', 'They wrote', clock_timestamp(), clock_timestamp())
  returning id into a;
  update public.crm_activity set direction = 'outbound' where id = a;
  perform pg_temp.chk('TA-13', 'a touch edited into an outbound email does not close the draft (AFTER INSERT only)', pg_temp.dstate('d13'), 'waiting/-');
end;
$t$;

-- ───────────────────────────── report ─────────────────────────────
do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 55 then raise exception '#4794 tester recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4794 tester: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4794 tester: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
