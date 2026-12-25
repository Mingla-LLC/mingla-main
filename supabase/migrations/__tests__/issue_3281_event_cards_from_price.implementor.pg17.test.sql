-- Issue #3281 bundle 7d: event, Discover, Sites, deck and venue cards show a
-- "From" price someone can buy now.
-- Migration 20290322003281_issue_3281_event_cards_from_price.sql adds
-- issue_3281_from_price_step and applies bundle 6's rule to
-- issue_3872_event_display_prices, discover_v2_from_price_minor,
-- issue_3281_discover_card_prices and issue_4490_venue_page_payload.
-- Run after the full chain on PostgreSQL 17; everything rolls back.
--   E1 the step helper, edge by edge.
--   E2 the rule, case by case, on the three price readers and the raw price
--      the venue page takes.
--   E3 free flags and price_min_cents / price_max_cents keep every tier.
--   E4 sale prices come from the tiers the card prices.
--   E5 the real callers: the anon price reader, the public events view, the
--      RSVP payload, the Sites feed, the deck, Discover's lists, its price
--      filter and counts, the older Discover list, the city report, the
--      venue page.
--   E6 a stored Discover answer expires when the ticket opens.
--   E7 shape: grants, definer flag, volatility, search_path.
--   E8 the cases tell the old rule from the new one.
-- MINGLA-INVARIANT: I-3281-EVENT-CARDS-FROM-PRICE | issue #3281 | issue_3872_event_display_prices, discover_v2_from_price_minor and issue_3281_discover_card_prices price only the paid tiers of the lowest issue_3281_from_price_step they have (1 on sale now, 2 not open yet, 3 ended), list and sale price alike; has_free, price_min_cents and price_max_cents keep every tier; issue_4490_venue_page_payload takes issue_3281_card_from_price_cents.
-- FAILS-ON-REVERT: a reader back on its old body -> E2 for that reader (the
-- venue page -> E5 venue); a start equal to now() closed, or an end equal to
-- now() open -> E1; steps 2 and 3 merged -> E2 ended-pre; the step taken over
-- free tiers too -> E2 free-on; the sale price over every tier -> E4;
-- sold-out tiers left out of the rule -> E2 sold-dear; approval-only tiers
-- left out -> E2 approval; a fee flag ignored -> E2; the sale end taken over
-- every tier -> E4 disc-tie; a stored answer that ignores a sale start -> E6; the free flag limited
-- to the step -> E3 free-pre; a helper open to anon -> E7.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.e_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

-- ---------------------------------------------------------------- fixtures
INSERT INTO auth.users(id, email) VALUES ('32817d00-0000-4000-8000-000000000001', 'i3281-7d@mingla.test');
INSERT INTO public.creator_accounts(id, email) VALUES ('32817d00-0000-4000-8000-000000000001', 'i3281-7d@mingla.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, pricing_currency, payment_provider, payment_country,
    default_pass_mingla_fee, default_pass_service_fee) VALUES
  ('32817d00-0000-4000-8100-000000000001', '32817d00-0000-4000-8000-000000000001', 'Seven D', 'i3281-7d', 'GBP', 'GBP', 'stripe', 'GB', true, true);
INSERT INTO public.stripe_connect_accounts(brand_id, stripe_account_id, charges_enabled, payouts_enabled, country, default_currency)
VALUES ('32817d00-0000-4000-8100-000000000001', 'acct_i32817d', true, true, 'GB', 'gbp');
INSERT INTO public.admin_internal_brands(brand_id, is_internal, reason, marked_by)
VALUES ('32817d00-0000-4000-8100-000000000001', false, '#3281 bundle 7d fixture', 'pg17');
INSERT INTO public.venue_listings(id, brand_id, slug, name, lat, lng, venue_category, claim_status)
VALUES ('32817d00-0000-4000-8700-000000000001', '32817d00-0000-4000-8100-000000000001', 'i32817dvenue', '7D venue', 51.5, -0.1, 'restaurant', 'verified');
INSERT INTO public.venue_features(venue_id, brand_id, feature_key, enabled)
VALUES ('32817d00-0000-4000-8700-000000000001', '32817d00-0000-4000-8100-000000000001', 'events_here', true);

