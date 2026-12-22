-- Issue #4943 step B, slice B13, group 3 (orders) -- private Realtime broadcasts on
-- event:<event_id>:host (the event's order readers) and user:<uid> (my orders, tickets, passes).
-- Implementor suite on the fully replayed PG17 schema.
--
-- MINGLA-INVARIANT: I-EVENT-HOST-TOPIC-ORDER-READERS-ONLY | issue #4943 | a private
--   'event:<id>:host' topic is received only by a brand team member who can read that event's
--   orders; a non-member, venue staff, a pending or removed member, a buyer and anon cannot, and no
--   client may write it.
-- MINGLA-INVARIANT: I-ORDERS-BROADCAST-IDS-ONLY | issue #4943 | orders, tickets and passes
--   broadcasts carry row, order and event ids and op only.
-- MINGLA-INVARIANT: I-ORDERS-BROADCAST-NEVER-TOUCHES-MONEY | issue #4943 | an orders broadcast
--   never fails, waits more than 50 ms once per transaction, or takes a lock a checkout or refund
--   did not already hold (apart from realtime.messages and feature_flags).
--
--   SHAPE the rows written match a byte copy of production's realtime.send; a stack whose
--         realtime.send differs from the pinned md5 fails.
--   TRIG  orders (buyer + event host topic), tickets (holder, else buyer), passes (RSVP person):
--         insert / update / delete, a moved row tells both topics, a guest row with no person
--         tells nobody, a multi-row statement is one insert; payload keys exact (no amount,
--         email, name, phone or person id); statement-level triggers with transition tables.
--   DEDUP one message per (topic, event, row) per transaction; at most 1000 per transaction, then
--         quiet.
--   QUIET mingla.orders_broadcast = 'off' and the flag explicitly false each send nothing (the
--         flag is read once per transaction).
--   SAFE  a failing realtime.messages insert does not abort the order, ticket or pass write, and
--         the transaction never tries again.
--   CONF  SECURITY DEFINER, empty search_path, lock_timeout 50ms; clients cannot call the senders;
--         no row-lock clause and no read of events or brands in any trigger function.
--   POL   the owner, an admin and a scanner of the brand receive event:<id>:host; venue staff, a
--         pending invite, a removed member, another brand's owner, the buyer and anon do not; a
--         deleted event reaches nobody; malformed topics match nobody; NO client may write it;
--         the pre-existing user:/conv: policies are unchanged; the access check RPC returns
--         exactly the receivable events, caps at 100, and anon cannot call it.
--   MONEY real sessions (dblink), committed fixtures on a 'Lantern Room' brand:
--         M1 a checkout (create_session + finalize) and a refund (biz_refund_order +
--            biz_refund_order_commit) run concurrently with broadcasts on: both commit, no
--            deadlock, and both are broadcast.
--         M2 another session holds ACCESS EXCLUSIVE on realtime.messages: a checkout and a refund
--            commit in under 1 s each, the transaction is switched off, nothing is broadcast.
--         M3 another session holds ACCESS EXCLUSIVE on feature_flags (the kill-switch read raises
--            lock_timeout): finalize and refund commit, switched off, nothing broadcast.
--         M4 the relation locks a checkout and a refund hold are the same with broadcasts on and
--            off, apart from realtime.messages and feature_flags.
--   FLAG  the realtime_broadcast_orders kill switch exists and is on, and signed-in apps can read
--         it.
--
-- Bare CI Postgres has no realtime.messages (the Realtime server creates it), so the suite creates
-- a minimal stand-in and re-runs the B13 migrations (idempotent) so their policy steps install.
--
-- FAILS-ON-REVERT: without 20290315164943 the \ir below fails; with a trigger, the policy, the
-- dedupe, the transaction skip or a quiet GUC removed, TRIG, POL, DEDUP, SAFE, QUIET or MONEY go
-- red; a row-level trigger instead of a statement trigger fails CONF.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
\getenv b130_pw PGPASSWORD

create temp table b130_stub (stubbed boolean not null);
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
    insert into pg_temp.b130_stub values (true);
  else
    insert into pg_temp.b130_stub values (false);
  end if;
end
$s$;

\ir ../20290315104943_issue_4943_b13_notifications_broadcast.sql
\ir ../20290315154943_issue_4943_b13_chat_broadcast.sql
\ir ../20290315164943_issue_4943_b13_orders_broadcast.sql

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

-- ════════════════════════════ committed money fixtures (removed at the end) ════════════════════════════
-- A run that stopped half-way may have left its schema.
drop schema if exists t_b130 cascade;
create schema t_b130;
create table t_b130.ids (k text primary key, id uuid not null);
insert into t_b130.ids values
  ('owner', '49430000-0000-4000-b130-000000000101'),
  ('buyer', '49430000-0000-4000-b130-000000000108'),
  ('brand', '49430000-0000-4000-b130-0000000001b1'),
  ('free',  '49430000-0000-4000-b130-0000000001e1'),
  ('paid',  '49430000-0000-4000-b130-0000000001e2'),
  ('tier',  '49430000-0000-4000-b130-0000000001f2'),
  ('order1', '49430000-0000-4000-b130-0000000001a1'),
  ('order2', '49430000-0000-4000-b130-0000000001a2'),
  ('order3', '49430000-0000-4000-b130-0000000001a3'),
  ('order4', '49430000-0000-4000-b130-0000000001a4');
create function t_b130.id(p_k text) returns uuid language sql stable as $f$ select id from t_b130.ids where k = p_k $f$;
create function t_b130.as_(p_sub uuid) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true),
         set_config('request.jwt.claims', case when p_sub is null then '' else jsonb_build_object('sub', p_sub, 'role', 'authenticated')::text end, true);
$f$;

