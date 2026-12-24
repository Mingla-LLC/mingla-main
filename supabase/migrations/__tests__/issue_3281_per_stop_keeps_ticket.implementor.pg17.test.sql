-- Issue #3281 bundle 7a: an experience priced per stop keeps its ticket, so
-- its add-ons stay attached.
-- Migration 20290319013281_issue_3281_per_stop_keeps_ticket.sql changes one
-- branch of issue_3281_apply_experience_price_options: with no price options
-- it keeps one active ticket row and updates it in place instead of retiring
-- every row and inserting a new one.
-- Run after the full chain on PostgreSQL 17; everything rolls back.
--   B1  a draft saved again, published, and published again at a new price
--       keeps the same ticket id, one active row, no retired row, and its
--       add-on link.
--   B2  capacity set and then cleared lands on the kept row.
--   B3  with no active row, one Standard row is inserted as before.
--   B4  two active rows, the add-on on the second: the linked row is kept
--       and reset to the Standard values, the other is retired.
--   B5  which row is kept: one with a live ticket, then one with an add-on
--       link, then the lowest display_order; refunded and void tickets do
--       not count as live.
--   B6  a kept row with a live ticket is never repriced; at the same total
--       only its capacity moves.
--   B7  p_has_sales = true with no options is still refused first.
--   B8  paid to free and back on a draft: is_free follows the total and the
--       add-on link stays.
--   B9  an add-on marked for all options keeps exactly one link.
--   B10 the price-options branch is unchanged.
--   B11 a live edit with no price_options key updates the row in place.
--   B12 the function keeps its attributes and grants; its live text carries
--       the change.
--   B13 an open checkout is not revoked by a save that changes nothing.
-- MINGLA-INVARIANT: I-3281-PER-STOP-KEEPS-TICKET | issue #3281 | issue_3281_apply_experience_price_options called with no price options keeps one ticket row of the experience that is not deleted (a row with a live ticket first, then a row with an add-on link, then the lowest display_order) and updates it in place to the Standard values, soft-deletes only the other rows, and inserts a row only when there is none; a kept row with a live ticket is never repriced (price_change_with_sales) and at the same total only its capacity changes.
-- FAILS-ON-REVERT: each line was run on a fresh database (first failure shown).
--   the branch back on retire-every-row-then-insert (migration not applied)
--     -> B1 a draft saved again keeps its ticket id
--   the reset without the unit and sale-window columns
--     -> B4 the save goes through with a group-priced row to reset
--   the reset without the sale-window columns only
--     -> B4 the kept row is reset to the Standard values
--   the kept-row ORDER BY without its two EXISTS terms
--     -> B4 the linked row is the one kept
--   the kept-row ORDER BY without its live-ticket term only
--     -> B5 a row with a live ticket is kept ahead of a row with an add-on link
--   the sold guard removed
--     -> B6 a new total on a sold row is refused with price_change_with_sales
--   the sold row left hidden, paused or outside its sale window
--     -> Y10 a kept sold row is shown, not paused and has no sale window
--   the sold guard without its per-person test
--     -> Y9 a sold row priced per group is refused at the same total
--   "live ticket" narrowed to valid only (used, pending refund, transferred dropped)
--     -> Y1 a row whose ticket is used is never repriced
--   refunded or void tickets counted as live
--     -> Y2 a row whose only ticket is refunded can be repriced
--   a retired row's tickets counted in the second-sold-row refusal
--     -> Y3
--   capacity 0 no longer read as unlimited
--     -> Y4
--   the refusal to retire a second sold row removed
--     -> B6 a second row with a live ticket is never retired: price_change_with_sales
--   the reset without the validity window
--     -> B6 the reset clears the validity window
--   the capacity-only update replaced by the full reset
--     -> B6 the sold row keeps its name
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.b_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

-- ---------------------------------------------------------------- fixtures
INSERT INTO auth.users(id) VALUES ('32817c00-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES ('32817c00-0000-4000-8000-000000000001');

CREATE FUNCTION pg_temp.as_host() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '32817c00-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', '32817c00-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
END $$;

-- A brand that can take money, Organiser Terms accepted.
INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
  payment_country, paystack_subaccount_code)
VALUES ('32817c00-0000-4000-8100-000000000001', '32817c00-0000-4000-8000-000000000001',
  'PSK brand', 'i3281-psk-brand', 'NGN', 'paystack', 'NG', 'ACCT_i3281psk');
UPDATE public.brand_team_members
   SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
 WHERE brand_id = '32817c00-0000-4000-8100-000000000001'
   AND user_id = '32817c00-0000-4000-8000-000000000001';

-- What the wizard sends for a two-stop experience priced per stop (NULL =
-- the stop's price was left empty). p_capacity NULL sends no capacity.
CREATE FUNCTION pg_temp.payload(p_free boolean, p_stop1 integer, p_stop2 integer,
  p_capacity integer DEFAULT NULL, p_description text DEFAULT 'A walk through two good places.')
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'title', 'PSK experience', 'description', p_description,
    'currency', 'NGN', 'is_free', p_free, 'pricing_mode', 'per_stop',
    'capacity', p_capacity,
    'experience_intents', jsonb_build_array('group-fun'),
    'timezone', 'UTC', 'whenMode', 'single',
    'when', jsonb_build_object('date', to_char(now() + interval '10 days', 'YYYY-MM-DD'),
      'doorsOpen', '18:00', 'endsAt', '20:00'),
    'stops', jsonb_build_array(
      jsonb_strip_nulls(jsonb_build_object('place_name', 'First', 'ai_description', 'The first stop',
        'address', '1 First St', 'place_id', 'psk-place-1', 'lat', 6.5, 'lng', 3.4, 'stop_order', 0,
        'price_cents', p_stop1)),
      jsonb_strip_nulls(jsonb_build_object('place_name', 'Second', 'ai_description', 'The second stop',
        'address', '2 Second St', 'place_id', 'psk-place-2', 'lat', 6.6, 'lng', 3.5, 'stop_order', 1,
        'price_cents', p_stop2)))))
