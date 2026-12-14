-- #4847 M25 (P9, Seth's walkthrough 11 Dec): stages edited from the Pipeline board, and Messages names
-- a host's reply as a reply.
--
-- 1. crm_stage_set_proof(pipeline, stage, rule, reason): what proves a move into a stage, changed by a
--    person with a reason, saved as a version (action 'proof') and in the audit log, like the other S35
--    edits (crm_stage_add, crm_stage_rename, crm_stage_move, crm_stage_retire). An automatic stage (Live),
--    a legacy stage, a state (Lost, Stopped) and the Locals stages keep their rule: the server refuses.
-- 2. crm_stage_versions.action gains 'proof'; crm_stage_restore puts a version's proof rules back too, and
--    works again: in M2 its UPDATE named the snapshot rows `e`, like its loop variable, so every Restore failed
--    with "column reference e is ambiguous".
-- 3. team_inbox: a Work board alert told through crm_4847_alert_notify (M10: a WhatsApp reply, a missed
--    WhatsApp call, an A lead, a task) carries 'crm' {alert_kind, verb, title, record_id, record_name,
--    pipeline}, so Messages shows "Harmattan Night Market replied on WhatsApp" instead of "A teammate
--    mentioned you". Additive: the Host app reads the same keys as before.
--
-- 4. Review (S41) suggests a stage only when its own, non-empty proof rule is met by the card's evidence:
--    a stage with no rule, or one that reuses an earlier stage's rule (a stage added later from the board),
--    is never the suggestion; a person can still pick it with Another stage.
--
-- Rollback: restore crm_4847_review_suggest from 20290114184847_issue_4847_m18_review_queue.sql; DROP FUNCTION public.crm_stage_set_proof(text, text, text, text); restore team_inbox from
-- 20281130014571_issue_4571_w1_people_and_goals.sql and crm_stage_restore from
-- 20290114034847_issue_4847_m2_stages_table.sql; put the old action CHECK back once no 'proof' version exists.
--
-- MINGLA-INVARIANT: I-CRM-STAGE-EDITS-NEED-A-PERSON-AND-REASON | issue #4847 | crm_stage_set_proof (crm_4847_person, crm_4847_reason) / issue_4847_p9_stage_proof_inbox.implementor.pg17.test.sql
-- MINGLA-INVARIANT: I-CRM-AUTO-STAGE-KEEPS-ITS-PROOF | issue #4847 | crm_stage_set_proof refuses is_auto, legacy, state, derived / same test
-- MINGLA-INVARIANT: I-CRM-REVIEW-SUGGESTS-OWN-PROOF-ONLY | issue #4847 | crm_4847_review_suggest skips no-rule and reused-rule stages / same test
-- MINGLA-INVARIANT: I-INBOX-NAMES-CARD-ALERTS | issue #4847 | team_inbox 'crm' key for crm_record alert rows / same test

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Versions know a proof change
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_stage_versions DROP CONSTRAINT crm_stage_versions_action_check;
ALTER TABLE public.crm_stage_versions ADD CONSTRAINT crm_stage_versions_action_check
  CHECK (action IN ('seed','add','rename','move','retire','restore','proof'));

