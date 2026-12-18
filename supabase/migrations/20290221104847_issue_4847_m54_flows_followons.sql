-- issue #4847 M54 (20290221104847_issue_4847_m54_flows_followons.sql), Flows build stage S4b: the server side of
-- the S4 review's answers 1 to 5 and the three items S3's website renderer waits on (6 to 8).
--
--   1. Book it for them. flows_staff_book_prepare(card) reads, AS the signed-in staff member (crm_ctx: the CRM area),
--      the card's name, email, phone, business, booking host type and the lead's time zone, or refuses (Do not
--      contact, no email, not a Hosts card, gone). growth-tools-book makes the calendar event and booking row, then
--      flows_staff_book_link(card, booking) links it AS that staff member: crm_record_demos (link_source 'picked',
--      linked_by = the staff member, linked_via 'staff_book'), so M43 moves the card to Demo booked on the linked-demo
--      proof (I-CRM-STAGE-PROOF-FOR-EVERY-WRITER is untouched: the move goes through crm_engine_book_move), a History
--      note "Demo booked by <staff> for <lead>" and an audit row with the staff member as actor. No ad event (source
--      'staff'; the edge function never sends one).
--   2. Question sets. flows_question_set_copy(pipeline, from, name, reason, draft?) saves a set as a copy under a new
--      name (a new host type with the copied questions, through crm_icp_add and grading_rubric_save, so the same
--      checks, events and audit rows apply). flows_question_set_reach(rubric) counts the cards and flows that use it.
--   3. flows_first_sale_by_grade(flow, days): responses with a card, by the grade at response time, and how many of
--      those cards reached First sale or later. Read only.
--   4. flows_will_it_send(): Meta (pixel id present; CAPI token configured = Meta accepted a server event in 30 days;
--      yes/no only, never a value or a name),
--      HostQualifiedLead (Off until ops_settings.outreach_runner.on), TikTok and Reddit "not set up". Read only.
--   5. admin_flow_save_draft (copied from M52): a draft save (autosave) takes no reason and writes no audit row. A save
--      that gives a reason (Restore as draft) is still checked and audited; Publish and Save for all (grading_rubric_save)
--      still take a reason and audit.
--   6. site_public_forms (copied from 20280712014452): a live flow carries `kind` and `flow`, the published version
--      projected by flows_public_definition: step fields, question wording and answer labels, page blocks, design and
--      entry-point versions. Never points, cut-offs, rules, Route paths or conditions, grades, grade actions or the
--      owner. A draft, paused or archived flow is not served (status 'live' only, as before).
--   7. flows_public_preview(form, token) / flows_public_not_you(form, token): the masked prefill for forms-submit
--      (service role). Nothing for an unknown, expired, used, revoked or other flow's token. "Not you?" revokes the
--      token, so flows_step never links the response to that card.
--   8. crm_icps.books_as: each host type's booking host type (one of the scheduler's eight). Set with
--      flows_host_type_books_as_set (reason, audit); read with flows_host_types_books_as. flows_booking_carry tells
--      growth-tools-book a booking is a flow booking (social optional) and its card's "Books as".
--   Also: book_call_leads social columns allow null (a flow or staff booking may have no social).
--
-- #3802 counts: unchanged. No crm_ function and no table is added; every new function is flows_*; crm_icps gains one
-- column. Replaced in place: admin_flow_save_draft, site_public_forms.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_flows_followons.implementor.pg17.test.sql):
-- Invariant I-4847-FLOW-PUBLIC-NO-SCORE (#4847): the public projection of a flow carries no points, cut-offs, rules, Route paths, conditions, grades or owner
-- Invariant I-4847-STAFF-BOOK-CRM-ONLY (#4847): only a CRM-area staff member can prepare or link a staff booking, and never for a Do not contact card
--
-- Probe (read-only, before apply): select count(*) from public.crm_icps;  -- any; the new column defaults to null
--
-- ROLLBACK (manual): DROP the flows_* functions added here; ALTER TABLE public.crm_icps DROP COLUMN books_as;
--   re-run admin_flow_save_draft from 20290219104847_issue_4847_m52_flows_server_rules.sql and site_public_forms from
--   20280712014452_issue_4452_site_pages.sql; book_call_leads social columns SET NOT NULL fails while a row has none.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 0. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_icps ADD COLUMN books_as text
  CHECK (books_as IS NULL OR books_as IN ('events','trips','experiences','restaurants','hotels','art','play','other'));
COMMENT ON COLUMN public.crm_icps.books_as IS
  '#4847 M54: the scheduler''s booking host type this host type books as (a flow booking carries it). Null: ask.';

ALTER TABLE public.book_call_leads ALTER COLUMN social_platform DROP NOT NULL,
                                   ALTER COLUMN social_url DROP NOT NULL;

-- ---------------------------------------------------------------------------
-- 1. Book it for them
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_staff_book_prepare(p_record_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; c public.crm_records; v_email text; v_phone text; v_tz text; v_icp text; s public.crm_record_identifiers;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record_id AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF c.contact_rule = 'do_not_contact' THEN RETURN jsonb_build_object('ok', false, 'error', 'do_not_contact'); END IF;
  IF c.pipeline <> 'hosts' AND NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines p WHERE p.record_id = c.id AND p.pipeline = 'hosts') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  SELECT i.value_key INTO v_email FROM public.crm_record_identifiers i
   WHERE i.record_id = c.id AND i.kind = 'email' ORDER BY i.created_at, i.id LIMIT 1;
  IF v_email IS NULL OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_email');
  END IF;
  SELECT i.value INTO v_phone FROM public.crm_record_identifiers i
   WHERE i.record_id = c.id AND i.kind = 'phone' ORDER BY i.created_at, i.id LIMIT 1;
  SELECT * INTO s FROM public.crm_record_identifiers i
   WHERE i.record_id = c.id AND i.kind = 'handle' AND i.platform IN ('instagram','tiktok','facebook','x','youtube','linkedin')
   ORDER BY i.created_at, i.id LIMIT 1;
  -- The lead's own time zone, when a booking of theirs said it.
  SELECT k.booker_time_zone INTO v_tz FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
   WHERE d.record_id = c.id AND k.booker_time_zone IS NOT NULL ORDER BY k.call_at DESC LIMIT 1;
  SELECT i.books_as INTO v_icp FROM public.crm_record_icps x JOIN public.crm_icps i ON i.pipeline = x.pipeline AND i.id = x.icp
   WHERE x.record_id = c.id AND x.pipeline = 'hosts' AND x.is_main;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'ok', true,
    -- M29: a host card's title is the person; the business is its brand, place or typed business (never the title).
    'name', CASE WHEN c.person_known IS FALSE THEN COALESCE(NULLIF(public.crm_4847_person_name(c.contact), ''), c.name) ELSE c.name END,
    'business', public.crm_4847_business_line(c.name, c.brand_id, c.place_id, c.business_name), 'email', v_email, 'phone', v_phone, 'icp', v_icp, 'time_zone', v_tz,
    'social_platform', s.platform, 'social_handle', s.value));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_staff_book_prepare(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_staff_book_prepare(uuid) TO authenticated, service_role;

CREATE FUNCTION public.flows_staff_book_link(p_record_id uuid, p_booking_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; c public.crm_records; k public.book_call_leads; v_staff text; v_lead text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record_id AND r.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF c.contact_rule = 'do_not_contact' THEN RAISE EXCEPTION 'do_not_contact' USING ERRCODE = '22023'; END IF;
  SELECT * INTO k FROM public.book_call_leads b WHERE b.booking_key = p_booking_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'booking_not_found' USING ERRCODE = 'P0002'; END IF;
  IF k.source IS DISTINCT FROM 'staff' THEN RAISE EXCEPTION 'not_a_staff_booking' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = k.id) THEN
    RETURN jsonb_build_object('linked', EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = k.id AND d.record_id = c.id),
                              'stage', (SELECT r.stage FROM public.crm_records r WHERE r.id = c.id));
  END IF;
  -- M43 (crm_engine_book_move) moves a card before Demo booked on this proof, with the staff member as the actor.
  INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by, linked_via)
  VALUES (k.id, c.id, 'picked', v.actor_email, 'staff_book');
  v_staff := COALESCE(public.ops_name(v.actor_email), v.actor_email);
  v_lead := c.name;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (c.id, 'note', v.actor_email, 'staff_book',
          left(format('Demo booked by %s for %s: %s UTC.', v_staff, v_lead, to_char(k.call_at AT TIME ZONE 'UTC', 'Dy DD Mon HH24:MI')), 4000),
          clock_timestamp(), clock_timestamp(), 'hosts');
  PERFORM public.crm_4847_audit(v.actor_email, 'flow.staff_book', 'crm_record', c.id::text,
    jsonb_build_object('booking_id', k.id, 'call_at', k.call_at), 'Booked a demo for the card');
  RETURN jsonb_build_object('linked', true, 'stage', (SELECT r.stage FROM public.crm_records r WHERE r.id = c.id));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_staff_book_link(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_staff_book_link(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Question sets: Save as a copy, and the reach of Save for all
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_question_set_copy(p_pipeline text, p_from_icp text, p_label text, p_reason text,
                                               p_draft jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_reason text := public.crm_4847_reason(p_reason); v_add jsonb; v_id text; v_rubric uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grading_rubrics r WHERE r.pipeline = p_pipeline AND r.icp = p_from_icp AND r.live_version_id IS NOT NULL) THEN
    RAISE EXCEPTION 'question_set_missing: There is no saved question set to copy.' USING ERRCODE = '22023';
  END IF;
  -- crm_icp_add checks the person (CRM area), the name and the reason, copies the saved set (crm_4847_icp_rubric_copy)
  -- and writes the event and audit rows.
  v_add := public.crm_icp_add(p_pipeline, p_label, NULL, p_from_icp, v_reason, false);
  v_id := v_add->>'id';
  UPDATE public.crm_icps i SET books_as = (SELECT f.books_as FROM public.crm_icps f WHERE f.pipeline = p_pipeline AND f.id = p_from_icp)
   WHERE i.pipeline = p_pipeline AND i.id = v_id;
  -- The editor's unsaved questions become the copy's first saved version (the source set is untouched).
  IF jsonb_typeof(p_draft) = 'object' AND jsonb_typeof(p_draft->'questions') = 'array' THEN
    PERFORM public.grading_rubric_save(p_pipeline, v_id, p_draft->'questions', p_draft->'cutoffs', p_draft->'rules',
                                       p_draft->'grade_actions', v_reason);
  END IF;
  SELECT r.id INTO v_rubric FROM public.grading_rubrics r WHERE r.pipeline = p_pipeline AND r.icp = v_id;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'icp', v_id, 'label', v_add->>'label', 'rubric_id', v_rubric);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_question_set_copy(text, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_question_set_copy(text, text, text, text, jsonb) TO authenticated, service_role;

CREATE FUNCTION public.flows_question_set_reach(p_pipeline text, p_icp text) RETURNS jsonb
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
                      WHERE v.id = f.live_version_id AND s->>'question_set_id' = rb.id::text));
  RETURN jsonb_build_object('cards', v_cards, 'flows', jsonb_array_length(v_flows), 'flow_list', v_flows);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_question_set_reach(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_question_set_reach(text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Results › First sale by grade
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_first_sale_by_grade(p_form uuid, p_days integer DEFAULT 90) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_days integer := LEAST(GREATEST(COALESCE(p_days, 90), 1), 730);
BEGIN
  PERFORM public.flows_read_gate();
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('grade', g.grade, 'responses', COALESCE(t.responses, 0),
                                                 'first_sale', COALESCE(t.first_sale, 0)) ORDER BY g.o), '[]'::jsonb)
      FROM (VALUES ('A', 1), ('B', 2), ('C', 3), ('none', 4)) g(grade, o)
      LEFT JOIN (
        SELECT COALESCE(s.flow_grade, 'none') AS grade, count(*) AS responses,
               count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM public.crm_record_pipelines p WHERE p.record_id = s.crm_record_id AND p.pipeline = 'hosts'
                    AND p.stage IN ('first_sale', 'selling'))) AS first_sale
          FROM public.form_submissions s JOIN public.crm_records c ON c.id = s.crm_record_id AND c.deleted_at IS NULL
         WHERE s.form_id = p_form AND NOT s.is_test AND s.created_at >= now() - make_interval(days => v_days)
         GROUP BY 1) t ON t.grade = g.grade);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_first_sale_by_grade(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_first_sale_by_grade(uuid, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Will it send? (Meta, TikTok, Reddit). Yes/no only: never a pixel id, a token or a token's name.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_will_it_send() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE m public.ad_connections; v_runner boolean;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT * INTO m FROM public.ad_connections c WHERE c.platform = 'meta' AND c.lane = 'consumer' LIMIT 1;
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_runner FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  RETURN jsonb_build_object(
    'meta', jsonb_build_object(
      'connected', m.id IS NOT NULL,
      'pixel', COALESCE(length(btrim(COALESCE(m.extra->>'dataset_id', m.extra->>'pixel_id'))) > 0, false),
      -- The token lives in the edge environment, which SQL cannot read; a server event Meta accepted in the last
      -- 30 days is the proof it is configured (yes/no only).
      'capi_token', EXISTS (SELECT 1 FROM public.ad_conversions x WHERE x.meta_capi_status = 'sent'
                             AND x.created_at >= now() - interval '30 days'),
      'qualified_lead_on', COALESCE(v_runner, false)),
    'tiktok', jsonb_build_object('set_up', false),
    'reddit', jsonb_build_object('set_up', false));
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_will_it_send() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_will_it_send() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Draft saves: no reason, no audit row
-- ---------------------------------------------------------------------------
-- Copied from 20290219104847_issue_4847_m52_flows_server_rules.sql; #4847 M54: a draft save (autosave) takes no reason
-- and writes no audit row. A caller that gives a reason (Restore as draft) has it checked and audited as before.
CREATE OR REPLACE FUNCTION public.admin_flow_save_draft(p_form_id uuid, p_expected_rev integer, p_draft jsonb, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.flows_actor_email();
  v_reason text := CASE WHEN NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN NULL ELSE public.crm_4847_reason(p_reason) END;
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
  IF v_reason IS NOT NULL THEN
    PERFORM public.crm_4847_audit(v_actor, 'flow.save_draft', 'flow', p_form_id::text,
      jsonb_build_object('draft_rev', v_f.draft_rev + 1), v_reason);
  END IF;
  RETURN jsonb_build_object('draft_rev', v_f.draft_rev + 1, 'problems', public.flows_definition_problems(p_draft, true, v_f.audience));
END;
$fn$;

-- ---------------------------------------------------------------------------
-- 6. The public view of a live flow
-- ---------------------------------------------------------------------------
-- One graded question set's questions as the page may show them: wording and answer labels only.
CREATE FUNCTION public.flows_public_questions(p_rubric text, p_version text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT jsonb_agg(jsonb_build_object('key', q->>'key', 'wording', q->>'form_wording',
             'answers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', a->>'key', 'label', a->>'label')), '[]'::jsonb)
                           FROM jsonb_array_elements(q->'answers') a)) ORDER BY (q->>'order')::integer)
      FROM public.grading_rubric_versions rv,
           jsonb_array_elements(public.grading_4847_version_json(rv.id)->'questions') q
     WHERE rv.rubric_id::text = p_rubric AND rv.version::text = p_version), '[]'::jsonb)
