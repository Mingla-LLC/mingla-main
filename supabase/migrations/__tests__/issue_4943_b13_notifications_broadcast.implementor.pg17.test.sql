-- Issue #4943 step B, slice B13, group 1 (notifications) -- a private Realtime broadcast on
-- 'user:<recipient uid>' for every notification change the apps show. Implementor suite on the
-- fully replayed PG17 schema.
--
-- MINGLA-INVARIANT: I-USER-TOPIC-OWNER-ONLY | issue #4943 | a private 'user:<uid>' broadcast is
--   received only by the signed-in person whose uid it names; anon and other people cannot, and no
--   client may send on it.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-IDS-ONLY | issue #4943 | the notification broadcast
--   payload is only notification_id, op, app and created_at (plus the id the real realtime.send adds).
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a Realtime
--   error in the notification broadcast trigger is a WARNING; the notification write commits.
--
--   TRIG  an insert sends exactly one notification_created to user:<recipient>, private, with only
--         notification_id, op, app, created_at; a Host type says app host, an Explorer type app
--         explorer, an admin.% type sends nothing; a multi-row insert sends one per row, each to its
--         own recipient; a push bookkeeping update sends nothing; read, soft delete and suppression
--         send notification_updated; a delete sends notification_deleted; the weekly cleanup's rows
--         (expired, older than 90 days) send nothing.
--   SAFE  realtime.send raising, or missing entirely, does not abort the insert, update or delete.
--   CONF  the trigger function is SECURITY DEFINER with an empty search_path and lock_timeout 50ms,
--         and clients cannot call it.
--   POL   realtime.messages: the owner receives user:<own uid> broadcasts (not presence); another
--         person and anon do not; the policy is FOR SELECT TO authenticated only; a client cannot
--         insert (send) on a user topic.
--   FLAG  the realtime_broadcast_notifications kill switch exists and is on.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite
-- creates a minimal stand-in first and re-runs the migration, which is idempotent, so its policy
-- step installs on the stand-in. The stand-in is removed at the end. Where Realtime is present
-- the real table is used.
--
-- FAILS-ON-REVERT: without 20290315104943_issue_4943_b13_notifications_broadcast.sql the \ir below
-- fails and, with it restored but a trigger or the policy dropped, TRIG and POL go red.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on

create temp table b13_stub (stubbed boolean not null, stubbed_send boolean not null default false);
do $s$
begin
  if to_regclass('realtime.messages') is null then
    create schema if not exists realtime;
    create table realtime.messages (
      id uuid not null default gen_random_uuid(),
      topic text not null,
      extension text not null,
      payload jsonb,
      event text,
      private boolean default false,
      inserted_at timestamp not null default now());
    grant usage on schema realtime to anon, authenticated;
    -- Insert is granted so RLS, not a missing grant, is what refuses a client send.
    grant select, insert on realtime.messages to anon, authenticated;
    insert into pg_temp.b13_stub values (true);
  else
    insert into pg_temp.b13_stub values (false);
  end if;
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
    language sql as $f$ insert into realtime.messages (topic, extension, payload, event, private) values (topic, 'broadcast', payload, event, private) $f$;
    update pg_temp.b13_stub set stubbed_send = true;
  end if;
end
$s$;

-- Re-run the migration (idempotent) so its policy step sees realtime.messages.
\ir ../20290315104943_issue_4943_b13_notifications_broadcast.sql

begin;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada',  '49430000-0000-4000-b130-000000000001', 'ada.b134943@test.local'),
  ('bo',   '49430000-0000-4000-b130-000000000002', 'bo.b134943@test.local'),
  ('cy',   '49430000-0000-4000-b130-000000000003', 'cy.b134943@test.local');
insert into auth.users (id, email) select id, email from tx_people;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_sent (seq serial primary key, payload jsonb, event text, topic text, private boolean) on commit drop;
grant all on tx_sent to public;
grant all on sequence tx_sent_seq_seq to public;

