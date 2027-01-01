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
-- 3. Thirteen triggers for the inputs that change by a write and marked nothing.
--    Six on public tables: account_claim_contacts.last_proved_at; the key
--    columns of brand_follows, blocked_users, brand_circle_preferences and
--    feature_flags; the buyer contacts on orders. Seven on the sign-in tables:
--    auth.users (ban, soft delete, email, phone), auth.identities (added,
--    removed, changed), auth.sessions (ended) and auth.mfa_amr_claims (added,
--    removed).
--    They do not work out brands. Inside the source write each only appends "this
--    account, address or number changed" to private.brand_reach_pending, so a
--    sign-in never reads, or waits for, a table that grows. After the commit the
--    minute job turns those rows into brands and queues them in
--    brand_reach_dirty_queue: issue_4943_drain_brand_reach_queue gains one block
--    that calls private.issue_4943_b6_resolve_reach_pending first.
--    A mark that fails never fails the sign-in or the write that fired it. Each
--    lock it may wait for is given up after 250 ms; then the reach circuit opens,
--    which refreshes every brand. Only if the circuit cannot be written either is
--    the mark lost: a WARNING says so, the reader answers refresh_pending (never a
--    wrong count) and the daily backstop repairs it. A sign-in that changes nothing
--    about reach writes nothing; a repeat code sign-in writes one row, which costs
--    at most one spare refresh.
--
-- I-4943-B6-EVERY-REACH-INPUT-MARKS: every input of the reach digest either
-- records its change in the source write (22 older triggers queue the brand, 13
-- append to private.brand_reach_pending, which the minute job resolves) or bounds
-- the stored expiry by its next clock flip. A migration that gives the circle a
-- new input must add one or the other; case R0 of
-- issue_4943_b6_reach_change_driven.implementor fails when a function the digest
-- is built from, an older trigger or a function that marks changes, or when a
-- source trigger is missing or switched off.
--
-- What does not change: the reader issue_1777_brand_reach_scope_status (it
-- compares the STORED expiry with now and recomputes the live digest on every
-- read), the 22 source triggers that were already there, the batch
-- issue_1777_refresh_brand_reach_batch, its cron job and the shadow. Rows already
-- stored keep their 5-minute expiry until their next refresh.
--
-- Locks: adding a trigger takes SHARE ROW EXCLUSIVE on its table until COMMIT,
-- the sign-in tables last. lock_timeout is 5 seconds: if a table is busy the
-- whole file rolls back and can be run again.
--
-- Apply only when issue_4943_b6_reach_shadow_report() says safe_to_switch for
-- both scopes. This file does not check that: a replay has an empty shadow.
--
-- ROLLBACK: run the block below without its comment marks. It restores the
-- 5-minute definition of 20290314144943 and the drain of 20290218004943, brings
-- stored expiries back in, and drops the thirteen triggers, six functions and the
-- pending table. The triggers go with their functions (CASCADE) because postgres
-- does not own the sign-in tables and may not DROP TRIGGER on them. The drain is
-- restored before the resolver it calls is dropped. Rows still pending are
-- discarded: the 5-minute expiry covers them.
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
--   DROP FUNCTION IF EXISTS public.issue_4943_b6_reach_auth_change() CASCADE;
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_install_auth_reach_triggers();
--   CREATE OR REPLACE FUNCTION public.issue_4943_drain_brand_reach_queue(p_limit integer DEFAULT 5000)
--   RETURNS integer
--   LANGUAGE plpgsql SECURITY DEFINER
--   SET search_path=public,pg_temp
--   AS $function$
--   DECLARE
--     v_taken integer:=0;
--     v_both uuid[]:='{}'::uuid[];
--     v_follower uuid[]:='{}'::uuid[];
--     v_extended uuid[]:='{}'::uuid[];
--   BEGIN
--     IF p_limit IS NULL OR p_limit<1 OR p_limit>50000 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
--     IF NOT pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0)) THEN
--       RETURN 0;
--     END IF;
--     CREATE TEMP TABLE IF NOT EXISTS issue_4943_reach_taken(brand_id uuid,scope text) ON COMMIT DROP;
--     TRUNCATE pg_temp.issue_4943_reach_taken;
--     WITH taken AS (
--       DELETE FROM public.brand_reach_dirty_queue q
--       WHERE q.id IN (
--         SELECT id FROM public.brand_reach_dirty_queue ORDER BY id LIMIT p_limit FOR UPDATE SKIP LOCKED
--       )
--       RETURNING q.brand_id,q.scope
--     )
--     INSERT INTO pg_temp.issue_4943_reach_taken(brand_id,scope) SELECT brand_id,scope FROM taken;
--     GET DIAGNOSTICS v_taken=ROW_COUNT;
--     IF v_taken=0 THEN RETURN 0; END IF;
--
--     WITH per_brand AS (
--       SELECT t.brand_id,
--         CASE
--           WHEN bool_or(t.scope='both') OR (bool_or(t.scope='follower') AND bool_or(t.scope='extended')) THEN 'both'
--           WHEN bool_or(t.scope='follower') THEN 'follower'
--           ELSE 'extended'
--         END AS scope
--       FROM pg_temp.issue_4943_reach_taken t
--       JOIN public.brands b ON b.id=t.brand_id
--       GROUP BY t.brand_id
--     )
--     SELECT
--       COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='both'),'{}'::uuid[]),
--       COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='follower'),'{}'::uuid[]),
--       COALESCE(array_agg(brand_id ORDER BY brand_id) FILTER(WHERE scope='extended'),'{}'::uuid[])
--     INTO v_both,v_follower,v_extended
--     FROM per_brand;
--
--     -- Deterministic lock order across every brand this drain touches.
--     PERFORM 1 FROM public.brand_reach_refresh_state s
--     WHERE s.brand_id=ANY(v_both||v_follower||v_extended)
--     ORDER BY s.brand_id
--     FOR UPDATE;
--     IF cardinality(v_both)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_both,'both'); END IF;
--     IF cardinality(v_follower)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_follower,'follower'); END IF;
--     IF cardinality(v_extended)>0 THEN PERFORM public.issue_1777_mark_brand_reach_dirty(v_extended,'extended'); END IF;
--     RETURN v_taken;
--   END;
--   $function$;
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_resolve_reach_pending(integer,interval);
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_open_reach_circuit();
--   DROP FUNCTION IF EXISTS private.issue_4943_b6_reach_next_flip(uuid,text);
--   DROP TABLE IF EXISTS private.brand_reach_pending;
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

