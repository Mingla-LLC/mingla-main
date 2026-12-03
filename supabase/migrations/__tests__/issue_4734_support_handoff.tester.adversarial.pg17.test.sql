-- Issue #4734 (server) -- tester adversarial suite for
-- 20290101044734_issue_4734_support_handoff_and_send_keys.sql on the fully
-- replayed PG17 schema. Angles the implementor suite does not take:
--
--   Part 1 (several sessions, dblink; fixtures committed, removed at the end)
--     R-N     four sends of one key at the same moment: one message, one
--             first answer (replayed false), every answer carries its id.
--     R-TWO   the holder hands one conversation to two different teammates at
--             the same moment: one wins, one is refused, one note, one joined
--             line, one alert.
--     R-TAKE  a hand-off racing a Take over, both orders.
--     R-SEND  a Take over racing a staff send with the holder check: the send
--             waits, is refused, and leaves no message and no key behind.
--   Part 2 (one transaction, rolled back)
--     A-ROLE  anon, a signed-in host and a signed-in staff member against the
--             key table and every #4734 function.
--     A-FORGE a forged caller argument on the service path: a host, a
--             switched-off rota member, an unknown id, a non-holder.
--     A-HAND  hand-off edges: a non-rota admin, a switched-off teammate, a
--             resolved and a closed conversation, an unknown conversation.
--     K-*     request keys: two senders, two conversations, a changed body,
--             note versus reply, key formats, the 30-day prune, a deleted
--             message, a refused send leaves no key.
--     H-*     the holder check: host never refused, unheld, self-held, absent.
--     N-*     the note never reaches the host; the joined line once.
--     P-*     the new owner's alert payload carries only the allowed keys.
--     C-*     the keyed send without a key answers today's shape.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
\getenv qa4734_pw PGPASSWORD
CREATE EXTENSION IF NOT EXISTS dblink;
select set_config('qa4734.conn', format('host=127.0.0.1 port=%s dbname=%I user=%I password=%s',
  current_setting('port'), current_database(), current_user, :'qa4734_pw'), false) is not null as conn_set;

-- ───────────────────────────── Part 1: several sessions ─────────────────────────────
create or replace function pg_temp.qa4734_cleanup() returns void
language plpgsql as $fn$
begin
  delete from public.support_audit_log where ticket_id::text like '4734ad00-0000-4000-b000-%';
  delete from public.notification_outbox where payload->>'ticket_id' like '4734ad00-0000-4000-b000-%';
  delete from public.issue_4734_support_send_keys where sender_id::text like '4734ad00-0000-4000-a000-%';
  delete from public.conversations where id::text like '4734ad00-0000-4000-c000-%';
  delete from public.support_staff where user_id::text like '4734ad00-0000-4000-a000-%';
  delete from public.admin_team_members where email like '%.qa4734@test.local';
  delete from public.profiles where id::text like '4734ad00-0000-4000-a000-%';
  delete from auth.users where id::text like '4734ad00-0000-4000-a000-%';
end;
$fn$;
select pg_temp.qa4734_cleanup();

alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users (id, email, email_confirmed_at) values
  ('4734ad00-0000-4000-a000-000000000001', 'kunle.qa4734@test.local', now()),
  ('4734ad00-0000-4000-a000-000000000002', 'ada.qa4734@test.local', now()),
  ('4734ad00-0000-4000-a000-000000000003', 'zara.qa4734@test.local', now()),
  ('4734ad00-0000-4000-a000-000000000004', 'host.qa4734@test.local', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('kunle.qa4734@test.local', 'growth', 'active', now()), ('ada.qa4734@test.local', 'growth', 'active', now()),
  ('zara.qa4734@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role, display_name) values
  ('4734ad00-0000-4000-a000-000000000001', true, true, 'staff', 'Kunle Q'),
  ('4734ad00-0000-4000-a000-000000000002', true, true, 'staff', 'Ada Q'),
  ('4734ad00-0000-4000-a000-000000000003', true, false, 'staff', 'Zara Q');
insert into public.conversations (id) select ('4734ad00-0000-4000-c000-00000000020' || i)::uuid from generate_series(1, 6) i;
-- Resolved, so no request card opens; Kunle holds 2, 3, 4, 5 and 6.
insert into public.support_tickets (id, conversation_id, subject, status, origin, visibility, requester_user_id, assigned_staff_id)
select ('4734ad00-0000-4000-b000-00000000010' || i)::uuid, ('4734ad00-0000-4000-c000-00000000020' || i)::uuid,
       'Race ' || i, 'resolved', 'staff', 'person', '4734ad00-0000-4000-a000-000000000004',
       case when i = 1 then null else '4734ad00-0000-4000-a000-000000000001'::uuid end
  from generate_series(1, 6) i;

do $race$
declare
  v_conn text := current_setting('qa4734.conn');
  v_r jsonb[] := array[]::jsonb[];
  v_one jsonb; v_two jsonb; v_busy integer; v_n bigint; v_holder uuid; i integer;
  v_send text := $q$select r::text, (pg_sleep(%s) is null) from (select public.issue_4734_post_support_message(
      p_ticket_id => '4734ad00-0000-4000-b000-000000000101', p_sender_id => '4734ad00-0000-4000-a000-000000000001',
      p_as_staff => true, p_content => 'Four at once', p_is_internal => true,
      p_request_key => 'outbox:qa4734-four-at-once') r offset 0) s$q$;
begin
  -- R-N: four sessions, one key.
  for i in 1..4 loop perform dblink_connect('qa4734_' || i, v_conn); end loop;
  perform dblink_send_query('qa4734_1', format(v_send, '1'));
  perform pg_sleep(0.2);
  for i in 2..4 loop perform dblink_send_query('qa4734_' || i, format(v_send, '0')); end loop;
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('qa4734_2') + dblink_is_busy('qa4734_3') + dblink_is_busy('qa4734_4');
  for i in 1..4 loop
    begin
      select (x.r)::jsonb into v_one from dblink_get_result('qa4734_' || i) as x(r text, slept boolean);
    exception when others then v_one := jsonb_build_object('error', sqlerrm);
    end;
    perform * from dblink_get_result('qa4734_' || i) as x(r text, slept boolean);
    v_r := v_r || v_one;
  end loop;
  select count(*) into v_n from public.messages where conversation_id = '4734ad00-0000-4000-c000-000000000201' and content = 'Four at once';
  if v_busy <> 3 then raise exception 'R-N FAIL: the later sends did not wait (busy=%)', v_busy; end if;
  if v_n <> 1 then raise exception 'R-N FAIL: % messages for one key', v_n; end if;
  if (select count(distinct e->>'message_id') from unnest(v_r) e) <> 1 or (select bool_or(e->>'message_id' is null) from unnest(v_r) e)
     or (select count(*) from unnest(v_r) e where e->>'replayed' = 'false') <> 1
     or (select count(*) from unnest(v_r) e where e->>'replayed' = 'true') <> 3 then
    raise exception 'R-N FAIL: answers %', v_r;
  end if;
  if (select count(*) from public.issue_4734_support_send_keys where sender_id = '4734ad00-0000-4000-a000-000000000001'
        and request_key = 'outbox:qa4734-four-at-once' and message_id = (v_r[1]->>'message_id')::uuid) <> 1 then
    raise exception 'R-N FAIL: the key row does not point at the one message';
  end if;
  raise notice 'PASS R-N four sends of one key at once: one message, one first answer, three replays with its id';

  -- R-TWO: Kunle holds 102 and hands it to Ada and to Zara at the same moment.
  perform dblink_send_query('qa4734_1', $q$select r::text, (pg_sleep(1) is null) from (select public.issue_4734_hand_support_ticket(
      '4734ad00-0000-4000-b000-000000000102', '4734ad00-0000-4000-a000-000000000001', '4734ad00-0000-4000-a000-000000000002') r offset 0) s$q$);
  perform pg_sleep(0.2);
  perform dblink_send_query('qa4734_2', $q$select public.issue_4734_hand_support_ticket(
      '4734ad00-0000-4000-b000-000000000102', '4734ad00-0000-4000-a000-000000000001', '4734ad00-0000-4000-a000-000000000003')::text, true$q$);
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('qa4734_2');
  select (x.r)::jsonb into v_one from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  perform * from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_two from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  exception when others then v_two := jsonb_build_object('error', sqlerrm);
  end;
  perform * from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  select assigned_staff_id into v_holder from public.support_tickets where id = '4734ad00-0000-4000-b000-000000000102';
  if v_busy <> 1 then raise exception 'R-TWO FAIL: the second hand-off did not wait'; end if;
  if v_one->>'status' is distinct from 'handed_off' or v_holder is distinct from '4734ad00-0000-4000-a000-000000000002'::uuid
     or coalesce(v_two->>'error', '') not like '%claimed_by_other%' then
    raise exception 'R-TWO FAIL: first=% second=% holder=%', v_one, v_two, v_holder;
  end if;
  if (select count(*) from public.messages where conversation_id = '4734ad00-0000-4000-c000-000000000202' and is_internal and content like '% handed this to %') <> 1
     or (select count(*) from public.messages where conversation_id = '4734ad00-0000-4000-c000-000000000202' and message_type = 'system' and content like '% from Mingla joined') <> 1
     or (select count(*) from public.notification_outbox where payload->>'ticket_id' = '4734ad00-0000-4000-b000-000000000102' and payload ? 'handed_off') <> 1
     or (select count(*) from public.support_audit_log where ticket_id = '4734ad00-0000-4000-b000-000000000102' and metadata ? 'handed_off') <> 1 then
    raise exception 'R-TWO FAIL: writes were not exactly one note, one joined line, one alert and one audit row';
  end if;
  raise notice 'PASS R-TWO two targets at once: Ada wins, Zara refused claimed_by_other, one note, joined line, alert and audit row';

  -- R-TAKE (a): Kunle hands 103 to Ada while Zara takes it over.
  perform dblink_send_query('qa4734_1', $q$select r::text, (pg_sleep(1) is null) from (select public.issue_4734_hand_support_ticket(
      '4734ad00-0000-4000-b000-000000000103', '4734ad00-0000-4000-a000-000000000001', '4734ad00-0000-4000-a000-000000000002') r offset 0) s$q$);
  perform pg_sleep(0.2);
  perform dblink_send_query('qa4734_2', $q$select public.claim_support_ticket('4734ad00-0000-4000-b000-000000000103', '4734ad00-0000-4000-a000-000000000003', true)::text, true$q$);
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('qa4734_2');
  select (x.r)::jsonb into v_one from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  perform * from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_two from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  exception when others then v_two := jsonb_build_object('error', sqlerrm);
  end;
  perform * from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  select assigned_staff_id into v_holder from public.support_tickets where id = '4734ad00-0000-4000-b000-000000000103';
  if v_busy <> 1 or v_one->>'status' is distinct from 'handed_off' or v_two->>'status' is distinct from 'took_over'
     or v_holder is distinct from '4734ad00-0000-4000-a000-000000000003'::uuid then
    raise exception 'R-TAKE FAIL (hand first): busy=% hand=% take=% holder=%', v_busy, v_one, v_two, v_holder;
  end if;
  raise notice 'PASS R-TAKE hand-off first: the Take over waits, then takes it from Ada; no error, no deadlock';

  -- R-TAKE (b): Zara takes 104 over while Kunle hands it to Ada.
  perform dblink_send_query('qa4734_1', $q$select r::text, (pg_sleep(1) is null) from (select public.claim_support_ticket(
      '4734ad00-0000-4000-b000-000000000104', '4734ad00-0000-4000-a000-000000000003', true) r offset 0) s$q$);
  perform pg_sleep(0.2);
  perform dblink_send_query('qa4734_2', $q$select public.issue_4734_hand_support_ticket(
      '4734ad00-0000-4000-b000-000000000104', '4734ad00-0000-4000-a000-000000000001', '4734ad00-0000-4000-a000-000000000002')::text, true$q$);
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('qa4734_2');
  select (x.r)::jsonb into v_one from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  perform * from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_two from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  exception when others then v_two := jsonb_build_object('error', sqlerrm);
  end;
  perform * from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  select assigned_staff_id into v_holder from public.support_tickets where id = '4734ad00-0000-4000-b000-000000000104';
  if v_busy <> 1 or coalesce(v_two->>'error', '') not like '%claimed_by_other%' or v_holder is distinct from '4734ad00-0000-4000-a000-000000000003'::uuid
     or (select count(*) from public.messages where conversation_id = '4734ad00-0000-4000-c000-000000000204' and content like '% handed this to %') <> 0
     or (select count(*) from public.notification_outbox where payload->>'ticket_id' = '4734ad00-0000-4000-b000-000000000104' and payload ? 'handed_off') <> 0 then
    raise exception 'R-TAKE FAIL (take first): busy=% take=% hand=% holder=%', v_busy, v_one, v_two, v_holder;
  end if;
  raise notice 'PASS R-TAKE Take over first: the hand-off waits, is refused claimed_by_other, writes no note and no alert';

  -- R-SEND: Zara takes 105 over while Kunle sends into it with the holder check.
  perform dblink_send_query('qa4734_1', $q$select r::text, (pg_sleep(1) is null) from (select public.claim_support_ticket(
      '4734ad00-0000-4000-b000-000000000105', '4734ad00-0000-4000-a000-000000000003', true) r offset 0) s$q$);
  perform pg_sleep(0.2);
  perform dblink_send_query('qa4734_2', $q$select public.issue_4734_post_support_message(
      p_ticket_id => '4734ad00-0000-4000-b000-000000000105', p_sender_id => '4734ad00-0000-4000-a000-000000000001',
      p_as_staff => true, p_content => 'Raced the Take over', p_is_internal => true,
      p_request_key => 'outbox:qa4734-raced-take', p_holder_check => true)::text, true$q$);
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('qa4734_2');
  perform * from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  perform * from dblink_get_result('qa4734_1') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_two from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  exception when others then v_two := jsonb_build_object('error', sqlerrm);
  end;
  perform * from dblink_get_result('qa4734_2') as x(r text, slept boolean);
  if v_busy <> 1 or coalesce(v_two->>'error', '') not like '%held_by_other%'
     or (select count(*) from public.messages where conversation_id = '4734ad00-0000-4000-c000-000000000205' and content = 'Raced the Take over') <> 0
     or (select count(*) from public.issue_4734_support_send_keys where request_key = 'outbox:qa4734-raced-take') <> 0 then
    raise exception 'R-SEND FAIL: busy=% send=%', v_busy, v_two;
  end if;
  raise notice 'PASS R-SEND a Take over racing a held-checked send: the send waits, is refused held_by_other, no message, no key';

  for i in 1..4 loop perform dblink_disconnect('qa4734_' || i); end loop;
end;
$race$;
select pg_temp.qa4734_cleanup();

-- ───────────────────────────── Part 2: one transaction ─────────────────────────────
begin;

create temp table qa_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into qa_people (who, id, email) values
  ('kun', '4734ad00-0000-4000-a000-000000000011', 'kunle.qa4734@test.local'),
  ('ada', '4734ad00-0000-4000-a000-000000000012', 'ada.qa4734@test.local'),
  ('zar', '4734ad00-0000-4000-a000-000000000013', 'zara.qa4734@test.local'),
  ('dis', '4734ad00-0000-4000-a000-000000000014', 'dee.qa4734@test.local'),
  ('adm', '4734ad00-0000-4000-a000-000000000015', 'boss.qa4734@test.local'),
  ('hst', '4734ad00-0000-4000-a000-000000000016', 'host.qa4734@test.local'),
  ('nam', '4734ad00-0000-4000-a000-000000000017', 'noname.qa4734@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from qa_people;
-- kun, ada, nam: team + rota (nam has no display name anywhere). zar: rota,
-- Away. dis: team, rota row switched off. adm: an active admin, not on the
-- rota. hst: a host.
insert into public.admin_users (email, role, status, accepted_at) values ('boss.qa4734@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('kunle.qa4734@test.local', 'growth', 'active', now()), ('ada.qa4734@test.local', 'growth', 'active', now()),
  ('zara.qa4734@test.local', 'growth', 'active', now()), ('dee.qa4734@test.local', 'growth', 'active', now()),
  ('noname.qa4734@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role, display_name) values
  ('4734ad00-0000-4000-a000-000000000011', true, true, 'staff', 'Kunle Adeyemi'),
  ('4734ad00-0000-4000-a000-000000000012', true, true, 'staff', 'Ada Obi'),
  ('4734ad00-0000-4000-a000-000000000013', true, false, 'staff', 'Zara Bello'),
  ('4734ad00-0000-4000-a000-000000000014', false, true, 'staff', 'Dee Off'),
  ('4734ad00-0000-4000-a000-000000000017', true, true, 'staff', null);

create temp table qa_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create function pg_temp.uid(p_who text) returns uuid language sql as $fn$ select id from qa_people where who = p_who $fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into qa_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 500), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into qa_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 500), '<null>'), p_pattern));
$fn$;
create function pg_temp.try(p_sql text) returns text
language plpgsql as $fn$
declare v_out text; v_detail text;
begin
  execute p_sql into v_out;
  return v_out;
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return 'ERR:' || sqlstate || ':' || sqlerrm || ':' || coalesce(v_detail, '');
end;
$fn$;
-- Run as a signed-in user (p_who) or as anon (p_who null).
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  if p_who is not null then select id, email into strict v_id, v_email from qa_people where who = p_who; end if;
  begin
    if p_who is null then
      set local role anon;
      perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
      perform set_config('request.jwt.claim.sub', '', true);
    else
      set local role authenticated;
      perform set_config('request.jwt.claim.sub', v_id::text, true);
      perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    end if;
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.hand(p_ticket uuid, p_from uuid, p_to uuid) returns text
language sql as $fn$
  select pg_temp.try(format('select public.issue_4734_hand_support_ticket(%L::uuid, %L::uuid, %L::uuid)::text', p_ticket, p_from, p_to))
