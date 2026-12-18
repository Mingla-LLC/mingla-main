-- #4847 M56: Flows build stage S6, moving what exists onto Flows (spec "Flows" + addendum on #4847, build plan S6,
-- REVIEW S3 decisions 5 and 6, REVIEW S4 decision 6). Runs on M51..M54 (M55 belongs to S8 and runs in parallel; nothing
-- here touches S8's areas: demo outcomes, touches, crm_email_log triggers).
--
-- What it does, in plain words:
--   1. Two switches, both OFF for visitors. ops_settings 'flows_runtime_on' {"on": false} is the one Flows switch. No RPC
--      writes it (ops_setting_set refuses unknown keys): Seth's go, then an engineer. forms.use_flow is per flow: a form
--      moved here starts at false, a new flow at true. A flow is served as a flow only when BOTH are on (flows_in_use).
--   2. Every existing form becomes kind 'flow' in place: same id, key, slug and page history, design and own page, the
--      placements that name it (blocks, pop-ups), audience (lead label), automations (form_automations keyed by the
--      same id), ad subjects (form:<id>), Google conversion settings, every submission and unfinished session. The steps
--      are About you (the form's own fields, same order, wording and rules: form_fields), then the form's own ending:
--      thank-you page, Booking (its scheduler) or the hand-off link. live_version_id keeps the FORM version, so the form
--      runs exactly as today until the flow is in use; the flow's published version is forms.flow_version_id.
--      A form whose move would lose something (it grades inside the form, its email is optional, a named rotation of
--      owners, a Locals card, a link that is not https) is left as kind 'form' and listed in flows_form_moves with the
--      reason. Never half-moved: the move of one form is all or nothing (its own subtransaction).
--   3. Three new flows (served only when Flows is on): 'book-a-call-website' (/schedule: About you, What do you run?,
--      the host type's graded question set, Route by grade: A books the Host demo calendar, B Start free, C Welcome with
--      one "Get started free" button; never /start), 'creators-call' and 'locals-call' (About you, then their own
--      calendars). The current pages stay as the fallback while the switch is off.
--   4. Runtime rules that read forms.kind now read the response's own version (flows_is_flow_version), so a moved form's
--      own submissions keep the form rules (lead source 'form', its booking, its unfinished sessions, no flow follow-up,
--      no 30-day purge of its old sessions).
--   5. /start 404: scheduler_qualify's grade C page goes to /host/get (Get Mingla Host), never /start.
--   6. (final gate 4) site_public_form_now(key): one moved form's public entry, read now, for the site's switch-over
--      only (anonymous, like site_public_content; one row).
-- Idempotent and deterministic: flows_s6_migrate_forms() only touches kind 'form' rows, in created_at, id order; a second
-- run changes nothing. Non-destructive: no row or column is deleted.
--
-- Read-only probes before applying on production (all read-only):
--   select key, status, template, audience from public.forms where kind = 'form' order by created_at;           -- the forms to move
--   select f.key, fl->>'type' from public.forms f join public.form_versions v on v.id = f.live_version_id,
--          jsonb_array_elements(v.definition->'fields') fl where fl->>'type' = 'qualifier';                      -- these stay forms
--   select key from public.forms where key in ('book-a-call-website','creators-call','locals-call');                -- 0 rows
--   select key, audience from public.booking_scheduler_profiles where key in ('host-demo','creator-call','local-call');
--   select r.icp, r.live_version_id is not null from public.grading_rubrics r where r.pipeline = 'hosts';
--   select key from public.ops_settings where key = 'flows_runtime_on';                                              -- 0 rows
-- After applying: select outcome, count(*) from public.flows_form_moves group by 1;  and the reasons:
--   select f.key, m.reasons from public.flows_form_moves m join public.forms f on f.id = m.form_id where m.outcome = 'left_as_form';
--
-- Rollback (manual, only with Seth's go; moved forms keep their form version live, so visitors are unaffected either way):
--   restore the M52/M53/M54/M14 bodies of the replaced functions; UPDATE forms SET kind = 'form' needs the flows guard
--   trigger disabled first (kind is one-way by design) and the draft restored from the form's live version definition;
--   DROP FUNCTION site_public_form_now(text);
--   DELETE FROM ops_settings WHERE key = 'flows_runtime_on'; DROP TABLE flows_form_moves; ALTER TABLE forms DROP COLUMN
--   use_flow, flow_version_id, moved_at.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The switches
-- ---------------------------------------------------------------------------
DO $ck$
DECLARE v_def text; v_inner text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
   WHERE c.conrelid = 'public.ops_settings'::regclass AND c.conname = 'ops_settings_key_check';
  IF v_def IS NULL OR position('flows_runtime_on' IN v_def) > 0 THEN RETURN; END IF;
  v_inner := substring(v_def FROM '^CHECK \((.*)\)$');
  EXECUTE 'ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check';
  EXECUTE format('ALTER TABLE public.ops_settings ADD CONSTRAINT ops_settings_key_check CHECK (key = %L OR (%s))', 'flows_runtime_on', v_inner);
END;
$ck$;
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('flows_runtime_on', '{"on": false}'::jsonb, 'system')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.forms
  ADD COLUMN IF NOT EXISTS use_flow boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS flow_version_id uuid REFERENCES public.form_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS moved_at timestamptz;
COMMENT ON COLUMN public.forms.use_flow IS
  '#4847 M56: this flow is shown as a flow when Flows is switched on (ops_settings flows_runtime_on). A form moved to Flows starts false: it runs as the form until Seth''s go and a side-by-side check. No RPC writes it.';
COMMENT ON COLUMN public.forms.flow_version_id IS
  '#4847 M56: for a form moved to Flows (moved_at), its published flow version. live_version_id keeps the form version visitors see until the flow is in use.';
COMMENT ON COLUMN public.forms.moved_at IS '#4847 M56: when this form was moved to Flows (flows_s6_migrate_forms).';

CREATE OR REPLACE FUNCTION public.forms_flow_version_same_form() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF NEW.flow_version_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.form_versions v WHERE v.id = NEW.flow_version_id AND v.form_id = NEW.id
          AND v.definition->>'schema' = 'flow/1') THEN
    RAISE EXCEPTION 'flow_version_other_form' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.forms_flow_version_same_form() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS forms_flow_version_same_form ON public.forms;
CREATE TRIGGER forms_flow_version_same_form BEFORE INSERT OR UPDATE OF flow_version_id ON public.forms
  FOR EACH ROW EXECUTE FUNCTION public.forms_flow_version_same_form();

CREATE OR REPLACE FUNCTION public.flows_runtime_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'flows_runtime_on'), false)
$$;

-- Served as a flow: a flow, this flow uses it, and Flows is switched on.
CREATE OR REPLACE FUNCTION public.flows_in_use(p_form uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT f.kind = 'flow' AND f.use_flow FROM public.forms f WHERE f.id = p_form), false) AND public.flows_runtime_on()
$$;

-- The flow version a flow runs: a moved form's flow_version_id, else live_version_id.
CREATE OR REPLACE FUNCTION public.flows_live_version(p_form uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN f.kind <> 'flow' THEN NULL WHEN f.moved_at IS NOT NULL THEN f.flow_version_id ELSE f.live_version_id END
    FROM public.forms f WHERE f.id = p_form
$$;

-- A response or session made by the flow runtime is on a flow version; a moved form's own rows are on its form version.
CREATE OR REPLACE FUNCTION public.flows_is_flow_version(p_version uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT v.definition->>'schema' = 'flow/1' FROM public.form_versions v WHERE v.id = p_version), false)
$$;

