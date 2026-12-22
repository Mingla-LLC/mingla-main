-- #4943 — the thumbnail job can no longer loop forever on a photo the edge runtime cannot finish.
--
-- WHAT WAS WRONG (proven 19 Dec 2026): backfill-place-photo-thumbs decodes photos in a 2 s CPU
-- budget. A 1–4 MB Host gallery photo killed the invocation (HTTP 546) with no terminal write, so
-- the batch stayed 'running'. Step (c) of tg_kick_pending_thumb_backfill reset it to 'pending'
-- every tick, the next invocation died on the same photo, and the single global thumbs run never
-- completed, so no other place got thumbnails. thumbs_attempts never moved, because a killed
-- invocation writes nothing.
--
-- WHAT THIS DOES (step c, rewritten; steps a and b are unchanged):
--   1. A stale 'running' batch holding SEVERAL places is not retried as it was: it is closed
--      ('failed', error 'split_after_edge_kill') and one 'pending' batch per place that still has
--      no thumbnail is queued in its place. Healthy places never share a fate with the killer.
--   2. A stale 'running' batch holding ONE place has proven that place cannot be thumbnailed on the
--      edge: the place is marked terminal (thumbs_failed_at, thumbs_attempts + 1, thumbs_last_error
--      'edge_cpu_killed'), and the batch is closed ('failed'). The run can then complete.
--   The monitor public.issue_4943_servable_thumb_gaps() lists such a place if it is served, so it is
--   seen, not hidden. Host uploads now make their own thumbnail on the device (#4943), so a
--   Host photo never needs the edge decoder; this is the backstop for anything else.
--
-- Rollback: re-apply the step (c) body from 20260818000000_orch_1044_thumb_orphaned_batch_reclaim.sql.

CREATE OR REPLACE FUNCTION public.tg_kick_pending_thumb_backfill()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  worker_url  text := 'https://gqnoajqerqhnvulmnyvv.supabase.co/functions/v1/backfill-place-photo-thumbs';
  service_key text;
  r           record;
  s           record;
  v_next_idx  integer;
  split_count integer := 0;
  killed      integer := 0;
BEGIN
  SELECT decrypted_secret INTO service_key
    FROM vault.decrypted_secrets
    WHERE name = 'service_role_key'
    LIMIT 1;

  IF service_key IS NULL THEN
    RAISE NOTICE 'tg_kick_pending_thumb_backfill: service_role_key not in vault, skipping tick';
    RETURN;
  END IF;

  -- (c) #4943: a stale 'running' batch was killed mid-flight (546). Isolate, never blind-retry.
  FOR s IN
    SELECT b.id, b.run_id, b.place_pool_ids
      FROM public.photo_backfill_batches b
      JOIN public.photo_backfill_runs run ON run.id = b.run_id
     WHERE run.city = 'ORCH-0957 place-photo thumbs'
       AND run.country = 'GLOBAL'
       AND run.status = 'running'
       AND b.status = 'running'
       AND (b.started_at IS NULL OR b.started_at < now() - interval '3 minutes')
     FOR UPDATE OF b SKIP LOCKED
  LOOP
    IF COALESCE(array_length(s.place_pool_ids, 1), 0) > 1 THEN
      SELECT COALESCE(max(batch_index), -1) + 1 INTO v_next_idx
        FROM public.photo_backfill_batches WHERE run_id = s.run_id;
      INSERT INTO public.photo_backfill_batches (run_id, batch_index, place_pool_ids, place_count, status)
      SELECT s.run_id, v_next_idx + (row_number() OVER (ORDER BY p.id))::integer - 1, ARRAY[p.id], 1, 'pending'
        FROM public.place_pool p
       WHERE p.id = ANY (s.place_pool_ids)
         AND p.thumbs_backfilled_at IS NULL
         AND p.thumbs_failed_at IS NULL;
      UPDATE public.photo_backfill_batches
         SET status = 'failed', error_message = 'split_after_edge_kill', completed_at = now()
       WHERE id = s.id;
      split_count := split_count + 1;
    ELSE
      UPDATE public.place_pool
         SET thumbs_failed_at = now(),
             thumbs_attempts = COALESCE(thumbs_attempts, 0) + 1,
             thumbs_last_error = 'edge_cpu_killed: a photo is too heavy to thumbnail on the server'
       WHERE id = ANY (s.place_pool_ids)
         AND thumbs_backfilled_at IS NULL;
      UPDATE public.photo_backfill_batches
         SET status = 'failed', error_message = 'edge_cpu_killed', completed_at = now()
       WHERE id = s.id;
      killed := killed + 1;
    END IF;
  END LOOP;
  IF split_count > 0 OR killed > 0 THEN
    RAISE NOTICE 'tg_kick_pending_thumb_backfill: % killed batch(es) split per place, % single-place batch(es) closed as edge_cpu_killed',
      split_count, killed;
  END IF;

  -- (a) Ensure-and-kick (unchanged).
  PERFORM net.http_post(
    url := worker_url,
    body := jsonb_build_object('action', 'ensure_auto_run'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || service_key
    )
  );

  -- (b) Stale-heartbeat recovery (unchanged).
  FOR r IN
    SELECT id FROM public.photo_backfill_runs
    WHERE city = 'ORCH-0957 place-photo thumbs'
      AND country = 'GLOBAL'
      AND status = 'running'
      AND (last_heartbeat_at IS NULL OR last_heartbeat_at < now() - interval '5 minutes')
    ORDER BY created_at ASC
    LIMIT 5
  LOOP
    PERFORM net.http_post(
      url := worker_url,
      body := jsonb_build_object('action', 'process_chunk', 'runId', r.id),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || service_key
      )
    );
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.tg_kick_pending_thumb_backfill() FROM PUBLIC, anon, authenticated;