$fn$;
create function pg_temp.send(p_ticket uuid, p_who text, p_staff boolean, p_content text, p_key text, p_hold boolean, p_internal boolean default false) returns text
language sql as $fn$
  select pg_temp.try(format('select public.issue_4734_post_support_message(p_ticket_id => %L::uuid, p_sender_id => %L::uuid, p_as_staff => %L, p_content => %L, p_is_internal => %L, p_request_key => %L, p_holder_check => %L)::text',
    p_ticket, pg_temp.uid(p_who), p_staff, p_content, p_internal, p_key, p_hold))
$fn$;
-- Everything a hand-off or a send could write for one conversation.
create function pg_temp.writes(p_ticket uuid) returns text
language sql as $fn$
  select (select count(*) from public.messages m join public.support_tickets st on st.conversation_id = m.conversation_id where st.id = p_ticket)::text
    || '/' || (select count(*) from public.support_audit_log a where a.ticket_id = p_ticket)::text
    || '/' || (select count(*) from public.notification_outbox o where o.payload->>'ticket_id' = p_ticket::text)::text
    || '/' || (select count(*) from public.conversation_participants cp join public.support_tickets st on st.conversation_id = cp.conversation_id where st.id = p_ticket)::text
    || '/' || (select count(*) from public.issue_4734_support_send_keys k where k.ticket_id = p_ticket)::text
    || '/' || (select coalesce(assigned_staff_id::text, 'none') || ':' || status from public.support_tickets where id = p_ticket)
