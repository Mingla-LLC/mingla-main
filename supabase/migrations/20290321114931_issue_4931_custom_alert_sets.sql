-- #4931: the custom alert rules work on many people at once, and none of them can hold a push back.
--
--   Rules    Every start, condition and check answers for a whole list of people in one query. The runner asks
--            for one person, the count for everyone: the same functions, so the two cannot disagree.
--   Count    admin_custom_alert_count_v1 has its own limit of 2.5 seconds, set where the 3 second one is set.
--            It covers a single long query, and past it the answer still comes, with null for what it did not reach.
--   Runner   The minute job sends the pushes and closes that transaction first. Custom alerts follow with a limit
--            of 10 seconds. An alert that runs into it has failed that minute: tried again the next, paused after three.
--
-- admin_account_is_internal keeps its answer. It is now one person's case of admin_internal_accounts_v1.
--
-- No index is added: every start already finds its rows through one (20290321014931 and before).
--
-- Down path, in this order: the job back to 'SELECT public.issue_4383_fire_due_communications();' and that function
-- with its custom alerts block, both from 20290321084931; pgrst_pre_request from 20280707104423;
-- admin_account_is_internal from 20280112004130; then drop the views and functions made here and run the function
-- statements of 20290321074931 and 20290321084931 again. Nothing is stored differently.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- What nothing uses after this.
DO $old$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND (p.proname LIKE 'custom\_cond\_%'
      OR p.proname IN ('custom_has_place_v1', 'custom_brand_live_v1', 'custom_event_begins_v1', 'custom_person_city_v1', 'custom_ticket_person_v1',
        'custom_alert_due_v1', 'custom_alert_why_not_v1', 'custom_alert_starts_v1')) LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
END $old$;

-- Shared by the rules ------------------------------------------------------------------------------

-- The planner cannot see how long a list is. ROWS says it can be long, and (x IN (...)) IS TRUE looks each one up in a
-- table made once, so a long list never becomes everyone against everyone. (EXISTS (...)) IS FALSE or IS TRUE keeps the
-- question to one person's own rows, so one person never means reading everybody's tickets.

-- Which of these accounts are Mingla's own or a test: what the team said, or else any of their three addresses.
CREATE FUNCTION public.admin_internal_accounts_v1(p_users uuid[])
RETURNS SETOF uuid LANGUAGE sql STABLE ROWS 50000 SET search_path = '' AS $$
  WITH who AS MATERIALIZED (SELECT DISTINCT u.id FROM unnest(p_users) u(id)),
  said AS MATERIALIZED (SELECT i.user_id AS id, i.is_internal FROM who JOIN public.admin_internal_accounts i ON i.user_id = who.id WHERE i.is_internal IS NOT NULL),
  mails AS MATERIALIZED (
    SELECT w.id, m.email FROM (SELECT id FROM who EXCEPT SELECT id FROM said) w CROSS JOIN LATERAL (
      SELECT p.email::text FROM public.profiles p WHERE p.id = w.id
      UNION SELECT u.email::text FROM auth.users u WHERE u.id = w.id
      UNION SELECT c.email::text FROM public.creator_accounts c WHERE c.id = w.id) m(email))
  SELECT s.id FROM said s WHERE s.is_internal
  UNION SELECT m.id FROM mails m WHERE public.admin_internal_email_rule(m.email)
