-- #4943 (A2, item 4): two CRM reads that timed out alongside the board stop doing per-row or whole-store work.
--
--   crm_calls_recordings_due   summed the size of every stored file on each call, even when no recording was
--                              waiting. It now picks the waiting calls first and sums storage only when there is at
--                              least one. With none waiting: used_bytes is null, may_store follows the ceiling only,
--                              calls is []. The one caller (call-recording-fetch) reads may_store, why_not and calls;
--                              with no calls it stores nothing either way. With calls waiting the answer is unchanged.
--   crm_duplicate_pairs        counted each card's touches with one sub-query per card; the counts for the (at most
--                              200) shown pairs now come from one grouped read. Same JSON, same order.
--
-- Not changed here: crm_review_queue (the card-review reads belong to #4847). Safe to re-run.
-- Rollback: re-run the two bodies from 20290114134847_issue_4847_m7_calls.sql and
-- 20290115064847_issue_4847_m27_card_links_and_duplicates.sql.

CREATE OR REPLACE FUNCTION public.crm_calls_recordings_due(p_limit integer DEFAULT 10) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_ceiling bigint; v_used bigint; v_calls jsonb;
BEGIN
  SELECT NULLIF(s.value->>'recording_ceiling_bytes', '')::bigint INTO v_ceiling FROM public.ops_settings s WHERE s.key = 'storage';
  SELECT COALESCE(jsonb_agg(jsonb_build_object('call_id', c.id, 'recording_ref', c.recording_ref,
                                               'started_at', c.started_at, 'tries', c.recording_tries) ORDER BY c.created_at), '[]'::jsonb)
    INTO v_calls
    FROM (SELECT * FROM public.crm_calls c WHERE c.recording_status = 'pending' AND c.recording_ref IS NOT NULL
            AND c.recording_tries < 3 ORDER BY c.created_at LIMIT LEAST(GREATEST(p_limit, 1), 50)) c;
  -- #4943: the whole-store sum only when something is waiting to be stored.
  IF jsonb_array_length(v_calls) > 0 AND v_ceiling IS NOT NULL THEN
    SELECT COALESCE(sum(NULLIF(o.metadata->>'size', '')::bigint), 0) INTO v_used FROM storage.objects o;
  END IF;
  RETURN jsonb_build_object(
    'ceiling_bytes', v_ceiling, 'used_bytes', v_used,
    'may_store', v_ceiling IS NOT NULL AND (v_used IS NULL OR v_used < v_ceiling),
    'why_not', CASE WHEN v_ceiling IS NULL THEN 'no_ceiling' WHEN v_used >= v_ceiling THEN 'over_ceiling' END,
    'calls', v_calls);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_calls_recordings_due(integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crm_duplicate_pairs(p_pipeline text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  -- #4847 M27: the pairs come from crm_duplicate_candidates (a shared brand or place first; never a pair marked
  -- "not a duplicate"); each row names the shared brand or place in detail.
  -- #4943: the touch counts for the shown pairs come from one grouped read.
  WITH p AS MATERIALIZED (
    SELECT x.*, row_number() OVER (ORDER BY x.rank, x.a_id, x.b_id) AS n
      FROM public.crm_duplicate_candidates(p_pipeline, NULL) x),
  shown AS (SELECT p.a_id AS id FROM p WHERE p.n <= 200 UNION SELECT p.b_id FROM p WHERE p.n <= 200),
  touches AS (
    SELECT t.record_id, count(*) AS n
      FROM public.crm_activity t JOIN shown s ON s.id = t.record_id
     WHERE t.kind = 'touch'
     GROUP BY t.record_id)
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(jsonb_build_object('reason', p.reason, 'detail', p.detail,
                    'a', public.crm_record_lite_json(ca) || jsonb_build_object('touch_count', COALESCE(ta.n, 0), 'created_at', ca.created_at),
                    'b', public.crm_record_lite_json(cb) || jsonb_build_object('touch_count', COALESCE(tb.n, 0), 'created_at', cb.created_at))
                  ORDER BY p.rank, lower(ca.name), lower(cb.name)) FILTER (WHERE p.n <= 200), '[]'::jsonb)
    INTO v_total, v_rows
    FROM p
    JOIN public.crm_records ca ON ca.id = p.a_id
    JOIN public.crm_records cb ON cb.id = p.b_id
    LEFT JOIN touches ta ON ta.record_id = p.a_id
    LEFT JOIN touches tb ON tb.record_id = p.b_id;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'pairs', v_rows, 'total', v_total, 'truncated', v_total > 200);
END;
$function$;

-- Grants stated explicitly (unchanged in production): signed-in staff (checked inside) and the server.
REVOKE ALL ON FUNCTION public.crm_duplicate_pairs(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_duplicate_pairs(text) TO authenticated, service_role;
