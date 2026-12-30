-- #5022: a phone order's card refund that does not go through is told once,
-- and can be tried again from Orders, once and never for more than was paid.
-- MINGLA-INVARIANT: I-5022-ORDER-REFUND-FAILURE-TOLD | issue #5022 | Every failure of a phone order's card refund tells the people who can refund there and the guest once each, and leaves the order with something to try again
-- MINGLA-INVARIANT: I-5022-OLD-REFUND-FAILURES-FILLED | issue #5022 | A card refund of a phone order that failed before failures were told is filled in once, tells the team once and never the guest, and is left alone when the money went back another way
-- MINGLA-INVARIANT: I-5022-REPLACED-REFUND-LEAVES-REVIEW | issue #5022 | A failed refund of an order leaves the review list when, and only when, the guest has all of its money another way, comes back to it if that stops being so, and stays while the guest may have been paid twice, a payout has to be put right or a dispute is open
-- MINGLA-INVARIANT: I-5022-ORDER-REFUND-ALERT-OPENS | issue #5022 | The alert about an order's failed refund goes only to people who may refund at the venue and may open its orders. The brand's owner is always one (tg_brand_team_members_removal_guard keeps that row)
-- MINGLA-INVARIANT: I-5022-ASK-BEFORE-TRYING-AGAIN | issue #5022 | A venue order's failed card refund is sent again only by a caller that has just asked the provider for every refund of that payment and handed the answer in here (issue_5022_refund_requeue refuses without it), and it never sends more than is left and owed
-- MINGLA-INVARIANT: I-5022-DASHBOARD-REFUND-READ-FIRST | issue #5022 | News that a dashboard refund was made or is on its way counts as money back only once its provider was asked how it stands now: the news may be old, and the refund may have failed since. Until then the money stays owed
-- MINGLA-INVARIANT: I-5022-OLD-CALLERS-RECORD-IT | issue #5022 | News of a venue order's refund that disagrees with what is recorded is never refused with an error: a webhook gives up after five or six of those and the news is lost
-- MINGLA-INVARIANT: I-5022-DASHBOARD-REFUND-FAILURE-TOLD | issue #5022 | When a dashboard refund that was counted fails and the guest is owed more again, the people who heard about the first failure hear once more, in Orders and at the Till, with what is owed now. Once for each dashboard refund, however often its news comes
-- MINGLA-INVARIANT: I-5022-MESSAGES-NEVER-NAME-MORE | issue #5022 | On each channel, what the messages about one order's refunds that are still owed name together is never more than is owed when each one leaves, however many workers send them and in whatever order
-- MINGLA-INVARIANT: I-5022-GUEST-HEARS-WHEN-MORE-IS-OWED | issue #5022 | When a dashboard refund that was counted fails and more is owed than the guest was told, they get the same message once more, with all that is owed now, in place of what they were told before. Once for each dashboard refund, however often its news comes
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day' WHERE moment = 'refund_stuck';
INSERT INTO t50_ids SELECT k, gen_random_uuid() FROM unnest(array['refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind']) k;
INSERT INTO auth.users (id, email) SELECT v, k || '@t5022-order.test' FROM t50_ids WHERE k IN ('refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind');
INSERT INTO public.admin_users (id, email, role, status) VALUES (public.t50_id('helper'), 'helper@t5022-order.test', 'admin', 'active');
INSERT INTO public.brand_team_members (id, brand_id, user_id, role, accepted_at, removed_at, granted_via, granted_admin_user_id)
SELECT gen_random_uuid(), public.t50_id('brand'), public.t50_id(k), r, now(), CASE WHEN k = 'left' THEN now() END, COALESCE(g, 'invite'), CASE WHEN g IS NOT NULL THEN public.t50_id('helper') END
FROM (VALUES ('refunds', 'venue_staff', NULL), ('nextdoor', 'venue_staff', NULL), ('finance', 'finance_manager', NULL), ('device', 'venue_staff', NULL), ('blind', 'venue_staff', NULL),
  ('helper', 'brand_admin', 'mingla_admin'), ('left', 'brand_admin', NULL)) x(k, r, g)
ON CONFLICT DO NOTHING;
INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities)
SELECT m.id, public.t50_id('venue'), 'custom',
  CASE i.k WHEN 'device' THEN array['venue.till_device', 'venue.sell'] WHEN 'blind' THEN array['venue.sell', 'venue.manage_money']
    ELSE array['restaurant.view_orders', 'venue.manage_money'] END
FROM public.brand_team_members m JOIN t50_ids i ON i.v = m.user_id WHERE i.k IN ('refunds', 'device', 'blind');

-- A paid phone order: bread 9.00 and soda 3.00 unless told otherwise.
CREATE FUNCTION public.t50_phone(p_k text, p_lines jsonb DEFAULT '[{"item":"bread","qty":1},{"item":"soda","qty":1}]', p_opts jsonb DEFAULT '{}') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_order(p_k, p_lines, p_opts);
  PERFORM public.t50_pay(public.t50_id(p_k));
END $f$;
CREATE FUNCTION public.t50_cancel(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.pg_venue_order_mint_refund(public.t50_id(p_k), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
  INSERT INTO t50_ids SELECT p_k || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k) AND refund_kind = 'venue_order_guest_cancel';
END $f$;
CREATE FUNCTION public.t50_sold_out(p_k text, p_no integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_out(public.t50_id(p_k), p_no);
  PERFORM public.t50_resolve(public.t50_id(p_k), p_no, NULL, p_k || p_no);
  INSERT INTO t50_ids SELECT p_k || p_no || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k)
    AND id NOT IN (SELECT v FROM t50_ids);
END $f$;
CREATE FUNCTION public.t50_team(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(i.k, ' ' ORDER BY i.k), '') FROM public.notification_outbox n JOIN t50_ids i ON i.v = n.user_id
    AND i.k IN ('owner', 'seller', 'stranger', 'refunds', 'nextdoor', 'finance', 'device', 'helper', 'left', 'blind', 'owner2')
  WHERE n.category_key = 'business.refund_stuck' AND n.payload->>'orderId' = public.t50_id(p_k)::text $f$;
CREATE FUNCTION public.t50_guest(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg((n.payload->>'channel_hint') || ':' || n.contact || ':' || (n.payload->>'amount') || ':' || (n.payload->>'venue_name'), ' ' ORDER BY n.id_no), '')
  FROM (SELECT o.*, row_number() OVER (ORDER BY (o.payload->>'refund_event_id')::bigint, o.payload->>'channel_hint') id_no FROM public.notification_outbox o) n
  WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'venue_order_id' = public.t50_id(p_k)::text $f$;
CREATE FUNCTION public.t50_owed(p_k text) RETURNS bigint LANGUAGE sql AS $f$ SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(p_k) $f$;
CREATE FUNCTION public.t50_again(p_k text, p_req uuid DEFAULT gen_random_uuid(), p_by text DEFAULT 'owner') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_refund_retry(public.t50_id(p_k), public.t50_id(p_by), p_req, '[]', public.t50_seen_order(public.t50_id(p_k)), 1) $f$;
CREATE FUNCTION public.t50_refunds(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(refund_kind || ':' || buyer_refund_requested_cents || ':' || buyer_state || ':' || active_buyer_attempt_no, ' ' ORDER BY requested_at, refund_kind)
  FROM public.source_refunds WHERE source_type = 'venue_menu_order' AND source_id = public.t50_id(p_k) $f$;

-- 1. A cancelled order: pending, then failed.
SELECT public.t50_phone('one'); SELECT public.t50_paystack(public.t50_id('one'));
SELECT public.t50_cancel('one');
SELECT public.t50_said('one', 'provider_pending');
SELECT public.t50_eq(public.t50_team('one') || public.t50_guest('one') || public.t50_owed('one'), '0', 'O1 nothing is said while it is on its way');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-1');
SELECT public.t50_eq(public.t50_team('one'), 'finance owner refunds', 'O1 whoever may refund here, once each; not a seller, the Till, Mingla''s helper or someone who left');
SELECT public.t50_eq((SELECT array[payload->>'title', payload->>'body', payload->>'deep_link', payload->>'venueId'] FROM public.notification_outbox
    WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('one')::text),
  array['A refund didn’t go through', 'Harmattan Kitchen: the guest still needs $12.00 back.',
    'mingla-business://venue/' || public.t50_id('venue') || '/orders/' || public.t50_id('one'), public.t50_id('venue')::text], 'O1 the approved words, and it opens the order');
SELECT public.t50_eq(public.t50_guest('one'), 'email:ada@example.com:$12.00:Harmattan Kitchen sms:+15550001111:$12.00:Harmattan Kitchen', 'O1 the guest by email and text');
SELECT public.t50_eq((SELECT array_agg(DISTINCT status || ' ' || next_attempt_at) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed'), array['retry_wait infinity'], 'O1 held for a sender that knows these words');
SELECT public.claim_notification_outbox(25);
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND status = 'retry_wait'), 2::bigint, 'O1 one that does not is never handed them');
SELECT public.t50_eq(public.t50_owed('one'), 1200::bigint, 'O1 the order says what the guest still needs');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-1');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-2');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE payload->>'orderId' = public.t50_id('one')::text OR payload->>'venue_order_id' = public.t50_id('one')::text), 5::bigint, 'O2 the same failure again: nobody hears twice');

-- 2. Paid, then it came back. The order is not refunded any more.
SELECT public.t50_phone('two');
UPDATE public.venue_orders SET spot_label_at_order = 'Table 7' WHERE id = public.t50_id('two');
SELECT public.t50_cancel('two');
SELECT public.t50_said('two', 'processed');
SELECT public.t50_eq((SELECT payment_status || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('two')), 'refunded0', 'O3 refunded');
SELECT public.t50_said('two', 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed');
SELECT public.t50_eq((SELECT payment_status || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('two')) || ' ' || public.t50_team('two'), 'paid1200 finance owner refunds', 'O3 a paid refund that came back is told too');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('two')::text),
  'Table 7 at Harmattan Kitchen: the guest still needs $12.00 back.', 'O3 with the table');

