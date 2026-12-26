-- MINGLA-INVARIANT: I-4995-RAW-EVENT-ADDRESS-RULE | issue #4995 | a signed-in reader gets a raw events row that stores a withheld address only when they may have that address; every listed event keeps its dates and ticket types readable.
-- #4995 — the raw events table follows the event's address rule for signed-in readers.
--
-- FAILS-ON-REVERT: without 20290323104995, T1 is red on the stranger's first read.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4995 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;
CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('49955000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- who may have which address. Everyone not listed is a stranger to that event.
CREATE TEMP TABLE person(k text PRIMARY KEY, id uuid);
INSERT INTO person SELECT k, pg_temp.u(n) FROM (VALUES
  ('owner', 1), ('stranger', 2), ('buyer', 3), ('refunded', 4), ('going', 5), ('pending', 6),
  ('denied', 7), ('maybe', 8), ('plusone', 9), ('plusone_pending', 10), ('scanner', 11),
  ('scanner_removed', 12), ('admin', 13), ('plusone_unclaimed', 14)) x(k, n);
CREATE TEMP TABLE ev(k text PRIMARY KEY, id uuid, secret boolean, listed boolean);
INSERT INTO ev SELECT k, pg_temp.u(n), secret, listed FROM (VALUES
  ('tix', 101, true, true), ('tix_unset', 102, true, true), ('rsvp', 103, true, true),
  ('pin_only', 104, true, true), ('open', 105, false, true), ('no_address', 106, false, true),
  ('trip', 107, false, true), ('experience', 108, false, true), ('unlisted', 109, true, false),
  ('ended', 110, true, true)) x(k, n, secret, listed);
CREATE TEMP TABLE seen(who text, path text, k text, body text);
GRANT ALL ON ev, person, seen TO anon, authenticated;

INSERT INTO auth.users(id, email) SELECT id, 'i4995s-' || k || '@example.test' FROM person;
INSERT INTO public.creator_accounts(id) VALUES (pg_temp.u(1));
INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u(50), pg_temp.u(1), 'Issue 4995s', 'issue-4995s', 'USD');
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility,
    timezone, published_at, location_text, location_geo, theme)
  SELECT ev.id, pg_temp.u(50), pg_temp.u(1), 'Check ' || k, 'i4995s-' || replace(k, '_', '-'),
    CASE WHEN k IN ('rsvp', 'trip', 'experience') THEN k ELSE 'event' END,
    CASE WHEN k = 'ended' THEN 'ended' ELSE 'scheduled' END,
    CASE WHEN listed THEN 'public' ELSE 'hidden' END, 'UTC', now(),
    CASE WHEN k NOT IN ('pin_only', 'no_address') THEN 'Hall · 12 Secret Street' END,
    CASE WHEN k <> 'no_address' THEN point(3.39123, 6.45123) END,
    jsonb_build_object('business_event', CASE WHEN k = 'tix_unset' THEN '{}'::jsonb
      ELSE jsonb_build_object('hideAddressUntilTicket', k <> 'open') END)
  FROM ev;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT id, now() + interval '30 days', now() + interval '31 days', 'UTC', true FROM ev
   WHERE NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = ev.id);
INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, currency, quantity_total)
  SELECT id, 'General', 0, true, 'USD', 10 FROM ev;
INSERT INTO public.ticket_types(event_id, name, price_cents, is_free, currency, quantity_total, is_hidden)
  SELECT id, 'Secret tier', 0, true, 'USD', 10, true FROM ev WHERE k = 'tix';

-- No contact on the order, so the purchase-owner check (#4063) keeps the buyer as given.
INSERT INTO public.orders(event_id, buyer_user_id, buyer_name, source, payment_status, total_cents, currency)
  SELECT ev.id, p.id, p.k, 'manual_import',
         CASE p.k WHEN 'buyer' THEN 'paid' ELSE 'refunded' END, 0, 'USD'
    FROM ev, person p WHERE p.k IN ('buyer', 'refunded') AND ev.k IN ('tix', 'unlisted', 'ended');
INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, guest_email, rsvp_status, approval_status, plus_count)
  SELECT pg_temp.u(200 + n), pg_temp.u(103), p.id, p.k, 'i4995s-' || p.k || '@example.test', s, a, 1
    FROM (VALUES ('going', 1, 'going', 'approved'), ('pending', 2, 'going', 'pending'),
                 ('denied', 3, 'going', 'denied'), ('maybe', 4, 'maybe', 'approved')) x(k, n, s, a)
    JOIN person p USING (k);
