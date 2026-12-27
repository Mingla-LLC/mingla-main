-- #4931: one kind of message from the team, in place of a push and an announcement.
--
--   1. A push holds up to 1,000 characters, is News or Important, and can say what to do, name its
--      button and go to hosts by email as well. It can open more places. It can be stopped half way.
--   2. The published announcements are copied in as sent pushes that point at the original. Nothing
--      publishes an announcement any more; reading and archiving them still works for older apps.
--   3. Each host's "Email me announcements" choice also counts for the new messages.
--
-- The words, places and limits agree with supabase/functions/_shared/adminPushDestinations.ts (tested).
--
-- Applied before the new servers go out: they ignore the new fields and send the first 178 characters.
--
-- Down path: delete admin_push_campaigns rows with announcement_id (copies only), put back the four checks
-- and issue_4383_push_deep_link, _fire_push_internal, _push_send_now, _push_cancel, _push_row, _push_save, _push_test_to_me and
-- issue_3720_admin_retry_announcement from 20280608004383, the announcement functions from there and
-- 20271017003720, community_set_email_pref from 20271020003720, issue_3720_notification_denial_reason
-- from 20281119004453, issue_4383_fire_due_communications as 20290325034931 left it, and set the
-- category's channels back to inapp and push. The new columns can stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- An announcement waiting for its time would never go once its publish path is gone.
DO $waiting$
BEGIN
  IF EXISTS (SELECT 1 FROM public.community_announcements WHERE status = 'scheduled') THEN
    RAISE EXCEPTION '#4931: an announcement is still scheduled. Send it or take it off the schedule first.';
  END IF;
END $waiting$;

-- 1. Pushes ---------------------------------------------------------------------------------------

ALTER TABLE public.admin_push_campaigns
  ADD COLUMN importance text NOT NULL DEFAULT 'news' CHECK (importance IN ('news', 'important')),
  ADD COLUMN todo text CHECK (char_length(btrim(todo)) BETWEEN 1 AND 500),
  ADD COLUMN button text CHECK (char_length(btrim(button)) BETWEEN 1 AND 24),
  -- Pushes that already exist were never emailed, and stay that way.
  ADD COLUMN also_email boolean NOT NULL DEFAULT false,
  ADD COLUMN stopped_at timestamptz,
  ADD COLUMN retried_at timestamptz,
  ADD COLUMN announcement_id uuid UNIQUE REFERENCES public.community_announcements(id) ON DELETE SET NULL,
  DROP CONSTRAINT admin_push_campaigns_title_check,
  DROP CONSTRAINT admin_push_campaigns_body_check,
  DROP CONSTRAINT admin_push_campaigns_explorer_target_check,
  DROP CONSTRAINT admin_push_campaigns_host_target_check,
  -- An announcement could be longer. Its copy keeps every word.
  ADD CONSTRAINT admin_push_campaigns_title_check
    CHECK (char_length(btrim(title)) BETWEEN 1 AND CASE WHEN announcement_id IS NULL THEN 65 ELSE 200 END),
  ADD CONSTRAINT admin_push_campaigns_body_check
    CHECK (char_length(btrim(body)) >= 1 AND (announcement_id IS NOT NULL OR char_length(btrim(body)) <= 1000)),
  ADD CONSTRAINT admin_push_campaigns_explorer_target_check
    CHECK (explorer_target IN ('explore', 'discover', 'likes', 'tickets', 'profile')),
  ADD CONSTRAINT admin_push_campaigns_host_target_check
    CHECK (host_target IN ('home', 'create_event', 'payments', 'website', 'discounts', 'followers', 'community')),
  ADD CONSTRAINT admin_push_campaigns_stopped_check CHECK (stopped_at IS NULL OR status = 'sent');
CREATE INDEX admin_push_campaigns_sent_idx ON public.admin_push_campaigns (fired_at DESC, id DESC) WHERE fired_at IS NOT NULL;