$$;
REVOKE ALL ON FUNCTION public.admin_internal_accounts_v1(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_internal_accounts_v1(uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_account_is_internal(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_internal_accounts_v1(ARRAY[p_user_id]))
$$;

-- A ticket or a place on the guest list.
CREATE VIEW private.custom_places AS
  SELECT o.buyer_user_id AS user_id, o.event_id FROM public.orders o WHERE o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL
  UNION ALL SELECT t.holder_user_id, t.event_id FROM public.tickets t WHERE t.status IN ('valid', 'used', 'transferred')
  UNION ALL SELECT r.user_id, r.event_id FROM public.event_rsvps r WHERE r.rsvp_status = 'going' AND r.approval_status <> 'denied';

-- Events people can go to, and until when. One without dates has no end.
CREATE VIEW private.custom_live_events AS
  SELECT e.id, e.brand_id, e.visibility, CASE WHEN EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id)
      THEN (SELECT max(d.end_at) FROM public.event_dates d WHERE d.event_id = e.id AND d.status = 'active') ELSE 'infinity' END AS until
    FROM public.events e WHERE e.deleted_at IS NULL AND e.status IN ('scheduled', 'live') AND e.published_at IS NOT NULL;

-- Whose ticket it is: the person holding it, or the buyer while it was not sent on to someone else.
CREATE VIEW private.custom_ticket_people AS
  SELECT t.id, t.event_id, t.status, t.used_at, t.holder_user_id, o.buyer_user_id,
         CASE WHEN t.holder_user_id IS NOT NULL THEN t.holder_user_id WHEN t.transfer_state = 'none' THEN o.buyer_user_id END AS person
    FROM public.tickets t JOIN public.orders o ON o.id = t.order_id;

-- When the event each of these is about begins, counted from due_at: the date in the start itself, or the next one. Null: no date is left.
CREATE FUNCTION private.custom_begins_v1(p_people public.custom_alert_people[])
RETURNS TABLE (id bigint, due_at timestamptz, begins timestamptz) LANGUAGE sql STABLE ROWS 50000 SET search_path = '' AS $$
  SELECT p.id, p.due_at, (SELECT min(d.start_at) FROM public.event_dates d
     WHERE d.event_id = p.event_id AND d.status = 'active' AND d.start_at > p.due_at
       AND (p.start_key NOT LIKE 'event_coming_up:%' OR d.id::text = split_part(p.start_key, ':', 2))
       -- A ticket for one day of several is about that day.
       AND (p.start_key NOT LIKE 'got_ticket:%' OR d.id = COALESCE(
         (SELECT o.event_date_id FROM public.orders o WHERE o.id = CASE WHEN p.start_key LIKE 'got_ticket:%' THEN split_part(p.start_key, ':', 2)::uuid END), d.id)))
    FROM unnest(p_people) p
$$;

-- The live city each person is in, read the way the save reminder reads it.
CREATE FUNCTION private.custom_cities_v1(p_users uuid[])
RETURNS TABLE (user_id uuid, city text) LANGUAGE sql STABLE ROWS 50000 SET search_path = '' AS $$
  SELECT u.id, c.name FROM (SELECT DISTINCT x.id FROM unnest(p_users) x(id)) u
    LEFT JOIN public.preferences pr ON pr.profile_id = u.id
    LEFT JOIN public.user_map_settings ms ON ms.user_id = u.id
    CROSS JOIN LATERAL (SELECT (pr.use_gps_location IS FALSE OR ms.approximate_lat IS NULL OR ms.approximate_lng IS NULL)
                                AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL AS chosen) x
    CROSS JOIN LATERAL (SELECT public.explorer_live_city_for_point(CASE WHEN x.chosen THEN pr.custom_lat ELSE ms.approximate_lat END,
                                                                   CASE WHEN x.chosen THEN pr.custom_lng ELSE ms.approximate_lng END) AS id OFFSET 0) at
    JOIN public.seeding_cities c ON c.id = at.id
$$;

-- Two starts that asked about one person at a time -------------------------------------------------

CREATE OR REPLACE FUNCTION private.custom_start_joined_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH new AS MATERIALIZED (
    SELECT p.id, p.created_at FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.created_at > p_from AND p.created_at <= p_to AND p.explorer_deleted_at IS NULL AND NOT COALESCE(p.is_seed, false))
  SELECT n.id, 'joined:' || n.id, NULL::uuid, NULL::uuid, n.created_at
    FROM new n LEFT JOIN public.admin_internal_accounts_v1(ARRAY(SELECT new.id FROM new)) ours(id) ON ours.id = n.id WHERE ours.id IS NULL
$$;

CREATE OR REPLACE FUNCTION private.custom_start_checked_in_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Four tickets scanned at one door are one start, at the first of them.
  SELECT x.person, 'checked_in:' || x.event_id, e.brand_id, e.id, x.at
    FROM (SELECT v.person, v.event_id, min(v.used_at) AS at FROM private.custom_ticket_people v
           WHERE v.used_at > p_from AND v.used_at <= p_to AND v.status = 'used' GROUP BY v.person, v.event_id) x
    JOIN public.events e ON e.id = x.event_id JOIN auth.users u ON u.id = x.person
    CROSS JOIN LATERAL (SELECT count(*) AS n FROM private.custom_ticket_people b WHERE b.event_id = x.event_id AND b.used_at <= p_from AND b.person = x.person) before
   WHERE before.n = 0
$$;

-- Conditions for hosts. Each gives back the ids of those it is true for, at their due_at -----------
CREATE FUNCTION private.custom_cond_host_no_event_live_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM private.custom_live_events e WHERE e.brand_id = p.brand_id AND e.until > p.due_at)
$$;

CREATE FUNCTION private.custom_cond_host_no_bank_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.stripe_connect_accounts s WHERE s.brand_id = p.brand_id AND s.detached_at IS NULL AND s.payouts_enabled)
     AND NOT EXISTS (SELECT 1 FROM public.brand_paystack_recipients r WHERE r.brand_id = p.brand_id AND r.is_active)