$$;

-- A new experience, draft or published; returns its id.
CREATE FUNCTION pg_temp.make(p_payload jsonb, p_publish boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_host();
  RETURN (public.biz_create_experience('32817c00-0000-4000-8100-000000000001', p_payload, p_publish)
            -> 'event' ->> 'id')::uuid;
END $$;
-- Save (p_publish false) or publish through the host's own call. NULL when
-- it went through, else its refusal. Each call is its own subtransaction,
-- so a refusal leaves nothing behind.
CREATE FUNCTION pg_temp.save(p_event uuid, p_payload jsonb, p_publish boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_host();
  PERFORM public.biz_publish_experience(p_event, p_payload, p_publish);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;
CREATE FUNCTION pg_temp.live_edit(p_event uuid, p_payload jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_host();
  PERFORM public.biz_update_live_experience(p_event, p_payload, 'Updating the experience for guests');
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;
-- The function under test, called directly (as the owner, like its callers).
CREATE FUNCTION pg_temp.apply(p_event uuid, p_total integer, p_capacity integer DEFAULT NULL,
  p_options jsonb DEFAULT NULL, p_has_sales boolean DEFAULT false, OUT id uuid, OUT refusal text)
LANGUAGE plpgsql AS $$
BEGIN
  id := public.issue_3281_apply_experience_price_options(p_event, 'NGN', 'per_stop', p_total, p_capacity,
          p_options, p_has_sales);
EXCEPTION WHEN OTHERS THEN refusal := SQLERRM;
END $$;

CREATE FUNCTION pg_temp.active(p_event uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.ticket_types WHERE event_id = p_event AND deleted_at IS NULL $$;
CREATE FUNCTION pg_temp.retired(p_event uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM public.ticket_types WHERE event_id = p_event AND deleted_at IS NOT NULL $$;
-- The one active ticket row (an error if there are several).
CREATE FUNCTION pg_temp.ticket(p_event uuid) RETURNS public.ticket_types LANGUAGE plpgsql STABLE AS $$
DECLARE r public.ticket_types;
BEGIN
  SELECT * INTO STRICT r FROM public.ticket_types WHERE event_id = p_event AND deleted_at IS NULL;
  RETURN r;
END $$;
-- Every ticket row of the experience, for "nothing changed" checks.
CREATE FUNCTION pg_temp.snapshot(p_event uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_agg(to_jsonb(tt) - 'updated_at' ORDER BY tt.id) FROM public.ticket_types tt WHERE tt.event_id = p_event $$;
-- Is this row exactly what the Standard insert writes for this total and
-- capacity? Returns the first column that differs, NULL when all match.
CREATE FUNCTION pg_temp.not_standard(r public.ticket_types, p_total integer, p_capacity integer) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN r.name IS DISTINCT FROM 'Standard' THEN 'name'
    WHEN r.description IS NOT NULL THEN 'description'
    WHEN r.price_cents IS DISTINCT FROM p_total THEN 'price_cents'
    WHEN r.currency IS DISTINCT FROM 'NGN' THEN 'currency'
    WHEN r.quantity_total IS DISTINCT FROM p_capacity THEN 'quantity_total'
    WHEN r.is_unlimited IS DISTINCT FROM (p_capacity IS NULL) THEN 'is_unlimited'
    WHEN r.is_free IS DISTINCT FROM (p_total = 0) THEN 'is_free'
    WHEN r.min_purchase_qty IS DISTINCT FROM 1 THEN 'min_purchase_qty'
    WHEN r.max_purchase_qty IS NOT NULL THEN 'max_purchase_qty'
    WHEN r.is_hidden THEN 'is_hidden'
    WHEN r.is_disabled THEN 'is_disabled'
    WHEN r.requires_approval THEN 'requires_approval'
    WHEN NOT r.allow_transfers THEN 'allow_transfers'
    WHEN r.password_protected THEN 'password_protected'
    WHEN NOT r.available_online THEN 'available_online'
    WHEN NOT r.available_in_person THEN 'available_in_person'
    WHEN r.waitlist_enabled THEN 'waitlist_enabled'
    WHEN r.display_order IS DISTINCT FROM 0 THEN 'display_order'
    WHEN r.price_basis IS DISTINCT FROM 'person' THEN 'price_basis'
    WHEN r.block_minutes IS NOT NULL THEN 'block_minutes'
    WHEN r.min_blocks IS NOT NULL THEN 'min_blocks'
    WHEN r.max_blocks IS NOT NULL THEN 'max_blocks'
    WHEN r.group_max IS NOT NULL THEN 'group_max'
    WHEN r.sale_start_at IS NOT NULL THEN 'sale_start_at'
    WHEN r.sale_end_at IS NOT NULL THEN 'sale_end_at'
    WHEN r.validity_start_at IS NOT NULL THEN 'validity_start_at'
    WHEN r.validity_end_at IS NOT NULL THEN 'validity_end_at'
    WHEN r.valid_occurrence_keys IS NOT NULL THEN 'valid_occurrence_keys'
    WHEN r.password_hash IS NOT NULL THEN 'password_hash'
    WHEN r.deleted_at IS NOT NULL THEN 'deleted_at'
  END $$;
-- An add-on of the experience linked to one of its ticket rows.
CREATE FUNCTION pg_temp.add_on(p_id uuid, p_event uuid, p_ticket uuid, p_all boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.ticket_add_ons(id, event_id, name, price_cents, quantity_total, is_unlimited, max_per_ticket, applies_to_all)
  VALUES (p_id, p_event, 'Lunch', 500000, NULL, true, 1, p_all);
  INSERT INTO public.ticket_add_on_links(add_on_id, event_id, target_kind, ticket_type_id)
  VALUES (p_id, p_event, 'ticket_type', p_ticket)
  ON CONFLICT (add_on_id, ticket_type_id) DO NOTHING;
END $$;
CREATE FUNCTION pg_temp.links(p_add_on uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(l.ticket_type_id ORDER BY l.ticket_type_id), '{}')
    FROM public.ticket_add_on_links l WHERE l.add_on_id = p_add_on $$;
-- A paid order holding one ticket of this ticket row, in the given state.
CREATE FUNCTION pg_temp.sell(p_n integer, p_event uuid, p_ticket_type uuid, p_status text DEFAULT 'valid') RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  o uuid := ('32817c00-0000-4000-8400-' || lpad(p_n::text, 12, '0'))::uuid;
  l uuid := ('32817c00-0000-4000-8410-' || lpad(p_n::text, 12, '0'))::uuid;
  v_price integer := (SELECT price_cents FROM public.ticket_types WHERE id = p_ticket_type);
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_email, buyer_name, total_cents, currency, payment_method,
    payment_status, source, confirmed_at, buyer_phone_e164)
  VALUES (o, p_event, 'psk' || p_n || '@mingla.test', 'Guest ' || p_n, v_price, 'NGN', 'online_card',
    'paid', 'online_checkout', now(), '+23480000' || lpad(p_n::text, 4, '0'));
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents)
  VALUES (l, o, p_ticket_type, 1, v_price, v_price);
  INSERT INTO public.tickets(order_id, event_id, ticket_type_id, status, qr_code, qr_token_hash, order_line_item_id)
  VALUES (o, p_event, p_ticket_type, p_status, 'psk-' || p_n, 'h' || p_n, l);
END $$;

-- ------------- B1: save again, publish, publish at a new price
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev1 \gset
SELECT (pg_temp.ticket(:'ev1')).id AS t1 \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000001', :'ev1', :'t1');
SELECT pg_temp.b_assert(pg_temp.save(:'ev1', pg_temp.payload(false, 70000, 30000)) IS NULL,
  'B1 fixture: the draft saves again');
SELECT pg_temp.b_assert((pg_temp.ticket(:'ev1')).id = :'t1', 'B1 a draft saved again keeps its ticket id');
SELECT pg_temp.b_assert(pg_temp.active(:'ev1') = 1 AND pg_temp.retired(:'ev1') = 0,
  'B1 a draft saved again has one active ticket row and no retired row');
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000001') = ARRAY[:'t1'::uuid],
  'B1 the add-on is still linked to the active ticket after a save');
SELECT pg_temp.b_assert(pg_temp.save(:'ev1', pg_temp.payload(false, 70000, 30000), true) IS NULL,
  'B1 fixture: the draft publishes');
SELECT pg_temp.b_assert((pg_temp.ticket(:'ev1')).id = :'t1' AND pg_temp.retired(:'ev1') = 0,
  'B1 publishing keeps the ticket id and retires nothing');
SELECT pg_temp.b_assert(pg_temp.save(:'ev1', pg_temp.payload(false, 90000, 30000), true) IS NULL,
  'B1 fixture: it publishes again at a new price');
SELECT pg_temp.b_assert((pg_temp.ticket(:'ev1')).id = :'t1' AND pg_temp.retired(:'ev1') = 0,
  'B1 publishing again at a new price keeps the ticket id and retires nothing');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev1'), 120000, NULL) IS NULL,
  format('B1 the kept ticket carries the new total and is not free, differs on %s',
         pg_temp.not_standard(pg_temp.ticket(:'ev1'), 120000, NULL)));
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000001') = ARRAY[:'t1'::uuid],
  'B1 the add-on is still linked after publishing at a new price');

-- ------------- B2: capacity set, then cleared
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev2 \gset
SELECT (pg_temp.ticket(:'ev2')).id AS t2 \gset
SELECT pg_temp.b_assert(pg_temp.save(:'ev2', pg_temp.payload(false, 70000, 30000, 12)) IS NULL,
  'B2 fixture: the draft saves with a capacity');
SELECT pg_temp.b_assert((SELECT r.id = :'t2' AND r.quantity_total = 12 AND NOT r.is_unlimited
                           FROM pg_temp.ticket(:'ev2') r),
  'B2 a capacity of 12 lands on the kept row');
SELECT pg_temp.b_assert(pg_temp.save(:'ev2', pg_temp.payload(false, 70000, 30000)) IS NULL,
  'B2 fixture: the draft saves with the capacity cleared');
SELECT pg_temp.b_assert((SELECT r.id = :'t2' AND r.quantity_total IS NULL AND r.is_unlimited
                           FROM pg_temp.ticket(:'ev2') r),
  'B2 a cleared capacity makes the kept row unlimited');
SELECT pg_temp.b_assert(pg_temp.retired(:'ev2') = 0, 'B2 capacity changes retire no row');

-- ------------- B3: no active row, one Standard row is inserted
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev3 \gset
UPDATE public.ticket_types SET deleted_at = now() WHERE event_id = :'ev3';
SELECT COALESCE(a.id::text, a.refusal) AS t3 FROM pg_temp.apply(:'ev3', 100000, 7) a \gset
SELECT pg_temp.b_assert(pg_temp.active(:'ev3') = 1 AND pg_temp.retired(:'ev3') = 1,
  'B3 with no active row exactly one row is inserted');
SELECT pg_temp.b_assert((pg_temp.ticket(:'ev3')).id::text = :'t3', 'B3 the inserted row is the id returned');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev3'), 100000, 7) IS NULL,
  format('B3 the inserted row has the Standard values, differs on %s',
         pg_temp.not_standard(pg_temp.ticket(:'ev3'), 100000, 7)));

-- ------ B4: two active rows, the add-on on the second
-- The first row is plain. The second is as far from Standard as a row gets:
-- hidden, paused, by approval, priced per group, with a sale window.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev4 \gset
SELECT (pg_temp.ticket(:'ev4')).id AS t4_plain \gset
INSERT INTO public.ticket_types(id, event_id, name, description, price_cents, currency, is_free, quantity_total,
  is_unlimited, min_purchase_qty, max_purchase_qty, is_hidden, is_disabled, requires_approval, allow_transfers,
  available_online, available_in_person, waitlist_enabled, display_order, price_basis, group_max,
  sale_start_at, sale_end_at)
VALUES ('32817c00-0000-4000-8300-000000000004', :'ev4', 'Private group', 'for six', 40000, 'NGN', false, 3,
  false, 2, 4, true, true, true, false, false, false, true, 1, 'group', 6,
  now() - interval '2 days', now() - interval '1 day');
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000004', :'ev4', '32817c00-0000-4000-8300-000000000004');
SELECT COALESCE(pg_temp.save(:'ev4', pg_temp.payload(false, 70000, 30000)), '') AS b4_refusal \gset
SELECT pg_temp.b_assert(:'b4_refusal' = '',
  format('B4 the save goes through with a group-priced row to reset, got %s', :'b4_refusal'));
SELECT pg_temp.b_assert(pg_temp.active(:'ev4') = 1
    AND (pg_temp.ticket(:'ev4')).id = '32817c00-0000-4000-8300-000000000004',
  'B4 the linked row is the one kept');
SELECT pg_temp.b_assert((SELECT deleted_at IS NOT NULL FROM public.ticket_types WHERE id = :'t4_plain'),
  'B4 the other row is retired');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev4'), 100000, NULL) IS NULL,
  format('B4 the kept row is reset to the Standard values, differs on %s',
         pg_temp.not_standard(pg_temp.ticket(:'ev4'), 100000, NULL)));
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000004')
    = ARRAY['32817c00-0000-4000-8300-000000000004'::uuid], 'B4 the add-on link is kept');
