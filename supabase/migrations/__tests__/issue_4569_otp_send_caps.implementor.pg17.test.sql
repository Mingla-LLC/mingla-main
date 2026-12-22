-- #4569 (20290309234569): executable PostgreSQL 17 proof for the sign-in code
-- send caps. Part 1 runs inside BEGIN ... ROLLBACK; part 2 (two real sessions
-- through dblink) commits its own fixtures and removes them at the end.
--
-- MINGLA-INVARIANT: I-4569-OTP-SEND-CAPS-DB | issue #4569 | reserve_otp_send decides before any sign-in code is sent: a country not enabled is country_blocked; per account per 24 h at most 10 counted codes and 3 numbers, else rate_limited_account; nothing else refuses: more than 40 codes to a country in 15 min, or 150 in an hour, only returns an alert, once an hour each; failed rows never count; a per-account lock stops races; deleted accounts keep their rows; rows older than 30 days are purged; service role only.
--
-- FAILS-ON-REVERT: without 20290309234569 every block fails (nothing exists).
-- Counting failed rows turns R-5 red; dropping the distinct-number rule turns
-- R-4 red; dropping the account lock turns R-11a red (both sessions take the
-- 10th slot); any refusal for cross-account volume turns R-8 red; an alert on
-- every code instead of once an hour turns R-8 / R-11b red; alert bookkeeping
-- that can fail the send turns R-8h red; a cancel or unbounded lock wait in
-- the alert block that fails the send turns R-14 red; deleting rows with the account turns
-- R-12 red; no purge turns R-13 red; a grant to anon or authenticated turns
-- R-2 red.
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
  FROM generate_series(1, 400) AS n;