-- Where a push opens. <brand> is the host's own brand, filled in when it goes out.
CREATE OR REPLACE FUNCTION public.issue_4383_push_deep_link(p_app text, p_target text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_app = 'explorer' AND p_target = 'explore' THEN 'mingla://home'
    WHEN p_app = 'explorer' AND p_target = 'discover' THEN 'mingla://discover'
    WHEN p_app = 'explorer' AND p_target = 'likes' THEN 'mingla://likes'
    WHEN p_app = 'explorer' AND p_target = 'tickets' THEN 'mingla://likes?tab=calendar'
    WHEN p_app = 'explorer' AND p_target = 'profile' THEN 'mingla://profile'
    WHEN p_app = 'host' AND p_target = 'home' THEN 'mingla-business://(tabs)/home'
    WHEN p_app = 'host' AND p_target = 'create_event' THEN 'mingla-business://event/create'
    WHEN p_app = 'host' AND p_target = 'payments' THEN 'mingla-business://brand/<brand>/payments'
    WHEN p_app = 'host' AND p_target = 'website' THEN 'mingla-business://brand/<brand>/website'
    WHEN p_app = 'host' AND p_target = 'discounts' THEN 'mingla-business://brand/<brand>/discounts'
    WHEN p_app = 'host' AND p_target = 'followers' THEN 'mingla-business://(tabs)/marketing/people'
    WHEN p_app = 'host' AND p_target = 'community' THEN 'mingla-business://community'
  END
$$;

-- One host's own link: their default brand while they are on its team, else the first one they joined.
CREATE FUNCTION public.push_host_link_v1(p_link text, p_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_link NOT LIKE '%<brand>%' THEN p_link ELSE (
    SELECT replace(p_link, '<brand>', m.brand_id::text)
      FROM public.brand_team_members m JOIN public.brands b ON b.id = m.brand_id AND b.deleted_at IS NULL
      LEFT JOIN public.creator_accounts c ON c.id = m.user_id
     WHERE m.user_id = p_user_id AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     ORDER BY (m.brand_id = c.default_brand_id) DESC NULLS LAST, m.accepted_at, m.brand_id LIMIT 1) END
$$;

-- What the queue carries for one push. The two apps and Test to me all send this.
CREATE FUNCTION private.push_payload_v1(p public.admin_push_campaigns, p_link text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('push_id', p.id, 'title', btrim(p.title), 'body', btrim(p.body), 'deep_link', p_link,
    'importance', p.importance, 'todo', btrim(p.todo), 'button', btrim(p.button)))
$$;

-- How many people a minute a push to everyone reaches. The one place that number is.
CREATE FUNCTION private.push_pace_v1() RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT 12 $$;
REVOKE ALL ON FUNCTION public.push_host_link_v1(text, uuid), private.push_payload_v1(public.admin_push_campaigns, text),
  private.push_pace_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.issue_4383_push_row(p public.admin_push_campaigns)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', p.id, 'title', p.title, 'body', p.body, 'audience', p.audience,
    'importance', p.importance, 'todo', p.todo, 'button', p.button, 'also_email', p.also_email,
    'explorer_target', p.explorer_target, 'host_target', p.host_target,
    'status', p.status, 'scheduled_for', p.scheduled_for, 'timezone', p.timezone,
    'campaign_id', p.campaign_id, 'audience_count', p.audience_count,
    'fired_at', p.fired_at, 'cancelled_at', p.cancelled_at, 'stopped_at', p.stopped_at,
    'announcement_id', p.announcement_id, 'last_error', p.last_error,
    'created_at', p.created_at, 'updated_at', p.updated_at, 'revision', p.revision,
    'created_by_name', public.issue_4383_person_label(COALESCE(p.updated_by, p.created_by))
  )
$$;

-- Why this push can no longer be changed: someone cancelled it, someone stopped it, or it went.
CREATE FUNCTION private.push_closed_v1(p public.admin_push_campaigns)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p.status = 'cancelled' THEN 'push_cancelled' WHEN p.stopped_at IS NOT NULL THEN 'push_stopped' ELSE 'already_sending' END
$$;
REVOKE ALL ON FUNCTION private.push_closed_v1(public.admin_push_campaigns) FROM PUBLIC, anon, authenticated, service_role;

-- Save a new push or a change to one. What p_push leaves out keeps its value.
CREATE FUNCTION public.admin_push_save_v1(p_id uuid, p_revision integer, p_push jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_was public.admin_push_campaigns%ROWTYPE;
  v public.admin_push_campaigns%ROWTYPE;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_push) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_push) k WHERE k NOT IN
      ('title', 'body', 'audience', 'importance', 'todo', 'button', 'also_email', 'explorer_target', 'host_target', 'scheduled_for', 'timezone')) THEN
    RAISE EXCEPTION 'invalid_push' USING ERRCODE = '22023';
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_was FROM public.admin_push_campaigns WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
    IF v_was.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION '%', private.push_closed_v1(v_was) USING ERRCODE = 'PT409'; END IF;
    IF p_revision IS NULL OR v_was.revision <> p_revision THEN RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409'; END IF;
    v := v_was;
  ELSE
    v.importance := 'news'; v.also_email := true; v.explorer_target := 'explore'; v.host_target := 'community'; v.timezone := 'UTC';
  END IF;
  BEGIN
    v := jsonb_populate_record(v, p_push);
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid_push' USING ERRCODE = '22023';
  END;
  v.title := btrim(COALESCE(v.title, '')); v.body := btrim(COALESCE(v.body, ''));
  v.todo := NULLIF(btrim(v.todo), ''); v.button := NULLIF(btrim(v.button), '');
  v.timezone := COALESCE(NULLIF(btrim(v.timezone), ''), 'UTC');

  IF char_length(v.title) NOT BETWEEN 1 AND 65 THEN RAISE EXCEPTION 'invalid_title' USING ERRCODE = '22023'; END IF;
  IF char_length(v.body) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'invalid_body' USING ERRCODE = '22023'; END IF;
  IF char_length(v.todo) > 500 THEN RAISE EXCEPTION 'invalid_todo' USING ERRCODE = '22023'; END IF;
  IF char_length(v.button) > 24 THEN RAISE EXCEPTION 'invalid_button' USING ERRCODE = '22023'; END IF;
  IF v.audience IS NULL OR v.audience NOT IN ('hosts', 'explorers', 'both') THEN RAISE EXCEPTION 'invalid_audience' USING ERRCODE = '22023'; END IF;
  IF v.importance IS NULL OR v.importance NOT IN ('news', 'important') THEN RAISE EXCEPTION 'invalid_importance' USING ERRCODE = '22023'; END IF;
  IF v.also_email IS NULL THEN RAISE EXCEPTION 'invalid_push' USING ERRCODE = '22023'; END IF;
  IF public.issue_4383_push_deep_link('explorer', v.explorer_target) IS NULL OR public.issue_4383_push_deep_link('host', v.host_target) IS NULL THEN
    RAISE EXCEPTION 'invalid_destination' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v.timezone) THEN
    RAISE EXCEPTION 'invalid_timezone' USING ERRCODE = '22023';
  END IF;
  IF v.scheduled_for IS NOT NULL THEN PERFORM public.issue_4383_check_schedule(v.scheduled_for, v.timezone); END IF;
  v.status := CASE WHEN v.scheduled_for IS NULL THEN 'draft' ELSE 'scheduled' END;

  IF p_id IS NULL THEN
    INSERT INTO public.admin_push_campaigns (title, body, audience, importance, todo, button, also_email,
      explorer_target, host_target, status, scheduled_for, timezone, created_by, updated_by)
    VALUES (v.title, v.body, v.audience, v.importance, v.todo, v.button, v.also_email,
      v.explorer_target, v.host_target, v.status, v.scheduled_for, v.timezone, auth.uid(), auth.uid())
    RETURNING * INTO v;
  ELSE
    UPDATE public.admin_push_campaigns p
       SET title = v.title, body = v.body, audience = v.audience, importance = v.importance, todo = v.todo, button = v.button,
           also_email = v.also_email, explorer_target = v.explorer_target, host_target = v.host_target, status = v.status,
           scheduled_for = v.scheduled_for, timezone = v.timezone, updated_by = auth.uid(), updated_at = now(),
           revision = p.revision + 1, last_error = NULL
     WHERE p.id = p_id RETURNING * INTO v;
  END IF;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
  SELECT auth.uid(), CASE WHEN p_id IS NULL THEN 'create_push' ELSE 'update_push' END, 'admin_push_campaign', v.id,
    jsonb_build_object('status', v.status, 'audience', v.audience, 'scheduled_for', v.scheduled_for,
      -- Only what changed: {title: {before, after}}.
      'changed', COALESCE((SELECT jsonb_object_agg(n.key, jsonb_build_object('before', o.value, 'after', n.value))
        FROM jsonb_each(to_jsonb(v)) n JOIN jsonb_each(to_jsonb(v_was)) o USING (key)
       WHERE p_id IS NOT NULL AND n.value IS DISTINCT FROM o.value AND n.key NOT IN ('updated_at', 'updated_by', 'revision')), '{}'::jsonb));
  RETURN public.issue_4383_push_row(v);
