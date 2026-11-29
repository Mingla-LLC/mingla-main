-- Initiative #4490 (follow-up to #4659): the latest bill-to-phone close owns
-- a waiter tab, and only it may reopen the tab after a refusal.
--
-- #4659 (20281210004490) scoped the reopen to the close attempt that inserted
-- the tab's live settlement order, its totals and a 10-minute abandoned rule.
-- Review on #4659 found three interleavings that rule cannot tell apart (no
-- money moves in any; a valid close fails and staff close again):
--   1. a stale close whose own insert lands late, after another attempt was
--      refused and reopened the tab and a newer close re-closed it with the
--      SAME totals and then replayed the stale close's order;
--   2. a stale close refused BEFORE any order exists, while a newer close has
--      closed but not inserted yet (both "have no order");
--   3. two retries of an order abandoned for 10 minutes: one is refused and
--      cancels the order the other is about to send.
-- What they share: nothing records WHICH close is the current one. So now the
-- tab counts its closes.
--
-- 1. venue_order_sessions.close_generation (bigint, default 0).
-- 2. biz_venue_tab_close (bill_to_phone arm) bumps it under the session lock
--    it already takes and returns it as closeGeneration. The live body is
--    patched in place (checked, as 20281203554490 patched it), so nothing else
--    in the function changes, the Till's tab_on_till guard included; the
--    venue_collected arm does not touch the generation.
-- 3. issue_3645_reopen_unsent_tab_bill(session, close_generation) replaces
--    the five-argument function of 20281210004490 (dropped). Under the session
--    lock it answers {reopened:false, reason:superseded} unless the tab is
--    still at the generation the refused close was given: a later close (a
--    retry, a double tap, a second pad) always wins, and an earlier close's
--    refusal never touches the tab. For the latest close it does what #4654
--    did: a bill on the Mingla rail or one that took money keeps the tab
--    settling (bill_out); otherwise its unsent venue_collected settlement
--    orders are cancelled, their key retired, and the tab goes back to open
--    (issue_4490_till_adopt_tab fires as before). On a tab that is already
--    open at that generation it retires the stray settlement order the close
--    inserted after the tab reopened.
-- 4. issue_3645_reopen_unsent_tab_bill(session), the shim the #4654 and #4659
--    edges fall back to and issue_3645_repair_unsent_tab_bill_one calls,
--    reopens at the tab's current generation (the #4654 behaviour).
--
-- Deploy order: the edge deploys on merge; this is applied after that deploy
-- is READY, in one sitting with 20281210004490 and right after it, never
-- before it (20281210004490 applied later would recreate its five-argument
-- reopen and replace the shim with its own). Before applying, check that both
-- texts this migration patches appear once in the live biz_venue_tab_close
-- (the release record has the read-only query); a drift stops the migration
-- here rather than patching the wrong body. Until then the close returns no
-- closeGeneration, the two-argument function is missing (PGRST202) and the
-- edge falls back to the shim, except after a refusal that means the tab
-- moved on. A #4659 edge rolled back onto this migration gets PGRST202 for
-- its five-argument call and falls back to the shim as well.

BEGIN;
-- The column add (a constant default: metadata only) takes a brief exclusive
-- lock on the sessions table, and while it waits every pad read and write on
-- the table queues behind it. Give up fast instead; the whole migration rolls
-- back and is simply applied again.
SET LOCAL lock_timeout = '2s';

ALTER TABLE public.venue_order_sessions
  ADD COLUMN IF NOT EXISTS close_generation bigint NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.venue_order_sessions.close_generation IS
  'Initiative #4490: how many bill_to_phone closes this tab has had; bumped by '
  'biz_venue_tab_close under the session lock. Only the latest close may reopen '
  'the tab after its bill is refused (issue_3645_reopen_unsent_tab_bill).';