CREATE FUNCTION public.t4569c_user(n integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT ('45691000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid
$f$;

CREATE FUNCTION public.t4569c_reserve(p_user integer, p_phone text, p_country text, p_channel text DEFAULT 'sms')
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.reserve_otp_send(public.t4569c_user(p_user), p_phone, p_country, p_channel)
$f$;

-- R-1 seeds: one settings row with the approved numbers; exactly the 42 countries enabled.
SELECT public.t4569c_ok((
  SELECT max_codes_per_account = 10 AND max_numbers_per_account = 3
     AND account_window = interval '24 hours'
     AND country_alert_threshold = 40 AND country_alert_window = interval '15 minutes'
     AND global_alert_threshold = 150 AND global_alert_window = interval '1 hour'
     AND alert_cooldown = interval '1 hour' AND ledger_retention = interval '30 days'
    FROM public.otp_send_settings), 'R-1a settings row carries 10 / 3 / 24h, alerts 40 per 15 min and 150 per hour, once an hour, 30-day retention');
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
SELECT public.t4569c_ok((SELECT count(*) = 0 FROM public.otp_send_alerts), 'R-1e no alert has fired');
SELECT public.t4569c_ok(NOT EXISTS (
  SELECT 1 FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'otp_send_countries' AND column_name LIKE 'paused%'
), 'R-1f no country pause state exists');

-- R-2 service role only.
SELECT public.t4569c_ok((
  SELECT bool_and(c.relrowsecurity) FROM pg_class c
   WHERE c.oid IN ('public.otp_send_settings'::regclass, 'public.otp_send_countries'::regclass,
                   'public.otp_send_alerts'::regclass, 'public.otp_send_ledger'::regclass)
), 'R-2a RLS on for all four tables');
SELECT public.t4569c_ok((
  SELECT NOT bool_or(has_table_privilege(r, t, p))
    FROM unnest(ARRAY['anon', 'authenticated']) AS r,
         unnest(ARRAY['public.otp_send_settings', 'public.otp_send_countries', 'public.otp_send_alerts', 'public.otp_send_ledger']) AS t,
         unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
), 'R-2b anon and authenticated hold no table privilege');
SELECT public.t4569c_ok((
  SELECT NOT bool_or(has_function_privilege(r, f, 'EXECUTE'))
    FROM unnest(ARRAY['anon', 'authenticated', 'public']) AS r,
         unnest(ARRAY['public.reserve_otp_send(uuid, text, text, text)', 'public.settle_otp_send(uuid, text, text)', 'public.purge_otp_send_ledger()']) AS f
), 'R-2c anon, authenticated and PUBLIC cannot execute any of the functions');
SELECT public.t4569c_ok((
  SELECT bool_and(has_function_privilege('service_role', f, 'EXECUTE'))
    FROM unnest(ARRAY['public.reserve_otp_send(uuid, text, text, text)', 'public.settle_otp_send(uuid, text, text)', 'public.purge_otp_send_ledger()']) AS f
), 'R-2d service_role executes all three');
SELECT public.t4569c_ok((
  SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=""'])
    FROM pg_proc p WHERE p.oid IN ('public.reserve_otp_send(uuid, text, text, text)'::regprocedure,
                                   'public.settle_otp_send(uuid, text, text)'::regprocedure,
                                   'public.purge_otp_send_ledger()'::regprocedure)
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
DO $$ BEGIN
  PERFORM public.purge_otp_send_ledger();
  RAISE EXCEPTION 'T4569C FAIL: R-2i anon ran the purge';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS  R-2i anon cannot purge';
END $$;
ROLLBACK TO SAVEPOINT r2b;

-- R-3 ten codes per account, every channel together; the 11th of any channel refused.
DO $$
DECLARE v jsonb; ch text;
BEGIN
  FOREACH ch IN ARRAY ARRAY['sms', 'sms', 'sms', 'sms', 'sms', 'call', 'call', 'call', 'whatsapp', 'whatsapp'] LOOP
    v := public.t4569c_reserve(1, '+14155550101', 'US', ch);
    PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND (v->>'id') IS NOT NULL AND v->'alerts' = '[]'::jsonb, 'R-3a allowed ' || ch);
  END LOOP;
  FOREACH ch IN ARRAY ARRAY['sms', 'call', 'whatsapp'] LOOP
    PERFORM public.t4569c_ok(public.t4569c_reserve(1, '+14155550101', 'US', ch)->>'result' = 'rate_limited_account', 'R-3b 11th refused on ' || ch);
  END LOOP;
  PERFORM public.t4569c_ok((SELECT count(*) = 10 FROM public.otp_send_ledger WHERE user_id = public.t4569c_user(1)), 'R-3c refusals write no ledger row');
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
  FOR i IN 1..15 LOOP
    v := public.t4569c_reserve(4, '+14155550301', 'US');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed', 'R-5a attempt ' || i || ' allowed (earlier ones failed)');
    PERFORM public.t4569c_ok(public.settle_otp_send((v->>'id')::uuid, 'failed', 'twilio_verify'), 'R-5b settled failed ' || i);
  END LOOP;
  PERFORM public.t4569c_ok(NOT public.settle_otp_send((v->>'id')::uuid, 'sent', 'twilio_verify'), 'R-5c a settled row is not settled again');
  PERFORM public.t4569c_ok((SELECT outcome = 'failed' AND provider = 'twilio_verify' AND settled_at IS NOT NULL FROM public.otp_send_ledger WHERE id = (v->>'id')::uuid), 'R-5d row stays failed');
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
  FOR i IN 1..10 LOOP PERFORM public.t4569c_reserve(7, '+14155550601', 'US'); END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'rate_limited_account', 'R-6a capped');
  UPDATE public.otp_send_ledger SET created_at = now() - interval '23 hours 59 minutes' WHERE user_id = public.t4569c_user(7);
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'rate_limited_account', 'R-6b still capped just inside 24 h');
  UPDATE public.otp_send_ledger SET created_at = now() - interval '24 hours 1 minute' WHERE user_id = public.t4569c_user(7);
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550601', 'US')->>'result' = 'allowed', 'R-6c allowed once they are older than 24 h');
  PERFORM public.t4569c_reserve(7, '+14155550602', 'US');
  PERFORM public.t4569c_reserve(7, '+14155550603', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(7, '+14155550604', 'US')->>'result' = 'rate_limited_account', 'R-6d 4th fresh number refused');
END $$;

-- R-7 the country kill switch: unknown, unlisted, disabled — no ledger row.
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
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+447700900801', 'GB')->>'result' = 'country_blocked', 'R-7f switched-off country blocked');
  UPDATE public.otp_send_countries SET enabled = true WHERE country = 'GB';
  PERFORM public.t4569c_ok(public.t4569c_reserve(8, '+447700900801', 'GB')->>'result' = 'allowed', 'R-7g switched back on without a deploy');
  PERFORM public.t4569c_ok((SELECT count(*) = before + 1 FROM public.otp_send_ledger), 'R-7h refusals wrote nothing');
END $$;

-- R-8 country spike is ALERT ONLY: the 41st FR code in 15 min is allowed and
-- carries the alert; later codes are allowed with no alert until the hour passes.
DO $$
DECLARE v jsonb; i integer;
BEGIN
  FOR i IN 1..40 LOOP
    v := public.t4569c_reserve(10 + i, '+3361234' || lpad(i::text, 4, '0'), 'FR');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '[]'::jsonb, 'R-8a FR code ' || i || ', no alert');
  END LOOP;
  v := public.t4569c_reserve(60, '+33612349999', 'FR');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '["country"]'::jsonb, 'R-8b the 41st is ALLOWED and raises the FR alert');
  PERFORM public.t4569c_ok((SELECT last_alert_at = now() FROM public.otp_send_alerts WHERE scope = 'country:FR'), 'R-8c the alert time is stored');
  FOR i IN 1..20 LOOP
    v := public.t4569c_reserve(60 + i, '+33612348' || lpad(i::text, 3, '0'), 'FR', 'call');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '[]'::jsonb, 'R-8d later code ' || i || ' allowed, no second alert');
  END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(81, '+3225550000', 'BE')->'alerts' = '[]'::jsonb, 'R-8e other countries carry no alert');
  -- Failed codes do not count toward a spike.
  FOR i IN 1..45 LOOP
    v := public.t4569c_reserve(100 + i, '+4915112' || lpad(i::text, 6, '0'), 'DE');
    PERFORM public.settle_otp_send((v->>'id')::uuid, 'failed', 'twilio_verify');
  END LOOP;
  PERFORM public.t4569c_ok(public.t4569c_reserve(146, '+4915112999999', 'DE')->'alerts' = '[]'::jsonb, 'R-8f failed codes do not count toward a spike');
  -- An hour later and still spiking: one more FR alert.
  UPDATE public.otp_send_alerts SET last_alert_at = now() - interval '1 hour' WHERE scope = 'country:FR';
  v := public.t4569c_reserve(82, '+33612347777', 'FR');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '["country"]'::jsonb, 'R-8g after the hour the alert fires again');
  -- Alert bookkeeping that fails still allows the code.
  ALTER TABLE public.otp_send_alerts ADD CONSTRAINT t4569c_break CHECK (scope = 'nothing') NOT VALID;
  DELETE FROM public.otp_send_alerts WHERE scope = 'country:FR';
  v := public.t4569c_reserve(83, '+33612346666', 'FR');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND (v->>'id') IS NOT NULL AND v->'alerts' = '["bookkeeping_failed"]'::jsonb, 'R-8h failed alert bookkeeping still allows the code');
  PERFORM public.t4569c_ok((SELECT count(*) = 1 FROM public.otp_send_ledger WHERE id = (v->>'id')::uuid), 'R-8i and its ledger row is kept');
  ALTER TABLE public.otp_send_alerts DROP CONSTRAINT t4569c_break;