-- One row per event, with the base price every reader must answer.
--   ev   paid price on the per-event readers (event page, view, Sites, trips)
--   card paid price on a Discover card for the event's first date
--   raw  the raw price, free included (brand page and venue page)
--   lo, hi, free  Discover's price_min_cents, price_max_cents and has_free
--   sale the tier price whose discount shows (NULL = no sale price)
CREATE TEMP TABLE e_events (
  slug text PRIMARY KEY, kind text NOT NULL DEFAULT 'event',
  ev integer, card integer, raw integer, lo integer, hi integer, free boolean, sale integer,
  at_venue boolean NOT NULL DEFAULT false,
  id uuid NOT NULL DEFAULT gen_random_uuid()
) ON COMMIT DROP;
INSERT INTO e_events(slug, kind, ev, card, raw, lo, hi, free, sale, at_venue) VALUES
  ('plain',      'event',      5000, 5000, 5000, 5000, 8000, false, NULL, false),
  ('pre',        'event',      8000, 8000, 8000, 5000, 8000, false, NULL, true),
  ('start-now',  'event',      5000, 5000, 5000, 5000, 8000, false, NULL, false),
  ('ended',      'event',      8000, 8000, 8000, 8000, 8000, false, NULL, false),
  ('end-now',    'event',      8000, 8000, 8000, 8000, 8000, false, NULL, false),
  ('end-now-pre','event',      8000, 8000, 8000, 8000, 8000, false, NULL, false),
  ('ended-pre',  'event',      8000, 8000, 8000, 8000, 8000, false, NULL, false),
  ('all-pre',    'event',      5000, 5000, 5000, 5000, 8000, false, NULL, true),
  -- Every online tier ended: the event readers fall back to the lowest;
  -- Discover has no ticket to price.
  ('all-ended',  'event',      5000, NULL, 5000, NULL, NULL, false, NULL, false),
  -- No tier sells online: Discover keeps every visible tier, so all three
  -- steps are reached there too.
  ('door-pre',   'event',      8000, 8000, 8000, 5000, 8000, false, NULL, false),
  ('door-ended', 'event',      5000, 5000, 5000, 5000, 8000, false, NULL, false),
  ('door-mix',   'event',      1000, 8000, 1000, 8000, 8000, false, NULL, false),
  ('free-on',    'event',      8000, 8000,    0,    0, 8000, true,  NULL, true),
  ('free-pre',   'event',      8000, 8000, 8000,    0, 8000, true,  NULL, true),
  ('free-only',  'event',      NULL, NULL,    0,    0,    0, true,  NULL, false),
  ('hid',        'event',      8000, 8000, 8000, 8000, 8000, false, NULL, false),
  ('no-tier',    'rsvp',       NULL, NULL, NULL, NULL, NULL, false, NULL, false),
  -- Sold out inside its window: still counts on the event readers, never on
  -- a Discover card. Pinned as it is; see the migration header.
  ('sold-cheap', 'event',      5000, 8000, 5000, 8000, 8000, false, NULL, false),
  ('sold-dear',  'event',      9000, 8000, 9000, 8000, 8000, false, NULL, false),
  -- A ticket sold after approval counts like any other on sale.
  ('approval',   'event',      5000, 5000, 5000, 5000, 8000, false, NULL, false),
  -- Opens in three minutes, so before the other moments a stored answer has.
  ('soon',       'event',      8000, 8000, 8000, 5000, 8000, false, NULL, false),
  -- Tickets for one night: the card prices its own night, k1.
  ('night',      'event',      6000, 8000, 6000, 5000, 8000, false, NULL, false),
  ('disc-pre',   'event',      8000, 8000, 8000, 5000, 8000, false, NULL, false),
  ('disc-on',    'event',      8000, 8000, 8000, 5000, 8000, false, 8000, false),
  ('disc-both',  'event',      8000, 8000, 8000, 5000, 8000, false, 8000, false),
  -- Two tickets at one discounted price: the end date is the open ticket's.
  ('disc-tie',   'event',      8000, 8000, 8000, 8000, 9000, false, 8000, false),
  ('disc-allpre','event',      5000, 5000, 5000, 5000, 8000, false, 5000, false),
  ('exp-pre',    'experience', 8000, 8000, 8000, 5000, 8000, false, NULL, true),
  ('exp-disc',   'experience', 8000, 8000, 8000, 5000, 8000, false, NULL, false),
  ('trip-pre',   'trip',       8000, NULL, 8000, NULL, NULL, NULL,  NULL, true),
  ('trip-disc',  'trip',       8000, NULL, 8000, NULL, NULL, NULL,  NULL, false),
  ('rsvp-pre',   'rsvp',       8000, 8000, 8000, 5000, 8000, false, NULL, false);

INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, published_at, timezone, currency,
    city, rsvp_discoverable, experience_intents, booking_spacing_minutes, min_notice_minutes, is_multi_date, venue_id)
SELECT p.id, '32817d00-0000-4000-8100-000000000001', '32817d00-0000-4000-8000-000000000001', '7D ' || p.slug, 'i3281-7d-' || p.slug,
       p.kind, 'scheduled', 'public', now() - interval '1 day', 'UTC', 'GBP', '#3281 7D City', true,
       CASE WHEN p.kind = 'experience' THEN ARRAY['group-fun'] END, 60, 120, p.slug = 'night',
       CASE WHEN p.at_venue THEN '32817d00-0000-4000-8700-000000000001'::uuid END
  FROM e_events p;
INSERT INTO public.experience_stops(event_id, stop_order, place_name, address, city, country_code, lat, lng)
SELECT p.id, 0, 'Stop', '1 Street', '#3281 7D City', 'GB', 51.5, -0.1 FROM e_events p WHERE p.kind = 'experience';
INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master, occurrence_key)
SELECT p.id, date_trunc('hour', now()) + d.off, date_trunc('hour', now()) + d.off + interval '4 hours', 'UTC', d.key = 'k1', d.key
  FROM e_events p
  JOIN (VALUES ('k1', interval '5 days'), ('k2', interval '6 days')) d(key, off) ON d.key = 'k1' OR p.slug = 'night';

-- Tiers in their final state. disc = percent off, as basis points.
CREATE TEMP TABLE e_tiers (
  slug text, name text, price integer, s timestamptz, e timestamptz,
  hidden boolean DEFAULT false, paused boolean DEFAULT false, deleted boolean DEFAULT false, online boolean DEFAULT true,
  total integer, sold integer DEFAULT 0, keys text[], disc integer, approval boolean DEFAULT false, id uuid DEFAULT gen_random_uuid()
) ON COMMIT DROP;
INSERT INTO e_tiers(slug, name, price, s, e) VALUES
  ('plain', 'A', 5000, NULL, NULL), ('plain', 'B', 8000, NULL, NULL),
  ('pre', 'A', 5000, now() + interval '1 day', NULL), ('pre', 'B', 8000, NULL, NULL),
  ('soon', 'A', 5000, now() + interval '3 minutes', NULL), ('soon', 'B', 8000, NULL, NULL),
  ('start-now', 'A', 5000, now(), NULL), ('start-now', 'B', 8000, NULL, NULL),
  ('ended', 'A', 5000, NULL, now() - interval '1 day'), ('ended', 'B', 8000, NULL, NULL),
  ('end-now', 'A', 5000, NULL, now()), ('end-now', 'B', 8000, NULL, NULL),
  ('end-now-pre', 'A', 5000, NULL, now()), ('end-now-pre', 'B', 8000, now() + interval '1 day', NULL),
  ('ended-pre', 'A', 5000, NULL, now() - interval '1 day'), ('ended-pre', 'B', 8000, now() + interval '1 day', NULL),
  ('all-pre', 'A', 5000, now() + interval '1 day', NULL), ('all-pre', 'B', 8000, now() + interval '2 days', NULL),
  ('all-ended', 'A', 5000, NULL, now() - interval '2 days'), ('all-ended', 'B', 8000, NULL, now() - interval '1 day'),
  ('free-on', 'F', 0, NULL, NULL), ('free-on', 'B', 8000, now() + interval '1 day', NULL),
  ('free-pre', 'F', 0, now() + interval '1 day', NULL), ('free-pre', 'B', 8000, NULL, NULL),
  ('free-only', 'F', 0, NULL, NULL),
  ('exp-pre', 'A', 5000, now() + interval '1 day', NULL), ('exp-pre', 'B', 8000, NULL, NULL),
  ('trip-pre', 'A', 5000, now() + interval '1 day', NULL), ('trip-pre', 'B', 8000, NULL, NULL),
  ('rsvp-pre', 'A', 5000, now() + interval '1 day', NULL), ('rsvp-pre', 'B', 8000, NULL, NULL);
