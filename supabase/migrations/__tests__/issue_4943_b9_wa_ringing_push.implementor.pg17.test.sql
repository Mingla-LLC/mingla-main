-- Issue #4943 step B, slice B9 -- the WhatsApp ringing bar is pushed (a private Realtime broadcast
-- on 'wa-ringing'), not polled. Implementor suite on the fully replayed PG17 schema.
--
-- MINGLA-INVARIANT: I-WA-RINGING-PUSH-CARRIES-NO-PERSONAL-DATA | issue #4943 | the wa-ringing
--   broadcast payload is only call_id, started_at and kind (plus the message id the real
--   realtime.send adds); who sees a call is decided by whatsapp_ringing_for_me() alone, and its
--   next_check_at hint names no call.
-- MINGLA-INVARIANT: I-WA-RINGING-NEXT-CHECK-ON-SERVER-CLOCK | issue #4943 | whatsapp_ringing_for_me
--   returns server_now and next_check_at (the earliest +10 s of a live call owned by someone else
--   that I have not declined), so the browser times its re-read on the database clock.
-- MINGLA-INVARIANT: I-WA-RINGING-PUSH-NEVER-FAILS-THE-WEBHOOK | issue #4943 | a Realtime error in
--   the whatsapp_ringing trigger is a WARNING; the webhook's insert or update always commits.
-- MINGLA-INVARIANT: I-WA-RINGING-TOPIC-CALLS-ON-ONLY | issue #4943 | only a signed-in person with
--   Hosts and Creators access and WhatsApp calls on (while calls are live) may receive the
--   wa-ringing topic; anon, calls-off people and people without access may not.
--
--   TRIG  insert sends 'ring'; answered_by, declined_by and ended_at send answered / declined /
--         ended (also through whatsapp_call_take); an unrelated update sends nothing; topic is
--         'wa-ringing', private; the payload has exactly call_id, started_at and kind (this stub;
--         the real realtime.send also adds its message id).
--   HINT  whatsapp_ringing_for_me keeps every rule (owner first, others after 10 s, declined,
--         90 s expiry, calls off) and adds server_now and next_check_at: started_at + 10 s for a
--         live call owned by someone else that I have not declined; null otherwise; no call detail.
--   SAFE  realtime.send raising, or missing entirely, does not abort the insert or update.
--   POL   realtime.messages: a calls-on person with access sees the wa-ringing broadcast;
--         anon, a calls-off person, a person without Hosts and Creators access and anyone while
--         calls are not live see nothing; the policy is FOR SELECT TO authenticated only.
--   GRANT the trigger function is not callable by clients; can_listen is not callable by anon.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite
-- creates a minimal stand-in first and re-runs the migration, which is idempotent, so its policy
-- step installs on the stand-in. The stand-in is removed at the end. Where Realtime is present
-- the real table is used.
--
-- FAILS-ON-REVERT: without 20290311044943_issue_4943_b9_wa_ringing_push.sql the \ir below fails
-- and, with it restored but the trigger or policy removed, TRIG and POL go red.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on

create temp table b9_stub (stubbed boolean not null, stubbed_send boolean not null default false);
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
    grant select on realtime.messages to anon, authenticated;
    insert into pg_temp.b9_stub values (true);
  else
    insert into pg_temp.b9_stub values (false);
  end if;
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
    language sql as $f$ insert into realtime.messages (topic, extension, payload, event, private) values (topic, 'broadcast', payload, event, private) $f$;
    update pg_temp.b9_stub set stubbed_send = true;
  end if;
end
$s$;

-- Re-run the migration (idempotent) so its policy step sees realtime.messages.
\ir ../20290311044943_issue_4943_b9_wa_ringing_push.sql

begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '49430000-0000-4000-b900-000000000001', 'seth.b94943@test.local'),
  ('tao',  '49430000-0000-4000-b900-000000000002', 'tao.b94943@test.local'),
  ('kemi', '49430000-0000-4000-b900-000000000003', 'kemi.b94943@test.local'),
  ('zed',  '49430000-0000-4000-b900-000000000004', 'zed.b94943@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.b94943@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who in ('tao', 'kemi');
-- zed has no team access at all, but has calls switched on in their settings row.
insert into public.outreach_person_settings (email, whatsapp_calls_on, updated_by) values
  ('tao.b94943@test.local', true, 'seth.b94943@test.local'),
  ('kemi.b94943@test.local', false, 'seth.b94943@test.local'),
  ('zed.b94943@test.local', true, 'seth.b94943@test.local')
on conflict (email) do update set whatsapp_calls_on = excluded.whatsapp_calls_on;
update public.ops_settings set value = value || '{"calls_live": true}' where key = 'whatsapp';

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

-- A recording realtime.send for TRIG (rolled back with everything else).
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language sql as $f$ insert into pg_temp.tx_sent (payload, event, topic, private) values (payload, event, topic, private) $f$;

-- ───────────────────────────── TRIG ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.chk('TRIG', 'the trigger exists on whatsapp_ringing',
    (select count(*)::text from pg_trigger t where t.tgrelid = 'public.whatsapp_ringing'::regclass and t.tgname = 'whatsapp_ringing_broadcast_trg' and not t.tgisinternal), '1');

  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, offer_sdp, started_at)
  values ('b9call-1', '+2340000049431', 'tao.b94943@test.local', 'v=0 offer', now() - interval '2 seconds');
  perform pg_temp.chk('TRIG', 'insert sends one ring', (select string_agg(event, ',' order by seq) from tx_sent), 'ring');
  select payload into v from tx_sent order by seq desc limit 1;
  perform pg_temp.chk('TRIG', 'payload has exactly call_id, kind, started_at (stub; real Realtime adds id)',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'call_id,kind,started_at');
  perform pg_temp.chk('TRIG', 'payload carries no number, name or owner', (v::text like '%+234%' or v::text like '%b94943%')::text, 'false');
  perform pg_temp.chk('TRIG', 'payload call_id and kind', (v->>'call_id') || '/' || (v->>'kind'), 'b9call-1/ring');
  perform pg_temp.chk('TRIG', 'payload started_at is the row''s',
    ((v->>'started_at')::timestamptz = (select started_at from public.whatsapp_ringing where call_id = 'b9call-1'))::text, 'true');
  perform pg_temp.chk('TRIG', 'topic wa-ringing, private',
    (select topic || '/' || private::text from tx_sent order by seq desc limit 1), 'wa-ringing/true');

  update public.whatsapp_ringing set offer_sdp = 'v=0 offer 2' where call_id = 'b9call-1';
  perform pg_temp.chk('TRIG', 'an unrelated update sends nothing', (select count(*)::text from tx_sent), '1');

  perform pg_temp.chk('TRIG', 'tao declines through whatsapp_call_take',
    pg_temp.as_('tao', 'select (public.whatsapp_call_take(''b9call-1'', ''decline'')->>''declined'')'), 'true');
  perform pg_temp.chk('TRIG', 'a decline sends declined', (select event from tx_sent order by seq desc limit 1), 'declined');

  perform pg_temp.chk('TRIG', 'answer through whatsapp_call_take',
    pg_temp.as_('seth', 'select (public.whatsapp_call_take(''b9call-1'', ''answer'')->>''call_id'')'), 'b9call-1');
  perform pg_temp.chk('TRIG', 'an answer sends answered', (select event from tx_sent order by seq desc limit 1), 'answered');

  update public.whatsapp_ringing set ended_at = now() where call_id = 'b9call-1';
  perform pg_temp.chk('TRIG', 'the end sends ended', (select event from tx_sent order by seq desc limit 1), 'ended');
  update public.whatsapp_ringing set ended_at = coalesce(ended_at, now()) where call_id = 'b9call-1';
  perform pg_temp.chk('TRIG', 'a repeated end sends nothing more', (select count(*)::text from tx_sent), '4');
  perform pg_temp.chk('TRIG', 'every event in order', (select string_agg(event, ',' order by seq) from tx_sent), 'ring,declined,answered,ended');
  perform pg_temp.chk('TRIG', 'every payload kind matches its event', (select bool_and(payload->>'kind' = event)::text from tx_sent), 'true');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language plpgsql as $f$ begin raise exception 'realtime is down' using errcode = '08006'; end $f$;

do $t$
begin
  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, started_at)
  values ('b9call-2', '+2340000049432', 'tao.b94943@test.local', now());
  perform pg_temp.chk('SAFE', 'a failing realtime.send does not abort the insert',
    (select count(*)::text from public.whatsapp_ringing where call_id = 'b9call-2'), '1');
  update public.whatsapp_ringing set ended_at = now() where call_id = 'b9call-2';
  perform pg_temp.chk('SAFE', 'nor the update', (select (ended_at is not null)::text from public.whatsapp_ringing where call_id = 'b9call-2'), 'true');
