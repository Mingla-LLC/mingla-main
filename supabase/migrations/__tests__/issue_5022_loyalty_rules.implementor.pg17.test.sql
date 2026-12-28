\set ON_ERROR_STOP on

-- #5022: the loyalty rules that are easiest to lose. One person never earns
-- one night twice; who may open a card at the door and when; the 30% check on
-- every way up; taking turns; and how a hold ended. Everything rolls back.
--
-- FAILS-ON-REVERT: drop the loyalty_sources_counted trigger and C-AGAIN fails;
-- trust an event_scanners row alone in loyalty_may_give and R-LEFTOVER fails;
-- drop loyalty_on_now from loyalty_must_give and R-OVER fails; drop
-- loyalty_must_fit from start and T-START fails; refuse a resume or a called-off
-- closing that raises nothing and T-RESUME, T-MINGLA, T-CANCEL or G-RESUME fails;
-- leave ready rewards, used ones that can come back, or the rounds behind each
-- other out of loyalty_program_share and U-READY, U-USED or U-CHAIN fails; open a
-- round again on any deal but its own, or forget the one after it, and U-TWIN fails;
-- count a report for ever and U-MISSING-OLD fails; refuse a deal for being past 30%
-- when the card gives no more than before and G-NO-MORE fails; count
-- one that can't open again and U-EXACT fails; move dates from the stop alone in
-- loyalty_start_clock and W-STOP-INSIDE fails; let a stop or the switch end before
-- it began and W-SAME-MOMENT fails; lock a guest before their account, or work the queue without the card, and Q-ORDER fails; write to an account that is gone and Q-GONE fails; leave guests' own deals, closing programs or the measured
-- spend out of loyalty_card_share and G-RATCHET, G-CLOSING or G-ADD fails; drop
-- PT409 from a handler and B-PT409 or B-ALL-FOUR fails; tell someone about a clash in the last step, or keep a real failure there quiet, and B-NIGHT fails; let the night's work go undone without a word, or say so every round, and B-OVERDUE fails; go back to a sweep of
-- eight days and W-FOUND fails; drop loyalty_flag_moved and W-PAUSED fails; hold a day to today's prices or give in one pass and W-ROOM or W-MAKES-ROOM fails; read
-- only the open pause in loyalty_reconcile and W-SAME fails; close at once and
-- W-KEPT fails; reopen a round on its old deal and W-UNDO fails; drop
-- loyalty_settle_rounds from the end of a hold and Y-HOLD fails; set live_version_id after the rounds are filled and T-NEXT
-- fails; use the typed spend after 20 check-ins and T-TYPED fails; drop the
-- shared 120 ms in loyalty_note and Q-LOCKED fails; drop a wrapper's retry and
-- B-BUSY fails; take cards by id in loyalty_care_next and V-ALL fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-COUNTED-ONCE | issue #5022 | a ticket or RSVP counts once on a program, ever: an account deletion leaves its id (never the person) in loyalty_counted, and a head start marks every night it stood for (the C- checks)
-- MINGLA-INVARIANT: I-5022-LOYALTY-DOOR-RIGHTS | issue #5022 | opening a guest's card and giving a reward need scan rights for this event, a current seat the brand gave (or an accepted invitation to this event by name), and the event to be on now (the R- checks)
-- MINGLA-INVARIANT: I-5022-LOYALTY-ONE-LOCK-ORDER | issue #5022 | locks are taken card, then programs by id, then guests by id, and whatever takes several cards takes them by id; nothing that holds a guest waits for a card or a program (Q-ORDER)
-- MINGLA-INVARIANT: I-5022-LOYALTY-OWN-SEATS | issue #5022 | a team seat Mingla granted itself (granted_via = 'mingla_admin') never counts as the brand's own seat in a loyalty call (R-MINGLA)

BEGIN;
\ir issue_5022_loyalty_fixture.sql

