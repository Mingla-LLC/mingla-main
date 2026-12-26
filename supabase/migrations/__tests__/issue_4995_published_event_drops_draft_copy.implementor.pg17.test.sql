-- #4995 — a published event keeps no copy of its host draft.
--
-- MINGLA-INVARIANT: I-4995-PUBLISHED-EVENT-NO-DRAFT-COPY | issue #4995 | no published event stores or publicly returns the host's unpublished copy, at the top level or inside business_event.theme; the host's own load, edit and unpublish keep the address.
--
-- FAILS-ON-REVERT: without 20290321104995, T1 is red on the first signed-out read.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4995 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;
-- The street, the map place id or the pin.
CREATE FUNCTION pg_temp.leaks(p text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p, '') ~ '(Secret Street|ChIJ4995|6\.45123|3\.39123)' $$;

CREATE TEMP TABLE ev(k text PRIMARY KEY, id uuid, slug text);
CREATE TEMP TABLE seen(who text, path text, k text, body text);
GRANT ALL ON ev, seen TO anon, authenticated;

INSERT INTO auth.users(id, email) VALUES
  ('49954000-0000-4000-8000-000000000001', 'i4995d-owner@example.test'),
  ('49954000-0000-4000-8000-000000000003', 'i4995d-stranger@example.test');
INSERT INTO public.creator_accounts(id) VALUES ('49954000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id, account_id, name, slug, default_currency)
VALUES ('49954000-0000-4000-8000-000000000002', '49954000-0000-4000-8000-000000000001',
  'Issue 4995d', 'issue-4995d', 'USD');

-- The Host app's payload: the draft inside its own theme.
CREATE FUNCTION pg_temp.payload(p_title text, p_hide boolean) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('title', p_title, 'timezone', 'UTC', 'format', 'in_person',
    'location_text', 'Test Hall · 12 Secret Street, Lagos',
    'theme', jsonb_build_object('coverHue', 25, 'business_draft', jsonb_strip_nulls(jsonb_build_object(
      'format', 'in_person', 'isRsvp', true, 'tickets', '[]'::jsonb,
      'when', jsonb_build_object('date', '2035-08-31', 'doorsOpen', '19:00', 'endsAt', '23:00', 'timezone', 'UTC'),
      'location', jsonb_build_object('venueName', 'Test Hall', 'address', '12 Secret Street, Lagos'),
      'locationGeo', jsonb_build_object('lat', 6.45123, 'lng', 3.39123),
      'locationProviderPlaceId', 'ChIJ4995place', 'city', 'Lagos',
      'hideAddressUntilTicket', p_hide, 'requestedVisibility', 'public',
      'partyTypes', '["themed-party"]'::jsonb, 'rsvpApprovalMode', 'manual')))) $$;

-- hid: address hidden. unset: no choice made, so hidden. open: address shown.
DO $publish$
DECLARE r record; v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '49954000-0000-4000-8000-000000000001', true);
  FOR r IN SELECT * FROM (VALUES ('hid', true), ('unset', NULL), ('open', false)) x(k, hide) LOOP
    v := public.business_create_rsvp_draft_graph('49954000-0000-4000-8000-000000000002',
      pg_temp.payload('Check ' || r.k, r.hide), gen_random_uuid());
    PERFORM pg_temp.ok((SELECT theme #> '{business_draft,theme,business_draft}' IS NOT NULL
        FROM public.events WHERE id = (v #>> '{event,id}')::uuid),
      'T0 ' || r.k || ': the draft carries a copy of itself, as in production');
    PERFORM public.business_publish_rsvp_graph((v #>> '{event,id}')::uuid, gen_random_uuid());
    INSERT INTO ev SELECT r.k, id, slug FROM public.events WHERE id = (v #>> '{event,id}')::uuid;
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*) = 3 FROM ev JOIN public.events e USING (id)
    WHERE e.status = 'scheduled' AND e.visibility = 'public'), 'T0 all three published');
END;
$publish$;

-- Every public read, as the given caller.
CREATE FUNCTION pg_temp.look(p_who text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  DELETE FROM seen WHERE who = p_who;
  FOR r IN SELECT * FROM ev LOOP
    INSERT INTO seen SELECT p_who, 'table', r.k, e.theme::text FROM public.events e WHERE e.id = r.id;
    INSERT INTO seen SELECT p_who, 'filter', r.k, 'Secret Street found' FROM public.events e
      WHERE e.id = r.id AND e.theme #>> '{business_event,theme,business_draft,location,address}' LIKE '12 %';
    INSERT INTO seen SELECT p_who, 'page', r.k, public.pg_public_rsvp_by_slug('issue-4995d', r.slug)::text;
    INSERT INTO seen SELECT p_who, 'public_view', r.k, to_jsonb(v)::text FROM public.events_public_view v WHERE v.id = r.id;
    INSERT INTO seen SELECT p_who, 'business_view', r.k, to_jsonb(v)::text FROM public.business_public_events_view v WHERE v.id = r.id;
  END LOOP;
  INSERT INTO seen SELECT p_who, 'brand', 'hid', jsonb_agg(to_jsonb(b))::text FROM public.pg_public_brand_upcoming('issue-4995d', NULL, 50) b;
END $$;

-- What every caller must see after publish, after an edit and after a clean-up.
CREATE FUNCTION pg_temp.judge(p_step text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w text; p text; r record;
BEGIN
  FOREACH w IN ARRAY ARRAY['anon', 'stranger'] LOOP
    FOREACH p IN ARRAY ARRAY['table', 'page', 'public_view', 'business_view'] LOOP
      FOR r IN SELECT k FROM ev LOOP
        -- 20290323104995: a signed-in stranger gets no raw row for a hidden address.
        IF w = 'stranger' AND p = 'table' AND r.k <> 'open' THEN
          PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen s WHERE s.who = w AND s.path = p AND s.k = r.k),
            format('%s %s/%s/%s has no raw row', p_step, w, p, r.k));
          CONTINUE;
        END IF;
        PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(body IS NOT NULL AND body LIKE '%Test Hall%')
            FROM seen s WHERE s.who = w AND s.path = p AND s.k = r.k), format('%s %s/%s/%s read back', p_step, w, p, r.k));
        PERFORM pg_temp.ok((SELECT bool_and(body NOT LIKE '%business_draft%')
            FROM seen s WHERE s.who = w AND s.path = p AND s.k = r.k), format('%s %s/%s/%s has no draft copy', p_step, w, p, r.k));
        PERFORM pg_temp.ok((SELECT bool_and(pg_temp.leaks(body) = (r.k = 'open'))
            FROM seen s WHERE s.who = w AND s.path = p AND s.k = r.k), format('%s %s/%s/%s address %s', p_step, w, p, r.k,
              CASE WHEN r.k = 'open' THEN 'shown' ELSE 'hidden' END));
      END LOOP;
    END LOOP;
    PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen WHERE who = w AND path = 'filter'), format('%s %s cannot search by the address', p_step, w));
    PERFORM pg_temp.ok((SELECT body LIKE '%Check hid%' AND body NOT LIKE '%business_draft%'
        FROM seen WHERE who = w AND path = 'brand'), format('%s %s brand page has no draft copy', p_step, w));
  END LOOP;
