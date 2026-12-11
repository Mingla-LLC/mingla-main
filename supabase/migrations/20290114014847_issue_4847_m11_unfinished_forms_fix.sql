-- Issue #4847 M11 (P0): the unfinished-forms sweep stops failing (Spec 2/8 §2.10, Spec 4/8 M11).
--
-- Root cause (F-1, proven on production 10 Dec 2026): with no routing owner,
-- forms_session_make_card made a Work card owned by one hard-coded person with
-- ZERO watchers. The card-people rule (ops_4571_card_people_check) is a
-- DEFERRABLE INITIALLY DEFERRED constraint trigger, so it fired at COMMIT,
-- outside the sweep's per-session EXCEPTION block, and rolled the whole cron
-- transaction back every 5 minutes (2,717 failed runs, 40 sessions stuck open).
--
-- This migration:
--   1. form_sessions gains last_error; outcome gains 'failed' and 'card_found'.
--   2. crm_records gains source_detail (jsonb) and the source list is widened
--      (D-1: winback, booking, ad, free_tool, unfinished_form, outreach,
--      host_app, scheduler), in the CHECK and in crm_vocab(). This is the M3
--      source widening, moved here because the fix needs 'unfinished_form'.
--   3. forms_session_make_card: the session becomes a Hosts (or Creators, for a
--      creator form) PIPELINE card at New lead (prospect), source
--      'unfinished_form', never a Work card. Owner: the form's routing owner
--      when that person is on the team, otherwise nobody (Up for grabs). There
--      is no hard-coded person anywhere in this path.
--      [TRANSITIONAL] The follow-up is the card's next_action + due_on until
--      P2 (M5 rotation, M10 crm_alerts / Next up) replaces this function again
--      to pick the rotation's next person and add a Next up item. Exit
--      condition: the P2 migration of #4847 that creates crm_alerts.
--   4. forms_sessions_sweep: each session runs in its own sub-transaction that
--      ends with SET CONSTRAINTS ALL IMMEDIATE, so a deferred check fails INSIDE
--      the block and is caught. A failure marks that session outcome='failed'
--      with last_error and the loop continues. Email-only sessions (a name and
--      a valid email, no phone) are now eligible.
--   5. forms_session_finish: a submit also notes the pipeline card the session
--      made and clears the follow-up it set.
--   6. forms_session_badge: 'failed' and 'card_found'.
--
-- The 40 stuck open sessions are handled by the first good run (no back-fill).
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_sweep.implementor.pg17.test.sql):
--   MINGLA-INVARIANT: forms-sweep-never-blocks-on-one-session | #4847 | the per-session block ends with SET CONSTRAINTS ALL IMMEDIATE
--   MINGLA-INVARIANT: forms-unfinished-no-default-person | #4847 | forms_session_make_card has no literal person address
--
-- Probe (read-only, run before and after apply):
--   select j.jobname, d.status, count(*) from cron.job j join cron.job_run_details d using (jobid)
--    where j.jobname='forms-sessions-sweep' and d.start_time > now()-interval '1 hour' group by 1,2;
--   select count(*) from public.form_sessions
--    where status='open' and last_activity_at < now()-interval '30 minutes' and not coalesce(is_test,false);
--   Before: failed on every run, 40. After (within 10 minutes): succeeded, 0.
--
-- ROLLBACK (manual): restore forms_session_make_card, forms_sessions_sweep,
-- forms_session_finish and forms_session_badge from
-- 20281217004238_issue_4238_unfinished_forms.sql and crm_vocab from
-- 20270820003802_issue_3802_wave1_crm_pipelines.sql; then
--   ALTER TABLE public.form_sessions DROP CONSTRAINT form_sessions_outcome_check,
--     ADD CONSTRAINT form_sessions_outcome_check CHECK (outcome IS NULL OR outcome IN
--     ('card_made','attached_to_card','noted_existing','no_contact','test')), DROP COLUMN last_error;
--   ALTER TABLE public.crm_records DROP CONSTRAINT crm_records_source_check,
--     ADD CONSTRAINT crm_records_source_check CHECK (source IS NULL OR source IN
--     ('place_pool','instagram','tiktok','referral','event','inbound')), DROP COLUMN source_detail;
-- (Both reverse steps fail while rows hold the new values; clear those first.)

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. form_sessions
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_sessions
  ADD COLUMN last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 500);
