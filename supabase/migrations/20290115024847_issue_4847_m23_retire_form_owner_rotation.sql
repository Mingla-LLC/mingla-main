-- #4847 M23 (P8): retire form_owner_rotation. Every round robin reads the country's lead rotation.
--
-- M14 moved forms_route_submission (a sent form) to crm_rotation_next and stopped writing
-- form_owner_rotation. One reader was left: forms_session_make_card (an unfinished form's card, M10) still
-- read and wrote it for round-robin forms, so a sent form and an unfinished one from the same form could go
-- to different people, and a paused person still got unfinished cards. Spec 3/8 (M5): "A form set to round
-- robin reads this list (S28.7). form_owner_rotation is retired once forms point here."
--
--   1. forms_session_make_card: round robin reads crm_rotation_next(country, false), the country from the
--      session's phone (phone_country, else +234 / +1); no country: no owner (Up for grabs), as M14 does.
--      Copied from 20290114074847_issue_4847_m10_alerts_next_up_history.sql; only the round-robin branch
--      and the comment change.
--   2. A guard: no function in any schema may still name form_owner_rotation (it aborts the migration).
--   3. DROP TABLE public.form_owner_rotation. It held only "who was picked last" per form (no lead data).
--
-- Probe (Spec 3/8 M5), before: select count(*) from public.form_owner_rotation;  -- the baseline, kept in the
-- release record. After: select to_regclass('public.form_owner_rotation');  -- null
--
-- Rollback: re-create the table from 20280712004452_issue_4452_forms_core.sql (section with
-- CREATE TABLE public.form_owner_rotation, its RLS and grants), then re-run forms_session_make_card from
-- 20290114074847. The rotation pointers are not restored (each form starts its round again).
--
-- MINGLA-INVARIANT: I-FORMS-ROUND-ROBIN-IS-LEAD-ROTATION | issue #4847 | a round-robin form (sent or unfinished)
--   picks its owner from crm_rotation_next; form_owner_rotation no longer exists |
--   supabase/migrations/__tests__/issue_4847_p5_doors_scheduler.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.forms_session_make_card(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_def jsonb;
  v_owner jsonb;
  v_pick text;
  v_pipeline text;
  v_answers text;
  v_due timestamptz;
  v_idents jsonb := '[]'::jsonb;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_name text;
  v_next text;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.crm_record_id IS NOT NULL AND s.outcome IN ('card_made', 'card_found') THEN RETURN s.crm_record_id; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  v_pipeline := CASE WHEN f.audience = 'creator' THEN 'creators' ELSE 'hosts' END;

  -- Owner: the form's routing owner (a person, or the next in its round
  -- robin); otherwise NOBODY (Up for grabs), and only a team member.
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    v_pick := lower(btrim(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' THEN
    -- #4847 M23: round robin reads the country's lead rotation, as forms_route_submission does (M14):
    -- paused people are skipped; no country (no Nigeria or US phone) means no owner, Up for grabs (Q4).
    v_pick := public.crm_rotation_next(CASE WHEN s.phone_country IN ('NG','US') THEN s.phone_country
                                            WHEN s.phone_e164 LIKE '+234%' THEN 'NG'
                                            WHEN s.phone_e164 LIKE '+1%' THEN 'US' END, false);
  END IF;
  IF v_pick IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_pick) THEN
    v_pick := NULL;
  END IF;

  SELECT string_agg(format('- %s: %s', COALESCE(fl->>'label', fl->>'key'),
           CASE jsonb_typeof(s.answers->(fl->>'key'))
             WHEN 'string' THEN s.answers->>(fl->>'key')
             WHEN 'array' THEN (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(s.answers->(fl->>'key')) x)
             WHEN 'object' THEN COALESCE(s.answers->(fl->>'key')->>'label', s.answers->(fl->>'key')->>'url',
                                         s.answers->(fl->>'key')->>'from', (s.answers->(fl->>'key'))::text)
             ELSE s.answers->>(fl->>'key') END), E'\n' ORDER BY o)
    INTO v_answers
    FROM jsonb_array_elements(v_def->'fields') WITH ORDINALITY AS t(fl, o)
   WHERE s.answers ? (fl->>'key');

  -- #4847 M10: due within two hours (it was a date on the card).
  v_due := now() + interval '2 hours';
  v_next := CASE WHEN s.phone_e164 IS NOT NULL
                 THEN format('WhatsApp them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count)
                 ELSE format('Email them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count) END;

  IF s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', s.phone_e164));
  END IF;
  IF s.email IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'email', 'value', s.email));
  END IF;
  -- #4847 M10: no next_action or due_on on the card; the follow-up is a Next up item below.
  v_fields := jsonb_build_object(
    'name', s.name,
    'source', 'unfinished_form',
    'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
    'contact', COALESCE(s.email, s.phone_e164),
    'owners', CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END,
    'identifiers', v_idents);
  v_res := public.crm_record_create_core(v_pipeline, v_fields, 'system@usemingla.com', 'system');
  IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
    v_name := left(format('%s (%s)', s.name, COALESCE(s.phone_e164, s.email)), 160);
    v_res := public.crm_record_create_core(v_pipeline, v_fields || jsonb_build_object('name', v_name), 'system@usemingla.com', 'system');
  END IF;

  IF v_res->>'status' = 'created' THEN
    v_rec := (v_res->'record'->>'id')::uuid;
    UPDATE public.crm_records SET source_detail = jsonb_strip_nulls(jsonb_build_object(
        'form_key', f.key, 'form_session_id', s.id, 'page_path', s.page_path,
        'utm_source', s.utm_source, 'utm_medium', s.utm_medium, 'utm_campaign', s.utm_campaign,
        'utm_content', s.utm_content, 'utm_term', s.utm_term))
     WHERE id = v_rec;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
    VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
            left(format(E'Started the form ''%s'' on %s and stopped at step %s of %s. They have not sent it.\n\nWhat they answered:\n%s',
                        f.name, s.page_path, s.answered_count, s.field_count, COALESCE(v_answers, '- nothing else yet')), 4000),
            now(), now());
    -- #4847 M10: the follow-up, in the owner's Next up (Up for grabs with no owner).
    PERFORM public.crm_4847_alert_raise(v_rec, v_pipeline, 'follow_up', v_next, v_due,
              'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id,
                                                                          'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END));
    UPDATE public.form_sessions SET crm_record_id = v_rec, card_made_at = now(), outcome = 'card_made', last_error = NULL
     WHERE id = s.id;
    RETURN v_rec;
  END IF;

  v_rec := NULLIF(v_res->'existing'->>'id', '')::uuid;
  IF v_rec IS NULL THEN
    RAISE EXCEPTION 'forms_session_make_card: the pipeline did not take the card (%).', COALESCE(v_res->>'status', 'no answer')
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
          left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
          now(), now());
  UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'card_found', last_error = NULL WHERE id = s.id;
  RETURN v_rec;
END;
$$;
COMMENT ON FUNCTION public.forms_session_make_card(uuid) IS
  '#4847: an unfinished session becomes a Hosts (or Creators) pipeline card at New lead, source unfinished_form, with a follow_up Next up item. Owner: the form''s person, or for round robin the country''s lead rotation (M23); else nobody (Up for grabs). Never a Work card, never a hard-coded person.';

DO $guard$
DECLARE v_fn text;
BEGIN
  SELECT p.oid::regprocedure::text INTO v_fn FROM pg_proc p
   WHERE p.prosrc ILIKE '%form_owner_rotation%' LIMIT 1;
  IF v_fn IS NOT NULL THEN
    RAISE EXCEPTION 'M23: % still names form_owner_rotation; point it at crm_rotation_next first.', v_fn;
  END IF;
END
$guard$;

DROP TABLE public.form_owner_rotation;

COMMIT;
