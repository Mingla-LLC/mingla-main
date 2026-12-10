\set ON_ERROR_STOP on

-- #4842 IMPLEMENTOR suite: creators add their bank first, and their rates use
-- only that bank's currency (S1 to S5), and creators only meet gigs their bank
-- can receive (M1 to M3).
--   H. issue_4842_creator_can_be_paid and the bank-currency helper, both ways;
--   M1. creator_gig_board and saved gigs leave out gigs the bank can't receive,
--       invite-only included; a creator with no bank sees none;
--   M2. creator_gig_detail still opens such a gig and says can_be_paid=false;
--   M3. a gig_invites write for a creator the gig can't pay is refused with
--       creator_cannot_be_paid:<CUR>; gig_applicants hides that creator;
--   I.  gig_interest_send still answers payout_rail_mismatch through the helper,
--       and a rate in another currency is not bookable;
--   S1. the setup checks start with the bank;
--   S3. creator_package_upsert: payout_required, package_currency_mismatch,
--       a matching save, and turning a mismatched rate off always works;
--   S4. needs_reprice, the rates check counts only matching rates, hosts never
--       see a mismatched rate, Admin still does.
-- Every fixture rolls back. Demo brand: Harmattan Club.
--
-- MINGLA-INVARIANT: I-4842-PAYABLE-1 | issue #4842 | a creator is shown, invited or booked only for money their connected bank can receive (issue_4842_creator_can_be_paid owns the rule)
-- MINGLA-INVARIANT: I-4842-RATE-CURRENCY-2 | issue #4842 | a creator rate that is turned on is priced in the connected bank's currency; a mismatched rate is hidden from hosts and can always be turned off

BEGIN;
ALTER TABLE public.brands DISABLE TRIGGER issue_4579_brand_auto_admins;
ALTER TABLE public.admin_users DISABLE TRIGGER issue_4579_admin_status_sync;

CREATE FUNCTION pg_temp.act(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
$$;

CREATE FUNCTION pg_temp.ids(p jsonb) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg((x->>'id')::uuid ORDER BY x->>'id'), '{}') FROM jsonb_array_elements(coalesce(p, '[]'::jsonb)) x;
$$;

DO $test$
DECLARE
  v_host uuid := '48420000-0000-4000-8000-000000000001';
  v_ng uuid := '48420000-0000-4000-8000-000000000002';
  v_gb uuid := '48420000-0000-4000-8000-000000000003';
  v_none uuid := '48420000-0000-4000-8000-000000000004';
  v_admin uuid := '48420000-0000-4000-8000-000000000005';
  v_brand uuid := '48420000-0000-4000-8000-000000000010';
  v_city uuid := '48420000-0000-4000-8000-000000000011';
  v_gig_ngn uuid := '48420000-0000-4000-8000-0000000000a1';
  v_gig_usd uuid := '48420000-0000-4000-8000-0000000000a2';
  v_gig_gbp uuid := '48420000-0000-4000-8000-0000000000a3';
  v_gig_inv uuid := '48420000-0000-4000-8000-0000000000a4';
  v_pkg_ng_ngn uuid; v_pkg_ng_usd uuid; v_pkg_gb uuid;
  v_answer jsonb; v_list uuid[]; v_err text; v_checks jsonb;