END $$;

-- R-8G global spike is ALERT ONLY: more than 150 counted codes in an hour.
DO $$
DECLARE v jsonb; i integer; n integer;
BEGIN
  DELETE FROM public.otp_send_ledger;
  DELETE FROM public.otp_send_alerts;
  -- 150 codes in the last hour, spread so no country passes 40 in 15 minutes.
  FOR i IN 1..150 LOOP
    v := public.t4569c_reserve(150 + i, '+1415' || lpad(i::text, 7, '0'),
                               (ARRAY['US','GB','NG','FR','DE'])[1 + i % 5]);
    PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '[]'::jsonb, 'R-8G-a code ' || i || ', no alert');
  END LOOP;
  v := public.t4569c_reserve(301, '+14150009999', 'US');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '["global"]'::jsonb, 'R-8G-b the 151st in the hour is allowed and raises the global alert');
  v := public.t4569c_reserve(302, '+14150009998', 'US');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '[]'::jsonb, 'R-8G-c once an hour');
  -- Codes older than the hour leave the global window.
  DELETE FROM public.otp_send_alerts;
  UPDATE public.otp_send_ledger SET created_at = now() - interval '61 minutes';
  v := public.t4569c_reserve(303, '+14150009997', 'US');
  PERFORM public.t4569c_ok(v->'alerts' = '[]'::jsonb, 'R-8G-d the window rolls');
