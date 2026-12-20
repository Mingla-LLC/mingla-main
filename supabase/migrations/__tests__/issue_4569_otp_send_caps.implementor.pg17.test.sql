-- #4569 (20290309004569): executable PostgreSQL 17 proof for the sign-in code
-- send caps. Part 1 runs inside BEGIN ... ROLLBACK; part 2 (two real sessions
-- through dblink) commits its own fixtures and removes them at the end.
--
-- MINGLA-INVARIANT: I-4569-OTP-SEND-CAPS-DB | issue #4569 | reserve_otp_send decides before any sign-in code is sent: country not enabled is country_blocked; a paused country is country_paused; per account per 24 h at most 6 counted codes and 3 numbers (settings row), else rate_limited_account; over 40 codes to a country in 15 min pauses it 1 h, newly_paused once; failed rows never count; account then country advisory locks stop races; deleting an account keeps its rows; service role only.
--
-- FAILS-ON-REVERT: without 20290309004569 every block fails (nothing exists).
-- Counting failed rows turns R-5 red; dropping the distinct-number rule turns
-- R-4 red; dropping the account lock turns R-11a red (both sessions take the
-- 6th slot); dropping the country lock turns R-11b red; reporting
-- newly_paused on every paused call turns R-8 red; a grant to anon or
-- authenticated turns R-2 red.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4569c_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4569C FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT ('45691000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       't4569c' || n || '@example.test'
  FROM generate_series(1, 60) AS n;

CREATE FUNCTION public.t4569c_user(n integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT ('45691000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid
$f$;

CREATE FUNCTION public.t4569c_reserve(p_user integer, p_phone text, p_country text, p_channel text DEFAULT 'sms')
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.reserve_otp_send(public.t4569c_user(p_user), p_phone, p_country, p_channel)
$f$;

-- R-1 seeds: one settings row with the approved numbers; exactly the 42 countries enabled.
SELECT public.t4569c_ok((
  SELECT max_codes_per_account = 6 AND max_numbers_per_account = 3
     AND account_window = interval '24 hours' AND country_spike_threshold = 40
     AND country_spike_window = interval '15 minutes' AND country_pause_duration = interval '1 hour'
    FROM public.otp_send_settings), 'R-1a settings row carries 6 / 3 / 24h / 40 / 15 min / 1 h');
SELECT public.t4569c_ok((SELECT count(*) = 1 FROM public.otp_send_settings), 'R-1b one settings row');
DO $$ BEGIN
  INSERT INTO public.otp_send_settings (id) VALUES (false);
  RAISE EXCEPTION 'T4569C FAIL: R-1c a second settings row was accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS  R-1c settings is one row only';
END $$;
SELECT public.t4569c_ok((
  SELECT array_agg(country ORDER BY country) FROM public.otp_send_countries WHERE enabled
) = (
  SELECT array_agg(c ORDER BY c) FROM unnest(ARRAY[
    'CA','US','CY','AX','AT','BE','HR','CZ','DK','EE','FO','FI','FR','DE',
    'GI','GR','GG','VA','HU','IS','IE','IM','IT','JE','LV','LI','LT','LU',
    'MT','NL','NO','PL','PT','RO','SM','SK','ES','SJ','SE','CH','GB','NG']) AS t(c)
), 'R-1d exactly the 42 approved countries are enabled');
SELECT public.t4569c_ok((SELECT count(*) = 0 FROM public.otp_send_countries WHERE paused_until IS NOT NULL), 'R-1e nothing starts paused');

-- R-2 service role only.
SELECT public.t4569c_ok((
  SELECT bool_and(c.relrowsecurity) FROM pg_class c
   WHERE c.oid IN ('public.otp_send_settings'::regclass, 'public.otp_send_countries'::regclass, 'public.otp_send_ledger'::regclass)
), 'R-2a RLS on for all three tables');
SELECT public.t4569c_ok((
  SELECT NOT bool_or(has_table_privilege(r, t, p))
    FROM unnest(ARRAY['anon', 'authenticated']) AS r,
         unnest(ARRAY['public.otp_send_settings', 'public.otp_send_countries', 'public.otp_send_ledger']) AS t,
         unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
), 'R-2b anon and authenticated hold no table privilege');
SELECT public.t4569c_ok((
  SELECT NOT bool_or(has_function_privilege(r, f, 'EXECUTE'))
    FROM unnest(ARRAY['anon', 'authenticated', 'public']) AS r,
         unnest(ARRAY['public.reserve_otp_send(uuid, text, text, text)', 'public.settle_otp_send(uuid, text, text)']) AS f
), 'R-2c anon, authenticated and PUBLIC cannot execute either function');
SELECT public.t4569c_ok((
  SELECT bool_and(has_function_privilege('service_role', f, 'EXECUTE'))
    FROM unnest(ARRAY['public.reserve_otp_send(uuid, text, text, text)', 'public.settle_otp_send(uuid, text, text)']) AS f
), 'R-2d service_role executes both');
SELECT public.t4569c_ok((
  SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'])
    FROM pg_proc p WHERE p.oid IN ('public.reserve_otp_send(uuid, text, text, text)'::regprocedure, 'public.settle_otp_send(uuid, text, text)'::regprocedure)
), 'R-2e SECURITY DEFINER with an empty search_path');
SAVEPOINT r2;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  PERFORM 1 FROM public.otp_send_ledger;
  RAISE EXCEPTION 'T4569C FAIL: R-2f authenticated read the ledger';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS  R-2f authenticated cannot read the ledger';
END $$;
DO $$ BEGIN
  PERFORM public.reserve_otp_send(gen_random_uuid(), '+14155550100', 'US', 'sms');
  RAISE EXCEPTION 'T4569C FAIL: R-2g authenticated executed reserve_otp_send';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS  R-2g authenticated cannot reserve';
END $$;
ROLLBACK TO SAVEPOINT r2;
SAVEPOINT r2b;
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM 1 FROM public.otp_send_settings;
  RAISE EXCEPTION 'T4569C FAIL: R-2h anon read the settings';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS  R-2h anon cannot read the settings';
END $$;
ROLLBACK TO SAVEPOINT r2b;

-- R-3 six codes per account, every channel together; the 7th of any channel refused.
DO $$
DECLARE v jsonb; ch text;
BEGIN
  FOREACH ch IN ARRAY ARRAY['sms', 'sms', 'sms', 'call', 'call', 'whatsapp'] LOOP
    v := public.t4569c_reserve(1, '+14155550101', 'US', ch);
    PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND (v->>'id') IS NOT NULL, 'R-3a allowed ' || ch);
  END LOOP;
  FOREACH ch IN ARRAY ARRAY['sms', 'call', 'whatsapp'] LOOP
    PERFORM public.t4569c_ok(public.t4569c_reserve(1, '+14155550101', 'US', ch)->>'result' = 'rate_limited_account', 'R-3b 7th refused on ' || ch);
  END LOOP;
  PERFORM public.t4569c_ok((SELECT count(*) = 6 FROM public.otp_send_ledger WHERE user_id = public.t4569c_user(1)), 'R-3c refusals write no ledger row');
  PERFORM public.t4569c_ok(public.t4569c_reserve(2, '+14155550101', 'US')->>'result' = 'allowed', 'R-3d another account is not affected');
END $$;

-- R-4 three distinct numbers; a 4th is refused, a known number still allowed.
DO $$
BEGIN
  PERFORM public.t4569c_ok(public.t4569c_reserve(3, '+14155550201', 'US')->>'result' = 'allowed', 'R-4a number 1');
  PERFORM public.t4569c_ok(public.t4569c_reserve(3, '+447700900201', 'GB')->>'result' = 'allowed', 'R-4b number 2');
  PERFORM public.t4569c_ok(public.t4569c_reserve(3, '+2348030000201', 'NG')->>'result' = 'allowed', 'R-4c number 3');
  PERFORM public.t4569c_ok(public.t4569c_reserve(3, '+14155550204', 'US')->>'result' = 'rate_limited_account', 'R-4d a 4th number refused');
  PERFORM public.t4569c_ok(public.t4569c_reserve(3, '+447700900201', 'GB')->>'result' = 'allowed', 'R-4e a known number still allowed');
END $$;

-- R-5 failed sends do not count; settle is once only and validated.
DO $$
DECLARE v jsonb; i integer;
BEGIN
  FOR i IN 1..10 LOOP
    v := public.t4569c_reserve(4, '+14155550301', 'US');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed', 'R-5a attempt ' || i || ' allowed (earlier ones failed)');
    PERFORM public.t4569c_ok(public.settle_otp_send((v->>'id')::uuid, 'failed', 'twilio_verify'), 'R-5b settled failed ' || i);
  END LOOP;
  PERFORM public.t4569c_ok(NOT public.settle_otp_send((v->>'id')::uuid, 'sent', 'twilio_verify'), 'R-5c a settled row is not settled again');
  PERFORM public.t4569c_ok((SELECT outcome = 'failed' AND provider = 'twilio_verify' AND settled_at IS NOT NULL FROM public.otp_send_ledger WHERE id = (v->>'id')::uuid), 'R-5d row stays failed');
  -- Four distinct numbers all failed: still no number counted.
  FOR i IN 1..4 LOOP
    v := public.t4569c_reserve(5, '+1415555040' || i, 'US');
    PERFORM public.settle_otp_send((v->>'id')::uuid, 'failed', 'termii_own');
  END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(5, '+14155550409', 'US')->>'result' = 'allowed', 'R-5e failed numbers do not count toward 3 numbers');
  v := public.t4569c_reserve(6, '+14155550501', 'US');
  PERFORM public.t4569c_ok(public.settle_otp_send((v->>'id')::uuid, 'sent', 'termii_own'), 'R-5f settled sent');
  BEGIN
    PERFORM public.settle_otp_send((v->>'id')::uuid, 'pending', 'twilio_verify');
    RAISE EXCEPTION 'T4569C FAIL: R-5g settle accepted pending';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-5g settle refuses an unknown outcome';
  END;
  BEGIN
    PERFORM public.settle_otp_send((v->>'id')::uuid, 'sent', 'messagebird');
    RAISE EXCEPTION 'T4569C FAIL: R-5h settle accepted an unknown provider';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-5h settle refuses an unknown provider';
  END;
END $$;

-- R-6 rolling 24-hour window.
DO $$
DECLARE i integer;
BEGIN
  FOR i IN 1..6 LOOP PERFORM public.t4569c_reserve(7, '+14155550601', 'US'); END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'rate_limited_account', 'R-6a capped');
  UPDATE public.otp_send_ledger SET created_at = now() - interval '23 hours 59 minutes' WHERE user_id = public.t4569c_user(7);
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'rate_limited_account', 'R-6b still capped just inside 24 h');
  UPDATE public.otp_send_ledger SET created_at = now() - interval '24 hours 1 minute' WHERE user_id = public.t4569c_user(7);
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'allowed', 'R-6c allowed once they are older than 24 h');
  -- Old numbers drop out of the distinct-number count too.
  PERFORM public.t4569c_reserve(7, '+14155550602', 'US');
  PERFORM public.t4569c_reserve(7, '+14155550603', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550604', 'US')->>'result' = 'rate_limited_account', 'R-6d 4th fresh number refused');
END $$;

-- R-7 country gate: unknown, unlisted, disabled — no ledger row, no lock taken on a bad country.
DO $$
DECLARE before bigint;
BEGIN
  SELECT count(*) INTO before FROM public.otp_send_ledger;
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+221771234567', 'SN')->>'result' = 'country_blocked', 'R-7a Senegal blocked');
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+22890123456', 'TG')->>'result' = 'country_blocked', 'R-7b Togo blocked');
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+18765551234', 'JM')->>'result' = 'country_blocked', 'R-7c Jamaica blocked');
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+18005551234', NULL)->>'result' = 'country_blocked', 'R-7d no country blocked');
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+18005551234', 'usa')->>'result' = 'country_blocked', 'R-7e malformed country blocked');
  UPDATE public.otp_send_countries SET enabled = false WHERE country = 'GB';
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+447700900801', 'GB')->>'result' = 'country_blocked', 'R-7f disabled country blocked');
  UPDATE public.otp_send_countries SET enabled = true WHERE country = 'GB';
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+447700900801', 'GB')->>'result' = 'allowed', 'R-7g re-enabled without a deploy');
  PERFORM public.t4569c_ok((SELECT count(*) = before + 1 FROM public.otp_send_ledger), 'R-7h refusals wrote nothing');
END $$;

-- R-8 spike brake: 40 counted codes to FR in 15 min; the 41st pauses FR for an hour, newly_paused once.
DO $$
DECLARE v jsonb; i integer; v_until timestamptz;
BEGIN
  FOR i IN 1..40 LOOP
    v := public.t4569c_reserve(10 + i, '+3361234' || lpad(i::text, 4, '0'), 'FR');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed', 'R-8a FR code ' || i);
  END LOOP;
  -- A failed send does not count toward the spike.
  v := public.t4569c_reserve(9, '+33612349999', 'FR');
  PERFORM public.t4569c_ok(v->>'result' = 'country_paused' AND (v->>'newly_paused')::boolean, 'R-8b the 41st pauses FR and reports newly_paused');
  SELECT paused_until INTO v_until FROM public.otp_send_countries WHERE country = 'FR';
  PERFORM public.t4569c_ok(v_until BETWEEN now() + interval '59 minutes' AND now() + interval '61 minutes', 'R-8c paused for an hour');
  FOR i IN 1..3 LOOP
    v := public.t4569c_reserve(8, '+33612348888', 'FR', 'call');
    PERFORM public.t4569c_ok(v->>'result' = 'country_paused' AND NOT (v->>'newly_paused')::boolean, 'R-8d later calls paused, not newly ' || i);
  END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(9, '+3225550000', 'BE')->>'result' = 'allowed', 'R-8e other countries unaffected');
  -- Expiry: the hour passes and the 15-minute burst has aged out.
  UPDATE public.otp_send_ledger SET created_at = now() - interval '16 minutes' WHERE country = 'FR';
  UPDATE public.otp_send_countries SET paused_until = now() - interval '1 second' WHERE country = 'FR';
  PERFORM public.t4569c_ok(public.t4569c_reserve(9, '+33612349999', 'FR')->>'result' = 'allowed', 'R-8f an expired pause sends again');
