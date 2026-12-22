\set ON_ERROR_STOP on
-- #4943 checkout lock modes: real multi-session PostgreSQL 17 regression.
--
-- Checkout locked events FOR UPDATE then brands FOR UPDATE. Every foreign-key
-- insert that references a brand or an event takes FOR KEY SHARE on it, and
-- FOR UPDATE conflicts with FOR KEY SHARE. Background writers reach the brand
-- first and the event second, so they deadlocked with checkout (Cycle A, and the
-- longer chains through the tuple-lock queue, Cycle B).
-- 20290228004943 changes the modes to events FOR NO KEY UPDATE and brands
-- FOR SHARE. This suite runs every scenario twice in real concurrent sessions
-- (dblink loopback connections):
--   1. with the pre-#4943 bodies (issue_4943_pre_lock_bodies.fixture.sql), to
--      prove each scenario really reproduces the deadlock or the wait, and
--   2. with the migration's bodies, to prove the deadlock is gone while every
--      writer that must wait for a checkout still waits.
--
--   SC-1  Cycle A against (i) the access decision, (ii) create_session and
--         (iii) finalize, for each background path: (a) a consent_records
--         insert carrying brand_id and event_id, (b) a brand_person_source_links
--         insert firing issue_0873_emit_roster_change, (c) a
--         guest_roster_change_events insert after a brand_people insert.
--         Old: 40P01 (or the roster row is lost). New: no 40P01, nothing lost,
--         and the checkout never waits.
--   SC-2  Owner transfer waits for an in-flight named checkout (55P03 under
--         lock_timeout), then raises ACTIVE_CHECKOUTS_BLOCK_OWNER_TRANSFER.
--   SC-3  Brand soft delete and an event UPDATE (bookings_closed) wait for an
--         in-flight checkout.
--   SC-4  Access-policy set_mode waits for an in-flight create_session, then
--         raises ACTIVE_CHECKOUTS_BLOCK_ACCESS_CHANGE; with no active
--         checkout it succeeds.
--   SC-5  Checkouts on one event still queue: two create_session calls for the
--         last unit give one session and one refusal; two finalizes on one
--         event serialise; two finalizes of one session mint one order.
--   SC-6  Parity: access decision, create_session and finalize give the same
--         results with the old and new bodies over a fixture matrix
--         (unrestricted, named allowed, named restricted, sign-in required,
--         stale snapshot, deleted brand, deleted event).
--   SC-7  create_session on two different events of one brand do not wait on
--         each other (old: the second times out on the brand lock).
--   EDGE  A brand soft-deleted while a checkout waits: the checkout waits,
--         then the access decision returns event_unavailable and
--         create_session raises checkout_restricted, the same with both
--         bodies. Cycle B: two checkouts on one event plus a consent insert
--         complete with no 40P01.
--
-- invariant issue_4943_checkout_lock_modes: checkout paths lock events FOR NO KEY UPDATE then brands FOR SHARE (order unchanged from #2101 A3.1). They never take FOR UPDATE on events or brands, never UPDATE brands, and never lock brand-before-event. Writers of events/brands keep FOR UPDATE / UPDATE and therefore still conflict.
--
-- FAILS ON REVERT: re-apply the pre-#4943 bodies and the "new" assertions see
-- 40P01, lost roster rows and SC-7 timeouts.
--
-- The fixtures must be COMMITTED so the other sessions see them. Every row is
-- removed at the end. The suite swaps the six function bodies to the old
-- version and back; the old phase runs with ON_ERROR_STOP off and the new
-- bodies are re-applied before any assertion, so a failure never leaves the
-- old bodies installed. Runs as supabase_admin (deadlock_timeout is superuser).
\getenv t4943_pw PGPASSWORD

CREATE SCHEMA t4943;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA t4943;
SELECT n.nspname AS t4943_dblink_schema
FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'dblink' \gset
SET search_path = public, :"t4943_dblink_schema";

CREATE TABLE t4943.ids AS
SELECT
  gen_random_uuid() AS owner_id,
  gen_random_uuid() AS buyer_id,
  gen_random_uuid() AS other_id,
  gen_random_uuid() AS brand_id,
  gen_random_uuid() AS brand_y,
  replace(gen_random_uuid()::text, '-', '') AS sfx,
  format('host=127.0.0.1 port=%s dbname=%s user=%s password=%s',
         current_setting('port'), current_database(), current_user,
         COALESCE(NULLIF(:'t4943_pw', ''), 'unused')) AS conn;

-- Every id this suite creates, for the cleanup at the end.
CREATE TABLE t4943.doomed(id uuid PRIMARY KEY);
-- Results of every scenario: mode is 'old' or 'new'.
CREATE TABLE t4943.results(mode text, scenario text, a_res text, b_res text,
  c_res text, a_state text, extra text, PRIMARY KEY (mode, scenario));
CREATE TABLE t4943.parity(mode text, scenario text, result text,
  PRIMARY KEY (mode, scenario));

-- Run one SQL text and report 'ok:<value>' or 'err:<sqlstate>:<message>'.
CREATE FUNCTION t4943.try(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE v text;
BEGIN
  EXECUTE p_sql INTO v;
  RETURN 'ok:' || COALESCE(v, '<null>');
EXCEPTION WHEN OTHERS THEN
  RETURN 'err:' || SQLSTATE || ':' || SQLERRM;
END;
$fn$;

CREATE FUNCTION t4943.pepper() RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT 'issue-4943-lock-order-pepper-0123456789abcdef'::text $$;

-- A published free event on the given brand (the #1014 free-publish lever, as
-- the #2150 suite builds one).
CREATE FUNCTION t4943.free_event(p_brand uuid, p_tag text, p_qty int,
  OUT o_event uuid, OUT o_tier uuid) LANGUAGE plpgsql AS $fn$
DECLARE i record;
BEGIN
  SELECT * INTO i FROM t4943.ids;
  o_event := gen_random_uuid();
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, created_by)
  VALUES (o_event, p_brand, 'Harmattan Club 4943 ' || p_tag,
          'h4943-' || p_tag || '-' || i.sfx, 'event', 'draft', 'draft', 'UTC', i.owner_id);
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (o_event, now() + interval '7 days', now() + interval '7 days 4 hours', 'UTC', true);
  INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, quantity_total,
    min_purchase_qty, available_online, available_in_person, display_order)
  VALUES (o_event, 'Free entry', 0, true, p_qty, 1, true, true, 0)
  RETURNING id INTO o_tier;
  PERFORM set_config('mingla.publish_free_only', 'on', true);
  UPDATE public.events SET status='scheduled', visibility='public', published_at=now()
   WHERE id=o_event;
  PERFORM set_config('mingla.publish_free_only', '', true);
  INSERT INTO t4943.doomed VALUES (o_event), (o_tier);
END;
$fn$;

-- SQL text: create_session for one free ticket.
CREATE FUNCTION t4943.cs_sql(p_event uuid, p_tier uuid, p_buyer uuid, p_key text)
RETURNS text LANGUAGE sql AS $fn$
  SELECT format(
    'SELECT public.biz_ticket_checkout_create_session(%L::uuid,%L::uuid,%L,%L,%L,false,%L::jsonb,%L,now()+interval ''15 minutes'',0,''auto'')::text',
    p_event, p_buyer, 'Lock Test Guest', 'h4943-guest@example.test', '+14155550143',
    jsonb_build_array(jsonb_build_object('ticketTypeId', p_tier, 'quantity', 1))::text,
    p_key);
$fn$;

CREATE FUNCTION t4943.fin_sql(p_session uuid) RETURNS text LANGUAGE sql AS $fn$
  SELECT format(
    'SELECT public.biz_ticket_checkout_finalize(%L::uuid,NULL,NULL,''free'',%L,NULL,NULL,false)::text',
    p_session, t4943.pepper());
$fn$;

CREATE FUNCTION t4943.ad_sql(p_event uuid, p_buyer uuid DEFAULT NULL) RETURNS text
LANGUAGE sql AS $fn$
  SELECT format('SELECT public.issue_2101_ticket_checkout_access_decision(%L::uuid,%L::uuid)',
                p_event, p_buyer);
$fn$;

-- A committed pending free session, created through the real RPC.
CREATE FUNCTION t4943.new_session(p_event uuid, p_tier uuid, p_buyer uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v text; v_id uuid;
BEGIN
  SELECT r INTO v FROM dblink('t4943_c',
    format('SELECT t4943.try(%L)', t4943.cs_sql(p_event, p_tier, p_buyer,
           'h4943-' || gen_random_uuid()::text))) AS t(r text);
  IF v NOT LIKE 'ok:%' THEN
    RAISE EXCEPTION 'FIXTURE BROKEN: create_session failed: %', v;
  END IF;
  v_id := (substr(v, 4)::jsonb->>'checkoutSessionId')::uuid;
  INSERT INTO t4943.doomed VALUES (v_id) ON CONFLICT DO NOTHING;
  RETURN v_id;
END;
$fn$;

-- Wait until a dblink connection's query is either waiting on a lock or done.
CREATE FUNCTION t4943.settle(p_conn text, p_pid int) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  FOR i IN 1..300 LOOP
    IF dblink_is_busy(p_conn) = 0 THEN RETURN 'done'; END IF;
    IF EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = p_pid AND NOT l.granted) THEN
      RETURN 'waiting';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  RETURN 'stuck';
END;
$fn$;

-- Backend pids, read once while the connections are idle.
CREATE TABLE t4943.pids(conn text PRIMARY KEY, pid int NOT NULL);
CREATE FUNCTION t4943.pid(p_conn text) RETURNS int LANGUAGE sql STABLE AS $fn$
  SELECT pid FROM t4943.pids WHERE conn = p_conn;
$fn$;

CREATE FUNCTION t4943.sync(p_conn text, p_sql text) RETURNS text LANGUAGE sql AS $fn$
  SELECT r FROM dblink(p_conn, format('SELECT t4943.try(%L)', p_sql)) AS t(r text);
$fn$;

CREATE FUNCTION t4943.fetch(p_conn text) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE v text;
BEGIN
  SELECT r INTO v FROM dblink_get_result(p_conn) AS t(r text);
  PERFORM * FROM dblink_get_result(p_conn) AS t(r text);
  RETURN v;
END;
$fn$;

-- Cycle A, pinned. B takes the brand KEY SHARE first (p_b1), checkout A runs
-- (p_a), and once A is waiting or done B asks for the event KEY SHARE (p_b2).
-- Old bodies: A holds the event FOR UPDATE and waits on the brand, B waits on
-- the event: a deadlock. New bodies: nothing conflicts, A never waits.
CREATE FUNCTION t4943.race(p_mode text, p_scenario text, p_a text, p_b1 text, p_b2 text)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v text; v_a text; v_b text; v_state text;
BEGIN
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  v := t4943.sync('t4943_b', p_b1);
  IF v NOT LIKE 'ok:%' THEN RAISE EXCEPTION '% setup step failed: %', p_scenario, v; END IF;
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  PERFORM dblink_send_query('t4943_a', format('SELECT t4943.try(%L)', p_a));
  v_state := t4943.settle('t4943_a', t4943.pid('t4943_a'));
  PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)', p_b2));
  v_b := t4943.fetch('t4943_b');
  PERFORM dblink_exec('t4943_b', 'COMMIT');
  v_a := t4943.fetch('t4943_a');
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, a_state)
  VALUES (p_mode, p_scenario, v_a, v_b, v_state);
