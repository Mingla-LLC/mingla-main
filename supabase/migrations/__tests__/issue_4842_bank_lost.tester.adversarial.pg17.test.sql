\set ON_ERROR_STOP on

-- #4842 TESTER adversarial suite. The implementor's suite sets each bank once
-- and never changes it. This one attacks what happens AFTER rates exist:
--   L1. a Nigerian creator's Paystack bank fails after an NGN rate was saved;
--   L2. a UK creator's Stripe account drops from active to restricted;
--   D.  a creator with BOTH a verified Paystack bank and an active Stripe
--       account: Paystack sets the rate currency, and no other is accepted;
--   U.  an invite re-pointed by UPDATE (not INSERT) to a gig the creator
--       can't be paid for is refused.
-- In every lost-bank case: hosts must not see the old rate, the rate shows as
-- needs_reprice, Rates and Payout reopen, the rate can be turned off but not
-- back on, the board is empty and interest is refused. Every fixture rolls back.
-- Demo brand: Harmattan Club.
--
-- MINGLA-INVARIANT: I-4842-BANK-LOST-3 | issue #4842 | when a creator's bank stops being payable, their rates stop being bookable or visible to hosts until a bank is connected again

BEGIN;
ALTER TABLE public.brands DISABLE TRIGGER issue_4579_brand_auto_admins;

CREATE FUNCTION pg_temp.act(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
$$;

CREATE FUNCTION pg_temp.check_done(p_key text) RETURNS boolean LANGUAGE sql AS $$
  SELECT (x->>'done')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'checks') x WHERE x->>'key' = p_key;
$$;

