-- Issue #4943 step B, slice B13, group 2 (chat) -- private Realtime broadcasts on conv:<id> and
-- user:<uid> for every chat change the apps show. Implementor suite on the fully replayed PG17
-- schema.
--
-- MINGLA-INVARIANT: I-CONV-TOPIC-PARTICIPANT-ONLY | issue #4943 | a private 'conv:<id>' topic is received only by a current participant of that conversation; a non-participant, a person who left or was removed, and anon cannot; clients may send on it only typing events or presence.
-- MINGLA-INVARIANT: I-CHAT-BROADCAST-IDS-ONLY | issue #4943 | chat broadcasts carry row and conversation ids, op and created_at only: no content, no person id.
-- MINGLA-INVARIANT: I-CHAT-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a chat broadcast failure is a WARNING, the chat write commits, and the rest of that transaction skips it.
--
--   LOCK  with ACCESS EXCLUSIVE held on realtime.messages by another session (dblink), 300 message
--         inserts finish in under 1 s and commit; nothing is broadcast.
--   SHAPE the rows written (single send and fan-out) match a byte copy of production's
--         realtime.send; a stack whose realtime.send differs from the pinned md5 fails.
--   TRIG  messages insert / shown update / delete, hidden-column updates silent, internal notes
--         silent, a move tells both chats; reactions; media views to the sender only;
--         participants (membership, read pointer) to the chat and to the person's user topic;
--         presence; a conversations update fans out to every participant's user topic (capped at
--         1000); lifecycle rows to their owner; payload keys exact, no content, no person id.
--   QUIET mingla.chat_broadcast = 'off', issue_4459.backfill = 'on' and the flag explicitly false
--         each send nothing (the flag is read once per transaction).
--   FAN   one Chats-list fan-out per conversation per 5 s; the next change after it fans out.
--   SAFE  a failing realtime.messages insert does not abort the chat write, and the transaction
--         never tries again.
--   CONF  SECURITY DEFINER, empty search_path, lock_timeout 50ms; clients cannot call the senders.
--   POL   a participant receives conv:<id> and typing:<id>; a non-participant, a removed
--         participant and anon do not; malformed topics match nobody; NO client may write conv:<id>
--         (Realtime checks a write once per socket, not per event); a participant may write
--         typing:<id> only;
--         the policies do not reach user:, board_session: or wa-ringing topics; the pre-existing
--         policies are unchanged.
--   FLAG  the realtime_broadcast_chat kill switch exists and is on, and signed-in apps can read it.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite creates
-- a minimal stand-in and re-runs the migration (idempotent) so its policy step installs on it.
--
-- FAILS-ON-REVERT: without 20290315154943 the \ir below fails; with a trigger, a policy, the
-- transaction skip or a quiet GUC removed, TRIG, POL, LOCK or QUIET go red.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on

create temp table b13c_stub (stubbed boolean not null);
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
    insert into pg_temp.b13c_stub values (true);
  else
    insert into pg_temp.b13c_stub values (false);
  end if;
end
$s$;

-- Re-run the migrations (idempotent) so their policy steps see realtime.messages: group 1's
-- user-topic policy too, so the no-widening checks run against it.
\ir ../20290315104943_issue_4943_b13_notifications_broadcast.sql
\ir ../20290315154943_issue_4943_b13_chat_broadcast.sql

create extension if not exists dblink;
-- Nothing left over from an earlier run on these topics.
delete from realtime.messages where topic like 'conv:49430000-0000-4000-b13c-%' or topic like 'user:49430000-0000-4000-b13c-%';

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text);

create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;

-- ───────────────────────────── LOCK (own committed transactions) ─────────────────────────────
begin;
select set_config('mingla.chat_broadcast', 'off', true);
-- A run that stopped half-way may have left its LOCK rows.
delete from public.conversations where id = '49430000-0000-4000-b13c-00000000cf01';
delete from auth.users where id = '49430000-0000-4000-b13c-0000000000f1';
insert into auth.users (id, email) values ('49430000-0000-4000-b13c-0000000000f1', 'lock.b13c4943@test.local');
insert into public.conversations (id, type, created_by) values ('49430000-0000-4000-b13c-00000000cf01', 'direct', '49430000-0000-4000-b13c-0000000000f1');
insert into public.conversation_participants (conversation_id, user_id) values ('49430000-0000-4000-b13c-00000000cf01', '49430000-0000-4000-b13c-0000000000f1');
commit;

select dblink_connect('b13clock', format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), current_user));
select dblink_send_query('b13clock', 'begin; lock table realtime.messages in access exclusive mode; select pg_sleep(30)');
do $w$
begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.05);
  end loop;
end
$w$;
create temp table b13c_lock (held boolean, started timestamptz, ended timestamptz, n bigint, guc text);
insert into b13c_lock (held) select exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
begin;
update b13c_lock set started = clock_timestamp();
with i as (insert into public.messages (conversation_id, sender_id, content, message_type)
           select '49430000-0000-4000-b13c-00000000cf01', '49430000-0000-4000-b13c-0000000000f1', 'm' || g, 'text'
             from generate_series(1, 300) g returning 1)
