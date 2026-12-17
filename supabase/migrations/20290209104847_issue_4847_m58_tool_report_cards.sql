-- #4847 M58 (Flows S10, Seth 16 Dec): every free-tool report makes or matches a card.
--
--   1. tool_report_cards: one row per tool report (tool_leads.id) that reached a person: the card it made or
--      matched, and what happened. It makes the card step idempotent per report. RLS on, service role only.
--   2. tool_report_card(tool_lead): run by the trigger tool_report_card on tool_leads (web lane) when the
--      report gets an email (growth-tools-gate) or a phone. The lead row is NOT touched: lead_ingest and
--      the lead_ingest trigger on tool_leads are unchanged, and the tool_leads row is only read.
--        * Match by email first, then phone, in every pipeline (Hosts, then Creators): crm_identifier_matches,
--          S2's rule. A name alone never matches.
--        * No match: a new Hosts card (the four free tools are host tools), at New lead, no grade, never
--          parked, source 'free_tool' (an existing value: no CHECK change), source_detail {tool, tool_lead_id,
--          entry_point 'tool_report'}, business = the tool's business name. Owner: the tool's follow-on flow's
--          "Who owns new cards" when one is named, else the lead rotation for the city's country
--          (crm_rotation_next, NG or US), else Up for grabs.
--        * A matched card: stage, grade, park and owners are never changed. History gets
--          "Used <tool name>: <report link>". Do not contact and Warm intro only cards get that line only.
--        * The person's lead (leads.email_key) points at the card when it points nowhere yet, as forms and
--          flows do, so the person leaves Needs linking. Nothing else on the lead changes.
--        * No email and no phone (an anonymous run) or a test person: no card.
--   3. tool_cards.next_action (ops_settings 'tool_cards.next_action', {"on": false}): off, a new tool card raises
--      no alert. On, a new card gets one low-priority "Review tool lead" task alert (crm_alerts kind 'task',
--      deduped per card), which the next-action engine shows as the card's one action. Edited only in
--      Work › Settings by the owner or an admin, always with a reason, audited (tool_cards_settings_get/_set).
--   4. Follow-on from a tool: tool_follow_ons names, per tool, the flow offered after the report
--      (tool_follow_ons_get / tool_follow_on_set, Website area, with a reason). tool_follow_on_link(report, issue)
--      is read by growth-tools-report only after the emailed report token is checked: it offers the follow-on
--      only while Flows is on and the flow is in use and live, only for a card with no contact rule, and issues
--      an outreach link token for that card (14 days, masked prefill, Not you?). A new link revokes the
--      report's earlier unused one, so one stays open.
--   5. tool_follow_on_lead_ok(response): false when a follow-on response (entry point tool_report or its card link) belongs to a
--      person whose tool report already stored a Lead (ad_match_contexts lead tool:<id>) in the last 24 hours,
--      by the same email or the same card. forms-submit then sends no second Lead.
--   6. crm_duplicate_candidates (copied from 20290115084847_issue_4847_m29_person_cards.sql): the "Similar name"
--      pairs skip cards whose source is 'free_tool' (they were matched by email and phone already). Shared
--      email, phone and account pairs are unchanged.
--   7. (final gate 4 P3-F5-7) A name clash makes a twin (the person's real name and business, the hidden mark) for a
--      tool report, and for the leads-into-cards data move (crm_4847_match_leads, copied from M18), never "Name
--      (contact)". A tool report attaches to another card only by email or phone, never by a name or title.
--
-- #3802: no crm_ function or table is added (new names are tool_*).
--
-- Invariant I-4847-TOOL-REPORT-ONE-CARD-PER-PERSON (#4847): a repeat report from the same person never makes a
--   second card / issue_4847_tool_report_cards.implementor.pg17.test.sql
-- Invariant I-4847-TOOL-REPORT-NEVER-MOVES-A-CARD (#4847): a tool report never changes an existing card's stage,
--   grade or park / issue_4847_tool_report_cards.implementor.pg17.test.sql
-- Invariant I-4847-TOOL-FOLLOW-ON-NEVER-FOR-A-RULE-CARD (#4847): no follow-on link token for a Do not contact or
--   Warm intro only card / issue_4847_tool_report_cards.implementor.pg17.test.sql
--
-- Read-only probes (run before applying):
--   select to_regclass('public.tool_report_cards'), to_regclass('public.tool_follow_ons');        -- NULL, NULL
--   select count(*) from public.ops_settings where key = 'tool_cards.next_action';                 -- 0
--   select count(*) from public.tool_leads where lane = 'web' and email is not null;               -- reports with an email
--   No backfill: reports made before this migration get no card.
-- After:
--   select action, count(*) from public.tool_report_cards group by 1;
--
-- Rollback (manual, in order): DROP TRIGGER tool_report_card ON public.tool_leads; DROP FUNCTION tool_report_card_trigger(),
--   tool_report_card(uuid), tool_follow_on_link(uuid, boolean), tool_follow_on_lead_ok(uuid), tool_follow_ons_get(),
--   tool_follow_on_set(text, uuid, text), tool_cards_settings_get(), tool_cards_settings_set(boolean, text),
--   tool_report_name(text), tool_report_link(public.tool_leads); DROP TABLE tool_report_cards, tool_follow_ons;
--   DELETE FROM ops_settings WHERE key = 'tool_cards.next_action' (then the key CHECK may keep the name);
--   restore crm_duplicate_candidates from 20290115084847_issue_4847_m29_person_cards.sql and crm_4847_match_leads from
--   20290114184847_issue_4847_m18_review_queue.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.tool_report_cards (
  tool_lead_id  uuid PRIMARY KEY REFERENCES public.tool_leads(id) ON DELETE CASCADE,
  crm_record_id uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,
  pipeline      text CHECK (pipeline IS NULL OR pipeline IN ('hosts','creators')),
  action        text NOT NULL CHECK (action IN ('made','matched','noted_rule','test','failed')),
  matched_on    text CHECK (matched_on IS NULL OR matched_on IN ('email','phone')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tool_report_cards_card_shape CHECK ((action IN ('made','matched','noted_rule')) = (pipeline IS NOT NULL))
);
CREATE INDEX tool_report_cards_card_idx ON public.tool_report_cards (crm_record_id) WHERE crm_record_id IS NOT NULL;
ALTER TABLE public.tool_report_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tool_report_cards FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tool_report_cards TO service_role;
COMMENT ON TABLE public.tool_report_cards IS
  '#4847 M58: the card each free-tool report made or matched (one row per tool_leads row with an email or phone). Written only by tool_report_card; RLS on, no policies.';

CREATE TABLE public.tool_follow_ons (
  tool       text PRIMARY KEY CHECK (tool IN ('venues','events','trips','experiences')),
  form_id    uuid NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,
  updated_by text NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 254),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tool_follow_ons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tool_follow_ons FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tool_follow_ons TO service_role;
COMMENT ON TABLE public.tool_follow_ons IS
  '#4847 M58: the flow each free tool offers after its report ("Follow-on from a tool"). Set in Flows › Where it shows (tool_follow_on_set). One flow per tool.';

-- ---------------------------------------------------------------------------
-- 2. The setting (off)
-- ---------------------------------------------------------------------------
DO $ck$
DECLARE v_def text; v_inner text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
   WHERE c.conrelid = 'public.ops_settings'::regclass AND c.conname = 'ops_settings_key_check';
  IF v_def IS NULL OR position('tool_cards.next_action' IN v_def) > 0 THEN RETURN; END IF;
  v_inner := substring(v_def FROM '^CHECK \((.*)\)$');
  EXECUTE 'ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check';
  EXECUTE format('ALTER TABLE public.ops_settings ADD CONSTRAINT ops_settings_key_check CHECK (key = %L OR (%s))', 'tool_cards.next_action', v_inner);
END;
$ck$;
INSERT INTO public.ops_settings (key, value, updated_by)
VALUES ('tool_cards.next_action', '{"on": false}'::jsonb, 'system')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.tool_report_name(p_tool text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_tool WHEN 'events' THEN 'Event Turnout Predictor' WHEN 'trips' THEN 'Quote Any Trip'
                     WHEN 'experiences' THEN 'Undercharging Audit' ELSE 'Venue Website Grader' END
$$;

-- The exact report link the person was emailed (Admin's Tool leads shows the same one); without a token, Leads.
CREATE FUNCTION public.tool_report_link(t public.tool_leads) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE WHEN char_length(COALESCE(t.report_token, '')) >= 16
    THEN 'https://usemingla.com' || CASE t.tool WHEN 'events' THEN '/tools/events/report' WHEN 'trips' THEN '/tools/trips/report'
                                                WHEN 'experiences' THEN '/tools/pricing/report' ELSE '/tools/venues/report' END
         || '?id=' || t.id::text || '&t=' || t.report_token
    ELSE 'https://admin.usemingla.com/#/leads?source=tool' END
$$;
REVOKE ALL ON FUNCTION public.tool_report_name(text), public.tool_report_link(public.tool_leads) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_report_name(text), public.tool_report_link(public.tool_leads) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. A card from each tool report
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.tool_report_card(p_tool_lead uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  t public.tool_leads; done public.tool_report_cards; c public.crm_records; f public.forms;
  v_email text; v_phone text; v_hits jsonb; v_rec uuid; v_pipe text; v_on text; v_action text; v_note text;
  v_country text; v_region uuid; v_owner text; v_fields jsonb; v_res jsonb; v_idents jsonb := '[]'::jsonb;
  v_business text; v_icp text; v_name text; v_tool text; v_p text; v_match text;
BEGIN
  SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_tool_lead;
  IF NOT FOUND OR t.lane IS DISTINCT FROM 'web' THEN RETURN NULL; END IF;
  v_email := lower(btrim(COALESCE(t.email, '')));
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(v_email) > 254 THEN v_email := NULL; END IF;
  -- The four tools ask for an email only today; a tool that asks for a WhatsApp number stores it as input.phone_e164.
  v_phone := CASE WHEN jsonb_typeof(t.input) = 'object' AND COALESCE(t.input->>'phone_e164', '') ~ '^\+[1-9][0-9]{6,14}$'
                  THEN t.input->>'phone_e164' END;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RETURN jsonb_build_object('record_id', NULL, 'action', 'anonymous');   -- an anonymous run: no card, no row
  END IF;
  -- One person at a time (two reports at once never make two cards), then one row per report.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tool_card:' || COALESCE(v_email, v_phone), 0));
  SELECT * INTO done FROM public.tool_report_cards x WHERE x.tool_lead_id = t.id;
  IF FOUND AND done.action <> 'failed' THEN
    RETURN jsonb_build_object('record_id', done.crm_record_id, 'action', done.action, 'pipeline', done.pipeline, 'repeat', true);
  END IF;
  v_tool := public.tool_report_name(t.tool);
  v_business := NULLIF(left(btrim(regexp_replace(COALESCE(t.input->>'name', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 160), '');

  IF COALESCE(public.inbound_lead_is_test(v_email, v_business), false) THEN
    INSERT INTO public.tool_report_cards (tool_lead_id, action) VALUES (t.id, 'test')
    ON CONFLICT (tool_lead_id) DO UPDATE SET action = 'test', crm_record_id = NULL, pipeline = NULL, updated_at = now();
    RETURN jsonb_build_object('record_id', NULL, 'action', 'test');
  END IF;

  -- Email first, then phone; in every pipeline. A name alone never matches.
  IF v_email IS NOT NULL THEN
    v_idents := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', v_email, 'value_key', public.crm_ident_key('email', v_email)));
  END IF;
  IF v_phone IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', v_phone, 'value_key', public.crm_ident_key('phone', v_phone));
  END IF;
  FOREACH v_on IN ARRAY ARRAY['email', 'phone'] LOOP
    EXIT WHEN v_rec IS NOT NULL;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_idents) e WHERE e->>'kind' = v_on);
    FOREACH v_p IN ARRAY ARRAY['hosts', 'creators'] LOOP
      v_hits := public.crm_identifier_matches(v_p,
                  (SELECT jsonb_agg(e) FROM jsonb_array_elements(v_idents) e WHERE e->>'kind' = v_on), NULL);
      IF jsonb_array_length(COALESCE(v_hits, '[]'::jsonb)) > 0 THEN
        v_rec := (v_hits->0->'record'->>'id')::uuid; v_pipe := v_p; v_match := v_on; EXIT;
      END IF;
    END LOOP;
  END LOOP;

  IF v_rec IS NOT NULL THEN
    SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;
    v_pipe := c.pipeline;
    v_note := format('Used %s: %s', v_tool, public.tool_report_link(t));
    IF c.contact_rule IN ('do_not_contact', 'warm_intro_only') THEN
      v_action := 'noted_rule';   -- the History line only: no task, no alert, no follow-on link
    ELSE
      v_action := 'matched';      -- stage, grade, park and owners stay exactly as they are
    END IF;
  ELSE
    -- A new Hosts card at New lead: no grade, never parked.
    v_pipe := 'hosts';
    SELECT sc.id, sc.country_code INTO v_region, v_country FROM public.seeding_cities sc
     WHERE lower(sc.name) = lower(btrim(COALESCE(t.input->>'city', ''))) ORDER BY sc.created_at LIMIT 1;
    SELECT fx.* INTO f FROM public.tool_follow_ons o JOIN public.forms fx ON fx.id = o.form_id WHERE o.tool = t.tool;
    v_owner := CASE
      WHEN f.new_card_owner_rule = 'person' THEN f.new_card_owner_email
      WHEN f.new_card_owner_rule = 'up_for_grabs' THEN NULL
      ELSE public.crm_rotation_next(CASE WHEN v_country IN ('NG', 'US') THEN v_country END, false) END;
    IF v_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_owner) THEN v_owner := NULL; END IF;
    BEGIN
      v_icp := public.crm_4847_door_icp('booking_icp', CASE t.tool WHEN 'venues' THEN 'restaurants' ELSE t.tool END, 'hosts');
    EXCEPTION WHEN others THEN
      v_icp := NULL;
    END;
    v_name := COALESCE(split_part(v_email, '@', 1), v_phone);
    v_fields := jsonb_strip_nulls(jsonb_build_object(
      'name', v_name, 'contact', COALESCE(v_email, v_phone),
      'channel', CASE WHEN v_email IS NULL THEN 'whatsapp' ELSE 'email' END,
      'source', 'free_tool', 'region_id', v_region, 'icp', v_icp, 'business_name', v_business,
      'identifiers', (SELECT jsonb_agg(e - 'value_key') FROM jsonb_array_elements(v_idents) e),
      'owners', CASE WHEN v_owner IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_owner) END));
    v_res := public.crm_record_create_core('hosts', v_fields, 'tools@usemingla.com', left('tool-' || t.tool, 40));
    IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
      -- A name clash is not a match (gap 2). Final gate 4 P3-F5-7: a second card titled by the person's own name and
      -- business, with the hidden twin mark (as flows and the unfinished sweep do), never "Name (contact)".
      v_res := public.crm_record_create_core('hosts', v_fields || jsonb_build_object('name_twin', true),
                 'tools@usemingla.com', left('tool-' || t.tool, 40));
    END IF;
    IF v_res->>'status' = 'created' THEN
      v_rec := (v_res->'record'->>'id')::uuid; v_action := 'made';
      UPDATE public.crm_records SET source_detail = jsonb_build_object('entry_point', 'tool_report', 'tool', t.tool, 'tool_lead_id', t.id)
       WHERE id = v_rec AND source_detail IS NULL;
      v_note := format('Came from %s%s: %s', v_tool, CASE WHEN v_business IS NOT NULL THEN format(' (%s)', v_business) ELSE '' END,
                       public.tool_report_link(t));
    ELSE
      -- Final gate 4: only an identifier (email or phone) that raced in attaches the report to another card; a name or
      -- a title alone never does.
      v_rec := CASE WHEN v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'identifier' THEN NULLIF(v_res->'existing'->>'id', '')::uuid END;
      IF v_rec IS NULL THEN RAISE EXCEPTION 'tool_report_card: the pipeline did not take the card' USING ERRCODE = 'P0001'; END IF;
      SELECT * INTO c FROM public.crm_records r WHERE r.id = v_rec;
      v_pipe := c.pipeline;
      v_action := CASE WHEN c.contact_rule IN ('do_not_contact', 'warm_intro_only') THEN 'noted_rule' ELSE 'matched' END;
      v_note := format('Used %s: %s', v_tool, public.tool_report_link(t));
    END IF;
  END IF;

  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (v_rec, 'note', 'tools@usemingla.com', left('tool-' || t.tool, 40), left(v_note, 4000), clock_timestamp(), clock_timestamp(), v_pipe);

  -- Review tool lead: only a new card, only while the setting is on (it ships off).
  IF v_action = 'made' AND COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'tool_cards.next_action'), false) THEN
    PERFORM public.crm_4847_alert_raise(v_rec, 'hosts', 'task', left('Review tool lead: ' || v_tool, 200), now() + interval '2 days',
                                        'tool_review:' || v_rec::text,
                                        jsonb_build_object('verb', 'open', 'priority', 'low', 'tool', t.tool, 'tool_lead_id', t.id));
  END IF;

  INSERT INTO public.tool_report_cards (tool_lead_id, crm_record_id, pipeline, action, matched_on)
  VALUES (t.id, v_rec, v_pipe, v_action, CASE WHEN v_action <> 'made' THEN v_match END)
  ON CONFLICT (tool_lead_id) DO UPDATE SET crm_record_id = EXCLUDED.crm_record_id, pipeline = EXCLUDED.pipeline,
    action = EXCLUDED.action, matched_on = EXCLUDED.matched_on, updated_at = now();

  -- The person's lead points at the card (as forms and flows do), only when it points nowhere yet.
  IF v_email IS NOT NULL THEN
    UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now()
     WHERE email_key = v_email AND crm_record_id IS NULL;
  END IF;
  RETURN jsonb_build_object('record_id', v_rec, 'action', v_action, 'pipeline', v_pipe);
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_report_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_report_card(uuid) TO service_role;

-- A card failure never blocks the report or its email: the report is recorded as 'failed' and a later email retries.
CREATE FUNCTION public.tool_report_card_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  BEGIN
    PERFORM public.tool_report_card(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING '[tool_report_card] failed run=% sqlstate=%', NEW.id, SQLSTATE;
    INSERT INTO public.tool_report_cards (tool_lead_id, action) VALUES (NEW.id, 'failed')
    ON CONFLICT (tool_lead_id) DO NOTHING;
  END;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_report_card_trigger() FROM PUBLIC, anon, authenticated;
-- Named after lead_ingest so it runs after it (same event, alphabetical order): the lead exists when it is linked.
CREATE TRIGGER tool_report_card AFTER INSERT OR UPDATE OF email, input ON public.tool_leads
  FOR EACH ROW WHEN (NEW.lane = 'web') EXECUTE FUNCTION public.tool_report_card_trigger();

-- ---------------------------------------------------------------------------
-- 5. Follow-on from a tool
-- ---------------------------------------------------------------------------
-- Service role only (growth-tools-report, after the emailed report token is checked). p_issue false: is there one?
CREATE FUNCTION public.tool_follow_on_link(p_tool_lead uuid, p_issue boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE t public.tool_leads; d public.tool_report_cards; c public.crm_records; f public.forms; v_tok jsonb;
BEGIN
  SELECT * INTO t FROM public.tool_leads x WHERE x.id = p_tool_lead AND x.lane = 'web';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO d FROM public.tool_report_cards x WHERE x.tool_lead_id = t.id AND x.action IN ('made', 'matched');
  IF NOT FOUND OR d.crm_record_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = d.crm_record_id AND r.deleted_at IS NULL;
  -- Never for Do not contact or Warm intro only (checked now, not only when the report came in).
  IF NOT FOUND OR c.contact_rule IS NOT NULL THEN RETURN NULL; END IF;
  SELECT fx.* INTO f FROM public.tool_follow_ons o JOIN public.forms fx ON fx.id = o.form_id WHERE o.tool = t.tool;
  IF NOT FOUND OR f.kind <> 'flow' OR f.status <> 'live' OR NOT public.flows_in_use(f.id) THEN RETURN NULL; END IF;
  IF NOT COALESCE(p_issue, false) THEN
    RETURN jsonb_build_object('available', true, 'flow_key', f.key, 'flow_name', f.name);
  END IF;
  -- One open link per report: the earlier unused one is revoked.
  UPDATE public.flow_link_tokens x SET revoked_at = now(), revoked_by = 'system (a newer tool link)'
   WHERE x.crm_record_id = c.id AND x.form_id = f.id AND x.created_by = 'system:tool:' || t.id::text
     AND x.used_at IS NULL AND x.revoked_at IS NULL AND x.expires_at > now();
  v_tok := public.flows_token_make('outreach', f.id, c.id, NULL, 'link', 'system:tool:' || t.id::text, NULL);
  RETURN jsonb_build_object('available', true, 'flow_key', f.key, 'token', v_tok->>'token', 'expires_at', v_tok->>'expires_at');
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_follow_on_link(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_follow_on_link(uuid, boolean) TO service_role;

-- No second Lead in a day: a follow-on response (the tool's entry point, or the card link it opened with) whose
-- person's tool report stored a Lead in the last 24 hours.
CREATE FUNCTION public.tool_follow_on_lead_ok(p_submission uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.form_submissions s
      JOIN public.tool_leads t ON t.lane = 'web' AND t.created_at > now() - interval '24 hours'
       AND (lower(btrim(t.email)) = s.email
            OR EXISTS (SELECT 1 FROM public.tool_report_cards d WHERE d.tool_lead_id = t.id
                         AND d.crm_record_id IS NOT NULL AND d.crm_record_id = s.crm_record_id))
      JOIN public.ad_match_contexts a ON a.subject_type = 'lead' AND a.subject_id = 'tool:' || t.id::text
     WHERE s.id = p_submission AND s.entry_point IN ('tool_report', 'outreach_link'))
$$;
REVOKE ALL ON FUNCTION public.tool_follow_on_lead_ok(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tool_follow_on_lead_ok(uuid) TO service_role;

-- Admin (Flows › Where it shows): which flow each tool offers. Website area to read and to change, with a reason.
CREATE FUNCTION public.tool_follow_ons_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  IF auth.uid() IS NULL OR NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object('can_edit', public.forms_can_edit(), 'tools', (
    SELECT jsonb_agg(jsonb_build_object('tool', x.tool, 'tool_name', public.tool_report_name(x.tool),
             'form_id', o.form_id, 'flow_name', fx.name, 'flow_key', fx.key, 'flow_status', fx.status,
             'updated_by', o.updated_by, 'updated_at', o.updated_at) ORDER BY x.o)
      FROM unnest(ARRAY['venues','events','trips','experiences']) WITH ORDINALITY AS x(tool, o)
      LEFT JOIN public.tool_follow_ons o ON o.tool = x.tool
      LEFT JOIN public.forms fx ON fx.id = o.form_id));
END;
$fn$;

CREATE FUNCTION public.tool_follow_on_set(p_tool text, p_form_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_actor text := public.flows_actor_email(); v_reason text := public.crm_4847_reason(p_reason); v_before uuid;
BEGIN
  IF p_tool IS NULL OR p_tool NOT IN ('venues','events','trips','experiences') THEN RAISE EXCEPTION 'bad_tool' USING ERRCODE = '22023'; END IF;
  IF p_form_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.forms f WHERE f.id = p_form_id AND f.kind = 'flow' AND f.audience = 'host'
                                            AND f.status <> 'archived') THEN
    RAISE EXCEPTION 'not_a_host_flow: A tool can only offer a Hosts flow.' USING ERRCODE = '22023';
  END IF;
  SELECT o.form_id INTO v_before FROM public.tool_follow_ons o WHERE o.tool = p_tool;
  IF p_form_id IS NULL THEN
    DELETE FROM public.tool_follow_ons WHERE tool = p_tool;
  ELSE
    INSERT INTO public.tool_follow_ons (tool, form_id, updated_by, updated_at) VALUES (p_tool, p_form_id, v_actor, now())
    ON CONFLICT (tool) DO UPDATE SET form_id = EXCLUDED.form_id, updated_by = EXCLUDED.updated_by, updated_at = now();
  END IF;
  PERFORM public.crm_4847_audit(v_actor, 'flow.tool_follow_on', 'tool', p_tool,
    jsonb_build_object('before', v_before, 'after', p_form_id), v_reason);
  RETURN public.tool_follow_ons_get();
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_follow_ons_get(), public.tool_follow_on_set(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tool_follow_ons_get(), public.tool_follow_on_set(text, uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Work › Settings: the "Review tool lead" switch (owner or admin, always with a reason)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.tool_cards_settings_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; s public.ops_settings;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO s FROM public.ops_settings x WHERE x.key = 'tool_cards.next_action';
  RETURN jsonb_build_object(
    'next_action_on', COALESCE((s.value->>'on')::boolean, false),
    'can_edit', public.admin_team_role() IN ('owner', 'admin'),
    'updated_by', s.updated_by, 'updated_at', s.updated_at, 'reason', s.value->>'reason');
END;
$fn$;

CREATE FUNCTION public.tool_cards_settings_set(p_on boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; v_reason text := public.crm_4847_reason(p_reason); v_before boolean;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF NOT (public.admin_team_role() IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'forbidden: Only the owner or an admin can change this.' USING ERRCODE = '42501';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'invalid_setting: Say on or off.' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_before FROM public.ops_settings s WHERE s.key = 'tool_cards.next_action';
  INSERT INTO public.ops_settings (key, value, updated_by, updated_at)
  VALUES ('tool_cards.next_action', jsonb_build_object('on', p_on, 'reason', v_reason), v.actor_email, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.tool_cards_next_action', 'ops_settings', 'tool_cards.next_action',
    jsonb_build_object('before', COALESCE(v_before, false), 'after', p_on), v_reason);
  RETURN public.tool_cards_settings_get();
END;
$fn$;
REVOKE ALL ON FUNCTION public.tool_cards_settings_get(), public.tool_cards_settings_set(boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tool_cards_settings_get(), public.tool_cards_settings_set(boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Duplicates: "Similar name" skips tool cards (Admin Work chat, 16 Dec)
-- ---------------------------------------------------------------------------
-- Copied from 20290115084847_issue_4847_m29_person_cards.sql; #4847 M58 changes only `live` (it carries the source)
-- and by_name (a card whose source is 'free_tool' is never paired on its name). Grants are kept (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.crm_duplicate_candidates(p_pipeline text, p_record uuid DEFAULT NULL)
RETURNS TABLE (a_id uuid, b_id uuid, reason text, rank integer, detail text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH live AS (
    SELECT c.id, c.name_key, NULLIF(c.business_key, '') AS business_key, c.source, c.name_twin IS NOT NULL AS twin FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL
  ),
  -- Seth 13 Dec: a "name" five or more live cards share is a label (a city like Abuja, a campus, an import list),
  -- not a person; such a card is matched on its business instead, or not at all.
  shared AS (
    SELECT l.name_key FROM live l WHERE l.name_key IS NOT NULL GROUP BY l.name_key HAVING count(*) >= 5
  ),
  keyed AS (
    SELECT l.id, l.business_key,
           CASE WHEN l.name_key IS NULL OR l.name_key LIKE 'lagosicplist%' OR EXISTS (SELECT 1 FROM shared s WHERE s.name_key = l.name_key)
                THEN l.business_key ELSE l.name_key END AS k,
           l.source, l.twin
      FROM live l
  ),
  by_ident AS (
    SELECT LEAST(a.record_id, b.record_id) AS a_id, GREATEST(a.record_id, b.record_id) AS b_id,
           'shared_' || a.kind AS reason, 1 AS rank, NULL::text AS detail
      FROM public.crm_record_identifiers a
      JOIN public.crm_record_identifiers b ON b.kind = a.kind AND b.value_key = a.value_key AND b.record_id <> a.record_id
      JOIN live la ON la.id = a.record_id
      JOIN live lb ON lb.id = b.record_id
     WHERE a.status = 'ok' AND b.status = 'ok' AND (p_record IS NULL OR a.record_id = p_record)
  ),
  acct AS MATERIALIZED (
    SELECT x.record_id, x.user_id FROM public.crm_identifier_accounts(p_pipeline, p_record) x
  ),
  by_account AS (
    SELECT LEAST(a.record_id, b.record_id), GREATEST(a.record_id, b.record_id), 'same_account', 2, NULL::text
      FROM acct a JOIN acct b ON b.user_id = a.user_id AND b.record_id <> a.record_id
     WHERE p_record IS NULL OR a.record_id = p_record
  ),
  -- Similar: the same key, or one inside the other when the shorter has 5 or more letters ("ade" is in too many).
  -- Two people at two different businesses are not duplicates (M29), so when both cards name a business, the
  -- businesses must match too. #4847 M58: a free-tool card was matched by email and phone already, so a name
  -- alone never pairs it. M52 (final gate 3 P2-F4-4): a twin card (a flow's second card for a person whose name and
  -- business another live card holds, titled by the same real name) always pairs with its namesake: "Possible duplicate".
  by_name AS (
    SELECT LEAST(a.id, b.id), GREATEST(a.id, b.id), 'similar_name', 3, NULL::text
      FROM keyed a JOIN keyed b ON CASE WHEN p_record IS NULL THEN a.id < b.id ELSE a.id = p_record AND b.id <> a.id END
     WHERE char_length(a.k) >= 3 AND char_length(b.k) >= 3
       AND ((a.source IS DISTINCT FROM 'free_tool' AND b.source IS DISTINCT FROM 'free_tool') OR ((a.twin OR b.twin) AND a.k = b.k))
       AND (a.k = b.k
            OR (LEAST(char_length(a.k), char_length(b.k)) >= 5
                AND (position(a.k IN b.k) > 0 OR position(b.k IN a.k) > 0)))
       AND (a.business_key IS NULL OR b.business_key IS NULL OR a.business_key = b.business_key
            OR (LEAST(char_length(a.business_key), char_length(b.business_key)) >= 5
                AND (position(a.business_key IN b.business_key) > 0 OR position(b.business_key IN a.business_key) > 0)))
  ),
  pairs AS (
    SELECT DISTINCT ON (x.a_id, x.b_id) x.a_id, x.b_id, x.reason, x.rank, x.detail
      FROM (SELECT * FROM by_ident UNION ALL SELECT * FROM by_account UNION ALL SELECT * FROM by_name) x
     ORDER BY x.a_id, x.b_id, x.rank, x.reason
  )
  SELECT p.a_id, p.b_id, p.reason, p.rank, p.detail FROM pairs p
   WHERE NOT EXISTS (SELECT 1 FROM public.crm_duplicate_dismissals d WHERE d.a_id = p.a_id AND d.b_id = p.b_id)
$$;

-- ---------------------------------------------------------------------------
-- 8. Leads into cards: a name clash is a twin, never "Name (email)" (final gate 4 P3-F5-7)
-- ---------------------------------------------------------------------------
-- Copied from 20290114184847_issue_4847_m18_review_queue.sql (its latest file); #4847 M58: only the second
-- crm_record_create_core call changes (the person's real name, name_twin, the lead-match channel). Grants are re-stated
-- as M18 had them. Cards made before this migration keep their titles.
CREATE OR REPLACE FUNCTION public.crm_4847_match_leads(p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_run uuid; l public.leads; v_pipe text; v_m jsonb; v_n integer; v_res jsonb; v_rec uuid; v_name text; v_ids jsonb;
        v_link integer := 0; v_make integer := 0; v_unclear integer := 0; v_list jsonb := '[]'::jsonb; v_seen integer := 0;
BEGIN
  v_actor := public.crm_4847_move_admin();
  IF NOT COALESCE(p_dry_run, true) THEN
    INSERT INTO public.crm_4847_move_runs (kind, counts, actor_email) VALUES ('leads', '{}'::jsonb, v_actor) RETURNING id INTO v_run;
  END IF;
  FOR l IN SELECT * FROM public.leads x WHERE x.crm_record_id IS NULL AND NOT x.is_test AND x.primary_label IN ('host','creator')
            ORDER BY x.first_seen_at, x.id LOOP
    v_seen := v_seen + 1;
    v_pipe := CASE l.primary_label WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
    v_m := public.crm_identifier_matches(v_pipe, public.crm_4847_lead_idents(l.id), NULL);
    v_n := jsonb_array_length(v_m);
    IF v_n = 1 THEN
      v_link := v_link + 1;
      IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
      v_rec := (v_m->0->'record'->>'id')::uuid;
      UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now() WHERE id = l.id;
      INSERT INTO public.crm_4847_move_items (run_id, action, record_id, lead_id) VALUES (v_run, 'lead_linked', v_rec, l.id);
    ELSIF v_n = 0 THEN
      v_make := v_make + 1;
      IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
      v_name := COALESCE(NULLIF(btrim(l.name), ''), split_part(l.email_key, '@', 1));
      SELECT jsonb_agg(jsonb_build_object('kind', e->>'kind', 'value', e->>'value')) INTO v_ids
        FROM jsonb_array_elements(public.crm_4847_lead_idents(l.id)) e;
      v_res := public.crm_record_create_core(v_pipe, jsonb_build_object('name', v_name, 'source', 'inbound', 'channel', 'email',
                 'contact', l.email_key, 'owners', '[]'::jsonb, 'identifiers', v_ids), v_actor, NULL);
      IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
        -- #4847 M58 (final gate 4 P3-F5-7): a name clash makes the person's own card titled by their real name, with the
        -- hidden twin mark (its own lead-match channel; crm_record_create_core allows the mark there), never "Name (email)".
        v_res := public.crm_record_create_core(v_pipe, jsonb_build_object('name', v_name, 'source', 'inbound', 'channel', 'email',
                   'contact', l.email_key, 'owners', '[]'::jsonb, 'identifiers', v_ids, 'name_twin', true), v_actor, 'lead-match');
      END IF;
      IF v_res->>'status' <> 'created' THEN
        -- Taken another way (a match by name only): listed to link by hand.
        v_make := v_make - 1; v_unclear := v_unclear + 1;
        v_list := v_list || jsonb_build_array(jsonb_build_object('lead_id', l.id, 'name', l.name, 'pipeline', v_pipe,
                     'why', 'A card with this name exists', 'matches', COALESCE(jsonb_build_array(v_res->'existing'), '[]'::jsonb)));
        CONTINUE;
      END IF;
      v_rec := (v_res->'record'->>'id')::uuid;
      UPDATE public.crm_records SET source_detail = jsonb_build_object('lead_id', l.id, 'data_move', '#4847') WHERE id = v_rec;
      UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now() WHERE id = l.id;
      INSERT INTO public.crm_4847_move_items (run_id, action, record_id, lead_id) VALUES (v_run, 'card_made', v_rec, l.id);
    ELSE
      v_unclear := v_unclear + 1;
      v_list := v_list || jsonb_build_array(jsonb_build_object('lead_id', l.id, 'name', l.name, 'pipeline', v_pipe,
                   'why', format('%s cards match', v_n),
                   'matches', (SELECT jsonb_agg(jsonb_build_object('id', m->'record'->>'id', 'name', m->'record'->>'name')) FROM jsonb_array_elements(v_m) m)));
    END IF;
  END LOOP;
  IF v_run IS NOT NULL THEN
    UPDATE public.crm_4847_move_runs SET counts = jsonb_build_object('leads', v_seen, 'linked', v_link, 'cards_made', v_make, 'unclear', v_unclear)
     WHERE id = v_run;
    PERFORM public.crm_4847_audit(v_actor, 'crm.match_leads', 'crm_4847_move_run', v_run::text,
      (SELECT counts FROM public.crm_4847_move_runs WHERE id = v_run), 'Data move: Leads into cards');
  END IF;
  RETURN jsonb_build_object('dry_run', p_dry_run IS DISTINCT FROM false, 'run_id', v_run, 'leads', v_seen, 'linked', v_link,
                            'cards_made', v_make, 'unclear', v_unclear, 'to_link', v_list);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_match_leads(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_match_leads(boolean) TO authenticated, service_role;

COMMIT;