-- A person-priced row with only a sale window: the window is cleared.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev4b \gset
UPDATE public.ticket_types SET sale_start_at = now() - interval '2 days', sale_end_at = now() - interval '1 day'
 WHERE event_id = :'ev4b';
SELECT pg_temp.b_assert(pg_temp.save(:'ev4b', pg_temp.payload(false, 70000, 30000)) IS NULL,
  'B4 fixture: a draft with a sale window saves');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev4b'), 100000, NULL) IS NULL,
  format('B4 a sale window on the kept row is cleared, differs on %s',
         pg_temp.not_standard(pg_temp.ticket(:'ev4b'), 100000, NULL)));

-- ------ B5: which row is kept
-- A live ticket beats an add-on link: the original row has the link and the
-- lower display_order, the second row has a sale.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev5a \gset
SELECT (pg_temp.ticket(:'ev5a')).id AS t5a \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000005', :'ev5a', :'t5a');
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-000000000005', :'ev5a', 'Sold option', 100000, 'NGN', false, true, 1);
SELECT pg_temp.sell(51, :'ev5a', '32817c00-0000-4000-8300-000000000005');
SELECT pg_temp.b_assert((pg_temp.apply(:'ev5a', 100000)).id = '32817c00-0000-4000-8300-000000000005',
  'B5 a row with a live ticket is kept ahead of a row with an add-on link');
