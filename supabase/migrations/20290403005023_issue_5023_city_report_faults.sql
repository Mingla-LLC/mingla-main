-- Issue #5023: the faults found by hand on 28 Dec 2026. Events from the next town, listings nobody goes out to, and one event
-- under two names. (Nights saved on the day they end are put right by the scanner.) Nothing is deleted: what is wrong or
-- repeated leaves the report by losing its proof, as before.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Town limits. Distance cannot tell: Cary's comedy club is nearer to Durham's centre, and Aventura is as near to Fort
-- Lauderdale as Sunrise is. So each report names the nearby towns that are not in it.
ALTER TABLE public.city_reports ADD COLUMN away text[] NOT NULL DEFAULT '{}';
UPDATE public.city_reports r SET away = v.away FROM (VALUES
  ('US', 'Durham', ARRAY['Raleigh', 'Cary', 'Apex', 'Morrisville']),
  ('US', 'Raleigh', ARRAY['Durham', 'Chapel Hill', 'Carrboro']),
  ('US', 'Fort Lauderdale', ARRAY['Miami', 'Miami Beach', 'Miami Gardens', 'North Miami', 'North Miami Beach', 'Miami Lakes', 'Aventura', 'Sunny Isles Beach', 'Doral', 'Medley', 'Hialeah', 'Coral Gables', 'Boca Raton', 'Delray Beach']),
  ('BE', 'Brussels', ARRAY['Mechelen', 'Malines', 'Leuven', 'Louvain', 'Louvain-la-Neuve', 'Aalst', 'Alost', 'Dendermonde', 'Wavre', 'Waver', 'Gembloux', 'Sint-Niklaas'])) v(country, name, away)
 WHERE r.country_code = v.country AND r.name = v.name;

-- 2. One place under two names. A hall inside a centre, and a name people shorten.
CREATE TABLE public.city_report_venue_names (
  name text PRIMARY KEY CHECK (name ~ '^[a-z0-9 ]+$'),
  venue text NOT NULL CHECK (venue ~ '^[a-z0-9 ]+$')
);
ALTER TABLE public.city_report_venue_names ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.city_report_venue_names FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.city_report_venue_names TO service_role;
INSERT INTO public.city_report_venue_names (name, venue) VALUES
  ('dpac', 'durham performing arts center'),
  ('meymandi concert hall', 'martin marietta center for the performing arts'),
  ('fletcher opera theater', 'martin marietta center for the performing arts'),
  ('kennedy theatre', 'martin marietta center for the performing arts'),
  ('raleigh memorial auditorium', 'martin marietta center for the performing arts');

-- The place as compared: its fuller name, and nothing for a street address, which says no name at all.
CREATE FUNCTION public.city_report_place(p text)
RETURNS text LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT COALESCE((SELECT v.venue FROM public.city_report_venue_names v WHERE v.name = n.n),
                  CASE WHEN n.n !~ '^[0-9]+ ([a-z0-9]+ ){1,4}(st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|way|nw|ne|sw|se)( (nw|ne|sw|se))?$' THEN NULLIF(n.n, '') END)
    FROM (SELECT public.city_report_norm(p) AS n) n;
$f$;

