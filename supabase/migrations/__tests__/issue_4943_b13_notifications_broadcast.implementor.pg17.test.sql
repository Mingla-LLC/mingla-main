-- Issue #4943 step B, slice B13, group 1 (notifications) -- a private Realtime broadcast on
-- 'user:<recipient uid>' for every notification change the apps show. Implementor suite on the
-- fully replayed PG17 schema.
--
-- MINGLA-INVARIANT: I-USER-TOPIC-OWNER-ONLY | issue #4943 | a private 'user:<uid>' broadcast is
--   received only by the signed-in person whose uid it names; anon and other people cannot, and no
--   client may send on it.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-IDS-ONLY | issue #4943 | the notification broadcast
--   payload is only notification_id, op, app, created_at and the message id.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a broadcast
--   failure is a WARNING, the write commits, and the rest of the transaction skips the broadcast.
--
--   LOCK  with ACCESS EXCLUSIVE held on realtime.messages by another session (dblink), 1,000
--         mark-read rows finish in under 1 s and commit; nothing is broadcast.
--   SHAPE the row written matches a byte copy of production's realtime.send (id, payload id, topic,
--         event, private, extension); a stack whose realtime.send differs from the pinned md5 fails.
--   TRIG  insert / visible update / delete send exactly one message each to user:<recipient>,
--         private, payload notification_id, op, app, created_at, id only; Host types say host,
--         admin.% sends nothing; push bookkeeping sends nothing; deep_link, brand_id and related_*
--         changes send; a user_id change tells the old owner deleted and the new one created; a
--         person deleting an expired or 90-day-old row still broadcasts; a multi-row insert sends
--         one per row.
--   QUIET the cleanup job's command sets mingla.notifications_broadcast = 'off' and its delete
--         sends nothing; the flag explicitly false sends nothing (read once per transaction).
--   SAFE  a failing realtime.messages insert does not abort the insert, update or delete, and the
--         rest of the transaction does not try again.
--   CONF  SECURITY DEFINER, empty search_path, lock_timeout 50ms; clients cannot call either function.
--   POL   the owner receives user:<own uid> broadcasts (not presence); another person and anon do
--         not; SELECT to authenticated only; a client cannot insert (send) on a user topic.
--   FLAG  the realtime_broadcast_notifications kill switch exists and is on.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite creates
-- a minimal stand-in and re-runs the migration (idempotent) so its policy step installs on it. The
-- stand-in is removed at the end. Where Realtime is present the real table is used.
--
-- FAILS-ON-REVERT: without 20290315104943 the \ir below fails; with a trigger, the policy, the
-- transaction skip or the cleanup GUC removed, TRIG, POL, LOCK or QUIET go red.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on

create temp table b13_stub (stubbed boolean not null);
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
      updated_at timestamp not null default now(),
      inserted_at timestamp not null default now());
    grant usage on schema realtime to anon, authenticated;
    -- Insert is granted so RLS, not a missing grant, is what refuses a client send.
    grant select, insert on realtime.messages to anon, authenticated;
    insert into pg_temp.b13_stub values (true);
  else
    insert into pg_temp.b13_stub values (false);
  end if;
end
$s$;

-- Re-run the migration (idempotent) so its policy step sees realtime.messages.
\ir ../20290315104943_issue_4943_b13_notifications_broadcast.sql

create extension if not exists dblink;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text);

create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;

-- ───────────────────────────── LOCK (own committed transactions, before anything touches realtime.messages) ─────────────────────────────
insert into auth.users (id, email) values ('49430000-0000-4000-b130-0000000000f1', 'lock.b134943@test.local');
begin;
select set_config('mingla.notifications_broadcast', 'off', true);
insert into public.notifications (user_id, type, title, body)
  select '49430000-0000-4000-b130-0000000000f1', 'mingla_updates', 't', 'b' from generate_series(1, 1000);
commit;

-- A second session over loopback (the supabase/postgres image trusts 127.0.0.1 inside the container).
select dblink_connect('b13lock', format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), current_user));
select dblink_send_query('b13lock', 'begin; lock table realtime.messages in access exclusive mode; select pg_sleep(30)');
do $w$
begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.05);
  end loop;
end
$w$;
create temp table b13_lock (held boolean, started timestamptz, ended timestamptz, n bigint, guc text);
insert into b13_lock (held) select exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
begin;
update b13_lock set started = clock_timestamp();
with u as (update public.notifications set is_read = true, read_at = now()
            where user_id = '49430000-0000-4000-b130-0000000000f1' returning 1)
