-- Issue #4943 — Gmail push: one sync per mailbox at a time, a burst of notifications coalesced, failures kept
-- and retried by us instead of by Pub/Sub.
--
-- Before (measured 17-19 Dec 2026): every Pub/Sub push ran a full sync on its own: an ops_settings read,
-- gmail_sync_mailboxes(), a Gmail history.list, a gmail_ingest_message per message and gmail_sync_state_set.
-- Any Gmail error (429 rate limit; 404 once a mailbox's history id had expired) answered 500, so Pub/Sub
-- redelivered the same notification again and again. Nothing advanced the history id on failure, so the loop
-- never ended: about 2,200 failed runs an hour, around the clock, about 3 database calls each plus repeated
-- ingests of the same messages, and many runs at once for the same mailbox (which is what Gmail's 429 was about).
--
-- After:
--   gmail_push_claim(mailbox)   one call per notification. Under the mailbox row lock it either takes the
--                               mailbox's sync lease (state 'run', a lease token and the history id to start
--                               from) or, when a sync is already running or the mailbox is backing off after a
--                               failure, sets push_pending and returns 'queued' / 'backoff'. The notification is
--                               then recorded in our own table, so the function acknowledges it (2xx) and
--                               Pub/Sub never delivers it again.
--   gmail_push_finish(...)      one call per pass. Under the same row lock: moves the history id forward (never
--                               back), records success or the failure (push_error, push_failures, push_retry_at
--                               with backoff 1, 2, 4 ... 60 minutes), and when push_pending was set during the
--                               pass, clears it and keeps the lease ('again': the caller runs exactly one more
--                               pass). Otherwise it releases the lease. A notification that arrives during a
--                               pass therefore always gets one more pass, and two passes never run at once.
--   Gmail 404 (history id expired): a catch-up reads every message since the last successful push sync
--   (messages.list after:<epoch>, paged over as many passes as it takes, ingest is idempotent); the history id
--   moves to Gmail's current one only when the last page is read. The gap is kept on the row (push_gap_*) and
--   shown by gmail_sync_admin. With no last success it starts at the connect time, at most 30 days back (logged).
--   A pass that dies (timeout, crash) leaves its lease to expire after 5 minutes with push_pending still set;
--   the */5 scheduled run claims every pending mailbox, so nothing waits on another notification.
--   gmail_sync_admin shows a push failure in last_error (the Automations › Health line) so it is never hidden
--   by the recent pass clearing last_error.
--
-- Safe to re-run: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.
-- Rollback: DROP FUNCTION gmail_push_claim(text), gmail_push_finish(text,uuid,text,text,boolean,jsonb); restore
--   gmail_sync_admin from 20290114144847; DROP the push_* columns.

BEGIN;

ALTER TABLE public.gmail_sync_state
  ADD COLUMN IF NOT EXISTS push_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS push_lease_token uuid,
  ADD COLUMN IF NOT EXISTS push_lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS push_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS push_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS push_error text,
  ADD COLUMN IF NOT EXISTS push_ok_at timestamptz,
  -- A catch-up in progress after Gmail expired the history id: every message after since, the next page, and the
  -- history id the mailbox moves to only when the last page is read.
  ADD COLUMN IF NOT EXISTS push_catchup_since timestamptz,
  ADD COLUMN IF NOT EXISTS push_catchup_cursor text,
  ADD COLUMN IF NOT EXISTS push_catchup_history text,
  -- The last gap: where it started, how long it was, when the catch-up closed it (NULL while it runs).
  ADD COLUMN IF NOT EXISTS push_gap_since timestamptz,
  ADD COLUMN IF NOT EXISTS push_gap_seconds bigint,
  ADD COLUMN IF NOT EXISTS push_gap_closed_at timestamptz;

DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gmail_sync_state_push_error_len') THEN
    ALTER TABLE public.gmail_sync_state ADD CONSTRAINT gmail_sync_state_push_error_len
      CHECK (push_error IS NULL OR char_length(push_error) <= 300);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gmail_sync_state_push_lease_pair') THEN
    ALTER TABLE public.gmail_sync_state ADD CONSTRAINT gmail_sync_state_push_lease_pair
      CHECK ((push_lease_token IS NULL) = (push_lease_until IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gmail_sync_state_push_catchup_pair') THEN
    ALTER TABLE public.gmail_sync_state ADD CONSTRAINT gmail_sync_state_push_catchup_pair
      CHECK ((push_catchup_since IS NULL) = (push_catchup_history IS NULL)
             AND (push_catchup_history IS NULL OR push_catchup_history ~ '^[0-9]{1,30}$'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gmail_sync_state_push_failures_nonneg') THEN
    ALTER TABLE public.gmail_sync_state ADD CONSTRAINT gmail_sync_state_push_failures_nonneg
      CHECK (push_failures >= 0);
  END IF;
END
$c$;

-- One notification (or one scheduled sweep of a pending mailbox): take the lease or record that work is owed.
CREATE OR REPLACE FUNCTION public.gmail_push_claim(p_mailbox text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_box text := lower(btrim(COALESCE(p_mailbox, '')));
  s public.gmail_sync_state;
  v_token uuid;
BEGIN
  SELECT * INTO s FROM public.gmail_sync_state g WHERE g.mailbox = v_box AND g.enabled FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'off');
  END IF;
  IF s.push_lease_token IS NOT NULL AND s.push_lease_until > now() THEN
    UPDATE public.gmail_sync_state g SET push_pending = true WHERE g.mailbox = v_box;
    RETURN jsonb_build_object('state', 'queued');
  END IF;
  IF s.push_retry_at IS NOT NULL AND s.push_retry_at > now() THEN
    UPDATE public.gmail_sync_state g SET push_pending = true WHERE g.mailbox = v_box;
    RETURN jsonb_build_object('state', 'backoff', 'retry_at', s.push_retry_at);
  END IF;
  v_token := gen_random_uuid();
  UPDATE public.gmail_sync_state g
     SET push_lease_token = v_token, push_lease_until = now() + interval '5 minutes', push_pending = false
   WHERE g.mailbox = v_box;
  RETURN jsonb_build_object('state', 'run', 'token', v_token, 'history_id', s.history_id,
    'push_ok_at', s.push_ok_at, 'backfill_done_at', s.backfill_done_at, 'backfill_from', s.backfill_from,
    'catchup_since', s.push_catchup_since, 'catchup_cursor', s.push_catchup_cursor,
    'catchup_history', s.push_catchup_history, 'gap_seconds', s.push_gap_seconds);
END;
$$;

-- The end of one pass. p_history_id: the history id the pass covered (digits, or NULL when it learned nothing);
-- p_error: NULL on success; p_more: the pass stopped at its time budget with history left to read.
-- p_catchup: NULL leaves the catch-up as it is; {since, cursor, history, gap_s, done:false} stores progress (the
-- history id does not move while a catch-up runs); {..., done:true} ends it and records the closed gap.
DROP FUNCTION IF EXISTS public.gmail_push_finish(text, uuid, text, text, boolean);
CREATE OR REPLACE FUNCTION public.gmail_push_finish(p_mailbox text, p_token uuid, p_history_id text, p_error text,
                                                    p_more boolean DEFAULT false, p_catchup jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_box text := lower(btrim(COALESCE(p_mailbox, '')));
  s public.gmail_sync_state;
  v_hist text;
  v_fail integer;
  v_c_since timestamptz;
  v_c_hist text;
  v_c_done boolean;
BEGIN
  IF p_token IS NULL THEN RAISE EXCEPTION 'invalid_token' USING ERRCODE = '22023'; END IF;
  IF p_history_id IS NOT NULL AND p_history_id !~ '^[0-9]{1,30}$' THEN
    RAISE EXCEPTION 'invalid_history_id' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.gmail_sync_state g WHERE g.mailbox = v_box AND g.push_lease_token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    -- The lease was lost (expired and taken by another pass). This pass writes nothing.
    RETURN jsonb_build_object('state', 'lost');
  END IF;
  IF p_catchup IS NOT NULL THEN
    IF jsonb_typeof(p_catchup) <> 'object' OR NOT (p_catchup ? 'since' AND p_catchup ? 'history' AND p_catchup ? 'done')
       OR COALESCE(p_catchup->>'history', '') !~ '^[0-9]{1,30}$' THEN
      RAISE EXCEPTION 'invalid_catchup' USING ERRCODE = '22023';
    END IF;
    v_c_since := (p_catchup->>'since')::timestamptz;
    v_c_hist := p_catchup->>'history';
    v_c_done := (p_catchup->>'done')::boolean;
    IF v_c_done THEN
      -- The catch-up read every page: the mailbox moves to the id Gmail gave when it started, and the gap is closed.
      UPDATE public.gmail_sync_state g SET push_catchup_since = NULL, push_catchup_cursor = NULL, push_catchup_history = NULL,
        push_gap_since = v_c_since, push_gap_seconds = COALESCE((p_catchup->>'gap_s')::bigint, 0), push_gap_closed_at = now()
       WHERE g.mailbox = v_box RETURNING * INTO s;
      p_history_id := CASE WHEN p_history_id IS NULL OR p_history_id::numeric < v_c_hist::numeric THEN v_c_hist ELSE p_history_id END;
    ELSE
      UPDATE public.gmail_sync_state g SET push_catchup_since = v_c_since, push_catchup_cursor = NULLIF(p_catchup->>'cursor', ''),
        push_catchup_history = v_c_hist, push_gap_since = v_c_since,
        push_gap_seconds = COALESCE((p_catchup->>'gap_s')::bigint, 0), push_gap_closed_at = NULL
       WHERE g.mailbox = v_box RETURNING * INTO s;
    END IF;
  END IF;
  -- While a catch-up runs the history id stays where it is: it moves only when the catch-up is done.
  IF s.push_catchup_history IS NOT NULL THEN p_history_id := NULL; END IF;
  -- The history id only moves forward.
  v_hist := CASE
    WHEN p_history_id IS NULL THEN s.history_id
    WHEN s.history_id IS NULL OR s.history_id !~ '^[0-9]{1,30}$' THEN p_history_id
    WHEN p_history_id::numeric > s.history_id::numeric THEN p_history_id
    ELSE s.history_id END;

  IF p_error IS NOT NULL THEN
    v_fail := s.push_failures + 1;
    UPDATE public.gmail_sync_state g SET
      history_id = v_hist,
      push_pending = true,
      push_failures = v_fail,
      push_error = left(p_error, 300),
      push_retry_at = now() + LEAST(interval '1 minute' * power(2, LEAST(v_fail - 1, 10)), interval '60 minutes'),
      push_lease_token = NULL, push_lease_until = NULL,
      updated_at = now()
     WHERE g.mailbox = v_box RETURNING * INTO s;
    RETURN jsonb_build_object('state', 'failed', 'failures', s.push_failures, 'retry_at', s.push_retry_at);
  END IF;

  IF s.push_pending AND NOT COALESCE(p_more, false) THEN
    -- A notification came in during this pass: one more pass, same lease.
    UPDATE public.gmail_sync_state g SET
      history_id = v_hist, push_pending = false, push_failures = 0, push_error = NULL, push_retry_at = NULL,
      push_ok_at = now(), last_ok_at = now(), push_lease_until = now() + interval '5 minutes', updated_at = now()
     WHERE g.mailbox = v_box;
    RETURN jsonb_build_object('state', 'again', 'history_id', v_hist);
  END IF;

  UPDATE public.gmail_sync_state g SET
    history_id = v_hist,
    push_pending = (g.push_pending OR COALESCE(p_more, false)),
    push_failures = 0, push_error = NULL, push_retry_at = NULL,
    push_ok_at = now(), last_ok_at = now(),
    push_lease_token = NULL, push_lease_until = NULL, updated_at = now()
   WHERE g.mailbox = v_box RETURNING * INTO s;
  RETURN jsonb_build_object('state', 'done', 'pending', s.push_pending);
END;
$$;

-- Automations › Health: a push failure is shown in last_error, so the recent pass cannot hide it.
CREATE OR REPLACE FUNCTION public.gmail_sync_admin(p_mailbox text DEFAULT NULL, p_enabled boolean DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_box text := lower(btrim(COALESCE(p_mailbox, '')));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_mailbox IS NOT NULL THEN
    IF NOT public.is_admin_user() THEN
      RAISE EXCEPTION 'forbidden: Only admins switch mailbox sync on or off.' USING ERRCODE = '42501';
    END IF;
    IF v_box !~ '^[^@[:space:]]+@[^@[:space:]]+$' OR NOT public.gmail_4847_is_internal(v_box) THEN
      RAISE EXCEPTION 'invalid_mailbox: Use a Mingla mailbox address.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.gmail_sync_state (mailbox, enabled, backfill_from, updated_by)
    VALUES (v_box, COALESCE(p_enabled, false), (now() - interval '12 months')::date, v.actor_email)
    ON CONFLICT (mailbox) DO UPDATE SET enabled = COALESCE(p_enabled, public.gmail_sync_state.enabled),
      updated_by = v.actor_email, updated_at = now();
  END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('mailbox', g.mailbox, 'enabled', g.enabled,
            'backfill_done', g.backfill_done_at IS NOT NULL, 'backfill_seen', g.backfill_seen, 'last_ok_at', g.last_ok_at,
            'last_error', CASE WHEN g.push_error IS NOT NULL
                               THEN left('push: ' || g.push_error || ' (' || g.push_failures || ' in a row, next try '
                                         || COALESCE(to_char(g.push_retry_at AT TIME ZONE 'UTC', 'HH24:MI') || ' UTC', 'not set') || ')'
                                         || COALESCE('; ' || g.last_error, ''), 300)
                               ELSE g.last_error END,
            'push_ok_at', g.push_ok_at, 'push_failures', g.push_failures,
            'push_gap_since', g.push_gap_since, 'push_gap_seconds', g.push_gap_seconds,
            'push_gap_closed_at', g.push_gap_closed_at, 'push_catchup_running', g.push_catchup_history IS NOT NULL,
            'watch_expires_at', g.watch_expires_at)) ORDER BY g.mailbox)
    FROM public.gmail_sync_state g), '[]'::jsonb);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.gmail_push_claim(text)', 'public.gmail_push_finish(text,uuid,text,text,boolean,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  EXECUTE 'REVOKE ALL ON FUNCTION public.gmail_sync_admin(text,boolean) FROM PUBLIC, anon';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.gmail_sync_admin(text,boolean) TO authenticated, service_role';
END
$g$;

COMMIT;
