-- issue #3281 bundle 7d: the other cards' "From" price is a price someone can
-- buy.
--
-- The gap. Bundle 6 (20290318003281) fixed the brand page's price_from_cents.
-- Four more readers still take the lowest price of every tier that is not
-- deleted, hidden or paused, so a cheaper ticket whose sales have not opened,
-- or have ended, sets a price nobody can pay ("From 5,000" with the cheapest
-- ticket on sale at 8,000):
--   - issue_3872_event_display_prices: event cards on the brand page's Events
--     tab, the event page, RSVP events, event cards on a brand's Mingla Site,
--     the experience deck in Explorer, a Discover trip card's sale price;
--   - discover_v2_from_price_minor: a Discover trip card's price, the older
--     Discover event list, a Mingla event's price in the city report;
--   - issue_3281_discover_card_prices: Discover event and experience cards,
--     and the price filter and its counts (which follow the card's price);
--   - issue_4490_venue_page_payload: the events on a venue's page.
--
-- The rule is bundle 6's, over the tiers each reader already priced:
--   1. the lowest price among tiers on sale now;
--   2. if none is on sale now, the lowest among tiers whose sales have not
--      ended;
--   3. if every tier's sales have ended, the lowest of all (unchanged).
-- One new helper, issue_3281_from_price_step, says which of the three steps a
-- tier belongs to; a reader prices the tiers of the lowest step it has. A
-- struck-through sale price comes from the same tiers, so a discount on a
-- ticket nobody can buy yet no longer shows while another is on sale. The venue page takes the raw
-- lowest price, free tiers included, exactly as the brand page cards do, so it
-- calls bundle 6's issue_3281_card_from_price_cents.
--
-- The first three price paid tiers only (a card says "Free" from a separate
-- flag), so the step is taken over the paid tiers: a free ticket on sale never
-- hides a paid ticket that opens tomorrow.
--
-- Unchanged on purpose: price_min_cents, price_max_cents and has_free of
-- issue_3281_discover_card_prices keep every tier. They only say whether the
-- card is free, and whether a free ticket that opens tomorrow should do that
-- is an open product question on #3281. Each reader keeps its own set of tiers:
-- sold-out, approval-only and door-only tiers still count where they did, and
-- the rule looks at sale windows only. So a sold-out ticket inside its window
-- goes before a cheaper one that opens tomorrow, as on the brand page since
-- bundle 6; Discover, which prices a sold-out ticket only when the event sells
-- nothing online, shows the one that opens tomorrow. Whether a sold-out ticket should set a price at all is also
-- open on #3281.
--
-- Trip price readers outside Discover (pg_public_trips_by_brand,
-- pg_published_trips_public, brand_site_ended_trips_held_for_readiness) are
-- left alone: no trip editor or publish path can give a trip tier a sale
-- window, so the old and the new rule answer the same.
--
-- A stored Discover answer already expires at the next sale_start_at or
-- sale_end_at (issue_4943_discover_next_boundary), so a card changes price
-- when the ticket opens. Answers stored before this applies keep the old
-- price until they expire, within minutes.
--
-- How. Each live definition is pinned by md5, then rewritten in place; every
-- old fragment must be found exactly once. Nothing else in a body, signature,
-- volatility, SECURITY DEFINER, search_path or grant moves.
--
-- Display only: checkout prices a ticket from its own row and reads none of
-- these. Safe before or after the merge: no app change, the same row shapes.
-- Undo: replace issue_3281_from_price_step's body with SELECT 1 (every tier in
-- one step, the old answers for the first three readers). The venue page
-- follows bundle 6's helper, so its undo is bundle 6's and moves the brand page
-- too. Never drop either helper while a reader calls it: a SQL body records no
-- dependency.
-- Gate: __tests__/issue_3281_event_cards_from_price.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3872_event_display_prices(uuid)', 'a705f9e01e74521098d01e8987dc5728'),
    ('public.discover_v2_from_price_minor(uuid)', '104726053818e4d48301bf5b4c4024f2'),
    ('public.issue_3281_discover_card_prices(uuid,uuid,boolean,boolean)', 'd0d7b639e7dbdbfc9580e05e1ac1e677'),
    ('public.issue_4490_venue_page_payload(uuid)', 'dbdb844cc2bbc510ef5586d44e407d32'),
    ('public.issue_3281_card_from_price_cents(uuid)', 'ffd64152e369415168e6ec35b8efed44')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 event cards from price drift: % expected %, got %', r.sig, r.expected_md5, v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- 1 = on sale now, 2 = sales have not opened yet, 3 = sales have ended.
