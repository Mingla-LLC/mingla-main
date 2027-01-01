-- Issue #4943 step B slice B6 (the switch): brand reach goes from a 5-minute
-- expiry to change-driven, with a 24-hour backstop.
--
-- Before: every brand was recomputed every 5 minutes whatever happened (about
-- 68,000 a day, 22 % of database time); the shadow (20290314144943) counted
-- 660,688 of those with 0 changed circles. But 20290314144943 also listed
-- inputs of the circle that marked nothing when they changed. Under a 5-minute
-- expiry that cost a few minutes; under a daily one the brand's count would be
-- missing (the reader sees the circle moved and answers refresh_pending) for up
-- to a day. So this file closes those inputs in the same step:
--
-- 1. issue_1777_refresh_brand_reach(uuid,text) is the body of 20290314144943
--    byte for byte, except the stored expiry. In all four places (follower and
--    extended, on the unchanged path and on the full rewrite) it is now 24 hours
--    plus a fixed 0 to 3599 seconds derived from the brand id and scope, so the
--    daily backstop is spread over an hour, or the next clock flip of that
--    circle when one comes sooner.
-- 2. Clock flips (issue_4943_b6_reach_next_flip): an input that changes with no
--    write at all. A ban that ends, and an extra contact that stops counting 12
--    months after it was last proved, 29 February included.
-- 3. Twelve triggers for the inputs that change by a write and marked nothing.
--    Six on public tables: account_claim_contacts.last_proved_at; the key
--    columns of brand_follows, blocked_users, brand_circle_preferences and
--    feature_flags; the buyer contacts on orders. Six on the sign-in tables:
--    auth.users (ban, soft delete, email, phone), auth.identities (two),
--    auth.sessions (ended) and auth.mfa_amr_claims (two).
--    They only append to brand_reach_dirty_queue, as the 22 source triggers of
--    #1777 and #4962 do. One that fails never fails the sign-in or the write
--    that fired it: it opens the reach circuit, which refreshes every brand. A
--    sign-in that changes nothing about reach queues nothing.
--
-- I-4943-B6-EVERY-REACH-INPUT-MARKS: every input of the reach digest either
-- marks its brands dirty when it changes or bounds the stored expiry by its next
-- clock flip. A migration that gives the circle a new input must add one or the
-- other; case R0 of issue_4943_b6_reach_change_driven.implementor fails when a
-- function the digest is built from changes, or a source trigger is missing or
-- switched off.
--
-- What does not change: the reader issue_1777_brand_reach_scope_status (it
-- compares the STORED expiry with now and recomputes the live digest on every
-- read), the 22 source triggers that were already there, the batch, its cron
-- job and the shadow. Rows already stored keep their 5-minute expiry until their
-- next refresh.
--
-- Locks: adding a trigger takes SHARE ROW EXCLUSIVE on its table until COMMIT,
-- the sign-in tables last. lock_timeout is 5 seconds: if a table is busy the
-- whole file rolls back and can be run again.
--
-- Apply only when issue_4943_b6_reach_shadow_report() says safe_to_switch for
-- both scopes. This file does not check that: a replay has an empty shadow.
--
-- ROLLBACK: run the block below without its comment marks. It restores the
-- 5-minute definition of 20290314144943, brings stored expiries back in, and
-- drops the twelve triggers and six functions. The triggers go with their
-- functions (CASCADE) because postgres does not own the sign-in tables and may
-- not DROP TRIGGER on auth.mfa_amr_claims.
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
--   SET LOCAL lock_timeout='5s';
--   DROP FUNCTION IF EXISTS public.issue_4943_b6_reach_input_change() CASCADE;
--   DROP FUNCTION IF EXISTS public.issue_4943_b6_reach_sessions_ended() CASCADE;
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_install_auth_reach_triggers();
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_flipped_emails(uuid[],uuid);
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_open_reach_circuit();
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_reach_next_flip(uuid,text);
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
      UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp(),followers_expires_at=LEAST(statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',private.issue_4943_b6_reach_next_flip(p_brand_id,p_scope)),followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND followers_status='ready' AND followers_generation_id=v_prev_generation AND followers_truth_digest=v_digest;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_refreshed_at=statement_timestamp(),extended_expires_at=LEAST(statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',private.issue_4943_b6_reach_next_flip(p_brand_id,p_scope)),extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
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
    UPDATE public.brand_reach_refresh_state SET followers_status='ready',followers_generation_id=v_generation,followers_member_count=v_count,followers_truth_digest=v_digest,followers_refreshed_at=statement_timestamp(),followers_expires_at=LEAST(statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',private.issue_4943_b6_reach_next_flip(p_brand_id,p_scope)),followers_last_safe_error_code=NULL,followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSE
    UPDATE public.brand_reach_refresh_state SET extended_status='ready',extended_generation_id=v_generation,extended_member_count=v_count,extended_truth_digest=v_digest,extended_refreshed_at=statement_timestamp(),extended_expires_at=LEAST(statement_timestamp()+interval '24 hours'+abs(hashtextextended(p_brand_id::text||':'||p_scope,0)%3600)*interval '1 second',private.issue_4943_b6_reach_next_flip(p_brand_id,p_scope)),extended_last_safe_error_code=NULL,extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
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

-- The clock rule: the next moment this circle changes with no write, or NULL.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_reach_next_flip(p_brand_id uuid,p_scope text)
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
DECLARE
  v_now timestamptz:=statement_timestamp();
  v_until timestamptz:=statement_timestamp()+interval '25 hours';
  v_flip timestamptz; r record;
BEGIN
  -- A ban that ends inside the window gives the person back with no write.
  IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='auth.users'::regclass AND attname='banned_until' AND NOT attisdropped) THEN
    FOR r IN EXECUTE 'SELECT u.id,u.banned_until AS at FROM auth.users u WHERE u.banned_until>$1 AND u.banned_until<$2 ORDER BY u.banned_until,u.id' USING v_now,v_until LOOP
      IF p_brand_id=ANY(public.issue_1777_impacted_brands(ARRAY[r.id],NULL,NULL)) THEN v_flip:=r.at; EXIT; END IF;
    END LOOP;
  END IF;
  -- A proved extra contact stops counting after 12 months (account_owns_contact:
  -- last_proved_at >= now() - 12 months). That test and last_proved_at + 12 months
  -- disagree around 29 February, so the next midnight and the next day are edges too.
  IF p_scope='extended' AND EXISTS(SELECT 1 FROM public.account_claim_contacts c WHERE c.revoked_at IS NULL
       AND c.last_proved_at+interval '12 months'>v_now-interval '2 days' AND c.last_proved_at+interval '12 months'<v_until) THEN
    SELECT LEAST(v_flip,min(f.at)) INTO v_flip
      FROM private.issue_4962_brand_attendance(p_brand_id) a
      JOIN public.account_claim_contacts c ON c.channel=a.channel AND c.value=a.contact AND c.revoked_at IS NULL
      CROSS JOIN LATERAL (SELECT c.last_proved_at+interval '12 months' AS e) x
      CROSS JOIN LATERAL (VALUES(x.e+interval '1 microsecond'),(date_trunc('day',x.e)+interval '1 day'),(x.e+interval '1 day 1 microsecond')) f(at)
     WHERE x.e>v_now-interval '2 days' AND x.e<v_until AND f.at>v_now;
  END IF;
  RETURN v_flip;
