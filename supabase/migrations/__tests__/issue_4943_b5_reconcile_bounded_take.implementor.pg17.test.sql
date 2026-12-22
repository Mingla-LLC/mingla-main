-- #4943 step B slice B5 follow-up (20290315194943): the minute search reconcile
-- takes the queue with a bounded DELETE (WHERE queued_at <= clock_timestamp())
-- and still takes exactly what the old unbounded DELETE took.
--
--   BT-1  the live function carries the bound; owner postgres, SECURITY DEFINER,
--         search_path public, pg_temp, EXECUTE for service_role only.
--   BT-2  a queued row committed by a writer whose transaction began AFTER the
--         run's transaction began (its queued_at is later than the run's now())
--         is taken by that run. A now()-bounded take would leave it.
--   BT-3  a row inserted concurrently by a writer that is still open when the
--         run's DELETE takes its snapshot (its queued_at is EARLIER than the
--         run's now()) is not taken; it is there once it commits, for the next run.
--   BT-4  under LOAD 'safeupdate' (what PostgREST sessions run with) the run
--         completes; the old unbounded body fails there with
--         "DELETE requires a WHERE clause".
--
-- The #4573 SC-4 catalog gate (issue_4573_form_request_safeupdate suite) covers
-- the live body, and its planted shapes include this take both bounded (clean)
-- and unbounded (flagged).
--
-- FAILS-ON-REVERT: without 20290315194943 BT-1 fails (no bound) and the #4573
-- SC-4 suite names issue_3197_reconcile_public_search_dirty. With a now() bound
-- instead of clock_timestamp(), BT-2 fails.
--
-- Sessions: r (the run) and w (writers), over dblink on TCP loopback. Rows are
-- removed by id at the end; r rolls back, so the run leaves nothing behind.

\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943BT FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- BT-1 ---------------------------------------------------------------------
DO $bt1$
DECLARE r record;
BEGIN
  SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.prosrc,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_x
    INTO r FROM pg_proc p
   WHERE p.oid = 'public.issue_3197_reconcile_public_search_dirty()'::regprocedure;
  PERFORM pg_temp.ok(strpos(r.prosrc,
      'DELETE FROM public.public_search_dirty WHERE queued_at <= clock_timestamp() RETURNING') > 0
    AND strpos(r.prosrc, 'DELETE FROM public.public_search_dirty RETURNING') = 0,
    'BT-1a the queue take is bounded by clock_timestamp()');
  PERFORM pg_temp.ok(r.owner = 'postgres' AND r.prosecdef
    AND r.proconfig = ARRAY['search_path=public, pg_temp']
    AND NOT r.anon_x AND NOT r.auth_x AND r.svc_x,
    'BT-1b owner, SECURITY DEFINER, search_path and grants unchanged');
END
$bt1$;

-- BT-2 / BT-3 ----------------------------------------------------------------
DO $bt2$
DECLARE
  -- TCP loopback: the image trusts 127.0.0.1, while its unix socket asks
  -- supabase_admin for a password.
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_lock bigint := hashtext('issue_3197_public_search_reconcile');
  v_run_start timestamptz;
  v_late bigint;
  v_late_at timestamptz;
  v_open bigint;
  v_open_at timestamptz;
  v_res jsonb;
  v_n int;