-- ── Marks: what changed is written down in the source write, and worked out later ──
-- A sign-in, sign-out, ban or source write only APPENDS "this account / address /
-- number changed" to private.brand_reach_pending. Which brands that touches is
-- worked out after the commit, by the minute job (issue_4943_drain_brand_reach_queue
-- calls private.issue_4943_b6_resolve_reach_pending first). So:
--   * nothing in the source write reads a table that grows, or waits on one;
--   * two sign-outs at the same moment are judged on what both left behind.
-- Append-only on purpose: no unique key and no ON CONFLICT. A second writer of the
-- same key would wait for the first one's commit, and a row skipped because an older
-- one is there can be taken by the job before this write commits: a lost mark.
CREATE TABLE private.brand_reach_pending (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject text NOT NULL CHECK (subject IN ('account','account_phone','code_added','code_removed','session_ended','email','phone','brand','event','all')),
  key text NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now()
) WITH (vacuum_truncate=false);
COMMENT ON TABLE private.brand_reach_pending IS
  '#4943 B6: append-only list of brand reach inputs that changed, written by the thirteen issue_4943_b6_* triggers inside the source write. Resolved to brands and emptied only by private.issue_4943_b6_resolve_reach_pending(), after commit. key: account/account_phone/session_ended = auth.users id; code_added/code_removed = auth.sessions id; email, phone = the contact as stored; brand, event = id; all = every live brand. No foreign key, unique key or ON CONFLICT on purpose: each would make a sign-in wait for somebody else. vacuum_truncate is off because truncation takes ACCESS EXCLUSIVE.';
