-- #4931: what a custom alert can start on, and what it can check. The runner comes in the next migration.
--
-- Each start and each condition is one named function that only reads. Nobody can type a query: the names
-- come from the one list in private.custom_alert_lists_v1(), which also says which details the words may
-- use and whether the start has an event or a host to open.
--
--   private.custom_start_<name>_v1(from, to, wait)      who it happened to, after `from` and up to `to`
--   private.custom_cond_<app>_<name>_v1(person, at)     true when the person still fits
--
-- What is about a day (an event in the next 7 days) is measured from `at`. Everything else reads the data
-- as it is now.
--
-- Down path: drop the functions below (private.custom_*). Nothing else uses them once 20290321084931 is undone.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- MINGLA-INVARIANT: I-4931-CUSTOM-LISTS | issue #4931 | The one list of starts, conditions and details. Every name in it has its function, and the runner calls nothing that is not in it.
CREATE FUNCTION private.custom_alert_lists_v1()
RETURNS TABLE (starts text, app text, conditions text[], details jsonb, has_event boolean, has_host boolean)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- The samples are what "Test to me" shows, the same as on the Admin screen.
  VALUES
    ('brand_created', 'host', ARRAY['no_event_live', 'no_bank', 'website_unfinished', 'in_lagos'],
      '{"host": "Ada", "brand": "Lantern Room"}'::jsonb, false, false),
    ('event_live', 'host', ARRAY['no_ticket_or_rsvp', 'no_cover', 'first_event', 'next_7_days'],
      '{"host": "Ada", "brand": "Lantern Room", "event": "Supper Club", "date": "Sat 9 Jan"}', true, false),
    ('event_coming_up', 'host', ARRAY['under_half_sold', 'nobody_on_door', 'first_event'],
      '{"host": "Ada", "brand": "Lantern Room", "event": "Supper Club", "date": "Sat 9 Jan"}', true, false),
    ('brand_followed', 'host', ARRAY['follower_10_50_100', 'no_event_live'],
      '{"host": "Ada", "brand": "Lantern Room", "followers": "50"}', false, false),
    ('no_new_event', 'host', ARRAY['sold_before', 'followers_20'],
      '{"host": "Ada", "brand": "Lantern Room"}', false, false),
    ('joined', 'explorer', ARRAY['no_ticket', 'follows_nobody', 'in_lagos', 'push_on'],
      '{"name": "Tobi", "city": "Lagos"}', false, false),
    ('saved', 'explorer', ARRAY['no_ticket_for_it', 'next_7_days', 'still_has_tickets'],
      '{"name": "Tobi", "event": "Supper Club"}', true, false),
    ('got_ticket', 'explorer', ARRAY['first_ticket', 'bought_one', 'not_following_host'],
      '{"name": "Tobi", "event": "Supper Club", "date": "Sat 9 Jan", "host": "Lantern Room"}', true, true),
    ('checked_in', 'explorer', ARRAY['not_following_host', 'first_event'],
      '{"name": "Tobi", "event": "Supper Club", "host": "Lantern Room"}', true, true),
    ('followed_host', 'explorer', ARRAY['no_ticket_from_them', 'host_event_live'],
      '{"name": "Tobi", "host": "Lantern Room"}', false, true)
$$;

-- Shared by the rules ------------------------------------------------------------------------------

-- A ticket or a place on the guest list: for one event, for one brand's events, or at all.
CREATE FUNCTION private.custom_has_place_v1(p_user uuid, p_event uuid, p_brand uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                  WHERE o.buyer_user_id = p_user AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL
                    AND (p_event IS NULL OR o.event_id = p_event) AND (p_brand IS NULL OR e.brand_id = p_brand))
      OR EXISTS (SELECT 1 FROM public.tickets t JOIN public.events e ON e.id = t.event_id
                  WHERE t.holder_user_id = p_user AND t.status IN ('valid', 'used', 'transferred')
                    AND (p_event IS NULL OR t.event_id = p_event) AND (p_brand IS NULL OR e.brand_id = p_brand))
      OR EXISTS (SELECT 1 FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id
                  WHERE r.user_id = p_user AND r.rsvp_status = 'going' AND r.approval_status <> 'denied'
                    AND (p_event IS NULL OR r.event_id = p_event) AND (p_brand IS NULL OR e.brand_id = p_brand))
$$;

