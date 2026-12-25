-- Issue #5023: City report. One shared weekly report per city of what else is on.
--
-- A city has one report, shared by every host there. It opens when Mingla launches the city or when a
-- host has something on in it. Each Monday at 4 AM local time the worker searches the sites on its list and
-- reads a few public "what's on" pages. Admin can turn a city off and change its sites and pages. A date
-- further out gets 2 searches, once, for everyone. Public Mingla listings are read live and never stored.
--
-- Rules (declared in issue_5023_city_report.implementor.pg17.test.sql):
--   * Hosts read only through city_report_read; every table is server-only.
--   * Only what the public page shows leaves the database: no draft, private, hidden, cancelled, online,
--     trip, unlisted RSVP or internal-brand listing, no hidden address, no sales or guest numbers.
--   * Every paid attempt reserves its cost first. Once the month reaches the cap nothing new starts, and
--     date checks can never use the money the remaining Mondays need.
--   * No new secret and no Google. A ticket or social site's own pages are never opened, and any other page
--     only when its robots file allows it.
--   * A city that Admin turned off is not scanned and not shown, whoever hosts there.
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
  date_reserve_microusd bigint NOT NULL DEFAULT 8000 CHECK (date_reserve_microusd > 0),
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
  place text,                                              -- what to call the city beside a site, such as "Durham NC"
  general jsonb NOT NULL CHECK (jsonb_typeof(general) = 'array' AND jsonb_array_length(general) BETWEEN 1 AND 8),  -- whole-web searches
  shared jsonb NOT NULL CHECK (jsonb_typeof(shared) = 'array' AND jsonb_array_length(shared) BETWEEN 1 AND 3),     -- searches the small sites share
  -- [{host, name, searches, q?, slots?}]: searches 0 means checked together with others, up to five a search.
  sites jsonb NOT NULL CHECK (jsonb_typeof(sites) = 'array' AND jsonb_array_length(sites) <= 30)
);

CREATE TABLE public.city_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
  timezone text NOT NULL,
  center_lat double precision NOT NULL CHECK (center_lat BETWEEN -90 AND 90),
  center_lng double precision NOT NULL CHECK (center_lng BETWEEN -180 AND 180),
  origin text NOT NULL CHECK (origin IN ('launched', 'host', 'admin')),
  is_on boolean NOT NULL DEFAULT true,              -- Admin's switch; off means not scanned and not shown
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused')),
  search_set text NOT NULL REFERENCES public.city_report_search_sets(key),
  pages jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(pages) = 'array' AND jsonb_array_length(pages) <= 4),  -- "what's on" pages Admin chose
  pages_read jsonb NOT NULL DEFAULT '[]',          -- the last scan's pages: [{url, title, chosen, error}]
  opened_by_brand uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  last_scanned_at timestamptz,
  covered_through date,                            -- the last date the weekly scans cover
  last_needed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX city_reports_search_set_idx ON public.city_reports (search_set);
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
  kind text NOT NULL CHECK (kind IN ('weekly', 'first', 'date', 'manual', 'try')),  -- manual: Admin's "Scan now"; try: one site, before it is added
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
  site text,                                       -- the site a try looks at
  result jsonb,                                    -- and what it found
  error text,
  requested_by_brand uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((kind = 'date') = (target_date IS NOT NULL)),
  CHECK ((kind = 'date') = (week_start IS NULL)),
  CHECK ((kind = 'try') = (site IS NOT NULL))
);
-- One scan per city per week and one check per city per date, for every host.
CREATE UNIQUE INDEX city_report_jobs_week_uidx ON public.city_report_jobs (report_id, week_start) WHERE kind IN ('weekly', 'first');
CREATE INDEX city_report_jobs_report_idx ON public.city_report_jobs (report_id, created_at);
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

-- Every change Admin makes, with what it replaced, so it can be undone while nothing newer sits on top.
CREATE TABLE public.city_report_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('visible', 'scanning', 'on', 'sites', 'list', 'added', 'undo')),
  report_id uuid REFERENCES public.city_reports(id) ON DELETE CASCADE,
  list_key text REFERENCES public.city_report_search_sets(key),
  before jsonb,
  after jsonb,
  undo_of bigint REFERENCES public.city_report_changes(id),
  undone boolean NOT NULL DEFAULT false,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX city_report_changes_report_idx ON public.city_report_changes (report_id);
CREATE INDEX city_report_changes_list_idx ON public.city_report_changes (list_key);
CREATE INDEX city_report_changes_undo_idx ON public.city_report_changes (undo_of);

