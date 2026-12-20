-- Issue #4912, bundle B: Admin can read Explorer's numbers by city and by event
-- (Work card 63330: "views, saves, 'I'm going' and sign-ups by city and event").
--
-- Why a nightly snapshot and not a live read: a signed-in call to /rpc/admin_*
-- is cancelled after 3 s (#4423, pgrst_pre_request), and this report scans
-- people and activity tables that have no window index. So, like the Data room
-- (#4130), a nightly job computes the report and the Admin read only returns
-- the stored row. The read never touches the activity tables.
--
-- Why the database and not PostHog: the city-carrying PostHog events (#4913)
-- reach phones only with a release, and these tables already hold the answer
-- for everyone, including people who installed before that release.
--
-- What the numbers mean (the Admin page says the same, in words):
--   The period is the last 7, 30 or 90 full UTC days, ending at the most
--   recent midnight UTC. A row at the start is in; a row at the end is out.
--   People are real people: admin_people_classified() without 'internal'
--   (no staff, test or seed accounts), the Data room's rule.
--
--   BY CITY (the person's city, never the event's):
--     A person's point is the city they chose (preferences.custom_lat/lng,
--     written by onboarding's picker and by a city ad link) when they turned
--     GPS off; else their last approximate location
--     (user_map_settings.approximate_lat/lng); else a chosen point if any.
--     Their city is the live city (seeding_cities.is_live_for_consumers) whose
--     bounds hold that point, nearest centre first when bounds overlap: the
--     rule of check-launch-city's resolveLaunchCity, which Explorer and
--     #4913's PostHog `city` use. A point outside every live city is
--     "elsewhere"; no point at all is "unknown".
--     signups     people whose account was made in the period
--     onboarded   of those, who finished onboarding
--     activated   of those, who have person_journey.activated_at (#4913)
--     cardViews   deck cards swiped in the period (engagement_metrics
--                 seen_deck or saved, one row per card: stop rows left out);
--                 place and curated cards only, event cards are not recorded
--     viewers     people who swiped at least one
--     saves       cards saved in the period and still saved (saved_card)
--     savers      people with at least one
--     rsvps       "going" RSVPs made in the period, not denied by the host
--     tickets     tickets on paid orders made in the period that are still
--                 valid, used or transferred, counted for the holder, else
--                 the buyer
--
--   BY EVENT (events, RSVP events, experiences and trips; deleted ones out):
--     views           page views on the web plus opens in Explorer, from the
--                     anonymous daily counts (offering_engagement_daily);
--                     their day is the host's local day
--     appImpressions  times the card was shown in Explorer
--     saves, rsvps, tickets as above, for this event (RSVPs and tickets
--                     include guests with no account)
--     city            the live city of the same name when exactly one has it,
--                     else the event's own city text
--   Only events with a number above zero are listed, at most 500.
--   Sign-ups by event are not here: nothing records which event a sign-up
--   came from.
--
-- Objects: one table (aggregates only, no person), three functions, one
-- nightly job. Every function is plpgsql, so nothing is bound at CREATE time
-- and a replay that skips an earlier migration still loads this file.
-- Re-runnable: IF NOT EXISTS, CREATE OR REPLACE, and the job is replaced.
--
-- After applying, run once so the page has numbers before tonight's job:
--   SELECT public.explorer_report_refresh();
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
  'Issue #4912: Explorer numbers by city and by event, one row per UTC day and period (7, 30, 90 days), written nightly by explorer_report_refresh(). Aggregates only. Read through admin_explorer_report.';

-- No policies: nobody reads or writes this table from the browser.
ALTER TABLE public.explorer_report_snapshot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.explorer_report_snapshot FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.explorer_report_snapshot TO service_role;

--------------------------------------------------------------------------------
-- 2. The computation (private; run by the nightly writer only).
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
  v_city   jsonb;
  v_events jsonb;
  v_event_count integer;
BEGIN
  IF p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  v_from := v_to - make_interval(days => p_days);
  v_day_to := (v_to AT TIME ZONE 'UTC')::date;
  v_day_from := (v_from AT TIME ZONE 'UTC')::date;

  ------------------------------------------------------------------------------
  -- By city.
  ------------------------------------------------------------------------------
  WITH live AS MATERIALIZED (
    SELECT c.id, c.name, c.country, c.center_lat, c.center_lng,
           c.bbox_sw_lat, c.bbox_sw_lng, c.bbox_ne_lat, c.bbox_ne_lng
      FROM public.seeding_cities c
     WHERE c.is_live_for_consumers
  ),
  real AS MATERIALIZED (
    SELECT p.id, p.created_at, COALESCE(p.has_completed_onboarding, false) AS onboarded
      FROM public.admin_people_classified() c
      JOIN public.profiles p ON p.id = c.user_id
     WHERE c.segment <> 'internal'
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
             ELSE COALESCE((
               SELECT l.id::text
                 FROM live l
                WHERE l.bbox_sw_lat <= pt.lat AND l.bbox_ne_lat >= pt.lat
                  AND l.bbox_sw_lng <= pt.lng AND l.bbox_ne_lng >= pt.lng
                ORDER BY (l.center_lat - pt.lat) * (l.center_lat - pt.lat)
                       + (l.center_lng - pt.lng) * (l.center_lng - pt.lng), l.id
                LIMIT 1), 'elsewhere')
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
  tk AS (
    SELECT pe.bucket, count(*) AS tickets
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id AND o.payment_status = 'paid'
      JOIN person pe ON pe.id = COALESCE(t.holder_user_id, o.buyer_user_id)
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
    SELECT c.user_id AS id FROM public.admin_people_classified() c WHERE c.segment <> 'internal'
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
    SELECT r.event_id, count(*) AS rsvps
      FROM public.event_rsvps r
     WHERE r.created_at >= v_from AND r.created_at < v_to
       AND r.rsvp_status = 'going' AND r.approval_status <> 'denied'
     GROUP BY r.event_id
  ),
  tk AS (
    SELECT t.event_id, count(*) AS tickets
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id AND o.payment_status = 'paid'
     WHERE t.created_at >= v_from AND t.created_at < v_to
       AND t.status IN ('valid', 'used', 'transferred')
     GROUP BY t.event_id
  ),
  live_name AS (
    SELECT lower(btrim(c.name)) AS k, min(c.name) AS name
      FROM public.seeding_cities c
     WHERE c.is_live_for_consumers
     GROUP BY lower(btrim(c.name))
    HAVING count(*) = 1
  ),
  ev AS (
    SELECT e.id, e.title, e.event_type, b.name AS brand_name,
           COALESCE(ln.name, NULLIF(btrim(e.city), '')) AS city,
           COALESCE(vw.views, 0) AS views, COALESCE(vw.app_impressions, 0) AS app_impressions,
           COALESCE(sv.saves, 0) AS saves, COALESCE(rs.rsvps, 0) AS rsvps, COALESCE(tk.tickets, 0) AS tickets
      FROM public.events e
      LEFT JOIN public.brands b ON b.id = e.brand_id
      LEFT JOIN live_name ln ON ln.k = lower(btrim(e.city))
      LEFT JOIN vw ON vw.event_id = e.id
      LEFT JOIN sv ON sv.experience_id = e.id::text
      LEFT JOIN rs ON rs.event_id = e.id
      LEFT JOIN tk ON tk.event_id = e.id
     WHERE e.deleted_at IS NULL
       AND (COALESCE(vw.views, 0) > 0 OR COALESCE(vw.app_impressions, 0) > 0 OR COALESCE(sv.saves, 0) > 0
            OR COALESCE(rs.rsvps, 0) > 0 OR COALESCE(tk.tickets, 0) > 0)
  ),
  top AS (
    SELECT * FROM ev
     ORDER BY views DESC, tickets DESC, rsvps DESC, saves DESC, app_impressions DESC, id
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'eventId', t.id, 'title', t.title, 'brandName', t.brand_name, 'eventType', t.event_type,
             'city', t.city, 'views', t.views, 'appImpressions', t.app_impressions,
             'saves', t.saves, 'rsvps', t.rsvps, 'tickets', t.tickets)
           ORDER BY t.views DESC, t.tickets DESC, t.rsvps DESC, t.saves DESC, t.app_impressions DESC, t.id), '[]'::jsonb),
         (SELECT count(*) FROM ev)
    INTO v_events, v_event_count
    FROM top t;

  RETURN v_city || jsonb_build_object(
    'from', v_from, 'to', v_to, 'periodDays', p_days,
    'events', v_events, 'eventCount', v_event_count, 'eventsTruncated', v_event_count > 500);
END;
$fn$;
COMMENT ON FUNCTION public.explorer_report_compute(integer) IS
  'Issue #4912: computes Explorer numbers by city and by event for the last 7, 30 or 90 full UTC days. Private and slow by design: only explorer_report_refresh() runs it, nightly.';
REVOKE ALL ON FUNCTION public.explorer_report_compute(integer) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 3. The nightly writer.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.explorer_report_refresh()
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
  -- One writer at a time; a second run the same day replaces the rows.
  PERFORM pg_advisory_xact_lock(hashtext('issue_4912_explorer_report_snapshot'));
  FOREACH v_days IN ARRAY ARRAY[7, 30, 90] LOOP
    INSERT INTO public.explorer_report_snapshot (snapshot_date, period_days, payload, computed_at)
    VALUES (v_date, v_days, public.explorer_report_compute(v_days), now())
    ON CONFLICT (snapshot_date, period_days) DO UPDATE
      SET payload = EXCLUDED.payload, computed_at = EXCLUDED.computed_at;
    v_n := v_n + 1;
  END LOOP;
  -- The page reads the latest day only; five weeks are kept for comparison.
  DELETE FROM public.explorer_report_snapshot WHERE snapshot_date < v_date - 35;
  RETURN v_n;
END;
$fn$;
COMMENT ON FUNCTION public.explorer_report_refresh() IS
  'Issue #4912: writes today''s (UTC) Explorer report snapshot, one row per period. Idempotent: a re-run replaces that day''s rows. Run nightly by pg_cron job issue_4912_explorer_report_snapshot.';
REVOKE ALL ON FUNCTION public.explorer_report_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.explorer_report_refresh() TO service_role;

--------------------------------------------------------------------------------
-- 4. The Admin read: the gate, then the latest stored row. Nothing else.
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
    'asOf', v_row.computed_at, 'data', v_row.payload);
END;
$fn$;
COMMENT ON FUNCTION public.admin_explorer_report(integer) IS
  'Issue #4912: Admin''s Explorer report (by city and by event) for 7, 30 or 90 days: the latest nightly snapshot. Staff only (is_admin_user). Aggregates only.';
REVOKE ALL ON FUNCTION public.admin_explorer_report(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_explorer_report(integer) TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 5. The nightly job (00:35 UTC, after the Data room's 00:20). Re-running this
--    migration replaces it.
--------------------------------------------------------------------------------
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'Issue #4912: pg_cron unavailable; the Explorer report snapshot is not scheduled.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4912_explorer_report_snapshot') THEN
    PERFORM cron.unschedule('issue_4912_explorer_report_snapshot');
  END IF;
  PERFORM cron.schedule('issue_4912_explorer_report_snapshot', '35 0 * * *',
    $job$SELECT public.explorer_report_refresh();$job$);
END
$cron$;

COMMIT;