-- forms-submit: 'flow' (the flow path) or 'form' (the form path, as today).
CREATE OR REPLACE FUNCTION public.flows_submit_mode(p_form_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN f.kind = 'form' THEN 'form'
              WHEN public.flows_in_use(f.id) THEN 'flow'
              WHEN f.moved_at IS NOT NULL AND NOT public.flows_is_flow_version(f.live_version_id) THEN 'form'
              ELSE 'flow' END
    FROM public.forms f WHERE f.id = p_form_id
$$;
REVOKE ALL ON FUNCTION public.flows_runtime_on(), public.flows_in_use(uuid), public.flows_live_version(uuid),
  public.flows_is_flow_version(uuid), public.flows_submit_mode(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_runtime_on(), public.flows_in_use(uuid), public.flows_live_version(uuid),
  public.flows_is_flow_version(uuid), public.flows_submit_mode(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The record of every move (and every form left as it is, with the reason)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.flows_form_moves (
  form_id            uuid PRIMARY KEY REFERENCES public.forms(id) ON DELETE RESTRICT,
  outcome            text NOT NULL CHECK (outcome IN ('moved', 'left_as_form', 'made')),
  reasons            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array'),
  form_version_id    uuid REFERENCES public.form_versions(id) ON DELETE RESTRICT,
  flow_version_id    uuid REFERENCES public.form_versions(id) ON DELETE RESTRICT,
  recorded_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.flows_form_moves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flows_form_moves FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.flows_form_moves TO service_role;
COMMENT ON TABLE public.flows_form_moves IS
  '#4847 M56: one row per form the S6 move looked at: moved (kind flow), left_as_form (with reasons: what the move would lose), or made (a new S6 flow). Read in Admin through flows_switch_state().';

-- ---------------------------------------------------------------------------
-- 3. A form definition as a flow definition (pure), and what its move would lose
-- ---------------------------------------------------------------------------
-- Returns {flow, blockers[], owner_rule, owner_email}. Deterministic: the same form always gives the same flow.
CREATE OR REPLACE FUNCTION public.flows_s6_form_to_flow(p_def jsonb, p_audience text, p_template text, p_slug text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE
  v_blk jsonb := '[]'::jsonb; v_fields jsonb; v_after jsonb; v_end jsonb; v_url text; v_ep jsonb := '[]'::jsonb;
  v_rule text := 'up_for_grabs'; v_email text; v_owner jsonb;
BEGIN
  IF jsonb_typeof(p_def) IS DISTINCT FROM 'object' OR p_def->>'schema' = 'flow/1' THEN
    RETURN jsonb_build_object('flow', NULL, 'blockers', jsonb_build_array('not_a_form'));
  END IF;
  v_fields := p_def->'fields';
  IF jsonb_typeof(v_fields) IS DISTINCT FROM 'array' OR jsonb_array_length(v_fields) = 0 THEN
    v_blk := v_blk || to_jsonb('no_fields'::text);
    v_fields := '[]'::jsonb;
  END IF;
  -- It grades inside the form: a move needs its own graded Questions step and Route, checked side by side first.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_fields) f WHERE f->>'type' = 'qualifier') THEN
    v_blk := v_blk || to_jsonb('grades_inside_the_form'::text);
  END IF;
  -- About you makes a response only with an email (gap 11): an optional email would turn people away.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_fields) f WHERE f->>'type' = 'email' AND f->'required' = 'true'::jsonb) THEN
    v_blk := v_blk || to_jsonb('email_not_required'::text);
  END IF;
  -- Who owns a new card: one person, or up for grabs. A named rotation of several people has no flow setting.
  v_owner := p_def->'routing'->'owner';
  IF v_owner->>'mode' = 'round_robin' THEN
    v_blk := v_blk || to_jsonb('owner_rotation_of_named_people'::text);
  ELSIF v_owner->>'mode' = 'person' THEN
    IF jsonb_typeof(v_owner->'emails') = 'array' AND jsonb_array_length(v_owner->'emails') = 1
       AND lower(btrim(v_owner->'emails'->>0)) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
      v_rule := 'person'; v_email := lower(btrim(v_owner->'emails'->>0));
    ELSE
      v_blk := v_blk || to_jsonb('owner_several_people'::text);
    END IF;
  END IF;
  -- Locals have no pipeline in Flows (S2): a Locals form that made a card would lose it.
  IF p_audience = 'local' AND p_def->'routing'->'card'->'on' = 'true'::jsonb THEN
    v_blk := v_blk || to_jsonb('locals_card_has_no_pipeline'::text);
  END IF;
  -- The form's own ending.
  v_after := p_def->'after_submit';
  IF v_after->>'action' = 'book_call' THEN
    v_end := jsonb_strip_nulls(jsonb_build_object('id', 'book_call', 'type', 'booking', 'calendar_key', v_after->>'scheduler_key',
               'books_as', CASE WHEN v_after->'booking_defaults'->>'icp' IN ('events','trips','experiences','restaurants','hotels','art','play','other')
                                THEN v_after->'booking_defaults'->>'icp' END));
  ELSIF v_after->>'action' = 'link' THEN
    v_url := btrim(COALESCE(v_after->>'url', ''));
    IF v_url ~ '^/[A-Za-z0-9]' THEN v_url := 'https://usemingla.com' || v_url; END IF;
    IF v_url !~ '^https://[^[:space:]]{3,}$' OR length(v_url) > 500 THEN
      v_blk := v_blk || to_jsonb('link_not_https'::text);
      v_url := NULL;
    END IF;
    v_end := jsonb_strip_nulls(jsonb_build_object('id', 'after_link', 'type', 'handoff', 'target', 'link', 'link', v_url));
  ELSE
    -- Thank you: an empty page, which the page shows as the form's own success screen.
    v_end := jsonb_build_object('id', 'thank_you', 'type', 'page', 'blocks', '[]'::jsonb);
  END IF;
  IF p_def->'own_page'->'on' = 'true'::jsonb AND COALESCE(p_slug, '') ~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$' THEN
    v_ep := v_ep || jsonb_build_object('id', 'own_page', 'kind', 'own_page', 'slug', p_slug);
  END IF;
  IF p_template = 'tool' THEN
    v_ep := v_ep || jsonb_build_object('id', 'tool_report', 'kind', 'tool_report');
  END IF;
  RETURN jsonb_build_object(
    'flow', jsonb_strip_nulls(jsonb_build_object(
      'schema', 'flow/1',
      'steps', jsonb_build_array(
        jsonb_strip_nulls(jsonb_build_object('id', 'about_you', 'type', 'details', 'form_fields', v_fields,
          'save_as_they_type', CASE WHEN p_def->'capture'->'unfinished' = 'true'::jsonb THEN true END, 'next', v_end->>'id')),
        v_end),
      'design', CASE WHEN jsonb_typeof(p_def->'design') = 'object' THEN p_def->'design' ELSE '{}'::jsonb END,
      'own_page', CASE WHEN jsonb_typeof(p_def->'own_page') = 'object' THEN p_def->'own_page' END,
      'entry_points', v_ep,
      'tracking', jsonb_strip_nulls(jsonb_build_object('lead_on', p_def->'ads'->'lead_on', 'goal', p_def->'ads'->'goal')),
      'moved_from', jsonb_build_object('kind', 'form', 'template', p_template))),
    'blockers', v_blk, 'owner_rule', v_rule, 'owner_email', v_email);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_s6_form_to_flow(jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_s6_form_to_flow(jsonb, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Move every form (idempotent: only kind 'form' rows; created_at, id order; one subtransaction per form)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flows_s6_migrate_forms() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  f public.forms; lv public.form_versions; v_slug text; v_live jsonb; v_draft jsonb; v_blk jsonb; v_problems jsonb;
  v_version integer; v_vid uuid; v_moved integer := 0; v_left integer := 0;
BEGIN
  FOR f IN SELECT * FROM public.forms x WHERE x.kind = 'form' ORDER BY x.created_at, x.id FOR UPDATE LOOP
    lv := NULL;
    IF f.live_version_id IS NOT NULL THEN SELECT * INTO lv FROM public.form_versions v WHERE v.id = f.live_version_id; END IF;
    SELECT s.slug INTO v_slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current LIMIT 1;
    v_slug := COALESCE(v_slug, f.draft->'own_page'->>'slug');
    v_draft := public.flows_s6_form_to_flow(f.draft, f.audience, f.template, v_slug);
    v_blk := v_draft->'blockers';
    IF lv.id IS NOT NULL THEN
      v_live := public.flows_s6_form_to_flow(lv.definition, f.audience, f.template, v_slug);
      SELECT COALESCE(jsonb_agg(DISTINCT e ORDER BY e), '[]'::jsonb) INTO v_blk
        FROM jsonb_array_elements(v_blk || (v_live->'blockers')) e;
    END IF;
    -- The flow checks (the publish rules for the live version, the shape for the draft).
    IF jsonb_array_length(v_blk) = 0 THEN
      v_problems := public.flows_definition_problems(v_draft->'flow', false, f.audience);
      IF lv.id IS NOT NULL THEN
        v_problems := v_problems || public.flows_definition_problems(v_live->'flow', true, f.audience);
      END IF;
      SELECT COALESCE(jsonb_agg(DISTINCT to_jsonb('flow_check:' || (e->>'code')) ORDER BY to_jsonb('flow_check:' || (e->>'code'))), '[]'::jsonb)
        INTO v_blk FROM jsonb_array_elements(v_problems) e;
    END IF;
    IF jsonb_array_length(v_blk) > 0 THEN
      INSERT INTO public.flows_form_moves AS m (form_id, outcome, reasons, form_version_id)
      VALUES (f.id, 'left_as_form', v_blk, f.live_version_id)
      ON CONFLICT (form_id) DO UPDATE SET reasons = EXCLUDED.reasons, form_version_id = EXCLUDED.form_version_id
       WHERE m.outcome = 'left_as_form' AND (m.reasons, m.form_version_id) IS DISTINCT FROM (EXCLUDED.reasons, EXCLUDED.form_version_id);
      v_left := v_left + 1;
      CONTINUE;
    END IF;
    -- All or nothing for this form.
    BEGIN
      UPDATE public.forms SET kind = 'flow', draft = v_draft->'flow', draft_rev = draft_rev + 1, use_flow = false, moved_at = now(),
                              new_card_owner_rule = v_draft->>'owner_rule', new_card_owner_email = v_draft->>'owner_email'
       WHERE id = f.id;
      v_vid := NULL;
      IF lv.id IS NOT NULL THEN
        SELECT COALESCE(max(v.version), 0) + 1 INTO v_version FROM public.form_versions v WHERE v.form_id = f.id;
        INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
        VALUES (f.id, v_version, v_live->'flow', encode(sha256(convert_to((v_live->'flow')::text, 'UTF8')), 'hex'), lv.published_by,
                format('Moved to Flows (#4847 S6): the same fields, words, order, design and ad events as form version %s.', lv.version))
        RETURNING id INTO v_vid;
        UPDATE public.forms SET flow_version_id = v_vid WHERE id = f.id;
      END IF;
      INSERT INTO public.flows_form_moves (form_id, outcome, reasons, form_version_id, flow_version_id)
      VALUES (f.id, 'moved', '[]'::jsonb, f.live_version_id, v_vid)
      ON CONFLICT (form_id) DO UPDATE SET outcome = 'moved', reasons = '[]'::jsonb, form_version_id = EXCLUDED.form_version_id,
                                          flow_version_id = EXCLUDED.flow_version_id, recorded_at = now();
      v_moved := v_moved + 1;
    EXCEPTION WHEN others THEN
      INSERT INTO public.flows_form_moves AS m (form_id, outcome, reasons, form_version_id)
      VALUES (f.id, 'left_as_form', jsonb_build_array('move_failed:' || SQLSTATE), f.live_version_id)
      ON CONFLICT (form_id) DO UPDATE SET reasons = EXCLUDED.reasons
       WHERE m.outcome = 'left_as_form' AND m.reasons IS DISTINCT FROM EXCLUDED.reasons;
      v_left := v_left + 1;
    END;
  END LOOP;
  RETURN jsonb_build_object('moved', v_moved, 'left_as_form', v_left);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_s6_migrate_forms() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_s6_migrate_forms() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. The three new flows: /schedule, Creators calls, Locals calls (made once; live only when their checks pass)
-- ---------------------------------------------------------------------------
-- Final test P1-3: the look and the card heading of the three new flows, in the words their old pages use: /schedule
-- (app/schedule/page.tsx title, ScheduleClient heading) and /schedule/creators, /schedule/locals (lib/program-call-copy.ts:
-- the pill, "Talk to the … team." and the lead). No reasons (the old pages had none that fit the 44-character limit).
CREATE OR REPLACE FUNCTION public.flows_s6_call_design(p_calendar text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_calendar
    WHEN 'host-demo' THEN jsonb_build_object('title', 'Book a call with Mingla', 'head', 'Book a call', 'em', 'with Mingla.',
      'reasons', '[]'::jsonb, 'own_page', jsonb_build_object('h', 'Grab 20 minutes', 'em', 'with Mingla.'))
    WHEN 'creator-call' THEN jsonb_build_object('title', 'Mingla Creators', 'head', 'Talk to the', 'em', 'Creators team.',
      'reasons', '[]'::jsonb, 'own_page', jsonb_build_object('h', 'Mingla Creators',
        'lead', 'Twenty minutes with the people who run the program. You’ll get a calendar invite with a video link.'))
    WHEN 'local-call' THEN jsonb_build_object('title', 'Mingla Locals', 'head', 'Talk to the', 'em', 'Locals team.',
      'reasons', '[]'::jsonb, 'own_page', jsonb_build_object('h', 'Mingla Locals',
        'lead', 'Twenty minutes on how the monthly review works. You’ll get a calendar invite with a video link.'))
    ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION public.flows_s6_schedule_definition() RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $fn$
DECLARE
  v_steps jsonb; v_paths jsonb := '[]'::jsonb; v_graded jsonb := '[]'::jsonb; r record;
  c_icps constant jsonb := '[{"key":"events","label":"Events"},{"key":"trips","label":"Trips"},
    {"key":"experiences","label":"Experiences or classes"},{"key":"restaurants","label":"A restaurant, café or diner"},
    {"key":"hotels","label":"A hotel or resort"},{"key":"art","label":"A gallery, museum or art space"},
    {"key":"play","label":"A play space, bowling or arcade"},{"key":"other","label":"Something else"}]';
BEGIN
  -- One graded step per host type that has a live question set, reached by "What do you run?" (as /schedule grades today).
  FOR r IN
    SELECT m.crm_icp, rb.id AS rubric_id, rv.version, jsonb_agg(m.booking ORDER BY m.ord) AS bookings
      FROM (SELECT e->>'key' AS booking, o AS ord, public.crm_4571_booking_icp(e->>'key') AS crm_icp
              FROM jsonb_array_elements(c_icps) WITH ORDINALITY t(e, o)) m
      JOIN public.grading_rubrics rb ON rb.pipeline = 'hosts' AND rb.icp = m.crm_icp
      JOIN public.grading_rubric_versions rv ON rv.id = rb.live_version_id
     WHERE m.crm_icp IS NOT NULL
     GROUP BY m.crm_icp, rb.id, rv.version
     ORDER BY min(m.ord)
  LOOP
    v_paths := v_paths || jsonb_build_object('id', 'icp_' || r.crm_icp, 'next', 'q_' || r.crm_icp,
                 'conditions', jsonb_build_array(jsonb_build_object('kind', 'answer', 'key', 'icp', 'in', r.bookings)));
    v_graded := v_graded || jsonb_build_object('id', 'q_' || r.crm_icp, 'type', 'questions', 'mode', 'graded',
                 'question_set_id', r.rubric_id::text, 'question_set_version', r.version::text, 'next', 'route_grade',
                 'title', 'A few quick questions', 'lead', 'So the call is the right length for you. One tap each.');
  END LOOP;
  v_paths := v_paths || jsonb_build_object('id', 'icp_other', 'otherwise', true, 'next', 'book');
  v_steps := jsonb_build_array(
      jsonb_build_object('id', 'about_you', 'type', 'details', 'next', 'what_you_run',
        'fields', jsonb_build_array(jsonb_build_object('key', 'whatsapp', 'required', true), jsonb_build_object('key', 'email', 'required', true),
                                    jsonb_build_object('key', 'name', 'required', true), jsonb_build_object('key', 'business', 'required', true))),
      jsonb_build_object('id', 'what_you_run', 'type', 'questions', 'mode', 'plain', 'next', 'route_icp', 'title', 'What do you run?',
        'questions', jsonb_build_array(jsonb_build_object('key', 'icp', 'wording', 'What do you run?', 'type', 'single', 'required', true,
                                                          'answers', c_icps))),
      jsonb_build_object('id', 'route_icp', 'type', 'route', 'paths', v_paths))
    || v_graded
    || jsonb_build_array(
      jsonb_build_object('id', 'route_grade', 'type', 'route', 'paths', jsonb_build_array(
        jsonb_build_object('id', 'grade_a', 'next', 'book', 'conditions', jsonb_build_array(jsonb_build_object('kind', 'grade', 'in', '["A"]'::jsonb))),
        jsonb_build_object('id', 'grade_b', 'next', 'start_free', 'conditions', jsonb_build_array(jsonb_build_object('kind', 'grade', 'in', '["B"]'::jsonb))),
        jsonb_build_object('id', 'grade_c', 'otherwise', true, 'next', 'welcome'))),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', 'host-demo'),
      jsonb_build_object('id', 'start_free', 'type', 'page', 'blocks', jsonb_build_array(
        jsonb_build_object('type', 'heading', 'text', 'Start free today'),
        jsonb_build_object('type', 'text', 'text', 'See how hosts sell tickets and take bookings on Mingla. You can start free today.'),
        jsonb_build_object('type', 'button', 'label', 'Start free', 'to', jsonb_build_object('link', 'https://usemingla.com/host/get')))),
      jsonb_build_object('id', 'welcome', 'type', 'page', 'blocks', jsonb_build_array(
        jsonb_build_object('type', 'heading', 'text', 'Welcome to Mingla'),
        jsonb_build_object('type', 'text', 'text', 'You can start free today. Set up your page in a few minutes.'),
        jsonb_build_object('type', 'button', 'label', 'Get started free', 'to', jsonb_build_object('link', 'https://usemingla.com/host/get')))));
  -- Final test P1-3: the old /schedule page's own words (its title "Book a call with Mingla" and its heading "Grab 20
  -- minutes with Mingla."), never the form defaults (a creator application) and never the flow's internal name.
  RETURN jsonb_build_object('schema', 'flow/1', 'steps', v_steps, 'design', public.flows_s6_call_design('host-demo'), 'entry_points', '[]'::jsonb,
                            'tracking', jsonb_build_object('lead_on', true));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.flows_s6_call_definition(p_calendar text, p_social boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object('schema', 'flow/1', 'design', public.flows_s6_call_design(p_calendar), 'entry_points', '[]'::jsonb, 'tracking', jsonb_build_object('lead_on', true),
    'steps', jsonb_build_array(
      jsonb_build_object('id', 'about_you', 'type', 'details', 'next', 'book',
        'fields', jsonb_build_array(jsonb_build_object('key', 'whatsapp', 'required', true), jsonb_build_object('key', 'email', 'required', true),
                                    jsonb_build_object('key', 'name', 'required', true))
                  || CASE WHEN p_social THEN jsonb_build_array(jsonb_build_object('key', 'social', 'required', false)) ELSE '[]'::jsonb END),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', p_calendar)))
$$;

CREATE OR REPLACE FUNCTION public.flows_s6_make_flows() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  c_system constant uuid := '00000000-0000-4000-8000-000000004847';
  r record; v_id uuid; v_problems jsonb; v_vid uuid; v_out jsonb := '{}'::jsonb;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('book-a-call-website', 'Book a call (website)', 'host', 'country_rotation', public.flows_s6_schedule_definition()),
      ('creators-call', 'Creators call', 'creator', 'up_for_grabs', public.flows_s6_call_definition('creator-call', true)),
      ('locals-call', 'Locals call', 'local', 'up_for_grabs', public.flows_s6_call_definition('local-call', false))) t(key, name, audience, rule, def)
  LOOP
    IF EXISTS (SELECT 1 FROM public.forms WHERE key = r.key) THEN
      v_out := v_out || jsonb_build_object(r.key, 'kept');
      CONTINUE;
    END IF;
    INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by, kind, new_card_owner_rule, use_flow)
    VALUES (r.key, r.name, r.audience, 'draft', r.def, c_system, c_system, 'flow', r.rule, true)
    RETURNING id INTO v_id;
    v_problems := public.flows_definition_problems(r.def, true, r.audience);
    IF jsonb_array_length(v_problems) = 0 THEN
      INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
      VALUES (v_id, 1, r.def, encode(sha256(convert_to(r.def::text, 'UTF8')), 'hex'), c_system,
              'Made by the Flows move (#4847 S6). Shown only when Flows is switched on.')
      RETURNING id INTO v_vid;
      UPDATE public.forms SET status = 'live', live_version_id = v_vid WHERE id = v_id;
      INSERT INTO public.flows_form_moves (form_id, outcome, flow_version_id) VALUES (v_id, 'made', v_vid);
      v_out := v_out || jsonb_build_object(r.key, 'live');
    ELSE
      INSERT INTO public.flows_form_moves (form_id, outcome, reasons)
      SELECT v_id, 'made', COALESCE(jsonb_agg(DISTINCT to_jsonb('flow_check:' || (e->>'code'))), '[]'::jsonb) FROM jsonb_array_elements(v_problems) e;
      v_out := v_out || jsonb_build_object(r.key, 'draft');
    END IF;
  END LOOP;
  RETURN v_out;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_s6_call_design(text), public.flows_s6_schedule_definition(), public.flows_s6_call_definition(text, boolean), public.flows_s6_make_flows()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_s6_call_design(text), public.flows_s6_schedule_definition(), public.flows_s6_call_definition(text, boolean), public.flows_s6_make_flows()
  TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The switch, as Admin shows it (read only; nothing here turns it on)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flows_switch_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  PERFORM public.flows_read_gate();
  RETURN jsonb_build_object(
    'on', public.flows_runtime_on(),
    'who', 'Only Seth turns Flows on, after his walkthrough. An engineer then flips it with his go; nothing in Admin can.',
    'changed_at', (SELECT s.updated_at FROM public.ops_settings s WHERE s.key = 'flows_runtime_on'),
    'moved', (SELECT count(*) FROM public.flows_form_moves m WHERE m.outcome = 'moved'),
    'made', (SELECT count(*) FROM public.flows_form_moves m WHERE m.outcome = 'made'),
    'left', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'key', f.key, 'name', f.name, 'reasons', m.reasons) ORDER BY f.created_at, f.id)
                        FROM public.flows_form_moves m JOIN public.forms f ON f.id = m.form_id
                       WHERE m.outcome = 'left_as_form' AND f.kind = 'form'), '[]'::jsonb),
    'using_flow', (SELECT count(*) FROM public.forms f WHERE f.kind = 'flow' AND f.use_flow AND f.status = 'live'));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_switch_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_switch_state() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Functions that read forms.kind or live_version_id for the runtime: copied in place (each from its latest file)