END $$;
REVOKE ALL ON FUNCTION public.admin_push_save_v1(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_push_save_v1(uuid, integer, jsonb) TO authenticated;

-- The Admin page that is open today keeps saving through this one. It shows no email switch, so its
-- new pushes are not emailed.
CREATE OR REPLACE FUNCTION public.issue_4383_push_save(
  p_id uuid, p_title text, p_body text, p_audience text, p_explorer_target text, p_host_target text,
  p_scheduled_for timestamptz, p_timezone text, p_revision integer)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.admin_push_save_v1(p_id, p_revision, jsonb_build_object('title', p_title, 'body', p_body, 'audience', p_audience,
    'explorer_target', COALESCE(p_explorer_target, 'explore'), 'host_target', COALESCE(p_host_target, 'community'),
    'scheduled_for', p_scheduled_for, 'timezone', p_timezone)
    || CASE WHEN p_id IS NULL THEN '{"also_email": false}'::jsonb ELSE '{}'::jsonb END)
$$;

-- Leave out everyone it has not reached. What already arrived cannot be taken back.
CREATE FUNCTION public.push_leave_out_v1(p_campaign_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.notification_outbox o SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = 'push_stopped'
   WHERE o.payload->>'campaign_id' = p_campaign_id::text AND o.status IN ('pending', 'retry_wait');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.push_leave_out_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.admin_push_stop_v1(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.admin_push_campaigns%ROWTYPE; v_n integer;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v FROM public.admin_push_campaigns WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v.status <> 'sent' OR v.campaign_id IS NULL THEN RAISE EXCEPTION 'not_sending' USING ERRCODE = 'PT409'; END IF;
  v_n := public.push_leave_out_v1(v.campaign_id);
  IF v_n = 0 THEN RAISE EXCEPTION 'not_sending' USING ERRCODE = 'PT409'; END IF;
  UPDATE public.admin_push_campaigns SET stopped_at = now(), updated_by = auth.uid(), updated_at = now(), revision = revision + 1
   WHERE id = p_id RETURNING * INTO v;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (auth.uid(), 'stop_push', 'admin_push_campaign', p_id, jsonb_build_object('left_out', v_n));
  RETURN public.issue_4383_push_row(v) || jsonb_build_object('left_out', v_n);
END $$;
REVOKE ALL ON FUNCTION public.admin_push_stop_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_push_stop_v1(uuid) TO authenticated;

-- Nothing publishes an announcement any more --------------------------------------------------------

DO $retire$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.community_upsert_announcement(uuid, text, text)', 'public.community_publish_announcement(uuid)',
    'public.issue_3720_admin_upsert_announcement(uuid, text, text, text, uuid)',
    'public.issue_4383_announcement_schedule(uuid, timestamptz, text)', 'public.issue_4383_announcement_unschedule(uuid)']::regprocedure[]
  LOOP
    -- The same name, arguments, answer type and access: a page that is still open gets a clear reason.
    EXECUTE regexp_replace(pg_get_functiondef(f), 'AS \$function\$.*$', $body$AS $function$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  RAISE EXCEPTION 'announcements_retired' USING ERRCODE = '22023';
END;
$function$$body$);
  END LOOP;
END $retire$;

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.issue_4383_fire_push_internal(uuid)',
$was$SELECT DISTINCT btm.user_id, 'business.mingla_update'::text AS category_key, v_host_link AS deep_link$was$,
$new$SELECT DISTINCT btm.user_id, 'business.mingla_update'::text AS category_key, public.push_host_link_v1(v_host_link, btm.user_id) AS deep_link$new$),
    (2, 'public.issue_4383_fire_push_internal(uuid)',
$was$      jsonb_build_object(
        'campaign_id', v_campaign.id,
        'push_id', p_push_id,
        'title', btrim(v_push.title),
        'body', btrim(v_push.body),
        'deep_link', p.deep_link
      ),$was$,
$new$      jsonb_build_object('campaign_id', v_campaign.id) || private.push_payload_v1(v_push, p.deep_link)
        || CASE WHEN v_push.also_email AND p.category_key = 'business.mingla_update' THEN '{"also_email": true}'::jsonb ELSE '{}'::jsonb END,$new$),
    (3, 'public.issue_4383_fire_push_internal(uuid)',
$was$(v_used + p.n) / 12)$was$,
$new$(v_used + p.n) / private.push_pace_v1())$new$),
    (4, 'public.issue_4383_push_test_to_me(uuid)',
$was$  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
$was$,
$new$  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.audience <> 'explorers' AND public.push_host_link_v1(public.issue_4383_push_deep_link('host', v_row.host_target), v_uid) IS NULL THEN
    RAISE EXCEPTION 'test_needs_a_brand' USING ERRCODE = '22023';
  END IF;
$new$),
    (5, 'public.issue_4383_push_test_to_me(uuid)',
$was$public.issue_4383_push_deep_link('host', v_row.host_target) AS deep_link$was$,
$new$public.push_host_link_v1(public.issue_4383_push_deep_link('host', v_row.host_target), v_uid) AS deep_link$new$),
    (6, 'public.issue_4383_push_test_to_me(uuid)',
$was$jsonb_build_object('push_id', p_id, 'test', true, 'title', btrim(v_row.title), 'body', btrim(v_row.body), 'deep_link', a.deep_link),$was$,
$new$jsonb_build_object('test', true) || private.push_payload_v1(v_row, a.deep_link),$new$),
    (7, 'public.issue_3720_admin_retry_announcement(uuid)',
$was$(v_used + f.n) / 12)$was$,
$new$(v_used + f.n) / private.push_pace_v1())$new$),
    (8, 'public.issue_3720_admin_retry_announcement(uuid)',
$was$    FROM failed f WHERE o.id=f.id;
$was$,
$new$    FROM failed f WHERE o.id=f.id;
    GET DIAGNOSTICS v_count=ROW_COUNT;
    UPDATE public.admin_push_campaigns SET retried_at=now() WHERE campaign_id=p_campaign_id AND v_count>0;
$new$),
    (9, 'public.issue_3720_admin_retry_announcement(uuid)',
$was$AND status='failed';
  END IF;
  GET DIAGNOSTICS v_count=ROW_COUNT;$was$,
$new$AND status='failed';
    GET DIAGNOSTICS v_count=ROW_COUNT;
  END IF;$new$),
    (10, 'public.issue_3720_notification_denial_reason(uuid,text,text,text)',
$was$    'business.community_announcement',
$was$,
$new$    'business.community_announcement',
    'business.mingla_update',
    'mingla_updates',
$new$),
    (11, 'public.issue_4383_fire_due_communications()',
$was$  -- Announcements: the same publish path as Publish now. A failure goes back
  -- to draft with its reason, so it is never retried silently every minute.
  FOR r IN
    SELECT id, COALESCE(scheduled_by, author_user_id) AS actor FROM public.community_announcements
    WHERE status = 'scheduled' AND scheduled_at <= now()
    ORDER BY scheduled_at, id
    LIMIT 20
    FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      v := public.issue_4383_publish_announcement_internal(r.id, r.actor);
      v_ann_sent := v_ann_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 300);
      UPDATE public.community_announcements
      SET status = 'draft', scheduled_at = NULL, schedule_error = v_err, schedule_failed_at = now(), updated_at = now()
      WHERE id = r.id;
      INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
      VALUES (NULL, 'fail_scheduled_announcement', 'community_announcement', r.id, jsonb_build_object('error', v_err));
      v_ann_failed := v_ann_failed + 1;
    END;
  END LOOP;

