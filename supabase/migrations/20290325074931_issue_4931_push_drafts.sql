-- #4931: three additions for pushes the team writes.
--
--   1. admin_push_test_v1 sends the words on the screen to the person writing them, without saving anything.
--   2. admin_push_draft_delete_v1 deletes a draft and puts it back. A deleted draft is kept 30 days.
--   3. admin_push_schedule_v1 says how many people a push that is going out still has to reach, and
--      push_ready tells Admin that all three exist.
--
-- Saving and testing check a push with the same function, so they can never disagree about the words.
--
-- Down path: drop admin_push_test_v1 and admin_push_draft_delete_v1; delete admin_push_campaigns rows with
-- deleted_at; put back admin_push_save_v1, issue_4383_push_send_now, _push_cancel, _push_list and
-- _push_test_to_me as 20290325044931 left them and admin_push_schedule_v1 from 20290325054931; drop
-- private.push_valid_v1. The column can stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.admin_push_campaigns ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT admin_push_campaigns_deleted_check CHECK (deleted_at IS NULL OR status = 'draft');

-- The words and places a push may have, trimmed. Everything admin_push_save_v1 checked, moved here.
CREATE FUNCTION private.push_valid_v1(v public.admin_push_campaigns)
RETURNS public.admin_push_campaigns LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  v.title := btrim(COALESCE(v.title, '')); v.body := btrim(COALESCE(v.body, ''));
  v.todo := NULLIF(btrim(v.todo), ''); v.button := NULLIF(btrim(v.button), '');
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
  RETURN v;
END $$;

-- Queue a push to one person as a test, at most once a minute per app whatever its words are.
CREATE FUNCTION private.push_test_queue_v1(p public.admin_push_campaigns, p_user uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_host_link text := public.push_host_link_v1(public.issue_4383_push_deep_link('host', p.host_target), p_user);
  v_count integer;
BEGIN
  IF p.audience <> 'explorers' AND v_host_link IS NULL THEN RAISE EXCEPTION 'test_needs_a_brand' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.notification_outbox (category_key, user_id, payload, idempotency_key, status)
  SELECT a.kind, p_user, private.push_payload_v1(p, a.link) || jsonb_build_object('test', true, 'title', 'Test: ' || p.title),
         'test:' || a.kind || ':' || p_user || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'), 'pending'
    FROM (VALUES ('business.mingla_update', v_host_link, p.audience <> 'explorers'),
                 ('mingla_updates', public.issue_4383_push_deep_link('explorer', p.explorer_target), p.audience <> 'hosts')) a(kind, link, wanted)
   WHERE a.wanted
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN RAISE EXCEPTION 'test_rate_limited' USING ERRCODE = 'P0001'; END IF;
  RETURN jsonb_build_object('queued', v_count);
END $$;

CREATE FUNCTION public.admin_push_test_v1(p_push jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.admin_push_campaigns%ROWTYPE;
BEGIN
  PERFORM private.admin_push_only_v1();
  IF jsonb_typeof(p_push) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_push) k WHERE k NOT IN
      ('title', 'body', 'audience', 'importance', 'todo', 'button', 'explorer_target', 'host_target')) THEN
    RAISE EXCEPTION 'invalid_push' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v := jsonb_populate_record(v, p_push);
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid_push' USING ERRCODE = '22023';
  END;
  v.also_email := false;
  RETURN private.push_test_queue_v1(private.push_valid_v1(v), auth.uid());
END $$;

