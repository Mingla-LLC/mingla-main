-- Issue #5023: City report. One shared weekly report per city of what else is on.
--
-- A city has one report, shared by every host there. It opens when Mingla launches the city or when a
-- host has something on in it. Each Monday at 4 AM local time the worker spends 14 searches on it. A date
-- further out gets 2 searches, once, for everyone. Public Mingla listings are read live and never stored.
--
-- Rules (declared in issue_5023_city_report.implementor.pg17.test.sql):
--   * Hosts read only through city_report_read; every table is server-only.
--   * Only what the public page shows leaves the database: no draft, private, hidden, cancelled, online,
--     trip, unlisted RSVP or internal-brand listing, no hidden address, no sales or guest numbers.
--   * Every paid attempt reserves its cost first. Once the month reaches the cap nothing new starts, and
--     date checks can never use the money the remaining Mondays need.
--   * No new secret, no Google, no page of another platform is opened.
--
-- Down path: unschedule issue_5023_city_report_tick, delete its ops_cron_registry row, then drop the city_report_* functions and tables.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tables ---------------------------------------------------------------------------------------------

CREATE TABLE public.city_report_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  visible boolean NOT NULL DEFAULT false,          -- hosts see the report
  scanning boolean NOT NULL DEFAULT true,          -- the worker may spend
  monthly_cap_microusd bigint NOT NULL DEFAULT 10000000 CHECK (monthly_cap_microusd BETWEEN 0 AND 10000000),
  scan_reserve_microusd bigint NOT NULL DEFAULT 27000 CHECK (scan_reserve_microusd > 0),
  date_reserve_microusd bigint NOT NULL DEFAULT 8000 CHECK (date_reserve_microusd > 0),
  scan_typical_microusd bigint NOT NULL DEFAULT 16000 CHECK (scan_typical_microusd > 0),
  date_checks_per_brand_day integer NOT NULL DEFAULT 5 CHECK (date_checks_per_brand_day BETWEEN 0 AND 50),
  new_cities_per_brand_day integer NOT NULL DEFAULT 2 CHECK (new_cities_per_brand_day BETWEEN 0 AND 20),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.city_report_settings (id) VALUES (true);

CREATE TABLE public.city_report_search_sets (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9-]{2,40}$'),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),   -- set = the default list for that country
  city_name text,                                          -- set = the list for that city
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'fr')),
  searches jsonb NOT NULL CHECK (jsonb_typeof(searches) = 'array' AND jsonb_array_length(searches) = 14),
  date_searches jsonb NOT NULL CHECK (jsonb_typeof(date_searches) = 'array' AND jsonb_array_length(date_searches) = 2)
);