$$;

CREATE FUNCTION public.flows_public_definition(p_def jsonb, p_audience text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'schema', 'flow/1',
    'steps', COALESCE((SELECT jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('id', s->>'id', 'type', s->>'type', 'next', s->'next', 'title', s->'title', 'lead', s->'lead'))
      || CASE s->>'type'
        WHEN 'details' THEN jsonb_strip_nulls(jsonb_build_object(
          'send', s->'send', 'prefill', s->'prefill',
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
          'calendar_key', s->'calendar_key', 'setup_label', s->'setup_label',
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
REVOKE ALL ON FUNCTION public.flows_public_questions(text, text), public.flows_public_definition(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_public_questions(text, text), public.flows_public_definition(jsonb, text) TO service_role;

-- Copied from 20280712014452_issue_4452_site_pages.sql; #4847 M54: a live flow carries kind, audience and its public
-- steps (`flow`). A form is unchanged. Only status 'live' is served, so a draft or paused flow never is.
CREATE OR REPLACE FUNCTION public.site_public_forms() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_object_agg(f.id, public.site_public_form(v.definition) || jsonb_build_object(
           'id', f.id, 'key', f.key, 'name', f.name, 'version', v.version, 'template', f.template,
           'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current))
           || CASE WHEN f.kind = 'flow' THEN jsonb_build_object('kind', 'flow', 'audience', f.audience,
                                                                'flow', public.flows_public_definition(v.definition, f.audience))
                   ELSE '{}'::jsonb END), '{}'::jsonb)
    FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
   WHERE f.status = 'live'
$$;

-- ---------------------------------------------------------------------------
-- 7. Masked prefill and "Not you?" (forms-submit, service role)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_public_preview(p_form_id uuid, p_token text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v jsonb;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN NULL; END IF;
  -- Only an unused, unexpired, unrevoked token of this live flow (flow_token_preview checks expiry and revoke too).
  IF NOT EXISTS (SELECT 1 FROM public.flow_link_tokens t JOIN public.forms f ON f.id = t.form_id
                  WHERE t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
                    AND t.form_id = p_form_id AND f.status = 'live' AND t.used_at IS NULL
                    AND t.revoked_at IS NULL AND t.expires_at > now()) THEN
    RETURN NULL;
  END IF;
  v := public.flow_token_preview(p_token);
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('kind', v->'kind', 'masked', COALESCE(v->'masked', '{}'::jsonb));
END;
$fn$;

CREATE FUNCTION public.flows_public_not_you(p_form_id uuid, p_token text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_id uuid;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN false; END IF;
  UPDATE public.flow_link_tokens t SET revoked_at = now(), revoked_by = 'visitor (Not you?)'
   WHERE t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') AND t.form_id = p_form_id AND t.revoked_at IS NULL
  RETURNING t.id INTO v_id;
  IF v_id IS NULL THEN RETURN false; END IF;
  PERFORM public.crm_4847_audit('visitor', 'flow.token_revoke', 'flow_token', v_id::text,
    jsonb_build_object('by', 'not_you'), 'The person said the link was not them');
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_public_preview(uuid, text), public.flows_public_not_you(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_public_preview(uuid, text), public.flows_public_not_you(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Books as
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.flows_host_type_books_as_set(p_pipeline text, p_icp text, p_books_as text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; v_reason text; v_old text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_books_as IS NOT NULL AND p_books_as NOT IN ('events','trips','experiences','restaurants','hotels','art','play','other') THEN
    RAISE EXCEPTION 'invalid_books_as: Pick one of the booking host types.' USING ERRCODE = '22023';
  END IF;
  SELECT i.books_as INTO v_old FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_icp FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_icp: That host type is not here.' USING ERRCODE = '22023'; END IF;
  UPDATE public.crm_icps i SET books_as = p_books_as WHERE i.pipeline = p_pipeline AND i.id = p_icp;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_books_as', 'crm_icp', p_pipeline || ':' || p_icp,
    jsonb_build_object('before', v_old, 'after', p_books_as), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'icp', p_icp, 'books_as', p_books_as);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_host_type_books_as_set(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_host_type_books_as_set(text, text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.flows_host_types_books_as(p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  PERFORM public.flows_read_gate();
  RETURN COALESCE((SELECT jsonb_object_agg(i.id, i.books_as) FROM public.crm_icps i WHERE i.pipeline = p_pipeline), '{}'::jsonb);
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_host_types_books_as(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_host_types_books_as(text) TO authenticated, service_role;

-- growth-tools-book: is this booking's response a flow response, and what does its card's host type book as?
CREATE FUNCTION public.flows_booking_carry(p_submission uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('is_flow', true, 'books_as', (
           SELECT i.books_as FROM public.crm_record_icps x JOIN public.crm_icps i ON i.pipeline = x.pipeline AND i.id = x.icp
            WHERE x.record_id = s.crm_record_id AND x.pipeline = 'hosts' AND x.is_main))
    FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
   WHERE s.id = p_submission AND f.kind = 'flow' AND s.created_at > now() - interval '7 days'
$$;
REVOKE ALL ON FUNCTION public.flows_booking_carry(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_booking_carry(uuid) TO service_role;

COMMIT;