END $$;

-- R-9 every number is editable without a deploy.
DO $$
DECLARE v jsonb;
BEGIN
  UPDATE public.otp_send_settings SET max_codes_per_account = 2, max_numbers_per_account = 1, updated_at = now();
  PERFORM public.t4569c_reserve(353, '+14155550901', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(353, '+14155550902', 'US')->>'result' = 'rate_limited_account', 'R-9a one number when set to 1');
  PERFORM public.t4569c_reserve(353, '+14155550901', 'US');
  PERFORM public.t4569c_ok(public.t4569c_reserve(353, '+14155550901', 'US')->>'result' = 'rate_limited_account', 'R-9b two codes when set to 2');
  UPDATE public.otp_send_settings SET country_alert_threshold = 1, max_codes_per_account = 10, max_numbers_per_account = 3;
  PERFORM public.t4569c_reserve(354, '+35722120001', 'CY');
  v := public.t4569c_reserve(355, '+35722120002', 'CY');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '["country"]'::jsonb, 'R-9c alert threshold read from settings; still allowed');
END $$;

-- R-10 bad input raises; no settings row raises (the edge then sends nothing).
DO $$
BEGIN
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(356), '4155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10a non-E.164 accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10a non-E.164 refused';
  END;
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(356), '+14155550100', 'US', 'email');
    RAISE EXCEPTION 'T4569C FAIL: R-10b unknown channel accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10b unknown channel refused';
  END;
  BEGIN
    PERFORM public.reserve_otp_send(NULL, '+14155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10c no user accepted';
  EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'PASS  R-10c no user refused';
  END;
END $$;

-- R-12 deleting an account keeps its rows in the spike counts; only the number
-- and its country remain as personal data.
DO $$
DECLARE v jsonb; i integer;
BEGIN
  UPDATE public.otp_send_settings SET country_alert_threshold = 40;
  DELETE FROM public.otp_send_alerts;
  FOR i IN 1..40 LOOP
    v := public.t4569c_reserve(360 + i - 1, '+3531234' || lpad(i::text, 5, '0'), 'IE');
    PERFORM public.t4569c_ok(v->>'result' = 'allowed', 'R-12 IE code from account ' || i);
  END LOOP;
  DELETE FROM auth.users WHERE id IN (SELECT public.t4569c_user(n) FROM generate_series(360, 399) AS n);
  PERFORM public.t4569c_ok((SELECT count(*) = 40 FROM public.otp_send_ledger WHERE country = 'IE' AND user_id IS NULL), 'R-12a rows kept with user_id NULL');
  v := public.t4569c_reserve(400, '+353123499999', 'IE');
  PERFORM public.t4569c_ok(v->>'result' = 'allowed' AND v->'alerts' = '["country"]'::jsonb, 'R-12b deleted accounts still count toward the IE alert');
  PERFORM public.t4569c_ok((
    SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'otp_send_ledger'
  ) = ARRAY['channel','country','created_at','id','outcome','phone','provider','settled_at','user_id'], 'R-12c ledger columns: no personal data beyond the number and country');
  PERFORM public.t4569c_ok((
    SELECT confdeltype = 'n' FROM pg_constraint
     WHERE conrelid = 'public.otp_send_ledger'::regclass AND contype = 'f'
  ), 'R-12d user_id is ON DELETE SET NULL');
END $$;

-- R-13 retention: rows older than 30 days are purged; newer ones stay.
DO $$
DECLARE v_old uuid; v_new uuid; v_deleted integer;
BEGIN
  INSERT INTO public.otp_send_ledger (user_id, phone, country, channel, created_at)
  VALUES (NULL, '+14155551301', 'US', 'sms', now() - interval '30 days 1 minute') RETURNING id INTO v_old;
  INSERT INTO public.otp_send_ledger (user_id, phone, country, channel, created_at)
  VALUES (NULL, '+14155551302', 'US', 'sms', now() - interval '29 days 23 hours') RETURNING id INTO v_new;
  v_deleted := public.purge_otp_send_ledger();
  PERFORM public.t4569c_ok(v_deleted >= 1, 'R-13a purge reports what it deleted');
  PERFORM public.t4569c_ok(NOT EXISTS (SELECT 1 FROM public.otp_send_ledger WHERE id = v_old), 'R-13b a 30-day-old row is gone');
  PERFORM public.t4569c_ok(EXISTS (SELECT 1 FROM public.otp_send_ledger WHERE id = v_new), 'R-13c a newer row stays');
  PERFORM public.t4569c_ok(NOT EXISTS (SELECT 1 FROM public.otp_send_ledger WHERE created_at < now() - interval '30 days'), 'R-13d nothing older than 30 days is left');
  PERFORM public.t4569c_ok(EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'otp_send_ledger' AND indexname = 'otp_send_ledger_created_idx'
  ), 'R-13e the purge has its created_at index');
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron')
     AND current_database() = COALESCE(current_setting('cron.database_name', true), 'postgres') THEN
    PERFORM public.t4569c_ok(EXISTS (
      SELECT 1 FROM cron.job WHERE jobname = 'issue_4569_otp_send_ledger_purge'
        AND command = 'SELECT public.purge_otp_send_ledger()' AND schedule = '41 * * * *'
    ), 'R-13f pg_cron runs the purge hourly');
  ELSE
    RAISE NOTICE 'SKIP  R-13f pg_cron is not installed in this database';
  END IF;
