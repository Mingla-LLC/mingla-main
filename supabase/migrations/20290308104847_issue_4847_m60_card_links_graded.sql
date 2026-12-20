-- #4847 M60 (spec revision 2, approved by Seth 19 Dec 2026 with every default: G-1..G-6, clubs preset restaurant_bar,
-- C-1 creators-call links only, C-2 the booking "Make a card" opens the response panel): every lead graded on its card,
-- one Responses home, one Creators view.
--
-- What it does, in plain words:
--   1. card_links is the one owner of each response's card status (form_submissions, form_sessions without a
--      submission, web tool reports, Explorer app sign-ups, Book a call bookings that are not a flow response, and
--      Creator Programme members). card_link_write is its only writer; it keeps every mirror in step in the same
--      transaction (form_submissions / form_sessions / leads crm_record_id, tool_report_cards, creator_program_cards).
--      card_link_guard refuses any other write to those columns (card_link_writer_only).
--   2. card_link_resolve matches by email, phone or handle only (never a name), follows merged cards, skips archived and
--      deleted ones, and gives two_match (a person picks) when two cards hold the details.
--   3. card_make_graded is the only product card maker. A card is made only with an ICP, every rubric answer and a
--      seeding city; otherwise the response waits as needs_grading. card_made_graded_check (a deferred constraint
--      trigger) refuses at commit any product-source card that is not graded, so a path that skips the maker fails
--      loudly. Cards a person adds by hand (created_by is a team member) are not covered.
--   4. Rechecks (AFTER row triggers on the sources, identifiers, cards, pipelines and demos) keep links true; they only
--      link, never make. Kill switch ops_settings 'card_links_recheck' {"on": true}. The Programme trigger is not behind it.
--   5. card_links_drift() / card_links_audit() (nightly 03:50 UTC) count what is out of step; card_links_catch_up() links
--      old responses to existing cards (never makes, grades or moves a card).
--   6. Admin RPCs for Flows > Responses and the response panel (grade, make, link, unlink), the Creators board's
--      "New in the programme" column, and the free-tool "About your business" step (tool_about_questions/_save).
--   7. Book a call: the website flow gains graded steps for community_host and partner_org and a City step; the four
--      paid-host-demo forms become graded flows on that pattern; creators-call links only (card 'none'); every other
--      live flow gets its About you "Cards" value from the old make_or_match_card, once.
--   8. The beta programme and the hidden Leads list are retired: crm_beta_lead_to_host, crm_beta_leads_list,
--      admin_beta_leads_list, crm_4847_match_leads, crm_demo_create_record, admin_form_session_link_record,
--      admin_lead_link_crm and crm_4847_lead_link are dropped; the summaries lose their beta keys. beta_access_leads and
--      crm_records.beta_lead_id stay as read-only history.
--
-- The *_crm_record_id partial indexes are on small tables (form_submissions, form_sessions and leads: thousands of rows).
--
-- Invariant I-4847-CARD-LINK-ONE-WRITER (#4847): form_submissions/form_sessions/leads.crm_record_id, tool_report_cards.crm_record_id and creator_program_cards change only inside card_link_write
-- Invariant I-4847-CARD-LINK-LIVE (#4847): a response is not linked only while no live, unarchived card in its link pipelines holds its email, phone or handle (card_links_drift() = 0)
-- Invariant I-4847-CARD-LINK-NO-AUTOPICK (#4847): two or more matching cards give two_match; only a person picks
-- Invariant I-4847-CARD-LINK-NO-NAME (#4847): a name never adds a candidate
-- Invariant I-4847-CARD-MADE-GRADED (#4847): a card whose source is flow, website, ad, free_tool, unfinished_form, qr, inbound, scheduler, booking or creator_program is committed only with a main ICP, a region_id and a non-null grade in its pipeline; card_make_graded is the only product maker
-- Invariant I-4847-ONLY-FORMS-TOOLS-PROGRAM-MAKE-CARDS (#4847): book_call_leads, explorer_app_leads and form_sessions never make a card
--   enforced by supabase/migrations/__tests__/issue_4847_card_links.implementor.pg17.test.sql
--
-- Read-only probes (run before applying):
--   select f.key, f.kind, f.audience, f.status, f.use_flow, f.live_version_id from forms f
--    where f.key in ('book-a-call-website','creators-call') or f.key like 'paid-host-demo-%' order by 1;
--   select r.pipeline, r.icp, r.id, rv.version from grading_rubrics r join grading_rubric_versions rv on rv.id = r.live_version_id order by 1,2;
--   select 'subs_no_card' k, count(*) from form_submissions where crm_record_id is null and not is_test
--   union all select 'sessions_open', count(*) from form_sessions where submission_id is null and crm_record_id is null and (email is not null or phone_e164 is not null)
--   union all select 'tool_web', count(*) from tool_leads where lane='web' and nullif(btrim(email),'') is not null
--   union all select 'explorer', count(*) from explorer_app_leads
--   union all select 'book_call_alone', count(*) from book_call_leads where form_submission_id is null
--   union all select 'creators', count(*) from creator_profiles;
--   select count(*) from admin_team_directory() where email in ('flows@usemingla.com','forms@usemingla.com','tools@usemingla.com','system@usemingla.com','program@usemingla.com'); -- 0
-- After applying: select public.card_links_catch_up(500, true); then real calls to remaining = 0; then
--   select public.card_links_audit();  -- drift 0, ungraded 0
--
-- Rollback (manual, in order; no data is deleted by this migration except the retired functions):
--   DROP TRIGGER card_made_graded_check ON crm_records; DROP TRIGGER card_link_guard ON form_submissions, form_sessions,
--   leads, tool_report_cards; DROP TRIGGER card_link_guard_cpc ON creator_program_cards; DROP the recheck triggers
--   (card_link_src_* , card_link_ident, card_link_card, card_link_pipe, card_link_demo, creator_program_joined*);
--   unschedule issue_4847_card_links_audit; DROP FUNCTION the card_* / lead_grade_check / flows_response_* /
--   creator_program_* / tool_about_* functions added here; DROP TABLE card_links_audit_runs, creator_program_cards,
--   card_links; restore from their files: flows_card_for_response, flows_step (20290219104847 and later), forms_route_submission
--   (20290114204847), forms_session_make_card and forms_sessions_sweep (20290223104847), tool_report_card and its trigger
--   (20290225104847), flows_responses_list / flows_response_detail(uuid) (20290220104847), flows_list (20290223104847),
--   flows_versions_guard (20290219104847), crm_record_create_core (20290219104847), crm_home_summary / crm_team_summary
--   (20290115084847), crm_team_pulse (20281130124571); recreate the dropped functions from their files. form versions
--   published here stay as history; set forms.live_version_id / flow_version_id back to the previous version by hand.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.card_links (
  source_table  text NOT NULL CHECK (source_table IN ('form_submissions','form_sessions','tool_leads','explorer_app_leads','book_call_leads','creator_profiles')),
  source_id     uuid NOT NULL,
  door          text NOT NULL CHECK (char_length(door) BETWEEN 1 AND 64),
  makes         text CHECK (makes IS NULL OR makes IN ('hosts','creators')),
  link_pipes    text[] NOT NULL CHECK (link_pipes <@ ARRAY['hosts','creators']::text[]),
  state         text NOT NULL CHECK (state IN ('on_card','two_match','needs_grading','no_card','response_only','test','no_details')),
  record_id     uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  candidates    uuid[] NOT NULL DEFAULT '{}',
  by_hand       boolean NOT NULL DEFAULT false,
  linked_by     text,
  matched_on    text CHECK (matched_on IS NULL OR matched_on IN ('email','phone','handle','door','hand','made')),
  icp           text,
  grade         text CHECK (grade IS NULL OR grade IN ('A','B','C')),
  answers       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  region_id     uuid REFERENCES public.seeding_cities(id) ON DELETE SET NULL,
  country       text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  graded_by     text,
  graded_at     timestamptz,
  missing       text[] NOT NULL DEFAULT '{}',
  pre_cutover   boolean NOT NULL DEFAULT false,
  email_key     text,
  phone_key     text,
  phone_tail7   text,
  handle_key    text,
  checked_at    timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_table, source_id),
  CONSTRAINT card_links_on_card_has_record CHECK ((state = 'on_card') = (record_id IS NOT NULL)),
  CONSTRAINT card_links_two_match_two CHECK (state <> 'two_match' OR cardinality(candidates) >= 2),
  CONSTRAINT card_links_by_hand_on_card CHECK (NOT by_hand OR state = 'on_card'),
  CONSTRAINT card_links_needs_grading_makes CHECK (state <> 'needs_grading' OR makes IS NOT NULL),
  CONSTRAINT card_links_pre_cutover_never_grading CHECK (NOT pre_cutover OR state <> 'needs_grading')
);
CREATE INDEX card_links_email_key ON public.card_links (email_key) WHERE email_key IS NOT NULL;
CREATE INDEX card_links_phone_tail7 ON public.card_links (phone_tail7) WHERE phone_tail7 IS NOT NULL;
CREATE INDEX card_links_handle_key ON public.card_links (handle_key) WHERE handle_key IS NOT NULL;
CREATE INDEX card_links_record ON public.card_links (record_id) WHERE record_id IS NOT NULL;
CREATE INDEX card_links_candidates ON public.card_links USING gin (candidates) WHERE state = 'two_match';
CREATE INDEX card_links_waiting ON public.card_links (state, created_at DESC) WHERE state IN ('needs_grading','no_card','two_match');
ALTER TABLE public.card_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.card_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.card_links TO service_role;
COMMENT ON TABLE public.card_links IS
  '#4847 M60: the one owner of each response''s card status. Written only by card_link_write (and the grading columns by flows_response_grade); RLS on, no policies.';

CREATE TABLE public.creator_program_cards (
  creator_account_id uuid PRIMARY KEY REFERENCES public.creator_profiles(creator_account_id) ON DELETE CASCADE,
  record_id          uuid NOT NULL UNIQUE REFERENCES public.crm_records(id) ON DELETE CASCADE,
  linked_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.creator_program_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.creator_program_cards FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.creator_program_cards TO service_role;
COMMENT ON TABLE public.creator_program_cards IS
  '#4847 M60: the Creators card of each Creator Programme member. A mirror of card_links, written only by card_link_write.';

CREATE TABLE public.card_links_audit_runs (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at       timestamptz NOT NULL DEFAULT now(),
  drift    integer NOT NULL CHECK (drift >= 0),
  ungraded integer NOT NULL CHECK (ungraded >= 0),
  sample   jsonb NOT NULL DEFAULT '[]'::jsonb
);
ALTER TABLE public.card_links_audit_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.card_links_audit_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.card_links_audit_runs TO service_role;
COMMENT ON TABLE public.card_links_audit_runs IS '#4847 M60: the nightly card_links_audit() results (drift and ungraded counts).';

-- ---------------------------------------------------------------------------
-- 2. Changes to existing objects
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS form_submissions_crm_record ON public.form_submissions (crm_record_id) WHERE crm_record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS form_sessions_crm_record ON public.form_sessions (crm_record_id) WHERE crm_record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_crm_record ON public.leads (crm_record_id) WHERE crm_record_id IS NOT NULL;

-- The kill switch (ships on) and the cutover time (rows made before it are pre_cutover in the catch-up).
DO $ck$
DECLARE v_def text; v_inner text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
   WHERE c.conrelid = 'public.ops_settings'::regclass AND c.conname = 'ops_settings_key_check';
  IF v_def IS NULL OR position('card_links_recheck' IN v_def) > 0 THEN RETURN; END IF;
  v_inner := substring(v_def FROM '^CHECK \((.*)\)$');
  EXECUTE 'ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check';
  EXECUTE format('ALTER TABLE public.ops_settings ADD CONSTRAINT ops_settings_key_check CHECK (key = %L OR (%s))', 'card_links_recheck', v_inner);
END;
$ck$;
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('card_links_recheck', jsonb_build_object('on', true, 'since', now()), 'system')
ON CONFLICT (key) DO NOTHING;

-- crm_records.source gains creator_program.
DO $ck$
DECLARE v_name text;
BEGIN
  SELECT c.conname INTO v_name FROM pg_constraint c
   WHERE c.conrelid = 'public.crm_records'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%''place_pool''::text%'
     AND pg_get_constraintdef(c.oid) LIKE '%source%';
  IF v_name IS NOT NULL THEN EXECUTE format('ALTER TABLE public.crm_records DROP CONSTRAINT %I', v_name); END IF;
  ALTER TABLE public.crm_records ADD CONSTRAINT crm_records_source_check CHECK (source IS NULL OR source = ANY (ARRAY[
    'place_pool','instagram','tiktok','referral','event','inbound','winback','booking','ad','free_tool','unfinished_form',
    'outreach','host_app','scheduler','website','call','agent','qr','flow','creator_program']));
END;
$ck$;

-- The data-move log gains the catch-up.
ALTER TABLE public.crm_4847_move_runs DROP CONSTRAINT crm_4847_move_runs_kind_check;
ALTER TABLE public.crm_4847_move_runs ADD CONSTRAINT crm_4847_move_runs_kind_check CHECK (kind = ANY (ARRAY['demo_cards','leads','card_links']));
ALTER TABLE public.crm_4847_move_items
  ADD COLUMN IF NOT EXISTS source_table text,
  ADD COLUMN IF NOT EXISTS source_id uuid,
  ADD COLUMN IF NOT EXISTS prior_record_id uuid,
  ADD COLUMN IF NOT EXISTS prior_state text;
ALTER TABLE public.crm_4847_move_items DROP CONSTRAINT crm_4847_move_items_action_check;
ALTER TABLE public.crm_4847_move_items ADD CONSTRAINT crm_4847_move_items_action_check CHECK (action = ANY (ARRAY[
  'card_closed','steps_added','lead_linked','card_made','link_set','link_cleared','two_match']));

ALTER TABLE public.form_submissions DROP CONSTRAINT IF EXISTS form_submissions_card_action_check;
ALTER TABLE public.form_submissions ADD CONSTRAINT form_submissions_card_action_check CHECK (card_action IS NULL OR card_action = ANY (ARRAY[
  'made','matched','pipeline_added','reopened','unparked','noted','no_pipeline','test',
  'linked_by_hand','relinked','two_match','unlinked','needs_grading']));

ALTER TABLE public.tool_leads ADD COLUMN IF NOT EXISTS about jsonb
  CHECK (about IS NULL OR (jsonb_typeof(about) = 'object' AND octet_length(about::text) <= 4096));
COMMENT ON COLUMN public.tool_leads.about IS
  '#4847 M60 (G-3): the free tool''s "About your business" answers {icp, answers, country, region_id}, saved by tool_about_save.';

INSERT INTO public.crm_icp_doors (door, value, pipeline, icp, updated_by)
VALUES ('booking_icp', 'pricing', 'hosts', 'experience_host', 'system')
ON CONFLICT DO NOTHING;

-- #4847 M60 (Seth, 19 Dec): one city list for everything that asks where a lead is (the pipeline's region picker, the
-- City step, the Grade block, the free-tool About step): every seeding city, live first, then by name. No country
-- filter: a London or Paris lead is graded like a Lagos one. NG/US stays only for owner rotation and the band wording.
-- (Invariant I-4847-ONE-CITY-LIST is declared beside its test, issue_4847_card_links S-16.)
CREATE OR REPLACE FUNCTION public.crm_region_choices() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'country_code', c.country_code,
                                                        'is_live', c.is_live_for_consumers)
                                     ORDER BY c.is_live_for_consumers DESC, c.name, c.id)
                     FROM public.seeding_cities c), '[]'::jsonb)
$fn$;
REVOKE ALL ON FUNCTION public.crm_region_choices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_region_choices() TO service_role;

-- crm_config: copied from its latest body (20270831003802_issue_3802_wave4_agent_write_setup.sql); #4847 M60: its
-- regions are crm_region_choices().
CREATE OR REPLACE FUNCTION public.crm_config() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v     record;
  v_voc jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_voc := public.crm_vocab();
  RETURN jsonb_build_object(
    'me', jsonb_build_object(
      'email', v.actor_email,
      'display_name', public.crm_display_name(v.actor_email),
      'role', public.admin_team_role(),
      'can_delete', public.is_admin_user(),
      'can_add_region', public.is_admin_user()),
    'pipelines', jsonb_build_object(
      'hosts', public.crm_pipeline_def('hosts'),
      'creators', public.crm_pipeline_def('creators')),
    'channels', v_voc->'channels',
    'sources', v_voc->'sources',
    'reply_classes', v_voc->'reply_classes',
    'agreements', v_voc->'agreements',
    'regions', public.crm_region_choices(),
    'team', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('email', d.email, 'display_name', public.crm_display_name(d.email),
                                          'role', d.role, 'status', d.status)
                       ORDER BY (d.role = 'owner') DESC, d.email)
      FROM public.admin_team_directory() d), '[]'::jsonb),
    'limits', jsonb_build_object('bulk_max', 50));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.crm_config() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_config() TO authenticated, service_role;

-- The same list in the {id, name, country} shape the Grade block and the About step read.
CREATE OR REPLACE FUNCTION public.crm_region_city_choices() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r->>'id', 'name', r->>'name', 'country', r->>'country_code') ORDER BY o), '[]'::jsonb)
    FROM jsonb_array_elements(public.crm_region_choices()) WITH ORDINALITY t(r, o)
$fn$;
REVOKE ALL ON FUNCTION public.crm_region_city_choices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_region_city_choices() TO service_role;

-- The City question's answers: the one city list (crm_region_choices, in its order) as "Name, Country", then Somewhere
-- else (G-6: a country only, so the lead waits in Needs grading).
CREATE OR REPLACE FUNCTION public.flows_region_answers() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('key', r->>'id', 'label', (r->>'name') || COALESCE(', ' || sc.country, '')) ORDER BY o)
                     FROM jsonb_array_elements(public.crm_region_choices()) WITH ORDINALITY t(r, o)
                     JOIN public.seeding_cities sc ON sc.id = (r->>'id')::uuid), '[]'::jsonb)
         || '[{"key": "elsewhere", "label": "Somewhere else"}]'::jsonb
$fn$;
-- A plain question as it is offered now: a City question (answers_from = regions) takes the current city list.
CREATE OR REPLACE FUNCTION public.flows_live_question(p_q jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT CASE WHEN p_q->>'answers_from' = 'regions' THEN p_q || jsonb_build_object('answers', public.flows_region_answers()) ELSE p_q END
$fn$;
REVOKE ALL ON FUNCTION public.flows_region_answers(), public.flows_live_question(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_region_answers(), public.flows_live_question(jsonb) TO service_role;

-- flows_public_definition: copied from its latest body (20290224104847_issue_4847_m57_flows_field_shape.sql); #4847 M60:
-- the City question is served from the one city list.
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
          'fields', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', n.k, 'label', n.label, 'required', n.req)) ORDER BY n.o)
                       FROM (SELECT DISTINCT ON (r.k) r.k, r.label, r.req, r.o
                               FROM (SELECT CASE WHEN raw.k0 = 'brand' THEN 'business' ELSE raw.k0 END AS k,
                                            CASE WHEN jsonb_typeof(t.fl) = 'object' THEN t.fl->'label' END AS label,
                                            CASE WHEN jsonb_typeof(t.fl) = 'object' THEN t.fl->'required'
                                                 ELSE to_jsonb(raw.k0 IN ('whatsapp','email','name')) END AS req,
                                            t.o
                                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'fields') = 'array' THEN s->'fields' ELSE '[]'::jsonb END)
                                              WITH ORDINALITY AS t(fl, o),
                                            LATERAL (SELECT CASE jsonb_typeof(t.fl) WHEN 'string' THEN t.fl #>> '{}' WHEN 'object' THEN t.fl->>'key' END AS k0) raw) r
                              WHERE r.k IN ('whatsapp','email','name','business','city','social')
                              ORDER BY r.k, r.o) n)))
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
              -- #4847 M60: a City question (answers_from regions) offers the one city list as it is now.
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'questions') = 'array' THEN s->'questions' ELSE '[]'::jsonb END) q0,
                   LATERAL (SELECT public.flows_live_question(q0) AS q) lq), '[]'::jsonb)) END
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

-- flows_answer_lines: copied from its latest body (20290220104847_issue_4847_m53_flows_admin_reads.sql); #4847 M60: the
-- City answer reads as the city's name from the one city list.
CREATE OR REPLACE FUNCTION public.flows_answer_lines(p_version uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_def jsonb; v_s jsonb; v_a jsonb; v_q jsonb; v_qs jsonb; v_val jsonb; v_out jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_k text; v_e record;
  c_details constant jsonb := '{"business": "Business or brand", "city": "City", "social": "Social"}';
BEGIN
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN RETURN '[]'::jsonb; END IF;
  SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = p_version;
  FOR v_s IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_def->'steps') = 'array' THEN v_def->'steps' ELSE '[]'::jsonb END) LOOP
    v_a := p_answers->(v_s->>'id');
    CONTINUE WHEN jsonb_typeof(v_a) IS DISTINCT FROM 'object';
    v_seen := v_seen || (v_s->>'id');
    IF v_s->>'type' = 'questions' THEN
      v_qs := NULL;
      IF v_s->>'mode' = 'graded' THEN
        BEGIN
          v_qs := public.flows_public_questions(v_s->>'question_set_id', v_s->>'question_set_version');
        EXCEPTION WHEN OTHERS THEN v_qs := NULL;
        END;
      ELSE
        -- #4847 M60: a City question reads the one city list, so every city has its name.
        v_qs := (SELECT jsonb_agg(public.flows_live_question(q)) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_s->'questions') = 'array' THEN v_s->'questions' ELSE '[]'::jsonb END) q);
      END IF;
      FOR v_q IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_qs) = 'array' THEN v_qs ELSE '[]'::jsonb END) LOOP
        v_val := v_a->(v_q->>'key');
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null';
        v_out := v_out || jsonb_build_object('question', COALESCE(NULLIF(v_q->>'wording', ''), v_q->>'key'),
          'answer', (SELECT string_agg(COALESCE((SELECT o->>'label' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_q->'answers') = 'array' THEN v_q->'answers' ELSE '[]'::jsonb END) o
                                                  WHERE o->>'key' = x.k LIMIT 1), x.k), ', ' ORDER BY x.n)
                       FROM (SELECT t.k, t.n FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_val) = 'array' THEN v_val ELSE jsonb_build_array(v_val) END)
                               WITH ORDINALITY t(k, n)) x));
        v_a := v_a - (v_q->>'key');
      END LOOP;
      -- Retest P2-B: "What do you run?" in words, never "icp: events".
      IF jsonb_typeof(v_a->'icp') = 'string' THEN
        v_out := v_out || jsonb_build_object('question', 'What do you run?', 'answer', public.flows_icp_word(v_a->>'icp', v_s->'choices'));
        v_a := v_a - 'icp';
      END IF;
    ELSIF v_s->>'type' = 'details' AND jsonb_typeof(v_s->'form_fields') = 'array' THEN
      FOR v_q IN SELECT value FROM jsonb_array_elements(v_s->'form_fields') LOOP
        v_val := v_a->(v_q->>'key');
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null' OR v_q->>'type' IN ('name', 'email', 'phone');
        v_out := v_out || jsonb_build_object('question', COALESCE(NULLIF(v_q->>'label', ''), v_q->>'key'),
          'answer', CASE WHEN jsonb_typeof(v_val) = 'array' THEN (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(v_val) t)
                         WHEN jsonb_typeof(v_val) = 'string' THEN v_val #>> '{}' ELSE v_val::text END);
        v_a := v_a - (v_q->>'key');
      END LOOP;
    ELSIF v_s->>'type' = 'details' THEN
      FOR v_k IN SELECT jsonb_object_keys(c_details) LOOP
        v_val := v_a->v_k;
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null';
        v_out := v_out || jsonb_build_object('question', c_details->>v_k,
          'answer', CASE WHEN jsonb_typeof(v_val) = 'string' THEN v_val #>> '{}'
                         WHEN jsonb_typeof(v_val) = 'object' THEN (SELECT string_agg(t.value, ' ') FROM jsonb_each_text(v_val) t)
                         ELSE v_val::text END);
      END LOOP;
      v_a := '{}'::jsonb;   -- name, email and phone are shown as the contact
    END IF;
    -- What the version does not describe: its own key, as plain text.
    FOR v_e IN SELECT key, value FROM jsonb_each(v_a) LOOP
      CONTINUE WHEN jsonb_typeof(v_e.value) IN ('null', 'object');
      v_out := v_out || jsonb_build_object('question', CASE v_e.key WHEN 'icp' THEN 'What do you run?' ELSE replace(v_e.key, '_', ' ') END,
        'answer', CASE WHEN jsonb_typeof(v_e.value) = 'array' THEN (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(v_e.value) t)
                       WHEN v_e.key = 'icp' THEN public.flows_icp_word(v_e.value #>> '{}', NULL)
                       ELSE v_e.value #>> '{}' END);
    END LOOP;
  END LOOP;
  -- Steps the version does not have (an answer kept from an older version): plain text under the answer's own key.
  FOR v_e IN SELECT key, value FROM jsonb_each(p_answers) WHERE NOT (key = ANY (v_seen)) LOOP
    IF jsonb_typeof(v_e.value) = 'object' THEN
      v_out := v_out || COALESCE((SELECT jsonb_agg(jsonb_build_object('question', CASE i.key WHEN 'icp' THEN 'What do you run?' ELSE replace(i.key, '_', ' ') END,
                                                                       'answer', CASE i.key WHEN 'icp' THEN public.flows_icp_word(i.value, NULL) ELSE i.value END))
                                    FROM jsonb_each_text(v_e.value) i WHERE i.value IS NOT NULL AND i.value !~ '^[\[{]'), '[]'::jsonb);
    ELSIF jsonb_typeof(v_e.value) <> 'null' THEN
      v_out := v_out || jsonb_build_object('question', CASE v_e.key WHEN 'icp' THEN 'What do you run?' ELSE replace(v_e.key, '_', ' ') END,
                                           'answer', CASE v_e.key WHEN 'icp' THEN public.flows_icp_word(v_e.value #>> '{}', NULL) ELSE v_e.value #>> '{}' END);
    END IF;
  END LOOP;
  RETURN v_out;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Small helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.card_links_recheck_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'card_links_recheck'), false)
$$;

CREATE FUNCTION public.card_links_since() RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT (s.value->>'since')::timestamptz FROM public.ops_settings s WHERE s.key = 'card_links_recheck'), now())
$$;

-- The About you "Cards" value of a flow version ('hosts' | 'creators' | 'none'), or NULL when the version has none.
CREATE FUNCTION public.card_flow_card(p_version uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT st->>'card' FROM public.form_versions v,
         jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'steps') = 'array' THEN v.definition->'steps' ELSE '[]'::jsonb END) st
   WHERE v.id = p_version AND st->>'type' = 'details' AND st->>'card' IN ('hosts','creators','none')
   LIMIT 1
$$;

-- A card that is live in one of p_pipes, following merges (at most 5 hops); NULL when deleted, archived or elsewhere.
CREATE FUNCTION public.card_link_live_card(p_id uuid, p_pipes text[]) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE c public.crm_records; v_id uuid := p_id; v_hop integer := 0;
BEGIN
  LOOP
    EXIT WHEN v_id IS NULL OR v_hop > 5;
    SELECT * INTO c FROM public.crm_records r WHERE r.id = v_id;
    IF NOT FOUND OR c.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
    IF c.merged_into_id IS NOT NULL THEN v_id := c.merged_into_id; v_hop := v_hop + 1; CONTINUE; END IF;
    IF c.archived_at IS NOT NULL THEN RETURN NULL; END IF;
    IF c.pipeline = ANY (p_pipes) OR EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = ANY (p_pipes)) THEN
      RETURN c.id;
    END IF;
    RETURN NULL;
  END LOOP;
  RETURN NULL;
END;
$fn$;

-- The body of crm_identifier_hits (which does not change), changed so that (a) a card counts in any of p_pipes, by its
-- home pipeline or a crm_record_pipelines row; (b) each hit maps through merged_into_id; (c) archived and deleted cards
-- are dropped. A name is never an input.
CREATE FUNCTION public.card_link_hits(p_pipes text[], p_idents jsonb) RETURNS TABLE(record_id uuid, kind text, rule text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH want AS (
    SELECT e->>'kind' AS kind, e->>'value_key' AS value_key,
           CASE WHEN e->>'kind' = 'phone' THEN public.crm_phone_national(e->>'value_key') END AS national,
           (e->>'value_key') ~ '^[+]' AS intl
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_idents) = 'array' THEN p_idents ELSE '[]'::jsonb END) AS e
    WHERE e->>'kind' IN ('email','phone','handle') AND COALESCE(e->>'value_key', '') <> ''
  ),
  tail AS (
    SELECT w.value_key, right(w.national, 7) AS tail
    FROM want w WHERE w.kind = 'phone' AND w.national IS NOT NULL
    UNION
    SELECT w.value_key, right(public.crm_phone_national(k.k), 7)
    FROM want w
    CROSS JOIN LATERAL unnest(ARRAY[public.crm_ident_key('phone', '+' || w.national),
                                    public.crm_ident_key('phone', '+54' || w.national),
                                    public.crm_ident_key('phone', '+52' || w.national)]) AS k(k)
    WHERE w.kind = 'phone' AND NOT w.intl AND k.k IS NOT NULL
    UNION
    SELECT w.value_key, right(left(w.national, a.n) || '15' || substr(w.national, a.n + 1), 7)
    FROM want w CROSS JOIN unnest(ARRAY[2, 3, 4]) AS a(n)
    WHERE w.kind = 'phone' AND w.value_key ~ '^[+]54' AND char_length(w.national) = 10
  ),
  hit AS (
    SELECT i.record_id, i.kind, 'exact'::text AS rule
    FROM want w
    JOIN public.crm_record_identifiers i ON i.kind = w.kind AND i.value_key = w.value_key
    UNION
    SELECT i.record_id, i.kind, 'national_number'::text
    FROM want w
    JOIN tail t ON t.value_key = w.value_key
    JOIN public.crm_record_identifiers i
      ON i.kind = 'phone' AND w.kind = 'phone' AND i.value_key <> w.value_key
     AND right(i.national, 7) = t.tail
    WHERE i.national IS NOT NULL AND w.national IS NOT NULL
      AND CASE
            WHEN i.value_key ~ '^[+]' AND w.intl THEN false
            WHEN NOT (i.value_key ~ '^[+]') AND NOT w.intl THEN
              CASE WHEN char_length(i.national) <= char_length(w.national)
                   THEN char_length(i.national) >= 7 AND right(w.national, char_length(i.national)) = i.national
                   ELSE char_length(w.national) >= 7 AND right(i.national, char_length(w.national)) = w.national END
            WHEN w.intl THEN (char_length(i.national) >= 7 AND right(w.national, char_length(i.national)) = i.national)
                             OR public.crm_ident_key('phone', '+' || i.national) = w.value_key
                             OR public.crm_ident_key('phone', left(w.value_key, char_length(w.value_key) - char_length(w.national))
                                                             || i.national) = w.value_key
            ELSE (char_length(w.national) >= 7 AND right(i.national, char_length(w.national)) = w.national)
                 OR public.crm_ident_key('phone', '+' || w.national) = i.value_key
                 OR public.crm_ident_key('phone', left(i.value_key, char_length(i.value_key) - char_length(i.national))
                                                 || w.national) = i.value_key
          END
  )
  SELECT DISTINCT l.id, h.kind, h.rule
    FROM hit h
    CROSS JOIN LATERAL (SELECT public.card_link_live_card(h.record_id, p_pipes) AS id) l
   WHERE l.id IS NOT NULL
$$;

