-- issue #4830 — Buy X, get Y free: conductor REVIEW of rework 1 (P1 gap).
--
-- In counted mode ("free tickets use capacity", the default) a session's paid
-- line and its free line for the same ticket were re-checked one line at a
-- time before payment and at finalize (issue_1930_ticket_session_authorized).
-- With 2 places left, 2 paid + 1 counted free passed both line checks and the
-- event oversold. Session create already sums them; the re-check now does too.
--
--   * issue_4830_session_capacity_qty (new): a session's in-capacity units of
--     one ticket (that night, or the whole run), paid plus counted free.
--     Outside-capacity units never count. Free units of an allow_paid offer can
--     be left out: they are trimmed at finalize instead of refusing the sale.
--   * issue_1930_ticket_session_authorized: both capacity branches (per night
--     and whole run) compare the summed units, leaving out allow_paid free
--     units. A block offer's free units stay in the sum, so the whole sale is
--     refused when they no longer fit.
--   * issue_4830_finalize_order_lines: a counted free item of an allow_paid
--     offer is cut to the places left (per night: dropped unless every night
--     fits); the gap is free_shortfall on the paid line, as for the cap.
--
-- Both re-emitted bodies are copied from the database the migration chain
-- builds, behind an md5 drift guard; changes are marked "#4830 rework 2".
-- Outside-capacity mode is unchanged.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_1930_ticket_session_authorized(uuid,uuid)','c1341c043c007d00b948d67fe75f1982'),
    ('public.issue_4830_finalize_order_lines(uuid,uuid,timestamp with time zone)','03bade059ee108c8d3d5294c4f6e13e9')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4830 S2f drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- MINGLA-INVARIANT: I-4830-COUNTED-SESSION-SUM | issue #4830 | The pre-payment and finalize re-check sums a session's in-capacity units per ticket (and per night) — paid plus counted free — before comparing with the places left; allow_paid free units are cut at finalize with free_shortfall, block free units refuse the sale; gate: issue_4830_rework2.implementor.pg17.test.sql W1-W3.
