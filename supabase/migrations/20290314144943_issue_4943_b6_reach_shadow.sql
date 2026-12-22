-- Issue #4943 step B slice B6 (SHADOW half): brand reach records, for every
-- refresh that only the 5-minute expiry asked for, whether the circle had
-- changed anyway. A change there means a source changed with no dirty mark,
-- i.e. a missing or incomplete trigger.
--
-- Nothing about refresh results or timing changes. The 5-minute TTL in
-- issue_1777_refresh_brand_reach and the reader's freshness_expired threshold
-- are untouched; the switch to a 24 h backstop is a later PR, allowed only when
-- issue_4943_b6_reach_shadow_report() says safe_to_switch for both scopes.
--
-- What this migration adds
--   * public.brand_reach_shadow(brand_id, scope, at, digest_changed): one row
--     per TTL-only refresh. Counts only: no person, name or contact data.
--     RLS on, no policies; service_role may SELECT; nobody but the owner writes.
--   * issue_1777_refresh_brand_reach(uuid,text): body = production / B2
--     (20290310064943) plus ONE block, after the circle is resolved and the
--     stored state read. A refresh is TTL-only when the scope is still 'ready'
--     (every dirty mark, from the drain or the circuit re-dirty, sets 'dirty')
--     and brand_reach_dirty_queue holds no row for this brand and scope or
--     'both' (a source change not yet drained). digest_changed = the resolved
--     count or digest differs from the stored followers_/extended_member_count
--     and _truth_digest, the same pair B2 compares before it skips. The row is
--     written inside the refresh's own EXCEPTION block, so a failed refresh
--     records nothing. Return value, member rows, state rows, generation,
--     expiry and grants are unchanged.
--   * issue_1777_refresh_brand_reach_batch(integer): body = production /
--     20290228014943 plus a 14-day prune of brand_reach_shadow, done by the
--     single writer right after the queue drain, in its own sub-block that
--     only WARNs on failure. No new cron job.
--   * issue_4943_b6_reach_shadow_report(days 1..14): per scope, TTL-only
--     refreshes, changed digests and first_at in the last <days> days, and
--     safe_to_switch over the last 14 days: true only when there is at least
--     one row, 0 changed digests, a row in each of the 14 rolling 24 h slots
--     (14 days of data under a 14-day retention), and rows on two different
--     weekends (Saturday or Sunday, UTC). service_role may EXECUTE.
--
-- Reach sources (what issue_1777_resolve_brand_circle_members reads, through
-- private.issue_4962_eligible / _extended_links / _brand_attendee_accounts /
-- _brand_attendance / _owned_contacts and public.account_owns_contact) and
-- their dirty triggers, read from production on 2026-12-22:
--   source                                   dirty trigger
--   profiles (active, explorer_deleted_at,   yes  issue_1777_profiles_source
--     visibility_mode, names, avatar_url)
--   friends                                  yes  issue_1777_friends_source
--   blocked_users                            yes  issue_1777_blocked_users_source
--   pairings                                 yes  issue_1777_pairings_source
--   feature_flags (four circle flags)        yes  issue_1777_flags_source
--   feature_flags (extended_default_on)      yes  issue_4962_default_on_flag_source
--   events                                   yes  issue_1777_events_source
--   event_dates                              yes  issue_1777_event_dates_source
--   orders (event_id, buyer_user_id,         yes  issue_1777_orders_source
--     payment_status)
--   tickets (order_id, event_id, status,     yes  issue_1777_tickets_source
--     approval_status)
--   tickets (holder_*)                       yes  issue_4962_ticket_holder_source
--   brand_follows (insert/delete)            yes  issue_1777_brand_follows_source
--   brand_people                             yes  issue_1777_brand_people_source
--   brand_circle_preferences                 yes  issue_1777_preferences_source
--   brand_circle_exits                       yes  issue_1777_exits_source
--   reservations                             yes  issue_4962_reservations_source
--   event_rsvps                              yes  issue_4962_event_rsvps_source
--   event_rsvp_guests                        yes  issue_4962_event_rsvp_guests_source
--   verified_phone_identities                yes  issue_4962_verified_phone_source
--   account_claim_contacts (user_id,         yes  issue_4962_claim_contact_source
--     channel, value, revoked_at)
--   guest_comp_entries                       yes  issue_4962_guest_comps_source
--   venue_guest_list_entries                 yes  issue_4962_guest_list_source
--   Sources WITHOUT a dirty trigger (class C; they keep a clock):
--   auth.users.banned_until                  no   time edge: a ban that ends
--                                                 returns a person with no
--                                                 write (no code sets bans)
--   auth.users.deleted_at (soft delete)      no
--   auth.identities (email / phone, used to  no   attendance matching when
--     match guest contacts to accounts)           brand_circle_extended_default_on_v1 is on
--   account_claim_contacts.last_proved_at    no   time edge: a proof older than
--     (account_owns_contact, 12 months)           12 months stops counting
--   orders.buyer_email / buyer_phone /       no   guest-buyer contacts (column
--     buyer_phone_e164                            not in the trigger list)
--   brand_follows.muted_until                n/a  read by the #4962 send and
--                                                 campaign functions, not by
--                                                 the circle; it never changes
--                                                 a stored circle
--   Whether issue_1777_impacted_brands names every brand a change touches is
--   exactly what the shadow measures.
--
-- Cost: one EXISTS on brand_reach_dirty_queue (drained every minute; 0 rows
-- in production on 2026-12-22) and one 4-column insert per TTL-only refresh,
-- about 47 a minute in production (~234 ready scopes / 5 min) = ~68 k rows a
-- day, ~0.95 M rows (~70 MB with the BRIN index) at the 14-day cap.
--
-- Rollback: CREATE OR REPLACE issue_1777_refresh_brand_reach with the body of
-- 20290310064943 and issue_1777_refresh_brand_reach_batch with the body of
-- 20290228014943 (both verbatim apart from the two marked #4943 B6 blocks),
-- then DROP FUNCTION public.issue_4943_b6_reach_shadow_report(integer) and
-- DROP TABLE public.brand_reach_shadow.
--
-- MINGLA-INVARIANT: I-4943-B6-1 | issue #4943 | every TTL-only brand reach refresh (scope 'ready', no queued dirty mark) writes one brand_reach_shadow row whose digest_changed says whether the resolved circle differs from the stored one; dirty, failed and disabled refreshes write none; the refresh result is the same with or without the shadow; brand_reach_shadow is readable only by service_role and written only by the owner.

BEGIN;

CREATE TABLE IF NOT EXISTS public.brand_reach_shadow(
  brand_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('follower','extended')),
  at timestamptz NOT NULL,
  digest_changed boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS brand_reach_shadow_at_brin ON public.brand_reach_shadow USING brin(at);
CREATE INDEX IF NOT EXISTS brand_reach_shadow_changed_idx ON public.brand_reach_shadow(at) WHERE digest_changed;
COMMENT ON TABLE public.brand_reach_shadow IS
  'Issue #4943 B6 shadow. One row per TTL-only brand reach refresh (no dirty mark since the last refresh); digest_changed=true names a source change that had no dirty trigger. Counts only, 14-day retention (pruned by issue_1777_refresh_brand_reach_batch). Read with issue_4943_b6_reach_shadow_report(days).';
ALTER TABLE public.brand_reach_shadow ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brand_reach_shadow FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.brand_reach_shadow TO service_role;
ALTER TABLE public.brand_reach_shadow OWNER TO postgres;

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
  -- change not yet drained sits in brand_reach_dirty_queue). Record whether the
  -- circle it resolved differs from the stored result (same count and digest
  -- B2 compares). Checked after the circle was resolved, so a change the
  -- resolve saw has its queue row visible here. If this refresh fails, the
  -- EXCEPTION block below undoes this row with the rest of the refresh.
  IF v_prev_status='ready' AND NOT EXISTS(
    SELECT 1 FROM public.brand_reach_dirty_queue q WHERE q.brand_id=p_brand_id AND q.scope IN (p_scope,'both')
  ) THEN
    INSERT INTO public.brand_reach_shadow(brand_id,scope,at,digest_changed)
    VALUES(p_brand_id,p_scope,statement_timestamp(),v_prev_count IS DISTINCT FROM v_count OR v_prev_digest IS DISTINCT FROM v_digest);
  END IF;
  IF v_prev_status='ready' AND v_count>0 AND v_prev_generation IS NOT NULL
     AND v_prev_count=v_count AND v_prev_digest=v_digest THEN
    SELECT count(*)::bigint,extensions.digest(convert_to(COALESCE(jsonb_agg(jsonb_build_array(user_id,ring,display_name,avatar_url,reason_code) ORDER BY user_id),'[]'::jsonb)::text,'UTF8'),'sha256')
      INTO v_stored_count,v_stored_digest FROM public.brand_reach_members WHERE brand_id=p_brand_id AND generation_id=v_prev_generation AND ring=p_scope;
  END IF;
  IF v_stored_count IS NOT NULL AND v_stored_count=v_count AND v_stored_digest=v_digest THEN
    IF p_scope='follower' THEN
      UPDATE public.brand_reach_refresh_state SET followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
      WHERE brand_id=p_brand_id AND followers_status='ready' AND followers_generation_id=v_prev_generation AND followers_truth_digest=v_digest;
    ELSE
      UPDATE public.brand_reach_refresh_state SET extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp()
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
    UPDATE public.brand_reach_refresh_state SET followers_status='ready',followers_generation_id=v_generation,followers_member_count=v_count,followers_truth_digest=v_digest,followers_refreshed_at=statement_timestamp(),followers_expires_at=statement_timestamp()+interval '5 minutes',followers_last_safe_error_code=NULL,followers_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
  ELSE
    UPDATE public.brand_reach_refresh_state SET extended_status='ready',extended_generation_id=v_generation,extended_member_count=v_count,extended_truth_digest=v_digest,extended_refreshed_at=statement_timestamp(),extended_expires_at=statement_timestamp()+interval '5 minutes',extended_last_safe_error_code=NULL,extended_last_duration_ms=GREATEST(0,extract(milliseconds FROM clock_timestamp()-v_started)::integer),updated_at=statement_timestamp() WHERE brand_id=p_brand_id;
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

CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach_batch(p_limit integer DEFAULT 20)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_row record; v_done integer:=0; v_started timestamptz:=clock_timestamp(); v_opened timestamptz;
  v_redirtied timestamptz; v_writer boolean:=false; v_redirty_done boolean:=false; v_all uuid[];
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>80 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
  -- One writer at a time: an overlapping cron run skips the drain and the
  -- re-dirty and only refreshes rows the other run has not locked.
  v_writer:=pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0));
  IF v_writer THEN
    BEGIN
      PERFORM public.issue_4943_drain_brand_reach_queue(5000);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_brand_reach_queue_drain_failed: %',SQLSTATE;
    END;
    -- #4943 B6 shadow retention: 14 days, pruned by the single writer.
    BEGIN
      DELETE FROM public.brand_reach_shadow WHERE at<statement_timestamp()-interval '14 days';
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_b6_reach_shadow_prune_failed: %',SQLSTATE;
    END;
  END IF;
  SELECT opened_at,redirtied_for INTO v_opened,v_redirtied FROM public.brand_reach_control WHERE singleton AND circuit_open;
  IF v_opened IS NOT NULL AND v_writer AND v_redirtied IS DISTINCT FROM v_opened THEN
    v_all:=array(SELECT id FROM public.brands WHERE deleted_at IS NULL ORDER BY id);
    PERFORM 1 FROM public.brand_reach_refresh_state s WHERE s.brand_id=ANY(v_all) ORDER BY s.brand_id FOR UPDATE;
    PERFORM public.issue_1777_mark_brand_reach_dirty(v_all,'both');
    v_redirty_done:=true;
  END IF;
  -- #4943 fairness: dirty/failed by dirty_at, ready by expires_at. dirty_at is
  -- never cleared after a refresh, so it must not order ready scopes.
  FOR v_row IN
    SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
    CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_dirty_at,s.followers_expires_at),('extended',s.extended_status,s.extended_dirty_at,s.extended_expires_at)) x(scope,status,dirty_at,expires_at)
    WHERE x.status IN ('dirty','failed') OR (x.status='ready' AND x.expires_at<statement_timestamp()+interval '1 minute')
    ORDER BY CASE x.status WHEN 'dirty' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,
      CASE WHEN x.status='ready' THEN x.expires_at ELSE x.dirty_at END NULLS FIRST,
      s.brand_id,x.scope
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