create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;

-- Run p_sql as a signed-in person (authenticated, with JWT claims), or as anon when p_who is null.
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  begin
    if p_who is null then
      set local role anon;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    else
      select id, email into strict v_id, v_email from tx_people where who = p_who;
      set local role authenticated;
      perform set_config('request.jwt.claim.sub', v_id::text, true);
      perform set_config('request.jwt.claim.email', v_email, true);
      perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
    end if;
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

create function pg_temp.uid(p_who text) returns uuid language sql as $f$ select id from tx_people where who = p_who $f$;

-- A recording realtime.send for TRIG (rolled back with everything else).
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language sql as $f$ insert into pg_temp.tx_sent (payload, event, topic, private) values (payload, event, topic, private) $f$;

-- ───────────────────────────── TRIG ─────────────────────────────
do $t$
declare v jsonb; v_id uuid; v_n int;
begin
  perform pg_temp.chk('TRIG', 'the three triggers exist on notifications',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
      where t.tgrelid = 'public.notifications'::regclass and t.tgname like 'notifications_user_broadcast_%' and not t.tgisinternal),
    'notifications_user_broadcast_del,notifications_user_broadcast_ins,notifications_user_broadcast_upd');

  insert into public.notifications (user_id, type, title, body, data)
  values (pg_temp.uid('ada'), 'friend_request_received', 'Secret title b13', 'Secret body b13', '{"secret":"b13"}')
  returning id into v_id;
  perform pg_temp.chk('TRIG', 'an insert sends exactly one broadcast', (select count(*)::text from tx_sent), '1');
  select payload into v from tx_sent order by seq desc limit 1;
  perform pg_temp.chk('TRIG', 'to user:<recipient>, private, event notification_created',
    (select topic || '/' || private::text || '/' || event from tx_sent order by seq desc limit 1),
    'user:' || pg_temp.uid('ada')::text || '/true/notification_created');
  perform pg_temp.chk('TRIG', 'payload has exactly app, created_at, notification_id, op (stub; real Realtime adds id)',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'app,created_at,notification_id,op');
  perform pg_temp.chk('TRIG', 'payload names the row, op created, app explorer',
    (v->>'notification_id') || '/' || (v->>'op') || '/' || (v->>'app'), v_id::text || '/created/explorer');
  perform pg_temp.chk('TRIG', 'payload created_at is the row''s',
    ((v->>'created_at')::timestamptz = (select created_at from public.notifications where id = v_id))::text, 'true');
  perform pg_temp.chk('TRIG', 'payload carries no title, body, data or type',
    (v::text like '%Secret%' or v::text like '%b13%' or v::text like '%friend_request%')::text, 'false');

  update public.notifications set push_sent = true, push_sent_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'a push bookkeeping update sends nothing', (select count(*)::text from tx_sent), '1');
  update public.notifications set is_read = false where id = v_id;
  perform pg_temp.chk('TRIG', 'an update that changes nothing shown sends nothing', (select count(*)::text from tx_sent), '1');

  update public.notifications set is_read = true, read_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'marking read sends one notification_updated',
    (select count(*)::text || '/' || max(event) || '/' || max(payload->>'op') from tx_sent where seq > 1), '1/notification_updated/updated');

  delete from public.notifications where id = v_id;
  perform pg_temp.chk('TRIG', 'a delete sends notification_deleted to the recipient',
    (select event || '/' || (payload->>'notification_id') || '/' || topic from tx_sent order by seq desc limit 1),
    'notification_deleted/' || v_id::text || '/user:' || pg_temp.uid('ada')::text);

  truncate tx_sent;
  insert into public.notifications (user_id, type, title, body)
  values (pg_temp.uid('bo'), 'business.order_paid', 't', 'b') returning id into v_id;
  perform pg_temp.chk('TRIG', 'a Host type says app host, to bo''s topic',
    (select (payload->>'app') || '/' || topic from tx_sent order by seq desc limit 1), 'host/user:' || pg_temp.uid('bo')::text);
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('bo'), 'stripe.payout_paid', 't', 'b');
  perform pg_temp.chk('TRIG', 'a stripe.% type says app host', (select payload->>'app' from tx_sent order by seq desc limit 1), 'host');

  update public.notifications set deleted_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'a Host soft delete sends notification_updated', (select event from tx_sent order by seq desc limit 1), 'notification_updated');
  update public.notifications set in_app_suppressed_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'a suppression sends notification_updated', (select count(*)::text from tx_sent), '4');

  truncate tx_sent;
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'admin.signup_spike', 't', 'b');
  perform pg_temp.chk('TRIG', 'an admin.% type sends nothing', (select count(*)::text from tx_sent), '0');

  insert into public.notifications (user_id, type, title, body) values
    (pg_temp.uid('ada'), 'pair_request_received', 't', 'b'),
    (pg_temp.uid('bo'), 'pair_request_received', 't', 'b'),
    (pg_temp.uid('cy'), 'pair_request_received', 't', 'b');
  perform pg_temp.chk('TRIG', 'a three-row insert sends three, one per recipient topic',
    (select count(*)::text || '/' || count(distinct topic)::text from tx_sent), '3/3');
  perform pg_temp.chk('TRIG', 'each topic is its own recipient''s',
    (select bool_and(topic = 'user:' || n.user_id::text)::text from tx_sent s join public.notifications n on n.id = (s.payload->>'notification_id')::uuid), 'true');

  truncate tx_sent;
  insert into public.notifications (user_id, type, title, body, expires_at) values (pg_temp.uid('cy'), 'session_match', 't', 'b', now() + interval '1 hour') returning id into v_id;
  update public.notifications set expires_at = now() - interval '1 minute' where id = v_id;
  select count(*) into v_n from tx_sent;
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('TRIG', 'deleting an expired row (the weekly cleanup) sends nothing', (select (count(*) - v_n)::text from tx_sent), '0');
  insert into public.notifications (user_id, type, title, body, created_at) values (pg_temp.uid('cy'), 'session_match', 't', 'b', now() - interval '91 days') returning id into v_id;
  select count(*) into v_n from tx_sent;
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('TRIG', 'deleting a row older than 90 days sends nothing', (select (count(*) - v_n)::text from tx_sent), '0');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language plpgsql as $f$ begin raise exception 'realtime is down' using errcode = '08006'; end $f$;