-- 3. Trying it again: one new try, however often it is pressed.
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'stranger'), 'not_authorized', 'O4 not a stranger');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'nextdoor'), 'not_authorized', 'O4 nor someone without the right to refund here');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'one', 'owner2'), 'not_authorized', 'O4 nor another brand''s owner');
SELECT public.t50_eq(public.t50_again('one', '50220000-0000-4000-e000-000000000001', 'refunds'), jsonb_build_object('orderId', public.t50_id('one'), 'refundFailedMinor', 0, 'replayed', false), 'O5 tried again');
SELECT public.t50_eq(public.t50_refunds('one'), 'venue_order_guest_cancel:1200:queued:2', 'O5 one refund, its second try');
SELECT public.t50_eq(public.t50_again('one', '50220000-0000-4000-e000-000000000001', 'refunds')->>'replayed', 'true', 'O5 the same press again changes nothing');
SELECT public.t50_raises('SELECT public.t50_again(''one'')', 'order_refund_not_failed', 'O5 a second person is told there is nothing left to try');
SELECT public.t50_eq(public.t50_refunds('one'), 'venue_order_guest_cancel:1200:queued:2', 'O5 still one try');
SELECT public.t50_said('one', 'failed_terminal', 'buyer_refund', 'one-old', NULL, 1, 're_old');
SELECT public.t50_eq(public.t50_owed('one'), 0::bigint, 'O5 late news of the first try changes nothing');
SELECT public.t50_said('one', 'failed_terminal');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('one')::text), 2::bigint, 'O6 the second failure is told to the team');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('one')::text), 2::bigint, 'O6 not to the guest, who had heard nothing better since');
SELECT public.t50_again('one');
SELECT public.t50_said('one', 'provider_pending');
SELECT public.t50_said('one', 'failed_terminal');
-- What the sender gets for each message of the order, the oldest first.
-- As the sender asks, in the order the refunds failed.
CREATE FUNCTION public.t50_names(p_k text, p_channel text DEFAULT 'email') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; s text;
BEGIN
  FOR r IN SELECT n.id FROM public.notification_outbox n WHERE n.category_key = 'buyer_till_refund_failed' AND n.payload->>'venue_order_id' = public.t50_id(p_k)::text
    AND n.payload->>'channel_hint' = p_channel ORDER BY (n.payload->>'refund_event_id')::bigint
  LOOP s := concat_ws(' ', s, COALESCE(public.issue_5022_order_refund_notice_amount(r.id), 'nothing')); END LOOP;
  RETURN s;
END $f$;
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('one')::text), 4::bigint, 'O6 the guest hears again after a try that was on its way');
SELECT public.t50_eq(public.t50_names('one'), '$12.00 $12.00', 'O7 the message may leave while the guest still needs it');
SELECT public.t50_again('one');
SELECT public.t50_eq(public.t50_names('one'), 'nothing nothing', 'O7 not once it is being sent again');
SELECT public.t50_said('one', 'processed');
SELECT public.t50_eq((SELECT payment_status || ':' || refunded_amount_cents || ':' || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('one')), 'refunded:1200:0', 'O8 paid at last, once');
SELECT public.t50_raises('SELECT public.t50_again(''one'')', 'order_refund_not_failed', 'O8 nothing more to try');

-- 4. Sold-out items: each is its own refund, and only what failed is sent again.
SELECT public.t50_phone('three', '[{"item":"bread","qty":1},{"item":"soda","qty":1},{"item":"cocktail","qty":1}]');
SELECT public.t50_sold_out('three', 1);
SELECT public.t50_sold_out('three', 2);
SELECT public.t50_said('three1', 'processed');
SELECT public.t50_said('three2', 'failed_terminal');
SELECT public.t50_eq((SELECT payment_status || ':' || refunded_amount_cents || ':' || refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id('three')), 'partial_refund:900:300', 'O9 one item refunded, one still owed');
SELECT public.t50_eq((SELECT payload->>'amount' FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('three')::text LIMIT 1), '$3.00', 'O9 the guest hears about that item''s money');
SELECT public.t50_again('three');
SELECT public.t50_eq((SELECT array_agg(buyer_state || active_buyer_attempt_no ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('three')), array['queued2', 'processed1'], 'O9 only that item is sent again');

-- 5. An item failed, then the whole order was cancelled and failed as well:
-- one try for all of it, never the item twice.
SELECT public.t50_phone('four');
SELECT public.t50_sold_out('four', 2);
SELECT public.t50_said('four2', 'failed_terminal');
SELECT public.t50_cancel('four');
SELECT public.t50_eq(public.t50_owed('four'), 0::bigint, 'O10 the cancelled order''s refund takes in the item that failed');
SELECT public.t50_said('four', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('four'), 1200::bigint, 'O10 all of it is owed');
SELECT public.t50_again('four');
SELECT public.t50_eq((SELECT sum(buyer_refund_requested_cents) FILTER (WHERE buyer_state = 'queued') FROM public.source_refunds WHERE source_id = public.t50_id('four')), 1200::bigint, 'O10 no more than the guest paid is sent');
SELECT public.t50_raises(format('SELECT public.t50_requeue(%L, %L)', public.t50_id('four2_ref'), 'Admin'), 'refund_over_paid', 'O10 nor from Admin beside it');

-- 6. The whole refund failed, and an item was refunded on its own since: the
-- rest goes back as a refund of its own.
SELECT public.t50_phone('five');
SELECT public.t50_cancel('five');
SELECT public.t50_said('five', 'failed_terminal');
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('five'), 300, public.t50_id('owner'), 'Sold out', 'five');
SELECT public.t50_eq(public.t50_owed('five'), 900::bigint, 'O11 what is left after the item');
SELECT public.t50_again('five');
SELECT public.t50_eq((SELECT array_agg(buyer_refund_requested_cents || buyer_state ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('five')), array['300queued', '900queued', '1200failed_terminal'], 'O11 the rest, and no more');
SELECT public.t50_eq(public.t50_owed('five'), 0::bigint, 'O11 all on its way');

-- 7. A Till device needs a PIN, as for any refund there.
SELECT public.t50_phone('six');
SELECT public.t50_cancel('six');
SELECT public.t50_said('six', 'failed_terminal');
SELECT public.t50_raises(format('SELECT public.t50_again(%L, gen_random_uuid(), %L)', 'six', 'device'), 'pin_session', 'O12 the Till asks for a PIN');
SELECT public.t50_eq(public.t50_refunds('six'), 'venue_order_guest_cancel:1200:failed_terminal:1', 'O12 and nothing was sent');

-- 8. Trouble with a message.
SELECT public.t50_phone('eight');
SELECT public.t50_cancel('eight');
CREATE FUNCTION public.t50_boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'no messages today'; END $f$;
CREATE TRIGGER t50_boom BEFORE INSERT ON public.notification_outbox FOR EACH ROW EXECUTE FUNCTION public.t50_boom();
SELECT public.t50_said('eight', 'failed_terminal');
DROP TRIGGER t50_boom ON public.notification_outbox;
SELECT public.t50_eq(public.t50_owed('eight'), 1200::bigint, 'O13 a message that cannot be written never loses the failure');

-- 9. Unanswered for a day: a person looks, for phone orders too; other refunds as before.
SELECT public.t50_phone('nine');
SELECT public.t50_cancel('nine');
UPDATE public.source_refunds SET requested_at = now() - interval '25 hours' WHERE id = public.t50_id('nine_ref');
SELECT public.schedule_source_refund_retry(public.t50_id('nine_ref'), 'provider_unavailable');
SELECT public.t50_eq((SELECT ops_status FROM public.source_refunds WHERE id = public.t50_id('nine_ref')), 'needs_review', 'O14 a day without an answer is looked at');
-- 10. Refunds that failed before any of this existed are filled in once.
-- I-5022-OLD-REFUND-FAILURES-FILLED (#5022): A card refund of a phone order that failed before failures were told is filled in once, tells the team once and never the guest, and is left alone when the money went back another way
-- As if none of it were there yet: nothing keeps the stored amount.
CREATE FUNCTION public.t50_before_it(p_off boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE t record;
BEGIN
  FOR t IN SELECT tgrelid::regclass AS tab, tgname FROM pg_trigger
           WHERE tgname LIKE 'issue\_5022\_order\_refund\_%' OR tgname LIKE 'issue\_5022\_order\_owed\_%' LOOP
    EXECUTE format('ALTER TABLE %s %s TRIGGER %I', t.tab, CASE WHEN p_off THEN 'DISABLE' ELSE 'ENABLE' END, t.tgname);
  END LOOP;
END $f$;
CREATE FUNCTION public.t50_was(p_k text, p_what text DEFAULT 'whole') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k);
  IF p_what = 'whole' THEN PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
  ELSE PERFORM public.t50_sold_out(p_k, 2); PERFORM public.t50_said(p_k || '2', 'failed_terminal'); END IF;
END $f$;
CREATE FUNCTION public.t50_days() RETURNS text LANGUAGE sql AS $f$
  SELECT md5((SELECT string_agg(c::text, '' ORDER BY c.id) FROM public.venue_day_closes c) || (SELECT string_agg(s::text, '' ORDER BY s.id) FROM public.venue_till_sales s)) $f$;
-- Money handed over since: on the Till payment the order carries, or only on the same check.
CREATE FUNCTION public.t50_was_till(p_k text, p_method text, p_minor bigint DEFAULT 1200, p_own boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF public.t50_id(p_k || '_check') IS NULL THEN PERFORM public.t50_card(p_k || '_check'); END IF;
  UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_till_sales WHERE id = public.t50_id(p_k || '_check')),
    till_payment_id = CASE WHEN p_own THEN public.t50_id(p_k || '_check_pay') ELSE till_payment_id END WHERE id = public.t50_id(p_k);
  INSERT INTO public.venue_till_refunds (payment_id, amount_minor, method, reason, by_user_id, device_user_id, business_date, client_request_id, created_at)
  SELECT id, p_minor, p_method, 'Mistake', public.t50_id('owner'), public.t50_id('owner'), business_date, gen_random_uuid(), clock_timestamp() FROM public.venue_till_payments WHERE id = public.t50_id(p_k || '_check_pay');
END $f$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.t50_before_it(true);
SET CONSTRAINTS ALL DEFERRED;
SELECT public.t50_was('w' || g) FROM generate_series(1, 9) g;
SELECT public.t50_was(k) FROM unnest(array['wa', 'wd']) k;
SELECT public.t50_was('witem', 'item');
SELECT public.t50_eq(public.t50_owed('w1') || public.t50_team('w1'), '0', 'O16 as it stands before: nothing shown, nobody told');
-- w1 is still owed. Some of the others got all of it another way, some a part.
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w2'), 1200, public.t50_id('owner'), 'Sold out', 'w2');
UPDATE public.source_refunds SET buyer_state = 'processed', buyer_refund_processed_cents = 1200 WHERE source_id = public.t50_id('w2') AND buyer_state = 'queued';
SELECT public.t50_requeue(public.t50_id('w3_ref'), 'Tried again');
SELECT public.t50_was_till('w4', 'cash');
SELECT public.t50_was_till('w5', 'own_machine', 1200, false);
SELECT public.t50_was_till('wa', 'cash', 100);
-- wd: $10 of it was refunded in Stripe's dashboard, a second one there failed.
INSERT INTO public.payment_webhook_events (created_at, stripe_event_id, type, payload, provider)
SELECT clock_timestamp(), 'evt_wd' || n, t, jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', re, 'amount', 1000, 'status', st, 'metadata', m,
  'payment_intent', (SELECT stripe_payment_intent_id FROM public.venue_orders WHERE id = public.t50_id('wd'))))), 'stripe'