ALTER TABLE private.brand_reach_pending OWNER TO postgres;
ALTER TABLE private.brand_reach_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brand_reach_pending FROM PUBLIC,anon,authenticated,service_role;

-- Only when the append itself fails: open the reach circuit, and the batch
-- refreshes every brand. If that cannot be written either, a WARNING is all that is
-- left: the source write still stands, the reader answers refresh_pending (never a
-- wrong count), and the daily backstop repairs it within 25 hours.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_open_reach_circuit()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='250ms'
AS $fn$
BEGIN
  INSERT INTO public.brand_reach_control(singleton,circuit_open,opened_at,safe_reason_code,updated_at)
  VALUES(true,true,statement_timestamp(),'authority_unavailable',statement_timestamp())
  ON CONFLICT(singleton) DO UPDATE SET circuit_open=true,opened_at=statement_timestamp(),safe_reason_code='authority_unavailable',updated_at=statement_timestamp();
EXCEPTION WHEN query_canceled OR OTHERS THEN
  RAISE WARNING 'issue_4943_b6_reach_mark_lost: %',SQLSTATE;
END;
$fn$;

-- The six public tables (row level; their triggers' WHEN clauses already say that
-- an input changed).
CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_input_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='250ms'
AS $fn$
DECLARE v_old jsonb:=to_jsonb(OLD); v_new jsonb:=to_jsonb(NEW);
BEGIN
  BEGIN
    INSERT INTO private.brand_reach_pending(subject,key)
    SELECT DISTINCT x.subject,x.key FROM (
      SELECT v_new->>'channel',v_new->>'value' WHERE TG_TABLE_NAME='account_claim_contacts'
      UNION ALL SELECT 'brand',k FROM unnest(ARRAY[v_old->>'brand_id',v_new->>'brand_id']) k WHERE TG_TABLE_NAME='brand_follows'
      UNION ALL SELECT 'account',k FROM unnest(ARRAY[v_old->>'blocker_id',v_new->>'blocker_id',v_old->>'blocked_id',v_new->>'blocked_id']) k WHERE TG_TABLE_NAME='blocked_users'
      UNION ALL SELECT 'account',k FROM unnest(ARRAY[v_old->>'user_id',v_new->>'user_id']) k WHERE TG_TABLE_NAME='brand_circle_preferences'
      UNION ALL SELECT 'all','all' WHERE TG_TABLE_NAME='feature_flags'
      UNION ALL SELECT 'event',k FROM unnest(ARRAY[v_old->>'event_id',v_new->>'event_id']) k WHERE TG_TABLE_NAME='orders'
      -- A BEFORE trigger can move buyer_user_id without issue_1777_orders_source firing.
      UNION ALL SELECT 'account',k FROM unnest(ARRAY[v_old->>'buyer_user_id',v_new->>'buyer_user_id']) k
        WHERE TG_TABLE_NAME='orders' AND v_old->'buyer_user_id' IS DISTINCT FROM v_new->'buyer_user_id'
    ) x(subject,key) WHERE x.key<>'';
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    RAISE WARNING 'issue_4943_b6_reach_mark_failed: %',SQLSTATE;
    PERFORM private.issue_4943_b6_open_reach_circuit();
  END;
  RETURN NULL;
END;
$fn$;

