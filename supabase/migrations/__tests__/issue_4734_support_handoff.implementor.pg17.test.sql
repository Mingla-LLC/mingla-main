-- MINGLA-INVARIANT: I-4734-HANDOFF | issue #4734 | issue_4734_hand_support_ticket hands a support conversation from its holder (or any staff member while nobody holds it) to an enabled rota teammate: the teammate holds it, a team-only note reads "{from} handed this to {to}.", the host sees "{to} from Mingla joined" (never on an internal conversation), the request's first owner is the teammate; a third holder is refused PT409 claimed_by_other with nothing written, a repeat is already_theirs with nothing written, and two hand-offs at the same moment give one winner and one 409 (T-HAND, T-REFUSE, T-INTERNAL, R-HAND here).
-- MINGLA-INVARIANT: I-4734-HANDOFF-ALERT | issue #4734 | a real hand-off queues exactly one business.support_ticket_reply outbox row (push true, handed_off true, deep link mingla-business://support/{ticket}) for the new owner only, through issue_3988_enqueue_alert; already_theirs, every refusal and the caller get none (T-ALERT here).
-- MINGLA-INVARIANT: I-4734-SEND-KEY | issue #4734 | issue_4734_post_support_message posts one message per (sender, request key): a repeat or a concurrent repeat from the same sender returns that message (replayed) and writes nothing, a different sender's same key is its own message, the same key on another conversation is PT409 request_key_conflict, a deleted message lets the key post again; a staff send with the holder check into a conversation another staff member holds is PT409 held_by_other with nothing posted, a host send never is (T-KEY, T-HOLD, R-KEY here).
-- MINGLA-INVARIANT: I-4734-SEND-KEYS-PRIVATE | issue #4734 | issue_4734_support_send_keys has RLS on, no anon or authenticated privilege, is not in any publication, and the three #4734 functions are service role only (T-AUTH here).
--
-- Issue #4734 (server) -- implementor suite for
-- 20290101044734_issue_4734_support_handoff_and_send_keys.sql on the fully
-- replayed PG17 schema.
--
--   Part 1 (two sessions, dblink): fixtures are committed so a second
--   session can see them, and removed at the end.
--     R-KEY   the same key from the same sender at the same moment: one
--             message, both answers carry its id, the second waits.
--     R-HAND  two hand-offs of one conversation at the same moment: one
--             wins, the other is refused claimed_by_other; one note.
--   Part 2 (one transaction, rolled back):
--     T-AUTH     grants, RLS, publication, security definer.
--     T-TEAM     the teammates list.
--     T-HAND     a hand-off and what it writes; already_theirs.
--     T-REFUSE   every refusal writes nothing.
--     T-INTERNAL an internal conversation: the note, no joined line.
--     T-ALERT    (inside T-HAND, T-REFUSE, T-INTERNAL) the new owner's one
--                alert; none on already_theirs, a refusal, or to the caller.
--     T-KEY      request keys.
--     T-HOLD     the holder check.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
\getenv t4734_pw PGPASSWORD
CREATE EXTENSION IF NOT EXISTS dblink;
-- The second sessions connect over TCP as this user (as the #3645 suites do).
select set_config('t4734.conn', format('host=127.0.0.1 port=%s dbname=%I user=%I password=%s',
  current_setting('port'), current_database(), current_user, :'t4734_pw'), false) is not null as conn_set;

-- ───────────────────────────── Part 1: two sessions ─────────────────────────────
create or replace function pg_temp.t4734_cleanup() returns void
language plpgsql as $fn$
begin
  delete from public.support_audit_log where ticket_id in ('47340000-0000-4000-b000-000000000101', '47340000-0000-4000-b000-000000000102');
  delete from public.notification_outbox where payload->>'ticket_id' in ('47340000-0000-4000-b000-000000000101', '47340000-0000-4000-b000-000000000102');
  delete from public.conversations where id in ('47340000-0000-4000-b000-000000000201', '47340000-0000-4000-b000-000000000202');
  delete from public.issue_4734_support_send_keys where sender_id in (select id from auth.users where id::text like '47340000-0000-4000-a000-%');
  delete from public.support_staff where user_id::text like '47340000-0000-4000-a000-%';
  delete from public.admin_team_members where email like '%.r4734@test.local';
  delete from public.profiles where id::text like '47340000-0000-4000-a000-%';
  delete from auth.users where id::text like '47340000-0000-4000-a000-%';
end;
$fn$;
select pg_temp.t4734_cleanup();

alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users (id, email, email_confirmed_at) values
  ('47340000-0000-4000-a000-000000000001', 'kunle.r4734@test.local', now()),
  ('47340000-0000-4000-a000-000000000002', 'ada.r4734@test.local', now()),
  ('47340000-0000-4000-a000-000000000003', 'zara.r4734@test.local', now()),
  ('47340000-0000-4000-a000-000000000004', 'host.r4734@test.local', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('kunle.r4734@test.local', 'growth', 'active', now()), ('ada.r4734@test.local', 'growth', 'active', now()),
  ('zara.r4734@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role, display_name) values
  ('47340000-0000-4000-a000-000000000001', true, true, 'staff', 'Kunle R'),
  ('47340000-0000-4000-a000-000000000002', true, true, 'staff', 'Ada R'),
  ('47340000-0000-4000-a000-000000000003', true, true, 'staff', 'Zara R');
insert into public.conversations (id) values ('47340000-0000-4000-b000-000000000201'), ('47340000-0000-4000-b000-000000000202');
-- Resolved, so a hand-off opens no request card; the sends are team notes.
insert into public.support_tickets (id, conversation_id, subject, status, origin, visibility, requester_user_id) values
  ('47340000-0000-4000-b000-000000000101', '47340000-0000-4000-b000-000000000201', 'Race one', 'resolved', 'staff', 'person', '47340000-0000-4000-a000-000000000004'),
  ('47340000-0000-4000-b000-000000000102', '47340000-0000-4000-b000-000000000202', 'Race two', 'resolved', 'staff', 'person', '47340000-0000-4000-a000-000000000004');

do $race$
declare
  v_conn text := current_setting('t4734.conn');
  v_a jsonb; v_b jsonb; v_busy integer; v_msgs bigint; v_notes bigint; v_holder uuid;
  v_send text := $q$select r::text, (pg_sleep(%s) is null) from (select public.issue_4734_post_support_message(
      p_ticket_id => '47340000-0000-4000-b000-000000000101', p_sender_id => '47340000-0000-4000-a000-000000000001',
      p_as_staff => true, p_content => 'Same key, same moment', p_is_internal => true,
      p_request_key => 'outbox:r4734-same-key') r offset 0) s$q$;
begin
  -- R-KEY
  perform dblink_connect('r4734_a', v_conn);
  perform dblink_connect('r4734_b', v_conn);
  perform dblink_send_query('r4734_a', format(v_send, '1'));
  perform pg_sleep(0.2);
  perform dblink_send_query('r4734_b', format(v_send, '0'));
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('r4734_b');
  select (x.r)::jsonb into v_a from dblink_get_result('r4734_a') as x(r text, slept boolean);
  perform * from dblink_get_result('r4734_a') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_b from dblink_get_result('r4734_b') as x(r text, slept boolean);
  exception when others then
    v_b := jsonb_build_object('error', sqlerrm);
  end;
  perform * from dblink_get_result('r4734_b') as x(r text, slept boolean);
  select count(*) into v_msgs from public.messages
   where conversation_id = '47340000-0000-4000-b000-000000000201' and content = 'Same key, same moment';
  if v_busy <> 1 then raise exception 'R-KEY FAIL: the second send did not wait (busy=%)', v_busy; end if;
  if v_msgs <> 1 then raise exception 'R-KEY FAIL: % messages for one key', v_msgs; end if;
  if (v_a->>'message_id') is null or (v_a->>'message_id') is distinct from (v_b->>'message_id')
     or (v_a->>'replayed') <> 'false' or (v_b->>'replayed') <> 'true' then
    raise exception 'R-KEY FAIL: a=% b=%', v_a, v_b;
  end if;
  raise notice 'PASS R-KEY one key at the same moment: one message, both answers carry its id, the second replayed';

  -- R-HAND: Kunle hands to Ada while Zara hands to Kunle.
  perform dblink_send_query('r4734_a', $q$select r::text, (pg_sleep(1) is null) from (select public.issue_4734_hand_support_ticket(
      '47340000-0000-4000-b000-000000000102', '47340000-0000-4000-a000-000000000001', '47340000-0000-4000-a000-000000000002') r offset 0) s$q$);
  perform pg_sleep(0.2);
  perform dblink_send_query('r4734_b', $q$select coalesce((select public.issue_4734_hand_support_ticket(
      '47340000-0000-4000-b000-000000000102', '47340000-0000-4000-a000-000000000003', '47340000-0000-4000-a000-000000000001'))::text, 'none'), true$q$);
  perform pg_sleep(0.2);
  v_busy := dblink_is_busy('r4734_b');
  select (x.r)::jsonb into v_a from dblink_get_result('r4734_a') as x(r text, slept boolean);
  perform * from dblink_get_result('r4734_a') as x(r text, slept boolean);
  begin
    select (x.r)::jsonb into v_b from dblink_get_result('r4734_b') as x(r text, slept boolean);
  exception when others then
    v_b := jsonb_build_object('error', sqlerrm);
  end;
  perform dblink_disconnect('r4734_a');
  perform dblink_disconnect('r4734_b');
  select assigned_staff_id into v_holder from public.support_tickets where id = '47340000-0000-4000-b000-000000000102';
  select count(*) into v_notes from public.messages
   where conversation_id = '47340000-0000-4000-b000-000000000202' and is_internal and content like '% handed this to %';
  if v_busy <> 1 then raise exception 'R-HAND FAIL: the second hand-off did not wait (busy=%)', v_busy; end if;
  if (v_a->>'status') is distinct from 'handed_off' or v_holder is distinct from '47340000-0000-4000-a000-000000000002'::uuid then
    raise exception 'R-HAND FAIL: first a=% holder=%', v_a, v_holder;
  end if;
  if coalesce(v_b->>'error', '') not like '%claimed_by_other%' then
    raise exception 'R-HAND FAIL: the second hand-off was not refused: %', v_b;
  end if;
  if v_notes <> 1 then raise exception 'R-HAND FAIL: % hand-off notes', v_notes; end if;
  select count(*) into v_notes from public.notification_outbox
   where payload->>'ticket_id' = '47340000-0000-4000-b000-000000000102' and payload ? 'handed_off'
     and user_id = '47340000-0000-4000-a000-000000000002';
  if v_notes <> 1 or (select count(*) from public.notification_outbox
       where payload->>'ticket_id' = '47340000-0000-4000-b000-000000000102' and payload ? 'handed_off') <> 1 then
    raise exception 'R-HAND FAIL: the race did not queue exactly one alert, to Ada';
  end if;
  raise notice 'PASS R-HAND two hand-offs at the same moment: one wins, the other is refused claimed_by_other, one note, one alert to the winner''s target';
end;
$race$;

select pg_temp.t4734_cleanup();

-- ───────────────────────────── Part 2: one transaction ─────────────────────────────
begin;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('kun',  '47340000-0000-4000-a000-000000000011', 'kunle.t4734@test.local'),
  ('ada',  '47340000-0000-4000-a000-000000000012', 'ada.t4734@test.local'),
  ('zar',  '47340000-0000-4000-a000-000000000013', 'zara.t4734@test.local'),
  ('dis',  '47340000-0000-4000-a000-000000000014', 'dee.t4734@test.local'),
  ('off',  '47340000-0000-4000-a000-000000000015', 'off.t4734@test.local'),
  ('sth',  '47340000-0000-4000-a000-000000000016', 'seth.t4734@test.local'),
  ('cus',  '47340000-0000-4000-a000-000000000017', 'cus.t4734@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
-- kun: admin + rota (available). ada: team + rota (available). zar: team +
-- rota (away). dis: team, rota row switched off. off: a rota row but not on
-- the team. sth: admin, not on the rota. cus: a host.
insert into public.admin_users (email, role, status, accepted_at) values
  ('kunle.t4734@test.local', 'admin', 'active', now()), ('seth.t4734@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('ada.t4734@test.local', 'growth', 'active', now()), ('zara.t4734@test.local', 'growth', 'active', now()),
  ('dee.t4734@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role, display_name) values
  ('47340000-0000-4000-a000-000000000011', true, true, 'staff', 'Kunle Adeyemi'),
  ('47340000-0000-4000-a000-000000000012', true, true, 'staff', 'Ada Obi'),
  ('47340000-0000-4000-a000-000000000013', true, false, 'staff', 'Zara Bello'),
  ('47340000-0000-4000-a000-000000000014', false, true, 'staff', 'Dee Off'),
  ('47340000-0000-4000-a000-000000000015', true, true, 'staff', 'Off Team');
update public.ops_request_settings set owner_emails = array['kunle.t4734@test.local'] where id;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;
create function pg_temp.uid(p_who text) returns uuid language sql as $fn$ select id from tx_people where who = p_who $fn$;
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid
language sql as $fn$ insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id $fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, p_got is not distinct from p_want,
          format('got %s, want %s', coalesce(left(p_got, 500), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false),
          format('got %s, want like %s', coalesce(left(p_got, 500), '<null>'), p_pattern));
$fn$;
-- Run a statement as the service role path does (the functions are called
-- directly); a refusal comes back as ERR:sqlstate:message:detail.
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
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', v_id::text, true);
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
create function pg_temp.hand(p_ticket uuid, p_from text, p_to text) returns text
language sql as $fn$
  select pg_temp.try(format('select public.issue_4734_hand_support_ticket(%L::uuid, %L::uuid, %L::uuid)::text',
    p_ticket, pg_temp.uid(p_from), pg_temp.uid(p_to)))
$fn$;
create function pg_temp.send(p_ticket uuid, p_who text, p_staff boolean, p_content text, p_key text, p_hold boolean) returns text
language sql as $fn$
  select pg_temp.try(format('select public.issue_4734_post_support_message(p_ticket_id => %L::uuid, p_sender_id => %L::uuid, p_as_staff => %L, p_content => %L, p_request_key => %L, p_holder_check => %L)::text',
    p_ticket, pg_temp.uid(p_who), p_staff, p_content, p_key, p_hold))
$fn$;
create function pg_temp.writes(p_ticket uuid) returns text
language sql as $fn$
  select (select count(*) from public.messages m join public.support_tickets st on st.conversation_id = m.conversation_id where st.id = p_ticket)::text
    || '/' || (select count(*) from public.support_audit_log a where a.ticket_id = p_ticket)::text
    || '/' || (select coalesce(assigned_staff_id::text, 'none') || ':' || status from public.support_tickets where id = p_ticket)
$fn$;

-- The hand-off alerts queued for a conversation: who gets them, in name order.
create function pg_temp.handed(p_ticket uuid) returns text
language sql as $fn$
  select coalesce(string_agg(p.who, ',' order by p.who), 'none')
    from public.notification_outbox o join tx_people p on p.id = o.user_id
   where o.category_key = 'business.support_ticket_reply'
     and o.payload->>'ticket_id' = p_ticket::text
     and o.payload ? 'handed_off'
$fn$;
-- Every support alert for a conversation that reached one person.
create function pg_temp.alerts_to(p_ticket uuid, p_who text) returns text
language sql as $fn$
  select count(*)::text from public.notification_outbox o
   where o.user_id = pg_temp.uid(p_who) and o.payload->>'ticket_id' = p_ticket::text
     and o.category_key = 'business.support_ticket_reply'
$fn$;

-- A request's first owner as the Support panel lists it.
create function pg_temp.first_owner(p_card uuid) returns text
language sql as $fn$
  select x->'owners'->0->>'email'
    from jsonb_array_elements((pg_temp.as_('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x
   where (x->>'card_id')::uuid = p_card
$fn$;

insert into public.creator_accounts (id) values ('47340000-0000-4000-a000-000000000017') on conflict (id) do nothing;
do $s$
declare b uuid;
begin
  insert into public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency, contact_email)
  values (gen_random_uuid(), pg_temp.uid('cus'), 'Harmattan Club T4734', 't4734-harmattan-' || substr(md5(random()::text), 1, 8), 'stripe', 'US', 'USD', 'USD', 't4734@example.test')
  returning id into b;
  perform pg_temp.keep('BRAND', b);
end;
$s$;

-- A host conversation (with its request card), a second one, an internal one.
do $s$
declare v text; v_st uuid; v_conv uuid; i integer;
begin
  for i in 1..3 loop
    v_st := gen_random_uuid();
    v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
      v_st, 'host', 'payouts', '', 'Payout question ' || i, '{}', '{}', pg_temp.id('BRAND')));
    if v is distinct from v_st::text then raise exception 'setup ticket %: %', i, v; end if;
    perform pg_temp.keep('ST' || i, v_st);
  end loop;
  insert into public.conversations default values returning id into v_conv;
  insert into public.support_tickets (conversation_id, subject, status, origin, visibility)
  values (v_conv, 'Team only', 'open', 'staff', 'internal') returning id into v_st;
  perform pg_temp.keep('INT', v_st);
end;
$s$;

-- ───────────────────────────── T-AUTH ─────────────────────────────
do $t$
declare f text; r text;
begin
  foreach f in array array['public.issue_4734_post_support_message(uuid,uuid,boolean,text,uuid[],boolean,timestamptz,text,text,text,boolean)',
                           'public.issue_4734_hand_support_ticket(uuid,uuid,uuid)', 'public.issue_4734_support_teammates(uuid)'] loop
    foreach r in array array['anon', 'authenticated'] loop
      perform pg_temp.chk('T-AUTH', f || ': ' || r || ' cannot execute', has_function_privilege(r, f, 'EXECUTE')::text, 'false');
    end loop;
    perform pg_temp.chk('T-AUTH', f || ': service_role can execute', has_function_privilege('service_role', f, 'EXECUTE')::text, 'true');
    perform pg_temp.chk('T-AUTH', f || ': PUBLIC holds nothing',
      (select exists (select 1 from aclexplode((select proacl from pg_proc where oid = f::regprocedure)) a where a.grantee = 0)::text), 'false');
    perform pg_temp.chk('T-AUTH', f || ': security definer with search_path pinned',
      (select (p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))::text from pg_proc p where p.oid = f::regprocedure), 'true');
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    perform pg_temp.chk('T-AUTH', 'send keys: ' || r || ' cannot read or write',
      (has_table_privilege(r, 'public.issue_4734_support_send_keys', 'SELECT') or has_table_privilege(r, 'public.issue_4734_support_send_keys', 'INSERT')
       or has_table_privilege(r, 'public.issue_4734_support_send_keys', 'UPDATE') or has_table_privilege(r, 'public.issue_4734_support_send_keys', 'DELETE'))::text, 'false');
  end loop;
  perform pg_temp.chk('T-AUTH', 'send keys: RLS on, no policies',
    (select relrowsecurity::text from pg_class where oid = 'public.issue_4734_support_send_keys'::regclass)
    || '/' || (select count(*)::text from pg_policies where tablename = 'issue_4734_support_send_keys'), 'true/0');
  perform pg_temp.chk('T-AUTH', 'send keys: in no publication (Realtime included)',
    (select count(*)::text from pg_publication_tables where schemaname = 'public' and tablename = 'issue_4734_support_send_keys'), '0');
  perform pg_temp.lk('T-AUTH', 'a signed-in user reading send keys is refused',
    pg_temp.as_('kun', 'select count(*)::text from public.issue_4734_support_send_keys'), 'ERR:42501:%');
  perform pg_temp.lk('T-AUTH', 'a signed-in staff member cannot call the hand-off',
    pg_temp.as_('kun', format('select public.issue_4734_hand_support_ticket(%L::uuid, %L::uuid, %L::uuid)::text', pg_temp.id('ST1'), pg_temp.uid('kun'), pg_temp.uid('ada'))), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── T-TEAM ─────────────────────────────
do $t$
declare v text;
begin
  select string_agg(name || ':' || available::text, ',' order by o) into v
    from public.issue_4734_support_teammates(pg_temp.uid('kun')) with ordinality t(user_id, name, available, o)
   where user_id::text like '47340000-%';
  perform pg_temp.chk('T-TEAM', 'Kunle sees the enabled rota minus himself, available first, names never emails', v, 'Ada Obi:true,Zara Bello:false');
  select string_agg(name, ',' order by name) into v
    from public.issue_4734_support_teammates(pg_temp.uid('ada')) where user_id::text like '47340000-%';
  perform pg_temp.chk('T-TEAM', 'Ada sees Kunle and Zara, not the off-rota, off-team or not-rota people', v, 'Kunle Adeyemi,Zara Bello');
  perform pg_temp.chk('T-TEAM', 'a host caller gets nobody',
    (select count(*)::text from public.issue_4734_support_teammates(pg_temp.uid('cus'))), '0');
  perform pg_temp.chk('T-TEAM', 'a null caller gets nobody',
    (select count(*)::text from public.issue_4734_support_teammates(null)), '0');
  perform pg_temp.chk('T-TEAM', 'no name is an email',
    (select count(*)::text from public.issue_4734_support_teammates(pg_temp.uid('sth')) where name like '%@%'), '0');
end;
$t$;

-- ───────────────────────────── T-HAND ─────────────────────────────
do $t$
declare v text; j jsonb; v_st uuid := pg_temp.id('ST1'); v_conv uuid; v_card uuid; v_before text;
begin
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  perform pg_temp.chk('T-HAND', 'setup: the host conversation has a request card, nobody has it',
    (v_card is not null)::text || '/' || coalesce((select assigned_staff_id::text from public.support_tickets where id = v_st), 'none'), 'true/none');

  -- Nobody has it: any staff member may hand it on.
  j := pg_temp.hand(v_st, 'kun', 'ada')::jsonb;
  perform pg_temp.chk('T-HAND', 'Kunle hands an unclaimed conversation to Ada',
    (j->>'status') || '/' || (j->>'assigned_staff_id') || '/' || (j->>'handed_from_name') || '/' || (j->>'handed_to_name'),
    'handed_off/' || pg_temp.uid('ada') || '/Kunle Adeyemi/Ada Obi');
  perform pg_temp.chk('T-HAND', 'Ada has it, open, and is a participant',
    (select (assigned_staff_id = pg_temp.uid('ada'))::text || '/' || status from public.support_tickets where id = v_st)
    || '/' || exists (select 1 from public.conversation_participants where conversation_id = v_conv and user_id = pg_temp.uid('ada'))::text, 'true/open/true');
  perform pg_temp.chk('T-HAND', 'the team-only note, sent by Kunle',
    (select string_agg(content || ':' || is_internal::text || ':' || (sender_id = pg_temp.uid('kun'))::text || ':' || sender_role_snapshot, ' | ')
       from public.messages where conversation_id = v_conv and content like '%handed this to%'),
    'Kunle Adeyemi handed this to Ada Obi.:true:true:Mingla Support');
  perform pg_temp.chk('T-HAND', 'the host sees "Ada Obi from Mingla joined"',
    (select string_agg(content || ':' || coalesce(is_internal, false)::text || ':' || coalesce(sender_id::text, 'none'), ' | ')
       from public.messages where conversation_id = v_conv and message_type = 'system' and content like '%from Mingla joined'),
    'Ada Obi from Mingla joined:false:none');
  perform pg_temp.chk('T-HAND', 'audited as a hand-off from Kunle to Ada',
    (select string_agg(action || ':' || (metadata->>'handed_off') || ':' || (metadata->>'from') || ':' || (metadata->>'to'), ' | ')
       from public.support_audit_log where ticket_id = v_st and metadata ? 'handed_off'),
    'ticket_claimed:true:' || pg_temp.uid('kun') || ':' || pg_temp.uid('ada'));
  perform pg_temp.chk('T-HAND', 'the request''s first owner is Ada (Support panel)', pg_temp.first_owner(v_card), 'ada.t4734@test.local');
  perform pg_temp.chk('T-HAND', 'Ada is an owner on the card', ('ada.t4734@test.local' = any (public.ops_card_people(v_card, 'owner')))::text, 'true');
  perform pg_temp.chk('T-ALERT', 'the hand-off queues exactly one alert, to Ada', pg_temp.handed(v_st), 'ada');
  perform pg_temp.chk('T-ALERT', 'it is the staff support type, push on, opening the thread, keyed by the note',
    (select string_agg(o.status || '|' || (o.payload->>'push') || '|' || (o.payload->>'handed_off') || '|' || (o.payload->>'deep_link')
              || '|' || (o.payload->>'subject') || '|' || ((o.payload->>'message_id')::uuid = m.id)::text
              || '|' || (o.idempotency_key = 'business.support_ticket_reply:handed:' || v_st::text || ':' || m.id::text)::text, ' ; ')
       from public.notification_outbox o
       join public.messages m on m.conversation_id = v_conv and m.content like '%handed this to%'
      where o.payload->>'ticket_id' = v_st::text and o.payload ? 'handed_off'),
    'pending|true|true|mingla-business://support/' || v_st::text || '|Payout question 1|true|true');
  perform pg_temp.chk('T-ALERT', 'nothing reaches Kunle, who handed it', pg_temp.alerts_to(v_st, 'kun'), '0');

  -- A repeat is retry-safe: already_theirs, nothing written.
  v_before := pg_temp.writes(v_st);
  j := pg_temp.hand(v_st, 'kun', 'ada')::jsonb;
  perform pg_temp.chk('T-HAND', 'repeating a finished hand-off is already_theirs', (j->>'status') || '/' || (j->>'assigned_staff_id'), 'already_theirs/' || pg_temp.uid('ada'));
  perform pg_temp.chk('T-HAND', 'and writes nothing', pg_temp.writes(v_st), v_before);
  perform pg_temp.chk('T-ALERT', 'already_theirs queues no second alert', pg_temp.handed(v_st), 'ada');

  -- The holder hands it on, to someone Away.
  j := pg_temp.hand(v_st, 'ada', 'zar')::jsonb;
  perform pg_temp.chk('T-HAND', 'Ada (the holder) hands it to Zara, who is Away', (j->>'status') || '/' || (j->>'handed_to_name'), 'handed_off/Zara Bello');
  perform pg_temp.chk('T-HAND', 'Zara is the request''s first owner now', pg_temp.first_owner(v_card), 'zara.t4734@test.local');
  perform pg_temp.chk('T-ALERT', 'the next hand-off alerts Zara (Away: the new owner is pushed anyway), not Ada again',
    pg_temp.handed(v_st) || '/' || pg_temp.alerts_to(v_st, 'zar') || '/' || pg_temp.alerts_to(v_st, 'ada')
    || '/' || (select string_agg(o.payload->>'push', ',') from public.notification_outbox o
                where o.user_id = pg_temp.uid('zar') and o.payload->>'ticket_id' = v_st::text), 'ada,zar/1/1/true');
end;
$t$;

-- ───────────────────────────── T-REFUSE ─────────────────────────────
do $t$
declare v text; v_st uuid := pg_temp.id('ST1'); v_before text; v_st2 uuid := pg_temp.id('ST2');
begin
  v_before := pg_temp.writes(v_st);
  v := pg_temp.hand(v_st, 'kun', 'ada');
  perform pg_temp.chk('T-REFUSE', 'Kunle cannot hand Zara''s conversation (third holder)', v, 'ERR:PT409:claimed_by_other:Zara Bello');
  perform pg_temp.chk('T-REFUSE', 'the refusal writes nothing', pg_temp.writes(v_st), v_before);
  v := pg_temp.hand(v_st, 'zar', 'zar');
  perform pg_temp.chk('T-REFUSE', 'nobody hands to themselves', v, 'ERR:22023:cannot_hand_to_self:');
  v := pg_temp.hand(v_st, 'zar', 'dis');
  perform pg_temp.chk('T-REFUSE', 'a teammate switched off the rota is unavailable', v, 'ERR:22023:teammate_unavailable:');
  v := pg_temp.hand(v_st, 'zar', 'off');
  perform pg_temp.chk('T-REFUSE', 'a rota row off the team is unavailable', v, 'ERR:22023:teammate_unavailable:');
  v := pg_temp.hand(v_st, 'zar', 'sth');
  perform pg_temp.chk('T-REFUSE', 'an admin not on the rota is unavailable', v, 'ERR:22023:teammate_unavailable:');
  v := pg_temp.hand(v_st, 'zar', 'cus');
  perform pg_temp.chk('T-REFUSE', 'a host is unavailable', v, 'ERR:22023:teammate_unavailable:');
  v := pg_temp.hand(v_st2, 'cus', 'ada');
  perform pg_temp.chk('T-REFUSE', 'a host cannot hand a conversation', v, 'ERR:42501:forbidden:');
  v := pg_temp.hand(v_st2, 'off', 'ada');
  perform pg_temp.chk('T-REFUSE', 'a rota row off the team cannot hand a conversation', v, 'ERR:42501:forbidden:');
  v := pg_temp.hand(gen_random_uuid(), 'kun', 'ada');
  perform pg_temp.chk('T-REFUSE', 'a missing conversation is not found', v, 'ERR:P0002:ticket_not_found:');
  v := pg_temp.try('select public.issue_4734_hand_support_ticket(null, null, null)::text');
  perform pg_temp.chk('T-REFUSE', 'missing arguments are refused', v, 'ERR:22023:ticket_from_and_to_required:');
  perform pg_temp.chk('T-REFUSE', 'after every refusal Zara still has it, nothing written', pg_temp.writes(v_st), v_before);
  update public.support_tickets set status = 'closed' where id = v_st2;
  v_before := pg_temp.writes(v_st2);
  v := pg_temp.hand(v_st2, 'kun', 'ada');
  perform pg_temp.chk('T-REFUSE', 'a closed conversation is refused', v, 'ERR:PT409:ticket_closed:');
  perform pg_temp.chk('T-REFUSE', 'and nothing is written', pg_temp.writes(v_st2), v_before);
  perform pg_temp.chk('T-ALERT', 'no refusal queued an alert', pg_temp.handed(v_st) || '/' || pg_temp.handed(v_st2), 'ada,zar/none');
end;
$t$;

-- ───────────────────────────── T-INTERNAL ─────────────────────────────
do $t$
declare j jsonb; v_st uuid := pg_temp.id('INT'); v_conv uuid;
begin
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  j := pg_temp.hand(v_st, 'kun', 'ada')::jsonb;
  perform pg_temp.chk('T-INTERNAL', 'an internal conversation is handed on', j->>'status', 'handed_off');
  perform pg_temp.chk('T-INTERNAL', 'its team note is written',
    (select count(*)::text from public.messages where conversation_id = v_conv and is_internal and content = 'Kunle Adeyemi handed this to Ada Obi.'), '1');
  perform pg_temp.chk('T-INTERNAL', 'no joined line (there is no host)',
    (select count(*)::text from public.messages where conversation_id = v_conv and message_type = 'system'), '0');
  perform pg_temp.chk('T-ALERT', 'an internal hand-off pushes Ada once too, not Kunle',
    pg_temp.handed(v_st) || '/' || pg_temp.alerts_to(v_st, 'kun'), 'ada/0');
end;
$t$;

-- ───────────────────────────── T-KEY ─────────────────────────────
do $t$
declare j jsonb; j2 jsonb; v text; v_st uuid := pg_temp.id('ST3'); v_conv uuid; v_before text; v_outbox bigint;
begin
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  j := pg_temp.send(v_st, 'kun', true, 'First answer', 'outbox:t4734-key-one', false)::jsonb;
  perform pg_temp.chk('T-KEY', 'a new key posts once', (j->>'replayed') || '/' || ((j->>'message_id') is not null)::text, 'false/true');
  perform pg_temp.chk('T-KEY', 'the key row points at the message',
    (select (message_id = (j->>'message_id')::uuid)::text from public.issue_4734_support_send_keys where sender_id = pg_temp.uid('kun') and request_key = 'outbox:t4734-key-one'), 'true');
  v_before := pg_temp.writes(v_st);
  select count(*) into v_outbox from public.notification_outbox;
  j2 := pg_temp.send(v_st, 'kun', true, 'First answer', 'outbox:t4734-key-one', false)::jsonb;
  perform pg_temp.chk('T-KEY', 'the same key again returns the first message, replayed',
    (j2->>'message_id') || '/' || (j2->>'replayed') || '/' || (j2->>'status'), (j->>'message_id') || '/true/' || (j->>'status'));
  perform pg_temp.chk('T-KEY', 'and writes nothing (messages, audit, ticket, alerts)',
    pg_temp.writes(v_st) || '/' || (select count(*) from public.notification_outbox)::text, v_before || '/' || v_outbox::text);

  -- Another sender's same key is their own message, never Kunle's.
  j2 := pg_temp.send(v_st, 'ada', true, 'Ada''s answer', 'outbox:t4734-key-one', false)::jsonb;
  perform pg_temp.chk('T-KEY', 'the same key from Ada is a new message of her own',
    (j2->>'replayed') || '/' || ((j2->>'message_id') <> (j->>'message_id'))::text
    || '/' || (select (sender_id = pg_temp.uid('ada'))::text from public.messages where id = (j2->>'message_id')::uuid), 'false/true/true');

  -- The same key on another conversation is refused.
  v_before := pg_temp.writes(pg_temp.id('ST2'));
  v := pg_temp.send(pg_temp.id('ST2'), 'kun', true, 'Wrong place', 'outbox:t4734-key-one', false);
  perform pg_temp.chk('T-KEY', 'a key replayed against another conversation is refused', v, 'ERR:PT409:request_key_conflict:');
  perform pg_temp.chk('T-KEY', 'and nothing is posted there', pg_temp.writes(pg_temp.id('ST2')), v_before);

  -- Key format.
  perform pg_temp.chk('T-KEY', 'a short key is refused', pg_temp.send(v_st, 'kun', true, 'x', 'short', false), 'ERR:22023:requestKey_invalid:');
  perform pg_temp.chk('T-KEY', 'a key with a space is refused', pg_temp.send(v_st, 'kun', true, 'x', 'outbox key one', false), 'ERR:22023:requestKey_invalid:');
  perform pg_temp.chk('T-KEY', 'a 129-character key is refused', pg_temp.send(v_st, 'kun', true, 'x', repeat('k', 129), false), 'ERR:22023:requestKey_invalid:');
  perform pg_temp.lk('T-KEY', 'a 128-character key is accepted', pg_temp.send(v_st, 'kun', true, 'Long key', repeat('k', 128), false), '{%"replayed": false%}');

  -- The message is gone: the key posts again.
  delete from public.messages where id = (j->>'message_id')::uuid;
  j2 := pg_temp.send(v_st, 'kun', true, 'First answer', 'outbox:t4734-key-one', false)::jsonb;
  perform pg_temp.chk('T-KEY', 'after the message is deleted the key posts a new one',
    (j2->>'replayed') || '/' || ((j2->>'message_id') <> (j->>'message_id'))::text
    || '/' || (select (message_id = (j2->>'message_id')::uuid)::text from public.issue_4734_support_send_keys where sender_id = pg_temp.uid('kun') and request_key = 'outbox:t4734-key-one'),
    'false/true/true');

  -- Pruning: this sender's keys older than 30 days go on their next keyed send; nobody else's.
  insert into public.issue_4734_support_send_keys (sender_id, request_key, ticket_id, created_at) values
    (pg_temp.uid('kun'), 'outbox:t4734-old', v_st, now() - interval '31 days'),
    (pg_temp.uid('ada'), 'outbox:t4734-old', v_st, now() - interval '31 days');
  perform pg_temp.send(v_st, 'kun', true, 'Prune', 'outbox:t4734-prune', false);
  perform pg_temp.chk('T-KEY', 'Kunle''s old key is pruned, Ada''s is not',
    (select string_agg((sender_id = pg_temp.uid('ada'))::text, ',') from public.issue_4734_support_send_keys where request_key = 'outbox:t4734-old'), 'true');

  -- No key, no holder check: today's path, no key row.
  select count(*) into v_outbox from public.issue_4734_support_send_keys;
  j2 := pg_temp.send(v_st, 'kun', true, 'Plain', null, false)::jsonb;
  perform pg_temp.chk('T-KEY', 'with neither field the send posts as today and stores no key',
    (j2->>'replayed') || '/' || ((j2->>'message_id') is not null)::text || '/' || (select count(*) from public.issue_4734_support_send_keys)::text,
    'false/true/' || v_outbox::text);
  perform pg_temp.chk('T-KEY', 'the answer keeps today''s fields',
    (j2 ?& array['message_id', 'ticket_id', 'is_internal', 'previous_status', 'status', 'reopened'])::text, 'true');
end;
$t$;

-- ───────────────────────────── T-HOLD ─────────────────────────────
do $t$
declare j jsonb; v text; v_st uuid := pg_temp.id('ST3'); v_before text;
begin
  perform public.claim_support_ticket(v_st, pg_temp.uid('ada'), false);
  v_before := pg_temp.writes(v_st);
  v := pg_temp.send(v_st, 'kun', true, 'Retry into Ada''s chat', 'outbox:t4734-held', true);
  perform pg_temp.chk('T-HOLD', 'a staff send with the holder check into Ada''s chat is refused', v, 'ERR:PT409:held_by_other:Ada Obi');
  perform pg_temp.chk('T-HOLD', 'nothing is posted and the key is not kept',
    pg_temp.writes(v_st) || '/' || (select count(*) from public.issue_4734_support_send_keys where request_key = 'outbox:t4734-held')::text, v_before || '/0');
  j := pg_temp.send(v_st, 'kun', true, 'Send anyway', 'outbox:t4734-anyway', false)::jsonb;
  perform pg_temp.chk('T-HOLD', 'without the holder check (the Admin desk''s Send anyway) it posts', j->>'replayed', 'false');
  j := pg_temp.send(v_st, 'ada', true, 'From the holder', 'outbox:t4734-holder', true)::jsonb;
  perform pg_temp.chk('T-HOLD', 'the holder''s own send passes the check', j->>'replayed', 'false');
  j := pg_temp.send(v_st, 'cus', false, 'Host reply', 'outbox:t4734-host', true)::jsonb;
  perform pg_temp.chk('T-HOLD', 'a host send with the holder check is never refused', j->>'replayed', 'false');
  v := pg_temp.send(pg_temp.id('ST2'), 'kun', true, 'Unclaimed', 'outbox:t4734-free', true);
  perform pg_temp.chk('T-HOLD', 'a closed conversation still refuses as today', v, 'ERR:PT409:ticket_closed:');
  update public.support_tickets set status = 'open' where id = pg_temp.id('ST2');
  j := pg_temp.send(pg_temp.id('ST2'), 'kun', true, 'Unclaimed', 'outbox:t4734-free', true)::jsonb;
  perform pg_temp.chk('T-HOLD', 'an unclaimed open conversation passes the check', j->>'replayed', 'false');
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
  if v_all < 50 then raise exception '#4734 implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4734 implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4734 implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
