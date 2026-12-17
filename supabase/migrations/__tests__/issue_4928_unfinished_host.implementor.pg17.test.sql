-- MINGLA-INVARIANT: I-4928-HOST-UNFINISHED-READS | issue #4928 | The host's Unfinished reads (biz_unfinished_checkout_summary, biz_unfinished_checkouts_list, biz_event_recovered_order_ids) need marketing_manager or above on the event's brand and Stop reminders (biz_unfinished_checkout_stop) needs event_manager or above: scanners, other brands, signed-out callers and unknown events are refused; every answer is an explicit key list with no email, phone, contact or wa key and no contact value; only status 'unfinished', non-test people are listed, so a paid person leaves the list and the count at once; with the checkout_recovery flag off the list and the waiting count are empty.
-- issue #4928 S3 — the host's Unfinished tile, page, person sheet and Orders' "After reminder"
-- (20290131004928_issue_4928_unfinished_checkouts.sql §3c). Run after the full migration chain on
-- PostgreSQL 17. The H-1 allowlist in issue_4928_unfinished_checkouts.implementor.pg17.test.sql
-- names these four functions; this suite calls each one and checks its keys (I-4928-HOST-NO-CONTACT).
--
--   HS-0  the four host functions are SECURITY DEFINER with a pinned search_path, executable by
--         authenticated and not by anon; the two internal helpers are not executable by either
--   HS-1  rank gates: scanner, another brand's owner and a signed-out caller are refused on every
--         read and on stop; a marketing manager reads but cannot stop; an event manager stops
--   HS-2  no contact anywhere: exact key lists for the summary, a list row, a timeline item and the
--         stop answer; the seeded emails and phone digits appear in no answer (SC-E2, SC-E3)
--   HS-3  only waiting people are listed: open, test, closed and paid records are not; paying
--         removes a person from the list and the count at once; recovered totals and the Orders
--         ids follow the paid order (SC-E2, SC-E4)
--   HS-4  flag off: the list is empty and the waiting count is 0; the recovered card stays
--   HS-5  stop: scheduled reminders cancelled, status 'stopped', idempotent; a paid record and
--         another event's record answer not_found (SC-E3)
--   HS-6  reachableBy, status, nextReminder / lastReminder and the timeline kinds
--   HS-7  pages of 50 with a cursor (no overlap, none missed) and the name search
--
-- Fails on revert: without §3c every block fails (the functions do not exist); with the rank
-- floor dropped HS-1 fails; with a contact key added HS-2 fails; with the status filter dropped
-- HS-3 fails.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('h4928:' || p_tag)::uuid $$;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
END $$;

-- A waiting person, written as the sweep leaves them.
CREATE FUNCTION pg_temp.person(p_tag text, p_event text, p_name text, p_email text, p_phone text,
  p_status text DEFAULT 'unfinished', p_left interval DEFAULT interval '40 minutes', p_test boolean DEFAULT false)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, email, phone_e164,
    cart, cart_total_minor, currency, step, surface, status, is_test, created_at, last_activity_at, unfinished_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u('key:' || p_tag), pg_temp.u(p_event),
          (SELECT brand_id FROM public.events WHERE id = pg_temp.u(p_event)), p_name, p_email, p_phone,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt_vip'), 'qty', 1),
                                                         jsonb_build_object('ticket_type_id', pg_temp.u('tt_ga'), 'qty', 2))),
          4725, 'USD', 'details', 'web', p_status, p_test,
          now() - p_left - interval '3 minutes', now() - p_left,
          CASE WHEN p_status = 'unfinished' THEN now() - p_left + interval '30 minutes' END)
  RETURNING id
$$;

-- A call as a user, answering the SQLSTATE it raised ('00000' when it answered).
CREATE FUNCTION pg_temp.state_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN '00000';
EXCEPTION WHEN others THEN
  RETURN SQLSTATE;
END $$;

