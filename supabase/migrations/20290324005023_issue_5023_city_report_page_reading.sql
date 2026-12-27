-- Issue #5023: a city scan asks the AI about each page it opened by itself, so a scan holds enough for eight answers, not two.
-- What is held is given back once the scan reports what it really cost. The monthly limit does not change.
BEGIN;

-- What a scan of this city may cost at most, or usually costs. One search more than its list finds the pages to
-- read. The worker's own limits (its test proves it) keep every attempt inside the first figure.
CREATE OR REPLACE FUNCTION public.city_report_scan_cost(p_report uuid, p_typical boolean)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT CASE WHEN p_typical THEN 5000 + 1000 * n.n ELSE 21000 + 1400 * n.n END::bigint
    FROM (SELECT 1 + COALESCE((SELECT public.city_report_count(s.general, s.shared, s.sites) FROM public.city_reports r JOIN public.city_report_search_sets s ON s.key = r.search_set WHERE r.id = p_report), 20) AS n) n;
$f$;
REVOKE ALL ON FUNCTION public.city_report_scan_cost(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.city_report_scan_cost(uuid, boolean) TO service_role;

COMMIT;