$was$,
$new$  -- Someone a stopped push was being sent to at that moment, and it failed: they are left out too.
  -- A retry after the stop is meant, so it is left alone.
  PERFORM public.push_leave_out_v1(p.campaign_id) FROM public.admin_push_campaigns p
   WHERE p.stopped_at > now() - interval '1 hour' AND (p.retried_at IS NULL OR p.retried_at < p.stopped_at);

$new$),
    (12, 'public.issue_4383_fire_due_communications()',
$was$  v_ann_sent integer := 0;
  v_ann_failed integer := 0;
$was$,
$new$$new$),
    (13, 'public.issue_4383_fire_due_communications()',
$was$    'announcements_published', v_ann_sent, 'announcements_failed', v_ann_failed,
$was$,
$new$$new$),
    (14, 'public.issue_4383_push_send_now(uuid,integer)',
$was$RAISE EXCEPTION 'already_sending'$was$,
$new$RAISE EXCEPTION '%', private.push_closed_v1(v_row)$new$),
    (15, 'public.issue_4383_push_cancel(uuid)',
$was$RAISE EXCEPTION 'already_sending'$was$,
$new$RAISE EXCEPTION '%', (SELECT private.push_closed_v1(p) FROM public.admin_push_campaigns p WHERE p.id = p_id)$new$)
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#4931: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    v_def := replace(v_def, e.was, e.new);
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE v_def;
      v_def := NULL;
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_4931_edit();
DROP FUNCTION pg_temp.issue_4931_edit();