-- The sign-in tables (statement level: one append per statement, however many rows).
-- Old and new rows are compared as sets (EXCEPT hashes), never joined: a plan kept
-- from a one-row sign-in must not turn a 10,000-row ban into a nested loop.
CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_auth_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='250ms'
AS $fn$
DECLARE v_subjects text[]; v_keys text[];
BEGIN
  BEGIN
    IF TG_TABLE_NAME='sessions' THEN
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT 'session_ended',g.user_id::text FROM gone g) x(subject,key);
    ELSIF TG_TABLE_NAME='mfa_amr_claims' AND TG_OP='INSERT' THEN
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT 'code_added',c.session_id::text FROM came c
       WHERE c.authentication_method IN ('otp','magiclink','recovery')) x(subject,key);
    ELSIF TG_TABLE_NAME='mfa_amr_claims' THEN
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT 'code_removed',g.session_id::text FROM gone g
       WHERE g.authentication_method IN ('otp','magiclink','recovery')) x(subject,key);
    ELSIF TG_TABLE_NAME='users' THEN
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (
        SELECT 'account',a.id::text FROM (SELECT c.id,c.banned_until,c.deleted_at FROM came c EXCEPT SELECT g.id,g.banned_until,g.deleted_at FROM gone g) a
        UNION SELECT 'email',a.email::text FROM (SELECT g.id,g.email FROM gone g EXCEPT SELECT c.id,c.email FROM came c) a
        UNION SELECT 'email',a.email::text FROM (SELECT c.id,c.email FROM came c EXCEPT SELECT g.id,g.email FROM gone g) a
        UNION SELECT 'phone',a.phone::text FROM (SELECT g.id,g.phone FROM gone g EXCEPT SELECT c.id,c.phone FROM came c) a
        UNION SELECT 'phone',a.phone::text FROM (SELECT c.id,c.phone FROM came c EXCEPT SELECT g.id,g.phone FROM gone g) a
      ) x(subject,key) WHERE x.key<>'';
    ELSIF TG_OP='INSERT' THEN -- auth.identities from here on
      -- A new unverified email identity proves nothing until a code sign-in, which is its own row.
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT k.subject,k.key FROM came i
       CROSS JOIN LATERAL (VALUES('email',i.identity_data->>'email'),('phone',i.identity_data->>'phone'),('account_phone',CASE WHEN i.provider='phone' THEN i.user_id::text END)) k(subject,key)
       WHERE NOT (i.provider='email' AND lower(COALESCE(i.identity_data->>'email_verified','')) NOT IN ('true','t'))) x WHERE x.key<>'';
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT k.subject,k.key FROM gone i
       CROSS JOIN LATERAL (VALUES('email',i.identity_data->>'email'),('phone',i.identity_data->>'phone'),('account_phone',CASE WHEN i.provider='phone' THEN i.user_id::text END)) k(subject,key)) x WHERE x.key<>'';
    ELSE
      WITH o AS (SELECT g.user_id,g.provider,g.identity_data->>'email' AS email,g.identity_data->>'email_verified' AS verified,g.identity_data->>'phone' AS phone,CASE WHEN g.provider='email' THEN g.updated_at END AS at FROM gone g),
           n AS (SELECT c.user_id,c.provider,c.identity_data->>'email' AS email,c.identity_data->>'email_verified' AS verified,c.identity_data->>'phone' AS phone,CASE WHEN c.provider='email' THEN c.updated_at END AS at FROM came c)
      SELECT array_agg(x.subject),array_agg(x.key) INTO v_subjects,v_keys FROM (SELECT DISTINCT k.subject,k.key FROM ((TABLE o EXCEPT TABLE n) UNION ALL (TABLE n EXCEPT TABLE o)) i
       CROSS JOIN LATERAL (VALUES('email',i.email),('phone',i.phone),('account_phone',CASE WHEN i.provider='phone' THEN i.user_id::text END)) k(subject,key)) x WHERE x.key<>'';
    END IF;
    -- Nothing relevant changed: leave without touching the pending table at all.
    IF v_keys IS NULL THEN RETURN NULL; END IF;
    INSERT INTO private.brand_reach_pending(subject,key) SELECT u.s,u.k FROM unnest(v_subjects,v_keys) u(s,k);
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    RAISE WARNING 'issue_4943_b6_reach_mark_failed: %',SQLSTATE;
    PERFORM private.issue_4943_b6_open_reach_circuit();
  END;
  RETURN NULL;