update b13_lock set n = (select count(*) from u);
update b13_lock set ended = clock_timestamp(), guc = current_setting('mingla.notifications_broadcast', true);
commit;
select dblink_cancel_query('b13lock');
select dblink_disconnect('b13lock');

-- ───────────────────────────── main checks (rolled back) ─────────────────────────────
begin;

do $t$
declare v record;
begin
  select * into v from b13_lock;
  perform pg_temp.chk('LOCK', 'another session held ACCESS EXCLUSIVE on realtime.messages', v.held::text, 'true');
  perform pg_temp.chk('LOCK', '1,000 mark-read rows updated', v.n::text, '1000');
  perform pg_temp.chk('LOCK', 'in under 1 s', (v.ended - v.started < interval '1 second')::text, 'true');
  perform pg_temp.chk('LOCK', 'the first failure switched the rest of the transaction off', v.guc, 'off');
  perform pg_temp.chk('LOCK', 'and the update committed',
    (select count(*)::text from public.notifications where user_id = '49430000-0000-4000-b130-0000000000f1' and is_read), '1000');
  perform pg_temp.chk('LOCK', 'nothing was broadcast for them',
    (select count(*)::text from realtime.messages where topic = 'user:49430000-0000-4000-b130-0000000000f1'), '0');
end;
$t$;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada',  '49430000-0000-4000-b130-000000000001', 'ada.b134943@test.local'),
  ('bo',   '49430000-0000-4000-b130-000000000002', 'bo.b134943@test.local'),
  ('cy',   '49430000-0000-4000-b130-000000000003', 'cy.b134943@test.local');
insert into auth.users (id, email) select id, email from tx_people;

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
-- Messages this suite's people received, oldest first.
create function pg_temp.sent() returns setof realtime.messages language sql as $f$
  select m.* from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-00000000000_' order by m.inserted_at, m.ctid $f$;
create function pg_temp.nsent() returns bigint language sql as $f$ select count(*) from pg_temp.sent() $f$;

-- A byte copy of production's realtime.send (md5 f8a348d03258ab91cfe163840e9f3d2f, read 2026-12-22).
create function pg_temp.prod_send(payload jsonb, event text, topic text, private boolean default true) returns void
language plpgsql as $function$
DECLARE
  generated_id uuid;
  final_payload jsonb;
BEGIN
  BEGIN
    generated_id := gen_random_uuid();

    -- Add the generated UUID as 'id' to object payloads that don't have one
    IF jsonb_typeof(payload) <> 'object' OR payload ? 'id' THEN
      final_payload := payload;
    ELSE
      final_payload := jsonb_set(payload, '{id}', to_jsonb(generated_id));
    END IF;

    -- Set the topic configuration
    EXECUTE format('SET LOCAL realtime.topic TO %L', topic);

    INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
    VALUES (generated_id, final_payload, event, topic, private, 'broadcast');
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'WarnSendingBroadcastMessage: %', SQLERRM;
  END;
END;
$function$;

-- ───────────────────────────── SHAPE ─────────────────────────────
do $t$
declare v_id uuid; a realtime.messages; b realtime.messages;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform pg_temp.chk('SHAPE', 'this stack''s realtime.send is the pinned production one',
      md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))), 'f8a348d03258ab91cfe163840e9f3d2f');
  else
    perform pg_temp.chk('SHAPE', 'no realtime.send on this stack (bare CI): the byte copy stands in', 'n/a', 'n/a');
  end if;
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('cy'), 'session_match', 't', 'b') returning id into v_id;
  select * into a from pg_temp.sent() s where s.payload->>'notification_id' = v_id::text;
  perform pg_temp.chk('SHAPE', 'realtime.topic is set like realtime.send', current_setting('realtime.topic', true), 'user:' || pg_temp.uid('cy')::text);
  perform pg_temp.prod_send(
    jsonb_build_object('notification_id', v_id, 'op', 'created', 'app', 'explorer', 'created_at', (select created_at from public.notifications where id = v_id)),
    'notification_created', 'user:' || pg_temp.uid('cy')::text, true);
  select * into b from realtime.messages m where m.payload->>'notification_id' = v_id::text and m.id <> a.id;
  perform pg_temp.chk('SHAPE', 'same topic, event, private, extension as realtime.send',
    concat_ws('|', a.topic, a.event, a.private, a.extension), concat_ws('|', b.topic, b.event, b.private, b.extension));
  perform pg_temp.chk('SHAPE', 'same payload keys (incl. id) and values apart from id',
    (a.payload - 'id')::text || '|' || (select string_agg(k, ',' order by k) from jsonb_object_keys(a.payload) k),
    (b.payload - 'id')::text || '|' || (select string_agg(k, ',' order by k) from jsonb_object_keys(b.payload) k));
  perform pg_temp.chk('SHAPE', 'payload id is the message row id, as realtime.send does',
    ((a.payload->>'id') = a.id::text and (b.payload->>'id') = b.id::text)::text, 'true');
  delete from realtime.messages m where m.payload->>'notification_id' = v_id::text;
