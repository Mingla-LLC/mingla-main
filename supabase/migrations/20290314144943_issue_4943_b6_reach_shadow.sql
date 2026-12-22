-- Issue #4943 step B slice B6 (SHADOW half): brand reach counts, for every
-- refresh that only the 5-minute expiry asked for, whether the circle had
-- changed anyway. A change there means a source changed with no dirty mark,
-- i.e. a missing or incomplete trigger.
--
-- Nothing about refresh results or timing changes. The 5-minute TTL in
-- issue_1777_refresh_brand_reach and the reader's freshness_expired threshold
-- are untouched; the switch to a 24 h backstop is a later PR, allowed only when
-- issue_4943_b6_reach_shadow_report() says safe_to_switch for both scopes.
-- A shadow write that fails never fails a refresh or the batch, and it never
-- reads as clean: every failure is counted and blocks safe_to_switch.
--
-- What this migration adds
--   * public.brand_reach_shadow_daily(day, scope, ttl_only_refreshes,
--     changed_digests, failed_writes, flushes, expected_runs, first_at,
--     last_at, last_flush_at): one counter row per UTC day and scope (about 30
--     rows at the 14-day cap). flushes = batch runs whose shadow flush
--     succeeded that day; expected_runs = runs a day under the cron schedule
--     in force at each flush (the largest seen that day, so a schedule change
--     mid-day never lowers the bar). Counts only.
--   * public.brand_reach_shadow(brand_id, scope, at, digest_changed): a row
--     ONLY for a TTL-only refresh whose circle changed (digest_changed is
--     always true), naming the brand and scope of the missing trigger.
--   * public.brand_reach_shadow_faults(at, stage, sql_state): one row per
--     batch flush that failed (its tally was lost). Append-only.
--     All three tables: RLS on, no policies; service_role may SELECT; nobody but
--     the owner writes. Retention: everything before the start of UTC day -14
--     (the report's own boundary), pruned by the batch.
--   * issue_1777_refresh_brand_reach(uuid,text): body = production / B2
--     (20290310064943) plus ONE marked block, after the circle is resolved and
--     the stored state read. A refresh is TTL-only when the scope is still
--     'ready' (every dirty mark, from the drain or the circuit re-dirty, sets
--     'dirty') and brand_reach_dirty_queue holds no row for this brand and
--     scope or 'both' (a source change not yet drained). digest_changed = the
--     resolved count or digest differs from the stored
--     followers_/extended_member_count and _truth_digest, the same pair B2
--     compares before it skips. Three separate sub-blocks, each under a 100 ms
--     lock_timeout restored afterwards: the queue check, the tally row (session
--     temp table, ON COMMIT DROP) and, only when changed, the named row. A
--     failing sub-block WARNs and bumps a transaction-local failure counter
--     for the scope (issue_4943_b6_reach_shadow_note_failure). Return value,
--     member rows, state rows, generation, expiry and grants are unchanged.
--   * issue_4943_b6_reach_shadow_flush(): refuses a tally table not owned by
--     postgres (a table another role pre-created cannot inject counts), then
--     adds the tally and the failure counters to the daily rows with one
--     upsert per (day, scope) in (day, scope) order, and resets both.
--   * issue_1777_refresh_brand_reach_batch(integer): body = production /
--     20290228014943 plus two marked blocks under a 100 ms lock_timeout: the
--     prune (single writer, after the queue drain) and, as the last statement
--     before RETURN, the flush; a failed flush writes a faults row.
--     Hot row: the batch is single-writer for the drain and re-dirty only; an
--     overlapping cron run still refreshes the scopes the first run has not
--     locked (SKIP LOCKED). A per-refresh upsert would make that run wait on
--     the daily row for the rest of the first run (up to 45 s). The flush is
--     one upsert at the end of each run, so the counter row is held only for
--     the instant between the flush and COMMIT. An ACCESS EXCLUSIVE lock on a
--     shadow table costs the batch at most a few 100 ms waits. No new cron job.
--   * issue_4943_b6_reach_shadow_report(days 1..14): per scope, TTL-only
--     refreshes, changed digests, failed writes, first_at and Blast sends
--     (sent marketing_campaigns plus started marketing_send_groups) over the
--     last <days> UTC days (today included), and safe_to_switch: true only
--     when, over today and the 14 UTC days before it, there are 0 changed
--     digests, 0 failed writes, 0 named rows and 0 flush faults; every one of
--     the 14 full UTC days before today has TTL-only refreshes and flushes >=
--     98 % of that day's own stored expected_runs (read from cron.job at each
--     flush; 1440 for '* * * * *'; an unreadable schedule is unknown, never
--     clean); the newest flush is under 5 minutes old (today, a partial
--     day, is not judged for coverage, but a shadow broken right now is
--     caught); at least two Saturdays and two Sundays (UTC) have refreshes;
--     and at least one Blast was sent. service_role may EXECUTE.
--
-- Why up to 2 % lost runs a day is tolerated: the shadow exists to find a
-- MISSING TRIGGER, which is systematic: every time that source changes, the
-- next TTL-only refresh sees a changed digest, over and over for 14 days. A
-- run lost now and then (a restart, a rolled-back run, a flush that hit a
-- lock) cannot hide that; it only removes one minute of evidence. So a day
-- counts when at least 98 % of its scheduled runs flushed (about 28 lost
-- minutes allowed out of 1440), and every failed write or fault that WAS
-- recorded still blocks the switch. A shadow that breaks and stays broken
-- stops flushing, so the newest-flush check and the next day's coverage
-- both fail.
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
-- in production on 2026-12-22), three sub-blocks and one temp-table insert per
-- TTL-only refresh (about 47 a minute in production), one upsert per batch
-- run. Storage: ~30 daily rows plus one row per changed digest or fault.
--
-- Rollback: CREATE OR REPLACE issue_1777_refresh_brand_reach with the body of
-- 20290310064943 and issue_1777_refresh_brand_reach_batch with the body of
-- 20290228014943 (both verbatim apart from the marked #4943 B6 blocks), then
-- DROP FUNCTION public.issue_4943_b6_reach_shadow_report(integer),
-- public.issue_4943_b6_reach_shadow_flush(),
-- public.issue_4943_b6_reach_shadow_note_failure(text,text,text),
-- public.issue_4943_b6_cron_runs_per_day(text) and DROP TABLE
-- public.brand_reach_shadow, public.brand_reach_shadow_daily,
-- public.brand_reach_shadow_faults.
--
-- MINGLA-INVARIANT: I-4943-B6-1 | issue #4943 | every TTL-only brand reach refresh (scope 'ready', no queued dirty mark) is counted in brand_reach_shadow_daily (via the batch flush) and, when its resolved circle differs from the stored one, named in brand_reach_shadow; dirty, failed and disabled refreshes count nothing; a failing shadow write never fails a refresh or the batch and is always counted (failed_writes or a faults row), so safe_to_switch never reads a lost write as clean; the refresh result is the same with or without the shadow; the shadow tables are readable only by service_role and written only by the owner.

BEGIN;

CREATE TABLE IF NOT EXISTS public.brand_reach_shadow_daily(
  day date NOT NULL,
  scope text NOT NULL CHECK (scope IN ('follower','extended')),
  ttl_only_refreshes bigint NOT NULL DEFAULT 0 CHECK (ttl_only_refreshes>=0),
  changed_digests bigint NOT NULL DEFAULT 0 CHECK (changed_digests>=0 AND changed_digests<=ttl_only_refreshes),
  failed_writes bigint NOT NULL DEFAULT 0 CHECK (failed_writes>=0),
  flushes bigint NOT NULL DEFAULT 0 CHECK (flushes>=0),
  expected_runs numeric CHECK (expected_runs>0),
  first_at timestamptz,
  last_at timestamptz,
  last_flush_at timestamptz,
  PRIMARY KEY(day,scope)
);
COMMENT ON TABLE public.brand_reach_shadow_daily IS
  'Issue #4943 B6 shadow. One counter row per UTC day and scope: TTL-only brand reach refreshes (no dirty mark since the last refresh), how many found a changed circle, shadow writes that failed, and batch runs whose flush succeeded (flushes, last_flush_at). Written by issue_4943_b6_reach_shadow_flush() at the end of each refresh batch; 14-day retention. Read with issue_4943_b6_reach_shadow_report(days).';
CREATE TABLE IF NOT EXISTS public.brand_reach_shadow(
  brand_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('follower','extended')),
  at timestamptz NOT NULL,
  digest_changed boolean NOT NULL CHECK (digest_changed)
);
CREATE INDEX IF NOT EXISTS brand_reach_shadow_at_idx ON public.brand_reach_shadow(at);
COMMENT ON TABLE public.brand_reach_shadow IS
  'Issue #4943 B6 shadow. One row per TTL-only brand reach refresh whose circle changed with no dirty mark: names the brand and scope of a missing trigger. Counts live in brand_reach_shadow_daily. 14-day retention.';