-- Every object key anywhere in a jsonb value.
CREATE FUNCTION pg_temp.all_keys(p jsonb) RETURNS text[] LANGUAGE sql AS $$
  WITH RECURSIVE walk(v) AS (
    SELECT p
    UNION ALL
    SELECT c.v FROM walk w,
      LATERAL (SELECT e.value AS v FROM jsonb_each(CASE WHEN jsonb_typeof(w.v) = 'object' THEN w.v ELSE '{}'::jsonb END) e
               UNION ALL
               SELECT a.value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.v) = 'array' THEN w.v ELSE '[]'::jsonb END) a) c)
  SELECT COALESCE(array_agg(DISTINCT k), ARRAY[]::text[])
    FROM walk, LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(walk.v) = 'object' THEN walk.v ELSE '{}'::jsonb END) k
$$;

CREATE FUNCTION pg_temp.no_contact(p jsonb, p_what text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_text text := lower(COALESCE(p::text, ''));
BEGIN
  PERFORM pg_temp.ok(NOT (pg_temp.all_keys(p) && ARRAY['email','phone','phone_e164','phoneE164','contact',
      'contact_email','contact_phone','wa','buyer_email','buyer_phone_e164','phoneCountry','phone_country']),
    'HS-2 ' || p_what || ': no contact key');
  PERFORM pg_temp.ok(v_text !~ '@h4928-guest\.com' AND v_text !~ '2025550[0-9]{3}' AND v_text !~ '7700900',
    'HS-2 ' || p_what || ': no seeded email or phone value');
END $$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner','scan','mm','em','other'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'h4928-' || v_tag || '@h4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'h4928-' || v_tag || '@h4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Lantern Room 4928', 'h4928-brand', 'USD'),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'Harmattan Club 4928', 'h4928-brand-b', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'brand_owner', now()),
         (pg_temp.u('brand'), pg_temp.u('scan'), 'scanner', now()),
         (pg_temp.u('brand'), pg_temp.u('mm'), 'marketing_manager', now()),
         (pg_temp.u('brand'), pg_temp.u('em'), 'event_manager', now()),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'Rooftop Supper', 'h4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('e2'), pg_temp.u('brand'), 'Second Night', 'h4928-e2', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('eb'), pg_temp.u('brand_b'), 'Other Brand Night', 'h4928-eb', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','e2','eb']) t;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('tt_vip'), pg_temp.u('e1'), 'VIP seat', 2125, 'USD', 100, false),
         (pg_temp.u('tt_ga'), pg_temp.u('e1'), 'General', 1300, 'USD', 100, false);
  PERFORM set_config('session_replication_role', 'origin', true);

  -- e1: Ken (email + phone, R1 due), Sam (email, R1 sent, R2 due), Bisi (unsubscribed email),
  -- Pat (phone only), Tess (test), Olly (still open), Cleo (closed), and on e2 Eve.
  PERFORM pg_temp.person('ken', 'e1', 'Ken Example', 'ken@h4928-guest.com', '+12025550301');
  PERFORM pg_temp.person('sam', 'e1', 'Sam Placeholder', 'sam@h4928-guest.com', NULL, 'unfinished', interval '1 day');
  PERFORM pg_temp.person('bisi', 'e1', 'Bisi Testcase', 'bisi@h4928-guest.com', NULL, 'unfinished', interval '2 days');
  PERFORM pg_temp.person('pat', 'e1', NULL, NULL, '+447700900301', 'unfinished', interval '3 days');
  PERFORM pg_temp.person('tess', 'e1', 'Tess Test', 'tess@h4928-guest.com', NULL, 'unfinished', interval '1 hour', true);
  PERFORM pg_temp.person('olly', 'e1', 'Olly Open', 'olly@h4928-guest.com', NULL, 'open', interval '5 minutes');
  PERFORM pg_temp.person('eve', 'e2', 'Eve Elsewhere', 'eve@h4928-guest.com', NULL);
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, cart, cart_total_minor, currency,
    surface, status, close_reason, closed_at)
  VALUES (pg_temp.u('cleo'), pg_temp.u('key:cleo'), pg_temp.u('e1'), pg_temp.u('brand'), 'Cleo Closed',
          '{"lines":[]}'::jsonb, 1000, 'USD', 'web', 'closed', 'sold_out', now());
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at, sent_at)
  VALUES (pg_temp.u('ken'), 'reminder_1', 'email', 'scheduled', now() + interval '20 minutes', NULL),
         (pg_temp.u('ken'), 'reminder_2', 'email', 'scheduled', now() + interval '23 hours', NULL),
         (pg_temp.u('sam'), 'reminder_1', 'email', 'sent', now() - interval '23 hours', now() - interval '23 hours'),
         (pg_temp.u('sam'), 'reminder_2', 'email', 'scheduled', now() + interval '1 hour', NULL);
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, unsubscribed_at)
  VALUES ('bisi@h4928-guest.com', 'email', 'global', now() - interval '1 day');