-- An event people can still go to. For guests it must be one a stranger can find.
CREATE FUNCTION private.custom_brand_live_v1(p_brand uuid, p_public boolean, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.events e
    WHERE e.brand_id = p_brand AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live') AND e.published_at IS NOT NULL
      AND (NOT p_public OR e.visibility = 'public')
      AND (EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND d.status = 'active' AND d.end_at > p_at)
        OR NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id)))
$$;

-- When the event this is about begins: the date in the start itself, or the next one. Null: no date is left.
CREATE FUNCTION private.custom_event_begins_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT min(d.start_at) FROM public.event_dates d
   WHERE d.event_id = p.event_id AND d.status = 'active' AND d.start_at > p_at
     AND (p.start_key NOT LIKE 'event_coming_up:%' OR d.id::text = split_part(p.start_key, ':', 2))
     -- A ticket for one day of several is about that day.
     AND (p.start_key NOT LIKE 'got_ticket:%' OR NOT EXISTS (SELECT 1 FROM public.orders o
           WHERE o.id::text = split_part(p.start_key, ':', 2) AND o.event_date_id <> d.id))
$$;

-- 9:00 AM where the event is, so many days before it. Null when that is not a wait before an event.
CREATE FUNCTION private.custom_before_v1(p_start timestamptz, p_zone text, p_wait text)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ((p_start AT TIME ZONE p_zone)::date - substring(p_wait FROM '^before_(\d+)d$')::integer + time '09:00') AT TIME ZONE p_zone
$$;

-- Starts for hosts. The person is the brand's owner ------------------------------------------------

CREATE FUNCTION private.custom_start_brand_created_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.account_id, 'brand_created:' || b.id, b.id, NULL::uuid, b.created_at
    FROM public.brands b JOIN auth.users u ON u.id = b.account_id
   WHERE b.created_at > p_from AND b.created_at <= p_to AND b.deleted_at IS NULL
$$;

CREATE FUNCTION private.custom_start_event_live_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.account_id, 'event_live:' || e.id, b.id, e.id, e.published_at
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL JOIN auth.users u ON u.id = b.account_id
   WHERE e.published_at > p_from AND e.published_at <= p_to AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
$$;

-- It starts at the moment it is due. The day is in the key, so an event that moves gets its own reminder.
CREATE FUNCTION private.custom_start_event_coming_up_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.account_id, 'event_coming_up:' || d.id || ':' || (d.start_at AT TIME ZONE z.zone)::date, b.id, e.id, x.due
    FROM public.event_dates d
    JOIN public.events e ON e.id = d.event_id AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live')
    JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL JOIN auth.users u ON u.id = b.account_id
    CROSS JOIN LATERAL (SELECT public.host_moment_zone_v1(d.timezone, e.timezone) AS zone) z
    CROSS JOIN LATERAL (SELECT private.custom_before_v1(d.start_at, z.zone, p_wait) AS due) x
   WHERE d.start_at > p_from + make_interval(days => substring(p_wait FROM '\d+')::integer) - interval '11 hours'
     AND d.start_at <= p_to + make_interval(days => substring(p_wait FROM '\d+')::integer) + interval '17 hours'
     AND d.status = 'active' AND x.due > p_from AND x.due <= p_to
     -- Published after that moment had passed: it is too late to say it.
     AND e.published_at <= x.due
$$;

CREATE FUNCTION private.custom_start_brand_followed_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.account_id, 'brand_followed:' || f.id, b.id, NULL::uuid, f.created_at
    FROM public.brand_follows f JOIN public.brands b ON b.id = f.brand_id AND b.deleted_at IS NULL JOIN auth.users u ON u.id = b.account_id
   WHERE f.created_at > p_from AND f.created_at <= p_to AND f.user_id <> b.account_id
$$;

CREATE FUNCTION private.custom_start_no_new_event_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT b.account_id, 'no_new_event:' || e.id, b.id, NULL::uuid, e.published_at + interval '30 days'
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id AND b.deleted_at IS NULL JOIN auth.users u ON u.id = b.account_id
   WHERE e.published_at > p_from - interval '30 days' AND e.published_at <= p_to - interval '30 days' AND e.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.events n WHERE n.brand_id = e.brand_id AND n.deleted_at IS NULL
                       AND (n.published_at, n.id) > (e.published_at, e.id) AND n.published_at <= e.published_at + interval '30 days')
$$;

-- Starts for explorers -----------------------------------------------------------------------------