END;
$fn$;

-- A failed mark opens the reach circuit, as #1777's and #4962's triggers do: the
-- batch then refreshes every brand. OTHERS does not include a statement timeout,
-- so query_canceled is named here and in both trigger functions: a slow mark must
-- not fail a sign-in either.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_open_reach_circuit()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
BEGIN
  INSERT INTO public.brand_reach_control(singleton,circuit_open,opened_at,safe_reason_code,updated_at)
  VALUES(true,true,statement_timestamp(),'authority_unavailable',statement_timestamp())
  ON CONFLICT(singleton) DO UPDATE SET circuit_open=true,opened_at=statement_timestamp(),safe_reason_code='authority_unavailable',updated_at=statement_timestamp();
EXCEPTION WHEN query_canceled OR OTHERS THEN NULL;
END;
$fn$;

-- Email accounts whose only mailbox proof is a code sign-in session
-- (account_owns_contact, email arm b). Returns the addresses whose proof flips:
-- no qualifying session other than p_new_claim is left.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_flipped_emails(p_user_ids uuid[],p_new_claim uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
DECLARE v_emails text[];
BEGIN
  SELECT array_agg(DISTINCT lower(btrim(i.identity_data->>'email'))) INTO v_emails
    FROM auth.identities i JOIN auth.users u ON u.id=i.user_id
   WHERE i.user_id=ANY(p_user_ids) AND i.provider='email'
     AND lower(btrim(i.identity_data->>'email'))=lower(btrim(u.email))
     AND NOT EXISTS(SELECT 1 FROM auth.sessions s JOIN auth.mfa_amr_claims a ON a.session_id=s.id
       WHERE s.user_id=i.user_id AND s.created_at>=i.updated_at
         AND a.authentication_method IN ('otp','magiclink','recovery') AND a.id IS DISTINCT FROM p_new_claim);
  RETURN COALESCE(v_emails,'{}'::text[]);
END;
$fn$;

-- One row of one input changed: queue the brands it can move.
CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_input_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
DECLARE
  v_old jsonb:=CASE WHEN TG_OP='INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new jsonb:=CASE WHEN TG_OP='DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_src text:=TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME;
  v_scope text:='extended'; v_brands uuid[]:='{}'::uuid[]; v_user uuid;
  v_emails text[]:='{}'::text[]; v_phones text[]:='{}'::text[];
BEGIN
  BEGIN
    IF v_src='auth.users' THEN
      IF v_old->'banned_until' IS DISTINCT FROM v_new->'banned_until' OR v_old->'deleted_at' IS DISTINCT FROM v_new->'deleted_at' THEN
        v_scope:='both';
        v_brands:=public.issue_1777_impacted_brands(ARRAY[(v_new->>'id')::uuid],NULL,NULL);
      END IF;
      IF v_old->'email' IS DISTINCT FROM v_new->'email' THEN v_emails:=ARRAY[v_old->>'email',v_new->>'email']; END IF;
      IF v_old->'phone' IS DISTINCT FROM v_new->'phone' THEN v_phones:=ARRAY[v_old->>'phone',v_new->>'phone']; END IF;
    ELSIF v_src='auth.identities' THEN
      -- A new unverified email identity proves nothing until a code sign-in, which the amr trigger reports.
      IF TG_OP='INSERT' AND v_new->>'provider'='email' AND lower(COALESCE(v_new->'identity_data'->>'email_verified','')) NOT IN ('true','t') THEN RETURN NULL; END IF;
      v_emails:=ARRAY[v_old->'identity_data'->>'email',v_new->'identity_data'->>'email'];
      v_phones:=ARRAY[v_old->'identity_data'->>'phone',v_new->'identity_data'->>'phone'];
      IF 'phone' IN (v_old->>'provider',v_new->>'provider') THEN
        v_phones:=v_phones||ARRAY(SELECT to_jsonb(u)->>'phone' FROM auth.users u WHERE u.id IN ((v_old->>'user_id')::uuid,(v_new->>'user_id')::uuid));
      END IF;
    ELSIF v_src='auth.mfa_amr_claims' THEN
      SELECT s.user_id INTO v_user FROM auth.sessions s WHERE s.id=COALESCE(v_new->>'session_id',v_old->>'session_id')::uuid;
      IF v_user IS NULL THEN RETURN NULL; END IF;
      v_emails:=private.issue_4943_b6_flipped_emails(ARRAY[v_user],(v_new->>'id')::uuid);
    ELSIF v_src='public.account_claim_contacts' THEN
      IF v_new->>'channel'='email' THEN v_emails:=ARRAY[v_new->>'value']; ELSE v_phones:=ARRAY[v_new->>'value']; END IF;
    ELSIF v_src='public.orders' THEN
      v_brands:=public.issue_1777_impacted_brands(
        ARRAY[(v_old->>'buyer_user_id')::uuid,(v_new->>'buyer_user_id')::uuid],NULL,
        ARRAY[(v_old->>'event_id')::uuid,(v_new->>'event_id')::uuid]);
    ELSIF v_src='public.feature_flags' THEN
      v_scope:='both';
      SELECT array_agg(b.id) INTO v_brands FROM public.brands b WHERE b.deleted_at IS NULL;
    ELSE -- brand_follows, blocked_users, brand_circle_preferences: a re-keyed row
      v_scope:='both';
      v_brands:=public.issue_1777_impacted_brands(
        ARRAY[(v_old->>'user_id')::uuid,(v_new->>'user_id')::uuid,(v_old->>'blocker_id')::uuid,(v_new->>'blocker_id')::uuid,(v_old->>'blocked_id')::uuid,(v_new->>'blocked_id')::uuid],
        ARRAY[(v_old->>'brand_id')::uuid,(v_new->>'brand_id')::uuid],NULL);
    END IF;
    v_emails:=ARRAY(SELECT DISTINCT lower(btrim(x)) FROM unnest(v_emails) x WHERE btrim(x)<>'');
    v_phones:=ARRAY(SELECT DISTINCT k FROM unnest(v_phones) x CROSS JOIN LATERAL public.issue_4273_phone_key(x) k WHERE k IS NOT NULL);
    IF cardinality(v_emails)+cardinality(v_phones)>0 THEN
      v_brands:=COALESCE(v_brands,'{}'::uuid[])||private.issue_4962_contact_brands(v_emails,v_phones);
    END IF;
    INSERT INTO public.brand_reach_dirty_queue(brand_id,scope)
    SELECT DISTINCT b,v_scope FROM unnest(COALESCE(v_brands,'{}'::uuid[])) b WHERE b IS NOT NULL;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    PERFORM private.issue_4943_b6_open_reach_circuit();
    RAISE WARNING 'issue_4943_b6_reach_invalidation_failed: %',SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;

-- Statement level: a sign-out everywhere deletes many sessions in one statement.
CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_sessions_ended()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
DECLARE v_users uuid[]; v_emails text[];
BEGIN
  BEGIN
    SELECT array_agg(DISTINCT g.user_id) INTO v_users FROM gone g;
    IF v_users IS NULL THEN RETURN NULL; END IF;
    v_emails:=private.issue_4943_b6_flipped_emails(v_users,NULL);
    IF cardinality(v_emails)=0 THEN RETURN NULL; END IF;
    INSERT INTO public.brand_reach_dirty_queue(brand_id,scope)
    SELECT DISTINCT b,'extended' FROM unnest(private.issue_4962_contact_brands(v_emails,NULL)) b WHERE b IS NOT NULL;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    PERFORM private.issue_4943_b6_open_reach_circuit();
    RAISE WARNING 'issue_4943_b6_reach_invalidation_failed: %',SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;

-- The CI image has a bare auth.users and no other GoTrue table, so the auth
-- triggers are installed by a function: the migration calls it, and so does the
-- suite after it has created the GoTrue tables. SECURITY INVOKER on purpose.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_install_auth_reach_triggers()
RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog
AS $fn$
DECLARE v_n integer:=0;
BEGIN
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid='auth.users'::regclass AND NOT attisdropped AND attname IN ('banned_until','deleted_at','email','phone'))=4 THEN
    CREATE OR REPLACE TRIGGER issue_4943_b6_users_source AFTER UPDATE OF banned_until,deleted_at,email,phone ON auth.users
      FOR EACH ROW WHEN (OLD.banned_until IS DISTINCT FROM NEW.banned_until OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
        OR OLD.email IS DISTINCT FROM NEW.email OR OLD.phone IS DISTINCT FROM NEW.phone)
      EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
    v_n:=v_n+1;
  END IF;
  IF to_regclass('auth.identities') IS NOT NULL AND to_regclass('auth.sessions') IS NOT NULL AND to_regclass('auth.mfa_amr_claims') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER issue_4943_b6_identities_source AFTER INSERT OR DELETE ON auth.identities
      FOR EACH ROW EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_identities_change_source AFTER UPDATE OF user_id,provider,identity_data,updated_at ON auth.identities
      FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.provider IS DISTINCT FROM NEW.provider
        OR OLD.identity_data->>'email' IS DISTINCT FROM NEW.identity_data->>'email'
        OR OLD.identity_data->>'email_verified' IS DISTINCT FROM NEW.identity_data->>'email_verified'
        OR OLD.identity_data->>'phone' IS DISTINCT FROM NEW.identity_data->>'phone'
        OR (NEW.provider='email' AND OLD.updated_at IS DISTINCT FROM NEW.updated_at))
      EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_sessions_source AFTER DELETE ON auth.sessions
      REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_sessions_ended();
    CREATE OR REPLACE TRIGGER issue_4943_b6_amr_source AFTER INSERT ON auth.mfa_amr_claims
      FOR EACH ROW WHEN (NEW.authentication_method IN ('otp','magiclink','recovery'))
      EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_amr_removed_source AFTER DELETE ON auth.mfa_amr_claims
      FOR EACH ROW WHEN (OLD.authentication_method IN ('otp','magiclink','recovery'))
      EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
    v_n:=v_n+5;
  END IF;
  RETURN v_n;