ALTER TABLE public.form_sessions DROP CONSTRAINT form_sessions_outcome_check;
ALTER TABLE public.form_sessions ADD CONSTRAINT form_sessions_outcome_check CHECK (outcome IS NULL OR outcome IN
  ('card_made','attached_to_card','noted_existing','card_found','no_contact','test','failed'));
COMMENT ON COLUMN public.form_sessions.last_error IS
  '#4847: why the sweep could not handle this session (outcome = failed). Error text only, never contact details.';

-- ---------------------------------------------------------------------------
-- 2. Sources (D-1) and source_detail
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_records
  ADD COLUMN source_detail jsonb CHECK (source_detail IS NULL OR (jsonb_typeof(source_detail) = 'object' AND octet_length(source_detail::text) <= 4096));
ALTER TABLE public.crm_records DROP CONSTRAINT crm_records_source_check;
ALTER TABLE public.crm_records ADD CONSTRAINT crm_records_source_check CHECK (source IS NULL OR source IN
  ('place_pool','instagram','tiktok','referral','event','inbound',
   'winback','booking','ad','free_tool','unfinished_form','outreach','host_app','scheduler'));
COMMENT ON COLUMN public.crm_records.source_detail IS
  '#4847: where the card came from in detail (form key, utm, ad id). Set by the system paths, never by a client.';

-- Copied from 20270820003802_issue_3802_wave1_crm_pipelines.sql; #4847 adds eight sources.
CREATE OR REPLACE FUNCTION public.crm_vocab() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT $j${
    "channels": [
      {"id": "email",        "label": "Email"},
      {"id": "whatsapp",     "label": "WhatsApp"},
      {"id": "instagram_dm", "label": "Instagram DM"},
      {"id": "tiktok_dm",    "label": "TikTok DM"},
      {"id": "phone",        "label": "Phone"},
      {"id": "in_person",    "label": "In person"}
    ],
    "sources": [
      {"id": "place_pool",      "label": "Mingla place pool"},
      {"id": "instagram",       "label": "Instagram"},
      {"id": "tiktok",          "label": "TikTok"},
      {"id": "referral",        "label": "Referral"},
      {"id": "event",           "label": "Event"},
      {"id": "inbound",         "label": "Inbound"},
      {"id": "winback",         "label": "Win-back"},
      {"id": "booking",         "label": "Booking"},
      {"id": "ad",              "label": "Ad"},
      {"id": "free_tool",       "label": "Free tool"},
      {"id": "unfinished_form", "label": "Unfinished form"},
      {"id": "outreach",        "label": "Outreach"},
      {"id": "host_app",        "label": "Host app"},
      {"id": "scheduler",       "label": "Scheduler"}
    ],
    "reply_classes": [
      {"id": "interested",    "label": "Interested"},
      {"id": "question",      "label": "Question"},
      {"id": "not_now",       "label": "Not now"},
      {"id": "wrong_contact", "label": "Wrong contact"}
    ],
    "agreements": [
      {"id": "none",   "label": "None"},
      {"id": "sent",   "label": "Sent"},
      {"id": "signed", "label": "Signed"}
    ]
  }$j$::jsonb