REVOKE ALL ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) TO service_role;
ALTER FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_shadow_report(p_days integer DEFAULT 14)
RETURNS TABLE(scope text,ttl_only_refreshes bigint,changed_digests bigint,first_at timestamptz,safe_to_switch boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  IF p_days IS NULL OR p_days<1 OR p_days>14 THEN
    RAISE EXCEPTION 'issue_4943_b6_report_days_invalid' USING ERRCODE='22023';
  END IF;
  RETURN QUERY
  WITH scopes(sc) AS (VALUES('follower'::text),('extended'::text)),
  win AS (
    SELECT s.scope AS sc,count(*)::bigint AS n,count(*) FILTER(WHERE s.digest_changed)::bigint AS c,min(s.at) AS f
      FROM public.brand_reach_shadow s
     WHERE s.at>statement_timestamp()-make_interval(days=>p_days) AND s.at<=statement_timestamp()
     GROUP BY s.scope
  ),
  fortnight AS (
    SELECT s.scope AS sc,count(*)::bigint AS n,count(*) FILTER(WHERE s.digest_changed)::bigint AS c,
      count(DISTINCT floor(extract(epoch FROM statement_timestamp()-s.at)/86400)) AS slots,
      count(DISTINCT date_trunc('week',s.at AT TIME ZONE 'UTC')) FILTER(WHERE extract(isodow FROM s.at AT TIME ZONE 'UTC') IN (6,7)) AS weekends
      FROM public.brand_reach_shadow s
     WHERE s.at>statement_timestamp()-interval '14 days' AND s.at<=statement_timestamp()
     GROUP BY s.scope
  )
  SELECT x.sc,COALESCE(w.n,0),COALESCE(w.c,0),w.f,
    COALESCE(f.n>0 AND f.c=0 AND f.slots=14 AND f.weekends>=2,false)
    FROM scopes x LEFT JOIN win w ON w.sc=x.sc LEFT JOIN fortnight f ON f.sc=x.sc
   ORDER BY x.sc DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) TO service_role;
