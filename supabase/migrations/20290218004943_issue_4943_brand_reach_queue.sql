-- Issue #4943 — brand circle reach (#1777) stops writing a shared row inside
-- buyers' and door scanners' transactions.
--
-- Before: issue_1777_after_source_change() upserted the brand's single
-- brand_reach_refresh_state row inside every ticket, order, event and follow
-- transaction. At a busy event, door scans and checkouts deadlocked on that
-- row; the trigger's catch-all opened the global circuit, and the refresh batch
-- then re-dirtied every live brand on every run while the circuit stayed open,
-- so it could never close.
--
-- After:
--   * the trigger appends one row per impacted brand to a private queue
--     (no ON CONFLICT, no update of any shared row);
--   * the refresh batch is the single writer: it drains the queue, collapses
--     scopes per brand, and marks brands dirty in ascending brand order;
--   * while the circuit is open, all live brands are re-dirtied ONCE per
--     opening (brand_reach_control.redirtied_for), so the close test is
--     reachable again.
-- Additive only. Reads still fail closed: get_brand_circle_reach compares the
-- live truth digest with the ready generation, so a change waiting in the
-- queue shows as refresh_pending, never as stale rows.

BEGIN;

CREATE TABLE IF NOT EXISTS public.brand_reach_dirty_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('both','follower','extended')),
  enqueued_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.brand_reach_dirty_queue IS
  '#4943: append-only brand circle reach invalidation queue. Written by issue_1777_after_source_change(); drained only by issue_4943_drain_brand_reach_queue() from the refresh batch. No foreign key on purpose: an FK check would lock the hot brands row inside the buyer''s transaction.';

ALTER TABLE public.brand_reach_dirty_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brand_reach_dirty_queue FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.brand_reach_dirty_queue TO service_role;

ALTER TABLE public.brand_reach_control ADD COLUMN IF NOT EXISTS redirtied_for timestamptz;
COMMENT ON COLUMN public.brand_reach_control.redirtied_for IS
  '#4943: the opened_at for which the refresh batch already re-dirtied every live brand. The batch re-dirties once per opening, not on every run.';

-- Source trigger: same impacted-brand computation, scope rules, member
-- deletes and feature-flag early return as #1777; only the final dirty mark
-- becomes an append to the queue.
CREATE OR REPLACE FUNCTION public.issue_1777_after_source_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_old jsonb:=CASE WHEN TG_OP='INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new jsonb:=CASE WHEN TG_OP='DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_users uuid[]:='{}'::uuid[];
  v_brands uuid[]:='{}'::uuid[];
  v_events uuid[]:='{}'::uuid[];
  v_impacted uuid[];
  v_scope text:='both';
  v_flag text:=COALESCE(v_new->>'flag_key',v_old->>'flag_key');
