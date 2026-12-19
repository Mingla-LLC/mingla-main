-- #4943 (A2, item 4): the Admin CRM board reads in pages, set-based, and the screen asks "has anything changed?"
-- before it reloads.
--
--   crm_4943_board_rows(pipeline, limit, after_updated_at, after_id)
--        the board cards in board order (updated_at DESC, id), one keyset page at a time. Set-based: the business
--        line is the stored column (20290305304943), owner and last-activity names come from ONE ops_names_for call
--        for the whole page, owners / ICPs / the card's other pipeline are grouped once per page. Each card's JSON is
--        exactly what crm_board_list returned before this change (same keys, same values, same order).
--   crm_board_list(pipeline)            unchanged shape ({pipeline, records, total, truncated, today}); now reads
--                                        through crm_4943_board_rows (5,000 cards, as before).
--   crm_board_page(pipeline, limit, after_updated_at, after_id)
--        one page (default 500, at most 1,000): {pipeline, records, total, truncated, today, stamp, next}. next is
--        {updated_at, id} of the page's last card when the page is full, else null.
--   crm_board_stamp()                   '<revision>:<ops today>'. It changes exactly when the board's answer can
--        change. Every input of the card JSON and its envelope, and what keeps it current:
--          crm_records (title, business line, links, region, source, due, next action, rule, archive/delete,
--            updated_at; brand and place renames reach it through 20290305304943)   any row change
--          crm_record_pipelines (stage, home, grade, score, park, review, tries)   any row change
--          crm_record_owners (owners)                                              any row change
--          crm_record_icps (icp, icps)                                             any row change
--          crm_activity (the preview line)                                         any row change
--          crm_stages (column, label, legacy, the other pipeline's label)          any row change
--          seeding_cities (city, country)                                          name / country_code / insert / delete
--          ops_team_profiles (owner and author names via ops_names_for)            email / display_name / insert / delete
--          today (ops_today)                                                       part of the stamp itself
--        Names with no profile come from the email text alone, which lives in the rows above.
--   crm_4943_board_changes            an insert-only log: a trigger on each input adds ONE row per writing
--        transaction (weight 1). Inserts never wait on each other, so writers never serialise on the stamp. The
--        revision is sum(weight) over the rows visible in the reader's snapshot: every committed writer adds exactly 1,
--        whenever it commits, so a writer that started early and commits late still moves the stamp (a max(id) would
--        miss it). crm_4943_board_changes_compact() (hourly, pg_cron) folds rows older than an hour into one row
--        carrying their summed weight, in one transaction, so the sum never changes and the log stays small.
--
-- All three readers check crm_ctx() (the CRM team permission) first, as crm_board_list always has.
-- Safe to re-run. Rollback: re-run the crm_board_list body from 20290116104847_issue_4847_m47_audit_fixes.sql; drop
-- crm_board_page, crm_board_stamp, crm_4943_board_rows, crm_4943_board_stamp_value, every crm_4943_board_rev_*
-- trigger, crm_4943_board_bump(), crm_4943_board_changes_compact(), the cron job issue_4943_crm_board_changes_compact
-- and the crm_4943_board_changes table.

CREATE TABLE IF NOT EXISTS public.crm_4943_board_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  weight bigint NOT NULL DEFAULT 1 CHECK (weight >= 1),
  at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.crm_4943_board_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_4943_board_changes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_4943_board_changes TO service_role;

-- One log row per writing transaction (the flag is transaction-local; a rolled-back savepoint takes back both).
CREATE OR REPLACE FUNCTION public.crm_4943_board_bump() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF current_setting('mingla.crm_4943_board_bumped', true) IS DISTINCT FROM '1' THEN
    PERFORM set_config('mingla.crm_4943_board_bumped', '1', true);
    INSERT INTO public.crm_4943_board_changes DEFAULT VALUES;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4943_board_bump() FROM PUBLIC, anon, authenticated;

-- Folds old log rows into one, keeping sum(weight) exactly; one runner at a time.
CREATE OR REPLACE FUNCTION public.crm_4943_board_changes_compact() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_weight bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('crm_4943_board_changes_compact')) THEN RETURN 0; END IF;
  WITH gone AS (DELETE FROM public.crm_4943_board_changes WHERE at < now() - interval '1 hour' RETURNING weight)
  SELECT sum(weight) INTO v_weight FROM gone;
  IF v_weight IS NOT NULL THEN
    INSERT INTO public.crm_4943_board_changes (weight, at) VALUES (v_weight, '-infinity');
  END IF;
  RETURN COALESCE(v_weight, 0);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4943_board_changes_compact() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4943_board_changes_compact() TO service_role;

DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_records', 'crm_record_pipelines', 'crm_record_owners', 'crm_record_icps', 'crm_activity',
                           'crm_stages', 'seeding_cities', 'ops_team_profiles'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS crm_4943_board_rev_%1$s ON public.%1$I', t);
    EXECUTE format('DROP TRIGGER IF EXISTS crm_4943_board_rev_%1$s_upd ON public.%1$I', t);
    EXECUTE format('DROP TRIGGER IF EXISTS crm_4943_board_rev_%1$s_trunc ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER crm_4943_board_rev_%1$s_trunc AFTER TRUNCATE ON public.%1$I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION public.crm_4943_board_bump()', t);
  END LOOP;
  -- The crm_* inputs: any row change.
  FOREACH t IN ARRAY ARRAY['crm_records', 'crm_record_pipelines', 'crm_record_owners', 'crm_record_icps', 'crm_activity', 'crm_stages'] LOOP
    EXECUTE format('CREATE TRIGGER crm_4943_board_rev_%1$s AFTER INSERT OR UPDATE OR DELETE ON public.%1$I '
                   'FOR EACH ROW EXECUTE FUNCTION public.crm_4943_board_bump()', t);
  END LOOP;
END;
$do$;
-- seeding_cities and ops_team_profiles: only the columns the board shows (the city seeding status changes often).
CREATE TRIGGER crm_4943_board_rev_seeding_cities AFTER INSERT OR DELETE ON public.seeding_cities
  FOR EACH ROW EXECUTE FUNCTION public.crm_4943_board_bump();
CREATE TRIGGER crm_4943_board_rev_seeding_cities_upd AFTER UPDATE OF name, country_code ON public.seeding_cities
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.country_code IS DISTINCT FROM NEW.country_code)
  EXECUTE FUNCTION public.crm_4943_board_bump();
CREATE TRIGGER crm_4943_board_rev_ops_team_profiles AFTER INSERT OR DELETE ON public.ops_team_profiles
  FOR EACH ROW EXECUTE FUNCTION public.crm_4943_board_bump();
CREATE TRIGGER crm_4943_board_rev_ops_team_profiles_upd AFTER UPDATE OF email, display_name ON public.ops_team_profiles
  FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email OR OLD.display_name IS DISTINCT FROM NEW.display_name)
  EXECUTE FUNCTION public.crm_4943_board_bump();

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  -- Jobs are scheduled only from the database pg_cron reads (a copied test database skips them).
  IF current_database() <> COALESCE(current_setting('cron.database_name', true), 'postgres') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4943_crm_board_changes_compact') THEN
    PERFORM cron.unschedule('issue_4943_crm_board_changes_compact');
  END IF;
  PERFORM cron.schedule('issue_4943_crm_board_changes_compact', '17 * * * *', 'SELECT public.crm_4943_board_changes_compact()');
END;
$cron$;

-- The cards, in board order, from a keyset cursor. No permission check here: server-only, callers check crm_ctx().
CREATE OR REPLACE FUNCTION public.crm_4943_board_rows(p_pipeline text, p_limit integer,
                                                      p_after_updated_at timestamptz, p_after_id uuid)