DROP FUNCTION public.issue_4383_publish_announcement_internal(uuid, uuid);

-- 2. The published announcements, as sent pushes ----------------------------------------------------

INSERT INTO public.admin_push_campaigns (title, body, audience, importance, todo, also_email, host_target, status, timezone,
  campaign_id, audience_count, created_by, updated_by, fired_at, created_at, updated_at, announcement_id)
SELECT a.title, a.body_md, 'hosts', 'news', NULLIF(btrim(a.action_line), ''), true, 'community', 'sent', COALESCE(a.scheduled_timezone, 'UTC'),
       c.id, c.audience_count, a.author_user_id, a.author_user_id, a.published_at, a.created_at, a.updated_at, a.id
  FROM public.community_announcements a
  LEFT JOIN public.community_notification_campaigns c ON c.kind = 'announcement' AND c.source_id = a.id
 WHERE a.status = 'published';
-- One that was never published becomes a draft push.
INSERT INTO public.admin_push_campaigns (title, body, audience, todo, also_email, status, created_by, updated_by, created_at, updated_at, announcement_id)
SELECT a.title, a.body_md, 'hosts', NULLIF(btrim(a.action_line), ''), true, 'draft', a.author_user_id, a.author_user_id, a.created_at, a.updated_at, a.id
  FROM public.community_announcements a WHERE a.status = 'draft';

