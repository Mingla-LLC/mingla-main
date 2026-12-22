-- #4959: an uploaded list reaches everyone on it.
--
-- What it does, in plain words:
--   1. Every valid email on a list that matches nobody in People becomes a lead (public.leads, "Lead, no app"), with
--      the name, last name, business and phone from the file. Its lead_events row points at the list row
--      (source 'admin_list', source_table 'admin_audience_list_members', source_id = the row's new id), so People can
--      say "Upload · <list> · <uploader> · <date>". No Mingla account is made.
--   2. Each new lead gets exactly one card in the list's pipeline (Hosts or Creators), source 'outreach' (a cold list
--      the team uploaded, not an inbound lead, so card_made_graded_check does not apply), owned by the uploader, made
--      by admin_list_route_to_crm with crm_record_create_core. A card that already holds the email or phone gets a note
--      instead of a second card; two matching cards wait for a person (two_match). At most 2,000 new cards per upload.
--      The link goes through card_links / card_link_write like every other response (I-4847-CARD-LINK-ONE-WRITER), so
--      leads.crm_record_id stays the card_links mirror.
--   3. A row with no name takes the name of the host card it matched.
--   4. People already in People who are on the list get a note on their card ("On the list ..."), never a second card.
--   5. admin_audience_resolve returns from_list: the edge send skips the marketing-agreement check for list sends.
--   6. admin_email_blocked_emails(): cards marked Do not contact or Warm intro only, past permanent bounces and spam
--      complaints. Every Admin send skips bounces and complaints; bulk sends also skip the two contact rules.
--   7. Upload review counts (who gets the email, who is new, who is left out and why) come from one dry run.
--
-- Big lists are added in batches (admin_audience_list_add_people), each well inside the 8 s statement timeout; the
-- Admin sheet calls it until nothing is left and shows the progress.
--
-- Invariants (declared beside their tests):
--   I-4959-LIST-NEVER-WIDENS is RETIRED (Seth, 21 Dec 2026): a list send now reaches people who were not in People
--     before the upload, because the upload adds them.
--   I-4959-LIST-REACHES-EVERYONE, I-4959-LIST-STILL-BLOCKED, I-4959-ONE-CARD-PER-PERSON:
--     supabase/migrations/__tests__/issue_4959_list_reaches_everyone.implementor.pg17.test.sql and
--     supabase/functions/admin-send-email/issue_4959_email_audiences.implementor.test.ts.
--
-- Probes (read-only, before applying):
--   select count(*) from admin_audience_list_members;                                -- small (1,211 on 21 Dec)
--   select count(*) from marketing_email_events where event_type in ('email.bounced','email.complained');
--   select max(version) from supabase_migrations.schema_migrations;                  -- below 20290312004959
-- After applying:
--   select count(*) from admin_audience_list_members where id is null;              -- 0
--   select public.card_links_drift(5);                                               -- count unchanged
-- Rollback (manual, in order):
--   restore card_source_rule, card_link_facts, card_link_write, card_links_scope from 20290308104847;
--   DROP FUNCTION admin_audience_list_add_people(uuid, integer, integer), admin_audience_list_finish(uuid),
--     admin_list_route_to_crm(uuid, text), admin_list_card_note(uuid, text, text, text), admin_audience_list_tmp(),
--     admin_audience_list_review(text, text), admin_email_blocked_emails(), admin_email_blocked_core(),
--     admin_audience_list_build(uuid, text, text, text, jsonb, boolean, text, text);
--   restore admin_audience_list_match, admin_audience_list_build, admin_audience_resolve, admin_audience_list_json,
--     admin_audience_list_rows from 20290302004959 and admin_audience_list_rebuild from 20290304004959;
--   DELETE FROM card_links WHERE source_table = 'admin_audience_list_members'; restore the card_links, leads and
--     lead_events checks (leads made from lists must be deleted first; their cards stay as normal cards);
--   ALTER TABLE admin_audience_list_members DROP COLUMN id, added_to_people, input_last_name, input_business, card_action;
--   ALTER TABLE admin_audience_lists DROP COLUMN added, lead_label, crm_pipeline, card_owner;
--   DROP INDEX marketing_email_events_blocked_4959.

BEGIN;
SET LOCAL lock_timeout = '10s';

--------------------------------------------------------------------------------
-- 1. Leads, lead events and card links accept list rows.
--------------------------------------------------------------------------------
ALTER TABLE public.leads DROP CONSTRAINT leads_sources_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_sources_check
  CHECK (cardinality(sources) >= 1 AND sources <@ ARRAY['form','book_a_call','tool','beta','flow','admin_list']);
ALTER TABLE public.lead_events DROP CONSTRAINT lead_events_source_check;
ALTER TABLE public.lead_events ADD CONSTRAINT lead_events_source_check
  CHECK (source IN ('form','book_a_call','tool','beta','flow','admin_list'));
ALTER TABLE public.lead_events DROP CONSTRAINT lead_events_source_table_check;
ALTER TABLE public.lead_events ADD CONSTRAINT lead_events_source_table_check
  CHECK (source_table IN ('form_submissions','book_call_leads','tool_leads','beta_access_leads','explorer_app_leads',
                          'admin_audience_list_members'));
ALTER TABLE public.card_links DROP CONSTRAINT card_links_source_table_check;
ALTER TABLE public.card_links ADD CONSTRAINT card_links_source_table_check
  CHECK (source_table IN ('form_submissions','form_sessions','tool_leads','explorer_app_leads','book_call_leads',
                          'creator_profiles','admin_audience_list_members'));

--------------------------------------------------------------------------------
-- 2. Lists carry who the people are, their pipeline and card owner; rows carry their own id and the file's details.
--------------------------------------------------------------------------------
ALTER TABLE public.admin_audience_lists
  ADD COLUMN added integer NOT NULL DEFAULT 0 CHECK (added >= 0),
  ADD COLUMN lead_label text NULL CHECK (lead_label IS NULL OR lead_label IN ('host','creator','local','explorer')),
  ADD COLUMN crm_pipeline text NULL CHECK (crm_pipeline IS NULL OR crm_pipeline IN ('hosts','creators')),
  ADD COLUMN card_owner text NULL;
COMMENT ON COLUMN public.admin_audience_lists.added IS '#4959: people this list added to People (new leads), all revisions.';
COMMENT ON COLUMN public.admin_audience_lists.card_owner IS '#4959: who owns the cards the list made (the uploader).';

ALTER TABLE public.admin_audience_list_members
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN added_to_people boolean NOT NULL DEFAULT false,
  ADD COLUMN input_last_name text NULL CHECK (char_length(input_last_name) <= 80),
  ADD COLUMN input_business text NULL CHECK (char_length(input_business) <= 160),
  ADD COLUMN card_action text NULL CHECK (card_action IS NULL OR card_action IN
    ('made','linked','noted','none','two_match','test','over_cap','failed'));
ALTER TABLE public.admin_audience_list_members ADD CONSTRAINT admin_audience_list_members_id_key UNIQUE (id);
-- Rows still to add (the batch reads this).
CREATE INDEX admin_audience_list_members_pending_idx ON public.admin_audience_list_members (list_id, revision, row_no)
  WHERE card_action IS NULL;
