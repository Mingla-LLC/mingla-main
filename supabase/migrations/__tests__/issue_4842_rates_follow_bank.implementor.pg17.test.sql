\set ON_ERROR_STOP on

-- #4842 follow-up: rates follow the bank's currency
-- (20290115004842_issue_4842_rates_follow_bank.sql).
--
-- MINGLA-INVARIANT: I-4842-RATES-FOLLOW-BANK | issue #4842 | a creator's bookable rates are only ever in the currency their bank pays in; a bank switch turns other-currency rates off
--
--   F-00  grants: the currency helper and the trigger function are not callable by anon or signed-in users
--   F-01  recompute counts only a rate in the bank's currency: USD-only with a Naira bank lists active_package and leaves review
--   F-02  a bank switch (Paystack NGN fails, Stripe GB becomes active) turns the NGN rates off and recomputes
--   F-03  a bank that only fails keeps its rates on (I-4842-BANK-LOST-3), and coming back in the same currency changes nothing
--   F-04  a first bank turns off earlier rates in another currency; a payee with no creator profile is ignored
-- Every fixture rolls back.

-- The migrations lane shares one database: apply this body first.
\ir ../20290115004842_issue_4842_rates_follow_bank.sql

BEGIN;

DO $test$
DECLARE
  v_ng   uuid := '48421000-0000-4000-8000-0000000000a1';
  v_sw   uuid := '48421000-0000-4000-8000-0000000000a2';
  v_lost uuid := '48421000-0000-4000-8000-0000000000a3';
  v_new  uuid := '48421000-0000-4000-8000-0000000000a4';
  v_host uuid := '48421000-0000-4000-8000-0000000000a5';
  v_city uuid := '48421000-0000-4000-8000-0000000000c1';
  v_r jsonb; v_p public.creator_profiles; v_n int;