SELECT pg_temp.b_assert(pg_temp.active(:'ev5a') = 1
    AND (SELECT deleted_at IS NOT NULL FROM public.ticket_types WHERE id = :'t5a'),
  'B5 the unsold linked row is the one retired');
-- Refunded and void tickets are not live: the plain first row is kept.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev5b \gset
SELECT (pg_temp.ticket(:'ev5b')).id AS t5b \gset
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-000000000006', :'ev5b', 'Returned option', 100000, 'NGN', false, true, 1);
SELECT pg_temp.sell(52, :'ev5b', '32817c00-0000-4000-8300-000000000006', 'refunded');
SELECT pg_temp.sell(53, :'ev5b', '32817c00-0000-4000-8300-000000000006', 'void');
SELECT pg_temp.b_assert((pg_temp.apply(:'ev5b', 100000)).id = :'t5b',
  'B5 a row whose only tickets are refunded or void is not kept ahead of display_order');
-- Nothing sold or linked: the lowest display_order is kept.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev5c \gset
UPDATE public.ticket_types SET display_order = 5 WHERE event_id = :'ev5c';
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-000000000007', :'ev5c', 'Shown first', 40000, 'NGN', false, true, 2);
SELECT pg_temp.b_assert((pg_temp.apply(:'ev5c', 100000)).id = '32817c00-0000-4000-8300-000000000007',
  'B5 with nothing sold or linked the lowest display_order is kept');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev5c'), 100000, NULL) IS NULL,
  'B5 the row kept by display_order is reset to the Standard values');

-- ------ B6: a kept row with a live ticket
-- The sold row carries a name and limits a Standard reset would wipe.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS ev6 \gset
SELECT (pg_temp.ticket(:'ev6')).id AS t6 \gset
UPDATE public.ticket_types SET name = 'Guided walk', description = 'as sold', max_purchase_qty = 4,
       requires_approval = true, allow_transfers = false
 WHERE id = :'t6';