-- What each source may do (spec 4.4): {makes, link_pipes, door, hand_pipeline}. NULL when the row is gone.
CREATE FUNCTION public.card_source_rule(p_table text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_form uuid; v_ver uuid; f public.forms; v_card text; v_hand text; v_makes text; v_pipes text[]; v_def jsonb; v_aud text[];
  v_aud_text text;
BEGIN
  IF p_table IN ('form_submissions', 'form_sessions') THEN
    IF p_table = 'form_submissions' THEN
      SELECT x.form_id, x.form_version_id INTO v_form, v_ver FROM public.form_submissions x WHERE x.id = p_id;
    ELSE
      SELECT x.form_id, x.form_version_id INTO v_form, v_ver FROM public.form_sessions x WHERE x.id = p_id;
    END IF;
    IF v_form IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO f FROM public.forms x WHERE x.id = v_form;
    v_aud := CASE f.audience WHEN 'host' THEN ARRAY['hosts'] WHEN 'creator' THEN ARRAY['creators']
                             WHEN 'local' THEN ARRAY['hosts','creators'] ELSE ARRAY[]::text[] END;
    IF public.flows_is_flow_version(v_ver) THEN
      -- The response's own version; an older version without the setting reads the flow's current one.
      v_card := COALESCE(public.card_flow_card(v_ver), public.card_flow_card(public.flows_live_version(f.id)), 'none');
      v_hand := CASE WHEN v_card IN ('hosts','creators') THEN v_card END;
    ELSE
      -- TRANSITIONAL: remove when no live version is legacy (#4847)
      SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = v_ver;
      IF v_def->'routing'->'card'->'on' = 'true'::jsonb AND v_def->'routing'->'card'->>'pipeline' IN ('hosts','creators') THEN
        v_hand := v_def->'routing'->'card'->>'pipeline';
      END IF;
    END IF;
    -- form_sessions never make a card (I-4847-ONLY-FORMS-TOOLS-PROGRAM-MAKE-CARDS); a person may make one from the panel.
    v_makes := CASE WHEN p_table = 'form_submissions' THEN v_hand END;
    v_pipes := CASE WHEN v_hand IS NOT NULL THEN ARRAY[v_hand] ELSE v_aud END;
    RETURN jsonb_build_object('makes', v_makes, 'link_pipes', to_jsonb(v_pipes), 'door', f.id::text,
      'hand_pipeline', COALESCE(v_hand, CASE f.audience WHEN 'host' THEN 'hosts' WHEN 'creator' THEN 'creators' END),
      'flow', public.flows_is_flow_version(v_ver));
  ELSIF p_table = 'tool_leads' THEN
    IF NOT EXISTS (SELECT 1 FROM public.tool_leads t WHERE t.id = p_id AND t.lane = 'web') THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('makes', 'hosts', 'link_pipes', '["hosts"]'::jsonb, 'door', 'free_tools', 'hand_pipeline', 'hosts');
  ELSIF p_table = 'book_call_leads' THEN
    SELECT k.audience INTO v_aud_text FROM public.book_call_leads k WHERE k.id = p_id AND k.form_submission_id IS NULL;
    IF v_aud_text IS NULL THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('makes', NULL, 'door', 'book_call',
      'link_pipes', CASE v_aud_text WHEN 'host' THEN '["hosts"]'::jsonb WHEN 'creator' THEN '["creators"]'::jsonb ELSE '["hosts","creators"]'::jsonb END,
      'hand_pipeline', CASE v_aud_text WHEN 'host' THEN 'hosts' WHEN 'creator' THEN 'creators' END);
  ELSIF p_table = 'explorer_app_leads' THEN
    IF NOT EXISTS (SELECT 1 FROM public.explorer_app_leads e WHERE e.id = p_id) THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('makes', NULL, 'link_pipes', '["hosts","creators"]'::jsonb, 'door', 'explorer_app', 'hand_pipeline', NULL);
  ELSIF p_table = 'creator_profiles' THEN
    IF NOT EXISTS (SELECT 1 FROM public.creator_profiles p WHERE p.creator_account_id = p_id) THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('makes', 'creators', 'link_pipes', '["creators"]'::jsonb, 'door', 'creator_program', 'hand_pipeline', 'creators');
  END IF;
  RAISE EXCEPTION 'bad_source' USING ERRCODE = '22023';
END;
$fn$;

-- A response's answers as one flat object (every step's own answers; the newest step wins a shared key).
CREATE FUNCTION public.card_flat_answers(p_answers jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT COALESCE((SELECT jsonb_object_agg(k, v) FROM (
            SELECT e.key AS k, e.value AS v FROM jsonb_each(CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END) e
             WHERE jsonb_typeof(e.value) <> 'object'
            UNION ALL
            SELECT i.key, i.value FROM jsonb_each(CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END) e,
                   jsonb_each(e.value) i WHERE jsonb_typeof(e.value) = 'object' AND i.key <> 'answers'
            UNION ALL
            -- A form's qualifier field ({icp, answers: {...}}): its answers are graded answers too.
            SELECT a.key, a.value FROM jsonb_each(CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END) e,
                   jsonb_each(e.value->'answers') a
             WHERE jsonb_typeof(e.value) = 'object' AND jsonb_typeof(e.value->'answers') = 'object') x), '{}'::jsonb)
$$;

-- The facts a link is made from (spec 4.7 step 1): {found, email, phone, handles[], is_test, created_at, name,
-- business, door_cards[]}. A name is returned for the card title only; it never matches.
CREATE FUNCTION public.card_link_facts(p_table text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_email text; v_phone text; v_test boolean := false; v_at timestamptz; v_name text; v_business text; v_ans jsonb;
  v_handles jsonb := '[]'::jsonb; v_doors uuid[] := '{}'; v_found boolean := false; v_platform text; v_url text;
BEGIN
  IF p_table = 'form_submissions' THEN
    SELECT s.email, s.phone_e164, s.is_test, s.created_at, s.name, s.answers, true
      INTO v_email, v_phone, v_test, v_at, v_name, v_ans, v_found
      FROM public.form_submissions s WHERE s.id = p_id;
    SELECT COALESCE(array_agg(DISTINCT d.record_id), '{}') INTO v_doors
      FROM public.book_call_leads k JOIN public.crm_record_demos d ON d.booking_id = k.id WHERE k.form_submission_id = p_id;
  ELSIF p_table = 'form_sessions' THEN
    SELECT s.email, s.phone_e164, s.is_test, s.created_at, s.name, s.answers, true
      INTO v_email, v_phone, v_test, v_at, v_name, v_ans, v_found
      FROM public.form_sessions s WHERE s.id = p_id AND s.submission_id IS NULL;
  ELSIF p_table = 'tool_leads' THEN
    SELECT lower(btrim(t.email)), CASE WHEN jsonb_typeof(t.input) = 'object' THEN t.input->>'phone_e164' END, t.created_at,
           NULLIF(left(btrim(regexp_replace(COALESCE(t.input->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 160), ''), true
      INTO v_email, v_phone, v_at, v_business, v_found
      FROM public.tool_leads t WHERE t.id = p_id AND t.lane = 'web';
    v_test := v_found AND COALESCE(public.inbound_lead_is_test(v_email, v_business), false);
  ELSIF p_table = 'explorer_app_leads' THEN
    SELECT lower(btrim(e.email)), e.created_at, e.name, true INTO v_email, v_at, v_name, v_found
      FROM public.explorer_app_leads e WHERE e.id = p_id;
    v_test := v_found AND COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
  ELSIF p_table = 'book_call_leads' THEN
    SELECT lower(btrim(k.email)), k.phone_e164, k.created_at, k.name, k.venue, k.social_platform, k.social_url, true
      INTO v_email, v_phone, v_at, v_name, v_business, v_platform, v_url, v_found
      FROM public.book_call_leads k WHERE k.id = p_id AND k.form_submission_id IS NULL;
    v_test := v_found AND COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
    IF v_platform IN ('instagram','tiktok','x','facebook','youtube','linkedin') AND COALESCE(v_url, '') ~ '^https://' THEN
      v_handles := jsonb_build_array(jsonb_build_object('platform', v_platform, 'value', v_url, 'value_key', public.crm_ident_key('handle', v_url)));
    END IF;
    SELECT COALESCE(array_agg(DISTINCT d.record_id), '{}') INTO v_doors FROM public.crm_record_demos d WHERE d.booking_id = p_id;
  ELSIF p_table = 'creator_profiles' THEN
    SELECT lower(btrim(u.email)), pr.phone, p.created_at, p.display_name, true INTO v_email, v_phone, v_at, v_name, v_found
      FROM public.creator_profiles p LEFT JOIN auth.users u ON u.id = p.creator_account_id
      LEFT JOIN public.profiles pr ON pr.id = p.creator_account_id
     WHERE p.creator_account_id = p_id;
    v_test := v_found AND COALESCE(public.inbound_lead_is_test(v_email, NULL), false);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('platform', CASE WHEN h.platform IN ('instagram','tiktok','x','youtube') THEN h.platform ELSE 'other' END,
                                                 'value', '@' || h.handle, 'value_key', public.crm_ident_key('handle', h.handle)) ORDER BY h.platform), '[]'::jsonb)
      INTO v_handles FROM public.creator_handles h WHERE h.creator_account_id = p_id;
  ELSE
    RAISE EXCEPTION 'bad_source' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(v_found, false) THEN RETURN jsonb_build_object('found', false); END IF;
  IF v_email IS NOT NULL AND (v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254) THEN v_email := NULL; END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN v_phone := NULL; END IF;
  IF p_table IN ('form_submissions', 'form_sessions') THEN
    v_ans := public.card_flat_answers(v_ans);
    v_business := NULLIF(left(btrim(regexp_replace(COALESCE(v_ans->>'business', v_ans->>'venue', v_ans->>'brand', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 160), '');
    -- A social handle only where the response stored one.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('platform', CASE WHEN k IN ('instagram','tiktok') THEN k ELSE 'other' END,
                                                 'value', left(btrim(v_ans->>k), 200), 'value_key', public.crm_ident_key('handle', btrim(v_ans->>k)))), '[]'::jsonb)
      INTO v_handles
      FROM unnest(ARRAY['social_handle','instagram','tiktok']) k
     WHERE jsonb_typeof(v_ans->k) = 'string' AND char_length(btrim(v_ans->>k)) BETWEEN 2 AND 200
       AND COALESCE(public.crm_ident_key('handle', btrim(v_ans->>k)), '') <> '';
    v_test := COALESCE(v_test, false);
  END IF;
  RETURN jsonb_build_object('found', true, 'email', v_email, 'phone', v_phone, 'handles', v_handles, 'is_test', COALESCE(v_test, false),
    'created_at', v_at, 'name', NULLIF(btrim(COALESCE(v_name, '')), ''), 'business', v_business, 'door_cards', to_jsonb(v_doors));
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 4. Matching (spec 4.7): identifier first, never a name; two matches -> a person picks
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.card_link_resolve(p_table text, p_id uuid, p_door uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_rule jsonb; v_facts jsonb; cur public.card_links; v_pipes text[]; v_idents jsonb := '[]'::jsonb; v_base jsonb;
  v_email_key text; v_phone_key text; v_tail text; v_handle_key text; v_live uuid; v_doors uuid[] := '{}';
  v_cands uuid[]; v_how integer; v_pre boolean;
BEGIN
  v_rule := public.card_source_rule(p_table, p_id);
  IF v_rule IS NULL THEN RETURN NULL; END IF;
  v_facts := public.card_link_facts(p_table, p_id);
  IF NOT COALESCE((v_facts->>'found')::boolean, false) THEN RETURN NULL; END IF;
  SELECT * INTO cur FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id;
  SELECT COALESCE(array_agg(x), '{}') INTO v_pipes FROM jsonb_array_elements_text(v_rule->'link_pipes') x;
  v_email_key := public.crm_ident_key('email', v_facts->>'email');
  v_phone_key := public.crm_ident_key('phone', v_facts->>'phone');
  v_tail := CASE WHEN v_phone_key IS NOT NULL THEN right(public.crm_phone_national(v_phone_key), 7) END;
  v_handle_key := v_facts->'handles'->0->>'value_key';
  v_pre := COALESCE(cur.pre_cutover, false);
  v_base := jsonb_build_object('door', v_rule->>'door', 'makes', v_rule->'makes', 'link_pipes', v_rule->'link_pipes',
    'hand_pipeline', v_rule->'hand_pipeline', 'pre_cutover', v_pre,
    'keys', jsonb_build_object('email_key', v_email_key, 'phone_key', v_phone_key, 'phone_tail7', v_tail, 'handle_key', v_handle_key),
    'candidates', '[]'::jsonb, 'record_id', NULL, 'matched_on', NULL, 'by_hand', false);
  IF (v_facts->>'is_test')::boolean THEN RETURN v_base || jsonb_build_object('state', 'test'); END IF;

  -- A by-hand pin wins while its card (followed through merges) is live, unarchived and in link_pipes.
  IF cur.by_hand AND cur.record_id IS NOT NULL THEN
    v_live := public.card_link_live_card(cur.record_id, v_pipes);
    IF v_live IS NOT NULL THEN
      RETURN v_base || jsonb_build_object('state', 'on_card', 'record_id', v_live, 'candidates', jsonb_build_array(v_live),
                                          'matched_on', 'hand', 'by_hand', true);
    END IF;
  END IF;

  IF v_email_key IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'email', 'value_key', v_email_key); END IF;
  IF v_phone_key IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value_key', v_phone_key); END IF;
  v_idents := v_idents || COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', 'handle', 'value_key', h->>'value_key'))
                                      FROM jsonb_array_elements(v_facts->'handles') h WHERE COALESCE(h->>'value_key', '') <> ''), '[]'::jsonb);
  -- Door evidence: the card's own outreach link, a demo booked from this response, a door link already made.
  SELECT COALESCE(array_agg(DISTINCT d), '{}') INTO v_doors FROM (
    SELECT p_door AS d WHERE p_door IS NOT NULL
    UNION SELECT x::uuid FROM jsonb_array_elements_text(COALESCE(v_facts->'door_cards', '[]'::jsonb)) x
    UNION SELECT cur.record_id WHERE cur.matched_on = 'door' AND cur.record_id IS NOT NULL) z WHERE d IS NOT NULL;
  IF jsonb_array_length(v_idents) = 0 AND cardinality(v_doors) = 0 THEN
    RETURN v_base || jsonb_build_object('state', 'no_details');
  END IF;

  WITH c AS (
    SELECT h.record_id AS id, min(CASE h.kind WHEN 'email' THEN 1 WHEN 'phone' THEN 2 ELSE 3 END) AS how
      FROM public.card_link_hits(v_pipes, v_idents) h GROUP BY 1
    UNION ALL
    SELECT l.id, 4 FROM unnest(v_doors) d CROSS JOIN LATERAL (SELECT public.card_link_live_card(d, v_pipes) AS id) l WHERE l.id IS NOT NULL
  ), one AS (SELECT c.id, min(c.how) AS how FROM c GROUP BY c.id)
  SELECT COALESCE(array_agg(o.id ORDER BY CASE r.contact_rule WHEN 'do_not_contact' THEN 0 WHEN 'warm_intro_only' THEN 1 ELSE 2 END, r.name, r.id), '{}'),
         min(o.how)
    INTO v_cands, v_how
    FROM one o JOIN public.crm_records r ON r.id = o.id;

  IF cardinality(v_cands) = 1 THEN
    RETURN v_base || jsonb_build_object('state', 'on_card', 'record_id', v_cands[1], 'candidates', to_jsonb(v_cands),
      'matched_on', CASE v_how WHEN 1 THEN 'email' WHEN 2 THEN 'phone' WHEN 3 THEN 'handle' ELSE 'door' END);
  ELSIF cardinality(v_cands) >= 2 THEN
    RETURN v_base || jsonb_build_object('state', 'two_match', 'candidates', to_jsonb(v_cands));
  END IF;
  RETURN v_base || jsonb_build_object('state',
    CASE WHEN v_rule->>'makes' IS NOT NULL AND NOT v_pre THEN 'needs_grading' ELSE 'response_only' END);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 5. The grader (spec 4.5): what the card would be graded on; writes nothing
-- ---------------------------------------------------------------------------
-- The free tools' pre-fills (spec 7.1): {icp, answers {key: a|b|c}, city, country}. Anything not here is asked.
CREATE FUNCTION public.tool_about_prefill(p_tool_lead uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tool_leads; v_icp text; v_ans jsonb := '{}'::jsonb; v_n numeric; v_cur text; v_city text; v_country text;
        v_type text; v_cc text;
BEGIN
  SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_tool_lead AND x.lane = 'web';
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_city := NULLIF(btrim(COALESCE(t.input->>'city', '')), '');
  IF t.tool = 'events' THEN
    v_icp := 'event_organizer';
    v_n := CASE WHEN COALESCE(t.input->>'capacity', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t.input->>'capacity')::numeric END;
    IF COALESCE(t.input->>'ticket_price', '') ~ '^0+(\.0+)?$' THEN v_ans := v_ans || '{"eo_size": "c"}'::jsonb;
    ELSIF v_n IS NOT NULL THEN v_ans := v_ans || jsonb_build_object('eo_size', CASE WHEN v_n >= 300 THEN 'a' WHEN v_n >= 50 THEN 'b' ELSE 'c' END);
    END IF;
  ELSIF t.tool = 'experiences' THEN
    v_icp := 'experience_host';
    v_n := CASE WHEN COALESCE(t.input->>'events_per_month', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t.input->>'events_per_month')::numeric END;
    IF v_n IS NOT NULL THEN v_ans := v_ans || jsonb_build_object('ex_sessions', CASE WHEN v_n >= 22 THEN 'a' WHEN v_n >= 4 THEN 'b' ELSE 'c' END); END IF;
    v_cur := upper(COALESCE(t.input->>'currency', ''));
    v_n := CASE WHEN COALESCE(t.input->>'current_price', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t.input->>'current_price')::numeric END;
    SELECT sc.country_code INTO v_cc FROM public.seeding_cities sc WHERE lower(sc.name) = lower(COALESCE(v_city, '')) ORDER BY sc.created_at LIMIT 1;
    IF v_n IS NOT NULL AND v_cur = 'NGN' AND v_cc = 'NG' THEN
      v_ans := v_ans || jsonb_build_object('ex_price', CASE WHEN v_n >= 30000 THEN 'a' WHEN v_n >= 10000 THEN 'b' ELSE 'c' END);
    ELSIF v_n IS NOT NULL AND v_cur = 'USD' AND v_cc = 'US' THEN
      v_ans := v_ans || jsonb_build_object('ex_price', CASE WHEN v_n >= 60 THEN 'a' WHEN v_n >= 25 THEN 'b' ELSE 'c' END);
    END IF;
  ELSIF t.tool = 'trips' THEN
    v_icp := 'trip_stay_host';
    v_city := NULL;   -- the destination is not their city: asked
    -- The report's recommended per-guest price (report.plan.recommended_price_per_person, in report.currency).
    v_n := CASE WHEN COALESCE(t.report->'plan'->>'recommended_price_per_person', t.report->>'recommended_price_per_person', '') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN COALESCE(t.report->'plan'->>'recommended_price_per_person', t.report->>'recommended_price_per_person')::numeric END;
    v_cur := upper(COALESCE(t.report->'plan'->>'currency', t.report->>'currency', t.input->>'currency', ''));
    IF v_n IS NOT NULL AND v_cur = 'NGN' THEN
      v_ans := v_ans || jsonb_build_object('ts_price', CASE WHEN v_n >= 250000 THEN 'a' WHEN v_n >= 50000 THEN 'b' ELSE 'c' END);
    ELSIF v_n IS NOT NULL AND v_cur = 'USD' THEN
      v_ans := v_ans || jsonb_build_object('ts_price', CASE WHEN v_n >= 500 THEN 'a' WHEN v_n >= 100 THEN 'b' ELSE 'c' END);
    END IF;
  ELSE
    -- venues: the matched place's type, and the place's city.
    SELECT p.primary_type, COALESCE(p.city, v_city), p.country_code INTO v_type, v_city, v_country
      FROM public.place_pool p WHERE p.id = t.place_match_id;
    v_icp := CASE WHEN v_type IN ('restaurant','bar','cafe','night_club') THEN 'restaurant_bar'
                  WHEN v_type IN ('art_gallery','event_venue','museum') THEN 'venue_gallery'
                  WHEN v_type = 'lodging' THEN 'trip_stay_host' END;
  END IF;
  RETURN jsonb_build_object('icp', v_icp, 'answers', v_ans, 'city', v_city, 'country', v_country);
END;
$fn$;

CREATE FUNCTION public.lead_grade_check(p_table text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_rule jsonb; cur public.card_links; v_pipe text; v_icp text; v_icp_from text; v_ans_raw jsonb; v_flat jsonb; v_ver uuid;
  v_def jsonb; v_rubric public.grading_rubrics; v_rv uuid; v_ans jsonb := '{}'::jsonb; v_from jsonb := '{}'::jsonb;
  v_q jsonb; v_key text; v_val text; v_src text; v_missing text[] := '{}'; v_region uuid; v_country text; v_city text;
  t public.tool_leads; v_pre jsonb; v_score jsonb; v_cand jsonb; v_is_flow boolean;
BEGIN
  v_rule := public.card_source_rule(p_table, p_id);
  IF v_rule IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO cur FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id;
  v_pipe := COALESCE(v_rule->>'makes', v_rule->>'hand_pipeline');
  v_is_flow := COALESCE((v_rule->>'flow')::boolean, false);
  IF p_table = 'form_submissions' THEN
    SELECT s.answers, s.form_version_id INTO v_ans_raw, v_ver FROM public.form_submissions s WHERE s.id = p_id;
  ELSIF p_table = 'form_sessions' THEN
    SELECT s.answers, s.form_version_id INTO v_ans_raw, v_ver FROM public.form_sessions s WHERE s.id = p_id;
  ELSIF p_table = 'tool_leads' THEN
    SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_id;
    v_pre := public.tool_about_prefill(p_id);
  END IF;
  v_flat := public.card_flat_answers(v_ans_raw);
  IF v_ver IS NOT NULL THEN SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = v_ver; END IF;

  -- 1-2. ICP, first found. The '*' default (community_host) is never used.
  IF cur.icp IS NOT NULL AND cur.graded_by IS NOT NULL THEN
    v_icp := cur.icp; v_icp_from := 'person';
  ELSIF v_def IS NOT NULL THEN
    -- The graded step they answered names its question set's host type.
    SELECT r.icp INTO v_icp FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_def->'steps') = 'array' THEN v_def->'steps' ELSE '[]'::jsonb END) st
      JOIN public.grading_rubrics r ON r.id::text = st->>'question_set_id'
     WHERE st->>'type' = 'questions' AND st->>'mode' = 'graded' AND jsonb_typeof(v_ans_raw->(st->>'id')) = 'object'
       AND v_ans_raw->(st->>'id') <> '{}'::jsonb AND (v_pipe IS NULL OR r.pipeline = v_pipe)
     LIMIT 1;
    IF v_icp IS NULL AND jsonb_typeof(v_flat->'icp') = 'string' THEN
      SELECT d.icp INTO v_icp FROM public.crm_icp_doors d
        JOIN public.crm_icps i ON i.pipeline = d.pipeline AND i.id = d.icp AND i.retired_at IS NULL
       WHERE d.value = v_flat->>'icp' AND d.value <> '*' AND (v_pipe IS NULL OR d.pipeline = v_pipe)
         AND d.door IN ('booking_icp', 'form_icp', 'form_creator')
       ORDER BY (d.door = 'booking_icp') DESC LIMIT 1;
      IF v_icp IS NULL AND EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.id = v_flat->>'icp' AND i.retired_at IS NULL
                                     AND (v_pipe IS NULL OR i.pipeline = v_pipe)) THEN
        v_icp := v_flat->>'icp';
      END IF;
    END IF;
    IF v_icp IS NOT NULL THEN v_icp_from := 'answers'; END IF;
  ELSIF p_table = 'tool_leads' THEN
    v_icp := COALESCE(NULLIF(t.about->>'icp', ''), v_pre->>'icp');
    IF v_icp IS NOT NULL THEN v_icp_from := 'tool'; END IF;
  ELSIF p_table = 'creator_profiles' THEN
    v_icp := 'ugc_one_off'; v_icp_from := 'profile';
  ELSIF p_table = 'book_call_leads' THEN
    -- A booking's own "what do you run" (book_call_leads.icp) through the booking door, as the scheduler reads it.
    SELECT public.crm_4571_booking_icp(k.icp) INTO v_icp FROM public.book_call_leads k WHERE k.id = p_id;
    IF v_icp IS NOT NULL THEN v_icp_from := 'answers'; END IF;
  END IF;
  IF v_icp IS NOT NULL AND v_pipe IS NULL THEN
    SELECT i.pipeline INTO v_pipe FROM public.crm_icps i WHERE i.id = v_icp AND i.retired_at IS NULL ORDER BY i.pipeline LIMIT 1;
  END IF;
  IF v_icp IS NOT NULL THEN
    SELECT r.* INTO v_rubric FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp AND i.retired_at IS NULL
     WHERE r.pipeline = v_pipe AND r.icp = v_icp AND r.live_version_id IS NOT NULL;
    IF NOT FOUND THEN v_icp := NULL; v_icp_from := NULL; ELSE v_rv := v_rubric.live_version_id; END IF;
  END IF;

  -- 3. Answers: the response's graded step for that question set, the tool's about step, then a person's answers.
  IF v_rv IS NOT NULL THEN
    v_cand := '{}'::jsonb;
    IF v_def IS NOT NULL THEN
      SELECT COALESCE(jsonb_object_agg(e.key, jsonb_build_array(e.value, 'answers')), '{}'::jsonb) INTO v_cand
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_def->'steps') = 'array' THEN v_def->'steps' ELSE '[]'::jsonb END) st,
             jsonb_each(CASE WHEN jsonb_typeof(v_ans_raw->(st->>'id')) = 'object' THEN v_ans_raw->(st->>'id') ELSE '{}'::jsonb END) e
       WHERE st->>'type' = 'questions' AND st->>'mode' = 'graded' AND st->>'question_set_id' = v_rubric.id::text;
      -- A legacy form's qualifier keeps the question keys in its flat answers.
      IF NOT v_is_flow THEN
        v_cand := (SELECT COALESCE(jsonb_object_agg(e.key, jsonb_build_array(e.value, 'answers')), '{}'::jsonb)
                     FROM jsonb_each(v_flat) e WHERE jsonb_typeof(e.value) = 'string') || v_cand;
      END IF;
    ELSIF p_table = 'tool_leads' THEN
      SELECT COALESCE(jsonb_object_agg(e.key, jsonb_build_array(e.value, 'tool')), '{}'::jsonb) INTO v_cand
        FROM jsonb_each(COALESCE(v_pre->'answers', '{}'::jsonb)) e;
      v_cand := v_cand || COALESCE((SELECT jsonb_object_agg(e.key, jsonb_build_array(e.value, 'answers'))
                                      FROM jsonb_each(CASE WHEN jsonb_typeof(t.about->'answers') = 'object' THEN t.about->'answers' ELSE '{}'::jsonb END) e), '{}'::jsonb);
    ELSIF p_table = 'creator_profiles' THEN
      -- G-5: pre-filled only where the profile states it. The member's packages state their turnaround (the quickest
      -- active package); portfolio, posting fit, availability and rate are a person's judgement and stay to be graded.
      SELECT CASE WHEN min(k.turnaround_days) <= 3 THEN 'a' WHEN min(k.turnaround_days) <= 7 THEN 'b' ELSE 'c' END INTO v_val
        FROM public.creator_packages k WHERE k.creator_account_id = p_id AND k.active HAVING count(*) > 0;
      IF v_val IS NOT NULL THEN v_cand := jsonb_build_object('ug_turn', jsonb_build_array(v_val, 'profile')); END IF;
      v_val := NULL;
    END IF;
    v_cand := v_cand || COALESCE((SELECT jsonb_object_agg(e.key, jsonb_build_array(e.value, 'person')) FROM jsonb_each(COALESCE(cur.answers, '{}'::jsonb)) e), '{}'::jsonb);
    -- Only keys of the question set's live version with a valid answer key (m52 rule).
    FOR v_q IN SELECT q FROM jsonb_array_elements(public.grading_4847_version_json(v_rv)->'questions') q LOOP
      v_key := v_q->>'key';
      v_val := CASE WHEN jsonb_typeof(v_cand->v_key->0) = 'string' THEN v_cand->v_key->>0 END;
      v_src := v_cand->v_key->>1;
      IF v_val IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_q->'answers') a WHERE a->>'key' = v_val) THEN
        v_ans := v_ans || jsonb_build_object(v_key, v_val);
        v_from := v_from || jsonb_build_object(v_key, v_src);
      ELSE
        v_missing := v_missing || v_key;
      END IF;
    END LOOP;
  END IF;

  -- 4. Region: a person's, the City step (a seeding city id), the tool's city in its country, the member's home city.
  v_region := cur.region_id; v_country := cur.country;
  IF v_region IS NULL AND v_country IS NULL THEN
    IF jsonb_typeof(v_flat->'city') = 'string' AND v_flat->>'city' ~ '^[0-9a-fA-F-]{36}$' THEN
      SELECT sc.id INTO v_region FROM public.seeding_cities sc WHERE sc.id = (v_flat->>'city')::uuid;
    END IF;
    IF v_region IS NULL AND jsonb_typeof(v_flat->'country') = 'string' AND v_flat->>'country' ~ '^[A-Z]{2}$' THEN v_country := v_flat->>'country'; END IF;
    IF p_table = 'tool_leads' THEN
      IF COALESCE(t.about->>'region_id', '') ~ '^[0-9a-fA-F-]{36}$' THEN
        SELECT sc.id INTO v_region FROM public.seeding_cities sc WHERE sc.id = (t.about->>'region_id')::uuid;
      END IF;
      v_country := COALESCE(v_country, CASE WHEN COALESCE(t.about->>'country', '') ~ '^[A-Z]{2}$' THEN t.about->>'country' END);
      v_city := v_pre->>'city';
      IF v_region IS NULL AND v_city IS NOT NULL AND NOT (t.about ? 'region_id') THEN
        SELECT sc.id INTO v_region FROM public.seeding_cities sc
         WHERE lower(sc.name) = lower(v_city) AND (COALESCE(v_country, v_pre->>'country') IS NULL OR sc.country_code = COALESCE(v_country, v_pre->>'country'))
         ORDER BY sc.created_at LIMIT 1;
      END IF;
    ELSIF p_table = 'creator_profiles' THEN
      SELECT p.home_city_id INTO v_region FROM public.creator_profiles p WHERE p.creator_account_id = p_id;
    END IF;
  END IF;
  IF v_region IS NOT NULL THEN SELECT sc.country_code INTO v_country FROM public.seeding_cities sc WHERE sc.id = v_region; END IF;

  -- 5. Complete = ICP, every question and a city.
  IF v_icp IS NULL THEN v_missing := ARRAY['icp'] || v_missing; END IF;
  IF v_region IS NULL THEN v_missing := v_missing || 'city'::text; END IF;
  IF v_rv IS NOT NULL AND v_ans <> '{}'::jsonb THEN v_score := public.grading_score(v_ans, v_rv); END IF;
  RETURN jsonb_build_object('pipeline', v_pipe, 'icp', v_icp, 'icp_from', v_icp_from, 'rubric_version_id', v_rv,
    'answers', v_ans, 'from', v_from, 'missing', to_jsonb(v_missing), 'complete', cardinality(v_missing) = 0,
    'grade', CASE WHEN cardinality(v_missing) = 0 THEN v_score->>'grade' END,
    'grade_preview', v_score->>'grade', 'region_id', v_region, 'country', v_country);
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 6. The one writer (spec 4.8) and its guards
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.card_door_word(p_door text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_door WHEN 'free_tools' THEN 'free tool' WHEN 'book_call' THEN 'Book a call' WHEN 'explorer_app' THEN 'Explorer app sign-up'
                     WHEN 'creator_program' THEN 'Creator Programme'
                     ELSE COALESCE((SELECT f.name FROM public.forms f WHERE f.id::text = p_door), 'form') END
$$;

-- Writes card_links and, in the same transaction, every mirror. p_res is a card_link_resolve answer (state, record_id,
-- candidates, matched_on, keys, door, makes, link_pipes, by_hand) plus, optionally, 'grading' {icp, grade, region_id,
-- country, missing, graded_by} and 'pre_cutover'. p_reason: 'made', 'recheck', 'catch_up', 'hand' or 'maker'.
CREATE FUNCTION public.card_link_write(p_table text, p_id uuid, p_res jsonb, p_by_hand boolean, p_actor text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  cur public.card_links; v_state text := p_res->>'state'; v_rec uuid := NULLIF(p_res->>'record_id', '')::uuid;
  v_cands uuid[]; v_by_hand boolean; v_changed boolean; v_prev_guc text; v_mirror uuid; v_action text; v_old_action text;
  v_email_key text := p_res->'keys'->>'email_key'; v_lead_rec uuid; v_pipe text; v_rule text; v_g jsonb := p_res->'grading';
  v_made_at timestamptz; v_pre boolean; v_matched text := p_res->>'matched_on'; v_pipes text[]; v_k text; v_tr public.tool_report_cards;
BEGIN
  IF p_table NOT IN ('form_submissions','form_sessions','tool_leads','explorer_app_leads','book_call_leads','creator_profiles')
     OR v_state IS NULL OR v_state NOT IN ('on_card','two_match','needs_grading','no_card','response_only','test','no_details') THEN
    RAISE EXCEPTION 'bad_link' USING ERRCODE = '22023';
  END IF;
  v_prev_guc := COALESCE(current_setting('mingla.card_link_writer', true), '');
  PERFORM set_config('mingla.card_link_writer', 'on', true);
  SELECT * INTO cur FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id FOR UPDATE;
  SELECT COALESCE(array_agg(x::uuid), '{}') INTO v_cands FROM jsonb_array_elements_text(COALESCE(p_res->'candidates', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg(x), '{}') INTO v_pipes FROM jsonb_array_elements_text(COALESCE(p_res->'link_pipes', '[]'::jsonb)) x;
  IF v_state <> 'on_card' THEN v_rec := NULL; END IF;
  v_by_hand := v_state = 'on_card' AND (COALESCE(p_by_hand, false) OR COALESCE((p_res->>'by_hand')::boolean, false));
  -- A card made from this response keeps saying so ('made') for as long as the response stays on that card.
  IF p_reason = 'made' THEN v_matched := 'made';
  ELSIF v_state = 'on_card' AND cur.matched_on = 'made' AND cur.record_id = v_rec THEN v_matched := 'made'; END IF;
  IF v_by_hand AND v_matched IS NULL THEN v_matched := 'hand'; END IF;
  v_pre := COALESCE((p_res->>'pre_cutover')::boolean, cur.pre_cutover, false);
  v_changed := cur.source_id IS NULL OR cur.state IS DISTINCT FROM v_state OR cur.record_id IS DISTINCT FROM v_rec
            OR cur.candidates IS DISTINCT FROM v_cands OR cur.by_hand IS DISTINCT FROM v_by_hand OR v_g IS NOT NULL
            OR cur.pre_cutover IS DISTINCT FROM v_pre OR cur.email_key IS DISTINCT FROM v_email_key
            OR cur.phone_key IS DISTINCT FROM p_res->'keys'->>'phone_key' OR cur.handle_key IS DISTINCT FROM p_res->'keys'->>'handle_key'
            OR cur.makes IS DISTINCT FROM p_res->>'makes' OR cur.link_pipes IS DISTINCT FROM v_pipes;
  IF v_changed OR p_reason = 'catch_up' THEN
    INSERT INTO public.card_links AS l (source_table, source_id, door, makes, link_pipes, state, record_id, candidates, by_hand, linked_by,
      matched_on, pre_cutover, email_key, phone_key, phone_tail7, handle_key, checked_at, updated_at)
    VALUES (p_table, p_id, p_res->>'door', p_res->>'makes', v_pipes, v_state, v_rec,
      CASE WHEN v_state = 'two_match' THEN v_cands WHEN v_state = 'on_card' THEN ARRAY[v_rec] ELSE '{}'::uuid[] END, v_by_hand,
      CASE WHEN v_by_hand THEN COALESCE(CASE WHEN cur.by_hand AND cur.record_id = v_rec THEN cur.linked_by END, p_actor) END,
      CASE WHEN v_state = 'on_card' THEN v_matched END, v_pre,
      v_email_key, p_res->'keys'->>'phone_key', p_res->'keys'->>'phone_tail7', p_res->'keys'->>'handle_key', now(), now())
    ON CONFLICT (source_table, source_id) DO UPDATE SET
      door = EXCLUDED.door, makes = EXCLUDED.makes, link_pipes = EXCLUDED.link_pipes, state = EXCLUDED.state,
      record_id = EXCLUDED.record_id, candidates = EXCLUDED.candidates, by_hand = EXCLUDED.by_hand, linked_by = EXCLUDED.linked_by,
      matched_on = EXCLUDED.matched_on, pre_cutover = EXCLUDED.pre_cutover, email_key = EXCLUDED.email_key,
      phone_key = EXCLUDED.phone_key, phone_tail7 = EXCLUDED.phone_tail7, handle_key = EXCLUDED.handle_key,
      checked_at = now(), updated_at = CASE WHEN v_changed THEN now() ELSE l.updated_at END;
  END IF;
  IF v_g IS NOT NULL THEN
    UPDATE public.card_links l SET
      icp = CASE WHEN v_g ? 'icp' THEN v_g->>'icp' ELSE l.icp END,
      grade = CASE WHEN v_g ? 'grade' THEN v_g->>'grade' ELSE l.grade END,
      answers = CASE WHEN jsonb_typeof(v_g->'answers') = 'object' THEN v_g->'answers' ELSE l.answers END,
      region_id = CASE WHEN v_g ? 'region_id' THEN NULLIF(v_g->>'region_id', '')::uuid ELSE l.region_id END,
      country = CASE WHEN v_g ? 'country' THEN NULLIF(v_g->>'country', '') ELSE l.country END,
      missing = CASE WHEN v_g ? 'missing' THEN COALESCE((SELECT array_agg(x) FROM jsonb_array_elements_text(COALESCE(v_g->'missing', '[]'::jsonb)) x), '{}') ELSE l.missing END,
      graded_by = COALESCE(v_g->>'graded_by', l.graded_by),
      graded_at = CASE WHEN v_g->>'graded_by' IS NOT NULL THEN now() ELSE l.graded_at END
     WHERE l.source_table = p_table AND l.source_id = p_id;
  END IF;

  -- Mirrors. Each writes only when it differs.
  v_mirror := v_rec;
  IF p_table = 'form_submissions' THEN
    SELECT s.card_action INTO v_old_action FROM public.form_submissions s WHERE s.id = p_id;
    v_action := CASE
      WHEN p_reason = 'made' THEN 'made'
      WHEN v_state = 'on_card' AND cur.record_id IS NOT DISTINCT FROM v_rec AND cur.state = 'on_card' THEN COALESCE(v_old_action, 'matched')
      WHEN v_state = 'on_card' AND v_by_hand THEN 'linked_by_hand'
      WHEN v_state = 'on_card' AND cur.record_id IS NOT NULL THEN 'relinked'
      WHEN v_state = 'on_card' THEN 'matched'
      WHEN v_state = 'two_match' THEN 'two_match'
      WHEN v_state = 'needs_grading' THEN 'needs_grading'
      WHEN v_state = 'test' THEN 'test'
      WHEN cur.record_id IS NOT NULL THEN 'unlinked'
      ELSE v_old_action END;
    -- updated_at is the visitor's own last step (Responses reads "still going" from it); a card link is not one.
    UPDATE public.form_submissions s SET crm_record_id = v_mirror, card_action = v_action
     WHERE s.id = p_id AND (s.crm_record_id IS DISTINCT FROM v_mirror OR s.card_action IS DISTINCT FROM v_action);
    UPDATE public.form_sessions x SET crm_record_id = v_mirror WHERE x.submission_id = p_id AND x.crm_record_id IS DISTINCT FROM v_mirror;
  ELSIF p_table = 'form_sessions' THEN
    UPDATE public.form_sessions x SET crm_record_id = v_mirror WHERE x.id = p_id AND x.crm_record_id IS DISTINCT FROM v_mirror;
  ELSIF p_table = 'tool_leads' THEN
    SELECT * INTO v_tr FROM public.tool_report_cards d WHERE d.tool_lead_id = p_id;
    IF v_state = 'on_card' THEN
      SELECT r.pipeline, r.contact_rule INTO v_pipe, v_rule FROM public.crm_records r WHERE r.id = v_rec;
      v_action := CASE WHEN p_reason = 'made' OR (v_tr.action = 'made' AND v_tr.crm_record_id = v_rec) THEN 'made'
                       WHEN v_rule IN ('do_not_contact','warm_intro_only') THEN 'noted_rule' ELSE 'matched' END;
      INSERT INTO public.tool_report_cards AS d (tool_lead_id, crm_record_id, pipeline, action, matched_on)
      VALUES (p_id, v_rec, v_pipe, v_action, CASE WHEN v_action <> 'made' AND v_matched IN ('email','phone') THEN v_matched END)
      ON CONFLICT (tool_lead_id) DO UPDATE SET crm_record_id = EXCLUDED.crm_record_id, pipeline = EXCLUDED.pipeline,
        action = EXCLUDED.action, matched_on = EXCLUDED.matched_on, updated_at = now()
      WHERE d.crm_record_id IS DISTINCT FROM EXCLUDED.crm_record_id OR d.pipeline IS DISTINCT FROM EXCLUDED.pipeline
         OR d.action IS DISTINCT FROM EXCLUDED.action OR d.matched_on IS DISTINCT FROM EXCLUDED.matched_on;
    ELSIF v_state = 'test' THEN
      INSERT INTO public.tool_report_cards AS d (tool_lead_id, action) VALUES (p_id, 'test')
      ON CONFLICT (tool_lead_id) DO UPDATE SET action = 'test', crm_record_id = NULL, pipeline = NULL, matched_on = NULL, updated_at = now()
      WHERE d.action IS DISTINCT FROM 'test' OR d.crm_record_id IS NOT NULL;
    ELSE
      DELETE FROM public.tool_report_cards d WHERE d.tool_lead_id = p_id;
    END IF;
  ELSIF p_table = 'creator_profiles' THEN
    IF v_state = 'on_card' THEN
      BEGIN
        INSERT INTO public.creator_program_cards AS m (creator_account_id, record_id) VALUES (p_id, v_rec)
        ON CONFLICT (creator_account_id) DO UPDATE SET record_id = EXCLUDED.record_id, linked_at = now()
        WHERE m.record_id IS DISTINCT FROM EXCLUDED.record_id;
      EXCEPTION WHEN unique_violation THEN
        -- Another member already holds this card: the mirror stays unset and card_links_drift lists it.
        RAISE WARNING '[card_link_write] creator card held by another member creator=% card=%', p_id, v_rec;
      END;
    ELSE
      DELETE FROM public.creator_program_cards m WHERE m.creator_account_id = p_id;
    END IF;
  END IF;
  -- The person's lead: the single on_card card across that email's responses, else none.
  FOREACH v_k IN ARRAY ARRAY[v_email_key, CASE WHEN cur.email_key IS DISTINCT FROM v_email_key THEN cur.email_key END] LOOP
    CONTINUE WHEN v_k IS NULL;
    SELECT CASE WHEN count(DISTINCT l.record_id) = 1 THEN (array_agg(l.record_id))[1] END INTO v_lead_rec
      FROM public.card_links l WHERE l.email_key = v_k AND l.state = 'on_card';
    SELECT r.pipeline INTO v_pipe FROM public.crm_records r WHERE r.id = v_lead_rec;
    UPDATE public.leads ld SET crm_record_id = v_lead_rec, crm_pipeline = CASE WHEN v_lead_rec IS NOT NULL THEN v_pipe END, updated_at = now()
     WHERE ld.email_key = v_k AND ld.crm_record_id IS DISTINCT FROM v_lead_rec;
  END LOOP;

  -- A live recheck that moved the response onto a card: one History line on that card.
  IF p_reason IN ('recheck', 'catch_up') AND v_state = 'on_card' AND v_rec IS DISTINCT FROM cur.record_id AND NOT v_by_hand THEN
    SELECT (public.card_link_facts(p_table, p_id)->>'created_at')::timestamptz INTO v_made_at;
    SELECT r.pipeline INTO v_pipe FROM public.crm_records r WHERE r.id = v_rec;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (v_rec, 'note', 'system@usemingla.com', 'card-link',
            left(format('Linked their %s response from %s: same %s.', public.card_door_word(p_res->>'door'),
                        to_char(COALESCE(v_made_at, now()) AT TIME ZONE 'UTC', 'DD Mon YYYY'), COALESCE(v_matched, 'details')), 4000),
            clock_timestamp(), clock_timestamp(), v_pipe);
  END IF;
  PERFORM set_config('mingla.card_link_writer', v_prev_guc, true);
  RETURN jsonb_build_object('state', v_state, 'record_id', v_rec, 'changed', v_changed);
END;
$fn$;

-- Only card_link_write changes a link column (I-4847-CARD-LINK-ONE-WRITER). The one exception is the foreign key
-- clearing a link when its card row is removed.
CREATE FUNCTION public.card_link_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE v_old uuid; v_new uuid;
BEGIN
  IF COALESCE(current_setting('mingla.card_link_writer', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_TABLE_NAME = 'creator_program_cards' THEN
    IF TG_OP = 'DELETE' AND (NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = OLD.record_id)
                             OR NOT EXISTS (SELECT 1 FROM public.creator_profiles p WHERE p.creator_account_id = OLD.creator_account_id)) THEN
      RETURN OLD;
    END IF;
  ELSE
    v_old := OLD.crm_record_id; v_new := NEW.crm_record_id;
    IF v_new IS NULL AND v_old IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = v_old) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'card_link_writer_only' USING ERRCODE = 'P0001',
    DETAIL = format('%s link columns change only through card_link_write (#4847).', TG_TABLE_NAME);
END;
$fn$;
REVOKE ALL ON FUNCTION public.card_link_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER card_link_guard BEFORE UPDATE OF crm_record_id ON public.form_submissions FOR EACH ROW EXECUTE FUNCTION public.card_link_guard();
CREATE TRIGGER card_link_guard BEFORE UPDATE OF crm_record_id ON public.form_sessions FOR EACH ROW EXECUTE FUNCTION public.card_link_guard();
CREATE TRIGGER card_link_guard BEFORE UPDATE OF crm_record_id ON public.leads FOR EACH ROW EXECUTE FUNCTION public.card_link_guard();
CREATE TRIGGER card_link_guard BEFORE UPDATE OF crm_record_id ON public.tool_report_cards FOR EACH ROW EXECUTE FUNCTION public.card_link_guard();
CREATE TRIGGER card_link_guard_cpc BEFORE INSERT OR UPDATE OR DELETE ON public.creator_program_cards FOR EACH ROW EXECUTE FUNCTION public.card_link_guard();

-- A product-source card is committed only graded (I-4847-CARD-MADE-GRADED). Cards a team member adds by hand
-- (created_by is on the team; "+ Add host", the connector) are not product cards and are not covered.
CREATE FUNCTION public.card_made_graded_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE c public.crm_records;
BEGIN
  SELECT * INTO c FROM public.crm_records r WHERE r.id = NEW.id;
  IF NOT FOUND OR c.deleted_at IS NOT NULL OR c.merged_into_id IS NOT NULL THEN RETURN NULL; END IF;
  IF c.source IS NULL OR c.source NOT IN ('flow','website','ad','free_tool','unfinished_form','qr','inbound','scheduler','booking','creator_program') THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = lower(btrim(c.created_by))) THEN RETURN NULL; END IF;
  IF c.region_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = c.pipeline AND i.is_main)
     OR NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = c.pipeline AND x.grade IS NOT NULL) THEN
    RAISE EXCEPTION 'card_not_graded' USING ERRCODE = 'P0001',
      DETAIL = format('A %s card from %s needs a main ICP, a city and a grade; make it through card_make_graded (#4847).', c.pipeline, c.source);
  END IF;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.card_made_graded_check() FROM PUBLIC, anon, authenticated;