CREATE TABLE IF NOT EXISTS public.brand_reach_shadow_faults(
  at timestamptz NOT NULL,
  stage text NOT NULL,
  sql_state text
);
CREATE INDEX IF NOT EXISTS brand_reach_shadow_faults_at_idx ON public.brand_reach_shadow_faults(at);
COMMENT ON TABLE public.brand_reach_shadow_faults IS
  'Issue #4943 B6 shadow. One row per refresh batch whose shadow flush failed (that run''s counts were lost). Any row in the last 14 days makes issue_4943_b6_reach_shadow_report say not safe. 14-day retention.';
DO $privs$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['brand_reach_shadow','brand_reach_shadow_daily','brand_reach_shadow_faults'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,anon,authenticated,service_role',t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role',t);
    EXECUTE format('ALTER TABLE public.%I OWNER TO postgres',t);
  END LOOP;
END;
$privs$;

-- Never raises: bumps this transaction's failure counter for the scope.
CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_shadow_note_failure(p_scope text,p_stage text,p_state text)
RETURNS void
LANGUAGE plpgsql
SET search_path=pg_catalog
AS $function$
DECLARE v_key text:='issue_4943_b6.failed_'||CASE WHEN p_scope='extended' THEN 'extended' ELSE 'follower' END;
BEGIN
  BEGIN
    PERFORM set_config(v_key,(GREATEST(0,COALESCE(NULLIF(current_setting(v_key,true),''),'0')::bigint)+1)::text,true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config(v_key,'1',true);
  END;
  RAISE WARNING 'issue_4943_b6_reach_shadow_write_failed: % % %',p_scope,p_stage,p_state;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_b6_reach_shadow_note_failure(text,text,text) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.issue_4943_b6_reach_shadow_note_failure(text,text,text) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_shadow_flush()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_n integer:=0;
  v_tally regclass:=to_regclass('pg_temp.issue_4943_b6_shadow_tally');
  v_day date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
  v_ff bigint:=GREATEST(0,COALESCE(NULLIF(current_setting('issue_4943_b6.failed_follower',true),''),'0')::bigint);
  v_fe bigint:=GREATEST(0,COALESCE(NULLIF(current_setting('issue_4943_b6.failed_extended',true),''),'0')::bigint);
  v_schedule text; v_expected numeric;
BEGIN
  -- Runs a day under the batch job's schedule in force now (pg_cron, read as owner).
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE 'SELECT j.schedule FROM cron.job j WHERE j.jobname=$1 AND j.active AND j.command ~ ''issue_1777_refresh_brand_reach_batch'' ORDER BY j.jobid LIMIT 1'
      INTO v_schedule USING 'issue_1777_brand_reach_refresh';
  END IF;
  v_expected:=public.issue_4943_b6_cron_runs_per_day(v_schedule);
  -- Only a tally the refresh created (as postgres) counts; a table another
  -- role created first under this name is refused, and the batch records a fault.
  IF v_tally IS NOT NULL AND (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid=v_tally)<>'postgres'::regrole THEN
    RAISE EXCEPTION 'issue_4943_b6_tally_not_owned' USING ERRCODE='42501';
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS issue_4943_b6_shadow_tally(scope text,day date,changed boolean,at timestamptz) ON COMMIT DROP;
  -- Every flush counts once per scope on today's rows (flushes,
  -- last_flush_at), whether or not it carries refreshes.
  INSERT INTO public.brand_reach_shadow_daily AS d(day,scope,ttl_only_refreshes,changed_digests,failed_writes,flushes,expected_runs,first_at,last_at,last_flush_at)
  SELECT x.day,x.scope,sum(x.n),sum(x.c),sum(x.f),sum(x.fl),max(x.ex),min(x.at),max(x.at),max(x.fa)
    FROM (
      SELECT t.day,t.scope,1 AS n,CASE WHEN t.changed THEN 1 ELSE 0 END AS c,0::bigint AS f,0 AS fl,NULL::numeric AS ex,t.at,NULL::timestamptz AS fa FROM pg_temp.issue_4943_b6_shadow_tally t
      UNION ALL SELECT v_day,'follower',0,0,v_ff,1,v_expected,NULL::timestamptz,statement_timestamp()
      UNION ALL SELECT v_day,'extended',0,0,v_fe,1,v_expected,NULL::timestamptz,statement_timestamp()
    ) x
   GROUP BY x.day,x.scope ORDER BY x.day,x.scope
  ON CONFLICT(day,scope) DO UPDATE SET
    ttl_only_refreshes=d.ttl_only_refreshes+EXCLUDED.ttl_only_refreshes,
    changed_digests=d.changed_digests+EXCLUDED.changed_digests,
    failed_writes=d.failed_writes+EXCLUDED.failed_writes,
    flushes=d.flushes+EXCLUDED.flushes,
    expected_runs=GREATEST(d.expected_runs,EXCLUDED.expected_runs),
    first_at=LEAST(d.first_at,EXCLUDED.first_at),
    last_at=GREATEST(d.last_at,EXCLUDED.last_at),
    last_flush_at=GREATEST(d.last_flush_at,EXCLUDED.last_flush_at);
  GET DIAGNOSTICS v_n=ROW_COUNT;
  TRUNCATE pg_temp.issue_4943_b6_shadow_tally;
  PERFORM set_config('issue_4943_b6.failed_follower','0',true);
  PERFORM set_config('issue_4943_b6.failed_extended','0',true);
  RETURN v_n;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_b6_reach_shadow_flush() FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.issue_4943_b6_reach_shadow_flush() OWNER TO postgres;