FROM (VALUES (1, 'refund.created', 're_wd1', 'succeeded', '{}'::jsonb), (2, 'refund.updated', 're_wd1', 'succeeded', '{}'), (3, 'refund.created', 're_wd2', 'pending', '{}'),
  (4, 'refund.failed', 're_wd2', 'failed', '{}'), (5, 'refund.created', 're_wd3', 'succeeded', '{"source_refund_id":"ours"}')) x(n, t, re, st, m);
UPDATE public.source_refunds SET ops_status = 'resolved' WHERE id = public.t50_id('w6_ref');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, venue_order_id)
SELECT 'dp_' || k, 'ch_' || k, 'acct_t5022', public.t50_id('brand'), 1200, 'usd', st, 'fraudulent', '{}', public.t50_id(k) FROM (VALUES ('w7', 'lost'), ('w8', 'won')) x(k, st);
SELECT public.issue_4490_venue_order_mint_partial_refund(public.t50_id('w9'), 300, public.t50_id('owner'), 'Sold out', 'w9');
SELECT public.issue_4490_day_close(public.t50_id('venue'), public.issue_4490_till_business_date(public.t50_id('venue'), now()), 0, public.t50_id('owner'), NULL, gen_random_uuid());
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.t50_before_it(false);
SET CONSTRAINTS ALL DEFERRED;
CREATE TEMP TABLE t50_before ON COMMIT DROP AS SELECT public.t50_days() AS days, (SELECT count(*) FROM public.notification_outbox) AS said;
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 7, 'O17 seven are still owed');
SELECT public.t50_eq((SELECT string_agg(k || '=' || public.t50_owed(k), ' ' ORDER BY k) FROM unnest(array['w1','w2','w3','w4','w5','w6','w7','w8','w9','wa','wd','witem']) k),
  'w1=1200 w2=0 w3=0 w4=0 w5=1200 w6=0 w7=0 w8=1200 w9=900 wa=1100 wd=200 witem=300', 'O17 what each guest still needs; not one whose money went back by another refund, a retry, in cash on its own payment, by hand or through the bank; $1 of cash takes off $1, $10 from the dashboard $10; what went back on another payment of the check is not this guest''s');
SELECT public.t50_eq(public.t50_team('w1') || '|' || public.t50_team('witem') || '|' || public.t50_team('w4'), 'finance owner refunds|finance owner refunds|', 'O18 the team is told, once each');
SELECT public.t50_eq((SELECT payload->>'body' FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('w9')::text),
  'Harmattan Kitchen: the guest still needs $9.00 back.', 'O18 with what is still owed');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 21::bigint, 'O18 seven orders, three people, and no guest');
SELECT public.t50_eq(public.t50_days(), (SELECT days FROM t50_before), 'O19 checks and closed days are as they were');
SELECT public.t50_eq(public.issue_5022_order_refund_fill(), 0, 'O20 running it again fills nothing');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox) - (SELECT said FROM t50_before), 21::bigint, 'O20 and tells nobody');
SELECT public.t50_again('w1');
SELECT public.t50_said('w1', 'failed_terminal');
SELECT public.t50_eq(public.t50_guest('w1') <> '', true, 'O21 a new try that fails is a new failure: this time the guest hears too');