CREATE FUNCTION private.custom_start_joined_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p.id, 'joined:' || p.id, NULL::uuid, NULL::uuid, p.created_at
    FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.created_at > p_from AND p.created_at <= p_to AND p.explorer_deleted_at IS NULL
     AND NOT COALESCE(p.is_seed, false) AND NOT public.admin_account_is_internal(p.id)
$$;

CREATE FUNCTION private.custom_start_saved_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  -- A place or an idea has no event.
  SELECT s.profile_id, 'saved:' || COALESCE(e.id, s.id), e.brand_id, e.id, s.created_at
    FROM public.saved_card s JOIN auth.users u ON u.id = s.profile_id
    LEFT JOIN public.events e ON e.id = CASE WHEN s.experience_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN s.experience_id::uuid END
   WHERE s.created_at > p_from AND s.created_at <= p_to
$$;

CREATE FUNCTION private.custom_start_got_ticket_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o.buyer_user_id, 'got_ticket:' || o.id, e.brand_id, e.id, o.confirmed_at
    FROM public.orders o JOIN public.events e ON e.id = o.event_id JOIN auth.users u ON u.id = o.buyer_user_id
   WHERE o.confirmed_at > p_from AND o.confirmed_at <= p_to AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL
$$;

-- Whose ticket it is: the person holding it, or the buyer while it was not sent on to someone else.
CREATE FUNCTION private.custom_ticket_person_v1(t public.tickets, p_buyer uuid)
RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN t.holder_user_id IS NOT NULL THEN t.holder_user_id WHEN t.transfer_state = 'none' THEN p_buyer END
$$;

CREATE FUNCTION private.custom_start_checked_in_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Four tickets scanned at one door are one start, at the first of them.
  SELECT x.person, 'checked_in:' || x.event_id, e.brand_id, e.id, min(x.used_at)
    FROM (SELECT private.custom_ticket_person_v1(t, o.buyer_user_id) AS person, t.event_id, t.used_at
            FROM public.tickets t JOIN public.orders o ON o.id = t.order_id
           WHERE t.used_at > p_from AND t.used_at <= p_to AND t.status = 'used') x
    JOIN public.events e ON e.id = x.event_id JOIN auth.users u ON u.id = x.person
   WHERE NOT EXISTS (SELECT 1 FROM public.tickets t JOIN public.orders o ON o.id = t.order_id
                      WHERE t.event_id = x.event_id AND t.used_at <= p_from AND private.custom_ticket_person_v1(t, o.buyer_user_id) = x.person)
   GROUP BY x.person, x.event_id, e.brand_id, e.id
$$;

CREATE FUNCTION private.custom_start_followed_host_v1(p_from timestamptz, p_to timestamptz, p_wait text)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT f.user_id, 'followed_host:' || f.id, b.id, NULL::uuid, f.created_at
    FROM public.brand_follows f JOIN public.brands b ON b.id = f.brand_id AND b.deleted_at IS NULL JOIN auth.users u ON u.id = f.user_id
   WHERE f.created_at > p_from AND f.created_at <= p_to
$$;

-- Conditions for hosts -----------------------------------------------------------------------------

CREATE FUNCTION private.custom_cond_host_no_event_live_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NOT private.custom_brand_live_v1(p.brand_id, false, p_at) $$;

CREATE FUNCTION private.custom_cond_host_no_bank_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.stripe_connect_accounts s WHERE s.brand_id = p.brand_id AND s.detached_at IS NULL AND s.payouts_enabled)
     AND NOT EXISTS (SELECT 1 FROM public.brand_paystack_recipients r WHERE r.brand_id = p.brand_id AND r.is_active)
$$;

CREATE FUNCTION private.custom_cond_host_website_unfinished_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.brand_sites s WHERE s.brand_id = p.brand_id AND s.last_successful_publication_id IS NOT NULL)
$$;

-- The brand's own city, or that of an event it has put on. Not the Lagos in Portugal.
CREATE FUNCTION private.custom_cond_host_in_lagos_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p.brand_id AND b.city ~* '\mlagos\M' AND upper(COALESCE(b.country_code, 'NG')) = 'NG')
      OR EXISTS (SELECT 1 FROM public.events e WHERE e.brand_id = p.brand_id AND e.deleted_at IS NULL AND e.published_at IS NOT NULL
                   AND e.city ~* '\mlagos\M' AND e.timezone NOT IN ('Europe/Lisbon', 'Portugal'))
$$;