INSERT INTO e_tiers(slug, name, price, s, e, online) VALUES
  ('door-pre', 'A', 5000, now() + interval '1 day', NULL, false), ('door-pre', 'B', 8000, NULL, NULL, false),
  ('door-ended', 'A', 5000, NULL, now() - interval '1 day', false), ('door-ended', 'B', 8000, NULL, now() - interval '1 day', false),
  ('door-mix', 'D', 1000, NULL, NULL, false), ('door-mix', 'B', 8000, NULL, NULL, true);
INSERT INTO e_tiers(slug, name, price, hidden, paused, deleted) VALUES
  ('hid', 'H', 1000, true, false, false), ('hid', 'P', 2000, false, true, false),
  ('hid', 'X', 3000, false, false, true), ('hid', 'B', 8000, false, false, false);
INSERT INTO e_tiers(slug, name, price, s, total, sold) VALUES
  ('sold-cheap', 'A', 5000, NULL, 10, 10), ('sold-cheap', 'B', 8000, NULL, NULL, 0),
  ('sold-dear', 'A', 9000, NULL, 10, 10), ('sold-dear', 'B', 8000, now() + interval '1 day', NULL, 0);
INSERT INTO e_tiers(slug, name, price, approval) VALUES ('approval', 'A', 5000, true), ('approval', 'B', 8000, false);
INSERT INTO e_tiers(slug, name, price, s, keys) VALUES
  ('night', 'A', 5000, now() + interval '1 day', ARRAY['k1']), ('night', 'B', 8000, NULL, ARRAY['k1']), ('night', 'C', 6000, NULL, ARRAY['k2']);
INSERT INTO e_tiers(slug, name, price, s, disc) VALUES
  ('disc-pre', 'A', 5000, now() + interval '1 day', 1000), ('disc-pre', 'B', 8000, NULL, NULL),
  ('disc-on', 'A', 5000, now() + interval '1 day', NULL), ('disc-on', 'B', 8000, NULL, 1000),
  ('disc-both', 'A', 5000, now() + interval '1 day', 1000), ('disc-both', 'B', 8000, NULL, 1000),
  ('disc-tie', 'A', 9000, now() + interval '1 day', 2000), ('disc-tie', 'B', 8000, NULL, 1000),
  ('disc-allpre', 'A', 5000, now() + interval '1 day', 1000), ('disc-allpre', 'B', 8000, now() + interval '1 day', NULL),
  ('exp-disc', 'A', 5000, now() + interval '1 day', 1000), ('exp-disc', 'B', 8000, NULL, NULL),
  ('trip-disc', 'A', 5000, now() + interval '1 day', 1000), ('trip-disc', 'B', 8000, NULL, NULL);
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, sale_start_at, sale_end_at, is_hidden, is_disabled, deleted_at,
    available_online, available_in_person, quantity_total, is_unlimited, sold_count, valid_occurrence_keys, requires_approval)
SELECT t.id, p.id, t.name, t.price, 'GBP', t.price = 0, t.s, t.e, t.hidden, t.paused, CASE WHEN t.deleted THEN now() END,
       t.online, NOT t.online, t.total, t.total IS NULL, t.sold, t.keys, t.approval
  FROM e_tiers t JOIN e_events p USING (slug);
INSERT INTO public.trip_pricing_tiers(event_id, ticket_type_id, tier_name)
SELECT p.id, t.id, t.name FROM e_tiers t JOIN e_events p USING (slug) WHERE p.kind = 'trip';

-- Discounts, 10% off unless a tie needs more: each on its own tier, each with its own end.
UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'discounts_enabled';
INSERT INTO public.brand_discounts(id, brand_id, kind, name, value_type, value_bps, scope_kind, starts_at, ends_at, created_by)
SELECT t.id, '32817d00-0000-4000-8100-000000000001', 'sale_price', 'Sale ' || t.slug || t.name, 'percent', t.disc, 'items',
       now() - interval '1 day', now() + CASE t.name WHEN 'A' THEN interval '2 days' ELSE interval '3 days' END,
       '32817d00-0000-4000-8000-000000000001'
  FROM e_tiers t WHERE t.disc IS NOT NULL;
