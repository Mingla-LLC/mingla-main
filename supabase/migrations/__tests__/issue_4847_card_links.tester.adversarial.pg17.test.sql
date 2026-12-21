-- issue #4847 M60 — independent tester adversarial suite (different angle from the implementor's happy paths).
-- Run after the full chain on PostgreSQL 17.
--
--   A-1 card_links_catch_up is a write RPC granted to authenticated: a signed-in user who is not on the team is refused
--       (42501) and no move run is written. (Inside SECURITY DEFINER current_user is the owner, so a current_user test
--       is not a caller test.)
--   A-2 pre-cutover rows the old paths linked (to an archived card, a deleted card, or by name only) are cleared by the
--       catch-up: each clearing is counted as unlinked and logged as link_cleared in crm_4847_move_items.
--   A-3 an old auto-pick (the first of two cards holding the email) becomes two_match, logged, and no card is made.
--   A-4 a pre-cutover response with no card links when a card with its email is made after the catch-up (recheck).
--
-- FAILS-ON-REVERT: A-1 fails while the catch-up gate tests current_user; A-2 fails while clearing a prior mirror link is
-- not counted or logged.
BEGIN;
SET LOCAL client_min_messages = warning;
CREATE TEMP TABLE t_res (seq serial, label text, ok boolean, detail text);
GRANT ALL ON t_res TO PUBLIC; GRANT ALL ON SEQUENCE t_res_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO t_res (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want)) $fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN EXECUTE p_sql; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE || ' ' || SQLERRM; END $fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text) TO PUBLIC;
CREATE FUNCTION pg_temp.card(p_name text, p_email text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v uuid;
BEGIN
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', p_name, public.crm_pipeline_def('hosts')->'stages'->0->>'id', p_name, 'm60-tester', 'm60-tester') RETURNING id INTO v;
  IF p_email IS NOT NULL THEN
    INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES (v, 'email', p_email, public.crm_ident_key('email', p_email), 'm60-tester');
  END IF;
  RETURN v;
END $fn$;
CREATE FUNCTION pg_temp.sub(p_email text, p_name text, p_rec uuid) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v uuid;
BEGIN
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, created_at, crm_record_id)
  VALUES ((SELECT id FROM public.forms WHERE key = 'book-a-call-website'), (SELECT live_version_id FROM public.forms WHERE key = 'book-a-call-website'), 'host',
          gen_random_uuid(), p_email, p_name, '{}'::jsonb, '/schedule', 'form_page', false, now() - interval '30 days', p_rec) RETURNING id INTO v;
  RETURN v;