-- Only product-source rows queue the check (a card added with no source or another source queues nothing).
CREATE CONSTRAINT TRIGGER card_made_graded_check AFTER INSERT ON public.crm_records DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.source IN ('flow','website','ad','free_tool','unfinished_form','qr','inbound','scheduler','booking','creator_program'))
  EXECUTE FUNCTION public.card_made_graded_check();

-- ---------------------------------------------------------------------------
-- 7. The one product maker (spec 4.6)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.card_make_graded(p_table text, p_id uuid, p_actor text, p_via text, p_by_hand boolean, p_door uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_res jsonb; v_rule jsonb; v_g jsonb; v_facts jsonb; v_pipe text; v_fields jsonb; v_made jsonb; v_rec uuid; v_owner text;
  v_name text; v_source text; v_idents jsonb := '[]'::jsonb; v_country text; f public.forms; s public.form_submissions;
  t public.tool_leads; v_detail jsonb; v_prev text; v_grade text; v_state text; v_def jsonb; v_pick jsonb;
  v_biz_note text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('card_make:' || p_table || ':' || p_id::text, 0));
  v_res := public.card_link_resolve(p_table, p_id, p_door);
  IF v_res IS NULL THEN RETURN jsonb_build_object('state', 'gone', 'record_id', NULL, 'made', false, 'missing', '[]'::jsonb); END IF;
  v_rule := public.card_source_rule(p_table, p_id);
  IF v_res->>'state' IN ('on_card','two_match','test','no_details') OR (NOT COALESCE(p_by_hand, false) AND v_rule->>'makes' IS NULL) THEN
    PERFORM public.card_link_write(p_table, p_id, v_res, false, p_actor, 'maker');
    RETURN jsonb_build_object('state', v_res->>'state', 'record_id', v_res->'record_id', 'made', false, 'missing', '[]'::jsonb,
                              'candidates', v_res->'candidates');
  END IF;
  v_g := public.lead_grade_check(p_table, p_id);
  -- G-3: a free tool's card is made only once "About your business" is saved (tool_about_save). An older tool page sends
  -- only the email; the response waits as needs_grading, its report link asks About, and the UPDATE OF about makes the
  -- card. A matched card is still linked above. A person grading the response by hand decides for themselves.
  IF p_table = 'tool_leads' AND NOT COALESCE(p_by_hand, false)
     AND (SELECT x.about IS NULL FROM public.tool_leads x WHERE x.id = p_id) THEN
    v_g := v_g || jsonb_build_object('complete', false,
      'missing', CASE WHEN COALESCE(v_g->'missing', '[]'::jsonb) ? 'about' THEN v_g->'missing' ELSE COALESCE(v_g->'missing', '[]'::jsonb) || '["about"]'::jsonb END);
  END IF;
  IF NOT COALESCE((v_g->>'complete')::boolean, false) THEN
    v_state := CASE WHEN v_rule->>'makes' IS NOT NULL AND NOT COALESCE((v_res->>'pre_cutover')::boolean, false) THEN 'needs_grading' ELSE 'response_only' END;
    PERFORM public.card_link_write(p_table, p_id, v_res || jsonb_build_object('state', v_state,
      'grading', jsonb_build_object('icp', v_g->>'icp', 'grade', NULL, 'missing', v_g->'missing')), false, p_actor, 'maker');
    RETURN jsonb_build_object('state', v_state, 'record_id', NULL, 'made', false, 'missing', v_g->'missing');
  END IF;

  -- Make the card, graded, in this transaction.
  v_facts := public.card_link_facts(p_table, p_id);
  v_pipe := v_g->>'pipeline';
  v_country := v_g->>'country';
  IF v_facts->>'email' IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'email', 'value', v_facts->>'email'); END IF;
  IF v_facts->>'phone' IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', v_facts->>'phone'); END IF;
  v_idents := v_idents || COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', 'handle', 'platform', h->>'platform', 'value', h->>'value'))
                                      FROM jsonb_array_elements(v_facts->'handles') h), '[]'::jsonb);
  v_name := COALESCE(v_facts->>'name', split_part(v_facts->>'email', '@', 1), v_facts->>'phone');
  IF p_table = 'form_submissions' THEN
    SELECT * INTO s FROM public.form_submissions x WHERE x.id = p_id;
    SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
    v_source := CASE WHEN COALESCE((v_rule->>'flow')::boolean, false) THEN 'flow' ELSE 'inbound' END;
    v_detail := s.source_detail;
    IF f.kind = 'flow' AND COALESCE((v_rule->>'flow')::boolean, false) THEN
      v_owner := CASE f.new_card_owner_rule WHEN 'person' THEN f.new_card_owner_email
                   WHEN 'country_rotation' THEN public.crm_rotation_next(CASE WHEN v_country IN ('NG','US') THEN v_country END, false) END;
    ELSE
      SELECT v.definition->'routing'->'owner' INTO v_pick FROM public.form_versions v WHERE v.id = s.form_version_id;
      v_owner := CASE WHEN v_pick->>'mode' = 'person' THEN lower(btrim(v_pick->'emails'->>0))
                      WHEN v_pick->>'mode' = 'round_robin' THEN public.crm_rotation_next(CASE WHEN v_country IN ('NG','US') THEN v_country END, false) END;
    END IF;
  ELSIF p_table = 'tool_leads' THEN
    SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_id;
    v_source := 'free_tool';
    v_detail := jsonb_build_object('entry_point', 'tool_report', 'tool', t.tool, 'tool_lead_id', t.id);
    SELECT fx.* INTO f FROM public.tool_follow_ons o JOIN public.forms fx ON fx.id = o.form_id WHERE o.tool = t.tool;
    v_owner := CASE WHEN f.new_card_owner_rule = 'person' THEN f.new_card_owner_email
                    WHEN f.new_card_owner_rule = 'up_for_grabs' THEN NULL
                    ELSE public.crm_rotation_next(CASE WHEN v_country IN ('NG','US') THEN v_country END, false) END;
  ELSIF p_table = 'creator_profiles' THEN
    v_source := 'creator_program';
    v_detail := jsonb_build_object('entry_point', 'creator_program', 'creator_account_id', p_id);
  ELSE
    v_source := CASE p_table WHEN 'form_sessions' THEN 'unfinished_form' WHEN 'book_call_leads' THEN 'booking' ELSE 'website' END;
    v_detail := jsonb_build_object('entry_point', p_table, 'source_id', p_id);
    v_owner := public.crm_rotation_next(CASE WHEN v_country IN ('NG','US') THEN v_country END, false);
  END IF;
  IF v_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN v_owner := NULL; END IF;
  v_fields := jsonb_strip_nulls(jsonb_build_object(
    'name', left(v_name, 160), 'contact', COALESCE(v_facts->>'email', v_facts->>'phone'),
    'channel', CASE WHEN v_facts->>'email' IS NULL AND v_facts->>'phone' IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
    'source', v_source, 'region_id', v_g->>'region_id', 'icp', v_g->>'icp',
    'business_name', CASE WHEN v_pipe = 'hosts' THEN v_facts->>'business' END,
    'identifiers', v_idents, 'owners', CASE WHEN v_owner IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_owner) END));
  v_prev := COALESCE(current_setting('mingla.card_making', true), '');
  PERFORM set_config('mingla.card_making', p_table || ':' || p_id::text, true);
  v_made := public.crm_record_create_core(v_pipe, v_fields, p_actor, p_via);
  IF v_made->>'status' = 'duplicate' AND v_made->>'reason' = 'name' THEN
    -- A name clash is a second person, never a match (I-4847-CARD-LINK-NO-NAME): a twin with the hidden mark.
    -- M52 kept (flows): when a card already has this name AND this business, the business is left off a flow's twin and
    -- History says why. A tool report's twin keeps its business, as tool_report_card did (the twin mark keeps it unique).
    IF p_table = 'form_submissions' AND v_fields ? 'business_name' AND EXISTS (SELECT 1 FROM public.crm_records o
         WHERE o.pipeline = v_pipe AND o.deleted_at IS NULL AND o.name_key = public.crm_name_key(v_fields->>'name')
           AND COALESCE(o.business_key, '') = COALESCE(public.crm_name_key(v_fields->>'business_name'), '')) THEN
      v_biz_note := format('Said their business is %s. Another card already has this name with that business, so it was not added here: it may be the same person.',
                           v_fields->>'business_name');
      v_fields := v_fields - 'business_name';
    END IF;
    v_made := public.crm_record_create_core(v_pipe, v_fields || jsonb_build_object('name_twin', true), p_actor, p_via);
  END IF;
  IF v_made->>'status' = 'duplicate' AND v_made->>'reason' = 'identifier' THEN
    -- An identifier raced in: link, never make.
    PERFORM set_config('mingla.card_making', v_prev, true);
    v_res := public.card_link_resolve(p_table, p_id, p_door);
    PERFORM public.card_link_write(p_table, p_id, v_res, false, p_actor, 'maker');
    RETURN jsonb_build_object('state', v_res->>'state', 'record_id', v_res->'record_id', 'made', false, 'missing', '[]'::jsonb);
  END IF;
  IF v_made->>'status' IS DISTINCT FROM 'created' THEN
    RAISE EXCEPTION 'card_make_graded: the pipeline did not take the card (%)', COALESCE(v_made->>'status', 'no answer') USING ERRCODE = 'P0001';
  END IF;
  v_rec := (v_made->'record'->>'id')::uuid;
  IF v_biz_note IS NOT NULL THEN
    PERFORM public.flows_note(v_rec, v_pipe, f.key, left(v_biz_note, 4000));
  END IF;
  UPDATE public.crm_records SET source_detail = v_detail WHERE id = v_rec AND source_detail IS NULL AND v_detail IS NOT NULL;
  PERFORM public.crm_4847_record_icp_set_core(v_rec, v_pipe, ARRAY[v_g->>'icp'], v_g->>'icp', p_actor);
  PERFORM public.crm_4847_answers_save_core(v_rec, v_pipe, v_g->'answers', CASE WHEN p_by_hand THEN 'panel' ELSE 'form' END, NULL, p_actor, p_via);
  SELECT x.grade INTO v_grade FROM public.crm_record_pipelines x WHERE x.record_id = v_rec AND x.pipeline = v_pipe;
  IF v_grade IS NULL THEN
    RAISE EXCEPTION 'card_not_graded' USING ERRCODE = 'P0001', DETAIL = 'The answers did not give a grade.';
  END IF;
  PERFORM set_config('mingla.card_making', v_prev, true);
  PERFORM public.card_link_write(p_table, p_id,
    v_res || jsonb_build_object('state', 'on_card', 'record_id', v_rec, 'candidates', jsonb_build_array(v_rec), 'matched_on', NULL,
      'grading', jsonb_build_object('icp', v_g->>'icp', 'grade', v_grade, 'region_id', v_g->>'region_id', 'country', v_g->>'country',
                                    'missing', '[]'::jsonb, 'graded_by', CASE WHEN p_by_hand THEN p_actor END)),
    COALESCE(p_by_hand, false), p_actor, 'made');
  RETURN jsonb_build_object('state', 'on_card', 'record_id', v_rec, 'made', true, 'missing', '[]'::jsonb, 'pipeline', v_pipe, 'grade', v_grade);
END;
$fn$;

