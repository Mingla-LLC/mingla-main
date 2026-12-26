-- issue #3281 bundle 7f: a cancel stops door payments that were already started.
--
-- The gap. Bundle 5 (20290316003281) refuses a NEW door sale once every date is
-- cancelled, and issue_4271_door_quote_lines refuses a cancelled date. A pay
-- code or a Tap to Pay payment started BEFORE the cancel was not stopped:
--   - a pay code stayed open until its own time ran out, and the guest's page
--     kept asking them to pay;
--   - an unfinished tap stayed chargeable: the sweep reads only taps older than
--     15 minutes that nobody has seen, and `create` with the same request id
--     handed the client secret back without looking at the date.
--
-- What this adds.
--   1. issue_3281_door_sale_closed(event, date): NULL while a door sale may go
--      on; 'event' when the event is not scheduled/live, is deleted, or has
--      dates and every one is cancelled; 'date' when only the named date is
--      cancelled. A date that has ended is NOT closed (a late sale for a night
--      that just finished still sells, as in bundle 5), and an event with no
--      date rows is open.
--   2. Triggers on event_dates and events. In the cancel's own transaction every
--      open code whose date is closed becomes due now (expires_at = now()). It
--      is not closed here: only Stripe can say whether the guest has already
--      paid, so the every-minute code sweep, the guest's page and the Host's
--      countdown close it in their existing Stripe-first order. A guest who
--      retries before that is refused, because
--      issue_4271_door_pay_code_link_session refuses a code past its time.
--      No brand lock is taken: the cancel already holds the event, and the
--      brand comes after it in the finalize order (#4943).
--      A code whose price was read before the cancel but which is saved after it
--      is refused as it is saved (door_event_unavailable or
--      ticket_not_valid_on_chosen_days).
--   3. The tap sweep is woken at once (ops_wake, #4943) when the closed sale has
--      an unfinished tap. A wake that fails is a WARNING and never fails the
--      cancel: the 5-minute schedule still runs the same sweep.
--   4. issue_3281_door_taps_to_stop: the unfinished taps of closed sales, any
--      age up to 24 hours, seen or not. The edge function asks Stripe before it
--      stops one.
--   5. issue_4271_door_pay_code_live_pages, re-emitted from 20280404004271
--      behind an md5 drift guard, also lists pages whose session the #1930 rail
--      has revoked but whose page nobody has confirmed closed at Stripe
--      (attempt neutralization_pending or provider_unknown). A cancel revokes
--      the sessions first, so without this the close would find no page to ask
--      about and say nothing was charged on a guess. A page whose payment is
--      already owed back is not listed, so its code closes and the guest reads
--      about the refund.
--   6. issue_4271_door_pay_code_link_session, re-emitted the same way: a guest
--      whose checkout started before the cancel and links after it is refused as
--      before, but no longer closes a code that still has such a page.
--
-- Not changed: a payment that already went through is recorded (tap) or
-- refunded in full by the existing late-payment rail (code); Till taps; a sale
-- with no date chosen while another date is still open.
--
-- Deploy order: apply this before the door-tap-intent function deploys, which
-- calls 1 and 4. On its own it is safe with today's functions.
-- Gate: __tests__/issue_3281_door_payments_close_on_cancel.implementor.pg17.test.sql.
--
-- ROLLBACK (as postgres):
--   DROP TRIGGER issue_3281_door_close_on_date_cancel ON public.event_dates;
--   DROP TRIGGER issue_3281_door_close_on_event_close ON public.events;
--   DROP TRIGGER issue_3281_door_code_needs_open_sale ON public.door_pay_codes;
--   DROP FUNCTION public.issue_3281_door_close_on_cancel(), public.issue_3281_door_code_needs_open_sale();
--   DELETE FROM public.ops_wake WHERE job_key = 'issue_4271_door_tap_unfinished_sweep';
--   re-apply issue_4271_door_pay_code_live_pages and
--   issue_4271_door_pay_code_link_session from 20280404004271.
--   Keep the two read functions while the door-tap-intent function calls them.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_4271_door_pay_code_live_pages(uuid)','92c99675eb2d48f4da53a1989df7c184'),
    ('public.issue_4271_door_pay_code_link_session(uuid,uuid)','d3197dd6a66609541e806088f519061c')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 door payments close drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ── 1. Is this door sale closed? ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_3281_door_sale_closed(
  p_event_id uuid,
  p_event_date_id uuid
) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM public.events e
       WHERE e.id = p_event_id AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
    ) THEN 'event'
    WHEN EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.event_dates d
        WHERE d.event_id = p_event_id AND d.cancelled_at IS NULL AND d.status <> 'cancelled'
     ) THEN 'event'
    WHEN EXISTS (
      SELECT 1 FROM public.event_dates d
       WHERE d.id = p_event_date_id AND (d.cancelled_at IS NOT NULL OR d.status = 'cancelled')
    ) THEN 'date'
  END;