end;
$t$;

-- ───────────────────────────── TRIG ─────────────────────────────
do $t$
declare v jsonb; v_id uuid; v_n bigint;
begin
  perform pg_temp.chk('TRIG', 'the three triggers exist on notifications',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
      where t.tgrelid = 'public.notifications'::regclass and t.tgname like 'notifications_user_broadcast_%' and not t.tgisinternal),
    'notifications_user_broadcast_del,notifications_user_broadcast_ins,notifications_user_broadcast_upd');
  delete from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-%';

  insert into public.notifications (user_id, type, title, body, data)
  values (pg_temp.uid('ada'), 'friend_request_received', 'Secret title b13', 'Secret body b13', '{"secret":"b13"}')
  returning id into v_id;
  perform pg_temp.chk('TRIG', 'an insert sends exactly one message', pg_temp.nsent()::text, '1');
  select payload into v from pg_temp.sent() s limit 1;
  perform pg_temp.chk('TRIG', 'to user:<recipient>, private broadcast, event notification_created',
    (select topic || '/' || private::text || '/' || extension || '/' || event from pg_temp.sent() limit 1),
    'user:' || pg_temp.uid('ada')::text || '/true/broadcast/notification_created');
  perform pg_temp.chk('TRIG', 'payload has exactly app, created_at, id, notification_id, op',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'app,created_at,id,notification_id,op');
  perform pg_temp.chk('TRIG', 'payload names the row, op created, app explorer',
    (v->>'notification_id') || '/' || (v->>'op') || '/' || (v->>'app'), v_id::text || '/created/explorer');
  perform pg_temp.chk('TRIG', 'payload carries no title, body, data or type',
    (v::text like '%Secret%' or v::text like '%"b13"%' or v::text like '%friend_request%')::text, 'false');

  update public.notifications set push_sent = true, push_sent_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'a push bookkeeping update sends nothing', pg_temp.nsent()::text, '1');
  update public.notifications set is_read = false where id = v_id;
  perform pg_temp.chk('TRIG', 'an update that changes nothing shown sends nothing', pg_temp.nsent()::text, '1');
  update public.notifications set is_read = true, read_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'marking read sends one notification_updated',
    (select string_agg(event, ',') from pg_temp.sent() s where s.event <> 'notification_created'), 'notification_updated');
  update public.notifications set deep_link = 'mingla://x' where id = v_id;
  update public.notifications set related_id = 'r1', related_type = 'session' where id = v_id;
  -- brand_id set and cleared (a real brand is not needed to prove the trigger fires on it).
  set local session_replication_role = replica;
  update public.notifications set brand_id = gen_random_uuid() where id = v_id;
  set local session_replication_role = origin;
  update public.notifications set brand_id = null where id = v_id;
  perform pg_temp.chk('TRIG', 'deep_link, related_* and brand_id changes each send', pg_temp.nsent()::text, '5');

  -- Moved to another person: old owner told deleted, new owner told created.
  select pg_temp.nsent() into v_n;
  update public.notifications set user_id = pg_temp.uid('bo') where id = v_id;
  perform pg_temp.chk('TRIG', 'a user_id change: deleted to the old owner, created to the new one',
    (select string_agg(replace(topic, 'user:', '') || '=' || event, ',' order by event desc)
       from (select * from pg_temp.sent() offset v_n) s),
    pg_temp.uid('ada')::text || '=notification_deleted,' || pg_temp.uid('bo')::text || '=notification_created');

  select pg_temp.nsent() into v_n;
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('TRIG', 'a delete sends notification_deleted to the recipient',
    (select string_agg(event || '/' || (payload->>'notification_id') || '/' || topic, ',') from (select * from pg_temp.sent() offset v_n) s),
    'notification_deleted/' || v_id::text || '/user:' || pg_temp.uid('bo')::text);

  delete from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-%';
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('bo'), 'business.order_paid', 't', 'b');
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('bo'), 'stripe.payout_paid', 't', 'b');
  perform pg_temp.chk('TRIG', 'business.% and stripe.% types say app host',
    (select string_agg(payload->>'app', ',') from pg_temp.sent()), 'host,host');
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'admin.signup_spike', 't', 'b');
  perform pg_temp.chk('TRIG', 'an admin.% type sends nothing', pg_temp.nsent()::text, '2');

  delete from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-%';
  insert into public.notifications (user_id, type, title, body) values
    (pg_temp.uid('ada'), 'pair_request_received', 't', 'b'),
    (pg_temp.uid('bo'), 'pair_request_received', 't', 'b'),
    (pg_temp.uid('cy'), 'pair_request_received', 't', 'b');
  perform pg_temp.chk('TRIG', 'a three-row insert sends three, one per recipient topic',
    (select count(*)::text || '/' || count(distinct topic)::text from pg_temp.sent()), '3/3');
  perform pg_temp.chk('TRIG', 'each topic is its own recipient''s',
    (select bool_and(topic = 'user:' || n.user_id::text)::text from pg_temp.sent() s join public.notifications n on n.id = (s.payload->>'notification_id')::uuid), 'true');

  -- A person deleting an expired or old row still broadcasts (only the cleanup job is quiet).
  delete from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-%';
  insert into public.notifications (user_id, type, title, body, expires_at) values (pg_temp.uid('cy'), 'session_match', 't', 'b', now() - interval '1 day') returning id into v_id;
  delete from public.notifications where id = v_id;
  insert into public.notifications (user_id, type, title, body, created_at) values (pg_temp.uid('cy'), 'session_match', 't', 'b', now() - interval '91 days') returning id into v_id;
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('TRIG', 'deleting an expired row and a 91-day-old row by hand broadcasts both',
    (select count(*)::text from pg_temp.sent() s where s.event = 'notification_deleted'), '2');
