-- issue #3281 bundle 5 (#4874 review item 5): no door sale on an event whose
-- every date is cancelled.
--
-- The gap. business_cancel_event_date cancels event_dates rows
-- (status 'cancelled', cancelled_at set) and leaves events.status
-- 'scheduled', even when it cancels the last open date. The door paths
-- refuse only by events.status and, when the Host sends p_event_date_id, by a
-- cancelled or ended date. Ordinary tiers send p_event_date_id NULL, so a
-- cash, card reader, manual, pay code or Tap to Pay sale was accepted on an
-- event with no date left to attend.
--
-- The gate. issue_4830_door_price is the one choke point every door sale
-- prices through, and it is called by nothing else:
--   - biz_door_sale_quote (the Host's cash / card reader / manual total);
--   - issue_4271_door_quote_lines (pay code and the Tap to Pay intent);
--   - biz_door_sale_record (cash, card reader, manual, and Ari's door-sale
--     create tool).
-- Its first statement now refuses with door_event_unavailable (22023, the
-- code the callers' status gate already raises) when the event has at least
-- one event_dates row and none with cancelled_at IS NULL.
--   - Events with no date rows (legacy) are unchanged.
--   - An open date that has already ended still sells (a late sale for a
--     night that just finished), as before; only the all-cancelled case is
--     new.
--   - A sale that names a cancelled p_event_date_id keeps its existing
--     refusal: door_event_date_invalid from biz_door_sale_record and
--     issue_4271_door_quote_lines (their date check runs first).
--   - An idempotent replay of a recorded cash sale returns before pricing,
--     so it still answers.
--   - biz_door_tap_record is deliberately NOT gated (it does not call this
--     function): it records a card payment already captured from an intent
--     that passed the gate, and refusing there would take money and give no
--     ticket.
--
-- Re-emitted verbatim from its s2c body
-- (20290110034830_issue_4830_s2c_door_pricing_tap_hold.sql) behind an md5
-- drift guard, plus the gate. Signature, volatility (STABLE), SECURITY
-- DEFINER, search_path and grants (service_role only) are unchanged.
--
-- Applied before merge: it only adds a raise with an existing code, which
-- the Host, older phone builds, the pay code page and Ari already handle.
-- Gate: __tests__/issue_3281_door_open_dates.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_4830_door_price(uuid,jsonb,jsonb,timestamp with time zone)','757318dbeca2e0df17a885268c498edd')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 door open dates drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Invariant I-DOOR-PRICES-LIKE-ONLINE (declared in __tests__/issue_4830_door_pricing_tap.implementor.pg17.test.sql).
-- Invariant I-3281-DOOR-OPEN-DATES (declared in __tests__/issue_3281_door_open_dates.implementor.pg17.test.sql).
-- p_lines: [{ticketTypeId, quantity, ...}] already validated by the caller
-- (tier on the event, sellable at the door). Extra keys on a line are kept.
CREATE OR REPLACE FUNCTION public.issue_4830_door_price(p_event_id uuid, p_lines jsonb, p_buyer jsonb, p_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event record;
  v_engine jsonb;
  v_cand jsonb;
  v_quote jsonb;
  v_currency text;
  v_lines jsonb;
BEGIN
  -- issue #3281 bundle 5: no door sale once every date of the event is
  -- cancelled (events with no date rows are unchanged).
  IF EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p_event_id)
     AND NOT EXISTS (SELECT 1 FROM public.event_dates d
                      WHERE d.event_id = p_event_id AND d.cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'door_event_unavailable' USING ERRCODE = '22023';
  END IF;
  SELECT e.id, e.brand_id, e.event_type, e.timezone, e.discounts_allowed INTO v_event
    FROM public.events e WHERE e.id = p_event_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'lineRef', tt.id::text, 'itemKind', 'ticket_type', 'itemId', tt.id,
      'listingId', p_event_id, 'listingKind', v_event.event_type,
      'listUnitMinor', GREATEST(COALESCE(tt.price_cents, 0), 0),
      'qty', (l->>'quantity')::integer, 'valueScale', 1, 'countScale', 1,
      'allowed', COALESCE(v_event.discounts_allowed, true) AND COALESCE(tt.discounts_allowed, true)
                 AND COALESCE(tt.price_cents, 0) > 0 AND NOT COALESCE(tt.is_free, false),
      'tz', COALESCE(v_event.timezone, 'UTC'),
      'excludeKinds', public.issue_4830_line_exclusions(tt.id, p_at)) ORDER BY ord), '[]'::jsonb),
         min(upper(btrim(tt.currency::text)))
    INTO v_engine, v_currency
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY a(l, ord)
    JOIN public.ticket_types tt ON tt.id = (l->>'ticketTypeId')::uuid AND tt.event_id = p_event_id;
  IF jsonb_array_length(v_engine) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'invalid_lines' USING ERRCODE = '22023';
  END IF;
  v_cand := public.issue_3872_discount_candidates(v_event.brand_id, v_engine, NULL,
    COALESCE(p_buyer, '{}'::jsonb), p_at);
  v_quote := public.issue_3872_discount_apply(jsonb_build_object(
    'currency', v_currency, 'at', p_at, 'queued', false, 'lines', v_engine,
    'automatics', (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
                     FROM jsonb_array_elements(COALESCE(v_cand->'automatics', '[]'::jsonb)) x
                    WHERE NOT COALESCE((x->>'limited')::boolean, false)),
    'code', NULL, 'codeLookup', 'none'));
  SELECT COALESCE(jsonb_agg(l || jsonb_build_object(
      'unitCents', (q->>'netUnitMinor')::integer,
      'listUnitCents', (q->>'listUnitMinor')::integer,
      'lineNetCents', (q->>'lineNetMinor')::integer,
      'discountCents', (q->>'lineDiscountMinor')::integer,
      'discounts', COALESCE(q->'applied', '[]'::jsonb)) ORDER BY ord), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY a(l, ord)
    JOIN jsonb_array_elements(v_quote->'lines') q ON q->>'lineRef' = l->>'ticketTypeId';
  RETURN jsonb_build_object(
    'currency', v_currency, 'lines', v_lines,
    'listSubtotalCents', (v_quote->>'listSubtotalMinor')::bigint,
    'discountCents', (v_quote->>'discountMinor')::bigint,
    'subtotalCents', (v_quote->>'netSubtotalMinor')::bigint,
    'discounts', COALESCE(v_quote->'applied', '[]'::jsonb));
END;
$function$;

DO $grants$
DECLARE v_sig text := 'public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
END;
$grants$;
COMMENT ON FUNCTION public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz) IS
  'Issue #4830 / #3281: prices a door sale through the online engine. Gate I-3281-DOOR-OPEN-DATES: raises door_event_unavailable when the event has date rows and every one is cancelled. The one choke point for biz_door_sale_quote, issue_4271_door_quote_lines (pay code, Tap to Pay intent) and biz_door_sale_record (cash, card reader, manual, Ari); biz_door_tap_record is deliberately ungated (the card is already captured).';

COMMIT;
