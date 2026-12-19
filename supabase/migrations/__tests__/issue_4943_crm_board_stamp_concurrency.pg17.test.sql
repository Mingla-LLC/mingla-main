-- Issue #4943 (A2, item 4): two real sessions write board inputs at once; neither waits on the board's change
-- stamp, and a writer that started first but commits last still moves the stamp.
-- Apply 20290305314943_issue_4943_crm_board_paged.sql first. Fixtures carry created_by 'a24943-conc@usemingla.com'
-- and are removed at the end.
--
-- MINGLA-INVARIANT: I-CRM-BOARD-STAMP-NO-WRITER-WAIT | issue #4943 | Concurrent writers to the board's inputs never wait on each other for the change stamp, and every committed writer moves it.
--
-- FAILS-ON-REVERT: a single counter row updated by every writer (the first design) makes session B wait on A's row
-- lock; B's 2 s lock_timeout then fails T-4943-C1.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

INSERT INTO public.crm_records (id, pipeline, name, stage, created_by, updated_by) VALUES
  ('49430000-0000-4000-c0c0-000000000001', 'hosts', 'Concurrency Card One A24', 'contacted', 'a24943-conc@usemingla.com', 'a24943-conc@usemingla.com'),
  ('49430000-0000-4000-c0c0-000000000002', 'hosts', 'Concurrency Card Two A24', 'contacted', 'a24943-conc@usemingla.com', 'a24943-conc@usemingla.com');

DO $concurrency$
DECLARE
  -- TCP loopback: the image trusts 127.0.0.1, while its unix socket asks supabase_admin for a password.
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user,
                        current_setting('port'));
  s0 text; s1 text; s2 text; v_b text;
BEGIN
  s0 := public.crm_4943_board_stamp_value();
  PERFORM dblink_connect('issue4943_a', v_conn);
  PERFORM dblink_connect('issue4943_b', v_conn);

  -- A starts first and stays open after writing a card and a note.
  PERFORM dblink_exec('issue4943_a', 'BEGIN');
  PERFORM dblink_exec('issue4943_a', $q$UPDATE public.crm_records SET next_action = 'A was here' WHERE id = '49430000-0000-4000-c0c0-000000000001'$q$);
  PERFORM dblink_exec('issue4943_a', $q$INSERT INTO public.crm_activity (record_id, kind, actor_email, body) VALUES ('49430000-0000-4000-c0c0-000000000001', 'note', 'a24943-conc@usemingla.com', 'A note')$q$);

  -- B writes another card and note and commits while A is still open; it must not wait.
  BEGIN
    PERFORM dblink_exec('issue4943_b', 'BEGIN');
    PERFORM dblink_exec('issue4943_b', $q$SET LOCAL lock_timeout = '2s'$q$);
    PERFORM dblink_exec('issue4943_b', $q$UPDATE public.crm_records SET next_action = 'B was here' WHERE id = '49430000-0000-4000-c0c0-000000000002'$q$);
    PERFORM dblink_exec('issue4943_b', $q$INSERT INTO public.crm_activity (record_id, kind, actor_email, body) VALUES ('49430000-0000-4000-c0c0-000000000002', 'note', 'a24943-conc@usemingla.com', 'B note')$q$);
    PERFORM dblink_exec('issue4943_b', 'COMMIT');
    v_b := 'committed';
  EXCEPTION WHEN others THEN
    v_b := 'ERR:' || sqlerrm;
  END;
  IF v_b <> 'committed' THEN
    PERFORM dblink_exec('issue4943_a', 'ROLLBACK');
    PERFORM dblink_disconnect('issue4943_a'); PERFORM dblink_disconnect('issue4943_b');
    RAISE EXCEPTION 'T-4943-C1 FAIL: the second writer waited on the first (%)', v_b;
  END IF;
  RAISE NOTICE 'T-4943-C1 PASS: the second writer committed while the first was still open';

  s1 := public.crm_4943_board_stamp_value();
  IF s1 = s0 THEN
    PERFORM dblink_exec('issue4943_a', 'ROLLBACK');
    PERFORM dblink_disconnect('issue4943_a'); PERFORM dblink_disconnect('issue4943_b');
    RAISE EXCEPTION 'T-4943-C2 FAIL: B committed but the stamp did not move (%)', s1;
  END IF;
  RAISE NOTICE 'T-4943-C2 PASS: B''s commit moved the stamp (% -> %)', s0, s1;

  -- A, which started first, commits last: the stamp must move again.
  PERFORM dblink_exec('issue4943_a', 'COMMIT');
  s2 := public.crm_4943_board_stamp_value();
  PERFORM dblink_disconnect('issue4943_a');
  PERFORM dblink_disconnect('issue4943_b');
  IF s2 = s1 THEN
    RAISE EXCEPTION 'T-4943-C3 FAIL: the late-committing writer did not move the stamp (%)', s2;
  END IF;
  IF split_part(s2, ':', 1)::bigint - split_part(s0, ':', 1)::bigint <> 2 THEN
    RAISE EXCEPTION 'T-4943-C4 FAIL: two writing transactions moved the revision by % (want 2)',
      split_part(s2, ':', 1)::bigint - split_part(s0, ':', 1)::bigint;
  END IF;
  RAISE NOTICE 'T-4943-C3/C4 PASS: the late writer moved the stamp; two transactions added exactly 2';
END;
$concurrency$;

DELETE FROM public.crm_activity WHERE record_id IN ('49430000-0000-4000-c0c0-000000000001', '49430000-0000-4000-c0c0-000000000002');
DELETE FROM public.crm_record_pipelines WHERE record_id IN ('49430000-0000-4000-c0c0-000000000001', '49430000-0000-4000-c0c0-000000000002');
DELETE FROM public.crm_records WHERE id IN ('49430000-0000-4000-c0c0-000000000001', '49430000-0000-4000-c0c0-000000000002');
\echo 'issue #4943 board stamp concurrency passed (T-4943-C1..C4)'
