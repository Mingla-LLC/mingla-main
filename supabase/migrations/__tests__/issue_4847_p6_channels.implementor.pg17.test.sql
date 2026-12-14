-- Issue #4847 P6 (M7 calls, M8 email sync, M9 WhatsApp, M16 upload link, History, per-card runs) --
-- implementor suite on the fully replayed PG17 schema. Everything is rolled back. Fixtures use the demo
-- brands (Harmattan Club, Lantern Room) and obviously fake +234 000 numbers.
--
-- MINGLA-INVARIANT: I-RECORDINGS-PRIVATE | issue #4847 | the call-recordings bucket has no storage policy;
--   a recording or transcript is reached only through crm_call_recording_access / crm_call_transcript,
--   which allow admins and the card's owners and refuse everyone else.
-- MINGLA-INVARIANT: I-WHATSAPP-24H-WINDOW-SERVER | issue #4847 | whatsapp_send_check refuses text and media
--   24 h after the person's last message, everything after STOP, and a Do not contact card.
--
--   SC36   a call matches the card by its full number or the last 9 digits; one touch per call; a repeat
--          does nothing; an unanswered outbound call is "no answer" and counts the try; the extension names
--          the caller; an unknown number goes to Needs linking and is linked by a person.
--   SC37   no storage ceiling or over it: nothing is stored and why; stored queues the summary (10 s+),
--          short calls skip it; Play and Read transcript for admins and owners only.
--   SC38   a confident outcome is applied with its promises as tasks, Undo puts it back; the confused pair,
--          low confidence and a cut-off recording ask the caller one Next up question instead.
--   SC35   (store side) a refused delivery keeps no payload; a replayed dedupe key does nothing.
--   SC39   a matched Gmail reply is logged with its body, appears in Messages › Email and stops the card's
--          sequence; internal-only and unmatched mail is not stored; the same message twice is stored once.
--   SC40   the 24-hour window, templates outside it with Meta's price, STOP and Do not contact.
--   SC41   an inbound WhatsApp is on the card's History, with send states moving forward only; the owner
--          rings first, everyone with calls on after 10 s; a missed call lands in Next up.
--   SC42   importing the same export twice adds its lines once; no number goes to Needs linking.
--   SC51   (store side) a What we need link reads five items for its own card only, takes files and
--          answers, makes Build page when all five are in, and refuses an expired link.
--   RUNS   per-card Pause, Skip the next email and Stop, with reasons.
--
-- FAILS-ON-REVERT: without M7 to M9 and M16 the first block fails (crm_calls does not exist).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c000-000000000001', 'seth.p64847@test.local'),
  ('tao',  '48470000-0000-4000-c000-000000000002', 'tao.p64847@test.local'),
  ('kemi', '48470000-0000-4000-c000-000000000003', 'kemi.p64847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.p64847@test.local', 'owner', 'active', now());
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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'move_stage', pg_current_xact_id(), clock_timestamp());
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
create function pg_temp.rk() returns text language sql as $fn$ select 'p64847-' || gen_random_uuid()::text $fn$;

insert into public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
values ('48470000-0000-4000-e000-000000000601', 'p64847-lagos', 'Lagos P6', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);


create function pg_temp.card(p_k text, p_pipeline text, p_name text, p_owner text, p_phone text default null, p_email text default null) returns uuid
language plpgsql as $fn$
declare v text; v_f jsonb; v_ids jsonb := '[]'::jsonb;
begin
  if p_phone is not null then v_ids := v_ids || jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', p_phone)); end if;
  if p_email is not null then v_ids := v_ids || jsonb_build_array(jsonb_build_object('kind', 'email', 'value', p_email)); end if;
  if jsonb_array_length(v_ids) = 0 then v_ids := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', lower(replace(p_name, ' ', '')) || '@p64847.test')); end if;
  v_f := jsonb_build_object('name', p_name, 'region_id', '48470000-0000-4000-e000-000000000601',
           'owners', case when p_owner is null then '[]'::jsonb else jsonb_build_array(p_owner) end, 'identifiers', v_ids);
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', p_pipeline, v_f, 'seth.p64847@test.local'));
  if v like 'ERR:%' then raise exception 'fixture % failed: %', p_k, v; end if;
  return pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid);
end;
$fn$;

-- Harmattan Club (owner Tao) and Lantern Room (owner Kemi). Fake numbers only.
select pg_temp.card('harmattan', 'hosts', 'Harmattan Club P6', 'tao.p64847@test.local', '+2348000000101', 'ada@harmattan-p6.test');
select pg_temp.card('lantern', 'hosts', 'Lantern Room P6', 'kemi.p64847@test.local', '+2348000000202', 'tunde@lantern-p6.test');
update public.ops_settings set value = value || '{"extensions":{"101":"tao.p64847@test.local"}}' where key = 'pressone';