BEGIN
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'creator_gigs_enabled';
  INSERT INTO auth.users(id, email) VALUES
    (v_host, 'i4842-host@test.local'), (v_ng, 'i4842-ng@test.local'), (v_gb, 'i4842-gb@test.local'),
    (v_none, 'i4842-none@test.local'), (v_admin, 'i4842-admin@mingla.test');
  INSERT INTO public.admin_users(email, status) VALUES ('i4842-admin@mingla.test', 'active');
  INSERT INTO public.creator_accounts(id, email, display_name) VALUES (v_host, 'i4842-host@test.local', 'Harmattan Host');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, default_timezone)
  VALUES (v_brand, v_host, 'Harmattan Club', 'issue-4842-harmattan-club', 'NGN', 'Africa/Lagos');
  INSERT INTO public.seeding_cities(id, google_place_id, name, country, country_code, center_lat, center_lng,
    bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  VALUES (v_city, 'issue-4842-city', 'Issue 4842 City', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
  -- Production has no stripe_country_specs rows: the bank's currency must never depend on them.
  DELETE FROM public.stripe_country_specs;

  -- Banks: Nigeria (Paystack, NGN), United Kingdom (Stripe, GB), none.
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_ng, 'RCP_i4842', 'verified', 'NG', 'NGN');
  INSERT INTO public.payee_accounts(user_id, stripe_account_id, stripe_status, stripe_country)
  VALUES (v_gb, 'acct_i4842', 'active', 'GB');

  INSERT INTO public.creator_profiles(creator_account_id, display_name, home_city_id, usage_ads_opt_in) VALUES
    (v_ng, 'Naira Creator', v_city, true), (v_gb, 'Sterling Creator', v_city, true), (v_none, 'Bankless Creator', v_city, true);
  PERFORM pg_temp.act(v_ng); PERFORM public.creator_agreement_sign(DATE '1990-01-01');
  PERFORM pg_temp.act(v_gb); PERFORM public.creator_agreement_sign(DATE '1990-01-01');
  PERFORM pg_temp.act(NULL);
  UPDATE public.creator_profiles SET verification = 'verified', mode_enabled = true WHERE creator_account_id IN (v_ng, v_gb, v_none);

  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days, active)
  VALUES (v_ng, 'behind_the_scenes', ARRAY['instagram'], 15000000, 'NGN', 3, true) RETURNING id INTO v_pkg_ng_ngn;
  -- The live shape: a Nigerian bank with a rate in USD.
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days, active)
  VALUES (v_ng, 'date_idea', ARRAY['instagram'], 15000, 'USD', 3, true) RETURNING id INTO v_pkg_ng_usd;
  INSERT INTO public.creator_packages(creator_account_id, format_key, platforms, price_minor, currency, turnaround_days, active)
  VALUES (v_gb, 'behind_the_scenes', ARRAY['instagram'], 30000, 'GBP', 3, true) RETURNING id INTO v_pkg_gb;

  INSERT INTO public.gigs(id, brand_id, listing_kind, listing_id, title_public, brief_public, format_key,
    deliverables, city_id, category, shoot_window_start, shoot_window_end, post_by, currency, status, visibility, created_by)
  SELECT g.id, v_brand, 'event', gen_random_uuid(), 'Issue 4842 gig ' || g.cur,
    'Create a clear launch video showing the experience and its atmosphere.', 'behind_the_scenes',
    '[{"platform":"instagram","kind":"reel","count":1}]', v_city, 'nightlife',
    current_date + 2, current_date + 3, current_date + 7, g.cur, 'open', g.vis, v_host
  FROM (VALUES (v_gig_ngn, 'NGN', 'board'), (v_gig_usd, 'USD', 'board'), (v_gig_gbp, 'GBP', 'board'), (v_gig_inv, 'NGN', 'invite_only')) g(id, cur, vis);

  -- ── H. the rule ───────────────────────────────────────────────────────────
  IF NOT public.issue_4842_creator_can_be_paid(v_ng, 'NGN') OR public.issue_4842_creator_can_be_paid(v_ng, 'USD')
     OR public.issue_4842_creator_can_be_paid(v_ng, 'GBP') THEN RAISE EXCEPTION 'H a Nigerian bank: NGN only'; END IF;
  IF NOT public.issue_4842_creator_can_be_paid(v_gb, 'GBP') OR NOT public.issue_4842_creator_can_be_paid(v_gb, 'USD')
     OR public.issue_4842_creator_can_be_paid(v_gb, 'NGN') THEN RAISE EXCEPTION 'H a UK bank: every currency except NGN'; END IF;
  IF public.issue_4842_creator_can_be_paid(v_none, 'NGN') OR public.issue_4842_creator_can_be_paid(v_none, 'USD') THEN
    RAISE EXCEPTION 'H no bank: nothing'; END IF;
  IF public.issue_4842_creator_bank_currency(v_ng) IS DISTINCT FROM 'NGN' OR public.issue_4842_creator_bank_currency(v_gb) IS DISTINCT FROM 'GBP'
     OR public.issue_4842_creator_bank_currency(v_none) IS NOT NULL THEN RAISE EXCEPTION 'H bank currency helper'; END IF;
  IF has_function_privilege('authenticated', 'public.issue_4842_creator_can_be_paid(uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.issue_4842_creator_bank_currency(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'H the helpers are internal'; END IF;

  -- ── M3. invites ───────────────────────────────────────────────────────────
  BEGIN
    INSERT INTO public.gig_invites(gig_id, creator_account_id, sent_by) VALUES (v_gig_gbp, v_ng, v_host);
    RAISE EXCEPTION 'M3 an invite the gig cannot pay was written';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'creator_cannot_be_paid:GBP' THEN RAISE EXCEPTION 'M3 wrong refusal: %', v_err; END IF;
  END;
  INSERT INTO public.gig_invites(gig_id, creator_account_id, sent_by) VALUES (v_gig_gbp, v_gb, v_host);
  -- An invite from before this rule (written with the guard off) must not surface either.
  ALTER TABLE public.gig_invites DISABLE TRIGGER issue_4842_gig_invite_payable;
  INSERT INTO public.gig_invites(gig_id, creator_account_id, sent_by) VALUES (v_gig_inv, v_gb, v_host);
  ALTER TABLE public.gig_invites ENABLE TRIGGER issue_4842_gig_invite_payable;
  INSERT INTO public.gig_invites(gig_id, creator_account_id, sent_by) VALUES (v_gig_inv, v_ng, v_host);

  -- ── M1. the board, both ways ──────────────────────────────────────────────
  PERFORM pg_temp.act(v_ng);
  v_list := pg_temp.ids(public.creator_gig_board(v_city, NULL));
  IF v_list IS DISTINCT FROM ARRAY[v_gig_ngn, v_gig_inv] THEN RAISE EXCEPTION 'M1 Nigerian board: %', v_list; END IF;
  PERFORM pg_temp.act(v_gb);
  v_list := pg_temp.ids(public.creator_gig_board(v_city, NULL));
  IF v_list IS DISTINCT FROM ARRAY[v_gig_usd, v_gig_gbp] THEN RAISE EXCEPTION 'M1 UK board (no NGN, not the NGN invite): %', v_list; END IF;
  PERFORM pg_temp.act(v_none);
  IF jsonb_array_length(public.creator_gig_board(v_city, NULL)) <> 0 THEN RAISE EXCEPTION 'M1 no bank sees gigs'; END IF;
  -- Saved gigs (gig_creator_home) follow the board.
  INSERT INTO public.creator_saved_gigs(creator_account_id, gig_id) VALUES (v_ng, v_gig_gbp), (v_ng, v_gig_ngn);
  PERFORM pg_temp.act(v_ng);
  v_list := pg_temp.ids(public.gig_creator_home()->'saved');
  IF v_list IS DISTINCT FROM ARRAY[v_gig_ngn] THEN RAISE EXCEPTION 'M1 saved gigs: %', v_list; END IF;

  -- ── M2. opening a gig the bank can't receive ──────────────────────────────
  v_answer := public.creator_gig_detail(v_gig_gbp);
  IF v_answer IS NULL OR (v_answer->>'can_be_paid')::boolean IS DISTINCT FROM false OR v_answer->>'currency' <> 'GBP' THEN
    RAISE EXCEPTION 'M2 detail: %', v_answer; END IF;
  IF (public.creator_gig_detail(v_gig_ngn)->>'can_be_paid')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'M2 payable gig flag'; END IF;

  -- ── I. interest ───────────────────────────────────────────────────────────
  v_answer := public.gig_interest_send(v_gig_usd, v_pkg_ng_ngn, 20000000, NULL);
  IF v_answer->>'error' IS DISTINCT FROM 'payout_rail_mismatch' OR v_answer->>'currency' <> 'USD' THEN
    RAISE EXCEPTION 'I payout_rail_mismatch through the helper: %', v_answer; END IF;
  v_answer := public.gig_interest_send(v_gig_ngn, v_pkg_ng_usd, 20000000, NULL);
  IF v_answer->>'error' IS DISTINCT FROM 'package_currency_mismatch' OR v_answer->>'currency' <> 'NGN' THEN
    RAISE EXCEPTION 'I a USD rate on a Naira bank was bookable: %', v_answer; END IF;
  v_answer := public.gig_interest_send(v_gig_ngn, v_pkg_ng_ngn, 20000000, NULL);
  IF (v_answer->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'I a matching interest was refused: %', v_answer; END IF;
  PERFORM pg_temp.act(v_gb);
  v_answer := public.gig_interest_send(v_gig_usd, v_pkg_gb, 30000, NULL);
  IF (v_answer->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'I a UK bank on a USD gig: %', v_answer; END IF;
  -- #4842 I3: the quote is in the gig's currency (USD), never the GBP rate's.
  IF (SELECT x->>'currency' FROM jsonb_array_elements(public.gig_creator_home()->'interests') x WHERE (x->>'gig_id')::uuid = v_gig_usd) IS DISTINCT FROM 'USD' THEN
    RAISE EXCEPTION 'I3 interest list currency: %', public.gig_creator_home()->'interests'; END IF;

  -- ── M3. applicants: a legacy interest from a creator the gig can't pay is hidden ──
  INSERT INTO public.gig_interest(gig_id, creator_account_id, package_id, quoted_minor) VALUES (v_gig_usd, v_ng, v_pkg_ng_ngn, 20000);
  PERFORM pg_temp.act(v_host);
  SELECT coalesce(array_agg((x->>'creator_id')::uuid), '{}') INTO v_list FROM jsonb_array_elements(public.gig_applicants(v_gig_usd)) x;
  IF v_list IS DISTINCT FROM ARRAY[v_gb] THEN RAISE EXCEPTION 'M3 applicants: %', v_list; END IF;

  -- ── S4. hosts never see a mismatched rate ─────────────────────────────────
  SELECT coalesce(array_agg(x->>'currency'), '{}') INTO v_err FROM jsonb_array_elements(public.prehire_creator_profile(v_ng)->'packages') x;
  IF v_err IS DISTINCT FROM '{NGN}' THEN RAISE EXCEPTION 'S4 host sees a mismatched rate: %', v_err; END IF;
  PERFORM pg_temp.act(v_admin);
  v_answer := public.admin_creator_detail(v_ng);
  IF jsonb_array_length(v_answer->'packages') <> 2
     OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_answer->'packages') x WHERE x->>'currency' = 'USD' AND (x->>'needs_reprice')::boolean AND x->>'bank_currency' = 'NGN')
     OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_answer->'packages') x WHERE x->>'currency' = 'NGN' AND (x->>'needs_reprice')::boolean) THEN
    RAISE EXCEPTION 'S4 Admin rates: %', v_answer->'packages'; END IF;

  -- ── S1 / S4. setup status ─────────────────────────────────────────────────
  PERFORM pg_temp.act(v_ng);
  v_answer := public.creator_setup_status();
  v_checks := v_answer->'checks';
  IF (SELECT array_agg(x->>'key' ORDER BY n) FROM jsonb_array_elements(v_checks) WITH ORDINALITY t(x, n))
     IS DISTINCT FROM ARRAY['payout','profile','rates','showcase','socials','agreement'] THEN
    RAISE EXCEPTION 'S1 order: %', v_checks; END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_answer->'packages') x WHERE x->>'currency' = 'USD' AND (x->>'needs_reprice')::boolean)
     OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_answer->'packages') x WHERE x->>'currency' = 'NGN' AND (x->>'needs_reprice')::boolean) THEN
    RAISE EXCEPTION 'S4 needs_reprice: %', v_answer->'packages'; END IF;
  -- Only the USD rate active: Rates reopens.
  UPDATE public.creator_packages SET active = false WHERE id = v_pkg_ng_ngn;
  IF (SELECT (x->>'done')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'checks') x WHERE x->>'key' = 'rates') THEN
    RAISE EXCEPTION 'S4 a USD-only Naira creator still has Rates done'; END IF;
  -- A creator with no bank yet can start with the payout step (and it is not done).
  PERFORM pg_temp.act(v_none);
  IF (SELECT (x->>'done')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'checks') x WHERE x->>'key' = 'payout') THEN
    RAISE EXCEPTION 'S1 a creator with no bank has payout done'; END IF;

  -- ── S3. saving a rate ─────────────────────────────────────────────────────
  BEGIN
    PERFORM public.creator_package_upsert('date_idea', ARRAY['instagram'], 30000, 'usd', 3, 90, NULL, true);
    RAISE EXCEPTION 'S3 no bank saved a rate';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'payout_required' THEN RAISE EXCEPTION 'S3 no bank: %', v_err; END IF;
  END;
  PERFORM pg_temp.act(v_ng);
  BEGIN
    PERFORM public.creator_package_upsert('night_out_30', ARRAY['instagram'], 30000, 'USD', 3, 90, NULL, true);
    RAISE EXCEPTION 'S3 a USD rate on a Naira bank was saved';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'package_currency_mismatch:NGN' THEN RAISE EXCEPTION 'S3 mismatch: %', v_err; END IF;
  END;
  IF EXISTS(SELECT 1 FROM public.creator_packages WHERE creator_account_id = v_ng AND format_key = 'night_out_30') THEN
    RAISE EXCEPTION 'S3 a refused rate was stored'; END IF;
  v_answer := public.creator_package_upsert('night_out_30', ARRAY['instagram'], 30000000, 'ngn', 3, 90, NULL, true);
  IF v_answer->>'currency' <> 'NGN' OR (v_answer->>'active')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'S3 NGN save: %', v_answer; END IF;
  IF NOT (SELECT (x->>'done')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'checks') x WHERE x->>'key' = 'rates') THEN
    RAISE EXCEPTION 'S4 a matching rate does not count'; END IF;
  -- Turning the USD rate off always works, and nothing about it is converted.
  v_answer := public.creator_package_upsert('date_idea', ARRAY['instagram'], 15000, 'USD', 3, 90, NULL, false);
  IF (v_answer->>'active')::boolean IS DISTINCT FROM false OR v_answer->>'currency' <> 'USD' OR (v_answer->>'price_minor')::bigint <> 15000 THEN
    RAISE EXCEPTION 'S3 a mismatched rate could not be turned off: %', v_answer; END IF;

  -- ── S3 (UK bank, empty stripe_country_specs) ──────────────────────────────
  IF EXISTS(SELECT 1 FROM public.stripe_country_specs) THEN RAISE EXCEPTION 'S3 fixture: stripe_country_specs must be empty'; END IF;
  IF public.issue_4842_payout_country_currency('gb') IS DISTINCT FROM 'GBP' OR public.issue_4842_payout_country_currency('IE') IS DISTINCT FROM 'EUR'
     OR public.issue_4842_payout_country_currency('ZZ') IS NOT NULL THEN RAISE EXCEPTION 'S3 payout country list'; END IF;
  PERFORM pg_temp.act(v_gb);
  v_answer := public.creator_package_upsert('date_idea', ARRAY['instagram'], 25000, 'gbp', 3, 90, NULL, true);
  IF v_answer->>'currency' <> 'GBP' OR (v_answer->>'active')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'S3 UK GBP save: %', v_answer; END IF;
  BEGIN
    PERFORM public.creator_package_upsert('three_reasons', ARRAY['instagram'], 25000, 'USD', 3, 90, NULL, true);
    RAISE EXCEPTION 'S3 a USD rate on a UK bank was saved';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'package_currency_mismatch:GBP' THEN RAISE EXCEPTION 'S3 UK mismatch: %', v_err; END IF;
  END;
  IF (SELECT (x->>'needs_reprice')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'packages') x WHERE x->>'format_key' = 'behind_the_scenes') THEN
    RAISE EXCEPTION 'S4 a UK bank GBP rate needs reprice'; END IF;

  RAISE NOTICE 'issue 4842 implementor suite: PASS';
END;
$test$;

ROLLBACK;
