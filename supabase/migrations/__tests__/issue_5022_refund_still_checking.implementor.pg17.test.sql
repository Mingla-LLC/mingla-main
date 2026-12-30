-- #5022: the provider was asked about a venue order's refund and has not
-- answered. Host says so, offers nothing that moves money, and the state ends
-- by itself once the provider answers, on both providers, at the Till and in Orders.
-- MINGLA-INVARIANT: I-5022-NO-ANSWER-IS-SAID | issue #5022 | While the provider was asked for a venue order's refund and has not said what became of it, Host says that it is still being checked and offers no way to send or give back that money; as soon as the provider answers, that ends by itself
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
-- What the Till is sent: the state, who has not answered, may it be sorted | refunds to sort and their provider.
CREATE FUNCTION public.t50_till(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', p->>'refundStatus', COALESCE(p->>'refundChecking', '-'), p->>'refundCanSort') || ' | ' || COALESCE((
      SELECT string_agg(COALESCE(x->>'refundChecking', 'sort'), ',') FROM jsonb_array_elements(public.issue_4490_till_checks(s.venue_id, b.account_id)->'refundsToSort') x
      WHERE x->>'saleId' = s.id::text), 'none')
  FROM public.t50_sale(p_k) s JOIN public.brands b ON b.id = s.brand_id
  CROSS JOIN LATERAL jsonb_array_elements(public.issue_4490_till_sale_projection(s.id)->'payments') p WHERE p->>'id' = public.t50_id(p_k || '_pay')::text $f$;