-- ---------------------------------------------------------------------------
-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: a flow runs only while it is in use (flows_runtime_on and forms.use_flow); a moved form's flow version is flows_live_version; a form step (form_fields) is checked with the form's own rules; tracking.lead_on false sends no Lead (as the form did).
CREATE OR REPLACE FUNCTION public.flows_step(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  c_entry constant text[] := ARRAY['own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent'];
  v_key uuid; v_form uuid; f public.forms; v_ver public.form_versions; s public.form_submissions; v_steps jsonb; v_step jsonb;
  v_had boolean := false; v_new boolean := false; v_email text; v_name text; v_phone text; v_pc text; v_entry text;
  v_ans jsonb; v_path jsonb := '[]'::jsonb; v_next text; v_nstep jsonb; v_pick jsonb; v_ctx jsonb; v_grade text;
  v_card jsonb; v_token_card uuid; v_test boolean; v_lead_send boolean := false; v_ending text; v_handoff text;
  v_run uuid; v_hops integer := 0; v_consent boolean; v_a jsonb; v_pipe text; v_detail jsonb; v_rule text;
  v_owner text; v_tc public.crm_records; v_stage text; v_x text; v_prior jsonb;
BEGIN
  BEGIN
    v_key := (p->>'response_key')::uuid;
    v_form := (p->>'form_id')::uuid;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END;
  IF v_key IS NULL OR v_form IS NULL OR COALESCE(p->>'step_id', '') !~ '^[a-z][a-z0-9_]{0,39}$' THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO f FROM public.forms WHERE id = v_form;
  IF NOT FOUND OR f.kind <> 'flow' OR f.status NOT IN ('live', 'paused') THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;
  IF f.status = 'paused' THEN RAISE EXCEPTION 'flow_paused' USING ERRCODE = '22023'; END IF;
  -- #4847 M56: only while Flows is switched on and this flow uses it; otherwise the page runs as it did.
  IF NOT public.flows_in_use(f.id) THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('flows_step:' || v_key::text, 0));

  -- The response: this key, or a key that joined an earlier response of the same person (24 hours).
  SELECT * INTO s FROM public.form_submissions x WHERE x.idempotency_key = v_key;
  IF NOT FOUND THEN
    SELECT x.* INTO s FROM public.form_submission_keys k JOIN public.form_submissions x ON x.id = k.submission_id
     WHERE k.idempotency_key = v_key;
  END IF;
  v_had := s.id IS NOT NULL;
  IF v_had AND s.form_id <> f.id THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;
  -- A response finishes on the version it started (spec section 7).
  SELECT * INTO v_ver FROM public.form_versions v WHERE v.id = CASE WHEN v_had THEN s.form_version_id ELSE public.flows_live_version(f.id) END;
  v_steps := v_ver.definition->'steps';
  SELECT st INTO v_step FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = p->>'step_id';
  IF v_step IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
  IF v_step->>'type' = 'route' THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;   -- Route runs here, never in the browser
  v_ans := CASE WHEN jsonb_typeof(p->'answers') = 'object' THEN p->'answers' ELSE '{}'::jsonb END;
  v_prior := CASE WHEN jsonb_typeof(p->'prior_answers') = 'object' THEN p->'prior_answers' ELSE '{}'::jsonb END;
  IF octet_length(v_ans::text) + octet_length(v_prior::text) > 16384 THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;
  v_entry := CASE WHEN p->>'entry_point' = ANY (c_entry) THEN p->>'entry_point' END;
  v_test := COALESCE(p->'is_test' = 'true'::jsonb, false);

  -- A known entry point: the card's own outreach link (unguessable, unexpired, not revoked, this flow).
  IF COALESCE(p->>'token', '') ~ '^[A-Za-z0-9_-]{43}$' THEN
    SELECT t.crm_record_id INTO v_token_card FROM public.flow_link_tokens t
     WHERE t.token_sha256 = encode(sha256(convert_to(p->>'token', 'UTF8')), 'hex')
       AND t.revoked_at IS NULL AND t.expires_at > now() AND t.form_id = f.id AND t.kind = 'outreach';
    IF v_token_card IS NOT NULL THEN
      SELECT * INTO v_tc FROM public.crm_records r WHERE r.id = v_token_card AND r.deleted_at IS NULL;
    END IF;
  END IF;

  -- The steps before this one (an anonymous visitor's path is kept by the browser until About you).
  IF v_had AND jsonb_typeof(s.path) = 'array' THEN
    v_path := s.path;
  ELSIF jsonb_typeof(p->'path') = 'array' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY o), '[]'::jsonb) INTO v_path
      FROM jsonb_array_elements_text(p->'path') WITH ORDINALITY AS t(e, o)
     WHERE o <= 39 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = e);
  END IF;
  IF v_path->>-1 IS DISTINCT FROM v_step->>'id' THEN v_path := v_path || to_jsonb(v_step->>'id'); END IF;

  v_detail := jsonb_strip_nulls(jsonb_build_object(
    'entry_point', v_entry, 'entry_point_id', CASE WHEN COALESCE(p->>'entry_point_id', '') ~ '^[a-z][a-z0-9_]{0,39}$' THEN p->>'entry_point_id' END,
    'utm', CASE WHEN jsonb_typeof(p->'utm') = 'object' THEN (SELECT jsonb_object_agg(k, left(v, 150)) FROM jsonb_each_text(p->'utm') e(k, v)
                                                             WHERE k IN ('source','medium','campaign','content','term','id')) END,
    'ad_set', left(p->>'ad_set', 150), 'click_id', left(p->>'click_id', 200),
    'click_source', CASE WHEN p->>'click_source' IN ('meta','google','tiktok','snap','reddit') THEN p->>'click_source' END,
    'flow', f.key, 'flow_id', f.id, 'version', v_ver.version, 'version_id', v_ver.id));

  IF v_step->>'type' = 'details' THEN
    -- About you: the person becomes a lead and a response with contact details (gap 11: an email is required).
    v_email := lower(btrim(COALESCE(p->'contact'->>'email', '')));
    IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN
      RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'email';
    END IF;
    v_name := NULLIF(btrim(regexp_replace(COALESCE(p->'contact'->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
    IF v_name IS NOT NULL AND length(v_name) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'name'; END IF;
    v_phone := NULLIF(btrim(COALESCE(p->'contact'->>'phone_e164', '')), '');
    IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = 'phone'; END IF;
    v_pc := CASE WHEN COALESCE(p->'contact'->>'phone_country', '') ~ '^[A-Z]{2}$' THEN p->'contact'->>'phone_country' END;
    IF f.audience NOT IN ('host','creator','local') THEN RAISE EXCEPTION 'details_needs_audience' USING ERRCODE = '22023'; END IF;
    -- #4847 M56: a form moved to Flows asks its own fields on About you (form_fields), under the form's own rules.
    -- Final gate 3 P1-F4-3: a link that carries a known card (v_tc) already names the person, so the form's name field
    -- is optional then, as the page shows it (lib/flows/prefill.ts movedFieldsWithPrefill). A refused answer names its
    -- field (the DETAIL), so the page marks that field.
    IF jsonb_typeof(v_step->'form_fields') = 'array' THEN
      v_a := public.forms_validate_answers(jsonb_build_object('v', 1, 'audience', f.audience,
               'fields', CASE WHEN v_tc.id IS NULL THEN v_step->'form_fields' ELSE (
                 SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(e) = 'object' AND (e->>'type' = 'name' OR e->>'key' = 'name')
                                                THEN e || '{"required": false}'::jsonb ELSE e END ORDER BY o), '[]'::jsonb)
                   FROM jsonb_array_elements(v_step->'form_fields') WITH ORDINALITY t(e, o)) END,
               'ads', jsonb_build_object('lead_on', true, 'goal', 'none'), 'routing', jsonb_build_object('card', jsonb_build_object('on', false))),
               v_ans, (now() AT TIME ZONE 'UTC')::date);
      IF v_a->>'ok' IS DISTINCT FROM 'true' THEN
        v_x := v_a->'errors'->0->>'key';
        RAISE EXCEPTION 'validation' USING ERRCODE = '22023',
          DETAIL = CASE WHEN v_x ~ '^[a-z][a-z0-9_]{0,39}$' THEN 'field:' || v_x ELSE 'answers' END;
      END IF;
      v_a := NULL;
    END IF;
    v_test := v_test OR COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
    v_consent := COALESCE(p->'consent' = 'true'::jsonb, false);
    IF NOT v_had AND NOT v_test THEN
      -- The same person and flow within 24 hours continues that response (spec section 7).
      SELECT * INTO s FROM public.form_submissions x
       WHERE x.form_id = f.id AND x.email = v_email AND x.created_at > now() - interval '24 hours' AND NOT x.is_test
       ORDER BY x.created_at DESC LIMIT 1;
      IF FOUND THEN
        INSERT INTO public.form_submission_keys (idempotency_key, submission_id) VALUES (v_key, s.id) ON CONFLICT (idempotency_key) DO NOTHING;
        v_had := true;
      END IF;
    END IF;
    IF NOT v_had THEN
      INSERT INTO public.form_submissions (
        form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, phone_country, answers, time_zone,
        page_path, placement, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, click_source, referrer_host,
        ads_allowed, marketing_consent, consent_text, consent_at, is_test, entry_point, path, step_reached, source_detail)
      VALUES (
        f.id, v_ver.id, f.audience, v_key, v_email, v_name, v_phone, v_pc,
        CASE WHEN v_prior = '{}'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object('before', v_prior) END || jsonb_build_object(v_step->>'id', v_ans),
        left(p->>'time_zone', 64),
        CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
        CASE v_entry WHEN 'website_block' THEN 'inline' WHEN 'popup' THEN 'popup' ELSE 'form_page' END,
        left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150),
        left(p->'utm'->>'content', 150), left(p->'utm'->>'term', 150), left(p->'utm'->>'id', 100),
        v_detail->>'click_source', left(p->>'referrer_host', 253), COALESCE(p->'ads_allowed' = 'true'::jsonb, false),
        v_consent, CASE WHEN v_consent THEN left(COALESCE(NULLIF(p->>'consent_text', ''), 'Yes'), 300) END, CASE WHEN v_consent THEN now() END,
        v_test, v_entry, v_path, v_step->>'id', v_detail)
      RETURNING * INTO s;
      v_new := true;
    ELSE
      UPDATE public.form_submissions x SET
        name = COALESCE(v_name, x.name), phone_e164 = COALESCE(v_phone, x.phone_e164), phone_country = COALESCE(v_pc, x.phone_country),
        answers = x.answers || jsonb_build_object(v_step->>'id', v_ans),
        marketing_consent = x.marketing_consent OR v_consent,
        consent_text = CASE WHEN x.marketing_consent THEN x.consent_text WHEN v_consent THEN left(COALESCE(NULLIF(p->>'consent_text', ''), 'Yes'), 300) ELSE x.consent_text END,
        consent_at = CASE WHEN x.marketing_consent THEN x.consent_at WHEN v_consent THEN now() ELSE x.consent_at END,
        resubmit_count = x.resubmit_count + CASE WHEN x.idempotency_key = v_key THEN 0 ELSE 1 END,
        last_resubmitted_at = CASE WHEN x.idempotency_key = v_key THEN x.last_resubmitted_at ELSE now() END,
        updated_at = now()
       WHERE x.id = s.id RETURNING * INTO s;
    END IF;
    -- One Lead per response, keyed on the response (gap 16): only while it has none.
    v_lead_send := NOT s.is_test AND s.lead_event_id IS NULL
                   AND COALESCE(v_ver.definition->'tracking'->>'lead_on', 'true') <> 'false';   -- #4847 M56: a moved form with Lead off stays off
    -- The card (gaps 2, 3, 10, 15). A failure never loses the response: it shows as not routed.
    IF NOT s.is_test THEN
      BEGIN
        v_card := public.flows_card_for_response(s.id, v_token_card);
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_step] card not made sub=% sqlstate=%', s.id, SQLSTATE;
        UPDATE public.form_submissions SET routing_status = 'failed', updated_at = now() WHERE id = s.id;
      END;
      SELECT * INTO s FROM public.form_submissions WHERE id = s.id;
    END IF;
    -- The flow's own automation, once per response; never for Do not contact or Warm intro only (gap 19).
    SELECT r.contact_rule INTO v_rule FROM public.crm_records r WHERE r.id = s.crm_record_id;
    IF v_new AND NOT s.is_test AND v_rule IS NULL AND to_regprocedure('public.forms_start_run(uuid,text,text)') IS NOT NULL THEN
      BEGIN
        v_run := public.forms_start_run(s.id, p->>'time_zone', COALESCE(NULLIF(p->>'time_zone_source', ''), 'fallback_utc'));
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_step] run not started sub=% sqlstate=%', s.id, SQLSTATE;
      END;
    END IF;
  ELSE
    -- A known door makes the response from its card (Question set only behind an outreach link).
    IF NOT v_had AND v_tc.id IS NOT NULL AND f.audience IN ('host','creator','local') THEN
      v_email := (SELECT i.value_key FROM public.crm_record_identifiers i WHERE i.record_id = v_tc.id AND i.kind = 'email'
                   ORDER BY i.created_at, i.id LIMIT 1);
      IF v_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
        INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path,
                                             placement, ads_allowed, is_test, entry_point, path, step_reached, source_detail)
        VALUES (f.id, v_ver.id, f.audience, v_key, v_email,
                CASE WHEN length(btrim(COALESCE(public.crm_4847_person_name(v_tc.contact), v_tc.name))) BETWEEN 2 AND 80
                     THEN btrim(COALESCE(public.crm_4847_person_name(v_tc.contact), v_tc.name)) END,
                jsonb_build_object(v_step->>'id', v_ans),
                CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
                'form_page', COALESCE(p->'ads_allowed' = 'true'::jsonb, false), v_test, COALESCE(v_entry, 'outreach_link'),
                v_path, v_step->>'id', v_detail)
        RETURNING * INTO s;
        v_had := true; v_new := true;
        IF NOT s.is_test THEN
          BEGIN
            v_card := public.flows_card_for_response(s.id, v_tc.id);
          EXCEPTION WHEN others THEN
            RAISE WARNING '[flows_step] card not linked sub=% sqlstate=%', s.id, SQLSTATE;
          END;
        END IF;
      END IF;
    ELSIF v_had THEN
      UPDATE public.form_submissions x SET answers = x.answers || jsonb_build_object(v_step->>'id', v_ans), updated_at = now()
       WHERE x.id = s.id RETURNING * INTO s;
    END IF;
  END IF;

  -- Graded questions: the response's own grade (Route reads it; the visitor never sees it).
  IF v_step->>'type' = 'questions' AND v_step->>'mode' = 'graded' THEN
    IF s.id IS NOT NULL THEN
      v_grade := public.flows_grade_response(s.id, v_step);
    ELSE
      v_grade := public.flows_answers_grade(v_ans, v_step);
    END IF;
  END IF;
  IF v_step->>'type' = 'booking' AND s.id IS NOT NULL AND length(COALESCE(p->>'booking_key', '')) BETWEEN 3 AND 120 THEN
    UPDATE public.form_submissions x SET booking_key = COALESCE(x.booking_key, p->>'booking_key'), updated_at = now() WHERE x.id = s.id;
  END IF;

  -- What comes next: Route on the server, first match wins, Otherwise last.
  IF s.id IS NOT NULL THEN
    SELECT * INTO s FROM public.form_submissions WHERE id = s.id;
    v_ctx := public.flows_route_context(s.id, jsonb_build_object('entry_point', v_entry, 'answers', v_prior));
  ELSE
    v_ctx := jsonb_build_object('grade', v_grade, 'answers', v_prior || v_ans,
      'icp', COALESCE((v_prior || v_ans)->>'icp', (v_prior || v_ans)->>'host_type'),
      'entry_point', v_entry, 'entry_point_id', v_detail->>'entry_point_id', 'source', public.flows_entry_source(v_entry),
      'country', COALESCE((v_prior || v_ans)->>'country', p->'contact'->>'phone_country'), 'city', (v_prior || v_ans)->>'city',
      'card_stage', (SELECT x.stage FROM public.crm_record_pipelines x WHERE x.record_id = v_tc.id
                      AND x.pipeline = CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END),
      'contact_rule', v_tc.contact_rule);
  END IF;
  v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' WHEN 'host' THEN 'hosts' END;
  SELECT r.contact_rule INTO v_rule FROM public.crm_records r WHERE r.id = s.crm_record_id;
  v_next := CASE WHEN v_step->>'type' = 'page' AND p->>'action' = 'next'
                 THEN (SELECT b->'to'->>'next' FROM jsonb_array_elements(COALESCE(v_step->'blocks', '[]'::jsonb)) b
                        WHERE b->>'type' = 'button' AND b->'to'->>'next' IS NOT NULL LIMIT 1)
                 ELSE NULLIF(v_step->>'next', '') END;
  IF v_step->>'type' = 'page' AND p->>'action' = 'next' AND v_next IS NULL THEN v_next := NULLIF(v_step->>'next', ''); END IF;
  LOOP
    EXIT WHEN v_next IS NULL;
    SELECT st INTO v_nstep FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = v_next;
    IF v_nstep IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    EXIT WHEN v_nstep->>'type' <> 'route';
    v_hops := v_hops + 1;
    IF v_hops > 40 THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    v_path := v_path || to_jsonb(v_next);
    v_pick := public.flows_route_pick(v_nstep, v_ctx);
    IF v_pick IS NULL THEN RAISE EXCEPTION 'flow_changed' USING ERRCODE = '22023'; END IF;
    -- Flow-only actions (gap 8). Never for a test, and never with Do not contact or Warm intro only (gap 19).
    IF s.crm_record_id IS NOT NULL AND NOT s.is_test AND v_rule IS NULL AND v_pipe IS NOT NULL THEN
      FOR v_a IN SELECT value FROM jsonb_array_elements(v_pick->'actions') LOOP
        BEGIN
          IF v_a->>'kind' = 'assign_if_no_owner' AND NOT EXISTS (
               SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = s.crm_record_id AND COALESCE(o.pipeline, v_pipe) = v_pipe) THEN
            v_owner := CASE WHEN v_a->>'to' = 'person' THEN lower(btrim(v_a->>'email'))
                            ELSE public.crm_rotation_next(CASE WHEN v_ctx->>'country' IN ('NG','US') THEN v_ctx->>'country' END, false) END;
            IF v_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN
              INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
              VALUES (s.crm_record_id, v_pipe, v_owner, 'flows@usemingla.com', clock_timestamp());
              PERFORM public.flows_note(s.crm_record_id, v_pipe, f.key, format('Given to %s by the flow ''%s'' (it had no owner).', public.ops_name(v_owner), f.name));
            END IF;
          ELSIF v_a->>'kind' = 'start_automation' AND COALESCE(v_a->>'automation_id', '') ~ '^[0-9a-f-]{36}$' THEN
            PERFORM public.automation_4847_start_card_run((v_a->>'automation_id')::uuid, s.crm_record_id, v_pipe,
                      jsonb_build_object('kind', 'flow_route', 'flow', f.key, 'path', v_pick->>'id', 'submission_id', s.id));
          END IF;
          -- 'ad_event': HostQualifiedLead goes from the grade (M13), once per card; nothing more is sent here.
        EXCEPTION WHEN others THEN
          RAISE WARNING '[flows_step] route action skipped sub=% kind=% sqlstate=%', s.id, v_a->>'kind', SQLSTATE;
        END;
      END LOOP;
    END IF;
    v_next := v_pick->>'next';
  END LOOP;
  v_nstep := NULL;
  IF v_next IS NOT NULL THEN SELECT st INTO v_nstep FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = v_next; END IF;

  -- The ending: this step when the way stops here, or the next step when it is a page or hand-off that stops.
  IF v_next IS NULL AND v_step->>'type' IN ('page', 'booking', 'handoff') THEN
    v_ending := v_step->>'id';
  ELSIF v_nstep->>'type' = 'handoff' AND NULLIF(v_nstep->>'next', '') IS NULL THEN
    v_ending := v_next;
  ELSIF v_nstep->>'type' = 'page' AND NULLIF(v_nstep->>'next', '') IS NULL AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(v_nstep->'blocks', '[]'::jsonb)) b WHERE b->>'type' = 'button' AND b->'to'->>'next' IS NOT NULL) THEN
    v_ending := v_next;
  END IF;
  -- A hand-off carries a hand-off token (gap 5; never the staff set-up request), only for a real response.
  IF s.id IS NOT NULL AND NOT s.is_test AND (v_nstep->>'type' = 'handoff' OR v_step->>'type' = 'handoff' OR p->>'action' = 'handoff') THEN
    v_handoff := public.flow_token_issue_system('handoff', f.id, s.crm_record_id, s.id, NULL)->>'token';
  END IF;
  -- The outreach link's first use (kept on later uses).
  IF COALESCE(p->>'token', '') ~ '^[A-Za-z0-9_-]{43}$' THEN PERFORM public.flow_token_mark_used(p->>'token'); END IF;
  IF v_next IS NOT NULL THEN v_x := v_next; ELSE v_x := v_step->>'id'; END IF;
  IF s.id IS NOT NULL THEN
    IF jsonb_array_length(v_path) > 40 THEN
      v_path := (SELECT jsonb_agg(e ORDER BY o) FROM jsonb_array_elements(v_path) WITH ORDINALITY t(e, o) WHERE o > jsonb_array_length(v_path) - 40);
    END IF;
    UPDATE public.form_submissions x
       SET path = v_path, step_reached = v_x, ending = COALESCE(v_ending, x.ending),
           ended_at = CASE WHEN v_ending IS NOT NULL THEN COALESCE(x.ended_at, now()) ELSE x.ended_at END,
           entry_point = COALESCE(x.entry_point, v_entry), source_detail = COALESCE(x.source_detail, v_detail), updated_at = now()
     WHERE x.id = s.id;
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'response_id', s.id,
    'next_step', CASE WHEN v_next IS NOT NULL THEN jsonb_build_object('id', v_next, 'type', v_nstep->>'type') END,
    'ending', v_ending, 'handoff_token', v_handoff, 'lead_send', v_lead_send, 'lead_label', f.audience,
    'form_key', f.key, 'run_id', v_run, 'new_response', v_new));