update b13c_lock set n = (select count(*) from i);
update b13c_lock set ended = clock_timestamp(), guc = current_setting('mingla.chat_broadcast', true);
commit;
select dblink_cancel_query('b13clock');
select dblink_disconnect('b13clock');

-- ───────────────────────────── main checks (rolled back) ─────────────────────────────
begin;

do $t$
declare v record;
begin
  select * into v from b13c_lock;
  perform pg_temp.chk('LOCK', 'another session held ACCESS EXCLUSIVE on realtime.messages', v.held::text, 'true');
  perform pg_temp.chk('LOCK', '300 messages inserted', v.n::text, '300');
  perform pg_temp.chk('LOCK', 'in under 1 s', (v.ended - v.started < interval '1 second')::text, 'true');
  perform pg_temp.chk('LOCK', 'the first failure switched the rest of the transaction off', v.guc, 'off');
  perform pg_temp.chk('LOCK', 'and the inserts committed',
    (select count(*)::text from public.messages where conversation_id = '49430000-0000-4000-b13c-00000000cf01'), '300');
  perform pg_temp.chk('LOCK', 'nothing was broadcast for them',
    (select count(*)::text from realtime.messages where topic in ('conv:49430000-0000-4000-b13c-00000000cf01', 'user:49430000-0000-4000-b13c-0000000000f1')), '0');
end;
$t$;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada', '49430000-0000-4000-b13c-000000000001', 'ada.b13c4943@test.local'),
  ('bo',  '49430000-0000-4000-b13c-000000000002', 'bo.b13c4943@test.local'),
  ('cy',  '49430000-0000-4000-b13c-000000000003', 'cy.b13c4943@test.local'),
  ('dee', '49430000-0000-4000-b13c-000000000004', 'dee.b13c4943@test.local');
insert into auth.users (id, email) select id, email from tx_people;
-- Reactions reference profiles.
insert into public.profiles (id) select id from tx_people on conflict (id) do nothing;

-- conv A: ada + bo (+ dee, removed later). conv B: cy only.
insert into public.conversations (id, type, created_by) values
  ('49430000-0000-4000-b13c-00000000000a', 'direct', '49430000-0000-4000-b13c-000000000001'),
  ('49430000-0000-4000-b13c-00000000000b', 'direct', '49430000-0000-4000-b13c-000000000003');
insert into public.conversation_participants (conversation_id, user_id) values
  ('49430000-0000-4000-b13c-00000000000a', '49430000-0000-4000-b13c-000000000001'),
  ('49430000-0000-4000-b13c-00000000000a', '49430000-0000-4000-b13c-000000000002'),
  ('49430000-0000-4000-b13c-00000000000a', '49430000-0000-4000-b13c-000000000004'),
  ('49430000-0000-4000-b13c-00000000000b', '49430000-0000-4000-b13c-000000000003');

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
create function pg_temp.conv_a() returns uuid language sql as $f$ select '49430000-0000-4000-b13c-00000000000a'::uuid $f$;
create function pg_temp.conv_b() returns uuid language sql as $f$ select '49430000-0000-4000-b13c-00000000000b'::uuid $f$;
-- Messages this suite's topics received, oldest first.
create function pg_temp.sent() returns setof realtime.messages language sql as $f$
  select m.* from realtime.messages m
   where m.topic like 'conv:49430000-0000-4000-b13c-%' or m.topic like 'user:49430000-0000-4000-b13c-%'
   order by m.inserted_at, m.ctid $f$;
create function pg_temp.nsent() returns bigint language sql as $f$ select count(*) from pg_temp.sent() $f$;
create function pg_temp.clear() returns void language sql as $f$
  delete from realtime.messages m where m.topic like 'conv:49430000-0000-4000-b13c-%' or m.topic like 'user:49430000-0000-4000-b13c-%' $f$;
-- "event@topic" of what was sent since the last clear, in order.
create function pg_temp.log() returns text language sql as $f$
  select string_agg(event || '@' || topic, ',' order by inserted_at, ctid) from realtime.messages m
   where m.topic like 'conv:49430000-0000-4000-b13c-%' or m.topic like 'user:49430000-0000-4000-b13c-%' $f$;