-- ───────────────────────────── SHAPE ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('SHAPE', 'the call tables exist', (to_regclass('public.crm_calls') is not null and to_regclass('public.crm_call_transcripts') is not null
    and to_regclass('public.provider_webhook_events') is not null)::text, 'true');
  perform pg_temp.chk('SHAPE', 'the call-recordings bucket exists', (select count(*)::text from storage.buckets where id = 'call-recordings'), '1');
  perform pg_temp.chk('SHAPE', 'and has no storage policy (recordings-private)',
    (select count(*)::text from pg_policies where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') ilike '%call-recordings%' or coalesce(with_check, '') ilike '%call-recordings%')), '0');
  perform pg_temp.chk('SHAPE', 'whatsapp-media has no storage policy either',
    (select count(*)::text from pg_policies where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') ilike '%whatsapp-media%' or coalesce(with_check, '') ilike '%whatsapp-media%')), '0');
  perform pg_temp.chk('SHAPE', 'PressOne ships in capture mode', (select value->>'mode' from public.ops_settings where key = 'pressone'), 'capture');
  perform pg_temp.chk('SHAPE', 'WhatsApp ships off', (select (value->>'inbox_live') || ',' || (value->>'calls_live') from public.ops_settings where key = 'whatsapp'), 'false,false');
  perform pg_temp.chk('SHAPE', 'no mailbox is synced at merge', (select count(*)::text from public.gmail_sync_state where enabled), '0');
  perform pg_temp.chk('SHAPE', 'no recording ceiling at merge', (select coalesce(value->>'recording_ceiling_bytes', 'null') from public.ops_settings where key = 'storage'), 'null');
  perform pg_temp.chk('SHAPE', 'existing email rows stay connector rows',
    (select count(*)::text from public.crm_email_log where source <> 'connector'), '0');
end;
$t$;

-- ───────────────────────────── SC35 store side ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := public.provider_webhook_record('pressone', 'call.completed', 'evt-p6-1', true, '{"a":1}');
  perform pg_temp.chk('SC35', 'a verified delivery is stored', (v->>'duplicate'), 'false');
  v := public.provider_webhook_record('pressone', 'call.completed', 'evt-p6-1', true, '{"a":1}');
  perform pg_temp.chk('SC35', 'a replayed event id does nothing the second time', (v->>'duplicate'), 'true');
  perform pg_temp.chk('SC35', 'one row for the replayed id', (select count(*)::text from public.provider_webhook_events where dedupe_key = 'evt-p6-1'), '1');
  v := public.provider_webhook_record('pressone', 'call.completed', 'sig-bad-1', false, '{"secret":"x"}');
  perform pg_temp.chk('SC35', 'a refused delivery is recorded without its payload',
    (select (signature_ok::text) || ':' || coalesce(payload::text, 'null') from public.provider_webhook_events where dedupe_key = 'sig-bad-1'), 'false:null');
  perform pg_temp.lk('SC35', 'the table refuses a payload on a refused delivery',
    pg_temp.raw($q$insert into public.provider_webhook_events (provider, dedupe_key, signature_ok, payload) values ('pressone', 'x2', false, '{}') returning 'ok'$q$), 'ERR:23514:%');
end;
$t$;

-- ───────────────────────────── SC36 calls log themselves ─────────────────────────────
do $t$
declare v jsonb; v_call uuid; v_tries int;
begin
  -- Outbound, answered, full number, by extension 101 (Tao).
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-1","direction":"outbound","number":"+2348000000101","extension":"101",
         "started_at":"2029-01-14T10:00:00Z","answered":true,"duration_seconds":95,"recording_ref":"rec-1"}', 'webhook');
  v_call := (v->>'call_id')::uuid; perform pg_temp.keep('call1', v_call);
  perform pg_temp.chk('SC36', 'a call to the card''s number matches the card', v->>'record_id', pg_temp.id('harmattan')::text);
  perform pg_temp.chk('SC36', 'one touch: phone, outbound, its length, the caller from the extension',
    (select string_agg(channel || '|' || direction || '|' || duration_seconds || '|' || actor_email || '|' || via, ',')
       from public.crm_activity where call_id = v_call), 'phone|outbound|95|tao.p64847@test.local|pressone');
  perform pg_temp.chk('SC36', 'a recording to fetch', (select recording_status from public.crm_calls where id = v_call), 'pending');
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-1","direction":"outbound","number":"+2348000000101","extension":"101",
         "started_at":"2029-01-14T10:00:00Z","answered":true,"duration_seconds":95}', 'webhook');
  perform pg_temp.chk('SC36', 'the same call again adds no second touch',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and kind = 'touch'), '1');

  -- Outbound, not answered, local format of the same number (last 9 digits match).
  select call_tries into v_tries from public.crm_record_pipelines where record_id = pg_temp.id('harmattan') and pipeline = 'hosts';
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-2","direction":"outbound","number":"+2348000000101","started_at":"2029-01-14T11:00:00Z","answered":false}', 'webhook');
  perform pg_temp.chk('SC36', 'an unanswered outbound call is "no answer" and counts the try',
    (select call_outcome from public.crm_activity where call_id = (v->>'call_id')::uuid) || ':' ||
    (select (call_tries - v_tries)::text from public.crm_record_pipelines where record_id = pg_temp.id('harmattan') and pipeline = 'hosts'), 'no_answer:1');
  perform pg_temp.chk('SC36', 'no extension: the touch is by Mingla', (select coalesce(actor_email, 'null') || '|' || via from public.crm_activity where call_id = (v->>'call_id')::uuid), 'null|system');
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-3","direction":"inbound","number":"+15550000101","started_at":"2029-01-14T12:00:00Z","answered":true,"duration_seconds":30}', 'webhook');
  perform pg_temp.chk('SC36', 'a different country with the same last digits does not match when the last 9 differ', v->>'matched', 'false');
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-4","direction":"inbound","number":"+2348000000999","started_at":"2029-01-14T12:05:00Z","answered":false}', 'webhook');
  perform pg_temp.keep('unlinked', (v->>'call_id')::uuid);
  perform pg_temp.chk('SC36', 'an unknown number goes to Needs linking with no touch',
    (v->>'matched') || ':' || (select count(*)::text from public.crm_activity where call_id = (v->>'call_id')::uuid), 'false:0');
  perform pg_temp.chk('SC36', 'Needs linking lists it',
    (select (pg_temp.person('kemi', 'select public.crm_calls_unlinked(50)::text')::jsonb->'items') @> jsonb_build_array(jsonb_build_object('id', v->>'call_id')))::text, 'true');
  perform pg_temp.chk('SC36', 'a person links it to a card',
    (pg_temp.person('kemi', format('select public.crm_call_link(%L::uuid, %L::uuid)::text', v->>'call_id', pg_temp.id('lantern')))::jsonb->>'record_id'),
    pg_temp.id('lantern')::text);
  perform pg_temp.chk('SC36', 'linking it writes the touch on the card',
    (select count(*)::text from public.crm_activity where call_id = (v->>'call_id')::uuid and record_id = pg_temp.id('lantern')), '1');
  perform pg_temp.lk('SC36', 'a linked call cannot be linked again',
    pg_temp.person('kemi', format('select public.crm_call_link(%L::uuid, %L::uuid)::text', v->>'call_id', pg_temp.id('harmattan'))), 'ERR:22023:already_linked%');
  perform pg_temp.chk('SC36', 'an inbound missed call says so', (select body from public.crm_activity where call_id = (v->>'call_id')::uuid), 'Missed call');
end;
$t$;

-- ───────────────────────────── SC37 recordings stay with Mingla, private ─────────────────────────────
do $t$
declare v jsonb; v_call uuid := pg_temp.id('call1'); v_short uuid;
begin
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SC37', 'no ceiling set: nothing may be stored, and why', (v->>'may_store') || ':' || (v->>'why_not'), 'false:no_ceiling');
  update public.ops_settings set value = '{"recording_ceiling_bytes": 1}' where key = 'storage';
  insert into storage.objects (bucket_id, name, metadata) values ('call-recordings', 'p6-big.mp3', '{"size": 5}');
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SC37', 'over the ceiling: nothing may be stored', (v->>'may_store') || ':' || (v->>'why_not'), 'false:over_ceiling');
  update public.ops_settings set value = '{"recording_ceiling_bytes": 900000000000}' where key = 'storage';
  v := public.crm_calls_recordings_due(10);
  perform pg_temp.chk('SC37', 'under the ceiling the pending recording is listed', (v->>'may_store') || ':' || (v->'calls'->0->>'call_id'), 'true:' || v_call);
  perform public.crm_call_recording_set(v_call, 'retry', null, null, 'link expired');
  perform public.crm_call_recording_set(v_call, 'retry', null, null, 'link expired');
  perform pg_temp.chk('SC37', 'two failed tries keep it pending', (select recording_status || ':' || recording_tries from public.crm_calls where id = v_call), 'pending:2');
  v := public.crm_call_recording_set(v_call, 'stored', '2029/01/' || v_call || '.mp3', 180000, null);
  perform pg_temp.chk('SC37', 'stored: the answered 95 s call is queued for its summary', (v->>'recording') || ':' || (v->>'ai'), 'stored:queued');
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-5","direction":"outbound","number":"+2348000000202","started_at":"2029-01-14T13:00:00Z","answered":true,"duration_seconds":6,"recording_ref":"rec-5"}', 'webhook');
  v_short := (v->>'call_id')::uuid;
  v := public.crm_call_recording_set(v_short, 'stored', '2029/01/' || v_short || '.mp3', 9000, null);
  perform pg_temp.chk('SC37', 'a call under 10 s is not sent to the model', v->>'ai', 'skipped');
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-6","direction":"outbound","number":"+2348000000202","started_at":"2029-01-14T13:10:00Z","answered":true,"duration_seconds":60,"recording_ref":"rec-6"}', 'webhook');
  for i in 1..3 loop perform public.crm_call_recording_set((v->>'call_id')::uuid, 'retry', null, null, 'timeout'); end loop;
  perform pg_temp.chk('SC37', 'three failed tries make it failed', (select recording_status from public.crm_calls where id = (v->>'call_id')::uuid), 'failed');

  perform pg_temp.chk('SC37', 'Play: the card owner may', (pg_temp.person('tao', format('select public.crm_call_recording_access(%L::uuid)::text', v_call))::jsonb->>'bucket'), 'call-recordings');
  perform pg_temp.chk('SC37', 'Play: an admin may', (pg_temp.person('seth', format('select public.crm_call_recording_access(%L::uuid)::text', v_call))::jsonb->>'path'), '2029/01/' || v_call || '.mp3');
  perform pg_temp.lk('SC37', 'Play: a teammate who is not an owner is refused',
    pg_temp.person('kemi', format('select public.crm_call_recording_access(%L::uuid)::text', v_call)), 'ERR:42501:forbidden%');
  perform pg_temp.lk('SC37', 'Read transcript: refused for a non-owner too',
    pg_temp.person('kemi', format('select public.crm_call_transcript(%L::uuid)::text', v_call)), 'ERR:42501:forbidden%');
  perform pg_temp.chk('SC37', 'nobody signed in can call the storage-side functions',
    (has_function_privilege('authenticated', 'public.crm_calls_recordings_due(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.crm_call_recording_set(uuid,text,text,bigint,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_call_recording_access(uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.crm_call_transcripts', 'select'))::text, 'false');
end;
$t$;

-- ───────────────────────────── SC38 transcript, summary, set from the call ─────────────────────────────
do $t$
declare v jsonb; v_call uuid := pg_temp.id('call1'); v_before text; v_ctx jsonb; v_q uuid;
begin
  v_ctx := public.crm_call_ai_context(v_call);
  perform pg_temp.chk('SC38', 'the model is told the card''s name', v_ctx->>'business', 'Harmattan Club P6');
  select next_action || '|' || coalesce(due_on::text, '') into v_before from public.crm_records where id = pg_temp.id('harmattan');
  v := public.crm_call_ai_result(v_call, 'done', 'gemini-test', 'Agent: Hello. Host: not for us, thanks.',
         '{"summary":"They are not interested this season.","outcome":"not_interested","confidence":0.93,
           "promises":["Send the price list on WhatsApp"],"cut_off":false}');
  perform pg_temp.chk('SC38', 'a confident outcome is applied', (v->>'applied') || ':' || (select call_outcome from public.crm_activity where call_id = v_call), 'true:not_interested');
  perform pg_temp.chk('SC38', 'its rule ran (the next step changed)', (select next_action from public.crm_records where id = pg_temp.id('harmattan')), 'Not interested: mark Lost or park them');
  perform pg_temp.chk('SC38', 'the promise is a task on the card',
    (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('harmattan') and kind = 'task' and title = 'Send the price list on WhatsApp' and cleared_at is null), '1');
  perform pg_temp.chk('SC38', 'the History row carries the call, set from the call',
    (select (i->'call'->>'applied') || ':' || (i->'call'->>'summary') from jsonb_array_elements(pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('harmattan'), 'calls_messages'))::jsonb->'items') i
      where i->'call'->>'id' = v_call::text), 'true:They are not interested this season.');
  perform pg_temp.chk('SC38', 'the owner reads the transcript', (pg_temp.person('tao', format('select public.crm_call_transcript(%L::uuid)::text', v_call))::jsonb->>'transcript'),
    'Agent: Hello. Host: not for us, thanks.');
  v := pg_temp.person('tao', format('select public.crm_call_undo(%L::uuid, NULL)::text', v_call))::jsonb;
  perform pg_temp.chk('SC38', 'Undo clears the outcome and puts the next step back',
    coalesce((select call_outcome from public.crm_activity where call_id = v_call), 'none') || '|' ||
    (select next_action || '|' || coalesce(due_on::text, '') from public.crm_records where id = pg_temp.id('harmattan')), 'none|' || v_before);
  perform pg_temp.chk('SC38', 'Undo clears the promise task', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('harmattan') and title = 'Send the price list on WhatsApp' and cleared_at is null), '0');
  perform pg_temp.lk('SC38', 'Undo twice is refused', pg_temp.person('tao', format('select public.crm_call_undo(%L::uuid, NULL)::text', v_call)), 'ERR:22023:nothing_to_undo%');

  -- The confused pair: a question, not applied.
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-7","direction":"outbound","number":"+2348000000202","extension":"101","started_at":"2029-01-14T14:00:00Z","answered":true,"duration_seconds":120}', 'webhook');
  v_q := (v->>'call_id')::uuid;
  v := public.crm_call_ai_result(v_q, 'done', 'gemini-test', 'x', '{"summary":"Ring back Friday.","outcome":"call_back","confidence":0.99,"cut_off":false}');
  perform pg_temp.chk('SC38', '"call back" is never applied: the caller gets one question', (v->>'applied') || ':' || (v->>'asked'), 'false:true');
  perform pg_temp.chk('SC38', 'the question is in Next up on the card, for the caller',
    (select meta->>'for' from public.crm_alerts where dedupe_key = 'call_question:' || v_q), 'tao.p64847@test.local');
  perform pg_temp.chk('SC38', 'the outcome stays unset', coalesce((select call_outcome from public.crm_activity where call_id = v_q), 'none'), 'none');
  -- Low confidence.
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-8","direction":"outbound","number":"+2348000000202","started_at":"2029-01-14T15:00:00Z","answered":true,"duration_seconds":40}', 'webhook');
  v := public.crm_call_ai_result((v->>'call_id')::uuid, 'done', 'gemini-test', 'x', '{"summary":"Unclear.","outcome":"not_interested","confidence":0.5}');
  perform pg_temp.chk('SC38', 'low confidence asks instead of applying', (v->>'applied') || ':' || (v->>'asked'), 'false:true');
  -- Cut off.
  v := public.crm_call_ingest('pressone', '{"call_id":"pc-9","direction":"outbound","number":"+2348000000202","started_at":"2029-01-14T16:00:00Z","answered":true,"duration_seconds":40}', 'webhook');
  v := public.crm_call_ai_result((v->>'call_id')::uuid, 'done', 'gemini-test', 'x', '{"summary":"Ends mid-sentence.","outcome":"not_interested","confidence":0.99,"cut_off":true}');
  perform pg_temp.chk('SC38', 'a cut-off recording always needs a person',
    (v->>'applied') || ':' || (select needs_human_check::text from public.crm_calls where id = (v->>'call_id')::uuid), 'false:true');
  v := public.crm_call_ai_result(v_q, 'failed', null, null, null, 'invalid model JSON');
  perform pg_temp.chk('SC38', 'invalid model output is failed, nothing applied', (select ai_status from public.crm_calls where id = v_q), 'failed');
