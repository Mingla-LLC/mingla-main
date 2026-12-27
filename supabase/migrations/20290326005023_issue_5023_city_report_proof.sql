-- Issue #5023: the City report shows only what was seen at its source.
-- An event is saved when Ticketmaster lists it, or when a page we opened gives its name, date and city. A line in a search
-- result is no longer enough. Nothing is deleted: what is not proven stays in the table, out of every report.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Which state a US city is in. "Washington" alone sent a scan to Seattle. A city without one gets it from its venues.
ALTER TABLE public.city_reports ADD COLUMN region text CHECK (region ~ '^[A-Z]{2}$');
UPDATE public.city_reports r SET region = v.region FROM (VALUES ('Raleigh', 'NC'), ('Durham', 'NC'), ('Fort Lauderdale', 'FL'), ('Washington', 'DC'), ('New York', 'NY')) v(name, region)
 WHERE r.country_code = 'US' AND r.name = v.name;

-- When a city first had a whole scan like this one: everything is new on that scan, so nothing is.
ALTER TABLE public.city_reports ADD COLUMN proven_since timestamptz;

-- 2. Where an event was seen. Empty means not proven: no host sees it.
ALTER TABLE public.city_report_events ADD COLUMN proof text CHECK (proof IN ('page', 'ticketmaster'));
DROP INDEX public.city_report_events_once_uidx;
CREATE UNIQUE INDEX city_report_events_once_uidx ON public.city_report_events (report_id, starts_on, title_norm) WHERE proof IS NOT NULL;

-- 3. The words that tell one event from another.
CREATE FUNCTION public.city_report_venue_fits(p_a text, p_b text)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT p_a IS NULL OR p_b IS NULL OR greatest(extensions.word_similarity(p_a, p_b), extensions.word_similarity(p_b, p_a)) >= 0.5;
$f$;