END;
$fn$;

-- A writer W must wait for an in-flight checkout C: C runs and stays open, W
-- runs with lock_timeout 300ms (expect 55P03), C commits, W runs again.
CREATE FUNCTION t4943.writer_waits(p_mode text, p_scenario text, p_checkout text,
  p_writer_prep text, p_writer text) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v_c text; v_w1 text; v_w2 text;
BEGIN
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  v_c := t4943.sync('t4943_a', p_checkout);
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  IF p_writer_prep IS NOT NULL THEN PERFORM t4943.sync('t4943_b', p_writer_prep); END IF;
  PERFORM dblink_exec('t4943_b', 'SET LOCAL lock_timeout = ''300ms''');
  v_w1 := t4943.sync('t4943_b', p_writer);
  PERFORM dblink_exec('t4943_b', 'ROLLBACK');
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  IF p_writer_prep IS NOT NULL THEN PERFORM t4943.sync('t4943_b', p_writer_prep); END IF;
  v_w2 := t4943.sync('t4943_b', p_writer);
  PERFORM dblink_exec('t4943_b', 'ROLLBACK');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, c_res)
  VALUES (p_mode, p_scenario, v_c, v_w1, v_w2);
END;
$fn$;

-- ── Fixtures (committed) ─────────────────────────────────────────────────────
DO $fx$
DECLARE i record; f record;
BEGIN
  SELECT * INTO i FROM t4943.ids;
  INSERT INTO auth.users(id, email, confirmed_at) VALUES
    (i.owner_id, 'h4943-owner-' || i.sfx || '@example.test', now()),
    (i.buyer_id, 'h4943-buyer-' || i.sfx || '@example.test', now()),
    (i.other_id, 'h4943-other-' || i.sfx || '@example.test', now());
  INSERT INTO public.profiles(id, email, username, display_name, active, visibility_mode) VALUES
    (i.owner_id, 'h4943-owner-' || i.sfx || '@example.test', 'h4943o' || left(i.sfx, 12), 'Owner', true, 'public'),
    (i.buyer_id, 'h4943-buyer-' || i.sfx || '@example.test', 'h4943b' || left(i.sfx, 12), 'Buyer', true, 'public'),
    (i.other_id, 'h4943-other-' || i.sfx || '@example.test', 'h4943x' || left(i.sfx, 12), 'Other', true, 'public')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.creator_accounts(id, email, display_name) VALUES
    (i.owner_id, 'h4943-owner-' || i.sfx || '@example.test', 'Owner'),
    (i.other_id, 'h4943-other-' || i.sfx || '@example.test', 'Other')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug) VALUES
    (i.brand_id, i.owner_id, 'Harmattan Club 4943 lock test', 'h4943-' || i.sfx),
    (i.brand_y, i.owner_id, 'Lantern Room 4943 lock test', 'l4943-' || i.sfx);
  INSERT INTO t4943.doomed VALUES (i.owner_id), (i.buyer_id), (i.other_id), (i.brand_id), (i.brand_y);