$function$;

COMMENT ON FUNCTION public.issue_3281_door_sale_closed(uuid, uuid) IS
  'issue #3281: NULL while a door sale may go on; ''event'' or ''date'' says what was cancelled. Ended dates stay open.';

REVOKE ALL ON FUNCTION public.issue_3281_door_sale_closed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_door_sale_closed(uuid, uuid) TO service_role;

-- ── 2. Unfinished taps of closed sales ──────────────────────────────────────
CREATE INDEX IF NOT EXISTS door_tap_intents_created_event_idx
  ON public.door_tap_intents (created_at)
  WHERE status = 'created' AND event_id IS NOT NULL;

-- In random order: a tap Stripe won't stop stays on this list, so in a fixed order
-- enough of them would fill every run and hide the rest.
CREATE OR REPLACE FUNCTION public.issue_3281_door_taps_to_stop(p_limit integer)
RETURNS TABLE (
  id uuid,
  brand_id uuid,
  event_id uuid,
  stripe_payment_intent_id text,
  stripe_account_id text,
  created_by uuid,
  event_title text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT i.id, i.brand_id, i.event_id, i.stripe_payment_intent_id, i.stripe_account_id,
         i.created_by, e.title
    FROM public.door_tap_intents i
    JOIN public.events e ON e.id = i.event_id
   WHERE i.status = 'created'
     AND i.order_id IS NULL
     AND i.stripe_payment_intent_id IS NOT NULL
     AND i.created_at > now() - interval '24 hours'
     AND public.issue_3281_door_sale_closed(i.event_id, i.event_date_id) IS NOT NULL
   ORDER BY random()
   LIMIT greatest(1, least(coalesce(p_limit, 100), 200));
$function$;

COMMENT ON FUNCTION public.issue_3281_door_taps_to_stop(integer) IS
  'issue #3281: Tap to Pay payments not finished when their date or event was cancelled, in random order. Ask Stripe before stopping one.';

REVOKE ALL ON FUNCTION public.issue_3281_door_taps_to_stop(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_door_taps_to_stop(integer) TO service_role;

-- ── 3. Wake for the tap sweep ───────────────────────────────────────────────
-- Same function, body and timeout as the cron command of the job of this name.
INSERT INTO public.ops_wake (job_key, mode, runs_per_hour, min_gap, target, body, timeout_ms) VALUES
  ('issue_4271_door_tap_unfinished_sweep', 'kick', 12, interval '30 seconds', '/functions/v1/door-tap-intent',
   '{"action":"sweep_unfinished"}'::jsonb, 55000)
ON CONFLICT (job_key) DO UPDATE
  SET mode = EXCLUDED.mode, runs_per_hour = EXCLUDED.runs_per_hour, min_gap = EXCLUDED.min_gap,
      target = EXCLUDED.target, body = EXCLUDED.body, timeout_ms = EXCLUDED.timeout_ms;

-- ── 4. The cancel ───────────────────────────────────────────────────────────
-- TG_ARGV[0] = 'date' (NEW is an event_dates row) or 'event' (an events row).
CREATE OR REPLACE FUNCTION public.issue_3281_door_close_on_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_event uuid;
  v_taps boolean;
BEGIN
  IF TG_ARGV[0] = 'date' THEN
    v_event := NEW.event_id;
    -- Cancels of one event's dates take turns here. A direct UPDATE does not lock
    -- the event, so two of them could each see the other's date still open and
    -- leave a code with no date alive. The one that waited reads the other's result.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_event::text, 3281));
  ELSE
    v_event := NEW.id;
  END IF;

  UPDATE public.door_pay_codes c
     SET expires_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE c.event_id = v_event
     AND c.status IN ('open', 'opened')
     AND c.expires_at > pg_catalog.now()
     AND public.issue_3281_door_sale_closed(c.event_id, c.event_date_id) IS NOT NULL;

  IF pg_catalog.current_setting('issue_4943.wake_issue_4271_door_tap_unfinished_sweep', true) = '1' THEN
    RETURN NULL;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.door_tap_intents i
     WHERE i.event_id = v_event
       AND i.status = 'created'
       AND i.order_id IS NULL
       AND i.stripe_payment_intent_id IS NOT NULL
       AND i.created_at > pg_catalog.now() - interval '24 hours'
       AND public.issue_3281_door_sale_closed(i.event_id, i.event_date_id) IS NOT NULL
  ) INTO v_taps;
  IF NOT v_taps THEN
    RETURN NULL;
  END IF;
  -- One wake per transaction. A literal setting name (#3801 T7-02).
  PERFORM pg_catalog.set_config('issue_4943.wake_issue_4271_door_tap_unfinished_sweep', '1', true);
  BEGIN
    PERFORM public.ops_wake_request('issue_4271_door_tap_unfinished_sweep');
  EXCEPTION WHEN OTHERS THEN
    -- Never fail the cancel: the 5-minute schedule runs the same sweep.
    RAISE WARNING 'ops_wake: issue_4271_door_tap_unfinished_sweep wake from %.% failed (%): %',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_door_close_on_cancel() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS issue_3281_door_close_on_date_cancel ON public.event_dates;
CREATE TRIGGER issue_3281_door_close_on_date_cancel
  AFTER UPDATE ON public.event_dates
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM 'cancelled' AND OLD.cancelled_at IS NULL
        AND (NEW.status = 'cancelled' OR NEW.cancelled_at IS NOT NULL))
  EXECUTE FUNCTION public.issue_3281_door_close_on_cancel('date');

DROP TRIGGER IF EXISTS issue_3281_door_close_on_event_close ON public.events;
CREATE TRIGGER issue_3281_door_close_on_event_close
  AFTER UPDATE OF status, deleted_at ON public.events
  FOR EACH ROW
  WHEN (OLD.status IN ('scheduled', 'live') AND OLD.deleted_at IS NULL
        AND (NEW.status NOT IN ('scheduled', 'live') OR NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION public.issue_3281_door_close_on_cancel('event');

-- A code whose price was read before the cancel waits here for a cancel in
-- progress, then reads its result. The row lock is needed: the code's foreign
-- key alone does not wait for a plain UPDATE of the event (Admin's delete), and
-- that UPDATE would not wait for the code. BEFORE, so the event is locked ahead
-- of the brand the foreign keys touch (the finalize order).
CREATE OR REPLACE FUNCTION public.issue_3281_door_code_needs_open_sale()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE v_closed text;
BEGIN
  PERFORM 1 FROM public.events e WHERE e.id = NEW.event_id FOR SHARE;
  -- The dates too: a direct UPDATE of a date does not lock its event. Event
  -- first, then dates, as the cancel does.
  PERFORM 1 FROM public.event_dates d WHERE d.event_id = NEW.event_id ORDER BY d.id FOR SHARE;
  v_closed := public.issue_3281_door_sale_closed(NEW.event_id, NEW.event_date_id);
  IF v_closed = 'date' THEN
    RAISE EXCEPTION 'ticket_not_valid_on_chosen_days' USING ERRCODE = '22023';
  ELSIF v_closed IS NOT NULL THEN
    RAISE EXCEPTION 'door_event_unavailable' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_door_code_needs_open_sale() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS issue_3281_door_code_needs_open_sale ON public.door_pay_codes;
CREATE TRIGGER issue_3281_door_code_needs_open_sale
  BEFORE INSERT ON public.door_pay_codes
  FOR EACH ROW
  WHEN (NEW.status IN ('open', 'opened'))
  EXECUTE FUNCTION public.issue_3281_door_code_needs_open_sale();

-- ── 5. Pages to ask Stripe about ────────────────────────────────────────────
-- Invariant I-3281-DOOR-CLOSE-ON-CANCEL (declared in the gate named above).
CREATE OR REPLACE FUNCTION public.issue_4271_door_pay_code_live_pages(
  p_code_id uuid
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'status', coalesce((SELECT c.status FROM public.door_pay_codes c WHERE c.id = p_code_id), 'not_found'),
    'pages', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'checkoutSessionId', a.provider_checkout_id,
               'stripeAccountId', s.stripe_account_id,
               'idempotencyKey', a.provider_idempotency_key || ':expire')
             ORDER BY s.id)
        FROM public.ticket_checkout_sessions s
        JOIN public.ticket_checkout_provider_attempts a ON a.id = s.provider_attempt_id
       WHERE s.door_pay_code_id = p_code_id
         AND s.order_id IS NULL
         AND ((s.revoked_at IS NULL
               AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))
           -- issue #3281: revoked, but nobody has confirmed the page closed.
           -- Once a payment is owed back (reversal_state moves on) it is settled here.
           OR (s.revoked_at IS NOT NULL
               AND s.reversal_state = 'neutralization_pending'
               AND a.state IN ('neutralization_pending','provider_unknown')))
         AND a.provider = 'stripe'
         AND a.flow = 'stripe_checkout'
         AND a.provider_checkout_id IS NOT NULL
         AND s.stripe_account_id IS NOT NULL
    ), '[]'::jsonb)
  );