end;
$t$;

drop function realtime.send(jsonb, text, text, boolean);

do $t$
begin
  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, started_at)
  values ('b9call-3', '+2340000049433', null, now());
  perform pg_temp.chk('SAFE', 'a missing realtime.send does not abort the insert',
    (select count(*)::text from public.whatsapp_ringing where call_id = 'b9call-3'), '1');
end;
$t$;

-- ───────────────────────────── HINT ─────────────────────────────
do $t$
declare v jsonb; v_started timestamptz := now() - interval '3 seconds';
begin
  delete from public.whatsapp_ringing where call_id like 'b9call-%';
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'nothing ringing: no items, no next check',
    (v->>'on') || '/' || jsonb_array_length(v->'items')::text || '/' || coalesce(v->>'next_check_at', 'null'), 'true/0/null');
  perform pg_temp.chk('HINT', 'server_now is the database clock', ((v->>'server_now')::timestamptz = now())::text, 'true');
  perform pg_temp.chk('HINT', 'the answer has only on, items, server_now, next_check_at',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'items,next_check_at,on,server_now');

  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, started_at)
  values ('b9hint-seth', '+2340000049441', 'seth.b94943@test.local', v_started);
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'someone else''s call 3 s in: not shown to me yet', jsonb_array_length(v->'items')::text, '0');
  perform pg_temp.chk('HINT', 'next_check_at is its started_at + 10 s',
    ((v->>'next_check_at')::timestamptz = v_started + interval '10 seconds')::text, 'true');
  perform pg_temp.chk('HINT', 'the hint names no call', (v::text like '%b9hint%' or v::text like '%+234%')::text, 'false');

  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, started_at)
  values ('b9hint-early', '+2340000049442', 'kemi.b94943@test.local', now() - interval '1 second');
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'with two pending, next_check_at is the earliest',
    ((v->>'next_check_at')::timestamptz = v_started + interval '10 seconds')::text, 'true');

  perform pg_temp.as_('tao', 'select public.whatsapp_call_take(''b9hint-seth'', ''decline'')::text');
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'a call I declined gives no hint',
    ((v->>'next_check_at')::timestamptz = now() - interval '1 second' + interval '10 seconds')::text, 'true');
  update public.whatsapp_ringing set ended_at = now() where call_id = 'b9hint-early';
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'an ended call gives no hint', coalesce(v->>'next_check_at', 'null'), 'null');

  insert into public.whatsapp_ringing (call_id, wa_e164, owner_email, started_at) values
    ('b9hint-mine', '+2340000049443', 'tao.b94943@test.local', now() - interval '2 seconds'),
    ('b9hint-nobody', '+2340000049444', null, now() - interval '2 seconds'),
    ('b9hint-late', '+2340000049445', 'seth.b94943@test.local', now() - interval '11 seconds'),
    ('b9hint-old', '+2340000049446', 'seth.b94943@test.local', now() - interval '95 seconds');
  v := pg_temp.as_('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'mine at once, no owner at once, others after 10 s, expired never (rules kept)',
    (select string_agg(i->>'call_id', ',' order by i->>'call_id') from jsonb_array_elements(v->'items') i), 'b9hint-late,b9hint-mine,b9hint-nobody');
  perform pg_temp.chk('HINT', 'none of those is pending: no hint', coalesce(v->>'next_check_at', 'null'), 'null');
  perform pg_temp.chk('HINT', 'items keep their fields', (select string_agg(k, ',' order by k) from jsonb_object_keys((select i from jsonb_array_elements(v->'items') i where i->>'call_id' = 'b9hint-mine')) k),
    'call_id,mine,number,started_at');

  v := pg_temp.as_('kemi', 'select public.whatsapp_ringing_for_me()::text')::jsonb;
  perform pg_temp.chk('HINT', 'calls off: the old shape, no clock, no hint', v::text, '{"on": false, "items": []}');
  perform pg_temp.chk('HINT', 'no access: refused as before', left(pg_temp.as_('zed', 'select public.whatsapp_ringing_for_me()::text'), 10), 'ERR:42501:');
  perform pg_temp.chk('HINT', 'grants unchanged',
    has_function_privilege('anon', 'public.whatsapp_ringing_for_me()', 'execute')::text || ',' ||
    has_function_privilege('authenticated', 'public.whatsapp_ringing_for_me()', 'execute')::text, 'false,true');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