END $$;

DO $$
DECLARE v jsonb; i integer;
BEGIN
  -- Failed rows do not count toward the spike: 45 failed DE codes, then one more is allowed.
  FOR i IN 1..45 LOOP
    v := public.t4569c_reserve(11 + (i % 40), '+4915112' || lpad(i::text, 6, '0'), 'DE');
    PERFORM public.settle_otp_send((v->>'id')::uuid, 'failed', 'twilio_verify');
  END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(52, '+4915112999999', 'DE')->>'result' = 'allowed', 'R-8g failed codes do not count toward a spike');
END $$;

-- R-12 deleting an account keeps its rows in the country 15-minute count
-- (create, send, delete must not dodge the spike brake); only the number and
-- its country remain as personal data.
DO $$
DECLARE v jsonb; i integer;
BEGIN
  FOR i IN 11..50 LOOP
    v := public.t4569c_reserve(i, '+3531234' || lpad(i::text, 5, '0'), 'IE');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed', 'R-12 IE code from account ' || i);
  END LOOP;
  DELETE FROM auth.users WHERE id IN (SELECT public.t4569c_user(n) FROM generate_series(11, 50) AS n);
  PERFORM public.t4569c_ok((SELECT count(*) = 40 FROM public.otp_send_ledger WHERE country = 'IE' AND user_id IS NULL), 'R-12a rows kept with user_id NULL');
  v := public.t4569c_reserve(57, '+353123499999', 'IE');
  PERFORM public.t4569c_ok(v->>'result' = 'country_paused' AND (v->>'newly_paused')::boolean, 'R-12b deleted accounts still trip the IE spike');
  PERFORM public.t4569c_ok((
    SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'otp_send_ledger'
  ) = ARRAY['channel','country','created_at','id','outcome','phone','provider','settled_at','user_id'], 'R-12c ledger columns: no personal data beyond the number and country');
  PERFORM public.t4569c_ok((
    SELECT confdeltype = 'n' FROM pg_constraint
     WHERE conrelid = 'public.otp_send_ledger'::regclass AND contype = 'f'
  ), 'R-12d user_id is ON DELETE SET NULL');