END $$;

-- R-10d no settings row raises (last: it removes the row).
DO $$
BEGIN
  DELETE FROM public.otp_send_settings;
  BEGIN
    PERFORM public.reserve_otp_send(public.t4569c_user(356), '+14155550100', 'US', 'sms');
    RAISE EXCEPTION 'T4569C FAIL: R-10d decided without a settings row';
  EXCEPTION WHEN no_data_found THEN RAISE NOTICE 'PASS  R-10d no settings row raises (fail closed)';
  END;
END $$;

ROLLBACK;

-- R-11 two real sessions. Fixtures are committed and removed at the end.
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE OR REPLACE FUNCTION pg_temp.t4569c_cleanup() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  DELETE FROM public.otp_send_ledger WHERE user_id::text LIKE '45692000-%' OR phone LIKE '+3519123%';
  DELETE FROM auth.users WHERE id::text LIKE '45692000-%';
  DELETE FROM public.otp_send_alerts WHERE scope = 'country:PT';
END $f$;
SELECT pg_temp.t4569c_cleanup();

INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT ('45692000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       't4569r' || n || '@example.test'
  FROM generate_series(1, 45) AS n;

-- R-11a nine counted codes for one account; two sessions race for the 10th.
INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
SELECT '45692000-0000-4000-a000-000000000001', '+14155551101', 'US', 'sms' FROM generate_series(1, 9);
-- The race connections log in over TCP with the runner's password (CI's database
-- needs one; a local trust database accepts the empty default), as #4541's race suite does.
\getenv t4569c_pw PGPASSWORD
\if :{?t4569c_pw}
\else
\set t4569c_pw ''
\endif
SELECT set_config('t4569c.pw', :'t4569c_pw', false);