COMMENT ON FUNCTION public.issue_4943_b6_reach_shadow_flush() IS
  'Issue #4943 B6. Adds this session''s TTL-only refresh tally and failed-write counters to brand_reach_shadow_daily (one upsert per day and scope) and resets both; refuses a tally table postgres does not own. Called last by issue_1777_refresh_brand_reach_batch.';

-- Runs a day for a pg_cron schedule: 'N seconds', or a 5-field schedule whose
-- day-of-month, month and day-of-week are '*' (minute and hour fields may be
-- '*', '*/n', 'a', 'a-b', 'a-b/n', 'a/n' or comma lists). Anything else is NULL
-- (unknown), which the report treats as not covered.
CREATE OR REPLACE FUNCTION public.issue_4943_b6_cron_runs_per_day(p_schedule text)
RETURNS numeric
LANGUAGE plpgsql IMMUTABLE
SET search_path=pg_catalog
AS $function$
DECLARE
  v_f text[]; v_part text; v_counts integer[]:=ARRAY[]::integer[]; v_i integer; v_vals integer[];
  v_lo integer; v_hi integer; v_step integer; v_range text; v_sec integer; v_max integer;
BEGIN
  IF p_schedule IS NULL THEN RETURN NULL; END IF;
  IF p_schedule ~ '^\s*[0-9]+\s+seconds?\s*$' THEN
    v_sec:=substring(p_schedule from '[0-9]+')::integer;
    RETURN CASE WHEN v_sec BETWEEN 1 AND 59 THEN 86400.0/v_sec END;
  END IF;
  v_f:=regexp_split_to_array(btrim(p_schedule),'\s+');
  IF cardinality(v_f)<>5 OR v_f[3]<>'*' OR v_f[4]<>'*' OR v_f[5]<>'*' THEN RETURN NULL; END IF;
  FOR v_i IN 1..2 LOOP
    v_vals:=ARRAY[]::integer[];
    v_max:=CASE v_i WHEN 1 THEN 59 ELSE 23 END;
    FOREACH v_part IN ARRAY string_to_array(v_f[v_i],',') LOOP
      v_step:=COALESCE(NULLIF(split_part(v_part,'/',2),'')::integer,1);
      v_range:=split_part(v_part,'/',1);
      IF v_range='*' THEN v_lo:=0; v_hi:=v_max;
      ELSIF v_range ~ '^[0-9]+-[0-9]+$' THEN v_lo:=split_part(v_range,'-',1)::integer; v_hi:=split_part(v_range,'-',2)::integer;
      ELSIF v_range ~ '^[0-9]+$' THEN v_lo:=v_range::integer; v_hi:=v_lo; IF position('/' IN v_part)>0 THEN v_hi:=v_max; END IF;
      ELSE RETURN NULL;
      END IF;
      IF v_step<1 OR v_lo<0 OR v_hi>v_max OR v_lo>v_hi THEN RETURN NULL; END IF;
      v_vals:=v_vals||ARRAY(SELECT generate_series(v_lo,v_hi,v_step));
    END LOOP;
    v_counts:=v_counts||(SELECT count(DISTINCT x)::integer FROM unnest(v_vals) x);
  END LOOP;
  RETURN v_counts[1]*v_counts[2];
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4943_b6_cron_runs_per_day(text) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.issue_4943_b6_cron_runs_per_day(text) OWNER TO postgres;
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
    -- #4943 B6 shadow retention: everything before the start of UTC day -14,
    -- the same boundary the report reads (nothing it counts is pruned).
    -- Single writer, 100 ms lock_timeout (restored after); a failure only WARNs.
    DECLARE
      v_b6_lt text:=current_setting('lock_timeout');
      v_b6_bound timestamptz:=(((statement_timestamp() AT TIME ZONE 'UTC')::date-14)::timestamp AT TIME ZONE 'UTC');
    BEGIN
      BEGIN
        PERFORM set_config('lock_timeout','100ms',true);
        DELETE FROM public.brand_reach_shadow_daily WHERE day<(statement_timestamp() AT TIME ZONE 'UTC')::date-14;
        DELETE FROM public.brand_reach_shadow WHERE at<v_b6_bound;
        DELETE FROM public.brand_reach_shadow_faults WHERE at<v_b6_bound;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'issue_4943_b6_reach_shadow_prune_failed: %',SQLSTATE;
      END;
      PERFORM set_config('lock_timeout',v_b6_lt,true);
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
  -- #4943 B6 shadow flush: one upsert per (day, scope) as the last statement,
  -- under a 100 ms lock_timeout, so the counter row is held only until this
  -- run commits. A failed flush loses this run's tally, so it is recorded in
  -- brand_reach_shadow_faults (append-only, no shared row); the report reads
  -- any fault as not safe. If even that write fails, only a WARNING remains.
  DECLARE v_b6_lt text:=current_setting('lock_timeout'); v_b6_state text;
  BEGIN
    BEGIN
      PERFORM set_config('lock_timeout','100ms',true);
      PERFORM public.issue_4943_b6_reach_shadow_flush();
    EXCEPTION WHEN OTHERS THEN
      v_b6_state:=SQLSTATE;
      RAISE WARNING 'issue_4943_b6_reach_shadow_flush_failed: %',v_b6_state;
      BEGIN
        PERFORM set_config('lock_timeout','100ms',true);
        INSERT INTO public.brand_reach_shadow_faults(at,stage,sql_state) VALUES(statement_timestamp(),'flush',v_b6_state);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'issue_4943_b6_reach_shadow_fault_lost: %',SQLSTATE;
      END;
    END;
    PERFORM set_config('lock_timeout',v_b6_lt,true);
  END;
  RETURN v_done;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) TO service_role;