END;
$fn$;

ALTER FUNCTION private.issue_4943_b6_reach_next_flip(uuid,text) OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_open_reach_circuit() OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_flipped_emails(uuid[],uuid) OWNER TO postgres;
ALTER FUNCTION public.issue_4943_b6_reach_input_change() OWNER TO postgres;
ALTER FUNCTION public.issue_4943_b6_reach_sessions_ended() OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_install_auth_reach_triggers() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4943_b6_reach_next_flip(uuid,text),private.issue_4943_b6_open_reach_circuit(),
  private.issue_4943_b6_flipped_emails(uuid[],uuid),public.issue_4943_b6_reach_input_change(),
  public.issue_4943_b6_reach_sessions_ended(),private.issue_4943_b6_install_auth_reach_triggers() FROM PUBLIC,anon,authenticated;

SET LOCAL lock_timeout='5s';
CREATE OR REPLACE TRIGGER issue_4943_b6_claim_proof_source AFTER UPDATE OF last_proved_at ON public.account_claim_contacts
  FOR EACH ROW WHEN (OLD.last_proved_at IS DISTINCT FROM NEW.last_proved_at) EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
CREATE OR REPLACE TRIGGER issue_4943_b6_follow_key_source AFTER UPDATE OF user_id,brand_id ON public.brand_follows
  FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.brand_id IS DISTINCT FROM NEW.brand_id) EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