$fn$;
create function pg_temp.msgs(p_ticket uuid, p_content text) returns text
language sql as $fn$
  select count(*)::text from public.messages m join public.support_tickets st on st.conversation_id = m.conversation_id
   where st.id = p_ticket and m.content = p_content
$fn$;

-- Staff-origin conversations (no request card), the host a participant.
create temp table qa_t (k text primary key, id uuid not null, conv uuid not null) on commit drop;
do $s$
declare k text; v_conv uuid; v_st uuid;
begin
  foreach k in array array['OPEN', 'HELD', 'RES', 'CLOSED', 'KEY', 'KEY2', 'HOLD', 'NOTE', 'COMPAT', 'COMPAT2'] loop
    insert into public.conversations (linked_entity_type) values ('support') returning id into v_conv;
    insert into public.support_tickets (conversation_id, subject, status, origin, visibility, requester_user_id, assigned_staff_id)
    values (v_conv, 'Payout question ' || k,
            case k when 'RES' then 'resolved' when 'CLOSED' then 'closed' else 'open' end,
            'staff', 'person', pg_temp.uid('hst'),
            case when k in ('HELD', 'HOLD') then pg_temp.uid('ada') else null end)
    returning id into v_st;
    insert into public.conversation_participants (conversation_id, user_id) values (v_conv, pg_temp.uid('hst'));
    insert into qa_t values (k, v_st, v_conv);
  end loop;
end;
$s$;
create function pg_temp.t(p_k text) returns uuid language sql as $fn$ select id from qa_t where k = p_k $fn$;

-- ───────────────────────────── A-ROLE ─────────────────────────────
do $t$
declare r text; v_sql text;
begin
  foreach r in array array['anon', 'hst', 'kun'] loop
    foreach v_sql in array array[
      'select count(*)::text from public.issue_4734_support_send_keys',
      format('insert into public.issue_4734_support_send_keys (sender_id, request_key, ticket_id) values (%L, %L, %L) returning 1', pg_temp.uid('kun'), 'outbox:forged-by-client', pg_temp.t('OPEN')),
      'delete from public.issue_4734_support_send_keys returning 1',
      format('select public.issue_4734_hand_support_ticket(%L::uuid, %L::uuid, %L::uuid)::text', pg_temp.t('OPEN'), pg_temp.uid('kun'), pg_temp.uid('ada')),
      format('select count(*)::text from public.issue_4734_support_teammates(%L::uuid)', pg_temp.uid('kun')),
      format('select public.issue_4734_post_support_message(p_ticket_id => %L::uuid, p_sender_id => %L::uuid, p_as_staff => true, p_content => %L, p_request_key => %L)::text',
        pg_temp.t('OPEN'), pg_temp.uid('kun'), 'client direct', 'outbox:client-direct')] loop
      perform pg_temp.lk('A-ROLE', r || ' is refused: ' || left(v_sql, 60),
        pg_temp.as_(case when r = 'anon' then null else r end, v_sql), 'ERR:42501:%');
    end loop;
  end loop;
  perform pg_temp.chk('A-ROLE', 'nothing a client tried was written', pg_temp.writes(pg_temp.t('OPEN')), '0/0/0/1/0/none:open');