REVOKE ALL ON FUNCTION public.card_links_recheck_on(), public.card_links_since(), public.card_flow_card(uuid),
  public.card_link_live_card(uuid, text[]), public.card_link_hits(text[], jsonb), public.card_source_rule(text, uuid),
  public.card_flat_answers(jsonb), public.card_link_facts(text, uuid), public.card_link_resolve(text, uuid, uuid),
  public.tool_about_prefill(uuid), public.lead_grade_check(text, uuid), public.card_door_word(text),
  public.card_link_write(text, uuid, jsonb, boolean, text, text), public.card_make_graded(text, uuid, text, text, boolean, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.card_links_recheck_on(), public.card_links_since(), public.card_flow_card(uuid),
  public.card_link_live_card(uuid, text[]), public.card_link_hits(text[], jsonb), public.card_source_rule(text, uuid),
  public.card_flat_answers(jsonb), public.card_link_facts(text, uuid), public.card_link_resolve(text, uuid, uuid),
  public.tool_about_prefill(uuid), public.lead_grade_check(text, uuid), public.card_door_word(text),
  public.card_link_write(text, uuid, jsonb, boolean, text, text), public.card_make_graded(text, uuid, text, text, boolean, uuid)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Rechecks (spec 4.9): they only link; each source's own step makes cards
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.card_link_recheck(p_table text, p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_res jsonb; cur public.card_links;
BEGIN
  IF NOT public.card_links_recheck_on() THEN RETURN; END IF;
  IF COALESCE(current_setting('mingla.card_making', true), '') = p_table || ':' || p_id::text THEN RETURN; END IF;
  v_res := public.card_link_resolve(p_table, p_id);
  IF v_res IS NULL THEN
    DELETE FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id;
    RETURN;
  END IF;
  SELECT * INTO cur FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id;
  -- A response a person graded but has not made a card from stays needs_grading with its missing list.
  IF v_res->>'state' = 'needs_grading' AND cur.state = 'needs_grading' THEN
    v_res := v_res || jsonb_build_object('grading', jsonb_build_object('missing', to_jsonb(cur.missing)));
  END IF;
  PERFORM public.card_link_write(p_table, p_id, v_res, false, 'system@usemingla.com', 'recheck');
END;
$fn$;

-- Every link row that shares a key or a card with what changed.
CREATE FUNCTION public.card_link_recheck_keys(p_keys text[], p_tails text[], p_records uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE r record; v_n integer := 0;
BEGIN
  IF NOT public.card_links_recheck_on() THEN RETURN 0; END IF;
  p_keys := array_remove(COALESCE(p_keys, '{}'), NULL); p_tails := array_remove(COALESCE(p_tails, '{}'), NULL);
  p_records := array_remove(COALESCE(p_records, '{}'), NULL);
  FOR r IN
    SELECT DISTINCT l.source_table, l.source_id FROM public.card_links l
     WHERE (cardinality(p_keys) > 0 AND (l.email_key = ANY (p_keys) OR l.phone_key = ANY (p_keys) OR l.handle_key = ANY (p_keys)))
        OR (cardinality(p_tails) > 0 AND l.phone_tail7 = ANY (p_tails))
        OR (cardinality(p_records) > 0 AND (l.record_id = ANY (p_records) OR l.candidates && p_records))
     LIMIT 500
  LOOP
    PERFORM public.card_link_recheck(r.source_table, r.source_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$fn$;

-- The identifiers of a card (for a restore, a merge or a pipeline change).
CREATE FUNCTION public.card_link_record_keys(p_record uuid) RETURNS TABLE(keys text[], tails text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE(array_agg(DISTINCT i.value_key), '{}'),
         COALESCE(array_agg(DISTINCT right(i.national, 7)) FILTER (WHERE i.kind = 'phone' AND i.national IS NOT NULL), '{}')
    FROM public.crm_record_identifiers i WHERE i.record_id = p_record
$$;

CREATE FUNCTION public.card_link_src_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  -- A response flows_step or forms_submit_core inserts is linked by its own maker straight after (flows_card_for_response,
  -- forms_route_submission), which also applies the returning-person rules and notes; a recheck here would link it first
  -- and skip them. Every other insert links here.
  IF TG_TABLE_NAME = 'form_submissions' AND TG_OP = 'INSERT' AND current_setting('mingla.card_link_maker_follows', true) = 'on' THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM public.card_link_recheck(TG_TABLE_NAME, NEW.id);
    IF TG_TABLE_NAME = 'book_call_leads' THEN
      -- A booking made inside a flow response is that response's: its own row goes, the response is checked.
      IF (to_jsonb(NEW)->>'form_submission_id') IS NOT NULL THEN
        PERFORM public.card_link_recheck('form_submissions', (to_jsonb(NEW)->>'form_submission_id')::uuid);
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    -- A recheck never blocks the response itself; card_links_drift lists what it missed.
    RAISE WARNING '[card_link_src] % % sqlstate=%', TG_TABLE_NAME, NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER card_link_src_form_submissions AFTER INSERT OR UPDATE OF email, phone_e164, is_test, answers ON public.form_submissions
  FOR EACH ROW EXECUTE FUNCTION public.card_link_src_trg();
CREATE TRIGGER card_link_src_form_sessions AFTER INSERT OR UPDATE OF email, phone_e164, is_test, answers, submission_id ON public.form_sessions
  FOR EACH ROW EXECUTE FUNCTION public.card_link_src_trg();
CREATE TRIGGER card_link_src_explorer_app_leads AFTER INSERT OR UPDATE OF email ON public.explorer_app_leads
  FOR EACH ROW EXECUTE FUNCTION public.card_link_src_trg();
CREATE TRIGGER card_link_src_book_call_leads AFTER INSERT OR UPDATE OF email, phone_e164, form_submission_id ON public.book_call_leads
  FOR EACH ROW EXECUTE FUNCTION public.card_link_src_trg();

CREATE FUNCTION public.card_link_ident_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_keys text[] := '{}'; v_tails text[] := '{}'; v_recs uuid[] := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN
    v_keys := v_keys || OLD.value_key; v_recs := v_recs || OLD.record_id;
    IF OLD.kind = 'phone' AND OLD.national IS NOT NULL THEN v_tails := v_tails || right(OLD.national, 7); END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_keys := v_keys || NEW.value_key; v_recs := v_recs || NEW.record_id;
    IF NEW.kind = 'phone' AND NEW.national IS NOT NULL THEN v_tails := v_tails || right(NEW.national, 7); END IF;
  END IF;
  BEGIN
    PERFORM public.card_link_recheck_keys(v_keys, v_tails, v_recs);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[card_link_ident] sqlstate=%', SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER card_link_ident AFTER INSERT OR UPDATE OR DELETE ON public.crm_record_identifiers
  FOR EACH ROW EXECUTE FUNCTION public.card_link_ident_trg();

CREATE FUNCTION public.card_link_card_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE k record;
BEGIN
  BEGIN
    SELECT * INTO k FROM public.card_link_record_keys(NEW.id);
    PERFORM public.card_link_recheck_keys(k.keys, k.tails, ARRAY[NEW.id, NEW.merged_into_id]);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[card_link_card] % sqlstate=%', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER card_link_card AFTER UPDATE OF archived_at, deleted_at, merged_into_id, pipeline ON public.crm_records
  FOR EACH ROW WHEN (OLD.archived_at IS DISTINCT FROM NEW.archived_at OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
                     OR OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id OR OLD.pipeline IS DISTINCT FROM NEW.pipeline)
  EXECUTE FUNCTION public.card_link_card_trg();

CREATE FUNCTION public.card_link_pipe_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE k record; v_rec uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN v_rec := OLD.record_id; ELSE v_rec := NEW.record_id; END IF;
  BEGIN
    SELECT * INTO k FROM public.card_link_record_keys(v_rec);
    PERFORM public.card_link_recheck_keys(k.keys, k.tails, ARRAY[v_rec]);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[card_link_pipe] % sqlstate=%', v_rec, SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER card_link_pipe AFTER INSERT OR DELETE ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.card_link_pipe_trg();

CREATE FUNCTION public.card_link_demo_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_sub uuid;
BEGIN
  BEGIN
    SELECT k.form_submission_id INTO v_sub FROM public.book_call_leads k WHERE k.id = NEW.booking_id;
    IF v_sub IS NOT NULL THEN PERFORM public.card_link_recheck('form_submissions', v_sub);
    ELSE PERFORM public.card_link_recheck('book_call_leads', NEW.booking_id); END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING '[card_link_demo] % sqlstate=%', NEW.booking_id, SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER card_link_demo AFTER INSERT OR UPDATE OF record_id ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.card_link_demo_trg();

-- The Programme's card maker (G-5). Not behind the kill switch. It never blocks the member's own save.
CREATE FUNCTION public.creator_program_joined() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_id uuid := NEW.creator_account_id;
BEGIN
  BEGIN
    PERFORM public.card_make_graded('creator_profiles', v_id, 'program@usemingla.com', 'program-join', false);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[creator_program_joined] creator=% sqlstate=%', v_id, SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
CREATE TRIGGER creator_program_joined AFTER INSERT OR UPDATE OF home_city_id ON public.creator_profiles
  FOR EACH ROW EXECUTE FUNCTION public.creator_program_joined();
CREATE TRIGGER creator_program_joined AFTER INSERT OR UPDATE ON public.creator_handles
  FOR EACH ROW EXECUTE FUNCTION public.creator_program_joined();
CREATE TRIGGER creator_program_joined AFTER INSERT OR UPDATE ON public.creator_packages
  FOR EACH ROW EXECUTE FUNCTION public.creator_program_joined();

REVOKE ALL ON FUNCTION public.card_link_recheck(text, uuid), public.card_link_recheck_keys(text[], text[], uuid[]),
  public.card_link_record_keys(uuid), public.card_link_src_trg(), public.card_link_ident_trg(), public.card_link_card_trg(), public.card_link_pipe_trg(),
  public.card_link_demo_trg(), public.creator_program_joined() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.card_link_recheck(text, uuid), public.card_link_recheck_keys(text[], text[], uuid[]),
  public.card_link_record_keys(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Existing functions extended in place (each copied from its latest body)
-- ---------------------------------------------------------------------------
-- flows_step: copied from its latest body (20290219104847_issue_4847_m52_flows_server_rules.sql and later); the change is marked #4847 M60.
CREATE OR REPLACE FUNCTION public.flows_step(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      -- The maker (flows_card_for_response) links this response straight after, with the returning-person rules.
      PERFORM set_config('mingla.card_link_maker_follows', 'on', true);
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
      PERFORM set_config('mingla.card_link_maker_follows', '', true);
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
        PERFORM set_config('mingla.card_link_maker_follows', 'on', true);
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
        PERFORM set_config('mingla.card_link_maker_follows', '', true);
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

  -- #4847 M60: the card is made once the response is fully graded (the last graded answer or the City step can complete
  -- it); idempotent, so a response already on a card only rechecks.
  IF s.id IS NOT NULL AND v_step->>'type' <> 'details' THEN
    SELECT * INTO s FROM public.form_submissions WHERE id = s.id;
    IF NOT s.is_test AND s.crm_record_id IS NULL THEN
      BEGIN
        v_card := public.flows_card_for_response(s.id, v_token_card);
      EXCEPTION WHEN others THEN
        RAISE WARNING '[flows_step] card not made sub=% sqlstate=%', s.id, SQLSTATE;
      END;
    END IF;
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
$function$;

-- crm_record_create_core: copied from its latest body (20290219104847); #4847 M60 adds 'flow-make' and 'program-join' to the twin allow-list.
CREATE OR REPLACE FUNCTION public.crm_record_create_core(p_pipeline text, p_fields jsonb, p_actor text, p_via text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_clean    jsonb;
  v_owners   text[];
  v_key      text;
  v_existing public.crm_records;
  v_rec      public.crm_records;
  v_first    text;
  v_moved    text;
  v_now      timestamptz := clock_timestamp();
  v_idents   jsonb;
  v_hits     jsonb;
  v_id       jsonb;
  v_bname    text;      -- #4847 M29
  v_pknown   boolean;   -- #4847 M29
  v_eff      record;    -- #4847 M29
  v_bkey     text;      -- #4847 M29
  v_twin     uuid;      -- #4847 M52 (final gate 3 P2-F4-4)
BEGIN
  -- #4847 M29: a host card is a person. business_name (the business when no brand or place is linked) and
  -- person_known (false: a "contact not known yet" card, titled by its business) are read here, not by
  -- crm_validate_fields.
  IF jsonb_typeof(p_fields) = 'object' AND (p_fields ? 'business_name' OR p_fields ? 'person_known') THEN
    IF p_pipeline <> 'hosts' THEN
      RAISE EXCEPTION 'field_not_for_pipeline: "business_name" and "person_known" only apply to Hosts. Leave them out for a creator.'
        USING ERRCODE = '22023';
    END IF;
    v_bname := public.crm_4847_clean_business(p_fields->'business_name');
    IF p_fields ? 'person_known' THEN
      IF jsonb_typeof(p_fields->'person_known') <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_value: "person_known" takes true or false.' USING ERRCODE = '22023';
      END IF;
      v_pknown := (p_fields->>'person_known')::boolean;
    END IF;
    p_fields := p_fields - 'business_name' - 'person_known';
  END IF;
  -- #4847 M52 (final gate 3 P2-F4-4): a flow (or the unfinished-form sweep) that found a person's name (and business)
  -- on another live card asks for a twin: the card keeps the real name as its title and a hidden mark joins the
  -- live-name key. These system callers only: the flows actor on a flow- channel; the sweep's system actor on the
  -- system channel; (final gate 4 P3-F5-7) the tools actor on a tool- channel (tool_report_card) and the leads-into-cards
  -- data move on its own lead-match channel (crm_4847_match_leads). No signed-in caller reaches any of them: a person's
  -- via is NULL and an agent's is claude or codex (crm_ctx). For anyone else the key is left in place and refused as an
  -- unknown field, as before.
  IF jsonb_typeof(p_fields) = 'object' AND p_fields ? 'name_twin'
     AND ((p_actor = 'flows@usemingla.com' AND COALESCE(p_via, '') LIKE 'flow-%')
          OR (p_actor = 'system@usemingla.com' AND p_via = 'system')
          OR (p_actor = 'tools@usemingla.com' AND COALESCE(p_via, '') LIKE 'tool-%')
          OR p_via = 'lead-match'
          OR p_via IN ('flow-make', 'program-join')) THEN   -- #4847 M60: card_make_graded (a person's Make a card; a Programme join)
    IF p_fields->'name_twin' = 'true'::jsonb THEN v_twin := pg_catalog.gen_random_uuid(); END IF;
    p_fields := p_fields - 'name_twin';
  END IF;
  v_clean := public.crm_validate_fields(p_pipeline, p_fields, 'create');
  v_owners := CASE
    WHEN jsonb_typeof(v_clean->'owners') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(v_clean->'owners'))
    ELSE ARRAY[p_actor]
  END;
  -- #4847 M29: the card as it will be stored (a person named in "contact" becomes the title, the typed
  -- name its business), and its key: the person and the business together.
  SELECT * INTO v_eff FROM public.crm_4847_person_effective(p_pipeline, v_clean->>'name', v_clean->>'contact', v_bname, v_pknown,
    v_clean->>'source', (v_clean->>'place_pool_id')::uuid, (v_clean->>'brand_id')::uuid);
  v_key := public.crm_name_key(v_eff.name);
  v_bkey := COALESCE(public.crm_name_key(v_eff.business_name), '');

  IF p_via IS NOT NULL AND v_clean ? 'allow_shared_identifier' THEN
    RAISE EXCEPTION 'field_not_for_agents: Only a person can add a second record that shares a contact detail. Ask your person.'
      USING ERRCODE = '22023';
  END IF;
  v_idents := CASE WHEN jsonb_typeof(v_clean->'identifiers') = 'array' THEN v_clean->'identifiers' ELSE '[]'::jsonb END;
  -- One add at a time per contact detail, so two requests that carry the same
  -- one cannot both find it free.
  FOR v_id IN SELECT e FROM jsonb_array_elements(v_idents) AS e ORDER BY e->>'kind', e->>'value_key' LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'crm_ident:' || p_pipeline || ':' || (v_id->>'kind') || ':'
      || CASE WHEN v_id->>'kind' = 'phone'
              THEN right(public.crm_phone_national(v_id->>'value_key'), 7) ELSE v_id->>'value_key' END, 0));
  END LOOP;

  -- An exact duplicate is an answer, not an error. Nothing is written.
  SELECT * INTO v_existing FROM public.crm_records c
   WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL
     AND v_twin IS NULL;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END IF;
  -- #4847 M29: a card already titled by this business with nobody named on it yet (or no business of its own) is
  -- the same card, as before M29; a booked demo or a lead then links to it (a linked demo names its person).
  IF v_eff.business_name IS NOT NULL AND p_pipeline = 'hosts' AND v_twin IS NULL THEN
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.name_key = public.crm_name_key(v_eff.business_name)
       AND (NOT c.person_known OR c.business_key IS NULL)
     ORDER BY c.person_known, c.created_at, c.id
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
    END IF;
  END IF;

  -- A contact detail another record already holds is a duplicate too. A
  -- person may add anyway; an agent may not.
  IF jsonb_array_length(v_idents) > 0 THEN
    v_hits := public.crm_identifier_matches(p_pipeline, v_idents, NULL);
    IF jsonb_array_length(v_hits) > 0
       AND NOT (p_via IS NULL AND COALESCE(v_clean->'allow_shared_identifier' = 'true'::jsonb, false)) THEN
      RETURN jsonb_build_object('status', 'duplicate', 'reason', 'identifier',
                                'existing', v_hits->0->'record', 'matched_on', v_hits->0->'matched_on',
                                'others', jsonb_array_length(v_hits) - 1);
    END IF;
  END IF;

  v_first := public.crm_pipeline_def(p_pipeline)->'stages'->0->>'id';
  BEGIN
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'off', true);  -- #4847 M29: stored as computed above
    INSERT INTO public.crm_records (
      pipeline, name, icp, region_id, stage, contact, channel, source, next_action, due_on,
      brand_id, place_id, followers, agreement, rate,
      contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at,
      created_by, created_at, updated_by, updated_at, business_name, person_known, name_twin)
    VALUES (
      p_pipeline, v_eff.name, v_clean->>'icp', (v_clean->>'region_id')::uuid, v_first,
      v_eff.contact, v_clean->>'channel', v_clean->>'source', v_clean->>'next_action',
      (v_clean->>'due_on')::date, (v_clean->>'brand_id')::uuid, (v_clean->>'place_pool_id')::uuid,
      (v_clean->>'followers')::integer, v_clean->>'agreement', v_clean->>'rate',
      v_clean->>'contact_rule',
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_clean->>'contact_rule_reason' END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN p_actor END,
      CASE WHEN (v_clean->>'contact_rule') IS NOT NULL THEN v_now END,
      p_actor, v_now, p_actor, v_now, v_eff.business_name, v_eff.person_known, v_twin)
    RETURNING * INTO v_rec;
    PERFORM pg_catalog.set_config('mingla.crm4847_person_sync', 'on', true);
  EXCEPTION WHEN unique_violation THEN
    -- Two people added the same name at the same moment: the second one gets
    -- the same "duplicate" answer.
    SELECT * INTO v_existing FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.name_key = v_key AND COALESCE(c.business_key, '') = v_bkey AND c.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'try_again: Another change to the same record happened at the same moment, so nothing was saved. Send the same request again.'
        USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('status', 'duplicate', 'reason', 'name', 'existing', public.crm_record_lite_json(v_existing));
  END;

  INSERT INTO public.crm_record_owners (record_id, owner_email, added_by, added_at)
  SELECT v_rec.id, o.e, p_actor, v_now FROM unnest(v_owners) AS o(e);

  INSERT INTO public.crm_record_identifiers (record_id, kind, platform, value, value_key, created_by, created_at)
  SELECT v_rec.id, e->>'kind', e->>'platform', e->>'value', e->>'value_key', p_actor, v_now
  FROM jsonb_array_elements(v_idents) AS e;

  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec.id, 'created', p_actor, p_via, 'Added to the pipeline.', v_now, v_now);

  IF v_rec.brand_id IS NOT NULL THEN
    v_moved := public.crm_apply_brand_link(v_rec.id);
  END IF;

  PERFORM public.crm_audit(p_actor, 'crm.record_create', 'crm_record', v_rec.id::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', p_pipeline, 'name', v_rec.name,
                                         'owners', to_jsonb(v_owners), 'moved_to', v_moved, 'via', p_via,
                                         'identifiers', NULLIF(jsonb_array_length(v_idents), 0),
                                         'contact_rule', v_clean->>'contact_rule')));

  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = v_rec.id;
  RETURN jsonb_build_object('status', 'created', 'record', public.crm_record_json(v_rec), 'moved_to', v_moved);
END;
$function$;

-- crm_home_summary without the retired beta count (#4847 M60).
CREATE OR REPLACE FUNCTION public.crm_home_summary(p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v         record;
  v_utc     date := (now() AT TIME ZONE 'UTC')::date;
  v_today   date;
  v_month   date;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_today := CASE WHEN p_today BETWEEN v_utc - 1 AND v_utc + 1 THEN p_today ELSE v_utc END;
  v_month := date_trunc('month', v_utc::timestamp)::date;
  RETURN jsonb_build_object(
    'me', jsonb_build_object(
      'email', v.actor_email,
      'display_name', public.crm_display_name(v.actor_email),
      'role', public.admin_team_role()),
    'today', v_today,
    'month_start', v_month,
    'can_set_targets', public.is_admin_user(),
    'stages', public.crm_stage_counts_json(),
    'due', jsonb_build_object(
      'mine', public.crm_due_json(v.actor_email, v_today, 50),
      'team', public.crm_due_json(NULL, v_today, 0)),
    'targets', public.crm_targets_json(v_month));
END;
$function$;

-- crm_team_summary without the retired beta count (#4847 M60).
CREATE OR REPLACE FUNCTION public.crm_team_summary(p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v        record;
  v_utc    date := (now() AT TIME ZONE 'UTC')::date;
  v_today  date;
  v_month  date;
  v_week   timestamptz;
  v_people jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only an owner or admin can open the team dashboard.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.crm_ctx();
  v_today := CASE WHEN p_today BETWEEN v_utc - 1 AND v_utc + 1 THEN p_today ELSE v_utc END;
  v_month := date_trunc('month', v_utc::timestamp)::date;
  v_week  := date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  -- Every teammate, then anyone else who logged something this week (so no
  -- logged activity is hidden). The system is not a person.
  WITH people AS (
    SELECT d.email, d.role, d.status, 0 AS grp, (d.role = 'owner') AS is_owner
    FROM public.admin_team_directory() d
    UNION ALL
    SELECT DISTINCT a.actor_email, NULL::text, 'former'::text, 1, false
    FROM public.crm_activity a
    WHERE a.actor_email IS NOT NULL
      AND a.created_at >= v_week
      AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = a.actor_email)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'email', p.email,
           'display_name', public.crm_display_name(p.email),
           'role', p.role,
           'status', p.status,
           'touches', (SELECT count(*) FROM public.crm_activity a
                        WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week),
           'touches_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'touch' AND a.created_at >= v_week AND a.via = 'codex')),
           'stage_moves', (SELECT count(*) FROM public.crm_activity a
                            WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week),
           'stage_moves_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'stage_move' AND a.created_at >= v_week AND a.via = 'codex')),
           'added', (SELECT count(*) FROM public.crm_activity a
                      WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week),
           'added_by', jsonb_build_object(
             'person', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via IS NULL),
             'claude', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via = 'claude'),
             'codex', (SELECT count(*) FROM public.crm_activity a WHERE a.actor_email = p.email AND a.kind = 'created' AND a.created_at >= v_week AND a.via = 'codex')),
           'overdue', (SELECT count(*) FROM public.crm_records r
                        JOIN public.crm_record_owners o ON o.record_id = r.id AND o.owner_email = p.email
                       WHERE r.deleted_at IS NULL AND r.due_on < v_today
                         AND NOT COALESCE((public.crm_stage_def(r.pipeline, r.stage)->>'terminal')::boolean, false)),
           'due_today', (SELECT count(*) FROM public.crm_records r
                          JOIN public.crm_record_owners o ON o.record_id = r.id AND o.owner_email = p.email
                         WHERE r.deleted_at IS NULL AND r.due_on = v_today
                           AND NOT COALESCE((public.crm_stage_def(r.pipeline, r.stage)->>'terminal')::boolean, false)))
         ORDER BY p.grp, p.is_owner DESC, p.email), '[]'::jsonb)
    INTO v_people
  FROM people p;

  RETURN jsonb_build_object(
    'me', jsonb_build_object(
      'email', v.actor_email,
      'display_name', public.crm_display_name(v.actor_email),
      'role', public.admin_team_role()),
    'today', v_today,
    'month_start', v_month,
    'week_start', v_week,
    'stages', public.crm_stage_counts_json(),
    'due', public.crm_due_json(NULL, v_today, 200),
    'by_person', v_people,
    'targets', public.crm_targets_json(v_month));
END;
$function$;