-- R-11b 40 counted PT codes in the window; two accounts race past the threshold.
INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
SELECT ('45692000-0000-4000-a000-' || lpad((n + 2)::text, 12, '0'))::uuid, '+35191230' || lpad(n::text, 4, '0'), 'PT', 'sms'
  FROM generate_series(1, 40) AS n;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=127.0.0.1 port=%L', current_database(), current_user,
                        current_setting('t4569c.pw'), current_setting('port'));
  v_a text; v_b text; v_c jsonb; v_d jsonb;
  v_waited boolean;
BEGIN
  PERFORM dblink_connect('t4569c_a', v_conn);
  PERFORM dblink_connect('t4569c_b', v_conn);

  -- Session A takes the 10th slot and holds its transaction open for a second.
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
    RAISE EXCEPTION 'T4569C FAIL: R-11a two sessions for the 10th slot got %/%', v_a, v_b;
  END IF;
  IF (SELECT count(*) FROM public.otp_send_ledger WHERE user_id = '45692000-0000-4000-a000-000000000001') <> 10 THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11a the account holds more than 10 codes';
  END IF;
  RAISE NOTICE 'PASS  R-11a two sessions cannot both take the 10th slot';
  -- dblink needs one more get_result per query (the empty set) before reuse.
  PERFORM * FROM dblink_get_result('t4569c_a') AS t(r text, slept boolean);
  PERFORM * FROM dblink_get_result('t4569c_b') AS t(r text);

  -- Two accounts race past PT's threshold at once: BOTH are allowed (no one
  -- is refused for other people's volume) and exactly ONE carries the alert.
  PERFORM dblink_send_query('t4569c_a', $q$
    SELECT r, pg_sleep(1) IS NULL FROM (
      SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000043', '+351912340043', 'PT', 'sms') AS r) s
  $q$);
  PERFORM pg_sleep(0.2);
  PERFORM dblink_send_query('t4569c_b', $q$
    SELECT public.reserve_otp_send('45692000-0000-4000-a000-000000000044', '+351912340044', 'PT', 'sms')
  $q$);
  SELECT r INTO v_c FROM dblink_get_result('t4569c_a') AS t(r jsonb, slept boolean);
  SELECT r INTO v_d FROM dblink_get_result('t4569c_b') AS t(r jsonb);
  IF v_c->>'result' <> 'allowed' OR v_d->>'result' <> 'allowed' THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11b a spike refused someone: % / %', v_c, v_d;
  END IF;
  IF (SELECT count(*) FROM (VALUES (v_c->'alerts'), (v_d->'alerts')) AS x(a) WHERE a = '["country"]'::jsonb) <> 1 THEN
    RAISE EXCEPTION 'T4569C FAIL: R-11b expected exactly one PT alert, got % / %', v_c->'alerts', v_d->'alerts';
  END IF;
  RAISE NOTICE 'PASS  R-11b two accounts past the threshold at once: both allowed, one alert';
  PERFORM * FROM dblink_get_result('t4569c_a') AS t(r jsonb, slept boolean);
  PERFORM * FROM dblink_get_result('t4569c_b') AS t(r jsonb);

  PERFORM dblink_disconnect('t4569c_a');
  PERFORM dblink_disconnect('t4569c_b');
END;
$race$;

-- R-14 nothing in the alert block can fail the send. Another session holds
-- the LU alert row while this one crosses the LU threshold:
--   a) a statement timeout fires INSIDE the alert block (query_canceled);
--   b) no timeout: the bounded 2-second lock wait gives up (lock_not_available).
-- Both answer 'allowed' with bookkeeping_failed and keep the ledger row.
INSERT INTO public.otp_send_ledger (user_id, phone, country, channel)
SELECT ('45692000-0000-4000-a000-' || lpad((n % 40 + 2)::text, 12, '0'))::uuid, '+3526211' || lpad(n::text, 5, '0'), 'LU', 'sms'
  FROM generate_series(1, 40) AS n;