create function pg_temp.keys(p jsonb) returns text language sql as $f$
  select string_agg(k, ',' order by k) from jsonb_object_keys(p) k $f$;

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
declare v_id uuid; a realtime.messages; b realtime.messages; f realtime.messages; g realtime.messages;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform pg_temp.chk('SHAPE', 'this stack''s realtime.send is the pinned production one',
      md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))), 'f8a348d03258ab91cfe163840e9f3d2f');
  else
    perform pg_temp.chk('SHAPE', 'no realtime.send on this stack (bare CI): the byte copy stands in', 'n/a', 'n/a');
  end if;
  perform pg_temp.clear();
  insert into public.messages (conversation_id, sender_id, content, message_type)
  values (pg_temp.conv_b(), pg_temp.uid('cy'), 'shape', 'text') returning id into v_id;
  select * into a from pg_temp.sent() s where s.payload->>'message_id' = v_id::text;
  perform pg_temp.chk('SHAPE', 'realtime.topic is set like realtime.send', current_setting('realtime.topic', true), 'conv:' || pg_temp.conv_b()::text);
  perform pg_temp.prod_send(a.payload - 'id', 'message_created', 'conv:' || pg_temp.conv_b()::text, true);
  select * into b from realtime.messages m where m.payload->>'message_id' = v_id::text and m.id <> a.id;
  perform pg_temp.chk('SHAPE', 'same topic, event, private, extension as realtime.send',
    concat_ws('|', a.topic, a.event, a.private, a.extension), concat_ws('|', b.topic, b.event, b.private, b.extension));
  perform pg_temp.chk('SHAPE', 'same payload keys (incl. id) and values apart from id',
    (a.payload - 'id')::text || '|' || pg_temp.keys(a.payload), (b.payload - 'id')::text || '|' || pg_temp.keys(b.payload));
  perform pg_temp.chk('SHAPE', 'payload id is the message row id, as realtime.send does',
    ((a.payload->>'id') = a.id::text and (b.payload->>'id') = b.id::text)::text, 'true');
  -- The fan-out (one insert, many rows) writes the same shape.
  select * into f from pg_temp.sent() s where s.event = 'chat_list_changed' and s.topic = 'user:' || pg_temp.uid('cy')::text;
  perform pg_temp.prod_send(f.payload - 'id', 'chat_list_changed', 'user:' || pg_temp.uid('cy')::text, true);
  select * into g from realtime.messages m where m.event = 'chat_list_changed' and m.topic = f.topic and m.id <> f.id;
  perform pg_temp.chk('SHAPE', 'fan-out row: same columns and payload as realtime.send, id = row id',
    concat_ws('|', f.topic, f.event, f.private, f.extension, (f.payload - 'id')::text, pg_temp.keys(f.payload), ((f.payload->>'id') = f.id::text)::text),
    concat_ws('|', g.topic, g.event, g.private, g.extension, (g.payload - 'id')::text, pg_temp.keys(g.payload), ((g.payload->>'id') = g.id::text)::text));
end;
$t$;

-- ───────────────────────────── TRIG ─────────────────────────────
do $t$
declare v jsonb; v_id uuid; v_r uuid; v_ca text := 'conv:' || pg_temp.conv_a()::text; v_cb text := 'conv:' || pg_temp.conv_b()::text;
  v_ua text := 'user:' || pg_temp.uid('ada')::text; v_ub text := 'user:' || pg_temp.uid('bo')::text; v_ud text := 'user:' || pg_temp.uid('dee')::text;