END;
$fn$;

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: saves only while the flow is in use; a moved form's sessions carry its flow version.
CREATE OR REPLACE FUNCTION public.flows_session_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_key uuid; v_form uuid; f public.forms; v_id uuid; v_email text; v_name text; v_phone text; v_step text; v_entry text;
BEGIN
  BEGIN
    v_key := (p->>'response_key')::uuid; v_form := (p->>'form_id')::uuid;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023';
  END;
  SELECT * INTO f FROM public.forms WHERE id = v_form;
  IF NOT FOUND OR f.kind <> 'flow' OR f.status <> 'live' THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;
  IF NOT public.flows_in_use(f.id) THEN RAISE EXCEPTION 'flow_closed' USING ERRCODE = '22023'; END IF;   -- #4847 M56
  v_email := lower(btrim(COALESCE(p->'contact'->>'email', '')));
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN v_email := NULL; END IF;
  v_name := NULLIF(btrim(regexp_replace(COALESCE(p->'contact'->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
  IF length(v_name) NOT BETWEEN 2 AND 80 THEN v_name := NULL; END IF;
  v_phone := CASE WHEN COALESCE(p->'contact'->>'phone_e164', '') ~ '^\+[1-9][0-9]{6,14}$' THEN p->'contact'->>'phone_e164' END;
  v_step := CASE WHEN COALESCE(p->>'step_id', '') ~ '^[a-z][a-z0-9_]{0,39}$' THEN p->>'step_id' END;
  v_entry := CASE WHEN p->>'entry_point' IN ('own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent')
                  THEN p->>'entry_point' END;
  INSERT INTO public.form_sessions AS x (form_id, form_version_id, session_key, name, email, phone_e164, phone_country, page_path,
                                         is_test, entry_point, step_reached, contact_saved_at, utm_source, utm_medium, utm_campaign)
  VALUES (f.id, public.flows_live_version(f.id), v_key, v_name, v_email, v_phone,
          CASE WHEN COALESCE(p->'contact'->>'phone_country', '') ~ '^[A-Z]{2}$' THEN p->'contact'->>'phone_country' END,
          CASE WHEN COALESCE(p->>'page_path', '') ~ '^/' THEN left(p->>'page_path', 300) ELSE '/' END,
          COALESCE(p->'is_test' = 'true'::jsonb, false), v_entry, v_step,
          CASE WHEN v_email IS NOT NULL OR v_phone IS NOT NULL THEN now() END,
          left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150))
  ON CONFLICT (form_id, session_key) DO UPDATE
     SET name = COALESCE(EXCLUDED.name, x.name), email = COALESCE(EXCLUDED.email, x.email),
         phone_e164 = COALESCE(EXCLUDED.phone_e164, x.phone_e164), phone_country = COALESCE(EXCLUDED.phone_country, x.phone_country),
         step_reached = COALESCE(EXCLUDED.step_reached, x.step_reached), entry_point = COALESCE(x.entry_point, EXCLUDED.entry_point),
         contact_saved_at = COALESCE(x.contact_saved_at, EXCLUDED.contact_saved_at),
         save_count = x.save_count + 1, last_activity_at = now(),
         status = CASE WHEN x.status = 'unfinished' THEN 'open' ELSE x.status END,
         came_back = x.came_back OR x.status = 'unfinished'
     WHERE x.status <> 'finished'
  RETURNING x.id INTO v_id;
  RETURN jsonb_build_object('saved', v_id IS NOT NULL);
END;
$fn$;

-- Copied from 20290218104847_issue_4847_m51_flows_foundation.sql; #4847 M56: a form moved to Flows keeps its form version live for visitors until its flow is in use; the published flow version goes to flow_version_id.
CREATE OR REPLACE FUNCTION public.admin_flow_publish(p_form_id uuid, p_expected_rev integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_f public.forms; v_problems jsonb; v_version integer; v_vid uuid; v_slug text;
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND OR v_f.kind <> 'flow' THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.status = 'archived' THEN RAISE EXCEPTION 'flow_archived' USING ERRCODE = '22023'; END IF;
  IF v_f.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'flow_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  v_problems := public.flows_definition_problems(v_f.draft, true);
  IF jsonb_array_length(v_problems) > 0 THEN
    RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_problems::text;
  END IF;
  SELECT COALESCE(max(version), 0) + 1 INTO v_version FROM public.form_versions WHERE form_id = p_form_id;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (p_form_id, v_version, v_f.draft, encode(sha256(convert_to(v_f.draft::text, 'UTF8')), 'hex'), auth.uid(), v_reason)
  RETURNING id INTO v_vid;
  UPDATE public.forms SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'live' END,
                          live_version_id = CASE WHEN moved_at IS NULL OR live_version_id IS NULL THEN v_vid ELSE live_version_id END,
                          flow_version_id = CASE WHEN moved_at IS NULL THEN flow_version_id ELSE v_vid END,
                          updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;
  -- The own page keeps form_page_slugs: an old slug stays as history (it redirects, never reused).
  SELECT e->>'slug' INTO v_slug FROM jsonb_array_elements(COALESCE(v_f.draft->'entry_points', '[]'::jsonb)) e
   WHERE e->>'kind' = 'own_page' LIMIT 1;
  IF v_slug IS NULL THEN
    UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
  ELSIF NOT EXISTS (SELECT 1 FROM public.form_page_slugs WHERE slug = v_slug AND form_id = p_form_id AND is_current) THEN
    IF EXISTS (SELECT 1 FROM public.form_page_slugs WHERE slug = v_slug AND form_id <> p_form_id) THEN
      RAISE EXCEPTION 'slug_taken' USING ERRCODE = '22023';
    END IF;
    UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
    INSERT INTO public.form_page_slugs (slug, form_id) VALUES (v_slug, p_form_id)
    ON CONFLICT (slug) DO UPDATE SET is_current = true, retired_at = NULL
      WHERE public.form_page_slugs.form_id = EXCLUDED.form_id;
  END IF;
  PERFORM public.crm_4847_audit(v_actor, 'flow.publish', 'flow', p_form_id::text,
    jsonb_build_object('version', v_version, 'version_id', v_vid, 'slug', v_slug), v_reason);
  RETURN jsonb_build_object('version', v_version, 'version_id', v_vid, 'slug', v_slug);
END;
$fn$;

-- Copied from 20290221104847_issue_4847_m54_flows_followons.sql; #4847 M56: About you carries a moved form's own fields (form_fields, through the form projection) and its save-as-they-type setting; Booking carries Books as.
CREATE OR REPLACE FUNCTION public.flows_public_definition(p_def jsonb, p_audience text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'schema', 'flow/1',
    'steps', COALESCE((SELECT jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('id', s->>'id', 'type', s->>'type', 'next', s->'next', 'title', s->'title', 'lead', s->'lead'))
      || CASE s->>'type'
        WHEN 'details' THEN jsonb_strip_nulls(jsonb_build_object(
          'send', s->'send', 'prefill', s->'prefill', 'save_as_they_type', s->'save_as_they_type',
          'form_fields', CASE WHEN jsonb_typeof(s->'form_fields') = 'array' THEN
                           public.site_public_form(jsonb_build_object('v', 1, 'audience', p_audience, 'fields', s->'form_fields'))->'fields' END,
          'fields', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', fl->>'key', 'label', fl->'label', 'required', fl->'required')))
                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'fields') = 'array' THEN s->'fields' ELSE '[]'::jsonb END) fl
                      WHERE fl->>'key' IN ('whatsapp','email','name','business','social'))))
        WHEN 'questions' THEN CASE WHEN s->>'mode' = 'graded' THEN jsonb_strip_nulls(jsonb_build_object(
            'mode', 'graded', 'question_set_id', s->'question_set_id', 'question_set_version', s->'question_set_version',
            'one_per_screen', s->'one_per_screen',
            'questions', public.flows_public_questions(s->>'question_set_id', s->>'question_set_version'),
            'icp', (SELECT r.icp FROM public.grading_rubrics r WHERE r.id::text = s->>'question_set_id'),
            'books_as', (SELECT i.books_as FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp
                          WHERE r.id::text = s->>'question_set_id')))
          ELSE jsonb_build_object('mode', 'plain', 'questions', COALESCE((
            SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', q->>'key', 'wording', COALESCE(q->'wording', q->'label'),
                     'type', q->'type', 'required', q->'required',
                     'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key', 'label', a->>'label'))
                                   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(q->'answers') = 'array' THEN q->'answers' ELSE '[]'::jsonb END) a))))
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'questions') = 'array' THEN s->'questions' ELSE '[]'::jsonb END) q), '[]'::jsonb)) END
        WHEN 'booking' THEN jsonb_strip_nulls(jsonb_build_object(
          'calendar_key', s->'calendar_key', 'setup_label', s->'setup_label', 'books_as', s->'books_as',
          'watch', CASE WHEN jsonb_typeof(s->'watch') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                     'src', s->'watch'->'src', 'poster', s->'watch'->'poster', 'caption', s->'watch'->'caption')) END))
        WHEN 'page' THEN jsonb_build_object('blocks', COALESCE((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('type', b->>'type', 'text', b->'text', 'em', b->'em', 'items', b->'items',
                   'src', b->'src', 'poster', b->'poster', 'caption', b->'caption', 'label', b->'label',
                   'to', CASE WHEN jsonb_typeof(b->'to') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                           'next', b->'to'->'next', 'link', b->'to'->'link', 'handoff', b->'to'->'handoff')) END)))
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'blocks') = 'array' THEN s->'blocks' ELSE '[]'::jsonb END) b
           WHERE b->>'type' IN ('heading','text','video','list','button')), '[]'::jsonb))
        WHEN 'handoff' THEN jsonb_strip_nulls(jsonb_build_object('target', s->'target', 'label', s->'label', 'link', s->'link'))
        ELSE '{}'::jsonb END                                       -- route: its id and type only (Route runs on the server)
      ORDER BY o) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_def->'steps') = 'array' THEN p_def->'steps' ELSE '[]'::jsonb END)
                       WITH ORDINALITY t(s, o)), '[]'::jsonb),
    'design', CASE WHEN jsonb_typeof(p_def->'design') = 'object' THEN p_def->'design' ELSE '{}'::jsonb END,
    'entry_points', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', e->>'id', 'kind', e->>'kind', 'slug', e->'slug',
                      'version', CASE WHEN jsonb_typeof(e->'version') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                         'head', e->'version'->'head', 'em', e->'version'->'em', 'photo_url', e->'version'->'photo_url',
                         'reasons', e->'version'->'reasons', 'lead', e->'version'->'lead')) END)))
                      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_def->'entry_points') = 'array' THEN p_def->'entry_points' ELSE '[]'::jsonb END) e),
                    '[]'::jsonb),
    'tracking', '{}'::jsonb,
    'audience', p_audience)
