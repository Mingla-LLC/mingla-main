-- INVARIANT team-draft-one-touch | gate team_draft_link_logged_touch + team_drafts_sent_activity_once | test this file
--
-- Issue #4794 -- implementor suite for
-- 20290103004794_issue_4794_logged_touch_closes_draft.sql on the fully
-- replayed PG17 schema. Everything is rolled back.
--
--   HAPPY    SC-1 a logged outbound email closes the waiting draft (person and
--            agent); SC-2 linking adds no touch and no stage move; SC-6
--            mark-sent links an already logged email (one touch); SC-7 with
--            nothing logged mark-sent behaves as before; SC-8 a second
--            mark-sent changes nothing; SC-9 Undo on matched keeps the touch,
--            Undo on created deletes it and restores the stage.
--   ADVERSARIAL  SC-3 other record, channel, owner, inbound, note and a touch
--            from before the draft leave it waiting; SC-4 discarded and sent
--            drafts are never linked; SC-5 one touch closes only the oldest of
--            two; SC-10 a touch cannot close two drafts (23505); an agent-logged
--            touch links and its Undo keeps it; SC-12 (R-1) after Undo on a
--            matched draft, mark-sent writes a new touch and never relinks the
--            declined one.
--
-- FAILS-ON-REVERT: dropping trigger team_draft_link_logged_touch fails SC-1;
-- restoring team_draft_mark_sent from 20271016003802 fails SC-6 (two touches).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '47940000-0000-4000-c000-000000000001', 'seth.i4794@test.local'),
  ('tao',  '47940000-0000-4000-c000-000000000002', 'tao.i4794@test.local'),
  ('kemi', '47940000-0000-4000-c000-000000000003', 'kemi.i4794@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.i4794@test.local', 'owner', 'active', now());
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
create function pg_temp.rk() returns text language sql as $fn$ select 'i4794-' || md5(random()::text || clock_timestamp()::text) $fn$;
-- A host card owned by tao and kemi.
create function pg_temp.host(p_k text, p_name text, p_stage text default 'prospect') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, 'seth.i4794@test.local', 'seth.i4794@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by)
  values (v_id, 'tao.i4794@test.local', 'seth.i4794@test.local'), (v_id, 'kemi.i4794@test.local', 'seth.i4794@test.local');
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
          'claude', clock_timestamp() - p_age, clock_timestamp() - p_age, 'i4794' || replace(v_id::text, '-', ''));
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

-- ───────────────────────────── SC-1 / SC-2 (person) ─────────────────────────────
do $t$
declare v text; n0 integer; s0 text; a uuid;
begin
  perform pg_temp.host('r1', 'Logged Touch One i4794');
  perform pg_temp.draft('d1', 'r1');
  n0 := pg_temp.rows_('r1'); s0 := pg_temp.stage('r1');
  perform pg_temp.chk('SC-1', 'the draft is listed as waiting before the email is logged',
    (pg_temp.person('tao', $q$select (public.team_draft_list('{"state":"waiting"}'::jsonb)->'drafts')::text$q$)::jsonb @> jsonb_build_array(jsonb_build_object('id', pg_temp.id('d1'))))::text, 'true');
  v := pg_temp.log('tao', 'r1', pg_temp.email_touch('Hello from Mingla, sent from Gmail'));
  a := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  perform pg_temp.chk('SC-1', 'the person''s log is accepted', (a is not null)::text, 'true');
  perform pg_temp.chk('SC-1', 'the waiting draft is now sent and matched', pg_temp.dstate('d1'), 'sent/matched');
  perform pg_temp.chk('SC-1', 'the draft holds exactly that touch', (pg_temp.dact('d1') = a)::text, 'true');
  perform pg_temp.chk('SC-1', 'no stage move is held by a matched draft',
    (select (sent_move_activity_id is null)::text from public.team_drafts where id = pg_temp.id('d1')), 'true');
  perform pg_temp.chk('SC-1', 'team_draft_list waiting no longer returns it',
    (pg_temp.person('tao', $q$select (public.team_draft_list('{"state":"waiting"}'::jsonb)->'drafts')::text$q$)::jsonb @> jsonb_build_array(jsonb_build_object('id', pg_temp.id('d1'))))::text, 'false');
  perform pg_temp.chk('SC-1', 'the link is audited as draft.sent with link matched',
    (select count(*)::text from public.admin_audit_log where target_id = pg_temp.id('d1')::text and action = 'draft.sent'
        and metadata->>'link' = 'matched' and metadata->>'activity_id' = a::text), '1');
  perform pg_temp.chk('SC-2', 'linking added only the logger''s one row', (pg_temp.rows_('r1') - n0)::text, '1');
  perform pg_temp.chk('SC-2', 'linking moved no stage', pg_temp.stage('r1'), s0);