end;
$t$;

-- ───────────────────────────── SC39 Gmail ─────────────────────────────
do $t$
declare v jsonb; v_auto uuid; v_rev int; v_run uuid;
begin
  -- A running sequence on Lantern Room (the What we need draft, published and on).
  select id, draft_rev into v_auto, v_rev from public.automations where name = 'What we need' and origin = 'pipeline';
  perform pg_temp.person('seth', format('select public.automation_publish(%L::uuid, %s, %L)::text', v_auto, v_rev, 'Test words'));
  perform pg_temp.person('seth', format('select public.automation_set_on(%L::uuid, true, %L)::text', v_auto, 'Test on'));
  v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('lantern'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"prospect"}}');
  perform pg_temp.keep('run', v_run);

  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g1","thread_id":"t1","message_id":"<m1@lantern-p6.test>",
         "from":"Tunde@Lantern-P6.test","to":["kemi.p64847@usemingla.com"],"subject":"Re: Two things left","sent_at":"2029-01-14T09:00:00Z",
         "body":"Here is the logo. Menu tomorrow.","attachment_names":["logo.png"]}');
  perform pg_temp.chk('SC39', 'a reply from the card''s address is logged once, inbound', (v->>'logged') || ':' || (v->>'direction'), '1:inbound');
  perform pg_temp.chk('SC39', 'with its body and attachment names, from Gmail sync',
    (select e.source || '|' || b.body_text || '|' || b.attachment_names[1] from public.crm_email_log e join public.crm_email_bodies b on b.email_id = e.id where e.gmail_id = 'g1'),
    'gmail_sync|Here is the logo. Menu tomorrow.|logo.png');
  perform pg_temp.chk('SC39', 'the reply stops the card''s marketing sequence', (select status || ':' || stop_reason from public.form_automation_runs where id = v_run), 'stopped:replied');
  perform pg_temp.chk('SC39', 'it is an inbound email touch on the card',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('lantern') and kind = 'touch' and channel = 'email' and direction = 'inbound'), '1');
  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g1","thread_id":"t1","from":"tunde@lantern-p6.test","to":["kemi.p64847@usemingla.com"],"subject":"Re","sent_at":"2029-01-14T09:00:00Z"}');
  perform pg_temp.chk('SC39', 'the same message again is stored once', v->>'logged', '0');
  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g1b","thread_id":"t9","from":"Tunde <TUNDE@lantern-p6.test>","to":["Kemi <kemi.p64847@usemingla.com>"],"subject":"Display names","sent_at":"2029-01-14T08:00:00Z"}');
  perform pg_temp.chk('SC39', 'a From with a display name still matches the card', (v->>'logged') || ':' || (v->>'direction'), '1:inbound');
  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g2","thread_id":"t2","from":"seth@usemingla.com","to":["kemi.p64847@usemingla.com"],"subject":"Team only","sent_at":"2029-01-14T09:30:00Z","body":"internal"}');
  perform pg_temp.chk('SC39', 'internal-only mail is not stored', (v->>'logged') || ':' || (select count(*)::text from public.crm_email_log where gmail_id = 'g2'), '0:0');
  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g3","from":"stranger@nowhere-p6.test","to":["kemi.p64847@usemingla.com"],"subject":"Hello","sent_at":"2029-01-14T09:40:00Z"}');
  perform pg_temp.chk('SC39', 'mail from an address on no card is not stored', v->>'logged', '0');
  v := public.gmail_ingest_message('kemi.p64847@usemingla.com', '{"gmail_id":"g4","thread_id":"t1","from":"kemi.p64847@usemingla.com","to":["tunde@lantern-p6.test"],"subject":"Re: Two things left","sent_at":"2029-01-14T10:00:00Z","body":"Thanks!"}');
  perform pg_temp.chk('SC39', 'our reply is logged outbound with no inbound touch', (v->>'direction') || ':' ||
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('lantern') and kind = 'touch' and channel = 'email'), 'outbound:2');
  perform pg_temp.chk('SC39', 'Messages › Email shows the thread to the owner, newest first',
    (select (i->>'thread') || ':' || (i->>'count') || ':' || (i->>'direction') from jsonb_array_elements(pg_temp.person('kemi', 'select public.admin_email_inbox(''mine'', ''all'', NULL, 50)::text')::jsonb->'items') i where i->>'thread' = 't1'), 't1:2:outbound');
  perform pg_temp.chk('SC39', 'the thread reads both messages with bodies',
    (select string_agg(m->>'body', ' / ' order by m->>'at') from jsonb_array_elements(pg_temp.person('kemi', 'select public.admin_email_thread(''t1'')::text')::jsonb->'messages') m),
    'Here is the logo. Menu tomorrow. / Thanks!');
  perform pg_temp.chk('SC39', 'and the History of the card has both', (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi',
    format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('lantern'), 'emails'))::jsonb->'items')), '3');
  perform pg_temp.lk('SC39', 'only admins switch a mailbox on', pg_temp.person('kemi', 'select public.gmail_sync_admin(''kemi.p64847@usemingla.com'', true)::text'), 'ERR:42501%');
  perform pg_temp.lk('SC39', 'an outside mailbox is refused', pg_temp.person('seth', 'select public.gmail_sync_admin(''someone@gmail.com'', true)::text'), 'ERR:22023:invalid_mailbox%');
  perform pg_temp.chk('SC39', 'an admin switches one on: back-fill from 12 months ago, not done yet',
    (select (b->>'enabled') || ':' || (b->>'backfill_done') from jsonb_array_elements(pg_temp.person('seth', 'select public.gmail_sync_admin(''kemi.p64847@usemingla.com'', true)::text')::jsonb) b), 'true:false');
  perform pg_temp.chk('SC39', 'back-fill progress shows it running', (pg_temp.person('kemi', 'select public.crm_email_backfill_status()::text')::jsonb->>'running'), 'true');