END;
$fx$;

CREATE TABLE t4943.ev AS
SELECT 'e1'::text AS tag, * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'e1', 1000);
INSERT INTO t4943.ev SELECT 'e2', * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'e2', 1000);
INSERT INTO t4943.ev SELECT 'named', * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'named', 1000);
INSERT INTO t4943.ev SELECT 'last', * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'last', 1);
INSERT INTO t4943.ev SELECT 'policy', * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'policy', 1000);
INSERT INTO t4943.ev SELECT 'policy2', * FROM t4943.free_event((SELECT brand_id FROM t4943.ids), 'policy2', 1000);
INSERT INTO t4943.ev SELECT 'ey', * FROM t4943.free_event((SELECT brand_y FROM t4943.ids), 'ey', 1000);

-- The named-buyers event: buyer is on the list, other is not.
INSERT INTO public.event_ticket_checkout_access(event_id, brand_id, mode)
SELECT e.o_event, i.brand_id, 'named_buyers' FROM t4943.ev e, t4943.ids i WHERE e.tag='named';
INSERT INTO public.event_ticket_checkout_allowed_buyers(event_id, buyer_user_id, added_by)
SELECT e.o_event, i.buyer_id, i.owner_id FROM t4943.ev e, t4943.ids i WHERE e.tag='named';
-- Explicit unrestricted policy rows for the set_mode events (known revision).
INSERT INTO public.event_ticket_checkout_access(event_id, brand_id, mode)
SELECT e.o_event, i.brand_id, 'unrestricted' FROM t4943.ev e, t4943.ids i WHERE e.tag IN ('policy','policy2');

SELECT conn AS t4943_conn FROM t4943.ids \gset
SELECT dblink_connect('t4943_a', :'t4943_conn');
SELECT dblink_connect('t4943_a2', :'t4943_conn');
SELECT dblink_connect('t4943_b', :'t4943_conn');
SELECT dblink_connect('t4943_c', :'t4943_conn');
SELECT dblink_exec(c, format('SET search_path = public, %I', :'t4943_dblink_schema'))
  FROM unnest(ARRAY['t4943_a','t4943_a2','t4943_b','t4943_c']) AS c;
SELECT dblink_exec(c, 'SET deadlock_timeout = ''100ms''')
  FROM unnest(ARRAY['t4943_a','t4943_a2','t4943_b','t4943_c']) AS c;
-- A guard so a regression fails fast instead of hanging the job.
SELECT dblink_exec(c, 'SET lock_timeout = ''5s''')
  FROM unnest(ARRAY['t4943_a','t4943_a2','t4943_b','t4943_c']) AS c;
INSERT INTO t4943.pids
SELECT c, (SELECT pid FROM dblink(c, 'SELECT pg_backend_pid()') AS t(pid int))
  FROM unnest(ARRAY['t4943_a','t4943_a2','t4943_b','t4943_c']) AS c;

-- One completed free order on e1, for the source-link path (b).
DO $fx$
DECLARE e record; v_s uuid; v text;
BEGIN
  SELECT * INTO e FROM t4943.ev WHERE tag='e1';
  v_s := t4943.new_session(e.o_event, e.o_tier);
  v := t4943.sync('t4943_c', t4943.fin_sql(v_s));
  IF v NOT LIKE 'ok:%"finalized"%' THEN RAISE EXCEPTION 'FIXTURE BROKEN: finalize: %', v; END IF;
  CREATE TABLE t4943.base_order AS
    SELECT o.id AS order_id FROM public.orders o
     WHERE o.id = (substr(v, 4)::jsonb->>'orderId')::uuid;
  IF (SELECT count(*) FROM t4943.base_order) <> 1 THEN
    RAISE EXCEPTION 'FIXTURE BROKEN: no order row for %', v;
  END IF;
  INSERT INTO t4943.doomed SELECT order_id FROM t4943.base_order;
END;
$fx$;

-- Expire every pending session of the two fixture brands (through conn c).
CREATE FUNCTION t4943.expire_pending() RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v text;
BEGIN
  v := t4943.sync('t4943_c', format(
    $q$WITH u AS (UPDATE public.ticket_checkout_sessions SET status='expired', expires_at=now()-interval '1 minute'
        WHERE brand_id IN (%L,%L) AND status='pending_free' RETURNING 1) SELECT count(*)::text FROM u$q$,
    (SELECT brand_id FROM t4943.ids), (SELECT brand_y FROM t4943.ids)));
  IF v NOT LIKE 'ok:%' THEN RAISE EXCEPTION 'harness: expire_pending failed: %', v; END IF;
END;
$fn$;

-- ── The scenarios, run once per body version ────────────────────────────────
CREATE FUNCTION t4943.scenarios(p_mode text) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  i record; e1 record; e2 record; nm record; lst record; pol record; pol2 record; ey record;
  v_fn text; v_a text; v_path text; v_person uuid; v_session uuid; v_s2 uuid;
  v_b1 text; v_b2 text; v_order uuid; v text; v_x text; v_y text; v_state text;
  v_t0 timestamptz;