$$;

CREATE FUNCTION private.custom_cond_host_website_unfinished_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.brand_sites s WHERE s.brand_id = p.brand_id AND s.last_successful_publication_id IS NOT NULL)
$$;

-- The brand's own city, or that of an event it has put on. Not the Lagos in Portugal.
CREATE FUNCTION private.custom_cond_host_in_lagos_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p.brand_id AND b.city ~* '\mlagos\M' AND upper(COALESCE(b.country_code, 'NG')) = 'NG')
      OR EXISTS (SELECT 1 FROM public.events e WHERE e.brand_id = p.brand_id AND e.deleted_at IS NULL AND e.published_at IS NOT NULL
                   AND e.city ~* '\mlagos\M' AND e.timezone NOT IN ('Europe/Lisbon', 'Portugal'))
$$;

CREATE FUNCTION private.custom_cond_host_no_ticket_or_rsvp_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.event_id = p.event_id AND t.status IN ('valid', 'used', 'transferred'))
     AND NOT EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.event_id = p.event_id AND r.rsvp_status = 'going' AND r.approval_status <> 'denied')
$$;

CREATE FUNCTION private.custom_cond_host_no_cover_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND NULLIF(btrim(e.cover_media_url), '') IS NULL)
$$;

CREATE FUNCTION private.custom_cond_host_first_event_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND NOT EXISTS (SELECT 1 FROM public.events o
           WHERE o.brand_id = e.brand_id AND o.id <> e.id AND o.deleted_at IS NULL AND o.published_at < e.published_at))
$$;

CREATE FUNCTION private.custom_cond_host_next_7_days_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.id FROM private.custom_begins_v1(p_people) b WHERE b.begins <= b.due_at + interval '7 days'
$$;

-- No limit on places means there is no half to fall short of. An event that sells each day apart is
-- measured on the day this is about.
CREATE FUNCTION private.custom_cond_host_under_half_sold_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p JOIN public.events e ON e.id = p.event_id
   WHERE CASE
     WHEN e.event_type = 'rsvp' THEN
       (SELECT count(*) + COALESCE(sum(r.plus_count), 0) FROM public.event_rsvps r
         WHERE r.event_id = e.id AND r.rsvp_status = 'going' AND r.approval_status = 'approved') * 2 < e.rsvp_capacity
     ELSE (SELECT CASE WHEN e.capacity_scope = 'total' THEN x.sold
                       ELSE (SELECT n.sold FROM public.host_moment_date_numbers_v1(e.id, split_part(p.start_key, ':', 2)::uuid) n) END * 2 < x.places
             FROM (SELECT CASE WHEN bool_or(t.is_unlimited OR t.quantity_total IS NULL) THEN NULL ELSE sum(t.quantity_total) END AS places,
                          COALESCE(sum((SELECT count(*) FROM public.tickets k WHERE k.ticket_type_id = t.id AND k.status IN ('valid', 'used', 'transferred') AND NOT k.outside_capacity)), 0) AS sold
                     FROM public.ticket_types t WHERE t.event_id = e.id AND t.deleted_at IS NULL AND NOT t.is_disabled) x) END
$$;

CREATE FUNCTION private.custom_cond_host_nobody_on_door_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.host_moment_door_people_v1(p.brand_id, p.event_id))
$$;

-- This follow was the 10th, 50th or 100th.
CREATE FUNCTION private.custom_cond_host_follower_10_50_100_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE ((p.brand_id, split_part(p.start_key, ':', 2)) IN (SELECT f.brand_id, f.id::text FROM (
           SELECT x.id, x.brand_id, row_number() OVER (PARTITION BY x.brand_id ORDER BY x.created_at, x.id) AS nth
             FROM public.brand_follows x WHERE x.brand_id = ANY (ARRAY(SELECT DISTINCT q.brand_id FROM unnest(p_people) q))) f WHERE f.nth IN (10, 50, 100))) IS TRUE
$$;

CREATE FUNCTION private.custom_cond_host_sold_before_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
           WHERE e.brand_id = p.brand_id AND o.payment_status IN ('paid', 'partial_refund') AND o.total_cents > 0)) IS TRUE
$$;

CREATE FUNCTION private.custom_cond_host_followers_20_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (SELECT count(*) FROM (SELECT 1 FROM public.brand_follows f WHERE f.brand_id = p.brand_id LIMIT 20) x) = 20
$$;

-- Conditions for explorers -------------------------------------------------------------------------