DO $lock$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['city_report_settings','city_report_search_sets','city_reports','city_report_places','city_report_jobs','city_report_spend','city_report_events','city_report_hidden','city_report_changes'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$lock$;

-- 2. Search lists -----------------------------------------------------------------------------------------
-- {city}, {w1}..{w4} = the next four Saturdays, {m1}/{m2} = this scan's months, {m} = the one most of
-- its days fall in, {date} = the date checked, {place} = the list's own name for the city.
-- Tuned in Serper on 24 Dec 2026. Six whole-web searches first (four weekends, then headline concerts, then
-- arenas and stadiums, which a plain search misses), then eight on the platforms that work there.

-- The platforms we know: the name shown (the scanner's siteOf says the same) and where their event pages sit.
CREATE FUNCTION public.city_report_platform(p_host text)
RETURNS TABLE (name text, q text) LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT x.name, COALESCE(x.q, p_host) FROM (VALUES
    ('eventbrite.com', 'Eventbrite', 'eventbrite.com/e'), ('eventbrite.co.uk', 'Eventbrite', 'eventbrite.co.uk/e'), ('eventbrite.fr', 'Eventbrite', 'eventbrite.fr/e'), ('eventbrite.be', 'Eventbrite', 'eventbrite.be/e'),
    ('eventbrite.ca', 'Eventbrite', 'eventbrite.ca/e'), ('eventbrite.de', 'Eventbrite', 'eventbrite.de/e'), ('eventbrite.es', 'Eventbrite', 'eventbrite.es/e'), ('eventbrite.ie', 'Eventbrite', 'eventbrite.ie/e'),
    ('posh.vip', 'Posh', 'posh.vip/e'), ('tix.africa', 'Tix Africa', NULL), ('jetronticket.com', 'Jetron', NULL), ('egotickets.com', 'eGotickets', NULL), ('tikkets.io', 'Tikkets', NULL), ('ariiyatickets.com', 'Ariiya', NULL), ('fixr.co', 'Fixr', NULL),
    ('ticketmaster.com', 'Ticketmaster', NULL), ('ticketmaster.co.uk', 'Ticketmaster', NULL), ('ticketmaster.ca', 'Ticketmaster', NULL), ('ticketmaster.fr', 'Ticketmaster', NULL), ('ticketmaster.be', 'Ticketmaster', NULL), ('axs.com', 'AXS', NULL), ('etix.com', 'Etix', NULL),
    ('luma.com', 'Luma', NULL), ('lu.ma', 'Luma', NULL), ('partiful.com', 'Partiful', NULL), ('dice.fm', 'DICE', NULL), ('ra.co', 'Resident Advisor', NULL), ('shotgun.live', 'Shotgun', NULL), ('skiddle.com', 'Skiddle', NULL), ('designmynight.com', 'DesignMyNight', NULL), ('fatsoma.com', 'Fatsoma', NULL),
    ('billetweb.fr', 'Billetweb', NULL), ('helloasso.com', 'HelloAsso', NULL), ('instagram.com', 'Instagram', NULL), ('facebook.com', 'Facebook', 'facebook.com/events'), ('tiktok.com', 'TikTok', NULL), ('allevents.in', 'AllEvents', NULL),
    ('bandsintown.com', 'Bandsintown', NULL), ('songkick.com', 'Songkick', NULL), ('seatgeek.com', 'SeatGeek', NULL)) x(host, name, q) WHERE x.host = p_host;
$f$;

-- What a site's own searches ask, first to fourth, unless its list says otherwise.
CREATE FUNCTION public.city_report_slots(p_host text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT CASE WHEN p_host = 'instagram.com' THEN ARRAY['{place} event tickets {m1}', '{place} event tickets {m2}', '{place} party concert {w1}', '{place} festival show {w3}']
              WHEN p_host LIKE 'ticketmaster.%' THEN ARRAY['{place} {m}', '{place} {m1}', '{place} {m2}', '{place} {w2}']
              ELSE ARRAY['{place} {m1}', '{place} {m2}', '{place} {w2}', '{place} {w3}'] END;
$f$;

-- How many searches a list spends on one scan.
CREATE FUNCTION public.city_report_count(p_general jsonb, p_shared jsonb, p_sites jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT (jsonb_array_length(p_general) + COALESCE(sum((e ->> 'searches')::integer), 0)
       + CASE WHEN count(*) FILTER (WHERE (e ->> 'searches')::integer = 0) = 0 THEN 0
              ELSE greatest(jsonb_array_length(p_shared), ceil(count(*) FILTER (WHERE (e ->> 'searches')::integer = 0) / 5.0)) END)::integer
    FROM jsonb_array_elements(p_sites) e;
$f$;

-- The searches themselves, still holding {city} and the dates, which the scanner fills in.
CREATE FUNCTION public.city_report_searches(s public.city_report_search_sets, p_date boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' AS $f$
  WITH x AS (SELECT t.o, 'site:' || COALESCE(t.e ->> 'q', t.e ->> 'host') AS q, (t.e ->> 'searches')::integer AS n,
                    ARRAY(SELECT jsonb_array_elements_text(COALESCE(t.e -> 'slots', '[]'))) AS own, public.city_report_slots(t.e ->> 'host') AS usual
               FROM jsonb_array_elements(s.sites) WITH ORDINALITY t(e, o)),
  small AS (SELECT q, o, (row_number() OVER (ORDER BY o) - 1) / 5 AS c FROM x WHERE n = 0),
  packs AS (SELECT c, string_agg(q, ' OR ' ORDER BY o) AS q, count(*) OVER () AS packs FROM small GROUP BY c),
  lines AS (
    SELECT 1 AS part, g.o AS a, 0::bigint AS b, g.v AS line FROM jsonb_array_elements_text(s.general) WITH ORDINALITY g(v, o) WHERE NOT p_date
    UNION ALL
    SELECT 2, x.o, k.b, x.q || ' ' || k.slot FROM x CROSS JOIN LATERAL
      (SELECT u.slot, u.b FROM unnest(x.own || ARRAY(SELECT v FROM unnest(x.usual) WITH ORDINALITY d(v, i) WHERE v <> ALL (x.own) ORDER BY i)) WITH ORDINALITY u(slot, b) WHERE u.b <= x.n) k WHERE NOT p_date
    UNION ALL
    SELECT 3, i, 0, (s.shared ->> (i / p.packs)::integer) || ' (' || p.q || ')'
      FROM packs p, generate_series(0, greatest(jsonb_array_length(s.shared), (SELECT count(*) FROM packs)) - 1) i WHERE NOT p_date AND i % p.packs = p.c
    UNION ALL
    SELECT 1, 1, 0, CASE s.language WHEN 'fr' THEN 'événements soirée concert {city} {date}' ELSE 'events in {city} {date}' END WHERE p_date
    UNION ALL
    SELECT 2, 1, 0, '{place} {date} (' || string_agg(z.q, ' OR ' ORDER BY z.n DESC, z.o) || ')' FROM (SELECT * FROM x ORDER BY n DESC, o LIMIT 5) z WHERE p_date HAVING count(*) > 0)
  SELECT jsonb_agg(replace(line, '{place}', COALESCE(s.place, '{city}')) ORDER BY part, a, b) FROM lines;
$f$;

-- 'host/path|searches|slot|slot': a site as the lists below write it.
CREATE FUNCTION pg_temp.city_set(p_key text, p_country text, p_city text, p_lang text, p_place text, p_shared text[], p_sites text[], p_general text DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.city_report_search_sets (key, country_code, city_name, language, place, general, shared, sites)
  SELECT p_key, p_country, p_city, p_lang, p_place,
         to_jsonb(CASE p_lang WHEN 'fr' THEN ARRAY['événements soirée concert {city} {w1}', 'événements soirée concert {city} {w2}', 'événements soirée concert {city} {w3}', 'événements soirée concert {city} {w4}',
                    'concerts et festivals à {city} {w1}', '{city} arena et stade programme {m} matchs concerts billets']
                  ELSE ARRAY['events in {city} {w1}', 'events in {city} {w2}', 'events in {city} {w3}', 'events in {city} {w4}',
                    'concerts and festivals in {city} {w1}', '{city} arena and stadium schedule {m} home games tickets'] END || CASE WHEN p_general IS NULL THEN '{}' ELSE ARRAY[p_general] END),
         to_jsonb(p_shared),
         (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('host', split_part(k.f[1], '/', 1), 'name', (SELECT p.name FROM public.city_report_platform(split_part(k.f[1], '/', 1)) p),
             'q', NULLIF(k.f[1], split_part(k.f[1], '/', 1)), 'searches', k.f[2]::integer, 'slots', CASE WHEN cardinality(k.f) > 2 THEN to_jsonb(k.f[3:]) END)) ORDER BY k.o)
            FROM (SELECT string_to_array(v, '|') AS f, o FROM unnest(p_sites) WITH ORDINALITY u(v, o)) k);
$f$;

SELECT pg_temp.city_set('ng-lagos', NULL, 'Lagos', 'en', NULL, ARRAY['{place} {m1}', '{place} {m2}'],
  ARRAY['eventbrite.com/e|2', 'tix.africa|2', 'jetronticket.com|1', 'instagram.com|1', 'egotickets.com|0', 'tikkets.io|0', 'ariiyatickets.com|0', 'fixr.co|0']);
SELECT pg_temp.city_set('ng-' || lower(c), NULL, c, 'en', NULL, ARRAY['{place} {m1}', '{place} {m2}'],
  ARRAY['tix.africa|2', 'eventbrite.com/e|2', 'instagram.com|2|{place} event tickets {m1}|{place} party concert {w2}', 'egotickets.com|0', 'tikkets.io|0', 'jetronticket.com|0', 'ariiyatickets.com|0'])
FROM unnest(ARRAY['Abuja', 'Ibadan']) c;
SELECT pg_temp.city_set('ng', 'NG', NULL, 'en', NULL, ARRAY['{place} {m1}', '{place} {m2}'],
  ARRAY['tix.africa|1', 'eventbrite.com/e|1', 'instagram.com|4', 'egotickets.com|0', 'tikkets.io|0', 'jetronticket.com|0', 'ariiyatickets.com|0']);
SELECT pg_temp.city_set('us', 'US', NULL, 'en', NULL, ARRAY['{place} {m1}'],
  ARRAY['eventbrite.com/e|2', 'posh.vip/e|2', 'ticketmaster.com|1', 'instagram.com|1', 'axs.com|0', 'etix.com|0', 'luma.com|0', 'partiful.com|0'], 'biggest concerts and shows in {place} {m}');
SELECT pg_temp.city_set('us-durham', NULL, 'Durham', 'en', 'Durham NC', ARRAY['{place} {m1}'],
  ARRAY['eventbrite.com/e|3', 'posh.vip/e|1', 'ticketmaster.com|1', 'instagram.com|1', 'axs.com|0', 'etix.com|0', 'luma.com|0', 'partiful.com|0'], 'biggest concerts and shows in {place} {m}');
SELECT pg_temp.city_set('us-washington', NULL, 'Washington', 'en', 'Washington DC', ARRAY['{place} {w1}', '{place} {w3}'],
  ARRAY['posh.vip/e|2', 'eventbrite.com/e|2', 'ticketmaster.com|1', 'instagram.com|1', 'dice.fm|0', 'ra.co|0', 'luma.com|0', 'partiful.com|0']);
SELECT pg_temp.city_set('us-fort-lauderdale', NULL, 'Fort Lauderdale', 'en', NULL, ARRAY['{place} {m1}'],
  ARRAY['posh.vip/e|3', 'eventbrite.com/e|2', 'ticketmaster.com|1', 'instagram.com|1', 'dice.fm|0', 'ra.co|0', 'luma.com|0', 'partiful.com|0']);
SELECT pg_temp.city_set('us-new-york', NULL, 'New York', 'en', NULL, ARRAY['{place} {w1}', '{place} {w3}'],
  ARRAY['posh.vip/e|3|{place} {m1}|{place} {m2}|Brooklyn {m1}', 'eventbrite.com/e|2', 'ticketmaster.com|1', 'dice.fm|0', 'ra.co|0', 'luma.com|0', 'partiful.com|0', 'shotgun.live|0']);
SELECT pg_temp.city_set('gb', 'GB', NULL, 'en', NULL, ARRAY['{place} {w1}', '{place} {w2}', '{place} {w4}'],
  ARRAY['eventbrite.co.uk/e|2', 'dice.fm/event|2|{place} {w1}|{place} {w3}', 'instagram.com|1', 'skiddle.com|0', 'ra.co|0', 'designmynight.com|0', 'fatsoma.com|0', 'fixr.co|0']);
SELECT pg_temp.city_set('fr', 'FR', NULL, 'fr', NULL, ARRAY['{place} {w1}', '{place} {w2}', '{place} {w4}'],
  ARRAY['shotgun.live|3', 'eventbrite.fr/e|2', 'dice.fm|0', 'ra.co|0', 'billetweb.fr|0', 'helloasso.com|0', 'luma.com|0']);
SELECT pg_temp.city_set('be', 'BE', NULL, 'en', NULL, ARRAY['{place} {m1}', '{place} {m2}', '{place} {w1}'],
  ARRAY['eventbrite.be/e|3', 'facebook.com/events|2', 'shotgun.live|0', 'ra.co|0', 'dice.fm|0', 'luma.com|0']);
SELECT pg_temp.city_set('any', NULL, NULL, 'en', NULL, ARRAY['{place} {m1}'],
  ARRAY['eventbrite.com|2', 'facebook.com/events|2', 'instagram.com|2', 'dice.fm|0', 'ra.co|0', 'luma.com|0', 'partiful.com|0', 'ticketmaster.com|0', 'shotgun.live|0', 'posh.vip|0', 'tix.africa|0']);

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
      WHEN 'DE' THEN 'Europe/Berlin' WHEN 'ES' THEN 'Europe/Madrid' WHEN 'IE' THEN 'Europe/Dublin' WHEN 'IT' THEN 'Europe/Rome' WHEN 'NL' THEN 'Europe/Amsterdam' WHEN 'PT' THEN 'Europe/Lisbon' WHEN 'CH' THEN 'Europe/Zurich' WHEN 'AT' THEN 'Europe/Vienna'
      WHEN 'GH' THEN 'Africa/Accra' WHEN 'KE' THEN 'Africa/Nairobi' WHEN 'ZA' THEN 'Africa/Johannesburg'
      WHEN 'CA' THEN CASE WHEN p_lng > -90 THEN 'America/Toronto' WHEN p_lng > -102 THEN 'America/Winnipeg' WHEN p_lng > -114.6 THEN 'America/Edmonton' ELSE 'America/Vancouver' END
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

-- What a scan of this city may cost at most, or usually costs. One search more than its list finds the pages to
-- read. The worker's own limits (its test proves it) keep every attempt inside the first figure.
CREATE FUNCTION public.city_report_scan_cost(p_report uuid, p_typical boolean)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT CASE WHEN p_typical THEN 3000 + 1000 * n.n ELSE 10000 + 1400 * n.n END::bigint
    FROM (SELECT 1 + COALESCE((SELECT public.city_report_count(s.general, s.shared, s.sites) FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = p_report), 20) AS n) n;
$f$;

-- What this month's remaining Monday scans will need, this week's included until it has run. First scans,
-- "Scan now", site tries and date checks may not touch it.
CREATE FUNCTION public.city_report_monday_money(p_now timestamptz)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE(sum((SELECT count(*) FROM generate_series(public.city_report_week(r.timezone, p_now) + 7, (date_trunc('month', p_now AT TIME ZONE 'UTC') + interval '1 month - 1 day')::date, interval '7 days'))
                      * public.city_report_scan_cost(r.id, true)
                    + CASE WHEN EXISTS (SELECT 1 FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind = 'weekly' AND j.state = 'queued' AND j.week_start = public.city_report_week(r.timezone, p_now))
                           THEN public.city_report_scan_cost(r.id, false) ELSE 0 END), 0)::bigint
    FROM public.city_reports r WHERE r.state = 'active' AND r.is_on;
$f$;

-- With no report named, a scan is priced at the longest list allowed.
CREATE FUNCTION public.city_report_can_afford(p_kind text, p_now timestamptz, p_report uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT c.scanning AND public.city_report_spent(date_trunc('month', p_now AT TIME ZONE 'UTC')::date)
       + CASE WHEN p_kind IN ('date', 'try') THEN c.date_reserve_microusd ELSE public.city_report_scan_cost(p_report, false) END
       + CASE p_kind WHEN 'weekly' THEN 0 ELSE public.city_report_monday_money(p_now) END <= c.monthly_cap_microusd
    FROM public.city_report_settings c;
$f$;

-- 4. Opening cities and queueing work -------------------------------------------------------------------------

CREATE FUNCTION public.city_report_country_list(p_country text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT COALESCE((SELECT s.key FROM public.city_report_search_sets s WHERE s.country_code = p_country LIMIT 1), 'any');
$f$;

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
    -- A city turned off in Admin stays off, whatever country the caller names for that spot.
    SELECT r.id INTO v_id FROM public.city_reports r WHERE NOT r.is_on AND public.city_report_km(p_lat, p_lng, r.center_lat, r.center_lng) <= 40
     ORDER BY public.city_report_km(p_lat, p_lng, r.center_lat, r.center_lng), r.id LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  INSERT INTO public.city_reports (name, country_code, timezone, center_lat, center_lng, origin, opened_by_brand, search_set, last_needed_at, created_at)
  VALUES (v_name, v_country, v_zone, p_lat, p_lng, p_origin, p_brand,
    COALESCE((SELECT s.key FROM public.city_report_search_sets s WHERE public.city_report_norm(s.city_name) = public.city_report_norm(v_name) AND s.key LIKE lower(v_country) || '-%' LIMIT 1),
             public.city_report_country_list(v_country)), p_now, p_now)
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
    FROM public.city_reports r WHERE r.state = 'active' AND r.is_on
  ON CONFLICT DO NOTHING;

  -- A missed week or a passed date is never paid for late.
  UPDATE public.city_report_jobs j SET state = 'failed', error = 'too_late', finished_at = p_now
    FROM public.city_reports r WHERE r.id = j.report_id AND j.state IN ('queued', 'prepared')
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
  DELETE FROM public.city_report_jobs WHERE kind = 'try' AND created_at < p_now - interval '7 days';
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
            'language', s.language, 'site', j.site,
            'searches', CASE WHEN j.kind = 'try' THEN jsonb_build_array('site:' || COALESCE((SELECT p.q FROM public.city_report_platform(j.site) p), j.site) || ' ' || replace((public.city_report_slots(j.site))[1], '{place}', COALESCE(s.place, '{city}')))
                             ELSE public.city_report_searches(s, j.kind = 'date') END,
            'page_search', CASE WHEN j.kind NOT IN ('date', 'try') THEN CASE s.language WHEN 'fr' THEN '{city} agenda concerts et soirées {m1} liste dates lieux' ELSE '{city} concerts and events {m1} full list dates venues' END END,
            'pages', r.pages, 'sites', (SELECT COALESCE(jsonb_agg(e ->> 'host'), '[]') FROM jsonb_array_elements(s.sites) e))
            FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = j.report_id);
END
$f$;

-- Search results are in; the weekly job now waits for the cheaper overnight AI.
CREATE FUNCTION public.city_report_prepared(p_job uuid, p_attempt integer, p_candidates jsonb, p_searches integer)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  UPDATE public.city_report_jobs SET state = 'prepared', candidates = p_candidates, searches_used = searches_used + p_searches, lease_until = NULL
   WHERE id = p_job AND attempts = p_attempt AND state = 'running' RETURNING true;
$f$;

-- Taking the prepared scans marks them running, so two workers never pay for the same batch. A city that was turned
-- off, or every scan stopped, since the searches ran is not sent to the AI.
CREATE FUNCTION public.city_report_take_prepared(p_now timestamptz DEFAULT now())
RETURNS TABLE (id uuid, attempt integer, candidates jsonb) LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  UPDATE public.city_report_jobs j SET state = 'running', batch_tries = batch_tries + 1, lease_until = p_now + interval '8 minutes' WHERE j.state = 'prepared' AND j.batch_tries < 2
     AND (SELECT c.scanning FROM public.city_report_settings c) AND EXISTS (SELECT 1 FROM public.city_reports r WHERE r.id = j.report_id AND r.is_on AND r.state = 'active') RETURNING j.id, j.attempts, j.candidates;
$f$;

CREATE FUNCTION public.city_report_batched(p_jobs uuid[], p_batch text)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  WITH u AS (UPDATE public.city_report_jobs SET state = 'waiting', batch_id = p_batch, batched_at = now(), lease_until = NULL, run_after = now() + interval '5 minutes'
              WHERE id = ANY (p_jobs) AND state = 'running' AND candidates IS NOT NULL RETURNING 1) SELECT count(*)::integer FROM u;
$f$;

CREATE FUNCTION public.city_report_waiting(p_now timestamptz DEFAULT now())
RETURNS TABLE (id uuid, attempt integer, candidates jsonb, batch_id text, batch_tries integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT j.id, j.attempts, j.candidates, j.batch_id, j.batch_tries::integer FROM public.city_report_jobs j WHERE j.state = 'waiting' AND j.run_after <= p_now ORDER BY j.created_at LIMIT 200;
$f$;

CREATE FUNCTION public.city_report_finish(p_job uuid, p_attempt integer, p_events jsonb, p_actual_microusd bigint, p_searches integer DEFAULT 0, p_pages jsonb DEFAULT NULL, p_now timestamptz DEFAULT now())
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
  -- One result at a time for a city, so two scans that found the same event never both add it.
  SELECT x.* INTO r FROM public.city_reports x WHERE x.id = (SELECT y.report_id FROM public.city_report_jobs y WHERE y.id = p_job) FOR NO KEY UPDATE;
  SELECT x.* INTO j FROM public.city_report_jobs x WHERE x.id = p_job AND x.attempts = p_attempt AND x.state IN ('running', 'waiting') AND x.kind <> 'try' FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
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
    UPDATE public.city_reports SET last_scanned_at = p_now, pages_read = COALESCE(p_pages, '[]'), covered_through = greatest(COALESCE(covered_through, v_to), v_to) WHERE id = r.id;
  END IF;
  RETURN v_n;
END
$f$;

-- A try saves what it found beside itself; nothing reaches the report.
CREATE FUNCTION public.city_report_tried(p_job uuid, p_attempt integer, p_result jsonb, p_actual_microusd bigint, p_searches integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  UPDATE public.city_report_jobs SET state = 'done', result = p_result, searches_used = searches_used + p_searches, error = NULL, lease_until = NULL, finished_at = now()
   WHERE id = p_job AND attempts = p_attempt AND state = 'running' AND kind = 'try';
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = p_job AND attempt = p_attempt;
  RETURN true;
END
$f$;

-- p_actual_microusd is what the failed attempt really cost. Unknown keeps the full reservation.
CREATE FUNCTION public.city_report_fail(p_job uuid, p_attempt integer, p_error text, p_actual_microusd bigint DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_state text;
BEGIN
  -- Somebody is watching a site try, so it says at once that it failed.
  UPDATE public.city_report_jobs SET state = CASE WHEN attempts >= 3 OR kind = 'try' THEN 'failed' ELSE 'queued' END, error = left(p_error, 200), candidates = NULL, batch_id = NULL, batch_tries = 0, batched_at = NULL, lease_until = NULL,
         run_after = p_now + (CASE WHEN kind = 'weekly' THEN interval '30 minutes' ELSE interval '2 minutes' END) * attempts, finished_at = CASE WHEN attempts >= 3 OR kind = 'try' THEN p_now END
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
  -- Turned off in Admin: nothing is shown, and nobody hosting there can start it again.
  IF NOT r.is_on THEN RETURN v_blank || jsonb_build_object('state', 'off'); END IF;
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
  SELECT * INTO j FROM public.city_report_jobs x WHERE x.report_id = r.id AND x.kind NOT IN ('date', 'try') ORDER BY x.created_at DESC LIMIT 1;
  v_state := CASE WHEN r.last_scanned_at IS NOT NULL THEN 'ready'
                  WHEN j.state = 'failed' THEN 'scan_failed'
                  WHEN j.state = 'queued' AND NOT public.city_report_can_afford('first', v_now, r.id) THEN 'paused_budget' ELSE 'first_scan' END;
  RETURN v_blank || jsonb_build_object('state', v_state, 'city', r.name, 'report_id', r.id, 'timezone', r.timezone, 'self', v_self, 'dates', v_out, 'checked_at', r.last_scanned_at,
    -- Monday's scan has until the evening to land before the report says it is late.
    'stale', r.last_scanned_at IS NOT NULL AND public.city_report_week(r.timezone, r.last_scanned_at) < public.city_report_week(r.timezone, v_now - interval '14 hours'),
    'thin', r.last_scanned_at IS NOT NULL AND (SELECT count(*) FROM public.city_report_events w WHERE w.report_id = r.id AND w.ends_on >= v_today) < 5,
    'budget_resets_on', CASE WHEN NOT public.city_report_can_afford('date', v_now) THEN (date_trunc('month', v_now AT TIME ZONE 'UTC') + interval '1 month')::date END,
    -- A platform we searched and found nothing on counts 0, so a host can see it was checked.
    'sources', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', q.name, 'count', q.n) ORDER BY q.n DESC, q.name) FROM (
        SELECT s.name, count(DISTINCT s.key) AS n FROM (
          SELECT NULL::text AS key, t ->> 'name' AS name FROM public.city_report_search_sets q CROSS JOIN LATERAL jsonb_array_elements(q.sites) t
           WHERE q.key = r.search_set AND (t ->> 'searches')::integer > 0 AND r.last_scanned_at IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_out) d WHERE d ->> 'coverage' = 'weekly')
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
-- Refusals are plain codes the page turns into words: city_report_changed (someone else saved first), _bad_site,
-- _duplicate_site, _too_many, _bad_page, _off, _scanned_today, _scanning, _no_money, _too_many_tries, _near.

CREATE FUNCTION public.city_report_admin_only()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501'; END IF;
END
$f$;

CREATE FUNCTION public.city_report_is_country_list(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT p_key = 'any' OR EXISTS (SELECT 1 FROM public.city_report_search_sets s WHERE s.key = p_key AND s.country_code IS NOT NULL);
$f$;

-- What an Admin change can touch, as it stands now. A save names the state it started from, and an undo checks nothing
-- newer sits on top, both by comparing this.
CREATE FUNCTION public.city_report_snap(p_kind text, p_report uuid, p_list text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT CASE p_kind
    WHEN 'visible' THEN (SELECT to_jsonb(c.visible) FROM public.city_report_settings c)
    WHEN 'scanning' THEN (SELECT to_jsonb(c.scanning) FROM public.city_report_settings c)
    WHEN 'on' THEN (SELECT to_jsonb(r.is_on) FROM public.city_reports r WHERE r.id = p_report)
    WHEN 'sites' THEN (SELECT jsonb_build_object('list', r.search_set, 'sites', CASE WHEN NOT public.city_report_is_country_list(r.search_set) THEN s.sites END, 'pages', r.pages)
                         FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = p_report)
    WHEN 'list' THEN (SELECT s.sites FROM public.city_report_search_sets s WHERE s.key = p_list) END;
$f$;

CREATE FUNCTION public.city_report_log(p_kind text, p_report uuid, p_list text, p_before jsonb, p_undo_of bigint DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  INSERT INTO public.city_report_changes (kind, report_id, list_key, before, after, undo_of, changed_by)
  SELECT p_kind, p_report, p_list, p_before, a.v, p_undo_of, auth.uid() FROM (SELECT public.city_report_snap(p_kind, p_report, p_list) AS v) a
   WHERE p_kind IN ('added', 'undo') OR a.v IS DISTINCT FROM p_before;
$f$;

-- Only a site's address and its number of searches come from the page. Its name and tuned searches stay ours.
CREATE FUNCTION public.city_report_clean_sites(p_new jsonb, p_old jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO '' AS $f$
DECLARE v jsonb;
BEGIN
  IF jsonb_typeof(p_new) IS DISTINCT FROM 'array' OR jsonb_array_length(p_new) > 30 THEN RAISE EXCEPTION 'city_report_bad_site' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_new) e WHERE COALESCE(e ->> 'host', '') !~ '^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$' OR char_length(e ->> 'host') > 80
       OR e ->> 'host' ~ '(^|\.)(google\.[a-z.]+|usemingla\.com|mingla\.[a-z]+)$' OR COALESCE(e ->> 'searches', '') !~ '^[0-4]$') THEN
    RAISE EXCEPTION 'city_report_bad_site' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT e ->> 'host') <> count(*) FROM jsonb_array_elements(p_new) e) THEN RAISE EXCEPTION 'city_report_duplicate_site' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(COALESCE((SELECT k.v FROM jsonb_array_elements(p_old) k(v) WHERE k.v ->> 'host' = t.e ->> 'host' LIMIT 1),
           (SELECT jsonb_build_object('host', t.e ->> 'host', 'name', p.name, 'q', p.q) FROM public.city_report_platform(t.e ->> 'host') p),
           jsonb_build_object('host', t.e ->> 'host', 'name', left(t.e ->> 'host', 40))) || jsonb_build_object('searches', (t.e ->> 'searches')::integer) ORDER BY t.o), '[]') INTO v
    FROM jsonb_array_elements(p_new) WITH ORDINALITY t(e, o);
  RETURN v;
END
$f$;

CREATE FUNCTION public.city_report_check_count(p_key text, p_sites jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF (SELECT public.city_report_count(s.general, s.shared, p_sites) FROM public.city_report_search_sets s WHERE s.key = p_key) > 20 THEN RAISE EXCEPTION 'city_report_too_many' USING ERRCODE = '22023'; END IF;
END
$f$;

CREATE FUNCTION public.admin_city_report_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM public.city_report_admin_only();
  RETURN (WITH hosts AS MATERIALIZED ( -- which sites gave real events in the last four weeks
      SELECT w.report_id, regexp_replace(split_part(split_part(l ->> 'url', '://', 2), '/', 1), '^www\.', '') AS host, count(DISTINCT w.id) AS n
        FROM public.city_report_events w CROSS JOIN LATERAL jsonb_array_elements(w.links) l WHERE w.last_seen_at > now() - interval '28 days' GROUP BY 1, 2)
    SELECT jsonb_build_object('visible', c.visible, 'scanning', c.scanning, 'cap_microusd', c.monthly_cap_microusd, 'spent_microusd', public.city_report_spent(v_month),
      'searches', (SELECT COALESCE(sum(j.searches_used), 0) FROM public.city_report_jobs j WHERE j.created_at >= v_month),
      'date_checks', (SELECT count(*) FROM public.city_report_jobs j WHERE j.kind = 'date' AND j.created_at >= v_month),
      'can_check_dates', public.city_report_can_afford('date', now()), 'can_scan', public.city_report_can_afford('weekly', now()),
      'cities', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'country_code', r.country_code, 'timezone', r.timezone, 'origin', r.origin, 'state', r.state, 'is_on', r.is_on, 'last_scanned_at', r.last_scanned_at,
          'shared_with', (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM public.city_report_places p JOIN public.seeding_cities s ON s.id = p.seeding_city_id WHERE p.report_id = r.id AND s.name <> r.name),
          'events', (SELECT count(*) FROM public.city_report_events w WHERE w.report_id = r.id AND w.ends_on >= current_date),
          'scan', (SELECT jsonb_build_object('state', j.state, 'error', j.error, 'attempts', j.attempts, 'week_start', j.week_start) FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind NOT IN ('date', 'try') ORDER BY j.created_at DESC LIMIT 1),
          'failed_dates', (SELECT count(*) FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.target_date >= current_date AND j.state = 'failed'),
          'scanned_today', EXISTS (SELECT 1 FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind = 'manual' AND (j.created_at AT TIME ZONE r.timezone)::date = (now() AT TIME ZONE r.timezone)::date),
          'recent_scans', (SELECT count(*) FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind NOT IN ('date', 'try') AND j.state = 'done' AND j.finished_at > now() - interval '28 days'),
          'list', r.search_set, 'country_list', public.city_report_country_list(r.country_code), 'general_searches', jsonb_array_length(s.general), 'shared_searches', jsonb_array_length(s.shared),
          'rev', md5(public.city_report_snap('sites', r.id, NULL)::text || s.sites::text),
          'sites', (SELECT COALESCE(jsonb_agg(jsonb_build_object('host', t.e ->> 'host', 'name', t.e ->> 'name', 'searches', (t.e ->> 'searches')::integer, 'events', COALESCE(h.n, 0)) ORDER BY t.o), '[]')
                      FROM jsonb_array_elements(s.sites) WITH ORDINALITY t(e, o) LEFT JOIN hosts h ON h.report_id = r.id AND h.host = t.e ->> 'host'),
          'pages', r.pages, 'pages_read', r.pages_read,
          -- Outlets that gave real events lately and are not on the list yet.
          'suggested', (SELECT COALESCE(jsonb_agg(jsonb_build_object('host', q.host, 'events', q.n) ORDER BY q.n DESC, q.host), '[]') FROM (SELECT h.host, h.n FROM hosts h WHERE h.report_id = r.id
                          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.sites) e WHERE e ->> 'host' = h.host) AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.pages_read) p WHERE split_part(regexp_replace(p ->> 'url', '^https://(www\.)?', ''), '/', 1) = h.host)
                          ORDER BY h.n DESC, h.host LIMIT 5) q)) ORDER BY r.name)
        FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set), '[]'::jsonb),
      'lists', (SELECT jsonb_agg(jsonb_build_object('key', s.key, 'country_code', s.country_code, 'general_searches', jsonb_array_length(s.general), 'shared_searches', jsonb_array_length(s.shared), 'rev', md5(s.sites::text),
          'sites', (SELECT COALESCE(jsonb_agg(jsonb_build_object('host', t.e ->> 'host', 'name', t.e ->> 'name', 'searches', (t.e ->> 'searches')::integer) ORDER BY t.o), '[]') FROM jsonb_array_elements(s.sites) WITH ORDINALITY t(e, o)),
          'used_by', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) ORDER BY r.name), '[]') FROM public.city_reports r WHERE r.search_set = s.key)) ORDER BY (s.key = 'any'), s.key)
        FROM public.city_report_search_sets s WHERE public.city_report_is_country_list(s.key)),
      'changes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'city', r.name, 'list', x.list_key, 'before', x.before, 'after', x.after, 'at', x.changed_at, 'mine', x.changed_by = auth.uid(), 'by', u.email,
          'undid', (SELECT jsonb_build_object('kind', o.kind, 'before', o.before, 'after', o.after) FROM public.city_report_changes o WHERE o.id = x.undo_of), 'undone', x.undone,
          'can_undo', NOT x.undone AND x.kind NOT IN ('added', 'undo') AND public.city_report_snap(x.kind, x.report_id, x.list_key) = x.after) ORDER BY x.id DESC), '[]')
        FROM (SELECT * FROM public.city_report_changes ORDER BY id DESC LIMIT 60) x LEFT JOIN public.city_reports r ON r.id = x.report_id LEFT JOIN auth.users u ON u.id = x.changed_by),
      -- Cities we know that have no report, for "Add a city".
      'addable', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'country_code', s.country_code, 'list', public.city_report_country_list(s.country_code)) ORDER BY s.name), '[]') FROM public.seeding_cities s
          WHERE NOT s.is_live_for_consumers AND NOT EXISTS (SELECT 1 FROM public.city_reports r WHERE public.city_report_km(s.center_lat, s.center_lng, r.center_lat, r.center_lng) <= 20)))
    FROM public.city_report_settings c);