INSERT INTO public.brand_discount_targets(discount_id, target_kind, target_id)
SELECT t.id, 'ticket_type', t.id FROM e_tiers t WHERE t.disc IS NOT NULL;

-- The all-in price of a base amount for this event.
CREATE FUNCTION pg_temp.e_all_in(p_event uuid, p_base integer) RETURNS integer
LANGUAGE sql AS $$
  SELECT CASE WHEN p_base IS NOT NULL THEN public.compute_all_in_cents(p_base,
    COALESCE(e.pass_mingla_fee, b.default_pass_mingla_fee),
    COALESCE(e.pass_service_fee, b.default_pass_service_fee),
    (SELECT r.effective_take_rate_bps FROM public.resolve_effective_take_rate_bps(b.id) r)) END
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = p_event
$$;
CREATE FUNCTION pg_temp.e_is(p_label text, p_got anyelement, p_want anyelement) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL: %: expected %, got %', p_label, p_want, p_got; END IF;
END $$;

-- -------------------------------------------------------- E1: the helper
SELECT pg_temp.e_is('E1 ' || c.label, public.issue_3281_from_price_step(c.s, c.e), c.want)
  FROM (VALUES
    ('no window', NULL::timestamptz, NULL::timestamptz, 1),
    ('opened', now() - interval '1 day', NULL, 1),
    ('opens at this instant', now(), NULL, 1),
    ('opens a microsecond from now', now() + interval '1 microsecond', NULL, 2),
    ('ends a microsecond from now', NULL, now() + interval '1 microsecond', 1),
    ('ends at this instant', NULL, now(), 3),
    ('inside its window', now() - interval '1 day', now() + interval '1 day', 1),
    ('window ahead', now() + interval '1 day', now() + interval '2 days', 2),
    ('window over', now() - interval '2 days', now() - interval '1 day', 3),
    ('ended before it opens', now() + interval '1 day', now() - interval '1 day', 3)
  ) c(label, s, e, want);

-- -------------------------------- E2, E3, E4: the readers, case by case
DO $e2$
DECLARE c record; d record; k record; v_minor integer; v_sale integer; v_ends timestamptz;
BEGIN
  FOR c IN SELECT p.*, (SELECT x.id FROM public.event_dates x WHERE x.event_id = p.id AND x.is_master) AS date_id
             FROM e_events p ORDER BY p.slug LOOP
    SELECT * INTO d FROM public.issue_3872_event_display_prices(c.id);
    v_minor := public.discover_v2_from_price_minor(c.id);
    PERFORM pg_temp.e_is('E2 ' || c.slug || ' event price', d.display_price_cents, pg_temp.e_all_in(c.id, c.ev));
    PERFORM pg_temp.e_is('E2 ' || c.slug || ' from price', v_minor, pg_temp.e_all_in(c.id, c.ev));
    PERFORM pg_temp.e_is('E2 ' || c.slug || ' raw price', public.issue_3281_card_from_price_cents(c.id)::integer, c.raw);
    SELECT pg_temp.e_all_in(c.id, t.price * 9 / 10), now() + CASE t.name WHEN 'A' THEN interval '2 days' ELSE interval '3 days' END
      INTO v_sale, v_ends FROM e_tiers t WHERE t.slug = c.slug AND t.price = c.sale AND t.disc IS NOT NULL;
    IF NOT FOUND THEN v_sale := NULL; v_ends := NULL; END IF;
    PERFORM pg_temp.e_is('E4 ' || c.slug || ' event sale price', d.display_sale_price_cents, v_sale);
    PERFORM pg_temp.e_is('E4 ' || c.slug || ' event sale end', d.display_sale_ends_at, v_ends);
    CONTINUE WHEN c.kind = 'trip';
    SELECT * INTO k FROM public.issue_3281_discover_card_prices(c.id, c.date_id, c.kind = 'experience', true);
    PERFORM pg_temp.e_is('E2 ' || c.slug || ' card price', k.display_price_cents, pg_temp.e_all_in(c.id, c.card));
    PERFORM pg_temp.e_is('E3 ' || c.slug || ' price_min_cents', k.price_min_cents, c.lo);
    PERFORM pg_temp.e_is('E3 ' || c.slug || ' price_max_cents', k.price_max_cents, c.hi);
    PERFORM pg_temp.e_is('E3 ' || c.slug || ' has_free', k.has_free, c.free);
    PERFORM pg_temp.e_is('E4 ' || c.slug || ' card sale price', k.display_sale_price_cents, v_sale);
    PERFORM pg_temp.e_is('E4 ' || c.slug || ' card sale end', k.display_sale_ends_at, v_ends);
  END LOOP;
  PERFORM pg_temp.e_assert((SELECT count(*) FROM e_events WHERE sale IS NOT NULL) = 4
      AND pg_temp.e_all_in((SELECT id FROM e_events WHERE slug = 'pre'), 5000) <> pg_temp.e_all_in((SELECT id FROM e_events WHERE slug = 'pre'), 8000),
    'E2 the fixtures price their tiers apart');
  -- The brand passes its fees on, so an all-in price is never the base price.
  PERFORM pg_temp.e_assert((SELECT bool_and(pg_temp.e_all_in(p.id, 8000) > 8000) FROM e_events p), 'E2 the fixtures carry fees');