-- The account goes, and the same person comes back with the same phone and tickets.
CREATE FUNCTION pg_temp.remake(p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_old uuid := pg_temp.u(p_old); v_phone text := pg_temp.phone(p_old); v_orders uuid[]; v_rsvps uuid[];
BEGIN
  SELECT array_agg(id) INTO v_orders FROM public.orders WHERE buyer_user_id = v_old;
  DELETE FROM public.verified_phone_identities WHERE user_id = v_old;
  UPDATE public.orders SET buyer_user_id = NULL WHERE buyer_user_id = v_old;
  DELETE FROM auth.users WHERE id = v_old;
  PERFORM pg_temp.person(p_new);
  UPDATE public.verified_phone_identities SET phone_e164 = v_phone WHERE user_id = pg_temp.u(p_new);
  UPDATE public.orders SET buyer_user_id = pg_temp.u(p_new) WHERE id = ANY (v_orders);
END $f$;
-- Mingla looking for a guest.
CREATE FUNCTION pg_temp.find(p_who text, p_brand text, p_name text, p_why text DEFAULT 'Guest wrote in') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.as_a(p_who, format('public.loyalty_admin(''look_up'', %L, %L, %L)', p_why, pg_temp.u(p_brand), jsonb_build_object('search', p_name))) $f$;
CREATE FUNCTION pg_temp.door(p_who text, p_event text, p_ticket text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(r->>'code', r->>'ok', r #>> '{}') FROM pg_temp.as_a(p_who, format('public.loyalty_door_card(%L, %L)', pg_temp.u(p_event), 'ticket:' || pg_temp.u(p_ticket))) r $f$;
CREATE FUNCTION pg_temp.give(p_who text, p_event text, p_reward uuid, p_action text DEFAULT 'given', p_why text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(r->>'code', r->>'ok', r #>> '{}') FROM pg_temp.as_a(p_who, format('public.loyalty_reward_give(%L, %L, %L, %L)', pg_temp.u(p_event), p_reward, p_action, p_why)) r $f$;
CREATE FUNCTION pg_temp.hand(p_brand text, p_person text, p_on date, p_action text DEFAULT 'add') RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(r->>'code', r->>'ok', r #>> '{}') FROM pg_temp.as_a(p_brand || '_owner', format('public.loyalty_entry_by_hand(%L, %L, %L, ''Was there'')', pg_temp.holder(p_brand, p_person), p_action, p_on)) r $f$;
CREATE FUNCTION pg_temp.at(p_event text, p_start timestamptz, p_end timestamptz, p_zone text DEFAULT 'UTC') RETURNS void LANGUAGE sql AS $f$
  UPDATE public.event_dates SET start_at = p_start, end_at = p_end, timezone = p_zone WHERE id = pg_temp.u(p_event || ':date') $f$;

-- ── How a hold ended, and the numbers beside the lines ──────────────────────
DO $t$
DECLARE v uuid; r jsonb;
BEGIN
  PERFORM pg_temp.brand('h'); PERFORM pg_temp.event('he', 'h'); PERFORM pg_temp.live('h', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('h', pg_temp.draft('points', NULL, 280));
  PERFORM pg_temp.person('hana'); PERFORM pg_temp.stamps('h', 'hana', 4);
  r := pg_temp.as_a('hana', 'public.my_loyalty_cards()')->'cards'->0;
  PERFORM pg_temp.eq('H-NUMBERS', (r->>'kind') || (r->>'have') || (r->>'need') || (r->>'line'), 'visits462 visits to go');
  r := pg_temp.as_a('hana', format('public.loyalty_offer(%L)', pg_temp.u('h')))->'offer'->'mine';
  PERFORM pg_temp.eq('H-MINE', (r->>'kind') || (r->>'have') || (r->>'need') || (r->>'line'), 'visits464 of 6 visits');
  PERFORM pg_temp.stamps('h', 'hana', 2, 10); v := pg_temp.reward('h', 'hana');
  PERFORM pg_temp.buy('ho', 'he', 'hana');
  r := pg_temp.as_a('hana', 'public.my_loyalty_cards()')->'cards'->0;
  PERFORM pg_temp.eq('H-READY the program the reward came from', (r->>'state') || (r->>'kind') || (r->>'have') || (r->>'need'), 'readyvisits06');
  PERFORM pg_temp.eq('H-NONE', (pg_temp.as_a('hana', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card'->'lastHold')::text, 'null');
  PERFORM pg_temp.as_a('hana', format('public.loyalty_reward_use(%L)', v));
  UPDATE public.loyalty_rewards SET held_until = now() - interval '90 seconds' WHERE id = v;
  r := pg_temp.as_a('hana', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card';
  PERFORM pg_temp.ok('H-RAN-OUT, dated when it did', r->'lastHold'->>'ended' = 'ran_out' AND (r->'lastHold'->>'at')::timestamptz = now() - interval '90 seconds' AND r->'rewards'->0->'lastHold' = r->'lastHold');
  r := pg_temp.as_a('hana', format('public.loyalty_reward_use(%L)', v));
  PERFORM pg_temp.eq('H-RUNNING nothing has ended', (r->'reward'->'lastHold')::text, 'null');
  PERFORM pg_temp.give('h_owner', 'he', v, 'cant', 'Bar closed');
  PERFORM pg_temp.eq('H-REFUSED', pg_temp.as_a('hana', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card'->'lastHold'->>'ended', 'refused');
  PERFORM pg_temp.as_a('hana', format('public.loyalty_reward_use(%L)', v)); PERFORM pg_temp.give('h_owner', 'he', v);
  PERFORM pg_temp.eq('H-GIVEN', pg_temp.as_a('hana', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card'->'lastHold'->>'ended', 'given');
  PERFORM pg_temp.give('h_owner', 'he', v, 'undo');
  PERFORM pg_temp.eq('H-CAME-BACK', (pg_temp.as_a('hana', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card'->'lastHold')::text, 'null');
  -- A points reward that goes back leaves the list, so the card says it.
  PERFORM pg_temp.person('hugo'); PERFORM pg_temp.buy('hp', 'he', 'hugo', 2, 14000); PERFORM pg_temp.come('hp1'); PERFORM pg_temp.come('hp2'); PERFORM pg_temp.work();
  r := pg_temp.as_a('hugo', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('h', 'points'),
    (SELECT v2.rewards->0->>'key' FROM public.loyalty_programs p JOIN public.loyalty_program_versions v2 ON v2.id = p.live_version_id WHERE p.id = pg_temp.prog('h', 'points'))));
  PERFORM pg_temp.give('h_owner', 'he', (r->'reward'->>'rewardId')::uuid, 'cant', 'Bar closed');
  r := pg_temp.as_a('hugo', format('public.loyalty_card(%L)', pg_temp.card('h')))->'card';
  PERFORM pg_temp.ok('H-POINTS', r->'lastHold'->>'ended' = 'refused' AND r->'lastHold'->>'title' = 'A free cocktail' AND jsonb_array_length(r->'rewards') = 0);
END $t$;

-- ── A night counts once, whatever happens to the account ────────────────────
DO $t$
DECLARE r jsonb; v_day date := current_date - 3;
BEGIN
  PERFORM pg_temp.brand('c'); PERFORM pg_temp.event('c1', 'c'); PERFORM pg_temp.event('c2', 'c', interval '3 days'); PERFORM pg_temp.event('c3', 'c', interval '6 days');
  PERFORM pg_temp.live('c', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('c', pg_temp.draft('points', NULL, 280));
  -- One scanned, one ticked by hand, one taken off by hand.
  PERFORM pg_temp.person('cleo'); PERFORM pg_temp.buy('ca', 'c1', 'cleo'); PERFORM pg_temp.buy('cb', 'c2', 'cleo'); PERFORM pg_temp.buy('cc', 'c3', 'cleo');
  PERFORM pg_temp.come('ca1'); PERFORM pg_temp.come('cc1', interval '6 days'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-TICK', pg_temp.as_a('c_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('c2'), 'ticket:' || pg_temp.u('cb1')))->'attendance'->>'added', '1');
  PERFORM pg_temp.eq('C-OFF', pg_temp.hand('c', 'cleo', current_date - 6, 'remove'), 'true');
  PERFORM pg_temp.eq('C-HAS', pg_temp.has('c', 'cleo') || '/' || pg_temp.has('c', 'cleo', 'points'), '2/40');
  PERFORM pg_temp.remake('cleo', 'cleo2');
  PERFORM pg_temp.ok('C-NAMELESS', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'loyalty_counted' AND column_name NOT IN ('program_id','kind','subject_id'))
    AND (SELECT count(*) FROM public.loyalty_counted WHERE subject_id IN (pg_temp.u('ca1'), pg_temp.u('cb1'), pg_temp.u('cc1'))) = 6);
  FOR i IN 1..3 LOOP PERFORM public.loyalty_reconcile('ticket', pg_temp.u(x)) FROM unnest(ARRAY['ca1','cb1','cc1']) x; END LOOP;
  PERFORM pg_temp.uncome('ca1'); PERFORM pg_temp.come('ca1'); PERFORM public.loyalty_sweep(); PERFORM pg_temp.work();
  PERFORM pg_temp.as_a('c_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('c2'), 'ticket:' || pg_temp.u('cb1')));
  PERFORM pg_temp.eq('C-AGAIN the same nights on a new account', pg_temp.has('c', 'cleo2') || '/' || pg_temp.has('c', 'cleo2', 'points') || (pg_temp.holder('c', 'cleo2') IS NULL)::text, '0/0true');
  -- A new night still counts, and by hand the old one is refused.
  PERFORM pg_temp.buy('cd', 'c1', 'cleo2'); PERFORM pg_temp.come('cd1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-NEW', pg_temp.has('c', 'cleo2')::text, '1');
  PERFORM pg_temp.eq('C-HAND', pg_temp.hand('c', 'cleo2', v_day), 'day_taken');

  -- The nights behind a head start.
  PERFORM pg_temp.brand('hs'); PERFORM pg_temp.event('h1', 'hs', interval '20 days'); PERFORM pg_temp.person('hope'); PERFORM pg_temp.buy('hx', 'h1', 'hope'); PERFORM pg_temp.come('hx1', interval '20 days');
  PERFORM pg_temp.save('hs', pg_temp.draft('visits', 6)); PERFORM pg_temp.stage('hs', 'visits', 'start'); PERFORM pg_temp.stage('hs', 'visits', 'head_start'); PERFORM pg_temp.head_starts();
  PERFORM pg_temp.eq('C-HEAD', pg_temp.has('hs', 'hope')::text, '1');
  PERFORM pg_temp.remake('hope', 'hope2');
  UPDATE public.verified_phone_identities SET phone_e164 = '+15559990001' WHERE user_id = pg_temp.u('hope2');
  PERFORM pg_temp.eq('C-HEAD-AGAIN even with another phone', pg_temp.stage('hs', 'visits', 'head_start')->'preview'->>'headStartPeople', '0');
  UPDATE public.loyalty_programs SET started_at = now() - interval '40 days' WHERE id = pg_temp.prog('hs', 'visits');
  PERFORM pg_temp.uncome('hx1'); PERFORM pg_temp.come('hx1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-HEAD-SCAN', pg_temp.has('hs', 'hope2')::text, '0');
END $t$;

-- ── Who may open a card, and when ───────────────────────────────────────────
DO $t$
DECLARE v uuid; v_admin uuid := gen_random_uuid(); v_zone text := 'Pacific/Kiritimati'; v_day timestamptz;
BEGIN
  PERFORM pg_temp.brand('r'); PERFORM pg_temp.live('r', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('rita'); PERFORM pg_temp.stamps('r', 'rita', 6); v := pg_temp.reward('r', 'rita');
  PERFORM pg_temp.person(x) FROM unnest(ARRAY['r_ming','r_gone','r_named','r_added']) x;
  INSERT INTO public.creator_accounts(id, display_name) SELECT pg_temp.u(x), x FROM unnest(ARRAY['r_ming','r_gone','r_added']) x ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_users(id, email, role, status) VALUES (v_admin, (SELECT email FROM auth.users WHERE id = pg_temp.u('r_ming')), 'admin', 'invited');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at, granted_via, granted_admin_user_id) VALUES (pg_temp.u('r'), pg_temp.u('r_ming'), 'brand_admin', now(), now(), 'mingla_admin', v_admin);
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) VALUES (pg_temp.u('r'), pg_temp.u('r_gone'), 'event_manager', now(), now());
  PERFORM pg_temp.event('re', 'r'); PERFORM pg_temp.buy('ro', 're', 'rita');
  INSERT INTO public.event_scanners(event_id, user_id, assigned_by) SELECT pg_temp.u('re'), pg_temp.u(x), pg_temp.u('r_owner') FROM unnest(ARRAY['r_ming','r_gone','r_added','r_marketing_manager']) x ON CONFLICT DO NOTHING;
  PERFORM pg_temp.invite('re', 'r_named');
  PERFORM pg_temp.eq('R-BEFORE a manager with a seat', pg_temp.door('r_gone', 're', 'ro1'), 'true');
  PERFORM pg_temp.as_a('r_owner', format('public.biz_remove_brand_team_member(%L, %L)', pg_temp.u('r'), pg_temp.u('r_gone')));
  UPDATE public.brand_team_members SET removed_at = now() WHERE brand_id = pg_temp.u('r') AND user_id = pg_temp.u('r_gone') AND removed_at IS NULL;
  PERFORM pg_temp.ok('R-SCANNING the ticket scanner is as it was', public.issue_4931_can_check_in(pg_temp.u('re'), pg_temp.u('r_gone')));
  PERFORM pg_temp.eq('R-LEFTOVER a removed member', pg_temp.door('r_gone', 're', 'ro1') || pg_temp.give('r_gone', 're', v), 'not_allowednot_allowed');
  PERFORM pg_temp.eq('R-MINGLA a seat Mingla made', pg_temp.door('r_ming', 're', 'ro1') || pg_temp.give('r_ming', 're', v), 'not_allowednot_allowed');
  PERFORM pg_temp.eq('R-ROW a bare scanner row', pg_temp.door('r_added', 're', 'ro1'), 'not_allowed');
  PERFORM pg_temp.eq('R-SEATS', pg_temp.door('r_scanner', 're', 'ro1') || pg_temp.door('r_marketing_manager', 're', 'ro1') || pg_temp.door('r_finance_manager', 're', 'ro1') || pg_temp.door('r_named', 're', 'ro1'), 'truetruenot_allowedtrue');
  UPDATE public.event_scanners SET removed_at = now() WHERE event_id = pg_temp.u('re') AND user_id = pg_temp.u('r_named');
  PERFORM pg_temp.eq('R-NAMED-OFF', pg_temp.door('r_named', 're', 'ro1'), 'not_allowed');

  -- On now: from the start of its day, where it is, to 12 hours after it ends.
  PERFORM pg_temp.at('re', now() - interval '20 hours', now() - interval '11 hours 59 minutes');
  PERFORM pg_temp.eq('R-JUST', pg_temp.door('r_owner', 're', 'ro1'), 'true');
  PERFORM pg_temp.at('re', now() - interval '20 hours', now() - interval '12 hours 1 minute');
  PERFORM pg_temp.eq('R-OVER', pg_temp.door('r_owner', 're', 'ro1') || pg_temp.give('r_owner', 're', v), 'not_on_nownot_on_now');
  v_day := date_trunc('day', now() AT TIME ZONE v_zone) AT TIME ZONE v_zone;
  PERFORM pg_temp.at('re', v_day + interval '23 hours 50 minutes', v_day + interval '26 hours', v_zone);
  PERFORM pg_temp.eq('R-TODAY late tonight, where it is', pg_temp.door('r_owner', 're', 'ro1'), 'true');
  PERFORM pg_temp.at('re', v_day + interval '24 hours 10 minutes', v_day + interval '26 hours', v_zone);
  PERFORM pg_temp.eq('R-TOMORROW ten minutes into tomorrow', pg_temp.door('r_owner', 're', 'ro1'), 'not_on_now');
  PERFORM pg_temp.at('re', now() - interval '1 hour', now() + interval '1 hour', 'Nowhere/Land');
  PERFORM pg_temp.eq('R-ZONE a bad zone is not an error', pg_temp.door('r_owner', 're', 'ro1'), 'true');
  UPDATE public.event_dates SET status = 'cancelled' WHERE event_id = pg_temp.u('re');
  PERFORM pg_temp.eq('R-CANCELLED', pg_temp.door('r_owner', 're', 'ro1'), 'not_on_now');
  UPDATE public.orders SET booked_start_at = now() - interval '1 hour', booked_end_at = now() + interval '1 hour' WHERE id = pg_temp.u('ro');
  PERFORM pg_temp.eq('R-BOOKED a booking going on now', pg_temp.door('r_owner', 're', 'ro1'), 'true');

  -- A day off is today, whichever event is named.
  PERFORM pg_temp.brand('bo'); PERFORM pg_temp.person('bea'); PERFORM pg_temp.live('bo', pg_temp.draft('visits', 6, NULL, jsonb_build_object('blackoutDays', jsonb_build_array(current_date))));
  PERFORM pg_temp.stamps('bo', 'bea', 6); PERFORM pg_temp.event('bo1', 'bo', interval '1 hour'); PERFORM pg_temp.event('bo2', 'bo', interval '26 hours');
  PERFORM pg_temp.at('bo2', now() - interval '26 hours', now() - interval '2 hours'); PERFORM pg_temp.buy('bq', 'bo2', 'bea');
  PERFORM pg_temp.buy('br', 'bo1', 'bea');
  PERFORM pg_temp.eq('R-DAY-OFF', pg_temp.give('bo_owner', 'bo1', pg_temp.reward('bo', 'bea')) || pg_temp.give('bo_owner', 'bo2', pg_temp.reward('bo', 'bea')), 'blackoutblackout');
END $t$;

-- ── Thirty percent, on every way up ─────────────────────────────────────────
DO $t$
DECLARE r jsonb; v_boss uuid;
BEGIN
  PERFORM pg_temp.person('boss'); INSERT INTO public.admin_users(email, role, status) SELECT email, 'admin', 'active' FROM auth.users WHERE id = pg_temp.u('boss');
  -- Each gives back about 19%: one fits, both do not.
  PERFORM pg_temp.brand('t'); PERFORM pg_temp.save('t', pg_temp.draft('points', NULL, 80, '{"usualSpendMinor":2500}')); PERFORM pg_temp.live('t', pg_temp.draft('visits', 3, NULL, '{"usualSpendMinor":2500}'));
  PERFORM pg_temp.eq('T-START', pg_temp.stage('t', 'points', 'start')->>'code', 'over_thirty');
  PERFORM pg_temp.person('tom'); PERFORM pg_temp.stamps('t', 'tom', 1); PERFORM pg_temp.stage('t', 'visits', 'close');
  -- People can still finish what they are collecting, so it still counts.
  PERFORM pg_temp.eq('T-CLOSING still counts', pg_temp.stage('t', 'points', 'start')->>'code', 'over_thirty');
  UPDATE public.loyalty_programs SET last_earn_at = now() - interval '32 days' WHERE id = pg_temp.prog('t', 'visits');
  PERFORM pg_temp.eq('T-FITS once nobody can earn on the first', pg_temp.stage('t', 'points', 'start')->>'ok', 'true');
  UPDATE public.loyalty_programs SET last_earn_at = now() + interval '90 days' WHERE id = pg_temp.prog('t', 'visits');
  -- 37% now, and a closing program is part of it: calling the closing off gives no more, so it goes through.
  PERFORM pg_temp.eq('T-CANCEL', pg_temp.stage('t', 'visits', 'cancel_close')->'program'->>'stage', 'live');
  -- So is a stopped one.
  UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'host' WHERE id = pg_temp.prog('t', 'visits');
  PERFORM pg_temp.eq('T-RESUME', pg_temp.stage('t', 'visits', 'resume')->>'ok', 'true');
  UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'mingla' WHERE id = pg_temp.prog('t', 'visits');
  PERFORM pg_temp.eq('T-MINGLA', pg_temp.as_a('boss', format('public.loyalty_admin(''resume'', ''Asked'', %L)', pg_temp.u('t')))->>'ok', 'true');
  PERFORM pg_temp.eq('T-MINGLA-LIVE', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('t', 'visits')), 'live');
  PERFORM pg_temp.eq('T-SAVE', pg_temp.save('t', pg_temp.draft('points', NULL, 70, '{"usualSpendMinor":2500}'))->>'code', 'over_thirty');
  -- Past 30% already: anything that does not give more is still allowed.
  PERFORM pg_temp.eq('T-LOWER', pg_temp.save('t', pg_temp.draft('points', NULL, 90, '{"usualSpendMinor":2500}'))->>'ok', 'true');

  -- Filling a round on an easier deal: the next one is what new people get.
  PERFORM pg_temp.brand('n'); PERFORM pg_temp.live('n', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('nia'); PERFORM pg_temp.person('noa'); PERFORM pg_temp.stamps('n', 'nia', 5); PERFORM pg_temp.stamps('n', 'noa', 2);
  PERFORM pg_temp.save('n', pg_temp.draft('visits', 5));
  PERFORM pg_temp.eq('T-NEXT', (SELECT b.round || ':' || (b.promise->>'visitsNeeded') FROM public.loyalty_balances b WHERE b.holder_id = pg_temp.holder('n', 'nia')), '2:5');
  PERFORM pg_temp.eq('T-OTHERS', (SELECT b.round || ':' || (b.promise->>'visitsNeeded') FROM public.loyalty_balances b WHERE b.holder_id = pg_temp.holder('n', 'noa')), '1:5');
END $t$;

-- ── Thirty percent, on what people really hold and really spend ─────────────
-- A visits deal for one reward worth p_worth, typed at $28.
CREATE FUNCTION pg_temp.vd(p_visits integer, p_worth integer, p_spend integer DEFAULT 2800) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.draft('visits', p_visits, NULL, jsonb_build_object('givebackBps', 3000, 'usualSpendMinor', p_spend, 'rewards', jsonb_build_array(jsonb_build_object('key', NULL, 'kind', 'item', 'title', 'A free cocktail', 'worthMinor', p_worth, 'price', NULL)))) $f$;
CREATE FUNCTION pg_temp.shown(p_brand text) RETURNS text LANGUAGE sql AS $f$
  SELECT (c->>'totalBackBps') || '=' || (SELECT string_agg(p->>'backBps', '+' ORDER BY p->>'kind' DESC) FROM jsonb_array_elements(c->'programs') p WHERE p->>'stage' <> 'draft')
    FROM (SELECT pg_temp.as_a(p_brand || '_owner', format('public.loyalty_host_card(%L)', pg_temp.u(p_brand)))->'card' AS c) q $f$;
-- People who paid p_price and were checked in tonight.
CREATE FUNCTION pg_temp.crowd(p_brand text, p_tag text, p_n integer, p_price integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.event(p_tag || 'e', p_brand, interval '1 hour', p_price); PERFORM pg_temp.buy(p_tag || 'o', p_tag || 'e', 'sol', p_n, p_price);
  FOR i IN 1..p_n LOOP PERFORM pg_temp.come(p_tag || 'o' || i); END LOOP;
END $f$;
CREATE FUNCTION pg_temp.six(p_n integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.draft('points', NULL, 100, jsonb_build_object('rewards', (SELECT jsonb_agg(jsonb_build_object('kind', 'item', 'title', 'Thing ' || p_n || '-' || i, 'worthMinor', 1000, 'price', 100)) FROM generate_series(1, 6) i))) $f$;
DO $t$
DECLARE r jsonb; v jsonb;
BEGIN
  -- Each change is fine on its own. The guest keeps the best of every one.
  PERFORM pg_temp.brand('ga'); PERFORM pg_temp.live('ga', pg_temp.vd(3, 1400)); PERFORM pg_temp.person('gil'); PERFORM pg_temp.person('sol'); PERFORM pg_temp.stamps('ga', 'gil', 2);
  PERFORM pg_temp.eq('G-ONE', pg_temp.save('ga', pg_temp.vd(6, 2500))->>'ok', 'true');
  PERFORM pg_temp.eq('G-SHOWN what the guest holds, not only the new deal', pg_temp.shown('ga'), '2976=2976');
  r := pg_temp.save('ga', pg_temp.vd(12, 5000));
  PERFORM pg_temp.eq('G-RATCHET', (r->>'code') || (r->'quote'->>'blocked') || (r->'quote'->>'totalBps'), 'over_thirtyover_thirty5952');
  PERFORM pg_temp.eq('G-QUOTE says the same before saving', pg_temp.as_a('ga_owner', format('public.loyalty_quote(%L, %L)', pg_temp.u('ga'), jsonb_build_array(jsonb_set(pg_temp.vd(12, 5000), '{rewards,0,key}', (SELECT x.rewards->0->'key' FROM public.loyalty_programs p JOIN public.loyalty_program_versions x ON x.id = p.live_version_id WHERE p.id = pg_temp.prog('ga', 'visits'))))))->'quote'->>'blocked', 'over_thirty');
  PERFORM pg_temp.eq('G-HELD nothing the guest had is gone', (SELECT (promise->>'visitsNeeded') || '/' || (promise->'rewards'->0->>'worthMinor') FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('ga', 'gil')), '3/2500');
  PERFORM pg_temp.eq('G-NOBODY-ON-IT the same deal with no guests is fine', (SELECT pg_temp.save('gb', pg_temp.vd(12, 5000))->>'ok' FROM (SELECT pg_temp.brand('gb'), pg_temp.live('gb', pg_temp.vd(3, 1400))) q), 'true');

  -- One visit earns on a closing program and a new one.
  PERFORM pg_temp.brand('gc'); PERFORM pg_temp.live('gc', pg_temp.vd(3, 2380)); PERFORM pg_temp.stamps('gc', 'gil', 1); PERFORM pg_temp.stage('gc', 'visits', 'close');
  PERFORM pg_temp.eq('G-CLOSING', pg_temp.save('gc', pg_temp.draft('points', NULL, 50, '{"usualSpendMinor":2800}'))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('G-CLOSING-SHOWN', split_part(pg_temp.shown('gc'), '=', 1), '2833');
  UPDATE public.loyalty_programs SET last_earn_at = now() - interval '32 days' WHERE id = pg_temp.prog('gc', 'visits');
  PERFORM pg_temp.eq('G-EARNED-OUT', pg_temp.save('gc', pg_temp.draft('points', NULL, 50, '{"usualSpendMinor":2800}'))->>'ok', 'true');

  -- Typed at $600. Twenty-five people paid $10.
  PERFORM pg_temp.brand('gd'); PERFORM pg_temp.live('gd', pg_temp.vd(3, 1400, 60000)); PERFORM pg_temp.stamps('gd', 'gil', 1);
  PERFORM pg_temp.eq('G-TYPED', pg_temp.shown('gd'), '78=78');
  PERFORM pg_temp.crowd('gd', 'gd', 25, 1000);
  PERFORM pg_temp.eq('G-REAL', pg_temp.shown('gd'), '4667=4667');
  PERFORM pg_temp.eq('G-ADD', pg_temp.save('gd', pg_temp.draft('points', NULL, 100))->>'code', 'over_thirty');
  PERFORM pg_temp.stage('gd', 'visits', 'stop'); PERFORM pg_temp.eq('G-STOPPED-ADD a second program while the first is stopped', pg_temp.save('gd', pg_temp.draft('points', NULL, 100))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('G-RESUME undoing a stop gives no more than before', pg_temp.stage('gd', 'visits', 'resume')->>'ok', 'true');
  PERFORM pg_temp.stage('gd', 'visits', 'close'); PERFORM pg_temp.eq('G-CLOSING-ADD', pg_temp.save('gd', pg_temp.draft('points', NULL, 100))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('G-CANCEL', pg_temp.stage('gd', 'visits', 'cancel_close')->>'ok', 'true');
  PERFORM pg_temp.eq('G-UP a deal that gives more is still refused', pg_temp.save('gd', pg_temp.vd(3, 1500, 1000))->>'code', 'over_thirty');
  -- Past 30% because people spend less. Whatever gives no more is saved, even while the deal by itself is still past it.
  FOR v IN SELECT * FROM (VALUES (pg_temp.vd(3, 1400, 1000)), (pg_temp.vd(3, 1400, 1000) || '{"look":{"photoUrl":null,"color":"#112233"}}'), (pg_temp.vd(3, 1400, 1000) || '{"rewardDays":120}'), (pg_temp.vd(3, 1400, 1000) || jsonb_build_object('blackoutDays', jsonb_build_array(current_date + 20))), (pg_temp.vd(4, 1400, 1000))) q(d) LOOP
    r := pg_temp.save('gd', v); IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'FAIL G-NO-MORE % %', v, r; END IF;
  END LOOP;
  PERFORM pg_temp.eq('G-NO-MORE the same deal, its look, longer, a day off, four visits', pg_temp.shown('gd'), '4667=4667');
  PERFORM pg_temp.eq('G-UP-AGAIN', pg_temp.save('gd', pg_temp.vd(3, 1500, 1000))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('G-NEW a new program past 30% is refused on a card that is past it too', pg_temp.save('gd', pg_temp.draft('points', NULL, 100, '{"rewards":[{"key":null,"kind":"item","title":"A tee","worthMinor":3500,"price":100}]}'))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('G-NEW-ALONE and on an empty one', (SELECT pg_temp.save('gi', pg_temp.vd(3, 3600, 4800))->>'code' FROM (SELECT pg_temp.brand('gi')) q), NULL);
  PERFORM pg_temp.eq('G-DOWN a host can always give less', pg_temp.save('gd', pg_temp.vd(8, 1400, 1000))->>'ok', 'true');

  -- Made for free events, then people paid. Five are not yet twenty.
  PERFORM pg_temp.brand('ge'); PERFORM pg_temp.live('ge', pg_temp.vd(3, 100000) || '{"freeEvents":true,"usualSpendMinor":null}');
  PERFORM pg_temp.eq('G-FREE costs no sales', pg_temp.shown('ge'), '0=0');
  PERFORM pg_temp.eq('G-FREE-PAID with a paid program beside it', pg_temp.save('ge', pg_temp.draft('points', NULL, 280))->>'code', 'over_thirty');
  PERFORM pg_temp.crowd('ge', 'ge', 5, 1000); PERFORM pg_temp.eq('G-FREE-FIVE', pg_temp.shown('ge'), '333333=333333');
  PERFORM pg_temp.brand('gf'); PERFORM pg_temp.save('gf', pg_temp.vd(3, 100000) || '{"freeEvents":true,"usualSpendMinor":null}'); PERFORM pg_temp.crowd('gf', 'gf', 5, 1000);
  PERFORM pg_temp.eq('G-NOT-FREE a draft that waited', pg_temp.stage('gf', 'visits', 'start')->>'code', 'not_free');

  -- Saved when people spent $100. They spend $2 now.
  PERFORM pg_temp.brand('gg'); PERFORM pg_temp.save('gg', pg_temp.draft('points', NULL, 600, '{"usualSpendMinor":10000}')); PERFORM pg_temp.crowd('gg', 'gg', 25, 200);
  PERFORM pg_temp.eq('G-FAR', pg_temp.stage('gg', 'points', 'start')->>'code', 'too_far');

  -- All six rewards swapped, again and again.
  PERFORM pg_temp.brand('gh'); PERFORM pg_temp.live('gh', pg_temp.six(0)); FOR i IN 1..3 LOOP PERFORM pg_temp.eq('G-SWAP ' || i, pg_temp.save('gh', pg_temp.six(i))->>'ok', 'true'); END LOOP;
  r := pg_temp.save('gh', pg_temp.six(4)); PERFORM pg_temp.eq('G-SWAPS', (r->>'code') || '/' || (r->>'message'), 'too_many_rewards/' || public.loyalty_refusal_words('too_many_rewards'));
END $t$;

-- ── Thirty percent, on what could be handed back ────────────────────────────
CREATE FUNCTION pg_temp.now_holds(p_brand text) RETURNS text LANGUAGE sql AS $f$
  SELECT b.round || ':' || b.amount || '/' || (b.promise->>'visitsNeeded') || '/' || (b.promise->'rewards'->0->>'worthMinor') FROM public.loyalty_balances b
   WHERE b.holder_id = pg_temp.holder(p_brand, 'uma') AND b.program_id = pg_temp.prog(p_brand, 'visits') $f$;
-- A second program beside it: 100 points for something worth p_worth, at $28 a visit.
CREATE FUNCTION pg_temp.beside(p_worth integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.draft('points', NULL, 100, jsonb_build_object('usualSpendMinor', 2800, 'rewards', jsonb_build_array(jsonb_build_object('key', NULL, 'kind', 'item', 'title', 'A sticker', 'worthMinor', p_worth, 'price', 100)))) $f$;
DO $t$
DECLARE v uuid; t text; v_was text;
BEGIN
  -- Three visits for $14. The third is tonight.
  PERFORM pg_temp.person('uma'); PERFORM pg_temp.brand('ua'); PERFORM pg_temp.live('ua', pg_temp.vd(3, 1400)); PERFORM pg_temp.event('uae', 'ua', interval '1 hour', 2800); PERFORM pg_temp.stamps('ua', 'uma', 2, 3);
  PERFORM pg_temp.save('ua', pg_temp.vd(12, 1400)); PERFORM pg_temp.buy('uao', 'uae', 'uma', 1, 2800); PERFORM pg_temp.come('uao1'); PERFORM pg_temp.work(); v := pg_temp.reward('ua', 'uma');
  PERFORM pg_temp.eq('U-READY a reward that is ready can go back to its round', pg_temp.shown('ua'), '1667=1667');
  PERFORM pg_temp.eq('U-READY-ADD so it counts beside a new program', pg_temp.save('ua', pg_temp.beside(1400))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('U-GIVEN', pg_temp.give('ua_owner', 'uae', v), 'true');
  PERFORM pg_temp.eq('U-USED so can one that staff can still put back', pg_temp.save('ua', pg_temp.beside(1400))->>'code', 'over_thirty');
  PERFORM pg_temp.eq('U-FAIR that round keeps its own deal, so a new one is counted by itself', pg_temp.save('ua', pg_temp.vd(12, 10000))->>'ok', 'true');
  v_was := pg_temp.shown('ua');
  -- Both undone: what the guest would hold had tonight never happened.
  PERFORM pg_temp.eq('U-UNDO', pg_temp.give('ua_owner', 'uae', v, 'undo'), 'true'); PERFORM pg_temp.uncome('uao1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('U-AS-IF-NEVER', pg_temp.now_holds('ua'), '1:2/3/1400'); PERFORM pg_temp.eq('U-SHOWN it was all counted before', pg_temp.shown('ua'), v_was);
  PERFORM pg_temp.come('uao1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('U-BACK', pg_temp.now_holds('ua'), '2:0/12/10000');

  -- Used eight days ago it can't come back, unless the guest said in time that
  -- they never got it. That counts for 30 days.
  PERFORM pg_temp.brand('ub'); PERFORM pg_temp.live('ub', pg_temp.vd(3, 1400)); PERFORM pg_temp.stamps('ub', 'uma', 3); PERFORM pg_temp.save('ub', pg_temp.vd(12, 1400)); v := pg_temp.reward('ub', 'uma');
  UPDATE public.loyalty_balances SET promise = public.loyalty_deal(public.loyalty_version_now(program_id)) WHERE holder_id = pg_temp.holder('ub', 'uma');
  UPDATE public.loyalty_rewards SET state = 'used', used_at = now() - interval '6 days' WHERE id = v; PERFORM pg_temp.eq('U-SIX-DAYS', pg_temp.shown('ub'), '1667=1667');
  UPDATE public.loyalty_rewards SET used_at = now() - interval '8 days', missing_at = NULL WHERE id = v; PERFORM pg_temp.eq('U-SETTLED', pg_temp.shown('ub'), '417=417');
  UPDATE public.loyalty_rewards SET used_at = now() - interval '36 days', missing_at = now() - interval '29 days 23 hours' WHERE id = v; PERFORM pg_temp.eq('U-MISSING', pg_temp.shown('ub'), '1667=1667');
  PERFORM pg_temp.eq('U-MISSING-ADD', pg_temp.save('ub', pg_temp.beside(1400), NULL, true)->>'code', 'over_thirty');
  UPDATE public.loyalty_rewards SET missing_at = now() - interval '30 days 1 minute' WHERE id = v; PERFORM pg_temp.eq('U-MISSING-OLD', pg_temp.shown('ub'), '417=417');
  PERFORM pg_temp.eq('U-MISSING-OLD-ADD', pg_temp.save('ub', pg_temp.beside(700), NULL, true)->>'ok', 'true');
  -- Mingla can still say the guest was right. The reward is theirs again, and it counts again.
  PERFORM pg_temp.person('ubo'); INSERT INTO public.admin_users(email, role, status) SELECT email, 'admin', 'active' FROM auth.users WHERE id = pg_temp.u('ubo');
  INSERT INTO public.loyalty_tallies(card_id, rewards, worth_minor) VALUES (pg_temp.card('ub'), 1, 1400);
  PERFORM pg_temp.eq('U-UPHELD-LATE', pg_temp.as_a('ubo', format('public.loyalty_admin(''uphold_missing'', ''Late'', %L, %L)', pg_temp.u('ub'), jsonb_build_object('rewardId', v)))->>'ok', 'true');
  PERFORM pg_temp.eq('U-UPHELD-READY', (SELECT state FROM public.loyalty_rewards WHERE id = v) || ' ' || split_part(pg_temp.shown('ub'), '=', 2), 'ready 1667');

  -- Two rewards from earlier rounds. Each round that opens again has the deal it ran on.
  FOREACH t IN ARRAY ARRAY['uc','ud'] LOOP
    PERFORM pg_temp.brand(t); PERFORM pg_temp.live(t, pg_temp.vd(6, 7500, 10000)); PERFORM pg_temp.stamps(t, 'uma', 1, 30); PERFORM pg_temp.save(t, pg_temp.vd(12, 2000, 10000)); PERFORM pg_temp.stamps(t, 'uma', 5, 20);
    PERFORM pg_temp.save(t, pg_temp.vd(3, 2000, 10000)); PERFORM pg_temp.stamps(t, 'uma', 1, 19); PERFORM pg_temp.save(t, pg_temp.vd(12, 500, 10000)); PERFORM pg_temp.stamps(t, 'uma', 2, 17);
  END LOOP;
  PERFORM pg_temp.eq('U-CHAIN', pg_temp.now_holds('uc') || ' ' || pg_temp.shown('uc'), '3:0/12/500 1250=1250');
  PERFORM pg_temp.eq('U-CHAIN-ADD', pg_temp.save('uc', pg_temp.draft('points', NULL, 100, '{"usualSpendMinor":10000,"rewards":[{"key":null,"kind":"item","title":"A sticker","worthMinor":1800,"price":100}]}'))->>'code', 'over_thirty');
  FOR i IN 17..19 LOOP PERFORM pg_temp.hand('uc', 'uma', current_date - i, 'remove'); END LOOP;
  PERFORM pg_temp.eq('U-CHAIN-ONE', pg_temp.now_holds('uc') || ' ' || pg_temp.shown('uc'), '2:0/3/2000 1250=1250');
  PERFORM pg_temp.hand('uc', 'uma', current_date - 20, 'remove');
  PERFORM pg_temp.eq('U-CHAIN-UNDONE it was all counted before', pg_temp.now_holds('uc') || ' ' || pg_temp.shown('uc'), '1:5/6/7500 1250=1250');
  PERFORM pg_temp.eq('U-CHAIN-NONE an undo never adds a reward', (SELECT count(*)::text FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('uc', 'uma') AND state = 'ready'), '0');
  FOR i IN 17..20 LOOP PERFORM pg_temp.hand('uc', 'uma', current_date - i); END LOOP;
  PERFORM pg_temp.eq('U-CHAIN-BACK every round is on its own deal', pg_temp.now_holds('uc') || ' ' || (SELECT string_agg(round || ':' || (promise->>'visitsNeeded') || '/' || worth_minor, ' ' ORDER BY round) FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('uc', 'uma') AND state = 'ready')
    || ' ' || (SELECT ahead::text FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('uc', 'uma')), '3:0/12/500 1:6/7500 2:3/2000 []');
  -- The later one is used for good, so the first can never open again: it is not counted.
  UPDATE public.loyalty_rewards SET state = 'used', used_at = now() - interval '9 days' WHERE holder_id = pg_temp.holder('ud', 'uma') AND round = 2;
  PERFORM pg_temp.eq('U-EXACT', pg_temp.shown('ud'), '42=42');
END $t$;

-- ── Nothing earned is lost, however late it is found ────────────────────────
DO $t$
DECLARE v uuid; r jsonb; v_ends timestamptz; v_quiet integer;
BEGIN
  PERFORM pg_temp.person('wes'); PERFORM pg_temp.person('win'); PERFORM pg_temp.person('una');
  -- Two dear tickets on one night, held to the day's most. One is refunded.
  PERFORM pg_temp.brand('wa'); PERFORM pg_temp.live('wa', pg_temp.draft('points', NULL, 100)); PERFORM pg_temp.event('wae', 'wa', interval '1 hour', 20000); PERFORM pg_temp.buy('wao', 'wae', 'wes', 1, 20000); PERFORM pg_temp.buy('wap', 'wae', 'wes', 1, 20000);
  PERFORM pg_temp.come('wao1'); PERFORM pg_temp.come('wap1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-CAP', pg_temp.has('wa', 'wes', 'points')::text, '100');
  -- The first is undone and scanned again: the second fills the day meanwhile.
  UPDATE public.loyalty_sources SET created_at = now() - interval '1 minute' WHERE subject_id = pg_temp.u('wao1'); PERFORM pg_temp.uncome('wao1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-FILLS', pg_temp.has('wa', 'wes', 'points')::text, '100'); PERFORM pg_temp.come('wao1'); PERFORM pg_temp.work();
  PERFORM pg_temp.refund('wap', 15000); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-MAKES-ROOM', pg_temp.has('wa', 'wes', 'points')::text, '100');
  PERFORM pg_temp.save('wa', pg_temp.draft('points', NULL, 150)); PERFORM pg_temp.later('wa', interval '91 days'); PERFORM public.loyalty_promote_waiting(pg_temp.prog('wa', 'points'));
  PERFORM pg_temp.refund('wap', 5000); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-ROOM the other has its own to give, up to that day''s most', pg_temp.has('wa', 'wes', 'points')::text, '100');
  PERFORM pg_temp.refund('wao', 20000); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-NONE', pg_temp.has('wa', 'wes', 'points')::text, '0');

  -- Off for all of Mingla for forty days: a check-in, a claim and an instalment.
  PERFORM pg_temp.brand('wb'); PERFORM pg_temp.live('wb', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('wb', pg_temp.draft('points', NULL, 300)); UPDATE public.loyalty_programs SET started_at = now() - interval '100 days' WHERE card_id = pg_temp.card('wb');
  PERFORM pg_temp.event('wb1', 'wb', interval '41 days'); PERFORM pg_temp.event('wb2', 'wb', interval '40 days'); PERFORM pg_temp.event('wb3', 'wb', interval '39 days', 9000);
  PERFORM pg_temp.buy('wbp', 'wb2', 'una'); UPDATE public.orders SET buyer_user_id = NULL WHERE id = pg_temp.u('wbp'); PERFORM pg_temp.come('wbp1', interval '40 days'); PERFORM pg_temp.work();
  PERFORM pg_temp.buy('wbq', 'wb3', 'win', 1, 9000, 3000); UPDATE public.orders SET installment_plan_root = true WHERE id = pg_temp.u('wbq');
  INSERT INTO public.order_installments(order_id, ordinal, amount_cents, currency, due_at) SELECT pg_temp.u('wbq'), i, 3000, 'USD', now() FROM generate_series(1, 2) i;
  PERFORM pg_temp.come('wbq1', interval '39 days'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-FIRST', pg_temp.has('wb', 'win', 'points') || '/' || pg_temp.has('wb', 'una'), '30/0');
  UPDATE public.loyalty_queue SET created_at = now() - interval '39 days' WHERE brand_id = pg_temp.u('wb'); PERFORM pg_temp.care();
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.buy('wbo', 'wb1', 'wes'); PERFORM pg_temp.come('wbo1', interval '41 days');
  UPDATE public.orders SET buyer_user_id = pg_temp.u('una') WHERE id = pg_temp.u('wbp');
  UPDATE public.order_installments SET status = 'collected', collected_at = now() - interval '30 days', stripe_payment_intent_id = 'pi_wb' WHERE order_id = pg_temp.u('wbq') AND ordinal = 1;
  PERFORM pg_temp.care();
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.ok('W-NIGHT the nightly check would say so', public.loyalty_nightly_check(pg_temp.card('wb')) ?& ARRAY['check_in_without_answer']);
  PERFORM pg_temp.care(); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('W-FOUND check-in, claim, instalment', pg_temp.has('wb', 'wes') || '/' || pg_temp.has('wb', 'una') || '/' || pg_temp.has('wb', 'win', 'points'), '1/1/60');
  UPDATE public.order_installments SET status = 'refunded', refunded_amount_cents = 3000 WHERE order_id = pg_temp.u('wbq') AND ordinal = 1; DELETE FROM public.loyalty_queue WHERE subject_id IN (pg_temp.u('wbq'), pg_temp.u('wbq1')) AND action = 'money';
  PERFORM pg_temp.eq('W-BEFORE', pg_temp.has('wb', 'win', 'points')::text, '60');
  PERFORM public.loyalty_sweep(pg_temp.u('wb')); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-PAID-BACK', pg_temp.has('wb', 'win', 'points')::text, '30');
  PERFORM pg_temp.eq('W-ONCE nothing is found twice', public.loyalty_sweep(pg_temp.u('wb')) || (public.loyalty_nightly_check(pg_temp.card('wb')))::text, '0{}');

  -- No reward runs out while loyalty is off for everyone. The card's own
  -- stopped days are not added twice.
  PERFORM pg_temp.brand('wc'); PERFORM pg_temp.live('wc', pg_temp.draft('visits', 3)); PERFORM pg_temp.stamps('wc', 'wes', 3); v := pg_temp.reward('wc', 'wes'); PERFORM pg_temp.stage('wc', 'visits', 'close');
  PERFORM pg_temp.brand('wi'); PERFORM pg_temp.live('wi', pg_temp.draft('visits', 6)); PERFORM pg_temp.stamps('wi', 'wes', 1); PERFORM public.loyalty_stop_clock(pg_temp.card('wi')); UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '4 days' WHERE id = pg_temp.card('wi');
  UPDATE public.loyalty_rewards SET expires_at = now() + interval '2 days' - interval '10 days' WHERE id = v; v_ends := now() + interval '2 days' - interval '10 days';
  SELECT quiet_extra_days INTO v_quiet FROM public.loyalty_holders WHERE id = pg_temp.holder('wc', 'wes');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; UPDATE public.loyalty_off_times SET off_at = now() - interval '10 days' WHERE on_at IS NULL;
  INSERT INTO public.loyalty_pauses(card_id, from_at, to_at) VALUES (pg_temp.card('wc'), now() - interval '12 days', now() - interval '7 days');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('W-PAUSED seven days, not ten', (SELECT ((expires_at AT TIME ZONE 'UTC')::date - (v_ends AT TIME ZONE 'UTC')::date) || ' days' FROM public.loyalty_rewards WHERE id = v) || (SELECT quiet_extra_days - v_quiet FROM public.loyalty_holders WHERE id = pg_temp.holder('wc', 'wes'))
    || (SELECT ' ' || ((last_earn_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date + 97) || ((last_use_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date + 187) FROM public.loyalty_programs WHERE id = pg_temp.prog('wc', 'visits')), '7 days7 truetrue');
  PERFORM pg_temp.eq('W-STOPPED-TOO six before its own clock stopped', (SELECT quiet_extra_days::text FROM public.loyalty_holders WHERE id = pg_temp.holder('wi', 'wes')), '6');
  PERFORM pg_temp.ok('W-LOOKED every card is compared again', NOT EXISTS (SELECT 1 FROM public.loyalty_card_rounds WHERE checked_on IS NOT NULL));
  v_ends := (SELECT expires_at FROM public.loyalty_rewards WHERE id = v); UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.ok('W-AGAIN on when it was on moves nothing', (SELECT expires_at = v_ends FROM public.loyalty_rewards WHERE id = v));

  -- The clock stopped from day 12 to day 18 of 20 days off: ten days left are still ten.
  PERFORM pg_temp.brand('wj'); PERFORM pg_temp.live('wj', pg_temp.draft('visits', 3)); PERFORM pg_temp.stamps('wj', 'wes', 3); v := pg_temp.reward('wj', 'wes');
  UPDATE public.loyalty_rewards SET expires_at = now() + interval '8 days' WHERE id = v;
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; UPDATE public.loyalty_off_times SET off_at = now() - interval '18 days' WHERE on_at IS NULL;
  UPDATE public.loyalty_rewards SET expires_at = now() - interval '8 days' WHERE id = v; UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '6 days' WHERE id = pg_temp.card('wj');
  PERFORM public.loyalty_start_clock(pg_temp.card('wj'));
  UPDATE public.loyalty_off_times SET off_at = off_at - interval '2 days' WHERE on_at IS NULL; UPDATE public.loyalty_pauses SET from_at = from_at - interval '2 days', to_at = to_at - interval '2 days' WHERE card_id = pg_temp.card('wj');
  UPDATE public.loyalty_rewards SET expires_at = expires_at - interval '2 days' WHERE id = v;
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('W-STOP-INSIDE', (SELECT ((expires_at AT TIME ZONE 'UTC')::date - (now() AT TIME ZONE 'UTC')::date) || ' days' FROM public.loyalty_rewards WHERE id = v), '10 days');
  -- A call that began a moment before the one it follows.
  UPDATE public.loyalty_cards SET clock_stopped_since = now() + interval '1 second' WHERE id = pg_temp.card('wj'); PERFORM public.loyalty_start_clock(pg_temp.card('wj'));
  PERFORM pg_temp.eq('W-SAME-MOMENT started', (SELECT count(*)::text FROM public.loyalty_pauses WHERE card_id = pg_temp.card('wj') AND from_at = to_at AND from_at > now()), '1');
  PERFORM public.loyalty_stop_clock(pg_temp.card('wj')); PERFORM pg_temp.eq('W-SAME-MOMENT stopped', (SELECT (clock_stopped_since - now())::text FROM public.loyalty_cards WHERE id = pg_temp.card('wj')), '00:00:01');
  PERFORM public.loyalty_start_clock(pg_temp.card('wj')); DELETE FROM public.loyalty_pauses WHERE card_id = pg_temp.card('wj');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; UPDATE public.loyalty_off_times SET off_at = now() + interval '1 second' WHERE on_at IS NULL;
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('W-SAME-MOMENT switched', (SELECT count(*) FILTER (WHERE on_at IS NULL) || ' ' || count(*) FILTER (WHERE on_at = off_at AND on_at > now()) FROM public.loyalty_off_times), '0 1');
  PERFORM pg_temp.eq('W-SAME-MOMENT nothing moved', (SELECT ((expires_at AT TIME ZONE 'UTC')::date - (now() AT TIME ZONE 'UTC')::date) || ' days' FROM public.loyalty_rewards WHERE id = v), '10 days');

  -- Checked in while the host was paused: the same answer live, at the door and on the sweep.
  PERFORM pg_temp.brand('wd'); PERFORM pg_temp.live('wd', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('wde', 'wd');
  PERFORM pg_temp.buy('wdo', 'wde', 'wes'); PERFORM pg_temp.buy('wdp', 'wde', 'win'); PERFORM pg_temp.buy('wdq', 'wde', 'una');
  PERFORM public.loyalty_stop_clock(pg_temp.card('wd')); UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '2 hours' WHERE id = pg_temp.card('wd');
  FOREACH v_quiet IN ARRAY ARRAY[1,2,3] LOOP PERFORM pg_temp.come((ARRAY['wdo1','wdp1','wdq1'])[v_quiet], interval '30 minutes'); END LOOP;
  DELETE FROM public.loyalty_queue WHERE subject_id IN (pg_temp.u('wdp1'), pg_temp.u('wdq1')); PERFORM pg_temp.work();
  PERFORM public.loyalty_start_clock(pg_temp.card('wd')); PERFORM pg_temp.door('wd_owner', 'wde', 'wdp1'); PERFORM public.loyalty_sweep(); PERFORM pg_temp.work(); PERFORM pg_temp.door('wd_owner', 'wde', 'wdo1');
  PERFORM pg_temp.eq('W-SAME', pg_temp.has('wd', 'wes') || '/' || pg_temp.has('wd', 'win') || '/' || pg_temp.has('wd', 'una'), '0/0/0');
  PERFORM pg_temp.uncome('wdo1'); PERFORM pg_temp.work(); PERFORM pg_temp.come('wdo1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('W-RUNNING', pg_temp.has('wd', 'wes')::text, '1');

  -- Closed a minute after the first guest walked in, by the same clock however long this file has been running.
  PERFORM pg_temp.brand('we5'); PERFORM pg_temp.live('we5', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('wee', 'we5'); PERFORM pg_temp.buy('weo', 'wee', 'wes'); PERFORM pg_temp.come('weo1', clock_timestamp() - now() + interval '1 minute');
  PERFORM pg_temp.eq('W-WAITS', pg_temp.stage('we5', 'visits', 'close')->'program'->>'stage', 'closing');
  PERFORM pg_temp.care(); PERFORM pg_temp.work(); PERFORM pg_temp.care(); PERFORM pg_temp.care();
  PERFORM pg_temp.eq('W-KEPT', pg_temp.has('we5', 'wes') || (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('we5', 'visits')) || (SELECT count(*) FROM public.loyalty_messages WHERE account_id = pg_temp.u('wes') AND kind = 'closing' AND card_id = pg_temp.card('we5')), '1closing1');
  -- And when whoever walked in has no account, it closes by itself.
  PERFORM pg_temp.brand('wf'); PERFORM pg_temp.live('wf', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('wfe', 'wf'); PERFORM pg_temp.buy('wfo', 'wfe', 'wes'); UPDATE public.orders SET buyer_user_id = NULL WHERE id = pg_temp.u('wfo'); PERFORM pg_temp.come('wfo1', clock_timestamp() - now() + interval '1 minute');
  PERFORM pg_temp.stage('wf', 'visits', 'close'); PERFORM pg_temp.work(); PERFORM pg_temp.care(); PERFORM pg_temp.eq('W-CLOSES', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('wf', 'visits')), 'closed');

  -- A filled round, then an easier deal, then the check-in is undone.
  PERFORM pg_temp.brand('wg'); PERFORM pg_temp.live('wg', pg_temp.draft('visits', 6)); PERFORM pg_temp.event('wge', 'wg'); PERFORM pg_temp.stamps('wg', 'wes', 5); PERFORM pg_temp.buy('wgo', 'wge', 'wes'); PERFORM pg_temp.come('wgo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.save('wg', pg_temp.draft('visits', 5)); PERFORM pg_temp.uncome('wgo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('W-UNDO the round is on its own deal again, and no reward is added', (SELECT string_agg(state || '/' || (promise->>'visitsNeeded'), ' ' ORDER BY state) FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('wg', 'wes')) || '/' || pg_temp.has('wg', 'wes'), 'taken_back/6/5');
  PERFORM pg_temp.save('wg', pg_temp.draft('visits', 9)); PERFORM pg_temp.eq('W-UNDO-HARDER the deal kept is the better one', (SELECT (promise->>'visitsNeeded') || ' then ' || (ahead->0->>'visitsNeeded') FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('wg', 'wes')), '6 then 5');

  -- A guest is collecting. Loyalty being off for everyone does not let the brand go.
  PERFORM pg_temp.brand('wh'); PERFORM pg_temp.live('wh', pg_temp.draft('visits', 6)); PERFORM pg_temp.stamps('wh', 'wes', 1);
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('wh_owner')::text, true), set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('wh_owner'), 'role', 'authenticated')::text, true);
  UPDATE public.brands SET deleted_at = now() WHERE id = pg_temp.u('wh'); PERFORM pg_temp.as_server();
  PERFORM pg_temp.eq('W-BRAND', (SELECT (deleted_at IS NULL)::text FROM public.brands WHERE id = pg_temp.u('wh')) || pg_temp.has('wh', 'wes') || (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('wh', 'visits')), 'true1closing');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
END $t$;

-- ── Holds, what is owed, and what Mingla stopped ────────────────────────────
DO $t$
DECLARE v uuid; r jsonb; t text;
BEGIN
  -- The check-in behind a reward is undone while someone is using it. However
  -- the hold ends, the reward goes back into its round.
  PERFORM pg_temp.person('yan');
  FOREACH t IN ARRAY ARRAY['ya','yb','yc'] LOOP
    PERFORM pg_temp.brand(t); PERFORM pg_temp.live(t, pg_temp.draft('visits', 3)); PERFORM pg_temp.event(t || 'e', t); PERFORM pg_temp.stamps(t, 'yan', 2); PERFORM pg_temp.buy(t || 'o', t || 'e', 'yan'); PERFORM pg_temp.come(t || 'o1'); PERFORM pg_temp.work(); v := pg_temp.reward(t, 'yan');
    IF t <> 'yc' THEN PERFORM pg_temp.as_a('yan', format('public.loyalty_reward_use(%L)', v)); ELSE PERFORM pg_temp.give('yc_owner', 'yce', v); END IF;
    PERFORM pg_temp.uncome(t || 'o1'); PERFORM pg_temp.work();
    IF t = 'ya' THEN UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE id = v; PERFORM pg_temp.care();
    ELSIF t = 'yb' THEN PERFORM pg_temp.buy('ybp', 'ybe', 'yan'); PERFORM pg_temp.give('yb_owner', 'ybe', v, 'cant', 'Bar closed');
    ELSE PERFORM pg_temp.as_a('yan', format('public.loyalty_reward_missing(%L)', v)); PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''uphold_missing'', ''Checked'', %L, %L)', pg_temp.u('yc'), jsonb_build_object('rewardId', v))); END IF;
    PERFORM pg_temp.eq('Y-HOLD ' || CASE t WHEN 'ya' THEN 'ran out' WHEN 'yb' THEN 'refused' ELSE 'put back' END, (SELECT state FROM public.loyalty_rewards WHERE id = v) || pg_temp.has(t, 'yan')
      || (SELECT count(*) FROM public.loyalty_messages WHERE card_id = pg_temp.card(t) AND kind = 'cant_give'), 'taken_back20');
  END LOOP;
  -- One whose check-in still stands comes back, and says so.
  PERFORM pg_temp.come('ybo1'); PERFORM pg_temp.work(); SELECT id INTO v FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('yb', 'yan') AND state = 'ready'; PERFORM pg_temp.as_a('yan', format('public.loyalty_reward_use(%L)', v)); PERFORM pg_temp.give('yb_owner', 'ybe', v, 'cant', 'Bar closed');
  PERFORM pg_temp.eq('Y-BACK', (SELECT state FROM public.loyalty_rewards WHERE id = v) || (SELECT count(*) FROM public.loyalty_messages WHERE card_id = pg_temp.card('yb') AND kind = 'cant_give'), 'ready1');

  -- Points on hold are owed once, and not at all once the program is over.
  PERFORM pg_temp.brand('yd'); PERFORM pg_temp.live('yd', pg_temp.draft('points', NULL, 100)); PERFORM pg_temp.event('yde', 'yd', interval '1 hour', 10000); PERFORM pg_temp.buy('ydo', 'yde', 'yan', 1, 10000); PERFORM pg_temp.come('ydo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('Y-OWED', (SELECT (j->>'rewardsOwed') || '/' || (j->>'owedWorthMinor') FROM public.loyalty_host_program(pg_temp.prog('yd', 'points')) j), '1/1400');
  PERFORM pg_temp.as_a('yan', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('yd', 'points'), (SELECT x.rewards->0->>'key' FROM public.loyalty_program_versions x WHERE x.program_id = pg_temp.prog('yd', 'points') LIMIT 1)));
  PERFORM pg_temp.eq('Y-OWED-HELD', (SELECT (j->>'rewardsOwed') || '/' || (j->>'owedWorthMinor') FROM public.loyalty_host_program(pg_temp.prog('yd', 'points')) j), '1/1400');
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE holder_id = pg_temp.holder('yd', 'yan'); PERFORM pg_temp.stage('yd', 'points', 'close');
  PERFORM pg_temp.eq('Y-OWED-CLOSING', public.loyalty_host_program(pg_temp.prog('yd', 'points'))->>'rewardsOwed', '1');
  UPDATE public.loyalty_programs SET last_earn_at = now() - interval '91 days', last_use_at = now() - interval '1 day', halfway_checked_at = now() WHERE id = pg_temp.prog('yd', 'points');
  PERFORM pg_temp.eq('Y-OWED-OVER', public.loyalty_host_program(pg_temp.prog('yd', 'points'))->>'rewardsOwed', '0');

  -- The host had stopped one, was closing another, and ran a third. Mingla
  -- stops them all, then lets them go on: each is where it was.
  PERFORM pg_temp.brand('ye5'); PERFORM pg_temp.live('ye5', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('ye5', pg_temp.draft('points', NULL, 280)); PERFORM pg_temp.stage('ye5', 'visits', 'stop');
  PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''stop_new_people'', ''Look into it'', %L)', pg_temp.u('ye5')));
  PERFORM pg_temp.eq('Y-ALL-STOPPED', (SELECT string_agg(stage || '/' || stopped_by, ' ' ORDER BY kind DESC) FROM public.loyalty_programs WHERE card_id = pg_temp.card('ye5')), 'stopped/mingla stopped/mingla');
  PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''stop_new_people'', ''Again'', %L)', pg_temp.u('ye5'))); PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''resume'', ''Fine'', %L)', pg_temp.u('ye5')));
  PERFORM pg_temp.eq('Y-EACH-AS-IT-WAS', (SELECT string_agg(stage || '/' || COALESCE(stopped_by, '-'), ' ' ORDER BY kind DESC) FROM public.loyalty_programs WHERE card_id = pg_temp.card('ye5')), 'stopped/host live/-');
  PERFORM pg_temp.eq('Y-HOST-RESUMES', pg_temp.stage('ye5', 'visits', 'resume')->>'ok', 'true');
  -- Closing from live, stopped by Mingla meanwhile: calling the closing off does not let new people in.
  PERFORM pg_temp.stamps('ye5', 'yan', 1); PERFORM pg_temp.stage('ye5', 'visits', 'close'); PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''stop_new_people'', ''Look into it'', %L)', pg_temp.u('ye5'))); PERFORM pg_temp.stage('ye5', 'visits', 'cancel_close');
  PERFORM pg_temp.eq('Y-CANCELLED', (SELECT stage || '/' || stopped_by || (new_people_until IS NOT NULL) FROM public.loyalty_programs WHERE id = pg_temp.prog('ye5', 'visits')), 'stopped/minglatrue');
  PERFORM pg_temp.stage('ye5', 'visits', 'close'); PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''resume'', ''Fine'', %L)', pg_temp.u('ye5'))); PERFORM pg_temp.eq('Y-STILL-CLOSING', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('ye5', 'visits')), 'closing');
  PERFORM pg_temp.stage('ye5', 'visits', 'cancel_close'); PERFORM pg_temp.eq('Y-LIVE-AGAIN', (SELECT stage || COALESCE(stopped_by, '-') FROM public.loyalty_programs WHERE id = pg_temp.prog('ye5', 'visits')), 'live-');
END $t$;

-- ── The spend the sums use ──────────────────────────────────────────────────
DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.brand('s'); PERFORM pg_temp.event('se', 's', interval '1 hour', 1000); PERFORM pg_temp.buy('so', 'se', 'sol', 25, 1000);
  r := pg_temp.as_a('s_owner', format('public.loyalty_quote(%L, %L)', pg_temp.u('s'), jsonb_build_array(pg_temp.draft('visits', 6, NULL, '{"usualSpendMinor":60000}'))))->'quote';
  PERFORM pg_temp.eq('T-FEW typed, while few have come', r->>'usualSpendFrom' || (r->>'usualSpendMinor'), 'typed60000');
  FOR i IN 1..25 LOOP PERFORM pg_temp.come('so' || i); END LOOP;
  r := pg_temp.as_a('s_owner', format('public.loyalty_quote(%L, %L)', pg_temp.u('s'), jsonb_build_array(pg_temp.draft('visits', 6, NULL, '{"usualSpendMinor":60000}'))));
  PERFORM pg_temp.eq('T-TYPED the real one, and it says so', r->'quote'->>'usualSpendFrom' || (r->'quote'->>'usualSpendMinor'), 'orders1000');
  PERFORM pg_temp.eq('T-FREE', pg_temp.save('s', pg_temp.draft('visits', 6, NULL, '{"freeEvents":true}'))->>'code', 'not_free');
  PERFORM pg_temp.brand('f'); PERFORM pg_temp.event('fe', 'f', interval '1 hour', 0); PERFORM pg_temp.buy('fo', 'fe', 'sol', 25, 0); FOR i IN 1..25 LOOP PERFORM pg_temp.come('fo' || i); END LOOP;
  PERFORM pg_temp.eq('T-REALLY-FREE', pg_temp.save('f', pg_temp.draft('visits', 6, NULL, '{"freeEvents":true}'))->>'ok', 'true');
  -- A draft that waited while people started coming.
  PERFORM pg_temp.brand('w'); PERFORM pg_temp.save('w', pg_temp.draft('visits', 6, NULL, '{"usualSpendMinor":60000}')); PERFORM pg_temp.event('we', 'w', interval '1 hour', 1000); PERFORM pg_temp.buy('wo', 'we', 'sol', 25, 1000);
  FOR i IN 1..25 LOOP PERFORM pg_temp.come('wo' || i); END LOOP;
  PERFORM pg_temp.eq('T-DRAFT', pg_temp.stage('w', 'visits', 'start', NULL)->>'ok', 'true');
  PERFORM pg_temp.eq('T-DRAFT-SPEND', (SELECT v.usual_spend_minor::text FROM public.loyalty_programs p JOIN public.loyalty_program_versions v ON v.id = p.live_version_id WHERE p.id = pg_temp.prog('w', 'visits')), '1000');
END $t$;

-- ── Check-ins that changed ──────────────────────────────────────────────────
DO $t$
DECLARE v uuid := gen_random_uuid(); v_n integer; v_day date;
BEGIN
  PERFORM pg_temp.brand('m'); PERFORM pg_temp.live('m', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('m', pg_temp.draft('points', NULL, 280));
  -- Scanned by mistake two days early, undone, then scanned on the night it moved to.
  PERFORM pg_temp.event('m1', 'm', interval '2 days'); PERFORM pg_temp.event('m2', 'm', interval '2 days'); PERFORM pg_temp.person('mia'); PERFORM pg_temp.buy('mo', 'm1', 'mia'); PERFORM pg_temp.buy('mp', 'm2', 'mia');
  PERFORM pg_temp.come('mo1', interval '2 days'); PERFORM pg_temp.come('mp1', interval '2 days'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('M-ONE', pg_temp.has('m', 'mia') || '/' || pg_temp.has('m', 'mia', 'points'), '1/40');
  PERFORM pg_temp.uncome('mo1'); PERFORM pg_temp.work(); PERFORM pg_temp.at('m1', now() - interval '1 hour', now() + interval '3 hours'); PERFORM pg_temp.come('mo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-MOVED two nights, two stamps', pg_temp.has('m', 'mia') || '/' || pg_temp.has('m', 'mia', 'points'), '2/40');
  -- The same, before anyone looked in between.
  PERFORM pg_temp.uncome('mp1'); PERFORM pg_temp.at('m2', now() - interval '1 hour', now() + interval '3 hours'); PERFORM pg_temp.come('mp1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-BOTH now one night', pg_temp.has('m', 'mia') || '/' || pg_temp.has('m', 'mia', 'points'), '1/40');

  -- Undone, passed on and checked in again before anyone looked.
  PERFORM pg_temp.person('max'); PERFORM pg_temp.person('may'); PERFORM pg_temp.buy('mq', 'm1', 'max'); PERFORM pg_temp.come('mq1', interval '10 minutes'); PERFORM pg_temp.work();
  PERFORM pg_temp.uncome('mq1'); UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('may') WHERE id = pg_temp.u('mq1'); PERFORM pg_temp.come('mq1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-PASSED-ON', pg_temp.has('m', 'max') || '/' || pg_temp.has('m', 'max', 'points') || ' ' || pg_temp.has('m', 'may') || '/' || pg_temp.has('m', 'may', 'points'), '0/0 1/20');
  -- Checked in, then passed on, before anyone looked: whoever came keeps it.
  PERFORM pg_temp.person('mel'); PERFORM pg_temp.person('moe'); PERFORM pg_temp.buy('mr', 'm1', 'mel'); PERFORM pg_temp.come('mr1');
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('moe') WHERE id = pg_temp.u('mr1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-HOLDER', pg_temp.has('m', 'mel') || ' ' || pg_temp.has('m', 'moe'), '1 0');

  -- A dispute lost while loyalty was off for everyone.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  INSERT INTO public.stripe_disputes(id, stripe_dispute_id, stripe_charge_id, stripe_account_id, order_id, amount, currency, status, reason, raw_event, created_at, updated_at)
  VALUES (v, 'loy-dispute', 'loy-charge', 'loy-account', pg_temp.u('mr'), 2000, 'usd', 'lost', 'other', '{}', now() - interval '200 days', now() - interval '199 days');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('M-KEPT', pg_temp.has('m', 'mel', 'points')::text, '20');
  PERFORM pg_temp.ok('M-NIGHT says so', public.loyalty_nightly_check() ? 'refund_not_taken_back');
  PERFORM pg_temp.care(); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-DISPUTE', pg_temp.has('m', 'mel', 'points') || (public.loyalty_nightly_check() ? 'refund_not_taken_back')::text, '0false');
  PERFORM pg_temp.eq('M-SWEEP-ONCE', (public.loyalty_sweep() + public.loyalty_sweep(pg_temp.u('m')))::text, '0');
END $t$;

-- ── Switched off, reported twice, put off, by hand ──────────────────────────
DO $t$
DECLARE v uuid; r jsonb; v_req uuid; v_first timestamptz;
BEGIN
  PERFORM pg_temp.brand('o'); PERFORM pg_temp.event('oe', 'o'); PERFORM pg_temp.live('o', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('oma'); PERFORM pg_temp.stamps('o', 'oma', 6, 2); v := pg_temp.reward('o', 'oma');
  PERFORM pg_temp.buy('oq', 'oe', 'oma');
  -- "I didn't get it", put right, given again, and missing again.
  PERFORM pg_temp.give('o_owner', 'oe', v);
  PERFORM pg_temp.eq('O-MISSING', pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', v))->>'ok', 'true');
  PERFORM pg_temp.as_a('boss', format('public.loyalty_admin(''uphold_missing'', ''Checked'', %L, %L)', pg_temp.u('o'), jsonb_build_object('rewardId', v)));
  PERFORM pg_temp.eq('O-BACK', (SELECT state FROM public.loyalty_rewards WHERE id = v), 'ready');
  PERFORM pg_temp.give('o_owner', 'oe', v); UPDATE public.loyalty_rewards SET used_at = now() - interval '5 seconds' WHERE id = v;
  PERFORM pg_temp.eq('O-AGAIN', pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', v))->>'ok', 'true');
  PERFORM pg_temp.eq('O-ALERTS', (SELECT count(*)::text FROM public.loyalty_alerts WHERE kind = 'missing_reward' AND brand_id = pg_temp.u('o')), '2');
  PERFORM pg_temp.give('o_owner', 'oe', v, 'undo');

  -- Can't give, twenty times: 30 days more, once.
  SELECT first_ends_at INTO v_first FROM public.loyalty_rewards WHERE id = v;
  UPDATE public.loyalty_rewards SET expires_at = first_ends_at WHERE id = v;
  FOR i IN 1..20 LOOP PERFORM pg_temp.as_a('oma', format('public.loyalty_reward_use(%L)', v)); PERFORM pg_temp.give('o_owner', 'oe', v, 'cant', 'No'); END LOOP;
  PERFORM pg_temp.ok('O-CANT-CAP', (SELECT expires_at = v_first + interval '30 days' FROM public.loyalty_rewards WHERE id = v));
  UPDATE public.loyalty_rewards SET first_ends_at = now() - interval '40 days', expires_at = now() + interval '1 day' WHERE id = v; PERFORM pg_temp.as_a('oma', format('public.loyalty_reward_use(%L)', v)); PERFORM pg_temp.give('o_owner', 'oe', v, 'cant', 'No');
  PERFORM pg_temp.ok('O-CANT-LATE thirty days from now', (SELECT expires_at = now() + interval '30 days' FROM public.loyalty_rewards WHERE id = v));
  UPDATE public.loyalty_programs SET stage = 'live', stopped_by = NULL, new_people_until = NULL WHERE id = pg_temp.prog('o', 'visits');

  -- By hand: never ahead, 90 days back, and not before the program.
  PERFORM pg_temp.eq('O-1999', pg_temp.hand('o', 'oma', '1999-01-01'), 'too_late');
  PERFORM pg_temp.eq('O-AHEAD', pg_temp.hand('o', 'oma', current_date + 1), 'bad_request');
  PERFORM pg_temp.eq('O-BEFORE', pg_temp.hand('o', 'oma', current_date - 41), 'before_start');
  PERFORM pg_temp.eq('O-FIRST-DAY', pg_temp.hand('o', 'oma', current_date - 40), 'true');
  UPDATE public.loyalty_programs SET started_at = now() - interval '200 days' WHERE id = pg_temp.prog('o', 'visits');
  PERFORM pg_temp.eq('O-90', pg_temp.hand('o', 'oma', current_date - 91) || pg_temp.hand('o', 'oma', current_date - 90), 'too_latetrue');

  -- A ticket for a date still to come is nobody who came.
  INSERT INTO k VALUES ('oe:next', gen_random_uuid());
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master, occurrence_key) VALUES (pg_temp.u('oe:next'), pg_temp.u('oe'), now() + interval '6 days', now() + interval '6 days 4 hours', 'UTC', false, 'two');
  PERFORM pg_temp.at('oe', now() - interval '6 hours', now() - interval '2 hours');
  PERFORM pg_temp.person('ovi'); PERFORM pg_temp.buy('ov', 'oe', 'ovi'); UPDATE public.orders SET event_date_id = pg_temp.u('oe:next') WHERE id = pg_temp.u('ov');
  PERFORM pg_temp.person('oli'); PERFORM pg_temp.buy('ol', 'oe', 'oli'); UPDATE public.orders SET event_date_id = pg_temp.u('oe:date') WHERE id = pg_temp.u('ol');
  r := pg_temp.as_a('o_owner', format('public.loyalty_attendance(%L, ARRAY[%L, %L])', pg_temp.u('oe'), 'ticket:' || pg_temp.u('ov1'), 'ticket:' || pg_temp.u('ol1')))->'attendance';
  PERFORM pg_temp.eq('O-DATES', (r->>'added') || pg_temp.has('o', 'ovi') || pg_temp.has('o', 'oli') || (SELECT string_agg(x->>'canStamp', '' ORDER BY x->>'ref' = 'ticket:' || pg_temp.u('ov1'), x->>'ref' = 'ticket:' || pg_temp.u('ol1')) FROM jsonb_array_elements(r->'guests') x), '101truefalsefalse');

  -- Off means off.
  PERFORM pg_temp.as_a('oma', format('public.loyalty_request(''ask'', %L, %L, ''I was there'')', pg_temp.card('o'), current_date - 20)); SELECT id INTO v_req FROM public.loyalty_requests WHERE card_id = pg_temp.card('o');
  PERFORM pg_temp.give('o_owner', 'oe', v);
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('O-OFF', pg_temp.as_a('o_owner', format('public.loyalty_request(''list'', p_brand_id => %L)', pg_temp.u('o')))->>'code' || (pg_temp.as_a('o_owner', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')', v_req))->>'code')
    || (pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', v))->>'code'), 'offoffnot_available');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';

  -- Partners look; only admins change.
  PERFORM pg_temp.person('partner'); INSERT INTO public.admin_users(email, role, status) SELECT email, 'partner', 'active' FROM auth.users WHERE id = pg_temp.u('partner');
  PERFORM pg_temp.eq('O-PARTNER', pg_temp.as_a('partner', format('public.loyalty_admin(''switch'', ''Try'', %L, ''{"phase":"dark"}'')', pg_temp.u('o')))->>'code' || (pg_temp.as_a('partner', format('public.loyalty_admin(''look_up'', ''Look'', %L)', pg_temp.u('o')))->>'ok')
    || (SELECT phase FROM public.program_brand_rollouts WHERE brand_id = pg_temp.u('o') AND program = 'loyalty'), 'not_allowedtruepilot');
  -- An event page names the reward on the guest's own deal, not today's.
  PERFORM pg_temp.brand('ot'); PERFORM pg_temp.live('ot', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('old'); PERFORM pg_temp.stamps('ot', 'old', 3); PERFORM pg_temp.person('newer');
  r := pg_temp.save('ot', pg_temp.draft('visits', 6, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free coffee","worthMinor":500,"price":null}]}'));
  PERFORM pg_temp.eq('M-OWN-DEAL', (SELECT (o->'programs'->0->'rewards'->0->>'title') || '/' || (o->'mine'->>'rewardTitle') || '/' || (o->'mine'->>'line') FROM (SELECT pg_temp.as_a('old', format('public.loyalty_offer(%L)', pg_temp.u('ot')))->'offer' AS o) q),
    'A free coffee/A free cocktail/3 of 6 visits');
  PERFORM pg_temp.ok('M-NOBODY without a card there is nothing', pg_temp.as_a('newer', format('public.loyalty_offer(%L)', pg_temp.u('ot')))->'offer'->'mine' = 'null');
  PERFORM pg_temp.brand('op'); PERFORM pg_temp.live('op', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free bottle","worthMinor":2000,"price":900},{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":150}]}'));
  PERFORM public.loyalty_open_visit((public.loyalty_hold_card(pg_temp.card('op'), pg_temp.u('old'))).id, pg_temp.prog('op', 'points'), current_date - 5);
  PERFORM pg_temp.eq('M-NEAREST points name the cheapest, like the number', (SELECT (o->>'rewardTitle') || (o->>'need') FROM (SELECT pg_temp.as_a('old', format('public.loyalty_offer(%L)', pg_temp.u('op')))->'offer'->'mine' AS o) q), 'A free soda150');
  -- Mingla finds a guest by name, on that brand's card only.
  PERFORM pg_temp.brand('fnd'); PERFORM pg_temp.live('fnd', pg_temp.draft('visits', 6)); PERFORM pg_temp.brand('fnd2'); PERFORM pg_temp.live('fnd2', pg_temp.draft('visits', 6));
  FOR i IN 1..22 LOOP PERFORM pg_temp.person('fndg' || i, 'Guest Findme' || i); PERFORM pg_temp.stamps('fnd', 'fndg' || i, 2, i); END LOOP;
  PERFORM pg_temp.person('fndx', 'Percy Findme%x'); PERFORM pg_temp.stamps('fnd', 'fndx', 1, 40);
  PERFORM pg_temp.person('fndo', 'Other Findme'); PERFORM pg_temp.stamps('fnd2', 'fndo', 1);
  r := pg_temp.find('partner', 'fnd', 'findme');
  PERFORM pg_temp.eq('N-TWENTY latest first, a partner may look', jsonb_array_length(r->'people') || (r->'people'->0->>'name') || (r->'people'->0->>'visits') || (r->'people'->0->>'lastVisitOn'), '20Guest Findme12' || (current_date - 1));
  PERFORM pg_temp.eq('N-ONLY four facts', (SELECT string_agg(k, ' ' ORDER BY k) FROM jsonb_object_keys(r->'people'->0) k), 'holderId lastVisitOn name visits');
  PERFORM pg_temp.eq('N-SIGNS are letters like any other', (SELECT string_agg(x->>'name', ',') FROM jsonb_array_elements(pg_temp.find('partner', 'fnd', 'me%')->'people') x), 'Percy Findme%x');
  PERFORM pg_temp.eq('N-ELSEWHERE another brand''s guest stays theirs', pg_temp.find('partner', 'fnd', 'other')->>'people', '[]');
  PERFORM pg_temp.eq('N-SHORT', (pg_temp.find('partner', 'fnd', ' f ')->>'code') || (pg_temp.find('partner', 'fnd', '')->>'code'), 'bad_requestbad_request');
  PERFORM pg_temp.eq('N-WHY needs a reason, and Mingla', (pg_temp.find('partner', 'fnd', 'findme', ' ')->>'code') || (pg_temp.find('fnd_owner', 'fnd', 'findme')->>'code'), 'no_reasonnot_allowed');
  PERFORM pg_temp.eq('N-RECORD', (SELECT count(*)::text FROM public.admin_audit_log WHERE action = 'loyalty.look_up' AND target_id = pg_temp.u('fnd')::text AND reason = 'Guest wrote in'), '3');
  -- Names of one thing and of several.
  PERFORM pg_temp.eq('O-WORDS', public.loyalty_mid('Two free drinks') || '/' || public.loyalty_mid('A free cocktail') || '/' || public.loyalty_mid('VIP entry') || '/' || public.loyalty_mid('Onesie'), 'two free drinks/a free cocktail/VIP entry/Onesie');
END $t$;

-- ── A head start is asked for, then given in batches ────────────────────────
DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.brand('j'); PERFORM pg_temp.event('je', 'j', interval '10 days');
  FOR i IN 1..60 LOOP PERFORM pg_temp.person('j' || i); PERFORM pg_temp.buy('jo' || i || '_', 'je', 'j' || i); PERFORM pg_temp.come('jo' || i || '_1', interval '10 days'); END LOOP;
  PERFORM pg_temp.save('j', pg_temp.draft('visits', 6)); PERFORM pg_temp.stage('j', 'visits', 'start');
  r := pg_temp.stage('j', 'visits', 'head_start');
  PERFORM pg_temp.ok('J-ASKED answers at once, gives nothing yet', r->'preview'->>'headStartPeople' = '60' AND NOT EXISTS (SELECT 1 FROM public.loyalty_holders WHERE card_id = pg_temp.card('j')));
  PERFORM pg_temp.eq('J-TWICE', pg_temp.stage('j', 'visits', 'head_start')->'preview'->>'headStartPeople', '60');
  r := public.loyalty_head_starts(); PERFORM pg_temp.eq('J-BATCH', r->>'given' || (r->>'more'), '25true');
  r := pg_temp.as_a('j_owner', format('public.loyalty_host_card(%L)', pg_temp.u('j')))->'card';
  PERFORM pg_temp.eq('J-SHOWN', (r->'headStart'->>'given') || ' of ' || (r->'headStart'->>'people') || (r->'headStart'->>'done') || (r->>'headStartPeople'), '25 of 60false0');
  PERFORM pg_temp.stage('j', 'visits', 'stop'); PERFORM pg_temp.eq('J-WAITS while stopped', public.loyalty_head_starts()->>'given', '0');
  PERFORM pg_temp.stage('j', 'visits', 'resume'); PERFORM pg_temp.head_starts(); PERFORM pg_temp.head_starts();
  PERFORM pg_temp.eq('J-ALL one each', (SELECT count(*) || '/' || max(b.amount) FROM public.loyalty_balances b JOIN public.loyalty_holders h ON h.id = b.holder_id WHERE h.card_id = pg_temp.card('j')), '60/1');
  r := pg_temp.as_a('j_owner', format('public.loyalty_host_card(%L)', pg_temp.u('j')))->'card';
  PERFORM pg_temp.eq('J-DONE', (r->'headStart'->>'given') || (r->'headStart'->>'done') || (r->>'headStartPeople'), '60true0');
END $t$;

-- ── Taking turns ────────────────────────────────────────────────────────────
CREATE TEMP SEQUENCE tries;
GRANT USAGE ON SEQUENCE tries TO authenticated;
-- The price of the first reward on someone's points card today.
CREATE FUNCTION pg_temp.price(p_brand text, p_person text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.as_a(p_person, format('public.loyalty_card(%L)', pg_temp.card(p_brand)))->'card'->'pointsChoices'->0->>'price' $f$;
CREATE FUNCTION pg_temp.jam() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN PERFORM nextval('tries'); PERFORM pg_sleep(current_setting('loy.jam')::numeric); IF current_setting('loy.fail') = 'yes' THEN RAISE lock_not_available; END IF; RETURN NEW; END $f$;
DO $t$
DECLARE v_def text; v_from timestamptz; v_ms numeric; r jsonb; v_was bigint;
  v_code text; x record;
BEGIN
  -- The database picked us to give way, twice.
  v_def := pg_get_functiondef('public.loyalty_reward_missing_once(uuid)'::regprocedure);
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.loyalty_reward_missing_once(p_reward_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $x$
    BEGIN IF nextval('pg_temp.tries') % 3 <> 0 THEN RAISE deadlock_detected; END IF; RETURN '{"ok":true}'; END $x$ $q$;
  PERFORM pg_temp.eq('B-RETRY', pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', pg_temp.u('o')))->>'ok', 'true');
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.loyalty_reward_missing_once(p_reward_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $x$
    BEGIN PERFORM nextval('pg_temp.tries'); RAISE lock_not_available; END $x$ $q$;
  v_was := nextval('tries'); r := pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', pg_temp.u('o')));
  PERFORM pg_temp.eq('B-BUSY after three goes, in plain words', (r->>'code') || (nextval('tries') - v_was - 1) || (r->>'message'), 'busy3Something else was saving. Try again.');
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.loyalty_reward_missing_once(p_reward_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $x$
    BEGIN PERFORM nextval('pg_temp.tries'); RAISE EXCEPTION 'busy' USING ERRCODE = 'PT409'; END $x$ $q$;
  v_was := nextval('tries'); r := pg_temp.as_a('oma', format('public.loyalty_reward_missing(%L)', pg_temp.u('o')));
  PERFORM pg_temp.eq('B-PT409 a clash the database names its own way', (r->>'code') || (nextval('tries') - v_was - 1), 'busy3');
  EXECUTE v_def;
  -- Any handler that knows one way of saying "someone else was saving" knows all four.
  PERFORM pg_temp.eq('B-ALL-FOUR', (SELECT string_agg(DISTINCT p.proname, ' ') FROM pg_proc p CROSS JOIN LATERAL regexp_matches(p.prosrc, '\mWHEN\s+((?:(?!\mTHEN\M).)*?)\s+THEN\M', 'g') m
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^(my_)?loyalty_' AND m[1] ~ 'deadlock_detected|lock_not_available|serialization_failure|PT409|40001|40P01|55P03'
        AND NOT (m[1] ~ 'deadlock_detected|40P01' AND m[1] ~ 'lock_not_available|55P03' AND m[1] ~ 'serialization_failure|40001' AND m[1] ~ 'PT409')), NULL);
  PERFORM pg_temp.eq('B-HANDLERS all seventeen of them', (SELECT count(*)::text FROM pg_proc p CROSS JOIN LATERAL regexp_matches(p.prosrc, 'SQLSTATE ''PT409''', 'g') m WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^loyalty_'), '17');
  PERFORM pg_temp.eq('B-EVERY call that changes something takes another go', (SELECT string_agg(p.proname, ' ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^loyalty_.*_once$'
      AND EXISTS (SELECT 1 FROM pg_proc w WHERE w.pronamespace = p.pronamespace AND w.proname || '_once' = p.proname AND w.prosrc LIKE '%deadlock_detected OR lock_not_available%' AND has_function_privilege('authenticated', w.oid, 'EXECUTE'))
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')),
    'loyalty_admin_once loyalty_attendance_once loyalty_door_card_once loyalty_entry_by_hand_once loyalty_program_save_once loyalty_program_stage_once loyalty_request_once loyalty_reward_give_once loyalty_reward_missing_once loyalty_reward_use_once');

  -- The last step of a round: someone else saving is for the next round, and nobody is told. Anything else is told.
  v_def := pg_get_functiondef('public.loyalty_nightly()'::regprocedure);
  FOREACH v_code IN ARRAY ARRAY['55P03', '40P01', '40001', 'PT409', '22012'] LOOP
    DELETE FROM public.loyalty_alerts WHERE kind = 'nightly_failed';
    EXECUTE format('CREATE OR REPLACE FUNCTION public.loyalty_nightly() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO %L AS $x$ BEGIN RAISE EXCEPTION %L USING ERRCODE = %L; END $x$', '', 'night', v_code);
    r := public.loyalty_care();
    PERFORM pg_temp.eq('B-NIGHT ' || v_code, (r->>'failed') || (SELECT count(*) FROM public.loyalty_alerts WHERE kind = 'nightly_failed'), CASE v_code WHEN '22012' THEN '11' ELSE '10' END);
  END LOOP;
  -- Busy every round: quiet for a day and two hours since it was last done, then told once, however many rounds follow.
  EXECUTE format('CREATE OR REPLACE FUNCTION public.loyalty_nightly() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO %L AS $x$ BEGIN RAISE EXCEPTION %L USING ERRCODE = %L; END $x$', '', 'night', '40P01');
  UPDATE public.loyalty_cards SET created_at = now() - interval '90 days' WHERE true;
  FOR x IN SELECT * FROM (VALUES
      ('done 25 hours ago', interval '25 hours', NULL::interval, 0), ('done 27 hours ago', '27 hours', NULL, 1), ('never done', NULL, NULL, 1),
      ('switched back on an hour ago', '9 days', interval '1 hour', 0), ('switched back on 27 hours ago', '9 days', '27 hours', 1)) q(label, done, turned_on, want) LOOP
    DELETE FROM public.loyalty_alerts WHERE kind = 'nightly_failed'; DELETE FROM public.loyalty_job_runs WHERE true; DELETE FROM public.loyalty_off_times WHERE true;
    INSERT INTO public.loyalty_job_runs(job, day, ran_at) SELECT 'nightly', (now() - x.done)::date, now() - x.done WHERE x.done IS NOT NULL;
    INSERT INTO public.loyalty_off_times(off_at, on_at) SELECT now() - interval '8 days', now() - x.turned_on WHERE x.turned_on IS NOT NULL;
    FOR i IN 1..3 LOOP PERFORM public.loyalty_care(); PERFORM public.loyalty_alerts_next(); END LOOP;
    PERFORM pg_temp.eq('B-OVERDUE ' || x.label, (SELECT count(*)::text FROM public.loyalty_alerts WHERE kind = 'nightly_failed'), x.want::text);
  END LOOP;
  -- A day later it is still the same one.
  UPDATE public.loyalty_alerts SET created_at = now() - interval '24 hours', about = 'overdue:' || (current_date - 1), sent_at = now() WHERE kind = 'nightly_failed';
  PERFORM public.loyalty_care(); PERFORM public.loyalty_alerts_next();
  PERFORM pg_temp.eq('B-OVERDUE once, not once a day', (SELECT count(*)::text FROM public.loyalty_alerts WHERE kind = 'nightly_failed'), '1');
  -- Off for all of Mingla: nothing is due.
  DELETE FROM public.loyalty_alerts WHERE kind = 'nightly_failed'; UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; PERFORM public.loyalty_alerts_next();
  PERFORM pg_temp.eq('B-OVERDUE nothing is due while loyalty is off', (SELECT count(*)::text FROM public.loyalty_alerts WHERE kind = 'nightly_failed'), '0');
  -- Late, but this round does it: nobody is told.
  EXECUTE v_def; UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  DELETE FROM public.loyalty_off_times WHERE true; DELETE FROM public.loyalty_job_runs WHERE true; PERFORM public.loyalty_care(); PERFORM public.loyalty_alerts_next();
  PERFORM pg_temp.eq('B-OVERDUE done late is done', (SELECT count(*)::text FROM public.loyalty_alerts WHERE kind = 'nightly_failed'), '0');
  DELETE FROM public.loyalty_job_runs WHERE job = 'nightly' AND day = current_date;
  PERFORM pg_temp.ok('B-NIGHT the next round does it', jsonb_typeof(public.loyalty_care()->'nightly') = 'object');

  -- Everyone takes turns in one order: a guest's account, then the guest, as deleting an account does; and
  -- the switch takes the cards' rounds before the cards, as the daily look does.
  PERFORM pg_temp.eq('Q-ORDER', (SELECT string_agg(p.proname, ' ' ORDER BY p.proname) FROM pg_proc p
      CROSS JOIN LATERAL (SELECT z.t, min(z.n) FILTER (WHERE z.t LIKE '%loyalty_lock_account(%') OVER () AS account, z.n FROM regexp_split_to_table(p.prosrc, ';') WITH ORDINALITY z(t, n)) q
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'loyalty\_%' AND q.t ~ 'loyalty_holders[^;]*FOR UPDATE' AND q.t !~ 'FOR KEY SHARE OF u FOR UPDATE' AND COALESCE(q.account > q.n, true)), NULL);
  PERFORM pg_temp.ok('Q-ORDER the switch: rounds, every card, every account, then the dates', (SELECT strpos(prosrc, 'public.loyalty_card_rounds ORDER BY card_id FOR UPDATE') BETWEEN 1 AND strpos(prosrc, 'loyalty_lock_card(')
    AND strpos(prosrc, 'loyalty_lock_card(') < strpos(prosrc, 'ORDER BY u.id FOR KEY SHARE') AND strpos(prosrc, 'ORDER BY u.id FOR KEY SHARE') BETWEEN 1 AND strpos(prosrc, 'loyalty_move_dates(')
    AND prosrc LIKE '%WHEN lock_not_available OR deadlock_detected%RAISE%loyalty_refusal_words(''busy'')%' FROM pg_proc WHERE proname = 'loyalty_flag_moved'));
  PERFORM pg_temp.ok('Q-ORDER the queue: a card at a time, by id, held before its guests', (SELECT strpos(prosrc, 'GROUP BY c.id ORDER BY c.id') BETWEEN 1 AND strpos(prosrc, 'loyalty_cards WHERE id = x.card_id FOR NO KEY UPDATE')
    AND strpos(prosrc, 'loyalty_cards WHERE id = x.card_id FOR NO KEY UPDATE') < strpos(prosrc, 'loyalty_work_note(') FROM pg_proc WHERE proname = 'loyalty_run_queue'));
  PERFORM pg_temp.ok('Q-ORDER a note: the account before the note', (SELECT strpos(prosrc, 'loyalty_lock_account(') BETWEEN 1 AND strpos(prosrc, 'FOR UPDATE SKIP LOCKED') FROM pg_proc WHERE proname = 'loyalty_work_note'));
  -- An account that is gone by now is told nothing, and nothing fails.
  PERFORM pg_temp.brand('qgone'); PERFORM pg_temp.live('qgone', pg_temp.draft('visits', 3));
  PERFORM public.loyalty_say(gen_random_uuid(), pg_temp.card('qgone'), 'paused', 'gone', 'Your card is paused', 'Paused for now.', 'One of your loyalty cards is paused.');
  PERFORM pg_temp.eq('Q-GONE', (SELECT count(*)::text FROM public.loyalty_messages WHERE card_id = pg_temp.card('qgone') AND about = 'gone'), '0');

  -- A price that has already gone up stays up when the clock stops.
  PERFORM pg_temp.brand('sc'); PERFORM pg_temp.live('sc', pg_temp.draft('points', NULL, 200)); PERFORM pg_temp.person('sam');
  PERFORM public.loyalty_open_visit((public.loyalty_hold_card(pg_temp.card('sc'), pg_temp.u('sam'))).id, pg_temp.prog('sc', 'points'), current_date - 5);
  PERFORM pg_temp.save('sc', pg_temp.draft('points', NULL, 300));
  PERFORM pg_temp.later('sc', interval '89 days'); PERFORM pg_temp.eq('S-BEFORE', pg_temp.price('sc', 'sam'), '200');
  PERFORM pg_temp.later('sc', interval '2 days'); PERFORM pg_temp.eq('S-UP', pg_temp.price('sc', 'sam'), '300');
  PERFORM public.loyalty_stop_clock(pg_temp.card('sc')); PERFORM pg_temp.eq('S-STAYS', pg_temp.price('sc', 'sam'), '300');
  PERFORM public.loyalty_stop_clock(pg_temp.card('sc')); PERFORM public.loyalty_start_clock(pg_temp.card('sc')); PERFORM pg_temp.eq('S-AFTER', pg_temp.price('sc', 'sam'), '300');
  -- One still to come waits for as long as the clock was stopped.
  PERFORM pg_temp.save('sc', pg_temp.draft('points', NULL, 400)); PERFORM public.loyalty_stop_clock(pg_temp.card('sc'));
  PERFORM pg_temp.later('sc', interval '100 days'); PERFORM pg_temp.eq('S-WAITS', pg_temp.price('sc', 'sam'), '300');

  -- Twenty tickets in one save, and the notes can't be written.
  PERFORM pg_temp.brand('z'); PERFORM pg_temp.event('ze', 'z'); PERFORM pg_temp.live('z', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('zoe'); PERFORM pg_temp.buy('zo', 'ze', 'zoe', 20); PERFORM pg_temp.buy('zp', 'ze', 'zoe', 20); PERFORM pg_temp.buy('zq', 'ze', 'zoe', 20);
  CREATE TRIGGER aa_jam BEFORE INSERT ON public.loyalty_queue FOR EACH ROW EXECUTE FUNCTION pg_temp.jam();
  PERFORM set_config('loy.jam', '0.1', true), set_config('loy.fail', 'yes', true), set_config('loy.keep', 'yes', true), set_config('loyalty.note_ms', '', true);
  v_was := nextval('tries'); v_from := clock_timestamp(); UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_id = pg_temp.u('zo'); v_ms := extract(epoch FROM clock_timestamp() - v_from) * 1000;
  PERFORM pg_temp.eq('Q-LOCKED one wait for the whole save, not twenty', (nextval('tries') - v_was - 1) || ' in ' || (SELECT count(*) FROM public.tickets WHERE order_id = pg_temp.u('zo') AND used_at IS NOT NULL), '1 in 20');
  RAISE NOTICE 'the save took % ms', round(v_ms);
  -- Slow, but it works: they stop once they have cost 120 ms between them.
  PERFORM set_config('loy.jam', '0.06', true), set_config('loy.fail', 'no', true), set_config('loyalty.note_ms', '', true);
  v_was := nextval('tries'); UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_id = pg_temp.u('zp');
  v_was := nextval('tries') - v_was - 1; PERFORM pg_temp.ok('Q-SLOW ' || v_was || ' ' || current_setting('loyalty.note_ms'), v_was BETWEEN 1 AND 3);
  DROP TRIGGER aa_jam ON public.loyalty_queue;
  -- The rest are found.
  PERFORM set_config('loy.keep', '', true), set_config('loyalty.note_ms', '', true); PERFORM public.loyalty_sweep(); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('Q-FOUND', (SELECT count(*)::text FROM public.loyalty_sources WHERE event_id = pg_temp.u('ze') AND stands), '40');
  UPDATE public.tickets SET status = 'used', used_at = now() WHERE order_id = pg_temp.u('zq');
  PERFORM pg_temp.eq('Q-SMALL a batch is twenty', public.loyalty_run_queue(500)->>'done', '20');
END $t$;

-- ── Many cards, little time ─────────────────────────────────────────────────
CREATE FUNCTION pg_temp.break_v3() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.card_id = pg_temp.card('v3') THEN RAISE EXCEPTION 'this one always breaks'; END IF; RETURN NEW; END $f$;
CREATE FUNCTION pg_temp.tick(p_calls integer, p_limit integer) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE r jsonb; n integer := 0;
BEGIN
  -- A tick that only has time for so many calls, as the job makes them.
  FOR i IN 1..p_calls LOOP
    r := public.loyalty_care_next((r->>'round')::timestamptz, p_limit); EXIT WHEN r->'cards' = '[]';
    PERFORM public.loyalty_care(ARRAY(SELECT jsonb_array_elements_text(r->'cards')::uuid)); n := n + jsonb_array_length(r->'cards');
  END LOOP;
  PERFORM public.loyalty_care(); RETURN n;
END $f$;
DO $t$
DECLARE v_all integer; v_first timestamptz; r jsonb;
BEGIN
  -- Seven cards whose programs are over. The third one breaks every time.
  FOR i IN 1..7 LOOP
    PERFORM pg_temp.brand('v' || i); PERFORM pg_temp.event('ve' || i, 'v' || i); PERFORM pg_temp.live('v' || i, pg_temp.draft('visits', 6));
  END LOOP;
  PERFORM pg_temp.person('vic'); PERFORM pg_temp.stamps('v7', 'vic', 2);
  PERFORM pg_temp.care();
  UPDATE public.loyalty_programs SET stage = 'closing', closing_at = now() - interval '40 days', last_earn_at = now() - interval '30 days', last_use_at = now() - interval '1 day', halfway_checked_at = now()
   WHERE card_id IN (SELECT pg_temp.card('v' || i) FROM generate_series(1, 7) i);
  UPDATE public.loyalty_balances SET amount = amount + 3 WHERE holder_id = pg_temp.holder('v7', 'vic');
  UPDATE public.loyalty_card_rounds SET checked_on = current_date - 1;
  CREATE TRIGGER zz_break BEFORE UPDATE ON public.loyalty_programs FOR EACH ROW EXECUTE FUNCTION pg_temp.break_v3();
  SELECT count(*), max(cared_at) INTO v_all, v_first FROM public.loyalty_card_rounds;
  -- Two cards a tick. Each tick goes on where the last one stopped.
  PERFORM pg_temp.eq('V-SOME', pg_temp.tick(2, 1)::text, '2');
  PERFORM pg_temp.eq('V-STOPPED the rest still wait', (SELECT count(*)::text FROM public.loyalty_card_rounds WHERE cared_at <= v_first), (v_all - 2)::text);
  FOR i IN 2..ceil(v_all / 2.0)::integer LOOP PERFORM pg_temp.tick(2, 1); END LOOP;
  PERFORM pg_temp.eq('V-ALL nobody was skipped', (SELECT count(*)::text FROM public.loyalty_card_rounds WHERE cared_at <= v_first), '0');
  PERFORM pg_temp.eq('V-DONE every one but the one that breaks', (SELECT string_agg('v' || i, ' ' ORDER BY i) FROM generate_series(1, 7) i JOIN public.loyalty_programs g ON g.card_id = pg_temp.card('v' || i) AND g.stage = 'closed'), 'v1 v2 v4 v5 v6 v7');
  PERFORM pg_temp.ok('V-TOLD', EXISTS (SELECT 1 FROM public.loyalty_alerts WHERE kind = 'care_failed' AND brand_id = pg_temp.u('v3')));
  PERFORM pg_temp.ok('V-CHECKED the daily check reached the last card too', EXISTS (SELECT 1 FROM public.loyalty_alerts WHERE kind = 'balance_differs' AND brand_id = pg_temp.u('v7'))
    AND NOT EXISTS (SELECT 1 FROM public.loyalty_card_rounds WHERE checked_on IS DISTINCT FROM current_date));
  -- Taken but never worked on (the call was cut short): it goes to the back.
  r := public.loyalty_care_next(NULL, 1);
  PERFORM pg_temp.ok('V-BACK a card that was cut short does not hold up the others', NOT (public.loyalty_care_next((r->>'round')::timestamptz, 1)->'cards' <@ (r->'cards')));
  -- One with nothing to do is passed over once a round, not looked at again on every call.
  UPDATE public.loyalty_card_rounds SET cared_at = '-infinity' WHERE card_id = pg_temp.card('v1'); v_first := clock_timestamp(); PERFORM public.loyalty_care_next(v_first, 1);
  PERFORM pg_temp.ok('V-PASSED', (SELECT cared_at >= v_first FROM public.loyalty_card_rounds WHERE card_id = pg_temp.card('v1')));
  PERFORM pg_temp.brand('v8'); PERFORM pg_temp.save('v8', pg_temp.draft('visits', 6)); PERFORM pg_temp.eq('V-NEW a new card goes first', (SELECT cared_at::text FROM public.loyalty_card_rounds WHERE card_id = pg_temp.card('v8')), '-infinity');
  -- A card with nothing left to do is only looked at once a day.
  PERFORM pg_temp.eq('V-QUIET', (public.loyalty_care_next(NULL, 20)->'cards' ? pg_temp.card('v1')::text)::text, 'false');
  DROP TRIGGER zz_break ON public.loyalty_programs;
END $t$;

-- ── Undone and scanned again ────────────────────────────────────────────────
-- Five guests with the same check-ins. Four have some undone, the host saves a
-- harder or an easier deal, and they are put back. All five end the same, and
-- what is undone never adds a reward or raises one.
CREATE FUNCTION pg_temp.all_of(p_brand text, p_who text) RETURNS text LANGUAGE sql AS $f$
  WITH w AS MATERIALIZED (SELECT pg_temp.holder(p_brand, p_who) AS holder, pg_temp.prog(p_brand, 'visits') AS prog)
  SELECT b.round || ':' || b.amount || '/' || (b.promise->>'visitsNeeded') || '/' || (b.promise->'rewards'->0->>'title') || (b.promise->'rewards'->0->>'worthMinor') || ' next ' || jsonb_array_length(b.ahead) || ' rewards '
      || COALESCE((SELECT string_agg(r.round || '/' || r.state || '/' || (r.promise->>'visitsNeeded') || '/' || r.worth_minor, ' ' ORDER BY r.round) FROM public.loyalty_rewards r WHERE r.balance_id = b.id AND r.state <> 'taken_back'), '-')
    FROM w JOIN public.loyalty_balances b ON b.holder_id = w.holder AND b.program_id = w.prog $f$;
DO $t$
DECLARE t text; g text; v_h uuid; v_day date; x record; v_n integer; v_had integer; v_worth bigint; v_now integer; v_max bigint; n integer := 0;
  v_all text[] := ARRAY['iv1','iv2','iv5','iv9','ida'];
BEGIN
  FOREACH g IN ARRAY v_all LOOP PERFORM pg_temp.person(g); END LOOP;
  -- mid is saved when everyone is one visit into round two, later while some are undone.
  FOR x IN SELECT * FROM (VALUES (3, 2500, 12, 500, 0, 0), (3, 2500, 0, 0, 12, 500), (3, 2500, 12, 500, 3, 2500), (12, 2500, 3, 2500, 0, 0), (12, 2500, 0, 0, 3, 2500), (12, 2500, 3, 2500, 12, 500), (4, 1000, 3, 2500, 6, 4000)) q(visits, worth, mid, mid_worth, later, later_worth) LOOP
    n := n + 1; t := 'twin' || n; PERFORM pg_temp.brand(t); PERFORM pg_temp.live(t, pg_temp.vd(x.visits, x.worth, 10000));
    FOREACH g IN ARRAY v_all LOOP PERFORM pg_temp.stamps(t, g, x.visits + 1, 20); END LOOP;
    IF x.mid > 0 THEN PERFORM pg_temp.save(t, pg_temp.vd(x.mid, x.mid_worth, 10000)); END IF;
    FOREACH g IN ARRAY v_all LOOP PERFORM pg_temp.stamps(t, g, 4, 10); END LOOP;
    -- The newest one, two, five or nine, one at a time.
    FOREACH g IN ARRAY v_all[1:4] LOOP
      v_h := pg_temp.holder(t, g);
      FOR i IN 1..LEAST(right(g, 1)::integer, x.visits + 5) LOOP
        SELECT count(*), COALESCE(sum(worth_minor), 0) INTO v_had, v_worth FROM public.loyalty_rewards WHERE holder_id = v_h AND state = 'ready';
        SELECT max(host_day) INTO v_day FROM public.loyalty_visits WHERE holder_id = v_h AND stamp_on; PERFORM pg_temp.hand(t, g, v_day, 'remove');
        SELECT count(*), COALESCE(sum(worth_minor), 0) INTO v_now, v_max FROM public.loyalty_rewards WHERE holder_id = v_h AND state = 'ready';
        IF v_now > v_had OR v_max > v_worth THEN RAISE EXCEPTION 'FAIL U-LESS % % undo %: % for % became % for %', x, g, i, v_had, v_worth, v_now, v_max; END IF;
      END LOOP;
    END LOOP;
    IF x.later > 0 THEN PERFORM pg_temp.save(t, pg_temp.vd(x.later, x.later_worth, 10000)); END IF;
    FOREACH g IN ARRAY v_all[1:4] LOOP
      v_h := pg_temp.holder(t, g);
      PERFORM pg_temp.hand(t, g, q.host_day) FROM (SELECT host_day FROM public.loyalty_visits WHERE holder_id = v_h AND NOT stamp_on ORDER BY host_day) q;
      IF pg_temp.all_of(t, g) IS DISTINCT FROM pg_temp.all_of(t, 'ida') THEN RAISE EXCEPTION 'FAIL U-TWIN % %: % and not %', x, g, pg_temp.all_of(t, g), pg_temp.all_of(t, 'ida'); END IF;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.eq('U-TWIN undone and scanned again changes nothing, and never adds a reward', n::text, '7');

  -- Real tickets, and the queue runs in between. A round that opened again
  -- keeps its own visits, and the one after it takes in the better parts.
  PERFORM pg_temp.brand('vt'); PERFORM pg_temp.live('vt', pg_temp.vd(3, 2500, 10000)); PERFORM pg_temp.stamps('vt', 'iv1', 2, 5); PERFORM pg_temp.event('vte', 'vt', interval '1 hour', 10000); PERFORM pg_temp.buy('vto', 'vte', 'iv1', 1, 10000); PERFORM pg_temp.come('vto1'); PERFORM pg_temp.work();
  PERFORM pg_temp.save('vt', pg_temp.vd(12, 500, 10000)); PERFORM pg_temp.uncome('vto1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('U-OPEN', pg_temp.all_of('vt', 'iv1'), '1:2/3/A free cocktail2500 next 1 rewards -');
  PERFORM pg_temp.save('vt', pg_temp.vd(6, 1000, 10000)); PERFORM pg_temp.eq('U-OPEN-SAVE', pg_temp.all_of('vt', 'iv1'), '1:2/3/A free cocktail2500 next 1 rewards -');
  PERFORM pg_temp.come('vto1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('U-SCANNED three for the next one, as promised, and the better parts since', pg_temp.all_of('vt', 'iv1'), '2:0/3/A free cocktail2500 next 0 rewards 1/ready/3/2500');
  -- What counts goes by the newest round begun too: a night that counted before the undo still does.
  PERFORM pg_temp.brand('vc'); PERFORM pg_temp.event('vca', 'vc', interval '1 hour', 10000); PERFORM pg_temp.event('vcb', 'vc', interval '1 hour', 10000);
  PERFORM pg_temp.live('vc', pg_temp.vd(3, 2500, 10000) || jsonb_build_object('counts', jsonb_build_object('all', false, 'eventIds', jsonb_build_array(pg_temp.u('vca')), 'ticketTypeIds', '[]'::jsonb)));
  PERFORM pg_temp.stamps('vc', 'iv1', 3, 3); PERFORM pg_temp.save('vc', pg_temp.vd(3, 2500, 10000) || '{"counts":{"all":true,"eventIds":[],"ticketTypeIds":[]}}'); PERFORM pg_temp.hand('vc', 'iv1', current_date - 3, 'remove');
  PERFORM pg_temp.buy('vco', 'vcb', 'iv1', 1, 10000); PERFORM pg_temp.come('vco1'); PERFORM pg_temp.work(); PERFORM pg_temp.eq('U-COUNTS', pg_temp.all_of('vc', 'iv1'), '2:0/3/A free cocktail2500 next 0 rewards 1/ready/3/2500');
  -- Card gone quiet for a year: the round it was on is forgotten with the rest.
  PERFORM pg_temp.uncome('vto1'); PERFORM pg_temp.work(); PERFORM pg_temp.later('vt', interval '360 days'); PERFORM public.loyalty_care(ARRAY[pg_temp.card('vt')]); PERFORM pg_temp.later('vt', interval '15 days'); PERFORM public.loyalty_care(ARRAY[pg_temp.card('vt')]);
  PERFORM pg_temp.eq('U-QUIET', (SELECT ahead::text FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('vt', 'iv1')), '[]');
END $t$;

ROLLBACK;