-- crm_team_pulse without the retired beta count (#4847 M60).
CREATE OR REPLACE FUNCTION public.crm_team_pulse(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v record;
  v_len interval;
  v_now jsonb;
  v_before jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only an owner or admin can open the team dashboard.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.crm_ctx();
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '92 days' OR p_to > now() + interval '1 day' THEN
    RAISE EXCEPTION 'invalid_query: Pick a period of at most 92 days that has started.' USING ERRCODE = '22023';
  END IF;
  v_len := p_to - p_from;

  SELECT jsonb_object_agg(k.which, k.body) INTO v_now FROM (
    SELECT b.which, jsonb_build_object(
      'hosts_contacted', (SELECT count(DISTINCT a.record_id) FROM public.crm_activity a JOIN public.crm_records r ON r.id = a.record_id
                           WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL AND r.archived_at IS NULL AND a.created_at >= b.f AND a.created_at < b.t
                             AND ((a.kind = 'touch' AND a.direction = 'outbound') OR (a.kind = 'stage_move' AND a.to_stage = 'contacted'))),
      'hosts_onboarded', (SELECT count(DISTINCT a.record_id) FROM public.crm_activity a JOIN public.crm_records r ON r.id = a.record_id
                           WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL AND r.archived_at IS NULL AND a.kind = 'stage_move' AND a.to_stage IN ('onboarded', 'live')
                             AND a.created_at >= b.f AND a.created_at < b.t),
      'moves', jsonb_build_object(
        'hosts', COALESCE((SELECT jsonb_object_agg(m.to_stage, m.n) FROM (
                    SELECT a.to_stage, count(DISTINCT a.record_id) AS n FROM public.crm_activity a JOIN public.crm_records r ON r.id = a.record_id
                     WHERE r.pipeline = 'hosts' AND r.deleted_at IS NULL AND r.archived_at IS NULL AND a.kind = 'stage_move' AND a.created_at >= b.f AND a.created_at < b.t
                     GROUP BY a.to_stage) m), '{}'::jsonb),
        'creators', COALESCE((SELECT jsonb_object_agg(m.to_stage, m.n) FROM (
                    SELECT a.to_stage, count(DISTINCT a.record_id) AS n FROM public.crm_activity a JOIN public.crm_records r ON r.id = a.record_id
                     WHERE r.pipeline = 'creators' AND r.deleted_at IS NULL AND r.archived_at IS NULL AND a.kind = 'stage_move' AND a.created_at >= b.f AND a.created_at < b.t
                     GROUP BY a.to_stage) m), '{}'::jsonb))) AS body
    FROM (VALUES ('now', p_from, p_to), ('before', p_from - v_len, p_from)) b(which, f, t)
  ) k;
  v_before := v_now->'before';
  RETURN jsonb_build_object('from', p_from, 'to', p_to, 'now', v_now->'now', 'before', v_before);
END;
$function$;
-- crm_vocab: copied from its latest body; #4847 M60 adds the creator_program source (a Programme join).
CREATE OR REPLACE FUNCTION public.crm_vocab()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
      {"id": "flow",            "label": "Flow"},
      {"id": "creator_program", "label": "Creator Programme"}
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
$function$;

-- ---------------------------------------------------------------------------
-- 10. The product paths, rewired to card_make_graded
-- ---------------------------------------------------------------------------
-- flows_card_for_response (M52), rewired: the pipeline comes from card_source_rule (the About you "Cards" value; the
-- old switch was a dead tap, F-A), two matches make nothing (F-B), and a card is made only fully graded. A matched card
-- keeps the returning-person rules of M52 (Do not contact note, Lost back to New lead, unpark, already Live note).
CREATE OR REPLACE FUNCTION public.flows_card_for_response(p_submission uuid, p_token_card uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  s public.form_submissions; f public.forms; c public.crm_records; x public.crm_record_pipelines;
  v_pipe text; v_rec uuid; v_prev uuid; v_action text; v_first text; v_res jsonb; v_rule jsonb; v_pipes text[];
  v_label text; v_stage_pos integer; v_live_pos integer; v_ok boolean; v_due timestamptz := now() + interval '2 hours'; v_business text;
  v_park jsonb;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id;
  v_prev := s.crm_record_id;
  v_res := public.card_make_graded('form_submissions', s.id, 'flows@usemingla.com', left('flow-' || f.key, 40), false, p_token_card);
  IF v_res->>'state' IS DISTINCT FROM 'on_card' THEN
    UPDATE public.form_submissions SET routing_status = 'lead_only', updated_at = now()
     WHERE id = s.id AND routing_status IS DISTINCT FROM 'lead_only' AND crm_record_id IS NULL;
    RETURN jsonb_build_object('record_id', NULL, 'action', v_res->>'state', 'missing', v_res->'missing');
  END IF;
  v_rec := (v_res->>'record_id')::uuid;
  v_rule := public.card_source_rule('form_submissions', s.id);
  SELECT COALESCE(array_agg(p), '{}') INTO v_pipes FROM jsonb_array_elements_text(v_rule->'link_pipes') p;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;
  v_pipe := COALESCE(v_rule->>'makes', CASE WHEN c.pipeline = ANY (v_pipes) THEN c.pipeline ELSE v_pipes[1] END);
  IF COALESCE((v_res->>'made')::boolean, false) THEN
    PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Came through the flow ''%s'' (%s).', f.name, public.flows_entry_word(s.entry_point)));
    -- M52 Q2 kept: a card's first grade C from a flow parks it by the question set's C rule (made before Demo booked).
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = v_rec AND p.pipeline = v_pipe;
    IF x.grade = 'C' AND x.parked_until IS NULL THEN
      SELECT rv.grade_actions->'C'->'park' INTO v_park FROM public.grading_rubric_versions rv WHERE rv.id = x.rubric_version_id;
      IF jsonb_typeof(v_park) IS DISTINCT FROM 'object' THEN v_park := public.grading_4847_default_actions(v_pipe)->'C'->'park'; END IF;
      IF jsonb_typeof(v_park) = 'object' THEN
        -- [TRANSITIONAL] "or their next paid date if sooner" waits on the paid-date source, as in M52. Exit: crm_4847_park_core reads it.
        PERFORM public.crm_4847_park_core(v_rec, v_pipe, public.ops_today(NULL) + COALESCE((v_park->>'days')::integer, 90),
          left(format('Grade C from the flow ''%s''', f.name), 300), 'flows@usemingla.com', left('flow-' || f.key, 40));
      END IF;
    END IF;
    UPDATE public.form_submissions SET routing_status = 'routed', updated_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('record_id', v_rec, 'action', 'made', 'pipeline', v_pipe);
  END IF;
  IF v_prev IS NOT DISTINCT FROM v_rec THEN
    RETURN jsonb_build_object('record_id', v_rec, 'action', COALESCE(s.card_action, 'matched'), 'repeat', true);
  END IF;

  -- A card that already held their email or phone (gap 10, gap 19).
  v_first := public.crm_pipeline_def(v_pipe)->'stages'->0->>'id';
  v_action := 'matched';
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = v_rec AND p.pipeline = v_pipe;
  IF x.record_id IS NOT NULL THEN
    v_stage_pos := (public.crm_stage_def(v_pipe, x.stage)->>'pos')::integer;
    v_live_pos := (public.crm_stage_def(v_pipe, CASE v_pipe WHEN 'hosts' THEN 'live' ELSE 'booked' END)->>'pos')::integer;
    IF c.contact_rule IN ('do_not_contact', 'warm_intro_only') THEN
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Answered the flow ''%s''. %s: nothing is sent and nobody is alerted.',
                                f.name, CASE c.contact_rule WHEN 'do_not_contact' THEN 'Do not contact' ELSE 'Warm intro only' END));
      v_action := 'noted';
    ELSIF x.stage IN ('lost', 'passed') THEN
      v_label := public.crm_stage_def(v_pipe, v_first)->>'label';
      BEGIN
        IF v_pipe = 'hosts' AND c.pipeline = 'hosts' THEN
          v_ok := public.crm_engine_move(v_rec, ARRAY['lost'], v_first, format('they came back through the flow ''%s''', f.name), NULL);
        ELSE
          IF c.pipeline = v_pipe THEN
            UPDATE public.crm_records SET stage = v_first, stage_reason = NULL, updated_by = 'flows@usemingla.com', updated_at = clock_timestamp()
             WHERE id = v_rec;
          ELSE
            UPDATE public.crm_record_pipelines SET stage = v_first WHERE record_id = v_rec AND pipeline = v_pipe;
          END IF;
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
          VALUES (v_rec, 'stage_move', 'flows@usemingla.com', left('flow-' || f.key, 40),
                  left(format('Came back through the flow ''%s''.', f.name), 4000), x.stage, v_first, clock_timestamp(), clock_timestamp(), v_pipe);
          v_ok := true;
        END IF;
      EXCEPTION WHEN others THEN
        v_ok := false;
      END;
      PERFORM public.flows_note(v_rec, v_pipe, f.key, CASE WHEN v_ok
        THEN format('Came back through the flow ''%s'': back to %s.', f.name, v_label)
        ELSE format('Came back through the flow ''%s''. The card stays closed: move it to %s if they are back.', f.name, v_label) END);
      PERFORM public.crm_4847_alert_raise(v_rec, v_pipe, 'follow_up', left(format('Came back: %s answered %s', c.name, f.name), 200), v_due,
                                          'follow_up:flow:' || s.id::text, jsonb_build_object('form_key', f.key, 'submission_id', s.id));
      v_action := 'reopened';
    ELSIF x.parked_until IS NOT NULL THEN
      UPDATE public.crm_record_pipelines SET parked_until = NULL, parked_reason = NULL WHERE record_id = v_rec AND pipeline = v_pipe;
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Unparked: came back through the flow ''%s''.', f.name));
      PERFORM public.crm_4847_alert_raise(v_rec, v_pipe, 'follow_up', left(format('Back from park: %s answered %s', c.name, f.name), 200), v_due,
                                          'follow_up:flow:' || s.id::text, jsonb_build_object('form_key', f.key, 'submission_id', s.id));
      v_action := 'unparked';
    ELSIF v_stage_pos >= v_live_pos THEN
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Answered the flow ''%s'' (already %s).', f.name, public.crm_stage_def(v_pipe, x.stage)->>'label'));
      v_action := 'noted';
    ELSE
      PERFORM public.flows_note(v_rec, v_pipe, f.key, format('Came back through the flow ''%s'' (%s).', f.name, public.flows_entry_word(s.entry_point)));
    END IF;
  END IF;
  -- Final test P2-5: the business typed in About you fills an empty business name on a host card (never overwrites).
  IF v_pipe = 'hosts' THEN
    v_business := public.card_link_facts('form_submissions', s.id)->>'business';
    IF v_business IS NOT NULL AND NULLIF(btrim(COALESCE(c.business_name, '')), '') IS NULL AND c.pipeline = 'hosts'
       AND NOT EXISTS (SELECT 1 FROM public.crm_records o WHERE o.pipeline = c.pipeline AND o.name_key = c.name_key AND o.id <> c.id
                          AND o.deleted_at IS NULL AND COALESCE(o.business_key, '') = COALESCE(public.crm_name_key(v_business), '')) THEN
      BEGIN
        UPDATE public.crm_records SET business_name = v_business, updated_by = 'flows@usemingla.com', updated_at = clock_timestamp()
         WHERE id = v_rec AND NULLIF(btrim(COALESCE(business_name, '')), '') IS NULL;
      EXCEPTION WHEN unique_violation THEN
        NULL;   -- the same name and business were saved on another card at the same moment: the card keeps its own
      END;
    END IF;
  END IF;
  UPDATE public.form_submissions SET card_action = v_action, routing_status = 'noted_existing', updated_at = now() WHERE id = s.id;
  RETURN jsonb_build_object('record_id', v_rec, 'action', v_action, 'pipeline', v_pipe);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_card_for_response(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_card_for_response(uuid, uuid) TO service_role;

-- forms_route_submission (M20), rewired: a legacy form's card is made only graded; there is no community_host default.
CREATE OR REPLACE FUNCTION public.forms_route_submission(p_submission_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_s public.form_submissions; v_f public.forms; v_def jsonb; v_res jsonb; v_rec uuid; v_status text; v_qual jsonb; v_prev uuid;
BEGIN
  SELECT * INTO v_s FROM public.form_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'submission_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = v_s.form_id;
  SELECT definition INTO v_def FROM public.form_versions WHERE id = v_s.form_version_id;
  v_prev := v_s.crm_record_id;
  BEGIN
    v_res := public.card_make_graded('form_submissions', p_submission_id, 'forms@usemingla.com', left('form-' || v_f.key, 40), false);
    v_rec := NULLIF(v_res->>'record_id', '')::uuid;
    IF v_res->>'state' = 'on_card' AND COALESCE((v_res->>'made')::boolean, false) THEN
      v_status := 'routed';
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
              left(format('Came from the form ''%s'' on %s', v_f.name, v_s.page_path), 4000), now(), now());
    ELSIF v_res->>'state' = 'on_card' THEN
      v_status := 'noted_existing';
      IF v_prev IS DISTINCT FROM v_rec THEN
        INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
        VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
                left(format('Sent the form ''%s'' from %s', v_f.name, v_s.page_path), 4000), now(), now());
      END IF;
    ELSE
      v_status := 'lead_only';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The submission still stands; it waits in Flows > Responses.
    RAISE WARNING '[forms_route_submission] failed sub=% sqlstate=%', p_submission_id, SQLSTATE;
    UPDATE public.form_submissions SET routing_status = 'failed', updated_at = now() WHERE id = p_submission_id;
    RETURN jsonb_build_object('routing_status', 'failed');
  END;
  UPDATE public.form_submissions SET routing_status = v_status, updated_at = now() WHERE id = p_submission_id;
  IF v_status = 'lead_only' THEN
    RETURN jsonb_build_object('routing_status', v_status, 'card_state', v_res->>'state');
  END IF;
  BEGIN
    v_qual := public.forms_4847_qualify_submission(p_submission_id, v_status = 'routed');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[forms_route_submission] qualifier not scored sub=% sqlstate=%', p_submission_id, SQLSTATE;
    v_qual := jsonb_build_object('status', 'failed');
  END;
  RETURN jsonb_build_object('routing_status', v_status, 'crm_record_id', v_rec, 'qualifier', v_qual->>'status');
END;
$fn$;

-- forms_session_make_card (M56), now link-only: a session links to the card that holds its email or phone and
-- raises the follow up there; it never makes a card.
CREATE OR REPLACE FUNCTION public.forms_session_make_card(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'pg_catalog', 'pg_temp' AS $fn$
DECLARE s public.form_sessions; f public.forms; v_res jsonb; v_rec uuid; v_pipe text; c public.crm_records; v_flow boolean;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_res := public.card_link_resolve('form_sessions', s.id);
  IF v_res IS NULL THEN RETURN NULL; END IF;
  PERFORM public.card_link_write('form_sessions', s.id, v_res, false, 'system@usemingla.com', 'maker');
  IF v_res->>'state' IS DISTINCT FROM 'on_card' THEN RETURN NULL; END IF;
  v_rec := (v_res->>'record_id')::uuid;
  IF s.crm_record_id IS NOT DISTINCT FROM v_rec AND s.outcome IN ('card_found', 'noted_existing', 'card_made') THEN RETURN v_rec; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;
  v_pipe := CASE WHEN f.audience = 'creator' THEN 'creators' ELSE 'hosts' END;
  v_flow := f.kind = 'flow' AND public.flows_is_flow_version(s.form_version_id);
  -- The two rules as before: a form's session on a card it already had is a History note only (M11 'noted_existing');
  -- a flow's session raises a follow-up on the response's card (M52 'card_found').
  IF NOT v_flow THEN
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
    VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
            left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
            now(), now());
    UPDATE public.form_sessions SET outcome = 'noted_existing', last_error = NULL WHERE id = s.id;
    RETURN v_rec;
  END IF;
  IF c.contact_rule IS NULL THEN
    PERFORM public.crm_4847_alert_raise(v_rec, v_pipe, 'follow_up',
              left(format('Follow up: stopped at step %s of %s', COALESCE(public.flows_step_number(s.form_version_id, s.step_reached), 1), f.name), 200),
              now() + interval '2 hours', 'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id));
  END IF;
  UPDATE public.form_sessions SET outcome = 'card_found', last_error = NULL WHERE id = s.id;
  RETURN v_rec;
END;
$fn$;

-- tool_report_card (M58), rewired: the report makes a graded Hosts card through card_make_graded (the "About your
-- business" answers, G-3), or links to the card that holds the email or phone. card_make_graded makes the card only once About is saved (G-3). A matched card keeps the history-line-only
-- behaviour; Do not contact and Warm intro only cards get that line only.
CREATE OR REPLACE FUNCTION public.tool_report_card(p_tool_lead uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  t public.tool_leads; v_email text; v_phone text; v_before uuid; v_res jsonb; v_rec uuid; v_tool text; v_business text; v_note text;
  v_pipe text; v_action text; c public.crm_records;
BEGIN
  SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_tool_lead;
  IF NOT FOUND OR t.lane IS DISTINCT FROM 'web' THEN RETURN NULL; END IF;
  v_email := lower(btrim(COALESCE(t.email, '')));
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN v_email := NULL; END IF;
  v_phone := CASE WHEN jsonb_typeof(t.input) = 'object' AND COALESCE(t.input->>'phone_e164', '') ~ '^\+[1-9][0-9]{6,14}$' THEN t.input->>'phone_e164' END;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RETURN jsonb_build_object('record_id', NULL, 'action', 'anonymous');   -- an anonymous run: no card, no row
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tool_card:' || COALESCE(v_email, v_phone), 0));
  SELECT l.record_id INTO v_before FROM public.card_links l WHERE l.source_table = 'tool_leads' AND l.source_id = t.id AND l.state = 'on_card';
  v_tool := public.tool_report_name(t.tool);
  v_business := NULLIF(left(btrim(regexp_replace(COALESCE(t.input->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 160), '');
  v_res := public.card_make_graded('tool_leads', t.id, 'tools@usemingla.com', left('tool-' || t.tool, 40), false);
  IF v_res->>'state' IS DISTINCT FROM 'on_card' THEN
    RETURN jsonb_build_object('record_id', NULL, 'action', v_res->>'state', 'missing', v_res->'missing');
  END IF;
  v_rec := (v_res->>'record_id')::uuid;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;
  v_pipe := c.pipeline;
  IF COALESCE((v_res->>'made')::boolean, false) THEN
    v_action := 'made';
    v_note := format('Came from %s%s: %s', v_tool, CASE WHEN v_business IS NOT NULL THEN format(' (%s)', v_business) ELSE '' END,
                     public.tool_report_link(t));
    IF COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'tool_cards.next_action'), false) THEN
      PERFORM public.crm_4847_alert_raise(v_rec, 'hosts', 'task', left('Review tool lead: ' || v_tool, 200), now() + interval '2 days',
                                          'tool_review:' || v_rec::text,
                                          jsonb_build_object('verb', 'open', 'priority', 'low', 'tool', t.tool, 'tool_lead_id', t.id));
    END IF;
  ELSIF v_before IS NOT DISTINCT FROM v_rec THEN
    RETURN jsonb_build_object('record_id', v_rec, 'action', 'matched', 'pipeline', v_pipe, 'repeat', true);
  ELSE
    -- stage, grade, park and owners stay exactly as they are
    v_action := CASE WHEN c.contact_rule IN ('do_not_contact', 'warm_intro_only') THEN 'noted_rule' ELSE 'matched' END;
    v_note := format('Used %s: %s', v_tool, public.tool_report_link(t));
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (v_rec, 'note', 'tools@usemingla.com', left('tool-' || t.tool, 40), left(v_note, 4000), clock_timestamp(), clock_timestamp(), v_pipe);
  RETURN jsonb_build_object('record_id', v_rec, 'action', v_action, 'pipeline', v_pipe);
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_report_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_report_card(uuid) TO service_role;

DROP TRIGGER tool_report_card ON public.tool_leads;
CREATE TRIGGER tool_report_card AFTER INSERT OR UPDATE OF email, input, about ON public.tool_leads
  FOR EACH ROW WHEN (NEW.lane = 'web') EXECUTE FUNCTION public.tool_report_card_trigger();

-- flows_versions_guard (M52), plus the About you "Cards" rule: 'hosts', 'creators' or 'none'; a Locals flow keeps 'none'.
CREATE OR REPLACE FUNCTION public.flows_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE v_kind text; v_aud text; v_problems jsonb; v_st jsonb;
BEGIN
  SELECT f.kind, f.audience INTO v_kind, v_aud FROM public.forms f WHERE f.id = NEW.form_id;
  IF v_kind = 'flow' THEN
    IF NEW.publish_reason IS NULL THEN
      RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
    END IF;
    v_problems := public.flows_definition_problems(NEW.definition, true, v_aud);
    -- #4847 M60: the only card setting.
    FOR v_st IN SELECT st FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.definition->'steps') = 'array' THEN NEW.definition->'steps' ELSE '[]'::jsonb END) st
                 WHERE st->>'type' = 'details' LOOP
      IF COALESCE(v_st->>'card', '') NOT IN ('hosts', 'creators', 'none') THEN
        v_problems := v_problems || jsonb_build_object('path', 'steps.' || (v_st->>'id') || '.card', 'code', 'bad_card');
      ELSIF v_st->>'card' <> 'none' AND v_aud = 'local' THEN
        v_problems := v_problems || jsonb_build_object('path', 'steps.' || (v_st->>'id') || '.card', 'code', 'card_for_locals');
      END IF;
    END LOOP;
    IF jsonb_array_length(v_problems) > 0 THEN
      RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_problems::text;
    END IF;
  ELSIF NEW.definition->>'schema' = 'flow/1' THEN
    RAISE EXCEPTION 'flow_definition_on_form' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 11. Drift guard, nightly audit, catch-up (spec 4.10, 5)
-- ---------------------------------------------------------------------------
-- Every response row in scope: (source_table, source_id, created_at).
CREATE FUNCTION public.card_links_scope() RETURNS TABLE(source_table text, source_id uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'form_submissions', s.id, s.created_at FROM public.form_submissions s
  UNION ALL SELECT 'form_sessions', x.id, x.created_at FROM public.form_sessions x WHERE x.submission_id IS NULL
  UNION ALL SELECT 'tool_leads', t.id, t.created_at FROM public.tool_leads t
   WHERE t.lane = 'web' AND (NULLIF(btrim(COALESCE(t.email, '')), '') IS NOT NULL OR COALESCE(t.input->>'phone_e164', '') <> '')
  UNION ALL SELECT 'explorer_app_leads', e.id, e.created_at FROM public.explorer_app_leads e
  UNION ALL SELECT 'book_call_leads', k.id, k.created_at FROM public.book_call_leads k WHERE k.form_submission_id IS NULL
  UNION ALL SELECT 'creator_profiles', p.creator_account_id, p.created_at FROM public.creator_profiles p
$$;

CREATE FUNCTION public.card_links_drift(p_limit integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_rows jsonb; v_ungraded integer; v_since timestamptz := public.card_links_since();
BEGIN
  WITH a AS (   -- (a) in scope with no link row
    SELECT 'no_row' AS why, sc.source_table, sc.source_id FROM public.card_links_scope() sc
     WHERE NOT EXISTS (SELECT 1 FROM public.card_links l WHERE l.source_table = sc.source_table AND l.source_id = sc.source_id)
  ), b AS (     -- (b) not on a card while an exact key hits a live card in its pipelines
    SELECT 'unlinked' AS why, l.source_table, l.source_id FROM public.card_links l
     WHERE l.state IN ('needs_grading', 'no_card', 'response_only')
       AND EXISTS (SELECT 1 FROM public.crm_record_identifiers i
                    WHERE ((i.kind = 'email' AND i.value_key = l.email_key) OR (i.kind = 'phone' AND i.value_key = l.phone_key)
                           OR (i.kind = 'handle' AND i.value_key = l.handle_key))
                      AND public.card_link_live_card(i.record_id, l.link_pipes) IS NOT NULL)
  ), c AS (     -- (c) on a card that is not live or not in its pipelines
    SELECT 'dead_card' AS why, l.source_table, l.source_id FROM public.card_links l
     WHERE l.state = 'on_card' AND public.card_link_live_card(l.record_id, l.link_pipes) IS DISTINCT FROM l.record_id
  ), d AS (     -- (d) a mirror that disagrees
    SELECT 'mirror' AS why, l.source_table, l.source_id FROM public.card_links l
      LEFT JOIN public.form_submissions s ON l.source_table = 'form_submissions' AND s.id = l.source_id
      LEFT JOIN public.form_sessions x ON l.source_table = 'form_sessions' AND x.id = l.source_id
      LEFT JOIN public.tool_report_cards t ON l.source_table = 'tool_leads' AND t.tool_lead_id = l.source_id
      LEFT JOIN public.creator_program_cards m ON l.source_table = 'creator_profiles' AND m.creator_account_id = l.source_id
     WHERE (l.source_table = 'form_submissions' AND s.crm_record_id IS DISTINCT FROM l.record_id)
        OR (l.source_table = 'form_sessions' AND x.crm_record_id IS DISTINCT FROM l.record_id)
        OR (l.source_table = 'tool_leads' AND l.state <> 'test' AND t.crm_record_id IS DISTINCT FROM l.record_id)
        OR (l.source_table = 'creator_profiles' AND m.record_id IS DISTINCT FROM l.record_id)
  ), allr AS (SELECT * FROM a UNION ALL SELECT * FROM b UNION ALL SELECT * FROM c UNION ALL SELECT * FROM d)
  SELECT jsonb_build_object('count', count(*), 'sample', COALESCE((SELECT jsonb_agg(jsonb_build_object('why', z.why, 'source', z.source_table, 'id', z.source_id))
                                                                     FROM (SELECT * FROM allr LIMIT GREATEST(COALESCE(p_limit, 20), 0)) z), '[]'::jsonb))
    INTO v_rows FROM allr;
  -- (e) product cards made after the cutover without a main ICP, a city or a grade (guards the commit trigger being dropped)
  SELECT count(*) INTO v_ungraded FROM public.crm_records c
   WHERE c.created_at >= v_since AND c.deleted_at IS NULL AND c.merged_into_id IS NULL
     AND c.source IN ('flow','website','ad','free_tool','unfinished_form','qr','inbound','scheduler','booking','creator_program')
     AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = lower(btrim(c.created_by)))
     AND (c.region_id IS NULL
          OR NOT EXISTS (SELECT 1 FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = c.pipeline AND i.is_main)
          OR NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = c.pipeline AND x.grade IS NOT NULL));
  RETURN v_rows || jsonb_build_object('ungraded', v_ungraded);
END;
$fn$;

CREATE FUNCTION public.card_links_audit() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v jsonb;
BEGIN
  v := public.card_links_drift(20);
  INSERT INTO public.card_links_audit_runs (drift, ungraded, sample) VALUES ((v->>'count')::integer, (v->>'ungraded')::integer, v->'sample');
  DELETE FROM public.card_links_audit_runs WHERE at < now() - interval '90 days';
  RETURN v;
END;
$fn$;

-- One-off catch-up (links only). Admin (crm_4847_move_admin) or the service role. Never makes, grades, reclassifies or
-- moves a card; never overrides a by-hand link. Rows from before the cutover that match nothing are response_only.
CREATE FUNCTION public.card_links_catch_up(p_batch integer DEFAULT 500, p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_actor text; v_since timestamptz := public.card_links_since(); r record; cur public.card_links; v_res jsonb; v_run uuid;
  v_n jsonb := jsonb_build_object('seen', 0, 'on_card', 0, 'newly_linked', 0, 'relinked', 0, 'unlinked', 0, 'two_match', 0,
                                  'response_only', 0, 'needs_grading', 0, 'test', 0, 'no_details', 0, 'mirrors_fixed', 0);
  v_state text; v_pre boolean; v_before text; v_rem integer; v_mirror boolean; v_action text; v_prior uuid;
BEGIN
  -- Who may run it: the service role, the database's own jobs (no request at all), or a signed-in admin. Any call
  -- that came through the API as a person is checked by that person (auth.uid()), as the other data moves are.
  IF auth.role() = 'service_role' THEN
    v_actor := NULL;
  ELSIF auth.uid() IS NOT NULL OR session_user = 'authenticator' OR auth.role() IN ('authenticated', 'anon') THEN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
    v_actor := public.crm_4847_move_admin();
  END IF;
  v_actor := COALESCE(v_actor, 'system@usemingla.com');
  PERFORM set_config('statement_timeout', '60s', true);
  PERFORM set_config('lock_timeout', '5s', true);
  IF NOT COALESCE(p_dry_run, true) THEN
    INSERT INTO public.crm_4847_move_runs (kind, counts, actor_email) VALUES ('card_links', '{}'::jsonb, v_actor) RETURNING id INTO v_run;
  END IF;
  FOR r IN
    SELECT sc.* FROM public.card_links_scope() sc
     WHERE NOT EXISTS (SELECT 1 FROM public.card_links l WHERE l.source_table = sc.source_table AND l.source_id = sc.source_id AND l.checked_at >= v_since)
        -- and rows the drift guard lists (a recheck missed while the switch was off)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(public.card_links_drift(1000)->'sample') d
                    WHERE d->>'source' = sc.source_table AND (d->>'id')::uuid = sc.source_id)
     ORDER BY sc.created_at, sc.source_id
     LIMIT LEAST(GREATEST(COALESCE(p_batch, 500), 1), 5000)
  LOOP
    v_n := jsonb_set(v_n, '{seen}', to_jsonb((v_n->>'seen')::integer + 1));
    SELECT * INTO cur FROM public.card_links l WHERE l.source_table = r.source_table AND l.source_id = r.source_id;
    v_pre := COALESCE(cur.pre_cutover, false) OR r.created_at < v_since;
    v_res := public.card_link_resolve(r.source_table, r.source_id);
    CONTINUE WHEN v_res IS NULL;
    v_state := v_res->>'state';
    IF v_pre AND v_state = 'needs_grading' THEN v_state := 'response_only'; END IF;
    v_res := v_res || jsonb_build_object('state', v_state, 'pre_cutover', v_pre);
    -- The prior link: the link row's card, or (before a row's first check) the card its own mirror held from the old paths.
    v_prior := COALESCE(cur.record_id, CASE r.source_table
      WHEN 'form_submissions' THEN (SELECT s.crm_record_id FROM public.form_submissions s WHERE s.id = r.source_id)
      WHEN 'form_sessions' THEN (SELECT s.crm_record_id FROM public.form_sessions s WHERE s.id = r.source_id)
      WHEN 'tool_leads' THEN (SELECT d.crm_record_id FROM public.tool_report_cards d WHERE d.tool_lead_id = r.source_id) END);
    v_action := CASE
      WHEN v_state = 'on_card' AND v_prior IS NULL THEN 'newly_linked'
      WHEN v_state = 'on_card' AND v_prior IS DISTINCT FROM (v_res->>'record_id')::uuid THEN 'relinked'
      WHEN v_state <> 'on_card' AND v_prior IS NOT NULL THEN 'unlinked' END;
    v_n := jsonb_set(v_n, ARRAY[v_state], to_jsonb(COALESCE((v_n->>v_state)::integer, 0) + 1));
    IF v_action IS NOT NULL THEN v_n := jsonb_set(v_n, ARRAY[v_action], to_jsonb((v_n->>v_action)::integer + 1)); END IF;
    v_mirror := (r.source_table = 'form_submissions' AND EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.id = r.source_id
                   AND s.crm_record_id IS DISTINCT FROM CASE WHEN v_state = 'on_card' THEN (v_res->>'record_id')::uuid END))
             OR (r.source_table = 'form_sessions' AND EXISTS (SELECT 1 FROM public.form_sessions s WHERE s.id = r.source_id
                   AND s.crm_record_id IS DISTINCT FROM CASE WHEN v_state = 'on_card' THEN (v_res->>'record_id')::uuid END));
    IF v_mirror THEN v_n := jsonb_set(v_n, '{mirrors_fixed}', to_jsonb((v_n->>'mirrors_fixed')::integer + 1)); END IF;
    IF NOT COALESCE(p_dry_run, true) THEN
      v_before := cur.state;
      PERFORM public.card_link_write(r.source_table, r.source_id, v_res, false, v_actor, 'catch_up');
      IF v_action IS NOT NULL OR v_state = 'two_match' THEN
        INSERT INTO public.crm_4847_move_items (run_id, action, record_id, source_table, source_id, prior_record_id, prior_state, before)
        VALUES (v_run, CASE WHEN v_state = 'two_match' THEN 'two_match' WHEN v_state = 'on_card' THEN 'link_set' ELSE 'link_cleared' END,
                (v_res->>'record_id')::uuid, r.source_table, r.source_id, v_prior, v_before,
                jsonb_build_object('state', v_before, 'record_id', v_prior));
      END IF;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_rem FROM public.card_links_scope() sc
   WHERE NOT EXISTS (SELECT 1 FROM public.card_links l WHERE l.source_table = sc.source_table AND l.source_id = sc.source_id AND l.checked_at >= v_since);
  IF v_run IS NOT NULL THEN UPDATE public.crm_4847_move_runs SET counts = v_n WHERE id = v_run; END IF;
  RETURN v_n || jsonb_build_object('dry_run', COALESCE(p_dry_run, true), 'remaining', v_rem, 'run_id', v_run);
END;
$fn$;

REVOKE ALL ON FUNCTION public.card_links_scope(), public.card_links_drift(integer), public.card_links_audit(),
  public.card_links_catch_up(integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.card_links_scope(), public.card_links_drift(integer), public.card_links_audit() TO service_role;
GRANT EXECUTE ON FUNCTION public.card_links_catch_up(integer, boolean) TO authenticated, service_role;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  IF current_database() <> COALESCE(current_setting('cron.database_name', true), 'postgres') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_card_links_audit') THEN PERFORM cron.unschedule('issue_4847_card_links_audit'); END IF;
  PERFORM cron.schedule('issue_4847_card_links_audit', '50 3 * * *', 'SELECT public.card_links_audit()');
END
$cron$;

-- ---------------------------------------------------------------------------
-- 12. Retired (spec 4.6, 4.13; D-2, C-2)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.crm_4847_match_leads(boolean);
DROP FUNCTION IF EXISTS public.crm_beta_lead_to_host(uuid);
DROP FUNCTION IF EXISTS public.crm_beta_leads_list();
DROP FUNCTION IF EXISTS public.admin_beta_leads_list();
DROP FUNCTION IF EXISTS public.crm_demo_create_record(uuid);
DROP FUNCTION IF EXISTS public.admin_form_session_link_record(uuid, uuid);
-- The retired Leads list's two by-hand lead links (a lead's card is now the card_links mirror, I-4847-CARD-LINK-ONE-WRITER).
DROP FUNCTION IF EXISTS public.admin_lead_link_crm(uuid, uuid);
DROP FUNCTION IF EXISTS public.crm_4847_lead_link(uuid, uuid, text);

-- flows_s6_form_to_flow: copied from its latest body (20290223104847_issue_4847_m56_flows_migrate_forms.sql); #4847 M60:
-- the moved flow's About you names its Cards setting, so the M60 publish guard takes it.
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
        -- #4847 M60: About you names its Cards setting (a published flow must): the form's own card switch, by audience.
        jsonb_strip_nulls(jsonb_build_object('id', 'about_you', 'type', 'details', 'form_fields', v_fields,
          'card', CASE WHEN p_def->'routing'->'card'->'on' = 'true'::jsonb AND p_audience IN ('host','creator')
                       THEN CASE p_audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END ELSE 'none' END,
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

-- forms_session_finish: copied from its latest body (20290114074847_issue_4847_m10_alerts_next_up_history.sql); #4847 M60:
-- a session the sweep linked (card_found) has its follow-up cleared when the form is finished.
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
    RETURNING s.id, s.work_card_id, s.crm_record_id, s.outcome
  LOOP
    v_n := v_n + 1;
    IF r.work_card_id IS NOT NULL THEN
      PERFORM public.forms_session_close_card(r.work_card_id, v_body);
    END IF;
    -- #4847 M60: the sweep links a session to its card ('card_found') and raises its follow-up there, so a finished
    -- form clears it on a linked card too.
    IF r.crm_record_id IS NOT NULL AND r.outcome IN ('card_made', 'card_found') THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (r.crm_record_id, 'note', 'forms@usemingla.com', 'system', v_body, now(), now());
      UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'They finished the form.'
       WHERE a.dedupe_key = 'follow_up:form_session:' || r.id::text AND a.cleared_at IS NULL;   -- #4847 M10
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;

-- forms_submit_core: copied from its latest body (20280725004452_issue_4452_flow_validator.sql); #4847 M60: the routed
-- submission is linked by forms_route_submission, not by the insert recheck first (so a card the person is on is noted).
CREATE OR REPLACE FUNCTION public.forms_submit_core(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_key   uuid := (p->>'idempotency_key')::uuid;
  v_form  public.forms;
  v_ver   public.form_versions;
  v_email text := lower(btrim(COALESCE(p->>'email', '')));
  v_prev  public.form_submissions;
  v_sub   uuid;
  v_consent boolean := COALESCE(p->'consent' = 'true'::jsonb, false);
  -- #4452 B26: v_test is stored on the row (a caller's flag, or inbound_lead_is_test once the
  -- name is known); v_caller_test alone keeps its old meaning (no routing, no run).
  v_caller_test boolean := COALESCE(p->'is_test' = 'true'::jsonb, false);
  v_test  boolean := COALESCE(p->'is_test' = 'true'::jsonb, false);
  v_check jsonb;
  v_route jsonb := NULL;
  v_run   uuid := NULL;
  v_existing uuid;
BEGIN
  -- Step 5: idempotency (the column and the side table). #4452 rework 1 (P2-9):
  -- concurrent retries with one key serialise on a per-key lock first, so the
  -- second sees the first's committed row and replays it (no unique violation,
  -- no double-counted resubmit).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('forms_submit_key:' || v_key::text, 0));
  SELECT id INTO v_existing FROM public.form_submissions WHERE idempotency_key = v_key;
  IF NOT FOUND THEN
    SELECT submission_id INTO v_existing FROM public.form_submission_keys WHERE idempotency_key = v_key;
  END IF;
  IF v_existing IS NOT NULL THEN
    SELECT * INTO v_prev FROM public.form_submissions WHERE id = v_existing;
    RETURN jsonb_build_object('replay', true, 'submission_id', v_prev.id, 'lead_event_id', v_prev.lead_event_id,
                              'deduped', v_prev.idempotency_key <> v_key, 'lead_label', v_prev.lead_label);
  END IF;

  SELECT * INTO v_form FROM public.forms WHERE id = (p->>'form_id')::uuid;
  IF NOT FOUND OR v_form.status <> 'live' THEN RAISE EXCEPTION 'form_closed' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_ver FROM public.form_versions WHERE id = v_form.live_version_id;
  v_check := public.forms_validate_answers(v_ver.definition, p->'answers',
               COALESCE((p->>'today')::date, (now() AT TIME ZONE 'UTC')::date));
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'validation' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  IF v_email <> COALESCE(v_check->>'email', '') THEN RAISE EXCEPTION 'validation' USING ERRCODE = '22023'; END IF;
  v_consent := (v_check->>'consent')::boolean;
  -- #4452 B26: a test or internal email or name (the one rule every lead source uses) is a test
  -- submission: it never counts in Forms KPIs, Results or Submissions, its lead event is a test,
  -- it gets no pipeline card and no 24 h dedupe, and its run still starts so staff can test the
  -- live flow end to end (waits shrink to one minute, subjects start with "[Test]").
  v_test := v_caller_test OR COALESCE(public.inbound_lead_is_test(v_email, v_check->>'name'), false);

  -- Step 9: one row per form, email and 24 h.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('forms_submit:' || v_form.id || ':' || v_email, 0));
  SELECT * INTO v_prev FROM public.form_submissions
   WHERE form_id = v_form.id AND email = v_email AND created_at > now() - interval '24 hours' AND NOT is_test
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND AND NOT v_test THEN
    -- The key claims this resubmit exactly once (the conflict target is the key).
    INSERT INTO public.form_submission_keys (idempotency_key, submission_id) VALUES (v_key, v_prev.id)
    ON CONFLICT (idempotency_key) DO NOTHING;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('replay', true, 'submission_id', v_prev.id, 'lead_event_id', v_prev.lead_event_id,
                                'deduped', true, 'lead_label', v_prev.lead_label);
    END IF;
    UPDATE public.form_submissions SET
      answers = v_check->'values',
      name = COALESCE(v_check->>'name', name),
      phone_e164 = COALESCE(v_check->>'phone_e164', phone_e164),
      phone_country = COALESCE(v_check->>'phone_country', phone_country),
      -- consent only goes false -> true
      marketing_consent = marketing_consent OR v_consent,
      consent_text = CASE WHEN marketing_consent THEN consent_text WHEN v_consent THEN left(p->>'consent_text', 300) ELSE consent_text END,
      consent_at = CASE WHEN marketing_consent THEN consent_at WHEN v_consent THEN now() ELSE consent_at END,
      utm_source = COALESCE(left(p->'utm'->>'source', 100), utm_source),
      utm_medium = COALESCE(left(p->'utm'->>'medium', 100), utm_medium),
      utm_campaign = COALESCE(left(p->'utm'->>'campaign', 150), utm_campaign),
      utm_content = COALESCE(left(p->'utm'->>'content', 150), utm_content),
      utm_term = COALESCE(left(p->'utm'->>'term', 150), utm_term),
      utm_id = COALESCE(left(p->'utm'->>'id', 100), utm_id),
      resubmit_count = resubmit_count + 1,
      last_resubmitted_at = now(),
      updated_at = now()
     WHERE id = v_prev.id;
    IF v_prev.crm_record_id IS NOT NULL THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_prev.crm_record_id, 'note', 'forms@usemingla.com', left('form-' || v_form.key, 40),
              left(format('Sent the form again: %s (%s)', v_form.name, COALESCE(p->>'page_path', '/')), 4000), now(), now());
    END IF;
    RETURN jsonb_build_object('replay', false, 'deduped', true, 'submission_id', v_prev.id,
                              'lead_event_id', v_prev.lead_event_id, 'lead_label', v_prev.lead_label);
  END IF;

  -- #4847 M60: a submission forms_route_submission routes is linked by that maker straight after (it notes a card the
  -- person was already on); one it does not route (a test, a book-a-call details row) links at insert.
  IF NOT v_test AND p->>'placement' IS DISTINCT FROM 'book_call_details' THEN
    PERFORM set_config('mingla.card_link_maker_follows', 'on', true);
  END IF;
  INSERT INTO public.form_submissions (
    form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, phone_country, answers,
    time_zone, page_path, placement, spot_key, block_id, utm_source, utm_medium, utm_campaign, utm_content,
    utm_term, utm_id, click_source, referrer_host, ads_allowed, marketing_consent, consent_text, consent_at, is_test)
  VALUES (
    v_form.id, v_ver.id, v_form.audience, v_key, v_email, v_check->>'name', v_check->>'phone_e164',
    v_check->>'phone_country', v_check->'values', left(p->>'time_zone', 64), left(COALESCE(p->>'page_path', '/'), 300),
    p->>'placement', NULLIF(p->>'spot_key', ''), NULLIF(p->>'block_id', '')::uuid,
    left(p->'utm'->>'source', 100), left(p->'utm'->>'medium', 100), left(p->'utm'->>'campaign', 150),
    left(p->'utm'->>'content', 150), left(p->'utm'->>'term', 150), left(p->'utm'->>'id', 100),
    p->>'click_source', left(p->>'referrer_host', 253), COALESCE(p->'ads_allowed' = 'true'::jsonb, false),
    v_consent, CASE WHEN v_consent THEN left(COALESCE(p->>'consent_text', ''), 300) END,
    CASE WHEN v_consent THEN now() END, v_test)
  RETURNING id INTO v_sub;
  PERFORM set_config('mingla.card_link_maker_follows', '', true);

  IF NOT v_test AND p->>'placement' IS DISTINCT FROM 'book_call_details' THEN
    v_route := public.forms_route_submission(v_sub);
  ELSE
    v_route := jsonb_build_object('routing_status', 'lead_only');
  END IF;
  -- Step 13: start the automation run (M3) for a live, enabled automation.
  IF to_regprocedure('public.forms_start_run(uuid,text,text)') IS NOT NULL
     AND p->>'placement' IS DISTINCT FROM 'book_call_details' AND NOT v_caller_test THEN
    v_run := public.forms_start_run(v_sub, p->>'time_zone', COALESCE(p->>'time_zone_source', 'fallback_utc'));
  END IF;
  RETURN jsonb_build_object('replay', false, 'deduped', false, 'submission_id', v_sub, 'lead_event_id', NULL,
                            'lead_label', v_form.audience, 'routing_status', v_route->>'routing_status',
                            'run_id', v_run, 'goal', COALESCE(v_ver.definition->'ads'->>'goal', 'none'),
                            'lead_on', COALESCE(v_ver.definition->'ads'->'lead_on' = 'true'::jsonb, false),
                            'form_key', v_form.key);