-- ---------------------------------------------------------------------------
-- biz_venue_tab_close: patched in place, as 20281203554490 (#4490 O1 fix 1)
-- patched it, so every earlier change to the live body (the Till's
-- tab_on_till guard among them) is kept. Each old text must appear exactly
-- once, or the migration stops.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.issue_4490_gen_patch(p_sig regprocedure, p_old text, p_new text)
RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  v_def text := pg_get_functiondef(p_sig);
  v_count integer;
BEGIN
  v_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_4490 close generation patch precondition failed for %: old text found % times (expected 1)',
      p_sig, v_count;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END;
$patch$;

SELECT pg_temp.issue_4490_gen_patch(
  'public.biz_venue_tab_close(uuid,text)'::regprocedure,
  $old$  v_non_collected int;
BEGIN$old$,
  $new$  v_non_collected int;
  v_generation bigint;
BEGIN$new$
);

SELECT pg_temp.issue_4490_gen_patch(
  'public.biz_venue_tab_close(uuid,text)'::regprocedure,
  $old$  UPDATE public.venue_order_sessions
     SET tab_state = 'settling', settlement_method = 'bill_to_phone'
   WHERE id = p_session_id;

  RETURN jsonb_build_object(
    'sessionId', p_session_id, 'tabState', 'settling',
    'settlementMethod', 'bill_to_phone',$old$,
  $new$  -- #4490 — every bill_to_phone close is a new generation of the tab, counted
  -- under the session lock taken above. The caller hands it back to the
  -- reopen: only the latest close may reopen the tab after a refusal.
  UPDATE public.venue_order_sessions
     SET tab_state = 'settling', settlement_method = 'bill_to_phone',
         close_generation = close_generation + 1
   WHERE id = p_session_id
  RETURNING close_generation INTO v_generation;

  RETURN jsonb_build_object(
    'sessionId', p_session_id, 'tabState', 'settling',
    'settlementMethod', 'bill_to_phone',
    'closeGeneration', v_generation,$new$
);

-- CREATE OR REPLACE keeps the ACL; restated as 20270318001792 does.
REVOKE ALL ON FUNCTION public.biz_venue_tab_close(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.biz_venue_tab_close(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.biz_venue_tab_close(uuid, text)
  TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.issue_3645_reopen_unsent_tab_bill(uuid, uuid, text, bigint, bigint);

-- ---------------------------------------------------------------------------
-- The reopen, for the latest close only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3645_reopen_unsent_tab_bill(
  p_session_id uuid,
  p_close_generation bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_session public.venue_order_sessions%ROWTYPE;
  v_retired integer := 0;
BEGIN
  -- Every bill_to_phone close was given its generation by biz_venue_tab_close.
  IF p_close_generation IS NULL THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'invalid_attempt');
  END IF;

  -- Session first, then its orders: the order biz_venue_tab_close and
  -- issue_3645_tab_send_bill lock in. biz_venue_tab_close bumps the
  -- generation under this same lock, so the comparison below cannot race a
  -- close: a close that began after this one either already bumped it
  -- (superseded) or waits for this reopen to finish.
  SELECT * INTO v_session FROM public.venue_order_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_found');
  END IF;

  -- Only the latest close owns the tab. An earlier close (it was retried, a
  -- second tap or another pad closed again, or the tab was reopened and
  -- closed again since) never reopens it, whatever its order or totals.
  IF v_session.close_generation IS DISTINCT FROM p_close_generation THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'superseded');
  END IF;

  -- Open again at this generation: the shim (an older edge, or the #3645
  -- repair) reopened it for this close, then this close's own insert landed.
  -- No bill can go out on an open tab (issue_3645_tab_send_bill refuses it),
  -- so that stray order is retired and its key freed. Any stray left by an
  -- earlier close is harmless: the next phone close replays it and send_bill
  -- re-prices it from the rounds of that moment, a cash close cancels it, and
  -- the tab summaries and the Till never count a settlement order.
  IF v_session.tab_state = 'open' THEN
    UPDATE public.venue_orders o
    SET payment_status = 'cancelled',
        cancelled_at = coalesce(o.cancelled_at, now()),
        fulfillment_status = 'cancelled',
        idempotency_key = CASE
          WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
          ELSE o.idempotency_key || ':retired:' || o.id::text END
    WHERE o.session_id = p_session_id
      AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
      AND o.money_path = 'venue_collected'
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

  -- Lock the settlement orders that never left the venue_collected shape (still
  -- pending, or already cancelled but holding the live key). Nothing can move
  -- one onto the Mingla rail now (issue_3645_tab_send_bill needs the session
  -- lock held here); the check below repeats the read after the locks, for a
  -- writer that does not take the session lock.
  PERFORM 1 FROM public.venue_orders o
  WHERE o.session_id = p_session_id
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

  -- The latest close owns every unsent settlement order of the tab: whichever
  -- close inserted it, no other close may still send it (an earlier close's
  -- send needs the session lock held here, then finds the tab open).
  UPDATE public.venue_orders o
  SET payment_status = 'cancelled',
      cancelled_at = coalesce(o.cancelled_at, now()),
      fulfillment_status = 'cancelled',
      idempotency_key = CASE
        WHEN o.idempotency_key LIKE '%:retired:%' THEN o.idempotency_key
        ELSE o.idempotency_key || ':retired:' || o.id::text END
  WHERE o.session_id = p_session_id
    AND coalesce(o.metadata->>'tab_settlement', '') = 'true'
    AND o.money_path = 'venue_collected'
    AND (o.payment_status = 'pending'
         OR (o.payment_status = 'cancelled'
             AND o.idempotency_key = 'venue_tab_settlement:' || p_session_id::text));
  GET DIAGNOSTICS v_retired = ROW_COUNT;

  -- 'settling' set only these columns (closed_at and closed_by_user_id stay
  -- NULL until a close: venue_order_sessions_close_shape). The generation is
  -- left as it is: the next close bumps it.
  UPDATE public.venue_order_sessions
  SET tab_state = 'open', settlement_method = NULL
  WHERE id = p_session_id;

  RETURN jsonb_build_object('reopened', true, 'retired', v_retired);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, bigint) TO service_role;

COMMENT ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid, bigint) IS
  'Initiative #4490: a settling bill_to_phone tab whose bill never went out goes '
  'back to open, for the latest close only: p_close_generation is the '
  'closeGeneration biz_venue_tab_close gave that close, and must still be the '
  'tab''s close_generation, else superseded. Returns {reopened:false, '
  'reason:invalid_attempt|not_found|superseded|not_settling|bill_out} or '
  '{reopened:true, retired:<n>}; on a tab already open at that generation it '
  'retires a stray pending venue_collected settlement order and returns '
  '{reopened:false, reason:not_settling, retired:<n>}. bill_out: a tab settlement '
  'order is on the Mingla rail (any status), or is paid, refunded or '
  'partial_refund. Unsent venue_collected settlement orders are cancelled and '
  'their key gets '':retired:<order id>''. service_role only; the caller checks rank.';

-- ---------------------------------------------------------------------------
-- The one-argument shim: the #4654 and #4659 edges fall back to it, and
-- issue_3645_repair_unsent_tab_bill_one (20281209003645) calls it by name. It
-- reopens at the tab's current generation: the #4654 behaviour. Dropping it
-- later needs that repair function changed or dropped in the same migration
-- (plpgsql resolves the call only when it runs).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3645_reopen_unsent_tab_bill(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_generation bigint;
BEGIN
  -- Read under the session lock, so the reopen acts at the generation that is
  -- current while it runs (without it, a racing close would only turn the
  -- answer into superseded, which is also safe).
  SELECT close_generation INTO v_generation
    FROM public.venue_order_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reopened', false, 'reason', 'not_found');
  END IF;
  RETURN public.issue_3645_reopen_unsent_tab_bill(p_session_id, v_generation);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) TO service_role;

COMMENT ON FUNCTION public.issue_3645_reopen_unsent_tab_bill(uuid) IS
  'Initiative #4490 shim for the #4654 and #4659 edges and the #3645 repair: '
  'reopens a settling bill_to_phone tab with no bill out at the tab''s current '
  'close_generation, through issue_3645_reopen_unsent_tab_bill(uuid, bigint). '
  'service_role only. Dropping it needs issue_3645_repair_unsent_tab_bill_one '
  'changed in the same migration.';

-- The signature set changed: PostgREST must see it.
NOTIFY pgrst, 'reload schema';

COMMIT;