-- ---------------------------------------------------------------------------
-- 2. crm_stage_set_proof
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_stage_set_proof(p_pipeline text, p_id text, p_proof_rule text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_old public.crm_stages; v_rule text := COALESCE(NULLIF(btrim(COALESCE(p_proof_rule, '')), ''), 'none'); v_ver bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_stage_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  IF v_rule NOT IN ('none','first_touch','linked_demo','demo_held','demo_outcome_yes','brand_on_sale','first_paid_order','agreement_signed') THEN
    RAISE EXCEPTION 'invalid_proof: Pick one of the proof rules shown.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_stages:' || p_pipeline, 0));
  SELECT * INTO v_old FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_old.status = 'retired' THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s.', COALESCE(p_id, 'nothing'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  IF v_old.kind <> 'stage' OR v_old.is_auto OR v_old.status = 'legacy' THEN
    RAISE EXCEPTION '%', format('stage_fixed: %s keeps its rule. It can be renamed only.', v_old.label) USING ERRCODE = '22023';
  END IF;
  IF v_old.proof_rule = v_rule THEN
    RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'proof_rule', v_rule, 'changed', false,
                              'stages', public.crm_4847_stages_json(p_pipeline));
  END IF;
  UPDATE public.crm_stages SET proof_rule = v_rule WHERE pipeline = p_pipeline AND id = p_id;
  v_ver := public.crm_4847_stage_version(p_pipeline, 'proof', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_proof', 'crm_stage', p_pipeline || ':' || p_id,
    jsonb_build_object('before', v_old.proof_rule, 'after', v_rule, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'proof_rule', v_rule, 'changed', true, 'version_id', v_ver,
                            'stages', public.crm_4847_stages_json(p_pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_set_proof(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_set_proof(text, text, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. crm_stage_restore puts proof rules back too
-- ---------------------------------------------------------------------------
-- Copied from 20290114034847_issue_4847_m2_stages_table.sql (section 6); #4847 M25: proof_rule restored.
CREATE OR REPLACE FUNCTION public.crm_stage_restore(p_version_id bigint, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_snap public.crm_stage_versions; e jsonb; v_ver bigint; v_n bigint;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO v_snap FROM public.crm_stage_versions x WHERE x.id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That version is not here.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_stages:' || v_snap.pipeline, 0));
  FOR e IN SELECT x FROM jsonb_array_elements(v_snap.snapshot) x LOOP
    IF e->>'status' = 'retired' THEN
      SELECT count(*) INTO v_n FROM public.crm_records c WHERE c.pipeline = v_snap.pipeline AND c.stage = e->>'id' AND c.deleted_at IS NULL;
      IF v_n > 0 THEN
        RAISE EXCEPTION '%', format('stage_in_use: %s cards are in %s, so that version cannot be restored. Move them first.', v_n, e->>'label')
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;
  -- Stages added after the version keep existing but go to the end.
  UPDATE public.crm_stages s SET position = -1 - s.position WHERE s.pipeline = v_snap.pipeline AND s.position >= 0;
  -- #4847 M25: the snapshot rows are `x` here. In M2 they were `e`, the loop variable's name too, so every
  -- restore stopped with "column reference e is ambiguous" (found by the P9 suite, RESTORE-1).
  UPDATE public.crm_stages s
     SET label = x->>'label', hint = x->>'hint', status = x->>'status', retired_at = (x->>'retired_at')::timestamptz,
         retired_by = x->>'retired_by', position = (x->>'position')::integer,
         -- #4847 M25: a version's proof rule comes back with it (a pre-M25 snapshot always holds one).
         proof_rule = COALESCE(x->>'proof_rule', s.proof_rule)
    FROM jsonb_array_elements(v_snap.snapshot) x
   WHERE s.pipeline = v_snap.pipeline AND s.id = x->>'id';
  UPDATE public.crm_stages s SET position = 1000 + (-1 - s.position) WHERE s.pipeline = v_snap.pipeline AND s.position < 0 AND s.status <> 'retired';
  v_ver := public.crm_4847_stage_version(v_snap.pipeline, 'restore', v.actor_email, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.stage_restore', 'crm_pipeline', v_snap.pipeline,
    jsonb_build_object('restored_version_id', p_version_id, 'version_id', v_ver), v_reason);
  RETURN jsonb_build_object('pipeline', v_snap.pipeline, 'version_id', v_ver, 'stages', public.crm_4847_stages_json(v_snap.pipeline));
END;
$$;
REVOKE ALL ON FUNCTION public.crm_stage_restore(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_stage_restore(bigint, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. team_inbox: a card alert says what it is
-- ---------------------------------------------------------------------------
-- Copied from 20281130014571_issue_4571_w1_people_and_goals.sql (section 8); #4847 M25: the 'crm' key.
CREATE OR REPLACE FUNCTION public.team_inbox(p_alert_types text[] DEFAULT NULL::text[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me      uuid := auth.uid();
  v_types   text[];
  v_limit   integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
  v_threads uuid[];
  v_names   jsonb;
  v_anon    text := public.ops_name(NULL);
  v_ids     uuid[];
  v_page    jsonb;
  v_alerts  jsonb;
  v_unread_mentions bigint;
  v_unread_updates  bigint;
  v_unread_support  bigint;
BEGIN
  IF NOT public.issue_3720_active_team_member(v_me) THEN
    RAISE EXCEPTION 'team_access_required' USING ERRCODE = '42501';
  END IF;
  v_types := public.team_inbox_alert_types(p_alert_types);
  -- team_chat_can_read(thread) for this caller, once: an open membership and chat staff.
  v_threads := CASE WHEN public.team_chat_staff(v_me)
                    THEN ARRAY(SELECT tmm.thread_id FROM public.team_thread_members tmm
                                WHERE tmm.user_id = v_me AND tmm.left_at IS NULL)
                    ELSE ARRAY[]::uuid[] END;

  -- 1. The page, newest first, before any label (ids only).
  SELECT COALESCE(array_agg(pg.id ORDER BY pg.created_at DESC, pg.id DESC), ARRAY[]::uuid[]) INTO v_ids
    FROM (SELECT tm.id, tm.created_at
            FROM public.team_mentions tm
            LEFT JOIN public.team_messages tmsg ON tm.source_kind = 'team_message' AND tmsg.id = tm.source_id
           WHERE tm.target_user_id = v_me
             AND tm.push
             AND (tm.source_kind <> 'team_message'
                  OR (tmsg.deleted_at IS NULL AND tmsg.thread_id = ANY (v_threads)))
           ORDER BY tm.created_at DESC, tm.id DESC
           LIMIT v_limit) pg;

  -- 2. Labels for the page only.
  SELECT COALESCE(jsonb_object_agg(n.email, n.name), '{}'::jsonb) INTO v_names
    FROM public.ops_names_for(ARRAY(
      SELECT e.actor_email FROM public.team_mentions x
        JOIN public.ops_work_events e ON x.source_kind = 'work_card' AND e.id = x.source_id
       WHERE x.id = ANY (v_ids)
      UNION
      SELECT p.email FROM public.team_mentions x
        JOIN public.ops_work_events e ON x.source_kind = 'work_card' AND e.id = x.source_id
        JOIN public.ops_work_people p ON p.card_id = e.card_id AND p.role IN ('owner', 'watcher')
       WHERE x.id = ANY (v_ids))) n;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', x.id, 'kind', public.team_inbox_kind(x.source_kind, e.action), 'source_kind', x.source_kind,
      'card_id', e.card_id, 'action', e.action,
      'thread_id', tmsg.thread_id, 'message_id', tmsg.id, -- #4255 W1b
      -- #4398 retest (P3): a decision or an ask stands only while it is still open.
      'decision', x.decision AND wc.status IS DISTINCT FROM 'done'
                  AND (x.event_kind IS DISTINCT FROM 'review' OR wc.review_requested_at IS NOT NULL),
      'event_kind', x.event_kind,
      'needs_you', CASE WHEN x.event_kind = 'review' THEN wc.status IS DISTINCT FROM 'done' AND wc.review_requested_at IS NOT NULL
                        WHEN x.event_kind = 'sent_back' THEN wc.status IS DISTINCT FROM 'done' AND wc.review_requested_at IS NULL
                        ELSE false END,
      'card', CASE WHEN wc.id IS NOT NULL THEN jsonb_build_object('number', wc.number, 'title', wc.title, 'status', wc.status,
                 'due_on', wc.due_on, 'closed_at', wc.closed_at, 'column', st.name, 'in_review', wc.review_requested_at IS NOT NULL,
                 -- #4571: every owner and watcher, in the order they were added.
                 'owners', COALESCE((SELECT jsonb_agg(COALESCE(v_names->>u.e, v_anon) ORDER BY u.o) FROM unnest(pp.owner_emails) WITH ORDINALITY u(e, o)), '[]'::jsonb),
                 'watchers', COALESCE((SELECT jsonb_agg(COALESCE(v_names->>u.e, v_anon) ORDER BY u.o) FROM unnest(pp.watcher_emails) WITH ORDINALITY u(e, o)), '[]'::jsonb),
                 'owner_emails', COALESCE(to_jsonb(pp.owner_emails), '[]'::jsonb),
                 'watcher_emails', COALESCE(to_jsonb(pp.watcher_emails), '[]'::jsonb),
                 -- #4571 TEMPORARY: read by Host app builds before the next store floor; remove after it (owner, watcher, owner_email, watcher_email).
                 'owner', CASE WHEN pp.owner_email IS NULL THEN v_anon ELSE v_names->>pp.owner_email END,
                 'watcher', CASE WHEN pp.watcher_email IS NULL THEN v_anon ELSE v_names->>pp.watcher_email END,
                 'owner_email', pp.owner_email,
                 'watcher_email', pp.watcher_email,
                 'parent', CASE WHEN par.id IS NOT NULL THEN jsonb_build_object('number', par.number, 'title', par.title) END) END,
      'actor_name', COALESCE(
                      CASE WHEN x.source_kind = 'work_due' THEN 'Mingla' END, -- #4255 rework F
                      CASE WHEN e.id IS NOT NULL THEN (v_names->>e.actor_email)
                             || CASE e.via WHEN 'claude' THEN '''s Claude' WHEN 'codex' THEN '''s Codex'
                                           WHEN 'system' THEN ' (Mingla)' ELSE '' END END,
                      public.crm_display_name(lower(btrim(u.email))),
                      'A teammate'),
      -- #4847 M25: a Work board alert (a reply, a missed call, an A lead, a task) says what it is:
      -- its kind, channel and title, and the card it is about. Mentions and work updates carry null.
      'crm', CASE WHEN al.id IS NOT NULL THEN jsonb_build_object(
                'alert_kind', al.kind, 'verb', al.meta->>'verb', 'title', al.title,
                'record_id', al.record_id, 'record_name', cr.name, 'pipeline', al.pipeline) END,
      'body_excerpt', x.body_excerpt, 'deep_link', x.deep_link,
      'created_at', x.created_at, 'read_at', x.read_at) ORDER BY o.ord), '[]'::jsonb)
    INTO v_page
    FROM unnest(v_ids) WITH ORDINALITY o(id, ord)
    JOIN public.team_mentions x ON x.id = o.id
    LEFT JOIN public.team_messages tmsg ON x.source_kind = 'team_message' AND tmsg.id = x.source_id
    LEFT JOIN public.ops_work_events e ON x.source_kind = 'work_card' AND e.id = x.source_id
    LEFT JOIN public.ops_work_cards wc ON wc.id = e.card_id
    LEFT JOIN public.ops_work_statuses st ON st.id = wc.status_id
    LEFT JOIN public.ops_work_cards par ON par.id = wc.parent_id
    LEFT JOIN LATERAL (SELECT min(p.email) FILTER (WHERE p.role = 'owner') AS owner_email,
                              min(p.email) FILTER (WHERE p.role = 'watcher') AS watcher_email,
                              array_agg(p.email ORDER BY p.added_at, p.email) FILTER (WHERE p.role = 'owner') AS owner_emails,  -- #4571
                              array_agg(p.email ORDER BY p.added_at, p.email) FILTER (WHERE p.role = 'watcher') AS watcher_emails
                         FROM public.ops_work_people p WHERE p.card_id = wc.id) pp ON true
    LEFT JOIN public.crm_alerts al ON x.source_kind = 'crm_record' AND x.event_kind = 'alert' AND al.id = x.source_id  -- #4847 M25
    LEFT JOIN public.crm_records cr ON cr.id = al.record_id                                                              -- #4847 M25
    LEFT JOIN auth.users u ON u.id = x.actor_user_id;

  -- 3. Unread counts over unread rows only.
  SELECT count(*) FILTER (WHERE public.team_inbox_kind(tm.source_kind, e.action) = 'mention'),
         count(*) FILTER (WHERE public.team_inbox_kind(tm.source_kind, e.action) = 'work_update')
    INTO v_unread_mentions, v_unread_updates
    FROM public.team_mentions tm
    LEFT JOIN public.ops_work_events e ON tm.source_kind = 'work_card' AND e.id = tm.source_id
    LEFT JOIN public.team_messages tmsg ON tm.source_kind = 'team_message' AND tmsg.id = tm.source_id
   WHERE tm.target_user_id = v_me
     AND tm.push
     AND tm.read_at IS NULL
     AND (tm.source_kind <> 'team_message'
          OR (tmsg.deleted_at IS NULL AND tmsg.thread_id = ANY (v_threads)));

  -- 4. Alerts: the page first, then the ticket check for those rows only.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', x.id, 'type', x.type, 'title', x.title, 'body', x.body, 'deep_link', x.deep_link,
      'data', x.data, 'created_at', x.created_at, 'read_at', x.read_at,
      'ticket_resolved', public.team_inbox_ticket_resolved(x.data)) ORDER BY x.created_at DESC, x.id DESC), '[]'::jsonb)
    INTO v_alerts
    FROM (SELECT n.id, n.type, n.title, n.body, n.deep_link, n.data, n.created_at, n.read_at
            FROM public.notifications n
           WHERE n.user_id = v_me AND n.type = ANY (v_types)
             AND n.deleted_at IS NULL AND n.in_app_suppressed_at IS NULL
           ORDER BY n.created_at DESC, n.id DESC
           LIMIT v_limit) x;
  SELECT count(*) INTO v_unread_support
    FROM public.notifications n
   WHERE n.user_id = v_me AND n.type = ANY (v_types)
     AND n.deleted_at IS NULL AND n.in_app_suppressed_at IS NULL
     AND n.read_at IS NULL
     AND NOT public.team_inbox_ticket_resolved(n.data);

  RETURN jsonb_build_object(
    'mentions', v_page,
    'alerts', v_alerts,
    'unread', jsonb_build_object('mentions', v_unread_mentions, 'work_updates', v_unread_updates, 'support', v_unread_support));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Review suggests a stage only on its own proof
-- ---------------------------------------------------------------------------
-- Copied from 20290114184847_issue_4847_m18_review_queue.sql (section 3); #4847 M25: no-rule and reused-rule
-- stages are never the suggestion.
CREATE OR REPLACE FUNCTION public.crm_4847_review_suggest(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_records; x public.crm_record_pipelines; s public.crm_stages; v_legacy public.crm_stages;
        v_opts jsonb := '[]'::jsonb; v_ok boolean; v_missing text; v_sug public.crm_stages; v_base public.crm_stages;
        v_rule text; v_proof text; v_old text;
BEGIN
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record;
  SELECT * INTO x FROM public.crm_record_pipelines y WHERE y.record_id = p_record AND y.pipeline = p_pipeline;
  v_old := COALESCE(x.legacy_stage, x.stage);
  SELECT * INTO v_legacy FROM public.crm_stages t WHERE t.pipeline = p_pipeline AND t.id = v_old;
  FOR s IN SELECT t.* FROM public.crm_stages t
            WHERE t.pipeline = p_pipeline AND t.status = 'active' AND t.kind IN ('stage','state')
            ORDER BY t.position, t.id LOOP
    v_missing := NULL;
    IF s.kind = 'stage' THEN
      v_missing := public.crm_stage_proof_missing(p_record, p_pipeline, NULL, s.id);
      -- The demo rule for Demo booked and Live (home Hosts cards): what the stage write itself checks.
      IF v_missing IS NULL AND p_pipeline = 'hosts' AND r.pipeline = 'hosts' AND s.id IN ('meeting','onboarded','live')
         AND s.id IS DISTINCT FROM r.stage AND NOT public.crm_demo_stage_allowed(p_record, s.id) THEN
        v_missing := 'linked_demo';
      END IF;
      IF v_base.id IS NULL THEN v_base := s; END IF;
    END IF;
    v_ok := v_missing IS NULL;
    v_opts := v_opts || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', s.id, 'label', s.label, 'kind', s.kind, 'ok', v_ok, 'proof_rule', s.proof_rule,
      'needs', CASE WHEN NOT v_ok THEN public.crm_4847_proof_words(v_missing) END, 'needs_rule', v_missing)));
  END LOOP;

  IF v_legacy.kind = 'state' THEN
    v_sug := v_legacy; v_rule := 'reason';
    v_proof := format('it was %s before; %s stays %s', v_legacy.label, v_legacy.label, v_legacy.label);
  ELSE
    -- #4847 M25: the furthest stage with a real proof of ITS OWN that this card's evidence meets. A stage
    -- with no rule is never suggested, and a stage that reuses an earlier stage's rule proves nothing new,
    -- so it is never suggested either (a stage added later from the board cannot pull every card to it);
    -- a person can still pick either with Another stage. With every rule distinct this is the same answer
    -- as before (one paid order is First sale, not Selling: Selling reuses First sale's rule).
    SELECT t.* INTO v_sug FROM public.crm_stages t
     WHERE t.pipeline = p_pipeline AND t.status = 'active' AND t.kind = 'stage' AND t.proof_rule NOT IN ('none','reason')
       AND NOT EXISTS (SELECT 1 FROM public.crm_stages u WHERE u.pipeline = p_pipeline AND u.status = 'active' AND u.kind = 'stage'
                         AND u.proof_rule = t.proof_rule AND u.position < t.position)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_opts) o WHERE o->>'id' = t.id AND (o->>'ok')::boolean)
     ORDER BY t.position DESC, t.id LIMIT 1;
    IF v_sug.id IS NOT NULL THEN
      v_rule := v_sug.proof_rule;
      v_proof := public.crm_4847_review_proof_text(p_record, v_rule);
    ELSE
      v_sug := v_base; v_rule := NULL; v_proof := NULL;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'stage', v_sug.id, 'label', v_sug.label, 'proof_rule', v_rule, 'proof', v_proof,
    'old_stage', v_old, 'old_label', COALESCE(v_legacy.label, v_old), 'options', v_opts);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_suggest(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_suggest(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Self-check
-- ---------------------------------------------------------------------------
DO $check$
BEGIN
  IF has_function_privilege('anon', 'public.crm_stage_set_proof(text, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'issue 4847 M25 self-check: anon can call crm_stage_set_proof';
  END IF;
  IF position('''crm''' IN pg_get_functiondef('public.team_inbox(text[], integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'issue 4847 M25 self-check: team_inbox lacks the crm key';
  END IF;
END
$check$;

COMMIT;
