-- issue #3281 bundle 7c-2: a settled refund takes back the right tickets and
-- leaves the order in its true state, on Stripe and Paystack, from Host, Admin
-- and the provider's own dashboard.
--
-- Four defects.
--
-- 1. An order kept saying 'partial_refund' after everything paid had been
--    returned, whenever it also held a free line (buy two get one free, or a
--    free ticket type). A free line is never named in a refund, so it counted
--    as not returned for ever, and the order kept holding its night.
--    Now a free line counts as returned once none of its tickets is still
--    live. A free pass that was scanned stays 'used', so its order stays
--    'partial_refund' and the kept pass is still honoured. A plain free line
--    that never had a ticket still keeps the order partial, as before.
-- 2. The three commit functions worked that status out before they voided the
--    tickets, so the free passes (voided by issue_4830_tickets_free_reconcile
--    when their paid tickets go) were still live when it was read. They now
--    void first. issue_2097_finalize_refund_attempt already did.
-- 3. On the Stripe path, issue_2097_record_buyer_refund chose tickets by type
--    and age alone. It could set aside an older free pass and leave a paid,
--    refunded ticket valid; take the ticket of another line of the same type;
--    count one ticket for two lines; and, for one refund sent back over two
--    charges, set aside the whole quantity once per charge. It now follows
--    the commit functions' rule (the line's own tickets, or old tickets that
--    carry no line; never a free-with pass), and a refund sets its tickets
--    aside once, on the first of its charges.
--    One line can have several refund rows, one per instalment, each carrying
--    the full quantity; they are read as one.
-- 4. Two one-ticket refunds recorded at the same moment could choose the same
--    ticket, and the second was dropped silently; a Stripe refund and a
--    dashboard or Host refund could do the same. All four pickers now lock
--    each ticket as they choose it, so the second waits and takes the next
--    one. The Stripe path locks the tickets, not the order: it already holds
--    the instalment (through issue_4522_refund_payout_hold) and will need the
--    event, and instalment charges and late signs take those with the order in
--    another sequence.
--
-- In all four pickers a line's own tickets go before old tickets that carry no
-- line, so an unlabelled ticket is left for the line that needs it.
--
-- Locks. A ticket update locks its ticket type (issue_2491_tickets_counters).
-- On a trip, writing orders.payment_status also takes the trip's advisory lock
-- (biz_trip_order_delete_lock), and checkout takes that lock before the ticket
-- type. Voiding first would take them the other way round and could deadlock
-- after the money has moved, so issue_3281_lock_trip_order takes the advisory
-- lock right after the order row, before any ticket. The finalizer already
-- voided first and gets the same line.
--
-- Not changed: an order that settled before this and is stuck as
-- 'partial_refund'; a refund the provider later fails (its tickets stay out);
-- a plain free ticket named in a full refund, which stays 'valid' on a
-- 'refunded' order (the door refuses it).
--
-- Technique: md5 drift guards, then fragments found exactly once are replaced
-- in the live definitions (as in 20290319003281). Signatures, SECURITY
-- DEFINER, search_path and grants do not move. Safe before or after the merge.
-- Undo: restore the six definitions named below by their md5, then drop
-- issue_3281_lock_trip_order.
-- Gate: __tests__/issue_3281_refund_settles_right_tickets.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3281_settled_payment_status(uuid)', '998076660f0a5a904867f375ff679ea0'),
    ('public.biz_refund_order_commit(uuid,text,integer,text,text)', 'ae8c6d58dc9bdebec10c2db007d9793d'),
    ('public.admin_refund_order_commit(uuid,text,integer,text,text)', '5a08f15e4623f74f72a5141b918b8ab8'),
    ('public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)', '884b7b1e729af691980c11fc855c4bcd'),
    ('public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)', '2c3d62ed8df5a41c9ba26f75bef465f0'),
    ('public.issue_2097_finalize_refund_attempt(uuid,uuid,bigint,text,text,text,text,text)', 'c11c30b3e2232f50d12ba5c23cbcdce0')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 refund settles right tickets drift: % expected %, got %', r.sig, r.expected_md5, v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Called only from the refund functions below, which run as their owner.
