-- issue #4931: the bell keeps what it was sent.
--
-- 1. Three columns the lists read: the line under the title, the picture, and the stack a row sits in.
-- 2. On this table neither app can change the other's rows: deletes and "mark all read" from the
--    Explorer versions already on phones leave Host rows alone.
-- 3. An answered friend, pair or plan request becomes a settled row; it used to be deleted.
-- 4. The functions the apps call to mark read, remove and undo.
--
-- Every row is kept. Undo: the columns can stay unused; put back the delete policy, drop the two
-- triggers on notifications and restore the earlier delete_notifications_on_entity_resolved().
--
-- Its rules are declared beside the checks in
-- __tests__/issue_4931_notification_inbox.implementor.pg17.test.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── 1. Columns ──────────────────────────────────────────────────────────────
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS short_line text
    CONSTRAINT notifications_short_line_length CHECK (char_length(short_line) <= 60),
  ADD COLUMN IF NOT EXISTS picture_url text,
  ADD COLUMN IF NOT EXISTS stack text
    CONSTRAINT notifications_stack_known CHECK (stack IN ('mingla_news', 'mingla_team'));
COMMENT ON COLUMN public.notifications.short_line IS '#4931: the line under the title on a closed row, in the person''s language.';
COMMENT ON COLUMN public.notifications.picture_url IS '#4931: the event, person or brand picture, looked up when the row is saved.';
COMMENT ON COLUMN public.notifications.stack IS '#4931: mingla_news or mingla_team = shown inside that one row; empty = stands alone.';

-- One statement, so the quiet flag and the updates share a transaction. No phone refetches for this.
DO $backfill$
BEGIN
  PERFORM set_config('mingla.notifications_broadcast', 'off', true);
  UPDATE public.notifications SET stack = 'mingla_news'
   WHERE type = 'mingla_updates' AND stack IS NULL;
  UPDATE public.notifications SET stack = 'mingla_team'
   WHERE stack IS NULL AND type IN (
     'business.team_message', 'business.team_group_message', 'business.team_mention',
     'business.team_decision', 'business.team_due', 'admin.product_signal_new',
     'admin.card_message', 'admin.whatsapp_message', 'admin.text_reply', 'admin.creator_reply',
     'admin.content_tag', 'admin.ticket_given', 'admin.ticket_late', 'admin.ticket_note',
     'admin.venue_claim', 'admin.report', 'admin.application', 'admin.dispute', 'admin.payout_stuck',
     'admin.service_down', 'admin.content_given', 'admin.content_ready', 'admin.morning_summary');
  PERFORM set_config('mingla.notifications_broadcast', '', true);
END
$backfill$;

-- ── 2. One app never changes the other's rows ───────────────────────────────
-- Only the Explorer app deletes here. The Host app hides a row with deleted_at.
ALTER POLICY "Users can delete own notifications" ON public.notifications
  USING (
    (SELECT auth.uid()) = user_id
    AND type NOT LIKE 'business.%' AND type NOT LIKE 'stripe.%' AND type NOT LIKE 'admin.%');

-- Runs as whoever made the change (not SECURITY DEFINER): current_user is how it tells a person's
-- own write from the server's and from the functions below.
CREATE OR REPLACE FUNCTION public.notifications_keep_other_app() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- The Host app marks read with read_at and never sets is_read, so this is only ever Explorer.
  RETURN CASE WHEN current_user IN ('authenticated', 'anon') THEN NULL ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS notifications_a_keep_other_app ON public.notifications;
CREATE TRIGGER notifications_a_keep_other_app
  BEFORE UPDATE OF is_read ON public.notifications
  FOR EACH ROW
  WHEN (OLD.type LIKE 'business.%' OR OLD.type LIKE 'stripe.%' OR OLD.type LIKE 'admin.%')
  EXECUTE FUNCTION public.notifications_keep_other_app();

-- Read means one thing: whoever fills read_at, is_read follows.
CREATE OR REPLACE FUNCTION public.notifications_read_is_read() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.is_read := true;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS notifications_b_read_is_read ON public.notifications;
CREATE TRIGGER notifications_b_read_is_read
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  WHEN (NEW.read_at IS NOT NULL AND NEW.is_read IS DISTINCT FROM true)
  EXECUTE FUNCTION public.notifications_read_is_read();
REVOKE ALL ON FUNCTION public.notifications_keep_other_app(), public.notifications_read_is_read() FROM PUBLIC, anon, authenticated;

