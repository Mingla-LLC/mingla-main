\set ON_ERROR_STOP on

-- #4847 People on one screen (migration 20290312104847). Run after the full chain on PostgreSQL 17, as supabase_admin.
--
--   P-01  Leads are people: a lead with no account, ticket or host-contact entry is exactly one row, "lead_no_app";
--         a lead whose email has an account adds no row; a test lead is staff/test.
--   P-02  How they came in: an uploaded list's lead is via 'upload' with the list's name and is on that list; a form
--         lead is via 'form'; an account with no lead evidence is via 'app'.
--   P-03  Card and email status: the lead's linked card shows as 'hosts:<stage>' with its label; a Do not contact card
--         and a past permanent bounce make email_status say so and emails_ok false; a consenting lead can receive.
--   P-04  One call: admin_people_page's total, can_receive, every who / via / upload / card / emails_ok option count and
--         every built-in view count equal admin_people_filter_counts for the same filter.
--   P-05  Multi-value filters: who [lead, buyer] is the sum of each; staff and test are left out unless 'internal' is
--         ticked; a bad who / via / card value is refused; the old scalar predicate reads a JSON array.
--   P-05b A view saved from People as a play counts the same in Email's play counts (admin_audience_match_counts) as
--         in People.
--   P-06  The cache: after a refresh a read-only transaction reads the cache and its rows equal the live rows; a
--         transaction that wrote anything sees its own new lead at once.
--   P-07  Export: an admin who is not the owner is refused (42501); the owner gets every matching row and an audit row.
--   P-09  A list send reads live rows, so a new lead the cache does not have yet is reached; admin_audience_list_finish
--         rebuilds only the list's people (targeted, never the full refresh) and People shows the new lead at once.
--   P-10  Refresh only records a request (the minutely job answers it); the person panel's refresh rebuilds that one
--         person (by key, or an account by its email) and nobody else; a non-admin cannot refresh anyone.
--   P-11  The targeted rows equal the rows worked out for everyone; a person who is gone leaves the cache.
--   P-12  A staff-only view (Who = Staff or test) and other Who views count the same in People and Email.
--   P-13  Timing at 3,000 people and a 2,000-row list: one person's refresh under 400 ms, the list finish under
--         1,200 ms (Admin requests are cut at 3 s; production runs about 2x slower), the live list send reaches all.
--   P-08  Guards: a non-admin cannot read the page; the refresh is not callable by signed-in users; the minutely job is
--         scheduled and registered with the same schedule.
-- MINGLA-INVARIANT: I-4847-PEOPLE-ONE-CALL | issue #4847 | the People screen reads admin_people_page only; its total, view counts and every facet option count equal admin_people_filter / admin_people_filter_counts for the same filter.
-- MINGLA-INVARIANT: I-4847-PEOPLE-CACHE-OWN-WRITES | issue #4847 | a transaction that wrote anything reads admin_people_journey_rows live; a read-only one reads public.admin_people_cache, whose rows equal the live rows after a refresh.
-- MINGLA-INVARIANT: I-4847-LEADS-ARE-PEOPLE | issue #4847 | every lead with no account, ticket or host-contact entry is exactly one People row, app_status 'lead_no_app'.
-- MINGLA-INVARIANT: I-4847-LIST-FINISH-REFRESHES | issue #4847 | admin_audience_list_finish refreshes the cache rows of the list's people directly, so People shows the list's new leads at once.
-- MINGLA-INVARIANT: I-4847-REQUEST-REFRESH-TARGETED | issue #4847 | no Admin request path rebuilds the whole People cache: the person panel and the list finish rebuild only their people (admin_people_cache_refresh_keys); Refresh only records a request.
-- MINGLA-INVARIANT: I-4847-SEND-READS-LIVE | issue #4847 | admin_audience_resolve reads the live People rows, never the cache, so a send cannot miss people because the cache is stale.
-- MINGLA-INVARIANT: I-4847-EMAIL-ONE-RULE | issue #4847 | Email's play counts and sends test each rule with admin_audience_rule_fails (People's admin_people_mask), so every view, staff-only included, counts the same in People and Email.
-- MINGLA-INVARIANT: I-4847-EXPORT-OWNER-ONLY | issue #4847 | admin_people_export and admin_leads_export refuse every caller whose team role is not owner.

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

CREATE OR REPLACE FUNCTION pg_temp.p4847_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4847 people one screen FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.p4847_as(p_uid uuid)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', CASE WHEN p_uid IS NULL THEN 'anon' ELSE 'authenticated' END)::text, true);
END
$f$;

CREATE OR REPLACE FUNCTION pg_temp.p4847_state(p_sql text)
RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN others THEN RETURN SQLSTATE;
END
$f$;

-- ─── Remove anything an earlier, stopped run left behind ───
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.lead_events WHERE lead_id IN (SELECT id FROM public.leads WHERE email_key LIKE '%p4847%');
DELETE FROM public.leads WHERE email_key LIKE '%p4847%';
DELETE FROM public.marketing_email_events WHERE svix_id = 'p4847-bounce-1';
DELETE FROM public.crm_record_identifiers WHERE record_id IN ('48470000-0000-4000-a000-000000000020', '48470000-0000-4000-a000-000000000021');
DELETE FROM public.crm_records WHERE id IN ('48470000-0000-4000-a000-000000000020', '48470000-0000-4000-a000-000000000021');
DELETE FROM public.admin_audience_list_members WHERE list_id = '48470000-0000-4000-a000-000000000010';
DELETE FROM public.admin_audience_lists WHERE id = '48470000-0000-4000-a000-000000000010';
DELETE FROM public.profiles WHERE id IN ('48470000-0000-4000-a000-000000000001', '48470000-0000-4000-a000-000000000002', '48470000-0000-4000-a000-000000000003');
DELETE FROM public.admin_users WHERE email IN ('p4847-admin@mingla-fixture.org', 'p4847-owner@mingla-fixture.org');
DELETE FROM auth.users WHERE id IN ('48470000-0000-4000-a000-000000000001', '48470000-0000-4000-a000-000000000002', '48470000-0000-4000-a000-000000000003');
COMMIT;

