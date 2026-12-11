-- #4842 follow-up: a creator's rates follow their bank's currency, even when
-- the bank changes.
--
-- WHY (found on 11 Dec 2026: two creators with Naira banks had only USD rates.
-- Hosts couldn't see them, Admin couldn't verify them, and they waited "in
-- review" with no reason given. Seth: "lets fix for later"):
--   1. issue_3872_recompute_creator_verification now counts only active rates
--      in the bank's currency, the same rule as the Rates check and Admin's
--      Verify button (issue_3872_creator_checks). A creator whose only rates
--      are in another currency goes back to "add your rates", not "review".
--      Its body is copied from 20280702004402; only the v_package_ok line
--      changes.
--   2. When a creator's bank becomes payable in a currency (a new bank, or a
--      switch to another country), their active rates in any other currency
--      are switched off, and verification is recomputed. The state change
--      sends the existing creator.verify.state notice. A bank that only stops
--      being payable (I-4842-BANK-LOST-3) is left alone: those rates stay,
--      hidden from hosts, until the same bank works again.
--   3. One owner for "which currency does this bank pay in":
--      issue_4842_bank_currency_of(...). issue_4842_creator_bank_currency and
--      the new trigger both use it.
-- No data is rewritten by this file.
--
-- Proof: __tests__/issue_4842_rates_follow_bank.implementor.pg17.test.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.issue_4842_bank_currency_of(
  p_paystack_status text, p_paystack_currency text, p_stripe_status text, p_stripe_country text
) RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Invariant (declared in its test): I-4842-RATES-FOLLOW-BANK | issue #4842 | a creator's bookable rates are only ever in the currency their bank pays in; a bank switch turns other-currency rates off
  SELECT CASE
    WHEN p_paystack_status='verified' AND p_paystack_currency IS NOT NULL THEN upper(p_paystack_currency)
    WHEN p_stripe_status='active' THEN public.issue_4842_payout_country_currency(p_stripe_country)
    ELSE NULL
  END