-- A run that stopped half-way may have left its rows.
do $c$
begin
  perform set_config('mingla.orders_broadcast', 'off', true);
  perform set_config('session_replication_role', 'replica', true);
  delete from public.tickets where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.refunds where order_id in (select id from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid')));
  delete from public.order_line_items where order_id in (select id from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid')));
  delete from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.ticket_checkout_sessions where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.ticket_types where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.events where id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.brands where id = t_b130.id('brand');
  delete from auth.users where id in (t_b130.id('owner'), t_b130.id('buyer'));
end
$c$;

do $fx$
declare v_tf uuid; v_n int;
begin
  perform set_config('mingla.orders_broadcast', 'off', true);
  insert into auth.users(id, email, confirmed_at) values
    (t_b130.id('owner'), 'owner.b130@example.test', now()), (t_b130.id('buyer'), 'buyer.b130@example.test', now());
  insert into public.creator_accounts(id, email) values (t_b130.id('owner'), 'owner.b130@example.test') on conflict (id) do nothing;
  insert into public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    values (t_b130.id('brand'), t_b130.id('owner'), 'Lantern Room b130', 'lantern-room-b130', 'stripe', 'GB', 'GBP', 'GBP');
  -- A published free event (the #1014 free-publish lever, as the lock-order suite builds one).
  insert into public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, created_by)
    values (t_b130.id('free'), t_b130.id('brand'), 'Lantern Room free night b130', 'lantern-free-b130', 'event', 'draft', 'draft', 'UTC', t_b130.id('owner'));
  insert into public.event_dates(event_id, start_at, end_at, timezone, is_master)
    values (t_b130.id('free'), now() + interval '7 days', now() + interval '7 days 4 hours', 'UTC', true);
  insert into public.ticket_types(event_id, name, price_cents, is_free, quantity_total, min_purchase_qty, available_online, available_in_person, display_order)
    values (t_b130.id('free'), 'Free entry', 0, true, 1000, 1, true, true, 0);
  perform set_config('mingla.publish_free_only', 'on', true);
  update public.events set status = 'scheduled', visibility = 'public', published_at = now() where id = t_b130.id('free');
  perform set_config('mingla.publish_free_only', '', true);
  -- A paid event with four paid orders of two tickets each, to refund (the #4303 fixture shape).
  insert into public.events(id, brand_id, title, slug, status, currency)
    values (t_b130.id('paid'), t_b130.id('brand'), 'Lantern Room paid night b130', 'lantern-paid-b130', 'ended', 'GBP');
  insert into public.ticket_types(id, event_id, name, price_cents) values (t_b130.id('tier'), t_b130.id('paid'), 'General', 1000);
  for v_n in 1..4 loop
    insert into public.orders(id, event_id, buyer_user_id, total_cents, currency, payment_status, stripe_payment_intent_id, stripe_charge_id, source, stripe_application_fee_amount_cents)
      values (t_b130.id('order' || v_n), t_b130.id('paid'), t_b130.id('buyer'), 2000, 'GBP', 'paid', 'pi_b130_' || v_n, 'ch_b130_' || v_n, 'legacy', 30);
    insert into public.order_line_items(order_id, ticket_type_id, quantity, unit_price_cents, total_cents)
      values (t_b130.id('order' || v_n), t_b130.id('tier'), 2, 1000, 2000);
    insert into public.tickets(order_id, ticket_type_id, event_id, qr_code, status, order_line_item_id)
      select t_b130.id('order' || v_n), t_b130.id('tier'), t_b130.id('paid'), 'qr-b130-' || v_n || '-' || g, 'valid',
             (select l.id from public.order_line_items l where l.order_id = t_b130.id('order' || v_n))
        from generate_series(1, 2) g;
  end loop;
end
$fx$;

-- A checkout, as the app makes it: create_session (one request) then finalize (another).
create function t_b130.session(p_buyer uuid) returns uuid language plpgsql as $f$
declare v_tier uuid; v jsonb;
begin
  select id into v_tier from public.ticket_types where event_id = t_b130.id('free') limit 1;
  v := public.biz_ticket_checkout_create_session(t_b130.id('free'), p_buyer, 'Lantern Guest', 'guest.b130@example.test', '+14155550130', false,
        jsonb_build_array(jsonb_build_object('ticketTypeId', v_tier, 'quantity', 2)), 'b130-' || gen_random_uuid(), now() + interval '15 minutes', 0, 'auto');
  return (v->>'checkoutSessionId')::uuid;
end $f$;
create function t_b130.finalize(p_session uuid) returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v_f jsonb;
begin
  v_f := public.biz_ticket_checkout_finalize(p_session, null, null, 'free', 'issue-4943-lock-order-pepper-0123456789abcdef', null, null, false);
  return jsonb_build_object('order', v_f->>'orderId', 'guc', coalesce(current_setting('mingla.orders_broadcast', true), ''),
    'ms', round(extract(epoch from clock_timestamp() - v_t0) * 1000))::text;
end $f$;
create function t_b130.checkout(p_buyer uuid) returns text language sql as $f$
  select t_b130.finalize(t_b130.session(p_buyer)) $f$;
-- A full refund of both tickets of an order, by the brand owner.
create function t_b130.refund(p_order uuid) returns text language plpgsql as $f$
declare v_t0 timestamptz := clock_timestamp(); v_line uuid; v_id uuid; v jsonb;
begin
  perform t_b130.as_(t_b130.id('owner'));
  select id into v_line from public.order_line_items where order_id = p_order limit 1;
  v_id := (public.biz_refund_order(p_order, jsonb_build_array(jsonb_build_object('order_line_item_id', v_line, 'quantity', 2)),
           'Guest asked for a refund', 'b130-' || gen_random_uuid())->>'refund_id')::uuid;
  update public.refunds set application_fee_refund_status = 'succeeded_positive', application_fee_refunded_cents = 30 where id = v_id;
  v := public.biz_refund_order_commit(v_id, 're_b130_' || left(gen_random_uuid()::text, 8), 30, 'succeeded');
  return jsonb_build_object('status', v->>'new_payment_status', 'guc', coalesce(current_setting('mingla.orders_broadcast', true), ''),
    'ms', round(extract(epoch from clock_timestamp() - v_t0) * 1000))::text;
end $f$;
-- 'ok:<value>' or 'err:<sqlstate>:<message>'.
create function t_b130.try(p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  execute p_sql into v;
  return 'ok:' || coalesce(v, '<null>');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end $f$;
-- This backend's relation locks (table name and mode), for the lock parity check. An index lock
-- counts as a lock on its table: whether an UPDATE also locks the table's indexes depends on heap
-- page room (a HOT update or not), not on the broadcast, and it adds no lock on any row.
create function t_b130.my_locks() returns text[] language sql as $f$
  select coalesce(array_agg(distinct t.relname || '/' || l.mode order by t.relname || '/' || l.mode), '{}')
    from pg_locks l
    join pg_class c on c.oid = l.relation
    left join pg_index i on i.indexrelid = c.oid
    join pg_class t on t.oid = coalesce(i.indrelid, c.oid)
   where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
     and t.relname not like 'pg\_%' $f$;
create function t_b130.sent(p_like text) returns bigint language sql as $f$
  select count(*) from realtime.messages m where m.topic like p_like and m.event in ('order_changed', 'ticket_changed', 'pass_changed') $f$;

select format('host=127.0.0.1 port=%s dbname=%s user=%s%s', current_setting('port'), current_database(), current_user,
              case when coalesce(:'b130_pw', '') <> '' then ' password=' || :'b130_pw' else '' end) as b130_conn \gset
select dblink_connect('b130a', :'b130_conn');
select dblink_connect('b130b', :'b130_conn');
select dblink_connect('b130lk', :'b130_conn');
-- A guard so a regression fails fast instead of hanging the job.
select dblink_exec(c, 'set lock_timeout = ''5s''') from unnest(array['b130a', 'b130b']) c;
select dblink_exec(c, 'set deadlock_timeout = ''100ms''') from unnest(array['b130a', 'b130b']) c;
create temp table b130_money (step text primary key, a text, b text, extra text);

-- M1: checkout and refund at the same time, broadcasts on.
delete from realtime.messages where topic like '%49430000-0000-4000-b130-%';
select dblink_exec('b130a', 'begin');
select dblink_exec('b130b', 'begin');
select dblink_send_query('b130a', format('select t_b130.try(%L)', format('select t_b130.checkout(%L)', t_b130.id('buyer'))));
select dblink_send_query('b130b', format('select t_b130.try(%L)', format('select t_b130.refund(%L)', t_b130.id('order1'))));
insert into b130_money (step, a, b)
select 'M1', (select r from dblink_get_result('b130a') as t(r text)), (select r from dblink_get_result('b130b') as t(r text));
select * from dblink_get_result('b130a') as t(r text);
select * from dblink_get_result('b130b') as t(r text);
select dblink_exec('b130a', 'commit');
select dblink_exec('b130b', 'commit');
update b130_money set extra =
  t_b130.sent('event:' || t_b130.id('free') || ':host') || '/' || t_b130.sent('event:' || t_b130.id('paid') || ':host') || '/' ||
  t_b130.sent('user:' || t_b130.id('buyer'))
 where step = 'M1';

-- M2: realtime.messages locked by another session.
delete from realtime.messages where topic like '%49430000-0000-4000-b130-%';
select dblink_send_query('b130lk', 'begin; lock table realtime.messages in access exclusive mode; select pg_sleep(60)');
do $w$ begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.02);
  end loop;
end $w$;
insert into b130_money (step, a, b, extra)
select 'M2',
  (select r from dblink('b130a', format('select t_b130.try(%L)', format('select t_b130.checkout(%L)', t_b130.id('buyer')))) as t(r text)),
  (select r from dblink('b130b', format('select t_b130.try(%L)', format('select t_b130.refund(%L)', t_b130.id('order2')))) as t(r text)),
  exists (select 1 from pg_locks l where l.relation = 'realtime.messages'::regclass and l.mode = 'AccessExclusiveLock' and l.granted)::text;
select dblink_cancel_query('b130lk');
select dblink_disconnect('b130lk');
select dblink_connect('b130lk', :'b130_conn');
update b130_money set extra = extra || '/' || t_b130.sent('%49430000-0000-4000-b130-%') where step = 'M2';

-- M3: the kill-switch read raises (feature_flags locked by another session). The session is
-- created first: checkout's own discount check reads feature_flags too, before any order write.
delete from realtime.messages where topic like '%49430000-0000-4000-b130-%';
select r as b130_sess from dblink('b130a', format('select t_b130.session(%L)::text', t_b130.id('buyer'))) as t(r text) \gset
select dblink_send_query('b130lk', 'begin; lock table public.feature_flags in access exclusive mode; select pg_sleep(60)');
do $w$ begin
  for i in 1..200 loop
    exit when exists (select 1 from pg_locks l where l.relation = 'public.feature_flags'::regclass and l.mode = 'AccessExclusiveLock' and l.granted);
    perform pg_sleep(0.02);
  end loop;
end $w$;
insert into b130_money (step, a, b, extra)
select 'M3',
  (select r from dblink('b130a', format('select t_b130.try(%L)', format('select t_b130.finalize(%L)', :'b130_sess'))) as t(r text)),
  (select r from dblink('b130b', format('select t_b130.try(%L)', format('select t_b130.refund(%L)', t_b130.id('order3')))) as t(r text)),
  exists (select 1 from pg_locks l where l.relation = 'public.feature_flags'::regclass and l.mode = 'AccessExclusiveLock' and l.granted)::text;
select dblink_cancel_query('b130lk');
select dblink_disconnect('b130lk');
select dblink_connect('b130lk', :'b130_conn');
update b130_money set extra = extra || '/' || t_b130.sent('%49430000-0000-4000-b130-%') where step = 'M3';

-- M4: relation-lock parity: the same checkout and refund with broadcasts on and off, each rolled
-- back, the locks captured into psql variables before each rollback. One warm-up run first (a
-- first call loads catalogs and plans, and on a shared database other first-time reads can show),
-- then on/off and off/on, so neither mode always runs first. The chat, notification and door
-- broadcasts (B13 groups 1, 2 and 4) are quiet in every run, so only this group's broadcast differs.
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);

select t_b130.checkout(t_b130.id('buyer')) as b130_c_warm \gset
select t_b130.refund(t_b130.id('order4')) as b130_r_warm \gset
select array_to_string(t_b130.my_locks(), ',') as b130_l_warm, t_b130.sent('%49430000-0000-4000-b130-%') as b130_s_warm \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);

select t_b130.checkout(t_b130.id('buyer')) as b130_c_on1 \gset
select t_b130.refund(t_b130.id('order4')) as b130_r_on1 \gset
select array_to_string(t_b130.my_locks(), ',') as b130_l_on1, t_b130.sent('%49430000-0000-4000-b130-%') as b130_s_on1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);
select set_config('mingla.orders_broadcast', 'off', true);
select t_b130.checkout(t_b130.id('buyer')) as b130_c_off1 \gset
select t_b130.refund(t_b130.id('order4')) as b130_r_off1 \gset
select array_to_string(t_b130.my_locks(), ',') as b130_l_off1, t_b130.sent('%49430000-0000-4000-b130-%') as b130_s_off1 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);
select set_config('mingla.orders_broadcast', 'off', true);
select t_b130.checkout(t_b130.id('buyer')) as b130_c_off2 \gset
select t_b130.refund(t_b130.id('order4')) as b130_r_off2 \gset
select array_to_string(t_b130.my_locks(), ',') as b130_l_off2, t_b130.sent('%49430000-0000-4000-b130-%') as b130_s_off2 \gset
rollback;
begin;
select set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);

