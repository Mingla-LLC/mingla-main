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

-- A match is its two teams. "Duke Men's Basketball vs Pitt" is "Duke Blue Devils vs. Pittsburgh Panthers". Null when one of the
-- names is not a match; false when they are two matches.
CREATE FUNCTION public.city_report_match(p_a text, p_b text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
  WITH t AS (SELECT regexp_split_to_array(p_a, ' (?:vs|v|versus) ') AS a, regexp_split_to_array(p_b, ' (?:vs|v|versus) ') AS b),
  s AS (SELECT x.k, ARRAY(SELECT w FROM unnest(public.city_report_name_words(x.side)) w WHERE w !~ '^(men|women|basketball|football|hockey|soccer|volleyball|wrestling|baseball|lacrosse|university|college|north|south|pride|night)$') AS w
          FROM t, LATERAL (VALUES ('a1', t.a[1]), ('a2', t.a[2]), ('b1', t.b[1]), ('b2', t.b[2])) x(k, side) WHERE cardinality(t.a) = 2 AND cardinality(t.b) = 2),
  m AS (SELECT x.k || y.k AS k FROM s x JOIN s y ON x.k LIKE 'a%' AND y.k LIKE 'b%'
         WHERE EXISTS (SELECT 1 FROM unnest(x.w) p JOIN unnest(y.w) q ON p = q OR (least(length(p), length(q)) >= 4 AND (p LIKE q || '%' OR q LIKE p || '%')))),
  g AS (SELECT substring(p_a FROM '\m(basketball|football|hockey|soccer|volleyball|wrestling|baseball|lacrosse)\M') AS a, substring(p_b FROM '\m(basketball|football|hockey|soccer|volleyball|wrestling|baseball|lacrosse)\M') AS b)
  SELECT CASE WHEN EXISTS (SELECT 1 FROM s) THEN COALESCE(g.a = g.b, true) AND ((SELECT count(*) = 2 FROM m WHERE m.k IN ('a1b1', 'a2b2')) OR (SELECT count(*) = 2 FROM m WHERE m.k IN ('a1b2', 'a2b1'))) END FROM g;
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
BEGIN
  IF p_a = p_b THEN RETURN true; END IF;
  a := public.city_report_name_words(p_a); b := public.city_report_name_words(p_b);
  v_alike := extensions.similarity(p_a, p_b) >= 0.6;
  IF NOT a && b AND NOT v_alike THEN RETURN false; END IF;
  -- The women's game is not the men's, and the after party is not the show.
  IF (p_a ~ '\m(women|womens|ladies)\M') <> (p_b ~ '\m(women|womens|ladies)\M') OR (p_a ~ '\mafter ?party\M') <> (p_b ~ '\mafter ?party\M') THEN RETURN false; END IF;
  -- Two teams meet once a day, whatever hour each site gives.
  IF p_a ~ ' (vs|v|versus) ' AND p_b ~ ' (vs|v|versus) ' THEN
    v_match := public.city_report_match(p_a, p_b);
    IF v_match IS NOT NULL THEN RETURN v_match AND public.city_report_venue_fits(p_venue_a, p_venue_b); END IF;
  END IF;
  v_inside := a <@ b OR b <@ a;
  v_few := least(cardinality(a), cardinality(b));
  IF NOT v_inside OR v_few = 0 THEN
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
  -- Two shows a day are one entry, so two sites can give two hours for it.
  IF v_known AND v_inside AND v_few >= 3 THEN RETURN true; END IF;
  IF v_apart THEN RETURN false; END IF;
  -- With a place missing, one word in common is too little, and so is "New Year's Eve".
  IF v_inside AND (v_known OR least(public.city_report_common(a), public.city_report_common(b)) >= 2 OR (a = b AND p_time_a = p_time_b)) THEN RETURN true; END IF;
  IF v_alike AND public.city_report_same(p_a, NULL, p_time_a, p_b, NULL, p_time_b) THEN RETURN true; END IF;
  RETURN v_known AND v_shared;
END
$f$;

-- Is this night one of that run's? Same place, and the night's name adds nothing: "Harbour Nights with Asha Bell" is its own
-- event during "Harbour Nights". A run plays at more than one hour, so the hour only counts when a place is missing.
CREATE OR REPLACE FUNCTION public.city_report_of_run(p_night text, p_night_venue text, p_night_time time, p_run text, p_run_venue text, p_run_time time)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $f$
DECLARE
  v_run text[] := public.city_report_name_words(p_run);
  v_night text[] := public.city_report_name_words(p_night);
BEGIN
  IF cardinality(v_night) = 0 OR NOT v_night <@ v_run THEN
    v_night := public.city_report_name_words(public.city_report_act(p_night));
    IF cardinality(v_night) = 0 OR NOT v_night <@ v_run THEN RETURN false; END IF;
  END IF;
  IF (p_night ~ '\m(women|womens|ladies)\M') <> (p_run ~ '\m(women|womens|ladies)\M') OR NOT public.city_report_venue_fits(p_night_venue, p_run_venue) THEN RETURN false; END IF;
  RETURN (public.city_report_place(p_night_venue) IS NOT NULL AND public.city_report_place(p_run_venue) IS NOT NULL)
      OR public.city_report_repeat(p_night, p_night_venue, p_night_time, p_run, p_run_venue, p_run_time);
END
$f$;

-- 4. A scan adds events one at a time, so two that were saved apart can turn out to be one when a third arrives. After each
-- scan every pair is looked at once more. The longer run, the one with a place, or the one known first stays and takes the rest.
-- Ticketmaster's own events arrive once each, so two of those are never one.
CREATE FUNCTION public.city_report_tidy(p_report uuid, p_from date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  p record;
  v_gone uuid[] := '{}';
BEGIN
  FOR p IN
    WITH e AS MATERIALIZED (SELECT x.*, row_number() OVER (ORDER BY x.ends_on - x.starts_on DESC, (x.venue IS NULL), x.first_seen_at, x.id) AS place
                              FROM public.city_report_events x WHERE x.report_id = p_report AND x.proof IS NOT NULL AND x.ends_on >= p_from)
    SELECT k.id AS keep, o.id AS other, o.proof AS was FROM e k JOIN e o ON k.place < o.place AND k.starts_on <= o.ends_on AND o.starts_on <= k.ends_on
     WHERE NOT (k.proof = 'ticketmaster' AND o.proof = 'ticketmaster')
       AND CASE WHEN k.ends_on > k.starts_on AND o.ends_on = o.starts_on THEN public.city_report_of_run(o.title_norm, o.venue, o.start_time, k.title_norm, k.venue, k.start_time)
                ELSE public.city_report_repeat(k.title_norm, k.venue, k.start_time, o.title_norm, o.venue, o.start_time) END
     ORDER BY k.place, o.place LOOP
    CONTINUE WHEN p.keep = ANY (v_gone) OR p.other = ANY (v_gone);
    v_gone := v_gone || p.other;
    -- The other goes first: the two may share a name and, once joined, a day.
    UPDATE public.city_report_events x SET proof = NULL WHERE x.id = p.other;
    UPDATE public.city_report_events x SET venue = COALESCE(x.venue, o.venue), start_time = COALESCE(x.start_time, o.start_time), price = COALESCE(x.price, o.price), big = x.big OR o.big,
           ends_on = least(greatest(x.ends_on, o.ends_on), x.starts_on + 60), last_seen_at = greatest(x.last_seen_at, o.last_seen_at), proof = CASE WHEN 'page' IN (x.proof, p.was) THEN 'page' ELSE x.proof END,
           confidence = CASE WHEN 'confirmed' IN (x.confidence, o.confidence) OR (SELECT count(DISTINCT l ->> 'name') FROM jsonb_array_elements(x.links || o.links) l) > 1 AND 'needs_check' NOT IN (x.confidence, o.confidence) THEN 'confirmed' ELSE x.confidence END,
           links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(x.links || o.links) WITH ORDINALITY k(v, n) ORDER BY k.v ->> 'url', k.n LIMIT 6) u)
      FROM public.city_report_events o WHERE o.id = p.other AND x.id = p.keep;
    -- A host who hid one of them hid the event.
    INSERT INTO public.city_report_hidden (brand_id, report_id, item_key) SELECT h.brand_id, h.report_id, 'w:' || p.keep FROM public.city_report_hidden h WHERE h.report_id = p_report AND h.item_key = 'w:' || p.other ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN cardinality(v_gone);