SELECT pg_temp.sell(61, :'ev6', :'t6');
SELECT pg_temp.b_assert((pg_temp.ticket(:'ev6')).sold_count = 1, 'B6 fixture: the ticket row has one sale');
SELECT pg_temp.snapshot(:'ev6') AS snap6 \gset
SELECT pg_temp.b_assert(pg_temp.save(:'ev6', pg_temp.payload(false, 50000, 30000), true)
    IS NOT DISTINCT FROM 'price_change_with_sales',
  format('B6 a new total on a sold row is refused with price_change_with_sales, got %s',
         COALESCE(pg_temp.save(:'ev6', pg_temp.payload(false, 50000, 30000), true), 'saved')));
SELECT pg_temp.b_assert((pg_temp.apply(:'ev6', 80000)).refusal IS NOT DISTINCT FROM 'price_change_with_sales',
  'B6 the function itself refuses a new total on a sold row');
SELECT pg_temp.b_assert(pg_temp.snapshot(:'ev6') = :'snap6'::jsonb, 'B6 a refused reprice writes nothing');
SELECT pg_temp.b_assert((pg_temp.apply(:'ev6', 100000, 50)).id = :'t6',
  'B6 the same total with a new capacity keeps the sold row');
SELECT pg_temp.b_assert((SELECT r.quantity_total = 50 AND NOT r.is_unlimited FROM pg_temp.ticket(:'ev6') r),
  'B6 the new capacity lands on the sold row');
SELECT pg_temp.b_assert((SELECT r.name = 'Guided walk' FROM pg_temp.ticket(:'ev6') r),
  'B6 the sold row keeps its name');
SELECT pg_temp.b_assert(
  (to_jsonb(pg_temp.ticket(:'ev6')) - 'updated_at' - 'quantity_total' - 'is_unlimited')
    = ((:'snap6'::jsonb -> 0) - 'quantity_total' - 'is_unlimited'),
  'B6 nothing but the capacity changes on the sold row (price, description, limits, sold count)');
SELECT pg_temp.b_assert((pg_temp.apply(:'ev6', 100000)).id = :'t6', 'B6 clearing the capacity keeps the sold row');
SELECT pg_temp.b_assert((SELECT r.quantity_total IS NULL AND r.is_unlimited FROM pg_temp.ticket(:'ev6') r),
  'B6 clearing the capacity makes the sold row unlimited');

-- Two rows that both have a live ticket: neither may be retired. Same total,
-- so only the second sold row can be the reason.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS ev6b \gset
SELECT (pg_temp.ticket(:'ev6b')).id AS t6b \gset
SELECT pg_temp.sell(62, :'ev6b', :'t6b');
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-000000000008', :'ev6b', 'Also sold', 100000, 'NGN', false, true, 1);
SELECT pg_temp.sell(63, :'ev6b', '32817c00-0000-4000-8300-000000000008');
SELECT pg_temp.snapshot(:'ev6b') AS snap6b \gset
SELECT pg_temp.b_assert((pg_temp.apply(:'ev6b', 100000)).refusal IS NOT DISTINCT FROM 'price_change_with_sales',
  'B6 a second row with a live ticket is never retired: price_change_with_sales');
SELECT pg_temp.b_assert(pg_temp.snapshot(:'ev6b') = :'snap6b'::jsonb AND pg_temp.active(:'ev6b') = 2,
  'B6 refusing to retire a sold row writes nothing');
-- The reset clears what a former option could still carry.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev6c \gset
UPDATE public.ticket_types
   SET validity_start_at = now(), validity_end_at = now() + interval '1 day'
 WHERE event_id = :'ev6c';
-- (The day list and the password hash are cleared by the same statement; the
-- database refuses a fixture that sets either on an experience ticket.)
SELECT pg_temp.b_assert((pg_temp.apply(:'ev6c', 100000)).refusal IS NULL, 'B6 fixture: the unsold row resets');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'ev6c'), 100000, NULL) IS NULL,
  format('B6 the reset clears the validity window, differs on %s',
         pg_temp.not_standard(pg_temp.ticket(:'ev6c'), 100000, NULL)));

-- ------ B7: p_has_sales = true with no options is refused first
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev7 \gset
SELECT pg_temp.snapshot(:'ev7') AS snap7 \gset
SELECT pg_temp.b_assert(
  (pg_temp.apply(:'ev7', 100000, NULL, NULL, true)).refusal IS NOT DISTINCT FROM 'price_change_with_sales'
  AND (pg_temp.apply(:'ev7', 100000, NULL, '[]'::jsonb, true)).refusal IS NOT DISTINCT FROM 'price_change_with_sales'
  AND (pg_temp.apply(:'ev7', 100000, NULL, '{}'::jsonb, true)).refusal IS NOT DISTINCT FROM 'price_change_with_sales',
  'B7 p_has_sales = true with no options raises price_change_with_sales');
SELECT pg_temp.b_assert(pg_temp.snapshot(:'ev7') = :'snap7'::jsonb, 'B7 the refusal writes nothing');

-- ------ B8: paid to free and back on a draft
-- Observed and pinned: the add-on link stays on the kept row both ways
-- (free tickets may carry paid add-ons while free_parent_enabled is on).
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev8 \gset
SELECT (pg_temp.ticket(:'ev8')).id AS t8 \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000008', :'ev8', :'t8');
SELECT pg_temp.b_assert(pg_temp.save(:'ev8', pg_temp.payload(true, 0, 0)) IS NULL, 'B8 fixture: the draft saves as free');
SELECT pg_temp.b_assert((SELECT r.id = :'t8' AND r.is_free AND r.price_cents = 0 FROM pg_temp.ticket(:'ev8') r),
  'B8 paid to free: the same row is now free at 0');
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000008') = ARRAY[:'t8'::uuid],
  'B8 the add-on link stays when the ticket turns free');
