-- issue #3281 bundle 7a: a guest who kept a ticket after a partial refund
-- still gets in, and refunding only an add-on never takes the tickets away.
--
-- Three defects, one rule each.
--
-- 1. The door scan refused every ticket on an order that was not exactly
--    'paid'. An order becomes 'partial_refund' when one of two tickets is
--    refunded, or when only an add-on is, so the guest's remaining valid
--    ticket scanned as void. The guest list, the door search and the guest
--    capacity count already treat 'partial_refund' as a live order; only the
--    scan and the name check-in disagreed. The scan's own per-ticket ladder,
--    which runs next, still voids a refunded, pending-refund, void or
--    transferred ticket, so admitting the order admits only what is valid.
-- 2. The roster name check-in (issue_4931_roster_check_in) skipped the same
--    tickets and did not count their already-used ones.
--    Both now ask one helper, issue_3281_order_admits(payment_status,
--    cancelled_at): 'paid' or 'partial_refund', on an order that is not
--    cancelled. The cancelled test matters: cancelling a trip booking sets
--    orders.cancelled_at and never touches the tickets, and leaves the order
--    'partial_refund' (a kept deposit) or still 'paid' (nothing refunded, or
--    the refund still on its way). A cancelled booking is refused in both
--    states. The second is new: until now a cancelled booking that was still
--    'paid' scanned in. Only a trip booking cancel can produce it (the other
--    two writers of cancelled_at also set payment_status 'cancelled').
-- 3. On the Stripe path, issue_2097_record_buyer_refund sets aside one valid
--    ticket per refunded ticket line and, when the refund has no ticket line
--    at all, falls back to setting aside EVERY valid ticket on the order (a
--    whole-order refund recorded without lines). A refund of only an add-on
--    also has no ticket line, so every ticket the buyer kept went to
--    refund_pending and then refunded. The fallback now runs only when the
--    refund has no add-on line either, or when its own request says it is a
--    full refund (refunds.metadata.refund_request_manifest.is_full_refund,
--    written by biz_refund_order and admin_refund_order: the case of a free
--    ticket handed back together with its paid add-on, which writes no
--    ticket line). Everything else in the function is untouched.
--    Not changed here: a free ticket handed back while another is kept
--    writes no line naming it, so neither is set aside (the Paystack path
--    already behaves this way). Until that return gets its own record, the
--    handed-back free ticket still scans in along with the kept one; before
--    this change both were refused.
--
-- Technique: each function's live definition is pinned by md5, then one
-- fragment, found exactly once, is replaced in place (as in
-- 20290318003281_issue_3281_card_from_price.sql). No function body is
-- restated, so the gates that read the latest written-out definition of the
-- scan keep reading the same file; the suite below asserts the live text.
-- Signatures, SECURITY DEFINER, search_path and grants do not move.
--
-- This does not repair tickets an earlier add-on-only refund already voided.
-- Safe before or after the merge. Undo for the scan and the name check-in:
-- replace the helper's body with "p_payment_status = 'paid'" (both then
-- answer as before). That does not undo the refund change; for that, restore
-- issue_2097_record_buyer_refund's previous definition (md5 below).
-- Gate: __tests__/issue_3281_partial_refund_admission.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_ticket_scan(uuid,text,uuid,text)', '3b95520c6dd51b676cd3c41956a3e481'),
    ('public.issue_4931_roster_check_in(uuid,text)', '4c51434e29adf25ceacf991b7d7604b2'),
    ('public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)', 'fbc15a3a0fb7dc97a76a28ba82b34d90')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 partial refund admission drift: % expected %, got %', r.sig, r.expected_md5, v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Invariant I-3281-PARTIAL-REFUND-ADMITS (declared in __tests__/issue_3281_partial_refund_admission.implementor.pg17.test.sql).