end;
$t$;

-- ───────────────────────────── A-FORGE (service path, forged caller ids) ─────────────────────────────
do $t$
declare v_before text := pg_temp.writes(pg_temp.t('OPEN'));
begin
  perform pg_temp.lk('A-FORGE', 'a host as the caller cannot hand off', pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('hst'), pg_temp.uid('ada')), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('A-FORGE', 'a switched-off rota member as the caller cannot hand off', pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('dis'), pg_temp.uid('ada')), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('A-FORGE', 'an unknown id as the caller cannot hand off', pg_temp.hand(pg_temp.t('OPEN'), gen_random_uuid(), pg_temp.uid('ada')), 'ERR:42501:forbidden:%');
  perform pg_temp.chk('A-FORGE', 'every forged caller wrote nothing', pg_temp.writes(pg_temp.t('OPEN')), v_before);
  perform pg_temp.chk('A-FORGE', 'the teammates list is empty for a host caller',
    (select count(*)::text from public.issue_4734_support_teammates(pg_temp.uid('hst'))), '0');
  perform pg_temp.chk('A-FORGE', 'the teammates list is empty for a switched-off rota member',
    (select count(*)::text from public.issue_4734_support_teammates(pg_temp.uid('dis'))), '0');
  perform pg_temp.chk('A-FORGE', 'the teammates list is empty for a null caller',
    (select count(*)::text from public.issue_4734_support_teammates(null)), '0');
  perform pg_temp.chk('A-FORGE', 'an admin off the rota sees the whole enabled rota, never the switched-off one',
    (select string_agg(t.name, ',' order by t.name) from public.issue_4734_support_teammates(pg_temp.uid('adm')) t
      where t.user_id in (select id from qa_people)), 'A Mingla teammate,Ada Obi,Kunle Adeyemi,Zara Bello');
  perform pg_temp.chk('A-FORGE', 'no teammate name is ever an email',
    (select count(*)::text from public.issue_4734_support_teammates(pg_temp.uid('adm')) t where t.name like '%@%'), '0');
  -- Zara is not the holder of Ada's conversation: refused with Ada's name, nothing written.
  v_before := pg_temp.writes(pg_temp.t('HELD'));
  perform pg_temp.chk('A-FORGE', 'a staff member who is not the holder cannot hand a held conversation',
    pg_temp.hand(pg_temp.t('HELD'), pg_temp.uid('zar'), pg_temp.uid('kun')), 'ERR:PT409:claimed_by_other:Ada Obi');
  perform pg_temp.chk('A-FORGE', 'that refusal wrote nothing', pg_temp.writes(pg_temp.t('HELD')), v_before);
end;
$t$;

-- ───────────────────────────── A-HAND (edges) ─────────────────────────────
do $t$
declare v_before text; v_out text;
begin
  v_before := pg_temp.writes(pg_temp.t('OPEN'));
  perform pg_temp.lk('A-HAND', 'an admin who is not on the rota cannot be handed a conversation',
    pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('kun'), pg_temp.uid('adm')), 'ERR:22023:teammate_unavailable:%');
  perform pg_temp.lk('A-HAND', 'a switched-off rota member cannot be handed a conversation',
    pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('kun'), pg_temp.uid('dis')), 'ERR:22023:teammate_unavailable:%');
  perform pg_temp.lk('A-HAND', 'a host cannot be handed a conversation',
    pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('kun'), pg_temp.uid('hst')), 'ERR:22023:teammate_unavailable:%');
  perform pg_temp.lk('A-HAND', 'an unknown conversation is P0002',
    pg_temp.hand(gen_random_uuid(), pg_temp.uid('kun'), pg_temp.uid('ada')), 'ERR:P0002:ticket_not_found:%');
  perform pg_temp.chk('A-HAND', 'the refusals wrote nothing', pg_temp.writes(pg_temp.t('OPEN')), v_before);

  v_before := pg_temp.writes(pg_temp.t('CLOSED'));
  perform pg_temp.lk('A-HAND', 'a closed conversation is refused ticket_closed',
    pg_temp.hand(pg_temp.t('CLOSED'), pg_temp.uid('kun'), pg_temp.uid('ada')), 'ERR:PT409:ticket_closed:%');
  perform pg_temp.chk('A-HAND', 'the closed refusal wrote nothing', pg_temp.writes(pg_temp.t('CLOSED')), v_before);

  v_out := pg_temp.hand(pg_temp.t('RES'), pg_temp.uid('kun'), pg_temp.uid('zar'));
  perform pg_temp.chk('A-HAND', 'a resolved conversation can be handed on (spec: any status but closed)', v_out::jsonb->>'status', 'handed_off');
  perform pg_temp.chk('A-HAND', 'the resolved conversation stays resolved, held by Zara (Away)',
    (select assigned_staff_id::text || ':' || status from public.support_tickets where id = pg_temp.t('RES')), pg_temp.uid('zar')::text || ':resolved');
  -- An admin off the rota may hand an unheld conversation (they pass the staff check).
  v_out := pg_temp.hand(pg_temp.t('OPEN'), pg_temp.uid('adm'), pg_temp.uid('ada'));
  perform pg_temp.chk('A-HAND', 'an admin off the rota can hand an unheld conversation', v_out::jsonb->>'status', 'handed_off');
  perform pg_temp.chk('A-HAND', 'the note names the admin by a non-email fallback',
    (select count(*)::text from public.messages where conversation_id = (select conv from qa_t where k = 'OPEN') and is_internal and content like '%@%'), '0');
