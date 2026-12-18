-- #4569 (20290218004569): executable PostgreSQL 17 proof. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4569-OWN-OTP-DB | issue #4569 | public.otp_own_codes stores only a 64-hex hash; issue_own_otp allows 5 codes per number per hour (a code whose send failed, voided by void_own_otp, does not count) and retires the person's older live codes; check_own_otp approves the newest live code once, counts wrong tries and locks at 5, and ignores expired, spent or voided codes; the settings table starts empty, accepts one row with channel 'dnd' only; tables and functions are service-role only.
--
-- FAILS-ON-REVERT: without 20290218004569 every block fails (nothing exists).
-- Counting voided sends toward the limit turns R-4 red; dropping the retire
-- step turns R-3 red; dropping the lock turns R-6 red.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4569_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4569 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES ('45690000-0000-4000-a000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't4569a@example.test'),
       ('45690000-0000-4000-a000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't4569b@example.test');

-- R-1 the settings table starts empty, takes one row, 'dnd' only.
SELECT public.t4569_ok((SELECT count(*) = 0 FROM public.otp_termii_sms_settings), 'R-1a settings start empty (inert)');
INSERT INTO public.otp_termii_sms_settings (sender_id, channel, enabled) VALUES ('OE-Alert', 'dnd', true);
SELECT public.t4569_ok((SELECT enabled AND sender_id = 'OE-Alert' FROM public.otp_termii_sms_settings), 'R-1b go-live row accepted');
DO $$ BEGIN
  INSERT INTO public.otp_termii_sms_settings (id, sender_id, channel) VALUES (false, 'OE-Alert', 'dnd');
  RAISE EXCEPTION 'T4569 FAIL: R-1c a second row was accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS  R-1c one row only';
END $$;
DO $$ BEGIN
  UPDATE public.otp_termii_sms_settings SET channel = 'generic';
  RAISE EXCEPTION 'T4569 FAIL: R-1d channel generic was accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS  R-1d dnd only';
END $$;

-- R-2 issue + check: approve once, then nothing live.
DO $$
DECLARE v jsonb;
BEGIN
  v := public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000000', 'sms', repeat('a', 64));
  PERFORM public.t4569_ok(v->>'result' = 'issued' AND (v->>'id') IS NOT NULL, 'R-2a issued');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000000', repeat('b', 64)) = 'wrong', 'R-2b wrong hash is wrong');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000002', '+2348030000000', repeat('a', 64)) = 'none', 'R-2c another person cannot use it');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000000', repeat('a', 64)) = 'approved', 'R-2d right hash approved');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000000', repeat('a', 64)) = 'none', 'R-2e spent code is not reusable');
END $$;

-- R-3 a new code retires the older live one.
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000001', 'sms', repeat('c', 64));
  v := public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000001', 'sms', repeat('d', 64));
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000001', repeat('c', 64)) = 'wrong', 'R-3a older code retired');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000001', repeat('d', 64)) = 'approved', 'R-3b newest code works');
END $$;

-- R-4 hourly limit: 5 per number; voided (failed) sends do not count.
DO $$
DECLARE v jsonb; i int;
BEGIN
  FOR i IN 1..7 LOOP
    v := public.issue_own_otp('45690000-0000-4000-a000-000000000002', '+2348030000002', 'sms', repeat('e', 64));
    PERFORM public.void_own_otp((v->>'id')::uuid);
  END LOOP;
  PERFORM public.t4569_ok(v->>'result' = 'issued', 'R-4a seven failed sends never hit the limit');
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000002', '+2348030000002', repeat('e', 64)) = 'none', 'R-4b a voided code cannot sign in');
  FOR i IN 1..5 LOOP
    v := public.issue_own_otp('45690000-0000-4000-a000-000000000002', '+2348030000002', 'sms', repeat('f', 64));
    PERFORM public.t4569_ok(v->>'result' = 'issued', 'R-4c delivered code ' || i || ' issued');
  END LOOP;
  v := public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000002', 'sms', repeat('f', 64));
  PERFORM public.t4569_ok(v->>'result' = 'rate_limited', 'R-4d sixth delivered code for the number is rate_limited (any person)');
END $$;

-- R-5 expired codes are ignored.
UPDATE public.otp_own_codes SET expires_at = now() - interval '1 second'
 WHERE phone = '+2348030000002' AND consumed_at IS NULL;
SELECT public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000002', '+2348030000002', repeat('f', 64)) = 'none', 'R-5 expired code is none');

-- R-6 five wrong tries lock the code, even against the right one.
DO $$
DECLARE i int;
BEGIN
  PERFORM public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000003', 'whatsapp', repeat('1', 64));
  FOR i IN 1..5 LOOP
    PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000003', repeat('2', 64)) = 'wrong', 'R-6a wrong try ' || i);
  END LOOP;
  PERFORM public.t4569_ok(public.check_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000003', repeat('1', 64)) = 'locked', 'R-6b locked after 5 wrong tries');
END $$;

-- R-7 only a hash is storable; channel and number shapes are enforced.
DO $$ BEGIN
  PERFORM public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000004', 'sms', '123456');
  RAISE EXCEPTION 'T4569 FAIL: R-7a a raw code was stored';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS  R-7a raw code refused';
END $$;
DO $$ BEGIN
  PERFORM public.issue_own_otp('45690000-0000-4000-a000-000000000001', '+2348030000004', 'call', repeat('a', 64));
  RAISE EXCEPTION 'T4569 FAIL: R-7b channel call accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS  R-7b channel sms/whatsapp only';
END $$;

-- R-8 service role only.
SELECT public.t4569_ok(NOT has_table_privilege(r, t, 'SELECT'), 'R-8 ' || r || ' cannot read ' || t)
  FROM unnest(ARRAY['anon', 'authenticated']) AS r,
       unnest(ARRAY['public.otp_own_codes', 'public.otp_termii_sms_settings']) AS t;
SELECT public.t4569_ok(NOT has_function_privilege(r, f, 'EXECUTE'), 'R-8 ' || r || ' cannot run ' || f)
  FROM unnest(ARRAY['anon', 'authenticated']) AS r,
       unnest(ARRAY['public.issue_own_otp(uuid, text, text, text)', 'public.void_own_otp(uuid)', 'public.check_own_otp(uuid, text, text)']) AS f;
SELECT public.t4569_ok(has_function_privilege('service_role', 'public.check_own_otp(uuid, text, text)', 'EXECUTE')
  AND has_table_privilege('service_role', 'public.otp_termii_sms_settings', 'INSERT'), 'R-8 service_role can use them');
SELECT public.t4569_ok((SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.otp_own_codes'::regclass, 'public.otp_termii_sms_settings'::regclass)), 'R-8 RLS on');

ROLLBACK;