$$;

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: only flow responses (a flow version); a moved form's own submissions are not flow runs.
CREATE OR REPLACE FUNCTION public.flows_unfinished_sweep() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; f public.forms; c public.crm_records; v_pipe text; v_n integer := 0;
BEGIN
  FOR s IN SELECT x.* FROM public.form_submissions x JOIN public.forms fo ON fo.id = x.form_id AND fo.kind = 'flow' AND public.flows_is_flow_version(x.form_version_id)
            WHERE x.ending IS NULL AND x.crm_record_id IS NOT NULL AND x.followed_up_at IS NULL AND NOT x.is_test
              AND x.updated_at < now() - interval '30 minutes' AND x.updated_at > now() - interval '7 days'
            ORDER BY x.updated_at LIMIT 200 FOR UPDATE OF x SKIP LOCKED LOOP
    BEGIN
      SELECT * INTO f FROM public.forms WHERE id = s.form_id;
      SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id AND r.deleted_at IS NULL;
      v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
      IF c.id IS NOT NULL THEN
        PERFORM public.flows_note(c.id, v_pipe, f.key, format('Stopped the flow ''%s'' at step %s.', f.name, COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1)));  -- retest P3: the step number, never its id
        IF c.contact_rule IS NULL THEN
          PERFORM public.crm_4847_alert_raise(c.id, v_pipe, 'follow_up',
                    left(format('Follow up: stopped at step %s of %s', COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1), f.name), 200),
                    now() + interval '2 hours', 'follow_up:flow_stopped:' || s.id::text,
                    jsonb_build_object('form_key', f.key, 'submission_id', s.id, 'step', s.step_reached,
                                       'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END));
        END IF;
      END IF;
      UPDATE public.form_submissions SET followed_up_at = now() WHERE id = s.id;
      v_n := v_n + 1;
    EXCEPTION WHEN others THEN
      RAISE WARNING '[flows_unfinished_sweep] skipped sub=% sqlstate=%', s.id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_n;
END;
$fn$;

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: only flow runs: a moved form's past unfinished sessions are kept.
CREATE OR REPLACE FUNCTION public.flows_anonymous_purge() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.form_sessions x USING public.forms f
   WHERE f.id = x.form_id AND f.kind = 'flow' AND public.flows_is_flow_version(x.form_version_id) AND x.submission_id IS NULL AND x.crm_record_id IS NULL AND x.work_card_id IS NULL
     AND x.name IS NULL AND x.email IS NULL AND x.phone_e164 IS NULL AND x.created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: only a flow response's booking; a moved form's own bookings behave as before.
CREATE OR REPLACE FUNCTION public.flows_booking_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE s public.form_submissions; f public.forms; c public.crm_records; x public.crm_record_pipelines; v_pipe text;
BEGIN
  IF NEW.form_submission_id IS NULL THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO s FROM public.form_submissions WHERE id = NEW.form_submission_id;
    SELECT * INTO f FROM public.forms WHERE id = s.form_id;
    IF f.kind IS DISTINCT FROM 'flow' OR NOT public.flows_is_flow_version(s.form_version_id) OR s.is_test THEN RETURN NULL; END IF;
    UPDATE public.form_submissions SET booking_key = COALESCE(booking_key, left(NEW.booking_key, 120)), updated_at = now() WHERE id = s.id;
    IF s.crm_record_id IS NULL THEN RETURN NULL; END IF;   -- no card: it stays in Demos to link
    SELECT * INTO c FROM public.crm_records r WHERE r.id = s.crm_record_id AND r.deleted_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    -- The booker's social (a handle or a URL, checked by growth-tools-book) is kept on the card as an identifier;
    -- it never goes into the invite.
    IF COALESCE(NEW.social_url, '') ~ '^https://[^[:space:]]+$' AND NEW.social_url !~ '^https://www\.google\.com/search' THEN
      BEGIN
        INSERT INTO public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by)
        VALUES (c.id, CASE WHEN NEW.social_platform = 'website' THEN 'website' ELSE 'handle' END,
                CASE WHEN NEW.social_platform = 'website' THEN NULL ELSE NEW.social_platform END, NEW.social_url,
                public.crm_ident_key(CASE WHEN NEW.social_platform = 'website' THEN 'website' ELSE 'handle' END, NEW.social_url),
                'flows@usemingla.com')
        ON CONFLICT (record_id, kind, value_key) DO NOTHING;
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_booking_link] social not kept booking=% sqlstate=%', NEW.id, SQLSTATE;
      END;
    END IF;
    v_pipe := CASE f.audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = c.id AND p.pipeline = 'hosts';
    IF NEW.audience IS DISTINCT FROM 'host' OR x.record_id IS NULL THEN
      PERFORM public.flows_note(c.id, v_pipe, f.key, format('Booked a call through the flow ''%s'' for %s UTC.', f.name,
                                to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI')));
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = NEW.id) THEN RETURN NULL; END IF;
    -- M43 moves a card before Demo booked on this proof (the stage it left is kept for undo); M28 raises
    -- Confirm new demo. At Demo held or later the engine shows Call booked; the stage never moves back.
    INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by, linked_via)
    VALUES (NEW.id, c.id, 'flow', NULL, 'flow') ON CONFLICT (booking_id) DO NOTHING;
    PERFORM public.flows_note(c.id, 'hosts', f.key,
      CASE WHEN (public.crm_stage_def('hosts', x.stage)->>'pos')::integer >= (public.crm_stage_def('hosts', 'demo_held')->>'pos')::integer
           THEN format('Booked a call through the flow ''%s'' for %s UTC (already %s: a call, not a new demo).', f.name,
                       to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI'), public.crm_stage_def('hosts', x.stage)->>'label')
           ELSE format('Booked a demo through the flow ''%s'' for %s UTC.', f.name, to_char(NEW.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI')) END);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[flows_booking_link] not linked booking=% sqlstate=%', NEW.id, SQLSTATE;   -- never fails the booking
  END;
  RETURN NULL;
END;
$fn$;

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: the flow rule applies to flow runs only; a moved form's own unfinished sessions keep the form rule; a name clash makes a twin card titled by the real name (final gate 3 follow-up).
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
  -- #4847 M52 (gap 14): a flow response's card is the card; this session only raises follow up on it.
  IF f.kind = 'flow' AND public.flows_is_flow_version(s.form_version_id) THEN
    SELECT fs.crm_record_id INTO v_rec FROM public.form_submissions fs
     WHERE fs.form_id = s.form_id AND fs.crm_record_id IS NOT NULL AND NOT fs.is_test
       AND (fs.idempotency_key = s.session_key OR fs.id = s.submission_id
            OR (s.email IS NOT NULL AND fs.email = s.email) OR (s.phone_e164 IS NOT NULL AND fs.phone_e164 = s.phone_e164))
     ORDER BY fs.created_at DESC LIMIT 1;
    IF v_rec IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = v_rec AND r.contact_rule IS NOT NULL) THEN
        PERFORM public.crm_4847_alert_raise(v_rec, v_pipeline, 'follow_up', left(format('Follow up: stopped at step %s of %s', COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1), f.name), 200),
                  now() + interval '2 hours', 'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id));
      END IF;
      UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'card_found', last_error = NULL WHERE id = s.id;
      RETURN v_rec;
    END IF;
  END IF;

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
  -- #4847 final gate 3 follow-up (as in M52): a name clash is a second person. Their card keeps the real name as its title
  -- (never "Name (phone or email)"), with the hidden twin mark in the live-name key; crm_duplicate_candidates shows the
  -- pair. Cards made before this change keep their titles.
  IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
    v_res := public.crm_record_create_core(v_pipeline, v_fields || jsonb_build_object('name_twin', true), 'system@usemingla.com', 'system');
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

-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M56: source 'flow' only for flow responses; a moved form's own submissions stay source 'form'.
CREATE OR REPLACE FUNCTION public.lead_ingest(p_table text, p_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_s  public.form_submissions;
  v_k  public.book_call_leads;
  v_t  public.tool_leads;
  v_b  public.beta_access_leads;
  v_e  public.explorer_app_leads;
  v_form text;
BEGIN
  CASE p_table
    WHEN 'form_submissions' THEN
      SELECT * INTO v_s FROM public.form_submissions WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      SELECT name INTO v_form FROM public.forms WHERE id = v_s.form_id;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', CASE WHEN (SELECT x.kind FROM public.forms x WHERE x.id = v_s.form_id) = 'flow' AND public.flows_is_flow_version(v_s.form_version_id) THEN 'flow' ELSE 'form' END,
        'source_table', p_table, 'source_id', v_s.id, 'email', v_s.email, 'label', v_s.lead_label,
        'form_id', v_s.form_id, 'page_path', v_s.page_path, 'utm_source', v_s.utm_source, 'utm_medium', v_s.utm_medium,
        'utm_campaign', v_s.utm_campaign, 'click_source', v_s.click_source, 'marketing_consent', v_s.marketing_consent,
        'is_test', v_s.is_test, 'occurred_at', v_s.created_at,
        'summary', jsonb_build_object('name', v_s.name, 'form_name', v_form, 'spot_key', v_s.spot_key,
                                      'placement', v_s.placement, 'resubmit_count', v_s.resubmit_count)));
    WHEN 'book_call_leads' THEN
      SELECT * INTO v_k FROM public.book_call_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'book_a_call', 'source_table', p_table, 'source_id', v_k.id, 'email', v_k.email, 'label', v_k.audience,
        'form_id', (SELECT s.form_id FROM public.form_submissions s WHERE s.id = v_k.form_submission_id),
        'page_path', CASE v_k.audience WHEN 'creator' THEN '/schedule/creators' WHEN 'local' THEN '/schedule/locals' ELSE '/schedule' END,
        'utm_source', v_k.utm_source, 'utm_medium', v_k.utm_medium, 'utm_campaign', v_k.utm_campaign,
        'click_source', v_k.click_source, 'marketing_consent', v_k.marketing_consent,
        'is_test', public.inbound_lead_is_test(v_k.email, COALESCE(NULLIF(btrim(v_k.venue), ''), v_k.name)),
        'occurred_at', v_k.created_at,
        'summary', jsonb_build_object('name', v_k.name, 'business', v_k.venue, 'city', v_k.city, 'icp', v_k.icp,
                                      'call_at', v_k.call_at, 'status', v_k.status)));
    WHEN 'tool_leads' THEN
      SELECT * INTO v_t FROM public.tool_leads WHERE id = p_id;
      IF NOT FOUND OR v_t.lane IS DISTINCT FROM 'web' OR NULLIF(btrim(v_t.email), '') IS NULL THEN
        PERFORM public.lead_forget(p_table, p_id); RETURN NULL;
      END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'tool', 'source_table', p_table, 'source_id', v_t.id, 'email', v_t.email, 'label', 'host',
        'page_path', CASE v_t.tool WHEN 'venues' THEN '/tools/venues' WHEN 'events' THEN '/tools/events'
                                   WHEN 'trips' THEN '/tools/trips' WHEN 'experiences' THEN '/tools/pricing' ELSE NULL END,
        'utm_source', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_source' END,
        'utm_medium', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_medium' END,
        'utm_campaign', CASE WHEN jsonb_typeof(v_t.utm) = 'object' THEN v_t.utm->>'utm_campaign' END,
        'marketing_consent', v_t.marketing_consent,
        'is_test', public.inbound_lead_is_test(v_t.email, v_t.input->>'name'),
        'occurred_at', v_t.created_at,
        'summary', jsonb_build_object('business', v_t.input->>'name', 'city', v_t.input->>'city',
                                      'tool', v_t.tool, 'status', v_t.status)));
    WHEN 'beta_access_leads' THEN
      SELECT * INTO v_b FROM public.beta_access_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'beta', 'source_table', p_table, 'source_id', v_b.id, 'email', v_b.email, 'label', 'host',
        'marketing_consent', false,   -- the beta box is not shown to be a marketing-email agreement (probe on #4452)
        'is_test', public.inbound_lead_is_test(v_b.email, v_b.brand_name),
        'occurred_at', v_b.created_at,
        'summary', jsonb_build_object('name', v_b.contact_name, 'business', v_b.brand_name, 'city', v_b.city,
                                      'sub_source', v_b.source)));
    WHEN 'explorer_app_leads' THEN
      SELECT * INTO v_e FROM public.explorer_app_leads WHERE id = p_id;
      IF NOT FOUND THEN PERFORM public.lead_forget(p_table, p_id); RETURN NULL; END IF;
      RETURN public.lead_upsert_event(jsonb_build_object(
        'source', 'beta', 'source_table', p_table, 'source_id', v_e.id, 'email', v_e.email, 'label', 'explorer',
        'marketing_consent', false,   -- same rule as beta
        'is_test', public.inbound_lead_is_test(v_e.email, v_e.name),
        'occurred_at', v_e.created_at,
        'summary', jsonb_build_object('name', v_e.name, 'city', v_e.city, 'interest', to_jsonb(v_e.interest),
                                      'platform', v_e.platform, 'sub_source', 'explorer_app')));
    ELSE
      RAISE EXCEPTION 'unknown_source_table' USING ERRCODE = '22023';
  END CASE;
