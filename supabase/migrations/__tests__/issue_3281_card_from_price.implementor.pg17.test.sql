-- Issue #3281 bundle 6: a card's "From" price is a price someone can buy.
-- Migration 20290318003281_issue_3281_card_from_price.sql adds
-- issue_3281_card_from_price_cents and points four public readers at it:
-- pg_public_brand_offering_section, pg_public_brand_upcoming,
-- pg_public_experiences_by_brand and pg_brand_experiences_for_place.
-- Run after the full chain on PostgreSQL 17; everything rolls back.
--   P1 the price rule, case by case (c01-c25), on the helper AND on each of
--      the four readers called as anon (one experience per case, so every
--      reader returns it): open tiers first, then tiers not yet ended, then
--      all; window edges in both steps; hidden, paused and deleted tiers
--      ignored; free tiers; no tier. Unchanged on purpose and pinned: a
--      door-only tier (c21), a sold-out tier (c24) and an approval tier
--      (c25) still count.
--   P2 is_free is unchanged for every case.
--   P3 an 'event' row and a tier-less RSVP row through the two brand readers;
--      the happening_now and past sections.
--   P4 the rows the readers hide stay hidden (draft, hidden, deleted, a
--      paid event of a brand that cannot collect) and a free event of that
--      brand still shows.
--   P5 the helper: not SECURITY DEFINER, STABLE, empty search_path, bigint;
--      anon and authenticated cannot call it, service_role can.
--   P6 the four readers keep SECURITY DEFINER, STABLE, search_path, their
--      exact grants and their result columns; authenticated reads them too.
--   P7 the case set tells the old rule from the new one: the old subquery
--      answers differently on c02, c03, c06, c08, c10, c16, c22 and c23.
--   P8 the Mingla Sites offerings feed, which reads the Experiences rail's
--      price, carries the new price for an experience.
-- MINGLA-INVARIANT: I-3281-CARD-FROM-PRICE | issue #3281 | price_from_cents from pg_public_brand_offering_section, pg_public_brand_upcoming, pg_public_experiences_by_brand and pg_brand_experiences_for_place comes from issue_3281_card_from_price_cents: over tiers not deleted, hidden or paused, the lowest price among tiers on sale now (sale_start_at NULL or <= now(), sale_end_at NULL or > now()); if none, among tiers whose sales have not ended; if none, among all. Those four readers call it and never take min(price_cents) themselves.
-- FAILS-ON-REVERT: a reader back on min(tt.price_cents) -> P1 c02, c03, c06,
-- c08, c10, c16, c22 for that reader; step 2 (not yet ended) removed -> c06,
-- c22; start made exclusive -> c07; end made inclusive in step 1 -> c08,
-- in step 2 -> c23; sold-out or approval tiers left out -> c24, c25; the
-- helper granted to anon -> P5; a reader's grants, definer flag or
-- search_path changed -> P6; pg_public_experiences_by_brand reverted -> P8.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.p_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

-- ---------------------------------------------------------------- fixtures
-- Brand A can collect (paid tiers show). Brand B cannot.
INSERT INTO auth.users(id, email) VALUES
  ('32816f00-0000-4000-8000-000000000001', 'i3281cfp-a@mingla.test'),
  ('32816f00-0000-4000-8000-000000000002', 'i3281cfp-b@mingla.test');