BEGIN
  BEGIN
    IF TG_TABLE_NAME='feature_flags' AND v_flag NOT IN ('brand_circle_followers_v1','brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1') THEN
      RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_TABLE_NAME='feature_flags' THEN
      SELECT COALESCE(array_agg(id),'{}'::uuid[]) INTO v_impacted FROM public.brands WHERE deleted_at IS NULL;
      v_scope:=CASE WHEN v_flag='brand_circle_followers_v1' THEN 'follower' ELSE 'extended' END;
    ELSE
      v_users:=ARRAY_REMOVE(ARRAY[
        NULLIF(v_old->>'user_id','')::uuid,NULLIF(v_new->>'user_id','')::uuid,
        NULLIF(v_old->>'linked_user_id','')::uuid,NULLIF(v_new->>'linked_user_id','')::uuid,
        NULLIF(v_old->>'blocker_id','')::uuid,NULLIF(v_new->>'blocker_id','')::uuid,
        NULLIF(v_old->>'blocked_id','')::uuid,NULLIF(v_new->>'blocked_id','')::uuid,
        NULLIF(v_old->>'friend_user_id','')::uuid,NULLIF(v_new->>'friend_user_id','')::uuid,
        NULLIF(v_old->>'user_a_id','')::uuid,NULLIF(v_new->>'user_a_id','')::uuid,
        NULLIF(v_old->>'user_b_id','')::uuid,NULLIF(v_new->>'user_b_id','')::uuid,
        NULLIF(v_old->>'buyer_user_id','')::uuid,NULLIF(v_new->>'buyer_user_id','')::uuid,
        NULLIF(v_old->>'id','')::uuid,NULLIF(v_new->>'id','')::uuid
      ],NULL);
      v_brands:=ARRAY_REMOVE(ARRAY[NULLIF(v_old->>'brand_id','')::uuid,NULLIF(v_new->>'brand_id','')::uuid],NULL);
      v_events:=ARRAY_REMOVE(ARRAY[
        NULLIF(v_old->>'event_id','')::uuid,NULLIF(v_new->>'event_id','')::uuid,
        CASE WHEN TG_TABLE_NAME='events' THEN NULLIF(v_old->>'id','')::uuid END,
        CASE WHEN TG_TABLE_NAME='events' THEN NULLIF(v_new->>'id','')::uuid END
      ],NULL);
      IF TG_TABLE_NAME='tickets' THEN
        SELECT array_cat(v_users,COALESCE(array_agg(DISTINCT o.buyer_user_id) FILTER(WHERE o.buyer_user_id IS NOT NULL),'{}'::uuid[]))
          INTO v_users FROM public.orders o WHERE o.id IN (NULLIF(v_old->>'order_id','')::uuid,NULLIF(v_new->>'order_id','')::uuid);
      END IF;
      v_impacted:=public.issue_1777_impacted_brands(v_users,v_brands,v_events);
      IF TG_TABLE_NAME='brand_circle_preferences' THEN v_scope:='extended'; END IF;
      IF TG_TABLE_NAME IN ('friends','pairings','orders','tickets','events','event_dates') THEN v_scope:='extended'; END IF;
      IF TG_TABLE_NAME='brand_follows' THEN v_scope:='both'; END IF;
      IF TG_TABLE_NAME='brand_people' THEN
        DELETE FROM public.brand_reach_members rm WHERE rm.brand_id=ANY(v_impacted) AND rm.user_id=ANY(v_users);
      ELSIF TG_TABLE_NAME IN ('brand_circle_preferences','brand_circle_exits','profiles','blocked_users') THEN
        DELETE FROM public.brand_reach_members rm WHERE rm.user_id=ANY(v_users);
      ELSIF TG_TABLE_NAME='brand_follows' AND TG_OP='DELETE' THEN
        DELETE FROM public.brand_reach_members rm WHERE rm.brand_id=ANY(v_impacted) AND rm.user_id=ANY(v_users);
      END IF;
    END IF;
    -- #4943: append-only. The shared brand_reach_refresh_state row is written
    -- only by the refresh batch, never inside this (buyer / scanner) transaction.
    INSERT INTO public.brand_reach_dirty_queue(brand_id,scope)
    SELECT DISTINCT b,v_scope FROM unnest(COALESCE(v_impacted,'{}'::uuid[])) AS b WHERE b IS NOT NULL;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.brand_reach_control(singleton,circuit_open,opened_at,safe_reason_code,updated_at)
      VALUES(true,true,statement_timestamp(),'authority_unavailable',statement_timestamp())
      ON CONFLICT(singleton) DO UPDATE SET circuit_open=true,opened_at=statement_timestamp(),safe_reason_code='authority_unavailable',updated_at=statement_timestamp();
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE WARNING 'issue_1777_reach_invalidation_failed';
  END;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$function$;

-- Single-writer drain: takes a bounded slice of the queue, collapses it to
-- one scope per brand ('both' wins when follower and extended both appear),
-- locks existing state rows in ascending brand order, then marks dirty.
CREATE OR REPLACE FUNCTION public.issue_4943_drain_brand_reach_queue(p_limit integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_taken integer:=0;
  v_both uuid[]:='{}'::uuid[];
  v_follower uuid[]:='{}'::uuid[];
  v_extended uuid[]:='{}'::uuid[];
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>50000 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0)) THEN
    RETURN 0;
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS issue_4943_reach_taken(brand_id uuid,scope text) ON COMMIT DROP;
  TRUNCATE pg_temp.issue_4943_reach_taken;
  WITH taken AS (
    DELETE FROM public.brand_reach_dirty_queue q
    WHERE q.id IN (
      SELECT id FROM public.brand_reach_dirty_queue ORDER BY id LIMIT p_limit FOR UPDATE SKIP LOCKED
    )
    RETURNING q.brand_id,q.scope
  )
  INSERT INTO pg_temp.issue_4943_reach_taken(brand_id,scope) SELECT brand_id,scope FROM taken;
  GET DIAGNOSTICS v_taken=ROW_COUNT;
  IF v_taken=0 THEN RETURN 0; END IF;

  WITH per_brand AS (
    SELECT t.brand_id,
      CASE
        WHEN bool_or(t.scope='both') OR (bool_or(t.scope='follower') AND bool_or(t.scope='extended')) THEN 'both'
        WHEN bool_or(t.scope='follower') THEN 'follower'
        ELSE 'extended'
      END AS scope
    FROM pg_temp.issue_4943_reach_taken t
    JOIN public.brands b ON b.id=t.brand_id
    GROUP BY t.brand_id
  )
  SELECT
    COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='both'),'{}'::uuid[]),
    COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='follower'),'{}'::uuid[]),
    COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='extended'),'{}'::uuid[])
  INTO v_both,v_follower,v_extended
  FROM per_brand;

  -- Deterministic lock order across every brand this drain touches.
  PERFORM 1 FROM public.brand_reach_refresh_state s
  WHERE s.brand_id=ANY(v_both||v_follower||v_extended)
  ORDER BY s.brand_id
  FOR UPDATE;
  IF cardinality(v_both)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_both,'both'); END IF;
  IF cardinality(v_follower)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_follower,'follower'); END IF;
  IF cardinality(v_extended)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_extended,'extended'); END IF;
  RETURN v_taken;
END;
$function$;