-- Rows already handled before this migration need nothing more (their lists were built under the old rule).
UPDATE public.admin_audience_list_members SET card_action = 'none' WHERE card_action IS NULL;
COMMENT ON COLUMN public.admin_audience_list_members.card_action IS
  '#4959: what adding this row did: made (a new card), linked (an existing card, noted), noted (already in People, card noted), none, two_match, test (staff or test, no card), over_cap (past 2,000 new cards), failed. NULL: not added yet.';

-- The bounce and complaint read (every Admin send).
CREATE INDEX IF NOT EXISTS marketing_email_events_blocked_4959 ON public.marketing_email_events (event_type)
  WHERE event_type IN ('email.bounced', 'email.complained');

--------------------------------------------------------------------------------
-- 3. Addresses no Admin send may reach.
--------------------------------------------------------------------------------
-- (email, reason): do_not_contact / warm_intro_only (a card's contact rule, by its email identifiers), bounced (a
-- past permanent bounce) and complained (a spam complaint). One email may have several reasons.
CREATE FUNCTION public.admin_email_blocked_core() RETURNS TABLE (email text, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT x.email, x.reason FROM (
    SELECT lower(btrim(i.value_key)) AS email, r.contact_rule AS reason
      FROM public.crm_records r
      JOIN public.crm_record_identifiers i ON i.record_id = r.id AND i.kind = 'email'
     WHERE r.contact_rule IN ('do_not_contact', 'warm_intro_only') AND r.deleted_at IS NULL
    UNION ALL
    SELECT lower(btrim(t.v)), CASE e.event_type WHEN 'email.complained' THEN 'complained' ELSE 'bounced' END
      FROM public.marketing_email_events e
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE jsonb_typeof(e.payload -> 'data' -> 'to')
                                                     WHEN 'array' THEN e.payload -> 'data' -> 'to'
                                                     WHEN 'string' THEN jsonb_build_array(e.payload -> 'data' -> 'to')
                                                     ELSE '[]'::jsonb END) t(v)
     WHERE e.event_type IN ('email.bounced', 'email.complained')
       AND (e.event_type = 'email.complained' OR COALESCE(e.payload -> 'data' -> 'bounce' ->> 'type', '') = 'Permanent')
  ) x
  WHERE x.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
$$;
REVOKE ALL ON FUNCTION public.admin_email_blocked_core() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.admin_email_blocked_emails() RETURNS TABLE (email text, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT b.email, b.reason FROM public.admin_email_blocked_core() b;
END;
$$;
COMMENT ON FUNCTION public.admin_email_blocked_emails() IS
  '#4959: addresses Admin email skips: do_not_contact / warm_intro_only cards (bulk sends), bounced / complained (every send). Service role only.';
REVOKE ALL ON FUNCTION public.admin_email_blocked_emails() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_email_blocked_emails() TO service_role;

--------------------------------------------------------------------------------
-- 4. Card links know list rows (bodies copied from 20290308104847; only the list branches are new).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.card_source_rule(p_table text, p_id uuid) RETURNS jsonb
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
  ELSIF p_table = 'admin_audience_list_members' THEN
    -- #4959: a person added from an uploaded list. Their card is made by admin_list_route_to_crm (never by a
    -- recheck), so makes is NULL; they link only in the list's chosen pipeline.
    SELECT COALESCE(l.crm_pipeline, 'hosts') INTO v_hand
      FROM public.admin_audience_list_members m JOIN public.admin_audience_lists l ON l.id = m.list_id
     WHERE m.id = p_id AND m.added_to_people;
    IF v_hand IS NULL THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('makes', NULL, 'link_pipes', jsonb_build_array(v_hand), 'door', 'admin_list', 'hand_pipeline', v_hand);
  END IF;
  RAISE EXCEPTION 'bad_source' USING ERRCODE = '22023';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.card_link_facts(p_table text, p_id uuid) RETURNS jsonb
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
  ELSIF p_table = 'admin_audience_list_members' THEN
    -- #4959: the row as uploaded (name, business and phone carried from the file).
    SELECT lower(btrim(m.input_email)),
           translate(regexp_replace(COALESCE(m.input_phone, ''), '[[:space:]]', '', 'g'), '()[]-', ''),
           l.built_at,
           NULLIF(btrim(concat_ws(' ', NULLIF(btrim(m.input_first_name), ''), NULLIF(btrim(m.input_last_name), ''))), ''),
           NULLIF(left(btrim(COALESCE(m.input_business, '')), 160), ''), true
      INTO v_email, v_phone, v_at, v_name, v_business, v_found
      FROM public.admin_audience_list_members m JOIN public.admin_audience_lists l ON l.id = m.list_id
     WHERE m.id = p_id AND m.added_to_people;
    v_phone := NULLIF(v_phone, '');
    v_test := v_found AND COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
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