END;
$e2$;

-- -------------------------------------------------- E5: the real callers
GRANT SELECT ON e_events TO anon, authenticated;
CREATE TEMP TABLE e_seen (reader text, id uuid, minor integer, sale integer) ON COMMIT DROP;
GRANT INSERT ON e_seen TO anon, authenticated;
SET LOCAL ROLE anon;
INSERT INTO e_seen SELECT 'anon prices', d.event_id, d.display_price_cents, d.display_sale_price_cents
  FROM public.pg_public_event_display_prices((SELECT array_agg(id) FROM e_events)) d;
INSERT INTO e_seen SELECT 'anon view', v.id, v.display_price_cents, NULL
  FROM public.business_public_events_view v WHERE v.id IN (SELECT id FROM e_events);
RESET ROLE;
SET LOCAL ROLE authenticated;
INSERT INTO e_seen SELECT 'signed-in prices', d.event_id, d.display_price_cents, d.display_sale_price_cents
  FROM public.pg_public_event_display_prices((SELECT array_agg(id) FROM e_events)) d;
RESET ROLE;
INSERT INTO e_seen
SELECT k, (i->>'id')::uuid, (i->'price'->>'listMinor')::integer, (i->'price'->>'saleMinor')::integer
  FROM unnest(ARRAY['events', 'experiences', 'trips']) k
  CROSS JOIN LATERAL jsonb_array_elements(public.discover_v2_items(k, ARRAY['#3281 7D City'], 0, 0, 1, 'UTC', '{}'::jsonb, 0, 50)->'items') i;
INSERT INTO e_seen SELECT 'older list', (r->>'id')::uuid, (r->>'display_price_cents')::integer, NULL
  FROM public.discover_v2_event_base(ARRAY['#3281 7D City'], now(), NULL, NULL, NULL, NULL, NULL, NULL, NULL) AS b(r);
INSERT INTO e_seen SELECT 'deck', d.event_id, d.total_price_cents, NULL
  FROM public.pg_eligible_experiences_for_deck(51.5, -0.1, 1000, ARRAY['group-fun'], now(), ARRAY[]::uuid[], 30) d
 WHERE d.event_id IN (SELECT id FROM e_events);
INSERT INTO e_seen SELECT 'sites', p.id, (o->>'min_price_minor')::integer, NULL
  FROM jsonb_array_elements(public.brand_site_offerings_feed_for_brand('32817d00-0000-4000-8100-000000000001')->'offerings') o
  JOIN e_events p ON 'i3281-7d-' || p.slug = o->>'slug' AND p.kind IN ('event', 'rsvp');
INSERT INTO e_seen SELECT 'rsvp payload', p.id,
       (public.issue_3872_enrich_rsvp_payload(json_build_object('id', p.id, 'publicEventRow', json_build_object('display_price_cents', 1)))->'publicEventRow'->>'display_price_cents')::integer, NULL
  FROM e_events p WHERE p.kind = 'rsvp';

