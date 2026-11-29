-- Initiative #4490 (follow-up to #4654, which shipped toward #3645): a
-- refused bill-to-phone close on a waiter tab reopens only the tab it still
-- owns.
--
-- 20281209003645 (applied) added issue_3645_reopen_unsent_tab_bill(session).
-- venue-order-staff calls it after any refusal of a bill_to_phone close, and
-- it reopened the WHOLE tab, cancelling every unsent settlement order on it,
-- including the bill of a newer close that began meanwhile. Close A is slow;
-- the tab is reopened and a round added; close C mints a fresh bill; A is then
-- refused and its reopen cancels C's unsent bill, so C fails too (review on
-- #4654). Nothing is charged twice and no tab is left stuck, but a valid close
-- fails and staff must close the tab again.
--
-- 1. issue_3645_reopen_unsent_tab_bill(session, order, attempt, subtotal,
--    tip) is scoped to the close attempt that was refused. Every bill_to_phone
--    close attempt has its own id (`attempt`), which the edge stamps on the
--    settlement order it inserts (metadata.close_attempt_id). The tab reopens
--    only while that attempt still owns it:
--      - `order` (the settlement order the attempt inserted or found by its
--        key; NULL when it was refused before it had one) is still the tab's
--        live settlement order (the one holding
--        'venue_tab_settlement:<session>'), or, for NULL, the tab has none;
--      - the live order was inserted by this attempt (its close_attempt_id is
--        `attempt`), or nobody has touched it for 10 minutes (an attempt that
--        died before it could reopen; edge functions end well before that).
--        A close that only REPLAYED another attempt's order by its key, such
--        as a double tap, a second pad, or a stale close whose insert found a
--        newer close's order, never owns it, even with the same totals;
--      - the tab's pending rounds still sum to `subtotal` and `tip` (the
--        totals biz_venue_tab_close gave the attempt), so a tab that changed
--        under the attempt is not reopened by it either.
--    Anything else answers {reopened:false, reason:superseded}. Accepted
--    limits (no money moves in either; staff close again): a stale close B
--    whose own insert lands late, after another attempt was refused and a
--    newer close C re-closed with the SAME totals and then replayed B's order,
--    owns that order, so B's refusal still cancels C's unsent bill (telling
--    them apart needs a per-close counter set inside biz_venue_tab_close);
--    and a retry that replays the order of an attempt that died, then is
--    refused itself, leaves the tab settling until the order is 10 minutes
--    old (a cash close, or a retry that gets the bill out, works at once). Only the
--    attempt's own settlement order is cancelled and retired. Every other rule
--    of 20281209003645 is unchanged: a bill on the Mingla rail or one that
--    took money keeps the tab settling (bill_out), the session is locked
--    first, and moving to open fires issue_4490_till_adopt_tab.
-- 2. issue_3645_reopen_unsent_tab_bill(session), the one-argument function
--    the #4654 edge calls, stays as a shim: it locks the session and reopens
--    for the tab's live settlement order as it stands (its order, its attempt
--    id, the current rounds). That is the #4654 behaviour with only the live
--    order retired, so an edge rolled back to #4654, or one still deploying
--    when this is applied, keeps reopening refused tabs. Drop it in a later
--    migration once the new edge has a live check.
-- 3. issue_3645_repair_unsent_tab_bill_one (owner only; the one-time repair
--    ran when 20281209003645 was applied) is unchanged and now reopens
--    through the shim.
--
-- Deploy order: the edge deploys on merge and this migration is applied after
-- that deploy is READY. Until then the new edge falls back to the
-- one-argument call (the #4654 behaviour, except that refusals meaning the
-- tab moved on skip it); after it, the scoped call is used.
--
-- Service_role only, as before; the caller checks the staff member's rank.

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_3645_reopen_unsent_tab_bill(
  p_session_id uuid,
  p_order_id uuid,
  p_attempt_id text,
  p_subtotal_cents bigint,
  p_tip_cents bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_live uuid;
  v_live_attempt text;
  v_live_touched timestamptz;
  v_rounds_subtotal bigint;
  v_rounds_tip bigint;
  v_retired integer := 0;
BEGIN
  -- Every close attempt knows the totals biz_venue_tab_close gave it.
  IF p_subtotal_cents IS NULL OR p_tip_cents IS NULL THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'invalid_attempt');
  END IF;
  -- Session first, then its orders: the order biz_venue_tab_close and
  -- issue_3645_tab_send_bill lock in.
  SELECT * INTO v_session FROM public.venue_order_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_found');
  END IF;
  -- A tab that is already open again can hold a stray settlement order: close
  -- B passed biz_venue_tab_close, close A was refused and reopened the tab,
  -- then B inserted its venue_collected settlement order. No bill can go out
  -- on an open tab (issue_3645_tab_send_bill refuses it). When B is itself
  -- refused before its send (its own buyer details, the provider minimum, ...)
  -- its own stray row is retired here and the key freed. Only its own: a row
  -- another attempt inserted is left, and is harmless: a later phone close
  -- replays it and send_bill re-prices it from the rounds of that moment, a
  -- cash close cancels it, and the tab summaries and the Till never count a
  -- settlement order.
  IF v_session.tab_state = 'open' THEN
    UPDATE public.venue_orders o
    SET payment_status = 'cancelled',
        cancelled_at = coalesce(o.cancelled_at, now()),
        fulfillment_status = 'cancelled',
        idempotency_key = CASE
          WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
          ELSE o.idempotency_key || ':retired:' || o.id::text END
    WHERE o.id = p_order_id
      AND o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND o.money_path = 'venue_collected'
      AND (o.metadata->>'close_attempt_id' IS NOT DISTINCT FROM p_attempt_id
           OR o.updated_at < now() - interval '10 minutes')
      AND (o.payment_status = 'pending'
           OR (o.payment_status = 'cancelled'
               AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text));
    GET DIAGNOSTICS v_retired = ROW_COUNT;
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_settling', 'retired', v_retired);
  END IF;
  IF v_session.tab_state IS DISTINCT FROM 'settling'
     OR v_session.settlement_method IS DISTINCT FROM 'bill_to_phone' THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_settling');
  END IF;

  -- A bill that reached the Mingla rail (whatever its status: a failed
  -- provider intent can still be paid by the guest, and the finalize RPC then
  -- marks the row paid) or that took money keeps the tab settling. Read before
  -- any order lock, so a bill the provider is finalizing (it holds the order,
  -- then asks for the session) is answered here instead of deadlocking.
  IF EXISTS (
    SELECT 1 FROM public.venue_orders o
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND (o.money_path = 'mingla'
           OR o.payment_status IN ('paid', 'refunded', 'partial_refund'))) THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'bill_out');
  END IF;

  -- Only the attempt that owns the tab's live settlement order may reopen it.
  -- A stale close (it started before another close reopened the tab, then was
  -- refused after a newer close began) holds a retired order or none, and a
  -- newer close holds the live one: the stale refusal answers superseded and
  -- the newer close carries on. NULL = the attempt was refused before it had a
  -- settlement order, so it owns the tab only while the tab has none. (A tab
  -- left settling with a live order by an attempt that died without a reopen
  -- is not reopened by a later attempt refused before its insert, such as a
  -- missing name: the next close that gets past its insert replays that order
  -- and owns it, and a cash close always works.) The live key is unique per
  -- brand and venue (venue_orders_idempotency_uniq) and names the session, so
  -- this is at most one row.
  SELECT o.id, o.metadata->>'close_attempt_id', o.updated_at
    INTO v_live, v_live_attempt, v_live_touched
    FROM public.venue_orders o
  WHERE o.session_id = p_session_id
    AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text;
  IF v_live IS DISTINCT FROM p_order_id THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'superseded');
  END IF;

  -- Holding the live order does not prove ownership: a close that REPLAYED it
  -- by its key (a double tap, a second pad, or a stale close whose insert
  -- landed late) holds it too, possibly with the same totals. Only the attempt
  -- that inserted it owns it, or anyone once nobody has touched it for 10
  -- minutes (its attempt died before it could reopen; trg_venue_orders_updated_at
  -- moves updated_at on every write).
  IF v_live IS NOT NULL
     AND v_live_attempt IS DISTINCT FROM p_attempt_id
     AND v_live_touched >= now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'superseded');
  END IF;

  -- And the tab must still be the one this attempt closed: its pending rounds
  -- must sum to the attempt's totals, exactly as biz_venue_tab_close and
  -- issue_3645_tab_send_bill sum them. Subtotal and tip are compared; the
  -- service charge is not, as in send_bill (the tab bill is priced without
  -- it). A round written just after the close (the round path checks the tab
  -- state without the session lock) also answers superseded here; the next
  -- close re-sums and works. Read under the session lock.
  SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0)
    INTO v_rounds_subtotal, v_rounds_tip
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.money_path = 'venue_collected'
     AND o.payment_status = 'pending'
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
  IF v_rounds_subtotal <> p_subtotal_cents OR v_rounds_tip <> p_tip_cents THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'superseded');
  END IF;

  -- Lock the attempt's settlement order if it never left the venue_collected
  -- shape (still pending, or already cancelled but holding the live key).
  -- Nothing can move it onto the Mingla rail now (issue_3645_tab_send_bill
  -- needs the session lock held here); the check below repeats the read after
  -- the lock, for a writer that does not take the session lock.
  PERFORM 1 FROM public.venue_orders o
  WHERE o.id = p_order_id
    AND o.session_id = p_session_id
    AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
    AND o.money_path = 'venue_collected'
    AND (o.payment_status = 'pending'
         OR (o.payment_status = 'cancelled'
             AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text))
  ORDER BY o.id
  FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.venue_orders o
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND (o.money_path = 'mingla'
           OR o.payment_status IN ('paid', 'refunded', 'partial_refund'))) THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'bill_out');
  END IF;

  -- Retire it: cancelled (as the venue_collected close cancels a stranded
  -- one), and the live key freed for the next close. Only the attempt's own
  -- order: the edge inserts settlement orders without the session lock, so a
  -- newer close's insert that lands after the read above is left for that
  -- close (its send then finds the tab open and is refused; a later close
  -- reuses the row).
  UPDATE public.venue_orders o
  SET payment_status = 'cancelled',
      cancelled_at = coalesce(o.cancelled_at, now()),
      fulfillment_status = 'cancelled',
      idempotency_key = CASE
        WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
        ELSE o.idempotency_key || ':retired:' || o.id::text END
  WHERE o.id = p_order_id
    AND o.session_id = p_session_id
    AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
    AND o.money_path = 'venue_collected'
    AND (o.payment_status = 'pending'
         OR (o.payment_status = 'cancelled'
             AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text));
  GET DIAGNOSTICS v_retired = ROW_COUNT;

  -- 'settling' set only these two columns (closed_at and closed_by_user_id stay
  -- NULL until a close: venue_order_sessions_close_shape).
  UPDATE public.venue_order_sessions
  SET tab_state = 'open', settlement_method = NULL
  WHERE id = p_session_id;

  RETURN jsonb_build_object('reopened', true, 'retired', v_retired);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, uuid, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, uuid, text, bigint, bigint) TO service_role;