begin
  perform pg_temp.chk('TRIG', 'the triggers exist',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t where t.tgname like 'chat_broadcast_%' and not t.tgisinternal),
    'chat_broadcast_conversations,chat_broadcast_lifecycle,chat_broadcast_media_views,chat_broadcast_messages_del,chat_broadcast_messages_ins,chat_broadcast_messages_upd,chat_broadcast_participants,chat_broadcast_participants_upd,chat_broadcast_presence,chat_broadcast_presence_upd,chat_broadcast_reactions');

  -- A message: conv topic + every participant's Chats list (the conversations bump).
  perform pg_temp.clear();
  insert into public.messages (conversation_id, sender_id, content, message_type)
  values (pg_temp.conv_a(), pg_temp.uid('ada'), 'Secret words b13c', 'text') returning id into v_id;
  perform pg_temp.chk('TRIG', 'a message: message_created to conv:A and chat_list_changed to its three participants',
    (select string_agg(event || '@' || topic, ',' order by event, topic) from pg_temp.sent()),
    (select string_agg(x, ',' order by x) from unnest(array['message_created@' || v_ca, 'chat_list_changed@' || v_ua, 'chat_list_changed@' || v_ub, 'chat_list_changed@' || v_ud]) x));
  select payload into v from pg_temp.sent() s where s.event = 'message_created';
  perform pg_temp.chk('TRIG', 'message payload keys are exactly conversation_id, created_at, id, message_id, op', pg_temp.keys(v), 'conversation_id,created_at,id,message_id,op');
  perform pg_temp.chk('TRIG', 'message payload names the row and op created', (v->>'message_id') || '/' || (v->>'op'), v_id::text || '/created');
  perform pg_temp.chk('TRIG', 'no payload carries content or a person id',
    (select bool_or(s.payload::text like '%Secret%' or s.payload::text like '%' || pg_temp.uid('ada')::text || '%' or s.payload::text like '%' || pg_temp.uid('bo')::text || '%') from pg_temp.sent() s)::text, 'false');
  perform pg_temp.chk('TRIG', 'every row is a private broadcast', (select bool_and(private and extension = 'broadcast')::text from pg_temp.sent()), 'true');

  perform pg_temp.clear();
  update public.messages set content = 'edited' where id = v_id;
  perform pg_temp.chk('TRIG', 'an edit sends message_updated to conv:A only', pg_temp.log(), 'message_updated@' || v_ca);
  perform pg_temp.clear();
  update public.messages set is_read = true, read_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'a read receipt sends message_updated', pg_temp.log(), 'message_updated@' || v_ca);
  perform pg_temp.clear();
  update public.messages set file_check_claimed_at = now(), updated_at = now() where id = v_id;
  perform pg_temp.chk('TRIG', 'bookkeeping (claimed_at, updated_at) sends nothing', coalesce(pg_temp.log(), ''), '');

  -- Internal staff notes never broadcast (live triggers: the insert guard itself is tested).
  perform pg_temp.clear();
  delete from public.chat_list_fanout_state where conversation_id = pg_temp.conv_a();
  insert into public.messages (conversation_id, sender_id, content, message_type, is_internal)
  values (pg_temp.conv_a(), pg_temp.uid('ada'), 'staff only', 'text', true) returning id into v_r;
  perform pg_temp.chk('TRIG', 'an internal note insert sends no message_created',
    (select count(*)::text from pg_temp.sent() s where s.topic like 'conv:%'), '0');
  perform pg_temp.clear();
  update public.messages set content = 'staff only 2' where id = v_r;
  delete from public.messages where id = v_r;
  perform pg_temp.chk('TRIG', 'an internal note: edit and delete send nothing', coalesce(pg_temp.log(), ''), '');
  -- A message turned into a staff note: a server-only delete for the participants.
  insert into public.messages (conversation_id, sender_id, content, message_type)
  values (pg_temp.conv_a(), pg_temp.uid('ada'), 'to hide', 'text') returning id into v_r;
  perform pg_temp.clear();
  update public.messages set is_internal = true where id = v_r;
  perform pg_temp.chk('TRIG', 'turning a message internal sends message_deleted', pg_temp.log(), 'message_deleted@' || v_ca);
  set local session_replication_role = replica;
  delete from public.messages where id = v_r;
  set local session_replication_role = origin;

  -- A move tells both chats.
  perform pg_temp.clear();
  set local session_replication_role = replica;
  update public.messages set conversation_id = pg_temp.conv_b() where id = v_id;
  set local session_replication_role = origin;
  perform pg_temp.chk('TRIG', 'a move (replica role: no triggers) sends nothing', coalesce(pg_temp.log(), ''), '');
  update public.messages set conversation_id = pg_temp.conv_a() where id = v_id;
  perform pg_temp.chk('TRIG', 'a move: deleted to the old chat, created to the new one',
    (select string_agg(event || '@' || topic, ',' order by event) from pg_temp.sent() s where s.event like 'message_%'),
    'message_created@' || v_ca || ',message_deleted@' || v_cb);

  -- Reactions.
  perform pg_temp.clear();
  insert into public.direct_message_reactions (message_id, user_id, emoji) values (v_id, pg_temp.uid('bo'), '🔥') returning id into v_r;
  select payload into v from pg_temp.sent() s where s.event = 'reaction_changed';
  perform pg_temp.chk('TRIG', 'a reaction sends reaction_changed to conv:A', pg_temp.log(), 'reaction_changed@' || v_ca);
  perform pg_temp.chk('TRIG', 'reaction payload: conversation_id, id, message_id, op, reaction_id; op created',
    pg_temp.keys(v) || '/' || (v->>'op') || '/' || (v->>'reaction_id'), 'conversation_id,id,message_id,op,reaction_id/created/' || v_r::text);
  perform pg_temp.clear();
  delete from public.direct_message_reactions where id = v_r;
  perform pg_temp.chk('TRIG', 'removing it sends reaction_changed op deleted',
    (select string_agg(event || '/' || (payload->>'op'), ',') from pg_temp.sent()), 'reaction_changed/deleted');

  -- Media views: to the sender's own user topic only.
  perform pg_temp.clear();
  insert into public.message_media_views (message_id, user_id) values (v_id, pg_temp.uid('bo'));
  perform pg_temp.chk('TRIG', 'a media view tells the sender only', pg_temp.log(), 'media_viewed@' || v_ua);

  -- Participants: read pointer, membership.
  perform pg_temp.clear();
  update public.conversation_participants set last_read_at = now() where conversation_id = pg_temp.conv_a() and user_id = pg_temp.uid('bo');
  perform pg_temp.chk('TRIG', 'a read pointer: read_changed to conv:A and chat_list_changed to bo',
    pg_temp.log(), 'read_changed@' || v_ca || ',chat_list_changed@' || v_ub);
  select payload into v from pg_temp.sent() s where s.event = 'read_changed';
  perform pg_temp.chk('TRIG', 'read_changed carries no person id', pg_temp.keys(v), 'conversation_id,id,op');
  perform pg_temp.clear();
  update public.conversation_participants set notifications_muted = true where conversation_id = pg_temp.conv_a() and user_id = pg_temp.uid('bo');
  perform pg_temp.chk('TRIG', 'muting tells only the person''s own list', pg_temp.log(), 'chat_list_changed@' || v_ub);
  perform pg_temp.clear();
  insert into public.conversation_participants (conversation_id, user_id) values (pg_temp.conv_b(), pg_temp.uid('ada'));
  perform pg_temp.chk('TRIG', 'joining: participant_changed to the chat, chat_list_changed to the person',
    pg_temp.log(), 'participant_changed@' || v_cb || ',chat_list_changed@' || v_ua);
  select payload into v from pg_temp.sent() s where s.event = 'participant_changed';
  perform pg_temp.chk('TRIG', 'participant_changed carries no person id', pg_temp.keys(v) || '/' || (v->>'op'), 'conversation_id,id,op/created');
  perform pg_temp.clear();
  delete from public.conversation_participants where conversation_id = pg_temp.conv_b() and user_id = pg_temp.uid('ada');
  perform pg_temp.chk('TRIG', 'leaving: participant_changed op deleted, and the person''s list',
    (select string_agg(event || '/' || (payload->>'op'), ',' order by event) from pg_temp.sent()), 'chat_list_changed/deleted,participant_changed/deleted');

  -- Presence and lifecycle.
  perform pg_temp.clear();
  insert into public.conversation_presence (conversation_id, user_id, is_online) values (pg_temp.conv_a(), pg_temp.uid('ada'), true);
  perform pg_temp.chk('TRIG', 'presence: coming online sends', pg_temp.log(), 'presence_changed@' || v_ca);
  perform pg_temp.clear();
  -- 10 heartbeats: the app's upsert re-writes is_online unchanged.
  for i in 1..10 loop
    insert into public.conversation_presence (conversation_id, user_id, is_online, last_seen_at)
    values (pg_temp.conv_a(), pg_temp.uid('ada'), true, now())
    on conflict (conversation_id, user_id) do update set is_online = excluded.is_online, last_seen_at = excluded.last_seen_at;
  end loop;
  perform pg_temp.chk('TRIG', 'presence: 10 unchanged heartbeats send nothing', pg_temp.nsent()::text, '0');
  update public.conversation_presence set is_online = false where conversation_id = pg_temp.conv_a() and user_id = pg_temp.uid('ada');
  perform pg_temp.chk('TRIG', 'presence: going offline sends', pg_temp.log(), 'presence_changed@' || v_ca);
  perform pg_temp.clear();
  insert into public.conversation_participant_lifecycle (conversation_id, user_id, hidden_at) values (pg_temp.conv_a(), pg_temp.uid('bo'), now());
  update public.conversation_participant_lifecycle set hidden_at = null where conversation_id = pg_temp.conv_a() and user_id = pg_temp.uid('bo');
  perform pg_temp.chk('TRIG', 'my lifecycle row tells only my list', pg_temp.log(), 'chat_list_changed@' || v_ub || ',chat_list_changed@' || v_ub);

  -- Delete.
  perform pg_temp.clear();
  delete from public.messages where id = v_id;
  perform pg_temp.chk('TRIG', 'a delete sends message_deleted to conv:A (its reactions'' cascade sends nothing)',
    (select string_agg(event || '@' || topic, ',') from pg_temp.sent() s where s.topic like 'conv:%'), 'message_deleted@' || v_ca);