END;
$fn$;

-- After the commit: take pending rows oldest first, work out the brands, append them
-- to brand_reach_dirty_queue for the drain. Taking and queueing commit together, so a
-- crash leaves the rows where they were. One chunk = one pass over the guest tables,
-- however many contacts it holds (at most p_chunk). At least one chunk a run, then
-- more until p_budget. A chunk that cannot be worked out queues every live brand.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_resolve_reach_pending(p_chunk integer DEFAULT 1000,p_budget interval DEFAULT interval '10 seconds')
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $fn$
DECLARE
  v_started timestamptz:=clock_timestamp(); v_total integer:=0; v_taken integer; v_all boolean;
  -- As text until inside the guarded block: a key that is no uuid must cost one full
  -- refresh, not stop every later run on the same row.
  v_accounts text[]; v_account_phones text[]; v_added text[]; v_removed text[]; v_ended text[]; v_brands text[]; v_events text[];
  v_emails text[]; v_phones text[]; v_by_account uuid[]; v_by_event uuid[]; v_by_contact uuid[];
BEGIN
  IF p_chunk IS NULL OR p_chunk<1 OR p_chunk>5000 OR p_budget IS NULL THEN RAISE EXCEPTION 'reach_pending_limit_invalid'; END IF;
  -- The batch's and the drain's writer lock (re-entrant inside them).
  IF NOT pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0)) THEN RETURN 0; END IF;
  LOOP
    -- The rows are picked once, in their own step: as an IN (... LIMIT) subquery the
    -- planner may run the pick again for every row, and then the limit holds nothing.
    -- And as an array, not a join: the table is emptied every minute, so its statistics
    -- say it has no rows, and a join then compares every pending row with every pick.
    WITH pick AS MATERIALIZED (SELECT q.id FROM private.brand_reach_pending q ORDER BY q.id LIMIT p_chunk FOR UPDATE SKIP LOCKED),
    taken AS (
      DELETE FROM private.brand_reach_pending p WHERE p.id=ANY(ARRAY(SELECT id FROM pick))
      RETURNING p.subject,p.key)
    SELECT count(*),COALESCE(bool_or(subject='all'),false),
      array_agg(DISTINCT key) FILTER(WHERE subject='account'),array_agg(DISTINCT key) FILTER(WHERE subject='account_phone'),
      array_agg(DISTINCT key) FILTER(WHERE subject='code_added'),array_agg(DISTINCT key) FILTER(WHERE subject='code_removed'),
      array_agg(DISTINCT key) FILTER(WHERE subject='session_ended'),array_agg(DISTINCT key) FILTER(WHERE subject='brand'),
      array_agg(DISTINCT key) FILTER(WHERE subject='event'),
      COALESCE(array_agg(DISTINCT lower(btrim(key))) FILTER(WHERE subject='email'),'{}'),
      array_agg(DISTINCT key) FILTER(WHERE subject='phone')
      INTO v_taken,v_all,v_accounts,v_account_phones,v_added,v_removed,v_ended,v_brands,v_events,v_emails,v_phones FROM taken;
    EXIT WHEN v_taken=0;
    v_total:=v_total+v_taken;
    BEGIN
      IF NOT v_all THEN
        v_phones:=ARRAY(SELECT DISTINCT public.issue_4273_phone_key(k) FROM unnest(v_phones) k);
        -- A code sign-in was recorded: the mailbox may be proved from now on. Always marked.
        IF v_added IS NOT NULL THEN
          v_emails:=v_emails||ARRAY(SELECT lower(btrim(i.identity_data->>'email')) FROM auth.sessions s JOIN auth.identities i ON i.user_id=s.user_id AND i.provider='email'
            JOIN auth.users u ON u.id=i.user_id AND lower(btrim(u.email))=lower(btrim(i.identity_data->>'email')) WHERE s.id=ANY(v_added::uuid[]));
        END IF;
        -- Sessions or codes ended: only accounts with no code session left now
        -- (account_owns_contact, email arm b) can have lost the proof. A later
        -- sign-in that hides the gap has its own row.
        IF v_removed IS NOT NULL THEN
          v_ended:=COALESCE(v_ended,'{}')||ARRAY(SELECT s.user_id::text FROM auth.sessions s WHERE s.id=ANY(v_removed::uuid[]));
        END IF;
        IF cardinality(v_ended)>0 THEN
          v_emails:=v_emails||ARRAY(SELECT lower(btrim(i.identity_data->>'email')) FROM auth.identities i JOIN auth.users u ON u.id=i.user_id AND lower(btrim(u.email))=lower(btrim(i.identity_data->>'email'))
            WHERE i.user_id=ANY(v_ended::uuid[]) AND i.provider='email'
            AND NOT EXISTS(SELECT 1 FROM auth.sessions s JOIN auth.mfa_amr_claims a ON a.session_id=s.id
              WHERE s.user_id=i.user_id AND s.created_at>=i.updated_at AND a.authentication_method IN ('otp','magiclink','recovery')));
        END IF;
        IF v_account_phones IS NOT NULL THEN
          v_phones:=v_phones||ARRAY(SELECT public.issue_4273_phone_key(u.phone::text) FROM auth.users u WHERE u.id=ANY(v_account_phones::uuid[]));
        END IF;
        -- Each lookup runs once, here: inside the INSERT the planner runs it as well, to
        -- guess how many rows unnest gives, and one contact lookup reads every guest order.
        v_by_account:=CASE WHEN v_accounts IS NOT NULL THEN public.issue_1777_impacted_brands(v_accounts::uuid[],NULL,NULL) END;
        v_by_event:=CASE WHEN v_events IS NOT NULL THEN public.issue_1777_impacted_brands(NULL,NULL,v_events::uuid[]) END;
        v_by_contact:=private.issue_4962_contact_brands(v_emails,v_phones);
        INSERT INTO public.brand_reach_dirty_queue(brand_id,scope)
        SELECT DISTINCT x.b,x.scope FROM (
          SELECT unnest(v_brands::uuid[]),'both'
          UNION ALL SELECT unnest(v_by_account),'both'
          UNION ALL SELECT unnest(v_by_event),'extended'
          UNION ALL SELECT unnest(v_by_contact),'extended'
        ) x(b,scope) WHERE x.b IS NOT NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_b6_reach_resolve_failed: % (every live brand is queued instead)',SQLSTATE;
      v_all:=true;
    END;
    IF v_all THEN INSERT INTO public.brand_reach_dirty_queue(brand_id,scope) SELECT b.id,'both' FROM public.brands b WHERE b.deleted_at IS NULL; END IF;
    EXIT WHEN v_taken<p_chunk OR clock_timestamp()-v_started>=p_budget;
  END LOOP;
  RETURN v_total;