SELECT pg_temp.b_assert(pg_temp.save(:'ev8', pg_temp.payload(false, 60000, 30000)) IS NULL,
  'B8 fixture: the draft saves as paid again');
SELECT pg_temp.b_assert((SELECT r.id = :'t8' AND NOT r.is_free AND r.price_cents = 90000 FROM pg_temp.ticket(:'ev8') r),
  'B8 free to paid: the same row is paid at the new total');
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000008') = ARRAY[:'t8'::uuid]
    AND pg_temp.retired(:'ev8') = 0,
  'B8 the add-on link stays when the ticket turns paid again, and no row is retired');

-- ------ B9: an add-on marked for all options keeps exactly one link
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev9 \gset
SELECT (pg_temp.ticket(:'ev9')).id AS t9 \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000009', :'ev9', :'t9', true);
SELECT pg_temp.b_assert(pg_temp.save(:'ev9', pg_temp.payload(false, 70000, 30000)) IS NULL, 'B9 fixture: the draft saves');
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-000000000009') = ARRAY[:'t9'::uuid]
    AND (pg_temp.ticket(:'ev9')).id = :'t9',
  'B9 an add-on for all options has exactly one link, to the kept ticket');

-- ------ B10: the price-options branch is unchanged
-- Pinned from the functions as they were before this migration: an option
-- sent with its id is updated in place, an option left out is retired, a
-- new one is inserted, and the first option's id is returned.
SELECT pg_temp.make((pg_temp.payload(false, NULL, NULL) - 'pricing_mode')
  || '{"pricing_mode":"whole","whole_price_cents":50000,"price_options":[{"name":"Adult","price_cents":50000},{"name":"Child","price_cents":20000}]}') AS ev10 \gset
SELECT id AS adult FROM public.ticket_types WHERE event_id = :'ev10' AND name = 'Adult' AND deleted_at IS NULL \gset
SELECT pg_temp.b_assert(
  (SELECT array_agg(name || ':' || price_cents || ':' || display_order ORDER BY display_order)
     FROM public.ticket_types WHERE event_id = :'ev10' AND deleted_at IS NULL) = ARRAY['Adult:50000:0', 'Child:20000:1'],
  'B10 two price options create two rows');
SELECT pg_temp.b_assert(
  public.issue_3281_apply_experience_price_options(:'ev10', 'NGN', 'whole', 50000, NULL,
    jsonb_build_array(jsonb_build_object('id', :'adult', 'name', 'Adult', 'price_cents', 60000),
                      jsonb_build_object('name', 'Senior', 'price_cents', 30000)), false) = :'adult',
  'B10 the options branch returns the first option''s id');
SELECT pg_temp.b_assert(
  (SELECT array_agg(name || ':' || price_cents || ':' || display_order || ':' || (deleted_at IS NOT NULL)
                    ORDER BY name)
     FROM public.ticket_types WHERE event_id = :'ev10')
    = ARRAY['Adult:60000:0:false', 'Child:20000:1:true', 'Senior:30000:1:false']
  AND (SELECT id FROM public.ticket_types WHERE event_id = :'ev10' AND name = 'Adult') = :'adult',
  'B10 the options branch updates, inserts and retires as before');

-- ------ B11: a live edit with no price_options key
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS ev11 \gset
SELECT (pg_temp.ticket(:'ev11')).id AS t11 \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-000000000011', :'ev11', :'t11');
SELECT pg_temp.b_assert(
  pg_temp.live_edit(:'ev11', pg_temp.payload(false, 90000, 30000, NULL, 'A longer walk now.')) IS NULL,
  'B11 fixture: the live edit goes through');
SELECT pg_temp.b_assert((SELECT r.id = :'t11' AND r.price_cents = 120000 FROM pg_temp.ticket(:'ev11') r)
    AND pg_temp.retired(:'ev11') = 0
    AND pg_temp.links('32817c00-0000-4000-8350-000000000011') = ARRAY[:'t11'::uuid],
  'B11 a live edit updates the same row in place and keeps the add-on link');

-- ------ B12: attributes, grants and the live text
SELECT pg_temp.b_assert(
  (SELECT p.prosecdef AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
          AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']
          AND p.prorettype = 'uuid'::regtype
          AND p.proacl::text = '{postgres=X/postgres,service_role=X/postgres}'
     FROM pg_proc p
    WHERE p.oid = 'public.issue_3281_apply_experience_price_options(uuid,text,text,integer,integer,jsonb,boolean)'::regprocedure),
  'B12 the function keeps SECURITY DEFINER, its search_path and its grants (service_role only)');
SELECT pg_temp.b_assert(
  (SELECT d LIKE '%issue #3281: keep one ticket row%'
          AND d NOT LIKE E'%WHERE event_id = p\\_event\\_id AND deleted\\_at IS NULL;\n    INSERT INTO public.ticket\\_types (%'
          AND d LIKE '%WHERE event_id = p_event_id AND deleted_at IS NULL AND id <> v_first;%'
     FROM (SELECT pg_get_functiondef('public.issue_3281_apply_experience_price_options(uuid,text,text,integer,integer,jsonb,boolean)'::regprocedure) AS d) x),
  'B12 the live text keeps one row and no longer retires every row before inserting');
DO $b12$
DECLARE v_role text; v_state text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_state := NULL;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.issue_3281_apply_experience_price_options(gen_random_uuid(), 'NGN', 'per_stop', 0, NULL, NULL, false);
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    RESET ROLE;
    PERFORM pg_temp.b_assert(v_state = '42501',
      format('B12 %s calling the function is refused with 42501, got %s', v_role, v_state));
  END LOOP;
END;
$b12$;