END
$f$;

CREATE FUNCTION public.admin_city_report_set(p_visible boolean DEFAULT NULL, p_scanning boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_visible jsonb; v_scanning jsonb;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM 1 FROM public.city_report_settings FOR UPDATE;
  v_visible := public.city_report_snap('visible', NULL, NULL); v_scanning := public.city_report_snap('scanning', NULL, NULL);
  UPDATE public.city_report_settings SET visible = COALESCE(p_visible, visible), scanning = COALESCE(p_scanning, scanning), updated_at = now() WHERE id;
  PERFORM public.city_report_log('visible', NULL, NULL, v_visible);
  PERFORM public.city_report_log('scanning', NULL, NULL, v_scanning);
  RETURN public.admin_city_report_overview();
END
$f$;

-- "Try again": gives a failed scan another attempt, inside the same cap.
CREATE FUNCTION public.admin_city_report_retry(p_report_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  PERFORM public.city_report_admin_only();
  -- attempts keeps counting so every paid attempt keeps its own spend row; one more is allowed.
  UPDATE public.city_report_jobs SET state = 'queued', run_after = now(), error = NULL, finished_at = NULL WHERE report_id = p_report_id AND state = 'failed'
     AND (target_date >= current_date OR id = (SELECT x.id FROM public.city_report_jobs x WHERE x.report_id = p_report_id AND x.kind NOT IN ('date', 'try') ORDER BY x.created_at DESC LIMIT 1));
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.city_report_kick();
  RETURN true;
END
$f$;

-- One city's switch. On: this week's scan is queued at once.
CREATE FUNCTION public.city_report_turn(p_report uuid, p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  UPDATE public.city_reports SET is_on = p_on, state = CASE WHEN p_on THEN 'active' ELSE state END, last_needed_at = CASE WHEN p_on THEN now() ELSE last_needed_at END WHERE id = p_report;
  IF p_on THEN
    INSERT INTO public.city_report_jobs (report_id, kind, week_start) SELECT r.id, 'first', public.city_report_week(r.timezone, now()) FROM public.city_reports r WHERE r.id = p_report ON CONFLICT DO NOTHING;
    PERFORM public.city_report_kick();
  END IF;
END
$f$;

CREATE FUNCTION public.admin_city_report_switch(p_report_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_before jsonb;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM 1 FROM public.city_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND OR p_on IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  v_before := public.city_report_snap('on', p_report_id, NULL);
  IF v_before <> to_jsonb(p_on) THEN
    PERFORM public.city_report_turn(p_report_id, p_on);
    PERFORM public.city_report_log('on', p_report_id, NULL, v_before);
  END IF;
  RETURN public.admin_city_report_overview();
END
$f$;

-- "Scan now": a whole scan outside its Monday, once a day for a city, never with the Mondays' money.
CREATE FUNCTION public.city_report_scan_now(p_report uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE r public.city_reports;
BEGIN
  SELECT * INTO r FROM public.city_reports WHERE id = p_report FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  IF NOT r.is_on THEN RAISE EXCEPTION 'city_report_off' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind NOT IN ('date', 'try') AND j.state NOT IN ('done', 'failed')) THEN RAISE EXCEPTION 'city_report_scanning' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.city_report_jobs j WHERE j.report_id = r.id AND j.kind = 'manual' AND (j.created_at AT TIME ZONE r.timezone)::date = (now() AT TIME ZONE r.timezone)::date) THEN RAISE EXCEPTION 'city_report_scanned_today' USING ERRCODE = '22023'; END IF;
  IF NOT public.city_report_can_afford('manual', now(), r.id) THEN RAISE EXCEPTION 'city_report_no_money' USING ERRCODE = '22023'; END IF;
  UPDATE public.city_reports SET state = 'active', last_needed_at = now() WHERE id = r.id;
  INSERT INTO public.city_report_jobs (report_id, kind, week_start) VALUES (r.id, 'manual', public.city_report_week(r.timezone, now()));
  PERFORM public.city_report_kick();
END
$f$;

CREATE FUNCTION public.admin_city_report_scan(p_report_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM public.city_report_scan_now(p_report_id);
  RETURN public.admin_city_report_overview();
END
$f$;

-- Gives a city its own list: the one it already owns, or a copy of the list it follows.
CREATE FUNCTION public.city_report_own_list(p_report uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_from text := (SELECT r.search_set FROM public.city_reports r WHERE r.id = p_report); v_key text := 'r-' || p_report;
BEGIN
  IF NOT public.city_report_is_country_list(v_from) AND NOT EXISTS (SELECT 1 FROM public.city_reports r WHERE r.search_set = v_from AND r.id <> p_report) THEN RETURN v_from; END IF;
  INSERT INTO public.city_report_search_sets (key, language, place, general, shared, sites) SELECT v_key, s.language, s.place, s.general, s.shared, s.sites FROM public.city_report_search_sets s WHERE s.key = v_from
  ON CONFLICT (key) DO UPDATE SET language = EXCLUDED.language, place = EXCLUDED.place, general = EXCLUDED.general, shared = EXCLUDED.shared, sites = EXCLUDED.sites;
  UPDATE public.city_reports SET search_set = v_key WHERE id = p_report;
  RETURN v_key;
END
$f$;

-- p_sites null leaves the sites as they are, p_pages null the pages. p_rev is what the page was showing.
CREATE FUNCTION public.admin_city_report_save(p_report_id uuid, p_rev text, p_sites jsonb DEFAULT NULL, p_pages jsonb DEFAULT NULL, p_scan boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_before jsonb; v_old jsonb; v_sites jsonb; v_key text;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_lists', 0));
  v_before := public.city_report_snap('sites', p_report_id, NULL);
  IF v_before IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT s.sites INTO v_old FROM public.city_report_search_sets s WHERE s.key = v_before ->> 'list';
  IF md5(v_before::text || v_old::text) IS DISTINCT FROM p_rev THEN RAISE EXCEPTION 'city_report_changed' USING ERRCODE = 'PT409'; END IF;
  IF p_sites IS NOT NULL THEN
    v_sites := public.city_report_clean_sites(p_sites, v_old);
    IF v_sites <> v_old THEN
      PERFORM public.city_report_check_count(v_before ->> 'list', v_sites);
      v_key := public.city_report_own_list(p_report_id);
      UPDATE public.city_report_search_sets SET sites = v_sites WHERE key = v_key;
    END IF;
  END IF;
  IF p_pages IS NOT NULL THEN
    IF jsonb_typeof(p_pages) <> 'array' OR jsonb_array_length(p_pages) > 4 OR (SELECT count(DISTINCT u) <> count(*) FROM jsonb_array_elements(p_pages) u)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_pages) u WHERE jsonb_typeof(u) <> 'string' OR char_length(u #>> '{}') > 300 OR u #>> '{}' !~ '^https://[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}(/[^\s"<>\\]*)?$'
            OR EXISTS (SELECT 1 FROM public.city_report_platform(regexp_replace(split_part(split_part(u #>> '{}', '://', 2), '/', 1), '^www\.', '')))) THEN
      RAISE EXCEPTION 'city_report_bad_page' USING ERRCODE = '22023';
    END IF;
    UPDATE public.city_reports SET pages = p_pages WHERE id = p_report_id;
  END IF;
  PERFORM public.city_report_log('sites', p_report_id, NULL, v_before);
  IF p_scan THEN PERFORM public.city_report_scan_now(p_report_id); END IF;
  RETURN public.admin_city_report_overview();
END
$f$;

-- A country's list: every city that follows it changes with it.
CREATE FUNCTION public.admin_city_report_save_list(p_key text, p_rev text, p_sites jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_before jsonb; v_sites jsonb;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_lists', 0));
  IF NOT public.city_report_is_country_list(p_key) THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  v_before := public.city_report_snap('list', NULL, p_key);
  IF md5(v_before::text) IS DISTINCT FROM p_rev THEN RAISE EXCEPTION 'city_report_changed' USING ERRCODE = 'PT409'; END IF;
  v_sites := public.city_report_clean_sites(p_sites, v_before);
  PERFORM public.city_report_check_count(p_key, v_sites);
  UPDATE public.city_report_search_sets SET sites = v_sites WHERE key = p_key;
  PERFORM public.city_report_log('list', NULL, p_key, v_before);
  RETURN public.admin_city_report_overview();
END
$f$;

-- Back to the country's list.
CREATE FUNCTION public.admin_city_report_follow(p_report_id uuid, p_rev text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_before jsonb;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_lists', 0));
  v_before := public.city_report_snap('sites', p_report_id, NULL);
  IF v_before IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  IF md5(v_before::text || (SELECT s.sites::text FROM public.city_report_search_sets s WHERE s.key = v_before ->> 'list')) IS DISTINCT FROM p_rev THEN RAISE EXCEPTION 'city_report_changed' USING ERRCODE = 'PT409'; END IF;
  UPDATE public.city_reports SET search_set = public.city_report_country_list(country_code) WHERE id = p_report_id;
  PERFORM public.city_report_log('sites', p_report_id, NULL, v_before);
  RETURN public.admin_city_report_overview();
END
$f$;

-- A city before its launch. It starts from its country's list, or from a copy of another city's sites.
CREATE FUNCTION public.admin_city_report_add(p_city_id uuid, p_on boolean, p_copy_report uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE c public.seeding_cities; v_id uuid; v_near text; v_key text; v_sites jsonb;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_lists', 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_open', 0));
  SELECT * INTO c FROM public.seeding_cities WHERE id = p_city_id;
  IF c.id IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT r.name INTO v_near FROM public.city_reports r WHERE public.city_report_km(c.center_lat, c.center_lng, r.center_lat, r.center_lng) <= 20 LIMIT 1;
  IF v_near IS NOT NULL THEN RAISE EXCEPTION 'city_report_near' USING ERRCODE = '22023', DETAIL = v_near; END IF;
  v_id := public.city_report_open(c.name, c.country_code, c.center_lat, c.center_lng, NULL, 'admin', NULL, now());
  IF v_id IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_copy_report IS NOT NULL THEN
    -- Searches written for the other city's name, such as "Brooklyn", stay behind.
    SELECT COALESCE(jsonb_agg(CASE WHEN t.e ? 'slots' AND (t.e -> 'slots')::text ~ '"(?![^"]*\{place\})[^"]+"' THEN t.e - 'slots' ELSE t.e END ORDER BY t.o), '[]') INTO v_sites
      FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set CROSS JOIN LATERAL jsonb_array_elements(s.sites) WITH ORDINALITY t(e, o) WHERE r.id = p_copy_report;
    v_key := public.city_report_own_list(v_id);
    PERFORM public.city_report_check_count(v_key, v_sites);
    UPDATE public.city_report_search_sets SET sites = v_sites WHERE key = v_key;
  END IF;
  IF p_on IS NOT TRUE THEN UPDATE public.city_reports SET is_on = false WHERE id = v_id; ELSE PERFORM public.city_report_kick(); END IF;
  PERFORM public.city_report_log('added', v_id, NULL, NULL);
  RETURN public.admin_city_report_overview() || jsonb_build_object('added', v_id);
END
$f$;

CREATE FUNCTION public.admin_city_report_undo(p_change_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE x public.city_report_changes;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_lists', 0));
  SELECT * INTO x FROM public.city_report_changes WHERE id = p_change_id FOR UPDATE;
  IF x.id IS NULL OR x.kind IN ('added', 'undo') THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  IF x.undone OR public.city_report_snap(x.kind, x.report_id, x.list_key) IS DISTINCT FROM x.after THEN RAISE EXCEPTION 'city_report_changed' USING ERRCODE = 'PT409'; END IF;
  CASE x.kind
    WHEN 'visible' THEN UPDATE public.city_report_settings SET visible = (x.before #>> '{}')::boolean, updated_at = now() WHERE id;
    WHEN 'scanning' THEN UPDATE public.city_report_settings SET scanning = (x.before #>> '{}')::boolean, updated_at = now() WHERE id;
    WHEN 'on' THEN PERFORM public.city_report_turn(x.report_id, (x.before #>> '{}')::boolean);
    WHEN 'list' THEN UPDATE public.city_report_search_sets SET sites = x.before WHERE key = x.list_key;
    WHEN 'sites' THEN
      -- The list this city goes back to may have a new user since, whose own changes stay as they are.
      IF EXISTS (SELECT 1 FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set
                  WHERE r.search_set = x.before ->> 'list' AND r.id <> x.report_id AND jsonb_typeof(x.before -> 'sites') = 'array' AND s.sites <> x.before -> 'sites') THEN
        RAISE EXCEPTION 'city_report_changed' USING ERRCODE = 'PT409';
      END IF;
      UPDATE public.city_reports SET search_set = x.before ->> 'list', pages = x.before -> 'pages' WHERE id = x.report_id;
      IF jsonb_typeof(x.before -> 'sites') = 'array' THEN UPDATE public.city_report_search_sets SET sites = x.before -> 'sites' WHERE key = x.before ->> 'list'; END IF;
  END CASE;
  UPDATE public.city_report_changes SET undone = true WHERE id = x.id;
  PERFORM public.city_report_log('undo', x.report_id, x.list_key, NULL, x.id);
  RETURN public.admin_city_report_overview();
END
$f$;

-- One search on one site, so Admin can see what it brings before adding it. Works for a city that is still off.
CREATE FUNCTION public.admin_city_report_try(p_report_id uuid, p_site text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_id uuid;
BEGIN
  PERFORM public.city_report_admin_only();
  PERFORM public.city_report_clean_sites(jsonb_build_array(jsonb_build_object('host', p_site, 'searches', 1)), '[]');
  PERFORM pg_advisory_xact_lock(hashtextextended('city_report_try', 0));
  IF (SELECT count(*) FROM public.city_report_jobs j WHERE j.kind = 'try' AND j.created_at > now() - interval '1 day') >= 40 THEN RAISE EXCEPTION 'city_report_too_many_tries' USING ERRCODE = '22023'; END IF;
  IF NOT public.city_report_can_afford('try', now()) THEN RAISE EXCEPTION 'city_report_no_money' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.city_report_jobs (report_id, kind, week_start, site) SELECT r.id, 'try', public.city_report_week(r.timezone, now()), p_site FROM public.city_reports r WHERE r.id = p_report_id RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'city_report_not_found' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.city_report_kick();
  RETURN v_id;
END
$f$;

CREATE FUNCTION public.admin_city_report_try_result(p_try_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  PERFORM public.city_report_admin_only();
  RETURN (SELECT jsonb_build_object('state', j.state, 'error', j.error, 'site', j.site, 'result', j.result) FROM public.city_report_jobs j WHERE j.id = p_try_id AND j.kind = 'try');
END
$f$;

-- 8. Who may call what ----------------------------------------------------------------------------------------------------

DO $grants$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'city\_report\_%' OR p.proname LIKE 'admin\_city\_report\_%') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname IN ('city_report_read', 'city_report_hide_item', 'admin_city_report_overview', 'admin_city_report_set', 'admin_city_report_retry', 'admin_city_report_switch', 'admin_city_report_save',
                     'admin_city_report_save_list', 'admin_city_report_follow', 'admin_city_report_scan', 'admin_city_report_add', 'admin_city_report_undo', 'admin_city_report_try', 'admin_city_report_try_result') THEN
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
    ('issue_5023_city_report_tick', '11-59/15 * * * *', true, 'C', false, '20290320004023_issue_5023_city_report.sql', 'live')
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