-- Called only from inside the scan and the name check-in, which run as their
-- owner; no client role may call it.
CREATE FUNCTION public.issue_3281_order_admits(p_payment_status text, p_cancelled_at timestamptz)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    p_payment_status IN ('paid', 'partial_refund') AND p_cancelled_at IS NULL,
    false)
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_order_admits(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_order_admits(text, timestamptz) TO service_role;
COMMENT ON FUNCTION public.issue_3281_order_admits(text, timestamptz) IS
  'Issue #3281: may a ticket on an order in this state be admitted, before its own status is checked (I-3281-PARTIAL-REFUND-ADMITS). True for paid or partial_refund on an order that is not cancelled. Read by biz_ticket_scan and issue_4931_roster_check_in.';

-- Replace one fragment of a function's live definition. The fragment must be
-- there exactly once.
CREATE FUNCTION pg_temp.issue_3281_admission_patch(p_signature text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text;
  v_found integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_found := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_found <> 1 THEN
    RAISE EXCEPTION 'issue #3281 partial refund admission shape mismatch: % expected 1 match, found % for [%]', p_signature, v_found, left(p_old, 60);
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

-- 1. The scan reads the order's cancelled mark and asks the helper.
SELECT pg_temp.issue_3281_admission_patch(
  'public.biz_ticket_scan(uuid,text,uuid,text)',
  $old$    SELECT t.*, o.buyer_name, o.payment_status, tt.name AS ticket_name$old$,
  $new$    SELECT t.*, o.buyer_name, o.payment_status, o.cancelled_at AS order_cancelled_at, tt.name AS ticket_name$new$);
SELECT pg_temp.issue_3281_admission_patch(
  'public.biz_ticket_scan(uuid,text,uuid,text)',
  $old$    ELSIF v_ticket.payment_status <> 'paid' THEN$old$,
  $new$    -- issue #3281: a partly refunded order still admits its valid tickets.
    ELSIF NOT public.issue_3281_order_admits(v_ticket.payment_status, v_ticket.order_cancelled_at) THEN$new$);

-- 2. The name check-in: the same rule on both of its tests.
SELECT pg_temp.issue_3281_admission_patch(
  'public.issue_4931_roster_check_in(uuid,text)',
  $old$    SELECT t.id, t.status, o.payment_status, o.booked_start_at, o.event_date_id,$old$,
  $new$    SELECT t.id, t.status, o.payment_status, o.cancelled_at AS order_cancelled_at, o.booked_start_at, o.event_date_id,$new$);
SELECT pg_temp.issue_3281_admission_patch(
  'public.issue_4931_roster_check_in(uuid,text)',
  $old$    IF v_ticket.payment_status = 'paid' AND v_ticket.status = 'used' THEN$old$,
  $new$    IF public.issue_3281_order_admits(v_ticket.payment_status, v_ticket.order_cancelled_at) AND v_ticket.status = 'used' THEN$new$);
SELECT pg_temp.issue_3281_admission_patch(
  'public.issue_4931_roster_check_in(uuid,text)',
  $old$    CONTINUE WHEN v_ticket.payment_status <> 'paid' OR v_ticket.status <> 'valid';$old$,
  $new$    CONTINUE WHEN NOT public.issue_3281_order_admits(v_ticket.payment_status, v_ticket.order_cancelled_at) OR v_ticket.status <> 'valid';$new$);

-- 3. The whole-order fallback no longer fires for a refund of add-ons only.
SELECT pg_temp.issue_3281_admission_patch(
  'public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)',
  $old$  IF NOT FOUND THEN
    INSERT INTO public.ticket_refund_quarantine(attempt_id,ticket_id,prior_status)$old$,
  $new$  -- issue #3281: no ticket line means "every ticket" only when the refund has
  -- no add-on line either, or says itself that it is a full refund.
  IF NOT FOUND AND (
       NOT EXISTS (SELECT 1 FROM public.refund_add_on_line_items ra WHERE ra.refund_id=v.refund_id)
       OR COALESCE((SELECT r.metadata #>> '{refund_request_manifest,is_full_refund}'
                      FROM public.refunds r WHERE r.id=v.refund_id), '') = 'true') THEN
    INSERT INTO public.ticket_refund_quarantine(attempt_id,ticket_id,prior_status)$new$);

DROP FUNCTION pg_temp.issue_3281_admission_patch(text, text, text);

COMMIT;