CREATE OR REPLACE FUNCTION public.issue_4383_push_test_to_me(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.admin_push_campaigns%ROWTYPE;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT * INTO v FROM public.admin_push_campaigns WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN private.push_test_queue_v1(v, auth.uid());
END $$;

CREATE FUNCTION public.admin_push_draft_delete_v1(p_id uuid, p_deleted boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.admin_push_campaigns%ROWTYPE;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT * INTO v FROM public.admin_push_campaigns WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF COALESCE(p_deleted, true) = (v.deleted_at IS NOT NULL) THEN RETURN public.issue_4383_push_row(v); END IF;
  IF v.status <> 'draft' THEN RAISE EXCEPTION 'not_a_draft' USING ERRCODE = 'PT409'; END IF;
  -- The draft itself is untouched, revision included, so an undo gives back exactly what was there.
  UPDATE public.admin_push_campaigns SET deleted_at = CASE WHEN v.deleted_at IS NULL THEN now() END WHERE id = p_id;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (auth.uid(), CASE WHEN v.deleted_at IS NULL THEN 'delete_push' ELSE 'restore_push' END, 'admin_push_campaign', p_id, jsonb_build_object('title', v.title));
  RETURN public.issue_4383_push_row(v);
END $$;

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.admin_push_save_v1(uuid,integer,jsonb)',
$was$FROM public.admin_push_campaigns WHERE id = p_id FOR UPDATE;$was$,
$new$FROM public.admin_push_campaigns WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;$new$),
    (2, 'public.admin_push_save_v1(uuid,integer,jsonb)',
$was$  v.title := btrim(COALESCE(v.title, '')); v.body := btrim(COALESCE(v.body, ''));
  v.todo := NULLIF(btrim(v.todo), ''); v.button := NULLIF(btrim(v.button), '');
$was$, $new$  v := private.push_valid_v1(v);
$new$),
    (3, 'public.admin_push_save_v1(uuid,integer,jsonb)',
$was$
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
$was$, $new$$new$),
    (4, 'public.issue_4383_push_send_now(uuid,integer)',
$was$FROM public.admin_push_campaigns WHERE id = p_id FOR UPDATE;$was$,
$new$FROM public.admin_push_campaigns WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;$new$),
    (5, 'public.issue_4383_push_cancel(uuid)',
$was$FROM public.admin_push_campaigns WHERE id = p_id) THEN$was$,
$new$FROM public.admin_push_campaigns WHERE id = p_id AND deleted_at IS NULL) THEN$new$),
    (6, 'public.issue_4383_push_list()',
$was$    WHERE p.status IN ('draft', 'scheduled', 'sending')
$was$,
$new$    WHERE (p.status IN ('draft', 'scheduled', 'sending') AND p.deleted_at IS NULL)
$new$),
    (7, 'public.admin_push_schedule_v1(integer,text)',
$was$SELECT c AS row, c.id, c.title, x.last FROM$was$,
$new$SELECT c AS row, c.id, c.title, x.last, x.n FROM$new$),
    (8, 'public.admin_push_schedule_v1(integer,text)',
$was$'people', (p.row).audience_count, 'waits_for', NULL, 'late', false));$was$,
$new$'people', (p.row).audience_count, 'waits_for', NULL, 'late', false, 'waiting', p.n));$new$),
    (9, 'public.admin_push_schedule_v1(integer,text)',
$was$'waits_for', CASE WHEN v_late THEN v_before END, 'late', v_late));$was$,
$new$'waits_for', CASE WHEN v_late THEN v_before END, 'late', v_late, 'waiting', NULL));$new$),
    (10, 'public.admin_push_schedule_v1(integer,text)',
$was$d WHERE d.status = 'draft'),
$was$,
$new$d WHERE d.status = 'draft' AND d.deleted_at IS NULL),
$new$),
    (11, 'public.admin_push_schedule_v1(integer,text)',
$was$    'alerts', v_alerts);$was$,
$new$    'alerts', v_alerts, 'push_ready', true);$new$)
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

REVOKE ALL ON FUNCTION private.push_valid_v1(public.admin_push_campaigns), private.push_test_queue_v1(public.admin_push_campaigns, uuid),
  public.admin_push_test_v1(jsonb), public.admin_push_draft_delete_v1(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_push_test_v1(jsonb), public.admin_push_draft_delete_v1(uuid, boolean) TO authenticated;

COMMIT;