COMMENT ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, uuid, text, bigint, bigint) IS
  'Initiative #4490: a settling bill_to_phone tab whose bill never went out goes '
  'back to open, for the close attempt that still owns it: p_order_id is the '
  'settlement order that attempt created or found (NULL if it had none) and must '
  'still be the tab''s live settlement order (NULL: the tab has none), inserted by '
  'this attempt (metadata.close_attempt_id = p_attempt_id) or untouched for 10 '
  'minutes, and the tab''s pending rounds must still sum to p_subtotal_cents and '
  'p_tip_cents; else superseded. Returns {reopened:false, reason:invalid_attempt|not_found|not_settling|bill_out|superseded} '
  'or {reopened:true, retired:<n>}; on a tab that is already open it retires '
  'p_order_id when that is this attempt''s stray pending venue_collected settlement '
  'order of the tab and returns {reopened:false, reason:not_settling, retired:<n>}. bill_out: '
  'a tab settlement order is on the Mingla rail (any status), or is paid, refunded '
  'or partial_refund. Only p_order_id is cancelled and its idempotency key gets '
  ''':retired:<order id>''. service_role only; the caller checks rank.';

-- ---------------------------------------------------------------------------
-- The #4654 one-argument reopen stays callable, as a shim over the scoped one.
-- The #4654 edge and issue_3645_repair_unsent_tab_bill_one call it. It
-- reopens for the tab's live settlement order as it stands: that order, the
-- attempt that inserted it, and the rounds as they sum now (so the ownership
-- and totals checks pass by construction). That keeps the #4654 behaviour for
-- an edge rolled back to #4654, or one still deploying when this is applied,
-- except that only the live order is retired. Drop it in a later migration
-- once the new edge has a live check.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3645_reopen_unsent_tab_bill(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_live uuid;
  v_attempt text;
  v_subtotal bigint;
  v_tip bigint;
BEGIN
  -- Session first, as every tab writer locks; the scoped function takes the
  -- same lock again (a no-op in this transaction).
  PERFORM 1 FROM public.venue_order_sessions WHERE id = p_session_id FOR UPDATE;
  SELECT o.id, o.metadata->>'close_attempt_id' INTO v_live, v_attempt
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text;
  SELECT coalesce(sum(o.subtotal_cents), 0), coalesce(sum(o.tip_cents), 0)
    INTO v_subtotal, v_tip
    FROM public.venue_orders o
   WHERE o.session_id = p_session_id
     AND o.money_path = 'venue_collected'
     AND o.payment_status = 'pending'
     AND coalesce(o.metadata->>'tab_settlement', '') <> 'true';
  RETURN public.issue_3645_reopen_unsent_tab_bill(p_session_id, v_live, v_attempt, v_subtotal, v_tip);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) TO service_role;

COMMENT ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) IS
  'Initiative #4490 shim for the #4654 edge and the #3645 repair: reopens a settling '
  'bill_to_phone tab with no bill out for its live settlement order as it stands, '
  'through issue_3645_reopen_unsent_tab_bill(uuid, uuid, text, bigint, bigint). '
  'service_role only. To be dropped once the attempt-scoped edge has a live check.';

-- The signature set changed: PostgREST must see the new function.
NOTIFY pgrst, 'reload schema';

COMMIT;
