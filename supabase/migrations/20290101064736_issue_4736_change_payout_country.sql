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
-- #4736 rework 3 (review finding 1): the owner rule is the SAME gate the edge
-- function uses (biz_can_mutate_payouts_for_brand, so invited brand owners
-- pass), and every local refusal lives in ONE read-only function,
-- issue_4736_payout_country_refusal. brand-stripe-onboard calls it through
-- issue_4736_payout_country_change_precheck BEFORE it deletes anything at the
-- payment partner, and the change RPC re-runs it under row locks. Paid card
-- orders now refuse too (review finding 3), matching hasLocalMoneyMovement.
--
-- #4736 rework 4 (device test P1-2): the payment partner answers a read of an
-- account WE deleted with 403 account_invalid, never resource_missing, so a
-- deletion is recorded locally: stripe_connect_accounts.partner_deleted_at,
-- set by issue_4736_record_partner_account_deleted right after the partner
-- confirms the delete (and by the change RPC when it detaches). A row with it
-- set is never reused, revived or polled.
--
-- #4736 rework 7 (device P1-A): the "deleted by us" proof is tied to the
-- deleted ACCOUNT ID, not to the brand's one row. partner_deleted_account_id
-- is stored beside partner_deleted_at, every reader requires it to equal the
-- row's CURRENT stripe_account_id (issue_4736_sca_deleted_by_mingla here; the
-- shared TS helper rowMarkedDeletedByMingla in edge functions), and a trigger
-- clears both whenever a new stripe_account_id is written, so no path (the
-- onboard upsert on brand_id included) can carry the mark onto a live account.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS issue_4736_sca_clear_stale_deleted_mark ON public.stripe_connect_accounts;
--   DROP FUNCTION IF EXISTS public.issue_4736_tg_sca_clear_stale_deleted_mark();
--   DROP FUNCTION IF EXISTS public.issue_4736_sca_deleted_by_mingla(public.stripe_connect_accounts);
--   DROP FUNCTION IF EXISTS public.issue_4736_record_partner_account_deleted(uuid,text);
--   ALTER TABLE public.stripe_connect_accounts DROP COLUMN IF EXISTS partner_deleted_account_id;
--   ALTER TABLE public.stripe_connect_accounts DROP COLUMN IF EXISTS partner_deleted_at;
--   DROP FUNCTION IF EXISTS public.issue_4736_change_payout_country_internal(uuid,uuid,text,text);
--   DROP FUNCTION IF EXISTS public.issue_4736_payout_country_change_precheck(uuid,uuid,text);
--   DROP FUNCTION IF EXISTS public.issue_4736_payout_country_refusal(uuid,uuid,text,text);

ALTER TABLE public.stripe_connect_accounts
  ADD COLUMN IF NOT EXISTS partner_deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS partner_deleted_account_id text;
COMMENT ON COLUMN public.stripe_connect_accounts.partner_deleted_account_id IS
  '#4736: the account id partner_deleted_at is about. The mark counts only while it equals stripe_account_id.';

-- The one rule every SQL reader uses.
CREATE OR REPLACE FUNCTION public.issue_4736_sca_deleted_by_mingla(p_row public.stripe_connect_accounts)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public','pg_temp' AS $f$
  SELECT p_row.partner_deleted_at IS NOT NULL
     AND p_row.partner_deleted_account_id IS NOT NULL
     AND p_row.partner_deleted_account_id = p_row.stripe_account_id;
$f$;

-- A new stripe_account_id on the row (onboard upsert on brand_id, any other
-- writer) clears a mark that was about a different account.
CREATE OR REPLACE FUNCTION public.issue_4736_tg_sca_clear_stale_deleted_mark()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public','pg_temp' AS $f$
BEGIN
  IF NEW.partner_deleted_account_id IS DISTINCT FROM NEW.stripe_account_id THEN
    NEW.partner_deleted_at := NULL;
    NEW.partner_deleted_account_id := NULL;
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS issue_4736_sca_clear_stale_deleted_mark ON public.stripe_connect_accounts;
CREATE TRIGGER issue_4736_sca_clear_stale_deleted_mark
  BEFORE INSERT OR UPDATE ON public.stripe_connect_accounts
  FOR EACH ROW EXECUTE FUNCTION public.issue_4736_tg_sca_clear_stale_deleted_mark();