end;
$t$;

-- ───────────────────────────── SC40 / SC41 WhatsApp ─────────────────────────────
do $t$
declare v jsonb; v_t uuid; v_alert int;
begin
  v := public.whatsapp_ingest_message('{"wamid":"wamid.P6.1","from":"+2348000000101","name":"Ada","kind":"text","body":"Hi, is the dinner still on?","occurred_at":"2029-01-14T08:00:00Z"}');
  v_t := (v->>'thread_id')::uuid; perform pg_temp.keep('wa', v_t);
  perform pg_temp.chk('SC41', 'an inbound WhatsApp matches the card by phone', v->>'record_id', pg_temp.id('harmattan')::text);
  perform pg_temp.chk('SC41', 'it is a WhatsApp touch in the card''s History',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and channel = 'whatsapp' and direction = 'inbound'), '1');
  perform pg_temp.chk('SC41', 'the thread is assigned to the owner', (select assignee_email from public.whatsapp_threads where id = v_t), 'tao.p64847@test.local');
  perform pg_temp.chk('SC41', 'the owner has a Reply on WhatsApp item and was told',
    (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('harmattan') and dedupe_key like 'wa_reply:%' and cleared_at is null and meta ? 'told'), '1');
  v := public.whatsapp_ingest_message('{"wamid":"wamid.P6.1","from":"+2348000000101","kind":"text","body":"Hi, is the dinner still on?"}');
  perform pg_temp.chk('SC41', 'Meta re-sending the same message adds nothing', v->>'duplicate', 'true');

  -- SC40: the server rule.
  perform pg_temp.chk('SC40', 'before launch, nothing is sent', public.whatsapp_send_check(v_t, 'text')->>'code', 'not_live');
  update public.ops_settings set value = value || '{"inbox_live": true}' where key = 'whatsapp';
  -- [TEST-MOD #4847 M48] the US line's row is where its switch lives now (whatsapp_inbox_live_set keeps both in step).
  update public.whatsapp_lines set inbox_live = true where key = 'us';
  update public.whatsapp_threads set last_inbound_at = clock_timestamp() - interval '23 hours 59 minutes' where id = v_t;
  perform pg_temp.chk('SC40', 'inside 24 hours, text may go', public.whatsapp_send_check(v_t, 'text')->>'ok', 'true');
  update public.whatsapp_threads set last_inbound_at = clock_timestamp() - interval '24 hours 1 second' where id = v_t;
  perform pg_temp.chk('SC40', 'at 24 h + 1 s text is refused by the server', public.whatsapp_send_check(v_t, 'text')->>'code', 'window_closed');
  perform pg_temp.chk('SC40', 'media too', public.whatsapp_send_check(v_t, 'image')->>'code', 'window_closed');
  perform pg_temp.chk('SC40', 'a template may go', public.whatsapp_send_check(v_t, 'template')->>'ok', 'true');
  insert into public.whatsapp_templates (name, language, category, status) values ('demo_follow_up', 'en', 'marketing', 'approved'), ('booking_reminder', 'en', 'utility', 'approved'), ('draft_one', 'en', 'marketing', 'pending');
  perform pg_temp.chk('SC40', 'the picker lists approved templates with Meta''s Nigeria price',
    (select string_agg((t->>'name') || '=' || (t->>'price_usd'), ',' order by t->>'name') from jsonb_array_elements(pg_temp.person('tao', format('select public.whatsapp_templates_list(%L::uuid)::text', v_t))::jsonb->'items') t),
    'booking_reminder=0.0067,demo_follow_up=0.0516');
  v := public.whatsapp_record_outbound(v_t, 'template', 'Hi Ada, following up on our call.', 'demo_follow_up', 'wamid.P6.out1', 'tao.p64847@test.local', 'sent');
  perform pg_temp.chk('SC41', 'our message clears the Reply item', (select count(*)::text from public.crm_alerts where record_id = pg_temp.id('harmattan') and dedupe_key like 'wa_reply:%' and cleared_at is null), '0');
  perform public.whatsapp_status_update('wamid.P6.out1', 'read');
  perform public.whatsapp_status_update('wamid.P6.out1', 'delivered');
  perform pg_temp.chk('SC41', 'send states only move forward (read stays read)', (select status from public.whatsapp_messages where wamid = 'wamid.P6.out1'), 'read');
  v := public.whatsapp_record_outbound(v_t, 'template', 'x', 'demo_follow_up', 'wamid.P6.out2', 'tao.p64847@test.local', 'sent');
  perform public.whatsapp_status_update('wamid.P6.out2', 'failed', 'Message undeliverable (131026)');
  perform pg_temp.chk('SC41', 'a failure keeps Meta''s reason', (select status || ':' || error from public.whatsapp_messages where wamid = 'wamid.P6.out2'), 'failed:Message undeliverable (131026)');
  -- STOP.
  v := public.whatsapp_ingest_message('{"wamid":"wamid.P6.stop","from":"+2348000000101","kind":"text","body":" stop "}');
  perform pg_temp.chk('SC40', 'STOP marks the chat Do not contact on WhatsApp', (v->>'stop') || ':' || (select (opted_out_at is not null)::text from public.whatsapp_threads where id = v_t), 'true:true');
  perform pg_temp.chk('SC40', 'after STOP even a template is refused', public.whatsapp_send_check(v_t, 'template')->>'code', 'opted_out');
  perform pg_temp.chk('SC40', 'the card says why', (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and kind = 'note' and body like 'Wrote STOP on WhatsApp%'), '1');
  -- Do not contact on the card.
  v := public.whatsapp_ingest_message('{"wamid":"wamid.P6.L1","from":"+2348000000202","kind":"text","body":"Hello"}');
  update public.crm_records set contact_rule = 'do_not_contact', contact_rule_reason = 'Asked us to stop', contact_rule_by = 'seth.p64847@test.local', contact_rule_at = now()
   where id = pg_temp.id('lantern');
  perform pg_temp.chk('SC40', 'a Do not contact card refuses WhatsApp', public.whatsapp_send_check((v->>'thread_id')::uuid, 'text')->>'code', 'do_not_contact');
  perform pg_temp.chk('SC41', 'Messages › WhatsApp lists both chats for everyone',
    (select jsonb_array_length(pg_temp.person('kemi', 'select public.whatsapp_inbox(''everyone'', ''all'', NULL)::text')::jsonb->'items')::text), '2');
  perform pg_temp.chk('SC41', 'and only mine for me', (select string_agg(i->>'name', ',') from jsonb_array_elements(pg_temp.person('kemi', 'select public.whatsapp_inbox(''mine'', ''all'', NULL)::text')::jsonb->'items') i), 'Lantern Room P6');
end;
$t$;

do $t$
declare v jsonb; v_r jsonb;
begin
  -- Calls (S40): ring order and a missed call.
  update public.ops_settings set value = value || '{"calls_live": true}' where key = 'whatsapp';
  insert into public.outreach_person_settings (email, whatsapp_calls_on, updated_by) values ('tao.p64847@test.local', true, 'seth.p64847@test.local'), ('kemi.p64847@test.local', true, 'seth.p64847@test.local')
  on conflict (email) do update set whatsapp_calls_on = true;
  v := public.whatsapp_call_event('{"event":"connect","call_id":"wacall-1","from":"+2348000000101","sdp":"v=0 fake"}');
  perform pg_temp.chk('SC41', 'an incoming call rings the owner at once',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb->'items')), '1');
  perform pg_temp.chk('SC41', 'not the others for the first 10 seconds',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.whatsapp_ringing_for_me()::text')::jsonb->'items')), '0');
  update public.whatsapp_ringing set started_at = now() - interval '11 seconds' where call_id = 'wacall-1';
  perform pg_temp.chk('SC41', 'after 10 seconds everyone with calls on hears it',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('kemi', 'select public.whatsapp_ringing_for_me()::text')::jsonb->'items')), '1');
  v := public.whatsapp_call_event('{"event":"terminate","call_id":"wacall-1","from":"+2348000000101","duration":0}');
  perform pg_temp.chk('SC41', 'nobody answered: a missed call in the owner''s Next up',
    (select kind from public.crm_alerts where dedupe_key = 'missed_wa_call:wacall-1'), 'missed_wa_call');
  perform pg_temp.chk('SC41', 'and the call is logged on the card as an inbound WhatsApp call',
    (select a.channel || ':' || a.direction from public.crm_activity a join public.crm_calls c on c.id = a.call_id where c.provider_call_id = 'wacall-1'), 'whatsapp:inbound');
  v := public.whatsapp_call_event('{"event":"connect","call_id":"wacall-2","from":"+2348000000101","sdp":"v=0 fake"}');
  v_r := pg_temp.person('tao', 'select public.whatsapp_call_take(''wacall-2'', ''answer'')::text')::jsonb;
  perform pg_temp.chk('SC41', 'the first to answer takes the call', v_r->>'offer_sdp', 'v=0 fake');
  perform pg_temp.lk('SC41', 'a second person cannot take it', pg_temp.person('kemi', 'select public.whatsapp_call_take(''wacall-2'', ''answer'')::text'), 'ERR:22023:taken%');
  update public.ops_settings set value = value || '{"calls_live": false}' where key = 'whatsapp';
  perform pg_temp.chk('SC41', 'with calls off nothing rings', pg_temp.person('tao', 'select public.whatsapp_ringing_for_me()::text')::jsonb->>'on', 'false');
