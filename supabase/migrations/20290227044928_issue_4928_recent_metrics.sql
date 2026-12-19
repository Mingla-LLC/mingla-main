-- #4928: Home > Recent tiles show how each item is selling, like its Hub card.
--
-- biz_hydrate_recent_entities is re-created from its production body (pg_get_functiondef, 18 Dec
-- 2026) byte for byte apart from the marked #4928 metrics block: every visible item gains a
-- `metrics` object. Same signature, SECURITY DEFINER, search_path, grants, auth and 25-item cap.
--
--   event       {soldCount, guestListCount, capacity, revenueCents, currency} with the Hub card's
--               rules (buildEventSalesSummary): paid and partly refunded orders; sold = line
--               quantity less succeeded refund_line_items quantity, guest-list (comp) orders
--               excluded; guest list = live tickets (valid/used/transferred, admits_count each) of
--               comp orders; capacity = the event's finite ticket capacity (null when 0 or when any
--               ticket is limited to certain days); revenue = order total less refunded, in the
--               event's currency (brand default when unset).
--   rsvp        {goingCount, rsvpCapacity}: approved "going" RSVPs plus their plus-ones.
--   experience  {spotsSold, revenueCents, currency}  } aggregatePaidOrdersByEvent: paid orders,
--   trip        {ticketsSoldCount, revenueCents, currency}  } summed line quantity and total.
--   venue, draft  null.
-- Bounded by the <=25 refs already validated; every read is by the item's own event id. No trigger,
-- no table.
--
-- Rollback: re-run the biz_hydrate_recent_entities block of
-- 20270609002794_issue_2794_business_recent_history.sql.

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.biz_hydrate_recent_entities(p_brand_id uuid, p_refs jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
  v_distinct integer;
  v_arbitrary integer;
  v_items jsonb;
  v_omitted jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'recent_auth_required'; END IF;
  IF COALESCE(public.biz_brand_effective_rank(p_brand_id, v_uid), 0)
       < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'recent_brand_forbidden';
  END IF;
  IF jsonb_typeof(p_refs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'recent_refs_invalid';
  END IF;

  SELECT count(*), count(DISTINCT (x->>'entityType', x->>'entityId'))
    INTO v_count, v_distinct
    FROM jsonb_array_elements(p_refs) x;
  IF v_count > 25 OR v_count <> v_distinct THEN
    RAISE EXCEPTION 'recent_refs_invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_refs) x
     WHERE x->>'entityType' NOT IN ('venue','event','rsvp','experience','trip')
        OR COALESCE(x->>'entityId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ) THEN RAISE EXCEPTION 'recent_refs_invalid'; END IF;

  SELECT count(*) INTO v_arbitrary
    FROM jsonb_array_elements(p_refs) x
   WHERE NOT EXISTS (
     SELECT 1 FROM public.business_recent_entity_opens r
      WHERE r.user_id = v_uid AND r.brand_id = p_brand_id
        AND r.entity_type = x->>'entityType'
        AND r.entity_id = (x->>'entityId')::uuid
   );
  IF v_arbitrary > 0 THEN RAISE EXCEPTION 'recent_refs_forbidden'; END IF;

  WITH refs AS (
    SELECT x->>'entityType' AS entity_type,
           (x->>'entityId')::uuid AS entity_id, ordinality AS ord
      FROM jsonb_array_elements(p_refs) WITH ORDINALITY AS a(x, ordinality)
  ), visible AS (
    SELECT refs.ord, refs.entity_type, refs.entity_id,
           r.last_opened_at,
           CASE WHEN refs.entity_type = 'venue' THEN v.name ELSE e.title END AS title,
           CASE WHEN refs.entity_type = 'venue' THEN v.cover_media_url ELSE e.cover_media_url END AS cover_url,
           CASE WHEN refs.entity_type = 'venue' THEN v.cover_media_poster_url ELSE e.cover_media_poster_url END AS cover_poster_url,
           CASE WHEN refs.entity_type = 'venue' THEN v.cover_media_type ELSE e.cover_media_type END AS cover_type,
           CASE WHEN refs.entity_type = 'venue' THEN v.claim_status ELSE e.status END AS status,
           ed.start_at, ed.end_at,
           -- #4928: the Hub card's sales figures for this item (null for venues and drafts).
           metrics.metrics
      FROM refs
      JOIN public.business_recent_entity_opens r
        ON r.user_id = v_uid AND r.brand_id = p_brand_id
       AND r.entity_type = refs.entity_type AND r.entity_id = refs.entity_id
      LEFT JOIN public.events e
        ON refs.entity_type <> 'venue' AND e.id = refs.entity_id
       AND e.brand_id = p_brand_id AND e.deleted_at IS NULL
       AND e.event_type = refs.entity_type
      LEFT JOIN LATERAL (
        SELECT d.start_at, d.end_at FROM public.event_dates d
         WHERE d.event_id = e.id AND d.is_master = true
         ORDER BY d.start_at ASC LIMIT 1
      ) ed ON true
      LEFT JOIN public.venue_listings v
        ON refs.entity_type = 'venue' AND v.id = refs.entity_id
       AND v.brand_id = p_brand_id AND v.claim_status <> 'revoked'
      LEFT JOIN LATERAL (
        SELECT CASE
          WHEN e.id IS NULL OR e.status = 'draft' THEN NULL
          WHEN refs.entity_type = 'event' THEN (
            WITH live AS (
              SELECT o.id, o.source, o.currency, o.total_cents, o.refunded_amount_cents,
                (SELECT COALESCE(sum(greatest(0, li.quantity - COALESCE((
                    SELECT sum(rli.quantity) FROM public.refund_line_items rli
                      JOIN public.refunds rf ON rf.id = rli.refund_id AND rf.status = 'succeeded'
                     WHERE rli.order_line_item_id = li.id), 0))), 0)
                   FROM public.order_line_items li WHERE li.order_id = o.id) AS line_live
                FROM public.orders o
               WHERE o.event_id = e.id AND o.payment_status IN ('paid','partial_refund')
            ), cur AS (
              SELECT upper(COALESCE(e.currency, b.default_currency)) AS code
                FROM public.brands b WHERE b.id = p_brand_id
            ), cap AS (
              SELECT CASE WHEN bool_or(t.valid_occurrence_keys IS NOT NULL) THEN NULL
                ELSE NULLIF(COALESCE(sum(t.quantity_total) FILTER (WHERE NOT t.is_unlimited), 0), 0)
                END AS capacity
                FROM public.ticket_types t
               WHERE t.event_id = e.id AND t.deleted_at IS NULL
            )
            SELECT jsonb_build_object(
              'soldCount', COALESCE((SELECT sum(l.line_live) FROM live l
                 WHERE l.source IS DISTINCT FROM 'comp'), 0),
              'guestListCount', COALESCE((SELECT sum(CASE
                   WHEN EXISTS (SELECT 1 FROM public.tickets tk WHERE tk.order_id = l.id)
                   THEN (SELECT COALESCE(sum(CASE WHEN tk.admits_count > 0 THEN tk.admits_count ELSE 1 END), 0)
                           FROM public.tickets tk
                          WHERE tk.order_id = l.id AND tk.status IN ('valid','used','transferred'))
                   ELSE l.line_live END)
                 FROM live l WHERE l.source = 'comp'), 0),
              'capacity', (SELECT cap.capacity FROM cap),
              'revenueCents', COALESCE((SELECT sum(greatest(0, l.total_cents - COALESCE(l.refunded_amount_cents, 0)))
                 FROM live l, cur WHERE upper(l.currency::text) = cur.code), 0),
              'currency', (SELECT cur.code FROM cur))
          )
          WHEN refs.entity_type = 'rsvp' THEN jsonb_build_object(
            'goingCount', COALESCE((SELECT sum(1 + COALESCE(rv.plus_count, 0))
               FROM public.event_rsvps rv
              WHERE rv.event_id = e.id AND rv.rsvp_status = 'going'
                AND rv.approval_status = 'approved'), 0),
            'rsvpCapacity', e.rsvp_capacity)
          ELSE (
            SELECT jsonb_build_object(
              CASE WHEN refs.entity_type = 'trip' THEN 'ticketsSoldCount' ELSE 'spotsSold' END,
              COALESCE(sum((SELECT COALESCE(sum(greatest(0, li.quantity)), 0)
                FROM public.order_line_items li WHERE li.order_id = o.id)), 0),
              'revenueCents', COALESCE(sum(greatest(0, o.total_cents)), 0),
              'currency', (array_agg(upper(o.currency::text) ORDER BY o.created_at, o.id))[1])
              FROM public.orders o
             WHERE o.event_id = e.id AND o.payment_status = 'paid'
          )
        END AS metrics
      ) metrics ON true
     WHERE (refs.entity_type = 'venue' AND v.id IS NOT NULL)
        OR (refs.entity_type <> 'venue' AND e.id IS NOT NULL)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'entityType', entity_type, 'entityId', entity_id,
      'lastOpenedAt', last_opened_at, 'title', title,
      'coverUrl', cover_url, 'coverPosterUrl', cover_poster_url,
      'coverType', cover_type, 'status', status,
      'startsAt', start_at, 'endsAt', end_at,
      'metrics', metrics
    ) ORDER BY ord), '[]'::jsonb)
    INTO v_items FROM visible;

  WITH refs AS (
    SELECT x->>'entityType' AS entity_type,
           (x->>'entityId')::uuid AS entity_id, ordinality AS ord
      FROM jsonb_array_elements(p_refs) WITH ORDINALITY AS a(x, ordinality)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'entityType', refs.entity_type, 'entityId', refs.entity_id
    ) ORDER BY refs.ord), '[]'::jsonb)
    INTO v_omitted
    FROM refs
   WHERE NOT EXISTS (
     SELECT 1 FROM public.events e
      WHERE refs.entity_type <> 'venue' AND e.id = refs.entity_id
        AND e.brand_id = p_brand_id AND e.deleted_at IS NULL
        AND e.event_type = refs.entity_type
   ) AND NOT EXISTS (
     SELECT 1 FROM public.venue_listings v
      WHERE refs.entity_type = 'venue' AND v.id = refs.entity_id
        AND v.brand_id = p_brand_id AND v.claim_status <> 'revoked'
   );

  RETURN jsonb_build_object('items', v_items, 'omitted', v_omitted);
END;
$function$;

REVOKE ALL ON FUNCTION public.biz_hydrate_recent_entities(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_hydrate_recent_entities(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.biz_hydrate_recent_entities(uuid,jsonb) TO service_role;

COMMIT;
