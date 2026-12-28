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

DO $edits$
DECLARE
  v record;
  v_body text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('city_report_claim', '''region'', r.region,', '''region'', r.region, ''away'', to_jsonb(r.away),'),
      ('city_report_finish', E'  v_norm text;\n', E'  v_norm text;\n  v_listing text;\n  -- Two links are two events only while both are listed: a night with two shows can change its link.\n  v_listed text[] := ARRAY(SELECT x -> ''links'' -> 0 ->> ''url'' FROM jsonb_array_elements(p_events) x WHERE x ->> ''proof'' = ''ticketmaster'');\n'),
      ('city_report_finish', 'v_norm := left(e.norm, 160);', 'v_norm := left(e.norm, 160); v_listing := CASE WHEN e.proof = ''ticketmaster'' THEN v_links -> 0 ->> ''url'' END;'),
      ('city_report_finish', 'AND x.ends_on = v_last AND public.city_report_venue_fits(x.venue, e.venue)', 'AND x.ends_on = v_last AND (x.listing IS NULL OR x.listing = v_listing OR x.title_norm = v_norm OR (NOT x.listing = ANY (v_listed) AND NOT EXISTS (SELECT 1 FROM public.city_report_events o WHERE o.report_id = r.id AND o.proof IS NOT NULL AND o.starts_on = v_day AND (o.listing = v_listing OR o.title_norm = v_norm)))) AND public.city_report_venue_fits(x.venue, e.venue)'),
      ('city_report_finish', 'WHEN x.proof = ''ticketmaster'' AND e.proof = ''ticketmaster'' THEN false', 'WHEN x.listing <> v_listing AND x.listing = ANY (v_listed) THEN false'),
      ('city_report_finish', 'links, proof, first_seen_at', 'links, proof, listing, first_seen_at'),
      ('city_report_finish', 'v_links, e.proof, v_new, p_now', 'v_links, e.proof, v_listing, v_new, p_now'),
      ('city_report_finish', 'links = v_links, proof = e.proof,', 'links = v_links, proof = e.proof, listing = v_listing,'),
      ('city_report_finish', 'proof = CASE WHEN ''page'' IN (x.proof, e.proof)', 'listing = COALESCE(v_listing, x.listing), proof = CASE WHEN ''page'' IN (x.proof, e.proof)'),
      ('city_report_finish', '  UPDATE public.city_report_jobs SET state = ''done'',', E'  PERFORM public.city_report_tidy(r.id, greatest(v_from, (p_now AT TIME ZONE r.timezone)::date));\n  UPDATE public.city_report_jobs SET state = ''done'',')) x(fn, was, now) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v.fn;
    IF array_length(string_to_array(v_body, v.was), 1) <> 2 THEN RAISE EXCEPTION 'issue_5023: % does not read as expected', v.fn; END IF;
    EXECUTE replace(v_body, v.was, v.now);
  END LOOP;
END
$edits$;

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