CREATE OR REPLACE FUNCTION public.issue_4830_session_capacity_qty(
  p_session_id uuid, p_ticket_type_id uuid, p_event_date_id uuid, p_include_allow_paid_free boolean)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(
           CASE
             WHEN p_event_date_id IS NULL THEN j.quantity
             WHEN jsonb_typeof(j.by_date) = 'object'
               THEN COALESCE((j.by_date ->> p_event_date_id::text)::integer, 0)
             WHEN COALESCE(s.multi_date_pricing_mode_snapshot, 'per_day') = 'per_day' AND dc.n > 0
               THEN j.quantity / dc.n
             ELSE j.quantity
           END), 0)::integer
    FROM public.ticket_checkout_session_items j
    JOIN public.ticket_checkout_sessions s ON s.id = j.checkout_session_id
    CROSS JOIN LATERAL (SELECT count(*)::integer AS n FROM public.ticket_checkout_session_event_dates sd
                         WHERE sd.checkout_session_id = p_session_id) dc
   WHERE j.checkout_session_id = p_session_id
     AND j.ticket_type_id = p_ticket_type_id
     AND NOT j.outside_capacity
     AND (p_include_allow_paid_free
       OR j.free_with_item_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.brand_discounts d
                       WHERE d.id = j.offer_discount_id AND d.near_full_behaviour = 'allow_paid'));
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_session_capacity_qty(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_session_capacity_qty(uuid,uuid,uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_1930_ticket_session_authorized(p_session_id uuid, p_event_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE; v_bad boolean;
  v_session public.ticket_checkout_sessions%ROWTYPE; v_decision text;
  v_per_occurrence boolean; -- issue #3313
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id=p_event_id;
  IF public.issue_1930_event_sale_reason(v_event) <> 'sellable' THEN RETURN false; END IF;
  -- #2101 — the sole decision owner, consuming this session's snapshots. It
  -- takes event -> brand in the canonical order before any lower-order row.
  SELECT * INTO v_session FROM public.ticket_checkout_sessions
    WHERE id=p_session_id AND event_id=p_event_id;
  IF NOT FOUND THEN RETURN false; END IF;
  v_decision := public.issue_2101_ticket_checkout_access_decision(
    p_event_id, v_session.buyer_user_id,
    v_session.checkout_access_mode_snapshot,
    v_session.checkout_access_restrictive_epoch_snapshot,
    v_session.checkout_access_membership_id_snapshot,
    v_session.checkout_access_membership_epoch_snapshot);
  IF v_decision NOT IN ('allowed_unrestricted','allowed_named') THEN RETURN false; END IF;
  v_per_occurrence := COALESCE(
    (public.issue_3313_event_day_choice(p_event_id) ->> 'perOccurrenceCapacity')::boolean, false);
  IF NOT EXISTS(SELECT 1 FROM public.ticket_checkout_sessions s
    WHERE s.id=p_session_id AND s.event_id=p_event_id AND s.revoked_at IS NULL
      AND s.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))
  THEN RETURN false; END IF;
  -- issue #4271 — a pay code's checkout is payable only while its code is.
  IF v_session.door_pay_code_id IS NOT NULL
     AND NOT public.issue_4271_door_session_payable(p_session_id) THEN
    RETURN false;
  END IF;
  SELECT EXISTS(
    SELECT 1 FROM public.ticket_checkout_session_items i
    LEFT JOIN public.ticket_types tt ON tt.id=i.ticket_type_id AND tt.event_id=p_event_id
    WHERE i.checkout_session_id=p_session_id AND (
      tt.id IS NULL OR tt.deleted_at IS NOT NULL OR tt.is_hidden OR tt.is_disabled
      -- issue #4271 — a door-only tier passes only inside its own code's session.
      OR (NOT tt.available_online
        AND NOT public.issue_4271_door_code_allows_tier(v_session.door_pay_code_id, tt.id))
      OR (tt.sale_start_at IS NOT NULL AND tt.sale_start_at > now())
      OR (tt.sale_end_at IS NOT NULL AND tt.sale_end_at <= now())
      -- issue #3313 — a recurring event's capacity is PER NIGHT, so the
      -- finalize-time re-check measures each of this session's nights (every
      -- upcoming night when it has none): everyone else's sold + held places
      -- that night, plus this session's own places that night. The shared
      -- whole-run check below stays for every other event. DELETE THIS and a
      -- second night's buyer is authorised at reserve and refused at finalize.
      -- issue #3281 — a day-limited ticket is measured per date, on its dates.
      OR ((v_per_occurrence OR tt.valid_occurrence_keys IS NOT NULL)
        AND NOT i.outside_capacity  -- #4830 C-3
        AND NOT tt.is_unlimited AND tt.quantity_total IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.event_dates night
           WHERE night.event_id = p_event_id
             AND (tt.valid_occurrence_keys IS NULL
               OR night.occurrence_key = ANY (tt.valid_occurrence_keys))
             AND (
               EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                        WHERE sd.checkout_session_id = p_session_id AND sd.event_date_id = night.id)
               OR (NOT EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                                WHERE sd.checkout_session_id = p_session_id)
                   AND night.end_at > now())
             )
             AND public.issue_3313_ticket_type_occurrence_taken(tt.id, night.id, p_session_id)
                 -- #4830 rework 2: every in-capacity unit this session holds of
                 -- this ticket that night (paid plus counted free), not one line.
                 + public.issue_4830_session_capacity_qty(p_session_id, tt.id, night.id, false)
                 > tt.quantity_total
        ))
      OR (NOT v_per_occurrence AND tt.valid_occurrence_keys IS NULL
        AND NOT i.outside_capacity  -- #4830 C-3
        AND NOT tt.is_unlimited AND tt.quantity_total IS NOT NULL AND
        (SELECT count(*) FROM public.tickets sold
          WHERE sold.ticket_type_id=tt.id AND NOT sold.outside_capacity  -- #4830 C-3
            AND sold.status IN ('valid','used','transferred'))
        + (SELECT COALESCE(sum(reserved.quantity),0) FROM public.ticket_checkout_session_items reserved
            JOIN public.ticket_checkout_sessions active
              ON active.id=reserved.checkout_session_id
          WHERE reserved.ticket_type_id=tt.id AND NOT reserved.outside_capacity  -- #4830 C-3
            AND active.id<>p_session_id
            AND active.expires_at>now()
            AND active.order_id IS NULL
            AND active.revoked_at IS NULL
            AND active.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))
        -- #4830 rework 2: the session's in-capacity units of this ticket summed
        -- (paid plus counted free), not this line alone.
        + public.issue_4830_session_capacity_qty(p_session_id, tt.id, NULL, false) > tt.quantity_total)
    )
  ) INTO v_bad;
  IF v_bad THEN RETURN false; END IF;
  -- issue #3281 — every extra this session holds is still on sale and still
  -- fits, measured per date for a date-limited extra.
  -- issue #3281 S5 (S1 deferral) — one add-on held with two tickets is one
  -- stock count: the session's holds are summed per add-on (and per date).
  IF EXISTS (
    SELECT 1
      FROM (SELECT x.ticket_add_on_id, sum(x.quantity) AS quantity
              FROM public.ticket_checkout_session_add_on_items x
             WHERE x.checkout_session_id = p_session_id
             GROUP BY x.ticket_add_on_id) held
      LEFT JOIN public.ticket_add_ons a ON a.id = held.ticket_add_on_id
     WHERE (a.id IS NULL OR NOT a.is_active
         OR (NOT a.is_unlimited AND (
           (a.valid_occurrence_keys IS NULL
             AND public.issue_3281_add_on_taken(a.id, NULL, p_session_id) + held.quantity > a.quantity_total)
           OR (a.valid_occurrence_keys IS NOT NULL AND EXISTS (
             SELECT 1
               FROM (SELECT k, sum(x2.quantity) AS quantity
                       FROM public.ticket_checkout_session_add_on_items x2
                       CROSS JOIN LATERAL unnest(x2.day_scope) AS k
                      WHERE x2.checkout_session_id = p_session_id
                        AND x2.ticket_add_on_id = a.id
                      GROUP BY k) per_day
              WHERE public.issue_3281_add_on_taken(a.id, per_day.k, p_session_id) + per_day.quantity > a.quantity_total))
         )))
  ) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.ticket_checkout_sessions s
    WHERE s.id=p_session_id AND (s.metadata->>'event_date_id') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.event_dates d
        WHERE d.id=(s.metadata->>'event_date_id')::uuid AND d.event_id=p_event_id
          AND d.end_at > now() AND d.status = 'active')) THEN RETURN false; END IF;  -- issue #3281
  -- ══ issue #2160 — RE-VALIDATE **EVERY** CHOSEN DAY, NOT JUST THE ANCHOR ══
  -- The clause above re-checks only `metadata->>'event_date_id'`, which under
  -- #2160 is the ANCHOR (the latest-ENDING day). Without the clause below a
  -- stale NON-anchor day could still mint an entitlement at finalize for an
  -- occurrence that has already ended — the guest gets a pass for a day that
  -- is over, and the scanner correctly refuses them at a door they paid for.
  --
  -- DELETE THIS BLOCK and a session that sat in the cart across the end of
  -- day 1 finalizes into a day-1 pass.
  IF EXISTS(SELECT 1 FROM public.ticket_checkout_session_event_dates i
             WHERE i.checkout_session_id=p_session_id
               AND NOT EXISTS(SELECT 1 FROM public.event_dates d
                 WHERE d.id=i.event_date_id AND d.event_id=p_event_id
                   AND d.end_at > now() AND d.status = 'active')) THEN RETURN false; END IF;  -- issue #3281
  -- issue #3281: a checkout with no date of its own (a single-date event,
  -- or one opened before a cancel) cannot complete once the event has no
  -- active upcoming date and a date was cancelled. The cancelled date is
  -- matched whenever it was, so the refusal does not lapse when its
  -- original end time passes.
  IF NOT EXISTS(SELECT 1 FROM public.ticket_checkout_session_event_dates i
                 WHERE i.checkout_session_id=p_session_id)
     AND (v_session.metadata->>'event_date_id') IS NULL
     AND NOT EXISTS(SELECT 1 FROM public.event_dates d
                     WHERE d.event_id=p_event_id AND d.end_at > now() AND d.status = 'active')
     AND EXISTS(SELECT 1 FROM public.event_dates d
                 WHERE d.event_id=p_event_id AND d.status <> 'active')
  THEN RETURN false; END IF;
  RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.issue_4830_finalize_order_lines(p_order_id uuid, p_session_id uuid, p_hold_expires_at timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_parent uuid;
  v_qty integer;
  v_cap integer;
  v_tt public.ticket_types%ROWTYPE;   -- #4830 rework 2
  v_event_id uuid;                    -- #4830 rework 2
  v_per_occurrence boolean;           -- #4830 rework 2
  v_kept jsonb := '{}'::jsonb;        -- #4830 rework 2: allow_paid free units kept, per ticket
  v_room integer;                     -- #4830 rework 2
BEGIN
  INSERT INTO public.order_line_items (
    order_id, ticket_type_id, quantity, unit_price_cents, total_cents
  )
  SELECT p_order_id, ticket_type_id, quantity, unit_price_cents, total_cents
    FROM public.ticket_checkout_session_items
   WHERE checkout_session_id = p_session_id AND free_with_item_id IS NULL
   ORDER BY created_at, id;

  SELECT event_id INTO v_event_id FROM public.ticket_checkout_sessions WHERE id = p_session_id;  -- #4830 rework 2
  v_per_occurrence := COALESCE(
    (public.issue_3313_event_day_choice(v_event_id) ->> 'perOccurrenceCapacity')::boolean, false);

  FOR r IN
    SELECT i.*, pi.ticket_type_id AS parent_tt
      FROM public.ticket_checkout_session_items i
      JOIN public.ticket_checkout_session_items pi ON pi.id = i.free_with_item_id
     WHERE i.checkout_session_id = p_session_id
     ORDER BY i.offer_discount_id, i.created_at, i.id
  LOOP
    SELECT li.id INTO v_parent FROM public.order_line_items li
     WHERE li.order_id = p_order_id AND li.ticket_type_id = r.parent_tt
       AND li.free_with_line_item_id IS NULL
     ORDER BY li.id LIMIT 1;
    v_qty := r.quantity;
    IF p_hold_expires_at IS NOT NULL AND p_hold_expires_at <= now() THEN
      SELECT free_total_cap INTO v_cap FROM public.brand_discounts
       WHERE id = r.offer_discount_id FOR UPDATE;
      IF v_cap IS NOT NULL THEN
        v_qty := LEAST(v_qty, GREATEST(v_cap - public.issue_4830_offer_free_used(r.offer_discount_id, p_session_id), 0));
      END IF;
    END IF;
    -- #4830 rework 2: a counted free item of an allow_paid offer takes only the
    -- places left after everyone else and this session's paid (and block-free)
    -- units; the re-check left it out so the paid tickets still sell.
    IF v_qty > 0 AND NOT r.outside_capacity AND EXISTS (
         SELECT 1 FROM public.brand_discounts d
          WHERE d.id = r.offer_discount_id AND d.near_full_behaviour = 'allow_paid') THEN
      SELECT * INTO v_tt FROM public.ticket_types WHERE id = r.ticket_type_id;
      IF NOT COALESCE(v_tt.is_unlimited, false) AND v_tt.quantity_total IS NOT NULL THEN
        IF v_per_occurrence OR v_tt.valid_occurrence_keys IS NOT NULL THEN
          -- per night: kept only when every night of the session still fits.
          IF EXISTS (
            SELECT 1 FROM public.event_dates night
             WHERE night.event_id = v_event_id
               AND (v_tt.valid_occurrence_keys IS NULL
                 OR night.occurrence_key = ANY (v_tt.valid_occurrence_keys))
               AND (
                 EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                          WHERE sd.checkout_session_id = p_session_id AND sd.event_date_id = night.id)
                 OR (NOT EXISTS (SELECT 1 FROM public.ticket_checkout_session_event_dates sd
                                  WHERE sd.checkout_session_id = p_session_id)
                     AND night.end_at > now()))
               AND public.issue_3313_ticket_type_occurrence_taken(v_tt.id, night.id, p_session_id)
                   + public.issue_4830_session_capacity_qty(p_session_id, v_tt.id, night.id, true)
                   > v_tt.quantity_total)
          THEN
            v_qty := 0;
          END IF;
        ELSE
          v_room := v_tt.quantity_total
            - (SELECT count(*) FROM public.tickets sold
                WHERE sold.ticket_type_id = v_tt.id AND NOT sold.outside_capacity
                  AND sold.status IN ('valid','used','transferred'))::integer
            - (SELECT COALESCE(sum(reserved.quantity),0) FROM public.ticket_checkout_session_items reserved
                 JOIN public.ticket_checkout_sessions active ON active.id = reserved.checkout_session_id
                WHERE reserved.ticket_type_id = v_tt.id AND NOT reserved.outside_capacity
                  AND active.id <> p_session_id
                  AND active.expires_at > now()
                  AND active.order_id IS NULL
                  AND active.revoked_at IS NULL
                  AND active.status IN ('pending_free','requires_payment','processing_payment','awaiting_web_redirect'))::integer
            - public.issue_4830_session_capacity_qty(p_session_id, v_tt.id, NULL, false)
            - COALESCE((v_kept ->> v_tt.id::text)::integer, 0);
          v_qty := LEAST(v_qty, GREATEST(v_room, 0));
          v_kept := v_kept || jsonb_build_object(v_tt.id::text,
                      COALESCE((v_kept ->> v_tt.id::text)::integer, 0) + v_qty);
        END IF;
      END IF;
    END IF;
    IF v_qty < r.quantity THEN
      UPDATE public.order_line_items SET free_shortfall = free_shortfall + (r.quantity - v_qty)
       WHERE id = v_parent;
    END IF;
    IF v_qty > 0 THEN
      INSERT INTO public.order_line_items (
        order_id, ticket_type_id, quantity, unit_price_cents, total_cents,
        list_unit_price_cents, discount_cents, free_with_line_item_id, offer_discount_id
      ) VALUES (
        p_order_id, r.ticket_type_id, v_qty, 0, 0, 0, 0, v_parent, r.offer_discount_id
      );
    END IF;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4830_finalize_order_lines(uuid,uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4830_finalize_order_lines(uuid,uuid,timestamptz) TO service_role;

COMMIT;