BEGIN
  PERFORM dblink_connect('t4943bt_r', v_conn);
  PERFORM dblink_connect('t4943bt_w', v_conn);
  PERFORM dblink_connect('t4943bt_o', v_conn);

  -- o: a writer that opens BEFORE the run and inserts, but does not commit yet.
  PERFORM dblink_exec('t4943bt_o', 'BEGIN');
  SELECT t.id, t.at INTO v_open, v_open_at FROM dblink('t4943bt_o',
    'INSERT INTO public.public_search_dirty(kind, entity_id) VALUES (''event'', ''4943b700-0000-4000-8000-000000000002'') RETURNING id, queued_at')
    AS t(id bigint, at timestamptz);
  PERFORM pg_sleep(0.05);

  -- r: the run's transaction begins and holds the reconcile lock (so a
  -- background cron run cannot take these rows); the run re-enters the lock.
  PERFORM dblink_exec('t4943bt_r', 'BEGIN');
  SELECT t.at INTO v_run_start FROM dblink('t4943bt_r',
    format('SELECT now() FROM (SELECT pg_advisory_xact_lock(%s)) l', v_lock)) AS t(at timestamptz);
  PERFORM pg_sleep(0.05);

  -- w: a writer that begins after the run's transaction began, and commits.
  SELECT t.id, t.at INTO v_late, v_late_at FROM dblink('t4943bt_w',
    'INSERT INTO public.public_search_dirty(kind, entity_id) VALUES (''event'', ''4943b700-0000-4000-8000-000000000001'') RETURNING id, queued_at')
    AS t(id bigint, at timestamptz);
  PERFORM pg_temp.ok(v_late_at > v_run_start AND v_open_at < v_run_start,
    'BT-2/3 setup: the late writer''s queued_at is after the run''s now(), the open writer''s is before it');

  -- The run (shadow mode by default; the queue rows name entities that do not exist).
  SELECT t.res INTO v_res FROM dblink('t4943bt_r',
    'SELECT public.issue_3197_reconcile_public_search_dirty()') AS t(res jsonb);
  PERFORM pg_temp.ok(v_res ? 'queued' AND (v_res->>'queued')::int >= 1,
    'BT-2a the run took the queue (' || v_res::text || ')');
  SELECT t.n INTO v_n FROM dblink('t4943bt_r',
    format('SELECT count(*)::int FROM public.public_search_dirty WHERE id = %s', v_late)) AS t(n int);
  PERFORM pg_temp.ok(v_n = 0,
    'BT-2b a row committed by a writer that began after the run''s transaction is taken by that run');

  -- The open writer commits after the run's DELETE took its snapshot.
  PERFORM dblink_exec('t4943bt_o', 'COMMIT');
  SELECT t.n INTO v_n FROM dblink('t4943bt_r',
    format('SELECT count(*)::int FROM public.public_search_dirty WHERE id = %s', v_open)) AS t(n int);
  PERFORM pg_temp.ok(v_n = 1,
    'BT-3 a row inserted concurrently, committed after the run''s snapshot, stays for the next run');

  PERFORM dblink_exec('t4943bt_r', 'ROLLBACK');
  PERFORM dblink_exec('t4943bt_w',
    format('DELETE FROM public.public_search_dirty WHERE id IN (%s, %s)', v_late, v_open));
  PERFORM dblink_disconnect('t4943bt_r');
  PERFORM dblink_disconnect('t4943bt_w');
  PERFORM dblink_disconnect('t4943bt_o');
END
$bt2$;

-- BT-4 ----------------------------------------------------------------------
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('issue_3197_public_search_reconcile'));
INSERT INTO public.public_search_dirty(kind, entity_id)
VALUES ('event', '4943b700-0000-4000-8000-000000000003');
LOAD 'safeupdate';
SELECT pg_temp.ok((public.issue_3197_reconcile_public_search_dirty()->>'queued')::int >= 1,
  'BT-4a under safeupdate the bounded run completes and takes the queue');
-- The old body, unbounded, inside a savepoint: safeupdate refuses it.
SAVEPOINT old_body;
DO $bt4$
DECLARE v_def text := pg_get_functiondef('public.issue_3197_reconcile_public_search_dirty()'::regprocedure);
BEGIN
  v_def := replace(v_def, 'DELETE FROM public.public_search_dirty WHERE queued_at <= clock_timestamp() RETURNING',
                          'DELETE FROM public.public_search_dirty RETURNING');
  EXECUTE v_def;
END
$bt4$;
DO $bt4b$
DECLARE v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM public.issue_3197_reconcile_public_search_dirty();
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  PERFORM pg_temp.ok(v_state = '21000' AND v_msg ILIKE '%DELETE requires a WHERE clause%',
    'BT-4b the old unbounded take fails under safeupdate (' || COALESCE(v_state, 'no error') || ' ' || COALESCE(v_msg, '') || ')');
END
$bt4b$;
ROLLBACK TO SAVEPOINT old_body;
SELECT pg_temp.ok(strpos(prosrc, 'WHERE queued_at <= clock_timestamp()') > 0,
  'BT-4c the bounded body is back after the savepoint')
  FROM pg_proc WHERE oid = 'public.issue_3197_reconcile_public_search_dirty()'::regprocedure;
ROLLBACK;

SELECT 'ISSUE-4943 B5 bounded take suite PASS' AS result;