$function$;

REVOKE ALL ON FUNCTION public.issue_4271_door_pay_code_live_pages(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4271_door_pay_code_live_pages(uuid)
  TO service_role;

-- ── 6. A guest who retries a code past its time ─────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4271_door_pay_code_link_session(
  p_code_id uuid,
  p_checkout_session_id uuid
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_code public.door_pay_codes%ROWTYPE;
BEGIN
  -- Event, brand, sessions, then the code (the finalize order).
  PERFORM public.issue_4271_door_lock_event_brand(p_code_id);
  PERFORM 1 FROM public.ticket_checkout_sessions
    WHERE id = p_checkout_session_id OR door_pay_code_id = p_code_id
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_code FROM public.door_pay_codes WHERE id = p_code_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'door_code_unavailable:not_found' USING ERRCODE = 'PT409';
  END IF;
  IF v_code.status IN ('open', 'opened') AND v_code.expires_at <= now() THEN
    -- issue #3281: with a page nobody has confirmed closed, only refuse. The code
    -- stays due, and the sweep or the guest's page closes it, Stripe first.
    IF public.issue_4271_door_pay_code_live_pages(p_code_id) -> 'pages' = '[]'::jsonb THEN
      PERFORM public.issue_4271_door_pay_code_revoke(p_code_id, 'expired');
    END IF;
    RETURN 'expired';
  END IF;
  IF v_code.status NOT IN ('open', 'opened') THEN
    RETURN v_code.status;
  END IF;
  -- A session belongs to one code for life: moving it would leave a live
  -- provider page paying a code the old code's host still shows.
  IF EXISTS (
    SELECT 1 FROM public.ticket_checkout_sessions
     WHERE id = p_checkout_session_id
       AND door_pay_code_id IS NOT NULL
       AND door_pay_code_id <> p_code_id
  ) THEN
    RAISE EXCEPTION 'door_code_unavailable:session' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.ticket_checkout_sessions
     SET door_pay_code_id = p_code_id, updated_at = now()
   WHERE id = p_checkout_session_id
     AND order_id IS NULL
     AND event_id = v_code.event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'door_code_unavailable:session' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.door_pay_codes
     SET checkout_session_id = p_checkout_session_id,
         status = 'opened',
         opened_at = coalesce(opened_at, now()),
         updated_at = now()
   WHERE id = p_code_id;
  RETURN 'linked';
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4271_door_pay_code_link_session(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4271_door_pay_code_link_session(uuid, uuid)
  TO service_role;

COMMIT;