CREATE FUNCTION private.custom_cond_host_no_ticket_or_rsvp_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.event_id = p.event_id AND t.status IN ('valid', 'used', 'transferred'))
     AND NOT EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.event_id = p.event_id AND r.rsvp_status = 'going' AND r.approval_status <> 'denied')
$$;

CREATE FUNCTION private.custom_cond_host_no_cover_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND NULLIF(btrim(e.cover_media_url), '') IS NULL)
$$;

CREATE FUNCTION private.custom_cond_host_first_event_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND NOT EXISTS (SELECT 1 FROM public.events o
    WHERE o.brand_id = e.brand_id AND o.id <> e.id AND o.deleted_at IS NULL AND o.published_at < e.published_at))
$$;

CREATE FUNCTION private.custom_cond_host_next_7_days_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(private.custom_event_begins_v1(p, p_at) <= p_at + interval '7 days', false)
$$;

-- No limit on places means there is no half to fall short of. An event that sells each day apart is
-- measured on the day this is about.
CREATE FUNCTION private.custom_cond_host_under_half_sold_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(CASE
    WHEN e.event_type = 'rsvp' THEN
      (SELECT count(*) + COALESCE(sum(r.plus_count), 0) FROM public.event_rsvps r
        WHERE r.event_id = e.id AND r.rsvp_status = 'going' AND r.approval_status = 'approved') * 2 < e.rsvp_capacity
    WHEN e.capacity_scope = 'total' THEN x.sold * 2 < x.places
    ELSE (SELECT n.sold FROM public.host_moment_date_numbers_v1(e.id, split_part(p.start_key, ':', 2)::uuid) n) * 2 < x.places END, false)
    FROM public.events e CROSS JOIN LATERAL (
      SELECT CASE WHEN bool_or(t.is_unlimited OR t.quantity_total IS NULL) THEN NULL ELSE sum(t.quantity_total) END AS places,
             COALESCE(sum((SELECT count(*) FROM public.tickets k WHERE k.ticket_type_id = t.id AND k.status IN ('valid', 'used', 'transferred') AND NOT k.outside_capacity)), 0) AS sold
        FROM public.ticket_types t WHERE t.event_id = e.id AND t.deleted_at IS NULL AND NOT t.is_disabled) x
   WHERE e.id = p.event_id
$$;

CREATE FUNCTION private.custom_cond_host_nobody_on_door_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.host_moment_door_people_v1(p.brand_id, p.event_id))
$$;

-- This follow was the 10th, 50th or 100th.
CREATE FUNCTION private.custom_cond_host_follower_10_50_100_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (SELECT count(*) FROM public.brand_follows f JOIN public.brand_follows me ON me.id::text = split_part(p.start_key, ':', 2)
           WHERE f.brand_id = p.brand_id AND (f.created_at, f.id) <= (me.created_at, me.id)) IN (10, 50, 100)
$$;

CREATE FUNCTION private.custom_cond_host_sold_before_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
    WHERE e.brand_id = p.brand_id AND o.payment_status IN ('paid', 'partial_refund') AND o.total_cents > 0)
$$;

CREATE FUNCTION private.custom_cond_host_followers_20_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (SELECT count(*) FROM public.brand_follows f WHERE f.brand_id = p.brand_id) >= 20
$$;

-- Conditions for explorers -------------------------------------------------------------------------

CREATE FUNCTION private.custom_cond_explorer_no_ticket_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NOT private.custom_has_place_v1(p.user_id, NULL, NULL) $$;

CREATE FUNCTION private.custom_cond_explorer_follows_nobody_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.user_id = p.user_id)
$$;

-- The live city the person is in, read the way the save reminder reads it.
CREATE FUNCTION private.custom_person_city_v1(p_user uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.name FROM (SELECT 1) one
    LEFT JOIN public.preferences pr ON pr.profile_id = p_user
    LEFT JOIN public.user_map_settings ms ON ms.user_id = p_user
    CROSS JOIN LATERAL (SELECT (pr.use_gps_location IS FALSE OR ms.approximate_lat IS NULL OR ms.approximate_lng IS NULL)
                                AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL AS chosen) x
    JOIN public.seeding_cities c ON c.id = public.explorer_live_city_for_point(
      CASE WHEN x.chosen THEN pr.custom_lat ELSE ms.approximate_lat END, CASE WHEN x.chosen THEN pr.custom_lng ELSE ms.approximate_lng END)
$$;

CREATE FUNCTION private.custom_cond_explorer_in_lagos_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT COALESCE(private.custom_person_city_v1(p.user_id) ~* '\mlagos\M', false) $$;

-- A phone that allows pushes, and neither the main switch nor Mingla updates turned off.
CREATE FUNCTION private.custom_cond_explorer_push_on_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.push_devices d WHERE d.app = 'consumer' AND d.user_id = p.user_id AND d.permission = 'granted' AND d.gone_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.notification_preferences n WHERE n.user_id = p.user_id AND n.push_enabled IS FALSE)
     AND public.can_send(p.user_id, 'custom_alert', 'push', NULL)