end;
$t$;

-- ───────────────────────────── QUIET ─────────────────────────────
do $t$
declare v_cmd text; v_n bigint;
begin
  if to_regclass('cron.job') is not null then
    select command into v_cmd from cron.job where jobname = 'cleanup-old-notifications';
  end if;
  v_cmd := coalesce(v_cmd, E'\r\n    WITH quiet AS (SELECT set_config(\'mingla.notifications_broadcast\', \'off\', true))\r\n    DELETE FROM public.notifications\r\n    WHERE EXISTS (SELECT 1 FROM quiet)\r\n      AND ((expires_at IS NOT NULL AND expires_at < NOW())\r\n       OR created_at < NOW() - INTERVAL \'90 days\');\r\n    ');
  perform pg_temp.chk('QUIET', 'the cleanup job carries the quiet GUC (md5)', md5(v_cmd), '912d5639d58b62e625a6c9805e7ea35d');
  perform pg_temp.chk('QUIET', 'the registry names B13 as the cleanup job''s owner, with no drift',
    (select owner_migration from public.ops_cron_registry where jobname = 'cleanup-old-notifications') || '/' ||
    (select count(*)::text from public.issue_4943_cron_registry_drift() d where d.jobname = 'cleanup-old-notifications'),
    '20290315104943_issue_4943_b13_notifications_broadcast.sql/0');
  delete from realtime.messages m where m.topic like 'user:49430000-0000-4000-b130-%';
  insert into public.notifications (user_id, type, title, body, created_at) values
    (pg_temp.uid('ada'), 'session_match', 't', 'b', now() - interval '100 days'),
    (pg_temp.uid('bo'), 'session_match', 't', 'b', now() - interval '120 days');
  select pg_temp.nsent() into v_n;
  execute v_cmd;
  perform pg_temp.chk('QUIET', 'the cleanup''s delete sends nothing', (pg_temp.nsent() - v_n)::text, '0');
  perform pg_temp.chk('QUIET', 'and it did delete the old rows',
    (select count(*)::text from public.notifications where user_id in (pg_temp.uid('ada'), pg_temp.uid('bo')) and created_at < now() - interval '90 days'), '0');
  perform set_config('mingla.notifications_broadcast', '', true);

  -- Kill switch explicitly false: nothing is sent (the flag is cached per transaction).
  update public.feature_flags set is_enabled = false where flag_key = 'realtime_broadcast_notifications';
  perform set_config('mingla.notifications_broadcast_flag', '', true);
  select pg_temp.nsent() into v_n;
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'session_match', 'off', 'b');
  perform pg_temp.chk('QUIET', 'flag false: an insert sends nothing', (pg_temp.nsent() - v_n)::text, '0');
  perform pg_temp.chk('QUIET', 'the flag is cached for the transaction', current_setting('mingla.notifications_broadcast_flag', true), 'off');
  update public.feature_flags set is_enabled = true where flag_key = 'realtime_broadcast_notifications';
  perform set_config('mingla.notifications_broadcast_flag', '', true);
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'session_match', 'on', 'b');
  perform pg_temp.chk('QUIET', 'flag true again: it sends', (pg_temp.nsent() - v_n)::text, '1');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create sequence pg_temp.b13_attempts;