INSERT INTO public.otp_send_alerts (scope, last_alert_at) VALUES ('country:LU', now() - interval '2 hours')
ON CONFLICT (scope) DO UPDATE SET last_alert_at = EXCLUDED.last_alert_at;
CREATE TEMP TABLE t4569c_r14 (label text, r jsonb, took interval);

SELECT dblink_connect('t4569c_x', format('dbname=%L user=%L password=%L host=127.0.0.1 port=%L', current_database(), current_user,
                      current_setting('t4569c.pw'), current_setting('port')));
SELECT dblink_send_query('t4569c_x', $q$
  SELECT count(*)::int FROM (SELECT scope FROM public.otp_send_alerts WHERE scope = 'country:LU' FOR UPDATE) s, pg_sleep(3)
$q$);
SELECT pg_sleep(0.3);
SET statement_timeout = '700ms';
INSERT INTO t4569c_r14
SELECT 'timeout', public.reserve_otp_send('45692000-0000-4000-a000-000000000045', '+352621199901', 'LU', 'sms'), clock_timestamp() - now();
RESET statement_timeout;
SELECT * FROM dblink_get_result('t4569c_x') AS t(n int);
SELECT * FROM dblink_get_result('t4569c_x') AS t(n int);

SELECT dblink_send_query('t4569c_x', $q$
  SELECT count(*)::int FROM (SELECT scope FROM public.otp_send_alerts WHERE scope = 'country:LU' FOR UPDATE) s, pg_sleep(3.5)
$q$);
SELECT pg_sleep(0.3);
INSERT INTO t4569c_r14
SELECT 'lock_wait', public.reserve_otp_send('45692000-0000-4000-a000-000000000045', '+352621199901', 'LU', 'call'), clock_timestamp() - now();
SELECT * FROM dblink_get_result('t4569c_x') AS t(n int);
SELECT * FROM dblink_get_result('t4569c_x') AS t(n int);
SELECT dblink_disconnect('t4569c_x');

DO $r14$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM t4569c_r14 ORDER BY label LOOP
    IF v.r->>'result' <> 'allowed' OR v.r->'alerts' <> '["bookkeeping_failed"]'::jsonb THEN
      RAISE EXCEPTION 'T4569C FAIL: R-14 % answered %', v.label, v.r;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.otp_send_ledger WHERE id = (v.r->>'id')::uuid AND country = 'LU') THEN
      RAISE EXCEPTION 'T4569C FAIL: R-14 % lost its ledger row', v.label;
    END IF;
    RAISE NOTICE 'PASS  R-14 % inside the alert block: allowed, bookkeeping_failed, ledger row kept (took %)', v.label, v.took;
  END LOOP;
  IF (SELECT count(*) FROM t4569c_r14) <> 2 THEN RAISE EXCEPTION 'T4569C FAIL: R-14 expected two answers'; END IF;
  IF (SELECT took FROM t4569c_r14 WHERE label = 'lock_wait') > interval '3 seconds' THEN
    RAISE EXCEPTION 'T4569C FAIL: R-14 the alert lock wait was not bounded';
  END IF;
  IF current_setting('lock_timeout') <> '0' THEN
    RAISE EXCEPTION 'T4569C FAIL: R-14 the 2-second lock_timeout leaked out of the call (%)', current_setting('lock_timeout');
  END IF;
END;
$r14$;
DELETE FROM public.otp_send_ledger WHERE country = 'LU' AND phone LIKE '+352621%';
DELETE FROM public.otp_send_alerts WHERE scope = 'country:LU';

SELECT pg_temp.t4569c_cleanup();
\echo 'issue #4569 sign-in code send caps passed (R-1 .. R-14)'
