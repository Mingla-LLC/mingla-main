-- Issue #4238: unfinished form sessions (approved by Seth, 30 Nov 2026).
--
-- A usemingla.com form whose live definition has capture.unfinished = true
-- saves the visitor's answers as they type (forms-submit action "save"). A
-- session left for 30 minutes is unfinished; one with a valid name and a valid
-- phone (E.164) becomes ONE Work card for staff to follow up on WhatsApp, or a
-- note on the matching Hosts pipeline card. Nothing is ever sent to the
-- visitor automatically. The eventual submit finishes the session (same
-- idempotency key, or the same phone or email within 7 days) and closes its
-- open Work card.
--
--   1. The contract: capture.unfinished (boolean, default off) is accepted by
--      forms_validate_definition and projected to the public form only when on.
--   2. public.form_sessions (RLS on, service role only).
--   3. forms_session_save(jsonb): the edge function's save (service role).
--   4. forms_session_finish + two triggers: a submit links its session.
--   5. forms_sessions_sweep(): pg_cron every 5 minutes ('forms-sessions-sweep').
--   6. Admin reads: admin_form_sessions, admin_form_session_get,
--      admin_form_session_link_record (forms_can_view; linking needs crm).
--
-- Retention (in the sweep): an unfinished or expired session with no
-- submission and no Work card is deleted 30 days after it started; a session
-- whose Work card is closed is deleted 30 days after the card closed; a
-- finished session is deleted 90 days after it finished (the submission keeps
-- the answers). Raw IP addresses are never stored; ad context keeps only the
-- click ids the submit path keeps, and nothing when ads are off.
--
-- Static SQL only. Every function: SECURITY DEFINER with a fixed search_path
-- and REVOKE ... FROM PUBLIC, anon.
--
-- ROLLBACK (manual):
--   SELECT cron.unschedule('forms-sessions-sweep');
--   DROP TRIGGER IF EXISTS forms_session_finish_on_key ON public.form_submission_keys;
--   DROP TRIGGER IF EXISTS forms_session_finish_on_submission ON public.form_submissions;
--   DROP FUNCTION IF EXISTS public.admin_form_session_link_record(uuid, uuid), public.admin_form_session_get(uuid),
--     public.admin_form_sessions(uuid, text), public.forms_sessions_sweep(), public.forms_session_make_card(uuid),
--     public.forms_session_close_card(uuid, text), public.forms_session_finish_trigger(), public.forms_session_finish(uuid, uuid),
--     public.forms_session_save(jsonb), public.forms_session_badge(public.form_sessions);
--   DROP TABLE IF EXISTS public.form_sessions;
--   DROP FUNCTION public.forms_validate_definition(jsonb);
--   ALTER FUNCTION public.forms_validate_definition_4640(jsonb) RENAME TO forms_validate_definition;
--   Restore site_public_form from 20281208014640_issue_4640_embedded_scheduler.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The contract
-- ---------------------------------------------------------------------------
-- Extend the validator without copying its body (the #4640 pattern): the
-- current function becomes the base and the public name adds one rule.
ALTER FUNCTION public.forms_validate_definition(jsonb) RENAME TO forms_validate_definition_4640;
CREATE FUNCTION public.forms_validate_definition(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v jsonb := public.forms_validate_definition_4640(p);
  v_err jsonb;
  v_cap jsonb;
BEGIN
  v_err := COALESCE(v->'errors', '[]'::jsonb);
  v_cap := CASE WHEN jsonb_typeof(p) = 'object' THEN p->'capture' END;
  IF v_cap IS NOT NULL AND jsonb_typeof(v_cap) <> 'null' THEN
    IF jsonb_typeof(v_cap) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(v_cap) = 'object' THEN v_cap ELSE '{}'::jsonb END) k WHERE k <> 'unfinished')
       OR (v_cap ? 'unfinished' AND jsonb_typeof(v_cap->'unfinished') <> 'boolean') THEN
      v_err := v_err || jsonb_build_object('path', 'capture', 'code', 'bad_capture');
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_validate_definition(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_validate_definition(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_validate_definition(jsonb) IS
  '#4452 rules, the #4640 after-send rules, and #4238 capture.unfinished (a boolean; any other key or type is bad_capture).';

-- The public projection: the #4640 body plus capture, present only when on.
CREATE OR REPLACE FUNCTION public.site_public_form(p_def jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'v', p_def->'v',
    'audience', p_def->'audience',
    'fields', p_def->'fields',
    'design', p_def->'design',
    'own_page', p_def->'own_page',
    'prefill', p_def->'prefill',
    'ads', jsonb_build_object(
      'lead_on', p_def->'ads'->'lead_on',
      'goal', p_def->'ads'->'goal'),
    'after_submit', CASE
      WHEN jsonb_typeof(p_def->'after_submit') = 'object' THEN
        jsonb_strip_nulls(jsonb_build_object(
          'action', p_def->'after_submit'->'action',
          'scheduler_key', CASE WHEN p_def->'after_submit'->>'action' = 'book_call'
            THEN p_def->'after_submit'->'scheduler_key' END,
          'url', CASE WHEN p_def->'after_submit'->>'action' = 'link'
            THEN p_def->'after_submit'->'url' END))
      ELSE NULL
    END,
    'capture', CASE WHEN p_def->'capture'->'unfinished' = 'true'::jsonb
      THEN jsonb_build_object('unfinished', true) END))
$$;
REVOKE ALL ON FUNCTION public.site_public_form(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_public_form(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The table
-- ---------------------------------------------------------------------------
CREATE TABLE public.form_sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id          uuid NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,
  form_version_id  uuid NOT NULL REFERENCES public.form_versions(id) ON DELETE CASCADE,
  -- The renderer's idempotency key, reused by the eventual submit.
  session_key      uuid NOT NULL,
  answers          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object' AND octet_length(answers::text) <= 20480),
  name             text CHECK (name IS NULL OR length(btrim(name)) BETWEEN 2 AND 80),
  email            text CHECK (email IS NULL OR (email = lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' AND length(email) <= 254)),
  phone_e164       text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  phone_country    text CHECK (phone_country IS NULL OR phone_country ~ '^[A-Z]{2}$'),
  last_field       text CHECK (last_field IS NULL OR last_field ~ '^[a-z][a-z0-9_]{1,39}$'),
  answered_count   integer NOT NULL DEFAULT 0 CHECK (answered_count BETWEEN 0 AND 40),
  field_count      integer NOT NULL DEFAULT 0 CHECK (field_count BETWEEN 0 AND 40),
  save_count       integer NOT NULL DEFAULT 1 CHECK (save_count >= 1),
  page_path        text NOT NULL DEFAULT '/' CHECK (page_path ~ '^/' AND length(page_path) <= 300),
  placement        text CHECK (placement IS NULL OR placement IN ('inline','popup','form_page','book_call_details')),
  utm_source       text CHECK (utm_source IS NULL OR length(utm_source) <= 100),
  utm_medium       text CHECK (utm_medium IS NULL OR length(utm_medium) <= 100),
  utm_campaign     text CHECK (utm_campaign IS NULL OR length(utm_campaign) <= 150),
  utm_content      text CHECK (utm_content IS NULL OR length(utm_content) <= 150),
  utm_term         text CHECK (utm_term IS NULL OR length(utm_term) <= 150),
  -- {click_source, click_id, fbc, ttp, scid}: only with ads on; never an IP or user agent.
  ad               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(ad) = 'object' AND octet_length(ad::text) <= 4096),
  is_test          boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','unfinished','finished','expired')),
  -- What the sweep did with an unfinished session.
  outcome          text CHECK (outcome IS NULL OR outcome IN ('card_made','attached_to_card','noted_existing','no_contact','test')),
  came_back        boolean NOT NULL DEFAULT false,
  submission_id    uuid REFERENCES public.form_submissions(id) ON DELETE SET NULL,
  work_card_id     uuid REFERENCES public.ops_work_cards(id) ON DELETE SET NULL,
  crm_record_id    uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  contact_saved_at timestamptz,
  unfinished_at    timestamptz,
  card_made_at     timestamptz,
  finished_at      timestamptz,
  CONSTRAINT form_sessions_one_key UNIQUE (form_id, session_key),
  CONSTRAINT form_sessions_finished_shape CHECK ((status = 'finished') = (finished_at IS NOT NULL))
);
CREATE INDEX form_sessions_sweep_idx ON public.form_sessions (last_activity_at) WHERE status = 'open';
CREATE INDEX form_sessions_phone_idx ON public.form_sessions (form_id, phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE INDEX form_sessions_email_idx ON public.form_sessions (form_id, email) WHERE email IS NOT NULL;
CREATE INDEX form_sessions_created_idx ON public.form_sessions (created_at DESC);
CREATE INDEX form_sessions_card_idx ON public.form_sessions (work_card_id) WHERE work_card_id IS NOT NULL;
CREATE INDEX form_sessions_key_idx ON public.form_sessions (session_key);
ALTER TABLE public.form_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.form_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.form_sessions TO service_role;
COMMENT ON TABLE public.form_sessions IS
  '#4238: one row per form opening on a form with capture.unfinished on, saved as the visitor types. RLS on, no policies; staff read through admin_form_sessions / admin_form_session_get (forms_can_view).';

-- ---------------------------------------------------------------------------
-- 3. The save (service role; forms-submit action "save")
-- ---------------------------------------------------------------------------
-- p = {form_id, session_key, answers, last_field, page_path, placement,
--      utm:{source,medium,campaign,content,term}, ad:{...}, today}
-- Returns {saved, reason?, accepted:[keys], contact:{name,email,phone}}.
-- Malformed input raises 'validation' (22023); a closed form, a form with
-- the switch off or a finished session is {saved:false} (nothing written).
CREATE FUNCTION public.forms_session_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_form   public.forms;
  v_ver    public.form_versions;
  v_def    jsonb;
  v_fields jsonb;
  v_key    uuid;
  v_today  date;
  v_prev   public.form_sessions;
  v_has_prev boolean := false;
  v_in     jsonb;
  v_out    jsonb := '{}'::jsonb;
  v_acc    text[] := ARRAY[]::text[];
  v_f      jsonb;
  v_k      text;
  v_t      text;
  v_chk    jsonb;
  v_name   text;
  v_email  text;
  v_phone  text;
  v_country text;
  v_last   text;
  v_count  integer;
  v_total  integer;
  v_path   text;
  v_ad     jsonb := '{}'::jsonb;
  v_row    public.form_sessions;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object'
     OR COALESCE(p->>'form_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR COALESCE(p->>'session_key', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR jsonb_typeof(p->'answers') IS DISTINCT FROM 'object'
     OR octet_length((p->'answers')::text) > 16384 THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END IF;
  v_key := (p->>'session_key')::uuid;
  v_in := p->'answers';

  SELECT * INTO v_form FROM public.forms f WHERE f.id = (p->>'form_id')::uuid;
  IF NOT FOUND OR v_form.status <> 'live' OR v_form.live_version_id IS NULL THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'form_closed');
  END IF;
  SELECT * INTO v_ver FROM public.form_versions v WHERE v.id = v_form.live_version_id;
  v_def := v_ver.definition;
  IF v_def->'capture'->'unfinished' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'off');
  END IF;
  v_fields := CASE WHEN jsonb_typeof(v_def->'fields') = 'array' THEN v_def->'fields' ELSE '[]'::jsonb END;

  BEGIN
    v_today := COALESCE(NULLIF(p->>'today', '')::date, (now() AT TIME ZONE 'UTC')::date);
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
  END;
  IF v_today NOT BETWEEN (now() AT TIME ZONE 'UTC')::date - 1 AND (now() AT TIME ZONE 'UTC')::date + 1 THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
  END IF;

  SELECT * INTO v_prev FROM public.form_sessions s WHERE s.form_id = v_form.id AND s.session_key = v_key FOR UPDATE;
  v_has_prev := FOUND;
  IF v_has_prev AND v_prev.status IN ('finished','expired') THEN
    RETURN jsonb_build_object('saved', false, 'reason', v_prev.status);
  END IF;
  IF v_has_prev AND v_prev.save_count >= 1000 THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'limit');
  END IF;

  -- Each defined, non-consent field the page sent is checked alone with the
  -- shared rules (forms_validate_answers on a one-field form, optional and
  -- unconditional). A valid value is stored normalised; an invalid one keeps
  -- the last valid value; a key the page did not send was cleared. Unknown
  -- keys are dropped.
  FOR v_f IN SELECT f FROM jsonb_array_elements(v_fields) f LOOP
    v_k := v_f->>'key';
    v_t := v_f->>'type';
    IF v_k IS NULL OR v_t = 'consent' OR NOT (v_in ? v_k) THEN CONTINUE; END IF;
    v_chk := public.forms_validate_answers(
      jsonb_build_object('v', 1, 'fields', jsonb_build_array(jsonb_set(v_f - 'show_if', '{required}', 'false'::jsonb))),
      jsonb_build_object(v_k, v_in->v_k), v_today);
    IF (v_chk->>'ok')::boolean AND v_chk->'values' ? v_k THEN
      v_out := v_out || jsonb_build_object(v_k, v_chk->'values'->v_k);
      v_acc := v_acc || v_k;
      IF v_t = 'name' THEN v_name := v_chk->>'name'; END IF;
      IF v_t = 'email' THEN v_email := v_chk->>'email'; END IF;
      IF v_t = 'phone' THEN v_phone := v_chk->>'phone_e164'; v_country := v_chk->>'phone_country'; END IF;
    ELSIF v_has_prev AND v_prev.answers ? v_k THEN
      v_out := v_out || jsonb_build_object(v_k, v_prev.answers->v_k);
    END IF;
  END LOOP;

  v_last := CASE WHEN jsonb_typeof(p->'last_field') = 'string'
                  AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_fields) f WHERE f->>'key' = p->>'last_field')
                 THEN p->>'last_field' END;
  SELECT count(*) INTO v_count FROM jsonb_object_keys(v_out);
  SELECT count(*) INTO v_total FROM jsonb_array_elements(v_fields) f
   WHERE f->>'type' <> 'consent' AND public.forms_field_visible(v_fields, f, v_out);
  v_total := GREATEST(v_total, v_count);
  v_path := CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END;
  IF jsonb_typeof(p->'ad') = 'object' THEN
    SELECT COALESCE(jsonb_object_agg(e.key, left(e.value #>> '{}', 500)), '{}'::jsonb) INTO v_ad
      FROM jsonb_each(p->'ad') e
     WHERE e.key IN ('click_source','click_id','fbc','ttp','scid') AND jsonb_typeof(e.value) = 'string';
  END IF;

  IF NOT v_has_prev THEN
    INSERT INTO public.form_sessions AS s (
      form_id, form_version_id, session_key, answers, name, email, phone_e164, phone_country, last_field,
      answered_count, field_count, page_path, placement, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
      ad, is_test, contact_saved_at)
    VALUES (
      v_form.id, v_ver.id, v_key, v_out, v_name, v_email, v_phone, v_country, v_last,
      v_count, v_total, v_path,
      CASE WHEN p->>'placement' IN ('inline','popup','form_page','book_call_details') THEN p->>'placement' END,
      left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150),
      left(p->'utm'->>'content', 150), left(p->'utm'->>'term', 150),
      v_ad, COALESCE(public.inbound_lead_is_test(v_email, v_name), false),
      CASE WHEN v_name IS NOT NULL AND v_phone IS NOT NULL THEN now() END)
    ON CONFLICT (form_id, session_key) DO NOTHING
    RETURNING s.* INTO v_row;
    IF v_row.id IS NULL THEN
      -- A concurrent first save won; this one is dropped (the next save lands).
      RETURN jsonb_build_object('saved', false, 'reason', 'busy');
    END IF;
  ELSE
    UPDATE public.form_sessions s SET
      answers = v_out,
      name = COALESCE(v_name, s.name),
      email = COALESCE(v_email, s.email),
      phone_e164 = COALESCE(v_phone, s.phone_e164),
      phone_country = CASE WHEN v_phone IS NOT NULL THEN v_country ELSE s.phone_country END,
      last_field = COALESCE(v_last, s.last_field),
      answered_count = v_count,
      field_count = v_total,
      save_count = s.save_count + 1,
      is_test = s.is_test OR COALESCE(public.inbound_lead_is_test(COALESCE(v_email, s.email), COALESCE(v_name, s.name)), false),
      contact_saved_at = COALESCE(s.contact_saved_at,
        CASE WHEN COALESCE(v_name, s.name) IS NOT NULL AND COALESCE(v_phone, s.phone_e164) IS NOT NULL THEN now() END),
      -- Back after being marked unfinished with no contact: open again so the
      -- sweep looks once more. A session that already has a card or a note stays.
      status = CASE WHEN s.status = 'unfinished' AND s.outcome = 'no_contact' THEN 'open' ELSE s.status END,
      outcome = CASE WHEN s.status = 'unfinished' AND s.outcome = 'no_contact' THEN NULL ELSE s.outcome END,
      unfinished_at = CASE WHEN s.status = 'unfinished' AND s.outcome = 'no_contact' THEN NULL ELSE s.unfinished_at END,
      last_activity_at = now()
    WHERE s.id = v_prev.id
    RETURNING s.* INTO v_row;
  END IF;

  RETURN jsonb_build_object('saved', true, 'accepted', to_jsonb(v_acc),
    'contact', jsonb_build_object('name', v_row.name IS NOT NULL, 'email', v_row.email IS NOT NULL, 'phone', v_row.phone_e164 IS NOT NULL));
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_save(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_save(jsonb) TO service_role;
COMMENT ON FUNCTION public.forms_session_save(jsonb) IS
  '#4238: upserts one unfinished-form session by (form, session key) for a live form with capture.unfinished on; answers checked per field with forms_validate_answers; contact columns only when valid; a finished session is never changed.';

-- ---------------------------------------------------------------------------
-- 4. Finishing: a submit links its session and closes the session's card
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_session_close_card(p_card_id uuid, p_body text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE c public.ops_work_cards; v_before jsonb; v_col uuid;
BEGIN
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = p_card_id FOR UPDATE;
  IF NOT FOUND OR c.status = 'done' OR c.archived_at IS NOT NULL THEN RETURN false; END IF;
  SELECT s.id INTO v_col FROM public.ops_work_statuses s WHERE s.grp = 'done' AND s.archived_at IS NULL ORDER BY s.position LIMIT 1;
  v_before := public.ops_card_snapshot(c.id);
  UPDATE public.ops_work_cards w SET status = 'done', status_id = COALESCE(v_col, w.status_id), person_reason = NULL,
    close_kind = 'system', close_reason = left(p_body, 300), result = left(p_body, 300),
    closed_at = now(), closed_by = 'system@usemingla.com', closed_via = 'system', working_by = NULL, working_via = NULL,
    revision = w.revision + 1, updated_by = 'system@usemingla.com', updated_via = 'system', updated_at = now()
   WHERE w.id = c.id;
  PERFORM public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'closed', p_body, v_before,
                                public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_close_card(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_close_card(uuid, text) TO service_role;

CREATE FUNCTION public.forms_session_finish(p_key uuid, p_submission_id uuid) RETURNS integer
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
    RETURNING s.work_card_id
  LOOP
    v_n := v_n + 1;
    IF r.work_card_id IS NOT NULL THEN
      PERFORM public.forms_session_close_card(r.work_card_id, v_body);
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_finish(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_finish(uuid, uuid) TO service_role;

-- The triggers keep forms_submit_core unchanged: a new submission row (its
-- own key) or a resubmit's side-table key both finish the session. A failure
-- here never fails the visitor's submit.
CREATE FUNCTION public.forms_session_finish_trigger() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'form_submissions' THEN
      PERFORM public.forms_session_finish(NEW.idempotency_key, NEW.id);
    ELSE
      PERFORM public.forms_session_finish(NEW.idempotency_key, NEW.submission_id);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING '[forms_session_finish] failed sqlstate=%', SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_finish_trigger() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER forms_session_finish_on_submission AFTER INSERT ON public.form_submissions
  FOR EACH ROW EXECUTE FUNCTION public.forms_session_finish_trigger();
CREATE TRIGGER forms_session_finish_on_key AFTER INSERT ON public.form_submission_keys
  FOR EACH ROW EXECUTE FUNCTION public.forms_session_finish_trigger();

-- ---------------------------------------------------------------------------
-- 5. The Work card, and the sweep
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_session_make_card(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_def jsonb;
  v_owner jsonb;
  v_pick text;
  v_title text;
  v_answers text;
  v_instr text;
  v_due date;
  c public.ops_work_cards;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.work_card_id IS NOT NULL THEN RETURN s.work_card_id; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;

  -- Owner: the form's routing owner (a person, or the next in its round
  -- robin), else Seth.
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
  IF v_pick IS NULL OR v_pick = '' THEN v_pick := 'seth@usemingla.com'; END IF;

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

  v_title := left(format('Follow up: %s started the ''%s'' form and stopped at step %s of %s',
                         s.name, f.name, s.answered_count, s.field_count), 160);
  v_instr := left(btrim(format(
    E'%s started the ''%s'' form on %s and stopped at step %s of %s. They have not sent it. Do not message them from any tool: you send the WhatsApp yourself.\n\n'
    'WhatsApp: %s (https://wa.me/%s)\nEmail: %s\nAd: %s\n\nWhat they answered:\n%s\n\n'
    'Steps:\n1. WhatsApp them a short note offering to hold a demo time.\n2. If they reply, book the demo for them.\n'
    '3. No reply in 24 hours: one follow-up, then stop.\n4. Log the outcome on this card.',
    s.name, f.name, s.page_path, s.answered_count, s.field_count,
    s.phone_e164, substr(s.phone_e164, 2), COALESCE(s.email, 'not given'),
    COALESCE(NULLIF(concat_ws(' / ', s.utm_source, s.utm_campaign, s.utm_content), ''), 'none'),
    COALESCE(v_answers, '- nothing else yet'))), 4000);
  -- Within two office hours: today, or tomorrow when the UTC day is nearly over.
  v_due := public.ops_today(NULL) + CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') >= 20 THEN 1 ELSE 0 END;

  INSERT INTO public.ops_work_cards (title, instructions, done_means, status, person_reason, due_on, due_source, sprint_id, plan,
                                     created_by, created_via, updated_by, updated_via, auto_key)
  VALUES (v_title, v_instr,
    'They have a demo booked, or the outcome of one follow-up is logged on this card.',
    'todo', 'send', v_due, 'explicit', public.ops_sprint_ensure(public.ops_today(NULL)),
    COALESCE(public.ops_plan_check(jsonb_build_array(
      jsonb_build_object('n', 1, 'text', 'WhatsApp them a short note offering to hold a demo time', 'tool', 'person'),
      jsonb_build_object('n', 2, 'text', 'If they reply, book the demo for them', 'tool', 'person'),
      jsonb_build_object('n', 3, 'text', 'No reply in 24 hours: send one follow-up, then stop', 'tool', 'person'),
      jsonb_build_object('n', 4, 'text', 'Log the outcome on this card', 'tool', 'person'))), '[]'::jsonb),
    'system@usemingla.com', 'system', 'system@usemingla.com', 'system', 'form_unfinished:' || s.id::text)
  RETURNING * INTO c;
  PERFORM public.ops_people_set(c.id, ARRAY[v_pick],
    CASE WHEN v_pick = 'seth@usemingla.com' THEN ARRAY[]::text[] ELSE ARRAY['seth@usemingla.com'] END,
    'system@usemingla.com', NULL);
  INSERT INTO public.ops_work_github (card_id, kind, number, added_by, added_via)
  VALUES (c.id, 'issue', 4238, 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
  PERFORM public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(c.id), NULL, c.revision);
  PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', c.id, 'work_card', c.id,
    format('Mingla added Card %s: %s', c.number, c.title), jsonb_build_object('auto_key', c.auto_key, 'form_session_id', s.id));
  UPDATE public.form_sessions SET work_card_id = c.id, card_made_at = now(), outcome = 'card_made' WHERE id = s.id;
  RETURN c.id;
END;
$$;
REVOKE ALL ON FUNCTION public.forms_session_make_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_session_make_card(uuid) TO service_role;

CREATE FUNCTION public.forms_sessions_sweep() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_live jsonb;
  v_idents jsonb;
  v_hits jsonb;
  v_rec uuid;
  v_card uuid;
  v_expired integer := 0;
  v_marked integer := 0;
  v_cards integer := 0;
  v_noted integer := 0;
  v_attached integer := 0;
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
    UPDATE public.form_sessions SET status = 'unfinished', unfinished_at = now() WHERE id = s.id;
    IF s.is_test THEN
      UPDATE public.form_sessions SET outcome = 'test' WHERE id = s.id; CONTINUE;
    END IF;
    IF s.name IS NULL OR s.phone_e164 IS NULL THEN
      UPDATE public.form_sessions SET outcome = 'no_contact' WHERE id = s.id; CONTINUE;
    END IF;
    SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;

    -- Already on the Hosts pipeline (or Creators, for a creator form): a note, no card.
    -- crm_identifier_hits matches on the normal form (value_key), as crm_validate_fields builds it.
    v_idents := jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', s.phone_e164,
                                                     'value_key', public.crm_ident_key('phone', s.phone_e164)));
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
    IF v_rec IS NOT NULL THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
              left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
              now(), now());
      UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'noted_existing' WHERE id = s.id;
      v_noted := v_noted + 1;
      CONTINUE;
    END IF;

    -- One card per person per form: another session of this form with the
    -- same phone or email and an open card takes this one as a note.
    SELECT o.work_card_id INTO v_card
      FROM public.form_sessions o JOIN public.ops_work_cards w ON w.id = o.work_card_id
     WHERE o.form_id = s.form_id AND o.id <> s.id AND w.status <> 'done' AND w.archived_at IS NULL
       AND (o.phone_e164 = s.phone_e164 OR (s.email IS NOT NULL AND o.email = s.email))
     ORDER BY o.card_made_at DESC NULLS LAST
     LIMIT 1;
    IF v_card IS NOT NULL THEN
      PERFORM public.ops_card_event(v_card, 'system@usemingla.com', 'system', 'note',
        format('Started the form again on %s and stopped at step %s of %s.', s.page_path, s.answered_count, s.field_count),
        NULL, NULL, NULL, NULL);
      UPDATE public.form_sessions SET work_card_id = v_card, outcome = 'attached_to_card' WHERE id = s.id;
      v_attached := v_attached + 1;
      CONTINUE;
    END IF;

    BEGIN
      PERFORM public.forms_session_make_card(s.id);
      v_cards := v_cards + 1;
    EXCEPTION WHEN others THEN
      -- The session stays unfinished without a card; the next run does not retry it.
      RAISE WARNING '[forms_sessions_sweep] card failed session=% sqlstate=%', s.id, SQLSTATE;
    END;
  END LOOP;

  -- Retention.
  WITH d AS (
    DELETE FROM public.form_sessions fs
     WHERE (fs.status IN ('unfinished','expired') AND fs.submission_id IS NULL AND fs.work_card_id IS NULL
            AND fs.created_at < now() - interval '30 days')
        OR (fs.status = 'finished' AND fs.finished_at < now() - interval '90 days')
        OR (fs.status IN ('unfinished','expired') AND fs.work_card_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = fs.work_card_id
                         AND w.status = 'done' AND w.closed_at < now() - interval '30 days'))
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM d;

  RETURN jsonb_build_object('expired', v_expired, 'unfinished', v_marked, 'cards', v_cards, 'noted', v_noted,
                            'attached', v_attached, 'deleted', v_deleted);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_sessions_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_sessions_sweep() TO service_role;
COMMENT ON FUNCTION public.forms_sessions_sweep() IS
  '#4238: every 5 minutes. Open sessions quiet for 30 minutes become unfinished; one with a valid name and phone gets a note on a matching pipeline card, or joins the person''s open card for this form, or gets one new Work card (owner: the form''s routing owner, else Seth). Then retention.';

-- ---------------------------------------------------------------------------
-- 6. Admin reads (forms_can_view)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_session_badge(s public.form_sessions) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN s.status = 'finished' THEN 'finished'
    WHEN s.outcome IN ('card_made','attached_to_card') THEN 'card_made'
    WHEN s.outcome = 'noted_existing' THEN 'noted_existing'
    WHEN s.status = 'open' THEN 'in_progress'
    WHEN s.status = 'expired' THEN 'expired'
    WHEN s.name IS NULL OR s.phone_e164 IS NULL THEN 'no_number'
    ELSE 'unfinished' END
$$;
REVOKE ALL ON FUNCTION public.forms_session_badge(public.form_sessions) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_session_badge(public.form_sessions) TO authenticated, service_role;

CREATE FUNCTION public.admin_form_sessions(p_form_id uuid DEFAULT NULL, p_status text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_stats jsonb; v_rows jsonb; v_count integer;
BEGIN
  IF NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open','unfinished','finished','expired') THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
      'started_7d', count(*) FILTER (WHERE s.created_at > now() - interval '7 days'),
      'finished_7d', count(*) FILTER (WHERE s.status = 'finished' AND s.finished_at > now() - interval '7 days'),
      'left_with_contact_7d', count(*) FILTER (WHERE s.status = 'unfinished' AND s.name IS NOT NULL AND s.phone_e164 IS NOT NULL
                                                 AND s.unfinished_at > now() - interval '7 days'),
      'came_back_7d', count(*) FILTER (WHERE s.status = 'finished' AND s.came_back AND s.finished_at > now() - interval '7 days'))
    INTO v_stats
    FROM public.form_sessions s
   WHERE NOT s.is_test AND (p_form_id IS NULL OR s.form_id = p_form_id);
  SELECT count(*) INTO v_count FROM public.form_sessions s
   WHERE NOT s.is_test AND s.status = 'unfinished' AND s.name IS NOT NULL AND s.phone_e164 IS NOT NULL
     AND s.unfinished_at > now() - interval '7 days' AND (p_form_id IS NULL OR s.form_id = p_form_id);
  SELECT COALESCE(jsonb_agg(r ORDER BY r->>'last_activity_at' DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object(
      'id', s.id, 'form_id', s.form_id, 'form_name', fm.name, 'name', s.name, 'email', s.email, 'phone', s.phone_e164,
      'answered_count', s.answered_count, 'field_count', s.field_count, 'utm_content', s.utm_content,
      'utm_source', s.utm_source, 'utm_campaign', s.utm_campaign, 'page_path', s.page_path,
      'status', s.status, 'badge', public.forms_session_badge(s), 'came_back', s.came_back,
      'created_at', s.created_at, 'last_activity_at', s.last_activity_at, 'unfinished_at', s.unfinished_at,
      'work_card_id', s.work_card_id, 'card_number', w.number, 'crm_record_id', s.crm_record_id,
      'submission_id', s.submission_id) AS r
      FROM public.form_sessions s
      JOIN public.forms fm ON fm.id = s.form_id
      LEFT JOIN public.ops_work_cards w ON w.id = s.work_card_id
     WHERE NOT s.is_test AND (p_form_id IS NULL OR s.form_id = p_form_id) AND (p_status IS NULL OR s.status = p_status)
     ORDER BY s.last_activity_at DESC
     LIMIT 200) q;
  RETURN jsonb_build_object('stats', v_stats, 'count', v_count, 'rows', v_rows,
                            'can_add_to_pipeline', COALESCE(public.admin_team_can('crm'), false));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_form_sessions(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_form_sessions(uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.admin_form_sessions(uuid, text) IS
  '#4238: Admin › Forms › Unfinished. Stats for 7 days, the count of people who left a name and number, and the latest 200 sessions (tests excluded). forms_can_view.';

CREATE FUNCTION public.admin_form_session_get(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.form_sessions; fm public.forms; v_def jsonb; w public.ops_work_cards; v_timeline jsonb;
BEGIN
  IF NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO fm FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  SELECT * INTO w FROM public.ops_work_cards x WHERE x.id = s.work_card_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', e.kind, 'at', e.at, 'detail', e.detail) ORDER BY e.at, e.ord), '[]'::jsonb)
    INTO v_timeline
    FROM (VALUES
      (1, 'opened', s.created_at, s.page_path),
      (2, 'contact_saved', s.contact_saved_at, NULL),
      (3, 'last_answer', s.last_activity_at, s.last_field),
      (4, 'marked_unfinished', s.unfinished_at, NULL),
      (5, 'card_made', s.card_made_at, NULL),
      (6, 'finished', s.finished_at, NULL)) AS e(ord, kind, at, detail)
   WHERE e.at IS NOT NULL;
  RETURN jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id, 'form_id', s.form_id, 'form_name', fm.name, 'name', s.name, 'email', s.email, 'phone', s.phone_e164,
      'answered_count', s.answered_count, 'field_count', s.field_count, 'status', s.status,
      'badge', public.forms_session_badge(s), 'came_back', s.came_back, 'page_path', s.page_path, 'placement', s.placement,
      'utm', jsonb_strip_nulls(jsonb_build_object('source', s.utm_source, 'medium', s.utm_medium, 'campaign', s.utm_campaign,
                                                   'content', s.utm_content, 'term', s.utm_term)),
      'click_source', s.ad->>'click_source', 'answers', s.answers, 'last_field', s.last_field,
      'crm_record_id', s.crm_record_id, 'submission_id', s.submission_id),
    'fields', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', fl->>'key', 'label', fl->>'label', 'type', fl->>'type') ORDER BY o)
                          FROM jsonb_array_elements(v_def->'fields') WITH ORDINALITY AS t(fl, o)
                         WHERE fl->>'type' <> 'consent'), '[]'::jsonb),
    'card', CASE WHEN w.id IS NULL THEN NULL ELSE jsonb_build_object('id', w.id, 'number', w.number, 'title', w.title, 'status', w.status) END,
    'timeline', v_timeline,
    'can_add_to_pipeline', COALESCE(public.admin_team_can('crm'), false));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_form_session_get(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_form_session_get(uuid) TO authenticated, service_role;

CREATE FUNCTION public.admin_form_session_link_record(p_id uuid, p_record_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT (public.forms_can_view() AND COALESCE(public.admin_team_can('crm'), false)) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = p_record_id AND c.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.form_sessions SET crm_record_id = p_record_id WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('id', p_id, 'crm_record_id', p_record_id);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_form_session_link_record(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_form_session_link_record(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The schedule: every 5 minutes (pure SQL job)
-- ---------------------------------------------------------------------------
DO $cron$
DECLARE
  v_job bigint;
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE '#4238: pg_cron unavailable; forms-sessions-sweep not scheduled'; RETURN;
  END IF;
  SELECT jobid INTO v_job FROM cron.job WHERE jobname = 'forms-sessions-sweep';
  IF v_job IS NOT NULL THEN PERFORM cron.unschedule(v_job); END IF;
  PERFORM cron.schedule('forms-sessions-sweep', '*/5 * * * *', $job$SELECT public.forms_sessions_sweep()$job$);
END;
$cron$;

COMMIT;
