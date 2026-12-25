-- Issue #5022 (D9): a referral offer's reward is cash or a perk.
--
-- The offer writer refuses to create, save or resume an offer that rewards
-- with a voucher (`voucher_reward_unavailable`). An offer that already does can
-- still be paused, ended or deleted, and saved once its reward is changed. A
-- cash or perk offer no longer keeps a voucher beside it. Rewards people
-- already hold are not touched.
--
-- Invariant I-5022-REFERRAL-REWARD-CASH-OR-PERK | issue #5022 | enforced by
--   supabase/migrations/__tests__/issue_5022_referral_voucher_refused.implementor.pg17.test.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.issue_5022_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_count integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_5022 patch precondition failed for %: found % (expected 1)', p_sig, v_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_5022_patch('public.issue_3872_referral_offer_write(uuid,text,jsonb)',
$old$    RAISE EXCEPTION 'referrals_disabled';
  END IF;
$old$,
$new$    RAISE EXCEPTION 'referrals_disabled';
  END IF;
  -- #5022: checked after who is asking, so only the host's team hears it.
  IF (p_action IN ('create','update') AND v_reward = 'voucher')
     OR (p_action = 'resume' AND v_offer.reward_kind = 'voucher') THEN
    RAISE EXCEPTION 'voucher_reward_unavailable';
  END IF;
$new$);

SELECT pg_temp.issue_5022_patch('public.issue_3872_referral_offer_write(uuid,text,jsonb)',
$old$  -- Fields that do not belong to the chosen reward are cleared, so a Host
  -- switching an offer from voucher to cash cannot leave a stale template.
  IF v_reward = 'perk' THEN v_template := NULL; END IF;
$old$,
$new$  -- Fields that do not belong to the chosen reward are cleared, so a Host
  -- switching an offer from voucher to cash cannot leave a stale template.
  -- #5022: neither reward that is left has one.
  v_template := NULL;
$new$);

DROP FUNCTION pg_temp.issue_5022_patch(regprocedure, text, text);

COMMIT;