$function$;
REVOKE ALL ON FUNCTION public.issue_4842_bank_currency_of(text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4842_bank_currency_of(text,text,text,text) TO service_role;

-- Same answer as before, now from the one owner.
CREATE OR REPLACE FUNCTION public.issue_4842_creator_bank_currency(p_creator uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.issue_4842_bank_currency_of(a.paystack_status, a.paystack_currency, a.stripe_status, a.stripe_country)
  FROM public.payee_accounts a WHERE a.user_id=p_creator;
$function$;
REVOKE ALL ON FUNCTION public.issue_4842_creator_bank_currency(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4842_creator_bank_currency(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_3872_recompute_creator_verification(
  p_creator_account_id uuid,p_signal_conflict boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
DECLARE
  v_profile public.creator_profiles; v_reasons text[]:='{}';
  v_has_handle boolean; v_age_ok boolean; v_payee_ok boolean;
  v_showcase_ok boolean; v_agreement_ok boolean; v_package_ok boolean; v_next text;
BEGIN
  SELECT * INTO v_profile FROM public.creator_profiles
   WHERE creator_account_id=p_creator_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'creator_profile_not_found' USING ERRCODE='P0002'; END IF;
  SELECT EXISTS(SELECT 1 FROM public.creator_handles WHERE creator_account_id=p_creator_account_id AND verified_at IS NOT NULL AND NOT review_required) INTO v_has_handle;
  v_age_ok:=v_profile.date_of_birth IS NOT NULL AND v_profile.date_of_birth<=(current_date-interval '18 years')::date;
  SELECT EXISTS(SELECT 1 FROM public.payee_accounts WHERE user_id=p_creator_account_id AND (stripe_status='active' OR paystack_status='verified')) INTO v_payee_ok;
  SELECT EXISTS(SELECT 1 FROM public.creator_media_jobs WHERE owner_kind='creator' AND owner_id=p_creator_account_id AND purpose='showcase' AND status='ready' AND deleted_at IS NULL) INTO v_showcase_ok;
  v_agreement_ok:=public.issue_4216_creator_has_current_agreement(p_creator_account_id);
  -- #4842: only a rate in the bank's currency counts, as in issue_3872_creator_checks.
  SELECT EXISTS(SELECT 1 FROM public.creator_packages WHERE creator_account_id=p_creator_account_id AND active
                  AND currency=public.issue_4842_creator_bank_currency(p_creator_account_id)) INTO v_package_ok;
  IF NOT v_has_handle THEN v_reasons:=array_append(v_reasons,'verified_handle'); END IF;
  IF NOT v_age_ok THEN v_reasons:=array_append(v_reasons,'age_18_plus'); END IF;
  IF NOT v_payee_ok THEN v_reasons:=array_append(v_reasons,'active_payout'); END IF;
  IF NOT v_showcase_ok THEN v_reasons:=array_append(v_reasons,'processed_showcase'); END IF;
  IF NOT v_agreement_ok THEN v_reasons:=array_append(v_reasons,'signed_agreement'); END IF;
  IF NOT v_package_ok THEN v_reasons:=array_append(v_reasons,'active_package'); END IF;
  v_next:=CASE
    WHEN v_profile.verification IN ('declined','suspended') THEN v_profile.verification
    WHEN v_profile.verification='verified' AND cardinality(v_reasons)=0 AND NOT p_signal_conflict THEN 'verified'
    WHEN p_signal_conflict OR EXISTS(SELECT 1 FROM public.creator_handles WHERE creator_account_id=p_creator_account_id AND review_required) THEN 'review'
    WHEN v_profile.verification='needs_more' THEN CASE WHEN cardinality(v_reasons)=0 THEN 'review' ELSE 'needs_more' END
    WHEN v_profile.verification='review' AND v_profile.reviewed_at IS NOT NULL THEN 'review'
    WHEN cardinality(v_reasons)=0 THEN 'review'
    ELSE 'incomplete' END;
  UPDATE public.creator_profiles SET verification=v_next,verification_reasons=v_reasons
   WHERE creator_account_id=p_creator_account_id RETURNING * INTO v_profile;
  RETURN jsonb_build_object('verification',v_profile.verification,'missing',v_profile.verification_reasons);
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_3872_recompute_creator_verification(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3872_recompute_creator_verification(uuid,boolean) TO service_role;

-- A bank that becomes payable in a currency switches off the creator's active
-- rates in any other currency, then recomputes verification.
CREATE OR REPLACE FUNCTION public.issue_4842_rates_follow_bank()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old text; v_new text; v_off integer;
BEGIN
  v_new:=public.issue_4842_bank_currency_of(NEW.paystack_status, NEW.paystack_currency, NEW.stripe_status, NEW.stripe_country);
  IF TG_OP='UPDATE' THEN
    v_old:=public.issue_4842_bank_currency_of(OLD.paystack_status, OLD.paystack_currency, OLD.stripe_status, OLD.stripe_country);
  END IF;
  -- A lost bank (v_new NULL) keeps its rates hidden, not off (I-4842-BANK-LOST-3).
  IF v_new IS NULL OR v_new IS NOT DISTINCT FROM v_old THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.creator_profiles WHERE creator_account_id=NEW.user_id) THEN RETURN NULL; END IF;
  UPDATE public.creator_packages SET active=false
   WHERE creator_account_id=NEW.user_id AND active AND currency IS DISTINCT FROM v_new;
  GET DIAGNOSTICS v_off = ROW_COUNT;
  -- Only a real change re-checks verification, so a bank that comes back in
  -- the same currency changes nothing.
  IF v_off>0 THEN
    PERFORM public.issue_3872_recompute_creator_verification(NEW.user_id,false);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4842_rates_follow_bank() FROM PUBLIC,anon,authenticated;

DROP TRIGGER IF EXISTS issue_4842_rates_follow_bank ON public.payee_accounts;
CREATE TRIGGER issue_4842_rates_follow_bank
  AFTER INSERT OR UPDATE OF paystack_status, paystack_currency, stripe_status, stripe_country ON public.payee_accounts
  FOR EACH ROW EXECUTE FUNCTION public.issue_4842_rates_follow_bank();

COMMIT;
