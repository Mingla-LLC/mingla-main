-- MINGLA-INVARIANT: I-PACING-GRANT-SERIALISED | issue #4962 | two send passes asking mkt_pacing_grant_v1 for the same brand at the same moment never grant more than the brand's daily allowance between them: the second waits on the pacing lock and reads the first one's ledger rows (RACE).
\set ON_ERROR_STOP on

-- Issue #4962 — tester adversarial: the pacing grant under real concurrency. Two database sessions
-- (dblink) ask for 400 of a cold-start brand's 500 at once. The first holds its transaction open;
-- the second must wait on the pacing lock and then get only the 100 left. Without the lock the
-- second would read the ledger before the first commits and grant 400 again (800 > 500).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin (PGPASSWORD set, as the
-- #4928 M-15 race does). Settings and ledger rows it commits are restored at the end.
-- Demo brand: Harmattan Club (no brand row is needed: the ledger keys on the id only).

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION '#4962 pacing race FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

-- The race needs committed state the second sessions can see: pacing on, nothing in the ledger
-- for the brand (so its allowance is the 500 floor) and no other send in this hour.
CREATE TEMP TABLE race_prev AS
  SELECT key, value FROM public.email_deliverability_settings WHERE key IN ('pacing_mode', 'reputation_mode');
SELECT pg_temp.ok((SELECT count(*) FROM race_prev) = 2, 'RACE settings rows exist');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.email_pacing_grants WHERE mode = 'on'), 'RACE starts with an empty on-ledger');
UPDATE public.email_deliverability_settings SET value = '"on"'::jsonb WHERE key = 'pacing_mode';
UPDATE public.email_deliverability_settings SET value = '"off"'::jsonb WHERE key = 'reputation_mode';

-- A suite-owned database has no dblink until a suite asks for it (as the #4928 M-15 race does).
CREATE EXTENSION IF NOT EXISTS dblink;
\getenv race_pw PGPASSWORD
SELECT dblink_connect('race_a', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'race_pw'));
SELECT dblink_connect('race_b', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'race_pw'));

CREATE TEMP TABLE race_out (who text PRIMARY KEY, answer jsonb NOT NULL);

-- Session A takes its grant and keeps its transaction (and the pacing lock) open.
SELECT dblink_exec('race_a', 'BEGIN');
INSERT INTO race_out
SELECT 'a', r::jsonb FROM dblink('race_a', $q$
  SELECT public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9300-0000000000b1'::uuid, 'host_blast',
    '[{"provider":"gmail","tier":"hot","n":400}]'::jsonb)::text
$q$) AS t(r text);

-- Session B asks for the same brand while A is still open: it must block on the lock.
SELECT dblink_send_query('race_b', $q$
  SELECT public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9300-0000000000b1'::uuid, 'host_blast',
    '[{"provider":"gmail","tier":"hot","n":400}]'::jsonb)::text
$q$);
SELECT pg_sleep(1.5);
SELECT pg_temp.ok(dblink_is_busy('race_b') = 1, 'RACE the second grant waits while the first is open (pacing lock held)');

SELECT dblink_exec('race_a', 'COMMIT');
INSERT INTO race_out SELECT 'b', r::jsonb FROM dblink_get_result('race_b') AS t(r text);
-- Drain the async connection's terminating empty result.
SELECT count(*) FROM dblink_get_result('race_b') AS t(r text);

SELECT pg_temp.ok((SELECT (answer->'granted'->0->>'n')::int FROM race_out WHERE who = 'a') = 400,
  'RACE the first pass gets all 400 it asked for (inside the 500 floor)');
SELECT pg_temp.ok((SELECT (answer->'granted'->0->>'n')::int FROM race_out WHERE who = 'b') = 100,
  'RACE the second pass gets only the 100 left, not another 400');
SELECT pg_temp.ok((SELECT sum((answer->'granted'->0->>'n')::int) FROM race_out) <= 500,
  'RACE the two passes together never exceed the brand daily allowance');
SELECT pg_temp.ok((SELECT answer->'granted'->0->>'next_at' FROM race_out WHERE who = 'b') IS NOT NULL
    AND (SELECT (answer->'granted'->0->>'next_at')::timestamptz FROM race_out WHERE who = 'b') > now(),
  'RACE the 300 the second pass could not send get a later slot (queued, never refused)');
SELECT pg_temp.ok((SELECT sum(granted) FROM public.email_pacing_grants
                    WHERE brand_id = '49620000-0000-4000-9300-0000000000b1' AND mode = 'on') = 500,
  'RACE the ledger records exactly 500 granted for the brand today');

-- A third, sequential ask the same day gets nothing: the brand allowance is spent.
SELECT pg_temp.ok((public.mkt_pacing_grant_v1(NULL, '49620000-0000-4000-9300-0000000000b1'::uuid, 'host_blast',
    '[{"provider":"gmail","tier":"hot","n":1}]'::jsonb)->'granted'->0->>'n')::int = 0,
  'RACE once the allowance is spent a later pass is granted nothing');

SELECT dblink_disconnect('race_a');
SELECT dblink_disconnect('race_b');

-- Restore what the race committed.
DELETE FROM public.email_pacing_grants WHERE brand_id = '49620000-0000-4000-9300-0000000000b1';
UPDATE public.email_deliverability_settings s SET value = p.value FROM race_prev p WHERE s.key = p.key;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.email_pacing_grants WHERE brand_id = '49620000-0000-4000-9300-0000000000b1')
    AND (SELECT value FROM public.email_deliverability_settings WHERE key = 'pacing_mode')
        = (SELECT value FROM race_prev WHERE key = 'pacing_mode'),
  'RACE cleanup restored the settings and removed the race ledger rows');