DO $e5$
DECLARE r record; v_reader text; v_want integer; v_venue jsonb; v_n integer; v_filters jsonb; v_page jsonb; v_facets jsonb; v_band integer;
BEGIN
  -- What each caller must carry: the event price, or the card's price in
  -- Discover's lists.
  FOR r IN SELECT s.*, p.slug, p.ev, p.card, p.kind FROM e_seen s JOIN e_events p USING (id) LOOP
    v_want := pg_temp.e_all_in(r.id, CASE WHEN r.reader IN ('events', 'experiences') THEN r.card ELSE r.ev END);
    PERFORM pg_temp.e_is(format('E5 %s %s', r.reader, r.slug), r.minor, v_want);
  END LOOP;
  -- Each caller really returned the case that tells the rules apart.
  FOR r IN SELECT * FROM (VALUES
      ('anon prices', 'pre'), ('anon prices', 'trip-pre'), ('anon view', 'pre'), ('anon view', 'exp-pre'), ('signed-in prices', 'pre'),
      ('events', 'pre'), ('events', 'free-on'), ('events', 'sold-dear'), ('events', 'night'), ('experiences', 'exp-pre'),
      ('trips', 'trip-pre'), ('trips', 'trip-disc'), ('older list', 'pre'), ('deck', 'exp-pre'), ('sites', 'pre'), ('rsvp payload', 'rsvp-pre')
    ) x(reader, slug) LOOP
    SELECT count(*) INTO v_n FROM e_seen s JOIN e_events p USING (id) WHERE s.reader = r.reader AND p.slug = r.slug;
    PERFORM pg_temp.e_is(format('E5 rows for %s in %s', r.slug, r.reader), v_n, 1);
  END LOOP;
  -- A discount on a ticket that isn't open shows nowhere; on one that is, it does.
  PERFORM pg_temp.e_assert(NOT EXISTS (SELECT 1 FROM e_seen s JOIN e_events p USING (id)
      WHERE p.slug IN ('disc-pre', 'exp-disc', 'trip-disc') AND s.sale IS NOT NULL), 'E5 no caller shows the discount of an unopened ticket');
  SELECT count(*) INTO v_n FROM e_seen s JOIN e_events p USING (id)
   WHERE p.slug = 'disc-on' AND s.sale = pg_temp.e_all_in(p.id, 7200) AND s.reader IN ('anon prices', 'signed-in prices', 'events');
  PERFORM pg_temp.e_is('E5 callers showing the open ticket''s discount', v_n, 3);

  -- The venue page: raw prices, free first, as on the brand page.
  v_venue := public.issue_4490_venue_page_payload('32817d00-0000-4000-8700-000000000001')#>'{events,upcoming}';
  SELECT count(*) INTO v_n FROM jsonb_array_elements(v_venue) x JOIN e_events p ON p.id = (x->>'id')::uuid
   WHERE (x->>'fromMinor')::integer IS NOT DISTINCT FROM p.raw;
  PERFORM pg_temp.e_assert(v_n = 6 AND jsonb_array_length(v_venue) = 6
      AND (SELECT count(*) FROM e_events WHERE at_venue) = 6, format('E5 venue page prices its six events by the rule: %s', v_venue));

  -- The price filter and its counts follow the price on the card. The band
  -- edge sits between the two tiers, so the unopened ticket would put 'pre'
  -- in band 1.
  v_band := (pg_temp.e_all_in((SELECT id FROM e_events WHERE slug = 'pre'), 5000) + pg_temp.e_all_in((SELECT id FROM e_events WHERE slug = 'pre'), 8000)) / 2;
  v_filters := jsonb_build_object('_priceCatalog', jsonb_build_object('events', jsonb_build_object('GBP', jsonb_build_array(v_band))));
  FOR r IN SELECT b.band, (b.band = 2) AS has_pre FROM generate_series(1, 2) b(band) LOOP
    v_page := public.discover_v2_items('events', ARRAY['#3281 7D City'], 0, 0, 1, 'UTC',
      v_filters || jsonb_build_object('price', jsonb_build_array('band_' || r.band)), 0, 50);
    PERFORM pg_temp.e_is(format('E5 pre in band %s', r.band), EXISTS (SELECT 1 FROM jsonb_array_elements(v_page->'items') i
        JOIN e_events p ON p.id = (i->>'id')::uuid WHERE p.slug = 'pre'), r.has_pre);
    v_facets := public.discover_v2_facets_exact(ARRAY['#3281 7D City'], 0, 0, 1, 'UTC', 'events', v_filters, 'GBP');
    SELECT (o->>'count')::integer INTO v_n
      FROM jsonb_path_query(v_facets, 'strict $.**.options[*]') o WHERE o->>'id' = 'band_' || r.band LIMIT 1;
    PERFORM pg_temp.e_is(format('E5 count of band %s', r.band), v_n, (v_page->>'total')::integer);
  END LOOP;