END
$fixture$;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

-- HS-0 -----------------------------------------------------------------------------------------
DO $hs0$
DECLARE r record; v_names text[] := ARRAY['biz_unfinished_checkout_summary','biz_unfinished_checkouts_list',
                                          'biz_unfinished_checkout_stop','biz_event_recovered_order_ids'];
BEGIN
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                       AND proname = ANY (v_names)) = 4, 'HS-0 the four host functions exist (one signature each)');
  FOR r IN SELECT p.oid, p.proname, p.prosecdef, p.proconfig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_names) LOOP
    PERFORM pg_temp.ok(r.prosecdef AND r.proconfig::text LIKE '%search_path=public, pg_temp%',
      'HS-0 ' || r.proname || ' is SECURITY DEFINER with a pinned search_path');
    PERFORM pg_temp.ok(has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.oid, 'EXECUTE'),
      'HS-0 ' || r.proname || ' is executable by authenticated, not anon');
  END LOOP;
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('unfinished_checkout_host_row','unfinished_checkout_host_brand') LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.oid, 'EXECUTE'),
      'HS-0 internal ' || r.proname || ' is not executable by anon or authenticated');
  END LOOP;
END
$hs0$;

-- HS-1 rank gates ------------------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('scan'));
SET LOCAL ROLE authenticated;
DO $hs1scan$
DECLARE v_call text;
BEGIN
  FOREACH v_call IN ARRAY ARRAY[
      format('SELECT public.biz_unfinished_checkout_summary(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_unfinished_checkouts_list(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_event_recovered_order_ids(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_unfinished_checkout_stop(%L, %L)', pg_temp.u('e1'), pg_temp.u('ken'))] LOOP
    PERFORM pg_temp.ok(pg_temp.state_of(v_call) = '42501', 'HS-1 scanner refused: ' || split_part(v_call, '(', 1));
  END LOOP;
END
$hs1scan$;
RESET ROLE;

SELECT pg_temp.as_user(pg_temp.u('other'));
SET LOCAL ROLE authenticated;
DO $hs1other$
DECLARE v_call text;
BEGIN
  FOREACH v_call IN ARRAY ARRAY[
      format('SELECT public.biz_unfinished_checkout_summary(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_unfinished_checkouts_list(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_event_recovered_order_ids(%L)', pg_temp.u('e1')),
      format('SELECT public.biz_unfinished_checkout_stop(%L, %L)', pg_temp.u('e1'), pg_temp.u('ken')),
      -- Their own event with brand A's person id: not found, never brand A's row.
      format('SELECT public.biz_unfinished_checkout_stop(%L, %L)', pg_temp.u('eb'), pg_temp.u('ken'))] LOOP
    PERFORM pg_temp.ok(pg_temp.state_of(v_call) IN ('42501', 'P0002'), 'HS-1 another brand''s owner refused: ' || v_call);
  END LOOP;
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkouts_list(%L)', gen_random_uuid())) = '42501',
    'HS-1 an unknown event answers 42501 (no probing)');
END
$hs1other$;
RESET ROLE;

SELECT pg_temp.as_user(NULL);
SET LOCAL ROLE anon;
DO $hs1anon$
BEGIN
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkouts_list(%L)', pg_temp.u('e1'))) = '42501',
    'HS-1 signed out: no EXECUTE on the list');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkout_summary(%L)', pg_temp.u('e1'))) = '42501',
    'HS-1 signed out: no EXECUTE on the summary');
END
$hs1anon$;
RESET ROLE;

SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $hs1mm$
BEGIN
  PERFORM pg_temp.ok((public.biz_unfinished_checkout_summary(pg_temp.u('e1'))->>'waiting')::int = 4,
    'HS-1 a marketing manager reads the summary (4 waiting)');
  PERFORM pg_temp.ok(jsonb_array_length(public.biz_unfinished_checkouts_list(pg_temp.u('e1'))->'rows') = 4,
    'HS-1 a marketing manager reads the list');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
      pg_temp.u('e1'), pg_temp.u('ken'))) = '42501', 'HS-1 a marketing manager cannot stop reminders');
END
$hs1mm$;
RESET ROLE;

-- HS-2 / HS-6 as the owner -----------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('owner'));
SET LOCAL ROLE authenticated;
DO $hs2$
DECLARE s jsonb; l jsonb; r jsonb; ken jsonb; sam jsonb; bisi jsonb; pat jsonb; t jsonb;
BEGIN
  s := public.biz_unfinished_checkout_summary(pg_temp.u('e1'));
  PERFORM pg_temp.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(s) k)
      = ARRAY['currency','flagOn','paidAfterReminder','recoveredMinor','reminded','remindersOn','waiting'],
    'HS-2 summary key list is exact');
  PERFORM pg_temp.ok(s = jsonb_build_object('flagOn', true, 'waiting', 4, 'reminded', 1, 'paidAfterReminder', 0,
      'recoveredMinor', 0, 'currency', 'USD', 'remindersOn', true), 'HS-2 summary values (test, open and closed not counted)');
  PERFORM pg_temp.no_contact(s, 'summary');

  l := public.biz_unfinished_checkouts_list(pg_temp.u('e1'));
  PERFORM pg_temp.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(l) k) = ARRAY['flagOn','nextCursor','rows'],
    'HS-2 list envelope key list is exact');
  PERFORM pg_temp.no_contact(l, 'list');
  FOR r IN SELECT * FROM jsonb_array_elements(l->'rows') LOOP
    PERFORM pg_temp.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(r) k)
        = ARRAY['cartLines','currency','id','lastReminder','leftAt','name','nextReminder','reachableBy','status','step','timeline','totalMinor'],
      'HS-2 row key list is exact (' || COALESCE(r->>'name', 'no name') || ')');
    FOR t IN SELECT * FROM jsonb_array_elements(r->'timeline') LOOP
      PERFORM pg_temp.ok((SELECT bool_and(k IN ('at','kind','step','state')) FROM jsonb_object_keys(t) k),
        'HS-2 timeline item keys are at/kind/step/state only');
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok((SELECT array_agg(x->>'id' ORDER BY ord) FROM jsonb_array_elements(l->'rows') WITH ORDINALITY a(x, ord))
      = ARRAY[pg_temp.u('ken'), pg_temp.u('sam'), pg_temp.u('bisi'), pg_temp.u('pat')]::text[],
    'HS-3 only the four waiting people, newest first (no test, open or closed record)');

  SELECT x INTO ken FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.u('ken')::text;
  SELECT x INTO sam FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.u('sam')::text;
  SELECT x INTO bisi FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.u('bisi')::text;
  SELECT x INTO pat FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.u('pat')::text;
  PERFORM pg_temp.ok(ken->'cartLines' = '[{"label":"VIP seat","qty":1},{"label":"General","qty":2}]'::jsonb
      AND (ken->>'totalMinor')::int = 4725 AND ken->>'currency' = 'USD' AND ken->>'step' = 'details',
    'HS-6 cart lines carry ticket names and quantities, with the total');
  PERFORM pg_temp.ok(ken->>'status' = 'waiting' AND ken->'reachableBy' = '["email","sms"]'::jsonb
      AND ken->'nextReminder'->>'kind' = 'reminder_1' AND ken->'lastReminder' = 'null'::jsonb,
    'HS-6 Ken: waiting, reachable by email and SMS, Reminder 1 next');
  PERFORM pg_temp.ok(sam->>'status' = 'reminded' AND sam->'lastReminder'->>'kind' = 'reminder_1'
      AND sam->'nextReminder'->>'kind' = 'reminder_2' AND sam->'reachableBy' = '["email"]'::jsonb,
    'HS-6 Sam: reminded, Reminder 1 sent, Reminder 2 next');
  PERFORM pg_temp.ok(bisi->>'status' = 'unsubscribed' AND bisi->'reachableBy' = '[]'::jsonb,
    'HS-6 Bisi: unsubscribed, not reachable by email');
  PERFORM pg_temp.ok(pat->'name' = 'null'::jsonb AND pat->'reachableBy' = '["sms"]'::jsonb AND pat->'nextReminder' = 'null'::jsonb,
    'HS-6 Pat: no name, reachable by SMS only, no automatic reminder');
  PERFORM pg_temp.ok((SELECT array_agg(x->>'kind' || COALESCE(':' || (x->>'state'), '') ORDER BY ord)
                        FROM jsonb_array_elements(sam->'timeline') WITH ORDINALITY a(x, ord))
      = ARRAY['started','left','reminder_1:sent','reminder_2:due'],
    'HS-6 Sam''s timeline: started, left, Reminder 1 sent, Reminder 2 due');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(bisi->'timeline') x WHERE x->>'kind' = 'unsubscribed'),
    'HS-6 Bisi''s timeline shows Unsubscribed');
  PERFORM pg_temp.no_contact(to_jsonb(public.biz_event_recovered_order_ids(pg_temp.u('e1'))), 'recovered ids');