CREATE OR REPLACE TRIGGER issue_4943_b6_block_key_source AFTER UPDATE OF blocker_id,blocked_id ON public.blocked_users
  FOR EACH ROW WHEN (OLD.blocker_id IS DISTINCT FROM NEW.blocker_id OR OLD.blocked_id IS DISTINCT FROM NEW.blocked_id) EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
CREATE OR REPLACE TRIGGER issue_4943_b6_preference_key_source AFTER UPDATE OF user_id ON public.brand_circle_preferences
  FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id) EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
CREATE OR REPLACE TRIGGER issue_4943_b6_flag_key_source AFTER UPDATE OF flag_key ON public.feature_flags
  FOR EACH ROW WHEN (OLD.flag_key IS DISTINCT FROM NEW.flag_key) EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
CREATE OR REPLACE TRIGGER issue_4943_b6_order_contact_source AFTER UPDATE OF buyer_email,buyer_phone,buyer_phone_e164 ON public.orders
  FOR EACH ROW WHEN (OLD.buyer_email IS DISTINCT FROM NEW.buyer_email OR OLD.buyer_phone IS DISTINCT FROM NEW.buyer_phone
    OR OLD.buyer_phone_e164 IS DISTINCT FROM NEW.buyer_phone_e164 OR OLD.buyer_user_id IS DISTINCT FROM NEW.buyer_user_id)
  EXECUTE FUNCTION public.issue_4943_b6_reach_input_change();
DO $install$
DECLARE v_n integer;
BEGIN
  -- Last: these take SHARE ROW EXCLUSIVE on the sign-in tables until COMMIT.
  v_n:=private.issue_4943_b6_install_auth_reach_triggers();
  IF v_n<>6 THEN
    -- Only the bare CI image, which has none of these three tables, may go on.
    IF to_regclass('auth.identities') IS NOT NULL OR to_regclass('auth.sessions') IS NOT NULL OR to_regclass('auth.mfa_amr_claims') IS NOT NULL THEN
      RAISE EXCEPTION 'issue_4943_b6_auth_trigger_missing: % of 6',v_n;
    END IF;
    RAISE NOTICE 'issue_4943_b6: no sign-in tables here, % of 6 auth reach triggers installed',v_n;
  END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text NOT LIKE 'auth.%'
       AND p.oid='public.issue_4943_b6_reach_input_change()'::regprocedure)<>6 THEN
    RAISE EXCEPTION 'issue_4943_b6_public_trigger_count';
  END IF;
END;
$install$;

COMMIT;