-- The new columns reach a list that is already open, and a staff row reaches the Host app.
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
        WHEN OLD.type LIKE 'admin.%' THEN CASE WHEN OLD.stack = 'mingla_team' THEN 'host' END
        ELSE 'explorer' END;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_new_app := CASE
        WHEN NEW.type LIKE 'stripe.%' OR NEW.type LIKE 'business.%' THEN 'host'
        WHEN NEW.type LIKE 'admin.%' THEN CASE WHEN NEW.stack = 'mingla_team' THEN 'host' END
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

DROP TRIGGER IF EXISTS notifications_user_broadcast_upd ON public.notifications;
CREATE TRIGGER notifications_user_broadcast_upd
  AFTER UPDATE OF is_read, read_at, deleted_at, in_app_suppressed_at, title, body, short_line, picture_url,
                  stack, data, type, expires_at, deep_link, brand_id, related_id, related_type, user_id
  ON public.notifications
  FOR EACH ROW
  WHEN (OLD.is_read IS DISTINCT FROM NEW.is_read
     OR OLD.read_at IS DISTINCT FROM NEW.read_at
     OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
     OR OLD.in_app_suppressed_at IS DISTINCT FROM NEW.in_app_suppressed_at
     OR OLD.title IS DISTINCT FROM NEW.title
     OR OLD.body IS DISTINCT FROM NEW.body
     OR OLD.short_line IS DISTINCT FROM NEW.short_line
     OR OLD.picture_url IS DISTINCT FROM NEW.picture_url
     OR OLD.stack IS DISTINCT FROM NEW.stack
     OR OLD.data IS DISTINCT FROM NEW.data
     OR OLD.type IS DISTINCT FROM NEW.type
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.deep_link IS DISTINCT FROM NEW.deep_link
     OR OLD.brand_id IS DISTINCT FROM NEW.brand_id
     OR OLD.related_id IS DISTINCT FROM NEW.related_id
     OR OLD.related_type IS DISTINCT FROM NEW.related_type
     OR OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION public.notifications_user_broadcast();

-- ── 3. An answered request settles ──────────────────────────────────────────
-- Same name and the same three AFTER UPDATE triggers as before; it no longer deletes an answer.
-- It also runs when a pending request is deleted (that is how a friend request is withdrawn) and
-- when an answered one is asked again.
CREATE OR REPLACE FUNCTION public.delete_notifications_on_entity_resolved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_asked text; v_settled text; v_from uuid; v_to uuid; v_name text; v_title text; v_link text;
  v_ids text[]; v_status text; v_told text[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'friend_requests' THEN
      v_asked := 'friend_request_received'; v_settled := 'friend_request_settled';
      v_from := OLD.sender_id; v_to := OLD.receiver_id; v_ids := ARRAY[OLD.id::text]; v_told := ARRAY['friend_request_accepted'];
    WHEN 'pair_requests' THEN
      v_asked := 'pair_request_received'; v_settled := 'pair_request_settled';
      v_from := OLD.sender_id; v_to := OLD.receiver_id; v_ids := ARRAY[OLD.id::text]; v_told := ARRAY['pair_request_accepted'];
    WHEN 'collaboration_invites' THEN
      v_asked := 'collaboration_invite_received'; v_settled := 'plan_invite_settled';
      -- Some senders only knew the plan, so the row names the plan and not the invite.
      v_from := OLD.inviter_id; v_to := OLD.invited_user_id; v_ids := ARRAY[OLD.id::text, OLD.session_id::text];
      v_told := ARRAY['collaboration_invite_accepted', 'collaboration_invite_declined'];
    ELSE RETURN NULL;
  END CASE;

  IF TG_OP = 'UPDATE' AND NEW.status = 'pending' THEN
    -- Asked again on the same request. The settled row stays as the record of the last answer and
    -- gives up its key, so the new ask is not taken for a repeat of the old one.
    IF OLD.status IS DISTINCT FROM 'pending' THEN
      UPDATE public.notifications SET idempotency_key = NULL
       WHERE user_id = v_to AND type = v_settled AND related_id = ANY (v_ids);
      -- So does the answer the asker was told about: the next one is a new alert. A second tap or a
      -- retry of the same answer still finds its key.
      UPDATE public.notifications SET idempotency_key = NULL
       WHERE user_id = v_from AND type = ANY (v_told) AND related_id = OLD.id::text;
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.status IS DISTINCT FROM 'pending' THEN RETURN NULL; END IF;

  v_status := CASE WHEN TG_OP = 'DELETE' THEN 'withdrawn' ELSE NEW.status END;
  -- Taking back a pair request also closes the friend request it was waiting on, as "declined".
  -- That is the asker's doing, not this person's answer.
  IF v_status = 'declined' AND (SELECT auth.uid()) = v_from THEN v_status := 'withdrawn'; END IF;
  IF v_status IS NULL OR v_status NOT IN ('accepted', 'declined') THEN
    DELETE FROM public.notifications
     WHERE user_id = v_to AND type = v_asked AND related_id = ANY (v_ids);
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'collaboration_invites' THEN
    SELECT NULLIF(btrim(s.name), '') INTO v_name FROM public.collaboration_sessions s WHERE s.id = OLD.session_id;
  ELSE
    SELECT COALESCE(NULLIF(btrim(p.display_name), ''),
                    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''))
      INTO v_name FROM public.profiles p WHERE p.id = v_from;
  END IF;
  IF v_status = 'declined' THEN
    v_title := 'Request declined';
  ELSIF TG_TABLE_NAME = 'friend_requests' THEN
    v_title := CASE WHEN v_name IS NULL THEN 'You’re connected' ELSE 'You and ' || v_name || ' are connected' END;
    v_link := 'mingla://profile/' || v_from;
  ELSIF TG_TABLE_NAME = 'pair_requests' THEN
    v_title := CASE WHEN v_name IS NULL THEN 'You’re paired' ELSE 'You and ' || v_name || ' are paired' END;
    v_link := 'mingla://profile/' || v_from;
  ELSE
    v_title := 'You joined ' || COALESCE(v_name, 'the plan');
    v_link := 'mingla://session/' || OLD.session_id;
  END IF;

  UPDATE public.notifications n SET
    type = v_settled, title = v_title, body = '', short_line = NULL, deep_link = v_link,
    data = (COALESCE(n.data, '{}'::jsonb) - 'deepLink')
      || jsonb_strip_nulls(jsonb_build_object('type', v_settled, 'outcome', v_status, 'name', v_name, 'deepLink', v_link)),
    is_read = true, read_at = COALESCE(n.read_at, now())
  WHERE n.user_id = v_to AND n.type = v_asked AND n.related_id = ANY (v_ids);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_notifications_on_entity_resolved() FROM PUBLIC, anon, authenticated;

DO $triggers$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('friend_requests', 'friend_request'), ('pair_requests', 'pair_request'),
                                 ('collaboration_invites', 'collab_invite')) AS v(tab, short) LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_clear_notification_on_%s_withdrawn ON public.%I', t.short, t.tab);
    EXECUTE format('CREATE TRIGGER trg_clear_notification_on_%s_withdrawn AFTER DELETE ON public.%I FOR EACH ROW
      WHEN (OLD.status = ''pending'') EXECUTE FUNCTION public.delete_notifications_on_entity_resolved()', t.short, t.tab);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_clear_notification_on_%s_reopened ON public.%I', t.short, t.tab);
    EXECUTE format('CREATE TRIGGER trg_clear_notification_on_%s_reopened AFTER UPDATE ON public.%I FOR EACH ROW
      WHEN (OLD.status IS DISTINCT FROM ''pending'' AND NEW.status = ''pending'')
      EXECUTE FUNCTION public.delete_notifications_on_entity_resolved()', t.short, t.tab);
  END LOOP;
END
$triggers$;

-- ── 4. What the apps call ───────────────────────────────────────────────────
-- Which rows an app may touch. Explorer: everything that is not Host's or Admin's. Host: its own
-- kinds and the staff rows in the Mingla team stack.
CREATE OR REPLACE FUNCTION public.inbox_owns_v1(p_app text, p_type text, p_stack text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_app
    WHEN 'explorer' THEN p_type NOT LIKE 'business.%' AND p_type NOT LIKE 'stripe.%' AND p_type NOT LIKE 'admin.%'
    WHEN 'host' THEN p_type LIKE 'business.%' OR p_type LIKE 'stripe.%' OR p_stack IS NOT DISTINCT FROM 'mingla_team'
    ELSE false END;
$$;

CREATE OR REPLACE FUNCTION public.inbox_person_v1(p_app text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'not_signed_in' USING ERRCODE = '42501'; END IF;
  IF p_app IS NULL OR p_app NOT IN ('explorer', 'host') THEN
    RAISE EXCEPTION 'unknown_app' USING ERRCODE = '22023';
  END IF;
  RETURN v_me;
END;
$$;

-- No ids (null) = every row of that app; the Host app also passes the brand on screen, and rows about
-- no brand count as every brand's. An empty list means no rows.
CREATE OR REPLACE FUNCTION public.inbox_read_v1(p_app text, p_ids uuid[] DEFAULT NULL, p_brand uuid DEFAULT NULL)
RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := public.inbox_person_v1(p_app); v_done uuid[];
BEGIN
  WITH done AS (
    UPDATE public.notifications n SET is_read = true, read_at = COALESCE(n.read_at, now())
     WHERE n.user_id = v_me AND n.deleted_at IS NULL
       AND (n.read_at IS NULL OR n.is_read IS NOT TRUE)
       AND public.inbox_owns_v1(p_app, n.type, n.stack)
       AND CASE WHEN p_ids IS NOT NULL THEN n.id = ANY (p_ids)
                ELSE p_app = 'explorer' OR p_brand IS NULL OR n.brand_id IS NULL OR n.brand_id = p_brand END
    RETURNING n.id)
  SELECT COALESCE(array_agg(id), '{}') INTO v_done FROM done;
  RETURN v_done;
END;
$$;

-- No ids = every READ row of that app, except a request still waiting for an answer.
CREATE OR REPLACE FUNCTION public.inbox_remove_v1(p_app text, p_ids uuid[] DEFAULT NULL, p_brand uuid DEFAULT NULL)
RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := public.inbox_person_v1(p_app); v_done uuid[];
BEGIN
  WITH done AS (
    UPDATE public.notifications n SET deleted_at = now()
     WHERE n.user_id = v_me AND n.deleted_at IS NULL
       AND public.inbox_owns_v1(p_app, n.type, n.stack)
       AND CASE WHEN p_ids IS NOT NULL THEN n.id = ANY (p_ids)
                ELSE (n.read_at IS NOT NULL OR n.is_read IS TRUE)
                 AND (p_app = 'explorer' OR p_brand IS NULL OR n.brand_id IS NULL OR n.brand_id = p_brand)
                 AND NOT (n.type = 'friend_request_received' AND EXISTS (
                       SELECT 1 FROM public.friend_requests r
                        WHERE r.receiver_id = v_me AND r.status = 'pending' AND r.id::text = n.related_id))
                 AND NOT (n.type = 'pair_request_received' AND EXISTS (
                       SELECT 1 FROM public.pair_requests r
                        WHERE r.receiver_id = v_me AND r.status = 'pending' AND r.id::text = n.related_id))
                 AND NOT (n.type = 'collaboration_invite_received' AND EXISTS (
                       SELECT 1 FROM public.collaboration_invites r
                        WHERE r.invited_user_id = v_me AND r.status = 'pending'
                          AND n.related_id IN (r.id::text, r.session_id::text)))
           END
    RETURNING n.id)
  SELECT COALESCE(array_agg(id), '{}') INTO v_done FROM done;
  RETURN v_done;
END;
$$;

-- Undo, for ten minutes after removal.
CREATE OR REPLACE FUNCTION public.inbox_restore_v1(p_app text, p_ids uuid[]) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := public.inbox_person_v1(p_app); v_done uuid[];
BEGIN
  WITH done AS (
    UPDATE public.notifications n SET deleted_at = NULL
     WHERE n.user_id = v_me AND n.id = ANY (p_ids)
       AND n.deleted_at > now() - interval '10 minutes'
       AND public.inbox_owns_v1(p_app, n.type, n.stack)
    RETURNING n.id)
  SELECT COALESCE(array_agg(id), '{}') INTO v_done FROM done;
  RETURN v_done;
END;
$$;

REVOKE ALL ON FUNCTION public.inbox_owns_v1(text, text, text), public.inbox_person_v1(text),
  public.inbox_read_v1(text, uuid[], uuid), public.inbox_remove_v1(text, uuid[], uuid),
  public.inbox_restore_v1(text, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbox_read_v1(text, uuid[], uuid), public.inbox_remove_v1(text, uuid[], uuid),
  public.inbox_restore_v1(text, uuid[]) TO authenticated;
-- The save step looks up the row's picture with the function the push already uses.
GRANT EXECUTE ON FUNCTION public.push_picture_v1(jsonb) TO service_role;
COMMIT;