end;
$t$;

-- ───────────────────────────── K: request keys ─────────────────────────────
do $t$
declare v_a jsonb; v_b jsonb; v_c jsonb; v_out text; v_k text;
begin
  -- Two senders, one key: two messages.
  v_a := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'kunle shared key', 'outbox:qa-shared-0001', false)::jsonb;
  v_b := pg_temp.send(pg_temp.t('KEY'), 'ada', true, 'ada shared key', 'outbox:qa-shared-0001', false)::jsonb;
  perform pg_temp.chk('K-SENDER', 'the same key from two senders makes two messages, neither replayed',
    (v_a->>'replayed') || '/' || (v_b->>'replayed') || '/' || ((v_a->>'message_id') <> (v_b->>'message_id'))::text, 'false/false/true');

  -- One sender, one key, two conversations.
  v_out := pg_temp.send(pg_temp.t('KEY2'), 'kun', true, 'second conversation', 'outbox:qa-shared-0001', false);
  perform pg_temp.lk('K-TICKET', 'the same key on another conversation is request_key_conflict', v_out, 'ERR:PT409:request_key_conflict:%');
  perform pg_temp.chk('K-TICKET', 'nothing reached the second conversation', pg_temp.msgs(pg_temp.t('KEY2'), 'second conversation'), '0');
  perform pg_temp.chk('K-TICKET', 'the key still points at the first conversation and message',
    (select ticket_id::text || '/' || message_id::text from public.issue_4734_support_send_keys
      where sender_id = pg_temp.uid('kun') and request_key = 'outbox:qa-shared-0001'), pg_temp.t('KEY')::text || '/' || (v_a->>'message_id'));

  -- A replay with different words: the first message comes back, nothing changes.
  v_c := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'EDITED words', 'outbox:qa-shared-0001', false)::jsonb;
  perform pg_temp.chk('K-BODY', 'a replay with a different body returns the first message, replayed',
    (v_c->>'message_id') || '/' || (v_c->>'replayed'), (v_a->>'message_id') || '/true');
  perform pg_temp.chk('K-BODY', 'the different body was never posted and the first is unchanged',
    pg_temp.msgs(pg_temp.t('KEY'), 'EDITED words') || '/' || pg_temp.msgs(pg_temp.t('KEY'), 'kunle shared key'), '0/1');

  -- Note versus reply under one key: the note comes back, nothing reaches the host.
  v_a := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'team only words', 'outbox:qa-note-first', false, true)::jsonb;
  v_b := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'team only words', 'outbox:qa-note-first', false, false)::jsonb;
  perform pg_temp.chk('K-NOTE', 'a key first used for a note, replayed as a reply, returns the note (is_internal true, replayed)',
    (v_b->>'message_id' = v_a->>'message_id')::text || '/' || (v_b->>'is_internal') || '/' || (v_b->>'replayed'), 'true/true/true');
  perform pg_temp.chk('K-NOTE', 'no host-visible copy was posted',
    (select count(*)::text from public.messages where conversation_id = (select conv from qa_t where k = 'KEY') and content = 'team only words' and not is_internal), '0');

  -- Key formats, the same rule as the edge function's.
  foreach v_k in array array['short77', repeat('x', 129), '', '        ', 'abc def gh', 'clé-ünïcode-key', E'abcdefgh\n', E'abcdefgh\nijkl', 'abcdefgh;drop', 'outbox:abc/def'] loop
    perform pg_temp.lk('K-FORMAT', format('key %s is refused requestKey_invalid', left(quote_literal(v_k), 30)),
      pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'bad key', v_k, false), 'ERR:22023:requestKey_invalid:%');
  end loop;
  perform pg_temp.chk('K-FORMAT', 'no refused key posted or stored anything',
    pg_temp.msgs(pg_temp.t('KEY'), 'bad key') || '/' || (select count(*)::text from public.issue_4734_support_send_keys where sender_id = pg_temp.uid('kun') and request_key not like 'outbox:qa-%'), '0/0');
  foreach v_k in array array['abcdefgh', repeat('Z', 128), 'A:b_c-D9:e_f-G8'] loop
    perform pg_temp.chk('K-FORMAT', format('key of length %s at the edge is accepted', length(v_k)),
      pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'edge key ' || v_k, v_k, false)::jsonb->>'replayed', 'false');
  end loop;
end;
$t$;

