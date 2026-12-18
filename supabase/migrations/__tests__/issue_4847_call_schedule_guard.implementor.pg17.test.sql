-- MINGLA-INVARIANT: I-4847-CALL-SCHEDULE-NULL-REFUSES | issue #4847 | crm_call_schedule_set refuses anyone who is not the owner, an admin or the set team lead, including when no team lead is set (an unknown answer refuses).
-- issue #4847 M59 (20290226104847_issue_4847_m59_call_schedule_guard.sql). Run after the full chain on PostgreSQL 17.
--
--   C-1  a CRM member who is not the owner or an admin, with no team lead set, is refused (42501)
--   C-2  the same member, once set as the team lead, is allowed
--   C-3  an admin is allowed (with or without a lead)
--   C-4  a person with no team role is refused
--
-- FAILS-ON-REVERT: on the chain without M59, C-1 fails (the member's change goes through: 'ok', not 42501).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m59_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m59_results TO PUBLIC;
GRANT ALL ON SEQUENCE m59_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m59_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$fn$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_member constant uuid := '48475900-0000-4000-a000-000000000001';
  v_admin  constant uuid := '48475900-0000-4000-a000-000000000002';
  v_none   constant uuid := '48475900-0000-4000-a000-000000000003';
  c_change constant text := $$SELECT public.crm_call_schedule_set('{"daily_calls": 11}'::jsonb, NULL)$$;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_member, 'm59-member@mingla-fixture.org', now()), (v_admin, 'm59-admin@mingla-fixture.org', now()), (v_none, 'm59-none@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m59-member@mingla-fixture.org', 'growth', 'active', now());
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('m59-admin@mingla-fixture.org', 'admin', 'active', now());
  -- No team lead set (production today).
  UPDATE public.ops_settings SET value = value - 'lead' WHERE key = 'call_schedule';

  PERFORM pg_temp.as_user(v_member);
  PERFORM pg_temp.chk('C-1 a CRM member with no lead set is refused', pg_temp.st(c_change), '42501');
  PERFORM pg_temp.chk('C-1 and nothing changed', (COALESCE((SELECT value->>'daily_calls' FROM public.ops_settings WHERE key = 'call_schedule'), 'unset') <> '11')::text, 'true');

  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('C-3 an admin is allowed with no lead set', pg_temp.st(c_change), 'ok');

  INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('call_schedule', jsonb_build_object('lead', 'm59-member@mingla-fixture.org'), 'm59')
  ON CONFLICT (key) DO UPDATE SET value = public.ops_settings.value || jsonb_build_object('lead', 'm59-member@mingla-fixture.org');
  PERFORM pg_temp.as_user(v_member);
  PERFORM pg_temp.chk('C-2 the same member set as the team lead is allowed', pg_temp.st($$SELECT public.crm_call_schedule_set('{"daily_calls": 12}'::jsonb, NULL)$$), 'ok');
  PERFORM pg_temp.chk('C-2 the change landed', (SELECT value->>'daily_calls' FROM public.ops_settings WHERE key = 'call_schedule'), '12');

  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('C-3 an admin is allowed with a lead set', pg_temp.st(c_change), 'ok');

  PERFORM pg_temp.as_user(v_none);
  PERFORM pg_temp.chk('C-4 a person with no team role is refused', pg_temp.st(c_change), '42501');
  PERFORM pg_temp.chk('C-4 grants unchanged: anon cannot call it', has_function_privilege('anon', 'public.crm_call_schedule_set(jsonb, text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('C-4 grants unchanged: signed-in staff can call it', has_function_privilege('authenticated', 'public.crm_call_schedule_set(jsonb, text)', 'EXECUTE')::text, 'true');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m59_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m59_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M59: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M59: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