BEGIN
  -- F-00
  IF has_function_privilege('anon','public.issue_4842_bank_currency_of(text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_4842_bank_currency_of(text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_4842_rates_follow_bank()','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_3872_recompute_creator_verification(uuid,boolean)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_4842_creator_bank_currency(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'F-00 FAIL: a helper is callable by anon or signed-in users';
  END IF;
  IF public.issue_4842_bank_currency_of('verified','ngn','none',NULL) <> 'NGN'
     OR public.issue_4842_bank_currency_of('failed','NGN','active','GB') <> 'GBP'
     OR public.issue_4842_bank_currency_of('failed','NGN','restricted','GB') IS NOT NULL THEN
    RAISE EXCEPTION 'F-00 FAIL: issue_4842_bank_currency_of answers wrongly';
  END IF;
  RAISE NOTICE 'F-00 PASS';

  INSERT INTO auth.users(id, email) VALUES
    (v_ng,'i4842f-ng@test.local'),(v_sw,'i4842f-sw@test.local'),(v_lost,'i4842f-lost@test.local'),
    (v_new,'i4842f-new@test.local'),(v_host,'i4842f-host@test.local');
  INSERT INTO public.seeding_cities(id, google_place_id, name, country, country_code, center_lat, center_lng,
    bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  VALUES (v_city,'issue-4842-follow-city','Issue 4842 Follow City','Nigeria','NG',6.5,3.4,6.4,3.3,6.6,3.5);
  INSERT INTO public.creator_profiles(creator_account_id, display_name, home_city_id, usage_ads_opt_in) VALUES
    (v_ng,'Naira bank, dollar rates',v_city,true),(v_sw,'Switches bank',v_city,true),
    (v_lost,'Loses bank',v_city,true),(v_new,'First bank',v_city,true);

  -- F-01: a Naira bank with only USD rates (the 11 Dec 2026 case).
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_ng,'RCP_i4842f_ng','verified','NG','NGN');
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_ng,'date_idea',ARRAY['instagram'],15000,'USD',3);
  UPDATE public.creator_profiles SET verification='review' WHERE creator_account_id=v_ng;
  v_r := public.issue_3872_recompute_creator_verification(v_ng,false);
  IF NOT (v_r->'missing') ? 'active_package' THEN RAISE EXCEPTION 'F-01 FAIL: a USD-only rate with a Naira bank still counts: %', v_r; END IF;
  IF v_r->>'verification' = 'review' THEN RAISE EXCEPTION 'F-01 FAIL: still in review with no rate in the bank''s currency: %', v_r; END IF;
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_ng,'night_out_30',ARRAY['instagram'],15000000,'NGN',3);
  v_r := public.issue_3872_recompute_creator_verification(v_ng,false);
  IF (v_r->'missing') ? 'active_package' THEN RAISE EXCEPTION 'F-01 FAIL: an NGN rate with a Naira bank does not count: %', v_r; END IF;
  RAISE NOTICE 'F-01 PASS';

  -- F-02: switch from a Naira bank to a UK Stripe account.
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_sw,'RCP_i4842f_sw','verified','NG','NGN');
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_sw,'date_idea',ARRAY['instagram'],15000000,'NGN',3),(v_sw,'night_out_30',ARRAY['tiktok'],20000000,'NGN',3);
  UPDATE public.creator_profiles SET verification='verified', verification_reasons='{}' WHERE creator_account_id=v_sw;
  UPDATE public.payee_accounts SET paystack_status='failed', stripe_account_id='acct_i4842f_sw', stripe_status='active', stripe_country='GB'
   WHERE user_id=v_sw;
  SELECT count(*) INTO v_n FROM public.creator_packages WHERE creator_account_id=v_sw AND active;
  IF v_n <> 0 THEN RAISE EXCEPTION 'F-02 FAIL: % NGN rate(s) still on after switching to a GBP bank', v_n; END IF;
  SELECT * INTO v_p FROM public.creator_profiles WHERE creator_account_id=v_sw;
  IF v_p.verification = 'verified' OR NOT ('active_package' = ANY(v_p.verification_reasons)) THEN
    RAISE EXCEPTION 'F-02 FAIL: verification not recomputed after the switch: % %', v_p.verification, v_p.verification_reasons;
  END IF;
  RAISE NOTICE 'F-02 PASS';

  -- F-03: the bank only fails, then comes back in the same currency.
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_lost,'RCP_i4842f_lost','verified','NG','NGN');
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_lost,'date_idea',ARRAY['instagram'],15000000,'NGN',3);
  UPDATE public.creator_profiles SET verification='verified', verification_reasons='{}' WHERE creator_account_id=v_lost;
  UPDATE public.payee_accounts SET paystack_status='failed' WHERE user_id=v_lost;
  SELECT count(*) INTO v_n FROM public.creator_packages WHERE creator_account_id=v_lost AND active;
  IF v_n <> 1 THEN RAISE EXCEPTION 'F-03 FAIL: a failed bank turned its rates off (% on)', v_n; END IF;
  UPDATE public.payee_accounts SET paystack_status='verified' WHERE user_id=v_lost;
  SELECT * INTO v_p FROM public.creator_profiles WHERE creator_account_id=v_lost;
  SELECT count(*) INTO v_n FROM public.creator_packages WHERE creator_account_id=v_lost AND active;
  IF v_n <> 1 OR v_p.verification <> 'verified' THEN
    RAISE EXCEPTION 'F-03 FAIL: the same bank coming back changed something: % on, %', v_n, v_p.verification;
  END IF;
  RAISE NOTICE 'F-03 PASS';

  -- F-04: rates saved before any bank, then a Naira bank is connected.
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_new,'date_idea',ARRAY['instagram'],15000,'USD',3);
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_new,'RCP_i4842f_new','verified','NG','NGN');
  SELECT count(*) INTO v_n FROM public.creator_packages WHERE creator_account_id=v_new AND active;
  IF v_n <> 0 THEN RAISE EXCEPTION 'F-04 FAIL: a USD rate stayed on after a Naira bank was connected'; END IF;
  -- A host's payee row (no creator profile) is ignored without error.
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_host,'RCP_i4842f_host','verified','NG','NGN');
  RAISE NOTICE 'F-04 PASS';
END;
$test$;

ROLLBACK;