INSERT INTO public.event_rsvp_guests(rsvp_id, name, email, matched_user_id, claimed_at)
  VALUES (pg_temp.u(201), 'plus one', 'i4995s-plusone@example.test', pg_temp.u(9), now()),
         (pg_temp.u(201), 'unclaimed', 'i4995s-plusone_unclaimed@example.test', pg_temp.u(14), NULL),
         (pg_temp.u(202), 'plus one', 'i4995s-plusone_pending@example.test', pg_temp.u(10), now());
INSERT INTO public.event_scanners(event_id, user_id, assigned_by, removed_at)
  VALUES (pg_temp.u(101), pg_temp.u(11), pg_temp.u(1), NULL),
         (pg_temp.u(101), pg_temp.u(12), pg_temp.u(1), now());
INSERT INTO public.admin_users(email, status) VALUES ('i4995s-admin@example.test', 'active');

-- Every direct read, as one caller.
CREATE FUNCTION pg_temp.look(p_who text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO seen SELECT p_who, 'table', ev.k, concat_ws('|', e.location_text, e.location_geo::text)
    FROM ev JOIN public.events e USING (id);
  INSERT INTO seen SELECT p_who, 'filter', ev.k, 'found' FROM ev JOIN public.events e USING (id)
    WHERE e.location_text LIKE '%Secret%' OR e.location_geo ~= point(3.39123, 6.45123);
  INSERT INTO seen SELECT p_who, 'master_view', ev.k, v.location_text
    FROM ev JOIN public.events_with_master_date_view v USING (id);
  INSERT INTO seen SELECT p_who, 'management_view', ev.k, to_jsonb(v)::text
    FROM ev JOIN public.business_management_events_view v USING (id);
END $$;
-- Reads that must keep working for every caller.
CREATE FUNCTION pg_temp.look_public(p_who text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO seen SELECT p_who, 'dates', ev.k, count(*)::text FROM ev JOIN public.event_dates d ON d.event_id = ev.id GROUP BY ev.k;
  INSERT INTO seen SELECT p_who, 'prices', ev.k, string_agg(t.name, ',') FROM ev JOIN public.ticket_types t ON t.event_id = ev.id GROUP BY ev.k;
  INSERT INTO seen SELECT p_who, 'public_view', ev.k, to_jsonb(v)::text FROM ev JOIN public.events_public_view v USING (id);
  INSERT INTO seen SELECT p_who, 'business_view', ev.k, to_jsonb(v)::text FROM ev JOIN public.business_public_events_view v USING (id);
  INSERT INTO seen SELECT p_who, 'brand', '-', b.slug FROM public.brands b WHERE b.slug = 'issue-4995s';
END $$;

DO $run$
DECLARE p record;
BEGIN
  FOR p IN SELECT * FROM person LOOP
    PERFORM set_config('request.jwt.claim.sub', p.id::text, true),
            set_config('request.jwt.claims', jsonb_build_object('sub', p.id, 'role', 'authenticated',
              'email', 'i4995s-' || p.k || '@example.test')::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM pg_temp.look(p.k), pg_temp.look_public(p.k);
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  SET LOCAL ROLE authenticated; PERFORM pg_temp.look('no_id'), pg_temp.look_public('no_id'); RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  SET LOCAL ROLE anon; PERFORM pg_temp.look_public('anon');
  INSERT INTO seen SELECT 'anon', 'title', ev.k, e.title FROM ev JOIN public.events e USING (id); RESET ROLE;
END $run$;

-- Who may have which withheld address.
CREATE TEMP TABLE may(who text, k text);
INSERT INTO may
  SELECT w, ev.k FROM ev, unnest(ARRAY['owner', 'admin']) w WHERE secret
  UNION ALL SELECT w, k FROM unnest(ARRAY['buyer', 'refunded']) w, unnest(ARRAY['tix', 'unlisted', 'ended']) k
  UNION ALL VALUES ('going', 'rsvp'), ('plusone', 'rsvp'), ('scanner', 'tix');

DO $judge$
DECLARE r record; v_n int;
BEGIN
  -- T1: the strangers first, so a revert is red on the first line.
  FOR r IN SELECT p.k who, ev.*, EXISTS (SELECT 1 FROM may m WHERE m.who = p.k AND m.k = ev.k) allowed,
                  path
             FROM (SELECT k FROM person UNION ALL SELECT 'no_id') p, ev, unnest(ARRAY['table', 'master_view', 'filter']) path
            ORDER BY (p.k = 'stranger') DESC, p.k, ev.k LOOP
    v_n := (SELECT count(*) FROM seen s WHERE s.who = r.who AND s.path = r.path AND s.k = r.k);
    IF r.secret THEN
      PERFORM pg_temp.ok((v_n = 1) = r.allowed, format('T1 %s/%s/%s withheld address %s', r.who, r.path, r.k,
        CASE WHEN r.allowed THEN 'kept' ELSE 'not readable' END));
    ELSIF r.path <> 'filter' THEN
      PERFORM pg_temp.ok(v_n = 1, format('T1 %s/%s/%s still readable', r.who, r.path, r.k));
    END IF;
  END LOOP;
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen s JOIN ev USING (k) WHERE s.path = 'management_view' AND ev.secret
      AND NOT EXISTS (SELECT 1 FROM may m WHERE m.who = s.who AND m.k = s.k)), 'T1 the host list view follows the same rule');
  PERFORM pg_temp.ok((SELECT body LIKE '%12 Secret Street%3.39123%' FROM seen WHERE who = 'buyer' AND path = 'table' AND k = 'tix'),
    'T1 a buyer reads the street and pin of their own booking');

  -- T2: dates, prices, public views and the brand stay readable to everyone.
  FOR r IN SELECT p.k who, ev.k, path FROM (SELECT k FROM person UNION ALL VALUES ('no_id'), ('anon')) p, ev,
                  unnest(ARRAY['dates', 'prices', 'public_view', 'business_view']) path
            WHERE ev.listed AND NOT (ev.k = 'ended' AND path = 'public_view') LOOP
    PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM seen s WHERE s.who = r.who AND s.path = r.path AND s.k = r.k)
      OR (r.path = 'business_view' AND NOT EXISTS (SELECT 1 FROM seen s WHERE s.who = 'anon' AND s.path = r.path AND s.k = r.k)),
      format('T2 %s reads %s of %s', r.who, r.path, r.k));
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*) = 16 FROM seen WHERE path = 'brand'), 'T2 everyone reads the brand');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen s JOIN ev USING (k)
      WHERE s.path IN ('public_view', 'business_view') AND ev.secret AND s.body ~ '(Secret Street|6\.45123)'),
    'T2 public views never carry a withheld address');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen WHERE path = 'prices' AND body LIKE '%Secret tier%'
      AND who NOT IN ('owner', 'admin')), 'T2 a hidden ticket type stays hidden');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM seen WHERE k = 'unlisted' AND path IN ('dates', 'prices', 'public_view', 'business_view')
      AND who IN ('stranger', 'going', 'scanner', 'no_id', 'anon')), 'T2 an unlisted event gains no reader');

  -- T3: signed-out reads are unchanged: the row, never the two columns.
  PERFORM pg_temp.ok((SELECT count(*) = 9 FROM seen WHERE who = 'anon' AND path = 'title'), 'T3 signed-out readers keep every listed row');
  PERFORM pg_temp.ok(NOT has_column_privilege('anon', 'public.events', 'location_text', 'SELECT')
    AND NOT has_column_privilege('anon', 'public.events', 'location_geo', 'SELECT'), 'T3 signed-out readers hold neither column');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.issue_4995_event_is_listed(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4995_caller_may_have_address(uuid)', 'EXECUTE'), 'T3 anon cannot call the new lookups');
END $judge$;

-- T4: the state decides, not the past: approval opens the address, losing it closes it.
DO $state$
DECLARE v int; s record;
BEGIN
  FOR s IN SELECT * FROM (VALUES ('going', 'approved', 1), ('not_going', 'approved', 0), ('waitlisted', 'approved', 0), ('going', 'denied', 0)) x(st, ap, want) LOOP
    PERFORM set_config('request.jwt.claims', '{}', true), set_config('request.jwt.claim.sub', '', true);
    UPDATE public.event_rsvps SET rsvp_status = s.st, approval_status = s.ap WHERE id = pg_temp.u(202);
    PERFORM set_config('request.jwt.claim.sub', pg_temp.u(6)::text, true),
            set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.u(6), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v FROM public.events WHERE id = pg_temp.u(103) AND location_text IS NOT NULL;
    RESET ROLE;
    PERFORM pg_temp.ok(v = s.want, format('T4 %s and %s: %s', s.st, s.ap, CASE s.want WHEN 1 THEN 'address opens' ELSE 'address closed' END));
  END LOOP;
END $state$;

-- T5: the host's own write still returns its row, and a stranger still cannot write.
DO $write$
DECLARE v int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u(1)::text, true),
          set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.u(1), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  WITH w AS (UPDATE public.events SET title = 'Check renamed' WHERE id = pg_temp.u(101) RETURNING location_text) SELECT count(location_text) INTO v FROM w;
  RESET ROLE;
  PERFORM pg_temp.ok(v = 1, 'T5 the host edits and reads back the row');
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u(2)::text, true),
          set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.u(2), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  WITH w AS (UPDATE public.events SET title = 'x' WHERE id = pg_temp.u(101) RETURNING 1) SELECT count(*) INTO v FROM w;
  RESET ROLE;
  PERFORM pg_temp.ok(v = 0, 'T5 a stranger writes nothing');
END $write$;
ROLLBACK;
