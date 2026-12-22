-- Issue #4943 step B, slice B13, group 4 (door) -- private Realtime broadcasts on
-- event:<event_id>:roster (the event's roster readers) and event:<event_id>:door (the event's door
-- payment takers). Implementor suite on the fully replayed PG17 schema.
--
-- MINGLA-INVARIANT: I-EVENT-ROSTER-TOPIC-ROSTER-READERS-ONLY | issue #4943 | a private
--   'event:<id>:roster' topic is received only by someone who can read that event's
--   guest_roster_change_events; no client may write it.
-- MINGLA-INVARIANT: I-EVENT-DOOR-TOPIC-PAYMENT-TAKERS-ONLY | issue #4943 | a private
--   'event:<id>:door' topic is received only by someone who can read that event's door_pay_codes;
--   no client may write it.
-- MINGLA-INVARIANT: I-DOOR-BROADCAST-NEVER-SLOWS-A-SCAN | issue #4943 | a door broadcast never
--   fails a scan, an admit, a comp, an import or a door payment, waits more than 50 ms once per
--   transaction, or takes a lock the door write did not already hold (apart from
--   realtime.messages and feature_flags).
--
--   SHAPE the rows written match a byte copy of production's realtime.send.
--   TRIG  roster rows: one roster_changed per event per transaction (a 3-row statement, a second
--         statement, two events); door pay code updates: door_pay_code_changed per code, a moved
--         code tells both events, an insert tells nobody; payload keys exact (no name, email,
--         phone, amount or code); statement-level triggers with transition tables.
--   SCAN  a real biz_ticket_scan and a real manual admit: roster_changed to the event's roster
--         topic, and the Explorer flip to used is the orders group's ticket_changed to
--         user:<holder> (sent once; this group never writes a user: topic); each group's kill
--         switch leaves the other one sending.
--   DEDUP at most 500 per transaction, then quiet.
--   QUIET mingla.door_broadcast = 'off' and the flag explicitly false each send nothing (the flag
--         is read once per transaction).
--   SAFE  a failing realtime.messages insert does not abort the door write, and the transaction
--         never tries again.
--   CONF  SECURITY DEFINER, empty search_path, lock_timeout 50ms; clients cannot call the senders;
--         no row lock, no read of events, brands or door tables in any trigger function.
--   POL   for 14 people (owner, brand_admin, event_manager, finance_manager, brand scanner with
--         and without payments, event-only scanner with and without payments, venue staff,
--         pending, removed, another brand's owner, a buyer, anon) receiving each topic is EXACTLY
--         reading the table it announces (guest_roster_change_events, door_pay_codes), on a live
--         and a deleted event; malformed topics match nobody; NO client may write either topic;
--         the other policies are unchanged; the access RPC; the policy check's cost.
--   DOOR  real sessions (dblink), committed fixtures on a 'Lantern Room' brand:
--         D1 a QR scan by an event-only scanner and a manual admit by the owner run concurrently
--            with broadcasts on: both admit, no deadlock, both broadcast.
--         D2 another session holds ACCESS EXCLUSIVE on realtime.messages: a scan and a door pay
--            code payment commit in under 1 s, switched off, nothing broadcast.
--         D3 another session holds ACCESS EXCLUSIVE on feature_flags (the kill-switch read
--            raises): a scan commits in under 1 s, switched off, nothing broadcast.
--         D4 the relation locks a scan holds are the same with the door broadcast on and off,
--            apart from realtime.messages and feature_flags.
--         D5 bulk: 5,000 door tickets imported in one statement (5,000 roster rows, one statement
--            each), 5,000 roster rows in ONE statement, and a 500-ticket comp at the door each send
--            ONE roster message, and the imports are not measurably slower with broadcasts on
--            (timings in the log). (A 5,000-RSVP import in one transaction is not used: it runs
--            out of lock memory on a default PG17 with or without this group, from the per-row
--            exception blocks of the #0873 and #4828 RSVP triggers.)
--   FLAG  the realtime_broadcast_door kill switch exists, is on, and signed-in apps can read it.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite creates
-- a minimal stand-in and re-runs the B13 migrations (idempotent) so their policy steps install.
--
-- FAILS-ON-REVERT: without 20290315174943 the \ir below fails; with a trigger, a policy, the
-- dedupe, the cap, the transaction skip or a quiet GUC removed, TRIG, SCAN, POL, DEDUP, SAFE,
-- QUIET or DOOR go red; a row-level trigger instead of a statement trigger fails CONF; a policy
-- widened to brand rank > 0 or to every event scanner fails POL.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
\getenv b13d_pw PGPASSWORD

create temp table b13d_stub (stubbed boolean not null);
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
    insert into pg_temp.b13d_stub values (true);
  else
    insert into pg_temp.b13d_stub values (false);
  end if;
end
$s$;

\ir ../20290315104943_issue_4943_b13_notifications_broadcast.sql
\ir ../20290315154943_issue_4943_b13_chat_broadcast.sql
\ir ../20290315164943_issue_4943_b13_orders_broadcast.sql
\ir ../20290315174943_issue_4943_b13_door_broadcast.sql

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

-- ════════════════════════════ committed door fixtures (removed at the end) ════════════════════════════
drop schema if exists t_b13d cascade;
create schema t_b13d;
create table t_b13d.ids (k text primary key, id uuid not null);
insert into t_b13d.ids values
  ('owner',  '49430000-0000-4000-b13d-000000000101'),
  ('escan',  '49430000-0000-4000-b13d-000000000103'),
  ('holder', '49430000-0000-4000-b13d-000000000108'),
  ('brand',  '49430000-0000-4000-b13d-0000000001b1'),
  ('event',  '49430000-0000-4000-b13d-0000000001e1'),
  ('tier',   '49430000-0000-4000-b13d-0000000001f1'),
  ('code',   '49430000-0000-4000-b13d-0000000001c1'),
  ('code2',  '49430000-0000-4000-b13d-0000000001c2');
create function t_b13d.id(p_k text) returns uuid language sql stable as $f$ select id from t_b13d.ids where k = p_k $f$;
create function t_b13d.pepper() returns text language sql immutable as $f$ select 'issue-4943-b13d-door-pepper-0123456789abcdef' $f$;
create table t_b13d.qr (n int primary key, ticket_id uuid not null, qr text not null);

-- The rows a run that stopped half-way may have left.
create function t_b13d.cleanup() returns void language plpgsql as $f$
begin
  perform set_config('mingla.door_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
  perform set_config('session_replication_role', 'replica', true);
  delete from public.scan_events where event_id = t_b13d.id('event');
  delete from public.door_pay_codes where event_id = t_b13d.id('event');
  delete from public.tickets where event_id = t_b13d.id('event');
  delete from public.order_line_items where order_id in (select id from public.orders where event_id = t_b13d.id('event'));
  delete from public.orders where event_id = t_b13d.id('event');
  delete from public.event_rsvps where event_id = t_b13d.id('event');
  delete from public.guest_roster_change_events where event_id = t_b13d.id('event');
  delete from public.event_scanners where event_id = t_b13d.id('event');
  delete from public.ticket_types where event_id = t_b13d.id('event');
  delete from public.event_dates where event_id = t_b13d.id('event');
  delete from public.events where id = t_b13d.id('event');
  delete from public.brand_team_members where brand_id = t_b13d.id('brand');
  delete from public.brands where id = t_b13d.id('brand');
  delete from public.creator_accounts where id = t_b13d.id('owner');
  delete from auth.users where id in (t_b13d.id('owner'), t_b13d.id('escan'), t_b13d.id('holder'));
  delete from realtime.messages m where m.topic like '%49430000-0000-4000-b13d-%';
end $f$;
select t_b13d.cleanup();

do $fx$
declare v_issue jsonb;
begin
  perform set_config('mingla.door_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
  insert into auth.users(id, email, confirmed_at) values
    (t_b13d.id('owner'), 'owner.b13d@example.test', now()),
    (t_b13d.id('escan'), 'escan.b13d@example.test', now()),
    (t_b13d.id('holder'), 'holder.b13d@example.test', now());
  insert into public.creator_accounts(id, email) values (t_b13d.id('owner'), 'owner.b13d@example.test') on conflict (id) do nothing;
  insert into public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    values (t_b13d.id('brand'), t_b13d.id('owner'), 'Lantern Room b13d', 'lantern-room-b13d', 'stripe', 'GB', 'GBP', 'GBP');
  insert into public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, created_by, is_multi_date, is_recurring)
    values (t_b13d.id('event'), t_b13d.id('brand'), 'Lantern Room door night b13d', 'lantern-door-b13d', 'event', 'draft', 'draft', 'UTC',
            t_b13d.id('owner'), false, false);
  insert into public.event_dates(event_id, start_at, end_at, timezone, is_master)
    values (t_b13d.id('event'), now() - interval '1 hour', now() + interval '5 hours', 'UTC', true);
  insert into public.ticket_types(id, event_id, name, price_cents, is_free, quantity_total, min_purchase_qty, available_online, available_in_person, display_order)
    values (t_b13d.id('tier'), t_b13d.id('event'), 'Door entry', 0, true, 20000, 1, true, true, 0);
  perform set_config('mingla.publish_free_only', 'on', true);
  update public.events set status = 'scheduled', visibility = 'public', published_at = now() where id = t_b13d.id('event');
  perform set_config('mingla.publish_free_only', '', true);
  -- The door scanner the orders tester met: listed only in event_scanners, no brand rank.
  insert into public.event_scanners(event_id, user_id, permissions) values (t_b13d.id('event'), t_b13d.id('escan'), '{"scan":true}'::jsonb);
  -- Eight comps at the door, held by an Explorer account (the ticket on the guest's phone).
  v_issue := public.biz_comp_issue(t_b13d.id('owner'), t_b13d.id('event'), t_b13d.id('tier'), null,
    (select jsonb_agg(jsonb_build_object('index', g - 1, 'name', 'Door Guest ' || g)) from generate_series(1, 8) g),
    null, gen_random_uuid(), t_b13d.pepper());
  insert into t_b13d.qr (n, ticket_id, qr)
  select row_number() over (order by o.buyer_name), t.id, t.qr_code
    from public.tickets t join public.orders o on o.id = t.order_id
   where t.event_id = t_b13d.id('event');
  update public.tickets set holder_user_id = t_b13d.id('holder') where event_id = t_b13d.id('event');
  insert into public.door_pay_codes(id, brand_id, event_id, code, lines, currency, subtotal_cents, total_cents, provider, created_by) values
    (t_b13d.id('code'), t_b13d.id('brand'), t_b13d.id('event'), 'BTHDAAAA', '[{"ticketTypeId":"x","quantity":1}]', 'GBP', 1000, 1000, 'stripe', t_b13d.id('owner')),
    (t_b13d.id('code2'), t_b13d.id('brand'), t_b13d.id('event'), 'BTHDBBBB', '[{"ticketTypeId":"x","quantity":1}]', 'GBP', 1000, 1000, 'stripe', t_b13d.id('owner'));
end
$fx$;

-- 'ok:<value>' or 'err:<sqlstate>:<message>'.
create function t_b13d.try(p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  execute p_sql into v;
  return 'ok:' || coalesce(v, '<null>');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end $f$;
-- A QR scan as the door phone makes it (scan-ticket calls biz_ticket_scan with the caller's id).
create function t_b13d.scan(p_n int, p_actor uuid) returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v jsonb;
begin
  v := public.biz_ticket_scan(t_b13d.id('event'), (select qr from t_b13d.qr where n = p_n), p_actor, t_b13d.pepper());
  return jsonb_build_object('result', v->>'result', 'door', coalesce(current_setting('mingla.door_broadcast', true), ''),
    'ms', round(extract(epoch from clock_timestamp() - v_t0) * 1000))::text;
end $f$;
-- A manual admit from the door guest search (guest-list calls biz_ticket_admit_by_id).
create function t_b13d.admit(p_n int, p_actor uuid) returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v jsonb;
begin
  v := public.biz_ticket_admit_by_id(p_actor, t_b13d.id('event'), (select ticket_id from t_b13d.qr where n = p_n), t_b13d.pepper());
  return jsonb_build_object('result', v->>'result', 'door', coalesce(current_setting('mingla.door_broadcast', true), ''),
    'ms', round(extract(epoch from clock_timestamp() - v_t0) * 1000))::text;
end $f$;
-- A door pay code turning paid-like (opened), as the guest's payment page does.
create function t_b13d.pay(p_k text) returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp();
begin
  update public.door_pay_codes set status = 'opened', opened_at = now(), updated_at = now() where id = t_b13d.id(p_k);
  return jsonb_build_object('status', (select status from public.door_pay_codes where id = t_b13d.id(p_k)),
    'door', coalesce(current_setting('mingla.door_broadcast', true), ''),
    'ms', round(extract(epoch from clock_timestamp() - v_t0) * 1000))::text;
end $f$;
-- This backend's relation locks (table and mode; an index lock counts as its table's).
create function t_b13d.my_locks() returns text[] language sql as $f$
  select coalesce(array_agg(distinct t.relname || '/' || l.mode order by t.relname || '/' || l.mode), '{}')
    from pg_locks l
    join pg_class c on c.oid = l.relation
    left join pg_index i on i.indexrelid = c.oid
    join pg_class t on t.oid = coalesce(i.indrelid, c.oid)
   where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
     and t.relname not like 'pg\_%' $f$;
create function t_b13d.sent(p_like text, p_event text) returns bigint language sql as $f$
  select count(*) from realtime.messages m where m.topic like p_like and m.event = p_event $f$;
create function t_b13d.door_sent() returns bigint language sql as $f$
  select count(*) from realtime.messages m where m.topic like 'event:49430000-0000-4000-b13d-%' and m.event in ('roster_changed', 'door_pay_code_changed') $f$;

select format('host=127.0.0.1 port=%s dbname=%s user=%s%s', current_setting('port'), current_database(), current_user,
              case when coalesce(:'b13d_pw', '') <> '' then ' password=' || :'b13d_pw' else '' end) as b13d_conn \gset
select dblink_connect('b13da', :'b13d_conn');
select dblink_connect('b13db', :'b13d_conn');
select dblink_connect('b13dlk', :'b13d_conn');
-- A guard so a regression fails fast instead of hanging the job.
select dblink_exec(c, 'set lock_timeout = ''5s''') from unnest(array['b13da', 'b13db']) c;
select dblink_exec(c, 'set deadlock_timeout = ''100ms''') from unnest(array['b13da', 'b13db']) c;
create temp table b13d_door (step text primary key, a text, b text, extra text);

-- D1: a QR scan (event-only scanner) and a manual admit (owner) sent at the same time, each its own
-- transaction as the two door phones' requests are, broadcasts on. (Two door writes of one event
-- already queue on a shared row for the few ms the first one takes, with or without broadcasts.)
delete from realtime.messages where topic like '%49430000-0000-4000-b13d-%';
select dblink_send_query('b13da', format('select t_b13d.try(%L)', format('select t_b13d.scan(1, %L)', t_b13d.id('escan'))));
select dblink_send_query('b13db', format('select t_b13d.try(%L)', format('select t_b13d.admit(2, %L)', t_b13d.id('owner'))));
insert into b13d_door (step, a, b)
select 'D1', (select r from dblink_get_result('b13da') as t(r text)), (select r from dblink_get_result('b13db') as t(r text));
select * from dblink_get_result('b13da') as t(r text);
select * from dblink_get_result('b13db') as t(r text);
update b13d_door set extra =
  t_b13d.sent('event:' || t_b13d.id('event') || ':roster', 'roster_changed') || '/' ||
  t_b13d.sent('user:' || t_b13d.id('holder'), 'ticket_changed') || '/' ||
  (select string_agg(status, ',' order by n) from t_b13d.qr q join public.tickets t on t.id = q.ticket_id where q.n in (1, 2))
 where step = 'D1';

-- D2: realtime.messages locked by another session; a scan and a door pay code payment.
delete from realtime.messages where topic like '%49430000-0000-4000-b13d-%';
select dblink_send_query('b13dlk', 'begin; lock table realtime.messages in access exclusive mode; select pg_sleep(60)');
do $w$ begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.02);
  end loop;
end $w$;
insert into b13d_door (step, a, b, extra)
select 'D2',
  (select r from dblink('b13da', format('select t_b13d.try(%L)', format('select t_b13d.scan(3, %L)', t_b13d.id('owner')))) as t(r text)),
  (select r from dblink('b13db', format('select t_b13d.try(%L)', 'select t_b13d.pay(''code'')')) as t(r text)),
  exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted)::text;
select dblink_cancel_query('b13dlk');
select dblink_disconnect('b13dlk');
select dblink_connect('b13dlk', :'b13d_conn');
update b13d_door set extra = extra || '/' || (select count(*) from realtime.messages where topic like '%49430000-0000-4000-b13d-%') where step = 'D2';

-- D3: the kill-switch read raises (feature_flags locked by another session).
delete from realtime.messages where topic like '%49430000-0000-4000-b13d-%';
select dblink_send_query('b13dlk', 'begin; lock table public.feature_flags in access exclusive mode; select pg_sleep(60)');
do $w$ begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'public.feature_flags'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.02);
  end loop;
end $w$;
insert into b13d_door (step, a, b, extra)
select 'D3',
  (select r from dblink('b13da', format('select t_b13d.try(%L)', format('select t_b13d.scan(4, %L)', t_b13d.id('escan')))) as t(r text)),
  (select r from dblink('b13db', format('select t_b13d.try(%L)', 'select t_b13d.pay(''code2'')')) as t(r text)),
  exists (select 1 from pg_locks l where l.relation = 'public.feature_flags'::regclass and l.mode = 'AccessExclusiveLock' and l.granted)::text;
select dblink_cancel_query('b13dlk');
select dblink_disconnect('b13dlk');
select dblink_connect('b13dlk', :'b13d_conn');
update b13d_door set extra = extra || '/' || (select count(*) from realtime.messages where topic like '%49430000-0000-4000-b13d-%') where step = 'D3';

-- D4: relation-lock parity of a scan with the door broadcast on and off, each rolled back. A
-- warm-up first, then on/off and off/on. The other B13 groups are quiet in every run.
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.scan(5, t_b13d.id('owner')) as b13d_s_warm \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.scan(5, t_b13d.id('owner')) as b13d_s_on1 \gset
select array_to_string(t_b13d.my_locks(), ',') as b13d_l_on1, t_b13d.door_sent() as b13d_n_on1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.scan(5, t_b13d.id('owner')) as b13d_s_off1 \gset
select array_to_string(t_b13d.my_locks(), ',') as b13d_l_off1, t_b13d.door_sent() as b13d_n_off1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.scan(5, t_b13d.id('owner')) as b13d_s_off2 \gset
select array_to_string(t_b13d.my_locks(), ',') as b13d_l_off2, t_b13d.door_sent() as b13d_n_off2 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.scan(5, t_b13d.id('owner')) as b13d_s_on2 \gset
select array_to_string(t_b13d.my_locks(), ',') as b13d_l_on2, t_b13d.door_sent() as b13d_n_on2 \gset
rollback;
insert into b13d_door (step, a, b, extra) values
  ('D4on1', :'b13d_l_on1', :'b13d_s_on1', :'b13d_n_on1'),
  ('D4off1', :'b13d_l_off1', :'b13d_s_off1', :'b13d_n_off1'),
  ('D4off2', :'b13d_l_off2', :'b13d_s_off2', :'b13d_n_off2'),
  ('D4on2', :'b13d_l_on2', :'b13d_s_on2', :'b13d_n_on2');

-- D5: bulk. 5,000 door tickets imported in one statement, 5,000 roster rows in one statement, and a
-- comp at the door of 50 guests with 9 plus-ones each (500 tickets), with the door broadcast on
-- and off, each rolled back; on, off, off, on. The other B13 groups are quiet so only the door
-- group differs.
create function t_b13d.import5k() returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v_ms numeric; v_order uuid; v_line uuid;
  v_before bigint := (select coalesce(max(id), 0) from public.guest_roster_change_events);
begin
  -- 5,000 door tickets in one statement on one comp order (a guest import at the door): the
  -- #0873 ticket trigger writes 5,000 roster rows, one statement each.
  select t.order_id, t.order_line_item_id into v_order, v_line from public.tickets t where t.id = (select ticket_id from t_b13d.qr where n = 1);
  insert into public.tickets (order_id, ticket_type_id, event_id, qr_code, status, order_line_item_id)
  select v_order, t_b13d.id('tier'), t_b13d.id('event'), 'qr-b13d-import-' || g, 'valid', v_line from generate_series(1, 5000) g;
  v_ms := round(extract(epoch from clock_timestamp() - v_t0) * 1000);
  return v_ms || '/' || t_b13d.door_sent() || '/' || (select count(*) from public.guest_roster_change_events where event_id = t_b13d.id('event') and id > v_before);
end $f$;
-- The worst single statement for the trigger: 5,000 roster rows in ONE insert (one transition table).
create function t_b13d.rows5k() returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v_ms numeric;
begin
  insert into public.guest_roster_change_events (event_id, roster_key, fact_kind)
  select t_b13d.id('event'), null, 'admission' from generate_series(1, 5000);
  v_ms := round(extract(epoch from clock_timestamp() - v_t0) * 1000);
  return v_ms || '/' || t_b13d.door_sent() || '/5000';
end $f$;
create function t_b13d.comp500() returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v_ms numeric; v jsonb;
begin
  v := public.biz_comp_issue(t_b13d.id('owner'), t_b13d.id('event'), t_b13d.id('tier'), null,
    (select jsonb_agg(jsonb_build_object('index', g - 1, 'name', 'Comp Guest ' || g,
                                         'plusOnes', (select jsonb_agg('{}'::jsonb) from generate_series(1, 9))))
       from generate_series(1, 50) g),
    null, gen_random_uuid(), t_b13d.pepper());
  v_ms := round(extract(epoch from clock_timestamp() - v_t0) * 1000);
  return v_ms || '/' || t_b13d.door_sent() || '/' || (select count(*) from public.tickets where event_id = t_b13d.id('event') and created_at >= v_t0 - interval '1 second');
end $f$;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.import5k() as b13d_i_on1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.import5k() as b13d_i_off1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.import5k() as b13d_i_off2 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.import5k() as b13d_i_on2 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.comp500() as b13d_c_on \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.comp500() as b13d_c_off \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.rows5k() as b13d_r_on1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.rows5k() as b13d_r_off1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select set_config('mingla.door_broadcast', 'off', true);
select t_b13d.rows5k() as b13d_r_off2 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
select t_b13d.rows5k() as b13d_r_on2 \gset
rollback;
insert into b13d_door (step, a) values
  ('D5r_on1', :'b13d_r_on1'), ('D5r_off1', :'b13d_r_off1'), ('D5r_off2', :'b13d_r_off2'), ('D5r_on2', :'b13d_r_on2'),
  ('D5i_on1', :'b13d_i_on1'), ('D5i_off1', :'b13d_i_off1'), ('D5i_off2', :'b13d_i_off2'), ('D5i_on2', :'b13d_i_on2'),
  ('D5c_on', :'b13d_c_on'), ('D5c_off', :'b13d_c_off');

select dblink_disconnect(c) from unnest(array['b13da', 'b13db', 'b13dlk']) c;

-- The evidence, in the log: each step's results (timings in ms, the switch state, counts).
select step, left(a, 200) as a, left(b, 160) as b, extra from b13d_door order by step;

-- ════════════════════════════ main checks (one transaction, rolled back) ════════════════════════════
begin;

do $t$
declare v record; v_on text[]; v_off text[]; v_extra text; v_pair int; v_on_ms numeric; v_off_ms numeric; v_kind text;
begin
  -- D1
  select * into v from b13d_door where step = 'D1';
  perform pg_temp.chk('DOOR', 'D1 the event-only scanner''s QR scan admitted beside a concurrent manual admit', (v.a like 'ok:{%"result": "success"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D1 the owner''s manual admit admitted beside a concurrent scan', (v.b like 'ok:{%"result": "success"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D1 neither hit a deadlock or a lock timeout', (v.a || v.b not like '%40P01%' and v.a || v.b not like '%55P03%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D1 both broadcast: two roster messages (one per transaction), two ticket flips to the holder, both tickets used',
    v.extra, '2/2/used,used');
  -- D2
  select * into v from b13d_door where step = 'D2';
  perform pg_temp.chk('DOOR', 'D2 another session held ACCESS EXCLUSIVE on realtime.messages', split_part(v.extra, '/', 1), 'true');
  perform pg_temp.chk('DOOR', 'D2 the scan admitted, door broadcast switched off for its transaction',
    (v.a like 'ok:{%"door": "off"%' and v.a like '%"result": "success"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D2 the scan took under 1 s', ((substring(v.a from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('DOOR', 'D2 the door pay code payment committed, switched off', (v.b like 'ok:{%"door": "off"%' and v.b like '%"status": "opened"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D2 the payment took under 1 s', ((substring(v.b from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('DOOR', 'D2 nothing was broadcast', split_part(v.extra, '/', 2), '0');
  perform pg_temp.chk('DOOR', 'D2 the scan and the payment really landed',
    (select t.status from t_b13d.qr q join public.tickets t on t.id = q.ticket_id where q.n = 3) || '/' ||
    (select status from public.door_pay_codes where id = t_b13d.id('code')), 'used/opened');
  -- D3
  select * into v from b13d_door where step = 'D3';
  perform pg_temp.chk('DOOR', 'D3 another session held ACCESS EXCLUSIVE on feature_flags', split_part(v.extra, '/', 1), 'true');
  perform pg_temp.chk('DOOR', 'D3 the scan admitted although the kill-switch read raised', (v.a like 'ok:{%"door": "off"%' and v.a like '%"result": "success"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D3 the scan took under 1 s', ((substring(v.a from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('DOOR', 'D3 the payment committed although the kill-switch read raised', (v.b like 'ok:{%"door": "off"%' and v.b like '%"status": "opened"%')::text, 'true');
  perform pg_temp.chk('DOOR', 'D3 the payment took under 1 s', ((substring(v.b from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('DOOR', 'D3 nothing was broadcast', split_part(v.extra, '/', 2), '0');
  -- D4
  for v_pair in 1..2 loop
    select string_to_array(a, ',') into v_on from b13d_door where step = 'D4on' || v_pair;
    select string_to_array(a, ',') into v_off from b13d_door where step = 'D4off' || v_pair;
    perform pg_temp.chk('DOOR', 'D4.' || v_pair || ' the scan admitted in both modes',
      ((select b from b13d_door where step = 'D4on' || v_pair) like '%"result": "success"%' and (select b from b13d_door where step = 'D4off' || v_pair) like '%"result": "success"%')::text, 'true');
    perform pg_temp.chk('DOOR', 'D4.' || v_pair || ' on sent one roster message, off sent nothing',
      (select extra from b13d_door where step = 'D4on' || v_pair) || '/' || (select extra from b13d_door where step = 'D4off' || v_pair), '1/0');
    select coalesce(string_agg(x, ',' order by x), '') into v_extra
      from unnest(v_on) x where x <> all (v_off) and split_part(x, '/', 1) not like 'messages%' and split_part(x, '/', 1) not like 'feature\_flags%';
    perform pg_temp.chk('DOOR', 'D4.' || v_pair || ' the broadcast takes no relation lock the scan did not already hold (beyond realtime.messages, feature_flags)', v_extra, '');
    perform pg_temp.chk('DOOR', 'D4.' || v_pair || ' and it does take the realtime.messages lock (the comparison is real)',
      (exists (select 1 from unnest(v_on) x where x like 'messages/RowExclusiveLock') and not exists (select 1 from unnest(v_off) x where x = 'messages/RowExclusiveLock'))::text, 'true');
  end loop;
  -- D5
  for v_pair in 1..2 loop
    perform pg_temp.chk('DOOR', 'D5.' || v_pair || ' a 5,000-ticket import with broadcasts on: 5,000 roster rows, ONE roster message',
      split_part((select a from b13d_door where step = 'D5i_on' || v_pair), '/', 3) || '/' || split_part((select a from b13d_door where step = 'D5i_on' || v_pair), '/', 2), '5000/1');
    perform pg_temp.chk('DOOR', 'D5.' || v_pair || ' and with the door broadcast off: none',
      split_part((select a from b13d_door where step = 'D5i_off' || v_pair), '/', 2), '0');
    perform pg_temp.chk('DOOR', 'D5.' || v_pair || ' 5,000 roster rows in one statement: ONE roster message on, none off',
      split_part((select a from b13d_door where step = 'D5r_on' || v_pair), '/', 2) || '/' || split_part((select a from b13d_door where step = 'D5r_off' || v_pair), '/', 2), '1/0');
  end loop;
  foreach v_kind in array array['i', 'r'] loop
    select (split_part((select a from b13d_door where step = 'D5' || v_kind || '_on1'), '/', 1)::numeric + split_part((select a from b13d_door where step = 'D5' || v_kind || '_on2'), '/', 1)::numeric) / 2,
           (split_part((select a from b13d_door where step = 'D5' || v_kind || '_off1'), '/', 1)::numeric + split_part((select a from b13d_door where step = 'D5' || v_kind || '_off2'), '/', 1)::numeric) / 2
      into v_on_ms, v_off_ms;
    raise notice 'B13D D5 %: % ms with the door broadcast on, % ms off (mean of two each)',
      case v_kind when 'i' then '5,000-ticket import' else '5,000 roster rows in one statement' end, v_on_ms, v_off_ms;
    perform pg_temp.chk('DOOR', 'D5 ' || case v_kind when 'i' then 'the 5,000-ticket import' else 'the 5,000-row statement' end
      || ' with broadcasts on is within 25 % (+ 100 ms) of off', (v_on_ms <= v_off_ms * 1.25 + 100)::text, 'true');
  end loop;
  perform pg_temp.chk('DOOR', 'D5 a 500-ticket comp at the door: 500 tickets, ONE roster message on, none off',
    split_part((select a from b13d_door where step = 'D5c_on'), '/', 3) || '/' || split_part((select a from b13d_door where step = 'D5c_on'), '/', 2) || '/' ||
    split_part((select a from b13d_door where step = 'D5c_off'), '/', 2), '500/1/0');
  raise notice 'B13D D5 comp of 500 tickets: % ms on, % ms off',
    split_part((select a from b13d_door where step = 'D5c_on'), '/', 1), split_part((select a from b13d_door where step = 'D5c_off'), '/', 1);
end;
$t$;

-- Nothing the main checks read is left over on these test topics.
delete from realtime.messages m where m.topic like '%49430000-0000-4000-b13%';

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('owner',     '49430000-0000-4000-b13d-000000000001', 'owner.b13dp@test.local'),
  ('admin',     '49430000-0000-4000-b13d-000000000002', 'admin.b13dp@test.local'),
  ('manager',   '49430000-0000-4000-b13d-000000000003', 'manager.b13dp@test.local'),
  ('finance',   '49430000-0000-4000-b13d-000000000004', 'finance.b13dp@test.local'),
  ('bscan',     '49430000-0000-4000-b13d-000000000005', 'bscan.b13dp@test.local'),
  ('bscanpay',  '49430000-0000-4000-b13d-000000000006', 'bscanpay.b13dp@test.local'),
  ('escan',     '49430000-0000-4000-b13d-000000000007', 'escan.b13dp@test.local'),
  ('escanpay',  '49430000-0000-4000-b13d-000000000008', 'escanpay.b13dp@test.local'),
  ('venue',     '49430000-0000-4000-b13d-000000000009', 'venue.b13dp@test.local'),
  ('pending',   '49430000-0000-4000-b13d-00000000000a', 'pending.b13dp@test.local'),
  ('removed',   '49430000-0000-4000-b13d-00000000000b', 'removed.b13dp@test.local'),
  ('other',     '49430000-0000-4000-b13d-00000000000c', 'other.b13dp@test.local'),
  ('buyer',     '49430000-0000-4000-b13d-00000000000d', 'buyer.b13dp@test.local');

create function pg_temp.uid(p_who text) returns uuid language sql as $f$ select id from tx_people where who = p_who $f$;
create function pg_temp.ev(p text) returns uuid language sql as $f$
  select case p when 'e1' then '49430000-0000-4000-b13d-0000000000e1'::uuid when 'e2' then '49430000-0000-4000-b13d-0000000000e2'::uuid
                when 'e3' then '49430000-0000-4000-b13d-0000000000e3'::uuid end $f$;
create function pg_temp.roster(p text) returns text language sql as $f$ select 'event:' || pg_temp.ev(p)::text || ':roster' $f$;
create function pg_temp.door(p text) returns text language sql as $f$ select 'event:' || pg_temp.ev(p)::text || ':door' $f$;
create function pg_temp.sent() returns setof realtime.messages language sql as $f$
  select m.* from realtime.messages m
   where m.topic like 'event:49430000-0000-4000-b13d-%' and m.event in ('roster_changed', 'door_pay_code_changed')
   order by m.inserted_at, m.ctid $f$;
create function pg_temp.nsent() returns bigint language sql as $f$ select count(*) from pg_temp.sent() $f$;
create function pg_temp.log() returns text language sql as $f$
  select coalesce(string_agg(s.event || '@' || s.topic || coalesce('=' || (s.payload->>'op'), ''), ',' order by s.event, s.topic, s.payload->>'op'), '') from pg_temp.sent() s $f$;
create function pg_temp.keys(p jsonb) returns text language sql as $f$
  select string_agg(k, ',' order by k) from jsonb_object_keys(p) k $f$;
-- A new transaction as far as the broadcast is concerned: forget what was sent and every switch.
create function pg_temp.fresh() returns void language sql as $f$
  delete from realtime.messages m where m.topic like 'event:49430000-0000-4000-b13d-%' or m.topic like 'user:49430000-0000-4000-b13d-%';
  select set_config('mingla.door_broadcast_seen', '', true), set_config('mingla.door_broadcast_count', '', true),
         set_config('mingla.door_broadcast', '', true), set_config('mingla.door_broadcast_flag', '', true),
         set_config('mingla.orders_broadcast_seen', '', true), set_config('mingla.orders_broadcast_count', '', true),
         set_config('mingla.orders_broadcast', '', true), set_config('mingla.orders_broadcast_flag', '', true);
$f$;
create function pg_temp.want(variadic p text[]) returns text language sql as $f$
  select string_agg(x, ',' order by split_part(x, '@', 1), split_part(split_part(x, '@', 2), '=', 1), split_part(x, '=', 2)) from unnest(p) x $f$;
-- A guest roster row, as the #0873 triggers write it.
create function pg_temp.gr(p text, p_kind text default 'admission') returns bigint language sql as $f$
  insert into public.guest_roster_change_events (event_id, roster_key, fact_kind) values (pg_temp.ev(p), null, p_kind) returning id $f$;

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

-- Fixtures (quiet). Brand b1 (owner) with team: admin (brand_admin), manager (event_manager),
-- finance (finance_manager), bscan (scanner), bscanpay (scanner allowed to take payments),
-- venue (venue_staff), pending (event_manager, never accepted), removed (event_manager, removed).
-- Event-only scanners of e1: escan (scan only), escanpay (canAcceptPayments). Brand b2 (other).
-- e1, e2 (deleted later) on b1; e3 on b2.
select set_config('mingla.door_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
insert into auth.users (id, email) select id, email from tx_people;
insert into public.creator_accounts (id, email) select id, email from tx_people where who in ('owner', 'other') on conflict (id) do nothing;
insert into public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency) values
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('owner'), 'Lantern Room b13dp', 'lantern-b13dp-1', 'stripe', 'GB', 'GBP', 'GBP'),
  ('49430000-0000-4000-b13d-0000000000b2', pg_temp.uid('other'), 'Other Room b13dp', 'other-b13dp-2', 'stripe', 'GB', 'GBP', 'GBP');
insert into public.brand_team_members (brand_id, user_id, role, accepted_at, removed_at, permissions_override) values
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('admin'), 'brand_admin', now(), null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('manager'), 'event_manager', now(), null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('finance'), 'finance_manager', now(), null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('bscan'), 'scanner', now(), null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('bscanpay'), 'scanner', now(), null, '{"canAcceptPayments":"true"}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('venue'), 'venue_staff', now(), null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('pending'), 'event_manager', null, null, '{}'::jsonb),
  ('49430000-0000-4000-b13d-0000000000b1', pg_temp.uid('removed'), 'event_manager', now(), now(), '{}'::jsonb);
insert into public.events (id, brand_id, title, slug, status, currency) values
  (pg_temp.ev('e1'), '49430000-0000-4000-b13d-0000000000b1', 'E1 b13dp', 'e1-b13dp', 'ended', 'GBP'),
  (pg_temp.ev('e2'), '49430000-0000-4000-b13d-0000000000b1', 'E2 b13dp', 'e2-b13dp', 'ended', 'GBP'),
  (pg_temp.ev('e3'), '49430000-0000-4000-b13d-0000000000b2', 'E3 b13dp', 'e3-b13dp', 'ended', 'GBP');
insert into public.event_scanners (event_id, user_id, permissions) values
  (pg_temp.ev('e1'), pg_temp.uid('escan'), '{"scan":true}'::jsonb),
  (pg_temp.ev('e1'), pg_temp.uid('escanpay'), '{"scan":true,"canAcceptPayments":"true"}'::jsonb),
  (pg_temp.ev('e2'), pg_temp.uid('escanpay'), '{"scan":true,"canAcceptPayments":"true"}'::jsonb);
insert into public.door_pay_codes (id, brand_id, event_id, code, lines, currency, subtotal_cents, total_cents, provider, created_by) values
  ('49430000-0000-4000-b13d-0000000000c1', '49430000-0000-4000-b13d-0000000000b1', pg_temp.ev('e1'), 'BTHDPCCA', '[{"q":1}]', 'GBP', 1500, 1500, 'stripe', pg_temp.uid('owner')),
  ('49430000-0000-4000-b13d-0000000000c2', '49430000-0000-4000-b13d-0000000000b1', pg_temp.ev('e2'), 'BTHDPCCB', '[{"q":1}]', 'GBP', 1500, 1500, 'stripe', pg_temp.uid('owner')),
  ('49430000-0000-4000-b13d-0000000000c3', '49430000-0000-4000-b13d-0000000000b2', pg_temp.ev('e3'), 'BTHDPCCC', '[{"q":1}]', 'GBP', 1500, 1500, 'stripe', pg_temp.uid('other'));
select pg_temp.gr('e1', 'rsvp'), pg_temp.gr('e2', 'rsvp'), pg_temp.gr('e3', 'rsvp');
select set_config('mingla.door_broadcast', '', true), set_config('mingla.orders_broadcast', '', true);

-- ───────────────────────────── SHAPE ─────────────────────────────
do $t$
declare a realtime.messages; b realtime.messages;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform pg_temp.chk('SHAPE', 'this stack''s realtime.send is the pinned production one',
      md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))), 'f8a348d03258ab91cfe163840e9f3d2f');
  else
    perform pg_temp.chk('SHAPE', 'no realtime.send on this stack (bare CI): the byte copy stands in', 'n/a', 'n/a');
  end if;
  perform pg_temp.fresh();
  perform pg_temp.gr('e1');
  select * into a from pg_temp.sent() s where s.topic = pg_temp.roster('e1');
  perform pg_temp.chk('SHAPE', 'realtime.topic is set like realtime.send (the last topic sent)', current_setting('realtime.topic', true), pg_temp.roster('e1'));
  perform pg_temp.prod_send(a.payload - 'id', 'roster_changed', pg_temp.roster('e1'), true);
  select * into b from realtime.messages m where m.topic = pg_temp.roster('e1') and m.id <> a.id;
  perform pg_temp.chk('SHAPE', 'same topic, event, private, extension as realtime.send',
    concat_ws('|', a.topic, a.event, a.private, a.extension), concat_ws('|', b.topic, b.event, b.private, b.extension));
  perform pg_temp.chk('SHAPE', 'same payload keys (incl. id) and values apart from id',
    (a.payload - 'id')::text || '|' || pg_temp.keys(a.payload), (b.payload - 'id')::text || '|' || pg_temp.keys(b.payload));
  perform pg_temp.chk('SHAPE', 'payload id is the message row id, as realtime.send does',
    ((a.payload->>'id') = a.id::text and (b.payload->>'id') = b.id::text)::text, 'true');
end;
$t$;

-- ───────────────────────────── TRIG ─────────────────────────────
do $t$
declare v jsonb;
begin
  perform pg_temp.chk('TRIG', 'two statement-level triggers with transition tables',
    (select string_agg(t.tgname || ':' || (t.tgtype & 1)::text || ':' || (t.tgoldtable is not null)::text || (t.tgnewtable is not null)::text, ',' order by t.tgname)
       from pg_trigger t where t.tgname like 'door\_broadcast\_%' and not t.tgisinternal),
    'door_broadcast_pay_codes_upd:0:truetrue,door_broadcast_roster_ins:0:falsetrue');
  perform pg_temp.chk('TRIG', 'on the right tables',
    (select string_agg(c.relname || '/' || t.tgname, ',' order by c.relname) from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname like 'door\_broadcast\_%'),
    'door_pay_codes/door_broadcast_pay_codes_upd,guest_roster_change_events/door_broadcast_roster_ins');

  -- Roster.
  perform pg_temp.fresh();
  insert into public.guest_roster_change_events (event_id, roster_key, fact_kind)
  select pg_temp.ev('e1'), 'person:49430000-0000-4000-b13d-0000000000aa', 'admission' from generate_series(1, 3);
  perform pg_temp.chk('TRIG', 'three roster rows in one statement: ONE roster_changed to event:e1:roster', pg_temp.log(), 'roster_changed@' || pg_temp.roster('e1'));
  select payload into v from pg_temp.sent() s limit 1;
  perform pg_temp.chk('TRIG', 'roster payload keys are exactly change_id, event_id, id', pg_temp.keys(v), 'change_id,event_id,id');
  perform pg_temp.chk('TRIG', 'roster payload names the event and the transaction''s first change id',
    (v->>'event_id') || '/' || ((v->>'change_id')::bigint = (select min(id) from public.guest_roster_change_events where event_id = pg_temp.ev('e1') and roster_key like 'person:%aa'))::text,
    pg_temp.ev('e1')::text || '/true');
  perform pg_temp.chk('TRIG', 'no person id (roster_key) in the payload', (v::text like '%0000000000aa%')::text, 'false');
  perform pg_temp.gr('e1');
  perform pg_temp.chk('TRIG', 'a second roster statement for e1 in the same transaction sends nothing more', pg_temp.nsent()::text, '1');
  perform pg_temp.fresh();
  insert into public.guest_roster_change_events (event_id, roster_key, fact_kind) values
    (pg_temp.ev('e1'), null, 'ticket'), (pg_temp.ev('e3'), null, 'ticket'), (pg_temp.ev('e1'), null, 'order');
  perform pg_temp.chk('TRIG', 'one statement over two events: one roster_changed to each',
    pg_temp.log(), pg_temp.want('roster_changed@' || pg_temp.roster('e1'), 'roster_changed@' || pg_temp.roster('e3')));
  perform pg_temp.chk('TRIG', 'every row is a private broadcast', (select bool_and(private and extension = 'broadcast')::text from pg_temp.sent()), 'true');

  -- Door pay codes.
  perform pg_temp.fresh();
  update public.door_pay_codes set status = 'opened', opened_at = now() where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('TRIG', 'a door pay code update: door_pay_code_changed updated to event:e1:door', pg_temp.log(), 'door_pay_code_changed@' || pg_temp.door('e1') || '=updated');
  select payload into v from pg_temp.sent() s limit 1;
  perform pg_temp.chk('TRIG', 'door payload keys are exactly code_id, event_id, id, op', pg_temp.keys(v), 'code_id,event_id,id,op');
  perform pg_temp.chk('TRIG', 'door payload names the code row and its event', (v->>'code_id') || '/' || (v->>'event_id'),
    '49430000-0000-4000-b13d-0000000000c1/' || pg_temp.ev('e1')::text);
  perform pg_temp.chk('TRIG', 'no code, amount, currency or creator in the payload',
    (v::text ~ 'BTHDPCC|1500|GBP' or v::text like '%' || pg_temp.uid('owner')::text || '%')::text, 'false');
  update public.door_pay_codes set text_link_count = 1 where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('TRIG', 'a second update of the same code in the transaction sends nothing more', pg_temp.nsent()::text, '1');
  perform pg_temp.fresh();
  update public.door_pay_codes set text_link_count = text_link_count where id in ('49430000-0000-4000-b13d-0000000000c1', '49430000-0000-4000-b13d-0000000000c3');
  perform pg_temp.chk('TRIG', 'two codes of two events in one statement: one message each',
    pg_temp.log(), pg_temp.want('door_pay_code_changed@' || pg_temp.door('e1') || '=updated', 'door_pay_code_changed@' || pg_temp.door('e3') || '=updated'));
  perform pg_temp.fresh();
  update public.door_pay_codes set event_id = pg_temp.ev('e2') where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('TRIG', 'a code moved to e2: deleted to e1''s door, created to e2''s',
    pg_temp.log(), pg_temp.want('door_pay_code_changed@' || pg_temp.door('e1') || '=deleted', 'door_pay_code_changed@' || pg_temp.door('e2') || '=created'));
  update public.door_pay_codes set event_id = pg_temp.ev('e1') where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.fresh();
  insert into public.door_pay_codes (brand_id, event_id, code, lines, currency, subtotal_cents, total_cents, provider, created_by)
  values ('49430000-0000-4000-b13d-0000000000b1', pg_temp.ev('e1'), 'BTHDPCC9', '[{"q":1}]', 'GBP', 900, 900, 'stripe', pg_temp.uid('owner'));
  perform pg_temp.chk('TRIG', 'a new code tells nobody (the Host listens to updates only, as today)', pg_temp.nsent()::text, '0');
  update public.door_pay_codes set opened_at = now() where false;
  perform pg_temp.chk('TRIG', 'an UPDATE that touches no row sends nothing', pg_temp.nsent()::text, '0');
end;
$t$;

-- ───────────────────────────── SCAN (the Explorer flip to used is the orders group's) ─────────────────────────────
do $t$
declare v jsonb; v_ticket uuid; v_holder uuid := '49430000-0000-4000-b13d-0000000000dd';
begin
  -- A fresh committed-fixture ticket, scanned in this (rolled-back) transaction.
  select ticket_id into v_ticket from t_b13d.qr where n = 6;
  perform pg_temp.fresh();
  v := public.biz_ticket_scan(t_b13d.id('event'), (select qr from t_b13d.qr where n = 6), t_b13d.id('escan'), t_b13d.pepper());
  perform pg_temp.chk('SCAN', 'an event-only scanner''s QR scan admits', v->>'result', 'success');
  perform pg_temp.chk('SCAN', 'the scan sends ONE roster_changed to the event''s roster topic',
    t_b13d.sent('event:' || t_b13d.id('event') || ':roster', 'roster_changed')::text, '1');
  perform pg_temp.chk('SCAN', 'and the ticket on the guest''s phone flips: ONE ticket_changed (updated) to user:<holder>, from the orders group',
    (select count(*) || '/' || min(m.payload->>'op') || '/' || min(m.payload->>'ticket_id') from realtime.messages m
      where m.topic = 'user:' || t_b13d.id('holder') and m.event = 'ticket_changed'), '1/updated/' || v_ticket::text);
  perform pg_temp.chk('SCAN', 'the door group writes no user: topic and no ticket event',
    (select count(*) from realtime.messages m where m.event in ('roster_changed', 'door_pay_code_changed') and m.topic not like 'event:%')::text, '0');
  -- Each group's own switch: door off still flips the Explorer ticket; orders off still updates the door list.
  perform pg_temp.fresh();
  perform set_config('mingla.door_broadcast', 'off', true);
  v := public.biz_ticket_admit_by_id(t_b13d.id('owner'), t_b13d.id('event'), (select ticket_id from t_b13d.qr where n = 7), t_b13d.pepper());
  perform pg_temp.chk('SCAN', 'door switched off: the manual admit still admits and the Explorer ticket still flips (orders)',
    (v->>'result') || '/' || t_b13d.sent('user:' || t_b13d.id('holder'), 'ticket_changed') || '/' || t_b13d.sent('event:%:roster', 'roster_changed'), 'success/1/0');
  perform pg_temp.fresh();
  perform set_config('mingla.orders_broadcast', 'off', true);
  v := public.biz_ticket_scan(t_b13d.id('event'), (select qr from t_b13d.qr where n = 8), t_b13d.id('owner'), t_b13d.pepper());
  perform pg_temp.chk('SCAN', 'orders switched off: the scan still admits and the door list still hears it',
    (v->>'result') || '/' || t_b13d.sent('user:' || t_b13d.id('holder'), 'ticket_changed') || '/' || t_b13d.sent('event:%:roster', 'roster_changed'), 'success/0/1');
  -- A duplicate scan of a used ticket changes no ticket and no roster row: nothing to hear.
  perform pg_temp.fresh();
  v := public.biz_ticket_scan(t_b13d.id('event'), (select qr from t_b13d.qr where n = 8), t_b13d.id('owner'), t_b13d.pepper());
  perform pg_temp.chk('SCAN', 'a second scan of the same ticket is a duplicate and sends nothing',
    (v->>'result') || '/' || (select count(*) from realtime.messages m where m.topic like '%49430000-0000-4000-b13d-%'), 'duplicate/0');
end;
$t$;

-- ───────────────────────────── DEDUP ─────────────────────────────
do $t$
begin
  perform pg_temp.fresh();
  perform set_config('mingla.door_broadcast_count', '499', true);
  insert into public.guest_roster_change_events (event_id, roster_key, fact_kind) values
    (pg_temp.ev('e1'), null, 'ticket'), (pg_temp.ev('e2'), null, 'ticket'), (pg_temp.ev('e3'), null, 'ticket');
  perform pg_temp.chk('DEDUP', 'at most 500 per transaction: 1 of the 3 wanted is sent', pg_temp.nsent()::text, '1');
  perform pg_temp.chk('DEDUP', 'and the rest of the transaction is quiet', current_setting('mingla.door_broadcast', true), 'off');
  update public.door_pay_codes set text_link_count = 0 where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('DEDUP', 'a later change in it sends nothing', pg_temp.nsent()::text, '1');
end;
$t$;

-- ───────────────────────────── QUIET ─────────────────────────────
do $t$
begin
  perform pg_temp.fresh();
  perform set_config('mingla.door_broadcast', 'off', true);
  perform pg_temp.gr('e1');
  update public.door_pay_codes set text_link_count = 1 where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('QUIET', 'mingla.door_broadcast = off: a bulk or cleanup job sends nothing', pg_temp.nsent()::text, '0');

  perform pg_temp.fresh();
  update public.feature_flags set is_enabled = false where flag_key = 'realtime_broadcast_door';
  perform pg_temp.gr('e1');
  perform pg_temp.chk('QUIET', 'flag false: a roster change sends nothing', pg_temp.nsent()::text, '0');
  perform pg_temp.chk('QUIET', 'the flag is cached for the transaction', current_setting('mingla.door_broadcast_flag', true), 'off');
  update public.feature_flags set is_enabled = true where flag_key = 'realtime_broadcast_door';
  update public.door_pay_codes set text_link_count = 2 where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('QUIET', 'flag read once per transaction (turned on mid-transaction: still off)', pg_temp.nsent()::text, '0');
  perform pg_temp.fresh();
  perform pg_temp.gr('e1');
  perform pg_temp.chk('QUIET', 'flag true in a new transaction: it sends', pg_temp.nsent()::text, '1');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create sequence pg_temp.b13d_attempts;
grant usage, select on sequence pg_temp.b13d_attempts to public;
create function pg_temp.b13d_break() returns trigger language plpgsql as $f$
begin
  perform nextval('pg_temp.b13d_attempts');
  raise exception 'realtime is down' using errcode = '08006';
end $f$;
create trigger b13d_break before insert on realtime.messages for each statement execute function pg_temp.b13d_break();

do $t$
declare v_id bigint;
begin
  perform pg_temp.fresh();
  -- Only this group's sends are counted (the other B13 groups have their own switch).
  perform set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.orders_broadcast', 'off', true);
  v_id := pg_temp.gr('e1');
  perform pg_temp.chk('SAFE', 'a failing broadcast does not abort the roster row', (select count(*)::text from public.guest_roster_change_events where id = v_id), '1');
  perform pg_temp.gr('e3');
  update public.door_pay_codes set text_link_count = 3 where id = '49430000-0000-4000-b13d-0000000000c1';
  perform pg_temp.chk('SAFE', 'nor a later roster row or a door pay code update',
    (select text_link_count::text from public.door_pay_codes where id = '49430000-0000-4000-b13d-0000000000c1'), '3');
  perform pg_temp.chk('SAFE', 'after the first failure the transaction never tries again', currval('pg_temp.b13d_attempts')::text, '1');
  perform pg_temp.chk('SAFE', 'the skip is transaction-local', current_setting('mingla.door_broadcast', true), 'off');
  perform set_config('mingla.chat_broadcast', '', true), set_config('mingla.notifications_broadcast', '', true), set_config('mingla.orders_broadcast', '', true);
end;
$t$;
drop trigger b13d_break on realtime.messages;

-- ───────────────────────────── CONF ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CONF', 'senders and triggers: SECURITY DEFINER, empty search_path, lock_timeout 50ms',
    (select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'door\_broadcast\_%'
       and p.prosecdef and p.proconfig @> array['lock_timeout=50ms', 'search_path=""']),
    'door_broadcast_emit,door_broadcast_enabled,door_broadcast_pay_codes,door_broadcast_roster');
  perform pg_temp.chk('CONF', 'clients cannot call any door_broadcast_ function',
    (select bool_or(has_function_privilege(r, p.oid, 'execute'))::text
       from pg_proc p cross join unnest(array['anon', 'authenticated']) r
      where p.pronamespace = 'public'::regnamespace and p.proname like 'door\_broadcast\_%'), 'false');
  perform pg_temp.chk('CONF', 'no trigger function takes a row lock or a table lock',
    (select bool_or(pg_get_functiondef(p.oid) ~* '(for\s+(update|share|no\s+key\s+update|key\s+share))|\mlock\s+table')::text
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'door\_broadcast\_%'), 'false');
  perform pg_temp.chk('CONF', 'the only table any of them reads is feature_flags (the rows come from the transition tables)',
    (select string_agg(distinct m[1], ',' order by m[1]) from pg_proc p, regexp_matches(pg_get_functiondef(p.oid), 'public\.([a-z_]+)', 'g') m
      where p.pronamespace = 'public'::regnamespace and p.proname like 'door\_broadcast\_%'
        and m[1] not like 'door\_broadcast\_%'),
    'feature_flags');
  perform pg_temp.chk('CONF', 'the topic checks and the access RPC: definer, empty search_path, authenticated only',
    (select string_agg(p.proname || '=' || p.prosecdef::text || '/' || array_to_string(p.proconfig, ';') || '/'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '/' || has_function_privilege('anon', p.oid, 'execute')::text, ',' order by p.proname)
       from pg_proc p where p.oid in ('public.realtime_event_roster_topic_can_receive(text)'::regprocedure,
                                      'public.realtime_event_door_topic_can_receive(text)'::regprocedure,
                                      'public.realtime_event_door_topics_for_caller(uuid)'::regprocedure)),
    'realtime_event_door_topic_can_receive=true/search_path=""/true/false,'
    || 'realtime_event_door_topics_for_caller=true/search_path=""/true/false,'
    || 'realtime_event_roster_topic_can_receive=true/search_path=""/true/false');
  perform pg_temp.chk('CONF', 'the roster check is the roster read policy''s own test (event_manager rank on the event''s brand, the event not deleted)',
    (pg_get_functiondef('public.realtime_event_roster_topic_can_receive(text)'::regprocedure) ~ 'e\.deleted_at IS NULL\s+AND public\.biz_brand_effective_rank\(e\.brand_id.*>=\s*public\.biz_role_rank\(''event_manager''\)')::text, 'true');
  perform pg_temp.chk('CONF', 'the door check is the door_pay_codes read policy''s own function',
    (pg_get_functiondef('public.realtime_event_door_topic_can_receive(text)'::regprocedure) like '%public.biz_can_take_door_payment(%')::text || '/' ||
    (select qual from pg_policies where schemaname = 'public' and tablename = 'door_pay_codes' and policyname = 'Door payment takers read door pay codes'),
    'true/biz_can_take_door_payment(event_id)');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
select set_config('mingla.door_broadcast', 'off', true);
update public.events set deleted_at = now() where id = '49430000-0000-4000-b13d-0000000000e2';
select set_config('mingla.door_broadcast', '', true);
delete from realtime.messages m where m.topic like 'event:%' or m.topic like 'user:%' or m.topic like 'conv:%' or m.topic like 'typing:%';
insert into realtime.messages (topic, extension, payload, event, private)
select t.topic, t.ext, '{}'::jsonb, 'roster_changed', true
  from (values
    ('event:49430000-0000-4000-b13d-0000000000e1:roster', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:roster', 'presence'),
    ('event:49430000-0000-4000-b13d-0000000000e2:roster', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e3:roster', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:door', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:door', 'presence'),
    ('event:49430000-0000-4000-b13d-0000000000e2:door', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e3:door', 'broadcast'),
    ('event:49430000-0000-4000-B13D-0000000000E1:roster', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:rosterx', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:doorx', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e1:roster,49430000-0000-4000-b13d-0000000000e3', 'broadcast'),
    ('event:49430000-0000-4000-b13d-0000000000e3:host:roster', 'broadcast'),
    ('xevent:49430000-0000-4000-b13d-0000000000e1:roster', 'broadcast'),
    ('event::roster', 'broadcast'),
    ('event::door', 'broadcast')) as t(topic, ext);

do $t$
declare
  v_people text[] := array['owner', 'admin', 'manager', 'finance', 'bscan', 'bscanpay', 'escan', 'escanpay', 'venue', 'pending', 'removed', 'other', 'buyer', null];
  v_who text;
  v_got text := '';
  v_want text := '';
  v_cnt text := 'select count(*)::text from realtime.messages where topic = %L and extension = ''broadcast''';
  v_all text := 'select coalesce(string_agg(topic || ''/'' || extension, '','' order by topic, extension), ''-'') from realtime.messages where topic like ''%b13d%'' or topic like ''%B13D%'' or topic like ''event::%''';
  v_ins text := 'insert into realtime.messages (topic, extension, payload, event, private) values (%L, %L, ''{}'', %L, true) returning topic';
  v_rpc text := 'select array_to_string(public.realtime_event_door_topics_for_caller(%L), '','')';
  v_e text;
begin
  perform pg_temp.chk('POL', 'the two policies: SELECT to authenticated only',
    (select string_agg(policyname || '=' || cmd || '/' || roles::text, ',' order by policyname) from pg_policies
      where schemaname = 'realtime' and tablename = 'messages' and policyname in ('event_roster_topic_managers_can_receive', 'event_door_topic_payment_takers_can_receive')),
    'event_door_topic_payment_takers_can_receive=SELECT/{authenticated},event_roster_topic_managers_can_receive=SELECT/{authenticated}');
  perform pg_temp.chk('POL', 'RLS is on for realtime.messages', (select relrowsecurity::text from pg_class where oid = 'realtime.messages'::regclass), 'true');

  -- Who receives, spelled out (the rule as people say it).
  foreach v_who in array v_people loop
    v_got := v_got || coalesce(v_who, 'anon') || ':' || pg_temp.as_(v_who, format(v_cnt, 'event:49430000-0000-4000-b13d-0000000000e1:roster'))
                   || pg_temp.as_(v_who, format(v_cnt, 'event:49430000-0000-4000-b13d-0000000000e1:door')) || ' ';
  end loop;
  perform pg_temp.chk('POL', 'roster|door on e1 per person (1 = receives): managers and up hear both; scanners allowed to take payment hear the door only; everyone else neither',
    v_got,
    'owner:11 admin:11 manager:11 finance:00 bscan:00 bscanpay:01 escan:00 escanpay:01 venue:00 pending:00 removed:00 other:00 buyer:00 anon:00 ');

  -- The rule as the data says it: receiving each topic is exactly reading the table it announces,
  -- for every person, on a live event (e1), a deleted one (e2) and another brand's (e3).
  v_got := ''; v_want := '';
  foreach v_e in array array['e1', 'e2', 'e3'] loop
    foreach v_who in array v_people loop
      v_got := v_got || pg_temp.as_(v_who, format(v_cnt, pg_temp.roster(v_e))) || pg_temp.as_(v_who, format(v_cnt, pg_temp.door(v_e)));
      v_want := v_want
        -- anon has no grant on either table: a refusal is "cannot read".
        || regexp_replace(pg_temp.as_(v_who, format('select (count(*) > 0)::int::text from public.guest_roster_change_events where event_id = %L', pg_temp.ev(v_e))), '^ERR:42501:.*$', '0')
        || regexp_replace(pg_temp.as_(v_who, format('select (count(*) > 0)::int::text from public.door_pay_codes where event_id = %L', pg_temp.ev(v_e))), '^ERR:42501:.*$', '0');
    end loop;
    v_got := v_got || '|'; v_want := v_want || '|';
  end loop;
  perform pg_temp.chk('POL', 'for 14 people x 3 events, receiving event:<id>:roster = reading its guest_roster_change_events and event:<id>:door = reading its door_pay_codes', v_got, v_want);
  perform pg_temp.chk('POL', 'and that comparison is not empty (some read, some do not)', (v_want like '%1%' and v_want like '%0%')::text, 'true');

  perform pg_temp.chk('POL', 'the owner sees exactly e1 roster and door: not the deleted e2, no other brand, no upper-case, suffix, bare, list or prefixed topic, no presence',
    pg_temp.as_('owner', v_all),
    'event:49430000-0000-4000-b13d-0000000000e1:door/broadcast,event:49430000-0000-4000-b13d-0000000000e1:roster/broadcast');
  perform pg_temp.chk('POL', 'the event-only scanner with payments sees exactly e1 door (not the deleted e2 door, no roster)',
    pg_temp.as_('escanpay', v_all), 'event:49430000-0000-4000-b13d-0000000000e1:door/broadcast');
  perform pg_temp.chk('POL', 'the other brand''s owner sees exactly e3', pg_temp.as_('other', v_all),
    'event:49430000-0000-4000-b13d-0000000000e3:door/broadcast,event:49430000-0000-4000-b13d-0000000000e3:roster/broadcast');
  perform pg_temp.chk('POL', 'anon sees nothing', pg_temp.as_(null, v_all), '-');
  perform pg_temp.chk('POL', 'a brand scanner hears event:e1:host (orders) but not the roster: different readers, different topics',
    pg_temp.as_('bscan', 'select public.realtime_event_host_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:host'')::text || ''/'' || public.realtime_event_roster_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:roster'')::text'),
    'true/false');
  perform pg_temp.chk('POL', 'the host helper refuses roster and door topics, and the door helpers refuse host topics',
    pg_temp.as_('owner', 'select public.realtime_event_host_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:roster'')::text || public.realtime_event_host_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:door'')::text'
      || ' || public.realtime_event_roster_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:host'')::text || public.realtime_event_door_topic_can_receive(''event:49430000-0000-4000-b13d-0000000000e1:host'')::text'),
    'falsefalsefalsefalse');

  -- No client writes either topic: Realtime checks a write once per socket, so there is no INSERT policy.
  perform pg_temp.chk('POL', 'no one may write the roster or door topic: owner (event-less join write, roster_changed, presence), the payment scanner, anon',
    left(pg_temp.as_('owner', format('insert into realtime.messages (topic, extension, private) values (%L, ''broadcast'', true) returning topic', pg_temp.roster('e1'))), 10) || '|' ||
    left(pg_temp.as_('owner', format(v_ins, pg_temp.roster('e1'), 'broadcast', 'roster_changed')), 10) || '|' ||
    left(pg_temp.as_('owner', format(v_ins, pg_temp.door('e1'), 'broadcast', 'door_pay_code_changed')), 10) || '|' ||
    left(pg_temp.as_('owner', format(v_ins, pg_temp.door('e1'), 'presence', null)), 10) || '|' ||
    left(pg_temp.as_('escanpay', format(v_ins, pg_temp.door('e1'), 'broadcast', 'door_pay_code_changed')), 10) || '|' ||
    left(pg_temp.as_(null, format(v_ins, pg_temp.roster('e1'), 'broadcast', 'roster_changed')), 10),
    'ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:');
  perform pg_temp.chk('POL', 'the only INSERT policy on realtime.messages is still the typing one',
    (select string_agg(policyname, ',') from pg_policies where schemaname = 'realtime' and tablename = 'messages' and cmd in ('INSERT', 'ALL', 'UPDATE')),
    'typing_topic_participant_can_send');
  perform pg_temp.chk('POL', 'the B13 user, conv and host policies are unchanged',
    (select string_agg(policyname || '=' || replace(qual, 'auth.uid()', 'uid()'), ' ; ' order by policyname) from pg_policies
      where schemaname = 'realtime' and tablename = 'messages' and policyname in ('user_topic_owner_can_receive', 'conv_topic_participant_can_receive', 'event_host_topic_team_can_receive')),
    'conv_topic_participant_can_receive=((extension = ANY (ARRAY[''broadcast''::text, ''presence''::text])) AND realtime_conv_topic_is_participant(topic)) ; '
    || 'event_host_topic_team_can_receive=((extension = ''broadcast''::text) AND ("left"(topic, 6) = ''event:''::text) AND realtime_event_host_topic_can_receive(topic)) ; '
    || 'user_topic_owner_can_receive=((extension = ''broadcast''::text) AND (topic = (''user:''::text || (( SELECT uid() AS uid))::text)))');

  -- The access check the Host asks before joining.
  perform pg_temp.chk('POL', 'RPC on e1: owner roster,door; manager roster,door; payment scanners door; scan-only scanners, finance, venue, pending, removed, other, buyer nothing',
    pg_temp.as_('owner', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('manager', format(v_rpc, pg_temp.ev('e1'))) || '|' ||
    pg_temp.as_('bscanpay', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('escanpay', format(v_rpc, pg_temp.ev('e1'))) || '|' ||
    pg_temp.as_('bscan', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('escan', format(v_rpc, pg_temp.ev('e1'))) || '|' ||
    pg_temp.as_('finance', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('venue', format(v_rpc, pg_temp.ev('e1'))) || '|' ||
    pg_temp.as_('pending', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('removed', format(v_rpc, pg_temp.ev('e1'))) || '|' ||
    pg_temp.as_('other', format(v_rpc, pg_temp.ev('e1'))) || '|' || pg_temp.as_('buyer', format(v_rpc, pg_temp.ev('e1'))),
    'roster,door|roster,door|door|door||||||||');
  perform pg_temp.chk('POL', 'RPC: an unknown event and a null event give nothing', pg_temp.as_('owner', format(v_rpc, '49430000-0000-4000-b13d-0000000000ff')) || '|' ||
    pg_temp.as_('owner', 'select array_to_string(public.realtime_event_door_topics_for_caller(null), '','')'), '|');
  perform pg_temp.chk('POL', 'RPC: anon cannot call it', left(pg_temp.as_(null, format(v_rpc, pg_temp.ev('e1'))), 10), 'ERR:42501:');
end;
$t$;

-- The cost of one policy check (Realtime runs it once per join): 2,000 checks of each topic as
-- the event-only payment scanner (the longest path: every rank probe misses, then event_scanners)
-- and as the owner. The bound is generous (2 ms a check); the numbers are in the log.
do $t$
declare v_t0 timestamptz; v_ms_r numeric; v_ms_d numeric; v_uid uuid := pg_temp.uid('escanpay');
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  v_t0 := clock_timestamp();
  perform public.realtime_event_roster_topic_can_receive('event:49430000-0000-4000-b13d-0000000000e1:roster') from generate_series(1, 2000);
  v_ms_r := extract(epoch from clock_timestamp() - v_t0) * 1000 / 2000;
  v_t0 := clock_timestamp();
  perform public.realtime_event_door_topic_can_receive('event:49430000-0000-4000-b13d-0000000000e1:door') from generate_series(1, 2000);
  v_ms_d := extract(epoch from clock_timestamp() - v_t0) * 1000 / 2000;
  reset role;
  raise notice 'B13D policy check cost: roster % ms, door % ms per check (event-only payment scanner)', round(v_ms_r, 4), round(v_ms_d, 4);
  perform pg_temp.chk('POL', 'one policy check costs under 2 ms (roster and door)', (v_ms_r < 2 and v_ms_d < 2)::text, 'true');
end;
$t$;

-- ───────────────────────────── FLAG ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('FLAG', 'the kill switch exists and is on',
    (select is_enabled::text from public.feature_flags where flag_key = 'realtime_broadcast_door'), 'true');
  perform pg_temp.chk('FLAG', 'signed-in apps can read it',
    pg_temp.as_('escanpay', 'select is_enabled::text from public.feature_flags where flag_key = ''realtime_broadcast_door'''), 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 80 then raise exception 'ISSUE-4943 B13D FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B13D FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B13D PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the committed door fixtures quietly, the messages they sent, and the stand-in Realtime
-- table when this suite made it.
select t_b13d.cleanup();
drop schema t_b13d cascade;
do $s$
begin
  if (select stubbed from pg_temp.b13d_stub) then
    drop policy if exists "conv_topic_participant_can_receive" on realtime.messages;
    drop policy if exists "typing_topic_participant_can_send" on realtime.messages;
    drop policy if exists "user_topic_owner_can_receive" on realtime.messages;
    drop policy if exists "event_host_topic_team_can_receive" on realtime.messages;
    drop policy if exists "event_roster_topic_managers_can_receive" on realtime.messages;
    drop policy if exists "event_door_topic_payment_takers_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
