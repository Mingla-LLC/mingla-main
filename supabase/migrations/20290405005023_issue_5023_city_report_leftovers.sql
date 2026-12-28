-- Issue #5023: the faults left after the evening scan of 28 Dec 2026. Nothing is deleted: what is wrong or repeated leaves the
-- report by losing its proof, as before.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Two halls in Louvain-la-Neuve that pages name without their town. A report's "away" names are looked for in the place.
UPDATE public.city_reports r SET away = r.away || ARRAY['Aula Magna', 'Ferme du Biéreau'] WHERE r.country_code = 'BE' AND r.name = 'Brussels';

-- 2. The festival's own page calls one ground by three names.
INSERT INTO public.city_report_venue_names (name, venue) VALUES
  ('detty festival stage', 'detty december village'),
  ('detty village', 'detty december village');

-- 3. The tidy-up after each scan learns three things: a one-night event is one night, a lone doubtful date loses to a confirmed one,
-- and a run gives way to its own nights.
CREATE OR REPLACE FUNCTION public.city_report_tidy(p_report uuid, p_from date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  p record;
  v_gone uuid[] := '{}';
BEGIN
  -- The next town's, by the name of the place. "Chaussée de Wavre" and "Raleigh Rd" are streets, not towns.
  UPDATE public.city_report_events e SET proof = NULL FROM public.city_reports r
   WHERE r.id = p_report AND e.report_id = r.id AND e.proof IS NOT NULL AND e.ends_on >= p_from
     AND EXISTS (SELECT 1 FROM unnest(r.away) a WHERE public.city_report_norm(e.venue) ~ ('(?<!\m(chaussee|rue|avenue|boulevard|porte|place|route|square)( de| du| d)? )\m' || public.city_report_norm(a) || '\M(?! (rd|road|st|street|ave|avenue|blvd|boulevard|dr|drive|ln|lane|hwy|highway|pike|pkwy|parkway|way)\M)'));
  -- One night, whatever its page says of the hours after midnight: New Year's Eve, and an opening.
  UPDATE public.city_report_events e SET ends_on = e.starts_on WHERE e.report_id = p_report AND e.proof IS NOT NULL AND e.ends_on >= p_from AND e.ends_on > e.starts_on
     AND (to_char(e.starts_on, 'MM-DD') = '12-31' AND e.ends_on = e.starts_on + 1 AND (e.category = 'nightlife' OR e.title_norm ~ '\m(countdown|new years?|nye|party)\M')
       OR e.title_norm ~ '\w \mopening (concert|party|ceremony|gala)\M' AND e.ends_on <= e.starts_on + 14);
  -- One site's date, with no place and nobody to confirm it, for an act that others put on another night close by.
  UPDATE public.city_report_events e SET proof = NULL
   WHERE e.report_id = p_report AND e.proof = 'page' AND e.listing IS NULL AND e.ends_on >= p_from AND e.ends_on = e.starts_on AND e.venue IS NULL AND e.confidence = 'needs_check' AND e.category IN ('concert', 'comedy')
     AND (SELECT count(DISTINCT l ->> 'name') FROM jsonb_array_elements(e.links) l) = 1
     AND EXISTS (SELECT 1 FROM public.city_report_events k, LATERAL (SELECT public.city_report_name_words(e.title_norm) AS a, public.city_report_name_words(k.title_norm) AS b) w
                  WHERE k.report_id = p_report AND k.proof IS NOT NULL AND k.id <> e.id AND k.confidence = 'confirmed' AND k.venue IS NOT NULL
                    AND k.starts_on <= e.starts_on + 14 AND k.ends_on >= e.starts_on - 14 AND NOT e.starts_on BETWEEN k.starts_on AND k.ends_on
                    AND (w.a <@ w.b OR w.b <@ w.a) AND least(public.city_report_common(w.a), public.city_report_common(w.b)) >= 1
                    AND NOT public.city_report_unlike(e.title_norm, k.title_norm));
  -- A run whose every night is also here by itself, under one fuller name: the nights stay, for each has its own hour. A check of one
  -- date starts at that date, so the nights are counted from the run's first day still to come, not from p_from.
  FOR p IN
    SELECT r.id AS keep, n.ids FROM public.city_report_events r JOIN public.city_reports c ON c.id = r.report_id, LATERAL (
        SELECT array_agg(x.id) AS ids FROM public.city_report_events x
         WHERE x.report_id = p_report AND x.proof IS NOT NULL AND x.ends_on = x.starts_on AND x.starts_on BETWEEN greatest(r.starts_on, least(p_from, (now() AT TIME ZONE c.timezone)::date)) AND r.ends_on
           AND public.city_report_name_words(r.title_norm) <@ public.city_report_name_words(x.title_norm) AND NOT public.city_report_unlike(r.title_norm, x.title_norm)
           AND public.city_report_place(x.venue) IS NOT NULL AND public.city_report_venue_fits(r.venue, x.venue)
         GROUP BY x.title_norm HAVING count(DISTINCT x.starts_on) = r.ends_on - greatest(r.starts_on, least(p_from, (now() AT TIME ZONE c.timezone)::date)) + 1 LIMIT 1) n
     WHERE r.report_id = p_report AND r.proof IS NOT NULL AND r.ends_on >= p_from AND r.ends_on BETWEEN r.starts_on + 1 AND r.starts_on + 14
       AND r.ends_on > greatest(r.starts_on, least(p_from, (now() AT TIME ZONE c.timezone)::date)) AND public.city_report_common(public.city_report_name_words(r.title_norm)) >= 1 AND public.city_report_place(r.venue) IS NOT NULL LOOP
    UPDATE public.city_report_events x SET proof = NULL WHERE x.id = p.keep;
    INSERT INTO public.city_report_hidden (brand_id, report_id, item_key) SELECT h.brand_id, h.report_id, 'w:' || i FROM public.city_report_hidden h, unnest(p.ids) i WHERE h.report_id = p_report AND h.item_key = 'w:' || p.keep ON CONFLICT DO NOTHING;
  END LOOP;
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

-- 4. What is already saved. A page's events stay until their day, so the next scan would not take these out by itself.
-- "0:00" on a page meant "no hour given", and had put the event on the evening before as well.
UPDATE public.city_report_events e SET proof = NULL
 WHERE e.proof = 'page' AND e.ends_on >= current_date - 1 AND e.start_time = '00:00'
   AND EXISTS (SELECT 1 FROM public.city_report_events o WHERE o.report_id = e.report_id AND o.id <> e.id AND o.proof IS NOT NULL AND o.starts_on = e.starts_on + 1
                AND public.city_report_repeat(e.title_norm, e.venue, NULL, o.title_norm, o.venue, NULL));
UPDATE public.city_report_events e SET start_time = NULL WHERE e.proof = 'page' AND e.ends_on >= current_date - 1 AND e.start_time = '00:00';
UPDATE public.city_report_events e SET proof = NULL FROM public.city_reports r
 WHERE r.id = e.report_id AND e.proof = 'page' AND e.ends_on >= current_date
   AND ((r.name = 'Lagos' AND e.title_norm = 'lac open day 2027')
     OR (r.name = 'Fort Lauderdale' AND (e.title_norm ~ '\mthrift shopping\M|\m4 week course\M|\mclass for beginners\M' OR (e.title_norm = 'candlelight the best of the beatles' AND e.ends_on > e.starts_on))));
SELECT public.city_report_tidy(r.id, current_date) FROM public.city_reports r;

COMMIT;