-- ─── Fixtures (committed: the cache path needs a read-only transaction after a refresh; removed at the end) ───
BEGIN;
SET LOCAL session_replication_role = replica;   -- fixtures only: skip card-link guards and graded-card checks
DO $fx$
DECLARE
  v_admin constant uuid := '48470000-0000-4000-a000-000000000001';
  v_owner constant uuid := '48470000-0000-4000-a000-000000000002';
  v_acct  constant uuid := '48470000-0000-4000-a000-000000000003';
  v_list  constant uuid := '48470000-0000-4000-a000-000000000010';
  v_card  constant uuid := '48470000-0000-4000-a000-000000000020';
  v_dnc   constant uuid := '48470000-0000-4000-a000-000000000021';
  v_l_up  constant uuid := '48470000-0000-4000-a000-000000000030';
  v_l_frm constant uuid := '48470000-0000-4000-a000-000000000031';
  v_l_acc constant uuid := '48470000-0000-4000-a000-000000000032';
  v_l_tst constant uuid := '48470000-0000-4000-a000-000000000033';
  v_l_dnc constant uuid := '48470000-0000-4000-a000-000000000034';
  v_l_bnc constant uuid := '48470000-0000-4000-a000-000000000035';
  v_mem   uuid;
BEGIN
  INSERT INTO auth.users(id, email, email_confirmed_at, created_at) VALUES
    (v_admin, 'p4847-admin@mingla-fixture.org', now(), now() - interval '90 days'),
    (v_owner, 'p4847-owner@mingla-fixture.org', now(), now() - interval '90 days'),
    (v_acct,  'p4847-acct@mingla-fixture.org',  now(), now() - interval '20 days');
  INSERT INTO public.admin_users(email, role, status) VALUES
    ('p4847-admin@mingla-fixture.org', 'admin', 'active'), ('p4847-owner@mingla-fixture.org', 'owner', 'active');
  INSERT INTO public.profiles(id, email, display_name, has_completed_onboarding, is_seed, created_at) VALUES
    (v_admin, 'p4847-admin@mingla-fixture.org', 'P Admin', true, true, now()),
    (v_owner, 'p4847-owner@mingla-fixture.org', 'P Owner', true, true, now()),
    (v_acct,  'p4847-acct@mingla-fixture.org',  'P Account', true, false, now() - interval '20 days');

  -- An uploaded list with one member (#4959's contract: the lead's event points at the member row).
  INSERT INTO public.admin_audience_lists(id, name, source, built_by, created_by, rows_total, matched, created_at)
  VALUES (v_list, 'P4847 General (Host)', 'csv', 'p4847-admin@mingla-fixture.org', 'p4847-admin@mingla-fixture.org', 1, 1,
          now() - interval '1 day');
  INSERT INTO public.admin_audience_list_members(list_id, revision, row_no, input_email, status, person_key, matched_email)
  VALUES (v_list, 1, 1, 'p4847-up@lead-fixture.org', 'matched', 'e:p4847-up@lead-fixture.org', 'p4847-up@lead-fixture.org')
  RETURNING id INTO v_mem;

  -- Cards: one linked to the uploaded lead, one marked Do not contact.
  INSERT INTO public.crm_records(id, pipeline, name, stage, created_by, updated_by, source) VALUES
    (v_card, 'hosts', 'P Up Lead', 'contacted', 'p4847-admin@mingla-fixture.org', 'p4847-admin@mingla-fixture.org', 'outreach'),
    (v_dnc, 'hosts', 'P Dnc Lead', 'prospect', 'p4847-admin@mingla-fixture.org', 'p4847-admin@mingla-fixture.org', 'outreach');
  UPDATE public.crm_records SET contact_rule = 'do_not_contact', contact_rule_reason = 'Asked us to stop',
         contact_rule_by = 'p4847-admin@mingla-fixture.org', contact_rule_at = now() WHERE id = v_dnc;
  INSERT INTO public.crm_record_identifiers(record_id, kind, value, value_key, created_by) VALUES
    (v_card, 'email', 'p4847-up@lead-fixture.org', 'p4847-up@lead-fixture.org', 'p4847-admin@mingla-fixture.org'),
    (v_dnc, 'email', 'p4847-dnc@lead-fixture.org', 'p4847-dnc@lead-fixture.org', 'p4847-admin@mingla-fixture.org');

  INSERT INTO public.leads(id, email_key, name, primary_label, labels, sources, marketing_consent, consent_at, is_test,
                           first_seen_at, last_seen_at, crm_record_id, crm_pipeline) VALUES
    (v_l_up,  'p4847-up@lead-fixture.org',  'Tunde Upload', 'host', ARRAY['host'], ARRAY['admin_list'], false, NULL, false,
     now() - interval '1 day', now() - interval '1 day', v_card, 'hosts'),
    (v_l_frm, 'p4847-form@lead-fixture.org', 'Grace Form', 'host', ARRAY['host'], ARRAY['form'], true, now() - interval '3 days', false,
     now() - interval '3 days', now() - interval '3 days', NULL, NULL),
    (v_l_acc, 'p4847-acct@mingla-fixture.org', 'Already Account', 'host', ARRAY['host'], ARRAY['form'], true, now() - interval '30 days', false,
     now() - interval '30 days', now() - interval '30 days', NULL, NULL),
    (v_l_tst, 'test.p4847@lead-fixture.org', 'Test Lead', 'host', ARRAY['host'], ARRAY['form'], true, now(), true,
     now() - interval '2 days', now() - interval '2 days', NULL, NULL),
    (v_l_dnc, 'p4847-dnc@lead-fixture.org', 'Dnc Lead', 'host', ARRAY['host'], ARRAY['form'], true, now(), false,
     now() - interval '2 days', now() - interval '2 days', NULL, NULL),
    (v_l_bnc, 'p4847-bnc@lead-fixture.org', 'Bounce Lead', 'host', ARRAY['host'], ARRAY['form'], true, now(), false,
     now() - interval '2 days', now() - interval '2 days', NULL, NULL);
  INSERT INTO public.lead_events(lead_id, source, source_table, source_id, label, occurred_at) VALUES
    (v_l_up, 'admin_list', 'admin_audience_list_members', v_mem, 'host', now() - interval '1 day'),
    (v_l_frm, 'form', 'form_submissions', gen_random_uuid(), 'host', now() - interval '3 days'),
    (v_l_acc, 'form', 'form_submissions', gen_random_uuid(), 'host', now() - interval '30 days'),
    (v_l_tst, 'form', 'form_submissions', gen_random_uuid(), 'host', now() - interval '2 days'),
    (v_l_dnc, 'form', 'form_submissions', gen_random_uuid(), 'host', now() - interval '2 days'),
    (v_l_bnc, 'form', 'form_submissions', gen_random_uuid(), 'host', now() - interval '2 days');
  -- A past permanent bounce.
  INSERT INTO public.marketing_email_events(svix_id, event_type, payload)
  VALUES ('p4847-bounce-1', 'email.bounced',
          jsonb_build_object('data', jsonb_build_object('to', jsonb_build_array('p4847-bnc@lead-fixture.org'),
                                                        'bounce', jsonb_build_object('type', 'Permanent'))));
END
$fx$;
COMMIT;

-- ─── P-01..P-05 (P-01..P-03 read the live rows; the page and the counts read the refreshed cache) ───
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed;
BEGIN;
DO $p$
DECLARE
  v_admin constant uuid := '48470000-0000-4000-a000-000000000001';
  v_list  constant uuid := '48470000-0000-4000-a000-000000000010';
  v_card  constant uuid := '48470000-0000-4000-a000-000000000020';
  r record;
  v jsonb;
  v_n bigint;
  v_named jsonb := '{}'::jsonb;
  v_counts jsonb;
  v_opt jsonb;
  v_key text;
  v_i integer := 0;
BEGIN
  -- P-01
  PERFORM pg_temp.p4847_assert((SELECT count(*) FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-up@lead-fixture.org') = 1,
    'P-01 I-4847-LEADS-ARE-PEOPLE an uploaded lead is exactly one People row');
  SELECT f.* INTO r FROM public.admin_people_full_live() f WHERE (f.r).person_key = 'e:p4847-form@lead-fixture.org';
  PERFORM pg_temp.p4847_assert((r.r).app_status = 'lead_no_app' AND (r.r).segment = 'lead_no_app'
                               AND (r.r).person_kind = 'lead_no_app' AND (r.r).name = 'Grace Form' AND (r.r).user_id IS NULL,
    'P-01 a form lead is "lead_no_app" with its name');
  PERFORM pg_temp.p4847_assert(NOT EXISTS (SELECT 1 FROM public.admin_people_full_live() f
                                            WHERE (f.r).person_key = 'e:p4847-acct@mingla-fixture.org'),
    'P-01 a lead whose email has an account adds no row');
  PERFORM pg_temp.p4847_assert((SELECT (f.r).is_internal AND (f.r).segment = 'internal' FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:test.p4847@lead-fixture.org'),
    'P-01 a test lead is staff and test');

  -- P-02
  SELECT f.* INTO r FROM public.admin_people_full_live() f WHERE (f.r).person_key = 'e:p4847-up@lead-fixture.org';
  PERFORM pg_temp.p4847_assert(r.via = 'upload' AND r.via_label LIKE 'Upload · P4847 General (Host) · %'
                               AND r.upload_ids = ARRAY[v_list],
    'P-02 an uploaded lead came in via upload, labelled with the list, and is on it');
  PERFORM pg_temp.p4847_assert((SELECT f.via = 'form' AND f.via_label = 'Website form' FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-form@lead-fixture.org'),
    'P-02 a form lead came in via form');
  PERFORM pg_temp.p4847_assert((SELECT f.via = 'form' FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'u:48470000-0000-4000-a000-000000000003'),
    'P-02 a form lead before the account is how the account came in');

  -- P-03
  PERFORM pg_temp.p4847_assert(r.card_id = v_card AND r.card_value = 'hosts:contacted' AND r.card_label = 'Hosts · Reaching out',
    'P-03 the lead''s linked card and its stage');
  PERFORM pg_temp.p4847_assert(r.email_status = 'no_consent' AND NOT (r.r).emails_ok,
    'P-03 an uploaded lead with no marketing answer is not reached by a People send');
  PERFORM pg_temp.p4847_assert((SELECT f.email_status = 'ok' AND (f.r).emails_ok FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-form@lead-fixture.org'),
    'P-03 a lead who agreed to marketing can receive');
  PERFORM pg_temp.p4847_assert((SELECT f.email_status = 'do_not_contact' AND NOT (f.r).emails_ok FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-dnc@lead-fixture.org'),
    'P-03 a Do not contact card blocks bulk email');
  PERFORM pg_temp.p4847_assert((SELECT f.email_status = 'bounced' AND NOT (f.r).emails_ok FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-bnc@lead-fixture.org'),
    'P-03 a past permanent bounce blocks bulk email');
  PERFORM pg_temp.p4847_assert((SELECT f.card_value = 'none' AND f.card_label = 'No card' FROM public.admin_people_full_live() f
                                 WHERE (f.r).person_key = 'e:p4847-form@lead-fixture.org'),
    'P-03 no card reads "No card"');

  -- P-04: one call agrees with the shared filter.
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.p4847_as(v_admin);
  FOREACH v IN ARRAY ARRAY['{}'::jsonb, '{"who":["lead"]}'::jsonb, '{"via":["upload"],"emails_ok":"no"}'::jsonb,
                           '{"who":["lead","buyer"],"search":"p4847"}'::jsonb] LOOP
    v_opt := public.admin_people_page(v, 'name', 'asc', 0, 5);
    v_counts := public.admin_people_filter_counts(jsonb_build_object(
      'all', v, 'reach', v || '{"emails_ok":"yes"}'::jsonb,
      'everyone', '{}'::jsonb, 'explorers', '{"who":["explorer"]}'::jsonb, 'hosts', '{"who":["host"]}'::jsonb,
      'leads', '{"who":["lead"]}'::jsonb, 'uploaded', '{"via":["upload"]}'::jsonb, 'signing', '{"who":["signing_up"]}'::jsonb,
      'buyers', '{"who":["buyer","contact"]}'::jsonb));
    PERFORM pg_temp.p4847_assert((v_opt->>'total')::bigint = (v_counts->>'all')::bigint
                                 AND (v_opt->>'total')::bigint = (SELECT count(*) FROM public.admin_people_filter(v)),
      'P-04 I-4847-PEOPLE-ONE-CALL total equals the filter count for ' || v::text);
    PERFORM pg_temp.p4847_assert((v_opt->>'can_receive')::bigint = CASE WHEN v->>'emails_ok' = 'no' THEN 0 ELSE (v_counts->>'reach')::bigint END,
      'P-04 can_receive equals the filter with emails_ok yes for ' || v::text);
    PERFORM pg_temp.p4847_assert(jsonb_array_length(v_opt->'rows') = LEAST((v_opt->>'total')::integer, 5),
      'P-04 one page of rows for ' || v::text);
    FOR v_key IN SELECT jsonb_object_keys(v_opt->'views') LOOP
      PERFORM pg_temp.p4847_assert((v_opt->'views'->>v_key)::bigint = (v_counts->>v_key)::bigint,
        'P-04 view ' || v_key || ' count equals its filter');
    END LOOP;
    -- Every option of the new keys: count = the filter with that option chosen instead.
    v_named := '{}'::jsonb; v_i := 0;
    FOR v_key, v_opt IN SELECT f.key, o FROM jsonb_each(v_opt->'facets') f CROSS JOIN LATERAL jsonb_array_elements(f.value) o
                        WHERE f.key IN ('who', 'via', 'upload', 'card', 'emails_ok', 'activity_status', 'country') LOOP
      v_i := v_i + 1;
      v_named := v_named || jsonb_build_object(v_key || '|' || (v_opt->>'value') || '|' || (v_opt->>'count'),
                   (v - v_key) || jsonb_build_object(v_key, jsonb_build_array(v_opt->>'value')));
    END LOOP;
    IF v_i > 0 THEN
      v_counts := public.admin_people_filter_counts(v_named);
      FOR v_key IN SELECT jsonb_object_keys(v_counts) LOOP
        PERFORM pg_temp.p4847_assert((v_counts->>v_key)::bigint = split_part(v_key, '|', 3)::bigint,
          'P-04 option ' || split_part(v_key, '|', 1) || '=' || split_part(v_key, '|', 2) || ' count equals the filter with it chosen');
      END LOOP;
    END IF;
  END LOOP;

  -- P-05: multi-value, staff, refusals, the old scalar path.
  v_counts := public.admin_people_filter_counts(jsonb_build_object(
    'lead', '{"who":["lead"]}'::jsonb, 'buyer', '{"who":["buyer"]}'::jsonb, 'both', '{"who":["lead","buyer"]}'::jsonb,
    'staff_out', '{"who":["lead"],"search":"test.p4847"}'::jsonb,
    'staff_in', '{"who":["lead","internal"],"search":"test.p4847"}'::jsonb));
  PERFORM pg_temp.p4847_assert((v_counts->>'both')::bigint = (v_counts->>'lead')::bigint + (v_counts->>'buyer')::bigint,
    'P-05 who [lead, buyer] is the sum of each');
  PERFORM pg_temp.p4847_assert((v_counts->>'staff_out')::bigint = 0 AND (v_counts->>'staff_in')::bigint = 1,
    'P-05 a test lead shows only when Staff or test is ticked');
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_state($$SELECT public.admin_people_page('{"who":["robot"]}'::jsonb)$$) <> 'ok'
                               AND pg_temp.p4847_state($$SELECT public.admin_people_page('{"via":["fax"]}'::jsonb)$$) <> 'ok'
                               AND pg_temp.p4847_state($$SELECT public.admin_people_page('{"card":["hosts:Bad Stage"]}'::jsonb)$$) <> 'ok'
                               AND pg_temp.p4847_state($$SELECT public.admin_people_page('{"track":["hosts"]}'::jsonb)$$) <> 'ok',
    'P-05 an unknown who, via or card value, and a list for a single-value key, are refused');
  RESET ROLE;
  PERFORM pg_temp.p4847_assert(
    (SELECT count(*) FROM public.admin_people_full_live() f
      WHERE public.admin_people_row_fails_p(f.r, NULL, NULL, NULL, NULL, '["lead","web_checkout"]', NULL, NULL, NULL, NULL,
                                            NULL, NULL, NULL, NULL, NULL, NULL) = 0)
    = (SELECT count(*) FROM public.admin_people_full_live() f
        WHERE NOT (f.r).is_internal AND (f.r).source IN ('lead', 'web_checkout')),
    'P-05 the scalar predicate Email''s play counts use reads a JSON array value');
END
$p$;
ROLLBACK;

-- ─── P-05b: a saved view counts the same in Email ───
BEGIN;
DO $m$
DECLARE
  v_f constant jsonb := '{"who":["lead","buyer"],"via":["upload","form"],"emails_ok":["no"]}'::jsonb;
  v_people bigint;
  v_email bigint;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_people := (public.admin_people_filter_counts(jsonb_build_object('n', v_f)) ->> 'n')::bigint;
  v_email := (public.admin_audience_match_counts(jsonb_build_object('n',
               jsonb_build_object('lists', '[]'::jsonb, 'exclude_lists', '[]'::jsonb, 'rules', jsonb_build_array(v_f))))
               -> 'n' ->> 'matched')::bigint;
  PERFORM pg_temp.p4847_assert(v_people > 0 AND v_people = v_email,
    'P-05b a multi-value view saved as a play counts ' || v_people || ' in People and ' || v_email || ' in Email');
END
$m$;
ROLLBACK;

-- ─── P-06: the cache ───
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed;
BEGIN READ ONLY;
DO $c$
BEGIN
  PERFORM pg_temp.p4847_assert(pg_current_xact_id_if_assigned() IS NULL, 'P-06 this transaction has written nothing');
  PERFORM pg_temp.p4847_assert(
    (SELECT count(*) FROM (SELECT (f.r).person_key, f.via, f.card_value, f.email_status, (f.r).emails_ok FROM public.admin_people_full() f
                           EXCEPT
                           SELECT (l.r).person_key, l.via, l.card_value, l.email_status, (l.r).emails_ok FROM public.admin_people_full_live() l) d) = 0
    AND (SELECT count(*) FROM public.admin_people_full()) = (SELECT count(*) FROM public.admin_people_full_live())
    AND (SELECT count(*) FROM public.admin_people_full()) = (SELECT count(*) FROM public.admin_people_cache),
    'P-06 I-4847-PEOPLE-CACHE-OWN-WRITES a read-only read is the cache, and after a refresh it equals the live rows');
END
$c$;
COMMIT;

BEGIN;
DO $w$
BEGIN
  INSERT INTO public.leads(email_key, name, primary_label, labels, sources, first_seen_at, last_seen_at)
  VALUES ('p4847-new@lead-fixture.org', 'New Lead', 'host', ARRAY['host'], ARRAY['form'], now(), now());
  PERFORM pg_temp.p4847_assert(
    EXISTS (SELECT 1 FROM public.admin_people_journey_rows() j WHERE j.person_key = 'e:p4847-new@lead-fixture.org')
    AND NOT EXISTS (SELECT 1 FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-new@lead-fixture.org'),
    'P-06 a transaction that just added a lead sees it at once (the cache does not have it yet)');
END
$w$;
ROLLBACK;

-- ─── P-07: export is the Owner's ───
BEGIN;
DO $e$
DECLARE
  v_admin constant uuid := '48470000-0000-4000-a000-000000000001';
  v_owner constant uuid := '48470000-0000-4000-a000-000000000002';
  v jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.p4847_as(v_admin);
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_state($$SELECT public.admin_people_export('{}'::jsonb)$$) = '42501',
    'P-07 I-4847-EXPORT-OWNER-ONLY an admin who is not the owner cannot export people (42501)');
  PERFORM pg_temp.p4847_as(v_owner);
  v := public.admin_people_export('{"who":["lead"]}'::jsonb, 'name', 'asc');
  PERFORM pg_temp.p4847_assert((v->>'total')::bigint = jsonb_array_length(v->'rows')
                               AND (v->>'total')::bigint = (public.admin_people_page('{"who":["lead"]}'::jsonb)->>'total')::bigint,
    'P-07 the owner exports every matching row');
  RESET ROLE;
  PERFORM pg_temp.p4847_assert(EXISTS (SELECT 1 FROM public.admin_audit_log a WHERE a.action = 'people_export'
                                         AND a.admin_email = 'p4847-owner@mingla-fixture.org'),
    'P-07 an export writes an audit row');
END
$e$;
ROLLBACK;

-- ─── P-08: guards and the job ───
BEGIN;
DO $g$
DECLARE
  v_acct constant uuid := '48470000-0000-4000-a000-000000000003';
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.p4847_as(v_acct);
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_state($$SELECT public.admin_people_page('{}'::jsonb)$$) <> 'ok',
    'P-08 a signed-in non-admin cannot read the People page');
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_state($$SELECT public.admin_people_cache_request()$$) <> 'ok'
                               AND pg_temp.p4847_state($$SELECT public.admin_audience_list_finish('48470000-0000-4000-a000-000000000010')$$) <> 'ok',
    'P-08 a non-admin cannot refresh People or finish a list');
  RESET ROLE;
  PERFORM pg_temp.p4847_assert(NOT has_function_privilege('authenticated', 'public.admin_people_cache_refresh()', 'EXECUTE')
                               AND NOT has_function_privilege('authenticated', 'public.admin_people_cache_tick()', 'EXECUTE')
                               AND NOT has_function_privilege('authenticated', 'public.admin_people_journey_rows()', 'EXECUTE')
                               AND NOT has_function_privilege('anon', 'public.admin_people_page(jsonb,text,text,integer,integer,boolean)', 'EXECUTE'),
    'P-08 refresh, tick and the row helper are not callable by signed-in users; anon cannot read the page');
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM pg_temp.p4847_assert(
      (SELECT j.schedule FROM cron.job j WHERE j.jobname = 'issue_4847_people_cache') = '* * * * *'
      AND (SELECT r.schedule FROM public.ops_cron_registry r WHERE r.jobname = 'issue_4847_people_cache') = '* * * * *',
      'P-08 the minutely People cache job is scheduled and registered with the same schedule');
  END IF;
END
$g$;
ROLLBACK;

-- ─── P-09: a list send reads live rows; the list finish refreshes only the list's people ───
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed_before_new_lead;
BEGIN;
SET LOCAL session_replication_role = replica;
DO $nl$
DECLARE
  v_mem uuid;
  v_lead uuid;
BEGIN
  INSERT INTO public.admin_audience_list_members(list_id, revision, row_no, input_email, status, person_key, matched_email)
  VALUES ('48470000-0000-4000-a000-000000000010', 1, 2, 'p4847-late@lead-fixture.org', 'matched',
          'e:p4847-late@lead-fixture.org', 'p4847-late@lead-fixture.org')
  RETURNING id INTO v_mem;
  INSERT INTO public.leads(email_key, name, primary_label, labels, sources, first_seen_at, last_seen_at)
  VALUES ('p4847-late@lead-fixture.org', 'Late Lead', 'host', ARRAY['host'], ARRAY['admin_list'], now(), now())
  RETURNING id INTO v_lead;
  INSERT INTO public.lead_events(lead_id, source, source_table, source_id, label, occurred_at)
  VALUES (v_lead, 'admin_list', 'admin_audience_list_members', v_mem, 'host', now());
  -- A person outside the list whose row is stale: a list finish must leave it alone.
  UPDATE public.leads SET name = 'Dnc Renamed' WHERE email_key = 'p4847-dnc@lead-fixture.org';
END
$nl$;
COMMIT;

CREATE OR REPLACE FUNCTION pg_temp.p4847_list_send_has(p_key text)
RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN EXISTS (SELECT 1 FROM public.admin_audience_resolve(jsonb_build_object(
           'lists', jsonb_build_array(jsonb_build_object('id', '48470000-0000-4000-a000-000000000010', 'revision', 1)),
           'exclude_lists', '[]'::jsonb, 'rules', '[]'::jsonb)) r WHERE r.person_key = p_key);
END
$f$;

BEGIN READ ONLY;
DO $before$
BEGIN
  PERFORM pg_temp.p4847_assert(pg_current_xact_id_if_assigned() IS NULL, 'P-09 the send reads in a transaction that wrote nothing');
  -- Only while no scheduled refresh has run since the lead was added (pg_cron may run one at any minute).
  IF NOT EXISTS (SELECT 1 FROM public.admin_people_cache WHERE person_key = 'e:p4847-late@lead-fixture.org') THEN
    PERFORM pg_temp.p4847_assert(pg_temp.p4847_list_send_has('e:p4847-late@lead-fixture.org'),
      'P-09 I-4847-SEND-READS-LIVE a list send reaches a new lead the cache does not have yet');
  END IF;
END
$before$;
COMMIT;

BEGIN;
DO $fin$
DECLARE
  v jsonb;
BEGIN
  PERFORM pg_temp.p4847_as('48470000-0000-4000-a000-000000000001');
  v := public.admin_audience_list_finish('48470000-0000-4000-a000-000000000010');
  PERFORM pg_temp.p4847_assert((v ->> 'refreshed')::boolean AND (v ->> 'rows')::integer = 2,
    'P-09 the list finish refreshes the list''s two people: ' || v::text);
  PERFORM pg_temp.p4847_assert(position('admin_people_cache_refresh_keys(' IN
      pg_get_functiondef('public.admin_audience_list_finish(uuid)'::regprocedure)) > 0
    AND position('admin_people_cache_refresh()' IN pg_get_functiondef('public.admin_audience_list_finish(uuid)'::regprocedure)) = 0
    AND position('EXECUTE' IN pg_get_functiondef('public.admin_audience_list_finish(uuid)'::regprocedure)) = 0,
    'P-09 I-4847-REQUEST-REFRESH-TARGETED list finish calls the targeted refresh directly, never the full one');
END
$fin$;
COMMIT;

BEGIN READ ONLY;
DO $after$
BEGIN
  PERFORM pg_temp.p4847_assert(
    (SELECT c.via = 'upload' AND c.upload_ids = ARRAY['48470000-0000-4000-a000-000000000010'::uuid]
       FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-late@lead-fixture.org'),
    'P-09 I-4847-LIST-FINISH-REFRESHES the list''s new lead is in People at once, on the list');
  PERFORM pg_temp.p4847_assert(
    (SELECT (c.r).name FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-dnc@lead-fixture.org') = 'Dnc Lead',
    'P-09 a person outside the list is not rebuilt by the list finish');
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_list_send_has('e:p4847-late@lead-fixture.org'),
    'P-09 the list send resolved right after finish includes the new lead');
END
$after$;
COMMIT;

-- ─── P-10: Refresh only asks; the person panel refreshes that one person ───
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE public.leads SET name = 'Grace Renamed' WHERE email_key = 'p4847-form@lead-fixture.org';
UPDATE public.profiles SET display_name = 'P Account Renamed' WHERE id = '48470000-0000-4000-a000-000000000003';
COMMIT;
BEGIN;
DO $rq$
DECLARE
  v jsonb;
  v_at timestamptz := (SELECT refreshed_at FROM public.admin_people_cache_state WHERE id = 1);
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.p4847_as('48470000-0000-4000-a000-000000000001');
  v := public.admin_people_cache_request();
  PERFORM pg_temp.p4847_assert((v ->> 'requested')::boolean AND NOT (v ? 'refreshed'),
    'P-10 Refresh only records the request');
  PERFORM pg_temp.p4847_assert((public.admin_people_page('{}'::jsonb) ->> 'refresh_requested')::boolean,
    'P-10 People says a refresh is on its way');
  -- The person panel after a write: that one person, by key.
  v := public.admin_people_cache_refresh_keys(ARRAY['e:p4847-form@lead-fixture.org']);
  PERFORM pg_temp.p4847_assert((v ->> 'refreshed')::boolean AND (v ->> 'rows')::integer = 1,
    'P-10 the panel''s refresh rebuilds one row: ' || v::text);
  -- An account named by its email.
  v := public.admin_people_cache_refresh_keys(ARRAY['P4847-acct@mingla-fixture.org']);
  RESET ROLE;
  PERFORM pg_temp.p4847_assert((SELECT (c.r).name FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-form@lead-fixture.org') = 'Grace Renamed'
    AND (SELECT (c.r).name FROM public.admin_people_cache c WHERE c.person_key = 'u:48470000-0000-4000-a000-000000000003') = 'P Account Renamed',
    'P-10 the changed people are in the People rows straight after (by key, and an account by its email)');
  PERFORM pg_temp.p4847_assert((SELECT (c.r).name FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-dnc@lead-fixture.org') = 'Dnc Lead'
    AND (SELECT refreshed_at FROM public.admin_people_cache_state WHERE id = 1) IS NOT DISTINCT FROM v_at,
    'P-10 I-4847-REQUEST-REFRESH-TARGETED nobody else is rebuilt and the full refresh did not run');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.p4847_as('48470000-0000-4000-a000-000000000003');
  PERFORM pg_temp.p4847_assert(pg_temp.p4847_state($$SELECT public.admin_people_cache_refresh_keys(ARRAY['e:x@y.org'])$$) = '42501',
    'P-10 a non-admin cannot refresh anyone');
  RESET ROLE;
END
$rq$;
COMMIT;
SELECT public.admin_people_cache_tick() ->> 'refreshed' AS tick_after_request;
BEGIN READ ONLY;
DO $tk$
BEGIN
  PERFORM pg_temp.p4847_assert((SELECT s.requested_at <= s.refreshed_at FROM public.admin_people_cache_state s WHERE s.id = 1)
    AND (SELECT (c.r).name FROM public.admin_people_cache c WHERE c.person_key = 'e:p4847-dnc@lead-fixture.org') = 'Dnc Renamed',
    'P-10 the minutely job answers the request and refreshes everyone');
END
$tk$;
COMMIT;

-- ─── P-11: the targeted refresh equals the live rows, and drops a person who left ───
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE public.leads SET name = 'Grace Again' WHERE email_key = 'p4847-form@lead-fixture.org';
DELETE FROM public.lead_events WHERE lead_id IN (SELECT id FROM public.leads WHERE email_key = 'p4847-late@lead-fixture.org');
DELETE FROM public.leads WHERE email_key = 'p4847-late@lead-fixture.org';
COMMIT;
SELECT public.admin_people_cache_refresh_keys(ARRAY['e:p4847-form@lead-fixture.org', 'e:p4847-late@lead-fixture.org',
  'e:p4847-up@lead-fixture.org', 'u:48470000-0000-4000-a000-000000000003']) ->> 'rows' AS targeted_rows;
BEGIN READ ONLY;
DO $tg$
BEGIN
  PERFORM pg_temp.p4847_assert(NOT EXISTS (SELECT 1 FROM public.admin_people_cache WHERE person_key = 'e:p4847-late@lead-fixture.org'),
    'P-11 a person who is gone leaves the cache on a targeted refresh');
  PERFORM pg_temp.p4847_assert((SELECT count(*) FROM (
      SELECT c.person_key, (c.r)::text, c.via, c.via_label, c.upload_ids, c.card_value, c.email_status
        FROM public.admin_people_cache c
       WHERE c.person_key IN ('e:p4847-form@lead-fixture.org', 'e:p4847-up@lead-fixture.org', 'u:48470000-0000-4000-a000-000000000003')
      EXCEPT
      SELECT (l.r).person_key, (l.r)::text, l.via, l.via_label, l.upload_ids, l.card_value, l.email_status
        FROM public.admin_people_full_live() l) d) = 0,
    'P-11 the targeted rows equal the rows worked out for everyone');
END
$tg$;
COMMIT;

-- ─── P-12: a staff-only view counts the same in People and Email ───
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed_for_p12;
BEGIN;
DO $st$
DECLARE
  v_f jsonb;
  v_people bigint;
  v_email bigint;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOREACH v_f IN ARRAY ARRAY['{"who":["internal"]}'::jsonb, '{"who":"internal"}'::jsonb,
                             '{"who":["internal","lead"]}'::jsonb, '{"who":["lead"]}'::jsonb] LOOP
    v_people := (public.admin_people_filter_counts(jsonb_build_object('n', v_f)) ->> 'n')::bigint;
    v_email := (public.admin_audience_match_counts(jsonb_build_object('n',
                 jsonb_build_object('lists', '[]'::jsonb, 'exclude_lists', '[]'::jsonb, 'rules', jsonb_build_array(v_f))))
                 -> 'n' ->> 'matched')::bigint;
    PERFORM pg_temp.p4847_assert(v_people > 0 AND v_people = v_email,
      'P-12 I-4847-EMAIL-ONE-RULE ' || v_f::text || ' counts ' || v_people || ' in People and ' || v_email || ' in Email');
  END LOOP;
END
$st$;
ROLLBACK;

-- ─── P-13: timing at 3,000 people and a 2,000-row list (request paths stay well inside Admin's 3 s) ───
BEGIN;
SET LOCAL session_replication_role = replica;
DO $seed$
DECLARE
  v_list constant uuid := '48470000-0000-4000-a000-000000000099';
  v_event constant uuid := '48470000-0000-4000-a000-000000000098';
BEGIN
  -- 1,500 accounts (300 of them bought a ticket), 600 ticket buyers with no account, 900 form leads: 3,000 people.
  INSERT INTO auth.users(id, email, email_confirmed_at, created_at)
  SELECT md5('p4847t-a' || i)::uuid, 'p4847t-a' || i || '@seed-fixture.org', now(), now() - i * interval '1 hour'
    FROM generate_series(1, 1500) i;
  INSERT INTO public.profiles(id, email, display_name, has_completed_onboarding, is_seed, created_at)
  SELECT md5('p4847t-a' || i)::uuid, 'p4847t-a' || i || '@seed-fixture.org', 'Seed ' || i, i % 3 <> 0, false,
         now() - i * interval '1 hour'
    FROM generate_series(1, 1500) i;
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, payment_status, currency, total_cents,
                            source, payment_method, created_at)
  SELECT md5('p4847t-o' || i)::uuid, v_event,
         CASE WHEN i <= 300 THEN md5('p4847t-a' || i)::uuid END,
         CASE WHEN i <= 300 THEN 'p4847t-a' || i ELSE 'p4847t-b' || i END || '@seed-fixture.org',
         'Buyer ' || i, 'paid', 'GBP', 2500, 'legacy', 'online_card', now() - i * interval '1 hour'
    FROM generate_series(1, 900) i;
  INSERT INTO public.tickets(order_id, ticket_type_id, event_id, qr_code, holder_email)
  SELECT md5('p4847t-o' || i)::uuid, v_event, v_event, 'p4847t-qr-' || i, NULL
    FROM generate_series(1, 900) i;
  INSERT INTO public.leads(email_key, name, primary_label, labels, sources, marketing_consent, consent_at,
                           first_seen_at, last_seen_at)
  SELECT 'p4847t-l' || i || '@seed-fixture.org', 'Lead ' || i, 'host', ARRAY['host'], ARRAY['form'], i % 2 = 0,
         CASE WHEN i % 2 = 0 THEN now() - i * interval '1 hour' END,
         now() - i * interval '1 hour', now() - i * interval '1 hour'
    FROM generate_series(1, 900) i;
  INSERT INTO public.lead_events(lead_id, source, source_table, source_id, label, occurred_at)
  SELECT l.id, 'form', 'form_submissions', gen_random_uuid(), 'host', l.first_seen_at
    FROM public.leads l WHERE l.email_key LIKE 'p4847t-l%';

  -- A 2,000-row list: 1,000 new people (added as leads), 500 accounts and 500 leads already in People.
  INSERT INTO public.admin_audience_lists(id, name, source, built_by, created_by, rows_total, matched, added, created_at)
  VALUES (v_list, 'P4847 timing list', 'csv', 'p4847-admin@mingla-fixture.org', 'p4847-admin@mingla-fixture.org', 2000, 2000, 1000, now());
  INSERT INTO public.admin_audience_list_members(list_id, revision, row_no, input_email, status, person_key, matched_email)
  SELECT v_list, 1, i, e, 'matched', k, e
    FROM (SELECT i, 'p4847t-n' || i || '@seed-fixture.org' AS e, 'e:p4847t-n' || i || '@seed-fixture.org' AS k
            FROM generate_series(1, 1000) i
          UNION ALL
          SELECT 1000 + i, 'p4847t-a' || i || '@seed-fixture.org', 'u:' || md5('p4847t-a' || i)::uuid::text
            FROM generate_series(1, 500) i
          UNION ALL
          SELECT 1500 + i, 'p4847t-l' || i || '@seed-fixture.org', 'e:p4847t-l' || i || '@seed-fixture.org'
            FROM generate_series(1, 500) i) x(i, e, k);
END
$seed$;
COMMIT;
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed_3000;
-- The list's 1,000 new people arrive after the last refresh, as a list build adds them.
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO public.leads(email_key, name, primary_label, labels, sources, first_seen_at, last_seen_at)
SELECT 'p4847t-n' || i || '@seed-fixture.org', 'New ' || i, 'host', ARRAY['host'], ARRAY['admin_list'], now(), now()
  FROM generate_series(1, 1000) i;
INSERT INTO public.lead_events(lead_id, source, source_table, source_id, label, occurred_at)
SELECT l.id, 'admin_list', 'admin_audience_list_members', m.id, 'host', now()
  FROM public.leads l
  JOIN public.admin_audience_list_members m
    ON m.list_id = '48470000-0000-4000-a000-000000000099' AND m.matched_email = l.email_key
 WHERE l.email_key LIKE 'p4847t-n%';
COMMIT;
ANALYZE;

BEGIN;
DO $tm$
DECLARE
  v_t timestamptz;
  v_full_ms integer;
  v_one_ms integer;
  v_list_ms integer;
  v_send_ms integer;
  v_send_n bigint;
  v jsonb;
BEGIN
  v_full_ms := (SELECT refresh_ms FROM public.admin_people_cache_state WHERE id = 1);
  PERFORM pg_temp.p4847_as('48470000-0000-4000-a000-000000000001');
  v_t := clock_timestamp();
  v := public.admin_people_cache_refresh_keys(ARRAY['u:' || md5('p4847t-a7')::uuid::text]);
  v_one_ms := (extract(epoch FROM clock_timestamp() - v_t) * 1000)::integer;
  PERFORM pg_temp.p4847_assert((v ->> 'rows')::integer = 1, 'P-13 the panel''s refresh rebuilt one person');
  v_t := clock_timestamp();
  v := public.admin_audience_list_finish('48470000-0000-4000-a000-000000000099');
  v_list_ms := (extract(epoch FROM clock_timestamp() - v_t) * 1000)::integer;
  PERFORM pg_temp.p4847_assert((v ->> 'rows')::integer = 2000, 'P-13 the list finish rebuilt the list''s 2,000 people: ' || v::text);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_t := clock_timestamp();
  SELECT count(*) INTO v_send_n FROM public.admin_audience_resolve(jsonb_build_object(
           'lists', jsonb_build_array(jsonb_build_object('id', '48470000-0000-4000-a000-000000000099', 'revision', 1)),
           'exclude_lists', '[]'::jsonb, 'rules', '[]'::jsonb));
  v_send_ms := (extract(epoch FROM clock_timestamp() - v_t) * 1000)::integer;
  RAISE NOTICE 'TIMING people=% full_refresh_ms=% one_person_ms=% list_2000_finish_ms=% list_send_resolve_ms=%',
    (SELECT count(*) FROM public.admin_people_cache), v_full_ms, v_one_ms, v_list_ms, v_send_ms;
  PERFORM pg_temp.p4847_assert(v_send_n = 2000, 'P-13 the live list send reaches all 2,000 people (' || v_send_n || ')');
  PERFORM pg_temp.p4847_assert(v_one_ms < 400, 'P-13 one person''s refresh takes ' || v_one_ms || ' ms (under 400)');
  PERFORM pg_temp.p4847_assert(v_list_ms < 1200, 'P-13 a 2,000-row list finish takes ' || v_list_ms || ' ms (under 1,200)');
END
$tm$;
COMMIT;
BEGIN READ ONLY;
DO $eq$
BEGIN
  PERFORM pg_temp.p4847_assert((SELECT count(*) FROM (
      SELECT c.person_key, (c.r)::text, c.via, c.via_label, c.upload_ids, c.card_value, c.email_status
        FROM public.admin_people_cache c WHERE c.person_key LIKE '%p4847t-n%'
      EXCEPT
      SELECT (l.r).person_key, (l.r)::text, l.via, l.via_label, l.upload_ids, l.card_value, l.email_status
        FROM public.admin_people_full_live() l) d) = 0
    AND (SELECT count(*) FROM public.admin_people_cache c WHERE c.person_key LIKE 'e:p4847t-n%') = 1000,
    'P-13 the list''s 1,000 new people are in People, equal to the rows worked out for everyone');
END
$eq$;
COMMIT;
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.lead_events WHERE lead_id IN (SELECT id FROM public.leads WHERE email_key LIKE 'p4847t-%');
DELETE FROM public.leads WHERE email_key LIKE 'p4847t-%';
DELETE FROM public.admin_audience_list_members WHERE list_id = '48470000-0000-4000-a000-000000000099';
DELETE FROM public.admin_audience_lists WHERE id = '48470000-0000-4000-a000-000000000099';
DELETE FROM public.tickets WHERE qr_code LIKE 'p4847t-qr-%';
DELETE FROM public.orders WHERE event_id = '48470000-0000-4000-a000-000000000098';
DELETE FROM public.profiles WHERE email LIKE 'p4847t-a%';
DELETE FROM auth.users WHERE email LIKE 'p4847t-a%';
COMMIT;

-- ─── Remove the fixtures ───
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.lead_events WHERE lead_id IN (SELECT id FROM public.leads WHERE email_key LIKE '%p4847%');
DELETE FROM public.leads WHERE email_key LIKE '%p4847%';
DELETE FROM public.marketing_email_events WHERE svix_id = 'p4847-bounce-1';
DELETE FROM public.crm_record_identifiers WHERE record_id IN ('48470000-0000-4000-a000-000000000020', '48470000-0000-4000-a000-000000000021');
DELETE FROM public.crm_records WHERE id IN ('48470000-0000-4000-a000-000000000020', '48470000-0000-4000-a000-000000000021');
DELETE FROM public.admin_audience_list_members WHERE list_id = '48470000-0000-4000-a000-000000000010';
DELETE FROM public.admin_audience_lists WHERE id = '48470000-0000-4000-a000-000000000010';
DELETE FROM public.profiles WHERE id IN ('48470000-0000-4000-a000-000000000001', '48470000-0000-4000-a000-000000000002', '48470000-0000-4000-a000-000000000003');
DELETE FROM public.admin_users WHERE email IN ('p4847-admin@mingla-fixture.org', 'p4847-owner@mingla-fixture.org');
DELETE FROM auth.users WHERE id IN ('48470000-0000-4000-a000-000000000001', '48470000-0000-4000-a000-000000000002', '48470000-0000-4000-a000-000000000003');
COMMIT;
SELECT public.admin_people_cache_refresh() ->> 'refreshed' AS refreshed_after_cleanup;