END
$f$;

DO $edits$
DECLARE
  v record;
  v_body text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('city_report_claim', '''region'', r.region,', '''region'', r.region, ''away'', to_jsonb(r.away),'),
      ('city_report_finish', '  UPDATE public.city_report_jobs SET state = ''done'',', E'  PERFORM public.city_report_tidy(r.id, greatest(v_from, (p_now AT TIME ZONE r.timezone)::date));\n  UPDATE public.city_report_jobs SET state = ''done'',')) x(fn, was, now) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v.fn;
    IF array_length(string_to_array(v_body, v.was), 1) <> 2 THEN RAISE EXCEPTION 'issue_5023: % does not read as expected', v.fn; END IF;
    EXECUTE replace(v_body, v.was, v.now);
  END LOOP;
END
$edits$;

REVOKE ALL ON FUNCTION public.city_report_place(text), public.city_report_act(text), public.city_report_common(text[]), public.city_report_match(text, text), public.city_report_tidy(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.city_report_place(text), public.city_report_act(text), public.city_report_common(text[]), public.city_report_match(text, text), public.city_report_tidy(uuid, date) TO service_role;

-- 5. What is already saved. A page's events stay until their day, so the next scan would not take these out by itself.
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof = 'page' AND e.ends_on >= current_date
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.links) l WHERE split_part(l ->> 'url', '/', 3) !~ '(conferences?-?(alerts?|index|next|monkey|lists?)\M|(^|\.)(waset\.org|idp\.com)$)');
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof = 'page' AND e.ends_on >= current_date AND e.title_norm ~ '\mhop on hop off\M|\mbillets? d entree\M|\mreservations?$|^10 experiences immersives |^presidential and national assembly election$|^rabah asma cancelled$';
UPDATE public.city_report_events e SET proof = NULL FROM public.city_reports r
 WHERE r.id = e.report_id AND e.proof IS NOT NULL AND e.ends_on >= current_date
   AND EXISTS (SELECT 1 FROM unnest(r.away) a WHERE ' ' || public.city_report_norm(e.venue) || ' ' LIKE '% ' || public.city_report_norm(a) || ' %');
SELECT public.city_report_tidy(r.id, current_date) FROM public.city_reports r;

COMMIT;