end;
$t$;

-- Fan-out cap: a conversation with more than 1000 participants sends no Chats-list rows.
do $t$
declare v_big uuid := '49430000-0000-4000-b13c-00000000b16b'; v_n bigint;
begin
  insert into auth.users (id, email)
    select ('49430000-0000-4000-b13c-' || lpad(to_hex(g), 12, '0'))::uuid, 'big' || g || '.b13c4943@test.local' from generate_series(65536, 65536 + 1000) g;
  insert into public.conversations (id, type, created_by, name) values (v_big, 'group', pg_temp.uid('ada'), 'Big b13c');
  perform set_config('mingla.chat_broadcast', 'off', true);
  insert into public.conversation_participants (conversation_id, user_id)
    select v_big, ('49430000-0000-4000-b13c-' || lpad(to_hex(g), 12, '0'))::uuid from generate_series(65536, 65536 + 1000) g;
  perform set_config('mingla.chat_broadcast', '', true);
  perform pg_temp.clear();
  update public.conversations set last_message_at = now() where id = v_big;
  perform pg_temp.chk('TRIG', '1001 participants: no fan-out', pg_temp.nsent()::text, '0');
  delete from public.conversation_participants where conversation_id = v_big and user_id = '49430000-0000-4000-b13c-000000010000';
  delete from public.chat_list_fanout_state where conversation_id = v_big;
  perform pg_temp.clear();
  update public.conversations set last_message_at = now() where id = v_big;
  perform pg_temp.chk('TRIG', '1000 participants: 1000 Chats-list rows in one insert',
    (select count(distinct topic)::text from pg_temp.sent() s where s.event = 'chat_list_changed'), '1000');
  -- Coalesced: 20 more changes inside the 5 s window fan out nothing more.
  perform pg_temp.clear();
  for i in 1..20 loop
    update public.conversations set last_message_at = now() where id = v_big;
  end loop;
  perform pg_temp.chk('FAN', '20 changes inside the window: 0 more Chats-list rows', pg_temp.nsent()::text, '0');
  -- After the window the next change fans out again (the apps' +6 s re-read covers the gap).
  update public.chat_list_fanout_state set last_sent_at = last_sent_at - interval '6 seconds' where conversation_id = v_big;
  update public.conversations set last_message_at = now() where id = v_big;
  perform pg_temp.chk('FAN', 'the first change after the window fans out once', pg_temp.nsent()::text, '1000');
  perform pg_temp.chk('FAN', 'the window state is server-only',
    (has_table_privilege('authenticated', 'public.chat_list_fanout_state', 'select')
     or has_table_privilege('anon', 'public.chat_list_fanout_state', 'select'))::text, 'false');
end;
$t$;

-- ───────────────────────────── QUIET ─────────────────────────────
do $t$
declare v_n bigint;
begin
  perform pg_temp.clear();
  perform set_config('mingla.chat_broadcast', 'off', true);
  insert into public.messages (conversation_id, sender_id, content, message_type) values (pg_temp.conv_a(), pg_temp.uid('ada'), 'quiet', 'text');
  perform pg_temp.chk('QUIET', 'mingla.chat_broadcast = off: a bulk job sends nothing', pg_temp.nsent()::text, '0');
  perform set_config('mingla.chat_broadcast', '', true);

  perform set_config('issue_4459.backfill', 'on', true);
  insert into public.conversation_participants (conversation_id, user_id) values (pg_temp.conv_b(), pg_temp.uid('bo'));
  update public.conversations set last_message_at = now() where id = pg_temp.conv_b();
  perform pg_temp.chk('QUIET', 'the guest-chat backfill (issue_4459.backfill = on) sends nothing', pg_temp.nsent()::text, '0');
  delete from public.conversation_participants where conversation_id = pg_temp.conv_b() and user_id = pg_temp.uid('bo');
  perform set_config('issue_4459.backfill', '', true);

  update public.feature_flags set is_enabled = false where flag_key = 'realtime_broadcast_chat';
  perform set_config('mingla.chat_broadcast_flag', '', true);
  insert into public.messages (conversation_id, sender_id, content, message_type) values (pg_temp.conv_a(), pg_temp.uid('ada'), 'off', 'text');
  perform pg_temp.chk('QUIET', 'flag false: a message sends nothing', pg_temp.nsent()::text, '0');
  perform pg_temp.chk('QUIET', 'the flag is cached for the transaction', current_setting('mingla.chat_broadcast_flag', true), 'off');
  update public.feature_flags set is_enabled = true where flag_key = 'realtime_broadcast_chat';
  insert into public.messages (conversation_id, sender_id, content, message_type) values (pg_temp.conv_a(), pg_temp.uid('ada'), 'still off', 'text');
  perform pg_temp.chk('QUIET', 'flag read once per transaction (turned on mid-transaction: still off)', pg_temp.nsent()::text, '0');
  perform set_config('mingla.chat_broadcast_flag', '', true);
  insert into public.messages (conversation_id, sender_id, content, message_type) values (pg_temp.conv_a(), pg_temp.uid('ada'), 'on', 'text');
  perform pg_temp.chk('QUIET', 'flag true in a new transaction: it sends',
    (select count(*)::text from pg_temp.sent() s where s.event = 'message_created'), '1');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create sequence pg_temp.b13c_attempts;
grant usage, select on sequence pg_temp.b13c_attempts to public;
create function pg_temp.b13c_break() returns trigger language plpgsql as $f$
begin
  perform nextval('pg_temp.b13c_attempts');
  raise exception 'realtime is down' using errcode = '08006';
end $f$;
create trigger b13c_break before insert on realtime.messages for each row execute function pg_temp.b13c_break();

do $t$
declare v_id uuid;
begin
  insert into public.messages (conversation_id, sender_id, content, message_type) values (pg_temp.conv_a(), pg_temp.uid('ada'), 'safe', 'text') returning id into v_id;
  perform pg_temp.chk('SAFE', 'a failing broadcast does not abort the message insert', (select count(*)::text from public.messages where id = v_id), '1');
  update public.messages set content = 'safe 2' where id = v_id;
  insert into public.direct_message_reactions (message_id, user_id, emoji) values (v_id, pg_temp.uid('bo'), '👍');
  update public.conversation_participants set last_read_at = now() where conversation_id = pg_temp.conv_a() and user_id = pg_temp.uid('bo');
  delete from public.messages where id = v_id;
  perform pg_temp.chk('SAFE', 'nor the edit, reaction, read pointer or delete', (select count(*)::text from public.messages where id = v_id), '0');
  perform pg_temp.chk('SAFE', 'after the first failure the transaction never tries again', currval('pg_temp.b13c_attempts')::text, '1');
  perform pg_temp.chk('SAFE', 'the skip is transaction-local', current_setting('mingla.chat_broadcast', true), 'off');
  perform set_config('mingla.chat_broadcast', '', true);
end;
$t$;
drop trigger b13c_break on realtime.messages;

-- ───────────────────────────── CONF ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CONF', 'senders and triggers: SECURITY DEFINER, empty search_path, lock_timeout 50ms',
    (select count(*)::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'chat_broadcast_%'
       and p.proname <> 'chat_broadcast_enabled'
       and p.prosecdef and p.proconfig @> array['lock_timeout=50ms', 'search_path=""']), '9');
  perform pg_temp.chk('CONF', 'clients cannot call any chat_broadcast_ function',
    (select bool_or(has_function_privilege(r, p.oid, 'execute'))::text
       from pg_proc p cross join unnest(array['anon', 'authenticated']) r
      where p.pronamespace = 'public'::regnamespace and p.proname like 'chat_broadcast_%'), 'false');
  perform pg_temp.chk('CONF', 'the topic check: definer, empty search_path, authenticated only',
    (select p.prosecdef::text || '/' || array_to_string(p.proconfig, ';') || '/'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '/' || has_function_privilege('anon', p.oid, 'execute')::text
       from pg_proc p where p.oid = 'public.realtime_conv_topic_is_participant(text)'::regprocedure),
    'true/search_path=""/true/false');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
