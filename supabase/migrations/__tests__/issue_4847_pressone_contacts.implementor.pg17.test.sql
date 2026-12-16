-- MINGLA-INVARIANT: I-4847-PRESSONE-CONTACT-NAMES | issue #4847 | PressOne's saved contact names are kept in crm_pressone_contacts (service role only) by crm_pressone_contacts_sync, which replaces the whole list, never empties it on an empty answer, and crm_4847_call_row shows the saved name for a call's number.
-- issue #4847 M50 (20290123014847_issue_4847_m50_pressone_contacts.sql). Run after the full chain on PostgreSQL 17.
--
--   B-1  the table has RLS and no client grant; the sync function is SECURITY DEFINER, service role only
--   S-1  a list is saved: bad numbers skipped, a number listed twice keeps its non-blank name
--   S-2  an empty list changes nothing (skipped: empty)
--   S-3  a later list without a number removes it; a renamed contact is renamed
--   S-4  crm_4847_call_row carries saved_name for the call's number, and none when there is no contact
--   S-5  a list that is not an array is refused (22023)
BEGIN;
SET LOCAL client_min_messages = notice;

CREATE TEMP TABLE m50_results (seq serial, label text, ok boolean, detail text);
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m50_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;

DO $t$
DECLARE r jsonb; c public.crm_calls; v_err text;
BEGIN
  -- B-1
  PERFORM pg_temp.chk('B-1 RLS on', (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.crm_pressone_contacts'::regclass), 'true');
  PERFORM pg_temp.chk('B-1 no select for authenticated', has_table_privilege('authenticated', 'public.crm_pressone_contacts', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('B-1 no select for anon', has_table_privilege('anon', 'public.crm_pressone_contacts', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('B-1 security definer', (SELECT prosecdef::text FROM pg_proc WHERE oid = 'public.crm_pressone_contacts_sync(jsonb)'::regprocedure), 'true');
  PERFORM pg_temp.chk('B-1 authenticated cannot sync', has_function_privilege('authenticated', 'public.crm_pressone_contacts_sync(jsonb)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('B-1 service role can sync', has_function_privilege('service_role', 'public.crm_pressone_contacts_sync(jsonb)', 'EXECUTE')::text, 'true');

  -- S-1
  DELETE FROM public.crm_pressone_contacts;
  r := public.crm_pressone_contacts_sync('[
    {"e164":"+2348000000501","name":"M50 Harmattan Club","contact_id":"cont_m50a"},
    {"e164":"+2348000000502","name":"  ","contact_id":"cont_m50b"},
    {"e164":"+2348000000502","name":"M50 Lantern Room","contact_id":"cont_m50c"},
    {"e164":"not a number","name":"skip me"}
  ]'::jsonb);
  PERFORM pg_temp.chk('S-1 counts', (r->>'contacts') || '|' || (r->>'named'), '2|2');
  PERFORM pg_temp.chk('S-1 duplicate keeps the non-blank name', (SELECT name FROM public.crm_pressone_contacts WHERE e164 = '+2348000000502'), 'M50 Lantern Room');

  -- S-2
  r := public.crm_pressone_contacts_sync('[]'::jsonb);
  PERFORM pg_temp.chk('S-2 empty is skipped', r->>'skipped', 'empty');
  PERFORM pg_temp.chk('S-2 nothing removed', (SELECT count(*)::text FROM public.crm_pressone_contacts WHERE e164 LIKE '+23480000005%'), '2');

  -- S-3
  r := public.crm_pressone_contacts_sync('[{"e164":"+2348000000501","name":"M50 Harmattan Club Lekki","contact_id":"cont_m50a"}]'::jsonb);
  PERFORM pg_temp.chk('S-3 removed one', r->>'removed', '1');
  PERFORM pg_temp.chk('S-3 renamed', (SELECT name FROM public.crm_pressone_contacts WHERE e164 = '+2348000000501'), 'M50 Harmattan Club Lekki');

  -- S-4
  INSERT INTO public.crm_calls (provider, provider_call_id, direction, counterpart_e164, started_at, answered)
  VALUES ('pressone', 'csn_m50_one', 'outbound', '+2348000000501', now(), false) RETURNING * INTO c;
  PERFORM pg_temp.chk('S-4 saved name on the call row', public.crm_4847_call_row(c)->>'saved_name', 'M50 Harmattan Club Lekki');
  INSERT INTO public.crm_calls (provider, provider_call_id, direction, counterpart_e164, started_at, answered)
  VALUES ('pressone', 'csn_m50_two', 'outbound', '+2348000000599', now(), false) RETURNING * INTO c;
  PERFORM pg_temp.chk('S-4 no contact, no saved name', (public.crm_4847_call_row(c) ? 'saved_name')::text, 'false');

  -- S-5
  BEGIN
    PERFORM public.crm_pressone_contacts_sync('{"e164":"+2348000000501"}'::jsonb);
    v_err := 'no error';
  EXCEPTION WHEN SQLSTATE '22023' THEN v_err := '22023';
  END;
  PERFORM pg_temp.chk('S-5 not a list is refused', v_err, '22023');
END
$t$;

DO $r$
DECLARE x record; v_fail integer := 0; v_all integer := 0;
BEGIN
  FOR x IN SELECT * FROM m50_results ORDER BY seq LOOP
    v_all := v_all + 1;
    IF x.ok THEN RAISE NOTICE 'PASS %', x.label;
    ELSE v_fail := v_fail + 1; RAISE NOTICE 'FAIL % (%)', x.label, x.detail; END IF;
  END LOOP;
  IF v_all < 15 THEN RAISE EXCEPTION 'ISSUE-4847 M50 recorded only % checks', v_all; END IF;
  IF v_fail > 0 THEN RAISE EXCEPTION 'ISSUE-4847 M50 FAIL: % of % checks failed', v_fail, v_all; END IF;
  RAISE NOTICE 'ISSUE-4847 M50: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