CREATE FUNCTION private.custom_cond_explorer_no_ticket_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (EXISTS (SELECT 1 FROM private.custom_places x WHERE x.user_id = p.user_id)) IS FALSE
$$;

CREATE FUNCTION private.custom_cond_explorer_follows_nobody_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.user_id = p.user_id)
$$;

CREATE FUNCTION private.custom_cond_explorer_in_lagos_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (p.user_id IN (SELECT c.user_id FROM private.custom_cities_v1(ARRAY(SELECT x.user_id FROM unnest(p_people) x)) c WHERE c.city ~* '\mlagos\M')) IS TRUE
$$;

-- A phone that allows pushes, and neither the main switch nor Mingla updates turned off.
CREATE FUNCTION private.custom_cond_explorer_push_on_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  -- can_send asks the database for one person at a time, so it comes last.
  WITH on_phone AS MATERIALIZED (SELECT DISTINCT p.user_id FROM unnest(p_people) p
     WHERE EXISTS (SELECT 1 FROM public.push_devices d WHERE d.app = 'consumer' AND d.user_id = p.user_id AND d.permission = 'granted' AND d.gone_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.notification_preferences n WHERE n.user_id = p.user_id AND n.push_enabled IS FALSE)),
  open AS MATERIALIZED (SELECT o.user_id FROM on_phone o WHERE public.can_send(o.user_id, 'custom_alert', 'push', NULL))
  SELECT p.id FROM unnest(p_people) p WHERE (p.user_id IN (SELECT open.user_id FROM open)) IS TRUE
$$;

CREATE FUNCTION private.custom_cond_explorer_no_ticket_for_it_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (EXISTS (SELECT 1 FROM private.custom_places x WHERE x.user_id = p.user_id AND x.event_id = p.event_id)) IS FALSE
$$;

CREATE FUNCTION private.custom_cond_explorer_next_7_days_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.id FROM private.custom_begins_v1(p_people) b WHERE b.begins <= b.due_at + interval '7 days'
$$;

CREATE FUNCTION private.custom_cond_explorer_still_has_tickets_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Counting what is left of an event reads its tickets, so each event is counted once.
  WITH open AS MATERIALIZED (
    SELECT e.id, e.event_type, e.rsvp_capacity FROM public.events e WHERE e.id = ANY (ARRAY(SELECT DISTINCT x.event_id FROM unnest(p_people) x))
       AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live') AND NOT e.bookings_closed),
  room AS MATERIALIZED (
    SELECT o.id, t.sale_end_at FROM open o CROSS JOIN LATERAL public.pg_public_ticket_types_remaining(o.id) l JOIN public.ticket_types t ON t.id = l.ticket_type_id
     WHERE o.event_type <> 'rsvp' AND (l.remaining IS NULL OR l.remaining > 0) AND NOT t.is_disabled AND t.available_online
    UNION ALL SELECT o.id, NULL FROM open o WHERE o.event_type = 'rsvp' AND (o.rsvp_capacity IS NULL OR o.rsvp_capacity >
       (SELECT count(*) + COALESCE(sum(r.plus_count), 0) FROM public.event_rsvps r WHERE r.event_id = o.id AND r.rsvp_status = 'going' AND r.approval_status <> 'denied')))
  SELECT p.id FROM unnest(p_people) p WHERE EXISTS (SELECT 1 FROM room r WHERE r.id = p.event_id AND (r.sale_end_at IS NULL OR r.sale_end_at > p.due_at))
$$;

CREATE FUNCTION private.custom_cond_explorer_first_ticket_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE EXISTS (SELECT 1 FROM public.orders me WHERE me.id = split_part(p.start_key, ':', 2)::uuid AND NOT EXISTS (SELECT 1 FROM public.orders o
           WHERE o.buyer_user_id = p.user_id AND o.payment_status IN ('paid', 'partial_refund', 'refunded') AND (o.confirmed_at, o.id) < (me.confirmed_at, me.id)))
$$;

CREATE FUNCTION private.custom_cond_explorer_bought_one_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (SELECT sum(GREATEST(t.admits_count, 1)) FROM public.tickets t WHERE t.order_id = split_part(p.start_key, ':', 2)::uuid
            AND t.status IN ('valid', 'used', 'transferred')) = 1
$$;

CREATE FUNCTION private.custom_cond_explorer_not_following_host_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.user_id = p.user_id AND f.brand_id = p.brand_id)
$$;