-- 11. A failed refund that others took the place of.
SELECT public.t50_phone('rep', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
SELECT public.t50_cancel('rep');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('rep_ref'), 'stripe_refund_refused');
SELECT public.t50_said('rep', 'failed_terminal');
CREATE FUNCTION public.t50_review(p_k text) RETURNS text LANGUAGE sql AS $f$ SELECT ops_status FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref') $f$;
SELECT public.t50_sold_out('rep', 1);
SELECT public.t50_said('rep1', 'processed');
SELECT public.t50_eq(public.t50_review('rep'), 'needs_review', 'O22 part of it is not enough');
SELECT public.t50_sold_out('rep', 2);
SELECT public.t50_said('rep2', 'provider_pending');
SELECT public.t50_eq(public.t50_owed('rep') || public.t50_review('rep'), '0needs_review', 'O22 nor is money on its way');
SELECT public.t50_said('rep2', 'processed');
SELECT public.t50_eq(public.t50_review('rep'), 'resolved', 'O22 the guest has all of it: nothing left to review');
SELECT public.t50_phone('rep4', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
SELECT public.t50_cancel('rep4');
SELECT public.issue_3645_flag_source_refund_stopped(public.t50_id('rep4_ref'), 'stripe_refund_refused');
SELECT public.t50_said('rep4', 'failed_terminal');
SELECT public.t50_sold_out('rep4', 1);
SELECT public.t50_sold_out('rep4', 2);
SELECT public.t50_said('rep42', 'provider_pending');
SELECT public.t50_said('rep41', 'processed');
SELECT public.t50_eq(public.t50_owed('rep4') || public.t50_review('rep4'), '0needs_review', 'O22 one of two paid and the other on its way: not yet');
SELECT public.t50_phone('rep3', '[{"item":"bread","qty":1}]');
SELECT public.t50_cancel('rep3');
SELECT public.t50_said('rep3', 'failed_terminal');
UPDATE public.source_refunds SET ops_status = 'needs_review', ops_note = 'Refund failed after a payout took it' WHERE id = public.t50_id('rep3_ref');
SELECT public.t50_sold_out('rep3', 1);
SELECT public.t50_said('rep31', 'processed');
SELECT public.t50_eq(public.t50_review('rep3'), 'needs_review', 'O23 a payout that has to be put right still needs a person');

-- 12. Everyone who is told can open that order, however old; nobody sees more
-- than before; and the owner, always on the team, is always told.
-- I-5022-ORDER-REFUND-ALERT-OPENS (#5022): The alert about an order's failed refund goes only to people who may refund at the venue and may open its orders. The brand's owner is always one
SELECT public.t50_phone('open');
SELECT public.t50_cancel('open');
UPDATE public.venue_orders SET created_at = now() - interval '40 days' WHERE id = public.t50_id('open');
SELECT public.t50_said('open', 'failed_terminal');
SELECT public.t50_eq(public.t50_team('open'), 'finance owner refunds', 'O25 staff who may refund but not open orders are not told');
CREATE FUNCTION public.t50_sees(p_who text, p_k text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', public.t50_id(p_who), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', public.t50_id(p_who)::text, true);
  -- What the Orders list and the opened order read.
  SET LOCAL ROLE authenticated;
  EXECUTE format('SELECT count(*) FROM public.venue_orders WHERE venue_id = %L AND id = %L AND refund_failed_minor > 0', public.t50_id('venue'), public.t50_id(p_k)) INTO n;
  RESET ROLE;
  PERFORM public.t50_service();
  RETURN n;
END $f$;
GRANT SELECT ON t50_ids TO authenticated;
SELECT public.t50_eq((SELECT string_agg(k || ':' || public.t50_sees(k, 'open'), ' ' ORDER BY k) FROM unnest(array['finance', 'owner', 'refunds', 'nextdoor', 'left']) k),
  'finance:1 left:0 nextdoor:0 owner:1 refunds:1', 'O25 everyone told can read it; nobody else gained it');
SELECT public.t50_raises(format('UPDATE public.brand_team_members SET removed_at = now() WHERE brand_id = %L AND user_id = %L', public.t50_id('brand'), public.t50_id('owner')),
  'cannot_remove_brand_account', 'O25 the owner cannot leave the team, so somebody is always told');

-- 13. One rule for what is still owed. After each thing that can change it the
-- order says so, and trying again sends exactly that or is refused.
-- I-5022-ONE-RULE-FOR-WHAT-IS-OWED (#5022): refund_failed_minor always equals issue_5022_order_refund_owed, and a retry sends exactly it or is refused
CREATE FUNCTION public.t50_debt(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k); PERFORM public.t50_cancel(p_k); PERFORM public.t50_said(p_k, 'failed_terminal');
END $f$;
-- What trying again puts on its way.
CREATE FUNCTION public.t50_sends(p_k text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v bigint := public.t50_out_there(p_k);
BEGIN
  PERFORM public.t50_again(p_k);
  RETURN (public.t50_out_there(p_k) - v) || ' sent, ' || public.t50_owed(p_k) || ' left';
EXCEPTION WHEN SQLSTATE 'PT409' THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_out_there(p_k text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(sum(buyer_refund_requested_cents), 0)::bigint FROM public.source_refunds
  WHERE source_id = public.t50_id(p_k) AND buyer_state NOT IN ('failed_terminal', 'cancelled_no_refund_due') $f$;
CREATE FUNCTION public.t50_ops(p_ref text, p_action text DEFAULT 'resolve_ops') RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  IF p_action = 'retry_terminal' THEN
    PERFORM public.issue_5022_admin_refund_retry(public.t50_id(p_ref || '_ref'), 'Again', public.t50_id('helper'), 'helper@t5022-order.test', '[]', 5000);
  ELSE
    PERFORM public.admin_request_source_refund_action(public.t50_id(p_ref || '_ref'), p_action, 'Paid by hand', public.t50_id('helper'), 'helper@t5022-order.test');
  END IF;
  RETURN 'done';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_outside(p_k text, p_re text, p_minor bigint, p_failed boolean DEFAULT false) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund(o.provider, COALESCE(o.stripe_payment_intent_id, o.paystack_reference), o.stripe_account_id, p_re, p_minor, 'USD', p_failed, NULL, true)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k) $f$;

SELECT public.t50_debt('adm');
SELECT public.t50_eq(public.t50_ops('adm') || ' ' || public.t50_owed('adm') || ' ' || public.t50_sends('adm') || ' ' || public.t50_ops('adm', 'retry_terminal'),
  'done 0 order_refund_not_failed retry_not_allowed', 'O27 sorted by Admin: nothing left to try, in Orders or in Admin');
SELECT public.t50_debt('hand'); SELECT public.t50_was_till('hand', 'cash');
SELECT public.t50_eq(public.t50_owed('hand') || ' ' || public.t50_sends('hand'), '0 order_refund_not_failed', 'O28 all of it given back in cash');
SELECT public.t50_debt('some'); SELECT public.t50_was_till('some', 'own_machine', 100);
SELECT public.t50_eq(public.t50_owed('some') || ' ' || public.t50_sends('some'), '1100 1100 sent, 0 left', 'O28 $1 of it: the rest is owed, and only the rest is sent');
SELECT public.t50_eq((SELECT string_agg(buyer_refund_requested_cents || buyer_state, ' ' ORDER BY buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('some')), '1100queued 1200failed_terminal', 'O28 as one refund');
INSERT INTO t50_ids SELECT 'somerest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('some') AND buyer_refund_requested_cents = 1100;
SELECT public.t50_said('somerest', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('some') || ' ' || public.t50_sends('some'), '1100 1100 sent, 0 left', 'O28 and when that fails, the same again');
SELECT public.t50_was_till('some', 'cash', 100);
SELECT public.t50_eq(public.t50_owed('some'), 0::bigint, 'O28 nothing is owed while it is on its way');

-- A bank dispute, open, then won, then lost.
SELECT public.t50_debt('dis');
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, venue_order_id)
SELECT 'dp_dis', 'ch_dis', 'acct_t5022', public.t50_id('brand'), 1200, 'usd', 'needs_response', 'fraudulent', '{}', public.t50_id('dis');
SELECT public.t50_eq(public.t50_owed('dis') || ' ' || public.t50_sends('dis') || ' ' || public.t50_ops('dis', 'retry_terminal'), '0 order_refund_not_failed refund_over_paid', 'O29 not while the bank decides');
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_dis';
SELECT public.t50_eq(public.t50_owed('dis'), 1200::bigint, 'O29 the venue kept the money, so it is owed again');
SELECT public.t50_eq((SELECT count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND user_id = public.t50_id('owner') AND payload->>'orderId' = public.t50_id('dis')::text), 1::bigint, 'O29 and nobody hears about the same failure twice');
UPDATE public.stripe_disputes SET status = 'lost' WHERE stripe_dispute_id = 'dp_dis';
SELECT public.t50_eq(public.t50_owed('dis') || ' ' || public.t50_sends('dis'), '0 order_refund_not_failed', 'O29 lost: the bank gave the guest the money');
SELECT public.t50_phone('nai'); SELECT public.t50_cancel('nai');
UPDATE public.venue_orders SET paystack_reference = 'ref_nai' WHERE id = public.t50_id('nai');
INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, brand_id, amount_cents, currency, status)
SELECT 'pd_nai', 'ref_nai', public.t50_id('brand'), 1200, 'ngn', 'awaiting-merchant-feedback';
SELECT public.t50_said('nai', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('nai') || public.t50_team('nai'), '0', 'O30 a refund that fails during a dispute: nothing to try, nobody told yet');
UPDATE public.paystack_disputes SET status = 'resolved', is_resolved = true, resolution = 'declined' WHERE paystack_dispute_id = 'pd_nai';
SELECT public.t50_eq(public.t50_owed('nai') || ' ' || public.t50_team('nai'), '1200 finance owner refunds', 'O30 the venue won: now it is owed, and the team is told');

-- A refund made in the provider's dashboard, told twice and in any order.
SELECT public.t50_phone('dash'); SELECT public.t50_paystack(public.t50_id('dash')); SELECT public.t50_cancel('dash'); SELECT public.t50_said('dash', 'failed_terminal');
SELECT public.t50_eq(public.t50_outside('dash', 're_dash', 1000) || public.t50_outside('dash', 're_dash', 1000), 'notednoted', 'O31 a refund made in the dashboard is this order''s');
SELECT public.t50_eq(public.t50_owed('dash'), 200::bigint, 'O31 and is counted once');
SELECT public.t50_outside('dash', 're_dash', 1000, true); SELECT public.t50_outside('dash', 're_dash', 1000);
SELECT public.t50_eq(public.t50_owed('dash'), 1200::bigint, 'O31 it failed, and stays failed');
SELECT public.t50_outside('dash', 're_dash2', 1000);
SELECT public.t50_eq(public.t50_sends('dash'), '200 sent, 0 left', 'O31 only the rest is sent');
SELECT public.t50_eq(public.issue_5022_order_outside_refund('stripe', 'pi_nobody', 'acct_t5022', 're_x', 5, 'USD', false, NULL, true), 'not_an_order', 'O31 a payment that is no phone order''s is not');
SELECT public.t50_debt('col');
UPDATE public.venue_orders SET refunded_amount_cents = 1000, payment_status = 'partial_refund' WHERE id = public.t50_id('col');
SELECT public.t50_eq(public.t50_owed('col'), 1200::bigint, 'O31 what went back is counted from the refunds, not from a sum that was once added twice');
SELECT public.t50_outside('col', 're_col', 200);
SELECT public.t50_eq(public.t50_sends('col'), '1000 sent, 0 left', 'O31 and that sum does not stop the rest');
SELECT public.t50_eq((SELECT payment_status || refunded_amount_cents FROM public.venue_orders WHERE id = public.t50_id('col')), 'paid0', 'O31 and is put right');
-- Only what came after an item failed is about that item.
SELECT public.t50_phone('itm');
SELECT public.t50_outside('itm', 're_itm0', 200);
UPDATE public.venue_order_outside_refunds SET created_at = now() - interval '1 hour' WHERE provider_refund_id = 're_itm0';
SELECT public.t50_sold_out('itm', 2); SELECT public.t50_said('itm2', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('itm'), 300::bigint, 'O32 an earlier refund was for something else');
SELECT public.t50_outside('itm', 're_itm1', 200);
SELECT public.t50_eq(public.t50_owed('itm') || ' ' || public.t50_sends('itm'), '100 100 sent, 0 left', 'O32 a later one is taken off');
INSERT INTO t50_ids SELECT 'itmrest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('itm') AND buyer_refund_requested_cents = 100;
SELECT public.t50_said('itmrest', 'processed');
SELECT public.t50_eq(public.t50_owed('itm'), 0::bigint, 'O32 paid: nothing more');

-- Two orders of one check: one never depends on the other, or on what other
-- guests of the check got back.
SELECT public.t50_phone('pa'); SELECT public.t50_cancel('pa'); SELECT public.t50_phone('pb'); SELECT public.t50_cancel('pb');
SELECT public.t50_said('pb', 'failed_terminal');
SELECT public.t50_was_till('pa', 'cash', 1200, false);
UPDATE public.venue_orders SET session_id = (SELECT session_id FROM public.venue_orders WHERE id = public.t50_id('pa')) WHERE id = public.t50_id('pb');
SELECT public.t50_said('pa', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('pa') || ' ' || public.t50_owed('pb') || '|' || public.t50_team('pa') || '|' || public.t50_team('pb'),
  '1200 1200|finance owner refunds|finance owner refunds', 'O33 cash on the check says nothing about either: both are owed, and staff are told of both');
SELECT public.t50_eq(public.t50_sends('pa') || ' ' || public.t50_owed('pb'), '1200 sent, 0 left 1200', 'O33 and sending one leaves the other');

-- When the provider says a refund was made decides, not when we hear of it.
SELECT public.t50_phone('late'); SELECT public.t50_sold_out('late', 2);
SELECT public.t50_said('late2', 'failed_terminal');
CREATE FUNCTION public.t50_told(p_k text, p_re text, p_minor bigint, p_made timestamptz) RETURNS void LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, p_re, p_minor, 'USD', false, p_made, true)
  FROM public.venue_orders o WHERE o.id = public.t50_id(p_k) $f$;
SELECT public.t50_told('late', 're_late1', 200, now() - interval '3 days');
SELECT public.t50_eq(public.t50_owed('late') || ' ' || public.t50_sends('late'), '300 300 sent, 0 left', 'O41 goodwill from before it failed was for something else, however late we hear');
SELECT public.t50_phone('undated'); SELECT public.t50_sold_out('undated', 2); SELECT public.t50_said('undated2', 'failed_terminal');
SELECT public.t50_told('undated', 're_undated', 200, NULL);
SELECT public.t50_eq(public.t50_owed('undated'), 100::bigint, 'O41 with no time given it counts from when we hear');
SELECT public.t50_told('undated', 're_undated', 200, now() - interval '3 days');
SELECT public.t50_eq(public.t50_owed('undated'), 300::bigint, 'O41 and is put right once the provider gives the time');
SELECT public.t50_said('late2', 'provider_pending'); SELECT public.t50_said('late2', 'failed_terminal', 'buyer_refund', 'late-again');
SELECT public.t50_told('late', 're_late2', 300, clock_timestamp());
SELECT public.t50_eq(public.t50_owed('late'), 0::bigint, 'O41 the same amount after it failed was for this');
-- Admin sorted one of two: what it had got back since does not go to the other.
SELECT public.t50_phone('pair', '[{"item":"bread","qty":1},{"item":"soda","qty":1}]');
SELECT public.t50_sold_out('pair', 1); SELECT public.t50_said('pair1', 'failed_terminal');
SELECT public.t50_sold_out('pair', 2); SELECT public.t50_said('pair2', 'failed_terminal');
SELECT public.t50_told('pair', 're_two', (SELECT buyer_refund_requested_cents FROM public.source_refunds WHERE id = public.t50_id('pair1_ref')), clock_timestamp());
SELECT public.t50_eq(public.t50_ops('pair1') || (public.t50_owed('pair') = (SELECT buyer_refund_requested_cents FROM public.source_refunds WHERE id = public.t50_id('pair2_ref'))), 'donetrue', 'O42 the other is still owed all of its own');

-- I-5022-ASK-BEFORE-TRYING-AGAIN (#5022): A venue order's failed card refund is sent again only by a caller that has just asked the provider and handed the answer in, and never more than is left and owed
SELECT public.t50_debt('askd');
SELECT set_config('mingla.issue_5022_asked', '', true);
SELECT public.t50_raises(format('SELECT public.admin_request_source_refund_action(%L, ''retry_terminal'', ''Again'', %L, ''helper@t5022-order.test'')', public.t50_id('askd_ref'), public.t50_id('helper')),
  'retry_not_allowed', 'O43 functions from before this release never asked the provider, so they cannot send it again');
SELECT public.t50_raises(format('SELECT public.issue_5022_order_refund_retry(%L, %L, gen_random_uuid(), NULL, 1200, 5000)', public.t50_id('askd'), public.t50_id('owner')), 'provider_not_asked', 'O43 nor can anyone without its answer');
CREATE FUNCTION public.t50_answer(p_k text, p_mine text DEFAULT NULL, p_other bigint DEFAULT NULL, p_ref text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x), '[]') FROM (
    SELECT jsonb_build_object('id', 're_mine_' || p_k, 'amount', 1200, 'state', p_mine, 'operationId', public.t50_id(COALESCE(p_ref, p_k || '_ref')), 'attemptNo', NULL, 'madeAt', NULL) x WHERE p_mine IS NOT NULL
    UNION ALL SELECT jsonb_build_object('id', 're_else_' || p_k, 'amount', p_other, 'state', 'processed', 'operationId', NULL, 'attemptNo', NULL, 'madeAt', clock_timestamp()) WHERE p_other IS NOT NULL) y $f$;
SELECT public.t50_raises(format('SELECT public.issue_5022_order_refund_retry(%L, %L, gen_random_uuid(), %L, 1200, 5000)', public.t50_id('askd'), public.t50_id('owner'), public.t50_answer('askd', 'processed')),
  'refund_not_failed_at_provider', 'O43 nor while the provider says it paid it');
-- What staff saw is what is sent, or nothing (I-5022-WHAT-STAFF-SAW-IS-WHAT-MOVES).
SELECT public.t50_eq(public.issue_5022_order_refund_retry(public.t50_id('askd'), public.t50_id('owner'), gen_random_uuid(), public.t50_answer('askd', 'failed_terminal', 700), 1200, 5000) - 'orderId', '{"changed": true, "refundFailedMinor": 500}', 'O44 the provider knows of $7 we were never told of: nothing is sent, and the answer is what is left');
SELECT public.t50_eq((SELECT string_agg(buyer_refund_requested_cents || buyer_state, ' ') FROM public.source_refunds WHERE source_id = public.t50_id('askd')) || ' ' || public.t50_owed('askd'), '1200failed_terminal 500', 'O44 the order now shows it');
SELECT public.t50_eq(public.issue_5022_order_refund_retry(public.t50_id('askd'), public.t50_id('owner'), gen_random_uuid(), public.t50_answer('askd', 'failed_terminal', 700), 500, 5000) - 'orderId', '{"replayed": false, "refundFailedMinor": 0}', 'O44 and staff tap again');
SELECT public.t50_eq((SELECT string_agg(buyer_refund_requested_cents || buyer_state, ' ' ORDER BY requested_at, buyer_refund_requested_cents) FROM public.source_refunds WHERE source_id = public.t50_id('askd')), '500queued 1200failed_terminal', 'O44 so $5 is sent');
INSERT INTO t50_ids SELECT 'askdrest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('askd') AND buyer_refund_requested_cents = 500;
SELECT public.t50_eq(public.issue_5022_refund_still_due(public.t50_id('askdrest_ref'), public.t50_answer('askd', 'failed_terminal', 700)), true, 'O45 just before it leaves: still owed');
SELECT public.t50_eq(public.issue_5022_refund_still_due(public.t50_id('askdrest_ref'), public.t50_answer('askd', 'failed_terminal', 700) || public.t50_answer('askd', NULL, 100) || '[{"id":"re_new","amount":100,"state":"processed"}]'::jsonb), false, 'O45 not once some of it went back in between');
SELECT public.t50_said('askdrest', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('askd'), 400::bigint, 'O45 the order says what is left');

-- News that a dashboard refund was made may be old: nothing counts until its provider was asked (I-5022-DASHBOARD-REFUND-READ-FIRST).
SELECT public.t50_debt('news');
CREATE FUNCTION public.t50_news(p_re text, p_failed boolean, p_read boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, p_re, 300, 'USD', p_failed, clock_timestamp(), p_read) || ' ' || public.t50_owed('news')
  FROM public.venue_orders o WHERE o.id = public.t50_id('news') $f$;
SELECT public.t50_news('re_news', false, false);
SELECT public.t50_eq(public.t50_owed('news'), 1200::bigint, 'O61 news of a dashboard refund alone is not money back');
SELECT public.t50_eq(public.t50_news('re_news', false, false), 'ask 1200', 'O61 it says to ask first, however often it comes');
SELECT public.t50_eq(public.t50_news('re_news', true, true), 'noted 1200', 'O61 the provider says it failed: still owed');
SELECT public.t50_eq(public.t50_news('re_news', false, false), 'noted 1200', 'O61 and the late news of it changes nothing');
SELECT public.t50_eq(public.t50_news('re_news2', false, true), 'noted 900', 'O61 one the provider still has counts');

-- Paystack takes nothing below its minimum: refused before it is asked, and still owed.
SELECT public.t50_order('tiny', '[{"item":"jollof","qty":1}]'); SELECT public.t50_pay(public.t50_id('tiny'));
SELECT public.pg_venue_order_mint_refund(public.t50_id('tiny'), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
INSERT INTO t50_ids SELECT 'tiny_ref', id FROM public.source_refunds WHERE source_id = public.t50_id('tiny');
SELECT public.t50_said('tiny', 'failed_terminal');
SELECT public.issue_5022_order_outside_refund('paystack', o.paystack_reference, NULL, 'tiny_dash', o.total_cents - 4999, NULL, false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = public.t50_id('tiny');
SELECT public.t50_raises(format('SELECT public.issue_5022_order_refund_retry(%L, %L, gen_random_uuid(), ''[]'', 4999, 5000)', public.t50_id('tiny'), public.t50_id('owner2')), 'order_refund_too_small_for_card', 'O62 one kobo too little is refused with a reason');
SELECT public.t50_eq(public.t50_owed('tiny') || ' ' || (SELECT count(*) FROM public.source_refunds WHERE source_id = public.t50_id('tiny')), '4999 1', 'O62 nothing was made, and it stays owed');
SELECT public.t50_eq(public.issue_5022_order_refund_retry(public.t50_id('tiny'), public.t50_id('owner2'), gen_random_uuid(), '[]', 4999, 4999)->>'refundFailedMinor', '0', 'O62 the smallest one it takes goes');

-- Admin's list follows the same rule, both ways.
SELECT public.t50_debt('bk');
UPDATE public.source_refunds SET ops_status = 'needs_review' WHERE id = public.t50_id('bk_ref');
SELECT public.t50_outside('bk', 're_bk', 1200);
SELECT public.t50_eq(public.t50_owed('bk') || public.t50_review('bk'), '0resolved', 'O34 all of it refunded in the dashboard: nothing to review');
SELECT public.t50_outside('bk', 're_bk', 1200, true);
SELECT public.t50_eq(public.t50_owed('bk') || public.t50_review('bk'), '1200needs_review', 'O34 that failed too: back on the list');
SELECT public.t50_eq(public.t50_ops('bk') || public.t50_owed('bk') || public.t50_review('bk'), 'done0resolved', 'O34 and sorted by Admin after that is sorted');
-- Covered, then owed again, while Admin held the refund: it never went back on the list, and Admin sorts it.
SELECT public.t50_debt('bh'); UPDATE public.source_refunds SET ops_status = 'needs_review' WHERE id = public.t50_id('bh_ref'); SELECT public.t50_outside('bh', 're_bh', 1200);
SELECT public.t50_eq(public.t50_owed('bh') || public.t50_review('bh'), '0resolved', 'O34 covered in the dashboard');
SELECT public.t50_outside('bh', 're_bh', 1200, true);
SET session_replication_role = replica;
UPDATE public.source_refunds SET ops_status = 'resolved' WHERE id = public.t50_id('bh_ref');
RESET session_replication_role;
SELECT public.t50_eq(public.t50_owed('bh') || public.t50_review('bh'), '1200resolved', 'O34 owed, and off the list');
SELECT public.t50_eq(public.t50_ops('bh') || public.t50_owed('bh') || public.t50_review('bh'), 'done0resolved', 'O34 sorted by Admin all the same: nothing is owed');
SELECT public.t50_eq((SELECT COALESCE(string_agg(id::text, ' '), '') FROM public.venue_orders WHERE refund_failed_minor <> public.issue_5022_order_refund_owed(id)), '', 'O35 every order says exactly what the rule says');

-- 14. The same refund reported as paid by two messages is added once.
SELECT public.t50_phone('dup');
SELECT public.t50_sold_out('dup', 2);
SELECT public.t50_said('dup2', 'processed', 'buyer_refund', 'dup-1'); SELECT public.t50_said('dup2', 'processed', 'buyer_refund', 'dup-2');
SELECT public.t50_said_by_old('dup2', 'processed', 'dup-3');
SELECT public.t50_eq((SELECT payment_status || refunded_amount_cents FROM public.venue_orders WHERE id = public.t50_id('dup')), 'partial_refund300', 'O36 one refund, once');

-- 15. Functions from before this release, on this database: what they are told
-- is recorded as it was, never refused, and the sweep asks the provider.
-- I-5022-OLD-CALLERS-RECORD-IT (#5022): News that disagrees with what is recorded is never refused with an error
CREATE FUNCTION public.t50_due(p_k text) RETURNS boolean LANGUAGE sql AS $f$ SELECT provider_check_due_at IS NOT NULL FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref') $f$;
SELECT public.t50_phone('gap'); SELECT public.t50_cancel('gap'); SELECT public.t50_said('gap', 'processed');
SELECT public.t50_said_by_old('gap', 'failed_terminal', 'gap-1');
SELECT public.t50_eq(public.t50_refunds('gap') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'venue_order_guest_cancel:1200:failed_terminal:1 1200 true', 'O37 a paid refund that came back is recorded, and will be checked');
SELECT public.t50_said_by_old('gap', 'processed', 'gap-2');
SELECT public.t50_eq(public.t50_refunds('gap') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'venue_order_guest_cancel:1200:processed:1 0 true', 'O37 and a failed one that was paid after all');
CREATE TEMP TABLE t50_claimed ON COMMIT DROP AS SELECT id, provider_check_due_at AS due FROM public.issue_5022_refund_checks_claim(100);
SELECT public.t50_eq((SELECT count(*) FROM t50_claimed WHERE id = public.t50_id('gap_ref')) || ' ' || (SELECT count(*) FROM public.issue_5022_refund_checks_claim(100)), '1 0', 'O38 one sweep takes it');
SELECT public.issue_5022_refund_checked(id, due - interval '1 second') FROM t50_claimed;
SELECT public.t50_eq(public.t50_due('gap'), true, 'O38 a question that came up since stays');
SELECT public.issue_5022_refund_checked(id, due) FROM t50_claimed;
SELECT public.t50_ok((public.t50_ref('gap')).provider_check_due_at > now() + interval '50 minutes', 'O38 answered: only the later look at a paid refund is left');
SELECT public.t50_eq((public.t50_said('gap', 'failed_terminal', 'buyer_refund', 'gap-3')->>'confirm_needed') || ' ' || public.t50_owed('gap') || ' ' || public.t50_due('gap'), 'true 0 true',
  'O39 a function of this release asks first; should it get no answer, the sweep will');

-- 16. A card refund at the Till of the same payment counts from the moment it is asked for.
SELECT public.t50_debt('till');
DO $$ DECLARE r public.source_refunds; BEGIN
  SELECT * INTO r FROM public.source_refunds WHERE id = public.t50_id('till_ref');
  INSERT INTO t50_ids VALUES ('till_t', gen_random_uuid());
  r.id := public.t50_id('till_t'); r.refund_kind := 'venue_till_refund'; r.buyer_state := 'queued'; r.buyer_refund_requested_cents := 500; r.ops_status := 'none';
  r.organizer_refund_liability_cents := 500; r.platform_fee_absorption_cents := 0; r.provider_refund_id := NULL; r.fee_reversal_required_cents := 0; r.fee_state := 'not_required'; r.idempotency_key := r.id::text;
  INSERT INTO public.source_refunds SELECT r.*;
END $$;
SELECT public.t50_eq(public.t50_owed('till'), 700::bigint, 'O40 on its way from the Till');
UPDATE public.source_refunds SET buyer_state = 'failed_terminal' WHERE id = public.t50_id('till_t');
SELECT public.t50_eq(public.t50_owed('till'), 1200::bigint, 'O40 and not when that failed');

SELECT public.t50_eq((SELECT string_agg(DISTINCT p.proname || ':' || r.rolname, ' ' ORDER BY p.proname || ':' || r.rolname) FROM pg_proc p CROSS JOIN pg_roles r
  WHERE p.proname IN ('issue_5022_order_refund_owed', 'issue_5022_order_refund_ledger', 'issue_5022_refund_fee_question', 'issue_5022_refund_guest_settled', 'issue_5022_refund_fee_closed', 'issue_5022_refund_fee_compared', 'issue_5022_refund_fee_known', 'issue_5022_refund_fee_answered', 'issue_5022_order_disputed', 'issue_5022_order_outside_note', 'issue_5022_order_provider_said', 'issue_5022_refund_still_due', 'issue_5022_admin_refund_retry', 'issue_5022_refund_requeue', 'issue_5022_refund_sorted_by_ops', 'issue_5022_order_refund_store', 'issue_5022_order_owed_changed',
    'issue_5022_order_outside_refund', 'issue_5022_record_refund_news', 'issue_5022_refund_checks_claim', 'issue_5022_refund_checked', 'issue_5022_refund_fee_unanswered', 'issue_5022_refund_fee_open_since', 'issue_5022_refund_failed_anew', 'issue_5022_venue_refund_people', 'issue_5022_order_refund_notice_amount', 'issue_5022_order_refund_moved', 'issue_5022_order_refund_retry',
    'issue_5022_order_refund_fill', 'issue_5022_order_refund_tell_team', 'issue_5022_order_refund_review_done')
    AND r.rolname IN ('anon', 'authenticated', 'service_role') AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')),
  'issue_5022_admin_refund_retry:service_role issue_5022_order_outside_refund:service_role issue_5022_order_refund_notice_amount:service_role issue_5022_order_refund_retry:service_role issue_5022_record_refund_news:service_role issue_5022_refund_checked:service_role issue_5022_refund_checks_claim:service_role issue_5022_refund_fee_compared:service_role issue_5022_refund_fee_unanswered:service_role issue_5022_refund_still_due:service_role', 'O26 only the server may ask');

-- An item's refund is on its way again when the rest of the order is cancelled:
-- the cancelled part is not that item's money. All three stop: all of it is owed.
SELECT public.t50_phone('during', '[{"item":"bread","qty":1},{"item":"soda","qty":1},{"item":"cocktail","qty":1}]');
SELECT public.t50_sold_out('during', 1);
SELECT public.t50_said('during1', 'failed_terminal');
SELECT public.t50_again('during');
SELECT public.t50_cancel('during');
UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id('during_ref'); -- one transaction has one now()
SELECT public.t50_eq((SELECT buyer_refund_requested_cents::bigint FROM public.source_refunds WHERE id = public.t50_id('during_ref')), (SELECT total_cents - 900::bigint FROM public.venue_orders WHERE id = public.t50_id('during')), 'O46 the rest, without the item on its way');
SELECT public.t50_said('during1', 'failed_terminal', 'buyer_refund', 'during-2');
SELECT public.t50_said('during', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('during'), (SELECT total_cents::bigint FROM public.venue_orders WHERE id = public.t50_id('during')), 'O46 both stopped: the whole order is owed');

-- Sorted by hand, then two dollars went back, then marked as sorted once more:
-- it was sorted the first time, all of it. A later refund that stops still owes
-- what the order has left.
SELECT public.t50_phone('marked');
SELECT public.t50_sold_out('marked', 1);
SELECT public.t50_said('marked1', 'failed_terminal');
SELECT public.admin_request_source_refund_action(public.t50_id('marked1_ref'), 'resolve_ops', 'Asked by the guest', public.t50_id('helper'), 'helper@t5022-order.test');
SELECT public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, 'acct_t5022', 'dash_marked', 200, NULL, false, clock_timestamp(), true) FROM public.venue_orders o WHERE o.id = public.t50_id('marked');
SELECT public.admin_request_source_refund_action(public.t50_id('marked1_ref'), 'resolve_ops', 'Asked by the guest', public.t50_id('helper'), 'helper@t5022-order.test');
SELECT public.t50_sold_out('marked', 2);
UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = public.t50_id('marked2_ref');
SELECT public.t50_said('marked2', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('marked'), 100::bigint, 'O47 what the order has left: 12.00 less 9.00 by hand and 2.00 since');

-- A dashboard refund that counted fails later: the same people hear once more,
-- with what is owed now (I-5022-DASHBOARD-REFUND-FAILURE-TOLD).
CREATE FUNCTION public.t50_heard(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(substring(n.payload->>'body' FROM 'needs (.*) back'), ' ' ORDER BY n.created_at, n.payload->>'body' DESC) FROM public.notification_outbox n
  WHERE n.category_key = 'business.refund_stuck' AND n.user_id = public.t50_id('owner') AND n.payload->>'orderId' = public.t50_id(p_k)::text $f$;
SELECT public.t50_debt('again');
SELECT public.t50_outside('again', 're_ag', 1200); SELECT public.t50_eq(public.t50_owed('again') || ' ' || public.t50_heard('again'), '0 $12.00', 'O48 all of it went back in the dashboard');
SELECT public.t50_outside('again', 're_ag', 1200, true);
SELECT public.t50_eq(public.t50_owed('again') || ' ' || public.t50_heard('again'), '1200 $12.00 $12.00', 'O48 it failed: owed again, and they hear');
SELECT public.t50_eq((SELECT count(DISTINCT user_id) || ' ' || count(*) FROM public.notification_outbox WHERE category_key = 'business.refund_stuck' AND payload->>'orderId' = public.t50_id('again')::text), '3 6', 'O48 the same three people, once for each failure');
SELECT public.t50_outside('again', 're_ag', 1200, true); SELECT public.t50_outside('again', 're_ag', 1200); SELECT public.t50_outside('again', 're_never', 300, true);
SELECT public.t50_eq(public.t50_heard('again'), '$12.00 $12.00', 'O48 told again, or one that never counted: nobody hears twice');
SELECT public.t50_outside('again', 're_ag2', 400); SELECT public.t50_outside('again', 're_ag2', 400, true);
SELECT public.t50_eq(public.t50_heard('again'), '$12.00 $12.00 $12.00', 'O48 part of it, and it failed too');

-- A guest whose own message was held back, as a dashboard refund covered it,
-- hears after all when that one fails: the same message, once, with what is owed.
CREATE FUNCTION public.t50_held(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(payload->>'channel_hint' || ' ' || (payload->>'amount') || ' ' || CASE WHEN status = 'retry_wait' AND next_attempt_at = 'infinity' THEN 'waits' ELSE COALESCE(last_error, status) END, ', ' ORDER BY created_at, payload->>'channel_hint')
  FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id(p_k)::text $f$;
-- As the sender ends one: held back, or sent.
CREATE FUNCTION public.t50_sender(p_k text, p_why text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.notification_outbox SET status = 'done', processed_at = now(), next_attempt_at = NULL, last_error = p_why
  WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id(p_k)::text AND status <> 'done' $f$;
SELECT public.t50_debt('hears');
SELECT public.t50_outside('hears', 're_h', 1200); SELECT public.t50_sender('hears', 'refund_sorted');
SELECT public.t50_eq(public.t50_held('hears'), 'email $12.00 refund_sorted, sms $12.00 refund_sorted', 'O49 covered before it left: held back');
SELECT public.t50_outside('hears', 're_h', 1200, true);
SELECT public.t50_eq(public.t50_held('hears'), 'email $12.00 waits, sms $12.00 waits', 'O49 that failed: the guest hears after all');
SELECT public.t50_sender('hears', NULL);
SELECT public.t50_outside('hears', 're_h', 1200, true); SELECT public.t50_outside('hears', 're_h2', 1200); SELECT public.t50_outside('hears', 're_h2', 1200, true);
SELECT public.t50_eq(public.t50_held('hears'), 'email $12.00 done, sms $12.00 done', 'O49 once: not for the same news, and not for another one');
SELECT public.t50_debt('hears2');
SELECT public.t50_outside('hears2', 're_h3', 800); SELECT public.t50_outside('hears2', 're_h4', 400); SELECT public.t50_sender('hears2', 'refund_sorted');
SELECT public.t50_outside('hears2', 're_h4', 400, true);
SELECT public.t50_eq(public.t50_held('hears2'), 'email $4.00 waits, sms $4.00 waits', 'O49 with what is owed now');
SELECT public.t50_eq(public.t50_names('hears2'), '$4.00', 'O50 and the sender gets the same');
-- Part of it went back in the dashboard before the message left: it names what is left, and nothing leaves when nothing is.
SELECT public.t50_debt('hears3');
SELECT public.t50_outside('hears3', 're_h5', 400);
SELECT public.t50_eq(public.t50_held('hears3') || ' ' || public.t50_names('hears3'), 'email $12.00 waits, sms $12.00 waits $8.00', 'O50 what is owed when it leaves, not when it was written');
SELECT public.t50_outside('hears3', 're_h6', 800);
SELECT public.t50_eq(public.t50_names('hears3'), 'nothing', 'O50 nothing owed: it does not leave');
-- Two refunds of one order, a message for each: together they name what is owed, once.
SELECT public.t50_phone('hears4');
UPDATE public.venue_orders SET buyer_email = 'guest@t5022.test' WHERE id = public.t50_id('hears4');
SELECT public.t50_sold_out('hears4', 1); SELECT public.t50_sold_out('hears4', 2);
SELECT public.t50_said('hears41', 'failed_terminal'); SELECT public.t50_said('hears42', 'failed_terminal');
SELECT public.t50_eq(public.t50_names('hears4'), '$9.00 $3.00', 'O51 each its own');
SELECT public.t50_outside('hears4', 're_h7', 400);
SELECT public.t50_eq(public.t50_names('hears4'), '$5.00 $3.00', 'O51 the first is covered in part');
SELECT public.t50_outside('hears4', 're_h8', 600);
SELECT public.t50_eq(public.t50_names('hears4'), 'nothing $2.00', 'O51 the first is covered, and the other says what is left');
-- However they are sent, the messages about one order's refunds never name more
-- together than is owed when each one leaves (I-5022-MESSAGES-NEVER-NAME-MORE).
-- One message as its worker handles it: taken, asked about, and then sent, lost on the way (it is tried again) or given up.
CREATE FUNCTION public.t50_leaves(p_ref text, p_how text DEFAULT 'sent', p_channel text DEFAULT 'email') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid; a text;
BEGIN
  SELECT n.id INTO STRICT v FROM public.notification_outbox n JOIN public.source_refund_events e ON e.id = (n.payload->>'refund_event_id')::bigint
  WHERE n.category_key = 'buyer_till_refund_failed' AND e.refund_id = public.t50_id(p_ref || '_ref') AND n.payload->>'channel_hint' = p_channel ORDER BY e.id DESC LIMIT 1;
  UPDATE public.notification_outbox SET status = 'processing' WHERE id = v;
  a := public.issue_5022_order_refund_notice_amount(v);
  UPDATE public.notification_outbox SET status = CASE WHEN a IS NULL OR p_how = 'sent' AND a <> 'wait' THEN 'done' WHEN a = 'wait' OR p_how = 'lost' THEN 'retry_wait' WHEN p_how = 'given up' THEN 'failed' ELSE 'processing' END,
    last_error = CASE WHEN a IS NULL THEN 'refund_sorted' WHEN p_how <> 'sent' THEN 'network' END WHERE id = v;
  RETURN COALESCE(a, 'nothing');
END $f$;
-- $9 and $3: two items, or an item and then the rest of the order. p_dash was given back in the dashboard first.
CREATE FUNCTION public.t50_two(p_k text, p_dash bigint DEFAULT 0, p_cancel boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k);
  UPDATE public.venue_orders SET buyer_email = 'guest@t5022.test' WHERE id = public.t50_id(p_k);
  PERFORM public.t50_sold_out(p_k, 1);
  IF p_cancel THEN
    PERFORM public.t50_cancel(p_k); INSERT INTO t50_ids SELECT p_k || '2_ref', public.t50_id(p_k || '_ref');
  ELSE PERFORM public.t50_sold_out(p_k, 2); END IF;
  IF p_dash > 0 THEN PERFORM public.t50_outside(p_k, 're_' || p_k, p_dash); END IF;
  PERFORM public.t50_said(p_k || '1', 'failed_terminal'); PERFORM public.t50_said(p_k || '2', 'failed_terminal');
END $f$;
SELECT public.t50_two('ma'); SELECT public.t50_eq(public.t50_leaves('ma1') || ' ' || public.t50_leaves('ma2'), '$9.00 $3.00', 'O52 with room for both, each its own');
SELECT public.t50_two('mb'); SELECT public.t50_eq(public.t50_leaves('mb2') || ' ' || public.t50_leaves('mb1'), '$3.00 $9.00', 'O52 the other way round too');
SELECT public.t50_two('mc', 400);
SELECT public.t50_eq(public.t50_owed('mc') || ' ' || public.t50_leaves('mc1') || ' ' || public.t50_leaves('mc2'), '800 $8.00 nothing', 'O52 an earlier dashboard refund: the first names all of it, so the second says nothing');
SELECT public.t50_two('md', 400);
SELECT public.t50_eq(public.t50_owed('md') || ' ' || public.t50_leaves('md2') || ' ' || public.t50_leaves('md1'), '800 $3.00 $5.00', 'O52 the smaller one first: the other names the rest');
SELECT public.t50_eq(public.t50_leaves('md1', 'sent', 'sms') || ' ' || public.t50_leaves('md2', 'sent', 'sms'), '$8.00 nothing', 'O52 texts are counted by themselves');
SELECT public.t50_two('me', 0, true); SELECT public.t50_eq(public.t50_owed('me') || ' ' || public.t50_leaves('me1') || ' ' || public.t50_leaves('me2'), '1200 $9.00 $3.00', 'O52 an item and then the rest of the order');
SELECT public.t50_two('mf', 400, true); SELECT public.t50_eq(public.t50_owed('mf') || ' ' || public.t50_leaves('mf2') || ' ' || public.t50_leaves('mf1'), '800 $3.00 $5.00', 'O52 the same with a dashboard refund first');
-- A dashboard refund between the two messages.
SELECT public.t50_two('mg'); SELECT public.t50_leaves('mg2'); SELECT public.t50_outside('mg', 're_mg', 400);
SELECT public.t50_eq(public.t50_owed('mg') || ' ' || public.t50_leaves('mg1'), '800 $5.00', 'O52 between the two: the second names what the first did not');
SELECT public.t50_two('mh'); SELECT public.t50_leaves('mh1'); SELECT public.t50_outside('mh', 're_mh', 400);
SELECT public.t50_eq(public.t50_owed('mh') || ' ' || public.t50_leaves('mh2'), '800 nothing', 'O52 the first named more than is owed now: nothing is added');
SELECT public.t50_two('mi'); SELECT public.t50_leaves('mi1'); SELECT public.t50_outside('mi', 're_mi', 900);
SELECT public.t50_eq(public.t50_owed('mi') || ' ' || public.t50_leaves('mi2'), '300 $3.00', 'O52 the first is paid back: the guest still hears of the second');
SELECT public.t50_two('mj', 400); SELECT public.t50_leaves('mj1'); SELECT public.t50_leaves('mj2'); SELECT public.t50_outside('mj', 're_mj', 400, true);
SELECT public.t50_eq(public.t50_owed('mj') || ' ' || public.t50_leaves('mj2'), '1200 $4.00', 'O52 the dashboard refund failed: only what nobody named yet');
-- One was named and may have arrived. The other waits when it matters, and only then.
SELECT public.t50_two('mk', 400);
SELECT public.t50_eq(public.t50_leaves('mk1', 'lost') || ' ' || public.t50_leaves('mk2') || ' ' || public.t50_leaves('mk1') || ' ' || public.t50_leaves('mk2'), '$8.00 wait $8.00 nothing', 'O52 the first is tried again and says the same');
SELECT public.t50_two('ml', 400);
SELECT public.t50_eq(public.t50_leaves('ml1', 'lost') || ' ' || public.t50_leaves('ml2') || ' ' || public.t50_leaves('ml1', 'given up') || ' ' || public.t50_leaves('ml2'), '$8.00 wait $8.00 $3.00', 'O52 it was given up: the guest hears from the other one');
SELECT public.t50_two('mm'); SELECT public.t50_eq(public.t50_leaves('mm1', 'lost') || ' ' || public.t50_leaves('mm2') || ' ' || public.t50_leaves('mm1'), '$9.00 $3.00 $9.00', 'O52 with room for both nobody waits');
SELECT public.t50_two('mn', 100);
SELECT public.t50_eq(public.t50_leaves('mn2', 'lost') || ' ' || public.t50_leaves('mn1', 'lost'), '$3.00 wait', 'O52 the other order');
SELECT public.t50_two('mo'); SELECT public.t50_leaves('mo1', 'lost'); SELECT public.t50_leaves('mo2', 'lost'); SELECT public.t50_outside('mo', 're_mo', 400);
SELECT public.t50_eq(public.t50_leaves('mo2') || ' ' || public.t50_leaves('mo1') || ' ' || public.t50_leaves('mo2'), 'wait $5.00 $3.00', 'O52 both were under way when part of it went back: the one named first goes on, so neither waits for ever');
SELECT public.t50_two('mp', 400); SELECT public.t50_leaves('mp1', 'crashed');
SELECT public.t50_eq(public.t50_leaves('mp2'), 'wait', 'O52 another worker has the first one now');
UPDATE public.notification_outbox SET payload = jsonb_set(payload, '{named,at}', to_jsonb(extract(epoch FROM clock_timestamp()) - 901)) WHERE payload->>'venue_order_id' = public.t50_id('mp')::text AND payload ? 'named';
SELECT public.t50_eq(public.t50_leaves('mp2'), '$3.00', 'O52 a worker that never came back holds nobody up for long');

-- More is owed than the guest was told, as a dashboard refund that covered it
-- fails: they hear once more, with all that is owed now (I-5022-GUEST-HEARS-WHEN-MORE-IS-OWED).
CREATE FUNCTION public.t50_messages(p_k text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id(p_k)::text AND payload->>'channel_hint' = 'email' $f$;
CREATE FUNCTION public.t50_oldest(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(public.issue_5022_order_refund_notice_amount((SELECT id FROM public.notification_outbox WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id(p_k)::text
    AND payload->>'channel_hint' = 'email' ORDER BY (payload->>'refund_event_id')::bigint LIMIT 1)), 'nothing') $f$;
-- The first item's $9 failed, $6 of it went back in the dashboard, and the guest was told of the $3 that was left.
CREATE FUNCTION public.t50_told_less(p_k text, p_how text DEFAULT 'sent') RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k); UPDATE public.venue_orders SET buyer_email = 'guest@t5022.test' WHERE id = public.t50_id(p_k);
  PERFORM public.t50_sold_out(p_k, 1); PERFORM public.t50_said(p_k || '1', 'failed_terminal');
  PERFORM public.t50_outside(p_k, 're_' || p_k, 600);
  RETURN public.t50_leaves(p_k || '1', p_how) || ' ' || public.t50_leaves(p_k || '1', p_how, 'sms');
END $f$;
SELECT public.t50_eq(public.t50_told_less('na'), '$3.00 $3.00', 'O53 told what was left');
SELECT public.t50_outside('na', 're_na', 600, true);
SELECT public.t50_eq(public.t50_owed('na') || ' ' || public.t50_messages('na') || ' ' || public.t50_leaves('na1') || ' ' || public.t50_leaves('na1', 'sent', 'sms'), '900 2 $9.00 $9.00', 'O53 more is owed now, and the guest hears it');
SELECT public.t50_eq((SELECT string_agg(payload->>'channel_hint' || ' ' || COALESCE(country_code, 'none'), ', ' ORDER BY payload->>'channel_hint', created_at) FROM public.notification_outbox
  WHERE category_key = 'buyer_till_refund_failed' AND payload->>'venue_order_id' = public.t50_id('na')::text), (SELECT 'email none, email none, sms ' || c || ', sms ' || c FROM (SELECT public.mingla_e164_country(buyer_phone_e164) AS c FROM public.venue_orders WHERE id = public.t50_id('na')) x), 'O53 the text keeps its country');
SELECT public.t50_outside('na', 're_na', 600, true); SELECT public.t50_outside('na', 're_na2', 300); SELECT public.t50_outside('na', 're_na2', 300, true);
SELECT public.t50_eq(public.t50_owed('na') || ' ' || public.t50_messages('na'), '900 2', 'O53 not for the same news, nor when no more is owed than they were told');
SELECT public.t50_told_less('nb'); SELECT public.t50_outside('nb', 're_nb', 600, true); SELECT public.t50_outside('nb', 're_nb2', 400);
SELECT public.t50_eq(public.t50_owed('nb') || ' ' || public.t50_leaves('nb1'), '500 $5.00', 'O53 never more than is owed when it leaves');
SELECT public.t50_told_less('nc'); SELECT public.t50_outside('nc', 're_nc', 600, true); SELECT public.t50_outside('nc', 're_nc2', 900);
SELECT public.t50_eq(public.t50_leaves('nc1'), 'nothing', 'O53 and nothing when nothing is');
-- Two refunds: what each message said before is replaced by one that says it all.
SELECT public.t50_told_less('nd'); SELECT public.t50_sold_out('nd', 2); SELECT public.t50_said('nd2', 'failed_terminal');
SELECT public.t50_eq(public.t50_leaves('nd2'), '$3.00', 'O53 the second item, by itself');
SELECT public.t50_outside('nd', 're_nd', 600, true);
SELECT public.t50_eq(public.t50_owed('nd') || ' ' || public.t50_messages('nd') || ' ' || public.t50_leaves('nd2'), '1200 3 $12.00', 'O53 all of it, once');
SELECT public.t50_told_less('ne'); SELECT public.t50_sold_out('ne', 2); SELECT public.t50_said('ne2', 'failed_terminal'); SELECT public.t50_outside('ne', 're_ne', 600, true);
SELECT public.t50_eq(public.t50_messages('ne') || ' ' || public.t50_leaves('ne2'), '2 $12.00', 'O53 one that had not left yet says it');
-- It was just leaving when the news came. Tried again, it says nothing: the new one does.
SELECT public.t50_told_less('nf', 'crashed'); SELECT public.t50_outside('nf', 're_nf', 600, true);
SELECT public.t50_eq(public.t50_messages('nf') || ' ' || public.t50_oldest('nf') || ' ' || public.t50_leaves('nf1'), '2 nothing $9.00', 'O53 while the first one leaves');
-- The next failure is added to it, no more.
SELECT public.t50_told_less('ng'); SELECT public.t50_outside('ng', 're_ng', 600, true); SELECT public.t50_leaves('ng1');
SELECT public.t50_sold_out('ng', 2); SELECT public.t50_said('ng2', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('ng') || ' ' || public.t50_leaves('ng2'), '1200 $3.00', 'O53 then another refund fails: its own');

-- What a later refund took over is settled on that one. Closing the review of
-- the old one closes it, and never lowers what the guest is owed.
CREATE FUNCTION public.t50_taken_over(p_k text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.t50_phone(p_k); IF p_k = 'ob' THEN PERFORM public.t50_paystack(public.t50_id(p_k)); END IF; PERFORM public.t50_cancel(p_k);
  PERFORM public.t50_outside(p_k, 're_' || p_k, 400); PERFORM public.t50_said(p_k, 'failed_terminal');
  PERFORM public.t50_again(p_k);
  INSERT INTO t50_ids SELECT p_k || 'rest_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(p_k) AND id <> public.t50_id(p_k || '_ref');
END $f$;
SELECT public.t50_taken_over('oa'); SELECT public.t50_said('oarest', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('oa') || ' ' || public.t50_ops('oa') || ' ' || public.t50_owed('oa') || ' ' || public.t50_review('oa'), '800 done 800 resolved', 'O54 the old one is closed, and all of it is still owed');
SELECT public.t50_eq(public.t50_ops('oa', 'escalate') || ' ' || public.t50_owed('oa') || ' ' || public.t50_ops('oa') || ' ' || public.t50_owed('oa'), 'done 800 done 800', 'O54 opened and closed again');
SELECT public.t50_eq(public.t50_ops('oarest') || ' ' || public.t50_owed('oa'), 'done 0', 'O54 the later one settles it');
SELECT public.t50_taken_over('ob'); SELECT public.t50_said('obrest', 'provider_pending'); SELECT public.t50_ops('ob'); SELECT public.t50_said('obrest', 'failed_terminal');
SELECT public.t50_eq(public.t50_owed('ob') || ' ' || public.t50_sends('ob'), '800 800 sent, 0 left', 'O54 closed while the later one was on its way');
SELECT public.t50_taken_over('oc'); SELECT public.t50_said('ocrest', 'failed_terminal'); SELECT public.t50_outside('oc', 're_oc', 400, true);
SELECT public.t50_eq(public.t50_owed('oc') || ' ' || public.t50_ops('oc') || ' ' || public.t50_owed('oc'), '1200 done 800', 'O54 what no later refund took over is settled on the old one');
ROLLBACK;
