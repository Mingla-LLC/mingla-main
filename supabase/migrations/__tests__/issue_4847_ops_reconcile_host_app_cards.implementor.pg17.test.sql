-- MINGLA-INVARIANT: I-4847-AUTO-BRAND-CARD-NOT-A-LEAD | issue #4847 | cards ops_brand_autolink makes are source host_app, so the inbound grade guard never cancels ops_reconcile.
-- issue #4847 (20290311104847_issue_4847_ops_reconcile_host_app_cards.sql). Run after the full chain on PostgreSQL 17.
--
--   R-1  brand cards on, a new brand with no hosts card: ops_reconcile() runs, and the deferred grade check
--        (fired here as at COMMIT) passes; the brand's new hosts card is source host_app.
--   R-2  the guard is unchanged: an ungraded 'inbound' card made by the system is still refused (card_not_graded).
--
-- FAILS-ON-REVERT: with M27's ops_brand_autolink_one (source inbound) R-1's commit check returns card_not_graded
-- and the card's source reads inbound. Everything rolls back.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE rhc_results (seq serial, label text, ok boolean, detail text);
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO rhc_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
-- Fires every queued card_made_graded_check now, exactly as COMMIT would, and reports what it raised.
CREATE FUNCTION pg_temp.made_graded_now() RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  SET CONSTRAINTS card_made_graded_check IMMEDIATE;
  SET CONSTRAINTS card_made_graded_check DEFERRED;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  SET CONSTRAINTS card_made_graded_check DEFERRED;
  RETURN SQLSTATE || ' ' || SQLERRM;
END
$fn$;

DO $t$
DECLARE v_brand uuid := gen_random_uuid(); v_out text;
BEGIN
  -- R-1 ---------------------------------------------------------------------------------------------------------------
  INSERT INTO public.ops_settings (key, value, updated_by) VALUES
    ('brand_auto_cards', 'true'::jsonb, 'rhc-test'),
    ('brand_auto_since', to_jsonb(now() - interval '1 hour'), 'rhc-test')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  -- A brand made the way a Host signs up (no hosts card links it). Triggers off, as the other brand suites do.
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brands (id, account_id, name, slug, city, contact_email, contact_phone)
  VALUES (v_brand, gen_random_uuid(), 'RHC Quiet Rooftop Brand', 'rhc-' || left(md5(v_brand::text), 8), 'Lagos', 'hello@rhc-rooftop.test', NULL);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.chk('R-1 before: the brand has no hosts card',
    (SELECT count(*)::text FROM public.crm_records WHERE brand_id = v_brand AND pipeline = 'hosts' AND deleted_at IS NULL), '0');

  PERFORM public.ops_reconcile();
  PERFORM pg_temp.chk('R-1 ops_reconcile passes the commit-time grade check', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.chk('R-1 the brand got one hosts card, labelled host_app',
    (SELECT count(*)::text || '|' || string_agg(COALESCE(source, '<null>'), ',')
       FROM public.crm_records WHERE brand_id = v_brand AND pipeline = 'hosts' AND deleted_at IS NULL), '1|host_app');
  PERFORM pg_temp.chk('R-1 no inbound card was made for the brand',
    (SELECT count(*)::text FROM public.crm_records WHERE brand_id = v_brand AND source = 'inbound'), '0');

  -- R-2 ---------------------------------------------------------------------------------------------------------------
  PERFORM public.crm_record_create_core('hosts', '{"name":"RHC Ungraded Inbound Lead","source":"inbound","owners":[]}'::jsonb,
                                        'system@usemingla.com', 'system');
  v_out := pg_temp.made_graded_now();
  PERFORM pg_temp.chk('R-2 an ungraded inbound card is still refused at commit', split_part(v_out, ' ', 2), 'card_not_graded');
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rhc-test' WHERE name = 'RHC Ungraded Inbound Lead';
  PERFORM pg_temp.chk('R-2 nothing else is left queued', pg_temp.made_graded_now(), 'ok');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM rhc_results;
  IF v_all < 6 THEN RAISE EXCEPTION 'ISSUE-4847 host_app cards: recorded only % checks', v_all; END IF;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM rhc_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 host_app cards: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 host_app cards: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
