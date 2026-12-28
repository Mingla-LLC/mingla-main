-- MINGLA-INVARIANT: I-5022-CHECK-IN-SERVER-WRITES | issue #5022 | Check-in records are written by the server only; no client role can insert, change or remove one.
-- #5022 step 1a (20290401000000): check-in records are written by the server
-- only. Happy: a scan, a name admit, a roster check-in and undo, a door sale and
-- an RSVP scan still work and leave their records; the team still reads them.
-- Adversarial: every client role is refused every write on both tables.
-- Everything rolls back.
--
-- FAILS-ON-REVERT: without 20290401000000 the first W check fails.
\set ON_ERROR_STOP on
BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_label; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.u(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('50220000-0000-4000-a000-' || lpad(p_n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.pepper() RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT 'issue-5022-check-in-pepper-0123456789abcdef' $f$;
-- Runs p_sql as p_user (NULL: signed out); a json result, or the SQLSTATE and message.
CREATE FUNCTION pg_temp.as_client(p_user uuid, p_sql text, p_result boolean DEFAULT false) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true),
            set_config('request.jwt.claim.role', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END, true),
            set_config('request.jwt.claims', json_build_object('sub', p_user, 'role',
              CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END)::text, true);
    PERFORM set_config('role', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END, true);
    IF p_result THEN EXECUTE p_sql INTO v; ELSE EXECUTE p_sql; v := 'ok'; END IF;
    PERFORM set_config('role', 'none', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('role', 'none', true);
    v := SQLSTATE || ' ' || SQLERRM;
  END;
  PERFORM set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true),
          set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

-- 1 owner, 2 team manager, 3 event scanner, 4 guest; 10 brand, 11 event, 12 tier, 13 RSVP event, 14 RSVP, 15 paid tier.
INSERT INTO auth.users(id, email, confirmed_at)
SELECT pg_temp.u(n), 'i5022-' || n || '@example.test', now() FROM generate_series(1, 4) n;
INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u(1), 'i5022-1@example.test') ON CONFLICT (id) DO NOTHING;
INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency, payout_hold_cutover_at)
VALUES (pg_temp.u(10), pg_temp.u(1), 'Lantern Room', 'lantern-room-5022', 'stripe', 'GB', 'GBP', 'GBP', now() - interval '1 day');
INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
VALUES (pg_temp.u(10), pg_temp.u(2), 'event_manager', now(), now());
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, created_by, is_multi_date, is_recurring)
VALUES (pg_temp.u(11), pg_temp.u(10), 'Lantern Room door night', 'lantern-door-5022', 'event', 'draft', 'draft', 'UTC', 'GBP', pg_temp.u(1), false, false);
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
VALUES (pg_temp.u(11), now() - interval '1 hour', now() + interval '5 hours', 'UTC', true);
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, quantity_total, min_purchase_qty, available_online, available_in_person, display_order)
VALUES (pg_temp.u(12), pg_temp.u(11), 'Entry', 0, 'GBP', true, 100, 1, true, true, 0),
       (pg_temp.u(15), pg_temp.u(11), 'Door', 1500, 'GBP', false, 100, 1, true, true, 1);
SELECT set_config('session_replication_role', 'replica', true);
UPDATE public.events SET status = 'scheduled', visibility = 'public', published_at = now() WHERE id = pg_temp.u(11);
INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone)
VALUES (pg_temp.u(13), pg_temp.u(10), 'Lantern Room free night', 'lantern-free-5022', 'rsvp', 'live', 'private', 'UTC');
INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status, qr_code)
VALUES (pg_temp.u(14), pg_temp.u(13), pg_temp.u(4), 'Door guest', 'going', 'approved',
        'mingla:v1:rsvp:' || pg_temp.u(14) || ':sig:' || repeat('b', 64));