RETURNS TABLE (id uuid, updated_at timestamptz, j jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH page AS MATERIALIZED (
    SELECT c.id, c.updated_at, c.name, c.pipeline AS home_pipeline, c.person_known, c.business_line, c.region_id,
           c.source, c.due_on, c.next_action, c.contact_rule, c.brand_id,
           x.is_home, x.stage, x.stage_reason, x.review_state, x.legacy_stage, x.grade, x.grade_source, x.score,
           x.parked_until, x.parked_reason, x.call_tries,
           st.shown_in, st.label AS stage_label, st.status AS stage_status,
           s.name AS city, s.country_code
      FROM public.crm_record_pipelines x
      JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
      LEFT JOIN public.crm_stages st ON st.pipeline = p_pipeline AND st.id = x.stage
      LEFT JOIN public.seeding_cities s ON s.id = c.region_id
     WHERE x.pipeline = p_pipeline
       AND (p_after_updated_at IS NULL
            OR c.updated_at < p_after_updated_at
            OR (c.updated_at = p_after_updated_at AND c.id > p_after_id))
     ORDER BY c.updated_at DESC, c.id
     LIMIT GREATEST(COALESCE(p_limit, 0), 0)),
  own AS MATERIALIZED (
    SELECT o.record_id, o.owner_email, o.is_main, o.added_at
      FROM public.crm_record_owners o JOIN page p ON p.id = o.record_id
     WHERE COALESCE(o.pipeline, p.home_pipeline) = p_pipeline),
  lastact AS MATERIALIZED (
    SELECT p.id AS record_id, a.occurred_at, a.kind, a.body, a.actor_email, a.call_outcome, a.channel
      FROM page p
      CROSS JOIN LATERAL (
        -- #4847 M47: the data move's own notes are History, not the card's latest word.
        SELECT a.occurred_at, a.kind, a.body, a.actor_email, a.call_outcome, a.channel
          FROM public.crm_activity a
         WHERE a.record_id = p.id AND a.kind IN ('touch', 'note', 'stage_move') AND a.via IS DISTINCT FROM 'data_move'
         ORDER BY a.occurred_at DESC, a.created_at DESC LIMIT 1) a),
  names AS MATERIALIZED (
    SELECT n.email, n.name
      FROM public.ops_names_for(ARRAY(SELECT o.owner_email FROM own o UNION SELECT l.actor_email FROM lastact l)) n),
  own_agg AS (
    SELECT o.record_id,
           jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', COALESCE(n.name, 'A teammate'), 'main', o.is_main)
                     ORDER BY o.is_main DESC, o.added_at, o.owner_email) AS owners
      FROM own o LEFT JOIN names n ON n.email = o.owner_email
     GROUP BY o.record_id),
  icp_agg AS (
    SELECT i.record_id,
           max(i.icp::text) FILTER (WHERE i.is_main) AS icp,
           jsonb_agg(i.icp ORDER BY i.is_main DESC, i.icp) AS icps
      FROM public.crm_record_icps i JOIN page p ON p.id = i.record_id
     WHERE i.pipeline = p_pipeline
     GROUP BY i.record_id),
  other_agg AS (
    SELECT y.record_id,
           jsonb_agg(jsonb_build_object('pipeline', y.pipeline, 'stage', y.stage, 'stage_label', st2.label)) AS other
      FROM public.crm_record_pipelines y JOIN page p ON p.id = y.record_id
      LEFT JOIN public.crm_stages st2 ON st2.pipeline = y.pipeline AND st2.id = y.stage
     WHERE y.pipeline <> p_pipeline
     GROUP BY y.record_id)
  SELECT p.id, p.updated_at, jsonb_build_object(
      'id', p.id, 'name', p.name, 'pipeline', p_pipeline, 'home', p.is_home,
      'person_known', p.person_known, 'business', p.business_line,
      'stage', p.stage,
      'column', COALESCE(p.shown_in, p.stage),
      'stage_label', p.stage_label,
      'legacy', p.stage_status = 'legacy',
      'stage_reason', p.stage_reason,
      'review_state', p.review_state, 'legacy_stage', p.legacy_stage,
      'grade', p.grade, 'grade_source', p.grade_source, 'score', p.score,
      'parked_until', p.parked_until, 'parked_reason', p.parked_reason,
      'call_tries', p.call_tries,
      'owners', COALESCE(oa.owners, '[]'::jsonb),
      'icp', ia.icp,
      'icps', COALESCE(ia.icps, '[]'::jsonb),
      'region_id', p.region_id,
      'city', p.city, 'country', p.country_code,
      'source', p.source,
      'due_on', p.due_on, 'next_action', p.next_action,
      'contact_rule', p.contact_rule,
      'brand_id', p.brand_id,
      'last', CASE WHEN la.record_id IS NULL THEN NULL ELSE
                jsonb_build_object('at', la.occurred_at, 'kind', la.kind, 'body', left(COALESCE(la.body, ''), 140),
                                   'by', COALESCE(ln.name, 'A teammate'), 'outcome', la.call_outcome, 'channel', la.channel) END,
      'other', COALESCE(xa.other, '[]'::jsonb),
      'updated_at', p.updated_at) AS j
    FROM page p
    LEFT JOIN own_agg oa ON oa.record_id = p.id
    LEFT JOIN icp_agg ia ON ia.record_id = p.id
    LEFT JOIN other_agg xa ON xa.record_id = p.id
    LEFT JOIN lastact la ON la.record_id = p.id
    LEFT JOIN names ln ON ln.email = la.actor_email
   ORDER BY p.updated_at DESC, p.id