BEGIN
  SELECT * INTO i FROM t4943.ids;
  SELECT * INTO e1 FROM t4943.ev WHERE tag='e1';
  SELECT * INTO e2 FROM t4943.ev WHERE tag='e2';
  SELECT * INTO nm FROM t4943.ev WHERE tag='named';
  SELECT * INTO lst FROM t4943.ev WHERE tag='last';
  SELECT * INTO pol FROM t4943.ev WHERE tag=CASE WHEN p_mode='old' THEN 'policy' ELSE 'policy2' END;
  SELECT * INTO ey FROM t4943.ev WHERE tag='ey';
  SELECT order_id INTO v_order FROM t4943.base_order;

  -- SC-1: three checkout functions x three background paths.
  FOREACH v_fn IN ARRAY ARRAY['access_decision','create_session','finalize'] LOOP
    FOREACH v_path IN ARRAY ARRAY['consent','source_link','roster'] LOOP
      v_person := gen_random_uuid();
      INSERT INTO t4943.doomed VALUES (v_person);
      v_a := CASE v_fn
        WHEN 'access_decision' THEN t4943.ad_sql(e1.o_event)
        WHEN 'create_session' THEN t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text)
        ELSE t4943.fin_sql(t4943.new_session(e1.o_event, e1.o_tier)) END;
      IF v_path = 'consent' THEN
        -- The consent row's FK checks run brand first, then event (RI trigger
        -- order). Two statements pin that interleaving.
        v_b1 := format($q$INSERT INTO public.consent_records(contact,channel,scope,action,source,brand_id)
          VALUES ('h4943-%s@example.test','email','marketing','granted','checkout',%L) RETURNING 'x'$q$, v_person, i.brand_id);
        v_b2 := format($q$INSERT INTO public.consent_records(contact,channel,scope,action,source,brand_id,event_id)
          VALUES ('h4943-%s@example.test','email','marketing','granted','checkout',%L,%L) RETURNING 'x'$q$, v_person, i.brand_id, e1.o_event);
      ELSE
        v_b1 := format($q$INSERT INTO public.brand_people(id,brand_id,display_name) VALUES (%L,%L,'Lock Test Person') RETURNING 'x'$q$,
                       v_person, i.brand_id);
        IF v_path = 'source_link' THEN
          -- The AFTER trigger issue_0873_emit_roster_change inserts a
          -- guest_roster_change_events row for the order's event.
          v_b2 := format($q$INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,source_occurred_at)
            VALUES (%L,%L,'order',%L,'manual_resolution',now()) RETURNING 'x'$q$, i.brand_id, v_person, v_order);
        ELSE
          v_b2 := format($q$INSERT INTO public.guest_roster_change_events(event_id,roster_key,fact_kind)
            VALUES (%L,%L,'identity') RETURNING 'x'$q$, e1.o_event, 'person:' || v_person::text);
        END IF;
      END IF;
      PERFORM t4943.race(p_mode, 'SC-1 ' || v_fn || ' x ' || v_path, v_a, v_b1, v_b2);
      UPDATE t4943.results SET extra = (
        SELECT count(*)::text FROM public.guest_roster_change_events g
         WHERE g.roster_key = 'person:' || v_person::text)
       WHERE mode = p_mode AND scenario = 'SC-1 ' || v_fn || ' x ' || v_path;
      -- Free the order for the next source-link run. Written through the
      -- autocommit connection: the orchestrating session never holds a lock.
      PERFORM t4943.sync('t4943_c', format(
        'DELETE FROM public.brand_person_source_links WHERE brand_person_id=%L RETURNING ''x''', v_person));
    END LOOP;
  END LOOP;

  -- SC-2: owner transfer waits for an in-flight named checkout, then is refused.
  PERFORM t4943.writer_waits(p_mode, 'SC-2 owner transfer',
    t4943.cs_sql(nm.o_event, nm.o_tier, i.buyer_id, 'h4943-' || gen_random_uuid()::text),
    $q$SELECT set_config('app.allow_brand_owner_transfer','on',true)$q$,
    format('UPDATE public.brands SET account_id=%L WHERE id=%L RETURNING ''x''', i.other_id, i.brand_id));

  -- SC-3: brand soft delete and an event UPDATE wait for an in-flight checkout.
  PERFORM t4943.writer_waits(p_mode, 'SC-3 brand soft delete',
    t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text), NULL,
    format('UPDATE public.brands SET deleted_at=now() WHERE id=%L RETURNING ''x''', i.brand_id));
  PERFORM t4943.writer_waits(p_mode, 'SC-3 event update',
    t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text), NULL,
    format('UPDATE public.events SET bookings_closed=true WHERE id=%L RETURNING ''x''', e1.o_event));
  PERFORM t4943.writer_waits(p_mode, 'SC-3 event update vs finalize',
    t4943.fin_sql(t4943.new_session(e1.o_event, e1.o_tier)), NULL,
    format('UPDATE public.events SET bookings_closed=true WHERE id=%L RETURNING ''x''', e1.o_event));

  -- SC-4: set_mode waits for an in-flight create_session, then is refused.
  PERFORM t4943.writer_waits(p_mode, 'SC-4 set_mode',
    t4943.cs_sql(pol.o_event, pol.o_tier, NULL, 'h4943-' || gen_random_uuid()::text),
    format($q$SELECT set_config('request.jwt.claim.sub',%L,true) || set_config('request.jwt.claims',%L,true)$q$,
           i.owner_id, json_build_object('sub', i.owner_id, 'role', 'authenticated')::text),
    format($q$SELECT public.biz_event_ticket_checkout_access_set_mode(%L,'named_buyers',
             (SELECT config_revision FROM public.event_ticket_checkout_access WHERE event_id=%L),
             gen_random_uuid())::text$q$, pol.o_event, pol.o_event));

  -- SC-5a: the last unit. A holds a create_session; B's waits, then is refused.
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  v := t4943.sync('t4943_a', t4943.cs_sql(lst.o_event, lst.o_tier, NULL, 'h4943-' || gen_random_uuid()::text));
  PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)',
    t4943.cs_sql(lst.o_event, lst.o_tier, NULL, 'h4943-' || gen_random_uuid()::text)));
  v_state := t4943.settle('t4943_b', t4943.pid('t4943_b'));
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  v_x := t4943.fetch('t4943_b');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, a_state, extra)
  VALUES (p_mode, 'SC-5 last unit', v, v_x, v_state,
    (SELECT count(*)::text FROM public.ticket_checkout_sessions s
      WHERE s.event_id = lst.o_event AND s.status IN ('pending_free','free_completed')));
  -- Expire the winner so the old and new runs start from the same stock.
  PERFORM t4943.expire_pending();

  -- SC-5b: two finalizes on two sessions of one event serialise.
  v_session := t4943.new_session(e1.o_event, e1.o_tier);
  v_s2 := t4943.new_session(e1.o_event, e1.o_tier);
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  v := t4943.sync('t4943_a', t4943.fin_sql(v_session));
  PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)', t4943.fin_sql(v_s2)));
  v_state := t4943.settle('t4943_b', t4943.pid('t4943_b'));
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  v_x := t4943.fetch('t4943_b');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, a_state, extra)
  VALUES (p_mode, 'SC-5 two finalizes one event', v, v_x, v_state,
    (SELECT count(*)::text FROM public.tickets t JOIN public.ticket_checkout_sessions s ON s.order_id = t.order_id
      WHERE s.id IN (v_session, v_s2)));
  INSERT INTO t4943.doomed SELECT order_id FROM public.ticket_checkout_sessions
   WHERE id IN (v_session, v_s2) AND order_id IS NOT NULL ON CONFLICT DO NOTHING;

  -- SC-5c: two finalizes of ONE session mint one order.
  v_session := t4943.new_session(e1.o_event, e1.o_tier);
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  v := t4943.sync('t4943_a', t4943.fin_sql(v_session));
  PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)', t4943.fin_sql(v_session)));
  v_state := t4943.settle('t4943_b', t4943.pid('t4943_b'));
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  v_x := t4943.fetch('t4943_b');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, a_state, extra)
  VALUES (p_mode, 'SC-5 two finalizes one session', v, v_x, v_state,
    (SELECT count(*)::text || '/' || (SELECT count(*) FROM public.tickets t WHERE t.order_id = s.order_id)::text
       FROM public.ticket_checkout_sessions s WHERE s.id = v_session AND s.order_id IS NOT NULL
      GROUP BY s.order_id));
  INSERT INTO t4943.doomed SELECT order_id FROM public.ticket_checkout_sessions
   WHERE id = v_session AND order_id IS NOT NULL ON CONFLICT DO NOTHING;

  -- SC-7: create_session on two events of one brand. B has 200ms to get its
  -- locks while A's transaction stays open.
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  v := t4943.sync('t4943_a', t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text));
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  PERFORM dblink_exec('t4943_b', 'SET LOCAL lock_timeout = ''200ms''');
  v_x := t4943.sync('t4943_b', t4943.cs_sql(e2.o_event, e2.o_tier, NULL, 'h4943-' || gen_random_uuid()::text));
  PERFORM dblink_exec('t4943_b', 'COMMIT');
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res)
  VALUES (p_mode, 'SC-7 two events one brand', v, v_x);

  -- EDGE: brand_y is soft-deleted while a checkout waits on it.
  FOREACH v_fn IN ARRAY ARRAY['access_decision','create_session'] LOOP
    PERFORM dblink_exec('t4943_a', 'BEGIN');
    PERFORM dblink_exec('t4943_a', 'SET LOCAL session_replication_role = replica');
    PERFORM t4943.sync('t4943_a', format('UPDATE public.brands SET deleted_at=now() WHERE id=%L RETURNING ''x''', i.brand_y));
    PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)',
      CASE v_fn WHEN 'access_decision' THEN t4943.ad_sql(ey.o_event)
           ELSE t4943.cs_sql(ey.o_event, ey.o_tier, NULL, 'h4943-' || gen_random_uuid()::text) END));
    v_state := t4943.settle('t4943_b', t4943.pid('t4943_b'));
    PERFORM dblink_exec('t4943_a', 'COMMIT');
    v_x := t4943.fetch('t4943_b');
    INSERT INTO t4943.results(mode, scenario, b_res, a_state)
    VALUES (p_mode, 'EDGE deleted brand mid-wait ' || v_fn, v_x, v_state);
    -- Restore brand_y for the next run.
    PERFORM dblink_exec('t4943_a', 'BEGIN');
    PERFORM dblink_exec('t4943_a', 'SET LOCAL session_replication_role = replica');
    PERFORM t4943.sync('t4943_a', format('UPDATE public.brands SET deleted_at=NULL WHERE id=%L RETURNING ''x''', i.brand_y));
    PERFORM dblink_exec('t4943_a', 'COMMIT');
  END LOOP;

  -- EDGE Cycle B: C holds the brand KEY SHARE; checkout A1 runs; checkout A2
  -- queues on the same event; C then asks for the event KEY SHARE.
  v_person := gen_random_uuid();
  INSERT INTO t4943.doomed VALUES (v_person);
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  PERFORM t4943.sync('t4943_b', format($q$INSERT INTO public.brand_people(id,brand_id,display_name) VALUES (%L,%L,'Lock Test Person') RETURNING 'x'$q$,
                     v_person, i.brand_id));
  PERFORM dblink_exec('t4943_a', 'BEGIN');
  PERFORM dblink_send_query('t4943_a', format('SELECT t4943.try(%L)',
    t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text)));
  v_state := t4943.settle('t4943_a', t4943.pid('t4943_a'));
  PERFORM dblink_exec('t4943_a2', 'BEGIN');
  PERFORM dblink_send_query('t4943_a2', format('SELECT t4943.try(%L)',
    t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-' || gen_random_uuid()::text)));
  PERFORM t4943.settle('t4943_a2', t4943.pid('t4943_a2'));
  PERFORM dblink_send_query('t4943_b', format('SELECT t4943.try(%L)',
    format($q$INSERT INTO public.consent_records(contact,channel,scope,action,source,brand_id,event_id)
      VALUES ('h4943-%s@example.test','email','marketing','granted','checkout',%L,%L) RETURNING 'x'$q$, v_person, i.brand_id, e1.o_event)));
  v_x := t4943.fetch('t4943_b');
  PERFORM dblink_exec('t4943_b', 'COMMIT');
  v := t4943.fetch('t4943_a');
  PERFORM dblink_exec('t4943_a', 'COMMIT');
  v_y := t4943.fetch('t4943_a2');
  PERFORM dblink_exec('t4943_a2', 'COMMIT');
  INSERT INTO t4943.results(mode, scenario, a_res, b_res, c_res, a_state)
  VALUES (p_mode, 'EDGE cycle B', v, v_x, v_y, v_state);

  -- Release every pending session the scenarios left behind.
  PERFORM t4943.expire_pending();

  -- SC-4 control: with no active checkout, set_mode succeeds.
  PERFORM dblink_exec('t4943_b', 'BEGIN');
  PERFORM t4943.sync('t4943_b', format($q$SELECT set_config('request.jwt.claim.sub',%L,true) || set_config('request.jwt.claims',%L,true)$q$,
           i.owner_id, json_build_object('sub', i.owner_id, 'role', 'authenticated')::text));
  v := t4943.sync('t4943_b', format($q$SELECT public.biz_event_ticket_checkout_access_set_mode(%L,'named_buyers',
             (SELECT config_revision FROM public.event_ticket_checkout_access WHERE event_id=%L),
             gen_random_uuid())::text$q$, pol.o_event, pol.o_event));
  PERFORM dblink_exec('t4943_b', 'ROLLBACK');
  INSERT INTO t4943.results(mode, scenario, b_res)
  VALUES (p_mode, 'SC-4 set_mode no active checkout', v);
END;
$fn$;

-- ── SC-6 parity matrix (one session, every case rolled back) ────────────────
CREATE FUNCTION t4943.norm(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT regexp_replace(regexp_replace(regexp_replace(p,
    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '<uuid>', 'g'),
    '\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?([+-]\d\d(:\d\d)?|Z)?', '<ts>', 'g'),
    '"(qr_code|qrPayload|qrCode|token|[a-zA-Z_]*[Hh]ash)": "[^"]*"', '"\1": "<v>"', 'g');
$fn$;

CREATE FUNCTION t4943.probe(p_mode text, p_case text, p_setup text, p_steps text[])
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v_out text := ''; v text; v_step text; v_session uuid;
BEGIN
  BEGIN
    IF p_setup IS NOT NULL THEN EXECUTE p_setup; END IF;
    FOREACH v_step IN ARRAY p_steps LOOP
      IF v_step LIKE 'FINALIZE_LAST' THEN
        SELECT id INTO v_session FROM public.ticket_checkout_sessions
         WHERE idempotency_key LIKE 'h4943-parity-%' ORDER BY created_at DESC LIMIT 1;
        v_step := t4943.fin_sql(v_session);
      END IF;
      v := t4943.try(v_step);
      v_out := v_out || ' | ' || t4943.norm(v);
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'T4943', MESSAGE = v_out;
  EXCEPTION WHEN SQLSTATE 'T4943' THEN
    v_out := SQLERRM;
  END;
  INSERT INTO t4943.parity(mode, scenario, result) VALUES (p_mode, p_case, v_out);
END;
$fn$;

CREATE FUNCTION t4943.matrix(p_mode text) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE i record; e1 record; nm record; v_snap jsonb; v_cs text; v_cs_named text;
BEGIN
  SELECT * INTO i FROM t4943.ids;
  SELECT * INTO e1 FROM t4943.ev WHERE tag='e1';
  SELECT * INTO nm FROM t4943.ev WHERE tag='named';
  v_cs := t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-parity-e1');
  v_cs_named := t4943.cs_sql(nm.o_event, nm.o_tier, i.buyer_id, 'h4943-parity-named');
  v_snap := public.issue_2101_current_access_snapshot(nm.o_event, i.buyer_id);

  PERFORM t4943.probe(p_mode, 'unrestricted', NULL,
    ARRAY[t4943.ad_sql(e1.o_event), v_cs, 'FINALIZE_LAST', 'FINALIZE_LAST']);
  PERFORM t4943.probe(p_mode, 'named allowed', NULL,
    ARRAY[t4943.ad_sql(nm.o_event, i.buyer_id), v_cs_named, 'FINALIZE_LAST']);
  PERFORM t4943.probe(p_mode, 'named restricted', NULL,
    ARRAY[t4943.ad_sql(nm.o_event, i.other_id),
          t4943.cs_sql(nm.o_event, nm.o_tier, i.other_id, 'h4943-parity-other')]);
  PERFORM t4943.probe(p_mode, 'sign-in required', NULL,
    ARRAY[t4943.ad_sql(nm.o_event, NULL),
          t4943.cs_sql(nm.o_event, nm.o_tier, NULL, 'h4943-parity-anon')]);
  -- Stale snapshot: the policy's restrictive epoch moves after the snapshot.
  PERFORM t4943.probe(p_mode, 'stale snapshot',
    format('SELECT t4943.try(%L)', v_cs_named),
    ARRAY[format('UPDATE public.event_ticket_checkout_access SET restrictive_epoch=restrictive_epoch+1 WHERE event_id=%L RETURNING ''bumped''', nm.o_event),
          format('SELECT public.issue_2101_ticket_checkout_access_decision(%L::uuid,%L::uuid,%L,%s,%L::uuid,%s)',
                 nm.o_event, i.buyer_id, v_snap->>'mode', v_snap->>'restrictiveEpoch',
                 v_snap->>'membershipId', v_snap->>'membershipEpoch'),
          'FINALIZE_LAST']);
  PERFORM t4943.probe(p_mode, 'deleted brand',
    format('SELECT t4943.try(%L)', v_cs),
    ARRAY['SELECT set_config(''session_replication_role'',''replica'',true)',
          format('UPDATE public.brands SET deleted_at=now() WHERE id=%L RETURNING ''deleted''', i.brand_id),
          'SELECT set_config(''session_replication_role'',''origin'',true)',
          t4943.ad_sql(e1.o_event),
          t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-parity-e1b'),
          'FINALIZE_LAST']);
  PERFORM t4943.probe(p_mode, 'deleted event',
    format('SELECT t4943.try(%L)', v_cs),
    ARRAY['SELECT set_config(''session_replication_role'',''replica'',true)',
          format('UPDATE public.events SET deleted_at=now() WHERE id=%L RETURNING ''deleted''', e1.o_event),
          'SELECT set_config(''session_replication_role'',''origin'',true)',
          t4943.ad_sql(e1.o_event),
          t4943.cs_sql(e1.o_event, e1.o_tier, NULL, 'h4943-parity-e1c'),
          'FINALIZE_LAST']);
END;
$fn$;

-- The suite re-applies the #4943 migration in phase 2, which is older than
-- later migrations that also change these bodies (for example the Link charge
-- fix, #4988). Save the live bodies here and put them back at the end, so the
-- suite leaves the database exactly as it found it for the suites after it.
CREATE TABLE t4943.live_bodies AS
SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('issue_2101_ticket_checkout_access_decision','biz_ticket_checkout_create_session','biz_ticket_checkout_finalize','issue_1930_claim_ticket_provider_attempt','issue_1930_commit_ticket_provider_attempt','issue_1930_ticket_checkout_preflight');

-- ── Phase 1: the pre-#4943 bodies. Never stops; results are asserted later. ──
\set ON_ERROR_STOP off
\ir issue_4943_pre_lock_bodies.fixture.sql
SELECT t4943.scenarios('old');
SELECT t4943.matrix('old');
-- ── Phase 2: the #4943 bodies, re-applied from the migration itself. ────────
\set ON_ERROR_STOP on
\ir ../20290228004943_issue_4943_checkout_lock_order.sql
SELECT t4943.scenarios('new');
SELECT t4943.matrix('new');

\echo '── results ──'
SELECT mode, scenario, a_state, left(a_res, 90) AS a_res, left(b_res, 90) AS b_res,
       left(c_res, 90) AS c_res, extra
  FROM t4943.results ORDER BY scenario, mode DESC;

-- ── Assertions ───────────────────────────────────────────────────────────────
DO $assert$
DECLARE r record; o record; v_fail text := ''; v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM t4943.results WHERE mode='old';
  IF v_n <> (SELECT count(*) FROM t4943.results WHERE mode='new') OR v_n < 20 THEN
    RAISE EXCEPTION 'harness: the old phase recorded % scenarios, the new phase %', v_n,
      (SELECT count(*) FROM t4943.results WHERE mode='new');
  END IF;

  -- SC-1
  FOR r IN SELECT * FROM t4943.results WHERE scenario LIKE 'SC-1 %' ORDER BY mode, scenario LOOP
    IF r.mode = 'old' THEN
      -- The deadlock is real: someone got 40P01, or the roster trigger
      -- swallowed it and its row is gone.
      IF NOT (r.a_res LIKE 'err:40P01%' OR r.b_res LIKE 'err:40P01%' OR r.b_res LIKE 'err:55P03%'
              OR (r.scenario LIKE '%source_link' AND r.extra = '0')) THEN
        v_fail := v_fail || format(E'\n  [old] %s did not deadlock (a=%s b=%s roster=%s)', r.scenario, r.a_res, r.b_res, r.extra);
      END IF;
    ELSE
      IF r.a_res NOT LIKE 'ok:%' OR r.b_res NOT LIKE 'ok:%' THEN
        v_fail := v_fail || format(E'\n  [new] %s failed (a=%s b=%s)', r.scenario, r.a_res, r.b_res);
      END IF;
      IF r.a_state <> 'done' THEN
        v_fail := v_fail || format(E'\n  [new] %s: the checkout waited on the background writer (%s)', r.scenario, r.a_state);
      END IF;
      IF r.scenario NOT LIKE '%consent' AND r.extra <> '1' THEN
        v_fail := v_fail || format(E'\n  [new] %s: % roster rows, expected 1', r.scenario, r.extra);
      END IF;
      IF r.a_res LIKE '%"outcome"%' AND r.a_res NOT LIKE '%"finalized"%' THEN
        v_fail := v_fail || format(E'\n  [new] %s: finalize did not finalize (%s)', r.scenario, r.a_res);
      END IF;
    END IF;
  END LOOP;

  -- SC-2, SC-3, SC-4: in both versions the checkout succeeds, the writer times
  -- out while it is open, and runs (or is refused by its guard) after.
  FOR r IN SELECT * FROM t4943.results WHERE scenario ~ '^SC-[234] ' AND scenario <> 'SC-4 set_mode no active checkout' LOOP
    IF r.a_res NOT LIKE 'ok:%' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: checkout failed (%s)', r.mode, r.scenario, r.a_res);
    END IF;
    IF r.b_res NOT LIKE 'err:55P03%' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: the writer did not wait for the checkout (%s)', r.mode, r.scenario, r.b_res);
    END IF;
    IF r.scenario = 'SC-2 owner transfer' AND r.c_res NOT LIKE '%ACTIVE_CHECKOUTS_BLOCK_OWNER_TRANSFER%' THEN
      v_fail := v_fail || format(E'\n  [%s] SC-2: after commit the transfer was not refused (%s)', r.mode, r.c_res);
    ELSIF r.scenario = 'SC-4 set_mode' AND r.c_res NOT LIKE '%ACTIVE_CHECKOUTS_BLOCK_ACCESS_CHANGE%' THEN
      v_fail := v_fail || format(E'\n  [%s] SC-4: after commit set_mode was not refused (%s)', r.mode, r.c_res);
    ELSIF r.scenario LIKE 'SC-3 %' AND r.c_res NOT LIKE 'ok:%' AND r.c_res NOT LIKE 'err:P0001:brand_delete_blocked%' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: after commit the writer failed (%s)', r.mode, r.scenario, r.c_res);
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM t4943.results WHERE scenario = 'SC-4 set_mode no active checkout' LOOP
    IF r.b_res NOT LIKE 'ok:%' THEN
      v_fail := v_fail || format(E'\n  [%s] SC-4: set_mode with no active checkout failed (%s)', r.mode, r.b_res);
    END IF;
  END LOOP;

  -- SC-5
  FOR r IN SELECT * FROM t4943.results WHERE scenario LIKE 'SC-5 %' LOOP
    IF r.a_state <> 'waiting' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: the second checkout did not queue (%s)', r.mode, r.scenario, r.a_state);
    END IF;
    IF r.scenario = 'SC-5 last unit' AND (r.a_res NOT LIKE 'ok:%' OR r.b_res NOT LIKE 'err:%' OR r.extra <> '1') THEN
      v_fail := v_fail || format(E'\n  [%s] SC-5 last unit: a=%s b=%s sessions=%s', r.mode, r.a_res, r.b_res, r.extra);
    ELSIF r.scenario = 'SC-5 two finalizes one event' AND (r.a_res NOT LIKE '%"finalized"%' OR r.b_res NOT LIKE '%"finalized"%' OR r.extra <> '2') THEN
      v_fail := v_fail || format(E'\n  [%s] SC-5 two finalizes: a=%s b=%s tickets=%s', r.mode, r.a_res, r.b_res, r.extra);
    ELSIF r.scenario = 'SC-5 two finalizes one session' AND (r.a_res NOT LIKE '%"finalized"%' OR r.b_res NOT LIKE '%"replayed": true%' OR r.extra <> '1/1') THEN
      v_fail := v_fail || format(E'\n  [%s] SC-5 one session twice: a=%s b=%s orders/tickets=%s', r.mode, r.a_res, r.b_res, r.extra);
    END IF;
  END LOOP;

  -- SC-7: old waits on the brand (times out); new does not wait.
  SELECT * INTO r FROM t4943.results WHERE mode='new' AND scenario='SC-7 two events one brand';
  IF r.a_res NOT LIKE 'ok:%' OR r.b_res NOT LIKE 'ok:%' THEN
    v_fail := v_fail || format(E'\n  [new] SC-7: the second event''s checkout waited (a=%s b=%s)', r.a_res, r.b_res);
  END IF;
  SELECT * INTO r FROM t4943.results WHERE mode='old' AND scenario='SC-7 two events one brand';
  IF r.b_res NOT LIKE 'err:55P03%' THEN
    v_fail := v_fail || format(E'\n  [old] SC-7: expected the brand lock to block the second event (b=%s)', r.b_res);
  END IF;

  -- EDGE: deleted brand mid-wait. It waited, and the answer is the same in
  -- both versions and is the expected refusal.
  FOR r IN SELECT * FROM t4943.results WHERE scenario LIKE 'EDGE deleted brand%' LOOP
    IF r.a_state <> 'waiting' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: the checkout did not wait for the brand writer (%s)', r.mode, r.scenario, r.a_state);
    END IF;
    IF r.scenario LIKE '%access_decision' AND r.b_res <> 'ok:event_unavailable' THEN
      v_fail := v_fail || format(E'\n  [%s] %s: %s (expected event_unavailable)', r.mode, r.scenario, r.b_res);
    ELSIF r.scenario LIKE '%create_session' AND r.b_res NOT LIKE 'err:P0001:checkout_restricted' THEN
      -- Today create_session refuses a deleted brand through the access
      -- decision (event_unavailable -> checkout_restricted).
      v_fail := v_fail || format(E'\n  [%s] %s: %s (expected checkout_restricted)', r.mode, r.scenario, r.b_res);
    END IF;
  END LOOP;
  FOR o IN SELECT n.scenario, n.b_res AS new_r, d.b_res AS old_r FROM t4943.results n
             JOIN t4943.results d ON d.scenario = n.scenario AND d.mode = 'old'
            WHERE n.mode = 'new' AND n.scenario LIKE 'EDGE deleted brand%' LOOP
    IF o.new_r IS DISTINCT FROM o.old_r THEN
      v_fail := v_fail || format(E'\n  %s: old %s, new %s', o.scenario, o.old_r, o.new_r);
    END IF;
  END LOOP;

  -- EDGE Cycle B: old deadlocks somewhere in the chain; new completes cleanly.
  SELECT * INTO r FROM t4943.results WHERE mode='old' AND scenario='EDGE cycle B';
  IF NOT (r.a_res LIKE 'err:40P01%' OR r.b_res LIKE 'err:40P01%' OR r.c_res LIKE 'err:40P01%') THEN
    v_fail := v_fail || format(E'\n  [old] cycle B did not deadlock (a=%s b=%s a2=%s)', r.a_res, r.b_res, r.c_res);
  END IF;
  SELECT * INTO r FROM t4943.results WHERE mode='new' AND scenario='EDGE cycle B';
  IF r.a_res NOT LIKE 'ok:%' OR r.b_res NOT LIKE 'ok:%' OR r.c_res NOT LIKE 'ok:%' OR r.a_state <> 'done' THEN
    v_fail := v_fail || format(E'\n  [new] cycle B: a=%s consent=%s a2=%s state=%s', r.a_res, r.b_res, r.c_res, r.a_state);
  END IF;

  -- SC-6: identical results, case by case.
  FOR o IN SELECT p_old.scenario, p_old.result AS old_r, p_new.result AS new_r
             FROM t4943.parity p_old FULL JOIN t4943.parity p_new
               ON p_new.scenario = p_old.scenario AND p_new.mode = 'new'
            WHERE p_old.mode = 'old' LOOP
    IF o.new_r IS DISTINCT FROM o.old_r THEN
      v_fail := v_fail || format(E'\n  SC-6 %s differs:\n    old %s\n    new %s', o.scenario, o.old_r, o.new_r);
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM t4943.parity WHERE mode='new') <> 7 THEN
    v_fail := v_fail || E'\n  SC-6: expected 7 parity cases';
  END IF;

  IF v_fail <> '' THEN RAISE EXCEPTION 'issue_4943 lock order FAILED:%', v_fail; END IF;
  RAISE NOTICE 'issue_4943 lock order: SC-1..SC-7 and the edge cases PASS';
END;
$assert$;

\echo '── parity (new) ──'
SELECT scenario, left(result, 160) FROM t4943.parity WHERE mode='new' ORDER BY scenario;

SELECT dblink_disconnect(c) FROM unnest(ARRAY['t4943_a','t4943_a2','t4943_b','t4943_c']) AS c;

-- ── Cleanup: every row that carries one of this suite's ids ─────────────────
INSERT INTO t4943.doomed
SELECT id FROM public.ticket_checkout_sessions WHERE brand_id IN (SELECT brand_id FROM t4943.ids UNION SELECT brand_y FROM t4943.ids)
UNION SELECT order_id FROM public.ticket_checkout_sessions WHERE order_id IS NOT NULL AND brand_id IN (SELECT brand_id FROM t4943.ids UNION SELECT brand_y FROM t4943.ids)
UNION SELECT id FROM public.orders WHERE event_id IN (SELECT o_event FROM t4943.ev)
UNION SELECT id FROM public.tickets WHERE event_id IN (SELECT o_event FROM t4943.ev)
ON CONFLICT DO NOTHING;

DO $cleanup$
DECLARE r record; v_total bigint := 0; v_n bigint; v_pass int := 0;
BEGIN
  SET LOCAL session_replication_role = replica;
  LOOP
    v_pass := v_pass + 1;
    v_total := 0;
    FOR r IN
      SELECT n.nspname, c.relname, a.attname
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'auth')
         AND c.relkind IN ('r', 'p')
         AND a.attnum > 0 AND NOT a.attisdropped
         AND a.atttypid = 'uuid'::regtype
         AND (a.attname = 'id' OR a.attname LIKE '%\_id')
    LOOP
      EXECUTE format('DELETE FROM %I.%I WHERE %I IN (SELECT id FROM t4943.doomed)',
                     r.nspname, r.relname, r.attname);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_total := v_total + v_n;
    END LOOP;
    EXIT WHEN v_total = 0 OR v_pass >= 3;
  END LOOP;
END;
$cleanup$;

-- Put back the bodies that were live before this suite ran, and prove it.
DO $restore$
DECLARE r record; v_n int := 0;
BEGIN
  FOR r IN SELECT def FROM t4943.live_bodies LOOP
    EXECUTE r.def;
    v_n := v_n + 1;
  END LOOP;
  IF v_n < 6 THEN
    RAISE EXCEPTION 'harness: saved % live checkout bodies, expected at least 6', v_n;
  END IF;
  IF EXISTS (
    SELECT 1 FROM t4943.live_bodies b
     WHERE pg_get_functiondef(b.fn::regprocedure) IS DISTINCT FROM b.def
  ) THEN
    RAISE EXCEPTION 'harness: a checkout body was not restored to its live definition';
  END IF;
END;
$restore$;

DROP SCHEMA t4943 CASCADE;
RESET search_path;

\echo 'issue_4943_checkout_lock_order.implementor.pg17: PASS'