END;
$e5$;

-- The city report's price for a Mingla event is this price, unedited there.
SELECT pg_temp.e_assert(
  (SELECT p.prosrc LIKE '%public.discover_v2_from_price_minor(e.id)%' FROM pg_proc p
    WHERE p.oid = 'public.city_report_night(uuid,date,uuid,uuid,timestamptz)'::regprocedure),
  'E5 the city report prices a Mingla event with discover_v2_from_price_minor');

-- ------------------------------------------- E6: stored Discover answers
-- The ticket opens in three minutes; an answer also ends at UTC midnight.
SELECT pg_temp.e_is('E6 a stored answer expires the moment the unopened ticket opens',
  public.issue_4943_discover_next_boundary(jsonb_build_object('events', jsonb_build_array(
    jsonb_build_object('id', p.id, 'brand', jsonb_build_object('id', '32817d00-0000-4000-8100-000000000001'), 'dates', '[]'::jsonb))), 'GB'),
  LEAST(now() + interval '3 minutes', (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'))
  FROM e_events p WHERE p.slug = 'soon';

-- -------------------------------------------------------------- E7: shape
SELECT pg_temp.e_assert(
  (SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig IS NULL AND p.prorettype = 'integer'::regtype
     FROM pg_proc p WHERE p.oid = 'public.issue_3281_from_price_step(timestamptz,timestamptz)'::regprocedure),
  'E7 the helper is STABLE, not SECURITY DEFINER, and has no SET clause (so it inlines)');
SELECT pg_temp.e_assert(
  (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = 'public.issue_3281_from_price_step(timestamptz,timestamptz)'::regprocedure)
    = '{postgres=X/postgres,service_role=X/postgres}',
  'E7 only the owner and service_role may execute the helper');
DO $e7$
DECLARE v_role text; v_state text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_state := NULL;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.issue_3281_from_price_step(NULL, NULL);
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    RESET ROLE;
    PERFORM pg_temp.e_is(format('E7 %s calling the helper', v_role), v_state, '42501');
  END LOOP;
END;
$e7$;
SELECT pg_temp.e_is('E7 ' || w.sig,
  (SELECT concat_ws(' | ', p.prosecdef, p.provolatile, array_to_string(p.proconfig, ';'), p.proacl) FROM pg_proc p WHERE p.oid = w.sig::regprocedure), w.want)
  FROM (VALUES
    ('public.discover_v2_from_price_minor(uuid)', 't | s | search_path="" | {postgres=X/postgres,service_role=X/postgres}'),
    ('public.issue_3281_discover_card_prices(uuid,uuid,boolean,boolean)', 'f | s | {postgres=X/postgres,service_role=X/postgres}'),
    ('public.issue_3872_event_display_prices(uuid)', 't | s | search_path=public, pg_temp | {postgres=X/postgres,service_role=X/postgres}'),
    ('public.issue_4490_venue_page_payload(uuid)', 't | s | search_path="" | {postgres=X/postgres,service_role=X/postgres}')
  ) w(sig, want);

-- ----------------------- E8: these cases tell the old rule from the new
SELECT pg_temp.e_is('E8 cases where the old lowest price was a different one',
  (SELECT string_agg(p.slug, ' ' ORDER BY p.slug COLLATE "C") FROM e_events p
    WHERE (SELECT min(t.price) FROM e_tiers t WHERE t.slug = p.slug AND t.price > 0 AND NOT t.hidden AND NOT t.paused AND NOT t.deleted)
          IS DISTINCT FROM p.ev),
  'disc-both disc-on disc-pre door-pre end-now end-now-pre ended ended-pre exp-disc exp-pre night pre rsvp-pre sold-dear soon trip-disc trip-pre');

ROLLBACK;
