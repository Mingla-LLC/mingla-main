-- Issue #5023: an event listed under a longer name is still one event, and a scan is read in two halves.
-- "ABBA Voyage" and "ABBA Voyage Saturday 2nd January 2027 Evening" were kept as two events for one night.
BEGIN;

-- One name is the start of the other, whole words, in the same place on the same nights, and either both times are
-- known and agree or the two were found on the same page. The day itself is the caller's to compare.
CREATE FUNCTION public.city_report_longer_name(p_a text, p_venue_a text, p_time_a time, p_last_a date, p_links_a jsonb, p_b text, p_venue_b text, p_time_b time, p_last_b date, p_links_b jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT COALESCE(p_a <> '' AND p_b <> '' AND p_last_a = p_last_b
    AND (starts_with(p_a || ' ', p_b || ' ') OR starts_with(p_b || ' ', p_a || ' '))
    AND greatest(extensions.word_similarity(p_venue_a, p_venue_b), extensions.word_similarity(p_venue_b, p_venue_a)) >= 0.5
    AND CASE WHEN p_time_a IS NOT NULL AND p_time_b IS NOT NULL THEN abs(extract(epoch FROM p_time_a - p_time_b)) <= 5400
      ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(p_links_a) a JOIN jsonb_array_elements(p_links_b) b ON split_part(a ->> 'url', '?', 1) = split_part(b ->> 'url', '?', 1)) END, false);
$f$;
REVOKE ALL ON FUNCTION public.city_report_longer_name(text, text, time, date, jsonb, text, text, time, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.city_report_longer_name(text, text, time, date, jsonb, text, text, time, date, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.city_report_finish(p_job uuid, p_attempt integer, p_events jsonb, p_actual_microusd bigint, p_searches integer DEFAULT 0, p_pages jsonb DEFAULT NULL, p_now timestamptz DEFAULT now())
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
       AND (public.city_report_same(x.title_norm, x.venue, x.start_time, left(e.norm, 160), e.venue, e.start_time)
         OR public.city_report_longer_name(x.title_norm, x.venue, x.start_time, x.ends_on, x.links, left(e.norm, 160), e.venue, e.start_time, least(v_last, v_day + 60), v_links))
     ORDER BY extensions.similarity(x.title_norm, e.norm) DESC LIMIT 1;
    IF v_id IS NULL THEN
      INSERT INTO public.city_report_events (report_id, title, title_norm, venue, category, starts_on, ends_on, start_time, price, confidence, big, links, first_seen_at, last_seen_at)
      VALUES (r.id, left(e.title, 160), left(e.norm, 160), left(e.venue, 160), e.category, v_day, least(v_last, v_day + 60), e.start_time, left(e.price, 60), e.confidence, e.big, v_links, p_now, p_now) RETURNING id INTO v_id;
    ELSE
      UPDATE public.city_report_events x SET last_seen_at = p_now, venue = COALESCE(left(e.venue, 160), x.venue), start_time = COALESCE(e.start_time, x.start_time), price = COALESCE(left(e.price, 60), x.price),
             category = e.category, big = e.big OR x.big,
             -- Two sites confirm an event, also when each half of a scan, or each week, found only one of them.
             confidence = CASE WHEN 'confirmed' IN (e.confidence, x.confidence) THEN 'confirmed'
               WHEN e.confidence = 'one_source' AND x.confidence = 'one_source' AND (SELECT count(DISTINCT l ->> 'name') FROM jsonb_array_elements(v_links || x.links) l) > 1 THEN 'confirmed'
               WHEN x.last_seen_at = p_now AND x.confidence = 'one_source' THEN 'one_source'
               ELSE e.confidence END,
             links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(v_links || x.links) WITH ORDINALITY k(v, o) ORDER BY k.v ->> 'url', k.o LIMIT 6) u)
       WHERE x.id = v_id;
    END IF;
    IF NOT v_id = ANY (v_ids) THEN v_ids := v_ids || v_id; END IF;
  END LOOP;
  UPDATE public.city_report_jobs SET state = 'done', events_found = cardinality(v_ids), searches_used = searches_used + p_searches, candidates = NULL, error = NULL, lease_until = NULL, finished_at = p_now WHERE id = j.id;
  UPDATE public.city_report_spend SET actual_microusd = p_actual_microusd WHERE job_id = j.id AND attempt = p_attempt;
  IF j.kind <> 'date' THEN
    UPDATE public.city_reports SET last_scanned_at = p_now, pages_read = COALESCE(p_pages, '[]'), covered_through = greatest(COALESCE(covered_through, v_to), v_to) WHERE id = r.id;
  END IF;
  RETURN cardinality(v_ids);
END
$f$;

-- The repeats already saved: the first one found stays and takes the other's links, time and dates seen.
DO $repeats$
DECLARE
  e public.city_report_events;
  v_keep uuid;
BEGIN
  FOR e IN SELECT * FROM public.city_report_events ORDER BY first_seen_at DESC, id DESC LOOP
    SELECT x.id INTO v_keep FROM public.city_report_events x
     WHERE x.report_id = e.report_id AND x.starts_on = e.starts_on AND (x.first_seen_at, x.id) < (e.first_seen_at, e.id)
       AND public.city_report_longer_name(x.title_norm, x.venue, x.start_time, x.ends_on, x.links, e.title_norm, e.venue, e.start_time, e.ends_on, e.links)
     ORDER BY x.first_seen_at, x.id LIMIT 1;
    CONTINUE WHEN v_keep IS NULL;
    UPDATE public.city_report_events x SET last_seen_at = greatest(x.last_seen_at, e.last_seen_at), start_time = COALESCE(x.start_time, e.start_time), price = COALESCE(x.price, e.price), big = x.big OR e.big,
           confidence = CASE WHEN 'confirmed' IN (x.confidence, e.confidence) THEN 'confirmed' ELSE x.confidence END,
           links = (SELECT jsonb_agg(u.v) FROM (SELECT DISTINCT ON (k.v ->> 'url') k.v FROM jsonb_array_elements(x.links || e.links) WITH ORDINALITY k(v, o) ORDER BY k.v ->> 'url', k.o LIMIT 6) u)
     WHERE x.id = v_keep;
    DELETE FROM public.city_report_events x WHERE x.id = e.id;
  END LOOP;
END
$repeats$;

COMMIT;
