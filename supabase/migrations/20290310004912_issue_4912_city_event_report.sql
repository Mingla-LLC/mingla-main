-- Issue #4912, bundle B: Admin can read Explorer's numbers by city and by event
-- (Work card 63330: "views, saves, 'I'm going' and sign-ups by city and event").
--
-- Why a stored report and not a live read: a signed-in call to /rpc/admin_*
-- is cancelled after 3 s (#4423, pgrst_pre_request), and this report scans
-- people and activity tables that have no window index. So, like the Data room
-- (#4130), a daily job computes the report and the Admin read only returns
-- the stored row. The read never touches the activity tables. Unlike the Data
-- room it has no live fallback (that is the read this design avoids): with no
-- row yet it answers no_snapshot, and a row older than 36 hours is marked stale.
--
-- Why the database and not PostHog: the city-carrying PostHog events (#4913)
-- reach phones only with a release, and these tables already hold the answer
-- for everyone, including people who installed before that release.
--
-- What the numbers mean (the Admin page says the same, in words):
--   The period is the last 7, 30 or 90 full UTC days, ending at the most
--   recent midnight UTC. A row at the start is in; a row at the end is out.
--   People are real people: admin_people_classified() without 'internal'
--   (no staff, test or seed accounts), the Data room's rule. Every real
--   account counts, a host who never opened Explorer included.
--
--   BY CITY (the person's city, never the event's):
--     A person's point is the city they chose (preferences.custom_lat/lng,
--     written by onboarding's picker and by a city ad link) when they turned
--     GPS off; else their last approximate location
--     (user_map_settings.approximate_lat/lng); else a chosen point if any.
--     Their city is explorer_live_city_for_point(point): the live city whose
--     bounds hold it, nearest centre first. A point outside every live city
--     is "elsewhere"; no point at all is "unknown".
--     signups     people whose account was made in the period
--     onboarded   of those, who finished onboarding
--     activated   of those, who have person_journey.activated_at (#4913)
--     cardViews   deck cards swiped in the period (engagement_metrics
--                 seen_deck or saved, one row per card: stop rows left out);
--                 place and curated cards only, event cards are not recorded
--     viewers     people who swiped at least one
--     saves       cards a person saved for themselves in the period and still
--                 has saved (saved_card). Saves a group confirms on a shared
--                 board (board_saved_cards) are not counted: one board save
--                 belongs to the group, and how to credit it to a person and
--                 a city is a product decision still open on #4912
--     savers      people with at least one
--     rsvps       "going" RSVPs made in the period, not denied by the host
--     tickets     tickets made in the period on paid or partly refunded
--                 orders that are still valid, used or transferred, counted
--                 for the holder: their account, else the account known by
--                 the holder's or attendee's email (profile or sign-in), and
--                 the buyer (account, else email) only when the ticket names
--                 nobody (the People rule, #4226)
--
--   BY EVENT (events, RSVP events, experiences and trips; deleted ones out):
--     views           page views on the web plus opens in Explorer, from the
--                     anonymous daily counts (offering_engagement_daily).
--                     Their day is the host's local day, which is why the job
--                     runs at 12:35 UTC (see the job, below). viewsSince is
--                     when counting began (#4037); viewsComplete is false
--                     when the period starts before it
--     appImpressions  people shown the card in Explorer, each counted once
--                     per host-local day (not every time it was shown)
--     saves, rsvps, tickets as above, for this event. RSVPs and tickets
--                     include guests with no account; staff, test and seed
--                     accounts are left out here too, and so is a guest
--                     whose email is theirs or matches the test email rule.
--                     A ticket is judged by its holder, not its buyer
--     cityId, city    the live city holding the event's city point
--                     (events.city_geo), by the same rule as people; with no
--                     point, the one live city of the same name; else no
--                     cityId and the event's own city text
--   Only events with a number above zero are listed, at most 500.
--   Sign-ups by event are not here: nothing records which event a sign-up
--   came from.
--
-- Objects: one table (aggregates only, no person), four functions, three
-- daily jobs (one per period) and their three scheduled-job registry rows. Every function is plpgsql, so nothing is bound at CREATE time and a
-- replay that skips an earlier migration still loads this file.
-- Re-runnable: IF NOT EXISTS, CREATE OR REPLACE, and the job is replaced.
--
-- After applying, run once so the page has numbers before the next job:
--   SELECT public.explorer_report_refresh();
-- If that is cancelled by a statement timeout, run one period at a time
-- (explorer_report_refresh(7), then 30, then 90) or leave it: the daily jobs
-- write the first report, and until then the page says so.
--
-- Invariant (declared in the pg17 test): I-4912-EXPLORER-REPORT-SNAPSHOT.

BEGIN;

--------------------------------------------------------------------------------
-- 1. The snapshot table.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.explorer_report_snapshot (
  snapshot_date date        NOT NULL,
  period_days   smallint    NOT NULL CHECK (period_days IN (7, 30, 90)),
  payload       jsonb       NOT NULL,
  computed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_date, period_days)
);
COMMENT ON TABLE public.explorer_report_snapshot IS
  'Issue #4912: Explorer numbers by city and by event, one row per UTC day and period (7, 30, 90 days), written daily by explorer_report_refresh. Aggregates only. Read through admin_explorer_report.';

-- No policies: nobody reads or writes this table from the browser.
ALTER TABLE public.explorer_report_snapshot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.explorer_report_snapshot FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.explorer_report_snapshot TO service_role;

--------------------------------------------------------------------------------
-- 2. Which live city holds a point. ONE rule, shared with Explorer:
--    check-launch-city's resolveLaunchCity (supabase/functions/check-launch-city/
--    index.ts): live cities only, bounds inclusive, nearest centre first, then
--    the lower id. The two are held together by shared vectors
--    (__tests__/issue_4912_launch_city_parity.structural.test.ts).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_live_city_for_point(p_lat double precision, p_lng double precision)
RETURNS uuid
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF p_lat IS NULL OR p_lng IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT c.id INTO v_id
    FROM public.seeding_cities c
   WHERE c.is_live_for_consumers
     AND c.bbox_sw_lat <= p_lat AND c.bbox_ne_lat >= p_lat
     AND c.bbox_sw_lng <= p_lng AND c.bbox_ne_lng >= p_lng
   ORDER BY (c.center_lat - p_lat) * (c.center_lat - p_lat)
          + (c.center_lng - p_lng) * (c.center_lng - p_lng), c.id
   LIMIT 1;
  RETURN v_id;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_live_city_for_point(double precision, double precision) IS
  'Issue #4912: the live city (seeding_cities.is_live_for_consumers) whose bounds hold the point, nearest centre first, then the lower id; NULL when none. The same rule as check-launch-city''s resolveLaunchCity.';
REVOKE ALL ON FUNCTION public.explorer_live_city_for_point(double precision, double precision) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 3. The computation (private; run by the writer only).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_report_compute(p_days integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_to     timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_from   timestamptz;
  v_day_to date;
  v_day_from date;
  v_real   uuid[];   -- real people
  v_out    uuid[];   -- staff, test and seed accounts: counted nowhere
  v_out_emails text[]; -- their email addresses, for RSVPs and tickets made without signing in
  v_city   jsonb;
  v_events jsonb;
  v_event_count integer;
  v_views_since timestamptz;
BEGIN
  IF p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  -- Whole UTC days: subtracted on the UTC clock, so a session time zone with
  -- daylight saving inside the period cannot move the start by an hour.
  v_from := ((v_to AT TIME ZONE 'UTC') - make_interval(days => p_days)) AT TIME ZONE 'UTC';
  v_day_to := (v_to AT TIME ZONE 'UTC')::date;
  v_day_from := (v_from AT TIME ZONE 'UTC')::date;

  -- Who is real: classified once, used by both halves.
  SELECT COALESCE(array_agg(c.user_id) FILTER (WHERE c.segment <> 'internal'), ARRAY[]::uuid[]),
         COALESCE(array_agg(c.user_id) FILTER (WHERE c.segment = 'internal'), ARRAY[]::uuid[])
    INTO v_real, v_out
    FROM public.admin_people_classified() c;
  SELECT v_out || COALESCE(array_agg(p.id), ARRAY[]::uuid[]) INTO v_out
    FROM public.profiles p WHERE COALESCE(p.is_seed, false);
  SELECT COALESCE(array_agg(DISTINCT x.email), ARRAY[]::text[]) INTO v_out_emails
    FROM (SELECT NULLIF(lower(btrim(p.email)), '') AS email FROM public.profiles p WHERE p.id = ANY (v_out)
          UNION ALL
          SELECT NULLIF(lower(btrim(u.email)), '') FROM auth.users u WHERE u.id = ANY (v_out)) x
   WHERE x.email IS NOT NULL;

  ------------------------------------------------------------------------------
  -- By city.
  ------------------------------------------------------------------------------
  WITH live AS MATERIALIZED (
    SELECT c.id, c.name, c.country
      FROM public.seeding_cities c
     WHERE c.is_live_for_consumers
  ),
  real AS MATERIALIZED (
    SELECT p.id, p.created_at, COALESCE(p.has_completed_onboarding, false) AS onboarded
      FROM unnest(v_real) AS r(id)
      JOIN public.profiles p ON p.id = r.id
  ),
  pointed AS (
    SELECT r.id, r.created_at, r.onboarded, pt.lat, pt.lng
      FROM real r
      LEFT JOIN public.preferences pr ON pr.profile_id = r.id
      LEFT JOIN public.user_map_settings ms ON ms.user_id = r.id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN pr.use_gps_location IS FALSE AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lat
                 WHEN ms.approximate_lat IS NOT NULL AND ms.approximate_lng IS NOT NULL THEN ms.approximate_lat
                 WHEN pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lat
               END AS lat,
               CASE
                 WHEN pr.use_gps_location IS FALSE AND pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lng
                 WHEN ms.approximate_lat IS NOT NULL AND ms.approximate_lng IS NOT NULL THEN ms.approximate_lng
                 WHEN pr.custom_lat IS NOT NULL AND pr.custom_lng IS NOT NULL THEN pr.custom_lng
               END AS lng
      ) pt
  ),
  person AS MATERIALIZED (
    SELECT pt.id, pt.created_at, pt.onboarded,
           CASE
             WHEN pt.lat IS NULL THEN 'unknown'
             ELSE COALESCE(public.explorer_live_city_for_point(pt.lat, pt.lng)::text, 'elsewhere')
           END AS bucket
      FROM pointed pt
  ),
  s AS (
    SELECT pe.bucket,
           count(*) AS signups,
           count(*) FILTER (WHERE pe.onboarded) AS onboarded,
           count(*) FILTER (WHERE j.activated_at IS NOT NULL) AS activated
      FROM person pe
      LEFT JOIN public.person_journey j ON j.user_id = pe.id
     WHERE pe.created_at >= v_from AND pe.created_at < v_to
     GROUP BY pe.bucket
  ),
  v AS (
    SELECT pe.bucket, count(*) AS card_views, count(DISTINCT em.user_id) AS viewers
      FROM public.engagement_metrics em
      JOIN person pe ON pe.id = em.user_id
     WHERE em.created_at >= v_from AND em.created_at < v_to
       AND em.event_kind IN ('seen_deck', 'saved')
       AND em.stop_index IS NULL
     GROUP BY pe.bucket
  ),
  sv AS (
    SELECT pe.bucket, count(*) AS saves, count(DISTINCT sc.profile_id) AS savers
      FROM public.saved_card sc
      JOIN person pe ON pe.id = sc.profile_id
     WHERE sc.created_at >= v_from AND sc.created_at < v_to
     GROUP BY pe.bucket
  ),
  rs AS (
    SELECT pe.bucket, count(*) AS rsvps
      FROM public.event_rsvps r
      JOIN person pe ON pe.id = r.user_id
     WHERE r.created_at >= v_from AND r.created_at < v_to
       AND r.rsvp_status = 'going' AND r.approval_status <> 'denied'
     GROUP BY pe.bucket
  ),
  -- Every email an account is known by: its profile email first, then its
  -- sign-in email (the People resolver, #4226).
  acct_email AS MATERIALIZED (
    SELECT DISTINCT ON (x.email) x.email, x.id
      FROM (
        SELECT lower(btrim(p.email)) AS email, p.id, 0 AS pri
          FROM public.profiles p WHERE NULLIF(btrim(p.email), '') IS NOT NULL
        UNION ALL
        SELECT lower(btrim(u.email)), u.id, 1
          FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE NULLIF(btrim(u.email), '') IS NOT NULL
      ) x
     ORDER BY x.email, x.pri, x.id
  ),
  tk AS (
    -- Whose ticket: the People rule (#4226). The holder's account; with no
    -- holder account, the account known by the holder's (else attendee's)
    -- email; and only when the ticket names nobody, the buyer: their account,
    -- else the account known by the buyer's email.
    SELECT pe.bucket, count(*) AS tickets
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id AND o.payment_status IN ('paid', 'partial_refund')
      CROSS JOIN LATERAL (
        SELECT NULLIF(lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email))), '') AS email
      ) h
      LEFT JOIN acct_email ae ON ae.email = h.email
      LEFT JOIN acct_email ab ON ab.email = lower(btrim(o.buyer_email))
      JOIN person pe ON pe.id = COALESCE(t.holder_user_id, ae.id,
                                         CASE WHEN h.email IS NULL THEN COALESCE(o.buyer_user_id, ab.id) END)
     WHERE t.created_at >= v_from AND t.created_at < v_to
       AND t.status IN ('valid', 'used', 'transferred')
     GROUP BY pe.bucket
  ),
  buckets AS (
    SELECT l.id::text AS bucket, 0 AS ord, l.id AS city_id, l.name, l.country FROM live l
    UNION ALL SELECT 'elsewhere', 1, NULL, NULL, NULL
    UNION ALL SELECT 'unknown', 2, NULL, NULL, NULL
  ),
  rows AS (
    SELECT b.bucket, b.ord, b.name, b.country,
           jsonb_build_object(
             'cityId', b.city_id, 'city', b.name, 'country', b.country,
             'signups', COALESCE(s.signups, 0), 'onboarded', COALESCE(s.onboarded, 0),
             'activated', COALESCE(s.activated, 0),
             'cardViews', COALESCE(v.card_views, 0), 'viewers', COALESCE(v.viewers, 0),
             'saves', COALESCE(sv.saves, 0), 'savers', COALESCE(sv.savers, 0),
             'rsvps', COALESCE(rs.rsvps, 0), 'tickets', COALESCE(tk.tickets, 0)) AS j
      FROM buckets b
      LEFT JOIN s  ON s.bucket = b.bucket
      LEFT JOIN v  ON v.bucket = b.bucket
      LEFT JOIN sv ON sv.bucket = b.bucket
      LEFT JOIN rs ON rs.bucket = b.bucket
      LEFT JOIN tk ON tk.bucket = b.bucket
  )
  SELECT jsonb_build_object(
           'cities', COALESCE((SELECT jsonb_agg(r.j ORDER BY (r.j ->> 'signups')::bigint DESC, lower(r.name), r.country, r.bucket)
                                 FROM rows r WHERE r.ord = 0), '[]'::jsonb),
           'elsewhere', (SELECT r.j - 'cityId' - 'city' - 'country' FROM rows r WHERE r.ord = 1),
           'unknown', (SELECT r.j - 'cityId' - 'city' - 'country' FROM rows r WHERE r.ord = 2),
           'totals', (SELECT jsonb_build_object(
                               'signups', sum((r.j ->> 'signups')::bigint), 'onboarded', sum((r.j ->> 'onboarded')::bigint),
                               'activated', sum((r.j ->> 'activated')::bigint),
                               'cardViews', sum((r.j ->> 'cardViews')::bigint), 'viewers', sum((r.j ->> 'viewers')::bigint),
                               'saves', sum((r.j ->> 'saves')::bigint), 'savers', sum((r.j ->> 'savers')::bigint),
                               'rsvps', sum((r.j ->> 'rsvps')::bigint), 'tickets', sum((r.j ->> 'tickets')::bigint))
                        FROM rows r))
    INTO v_city;

  ------------------------------------------------------------------------------
  -- By event.
  ------------------------------------------------------------------------------
  WITH real AS MATERIALIZED (
    SELECT r.id FROM unnest(v_real) AS r(id)
  ),
  vw AS (
    SELECT d.entity_id AS event_id,
           sum(d.page_views + d.app_opens) AS views, sum(d.app_impressions) AS app_impressions
      FROM public.offering_engagement_daily d
     WHERE d.entity_type IN ('event', 'trip', 'experience')
       AND d.entity_id IS NOT NULL
       AND d.day >= v_day_from AND d.day < v_day_to
     GROUP BY d.entity_id
  ),
  sv AS (
    SELECT sc.experience_id, count(*) AS saves
      FROM public.saved_card sc
      JOIN real r ON r.id = sc.profile_id
     WHERE sc.created_at >= v_from AND sc.created_at < v_to
     GROUP BY sc.experience_id
  ),
  rs AS (
    -- Guests with no account count; staff, test and seed accounts do not, and
    -- neither does a guest whose email is one of theirs or matches the staff
    -- and test email rule (admin_internal_email_rule, the People rule).
    SELECT r.event_id, count(*) AS rsvps
      FROM public.event_rsvps r
     WHERE r.created_at >= v_from AND r.created_at < v_to
       AND r.rsvp_status = 'going' AND r.approval_status <> 'denied'
       AND CASE
             WHEN r.user_id IS NOT NULL THEN r.user_id <> ALL (v_out)
             ELSE NOT (lower(btrim(COALESCE(r.guest_email, ''))) = ANY (v_out_emails)
                       OR public.admin_internal_email_rule(r.guest_email))
           END
     GROUP BY r.event_id
  ),
  -- Every email an account is known by: its profile email first, then its
  -- sign-in email (the People resolver, #4226).
  acct_email AS MATERIALIZED (
    SELECT DISTINCT ON (x.email) x.email, x.id
      FROM (
        SELECT lower(btrim(p.email)) AS email, p.id, 0 AS pri
          FROM public.profiles p WHERE NULLIF(btrim(p.email), '') IS NOT NULL
        UNION ALL
        SELECT lower(btrim(u.email)), u.id, 1
          FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE NULLIF(btrim(u.email), '') IS NOT NULL
      ) x
     ORDER BY x.email, x.pri, x.id
  ),
  tk AS (
    -- Whose ticket, by the same People rule as the city half; then that
    -- person's standing: an account is judged as an account, and a holder or
    -- buyer with no account by their email.
    SELECT t.event_id, count(*) AS tickets
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id AND o.payment_status IN ('paid', 'partial_refund')
      CROSS JOIN LATERAL (
        SELECT NULLIF(lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email))), '') AS email
      ) h
      LEFT JOIN acct_email ae ON ae.email = h.email
      LEFT JOIN acct_email ab ON ab.email = lower(btrim(o.buyer_email))
      CROSS JOIN LATERAL (
        SELECT COALESCE(t.holder_user_id, ae.id,
                        CASE WHEN h.email IS NULL THEN COALESCE(o.buyer_user_id, ab.id) END) AS user_id,
               COALESCE(h.email, NULLIF(lower(btrim(o.buyer_email)), '')) AS email
      ) w
     WHERE t.created_at >= v_from AND t.created_at < v_to
       AND t.status IN ('valid', 'used', 'transferred')
       AND CASE
             WHEN w.user_id IS NOT NULL THEN w.user_id <> ALL (v_out)
             ELSE NOT (COALESCE(w.email, '') = ANY (v_out_emails) OR public.admin_internal_email_rule(w.email))
           END
     GROUP BY t.event_id
  ),
  live_name AS (
    SELECT lower(btrim(c.name)) AS k, min(c.id::text)::uuid AS id
      FROM public.seeding_cities c
     WHERE c.is_live_for_consumers
     GROUP BY lower(btrim(c.name))
    HAVING count(*) = 1
  ),
  active AS (
    SELECT e.id, e.title, e.event_type, e.brand_id, e.city, e.city_geo,
           COALESCE(vw.views, 0) AS views, COALESCE(vw.app_impressions, 0) AS app_impressions,
           COALESCE(sv.saves, 0) AS saves, COALESCE(rs.rsvps, 0) AS rsvps, COALESCE(tk.tickets, 0) AS tickets
      FROM public.events e
      LEFT JOIN vw ON vw.event_id = e.id
      LEFT JOIN sv ON sv.experience_id = e.id::text
      LEFT JOIN rs ON rs.event_id = e.id
      LEFT JOIN tk ON tk.event_id = e.id
     WHERE e.deleted_at IS NULL
       AND (COALESCE(vw.views, 0) > 0 OR COALESCE(vw.app_impressions, 0) > 0 OR COALESCE(sv.saves, 0) > 0
            OR COALESCE(rs.rsvps, 0) > 0 OR COALESCE(tk.tickets, 0) > 0)
  ),
  top AS (
    SELECT * FROM active
     ORDER BY views DESC, tickets DESC, rsvps DESC, saves DESC, app_impressions DESC, id
     LIMIT 500
  ),
  placed AS (
    -- The event's live city: by its city point under the same bounds rule as
    -- people; with no point, by name when exactly one live city has that name.
    SELECT t.*,
           COALESCE(
             CASE WHEN t.city_geo IS NOT NULL
                  THEN public.explorer_live_city_for_point(public.ST_Y(t.city_geo), public.ST_X(t.city_geo)) END,
             CASE WHEN t.city_geo IS NULL THEN ln.id END) AS city_id
      FROM top t
      LEFT JOIN live_name ln ON ln.k = lower(btrim(t.city))
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'eventId', t.id, 'title', t.title, 'brandName', b.name, 'eventType', t.event_type,
             'cityId', t.city_id, 'city', COALESCE(c.name, NULLIF(btrim(t.city), '')),
             'views', t.views, 'appImpressions', t.app_impressions,
             'saves', t.saves, 'rsvps', t.rsvps, 'tickets', t.tickets)
           ORDER BY t.views DESC, t.tickets DESC, t.rsvps DESC, t.saves DESC, t.app_impressions DESC, t.id), '[]'::jsonb),
         (SELECT count(*) FROM active)
    INTO v_events, v_event_count
    FROM placed t
    LEFT JOIN public.brands b ON b.id = t.brand_id
    LEFT JOIN public.seeding_cities c ON c.id = t.city_id;

  -- When views began to be counted (#4037). A period that starts before it
  -- has views for only part of its days; the page says so instead of letting
  -- missing history read as no activity.
  SELECT min(c.capture_started_at) INTO v_views_since FROM public.offering_engagement_capture_config c;

  RETURN v_city || jsonb_build_object(
    -- Times as UTC text, so the stored answer does not depend on the session time zone.
    'from', to_char(v_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'to', to_char(v_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'periodDays', p_days,
    'viewsSince', to_char(v_views_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'viewsComplete', COALESCE(v_views_since <= v_from, false),
    'events', v_events, 'eventCount', v_event_count, 'eventsTruncated', v_event_count > 500);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_report_compute(integer) IS
  'Issue #4912: computes Explorer numbers by city and by event for the last 7, 30 or 90 full UTC days. Private and slow by design: only explorer_report_refresh runs it, once a day per period.';
REVOKE ALL ON FUNCTION public.explorer_report_compute(integer) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 4. The daily writer.
--------------------------------------------------------------------------------
-- One period (7, 30 or 90), or all three when p_days is NULL. The daily jobs
-- each write one period, so a period that fails or runs out of time (a
-- statement timeout cancels the whole statement) cannot take the others with
-- it. The all-three form is for a run by hand.
DROP FUNCTION IF EXISTS public.explorer_report_refresh();
CREATE OR REPLACE FUNCTION public.explorer_report_refresh(p_days integer DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_date date := (now() AT TIME ZONE 'UTC')::date;
  v_days integer;
  v_n integer := 0;
BEGIN
  IF p_days IS NOT NULL AND p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  -- One writer at a time; a second run the same day replaces the rows.
  PERFORM pg_advisory_xact_lock(hashtext('issue_4912_explorer_report_snapshot'));
  FOREACH v_days IN ARRAY (CASE WHEN p_days IS NULL THEN ARRAY[7, 30, 90] ELSE ARRAY[p_days] END) LOOP
    -- Each period on its own: one that raises leaves the others written, and
    -- its last good row in place (the read marks an old row as out of date).
    BEGIN
      INSERT INTO public.explorer_report_snapshot (snapshot_date, period_days, payload, computed_at)
      VALUES (v_date, v_days, public.explorer_report_compute(v_days), clock_timestamp())
      ON CONFLICT (snapshot_date, period_days) DO UPDATE
        SET payload = EXCLUDED.payload, computed_at = EXCLUDED.computed_at;
      v_n := v_n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Issue #4912: the % day Explorer report was not written: % (%)', v_days, SQLERRM, SQLSTATE;
    END;
  END LOOP;
  -- The page reads the latest day only; five weeks are kept for comparison.
  DELETE FROM public.explorer_report_snapshot WHERE snapshot_date < v_date - 35;
  -- Nothing written is a failed run, so the cron health page shows it.
  IF v_n = 0 THEN
    RAISE EXCEPTION 'explorer_report_refresh_failed';
  END IF;
  RETURN v_n;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_report_refresh(integer) IS
  'Issue #4912: writes today''s (UTC) Explorer report snapshot for one period (7, 30, 90), or all three when NULL. Idempotent: a re-run replaces that day''s rows. Run daily, one period per pg_cron job (issue_4912_explorer_report_snapshot_7 / _30 / _90).';
REVOKE ALL ON FUNCTION public.explorer_report_refresh(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_report_refresh(integer) TO service_role;

--------------------------------------------------------------------------------
-- 5. The Admin read: the gate, then the latest stored row. Nothing else.
--    `stale` is true when that row is more than 36 hours old (a missed run).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_explorer_report(p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_row public.explorer_report_snapshot%ROWTYPE;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row
    FROM public.explorer_report_snapshot
   WHERE period_days = p_days
   ORDER BY snapshot_date DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no_snapshot' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object(
    'periodDays', v_row.period_days, 'snapshotDate', v_row.snapshot_date,
    'asOf', v_row.computed_at, 'stale', v_row.computed_at < now() - interval '36 hours',
    'data', v_row.payload);
END;
$fn$;
COMMENT ON FUNCTION public.admin_explorer_report(integer) IS
  'Issue #4912: Admin''s Explorer report (by city and by event) for 7, 30 or 90 days: the latest stored report, with stale = true when it is more than 36 hours old. Staff only (is_admin_user). Aggregates only.';
REVOKE ALL ON FUNCTION public.admin_explorer_report(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_explorer_report(integer) TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 6. The daily jobs: 12:35, 12:40 and 12:45 UTC, one period each, so each has
--    its own statement and its own time limit. Not midnight: an event's views
--    are counted by the host's local day (offering_traffic_brand_timezone),
--    and the period's last day ends at 12:00 UTC for a host twelve hours west
--    of UTC, the furthest a time zone goes. By 12:35 that day is closed for
--    every host, so views cover the same days as the other numbers.
--    Re-running this migration replaces the jobs. They are listed in the
--    scheduled-job registry (#4943: public.ops_cron_registry and
--    docs/contracts/cron-registry.json), which the health check compares
--    with what is scheduled.
--------------------------------------------------------------------------------
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'Issue #4912: pg_cron unavailable; the Explorer report snapshot is not scheduled.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4912_explorer_report_snapshot_7') THEN
    PERFORM cron.unschedule('issue_4912_explorer_report_snapshot_7');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4912_explorer_report_snapshot_30') THEN
    PERFORM cron.unschedule('issue_4912_explorer_report_snapshot_30');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4912_explorer_report_snapshot_90') THEN
    PERFORM cron.unschedule('issue_4912_explorer_report_snapshot_90');
  END IF;
  PERFORM cron.schedule('issue_4912_explorer_report_snapshot_7', '35 12 * * *',
    $job$SELECT public.explorer_report_refresh(7);$job$);
  PERFORM cron.schedule('issue_4912_explorer_report_snapshot_30', '40 12 * * *',
    $job$SELECT public.explorer_report_refresh(30);$job$);
  PERFORM cron.schedule('issue_4912_explorer_report_snapshot_90', '45 12 * * *',
    $job$SELECT public.explorer_report_refresh(90);$job$);
END
$cron$;

DO $registry$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE NOTICE 'Issue #4912: no scheduled-job registry here; the report jobs are not registered.';
    RETURN;
  END IF;
  INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
    ('issue_4912_explorer_report_snapshot_30', '40 12 * * *', true, 'A', false, '20290310004912_issue_4912_city_event_report.sql', 'live'),
    ('issue_4912_explorer_report_snapshot_7', '35 12 * * *', true, 'A', false, '20290310004912_issue_4912_city_event_report.sql', 'live'),
    ('issue_4912_explorer_report_snapshot_90', '45 12 * * *', true, 'A', false, '20290310004912_issue_4912_city_event_report.sql', 'live')
  ON CONFLICT (jobname) DO UPDATE
    SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
        money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
END
$registry$;

COMMIT;