insert into realtime.messages (topic, extension, payload, event, private) values
  ('wa-ringing', 'broadcast', '{"call_id": "b9call-1", "kind": "ring"}', 'ring', true),
  ('board_session:00000000-0000-0000-0000-000000000000', 'broadcast', '{}', 'session_updated', true),
  ('wa-ringing', 'presence', '{}', 'presence', true);

do $t$
declare v_q text := 'select count(*)::text from realtime.messages where topic = ''wa-ringing''';
begin
  perform pg_temp.chk('POL', 'the policy is SELECT to authenticated only',
    (select cmd || '/' || roles::text from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = 'wa_ringing_calls_on_can_receive'),
    'SELECT/{authenticated}');
  perform pg_temp.chk('POL', 'RLS is on for realtime.messages', (select relrowsecurity::text from pg_class where oid = 'realtime.messages'::regclass), 'true');
  perform pg_temp.chk('POL', 'a calls-on person with access receives the broadcast (not presence)', pg_temp.as_('tao', v_q), '1');
  perform pg_temp.chk('POL', 'the owner without calls on does not', pg_temp.as_('seth', v_q), '0');
  perform pg_temp.chk('POL', 'a calls-off person does not', pg_temp.as_('kemi', v_q), '0');
  perform pg_temp.chk('POL', 'a person without Hosts and Creators access does not, even with calls on', pg_temp.as_('zed', v_q), '0');
  perform pg_temp.chk('POL', 'anon does not', pg_temp.as_(null, v_q), '0');
  perform pg_temp.chk('POL', 'the policy opens no other topic', pg_temp.as_('tao', 'select count(*)::text from realtime.messages where topic <> ''wa-ringing'''), '0');
  perform pg_temp.chk('POL', 'can_listen: tao yes, kemi no, zed no',
    pg_temp.as_('tao', 'select public.whatsapp_ringing_can_listen()::text') || ',' ||
    pg_temp.as_('kemi', 'select public.whatsapp_ringing_can_listen()::text') || ',' ||
    pg_temp.as_('zed', 'select public.whatsapp_ringing_can_listen()::text'), 'true,false,false');

  update public.ops_settings set value = value || '{"calls_live": false}' where key = 'whatsapp';
  perform pg_temp.chk('POL', 'while calls are not live nobody receives it', pg_temp.as_('tao', v_q), '0');
  update public.ops_settings set value = value || '{"calls_live": true}' where key = 'whatsapp';
  perform pg_temp.chk('POL', 'and it opens again when calls are live', pg_temp.as_('tao', v_q), '1');
end;
$t$;

-- ───────────────────────────── GRANT ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANT', 'clients cannot call the trigger function',
    (has_function_privilege('authenticated', 'public.whatsapp_ringing_broadcast()', 'execute')
     or has_function_privilege('anon', 'public.whatsapp_ringing_broadcast()', 'execute'))::text, 'false');
  perform pg_temp.chk('GRANT', 'anon cannot call can_listen; authenticated can',
    has_function_privilege('anon', 'public.whatsapp_ringing_can_listen()', 'execute')::text || ',' ||
    has_function_privilege('authenticated', 'public.whatsapp_ringing_can_listen()', 'execute')::text, 'false,true');
  perform pg_temp.chk('GRANT', 'both functions are SECURITY DEFINER with an empty search_path',
    (select string_agg(p.proname || ':' || p.prosecdef::text || ':' || array_to_string(p.proconfig, ';'), ',' order by p.proname)
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('whatsapp_ringing_broadcast', 'whatsapp_ringing_can_listen')),
    'whatsapp_ringing_broadcast:true:search_path="",whatsapp_ringing_can_listen:true:search_path=""');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 45 then raise exception 'ISSUE-4943 B9 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B9 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B9 PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the stand-in Realtime objects this suite created (nothing when Realtime is real).
do $s$
begin
  if (select stubbed_send from pg_temp.b9_stub) then
    drop function if exists realtime.send(jsonb, text, text, boolean);
  end if;
  if (select stubbed from pg_temp.b9_stub) then
    drop policy if exists "wa_ringing_calls_on_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