-- Nothing they were checked in to before it, by ticket or from a guest list.
CREATE FUNCTION private.custom_cond_explorer_first_event_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE NOT EXISTS (SELECT 1 FROM private.custom_ticket_people v WHERE v.holder_user_id = p.user_id AND v.person = p.user_id AND v.event_id <> p.event_id AND v.used_at < p.started_at)
     AND NOT EXISTS (SELECT 1 FROM private.custom_ticket_people v WHERE v.buyer_user_id = p.user_id AND v.person = p.user_id AND v.event_id <> p.event_id AND v.used_at < p.started_at)
     AND NOT EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.user_id = p.user_id AND r.event_id <> p.event_id AND r.checked_in_at < p.started_at)
$$;

CREATE FUNCTION private.custom_cond_explorer_no_ticket_from_them_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE (EXISTS (SELECT 1 FROM private.custom_places x JOIN public.events e ON e.id = x.event_id WHERE x.user_id = p.user_id AND e.brand_id = p.brand_id)) IS FALSE
$$;

CREATE FUNCTION private.custom_cond_explorer_host_event_live_v1(p_people public.custom_alert_people[])
RETURNS SETOF bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id FROM unnest(p_people) p
   WHERE EXISTS (SELECT 1 FROM private.custom_live_events e WHERE e.brand_id = p.brand_id AND e.visibility = 'public' AND e.until > p.due_at)
$$;

-- Used by the runner and the count -------------------------------------------------------------------

-- The rows a start function gives and when each is due. A name without its function has moved, and says so.
CREATE FUNCTION private.custom_alert_starts_v1(a public.custom_alerts, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz, due_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := format('private.custom_start_%s_v1', a.starts);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.custom_alert_lists_v1() l WHERE l.starts = a.starts AND l.app = a.app)
     OR to_regprocedure(v_name || '(timestamptz,timestamptz,text)') IS NULL THEN
    RAISE EXCEPTION 'custom_start_missing:%', a.starts USING ERRCODE = 'CA001';
  END IF;
  RETURN QUERY EXECUTE format($q$
    SELECT s.user_id, s.start_key, s.brand_id, s.event_id, s.started_at, CASE $3
        WHEN '1h' THEN s.started_at + interval '1 hour'
        WHEN '2d' THEN s.started_at + interval '2 days'
        WHEN '3d' THEN s.started_at + interval '3 days'
        WHEN '7d' THEN s.started_at + interval '7 days'
        -- The next morning is 9:00 AM where the person is.
        WHEN 'morning' THEN (SELECT (l.at::date + CASE WHEN l.at::time < time '09:00' THEN 0 ELSE 1 END + time '09:00') AT TIME ZONE z.zone
          FROM (SELECT public.host_moment_zone_v1((SELECT p.timezone FROM public.profiles p WHERE p.id = s.user_id),
                  (SELECT b.default_timezone FROM public.brands b WHERE b.id = s.brand_id), (SELECT e.timezone FROM public.events e WHERE e.id = s.event_id)) AS zone OFFSET 0) z
          CROSS JOIN LATERAL (SELECT s.started_at AT TIME ZONE z.zone AS at) l)
        -- now; and a wait before an event, whose start is already the moment it is due.
        ELSE s.started_at END
      FROM %s($1, $2, $3) s
     -- Conditions about a saved event, or opening it, leave out saved places and ideas.
     WHERE $4 OR s.event_id IS NOT NULL $q$, v_name)
    USING p_from, p_to, a.wait, a.starts <> 'saved' OR (cardinality(a.conditions) = 0 AND a.opens <> 'event');
END $$;

-- Why each of these people no longer fits at their due_at, or null when they do. One row for everyone who was asked about.
-- MINGLA-INVARIANT: I-4931-CUSTOM-ONE-RULE | issue #4931 | The runner asks this for one person, the count for everyone. Neither has a rule of its own.
CREATE FUNCTION private.custom_alert_why_not_v1(a public.custom_alerts, p_people public.custom_alert_people[])
RETURNS TABLE (id bigint, why text) LANGUAGE plpgsql STABLE ROWS 50000 SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_left public.custom_alert_people[];
  v_out bigint[];
  v_why text[];
  v_cond text;
  v_name text;