select t_b130.checkout(t_b130.id('buyer')) as b130_c_on2 \gset
select t_b130.refund(t_b130.id('order4')) as b130_r_on2 \gset
select array_to_string(t_b130.my_locks(), ',') as b130_l_on2, t_b130.sent('%49430000-0000-4000-b130-%') as b130_s_on2 \gset
rollback;
insert into b130_money (step, a, b, extra) values
  ('M4on1', :'b130_l_on1', :'b130_r_on1', :'b130_s_on1'),
  ('M4off1', :'b130_l_off1', :'b130_r_off1', :'b130_s_off1'),
  ('M4off2', :'b130_l_off2', :'b130_r_off2', :'b130_s_off2'),
  ('M4on2', :'b130_l_on2', :'b130_r_on2', :'b130_s_on2');

select dblink_disconnect(c) from unnest(array['b130a', 'b130b', 'b130lk']) c;

-- The evidence, in the log: each step's results (timings in ms, the switch state).
select step, left(a, 160) as a, left(b, 160) as b, extra from b130_money order by step;

-- ════════════════════════════ main checks (one transaction, rolled back) ════════════════════════════
begin;

do $t$
declare v record; v_on text[]; v_off text[]; v_extra text; v_pair int;
begin
  -- M1
  select * into v from b130_money where step = 'M1';
  perform pg_temp.chk('MONEY', 'M1 checkout committed beside a concurrent refund', (v.a like 'ok:{%"order": "________-%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M1 refund committed beside a concurrent checkout', (v.b like 'ok:%"status": "refunded"%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M1 neither hit a deadlock or a lock timeout', (v.a || v.b not like '%40P01%' and v.a || v.b not like '%55P03%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M1 both broadcast: free host topic / paid host topic / buyer topic all > 0',
    (split_part(v.extra, '/', 1)::int > 0 and split_part(v.extra, '/', 2)::int > 0 and split_part(v.extra, '/', 3)::int > 0)::text, 'true');
  perform pg_temp.chk('MONEY', 'M1 refund: the order is refunded and its tickets too',
    (select string_agg(distinct payment_status, ',') from public.orders where id = t_b130.id('order1')) || '/' ||
    (select string_agg(distinct status, ',') from public.tickets where order_id = t_b130.id('order1')), 'refunded/refunded');
  -- M2
  select * into v from b130_money where step = 'M2';
  perform pg_temp.chk('MONEY', 'M2 another session held ACCESS EXCLUSIVE on realtime.messages', split_part(v.extra, '/', 1), 'true');
  perform pg_temp.chk('MONEY', 'M2 checkout committed, broadcast switched off for its transaction',
    (v.a like 'ok:{%"guc": "off"%' and v.a like '%"order": "________-%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M2 checkout finalize under 1 s', ((substring(v.a from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('MONEY', 'M2 refund committed, switched off', (v.b like 'ok:%"guc": "off"%' and v.b like '%"status": "refunded"%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M2 refund under 1 s', ((substring(v.b from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('MONEY', 'M2 nothing was broadcast', split_part(v.extra, '/', 2), '0');
  perform pg_temp.chk('MONEY', 'M2 the refund really landed',
    (select payment_status from public.orders where id = t_b130.id('order2')), 'refunded');
  -- M3
  select * into v from b130_money where step = 'M3';
  perform pg_temp.chk('MONEY', 'M3 another session held ACCESS EXCLUSIVE on feature_flags', split_part(v.extra, '/', 1), 'true');
  perform pg_temp.chk('MONEY', 'M3 finalize committed although the kill-switch read raised', (v.a like 'ok:{%"guc": "off"%' and v.a like '%"order": "________-%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M3 finalize under 1 s', ((substring(v.a from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('MONEY', 'M3 refund committed although the kill-switch read raised', (v.b like 'ok:%"guc": "off"%' and v.b like '%"status": "refunded"%')::text, 'true');
  perform pg_temp.chk('MONEY', 'M3 refund under 1 s', ((substring(v.b from '"ms": ([0-9]+)'))::int < 1000)::text, 'true');
  perform pg_temp.chk('MONEY', 'M3 nothing was broadcast', split_part(v.extra, '/', 2), '0');
  -- M4 (on/off, then off/on, after a warm-up)
  for v_pair in 1..2 loop
    select string_to_array(a, ',') into v_on from b130_money where step = 'M4on' || v_pair;
    select string_to_array(a, ',') into v_off from b130_money where step = 'M4off' || v_pair;
    perform pg_temp.chk('MONEY', 'M4.' || v_pair || ' the checkout and refund ran in both modes',
      ((select b from b130_money where step = 'M4on' || v_pair) like '%refunded%' and (select b from b130_money where step = 'M4off' || v_pair) like '%refunded%')::text, 'true');
    perform pg_temp.chk('MONEY', 'M4.' || v_pair || ' broadcasts on sent, off sent nothing',
      ((select extra from b130_money where step = 'M4on' || v_pair)::int > 0)::text || '/' || (select extra from b130_money where step = 'M4off' || v_pair), 'true/0');
    select coalesce(string_agg(x, ',' order by x), '') into v_extra
      from unnest(v_on) x where x <> all (v_off) and split_part(x, '/', 1) not like 'messages%' and split_part(x, '/', 1) not like 'feature\_flags%';
    perform pg_temp.chk('MONEY', 'M4.' || v_pair || ' broadcasts take no relation lock the money path did not already hold (beyond realtime.messages, feature_flags)', v_extra, '');
    perform pg_temp.chk('MONEY', 'M4.' || v_pair || ' and they do take the realtime.messages lock (the comparison is real)',
      (exists (select 1 from unnest(v_on) x where x like 'messages/RowExclusiveLock') and not exists (select 1 from unnest(v_off) x where x = 'messages/RowExclusiveLock'))::text, 'true');
  end loop;
end;
$t$;

-- Nothing the main checks read is left over on these test topics.
delete from realtime.messages m where m.topic like '%49430000-0000-4000-b13%';

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('owner',   '49430000-0000-4000-b130-000000000001', 'owner.b130o@test.local'),
  ('admin',   '49430000-0000-4000-b130-000000000002', 'admin.b130o@test.local'),
  ('scanner', '49430000-0000-4000-b130-000000000003', 'scanner.b130o@test.local'),
  ('venue',   '49430000-0000-4000-b130-000000000004', 'venue.b130o@test.local'),
  ('pending', '49430000-0000-4000-b130-000000000005', 'pending.b130o@test.local'),
  ('removed', '49430000-0000-4000-b130-000000000006', 'removed.b130o@test.local'),
  ('other',   '49430000-0000-4000-b130-000000000007', 'other.b130o@test.local'),
  ('buyer',   '49430000-0000-4000-b130-000000000008', 'buyer.b130o@test.local'),
  ('buyer2',  '49430000-0000-4000-b130-000000000009', 'buyer2.b130o@test.local'),
  ('holder',  '49430000-0000-4000-b130-00000000000a', 'holder.b130o@test.local');

create function pg_temp.uid(p_who text) returns uuid language sql as $f$ select id from tx_people where who = p_who $f$;
create function pg_temp.ev(p text) returns uuid language sql as $f$
  select case p when 'e1' then '49430000-0000-4000-b130-0000000000e1'::uuid when 'e2' then '49430000-0000-4000-b130-0000000000e2'::uuid
                when 'e3' then '49430000-0000-4000-b130-0000000000e3'::uuid end $f$;
create function pg_temp.host(p text) returns text language sql as $f$ select 'event:' || pg_temp.ev(p)::text || ':host' $f$;
create function pg_temp.utopic(p text) returns text language sql as $f$ select 'user:' || pg_temp.uid(p)::text $f$;
create function pg_temp.sent() returns setof realtime.messages language sql as $f$
  select m.* from realtime.messages m
   where (m.topic like 'event:49430000-0000-4000-b130-%' or m.topic like 'user:49430000-0000-4000-b130-%')
     and m.event in ('order_changed', 'ticket_changed', 'pass_changed')
   order by m.inserted_at, m.ctid $f$;
create function pg_temp.nsent() returns bigint language sql as $f$ select count(*) from pg_temp.sent() $f$;
create function pg_temp.log() returns text language sql as $f$
  select coalesce(string_agg(s.event || '@' || s.topic || '=' || (s.payload->>'op'), ',' order by s.event, s.topic, s.payload->>'op'), '') from pg_temp.sent() s $f$;
create function pg_temp.keys(p jsonb) returns text language sql as $f$
  select string_agg(k, ',' order by k) from jsonb_object_keys(p) k $f$;
-- A new transaction as far as the broadcast is concerned: forget what was sent and every switch.
create function pg_temp.fresh() returns void language sql as $f$
  delete from realtime.messages m where m.topic like 'event:49430000-0000-4000-b130-%' or m.topic like 'user:49430000-0000-4000-b130-%';
  select set_config('mingla.orders_broadcast_seen', '', true), set_config('mingla.orders_broadcast_count', '', true),
         set_config('mingla.orders_broadcast', '', true), set_config('mingla.orders_broadcast_flag', '', true);
$f$;
-- "event@topic=op" lines, expected, in pg_temp.log() order.
create function pg_temp.want(variadic p text[]) returns text language sql as $f$
  select string_agg(x, ',' order by split_part(x, '@', 1), split_part(split_part(x, '@', 2), '=', 1), split_part(x, '=', 2)) from unnest(p) x $f$;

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

-- Fixtures (quiet). Brand b1 (owner) with team: admin (brand_admin), scanner, venue (venue_staff),
-- pending (finance_manager, never accepted), removed (event_manager, removed). Brand b2 (other).
-- e1, e2 (deleted later) on b1; e3 on b2.
select set_config('mingla.orders_broadcast', 'off', true);
insert into auth.users (id, email) select id, email from tx_people;
insert into public.creator_accounts (id, email) select id, email from tx_people where who in ('owner', 'other') on conflict (id) do nothing;
insert into public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency) values
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('owner'), 'Lantern Room b130o', 'lantern-b130o-1', 'stripe', 'GB', 'GBP', 'GBP'),
  ('49430000-0000-4000-b130-0000000000b2', pg_temp.uid('other'), 'Other Room b130o', 'other-b130o-2', 'stripe', 'GB', 'GBP', 'GBP');
insert into public.brand_team_members (brand_id, user_id, role, accepted_at, removed_at) values
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('admin'), 'brand_admin', now(), null),
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('scanner'), 'scanner', now(), null),
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('venue'), 'venue_staff', now(), null),
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('pending'), 'finance_manager', null, null),
  ('49430000-0000-4000-b130-0000000000b1', pg_temp.uid('removed'), 'event_manager', now(), now());
insert into public.events (id, brand_id, title, slug, status, currency) values
  (pg_temp.ev('e1'), '49430000-0000-4000-b130-0000000000b1', 'E1 b130o', 'e1-b130o', 'ended', 'GBP'),
  (pg_temp.ev('e2'), '49430000-0000-4000-b130-0000000000b1', 'E2 b130o', 'e2-b130o', 'ended', 'GBP'),
  (pg_temp.ev('e3'), '49430000-0000-4000-b130-0000000000b2', 'E3 b130o', 'e3-b130o', 'ended', 'GBP');
insert into public.ticket_types (id, event_id, name, price_cents) values
  ('49430000-0000-4000-b130-0000000000f1', pg_temp.ev('e1'), 'General', 1000),
  ('49430000-0000-4000-b130-0000000000f3', pg_temp.ev('e3'), 'General', 1000);
select set_config('mingla.orders_broadcast', '', true);

-- ───────────────────────────── SHAPE ─────────────────────────────
do $t$
declare a realtime.messages; b realtime.messages; v_o uuid := '49430000-0000-4000-b130-0000000000a0';
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    perform pg_temp.chk('SHAPE', 'this stack''s realtime.send is the pinned production one',
      md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))), 'f8a348d03258ab91cfe163840e9f3d2f');
  else
    perform pg_temp.chk('SHAPE', 'no realtime.send on this stack (bare CI): the byte copy stands in', 'n/a', 'n/a');
  end if;
  perform pg_temp.fresh();
  insert into public.orders (id, event_id, buyer_user_id, total_cents, currency, payment_status, source)
  values (v_o, pg_temp.ev('e1'), pg_temp.uid('buyer'), 1000, 'GBP', 'paid', 'legacy');
  select * into a from pg_temp.sent() s where s.topic = pg_temp.host('e1');
  perform pg_temp.chk('SHAPE', 'realtime.topic is set like realtime.send (the last topic sent)',
    (current_setting('realtime.topic', true) in (pg_temp.host('e1'), pg_temp.utopic('buyer')))::text, 'true');
  perform pg_temp.prod_send(a.payload - 'id', 'order_changed', pg_temp.host('e1'), true);
  select * into b from realtime.messages m where m.topic = pg_temp.host('e1') and m.id <> a.id;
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
declare v jsonb; v_o uuid := '49430000-0000-4000-b130-0000000000a1'; v_t uuid := '49430000-0000-4000-b130-0000000000c1';
  v_t2 uuid := '49430000-0000-4000-b130-0000000000c2'; v_r uuid := '49430000-0000-4000-b130-0000000000d1'; v_n bigint;
begin
  perform pg_temp.chk('TRIG', 'nine statement-level triggers with transition tables',
    (select string_agg(t.tgname || ':' || (t.tgtype & 1)::text || ':' || (t.tgoldtable is not null)::text || (t.tgnewtable is not null)::text, ',' order by t.tgname)
       from pg_trigger t where t.tgname like 'orders\_broadcast\_%' and not t.tgisinternal),
    'orders_broadcast_orders_del:0:truefalse,orders_broadcast_orders_ins:0:falsetrue,orders_broadcast_orders_upd:0:truetrue,'
    || 'orders_broadcast_passes_del:0:truefalse,orders_broadcast_passes_ins:0:falsetrue,orders_broadcast_passes_upd:0:truetrue,'
    || 'orders_broadcast_tickets_del:0:truefalse,orders_broadcast_tickets_ins:0:falsetrue,orders_broadcast_tickets_upd:0:truetrue');
  perform pg_temp.chk('TRIG', 'on the right tables',
    (select string_agg(distinct c.relname, ',' order by c.relname) from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname like 'orders\_broadcast\_%'),
    'event_rsvps,orders,tickets');

  -- An order: its buyer and its event's team. (No buyer email: an email the account has not proved
  -- moves the order to purchased_by_user_id, #4063, and the buyer topic follows buyer_user_id.)
  perform pg_temp.fresh();
  insert into public.orders (id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone, total_cents, currency, payment_status, source)
  values (v_o, pg_temp.ev('e1'), pg_temp.uid('buyer'), null, 'Secret Buyer', '+15550001234', 4321, 'GBP', 'paid', 'legacy');
  perform pg_temp.chk('TRIG', 'an order insert: order_changed created to the buyer and to event:e1:host',
    pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=created', 'order_changed@' || pg_temp.utopic('buyer') || '=created'));
  select payload into v from pg_temp.sent() s where s.topic = pg_temp.host('e1');
  perform pg_temp.chk('TRIG', 'order payload keys are exactly event_id, id, op, order_id', pg_temp.keys(v), 'event_id,id,op,order_id');
  perform pg_temp.chk('TRIG', 'order payload names the order and its event', (v->>'order_id') || '/' || (v->>'event_id'), v_o::text || '/' || pg_temp.ev('e1')::text);
  perform pg_temp.chk('TRIG', 'no payload carries an amount, email, name, phone or the buyer''s id',
    (select bool_or(s.payload::text ~ '4321|b130o@|Secret|5550001234|GBP' or s.payload::text like '%' || pg_temp.uid('buyer')::text || '%') from pg_temp.sent() s)::text, 'false');
  perform pg_temp.chk('TRIG', 'every row is a private broadcast', (select bool_and(private and extension = 'broadcast')::text from pg_temp.sent()), 'true');

  perform pg_temp.fresh();
  update public.orders set payment_status = 'refunded', refunded_amount_cents = 4321 where id = v_o;
  perform pg_temp.chk('TRIG', 'an order update (a refund): updated to both',
    pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=updated', 'order_changed@' || pg_temp.utopic('buyer') || '=updated'));

  perform pg_temp.fresh();
  update public.orders set buyer_user_id = pg_temp.uid('buyer2') where id = v_o;
  perform pg_temp.chk('TRIG', 'a buyer change: deleted to the old buyer, created to the new, updated to the host',
    pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=updated', 'order_changed@' || pg_temp.utopic('buyer') || '=deleted',
                                'order_changed@' || pg_temp.utopic('buyer2') || '=created'));
  update public.orders set buyer_user_id = pg_temp.uid('buyer') where id = v_o;

  -- Tickets: no holder -> the order's buyer; a holder -> the holder only.
  perform pg_temp.fresh();
  insert into public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status) values
    (v_t, v_o, '49430000-0000-4000-b130-0000000000f1', pg_temp.ev('e1'), 'qr-b130o-1', 'valid'),
    (v_t2, v_o, '49430000-0000-4000-b130-0000000000f1', pg_temp.ev('e1'), 'qr-b130o-2', 'valid');
  perform pg_temp.chk('TRIG', 'two tickets in one statement: two ticket_changed to the buyer, nothing to the host',
    pg_temp.log(), pg_temp.want('ticket_changed@' || pg_temp.utopic('buyer') || '=created', 'ticket_changed@' || pg_temp.utopic('buyer') || '=created'));
  select payload into v from pg_temp.sent() s limit 1;
  perform pg_temp.chk('TRIG', 'ticket payload keys are exactly event_id, id, op, order_id, ticket_id', pg_temp.keys(v), 'event_id,id,op,order_id,ticket_id');

  perform pg_temp.fresh();
  update public.tickets set holder_user_id = pg_temp.uid('holder'), holder_name = 'Secret Holder', holder_email = 'holder.secret@example.test' where id = v_t;
  perform pg_temp.chk('TRIG', 'a ticket handed to a holder: deleted to the buyer, created to the holder',
    pg_temp.log(), pg_temp.want('ticket_changed@' || pg_temp.utopic('buyer') || '=deleted', 'ticket_changed@' || pg_temp.utopic('holder') || '=created'));
  perform pg_temp.chk('TRIG', 'no holder name, email or id in the payloads',
    (select bool_or(s.payload::text ~ 'Secret|secret' or s.payload::text like '%' || pg_temp.uid('holder')::text || '%') from pg_temp.sent() s)::text, 'false');

  perform pg_temp.fresh();
  update public.tickets set status = 'used', used_at = now() where id = v_t;
  perform pg_temp.chk('TRIG', 'a check-in of a held ticket: updated to the holder only',
    pg_temp.log(), pg_temp.want('ticket_changed@' || pg_temp.utopic('holder') || '=updated'));

  perform pg_temp.fresh();
  delete from public.tickets where id = v_t2;
  perform pg_temp.chk('TRIG', 'a ticket delete: deleted to the buyer', pg_temp.log(), pg_temp.want('ticket_changed@' || pg_temp.utopic('buyer') || '=deleted'));

  -- Passes (RSVPs).
  perform pg_temp.fresh();
  insert into public.event_rsvps (id, event_id, user_id, guest_name, rsvp_status) values (v_r, pg_temp.ev('e1'), pg_temp.uid('buyer'), 'Secret Guest', 'going');
  perform pg_temp.chk('TRIG', 'a pass: pass_changed created to its person', pg_temp.log(), pg_temp.want('pass_changed@' || pg_temp.utopic('buyer') || '=created'));
  select payload into v from pg_temp.sent() s limit 1;
  perform pg_temp.chk('TRIG', 'pass payload keys are exactly event_id, id, op, rsvp_id', pg_temp.keys(v), 'event_id,id,op,rsvp_id');
  perform pg_temp.fresh();
  update public.event_rsvps set rsvp_status = 'not_going' where id = v_r;
  delete from public.event_rsvps where id = v_r;
  perform pg_temp.chk('TRIG', 'pass update then delete in one transaction: one message (the first)',
    pg_temp.log(), pg_temp.want('pass_changed@' || pg_temp.utopic('buyer') || '=updated'));
  perform pg_temp.fresh();
  insert into public.event_rsvps (event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status) values (pg_temp.ev('e1'), null, 'Walk-in', 'walkin.b130o@example.test', '+15550009999', 'going');
  perform pg_temp.chk('TRIG', 'a guest RSVP with no person tells nobody', pg_temp.nsent()::text, '0');

  -- An order moved to another event, then deleted.
  perform pg_temp.fresh();
  delete from public.tickets where order_id = v_o;
  perform pg_temp.fresh();
  update public.orders set event_id = pg_temp.ev('e3') where id = v_o;
  perform pg_temp.chk('TRIG', 'an order moved to e3: deleted to e1''s team, created to e3''s, updated to the buyer',
    pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=deleted', 'order_changed@' || pg_temp.host('e3') || '=created',
                                'order_changed@' || pg_temp.utopic('buyer') || '=updated'));
  perform pg_temp.fresh();
  delete from public.orders where id = v_o;
  perform pg_temp.chk('TRIG', 'an order delete: deleted to both', pg_temp.log(),
    pg_temp.want('order_changed@' || pg_temp.host('e3') || '=deleted', 'order_changed@' || pg_temp.utopic('buyer') || '=deleted'));

  -- A guest order (no buyer account): the team only.
  perform pg_temp.fresh();
  insert into public.orders (event_id, buyer_user_id, buyer_email, total_cents, currency, payment_status, source)
  values (pg_temp.ev('e1'), null, 'guest.b130o@example.test', 1000, 'GBP', 'paid', 'legacy');
  perform pg_temp.chk('TRIG', 'a guest order: the event team only', pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=created'));

  -- Three orders in one statement.
  perform pg_temp.fresh();
  insert into public.orders (event_id, buyer_user_id, total_cents, currency, payment_status, source)
  select pg_temp.ev('e1'), pg_temp.uid('buyer'), 1000, 'GBP', 'paid', 'legacy' from generate_series(1, 3);
  perform pg_temp.chk('TRIG', 'three orders in one statement: three to the host, three to the buyer',
    (select count(*) filter (where topic = pg_temp.host('e1')) || '/' || count(*) filter (where topic = pg_temp.utopic('buyer')) from pg_temp.sent()), '3/3');
  perform pg_temp.fresh();
  update public.orders set at_risk = at_risk where false;
  perform pg_temp.chk('TRIG', 'an UPDATE that touches no row sends nothing', pg_temp.nsent()::text, '0');
end;
$t$;

-- ───────────────────────────── DEDUP ─────────────────────────────
do $t$
declare v_o uuid := '49430000-0000-4000-b130-0000000000a2';
begin
  perform pg_temp.fresh();
  insert into public.orders (id, event_id, buyer_user_id, total_cents, currency, payment_status, source)
  values (v_o, pg_temp.ev('e1'), pg_temp.uid('buyer'), 1000, 'GBP', 'pending', 'legacy');
  update public.orders set payment_status = 'paid' where id = v_o;
  update public.orders set confirmed_at = now() where id = v_o;
  update public.orders set notification_status = 'sent' where id = v_o;
  perform pg_temp.chk('DEDUP', 'insert + three updates of one order in one transaction: one message per topic',
    pg_temp.log(), pg_temp.want('order_changed@' || pg_temp.host('e1') || '=created', 'order_changed@' || pg_temp.utopic('buyer') || '=created'));
  perform pg_temp.chk('DEDUP', 'the transaction has counted two', current_setting('mingla.orders_broadcast_count', true), '2');
  -- Cap: 998 already sent in this transaction, then a statement that wants four.
  perform pg_temp.fresh();
  perform set_config('mingla.orders_broadcast_count', '998', true);
  insert into public.orders (event_id, buyer_user_id, total_cents, currency, payment_status, source)
  select pg_temp.ev('e1'), pg_temp.uid('buyer'), 1000, 'GBP', 'paid', 'legacy' from generate_series(1, 2);
  perform pg_temp.chk('DEDUP', 'at most 1000 per transaction: 2 of the 4 wanted are sent', pg_temp.nsent()::text, '2');
  perform pg_temp.chk('DEDUP', 'and the rest of the transaction is quiet', current_setting('mingla.orders_broadcast', true), 'off');
  update public.orders set at_risk = true where id = v_o;
  perform pg_temp.chk('DEDUP', 'a later change in it sends nothing', pg_temp.nsent()::text, '2');
end;
$t$;

-- ───────────────────────────── QUIET ─────────────────────────────
do $t$
declare v_o uuid := '49430000-0000-4000-b130-0000000000a2';
begin
  perform pg_temp.fresh();
  perform set_config('mingla.orders_broadcast', 'off', true);
  update public.orders set at_risk = false where id = v_o;
  insert into public.event_rsvps (event_id, user_id, guest_name, rsvp_status) values (pg_temp.ev('e1'), pg_temp.uid('buyer2'), 'Quiet', 'going');
  perform pg_temp.chk('QUIET', 'mingla.orders_broadcast = off: a bulk job sends nothing', pg_temp.nsent()::text, '0');

  perform pg_temp.fresh();
  update public.feature_flags set is_enabled = false where flag_key = 'realtime_broadcast_orders';
  update public.orders set at_risk = true where id = v_o;
  perform pg_temp.chk('QUIET', 'flag false: an order change sends nothing', pg_temp.nsent()::text, '0');
  perform pg_temp.chk('QUIET', 'the flag is cached for the transaction', current_setting('mingla.orders_broadcast_flag', true), 'off');
  update public.feature_flags set is_enabled = true where flag_key = 'realtime_broadcast_orders';
  update public.orders set at_risk = false where id = v_o;
  perform pg_temp.chk('QUIET', 'flag read once per transaction (turned on mid-transaction: still off)', pg_temp.nsent()::text, '0');
  perform pg_temp.fresh();
  update public.orders set at_risk = true where id = v_o;
  perform pg_temp.chk('QUIET', 'flag true in a new transaction: it sends', pg_temp.nsent()::text, '2');
end;
$t$;

-- ───────────────────────────── SAFE ─────────────────────────────
create sequence pg_temp.b130_attempts;
grant usage, select on sequence pg_temp.b130_attempts to public;
create function pg_temp.b130_break() returns trigger language plpgsql as $f$
begin
  perform nextval('pg_temp.b130_attempts');
  raise exception 'realtime is down' using errcode = '08006';
end $f$;
create trigger b130_break before insert on realtime.messages for each statement execute function pg_temp.b130_break();

do $t$
declare v_o uuid := '49430000-0000-4000-b130-0000000000a3';
begin
  perform pg_temp.fresh();
  -- Only this group's sends are counted (the chat and notification groups have their own switch).
  perform set_config('mingla.chat_broadcast', 'off', true), set_config('mingla.notifications_broadcast', 'off', true), set_config('mingla.door_broadcast', 'off', true);
  insert into public.orders (id, event_id, buyer_user_id, total_cents, currency, payment_status, source)
  values (v_o, pg_temp.ev('e1'), pg_temp.uid('buyer'), 1000, 'GBP', 'paid', 'legacy');
  perform pg_temp.chk('SAFE', 'a failing broadcast does not abort the order insert', (select count(*)::text from public.orders where id = v_o), '1');
  insert into public.tickets (order_id, ticket_type_id, event_id, qr_code, status)
  values (v_o, '49430000-0000-4000-b130-0000000000f1', pg_temp.ev('e1'), 'qr-b130o-safe', 'valid');
  update public.orders set payment_status = 'refunded' where id = v_o;
  insert into public.event_rsvps (event_id, user_id, guest_name, rsvp_status) values (pg_temp.ev('e1'), pg_temp.uid('holder'), 'Safe', 'going');
  perform pg_temp.chk('SAFE', 'nor the ticket, the refund update or the pass',
    (select count(*) from public.tickets where order_id = v_o)::text || '/' || (select payment_status from public.orders where id = v_o) || '/' ||
    (select count(*) from public.event_rsvps where user_id = pg_temp.uid('holder'))::text, '1/refunded/1');
  perform pg_temp.chk('SAFE', 'after the first failure the transaction never tries again', currval('pg_temp.b130_attempts')::text, '1');
  perform pg_temp.chk('SAFE', 'the skip is transaction-local', current_setting('mingla.orders_broadcast', true), 'off');
  perform set_config('mingla.chat_broadcast', '', true), set_config('mingla.notifications_broadcast', '', true), set_config('mingla.door_broadcast', '', true);
end;
$t$;
drop trigger b130_break on realtime.messages;

-- ───────────────────────────── CONF ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('CONF', 'senders and triggers: SECURITY DEFINER, empty search_path, lock_timeout 50ms',
    (select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'orders\_broadcast\_%'
       and p.prosecdef and p.proconfig @> array['lock_timeout=50ms', 'search_path=""']),
    'orders_broadcast_emit,orders_broadcast_enabled,orders_broadcast_orders,orders_broadcast_passes,orders_broadcast_tickets');
  perform pg_temp.chk('CONF', 'the message builder is a pure function with an empty search_path',
    (select p.provolatile::text || '/' || array_to_string(p.proconfig, ';') from pg_proc p where p.oid = 'public.orders_broadcast_messages(text,jsonb,jsonb)'::regprocedure),
    'i/search_path=""');
  perform pg_temp.chk('CONF', 'clients cannot call any orders_broadcast_ function',
    (select bool_or(has_function_privilege(r, p.oid, 'execute'))::text
       from pg_proc p cross join unnest(array['anon', 'authenticated']) r
      where p.pronamespace = 'public'::regnamespace and p.proname like 'orders\_broadcast\_%'), 'false');
  perform pg_temp.chk('CONF', 'no trigger function takes a row lock or a table lock, or reads events or brands (checkout lock order untouched)',
    (select bool_or(pg_get_functiondef(p.oid) ~* '(for\s+(update|share|no\s+key\s+update|key\s+share))|public\.events\M|public\.brands\M|\mlock\s+table')::text
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'orders\_broadcast\_%'), 'false');
  perform pg_temp.chk('CONF', 'the only tables any of them reads: feature_flags and orders (the buyer of a ticket without a holder)',
    (select string_agg(distinct m[1], ',' order by m[1]) from pg_proc p, regexp_matches(pg_get_functiondef(p.oid), 'public\.([a-z_]+)', 'g') m
      where p.pronamespace = 'public'::regnamespace and p.proname like 'orders\_broadcast\_%'
        and m[1] not like 'orders\_broadcast\_%'),
    'feature_flags,orders');
  perform pg_temp.chk('CONF', 'the topic check: definer, empty search_path, authenticated only',
    (select p.prosecdef::text || '/' || array_to_string(p.proconfig, ';') || '/'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '/' || has_function_privilege('anon', p.oid, 'execute')::text
       from pg_proc p where p.oid = 'public.realtime_event_host_topic_can_receive(text)'::regprocedure),
    'true/search_path=""/true/false');
  perform pg_temp.chk('CONF', 'the access-check RPC: definer, empty search_path, authenticated only',
    (select p.prosecdef::text || '/' || array_to_string(p.proconfig, ';') || '/'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '/' || has_function_privilege('anon', p.oid, 'execute')::text
       from pg_proc p where p.oid = 'public.realtime_event_host_topics_for_caller(uuid[])'::regprocedure),
    'true/search_path=""/true/false');
end;
$t$;

-- ───────────────────────────── POL ─────────────────────────────
select set_config('mingla.orders_broadcast', 'off', true);
update public.events set deleted_at = now() where id = '49430000-0000-4000-b130-0000000000e2';
select set_config('mingla.orders_broadcast', '', true);
delete from realtime.messages m where m.topic like 'event:%' or m.topic like 'user:%' or m.topic like 'conv:%' or m.topic like 'typing:%';
insert into realtime.messages (topic, extension, payload, event, private)
select 'event:49430000-0000-4000-b130-0000000000e1:host', 'broadcast', '{"order_id":"x"}'::jsonb, 'order_changed', true
union all select 'event:49430000-0000-4000-b130-0000000000e1:host', 'presence', '{}', 'presence', true
union all select 'event:49430000-0000-4000-b130-0000000000e2:host', 'broadcast', '{}', 'order_changed', true
union all select 'event:49430000-0000-4000-b130-0000000000e3:host', 'broadcast', '{}', 'order_changed', true
union all select 'event:49430000-0000-4000-B130-0000000000E1:host', 'broadcast', '{}', 'order_changed', true
union all select 'event:49430000-0000-4000-b130-0000000000e1:hostx', 'broadcast', '{}', 'order_changed', true
union all select 'event:49430000-0000-4000-b130-0000000000e1', 'broadcast', '{}', 'order_changed', true
union all select 'event:49430000-0000-4000-b130-0000000000e1:host,49430000-0000-4000-b130-0000000000e3', 'broadcast', '{}', 'order_changed', true
union all select 'xevent:49430000-0000-4000-b130-0000000000e1:host', 'broadcast', '{}', 'order_changed', true
union all select 'event::host', 'broadcast', '{}', 'order_changed', true
union all select 'user:49430000-0000-4000-b130-000000000008', 'broadcast', '{}', 'order_changed', true;

do $t$
declare
  v_e1 text := 'event:49430000-0000-4000-b130-0000000000e1:host';
  v_q text := format('select count(*)::text from realtime.messages where topic = %L', 'event:49430000-0000-4000-b130-0000000000e1:host');
  v_all text := 'select coalesce(string_agg(topic || ''/'' || extension, '','' order by topic, extension), ''-'') from realtime.messages where topic like ''%b130%'' or topic like ''%B130%'' or topic = ''event::host''';
  v_ins text := 'insert into realtime.messages (topic, extension, payload, event, private) values (%L, %L, ''{}'', %L, true) returning topic';
  v_rpc text := 'select array_to_string(public.realtime_event_host_topics_for_caller(array[''49430000-0000-4000-b130-0000000000e1'', ''49430000-0000-4000-b130-0000000000e2'', ''49430000-0000-4000-b130-0000000000e3'', ''49430000-0000-4000-b130-0000000000ff'']::uuid[]), '','')';
begin
  perform pg_temp.chk('POL', 'the policy: SELECT to authenticated only',
    (select cmd || '/' || roles::text from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = 'event_host_topic_team_can_receive'),
    'SELECT/{authenticated}');
  perform pg_temp.chk('POL', 'RLS is on for realtime.messages', (select relrowsecurity::text from pg_class where oid = 'realtime.messages'::regclass), 'true');
  perform pg_temp.chk('POL', 'the brand owner receives event:e1:host broadcasts (not presence)', pg_temp.as_('owner', v_q), '1');
  perform pg_temp.chk('POL', 'an accepted brand_admin receives', pg_temp.as_('admin', v_q), '1');
  perform pg_temp.chk('POL', 'an accepted scanner receives (scanners read orders)', pg_temp.as_('scanner', v_q), '1');
  perform pg_temp.chk('POL', 'venue staff (no order access) cannot', pg_temp.as_('venue', v_q), '0');
  perform pg_temp.chk('POL', 'a pending invite cannot', pg_temp.as_('pending', v_q), '0');
  perform pg_temp.chk('POL', 'a removed member cannot', pg_temp.as_('removed', v_q), '0');
  perform pg_temp.chk('POL', 'another brand''s owner cannot', pg_temp.as_('other', v_q), '0');
  perform pg_temp.chk('POL', 'a buyer cannot', pg_temp.as_('buyer', v_q), '0');
  perform pg_temp.chk('POL', 'anon cannot', pg_temp.as_(null, v_q), '0');
  perform pg_temp.chk('POL', 'it matches the orders read for staff: venue staff, the pending invite and the removed member cannot read the brand''s orders, the scanner can',
    pg_temp.as_('venue', 'select public.biz_is_brand_member_for_read(''49430000-0000-4000-b130-0000000000b1'', auth.uid())::text') || '/' ||
    pg_temp.as_('pending', 'select public.biz_is_brand_member_for_read(''49430000-0000-4000-b130-0000000000b1'', auth.uid())::text') || '/' ||
    pg_temp.as_('removed', 'select public.biz_is_brand_member_for_read(''49430000-0000-4000-b130-0000000000b1'', auth.uid())::text') || '/' ||
    pg_temp.as_('scanner', 'select public.biz_is_brand_member_for_read(''49430000-0000-4000-b130-0000000000b1'', auth.uid())::text'), 'false/false/false/true');
  perform pg_temp.chk('POL', 'the owner sees exactly e1 (no deleted e2, no other brand''s e3, no upper-case, suffix, bare, list or prefixed topic, no user: topic)',
    pg_temp.as_('owner', v_all), v_e1 || '/broadcast');
  perform pg_temp.chk('POL', 'the other brand''s owner sees exactly e3', pg_temp.as_('other', v_all), 'event:49430000-0000-4000-b130-0000000000e3:host/broadcast');
  perform pg_temp.chk('POL', 'the buyer sees only their own user topic', pg_temp.as_('buyer', v_all), 'user:49430000-0000-4000-b130-000000000008/broadcast');
  perform pg_temp.chk('POL', 'anon sees nothing', pg_temp.as_(null, v_all), '-');
  -- No client writes event:<id>:host: Realtime checks a write once per socket, so it has no INSERT policy.
  perform pg_temp.chk('POL', 'no one may write event:e1:host: owner (event-less join write, order_changed, presence), admin, anon',
    left(pg_temp.as_('owner', format('insert into realtime.messages (topic, extension, private) values (%L, ''broadcast'', true) returning topic', v_e1)), 10) || '|' ||
    left(pg_temp.as_('owner', format(v_ins, v_e1, 'broadcast', 'order_changed')), 10) || '|' ||
    left(pg_temp.as_('owner', format(v_ins, v_e1, 'presence', null)), 10) || '|' ||
    left(pg_temp.as_('admin', format(v_ins, v_e1, 'broadcast', 'order_changed')), 10) || '|' ||
    left(pg_temp.as_(null, format(v_ins, v_e1, 'broadcast', 'order_changed')), 10), 'ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:|ERR:42501:');
  perform pg_temp.chk('POL', 'the buyer cannot write their own user topic either',
    left(pg_temp.as_('buyer', format(v_ins, 'user:49430000-0000-4000-b130-000000000008', 'broadcast', 'order_changed')), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'the only INSERT policy on realtime.messages is still the typing one',
    (select string_agg(policyname, ',') from pg_policies where schemaname = 'realtime' and tablename = 'messages' and cmd in ('INSERT', 'ALL', 'UPDATE')),
    'typing_topic_participant_can_send');
  perform pg_temp.chk('POL', 'the B13 user-topic and conv-topic policies are unchanged',
    (select string_agg(policyname || '=' || replace(qual, 'auth.uid()', 'uid()'), ' ; ' order by policyname) from pg_policies
      where schemaname = 'realtime' and tablename = 'messages' and policyname in ('user_topic_owner_can_receive', 'conv_topic_participant_can_receive')),
    'conv_topic_participant_can_receive=((extension = ANY (ARRAY[''broadcast''::text, ''presence''::text])) AND realtime_conv_topic_is_participant(topic)) ; '
    || 'user_topic_owner_can_receive=((extension = ''broadcast''::text) AND (topic = (''user:''::text || (( SELECT uid() AS uid))::text)))');
  -- The access check the Host app asks before joining.
  perform pg_temp.chk('POL', 'RPC: the owner may hear e1 only (not the deleted e2, not e3, not an unknown id)', pg_temp.as_('owner', v_rpc), '49430000-0000-4000-b130-0000000000e1');
  perform pg_temp.chk('POL', 'RPC: the scanner e1; venue staff, the pending invite, the removed member and the buyer nothing',
    pg_temp.as_('scanner', v_rpc) || '|' || pg_temp.as_('venue', v_rpc) || '|' || pg_temp.as_('pending', v_rpc) || '|' ||
    pg_temp.as_('removed', v_rpc) || '|' || pg_temp.as_('buyer', v_rpc),
    '49430000-0000-4000-b130-0000000000e1||||');
  perform pg_temp.chk('POL', 'RPC: the other owner e3', pg_temp.as_('other', v_rpc), '49430000-0000-4000-b130-0000000000e3');
  perform pg_temp.chk('POL', 'RPC: anon cannot call it', left(pg_temp.as_(null, v_rpc), 10), 'ERR:42501:');
  perform pg_temp.chk('POL', 'RPC: at most 100 ids are checked',
    pg_temp.as_('owner', 'select array_length(public.realtime_event_host_topics_for_caller(array_fill(''49430000-0000-4000-b130-0000000000e1''::uuid, array[100]) || ''49430000-0000-4000-b130-0000000000e1''::uuid), 1)::text'), '100');
end;
$t$;

-- ───────────────────────────── FLAG ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('FLAG', 'the kill switch exists and is on',
    (select is_enabled::text from public.feature_flags where flag_key = 'realtime_broadcast_orders'), 'true');
  perform pg_temp.chk('FLAG', 'signed-in apps can read it',
    pg_temp.as_('buyer', 'select is_enabled::text from public.feature_flags where flag_key = ''realtime_broadcast_orders'''), 'true');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 80 then raise exception 'ISSUE-4943 B13O FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4943 B13O FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4943 B13O PASS: % checks', v_n;
end;
$t$;

rollback;

-- Remove the committed money fixtures quietly, the messages they sent, and the stand-in Realtime
-- objects this suite created (nothing when Realtime is real).
do $c$
begin
  perform set_config('mingla.orders_broadcast', 'off', true);
  perform set_config('session_replication_role', 'replica', true);
  delete from public.tickets where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.refund_line_items where refund_id in (select r.id from public.refunds r join public.orders o on o.id = r.order_id where o.event_id in (t_b130.id('free'), t_b130.id('paid')));
  delete from public.refunds where order_id in (select id from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid')));
  delete from public.order_line_items where order_id in (select id from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid')));
  delete from public.orders where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.ticket_checkout_sessions where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.ticket_types where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.event_dates where event_id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.events where id in (t_b130.id('free'), t_b130.id('paid'));
  delete from public.brands where id = t_b130.id('brand');
  delete from public.creator_accounts where id = t_b130.id('owner');
  delete from auth.users where id in (t_b130.id('owner'), t_b130.id('buyer'));
  delete from realtime.messages m where m.topic like '%49430000-0000-4000-b130-%';
end
$c$;
drop schema t_b130 cascade;
do $s$
begin
  if (select stubbed from pg_temp.b130_stub) then
    drop policy if exists "conv_topic_participant_can_receive" on realtime.messages;
    drop policy if exists "typing_topic_participant_can_send" on realtime.messages;
    drop policy if exists "user_topic_owner_can_receive" on realtime.messages;
    drop policy if exists "event_host_topic_team_can_receive" on realtime.messages;
    drop table realtime.messages;
  end if;
end
$s$;
