-- Issue #4943 step B slice B6 (the switch): brand reach goes from a 5-minute
-- expiry to change-driven, with a 24-hour backstop.
--
-- Every source change already marks its brand dirty and the every-minute batch
-- refreshes dirty scopes first. The 5-minute expiry on top of that recomputed
-- every brand every 5 minutes (about 68,000 a day, 22 % of database time); the
-- shadow (20290314144943) counted 660,688 of those with 0 changed circles.
--
-- What changes: issue_1777_refresh_brand_reach(uuid,text) is the body of
-- 20290314144943 byte for byte, except the stored expiry. In all four places
-- (follower and extended, on the unchanged path and on the full rewrite) it is
-- now 24 hours plus a fixed 0 to 3599 seconds derived from the brand id and
-- scope, so the daily backstop is spread over an hour instead of landing on
-- every brand in the same minute.
--
-- What does not change: the reader issue_1777_brand_reach_scope_status (it
-- compares the STORED expiry with now and recomputes the live digest on every
-- read), the source triggers, the batch, its cron job and the shadow. Rows
-- already stored keep their 5-minute expiry until their next refresh.
--
-- Apply only when issue_4943_b6_reach_shadow_report() says safe_to_switch for
-- both scopes. This file does not check that: a replay has an empty shadow.
--
-- ROLLBACK: run the block below without its comment marks. It restores the
-- 5-minute definition of 20290314144943 and brings stored expiries back in.
--
--   BEGIN;
--   CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach(p_brand_id uuid,p_scope text)
--   RETURNS void
--   LANGUAGE plpgsql SECURITY DEFINER
--   SET search_path=public,extensions,pg_temp
--   AS $function$
--   DECLARE
--     v_started timestamptz:=clock_timestamp(); v_generation uuid:=gen_random_uuid();
--     v_count bigint; v_digest bytea; v_material_count bigint; v_material_digest bytea;
--     v_enabled boolean;
--     v_prev_status text; v_prev_generation uuid; v_prev_count bigint; v_prev_digest bytea;
--     v_stored_count bigint; v_stored_digest bytea;
--   BEGIN
--     IF p_scope NOT IN ('follower','extended') THEN RAISE EXCEPTION 'circle_scope_invalid'; END IF;
--     PERFORM pg_advisory_xact_lock(hashtextextended('issue_1777:'||p_brand_id::text||':'||p_scope,0));
--     IF p_scope='follower' THEN
--       SELECT COALESCE(bool_and(is_enabled),false) INTO v_enabled FROM public.feature_flags WHERE flag_key='brand_circle_followers_v1';
--     ELSE
--       SELECT count(*)=3 AND bool_and(is_enabled) INTO v_enabled FROM public.feature_flags WHERE flag_key IN ('brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
--     END IF;
--     INSERT INTO public.brand_reach_refresh_state(brand_id) VALUES(p_brand_id) ON CONFLICT(brand_id) DO NOTHING;
--     IF NOT COALESCE(v_enabled,false) THEN
--       DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope;
--       IF p_scope='follower' THEN
--         UPDATE public.brand_reach_refresh_state SET followers_status='disabled',followers_generation_id=NULL,followers_member_count=NULL,followers_truth_digest=NULL,followers_refreshed_at=NULL,followers_expires_at=NULL,followers_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--       ELSE
--         UPDATE public.brand_reach_refresh_state SET extended_status='disabled',extended_generation_id=NULL,extended_member_count=NULL,extended_truth_digest=NULL,extended_refreshed_at=NULL,extended_expires_at=NULL,extended_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--       END IF;
--       RETURN;
--     END IF;
--
--     CREATE TEMP TABLE IF NOT EXISTS issue_1777_circle_resolved(
--       user_id uuid,ring text,display_name text,avatar_url text,reason_code text
--     ) ON COMMIT DROP;
--     TRUNCATE pg_temp.issue_1777_circle_resolved;
--     INSERT INTO pg_temp.issue_1777_circle_resolved SELECT * FROM public.issue_1777_resolve_brand_circle_members(p_brand_id,p_scope,NULL);
--     SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
--       INTO v_count,v_digest FROM pg_temp.issue_1777_circle_resolved;
--     -- #4943 B2: the circle has not changed since the current generation was
--     -- written, and that generation's stored rows still hash to the same count
--     -- and digest (same expression as the equivalence check below), so only
--     -- extend its freshness. No brand_reach_members row is written or deleted.
--     -- Rows that drifted take the full path and are rewritten. Empty circles keep
--     -- the full path: it writes no member rows anyway.
--     IF p_scope='follower' THEN
--       SELECT followers_status,followers_generation_id,followers_member_count,followers_truth_digest
--         INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
--         FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
--     ELSE
--       SELECT extended_status,extended_generation_id,extended_member_count,extended_truth_digest
--         INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
--         FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
--     END IF;
--     -- #4943 B6 shadow: a scope still 'ready' with no queued dirty mark is a
--     -- TTL-only refresh (every dirty mark sets the status to 'dirty'; a source
--     -- change not yet drained sits in brand_reach_dirty_queue). It is counted in
--     -- this session's tally (the batch flushes it to brand_reach_shadow_daily)
--     -- and, when the resolved circle differs from the stored result (the count
--     -- and digest B2 compares), named in brand_reach_shadow. Each step is its own
--     -- sub-block under a 100 ms lock_timeout (restored after); a step that fails
--     -- only WARNs and is counted as a failed write for this scope, so the
--     -- report can never read a lost write as clean. If the refresh itself fails,
--     -- its EXCEPTION block below undoes all of this with the rest of the refresh.
--     DECLARE
--       v_b6_lt text:=current_setting('lock_timeout');
--       v_b6_ttl boolean:=false;
--       v_b6_changed boolean:=v_prev_count IS DISTINCT FROM v_count OR v_prev_digest IS DISTINCT FROM v_digest;
--     BEGIN
--       BEGIN
--         PERFORM set_config('lock_timeout','100ms',true);
--         v_b6_ttl:=v_prev_status='ready' AND NOT EXISTS(
--           SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=p_brand_id AND q.scope IN (p_scope,'both'));
--       EXCEPTION WHEN OTHERS THEN
--         v_b6_ttl:=false;
--         PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'queue_check',SQLSTATE);
--       END;
--       IF v_b6_ttl THEN
--         BEGIN
--           CREATE TEMP TABLE IF NOT EXISTS issue_4943_b6_shadow_tally(scope text,day date,changed boolean,at timestamptz) ON COMMIT DROP;
--           INSERT INTO pg_temp.issue_4943_b6_shadow_tally(scope,day,changed,at)
--           VALUES(p_scope,(statement_timestamp() AT TIME ZONE 'UTC')::date,v_b6_changed,statement_timestamp());
--         EXCEPTION WHEN OTHERS THEN
--           PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'tally',SQLSTATE);
--         END;
--       END IF;
--       IF v_b6_ttl AND v_b6_changed THEN
--         BEGIN
--           PERFORM set_config('lock_timeout','100ms',true);
--           INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES(p_brand_id,p_scope,statement_timestamp(),true);
--         EXCEPTION WHEN OTHERS THEN
--           PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'named_row',SQLSTATE);
--         END;
--       END IF;
--       PERFORM set_config('lock_timeout',v_b6_lt,true);
--     END;
--     IF v_prev_status='ready' AND v_count>0 AND v_prev_generation IS NOT NULL
--        AND v_prev_count=v_count AND v_prev_digest=v_digest THEN
--       SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
--         INTO v_stored_count,v_stored_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_prev_generation AND ring=p_scope;
--     END IF;
--     IF v_stored_count IS NOT NULL AND v_stored_count=v_count AND v_stored_digest=v_digest THEN
--       IF p_scope='follower' THEN
--         UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
--         WHERE brand_id=p_brand_id AND followers_status='ready' AND followers_generation_id=v_prev_generation AND followers_truth_digest=v_digest;
--       ELSE
--         UPDATE public.brand_reach_refresh_state SET extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
--         WHERE brand_id=p_brand_id AND extended_status='ready' AND extended_generation_id=v_prev_generation AND extended_truth_digest=v_digest;
--       END IF;
--       IF FOUND THEN RETURN; END IF;
--     END IF;
--     INSERT INTO public.brand_reach_members(brand_id,generation_id,user_id,ring,ring_order,display_name,avatar_url,reason_code)
--     SELECT p_brand_id,v_generation,user_id,ring,CASE ring WHEN 'follower' THEN 2 ELSE 3 END,display_name,avatar_url,reason_code
--     FROM pg_temp.issue_1777_circle_resolved;
--     SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
--       INTO v_material_count,v_material_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation AND ring=p_scope;
--     IF v_count<>v_material_count OR v_digest IS DISTINCT FROM v_material_digest THEN RAISE EXCEPTION 'circle_refresh_equivalence_failed'; END IF;
--     IF p_scope='follower' THEN
--       UPDATE public.brand_reach_refresh_state SET followers_status='ready',followers_generation_id=v_generation,followers_member_count=v_count,followers_truth_digest=v_digest,followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_safe_error_code=NULL,followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--     ELSE
--       UPDATE public.brand_reach_refresh_state SET extended_status='ready',extended_generation_id=v_generation,extended_member_count=v_count,extended_truth_digest=v_digest,extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_safe_error_code=NULL,extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--     END IF;
--     DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope AND generation_id<>v_generation;
--   EXCEPTION WHEN OTHERS THEN
--     DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation;
--     IF p_scope='follower' THEN
--       UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL,followers_last_safe_error_code='circle_refresh_failed',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--     ELSIF p_scope='extended' THEN
--       UPDATE public.brand_reach_refresh_state SET extended_status='failed',extended_member_count=NULL,extended_truth_digest=NULL,extended_last_safe_error_code='circle_refresh_failed',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
--     END IF;
--   END;
--   $function$;
--
--   REVOKE ALL ON FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) FROM PUBLIC,anon,authenticated;
--   GRANT EXECUTE ON FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) TO service_role;
--   ALTER FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) OWNER TO postgres;
--   UPDATE public.brand_reach_refresh_state SET followers_expires_at=LEAST(followers_expires_at,statement_timestamp()+interval '5 minutes'), extended_expires_at=LEAST(extended_expires_at,statement_timestamp()+interval '5 minutes');
--   COMMIT;
--
-- END ROLLBACK

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach(p_brand_id uuid,p_scope text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,extensions,pg_temp
AS $function$
DECLARE
  v_started timestamptz:=clock_timestamp(); v_generation uuid:=gen_random_uuid();
  v_count bigint; v_digest bytea; v_material_count bigint; v_material_digest bytea;
  v_enabled boolean;
  v_prev_status text; v_prev_generation uuid; v_prev_count bigint; v_prev_digest bytea;
  v_stored_count bigint; v_stored_digest bytea;
BEGIN
  IF p_scope NOT IN ('follower','extended') THEN RAISE EXCEPTION 'circle_scope_invalid'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('issue_1777:'||p_brand_id::text||':'||p_scope,0));
  IF p_scope='follower' THEN
    SELECT COALESCE(bool_and(is_enabled),false) INTO v_enabled FROM public.feature_flags WHERE flag_key='brand_circle_followers_v1';
  ELSE
    SELECT count(*)=3 AND bool_and(is_enabled) INTO v_enabled FROM public.feature_flags WHERE flag_key IN ('brand_circle_extended_v1','brand_circle_extended_controls_ios_v1','brand_circle_extended_controls_android_v1');
  END IF;
  INSERT INTO public.brand_reach_refresh_state(brand_id) VALUES(p_brand_id) ON CONFLICT(brand_id) DO NOTHING;
  IF NOT COALESCE(v_enabled,false) THEN
    DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope;
    IF p_scope='follower' THEN
      UPDATE public.brand_reach_refresh_state SET followers_status='disabled',followers_generation_id=NULL,followers_member_count=NULL,followers_truth_digest=NULL,followers_refreshed_at=NULL,followers_expires_at=NULL,followers_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_status='disabled',extended_generation_id=NULL,extended_member_count=NULL,extended_truth_digest=NULL,extended_refreshed_at=NULL,extended_expires_at=NULL,extended_last_safe_error_code=NULL,updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
    END IF;
    RETURN;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS issue_1777_circle_resolved(
    user_id uuid,ring text,display_name text,avatar_url text,reason_code text
  ) ON COMMIT DROP;
  TRUNCATE pg_temp.issue_1777_circle_resolved;
  INSERT INTO pg_temp.issue_1777_circle_resolved SELECT * FROM public.issue_1777_resolve_brand_circle_members(p_brand_id,p_scope,NULL);
  SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
    INTO v_count,v_digest FROM pg_temp.issue_1777_circle_resolved;
  -- #4943 B2: the circle has not changed since the current generation was
  -- written, and that generation's stored rows still hash to the same count
  -- and digest (same expression as the equivalence check below), so only
  -- extend its freshness. No brand_reach_members row is written or deleted.
  -- Rows that drifted take the full path and are rewritten. Empty circles keep
  -- the full path: it writes no member rows anyway.
  IF p_scope='follower' THEN
    SELECT followers_status,followers_generation_id,followers_member_count,followers_truth_digest
      INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
      FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
  ELSE
    SELECT extended_status,extended_generation_id,extended_member_count,extended_truth_digest
      INTO v_prev_status,v_prev_generation,v_prev_count,v_prev_digest
      FROM public.brand_reach_refresh_state WHERE brand_id=p_brand_id;
  END IF;
  -- #4943 B6 shadow: a scope still 'ready' with no queued dirty mark is a
  -- TTL-only refresh (every dirty mark sets the status to 'dirty'; a source
  -- change not yet drained sits in brand_reach_dirty_queue). It is counted in
  -- this session's tally (the batch flushes it to brand_reach_shadow_daily)
  -- and, when the resolved circle differs from the stored result (the count
  -- and digest B2 compares), named in brand_reach_shadow. Each step is its own
  -- sub-block under a 100 ms lock_timeout (restored after); a step that fails
  -- only WARNs and is counted as a failed write for this scope, so the
  -- report can never read a lost write as clean. If the refresh itself fails,
  -- its EXCEPTION block below undoes all of this with the rest of the refresh.
  DECLARE
    v_b6_lt text:=current_setting('lock_timeout');
    v_b6_ttl boolean:=false;
    v_b6_changed boolean:=v_prev_count IS DISTINCT FROM v_count OR v_prev_digest IS DISTINCT FROM v_digest;
  BEGIN
    BEGIN
      PERFORM set_config('lock_timeout','100ms',true);
      v_b6_ttl:=v_prev_status='ready' AND NOT EXISTS(
        SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=p_brand_id AND q.scope IN (p_scope,'both'));
    EXCEPTION WHEN OTHERS THEN
      v_b6_ttl:=false;
      PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'queue_check',SQLSTATE);
    END;
    IF v_b6_ttl THEN
      BEGIN
        CREATE TEMP TABLE IF NOT EXISTS issue_4943_b6_shadow_tally(scope text,day date,changed boolean,at timestamptz) ON COMMIT DROP;
        INSERT INTO pg_temp.issue_4943_b6_shadow_tally(scope,day,changed,at)
        VALUES(p_scope,(statement_timestamp() AT TIME ZONE 'UTC')::date,v_b6_changed,statement_timestamp());
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'tally',SQLSTATE);
      END;
    END IF;
    IF v_b6_ttl AND v_b6_changed THEN
      BEGIN
        PERFORM set_config('lock_timeout','100ms',true);
        INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed) VALUES(p_brand_id,p_scope,statement_timestamp(),true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.issue_4943_b6_reach_shadow_note_failure(p_scope,'named_row',SQLSTATE);
      END;
    END IF;
    PERFORM set_config('lock_timeout',v_b6_lt,true);
  END;
  IF v_prev_status='ready' AND v_count>0 AND v_prev_generation IS NOT NULL
     AND v_prev_count=v_count AND v_prev_digest=v_digest THEN
    SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
      INTO v_stored_count,v_stored_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_prev_generation AND ring=p_scope;
  END IF;
  IF v_stored_count IS NOT NULL AND v_stored_count=v_count AND v_stored_digest=v_digest THEN
    IF p_scope='follower' THEN
      UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND followers_status='ready' AND followers_generation_id=v_prev_generation AND followers_truth_digest=v_digest;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND extended_status='ready' AND extended_generation_id=v_prev_generation AND extended_truth_digest=v_digest;
    END IF;
    IF FOUND THEN RETURN; END IF;
  END IF;
  INSERT INTO public.brand_reach_members(brand_id,generation_id,user_id,ring,ring_order,display_name,avatar_url,reason_code)
  SELECT p_brand_id,v_generation,user_id,ring,CASE ring WHEN 'follower' THEN 2 ELSE 3 END,display_name,avatar_url,reason_code
  FROM pg_temp.issue_1777_circle_resolved;
  SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
    INTO v_material_count,v_material_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation AND ring=p_scope;
  IF v_count<>v_material_count OR v_digest IS DISTINCT FROM v_material_digest THEN RAISE EXCEPTION 'circle_refresh_equivalence_failed'; END IF;
  IF p_scope='follower' THEN
    UPDATE public.brand_reach_refresh_state SET followers_status='ready',followers_generation_id=v_generation,followers_member_count=v_count,followers_truth_digest=v_digest,followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',followers_last_safe_error_code=NULL,followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSE
    UPDATE public.brand_reach_refresh_state SET extended_status='ready',extended_generation_id=v_generation,extended_member_count=v_count,extended_truth_digest=v_digest,extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',extended_last_safe_error_code=NULL,extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  END IF;
  DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND ring=p_scope AND generation_id<>v_generation;
EXCEPTION WHEN OTHERS THEN
  DELETE FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_generation;
  IF p_scope='follower' THEN
    UPDATE public.brand_reach_refresh_state SET followers_status='failed',followers_member_count=NULL,followers_truth_digest=NULL,followers_last_safe_error_code='circle_refresh_failed',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSIF p_scope='extended' THEN
    UPDATE public.brand_reach_refresh_state SET extended_status='failed',extended_member_count=NULL,extended_truth_digest=NULL,extended_last_safe_error_code='circle_refresh_failed',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) TO service_role;
ALTER FUNCTION public.issue_1777_refresh_brand_reach(uuid,text) OWNER TO postgres;

COMMIT;