END
$hs2$;
RESET ROLE;

-- HS-5 stop as the event manager ------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('em'));
SET LOCAL ROLE authenticated;
DO $hs5$
DECLARE a jsonb; b jsonb;
BEGIN
  a := public.biz_unfinished_checkout_stop(pg_temp.u('e1'), pg_temp.u('ken'));
  PERFORM pg_temp.ok(a->>'status' = 'stopped' AND a->'nextReminder' = 'null'::jsonb
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(a->'timeline') x WHERE x->>'kind' = 'reminders_stopped'),
    'HS-5 stop answers the row: stopped, nothing due, Reminders stopped on the timeline');
  PERFORM pg_temp.no_contact(a, 'stop answer');
  b := public.biz_unfinished_checkout_stop(pg_temp.u('e1'), pg_temp.u('ken'));
  PERFORM pg_temp.ok(b->>'status' = 'stopped', 'HS-5 stop is idempotent');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
      pg_temp.u('e2'), pg_temp.u('sam'))) = 'P0002', 'HS-5 a person on another event answers not_found');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
      pg_temp.u('e1'), pg_temp.u('cleo'))) = 'P0002', 'HS-5 a closed record answers not_found');
END
$hs5$;
RESET ROLE;
DO $hs5b$
BEGIN
  PERFORM pg_temp.ok((SELECT NOT reminders_on AND reminders_stopped_at IS NOT NULL AND reminders_stopped_by = pg_temp.u('em')
                        FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')),
    'HS-5 the record has reminders off, with who and when');
  PERFORM pg_temp.ok((SELECT array_agg(state ORDER BY kind) FROM public.unfinished_checkout_messages
                       WHERE unfinished_id = pg_temp.u('ken')) = ARRAY['cancelled','cancelled'],
    'HS-5 both scheduled reminders are cancelled (SC-E3)');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('sam')
                       AND state = 'scheduled') = 1, 'HS-5 another person''s reminders are untouched');
END
$hs5b$;

-- HS-3 paying leaves the list at once; recovered follows ----------------------------------------
INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
  currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
VALUES (pg_temp.u('o_sam'), pg_temp.u('e1'), 'Sam Placeholder', 'SAM@h4928-guest.com', '+12025550399', 4725, 'USD',
        'online_card', 'paid', 'online_checkout', false, now());