ALTER FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.issue_4943_b6_reach_shadow_report(p_days integer DEFAULT 14)
RETURNS TABLE(scope text,ttl_only_refreshes bigint,changed_digests bigint,failed_writes bigint,first_at timestamptz,blasts_in_window bigint,expected_runs_per_day numeric,safe_to_switch boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_today date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
  v_from timestamptz; v_blasts bigint; v_blasts14 bigint; v_faults bigint;
  v_bound timestamptz:=((v_today-14)::timestamp AT TIME ZONE 'UTC');
  v_schedule text; v_expected numeric; v_last_flush timestamptz;
BEGIN
  IF p_days IS NULL OR p_days<1 OR p_days>14 THEN
    RAISE EXCEPTION 'issue_4943_b6_report_days_invalid' USING ERRCODE='22023';
  END IF;
  v_from:=((v_today-(p_days-1))::timestamp AT TIME ZONE 'UTC');
  SELECT (SELECT count(*) FROM public.marketing_campaigns c WHERE c.status='sent' AND c.sent_at>=v_from AND c.sent_at<=statement_timestamp())
        +(SELECT count(*) FROM public.marketing_send_groups g WHERE g.status IN ('running','completed','partial') AND g.started_at>=v_from AND g.started_at<=statement_timestamp())
    INTO v_blasts;
  SELECT (SELECT count(*) FROM public.marketing_campaigns c WHERE c.status='sent' AND c.sent_at>=((v_today-14)::timestamp AT TIME ZONE 'UTC') AND c.sent_at<=statement_timestamp())
        +(SELECT count(*) FROM public.marketing_send_groups g WHERE g.status IN ('running','completed','partial') AND g.started_at>=((v_today-14)::timestamp AT TIME ZONE 'UTC') AND g.started_at<=statement_timestamp())
    INTO v_blasts14;
  SELECT count(*) INTO v_faults FROM public.brand_reach_shadow_faults f WHERE f.at>=v_bound;
  -- Runs a day under the schedule in force now (reported only; each day is
  -- judged against its own stored expected_runs).
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE 'SELECT j.schedule FROM cron.job j WHERE j.jobname=$1 AND j.active AND j.command ~ ''issue_1777_refresh_brand_reach_batch'' ORDER BY j.jobid LIMIT 1'
      INTO v_schedule USING 'issue_1777_brand_reach_refresh';
  END IF;
  v_expected:=public.issue_4943_b6_cron_runs_per_day(v_schedule);
  SELECT max(d.last_flush_at) INTO v_last_flush FROM public.brand_reach_shadow_daily d WHERE d.day>=v_today-1;
  RETURN QUERY
  WITH scopes(sc) AS (VALUES('follower'::text),('extended'::text)),
  win AS (
    SELECT d.scope AS sc,sum(d.ttl_only_refreshes)::bigint AS n,sum(d.changed_digests)::bigint AS c,sum(d.failed_writes)::bigint AS fw,
      min(d.first_at) FILTER(WHERE d.ttl_only_refreshes>0) AS f
      FROM public.brand_reach_shadow_daily d
     WHERE d.day>v_today-p_days AND d.day<=v_today
     GROUP BY d.scope
  ),
  fortnight AS (
    SELECT d.scope AS sc,sum(d.changed_digests)::bigint AS c,sum(d.failed_writes)::bigint AS fw,
      count(*) FILTER(WHERE d.day BETWEEN v_today-14 AND v_today-1 AND d.ttl_only_refreshes>0 AND d.flushes>=0.98*d.expected_runs) AS full_days,
      count(*) FILTER(WHERE d.ttl_only_refreshes>0 AND extract(isodow FROM d.day)=6) AS saturdays,
      count(*) FILTER(WHERE d.ttl_only_refreshes>0 AND extract(isodow FROM d.day)=7) AS sundays
      FROM public.brand_reach_shadow_daily d
     WHERE d.day>=v_today-14 AND d.day<=v_today
     GROUP BY d.scope
  ),
  named AS (
    SELECT s.scope AS sc,count(*) AS c FROM public.brand_reach_shadow s
     WHERE s.at>=v_bound GROUP BY s.scope
  )
  SELECT x.sc,COALESCE(w.n,0),COALESCE(w.c,0),COALESCE(w.fw,0),w.f,v_blasts,v_expected,
    COALESCE(f.c=0 AND f.fw=0 AND COALESCE(nm.c,0)=0 AND v_faults=0 AND f.full_days=14
      AND v_last_flush>=statement_timestamp()-interval '5 minutes'
      AND f.saturdays>=2 AND f.sundays>=2 AND v_blasts14>=1,false)
    FROM scopes x LEFT JOIN win w ON w.sc=x.sc LEFT JOIN fortnight f ON f.sc=x.sc LEFT JOIN named nm ON nm.sc=x.sc
   ORDER BY x.sc DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) TO service_role;