ALTER FUNCTION public.issue_4943_b6_reach_shadow_report(integer) OWNER TO postgres;
COMMENT ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) IS
  'Issue #4943 B6 shadow report. Per scope: TTL-only refreshes, changed digests and first_at in the last p_days (1..14) days; safe_to_switch is true only with 0 changed digests over 14 days, a row in each of the 14 rolling days, and rows on two weekends (UTC).';

DO $catalog$
DECLARE
  v_ref regprocedure:='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
  v_bat regprocedure:='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure;
  v_rep regprocedure:='public.issue_4943_b6_reach_shadow_report(integer)'::regprocedure;
  v_role text; v_priv text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_ref AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, extensions, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_ref; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_bat AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_bat; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_rep AND prosecdef AND pg_get_userbyid(proowner)='postgres') THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_rep; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_function_privilege(v_role,v_ref,'EXECUTE') OR has_function_privilege(v_role,v_bat,'EXECUTE') OR has_function_privilege(v_role,v_rep,'EXECUTE') THEN RAISE EXCEPTION 'issue_4943_b6_function_grant_leaked:%',v_role; END IF;
  END LOOP;
  IF NOT (has_function_privilege('service_role',v_ref,'EXECUTE') AND has_function_privilege('service_role',v_bat,'EXECUTE') AND has_function_privilege('service_role',v_rep,'EXECUTE')) THEN RAISE EXCEPTION 'issue_4943_b6_service_role_lost_execute'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege(v_role,'public.brand_reach_shadow',v_priv) THEN RAISE EXCEPTION 'issue_4943_b6_table_grant_leaked:%:%',v_role,v_priv; END IF;
    END LOOP;
  END LOOP;
  IF has_table_privilege('anon','public.brand_reach_shadow','SELECT') OR has_table_privilege('authenticated','public.brand_reach_shadow','SELECT') THEN RAISE EXCEPTION 'issue_4943_b6_table_read_leaked'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.brand_reach_shadow'::regclass) THEN RAISE EXCEPTION 'issue_4943_b6_rls_off'; END IF;
  IF position('INSERT INTO public.brand_reach_shadow' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('circle_refresh_equivalence_failed' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('v_prev_digest=v_digest' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('interval ''5 minutes''' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0 THEN RAISE EXCEPTION 'issue_4943_b6_refresh_body_not_in_place'; END IF;
  IF position('DELETE FROM public.brand_reach_shadow' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0
     OR position('ORDER BY CASE x.status WHEN' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0 THEN RAISE EXCEPTION 'issue_4943_b6_batch_body_not_in_place'; END IF;
END;
$catalog$;

COMMIT;