-- The rows hosts already have join the one row "From Mingla". No phone refetches for this.
DO $backfill$
BEGIN
  PERFORM set_config('mingla.notifications_broadcast', 'off', true);
  UPDATE public.notifications SET stack = 'mingla_news'
   WHERE type IN ('business.community_announcement', 'business.mingla_update') AND stack IS NULL;
  PERFORM set_config('mingla.notifications_broadcast', '', true);
END $backfill$;

-- 3. Email ------------------------------------------------------------------------------------------

UPDATE public.notification_categories SET default_channels = ARRAY['inapp', 'push', 'email'] WHERE key = 'business.mingla_update';
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled, updated_at)
SELECT p.user_id, 'business.mingla_update', p.channel, p.enabled, p.updated_at FROM public.notification_channel_prefs p
 WHERE p.category_key = 'business.community_announcement' AND p.channel = 'email'
ON CONFLICT (user_id, category_key, channel) DO NOTHING;

CREATE OR REPLACE FUNCTION public.community_set_email_pref(p_enabled boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'enabled_required' USING ERRCODE = '22023'; END IF;
  -- Older apps read the first, the server and newer apps the second.
  INSERT INTO public.notification_channel_prefs AS p (user_id, category_key, channel, enabled, updated_at)
  SELECT auth.uid(), k, 'email', p_enabled, now() FROM unnest(ARRAY['business.community_announcement', 'business.mingla_update']) k
  ON CONFLICT (user_id, category_key, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();
END $$;

COMMIT;