END;
$fn$;

-- Copied from 20290221104847_issue_4847_m54_flows_followons.sql; #4847 M56: only a flow response's booking is a flow booking.
CREATE OR REPLACE FUNCTION public.flows_booking_carry(p_submission uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('is_flow', true, 'books_as', (
           SELECT i.books_as FROM public.crm_record_icps x JOIN public.crm_icps i ON i.pipeline = x.pipeline AND i.id = x.icp
            WHERE x.record_id = s.crm_record_id AND x.pipeline = 'hosts' AND x.is_main))
    FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
   WHERE s.id = p_submission AND f.kind = 'flow' AND public.flows_is_flow_version(s.form_version_id) AND s.created_at > now() - interval '7 days'
$$;

-- Copied from 20290221104847_issue_4847_m54_flows_followons.sql; #4847 M56: a moved form's flow version counts.
CREATE OR REPLACE FUNCTION public.flows_question_set_reach(p_pipeline text, p_icp text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE rb public.grading_rubrics; v_cards integer; v_flows jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = p_pipeline AND r.icp = p_icp;
  -- Cards graded by this set: open cards whose main host type it is (a re-score uses it).
  SELECT count(*) INTO v_cards FROM public.crm_record_icps x JOIN public.crm_records c ON c.id = x.record_id
   WHERE x.pipeline = p_pipeline AND x.icp = p_icp AND x.is_main AND c.deleted_at IS NULL;
  -- Flows that ask it, in their draft or their live version.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'status', f.status) ORDER BY f.name), '[]'::jsonb)
    INTO v_flows FROM public.forms f
   WHERE rb.id IS NOT NULL AND f.kind = 'flow' AND f.status <> 'archived'
     AND (EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(f.draft->'steps', '[]'::jsonb)) s WHERE s->>'question_set_id' = rb.id::text)
          OR EXISTS (SELECT 1 FROM public.form_versions v, jsonb_array_elements(COALESCE(v.definition->'steps', '[]'::jsonb)) s
                      WHERE v.id = public.flows_live_version(f.id) AND s->>'question_set_id' = rb.id::text));
  RETURN jsonb_build_object('cards', v_cards, 'flows', jsonb_array_length(v_flows), 'flow_list', v_flows);
