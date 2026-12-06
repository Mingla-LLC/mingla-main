-- Issue #4794: a logged sent message closes its waiting draft, and "Copy and
-- mark sent" reuses a message that is already logged instead of logging it twice.
--
-- INVARIANT team-draft-one-touch | gate team_draft_link_logged_touch + team_drafts_sent_activity_once | test supabase/migrations/__tests__/issue_4794_logged_touch_closes_draft.implementor.pg17.test.sql
--
-- One matching rule (team_draft_match_touch, conditions M1-M8 of the spec on
-- #4794) is used by the trigger, by mark-sent and by the backfill:
--   M1 the draft is waiting; M2 same record; M3 an outbound touch; M4 same
--   channel; M5 same owner (actor_email; an agent logs as its person); M6 the
--   touch happened at or after the draft was made (occurred_at); M7 no other
--   draft already holds the touch; M8 the person has not declined the touch
--   (Undo on a matched draft, review amendment R-1).
-- message_ref and thread_ref play no part (the 25 historical duplicates had no
-- shared reference).
--
-- Lock order everywhere is record -> draft: crm_record_log holds the record
-- when the trigger runs; mark-sent and Undo now lock the record first.
--
-- ROLLBACK (by hand, in one transaction):
--   DROP TRIGGER team_draft_link_logged_touch ON public.crm_activity;
--   DROP FUNCTION public.team_draft_link_logged_touch();
--   DROP FUNCTION public.team_draft_link_existing(uuid, public.crm_activity, text, text);
--   DROP FUNCTION public.team_draft_match_touch(public.team_drafts, public.crm_activity);
--   restore team_draft_mark_sent from 20271016003802_issue_3802_wave4_drafts.sql:521
--   restore team_draft_unsend from 20271231204134_issue_4134_pt409_application_conflicts.sql:10920
--   DROP INDEX public.team_drafts_sent_activity_once;
--   restore team_drafts_state_fields_check from 20271016003802_issue_3802_wave4_drafts.sql:68
--   ALTER TABLE public.team_drafts DROP CONSTRAINT team_drafts_sent_link_check,
--     DROP COLUMN sent_link, DROP COLUMN declined_activity_ids;
-- (Drafts linked as 'matched' stay sent after a rollback; their touch is kept.)

BEGIN;

-- 1. How a sent draft got its touch, and touches the person said were not it.
ALTER TABLE public.team_drafts ADD COLUMN sent_link text;
ALTER TABLE public.team_drafts ADD COLUMN declined_activity_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
COMMENT ON COLUMN public.team_drafts.sent_link IS
  'Issue #4794. created: mark-sent wrote the touch. matched: an already logged touch was linked. NULL unless sent.';
COMMENT ON COLUMN public.team_drafts.declined_activity_ids IS
  'Issue #4794 (R-1). Touches unlinked from this draft by Undo; never linked to it again.';

-- Every existing sent draft wrote its own touch.
UPDATE public.team_drafts SET sent_link = 'created' WHERE state = 'sent';

ALTER TABLE public.team_drafts DROP CONSTRAINT team_drafts_state_fields_check;
ALTER TABLE public.team_drafts ADD CONSTRAINT team_drafts_sent_link_check
  CHECK (sent_link IS NULL OR sent_link IN ('created','matched'));
ALTER TABLE public.team_drafts ADD CONSTRAINT team_drafts_state_fields_check CHECK (
    (state = 'waiting' AND sent_at IS NULL AND sent_activity_id IS NULL AND sent_move_activity_id IS NULL AND sent_link IS NULL
                       AND discarded_at IS NULL AND discarded_by IS NULL AND discarded_via IS NULL)
    OR
    (state = 'sent' AND sent_at IS NOT NULL AND sent_activity_id IS NOT NULL AND sent_link IS NOT NULL AND sent_link IN ('created','matched')
                    AND (sent_link = 'created' OR sent_move_activity_id IS NULL)
                    AND discarded_at IS NULL AND discarded_by IS NULL AND discarded_via IS NULL)
    OR
    (state = 'discarded' AND sent_at IS NULL AND sent_activity_id IS NULL AND sent_move_activity_id IS NULL AND sent_link IS NULL
                         AND discarded_at IS NOT NULL AND discarded_by IS NOT NULL));

-- 2. One touch closes at most one draft (gate for INVARIANT team-draft-one-touch).
CREATE UNIQUE INDEX team_drafts_sent_activity_once
  ON public.team_drafts (sent_activity_id) WHERE sent_activity_id IS NOT NULL;

-- 3. The one matching rule.
CREATE FUNCTION public.team_draft_match_touch(p_draft public.team_drafts, p_touch public.crm_activity) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(
        p_draft.state = 'waiting'                                    -- M1
    AND p_touch.record_id = p_draft.record_id                        -- M2
    AND p_touch.kind = 'touch' AND p_touch.direction = 'outbound'    -- M3
    AND p_touch.channel = p_draft.channel                            -- M4
    AND p_touch.actor_email = p_draft.owner_email                    -- M5
    AND p_touch.occurred_at >= p_draft.created_at                    -- M6
    AND NOT EXISTS (SELECT 1 FROM public.team_drafts x                -- M7
                     WHERE x.sent_activity_id = p_touch.id AND x.id <> p_draft.id)
    AND p_touch.id <> ALL (p_draft.declined_activity_ids)            -- M8
  , false)
$$;
REVOKE EXECUTE ON FUNCTION public.team_draft_match_touch(public.team_drafts, public.crm_activity) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_draft_match_touch(public.team_drafts, public.crm_activity) TO service_role;
COMMENT ON FUNCTION public.team_draft_match_touch(public.team_drafts, public.crm_activity) IS
  'Issue #4794. True when this touch is the sending of this waiting draft (M1-M8). The one definition; the trigger, mark-sent and the backfill all use it.';

-- 4. Link one waiting draft (already locked by the caller) to an existing touch.
CREATE FUNCTION public.team_draft_link_existing(p_draft_id uuid, p_touch public.crm_activity, p_actor text, p_via text)
RETURNS public.team_drafts
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE d public.team_drafts;
BEGIN
  UPDATE public.team_drafts
     SET state = 'sent', sent_at = clock_timestamp(), sent_activity_id = p_touch.id, sent_move_activity_id = NULL,
         sent_link = 'matched', updated_at = clock_timestamp()
   WHERE id = p_draft_id AND state = 'waiting'
  RETURNING * INTO d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'try_again: That draft changed, so nothing was linked. Refresh and try again.' USING ERRCODE = 'PT409';
  END IF;
  PERFORM public.crm_audit(p_actor, 'draft.sent', 'team_draft', d.id::text,
    jsonb_build_object('record_id', d.record_id, 'channel', d.channel, 'state', d.state, 'via', p_via,
                       'link', 'matched', 'activity_id', p_touch.id));
  RETURN d;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.team_draft_link_existing(uuid, public.crm_activity, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_draft_link_existing(uuid, public.crm_activity, text, text) TO service_role;

-- 5. A logged outbound touch closes the oldest matching waiting draft.
-- Skipped while mark-sent writes its own touch (it links its own draft).
-- Errors are not swallowed: an unexpected failure rolls the log back.
CREATE FUNCTION public.team_draft_link_logged_touch() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE d public.team_drafts;
BEGIN
  IF COALESCE(current_setting('mingla.team_draft_marking', true), '') <> '' THEN
    RETURN NULL;
  END IF;
  SELECT x.* INTO d FROM public.team_drafts x
   WHERE x.record_id = NEW.record_id AND x.state = 'waiting'
     AND public.team_draft_match_touch(x, NEW)
   ORDER BY x.created_at, x.id
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    PERFORM public.team_draft_link_existing(d.id, NEW, NEW.actor_email, NEW.via);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.team_draft_link_logged_touch() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.team_draft_link_logged_touch() IS
  'Issue #4794. AFTER INSERT on crm_activity (outbound touches): links the oldest matching waiting draft. Gate for INVARIANT team-draft-one-touch.';

CREATE TRIGGER team_draft_link_logged_touch AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch' AND NEW.direction = 'outbound')
  EXECUTE FUNCTION public.team_draft_link_logged_touch();

-- 6. Mark sent: link a touch that is already logged, else write one as before.
-- From 20271016003802_issue_3802_wave4_drafts.sql:521. #4794: record -> draft
-- lock order; an already logged touch is linked (sent_link 'matched', no new
-- touch, no stage move); otherwise unchanged and sent_link 'created'.
CREATE OR REPLACE FUNCTION public.team_draft_mark_sent(p_id uuid,p_sent_body text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; d public.team_drafts; r public.crm_records; a public.crm_activity; body_ text; log_ jsonb; move_ jsonb;
  first_ text; second_ text; attempt_ integer; moved_ text; rec_id uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_send: Only a person can mark a draft as sent. Tell your person it is waiting in Drafts to send.' USING ERRCODE='42501'; END IF;
  SELECT x.record_id INTO rec_id FROM public.team_drafts x WHERE x.id=p_id AND x.owner_email=v.actor_email;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That draft is not here.' USING ERRCODE='P0002'; END IF;
  -- Record first, then the draft (the order crm_record_log and the trigger use).
  SELECT * INTO r FROM public.crm_records x WHERE x.id=rec_id FOR UPDATE;
  SELECT * INTO d FROM public.team_drafts x WHERE x.id=p_id AND x.owner_email=v.actor_email FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That draft is not here.' USING ERRCODE='P0002'; END IF;
  IF d.state='sent' THEN RETURN jsonb_build_object('draft',to_jsonb(d)-ARRAY['owner_email','request_key']::text[],'changed',false,'record',(SELECT public.crm_record_json(x) FROM public.crm_records x WHERE x.id=d.record_id)); END IF;
  IF d.state='discarded' THEN RAISE EXCEPTION 'draft_discarded: Restore this draft before marking it sent.' USING ERRCODE='22023'; END IF;
  body_ := normalize(btrim(COALESCE(p_sent_body,'')),NFC);
  IF char_length(body_) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'invalid_body: A draft message must be 1 to 4,000 characters.' USING ERRCODE='22023'; END IF;
  IF r.id IS NULL OR r.deleted_at IS NOT NULL OR r.id<>d.record_id THEN RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE='P0002'; END IF;

  -- #4794: the email may already be logged (by the person or their agent).
  SELECT x.* INTO a FROM public.crm_activity x
   WHERE x.record_id=d.record_id AND public.team_draft_match_touch(d, x)
   ORDER BY x.occurred_at, x.id
   LIMIT 1;
  IF FOUND THEN
    UPDATE public.team_drafts SET body=body_, edited_by_person_at=CASE WHEN body_ IS DISTINCT FROM d.body THEN COALESCE(edited_by_person_at,clock_timestamp()) ELSE edited_by_person_at END
     WHERE id=d.id;
    d := public.team_draft_link_existing(d.id, a, v.actor_email, NULL);
    RETURN jsonb_build_object('draft',to_jsonb(d)-ARRAY['owner_email','request_key']::text[],'record',public.crm_record_json(r),'moved_to',NULL,'changed',true,'linked_existing',true);
  END IF;

  attempt_ := d.send_attempt+1;
  -- The trigger skips this one touch; this draft links it below.
  PERFORM pg_catalog.set_config('mingla.team_draft_marking', d.id::text, true);
  log_ := public.crm_record_log(d.record_id,jsonb_strip_nulls(jsonb_build_object('kind','touch','channel',d.channel,'direction','outbound','body',body_,'message_ref',d.thread_ref)),
    'draft_'||replace(d.id::text,'-','')||'_a'||attempt_);
  PERFORM pg_catalog.set_config('mingla.team_draft_marking', '', true);
  SELECT x->>'id' INTO first_ FROM jsonb_array_elements(public.crm_pipeline_def(r.pipeline)->'stages') WITH ORDINALITY z(x,n) WHERE n=1;
  SELECT x->>'id' INTO second_ FROM jsonb_array_elements(public.crm_pipeline_def(r.pipeline)->'stages') WITH ORDINALITY z(x,n) WHERE n=2;
  IF r.stage=first_ THEN
    move_ := public.crm_record_move_stage(d.record_id,second_,NULL,first_);
    moved_ := move_->'record'->>'stage';
  END IF;
  UPDATE public.team_drafts SET body=body_, edited_by_person_at=CASE WHEN body_ IS DISTINCT FROM d.body THEN COALESCE(edited_by_person_at,clock_timestamp()) ELSE edited_by_person_at END,
    state='sent',sent_at=clock_timestamp(),sent_activity_id=(log_#>>'{activity,id}')::uuid,sent_move_activity_id=(move_#>>'{activity_id}')::uuid,
    sent_link='created',send_attempt=attempt_,updated_at=clock_timestamp()
   WHERE id=d.id RETURNING * INTO d;
  PERFORM public.crm_audit(v.actor_email,'draft.sent','team_draft',d.id::text,jsonb_build_object('record_id',d.record_id,'channel',d.channel,'state',d.state,'via',NULL,'link','created'));
  RETURN jsonb_build_object('draft',to_jsonb(d)-ARRAY['owner_email','request_key']::text[],'record',COALESCE(move_->'record',log_->'record'),'moved_to',moved_,'changed',true,'linked_existing',false);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.team_draft_mark_sent(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_draft_mark_sent(uuid,text) TO authenticated, service_role;

-- 7. Undo: a matched draft is only unlinked (the touch is someone's real log).
-- From 20271231204134_issue_4134_pt409_application_conflicts.sql:10920. #4794:
-- record -> draft lock order; 'matched' unlinks, keeps the touch and declines
-- it for this draft (R-1); 'created' is unchanged.
CREATE OR REPLACE FUNCTION public.team_draft_unsend(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; d public.team_drafts; a public.crm_activity; undo_ jsonb; stage_ok boolean:=true; stage_words text; rec_id uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN RAISE EXCEPTION 'people_send: Only a person can Undo the Mingla record.' USING ERRCODE='42501'; END IF;
  SELECT x.record_id INTO rec_id FROM public.team_drafts x WHERE x.id=p_id AND x.owner_email=v.actor_email;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That draft is not here.' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM public.crm_records x WHERE x.id=rec_id FOR UPDATE;
  SELECT * INTO d FROM public.team_drafts x WHERE x.id=p_id AND x.owner_email=v.actor_email FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That draft is not here.' USING ERRCODE='P0002'; END IF;
  IF d.state<>'sent' OR d.sent_at<=statement_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION 'undo_expired: The Mingla record can no longer be undone.' USING ERRCODE='22023'; END IF;
  IF d.sent_link='matched' THEN
    UPDATE public.team_drafts SET state='waiting',sent_at=NULL,sent_activity_id=NULL,sent_move_activity_id=NULL,sent_link=NULL,
      declined_activity_ids=CASE WHEN d.sent_activity_id=ANY(declined_activity_ids) THEN declined_activity_ids ELSE declined_activity_ids||d.sent_activity_id END,
      updated_at=clock_timestamp()
     WHERE id=d.id RETURNING * INTO d;
    PERFORM public.crm_audit(v.actor_email,'draft.unsend','team_draft',d.id::text,jsonb_build_object('record_id',d.record_id,'channel',d.channel,'state',d.state,'via',NULL,'stage_undone',true,'link','matched'));
    RETURN jsonb_build_object('draft',to_jsonb(d)-ARRAY['owner_email','request_key']::text[],'changed',true,'stage_undone',true,'link','matched');
  END IF;
  IF d.sent_move_activity_id IS NOT NULL THEN
    BEGIN undo_:=public.crm_record_undo_stage_move(d.sent_move_activity_id);
    EXCEPTION WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN stage_ok:=false; stage_words:=regexp_replace(SQLERRM,'^[a-z_]+: ',''); END;
  END IF;
  SELECT * INTO a FROM public.crm_activity x WHERE x.id=d.sent_activity_id FOR UPDATE;
  IF NOT FOUND OR a.record_id<>d.record_id OR a.kind<>'touch' OR a.direction<>'outbound' OR a.actor_email IS DISTINCT FROM v.actor_email OR a.via IS NOT NULL THEN
    RAISE EXCEPTION 'try_again: The recorded touch changed, so nothing was undone. Refresh and try again.' USING ERRCODE='PT409';
  END IF;
  DELETE FROM public.crm_activity x WHERE x.id=a.id;
  UPDATE public.team_drafts SET state='waiting',sent_at=NULL,sent_activity_id=NULL,sent_move_activity_id=NULL,sent_link=NULL,updated_at=clock_timestamp()
   WHERE id=d.id RETURNING * INTO d;
  PERFORM public.crm_audit(v.actor_email,'draft.unsend','team_draft',d.id::text,jsonb_build_object('record_id',d.record_id,'channel',d.channel,'state',d.state,'via',NULL,'stage_undone',stage_ok,'link','created'));
  RETURN jsonb_strip_nulls(jsonb_build_object('draft',to_jsonb(d)-ARRAY['owner_email','request_key']::text[],'changed',true,'stage_undone',stage_ok,'stage_note',stage_words));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.team_draft_unsend(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_draft_unsend(uuid) TO authenticated, service_role;

-- 8. Backfill: each still-waiting draft takes its earliest unused match, oldest
-- draft first (expected 0 rows on 6 Dec 2026: no waiting drafts).
DO $backfill$
DECLARE d public.team_drafts; a public.crm_activity; n integer := 0;
BEGIN
  FOR d IN SELECT x.* FROM public.team_drafts x WHERE x.state = 'waiting' ORDER BY x.created_at, x.id FOR UPDATE LOOP
    SELECT y.* INTO a FROM public.crm_activity y
     WHERE y.record_id = d.record_id AND public.team_draft_match_touch(d, y)
     ORDER BY y.occurred_at, y.id LIMIT 1;
    IF FOUND THEN
      PERFORM public.team_draft_link_existing(d.id, a, a.actor_email, a.via);
      n := n + 1;
    END IF;
  END LOOP;
  RAISE NOTICE '#4794 backfill: % waiting draft(s) linked to an already logged touch', n;
END;
$backfill$;

COMMIT;