END $$;

-- R-9 every number is editable without a deploy.
DO $$
BEGIN
  UPDATE public.otp_send_settings SET max_codes_per_account = 2, max_numbers_per_account = 1, updated_at = now();
  PERFORM public.t4569c_reserve(53, '+14155550901', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(53, '+14155550902', 'US')->>'result' = 'rate_limited_account', 'R-9a one number when set to 1');
  PERFORM public.t4569c_reserve(53, '+14155550901', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(53, '+14155550901', 'US')->>'result' = 'rate_limited_account', 'R-9b two codes when set to 2');
  UPDATE public.otp_send_settings SET country_spike_threshold = 1, max_codes_per_account = 6, max_numbers_per_account = 3;
  PERFORM public.t4569c_reserve(54, '+35722120001', 'CY');
  PERFORM public.t4569c_ok(public.t4569c_reserve(55, '+35722120002', 'CY')->>'result' = 'country_paused', 'R-9c spike threshold read from settings');
END $$;

-- R-10 bad input raises; no settings row raises (the edge then sends nothing).
DO $$
BEGIN
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(56), '4155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10a non-E.164 accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10a non-E.164 refused';
  END;
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(56), '+14155550100', 'US', 'email');
    RAISE EXCEPTION 'T4569C FAIL: R-10b unknown channel accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10b unknown channel refused';
  END;
  BEGIN
    PERFORM public.reserve_otp_send(NULL, '+14155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10c no user accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10c no user refused';
  END;
  DELETE FROM public.otp_send_settings;
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(56), '+14155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10d decided without a settings row';
  EXCEPTION WHEN no_data_found THEN RAISE NOTICE 'PASS  R-10d no settings row raises (fail closed)';
  END;
END $$;

ROLLBACK;

-- R-11 two real sessions. Fixtures are committed and removed at the end.
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE OR REPLACE FUNCTION pg_temp.t4569c_cleanup() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  DELETE FROM public.otp_send_ledger WHERE user_id::text LIKE '45692000-%';
  DELETE FROM auth.users WHERE id::text LIKE '45692000-%';
  UPDATE public.otp_send_countries SET paused_until = NULL, paused_at = NULL WHERE country = 'PT';
END $f$;
SELECT pg_temp.t4569c_cleanup();

INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT ('45692000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       't4569r' || n || '@example.test'
  FROM generate_series(1, 45) AS n;

-- R-11a five counted codes for one account; two sessions race for the 6th.
INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
SELECT '45692000-0000-4000-a000-000000000001', '+14155551101', 'US', 'sms' FROM generate_series(1, 5);
-- R-11b 39 counted PT codes in the window; two accounts race for the 40th.
INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
SELECT ('45692000-0000-4000-a000-' || lpad((n + 2)::text, 12, '0'))::uuid, '+35191230' || lpad(n::text, 4, '0'), 'PT', 'sms'
  FROM generate_series(1, 39) AS n;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L host=%L port=%L', current_database(), current_user,
                        current_setting('unix_socket_directories'), current_setting('port'));
  v_a text; v_b text; v_c text; v_d text;
  v_waited boolean;
BEGIN
  PERFORM dblink_connect('t4569c_a', v_conn);
  PERFORM dblink_connect('t4569c_b', v_conn);

  -- Session A takes the 6th slot and holds its transaction open for a second.
  -- Session B asks for a different country, so only the ACCOUNT lock can
  -- make it wait.
  PERFORM dblink_send_query('t4569c_a', $q$
    SELECT r->>'result', pg_sleep(1) IS NULL FROM (
      SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000001', '+14155551101', 'US', 'call') AS r) s
  $q$);
  PERFORM pg_sleep(0.2);
  PERFORM dblink_send_query('t4569c_b', $q$
    SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000001', '+447700901101', 'GB', 'sms')->>'result'
  $q$);
  PERFORM pg_sleep(0.2);
  v_waited := dblink_is_busy('t4569c_b') = 1;
  SELECT r INTO v_a FROM dblink_get_result('t4569c_a') AS t(r text, slept boolean);
  SELECT r INTO v_b FROM dblink_get_result('t4569c_b') AS t(r text);
  IF NOT v_waited THEN RAISE EXCEPTION 'T4569C FAIL: R-11a the second session did not wait for the account lock'; END IF;
  IF (v_a, v_b) IS DISTINCT FROM ('allowed', 'rate_limited_account') THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11a two sessions for the 6th slot got %/%', v_a, v_b;
  END IF;
  IF (SELECT count(*) FROM public.otp_send_ledger WHERE user_id = '45692000-0000-4000-a000-000000000001') <> 6 THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11a the account holds more than 6 codes';
  END IF;
  RAISE NOTICE 'PASS  R-11a two sessions cannot both take the 6th slot';
  -- dblink needs one more get_result per query (the empty set) before reuse.
  PERFORM * FROM dblink_get_result('t4569c_a') AS t(r text, slept boolean);
  PERFORM * FROM dblink_get_result('t4569c_b') AS t(r text);

  -- Two different accounts race for PT's 40th code: one allowed, one pauses PT.
  UPDATE public.otp_send_settings SET country_spike_threshold = 40;
  PERFORM dblink_send_query('t4569c_a', $q$
    SELECT r->>'result', pg_sleep(1) IS NULL FROM (
      SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000043', '+351912340043', 'PT', 'sms') AS r) s
  $q$);
  PERFORM pg_sleep(0.2);
  PERFORM dblink_send_query('t4569c_b', $q$
    SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000044', '+351912340044', 'PT', 'sms')->>'result'
  $q$);
  PERFORM pg_sleep(0.2);
  v_waited := dblink_is_busy('t4569c_b') = 1;
  SELECT r INTO v_c FROM dblink_get_result('t4569c_a') AS t(r text, slept boolean);
  SELECT r INTO v_d FROM dblink_get_result('t4569c_b') AS t(r text);
  IF NOT v_waited THEN RAISE EXCEPTION 'T4569C FAIL: R-11b the second account did not wait for the country lock'; END IF;
  IF (v_c, v_d) IS DISTINCT FROM ('allowed', 'country_paused') THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11b two accounts for PT''s 40th code got %/%', v_c, v_d;
  END IF;
  IF (SELECT count(*) FROM public.otp_send_ledger WHERE country = 'PT' AND user_id::text LIKE '45692000-%') <> 40 THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11b PT went past 40 codes';
  END IF;
  RAISE NOTICE 'PASS  R-11b two accounts cannot both take a country''s last slot';

  PERFORM dblink_disconnect('t4569c_a');
  PERFORM dblink_disconnect('t4569c_b');
END;
$race$;

SELECT pg_temp.t4569c_cleanup();
\echo 'issue #4569 sign-in code send caps passed (R-1 .. R-11)'