END;
$fn$;

-- Copied from 20290220104847_issue_4847_m53_flows_admin_reads.sql; #4847 M56: the live version of a flow is its flow version; each row says whether it is in use, moved, and why a form was not moved.
CREATE OR REPLACE FUNCTION public.flows_list(p_status text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_rows jsonb; v_kpis jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  IF p_status IS NOT NULL AND p_status NOT IN ('draft','live','paused','archived') THEN
    RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(r ORDER BY r->>'updated_at' DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object(
      'id', f.id, 'key', f.key, 'name', f.name, 'kind', f.kind, 'status', f.status, 'audience', f.audience,
      'live_version', (SELECT v.version FROM public.form_versions v
                         WHERE v.id = CASE WHEN f.kind = 'flow' THEN public.flows_live_version(f.id) ELSE f.live_version_id END),
      'use_flow', f.use_flow, 'moved', f.moved_at IS NOT NULL, 'in_use', public.flows_in_use(f.id), 'template', f.template,
      'not_moved', (SELECT m.reasons FROM public.flows_form_moves m WHERE m.form_id = f.id AND m.outcome = 'left_as_form'),
      'made_of', CASE WHEN f.kind = 'flow' THEN
          (SELECT COALESCE(jsonb_agg(s.value->>'type' ORDER BY s.ord), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(f.draft->'steps', '[]'::jsonb)) WITH ORDINALITY s(value, ord))
        ELSE NULL END,
      'shows_on', CASE WHEN f.kind = 'flow' THEN
          (SELECT COALESCE(jsonb_agg(DISTINCT e.value->>'kind'), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(f.draft->'entry_points', '[]'::jsonb)) e(value))
        ELSE NULL END,
      -- Final test P3: the three flows made here live on the website's own booking pages (mingla-marketing
      -- lib/flows/address.ts FLOW_HOME_PAGES), so the list says so instead of "Not on any page".
      'home_page', CASE f.key WHEN 'book-a-call-website' THEN '/schedule' WHEN 'creators-call' THEN '/schedule/creators'
                              WHEN 'locals-call' THEN '/schedule/locals' END,
      'subs_7d', (SELECT count(*) FROM public.form_submissions s
                   WHERE s.form_id = f.id AND NOT s.is_test AND s.created_at >= now() - interval '7 days'),
      'owner_email', f.owner_email,
      'updated_at', f.updated_at
    ) AS r
    FROM public.forms f
    WHERE (p_status IS NULL AND f.status <> 'archived') OR f.status = p_status
  ) q;
  SELECT jsonb_build_object(
    'live', (SELECT count(*) FROM public.forms WHERE status = 'live'),
    'flows', (SELECT count(*) FROM public.forms WHERE kind = 'flow' AND status <> 'archived'),
    'responses_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.created_at >= now() - interval '7 days'),
    'no_card_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.crm_record_id IS NULL
                    AND s.created_at >= now() - interval '7 days')) INTO v_kpis;
  RETURN jsonb_build_object('rows', v_rows, 'kpis', v_kpis, 'can_edit', public.forms_can_edit(), 'switch', public.flows_switch_state(),
                            'is_admin', public.is_admin_user());   -- #4847 M56: the Google conversions card (it was on Forms)
