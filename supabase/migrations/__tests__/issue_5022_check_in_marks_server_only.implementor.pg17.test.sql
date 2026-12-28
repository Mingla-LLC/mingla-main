-- #5022 step 1a (20290401000100): the marks a check-in leaves on a ticket, an
-- RSVP and an RSVP's guest are written by the server only.
-- MINGLA-INVARIANT: I-5022-CHECK-IN-MARKS-SERVER-WRITES | issue #5022 | Only server functions set or change a check-in mark on a ticket, an RSVP or an RSVP guest; every other client write is unchanged.
-- Real PostgreSQL 17, real functions, one transaction, rolled back.
-- FAILS-ON-REVERT: without 20290401000100 the first A check fails.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();
INSERT INTO t50_ids SELECT k, ('50220000-0000-4000-d700-' || lpad(n::text, 12, '0'))::uuid
FROM unnest(ARRAY['scanner', 'finance', 'manager', 'event', 'rsvp_event', 'tier', 'order', 'ticket', 'ticket2', 'rsvp', 'rsvp2', 'plus1']) WITH ORDINALITY x(k, n);
INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
SELECT v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't5022m-' || k || '@example.test', now(), now()
FROM t50_ids WHERE k IN ('scanner', 'finance', 'manager');
SET LOCAL session_replication_role = replica;
INSERT INTO public.brand_team_members (brand_id, user_id, role, accepted_at) VALUES
  (public.t50_id('brand'), public.t50_id('finance'), 'finance_manager', now()), (public.t50_id('brand'), public.t50_id('manager'), 'event_manager', now()),
  (public.t50_id('brand'), public.t50_id('scanner'), 'scanner', now());
INSERT INTO public.events (id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, currency) VALUES
  (public.t50_id('event'), public.t50_id('brand'), public.t50_id('owner'), 'Dust season', 't5022m-1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
  (public.t50_id('rsvp_event'), public.t50_id('brand'), public.t50_id('owner'), 'Dust season free', 't5022m-2', 'rsvp', 'live', 'public', 'UTC', 'USD');
INSERT INTO public.event_dates (event_id, start_at, end_at, is_master, timezone)
SELECT v, now() - interval '1 hour', now() + interval '3 hours', true, 'UTC' FROM t50_ids WHERE k IN ('event', 'rsvp_event');
INSERT INTO public.event_scanners (event_id, user_id, assigned_by, permissions)
SELECT v, public.t50_id('scanner'), public.t50_id('owner'), '{"scan":true}' FROM t50_ids WHERE k IN ('event', 'rsvp_event');
INSERT INTO public.ticket_types (id, event_id, name, price_cents, currency, quantity_total) VALUES (public.t50_id('tier'), public.t50_id('event'), 'GA', 5000, 'USD', 100);
INSERT INTO public.orders (id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, total_cents, currency, payment_status) VALUES
  (public.t50_id('order'), public.t50_id('event'), public.t50_id('buyer'), 'b@example.test', 'Ada', '+15550001111', 10000, 'USD', 'paid');
INSERT INTO public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status, used_at, used_by_scanner_id) VALUES
  (public.t50_id('ticket'), public.t50_id('order'), public.t50_id('tier'), public.t50_id('event'), 'qr-t5022m-1', 'valid', NULL, NULL),
  (public.t50_id('ticket2'), public.t50_id('order'), public.t50_id('tier'), public.t50_id('event'), 'qr-t5022m-2', 'used', now(), public.t50_id('scanner'));
INSERT INTO public.event_rsvps (id, event_id, user_id, guest_name, guest_email, rsvp_status, approval_status, plus_count, qr_code, checked_in_at, checked_in_by) VALUES
  (public.t50_id('rsvp'), public.t50_id('rsvp_event'), public.t50_id('buyer'), 'Ada', 'b@example.test', 'going', 'approved', 1,
   'mingla:v1:rsvp:' || public.t50_id('rsvp') || ':sig:' || repeat('a', 64), NULL, NULL),
  (public.t50_id('rsvp2'), public.t50_id('rsvp_event'), public.t50_id('stranger'), 'Bola', 'c@example.test', 'going', 'approved', 0,
   'mingla:v1:rsvp:' || public.t50_id('rsvp2') || ':sig:' || repeat('b', 64), now(), public.t50_id('scanner'));
INSERT INTO public.event_rsvp_guests (id, rsvp_id, name, email, phone, qr_code) VALUES
  (public.t50_id('plus1'), public.t50_id('rsvp'), 'Chidi', 'd@example.test', '+15550002222', 'mingla:v1:rsvp:' || public.t50_id('plus1') || ':sig:' || repeat('c', 64));
SET LOCAL session_replication_role = origin;
-- Today no client policy or read grant lets anyone reach another person's rows
-- or an RSVP's guests. Open everything here, so what refuses is the new rule.
CREATE POLICY t50_open ON public.tickets TO anon, authenticated USING (true) WITH CHECK (true);
CREATE POLICY t50_open ON public.event_rsvps TO anon, authenticated USING (true) WITH CHECK (true);
CREATE POLICY t50_open ON public.event_rsvp_guests TO anon, authenticated USING (true) WITH CHECK (true);
GRANT SELECT ON public.tickets, public.event_rsvp_guests TO anon, authenticated;