SELECT set_config('session_replication_role', 'origin', true);
INSERT INTO public.event_scanners(event_id, user_id, assigned_by, permissions)
VALUES (pg_temp.u(11), pg_temp.u(3), pg_temp.u(1), '{"scan":true}'), (pg_temp.u(13), pg_temp.u(3), pg_temp.u(1), '{"scan":true}');
SELECT public.biz_comp_issue(pg_temp.u(1), pg_temp.u(11), pg_temp.u(12), NULL,
  (SELECT jsonb_agg(jsonb_build_object('index', g - 1, 'name', 'Door Guest ' || g)) FROM generate_series(1, 4) g),
  NULL, gen_random_uuid(), pg_temp.pepper());
CREATE TEMP TABLE q AS
SELECT row_number() OVER (ORDER BY t.id)::integer n, t.id, t.order_id, t.qr_code FROM public.tickets t WHERE t.event_id = pg_temp.u(11);

-- Refused: every client, every write, both tables.
DO $w$
DECLARE r record; v text; v_before bigint; v_tickets text; v_ins text; v_rins text;
BEGIN
  v_ins := format('INSERT INTO public.scan_events(ticket_id, event_id, scanner_user_id, scan_result, scanned_at, client_offline) VALUES (%L, %L, auth.uid(), ''success'', now(), false)',
    (SELECT id FROM q WHERE n = 4), pg_temp.u(11));
  v_rins := format('INSERT INTO public.rsvp_scan_events(requested_event_id, rsvp_id, scanner_user_id, outcome) VALUES (%L, %L, auth.uid(), ''success'')',
    pg_temp.u(13), pg_temp.u(14));
  SELECT (SELECT count(*) FROM public.scan_events) + (SELECT count(*) FROM public.rsvp_scan_events) INTO v_before;
  SELECT string_agg(status, ',' ORDER BY id) INTO v_tickets FROM public.tickets WHERE event_id = pg_temp.u(11);
  FOR r IN SELECT * FROM (VALUES ('owner', pg_temp.u(1)), ('manager', pg_temp.u(2)), ('escan', pg_temp.u(3)), ('guest', pg_temp.u(4)), ('anon', NULL::uuid)) x(who, id) LOOP
    FOREACH v IN ARRAY ARRAY[v_ins, v_rins] LOOP
      PERFORM pg_temp.ok(format('W-%s-insert %s', r.who, substr(v, 20, 18)), pg_temp.as_client(r.id, v) LIKE '42501 permission denied for table%');
    END LOOP;
    FOREACH v IN ARRAY ARRAY['scan_events', 'rsvp_scan_events'] LOOP
      PERFORM pg_temp.ok(format('W-%s update, delete, truncate %s', r.who, v),
        pg_temp.as_client(r.id, format('UPDATE public.%I SET metadata = metadata', v)) LIKE '42%'
        AND pg_temp.as_client(r.id, format('DELETE FROM public.%I', v)) LIKE '42501 permission denied for table%'
        AND pg_temp.as_client(r.id, format('TRUNCATE public.%I', v)) LIKE '42501 permission denied for table%');
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok('W-nothing was written',
    v_before = (SELECT count(*) FROM public.scan_events) + (SELECT count(*) FROM public.rsvp_scan_events)
    AND v_tickets = (SELECT string_agg(status, ',' ORDER BY id) FROM public.tickets WHERE event_id = pg_temp.u(11)));
END $w$;