SELECT pg_temp.as_user(pg_temp.u('owner'));
SET LOCAL ROLE authenticated;
DO $hs3$
DECLARE s jsonb; l jsonb; ids uuid[];
BEGIN
  l := public.biz_unfinished_checkouts_list(pg_temp.u('e1'));
  s := public.biz_unfinished_checkout_summary(pg_temp.u('e1'));
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.u('sam')::text),
    'HS-3 Sam paid: gone from the list in the same transaction (SC-E2)');
  PERFORM pg_temp.ok((s->>'waiting')::int = 3 AND (s->>'paidAfterReminder')::int = 1 AND (s->>'recoveredMinor')::int = 4725,
    'HS-3 the count drops to 3 and the top card shows what came back');
  ids := public.biz_event_recovered_order_ids(pg_temp.u('e1'));
  PERFORM pg_temp.ok(ids = ARRAY[pg_temp.u('o_sam')], 'HS-3 Orders gets Sam''s order id for "After reminder" (SC-E4)');
  PERFORM pg_temp.ok(public.biz_event_recovered_order_ids(pg_temp.u('e2')) = ARRAY[]::uuid[],
    'HS-3 another event has no recovered orders');
END
$hs3$;
RESET ROLE;

-- HS-7 pages and search ------------------------------------------------------------------------
DO $hs7seed$
DECLARE i int;
BEGIN
  FOR i IN 1..55 LOOP
    PERFORM pg_temp.person('bulk' || i, 'e2', CASE WHEN i = 7 THEN 'Zed 50% Off_Name' ELSE 'Bulk Person ' || i END,
      'bulk' || i || '@h4928-guest.com', NULL, 'unfinished', make_interval(mins => 60 + i));
  END LOOP;
END
$hs7seed$;
SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $hs7$
DECLARE p1 jsonb; p2 jsonb; v_all text[]; q jsonb;
BEGIN
  p1 := public.biz_unfinished_checkouts_list(pg_temp.u('e2'));
  PERFORM pg_temp.ok(jsonb_array_length(p1->'rows') = 50 AND p1->>'nextCursor' IS NOT NULL, 'HS-7 page 1 holds 50 and a cursor');
  p2 := public.biz_unfinished_checkouts_list(pg_temp.u('e2'), (p1->>'nextCursor')::uuid);
  PERFORM pg_temp.ok(jsonb_array_length(p2->'rows') = 6 AND p2->'nextCursor' = 'null'::jsonb,
    'HS-7 page 2 holds the remaining 6 (55 + Eve) and no cursor');
  SELECT array_agg(x->>'id') INTO v_all FROM (
    SELECT jsonb_array_elements(p1->'rows') x UNION ALL SELECT jsonb_array_elements(p2->'rows')) y;
  PERFORM pg_temp.ok(cardinality(v_all) = 56 AND (SELECT count(DISTINCT v) FROM unnest(v_all) v) = 56,
    'HS-7 no overlap and none missed across pages');
  q := public.biz_unfinished_checkouts_list(pg_temp.u('e2'), NULL, '50% off_');
  PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 1 AND q->'rows'->0->>'name' = 'Zed 50% Off_Name',
    'HS-7 the name search is case-insensitive and treats % and _ literally');
  q := public.biz_unfinished_checkouts_list(pg_temp.u('e2'), NULL, 'nobody here');
  PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 0, 'HS-7 a search with no match is empty');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_unfinished_checkouts_list(%L, %L)',
      pg_temp.u('e2'), pg_temp.u('ken'))) = '22023', 'HS-7 another event''s id as a cursor is refused');
END
$hs7$;
RESET ROLE;

-- HS-4 flag off ----------------------------------------------------------------------------------
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
SELECT pg_temp.as_user(pg_temp.u('owner'));
SET LOCAL ROLE authenticated;
DO $hs4$
DECLARE s jsonb; l jsonb;
BEGIN
  l := public.biz_unfinished_checkouts_list(pg_temp.u('e1'));
  s := public.biz_unfinished_checkout_summary(pg_temp.u('e1'));
  PERFORM pg_temp.ok(l = jsonb_build_object('rows', '[]'::jsonb, 'nextCursor', NULL, 'flagOn', false),
    'HS-4 flag off: the list is empty');
  PERFORM pg_temp.ok((s->>'flagOn')::boolean = false AND (s->>'waiting')::int = 0 AND (s->>'reminded')::int = 0,
    'HS-4 flag off: nobody is counted, so the tile is hidden');
  PERFORM pg_temp.ok((s->>'recoveredMinor')::int = 4725, 'HS-4 flag off: what came back stays on the card');
END
$hs4$;
RESET ROLE;

ROLLBACK;