CREATE TABLE public.city_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
  timezone text NOT NULL,
  center_lat double precision NOT NULL CHECK (center_lat BETWEEN -90 AND 90),
  center_lng double precision NOT NULL CHECK (center_lng BETWEEN -180 AND 180),
  origin text NOT NULL CHECK (origin IN ('launched', 'host')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused')),
  search_set text NOT NULL REFERENCES public.city_report_search_sets(key),
  opened_by_brand uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  last_scanned_at timestamptz,
  covered_through date,                            -- the last date the weekly scans cover
  last_needed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX city_reports_opened_by_idx ON public.city_reports (opened_by_brand, created_at);

-- Which report each launched city reads. Cary reads Raleigh's.
CREATE TABLE public.city_report_places (
  seeding_city_id uuid PRIMARY KEY REFERENCES public.seeding_cities(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES public.city_reports(id) ON DELETE CASCADE
);
CREATE INDEX city_report_places_report_idx ON public.city_report_places (report_id);

CREATE TABLE public.city_report_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.city_reports(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('weekly', 'first', 'date')),
  week_start date,
  target_date date,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'prepared', 'waiting', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  batch_id text,
  batch_tries integer NOT NULL DEFAULT 0,          -- two at most: both fit inside the job's reservation
  batched_at timestamptz,
  candidates jsonb,                                -- search results while the AI reads them, then cleared
  searches_used integer NOT NULL DEFAULT 0,
  events_found integer,
  error text,
  requested_by_brand uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((kind = 'date') = (target_date IS NOT NULL)),
  CHECK ((kind = 'date') = (week_start IS NULL))
);
-- One scan per city per week and one check per city per date, for every host.
CREATE UNIQUE INDEX city_report_jobs_week_uidx ON public.city_report_jobs (report_id, week_start) WHERE kind <> 'date';
CREATE UNIQUE INDEX city_report_jobs_date_uidx ON public.city_report_jobs (report_id, target_date) WHERE kind = 'date';
CREATE INDEX city_report_jobs_open_idx ON public.city_report_jobs (run_after) WHERE state NOT IN ('done', 'failed');
CREATE INDEX city_report_jobs_brand_idx ON public.city_report_jobs (requested_by_brand, created_at) WHERE kind = 'date';

-- One row per paid attempt: what it may cost, then what it did cost.
CREATE TABLE public.city_report_spend (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  job_id uuid REFERENCES public.city_report_jobs(id) ON DELETE SET NULL,
  attempt integer NOT NULL,
  kind text NOT NULL,
  reserved_microusd bigint NOT NULL CHECK (reserved_microusd >= 0),
  actual_microusd bigint CHECK (actual_microusd >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, attempt)
);
CREATE INDEX city_report_spend_month_idx ON public.city_report_spend (month);

CREATE TABLE public.city_report_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.city_reports(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  title_norm text NOT NULL,
  venue text CHECK (char_length(venue) <= 160),
  category text NOT NULL CHECK (category IN ('nightlife','concert','comedy','theatre','festival','food','sports','arts','business','community','family','wellness','other')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  start_time time,
  price text CHECK (char_length(price) <= 60),
  confidence text NOT NULL CHECK (confidence IN ('confirmed', 'one_source', 'needs_check')),
  big boolean NOT NULL DEFAULT false,
  links jsonb NOT NULL CHECK (jsonb_typeof(links) = 'array' AND jsonb_array_length(links) BETWEEN 1 AND 6),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on BETWEEN starts_on AND starts_on + 60)
);
CREATE UNIQUE INDEX city_report_events_once_uidx ON public.city_report_events (report_id, starts_on, title_norm);
CREATE INDEX city_report_events_ends_idx ON public.city_report_events (report_id, ends_on);

-- "Not competition for me", per brand.
CREATE TABLE public.city_report_hidden (
  brand_id uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES public.city_reports(id) ON DELETE CASCADE,
  item_key text NOT NULL CHECK (item_key ~ '^[mw]:[0-9a-f-]{36}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, report_id, item_key)
);
CREATE INDEX city_report_hidden_report_idx ON public.city_report_hidden (report_id);

DO $lock$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['city_report_settings','city_report_search_sets','city_reports','city_report_places','city_report_jobs','city_report_spend','city_report_events','city_report_hidden'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$lock$;

-- 2. Search lists -----------------------------------------------------------------------------------------
-- {city}, {w1}..{w4} = the next four Saturdays, {m1}/{m2} = this scan's months, {m} = the one most of
-- its days fall in, {date} = the date checked.
-- Tuned in Serper on 24 Dec 2026. Four whole-web searches first, two for the big nights a
-- plain search misses (headline concerts, then arenas and stadiums), then eight on the platforms that work there.

CREATE FUNCTION pg_temp.city_set(p_key text, p_country text, p_city text, p_lang text, p_own text[], p_date text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.city_report_search_sets (key, country_code, city_name, language, searches, date_searches)
  SELECT p_key, p_country, p_city, p_lang,
         to_jsonb(CASE p_lang WHEN 'fr' THEN ARRAY['événements soirée concert {city} {w1}', 'événements soirée concert {city} {w2}', 'événements soirée concert {city} {w3}', 'événements soirée concert {city} {w4}',
                    'concerts et festivals à {city} {w1}', '{city} arena et stade programme {m} matchs concerts billets']
                  ELSE ARRAY['events in {city} {w1}', 'events in {city} {w2}', 'events in {city} {w3}', 'events in {city} {w4}',
                    'concerts and festivals in {city} {w1}', '{city} arena and stadium schedule {m} home games tickets'] END || p_own),
         to_jsonb(ARRAY[CASE p_lang WHEN 'fr' THEN 'événements soirée concert {city} {date}' ELSE 'events in {city} {date}' END, p_date]);
$f$;

SELECT pg_temp.city_set('ng-lagos', NULL, 'Lagos', 'en', ARRAY[
  'site:eventbrite.com/e Lagos {m1}', 'site:eventbrite.com/e Lagos {m2}', 'site:tix.africa Lagos {m1}', 'site:tix.africa Lagos {m2}', 'site:jetronticket.com Lagos {m1}',
  'Lagos {m1} (site:egotickets.com OR site:tikkets.io OR site:ariiyatickets.com OR site:fixr.co)', 'Lagos {m2} (site:egotickets.com OR site:tikkets.io OR site:ariiyatickets.com OR site:fixr.co)',
  'site:instagram.com Lagos event tickets {m1}'], 'Lagos {date} (site:eventbrite.com OR site:tix.africa OR site:jetronticket.com OR site:egotickets.com OR site:instagram.com)');
SELECT pg_temp.city_set('ng-' || lower(c), NULL, c, 'en', ARRAY[
  'site:tix.africa {city} {m1}', 'site:tix.africa {city} {m2}', 'site:eventbrite.com/e {city} {m1}', 'site:eventbrite.com/e {city} {m2}',
  '{city} {m1} (site:egotickets.com OR site:tikkets.io OR site:jetronticket.com OR site:ariiyatickets.com)', '{city} {m2} (site:egotickets.com OR site:tikkets.io OR site:jetronticket.com OR site:ariiyatickets.com)',
  'site:instagram.com {city} event tickets {m1}', 'site:instagram.com {city} party concert {w2}'], '{city} {date} (site:tix.africa OR site:eventbrite.com OR site:egotickets.com OR site:instagram.com)')
FROM unnest(ARRAY['Abuja', 'Ibadan']) c;
SELECT pg_temp.city_set('ng', 'NG', NULL, 'en', ARRAY[
  'site:tix.africa {city} {m1}', 'site:eventbrite.com/e {city} {m1}',
  '{city} {m1} (site:egotickets.com OR site:tikkets.io OR site:jetronticket.com OR site:ariiyatickets.com)', '{city} {m2} (site:egotickets.com OR site:tikkets.io OR site:jetronticket.com OR site:ariiyatickets.com)',
  'site:instagram.com {city} event tickets {m1}', 'site:instagram.com {city} event tickets {m2}', 'site:instagram.com {city} party concert {w1}', 'site:instagram.com {city} festival show {w3}'],
  '{city} {date} (site:tix.africa OR site:eventbrite.com OR site:egotickets.com OR site:instagram.com)');
SELECT pg_temp.city_set('us', 'US', NULL, 'en', ARRAY[
  'site:eventbrite.com/e {city} {m1}', 'site:eventbrite.com/e {city} {m2}', 'site:posh.vip/e {city} {m1}', 'site:posh.vip/e {city} {m2}', 'site:ticketmaster.com {city} {m}',
  '{city} {m1} (site:axs.com OR site:etix.com OR site:luma.com OR site:partiful.com)', 'biggest concerts and shows in {city} {m}', 'site:instagram.com {city} event tickets {m1}'],
  '{city} {date} (site:eventbrite.com OR site:posh.vip OR site:ticketmaster.com OR site:etix.com OR site:facebook.com/events)');
SELECT pg_temp.city_set('us-durham', NULL, 'Durham', 'en', ARRAY[
  'site:eventbrite.com/e Durham NC {m1}', 'site:eventbrite.com/e Durham NC {m2}', 'site:eventbrite.com/e Durham NC {w2}', 'site:posh.vip/e Durham NC {m1}', 'site:ticketmaster.com Durham NC {m}',
  'Durham NC {m1} (site:axs.com OR site:etix.com OR site:luma.com OR site:partiful.com)', 'biggest concerts and shows in Durham NC {m}', 'site:instagram.com Durham NC event tickets {m1}'],
  'Durham NC {date} (site:eventbrite.com OR site:posh.vip OR site:ticketmaster.com OR site:etix.com OR site:facebook.com/events)');
SELECT pg_temp.city_set('us-washington', NULL, 'Washington', 'en', ARRAY[
  'site:posh.vip/e Washington DC {m1}', 'site:posh.vip/e Washington DC {m2}', 'site:eventbrite.com/e Washington DC {m1}', 'site:eventbrite.com/e Washington DC {m2}', 'site:ticketmaster.com Washington DC {m}',
  'Washington DC {w1} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com)', 'Washington DC {w3} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com)', 'site:instagram.com Washington DC event tickets {m1}'],
  'Washington DC {date} (site:eventbrite.com OR site:posh.vip OR site:dice.fm OR site:ticketmaster.com)');
SELECT pg_temp.city_set('us-fort-lauderdale', NULL, 'Fort Lauderdale', 'en', ARRAY[
  'site:posh.vip/e Fort Lauderdale {m1}', 'site:posh.vip/e Fort Lauderdale {m2}', 'site:posh.vip/e Fort Lauderdale {w2}', 'site:eventbrite.com/e Fort Lauderdale {m1}', 'site:eventbrite.com/e Fort Lauderdale {m2}', 'site:ticketmaster.com Fort Lauderdale {m}',
  'Fort Lauderdale {m1} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com)', 'site:instagram.com Fort Lauderdale event tickets {m1}'],
  'Fort Lauderdale {date} (site:eventbrite.com OR site:posh.vip OR site:dice.fm OR site:ticketmaster.com)');
SELECT pg_temp.city_set('us-new-york', NULL, 'New York', 'en', ARRAY[
  'site:posh.vip/e New York {m1}', 'site:posh.vip/e New York {m2}', 'site:posh.vip/e Brooklyn {m1}', 'site:eventbrite.com/e New York {m1}', 'site:eventbrite.com/e New York {m2}', 'site:ticketmaster.com New York {m}',
  'New York {w1} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com OR site:shotgun.live)', 'New York {w3} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com OR site:shotgun.live)'],
  'New York {date} (site:eventbrite.com OR site:posh.vip OR site:dice.fm OR site:ra.co)');
SELECT pg_temp.city_set('gb', 'GB', NULL, 'en', ARRAY[
  'site:eventbrite.co.uk/e {city} {m1}', 'site:eventbrite.co.uk/e {city} {m2}', 'site:dice.fm/event {city} {w1}', 'site:dice.fm/event {city} {w3}',
  '{city} {w1} (site:skiddle.com OR site:ra.co OR site:designmynight.com OR site:fatsoma.com OR site:fixr.co)', '{city} {w2} (site:skiddle.com OR site:ra.co OR site:designmynight.com OR site:fatsoma.com OR site:fixr.co)',
  '{city} {w4} (site:skiddle.com OR site:ra.co OR site:designmynight.com OR site:fatsoma.com OR site:fixr.co)', 'site:instagram.com {city} event tickets {m1}'],
  '{city} {date} (site:eventbrite.co.uk OR site:dice.fm OR site:skiddle.com OR site:ra.co)');
SELECT pg_temp.city_set('fr', 'FR', NULL, 'fr', ARRAY[
  'site:shotgun.live {city} {m1}', 'site:shotgun.live {city} {m2}', 'site:shotgun.live {city} {w2}', 'site:eventbrite.fr/e {city} {m1}', 'site:eventbrite.fr/e {city} {m2}',
  '{city} {w1} (site:dice.fm OR site:ra.co OR site:billetweb.fr OR site:helloasso.com OR site:luma.com)', '{city} {w2} (site:dice.fm OR site:ra.co OR site:billetweb.fr OR site:helloasso.com OR site:luma.com)', '{city} {w4} (site:dice.fm OR site:ra.co OR site:billetweb.fr OR site:helloasso.com OR site:luma.com)'],
  '{city} {date} (site:shotgun.live OR site:eventbrite.fr OR site:dice.fm OR site:billetweb.fr)');
SELECT pg_temp.city_set('be', 'BE', NULL, 'en', ARRAY[
  'site:eventbrite.be/e {city} {m1}', 'site:eventbrite.be/e {city} {m2}', 'site:eventbrite.be/e {city} {w2}', 'site:facebook.com/events {city} {m1}', 'site:facebook.com/events {city} {m2}',
  '{city} {m1} (site:shotgun.live OR site:ra.co OR site:dice.fm OR site:luma.com)', '{city} {m2} (site:shotgun.live OR site:ra.co OR site:dice.fm OR site:luma.com)', '{city} {w1} (site:shotgun.live OR site:ra.co OR site:dice.fm OR site:luma.com)'],
  '{city} {date} (site:eventbrite.be OR site:shotgun.live OR site:ra.co OR site:facebook.com/events)');
SELECT pg_temp.city_set('any', NULL, NULL, 'en', ARRAY[
  '{city} {m1} site:eventbrite.com', '{city} {m2} site:eventbrite.com', 'site:facebook.com/events {city} {m1}', 'site:facebook.com/events {city} {m2}', 'site:instagram.com {city} event tickets {m1}', 'site:instagram.com {city} event tickets {m2}',
  '{city} {m1} (site:dice.fm OR site:ra.co OR site:luma.com OR site:partiful.com)', '{city} {m1} (site:ticketmaster.com OR site:shotgun.live OR site:posh.vip OR site:tix.africa)'],
  '{city} {date} (site:eventbrite.com OR site:facebook.com/events OR site:instagram.com)');

-- 3. Helpers --------------------------------------------------------------------------------------------------

CREATE FUNCTION public.city_report_km(p_lat1 double precision, p_lng1 double precision, p_lat2 double precision, p_lng2 double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $f$
  SELECT 12742 * asin(least(1, sqrt(power(sin(radians(p_lat2 - p_lat1) / 2), 2)
       + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lng2 - p_lng1) / 2), 2))));
$f$;

CREATE FUNCTION public.city_report_norm(p text)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE SET search_path TO '' AS $f$
  SELECT btrim(regexp_replace(lower(extensions.unaccent('extensions.unaccent'::regdictionary, COALESCE(p, ''))), '[^a-z0-9]+', ' ', 'g'));
$f$;

CREATE FUNCTION public.city_report_country(p_country text, p_timezone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT CASE
    WHEN upper(btrim(p_country)) ~ '^[A-Z]{2}$' THEN upper(btrim(p_country))
    WHEN p_timezone = 'Africa/Lagos' THEN 'NG'
    WHEN p_timezone = 'Europe/London' THEN 'GB'
    WHEN p_timezone = 'Europe/Paris' THEN 'FR'
    WHEN p_timezone = 'Europe/Brussels' THEN 'BE'
    WHEN p_timezone IN ('America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Detroit') THEN 'US'
  END;
$f$;

-- A launched city holds no time zone, so it comes from the country, and from longitude in the US.
CREATE FUNCTION public.city_report_zone(p_timezone text, p_country text, p_lng double precision)
RETURNS text LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT COALESCE(
    (SELECT z.name FROM pg_catalog.pg_timezone_names z WHERE z.name = p_timezone AND p_timezone LIKE '%/%' LIMIT 1),
    CASE p_country WHEN 'NG' THEN 'Africa/Lagos' WHEN 'GB' THEN 'Europe/London' WHEN 'FR' THEN 'Europe/Paris' WHEN 'BE' THEN 'Europe/Brussels'
      WHEN 'US' THEN CASE WHEN p_lng > -85 THEN 'America/New_York' WHEN p_lng > -102 THEN 'America/Chicago' WHEN p_lng > -114 THEN 'America/Denver' ELSE 'America/Los_Angeles' END END,
    'UTC');
$f$;

CREATE FUNCTION public.city_report_category(p_types text[], p_event_type text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT CASE
    WHEN p_types && ARRAY['festival'] THEN 'festival'
    WHEN p_types && ARRAY['performance'] THEN 'concert'
    WHEN p_types && ARRAY['club-night','rave','themed-party','warehouse-party','rooftop-party','house-party','pool-party','beach-party','boat-party','birthday-party','holiday-party','graduation-party'] THEN 'nightlife'
    WHEN p_types && ARRAY['networking-event','corporate-event','talk','workshop'] THEN 'business'
    WHEN p_types && ARRAY['tasting','market'] THEN 'food'
    WHEN p_types && ARRAY['exhibition','opening'] THEN 'arts'
    WHEN p_types && ARRAY['kids-family'] THEN 'family'
    WHEN cardinality(p_types) > 0 THEN 'other'
  END;
$f$;

-- A night runs until 3 AM: a 00:30 start belongs to the evening before. Something over 20 hours long is on every day it covers.
CREATE FUNCTION public.city_report_first_night(p_start timestamptz, p_zone text)
RETURNS date LANGUAGE sql STABLE SET search_path TO '' AS $f$ SELECT ((p_start AT TIME ZONE p_zone) - interval '3 hours')::date; $f$;
CREATE FUNCTION public.city_report_last_night(p_start timestamptz, p_end timestamptz, p_zone text)
RETURNS date LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT CASE WHEN p_end - p_start > interval '20 hours' THEN greatest(public.city_report_first_night(p_start, p_zone), ((p_end AT TIME ZONE p_zone) - interval '12 hours')::date)
    ELSE public.city_report_first_night(p_start, p_zone) END;
$f$;

-- Two listings of one event on one night. The same name is enough. A similar name also needs the same numbers
-- (Day 1 is not Day 2), and no clash of place or time where both sides state one.
CREATE FUNCTION public.city_report_same(p_a text, p_venue_a text, p_time_a time, p_b text, p_venue_b text, p_time_b time)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT p_a = p_b OR (
    extensions.similarity(p_a, p_b) >= 0.6
    AND regexp_replace(regexp_replace(p_a, '\m20[0-9]{2}\M', '', 'g'), '[^0-9]+', ' ', 'g') = regexp_replace(regexp_replace(p_b, '\m20[0-9]{2}\M', '', 'g'), '[^0-9]+', ' ', 'g')
    AND (p_venue_a IS NULL OR p_venue_b IS NULL OR greatest(extensions.word_similarity(p_venue_a, p_venue_b), extensions.word_similarity(p_venue_b, p_venue_a)) >= 0.5)
    AND (p_time_a IS NULL OR p_time_b IS NULL OR abs(extract(epoch FROM p_time_a - p_time_b)) <= 5400));
$f$;

-- The report a point belongs to: inside a launched city's box, else within 40 km of a report in the same country.
CREATE FUNCTION public.city_report_for_point(p_lat double precision, p_lng double precision, p_country text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE(
    (SELECT p.report_id FROM public.city_report_places p WHERE p.seeding_city_id = public.explorer_live_city_for_point(p_lat, p_lng)),
    (SELECT r.id FROM public.city_reports r
      WHERE p_lat IS NOT NULL AND p_lng IS NOT NULL
        AND r.center_lat BETWEEN p_lat - 0.4 AND p_lat + 0.4
        AND (p_country IS NULL OR r.country_code IS NULL OR r.country_code = p_country)
        AND public.city_report_km(p_lat, p_lng, r.center_lat, r.center_lng) <= 40
      ORDER BY public.city_report_km(p_lat, p_lng, r.center_lat, r.center_lng), r.id LIMIT 1));
$f$;

-- Where a listing is. Server-side only: it holds exact points, and callers return none of it.
CREATE FUNCTION public.city_report_listing_place(p_event_id uuid)
RETURNS TABLE (city text, country_code text, lat double precision, lng double precision, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE(NULLIF(btrim(e.city), ''), s.city),
         public.city_report_country(COALESCE(s.country_code, public.city_report_country(NULL, e.timezone), b.country_code), e.timezone),
         COALESCE((e.location_geo)[1]::double precision, s.lat), COALESCE((e.location_geo)[0]::double precision, s.lng), e.timezone
    FROM public.events e
    JOIN public.brands b ON b.id = e.brand_id
    LEFT JOIN LATERAL (SELECT NULLIF(btrim(x.city), '') AS city, x.country_code, x.lat, x.lng FROM public.experience_stops x
                        WHERE x.event_id = e.id AND x.lat IS NOT NULL ORDER BY x.stop_order, x.id LIMIT 1) s ON true
   WHERE e.id = p_event_id;
$f$;

CREATE FUNCTION public.city_report_of_listing(p_event_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE(public.city_report_for_point(l.lat, l.lng, l.country_code),
    -- No map point: the name, when exactly one report carries it.
    (SELECT (array_agg(r.id))[1] FROM public.city_reports r
      WHERE l.lat IS NULL AND public.city_report_norm(r.name) = public.city_report_norm(l.city) AND l.city IS NOT NULL
        AND (l.country_code IS NULL OR r.country_code = l.country_code) HAVING count(*) = 1))
    FROM public.city_report_listing_place(p_event_id) l;
$f$;

-- What the public can already find. The one gate for every Mingla listing in a report.
CREATE FUNCTION public.city_report_listing_public(p_event_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT EXISTS (SELECT 1 FROM public.events e
   WHERE e.id = p_event_id AND e.deleted_at IS NULL AND e.visibility = 'public' AND e.status IN ('scheduled', 'live')
     AND (e.event_type IN ('event', 'experience') OR (e.event_type = 'rsvp' AND e.rsvp_discoverable IS TRUE))
     AND e.is_online IS NOT TRUE
     AND lower(btrim(COALESCE(e.theme -> 'business_event' ->> 'format', ''))) <> 'online'
     AND public.issue_4174_explorer_brand_visible(e.brand_id)
     AND NOT public.issue_1931_event_ordinary_read_blocked(e.id));
$f$;

CREATE FUNCTION public.city_report_spent(p_month date)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE(sum(COALESCE(s.actual_microusd, s.reserved_microusd)), 0)::bigint FROM public.city_report_spend s WHERE s.month = p_month;
$f$;

CREATE FUNCTION public.city_report_week(p_timezone text, p_now timestamptz)
RETURNS date LANGUAGE sql STABLE SET search_path TO '' AS $f$
  -- The week turns at 4 AM on Monday, city time.
  SELECT date_trunc('week', (p_now AT TIME ZONE p_timezone) - interval '4 hours')::date;
$f$;

-- What this month's remaining Monday scans will need, this week's included until it has run. First scans and
-- date checks may not touch it.
CREATE FUNCTION public.city_report_monday_money(p_now timestamptz)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT (COALESCE((SELECT sum((SELECT count(*) FROM generate_series(public.city_report_week(r.timezone, p_now) + 7,
              (date_trunc('month', p_now AT TIME ZONE 'UTC') + interval '1 month - 1 day')::date, interval '7 days'))) FROM public.city_reports r WHERE r.state = 'active'), 0) * c.scan_typical_microusd
        + (SELECT count(*) FROM public.city_report_jobs j JOIN public.city_reports r ON r.id = j.report_id
            WHERE j.kind = 'weekly' AND j.state = 'queued' AND r.state = 'active' AND j.week_start = public.city_report_week(r.timezone, p_now)) * c.scan_reserve_microusd)::bigint
    FROM public.city_report_settings c;
$f$;

CREATE FUNCTION public.city_report_can_afford(p_kind text, p_now timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT c.scanning AND public.city_report_spent(date_trunc('month', p_now AT TIME ZONE 'UTC')::date)
       + CASE p_kind WHEN 'date' THEN c.date_reserve_microusd ELSE c.scan_reserve_microusd END
       + CASE p_kind WHEN 'weekly' THEN 0 ELSE public.city_report_monday_money(p_now) END <= c.monthly_cap_microusd
    FROM public.city_report_settings c;
$f$;

-- 4. Opening cities and queueing work -------------------------------------------------------------------------

CREATE FUNCTION public.city_report_open(p_name text, p_country text, p_lat double precision, p_lng double precision, p_timezone text, p_origin text, p_brand uuid, p_now timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_country text := public.city_report_country(p_country, p_timezone);
  v_zone text := public.city_report_zone(p_timezone, v_country, p_lng);
  v_id uuid;
BEGIN
  -- The name is shown to every host there and goes into searches, so it has to read like a place: no digits,
  -- symbols or web addresses.
  IF v_name !~ '^[^0-9!-&(-,/:-@[-`{-~[:cntrl:]]{2,40}$' OR v_name ~ '\.[^ ]' OR array_length(string_to_array(v_name, ' '), 1) > 5 THEN RETURN NULL; END IF;
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN RETURN NULL; END IF;
  -- Two hosts opening one city at once must share it.
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_open', 0));
  IF p_origin = 'host' THEN
    v_id := public.city_report_for_point(p_lat, p_lng, v_country);
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  INSERT INTO public.city_reports (name, country_code, timezone, center_lat, center_lng, origin, opened_by_brand, search_set, last_needed_at, created_at)
  VALUES (v_name, v_country, v_zone, p_lat, p_lng, p_origin, p_brand,
    COALESCE((SELECT s.key FROM public.city_report_search_sets s WHERE public.city_report_norm(s.city_name) = public.city_report_norm(v_name) AND s.key LIKE lower(v_country) || '-%' LIMIT 1),
             (SELECT s.key FROM public.city_report_search_sets s WHERE s.country_code = v_country LIMIT 1), 'any'), p_now, p_now)
  RETURNING id INTO v_id;
  INSERT INTO public.city_report_jobs (report_id, kind, week_start, requested_by_brand, run_after, created_at)
  VALUES (v_id, 'first', public.city_report_week(v_zone, p_now), p_brand, p_now, p_now);
  RETURN v_id;
END
$f$;

-- Queued work starts within seconds; the 15-minute job is the safety net, so a failed nudge only warns.
CREATE FUNCTION public.city_report_kick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  v_url text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1);
  v_key text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
BEGIN
  PERFORM net.http_post(url := v_url || '/functions/v1/city-report-worker',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := '{}'::jsonb, timeout_milliseconds := 150000);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'city_report_kick: worker not called (%)', SQLERRM;
END
$f$;

CREATE FUNCTION public.city_report_tick(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  c record;
  v_id uuid;
  v_open integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('issue_5023:city_report_tick', 0)) THEN RETURN 0; END IF;

  -- Launched cities. One within 20 km of an existing report shares it, so Cary, launched beside Raleigh, reads Raleigh's.
  FOR c IN SELECT s.* FROM public.seeding_cities s WHERE s.is_live_for_consumers AND NOT EXISTS (SELECT 1 FROM public.city_report_places p WHERE p.seeding_city_id = s.id)
            ORDER BY (s.name = 'Cary'), s.name LOOP
    SELECT r.id INTO v_id FROM public.city_reports r
     WHERE (r.country_code = c.country_code OR r.country_code IS NULL) AND public.city_report_km(c.center_lat, c.center_lng, r.center_lat, r.center_lng) <= 20
     ORDER BY public.city_report_km(c.center_lat, c.center_lng, r.center_lat, r.center_lng) LIMIT 1;
    IF v_id IS NULL THEN v_id := public.city_report_open(c.name, c.country_code, c.center_lat, c.center_lng, NULL, 'launched', NULL, p_now); END IF;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.city_report_places (seeding_city_id, report_id) VALUES (c.id, v_id);
      UPDATE public.city_reports SET origin = 'launched', state = 'active' WHERE id = v_id AND (origin <> 'launched' OR state <> 'active');
    END IF;
  END LOOP;
  -- A city taken out of Explorer stops counting as launched, and pauses like any other when nobody needs it.
  DELETE FROM public.city_report_places p USING public.seeding_cities s WHERE s.id = p.seeding_city_id AND NOT s.is_live_for_consumers;
  UPDATE public.city_reports r SET origin = 'host' WHERE r.origin = 'launched' AND NOT EXISTS (SELECT 1 FROM public.city_report_places p WHERE p.report_id = r.id);

  -- Any city with an upcoming public listing. At most three new ones a tick.
  v_open := 0;
  FOR c IN SELECT e.id, e.brand_id, l.* FROM public.events e CROSS JOIN LATERAL public.city_report_listing_place(e.id) l
            WHERE e.visibility = 'public' AND e.status IN ('scheduled', 'live') AND e.deleted_at IS NULL AND e.event_type IN ('event', 'rsvp', 'experience')
              AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND d.status = 'active' AND d.end_at > p_now)
              AND public.city_report_listing_public(e.id) ORDER BY e.id LOOP
    v_id := public.city_report_of_listing(c.id);
    IF v_id IS NULL AND v_open < 3 THEN
      v_id := public.city_report_open(c.city, c.country_code, c.lat, c.lng, c.timezone, 'host', c.brand_id, p_now);
      IF v_id IS NOT NULL THEN v_open := v_open + 1; END IF;
    END IF;
    IF v_id IS NOT NULL THEN
      UPDATE public.city_reports SET last_needed_at = p_now, state = 'active' WHERE id = v_id AND (last_needed_at < p_now - interval '1 day' OR state <> 'active');
    END IF;
  END LOOP;
  UPDATE public.city_reports SET state = 'paused' WHERE origin = 'host' AND state = 'active' AND last_needed_at < p_now - interval '30 days';

  -- This week's scan for every active city.
  INSERT INTO public.city_report_jobs (report_id, kind, week_start, run_after, created_at)
  SELECT r.id, CASE WHEN r.last_scanned_at IS NULL THEN 'first' ELSE 'weekly' END, public.city_report_week(r.timezone, p_now), p_now, p_now
    FROM public.city_reports r WHERE r.state = 'active'
  ON CONFLICT DO NOTHING;

  -- A missed week or a passed date is never paid for late.
  UPDATE public.city_report_jobs j SET state = 'failed', error = 'too_late', finished_at = p_now
    FROM public.city_reports r WHERE r.id = j.report_id AND j.state = 'queued'
     AND (j.week_start < public.city_report_week(r.timezone, p_now) OR j.target_date < (p_now AT TIME ZONE r.timezone)::date);

  -- A batch always ends within a day. One we could not read, or could not send twice, starts over.
  UPDATE public.city_report_jobs SET state = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END, error = 'ai_batch:lost', candidates = NULL, batch_id = NULL, batch_tries = 0, batched_at = NULL,
         run_after = p_now, finished_at = CASE WHEN attempts >= 3 THEN p_now END
   WHERE (state = 'waiting' AND batched_at < p_now - interval '26 hours') OR (state = 'prepared' AND batch_tries >= 2);

  -- An attempt that died gives its job back; three attempts and it fails until next week.
  UPDATE public.city_report_jobs SET state = CASE WHEN candidates IS NOT NULL THEN 'prepared' WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
         error = COALESCE(error, 'worker_stopped'), lease_until = NULL, finished_at = CASE WHEN candidates IS NULL AND attempts >= 3 THEN p_now END
   WHERE state = 'running' AND lease_until < p_now;

  -- Tidy: outside events 30 days after they end, finished jobs after 200 days, choices whose event is gone.
  DELETE FROM public.city_report_events WHERE ends_on < (p_now AT TIME ZONE 'UTC')::date - 30;
  DELETE FROM public.city_report_jobs WHERE state IN ('done', 'failed') AND created_at < p_now - interval '200 days';
  DELETE FROM public.city_report_hidden h WHERE h.created_at < p_now - interval '200 days';

  IF EXISTS (SELECT 1 FROM public.city_report_jobs j WHERE j.state IN ('queued', 'prepared', 'waiting') AND j.run_after <= p_now) THEN
    PERFORM public.city_report_kick();
    RETURN 1;
  END IF;
  RETURN 0;
END
$f$;

-- 5. The worker's side ---------------------------------------------------------------------------------------------

-- Takes one queued job and reserves its cost in the same step, so two workers can never both spend the last cent.
CREATE FUNCTION public.city_report_claim(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  j public.city_report_jobs;
  v_cost bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_spend', 0));
  SELECT x.* INTO j FROM public.city_report_jobs x JOIN public.city_reports r ON r.id = x.report_id
   WHERE x.state = 'queued' AND x.run_after <= p_now AND r.state = 'active' AND public.city_report_can_afford(x.kind, p_now)
     AND (x.week_start = public.city_report_week(r.timezone, p_now) OR x.target_date >= (p_now AT TIME ZONE r.timezone)::date)
   ORDER BY (x.kind = 'weekly'), x.created_at, x.target_date, x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  SELECT CASE j.kind WHEN 'date' THEN c.date_reserve_microusd ELSE c.scan_reserve_microusd END INTO v_cost FROM public.city_report_settings c;
  UPDATE public.city_report_jobs SET state = 'running', attempts = attempts + 1, lease_until = p_now + interval '8 minutes', error = NULL WHERE id = j.id;
  INSERT INTO public.city_report_spend (month, job_id, attempt, kind, reserved_microusd) VALUES (date_trunc('month', p_now AT TIME ZONE 'UTC')::date, j.id, j.attempts + 1, j.kind, v_cost);
  RETURN (SELECT jsonb_build_object('id', j.id, 'kind', j.kind, 'attempt', j.attempts + 1, 'reserved_microusd', v_cost, 'target_date', j.target_date,
            'city', r.name, 'country_code', r.country_code, 'timezone', r.timezone, 'today', (p_now AT TIME ZONE r.timezone)::date,
            'window_start', CASE WHEN j.kind = 'date' THEN j.target_date ELSE greatest(j.week_start, (p_now AT TIME ZONE r.timezone)::date) END,
            'window_end', CASE WHEN j.kind = 'date' THEN j.target_date ELSE j.week_start + 27 END,
            'language', s.language, 'searches', CASE WHEN j.kind = 'date' THEN s.date_searches ELSE s.searches END)
            FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = j.report_id);
END
$f$;

-- Search results are in; the weekly job now waits for the cheaper overnight AI.
CREATE FUNCTION public.city_report_prepared(p_job uuid, p_attempt integer, p_candidates jsonb, p_searches integer)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  UPDATE public.city_report_jobs SET state = 'prepared', candidates = p_candidates, searches_used = searches_used + p_searches, lease_until = NULL
   WHERE id = p_job AND attempts = p_attempt AND state = 'running' RETURNING true;
$f$;

-- Taking the prepared scans marks them running, so two workers never pay for the same batch.
CREATE FUNCTION public.city_report_take_prepared(p_now timestamptz DEFAULT now())
RETURNS TABLE (id uuid, attempt integer, candidates jsonb) LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  UPDATE public.city_report_jobs j SET state = 'running', batch_tries = batch_tries + 1, lease_until = p_now + interval '8 minutes' WHERE j.state = 'prepared' AND j.batch_tries < 2 RETURNING j.id, j.attempts, j.candidates;
$f$;

CREATE FUNCTION public.city_report_batched(p_jobs uuid[], p_batch text)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  WITH u AS (UPDATE public.city_report_jobs SET state = 'waiting', batch_id = p_batch, batched_at = now(), lease_until = NULL, run_after = now() + interval '5 minutes'
              WHERE id = ANY (p_jobs) AND state = 'running' AND candidates IS NOT NULL RETURNING 1) SELECT count(*)::integer FROM u;
$f$;

CREATE FUNCTION public.city_report_waiting(p_now timestamptz DEFAULT now())
RETURNS TABLE (id uuid, attempt integer, candidates jsonb, batch_id text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT j.id, j.attempts, j.candidates, j.batch_id FROM public.city_report_jobs j WHERE j.state = 'waiting' AND j.run_after <= p_now ORDER BY j.created_at LIMIT 200;
$f$;

CREATE FUNCTION public.city_report_finish(p_job uuid, p_attempt integer, p_events jsonb, p_actual_microusd bigint, p_searches integer DEFAULT 0, p_now timestamptz DEFAULT now())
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
  v_n integer := 0;
BEGIN
  SELECT x.* INTO j FROM public.city_report_jobs x WHERE x.id = p_job AND x.attempts = p_attempt AND x.state IN ('running', 'waiting') FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  SELECT x.* INTO r FROM public.city_reports x WHERE x.id = j.report_id;
  v_from := COALESCE(j.target_date, j.week_start);
  v_to := COALESCE(j.target_date, j.week_start + 27);
  FOR e IN SELECT btrim(x.title) AS title, public.city_report_norm(x.title) AS norm, NULLIF(btrim(x.venue), '') AS venue, x.category, x.starts_on, COALESCE(x.ends_on, x.starts_on) AS ends_on,
                  x.start_time, NULLIF(btrim(x.price), '') AS price, x.confidence, COALESCE(x.big, false) AS big, x.links
             FROM jsonb_to_recordset(p_events) AS x(title text, venue text, category text, starts_on date, ends_on date, start_time time, price text, confidence text, big boolean, links jsonb) LOOP
    CONTINUE WHEN e.norm = '' OR e.starts_on > v_to OR e.ends_on < v_from OR e.ends_on < e.starts_on;
    -- Search text is untrusted: only plain https links are kept.
    SELECT jsonb_agg(jsonb_build_object('name', left(l ->> 'name', 40), 'url', l ->> 'url')) INTO v_links
      FROM (SELECT l FROM jsonb_array_elements(e.links) l WHERE l ->> 'url' ~ '^https://[^\s"<>]+$' AND char_length(l ->> 'url') BETWEEN 12 AND 900 AND l ->> 'name' <> '' LIMIT 6) k;
    CONTINUE WHEN v_links IS NULL;
    -- The same night under a slightly different name is the same event.
    v_day := e.starts_on; v_last := e.ends_on;
    IF e.start_time < '03:00' THEN
      IF v_last = v_day THEN v_last := v_last - 1; END IF;
      v_day := v_day - 1;
    END IF;
    SELECT x.id INTO v_id FROM public.city_report_events x WHERE x.report_id = r.id AND x.starts_on = v_day
       AND public.city_report_same(x.title_norm, x.venue, x.start_time, left(e.norm, 160), e.venue, e.start_time) ORDER BY extensions.similarity(x.title_norm, e.norm) DESC LIMIT 1;
    IF v_id IS NULL THEN
      INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, price, confidence, big, links, first_seen_at, last_seen_at)
      VALUES (r.id, left(e.title, 160), left(e.norm, 160), left(e.venue, 160), e.category, v_day, least(v_last, v_day + 60), e.start_time, left(e.price, 60), e.confidence, e.big, v_links, p_now, p_now);
    ELSE
      UPDATE public.city_report_events x SET last_seen_at = p_now, venue = COALESCE(left(e.venue, 160), x.venue), start_time = COALESCE(e.start_time, x.start_time), price = COALESCE(left(e.price, 60), x.price),
             category = e.category, big = e.big OR x.big, confidence = CASE WHEN 'confirmed' IN (e.confidence, x.confidence) THEN 'confirmed' ELSE e.confidence END,
             links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(v_links || x.links) WITH ORDINALITY k(v, o) ORDER BY k.v ->> 'url', k.o LIMIT 6) u)
       WHERE x.id = v_id;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  UPDATE public.city_report_jobs SET state = 'done', events_found = v_n, searches_used = searches_used + p_searches, candidates = NULL, error = NULL, lease_until = NULL, finished_at = p_now WHERE id = j.id;
  UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = j.id AND attempt = p_attempt;
  IF j.kind <> 'date' THEN
    UPDATE public.city_reports SET last_scanned_at = p_now, covered_through = greatest(COALESCE(covered_through, v_to), v_to) WHERE id = r.id;
  END IF;
  RETURN v_n;
END
$f$;

-- p_actual_microusd is what the failed attempt really cost. Unknown keeps the full reservation.
CREATE FUNCTION public.city_report_fail(p_job uuid, p_attempt integer, p_error text, p_actual_microusd bigint DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_state text;
BEGIN
  UPDATE public.city_report_jobs SET state = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END, error = left(p_error, 200), candidates = NULL, batch_id = NULL, batch_tries = 0, batched_at = NULL, lease_until = NULL,
         run_after = p_now + (CASE WHEN kind = 'weekly' THEN interval '30 minutes' ELSE interval '2 minutes' END) * attempts, finished_at = CASE WHEN attempts >= 3 THEN p_now END
   WHERE id = p_job AND attempts = p_attempt AND state IN ('running', 'prepared', 'waiting') RETURNING state INTO v_state;
  IF v_state IS NOT NULL AND p_actual_microusd IS NOT NULL THEN
    UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = p_job AND attempt = p_attempt;
  END IF;
  RETURN v_state;
END
$f$;

-- 6. The host's side --------------------------------------------------------------------------------------------------

CREATE FUNCTION public.city_report_price(p_minor bigint, p_currency text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  -- A symbol where there is one, else the currency's own code; a listing with no currency shows no price.
  SELECT CASE WHEN p_minor = 0 THEN 'Free'
    WHEN p_minor > 0 THEN 'From ' || (CASE upper(p_currency) WHEN 'USD' THEN '$' WHEN 'GBP' THEN '£' WHEN 'EUR' THEN '€' WHEN 'NGN' THEN '₦' ELSE upper(p_currency) || ' ' END)
      || CASE WHEN p_minor % 100 = 0 THEN to_char(p_minor / 100, 'FM999,999,999,990') ELSE to_char(p_minor / 100.0, 'FM999,999,999,990.00') END END;
$f$;

-- One date in one city: public Mingla listings, live, then outside events not already on Mingla.
CREATE FUNCTION public.city_report_night(p_report uuid, p_date date, p_brand uuid, p_self uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  WITH r AS (SELECT * FROM public.city_reports WHERE id = p_report),
  mingla AS (
    SELECT DISTINCT ON (e.id) e.id, e.title, public.city_report_norm(e.title) AS norm, e.event_type, e.brand_id = p_brand AS yours, b.slug AS brand_slug, e.slug,
           public.issue_2489_address_withheld(e.theme) AS withheld,
           CASE WHEN public.issue_2489_address_withheld(e.theme) THEN NULL ELSE COALESCE(NULLIF(btrim(e.location_text), ''),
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
     WHERE p_date BETWEEN w.starts_on AND w.ends_on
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

CREATE FUNCTION public.city_report_read(p_brand_id uuid, p_offering_id uuid DEFAULT NULL, p_venue_id uuid DEFAULT NULL, p_place jsonb DEFAULT NULL, p_dates date[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  v_now timestamptz := now();
  c public.city_report_settings;
  r public.city_reports;
  j public.city_report_jobs;
  e public.events;
  v_city text; v_country text; v_lat double precision; v_lng double precision; v_zone text;
  v_report uuid;
  v_dates date[];
  v_today date;
  v_d date;
  v_cover text;
  v_state text;
  v_out jsonb := '[]'::jsonb;
  v_kick boolean := false;
  v_week date;
  v_self jsonb;
  v_items jsonb;
  v_blank jsonb := jsonb_build_object('city', NULL, 'report_id', NULL, 'timezone', NULL, 'checked_at', NULL, 'stale', false, 'thin', false, 'budget_resets_on', NULL, 'self', NULL, 'dates', '[]'::jsonb, 'sources', '[]'::jsonb, 'hidden', '[]'::jsonb);
BEGIN
  IF auth.uid() IS NULL OR p_brand_id IS NULL OR public.biz_brand_effective_rank(p_brand_id, auth.uid()) < 1 THEN
    RAISE EXCEPTION 'city_report_not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.city_report_settings;
  IF NOT c.visible THEN RETURN v_blank || jsonb_build_object('state', 'off'); END IF;

  -- Where, and which dates
  IF p_offering_id IS NOT NULL THEN
    SELECT x.* INTO e FROM public.events x WHERE x.id = p_offering_id AND x.brand_id = p_brand_id AND x.deleted_at IS NULL AND x.event_type IN ('event', 'rsvp', 'experience');
    IF e.id IS NULL THEN RAISE EXCEPTION 'city_report_not_allowed' USING ERRCODE = '42501'; END IF;
    IF e.is_online IS TRUE OR lower(btrim(COALESCE(e.theme -> 'business_event' ->> 'format', ''))) = 'online' THEN RETURN v_blank || jsonb_build_object('state', 'online'); END IF;
    SELECT l.city, l.country_code, l.lat, l.lng, l.timezone INTO v_city, v_country, v_lat, v_lng, v_zone FROM public.city_report_listing_place(e.id) l;
    v_report := public.city_report_of_listing(e.id);
  ELSIF p_venue_id IS NOT NULL THEN
    SELECT v.city, v.country_code, v.lat, v.lng INTO v_city, v_country, v_lat, v_lng FROM public.venue_listings v WHERE v.id = p_venue_id AND v.brand_id = p_brand_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'city_report_not_allowed' USING ERRCODE = '42501'; END IF;
    v_country := public.city_report_country(v_country, NULL);
    v_report := public.city_report_for_point(v_lat, v_lng, v_country);
  ELSIF jsonb_typeof(p_place) = 'object' THEN
    v_city := left(p_place ->> 'city', 80); v_zone := left(p_place ->> 'timezone', 60); v_country := public.city_report_country(p_place ->> 'country_code', v_zone);
    IF jsonb_typeof(p_place -> 'lat') = 'number' AND jsonb_typeof(p_place -> 'lng') = 'number' THEN v_lat := (p_place ->> 'lat')::double precision; v_lng := (p_place ->> 'lng')::double precision; END IF;
    v_report := public.city_report_for_point(v_lat, v_lng, v_country);
  END IF;

  IF v_report IS NULL THEN
    IF COALESCE(btrim(v_city), '') = '' OR v_lat IS NULL OR v_lng IS NULL THEN RETURN v_blank || jsonb_build_object('state', 'no_location'); END IF;
    IF (SELECT count(*) FROM public.city_reports x WHERE x.opened_by_brand = p_brand_id AND x.created_at > v_now - interval '1 day') >= c.new_cities_per_brand_day THEN
      RETURN v_blank || jsonb_build_object('state', 'paused_budget', 'city', v_city);
    END IF;
    v_report := public.city_report_open(v_city, v_country, v_lat, v_lng, v_zone, 'host', p_brand_id, v_now);
    IF v_report IS NULL THEN RETURN v_blank || jsonb_build_object('state', 'no_location'); END IF;
    v_kick := true;
  END IF;
  SELECT * INTO r FROM public.city_reports x WHERE x.id = v_report;
  v_today := public.city_report_first_night(v_now, r.timezone); -- at 1 AM, tonight is still last night
  IF r.last_needed_at < v_now - interval '1 day' OR r.state = 'paused' THEN
    UPDATE public.city_reports SET last_needed_at = v_now, state = 'active' WHERE id = r.id;
    IF r.state = 'paused' THEN
      INSERT INTO public.city_report_jobs (report_id, kind, week_start, run_after) VALUES (r.id, 'first', public.city_report_week(r.timezone, v_now), v_now) ON CONFLICT DO NOTHING;
      v_kick := true;
    END IF;
  END IF;

  IF p_dates IS NOT NULL AND cardinality(p_dates) > 0 THEN
    SELECT array_agg(q.d ORDER BY q.d) INTO v_dates FROM (SELECT DISTINCT d FROM unnest(p_dates) d WHERE d BETWEEN v_today AND v_today + 400 ORDER BY d LIMIT 14) q;
  ELSIF e.id IS NOT NULL THEN
    SELECT array_agg(q.d ORDER BY q.d) INTO v_dates FROM (SELECT DISTINCT g::date AS d FROM public.event_dates x
      CROSS JOIN LATERAL generate_series(greatest(v_today, public.city_report_first_night(x.start_at, COALESCE(x.timezone, r.timezone))), public.city_report_last_night(x.start_at, x.end_at, COALESCE(x.timezone, r.timezone)), interval '1 day') g
      WHERE x.event_id = e.id AND x.status = 'active' AND x.end_at > v_now ORDER BY 1 LIMIT 14) q;
  ELSIF p_venue_id IS NOT NULL THEN
    SELECT array_agg(v_today + g) INTO v_dates FROM generate_series(0, 6) g;
  END IF;

  IF e.id IS NOT NULL THEN
    v_self := jsonb_build_object('id', e.id, 'type', e.event_type, 'title', e.title, 'category', public.city_report_category(e.party_types, e.event_type),
      'start_time', (SELECT to_char(x.start_at AT TIME ZONE COALESCE(x.timezone, r.timezone), 'HH24:MI') FROM public.event_dates x WHERE x.event_id = e.id AND x.status = 'active' ORDER BY (x.end_at > v_now) DESC, x.start_at LIMIT 1));
  END IF;
  IF v_dates IS NULL THEN
    -- A listing that is over keeps what was on around it: its last nights that had anything.
    IF e.id IS NOT NULL AND p_dates IS NULL THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('date', q.d, 'coverage', 'weekly', 'start_time', q.at, 'events', q.events) ORDER BY q.d), '[]'::jsonb) INTO v_out FROM (
        SELECT n.d, n.at, public.city_report_night(r.id, n.d, p_brand_id, e.id, v_now) AS events FROM (
          SELECT public.city_report_first_night(x.start_at, COALESCE(x.timezone, r.timezone)) AS d, min(to_char(x.start_at AT TIME ZONE COALESCE(x.timezone, r.timezone), 'HH24:MI')) AS at
            FROM public.event_dates x WHERE x.event_id = e.id AND x.status = 'active' AND x.end_at <= v_now GROUP BY 1 ORDER BY 1 DESC LIMIT 14) n) q
       WHERE jsonb_array_length(q.events) > 0;
    END IF;
    RETURN v_blank || jsonb_build_object('state', CASE WHEN e.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.event_dates x WHERE x.event_id = e.id) OR p_dates IS NOT NULL THEN 'over' ELSE 'ready' END, 'city', r.name, 'report_id', r.id, 'timezone', r.timezone, 'self', v_self, 'dates', v_out, 'checked_at', r.last_scanned_at);
  END IF;

  FOREACH v_d IN ARRAY v_dates LOOP
    IF v_d <= greatest(r.covered_through, public.city_report_week(r.timezone, v_now) + 27) THEN
      v_cover := 'weekly';
    ELSE
      SELECT * INTO j FROM public.city_report_jobs x WHERE x.report_id = r.id AND x.kind = 'date' AND x.target_date = v_d;
      IF j.id IS NOT NULL THEN
        v_cover := CASE WHEN j.state = 'done' THEN 'checked' WHEN j.state = 'failed' THEN 'check_failed'
                        WHEN j.state = 'queued' AND NOT public.city_report_can_afford('date', v_now) THEN 'budget_limit' ELSE 'checking' END;
      ELSIF NOT public.city_report_can_afford('date', v_now) THEN
        v_cover := 'budget_limit';
      ELSE
        -- The daily limit is counted under a lock, so opening several tabs cannot pass it.
        PERFORM pg_advisory_xact_lock(hashtextextended('city_report_date:' || p_brand_id, 0));
        IF (SELECT count(*) FROM public.city_report_jobs x WHERE x.kind = 'date' AND x.requested_by_brand = p_brand_id AND x.created_at > v_now - interval '1 day') >= c.date_checks_per_brand_day THEN
          v_cover := 'daily_limit';
        ELSE
          INSERT INTO public.city_report_jobs (report_id, kind, target_date, requested_by_brand, run_after) VALUES (r.id, 'date', v_d, p_brand_id, v_now) ON CONFLICT DO NOTHING;
          v_cover := 'checking';
          v_kick := true;
        END IF;
      END IF;
    END IF;
    v_out := v_out || jsonb_build_object('date', v_d, 'coverage', v_cover,
      'start_time', (SELECT to_char(x.start_at AT TIME ZONE COALESCE(x.timezone, r.timezone), 'HH24:MI') FROM public.event_dates x WHERE x.event_id = e.id AND x.status = 'active' AND public.city_report_first_night(x.start_at, COALESCE(x.timezone, r.timezone)) = v_d ORDER BY x.start_at LIMIT 1),
      'events', public.city_report_night(r.id, v_d, p_brand_id, e.id, v_now));
  END LOOP;
  IF v_kick THEN PERFORM public.city_report_kick(); END IF;

  v_week := public.city_report_week(r.timezone, v_now);
  SELECT * INTO j FROM public.city_report_jobs x WHERE x.report_id = r.id AND x.kind <> 'date' ORDER BY x.week_start DESC LIMIT 1;
  v_state := CASE WHEN r.last_scanned_at IS NOT NULL THEN 'ready'
                  WHEN j.state = 'failed' THEN 'scan_failed'
                  WHEN j.state = 'queued' AND NOT public.city_report_can_afford('first', v_now) THEN 'paused_budget' ELSE 'first_scan' END;
  RETURN v_blank || jsonb_build_object('state', v_state, 'city', r.name, 'report_id', r.id, 'timezone', r.timezone, 'self', v_self, 'dates', v_out, 'checked_at', r.last_scanned_at,
    -- Monday's scan has until the evening to land before the report says it is late.
    'stale', r.last_scanned_at IS NOT NULL AND public.city_report_week(r.timezone, r.last_scanned_at) < public.city_report_week(r.timezone, v_now - interval '14 hours'),
    'thin', r.last_scanned_at IS NOT NULL AND (SELECT count(*) FROM public.city_report_events w WHERE w.report_id = r.id AND w.ends_on >= v_today) < 5,
    'budget_resets_on', CASE WHEN NOT public.city_report_can_afford('date', v_now) THEN (date_trunc('month', v_now AT TIME ZONE 'UTC') + interval '1 month')::date END,
    -- A platform we searched and found nothing on counts 0, so a host can see it was checked.
    'sources', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', q.name, 'count', q.n) ORDER BY q.n DESC, q.name) FROM (
        SELECT s.name, count(DISTINCT s.key) AS n FROM (
          SELECT NULL::text AS key, h.name FROM (VALUES ('eventbrite.com', 'Eventbrite'), ('eventbrite.co.uk', 'Eventbrite'), ('eventbrite.fr', 'Eventbrite'), ('eventbrite.be', 'Eventbrite'), ('shotgun.live', 'Shotgun'), ('posh.vip', 'Posh'), ('tix.africa', 'Tix Africa'), ('jetronticket.com', 'Jetron'),
              ('ticketmaster.com', 'Ticketmaster'), ('dice.fm', 'DICE'), ('facebook.com', 'Facebook'), ('instagram.com', 'Instagram')) h(host, name)
           WHERE r.last_scanned_at IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_out) d WHERE d ->> 'coverage' = 'weekly')
             AND EXISTS (SELECT 1 FROM public.city_report_search_sets q, jsonb_array_elements_text(q.searches) t(query) WHERE q.key = r.search_set AND split_part(split_part(t.query, ' ', 1), '/', 1) = 'site:' || h.host)
          UNION ALL
          SELECT i ->> 'key' AS key, CASE WHEN i ->> 'source' = 'mingla' THEN 'Mingla' ELSE l ->> 'name' END AS name
            FROM jsonb_array_elements(v_out) d CROSS JOIN LATERAL jsonb_array_elements(d -> 'events') i LEFT JOIN LATERAL jsonb_array_elements(i -> 'links') l ON true) s
         WHERE s.name IS NOT NULL GROUP BY s.name) q), '[]'::jsonb),
    'hidden', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', h.item_key, 'title', COALESCE(w.title, m.title)) ORDER BY h.created_at) FROM public.city_report_hidden h
        LEFT JOIN public.city_report_events w ON h.item_key = 'w:' || w.id LEFT JOIN public.events m ON h.item_key = 'm:' || m.id AND public.city_report_listing_public(m.id)
        WHERE h.brand_id = p_brand_id AND h.report_id = r.id AND COALESCE(w.title, m.title) IS NOT NULL), '[]'::jsonb));
END
$f$;

CREATE FUNCTION public.city_report_hide_item(p_brand_id uuid, p_report_id uuid, p_item_key text, p_hidden boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF auth.uid() IS NULL OR p_brand_id IS NULL OR public.biz_brand_effective_rank(p_brand_id, auth.uid()) < 1 THEN
    RAISE EXCEPTION 'city_report_not_allowed' USING ERRCODE = '42501';
  END IF;
  IF p_hidden THEN
    IF NOT EXISTS (SELECT 1 FROM public.city_report_events w WHERE p_item_key = 'w:' || w.id AND w.report_id = p_report_id)
       AND NOT EXISTS (SELECT 1 FROM public.events m WHERE p_item_key = 'm:' || m.id AND public.city_report_listing_public(m.id)) THEN
      RAISE EXCEPTION 'city_report_item_not_found' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.city_report_hidden (brand_id, report_id, item_key) VALUES (p_brand_id, p_report_id, p_item_key) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.city_report_hidden WHERE brand_id = p_brand_id AND report_id = p_report_id AND item_key = p_item_key;
  END IF;
  RETURN p_hidden;
END
$f$;

-- 7. Admin -------------------------------------------------------------------------------------------------------------

CREATE FUNCTION public.admin_city_report_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT jsonb_build_object('visible', c.visible, 'scanning', c.scanning, 'cap_microusd', c.monthly_cap_microusd, 'spent_microusd', public.city_report_spent(v_month),
      'searches', (SELECT COALESCE(sum(j.searches_used), 0) FROM public.city_report_jobs j WHERE j.created_at >= v_month),
      'date_checks', (SELECT count(*) FROM public.city_report_jobs j WHERE j.kind = 'date' AND j.created_at >= v_month),
      'can_check_dates', public.city_report_can_afford('date', now()), 'can_scan', public.city_report_can_afford('weekly', now()),
      'cities', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'country_code', r.country_code, 'origin', r.origin, 'state', r.state, 'last_scanned_at', r.last_scanned_at,
          'shared_with', (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM public.city_report_places p JOIN public.seeding_cities s ON s.id = p.seeding_city_id WHERE p.report_id = r.id AND s.name <> r.name),
          'events', (SELECT count(*) FROM public.city_report_events w WHERE w.report_id = r.id AND w.ends_on >= current_date),
          'scan', (SELECT jsonb_build_object('state', j.state, 'error', j.error, 'attempts', j.attempts, 'week_start', j.week_start) FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind <> 'date' ORDER BY j.week_start DESC LIMIT 1),
          'failed_dates', (SELECT count(*) FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.target_date >= current_date AND j.state = 'failed')) ORDER BY r.name) FROM public.city_reports r), '[]'::jsonb))
    FROM public.city_report_settings c);
