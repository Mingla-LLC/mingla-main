-- MINGLA-INVARIANT: I-4847-TOOL-REPORT-ONE-CARD-PER-PERSON | issue #4847 | a free-tool report with an email or phone makes or matches one card (email first, then phone, every pipeline); a repeat report adds History, never a second card.
-- MINGLA-INVARIANT: I-4847-TOOL-REPORT-NEVER-MOVES-A-CARD | issue #4847 | a tool report never changes an existing card's stage, grade or park.
-- MINGLA-INVARIANT: I-4847-TOOL-FOLLOW-ON-NEVER-FOR-A-RULE-CARD | issue #4847 | no follow-on link token is issued for a Do not contact or Warm intro only card.
-- issue #4847 M58 (20290225104847_issue_4847_m58_tool_report_cards.sql), Flows build stage S10. Run after the full chain on PostgreSQL 17.
--
--   G-1      grants: service role only for the card, link and Lead functions; the tables are closed
--   S-1      the Review tool lead setting is off by default; only an owner or admin changes it, with a reason
--   N-1      a new email makes one card: Hosts, New lead, no grade, not parked, source free_tool, History with the report link, no task
--   L-1      the lead row is unchanged (tool_leads and lead_events byte-identical; leads only gains its card link)
--   R-1      repeat reports never duplicate (a second report adds History; the same report twice adds nothing)
--   P-1      a phone-only match works
--   E-1      an existing card's stage and grade do not change
--   D-1      a Do not contact card gets the History line only, no task and no follow-on token
--   A-1      an anonymous report makes no card
--   S-2      with the setting on, a new card gets one Review tool lead task; a matched card gets none
--   F-1      the follow-on: only while Flows is on; a token for the card (masked preview); a new one revokes the old
--   X-1      no second Lead in a day: a follow-on response after a tool Lead is refused; other responses are not
--   U-1      Similar name duplicates skip tool cards; a shared email is still listed
--
-- FAILS-ON-REVERT: on the chain without M58 the suite fails at once (tool_report_cards missing).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m58_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m58_results TO PUBLIC;
GRANT ALL ON SEQUENCE m58_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m58_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$fn$;
-- [TEST-MOD #4847] M60: card_links is the one owner of a response's card; the fixture puts a response on (or off) a card
-- the way a person links it, never by writing crm_record_id into the row (the guard refuses that).
CREATE FUNCTION pg_temp.pin(p_sub uuid, p_rec uuid) RETURNS void LANGUAGE sql AS $fn$
  SELECT public.card_link_write('form_submissions', p_sub, public.card_link_resolve('form_submissions', p_sub, NULL)
           || jsonb_build_object('state', CASE WHEN p_rec IS NULL THEN 'no_card' ELSE 'on_card' END, 'record_id', p_rec,
                                 'candidates', CASE WHEN p_rec IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p_rec) END),
           true, 'm58@mingla-fixture.org', 'm58') $fn$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;