END;
$fn$;
-- forms_sessions_sweep: copied from its latest body (20290223104847_issue_4847_m56_flows_migrate_forms.sql); #4847 M60: it links, never makes.
CREATE OR REPLACE FUNCTION public.forms_sessions_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
        -- #4847 M60: a session never makes a card (I-4847-ONLY-FORMS-TOOLS-PROGRAM-MAKE-CARDS). It links to the card that
        -- holds its email or phone (card_links, through forms_session_make_card), else it stays a response.
        v_rec := public.forms_session_make_card(s.id);
        -- One card per person per form: a legacy open Work card from an earlier session of this form takes this one as a note.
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
          v_kind := 'noted';
        ELSIF v_card IS NOT NULL THEN
          PERFORM public.ops_card_event(v_card, 'system@usemingla.com', 'system', 'note',
            format('Started the form again on %s and stopped at step %s of %s.', s.page_path, s.answered_count, s.field_count),
            NULL, NULL, NULL, NULL);
          UPDATE public.form_sessions SET work_card_id = v_card, outcome = 'attached_to_card' WHERE id = s.id;
          v_kind := 'attached';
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
$function$;
-- ops_plan_tools (#4794 phase 1, latest): a Work plan step names a connector tool or person. #4847 M60 takes out
-- list_beta_leads with the tool (the beta programme is retired); the rest is unchanged.
CREATE OR REPLACE FUNCTION public.ops_plan_tools()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$ SELECT ARRAY[
  'get_started','my_day','find_records','get_record','check_names','find_mingla_link','check_contactable',
  'team_summary','add_records','upsert_record','update_records','move_stage','set_owners',
  'log_activity','record_reply',
  'list_content','add_content','update_content','assign_content','comment_content','move_content',
  'log_emails',
  'read_log','claim','release','plan_work','add_work','start_work','update_work','close_work','push_back',
  'list_work','my_work','list_calendar','runway_report','set_expected_event',
  'person']::text[] $function$;

-- team_agent_call: copied from its latest body; #4847 M60 retires the list_beta_leads tool (the beta programme is retired).
CREATE OR REPLACE FUNCTION public.team_agent_call(p_key_hash text, p_tool text, p_args jsonb, p_client text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '25s'
AS $function$
DECLARE
  c_tools constant text[] := ARRAY[
    'get_started', 'my_day', 'find_records', 'get_record', 'check_names',
    'find_mingla_link', 'check_contactable', 'team_summary',
    'add_records', 'upsert_record', 'update_records',
    'move_stage', 'set_owners', 'log_activity', 'record_reply', 'log_emails'];
  c_writes constant text[] := ARRAY[
    'add_records', 'upsert_record', 'update_records',
    'move_stage', 'set_owners', 'log_activity', 'record_reply', 'log_emails'];
  c_plumbing constant text[] := ARRAY[
    'mcp:initialize', 'mcp:ping', 'mcp:tools/list', 'mcp:resources/list', 'mcp:resources/read',
    'mcp:prompts/list', 'mcp:prompts/get', 'mcp:notification', 'mcp:other'];
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_rk constant text := '^[A-Za-z0-9_-]{8,70}$';
  -- The argument that holds the list, for each tool that takes one.
  c_lists constant jsonb := '{"add_records": "records", "update_records": "updates", "move_stage": "moves",
                              "set_owners": "items", "log_activity": "entries", "record_reply": "replies", "log_emails": "messages"}';
  v_auth    jsonb;
  v_key     uuid;
  v_owner   text;
  v_uid     uuid;
  v_agent   text;
  v_me      jsonb;
  v_lim     jsonb := public.team_agent_limits();
  v_args    jsonb := CASE WHEN jsonb_typeof(p_args) = 'object' THEN p_args ELSE '{}'::jsonb END;
  v_tool    text;
  v_started timestamptz := clock_timestamp();
  v_day     timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_n       bigint;
  v_oldest  timestamptz;
  v_retry   integer;
  v_token   text;
  v_words   text;
  v_call    uuid;
  v_client  text;
  v_result  jsonb;
  v_ok      boolean := false;
  v_m       text[];
  v_g       jsonb;
  v_date    date;
  v_int     integer;
  v_bool    boolean;
  v_name    jsonb;
  v_rows    jsonb;
  v_utc     date := (now() AT TIME ZONE 'UTC')::date;
  v_zone    text;
  v_zfrom   text;
  v_dfrom   text;
  v_dates   jsonb;
  v_lock_before text;
  v_field   text;
  v_list    jsonb;
  v_item    jsonb;
  v_idx     integer;
  v_id      uuid;
  v_one     jsonb;
  v_two     jsonb;
  v_row     jsonb;
  v_touch   jsonb;
  v_rk      text;
  v_stage   text;
  v_pipe    text;
  v_to      text;
  v_note    text;
  v_moved   text;
  v_replay  boolean;
  v_items   integer := 0;
  v_sum     jsonb := '{}'::jsonb;
  v_c1      integer := 0;
  v_c2      integer := 0;
  v_c3      integer := 0;
  v_c4      integer := 0;
  v_c5      integer := 0;
  v_want    integer := 0;
  v_cand    jsonb;
  v_chk     jsonb;
BEGIN
  -- A setup code, not a key: handed straight on. Nothing else here runs.
  IF p_tool = 'setup:redeem' THEN
    RETURN public.team_agent_setup_redeem(p_key_hash, p_client);
  END IF;

  v_auth := public.team_agent_resolve(p_key_hash);
  IF v_auth->>'auth' IS DISTINCT FROM 'ok' THEN
    RETURN '{"auth":"invalid"}'::jsonb;
  END IF;
  v_key   := (v_auth->>'key_id')::uuid;
  v_owner := v_auth->>'owner_email';
  v_uid   := (v_auth->>'uid')::uuid;
  v_agent := v_auth->>'agent';
  v_me    := jsonb_build_object('role', v_auth->>'role', 'agent', v_agent);
  -- Only a name from the fixed lists is ever stored.
  v_tool  := CASE WHEN p_tool = ANY (c_tools) OR p_tool = ANY (c_plumbing) THEN p_tool ELSE 'unknown' END;

  -- Limits. A refused request is recorded and does not count against the key.
  -- One request at a time per key from here to the end of the transaction, so
  -- the count below and the row written after it are one step: two requests
  -- arriving together can never both be "the last one allowed". A request
  -- waits for its turn for a bounded time only.
  v_lock_before := current_setting('lock_timeout');
  BEGIN
    PERFORM set_config('lock_timeout', (v_lim->>'key_wait_ms') || 'ms', true);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('team_agent_limit:' || v_key::text, 0));
    PERFORM set_config('lock_timeout', v_lock_before, true);
  EXCEPTION WHEN lock_not_available THEN
    PERFORM set_config('lock_timeout', v_lock_before, true);
    INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, duration_ms, outcome)
    VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started,
            LEAST(2147483647, GREATEST(0, round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)))::integer,
            'limited');
    RETURN jsonb_build_object('limited',
      jsonb_build_object('retry_after_s', 2, 'token', 'busy',
        'message', 'Another request from your agent is still running. Wait 2 seconds, then send this one again. Nothing was lost.'),
      'me', v_me);
  END;
  SELECT count(*), min(c.started_at) INTO v_n, v_oldest
  FROM public.team_agent_calls c
  WHERE c.key_id = v_key AND c.started_at > v_started - interval '60 seconds' AND c.outcome <> 'limited';
  IF v_n >= (v_lim->>'requests_per_minute')::integer THEN
    v_retry := GREATEST(1, LEAST(60, ceil(60 - extract(epoch FROM (v_started - v_oldest)))::integer));
    v_token := 'rate_limited';
    v_words := format('Your agent has made a lot of requests in the last minute. Wait %s seconds, then carry on. Nothing was lost.', v_retry);
  ELSIF v_tool NOT LIKE 'mcp:%' THEN
    SELECT count(*) INTO v_n
    FROM public.team_agent_calls c
    WHERE c.key_id = v_key AND c.started_at >= v_day AND c.outcome <> 'limited' AND c.tool NOT LIKE 'mcp:%';
    IF v_n >= (v_lim->>'tool_calls_per_day')::integer THEN
      v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
      v_token := 'daily_limit';
      v_words := format('Your agent reached today''s limit of %s requests. It resets at midnight UTC. Ask the owner if you need more.', v_lim->>'tool_calls_per_day');
    ELSIF v_tool = ANY (c_writes) THEN
      SELECT COALESCE(sum(c.items), 0) INTO v_n
      FROM public.team_agent_calls c
      WHERE c.key_id = v_key AND c.started_at >= v_day AND c.outcome <> 'limited';
      -- The most this request could write, counted before it writes anything,
      -- so the day's limit is never passed part-way through a request.
      v_list := v_args->COALESCE(c_lists->>v_tool, 'record');
      v_want := CASE
        WHEN v_tool = 'upsert_record' THEN 1 + COALESCE((jsonb_typeof(v_args->'touch') = 'object')::integer, 0)
        WHEN jsonb_typeof(v_list) IS DISTINCT FROM 'array' THEN 1
        WHEN v_tool = 'add_records' THEN jsonb_array_length(v_list)
          + (SELECT count(*)::integer FROM jsonb_array_elements(v_list) AS e
              WHERE jsonb_typeof(e) = 'object' AND jsonb_typeof(e->'first_touch') = 'object')
        ELSE jsonb_array_length(v_list) END;
      v_list := NULL;
      IF v_n >= (v_lim->>'records_written_per_day')::integer THEN
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
        v_token := 'daily_limit';
        v_words := format('Your agent reached today''s limit of %s records written. It resets at midnight UTC. Ask the owner if you need more.', v_lim->>'records_written_per_day');
      ELSIF v_n + v_want > (v_lim->>'records_written_per_day')::integer THEN
        v_retry := GREATEST(1, ceil(extract(epoch FROM (v_day + interval '1 day' - v_started)))::integer);
        v_token := 'daily_limit';
        v_words := format('This request could write %s records and your agent has %s left of today''s %s. Nothing was written. Send fewer in one request, or wait: the count starts again at midnight UTC.',
          v_want, (v_lim->>'records_written_per_day')::integer - v_n, v_lim->>'records_written_per_day');
      END IF;
    END IF;
  END IF;
  IF v_token IS NOT NULL THEN
    INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at, duration_ms, outcome)
    VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started, 0, 'limited');
    RETURN jsonb_build_object('limited',
      jsonb_build_object('retry_after_s', v_retry, 'token', v_token, 'message', v_words), 'me', v_me);
  END IF;

  -- The request row. From here on, crm_ctx() answers "via" this agent for
  -- this person, in this transaction only.
  INSERT INTO public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at)
  VALUES (v_key, v_owner, v_uid, v_agent, v_tool, pg_current_xact_id(), v_started)
  RETURNING id INTO v_call;

  v_client := NULLIF(left(regexp_replace(COALESCE(p_client, ''), '[[:cntrl:]]', '', 'g'), 120), '');
  UPDATE public.team_agent_keys
     SET last_used_at = v_started, last_used_client = v_client
   WHERE id = v_key AND (last_used_at IS NULL OR last_used_at < v_started - interval '60 seconds');

  BEGIN
    IF v_tool LIKE 'mcp:%' THEN
      v_result := CASE
        WHEN v_tool IN ('mcp:resources/read', 'mcp:prompts/list', 'mcp:prompts/get') THEN public.team_agent_guide()
        ELSE '{}'::jsonb
      END;
    ELSE
      -- The gate, before anything else: the person must hold the crm area.
      PERFORM 1 FROM public.crm_ctx();

      -- "Today", for the tools that depend on a date: the date the request
      -- names, else today in the zone the request names, else today in the
      -- zone the key remembers, else today in UTC. The answer says which.
      IF v_tool IN ('my_day', 'team_summary', 'find_records') THEN
        v_zone := v_auth->>'time_zone';
        v_zfrom := 'your key';
        IF v_args ? 'time_zone' AND jsonb_typeof(v_args->'time_zone') <> 'null' THEN
          IF jsonb_typeof(v_args->'time_zone') <> 'string' OR (v_args->>'time_zone') !~ '^[A-Za-z0-9_+/-]{1,64}$'
             OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_args->>'time_zone') THEN
            RAISE EXCEPTION 'invalid_arguments: "time_zone" is missing or the wrong kind. Send a zone name such as America/New_York.' USING ERRCODE = '22023';
          END IF;
          v_zone := v_args->>'time_zone';
          v_zfrom := 'this request';
        END IF;
        BEGIN
          v_date := (clock_timestamp() AT TIME ZONE COALESCE(v_zone, 'UTC'))::date;
        EXCEPTION WHEN others THEN
          v_zone := NULL;      -- a remembered zone this server no longer knows
          v_date := v_utc;
        END;
        IF v_zone IS NULL THEN
          v_zone := 'UTC';
          v_zfrom := 'no zone is recorded for your key, so UTC';
        END IF;
        v_dfrom := 'the clock';
        IF v_args ? 'today' AND jsonb_typeof(v_args->'today') <> 'null' THEN
          BEGIN
            IF jsonb_typeof(v_args->'today') <> 'string' OR (v_args->>'today') !~ '^\d{4}-\d{2}-\d{2}$' THEN
              RAISE EXCEPTION 'bad' USING ERRCODE = '22007';
            END IF;
            v_date := (v_args->>'today')::date;
          EXCEPTION WHEN others THEN
            RAISE EXCEPTION 'invalid_arguments: "today" is missing or the wrong kind. Send a date such as 2026-10-13.' USING ERRCODE = '22023';
          END;
          IF v_date NOT BETWEEN v_utc - 1 AND v_utc + 1 THEN
            RAISE EXCEPTION 'invalid_arguments: "today" is missing or the wrong kind. Send your person''s own date today (it is within a day of the date in UTC), or leave it out.' USING ERRCODE = '22023';
          END IF;
          v_dfrom := 'this request';
        END IF;
        v_dates := jsonb_build_object('today', v_date, 'time_zone', v_zone, 'zone_from', v_zfrom, 'date_from', v_dfrom);
      END IF;

      -- A tool that takes a list: the list is there, holds 1 to 50 objects.
      v_field := c_lists->>v_tool;
      IF v_field IS NOT NULL THEN
        v_list := v_args->v_field;
        IF jsonb_typeof(v_list) IS DISTINCT FROM 'array' OR jsonb_array_length(v_list) < 1
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) AS e WHERE jsonb_typeof(e) <> 'object') THEN
          RAISE EXCEPTION '%', format('invalid_arguments: "%s" is missing or the wrong kind. Send a list of 1 to 50 valid items.', v_field)
            USING ERRCODE = '22023';
        END IF;
        IF jsonb_array_length(v_list) > (v_lim->>'items_per_request')::integer THEN
          RAISE EXCEPTION 'too_many_items: Send at most 50 items in one request. Split the rest into another request.' USING ERRCODE = '22023';
        END IF;
      END IF;
      -- A tool that adds or logs: the request key that makes a repeat safe.
      IF v_tool IN ('add_records', 'upsert_record', 'log_activity', 'record_reply', 'log_emails') THEN
        IF jsonb_typeof(v_args->'request_key') IS DISTINCT FROM 'string' OR (v_args->>'request_key') !~ c_rk THEN
          RAISE EXCEPTION 'request_key_required: Send a request_key (8 to 70 letters, digits, - or _) with this request, and the same one if you repeat it, so a repeat changes nothing.'
            USING ERRCODE = '22023';
        END IF;
        v_rk := v_args->>'request_key';
        -- The key belongs to this tool and these arguments. Another use of it
        -- stops here, before anything is written.
        PERFORM public.crm_request_claim(v_rk || '-claim', 'agent:' || v_tool, v_args);
      END IF;

      CASE v_tool
        WHEN 'get_started' THEN
          v_g := public.team_agent_guide();
          v_result := jsonb_build_object(
            'me', (v_g->'config'->'me') - 'can_delete' - 'can_add_region',
            'role', v_auth->>'role',
            'agent', v_agent,
            'can', jsonb_build_object('delete', false,
                                      'set_targets', public.is_admin_user(),
                                      'see_team_dashboard', public.is_admin_user()),
            'status', v_g->'guide'->'status',
            'pipelines', v_g->'config'->'pipelines',
            'channels', v_g->'config'->'channels',
            'sources', v_g->'config'->'sources',
            'reply_classes', v_g->'config'->'reply_classes',
            'agreements', v_g->'config'->'agreements',
            'regions', v_g->'config'->'regions',
            'team', v_g->'config'->'team',
            'limits', v_g->'limits',
            'rules', v_g->'guide'->'rules',
            'routines', v_g->'guide'->'routines',
            'coming_next', v_g->'guide'->'coming_next');

        WHEN 'my_day', 'team_summary' THEN
          v_result := CASE v_tool WHEN 'my_day' THEN public.crm_home_summary(v_date)
                                                       || jsonb_build_object('calls_due', public.crm_calls_queue(v_date)->'count')  -- #4571 W3
                                  ELSE public.crm_team_summary(v_date) END;

        WHEN 'find_records' THEN
          v_result := public.team_agent_records_find((v_args - 'time_zone') || jsonb_build_object('today', v_date));

        WHEN 'get_record' THEN
          IF jsonb_typeof(v_args->'id') IS DISTINCT FROM 'string' OR (v_args->>'id') !~* c_uuid THEN
            RAISE EXCEPTION '%', format('invalid_id: "%s" is not a record id. Use an id returned by find_records.',
              left(COALESCE(v_args->>'id', ''), 60)) USING ERRCODE = '22023';
          END IF;
          v_int := (v_lim->>'record_log_default')::integer;
          IF v_args ? 'activity_limit' AND jsonb_typeof(v_args->'activity_limit') <> 'null' THEN
            IF jsonb_typeof(v_args->'activity_limit') <> 'number' OR (v_args->>'activity_limit') !~ '^\d{1,3}$'
               OR (v_args->>'activity_limit')::integer NOT BETWEEN 1 AND (v_lim->>'record_log_max')::integer THEN
              RAISE EXCEPTION '%', format('invalid_arguments: "activity_limit" is missing or the wrong kind. Send a whole number from 1 to %s.',
                v_lim->>'record_log_max') USING ERRCODE = '22023';
            END IF;
            v_int := (v_args->>'activity_limit')::integer;
          END IF;
          v_g := public.crm_record_get((v_args->>'id')::uuid);
          v_result := jsonb_build_object(
            'record', v_g->'record',
            'links', v_g->'links',
            'demos', COALESCE(v_g->'demos', '[]'::jsonb),  -- #4571 W4: call_at, status, link source; never an email or the token
            'activity', COALESCE((SELECT jsonb_agg(e ORDER BY ord)
                                    FROM jsonb_array_elements(v_g->'activity') WITH ORDINALITY AS t(e, ord)
                                   WHERE ord <= v_int), '[]'::jsonb),
            'activity_shown', LEAST(v_int, jsonb_array_length(v_g->'activity')),
            'more_activity', jsonb_array_length(v_g->'activity') > v_int);

        WHEN 'check_names' THEN
          IF jsonb_typeof(v_args->'names') IS DISTINCT FROM 'array'
             OR jsonb_array_length(v_args->'names') < 1
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_args->'names') e
                         WHERE jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') > 160) THEN
            RAISE EXCEPTION 'invalid_arguments: "names" is missing or the wrong kind. Send a list of 1 to 50 names, each at most 160 characters.' USING ERRCODE = '22023';
          END IF;
          IF jsonb_array_length(v_args->'names') > (v_lim->>'items_per_request')::integer THEN
            RAISE EXCEPTION 'too_many_items: Send at most 50 items in one request. Split the rest into another request.' USING ERRCODE = '22023';
          END IF;
          v_rows := '[]'::jsonb;
          FOR v_name IN SELECT e FROM jsonb_array_elements(v_args->'names') WITH ORDINALITY AS t(e, ord) ORDER BY ord LOOP
            v_rows := v_rows || jsonb_build_array(
              jsonb_build_object('name', v_name #>> '{}')
              || public.crm_duplicate_check(v_args->>'pipeline', v_name #>> '{}', NULL));
          END LOOP;
          v_result := jsonb_build_object('pipeline', v_args->>'pipeline', 'names', v_rows);

        WHEN 'find_mingla_link' THEN
          IF jsonb_typeof(v_args->'query') IS DISTINCT FROM 'string' OR char_length(v_args->>'query') > 160 THEN
            RAISE EXCEPTION 'invalid_arguments: "query" is missing or the wrong kind. Send at least 2 and at most 160 characters of a name.' USING ERRCODE = '22023';
          END IF;
          v_result := public.crm_link_search(v_args->>'kind', v_args->>'query');

        WHEN 'check_contactable' THEN
          v_result := public.crm_contact_check(v_args->>'pipeline', v_args->'candidates');

        WHEN 'log_emails' THEN
          -- #4571 W6b: mail an agent read with its own Gmail access, matched
          -- to cards by email address. Mingla stores no mail key.
          IF jsonb_typeof(v_args->'mailbox') IS DISTINCT FROM 'string' THEN
            RAISE EXCEPTION 'invalid_arguments: "mailbox" is missing or the wrong kind. Send the address of the mailbox you read, such as info@usemingla.com.' USING ERRCODE = '22023';
          END IF;
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_args) AS k WHERE k NOT IN ('mailbox', 'messages', 'request_key')) THEN
            RAISE EXCEPTION 'unknown_field: log_emails takes mailbox, messages and request_key, nothing else.' USING ERRCODE = '22023';
          END IF;
          v_result := public.crm_email_log_ingest(v_args->>'mailbox', v_list);
          v_items := COALESCE((v_result->'counts'->>'logged')::integer, 0);
          v_sum := v_result->'counts';

        WHEN 'add_records' THEN
          -- The bulk add the browser uses, then one log entry for each new
          -- record that came with a first touch.
          v_g := public.crm_records_bulk_create(
            v_args->>'pipeline',
            (SELECT jsonb_agg(t.e - 'first_touch' ORDER BY t.ord) FROM jsonb_array_elements(v_list) WITH ORDINALITY AS t(e, ord)),
            v_rk || '-a');
          v_replay := COALESCE((v_g->>'replayed')::boolean, false);
          v_rows := '[]'::jsonb;
          FOR v_idx IN 0 .. jsonb_array_length(v_list) - 1 LOOP
            v_item := v_list->v_idx;
            v_touch := NULL;
            SELECT e INTO v_one FROM jsonb_array_elements(v_g->'created') AS e WHERE (e->>'index')::integer = v_idx;
            IF FOUND THEN
              v_c1 := v_c1 + 1;
              v_row := jsonb_build_object('index', v_idx, 'status', 'created', 'record', v_one->'record');
              IF v_item ? 'first_touch' AND jsonb_typeof(v_item->'first_touch') <> 'null' THEN
                BEGIN
                  IF jsonb_typeof(v_item->'first_touch') <> 'object' THEN
                    RAISE EXCEPTION 'invalid_entry: Send first_touch as one object with a channel, a direction and the message.' USING ERRCODE = '22023';
                  END IF;
                  v_two := public.crm_record_log((v_one->'record'->>'id')::uuid,
                             (v_item->'first_touch') || jsonb_build_object('kind', 'touch'),
                             v_rk || '-t' || v_idx);
                  IF COALESCE((v_two->>'replayed')::boolean, false) THEN
                    v_touch := jsonb_build_object('status', 'replayed', 'activity', v_two->'activity');
                  ELSE
                    v_touch := jsonb_build_object('status', 'logged', 'activity', v_two->'activity');
                    v_c4 := v_c4 + 1;
                  END IF;
                  v_row := v_row || jsonb_build_object('record', v_two->'record');
                EXCEPTION
                  WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                    v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                    v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object(
                      'token', COALESCE(v_m[1], 'refused'), 'message', COALESCE(v_m[2], 'That touch could not be logged.')));
                    v_c5 := v_c5 + 1;
                  WHEN others THEN
                    RAISE WARNING 'team_agent_call: add_records item % stopped the request (% %)', v_idx, SQLSTATE, SQLERRM;
                    RAISE EXCEPTION '%', format('try_again: Something went wrong on our side at item %s, so nothing in this request was saved. Send the same request again.', v_idx + 1)
                      USING ERRCODE = 'PT409';
                END;
              END IF;
            ELSE
              SELECT e INTO v_one FROM jsonb_array_elements(v_g->'skipped') AS e WHERE (e->>'index')::integer = v_idx;
              IF FOUND THEN
                v_c2 := v_c2 + 1;
                v_row := jsonb_build_object('index', v_idx, 'status', 'exists', 'existing', v_one->'existing',
                  'reason', CASE WHEN public.crm_name_key(regexp_replace(btrim(COALESCE(v_item->>'name', '')), '\s+', ' ', 'g'))
                                      = public.crm_name_key(COALESCE(v_one->'existing'->>'name', ''))
                                 THEN 'name' ELSE 'identifier' END);
                -- Every record this one matches is weighed: the strictest
                -- contact rule on any of them is the verdict.
                v_chk := NULL;
                BEGIN
                  v_chk := public.crm_contact_check(v_args->>'pipeline', jsonb_build_array(jsonb_strip_nulls(
                             jsonb_build_object('name', v_item->'name', 'identifiers', v_item->'identifiers'))))->'results'->0;
                EXCEPTION WHEN invalid_parameter_value THEN
                  v_chk := NULL;
                END;
                IF v_chk->>'verdict' IN ('exists', 'do_not_contact', 'warm_intro_only') THEN
                  v_row := v_row || jsonb_build_object('verdict', v_chk->'verdict', 'matches', v_chk->'matches');
                  IF v_row->>'reason' = 'identifier' THEN
                    v_row := v_row || jsonb_build_object('matched_on', (
                      SELECT m->'matched_on' FROM jsonb_array_elements(v_chk->'matches') AS m
                       WHERE m->'record'->>'id' = v_one->'existing'->>'id'));
                  END IF;
                END IF;
                IF v_item ? 'first_touch' AND jsonb_typeof(v_item->'first_touch') <> 'null' THEN
                  v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object('token', 'exists',
                    'message', 'This record was already there, so the touch was not logged. Use upsert_record or log_activity if it still applies.'));
                  v_c5 := v_c5 + 1;
                END IF;
              ELSE
                SELECT e INTO v_one FROM jsonb_array_elements(v_g->'invalid') AS e WHERE (e->>'index')::integer = v_idx;
                v_c3 := v_c3 + 1;
                v_m := regexp_match(COALESCE(v_one->>'error', ''), '^([a-z_]+): (.+)$');
                v_row := jsonb_build_object('index', v_idx, 'status', 'invalid', 'error', jsonb_build_object(
                  'token', COALESCE(v_m[1], 'invalid'), 'message', COALESCE(v_m[2], 'That record could not be added.')));
              END IF;
            END IF;
            IF v_touch IS NOT NULL THEN
              v_row := v_row || jsonb_build_object('touch', v_touch);
            END IF;
            v_rows := v_rows || jsonb_build_array(v_row);
          END LOOP;
          v_result := jsonb_build_object('results', v_rows,
            'counts', jsonb_build_object('created', v_c1, 'exists', v_c2, 'invalid', v_c3,
                                         'touches_logged', v_c4, 'touches_refused', v_c5),
            'replayed', v_replay);
          v_items := CASE WHEN v_replay THEN 0 ELSE v_c1 END + v_c4;
          v_sum := jsonb_build_object('created', CASE WHEN v_replay THEN 0 ELSE v_c1 END, 'exists', v_c2,
                                      'refused', v_c3 + v_c5, 'logged', v_c4, 'replayed', v_replay::integer);

        WHEN 'upsert_record' THEN
          -- Add it, or find it, and log this touch on it. A record that is
          -- already there is never changed by this tool.
          IF jsonb_typeof(v_args->'record') IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'invalid_arguments: "record" is missing or the wrong kind. Send one record as an object with at least a name.' USING ERRCODE = '22023';
          END IF;
          v_g := public.crm_record_create(v_args->>'pipeline', v_args->'record', v_rk || '-c');
          v_replay := COALESCE((v_g->>'replayed')::boolean, false);
          IF v_g->>'status' = 'created' THEN
            v_id := (v_g->'record'->>'id')::uuid;
            v_result := jsonb_build_object('status', 'created', 'record', v_g->'record', 'moved_to', v_g->'moved_to');
            v_c1 := CASE WHEN v_replay THEN 0 ELSE 1 END;
          ELSE
            v_id := (v_g->'existing'->>'id')::uuid;
            v_result := jsonb_strip_nulls(jsonb_build_object('reason', v_g->'reason', 'matched_on', v_g->'matched_on'))
                        || jsonb_build_object('status', 'exists', 'record', public.crm_record_get(v_id)->'record');
            v_c2 := 1;
            -- Every record this one matches is weighed: the strictest contact
            -- rule on any of them is the verdict.
            BEGIN
              v_chk := public.crm_contact_check(v_args->>'pipeline', jsonb_build_array(jsonb_strip_nulls(
                         jsonb_build_object('name', v_args->'record'->'name', 'identifiers', v_args->'record'->'identifiers'))))->'results'->0;
            EXCEPTION WHEN invalid_parameter_value THEN
              v_chk := NULL;
            END;
            IF v_chk->>'verdict' IN ('exists', 'do_not_contact', 'warm_intro_only') THEN
              v_result := v_result || jsonb_build_object('verdict', v_chk->'verdict', 'matches', v_chk->'matches');
            END IF;
          END IF;
          IF v_args ? 'touch' AND jsonb_typeof(v_args->'touch') <> 'null' THEN
            BEGIN
              IF jsonb_typeof(v_args->'touch') <> 'object' THEN
                RAISE EXCEPTION 'invalid_entry: Send touch as one object with a channel, a direction and the message.' USING ERRCODE = '22023';
              END IF;
              -- A first message is not logged when any record this one
              -- matches carries a contact rule.
              IF v_chk->>'verdict' IN ('do_not_contact', 'warm_intro_only')
                 AND (v_args->'touch'->>'direction') IS DISTINCT FROM 'inbound' THEN
                RAISE EXCEPTION '%', format('%s: "%s" is marked %s: %s. Nothing was logged. %s',
                    v_chk->>'verdict', v_chk->'record'->>'name',
                    CASE v_chk->>'verdict' WHEN 'do_not_contact' THEN 'Do not contact' ELSE 'Warm intro only' END,
                    v_chk->'record'->>'contact_rule_reason',
                    CASE v_chk->>'verdict' WHEN 'do_not_contact' THEN 'Do not message them; tell your person.'
                                           ELSE 'Ask your person to make the introduction.' END)
                  USING ERRCODE = '42501';
              END IF;
              v_two := public.crm_record_log(v_id, (v_args->'touch') || jsonb_build_object('kind', 'touch'), v_rk || '-u');
              IF COALESCE((v_two->>'replayed')::boolean, false) THEN
                v_touch := jsonb_build_object('status', 'replayed', 'activity', v_two->'activity');
              ELSE
                v_touch := jsonb_build_object('status', 'logged', 'activity', v_two->'activity');
                v_c4 := 1;
              END IF;
              v_result := v_result || jsonb_build_object('record', v_two->'record');
            EXCEPTION
              WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                v_touch := jsonb_build_object('status', 'refused', 'error', jsonb_build_object(
                  'token', COALESCE(v_m[1], 'refused'), 'message', COALESCE(v_m[2], 'That touch could not be logged.')));
                v_c5 := 1;
            END;
            v_result := v_result || jsonb_build_object('touch', v_touch);
          END IF;
          v_result := v_result || jsonb_build_object('replayed', v_replay);
          v_items := v_c1 + v_c4;
          v_sum := jsonb_build_object('created', v_c1, 'exists', v_c2, 'logged', v_c4, 'refused', v_c5,
                                      'replayed', v_replay::integer);

        WHEN 'update_records', 'move_stage', 'set_owners', 'log_activity', 'record_reply' THEN
          v_rows := '[]'::jsonb;
          FOR v_idx IN 0 .. jsonb_array_length(v_list) - 1 LOOP
            v_item := v_list->v_idx;
            BEGIN
              IF jsonb_typeof(v_item->'id') IS DISTINCT FROM 'string' OR (v_item->>'id') !~* c_uuid THEN
                RAISE EXCEPTION '%', format('invalid_id: "%s" is not a record id. Use an id returned by find_records.',
                  left(COALESCE(v_item->>'id', ''), 60)) USING ERRCODE = '22023';
              END IF;
              v_id := (v_item->>'id')::uuid;
              v_row := jsonb_build_object('index', v_idx, 'id', v_id);

              IF v_tool = 'update_records' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'changes')) THEN
                    RAISE EXCEPTION 'unknown_field: An update takes id and changes, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_update(v_id, v_item->'changes');
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'updated', 'record', v_one->'record', 'moved_to', v_one->'moved_to');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'unchanged', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'move_stage' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'to', 'expected_from', 'reason')) THEN
                    RAISE EXCEPTION 'unknown_field: A move takes id, to, expected_from and reason, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  IF jsonb_typeof(v_item->'expected_from') IS DISTINCT FROM 'string' OR btrim(v_item->>'expected_from') = '' THEN
                    RAISE EXCEPTION '%', format('invalid_arguments: "moves[%s].expected_from" is missing or the wrong kind. Send the stage you saw the card in.', v_idx)
                      USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_move_stage(v_id, v_item->>'to', v_item->>'reason', v_item->>'expected_from');
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'moved', 'record', v_one->'record', 'activity_id', v_one->'activity_id');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'already_there', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'set_owners' THEN
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k WHERE k NOT IN ('id', 'owner_emails', 'watcher_emails'))  -- #4571 W3
                     OR jsonb_typeof(v_item->'owner_emails') IS DISTINCT FROM 'array'
                     OR jsonb_array_length(v_item->'owner_emails') > 10
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'owner_emails') AS e WHERE jsonb_typeof(e) <> 'string') THEN
                    RAISE EXCEPTION 'invalid_owners: Send owner_emails as a list of at most 10 team email addresses. An empty list means unassigned.' USING ERRCODE = '22023';
                  END IF;
                  -- #4571 W3: watcher_emails (optional, 0 to 10) is the whole watcher list; both lists are written in one step.
                  IF v_item ? 'watcher_emails' AND (jsonb_typeof(v_item->'watcher_emails') IS DISTINCT FROM 'array'
                     OR jsonb_array_length(v_item->'watcher_emails') > 10
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'watcher_emails') AS e WHERE jsonb_typeof(e) <> 'string')) THEN
                    RAISE EXCEPTION 'invalid_watchers: Send watcher_emails as a list of at most 10 team email addresses. An empty list means nobody watches.' USING ERRCODE = '22023';
                  END IF;
                  v_one := CASE WHEN v_item ? 'watcher_emails'
                    THEN public.crm_record_set_people(v_id, ARRAY(SELECT jsonb_array_elements_text(v_item->'owner_emails')),
                                                     ARRAY(SELECT jsonb_array_elements_text(v_item->'watcher_emails')), NULL)
                    ELSE public.crm_record_set_owners(v_id, ARRAY(SELECT jsonb_array_elements_text(v_item->'owner_emails'))) END;
                  IF COALESCE((v_one->>'changed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'updated', 'record', v_one->'record');
                    v_c1 := v_c1 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'unchanged', 'record', v_one->'record');
                    v_c2 := v_c2 + 1;
                  END IF;

                ELSIF v_tool = 'log_activity' THEN
                  v_one := public.crm_record_log(v_id, v_item - 'id', v_rk || '-l' || v_idx);
                  IF COALESCE((v_one->>'replayed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'replayed', 'activity', v_one->'activity', 'record', v_one->'record');
                    v_c3 := v_c3 + 1;
                  ELSE
                    v_row := v_row || jsonb_build_object('status', 'logged', 'activity', v_one->'activity', 'record', v_one->'record');
                    v_c1 := v_c1 + 1;
                  END IF;
                  -- #4571 W6b (carry-over from W2): the next stage crm_record_log
                  -- suggests goes back to the agent. It is never applied.
                  v_row := v_row || jsonb_strip_nulls(jsonb_build_object('suggest_stage', v_one->'suggest_stage'));

                ELSE
                  -- record_reply: the inbound touch, then the card moves to
                  -- Replied (or to the stage asked for) when that applies.
                  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) AS k
                              WHERE k NOT IN ('id', 'channel', 'body', 'occurred_at', 'reply_class', 'message_ref', 'move_to', 'reason')) THEN
                    RAISE EXCEPTION 'unknown_field: A reply takes id, channel, body, occurred_at, reply_class, message_ref, move_to and reason, nothing else.' USING ERRCODE = '22023';
                  END IF;
                  IF jsonb_typeof(v_item->'body') IS DISTINCT FROM 'string' OR btrim(v_item->>'body') = '' THEN
                    RAISE EXCEPTION 'invalid_body: Record what they said, word for word.' USING ERRCODE = '22023';
                  END IF;
                  v_one := public.crm_record_log(v_id,
                    jsonb_strip_nulls(jsonb_build_object(
                      'kind', 'touch', 'direction', 'inbound', 'channel', v_item->'channel', 'body', v_item->'body',
                      'occurred_at', v_item->'occurred_at', 'reply_class', v_item->'reply_class',
                      'message_ref', v_item->'message_ref')),
                    v_rk || '-r' || v_idx);
                  v_moved := NULL;
                  v_note := NULL;
                  IF COALESCE((v_one->>'replayed')::boolean, false) THEN
                    v_row := v_row || jsonb_build_object('status', 'replayed', 'activity', v_one->'activity',
                                                         'record', v_one->'record', 'moved_to', NULL);
                    v_c3 := v_c3 + 1;
                  ELSE
                    v_pipe  := v_one->'record'->>'pipeline';
                    v_stage := v_one->'record'->>'stage';
                    v_to    := NULLIF(btrim(COALESCE(v_item->>'move_to', '')), '');
                    IF v_to IS NULL THEN
                      IF COALESCE((public.crm_stage_def(v_pipe, v_stage)->>'terminal')::boolean, false) THEN
                        v_note := format('This card is in %s, so it stayed there. Move it yourself if they are back.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      ELSE
                        -- #4847 S24.1: a reply never moves a card; sequences on it stop (both pipelines).
                        v_note := format('A reply never moves a card. It stays in %s, and any emails running on it have stopped.',
                                         public.crm_stage_def(v_pipe, v_stage)->>'label');
                      END IF;
                    END IF;
                    v_two := NULL;
                    IF v_to IS NOT NULL THEN
                      BEGIN
                        v_two := public.crm_record_move_stage(v_id, v_to, v_item->>'reason', v_stage);
                        IF COALESCE((v_two->>'changed')::boolean, false) THEN
                          v_moved := v_to;
                          v_c2 := v_c2 + 1;
                        END IF;
                      EXCEPTION WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                        v_two := NULL;
                        v_note := SQLERRM;
                      END;
                    END IF;
                    v_row := v_row || jsonb_build_object('status', 'logged', 'activity', v_one->'activity',
                      'record', COALESCE(v_two->'record', v_one->'record'), 'moved_to', v_moved)
                      || jsonb_strip_nulls(jsonb_build_object('move_note', v_note));
                    v_c1 := v_c1 + 1;
                  END IF;
              END IF;
            EXCEPTION
              WHEN invalid_parameter_value OR no_data_found OR insufficient_privilege THEN
                v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
                v_row := jsonb_build_object('index', v_idx, 'id', v_item->'id', 'status', 'error',
                  'error', jsonb_build_object('token', COALESCE(v_m[1], 'refused'),
                                              'message', COALESCE(v_m[2], 'That item was refused.')));
                v_c4 := v_c4 + 1;
              WHEN others THEN
                RAISE WARNING 'team_agent_call: % item % stopped the request (% %)', v_tool, v_idx, SQLSTATE, SQLERRM;
                RAISE EXCEPTION '%', format('try_again: Something went wrong on our side at item %s, so nothing in this request was saved. Send the same request again.', v_idx + 1)
                  USING ERRCODE = 'PT409';
            END;
            v_rows := v_rows || jsonb_build_array(v_row);
          END LOOP;
          v_result := jsonb_build_object('results', v_rows, 'counts', CASE v_tool
            WHEN 'update_records' THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'error', v_c4)
            WHEN 'move_stage'     THEN jsonb_build_object('moved', v_c1, 'already_there', v_c2, 'error', v_c4)
            WHEN 'set_owners'     THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'error', v_c4)
            WHEN 'log_activity'   THEN jsonb_build_object('logged', v_c1, 'replayed', v_c3, 'error', v_c4)
            ELSE jsonb_build_object('logged', v_c1, 'moved', v_c2, 'replayed', v_c3, 'error', v_c4) END);
          v_items := v_c1;
          v_sum := CASE v_tool
            WHEN 'update_records' THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'move_stage'     THEN jsonb_build_object('moved', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'set_owners'     THEN jsonb_build_object('updated', v_c1, 'unchanged', v_c2, 'refused', v_c4)
            WHEN 'log_activity'   THEN jsonb_build_object('logged', v_c1, 'replayed', v_c3, 'refused', v_c4)
            ELSE jsonb_build_object('logged', v_c1, 'moved', v_c2, 'replayed', v_c3, 'refused', v_c4) END;

        ELSE
          RAISE EXCEPTION 'unknown_tool: That tool does not exist. Call tools/list to see what is available.' USING ERRCODE = '22023';
      END CASE;
    END IF;
    v_ok := true;
  EXCEPTION WHEN others THEN
    v_items := 0;
    v_sum := '{}'::jsonb;
    v_m := regexp_match(SQLERRM, '^([a-z_]+): (.+)$');
    IF v_m IS NOT NULL THEN
      v_token := v_m[1];
      v_words := v_m[2];
    ELSE
      v_token := 'server_error';
      v_words := 'Something went wrong on our side. Nothing was saved. Send the same request again.';
      RAISE WARNING 'team_agent_call: tool % ended with an unexpected error (% %)', v_tool, SQLSTATE, SQLERRM;
    END IF;
  END;

  -- Counts only: never a name, an argument or a result.
  UPDATE public.team_agent_calls
     SET outcome = CASE WHEN v_ok THEN 'ok' ELSE left(v_token, 60) END,
         items = v_items,
         summary = v_sum,
         duration_ms = LEAST(2147483647, GREATEST(0, round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)))::integer
   WHERE id = v_call;

  IF v_ok THEN
    -- "dates" is there for a tool that depends on a date: the date and the
    -- time zone that answer was worked out for.
    RETURN jsonb_strip_nulls(jsonb_build_object('dates', v_dates))
           || jsonb_build_object('ok', true, 'result', v_result, 'me', v_me);
  END IF;
  RETURN jsonb_build_object('ok', false, 'error', jsonb_build_object('token', v_token, 'message', v_words), 'me', v_me);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 13. Admin reads and writes (spec 4.11)