$$;
REVOKE EXECUTE ON FUNCTION public.crm_vocab() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_vocab() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The pipeline card (replaces the Work card). Copied from
--    20281217004238_issue_4238_unfinished_forms.sql:415; #4847 edits marked.
--    Returns the pipeline record id (it returned a Work card id before).
-- ---------------------------------------------------------------------------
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
  v_due date;
  v_idents jsonb := '[]'::jsonb;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_name text;
  v_next text;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- #4847: idempotent on the pipeline card.
  IF s.crm_record_id IS NOT NULL AND s.outcome IN ('card_made', 'card_found') THEN RETURN s.crm_record_id; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  v_pipeline := CASE WHEN f.audience = 'creator' THEN 'creators' ELSE 'hosts' END;

  -- Owner: the form's routing owner (a person, or the next in its round
  -- robin). #4847: otherwise NOBODY (Up for grabs), and only a team member.
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    v_pick := lower(btrim(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    INSERT INTO public.form_owner_rotation (form_id, owner_email)
    SELECT s.form_id, lower(btrim(e)) FROM jsonb_array_elements_text(v_owner->'emails') e
    ON CONFLICT DO NOTHING;
    SELECT r.owner_email INTO v_pick FROM public.form_owner_rotation r
     WHERE r.form_id = s.form_id
       AND r.owner_email IN (SELECT lower(btrim(e)) FROM jsonb_array_elements_text(v_owner->'emails') e)
     ORDER BY r.last_assigned_at NULLS FIRST, r.owner_email
     LIMIT 1 FOR UPDATE;
    UPDATE public.form_owner_rotation SET last_assigned_at = clock_timestamp()
     WHERE form_id = s.form_id AND owner_email = v_pick;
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

  -- Within two office hours: today, or tomorrow when the UTC day is nearly over.
  v_due := public.ops_today(NULL) + CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') >= 20 THEN 1 ELSE 0 END;
  v_next := CASE WHEN s.phone_e164 IS NOT NULL
                 THEN format('WhatsApp them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count)
                 ELSE format('Email them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count) END;

  IF s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', s.phone_e164));
  END IF;
  IF s.email IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'email', 'value', s.email));
  END IF;
  v_fields := jsonb_build_object(
    'name', s.name,
    'source', 'unfinished_form',
    'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
    'contact', COALESCE(s.email, s.phone_e164),
    'next_action', left(v_next, 200),
    'due_on', v_due::text,
    'owners', CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END,
    'identifiers', v_idents);
  v_res := public.crm_record_create_core(v_pipeline, v_fields, 'system@usemingla.com', 'system');
  IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
    -- Another person with the same name is already on the pipeline (the
    -- contact details did not match): keep them apart with the contact detail.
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
    UPDATE public.form_sessions SET crm_record_id = v_rec, card_made_at = now(), outcome = 'card_made', last_error = NULL
     WHERE id = s.id;
    RETURN v_rec;
  END IF;

  -- The same contact detail reached the pipeline between the sweep's match
  -- and this add: note it on that card.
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
REVOKE ALL ON FUNCTION public.forms_session_make_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_make_card(uuid) TO service_role;
COMMENT ON FUNCTION public.forms_session_make_card(uuid) IS
  '#4847: an unfinished session becomes a Hosts (or Creators) pipeline card at New lead, source unfinished_form. Owner: the form''s routing owner when on the team, else nobody (Up for grabs). Never a Work card, never a hard-coded person.';

-- ---------------------------------------------------------------------------
-- 4. The sweep. Copied from 20281217004238_issue_4238_unfinished_forms.sql:507;
--    #4847 edits marked.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forms_sessions_sweep() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_idents jsonb;
  v_hits jsonb;
  v_rec uuid;
  v_card uuid;
  v_err text;
  v_kind text;
  v_expired integer := 0;
  v_marked integer := 0;
  v_cards integer := 0;
  v_noted integer := 0;
  v_attached integer := 0;
  v_failed integer := 0;
  v_deleted integer := 0;
BEGIN
  -- A session on a form that is no longer live, or whose switch is now off, expires.
  WITH x AS (
    UPDATE public.form_sessions fs SET status = 'expired', unfinished_at = COALESCE(fs.unfinished_at, now())
      FROM public.forms fm LEFT JOIN public.form_versions v ON v.id = fm.live_version_id
     WHERE fs.form_id = fm.id AND fs.status = 'open' AND fs.last_activity_at < now() - interval '30 minutes'
       AND (fm.status <> 'live' OR v.definition->'capture'->'unfinished' IS DISTINCT FROM 'true'::jsonb)
    RETURNING 1)
  SELECT count(*) INTO v_expired FROM x;

  FOR s IN
    SELECT * FROM public.form_sessions x
     WHERE x.status = 'open' AND x.last_activity_at < now() - interval '30 minutes'
     ORDER BY x.last_activity_at, x.id
     LIMIT 200
     FOR UPDATE SKIP LOCKED
  LOOP
    v_marked := v_marked + 1;
    -- #4847: one sub-transaction per session. SET CONSTRAINTS ALL IMMEDIATE at
    -- the end of the block makes every deferred check this session queued
    -- fire HERE, where the handler below catches it, instead of at COMMIT
    -- where it rolled back the whole run (F-1).
    v_kind := NULL;
    BEGIN
      UPDATE public.form_sessions SET status = 'unfinished', unfinished_at = now() WHERE id = s.id;
      IF s.is_test THEN
        UPDATE public.form_sessions SET outcome = 'test' WHERE id = s.id;
      -- #4847: a name plus a phone OR an email is enough (email-only is eligible).
      ELSIF s.name IS NULL OR (s.phone_e164 IS NULL AND s.email IS NULL) THEN
        UPDATE public.form_sessions SET outcome = 'no_contact' WHERE id = s.id;
      ELSE
        SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;

        -- Already on the Hosts pipeline (or Creators, for a creator form): a note, no card.
        v_idents := '[]'::jsonb;
        IF s.phone_e164 IS NOT NULL THEN
          v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', s.phone_e164,
                                                     'value_key', public.crm_ident_key('phone', s.phone_e164));
        END IF;
        IF s.email IS NOT NULL THEN
          v_idents := v_idents || jsonb_build_object('kind', 'email', 'value', s.email, 'value_key', public.crm_ident_key('email', s.email));
        END IF;
        v_rec := NULL;
        BEGIN
          v_hits := public.crm_identifier_matches('hosts', v_idents, NULL);
          IF jsonb_array_length(v_hits) = 0 AND f.audience = 'creator' THEN
            v_hits := public.crm_identifier_matches('creators', v_idents, NULL);
          END IF;
          v_rec := NULLIF(v_hits->0->'record'->>'id', '')::uuid;
        EXCEPTION WHEN others THEN
          RAISE WARNING '[forms_sessions_sweep] crm match failed session=% sqlstate=%', s.id, SQLSTATE;
          v_rec := NULL;
        END;

        -- One card per person per form: a legacy open Work card from an
        -- earlier session of this form takes this one as a note.
        v_card := NULL;
        IF v_rec IS NULL THEN
          SELECT o.work_card_id INTO v_card
            FROM public.form_sessions o JOIN public.ops_work_cards w ON w.id = o.work_card_id
           WHERE o.form_id = s.form_id AND o.id <> s.id AND w.status <> 'done' AND w.archived_at IS NULL
             AND ((s.phone_e164 IS NOT NULL AND o.phone_e164 = s.phone_e164) OR (s.email IS NOT NULL AND o.email = s.email))
           ORDER BY o.card_made_at DESC NULLS LAST
           LIMIT 1;
        END IF;

        IF v_rec IS NOT NULL THEN
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
          VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
                  left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
                  now(), now());
          UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'noted_existing' WHERE id = s.id;
          v_kind := 'noted';
        ELSIF v_card IS NOT NULL THEN
          PERFORM public.ops_card_event(v_card, 'system@usemingla.com', 'system', 'note',
            format('Started the form again on %s and stopped at step %s of %s.', s.page_path, s.answered_count, s.field_count),
            NULL, NULL, NULL, NULL);
          UPDATE public.form_sessions SET work_card_id = v_card, outcome = 'attached_to_card' WHERE id = s.id;
          v_kind := 'attached';
        ELSE
          PERFORM public.forms_session_make_card(s.id);
          v_kind := 'card';
        END IF;
      END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
      -- Counted only once the session's block has passed its deferred checks.
      v_noted := v_noted + (v_kind IS NOT DISTINCT FROM 'noted')::int;
      v_attached := v_attached + (v_kind IS NOT DISTINCT FROM 'attached')::int;
      v_cards := v_cards + (v_kind IS NOT DISTINCT FROM 'card')::int;
    EXCEPTION WHEN others THEN
      -- #4847: this session only. Error text, never the person's details.
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      UPDATE public.form_sessions
         SET status = 'unfinished', unfinished_at = COALESCE(unfinished_at, now()), outcome = 'failed',
             last_error = left(format('%s: %s', SQLSTATE, v_err), 500)
       WHERE id = s.id;
      v_failed := v_failed + 1;
      RAISE WARNING '[forms_sessions_sweep] session failed session=% sqlstate=%', s.id, SQLSTATE;
    END;
  END LOOP;

  -- Retention. #4847: a session that made a pipeline card is kept 90 days.
  WITH d AS (
    DELETE FROM public.form_sessions fs
     WHERE (fs.status IN ('unfinished','expired') AND fs.submission_id IS NULL AND fs.work_card_id IS NULL
            AND fs.outcome IS DISTINCT FROM 'card_made' AND fs.created_at < now() - interval '30 days')
        OR (fs.status IN ('unfinished','expired') AND fs.submission_id IS NULL AND fs.work_card_id IS NULL
            AND fs.outcome = 'card_made' AND fs.created_at < now() - interval '90 days')
        OR (fs.status = 'finished' AND fs.finished_at < now() - interval '90 days')
        OR (fs.status IN ('unfinished','expired') AND fs.work_card_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = fs.work_card_id
                         AND w.status = 'done' AND w.closed_at < now() - interval '30 days'))
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM d;

  RETURN jsonb_build_object('expired', v_expired, 'unfinished', v_marked, 'cards', v_cards, 'noted', v_noted,
                            'attached', v_attached, 'failed', v_failed, 'deleted', v_deleted);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_sessions_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_sessions_sweep() TO service_role;
