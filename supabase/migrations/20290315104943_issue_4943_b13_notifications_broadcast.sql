-- Issue #4943 step B, slice B13, group 1 (notifications): a private Realtime broadcast on
-- 'user:<recipient uid>' for every in-app notification change, side by side with postgres_changes.
--
-- Before: the Explorer app (useNotifications, the bell list and unread count) and the Host app
-- (useBusinessNotifications, the inbox and bell badge) watch public.notifications through
-- postgres_changes, which makes Realtime decode the whole WAL for every subscriber.
-- Now: a notification insert, a visible update and a user-facing delete also send one PRIVATE
-- broadcast to the recipient's own topic 'user:<user_id>'. Each app listens on that topic,
-- fetches the row itself (as it already does on catch-up) and records which path delivered first.
-- postgres_changes and the supabase_realtime publication entry for notifications stay untouched:
-- both paths run together until the side-by-side verdict (#4943 B13) and D-4.
--
-- What is added (all idempotent):
--   * public.notifications_user_broadcast() trigger function, SECURITY DEFINER, empty search_path,
--     lock_timeout 50ms. Events:
--       notification_created  (AFTER INSERT)
--       notification_updated  (AFTER UPDATE when a field the apps show changed: is_read, read_at,
--                              deleted_at, in_app_suppressed_at, title, body, data, type,
--                              expires_at; push bookkeeping such as push_sent sends nothing)
--       notification_deleted  (AFTER DELETE, except rows the weekly cleanup job removes: expired,
--                              or older than 90 days; no app lists those)
--     Payload: {notification_id, op, app, created_at} only. op is created|updated|deleted; app is
--     host (stripe.% and business.% types, the Host inbox) or explorer (every other type except
--     admin.%, the Explorer list). admin.% rows send nothing (no app here shows them). No title,
--     body, data, actor or type. Realtime adds its own random `id` key, which is why the row id is
--     carried as notification_id.
--     realtime.send is wrapped: any error (Realtime down, a lock wait over 50 ms on the messages
--     partition) is a WARNING, so the notification write always commits. The apps' catch-up read
--     on every join and rejoin still finds the row.
--   * Triggers notifications_user_broadcast_ins / _upd / _del on public.notifications.
--   * Policy "user_topic_owner_can_receive" on realtime.messages (FOR SELECT TO authenticated):
--     extension 'broadcast' and topic = 'user:' || auth.uid(). Only the owner of the topic may
--     join it; anon and every other person cannot. There is no INSERT policy: no client may send
--     on a user topic. Guarded like B9 (20290311114943): where realtime.messages does not exist
--     (bare CI Postgres) the policy step is skipped.
--   * public.feature_flags row 'realtime_broadcast_notifications' = true (ON CONFLICT DO NOTHING).
--     The apps treat only an explicit false as OFF, so flipping it to false in Admin turns the
--     broadcast path off on the next start or rejoin without an app update; postgres_changes keeps
--     working either way.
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
--   payload is only notification_id, op, app and created_at (plus the id Realtime adds). Same suite.
-- MINGLA-INVARIANT: I-NOTIFICATION-BROADCAST-NEVER-FAILS-THE-WRITE | issue #4943 | a Realtime
--   error in the notification broadcast trigger is a WARNING; the notification write commits.
--   Same suite.

BEGIN;

CREATE OR REPLACE FUNCTION public.notifications_user_broadcast() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_id uuid;
  v_user uuid;
  v_type text;
  v_created timestamptz;
  v_op text;
  v_app text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The weekly cleanup removes expired rows and rows older than 90 days; no app lists those,
    -- so they send nothing (thousands of rows in one statement otherwise).
    IF (OLD.expires_at IS NOT NULL AND OLD.expires_at < now()) OR OLD.created_at < now() - interval '90 days' THEN
      RETURN NULL;
    END IF;
    v_id := OLD.id; v_user := OLD.user_id; v_type := OLD.type; v_created := OLD.created_at; v_op := 'deleted';
  ELSE
    v_id := NEW.id; v_user := NEW.user_id; v_type := NEW.type; v_created := NEW.created_at;
    v_op := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
  END IF;

  IF v_user IS NULL OR v_id IS NULL THEN
    RETURN NULL;
  END IF;

  v_app := CASE
    WHEN v_type LIKE 'stripe.%' OR v_type LIKE 'business.%' THEN 'host'
    WHEN v_type LIKE 'admin.%' THEN NULL
    ELSE 'explorer'
  END;
  IF v_app IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM realtime.send(
      jsonb_build_object('notification_id', v_id, 'op', v_op, 'app', v_app, 'created_at', v_created),
      'notification_' || v_op,
      'user:' || v_user::text,
      true);
  EXCEPTION WHEN OTHERS THEN
    -- Never fail the notification write: the apps' catch-up read on join and rejoin finds the row.
    RAISE WARNING 'notifications_user_broadcast: realtime.send failed (%): %', SQLSTATE, SQLERRM;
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
  AFTER UPDATE OF is_read, read_at, deleted_at, in_app_suppressed_at, title, body, data, type, expires_at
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
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at)
  EXECUTE FUNCTION public.notifications_user_broadcast();

DROP TRIGGER IF EXISTS notifications_user_broadcast_del ON public.notifications;
CREATE TRIGGER notifications_user_broadcast_del
  AFTER DELETE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_user_broadcast();

INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('realtime_broadcast_notifications', true,
        'Issue #4943 B13: the Explorer and Host apps also receive notifications on the private user:<uid> broadcast (side by side with postgres_changes). Set false to turn the broadcast path off without an app update.')
ON CONFLICT (flag_key) DO NOTHING;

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
      -- The comment is documentation only; never abort the migration over it.
      RAISE NOTICE 'Skipping COMMENT ON POLICY user_topic_owner_can_receive: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the user-topic realtime.messages policy: realtime.messages is not present (CI/baseline env)';
  END IF;
END
$b13$;

COMMIT;