END;
$fn$;

-- The drain of 20290218004943 byte for byte, plus one block: resolve what is pending first.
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
  -- #4943 B6: first turn the changes written down since the last run into brands.
  BEGIN
    PERFORM private.issue_4943_b6_resolve_reach_pending();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943_b6_reach_resolve_lost_run: %',SQLSTATE;
  END;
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

-- The CI image has a bare auth.users and no other GoTrue table, so the sign-in
-- triggers are installed by a function: the migration calls it, and so does the
-- suite after it has created the GoTrue tables. SECURITY INVOKER on purpose.
-- No UPDATE OF list and no column in a WHEN clause on a sign-in table: Postgres
-- refuses ALTER COLUMN ... TYPE on a column a trigger definition names, which would
-- stop a sign-in service upgrade. One trigger per event: Postgres gives the changed
-- rows (transition tables) only to a trigger with a single event.
CREATE OR REPLACE FUNCTION private.issue_4943_b6_install_auth_reach_triggers()
RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog
AS $fn$
DECLARE v_n integer:=0;
BEGIN
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid='auth.users'::regclass AND NOT attisdropped AND attname IN ('banned_until','deleted_at','email','phone'))=4 THEN
    CREATE OR REPLACE TRIGGER issue_4943_b6_users_source AFTER UPDATE ON auth.users
      REFERENCING OLD TABLE AS gone NEW TABLE AS came FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    v_n:=v_n+1;
  END IF;
  IF to_regclass('auth.identities') IS NOT NULL AND to_regclass('auth.sessions') IS NOT NULL AND to_regclass('auth.mfa_amr_claims') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER issue_4943_b6_identities_source AFTER INSERT ON auth.identities
      REFERENCING NEW TABLE AS came FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_identities_removed_source AFTER DELETE ON auth.identities
      REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_identities_change_source AFTER UPDATE ON auth.identities
      REFERENCING OLD TABLE AS gone NEW TABLE AS came FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_sessions_source AFTER DELETE ON auth.sessions
      REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    CREATE OR REPLACE TRIGGER issue_4943_b6_amr_source AFTER INSERT ON auth.mfa_amr_claims
      REFERENCING NEW TABLE AS came FOR EACH STATEMENT EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    -- Depth 0 only: a code record that goes with its session (the foreign key's
    -- cascade, once per session) is already covered by the sessions trigger.
    CREATE OR REPLACE TRIGGER issue_4943_b6_amr_removed_source AFTER DELETE ON auth.mfa_amr_claims
      REFERENCING OLD TABLE AS gone FOR EACH STATEMENT WHEN (pg_trigger_depth()=0) EXECUTE FUNCTION public.issue_4943_b6_reach_auth_change();
    v_n:=v_n+6;
  END IF;
  RETURN v_n;