end;
$t$;

-- ───────────────────────────── SC-1 via an agent (adversarial) ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r2', 'Agent Logged i4794');
  perform pg_temp.draft('d2', 'r2');
  v := pg_temp.log('tao', 'r2', pg_temp.email_touch('Hi, first message sent from Gmail', now() - interval '10 minutes'), true);
  perform pg_temp.chk('AGENT', 'the agent''s first touch is accepted', (pg_temp.j(v)#>>'{activity,via}'), 'claude');
  perform pg_temp.chk('AGENT', 'a backdated agent-logged touch closes the draft (M5 uses actor_email)', pg_temp.dstate('d2'), 'sent/matched');
  perform pg_temp.chk('AGENT', 'the audit names the agent',
    (select metadata->>'via' from public.admin_audit_log where target_id = pg_temp.id('d2')::text and action = 'draft.sent'), 'claude');
  -- Undo on a draft matched to an agent-logged touch only unlinks (F-8).
  v := pg_temp.unsend('tao', 'd2');
  perform pg_temp.lk('AGENT', 'Undo on the agent-matched draft succeeds', v, '%"changed": true%');
  perform pg_temp.chk('AGENT', 'the draft is waiting again', pg_temp.dstate('d2'), 'waiting/-');
  perform pg_temp.chk('AGENT', 'the agent''s touch is kept', pg_temp.touches('r2')::text, '1');
end;
$t$;

-- ───────────────────────────── SC-3 non-matches ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r3', 'Non Match i4794');
  perform pg_temp.host('r3b', 'Other Record i4794');
  perform pg_temp.draft('d3', 'r3', 'tao', 'email', interval '1 hour');
  v := pg_temp.log('tao', 'r3b', pg_temp.email_touch('Same words, other record'));
  perform pg_temp.chk('SC-3', 'a touch on another record leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  v := pg_temp.log('tao', 'r3', '{"kind":"touch","channel":"whatsapp","direction":"outbound","body":"On WhatsApp"}'::jsonb);
  perform pg_temp.chk('SC-3', 'a touch on another channel leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  v := pg_temp.log('kemi', 'r3', pg_temp.email_touch('Kemi wrote this one'));
  perform pg_temp.chk('SC-3', 'another owner''s touch leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
  values (pg_temp.id('r3'), 'touch', pg_temp.email('tao'), 'email', 'inbound', 'They wrote back', clock_timestamp(), clock_timestamp());
  perform pg_temp.chk('SC-3', 'an inbound touch leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  v := pg_temp.log('tao', 'r3', '{"kind":"note","body":"Sent the email"}'::jsonb);
  perform pg_temp.chk('SC-3', 'a note leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  v := pg_temp.log('tao', 'r3', pg_temp.email_touch('An older email', now() - interval '2 hours'));
  perform pg_temp.chk('SC-3', 'the backdated log was accepted', (v like '{%')::text, 'true');
  perform pg_temp.chk('SC-3', 'a touch from before the draft was made leaves it waiting', pg_temp.dstate('d3'), 'waiting/-');
  v := pg_temp.log('tao', 'r3', pg_temp.email_touch('The draft, sent'));
  perform pg_temp.chk('SC-3', 'then the real send closes it', pg_temp.dstate('d3'), 'sent/matched');
end;
$t$;

-- ───────────────────────────── SC-4 discarded and sent drafts ─────────────────────────────
do $t$
declare v text; a0 uuid;
begin
  perform pg_temp.host('r4', 'Closed Drafts i4794');
  perform pg_temp.draft('d4x', 'r4', 'tao', 'email', interval '3 hours');
  update public.team_drafts set state = 'discarded', discarded_at = clock_timestamp(), discarded_by = pg_temp.email('tao')
   where id = pg_temp.id('d4x');
  perform pg_temp.draft('d4s', 'r4', 'tao', 'email', interval '2 hours');
  v := pg_temp.mark('tao', 'd4s', 'Sent by hand');
  a0 := pg_temp.dact('d4s');
  v := pg_temp.log('tao', 'r4', pg_temp.email_touch('Another email'));
  perform pg_temp.chk('SC-4', 'a discarded draft is never linked', pg_temp.dstate('d4x') || '/' || coalesce(pg_temp.dact('d4x')::text, '-'), 'discarded/-/-');
  perform pg_temp.chk('SC-4', 'a sent draft keeps its own touch', (pg_temp.dact('d4s') = a0)::text || '/' || pg_temp.dstate('d4s'), 'true/sent/created');
end;
$t$;

-- ───────────────────────────── SC-5 oldest first, one per touch ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r5', 'Two Drafts i4794');
  perform pg_temp.draft('d5old', 'r5', 'tao', 'email', interval '3 hours');
  perform pg_temp.draft('d5new', 'r5', 'tao', 'email', interval '1 hour');
  v := pg_temp.log('tao', 'r5', pg_temp.email_touch('First send'));
  perform pg_temp.chk('SC-5', 'one touch closes the older draft', pg_temp.dstate('d5old'), 'sent/matched');
  perform pg_temp.chk('SC-5', 'the newer draft stays waiting', pg_temp.dstate('d5new'), 'waiting/-');
  v := pg_temp.log('tao', 'r5', pg_temp.email_touch('Second send'));
  perform pg_temp.chk('SC-5', 'a second touch closes the other', pg_temp.dstate('d5new'), 'sent/matched');
  perform pg_temp.chk('SC-5', 'the two drafts hold two different touches', (pg_temp.dact('d5old') <> pg_temp.dact('d5new'))::text, 'true');
end;
$t$;

-- ───────────────────────────── SC-6 mark-sent links an already logged email ─────────────────────────────
do $t$
declare v text; a uuid; s0 text;
begin
  perform pg_temp.host('r6', 'Already Logged i4794');
  perform pg_temp.draft('d6', 'r6');
  -- The person reaches mark-sent with the email already in the log: the draft
  -- was out of the queue (discarded) when it was logged, then restored.
  update public.team_drafts set state = 'discarded', discarded_at = clock_timestamp(), discarded_by = pg_temp.email('tao') where id = pg_temp.id('d6');
  v := pg_temp.log('tao', 'r6', pg_temp.email_touch('Already logged from Gmail'));
  a := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  update public.team_drafts set state = 'waiting', discarded_at = null, discarded_by = null where id = pg_temp.id('d6');
  s0 := pg_temp.stage('r6');
  v := pg_temp.mark('tao', 'd6', 'Already logged from Gmail');
  perform pg_temp.chk('SC-6', 'mark-sent says it linked the existing touch', pg_temp.j(v)->>'linked_existing', 'true');
  perform pg_temp.chk('SC-6', 'exactly one outbound touch for that send', pg_temp.touches('r6')::text, '1');
  perform pg_temp.chk('SC-6', 'the draft holds the existing touch', (pg_temp.dact('d6') = a)::text || '/' || pg_temp.dstate('d6'), 'true/sent/matched');
  perform pg_temp.chk('SC-6', 'no stage move on a linked send', pg_temp.stage('r6'), s0);
  perform pg_temp.chk('SC-6', 'the sent text is kept on the draft',
    (select body from public.team_drafts where id = pg_temp.id('d6')), 'Already logged from Gmail');
  v := pg_temp.mark('tao', 'd6', 'Already logged from Gmail');
  perform pg_temp.chk('SC-8', 'a repeat on a linked draft changes nothing', pg_temp.j(v)->>'changed', 'false');
  perform pg_temp.chk('SC-8', 'and adds no touch', pg_temp.touches('r6')::text, '1');
end;
$t$;

-- ───────────────────────────── SC-7 / SC-8 / SC-9 created path ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r7', 'Nothing Logged i4794', 'prospect');
  perform pg_temp.draft('d7other', 'r7', 'tao', 'email', interval '3 hours');
  perform pg_temp.draft('d7', 'r7', 'tao', 'email', interval '1 hour');
  v := pg_temp.mark('tao', 'd7', 'Written in Mingla, sent now');
  perform pg_temp.chk('SC-7', 'mark-sent with nothing logged writes a touch', pg_temp.j(v)->>'linked_existing', 'false');
  perform pg_temp.chk('SC-7', 'exactly one touch', pg_temp.touches('r7')::text, '1');
  perform pg_temp.chk('SC-7', 'the draft is sent and created', pg_temp.dstate('d7'), 'sent/created');
  perform pg_temp.chk('SC-7', 'the first-stage card moves on', pg_temp.stage('r7') || '/' || (pg_temp.j(v)->>'moved_to'), 'contacted/contacted');
  perform pg_temp.chk('SC-7', 'the trigger linked no other draft to that touch', pg_temp.dstate('d7other'), 'waiting/-');
  v := pg_temp.mark('tao', 'd7', 'Written in Mingla, sent now');
  perform pg_temp.chk('SC-8', 'a second mark-sent returns changed false', pg_temp.j(v)->>'changed', 'false');
  perform pg_temp.chk('SC-8', 'the touch count does not change', pg_temp.touches('r7')::text, '1');
  v := pg_temp.unsend('tao', 'd7');
  perform pg_temp.lk('SC-9', 'Undo on a created draft succeeds', v, '%"stage_undone": true%');
  perform pg_temp.chk('SC-9', 'its own touch is deleted', pg_temp.touches('r7')::text, '0');
  perform pg_temp.chk('SC-9', 'the stage is restored', pg_temp.stage('r7'), 'prospect');
  perform pg_temp.chk('SC-9', 'the draft is waiting again', pg_temp.dstate('d7'), 'waiting/-');
end;
$t$;

-- ───────────────────────────── SC-9 matched Undo ─────────────────────────────
do $t$
declare v text; a uuid;
begin
  perform pg_temp.host('r9', 'Matched Undo i4794');
  perform pg_temp.draft('d9', 'r9');
  v := pg_temp.log('tao', 'r9', pg_temp.email_touch('Logged by the person'));
  a := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  v := pg_temp.unsend('tao', 'd9');
  perform pg_temp.lk('SC-9', 'Undo on a matched draft succeeds', v, '%"link": "matched"%');
  perform pg_temp.chk('SC-9', 'the matched draft is waiting again with no sent fields',
    (select state || '/' || (sent_at is null and sent_activity_id is null and sent_link is null)::text from public.team_drafts where id = pg_temp.id('d9')), 'waiting/true');
  perform pg_temp.chk('SC-9', 'the touch still exists', (select count(*)::text from public.crm_activity where id = a), '1');
  perform pg_temp.chk('SC-9', 'the touch is declined for this draft',
    (select (a = any(declined_activity_ids))::text from public.team_drafts where id = pg_temp.id('d9')), 'true');
  perform pg_temp.chk('SC-9', 'Undo is audited with link matched',
    (select count(*)::text from public.admin_audit_log where target_id = pg_temp.id('d9')::text and action = 'draft.unsend' and metadata->>'link' = 'matched'), '1');
end;
$t$;

-- ───────────────────────────── SC-12 (R-1) no relink after Undo ─────────────────────────────
do $t$
declare v text; a uuid;
begin
  perform pg_temp.host('r12', 'Declined Touch i4794');
  perform pg_temp.draft('d12', 'r12');
  v := pg_temp.log('tao', 'r12', pg_temp.email_touch('A different email to the same host'));
  a := (pg_temp.j(v)#>>'{activity,id}')::uuid;
  perform pg_temp.chk('SC-12', 'the wrong email closed the draft first', pg_temp.dstate('d12'), 'sent/matched');
  v := pg_temp.unsend('tao', 'd12');
  v := pg_temp.mark('tao', 'd12', 'The draft''s own send');
  perform pg_temp.chk('SC-12', 'mark-sent writes a new touch', pg_temp.j(v)->>'linked_existing' || '/' || pg_temp.dstate('d12'), 'false/sent/created');
  perform pg_temp.chk('SC-12', 'the declined touch is not relinked', (pg_temp.dact('d12') <> a)::text, 'true');
  perform pg_temp.chk('SC-12', 'the declined touch still exists, beside the new one', pg_temp.touches('r12')::text, '2');
end;
$t$;

-- ───────────────────────────── SC-10 one touch, one draft ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.host('r10', 'One Touch i4794');
  perform pg_temp.draft('d10a', 'r10', 'tao', 'email', interval '2 hours');
  perform pg_temp.draft('d10b', 'r10', 'tao', 'email', interval '1 hour');
  v := pg_temp.log('tao', 'r10', pg_temp.email_touch('Only one email'));
  perform pg_temp.chk('SC-10', 'the first draft holds the touch', pg_temp.dstate('d10a'), 'sent/matched');
  v := pg_temp.try(format($q$update public.team_drafts set state = 'sent', sent_at = clock_timestamp(), sent_activity_id = %L::uuid, sent_link = 'matched' where id = %L::uuid$q$,
    pg_temp.dact('d10a'), pg_temp.id('d10b')));
  perform pg_temp.lk('SC-10', 'a second draft cannot claim the same touch', v, 'ERR:23505:%team_drafts_sent_activity_once%');
  perform pg_temp.chk('SC-10', 'the second draft stays waiting', pg_temp.dstate('d10b'), 'waiting/-');
  v := pg_temp.try(format($q$update public.team_drafts set state = 'sent', sent_at = clock_timestamp(), sent_activity_id = gen_random_uuid() where id = %L::uuid$q$, pg_temp.id('d10b')));
  perform pg_temp.lk('SC-10', 'a sent draft must say how it was linked', v, 'ERR:23514:%team_drafts_state_fields_check%');
end;
$t$;

-- ───────────────────────────── catalogue ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CAT', 'the trigger is AFTER INSERT, row level, on crm_activity',
    (select (tgenabled = 'O')::text || '/' || (tgtype & 1 = 1)::text || '/' || (tgtype & 2 = 0)::text || '/' || (tgtype & 4 = 4)::text
       from pg_trigger where tgrelid = 'public.crm_activity'::regclass and tgname = 'team_draft_link_logged_touch'), 'true/true/true/true');
  perform pg_temp.chk('CAT', 'no client role can run the helpers',
    (select string_agg(has_function_privilege(r, f, 'EXECUTE')::text, ',' order by r, f)
       from unnest(array['anon','authenticated']) r,
            unnest(array['public.team_draft_match_touch(public.team_drafts,public.crm_activity)',
                          'public.team_draft_link_existing(uuid,public.crm_activity,text,text)',
                          'public.team_draft_link_logged_touch()']) f), 'false,false,false,false,false,false');
  perform pg_temp.chk('CAT', 'the people functions keep their grants',
    has_function_privilege('authenticated', 'public.team_draft_mark_sent(uuid,text)', 'EXECUTE')::text || '/'
      || has_function_privilege('authenticated', 'public.team_draft_unsend(uuid)', 'EXECUTE')::text || '/'
      || has_function_privilege('anon', 'public.team_draft_mark_sent(uuid,text)', 'EXECUTE')::text, 'true/true/false');
  perform pg_temp.chk('CAT', 'every new or redefined function pins an empty search_path and the writers run as owner',
    (select string_agg(p.proname || ':' || p.prosecdef::text || ':' || array_to_string(p.proconfig, ','), ' ' order by p.proname)
       from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname in ('team_draft_match_touch','team_draft_link_existing','team_draft_link_logged_touch','team_draft_mark_sent','team_draft_unsend')),
    'team_draft_link_existing:true:search_path="" team_draft_link_logged_touch:true:search_path="" team_draft_mark_sent:true:search_path="" team_draft_match_touch:false:search_path="" team_draft_unsend:true:search_path=""');
  perform pg_temp.lk('CAT', 'an agent still cannot mark sent',
    pg_temp.agent('tao', format('select public.team_draft_mark_sent(%L::uuid, %L)::text', pg_temp.id('d3'), 'x')), 'ERR:42501:people_send%');
  perform pg_temp.lk('CAT', 'an agent still cannot Undo',
    pg_temp.agent('tao', format('select public.team_draft_unsend(%L::uuid)::text', pg_temp.id('d3'))), 'ERR:42501:people_send%');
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
  if v_all < 60 then raise exception '#4794 implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4794 implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4794 implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