INSERT INTO public.creator_accounts(id, email) VALUES
  ('32816f00-0000-4000-8000-000000000001', 'i3281cfp-a@mingla.test'),
  ('32816f00-0000-4000-8000-000000000002', 'i3281cfp-b@mingla.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider, payment_country) VALUES
  ('32816f00-0000-4000-8100-000000000001', '32816f00-0000-4000-8000-000000000001', 'CFP A', 'i3281-cfp-a', 'GBP', 'stripe', 'GB'),
  ('32816f00-0000-4000-8100-000000000002', '32816f00-0000-4000-8000-000000000002', 'CFP B', 'i3281-cfp-b', 'GBP', 'stripe', 'GB');
INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency)
VALUES ('32816f00-0000-4000-8100-000000000001', 'acct_i3281cfp', true, true, 'GB', 'gbp');
INSERT INTO public.place_pool(id, name, lat, lng)
VALUES ('32816f00-0000-4000-8600-000000000001', 'CFP place', 51.5, -0.1);
INSERT INTO public.venue_listings(id, brand_id, slug, name, lat, lng, venue_category, claim_status, place_pool_id)
VALUES ('32816f00-0000-4000-8700-000000000001', '32816f00-0000-4000-8100-000000000001',
        'i3281cfpvenue', 'CFP venue', 51.5, -0.1, 'restaurant', 'verified',
        '32816f00-0000-4000-8600-000000000001');

-- One row per event: its brand, kind, how it is listed, when its one date
-- runs, and the price and is_free every reader must answer (expect NULL =
-- no price).
CREATE TEMP TABLE p_events (
  slug text PRIMARY KEY,
  brand text NOT NULL DEFAULT 'a',
  kind text NOT NULL DEFAULT 'experience',
  listing text NOT NULL DEFAULT 'public',      -- public | draft | hidden | deleted
  date_at text NOT NULL DEFAULT 'upcoming',    -- upcoming | now | past
  expect bigint,
  expect_free boolean,
  id uuid NOT NULL DEFAULT gen_random_uuid()
) ON COMMIT DROP;
INSERT INTO p_events(slug, expect, expect_free) VALUES
  ('c01', 8000, false), ('c02', 8000, false), ('c03', 8000, false),
  ('c04', 5000, false), ('c05', 5000, false), ('c06', 8000, false),
  ('c07', 5000, false), ('c08', 8000, false), ('c09', 5000, false),
  ('c10', 8000, false), ('c11', 5000, false), ('c12', 8000, false),
  ('c13', 8000, false), ('c14', 8000, false), ('c15', 5000, false),
  ('c16', 8000, false), ('c17', 0, false),    ('c18', 0, true),
  ('c19', NULL, true),  ('c20', NULL, false), ('c21', 1000, false),
  ('c22', 8000, false), ('c23', 8000, false), ('c24', 5000, false),
  ('c25', 5000, false);
INSERT INTO p_events(slug, kind, expect, expect_free) VALUES
  ('e02', 'event', 8000, false), ('r19', 'rsvp', NULL, true);
INSERT INTO p_events(slug, date_at, expect, expect_free) VALUES
  ('n02', 'now', 8000, false), ('p02', 'past', 8000, false);
INSERT INTO p_events(slug, listing, expect, expect_free) VALUES
  ('h-draft', 'draft', 8000, false), ('h-hidden', 'hidden', 8000, false),
  ('h-deleted', 'deleted', 8000, false);
INSERT INTO p_events(slug, brand, expect, expect_free) VALUES
  ('b-paid', 'b', 8000, false), ('b-free', 'b', 0, true);

INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, published_at, deleted_at, timezone, currency)
SELECT p.id,
       CASE p.brand WHEN 'a' THEN '32816f00-0000-4000-8100-000000000001'::uuid ELSE '32816f00-0000-4000-8100-000000000002'::uuid END,
       CASE p.brand WHEN 'a' THEN '32816f00-0000-4000-8000-000000000001'::uuid ELSE '32816f00-0000-4000-8000-000000000002'::uuid END,
       'CFP ' || p.slug, 'i3281-cfp-' || p.slug, p.kind, 'scheduled',
       CASE p.listing WHEN 'hidden' THEN 'hidden' ELSE 'public' END,
       CASE p.listing WHEN 'draft' THEN NULL ELSE now() - interval '1 day' END,
       CASE p.listing WHEN 'deleted' THEN now() ELSE NULL END,
       'UTC', 'GBP'
  FROM p_events p;
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
SELECT p.id,
       CASE p.date_at WHEN 'upcoming' THEN now() + interval '2 days'
                      WHEN 'now' THEN now() - interval '1 hour'
                      ELSE now() - interval '3 days' END,
       CASE p.date_at WHEN 'upcoming' THEN now() + interval '2 days 3 hours'
                      WHEN 'now' THEN now() + interval '2 hours'
                      ELSE now() - interval '3 days' + interval '3 hours' END,
       'UTC', true, 'k1'
  FROM p_events p;