do $t$
declare v_id uuid;
begin
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'friend_request_received', 'safe', 'b') returning id into v_id;
  perform pg_temp.chk('SAFE', 'a failing realtime.send does not abort the insert',
    (select count(*)::text from public.notifications where id = v_id), '1');
  update public.notifications set is_read = true, read_at = now() where id = v_id;
  perform pg_temp.chk('SAFE', 'nor the update', (select is_read::text from public.notifications where id = v_id), 'true');
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('SAFE', 'nor the delete', (select count(*)::text from public.notifications where id = v_id), '0');
end;
$t$;

drop function realtime.send(jsonb, text, text, boolean);

do $t$
declare v_id uuid;
begin
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'friend_request_received', 'safe2', 'b') returning id into v_id;
  perform pg_temp.chk('SAFE', 'a missing realtime.send does not abort the insert',
    (select count(*)::text from public.notifications where id = v_id), '1');
end;
$t$;

-- ───────────────────────────── CONF ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CONF', 'SECURITY DEFINER, empty search_path, lock_timeout 50ms',
    (select p.prosecdef::text || ':' || (select string_agg(c, ';' order by c) from unnest(p.proconfig) c) from pg_proc p
      where p.oid = 'public.notifications_user_broadcast()'::regprocedure),
    'true:lock_timeout=50ms;search_path=""');
  perform pg_temp.chk('CONF', 'clients cannot call the trigger function',
    (has_function_privilege('authenticated', 'public.notifications_user_broadcast()', 'execute')
     or has_function_privilege('anon', 'public.notifications_user_broadcast()', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
insert into realtime.messages (topic, extension, payload, event, private)
select 'user:' || pg_temp.uid('ada')::text, 'broadcast', '{"notification_id":"x","op":"created"}'::jsonb, 'notification_created', true
union all select 'user:' || pg_temp.uid('bo')::text, 'broadcast', '{}', 'notification_created', true
union all select 'user:' || pg_temp.uid('ada')::text, 'presence', '{}', 'presence', true
union all select 'user:', 'broadcast', '{}', 'notification_created', true;

do $t$
declare
  v_ada text := 'user:' || pg_temp.uid('ada')::text;
  v_q text := format('select count(*)::text from realtime.messages where topic = %L', 'user:' || pg_temp.uid('ada')::text);
begin
  perform pg_temp.chk('POL', 'the policy is SELECT to authenticated only',
    (select cmd || '/' || roles::text from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = 'user_topic_owner_can_receive'),
    'SELECT/{authenticated}');
  perform pg_temp.chk('POL', 'RLS is on for realtime.messages', (select relrowsecurity::text from pg_class where oid = 'realtime.messages'::regclass), 'true');
  perform pg_temp.chk('POL', 'the owner receives user:<own uid> broadcasts (not presence)', pg_temp.as_('ada', v_q), '1');
  perform pg_temp.chk('POL', 'another person cannot receive user:x', pg_temp.as_('bo', v_q), '0');
  perform pg_temp.chk('POL', 'a person with no messages of their own sees none', pg_temp.as_('cy', v_q), '0');
  perform pg_temp.chk('POL', 'anon cannot receive user:x', pg_temp.as_(null, v_q), '0');
  perform pg_temp.chk('POL', 'the owner sees no other user topic nor the bare prefix',
    pg_temp.as_('ada', 'select count(*)::text from realtime.messages where topic like ''user:%'''), '1');
  perform pg_temp.chk('POL', 'bo sees only bo''s',
    pg_temp.as_('bo', format('select string_agg(topic, '','') from realtime.messages where topic like %L', 'user:%')), 'user:' || pg_temp.uid('bo')::text);
  perform pg_temp.chk('POL', 'no INSERT or ALL policy names user topics',
    (select count(*)::text from pg_policies where schemaname = 'realtime' and tablename = 'messages'
      and cmd in ('INSERT', 'ALL', 'UPDATE') and (coalesce(qual, '') || coalesce(with_check, '')) like '%user:%'), '0');
  perform pg_temp.chk('POL', 'the owner cannot send on their own user topic',
    left(pg_temp.as_('ada', format('insert into realtime.messages (topic, extension, payload, event, private) values (%L, ''broadcast'', ''{}'', ''x'', true) returning topic', v_ada)), 10),
    'ERR:42501:');
end;
$t$;

-- ───────────────────────────── FLAG ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('FLAG', 'the kill switch exists and is on',
    (select is_enabled::text from public.feature_flags where flag_key = 'realtime_broadcast_notifications'), 'true');
  perform pg_temp.chk('FLAG', 'signed-in apps can read it',
    pg_temp.as_('ada', 'select is_enabled::text from public.feature_flags where flag_key = ''realtime_broadcast_notifications'''), 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 38 then raise exception 'ISSUE-4943 B13 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B13 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B13 PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the stand-in Realtime objects this suite created (nothing when Realtime is real).
do $s$
begin
  if (select stubbed_send from pg_temp.b13_stub) then
    drop function if exists realtime.send(jsonb, text, text, boolean);
  end if;
  if (select stubbed from pg_temp.b13_stub) then
    drop policy if exists "user_topic_owner_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