-- A tool report: run, then the email gate (the same update growth-tools-gate makes).
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('m58-lagos', 'Lagos M58', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
CREATE FUNCTION pg_temp.tool_about(p_lead uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v_q jsonb; v_icp text; v_ans jsonb;
BEGIN
  v_q := public.tool_about_questions(p_lead, NULL);
  v_icp := COALESCE(v_q->>'icp', v_q->'icp_choices'->0->>'id');
  v_q := public.tool_about_questions(p_lead, v_icp);
  SELECT jsonb_object_agg(q->>'key', q->'answers'->0->>'key') INTO v_ans FROM jsonb_array_elements(v_q->'questions') q;
  RETURN public.tool_about_save(p_lead, jsonb_build_object('icp', v_icp, 'answers', v_ans,
           'region_id', (SELECT id FROM public.seeding_cities WHERE google_place_id = 'm58-lagos')));
END
$fn$;
CREATE FUNCTION pg_temp.report(p_tool text, p_business text, p_email text, p_phone text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v uuid;
BEGIN
  INSERT INTO public.tool_leads (tool, input, report, status, lane)
  VALUES (p_tool, jsonb_strip_nulls(jsonb_build_object('name', p_business, 'city', 'Lagos', 'website', 'https://m58.example.org',
                                                       'phone_e164', p_phone)),
          '{"ok": true}'::jsonb, 'report_ready', 'web') RETURNING id INTO v;
  IF p_email IS NOT NULL THEN
    UPDATE public.tool_leads SET email = p_email, status = 'gated_email', report_token = repeat('a', 32) WHERE id = v;
  END IF;
  -- [TEST-MOD #4847] M60 (G-1): the person answers the report's About step in full, so a new person is graded and
  -- gets a card; a person already on a card is matched as before.
  IF p_email IS NOT NULL OR p_phone IS NOT NULL THEN PERFORM pg_temp.tool_about(v); END IF;
  RETURN v;
END
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text), pg_temp.as_user(uuid) TO PUBLIC;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_web   constant uuid := '48475800-0000-4000-a000-000000000001';
  v_admin constant uuid := '48475800-0000-4000-a000-000000000002';
  v_r1 uuid; v_r2 uuid; v_r3 uuid; v_r4 uuid; v_r5 uuid; v_r6 uuid; v_card uuid; v_old uuid; v_dnc uuid; v_ph uuid;
  r jsonb; v_n integer; v_txt text; v_tl text; v_le text; v_ld text; v_flow uuid; v_tok jsonb; v_tok2 jsonb; v_sub uuid;
  v_x uuid; v_y uuid; v_z uuid; v_w uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_web, 'm58-web@mingla-fixture.org', now()), (v_admin, 'm58-admin@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m58-web@mingla-fixture.org', 'website', 'active', now());
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('m58-admin@mingla-fixture.org', 'admin', 'active', now());

  -- G-1 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('G-1 anon cannot make a tool card', has_function_privilege('anon', 'public.tool_report_card(uuid)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 signed-in staff cannot make a tool card', has_function_privilege('authenticated', 'public.tool_report_card(uuid)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot issue a follow-on link', has_function_privilege('anon', 'public.tool_follow_on_link(uuid, boolean)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 staff cannot issue a follow-on link', has_function_privilege('authenticated', 'public.tool_follow_on_link(uuid, boolean)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot read the Lead rule', has_function_privilege('anon', 'public.tool_follow_on_lead_ok(uuid)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot read tool_report_cards', has_table_privilege('anon', 'public.tool_report_cards', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 staff cannot read tool_follow_ons', has_table_privilege('authenticated', 'public.tool_follow_ons', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot change the setting', has_function_privilege('anon', 'public.tool_cards_settings_set(boolean, text)', 'EXECUTE')::text, 'false');

  -- S-1 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('S-1 Review tool lead ships off', (SELECT value->>'on' FROM public.ops_settings WHERE key = 'tool_cards.next_action'), 'false');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('S-1 a Website editor cannot switch it on', pg_temp.st($$SELECT public.tool_cards_settings_set(true, 'try')$$), '42501');
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-1 an admin needs a reason', pg_temp.st($$SELECT public.tool_cards_settings_set(true, '')$$), '22023');
  PERFORM pg_temp.chk('S-1 an admin with a reason can change it', pg_temp.st($$SELECT public.tool_cards_settings_set(false, 'keep it quiet for now')$$), 'ok');
  PERFORM pg_temp.chk('S-1 still off, the reason kept', (SELECT concat_ws('|', value->>'on', value->>'reason') FROM public.ops_settings WHERE key = 'tool_cards.next_action'),
                      'false|keep it quiet for now');
  PERFORM pg_temp.chk('S-1 the change is audited', (SELECT count(*)::text FROM public.admin_audit_log WHERE action = 'crm.tool_cards_next_action'), '1');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  -- N-1 a new email makes one card -------------------------------------------
  v_r1 := pg_temp.report('venues', 'Harmattan Club', 'ada@harmattan-m58.example.org');
  SELECT * INTO r FROM (SELECT to_jsonb(d) AS r FROM public.tool_report_cards d WHERE d.tool_lead_id = v_r1) x;
  v_card := (r->>'crm_record_id')::uuid;
  PERFORM pg_temp.chk('N-1 the report made a card', concat_ws('|', r->>'action', r->>'pipeline', (v_card IS NOT NULL)::text), 'made|hosts|true');
  PERFORM pg_temp.chk('N-1 one card holds that email', (SELECT count(DISTINCT i.record_id)::text FROM public.crm_record_identifiers i
     WHERE i.kind = 'email' AND i.value_key = public.crm_ident_key('email', 'ada@harmattan-m58.example.org')), '1');
  -- [TEST-MOD #4847] M60 (G-1): the card is made graded (its About step), so it carries a grade.
  PERFORM pg_temp.chk('N-1 at New lead, graded, not parked',
    (SELECT concat_ws('|', (x.stage = public.crm_pipeline_def('hosts')->'stages'->0->>'id')::text, (x.grade IS NOT NULL)::text, (x.parked_until IS NULL)::text)
       FROM public.crm_record_pipelines x WHERE x.record_id = v_card AND x.pipeline = 'hosts'), 'true|true|true');
  PERFORM pg_temp.chk('N-1 source free_tool, detail names the tool',
    (SELECT concat_ws('|', c.source, c.source_detail->>'tool', c.source_detail->>'entry_point', c.business_name) FROM public.crm_records c WHERE c.id = v_card),
    'free_tool|venues|tool_report|Harmattan Club');
  PERFORM pg_temp.chk('N-1 History names the tool and the report link',
    (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_card AND a.kind = 'note'
        AND a.body LIKE 'Came from Venue Website Grader (Harmattan Club): https://usemingla.com/tools/venues/report?id=' || v_r1::text || '&t=%'), '1');
  -- [TEST-MOD #4847] M60: a graded A card gets the usual "New A lead" call alert; the Review tool lead task is what the setting holds back.
  PERFORM pg_temp.chk('N-1 no Review tool lead task while the setting is off', (SELECT count(*)::text FROM public.crm_alerts a WHERE a.record_id = v_card AND a.title LIKE 'Review tool lead%'), '0');

  -- L-1 the lead row is unchanged --------------------------------------------
  ALTER TABLE public.tool_leads DISABLE TRIGGER tool_report_card;
  v_r6 := pg_temp.report('events', 'Lantern Room', 'bola@lantern-m58.example.org');
  ALTER TABLE public.tool_leads ENABLE TRIGGER tool_report_card;
  SELECT md5(t::text) INTO v_tl FROM public.tool_leads t WHERE t.id = v_r6;
  SELECT md5(e::text) INTO v_le FROM public.lead_events e WHERE e.source_table = 'tool_leads' AND e.source_id = v_r6;
  SELECT md5((to_jsonb(l) - 'crm_record_id' - 'crm_pipeline' - 'updated_at')::text) INTO v_ld FROM public.leads l WHERE l.email_key = 'bola@lantern-m58.example.org';
  PERFORM pg_temp.chk('L-1 the lead exists before the card (lead_ingest unchanged)', (v_le IS NOT NULL AND v_ld IS NOT NULL)::text, 'true');
  r := public.tool_report_card(v_r6);
  PERFORM pg_temp.chk('L-1 the card was made', r->>'action', 'made');
  PERFORM pg_temp.chk('L-1 tool_leads row byte-identical', (SELECT md5(t::text) FROM public.tool_leads t WHERE t.id = v_r6), v_tl);
  PERFORM pg_temp.chk('L-1 lead_events row byte-identical',
    (SELECT md5(e::text) FROM public.lead_events e WHERE e.source_table = 'tool_leads' AND e.source_id = v_r6), v_le);
  PERFORM pg_temp.chk('L-1 leads row unchanged but for its card link',
    (SELECT md5((to_jsonb(l) - 'crm_record_id' - 'crm_pipeline' - 'updated_at')::text) FROM public.leads l WHERE l.email_key = 'bola@lantern-m58.example.org'), v_ld);
  PERFORM pg_temp.chk('L-1 the lead points at the card',
    (SELECT concat_ws('|', l.crm_record_id::text, l.crm_pipeline) FROM public.leads l WHERE l.email_key = 'bola@lantern-m58.example.org'),
    concat_ws('|', r->>'record_id', 'hosts'));

  -- R-1 repeat reports never duplicate ---------------------------------------
  v_r2 := pg_temp.report('trips', 'Harmattan Club', 'ADA@harmattan-m58.example.org');
  PERFORM pg_temp.chk('R-1 a second report matches the same card',
    (SELECT concat_ws('|', d.action, (d.crm_record_id = v_card)::text, d.matched_on) FROM public.tool_report_cards d WHERE d.tool_lead_id = v_r2), 'matched|true|email');
  PERFORM pg_temp.chk('R-1 still one card for the person', (SELECT count(DISTINCT i.record_id)::text FROM public.crm_record_identifiers i
     WHERE i.kind = 'email' AND i.value_key = public.crm_ident_key('email', 'ada@harmattan-m58.example.org')), '1');
  PERFORM pg_temp.chk('R-1 History: Used Quote Any Trip',
    (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_card AND a.body LIKE 'Used Quote Any Trip: https://usemingla.com/tools/trips/report?id=%'), '1');
  SELECT count(*) INTO v_n FROM public.crm_activity a WHERE a.record_id = v_card;
  r := public.tool_report_card(v_r2);
  UPDATE public.tool_leads SET email = 'ada@harmattan-m58.example.org' WHERE id = v_r2;   -- a re-gate of the same report
  PERFORM pg_temp.chk('R-1 the same report again adds nothing', concat_ws('|', r->>'repeat', (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = v_card) - v_n), 'true|0');

  -- P-1 a phone-only match works ---------------------------------------------
  -- [TEST-MOD #4847] M60 (spec 4.4): a tool report links only to Hosts cards ({hosts}); the phone-only match is a Hosts card.
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Kemi Phone', 'prospect', 'Kemi Phone', 'm58', 'm58') RETURNING id INTO v_ph;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_ph, 'phone', '+2348035558801', public.crm_ident_key('phone', '+2348035558801'), 'm58');
  v_r3 := pg_temp.report('venues', 'Kemi Kitchen', NULL, '+2348035558801');
  PERFORM pg_temp.chk('P-1 a phone-only report matches the card',
    (SELECT concat_ws('|', d.action, (d.crm_record_id = v_ph)::text, d.matched_on, d.pipeline) FROM public.tool_report_cards d WHERE d.tool_lead_id = v_r3),
    'matched|true|phone|hosts');
  PERFORM pg_temp.chk('P-1 no second card holds the phone', (SELECT count(DISTINCT i.record_id)::text FROM public.crm_record_identifiers i
     WHERE i.kind = 'phone' AND i.value_key = public.crm_ident_key('phone', '+2348035558801')), '1');

  -- E-1 an existing card's stage and grade do not change ---------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Tunde Old', 'contacted', 'Tunde Old', 'm58', 'm58') RETURNING id INTO v_old;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_old, 'email', 'tunde@lantern-m58.example.org', public.crm_ident_key('email', 'tunde@lantern-m58.example.org'), 'm58');
  UPDATE public.crm_record_pipelines SET grade = 'B', grade_source = 'score' WHERE record_id = v_old AND pipeline = 'hosts';
  SELECT md5(concat_ws('|', x.stage, x.grade, x.parked_until, x.call_tries)) INTO v_txt FROM public.crm_record_pipelines x WHERE x.record_id = v_old AND x.pipeline = 'hosts';
  v_r4 := pg_temp.report('events', 'Lantern Room', 'tunde@lantern-m58.example.org');
  PERFORM pg_temp.chk('E-1 matched', (SELECT d.action FROM public.tool_report_cards d WHERE d.tool_lead_id = v_r4), 'matched');
  PERFORM pg_temp.chk('E-1 stage, grade, park and tries unchanged',
    (SELECT md5(concat_ws('|', x.stage, x.grade, x.parked_until, x.call_tries)) FROM public.crm_record_pipelines x WHERE x.record_id = v_old AND x.pipeline = 'hosts'), v_txt);
  PERFORM pg_temp.chk('E-1 History: Used Event Turnout Predictor',
    (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_old AND a.body LIKE 'Used Event Turnout Predictor: %'), '1');
  PERFORM pg_temp.chk('E-1 no stage move written', (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_old AND a.kind = 'stage_move'), '0');

  -- D-1 a Do not contact card -------------------------------------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by, contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  VALUES ('hosts', 'Dayo Rule', 'contacted', 'Dayo Rule', 'm58', 'm58', 'do_not_contact', 'asked us', 'm58', now()) RETURNING id INTO v_dnc;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_dnc, 'email', 'dayo@harmattan-m58.example.org', public.crm_ident_key('email', 'dayo@harmattan-m58.example.org'), 'm58');
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'tool_cards.next_action';
  v_r5 := pg_temp.report('venues', 'Harmattan Club', 'dayo@harmattan-m58.example.org');
  PERFORM pg_temp.chk('D-1 noted under the rule', (SELECT d.action FROM public.tool_report_cards d WHERE d.tool_lead_id = v_r5), 'noted_rule');
  PERFORM pg_temp.chk('D-1 one History line, nothing else',
    (SELECT concat_ws('|', count(*) FILTER (WHERE a.body LIKE 'Used Venue Website Grader: %'), count(*) FILTER (WHERE a.kind <> 'note'))
       FROM public.crm_activity a WHERE a.record_id = v_dnc), '1|0');
  PERFORM pg_temp.chk('D-1 no task even with the setting on', (SELECT count(*)::text FROM public.crm_alerts a WHERE a.record_id = v_dnc), '0');

  -- A-1 an anonymous report makes no card ------------------------------------
  v_x := pg_temp.report('venues', 'Night Market Lagos', NULL);
  PERFORM pg_temp.chk('A-1 no row for an anonymous run', (SELECT count(*)::text FROM public.tool_report_cards d WHERE d.tool_lead_id = v_x), '0');
  PERFORM pg_temp.chk('A-1 the function says anonymous', public.tool_report_card(v_x)->>'action', 'anonymous');
  UPDATE public.tool_leads SET report_token = repeat('b', 32) WHERE id = v_x;   -- another write: still nothing
  PERFORM pg_temp.chk('A-1 still no card', (SELECT count(*)::text FROM public.tool_report_cards d WHERE d.tool_lead_id = v_x), '0');

  -- S-2 the setting on --------------------------------------------------------
  v_y := pg_temp.report('experiences', 'Owambe Tours', 'sola@owambe-m58.example.org');
  SELECT d.crm_record_id INTO v_z FROM public.tool_report_cards d WHERE d.tool_lead_id = v_y;
  PERFORM pg_temp.chk('S-2 a new card gets one low-priority Review tool lead task',
    (SELECT concat_ws('|', count(*), max(a.kind), max(a.title), max(a.meta->>'priority')) FROM public.crm_alerts a WHERE a.record_id = v_z AND a.title LIKE 'Review tool lead%'),
    '1|task|Review tool lead: Undercharging Audit|low');
  v_w := pg_temp.report('venues', 'Owambe Tours', 'sola@owambe-m58.example.org');
  PERFORM pg_temp.chk('S-2 a repeat report raises no second task', (SELECT count(*)::text FROM public.crm_alerts a WHERE a.record_id = v_z AND a.title LIKE 'Review tool lead%'), '1');
  PERFORM pg_temp.chk('S-2 a matched existing card gets no task', (SELECT count(*)::text FROM public.crm_alerts a WHERE a.record_id = v_old), '0');
  UPDATE public.ops_settings SET value = '{"on": false}'::jsonb WHERE key = 'tool_cards.next_action';

  -- F-1 the follow-on ---------------------------------------------------------
  SELECT f.id INTO v_flow FROM public.forms f WHERE f.key = 'book-a-call-website' AND f.kind = 'flow';
  IF v_flow IS NULL THEN
    PERFORM pg_temp.chk('F-1 the M56 flow book-a-call-website exists', 'missing', 'present');
  ELSE
    INSERT INTO public.tool_follow_ons (tool, form_id, updated_by) VALUES ('venues', v_flow, 'm58') ON CONFLICT (tool) DO UPDATE SET form_id = EXCLUDED.form_id;
    UPDATE public.ops_settings SET value = '{"on": false}'::jsonb WHERE key = 'flows_runtime_on';
    PERFORM pg_temp.chk('F-1 nothing while Flows is off', (public.tool_follow_on_link(v_r1, true) IS NULL)::text, 'true');
    UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
    PERFORM pg_temp.chk('F-1 offered once Flows is on', public.tool_follow_on_link(v_r1, false)->>'available', 'true');
    PERFORM pg_temp.chk('F-1 asking does not make a token', (SELECT count(*)::text FROM public.flow_link_tokens t WHERE t.crm_record_id = v_card), '0');
    v_tok := public.tool_follow_on_link(v_r1, true);
    PERFORM pg_temp.chk('F-1 a 43-character token for the card', (v_tok->>'token' ~ '^[A-Za-z0-9_-]{43}$')::text, 'true');
    r := public.flow_token_preview(v_tok->>'token');
    PERFORM pg_temp.chk('F-1 the token is the card''s outreach link, masked', concat_ws('|', r->>'kind', r->>'known_card', (r::text NOT LIKE '%ada@%')::text), 'outreach|true|true');
    v_tok2 := public.tool_follow_on_link(v_r1, true);
    PERFORM pg_temp.chk('F-1 a new link revokes the earlier unused one', (SELECT count(*)::text FROM public.flow_link_tokens t
       WHERE t.crm_record_id = v_card AND t.revoked_at IS NULL), '1');
    PERFORM pg_temp.chk('F-1 the earlier token no longer previews', (public.flow_token_preview(v_tok->>'token') IS NULL)::text, 'true');
    INSERT INTO public.tool_follow_ons (tool, form_id, updated_by) VALUES ('events', v_flow, 'm58') ON CONFLICT (tool) DO UPDATE SET form_id = EXCLUDED.form_id;
    PERFORM pg_temp.chk('D-1 no follow-on for a Do not contact card', (public.tool_follow_on_link(v_r5, true) IS NULL)::text, 'true');
    PERFORM pg_temp.chk('D-1 and no token was made for it', (SELECT count(*)::text FROM public.flow_link_tokens t WHERE t.crm_record_id = v_dnc), '0');
    PERFORM pg_temp.chk('F-1 none for an anonymous run', (public.tool_follow_on_link(v_x, true) IS NULL)::text, 'true');
    -- A card marked Do not contact after its report came in: no follow-on from then on.
    UPDATE public.crm_records SET contact_rule = 'do_not_contact', contact_rule_reason = 'asked later', contact_rule_by = 'm58', contact_rule_at = now() WHERE id = v_card;
    PERFORM pg_temp.chk('D-1 a card marked Do not contact later gets no follow-on', (public.tool_follow_on_link(v_r1, true) IS NULL)::text, 'true');
    PERFORM pg_temp.chk('D-1 nor the "is there one" answer', (public.tool_follow_on_link(v_r1, false) IS NULL)::text, 'true');
    UPDATE public.crm_records SET contact_rule = NULL, contact_rule_reason = NULL, contact_rule_by = NULL, contact_rule_at = NULL WHERE id = v_card;
    -- Admin: Website area, with a reason.
    PERFORM pg_temp.as_user(v_web);
    PERFORM pg_temp.chk('F-1 a reason is needed', pg_temp.st(format($$SELECT public.tool_follow_on_set('trips', %L, '')$$, v_flow)), '22023');
    PERFORM pg_temp.chk('F-1 a Website editor names the flow', pg_temp.st(format($$SELECT public.tool_follow_on_set('trips', %L, 'Trips get the call flow')$$, v_flow)), 'ok');
    PERFORM pg_temp.chk('F-1 the list shows it', (SELECT x->>'flow_key' FROM jsonb_array_elements(public.tool_follow_ons_get()->'tools') x WHERE x->>'tool' = 'trips'), 'book-a-call-website');
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '', true);
  END IF;

  -- X-1 no second Lead in a day ----------------------------------------------
  INSERT INTO public.ad_match_contexts (subject_type, subject_id) VALUES ('lead', 'tool:' || v_r1::text);
  SELECT f.id INTO v_flow FROM public.forms f WHERE f.kind = 'flow' AND f.live_version_id IS NOT NULL ORDER BY f.created_at LIMIT 1;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed, entry_point, crm_record_id)
  SELECT v_flow, f.live_version_id, 'host', gen_random_uuid(), 'ada@harmattan-m58.example.org', '{}', '/apply/x', 'form_page', true, 'tool_report', v_card
    FROM public.forms f WHERE f.id = v_flow RETURNING id INTO v_sub;
  PERFORM pg_temp.chk('X-1 a follow-on after a tool Lead the same day sends no Lead', public.tool_follow_on_lead_ok(v_sub)::text, 'false');
  UPDATE public.form_submissions SET email = 'other@harmattan-m58.example.org' WHERE id = v_sub;
  PERFORM pg_temp.pin(v_sub, v_card);   -- [TEST-MOD #4847] M60: kept on the card the way a person links it
  PERFORM pg_temp.chk('X-1 the same card with another email is still the same person', public.tool_follow_on_lead_ok(v_sub)::text, 'false');
  UPDATE public.form_submissions SET entry_point = 'own_page' WHERE id = v_sub;
  PERFORM pg_temp.chk('X-1 a response that is not a follow-on is not touched', public.tool_follow_on_lead_ok(v_sub)::text, 'true');
  UPDATE public.form_submissions SET entry_point = 'tool_report', email = 'bola@lantern-m58.example.org' WHERE id = v_sub;
  PERFORM pg_temp.pin(v_sub, NULL);
  PERFORM pg_temp.chk('X-1 a tool report that sent no Lead does not block the first one', public.tool_follow_on_lead_ok(v_sub)::text, 'true');
  UPDATE public.tool_leads SET created_at = now() - interval '25 hours' WHERE id = v_r1;
  UPDATE public.form_submissions SET email = 'ada@harmattan-m58.example.org' WHERE id = v_sub;
  PERFORM pg_temp.pin(v_sub, v_card);
  PERFORM pg_temp.chk('X-1 after a day the follow-on Lead goes', public.tool_follow_on_lead_ok(v_sub)::text, 'true');

  -- U-1 duplicates ------------------------------------------------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by, source)
  VALUES ('hosts', 'Adebayo Kitchen', 'prospect', 'Adebayo Kitchen', 'm58', 'm58', 'free_tool') RETURNING id INTO v_x;
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Adebayo Kitchen Ikeja', 'prospect', 'Adebayo Kitchen Ikeja', 'm58', 'm58') RETURNING id INTO v_y;
  PERFORM pg_temp.chk('U-1 a tool card with only a name in common is not listed',
    (SELECT count(*)::text FROM public.crm_duplicate_candidates('hosts', v_x) d WHERE v_y IN (d.a_id, d.b_id)), '0');
  PERFORM pg_temp.chk('U-1 nor from the other card''s side',
    (SELECT count(*)::text FROM public.crm_duplicate_candidates('hosts', v_y) d WHERE v_x IN (d.a_id, d.b_id)), '0');
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Adebayo Kitchen Ikeja 2', 'prospect', 'Adebayo Kitchen Ikeja 2', 'm58', 'm58') RETURNING id INTO v_z;
  PERFORM pg_temp.chk('U-1 two cards that are not tool cards are still listed by name',
    (SELECT max(d.reason) FROM public.crm_duplicate_candidates('hosts', v_y) d WHERE v_z IN (d.a_id, d.b_id)), 'similar_name');
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES
    (v_x, 'email', 'adebayo@m58.example.org', public.crm_ident_key('email', 'adebayo@m58.example.org'), 'm58'),
    (v_y, 'email', 'adebayo@m58.example.org', public.crm_ident_key('email', 'adebayo@m58.example.org'), 'm58');
  PERFORM pg_temp.chk('U-1 a tool card sharing an email is still listed',
    (SELECT max(d.reason) FROM public.crm_duplicate_candidates('hosts', v_x) d WHERE v_y IN (d.a_id, d.b_id)), 'shared_email');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m58_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m58_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M58: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M58: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