$$;
REVOKE ALL ON FUNCTION public.crm_4943_board_rows(text, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4943_board_rows(text, integer, timestamptz, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.crm_4943_board_stamp_value() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(sum(c.weight), 0)::text || ':' || public.ops_today(NULL)::text FROM public.crm_4943_board_changes c
$$;
REVOKE ALL ON FUNCTION public.crm_4943_board_stamp_value() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4943_board_stamp_value() TO service_role;

-- Same contract as 20290116104847_issue_4847_m47_audit_fixes.sql (section M); the rows now come from
-- crm_4943_board_rows.
CREATE OR REPLACE FUNCTION public.crm_board_list(p_pipeline text)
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
  SELECT count(*) INTO v_total
    FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
   WHERE x.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL;
  SELECT COALESCE(jsonb_agg(r.j ORDER BY r.updated_at DESC, r.id), '[]'::jsonb) INTO v_rows
    FROM public.crm_4943_board_rows(p_pipeline, 5000, NULL, NULL) r;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'records', v_rows, 'total', v_total, 'truncated', v_total > 5000,
                            'today', public.ops_today(NULL));
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_board_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_board_list(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_board_page(p_pipeline text, p_limit integer DEFAULT 500,
                                                 p_after_updated_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; v_rows jsonb; v_total integer; v_limit integer; v_n integer; v_stamp text;
  v_last_at timestamptz; v_last_id uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  IF (p_after_updated_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'invalid_cursor: Send both after_updated_at and after_id, or neither.' USING ERRCODE = '22023';
  END IF;
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  -- STABLE: the stamp and the rows come from the same snapshot.
  v_stamp := public.crm_4943_board_stamp_value();
  SELECT count(*) INTO v_total
    FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
   WHERE x.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL;
  SELECT COALESCE(jsonb_agg(r.j ORDER BY r.updated_at DESC, r.id), '[]'::jsonb), count(*)::integer,
         (array_agg(r.updated_at ORDER BY r.updated_at ASC, r.id DESC))[1],
         (array_agg(r.id ORDER BY r.updated_at ASC, r.id DESC))[1]
    INTO v_rows, v_n, v_last_at, v_last_id
    FROM public.crm_4943_board_rows(p_pipeline, v_limit, p_after_updated_at, p_after_id) r;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'records', v_rows, 'total', v_total, 'truncated', v_total > 5000,
                            'today', public.ops_today(NULL), 'stamp', v_stamp,
                            'next', CASE WHEN v_n = v_limit THEN jsonb_build_object('updated_at', v_last_at, 'id', v_last_id) END);
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_board_page(text, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_board_page(text, integer, timestamptz, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_board_stamp()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN public.crm_4943_board_stamp_value();
END;
$function$;
REVOKE ALL ON FUNCTION public.crm_board_stamp() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_board_stamp() TO authenticated, service_role;