END
$f$;

CREATE FUNCTION public.admin_city_report_set(p_visible boolean DEFAULT NULL, p_scanning boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501'; END IF;
  UPDATE public.city_report_settings SET visible = COALESCE(p_visible, visible), scanning = COALESCE(p_scanning, scanning), updated_at = now() WHERE id;
  RETURN public.admin_city_report_overview();
END
$f$;

-- "Try again": gives a failed scan another attempt, inside the same cap.
CREATE FUNCTION public.admin_city_report_retry(p_report_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501'; END IF;
  -- attempts keeps counting so every paid attempt keeps its own spend row; one more is allowed.
  UPDATE public.city_report_jobs SET state = 'queued', run_after = now(), error = NULL, finished_at = NULL WHERE report_id = p_report_id AND state = 'failed'
     AND (target_date >= current_date OR week_start = (SELECT max(x.week_start) FROM public.city_report_jobs x WHERE x.report_id = p_report_id));
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.city_report_kick();
  RETURN true;
END
$f$;

-- 8. Who may call what ----------------------------------------------------------------------------------------------------

DO $grants$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'city\_report\_%' OR p.proname LIKE 'admin\_city\_report\_%') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname IN ('city_report_read', 'city_report_hide_item', 'admin_city_report_overview', 'admin_city_report_set', 'admin_city_report_retry') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END
$grants$;

DO $cron$
BEGIN
  IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regnamespace('vault') IS NULL THEN
    RAISE EXCEPTION 'issue_5023_city_report_tick needs the cron, net and vault schemas';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_5023_city_report_tick') THEN PERFORM cron.unschedule('issue_5023_city_report_tick'); END IF;
  PERFORM cron.schedule('issue_5023_city_report_tick', '11-59/15 * * * *', 'SELECT public.city_report_tick();');
END
$cron$;

DO $registry$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE NOTICE 'Issue #5023: no scheduled-job registry here; the City report job is not registered.';
    RETURN;
  END IF;
  INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
    ('issue_5023_city_report_tick', '11-59/15 * * * *', true, 'C', false, '20290319055023_issue_5023_city_report.sql', 'live')
  ON CONFLICT (jobname) DO UPDATE
    SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
        money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
END
$registry$;

-- The address-privacy register (#2489, #3081): every object that applies the shared rule is on it.
DO $carrier$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind) VALUES
      ('city_report_night', 'function')
    ON CONFLICT (object_name) DO NOTHING;
  END IF;
END
$carrier$;

COMMIT;