COMMENT ON COLUMN public.stripe_connect_accounts.partner_deleted_at IS
  '#4736: set when Mingla deleted this account at the payment partner (change_country). Local proof the account is gone: never reused, revived or polled.';

-- Records our own partner delete (service role, right after the partner
-- confirms it). Idempotent; true when the row was found.
CREATE OR REPLACE FUNCTION public.issue_4736_record_partner_account_deleted(
  p_brand_id uuid, p_stripe_account_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
  UPDATE public.stripe_connect_accounts
     SET partner_deleted_at = coalesce(partner_deleted_at, now()),
         partner_deleted_account_id = p_stripe_account_id,
         updated_at = now()
   WHERE brand_id = p_brand_id AND stripe_account_id = p_stripe_account_id;
  RETURN FOUND;
END $f$;
REVOKE ALL ON FUNCTION public.issue_4736_record_partner_account_deleted(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4736_record_partner_account_deleted(uuid,text) TO service_role;

-- One home for every local refusal. NULL = allowed; otherwise the reason:
--   brand_not_found | forbidden | country_unsupported      (not a lock)
--   details_submitted | payment_account_exists | local_money_movement (lock)
-- p_expected_stripe_account_id: the attached account the caller has checked
-- (precheck: NULL = whatever is attached; change: the one just deleted).
CREATE OR REPLACE FUNCTION public.issue_4736_payout_country_refusal(
  p_brand_id uuid, p_user_id uuid, p_country text, p_expected_stripe_account_id text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_b public.brands%ROWTYPE; v_sca public.stripe_connect_accounts%ROWTYPE; v_provider text;
BEGIN
  SELECT * INTO v_b FROM public.brands WHERE id=p_brand_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN 'brand_not_found'; END IF;
  IF public.biz_can_mutate_payouts_for_brand(p_brand_id, p_user_id) IS NOT TRUE THEN RETURN 'forbidden'; END IF;
  SELECT r.provider INTO v_provider FROM public.payout_country_rail(upper(btrim(coalesce(p_country,'')))) r;
  IF v_provider IS NULL THEN RETURN 'country_unsupported'; END IF;
  IF v_b.paystack_subaccount_code IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.brand_paystack_recipients r WHERE r.brand_id=p_brand_id AND r.is_active IS TRUE)
     OR EXISTS (SELECT 1 FROM public.payouts p WHERE p.brand_id=p_brand_id) THEN
    RETURN 'details_submitted'; END IF;
  IF EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id=o.event_id
             WHERE e.brand_id=p_brand_id
               AND (o.stripe_payment_intent_id IS NOT NULL OR o.stripe_charge_id IS NOT NULL)) THEN
    RETURN 'local_money_movement'; END IF;
  SELECT * INTO v_sca FROM public.stripe_connect_accounts WHERE brand_id=p_brand_id AND detached_at IS NULL;
  IF v_sca.id IS NOT NULL THEN
    IF (p_expected_stripe_account_id IS NOT NULL AND v_sca.stripe_account_id IS DISTINCT FROM p_expected_stripe_account_id)
       OR v_sca.charges_enabled OR v_sca.payouts_enabled THEN
      RETURN 'payment_account_exists'; END IF;
    IF EXISTS (SELECT 1 FROM public.mingla_revenue_log l WHERE l.stripe_account_id=v_sca.stripe_account_id) THEN
      RETURN 'local_money_movement'; END IF;
  END IF;
  RETURN NULL;
END $f$;
REVOKE ALL ON FUNCTION public.issue_4736_payout_country_refusal(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4736_payout_country_refusal(uuid,uuid,text,text) TO service_role;

-- Read-only, called by brand-stripe-onboard BEFORE any partner call.
CREATE OR REPLACE FUNCTION public.issue_4736_payout_country_change_precheck(
  p_brand_id uuid, p_user_id uuid, p_country text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_reason text; v_account text; v_deleted boolean;
BEGIN
  v_reason := public.issue_4736_payout_country_refusal(p_brand_id, p_user_id, p_country, NULL);
  SELECT s.stripe_account_id, public.issue_4736_sca_deleted_by_mingla(s) INTO v_account, v_deleted
    FROM public.stripe_connect_accounts s
   WHERE s.brand_id=p_brand_id AND s.detached_at IS NULL;
  RETURN jsonb_build_object('ok', v_reason IS NULL, 'reason', v_reason, 'attached_stripe_account_id', v_account,
    'attached_partner_deleted', coalesce(v_deleted, false));
END $f$;
REVOKE ALL ON FUNCTION public.issue_4736_payout_country_change_precheck(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4736_payout_country_change_precheck(uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_4736_change_payout_country_internal(
  p_brand_id uuid, p_user_id uuid, p_country text, p_deleted_stripe_account_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_b public.brands%ROWTYPE; v_sca public.stripe_connect_accounts%ROWTYPE; v_reason text;
BEGIN
  SELECT * INTO v_b FROM public.brands WHERE id=p_brand_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'brand_not_found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO v_sca FROM public.stripe_connect_accounts
   WHERE brand_id=p_brand_id AND detached_at IS NULL FOR UPDATE;
  IF v_sca.id IS NOT NULL AND p_deleted_stripe_account_id IS NULL THEN
    RAISE EXCEPTION 'payout_country_locked' USING ERRCODE='PT409', DETAIL='payment_account_exists'; END IF;
  v_reason := public.issue_4736_payout_country_refusal(p_brand_id, p_user_id, p_country, p_deleted_stripe_account_id);
  IF v_reason = 'forbidden' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  IF v_reason = 'country_unsupported' THEN RAISE EXCEPTION 'payout_country_unsupported' USING ERRCODE='22023'; END IF;
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'payout_country_locked' USING ERRCODE='PT409', DETAIL=v_reason; END IF;
  IF v_sca.id IS NOT NULL THEN
    UPDATE public.stripe_connect_accounts
       SET detached_at=now(), partner_deleted_at=coalesce(partner_deleted_at, now()),
           partner_deleted_account_id=v_sca.stripe_account_id, updated_at=now()
     WHERE id=v_sca.id;
  END IF;
  UPDATE public.brands SET payments_setup_started_at=NULL WHERE id=p_brand_id;
  UPDATE public.brands SET payout_country=upper(btrim(p_country)) WHERE id=p_brand_id; -- trigger validates
  RETURN jsonb_build_object('payout_country', upper(btrim(p_country)));
END $f$;
REVOKE ALL ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) TO service_role;

REVOKE ALL ON FUNCTION public.issue_4736_tg_sca_clear_stale_deleted_mark() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.issue_4736_sca_deleted_by_mingla(public.stripe_connect_accounts) IS
  '#4736: true only when partner_deleted_at is set AND partner_deleted_account_id is the row''s current stripe_account_id.';
COMMENT ON FUNCTION public.issue_4736_record_partner_account_deleted(uuid,text) IS
  '#4736: records that Mingla deleted this account at the payment partner (stripe_connect_accounts.partner_deleted_at). Service role only.';
COMMENT ON FUNCTION public.issue_4736_payout_country_refusal(uuid,uuid,text,text) IS
  '#4736: the one set of local refusals for a bank country change (owner gate biz_can_mutate_payouts_for_brand, supported country, Paystack subaccount or active recipient, payouts, paid card orders, attached account flags and revenue). NULL = allowed.';
COMMENT ON FUNCTION public.issue_4736_payout_country_change_precheck(uuid,uuid,text) IS
  '#4736: read-only pre-check brand-stripe-onboard change_country runs BEFORE deleting anything at the payment partner.';
COMMENT ON FUNCTION public.issue_4736_change_payout_country_internal(uuid,uuid,text,text) IS
  '#4736: brand owner (biz_can_mutate_payouts_for_brand) bank country change before details are submitted. Service role only. Re-runs issue_4736_payout_country_refusal under row locks, detaches the deleted account, clears the setup window, writes the country.';
