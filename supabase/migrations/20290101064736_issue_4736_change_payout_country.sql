-- #4736 S4 — change a brand's bank country until details are submitted.
--
-- Called ONLY by brand-stripe-onboard (`change_country`, service role) AFTER it
-- has applied the live rule (nothing submitted, no charges or payouts, no local
-- money movement) and deleted the unused payment account (OD-3). This function
-- re-checks every local refusal under row locks, detaches the unused account
-- row (the tg_sync_brand_stripe_cache trigger then clears
-- brands.stripe_connect_id / stripe_* exactly as brand-stripe-detach does),
-- clears the 15-minute setup window and writes the new country. The derive
-- trigger issue_4389_brand_country_derive validates the country and derives
-- currency and provider; its body is unchanged, and a direct UPDATE of
-- payout_country stays locked.
--
-- Filename: the spec named 2028120304736; the prefix must be strictly newer
-- than origin/main's head (20290101033281) and every sibling worktree's
-- (20290101054737), so it is 20290101064736.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.issue_4736_change_payout_country_internal(uuid,uuid,text,text);

CREATE OR REPLACE FUNCTION public.issue_4736_change_payout_country_internal(
  p_brand_id uuid, p_user_id uuid, p_country text, p_deleted_stripe_account_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_b public.brands%ROWTYPE; v_sca public.stripe_connect_accounts%ROWTYPE;
BEGIN
  SELECT * INTO v_b FROM public.brands WHERE id=p_brand_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'brand_not_found' USING ERRCODE='P0002'; END IF;
  IF v_b.account_id IS DISTINCT FROM p_user_id THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  IF v_b.paystack_subaccount_code IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.brand_paystack_recipients r WHERE r.brand_id=p_brand_id AND r.is_active IS TRUE)
     OR EXISTS (SELECT 1 FROM public.payouts p WHERE p.brand_id=p_brand_id) THEN
    RAISE EXCEPTION 'payout_country_locked' USING ERRCODE='PT409', DETAIL='details_submitted'; END IF;
  SELECT * INTO v_sca FROM public.stripe_connect_accounts
   WHERE brand_id=p_brand_id AND detached_at IS NULL FOR UPDATE;
  IF v_sca.id IS NOT NULL THEN
    IF v_sca.stripe_account_id IS DISTINCT FROM p_deleted_stripe_account_id
       OR v_sca.charges_enabled OR v_sca.payouts_enabled
       OR EXISTS (SELECT 1 FROM public.mingla_revenue_log l WHERE l.stripe_account_id=v_sca.stripe_account_id) THEN
      RAISE EXCEPTION 'payout_country_locked' USING ERRCODE='PT409', DETAIL='payment_account_exists'; END IF;
    UPDATE public.stripe_connect_accounts SET detached_at=now(), updated_at=now() WHERE id=v_sca.id;
  END IF;
  UPDATE public.brands SET payments_setup_started_at=NULL WHERE id=p_brand_id;
  UPDATE public.brands SET payout_country=upper(btrim(p_country)) WHERE id=p_brand_id; -- trigger validates
  RETURN jsonb_build_object('payout_country', upper(btrim(p_country)));
END $f$;
REVOKE ALL ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) TO service_role;

COMMENT ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) IS
  '#4736: owner-only bank country change before details are submitted. Service role only (brand-stripe-onboard change_country). Detaches the unused, already-deleted payment account; refuses with PT409 payout_country_locked once anything was submitted or money moved.';