ALTER FUNCTION public.issue_4943_b6_reach_shadow_report(integer) OWNER TO postgres;
COMMENT ON FUNCTION public.issue_4943_b6_reach_shadow_report(integer) IS
  'Issue #4943 B6 shadow report. Per scope over the last p_days (1..14) UTC days: TTL-only refreshes, changed digests, failed shadow writes, first_at and Blast sends. safe_to_switch needs, over today and the 14 UTC days before: 0 changed, 0 failed writes, 0 named rows, 0 flush faults, refreshes and at least 98 % of the stored expected runs flushed on each of the 14 full days, a flush in the last 5 minutes, two Saturdays and two Sundays, and at least one Blast.';

DO $catalog$
DECLARE
  v_ref regprocedure:='public.issue_1777_refresh_brand_reach(uuid,text)'::regprocedure;
  v_bat regprocedure:='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure;
  v_rep regprocedure:='public.issue_4943_b6_reach_shadow_report(integer)'::regprocedure;
  v_role text; v_priv text; v_tbl text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_ref AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, extensions, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_ref; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_bat AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_bat; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_rep AND prosecdef AND pg_get_userbyid(proowner)='postgres') THEN RAISE EXCEPTION 'issue_4943_b6_function_security:%',v_rep; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.issue_4943_b6_reach_shadow_flush()'::regprocedure AND prosecdef AND pg_get_userbyid(proowner)='postgres') THEN RAISE EXCEPTION 'issue_4943_b6_function_security:flush'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(v_role,'public.issue_4943_b6_reach_shadow_flush()','EXECUTE') OR has_function_privilege(v_role,'public.issue_4943_b6_reach_shadow_note_failure(text,text,text)','EXECUTE') OR has_function_privilege(v_role,'public.issue_4943_b6_cron_runs_per_day(text)','EXECUTE') THEN RAISE EXCEPTION 'issue_4943_b6_flush_grant_leaked:%',v_role; END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_function_privilege(v_role,v_ref,'EXECUTE') OR has_function_privilege(v_role,v_bat,'EXECUTE') OR has_function_privilege(v_role,v_rep,'EXECUTE') THEN RAISE EXCEPTION 'issue_4943_b6_function_grant_leaked:%',v_role; END IF;
  END LOOP;
  IF NOT (has_function_privilege('service_role',v_ref,'EXECUTE') AND has_function_privilege('service_role',v_bat,'EXECUTE') AND has_function_privilege('service_role',v_rep,'EXECUTE')) THEN RAISE EXCEPTION 'issue_4943_b6_service_role_lost_execute'; END IF;
  FOREACH v_tbl IN ARRAY ARRAY['public.brand_reach_shadow','public.brand_reach_shadow_daily','public.brand_reach_shadow_faults'] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      FOREACH v_priv IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF has_table_privilege(v_role,v_tbl,v_priv) THEN RAISE EXCEPTION 'issue_4943_b6_table_grant_leaked:%:%:%',v_tbl,v_role,v_priv; END IF;
      END LOOP;
    END LOOP;
    IF has_table_privilege('anon',v_tbl,'SELECT') OR has_table_privilege('authenticated',v_tbl,'SELECT') THEN RAISE EXCEPTION 'issue_4943_b6_table_read_leaked:%',v_tbl; END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=v_tbl::regclass) THEN RAISE EXCEPTION 'issue_4943_b6_rls_off:%',v_tbl; END IF;
  END LOOP;
  IF position('issue_4943_b6_reach_shadow_note_failure(p_scope,''named_row''' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('circle_refresh_equivalence_failed' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('v_prev_digest=v_digest' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0
     OR position('interval ''5 minutes''' IN (SELECT prosrc FROM pg_proc WHERE oid=v_ref))=0 THEN RAISE EXCEPTION 'issue_4943_b6_refresh_body_not_in_place'; END IF;
  IF position('DELETE FROM public.brand_reach_shadow_daily' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0
     OR position('PERFORM public.issue_4943_b6_reach_shadow_flush()' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0
     OR position('INSERT INTO public.brand_reach_shadow_faults' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0
     OR position('ORDER BY CASE x.status WHEN' IN (SELECT prosrc FROM pg_proc WHERE oid=v_bat))=0 THEN RAISE EXCEPTION 'issue_4943_b6_batch_body_not_in_place'; END IF;
END;
$catalog$;

COMMIT;