$$;

CREATE FUNCTION private.custom_cond_explorer_no_ticket_for_it_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NOT private.custom_has_place_v1(p.user_id, p.event_id, NULL) $$;

CREATE FUNCTION private.custom_cond_explorer_next_7_days_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(private.custom_event_begins_v1(p, p_at) <= p_at + interval '7 days', false)
$$;

CREATE FUNCTION private.custom_cond_explorer_still_has_tickets_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND e.deleted_at IS NULL AND e.status IN ('scheduled', 'live') AND NOT e.bookings_closed
    AND CASE WHEN e.event_type = 'rsvp' THEN e.rsvp_capacity IS NULL OR e.rsvp_capacity >
          (SELECT count(*) + COALESCE(sum(r.plus_count), 0) FROM public.event_rsvps r WHERE r.event_id = e.id AND r.rsvp_status = 'going' AND r.approval_status <> 'denied')
        ELSE EXISTS (SELECT 1 FROM public.pg_public_ticket_types_remaining(e.id) l JOIN public.ticket_types t ON t.id = l.ticket_type_id
          WHERE (l.remaining IS NULL OR l.remaining > 0) AND NOT t.is_disabled AND t.available_online AND (t.sale_end_at IS NULL OR t.sale_end_at > p_at)) END)
$$;

CREATE FUNCTION private.custom_cond_explorer_first_ticket_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.orders me WHERE me.id::text = split_part(p.start_key, ':', 2) AND NOT EXISTS (SELECT 1 FROM public.orders o
    WHERE o.buyer_user_id = p.user_id AND o.payment_status IN ('paid', 'partial_refund', 'refunded') AND (o.confirmed_at, o.id) < (me.confirmed_at, me.id)))
$$;

CREATE FUNCTION private.custom_cond_explorer_bought_one_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE((SELECT sum(GREATEST(t.admits_count, 1)) FROM public.tickets t WHERE t.order_id = split_part(p.start_key, ':', 2)::uuid
                    AND t.status IN ('valid', 'used', 'transferred')) = 1, false)
$$;

CREATE FUNCTION private.custom_cond_explorer_not_following_host_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.user_id = p.user_id AND f.brand_id = p.brand_id)
$$;

-- Nothing they were checked in to before it, by ticket or from a guest list.
CREATE FUNCTION private.custom_cond_explorer_first_event_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.tickets t JOIN public.orders o ON o.id = t.order_id
                      WHERE (t.holder_user_id = p.user_id OR o.buyer_user_id = p.user_id) AND private.custom_ticket_person_v1(t, o.buyer_user_id) = p.user_id
                        AND t.event_id <> p.event_id AND t.used_at < p.started_at)
     AND NOT EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.user_id = p.user_id AND r.event_id <> p.event_id AND r.checked_in_at < p.started_at)
$$;

CREATE FUNCTION private.custom_cond_explorer_no_ticket_from_them_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NOT private.custom_has_place_v1(p.user_id, NULL, p.brand_id) $$;

CREATE FUNCTION private.custom_cond_explorer_host_event_live_v1(p public.custom_alert_people, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT private.custom_brand_live_v1(p.brand_id, true, p_at) $$;

DO $access$
DECLARE f regprocedure; v_missing text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'custom\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  -- A name on the list without its function would only show when someone uses it.
  SELECT string_agg(x.f, ', ') INTO v_missing FROM (
    SELECT format('private.custom_start_%s_v1(timestamptz,timestamptz,text)', l.starts) AS f FROM private.custom_alert_lists_v1() l
    UNION SELECT format('private.custom_cond_%s_%s_v1(public.custom_alert_people,timestamptz)', l.app, c) FROM private.custom_alert_lists_v1() l, unnest(l.conditions) c) x
   WHERE to_regprocedure(x.f) IS NULL;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION '#4931: no function for %', v_missing; END IF;
END $access$;

COMMIT;
