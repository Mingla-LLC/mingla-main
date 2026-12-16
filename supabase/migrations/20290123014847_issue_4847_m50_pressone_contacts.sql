-- #4847 M50: PressOne's saved contact names reach Needs linking.
--
-- Kunle and Abimbola save names for the people they call in PressOne. A call to a number that is on
-- no card showed only the number. Now:
--   1. crm_pressone_contacts holds PressOne's saved contacts (number, name, PressOne contact id),
--      replaced in full by each sync. Service role only.
--   2. crm_pressone_contacts_sync(p_contacts) is the one writer (pressone-backfill, action contacts).
--   3. crm_4847_call_row adds saved_name: PressOne's name for the call's number, when there is one.
--   4. Cron issue_4847_pressone_contacts runs the sync hourly. The function stops at once without the
--      PressOne key or account id.
-- Nothing creates a card by itself: a person makes one from Needs linking (personal contacts stay out).
--
-- Before: select to_regclass('public.crm_pressone_contacts');   -- null
-- After:  the same returns the table; select jobname from cron.job where jobname = 'issue_4847_pressone_contacts';  -- 1 row
-- Rollback: select cron.unschedule('issue_4847_pressone_contacts'); restore crm_4847_call_row from
--   20290114134847_issue_4847_m7_calls.sql; DROP FUNCTION public.crm_pressone_contacts_sync(jsonb);
--   DROP TABLE public.crm_pressone_contacts.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.crm_pressone_contacts (
  e164 text PRIMARY KEY CHECK (e164 ~ '^\+[0-9]{6,16}$'),
  name text CHECK (name IS NULL OR char_length(name) <= 160),
  contact_id text CHECK (contact_id IS NULL OR char_length(contact_id) <= 80),
  synced_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.crm_pressone_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_pressone_contacts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_pressone_contacts TO service_role;

-- The whole PressOne list, every run: rows not in it are removed (a contact deleted in PressOne).
-- Blank names are kept as null; a number listed twice keeps its first non-blank name.
CREATE FUNCTION public.crm_pressone_contacts_sync(p_contacts jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_in integer; v_named integer; v_removed integer; v_keep text[];
BEGIN
  IF jsonb_typeof(p_contacts) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_contacts: Send a list.' USING ERRCODE = '22023';
  END IF;
  -- An empty answer is never taken as "PressOne has no contacts": nothing changes.
  IF jsonb_array_length(p_contacts) = 0 THEN
    RETURN jsonb_build_object('contacts', 0, 'named', 0, 'removed', 0, 'skipped', 'empty');
  END IF;
  WITH x AS (
    SELECT DISTINCT ON (e164) e164, name, contact_id
      FROM (SELECT btrim(c->>'e164') AS e164, NULLIF(left(btrim(c->>'name'), 160), '') AS name,
                   NULLIF(left(btrim(c->>'contact_id'), 80), '') AS contact_id
              FROM jsonb_array_elements(p_contacts) c) y
     WHERE e164 ~ '^\+[0-9]{6,16}$'
     ORDER BY e164, (name IS NULL), name),
  up AS (
    INSERT INTO public.crm_pressone_contacts (e164, name, contact_id, synced_at)
    SELECT e164, name, contact_id, now() FROM x
    ON CONFLICT (e164) DO UPDATE SET name = EXCLUDED.name, contact_id = EXCLUDED.contact_id, synced_at = now()
    RETURNING e164, name)
  SELECT count(*), count(name), array_agg(e164) INTO v_in, v_named, v_keep FROM up;
  DELETE FROM public.crm_pressone_contacts p WHERE NOT (p.e164 = ANY (COALESCE(v_keep, '{}'::text[])));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN jsonb_build_object('contacts', v_in, 'named', v_named, 'removed', v_removed);
END $$;
REVOKE ALL ON FUNCTION public.crm_pressone_contacts_sync(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_pressone_contacts_sync(jsonb) TO service_role;

-- Copied from 20290114134847_issue_4847_m7_calls.sql; + saved_name.
CREATE OR REPLACE FUNCTION public.crm_4847_call_row(c public.crm_calls) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'provider', c.provider, 'record_id', c.record_id, 'pipeline', c.pipeline, 'direction', c.direction,
    'number', c.counterpart_e164, 'who', public.ops_name(c.team_email), 'team_email', c.team_email,
    'started_at', c.started_at, 'answered', c.answered, 'duration_seconds', c.duration_seconds,
    'recording', c.recording_status, 'ai', c.ai_status,
    'summary', c.summary->>'summary', 'outcome', c.summary->>'outcome', 'cut_off', (c.summary->>'cut_off')::boolean,
    'promises', c.summary->'promises', 'unsure', c.summary->'unsure',
    'applied', c.applied IS NOT NULL AND c.undone_at IS NULL, 'applied_outcome', c.applied->>'outcome',
    'undone', c.undone_at IS NOT NULL, 'needs_human_check', c.needs_human_check,
    'has_transcript', EXISTS (SELECT 1 FROM public.crm_call_transcripts t WHERE t.call_id = c.id),
    'saved_name', (SELECT p.name FROM public.crm_pressone_contacts p WHERE p.e164 = c.counterpart_e164),
    'via', c.via))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_call_row(public.crm_calls) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_call_row(public.crm_calls) TO service_role;

COMMIT;

-- The hourly sync (pressone-backfill, action contacts), as the outreach runner's cron is built.
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  IF to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN
    RAISE NOTICE '#4847 M50: pg_net unavailable; PressOne contacts sync not scheduled'; RETURN;
  END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url')
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key') THEN
    RAISE NOTICE '#4847 M50: runtime vault rows unavailable; PressOne contacts sync not scheduled'; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_pressone_contacts') THEN
    PERFORM cron.unschedule('issue_4847_pressone_contacts');
  END IF;
  PERFORM cron.schedule('issue_4847_pressone_contacts', '17 * * * *', $job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/pressone-backfill',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{"action":"contacts"}'::jsonb,
    timeout_milliseconds := 55000)$job$);
END
$cron$;
