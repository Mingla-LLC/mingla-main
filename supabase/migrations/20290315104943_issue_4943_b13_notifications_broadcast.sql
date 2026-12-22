-- Issue #4943 step B, slice B13, group 1 (notifications): a private Realtime broadcast on
-- 'user:<recipient uid>' for every in-app notification change, side by side with postgres_changes.
--
-- Before: the Explorer app (useNotifications, the bell list and unread count) and the Host app
-- (useBusinessNotifications, the inbox and bell badge) watch public.notifications through
-- postgres_changes, which makes Realtime decode the whole WAL for every subscriber.
-- Now: a notification insert, a visible update and a delete also send one PRIVATE broadcast to
-- the recipient's own topic 'user:<user_id>'. Each app listens on that topic, fetches the row
-- itself and records which path delivered first. postgres_changes and the supabase_realtime
-- publication entry for notifications stay untouched: both paths run together until the
-- side-by-side verdict (#4943 B13) and D-4.
--
-- What is added or changed (all idempotent):
--   * public.notifications_user_broadcast_send(user, id, op, app, created_at) writes one
--     broadcast row into realtime.messages exactly as production's realtime.send does (read
--     2026-12-22, md5 of its definition f8a348d03258ab91cfe163840e9f3d2f): a generated uuid as the
--     row id AND as payload 'id', SET LOCAL realtime.topic, extension 'broadcast', the event, the
--     topic, private. It inserts directly (production's realtime.send swallows its own errors) so
--     a failure is seen here: the first failure (a lock held on realtime.messages for more than
--     lock_timeout 50 ms, Realtime absent, anything) sets the transaction-local GUC
--     mingla.notifications_broadcast = 'off' and warns; every later row in that transaction skips
--     the broadcast at no cost. A bulk write behind a held lock pays 50 ms once and commits.
--     Skipped rows are recovered by the apps' catch-up, which on every join and rejoin re-reads the
--     visible page and reconciles it by id (adds, updates and deletes).
--     The suite pins this shape against a byte copy of production's realtime.send, and fails on a
--     stack whose realtime.send differs from the pinned md5.
--   * public.notifications_user_broadcast() trigger function. Nothing is sent while
--     mingla.notifications_broadcast = 'off' (set by a failure above, or by the weekly cleanup
--     job, below), nor when feature flag realtime_broadcast_notifications is explicitly false (read
--     once per transaction, cached in GUC mingla.notifications_broadcast_flag). Events:
--       notification_created  (AFTER INSERT)
--       notification_updated  (AFTER UPDATE when a field the apps show changed: is_read, read_at,
--                              deleted_at, in_app_suppressed_at, title, body, data, type,
--                              expires_at, deep_link, brand_id, related_id, related_type; push
--                              bookkeeping such as push_sent sends nothing)
--       a user_id change sends notification_deleted to the old owner and notification_created
--                              to the new one
--       notification_deleted  (AFTER DELETE)
--     Payload: {notification_id, op, app, created_at} plus the Realtime-style message 'id'. op is
--     created|updated|deleted; app is host (stripe.% and business.% types, the Host inbox) or
--     explorer (every other type except admin.%, the Explorer list). admin.% rows send nothing.
--     No title, body, data, actor or type. The whole trigger body is wrapped: any error is a
--     WARNING (and switches the rest of the transaction off), so the notification write commits.
--   * Triggers notifications_user_broadcast_ins / _upd / _del on public.notifications.
--   * The weekly pg_cron job cleanup-old-notifications sets mingla.notifications_broadcast = 'off'
--     in its own statement, so its bulk delete sends nothing; a person deleting an old row still
--     broadcasts. Only the job's command text changes (md5-guarded: production's text 6767a09f...
--     becomes 912d5639...; anything else stops this migration). Diff against production:
--       -    DELETE FROM public.notifications
--       -    WHERE (expires_at IS NOT NULL AND expires_at < NOW())
--       -       OR created_at < NOW() - INTERVAL '90 days';
--       +    WITH quiet AS (SELECT set_config('mingla.notifications_broadcast', 'off', true))
--       +    DELETE FROM public.notifications
--       +    WHERE EXISTS (SELECT 1 FROM quiet)
--       +      AND ((expires_at IS NOT NULL AND expires_at < NOW())
--       +       OR created_at < NOW() - INTERVAL '90 days');
--     Schedule, role and the rows it deletes are unchanged; its public.ops_cron_registry row now
--     names this migration as owner_migration (schedule and active unchanged, so drift stays 0).
--   * Policy "user_topic_owner_can_receive" on realtime.messages (FOR SELECT TO authenticated):
--     extension 'broadcast' and topic = 'user:' || auth.uid(). Only the owner of the topic may
--     join it; anon and every other person cannot. There is no INSERT policy: no client may send
--     on a user topic. Guarded like B9 (20290311114943): where realtime.messages does not exist
--     (bare CI Postgres) the policy step is skipped.
--   * public.feature_flags row 'realtime_broadcast_notifications' = true (ON CONFLICT DO NOTHING).
--     Only an explicit false turns the broadcast path off (server: nothing sent; apps: no channel)
--     without an app update; postgres_changes keeps working either way.
--
-- Existing realtime.messages policies in production (checked read-only 2026-12-22):
--   session_participants_can_receive_board_session_broadcasts (SELECT, board_session:%)
--   wa_ringing_calls_on_can_receive (SELECT, wa-ringing)
-- This policy matches neither topic shape and is permissive SELECT only, so it cannot widen them.
--
-- Rollback (comment only; no down file):
--   DROP TRIGGER IF EXISTS notifications_user_broadcast_ins ON public.notifications;
--   DROP TRIGGER IF EXISTS notifications_user_broadcast_upd ON public.notifications;
--   DROP TRIGGER IF EXISTS notifications_user_broadcast_del ON public.notifications;
--   DROP POLICY IF EXISTS "user_topic_owner_can_receive" ON realtime.messages;
--   DROP FUNCTION IF EXISTS public.notifications_user_broadcast();
--   DROP FUNCTION IF EXISTS public.notifications_user_broadcast_send(uuid, uuid, text, text, timestamptz);
--   SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = 'cleanup-old-notifications'),
--     command := E'\r\n    DELETE FROM public.notifications\r\n    WHERE (expires_at IS NOT NULL AND expires_at < NOW())\r\n       OR created_at < NOW() - INTERVAL \'90 days\';\r\n    ');
--   (the feature_flags row can stay; set it false first so apps stop joining.)
--
-- Safe to apply while today's apps are live: they do not join user: topics, and postgres_changes
-- is unchanged.
--
-- MINGLA-INVARIANT: I-USER-TOPIC-OWNER-ONLY | issue #4943 | a private 'user:<uid>' broadcast is
--   received only by the signed-in person whose uid it names; anon and other people cannot, and no
--   client may send on it. Enforced by
--   supabase/migrations/__tests__/issue_4943_b13_notifications_broadcast.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-IDS-ONLY | issue #4943 | the notification broadcast
--   payload is only notification_id, op, app, created_at and the message id. Same suite.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a broadcast
--   failure is a WARNING, the notification write commits, and the rest of that transaction skips
--   the broadcast (one 50 ms wait at most behind a held lock). Same suite.