-- The 30-day prune, only for the sender who sends.
do $t$
declare v_old_msg uuid; v_new jsonb; v_kept jsonb;
begin
  v_old_msg := (pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'month old', 'outbox:qa-month-old', false)::jsonb->>'message_id')::uuid;
  perform pg_temp.send(pg_temp.t('KEY'), 'ada', true, 'ada month old', 'outbox:qa-ada-month-old', false);
  perform pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'four weeks old', 'outbox:qa-four-weeks', false);
  update public.issue_4734_support_send_keys set created_at = now() - interval '31 days'
   where request_key in ('outbox:qa-month-old', 'outbox:qa-ada-month-old');
  update public.issue_4734_support_send_keys set created_at = now() - interval '29 days' where request_key = 'outbox:qa-four-weeks';
  v_kept := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'four weeks old', 'outbox:qa-four-weeks', false)::jsonb;
  perform pg_temp.chk('K-PRUNE', 'a 29-day-old key still replays', v_kept->>'replayed', 'true');
  perform pg_temp.chk('K-PRUNE', 'that send pruned Kunle''s 31-day-old key',
    (select count(*)::text from public.issue_4734_support_send_keys where request_key = 'outbox:qa-month-old'), '0');
  perform pg_temp.chk('K-PRUNE', 'and never another sender''s 31-day-old key',
    (select count(*)::text from public.issue_4734_support_send_keys where request_key = 'outbox:qa-ada-month-old' and sender_id = pg_temp.uid('ada')), '1');
  v_new := pg_temp.send(pg_temp.t('KEY'), 'kun', true, 'month old', 'outbox:qa-month-old', false)::jsonb;
  perform pg_temp.chk('K-PRUNE', 'a key reused after the prune posts a new message',
    (v_new->>'replayed') || '/' || ((v_new->>'message_id')::uuid <> v_old_msg)::text || '/' || pg_temp.msgs(pg_temp.t('KEY'), 'month old'), 'false/true/2');
end;
$t$;

-- A deleted message frees its key; a refused send never holds one.
do $t$
declare v_a jsonb; v_b jsonb; v_out text;
begin
  v_a := pg_temp.send(pg_temp.t('KEY'), 'ada', true, 'to be deleted', 'outbox:qa-deleted', false)::jsonb;
  delete from public.messages where id = (v_a->>'message_id')::uuid;
  v_b := pg_temp.send(pg_temp.t('KEY'), 'ada', true, 'to be deleted', 'outbox:qa-deleted', false)::jsonb;
  perform pg_temp.chk('K-DELETED', 'after the message is deleted the key posts again, once',
    (v_b->>'replayed') || '/' || pg_temp.msgs(pg_temp.t('KEY'), 'to be deleted') || '/'
    || (select (message_id = (v_b->>'message_id')::uuid)::text from public.issue_4734_support_send_keys where sender_id = pg_temp.uid('ada') and request_key = 'outbox:qa-deleted'),
    'false/1/true');
  v_out := pg_temp.send(pg_temp.t('CLOSED'), 'kun', true, 'into a closed one', 'outbox:qa-closed-send', false);
  perform pg_temp.lk('K-REFUSED', 'a keyed send into a closed conversation is refused', v_out, 'ERR:%');
  perform pg_temp.chk('K-REFUSED', 'and leaves no key behind',
    (select count(*)::text from public.issue_4734_support_send_keys where request_key = 'outbox:qa-closed-send'), '0');
end;
$t$;

-- ───────────────────────────── H: the holder check ─────────────────────────────
do $t$
declare v_out text; v_before text;
begin
  -- HOLD is Ada's.
  v_before := pg_temp.writes(pg_temp.t('HOLD'));
  perform pg_temp.chk('H-REFUSE', 'Kunle with the holder check into Ada''s conversation is refused with her name',
    pg_temp.send(pg_temp.t('HOLD'), 'kun', true, 'kunle held', 'outbox:qa-hold-kun', true), 'ERR:PT409:held_by_other:Ada Obi');
  perform pg_temp.chk('H-REFUSE', 'that refusal wrote nothing, no key either', pg_temp.writes(pg_temp.t('HOLD')), v_before);
  perform pg_temp.chk('H-HOST', 'the host with the holder check is never refused',
    pg_temp.send(pg_temp.t('HOLD'), 'hst', false, 'host with check', 'outbox:qa-hold-host', true)::jsonb->>'replayed', 'false');
  perform pg_temp.chk('H-SELF', 'Ada with the holder check into her own conversation posts',
    pg_temp.send(pg_temp.t('HOLD'), 'ada', true, 'ada own', 'outbox:qa-hold-ada', true)::jsonb->>'replayed', 'false');
  perform pg_temp.chk('H-ABSENT', 'Kunle without the holder check posts into Ada''s conversation (the Admin desk path)',
    pg_temp.send(pg_temp.t('HOLD'), 'kun', true, 'kunle desk', 'outbox:qa-hold-desk', false)::jsonb->>'replayed', 'false');
  perform pg_temp.chk('H-ABSENT', 'Kunle with no key and no check posts too',
    pg_temp.send(pg_temp.t('HOLD'), 'kun', true, 'kunle bare', null, false)::jsonb->>'replayed', 'false');
  perform pg_temp.chk('H-UNHELD', 'the holder check into a conversation nobody has posts',
    pg_temp.send(pg_temp.t('KEY2'), 'kun', true, 'unheld check', 'outbox:qa-hold-unheld', true)::jsonb->>'replayed', 'false');
  -- The refused key is free: once Ada hands it to Kunle, his same key posts.
  perform pg_temp.hand(pg_temp.t('HOLD'), pg_temp.uid('ada'), pg_temp.uid('kun'));
  perform pg_temp.chk('H-RETRY', 'after the hand-off the refused key posts, once',
    (pg_temp.send(pg_temp.t('HOLD'), 'kun', true, 'kunle held', 'outbox:qa-hold-kun', true)::jsonb->>'replayed') || '/' || pg_temp.msgs(pg_temp.t('HOLD'), 'kunle held'), 'false/1');
  -- A holder with no display name anywhere: the name is the fallback, never the email.
  update public.support_tickets set assigned_staff_id = pg_temp.uid('nam') where id = pg_temp.t('HOLD');
  perform pg_temp.chk('H-NAME', 'a holder without a name gives the fallback, not an email',
    pg_temp.send(pg_temp.t('HOLD'), 'kun', true, 'nameless', 'outbox:qa-hold-nameless', true), 'ERR:PT409:held_by_other:A Mingla teammate');