-- ------ B13: an open checkout survives a save that changes nothing
-- The function is called directly: the host's publish call also rewrites the
-- dates of a published experience, which closes open checkouts on its own.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS ev13 \gset
SELECT (pg_temp.ticket(:'ev13')).id AS t13 \gset
INSERT INTO public.ticket_checkout_sessions(id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164,
  status, idempotency_key, expires_at, currency, total_cents, subtotal_cents)
VALUES ('32817c00-0000-4000-8900-000000000013', :'ev13', '32817c00-0000-4000-8100-000000000001', 'Buyer',
  'psk-buyer@mingla.test', '+2348000009913', 'requires_payment', 'psk-b13-key', now() + interval '30 minutes',
  'NGN', 100000, 100000);
SELECT epoch AS epoch13 FROM (SELECT COALESCE(max(epoch), 0) AS epoch FROM public.event_checkout_admission_state
                               WHERE event_id = :'ev13') s \gset
SELECT pg_temp.b_assert((pg_temp.apply(:'ev13', 100000)).id = :'t13', 'B13 fixture: the unchanged save keeps the row');
SELECT pg_temp.b_assert(
  (SELECT s.status = 'requires_payment' AND s.revoked_at IS NULL
     FROM public.ticket_checkout_sessions s WHERE s.id = '32817c00-0000-4000-8900-000000000013'),
  'B13 an open checkout is not revoked by a save that changes nothing');
SELECT pg_temp.b_assert(
  (SELECT COALESCE(max(epoch), 0) FROM public.event_checkout_admission_state WHERE event_id = :'ev13') = :epoch13,
  'B13 the experience''s checkout epoch does not move on a save that changes nothing');
-- A draft saved again, unchanged, through the host's own call does not move it either.
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS ev13d \gset
SELECT epoch AS epoch13d FROM (SELECT COALESCE(max(epoch), 0) AS epoch FROM public.event_checkout_admission_state
                                WHERE event_id = :'ev13d') s \gset
SELECT pg_temp.b_assert(pg_temp.save(:'ev13d', pg_temp.payload(false, 70000, 30000)) IS NULL,
  'B13 fixture: the draft saves again');
SELECT pg_temp.b_assert(
  (SELECT COALESCE(max(epoch), 0) FROM public.event_checkout_admission_state WHERE event_id = :'ev13d') = :epoch13d,
  'B13 a draft saved again unchanged does not move its checkout epoch');
-- A real change still closes it.
SELECT pg_temp.b_assert((pg_temp.apply(:'ev13', 100000, 5)).id = :'t13', 'B13 fixture: a capacity change keeps the row');
SELECT pg_temp.b_assert(
  (SELECT s.revoked_at IS NOT NULL FROM public.ticket_checkout_sessions s
    WHERE s.id = '32817c00-0000-4000-8900-000000000013'),
  'B13 a capacity change still revokes the open checkout');