CREATE FUNCTION public.city_report_name_words(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT COALESCE(array_agg(DISTINCT w), '{}') FROM regexp_split_to_table(p, ' ') w
   WHERE w <> '' AND w !~ '^(20[0-9][0-9]|the|a|an|at|in|of|and|with|vs|v|versus|live|concert|tour|touring|presents|by|featuring|feat|ft|s|on|for)$';
$f$;

-- One event under two names: city_report_same, or every word of one name is in the other, in the same place at the same
-- time. "Kathleen Madigan" is "Kathleen Madigan: Flying Cats Tour"; "Predators at Hurricanes" is "Carolina Hurricanes vs
-- Nashville Predators". With a place missing, one word in common is too little. The days are the caller's to compare.
CREATE FUNCTION public.city_report_repeat(p_a text, p_venue_a text, p_time_a time, p_b text, p_venue_b text, p_time_b time)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT CASE
    WHEN p_a = p_b THEN true
    WHEN p_time_a IS NOT NULL AND p_time_b IS NOT NULL AND abs(extract(epoch FROM p_time_a - p_time_b)) > 5400 THEN false
    WHEN NOT public.city_report_venue_fits(p_venue_a, p_venue_b) THEN false
    WHEN public.city_report_same(p_a, p_venue_a, p_time_a, p_b, p_venue_b, p_time_b) THEN true
    ELSE (SELECT (w.a <@ w.b OR w.b <@ w.a) AND least(cardinality(w.a), cardinality(w.b)) >= CASE WHEN p_venue_a IS NULL OR p_venue_b IS NULL THEN 2 ELSE 1 END
            FROM (SELECT public.city_report_name_words(p_a) AS a, public.city_report_name_words(p_b) AS b) w) END;
$f$;

-- Is this night one of that run's? Same place, and the night's name adds nothing: "Harbour Nights with Asha Bell" is its
-- own event during "Harbour Nights".
CREATE FUNCTION public.city_report_of_run(p_night text, p_night_venue text, p_night_time time, p_run text, p_run_venue text, p_run_time time)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT public.city_report_venue_fits(p_night_venue, p_run_venue) AND public.city_report_name_words(p_night) <@ public.city_report_name_words(p_run)
     AND public.city_report_repeat(p_night, p_night_venue, p_night_time, p_run, p_run_venue, p_run_time);
$f$;

-- 4. A scan reads up to ten pages, not six, so it holds four more answers. The monthly limit does not change.
CREATE OR REPLACE FUNCTION public.city_report_scan_cost(p_report uuid, p_typical boolean)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT CASE WHEN p_typical THEN 7500 + 1000 * n.n ELSE 33000 + 1400 * n.n END::bigint
    FROM (SELECT 1 + COALESCE((SELECT public.city_report_count(s.general, s.shared, s.sites) FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = p_report), 20) AS n) n;
$f$;

-- 5. The scanner is told where the city is, and which other cities near it have their own report.
CREATE OR REPLACE FUNCTION public.city_report_claim(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  j public.city_report_jobs;
  v_cost bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_spend', 0));
  SELECT x.* INTO j FROM public.city_report_jobs x JOIN public.city_reports r ON r.id = x.report_id
   WHERE x.state = 'queued' AND x.run_after <= p_now AND ((r.state = 'active' AND r.is_on) OR x.kind = 'try') AND public.city_report_can_afford(x.kind, p_now, r.id)
     AND (x.week_start = public.city_report_week(r.timezone, p_now) OR x.target_date >= (p_now AT TIME ZONE r.timezone)::date)
   ORDER BY (x.kind = 'try') DESC, (x.kind = 'weekly'), x.created_at, x.target_date, x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  SELECT CASE WHEN j.kind IN ('date', 'try') THEN c.date_reserve_microusd ELSE public.city_report_scan_cost(j.report_id, false) END INTO v_cost FROM public.city_report_settings c;
  UPDATE public.city_report_jobs SET state = 'running', attempts = attempts + 1, lease_until = p_now + interval '8 minutes', error = NULL WHERE id = j.id;
  INSERT INTO public.city_report_spend (month, job_id, attempt, kind, reserved_microusd) VALUES (date_trunc('month', p_now AT TIME ZONE 'UTC')::date, j.id, j.attempts + 1, j.kind, v_cost);
  RETURN (SELECT jsonb_build_object('id', j.id, 'kind', j.kind, 'attempt', j.attempts + 1, 'reserved_microusd', v_cost, 'target_date', j.target_date,
            'city', r.name, 'country_code', r.country_code, 'timezone', r.timezone, 'today', (p_now AT TIME ZONE r.timezone)::date,
            'window_start', CASE WHEN j.kind = 'date' THEN j.target_date ELSE greatest(j.week_start, (p_now AT TIME ZONE r.timezone)::date) END,
            'window_end', CASE WHEN j.kind = 'date' THEN j.target_date ELSE j.week_start + 27 END,
            'language', s.language, 'site', j.site, 'lat', r.center_lat, 'lng', r.center_lng, 'region', r.region,
            'neighbours', (SELECT COALESCE(jsonb_agg(jsonb_build_object('lat', n.center_lat, 'lng', n.center_lng)), '[]') FROM public.city_reports n
                            WHERE n.id <> r.id AND public.city_report_km(n.center_lat, n.center_lng, r.center_lat, r.center_lng) <= 65),
            'searches', CASE WHEN j.kind = 'try' THEN jsonb_build_array('site:' || COALESCE((SELECT p.q FROM public.city_report_platform(j.site) p), j.site) || ' ' || replace((public.city_report_slots(j.site))[1], '{place}', COALESCE(s.place, '{city}')))
                             ELSE public.city_report_searches(s, j.kind = 'date') END,
            'page_search', CASE WHEN j.kind NOT IN ('date', 'try') THEN CASE s.language WHEN 'fr' THEN '{city} agenda concerts et soirées {m1} liste dates lieux' ELSE '{city} concerts and events {m1} full list dates venues' END END,
            'pages', r.pages, 'sites', (SELECT COALESCE(jsonb_agg(e ->> 'host'), '[]') FROM jsonb_array_elements(s.sites) e))
            FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = j.report_id);
END
$f$;

-- 6. Saving a scan. p_listed says Ticketmaster was read, so what it no longer lists can go.
DROP FUNCTION public.city_report_finish(uuid, integer, jsonb, bigint, integer, jsonb, timestamptz);
CREATE FUNCTION public.city_report_finish(p_job uuid, p_attempt integer, p_events jsonb, p_actual_microusd bigint, p_searches integer DEFAULT 0, p_pages jsonb DEFAULT NULL, p_now timestamptz DEFAULT now(), p_listed boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  j public.city_report_jobs;
  r public.city_reports;
  e record;
  v_from date;
  v_to date;
  v_id uuid;
  v_day date;
  v_last date;
  v_links jsonb;
  v_ids uuid[] := '{}';
  v_norm text;
  v_start date;
  v_new timestamptz := p_now;
BEGIN
  -- One result at a time for a city, so two scans that found the same event never both add it.
  SELECT x.* INTO r FROM public.city_reports x WHERE x.id = (SELECT y.report_id FROM public.city_report_jobs y WHERE y.id = p_job) FOR NO KEY UPDATE;
  SELECT x.* INTO j FROM public.city_report_jobs x WHERE x.id = p_job AND x.attempts = p_attempt AND x.state IN ('running', 'waiting') AND x.kind <> 'try' FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  -- The scanner before this one sends no proof. Its answer is refused, so the scan is tried again by the new one.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_events) x WHERE NOT x ? 'proof') THEN RAISE EXCEPTION 'city_report_old_scanner' USING ERRCODE = '22023'; END IF;
  -- The first scan that proves its events makes none of them new.
  IF r.proven_since IS NULL THEN v_new := least(r.created_at, p_now); END IF;
  v_from := COALESCE(j.target_date, j.week_start);
  v_to := COALESCE(j.target_date, j.week_start + 27);
  FOR e IN SELECT btrim(x.title) AS title, public.city_report_norm(x.title) AS norm, NULLIF(btrim(x.venue), '') AS venue, x.category, x.starts_on, COALESCE(x.ends_on, x.starts_on) AS ends_on,
                  x.start_time, NULLIF(btrim(x.price), '') AS price, x.confidence, COALESCE(x.big, false) AS big, x.links, x.proof, COALESCE(x.cancelled, false) AS cancelled
             FROM jsonb_to_recordset(p_events) AS x(title text, venue text, category text, starts_on date, ends_on date, start_time time, price text, confidence text, big boolean, links jsonb, proof text, cancelled boolean) LOOP
    CONTINUE WHEN e.proof IS NULL OR e.norm = '' OR e.ends_on < e.starts_on;
    -- Search text is untrusted: only plain https links are kept.
    SELECT jsonb_agg(jsonb_build_object('name', left(l ->> 'name', 40), 'url', l ->> 'url')) INTO v_links
      FROM (SELECT l FROM jsonb_array_elements(e.links) l WHERE l ->> 'url' ~ '^https://[^\s"<>]+$' AND char_length(l ->> 'url') BETWEEN 12 AND 900 AND l ->> 'name' <> '' LIMIT 6) k;
    CONTINUE WHEN v_links IS NULL;
    v_norm := left(e.norm, 160); v_day := e.starts_on; v_last := e.ends_on;
    IF e.start_time < '03:00' THEN
      IF v_last = v_day THEN v_last := v_last - 1; END IF;
      v_day := v_day - 1;
    END IF;
    v_last := least(v_last, v_day + 60);
    CONTINUE WHEN v_day > v_to OR v_last < v_from;
    IF e.cancelled THEN
      UPDATE public.city_report_events x SET proof = NULL WHERE x.report_id = r.id AND x.proof IS NOT NULL AND x.starts_on = v_day AND x.ends_on = v_last AND public.city_report_venue_fits(x.venue, e.venue)
         AND public.city_report_repeat(x.title_norm, x.venue, x.start_time, v_norm, e.venue, e.start_time);
      CONTINUE;
    END IF;
    -- The same night under a slightly different name is the same event, and so is a night inside a run of the same name, or
    -- the same run with another first day: a page that only says "until 3 January" gives each scan a new one.
    -- Ticketmaster's own nights arrive once each, so two of them are only compared by name.
    SELECT x.id INTO v_id FROM public.city_report_events x
     WHERE x.report_id = r.id AND x.proof IS NOT NULL AND x.starts_on <= v_last AND x.ends_on >= v_day
       AND (x.starts_on = v_day OR x.ends_on > x.starts_on OR v_last > v_day)
       AND CASE WHEN x.title_norm = v_norm AND x.starts_on = v_day THEN true
             WHEN x.ends_on > x.starts_on AND v_last = v_day THEN public.city_report_of_run(v_norm, e.venue, e.start_time, x.title_norm, x.venue, x.start_time)
             WHEN v_last > v_day AND x.ends_on = x.starts_on THEN public.city_report_of_run(x.title_norm, x.venue, x.start_time, v_norm, e.venue, e.start_time)
             WHEN v_last > v_day THEN public.city_report_venue_fits(x.venue, e.venue) AND public.city_report_repeat(x.title_norm, x.venue, x.start_time, v_norm, e.venue, e.start_time)
             WHEN x.proof = 'ticketmaster' AND e.proof = 'ticketmaster' THEN false
             ELSE public.city_report_repeat(x.title_norm, x.venue, x.start_time, v_norm, e.venue, e.start_time) END
     ORDER BY extensions.similarity(x.title_norm, v_norm) DESC, x.starts_on, x.id LIMIT 1;
    IF v_id IS NULL THEN
      -- One an earlier scan could not prove takes its place back.
      SELECT x.id INTO v_id FROM public.city_report_events x WHERE x.report_id = r.id AND x.proof IS NULL AND x.starts_on = v_day AND x.title_norm = v_norm ORDER BY x.first_seen_at, x.id LIMIT 1;
      IF v_id IS NULL THEN
        INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, price, confidence, big, links, proof, first_seen_at, last_seen_at)
        VALUES (r.id, left(e.title, 160), v_norm, left(e.venue, 160), e.category, v_day, v_last, e.start_time, left(e.price, 60), e.confidence, e.big, v_links, e.proof, v_new, p_now) RETURNING id INTO v_id;
      ELSE
        UPDATE public.city_report_events x SET title = left(e.title, 160), venue = left(e.venue, 160), category = e.category, ends_on = v_last, start_time = e.start_time, price = left(e.price, 60),
               confidence = e.confidence, big = e.big, links = v_links, proof = e.proof, last_seen_at = p_now WHERE x.id = v_id;
      END IF;
    ELSE
      -- A run keeps its earliest first day, unless another event of that name already starts then.
      SELECT CASE WHEN v_day < x.starts_on AND NOT EXISTS (SELECT 1 FROM public.city_report_events o WHERE o.report_id = r.id AND o.proof IS NOT NULL AND o.starts_on = v_day AND o.title_norm = x.title_norm)
               THEN v_day ELSE x.starts_on END INTO v_start FROM public.city_report_events x WHERE x.id = v_id;
      UPDATE public.city_report_events x SET last_seen_at = p_now, venue = COALESCE(left(e.venue, 160), x.venue), start_time = COALESCE(e.start_time, x.start_time), price = COALESCE(left(e.price, 60), x.price),
             category = e.category, big = e.big OR x.big, proof = CASE WHEN 'page' IN (x.proof, e.proof) THEN 'page' ELSE 'ticketmaster' END,
             starts_on = v_start, ends_on = least(greatest(x.ends_on, v_last), v_start + 60),
             -- Two sites confirm an event, also when each half of a scan, or each week, found only one of them.
             confidence = CASE WHEN 'confirmed' IN (e.confidence, x.confidence) THEN 'confirmed'
               WHEN e.confidence = 'one_source' AND x.confidence = 'one_source' AND (SELECT count(DISTINCT l ->> 'name') FROM jsonb_array_elements(v_links || x.links) l) > 1 THEN 'confirmed'
               WHEN x.last_seen_at = p_now AND x.confidence = 'one_source' THEN 'one_source'
               ELSE e.confidence END,
             links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(v_links || x.links) WITH ORDINALITY k(v, o) ORDER BY k.v ->> 'url', k.o LIMIT 6) u)
       WHERE x.id = v_id;
    END IF;
    -- Nights saved one by one before their run was known are now part of it.
    IF v_last > v_day THEN
      UPDATE public.city_report_events x SET proof = NULL FROM public.city_report_events run WHERE run.id = v_id AND x.id <> v_id AND x.report_id = r.id AND x.proof IS NOT NULL
         AND x.starts_on >= run.starts_on AND x.ends_on <= run.ends_on AND public.city_report_of_run(x.title_norm, x.venue, x.start_time, run.title_norm, run.venue, run.start_time);
    END IF;
    IF NOT v_id = ANY (v_ids) THEN v_ids := v_ids || v_id; END IF;
  END LOOP;
  -- What only Ticketmaster vouched for, and it no longer lists on that day, has moved or gone.
  IF p_listed THEN
    UPDATE public.city_report_events x SET proof = NULL WHERE x.report_id = r.id AND x.proof = 'ticketmaster' AND x.last_seen_at < p_now
       AND x.starts_on BETWEEN greatest(v_from, (p_now AT TIME ZONE r.timezone)::date) AND v_to;
  END IF;
  UPDATE public.city_report_jobs SET state = 'done', events_found = (SELECT count(*) FROM public.city_report_events x WHERE x.id = ANY (v_ids) AND x.proof IS NOT NULL), searches_used = searches_used + p_searches, candidates = NULL, error = NULL, lease_until = NULL, finished_at = p_now WHERE id = j.id;
  UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = j.id AND attempt = p_attempt;
  IF j.kind <> 'date' THEN
    UPDATE public.city_reports SET proven_since = COALESCE(proven_since, p_now), last_scanned_at = p_now, pages_read = COALESCE(p_pages, '[]'), covered_through = greatest(COALESCE(covered_through, v_to), v_to) WHERE id = r.id;
  END IF;
  RETURN (SELECT count(*) FROM public.city_report_events x WHERE x.id = ANY (v_ids) AND x.proof IS NOT NULL);