end;
$t$;

-- ───────────────────────────── N: the note and the joined line ─────────────────────────────
do $t$
declare v_conv uuid := (select conv from qa_t where k = 'NOTE');
begin
  perform pg_temp.hand(pg_temp.t('NOTE'), pg_temp.uid('kun'), pg_temp.uid('ada'));
  perform pg_temp.hand(pg_temp.t('NOTE'), pg_temp.uid('kun'), pg_temp.uid('ada'));
  perform pg_temp.hand(pg_temp.t('NOTE'), pg_temp.uid('zar'), pg_temp.uid('ada'));
  perform pg_temp.chk('N-ONCE', 'one hand-off and two repeats: one note, one joined line',
    (select count(*) filter (where is_internal and content = 'Kunle Adeyemi handed this to Ada Obi.')::text || '/'
          || count(*) filter (where not is_internal and message_type = 'system' and content = 'Ada Obi from Mingla joined')::text
       from public.messages where conversation_id = v_conv), '1/1');
  perform pg_temp.chk('N-HOST', 'the host never reads the team-only note',
    pg_temp.as_('hst', format('select count(*)::text from public.messages where conversation_id = %L and content like %L', v_conv, '%handed this to%')), '0');
  perform pg_temp.chk('N-HOST', 'the host reads the joined line',
    pg_temp.as_('hst', format('select count(*)::text from public.messages where conversation_id = %L and content = %L', v_conv, 'Ada Obi from Mingla joined')), '1');
  perform pg_temp.chk('N-STAFF', 'a staff member reads the note',
    pg_temp.as_('zar', format('select count(*)::text from public.messages where conversation_id = %L and content like %L', v_conv, '%handed this to%')), '1');
  -- NOTE had no Work request: the hand-off opens one (the #4677 claim rule) and Ada owns it.
  perform pg_temp.chk('N-NOCARD', 'a conversation with no Work request gets exactly one, owned by the new holder',
    (select count(*)::text from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = pg_temp.t('NOTE'))
    || '/' || (select string_agg(p.email, ',') from public.ops_work_links l join public.ops_work_people p on p.card_id = l.card_id and p.role = 'owner'
                where l.kind = 'support_conversation' and l.target_id = pg_temp.t('NOTE')), '1/ada.qa4734@test.local');
end;
$t$;

-- ───────────────────────────── P: the new owner's alert ─────────────────────────────
do $t$
declare v_payload jsonb;
begin
  select o.payload into v_payload from public.notification_outbox o
   where o.payload->>'ticket_id' = pg_temp.t('NOTE')::text and o.payload ? 'handed_off';
  perform pg_temp.chk('P-KEYS', 'the payload holds exactly the allowed keys',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v_payload) k),
    'admin_link,deep_link,handed_off,message_id,priority,push,subject,ticket_id');
  perform pg_temp.chk('P-KEYS', 'no name and no note text anywhere in the payload',
    (v_payload::text like '%Kunle%' or v_payload::text like '%Ada Obi%' or v_payload::text like '%handed this%' or v_payload::text like '%@%')::text, 'false');
  perform pg_temp.chk('P-ONE', 'exactly one alert after one hand-off and two repeats, to Ada only',
    (select string_agg(user_id::text, ',') from public.notification_outbox where payload->>'ticket_id' = pg_temp.t('NOTE')::text and payload ? 'handed_off'),
    pg_temp.uid('ada')::text);
  perform pg_temp.chk('P-AWAY', 'an Away new owner is still pushed, as a ticket''s assignee is on a Host reply',
    (select payload->>'push' from public.notification_outbox where payload->>'ticket_id' = pg_temp.t('RES')::text and payload ? 'handed_off' and user_id = pg_temp.uid('zar')), 'true');
end;
$t$;

-- ───────────────────────────── C: the keyed send without a key ─────────────────────────────
do $t$
declare v_old jsonb; v_new jsonb;
begin
  v_old := public.issue_4382_post_support_message(p_ticket_id => pg_temp.t('COMPAT'), p_sender_id => pg_temp.uid('kun'),
    p_as_staff => true, p_content => 'compat old');
  v_new := public.issue_4734_post_support_message(p_ticket_id => pg_temp.t('COMPAT2'), p_sender_id => pg_temp.uid('kun'),
    p_as_staff => true, p_content => 'compat new', p_holder_check => false);
  perform pg_temp.chk('C-SHAPE', 'the keyed send answers today''s keys plus replayed',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v_new) k),
    (select string_agg(k, ',' order by k) from (select jsonb_object_keys(v_old) k union all select 'replayed') x));
  perform pg_temp.chk('C-SHAPE', 'and the same values but the ids',
    (v_new - 'message_id' - 'ticket_id' - 'replayed')::text, (v_old - 'message_id' - 'ticket_id')::text);
  perform pg_temp.chk('C-SHAPE', 'with no key nothing is stored',
    (select count(*)::text from public.issue_4734_support_send_keys where ticket_id = pg_temp.t('COMPAT2')), '0');
end;
$t$;

-- ───────────────────────────── Result ─────────────────────────────
do $r$
declare v record; v_fail integer := 0; v_all integer := 0;
begin
  for v in select * from qa_results order by seq loop
    v_all := v_all + 1;
    if v.ok then
      raise notice 'PASS % %', v.test, v.label;
    else
      v_fail := v_fail + 1;
      raise warning 'FAIL % % (%)', v.test, v.label, v.detail;
    end if;
  end loop;
  if v_fail > 0 then raise exception '#4734 tester adversarial: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4734 tester adversarial: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