-- Tiers, inserted in their final state (no UPDATE: tier updates fire the
-- access-revoke and price triggers). d = days from now, u = microseconds.
INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, sale_start_at, sale_end_at, is_hidden, is_disabled, deleted_at, available_online)
SELECT p.id, t.name, t.price, 'GBP', t.price = 0, t.s, t.e, t.hidden, t.disabled,
       CASE WHEN t.deleted THEN now() END, t.online
  FROM (VALUES
    -- slug, name, price, sale_start_at, sale_end_at, hidden, disabled, deleted, online
    ('c01', 'GA',    8000, NULL::timestamptz, NULL::timestamptz, false, false, false, true),
    ('c02', 'Early', 5000, now() + interval '1 day', NULL, false, false, false, true),
    ('c02', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c03', 'Early', 5000, NULL, now() - interval '1 day', false, false, false, true),
    ('c03', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c04', 'Early', 5000, now() + interval '1 day', NULL, false, false, false, true),
    ('c04', 'GA',    8000, now() + interval '2 days', NULL, false, false, false, true),
    ('c05', 'Early', 5000, NULL, now() - interval '2 days', false, false, false, true),
    ('c05', 'GA',    8000, NULL, now() - interval '1 day', false, false, false, true),
    ('c06', 'Early', 5000, NULL, now() - interval '1 day', false, false, false, true),
    ('c06', 'GA',    8000, now() + interval '1 day', NULL, false, false, false, true),
    ('c07', 'Early', 5000, now(), NULL, false, false, false, true),
    ('c07', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c08', 'Early', 5000, NULL, now(), false, false, false, true),
    ('c08', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c09', 'Early', 5000, now() - interval '1 day', now() + interval '1 day', false, false, false, true),
    ('c09', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c10', 'Early', 5000, now() + interval '1 microsecond', NULL, false, false, false, true),
    ('c10', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c11', 'Early', 5000, NULL, now() + interval '1 microsecond', false, false, false, true),
    ('c11', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('c12', 'Hidden',   1000, NULL, NULL, true,  false, false, true),
    ('c12', 'GA',       8000, NULL, NULL, false, false, false, true),
    ('c13', 'Paused',   1000, NULL, NULL, false, true,  false, true),
    ('c13', 'GA',       8000, NULL, NULL, false, false, false, true),
    ('c14', 'Deleted',  1000, NULL, NULL, false, false, true,  true),
    ('c14', 'GA',       8000, NULL, NULL, false, false, false, true),
    ('c15', 'Hidden',   1000, NULL, NULL, true,  false, false, true),
    ('c15', 'Early',    5000, now() + interval '1 day', NULL, false, false, false, true),
    ('c15', 'GA',       8000, now() + interval '1 day', NULL, false, false, false, true),
    ('c16', 'Free',        0, now() + interval '1 day', NULL, false, false, false, true),
    ('c16', 'GA',       8000, NULL, NULL, false, false, false, true),
    ('c17', 'Free',        0, NULL, NULL, false, false, false, true),
    ('c17', 'GA',       8000, now() + interval '1 day', NULL, false, false, false, true),
    ('c18', 'Free',        0, NULL, NULL, false, false, false, true),
    ('c20', 'Hidden',   8000, NULL, NULL, true,  false, false, true),
    ('c21', 'Door',     1000, NULL, NULL, false, false, false, false),
    ('c21', 'GA',       8000, NULL, NULL, false, false, false, true),
    ('c22', 'Free',        0, NULL, now() - interval '1 day', false, false, false, true),
    ('c22', 'GA',       8000, now() + interval '1 day', NULL, false, false, false, true),
    ('e02', 'Early', 5000, now() + interval '1 day', NULL, false, false, false, true),
    ('e02', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('n02', 'Early', 5000, now() + interval '1 day', NULL, false, false, false, true),
    ('n02', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('p02', 'Early', 5000, now() + interval '1 day', NULL, false, false, false, true),
    ('p02', 'GA',    8000, NULL, NULL, false, false, false, true),
    ('h-draft',    'GA', 8000, NULL, NULL, false, false, false, true),
    ('h-hidden', 'GA', 8000, NULL, NULL, false, false, false, true),
    ('h-deleted',  'GA', 8000, NULL, NULL, false, false, false, true),
    ('b-paid',     'GA', 8000, NULL, NULL, false, false, false, true),
    ('b-free',     'Free',  0, NULL, NULL, false, false, false, true)
  ) AS t(slug, name, price, s, e, hidden, disabled, deleted, online)
  JOIN p_events p ON p.slug = t.slug;
-- c23: the early tier ends at this instant and the other opens tomorrow, so
-- nothing is on sale now and step 2 must already treat the early tier as
-- ended. c24: a sold-out cheaper tier. c25: a cheaper tier that needs the
-- host's approval. Both still count (the rule is about sale windows only).
INSERT INTO public.ticket_types(event_id, name, price_cents, currency, is_free, sale_start_at, sale_end_at, quantity_total, sold_count, requires_approval)
SELECT p.id, t.name, t.price, 'GBP', false, t.s, t.e, t.total, t.sold, t.approval
  FROM (VALUES
    ('c23', 'Early', 5000, NULL::timestamptz, now(), NULL::integer, 0, false),
    ('c23', 'GA',    8000, now() + interval '1 day', NULL, NULL, 0, false),
    ('c24', 'Early', 5000, NULL, NULL, 10, 10, false),
    ('c24', 'GA',    8000, NULL, NULL, NULL, 0, false),
    ('c25', 'Apply', 5000, NULL, NULL, NULL, 0, true),
    ('c25', 'GA',    8000, NULL, NULL, NULL, 0, false)
  ) AS t(slug, name, price, s, e, total, sold, approval)
  JOIN p_events p ON p.slug = t.slug;

-- What each reader answers, read as anon (the role a signed-out buyer has).
CREATE TEMP TABLE p_seen (reader text, slug text, price bigint, free boolean, price_type text) ON COMMIT DROP;
GRANT INSERT, SELECT ON p_seen TO anon, authenticated;

SET LOCAL ROLE anon;
INSERT INTO p_seen
SELECT 'section', r.offering_slug, r.price_from_cents, r.is_free, pg_typeof(r.price_from_cents)::text
  FROM unnest(ARRAY['upcoming', 'happening_now', 'past']) sec
  CROSS JOIN LATERAL public.pg_public_brand_offering_section('i3281-cfp-a', sec, NULL, NULL, 100) r;
INSERT INTO p_seen
SELECT 'section', r.offering_slug, r.price_from_cents, r.is_free, pg_typeof(r.price_from_cents)::text
  FROM public.pg_public_brand_offering_section('i3281-cfp-b', 'upcoming', NULL, NULL, 100) r;
INSERT INTO p_seen
SELECT 'upcoming', r.offering_slug, r.price_from_cents, r.is_free, pg_typeof(r.price_from_cents)::text
  FROM unnest(ARRAY['i3281-cfp-a', 'i3281-cfp-b']) b
  CROSS JOIN LATERAL public.pg_public_brand_upcoming(b, now(), 100) r;
INSERT INTO p_seen
SELECT 'by_brand', r.experience_slug, r.price_from_cents, r.is_free, pg_typeof(r.price_from_cents)::text
  FROM unnest(ARRAY['i3281-cfp-a', 'i3281-cfp-b']) b
  CROSS JOIN LATERAL public.pg_public_experiences_by_brand(b) r;
INSERT INTO p_seen
SELECT 'place', r.experience_slug, r.price_from_cents, r.is_free, pg_typeof(r.price_from_cents)::text
  FROM public.pg_brand_experiences_for_place('32816f00-0000-4000-8600-000000000001') r;
RESET ROLE;
UPDATE p_seen SET slug = replace(slug, 'i3281-cfp-', '');

-- ------------------------------------------------- P1, P2: the price rule
DO $p1$
DECLARE c record; v_reader text; v_row record; v_helper bigint; v_n integer;
BEGIN
  FOR c IN SELECT * FROM p_events WHERE slug ~ '^c[0-9]{2}$' ORDER BY slug LOOP
    v_helper := public.issue_3281_card_from_price_cents(c.id);
    PERFORM pg_temp.p_assert(v_helper IS NOT DISTINCT FROM c.expect,
      format('P1 %s helper: expected %s, got %s', c.slug, c.expect, v_helper));
    FOREACH v_reader IN ARRAY ARRAY['section', 'upcoming', 'by_brand', 'place'] LOOP
      SELECT count(*) INTO v_n FROM p_seen s WHERE s.reader = v_reader AND s.slug = c.slug;
      PERFORM pg_temp.p_assert(v_n = 1,
        format('P1 %s %s: expected one row, got %s', c.slug, v_reader, v_n));
      SELECT * INTO v_row FROM p_seen s WHERE s.reader = v_reader AND s.slug = c.slug;
      PERFORM pg_temp.p_assert(v_row.price IS NOT DISTINCT FROM c.expect,
        format('P1 %s %s: expected %s, got %s', c.slug, v_reader, c.expect, v_row.price));
      PERFORM pg_temp.p_assert(v_row.free IS NOT DISTINCT FROM c.expect_free,
        format('P2 %s %s: is_free expected %s, got %s', c.slug, v_reader, c.expect_free, v_row.free));
      PERFORM pg_temp.p_assert(v_row.price_type = 'bigint',
        format('P1 %s %s: price_from_cents is %s', c.slug, v_reader, v_row.price_type));
    END LOOP;
  END LOOP;
END;
$p1$;

-- ------------------------------- P3: other kinds and the other sections
DO $p3$
DECLARE c record; v_reader text; v_n integer; v_price bigint;
BEGIN
  -- An event and a tier-less RSVP come through both brand readers only.
  FOR c IN SELECT * FROM p_events WHERE slug IN ('e02', 'r19') LOOP
    FOREACH v_reader IN ARRAY ARRAY['section', 'upcoming'] LOOP
      SELECT count(*), min(s.price) INTO v_n, v_price FROM p_seen s WHERE s.reader = v_reader AND s.slug = c.slug;
      PERFORM pg_temp.p_assert(v_n = 1 AND v_price IS NOT DISTINCT FROM c.expect,
        format('P3 %s %s: expected one row at %s, got %s row(s) at %s', c.slug, v_reader, c.expect, v_n, v_price));
    END LOOP;
    PERFORM pg_temp.p_assert(
      NOT EXISTS (SELECT 1 FROM p_seen s WHERE s.slug = c.slug AND s.reader IN ('by_brand', 'place')),
      format('P3 %s is not an experience and stays out of the experience readers', c.slug));
  END LOOP;
  -- A date running now and a date already over: the section reader prices
  -- them the same way; the upcoming list does not carry them.
  FOR c IN SELECT * FROM p_events WHERE slug IN ('n02', 'p02') LOOP
    SELECT count(*), min(s.price) INTO v_n, v_price FROM p_seen s WHERE s.reader = 'section' AND s.slug = c.slug;
    PERFORM pg_temp.p_assert(v_n = 1 AND v_price = c.expect,
      format('P3 %s section: expected one row at %s, got %s row(s) at %s', c.slug, c.expect, v_n, v_price));
    PERFORM pg_temp.p_assert(
      NOT EXISTS (SELECT 1 FROM p_seen s WHERE s.reader = 'upcoming' AND s.slug = c.slug),
      format('P3 %s is not in the upcoming list', c.slug));
  END LOOP;
  -- The upcoming list and the upcoming section agree row for row.
  PERFORM pg_temp.p_assert(
    NOT EXISTS (
      SELECT 1 FROM p_seen u
       WHERE u.reader = 'upcoming'
         AND NOT EXISTS (SELECT 1 FROM p_seen s WHERE s.reader = 'section' AND s.slug = u.slug
                            AND s.price IS NOT DISTINCT FROM u.price AND s.free IS NOT DISTINCT FROM u.free)),
    'P3 every upcoming-list row has the same price and is_free in the upcoming section');
END;
$p3$;

-- ------------------------------------ P4: hidden rows stay hidden
SELECT pg_temp.p_assert(
  NOT EXISTS (SELECT 1 FROM p_seen WHERE slug IN ('h-draft', 'h-hidden', 'h-deleted', 'b-paid')),
  'P4 a draft, a hidden event, a deleted event and a paid event of a brand that cannot collect are in no reader');
SELECT pg_temp.p_assert(
  (SELECT count(*) FROM p_seen WHERE slug = 'b-free' AND price = 0 AND free) = 3,
  'P4 a free event of a brand that cannot collect shows at 0 in the section, the upcoming list and the experiences rail');

-- ------------------------------------------------------ P5: the helper
SELECT pg_temp.p_assert(
  (SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=""']
          AND p.prorettype = 'bigint'::regtype
     FROM pg_proc p WHERE p.oid = 'public.issue_3281_card_from_price_cents(uuid)'::regprocedure),
  'P5 the helper is not SECURITY DEFINER, is STABLE, has an empty search_path and returns bigint');
SELECT pg_temp.p_assert(
  NOT has_function_privilege('anon', 'public.issue_3281_card_from_price_cents(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_3281_card_from_price_cents(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.issue_3281_card_from_price_cents(uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.issue_3281_card_from_price_cents(uuid)', 'EXECUTE'),
  'P5 only service_role (and the owner) may execute the helper');
DO $p5$
DECLARE v_role text; v_state text; v_id uuid := (SELECT id FROM p_events WHERE slug = 'c02'); v_got bigint;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_state := NULL;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.issue_3281_card_from_price_cents(v_id);
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    RESET ROLE;
    PERFORM pg_temp.p_assert(v_state = '42501',
      format('P5 %s calling the helper is refused with 42501, got %s', v_role, v_state));
  END LOOP;
  SET LOCAL ROLE service_role;
  v_got := public.issue_3281_card_from_price_cents(v_id);
  RESET ROLE;
  PERFORM pg_temp.p_assert(v_got = 8000, format('P5 service_role reads c02 as 8000, got %s', v_got));
END;
$p5$;

-- ------------------------------------------------- P6: the four readers
SELECT pg_temp.p_assert(
  (SELECT bool_and(p.prosecdef AND p.provolatile = 's'
                   AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']
                   AND pg_get_userbyid(p.proowner) = 'postgres') AND count(*) = 4
     FROM pg_proc p
    WHERE p.oid IN (
      'public.pg_public_brand_offering_section(text,text,timestamptz,uuid,integer)'::regprocedure,
      'public.pg_public_brand_upcoming(text,timestamptz,integer)'::regprocedure,
      'public.pg_public_experiences_by_brand(text)'::regprocedure,
      'public.pg_brand_experiences_for_place(uuid)'::regprocedure)),
  'P6 the four readers are still SECURITY DEFINER, STABLE, search_path public, pg_temp, owned by postgres');
SELECT pg_temp.p_assert(
  (SELECT p.proacl::text FROM pg_proc p
    WHERE p.oid = 'public.pg_public_brand_offering_section(text,text,timestamptz,uuid,integer)'::regprocedure)
    = '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
  AND (SELECT p.proacl::text FROM pg_proc p
    WHERE p.oid = 'public.pg_public_brand_upcoming(text,timestamptz,integer)'::regprocedure)
    = '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
  AND (SELECT p.proacl::text FROM pg_proc p
    WHERE p.oid = 'public.pg_public_experiences_by_brand(text)'::regprocedure)
    = '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
  AND (SELECT p.proacl::text FROM pg_proc p
    WHERE p.oid = 'public.pg_brand_experiences_for_place(uuid)'::regprocedure)
    = '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
  'P6 the four readers keep their exact grants');
SELECT pg_temp.p_assert(
  (SELECT bool_and(pg_get_functiondef(p.oid) LIKE '%public.issue_3281_card_from_price_cents(e.id) AS price_from_cents,%'
                   AND pg_get_functiondef(p.oid) NOT LIKE '%min(tt.price_cents)%'
                   AND pg_get_functiondef(p.oid) LIKE '%pg_brand_can_collect(%') AND count(*) = 4
     FROM pg_proc p
    WHERE p.proname IN ('pg_public_brand_offering_section', 'pg_public_brand_upcoming',
                        'pg_public_experiences_by_brand', 'pg_brand_experiences_for_place')
      AND p.pronamespace = 'public'::regnamespace),
  'P6 each reader calls the helper, takes no minimum of its own and keeps its paid-supply gate');
SELECT pg_temp.p_assert(
  pg_get_function_result('public.pg_public_brand_upcoming(text,timestamptz,integer)'::regprocedure)
    = 'TABLE(offering_id uuid, brand_id uuid, brand_slug text, brand_name text, offering_type text, offering_slug text, title text, description text, cover_media_url text, cover_media_type text, theme jsonb, starts_at timestamp with time zone, price_from_cents bigint, currency text, is_free boolean, published_at timestamp with time zone)',
  'P6 the upcoming list returns the same columns');
DO $p6$
DECLARE v_got bigint;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT r.price_from_cents INTO v_got
    FROM public.pg_public_brand_offering_section('i3281-cfp-a', 'upcoming', NULL, NULL, 100) r
   WHERE r.offering_slug = 'i3281-cfp-c02';
  RESET ROLE;
  PERFORM pg_temp.p_assert(v_got = 8000, format('P6 authenticated reads c02 as 8000, got %s', v_got));
END;
$p6$;

-- --------------------- P7: these cases tell the old rule from the new
SELECT pg_temp.p_assert(
  (SELECT array_agg(p.slug ORDER BY p.slug)
     FROM p_events p
    WHERE p.slug ~ '^c[0-9]{2}$'
      AND (SELECT min(tt.price_cents) FROM public.ticket_types tt
            WHERE tt.event_id = p.id AND tt.deleted_at IS NULL
              AND tt.is_hidden IS NOT TRUE AND tt.is_disabled IS NOT TRUE)
          IS DISTINCT FROM p.expect)
    = ARRAY['c02', 'c03', 'c06', 'c08', 'c10', 'c16', 'c22', 'c23'],
  'P7 the old minimum differs from the new price on exactly c02, c03, c06, c08, c10, c16, c22 and c23');

-- ------------------------------------------ P8: the Mingla Sites feed
DO $p8$
DECLARE v_feed jsonb; v_got jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v_feed := public.brand_site_offerings_feed_for_brand('32816f00-0000-4000-8100-000000000001');
  RESET ROLE;
  SELECT o INTO v_got FROM jsonb_array_elements(v_feed->'offerings') o
   WHERE o->>'kind' = 'experience' AND o->>'slug' = 'i3281-cfp-c02';
  PERFORM pg_temp.p_assert(v_got IS NOT NULL, 'P8 the Sites feed lists experience c02');
  PERFORM pg_temp.p_assert((v_got->>'min_price_minor')::bigint = 8000,
    format('P8 the Sites feed prices experience c02 at 8000, got %s', v_got->>'min_price_minor'));
END;
$p8$;

ROLLBACK;