CREATE OR REPLACE FUNCTION public.card_link_write(p_table text, p_id uuid, p_res jsonb, p_by_hand boolean, p_actor text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  cur public.card_links; v_state text := p_res->>'state'; v_rec uuid := NULLIF(p_res->>'record_id', '')::uuid;
  v_cands uuid[]; v_by_hand boolean; v_changed boolean; v_prev_guc text; v_mirror uuid; v_action text; v_old_action text;
  v_email_key text := p_res->'keys'->>'email_key'; v_lead_rec uuid; v_pipe text; v_rule text; v_g jsonb := p_res->'grading';
  v_made_at timestamptz; v_pre boolean; v_matched text := p_res->>'matched_on'; v_pipes text[]; v_k text; v_tr public.tool_report_cards;
BEGIN
  IF p_table NOT IN ('form_submissions','form_sessions','tool_leads','explorer_app_leads','book_call_leads','creator_profiles',
                     'admin_audience_list_members')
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

CREATE OR REPLACE FUNCTION public.card_links_scope() RETURNS TABLE(source_table text, source_id uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'form_submissions', s.id, s.created_at FROM public.form_submissions s
  UNION ALL SELECT 'form_sessions', x.id, x.created_at FROM public.form_sessions x WHERE x.submission_id IS NULL
  UNION ALL SELECT 'tool_leads', t.id, t.created_at FROM public.tool_leads t
   WHERE t.lane = 'web' AND (NULLIF(btrim(COALESCE(t.email, '')), '') IS NOT NULL OR COALESCE(t.input->>'phone_e164', '') <> '')
  UNION ALL SELECT 'explorer_app_leads', e.id, e.created_at FROM public.explorer_app_leads e
  UNION ALL SELECT 'book_call_leads', k.id, k.created_at FROM public.book_call_leads k WHERE k.form_submission_id IS NULL
  UNION ALL SELECT 'creator_profiles', p.creator_account_id, p.created_at FROM public.creator_profiles p
  -- #4959: every list row that added a person (each has one link row).
  UNION ALL SELECT 'admin_audience_list_members', m.id, l.built_at FROM public.admin_audience_list_members m
    JOIN public.admin_audience_lists l ON l.id = m.list_id WHERE m.added_to_people
$$;

--------------------------------------------------------------------------------
-- 5. Matching rows against People (20290302004959's rule, unchanged) now also carries last name and business, and
--    whether the matched People row is staff/test or unsubscribed (for the review counts).
--------------------------------------------------------------------------------
DROP FUNCTION public.admin_audience_list_match(jsonb);
CREATE FUNCTION public.admin_audience_list_match(p_rows jsonb)
RETURNS TABLE (row_no integer, input_email text, input_phone text, input_first_name text, input_last_name text,
               input_business text, status text, person_key text, matched_email text, matched_internal boolean,
               matched_unsub boolean)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH raw AS (
    SELECT x.ord::integer AS rn,
           left(NULLIF(btrim(x.v ->> 'email'), ''), 320) AS em_in,
           left(NULLIF(btrim(x.v ->> 'phone'), ''), 32) AS ph_in,
           left(NULLIF(btrim(x.v ->> 'first_name'), ''), 80) AS fn_in,
           left(NULLIF(btrim(x.v ->> 'last_name'), ''), 80) AS ln_in,
           left(NULLIF(btrim(regexp_replace(COALESCE(x.v ->> 'business', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), ''), 160) AS bz_in,
           char_length(btrim(COALESCE(x.v ->> 'email', ''))) > 320 AS em_long
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY x(v, ord)
  ),
  norm AS (
    SELECT r.*,
           CASE WHEN r.em_in IS NOT NULL AND NOT r.em_long AND lower(r.em_in) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
                THEN lower(r.em_in) END AS em,
           CASE WHEN r.ph_in IS NOT NULL AND translate(regexp_replace(r.ph_in, '[[:space:]]', '', 'g'), '()[]-', '') ~ '^\+[1-9][0-9]{6,14}$'
                THEN translate(regexp_replace(r.ph_in, '[[:space:]]', '', 'g'), '()[]-', '') END AS ph
      FROM raw r
  ),
  ident AS (
    SELECT n.*,
           CASE WHEN n.em_in IS NOT NULL THEN CASE WHEN n.em IS NOT NULL THEN 'e:' || n.em END
                WHEN n.ph_in IS NOT NULL THEN CASE WHEN n.ph IS NOT NULL THEN 'p:' || n.ph END
           END AS idk
      FROM norm n
  ),
  ranked AS (
    SELECT i.*, CASE WHEN i.idk IS NULL THEN 0 ELSE row_number() OVER (PARTITION BY i.idk ORDER BY i.rn) END AS dup_rank
      FROM ident i
  ),
  people AS MATERIALIZED (
    SELECT x.person_key AS pk, lower(btrim(x.email)) AS pem, x.phone_e164 AS pph,
           COALESCE(x.is_internal, false) AS pint, x.marketing_consent = 'unsubscribed' AS punsub
      FROM public.admin_people_journey_rows() x
  ),
  by_email AS (
    SELECT DISTINCT ON (p.pem) p.pem, p.pk, p.pint, p.punsub FROM people p WHERE p.pem IS NOT NULL ORDER BY p.pem, p.pk
  ),
  by_phone AS (
    SELECT p.pph, min(p.pk) AS pk, count(*) AS n, min(p.pem) AS pem, bool_or(p.pint) AS pint, bool_or(p.punsub) AS punsub
      FROM people p WHERE p.pph IS NOT NULL GROUP BY p.pph
  )
  SELECT rk.rn, rk.em_in, rk.ph_in, rk.fn_in, rk.ln_in, rk.bz_in,
         CASE WHEN rk.idk IS NULL THEN 'invalid'
              WHEN rk.dup_rank > 1 THEN 'duplicate'
              WHEN rk.em IS NOT NULL AND rk.em_in IS NOT NULL THEN CASE WHEN be.pk IS NOT NULL THEN 'matched' ELSE 'not_found' END
              ELSE CASE WHEN bp.pk IS NOT NULL AND bp.n = 1 THEN 'matched' ELSE 'not_found' END
         END,
         CASE WHEN rk.idk IS NULL OR rk.dup_rank > 1 THEN NULL
              WHEN rk.em_in IS NOT NULL THEN be.pk
              WHEN bp.n = 1 THEN bp.pk END,
         CASE WHEN rk.idk IS NULL OR rk.dup_rank > 1 THEN NULL
              WHEN rk.em_in IS NOT NULL THEN be.pem
              WHEN bp.n = 1 THEN bp.pem END,
         COALESCE(CASE WHEN rk.em_in IS NOT NULL THEN be.pint WHEN bp.n = 1 THEN bp.pint END, false),
         COALESCE(CASE WHEN rk.em_in IS NOT NULL THEN be.punsub WHEN bp.n = 1 THEN bp.punsub END, false)
    FROM ranked rk
    LEFT JOIN by_email be ON rk.em_in IS NOT NULL AND be.pem = rk.em
    LEFT JOIN by_phone bp ON rk.em_in IS NULL AND bp.pph = rk.ph
   ORDER BY rk.rn;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_match(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- The matched rows of one call live here for the rest of the transaction.
CREATE FUNCTION public.admin_audience_list_tmp() RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF to_regclass('pg_temp.tmp_4959_list_rows') IS NULL THEN
    CREATE TEMP TABLE tmp_4959_list_rows (row_no integer, input_email text, input_phone text, input_first_name text,
      input_last_name text, input_business text, status text, person_key text, matched_email text,
      matched_internal boolean, matched_unsub boolean) ON COMMIT DROP;
  END IF;
  TRUNCATE tmp_4959_list_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_tmp() FROM PUBLIC, anon, authenticated, service_role;

--------------------------------------------------------------------------------
-- 6. The upload review: who gets the email, who is new, who is left out and why, and what happens to cards.
--    Reads pg_temp.tmp_4959_list_rows. Each row lands in one bucket, in the order the send applies its rules.
--------------------------------------------------------------------------------
CREATE FUNCTION public.admin_audience_list_review(p_pipeline text, p_label text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE v_out jsonb;
BEGIN
  WITH blocked AS MATERIALIZED (SELECT b.email, b.reason FROM public.admin_email_blocked_core() b),
  supp AS MATERIALIZED (
    SELECT lower(btrim(c.contact)) AS email FROM public.channel_suppressions c
     WHERE c.channel = 'email' AND c.scope IN ('marketing', 'all') AND c.contact IS NOT NULL
    UNION
    SELECT lower(btrim(u.contact_email)) FROM public.marketing_unsubscribes u WHERE u.contact_email IS NOT NULL
  ),
  r AS (
    SELECT t.*,
           CASE WHEN t.status = 'matched' THEN lower(btrim(t.matched_email))
                WHEN t.status = 'not_found' AND t.input_email IS NOT NULL THEN lower(btrim(t.input_email)) END AS em,
           CASE WHEN t.input_phone IS NOT NULL
                     AND translate(regexp_replace(t.input_phone, '[[:space:]]', '', 'g'), '()[]-', '') ~ '^\+[1-9][0-9]{6,14}$'
                THEN translate(regexp_replace(t.input_phone, '[[:space:]]', '', 'g'), '()[]-', '') END AS ph
      FROM tmp_4959_list_rows t
  ),
  b AS (
    SELECT r.*,
      CASE WHEN r.status = 'invalid' THEN 'invalid'
           WHEN r.status = 'duplicate' THEN 'duplicate'
           WHEN r.em IS NULL THEN 'phone_only'
           WHEN (r.status = 'matched' AND r.matched_internal)
             OR (r.status = 'not_found' AND COALESCE(public.inbound_lead_is_test(r.em,
                   NULLIF(btrim(concat_ws(' ', r.input_first_name, r.input_last_name)), '')), false)) THEN 'staff_test'
           WHEN r.matched_unsub OR EXISTS (SELECT 1 FROM supp s WHERE s.email = r.em) THEN 'unsubscribed'
           WHEN EXISTS (SELECT 1 FROM blocked k WHERE k.email = r.em AND k.reason IN ('do_not_contact', 'warm_intro_only')) THEN 'contact_rule'
           WHEN EXISTS (SELECT 1 FROM blocked k WHERE k.email = r.em AND k.reason IN ('bounced', 'complained')) THEN 'bounced'
           WHEN r.status = 'matched' THEN 'already'
           ELSE 'new' END AS bucket,
      -- An exact email or phone on a live card in the pipeline (the real add also follows national phone forms).
      EXISTS (SELECT 1 FROM public.crm_record_identifiers i JOIN public.crm_records c ON c.id = i.record_id
               WHERE ((i.kind = 'email' AND r.em IS NOT NULL AND i.value_key = r.em)
                      OR (i.kind = 'phone' AND r.ph IS NOT NULL AND i.value_key = r.ph))
                 AND c.deleted_at IS NULL AND c.merged_into_id IS NULL AND c.archived_at IS NULL
                 AND (c.pipeline = p_pipeline
                      OR EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = c.id AND x.pipeline = p_pipeline)))
        AS has_card
      FROM r
  ),
  c AS (
    SELECT
      count(*) AS total,
      count(*) FILTER (WHERE bucket = 'already') AS already,
      -- Of those already in People, how many have a card that gets a note (the review says exactly this).
      count(*) FILTER (WHERE bucket = 'already' AND has_card) AS already_card,
      count(*) FILTER (WHERE bucket = 'new') AS fresh,
      count(*) FILTER (WHERE bucket = 'unsubscribed') AS unsubscribed,
      count(*) FILTER (WHERE bucket = 'contact_rule') AS contact_rule,
      count(*) FILTER (WHERE bucket = 'bounced') AS bounced,
      count(*) FILTER (WHERE bucket = 'invalid') AS invalid,
      count(*) FILTER (WHERE bucket = 'duplicate') AS duplicate,
      count(*) FILTER (WHERE bucket = 'phone_only') AS phone_only,
      count(*) FILTER (WHERE bucket = 'staff_test') AS staff_test,
      count(*) FILTER (WHERE status = 'not_found' AND em IS NOT NULL) AS people_added,
      count(*) FILTER (WHERE status = 'not_found' AND em IS NOT NULL AND bucket <> 'staff_test' AND NOT has_card) AS cards_wanted,
      count(*) FILTER (WHERE (status = 'matched' OR (status = 'not_found' AND em IS NOT NULL)) AND bucket <> 'staff_test' AND has_card) AS cards_noted,
      count(*) FILTER (WHERE status = 'matched' AND em IS NULL) AS matched_no_email
    FROM b
  )
  SELECT jsonb_build_object(
    'rows_total', c.total,
    'gets_email', c.already + c.fresh,
    'already_in_people', c.already,
    'already_card_noted', c.already_card,
    'new_people', c.fresh,
    'people_added', c.people_added,
    'left_out', jsonb_build_object('unsubscribed', c.unsubscribed, 'contact_rule', c.contact_rule, 'bounced', c.bounced,
                                   'invalid', c.invalid, 'duplicate', c.duplicate, 'phone_only', c.phone_only,
                                   'staff_test', c.staff_test),
    'cards', jsonb_build_object('made', LEAST(c.cards_wanted, 2000), 'over_cap', GREATEST(c.cards_wanted - 2000, 0),
                                'noted', c.cards_noted, 'cap', 2000),
    'pipeline', p_pipeline, 'lead_label', p_label)
    INTO v_out FROM c;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_review(text, text) FROM PUBLIC, anon, authenticated, service_role;

--------------------------------------------------------------------------------
-- 7. Lists as JSON (+ who they are, pipeline, card owner, people added, rows still to add).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_audience_list_json(l public.admin_audience_lists) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', l.id, 'name', l.name, 'source', l.source, 'file_name', l.file_name, 'revision', l.revision,
    'built_at', l.built_at, 'built_by', l.built_by, 'built_by_name', public.ops_name(l.built_by),
    'rows_total', l.rows_total, 'matched', l.matched, 'not_found', l.not_found, 'invalid', l.invalid,
    'duplicate', l.duplicate, 'archived_at', l.archived_at,
    'added', l.added, 'lead_label', l.lead_label, 'crm_pipeline', l.crm_pipeline, 'card_owner', l.card_owner,
    'card_owner_name', public.ops_name(l.card_owner),
    'to_add', (SELECT count(*) FROM public.admin_audience_list_members m
                WHERE m.list_id = l.id AND m.revision = l.revision AND m.card_action IS NULL))
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_json(public.admin_audience_lists) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 8. Build: a dry run returns the review; a real build saves the list and its rows. People and cards are then added
--    in batches by admin_audience_list_add_people.
--------------------------------------------------------------------------------
DROP FUNCTION public.admin_audience_list_build(uuid, text, text, text, jsonb, boolean);
CREATE FUNCTION public.admin_audience_list_build(p_list_id uuid, p_name text, p_source text, p_file_name text,
                                                 p_rows jsonb, p_dry_run boolean DEFAULT true,
                                                 p_lead_label text DEFAULT 'host', p_pipeline text DEFAULT 'hosts')
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_file text := NULLIF(left(btrim(COALESCE(p_file_name, '')), 200), '');
  v_label text := COALESCE(NULLIF(btrim(p_lead_label), ''), 'host');
  v_pipe text := COALESCE(NULLIF(btrim(p_pipeline), ''), 'hosts');
  v_list public.admin_audience_lists;
  v_rev integer := 1;
  v_counts record;
  v_sample jsonb;
  v_review jsonb;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('paste', 'csv') THEN RAISE EXCEPTION 'list_source_invalid' USING ERRCODE = '22023'; END IF;
  IF v_label NOT IN ('host', 'creator', 'local', 'explorer') THEN RAISE EXCEPTION 'list_label_invalid' USING ERRCODE = '22023'; END IF;
  IF v_pipe NOT IN ('hosts', 'creators') THEN RAISE EXCEPTION 'list_pipeline_invalid' USING ERRCODE = '22023'; END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RAISE EXCEPTION 'list_rows_invalid' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'list_empty' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(p_rows) > (CASE WHEN p_source = 'paste' THEN 5000 ELSE 10000 END) THEN
    RAISE EXCEPTION 'list_too_large' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x) <> 'object') THEN
    RAISE EXCEPTION 'list_rows_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(p_dry_run, true) AND char_length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'list_name_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM public.admin_audience_list_tmp();
  INSERT INTO tmp_4959_list_rows SELECT * FROM public.admin_audience_list_match(p_rows);
  SELECT count(*) AS total, count(*) FILTER (WHERE t.status = 'matched') AS matched,
         count(*) FILTER (WHERE t.status = 'not_found') AS not_found,
         count(*) FILTER (WHERE t.status = 'invalid') AS invalid,
         count(*) FILTER (WHERE t.status = 'duplicate') AS duplicate
    INTO v_counts FROM tmp_4959_list_rows t;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('row_no', s.row_no, 'email', s.input_email, 'phone', s.input_phone,
                                               'status', s.status) ORDER BY s.row_no), '[]'::jsonb)
    INTO v_sample
    FROM (SELECT * FROM tmp_4959_list_rows t WHERE t.status IN ('not_found', 'invalid') ORDER BY t.row_no LIMIT 50) s;
  v_review := public.admin_audience_list_review(v_pipe, v_label);

  IF NOT COALESCE(p_dry_run, true) THEN
    BEGIN
      IF p_list_id IS NULL THEN
        INSERT INTO public.admin_audience_lists (name, source, file_name, revision, built_at, built_by, rows_total, matched,
                                                 not_found, invalid, duplicate, created_by, lead_label, crm_pipeline, card_owner)
        VALUES (v_name, p_source, v_file, 1, now(), v_actor, v_counts.total, v_counts.matched, v_counts.not_found,
                v_counts.invalid, v_counts.duplicate, v_actor, v_label, v_pipe, v_actor)
        RETURNING * INTO v_list;
      ELSE
        SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
        IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
        UPDATE public.admin_audience_lists l
           SET name = v_name, source = p_source, file_name = v_file, revision = l.revision + 1, built_at = now(),
               built_by = v_actor, rows_total = v_counts.total, matched = v_counts.matched,
               not_found = v_counts.not_found, invalid = v_counts.invalid, duplicate = v_counts.duplicate,
               lead_label = v_label, crm_pipeline = v_pipe, card_owner = v_actor
         WHERE l.id = p_list_id
        RETURNING * INTO v_list;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
    END;
    v_rev := v_list.revision;
    INSERT INTO public.admin_audience_list_members (list_id, revision, row_no, input_email, input_phone, input_first_name,
                                                    input_last_name, input_business, status, person_key, matched_email,
                                                    card_action)
    SELECT v_list.id, v_rev, t.row_no, t.input_email, t.input_phone, t.input_first_name, t.input_last_name,
           t.input_business, t.status, t.person_key, t.matched_email,
           -- Only matched rows and valid unmatched emails have something to add; the rest are done.
           CASE WHEN t.status = 'matched' OR (t.status = 'not_found' AND t.input_email IS NOT NULL) THEN NULL ELSE 'none' END
      FROM tmp_4959_list_rows t;
    PERFORM public.admin_audience_audit(v_actor, 'email_list_build', 'email_list', v_list.id,
      jsonb_build_object('revision', v_rev, 'source', p_source, 'rows', v_counts.total, 'matched', v_counts.matched,
                         'lead_label', v_label, 'pipeline', v_pipe));
  END IF;

  RETURN jsonb_build_object(
    'dry_run', COALESCE(p_dry_run, true),
    'list', CASE WHEN v_list.id IS NULL THEN NULL ELSE public.admin_audience_list_json(v_list) END,
    'rows_total', v_counts.total, 'matched', v_counts.matched, 'not_found', v_counts.not_found,
    'invalid', v_counts.invalid, 'duplicate', v_counts.duplicate, 'unmatched_rows', v_sample,
    'review', v_review);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_build(uuid, text, text, text, jsonb, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_build(uuid, text, text, text, jsonb, boolean, text, text) TO authenticated;

-- Rebuild: the same input rows of the current revision, matched against People today, saved as the next revision.
-- Body from 20290304004959, with the file's last name and business kept and the new rows queued for adding.
CREATE OR REPLACE FUNCTION public.admin_audience_list_rebuild(p_list_id uuid, p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_list public.admin_audience_lists;
  v_rows jsonb;
  v_counts record;
  v_added integer;
  v_removed integer;
BEGIN
  SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_list.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
      DETAIL = jsonb_build_object('revision', v_list.revision, 'updated_by', v_list.built_by,
                                  'updated_by_name', public.ops_name(v_list.built_by), 'updated_at', v_list.built_at)::text;
  END IF;
  IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('email', m.input_email, 'phone', m.input_phone,
                                               'first_name', m.input_first_name, 'last_name', m.input_last_name,
                                               'business', m.input_business) ORDER BY m.row_no), '[]'::jsonb)
    INTO v_rows
    FROM public.admin_audience_list_members m WHERE m.list_id = p_list_id AND m.revision = v_list.revision;

  PERFORM public.admin_audience_list_tmp();
  INSERT INTO tmp_4959_list_rows SELECT * FROM public.admin_audience_list_match(v_rows);
  SELECT count(*) AS total, count(*) FILTER (WHERE t.status = 'matched') AS matched,
         count(*) FILTER (WHERE t.status = 'not_found') AS not_found,
         count(*) FILTER (WHERE t.status = 'invalid') AS invalid,
         count(*) FILTER (WHERE t.status = 'duplicate') AS duplicate
    INTO v_counts FROM tmp_4959_list_rows t;
  SELECT count(DISTINCT t.person_key) INTO v_added FROM tmp_4959_list_rows t
   WHERE t.status = 'matched' AND NOT EXISTS (
     SELECT 1 FROM public.admin_audience_list_members m
      WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched' AND m.person_key = t.person_key);
  SELECT count(DISTINCT m.person_key) INTO v_removed FROM public.admin_audience_list_members m
   WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched'
     AND NOT EXISTS (SELECT 1 FROM tmp_4959_list_rows t WHERE t.status = 'matched' AND t.person_key = m.person_key);

  UPDATE public.admin_audience_lists l
     SET revision = l.revision + 1, built_at = now(), built_by = v_actor, rows_total = v_counts.total,
         matched = v_counts.matched, not_found = v_counts.not_found, invalid = v_counts.invalid,
         duplicate = v_counts.duplicate
   WHERE l.id = p_list_id
  RETURNING * INTO v_list;
  INSERT INTO public.admin_audience_list_members (list_id, revision, row_no, input_email, input_phone, input_first_name,
                                                  input_last_name, input_business, status, person_key, matched_email,
                                                  card_action)
  SELECT v_list.id, v_list.revision, t.row_no, t.input_email, t.input_phone, t.input_first_name, t.input_last_name,
         t.input_business, t.status, t.person_key, t.matched_email,
         CASE WHEN t.status = 'matched' OR (t.status = 'not_found' AND t.input_email IS NOT NULL) THEN NULL ELSE 'none' END
    FROM tmp_4959_list_rows t;
  PERFORM public.admin_audience_audit(v_actor, 'email_list_rebuild', 'email_list', v_list.id,
    jsonb_build_object('revision', v_list.revision, 'matched', v_counts.matched, 'added', v_added, 'removed', v_removed));
  RETURN jsonb_build_object('list', public.admin_audience_list_json(v_list), 'rows_total', v_counts.total,
                            'matched', v_counts.matched, 'not_found', v_counts.not_found, 'invalid', v_counts.invalid,
                            'duplicate', v_counts.duplicate, 'added', v_added, 'removed', v_removed);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_audience_list_rows(p_list_id uuid, p_status text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rev integer;
BEGIN
  PERFORM public.admin_audience_admin_actor();
  IF p_status IS NULL OR p_status NOT IN ('matched', 'not_found', 'invalid', 'duplicate') THEN
    RAISE EXCEPTION 'list_status_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT l.revision INTO v_rev FROM public.admin_audience_lists l WHERE l.id = p_list_id;
  IF v_rev IS NULL THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('revision', v_rev, 'rows', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('row_no', s.row_no, 'email', s.input_email, 'phone', s.input_phone,
                                        'first_name', s.input_first_name, 'last_name', s.input_last_name,
                                        'business', s.input_business, 'status', s.status,
                                        'added_to_people', s.added_to_people, 'card_action', s.card_action) ORDER BY s.row_no)
      FROM (SELECT * FROM public.admin_audience_list_members m
             WHERE m.list_id = p_list_id AND m.revision = v_rev AND m.status = p_status
             ORDER BY m.row_no LIMIT 200) s), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_rows(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_rows(uuid, text) TO authenticated;

--------------------------------------------------------------------------------
-- 9. One list row into People and the pipeline (the forms_route_submission pattern, through card_links).
--------------------------------------------------------------------------------
-- A note on a card, once per list (a rebuild never repeats it).
CREATE FUNCTION public.admin_list_card_note(p_record uuid, p_pipeline text, p_actor text, p_body text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = p_record AND a.via = 'email-list' AND a.body = p_body) THEN
    RETURN false;
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', p_actor, 'email-list', left(p_body, 4000), clock_timestamp(), clock_timestamp(), p_pipeline);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_list_card_note(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Returns what it did (the row's card_action). Invariant I-4959-ONE-CARD-PER-PERSON: a card is made only when no
-- live card in the pipeline holds the row's email or phone (card_link_resolve), and a rebuild never makes another.
CREATE FUNCTION public.admin_list_route_to_crm(p_member uuid, p_actor text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  m public.admin_audience_list_members; l public.admin_audience_lists;
  v_pipe text; v_label text; v_em text; v_ph text; v_name text; v_biz text; v_idents jsonb := '[]'::jsonb;
  v_hits uuid[]; v_res jsonb; v_rec uuid; v_card public.crm_records; v_lead uuid; v_made jsonb; v_fields jsonb;
  v_prev text; v_action text; v_note text; v_made_n integer; v_owner text;
BEGIN
  SELECT * INTO m FROM public.admin_audience_list_members x WHERE x.id = p_member FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_row_not_found' USING ERRCODE = 'P0002'; END IF;
  IF m.card_action IS NOT NULL THEN RETURN m.card_action; END IF;
  SELECT * INTO l FROM public.admin_audience_lists x WHERE x.id = m.list_id;
  v_pipe := COALESCE(l.crm_pipeline, 'hosts');
  v_label := COALESCE(l.lead_label, 'host');
  v_em := CASE WHEN m.input_email IS NOT NULL THEN lower(btrim(m.input_email)) END;
  v_ph := NULLIF(translate(regexp_replace(COALESCE(m.input_phone, ''), '[[:space:]]', '', 'g'), '()[]-', ''), '');
  IF v_ph IS NOT NULL AND v_ph !~ '^\+[1-9][0-9]{6,14}$' THEN v_ph := NULL; END IF;
  v_name := NULLIF(btrim(concat_ws(' ', NULLIF(btrim(m.input_first_name), ''), NULLIF(btrim(m.input_last_name), ''))), '');
  v_biz := NULLIF(btrim(COALESCE(m.input_business, '')), '');
  v_note := format('On the list "%s", uploaded by %s on %s.', l.name, COALESCE(public.ops_name(l.built_by), l.built_by),
                   to_char(l.built_at AT TIME ZONE 'UTC', 'DD Mon YYYY'));

  -- Already in People: a note on the one card that holds their email or phone; never a card.
  IF m.status = 'matched' THEN
    IF v_em IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'email', 'value_key', v_em); END IF;
    IF v_ph IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value_key', public.crm_ident_key('phone', v_ph)); END IF;
    SELECT COALESCE(array_agg(DISTINCT h.record_id), '{}') INTO v_hits FROM public.card_link_hits(ARRAY[v_pipe], v_idents) h;
    v_action := 'none';
    IF cardinality(v_hits) = 1 THEN
      PERFORM public.admin_list_card_note(v_hits[1], v_pipe, p_actor, v_note);
      v_action := 'noted';
    END IF;
    UPDATE public.admin_audience_list_members x SET card_action = v_action WHERE x.id = m.id;
    RETURN v_action;
  END IF;
  IF m.status <> 'not_found' OR v_em IS NULL THEN
    UPDATE public.admin_audience_list_members x SET card_action = 'none' WHERE x.id = m.id;
    RETURN 'none';
  END IF;

  -- A rebuild of the same list: this person was already added from it.
  SELECT ld.id INTO v_lead FROM public.leads ld WHERE ld.email_key = v_em;
  IF v_lead IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.lead_events e JOIN public.admin_audience_list_members o ON o.id = e.source_id
        WHERE e.lead_id = v_lead AND e.source_table = 'admin_audience_list_members' AND o.list_id = m.list_id) THEN
    UPDATE public.admin_audience_list_members x
       SET status = 'matched', person_key = 'e:' || v_em, matched_email = v_em, card_action = 'none'
     WHERE x.id = m.id;
    RETURN 'none';
  END IF;

  -- A new person. The row is the source of their lead event and of their card link.
  UPDATE public.admin_audience_list_members x
     SET status = 'matched', person_key = 'e:' || v_em, matched_email = v_em, added_to_people = true
   WHERE x.id = m.id;
  v_res := public.card_link_resolve('admin_audience_list_members', m.id);
  IF v_res IS NULL THEN RAISE EXCEPTION 'list_row_unresolved' USING ERRCODE = 'P0001'; END IF;
  -- No name in the file: the name on the host card they matched (when it names a person).
  IF v_name IS NULL AND v_res->>'state' = 'on_card' THEN
    SELECT * INTO v_card FROM public.crm_records c WHERE c.id = (v_res->>'record_id')::uuid;
    IF v_card.person_known IS NOT FALSE THEN v_name := NULLIF(btrim(v_card.name), ''); END IF;
  END IF;
  PERFORM public.lead_upsert_event(jsonb_build_object(
    'source', 'admin_list', 'source_table', 'admin_audience_list_members', 'source_id', m.id, 'email', v_em,
    'label', v_label, 'marketing_consent', false,
    'is_test', COALESCE(public.inbound_lead_is_test(v_em, v_name), false),
    'occurred_at', l.built_at,
    'summary', jsonb_build_object('name', left(v_name, 120), 'business', v_biz, 'list_id', l.id, 'list_name', l.name,
                                  'uploaded_by', l.built_by)));

  IF v_res->>'state' IN ('on_card', 'two_match', 'test') THEN
    PERFORM public.card_link_write('admin_audience_list_members', m.id, v_res, false, p_actor, 'maker');
    v_action := CASE v_res->>'state' WHEN 'on_card' THEN 'linked' ELSE v_res->>'state' END;
    IF v_action = 'linked' THEN
      PERFORM public.admin_list_card_note((v_res->>'record_id')::uuid, v_pipe, p_actor, v_note);
    END IF;
  ELSE
    SELECT count(*) INTO v_made_n FROM public.admin_audience_list_members x
     WHERE x.list_id = m.list_id AND x.revision = m.revision AND x.card_action = 'made';
    IF v_made_n >= 2000 THEN
      PERFORM public.card_link_write('admin_audience_list_members', m.id, v_res, false, p_actor, 'maker');
      v_action := 'over_cap';
    ELSE
      v_owner := lower(btrim(COALESCE(l.card_owner, l.built_by)));
      IF NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN v_owner := NULL; END IF;
      v_idents := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', v_em));
      IF v_ph IS NOT NULL THEN v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', v_ph); END IF;
      v_fields := jsonb_strip_nulls(jsonb_build_object(
        'name', left(COALESCE(v_name, CASE WHEN v_pipe = 'hosts' THEN v_biz END, v_em), 160),
        'contact', v_em, 'channel', 'email', 'source', 'outreach',
        'icp', CASE v_pipe WHEN 'creators' THEN 'ugc_one_off' ELSE 'community_host' END,
        'business_name', CASE WHEN v_pipe = 'hosts' THEN v_biz END,
        'person_known', CASE WHEN v_pipe = 'hosts' AND v_biz IS NOT NULL AND v_name IS NULL THEN false END,
        'identifiers', v_idents,
        'owners', CASE WHEN v_owner IS NULL THEN NULL ELSE jsonb_build_array(v_owner) END));
      v_prev := COALESCE(current_setting('mingla.card_making', true), '');
      PERFORM set_config('mingla.card_making', 'admin_audience_list_members:' || m.id::text, true);
      v_made := public.crm_record_create_core(v_pipe, v_fields, p_actor, 'lead-match');
      IF v_made->>'status' = 'duplicate' AND v_made->>'reason' = 'name' THEN
        -- A name clash is a second person, never a match (I-4847-CARD-LINK-NO-NAME): a twin with the hidden mark.
        v_made := public.crm_record_create_core(v_pipe, v_fields || jsonb_build_object('name_twin', true), p_actor, 'lead-match');
      END IF;
      PERFORM set_config('mingla.card_making', v_prev, true);
      IF v_made->>'status' = 'duplicate' AND v_made->>'reason' = 'identifier' THEN
        -- A card took the email or phone meanwhile: link, never make.
        v_res := public.card_link_resolve('admin_audience_list_members', m.id);
        PERFORM public.card_link_write('admin_audience_list_members', m.id, v_res, false, p_actor, 'maker');
        v_action := CASE v_res->>'state' WHEN 'on_card' THEN 'linked' WHEN 'two_match' THEN 'two_match' ELSE 'none' END;
      ELSIF v_made->>'status' IS DISTINCT FROM 'created' THEN
        RAISE EXCEPTION 'list_card_not_made: %', COALESCE(v_made->>'status', 'no answer') USING ERRCODE = 'P0001';
      ELSE
        v_rec := (v_made->'record'->>'id')::uuid;
        UPDATE public.crm_records c
           SET source_detail = jsonb_build_object('entry_point', 'admin_list', 'list_id', l.id, 'list_name', l.name,
                                                  'member_id', m.id)
         WHERE c.id = v_rec AND c.source_detail IS NULL;
        PERFORM public.admin_list_card_note(v_rec, v_pipe, p_actor, v_note);
        PERFORM public.card_link_write('admin_audience_list_members', m.id,
          v_res || jsonb_build_object('state', 'on_card', 'record_id', v_rec, 'candidates', jsonb_build_array(v_rec),
                                      'matched_on', NULL), false, p_actor, 'made');
        v_action := 'made';
      END IF;
    END IF;
  END IF;
  UPDATE public.admin_audience_list_members x SET card_action = v_action WHERE x.id = m.id;
  UPDATE public.admin_audience_lists x SET added = x.added + 1 WHERE x.id = l.id;
  RETURN v_action;
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_list_route_to_crm(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- Add the rows still to add, a batch at a time (each call well inside the statement timeout). A row that fails is
-- marked failed with nothing half-written (its own subtransaction) and counted; the rest go on.
CREATE FUNCTION public.admin_audience_list_add_people(p_list_id uuid, p_revision integer, p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_list public.admin_audience_lists;
  v_id uuid; v_action text; v_n integer := 0;
  v_counts jsonb := jsonb_build_object('made', 0, 'linked', 0, 'noted', 0, 'none', 0, 'two_match', 0, 'test', 0,
                                       'over_cap', 0, 'failed', 0);
  v_fail text;
BEGIN
  SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_list.revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409',
      DETAIL = jsonb_build_object('revision', v_list.revision, 'updated_by', v_list.built_by,
                                  'updated_by_name', public.ops_name(v_list.built_by), 'updated_at', v_list.built_at)::text;
  END IF;
  IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
  FOR v_id IN
    SELECT m.id FROM public.admin_audience_list_members m
     WHERE m.list_id = p_list_id AND m.revision = p_revision AND m.card_action IS NULL
     ORDER BY m.row_no
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 250)
  LOOP
    -- Stay well inside the 8 s statement timeout; the sheet calls again for the rest.
    EXIT WHEN clock_timestamp() - statement_timestamp() > interval '4 seconds';
    BEGIN
      v_action := public.admin_list_route_to_crm(v_id, v_actor);
    EXCEPTION WHEN OTHERS THEN
      v_fail := COALESCE(v_fail, SQLERRM);
      UPDATE public.admin_audience_list_members x SET card_action = 'failed' WHERE x.id = v_id;
      v_action := 'failed';
      RAISE WARNING '[admin_audience_list_add_people] list=% row=% sqlstate=%', p_list_id, v_id, SQLSTATE;
    END;
    v_counts := jsonb_set(v_counts, ARRAY[v_action], to_jsonb((v_counts->>v_action)::integer + 1));
    v_n := v_n + 1;
  END LOOP;
  UPDATE public.admin_audience_lists l
     SET matched = (SELECT count(*) FROM public.admin_audience_list_members m
                     WHERE m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'),
         not_found = (SELECT count(*) FROM public.admin_audience_list_members m
                       WHERE m.list_id = l.id AND m.revision = l.revision AND m.status = 'not_found')
   WHERE l.id = p_list_id
  RETURNING * INTO v_list;
  IF v_n > 0 THEN
    PERFORM public.admin_audience_audit(v_actor, 'email_list_add_people', 'email_list', v_list.id,
      jsonb_build_object('revision', v_list.revision, 'rows', v_n) || v_counts);
  END IF;
  RETURN jsonb_build_object('list', public.admin_audience_list_json(v_list), 'done', v_n, 'counts', v_counts,
    'remaining', (SELECT count(*) FROM public.admin_audience_list_members m
                   WHERE m.list_id = p_list_id AND m.revision = p_revision AND m.card_action IS NULL),
    'failed_total', (SELECT count(*) FROM public.admin_audience_list_members m
                      WHERE m.list_id = p_list_id AND m.revision = p_revision AND m.card_action = 'failed'),
    'first_error', v_fail);
END;
$fn$;
COMMENT ON FUNCTION public.admin_audience_list_add_people(uuid, integer, integer) IS
  '#4959: adds a list''s new people (leads) and their cards in batches; call until remaining is 0. Full admins only.';
REVOKE ALL ON FUNCTION public.admin_audience_list_add_people(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_add_people(uuid, integer, integer) TO authenticated;

-- When the last batch is done: People (and so the list send, which reads the People rows) must see the new people
-- now, not at the next scheduled refresh. #4847 (20290312104847) serves the People rows from a cache refreshed every
-- minute; this refreshes it once, as its own call (its own statement time). Before that cache exists the People rows
-- are read live and there is nothing to do.
CREATE FUNCTION public.admin_audience_list_finish(p_list_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_out jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_audience_lists l WHERE l.id = p_list_id) THEN
    RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF to_regprocedure('public.admin_people_cache_refresh()') IS NULL THEN
    RETURN jsonb_build_object('refreshed', true, 'reason', 'live');
  END IF;
  EXECUTE 'SELECT public.admin_people_cache_refresh()' INTO v_out;
  RETURN COALESCE(v_out, '{}'::jsonb) || jsonb_build_object('by', v_actor);
END;
$fn$;
COMMENT ON FUNCTION public.admin_audience_list_finish(uuid) IS
  '#4959: after a list''s people are added, refresh the People rows once so the list send reaches them straight away. Full admins only.';
REVOKE ALL ON FUNCTION public.admin_audience_list_finish(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_finish(uuid) TO authenticated;

--------------------------------------------------------------------------------
-- 10. Resolve: the 20290302004959 body, plus from_list (the person is on an included list, so the send skips the
--     marketing-agreement check; I-4959-LIST-REACHES-EVERYONE). Blocks still apply at the edge
--     (I-4959-LIST-STILL-BLOCKED).
--------------------------------------------------------------------------------
DROP FUNCTION public.admin_audience_resolve(jsonb, text[]);
CREATE FUNCTION public.admin_audience_resolve(p_def jsonb, p_emails text[] DEFAULT NULL)
RETURNS TABLE (
  person_key text, user_id uuid, email text, name text, first_name text, display_name text,
  username text, phone_e164 text, segment text, app_status text, is_internal boolean,
  has_explorer boolean, is_ticket_holder boolean, in_ticket_buyer_segment boolean,
  tickets_count integer, orders_count integer, spent jsonb, last_spent_cents bigint,
  last_currency text, first_purchase_at timestamptz, last_purchase_at timestamptz,
  last_event_city text, event_cities text[], country text, marketing_consent text,
  brand_ids uuid[], brands jsonb, created_at timestamptz, preferred_language text,
  has_completed_onboarding boolean, email_verified boolean, active boolean, is_beta_tester boolean,
  is_host_contact boolean, host_brand_ids uuid[], host_brands jsonb, host_city text,
  host_contact_added_at timestamptz, consent_basis text,
  joined_at timestamptz, person_kind text, explorer_stage text, explorer_stopped_step smallint,
  explorer_stopped_step_key text, host_checklist jsonb, host_next_step text,
  brand_setup_furthest_step smallint, brand_setup_furthest_step_key text, source text,
  source_confidence text, source_detail text, signup_surface text, sign_in_method text, city text,
  city_source text, country_source text, last_active_at timestamptz, activity_status text,
  rsvp_count integer, experience_count integer, ticket_count integer, saves_count integer,
  friends_count integer, brand_count integer, first_brand_at timestamptz, published_count integer,
  bank_connected boolean, payout_countries text[], first_sale_at timestamptz, emails_ok boolean,
  goal_reached boolean, from_list boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
DECLARE
  v_def jsonb;
  v_has_lists boolean;
  v_users uuid[] := '{}'::uuid[];
  v_emails text[] := '{}'::text[];
  v_only text[];
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  v_def := public.admin_audience_expanded_check(p_def);
  v_has_lists := jsonb_array_length(v_def -> 'lists') > 0;
  IF public.admin_audience_uses_upcoming(v_def) THEN
    SELECT u.users, u.emails INTO v_users, v_emails FROM public.admin_audience_upcoming() u;
  END IF;
  IF p_emails IS NOT NULL THEN
    IF cardinality(p_emails) > 1000 THEN RAISE EXCEPTION 'audience_definition_invalid:emails'; END IF;
    SELECT COALESCE(array_agg(DISTINCT lower(btrim(e))), '{}'::text[]) INTO v_only FROM unnest(p_emails) e;
  END IF;
  RETURN QUERY
  WITH j AS MATERIALIZED (
    SELECT x AS r, x.person_key AS pk, lower(btrim(x.email)) AS em FROM public.admin_people_journey_rows() x
  ),
  inc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  inc_keys AS (
    SELECT i.mk AS pk FROM inc i WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = i.mk)
    UNION
    SELECT j.pk FROM inc i JOIN j ON j.em = i.me
     WHERE i.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = i.mk)
  ),
  exc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'exclude_lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  exc_keys AS (
    SELECT e.mk AS pk FROM exc e WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = e.mk)
    UNION
    SELECT j.pk FROM exc e JOIN j ON j.em = e.me
     WHERE e.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = e.mk)
  ),
  picked AS (
    SELECT DISTINCT ON (j.pk) j.r, j.pk
      FROM j
     WHERE (NOT v_has_lists OR EXISTS (SELECT 1 FROM inc_keys k WHERE k.pk = j.pk))
       AND NOT EXISTS (SELECT 1 FROM exc_keys k WHERE k.pk = j.pk)
       AND (v_only IS NULL OR j.em = ANY (v_only))
       AND public.admin_audience_row_ok(j.r, v_def -> 'rules', v_has_lists, v_users, v_emails)
     ORDER BY j.pk
  )
  SELECT (p.r).*, public.admin_audience_row_goal(p.r, v_def -> 'goal', v_users, v_emails), v_has_lists
    FROM picked p
   ORDER BY p.pk;
END;
$$;
COMMENT ON FUNCTION public.admin_audience_resolve(jsonb, text[]) IS
  '#4959: the People rows an expanded audience definition reaches (lists, exclude lists, rules), flagged goal_reached and from_list (on an included list). Service role only.';
REVOKE ALL ON FUNCTION public.admin_audience_resolve(jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_resolve(jsonb, text[]) TO service_role;

COMMIT;
