-- #5022: a venue's refunds in Admin: which venue, what can be tried again, and
-- what a person has to look at.
-- MINGLA-INVARIANT: I-5022-ADMIN-RETRY-EVERY-STOPPED-REFUND | issue #5022 | Admin can try every stopped refund again, one stopped by the fee check too, and never one that was given back another way
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
CREATE FUNCTION public.t50_row(p_k text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT i->'safeSummary' FROM public.admin_list_source_refund_operations(public.t50_id('owner'), '{"sourceType":["venue_menu_order"]}', repeat('a', 64), NULL, 0, 100) l,
    jsonb_array_elements(l.items) i WHERE i->>'itemId' = public.t50_id(p_k || '_ref')::text $f$;
CREATE FUNCTION public.t50_open(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT (s->>'venue_name') || '|' || (s->>'retryable') || '|' || (s->>'sorted') || '|' || COALESCE(s->>'ops_note', '-')
  FROM (SELECT public.admin_get_source_refund_operation(public.t50_id(p_k || '_ref'))->'summary' s) x $f$;
CREATE FUNCTION public.t50_admin_retry(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN public.issue_5022_admin_refund_retry(public.t50_id(p_k || '_ref'), 'Try it again', public.t50_id('owner'), 'owner@t5022.test', '[]', 5000)->>'buyer_state';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $f$;

SELECT public.t50_card('a');
SELECT public.t50_refund('a');
SELECT public.t50_eq((public.t50_row('a')->>'venueName') || '|' || (public.t50_row('a')->>'sorted'), 'Harmattan Kitchen|false', 'D1 the list says which venue');
SELECT public.t50_eq(public.t50_open('a'), 'Harmattan Kitchen|false|false|-', 'D1 one that is on its way cannot be sent again');
SELECT public.t50_eq(public.t50_admin_retry('a'), 'retry_not_allowed', 'D1 and is refused');
SELECT public.t50_said('a', 'failed_terminal');
SELECT public.t50_eq(public.t50_open('a'), 'Harmattan Kitchen|true|false|-', 'D2 a stopped one can');
SELECT public.t50_eq(public.t50_admin_retry('a'), 'queued', 'D2 and is');
SELECT public.t50_said('a', 'failed_terminal');
SELECT public.issue_5022_till_refund_give_back(public.t50_id('a_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id('a_pay')));
SELECT public.t50_eq(public.t50_open('a') || '|' || (public.t50_row('a')->>'sorted'), 'Harmattan Kitchen|false|true|' || COALESCE((public.t50_ref('a')).ops_note, '-') || '|true', 'D3 not one that was given back another way');
SELECT public.t50_eq(public.t50_admin_retry('a'), 'till_refund_already_sorted', 'D3 and is refused for good');

-- Stopped by the check of Mingla's fee, with nothing sent: made before #5022, or another kind of refund.
SELECT public.t50_card('fee');
SELECT public.t50_refund('fee');
SELECT public.t50_said('fee', 'needs_attention', 'application_fee_reversal');
SELECT public.t50_eq((public.t50_ref('fee')).buyer_state || ' ' || (public.t50_ref('fee')).fee_state, 'queued needs_attention', 'D4 the fee check stopped it');
SELECT public.t50_eq(public.t50_open('fee'), 'Harmattan Kitchen|true|false|-', 'D4 it can be tried again');
SELECT public.t50_eq(public.t50_admin_retry('fee'), 'queued', 'D4 and is');
SELECT public.t50_ok((SELECT count(*) = 1 FROM public.claim_source_refund_operations('t5022-admin', 25, now()) c WHERE c.id = public.t50_id('fee_ref')), 'D4 the next run takes it');
SELECT public.t50_eq((SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated') AND (has_function_privilege(r.rolname, 'public.admin_get_source_refund_operation(uuid)', 'EXECUTE')
  OR has_function_privilege(r.rolname, 'public.issue_5022_refund_retryable(public.source_refunds)', 'EXECUTE'))), 0::bigint, 'D5 only the server reads this');
ROLLBACK;