-- ---------------------------------------------------------------------------
-- Every lead response: flow responses plus the doors that never had a list of their own.
CREATE VIEW public.lead_responses WITH (security_invoker = true) AS
  SELECT CASE r.response_kind WHEN 'submission' THEN 'form_submissions' ELSE 'form_sessions' END AS source_table,
         r.response_id, r.response_kind, r.submission_id, r.session_id, r.form_id, r.flow_version_id, r.form_id::text AS source_key,
         r.state, r.came_back, r.lead_label, r.name, r.email, r.phone_e164, r.answers, r.crm_record_id, r.entry_point, r.path,
         r.step_reached, r.ending, r.booking_key, r.is_test, r.created_at, r.finished_at, r.last_activity_at
    FROM public.flow_responses r
  UNION ALL
  SELECT 'tool_leads', t.id, 'tool', NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, 'free_tools', 'finished', false, 'host',
         NULLIF(btrim(COALESCE(t.input->>'name', '')), ''), lower(btrim(t.email)),
         CASE WHEN COALESCE(t.input->>'phone_e164', '') ~ '^\+[1-9][0-9]{6,14}$' THEN t.input->>'phone_e164' END,
         jsonb_build_object('tool', t.tool, 'input', t.input, 'about', t.about), NULL::uuid, 'tool_report', NULL::jsonb, NULL, NULL, NULL,
         false, t.created_at, t.created_at, t.created_at
    FROM public.tool_leads t
   WHERE t.lane = 'web' AND (NULLIF(btrim(COALESCE(t.email, '')), '') IS NOT NULL OR COALESCE(t.input->>'phone_e164', '') <> '')
  UNION ALL
  SELECT 'explorer_app_leads', e.id, 'explorer', NULL, NULL, NULL, NULL, 'explorer_app', 'finished', false, 'explorer', e.name,
         lower(btrim(e.email)), NULL, jsonb_build_object('city', e.city, 'interest', to_jsonb(e.interest), 'platform', e.platform),
         NULL, NULL, NULL, NULL, NULL, NULL, false, e.created_at, e.created_at, e.created_at
    FROM public.explorer_app_leads e
  UNION ALL
  SELECT 'book_call_leads', k.id, 'booking', NULL, NULL, NULL, NULL, 'book_call', 'finished', false, k.audience, k.name,
         lower(btrim(k.email)), k.phone_e164, jsonb_strip_nulls(jsonb_build_object('runs', k.icp, 'city', k.city, 'venue', k.venue, 'website', k.website,
           'social', k.social_url, 'call_at', k.call_at, 'status', k.status)),
         NULL, NULL, NULL, NULL, NULL, k.booking_key, false, k.created_at, k.created_at, k.created_at
    FROM public.book_call_leads k WHERE k.form_submission_id IS NULL
  UNION ALL
  SELECT 'creator_profiles', p.creator_account_id, 'creator', NULL, NULL, NULL, NULL, 'creator_program', 'finished', false, 'creator',
         p.display_name, lower(btrim(u.email)), NULL, jsonb_build_object('verification', p.verification), NULL, NULL, NULL, NULL, NULL, NULL,
         false, p.created_at, p.created_at, p.updated_at
    FROM public.creator_profiles p LEFT JOIN auth.users u ON u.id = p.creator_account_id;
REVOKE ALL ON public.lead_responses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lead_responses TO service_role;
COMMENT ON VIEW public.lead_responses IS '#4847 M60: Flows > Responses, the one lead list: flow responses and the door rows (free tools, Book a call, Explorer app sign-ups, Creator Programme).';

CREATE FUNCTION public.lead_source_label(p_key text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_key WHEN 'free_tools' THEN 'Free tools' WHEN 'book_call' THEN 'Book a call' WHEN 'explorer_app' THEN 'Explorer app sign-ups'
                    WHEN 'creator_program' THEN 'Creator Programme'
                    ELSE COALESCE((SELECT f.name FROM public.forms f WHERE f.id::text = p_key), 'Form') END
$$;

-- A card as the panel shows it.
CREATE FUNCTION public.card_chip_json(p_record uuid, p_pipeline text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', c.id, 'name', c.name, 'business_name', c.business_name, 'pipeline', COALESCE(p_pipeline, c.pipeline),
    'stage', x.stage, 'stage_label', public.crm_stage_def(COALESCE(p_pipeline, c.pipeline), x.stage)->>'label',
    'grade', x.grade, 'contact_rule', c.contact_rule,
    'owner', (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline)
               ORDER BY o.is_main DESC NULLS LAST, o.added_at LIMIT 1))
    FROM public.crm_records c
    LEFT JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(p_pipeline, c.pipeline)
   WHERE c.id = p_record
$$;

-- Who may change a response's card: Website area (Flows) and CRM area; a Programme member also needs an admin.
CREATE FUNCTION public.lead_response_write_gate(p_source text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_email text;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.forms_can_view(), false) OR NOT COALESCE(public.admin_team_can('crm'), false) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  IF p_source = 'creator_profiles' AND NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF COALESCE(v_email, '') = '' THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  RETURN v_email;
END;
$fn$;

-- Which table a response id is in (a flow response first).
CREATE FUNCTION public.lead_response_source(p_id uuid, p_source text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_source IS NOT NULL THEN
    IF p_source NOT IN ('form_submissions','form_sessions','tool_leads','explorer_app_leads','book_call_leads','creator_profiles') THEN
      RAISE EXCEPTION 'bad_source' USING ERRCODE = '22023';
    END IF;
    RETURN p_source;
  END IF;
  RETURN (SELECT r.source_table FROM public.lead_responses r WHERE r.response_id = p_id ORDER BY r.source_table <> 'form_submissions' LIMIT 1);
END;
$fn$;

-- The Grade block: {icp, icp_choices, questions[{key, wording, answers[{key, shown}], answer, from}], city {region_id, country,
-- choices}, missing, grade_preview}. Answer labels use the NG/US bands as the card's grading panel does (m4).
CREATE FUNCTION public.lead_grading_json(p_source text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE g jsonb; v_rule jsonb; v_pipes text[]; v_q jsonb;
BEGIN
  g := public.lead_grade_check(p_source, p_id);
  IF g IS NULL THEN RETURN NULL; END IF;
  v_rule := public.card_source_rule(p_source, p_id);
  SELECT COALESCE(array_agg(x), '{}') INTO v_pipes FROM jsonb_array_elements_text(v_rule->'link_pipes') x;
  IF g->>'pipeline' IS NOT NULL THEN v_pipes := ARRAY[g->>'pipeline']; END IF;
  IF g->>'rubric_version_id' IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('key', q->>'key', 'wording', COALESCE(q->>'form_wording', q->>'call_wording'),
             'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key',
                          'shown', COALESCE(CASE g->>'country' WHEN 'NG' THEN a->>'ng_band' WHEN 'US' THEN a->>'us_band' END, a->>'label'))
                          ORDER BY a->>'key') FROM jsonb_array_elements(q->'answers') a),
             'answer', g->'answers'->>(q->>'key'), 'from', g->'from'->>(q->>'key')) ORDER BY (q->>'order')::integer), '[]'::jsonb)
      INTO v_q FROM jsonb_array_elements(public.grading_4847_version_json((g->>'rubric_version_id')::uuid)->'questions') q;
  END IF;
  RETURN jsonb_build_object(
    'pipeline', g->>'pipeline', 'icp', g->>'icp', 'icp_from', g->>'icp_from',
    'icp_choices', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label, 'pipeline', i.pipeline) ORDER BY i.pipeline, i.label)
                               FROM public.crm_icps i JOIN public.grading_rubrics r ON r.pipeline = i.pipeline AND r.icp = i.id AND r.live_version_id IS NOT NULL
                              WHERE i.retired_at IS NULL AND i.pipeline = ANY (v_pipes)), '[]'::jsonb),
    'questions', COALESCE(v_q, '[]'::jsonb),
    'city', jsonb_build_object('region_id', g->>'region_id', 'country', g->>'country',
      'choices', public.crm_region_city_choices()),
    'missing', g->'missing', 'complete', g->'complete', 'grade_preview', g->>'grade_preview');
END;
$fn$;

-- The response's card block: {card_state, candidates[], card, door_word, makes, link_pipes, by_hand, grading}.
CREATE FUNCTION public.lead_card_json(p_source text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE l public.card_links; v_res jsonb; v_state text; v_rec uuid; v_cands uuid[]; v_pipe text;
BEGIN
  SELECT * INTO l FROM public.card_links x WHERE x.source_table = p_source AND x.source_id = p_id;
  IF FOUND THEN
    v_state := l.state; v_rec := l.record_id; v_cands := l.candidates;
    v_res := jsonb_build_object('door', l.door, 'makes', l.makes, 'link_pipes', to_jsonb(l.link_pipes), 'matched_on', l.matched_on, 'by_hand', l.by_hand);
  ELSE
    -- Not checked yet (before the catch-up): read it live, write nothing.
    v_res := public.card_link_resolve(p_source, p_id);
    IF v_res IS NULL THEN RETURN NULL; END IF;
    v_state := v_res->>'state'; v_rec := NULLIF(v_res->>'record_id', '')::uuid;
    SELECT COALESCE(array_agg(x::uuid), '{}') INTO v_cands FROM jsonb_array_elements_text(v_res->'candidates') x;
  END IF;
  v_pipe := COALESCE(v_res->>'makes', v_res->'link_pipes'->>0);
  RETURN jsonb_build_object(
    'card_state', v_state, 'door', v_res->>'door', 'door_word', public.card_door_word(v_res->>'door'), 'makes', v_res->'makes',
    'link_pipes', v_res->'link_pipes', 'matched_on', v_res->'matched_on', 'by_hand', COALESCE((v_res->>'by_hand')::boolean, false),
    'card', CASE WHEN v_rec IS NOT NULL THEN public.card_chip_json(v_rec, (SELECT CASE WHEN c.pipeline = ANY (COALESCE(l.link_pipes, ARRAY[v_pipe])) THEN c.pipeline ELSE v_pipe END
                                                                         FROM public.crm_records c WHERE c.id = v_rec)) END,
    'candidates', CASE WHEN v_state = 'two_match' THEN COALESCE((SELECT jsonb_agg(public.card_chip_json(x) ORDER BY o) FROM unnest(v_cands) WITH ORDINALITY u(x, o)), '[]'::jsonb)
                       ELSE '[]'::jsonb END,
    'missing', CASE WHEN l.source_id IS NOT NULL THEN to_jsonb(l.missing) ELSE '[]'::jsonb END,
    'grading', CASE WHEN v_state IN ('needs_grading', 'response_only', 'no_card') THEN public.lead_grading_json(p_source, p_id) END);
END;
$fn$;

DROP FUNCTION public.flows_responses_list(jsonb, integer, integer);
CREATE FUNCTION public.flows_responses_list(p_filters jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_status text := COALESCE(NULLIF(p_filters->>'status', ''), 'all');
  v_source text := NULLIF(COALESCE(p_filters->>'source', p_filters->>'form_id'), '');
  v_grade text := NULLIF(p_filters->>'grade', ''); v_entry text := NULLIF(p_filters->>'entry_point', '');
  v_from timestamptz; v_to timestamptz;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200); v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_rows jsonb; v_total integer; v_counts jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  IF v_status = 'no_card' THEN v_status := 'needs_grading'; END IF;   -- the old chip
  IF v_status NOT IN ('all','finished','unfinished','needs_grading','two_match','phone_only') THEN RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023'; END IF;
  IF v_grade IS NOT NULL AND v_grade NOT IN ('A','B','C') THEN RAISE EXCEPTION 'bad_grade' USING ERRCODE = '22023'; END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('free_tools','book_call','explorer_app','creator_program') AND v_source !~ '^[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'bad_source' USING ERRCODE = '22023';
  END IF;
  v_from := NULLIF(p_filters->>'from', '')::timestamptz;
  v_to := NULLIF(p_filters->>'to', '')::timestamptz;
  WITH base AS (
    SELECT r.*, f.name AS flow_name, s.flow_grade, bk.eff_booking, l.state AS link_state, l.record_id AS link_record, l.grade AS link_grade,
           l.icp AS link_icp, l.missing AS link_missing,
           CASE WHEN r.source_table IN ('form_submissions','form_sessions')
                THEN public.flows_response_state(r.flow_version_id, r.state, r.ending, bk.eff_booking, r.last_activity_at) ELSE 'finished' END AS eff_state
      FROM public.lead_responses r
      LEFT JOIN public.forms f ON f.id = r.form_id
      LEFT JOIN public.form_submissions s ON s.id = r.submission_id
      LEFT JOIN public.card_links l ON l.source_table = r.source_table AND l.source_id = r.response_id
      CROSS JOIN LATERAL (SELECT COALESCE(r.booking_key, public.flows_card_booking_since(r.crm_record_id, r.created_at)) AS eff_booking) bk
     WHERE NOT r.is_test AND l.state IS DISTINCT FROM 'test'
       AND (v_source IS NULL OR r.source_key = v_source)
       AND (v_grade IS NULL OR COALESCE(s.flow_grade, l.grade) = v_grade)
       AND (v_entry IS NULL OR r.entry_point = v_entry)
       AND (v_from IS NULL OR r.created_at >= v_from)
       AND (v_to IS NULL OR r.created_at < v_to)
  ), sel AS (
    SELECT * FROM base b WHERE
          v_status = 'all'
       OR (v_status = 'finished' AND b.eff_state = 'finished')
       OR (v_status = 'unfinished' AND b.eff_state IN ('stopped','expired'))
       OR (v_status = 'needs_grading' AND b.link_state = 'needs_grading')
       OR (v_status = 'two_match' AND b.link_state = 'two_match')
       OR (v_status = 'phone_only' AND (b.email IS NULL OR b.email = '') AND b.phone_e164 IS NOT NULL)
  )
  SELECT
    (SELECT jsonb_build_object(
       'all', count(*),
       'finished', count(*) FILTER (WHERE eff_state = 'finished'),
       'unfinished', count(*) FILTER (WHERE eff_state IN ('stopped','expired')),
       'needs_grading', count(*) FILTER (WHERE link_state = 'needs_grading'),
       'two_match', count(*) FILTER (WHERE link_state = 'two_match'),
       'phone_only', count(*) FILTER (WHERE (email IS NULL OR email = '') AND phone_e164 IS NOT NULL)) FROM base),
    (SELECT count(*) FROM sel),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
       'response_id', x.response_id, 'response_kind', x.response_kind, 'source', x.source_table, 'source_key', x.source_key,
       'source_label', public.lead_source_label(x.source_key), 'form_id', x.form_id, 'flow_name', COALESCE(x.flow_name, public.lead_source_label(x.source_key)),
       'state', x.eff_state, 'came_back', x.came_back, 'name', x.name, 'email', x.email, 'phone_e164', x.phone_e164,
       'lead_label', x.lead_label, 'grade', COALESCE(x.flow_grade, x.link_grade), 'icp', x.link_icp, 'entry_point', x.entry_point,
       'step_reached', x.step_reached, 'crm_record_id', COALESCE(x.link_record, x.crm_record_id),
       'card_state', COALESCE(x.link_state, CASE WHEN x.crm_record_id IS NOT NULL THEN 'on_card' END),
       'card', CASE WHEN COALESCE(x.link_record, x.crm_record_id) IS NOT NULL THEN
                 (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'pipeline', c.pipeline) FROM public.crm_records c WHERE c.id = COALESCE(x.link_record, x.crm_record_id)) END,
       'missing_count', COALESCE(cardinality(x.link_missing), 0),
       'created_at', x.created_at, 'last_activity_at', x.last_activity_at,
       'did_not_book', x.source_table IN ('form_submissions','form_sessions') AND x.eff_state <> 'in_progress'
                       AND public.flows_did_not_book(x.flow_version_id, x.state, COALESCE(x.ending, x.step_reached), x.eff_booking)
     ) ORDER BY x.created_at DESC), '[]'::jsonb)
       FROM (SELECT * FROM sel ORDER BY created_at DESC LIMIT v_limit OFFSET v_offset) x)
  INTO v_counts, v_total, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'counts', v_counts, 'limit', v_limit, 'offset', v_offset);
END;
$fn$;