BEGIN;

CREATE OR REPLACE FUNCTION public.notifications_user_broadcast_send(
  p_user uuid, p_id uuid, p_op text, p_app text, p_created timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_msg_id uuid;
  v_topic text;
BEGIN
  IF current_setting('mingla.notifications_broadcast', true) = 'off' THEN
    RETURN;
  END IF;
  BEGIN
    -- Production's realtime.send, inline (see header): same id, payload id, topic GUC and columns.
    v_msg_id := gen_random_uuid();
    v_topic := 'user:' || p_user::text;
    EXECUTE format('SET LOCAL realtime.topic TO %L', v_topic);
    INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
    VALUES (
      v_msg_id,
      jsonb_build_object('notification_id', p_id, 'op', p_op, 'app', p_app, 'created_at', p_created, 'id', v_msg_id),
      'notification_' || p_op,
      v_topic,
      true,
      'broadcast');
  EXCEPTION WHEN OTHERS THEN
    -- Never fail the notification write, and never wait again in this transaction: the apps'
    -- catch-up on join and rejoin reconciles the page.
    PERFORM set_config('mingla.notifications_broadcast', 'off', true);
    RAISE WARNING 'notifications_user_broadcast: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.notifications_user_broadcast_send(uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notifications_user_broadcast() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_flag text;
  v_old_app text;
  v_new_app text;
BEGIN
  IF current_setting('mingla.notifications_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    -- Kill switch, read once per transaction.
    v_flag := current_setting('mingla.notifications_broadcast_flag', true);
    IF v_flag IS NULL OR v_flag = '' THEN
      SELECT CASE WHEN f.is_enabled = false THEN 'off' ELSE 'on' END INTO v_flag
        FROM public.feature_flags f WHERE f.flag_key = 'realtime_broadcast_notifications';
      v_flag := COALESCE(v_flag, 'on');
      PERFORM set_config('mingla.notifications_broadcast_flag', v_flag, true);
    END IF;
    IF v_flag = 'off' THEN
      RETURN NULL;
    END IF;

    IF TG_OP <> 'INSERT' THEN
      v_old_app := CASE
        WHEN OLD.type LIKE 'stripe.%' OR OLD.type LIKE 'business.%' THEN 'host'
        WHEN OLD.type LIKE 'admin.%' THEN NULL
        ELSE 'explorer' END;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_new_app := CASE
        WHEN NEW.type LIKE 'stripe.%' OR NEW.type LIKE 'business.%' THEN 'host'
        WHEN NEW.type LIKE 'admin.%' THEN NULL
        ELSE 'explorer' END;
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF v_new_app IS NOT NULL AND NEW.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(NEW.user_id, NEW.id, 'created', v_new_app, NEW.created_at);
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF v_old_app IS NOT NULL AND OLD.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(OLD.user_id, OLD.id, 'deleted', v_old_app, OLD.created_at);
      END IF;
    ELSIF OLD.user_id IS DISTINCT FROM NEW.user_id THEN
      -- Moved to another person: gone for the old owner, new for the new one.
      IF v_old_app IS NOT NULL AND OLD.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(OLD.user_id, OLD.id, 'deleted', v_old_app, OLD.created_at);
      END IF;
      IF v_new_app IS NOT NULL AND NEW.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(NEW.user_id, NEW.id, 'created', v_new_app, NEW.created_at);
      END IF;
    ELSE
      -- A type change across apps reaches both lists of the same person.
      IF v_old_app IS NOT NULL AND v_old_app IS DISTINCT FROM v_new_app AND NEW.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(NEW.user_id, NEW.id, 'updated', v_old_app, NEW.created_at);
      END IF;
      IF v_new_app IS NOT NULL AND NEW.user_id IS NOT NULL THEN
        PERFORM public.notifications_user_broadcast_send(NEW.user_id, NEW.id, 'updated', v_new_app, NEW.created_at);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.notifications_broadcast', 'off', true);
    RAISE WARNING 'notifications_user_broadcast: skipped (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notifications_user_broadcast() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS notifications_user_broadcast_ins ON public.notifications;
CREATE TRIGGER notifications_user_broadcast_ins
  AFTER INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_user_broadcast();

DROP TRIGGER IF EXISTS notifications_user_broadcast_upd ON public.notifications;
CREATE TRIGGER notifications_user_broadcast_upd
  AFTER UPDATE OF is_read, read_at, deleted_at, in_app_suppressed_at, title, body, data, type, expires_at,
                  deep_link, brand_id, related_id, related_type, user_id
  ON public.notifications
  FOR EACH ROW
  WHEN (OLD.is_read IS DISTINCT FROM NEW.is_read
     OR OLD.read_at IS DISTINCT FROM NEW.read_at
     OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
     OR OLD.in_app_suppressed_at IS DISTINCT FROM NEW.in_app_suppressed_at
     OR OLD.title IS DISTINCT FROM NEW.title
     OR OLD.body IS DISTINCT FROM NEW.body
     OR OLD.data IS DISTINCT FROM NEW.data
     OR OLD.type IS DISTINCT FROM NEW.type
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.deep_link IS DISTINCT FROM NEW.deep_link
     OR OLD.brand_id IS DISTINCT FROM NEW.brand_id
     OR OLD.related_id IS DISTINCT FROM NEW.related_id
     OR OLD.related_type IS DISTINCT FROM NEW.related_type
     OR OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION public.notifications_user_broadcast();

DROP TRIGGER IF EXISTS notifications_user_broadcast_del ON public.notifications;
CREATE TRIGGER notifications_user_broadcast_del
  AFTER DELETE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_user_broadcast();

INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('realtime_broadcast_notifications', true,
        'Issue #4943 B13: notification changes are also broadcast on the private user:<uid> topic and the Explorer and Host apps listen (side by side with postgres_changes). Set false to stop both without an app update.')
ON CONFLICT (flag_key) DO NOTHING;

-- The weekly cleanup's bulk delete sends nothing (md5-guarded command change; see header).
DO $b13_cleanup$
DECLARE
  v_jobid bigint;
  v_md5 text;
  c_old_md5 constant text := '6767a09f883e6e4c5677598ab9ef7428';
  c_new_md5 constant text := '912d5639d58b62e625a6c9805e7ea35d';
  c_new constant text := E'\r\n    WITH quiet AS (SELECT set_config(\'mingla.notifications_broadcast\', \'off\', true))\r\n    DELETE FROM public.notifications\r\n    WHERE EXISTS (SELECT 1 FROM quiet)\r\n      AND ((expires_at IS NOT NULL AND expires_at < NOW())\r\n       OR created_at < NOW() - INTERVAL \'90 days\');\r\n    ';
BEGIN
  IF md5(c_new) <> c_new_md5 THEN
    RAISE EXCEPTION 'issue_4943_b13: cleanup replacement text does not match its md5';
  END IF;
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'issue_4943_b13: pg_cron is not installed; cleanup-old-notifications not changed';
    RETURN;
  END IF;
  SELECT j.jobid, md5(j.command) INTO v_jobid, v_md5 FROM cron.job j
  WHERE j.jobname = 'cleanup-old-notifications' ORDER BY j.jobid LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943_b13: cleanup-old-notifications not found; nothing to change';
  ELSIF v_md5 = c_new_md5 THEN
    NULL;
  ELSIF v_md5 = c_old_md5 THEN
    PERFORM cron.alter_job(job_id := v_jobid, command := c_new);
    RAISE NOTICE 'issue_4943_b13: cleanup-old-notifications now runs without broadcasts';
  ELSE
    RAISE EXCEPTION 'issue_4943_b13: cleanup-old-notifications has an unexpected command (md5 %); not changing it', v_md5;
  END IF;
  -- The cron registry names this migration as the owner of the job's current command (schedule,
  -- active, class unchanged, so the drift check stays at 0).
  INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
    ('cleanup-old-notifications', '0 3 * * 0', true, 'A', false, '20290315104943_issue_4943_b13_notifications_broadcast.sql', 'live')
  ON CONFLICT (jobname) DO UPDATE
    SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
        money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
END;
$b13_cleanup$;

DO $b13$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'realtime.messages'::regclass) THEN
      EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
    EXECUTE 'DROP POLICY IF EXISTS "user_topic_owner_can_receive" ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY "user_topic_owner_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension = 'broadcast'
          AND topic = 'user:' || (SELECT auth.uid())::text
        )
    $policy$;
    BEGIN
      EXECUTE $comment$
        COMMENT ON POLICY "user_topic_owner_can_receive" ON realtime.messages IS
          'Issue #4943 B13: only the signed-in owner of user:<uid> may receive its private broadcasts. '
          'No INSERT policy: clients never send on a user topic.'
      $comment$;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Skipping COMMENT ON POLICY user_topic_owner_can_receive: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the user-topic realtime.messages policy: realtime.messages is not present (CI/baseline env)';
  END IF;
  -- Where a realtime.send exists, warn if it no longer matches the shape copied above.
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
     AND md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))) <> 'f8a348d03258ab91cfe163840e9f3d2f' THEN
    RAISE WARNING 'issue_4943_b13: realtime.send differs from the copy in notifications_user_broadcast_send; re-check its shape';
  END IF;
END
$b13$;

COMMIT;