-- Refresh batch: drain first, re-dirty once per circuit opening, then the
-- #1777 pick loop, limit, time budget, SKIP LOCKED and close test unchanged.
CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach_batch(p_limit integer DEFAULT 20)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_row record; v_done integer:=0; v_started timestamptz:=clock_timestamp(); v_opened timestamptz;
  v_redirtied timestamptz; v_writer boolean:=false; v_redirty_done boolean:=false; v_all uuid[];
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>20 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
  -- One writer at a time: an overlapping cron run skips the drain and the
  -- re-dirty and only refreshes rows the other run has not locked.
  v_writer:=pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0));
  IF v_writer THEN
    BEGIN
      PERFORM public.issue_4943_drain_brand_reach_queue(5000);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_brand_reach_queue_drain_failed: %',SQLSTATE;
    END;
  END IF;
  SELECT opened_at,redirtied_for INTO v_opened,v_redirtied FROM public.brand_reach_control WHERE singleton AND circuit_open;
  IF v_opened IS NOT NULL AND v_writer AND v_redirtied IS DISTINCT FROM v_opened THEN
    v_all:=array(SELECT id FROM public.brands WHERE deleted_at IS NULL ORDER BY id);
    PERFORM 1 FROM public.brand_reach_refresh_state s WHERE s.brand_id=ANY(v_all) ORDER BY s.brand_id FOR UPDATE;
    PERFORM public.issue_1777_mark_brand_reach_dirty(v_all,'both');
    v_redirty_done:=true;
  END IF;
  FOR v_row IN
    SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
    CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_dirty_at,s.followers_expires_at),('extended',s.extended_status,s.extended_dirty_at,s.extended_expires_at)) x(scope,status,dirty_at,expires_at)
    WHERE x.status IN ('dirty','failed') OR (x.status='ready' AND x.expires_at<statement_timestamp()+interval '1 minute')
    ORDER BY CASE x.status WHEN 'dirty' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,COALESCE(x.dirty_at,x.expires_at)
    LIMIT p_limit FOR UPDATE OF s SKIP LOCKED
  LOOP
    EXIT WHEN clock_timestamp()-v_started>=interval '45 seconds';
    BEGIN
      PERFORM set_config('statement_timeout','8s',true);
      PERFORM public.issue_1777_refresh_brand_reach(v_row.brand_id,v_row.scope);
      v_done:=v_done+1;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;
  IF v_opened IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.brand_reach_refresh_state s WHERE
      s.followers_status IN ('dirty','failed') OR s.extended_status IN ('dirty','failed') OR
      (s.followers_status='ready' AND s.followers_refreshed_at<v_opened) OR (s.extended_status='ready' AND s.extended_refreshed_at<v_opened)
  ) THEN UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL,updated_at=statement_timestamp() WHERE singleton; END IF;
  IF v_redirty_done THEN
    -- Recorded at the end so the control row is not held for the whole run.
    -- A re-opening during this run (new opened_at) is re-dirtied next run.
    UPDATE public.brand_reach_control SET redirtied_for=v_opened WHERE singleton AND circuit_open AND opened_at=v_opened;
  END IF;
  RETURN v_done;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1777_after_source_change(),public.issue_1777_refresh_brand_reach_batch(integer),public.issue_4943_drain_brand_reach_queue(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_after_source_change(),public.issue_1777_refresh_brand_reach_batch(integer),public.issue_4943_drain_brand_reach_queue(integer) TO service_role;
ALTER FUNCTION public.issue_1777_after_source_change() OWNER TO postgres;
ALTER FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) OWNER TO postgres;
ALTER FUNCTION public.issue_4943_drain_brand_reach_queue(integer) OWNER TO postgres;

DO $catalog$
DECLARE v_fn regprocedure;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='brand_reach_dirty_queue' AND c.relrowsecurity) THEN RAISE EXCEPTION 'issue_4943_queue_rls_missing'; END IF;
  IF EXISTS(SELECT 1 FROM information_schema.role_table_grants WHERE table_schema='public' AND table_name='brand_reach_dirty_queue' AND grantee IN ('anon','authenticated','PUBLIC')) THEN RAISE EXCEPTION 'issue_4943_queue_grant_leaked'; END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid='public.issue_1777_after_source_change()'::regprocedure) LIKE '%issue_1777_mark_brand_reach_dirty%' THEN RAISE EXCEPTION 'issue_4943_trigger_still_writes_hot_row'; END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND p.proname='issue_1777_after_source_change' AND (t.tgtype&2)=0)<>13 THEN RAISE EXCEPTION 'issue_4943_source_trigger_count'; END IF;
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_1777_after_source_change()'::regprocedure,
    'public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure,
    'public.issue_4943_drain_brand_reach_queue(integer)'::regprocedure
  ] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_fn AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_function_security:%',v_fn; END IF;
    IF has_function_privilege('anon',v_fn,'EXECUTE') OR has_function_privilege('authenticated',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'issue_4943_function_grant_leaked:%',v_fn; END IF;
  END LOOP;
END;
$catalog$;

COMMIT;