COMMENT ON FUNCTION public.forms_sessions_sweep() IS
  '#4847: every 5 minutes. Open sessions quiet for 30 minutes become unfinished; one with a name and a phone or an email gets a note on a matching pipeline card, or joins a legacy open Work card for this form, or becomes one new pipeline card at New lead. Each session runs in its own block ending in SET CONSTRAINTS ALL IMMEDIATE, so one bad session is marked failed and never blocks the run. Then retention.';

-- ---------------------------------------------------------------------------
-- 5. Finishing. Copied from 20281217004238_issue_4238_unfinished_forms.sql:358;
--    #4847: a session's pipeline card gets a note and loses the follow-up the
--    sweep set (only while it is still that follow-up).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forms_session_finish(p_key uuid, p_submission_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sub public.form_submissions;
  v_n integer := 0;
  r record;
  v_body text := format('Finished the form at %s UTC.', to_char(now() AT TIME ZONE 'UTC', 'FMDD Mon YYYY HH24:MI'));
BEGIN
  SELECT * INTO v_sub FROM public.form_submissions s WHERE s.id = p_submission_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR r IN
    UPDATE public.form_sessions s SET
      status = 'finished', submission_id = v_sub.id, finished_at = now(), last_activity_at = now(),
      came_back = s.came_back OR s.status = 'unfinished' OR s.session_key <> p_key
     WHERE s.form_id = v_sub.form_id AND s.status IN ('open','unfinished','expired')
       AND (s.session_key = p_key
            OR (s.created_at > now() - interval '7 days'
                AND ((v_sub.phone_e164 IS NOT NULL AND s.phone_e164 = v_sub.phone_e164) OR s.email = v_sub.email)))
    RETURNING s.work_card_id, s.crm_record_id, s.outcome
  LOOP
    v_n := v_n + 1;
    IF r.work_card_id IS NOT NULL THEN
      PERFORM public.forms_session_close_card(r.work_card_id, v_body);
    END IF;
    IF r.crm_record_id IS NOT NULL AND r.outcome = 'card_made' THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (r.crm_record_id, 'note', 'forms@usemingla.com', 'system', v_body, now(), now());
      UPDATE public.crm_records c SET next_action = NULL, due_on = NULL, updated_by = 'system@usemingla.com', updated_at = now()
       WHERE c.id = r.crm_record_id AND c.next_action LIKE '% them: they stopped the % form at step %';
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_finish(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_finish(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The Admin badge. Copied from 20281217004238_issue_4238_unfinished_forms.sql:629.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forms_session_badge(s public.form_sessions) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN s.status = 'finished' THEN 'finished'
    WHEN s.outcome IN ('card_made','attached_to_card') THEN 'card_made'
    WHEN s.outcome IN ('noted_existing','card_found') THEN 'noted_existing'
    WHEN s.outcome = 'failed' THEN 'failed'
    WHEN s.status = 'open' THEN 'in_progress'
    WHEN s.status = 'expired' THEN 'expired'
    WHEN s.name IS NULL OR (s.phone_e164 IS NULL AND s.email IS NULL) THEN 'no_number'
    ELSE 'unfinished' END
$$;
REVOKE ALL ON FUNCTION public.forms_session_badge(public.form_sessions) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_session_badge(public.form_sessions) TO authenticated, service_role;

COMMIT;