-- Still working: every way in at the door.
DO $h$
DECLARE v jsonb; v_t text; v_order uuid; v_n bigint;
BEGIN
  v := public.biz_ticket_scan(pg_temp.u(11), (SELECT qr_code FROM q WHERE n = 1), pg_temp.u(3), pg_temp.pepper());
  PERFORM pg_temp.ok('H-SCAN an event scanner scans a ticket: ' || v::text, v->>'result' = 'success'
    AND EXISTS (SELECT 1 FROM public.scan_events WHERE ticket_id = (SELECT id FROM q WHERE n = 1) AND scan_result = 'success' AND scanner_user_id = pg_temp.u(3)));
  v := public.biz_ticket_scan(pg_temp.u(11), (SELECT qr_code FROM q WHERE n = 1), pg_temp.u(3), pg_temp.pepper());
  PERFORM pg_temp.ok('H-SCAN-AGAIN the second scan is a duplicate: ' || v::text, v->>'result' = 'duplicate');
  v := public.biz_ticket_admit_by_id(pg_temp.u(3), pg_temp.u(11), (SELECT id FROM q WHERE n = 2), pg_temp.pepper());
  PERFORM pg_temp.ok('H-ADMIT admitted by name: ' || v::text, v->>'result' = 'success');

  v_order := (SELECT order_id FROM q WHERE n = 3);
  v_t := pg_temp.as_client(pg_temp.u(2), format('SELECT public.issue_4931_roster_check_in(%L, %L)', pg_temp.u(11), 'order:' || v_order), true);
  PERFORM pg_temp.ok('H-ROSTER the guest list check-in works: ' || v_t, v_t LIKE '{%' AND v_t::jsonb->>'result' = 'success'
    AND EXISTS (SELECT 1 FROM public.scan_events WHERE ticket_id = (SELECT id FROM q WHERE n = 3) AND scan_result = 'success'));
  v_t := pg_temp.as_client(pg_temp.u(2), format('SELECT public.issue_4931_undo_roster_check_in(%L)', v_t::jsonb->>'checkInId'), true);
  PERFORM pg_temp.ok('H-ROSTER-UNDO and can be undone: ' || v_t, v_t LIKE '{%' AND v_t::jsonb->>'result' = 'undone');

  v_t := pg_temp.as_client(pg_temp.u(1), format(
    'SELECT public.biz_door_sale_record(%L, NULL, %L, ''cash'', ''Walk Up'', NULL, NULL, NULL, gen_random_uuid())',
    pg_temp.u(11), jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u(15), 'quantity', 1))), true);
  PERFORM pg_temp.ok('H-DOOR a door sale works: ' || v_t, v_t LIKE '{%' AND jsonb_array_length(v_t::jsonb->'ticketIds') = 1);

  v_t := pg_temp.as_client(pg_temp.u(3), format('SELECT public.biz_rsvp_scan(%L, %L)', pg_temp.u(13),
    (SELECT qr_code FROM public.event_rsvps WHERE id = pg_temp.u(14))), true);
  PERFORM pg_temp.ok('H-RSVP an RSVP pass scans: ' || v_t, v_t LIKE '{%' AND v_t::jsonb->>'result' = 'success'
    AND EXISTS (SELECT 1 FROM public.rsvp_scan_events WHERE rsvp_id = pg_temp.u(14) AND outcome = 'success'));

  -- Reads: the brand team reads the records exactly as before; a guest reads none.
  SELECT count(*) INTO v_n FROM public.scan_events WHERE event_id = pg_temp.u(11);
  v_t := format('SELECT count(*)::text FROM public.scan_events WHERE event_id = %L', pg_temp.u(11));
  PERFORM pg_temp.ok('H-READ the team reads every record of its event', v_n >= 4
    AND pg_temp.as_client(pg_temp.u(1), v_t, true) = v_n::text AND pg_temp.as_client(pg_temp.u(2), v_t, true) = v_n::text
    AND pg_temp.as_client(pg_temp.u(4), v_t, true) = '0');
  PERFORM pg_temp.ok('H-SERVICE the server role still reads and writes',
    has_table_privilege('service_role', 'public.scan_events', 'SELECT') AND has_table_privilege('service_role', 'public.scan_events', 'INSERT')
    AND has_table_privilege('service_role', 'public.rsvp_scan_events', 'INSERT'));
END $h$;

-- Every function that writes these tables runs as its owner, so no caller needs a grant.
SELECT pg_temp.ok('S-DEFINER every writer is a server function', NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind = 'f' AND NOT p.prosecdef
    AND p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?(rsvp_)?scan_events'));

ROLLBACK;