CREATE FUNCTION pg_temp.expect_raise(p_sql text, p_message text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_err text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err IS DISTINCT FROM p_message THEN RAISE EXCEPTION '% wrong refusal: % (expected %)', p_label, v_err, p_message; END IF;
    RETURN;
  END;
  RAISE EXCEPTION '% was accepted (expected %)', p_label, p_message;
END;
$$;

DO $test$
DECLARE
  v_host uuid := '48420000-0000-4000-8000-0000000000f1';
  v_ng uuid := '48420000-0000-4000-8000-0000000000f2';
  v_gb uuid := '48420000-0000-4000-8000-0000000000f3';
  v_dual uuid := '48420000-0000-4000-8000-0000000000f4';
  v_brand uuid := '48420000-0000-4000-8000-0000000000f5';
  v_city uuid := '48420000-0000-4000-8000-0000000000f6';
  v_gig_ngn uuid := '48420000-0000-4000-8000-0000000000e1';
  v_gig_gbp uuid := '48420000-0000-4000-8000-0000000000e2';
  v_pkg_ng uuid; v_pkg_gb uuid;
  v_answer jsonb; v_count int;
BEGIN
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'creator_gigs_enabled';
  INSERT INTO auth.users(id, email) VALUES
    (v_host, 'i4842-adv-host@test.local'), (v_ng, 'i4842-adv-ng@test.local'),
    (v_gb, 'i4842-adv-gb@test.local'), (v_dual, 'i4842-adv-dual@test.local');
  INSERT INTO public.creator_accounts(id, email, display_name) VALUES (v_host, 'i4842-adv-host@test.local', 'Harmattan Host');
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, default_timezone)
  VALUES (v_brand, v_host, 'Harmattan Club', 'issue-4842-adv-harmattan-club', 'NGN', 'Africa/Lagos');
  INSERT INTO public.seeding_cities(id, google_place_id, name, country, country_code, center_lat, center_lng,
    bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  VALUES (v_city, 'issue-4842-adv-city', 'Issue 4842 Adversarial City', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
  DELETE FROM public.stripe_country_specs; -- production has none

  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency)
  VALUES (v_ng, 'RCP_i4842_adv', 'verified', 'NG', 'NGN');
  INSERT INTO public.payee_accounts(user_id, stripe_account_id, stripe_status, stripe_country)
  VALUES (v_gb, 'acct_i4842_adv', 'active', 'GB');
  INSERT INTO public.payee_accounts(user_id, paystack_recipient_code, paystack_status, paystack_country, paystack_currency,
    stripe_account_id, stripe_status, stripe_country)
  VALUES (v_dual, 'RCP_i4842_dual', 'verified', 'NG', 'NGN', 'acct_i4842_dual', 'active', 'GB');

  INSERT INTO public.creator_profiles(creator_account_id, display_name, home_city_id, usage_ads_opt_in) VALUES
    (v_ng, 'Lost Naira Bank', v_city, true), (v_gb, 'Restricted Stripe', v_city, true), (v_dual, 'Two Banks', v_city, true);
  UPDATE public.creator_profiles SET verification = 'verified', mode_enabled = true WHERE creator_account_id IN (v_ng, v_gb, v_dual);

  INSERT INTO public.gigs(id, brand_id, listing_kind, listing_id, title_public, brief_public, format_key,
    deliverables, city_id, category, shoot_window_start, shoot_window_end, post_by, currency, status, visibility, created_by)
  SELECT g.id, v_brand, 'event', gen_random_uuid(), 'Issue 4842 adversarial gig ' || g.cur,
    'Create a clear launch video showing the experience and its atmosphere.', 'behind_the_scenes',
    '[{"platform":"instagram","kind":"reel","count":1}]', v_city, 'nightlife',
    current_date + 2, current_date + 3, current_date + 7, g.cur, 'open', 'board', v_host
  FROM (VALUES (v_gig_ngn, 'NGN'), (v_gig_gbp, 'GBP')) g(id, cur);

  -- Rates saved through the real writer while the banks were good.
  PERFORM pg_temp.act(v_ng);
  v_pkg_ng := (public.creator_package_upsert('behind_the_scenes', ARRAY['instagram'], 15000000, 'NGN', 3, 90, NULL, true)->>'id')::uuid;
  PERFORM pg_temp.act(v_gb);
  v_pkg_gb := (public.creator_package_upsert('behind_the_scenes', ARRAY['instagram'], 30000, 'GBP', 3, 90, NULL, true)->>'id')::uuid;
  -- The writer recomputes verification; these fixtures stand for creators who already passed review.
  PERFORM pg_temp.act(NULL);
  UPDATE public.creator_profiles SET verification = 'verified', mode_enabled = true WHERE creator_account_id IN (v_ng, v_gb, v_dual);
  PERFORM pg_temp.act(v_host);
  IF jsonb_array_length(public.prehire_creator_profile(v_ng)->'packages') <> 1 THEN RAISE EXCEPTION 'fixture: host cannot see the NGN rate while the bank is good'; END IF;

  -- ── L1. the Paystack bank fails after the rate was saved ────────────────
  PERFORM pg_temp.act(NULL);
  UPDATE public.payee_accounts SET paystack_status = 'failed' WHERE user_id = v_ng;
  PERFORM pg_temp.act(v_host);
  v_count := jsonb_array_length(coalesce(public.prehire_creator_profile(v_ng)->'packages', '[]'::jsonb));
  IF v_count <> 0 THEN RAISE EXCEPTION 'L1 a host still sees % rate(s) from a creator whose bank failed', v_count; END IF;
  PERFORM pg_temp.act(v_ng);
  IF NOT coalesce((SELECT (x->>'needs_reprice')::boolean FROM jsonb_array_elements(public.creator_setup_status()->'packages') x WHERE x->>'id' = v_pkg_ng::text), false) THEN
    RAISE EXCEPTION 'L1 a rate with no payable bank is not needs_reprice'; END IF;
  IF pg_temp.check_done('payout') OR pg_temp.check_done('rates') THEN RAISE EXCEPTION 'L1 Payout or Rates still done with a failed bank'; END IF;
  IF jsonb_array_length(public.creator_gig_board(v_city, NULL)) <> 0 THEN RAISE EXCEPTION 'L1 the board still lists gigs with a failed bank'; END IF;
  v_answer := public.gig_interest_send(v_gig_ngn, v_pkg_ng, 20000000, NULL);
  IF v_answer->>'error' IS DISTINCT FROM 'payout_rail_mismatch' THEN RAISE EXCEPTION 'L1 interest with a failed bank: %', v_answer; END IF;
  -- Turning the rate off works; turning it back on needs a bank first.
  v_answer := public.creator_package_upsert('behind_the_scenes', ARRAY['instagram'], 15000000, 'NGN', 3, 90, NULL, false);
  IF (v_answer->>'active')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'L1 turn off: %', v_answer; END IF;
  PERFORM pg_temp.expect_raise($$SELECT public.creator_package_upsert('behind_the_scenes', ARRAY['instagram'], 15000000, 'NGN', 3, 90, NULL, true)$$,
    'payout_required', 'L1 turning the rate back on with a failed bank');

  -- ── L2. the Stripe account drops from active to restricted ──────────────
  PERFORM pg_temp.act(NULL);
  UPDATE public.payee_accounts SET stripe_status = 'restricted' WHERE user_id = v_gb;
  PERFORM pg_temp.act(v_host);
  v_count := jsonb_array_length(coalesce(public.prehire_creator_profile(v_gb)->'packages', '[]'::jsonb));
  IF v_count <> 0 THEN RAISE EXCEPTION 'L2 a host still sees % rate(s) from a restricted Stripe creator', v_count; END IF;
  PERFORM pg_temp.act(v_gb);
  IF pg_temp.check_done('rates') THEN RAISE EXCEPTION 'L2 Rates still done with a restricted Stripe account'; END IF;
  IF jsonb_array_length(public.creator_gig_board(v_city, NULL)) <> 0 THEN RAISE EXCEPTION 'L2 the board still lists gigs'; END IF;
  v_answer := public.gig_interest_send(v_gig_gbp, v_pkg_gb, 30000, NULL);
  IF v_answer->>'error' IS DISTINCT FROM 'payout_rail_mismatch' THEN RAISE EXCEPTION 'L2 interest with a restricted account: %', v_answer; END IF;

  -- ── D. two banks: Paystack sets the rate currency ───────────────────────
  PERFORM pg_temp.act(v_dual);
  PERFORM pg_temp.expect_raise($$SELECT public.creator_package_upsert('date_idea', ARRAY['instagram'], 30000, 'GBP', 3, 90, NULL, true)$$,
    'package_currency_mismatch:NGN', 'D a GBP rate with a Paystack NGN bank');
  v_answer := public.creator_package_upsert('date_idea', ARRAY['instagram'], 30000000, 'NGN', 3, 90, NULL, true);
  IF v_answer->>'currency' <> 'NGN' THEN RAISE EXCEPTION 'D NGN save: %', v_answer; END IF;

  -- ── U. an invite re-pointed by UPDATE is checked like a new one ─────────
  PERFORM pg_temp.act(NULL);
  UPDATE public.payee_accounts SET paystack_status = 'verified' WHERE user_id = v_ng;
  INSERT INTO public.gig_invites(gig_id, creator_account_id, sent_by) VALUES (v_gig_ngn, v_ng, v_host);
  PERFORM pg_temp.expect_raise(format($$UPDATE public.gig_invites SET gig_id = %L WHERE gig_id = %L AND creator_account_id = %L$$, v_gig_gbp, v_gig_ngn, v_ng),
    'creator_cannot_be_paid:GBP', 'U re-pointing a Naira creator''s invite to a GBP gig');

  RAISE NOTICE 'issue 4842 tester adversarial suite: PASS';
END;
$test$;

ROLLBACK;