-- A. Refused: every client, every mark, by update and by insert.
CREATE TEMP TABLE t50_writes (n serial, sql text) ON COMMIT DROP;
GRANT ALL ON t50_writes TO PUBLIC;
INSERT INTO t50_writes (sql) VALUES
  ($q$UPDATE public.event_rsvps SET checked_in_at = now(), checked_in_by = auth.uid() WHERE id = public.t50_id('rsvp')$q$),
  ($q$UPDATE public.event_rsvps SET checked_in_at = NULL, checked_in_by = NULL WHERE id = public.t50_id('rsvp2')$q$),
  ($q$UPDATE public.event_rsvps SET checked_in_at = checked_in_at - interval '1 day' WHERE id = public.t50_id('rsvp2')$q$),
  ($q$UPDATE public.event_rsvps SET checked_in_by = public.t50_id('owner2'), guest_name = 'Both at once' WHERE id = public.t50_id('rsvp2')$q$),
  ($q$INSERT INTO public.event_rsvps (event_id, user_id, guest_name, rsvp_status, approval_status, checked_in_at, checked_in_by)
      VALUES (public.t50_id('rsvp_event'), auth.uid(), 'New', 'going', 'pending', now(), public.t50_id('owner'))$q$),
  ($q$UPDATE public.event_rsvp_guests SET checked_in_at = now(), checked_in_by = public.t50_id('owner') WHERE id = public.t50_id('plus1')$q$),
  ($q$INSERT INTO public.event_rsvp_guests (rsvp_id, name, email, phone, checked_in_at, checked_in_by)
      VALUES (public.t50_id('rsvp'), 'New', 'n@example.test', '+15550003333', now(), public.t50_id('owner'))$q$),
  ($q$INSERT INTO public.tickets (order_id, ticket_type_id, event_id, qr_code, status)
      VALUES (public.t50_id('order'), public.t50_id('tier'), public.t50_id('event'), 'qr-t5022m-3', 'used')$q$),
  ($q$INSERT INTO public.tickets (order_id, ticket_type_id, event_id, qr_code, used_at)
      VALUES (public.t50_id('order'), public.t50_id('tier'), public.t50_id('event'), 'qr-t5022m-4', now())$q$),
  ($q$INSERT INTO public.tickets (order_id, ticket_type_id, event_id, qr_code, used_by_scanner_id)
      VALUES (public.t50_id('order'), public.t50_id('tier'), public.t50_id('event'), 'qr-t5022m-5', public.t50_id('owner'))$q$),
  ($q$UPDATE public.tickets SET status = 'used', used_at = now(), used_by_scanner_id = auth.uid() WHERE id = public.t50_id('ticket')$q$),
  ($q$UPDATE public.tickets SET status = 'valid' WHERE id = public.t50_id('ticket2')$q$),
  ($q$UPDATE public.tickets SET used_at = used_at - interval '30 days' WHERE id = public.t50_id('ticket2')$q$),
  ($q$UPDATE public.tickets SET used_by_scanner_id = public.t50_id('owner') WHERE id = public.t50_id('ticket2')$q$);
CREATE FUNCTION public.t50_marks() RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $f$
  SELECT (SELECT string_agg(concat_ws(' ', id, status, used_at, used_by_scanner_id), ',' ORDER BY id) FROM public.tickets WHERE event_id = public.t50_id('event'))
    || (SELECT string_agg(concat_ws(' ', id, checked_in_at, checked_in_by), ',' ORDER BY id) FROM public.event_rsvps WHERE event_id = public.t50_id('rsvp_event'))
    || (SELECT string_agg(concat_ws(' ', id, checked_in_at, checked_in_by), ',' ORDER BY id) FROM public.event_rsvp_guests WHERE rsvp_id = public.t50_id('rsvp')) $f$;
ALTER FUNCTION public.t50_id(text) SECURITY DEFINER;
DO $a$
DECLARE w text; r record; v_before text := public.t50_marks();
BEGIN
  FOREACH w IN ARRAY ARRAY['buyer', 'stranger', 'scanner', 'finance', 'manager', 'owner', 'signed out'] LOOP
    FOR r IN SELECT * FROM t50_writes ORDER BY n LOOP
      PERFORM public.t50_as(CASE WHEN w <> 'signed out' THEN public.t50_id(w) END);
      -- The older ticket rules may refuse first in other cases; here the marks rule must.
      PERFORM public.t50_raises(r.sql, 'check_in_server_only', format('A %s, write %s', w, r.n));
    END LOOP;
  END LOOP;
  PERFORM public.t50_service();
  PERFORM public.t50_eq(public.t50_marks(), v_before, 'A no mark changed');
END $a$;