DROP FUNCTION public.flows_response_detail(uuid);
CREATE FUNCTION public.flows_response_detail(p_response uuid, p_source text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  r public.flow_responses; d public.lead_responses; v_src text; v_name text; v_grade text; v_ad jsonb; v_pipe text; v_tl jsonb;
  v_state text; v_dnb boolean; v_bk text; v_out jsonb; v_sub uuid;
BEGIN
  PERFORM public.flows_read_gate();
  -- A booking made inside a flow response opens as that response.
  IF p_source = 'book_call_leads' THEN
    SELECT k.form_submission_id INTO v_sub FROM public.book_call_leads k WHERE k.id = p_response;
    IF v_sub IS NOT NULL THEN RETURN public.flows_response_detail(v_sub, 'form_submissions'); END IF;
  END IF;
  v_src := public.lead_response_source(p_response, p_source);
  IF v_src IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_src IN ('form_submissions', 'form_sessions') THEN
    SELECT * INTO r FROM public.flow_responses x WHERE x.response_id = p_response
       AND x.response_kind = CASE v_src WHEN 'form_submissions' THEN 'submission' ELSE 'session' END;
    IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
    v_bk := COALESCE(r.booking_key, public.flows_card_booking_since(r.crm_record_id, r.created_at));
    v_state := public.flows_response_state(r.flow_version_id, r.state, r.ending, v_bk, r.last_activity_at);
    v_dnb := v_state <> 'in_progress' AND public.flows_did_not_book(r.flow_version_id, r.state, COALESCE(r.ending, r.step_reached), v_bk);
    SELECT f.name INTO v_name FROM public.forms f WHERE f.id = r.form_id;
    IF r.submission_id IS NOT NULL THEN SELECT s.flow_grade INTO v_grade FROM public.form_submissions s WHERE s.id = r.submission_id; END IF;
    SELECT x.ad INTO v_ad FROM public.form_sessions x WHERE x.id = r.session_id;
    IF r.crm_record_id IS NOT NULL THEN SELECT c.pipeline INTO v_pipe FROM public.crm_records c WHERE c.id = r.crm_record_id; END IF;
    v_tl := jsonb_build_array(jsonb_build_object('at', r.created_at, 'what', 'Started'));
    IF r.step_reached IS NOT NULL THEN
      v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Reached ' || public.flows_step_word(r.flow_version_id, r.step_reached)));
    END IF;
    IF v_dnb THEN
      v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Reached the booking and did not book'));
    ELSIF v_state = 'finished' THEN
      v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.finished_at, 'what', 'Finished'));
    ELSIF v_state IN ('stopped','expired') THEN
      v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Left before finishing'));
    END IF;
    IF r.came_back THEN v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Came back')); END IF;
    v_out := jsonb_build_object(
      'response_id', r.response_id, 'source', v_src, 'response_kind', r.response_kind, 'session_id', r.session_id, 'form_id', r.form_id,
      'flow_name', v_name, 'source_label', v_name,
      'state', v_state, 'came_back', r.came_back, 'name', r.name, 'email', r.email, 'phone_e164', r.phone_e164,
      'lead_label', r.lead_label, 'grade', v_grade, 'answers', COALESCE(r.answers, '{}'::jsonb), 'path', COALESCE(r.path, '[]'::jsonb),
      'path_words', COALESCE((SELECT jsonb_agg(public.flows_step_word(r.flow_version_id, p.step) ORDER BY p.o)
                                FROM (SELECT CASE WHEN jsonb_typeof(e) = 'string' THEN e #>> '{}' ELSE COALESCE(e->>'step', e->>'id') END AS step, o
                                        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.path) = 'array' THEN r.path ELSE '[]'::jsonb END) WITH ORDINALITY t(e, o)) p
                               WHERE NOT EXISTS (SELECT 1 FROM public.form_versions v,
                                                   jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'steps') = 'array' THEN v.definition->'steps' ELSE '[]'::jsonb END) st
                                                  WHERE v.id = r.flow_version_id AND st->>'id' = p.step AND st->>'type' = 'route')), '[]'::jsonb),
      'step_reached_word', CASE WHEN r.step_reached IS NOT NULL THEN public.flows_step_word(r.flow_version_id, r.step_reached) END,
      'step_reached', r.step_reached, 'ending', r.ending, 'booking_key', r.booking_key, 'entry_point', r.entry_point,
      'utm_source', r.utm_source, 'utm_medium', r.utm_medium, 'utm_campaign', r.utm_campaign, 'click_source', r.click_source,
      'ad', v_ad, 'crm_record_id', r.crm_record_id, 'card_pipeline', v_pipe, 'created_at', r.created_at,
      'last_activity_at', r.last_activity_at, 'timeline', v_tl, 'did_not_book', v_dnb,
      'answer_lines', public.flows_answer_lines(r.flow_version_id, COALESCE(r.answers, '{}'::jsonb)));
  ELSE
    SELECT * INTO d FROM public.lead_responses x WHERE x.response_id = p_response AND x.source_table = v_src;
    IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
    v_out := jsonb_build_object(
      'response_id', d.response_id, 'source', v_src, 'response_kind', d.response_kind, 'flow_name', public.lead_source_label(d.source_key),
      'source_label', public.lead_source_label(d.source_key), 'state', 'finished', 'came_back', false, 'name', d.name, 'email', d.email,
      'phone_e164', d.phone_e164, 'lead_label', d.lead_label, 'grade', NULL, 'answers', COALESCE(d.answers, '{}'::jsonb),
      'answer_lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('question', initcap(replace(e.key, '_', ' ')),
                                    -- A date-time answer (a booking's call) reads as a date and time, never a raw timestamp.
                                    'answer', CASE WHEN e.value #>> '{}' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
                                                   THEN to_char((e.value #>> '{}')::timestamptz AT TIME ZONE 'UTC', 'FMDD Mon YYYY, HH24:MI "UTC"')
                                                   ELSE e.value #>> '{}' END))
                                  FROM jsonb_each(CASE WHEN jsonb_typeof(d.answers) = 'object' THEN d.answers ELSE '{}'::jsonb END) e
                                 WHERE jsonb_typeof(e.value) IN ('string','number')), '[]'::jsonb),
      'path_words', '[]'::jsonb, 'crm_record_id', d.crm_record_id, 'created_at', d.created_at, 'last_activity_at', d.last_activity_at,
      'timeline', jsonb_build_array(jsonb_build_object('at', d.created_at, 'what', 'Came in')), 'did_not_book', false);
  END IF;
  RETURN v_out || COALESCE(public.lead_card_json(v_src, p_response), '{}'::jsonb)
               || jsonb_build_object('crm_record_id', (SELECT l.record_id FROM public.card_links l WHERE l.source_table = v_src AND l.source_id = p_response),
                    -- The booking's line, as the retired Leads drawer showed it (#4339): the call, its status, city, social, website.
                    'booking', (SELECT jsonb_build_object('audience', k.audience, 'icp', k.icp, 'city', k.city, 'call_at', k.call_at,
                                         'original_call_at', k.original_call_at, 'status_changed_at', k.status_changed_at,
                                         'status', k.status, 'social_url', k.social_url, 'website', k.website, 'meet_url', k.meet_url)
                                  FROM public.book_call_leads k
                                 WHERE (v_src = 'book_call_leads' AND k.id = p_response) OR (v_src = 'form_submissions' AND k.form_submission_id = p_response)
                                 ORDER BY k.created_at DESC LIMIT 1));
END;
$fn$;

-- A person grades a response (never makes a card here): ICP, answers (key -> a/b/c) and city (a seeding city, or a
-- country only for "Somewhere else").
CREATE FUNCTION public.flows_response_grade(p_source text, p_id uuid, p_icp text, p_answers jsonb, p_region uuid, p_country text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_actor text; v_src text; v_res jsonb; v_rule jsonb; v_pipe text; v_rv uuid; k text; v text; g jsonb; v_country text;
BEGIN
  v_src := public.lead_response_source(p_id, p_source);
  v_actor := public.lead_response_write_gate(v_src);
  IF v_src IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  v_rule := public.card_source_rule(v_src, p_id);
  IF v_rule IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  IF jsonb_typeof(COALESCE(p_answers, '{}'::jsonb)) <> 'object' THEN RAISE EXCEPTION 'bad_answers' USING ERRCODE = '22023'; END IF;
  IF p_icp IS NOT NULL THEN
    SELECT r.pipeline, r.live_version_id INTO v_pipe, v_rv FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp
     WHERE r.icp = p_icp AND i.retired_at IS NULL AND r.live_version_id IS NOT NULL
       AND r.pipeline = COALESCE(v_rule->>'makes', v_rule->>'hand_pipeline', r.pipeline)
     ORDER BY r.pipeline LIMIT 1;
    IF v_rv IS NULL THEN RAISE EXCEPTION 'unknown_icp' USING ERRCODE = '22023'; END IF;
  END IF;
  -- Unknown keys or answers are refused (only the ICP's live question set).
  FOR k, v IN SELECT e.key, e.value #>> '{}' FROM jsonb_each(COALESCE(p_answers, '{}'::jsonb)) e LOOP
    IF v_rv IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.grading_4847_version_json(v_rv)->'questions') q, jsonb_array_elements(q->'answers') a
                                    WHERE q->>'key' = k AND a->>'key' = v) THEN
      RAISE EXCEPTION 'unknown_answer' USING ERRCODE = '22023', DETAIL = k;
    END IF;
  END LOOP;
  IF p_region IS NOT NULL THEN
    SELECT sc.country_code INTO v_country FROM public.seeding_cities sc WHERE sc.id = p_region;
    IF v_country IS NULL THEN RAISE EXCEPTION 'unknown_city' USING ERRCODE = '22023'; END IF;
  ELSE
    v_country := CASE WHEN p_country ~ '^[A-Z]{2}$' THEN p_country END;
  END IF;
  -- Make sure the response has its link row, then write the grading columns through the writer.
  v_res := public.card_link_resolve(v_src, p_id);
  IF v_res IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.card_link_write(v_src, p_id, v_res || jsonb_build_object('grading', jsonb_build_object(
    'icp', p_icp, 'answers', COALESCE(p_answers, '{}'::jsonb), 'region_id', p_region, 'country', v_country, 'graded_by', v_actor)), false, v_actor, 'hand');
  g := public.lead_grade_check(v_src, p_id);
  PERFORM public.card_link_write(v_src, p_id, v_res || jsonb_build_object('grading', jsonb_build_object(
    'icp', g->>'icp', 'grade', g->>'grade', 'missing', g->'missing')), false, v_actor, 'hand');
  RETURN public.flows_response_detail(p_id, v_src);
END;
$fn$;

-- A person makes the card (the same grader); incomplete -> {state: 'needs_grading', missing}.
CREATE FUNCTION public.flows_response_make_card(p_source text, p_id uuid, p_request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_actor text; v_src text; v_res jsonb; v_rule jsonb;
BEGIN
  v_src := public.lead_response_source(p_id, p_source);
  v_actor := public.lead_response_write_gate(v_src);
  IF v_src IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  v_res := public.card_make_graded(v_src, p_id, v_actor, 'flow-make', true);
  IF v_res->>'state' NOT IN ('on_card', 'two_match') THEN
    v_rule := public.card_source_rule(v_src, p_id);
    v_res := v_res || jsonb_build_object('state', 'needs_grading');
  END IF;
  IF COALESCE((v_res->>'made')::boolean, false) THEN
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
    VALUES ((v_res->>'record_id')::uuid, 'note', v_actor, 'flow-make',
            left(format('Made from their %s response, graded by hand.', public.card_door_word((public.card_source_rule(v_src, p_id))->>'door')), 4000),
            clock_timestamp(), clock_timestamp());
  END IF;
  RETURN v_res || jsonb_build_object('card', CASE WHEN v_res->>'record_id' IS NOT NULL THEN public.card_chip_json((v_res->>'record_id')::uuid) END);
END;
$fn$;

-- A person links a response to a card (a by-hand pin, kept while that card is live in the response's pipelines).
CREATE FUNCTION public.flows_response_link_card(p_source text, p_id uuid, p_record uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_actor text; v_src text; v_res jsonb; v_pipes text[]; v_live uuid; v_pipe text;
BEGIN
  v_src := public.lead_response_source(p_id, p_source);
  v_actor := public.lead_response_write_gate(v_src);
  IF v_src IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  v_res := public.card_link_resolve(v_src, p_id);
  IF v_res IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT COALESCE(array_agg(x), '{}') INTO v_pipes FROM jsonb_array_elements_text(v_res->'link_pipes') x;
  v_live := public.card_link_live_card(p_record, v_pipes);
  IF v_live IS NULL THEN RAISE EXCEPTION 'card_not_linkable' USING ERRCODE = '22023'; END IF;
  PERFORM public.card_link_write(v_src, p_id, v_res || jsonb_build_object('state', 'on_card', 'record_id', v_live,
    'candidates', jsonb_build_array(v_live), 'matched_on', 'hand', 'by_hand', true), true, v_actor, 'hand');
  SELECT c.pipeline INTO v_pipe FROM public.crm_records c WHERE c.id = v_live;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (v_live, 'note', v_actor, 'card-link', left(format('Linked by hand: their %s response.', public.card_door_word(v_res->>'door')), 4000),
          clock_timestamp(), clock_timestamp(), v_pipe);
  RETURN public.flows_response_detail(p_id, v_src);
END;
$fn$;

-- "Not their card": the by-hand pin goes, and the response is checked again (it may link by its details).
CREATE FUNCTION public.flows_response_unlink_card(p_source text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_actor text; v_src text; v_res jsonb;
BEGIN
  v_src := public.lead_response_source(p_id, p_source);
  v_actor := public.lead_response_write_gate(v_src);
  IF v_src IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  v_res := public.card_link_resolve(v_src, p_id);
  IF v_res IS NULL THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  IF COALESCE((v_res->>'by_hand')::boolean, false) THEN
    -- Drop the pin first (state response_only for a moment), then resolve again without it.
    PERFORM public.card_link_write(v_src, p_id, v_res || jsonb_build_object('state', 'response_only', 'record_id', NULL, 'by_hand', false,
      'candidates', '[]'::jsonb), false, v_actor, 'hand');
    v_res := public.card_link_resolve(v_src, p_id);
  END IF;
  PERFORM public.card_link_write(v_src, p_id, v_res, false, v_actor, 'hand');
  RETURN public.flows_response_detail(p_id, v_src);
END;
$fn$;

-- Work > Pipeline > Creators: Programme members with no Creators card yet ("New in the programme"), in
-- admin_creator_queue's row shape plus what grading still needs.
CREATE FUNCTION public.creator_program_unlinked() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_all jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  v_all := public.admin_creator_queue('all');
  RETURN COALESCE((SELECT jsonb_agg(e || jsonb_build_object(
             'card_state', COALESCE(l.state, 'needs_grading'),
             'missing', COALESCE(to_jsonb(l.missing), '[]'::jsonb), 'created_at', p.created_at) ORDER BY p.created_at DESC)
      FROM jsonb_array_elements(COALESCE(v_all, '[]'::jsonb)) e
      JOIN public.creator_profiles p ON p.creator_account_id = (e->>'creator_id')::uuid
      LEFT JOIN public.card_links l ON l.source_table = 'creator_profiles' AND l.source_id = p.creator_account_id
     WHERE NOT EXISTS (SELECT 1 FROM public.creator_program_cards m WHERE m.creator_account_id = p.creator_account_id)), '[]'::jsonb);
END;
$fn$;

-- The Creators board's Programme chip: each member's card and where they stand in the Programme.
CREATE FUNCTION public.creator_program_on_board() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  RETURN COALESCE((SELECT jsonb_object_agg(m.record_id::text, jsonb_build_object('creator_id', p.creator_account_id, 'verification', p.verification,
             'city', (SELECT sc.name FROM public.seeding_cities sc WHERE sc.id = p.home_city_id),
             'missing_steps', (SELECT COALESCE(jsonb_agg(c->>'key'), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(public.issue_3872_creator_checks(p.creator_account_id), '[]'::jsonb)) c
                                WHERE NOT COALESCE((c->>'done')::boolean, false))))
      FROM public.creator_program_cards m JOIN public.creator_profiles p ON p.creator_account_id = m.creator_account_id), '{}'::jsonb);
END;
$fn$;

DROP FUNCTION public.flows_list(text);
CREATE FUNCTION public.flows_list(p_status text DEFAULT NULL::text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_rows jsonb; v_kpis jsonb; a public.card_links_audit_runs;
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
  SELECT * INTO a FROM public.card_links_audit_runs x ORDER BY x.at DESC LIMIT 1;
  SELECT jsonb_build_object(
    'live', (SELECT count(*) FROM public.forms WHERE status = 'live'),
    'flows', (SELECT count(*) FROM public.forms WHERE kind = 'flow' AND status <> 'archived'),
    'responses_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.created_at >= now() - interval '7 days'),
    'needs_grading_7d', (SELECT count(*) FROM public.card_links l WHERE l.state = 'needs_grading' AND l.created_at >= now() - interval '7 days'),
    'card_drift', COALESCE(a.drift, 0), 'ungraded', COALESCE(a.ungraded, 0), 'checked_at', a.at) INTO v_kpis;
  RETURN jsonb_build_object('rows', v_rows, 'kpis', v_kpis, 'can_edit', public.forms_can_edit(), 'switch', public.flows_switch_state(),
                            'is_admin', public.is_admin_user(),
                            'doors', jsonb_build_array(
                              jsonb_build_object('key', 'free_tools', 'label', 'Free tools'),
                              jsonb_build_object('key', 'book_call', 'label', 'Book a call'),
                              jsonb_build_object('key', 'explorer_app', 'label', 'Explorer app sign-ups'),
                              jsonb_build_object('key', 'creator_program', 'label', 'Creator Programme')));
END;
$fn$;

REVOKE ALL ON FUNCTION public.lead_source_label(text), public.card_chip_json(uuid, text), public.lead_response_write_gate(text),
  public.lead_response_source(uuid, text), public.lead_grading_json(text, uuid), public.lead_card_json(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lead_source_label(text), public.card_chip_json(uuid, text), public.lead_response_write_gate(text),
  public.lead_response_source(uuid, text), public.lead_grading_json(text, uuid), public.lead_card_json(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.flows_responses_list(jsonb, integer, integer), public.flows_response_detail(uuid, text),
  public.flows_response_grade(text, uuid, text, jsonb, uuid, text), public.flows_response_make_card(text, uuid, uuid),
  public.flows_response_link_card(text, uuid, uuid), public.flows_response_unlink_card(text, uuid),
  public.creator_program_unlinked(), public.creator_program_on_board(), public.flows_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_responses_list(jsonb, integer, integer), public.flows_response_detail(uuid, text),
  public.flows_response_grade(text, uuid, text, jsonb, uuid, text), public.flows_response_make_card(text, uuid, uuid),
  public.flows_response_link_card(text, uuid, uuid), public.flows_response_unlink_card(text, uuid),
  public.creator_program_unlinked(), public.creator_program_on_board(), public.flows_list(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 14. Free tools: "About your business" (G-3, spec 7.1). Service role only (growth-tools-gate).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.tool_about_questions(p_tool_lead uuid, p_icp text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_pre jsonb; v_icp text; v_rv uuid; v_country text; v_city_id uuid;
BEGIN
  v_pre := public.tool_about_prefill(p_tool_lead);
  IF v_pre IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  v_icp := COALESCE(NULLIF(p_icp, ''), v_pre->>'icp');
  SELECT r.live_version_id INTO v_rv FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp AND i.retired_at IS NULL
   WHERE r.pipeline = 'hosts' AND r.icp = v_icp;
  IF v_rv IS NULL THEN v_icp := NULL; END IF;
  SELECT sc.id, sc.country_code INTO v_city_id, v_country FROM public.seeding_cities sc
   WHERE lower(sc.name) = lower(COALESCE(v_pre->>'city', '')) AND (v_pre->>'country' IS NULL OR sc.country_code = v_pre->>'country')
   ORDER BY sc.created_at LIMIT 1;
  RETURN jsonb_build_object(
    'icp', v_icp,
    'icp_choices', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'label', i.label) ORDER BY i.label)
                               FROM public.crm_icps i JOIN public.grading_rubrics r ON r.pipeline = i.pipeline AND r.icp = i.id AND r.live_version_id IS NOT NULL
                              WHERE i.pipeline = 'hosts' AND i.retired_at IS NULL), '[]'::jsonb),
    'questions', CASE WHEN v_rv IS NULL THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(jsonb_build_object('key', q->>'key', 'wording', COALESCE(q->>'form_wording', q->>'call_wording'),
               'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key',
                            'label', COALESCE(CASE COALESCE(v_country, v_pre->>'country') WHEN 'NG' THEN a->>'ng_band' WHEN 'US' THEN a->>'us_band' END, a->>'label'))
                            ORDER BY a->>'key') FROM jsonb_array_elements(q->'answers') a)) ORDER BY (q->>'order')::integer)
        FROM jsonb_array_elements(public.grading_4847_version_json(v_rv)->'questions') q), '[]'::jsonb) END,
    'prefill', CASE WHEN v_icp IS NOT DISTINCT FROM v_pre->>'icp' THEN COALESCE(v_pre->'answers', '{}'::jsonb) ELSE '{}'::jsonb END,
    'city', v_city_id, 'country', COALESCE(v_country, v_pre->>'country'),
    'cities', public.crm_region_city_choices());
END;
$fn$;

-- Saves the About step: {icp, answers {key: a|b|c}, country, region_id (a seeding city, or null for "Somewhere else")}.
-- Every question must be answered (pre-fills count); an incomplete step is refused with what is missing.
CREATE FUNCTION public.tool_about_save(p_tool_lead uuid, p_about jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_pre jsonb; v_icp text; v_rv uuid; v_ans jsonb := '{}'::jsonb; v_missing text[] := '{}'; q jsonb; v_key text; v_val text;
        v_region uuid; v_country text;
BEGIN
  v_pre := public.tool_about_prefill(p_tool_lead);
  IF v_pre IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF jsonb_typeof(p_about) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'about_incomplete' USING ERRCODE = '22023', DETAIL = '["icp"]'; END IF;
  v_icp := NULLIF(p_about->>'icp', '');
  SELECT r.live_version_id INTO v_rv FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp AND i.retired_at IS NULL
   WHERE r.pipeline = 'hosts' AND r.icp = v_icp;
  IF v_rv IS NULL THEN RAISE EXCEPTION 'about_incomplete' USING ERRCODE = '22023', DETAIL = '["icp"]'; END IF;
  FOR q IN SELECT x FROM jsonb_array_elements(public.grading_4847_version_json(v_rv)->'questions') x LOOP
    v_key := q->>'key';
    v_val := COALESCE(CASE WHEN jsonb_typeof(p_about->'answers'->v_key) = 'string' THEN p_about->'answers'->>v_key END,
                      CASE WHEN v_icp = v_pre->>'icp' THEN v_pre->'answers'->>v_key END);
    IF v_val IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(q->'answers') a WHERE a->>'key' = v_val) THEN
      v_ans := v_ans || jsonb_build_object(v_key, v_val);
    ELSE
      v_missing := v_missing || v_key;
    END IF;
  END LOOP;
  IF NOT (p_about ? 'region_id') THEN v_missing := v_missing || 'city'::text;
  ELSIF NULLIF(p_about->>'region_id', '') IS NOT NULL THEN
    IF p_about->>'region_id' !~ '^[0-9a-fA-F-]{36}$' THEN RAISE EXCEPTION 'about_incomplete' USING ERRCODE = '22023', DETAIL = '["city"]'; END IF;
    SELECT sc.id, sc.country_code INTO v_region, v_country FROM public.seeding_cities sc WHERE sc.id = (p_about->>'region_id')::uuid;
    IF v_region IS NULL THEN v_missing := v_missing || 'city'::text; END IF;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'about_incomplete' USING ERRCODE = '22023', DETAIL = to_jsonb(v_missing)::text;
  END IF;
  v_country := COALESCE(v_country, CASE WHEN COALESCE(p_about->>'country', '') ~ '^[A-Z]{2}$' THEN p_about->>'country' END);
  -- The tool_report_card trigger (UPDATE OF about) makes or links the graded card.
  UPDATE public.tool_leads SET about = jsonb_build_object('icp', v_icp, 'answers', v_ans, 'country', v_country, 'region_id', v_region)
   WHERE id = p_tool_lead;
  RETURN jsonb_build_object('ok', true, 'card_state', (SELECT l.state FROM public.card_links l WHERE l.source_table = 'tool_leads' AND l.source_id = p_tool_lead));
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_about_questions(uuid, text), public.tool_about_save(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_about_questions(uuid, text), public.tool_about_save(uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 15. Flow seeds (spec 4.12; G-2, G-6, C-1). By forms.key; a missing key is skipped with a NOTICE. Each new version is
-- inserted under the same flows_versions_guard the Admin publish passes (definition checks and the Cards rule).
-- ---------------------------------------------------------------------------
-- Publishes p_def as a new version of a flow (as admin_flow_publish does, with M56's system publisher id as the actor) and puts the
-- same definition in the draft.
CREATE FUNCTION public.flows_publish_system(p_form uuid, p_def jsonb, p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_f public.forms; v_version integer; v_vid uuid;
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form FOR UPDATE;
  SELECT COALESCE(max(version), 0) + 1 INTO v_version FROM public.form_versions WHERE form_id = p_form;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (p_form, v_version, p_def, encode(sha256(convert_to(p_def::text, 'UTF8')), 'hex'), '00000000-0000-4000-8000-000000004847'::uuid, p_reason)
  RETURNING id INTO v_vid;
  -- A moved form keeps its form version for visitors until its flow is in use (M56); the flow version moves.
  UPDATE public.forms SET live_version_id = CASE WHEN moved_at IS NULL OR live_version_id IS NULL THEN v_vid ELSE live_version_id END,
                          flow_version_id = CASE WHEN moved_at IS NULL THEN flow_version_id ELSE v_vid END,
                          draft = p_def, draft_rev = draft_rev + 1, updated_at = now()
   WHERE id = p_form;
  RETURN v_vid;
END;
$fn$;

-- The About you step(s) of a definition with their Cards value.
CREATE FUNCTION public.flows_with_card(p_def jsonb, p_card text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_set(p_def, '{steps}', (SELECT jsonb_agg(CASE WHEN st->>'type' = 'details' THEN (st - 'make_or_match_card') || jsonb_build_object('card', p_card) ELSE st END ORDER BY o)
                                        FROM jsonb_array_elements(p_def->'steps') WITH ORDINALITY t(st, o)))
$$;

-- A paid-host-demo form as a graded flow on the Book a call pattern (G-2): the live book-a-call-website steps with
-- What do you run? limited to p_keep and preset to p_preset; the form keeps its own About you, look, tracking, entry
-- points and owner rule. use_flow on. Returns the new version, or NULL (with a NOTICE) when the key is missing.
CREATE FUNCTION public.flows_paid_demo_from_book_call(p_key text, p_keep text[], p_preset text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE f public.forms; v_book jsonb; v_old jsonb; v_about jsonb; v_steps jsonb := '[]'::jsonb; v_new jsonb; v_def jsonb; v_vid uuid;
BEGIN
  SELECT v.definition INTO v_book FROM public.forms b JOIN public.form_versions v ON v.id = public.flows_live_version(b.id)
   WHERE b.key = 'book-a-call-website' AND b.kind = 'flow';
  SELECT * INTO f FROM public.forms WHERE key = p_key AND kind = 'flow';
  IF NOT FOUND OR v_book IS NULL THEN RAISE NOTICE '[m60] % not found: skipped', p_key; RETURN NULL; END IF;
  SELECT v.definition INTO v_old FROM public.form_versions v WHERE v.id = public.flows_live_version(f.id);
  v_about := (SELECT st FROM jsonb_array_elements(COALESCE(v_old->'steps', '[]'::jsonb)) st WHERE st->>'type' = 'details' LIMIT 1);
  FOR v_new IN SELECT st FROM jsonb_array_elements(v_book->'steps') st LOOP
    IF v_new->>'type' = 'details' AND v_about IS NOT NULL THEN
      v_new := (v_about - 'make_or_match_card') || jsonb_build_object('id', v_new->>'id', 'card', 'hosts', 'next', v_new->>'next');
    ELSIF v_new->>'id' = 'what_you_run' THEN
      v_new := jsonb_set(v_new, '{questions,0}', (v_new->'questions'->0) || jsonb_build_object('preset', p_preset,
        'answers', (SELECT jsonb_agg(a ORDER BY array_position(p_keep, a->>'key')) FROM jsonb_array_elements(v_new->'questions'->0->'answers') a
                     WHERE a->>'key' = ANY (p_keep))));
    END IF;
    v_steps := v_steps || jsonb_build_array(v_new);
  END LOOP;
  v_def := (COALESCE(v_old, '{}'::jsonb) - 'steps') || jsonb_build_object('schema', 'flow/1', 'steps', v_steps);
  v_vid := public.flows_publish_system(f.id, v_def, 'A graded flow on the Book a call pattern (#4847 M60, G-2)');
  UPDATE public.forms SET use_flow = true, updated_at = now() WHERE id = f.id;
  RETURN v_vid;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_publish_system(uuid, jsonb, text), public.flows_with_card(jsonb, text),
  public.flows_paid_demo_from_book_call(text, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_publish_system(uuid, jsonb, text), public.flows_with_card(jsonb, text),
  public.flows_paid_demo_from_book_call(text, text[], text) TO service_role;

DO $seed$
DECLARE
  f public.forms; v_def jsonb; v_new jsonb; v_card text; v_steps jsonb; v_cities jsonb; v_ch uuid; v_po uuid; v_chv text; v_pov text;
  v_city_step jsonb; v_paths jsonb; v_key text; v_keep text[]; v_preset text; v_wyr jsonb; v_about jsonb; v_old jsonb;
  v_book jsonb;
BEGIN
  -- book-a-call-website: Cards 'hosts', graded steps for community_host and partner_org, and the City step (G-6).
  SELECT * INTO f FROM public.forms WHERE key = 'book-a-call-website' AND kind = 'flow';
  IF NOT FOUND THEN
    RAISE NOTICE '[m60] book-a-call-website not found: skipped';
  ELSE
    SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = public.flows_live_version(f.id);
    SELECT r.id, rv.version::text INTO v_ch, v_chv FROM public.grading_rubrics r JOIN public.grading_rubric_versions rv ON rv.id = r.live_version_id
     WHERE r.pipeline = 'hosts' AND r.icp = 'community_host';
    SELECT r.id, rv.version::text INTO v_po, v_pov FROM public.grading_rubrics r JOIN public.grading_rubric_versions rv ON rv.id = r.live_version_id
     WHERE r.pipeline = 'hosts' AND r.icp = 'partner_org';
    -- The one city list, read live (answers_from regions); the answers stored here are today's list for editors only.
    v_cities := public.flows_region_answers();
    v_city_step := jsonb_build_object('id', 'city', 'type', 'questions', 'mode', 'plain', 'next', 'route_grade', 'title', 'Where are you based?',
      'questions', jsonb_build_array(jsonb_build_object('key', 'city', 'type', 'single', 'wording', 'City', 'required', true,
        'answers_from', 'regions', 'answers', v_cities)));
    v_steps := '[]'::jsonb;
    FOR v_new IN SELECT st FROM jsonb_array_elements(v_def->'steps') st LOOP
      IF v_new->>'type' = 'details' THEN
        v_new := (v_new - 'make_or_match_card') || '{"card": "hosts"}'::jsonb;
      ELSIF v_new->>'id' = 'what_you_run' THEN
        v_new := jsonb_set(v_new, '{questions,0,answers}', (
          SELECT jsonb_agg(a ORDER BY o) FROM (
            SELECT a, o FROM jsonb_array_elements(v_new->'questions'->0->'answers') WITH ORDINALITY t(a, o) WHERE a->>'key' <> 'other'
            UNION ALL SELECT '{"key": "community", "label": "A community, club or collective"}'::jsonb, 100
            UNION ALL SELECT '{"key": "partner", "label": "A brand or organisation that partners with hosts"}'::jsonb, 101
            UNION ALL SELECT a, 200 FROM jsonb_array_elements(v_new->'questions'->0->'answers') a WHERE a->>'key' = 'other') x));
      ELSIF v_new->>'id' = 'route_icp' THEN
        SELECT jsonb_agg(p ORDER BY o) INTO v_paths FROM (
          SELECT p, o FROM jsonb_array_elements(v_new->'paths') WITH ORDINALITY t(p, o) WHERE NOT COALESCE((p->>'otherwise')::boolean, false)
          UNION ALL SELECT jsonb_build_object('id', 'icp_community_host', 'next', 'q_community_host',
                             'conditions', jsonb_build_array(jsonb_build_object('kind', 'answer', 'key', 'icp', 'in', jsonb_build_array('community')))), 100
          UNION ALL SELECT jsonb_build_object('id', 'icp_partner_org', 'next', 'q_partner_org',
                             'conditions', jsonb_build_array(jsonb_build_object('kind', 'answer', 'key', 'icp', 'in', jsonb_build_array('partner')))), 101
          UNION ALL SELECT p, 200 FROM jsonb_array_elements(v_new->'paths') p WHERE COALESCE((p->>'otherwise')::boolean, false)) x;
        v_new := jsonb_set(v_new, '{paths}', v_paths);
      ELSIF v_new->>'type' = 'questions' AND v_new->>'mode' = 'graded' AND v_new->>'next' = 'route_grade' THEN
        v_new := jsonb_set(v_new, '{next}', '"city"');
      END IF;
      v_steps := v_steps || jsonb_build_array(v_new);
      -- The two new graded steps and the City step go straight after the last graded step, before route_grade.
      IF v_new->>'id' = 'q_venue_gallery' THEN
        IF v_ch IS NOT NULL THEN
          v_steps := v_steps || jsonb_build_array(jsonb_build_object('id', 'q_community_host', 'type', 'questions', 'mode', 'graded', 'next', 'city',
            'title', 'A few quick questions', 'lead', 'So the call is the right length for you. One tap each.',
            'question_set_id', v_ch::text, 'question_set_version', v_chv));
        END IF;
        IF v_po IS NOT NULL THEN
          v_steps := v_steps || jsonb_build_array(jsonb_build_object('id', 'q_partner_org', 'type', 'questions', 'mode', 'graded', 'next', 'city',
            'title', 'A few quick questions', 'lead', 'So the call is the right length for you. One tap each.',
            'question_set_id', v_po::text, 'question_set_version', v_pov));
        END IF;
        v_steps := v_steps || jsonb_build_array(v_city_step);
      END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_steps) st WHERE st->>'id' = 'city') THEN
      RAISE NOTICE '[m60] book-a-call-website has no q_venue_gallery step: the City step was not added';
    END IF;
    v_def := jsonb_set(v_def, '{steps}', v_steps);
    PERFORM public.flows_publish_system(f.id, v_def, 'Cards, community and partner questions, and the City step (#4847 M60)');

    -- The four paid-host-demo forms become graded flows on this pattern (G-2), with their own About you, look and owner rule.
    PERFORM public.flows_paid_demo_from_book_call(x.k, x.keep, x.preset) FROM (VALUES
        ('paid-host-demo-large-events', ARRAY['events','community','partner'], 'events'),
        ('paid-host-demo-restaurants', ARRAY['restaurants','art'], 'restaurants'),
        ('paid-host-demo-hotels-resorts', ARRAY['hotels','experiences'], 'hotels'),
        ('paid-host-demo-clubs-nightlife', ARRAY['restaurants','art','events'], 'restaurants')) x(k, keep, preset);
  END IF;

  -- Every other flow: Cards from the old make_or_match_card, read once here (false -> none; host -> hosts; creator -> creators;
  -- local -> none). creators-call links only (C-1).
  FOR f IN SELECT * FROM public.forms x WHERE x.kind = 'flow' AND x.status <> 'archived' AND x.key <> 'book-a-call-website'
             AND x.key NOT LIKE 'paid-host-demo-%' ORDER BY x.created_at, x.id LOOP
    SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = public.flows_live_version(f.id);
    v_old := (SELECT st FROM jsonb_array_elements(COALESCE(v_def->'steps', f.draft->'steps', '[]'::jsonb)) st WHERE st->>'type' = 'details' LIMIT 1);
    v_card := CASE WHEN f.key = 'creators-call' THEN 'none'
                   WHEN v_old->'make_or_match_card' = 'false'::jsonb THEN 'none'
                   WHEN f.audience = 'host' THEN 'hosts' WHEN f.audience = 'creator' THEN 'creators' ELSE 'none' END;
    IF v_def IS NOT NULL AND f.status IN ('live', 'paused') AND v_old IS NOT NULL AND v_old->>'card' IS DISTINCT FROM v_card THEN
      PERFORM public.flows_publish_system(f.id, public.flows_with_card(v_def, v_card), 'The About you Cards setting (#4847 M60)');
      CONTINUE;
    END IF;
    -- The draft carries the setting too, so the next publish passes the Cards rule.
    IF jsonb_typeof(f.draft->'steps') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.draft->'steps') st
                                                             WHERE st->>'type' = 'details' AND st->>'card' IS DISTINCT FROM v_card) THEN
      UPDATE public.forms SET draft = public.flows_with_card(draft, v_card), draft_rev = draft_rev + 1 WHERE id = f.id;
    END IF;
  END LOOP;
END
$seed$;

COMMIT;