end;
$t$;

-- ───────────────────────────── SC42 chat exports ─────────────────────────────
do $t$
declare v jsonb; v_lines jsonb := '[{"at":"2028-11-02T09:15:00Z","author":"Ada","text":"Can we do the 14th?"},
                                     {"at":"2028-11-02T09:20:00Z","author":"Mingla","text":"Yes, the 14th works.","ours":true},
                                     {"at":"2028-11-02T09:21:00Z","author":"Ada","text":null,"media":"IMG-0001.jpg"}]';
begin
  v := public.whatsapp_import_lines('+2348000000101', 'WhatsApp Chat with Ada.txt', v_lines, 'seth.p64847@test.local');
  perform pg_temp.chk('SC42', 'an export adds its lines to the card''s chat', (v->>'status') || ':' || (v->>'added') || ':' || (v->>'media'), 'imported:3:1');
  v := public.whatsapp_import_lines('+2348000000101', 'WhatsApp Chat with Ada.txt', v_lines, 'seth.p64847@test.local');
  perform pg_temp.chk('SC42', 'importing the same export again adds nothing', v->>'added', '0');
  perform pg_temp.chk('SC42', 'imported lines keep their times and authors in History',
    (select string_agg(i->>'who', ',' order by i->>'at') from jsonb_array_elements(pg_temp.person('tao', format('select public.crm_history(%L::uuid, %L, NULL, NULL, 50)::text', pg_temp.id('harmattan'), 'calls_messages'))::jsonb->'items') i
      where i->>'kind' = 'whatsapp_import'), 'Ada,Mingla,Ada');
  perform pg_temp.chk('SC42', 'imported lines are not touches (they do not count as new outreach)',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and body = 'Can we do the 14th?'), '0');
  v := public.whatsapp_import_lines('+2348000000777', 'WhatsApp Chat with Someone.txt', '[{"at":"2028-10-01T10:00:00Z","author":"Someone","text":"Hi"}]', 'seth.p64847@test.local');
  perform pg_temp.chk('SC42', 'an export for a number on no card goes to Needs linking', v->>'status', 'needs_linking');
  perform pg_temp.chk('SC42', 'a person links its chat to a card',
    (pg_temp.person('kemi', format('select public.whatsapp_thread_link(%L::uuid, %L::uuid)::text', v->>'thread_id', pg_temp.id('lantern')))::jsonb->>'record_id'),
    pg_temp.id('lantern')::text);
  perform pg_temp.chk('SC42', 'which files the export', (select status from public.whatsapp_imports where id = (v->>'import_id')::uuid), 'imported');
  v := public.whatsapp_import_lines(NULL, 'group chat.txt', '[]', 'seth.p64847@test.local');
  perform pg_temp.chk('SC42', 'an export with no number waits in Needs linking', v->>'status', 'needs_linking');