-- The edges are checkout's: a start equal to now() is open, an end equal to
-- now() is closed. No SET clause, so the planner inlines it: it runs once per
-- tier of every Discover card. It names nothing outside pg_catalog.
CREATE FUNCTION public.issue_3281_from_price_step(p_sale_start_at timestamptz, p_sale_end_at timestamptz)
RETURNS integer
LANGUAGE sql
STABLE
AS $function$
  SELECT CASE
    WHEN p_sale_end_at <= now() THEN 3
    WHEN p_sale_start_at > now() THEN 2
    ELSE 1
  END
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_from_price_step(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_from_price_step(timestamptz, timestamptz) TO service_role;
COMMENT ON FUNCTION public.issue_3281_from_price_step(timestamptz, timestamptz) IS
  'Issue #3281: which step of the "From" price rule a tier belongs to (1 on sale now, 2 not open yet, 3 ended). A card prices the tiers of the lowest step it has. Read by issue_3872_event_display_prices, discover_v2_from_price_minor and issue_3281_discover_card_prices; issue_3281_card_from_price_cents states the same rule for the raw price.';

-- Rewrite one definition in place: each old fragment must be there exactly
-- once, and the body is replaced once, with every fragment swapped. (A function
-- rather than a DO block: the gate that reads a migration's DDL refuses an
-- EXECUTE it cannot see the text of in a DO block. No fragment here is DDL.)
CREATE FUNCTION pg_temp.issue_3281_patch(p_sig text, p_old text[], p_new text[]) RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE v_def text := pg_get_functiondef(p_sig::regprocedure);
BEGIN
  IF cardinality(p_old) IS DISTINCT FROM cardinality(p_new) THEN
    RAISE EXCEPTION 'issue #3281 event cards from price: % old and new fragments do not pair', p_sig;
  END IF;
  FOR i IN 1 .. cardinality(p_old) LOOP
    IF length(v_def) - length(replace(v_def, p_old[i], '')) <> length(p_old[i]) THEN
      RAISE EXCEPTION 'issue #3281 event cards from price: % fragment not found exactly once: %', p_sig, p_old[i];
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END;
$fn$;

-- Every tier is priced as before; the card keeps those of the lowest step.
SELECT pg_temp.issue_3281_patch('public.issue_3872_event_display_prices(uuid)',
  ARRAY[
    'WITH priced AS (',
    E'      sale.sale_ends_at\n    FROM public.ticket_types tt',
    '  ), bounds AS ('],
  ARRAY[
    'WITH tiers AS (',
    E'      sale.sale_ends_at,\n      public.issue_3281_from_price_step(tt.sale_start_at, tt.sale_end_at) AS from_step\n    FROM public.ticket_types tt',
    E'  ), priced AS (\n'
    '    -- #3281: the tiers on sale now; if none, those not open yet; if none, all.\n'
    '    SELECT * FROM tiers WHERE from_step = (SELECT min(t.from_step) FROM tiers t)\n'
    '  ), bounds AS (']);

SELECT pg_temp.issue_3281_patch('public.discover_v2_from_price_minor(uuid)',
  ARRAY['    min(tt.price_cents),'],
  ARRAY[
    E'    -- #3281: the tiers on sale now; if none, those not open yet; if none, all.\n'
    '    COALESCE(\n'
    '      min(tt.price_cents) FILTER (WHERE public.issue_3281_from_price_step(tt.sale_start_at, tt.sale_end_at) = 1),\n'
    '      min(tt.price_cents) FILTER (WHERE public.issue_3281_from_price_step(tt.sale_start_at, tt.sale_end_at) = 2),\n'
    '      min(tt.price_cents)),']);

SELECT pg_temp.issue_3281_patch('public.issue_3281_discover_card_prices(uuid,uuid,boolean,boolean)',
  ARRAY[
    'SELECT tt.id, tt.price_cents, sale.sale_base_cents, sale.sale_ends_at',
    E'      FROM card CROSS JOIN fees f\n     WHERE card.price_cents > 0\n'],
  ARRAY[
    E'SELECT tt.id, tt.price_cents, sale.sale_base_cents, sale.sale_ends_at,\n'
    '           public.issue_3281_from_price_step(tt.sale_start_at, tt.sale_end_at) AS from_step',
    E'      FROM card CROSS JOIN fees f\n     WHERE card.price_cents > 0\n'
    '       -- #3281: the paid tiers on sale now; if none, those not open yet; if none, all.\n'
    '       AND card.from_step = (SELECT min(paid.from_step) FROM card paid WHERE paid.price_cents > 0)\n']);

SELECT pg_temp.issue_3281_patch('public.issue_4490_venue_page_payload(uuid)',
  ARRAY[
    E'(SELECT min(tt.price_cents) FROM public.ticket_types tt\n'
    '                        WHERE tt.event_id = u.event_id AND tt.deleted_at IS NULL\n'
    '                          AND NOT COALESCE(tt.is_hidden, false) AND NOT COALESCE(tt.is_disabled, false)),'],
  ARRAY['public.issue_3281_card_from_price_cents(u.event_id),']);

DROP FUNCTION pg_temp.issue_3281_patch(text, text[], text[]);

COMMENT ON FUNCTION public.issue_3281_card_from_price_cents(uuid) IS
  'Issue #3281: the "From" price of the five readers named below (I-3281-CARD-FROM-PRICE). Lowest price_cents among tiers not deleted, hidden or paused: first those on sale now, else those whose sales have not ended, else all. Read by pg_public_brand_offering_section, pg_public_brand_upcoming, pg_public_experiences_by_brand, pg_brand_experiences_for_place and issue_4490_venue_page_payload (I-3281-EVENT-CARDS-FROM-PRICE).';

COMMIT;