END $fn$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_user constant uuid := '48477000-0000-4000-a000-000000000001';
  v_runs integer; v_arch uuid; v_del uuid; v_name uuid; v_two1 uuid; v_two2 uuid;
  s_arch uuid; s_del uuid; s_name uuid; s_two uuid; s_none uuid; v_cards integer; r jsonb; v_new uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_user, 'not-on-team@m60t.example.org', now());

  -- Pre-cutover data written the way the old paths wrote it: the switch is off, so no recheck runs.
  UPDATE public.ops_settings SET value = value || '{"on": false}'::jsonb WHERE key = 'card_links_recheck';
  PERFORM set_config('mingla.card_link_writer', 'on', true);   -- the old paths wrote the mirror directly
  v_arch := pg_temp.card('Tester Archived', 'arch@m60t.example.org');
  s_arch := pg_temp.sub('arch@m60t.example.org', 'Arch', v_arch);
  UPDATE public.crm_records SET archived_at = now(), archived_by = 'm60-tester', archived_reason = 'test' WHERE id = v_arch;
  v_del := pg_temp.card('Tester Deleted', 'del@m60t.example.org');
  s_del := pg_temp.sub('del@m60t.example.org', 'Del', v_del);
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'm60-tester' WHERE id = v_del;
  v_name := pg_temp.card('Tester Name Only');
  s_name := pg_temp.sub('nameonly@m60t.example.org', 'Tester Name Only', v_name);
  v_two1 := pg_temp.card('Tester Two A', 'two@m60t.example.org');
  v_two2 := pg_temp.card('Tester Two B', 'two@m60t.example.org');
  s_two := pg_temp.sub('two@m60t.example.org', 'Two', v_two1);
  s_none := pg_temp.sub('later@m60t.example.org', 'Later', NULL);
  PERFORM set_config('mingla.card_link_writer', '', true);
  UPDATE public.ops_settings SET value = value || jsonb_build_object('on', true, 'since', now() - interval '1 day') WHERE key = 'card_links_recheck';

  -- A-1 ----------------------------------------------------------------------------------------------------------
  SELECT count(*) INTO v_runs FROM public.crm_4847_move_runs WHERE kind = 'card_links';
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.chk('A-1 a signed-in user off the team cannot run the catch-up',
    split_part(pg_temp.st('SELECT public.card_links_catch_up(50, false)'), ' ', 1), '42501');
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.chk('A-1 and no move run is written', ((SELECT count(*) FROM public.crm_4847_move_runs WHERE kind = 'card_links') - v_runs)::text, '0');

  -- A-2 / A-3 ----------------------------------------------------------------------------------------------------
  SELECT count(*) INTO v_cards FROM public.crm_records;
  r := public.card_links_catch_up(5000, false);
  PERFORM pg_temp.chk('A-2 links to an archived, a deleted and a name-only card are cleared',
    concat_ws('|', (SELECT crm_record_id IS NULL FROM public.form_submissions WHERE id = s_arch)::text,
                   (SELECT crm_record_id IS NULL FROM public.form_submissions WHERE id = s_del)::text,
                   (SELECT crm_record_id IS NULL FROM public.form_submissions WHERE id = s_name)::text), 'true|true|true');
  PERFORM pg_temp.chk('A-2 each clearing is counted as unlinked', ((r->>'unlinked')::integer >= 3)::text, 'true');
  PERFORM pg_temp.chk('A-2 each clearing is logged as link_cleared with the card it had',
    (SELECT count(*)::text FROM public.crm_4847_move_items i WHERE i.run_id = (r->>'run_id')::uuid AND i.action = 'link_cleared'
        AND ((i.source_id = s_arch AND i.prior_record_id = v_arch) OR (i.source_id = s_del AND i.prior_record_id = v_del) OR (i.source_id = s_name AND i.prior_record_id = v_name))), '3');
  PERFORM pg_temp.chk('A-3 an old auto-pick becomes two_match with both cards, logged',
    (SELECT concat_ws('|', l.state, cardinality(l.candidates)::text, (s.crm_record_id IS NULL)::text,
                      (SELECT count(*)::text FROM public.crm_4847_move_items i WHERE i.run_id = (r->>'run_id')::uuid AND i.source_id = s_two AND i.action = 'two_match'))
       FROM public.card_links l JOIN public.form_submissions s ON s.id = l.source_id WHERE l.source_table = 'form_submissions' AND l.source_id = s_two), 'two_match|2|true|1');
  PERFORM pg_temp.chk('A-3 the catch-up made no card', ((SELECT count(*) FROM public.crm_records) - v_cards)::text, '0');
  PERFORM pg_temp.chk('A-2 pre-cutover unmatched rows are response_only', (SELECT string_agg(DISTINCT state, ',') FROM public.card_links WHERE source_id IN (s_arch, s_del, s_name, s_none)), 'response_only');

  -- A-4 ----------------------------------------------------------------------------------------------------------
  v_new := pg_temp.card('Tester Later Card', 'later@m60t.example.org');
  PERFORM pg_temp.chk('A-4 a card made after the catch-up links the old response',
    (SELECT concat_ws('|', l.state, (l.record_id = v_new)::text, (s.crm_record_id = v_new)::text) FROM public.card_links l JOIN public.form_submissions s ON s.id = l.source_id
      WHERE l.source_table = 'form_submissions' AND l.source_id = s_none), 'on_card|true|true');
  PERFORM pg_temp.chk('A-4 drift 0', (public.card_links_drift(5)->>'count'), '0');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM t_res;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM t_res WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M60 tester: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M60 tester: % of % checks passed', v_all, v_all;
END
$r$;
ROLLBACK;