END
$f$;
DROP FUNCTION public.city_report_longer_name(text, text, time, date, jsonb, text, text, time, date, jsonb);

-- 7. Reports and Admin's counts read only what is proven.
CREATE OR REPLACE FUNCTION public.city_report_night(p_report uuid, p_date date, p_brand uuid, p_self uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  WITH r AS (SELECT * FROM public.city_reports WHERE id = p_report),
  mingla AS (
    SELECT DISTINCT ON (e.id) e.id, e.title, public.city_report_norm(e.title) AS norm, e.event_type, e.brand_id = p_brand AS yours, b.slug AS brand_slug, e.slug,
           public.issue_2489_address_withheld(e.theme) AS withheld,
           CASE WHEN public.issue_2489_address_withheld(e.theme) THEN NULL ELSE COALESCE(
             -- An experience's own location line can hold a street its host shares only after booking; a stop's place name is always public.
             CASE WHEN e.event_type <> 'experience' THEN NULLIF(btrim(e.location_text), '') END,
             (SELECT s.place_name FROM public.experience_stops s WHERE s.event_id = e.id ORDER BY s.stop_order, s.id LIMIT 1)) END AS venue,
           public.city_report_category(e.party_types, e.event_type) AS category, (d.start_at AT TIME ZONE COALESCE(d.timezone, r.timezone))::time AS at,
           CASE WHEN e.event_type = 'rsvp' THEN 'Free' ELSE public.city_report_price(public.discover_v2_from_price_minor(e.id)::bigint, COALESCE(e.currency::text, b.pricing_currency)) END AS price,
           e.published_at
      FROM r JOIN public.event_dates d ON d.status = 'active' AND d.end_at >= (p_date - 1)::timestamptz AND d.start_at < (p_date + 2)::timestamptz
                                      AND p_date BETWEEN public.city_report_first_night(d.start_at, COALESCE(d.timezone, r.timezone)) AND public.city_report_last_night(d.start_at, d.end_at, COALESCE(d.timezone, r.timezone))
      JOIN public.events e ON e.id = d.event_id AND e.id IS DISTINCT FROM p_self
      JOIN public.brands b ON b.id = e.brand_id
     WHERE public.city_report_listing_public(e.id) AND public.city_report_of_listing(e.id) = p_report
     ORDER BY e.id, d.start_at),
  self AS (SELECT public.city_report_norm(e.title) AS norm, NULLIF(btrim(e.location_text), '') AS venue, (SELECT (d.start_at AT TIME ZONE COALESCE(d.timezone, r.timezone))::time FROM public.event_dates d
             WHERE d.event_id = e.id AND d.status = 'active' AND public.city_report_first_night(d.start_at, COALESCE(d.timezone, r.timezone)) = p_date ORDER BY d.start_at LIMIT 1) AS at
             FROM public.events e CROSS JOIN r WHERE e.id = p_self),
  web AS (
    SELECT w.* FROM public.city_report_events w JOIN r ON r.id = w.report_id
     WHERE w.proof IS NOT NULL AND p_date BETWEEN w.starts_on AND w.ends_on
       AND NOT EXISTS (SELECT 1 FROM mingla m WHERE public.city_report_same(m.norm, m.venue, m.at, w.title_norm, w.venue, w.start_time))
       AND NOT EXISTS (SELECT 1 FROM self s WHERE public.city_report_same(s.norm, s.venue, s.at, w.title_norm, w.venue, w.start_time))),
  items AS (
    SELECT 'm:' || m.id AS key, m.at, jsonb_build_object('key', 'm:' || m.id, 'source', 'mingla', 'title', m.title, 'venue', m.venue, 'address_hidden', m.withheld, 'category', m.category,
             'start_time', to_char(m.at, 'HH24:MI'), 'daytime', m.at < '17:00' AND m.at >= '03:00', 'price', m.price, 'confidence', 'mingla', 'big', false, 'yours', m.yours,
             'first_seen_at', m.published_at, 'new_this_week', COALESCE(m.published_at > p_now - interval '7 days', false), 'links', '[]'::jsonb,
             'mingla_path', jsonb_build_object('type', m.event_type, 'brand_slug', m.brand_slug, 'slug', m.slug)) AS item FROM mingla m
    UNION ALL
    SELECT 'w:' || w.id, w.start_time, jsonb_build_object('key', 'w:' || w.id, 'source', 'web', 'title', w.title, 'venue', w.venue, 'address_hidden', false, 'category', w.category,
             'start_time', to_char(w.start_time, 'HH24:MI'), 'daytime', COALESCE(w.start_time < '17:00' AND w.start_time >= '03:00', w.ends_on > w.starts_on), 'price', w.price,
             -- A weekly scan that no longer finds an event is a reason to doubt it.
             'confidence', CASE WHEN w.last_seen_at < r.last_scanned_at - interval '15 days' THEN 'needs_check' ELSE w.confidence END, 'big', w.big, 'yours', false, 'first_seen_at', w.first_seen_at,
             -- Everything is new on a city's first scan, so nothing is.
             'new_this_week', w.first_seen_at > p_now - interval '7 days' AND w.first_seen_at > r.created_at + interval '3 days', 'links', w.links, 'mingla_path', NULL) FROM web w CROSS JOIN r)
  SELECT COALESCE(jsonb_agg(i.item ORDER BY i.at NULLS LAST, i.key), '[]'::jsonb) FROM items i
   WHERE NOT EXISTS (SELECT 1 FROM public.city_report_hidden h WHERE h.brand_id = p_brand AND h.report_id = p_report AND h.item_key = i.key);
$f$;

DO $readers$
DECLARE
  v record;
  v_body text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('city_report_read', 'WHERE w.report_id = r.id AND w.ends_on >= v_today'),
      ('city_report_read', 'WHERE h.brand_id = p_brand_id AND h.report_id = r.id AND COALESCE(w.title, m.title) IS NOT NULL'),
      ('admin_city_report_overview', 'WHERE w.report_id = r.id AND w.ends_on >= current_date'),
      ('admin_city_report_overview', 'WHERE w.last_seen_at > now() - interval ''28 days''')) x(fn, was) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v.fn;
    IF array_length(string_to_array(v_body, v.was), 1) <> 2 THEN RAISE EXCEPTION 'issue_5023: % does not read as expected', v.fn; END IF;
    EXECUTE replace(v_body, v.was, CASE WHEN v.was LIKE 'WHERE h.%' THEN 'WHERE (w.id IS NULL OR w.proof IS NOT NULL) AND ' ELSE 'WHERE w.proof IS NOT NULL AND ' END || substr(v.was, 7));
  END LOOP;
END
$readers$;

REVOKE ALL ON FUNCTION public.city_report_name_words(text), public.city_report_venue_fits(text, text), public.city_report_of_run(text, text, time, text, text, time), public.city_report_repeat(text, text, time, text, text, time), public.city_report_finish(uuid, integer, jsonb, bigint, integer, jsonb, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.city_report_name_words(text), public.city_report_venue_fits(text, text), public.city_report_of_run(text, text, time, text, text, time), public.city_report_repeat(text, text, time, text, text, time), public.city_report_finish(uuid, integer, jsonb, bigint, integer, jsonb, timestamptz, boolean) TO service_role;

COMMIT;
