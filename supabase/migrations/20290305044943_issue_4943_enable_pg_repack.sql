-- #4943: enable pg_repack so trimmed tables can be rewritten online.
--
-- DELETE, UPDATE and DROP COLUMN leave dead space that Postgres reuses but does
-- not give back. pg_repack rewrites a table with only brief locks (VACUUM FULL
-- would block reads for minutes). Supabase supports it from 1.5.2 with the
-- client's -k (--no-superuser-check) flag. The repack itself is an operator step.
DO $issue_4943_repack$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_repack') THEN
    CREATE EXTENSION IF NOT EXISTS pg_repack WITH SCHEMA extensions;
  ELSE
    RAISE NOTICE 'issue_4943: pg_repack is not available on this server; not enabled';
  END IF;
END;
$issue_4943_repack$;
