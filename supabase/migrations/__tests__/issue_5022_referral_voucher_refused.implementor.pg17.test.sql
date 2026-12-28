-- #5022 D9: a referral offer's reward is cash or a perk.
-- MINGLA-INVARIANT: I-5022-REFERRAL-REWARD-CASH-OR-PERK | issue #5022 | A referral offer is never created, saved or resumed with a voucher reward.
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
SELECT public.t50_service();
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'referrals_enabled';
INSERT INTO public.program_brand_rollouts (brand_id, program, phase) VALUES (public.t50_id('brand'), 'referrals', 'pilot');
CREATE FUNCTION public.t50_offer(p_action text, p_extra jsonb, p_actor text DEFAULT 'owner') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_3872_referral_offer_write(public.t50_id(p_actor), p_action,
    jsonb_build_object('brandId', public.t50_id('brand'), 'name', 'Bring a friend', 'audience', 'invited', 'scopeKind', 'brand',
      'currency', 'USD', 'status', 'active', 'startsAt', now() - interval '1 day', 'listings', '[]'::jsonb, 'tiers', '[]'::jsonb) || p_extra) $f$;
CREATE FUNCTION public.t50_template() RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT '{"value_type":"percent","value_bps":1000,"expires_days":30}'::jsonb $f$;

SELECT public.t50_raises($q$SELECT public.t50_offer('create', jsonb_build_object('rewardKind', 'voucher', 'voucherTemplate', public.t50_template()))$q$,
  'voucher_reward_unavailable', 'A1 a voucher offer cannot be made');
SELECT public.t50_raises($q$SELECT public.t50_offer('create', jsonb_build_object('rewardKind', 'voucher', 'status', 'draft', 'voucherTemplate', public.t50_template()))$q$,
  'voucher_reward_unavailable', 'A2 not as a draft either');
SELECT public.t50_raises($q$SELECT public.t50_offer('create', jsonb_build_object('rewardKind', 'voucher'), 'stranger')$q$,
  'insufficient_permission', 'A3 somebody outside the team only hears that they may not');
SELECT public.t50_eq((SELECT count(*)::int FROM public.referral_offers WHERE brand_id = public.t50_id('brand')), 0, 'A4 nothing was saved');

INSERT INTO t50_ids SELECT 'cash', (public.t50_offer('create', '{"rewardKind":"cash","shareBps":1000}'::jsonb || jsonb_build_object('voucherTemplate', public.t50_template()))->>'id')::uuid;
SELECT public.t50_ok(reward_kind = 'cash' AND share_bps = 1000 AND status = 'active' AND voucher_template IS NULL, 'B1 a cash offer still saves, with no voucher beside it')
FROM public.referral_offers WHERE id = public.t50_id('cash');
CREATE FUNCTION public.t50_change(p_name text, p_action text, p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.t50_offer(p_action, jsonb_build_object('id', o.id, 'version', o.version) || p_extra) FROM public.referral_offers o WHERE o.id = public.t50_id(p_name) $f$;
SELECT public.t50_raises($q$SELECT public.t50_change('cash', 'update', jsonb_build_object('rewardKind', 'voucher', 'voucherTemplate', public.t50_template()))$q$,
  'voucher_reward_unavailable', 'B2 a cash offer cannot become a voucher one');
SELECT public.t50_change('cash', 'pause', '{}');
SELECT public.t50_change('cash', 'resume', '{}');
SELECT public.t50_eq((SELECT status FROM public.referral_offers WHERE id = public.t50_id('cash')), 'active'::text, 'B3 a cash offer pauses and resumes as before');
SELECT public.t50_change('cash', 'end', '{}');
INSERT INTO t50_ids SELECT 'perk', (public.t50_offer('create', '{"rewardKind":"perk","perkText":"Free drink","perkThreshold":3}')->>'id')::uuid;
SELECT public.t50_eq((SELECT reward_kind FROM public.referral_offers WHERE id = public.t50_id('perk')), 'perk'::text, 'B4 so does a perk offer');
SELECT public.t50_change('perk', 'end', '{}');

-- An offer from before.
INSERT INTO t50_ids VALUES ('old', '50220000-0000-4000-d200-000000000001');
INSERT INTO public.referral_offers (id, brand_id, name, audience, scope_kind, reward_kind, voucher_template, currency, status, starts_at, created_by)
VALUES (public.t50_id('old'), public.t50_id('brand'), 'Old voucher', 'invited', 'brand', 'voucher', public.t50_template(), 'USD', 'active', now() - interval '1 day', public.t50_id('owner'));
SELECT public.t50_raises($q$SELECT public.t50_change('old', 'update', '{"name":"New name"}')$q$, 'voucher_reward_unavailable', 'C1 it cannot be saved as it is');
SELECT public.t50_change('old', 'pause', '{}');
SELECT public.t50_eq((SELECT status FROM public.referral_offers WHERE id = public.t50_id('old')), 'paused'::text, 'C2 it can be paused');
SELECT public.t50_raises($q$SELECT public.t50_change('old', 'resume', '{}')$q$, 'voucher_reward_unavailable', 'C3 but not resumed');
SELECT public.t50_raises($q$SELECT public.t50_change('old', 'resume', '{"rewardKind":"cash"}')$q$, 'voucher_reward_unavailable', 'C4 whatever the request calls it');
SELECT public.t50_change('old', 'update', '{"rewardKind":"cash","shareBps":500}');
SELECT public.t50_ok(reward_kind = 'cash' AND voucher_template IS NULL AND status = 'active', 'C5 changing its reward to cash works')
FROM public.referral_offers WHERE id = public.t50_id('old');
UPDATE public.referral_offers SET reward_kind = 'voucher', share_bps = NULL, voucher_template = public.t50_template() WHERE id = public.t50_id('old');
SELECT public.t50_change('old', 'end', '{}');
SELECT public.t50_eq((SELECT status FROM public.referral_offers WHERE id = public.t50_id('old')), 'ended'::text, 'C6 and it can be ended');
SELECT public.t50_ok(NOT has_function_privilege(r, 'public.issue_3872_referral_offer_write(uuid,text,jsonb)', 'EXECUTE'), 'D1 the writer is still server only: ' || r)
FROM unnest(ARRAY['anon', 'authenticated']) r;
ROLLBACK;