-- B. Everything else a client writes still works, with today's own policies.
DROP POLICY t50_open ON public.tickets;
DROP POLICY t50_open ON public.event_rsvps;
DROP POLICY t50_open ON public.event_rsvp_guests;
CREATE FUNCTION public.t50_rows(p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer;
BEGIN
  EXECUTE p_sql; GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $f$;
GRANT EXECUTE ON FUNCTION public.t50_rows(text) TO PUBLIC;
SELECT public.t50_as(public.t50_id('buyer'));
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.event_rsvps SET rsvp_status = 'maybe' WHERE id = public.t50_id('rsvp')$q$), 1, 'B1 a guest changes their own answer');
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.event_rsvps SET rsvp_status = 'going', guest_name = 'Ada O', show_me_as_going = true, checked_in_at = NULL, checked_in_by = NULL
  WHERE id = public.t50_id('rsvp')$q$), 1, 'B2 and may send empty marks back with it');
SELECT public.t50_as(public.t50_id('stranger'));
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.event_rsvps SET guest_name = 'Bola A', checked_in_at = checked_in_at, checked_in_by = checked_in_by, rsvp_status = rsvp_status
  WHERE id = public.t50_id('rsvp2')$q$), 1, 'B3 a checked-in guest sends the whole row back unchanged but for the name');
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = public.t50_id('rsvp2')$q$), 1, 'B4 or changes their answer');
SELECT public.t50_as(public.t50_id('owner2'));
SELECT public.t50_eq(public.t50_rows($q$INSERT INTO public.event_rsvps (event_id, user_id, guest_name, rsvp_status, approval_status, checked_in_at)
  VALUES (public.t50_id('rsvp_event'), auth.uid(), 'Dayo', 'going', 'pending', NULL)$q$), 1, 'B5 a new RSVP');
SELECT public.t50_as(public.t50_id('manager'));
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.event_rsvps SET guest_name = 'Ada' WHERE id = public.t50_id('rsvp')$q$), 1, 'B6 the team edits an RSVP');
SELECT public.t50_as(public.t50_id('finance'));
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.tickets SET attendee_name = 'Ada O', status = status, used_at = used_at, used_by_scanner_id = used_by_scanner_id
  WHERE event_id = public.t50_id('event')$q$), 2, 'B7 finance edits tickets, used or not');

-- C. Every server path still writes the marks.
SELECT public.t50_service();
-- 'Maybe' in B1 took the passes back; the server sends new ones.
UPDATE public.event_rsvps SET qr_code = 'mingla:v1:rsvp:' || id || ':sig:' || repeat('a', 64), approval_status = 'approved' WHERE id = public.t50_id('rsvp');
UPDATE public.event_rsvp_guests SET qr_code = 'mingla:v1:rsvp:' || id || ':sig:' || repeat('c', 64) WHERE id = public.t50_id('plus1');
SELECT public.t50_as(public.t50_id('scanner'));
SELECT public.t50_eq(public.biz_rsvp_scan(public.t50_id('rsvp_event'), 'mingla:v1:rsvp:' || public.t50_id('rsvp') || ':sig:' || repeat('a', 64))->>'result', 'success', 'C1 an RSVP is scanned in');
SELECT public.t50_eq(public.biz_rsvp_scan(public.t50_id('rsvp_event'), 'mingla:v1:rsvp:' || public.t50_id('plus1') || ':sig:' || repeat('c', 64))->>'result', 'success', 'C2 so is the guest they brought');
SELECT public.t50_service();
SELECT public.t50_ok((SELECT checked_in_by = public.t50_id('scanner') FROM public.event_rsvps WHERE id = public.t50_id('rsvp'))
  AND (SELECT checked_in_by = public.t50_id('scanner') FROM public.event_rsvp_guests WHERE id = public.t50_id('plus1')), 'C3 both are marked');
SELECT public.t50_as(public.t50_id('manager'));
SELECT public.issue_4931_undo_rsvp_guest_check_in(public.t50_id('plus1'));
SELECT public.t50_service();
SELECT public.t50_ok((SELECT checked_in_at IS NULL FROM public.event_rsvp_guests WHERE id = public.t50_id('plus1')), 'C4 and the guest list can undo it');
SELECT public.t50_as(public.t50_id('manager'));
SELECT public.host_check_in_rsvp_guest(public.t50_id('plus1'));
SELECT public.t50_service();
SELECT public.t50_ok((SELECT checked_in_at IS NOT NULL FROM public.event_rsvp_guests WHERE id = public.t50_id('plus1')), 'C5 or check them in by hand');
SET LOCAL ROLE service_role;
SELECT public.t50_eq(public.t50_rows($q$UPDATE public.tickets SET status = 'used', used_at = now(), used_by_scanner_id = '50220000-0000-4000-d700-000000000002'
  WHERE id = '50220000-0000-4000-d700-000000000008'$q$), 1, 'C6 the service role writes them');
RESET ROLE;
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind = 'f' AND NOT p.prosecdef AND p.proname NOT LIKE 't50\_%'
    AND p.prosrc ~* '(insert\s+into|update)\s+(public\.)?(event_rsvps|event_rsvp_guests|tickets)\M'),
  'C7 every function that writes these tables runs as the server');
SELECT public.t50_ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r
  WHERE has_function_privilege(r, 'public.issue_5022_check_in_marks_guard()', 'EXECUTE')), 'C8 the rule itself cannot be called');
ROLLBACK;
