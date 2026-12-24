-- issue #3281 bundle 6: a card's "From" price is a price someone can buy.
--
-- The gap. Four public readers compute price_from_cents as the lowest
-- price_cents of every tier that is not deleted, hidden or paused. A cheaper
-- tier whose sales have not opened (sale_start_at in the future) or have
-- ended (sale_end_at passed) still set it, so a brand-page card read
-- "From 5,000" while the cheapest ticket on sale cost 8,000. The event
-- page's own bar was fixed in the apps (#4874, ticketIsSellable); these
-- prices are computed here.
--
-- The rule, in one helper (issue_3281_card_from_price_cents), over the same
-- tiers as before (not deleted, hidden or paused):
--   1. the lowest price among tiers on sale now
--      (sale_start_at NULL or <= now(), and sale_end_at NULL or > now());
--   2. if none is on sale now, the lowest among tiers whose sales have not
--      ended (an event that opens next week shows the price it opens at,
--      never an early-bird price that is gone for good);
--   3. if every tier's sales have ended, the lowest of all (unchanged).
-- The window edges match checkout and public search: a start equal to now()
-- is open, an end equal to now() is closed. A tier with no window behaves as
-- before, and an event with no tier still answers NULL.
-- Not part of the rule, unchanged: sold-out tiers, tiers that need approval
-- and tiers sold only at the door still count. is_free is untouched.
--
-- The readers. Each one's live definition is pinned by md5, then rewritten in
-- place: the old price subquery, found exactly once, becomes a call to the
-- helper. Nothing else in the body, the signature, the volatility, SECURITY
-- DEFINER, search_path or the grants moves (the technique of
-- 20290102003281_issue_3281_stop_address_choice.sql, which is why no reader
-- body is restated here).
--   - pg_public_brand_offering_section: brand page sections (buyer web,
--     Explorer, the Host teaser).
--   - pg_public_brand_upcoming: the brand page's upcoming list; also read,
--     without the price, by the brand chat summary and followed-brand
--     moments.
--   - pg_public_experiences_by_brand: the brand page's Experiences rail. The
--     Mingla Sites offerings feed reads this price too, so an experience card
--     on a brand's site follows the same rule from the moment this applies.
--   - pg_brand_experiences_for_place: a place's experiences in Explorer.
--
-- Safe before or after the merge: no app change, the same row shapes.
-- Undo: replace the helper's body with the old plain minimum over the same
-- tiers (one statement; the readers then answer as before). Never drop the
-- helper while a reader calls it: a SQL body records no dependency, so the
-- drop succeeds and every reader then fails.
-- Gate: __tests__/issue_3281_card_from_price.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pg_public_brand_offering_section(text,text,timestamp with time zone,uuid,integer)', '0589fe96117d0495f0bbafabc8104727'),
    ('public.pg_public_brand_upcoming(text,timestamp with time zone,integer)', '191262b2e61ddff1e3ec40d6ccc0bd2d'),
    ('public.pg_public_experiences_by_brand(text)', '1fc2b90a8e95c23cb6033b1ff7449d34'),
    ('public.pg_brand_experiences_for_place(uuid)', '0c7f9585ca787afa488862872999ce60')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 card from price drift: % expected %, got %', r.sig, r.expected_md5, v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Invariant I-3281-CARD-FROM-PRICE (declared in __tests__/issue_3281_card_from_price.implementor.pg17.test.sql).
-- Called only from inside the four SECURITY DEFINER readers, which run as
-- their owner; no client role may call it.
CREATE FUNCTION public.issue_3281_card_from_price_cents(p_event_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    min(tt.price_cents) FILTER (
      WHERE (tt.sale_start_at IS NULL OR tt.sale_start_at <= now())
        AND (tt.sale_end_at IS NULL OR tt.sale_end_at > now())),
    min(tt.price_cents) FILTER (
      WHERE tt.sale_end_at IS NULL OR tt.sale_end_at > now()),
    min(tt.price_cents))::bigint
  FROM public.ticket_types tt
  WHERE tt.event_id = p_event_id
    AND tt.deleted_at IS NULL
    AND tt.is_hidden IS NOT TRUE
    AND tt.is_disabled IS NOT TRUE
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_card_from_price_cents(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_card_from_price_cents(uuid) TO service_role;
COMMENT ON FUNCTION public.issue_3281_card_from_price_cents(uuid) IS
  'Issue #3281: the "From" price of the four readers named below (I-3281-CARD-FROM-PRICE). Lowest price_cents among tiers not deleted, hidden or paused: first those on sale now, else those whose sales have not ended, else all. Read by pg_public_brand_offering_section, pg_public_brand_upcoming, pg_public_experiences_by_brand and pg_brand_experiences_for_place.';

-- Swap the old price subquery for the helper call in one reader. The old
-- subquery must be there exactly once, and gone afterwards.
CREATE FUNCTION pg_temp.issue_3281_card_price_patch(p_signature text) RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  c_old constant text :=
    '\(\s*SELECT min\(tt\.price_cents\)\s+FROM public\.ticket_types tt\s+WHERE tt\.event_id = e\.id\s+AND tt\.deleted_at IS NULL\s+AND tt\.is_hidden IS NOT TRUE\s+AND tt\.is_disabled IS NOT TRUE\s*\) AS price_from_cents,';
  c_new constant text := 'public.issue_3281_card_from_price_cents(e.id) AS price_from_cents,';
  v_def text;
  v_new text;
  v_found integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_found := regexp_count(v_def, c_old);
  IF v_found <> 1 THEN
    RAISE EXCEPTION 'issue #3281 card from price shape mismatch: % expected 1 price subquery, found %', p_signature, v_found;
  END IF;
  v_new := regexp_replace(v_def, c_old, c_new);
  IF position('min(tt.price_cents)' IN v_new) > 0
     OR regexp_count(v_new, 'issue_3281_card_from_price_cents\(e\.id\) AS price_from_cents,') <> 1
     OR length(v_new) >= length(v_def) THEN
    RAISE EXCEPTION 'issue #3281 card from price patch failed for %', p_signature;
  END IF;
  EXECUTE v_new;
END;
$patch$;

SELECT pg_temp.issue_3281_card_price_patch('public.pg_public_brand_offering_section(text,text,timestamp with time zone,uuid,integer)');
SELECT pg_temp.issue_3281_card_price_patch('public.pg_public_brand_upcoming(text,timestamp with time zone,integer)');
SELECT pg_temp.issue_3281_card_price_patch('public.pg_public_experiences_by_brand(text)');
SELECT pg_temp.issue_3281_card_price_patch('public.pg_brand_experiences_for_place(uuid)');

DROP FUNCTION pg_temp.issue_3281_card_price_patch(text);

COMMIT;