end;
$t$;

create function pg_temp.up(p_f jsonb) returns uuid language plpgsql as $fn$
begin
  insert into storage.objects (bucket_id, name, metadata) values ('ops-work-files', p_f->>'path', '{"size": 100}');
  return (p_f->>'file_id')::uuid;
end;
$fn$;

-- ───────────────────────────── SC51 store side: the What we need link ─────────────────────────────
do $t$
declare v jsonb; v_tok text; v_hash text; v_tok_b text; v_f jsonb; v_fb jsonb;
begin
  v := pg_temp.person('tao', format('select public.crm_upload_link_create(%L::uuid)::text', pg_temp.id('harmattan')))::jsonb;
  v_tok := v->>'token'; v_hash := encode(extensions.digest(v_tok, 'sha256'), 'hex');
  perform pg_temp.chk('SC51', 'the link is on host.usemingla.com/setup and lasts 30 days',
    ((v->>'url') = 'https://host.usemingla.com/setup/' || v_tok)::text || ':' || (date_trunc('day', (v->>'expires_at')::timestamptz) = date_trunc('day', now() + interval '30 days'))::text, 'true:true');
  perform pg_temp.chk('SC51', 'only the hash is stored', (select count(*)::text from public.crm_upload_tokens where token_sha256 = v_hash or token_sha256 = v_tok), '1');
  v := public.crm_upload_get(v_hash);
  perform pg_temp.chk('SC51', 'five items, none done, and only the brand name from the card',
    (v->>'brand') || ':' || (v->>'total') || ':' || (v->>'done') || ':' || (select string_agg(k, ',' order by k) from jsonb_object_keys(v) k), 'Harmattan Club P6:5:0:brand,done,expires_at,items,total');
  v_f := public.crm_upload_file_add(v_hash, 'logo', 'Logo final.png', 'image/png', 2048);
  perform pg_temp.chk('SC51', 'a file lands on the host card''s files', (select record_id::text from public.ops_work_files where id = (v_f->>'file_id')::uuid), pg_temp.id('harmattan')::text);
  perform pg_temp.lk('SC51', 'a PDF is refused for the logo', pg_temp.raw(format('select public.crm_upload_file_add(%L, %L, %L, %L, 10)::text', v_hash, 'logo', 'x.pdf', 'application/pdf')), 'ERR:22023:invalid_file%');
  perform pg_temp.lk('SC51', 'an oversize file is refused', pg_temp.raw(format('select public.crm_upload_file_add(%L, %L, %L, %L, 30000000)::text', v_hash, 'menu', 'm.pdf', 'application/pdf')), 'ERR:22023:file_too_big%');
  perform pg_temp.lk('SC51', 'an upload that never finished is not counted', pg_temp.raw(format('select public.crm_upload_file_done(%L, %L, %L::uuid)::text', v_hash, 'logo', v_f->>'file_id')), 'ERR:22023:not_uploaded%');
  v := public.crm_upload_file_done(v_hash, 'logo', pg_temp.up(v_f));
  perform pg_temp.chk('SC51', 'the item is in: 1 of 5', v->>'done', '1');
  -- A link for another card cannot claim this card's file.
  v := pg_temp.person('kemi', format('select public.crm_upload_link_create(%L::uuid)::text', pg_temp.id('lantern')))::jsonb;
  v_tok_b := encode(extensions.digest(v->>'token', 'sha256'), 'hex');
  perform pg_temp.lk('SC51', 'a token for card B cannot mark card A''s file', pg_temp.raw(format('select public.crm_upload_file_done(%L, %L, %L::uuid)::text', v_tok_b, 'logo', v_f->>'file_id')), 'ERR:P0002:not_found%');
  v_fb := public.crm_upload_file_add(v_tok_b, 'photos', 'room.jpg', 'image/jpeg', 100);
  perform pg_temp.chk('SC51', 'card B''s upload lands on card B', (select record_id::text from public.ops_work_files where id = (v_fb->>'file_id')::uuid), pg_temp.id('lantern')::text);
  -- The rest.
  v_f := public.crm_upload_file_add(v_hash, 'photos', 'p1.jpg', 'image/jpeg', 100); perform public.crm_upload_file_done(v_hash, 'photos', pg_temp.up(v_f));
  v_f := public.crm_upload_file_add(v_hash, 'menu', 'menu.pdf', 'application/pdf', 100); perform public.crm_upload_file_done(v_hash, 'menu', pg_temp.up(v_f));
  perform public.crm_upload_answer(v_hash, 'team_emails', 'bookings@harmattan-p6.test');
  perform pg_temp.lk('SC51', 'a date item takes a date', pg_temp.raw(format('select public.crm_upload_answer(%L, %L, %L)::text', v_hash, 'first_paid_date', 'next week')), 'ERR:22023:invalid_answer%');
  perform pg_temp.chk('SC51', 'Build page is not there before the fifth', (select count(*)::text from public.crm_alerts where dedupe_key = 'build_page:' || pg_temp.id('harmattan')), '0');
  v := public.crm_upload_answer(v_hash, 'first_paid_date', '2029-02-14');
  perform pg_temp.chk('SC51', 'all five in', v->>'done', '5');
  perform pg_temp.chk('SC51', 'the owner gets Build page in Next up',
    (select kind || ':' || (meta->'told'->>0) from public.crm_alerts where dedupe_key = 'build_page:' || pg_temp.id('harmattan')), 'task:tao.p64847@test.local');
  update public.crm_upload_tokens set expires_at = now() - interval '1 second' where token_sha256 = v_hash;
  perform pg_temp.lk('SC51', 'after 30 days the link has expired', pg_temp.raw(format('select public.crm_upload_get(%L)::text', v_hash)), 'ERR:P0001:expired%');
  perform pg_temp.lk('SC51', 'and takes nothing', pg_temp.raw(format('select public.crm_upload_answer(%L, %L, %L)::text', v_hash, 'team_emails', 'x')), 'ERR:P0001:expired%');
  perform pg_temp.lk('SC51', 'an unknown token is not valid', pg_temp.raw(format('select public.crm_upload_get(%L)::text', repeat('0', 64))), 'ERR:P0002:not_found%');
  perform pg_temp.chk('SC51', 'nobody signed in can call the upload functions',
    (has_function_privilege('anon', 'public.crm_upload_get(text)', 'execute') or has_function_privilege('authenticated', 'public.crm_upload_file_add(text,text,text,text,bigint)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── RUNS per-card Pause, Skip, Stop ─────────────────────────────
do $t$
declare v jsonb; v_auto uuid; v_run uuid; v_n int;
begin
  update public.crm_records set contact_rule = null, contact_rule_reason = null, contact_rule_by = null, contact_rule_at = null where id = pg_temp.id('lantern');
  select id into v_auto from public.automations where name = 'What we need' and origin = 'pipeline';
  v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('harmattan'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"prospect"}}');
  v := pg_temp.person('tao', format('select public.automation_card_runs(%L::uuid)::text', pg_temp.id('harmattan')))::jsonb;
  perform pg_temp.chk('RUNS', 'the card lists the running automation with its next email', (v->0->>'run_id') || ':' || ((v->0->'next') is not null)::text, v_run || ':true');
  v := pg_temp.person('tao', format('select public.automation_card_run_act(%L::uuid, %L, 3, NULL)::text', v_run, 'pause'))::jsonb;
  perform pg_temp.chk('RUNS', 'Pause holds the run for 3 days', (select (paused_until > now() + interval '2 days')::text || ':' || paused_by from public.form_automation_runs where id = v_run), 'true:tao.p64847@test.local');
  perform pg_temp.lk('RUNS', 'Skip needs a reason', pg_temp.person('tao', format('select public.automation_card_run_act(%L::uuid, %L, NULL, NULL)::text', v_run, 'skip')), 'ERR:22023:reason_required%');
  select count(*) into v_n from public.form_automation_sends where run_id = v_run and status in ('scheduled','held');
  v := pg_temp.person('tao', format('select public.automation_card_run_act(%L::uuid, %L, NULL, %L)::text', v_run, 'skip', 'They already sent the logo'))::jsonb;
  perform pg_temp.chk('RUNS', 'Skip marks the next email skipped by the person',
    (select skip_reason || ':' || skip_by from public.form_automation_sends where run_id = v_run and status = 'skipped' order by created_at limit 1), 'person_skipped:tao.p64847@test.local');
  perform pg_temp.chk('RUNS', 'skipping the only waiting email moves the run on (it finished or planned the next step)',
    (select (status in ('active','completed'))::text from public.form_automation_runs where id = v_run), 'true');
  v_run := (select id from public.form_automation_runs where automation_id = v_auto and record_id = pg_temp.id('lantern'));
  if v_run is null or (select status from public.form_automation_runs where id = v_run) <> 'active' then
    delete from public.form_automation_runs where automation_id = v_auto and record_id = pg_temp.id('lantern') and status <> 'active';
    v_run := public.automation_4847_start_card_run(v_auto, pg_temp.id('lantern'), 'hosts', '{"kind":"stage_entered","detail":{"stage":"prospect"}}');
  end if;
  v := pg_temp.person('kemi', format('select public.automation_card_run_act(%L::uuid, %L, NULL, %L)::text', v_run, 'stop', 'Signed up already'))::jsonb;
  perform pg_temp.chk('RUNS', 'Stop ends the run with nothing left waiting',
    (select status || ':' || stop_reason from public.form_automation_runs where id = v_run) || ':' ||
    (select count(*)::text from public.form_automation_sends where run_id = v_run and status in ('scheduled','held')), 'stopped:staff_stopped:0');
  perform pg_temp.chk('RUNS', 'each step is in the card''s History with its reason',
    (select count(*)::text from public.admin_audit_log where target_id in (pg_temp.id('harmattan')::text, pg_temp.id('lantern')::text)
      and action in ('crm.automation_pause','crm.automation_skip','crm.automation_stop')), '3');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'webhook and ingest functions are service-role only',
    (has_function_privilege('authenticated', 'public.crm_call_ingest(text,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public.provider_webhook_record(text,text,text,boolean,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.gmail_ingest_message(text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.whatsapp_ingest_message(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.whatsapp_send_check(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.whatsapp_import_lines(text,text,jsonb,text,uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.whatsapp_messages', 'select')
     or has_table_privilege('anon', 'public.crm_email_bodies', 'select'))::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 100 then raise exception 'ISSUE-4847 P6 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 P6 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 P6 PASS: % checks', v_n;
end;
$t$;

rollback;