END;
$fn$;

ALTER FUNCTION private.issue_4943_b6_reach_next_flip(uuid,text) OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_open_reach_circuit() OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_resolve_reach_pending(integer,interval) OWNER TO postgres;
ALTER FUNCTION public.issue_4943_b6_reach_input_change() OWNER TO postgres;
ALTER FUNCTION public.issue_4943_b6_reach_auth_change() OWNER TO postgres;
ALTER FUNCTION public.issue_4943_drain_brand_reach_queue(integer) OWNER TO postgres;
ALTER FUNCTION private.issue_4943_b6_install_auth_reach_triggers() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4943_b6_reach_next_flip(uuid,text),private.issue_4943_b6_open_reach_circuit(),
  private.issue_4943_b6_resolve_reach_pending(integer,interval),public.issue_4943_b6_reach_input_change(),
  public.issue_4943_b6_reach_auth_change(),public.issue_4943_drain_brand_reach_queue(integer),
  private.issue_4943_b6_install_auth_reach_triggers() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_drain_brand_reach_queue(integer) TO service_role;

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
  IF v_n<>7 THEN
    -- Only the bare CI image, which has none of these three tables, may go on.
    IF to_regclass('auth.identities') IS NOT NULL OR to_regclass('auth.sessions') IS NOT NULL OR to_regclass('auth.mfa_amr_claims') IS NOT NULL THEN
      RAISE EXCEPTION 'issue_4943_b6_auth_trigger_missing: % of 7',v_n;
    END IF;
    RAISE NOTICE 'issue_4943_b6: no sign-in tables here, % of 7 auth reach triggers installed',v_n;
  END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text NOT LIKE 'auth.%'
       AND p.oid='public.issue_4943_b6_reach_input_change()'::regprocedure)<>6 THEN
    RAISE EXCEPTION 'issue_4943_b6_public_trigger_count';
  END IF;
END;
$install$;

COMMIT;