BEGIN
  SELECT array_agg(p) FILTER (WHERE x.why IS NULL), array_agg(p.id) FILTER (WHERE x.why IS NOT NULL), array_agg(x.why) FILTER (WHERE x.why IS NOT NULL)
    INTO v_left, v_out, v_why
    FROM unnest(p_people) p
    LEFT JOIN private.custom_begins_v1(p_people) b ON b.id = p.id
    CROSS JOIN LATERAL (SELECT CASE
      WHEN CASE a.app WHEN 'host' THEN EXISTS (SELECT 1 FROM public.creator_accounts c WHERE c.id = p.user_id AND c.deleted_at IS NOT NULL)
             ELSE EXISTS (SELECT 1 FROM public.profiles x WHERE x.id = p.user_id AND x.explorer_deleted_at IS NOT NULL) END THEN 'account_gone'
      WHEN p.brand_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p.brand_id AND b.deleted_at IS NULL) THEN 'gone'
      WHEN p.event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND e.deleted_at IS NULL AND e.status NOT IN ('cancelled', 'draft')) THEN 'gone'
      -- What started it may have been taken back.
      WHEN NOT CASE
        WHEN a.starts IN ('brand_followed', 'followed_host') THEN EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.id = split_part(p.start_key, ':', 2)::uuid)
        WHEN a.starts = 'saved' THEN EXISTS (SELECT 1 FROM public.saved_card s WHERE s.profile_id = p.user_id AND s.experience_id = split_part(p.start_key, ':', 2))
          OR EXISTS (SELECT 1 FROM public.saved_card s WHERE s.profile_id = p.user_id AND s.id = split_part(p.start_key, ':', 2)::uuid)
        WHEN a.starts = 'got_ticket' THEN EXISTS (SELECT 1 FROM public.orders o WHERE o.id = split_part(p.start_key, ':', 2)::uuid AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL)
        WHEN a.starts = 'no_new_event' THEN NOT EXISTS (SELECT 1 FROM public.events e JOIN public.events n ON n.brand_id = e.brand_id
          WHERE e.id = split_part(p.start_key, ':', 2)::uuid AND n.deleted_at IS NULL AND (n.published_at, n.id) > (e.published_at, e.id) AND n.published_at <= p.due_at)
        WHEN a.starts = 'event_coming_up' THEN EXISTS (SELECT 1 FROM public.event_dates d JOIN public.events e ON e.id = d.event_id
          WHERE d.id = split_part(p.start_key, ':', 2)::uuid AND d.status = 'active' AND (d.start_at AT TIME ZONE public.host_moment_zone_v1(d.timezone, e.timezone))::date::text = split_part(p.start_key, ':', 3))
        ELSE true END THEN 'gone'
      WHEN p.event_id IS NOT NULL AND a.starts <> 'checked_in' AND b.begins IS NULL AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p.event_id) THEN 'event_begun'
      END AS why OFFSET 0) x;
  RETURN QUERY SELECT o.id, o.why FROM unnest(v_out, v_why) o(id, why);

  FOREACH v_cond IN ARRAY a.conditions LOOP
    EXIT WHEN v_left IS NULL;
    v_name := format('private.custom_cond_%s_%s_v1', a.app, v_cond);
    IF NOT EXISTS (SELECT 1 FROM private.custom_alert_lists_v1() l WHERE l.starts = a.starts AND v_cond = ANY (l.conditions))
       OR to_regprocedure(v_name || '(public.custom_alert_people[])') IS NULL THEN
      RAISE EXCEPTION 'custom_condition_missing:%', v_cond USING ERRCODE = 'CA002';
    END IF;
    EXECUTE format('SELECT array_agg(p) FILTER (WHERE f.id IS NOT NULL), array_agg(p.id) FILTER (WHERE f.id IS NULL) FROM unnest($1) p LEFT JOIN %s($1) f(id) ON f.id = p.id', v_name)
      INTO v_left, v_out USING v_left;
    RETURN QUERY SELECT o.id, v_cond FROM unnest(v_out) o(id);
  END LOOP;
  RETURN QUERY SELECT p.id, NULL::text FROM unnest(v_left) p;
END $$;