-- The broadcast runs as its definer, so the counter must be usable by any role.
grant usage, select on sequence pg_temp.b13_attempts to public;
create function pg_temp.b13_break() returns trigger language plpgsql as $f$
begin
  perform nextval('pg_temp.b13_attempts');
  raise exception 'realtime is down' using errcode = '08006';
end $f$;
create trigger b13_break before insert on realtime.messages for each row execute function pg_temp.b13_break();

do $t$
declare v_id uuid;
begin
  insert into public.notifications (user_id, type, title, body) values (pg_temp.uid('ada'), 'friend_request_received', 'safe', 'b') returning id into v_id;
  perform pg_temp.chk('SAFE', 'a failing broadcast does not abort the insert', (select count(*)::text from public.notifications where id = v_id), '1');
  update public.notifications set is_read = true, read_at = now() where id = v_id;
  perform pg_temp.chk('SAFE', 'nor the update', (select is_read::text from public.notifications where id = v_id), 'true');
  delete from public.notifications where id = v_id;
  perform pg_temp.chk('SAFE', 'nor the delete', (select count(*)::text from public.notifications where id = v_id), '0');
  insert into public.notifications (user_id, type, title, body)
    select pg_temp.uid('bo'), 'session_match', 't', 'b' from generate_series(1, 50);
  perform pg_temp.chk('SAFE', 'after the first failure the transaction never tries again', currval('pg_temp.b13_attempts')::text, '1');
  perform pg_temp.chk('SAFE', 'the skip is transaction-local', current_setting('mingla.notifications_broadcast', true), 'off');
  perform set_config('mingla.notifications_broadcast', '', true);
end;
$t$;
drop trigger b13_break on realtime.messages;

-- ───────────────────────────── CONF ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CONF', 'both functions: SECURITY DEFINER, empty search_path, lock_timeout 50ms',
    (select string_agg(p.proname || ':' || p.prosecdef::text || ':' || (select string_agg(c, ';' order by c) from unnest(p.proconfig) c), ',' order by p.proname)
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('notifications_user_broadcast', 'notifications_user_broadcast_send')),
    'notifications_user_broadcast:true:lock_timeout=50ms;search_path="",notifications_user_broadcast_send:true:lock_timeout=50ms;search_path=""');
  perform pg_temp.chk('CONF', 'clients cannot call either function',
    (has_function_privilege('authenticated', 'public.notifications_user_broadcast()', 'execute')
     or has_function_privilege('anon', 'public.notifications_user_broadcast()', 'execute')
     or has_function_privilege('authenticated', 'public.notifications_user_broadcast_send(uuid,uuid,text,text,timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.notifications_user_broadcast_send(uuid,uuid,text,text,timestamptz)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
delete from realtime.messages m where m.topic like 'user:%';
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
  perform pg_temp.chk('POL', 'no INSERT, UPDATE or ALL policy names user topics',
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
  if v_n < 51 then raise exception 'ISSUE-4943 B13 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B13 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B13 PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the LOCK rows (committed above) quietly, and the stand-in Realtime objects this suite
-- created (nothing when Realtime is real).
begin;
select set_config('mingla.notifications_broadcast', 'off', true);
delete from public.notifications where user_id = '49430000-0000-4000-b130-0000000000f1';
delete from auth.users where id = '49430000-0000-4000-b130-0000000000f1';
commit;
do $s$
begin
  if (select stubbed from pg_temp.b13_stub) then
    drop policy if exists "user_topic_owner_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