-- ---- B14: further cases from the independent review (labels Y1 to Y9)
-- Y1 a used ticket is live
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y1 \gset
SELECT (pg_temp.ticket(:'y1')).id AS ty1 \gset
SELECT pg_temp.sell(901, :'y1', :'ty1', 'used');
SELECT pg_temp.b_assert((pg_temp.apply(:'y1', 80000)).refusal IS NOT DISTINCT FROM 'price_change_with_sales', 'Y1 a row whose ticket is used is never repriced');
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y1b \gset
SELECT (pg_temp.ticket(:'y1b')).id AS ty1b \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-0000000000c1', :'y1b', :'ty1b');
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-0000000000c1', :'y1b', 'Used option', 100000, 'NGN', false, true, 1);
SELECT pg_temp.sell(902, :'y1b', '32817c00-0000-4000-8300-0000000000c1', 'used');
SELECT pg_temp.b_assert((pg_temp.apply(:'y1b', 100000)).id = '32817c00-0000-4000-8300-0000000000c1', 'Y1 a row with a used ticket is kept ahead of a row with an add-on link');
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y1c \gset
SELECT (pg_temp.ticket(:'y1c')).id AS ty1c \gset
SELECT pg_temp.sell(903, :'y1c', :'ty1c');
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order)
VALUES ('32817c00-0000-4000-8300-0000000000c2', :'y1c', 'Used option', 100000, 'NGN', false, true, 1);
SELECT pg_temp.sell(904, :'y1c', '32817c00-0000-4000-8300-0000000000c2', 'used');
SELECT pg_temp.b_assert((pg_temp.apply(:'y1c', 100000)).refusal IS NOT DISTINCT FROM 'price_change_with_sales' AND pg_temp.active(:'y1c') = 2, 'Y1 a second row whose ticket is used is never retired');
-- Y2 refunded / void only tickets are not live for the price guard
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y2 \gset
SELECT (pg_temp.ticket(:'y2')).id AS ty2 \gset
SELECT pg_temp.sell(905, :'y2', :'ty2', 'refunded');
SELECT pg_temp.b_assert((pg_temp.apply(:'y2', 80000)).id = :'ty2', 'Y2 a row whose only ticket is refunded can be repriced');
SELECT pg_temp.b_assert(pg_temp.not_standard(pg_temp.ticket(:'y2'), 80000, NULL) IS NULL, 'Y2 and carries the new total');
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y2b \gset
SELECT (pg_temp.ticket(:'y2b')).id AS ty2b \gset
SELECT pg_temp.sell(906, :'y2b', :'ty2b', 'void');
SELECT pg_temp.b_assert((pg_temp.apply(:'y2b', 80000)).id = :'ty2b', 'Y2 a row whose only ticket is void can be repriced');
SELECT pg_temp.b_assert((pg_temp.ticket(:'y2b')).price_cents = 80000, 'Y2 void: carries the new total');
-- Y3 a retired row that still holds a live ticket does not block the save
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y3 \gset
SELECT (pg_temp.ticket(:'y3')).id AS ty3 \gset
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order, deleted_at)
VALUES ('32817c00-0000-4000-8300-0000000000c3', :'y3', 'Standard', 100000, 'NGN', false, true, 0, now());
SELECT pg_temp.sell(907, :'y3', '32817c00-0000-4000-8300-0000000000c3');
SELECT pg_temp.b_assert((pg_temp.apply(:'y3', 120000)).id = :'ty3', 'Y3 a retired row with a live ticket does not block repricing the active row');
SELECT pg_temp.b_assert((pg_temp.ticket(:'y3')).price_cents = 120000, 'Y3 the active row carries the new total');
-- Y4 capacity 0 means unlimited
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS y4 \gset
SELECT pg_temp.b_assert((pg_temp.apply(:'y4', 100000, 0)).refusal IS NULL, 'Y4 a capacity of 0 is accepted');
SELECT pg_temp.b_assert((SELECT r.quantity_total IS NULL AND r.is_unlimited FROM pg_temp.ticket(:'y4') r), 'Y4 a capacity of 0 makes the row unlimited');
SELECT pg_temp.sell(908, :'y4', (pg_temp.ticket(:'y4')).id);
SELECT pg_temp.b_assert((pg_temp.apply(:'y4', 100000, 9)).refusal IS NULL AND (pg_temp.apply(:'y4', 100000, 0)).refusal IS NULL, 'Y4 a capacity of 0 is accepted on a sold row');
SELECT pg_temp.b_assert((SELECT r.quantity_total IS NULL AND r.is_unlimited FROM pg_temp.ticket(:'y4') r), 'Y4 a capacity of 0 makes the sold row unlimited');
-- Y6 display_order beats created_at; created_at beats id
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS y6 \gset
UPDATE public.ticket_types SET display_order = 5, created_at = now() - interval '2 days' WHERE event_id = :'y6';
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order, created_at)
VALUES ('32817c00-0000-4000-8300-0000000000c6', :'y6', 'Shown first', 40000, 'NGN', false, true, 2, now());
SELECT pg_temp.b_assert((pg_temp.apply(:'y6', 100000)).id = '32817c00-0000-4000-8300-0000000000c6', 'Y6 the lowest display_order is kept even when another row is older');
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000)) AS y6b \gset
UPDATE public.ticket_types SET display_order = 0, created_at = now() - interval '1 day' WHERE event_id = :'y6b';
INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, is_free, is_unlimited, display_order, created_at)
VALUES ('00000000-0000-4000-8300-0000000000c7', :'y6b', 'Newer, lower id', 40000, 'NGN', false, true, 0, now());
SELECT pg_temp.b_assert((pg_temp.apply(:'y6b', 100000)).id <> '00000000-0000-4000-8300-0000000000c7', 'Y6 at the same display_order the older row is kept');
-- Y8 three saves, add-on for all options
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y8 \gset
SELECT (pg_temp.ticket(:'y8')).id AS ty8 \gset
SELECT pg_temp.add_on('32817c00-0000-4000-8350-0000000000c8', :'y8', :'ty8', true);
SELECT pg_temp.b_assert(pg_temp.save(:'y8', pg_temp.payload(false, 70000, 30000), true) IS NULL AND pg_temp.save(:'y8', pg_temp.payload(false, 70000, 30000), true) IS NULL AND pg_temp.save(:'y8', pg_temp.payload(false, 80000, 30000), true) IS NULL, 'Y8 fixture');
SELECT pg_temp.b_assert(pg_temp.links('32817c00-0000-4000-8350-0000000000c8') = ARRAY[:'ty8'::uuid] AND pg_temp.active(:'y8') = 1 AND pg_temp.retired(:'y8') = 0, 'Y8 created published, saved three times: one row, one link');
-- Y9 a sold row priced per group is not accepted as a per-stop ticket, even at the same total
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y9 \gset
SELECT (pg_temp.ticket(:'y9')).id AS ty9 \gset
UPDATE public.ticket_types SET price_basis = 'group', group_max = 6 WHERE id = :'ty9';
SELECT pg_temp.sell(990, :'y9', :'ty9');
SELECT pg_temp.b_assert((pg_temp.apply(:'y9', 100000)).refusal IS NOT DISTINCT FROM 'price_change_with_sales', 'Y9 a sold row priced per group is refused at the same total');
SELECT pg_temp.b_assert((SELECT r.price_basis = 'group' AND r.group_max = 6 AND r.deleted_at IS NULL FROM pg_temp.ticket(:'y9') r), 'Y9 the sold per-group row is left as it was');

-- Y10 a sold row that was hidden, paused and past its sale window is buyable again, and keeps its name and price
SELECT pg_temp.make(pg_temp.payload(false, 70000, 30000), true) AS y10 \gset
SELECT (pg_temp.ticket(:'y10')).id AS ty10 \gset
SELECT pg_temp.sell(991, :'y10', :'ty10');
UPDATE public.ticket_types SET name = 'As sold', is_hidden = true, is_disabled = true, available_online = false,
       available_in_person = false, sale_start_at = now() - interval '2 days',
       sale_end_at = now() - interval '1 day' WHERE id = :'ty10';
SELECT pg_temp.b_assert((pg_temp.apply(:'y10', 100000)).id = :'ty10', 'Y10 the sold row is kept');
SELECT pg_temp.b_assert((SELECT NOT r.is_hidden AND NOT r.is_disabled AND r.available_online AND r.available_in_person
                                AND r.sale_start_at IS NULL AND r.sale_end_at IS NULL
                                AND r.name = 'As sold' AND r.price_cents = 100000 AND r.sold_count = 1
                           FROM pg_temp.ticket(:'y10') r),
  'Y10 a kept sold row is shown, not paused and has no sale window, with its name, price and sold count as they were');

ROLLBACK;
