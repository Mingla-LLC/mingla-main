-- Issue #4847 M51: Flows, the data foundation (build stage S1 of the approved Flows spec,
-- its 23-gap addendum and the build plan; comments on #4847, 16 Dec 2026).
--
-- A flow IS a form. Rather than a parallel flows table (Constitution rules 2 and 8), the
-- forms library gains a kind:
--   * forms.kind 'flow' marks a flow; every existing row stays 'form'. Same id, key, slugs,
--     versions, submissions, sessions, ad subjects (form:<id>), automations.form_id and lead
--     events, so a form moved into a flow (S6) keeps its history with no data move.
--   * forms.status gains 'paused'; forms.audience gains 'none' (flows only).
--   * forms gains the flow owner, watchers and the "who owns new cards" rule
--     (person | country_rotation | up_for_grabs) (gap 3).
--   * form_versions are the immutable flow versions. For a flow, definition is the published
--     snapshot {schema:'flow/1', steps, design, entry_points, tracking}; publish_reason is
--     required (published_by and published_at already exist). forms.draft is the draft.
--   * Steps live in the version JSON: details, questions (graded: a grading rubric id and
--     version, i.e. a shared question set; or plain), route (ordered paths, conditions,
--     flow-only actions, a mandatory Otherwise last), booking (a booking_scheduler_profiles
--     key), page (blocks) and handoff. Entry points live in the version too; an own-page
--     entry point keeps form_page_slugs (old slugs stay as history and redirect).
--   * flows_definition_problems() checks the shape on every draft write (trigger) and the
--     publish rules (section 9 of the spec) on every flow version insert (trigger), so no
--     caller, old or new, can store a broken flow.
--
-- Responses (gap 1): form_submissions and form_sessions gain path, step_reached and
-- entry_point; form_submissions also gains ending and booking_key. The view flow_responses
-- reads both tables: one row per submission (response_id = the submission id) plus one per
-- session that never became a submission (response_id = the session id). flow_id and
-- flow_version_id are form_id and form_version_id. Every existing id is untouched.
--
-- Sources: crm_records.source and crm_vocab() add website, call, agent, qr, flow (gap 15);
-- leads.sources, lead_events.source and leads_filter_normalize add flow (gap 11).
--
-- Link tokens (gaps 5 and 20): flow_link_tokens holds the outreach link token (one card, one
-- channel, masked prefill) and the hand-off token. Only the SHA-256 of the token is stored.
-- 14-day expiry, used_at, revoke. It is NOT the staff set-up request token. Staff (CRM area)
-- issue and revoke; the service role issues for the system and reads the masked preview
-- (flow_token_preview: "Tolu B.", "+234 ••• 4418"); unknown, expired or revoked returns NULL.
--
-- Roles (gap 18): flows are the Website area (forms_can_edit), as forms are today. Issuing a
-- link token is a card action, so it is the CRM area (crm_ctx). Every flow create, draft save,
-- settings save, publish, status change, token issue and revoke takes a reason and writes an
-- admin_audit_log entry (the crm_4847_reason / crm_4847_audit pattern of grading_rubric_save).
--
-- Not here (S2 and later): the server rules that write responses, cards, grades, bookings and
-- tokens' first use; the renderer; the builder UI. Old admin_form_* RPCs cannot store a flow:
-- the triggers refuse a non-flow definition on a flow and a flow definition on a form.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_flows_foundation.implementor.pg17.test.sql):
-- Invariant I-4847-FLOW-RESPONSES-ARE-SUBMISSIONS (#4847): flow_responses returns every form_submissions row with its own id and values
-- Invariant I-4847-FLOW-ROUTE-HAS-OTHERWISE (#4847): a published flow version has an Otherwise last on every Route and an ending on every way
-- Invariant I-4847-FLOW-TOKEN-MASKED-ONLY (#4847): flow_link_tokens stores only a token hash and is read only through the masked, service-role preview
--
-- Probe (read-only, before apply; every count must be 0):
--   select count(*) from public.forms where status not in ('draft','live','archived') or audience not in ('host','creator','local');
--   select count(*) from public.crm_records where source is not null and source not in
--     ('place_pool','instagram','tiktok','referral','event','inbound','winback','booking','ad','free_tool',
--      'unfinished_form','outreach','host_app','scheduler');
--   select count(*) from public.leads where not (sources <@ array['form','book_a_call','tool','beta']);
--   select to_regclass('public.flow_link_tokens'), to_regclass('public.flow_responses');  -- both null
--
-- ROLLBACK (manual; fails while flow rows or new source values exist, clear those first):
--   DROP VIEW public.flow_responses; DROP TABLE public.flow_link_tokens;
--   DROP FUNCTION public.flow_token_preview(text), public.flow_token_mark_used(text),
--     public.flow_token_revoke(uuid,text), public.flow_token_issue(text,uuid,uuid,uuid,text,text),
--     public.flow_token_issue_system(text,uuid,uuid,uuid,text), public.flows_token_make(text,uuid,uuid,uuid,text,text,text),
--     public.admin_flow_set_status(uuid,text,text), public.admin_flow_publish(uuid,integer,text),
--     public.admin_flow_save_settings(uuid,jsonb,text), public.admin_flow_save_draft(uuid,integer,jsonb,text),
--     public.admin_flow_create(text,text,text), public.flows_actor_email(),
--     public.flows_versions_guard(), public.flows_forms_guard(), public.flows_definition_problems(jsonb,boolean),
--     public.flows_blank_definition(), public.flows_mask_name(text), public.flows_mask_phone(text), public.flows_mask_email(text);
--   ALTER TABLE public.form_versions DROP COLUMN publish_reason;
--   ALTER TABLE public.form_submissions DROP COLUMN entry_point, DROP COLUMN path, DROP COLUMN step_reached,
--     DROP COLUMN ending, DROP COLUMN booking_key;
--   ALTER TABLE public.form_sessions DROP COLUMN entry_point, DROP COLUMN path, DROP COLUMN step_reached;
--   ALTER TABLE public.forms DROP COLUMN kind, owner_email, watcher_emails, new_card_owner_rule, new_card_owner_email
--     and restore forms_status_check / forms_audience_check from 20280712004452_issue_4452_forms_core.sql;
--   restore crm_records_source_check and crm_vocab from 20290114014847_issue_4847_m11_unfinished_forms_fix.sql,
--   leads_sources_check, lead_events_source_check and leads_filter_normalize from 20280712044452_issue_4452_leads.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Sources (gaps 11 and 15)
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_records DROP CONSTRAINT crm_records_source_check;
ALTER TABLE public.crm_records ADD CONSTRAINT crm_records_source_check CHECK (source IS NULL OR source IN
  ('place_pool','instagram','tiktok','referral','event','inbound',
   'winback','booking','ad','free_tool','unfinished_form','outreach','host_app','scheduler',
   'website','call','agent','qr','flow'));

-- Copied from 20290114014847_issue_4847_m11_unfinished_forms_fix.sql; M51 adds five sources.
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
      {"id": "scheduler",       "label": "Scheduler"},
      {"id": "website",         "label": "Website"},
      {"id": "call",            "label": "Call"},
      {"id": "agent",           "label": "Agent"},
      {"id": "qr",              "label": "QR code"},
      {"id": "flow",            "label": "Flow"}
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

ALTER TABLE public.leads DROP CONSTRAINT leads_sources_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_sources_check
  CHECK (cardinality(sources) >= 1 AND sources <@ ARRAY['form','book_a_call','tool','beta','flow']);
ALTER TABLE public.lead_events DROP CONSTRAINT lead_events_source_check;
ALTER TABLE public.lead_events ADD CONSTRAINT lead_events_source_check
  CHECK (source IN ('form','book_a_call','tool','beta','flow'));

-- Copied from 20280712044452_issue_4452_leads.sql; M51 lets the Leads filter ask for 'flow'.
CREATE OR REPLACE FUNCTION public.leads_filter_normalize(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
DECLARE
  v_out jsonb := '{}'::jsonb;
  v_k text;
  v_v jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) = 'null' THEN RETURN v_out; END IF;
  IF jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023'; END IF;
  FOR v_k, v_v IN SELECT key, value FROM jsonb_each(p) LOOP
    CONTINUE WHEN jsonb_typeof(v_v) = 'null';
    CASE v_k
      WHEN 'q' THEN
        IF jsonb_typeof(v_v) <> 'string' OR length(btrim(v_v #>> '{}')) NOT BETWEEN 1 AND 80 THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object('q', lower(btrim(v_v #>> '{}')));
      WHEN 'labels', 'sources' THEN
        IF jsonb_typeof(v_v) <> 'array' OR jsonb_array_length(v_v) = 0 OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(v_v) x WHERE jsonb_typeof(x) <> 'string'
                OR (v_k = 'labels' AND x #>> '{}' NOT IN ('host','creator','local','explorer'))
                OR (v_k = 'sources' AND x #>> '{}' NOT IN ('form','book_a_call','tool','beta','flow'))) THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object(v_k, (SELECT jsonb_agg(DISTINCT x ORDER BY x) FROM jsonb_array_elements(v_v) x));
      WHEN 'form_id' THEN
        IF jsonb_typeof(v_v) <> 'string' OR (v_v #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object('form_id', v_v);
      WHEN 'page_path' THEN
        IF jsonb_typeof(v_v) <> 'string' OR (v_v #>> '{}') !~ '^/' OR length(v_v #>> '{}') > 300 THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object('page_path', v_v);
      WHEN 'utm_source', 'utm_campaign' THEN
        IF jsonb_typeof(v_v) <> 'string' OR length(btrim(v_v #>> '{}')) NOT BETWEEN 1 AND 150 THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object(v_k, lower(btrim(v_v #>> '{}')));
      WHEN 'click_source' THEN
        IF jsonb_typeof(v_v) <> 'string' OR (v_v #>> '{}') NOT IN ('meta','google','tiktok','snap','reddit') THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object('click_source', v_v);
      WHEN 'from', 'to' THEN
        IF jsonb_typeof(v_v) <> 'string' OR NOT public.forms_real_date(v_v #>> '{}') THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object(v_k, v_v);
      WHEN 'consent', 'in_pipeline' THEN
        IF jsonb_typeof(v_v) <> 'string' OR (v_v #>> '{}') NOT IN ('yes','no') THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object(v_k, v_v);
      WHEN 'email_status' THEN
        IF jsonb_typeof(v_v) <> 'string'
           OR (v_v #>> '{}') NOT IN ('unsubscribed','follow_ups_active','follow_ups_stopped','emailed','never_emailed') THEN
          RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_object('email_status', v_v);
      WHEN 'show_test' THEN
        IF jsonb_typeof(v_v) <> 'boolean' THEN RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023'; END IF;
        IF v_v = 'true'::jsonb THEN v_out := v_out || '{"show_test":true}'::jsonb; END IF;
      ELSE
        RAISE EXCEPTION 'bad_filter' USING ERRCODE = '22023';
    END CASE;
  END LOOP;
  RETURN v_out;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 2. A flow is a form: forms gains the flow fields
-- ---------------------------------------------------------------------------
ALTER TABLE public.forms
  ADD COLUMN kind text NOT NULL DEFAULT 'form' CHECK (kind IN ('form','flow')),
  ADD COLUMN owner_email text CHECK (owner_email IS NULL OR (owner_email = lower(btrim(owner_email))
                                     AND owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  ADD COLUMN watcher_emails text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(watcher_emails) <= 20),
  ADD COLUMN new_card_owner_rule text CHECK (new_card_owner_rule IS NULL OR new_card_owner_rule IN ('person','country_rotation','up_for_grabs')),
  ADD COLUMN new_card_owner_email text CHECK (new_card_owner_email IS NULL OR (new_card_owner_email = lower(btrim(new_card_owner_email))
                                              AND new_card_owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'));
ALTER TABLE public.forms
  ADD CONSTRAINT forms_flow_owner_rule CHECK (kind = 'form' OR new_card_owner_rule IS NOT NULL),
  ADD CONSTRAINT forms_owner_rule_person CHECK ((new_card_owner_rule = 'person') = (new_card_owner_email IS NOT NULL)
                                                OR (new_card_owner_rule IS NULL AND new_card_owner_email IS NULL)),
  ADD CONSTRAINT forms_flow_only_fields CHECK (kind = 'flow' OR (owner_email IS NULL AND cardinality(watcher_emails) = 0
                                               AND new_card_owner_rule IS NULL));
ALTER TABLE public.forms DROP CONSTRAINT forms_status_check;
ALTER TABLE public.forms ADD CONSTRAINT forms_status_check CHECK (status IN ('draft','live','paused','archived'));
ALTER TABLE public.forms ADD CONSTRAINT forms_paused_flow CHECK (status <> 'paused' OR (kind = 'flow' AND live_version_id IS NOT NULL));
ALTER TABLE public.forms DROP CONSTRAINT forms_audience_check;
ALTER TABLE public.forms ADD CONSTRAINT forms_audience_check CHECK (audience IN ('host','creator','local','none'));
ALTER TABLE public.forms ADD CONSTRAINT forms_audience_none_flow CHECK (audience <> 'none' OR kind = 'flow');
CREATE INDEX forms_kind_idx ON public.forms (kind, status, updated_at DESC);
COMMENT ON COLUMN public.forms.kind IS
  '#4847 M51: form or flow. A flow is a form whose draft and versions hold a flow/1 definition (steps, design, entry points, tracking). Only form -> flow is allowed.';
COMMENT ON COLUMN public.forms.new_card_owner_rule IS
  '#4847 M51 gap 3: who owns a new card made by this flow: a person (new_card_owner_email), the country rotation, or up for grabs. A matched card keeps its owner.';

ALTER TABLE public.form_versions
  ADD COLUMN publish_reason text CHECK (publish_reason IS NULL OR char_length(publish_reason) BETWEEN 1 AND 300);
COMMENT ON COLUMN public.form_versions.publish_reason IS
  '#4847 M51: why a flow version was published (required for a flow; NULL for form versions published before Flows).';

-- ---------------------------------------------------------------------------
-- 3. Responses (gap 1): new columns, no data move
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_submissions
  ADD COLUMN entry_point text CHECK (entry_point IS NULL OR entry_point IN
    ('own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent')),
  ADD COLUMN path jsonb CHECK (path IS NULL OR (jsonb_typeof(path) = 'array' AND jsonb_array_length(path) <= 40)),
  ADD COLUMN step_reached text CHECK (step_reached IS NULL OR step_reached ~ '^[a-z][a-z0-9_]{0,39}$'),
  ADD COLUMN ending text CHECK (ending IS NULL OR ending ~ '^[a-z][a-z0-9_]{0,39}$'),
  ADD COLUMN booking_key text CHECK (booking_key IS NULL OR char_length(booking_key) BETWEEN 1 AND 120);
ALTER TABLE public.form_sessions
  ADD COLUMN entry_point text CHECK (entry_point IS NULL OR entry_point IN
    ('own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent')),
  ADD COLUMN path jsonb CHECK (path IS NULL OR (jsonb_typeof(path) = 'array' AND jsonb_array_length(path) <= 40)),
  ADD COLUMN step_reached text CHECK (step_reached IS NULL OR step_reached ~ '^[a-z][a-z0-9_]{0,39}$');
COMMENT ON COLUMN public.form_submissions.path IS '#4847 M51: the flow step ids this response went through, in order.';
COMMENT ON COLUMN public.form_submissions.booking_key IS '#4847 M51: the booking this response made (growth-tools-book), when it made one.';

-- One row per response. A finished run is its submission (response_id = submission id);
-- a run that never became a submission is its session (response_id = session id).
CREATE VIEW public.flow_responses WITH (security_invoker = true) AS
  SELECT s.id                AS response_id,
         'submission'::text  AS response_kind,
         s.id                AS submission_id,
         ss.id               AS session_id,
         s.form_id,
         s.form_id           AS flow_id,
         s.form_version_id,
         s.form_version_id   AS flow_version_id,
         f.kind              AS flow_kind,
         'finished'::text    AS state,
         COALESCE(ss.came_back, false) AS came_back,
         s.lead_label,
         s.name, s.email, s.phone_e164, s.phone_country, s.answers,
         s.crm_record_id, s.routing_status, s.lead_event_id,
         s.page_path, s.placement, s.utm_source, s.utm_medium, s.utm_campaign, s.click_source,
         s.is_test,
         COALESCE(s.entry_point, ss.entry_point) AS entry_point,
         COALESCE(s.path, ss.path)               AS path,
         COALESCE(s.step_reached, ss.step_reached) AS step_reached,
         s.ending, s.booking_key,
         s.created_at,
         COALESCE(ss.finished_at, s.created_at) AS finished_at,
         GREATEST(s.updated_at, ss.last_activity_at) AS last_activity_at
    FROM public.form_submissions s
    JOIN public.forms f ON f.id = s.form_id
    LEFT JOIN LATERAL (SELECT x.* FROM public.form_sessions x WHERE x.submission_id = s.id
                        ORDER BY x.finished_at DESC NULLS LAST, x.id LIMIT 1) ss ON true
  UNION ALL
  SELECT x.id, 'session', NULL, x.id,
         x.form_id, x.form_id, x.form_version_id, x.form_version_id, f.kind,
         CASE x.status WHEN 'open' THEN 'in_progress' WHEN 'unfinished' THEN 'stopped' ELSE x.status END,
         x.came_back,
         f.audience,
         x.name, x.email, x.phone_e164, x.phone_country, x.answers,
         x.crm_record_id, NULL, NULL,
         x.page_path, x.placement, x.utm_source, x.utm_medium, x.utm_campaign, x.ad->>'click_source',
         x.is_test,
         x.entry_point, x.path, x.step_reached, NULL, NULL,
         x.created_at, x.finished_at, x.last_activity_at
    FROM public.form_sessions x
    JOIN public.forms f ON f.id = x.form_id
   WHERE x.submission_id IS NULL;
REVOKE ALL ON public.flow_responses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.flow_responses TO service_role;
COMMENT ON VIEW public.flow_responses IS
  '#4847 M51 gap 1: Flows responses, a view over form_submissions and form_sessions (no data move; every id is kept). security_invoker; service role only.';

-- ---------------------------------------------------------------------------
-- 4. The flow definition: shape on every write, the publish rules on every version
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_blank_definition() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT '{"schema":"flow/1","steps":[{"id":"step_1","type":"page","blocks":[]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb
$$;

-- Returns [] or [{path, code}]. p_publish adds the section 9 publish rules (blocking).
-- SECURITY DEFINER (final test P0-1): the publish rules read grading_rubric_versions and booking_scheduler_profiles,
-- which signed-in users cannot read, and Admin calls this as the signed-in user (Publish tab). A signed-in caller
-- must be able to edit flows (forms_can_edit, the Website area). Not checked inside a trigger (the forms and
-- form_versions guards run for whoever may write those rows; their own RLS and RPC gates decide that) or with no
-- user (the service role, migrations). anon and PUBLIC never execute it.
CREATE FUNCTION public.flows_definition_problems(p jsonb, p_publish boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_err jsonb := '[]'::jsonb;
  v_steps jsonb; v_s jsonb; v_i integer; v_n integer;
  v_ids text[] := '{}'; v_types text[] := '{}';
  v_p jsonb; v_j integer; v_np integer; v_c jsonb; v_a jsonb; v_b jsonb; v_e jsonb;
  v_next text; v_idx integer; v_graded_before boolean; v_has_next boolean; v_own integer := 0;
  v_ep_ids text[] := '{}';
  c_types constant text[] := ARRAY['details','questions','route','booking','page','handoff'];
  c_endings constant text[] := ARRAY['page','booking','handoff'];
  c_conditions constant text[] := ARRAY['grade','answer','host_type','entry_point','country','city','card_stage','contact_rule'];
  c_actions constant text[] := ARRAY['start_automation','assign_if_no_owner','ad_event'];
  c_blocks constant text[] := ARRAY['heading','text','video','list','button'];
  c_handoff constant text[] := ARRAY['host_app','host_web','explorer_app','link'];
  c_entry constant text[] := ARRAY['own_page','website_block','popup','outreach_link','ad','qr','tool_report','host_app','call','agent'];
  c_id constant text := '^[a-z][a-z0-9_]{0,39}$';
BEGIN
  IF pg_catalog.pg_trigger_depth() = 0 AND auth.uid() IS NOT NULL AND NOT COALESCE(public.forms_can_edit(), false) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' OR p->>'schema' IS DISTINCT FROM 'flow/1' THEN
    RETURN jsonb_build_array(jsonb_build_object('path', 'schema', 'code', 'not_a_flow'));
  END IF;
  IF octet_length(p::text) > 204800 THEN
    v_err := v_err || jsonb_build_object('path', '', 'code', 'too_large');
  END IF;
  FOREACH v_next IN ARRAY ARRAY['design','tracking'] LOOP
    IF p ? v_next AND jsonb_typeof(p->v_next) <> 'object' THEN
      v_err := v_err || jsonb_build_object('path', v_next, 'code', 'bad_' || v_next);
    END IF;
  END LOOP;
  v_steps := p->'steps';
  IF jsonb_typeof(v_steps) IS DISTINCT FROM 'array' OR jsonb_array_length(v_steps) NOT BETWEEN 1 AND 40 THEN
    RETURN v_err || jsonb_build_object('path', 'steps', 'code', 'bad_steps');
  END IF;
  v_n := jsonb_array_length(v_steps);

  -- Pass 1: ids and types.
  FOR v_i IN 0 .. v_n - 1 LOOP
    v_s := v_steps->v_i;
    IF jsonb_typeof(v_s) <> 'object' OR COALESCE(v_s->>'id', '') !~ c_id THEN
      RETURN v_err || jsonb_build_object('path', format('steps.%s.id', v_i), 'code', 'bad_step_id');
    END IF;
    IF (v_s->>'id') = ANY (v_ids) THEN
      v_err := v_err || jsonb_build_object('path', format('steps.%s.id', v_i), 'code', 'duplicate_step_id');
    END IF;
    IF NOT (COALESCE(v_s->>'type', '') = ANY (c_types)) THEN
      RETURN v_err || jsonb_build_object('path', format('steps.%s.type', v_i), 'code', 'bad_step_type');
    END IF;
    v_ids := v_ids || (v_s->>'id');
    v_types := v_types || (v_s->>'type');
  END LOOP;

  -- Pass 2: each step.
  v_graded_before := false;
  FOR v_i IN 0 .. v_n - 1 LOOP
    v_s := v_steps->v_i;
    v_has_next := false;
    IF v_s ? 'next' AND jsonb_typeof(v_s->'next') <> 'null' THEN
      v_has_next := true;
      IF v_s->>'type' = 'route' THEN
        v_err := v_err || jsonb_build_object('path', format('steps.%s.next', v_i), 'code', 'route_uses_paths');
      ELSIF p_publish THEN
        v_idx := array_position(v_ids, v_s->>'next');
        IF v_idx IS NULL OR v_idx - 1 <= v_i THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.next', v_i), 'code', 'bad_next');
        END IF;
      END IF;
    END IF;

    CASE v_s->>'type'
      WHEN 'questions' THEN
        IF COALESCE(v_s->>'mode', '') NOT IN ('graded','plain') THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.mode', v_i), 'code', 'bad_questions_mode');
        ELSIF v_s->>'mode' = 'graded' THEN
          IF p_publish AND NOT EXISTS (
               SELECT 1 FROM public.grading_rubric_versions rv
                WHERE rv.rubric_id::text = v_s->>'question_set_id'
                  AND rv.version::text = v_s->>'question_set_version') THEN
            v_err := v_err || jsonb_build_object('path', format('steps.%s.question_set_id', v_i), 'code', 'question_set_missing');
          END IF;
          v_graded_before := true;
        ELSIF p_publish AND (jsonb_typeof(v_s->'questions') IS DISTINCT FROM 'array' OR jsonb_array_length(v_s->'questions') = 0) THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.questions', v_i), 'code', 'questions_empty');
        END IF;
      WHEN 'booking' THEN
        IF p_publish AND NOT EXISTS (SELECT 1 FROM public.booking_scheduler_profiles b WHERE b.key = v_s->>'calendar_key') THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.calendar_key', v_i), 'code', 'calendar_missing');
        END IF;
      WHEN 'handoff' THEN
        IF NOT (COALESCE(v_s->>'target', '') = ANY (c_handoff)) THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.target', v_i), 'code', 'bad_handoff_target');
        END IF;
      WHEN 'page' THEN
        IF v_s ? 'blocks' AND (jsonb_typeof(v_s->'blocks') <> 'array' OR jsonb_array_length(v_s->'blocks') > 30) THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.blocks', v_i), 'code', 'bad_blocks');
        ELSE
          FOR v_j IN 0 .. COALESCE(jsonb_array_length(v_s->'blocks'), 0) - 1 LOOP
            v_b := v_s->'blocks'->v_j;
            IF jsonb_typeof(v_b) <> 'object' OR NOT (COALESCE(v_b->>'type', '') = ANY (c_blocks)) THEN
              v_err := v_err || jsonb_build_object('path', format('steps.%s.blocks.%s', v_i, v_j), 'code', 'bad_block');
            ELSIF v_b->>'type' = 'button' AND p_publish THEN
              v_idx := array_position(v_ids, v_b->'to'->>'next');
              IF NOT ((v_idx IS NOT NULL AND v_idx - 1 > v_i)
                      OR (COALESCE(v_b->'to'->>'link', '') ~ '^https://[^[:space:]]{3,}$' AND length(v_b->'to'->>'link') <= 500)
                      OR COALESCE(v_b->'to'->>'handoff', '') = ANY (c_handoff)) THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.blocks.%s.to', v_i, v_j), 'code', 'button_needs_destination');
              END IF;
            END IF;
          END LOOP;
        END IF;
      WHEN 'route' THEN
        IF jsonb_typeof(v_s->'paths') IS DISTINCT FROM 'array' OR jsonb_array_length(v_s->'paths') NOT BETWEEN 1 AND 12 THEN
          v_err := v_err || jsonb_build_object('path', format('steps.%s.paths', v_i), 'code', 'bad_paths');
        ELSE
          v_np := jsonb_array_length(v_s->'paths');
          v_has_next := true;
          FOR v_j IN 0 .. v_np - 1 LOOP
            v_p := v_s->'paths'->v_j;
            -- Actions: flow-only ones (gap 8). "Set the stage" is not a Route action (gap 4).
            FOR v_a IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_p->'actions') = 'array' THEN v_p->'actions' ELSE '[]'::jsonb END) LOOP
              IF NOT (COALESCE(v_a->>'kind', '') = ANY (c_actions)) THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s.actions', v_i, v_j), 'code', 'route_action_not_allowed');
              END IF;
            END LOOP;
            FOR v_c IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_p->'conditions') = 'array' THEN v_p->'conditions' ELSE '[]'::jsonb END) LOOP
              IF NOT (COALESCE(v_c->>'kind', '') = ANY (c_conditions)) THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s.conditions', v_i, v_j), 'code', 'bad_condition');
              ELSIF v_c->>'kind' = 'grade' AND NOT v_graded_before THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s.conditions', v_i, v_j), 'code', 'grade_without_graded_step');
              END IF;
            END LOOP;
            IF p_publish THEN
              IF COALESCE(v_p->'otherwise' = 'true'::jsonb, false) <> (v_j = v_np - 1) THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s', v_i, v_j), 'code', 'route_needs_otherwise_last');
              ELSIF v_j < v_np - 1 AND (jsonb_typeof(v_p->'conditions') IS DISTINCT FROM 'array' OR jsonb_array_length(v_p->'conditions') = 0) THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s.conditions', v_i, v_j), 'code', 'path_needs_condition');
              END IF;
              v_idx := array_position(v_ids, v_p->>'next');
              IF v_idx IS NULL OR v_idx - 1 <= v_i THEN
                v_err := v_err || jsonb_build_object('path', format('steps.%s.paths.%s.next', v_i, v_j), 'code', 'bad_next');
              END IF;
            END IF;
          END LOOP;
        END IF;
      ELSE NULL;
    END CASE;

    -- A way that stops here must stop on an ending.
    IF p_publish AND NOT v_has_next AND NOT ((v_s->>'type') = ANY (c_endings)) THEN
      v_err := v_err || jsonb_build_object('path', format('steps.%s', v_i), 'code', 'no_ending');
    END IF;
  END LOOP;

  -- Entry points.
  IF p ? 'entry_points' THEN
    IF jsonb_typeof(p->'entry_points') <> 'array' OR jsonb_array_length(p->'entry_points') > 30 THEN
      v_err := v_err || jsonb_build_object('path', 'entry_points', 'code', 'bad_entry_points');
    ELSE
      FOR v_j IN 0 .. jsonb_array_length(p->'entry_points') - 1 LOOP
        v_e := p->'entry_points'->v_j;
        IF jsonb_typeof(v_e) <> 'object' OR COALESCE(v_e->>'id', '') !~ c_id OR (v_e->>'id') = ANY (v_ep_ids)
           OR NOT (COALESCE(v_e->>'kind', '') = ANY (c_entry)) THEN
          v_err := v_err || jsonb_build_object('path', format('entry_points.%s', v_j), 'code', 'bad_entry_point');
        ELSE
          v_ep_ids := v_ep_ids || (v_e->>'id');
          IF v_e->>'kind' = 'own_page' THEN
            v_own := v_own + 1;
            IF COALESCE(v_e->>'slug', '') !~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$' THEN
              v_err := v_err || jsonb_build_object('path', format('entry_points.%s.slug', v_j), 'code', 'bad_slug');
            END IF;
          END IF;
        END IF;
      END LOOP;
      IF v_own > 1 THEN v_err := v_err || jsonb_build_object('path', 'entry_points', 'code', 'one_own_page'); END IF;
    END IF;
  END IF;

  -- The score is never shown to visitors.
  IF p->'design'->'show_score' = 'true'::jsonb THEN
    v_err := v_err || jsonb_build_object('path', 'design.show_score', 'code', 'score_shown');
  END IF;
  RETURN v_err;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_blank_definition(), public.flows_definition_problems(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_blank_definition(), public.flows_definition_problems(jsonb, boolean) TO authenticated, service_role;

-- No caller, old RPC or new, can store a broken flow or put a flow definition on a form.
CREATE FUNCTION public.flows_forms_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE v_problems jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.kind = 'flow' AND NEW.kind <> 'flow' THEN
    RAISE EXCEPTION 'flow_kind_fixed' USING ERRCODE = '22023';
  END IF;
  IF NEW.kind = 'flow' THEN
    v_problems := public.flows_definition_problems(NEW.draft, false);
    IF jsonb_array_length(v_problems) > 0 THEN
      RAISE EXCEPTION 'flow_definition_invalid' USING ERRCODE = '22023', DETAIL = v_problems::text;
    END IF;
  ELSIF NEW.draft->>'schema' = 'flow/1' THEN
    RAISE EXCEPTION 'flow_definition_on_form' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_forms_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER forms_flow_guard BEFORE INSERT OR UPDATE OF kind, draft ON public.forms
  FOR EACH ROW EXECUTE FUNCTION public.flows_forms_guard();

CREATE FUNCTION public.flows_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE v_kind text; v_problems jsonb;
BEGIN
  SELECT f.kind INTO v_kind FROM public.forms f WHERE f.id = NEW.form_id;
  IF v_kind = 'flow' THEN
    IF NEW.publish_reason IS NULL THEN
      RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
    END IF;
    v_problems := public.flows_definition_problems(NEW.definition, true);
    IF jsonb_array_length(v_problems) > 0 THEN
      RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_problems::text;
    END IF;
  ELSIF NEW.definition->>'schema' = 'flow/1' THEN
    RAISE EXCEPTION 'flow_definition_on_form' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_versions_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER form_versions_flow_guard BEFORE INSERT ON public.form_versions
  FOR EACH ROW EXECUTE FUNCTION public.flows_versions_guard();

-- ---------------------------------------------------------------------------
-- 5. Staff RPCs: the Website area (forms_can_edit), each with a reason and an audit entry
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_actor_email() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_email text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.forms_can_edit() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF COALESCE(v_email, '') = '' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  RETURN v_email;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_actor_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_actor_email() TO service_role;

CREATE FUNCTION public.admin_flow_create(p_name text, p_audience text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_name text := btrim(COALESCE(p_name, ''));
  v_base text; v_key text; v_n integer := 1; v_id uuid;
BEGIN
  IF length(v_name) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'bad_name' USING ERRCODE = '22023'; END IF;
  IF p_audience IS NULL OR p_audience NOT IN ('host','creator','local','none') THEN RAISE EXCEPTION 'bad_audience' USING ERRCODE = '22023'; END IF;
  v_base := public.forms_slugify(v_name);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('forms_key:' || v_base, 0));
  v_key := v_base;
  WHILE EXISTS (SELECT 1 FROM public.forms WHERE key = v_key) LOOP
    v_n := v_n + 1;
    v_key := left(v_base, 40) || '-' || v_n;
  END LOOP;
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, owner_email, created_by, updated_by)
  VALUES (v_key, v_name, p_audience, 'flow', public.flows_blank_definition(), 'up_for_grabs', v_actor, auth.uid(), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.crm_4847_audit(v_actor, 'flow.create', 'flow', v_id::text,
    jsonb_build_object('key', v_key, 'audience', p_audience), v_reason);
  RETURN jsonb_build_object('id', v_id, 'key', v_key, 'draft_rev', 1);
END;
$fn$;

CREATE FUNCTION public.admin_flow_save_draft(p_form_id uuid, p_expected_rev integer, p_draft jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_f public.forms; v_problems jsonb;
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND OR v_f.kind <> 'flow' THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.status = 'archived' THEN RAISE EXCEPTION 'flow_archived' USING ERRCODE = '22023'; END IF;
  IF v_f.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'flow_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  v_problems := public.flows_definition_problems(p_draft, false);
  IF jsonb_array_length(v_problems) > 0 THEN
    RAISE EXCEPTION 'flow_definition_invalid' USING ERRCODE = '22023', DETAIL = v_problems::text;
  END IF;
  UPDATE public.forms SET draft = p_draft, draft_rev = draft_rev + 1, updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;
  PERFORM public.crm_4847_audit(v_actor, 'flow.save_draft', 'flow', p_form_id::text,
    jsonb_build_object('draft_rev', v_f.draft_rev + 1), v_reason);
  RETURN jsonb_build_object('draft_rev', v_f.draft_rev + 1, 'problems', public.flows_definition_problems(p_draft, true));
END;
$fn$;

-- p_settings: any of name, audience, owner_email, watcher_emails, new_card_owner_rule, new_card_owner_email.
CREATE FUNCTION public.admin_flow_save_settings(p_form_id uuid, p_settings jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_f public.forms; v_k text;
  v_name text; v_aud text; v_owner text; v_watch text[]; v_rule text; v_rule_email text; v_e text;
BEGIN
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'bad_settings' USING ERRCODE = '22023'; END IF;
  FOR v_k IN SELECT jsonb_object_keys(p_settings) LOOP
    IF v_k NOT IN ('name','audience','owner_email','watcher_emails','new_card_owner_rule','new_card_owner_email') THEN
      RAISE EXCEPTION 'bad_settings' USING ERRCODE = '22023', DETAIL = v_k;
    END IF;
  END LOOP;
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND OR v_f.kind <> 'flow' THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  v_name := CASE WHEN p_settings ? 'name' THEN btrim(COALESCE(p_settings->>'name', '')) ELSE v_f.name END;
  v_aud := CASE WHEN p_settings ? 'audience' THEN p_settings->>'audience' ELSE v_f.audience END;
  v_owner := CASE WHEN p_settings ? 'owner_email' THEN lower(btrim(p_settings->>'owner_email')) ELSE v_f.owner_email END;
  v_watch := CASE WHEN p_settings ? 'watcher_emails' AND jsonb_typeof(p_settings->'watcher_emails') = 'array'
                  THEN ARRAY(SELECT DISTINCT lower(btrim(x)) FROM jsonb_array_elements_text(p_settings->'watcher_emails') x)
                  WHEN p_settings ? 'watcher_emails' THEN NULL ELSE v_f.watcher_emails END;
  v_rule := CASE WHEN p_settings ? 'new_card_owner_rule' THEN p_settings->>'new_card_owner_rule' ELSE v_f.new_card_owner_rule END;
  v_rule_email := CASE WHEN v_rule <> 'person' THEN NULL
                       WHEN p_settings ? 'new_card_owner_email' THEN lower(btrim(p_settings->>'new_card_owner_email'))
                       ELSE v_f.new_card_owner_email END;
  IF length(v_name) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'bad_name' USING ERRCODE = '22023'; END IF;
  IF v_aud IS NULL OR v_aud NOT IN ('host','creator','local','none') THEN RAISE EXCEPTION 'bad_audience' USING ERRCODE = '22023'; END IF;
  IF v_watch IS NULL THEN RAISE EXCEPTION 'bad_watchers' USING ERRCODE = '22023'; END IF;
  IF v_rule IS NULL OR v_rule NOT IN ('person','country_rotation','up_for_grabs') THEN RAISE EXCEPTION 'bad_owner_rule' USING ERRCODE = '22023'; END IF;
  IF v_rule = 'person' AND v_rule_email IS NULL THEN RAISE EXCEPTION 'bad_owner_rule' USING ERRCODE = '22023'; END IF;
  -- Every named person is an active team member or admin.
  FOREACH v_e IN ARRAY (v_watch || ARRAY[v_owner, v_rule_email]) LOOP
    CONTINUE WHEN v_e IS NULL;
    -- The team directory (admins and team members, #3802) is the one reader of the team table (final test: the #3802
    -- team-table inventory stays as it is).
    IF NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_e AND d.status = 'active') THEN
      RAISE EXCEPTION 'not_on_team' USING ERRCODE = '22023', DETAIL = v_e;
    END IF;
  END LOOP;
  UPDATE public.forms
     SET name = v_name, audience = v_aud, owner_email = v_owner, watcher_emails = v_watch,
         new_card_owner_rule = v_rule, new_card_owner_email = v_rule_email, updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;
  PERFORM public.crm_4847_audit(v_actor, 'flow.save_settings', 'flow', p_form_id::text,
    jsonb_build_object('before', jsonb_build_object('name', v_f.name, 'audience', v_f.audience, 'owner_email', v_f.owner_email,
                         'watcher_emails', to_jsonb(v_f.watcher_emails), 'new_card_owner_rule', v_f.new_card_owner_rule,
                         'new_card_owner_email', v_f.new_card_owner_email),
                       'after', jsonb_build_object('name', v_name, 'audience', v_aud, 'owner_email', v_owner,
                         'watcher_emails', to_jsonb(v_watch), 'new_card_owner_rule', v_rule, 'new_card_owner_email', v_rule_email)),
    v_reason);
  RETURN jsonb_build_object('id', p_form_id, 'new_card_owner_rule', v_rule);
END;
$fn$;

CREATE FUNCTION public.admin_flow_publish(p_form_id uuid, p_expected_rev integer, p_reason text) RETURNS jsonb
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
                          live_version_id = v_vid, updated_by = auth.uid(), updated_at = now()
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

-- live <-> paused, anything -> archived, archived -> paused (has a version) or draft (never published).
CREATE FUNCTION public.admin_flow_set_status(p_form_id uuid, p_status text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := public.crm_4847_reason(p_reason);
  v_f public.forms; v_ok boolean;
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND OR v_f.kind <> 'flow' THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  v_ok := CASE p_status
    WHEN 'live'     THEN v_f.status = 'paused' AND v_f.live_version_id IS NOT NULL
    WHEN 'paused'   THEN v_f.status IN ('live','archived') AND v_f.live_version_id IS NOT NULL
    WHEN 'archived' THEN v_f.status <> 'archived'
    WHEN 'draft'    THEN v_f.status = 'archived' AND v_f.live_version_id IS NULL
    ELSE false END;
  IF NOT COALESCE(v_ok, false) THEN RAISE EXCEPTION 'bad_status_change' USING ERRCODE = '22023'; END IF;
  UPDATE public.forms
     SET status = p_status, archived_at = CASE WHEN p_status = 'archived' THEN now() END,
         updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;
  PERFORM public.crm_4847_audit(v_actor, 'flow.status', 'flow', p_form_id::text,
    jsonb_build_object('from', v_f.status, 'to', p_status), v_reason);
  RETURN jsonb_build_object('id', p_form_id, 'status', p_status);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_flow_create(text, text, text), public.admin_flow_save_draft(uuid, integer, jsonb, text),
  public.admin_flow_save_settings(uuid, jsonb, text), public.admin_flow_publish(uuid, integer, text),
  public.admin_flow_set_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_flow_create(text, text, text), public.admin_flow_save_draft(uuid, integer, jsonb, text),
  public.admin_flow_save_settings(uuid, jsonb, text), public.admin_flow_publish(uuid, integer, text),
  public.admin_flow_set_status(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Link tokens: the outreach link and the hand-off (gaps 5 and 20)
-- ---------------------------------------------------------------------------
CREATE TABLE public.flow_link_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('outreach','handoff')),
  token_sha256  text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  form_id       uuid NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,
  crm_record_id uuid REFERENCES public.crm_records(id) ON DELETE CASCADE,
  submission_id uuid REFERENCES public.form_submissions(id) ON DELETE SET NULL,
  channel       text CHECK (channel IS NULL OR channel IN ('email','whatsapp','instagram_dm','tiktok_dm','phone','in_person','sms','agent','link')),
  created_by    text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 254),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  used_at       timestamptz,
  revoked_at    timestamptz,
  revoked_by    text,
  CONSTRAINT flow_link_tokens_expiry CHECK (expires_at > created_at AND expires_at <= created_at + interval '14 days'),
  CONSTRAINT flow_link_tokens_outreach_card CHECK (kind <> 'outreach' OR crm_record_id IS NOT NULL),
  CONSTRAINT flow_link_tokens_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX flow_link_tokens_card_idx ON public.flow_link_tokens (crm_record_id, created_at DESC) WHERE crm_record_id IS NOT NULL;
CREATE INDEX flow_link_tokens_submission_idx ON public.flow_link_tokens (submission_id) WHERE submission_id IS NOT NULL;
ALTER TABLE public.flow_link_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flow_link_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.flow_link_tokens TO service_role;
COMMENT ON TABLE public.flow_link_tokens IS
  '#4847 M51 gaps 5 and 20: Flows outreach-link and hand-off tokens. Only the SHA-256 of the token is kept; 14-day expiry. Not the staff set-up request token. RLS on, no policies; read only through flow_token_preview (masked, service role).';

CREATE FUNCTION public.flows_mask_name(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN w IS NULL OR cardinality(w) = 0 THEN NULL
              WHEN cardinality(w) = 1 THEN left(w[1], 40)
              ELSE left(w[1], 40) || ' ' || upper(left(w[cardinality(w)], 1)) || '.' END
    FROM (SELECT array_remove(regexp_split_to_array(btrim(regexp_replace(COALESCE(p, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), ' '), '') AS w) x
$$;

CREATE FUNCTION public.flows_mask_phone(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN length(d) < 7 THEN NULL
    WHEN btrim(COALESCE(p, '')) !~ '^\+' THEN '••• ' || right(d, 4)
    ELSE '+' || left(d, CASE
        WHEN left(d, 1) IN ('1','7') THEN 1
        WHEN left(d, 2) IN ('20','27','30','31','32','33','34','36','39','40','41','43','44','45','46','47','48','49',
                            '51','52','53','54','55','56','57','58','60','61','62','63','64','65','66','81','82','84','86',
                            '90','91','92','93','94','95','98') THEN 2
        ELSE 3 END) || ' ••• ' || right(d, 4)
  END
  FROM (SELECT regexp_replace(COALESCE(p, ''), '[^0-9]', '', 'g') AS d) x
$$;

CREATE FUNCTION public.flows_mask_email(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN COALESCE(p, '') !~ '^[^[:space:]@]+@[^[:space:]@]+$' THEN NULL
              ELSE left(lower(btrim(p)), 1) || '•••@' || split_part(lower(btrim(p)), '@', 2) END
$$;
REVOKE ALL ON FUNCTION public.flows_mask_name(text), public.flows_mask_phone(text), public.flows_mask_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_mask_name(text), public.flows_mask_phone(text), public.flows_mask_email(text) TO service_role;

-- The one writer. Returns the token once; only its hash is stored.
CREATE FUNCTION public.flows_token_make(p_kind text, p_form_id uuid, p_crm_record_id uuid, p_submission_id uuid,
                                        p_channel text, p_actor text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_token text; v_id uuid; v_exp timestamptz;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('outreach','handoff') THEN RAISE EXCEPTION 'bad_kind' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.forms f WHERE f.id = p_form_id AND f.kind = 'flow' AND f.status = 'live') THEN
    RAISE EXCEPTION 'flow_not_live' USING ERRCODE = '22023';
  END IF;
  IF p_crm_record_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = p_crm_record_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'card_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF p_kind = 'outreach' AND p_crm_record_id IS NULL THEN RAISE EXCEPTION 'card_required' USING ERRCODE = '22023'; END IF;
  IF p_submission_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.id = p_submission_id AND s.form_id = p_form_id) THEN
    RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_token := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  INSERT INTO public.flow_link_tokens (kind, token_sha256, form_id, crm_record_id, submission_id, channel, created_by)
  VALUES (p_kind, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_form_id, p_crm_record_id, p_submission_id, p_channel, p_actor)
  RETURNING id, expires_at INTO v_id, v_exp;
  PERFORM public.crm_4847_audit(p_actor, 'flow.token_issue', 'flow_token', v_id::text,
    jsonb_build_object('kind', p_kind, 'form_id', p_form_id, 'crm_record_id', p_crm_record_id, 'channel', p_channel), p_reason);
  RETURN jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_token_make(text, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- Staff and the agent (a card action: the CRM area, crm_ctx).
CREATE FUNCTION public.flow_token_issue(p_kind text, p_form_id uuid, p_crm_record_id uuid, p_submission_id uuid,
                                        p_channel text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; v_reason text := public.crm_4847_reason(p_reason);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN public.flows_token_make(p_kind, p_form_id, p_crm_record_id, p_submission_id, p_channel,
                                 v.actor_email || CASE WHEN v.via IS NOT NULL THEN ' via ' || v.via ELSE '' END, v_reason);
END;
$fn$;

-- The system (an ending's hand-off; edge functions with the service role).
CREATE FUNCTION public.flow_token_issue_system(p_kind text, p_form_id uuid, p_crm_record_id uuid, p_submission_id uuid,
                                               p_channel text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.flows_token_make(p_kind, p_form_id, p_crm_record_id, p_submission_id, p_channel, 'system', NULL) $$;

CREATE FUNCTION public.flow_token_revoke(p_token_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; v_reason text := public.crm_4847_reason(p_reason);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  UPDATE public.flow_link_tokens SET revoked_at = now(), revoked_by = v.actor_email
   WHERE id = p_token_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'token_not_found' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'flow.token_revoke', 'flow_token', p_token_id::text, '{}'::jsonb, v_reason);
  RETURN jsonb_build_object('id', p_token_id, 'revoked', true);
END;
$fn$;

-- The masked preview: NULL unless the token is known, unexpired and not revoked.
CREATE FUNCTION public.flow_token_preview(p_token text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE t public.flow_link_tokens; s public.form_submissions; r public.crm_records; f public.forms;
        v_name text; v_phone text; v_email text;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.flow_link_tokens x
   WHERE x.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     AND x.revoked_at IS NULL AND x.expires_at > now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = t.form_id;
  IF t.submission_id IS NOT NULL THEN SELECT * INTO s FROM public.form_submissions x WHERE x.id = t.submission_id; END IF;
  IF t.crm_record_id IS NOT NULL THEN SELECT * INTO r FROM public.crm_records x WHERE x.id = t.crm_record_id AND x.deleted_at IS NULL; END IF;
  v_name := COALESCE(s.name, public.crm_4847_person_name(r.contact));
  v_phone := COALESCE(s.phone_e164, (SELECT i.value FROM public.crm_record_identifiers i
                                      WHERE i.record_id = r.id AND i.kind = 'phone' ORDER BY i.created_at, i.id LIMIT 1));
  v_email := COALESCE(s.email, (SELECT i.value_key FROM public.crm_record_identifiers i
                                 WHERE i.record_id = r.id AND i.kind = 'email' ORDER BY i.created_at, i.id LIMIT 1));
  RETURN jsonb_build_object(
    'kind', t.kind, 'flow_key', f.key, 'expires_at', t.expires_at, 'used', t.used_at IS NOT NULL,
    'known_card', t.crm_record_id IS NOT NULL,
    'masked', jsonb_strip_nulls(jsonb_build_object(
      'name', public.flows_mask_name(v_name), 'phone', public.flows_mask_phone(v_phone), 'email', public.flows_mask_email(v_email))));
END;
$fn$;

-- First use is stamped; a later use keeps the first time.
CREATE FUNCTION public.flow_token_mark_used(p_token text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH u AS (
    UPDATE public.flow_link_tokens x SET used_at = COALESCE(x.used_at, now())
     WHERE p_token ~ '^[A-Za-z0-9_-]{43}$'
       AND x.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
       AND x.revoked_at IS NULL AND x.expires_at > now()
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

REVOKE ALL ON FUNCTION public.flow_token_issue(text, uuid, uuid, uuid, text, text), public.flow_token_revoke(uuid, text),
  public.flow_token_issue_system(text, uuid, uuid, uuid, text), public.flow_token_preview(text),
  public.flow_token_mark_used(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flow_token_issue(text, uuid, uuid, uuid, text, text), public.flow_token_revoke(uuid, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.flow_token_issue_system(text, uuid, uuid, uuid, text), public.flow_token_preview(text),
  public.flow_token_mark_used(text) TO service_role;

COMMIT;