delete from realtime.messages m where m.topic like 'conv:%' or m.topic like 'typing:%' or m.topic like 'user:%' or m.topic like 'board_session:%' or m.topic = 'wa-ringing';
-- dee leaves conv A (the row is deleted, as leave_group_conversation does).
select set_config('mingla.chat_broadcast', 'off', true);
delete from public.conversation_participants where conversation_id = '49430000-0000-4000-b13c-00000000000a' and user_id = '49430000-0000-4000-b13c-000000000004';
select set_config('mingla.chat_broadcast', '', true);
insert into realtime.messages (topic, extension, payload, event, private)
select 'conv:' || pg_temp.conv_a()::text, 'broadcast', '{"message_id":"x"}'::jsonb, 'message_created', true
union all select 'conv:' || pg_temp.conv_a()::text, 'presence', '{}', 'presence', true
union all select 'typing:' || pg_temp.conv_a()::text, 'broadcast', '{"userId":"x"}', 'typing_start', true
union all select 'conv:' || pg_temp.conv_b()::text, 'broadcast', '{}', 'message_created', true
union all select 'conv:' || upper(pg_temp.conv_a()::text), 'broadcast', '{}', 'message_created', true
union all select 'conv:' || pg_temp.conv_a()::text || 'x', 'broadcast', '{}', 'message_created', true
union all select 'conv:' || pg_temp.conv_a()::text || ',' || pg_temp.conv_b()::text, 'broadcast', '{}', 'message_created', true
union all select 'conv:', 'broadcast', '{}', 'message_created', true
union all select 'xconv:' || pg_temp.conv_a()::text, 'broadcast', '{}', 'message_created', true
union all select 'user:' || pg_temp.uid('bo')::text, 'broadcast', '{}', 'chat_list_changed', true
union all select 'board_session:' || pg_temp.conv_a()::text, 'broadcast', '{}', 'x', true
union all select 'wa-ringing', 'broadcast', '{}', 'x', true;