CREATE FUNCTION public.issue_3281_lock_trip_order(p_order_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- The same key as biz_trip_order_delete_lock. Only trips take it.
  PERFORM pg_advisory_xact_lock(hashtextextended(e.id::text, 1971))
     FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE o.id = p_order_id AND e.event_type = 'trip';
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_lock_trip_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_lock_trip_order(uuid) TO service_role;
COMMENT ON FUNCTION public.issue_3281_lock_trip_order(uuid) IS
  'Issue #3281: takes a trip''s order lock (the key of biz_trip_order_delete_lock) before a refund touches tickets, so refunds and trip checkout lock in one order. Does nothing for other events.';

-- Replace one fragment of a function's live definition. The fragment must be
-- there exactly once.
CREATE FUNCTION pg_temp.issue_3281_settle_patch(p_signature text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text;
  v_found integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_found := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_found <> 1 THEN
    RAISE EXCEPTION 'issue #3281 refund settles right tickets shape mismatch: % expected 1 match, found % for [%]', p_signature, v_found, left(p_old, 60);
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

-- 1. A free line is returned once none of its tickets is live.
SELECT pg_temp.issue_3281_settle_patch(
  'public.issue_3281_settled_payment_status(uuid)',
  $old$       AND oli.quantity > ($old$,
  $new$       -- A free line is never named in a refund: its tickets say whether it is
       -- back. A plain free line needs at least one ticket to say so.
       AND NOT (oli.unit_price_cents = 0
         AND (oli.free_with_line_item_id IS NOT NULL OR EXISTS (
           SELECT 1 FROM public.tickets had
            WHERE had.order_id = p_order_id
              AND (had.order_line_item_id = oli.id
                   OR (had.order_line_item_id IS NULL AND had.ticket_type_id = oli.ticket_type_id))))
         AND NOT EXISTS (
           SELECT 1 FROM public.tickets live
            WHERE live.order_id = p_order_id
              AND (live.order_line_item_id = oli.id
                   OR (live.order_line_item_id IS NULL AND live.ticket_type_id = oli.ticket_type_id))
              AND live.status NOT IN ('void', 'refunded')))
       AND oli.quantity > ($new$);

-- One refund can hold a line once per instalment, each row with the full
-- quantity: count it once.
SELECT pg_temp.issue_3281_settle_patch(
  'public.issue_3281_settled_payment_status(uuid)',
  $old$         SELECT COALESCE(SUM(rli.quantity), 0)
           FROM public.refund_line_items rli
           JOIN public.refunds r ON r.id = rli.refund_id
          WHERE rli.order_line_item_id = oli.id AND r.status = 'succeeded'
$old$,
  $new$         -- One refund can hold a line once per instalment, each row with the full
         -- quantity: count it once.
         SELECT COALESCE(SUM(per_refund.quantity), 0)
           FROM (SELECT MAX(rli.quantity) AS quantity
                   FROM public.refund_line_items rli
                   JOIN public.refunds r ON r.id = rli.refund_id
                  WHERE rli.order_line_item_id = oli.id AND r.status = 'succeeded'
                  GROUP BY rli.refund_id) per_refund
$new$);

-- 2. The commit functions: lock the trip, void the tickets, then settle.
DO $commit$
DECLARE v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.biz_refund_order_commit(uuid,text,integer,text,text)',
    'public.admin_refund_order_commit(uuid,text,integer,text,text)'
  ] LOOP
    PERFORM pg_temp.issue_3281_settle_patch(v_sig,
      $old$  PERFORM 1 FROM public.orders WHERE id = v_order.id FOR NO KEY UPDATE;
$old$,
      $new$  PERFORM 1 FROM public.orders WHERE id = v_order.id FOR NO KEY UPDATE;
  PERFORM public.issue_3281_lock_trip_order(v_order.id);
$new$);
    PERFORM pg_temp.issue_3281_settle_patch(v_sig,
      $old$  v_new_payment_status := public.issue_3281_settled_payment_status(v_order.id);

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = v_order.id;

$old$, '');
    PERFORM pg_temp.issue_3281_settle_patch(v_sig,
      $old$    WHERE t.id IN (
      SELECT t2.id
      FROM public.tickets t2
      WHERE t2.order_id = v_order.id
        AND t2.ticket_type_id = v_line_item.ticket_type_id
        AND t2.status = 'valid'
        -- #4830: a refund line voids its own paid tickets, never a free one;
        -- free tickets follow through issue_4830_reconcile_free (D-2).
        AND (t2.order_line_item_id IS NULL OR v_line_item.order_line_item_id IS NULL
             OR t2.order_line_item_id = v_line_item.order_line_item_id)
        AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                         WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
      ORDER BY t2.created_at ASC
      LIMIT v_line_item.quantity
    );
  END LOOP;
$old$,
      $new$    -- issue #3281 — an array is worked out once. IN may run its query again
    -- for each ticket, and with a lock and a limit each run takes another.
    WHERE t.id = ANY (ARRAY(
      SELECT t2.id
      FROM public.tickets t2
      WHERE t2.order_id = v_order.id
        AND t2.ticket_type_id = v_line_item.ticket_type_id
        AND t2.status = 'valid'
        -- #4830: a refund line voids its own paid tickets, never a free one;
        -- free tickets follow through issue_4830_reconcile_free (D-2).
        AND (t2.order_line_item_id IS NULL OR v_line_item.order_line_item_id IS NULL
             OR t2.order_line_item_id = v_line_item.order_line_item_id)
        AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                         WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
      ORDER BY (t2.order_line_item_id IS NULL), t2.created_at, t2.id
      LIMIT v_line_item.quantity
      -- issue #3281 — a ticket a Stripe refund is setting aside is not ours.
      FOR UPDATE OF t2
    ));
  END LOOP;

  -- issue #3281 — after the tickets: a free pass goes only when they do.
  v_new_payment_status := public.issue_3281_settled_payment_status(v_order.id);

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = v_order.id;
$new$);
  END LOOP;
END;
$commit$;

SELECT pg_temp.issue_3281_settle_patch(
  'public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)',
  $old$  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR NO KEY UPDATE;
  -- Recompute cumulative$old$,
  $new$  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR NO KEY UPDATE;
  PERFORM public.issue_3281_lock_trip_order(p_order_id);
  -- Recompute cumulative$new$);
SELECT pg_temp.issue_3281_settle_patch(
  'public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)',
  $old$  -- issue #3281 — a replay must not undo a settled full cancellation.
  v_new_payment_status := CASE
    WHEN v_order.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN v_total_refunded_cents = 0 THEN v_order.payment_status
    ELSE public.issue_3281_settled_payment_status(p_order_id) END;

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = p_order_id;

$old$, '');
SELECT pg_temp.issue_3281_settle_patch(
  'public.biz_refund_order_commit_from_webhook(uuid,text,integer,character,integer,text)',
  $old$      WHERE t.id IN (
        SELECT t2.id
        FROM public.tickets t2
        WHERE t2.order_id = p_order_id
          AND t2.ticket_type_id = v_line.ticket_type_id
          AND t2.status = 'valid'
          -- #4830: a refund line voids its own paid tickets, never a free one;
          -- free tickets follow through issue_4830_reconcile_free (D-2).
          AND (t2.order_line_item_id IS NULL OR v_line.order_line_item_id IS NULL
               OR t2.order_line_item_id = v_line.order_line_item_id)
          AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                           WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
        ORDER BY t2.created_at ASC
        LIMIT v_line.quantity
      );
    END LOOP;
  END IF;
$old$,
  $new$      -- issue #3281 — an array is worked out once. IN may run its query again
      -- for each ticket, and with a lock and a limit each run takes another.
      WHERE t.id = ANY (ARRAY(
        SELECT t2.id
        FROM public.tickets t2
        WHERE t2.order_id = p_order_id
          AND t2.ticket_type_id = v_line.ticket_type_id
          AND t2.status = 'valid'
          -- #4830: a refund line voids its own paid tickets, never a free one;
          -- free tickets follow through issue_4830_reconcile_free (D-2).
          AND (t2.order_line_item_id IS NULL OR v_line.order_line_item_id IS NULL
               OR t2.order_line_item_id = v_line.order_line_item_id)
          AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                           WHERE fl.id = t2.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
        ORDER BY (t2.order_line_item_id IS NULL), t2.created_at, t2.id
        LIMIT v_line.quantity
        -- issue #3281 — a ticket a Stripe refund is setting aside is not ours.
        FOR UPDATE OF t2
      ));
    END LOOP;
  END IF;

  -- issue #3281 — after the tickets: a free pass goes only when they do.
  -- A replay must not undo a settled full cancellation.
  v_new_payment_status := CASE
    WHEN v_order.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN v_total_refunded_cents = 0 THEN v_order.payment_status
    ELSE public.issue_3281_settled_payment_status(p_order_id) END;

  UPDATE public.orders
  SET payment_status = v_new_payment_status,
      refunded_amount_cents = v_total_refunded_cents,
      updated_at = now()
  WHERE id = p_order_id;
$new$);

-- 3 and 4. The Stripe path sets aside each line's own tickets, once.
SELECT pg_temp.issue_3281_settle_patch(
  'public.issue_2097_record_buyer_refund(uuid,uuid,bigint,text,text)',
  $old$  FOR q IN SELECT rli.ticket_type_id,rli.quantity FROM public.refund_line_items rli WHERE rli.refund_id=v.refund_id LOOP
    INSERT INTO public.ticket_refund_quarantine(attempt_id,ticket_id,prior_status)
    SELECT v.id,t.id,'valid' FROM public.tickets t WHERE t.order_id=v.order_id
      AND t.ticket_type_id=q.ticket_type_id AND t.status='valid'
      ORDER BY t.created_at,t.id LIMIT q.quantity ON CONFLICT DO NOTHING;
  END LOOP;
$old$,
  $new$  -- issue #3281: a line has one row per instalment, each with its full quantity.
  FOR q IN SELECT rli.order_line_item_id,rli.ticket_type_id,max(rli.quantity) AS quantity
             FROM public.refund_line_items rli WHERE rli.refund_id=v.refund_id
            GROUP BY rli.order_line_item_id,rli.ticket_type_id ORDER BY rli.order_line_item_id LOOP
    -- issue #3281: a refund sent back over several charges sets its tickets
    -- aside once. Kept inside the loop: FOUND below must still mean "this
    -- refund has a ticket line".
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.ticket_refund_quarantine x
      JOIN public.ticket_refund_attempts a ON a.id=x.attempt_id
      WHERE a.refund_id=v.refund_id AND a.id<>v.id);
    -- issue #3281: the line's own tickets first, then old ones that carry no
    -- line; never a free-with pass (issue_4830_reconcile_free takes those).
    INSERT INTO public.ticket_refund_quarantine(attempt_id,ticket_id,prior_status)
    SELECT v.id,t.id,'valid' FROM public.tickets t WHERE t.order_id=v.order_id
      AND t.ticket_type_id=q.ticket_type_id AND t.status='valid'
      AND (t.order_line_item_id IS NULL OR t.order_line_item_id=q.order_line_item_id)
      AND NOT EXISTS (SELECT 1 FROM public.order_line_items fl
                       WHERE fl.id=t.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM public.ticket_refund_quarantine taken WHERE taken.ticket_id=t.id)
      ORDER BY (t.order_line_item_id IS NULL),t.created_at,t.id LIMIT q.quantity
      -- issue #3281: whoever else is taking or scanning a ticket goes first,
      -- and then this refund takes the next one still valid.
      FOR UPDATE OF t ON CONFLICT DO NOTHING;
  END LOOP;
$new$);

SELECT pg_temp.issue_3281_settle_patch(
  'public.issue_2097_finalize_refund_attempt(uuid,uuid,bigint,text,text,text,text,text)',
  $old$  PERFORM 1 FROM public.orders WHERE id = v.order_id FOR NO KEY UPDATE;
$old$,
  $new$  PERFORM 1 FROM public.orders WHERE id = v.order_id FOR NO KEY UPDATE;
  PERFORM public.issue_3281_lock_trip_order(v.order_id);
$new$);

DROP FUNCTION pg_temp.issue_3281_settle_patch(text, text, text);

COMMIT;