-- What Orders reads.
CREATE FUNCTION public.t50_row(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT refund_checking || ' ' || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(p_k) $f$;
-- The sweep asked, and got no answer.
CREATE FUNCTION public.t50_silence(p_k text, p_code text DEFAULT 'source_refund_retry') RETURNS void LANGUAGE sql AS $f$
  SELECT public.schedule_source_refund_retry(public.t50_id(p_k || '_ref'), p_code) $f$;
-- The sweep looks: how long after the refund stopped it began, and how it ended.
CREATE FUNCTION public.t50_look(p_k text, p_minutes integer, p_answered boolean DEFAULT true) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid := public.t50_id(p_k || '_ref'); d timestamptz;
BEGIN
  UPDATE public.source_refunds SET provider_check_due_at = now() - interval '1 minute' WHERE id = v AND provider_check_due_at IS NOT NULL;
  SELECT c.provider_check_due_at INTO d FROM public.issue_5022_refund_checks_claim(100) c WHERE c.id = v;
  IF d IS NULL THEN RETURN 'not asked'; END IF;
  UPDATE public.source_refunds SET provider_state_at = d - interval '30 minutes' - make_interval(mins => p_minutes) WHERE id = v;
  IF p_answered THEN PERFORM public.issue_5022_refund_checked(v, d); ELSE PERFORM public.issue_5022_refund_fee_unanswered(v, d); END IF;
  RETURN (SELECT last_error_code || CASE WHEN provider_check_due_at IS NULL THEN ' done' ELSE ' asks again' END FROM public.source_refunds WHERE id = v);
END $f$;
CREATE FUNCTION public.t50_touched(p_k text) RETURNS boolean LANGUAGE sql AS $f$ SELECT updated_at > '2001-01-01' FROM public.t50_sale(p_k) $f$;
CREATE FUNCTION public.t50_untouched(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN SET LOCAL session_replication_role = replica; UPDATE public.venue_till_sales SET updated_at = '2000-01-01' WHERE id = public.t50_id(p_k); SET LOCAL session_replication_role = origin; END $f$;

-- 1. Stripe waits for the guest too long, and never answers the cancel.
SELECT public.t50_card('c1');
SELECT public.t50_refund('c1');
SELECT public.t50_eq(public.t50_till('c1'), 'sent - false | none', 'K1 asked for: sent');
SELECT public.t50_said('c1', 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 're_c1');
SELECT public.t50_eq(public.t50_till('c1'), 'sent - false | none', 'K1 Stripe waits for the guest: sent');
SELECT public.t50_silence('c1');
SELECT public.t50_eq(public.t50_till('c1'), 'sent - false | none', 'K1 a look that failed is not a cancel');
SELECT public.t50_untouched('c1');
SELECT public.t50_silence('c1', 'refund_cancel_unanswered');
SELECT public.t50_eq(public.t50_till('c1') || ' ' || public.t50_touched('c1'), 'sent stripe false | none true', 'K2 the cancel has no answer: said, and an open screen hears of it');
SELECT public.t50_untouched('c1');
SELECT public.t50_silence('c1', 'refund_cancel_unanswered');
SELECT public.t50_eq(public.t50_till('c1') || ' ' || public.t50_touched('c1'), 'sent stripe false | none false', 'K2 still none: nothing new to say');
SELECT public.t50_said('c1', 'failed_terminal', 'buyer_refund', NULL, 'attention_expired', NULL, 're_c1');
SELECT public.t50_eq(public.t50_till('c1'), 'failed - true | sort', 'K3 it was called off: the guest is owed, and there is a way');
SELECT public.t50_card('c2');
SELECT public.t50_refund('c2');
SELECT public.t50_said('c2', 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 're_c2');
SELECT public.t50_silence('c2', 'refund_cancel_unanswered');
SELECT public.t50_said('c2', 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 're_c2b');
SELECT public.t50_said('c2', 'processed', 'buyer_refund', NULL, NULL, NULL, 're_c2');
SELECT public.t50_eq(public.t50_till('c2'), 'refunded - false | none', 'K3 or the guest had it after all');
-- It was over before we ever saw it wait.
SELECT public.t50_card('c3');
SELECT public.t50_refund('c3');
SELECT public.t50_said('c3', 'provider_pending', 'buyer_refund', NULL, NULL, NULL, 're_c3');
SELECT public.t50_silence('c3', 'refund_cancel_unanswered');
SELECT public.t50_eq(public.t50_till('c3') || ' ' || (SELECT buyer_state FROM public.t50_ref('c3')), 'sent stripe false | none failed_retryable', 'K3 said too when it had never been seen waiting');
SELECT public.t50_said('c3', 'failed_terminal', 'buyer_refund', NULL, 'attention_expired', NULL, 're_c3');
SELECT public.t50_eq(public.t50_till('c3'), 'failed - true | sort', 'K3 and over once it is called off');

-- 2. The request for the refund itself was never answered, on both providers.
SELECT public.t50_card(k, NULL, 50, 0, k = 'pn') FROM (VALUES ('sn'), ('pn')) x(k);
SELECT public.t50_refund(k) FROM (VALUES ('sn'), ('pn')) x(k);
SELECT public.t50_silence(k) FROM (VALUES ('sn'), ('pn')) x(k);
SELECT public.t50_eq(public.t50_till('sn') || ' / ' || public.t50_till('pn'), 'sent stripe false | none / sent paystack false | none', 'K4 each names its own provider');
SELECT public.t50_eq((SELECT string_agg(c->>'refundChecking', ',') FROM jsonb_array_elements(public.issue_4490_till_checks(public.t50_id('venue'), public.t50_id('owner'))->'paid') c
  WHERE c->>'id' = public.t50_id('sn')::text), 'stripe', 'K4 and so does its line in Checks');
SELECT public.t50_said('sn', 'provider_pending');
SELECT public.t50_said('pn', 'failed_terminal', 'buyer_refund', NULL, 'paystack_refund_refused');
SELECT public.t50_eq(public.t50_till('sn') || ' / ' || public.t50_till('pn'), 'sent - false | none / failed - true | sort', 'K5 answered: on its way, or refused');
SELECT public.t50_silence('sn');
SELECT public.t50_eq(public.t50_till('sn'), 'sent - false | none', 'K5 one the provider has made is on its way, though a later look failed');
-- An earlier try that waits for the guest is known, and nothing was sent.
SELECT public.t50_card('wt', NULL, 50, 0, true); SELECT public.t50_refund('wt'); SELECT public.t50_silence('wt', 'source_refund_earlier_try_waiting');
SELECT public.t50_eq(public.t50_till('wt'), 'sent - false | none', 'K5 a try that waits for the guest is not a question');

-- 3. A day without an answer: it is stopped, and asked about until there is one.
SELECT public.t50_card(k, NULL, 50, 0, k LIKE 'p%') FROM (VALUES ('s1'), ('p1'), ('p2')) x(k);
SELECT public.t50_refund(k) FROM (VALUES ('s1'), ('p1'), ('p2')) x(k);
SELECT public.t50_silence(k), public.t50_said(k, 'failed_terminal', 'buyer_refund', NULL, 'refund_unanswered') FROM (VALUES ('s1'), ('p1'), ('p2')) x(k);
SELECT public.t50_eq(public.t50_till('s1') || ' / ' || public.t50_till('p1'), 'failed stripe false | stripe / failed paystack false | paystack', 'K6 no way to give it back yet');
SELECT public.t50_eq(public.t50_look('p1', 60, false), 'refund_unanswered asks again', 'K7 no answer: asked again');
SELECT public.t50_eq(public.t50_look('p1', 5), 'refund_unanswered asks again', 'K7 the last request may still have been under way: not sure yet');
SELECT public.t50_eq(public.t50_look('p1', 11) || ' ' || public.t50_look('s1', 11), 'refund_not_found done refund_not_found done', 'K7 the provider has none');
SELECT public.t50_eq(public.t50_till('s1') || ' / ' || public.t50_till('p1'), 'failed - true | sort / failed - true | sort', 'K8 now the guest can be paid');
SELECT public.t50_eq(public.t50_look('p1', 60), 'not asked', 'K8 and it is over');
SELECT public.t50_said('p2', 'processed', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq(public.t50_till('p2'), 'refunded - false | none', 'K8 or it was paid all along');
-- A refund that failed for a known reason is never asked about.
SELECT public.t50_card('kn'); SELECT public.t50_refund('kn'); SELECT public.t50_said('kn', 'failed_terminal', 'buyer_refund', NULL, 'stripe_refund_refused');
SELECT public.t50_eq(public.t50_till('kn') || ' ' || public.t50_look('kn', 60), 'failed - true | sort not asked', 'K9 a refusal is an answer');

-- 4. The same for a phone order.
SELECT public.t50_order('o1', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]', '{}');
SELECT public.t50_pay(public.t50_id('o1'));
SELECT public.pg_venue_order_mint_refund(public.t50_id('o1'), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
INSERT INTO t50_ids SELECT 'o1_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('o1');
SELECT public.t50_eq(public.t50_row('o1'), 'false 0', 'K10 asked for');
SELECT public.t50_silence('o1');
SELECT public.t50_eq(public.t50_row('o1'), 'true 0', 'K10 no answer');
SELECT public.t50_said('o1', 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 're_o1');
SELECT public.t50_eq(public.t50_row('o1'), 'false 0', 'K11 Stripe waits for the guest');
SELECT public.t50_silence('o1', 'refund_cancel_unanswered');
SELECT public.t50_eq(public.t50_row('o1'), 'true 0', 'K11 the cancel has no answer');
SELECT public.t50_said('o1', 'failed_terminal', 'buyer_refund', NULL, 'attention_expired', NULL, 're_o1');
SELECT public.t50_eq(public.t50_row('o1'), 'false 1200', 'K11 it was called off');
SELECT public.t50_order('o2', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]', '{}');
SELECT public.t50_pay(public.t50_id('o2'));
SELECT public.pg_venue_order_mint_refund(public.t50_id('o2'), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
INSERT INTO t50_ids SELECT 'o2_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('o2');
SELECT public.t50_silence('o2'), public.t50_said('o2', 'failed_terminal', 'buyer_refund', NULL, 'refund_unanswered');
SELECT public.t50_eq(public.t50_row('o2'), 'true 1200', 'K12 stopped after a day');
SELECT public.t50_eq(public.t50_look('o2', 11) || ' ' || public.t50_row('o2'), 'refund_not_found done false 1200', 'K12 until the provider says it has none');

-- 5. Other refunds are not touched by any of it.
SELECT public.t50_eq((SELECT count(*) FROM public.source_refunds r WHERE r.source_type <> 'venue_menu_order' AND public.issue_5022_refund_checking(r) IS NOT NULL), 0::bigint, 'K13 only venue orders');
SELECT public.t50_eq((SELECT count(*) FROM pg_proc p CROSS JOIN pg_roles r WHERE p.proname IN ('issue_5022_refund_checking', 'issue_5022_refund_checking_changed',
    'issue_5022_refund_stopped_unanswered', 'issue_5022_refund_ask_again') AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')),
  0::bigint, 'K14 nobody calls them from outside');
ROLLBACK;