do $t$
declare
  v_ca text := 'conv:' || pg_temp.conv_a()::text;
  v_q text := format('select count(*)::text from realtime.messages where topic = %L', 'conv:' || pg_temp.conv_a()::text);
  v_all text := 'select coalesce(string_agg(topic || ''/'' || extension, '','' order by topic, extension), '''') from realtime.messages';
  v_ins text := 'insert into realtime.messages (topic, extension, payload, event, private) values (%L, %L, ''{}'', %L, true) returning topic';
  v_ta text := 'typing:' || pg_temp.conv_a()::text;
begin
  perform pg_temp.chk('POL', 'the policies: SELECT and INSERT to authenticated only',
    (select string_agg(policyname || ':' || cmd || '/' || roles::text, ',' order by policyname) from pg_policies
      where schemaname = 'realtime' and tablename = 'messages' and (policyname like 'conv_topic_%' or policyname like 'typing_topic_participant_%')),
    'conv_topic_participant_can_receive:SELECT/{authenticated},typing_topic_participant_can_send:INSERT/{authenticated}');
  perform pg_temp.chk('POL', 'RLS is on for realtime.messages', (select relrowsecurity::text from pg_class where oid = 'realtime.messages'::regclass), 'true');
  perform pg_temp.chk('POL', 'a participant receives conv:A broadcast and presence', pg_temp.as_('ada', v_q), '2');
  perform pg_temp.chk('POL', 'the other participant too', pg_temp.as_('bo', v_q), '2');
  perform pg_temp.chk('POL', 'a non-participant cannot', pg_temp.as_('cy', v_q), '0');
  perform pg_temp.chk('POL', 'a participant who left cannot', pg_temp.as_('dee', v_q), '0');
  perform pg_temp.chk('POL', 'anon cannot', pg_temp.as_(null, v_q), '0');
  perform pg_temp.chk('POL', 'ada sees exactly conv:A (both) and typing:A, nothing else: no upper-case, suffix, list, bare or prefixed topic, no user:bo, board_session or wa-ringing',
    pg_temp.as_('ada', v_all), v_ca || '/broadcast,' || v_ca || '/presence,' || v_ta || '/broadcast');
  perform pg_temp.chk('POL', 'bo sees conv:A, typing:A and only his own user topic',
    pg_temp.as_('bo', v_all), v_ca || '/broadcast,' || v_ca || '/presence,' || v_ta || '/broadcast,user:' || pg_temp.uid('bo')::text || '/broadcast');
  perform pg_temp.chk('POL', 'a non-participant, a leaver and anon cannot receive typing:A',
    pg_temp.as_('cy', format('select count(*)::text from realtime.messages where topic = %L', v_ta)) || '/' ||
    pg_temp.as_('dee', format('select count(*)::text from realtime.messages where topic = %L', v_ta)) || '/' ||
    pg_temp.as_(null, format('select count(*)::text from realtime.messages where topic = %L', v_ta)), '0/0/0');
  perform pg_temp.chk('POL', 'cy sees conv:B only', pg_temp.as_('cy', v_all), 'conv:' || pg_temp.conv_b()::text || '/broadcast');

  -- Sends: typing:<id> only. Realtime checks a write once per socket, not per event, so conv:<id>
  -- (server events) takes no client write at all.
  perform pg_temp.chk('POL', 'a participant may send typing_start on typing:A', pg_temp.as_('ada', format(v_ins, v_ta, 'broadcast', 'typing_start')), v_ta);
  perform pg_temp.chk('POL', 'typing_stop', pg_temp.as_('ada', format(v_ins, v_ta, 'broadcast', 'typing_stop')), v_ta);
  perform pg_temp.chk('POL', 'typing (Host brand group)', pg_temp.as_('bo', format(v_ins, v_ta, 'broadcast', 'typing')), v_ta);
  perform pg_temp.chk('POL', 'presence', pg_temp.as_('ada', format(v_ins, v_ta, 'presence', null)), v_ta);
  perform pg_temp.chk('POL', 'the event-less join-time write check on typing:A',
    pg_temp.as_('ada', format('insert into realtime.messages (topic, extension, private) values (%L, ''broadcast'', true) returning topic', v_ta)), v_ta);
  perform pg_temp.chk('POL', 'a participant cannot write conv:A at all: event-less, typing or a forged message_created',
    left(pg_temp.as_('ada', format('insert into realtime.messages (topic, extension, private) values (%L, ''broadcast'', true) returning topic', v_ca)), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, v_ca, 'broadcast', 'typing_start')), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, v_ca, 'broadcast', 'message_created')), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, v_ca, 'presence', null)), 10), 'ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:');
  perform pg_temp.chk('POL', 'a non-participant cannot send typing', left(pg_temp.as_('cy', format(v_ins, v_ta, 'broadcast', 'typing_start')), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'a participant who left cannot', left(pg_temp.as_('dee', format(v_ins, v_ta, 'broadcast', 'typing_start')), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'anon cannot', left(pg_temp.as_(null, format(v_ins, v_ta, 'broadcast', 'typing_start')), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'a participant cannot send typing on their own user topic',
    left(pg_temp.as_('ada', format(v_ins, 'user:' || pg_temp.uid('ada')::text, 'broadcast', 'typing_start')), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'nor on board_session: or wa-ringing',
    left(pg_temp.as_('ada', format(v_ins, 'board_session:' || pg_temp.conv_a()::text, 'broadcast', 'typing_start')), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, 'wa-ringing', 'broadcast', 'typing_start')), 10), 'ERR:42501:|ERR:42501:');
  perform pg_temp.chk('POL', 'nor on a malformed typing topic',
    left(pg_temp.as_('ada', format(v_ins, 'typing:' || upper(pg_temp.conv_a()::text), 'broadcast', 'typing_start')), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, v_ta || ',' || pg_temp.conv_b()::text, 'broadcast', 'typing_start')), 10) || '|' ||
    left(pg_temp.as_('ada', format(v_ins, v_ta || 'x', 'broadcast', 'typing_start')), 10), 'ERR:42501:|ERR:42501:|ERR:42501:');
  perform pg_temp.chk('POL', 'the only INSERT policy on realtime.messages is the typing one (and B14''s rooms, which its own suite pins)',
    (select string_agg(policyname, ',') from pg_policies where schemaname = 'realtime' and tablename = 'messages' and cmd in ('INSERT', 'ALL', 'UPDATE') and policyname <> 'live_room_member_can_send'),
    'typing_topic_participant_can_send');
  perform pg_temp.chk('POL', 'the B13 user-topic policy is unchanged',
    (select replace(qual, 'auth.uid()', 'uid()') from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = 'user_topic_owner_can_receive'),
    '((extension = ''broadcast''::text) AND (topic = (''user:''::text || (( SELECT uid() AS uid))::text)))');
end;
$t$;

-- ───────────────────────────── FLAG ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('FLAG', 'the kill switch exists and is on',
    (select is_enabled::text from public.feature_flags where flag_key = 'realtime_broadcast_chat'), 'true');
  perform pg_temp.chk('FLAG', 'signed-in apps can read it',
    pg_temp.as_('ada', 'select is_enabled::text from public.feature_flags where flag_key = ''realtime_broadcast_chat'''), 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 85 then raise exception 'ISSUE-4943 B13C FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B13C FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B13C PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the LOCK rows (committed above) quietly, and the stand-in Realtime objects this suite
-- created (nothing when Realtime is real).
begin;
select set_config('mingla.chat_broadcast', 'off', true);
delete from public.conversations where id = '49430000-0000-4000-b13c-00000000cf01';
delete from auth.users where id = '49430000-0000-4000-b13c-0000000000f1';
commit;
do $s$
begin
  if (select stubbed from pg_temp.b13c_stub) then
    drop policy if exists "conv_topic_participant_can_receive" on realtime.messages;
    drop policy if exists "conv_topic_participant_can_send_typing" on realtime.messages;
    drop policy if exists "user_topic_owner_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
