\set ON_ERROR_STOP on

-- #5022: from a check-in to stamps and points. Happy and adversarial.
-- Everything rolls back.
--
-- FAILS-ON-REVERT: drop the trigger loyalty_note_ticket and E-ONE fails; drop
-- the "removed or refunded" test in loyalty_reconcile and R-FULL fails; drop
-- EXCEPTION WHEN OTHERS from loyalty_note and B-FIFTY fails; drop the
-- blocked_users line from loyalty_may_earn and W-BLOCKED fails; count an
-- add-on's refund as ticket money in loyalty_order_money and A-KEEPS fails;
-- take the channels of the later message in loyalty_say and M-FIRST and M-KEEPS
-- fail; never take them and M-BLOCK fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-CLOSED | issue #5022 | every loyalty_* table has RLS on, no policies, and no privilege for anon or authenticated (N-CLOSED)
-- MINGLA-INVARIANT: I-5022-LOYALTY-OFF-BY-DEFAULT | issue #5022 | loyalty_on(brand) is false unless the loyalty_enabled flag is on AND the brand has a loyalty rollout row in pilot or ga (O-NOTE to O-FLAG)
-- MINGLA-INVARIANT: I-5022-LOYALTY-APPEND-ONLY | issue #5022 | loyalty_entries, loyalty_reward_events and published loyalty_program_versions cannot be edited, and entries leave only after they are counted in an opening total or with the guest's own card (N-FINAL)
-- MINGLA-INVARIANT: I-5022-LOYALTY-DOOR-NEVER-WAITS | issue #5022 | every loyalty trigger on a check-in, order or refund table swallows its own failure, waits at most 80 ms for any lock, writes at most one queue row, and all of them together cost one save about 250 ms at the very most (B-FIFTY here, Q-LOCKED and Q-SLOW in the rules suite)
-- MINGLA-INVARIANT: I-5022-LOYALTY-ONE-STAMP-A-DAY | issue #5022 | a stamp belongs to a person, program and host day, and is on exactly while at least one check-in behind it stands (E-ONE, E-UNDO)
-- MINGLA-INVARIANT: I-5022-LOYALTY-MONEY-FROM-RECORDS | issue #5022 | points kept after a refund or bank reversal come from refund, dispute and instalment records, never from ticket status (the R- and A- checks)
-- MINGLA-INVARIANT: I-5022-LOYALTY-CHECK-NEVER-CORRECTS | issue #5022 | loyalty_nightly_check only reads and raises an alert; it never changes a balance, a visit or a reward (N-TELLS, N-NEVER-CORRECTS)

BEGIN;
\ir issue_5022_loyalty_fixture.sql

-- ── Off means off ───────────────────────────────────────────────────────────
-- A guest list asks this for everyone on it. Measured with 600 guests: as an SQL
-- function it plans every call afresh and takes four times the work.
SELECT pg_temp.eq('MAY-KEEPS-PLANS', (SELECT l.lanname FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = 'public.loyalty_may_earn(uuid,uuid,uuid)'::regprocedure), 'plpgsql');
SELECT pg_temp.ok('MAY-NOBODY', public.loyalty_may_earn(gen_random_uuid(), NULL, NULL) IS FALSE AND public.loyalty_may_earn(gen_random_uuid(), NULL, gen_random_uuid()) IS FALSE);

DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.brand('off', 'Harmattan Club', false);
  PERFORM pg_temp.event('off_e', 'off');
  PERFORM pg_temp.person('ola');
  PERFORM pg_temp.buy('off_o', 'off_e', 'ola');
  PERFORM pg_temp.come('off_o1');
  PERFORM pg_temp.ok('O-NOTE a brand with no switch leaves no note', NOT EXISTS (SELECT 1 FROM public.loyalty_queue WHERE brand_id = pg_temp.u('off')));
  PERFORM pg_temp.eq('O-HOST', pg_temp.as_a('off_owner', format('public.loyalty_host_card(%L)', pg_temp.u('off')))->>'code', 'off');
  PERFORM pg_temp.eq('O-SAVE', pg_temp.save('off', pg_temp.draft('visits', 6))->>'code', 'off');
  PERFORM pg_temp.eq('O-QUOTE', pg_temp.as_a('off_owner', format('public.loyalty_quote(%L, %L)', pg_temp.u('off'), jsonb_build_array(pg_temp.draft('visits', 6))))->>'code', 'off');
  PERFORM pg_temp.eq('O-PEOPLE', pg_temp.as_a('off_owner', format('public.loyalty_people(%L)', pg_temp.u('off')))->>'code', 'off');
  PERFORM pg_temp.eq('O-GUEST', (pg_temp.as_a('ola', 'public.my_loyalty_cards()')->'cards')::text, '[]');
  PERFORM pg_temp.ok('O-OFFER signed in and signed out', pg_temp.as_a('ola', format('public.loyalty_offer(%L)', pg_temp.u('off')))->'offer' = 'null'
    AND pg_temp.as_a('', format('public.loyalty_offer(%L)', pg_temp.u('off')))->'offer' = 'null');
  PERFORM pg_temp.eq('O-DOOR', pg_temp.as_a('off_owner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('off_e'), 'ticket:' || pg_temp.u('off_o1')))->'door'->>'state', 'nothing');
  -- The other programs' switch is untouched: no row still means on for those.
  PERFORM pg_temp.ok('O-DISCOUNTS', public.issue_3872_discounts_on(pg_temp.u('off')) IS NOT NULL);
  -- A row, but the flag off.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (pg_temp.u('off'), 'loyalty', 'ga');
  PERFORM pg_temp.ok('O-FLAG', NOT public.loyalty_on(pg_temp.u('off')) AND NOT public.loyalty_serving(pg_temp.u('off')));
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
END $t$;

-- ── One check-in, undone, done again ────────────────────────────────────────
DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.brand('b');
  PERFORM pg_temp.live('b', pg_temp.draft('visits', 6));
  PERFORM pg_temp.live('b', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.event('e1', 'b', interval '3 hours'); PERFORM pg_temp.event('e2', 'b', interval '2 hours');
  PERFORM pg_temp.person('ada', 'Ada Okafor');
  PERFORM pg_temp.buy('a', 'e1', 'ada', 1, 2550);
  PERFORM pg_temp.come('a1');
  PERFORM pg_temp.eq('E-NOTE one note', (SELECT count(*)::text FROM public.loyalty_queue WHERE subject_id = pg_temp.u('a1')), '1');
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('E-ONE one stamp, 25 points, 50 cents kept for next time', pg_temp.has('b', 'ada') = 1 AND pg_temp.has('b', 'ada', 'points') = 25
    AND (SELECT max(spend_left_minor) = 50 FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('b', 'ada')));
  PERFORM pg_temp.eq('E-WORDS', pg_temp.told('ada', 'stamp_added'), 'That’s 1 of 6 at Lantern Room. Five more for a free cocktail. +25 points. You have 25.');
  PERFORM public.loyalty_reconcile('ticket', pg_temp.u('a1')) FROM generate_series(1, 5);
  PERFORM pg_temp.ok('E-AGAIN working it out five more times changes nothing', pg_temp.has('b', 'ada') = 1 AND pg_temp.has('b', 'ada', 'points') = 25);
  PERFORM pg_temp.uncome('a1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('E-UNDO both go', pg_temp.has('b', 'ada') = 0 AND pg_temp.has('b', 'ada', 'points') = 0);
  PERFORM pg_temp.ok('E-UNDO-QUIET the unsent message goes too', pg_temp.told('ada', 'stamp_added') IS NULL);
  PERFORM pg_temp.come('a1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('E-REDO one stamp, points once', pg_temp.has('b', 'ada') = 1 AND pg_temp.has('b', 'ada', 'points') = 25);
  -- Undone before the worker looked: nothing is added.
  PERFORM pg_temp.person('una'); PERFORM pg_temp.buy('un', 'e1', 'una');
  PERFORM pg_temp.come('un1'); PERFORM pg_temp.uncome('un1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('E-GONE a check-in undone first earns nothing', pg_temp.holder('b', 'una') IS NULL);

  -- Two events on one day.
  PERFORM pg_temp.buy('a2_', 'e2', 'ada', 1, 1000); PERFORM pg_temp.come('a2_1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('T-TWO two events, one stamp, points for both', pg_temp.has('b', 'ada') = 1 AND pg_temp.has('b', 'ada', 'points') = 35);
  PERFORM pg_temp.uncome('a1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('T-HOLDS the second event holds the stamp', pg_temp.has('b', 'ada') = 1 AND pg_temp.has('b', 'ada', 'points') = 10);
  PERFORM pg_temp.uncome('a2_1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('T-BOTH both undone, stamp gone', pg_temp.has('b', 'ada') = 0 AND pg_temp.has('b', 'ada', 'points') = 0);

  -- One day never earns more than the dearest reward.
  PERFORM pg_temp.person('cap'); PERFORM pg_temp.buy('cap_o', 'e1', 'cap', 2, 15000);
  PERFORM pg_temp.come('cap_o1'); PERFORM pg_temp.come('cap_o2'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('E-CAP $300 in a day', pg_temp.has('b', 'cap', 'points')::text, '200');
  -- A free visit: a tenth of the cheapest reward, once a day.
  PERFORM pg_temp.person('fre'); PERFORM pg_temp.buy('fre_o', 'e1', 'fre', 2, 0);
  PERFORM pg_temp.come('fre_o1'); PERFORM pg_temp.come('fre_o2'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('E-FREE', pg_temp.has('b', 'fre', 'points') = 20 AND pg_temp.has('b', 'fre') = 1);
END $t$;

-- ── The real check-in calls ─────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; s jsonb; v_door jsonb;
BEGIN
  PERFORM pg_temp.person('rose'); PERFORM pg_temp.buy('ro', 'e1', 'rose');
  r := pg_temp.as_a('b_event_manager', format('public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('e1'), 'order:' || pg_temp.u('ro')));
  PERFORM pg_temp.ok('C-ROSTER ' || r::text, (r->>'admitted')::integer = 1);
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('C-ROSTER-STAMP', pg_temp.has('b', 'rose') = 1);
  s := pg_temp.as_a('b_event_manager', format('public.issue_4931_undo_roster_check_in(%L)', COALESCE(r->>'checkInId', r->>'check_in_id')));
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('C-ROSTER-UNDO ' || s::text, pg_temp.has('b', 'rose') = 0);

  -- A cash sale at the door, with and without a phone number.
  PERFORM pg_temp.person('dora');
  r := pg_temp.as_a('b_owner', format($q$public.biz_door_sale_record(%L, %L, %L, 'cash', 'Dora', %L, NULL, NULL, gen_random_uuid())$q$, pg_temp.u('e1'), pg_temp.u('e1:date'),
    jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('e1:type'), 'quantity', 1)), pg_temp.phone('dora')));
  PERFORM pg_temp.ok('D-SALE ' || r::text, jsonb_typeof(r) = 'object');
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('D-PHONE a door sale with her phone earns', pg_temp.has('b', 'dora') = 1 AND pg_temp.has('b', 'dora', 'points') = 20);
  r := pg_temp.as_a('b_owner', format($q$public.biz_door_sale_record(%L, %L, %L, 'cash', 'Nobody', NULL, NULL, NULL, gen_random_uuid())$q$, pg_temp.u('e1'), pg_temp.u('e1:date'),
    jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('e1:type'), 'quantity', 1))));
  PERFORM pg_temp.ok('D-SALE-2 ' || r::text, jsonb_typeof(r) = 'object');
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('D-NO-PHONE earns for nobody', (SELECT bool_and(outcome = 'no_account') FROM public.loyalty_queue q JOIN public.tickets t ON t.id = q.subject_id JOIN public.orders o ON o.id = t.order_id WHERE o.buyer_name = 'Nobody'));
  v_door := pg_temp.as_a('b_owner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('e1'), 'ticket:' || (SELECT t.id FROM public.tickets t JOIN public.orders o ON o.id = t.order_id WHERE o.buyer_name = 'Nobody')));
  PERFORM pg_temp.eq('D-NO-ACCOUNT the door card says so', v_door->'door'->>'state', 'no_account');

  -- An RSVP, its named guest who claimed, and one who did not.
  PERFORM pg_temp.person('rita'); PERFORM pg_temp.person('gus');
  INSERT INTO k VALUES ('rs', gen_random_uuid()), ('rg1', gen_random_uuid()), ('rg2', gen_random_uuid());
  INSERT INTO public.event_rsvps(id, event_id, user_id, rsvp_status, approval_status, guest_name) VALUES (pg_temp.u('rs'), pg_temp.u('e1'), pg_temp.u('rita'), 'going', 'approved', 'Rita');
  INSERT INTO public.event_rsvp_guests(id, rsvp_id, name, matched_user_id, claimed_at) VALUES (pg_temp.u('rg1'), pg_temp.u('rs'), 'Gus', pg_temp.u('gus'), now()), (pg_temp.u('rg2'), pg_temp.u('rs'), 'Someone', NULL, NULL);
  UPDATE public.event_rsvps SET checked_in_at = clock_timestamp(), checked_in_by = pg_temp.u('b_owner') WHERE id = pg_temp.u('rs');
  UPDATE public.event_rsvp_guests SET checked_in_at = clock_timestamp(), checked_in_by = pg_temp.u('b_owner') WHERE id IN (pg_temp.u('rg1'), pg_temp.u('rg2'));
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('V-RSVP both have a stamp and free points', pg_temp.has('b', 'rita') = 1 AND pg_temp.has('b', 'gus') = 1 AND pg_temp.has('b', 'rita', 'points') = 20);
  UPDATE public.event_rsvp_guests SET checked_in_at = NULL, checked_in_by = NULL WHERE id = pg_temp.u('rg1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('V-RSVP-UNDO only his goes', pg_temp.has('b', 'rita') = 1 AND pg_temp.has('b', 'gus') = 0);
END $t$;

-- ── Groups, late owners, passes ─────────────────────────────────────────────
DO $t$
DECLARE v_day2 uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.person('gina'); PERFORM pg_temp.person('fred'); PERFORM pg_temp.person('late');
  PERFORM pg_temp.buy('g', 'e1', 'gina', 5);
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('fred') WHERE id = pg_temp.u('g5');
  PERFORM pg_temp.come('g1'); PERFORM pg_temp.come('g2'); PERFORM pg_temp.come('g3'); PERFORM pg_temp.come('g5'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('G-BUYER one stamp, points for the three that were used', pg_temp.has('b', 'gina') = 1 AND pg_temp.has('b', 'gina', 'points') = 60);
  PERFORM pg_temp.ok('G-FRIEND a friend who claimed gets their own', pg_temp.has('b', 'fred') = 1 AND pg_temp.has('b', 'fred', 'points') = 20);
  -- Claimed after it was used: whoever earned it keeps it.
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('late') WHERE id = pg_temp.u('g3'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('G-LATE-CLAIM no double', pg_temp.has('b', 'gina', 'points') = 60 AND pg_temp.has('b', 'late', 'points') = 0);
  -- Bought signed out, used, then the buyer signs in.
  PERFORM pg_temp.person('sam'); PERFORM pg_temp.buy('s', 'e1', 'sam');
  UPDATE public.orders SET buyer_user_id = NULL WHERE id = pg_temp.u('s');
  PERFORM pg_temp.come('s1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('L-NONE nobody yet', pg_temp.holder('b', 'sam') IS NULL);
  UPDATE public.orders SET buyer_user_id = pg_temp.u('sam') WHERE id = pg_temp.u('s'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('L-LATE the visit counts once they sign in', pg_temp.has('b', 'sam') = 1 AND pg_temp.has('b', 'sam', 'points') = 20);

  -- A weekend pass scanned on both days.
  PERFORM pg_temp.event('wk', 'b', interval '1 day'); PERFORM pg_temp.person('wes'); PERFORM pg_temp.buy('w', 'wk', 'wes', 1, 5000);
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master, occurrence_key) VALUES (v_day2, pg_temp.u('wk'), now() - interval '1 hour', now() + interval '3 hours', 'UTC', false, 'two');
  PERFORM pg_temp.come('w1', interval '23 hours'); PERFORM pg_temp.work();
  UPDATE public.tickets SET used_at = COALESCE(used_at, now()), status = 'used' WHERE id = pg_temp.u('w1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('P-PASS one visit, points once', pg_temp.has('b', 'wes') = 1 AND pg_temp.has('b', 'wes', 'points') = 50);

  -- A trip never counts.
  PERFORM pg_temp.event('tr', 'b', interval '1 hour', 2000, 'trip'); PERFORM pg_temp.person('tia'); PERFORM pg_temp.buy('t', 'tr', 'tia'); PERFORM pg_temp.come('t1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('X-TRIP', pg_temp.holder('b', 'tia') IS NULL);
END $t$;

-- ── Money that goes back ────────────────────────────────────────────────────
DO $t$
BEGIN
  PERFORM pg_temp.person('ref'); PERFORM pg_temp.buy('r', 'e1', 'ref', 1, 4000); PERFORM pg_temp.come('r1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-START', pg_temp.has('b', 'ref', 'points')::text, '40');
  PERFORM pg_temp.refund('r', 2000); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('R-HALF half the points go, the stamp stays', pg_temp.has('b', 'ref', 'points') = 20 AND pg_temp.has('b', 'ref') = 1);
  PERFORM pg_temp.refund('r', 2000); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('R-FULL the rest and the stamp', pg_temp.has('b', 'ref', 'points') = 0 AND pg_temp.has('b', 'ref') = 0);
  -- An amount with nothing named is spread by price.
  PERFORM pg_temp.person('spr'); PERFORM pg_temp.buy('sp', 'e1', 'spr', 2, 3000); PERFORM pg_temp.come('sp1'); PERFORM pg_temp.come('sp2'); PERFORM pg_temp.work();
  PERFORM pg_temp.refund('sp', 1000, false); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-SPREAD $10 of $60 back: 25 each', pg_temp.has('b', 'spr', 'points')::text, '50');
  -- A discounted ticket earns on what was paid.
  PERFORM pg_temp.person('dis'); PERFORM pg_temp.buy('di', 'e1', 'dis', 1, 1500); PERFORM pg_temp.come('di1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-PAID', pg_temp.has('b', 'dis', 'points')::text, '15');
  -- A bank reversal the host lost.
  PERFORM pg_temp.person('cb'); PERFORM pg_temp.buy('cbo', 'e1', 'cb', 1, 3000); PERFORM pg_temp.come('cbo1'); PERFORM pg_temp.work();
  INSERT INTO public.stripe_disputes(stripe_dispute_id, stripe_charge_id, stripe_account_id, order_id, amount, currency, status, reason, raw_event, brand_id)
  VALUES ('dp_loy_1', 'ch_loy_1', 'acct_loy_1', pg_temp.u('cbo'), 3000, 'usd', 'needs_response', 'fraudulent', '{}', pg_temp.u('b'));
  PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-OPEN an open one takes nothing', pg_temp.has('b', 'cb', 'points')::text, '30');
  UPDATE public.stripe_disputes SET status = 'lost' WHERE stripe_dispute_id = 'dp_loy_1'; PERFORM pg_temp.work();
  PERFORM pg_temp.ok('R-LOST a lost one takes it all', pg_temp.has('b', 'cb', 'points') = 0 AND pg_temp.has('b', 'cb') = 0);
END $t$;

-- ── A guest who keeps a ticket, and an add-on that goes back ────────────────
-- The real refund and the real scan, as the host does them (#3281 rules).
CREATE FUNCTION pg_temp.extra(p_order text, p_event text, p_cents integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.order_add_on_line_items(id, order_id, ticket_type_id, add_on_name_at_order, ticket_type_name_at_order, quantity, unit_price_cents, total_cents)
  VALUES (v, pg_temp.u(p_order), pg_temp.u(p_event || ':type'), 'Parking', 'Ticket', 1, p_cents, p_cents);
  UPDATE public.orders SET total_cents = total_cents + p_cents, payment_method = 'online_card' WHERE id = pg_temp.u(p_order);
  INSERT INTO k VALUES (p_order || ':extra', v);
END $f$;
CREATE FUNCTION pg_temp.give_back(p_order text, p_tickets integer, p_extras integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  UPDATE public.orders SET stripe_payment_intent_id = 'pi_loy_' || p_order, stripe_charge_id = 'ch_loy_' || p_order WHERE id = pg_temp.u(p_order) AND stripe_charge_id IS NULL;
  PERFORM set_config('loyalty.note_ms', '', true);
  r := pg_temp.as_a('b_owner', format('public.biz_refund_order(%L, %L, ''The guest asked for it'', %L)', pg_temp.u(p_order),
    (SELECT jsonb_agg(x) FROM (SELECT jsonb_build_object('order_line_item_id', pg_temp.u(p_order || ':line'), 'quantity', p_tickets) AS x WHERE p_tickets > 0
      UNION ALL SELECT jsonb_build_object('order_add_on_line_item_id', pg_temp.u(p_order || ':extra'), 'quantity', p_extras) WHERE p_extras > 0) y), p_order || p_tickets || p_extras || clock_timestamp()));
  r := pg_temp.as_a('b_owner', format('public.biz_refund_order_commit(%L, %L, 0, ''succeeded'', NULL)', r->>'refund_id', 're_loy_' || (r->>'refund_id')));
  PERFORM pg_temp.work();
  RETURN r->>'new_payment_status';
END $f$;
CREATE FUNCTION pg_temp.scan(p_ticket text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t record; v text; v_pepper text := 'pepper-loy-0123456789abcdef0123456789abcdef';
BEGIN
  UPDATE public.tickets SET qr_token_hash = COALESCE(qr_token_hash, 'h' || p_ticket) WHERE id = pg_temp.u(p_ticket) RETURNING id, event_id, qr_token_hash INTO t;
  PERFORM set_config('loyalty.note_ms', '', true);
  v := public.biz_ticket_scan(t.event_id, public.biz_ticket_checkout_qr_payload(t.id, t.qr_token_hash, v_pepper), pg_temp.u('b_owner'), v_pepper)->>'result';
  PERFORM pg_temp.work();
  RETURN v;
END $f$;
DO $t$
DECLARE v_kept text; v_gone text; r jsonb;
BEGIN
  -- One of two tickets goes back before the night; the other comes in.
  PERFORM pg_temp.person('k_kep'); PERFORM pg_temp.buy('k_kp', 'e1', 'k_kep', 2, 3000);
  PERFORM pg_temp.eq('K-PART', pg_temp.give_back('k_kp', 1, 0), 'partial_refund');
  SELECT max(x) FILTER (WHERE t.status = 'valid'), max(x) FILTER (WHERE t.status = 'refunded') INTO v_kept, v_gone FROM unnest(ARRAY['k_kp1','k_kp2']) x JOIN public.tickets t ON t.id = pg_temp.u(x);
  PERFORM pg_temp.ok('K-GONE the one that went back does not get in', pg_temp.scan(v_gone) <> 'success' AND pg_temp.holder('b', 'k_kep') IS NULL);
  PERFORM pg_temp.eq('K-IN', pg_temp.scan(v_kept), 'success');
  PERFORM pg_temp.ok('K-EARNS the kept ticket: its visit and its own points', pg_temp.has('b', 'k_kep') = 1 AND pg_temp.has('b', 'k_kep', 'points') = 30);

  -- The add-on goes back after the night: it never earned, so nothing changes.
  PERFORM pg_temp.person('k_add'); PERFORM pg_temp.buy('k_ad', 'e1', 'k_add', 2, 3000); PERFORM pg_temp.extra('k_ad', 'e1', 6000); PERFORM pg_temp.scan('k_ad1'); PERFORM pg_temp.scan('k_ad2');
  PERFORM pg_temp.eq('A-START an add-on earns nothing', pg_temp.has('b', 'k_add', 'points')::text, '60');
  PERFORM pg_temp.eq('A-BACK', pg_temp.give_back('k_ad', 0, 1), 'partial_refund');
  PERFORM pg_temp.eq('A-KEEPS the stamp and every point', pg_temp.has('b', 'k_add') || ' ' || pg_temp.has('b', 'k_add', 'points'), '1 60');
  -- Then a ticket goes back too, then the rest with nothing named.
  PERFORM pg_temp.give_back('k_ad', 1, 0);
  PERFORM pg_temp.eq('A-THEN-TICKET', pg_temp.has('b', 'k_add') || ' ' || pg_temp.has('b', 'k_add', 'points'), '1 30');
  PERFORM pg_temp.refund('k_ad', 3000, false); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-ALL nothing stayed, so nothing is kept', pg_temp.has('b', 'k_add') || ' ' || pg_temp.has('b', 'k_add', 'points'), '0 0');

  -- One ticket by name, then half of the $90 still paid, with nothing named: half of the other ticket.
  PERFORM pg_temp.person('k_mix'); PERFORM pg_temp.buy('k_mx', 'e1', 'k_mix', 2, 3000); PERFORM pg_temp.extra('k_mx', 'e1', 6000); PERFORM pg_temp.scan('k_mx1'); PERFORM pg_temp.scan('k_mx2');
  PERFORM pg_temp.give_back('k_mx', 1, 0); PERFORM pg_temp.refund('k_mx', 4500, false); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-NAMED-THEN-NOT', pg_temp.has('b', 'k_mix') || ' ' || pg_temp.has('b', 'k_mix', 'points'), '1 15');
  -- One of two is paid back, then the other's check-in is undone: the refund is that one's now.
  PERFORM pg_temp.person('k_two'); PERFORM pg_temp.buy('k_tw', 'e1', 'k_two', 2, 3000); PERFORM pg_temp.come('k_tw1', interval '2 minutes'); PERFORM pg_temp.come('k_tw2', interval '1 minute'); PERFORM pg_temp.refund('k_tw', 3000); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-ONE-BACK', pg_temp.has('b', 'k_two', 'points')::text, '30');
  PERFORM pg_temp.uncome('k_tw1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-REFUND-MOVES', pg_temp.has('b', 'k_two') || ' ' || pg_temp.has('b', 'k_two', 'points'), '1 30');

  -- The add-on first, then half of what is left with nothing named.
  PERFORM pg_temp.person('k_hlf'); PERFORM pg_temp.buy('k_hf', 'e1', 'k_hlf', 1, 4000); PERFORM pg_temp.extra('k_hf', 'e1', 4000); PERFORM pg_temp.scan('k_hf1');
  PERFORM pg_temp.give_back('k_hf', 0, 1); PERFORM pg_temp.refund('k_hf', 2000, false); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-HALF', pg_temp.has('b', 'k_hlf') || ' ' || pg_temp.has('b', 'k_hlf', 'points'), '1 20');

  -- A free ticket with a paid add-on: the add-on goes back, the visit stays.
  PERFORM pg_temp.person('k_fri'); PERFORM pg_temp.buy('k_fr', 'e1', 'k_fri', 1, 0); PERFORM pg_temp.extra('k_fr', 'e1', 500); PERFORM pg_temp.scan('k_fr1');
  v_kept := pg_temp.has('b', 'k_fri', 'points')::text;
  PERFORM pg_temp.give_back('k_fr', 0, 1);
  PERFORM pg_temp.eq('A-FREE', pg_temp.has('b', 'k_fri') || ' ' || pg_temp.has('b', 'k_fri', 'points'), '1 ' || v_kept);

  -- On a payment plan an add-on earns nothing either, coming or going.
  PERFORM pg_temp.person('k_pla'); PERFORM pg_temp.buy('k_pa', 'e1', 'k_pla', 1, 9000, 3000); PERFORM pg_temp.extra('k_pa', 'e1', 1000);
  UPDATE public.orders SET installment_plan_root = true WHERE id = pg_temp.u('k_pa');
  INSERT INTO public.order_installments(order_id, ordinal, amount_cents, currency, due_at) SELECT pg_temp.u('k_pa'), i, 3000, 'USD', now() + make_interval(days => 30 * i) FROM generate_series(1, 2) i;
  PERFORM pg_temp.scan('k_pa1');
  PERFORM pg_temp.eq('A-PLAN', pg_temp.has('b', 'k_pla', 'points')::text, '30');
  INSERT INTO public.refunds(id, order_id, amount_cents, status, reason, currency) SELECT gen_random_uuid(), id, 1000, 'pending', 'Test refund reason', currency FROM public.orders WHERE id = pg_temp.u('k_pa');
  INSERT INTO public.refund_add_on_line_items(refund_id, order_add_on_line_item_id, quantity, amount_cents) SELECT f.id, pg_temp.u('k_pa:extra'), 1, 1000 FROM public.refunds f WHERE f.order_id = pg_temp.u('k_pa');
  PERFORM set_config('loyalty.note_ms', '', true); UPDATE public.refunds SET status = 'succeeded' WHERE order_id = pg_temp.u('k_pa'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-PLAN-BACK', pg_temp.has('b', 'k_pla') || ' ' || pg_temp.has('b', 'k_pla', 'points'), '1 30');

  -- The same with the add-on spread over the payments.
  PERFORM pg_temp.person('k_spr'); PERFORM pg_temp.buy('k_sp', 'e1', 'k_spr', 1, 9000, 3000);
  INSERT INTO public.order_add_on_line_items(order_id, ticket_type_id, add_on_name_at_order, ticket_type_name_at_order, quantity, unit_price_cents, total_cents, plan_choice)
  VALUES (pg_temp.u('k_sp'), pg_temp.u('e1:type'), 'Parking', 'Ticket', 1, 1000, 1000, 'spread');
  UPDATE public.orders SET installment_plan_root = true WHERE id = pg_temp.u('k_sp');
  INSERT INTO public.order_installments(order_id, ordinal, amount_cents, addon_portion_minor, currency, due_at) SELECT pg_temp.u('k_sp'), i, 3500, 500, 'USD', now() + make_interval(days => 30 * i) FROM generate_series(1, 2) i;
  PERFORM pg_temp.scan('k_sp1');
  UPDATE public.order_installments SET status = 'collected', collected_at = now(), stripe_payment_intent_id = 'pi_loy_sp' WHERE order_id = pg_temp.u('k_sp') AND ordinal = 1; PERFORM pg_temp.work();
  PERFORM pg_temp.eq('A-SPREAD $60 of the ticket is paid', pg_temp.has('b', 'k_spr', 'points')::text, '60');

  -- A booking that was called off does not get in, so the host cannot stamp it.
  PERFORM pg_temp.person('k_off'); PERFORM pg_temp.buy('k_of', 'e1', 'k_off', 1, 0);
  UPDATE public.orders SET cancelled_at = now() WHERE id = pg_temp.u('k_of');
  PERFORM pg_temp.ok('C-DOOR', pg_temp.scan('k_of1') <> 'success');
  r := pg_temp.as_a('b_owner', format('public.loyalty_attendance(%L, %L)', pg_temp.u('e1'), ARRAY['ticket:' || pg_temp.u('k_of1')]));
  PERFORM pg_temp.ok('C-LIST not on the list, not stamped', r->>'ok' = 'true' AND r::text NOT LIKE '%' || pg_temp.u('k_of1') || '%' AND pg_temp.holder('b', 'k_off') IS NULL);
END $t$;

-- ── A payment plan earns as the money comes in ──────────────────────────────
DO $t$
BEGIN
  PERFORM pg_temp.person('plan'); PERFORM pg_temp.buy('pl', 'e1', 'plan', 1, 9000, 3000);
  UPDATE public.orders SET installment_plan_root = true WHERE id = pg_temp.u('pl');
  INSERT INTO public.order_installments(order_id, ordinal, amount_cents, currency, due_at) SELECT pg_temp.u('pl'), i, 3000, 'USD', now() + make_interval(days => 30 * i) FROM generate_series(1, 2) i;
  PERFORM pg_temp.come('pl1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('PLAN-DEPOSIT only what was paid', pg_temp.has('b', 'plan', 'points')::text, '30');
  UPDATE public.order_installments SET status = 'collected', collected_at = now(), stripe_payment_intent_id = 'pi_loy_1' WHERE order_id = pg_temp.u('pl') AND ordinal = 1; PERFORM pg_temp.work();
  PERFORM pg_temp.eq('PLAN-NEXT the next payment adds its own', pg_temp.has('b', 'plan', 'points')::text, '60');
  UPDATE public.order_installments SET refunded_amount_cents = 3000, status = 'refunded' WHERE order_id = pg_temp.u('pl') AND ordinal = 1; PERFORM pg_temp.work();
  PERFORM pg_temp.ok('PLAN-BACK and takes them away', pg_temp.has('b', 'plan', 'points') = 30 AND pg_temp.has('b', 'plan') = 1);
END $t$;

-- ── Who never earns ─────────────────────────────────────────────────────────
DO $t$
DECLARE v text;
BEGIN
  PERFORM pg_temp.person('staff'); PERFORM pg_temp.person('minl'); PERFORM pg_temp.person('blk');
  INSERT INTO public.event_scanners(event_id, user_id, assigned_by) VALUES (pg_temp.u('e1'), pg_temp.u('staff'), pg_temp.u('b_owner'));
  UPDATE public.admin_internal_accounts SET is_internal = true WHERE user_id = pg_temp.u('minl');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('blk'), pg_temp.u('b_owner'));
  FOREACH v IN ARRAY ARRAY['staff','minl','blk','b_owner','b_finance_manager','b_scanner'] LOOP
    PERFORM pg_temp.buy('no_' || v, 'e1', v); PERFORM pg_temp.come('no_' || v || '1');
  END LOOP;
  PERFORM pg_temp.work();
  PERFORM pg_temp.ok('W-STAFF the person on the door for this event', pg_temp.holder('b', 'staff') IS NULL);
  PERFORM pg_temp.ok('W-MINGLA Mingla’s own account', pg_temp.holder('b', 'minl') IS NULL);
  PERFORM pg_temp.ok('W-BLOCKED a guest who blocked the host', pg_temp.holder('b', 'blk') IS NULL);
  PERFORM pg_temp.ok('W-TEAM the brand’s own team', pg_temp.holder('b', 'b_owner') IS NULL AND pg_temp.holder('b', 'b_finance_manager') IS NULL AND pg_temp.holder('b', 'b_scanner') IS NULL);
END $t$;

-- ── A full round ────────────────────────────────────────────────────────────
DO $t$
BEGIN
  PERFORM pg_temp.person('ron'); PERFORM pg_temp.stamps('b', 'ron', 5);
  PERFORM pg_temp.buy('ro6', 'e1', 'ron'); PERFORM pg_temp.come('ro61'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('F-FULL round 2 starts at 0 with one reward ready', pg_temp.has('b', 'ron') = 0 AND (SELECT state FROM public.loyalty_rewards WHERE id = pg_temp.reward('b', 'ron')) = 'ready');
  PERFORM pg_temp.ok('F-WORDS ' || pg_temp.told('ron', 'reward_ready'), pg_temp.told('ron', 'reward_ready') ~ '^Ready to use: a free cocktail, until [A-Z][a-z]{2} \d+\.$');
  PERFORM pg_temp.eq('F-DOOR it reads 6 of 6', pg_temp.as_a('b_owner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('e1'), 'ticket:' || pg_temp.u('ro61')))->'door'->'lines'->>0, 'Stamp 6 of 6');
  PERFORM pg_temp.uncome('ro61'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('F-UNDO back to 5 of 6, the reward taken back', pg_temp.has('b', 'ron') = 5 AND (SELECT count(*) = 1 AND bool_and(state = 'taken_back') FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('b', 'ron')));
  PERFORM pg_temp.come('ro61'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('F-REDO ready once', pg_temp.has('b', 'ron') = 0 AND (SELECT count(*) FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('b', 'ron') AND state = 'ready') = 1);
END $t$;

-- ── One message, every way it was going to be sent ──────────────────────────
DO $t$
DECLARE v_kind text; v_all text := ''; v_m text; v_step text; v_got text := '';
BEGIN
  -- A first night with two tickets: the second adds nothing to say, and takes nothing away.
  FOREACH v_kind IN ARRAY ARRAY['one ticket','two together','two apart','points, two apart'] LOOP
    BEGIN
      PERFORM pg_temp.brand('vm'); PERFORM pg_temp.live('vm', CASE WHEN v_kind LIKE 'points%' THEN pg_temp.draft('points', NULL, 200) ELSE pg_temp.draft('visits', 6) END);
      PERFORM pg_temp.event('vme', 'vm'); PERFORM pg_temp.person('vmo'); PERFORM pg_temp.buy('vmt', 'vme', 'vmo', 2);
      PERFORM pg_temp.come('vmt1'); IF v_kind = 'two together' THEN PERFORM pg_temp.come('vmt2'); END IF; PERFORM pg_temp.work();
      IF v_kind LIKE '%apart' THEN PERFORM pg_temp.come('vmt2'); PERFORM pg_temp.work(); END IF;
      SELECT string_agg(concat_ws(' ', m.kind, m.channels, m.sent_at IS NULL), ', ') INTO v_m FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('vmo');
      v_all := v_all || v_kind || ': ' || COALESCE(v_m, 'none') || '; ';
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.eq('M-FIRST', v_all, 'one ticket: stamp_added {push,email} t; two together: stamp_added {push,email} t; two apart: stamp_added {push,email} t; points, two apart: points_added {push,email} t; ');

  -- What saying it again does to a message that waits, was sent, or was only noted.
  PERFORM pg_temp.brand('vm'); PERFORM pg_temp.live('vm', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('vmo'); PERFORM pg_temp.stamps('vm', 'vmo', 1, 3);
  DELETE FROM public.loyalty_messages WHERE account_id = pg_temp.u('vmo');
  FOREACH v_step IN ARRAY ARRAY['stamp','again','block','again','unblock','sent','again','warn','block','again','unblock','sent','again','block','warn 2','again','unblock','again','sent','again','block','again'] LOOP
    IF v_step = 'block' THEN INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('vmo'), pg_temp.u('vm_owner'));
    ELSIF v_step = 'unblock' THEN DELETE FROM public.blocked_users WHERE blocker_id = pg_temp.u('vmo');
    ELSIF v_step = 'sent' THEN PERFORM public.loyalty_messages_next(ARRAY(SELECT m.id FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('vmo') AND m.sent_at IS NULL));
    ELSE
      IF v_step <> 'again' THEN v_kind := v_step; END IF;
      PERFORM public.loyalty_say(pg_temp.u('vmo'), pg_temp.card('vm'), CASE WHEN v_kind = 'stamp' THEN 'stamp_added' ELSE 'quiet_warning' END, 'm ' || v_kind, 'Hi', v_step, 'Hi',
        CASE WHEN v_kind = 'stamp' AND v_step = 'again' THEN ARRAY['push'] ELSE ARRAY['push','email'] END);
    END IF;
    SELECT concat_ws(' ', m.body, m.channels, CASE WHEN m.sent_at IS NULL THEN 'waits' ELSE 'done' END) INTO v_m FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('vmo') AND m.about = 'm ' || v_kind;
    v_got := v_got || format('%s> %s; ', v_step, v_m);
  END LOOP;
  PERFORM pg_temp.ok('M-KEEPS a waiting stamp message keeps its email and takes the newer words: ' || v_got, v_got LIKE
    'stamp> stamp {push,email} waits; again> again {push,email} waits; block> again {push,email} waits; again> again {push,email} waits; unblock> again {push,email} waits; %');
  PERFORM pg_temp.ok('M-DONE one that was sent stays sent', v_got LIKE '%; sent> again {push,email} done; again> again {push,email} done; warn> warn {push,email} waits; %');
  PERFORM pg_temp.ok('M-WAITS a waiting warning is left as it was by a block', v_got LIKE '%; warn> warn {push,email} waits; block> warn {push,email} waits; again> warn {push,email} waits; unblock> warn {push,email} waits; sent> warn {push,email} done; again> warn {push,email} done; %');
  PERFORM pg_temp.ok('M-BLOCK one only noted is sent once the block is gone, and only once', v_got LIKE
    '%; block> warn {push,email} done; warn 2> warn 2 {} done; again> warn 2 {} done; unblock> warn 2 {} done; again> again {push,email} waits; sent> again {push,email} done; again> again {push,email} done; block> again {push,email} done; again> again {push,email} done; ');
END $t$;

-- ── The loyalty code broken on purpose ──────────────────────────────────────
DO $t$
DECLARE v_def text := pg_get_functiondef('public.loyalty_reconcile(text,uuid)'::regprocedure); v_serving text := pg_get_functiondef('public.loyalty_serving(uuid)'::regprocedure); r jsonb;
BEGIN
  PERFORM pg_temp.event('big', 'b', interval '90 minutes');
  FOR i IN 1..50 LOOP PERFORM pg_temp.person('p' || i); PERFORM pg_temp.buy('po' || i || '_', 'big', 'p' || i); END LOOP;
  EXECUTE replace(v_def, 'BEGIN', E'BEGIN\n RAISE EXCEPTION ''broken on purpose'';');
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.loyalty_serving(p_brand_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $x$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $x$ $q$;
  FOR i IN 1..50 LOOP
    r := pg_temp.as_a('b_owner', format('public.issue_4931_roster_check_in(%L, %L)', pg_temp.u('big'), 'order:' || pg_temp.u('po' || i || '_')));
    IF (r->>'admitted')::integer IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FAIL B-FIFTY guest % was not let in: %', i, r; END IF;
  END LOOP;
  PERFORM pg_temp.ok('B-FIFTY all 50 get in', (SELECT count(*) FROM public.tickets WHERE event_id = pg_temp.u('big') AND used_at IS NOT NULL) = 50);
  EXECUTE v_serving;
  -- Half fixed: the notes are found, and working them out still fails.
  PERFORM pg_temp.eq('B-SWEEP', public.loyalty_sweep(pg_temp.u('b'))::text, '50');
  FOR i IN 1..5 LOOP
    UPDATE public.loyalty_queue SET next_try_at = now() WHERE done_at IS NULL;
    FOR j IN 1..3 LOOP PERFORM public.loyalty_run_queue(); END LOOP;
  END LOOP;
  PERFORM pg_temp.ok('B-ALERT five failures raise an alert', (SELECT count(*) FROM public.loyalty_alerts WHERE kind = 'stuck_note' AND brand_id = pg_temp.u('b')) = 50);
  r := pg_temp.as_a('b_owner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('big'), 'ticket:' || pg_temp.u('po1_1')));
  PERFORM pg_temp.eq('B-DOOR the card says it is still working it out', r->'door'->>'state', 'working');
  EXECUTE v_def;
  UPDATE public.loyalty_queue SET next_try_at = now() WHERE done_at IS NULL;
  PERFORM pg_temp.work();
  PERFORM pg_temp.eq('B-BACK all 50 stamps arrive', (SELECT count(*)::text FROM generate_series(1, 50) i WHERE pg_temp.has('b', 'p' || i) = 1), '50');
  PERFORM pg_temp.eq('B-SWEEP-AGAIN nothing left to find', public.loyalty_sweep(pg_temp.u('b'))::text, '0');
END $t$;

-- ── Nothing but loyalty is written ──────────────────────────────────────────
-- Orders, refunds, payouts, tickets and everything else read the same before
-- and after a check-in is worked out, a reward is given and time passes.
CREATE FUNCTION pg_temp.others() RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r record; v jsonb := '{}'; x text;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t, c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname NOT LIKE 'loyalty\_%' LOOP
    EXECUTE format('SELECT md5(string_agg(h, ''-'' ORDER BY h)) FROM (SELECT md5(t::text) h FROM %s t) z', r.t) INTO x;
    v := v || jsonb_build_object(r.relname, x);
  END LOOP;
  RETURN v;
END $f$;
DO $t$
DECLARE v_was jsonb; v_is jsonb;
BEGIN
  PERFORM pg_temp.person('mon'); PERFORM pg_temp.stamps('b', 'mon', 5); PERFORM pg_temp.buy('mo', 'e1', 'mon', 2, 4000);
  PERFORM pg_temp.come('mo1'); PERFORM pg_temp.refund('mo', 1000);
  v_was := pg_temp.others();
  PERFORM pg_temp.work();
  PERFORM pg_temp.as_a('mon', format('public.loyalty_reward_use(%L)', pg_temp.reward('b', 'mon')));
  PERFORM pg_temp.as_a('b_owner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e1'), pg_temp.reward('b', 'mon')));
  PERFORM pg_temp.care(); PERFORM public.loyalty_nightly();
  v_is := pg_temp.others();
  PERFORM pg_temp.eq('M-GIVEN', (SELECT state FROM public.loyalty_rewards WHERE id = pg_temp.reward('b', 'mon')), 'used');
  PERFORM pg_temp.ok(format('M-MONEY %s other tables, changed: %s', (SELECT count(*) FROM jsonb_object_keys(v_was)), (SELECT string_agg(key, ', ') FROM jsonb_each_text(v_was) w WHERE w.value IS DISTINCT FROM v_is->>w.key)), v_was = v_is AND v_was ?& ARRAY['orders','refunds','tickets','order_line_items']);
END $t$;

-- ── The records hold ────────────────────────────────────────────────────────
DO $t$
DECLARE v text; v_out jsonb; q text;
BEGIN
  PERFORM pg_temp.eq('N-NIGHT the nightly check finds nothing wrong', public.loyalty_nightly_check()::text, '{}');
  FOREACH q IN ARRAY ARRAY['UPDATE public.loyalty_entries SET amount = 5', 'DELETE FROM public.loyalty_entries', 'UPDATE public.loyalty_reward_events SET note = ''x''',
      'DELETE FROM public.loyalty_reward_events', 'UPDATE public.loyalty_program_versions SET visits_needed = 3', 'DELETE FROM public.loyalty_program_versions', 'DELETE FROM public.loyalty_holders',
      'DELETE FROM public.loyalty_programs', 'DELETE FROM public.loyalty_cards'] LOOP
    BEGIN EXECUTE q; v := 'worked'; EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
    PERFORM pg_temp.ok('N-FINAL ' || q || ' → ' || v, v ~ '^loyalty_');
  END LOOP;
  -- Changed behind its back, it is told and never put right.
  UPDATE public.loyalty_balances SET amount = amount + 3 WHERE holder_id = pg_temp.holder('b', 'rose') AND program_id = pg_temp.prog('b', 'visits');
  UPDATE public.loyalty_visits SET stamp_on = false WHERE holder_id = pg_temp.holder('b', 'dora') AND program_id = pg_temp.prog('b', 'visits');
  v_out := public.loyalty_nightly_check();
  PERFORM pg_temp.ok('N-TELLS ' || v_out::text, v_out ?& ARRAY['balance_differs','stamp_differs','earned_differs'] AND EXISTS (SELECT 1 FROM public.loyalty_alerts WHERE kind = 'balance_differs' AND brand_id = pg_temp.u('b')));
  PERFORM pg_temp.eq('N-NEVER-CORRECTS', pg_temp.has('b', 'rose')::text, '3');
  -- Closed to phones.
  PERFORM pg_temp.ok('N-CLOSED no table is open to a phone', NOT EXISTS (SELECT 1 FROM pg_class c, unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'loyalty\_%' AND c.relkind = 'r' AND (has_table_privilege(r, c.oid, p) OR NOT c.relrowsecurity)));
  PERFORM pg_temp.eq('N-CALLS only these can be called signed in', (SELECT string_agg(p.proname, ' ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (p.proname LIKE 'loyalty\_%' OR p.proname = 'my_loyalty_cards') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')),
    'loyalty_admin loyalty_attendance loyalty_card loyalty_door_card loyalty_entry_by_hand loyalty_host_card loyalty_offer loyalty_people loyalty_program_save loyalty_program_stage loyalty_quote loyalty_request loyalty_reward_give loyalty_reward_missing loyalty_reward_use my_loyalty_cards');
  PERFORM pg_temp.eq('N-ANON and this one signed out', (SELECT string_agg(p.proname, ' ') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (p.proname LIKE 'loyalty\_%' OR p.proname = 'my_loyalty_cards') AND has_function_privilege('anon', p.oid, 'EXECUTE')), 'loyalty_offer');
END $t$;

ROLLBACK;
