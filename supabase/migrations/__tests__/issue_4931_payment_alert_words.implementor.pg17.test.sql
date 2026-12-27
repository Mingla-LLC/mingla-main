-- MINGLA-INVARIANT: I-4931-REFUND-NOTICE-NEVER-HELD-BACK | issue #4931 | A refund message we cannot match to one of our sentences goes out as it was written, also when the others were edited.
-- issue #4931: the words of the payment alerts can be edited on Admin's Push page (20290325154931).
-- What their senders said before and say now is compared in issue_4931_payment_alert_words.implementor.test.ts.
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: with the list of 20290325114931 loaded again, PW-1 fails.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '110s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;

CREATE TEMP TABLE pay (alert text, sentences integer);
INSERT INTO pay VALUES
  ('business.payout_paid', 2), ('payee.payout_account_needs_attention', NULL), ('payee.payout_account_needed', 2), ('stripe.payout_failed', 15), ('stripe.bank_verification_failed', 1),
  ('stripe.payout_release_blocked_kyc', 1), ('business.account_status_changed', 2), ('stripe.account_deauthorized', 1), ('stripe.detach_completed', 1), ('stripe.partner_detach_completed', 1),
  ('business.dispute_opened', 2), ('business.dispute_action_needed', 11), ('business.installment_failed', 2), ('business.installment_at_risk', 1), ('business.partner_first_split', 2),
  ('installment_pay_link', 1), ('installment_approval_required', 1), ('source_refund_buyer_state', 18), ('source_refund_brand_state', 18);
SELECT pg_temp.ok((SELECT count(*) FROM pay p JOIN public.push_alerts a ON a.id = p.alert AND a.fixed_reason IS NULL
  WHERE p.sentences IS NULL OR p.sentences = (SELECT count(*) FROM jsonb_array_elements(a.originals) w WHERE w ? 'title')) = 19, 'PW-1 every payment alert has its sentences on the page');
SELECT pg_temp.ok((SELECT array_agg(a.id ORDER BY a.id) FROM public.push_alerts a WHERE a.id IN ('payout_paid', 'business.payout_debt_withheld')
  AND a.originals IS NULL AND a.fixed_reason = 'Nothing sends this alert today.') = ARRAY['business.payout_debt_withheld', 'payout_paid'], 'PW-1 the two nothing sends say so');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_alerts WHERE (originals::text || COALESCE(fixed_reason, '')) ~ 'payment code'), 'PW-1 none is left fixed for being payment code');

INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('pw-staff@example.test', 'owner', 'active', now());
INSERT INTO auth.users (id, email) VALUES (md5('4931-pw')::uuid, 'pw-staff@example.test');
SELECT set_config('request.jwt.claim.sub', md5('4931-pw')::uuid::text, true), set_config('request.jwt.claims', json_build_object('sub', md5('4931-pw')::uuid, 'role', 'authenticated', 'email', 'pw-staff@example.test')::text, true);
CREATE FUNCTION pg_temp.save(k text, w jsonb) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.admin_push_alert_save_v1(k, (SELECT revision FROM public.push_alerts WHERE id = k), jsonb_build_object('words', w));
  RETURN 'saved';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;

DO $w$
DECLARE q record; v jsonb;
BEGIN
  FOR q IN SELECT a.id, w->>'outcome' AS o, w->>'title' AS title, w->>'body' AS body FROM pay JOIN public.push_alerts a ON a.id = pay.alert, jsonb_array_elements(a.originals) w WHERE w ? 'title' LOOP
    v := public.push_alert_rule_v1(q.id, q.o);
    PERFORM pg_temp.ok(NOT v ?| ARRAY['title', 'body', 'needs_words'], format('PW-2 %s %s goes out as it was until someone edits it', q.id, q.o));
    PERFORM pg_temp.ok(pg_temp.save(q.id, jsonb_build_object(q.o, jsonb_build_object('title', 'Edited', 'body', 'Now: ' || q.body))) = 'saved', format('PW-3 %s %s can be edited', q.id, q.o));
    v := public.push_alert_rule_v1(q.id, q.o);
    PERFORM pg_temp.ok(v->>'title' = 'Edited' AND v->>'body' = 'Now: ' || q.body, format('PW-3 the edit reaches %s %s', q.id, q.o));
    PERFORM pg_temp.ok(pg_temp.save(q.id, jsonb_build_object(q.o, jsonb_build_object('title', 'Edited', 'body', 'Now {amuont}'))) = 'unknown_detail', format('PW-4 %s %s: a detail it does not have is refused', q.id, q.o));
    PERFORM pg_temp.ok(pg_temp.save(q.id, jsonb_build_object(q.o, jsonb_build_object('title', 'Edited', 'body', ' '))) = 'message_required', format('PW-4 %s %s: a blank message is refused', q.id, q.o));
    v := public.push_alert_rule_v1(q.id, NULL);
    PERFORM pg_temp.ok((v->'needs_words') IS NOT DISTINCT FROM CASE WHEN q.id LIKE 'source_refund%' THEN NULL ELSE 'true'::jsonb END, format('PW-5 %s without an outcome: %s', q.id, v));
    PERFORM pg_temp.save(q.id, jsonb_build_object(q.o, NULL));
    PERFORM pg_temp.ok(NOT public.push_alert_rule_v1(q.id, q.o) ?| ARRAY['title', 'body', 'needs_words'], format('PW-6 %s %s has its original words back', q.id, q.o));
  END LOOP;
END $w$;
SELECT pg_temp.ok(pg_temp.save('source_refund_buyer_state', '{"other": {"title": "x", "body": "y"}}') = 'words_fixed', 'PW-7 the refund message we cannot match has no words to edit');
ROLLBACK;