END $$;

SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
SELECT pg_temp.look('anon');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '49954000-0000-4000-8000-000000000003', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.look('stranger');
RESET ROLE;
SELECT pg_temp.judge('T1 published');

-- T2: events stored before the fix. Put the old theme back with the trigger off,
-- then run the cleaner the migration runs.
DO $legacy$
DECLARE v_notices bigint; v_n integer;
BEGIN
  ALTER TABLE public.events DISABLE TRIGGER USER;
  UPDATE public.events e SET theme = jsonb_set(e.theme, '{business_event,theme}',
    COALESCE(e.theme #> '{business_event,theme}', '{}') || (pg_temp.payload(e.title, true) -> 'theme'))
   WHERE e.id IN (SELECT id FROM ev);
  ALTER TABLE public.events ENABLE TRIGGER USER;
  -- One event has no private row yet, as in production.
  DELETE FROM public.event_withheld_location WHERE event_id = (SELECT id FROM ev WHERE k = 'open');
  PERFORM pg_temp.ok((SELECT bool_and(theme::text LIKE '%business_draft%') FROM ev JOIN public.events USING (id)), 'T2 old rows are back');
  -- The public read is closed even before the stored rows are cleaned.
  PERFORM pg_temp.ok((SELECT NOT bool_or(public.issue_2489_public_theme(theme)::text LIKE '%business_draft%')
    FROM ev JOIN public.events USING (id)), 'T2 the public theme alone drops it');
  SELECT (SELECT count(*) FROM public.event_edit_notices) + (SELECT count(*) FROM public.event_edit_notice_pending) INTO v_notices;
  v_n := public.issue_4420_backfill_event_withheld_location();
  PERFORM pg_temp.ok(v_n >= 3, 'T2 the cleaner reached all three');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.event_edit_notices) + (SELECT count(*) FROM public.event_edit_notice_pending) = v_notices, 'T2 no edit notice for guests');
  PERFORM pg_temp.ok((SELECT count(*) = 3 AND bool_and(w.business_draft #>> '{location,address}' = '12 Secret Street, Lagos')
    FROM ev JOIN public.event_withheld_location w ON w.event_id = ev.id), 'T2 the old copy is kept privately');
  PERFORM pg_temp.ok((SELECT bool_and(theme #>> '{business_event,theme,coverHue}' = '25') FROM ev JOIN public.events USING (id)),
    'T2 the rest of the inner theme stays');
  PERFORM pg_temp.ok(public.issue_4420_backfill_event_withheld_location() = 0, 'T2 running it again changes nothing');
END;
$legacy$;
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
SELECT pg_temp.look('anon');
SELECT pg_temp.ok(NOT has_table_privilege('anon', 'public.event_withheld_location', 'SELECT'), 'T2 signed out cannot read the private table');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '49954000-0000-4000-8000-000000000003', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.look('stranger');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.event_withheld_location), 'T2 a stranger reads nothing from the private table');
RESET ROLE;
SELECT pg_temp.judge('T2 cleaned');

-- T3: the host keeps the address: load, save, unpublish to draft.
SELECT set_config('request.jwt.claim.sub', '49954000-0000-4000-8000-000000000001', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok((SELECT bool_and(m.management_theme #>> '{business_event,location,address}' = '12 Secret Street, Lagos')
  FROM ev JOIN public.business_management_events_view m ON m.id = ev.id), 'T3 the host editor loads the street');
RESET ROLE;
DO $host$
DECLARE v_id uuid := (SELECT id FROM ev WHERE k = 'hid'); v_theme jsonb;
BEGIN
  -- A save that sends the old shape back cannot store the copy again.
  SELECT theme INTO v_theme FROM public.events WHERE id = v_id;
  UPDATE public.events SET title = 'Check hid', theme = jsonb_set(v_theme, '{business_event,theme,business_draft}',
    pg_temp.payload('x', true) #> '{theme,business_draft}') WHERE id = v_id;
  PERFORM pg_temp.ok((SELECT theme = v_theme FROM public.events WHERE id = v_id), 'T3 a save cannot put the copy back');
  PERFORM public.business_unpublish_rsvp_to_draft(v_id);
  PERFORM pg_temp.ok((SELECT status = 'draft' AND theme #>> '{business_draft,location,address}' = '12 Secret Street, Lagos'
    FROM public.events WHERE id = v_id), 'T3 back to draft with the street');
  PERFORM public.business_publish_rsvp_graph(v_id, gen_random_uuid());
  PERFORM pg_temp.ok((SELECT status = 'scheduled' AND NOT pg_temp.leaks(theme::text) AND theme::text NOT LIKE '%business_draft%'
    FROM public.events WHERE id = v_id), 'T3 published again without the copy');
END;
$host$;

-- T4: odd shapes pass through untouched and never raise.
DO $odd$
DECLARE t jsonb;
BEGIN
  FOREACH t IN ARRAY ARRAY['null', '[]', '"x"', '1', '{}', '{"business_event":null}', '{"business_event":[1]}',
    '{"business_event":"x"}', '{"business_event":{"theme":null}}', '{"business_event":{"theme":[{"business_draft":1}]}}',
    '{"business_event":{"theme":"x"}}', '{"business_event":{"theme":{"coverHue":1}}}']::jsonb[] LOOP
    PERFORM pg_temp.ok(public.issue_4995_theme_without_inner_draft(t) = t, 'T4 unchanged: ' || t::text);
    PERFORM public.issue_2489_public_theme(t);
  END LOOP;
  PERFORM pg_temp.ok(public.issue_2489_public_theme(NULL) IS NULL, 'T4 no theme');
END;
$odd$;
ROLLBACK;