END;
$fn$;

-- Copied from 20290220104847_issue_4847_m53_flows_admin_reads.sql; #4847 M56: the live flow version of a moved form is its flow version; each version says whether it is a flow (a form version cannot be restored into a flow).
CREATE OR REPLACE FUNCTION public.flows_versions(p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_rows jsonb; v_live uuid;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT CASE WHEN f.kind = 'flow' THEN public.flows_live_version(f.id) ELSE f.live_version_id END INTO v_live FROM public.forms f WHERE f.id = p_form;
  IF NOT FOUND THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', v.id, 'version', v.version, 'published_at', v.published_at, 'reason', v.publish_reason,
      'who', (SELECT u.email FROM auth.users u WHERE u.id = v.published_by), 'is_live', v.id = v_live, 'is_flow', v.definition->>'schema' = 'flow/1',
      'definition', v.definition) ORDER BY v.version DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT * FROM public.form_versions x WHERE x.form_id = p_form ORDER BY x.version DESC LIMIT 30) v;
  RETURN v_rows;
END;
$fn$;

-- Copied from 20290114114847_issue_4847_m14_doors_rotation_scheduler.sql; #4847 M56: grade C never goes to /start (it 404s): the default, and a page set to /start, go to /host/get (Get Mingla Host).
CREATE OR REPLACE FUNCTION public.scheduler_qualify(p_booking_icp text, p_answers jsonb, p_form_submission uuid DEFAULT NULL,
                                         p_country text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_icp text; rb public.grading_rubrics; v_version uuid; v_rec uuid; v_known jsonb := '{}'::jsonb;
        v_all jsonb; v_ask jsonb; v_country text; v_score jsonb; v_act jsonb; v_talk jsonb;
BEGIN
  v_icp := public.crm_4571_booking_icp(p_booking_icp);
  IF v_icp IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));   -- no ICP: the page's own scheduler
  END IF;
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = 'hosts' AND r.icp = v_icp;
  v_version := rb.live_version_id;
  IF v_version IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));
  END IF;
  -- Came from a form: the card's answers carry over, so only what is missing is asked.
  IF p_form_submission IS NOT NULL THEN
    SELECT s.crm_record_id INTO v_rec FROM public.form_submissions s WHERE s.id = p_form_submission;
    IF v_rec IS NOT NULL THEN
      SELECT COALESCE(jsonb_object_agg(q.key, a.answer_key), '{}'::jsonb) INTO v_known
        FROM public.crm_grade_answers a JOIN public.grading_questions q ON q.id = a.question_id
       WHERE a.record_id = v_rec AND a.pipeline = 'hosts' AND a.confirmed
         AND (a.expires_at IS NULL OR a.expires_at > now());
    END IF;
  END IF;
  v_all := public.grading_4847_version_json(v_version)->'questions';
  -- Only real answers to this rubric's questions count; anything else is asked again.
  SELECT v_known || COALESCE(jsonb_object_agg(x.key, x.value), '{}'::jsonb) INTO v_known
    FROM jsonb_each(CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END) x
   WHERE jsonb_typeof(x.value) = 'string'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_all) e, jsonb_array_elements(e->'answers') a
                  WHERE e->>'key' = x.key AND a->>'key' = x.value #>> '{}');
  v_country := CASE WHEN p_country IN ('NG','US') THEN p_country ELSE 'NG' END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', e->>'key', 'wording', e->>'form_wording',
           'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key',
                         'label', COALESCE(CASE v_country WHEN 'US' THEN a->>'us_band' ELSE a->>'ng_band' END, a->>'label'))
                         ORDER BY o) FROM jsonb_array_elements(e->'answers') WITH ORDINALITY x(a, o)))
           ORDER BY (e->>'order')::integer), '[]'::jsonb)
    INTO v_ask
    FROM jsonb_array_elements(v_all) e
   WHERE NOT (v_known ? (e->>'key'));
  IF jsonb_array_length(v_ask) > 0 THEN
    RETURN jsonb_build_object('questions', v_ask, 'next', NULL);
  END IF;
  v_score := public.grading_score(v_known, v_version);
  IF v_score->>'grade' IS NULL THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'next', jsonb_build_object('kind', 'slots'));
  END IF;
  SELECT x.grade_actions->(v_score->>'grade') INTO v_act FROM public.grading_rubric_versions x WHERE x.id = v_version;
  IF v_score->>'grade' IN ('A','B') THEN
    RETURN jsonb_build_object('questions', '[]'::jsonb, 'answers', v_known,
      'next', jsonb_build_object('kind', 'slots', 'scheduler_key', CASE WHEN v_act->'dest'->>'kind' = 'scheduler' THEN v_act->'dest'->>'scheduler_key' END));
  END IF;
  -- C: the walkthrough, Start free and a small 15-minute "Talk to someone anyway" (Q13).
  SELECT x.grade_actions->'C'->'talk' INTO v_talk FROM public.grading_rubric_versions x WHERE x.id = v_version;
  RETURN jsonb_build_object('questions', '[]'::jsonb, 'answers', v_known,
    'next', jsonb_build_object('kind', 'walkthrough',
      'url', CASE WHEN v_act->'dest'->>'kind' = 'page' AND COALESCE(v_act->'dest'->>'url', '') !~* '^https?://(www\.)?usemingla\.com/start/?([?#].*)?$'
                   THEN v_act->'dest'->>'url' ELSE 'https://usemingla.com/host/get' END,
      'talk_scheduler_key', COALESCE(CASE WHEN v_act->'dest'->>'kind' = 'scheduler' THEN v_act->'dest'->>'scheduler_key' END, 'host-talk-15')));
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. The public projection: a flow in use is served as a flow; a moved form not in use is served as the form, exactly
--    as before (its form version); a flow not in use with no form version is not served.
-- ---------------------------------------------------------------------------
-- Copied from 20290221104847_issue_4847_m54_flows_followons.sql; #4847 M56: served by flows_in_use.
CREATE OR REPLACE FUNCTION public.site_public_forms() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_object_agg(f.id, CASE
           WHEN f.kind = 'flow' AND public.flows_in_use(f.id) THEN
             public.site_public_form(fv.definition) || jsonb_build_object(
               'id', f.id, 'key', f.key, 'name', f.name, 'version', fv.version, 'template', f.template,
               'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current))
             || jsonb_build_object('kind', 'flow', 'audience', f.audience, 'flow', public.flows_public_definition(fv.definition, f.audience))
           ELSE
             public.site_public_form(lv.definition) || jsonb_build_object(
               'id', f.id, 'key', f.key, 'name', f.name, 'version', lv.version, 'template', f.template,
               'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current))
             -- Retest 2 P3-3: a moved form still served as the form says so, so /apply/<its key> can open it while the
             -- site's content is catching up with its switch-over (never a 404).
             || CASE WHEN f.kind = 'flow' AND f.moved_at IS NOT NULL THEN jsonb_build_object('moved', true) ELSE '{}'::jsonb END
           END), '{}'::jsonb)
    FROM public.forms f
    LEFT JOIN public.form_versions lv ON lv.id = f.live_version_id
    LEFT JOIN public.form_versions fv ON fv.id = public.flows_live_version(f.id)
   WHERE f.status = 'live'
     AND (   (f.kind = 'form' AND lv.id IS NOT NULL)
          OR (f.kind = 'flow' AND public.flows_in_use(f.id) AND fv.id IS NOT NULL)
          OR (f.kind = 'flow' AND NOT public.flows_in_use(f.id) AND f.moved_at IS NOT NULL AND lv.id IS NOT NULL
              AND lv.definition->>'schema' IS DISTINCT FROM 'flow/1'))
$$;

-- Final gate 4 P2-F5-1: one moved form's entry of the public projection, read now. The site reads it only when a
-- visitor's Send on a moved form was refused because its flow is in use (the switch-over), never on a plain visit, and
-- through a 5-second shared cache: one row, never the whole site. The same entry site_public_forms() gives for that form
-- (the flow when it is in use, else the form with the moved mark); NULL for any key that is not a live moved form. It is
-- the anonymous site_public_content's own data, sliced to one form, so it is readable by the same roles.
CREATE OR REPLACE FUNCTION public.site_public_form_now(p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
           WHEN public.flows_in_use(f.id) THEN
             CASE WHEN fv.id IS NOT NULL THEN
               public.site_public_form(fv.definition) || jsonb_build_object(
                 'id', f.id, 'key', f.key, 'name', f.name, 'version', fv.version, 'template', f.template,
                 'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current))
               || jsonb_build_object('kind', 'flow', 'audience', f.audience, 'flow', public.flows_public_definition(fv.definition, f.audience))
             END
           WHEN lv.id IS NOT NULL AND lv.definition->>'schema' IS DISTINCT FROM 'flow/1' THEN
             public.site_public_form(lv.definition) || jsonb_build_object(
               'id', f.id, 'key', f.key, 'name', f.name, 'version', lv.version, 'template', f.template,
               'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current))
             || jsonb_build_object('moved', true)
         END
    FROM public.forms f
    LEFT JOIN public.form_versions lv ON lv.id = f.live_version_id
    LEFT JOIN public.form_versions fv ON fv.id = public.flows_live_version(f.id)
   WHERE f.key = p_key AND f.status = 'live' AND f.kind = 'flow' AND f.moved_at IS NOT NULL
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.site_public_form_now(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_public_form_now(text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Run the move
-- ---------------------------------------------------------------------------
LOCK TABLE public.forms IN SHARE ROW EXCLUSIVE MODE;
SELECT public.flows_s6_migrate_forms();
SELECT public.flows_s6_make_flows();

COMMIT;