CREATE OR REPLACE FUNCTION public.city_report_venue_fits(p_a text, p_b text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $f$
DECLARE
  a text;
  b text;
BEGIN
  IF p_a IS NULL OR p_b IS NULL OR p_a = p_b THEN RETURN true; END IF;
  a := public.city_report_place(p_a); b := public.city_report_place(p_b);
  IF a IS NULL OR b IS NULL THEN RETURN true; END IF;
  -- "Lenovo Center" is not "Durham Performing Arts Center" for both being a center.
  a := COALESCE(NULLIF(btrim(regexp_replace(a, '\m(the|center|centre|theatre|theater|hall|arena|stadium|club|at|of|for)\M ?', '', 'g')), ''), a);
  b := COALESCE(NULLIF(btrim(regexp_replace(b, '\m(the|center|centre|theatre|theater|hall|arena|stadium|club|at|of|for)\M ?', '', 'g')), ''), b);
  RETURN greatest(extensions.word_similarity(a, b), extensions.word_similarity(b, a)) >= 0.5;
END
$f$;

-- 3. The words that tell one event from another. "Slava's Snowshow" and "Slavas Snowshow" are the same words.
CREATE OR REPLACE FUNCTION public.city_report_name_words(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT COALESCE(array_agg(DISTINCT CASE WHEN w ~ '[^s]s$' AND length(w) > 3 THEN left(w, -1) ELSE w END), '{}') FROM regexp_split_to_table(p, ' ') w
   WHERE w <> '' AND w !~ '^(20[0-9][0-9]|the|a|an|at|in|of|and|with|vs|v|versus|live|concert|cine|tour|touring|presents|by|featuring|feat|ft|special|guest|guests|s|on|for|to|du|de|des|la|le|les|best|more|tribute|hommage|strings|meets|band|tba)$';
$f$;

-- What is on, without who puts it on: "PineCone Presents: Michael Cleveland", "North Carolina Symphony - Mendelssohn & Strauss".
CREATE FUNCTION public.city_report_act(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT regexp_replace(regexp_replace(p, '^.* presents? (?=[^ ]+)', ''), '^.*\m(symphony|orchestra|philharmonic) (?=[^ ]+ [^ ]+)', '');
$f$;

-- Words that are on half the posters of a week. With no place given they prove nothing.
CREATE FUNCTION public.city_report_common(p text[])
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT count(*)::integer FROM unnest(p) w WHERE w !~ '^(new|year|eve|day|nye|night|party|countdown|christma|xma|holiday|festival|fest|december|january|celebration|gala|dinner|brunch|carnival|music|comedy|show|big|[0-9]+)$';
$f$;

-- Do two names say themselves that they are two events? The women's game is not the men's, the under-21s are not the first team,
-- and the after party is not the show.
CREATE FUNCTION public.city_report_unlike(p_a text, p_b text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  SELECT (p_a ~ '\m(women|womens|ladies)\M') <> (p_b ~ '\m(women|womens|ladies)\M') OR (p_a ~ '\mafter ?party\M') <> (p_b ~ '\mafter ?party\M')
      OR substring(p_a FROM '\m(?:u|under) ?([12][0-9])s?\M') IS DISTINCT FROM substring(p_b FROM '\m(?:u|under) ?([12][0-9])s?\M');
$f$;

-- One team under two names: "Pitt" is "Pittsburgh Panthers", and one name adds to the other. The Knicks and the Rangers are both
-- "New York", but each has a word the other lacks. Ohio is not Ohio State.
CREATE FUNCTION public.city_report_team(p_a text, p_b text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  WITH s AS (SELECT x.k, w FROM (VALUES (1, p_a), (2, p_b)) x(k, side), unnest(public.city_report_name_words(regexp_replace(regexp_replace(x.side, '\mnc\M', 'north carolina', 'g'), '\mman (?=(united|utd|city)\M)', 'manchester ', 'g'))) w
              WHERE w !~ '^(men|women|basketball|football|hockey|soccer|volleyball|wrestling|baseball|lacrosse|university|college|north|south|pride|night)$'),
  p AS (SELECT s.k, s.w, EXISTS (SELECT 1 FROM s o WHERE o.k <> s.k AND (o.w = s.w OR (least(length(o.w), length(s.w)) >= 4 AND (o.w LIKE s.w || '%' OR s.w LIKE o.w || '%')))) AS met FROM s)
  SELECT EXISTS (SELECT 1 FROM p WHERE p.met) AND (NOT EXISTS (SELECT 1 FROM p WHERE p.k = 1 AND NOT p.met) OR NOT EXISTS (SELECT 1 FROM p WHERE p.k = 2 AND NOT p.met))
     AND (replace(p_a, 'golden state', '') ~ '\mstate\M') = (replace(p_b, 'golden state', '') ~ '\mstate\M');
$f$;

-- A match is its two teams. "Duke Men's Basketball vs Pitt" is "Duke Blue Devils vs. Pittsburgh Panthers". Null when one of the
-- names is not a match; false when they are two matches.
CREATE FUNCTION public.city_report_match(p_a text, p_b text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $f$
DECLARE
  a text[] := regexp_split_to_array(p_a, ' (?:vs|v|versus) ');
  b text[] := regexp_split_to_array(p_b, ' (?:vs|v|versus) ');
  c_sport CONSTANT text := '\m(basketball|football|hockey|soccer|volleyball|wrestling|baseball|lacrosse)\M';
BEGIN
  IF cardinality(a) <> 2 OR cardinality(b) <> 2 THEN RETURN NULL; END IF;
  IF substring(p_a FROM c_sport) <> substring(p_b FROM c_sport) THEN RETURN false; END IF;
  RETURN (public.city_report_team(a[1], b[1]) AND public.city_report_team(a[2], b[2])) OR (public.city_report_team(a[1], b[2]) AND public.city_report_team(a[2], b[1]));
END
$f$;

-- One event under two names, on days the caller has compared.
CREATE OR REPLACE FUNCTION public.city_report_repeat(p_a text, p_venue_a text, p_time_a time, p_b text, p_venue_b text, p_time_b time)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $f$
DECLARE
  a text[];
  b text[];
  v_known boolean;
  v_apart boolean := COALESCE(abs(extract(epoch FROM p_time_a - p_time_b)) > 5400, false);
  v_inside boolean;
  v_alike boolean;
  v_shared boolean;
  v_match boolean;
  v_few integer;
  v_act boolean := false;
  c_set CONSTANT text := '\m(early|late) (set|show|seating|session)\M';
BEGIN
  IF p_a = p_b THEN RETURN true; END IF;
  a := public.city_report_name_words(p_a); b := public.city_report_name_words(p_b);
  v_alike := extensions.similarity(p_a, p_b) >= 0.6;
  IF NOT a && b AND NOT v_alike THEN RETURN false; END IF;
  IF public.city_report_unlike(p_a, p_b) THEN RETURN false; END IF;
  -- The late set is its own, unless the hour says it is the same one.
  IF substring(p_a FROM c_set) IS DISTINCT FROM substring(p_b FROM c_set) AND p_time_a IS DISTINCT FROM p_time_b THEN RETURN false; END IF;
  -- Two teams meet once a day, though two sites can give hours a little apart.
  IF p_a ~ ' (vs|v|versus) ' AND p_b ~ ' (vs|v|versus) ' THEN
    v_match := public.city_report_match(p_a, p_b);
    IF v_match IS NOT NULL THEN RETURN v_match AND COALESCE(abs(extract(epoch FROM p_time_a - p_time_b)) <= 10800, true) AND public.city_report_venue_fits(p_venue_a, p_venue_b); END IF;
  END IF;
  v_inside := a <@ b OR b <@ a;
  v_few := least(cardinality(a), cardinality(b));
  IF NOT v_inside OR v_few = 0 THEN
    v_act := true;
    a := public.city_report_name_words(public.city_report_act(p_a)); b := public.city_report_name_words(public.city_report_act(p_b));
    v_inside := a <@ b OR b <@ a;
    v_few := least(cardinality(a), cardinality(b));
  END IF;
  v_inside := v_inside AND v_few >= 1;
  -- One room, one hour, and most of the name.
  v_shared := p_time_a IS NOT NULL AND p_time_b IS NOT NULL AND p_time_a = p_time_b AND public.city_report_common(ARRAY(SELECT unnest(a) INTERSECT SELECT unnest(b))) >= 3;
  -- Nearly every pair of a busy night ends here, before its places are looked up.
  IF NOT (v_inside OR v_alike OR v_shared) OR (v_apart AND NOT (v_inside AND v_few >= 3)) THEN RETURN false; END IF;
  IF NOT public.city_report_venue_fits(p_venue_a, p_venue_b) THEN RETURN false; END IF;
  v_known := public.city_report_place(p_venue_a) IS NOT NULL AND public.city_report_place(p_venue_b) IS NOT NULL;
  -- A tribute to an artist is not the artist, unless both are in one room at one hour. Candlelight calls all its shows tributes.
  IF (p_a ~ '\mtributes?\M') <> (p_b ~ '\mtributes?\M') AND NOT (p_a ~ '^candlelight ' AND p_b ~ '^candlelight ') AND NOT COALESCE(v_known AND p_time_a = p_time_b, false) THEN RETURN false; END IF;
  -- Two shows a day are one entry, so two sites can give two hours for it.
  IF v_known AND v_inside AND v_few >= 3 THEN RETURN true; END IF;
  IF v_apart THEN RETURN false; END IF;
  -- Two hosts who each present a "Comedy Night" present two.
  IF NOT v_known AND substring(p_a FROM '^(.*) presents? ') <> substring(p_b FROM '^(.*) presents? ')
     AND public.city_report_common(public.city_report_name_words(public.city_report_act(p_a))) < 2 THEN RETURN false; END IF;
  -- With a place missing, one word in common is too little, and so is "New Year's Eve", whoever presents it.
  IF v_inside AND (v_known OR least(public.city_report_common(a), public.city_report_common(b)) >= 2 OR (a = b AND p_time_a = p_time_b AND NOT v_act)) THEN RETURN true; END IF;
  IF v_alike AND public.city_report_same(p_a, NULL, p_time_a, p_b, NULL, p_time_b) THEN RETURN true; END IF;
  RETURN v_known AND v_shared;
END
$f$;

-- Is this night one of that run's? Same place, and the night's name adds nothing: "Harbour Nights with Asha Bell" is its own
-- event during "Harbour Nights". A run plays at more than one hour, so the hour only counts when a place is missing.
CREATE OR REPLACE FUNCTION public.city_report_of_run(p_night text, p_night_venue text, p_night_time time, p_run text, p_run_venue text, p_run_time time)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $f$
DECLARE
  v_run text[];
  v_night text[];
  v_known boolean;
BEGIN
  -- Nearly every pair ends here: a city has dozens of runs, and each is asked about every night.
  IF NOT string_to_array(p_night, ' ') && string_to_array(p_run, ' ') AND extensions.similarity(p_night, p_run) < 0.4 THEN RETURN false; END IF;
  v_run := public.city_report_name_words(p_run); v_night := public.city_report_name_words(p_night);
  IF cardinality(v_night) = 0 OR NOT v_night <@ v_run THEN
    IF public.city_report_act(p_night) = p_night THEN RETURN false; END IF;
    v_night := public.city_report_name_words(public.city_report_act(p_night));
    IF cardinality(v_night) = 0 OR NOT v_night <@ v_run THEN RETURN false; END IF;
  END IF;
  IF public.city_report_unlike(p_night, p_run) OR NOT public.city_report_venue_fits(p_night_venue, p_run_venue) THEN RETURN false; END IF;
  v_known := public.city_report_place(p_night_venue) IS NOT NULL AND public.city_report_place(p_run_venue) IS NOT NULL;
  IF (p_night ~ '\mtributes?\M') <> (p_run ~ '\mtributes?\M') AND NOT (p_night ~ '^candlelight ' AND p_run ~ '^candlelight ') AND NOT COALESCE(v_known AND p_night_time = p_run_time, false) THEN RETURN false; END IF;
  RETURN v_known
      OR public.city_report_repeat(p_night, p_night_venue, p_night_time, p_run, p_run_venue, p_run_time);
END
$f$;

-- 4. A scan adds events one at a time, so two that were saved apart can turn out to be one when a third arrives. After each
-- scan every pair is looked at once more. The longer run, the one with a place, or the one known first stays and takes the rest.
-- Ticketmaster's own events arrive once each, so two of those are never one, also after a page has shown one of them too.
ALTER TABLE public.city_report_events ADD COLUMN listing text;
COMMENT ON COLUMN public.city_report_events.listing IS 'Its page at Ticketmaster, once Ticketmaster has listed it.';
UPDATE public.city_report_events SET listing = links -> 0 ->> 'url' WHERE proof = 'ticketmaster';
CREATE FUNCTION public.city_report_tidy(p_report uuid, p_from date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  p record;
  v_gone uuid[] := '{}';
BEGIN
  -- The next town's, by the name of the place. "Chaussée de Wavre" and "Raleigh Rd" are streets, not towns.
  UPDATE public.city_report_events e SET proof = NULL FROM public.city_reports r
   WHERE r.id = p_report AND e.report_id = r.id AND e.proof IS NOT NULL AND e.ends_on >= p_from
     AND EXISTS (SELECT 1 FROM unnest(r.away) a WHERE public.city_report_norm(e.venue) ~ ('(?<!\m(chaussee|rue|avenue|boulevard|porte|place|route|square)( de| du| d)? )\m' || public.city_report_norm(a) || '\M(?! (rd|road|st|street|ave|avenue|blvd|boulevard|dr|drive|ln|lane|hwy|highway|pike|pkwy|parkway|way)\M)'));
  FOR p IN
    WITH e AS MATERIALIZED (SELECT x.*, public.city_report_name_words(x.title_norm) AS words, row_number() OVER (ORDER BY x.ends_on - x.starts_on DESC, (x.venue IS NULL), x.first_seen_at, x.id) AS place
                              FROM public.city_report_events x WHERE x.report_id = p_report AND x.proof IS NOT NULL AND x.ends_on >= p_from)
    SELECT k.id AS keep, o.id AS other, o.proof AS was FROM e k JOIN e o ON k.place < o.place AND k.starts_on <= o.ends_on AND o.starts_on <= k.ends_on
     WHERE (k.words && o.words OR extensions.similarity(k.title_norm, o.title_norm) >= 0.6)
       AND (k.ends_on > k.starts_on OR k.listing IS NULL OR o.listing IS NULL OR k.listing = o.listing)
       AND CASE WHEN k.ends_on > k.starts_on AND o.ends_on = o.starts_on THEN public.city_report_of_run(o.title_norm, o.venue, o.start_time, k.title_norm, k.venue, k.start_time)
                ELSE public.city_report_repeat(k.title_norm, k.venue, k.start_time, o.title_norm, o.venue, o.start_time) END
     ORDER BY k.place, o.place LOOP
    CONTINUE WHEN p.keep = ANY (v_gone) OR p.other = ANY (v_gone);
    v_gone := v_gone || p.other;
    -- The other goes first: the two may share a name and, once joined, a day.
    UPDATE public.city_report_events x SET proof = NULL WHERE x.id = p.other;
    UPDATE public.city_report_events x SET venue = COALESCE(x.venue, o.venue), price = COALESCE(x.price, o.price), big = x.big OR o.big, listing = COALESCE(x.listing, o.listing),
           -- Of two shows in one night, the first. A night ends at 3 AM.
           start_time = CASE WHEN x.ends_on = x.starts_on AND o.start_time - interval '3 hours' < x.start_time - interval '3 hours' THEN o.start_time ELSE COALESCE(x.start_time, o.start_time) END,
           starts_on = s.day, ends_on = least(greatest(x.ends_on, o.ends_on), s.day + 60), last_seen_at = greatest(x.last_seen_at, o.last_seen_at), proof = CASE WHEN 'page' IN (x.proof, p.was) THEN 'page' ELSE x.proof END,
           confidence = CASE WHEN 'confirmed' IN (x.confidence, o.confidence) OR (SELECT count(DISTINCT l ->> 'name') FROM jsonb_array_elements(x.links || o.links) l) > 1 AND 'needs_check' NOT IN (x.confidence, o.confidence) THEN 'confirmed' ELSE x.confidence END,
           links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(x.links || o.links) WITH ORDINALITY k(v, n) ORDER BY k.v ->> 'url', k.n LIMIT 6) u)
      FROM public.city_report_events o, LATERAL (
        -- The earlier first day, unless another event of that name already starts then.
        SELECT CASE WHEN o.starts_on < k.starts_on AND NOT EXISTS (SELECT 1 FROM public.city_report_events t WHERE t.report_id = p_report AND t.proof IS NOT NULL AND t.starts_on = o.starts_on AND t.title_norm = k.title_norm)
                 THEN o.starts_on ELSE k.starts_on END AS day FROM public.city_report_events k WHERE k.id = p.keep) s
     WHERE o.id = p.other AND x.id = p.keep;
    -- A host who hid one of them hid the event.
    INSERT INTO public.city_report_hidden (brand_id, report_id, item_key) SELECT h.brand_id, h.report_id, 'w:' || p.keep FROM public.city_report_hidden h WHERE h.report_id = p_report AND h.item_key = 'w:' || p.other ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN cardinality(v_gone);
END
$f$;

-- The scanner is told which towns are away, and a finished scan keeps each Ticketmaster link and tidies up.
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
            'language', s.language, 'site', j.site, 'lat', r.center_lat, 'lng', r.center_lng, 'region', r.region, 'away', to_jsonb(r.away),
            'neighbours', (SELECT COALESCE(jsonb_agg(jsonb_build_object('lat', n.center_lat, 'lng', n.center_lng)), '[]') FROM public.city_reports n
                            WHERE n.id <> r.id AND public.city_report_km(n.center_lat, n.center_lng, r.center_lat, r.center_lng) <= 65),
            'searches', CASE WHEN j.kind = 'try' THEN jsonb_build_array('site:' || COALESCE((SELECT p.q FROM public.city_report_platform(j.site) p), j.site) || ' ' || replace((public.city_report_slots(j.site))[1], '{place}', COALESCE(s.place, '{city}')))
                             ELSE public.city_report_searches(s, j.kind = 'date') END,
            'page_search', CASE WHEN j.kind NOT IN ('date', 'try') THEN CASE s.language WHEN 'fr' THEN '{city} agenda concerts et soirées {m1} liste dates lieux' ELSE '{city} concerts and events {m1} full list dates venues' END END,
            'pages', r.pages, 'sites', (SELECT COALESCE(jsonb_agg(e ->> 'host'), '[]') FROM jsonb_array_elements(s.sites) e))
            FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = j.report_id);
END
$f$;

CREATE OR REPLACE FUNCTION public.city_report_finish(p_job uuid, p_attempt integer, p_events jsonb, p_actual_microusd bigint, p_searches integer DEFAULT 0, p_pages jsonb DEFAULT NULL, p_now timestamptz DEFAULT now(), p_listed boolean DEFAULT false)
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
  v_listing text;
  -- Two links are two events only while both are listed: a night with two shows can change its link.
  v_listed text[] := ARRAY(SELECT x -> 'links' -> 0 ->> 'url' FROM jsonb_array_elements(p_events) x WHERE x ->> 'proof' = 'ticketmaster');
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
    v_norm := left(e.norm, 160); v_listing := CASE WHEN e.proof = 'ticketmaster' THEN v_links -> 0 ->> 'url' END; v_day := e.starts_on; v_last := e.ends_on;
    IF e.start_time < '03:00' THEN
      IF v_last = v_day THEN v_last := v_last - 1; END IF;
      v_day := v_day - 1;
    END IF;
    v_last := least(v_last, v_day + 60);
    CONTINUE WHEN v_day > v_to OR v_last < v_from;
    IF e.cancelled THEN
      UPDATE public.city_report_events x SET proof = NULL WHERE x.report_id = r.id AND x.proof IS NOT NULL AND x.starts_on = v_day AND x.ends_on = v_last AND (x.listing IS NULL OR x.listing = v_listing OR x.title_norm = v_norm OR (NOT x.listing = ANY (v_listed) AND NOT EXISTS (SELECT 1 FROM public.city_report_events o WHERE o.report_id = r.id AND o.proof IS NOT NULL AND o.starts_on = v_day AND (o.listing = v_listing OR o.title_norm = v_norm)))) AND public.city_report_venue_fits(x.venue, e.venue)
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
             WHEN x.listing <> v_listing AND x.listing = ANY (v_listed) THEN false
             ELSE public.city_report_repeat(x.title_norm, x.venue, x.start_time, v_norm, e.venue, e.start_time) END
     ORDER BY extensions.similarity(x.title_norm, v_norm) DESC, x.starts_on, x.id LIMIT 1;
    IF v_id IS NULL THEN
      -- One an earlier scan could not prove takes its place back.
      SELECT x.id INTO v_id FROM public.city_report_events x WHERE x.report_id = r.id AND x.proof IS NULL AND x.starts_on = v_day AND x.title_norm = v_norm ORDER BY x.first_seen_at, x.id LIMIT 1;
      IF v_id IS NULL THEN
        INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, price, confidence, big, links, proof, listing, first_seen_at, last_seen_at)
        VALUES (r.id, left(e.title, 160), v_norm, left(e.venue, 160), e.category, v_day, v_last, e.start_time, left(e.price, 60), e.confidence, e.big, v_links, e.proof, v_listing, v_new, p_now) RETURNING id INTO v_id;
      ELSE
        UPDATE public.city_report_events x SET title = left(e.title, 160), venue = left(e.venue, 160), category = e.category, ends_on = v_last, start_time = e.start_time, price = left(e.price, 60),
               confidence = e.confidence, big = e.big, links = v_links, proof = e.proof, listing = v_listing, last_seen_at = p_now WHERE x.id = v_id;
      END IF;
    ELSE
      -- A run keeps its earliest first day, unless another event of that name already starts then.
      SELECT CASE WHEN v_day < x.starts_on AND NOT EXISTS (SELECT 1 FROM public.city_report_events o WHERE o.report_id = r.id AND o.proof IS NOT NULL AND o.starts_on = v_day AND o.title_norm = x.title_norm)
               THEN v_day ELSE x.starts_on END INTO v_start FROM public.city_report_events x WHERE x.id = v_id;
      UPDATE public.city_report_events x SET last_seen_at = p_now, venue = COALESCE(left(e.venue, 160), x.venue), start_time = COALESCE(e.start_time, x.start_time), price = COALESCE(left(e.price, 60), x.price),
             category = e.category, big = e.big OR x.big, listing = COALESCE(v_listing, x.listing), proof = CASE WHEN 'page' IN (x.proof, e.proof) THEN 'page' ELSE 'ticketmaster' END,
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
  PERFORM public.city_report_tidy(r.id, greatest(v_from, (p_now AT TIME ZONE r.timezone)::date));
  UPDATE public.city_report_jobs SET state = 'done', events_found = (SELECT count(*) FROM public.city_report_events x WHERE x.id = ANY (v_ids) AND x.proof IS NOT NULL), searches_used = searches_used + p_searches, candidates = NULL, error = NULL, lease_until = NULL, finished_at = p_now WHERE id = j.id;
  UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = j.id AND attempt = p_attempt;
  IF j.kind <> 'date' THEN
    UPDATE public.city_reports SET proven_since = COALESCE(proven_since, p_now), last_scanned_at = p_now, pages_read = COALESCE(p_pages, '[]'), covered_through = greatest(COALESCE(covered_through, v_to), v_to) WHERE id = r.id;
  END IF;
  RETURN (SELECT count(*) FROM public.city_report_events x WHERE x.id = ANY (v_ids) AND x.proof IS NOT NULL);
END
$f$;

REVOKE ALL ON FUNCTION public.city_report_unlike(text, text), public.city_report_team(text, text), public.city_report_place(text), public.city_report_act(text), public.city_report_common(text[]), public.city_report_match(text, text), public.city_report_tidy(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.city_report_unlike(text, text), public.city_report_team(text, text), public.city_report_place(text), public.city_report_act(text), public.city_report_common(text[]), public.city_report_match(text, text), public.city_report_tidy(uuid, date) TO service_role;

-- 5. What is already saved. A page's events stay until their day, so the next scan would not take these out by itself.
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof = 'page' AND e.ends_on >= current_date
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.links) l WHERE split_part(l ->> 'url', '/', 3) !~ '(conferences?-?(alerts?|index|next|monkey|lists?)\M|(^|\.)(waset\.org|idp\.com)$)');
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof = 'page' AND e.ends_on >= current_date AND e.title_norm ~ '\mhop on hop off\M|\mbillets? d entree\M|^10 experiences immersives |^presidential and national assembly election$|^rabah asma cancelled$';
-- A game's extras and a museum's daily ticket, before a real game can be joined to one of them.
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof IS NOT NULL AND e.ends_on >= current_date AND (e.title ~* '\m(pre|post)-?game (pass|free throw|photo|experience)\M' OR e.title ~ ' STANDARD$');
SELECT public.city_report_tidy(r.id, current_date) FROM public.city_reports r;

COMMIT;