-- The last 30 days: how many it started for, how many of those were due by now, and how many would have got it.
-- MINGLA-INVARIANT: I-4931-CUSTOM-COUNT-ANSWERS | issue #4931 | pgrst_pre_request gives this call 2.5 seconds, less than the 3 of every other Admin call. When they are up it answers with what it has and null for the rest, not with an error.
CREATE OR REPLACE FUNCTION public.admin_custom_alert_count_v1(p_alert jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.custom_alerts%ROWTYPE;
  r record;
  v_now timestamptz := now();
  v_people public.custom_alert_people[];
  v_happened integer;
  v_reached integer;
  v_fits integer := 0;
  v_user uuid;
  v_last timestamptz;
  v_goes timestamptz;
BEGIN
  PERFORM private.admin_push_only_v1();
  -- The words do not matter here; Admin counts before they are written.
  a.name := 'x'; a.sound := 'quiet'; a.state := 'draft'; a.how_often := 'once'; a.conditions := '{}';
  a := private.custom_alert_read_v1(a, p_alert - 'title' - 'body' - 'name');
  a.title := 'x'; a.body := 'x'; a.opens := COALESCE(a.opens, CASE a.app WHEN 'host' THEN 'home' ELSE 'explore' END);
  a := private.custom_alert_valid_v1(a);

  BEGIN
    SELECT count(*), count(*) FILTER (WHERE s.due_at <= v_now),
           array_agg(ROW(s.n, NULL, s.user_id, s.start_key, s.brand_id, s.event_id, s.started_at, s.due_at, NULL, NULL, NULL, NULL, NULL)::public.custom_alert_people) FILTER (WHERE s.due_at <= v_now)
      INTO v_happened, v_reached, v_people
      FROM (SELECT row_number() OVER () AS n, x.* FROM private.custom_alert_starts_v1(a, v_now - interval '30 days', v_now) x) s;
    FOR r IN SELECT p.user_id, p.due_at FROM unnest(v_people) p
              WHERE (p.id IN (SELECT w.id FROM private.custom_alert_why_not_v1(a, v_people) w WHERE w.why IS NULL)) IS TRUE
              ORDER BY p.user_id, p.due_at, p.start_key
    LOOP
      IF v_user IS DISTINCT FROM r.user_id THEN v_user := r.user_id; v_last := NULL; END IF;
      -- One a day, and nothing goes more than three days late.
      v_goes := GREATEST(r.due_at, v_last + interval '24 hours');
      CONTINUE WHEN v_last IS NOT NULL AND (a.how_often = 'once' OR (a.how_often = 'weekly' AND r.due_at < v_last + interval '7 days') OR v_goes > r.due_at + interval '3 days');
      v_fits := v_fits + 1; v_last := v_goes;
    END LOOP;
  EXCEPTION WHEN query_canceled THEN
    RETURN jsonb_build_object('happened', v_happened, 'reached', v_reached, 'fits', NULL, 'people_per_day', NULL);
  END;
  -- A start from the last few days is still waiting, so those days do not count.
  RETURN jsonb_build_object('happened', v_happened, 'reached', v_reached, 'fits', v_fits,
    'people_per_day', round(v_fits::numeric / (30 - CASE WHEN a.wait ~ '^[237]d$' THEN left(a.wait, 1)::integer WHEN a.wait = 'morning' THEN 1 ELSE 0 END), 1));
END $$;

-- The rest changes in a few places each. The migration stops if the words it replaces are not there exactly once.
CREATE FUNCTION pg_temp.issue_4931_swap(p_function regprocedure, VARIADIC p_words text[]) RETURNS void LANGUAGE plpgsql AS $swap$
DECLARE v_def text := pg_get_functiondef(p_function); i integer;
BEGIN
  FOR i IN 1 .. cardinality(p_words) / 2 LOOP
    IF length(v_def) - length(replace(v_def, p_words[2 * i - 1], '')) IS DISTINCT FROM length(p_words[2 * i - 1]) THEN
      RAISE EXCEPTION '#4931: % changed since this was written, near: %', p_function, left(p_words[2 * i - 1], 80);
    END IF;
    v_def := replace(v_def, p_words[2 * i - 1], p_words[2 * i]);
  END LOOP;
  EXECUTE v_def;
END $swap$;

SELECT pg_temp.issue_4931_swap('private.custom_alert_details_v1(public.custom_alerts,public.custom_alert_people,timestamptz)',
  $w$COALESCE(private.custom_person_city_v1(p.user_id), '')$w$,
  $w$COALESCE((SELECT c.city FROM private.custom_cities_v1(ARRAY[p.user_id]) c), '')$w$,
  $w$private.custom_event_begins_v1(p, p_at)$w$,
  $w$(SELECT x.begins FROM private.custom_begins_v1(ARRAY[jsonb_populate_record(p, jsonb_build_object('due_at', p_at))]) x)$w$);

SELECT pg_temp.issue_4931_swap('private.custom_alert_person_v1(bigint,timestamptz)',
  $w$  a public.custom_alerts%ROWTYPE;
$w$, $w$  a public.custom_alerts%ROWTYPE;
  v_asked public.custom_alert_people%ROWTYPE;
$w$,
  $w$    v_reason := private.custom_alert_why_not_v1(a, p, p_now);
$w$, $w$    -- As it is now, not as it was when they became due.
    v_asked := p; v_asked.due_at := p_now;
    SELECT w.why INTO STRICT v_reason FROM private.custom_alert_why_not_v1(a, ARRAY[v_asked]) w;
$w$);

-- MINGLA-INVARIANT: I-4931-CUSTOM-NOBODY-WAITS | issue #4931 | The tick runs after the pushes are committed, in a statement limited to 10 seconds. It starts nothing new after 8, so what the limit stops had 2 seconds at the least and counts as a failure of that alert. One that failed goes last.
SELECT pg_temp.issue_4931_swap('private.custom_alerts_tick_v1(timestamptz)',
  $w$interval '10 seconds'$w$, $w$interval '8 seconds'$w$,
  $w$ORDER BY x.looked_until NULLS FIRST, x.id LIMIT 50$w$, $w$ORDER BY x.failures, x.looked_until NULLS FIRST, x.id LIMIT 50$w$,
  $w$s.started_at, d.due, d.due
$w$, $w$s.started_at, s.due_at, s.due_at
$w$,
  $w$ s
        CROSS JOIN LATERAL (SELECT private.custom_alert_due_v1(a.wait, s.started_at, s.user_id, s.brand_id, s.event_id) AS due) d
$w$, $w$ s
$w$,
  $w$    EXCEPTION WHEN OTHERS THEN
      v_bad := v_bad || jsonb_build_object(a.id::text,$w$, $w$    EXCEPTION WHEN OTHERS OR query_canceled THEN
      -- The limit ends one query, once. After it nothing else may start.
      IF SQLSTATE = '57014' THEN v_stop := '-infinity'; END IF;
      v_bad := v_bad || jsonb_build_object(a.id::text,$w$,
  $w$    EXCEPTION WHEN OTHERS THEN
      v_bad := v_bad || jsonb_build_object(r.alert_id::text,$w$, $w$    EXCEPTION WHEN OTHERS OR query_canceled THEN
      IF SQLSTATE = '57014' THEN v_stop := '-infinity'; END IF;
      v_bad := v_bad || jsonb_build_object(r.alert_id::text,$w$);

-- The second half of the minute job. An error here fails the run, where it is seen; the pushes have gone.
CREATE FUNCTION private.custom_alerts_minute_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb := private.custom_alerts_tick_v1(now());
BEGIN
  -- The news lane was started before these were found. A second start sends no faster: the pace is kept in the database.
  IF (v->>'sent')::integer > 0 THEN PERFORM private.push_news_kick_v1(); END IF;
  RETURN v;
END $$;

SELECT pg_temp.issue_4931_swap('public.issue_4383_fire_due_communications()',
  $w$  -- The alerts the team builds (#4931).
  BEGIN
    PERFORM private.custom_alerts_tick_v1(now());
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'custom alerts failed (%): %', SQLSTATE, left(SQLERRM, 200);
  END;

$w$, '');

DO $job$
BEGIN
  -- A run of its own words, like issue_4943_minutely_kickers, needs the job to come in as a client.
  IF current_setting('cron.use_background_workers', true) IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION '#4931: needs cron.use_background_workers = off, found %', COALESCE(current_setting('cron.use_background_workers', true), '<unset>');
  END IF;
  -- The pushes leave at COMMIT. The limit counts for each statement after it, and the connection closes with the run.
  PERFORM cron.alter_job(j.jobid, command := 'BEGIN; SELECT public.issue_4383_fire_due_communications(); COMMIT; SET statement_timeout = ''10s''; SELECT private.custom_alerts_minute_v1();')
     FROM cron.job j WHERE j.jobname = 'issue_4383_communications_due';
  IF NOT FOUND THEN RAISE EXCEPTION '#4931: the job issue_4383_communications_due is not there'; END IF;
END $job$;

-- Less for the count, so that it can still answer when its time is up.
SELECT pg_temp.issue_4931_swap('public.pgrst_pre_request()',
  $w$    PERFORM pg_catalog.set_config('statement_timeout', '3s', true);
$w$, $w$    PERFORM pg_catalog.set_config('statement_timeout', '3s', true);
    IF v_path = '/rpc/admin_custom_alert_count_v1' THEN PERFORM pg_catalog.set_config('statement_timeout', '2500ms', true); END IF;
$w$);

DO $access$
DECLARE f regprocedure; v_missing text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'custom\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  REVOKE ALL ON private.custom_places, private.custom_live_events, private.custom_ticket_people FROM PUBLIC, anon, authenticated, service_role;
  -- A name on the list without its function would only show when someone uses it.
  SELECT string_agg(x.f, ', ') INTO v_missing FROM (
    SELECT format('private.custom_start_%s_v1(timestamptz,timestamptz,text)', l.starts) AS f FROM private.custom_alert_lists_v1() l
    UNION SELECT format('private.custom_cond_%s_%s_v1(public.custom_alert_people[])', l.app, c) FROM private.custom_alert_lists_v1() l, unnest(l.conditions) c) x
   WHERE to_regprocedure(x.f) IS NULL;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION '#4931: no function for %', v_missing; END IF;
END $access$;

COMMIT;
