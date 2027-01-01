\set ON_ERROR_STOP on

-- #5022: a last day includes the whole of that day where the host is, and an
-- event with that date counts until it is over, wherever it is. A visit can be
-- added for 30 days after it. "Who came?" counts exactly the guests a tick would
-- add something for, and a second "Can't give" changes nothing. Everything rolls
-- back.
--
-- FAILS-ON-REVERT: compare a last day with the clock alone in
-- loyalty_still_open and N-USE, N-GIVE and M-USE fail; drop the event half of
-- loyalty_open_from and P-, N- and A-RANDOM fail; look there only at events that
-- have begun and A-WEST, A-FORWARD and A-RANDOM fail; wait there for the event's
-- own day to begin and A-WEST fails; go back to the exact moment in
-- loyalty_earns_on and M-EARN and N-EARN fail; drop its 30 days and L-HAND,
-- L-ASKED, L-BACK and L-TICKET fail; put a day back in loyalty_add_day without
-- asking it and L-BACK fails; leave the 30 days out of loyalty_can_earn and
-- N-SHARE and A-RANDOM fail; let the care round use today alone and N-KEPT and
-- N-CLOSING fail; take the price from loyalty_version_now at the door and V-OLD
-- fails; move dates by the exact moment in loyalty_move_dates and S-MOVED fails;
-- drop the first day from loyalty_can_tick and W-BEFORE and G-RANDOM fail; leave
-- loyalty_who_are out of loyalty_night_guests and G-TEAM fails; answer
-- loyalty_can_stamp with loyalty_can_tick alone and G-RANDOM fails; look only at
-- live programs in loyalty_host_view and G-STOPPING fails; drop the repeat check
-- from loyalty_reward_give_once and R-AGAIN fails; look only at the latest
-- refusal there and R-TWO-DOORS fails; go by when a question is answered, not
-- asked, in loyalty_add_day and L-IN-TIME fails; leave open questions out of
-- loyalty_can_earn and L-SHARE fails; drop loyalty_end_requests from the care
-- round and L-CLOSED fails; share one answer in loyalty_night_guests between
-- guests checked in on different sides of a date and G-RANDOM fails; say
-- anything of its own about a block and Y-WHY fails; take what is on hold off
-- the event page's points and P-HELD fails; leave held out of the event page,
-- the list of cards or the card and P-THREE fails; read a hold's state
-- without its time in loyalty_reward_now and R-RAN-OUT and R-PROMISE fail; leave
-- a day off, a pause or a hold out of loyalty_use_now and R-DAY-OFF, R-PAUSED and
-- R-PROMISE fail; ask only whether a program is live in loyalty_event_earns and
-- R-EVENT and R-PROMISE fail; leave loyalty_may_earn out of the guest's card and
-- R-MAY and R-PROMISE fail; leave it out of loyalty_tell_closing or of the warning a month before a card goes quiet and R-MAY-TOLD
-- and R-PROMISE fail; let loyalty_say write to someone who has blocked the host
-- and R-MAY-TOLD and R-PROMISE fail; leave them out of any number the host reads
-- and R-MAY-HOST and R-PROMISE fail; say a reward can be used because it is ready,
-- or give the host a reason of its own, in loyalty_person and R-PROMISE fails; go by the event's day alone in "Who came?" and
-- W-SINCE fails; drop loyalty_let_go, or count
-- what it does as a refusal, and P-REFUND, P-THREE-LEFT and P-FIGURES fail; look
-- at each entry as it is written and P-KEEP fails; tell who ended a request by answered_by and L-ENDED fails;
-- join these tables in one go again in any of the calls LOOKS-EMPTY counts, and it fails;
-- name one reward and the date of another in loyalty_card_row, or count visits
-- to go while the host is paused, and R-PROMISE fails; give a block a word of its
-- own in loyalty_night_guests and Y-WHY and Y-SAME fail; skip a guest who has
-- blocked the host in loyalty_say, or leave out that it is sent once they take
-- the block back, and R-BLOCKED fails; name a day off as the last day to use in
-- loyalty_tell_closing and R-USE-BY fails; say how far there is to go there, or
-- that a visit keeps a card, while nothing that counts is still to come and
-- R-NOTHING-ON fails; leave out the day's stamp in loyalty_event_earns and
-- R-SAME-DAY fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-WHOLE-LAST-DAY | issue #5022 | a last day to earn, use or keep something is never over before that day ends in the host's time zone, an event that began on or before it still counts past midnight, and every screen is sent the same plain date (this whole suite)

BEGIN;
\ir issue_5022_loyalty_fixture.sql

-- A zone where the hour is p_hour right now, whenever the suite runs.
CREATE FUNCTION pg_temp.zone(p_hour integer) RETURNS text LANGUAGE sql AS $f$
  SELECT 'Etc/GMT' || CASE WHEN o > 0 THEN '-' ELSE '+' END || abs(o) FROM (SELECT CASE WHEN x < -12 THEN x + 24 WHEN x > 14 THEN x - 24 ELSE x END AS o
    FROM (SELECT p_hour - extract(hour FROM now() AT TIME ZONE 'UTC')::integer AS x) a) b $f$;
CREATE FUNCTION pg_temp.home(p_brand text, p_zone text) RETURNS void LANGUAGE sql AS $f$ UPDATE public.brands SET default_timezone = p_zone WHERE id = pg_temp.u(p_brand) $f$;
-- p_time on the day p_days from the host's today.
CREATE FUNCTION pg_temp.t(p_brand text, p_days integer, p_time time) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT ((now() AT TIME ZONE public.loyalty_timezone(pg_temp.u(p_brand)))::date + p_days + p_time) AT TIME ZONE public.loyalty_timezone(pg_temp.u(p_brand)) $f$;
CREATE FUNCTION pg_temp.day(p_brand text, p_days integer) RETURNS text LANGUAGE sql AS $f$ SELECT ((now() AT TIME ZONE public.loyalty_timezone(pg_temp.u(p_brand)))::date + p_days)::text $f$;
CREATE FUNCTION pg_temp.at(p_event text, p_start timestamptz, p_end timestamptz, p_zone text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.event_dates SET start_at = p_start, end_at = p_end, timezone = p_zone WHERE id = pg_temp.u(p_event || ':date') $f$;
CREATE FUNCTION pg_temp.code(r jsonb) RETURNS text LANGUAGE sql AS $f$ SELECT COALESCE(r->>'code', r->>'ok', r #>> '{}') $f$;
CREATE FUNCTION pg_temp.use(p_who text, p_reward uuid) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.code(pg_temp.as_a(p_who, format('public.loyalty_reward_use(%L)', p_reward))) $f$;
CREATE FUNCTION pg_temp.give(p_who text, p_event text, p_reward uuid, p_action text DEFAULT 'given') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.code(pg_temp.as_a(p_who, format('public.loyalty_reward_give(%L, %L, %L)', pg_temp.u(p_event), p_reward, p_action))) $f$;
CREATE FUNCTION pg_temp.door(p_who text, p_event text, p_ticket text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.as_a(p_who, format('public.loyalty_door_card(%L, %L)', pg_temp.u(p_event), 'ticket:' || pg_temp.u(p_ticket)))->'door' $f$;
CREATE FUNCTION pg_temp.mine(p_who text, p_brand text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT pg_temp.as_a(p_who, format('public.loyalty_card(%L)', pg_temp.card(p_brand)))->'card' $f$;

-- ── Fixed moments: New York, Lagos and both clock changes ───────────────────
DO $t$
DECLARE ny text := 'America/New_York'; v uuid;
BEGIN
  PERFORM pg_temp.eq('D-NY an evening there is still that day, though it is the next one in UTC', public.loyalty_day_end('2027-02-21 01:30+00', ny)::text, ('2027-02-21 04:59:59.999999+00'::timestamptz)::text);
  PERFORM pg_temp.eq('D-LAGOS half past eleven UTC is the next day there', public.loyalty_day_end('2027-02-20 23:30+00', 'Africa/Lagos')::text, ('2027-02-21 22:59:59.999999+00'::timestamptz)::text);
  PERFORM pg_temp.eq('D-CLOCKS a day is as long as the clocks make it', (public.loyalty_day_end('2027-03-14 12:00+00', ny) - '2027-03-14 05:00+00'::timestamptz)::text || ' ' || (public.loyalty_day_end('2027-11-07 12:00+00', ny) - '2027-11-07 04:00+00'::timestamptz)::text, '22:59:59.999999 1 day 00:59:59.999999');
  PERFORM pg_temp.brand('ny'); PERFORM pg_temp.home('ny', ny); PERFORM pg_temp.event('late', 'ny'); PERFORM pg_temp.person('ivy'); PERFORM pg_temp.person('sam'); PERFORM pg_temp.buy('iv', 'late', 'ivy');
  v := pg_temp.u('ny');
  -- Closed at 10 in the morning on March 13 there; the event runs 22:00 to 03:00, over the clock change.
  PERFORM pg_temp.at('late', '2027-03-13 22:00-05', '2027-03-14 04:00-04', ny);
  PERFORM pg_temp.eq('P-EVENING ' || x.at, (public.loyalty_open_from(v, x.event, x.who, true, x.at) AT TIME ZONE ny)::text, x.want) FROM (VALUES
    ('2027-03-13 23:30-05'::timestamptz, NULL::uuid, NULL::uuid, '2027-03-13 00:00:00'),
    ('2027-03-14 01:30-05', pg_temp.u('late'), NULL, '2027-03-13 00:00:00'),
    ('2027-03-14 01:30-05', NULL, NULL, '2027-03-13 00:00:00'),
    ('2027-03-14 01:30-05', NULL, pg_temp.u('ivy'), '2027-03-13 00:00:00'),
    ('2027-03-14 01:30-05', NULL, pg_temp.u('sam'), '2027-03-14 00:00:00'),
    ('2027-03-14 15:59-04', pg_temp.u('late'), NULL, '2027-03-13 00:00:00'),
    ('2027-03-14 16:01-04', pg_temp.u('late'), NULL, '2027-03-14 00:00:00'),
    ('2027-03-14 16:01-04', NULL, NULL, '2027-03-14 00:00:00')) x(at, event, who, want);
  PERFORM pg_temp.eq('P-PLAIN the plain day asks about no event', (public.loyalty_open_from(v, p_nights => false, p_at => '2027-03-14 01:30-05') AT TIME ZONE ny)::text, '2027-03-14 00:00:00');
  PERFORM pg_temp.home('ny', 'Africa/Lagos');
  PERFORM pg_temp.eq('P-LAGOS their day starts an hour before UTC''s', public.loyalty_open_from(v, p_at => '2027-05-01 23:30+00')::text, ('2027-05-01 23:00+00'::timestamptz)::text);
  PERFORM pg_temp.home('ny', ny);
  PERFORM pg_temp.eq('E-DAY by the event''s day, or never sooner than the moment', (SELECT string_agg(public.loyalty_earns_on(v, x.last, x.day, x.at, x.at)::text, ' ' ORDER BY x.n) FROM (VALUES
    (1, '2027-03-13 10:00-05'::timestamptz, '2027-03-13'::date, '2027-03-13 21:00-05'::timestamptz), (2, '2027-03-13 10:00-05', '2027-03-13', '2027-03-14 01:30-05'),
    (3, '2027-03-13 10:00-05', '2027-03-14', '2027-03-14 01:30-05'), (4, '2027-03-13 10:00-05', '2027-03-14', '2027-03-13 09:59-05'), (5, NULL, '2027-03-14', '2027-03-14 01:30-05')) x(n, last, day, at)), 'true true false true true');
END $t$;

-- ── Eight in the evening, on a last day whose moment was nine this morning ───
DO $t$
DECLARE z text := pg_temp.zone(20); v uuid; r jsonb;
BEGIN
  PERFORM pg_temp.brand('m'); PERFORM pg_temp.home('m', z); PERFORM pg_temp.live('m', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('m', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.eq('M-ZONE it is 20:something there', to_char(now() AT TIME ZONE z, 'HH24'), '20');
  PERFORM pg_temp.person('ann'); PERFORM pg_temp.person('bea'); PERFORM pg_temp.person('cat'); PERFORM pg_temp.stamps('m', 'ann', 3, 4); PERFORM pg_temp.stamps('m', 'bea', 1, 4); PERFORM pg_temp.stamps('m', 'cat', 3, 4);
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('m', 0, '09:00') WHERE id = pg_temp.reward('m', 'ann');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('m', -1, '23:00') WHERE id = pg_temp.reward('m', 'cat');
  PERFORM pg_temp.care();
  v := pg_temp.reward('m', 'ann');
  PERFORM pg_temp.eq('M-KEPT the round leaves today''s and ends yesterday''s', (SELECT state FROM public.loyalty_rewards WHERE id = v) || ' ' || (SELECT state FROM public.loyalty_rewards WHERE id = pg_temp.reward('m', 'cat')), 'ready expired');
  PERFORM pg_temp.eq('M-WORDS', pg_temp.told('ann', 'reward_ending'), 'Ends today: a free cocktail.');
  r := (SELECT x FROM jsonb_array_elements(pg_temp.mine('ann', 'm')->'rewards') x WHERE x->>'rewardId' = v::text);
  PERFORM pg_temp.eq('M-DATE hers says today, to the last moment', (r->>'endsOn') || ' ' || (r->>'state') || ' ' || ((r->>'expiresAt')::timestamptz = public.loyalty_day_end(now(), z)), pg_temp.day('m', 0) || ' ready true');
  PERFORM pg_temp.eq('M-USE with no event on', pg_temp.use('ann', v), 'true');
  -- Closed this morning: 90 days ago to the hour.
  PERFORM pg_temp.stage('m', 'visits', 'close'); PERFORM pg_temp.stage('m', 'points', 'close');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('m', 0, '09:00') WHERE id IN (pg_temp.prog('m', 'visits'), pg_temp.prog('m', 'points'));
  PERFORM pg_temp.event('mt', 'm'); PERFORM pg_temp.at('mt', pg_temp.t('m', 0, '19:00'), pg_temp.t('m', 0, '23:00'), z);
  PERFORM pg_temp.buy('mb', 'mt', 'bea', 2); PERFORM pg_temp.come('mb1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('M-EARN tonight''s check-in counts', pg_temp.has('m', 'bea')::text, '2');
  PERFORM pg_temp.ok('M-SHARE and the 30% check still counts it', public.loyalty_can_earn(pg_temp.prog('m', 'visits')));
  PERFORM pg_temp.eq('M-SAID the host reads today', (SELECT p->>'lastEarnOn' FROM jsonb_array_elements(pg_temp.as_a('m_owner', format('public.loyalty_host_card(%L)', pg_temp.u('m')))->'card'->'programs') p WHERE p->>'kind' = 'visits'), pg_temp.day('m', 0));
  PERFORM pg_temp.eq('M-CALLED-OFF until the day is over', pg_temp.code(pg_temp.stage('m', 'visits', 'cancel_close')), 'true');
END $t$;

-- ── One in the morning, at an event that began on the last day ──────────────
DO $t$
DECLARE z text := pg_temp.zone(1); v uuid; s uuid; r jsonb; v_yes text;
BEGIN
  PERFORM pg_temp.brand('n'); PERFORM pg_temp.home('n', z); PERFORM pg_temp.live('n', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('n', pg_temp.draft('points', NULL, 200));
  v_yes := pg_temp.day('n', -1);
  PERFORM pg_temp.event('nn', 'n'); PERFORM pg_temp.at('nn', pg_temp.t('n', -1, '21:00'), pg_temp.t('n', 0, '04:00'), z);
  PERFORM pg_temp.event('nx', 'n'); PERFORM pg_temp.at('nx', pg_temp.t('n', 0, '00:30'), pg_temp.t('n', 0, '05:00'), z);
  FOREACH r IN ARRAY ARRAY['"dot"','"eve"','"fay"','"gus"']::jsonb[] LOOP PERFORM pg_temp.person(r #>> '{}'); PERFORM pg_temp.stamps('n', r #>> '{}', 3, 4); END LOOP;
  PERFORM pg_temp.person('hal'); PERFORM pg_temp.person('ida'); PERFORM pg_temp.person('jon'); PERFORM pg_temp.stamps('n', 'hal', 1, 4); PERFORM pg_temp.stamps('n', 'ida', 1, 4); PERFORM pg_temp.stamps('n', 'jon', 1, 4);
  UPDATE public.loyalty_rewards x SET expires_at = pg_temp.t('n', -1, '09:00'), first_ends_at = pg_temp.t('n', -1, '09:00') FROM public.loyalty_holders h WHERE h.id = x.holder_id AND h.card_id = pg_temp.card('n');
  PERFORM pg_temp.buy('nd', 'nn', 'dot'); PERFORM pg_temp.buy('ne', 'nn', 'eve'); PERFORM pg_temp.buy('nh', 'nn', 'hal'); PERFORM pg_temp.buy('ni', 'nx', 'ida'); PERFORM pg_temp.buy('nj', 'nn', 'jon'); PERFORM pg_temp.buy('ng', 'nx', 'gus');
  PERFORM pg_temp.care();
  v := pg_temp.reward('n', 'dot'); s := pg_temp.reward('n', 'fay');
  PERFORM pg_temp.eq('N-KEPT nothing with yesterday as its last day is taken while the night is on', (SELECT string_agg(DISTINCT state, ' ') FROM public.loyalty_rewards x JOIN public.loyalty_holders h ON h.id = x.holder_id WHERE h.card_id = pg_temp.card('n')), 'ready');
  PERFORM pg_temp.ok('N-QUIET a day that has gone by is not "ends today"', pg_temp.told('dot', 'reward_ending') IS NULL);
  -- One date for the guest, the door and the host.
  PERFORM pg_temp.eq('N-ONE-DATE', (SELECT x->>'endsOn' || ' ' || (x->>'state') FROM jsonb_array_elements(pg_temp.mine('dot', 'n')->'rewards') x WHERE x->>'rewardId' = v::text)
    || ' ' || (SELECT x->>'endsOn' FROM jsonb_array_elements(pg_temp.door('n_scanner', 'nn', 'nd1')->'rewards') x WHERE x->>'rewardId' = v::text)
    || ' ' || (SELECT x->>'endsOn' FROM jsonb_array_elements(pg_temp.as_a('n_owner', format('public.loyalty_people(%L, NULL, NULL, %L)', pg_temp.u('n'), pg_temp.holder('n', 'dot')))->'person'->'rewards') x WHERE x->>'rewardId' = v::text), v_yes || ' ready ' || v_yes || ' ' || v_yes);
  PERFORM pg_temp.eq('N-USE hers works at the event', pg_temp.use('dot', v), 'true');
  PERFORM pg_temp.eq('N-ELSEWHERE for someone who isn''t there it has ended', pg_temp.use('fay', s) || ' ' || (SELECT x->>'state' FROM jsonb_array_elements(pg_temp.mine('fay', 'n')->'rewards') x WHERE x->>'rewardId' = s::text), 'expired expired');
  PERFORM pg_temp.eq('N-GIVE', pg_temp.give('n_scanner', 'nn', v), 'true');
  PERFORM pg_temp.eq('N-GIVE straight from the door', pg_temp.give('n_scanner', 'nn', pg_temp.reward('n', 'eve')), 'true');
  PERFORM pg_temp.eq('N-NEW an event that began today is too late', pg_temp.give('n_scanner', 'nx', pg_temp.reward('n', 'gus')), 'expired');
  PERFORM pg_temp.eq('N-USED-ON the night it was, for both', (SELECT x->>'usedOn' FROM jsonb_array_elements(pg_temp.mine('dot', 'n')->'rewards') x WHERE x->>'rewardId' = v::text)
    || ' ' || (SELECT x->>'usedOn' FROM jsonb_array_elements(pg_temp.as_a('n_owner', format('public.loyalty_people(%L, NULL, NULL, %L)', pg_temp.u('n'), pg_temp.holder('n', 'dot')))->'person'->'rewards') x WHERE x->>'rewardId' = v::text), v_yes || ' ' || v_yes);

  -- Yesterday was also the last day to earn, and to use points.
  PERFORM pg_temp.come('nd1'); PERFORM pg_temp.work();
  PERFORM pg_temp.stage('n', 'visits', 'close'); PERFORM pg_temp.stage('n', 'points', 'close');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('n', -1, '09:00') WHERE id IN (pg_temp.prog('n', 'visits'), pg_temp.prog('n', 'points'));
  PERFORM pg_temp.come('nh1'); PERFORM pg_temp.come('ni1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('N-EARN the night that began yesterday counts, the one that began today doesn''t', pg_temp.has('n', 'hal') || ' ' || pg_temp.has('n', 'ida'), '2 1');
  UPDATE public.loyalty_programs SET last_use_at = pg_temp.t('n', -1, '09:00') WHERE id = pg_temp.prog('n', 'points');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('n', -1, '09:00') WHERE id = s;
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('N-CLOSING stays open till the night is over', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('n', 'points')), 'closing');
  PERFORM pg_temp.ok('N-SHARE so does the 30% check', public.loyalty_can_earn(pg_temp.prog('n', 'visits')));
  -- The day after: the host ticks someone from that night.
  PERFORM pg_temp.at('nn', pg_temp.t('n', -1, '05:00'), pg_temp.t('n', -1, '09:30'), z); PERFORM pg_temp.at('nx', pg_temp.t('n', -9, '05:00'), pg_temp.t('n', -9, '09:30'), z);
  r := pg_temp.as_a('n_owner', format('public.loyalty_attendance(%L)', pg_temp.u('nn')))->'attendance';
  PERFORM pg_temp.eq('M-LATE still offered', (SELECT x->>'canStamp' FROM jsonb_array_elements(r->'guests') x WHERE x->>'ref' = 'ticket:' || pg_temp.u('nj1')), 'true');
  PERFORM pg_temp.eq('M-CLOSES-ON seven whole days', (r->>'closesOn') || ' ' || ((r->>'closesAt')::timestamptz = public.loyalty_day_end(pg_temp.t('n', 6, '12:00'), z)), pg_temp.day('n', 6) || ' true');
  PERFORM pg_temp.as_a('n_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('nn'), 'ticket:' || pg_temp.u('nj1')));
  PERFORM pg_temp.eq('M-LATE and it lands', pg_temp.has('n', 'jon')::text, '2');
  PERFORM pg_temp.ok('N-SHARE still, while that night can be added', public.loyalty_can_earn(pg_temp.prog('n', 'visits')));
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('n', -30, '09:00') WHERE id = pg_temp.prog('n', 'visits');
  PERFORM pg_temp.ok('N-SHARE on the thirtieth day', public.loyalty_can_earn(pg_temp.prog('n', 'visits')));
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('n', -31, '23:00') WHERE id = pg_temp.prog('n', 'visits');
  PERFORM pg_temp.ok('N-SHARE not on the one after', NOT public.loyalty_can_earn(pg_temp.prog('n', 'visits')));
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('N-OVER with nothing on, yesterday is over', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('n', 'points')) || ' ' || (SELECT state FROM public.loyalty_rewards WHERE id = s), 'closed expired');
END $t$;

-- ── A dearer reward starts at midnight; the night before ends on the old price ──
DO $t$
DECLARE z text := pg_temp.zone(1); r jsonb; g uuid;
BEGIN
  PERFORM pg_temp.brand('v'); PERFORM pg_temp.home('v', z); PERFORM pg_temp.live('v', pg_temp.draft('points', NULL, 200)); g := pg_temp.prog('v', 'points');
  PERFORM pg_temp.event('vn', 'v'); PERFORM pg_temp.at('vn', pg_temp.t('v', -1, '21:00'), pg_temp.t('v', 0, '04:00'), z);
  PERFORM pg_temp.person('kay'); PERFORM pg_temp.person('lou');
  PERFORM pg_temp.buy('vkay', 'vn', 'kay', 1, 22000); PERFORM pg_temp.come('vkay1'); PERFORM pg_temp.work();
  r := pg_temp.save('v', pg_temp.draft('points', NULL, 260));
  PERFORM pg_temp.eq('V-STARTS the morning after 90 whole days', r->>'worseStartsOn', pg_temp.day('v', 91));
  PERFORM pg_temp.eq('V-STARTS at midnight', (SELECT (starts_at AT TIME ZONE z)::text FROM public.loyalty_program_versions WHERE program_id = g ORDER BY number DESC LIMIT 1), pg_temp.day('v', 91) || ' 00:00:00');
  SET LOCAL session_replication_role = replica;
  UPDATE public.loyalty_program_versions SET made_at = now() - interval '91 days', starts_at = now() - interval '91 days' WHERE program_id = g AND number = 1;
  UPDATE public.loyalty_program_versions SET made_at = now() - interval '90 days', starts_at = pg_temp.t('v', 0, '00:00') WHERE program_id = g AND number = 2;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('V-OLD at the event, the price that night began with; anywhere else, the new one', (SELECT string_agg((SELECT x->'rewards'->0->>'price' FROM public.loyalty_deal(public.loyalty_version_for(g, e, a)) x), ' ' ORDER BY n)
    FROM (VALUES (1, pg_temp.u('vn'), NULL::uuid), (2, NULL, pg_temp.u('kay')), (3, NULL, pg_temp.u('lou')), (4, NULL, NULL)) q(n, e, a)), '200 200 260 200');
  PERFORM pg_temp.eq('V-OLD enough for the old price, not the new one', pg_temp.code(pg_temp.as_a('kay', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', g, (SELECT rewards->0->>'key' FROM public.loyalty_program_versions WHERE program_id = g AND number = 1)))) || ' ' || pg_temp.has('v', 'kay', 'points'), 'true 200');
  PERFORM pg_temp.eq('V-OLD and she pays it', (SELECT points_price::text FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('v', 'kay') AND state = 'held'), '200');
  PERFORM pg_temp.at('vn', pg_temp.t('v', -3, '21:00'), pg_temp.t('v', -2, '04:00'), z);
  PERFORM pg_temp.eq('V-NEW once it is over', (SELECT x->'rewards'->0->>'price' FROM public.loyalty_deal(public.loyalty_version_for(g, pg_temp.u('vn'))) x), '260');
END $t$;

-- ── A stopped clock takes nothing off a last day ────────────────────────────
DO $t$
DECLARE z text := pg_temp.zone(20); v uuid;
BEGIN
  PERFORM pg_temp.brand('s'); PERFORM pg_temp.home('s', z); PERFORM pg_temp.live('s', pg_temp.draft('visits', 3)); PERFORM pg_temp.person('mo'); PERFORM pg_temp.stamps('s', 'mo', 3, 4); v := pg_temp.reward('s', 'mo');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('s', 0, '09:00'), first_ends_at = pg_temp.t('s', 0, '09:00') WHERE id = v;
  -- Stopped at 20:00 on its last day, with four hours left, for ten hours.
  PERFORM public.loyalty_move_dates(pg_temp.card('s'), pg_temp.t('s', 0, '20:00'), interval '10 hours');
  PERFORM pg_temp.eq('S-MOVED into tomorrow, not lost', public.loyalty_last_on(pg_temp.u('s'), (SELECT expires_at FROM public.loyalty_rewards WHERE id = v))::text, pg_temp.day('s', 1));
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('s', -1, '09:00') WHERE id = v;
  PERFORM public.loyalty_move_dates(pg_temp.card('s'), pg_temp.t('s', 0, '20:00'), interval '10 days');
  PERFORM pg_temp.eq('S-GONE one already over stays over', public.loyalty_last_on(pg_temp.u('s'), (SELECT expires_at FROM public.loyalty_rewards WHERE id = v))::text, pg_temp.day('s', -1));
END $t$;

-- ── Who came: nothing from before the start, unless another program can count it ──
DO $t$
DECLARE r jsonb; v_q text;
BEGIN
  PERFORM pg_temp.brand('w'); PERFORM pg_temp.live('w', pg_temp.draft('visits', 3));
  PERFORM pg_temp.event('w3', 'w', interval '72 hours'); PERFORM pg_temp.person('nia'); PERFORM pg_temp.buy('wn', 'w3', 'nia');
  UPDATE public.loyalty_programs SET started_at = now() - interval '24 hours' WHERE id = pg_temp.prog('w', 'visits');
  v_q := format('public.loyalty_attendance(%L)', pg_temp.u('w3'));
  PERFORM pg_temp.eq('W-BEFORE not asked, not offered', (SELECT count(*) FROM jsonb_array_elements(pg_temp.as_a('w_owner', format('public.loyalty_host_card(%L)', pg_temp.u('w')))->'card'->'whoCame')) || ' ' || (pg_temp.as_a('w_owner', v_q)->'attendance'->'guests'->0->>'canStamp'), '0 false');
  PERFORM pg_temp.eq('W-BEFORE ticked anyway, nothing lands', pg_temp.as_a('w_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('w3'), 'ticket:' || pg_temp.u('wn1')))->'attendance'->>'added', '0');
  -- Started later the same day the event was on: that day counts.
  UPDATE public.loyalty_programs SET started_at = (SELECT date_trunc('day', start_at, 'UTC') + interval '23 hours 59 minutes' FROM public.event_dates WHERE id = pg_temp.u('w3:date')) WHERE id = pg_temp.prog('w', 'visits');
  PERFORM pg_temp.eq('W-SAME-DAY', (pg_temp.as_a('w_owner', format('public.loyalty_host_card(%L)', pg_temp.u('w')))->'card'->'whoCame'->0->>'waiting') || ' ' || (pg_temp.as_a('w_owner', v_q)->'attendance'->'guests'->0->>'canStamp'), '1 true');
  -- Visits started after it, points before it.
  UPDATE public.loyalty_programs SET started_at = now() - interval '24 hours' WHERE id = pg_temp.prog('w', 'visits');
  PERFORM pg_temp.live('w', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.eq('W-OTHER kept for the one that can count it', (pg_temp.as_a('w_owner', format('public.loyalty_host_card(%L)', pg_temp.u('w')))->'card'->'whoCame'->0->>'waiting') || ' ' || (pg_temp.as_a('w_owner', v_q)->'attendance'->'guests'->0->>'canStamp'), '1 true');
  r := pg_temp.as_a('w_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('w3'), 'ticket:' || pg_temp.u('wn1')));
  PERFORM pg_temp.eq('W-OTHER and only that one counts it', (r->'attendance'->>'added') || ' ' || pg_temp.has('w', 'nia') || ' ' || (pg_temp.has('w', 'nia', 'points') > 0), '1 0 true');
END $t$;

-- ── "Can't give it now", again and again ────────────────────────────────────
DO $t$
DECLARE v uuid; v_ends timestamptz; v_all text;
BEGIN
  PERFORM pg_temp.brand('r'); PERFORM pg_temp.live('r', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('rn', 'r'); PERFORM pg_temp.person('oz'); PERFORM pg_temp.stamps('r', 'oz', 3, 4); PERFORM pg_temp.buy('ro', 'rn', 'oz'); v := pg_temp.reward('r', 'oz');
  -- Near its end, where thirty days from now is the later of the two.
  UPDATE public.loyalty_rewards SET expires_at = now() + interval '1 day', first_ends_at = now() + interval '1 day' WHERE id = v;
  PERFORM pg_temp.use('oz', v); PERFORM pg_temp.give('r_scanner', 'rn', v, 'cant');
  SELECT expires_at INTO v_ends FROM public.loyalty_rewards WHERE id = v;
  PERFORM pg_temp.eq('R-ONCE thirty more days', (v_ends - now())::text, '31 days');
  -- Its first end is behind it now, so another refusal would reach further.
  UPDATE public.loyalty_rewards SET first_ends_at = now() - interval '40 days', expires_at = now() + interval '5 days' WHERE id = v;
  FOR i IN 1..3 LOOP v_all := concat_ws(' ', v_all, pg_temp.give('r_scanner', 'rn', v, 'cant')); END LOOP;
  PERFORM pg_temp.eq('R-AGAIN the same answer, no more days, one refusal, one message', v_all || ' ' || (SELECT expires_at - now() FROM public.loyalty_rewards WHERE id = v) || ' ' || (SELECT count(*) FROM public.loyalty_reward_events WHERE reward_id = v AND kind = 'refused')
    || ' ' || (SELECT count(*) FROM public.loyalty_messages WHERE account_id = pg_temp.u('oz') AND kind = 'cant_give'), 'true true true 5 days 1 1');
  PERFORM pg_temp.use('oz', v); PERFORM pg_temp.give('r_scanner', 'rn', v, 'cant');
  PERFORM pg_temp.eq('R-NEW-HOLD a new hold is a new refusal', (SELECT count(*) FROM public.loyalty_reward_events WHERE reward_id = v AND kind = 'refused') || ' ' || (SELECT expires_at - now() FROM public.loyalty_rewards WHERE id = v), '2 30 days');
  PERFORM pg_temp.eq('R-GIVE and it can still be given', pg_temp.give('r_scanner', 'rn', v), 'true');
END $t$;

-- ── An event in another time zone ───────────────────────────────────────────
-- The host's midnight comes first when the event is further west: the event
-- still has the old date, and may not have begun.
DO $t$
DECLARE v uuid; x record; v_bad text := ''; v_n integer := 0; v_was timestamptz; v_is timestamptz; v_at timestamptz; b text; e text; d timestamptz; k integer;
  zones text[] := ARRAY[NULL, 'Africa/Lagos', 'America/New_York', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London', 'Asia/Kolkata'];
  days text[] := ARRAY['2027-03-13','2027-03-14','2027-11-06','2027-11-07','2027-03-27','2027-10-30','2027-06-15','2027-12-31'];
BEGIN
  PERFORM pg_temp.brand('aw'); PERFORM pg_temp.event('awe', 'aw'); PERFORM pg_temp.person('una'); PERFORM pg_temp.buy('au', 'awe', 'una'); v := pg_temp.u('aw');
  FOR x IN SELECT * FROM (VALUES
    ('New York host, 21:30 in Los Angeles', 'America/New_York', 'America/Los_Angeles', '2027-03-10 21:30-08'::timestamptz, '2027-03-11 00:05-05'::timestamptz, '2027-03-10'),
    ('and long after it ends', 'America/New_York', 'America/Los_Angeles', '2027-03-10 21:30-08', '2027-03-11 16:31-05', '2027-03-11'),
    ('over the clock change', 'America/New_York', 'America/Los_Angeles', '2027-03-13 21:30-08', '2027-03-14 00:05-05', '2027-03-13'),
    ('no zone, 20:00 in New York', NULL, 'America/New_York', '2027-03-10 20:00-05', '2027-03-11 00:05+00', '2027-03-10'),
    ('Lagos host, 22:00 in New York', 'Africa/Lagos', 'America/New_York', '2027-03-10 22:00-05', '2027-03-11 00:05+01', '2027-03-10'),
    ('a whole day apart', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', '2027-03-10 22:00-11', '2027-03-11 00:05+14', '2027-03-10'),
    ('an event further east began on the host''s next day', 'America/Los_Angeles', 'Africa/Lagos', '2027-03-11 00:30+01', '2027-03-10 20:00-08', '2027-03-10'),
    ('and does not hold the day before open', 'America/Los_Angeles', 'Africa/Lagos', '2027-03-11 00:30+01', '2027-03-11 00:05-08', '2027-03-11')) q(what, host, there, starts, at, want) LOOP
    PERFORM pg_temp.home('aw', x.host); PERFORM pg_temp.at('awe', x.starts, x.starts + interval '4 hours', x.there);
    PERFORM pg_temp.eq('A-WEST ' || x.what, (SELECT string_agg(DISTINCT (o AT TIME ZONE public.loyalty_timezone(v))::date::text, ' ') FROM unnest(ARRAY[
      public.loyalty_open_from(v, pg_temp.u('awe'), NULL, true, x.at), public.loyalty_open_from(v, NULL, pg_temp.u('una'), true, x.at), public.loyalty_open_from(v, NULL, NULL, true, x.at)]) o), x.want);
  END LOOP;
  -- Hour by hour it only moves on, so a price never goes back and nothing ended opens again.
  PERFORM setseed(0.5022);
  FOR i IN 1..60 LOOP
    b := zones[1 + floor(random() * 8)]; e := COALESCE(zones[1 + floor(random() * 8)], 'UTC');
    d := (days[1 + floor(random() * 8)]::date + make_interval(hours => floor(random() * 24)::integer)) AT TIME ZONE e;
    PERFORM pg_temp.home('aw', b); PERFORM pg_temp.at('awe', d, d + make_interval(hours => (ARRAY[2,6,30,80])[1 + floor(random() * 4)]), e);
    FOR k IN 1..3 LOOP
      v_was := NULL;
      FOR h IN -60..120 LOOP
        v_at := d + make_interval(hours => h, mins => 7); v_n := v_n + 1;
        v_is := public.loyalty_open_from(v, CASE k WHEN 1 THEN pg_temp.u('awe') END, CASE k WHEN 2 THEN pg_temp.u('una') END, true, v_at);
        IF v_is < v_was THEN v_bad := v_bad || format('[%s %s %s %s] ', b, e, k, v_at); END IF;
        v_was := v_is;
      END LOOP;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.eq('A-FORWARD in ' || v_n || ' hours', left(v_bad, 600), '');
END $t$;

-- Every place that asks about a last day, against a plain sum of the dates.
DO $t$
DECLARE
  zones text[] := ARRAY[NULL, 'Africa/Lagos', 'America/New_York', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London', 'Asia/Kolkata'];
  bz text; ez text; st timestamptz; en timestamptz; lt timestamptz; today date; v_last date; ed date; v_day boolean; v_night boolean; v_on boolean; v_west integer := 0; v_n integer := 0; v_open integer := 0;
  v_bad text := ''; got text; want text; r1 uuid; r2 uuid; g uuid; gv uuid; ago integer; x record;
BEGIN
  PERFORM pg_temp.brand('ar'); PERFORM pg_temp.live('ar', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('ar', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.event('are', 'ar'); PERFORM pg_temp.person('abe'); PERFORM pg_temp.person('bo'); PERFORM pg_temp.person('cy');
  PERFORM pg_temp.stamps('ar', 'abe', 3, 5); PERFORM pg_temp.stamps('ar', 'bo', 3, 5); PERFORM pg_temp.stamps('ar', 'cy', 1, 5);
  PERFORM pg_temp.buy('ara', 'are', 'abe'); PERFORM pg_temp.buy('arc', 'are', 'cy');
  r1 := pg_temp.reward('ar', 'abe'); r2 := pg_temp.reward('ar', 'bo'); g := pg_temp.prog('ar', 'points'); gv := pg_temp.prog('ar', 'visits');
  PERFORM pg_temp.event('arp', 'ar', interval '10 days'); PERFORM pg_temp.buy('arb', 'arp', 'bo', 1, 22000); PERFORM pg_temp.come('arb1', interval '10 days'); PERFORM pg_temp.work();
  PERFORM pg_temp.save('ar', pg_temp.draft('points', NULL, 260));
  SET LOCAL session_replication_role = replica;
  UPDATE public.loyalty_program_versions SET made_at = now() - interval '95 days', starts_at = now() - interval '95 days' WHERE program_id = g AND number = 1;
  UPDATE public.loyalty_program_versions SET made_at = now() - interval '90 days' WHERE program_id = g AND number = 2;
  SET LOCAL session_replication_role = origin;
  PERFORM setseed(0.2205);
  FOR i IN 1..150 LOOP
    bz := zones[1 + floor(random() * 8)]; ez := COALESCE(zones[1 + floor(random() * 8)], 'UTC');
    st := now() + make_interval(mins => floor(random() * 3000)::integer - 2000); en := st + make_interval(hours => (ARRAY[2,4,8,30])[1 + floor(random() * 4)]);
    lt := now() - make_interval(mins => floor(random() * 2400)::integer - 200); ago := 28 + floor(random() * 6)::integer;
    -- One in six is yesterday's last day with an event a day further west half an hour from starting, whatever the time is.
    IF i % 6 = 0 THEN bz := 'Pacific/Kiritimati'; ez := 'Pacific/Pago_Pago'; st := now() + interval '30 minutes'; en := st + interval '4 hours'; lt := now() - interval '24 hours'; END IF;
    -- The sums, from the dates alone.
    today := (now() AT TIME ZONE COALESCE(bz, 'UTC'))::date; v_last := (lt AT TIME ZONE COALESCE(bz, 'UTC'))::date; ed := (st AT TIME ZONE ez)::date;
    v_on := en + interval '12 hours' >= now(); v_day := v_last >= today; v_night := v_on AND ed <= v_last;
    IF v_night AND NOT v_day THEN v_open := v_open + 1; IF st > now() THEN v_west := v_west + 1; END IF; END IF;
    BEGIN
      PERFORM pg_temp.home('ar', bz); PERFORM pg_temp.at('are', st, en, ez); UPDATE public.events SET timezone = ez WHERE id = pg_temp.u('are');
      UPDATE public.loyalty_rewards SET expires_at = lt, first_ends_at = lt WHERE id IN (r1, r2);
      SET LOCAL session_replication_role = replica;
      UPDATE public.loyalty_program_versions SET starts_at = today::timestamp AT TIME ZONE COALESCE(bz, 'UTC') WHERE program_id = g AND number = 2;
      UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '91 days', last_earn_at = lt - make_interval(days => ago), last_use_at = lt, halfway_checked_at = now() WHERE id = g;
      UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '91 days', last_earn_at = lt, last_use_at = now() + interval '60 days', halfway_checked_at = now() WHERE id = gv;
      SET LOCAL session_replication_role = origin;
      got := ''; want := '';
      got := concat_ws(' ', 'prices', (SELECT string_agg((SELECT z->'rewards'->0->>'price' FROM public.loyalty_deal(public.loyalty_version_for(g, q.e, q.a)) z), ',' ORDER BY q.n) FROM (VALUES (1, pg_temp.u('are'), NULL::uuid), (2, NULL, pg_temp.u('abe')), (3, NULL, pg_temp.u('bo'))) q(n, e, a)));
      want := concat_ws(' ', 'prices', CASE WHEN v_on AND ed < today THEN '200,200,260' ELSE '260,260,260' END);
      got := concat_ws(' ', got, 'share', public.loyalty_can_earn(g), public.loyalty_can_earn(gv));
      want := concat_ws(' ', want, 'share', today - (((lt - make_interval(days => ago)) AT TIME ZONE COALESCE(bz, 'UTC'))::date) <= 30, true);
      PERFORM pg_temp.care();
      got := concat_ws(' ', got, 'kept', (SELECT state FROM public.loyalty_rewards WHERE id = r1), 'closing', (SELECT stage FROM public.loyalty_programs WHERE id = g));
      want := concat_ws(' ', want, 'kept', CASE WHEN v_day OR v_night THEN 'ready' ELSE 'expired' END, 'closing', CASE WHEN v_day OR v_night THEN 'closing' ELSE 'closed' END);
      IF v_on AND ed <= (now() AT TIME ZONE ez)::date THEN
        got := concat_ws(' ', got, 'door', (SELECT COALESCE(max(z->>'state'), 'none') = 'ready' FROM jsonb_array_elements(pg_temp.door('ar_scanner', 'are', 'ara1')->'rewards') z WHERE z->>'rewardId' = r1::text), 'give', pg_temp.give('ar_scanner', 'are', r1));
        want := concat_ws(' ', want, 'door', v_day OR v_night, 'give', CASE WHEN v_day OR v_night THEN 'true' ELSE 'expired' END);
      ELSE
        got := concat_ws(' ', got, 'use', pg_temp.use('abe', r1)); want := concat_ws(' ', want, 'use', CASE WHEN v_day OR v_night THEN 'true' ELSE 'expired' END);
      END IF;
      got := concat_ws(' ', got, 'elsewhere', pg_temp.use('bo', r2)); want := concat_ws(' ', want, 'elsewhere', CASE WHEN v_day THEN 'true' ELSE 'expired' END);
      PERFORM pg_temp.come('arc1'); PERFORM pg_temp.work();
      got := concat_ws(' ', got, 'earned', pg_temp.has('ar', 'cy')); want := concat_ws(' ', want, 'earned', CASE WHEN ed <= v_last OR clock_timestamp() < lt THEN 2 ELSE 1 END);
      RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN v_n := v_n + 1;
      IF got <> want THEN v_bad := v_bad || format(E'\n#%s host %s event %s %s..%s last %s\n  got  %s\n  want %s', i, bz, ez, st, en, lt, got, want); END IF;
    END;
  END LOOP;
  PERFORM pg_temp.eq('A-RANDOM ' || v_n || ' hosts and events', left(v_bad, 2500), '');
  PERFORM pg_temp.ok('A-RANDOM reaches the nights that matter: ' || v_open || ', not begun ' || v_west, v_open >= 25 AND v_west >= 25);
END $t$;

-- ── A visit remembered after the last day to earn ───────────────────────────
DO $t$
DECLARE z text := pg_temp.zone(20); v uuid; h uuid; r jsonb; q text; x record; y text; v_yes text;
BEGIN
  PERFORM pg_temp.brand('l'); PERFORM pg_temp.home('l', z); PERFORM pg_temp.live('l', pg_temp.draft('visits', 9)); v := pg_temp.prog('l', 'visits');
  UPDATE public.loyalty_programs SET started_at = now() - interval '200 days' WHERE id = v;
  FOREACH q IN ARRAY ARRAY['lea','lil','lyn','lux','lex'] LOOP PERFORM pg_temp.person(q); PERFORM pg_temp.stamps('l', q, 1, 100); END LOOP;
  h := pg_temp.holder('l', 'lea');
  q := 'public.loyalty_entry_by_hand(%L, ''add'', %L, ''Was there'')';
  PERFORM pg_temp.eq('L-LIVE ninety days while it runs', pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', -90)))) || ' ' || pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', -91)))), 'true too_late');
  PERFORM pg_temp.stage('l', 'visits', 'close');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('l', 5, '09:00') WHERE id = v;
  PERFORM pg_temp.eq('L-CLOSING and while it can still earn', pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', -80)))), 'true');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('l', -10, '09:00') WHERE id = v;
  FOR x IN SELECT * FROM (VALUES ('the last day', -10, 'true'), ('thirty days back', -30, 'true'), ('thirty-one', -31, 'too_late'), ('the day after the last', -9, 'too_late'), ('today', 0, 'too_late')) y(what, d, want) LOOP
    PERFORM pg_temp.eq('L-HAND ' || x.what, pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', x.d)))), x.want);
  END LOOP;
  PERFORM pg_temp.eq('L-WORDS', (SELECT string_agg(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', d)))->>'message', ' | ' ORDER BY d) FROM (VALUES (-31), (-9)) y(d)),
    format('The last day to earn was %1$s. A visit up to then can be added for 30 days after the visit. | The last day to earn was %1$s, so a later visit can’t be added.', public.loyalty_day_words(pg_temp.day('l', -10)::date)));
  -- One taken off goes back on by the same rule.
  r := pg_temp.as_a('l_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong night'')', h, pg_temp.day('l', -80)));
  PERFORM pg_temp.eq('L-BACK too late to put back', (r->>'ok') || ' ' || pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', -80)))) || ' ' || pg_temp.has('l', 'lea'), 'true too_late 4');
  -- By request.
  PERFORM pg_temp.as_a('lil', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('l'), pg_temp.day('l', -10)));
  PERFORM pg_temp.as_a('lyn', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('l'), pg_temp.day('l', -10)));
  UPDATE public.loyalty_requests SET visit_on = pg_temp.day('l', -31)::date WHERE account_id = pg_temp.u('lyn');
  PERFORM pg_temp.eq('L-ASKED', (SELECT string_agg(pg_temp.code(pg_temp.as_a('l_owner', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')', y.id))) || pg_temp.has('l', y.who), ' ' ORDER BY y.who)
    FROM (SELECT t.id, k.tag AS who FROM public.loyalty_requests t JOIN k ON k.id = t.account_id WHERE t.card_id = pg_temp.card('l')) y), 'true2 too_late1');
  -- What counts is when they asked: in time, the answer can come later.
  FOREACH y IN ARRAY ARRAY['qa','qb','qc','qd','qe','qf'] LOOP PERFORM pg_temp.person(y); PERFORM pg_temp.stamps('l', y, 1, 100); END LOOP;
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('l', -40, '09:00') WHERE id = v;
  PERFORM pg_temp.ok('L-SHARE nobody has asked, nothing can be added', NOT public.loyalty_can_earn(v));
  INSERT INTO public.loyalty_requests(account_id, card_id, visit_on, created_at) SELECT pg_temp.u(a), pg_temp.card('l'), pg_temp.day('l', d)::date, pg_temp.t('l', d + n, '12:00') FROM (VALUES ('qb', -45, 31), ('qc', -39, 10)) q(a, d, n);
  PERFORM pg_temp.ok('L-SHARE asked too late, or about a day after the last, is not counted', NOT public.loyalty_can_earn(v));
  INSERT INTO public.loyalty_requests(account_id, card_id, visit_on, created_at) SELECT pg_temp.u(a), pg_temp.card('l'), pg_temp.day('l', d)::date, pg_temp.t('l', d + n, '23:59') FROM (VALUES ('qa', -40, 29), ('qd', -95, 30), ('qe', -40, 5), ('qf', -41, 5)) q(a, d, n);
  PERFORM pg_temp.ok('L-SHARE one asked in time is, until it is answered', public.loyalty_can_earn(v));
  PERFORM pg_temp.eq('L-WAITING every open question is on the host''s card and in the list', (pg_temp.as_a('l_owner', format('public.loyalty_host_card(%L)', pg_temp.u('l')))->'card'->>'openRequests') || ' ' ||
    (SELECT count(*) FROM jsonb_array_elements(pg_temp.as_a('l_owner', format('public.loyalty_request(''list'', p_brand_id => %L)', pg_temp.u('l')))->'requests') w WHERE w->>'answer' IS NULL), '7 7');
  v_yes := 'public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')';
  PERFORM pg_temp.eq('L-IN-TIME ' || n.what, pg_temp.code(pg_temp.as_a('l_owner', format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u(n.a) AND answer IS NULL)))) || ' ' || pg_temp.has('l', n.a), n.want) FROM (VALUES
    ('asked on day 29, answered on day 40', 'qa', 'true 2'), ('asked on day 31', 'qb', 'too_late 1'), ('about a day after the last', 'qc', 'too_late 1'), ('asked on day 30, answered on day 95', 'qd', 'true 2')) n(what, a, want);
  PERFORM pg_temp.eq('L-IN-TIME a second yes adds nothing', pg_temp.code(pg_temp.as_a('l_owner', format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('qa'))))) || ' ' || pg_temp.has('l', 'qa'), 'already_answered 2');
  PERFORM pg_temp.eq('L-IN-TIME by hand it is still too late', pg_temp.code(pg_temp.as_a('l_owner', format(q, pg_temp.holder('l', 'qe'), pg_temp.day('l', -40)))) || ' ' || pg_temp.has('l', 'qe'), 'too_late 1');
  -- With a ticket for that day, the ticket is what counts.
  PERFORM pg_temp.event('lq', 'l', interval '41 days'); PERFORM pg_temp.at('lq', pg_temp.t('l', -41, '18:00'), pg_temp.t('l', -41, '22:00'), z); PERFORM pg_temp.buy('lqf', 'lq', 'qf');
  PERFORM pg_temp.eq('L-IN-TIME on the ticket they had', pg_temp.code(pg_temp.as_a('l_owner', format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('qf'))))) || ' ' || pg_temp.has('l', 'qf'), 'true 2');
  PERFORM pg_temp.eq('L-IN-TIME and nothing beside it', (SELECT string_agg(z.kind || ' ' || z.stands, ' ') FROM public.loyalty_sources z JOIN public.loyalty_visits y ON y.id = z.visit_id WHERE y.holder_id = pg_temp.holder('l', 'qf') AND y.host_day = pg_temp.day('l', -41)::date), 'ticket true');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('l', -10, '09:00') WHERE id = v;
  -- An old ticket marked today: by the event's day.
  PERFORM pg_temp.event('l20', 'l', interval '20 days'); PERFORM pg_temp.event('l45', 'l', interval '45 days');
  PERFORM pg_temp.buy('lx', 'l20', 'lux'); PERFORM pg_temp.buy('ly', 'l45', 'lex'); PERFORM pg_temp.come('lx1'); PERFORM pg_temp.come('ly1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('L-TICKET twenty days on, and forty-five', pg_temp.has('l', 'lux') || ' ' || pg_temp.has('l', 'lex'), '2 1');
  -- Closed is closed.
  -- One said no to by someone who then deletes their account.
  PERFORM pg_temp.as_a('l_owner', replace(format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('qb'))), 'added', 'not_found'));
  UPDATE public.loyalty_requests SET answered_by = NULL WHERE account_id = pg_temp.u('qb') AND answer = 'not_found';
  UPDATE public.loyalty_programs SET last_use_at = pg_temp.t('l', -1, '09:00') WHERE id = v;
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('L-CLOSED a question still open is answered, and says why', (SELECT stage FROM public.loyalty_programs WHERE id = v) || ' ' || (SELECT answer FROM public.loyalty_requests WHERE account_id = pg_temp.u('qe')) || ' ' || pg_temp.told('qe', 'request_answered'),
    format('closed not_found Lantern Room’s program has ended, so a stamp for %s can’t be added.', public.loyalty_day_words(pg_temp.day('l', -40)::date)));
  PERFORM pg_temp.eq('L-CLOSED a yes after that adds nothing', pg_temp.code(pg_temp.as_a('l_owner', format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('qe'))))) || ' ' || pg_temp.has('l', 'qe'), 'already_answered 1');
  PERFORM pg_temp.eq('L-ENDED the card says the program ended it', (SELECT jsonb_agg(w - 'requestId' - 'askedAt')::text FROM jsonb_array_elements(pg_temp.as_a('qe', format('public.loyalty_card(%L)', pg_temp.card('l')))->'card'->'requests') w),
    jsonb_build_array(jsonb_build_object('visitOn', pg_temp.day('l', -40), 'words', NULL, 'answer', 'not_found', 'name', NULL, 'endedByClosing', true))::text);
  PERFORM pg_temp.eq('L-ENDED not one a person said no to, even once that person is gone, nor a yes', (SELECT string_agg((w->>'answer') || ' ' || (w ? 'endedByClosing'), ', ' ORDER BY w->>'answer') FROM unnest(ARRAY['qa','qb']) a, jsonb_array_elements(pg_temp.as_a(a, format('public.loyalty_card(%L)', pg_temp.card('l')))->'card'->'requests') w), 'added false, not_found false');
  UPDATE public.loyalty_requests SET answer = NULL, answered_at = NULL, ended_by_closing = false WHERE account_id = pg_temp.u('qe');
  PERFORM pg_temp.eq('L-CLOSED even one that was left open', pg_temp.code(pg_temp.as_a('l_owner', format(v_yes, (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('qe'))))) || ' ' || pg_temp.has('l', 'qe'), 'wrong_stage 1');
  PERFORM pg_temp.eq('L-CLOSED and nobody can ask any more', pg_temp.code(pg_temp.as_a('lea', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('l'), pg_temp.day('l', -3)))), 'wrong_stage');
  PERFORM pg_temp.eq('L-CLOSED', pg_temp.code(pg_temp.as_a('l_owner', format(q, h, pg_temp.day('l', -11)))), 'wrong_stage');
END $t$;

-- ── When the loyalty tables look empty ──────────────────────────────────────
-- A clean-up that runs while the only rows are deleted or not saved yet leaves
-- the planner believing there are none, until the next one, and then every
-- index looks as good as any other. This puts the tables in that state on
-- purpose (what ANALYZE writes down stays, the deletes are undone) and counts
-- the rows each call reads: seconds would depend on the machine. The guests go
-- again, and everything below runs in that state too.
CREATE FUNCTION pg_temp.rows_read() RETURNS bigint LANGUAGE sql AS $f$
  SELECT sum(seq_tup_read + COALESCE(idx_tup_fetch, 0))::bigint FROM pg_stat_xact_user_tables WHERE relname IN ('loyalty_holders','loyalty_balances','loyalty_visits','loyalty_sources','loyalty_entries','loyalty_rewards','loyalty_reward_events','loyalty_messages')
$f$;
DO $t$
DECLARE x record; v bigint; y text; z record; v_said text; v_much text := '';
BEGIN
  BEGIN
  PERFORM pg_temp.brand('le'); PERFORM pg_temp.live('le', pg_temp.draft('visits', 10)); PERFORM pg_temp.live('le', pg_temp.draft('points', NULL, 200)); PERFORM pg_temp.event('lee', 'le', interval '30 hours'); PERFORM pg_temp.event('lef', 'le', interval '2 hours');
  PERFORM pg_temp.person('le_z'); PERFORM pg_temp.buy('le_zo', 'lee', 'le_z'); PERFORM pg_temp.come('le_zo1', interval '29 hours'); PERFORM pg_temp.work();
  -- 1,200 more like that one, every third with a check-in that was undone: a table of a few pages is quicker read whole, and that is fine.
  SET LOCAL session_replication_role = replica;
  CREATE TEMP TABLE le ON COMMIT DROP AS SELECT n, gen_random_uuid() AS u, gen_random_uuid() AS h, gen_random_uuid() AS o, gen_random_uuid() AS t FROM generate_series(1, 1200) n;
  INSERT INTO auth.users(id, email) SELECT u, 'le' || n || '@guestmail.co' FROM le;
  INSERT INTO public.orders SELECT (jsonb_populate_record(s, jsonb_build_object('id', o, 'buyer_user_id', u))).* FROM public.orders s, le WHERE s.id = pg_temp.u('le_zo');
  INSERT INTO public.tickets SELECT (jsonb_populate_record(s, jsonb_build_object('id', t, 'order_id', o, 'qr_code', 'q' || t))).* FROM public.tickets s, le WHERE s.id = pg_temp.u('le_zo1');
  INSERT INTO public.loyalty_holders SELECT (jsonb_populate_record(s, jsonb_build_object('id', h, 'account_id', u))).* FROM public.loyalty_holders s, le WHERE s.id = pg_temp.holder('le', 'le_z');
  INSERT INTO public.loyalty_balances SELECT (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'holder_id', h))).* FROM public.loyalty_balances s, le WHERE s.holder_id = pg_temp.holder('le', 'le_z');
  CREATE TEMP TABLE lv ON COMMIT DROP AS SELECT le.*, v.id AS old, gen_random_uuid() AS new FROM public.loyalty_visits v, le WHERE v.holder_id = pg_temp.holder('le', 'le_z');
  INSERT INTO public.loyalty_visits SELECT (jsonb_populate_record(s, jsonb_build_object('id', new, 'holder_id', h))).* FROM public.loyalty_visits s JOIN lv ON lv.old = s.id;
  INSERT INTO public.loyalty_sources SELECT (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'visit_id', new, 'subject_id', t, 'stands', n % 3 > 0))).* FROM public.loyalty_sources s JOIN lv ON lv.old = s.visit_id;
  INSERT INTO k SELECT 'le_p' || n, u FROM le WHERE n <= 3;
  -- Three hundred of them have a ticket for tonight as well, and everyone has a reward waiting.
  CREATE TEMP TABLE lf ON COMMIT DROP AS SELECT n, u, h, gen_random_uuid() AS o, gen_random_uuid() AS t FROM le WHERE n <= 300;
  INSERT INTO public.orders SELECT (jsonb_populate_record(s, jsonb_build_object('id', o, 'buyer_user_id', u, 'event_id', pg_temp.u('lef')))).* FROM public.orders s, lf WHERE s.id = pg_temp.u('le_zo');
  INSERT INTO public.tickets SELECT (jsonb_populate_record(s, jsonb_build_object('id', t, 'order_id', o, 'event_id', pg_temp.u('lef'), 'event_date_id', (SELECT id FROM public.event_dates WHERE event_id = pg_temp.u('lef')), 'ticket_type_id', (SELECT id FROM public.ticket_types WHERE event_id = pg_temp.u('lef')),
    'qr_code', 'q' || t, 'status', 'valid', 'used_at', NULL))).* FROM public.tickets s, lf WHERE s.id = pg_temp.u('le_zo1');
  INSERT INTO public.loyalty_rewards(holder_id, balance_id, program_id, version_id, round, state, reward, promise, worth_minor, currency, expires_at, first_ends_at)
    SELECT b.holder_id, b.id, g.id, g.live_version_id, 1, 'ready', b.promise->'rewards'->0, b.promise, 1500, 'USD', now() + interval '5 days', now() + interval '5 days' FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id AND g.kind = 'visits' WHERE g.card_id = pg_temp.card('le');
  UPDATE public.loyalty_balances SET round = 2 WHERE program_id = pg_temp.prog('le', 'visits');
  -- The first of them has been 40 times before.
  CREATE TEMP TABLE lw ON COMMIT DROP AS SELECT lv.new AS old, gen_random_uuid() AS new, d FROM lv, generate_series(1, 40) d WHERE n = 1;
  INSERT INTO public.loyalty_visits SELECT (jsonb_populate_record(s, jsonb_build_object('id', new, 'host_day', s.host_day - d))).* FROM public.loyalty_visits s JOIN lw ON lw.old = s.id;
  INSERT INTO public.loyalty_sources SELECT (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'visit_id', new, 'subject_id', gen_random_uuid(), 'stands', true))).* FROM public.loyalty_sources s JOIN lw ON lw.old = s.visit_id;
  BEGIN
    FOREACH y IN ARRAY ARRAY['holders','balances','visits','sources','entries','rewards','queue','messages'] LOOP
      EXECUTE format('DELETE FROM public.%I', 'loyalty_' || y); EXECUTE format('ANALYZE public.%I', 'loyalty_' || y);
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.eq('LOOKS-EMPTY to the planner, with 1,200 guests in it', (SELECT string_agg(c.relname, ' ' ORDER BY c.relname) FROM pg_class c WHERE c.reltuples = 0 AND c.relpages > 0
    AND c.oid IN ('public.loyalty_holders'::regclass,'public.loyalty_balances'::regclass,'public.loyalty_visits'::regclass,'public.loyalty_sources'::regclass)), 'loyalty_balances loyalty_holders loyalty_sources loyalty_visits');
  FOR x IN SELECT * FROM (VALUES
      ('host card', 80000, format('public.loyalty_host_card(%L)', pg_temp.u('le'))),
      ('who came', 40000, format('public.loyalty_attendance(%L)', pg_temp.u('lee'))),
      ('people', 300000, format('public.loyalty_people(%L)', pg_temp.u('le'))),
      ('one person', 8000, format('public.loyalty_person(%L, true)', pg_temp.holder('le', 'le_p1'))),
      ('their card', 8000, format('public.loyalty_guest_card(%L)', pg_temp.holder('le', 'le_p1'))),
      ('visit dates', 5000, format('public.loyalty_visit_dates(%L)', pg_temp.holder('le', 'le_p1'))),
      ('rounds', 5000, format('public.loyalty_settle_rounds((SELECT id FROM public.loyalty_balances WHERE holder_id = %L LIMIT 1))', pg_temp.holder('le', 'le_p1'))),
      ('the daily comparison', 500000, format('public.loyalty_nightly_check(%L)', pg_temp.card('le'))),
      ('the daily round', 50000, format('public.loyalty_care_card(%L)', pg_temp.card('le'))),
      ('a pause', 50000, format('(SELECT count(*) FROM public.loyalty_stop_clock(%1$L), public.loyalty_start_clock(%1$L))', pg_temp.card('le'))),
      ('deleting the brand', 50000, format('public.loyalty_delete_blocker(%L)', pg_temp.u('le'))),
      ('closing', 50000, format('public.loyalty_close_program(%L)', pg_temp.prog('le', 'visits')))) q(what, most, call) LOOP
    v := pg_temp.rows_read();
    IF x.call ~ 'host_card|attendance|people' THEN PERFORM pg_temp.as_a('le_owner', x.call); ELSE EXECUTE 'SELECT ' || x.call; END IF;
    v := pg_temp.rows_read() - v;
    IF v > x.most THEN v_much := v_much || format('%s read %s rows; ', x.what, v); END IF;
  END LOOP;
  -- What is about one guest, for ten of them: 120 rows each. Going through everyone to find one would be 600 or so.
  UPDATE public.loyalty_programs SET stage = 'live', closing_from = NULL, closing_at = NULL, new_people_until = NULL, last_earn_at = NULL, last_use_at = NULL WHERE id = pg_temp.prog('le', 'visits');
  CREATE TEMP TABLE lg ON COMMIT DROP AS SELECT lf.*, b.id AS b, r.id AS r FROM lf JOIN public.loyalty_balances b ON b.holder_id = lf.h AND b.program_id = pg_temp.prog('le', 'visits') JOIN public.loyalty_rewards r ON r.balance_id = b.id WHERE lf.n BETWEEN 11 AND 20;
  UPDATE public.tickets SET status = 'used', used_at = now() WHERE id IN (SELECT t FROM lg WHERE n > 15);
  FOR x IN SELECT * FROM (VALUES
      ('would a tick count', NULL, format('public.loyalty_can_tick(%L, %%1$L, %L, NULL, current_date, now())', pg_temp.card('le'), pg_temp.u('lef')), 'true'),
      ('finding a card', NULL, format('(public.loyalty_hold_card(%L, %%1$L)).account_id = %%1$L::uuid', pg_temp.card('le')), 'true'),
      ('a check-in', NULL, 'public.loyalty_reconcile(''ticket'', %3$L) IN (''counted'', ''not_checked_in'')', 'true'),
      ('a tick', NULL, format('public.loyalty_tick(%L, %%1$L, ''ticket'', %%3$L, current_date, now(), %L, NULL)', pg_temp.card('le'), pg_temp.u('le_owner')), ''),
      ('the door', NULL, format('(public.loyalty_door_view(%L, %%1$L, false)->>''state'') = ''reward''', pg_temp.u('lef')), 'true'),
      ('are they here', NULL, format('public.loyalty_is_here(%L, %%1$L)', pg_temp.u('le')), 'false'),
      ('a check-in taken back', NULL, 'public.loyalty_unsay(%2$L, current_date)', ''),
      ('a day with a stamp', NULL, 'public.loyalty_day_has_stamp(%2$L, current_date - 400)', 'false'),
      ('one reward', NULL, 'public.loyalty_guest_reward(%4$L)->>''state''', 'ready'),
      ('the last hold', NULL, 'public.loyalty_last_hold(%2$L)', NULL),
      ('their list', 'x', 'public.my_loyalty_cards()', NULL),
      ('their own card', 'x', format('public.loyalty_card(%L)', pg_temp.card('le')), NULL),
      ('the event page', 'x', format('public.loyalty_offer(%L, %L)', pg_temp.u('le'), pg_temp.u('lef')), NULL),
      ('asking about a visit', 'x', format('public.loyalty_request(''ask'', %L, current_date - 1, ''Hi'')', pg_temp.card('le')), NULL),
      ('Use', 'x', 'public.loyalty_reward_use(%4$L)', NULL),
      ('Use points', 'x', format('public.loyalty_reward_use(NULL, %L, ''x'')', pg_temp.prog('le', 'points')), NULL)) q(what, who, call, want) LOOP
    v := 0; v_said := NULL;
    FOR z IN SELECT * FROM lg ORDER BY n LOOP
      v := v - pg_temp.rows_read(); y := format(x.call, z.u, z.h, z.t, z.r);
      IF x.who IS NULL THEN EXECUTE 'SELECT ' || y INTO y; IF y IS DISTINCT FROM x.want AND x.want IS NOT NULL AND x.want <> '' THEN v_said := y; END IF;
      ELSE UPDATE k SET id = z.u WHERE tag = 'le_p1'; PERFORM pg_temp.as_a('le_p1', y); END IF;
      v := v + pg_temp.rows_read();
    END LOOP;
    IF v > 1200 OR v_said IS NOT NULL THEN v_much := v_much || format('%s, for ten guests, read %s rows%s; ', x.what, v, ' and said ' || v_said); END IF;
  END LOOP;
  RAISE EXCEPTION USING ERRCODE = 'ZZ003', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'ZZ003' THEN NULL;
  END;
  PERFORM pg_temp.eq('LOOKS-EMPTY and still nobody reads more than they need', v_much, '');
END $t$;

-- ── Who came: the number is the list, and the list is what a tick does ──────
DO $t$
DECLARE r jsonb; v uuid; v_bad text := ''; v_can boolean; v_did boolean; v_wait integer; v_list integer; v_n integer := 0; v_yes integer := 0; v_no integer := 0; v_q text; y text; v_was bigint; v_sources text;
  who text[] := ARRAY['g_plain','g_card','g_came','g_late','g_off','g_back','g_undone','g_event_manager','g_intern','g_block'];
BEGIN
  PERFORM pg_temp.brand('g'); PERFORM pg_temp.live('g', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('g', pg_temp.draft('points', NULL, 200)); PERFORM pg_temp.event('ge', 'g', interval '30 hours');
  FOREACH y IN ARRAY who LOOP
    IF y <> 'g_event_manager' THEN PERFORM pg_temp.person(y); END IF;
    PERFORM pg_temp.buy(y || '_o', 'ge', y);
  END LOOP;
  UPDATE public.admin_internal_accounts SET is_internal = true WHERE user_id = pg_temp.u('g_intern');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('g_block'), pg_temp.u('g_owner'));
  PERFORM pg_temp.stamps('g', 'g_card', 2, 6);
  v_q := format('public.loyalty_attendance(%L)', pg_temp.u('ge'));
  r := pg_temp.as_a('g_owner', v_q)->'attendance'->'guests';
  PERFORM pg_temp.eq('G-TEAM not the team, Mingla''s own, or someone who blocked the host', (SELECT string_agg(k.tag, ' ' ORDER BY k.tag) FROM jsonb_array_elements(r) x JOIN k ON 'ticket:' || k.id = x->>'ref' WHERE NOT (x->>'canStamp')::boolean), 'g_block_o1 g_event_manager_o1 g_intern_o1');
  PERFORM pg_temp.eq('G-TEAM and the number says the same', pg_temp.as_a('g_owner', format('public.loyalty_host_card(%L)', pg_temp.u('g')))->'card'->'whoCame'->0->>'waiting', '7');
  -- Asked for a whole list at once, Mingla's own are the ones admin says they are.
  FOREACH y IN ARRAY ARRAY['i_signin','i_profile','i_business','i_guest','i_said_no','i_said_yes'] LOOP PERFORM pg_temp.person(y); END LOOP;
  DELETE FROM public.admin_internal_accounts WHERE user_id IN (SELECT id FROM k WHERE tag IN ('i_signin','i_profile','i_business','i_guest'));
  UPDATE auth.users u SET email = k.tag || CASE WHEN k.tag IN ('i_signin','i_said_no') THEN '@usemingla.com' ELSE '@guestmail.co' END FROM k WHERE k.id = u.id AND k.tag LIKE 'i\_%';
  UPDATE public.profiles p SET email = k.tag || CASE WHEN k.tag = 'i_profile' THEN '@usemingla.com' ELSE '@guestmail.co' END FROM k WHERE k.id = p.id AND k.tag LIKE 'i\_%';
  INSERT INTO public.creator_accounts(id, email, display_name) VALUES (pg_temp.u('i_business'), 'i_business@usemingla.com', 'Business') ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
  UPDATE public.admin_internal_accounts SET is_internal = true WHERE user_id = pg_temp.u('i_said_yes');
  PERFORM pg_temp.eq('G-OWN', (SELECT string_agg(k.tag, ' ' ORDER BY k.tag) FROM k JOIN public.loyalty_who_may_earn(pg_temp.u('g'), pg_temp.u('ge'), ARRAY(SELECT id FROM k WHERE tag LIKE 'i\_%')) w ON w = k.id), 'i_guest i_said_no');
  -- loyalty_who_are only asks the rule about addresses with one of its five words in them. A changed rule needs them checked again.
  PERFORM pg_temp.eq('G-WORDS the rule is the one those words were taken from', (SELECT md5(regexp_replace(prosrc, '\s+', ' ', 'g')) FROM pg_proc WHERE oid = 'public.admin_internal_email_rule(text)'::regprocedure), '2db531cb4e9cd812d449384cc49306de');
  PERFORM pg_temp.eq('G-WORDS nothing the rule says yes to is without one', (SELECT string_agg(e, ' ') FROM unnest(ARRAY['a@usemingla.com','a@example.com','a@example.org','a@example.net','a@cloudtestlabaccounts.com','a@x.test','a@x.invalid','a@x.example','a@x.localhost','TESTer@x.co','jo.test@x.co','jo+test7@x.co',' Test@x.co ']) e
    WHERE NOT public.admin_internal_email_rule(e) OR e !~* (SELECT (regexp_match(prosrc, '~\* ''([a-z|]+)'''))[1] FROM pg_proc WHERE proname = 'loyalty_who_are')), NULL);
  PERFORM pg_temp.eq('G-OWN as admin says', (SELECT string_agg(k.tag, ' ' ORDER BY k.tag) FROM k WHERE k.tag LIKE 'i\_%' AND NOT public.admin_account_is_internal(k.id)), 'i_guest i_said_no');
  -- Everything that can have happened to a guest, on programs of every kind.
  PERFORM pg_temp.come('g_came_o1', interval '29 hours'); PERFORM pg_temp.come('g_off_o1', interval '29 hours'); PERFORM pg_temp.come('g_undone_o1', interval '29 hours'); PERFORM pg_temp.work();
  PERFORM pg_temp.as_a('g_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong'')', pg_temp.holder('g', 'g_off'), (SELECT host_day FROM public.loyalty_visits WHERE holder_id = pg_temp.holder('g', 'g_off') LIMIT 1)));
  PERFORM pg_temp.uncome('g_undone_o1'); PERFORM pg_temp.refund('g_back_o', 2000); PERFORM pg_temp.work();
  PERFORM pg_temp.come('g_late_o1', interval '29 hours');
  -- More who are checked in and not counted yet: other times, a card or none, one of the team, two passed on since, one by someone with a card.
  FOREACH y IN ARRAY ARRAY['g_l1','g_l2','g_l3','g_l4','g_l5','g_l6','g_heir','g_heir2'] LOOP PERFORM pg_temp.person(y); END LOOP;
  PERFORM pg_temp.stamps('g', 'g_l3', 2, 6); PERFORM pg_temp.stamps('g', 'g_l4', 2, 6); PERFORM pg_temp.stamps('g', 'g_l5', 2, 6);
  FOREACH y IN ARRAY ARRAY['g_l1','g_l2','g_l3','g_l4','g_l5','g_l6','g_finance_manager'] LOOP PERFORM pg_temp.buy(y || '_o', 'ge', y); who := who || y; END LOOP;
  PERFORM pg_temp.come('g_l1_o1', interval '29 hours'); PERFORM pg_temp.come('g_l2_o1', interval '27 hours'); PERFORM pg_temp.come('g_l3_o1', interval '29 hours'); PERFORM pg_temp.come('g_l5_o1', interval '29 hours'); PERFORM pg_temp.come('g_l6_o1', interval '27 hours'); PERFORM pg_temp.come('g_l4_o1', interval '20 minutes'); PERFORM pg_temp.come('g_finance_manager_o1', interval '29 hours');
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('g_heir') WHERE id = pg_temp.u('g_l2_o1');
  UPDATE public.tickets SET transfer_state = 'claimed', holder_user_id = pg_temp.u('g_heir2') WHERE id = pg_temp.u('g_l5_o1');
  INSERT INTO public.loyalty_pauses(card_id, from_at, to_at) VALUES (pg_temp.card('g'), now() - interval '40 minutes', now() - interval '10 minutes');
  PERFORM setseed(0.77);
  FOR i IN 1..60 LOOP
    BEGIN
      FOR v IN SELECT id FROM public.loyalty_programs WHERE card_id = pg_temp.card('g') LOOP
        UPDATE public.loyalty_programs SET started_at = now() - (ARRAY[interval '40 days', '31 hours', '29 hours 30 minutes', '28 hours', '2 hours'])[1 + floor(random() * 5)] WHERE id = v;
        CASE floor(random() * 4)::integer
          WHEN 1 THEN UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'host', new_people_until = now() - (ARRAY[interval '50 hours', '28 hours', '1 hour'])[1 + floor(random() * 3)] WHERE id = v;
          WHEN 2 THEN UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '90 days', new_people_until = now() - interval '50 hours', last_earn_at = now() - (ARRAY[interval '80 hours', '30 hours', '-2 days'])[1 + floor(random() * 3)], last_use_at = now() + interval '90 days' WHERE id = v;
          ELSE NULL;
        END CASE;
      END LOOP;
      r := pg_temp.as_a('g_owner', v_q)->'attendance'->'guests';
      v_wait := COALESCE((pg_temp.as_a('g_owner', format('public.loyalty_host_card(%L)', pg_temp.u('g')))->'card'->'whoCame'->0->>'waiting')::integer, 0);
      SELECT count(*) INTO v_list FROM jsonb_array_elements(r) x WHERE (x->>'canStamp')::boolean AND NOT (x->>'stamped')::boolean;
      IF v_wait <> v_list THEN v_bad := v_bad || format('[#%s number %s list %s] ', i, v_wait, v_list); END IF;
      v_bad := v_bad || COALESCE((SELECT format('[#%s reason %s] ', i, x) FROM jsonb_array_elements(r) x WHERE NOT x ? 'whyNot' OR (jsonb_typeof(x->'whyNot') = 'null') <> ((x->>'canStamp')::boolean OR (x->>'stamped')::boolean)
        OR x->>'ref' = 'ticket:' || pg_temp.u('g_block_o1') AND x->>'whyNot' NOT IN ('before_start','does_not_count') LIMIT 1), '');
      FOREACH y IN ARRAY who LOOP
        v_can := (SELECT (x->>'canStamp')::boolean FROM jsonb_array_elements(r) x WHERE x->>'ref' = 'ticket:' || pg_temp.u(y || '_o1'));
        BEGIN
          v_sources := (SELECT string_agg(s.program_id || ':' || s.earned, ',' ORDER BY s.program_id) FROM public.loyalty_sources s WHERE s.kind = 'ticket' AND s.subject_id = pg_temp.u(y || '_o1') AND s.stands);
          PERFORM pg_temp.as_a('g_owner', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('ge'), 'ticket:' || pg_temp.u(y || '_o1')));
          v_did := v_sources IS DISTINCT FROM (SELECT string_agg(s.program_id || ':' || s.earned, ',' ORDER BY s.program_id) FROM public.loyalty_sources s WHERE s.kind = 'ticket' AND s.subject_id = pg_temp.u(y || '_o1') AND s.stands);
          RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
        EXCEPTION WHEN SQLSTATE 'ZZ002' THEN v_n := v_n + 1; IF v_did THEN v_yes := v_yes + 1; ELSE v_no := v_no + 1; END IF;
          IF v_can IS DISTINCT FROM v_did THEN v_bad := v_bad || format('[#%s %s can %s did %s %s] ', i, y, v_can, v_did, (SELECT string_agg(kind || ' ' || stage || ' ' || (now() - started_at) || ' ' || COALESCE((now() - last_earn_at)::text, '-'), '; ') FROM public.loyalty_programs WHERE card_id = pg_temp.card('g'))); END IF;
        END;
      END LOOP;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.eq('G-RANDOM ' || v_n || ' ticks', left(v_bad, 2500), '');
  PERFORM pg_temp.ok('G-RANDOM both ways: ' || v_yes || ' landed, ' || v_no || ' did nothing', v_yes > 50 AND v_no > 50);
  PERFORM pg_temp.stage('g', 'visits', 'stop'); PERFORM pg_temp.stage('g', 'points', 'close');
  PERFORM pg_temp.eq('G-STOPPING still asks about those with a card', (pg_temp.as_a('g_owner', format('public.loyalty_host_card(%L)', pg_temp.u('g')))->'card'->'whoCame'->0->>'waiting' IS NOT NULL)::text, 'true');
END $t$;

-- ── Why a tick would add nothing ────────────────────────────────────────────
CREATE FUNCTION pg_temp.why(p_who text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(split_part(k.tag, '_', 2) || ' ' || COALESCE(x->>'whyNot', '-'), ', ' ORDER BY k.tag) FROM jsonb_array_elements(pg_temp.as_a(p_who, format('public.loyalty_attendance(%L)', pg_temp.u('ye')))->'attendance'->'guests') x JOIN k ON 'ticket:' || k.id = x->>'ref' $f$;
DO $t$
DECLARE y text; v jsonb;
BEGIN
  PERFORM pg_temp.brand('y'); PERFORM pg_temp.live('y', pg_temp.draft('visits', 6)); PERFORM pg_temp.event('ye', 'y', interval '30 hours');
  INSERT INTO k VALUES ('ye:next', gen_random_uuid());
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master, occurrence_key) VALUES (pg_temp.u('ye:next'), pg_temp.u('ye'), now() + interval '6 days', now() + interval '6 days 4 hours', 'UTC', false, 'two');
  FOREACH y IN ARRAY ARRAY['back','block','came','intern','next','none','plain'] LOOP PERFORM pg_temp.person('y_' || y); END LOOP;
  FOREACH y IN ARRAY ARRAY['back','block','came','event_manager','finance_manager','intern','next','none','owner','plain'] LOOP PERFORM pg_temp.buy('y_' || replace(y, '_', '') || '_', 'ye', 'y_' || y); END LOOP;
  UPDATE public.orders SET event_date_id = pg_temp.u('ye:next') WHERE id = pg_temp.u('y_next_');
  UPDATE public.admin_internal_accounts SET is_internal = true WHERE user_id = pg_temp.u('y_intern');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('y_block'), pg_temp.u('y_owner')), (pg_temp.u('y_finance_manager'), pg_temp.u('y_owner'));
  SET LOCAL session_replication_role = replica; UPDATE public.orders SET buyer_user_id = NULL WHERE id = pg_temp.u('y_none_'); SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.come('y_came_1', interval '29 hours'); PERFORM pg_temp.refund('y_back_', 2000); PERFORM pg_temp.work();
  -- One of the team who has blocked the owner is still one of the team.
  PERFORM pg_temp.eq('Y-WHY each in its own words, a block in the same ones as a refund', pg_temp.why('y_owner'),
    'back does_not_count, block does_not_count, came -, eventmanager team, financemanager team, intern team, next not_yet, none no_account, owner own, plain -');
  PERFORM pg_temp.eq('Y-WHY one of the team sees their own as theirs', pg_temp.why('y_event_manager'),
    'back does_not_count, block does_not_count, came -, eventmanager own, financemanager team, intern team, next not_yet, none no_account, owner team, plain -');
  -- Word for word what an ordinary guest gets whose kind of ticket the host has left out, not in yet and checked in.
  BEGIN
    FOREACH y IN ARRAY ARRAY['kind','kindin','blockin'] LOOP PERFORM pg_temp.person('y_' || y); PERFORM pg_temp.buy('y_' || y || '_', 'ye', 'y_' || y); END LOOP;
    INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('y_blockin'), pg_temp.u('y_owner'));
    INSERT INTO k VALUES ('y_other_type', gen_random_uuid());
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.ticket_types SELECT (jsonb_populate_record(NULL::public.ticket_types, to_jsonb(t) || jsonb_build_object('id', pg_temp.u('y_other_type'), 'name', 'Another kind'))).* FROM public.ticket_types t WHERE t.id = (SELECT ticket_type_id FROM public.tickets WHERE id = pg_temp.u('y_plain_1'));
    UPDATE public.tickets SET ticket_type_id = pg_temp.u('y_other_type') WHERE id IN (pg_temp.u('y_kind_1'), pg_temp.u('y_kindin_1'));
    UPDATE public.loyalty_program_versions SET counts = jsonb_build_object('all', false, 'eventIds', '[]'::jsonb, 'ticketTypeIds', jsonb_build_array((SELECT ticket_type_id FROM public.tickets WHERE id = pg_temp.u('y_plain_1')))) WHERE program_id = pg_temp.prog('y', 'visits');
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.come('y_kindin_1', interval '28 hours'); PERFORM pg_temp.come('y_blockin_1', interval '28 hours'); PERFORM pg_temp.work();
    SELECT jsonb_object_agg(split_part(k.tag, '_', 2), x - 'ref') INTO v FROM jsonb_array_elements(pg_temp.as_a('y_owner', format('public.loyalty_attendance(%L)', pg_temp.u('ye')))->'attendance'->'guests') x JOIN k ON 'ticket:' || k.id = x->>'ref';
    -- Nor from anyone without a card, once the host has stopped taking new people.
    PERFORM pg_temp.stage('y', 'visits', 'stop');
    SELECT v || jsonb_build_object('stopped', bool_and(x - 'ref' = v->'block')) INTO v FROM jsonb_array_elements(pg_temp.as_a('y_owner', format('public.loyalty_attendance(%L)', pg_temp.u('ye')))->'attendance'->'guests') x WHERE x->>'ref' IN ('ticket:' || pg_temp.u('y_plain_1'), 'ticket:' || pg_temp.u('y_block_1'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
  END;
  PERFORM pg_temp.eq('Y-SAME a block reads field for field as a kind of ticket that doesn’t count, not in yet and checked in', concat_ws(' ', v->'block' = v->'kind', v->'blockin' = v->'kindin', v->'stopped', v->'block', v->'blockin', v->'plain'->>'canStamp'),
    't t true {"name": "Buyer", "whyNot": "does_not_count", "stamped": false, "canStamp": false, "checkedIn": false} {"name": "Buyer", "whyNot": "does_not_count", "stamped": false, "canStamp": false, "checkedIn": true} true');
  UPDATE public.loyalty_programs SET started_at = now() - interval '2 hours' WHERE id = pg_temp.prog('y', 'visits');
  PERFORM pg_temp.eq('Y-WHY from before the program, a block like anyone', pg_temp.why('y_owner'),
    'back before_start, block before_start, came -, eventmanager team, financemanager team, intern team, next not_yet, none no_account, owner own, plain before_start');
END $t$;

-- ── Points while a reward is held ───────────────────────────────────────────
-- One guest on the event page, the list of cards and the card: everything they have, what is set aside, whether enough is left for one more;
-- then whether any points reward can be used, what the first two say, how many the list says are ready, and the state in all three.
CREATE FUNCTION pg_temp.three(p_who text, p_brand text, p_kind text DEFAULT 'points') RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ', concat_ws(' ', m->>'have', m->>'held', (m->>'have')::bigint - (m->>'held')::bigint >= (m->>'need')::bigint), concat_ws(' ', w->>'have', w->>'held', (w->>'have')::bigint - (w->>'held')::bigint >= (w->>'need')::bigint),
      concat_ws(' ', x->>'have', x->>'held', (x->>'have')::bigint - (x->>'held')::bigint >= (x->>'need')::bigint), (SELECT bool_or((y->>'canUse')::boolean) FROM jsonb_array_elements(c->'pointsChoices') y), m->>'line', w->>'line', w->>'rewardsReady', concat_ws(' ', m->>'state', w->>'state', c->>'state'))
    FROM (SELECT pg_temp.as_a(p_who, format('public.loyalty_offer(%L)', pg_temp.u(p_brand)))->'offer'->'mine' AS m, pg_temp.as_a(p_who, 'public.my_loyalty_cards()')->'cards'->0 AS w, pg_temp.as_a(p_who, format('public.loyalty_card(%L)', pg_temp.card(p_brand)))->'card' AS c) q
    CROSS JOIN LATERAL jsonb_array_elements(c->'programs') x WHERE x->>'kind' = p_kind $f$;
DO $t$
DECLARE g uuid; v_use text; r jsonb; c jsonb; m jsonb;
BEGIN
  PERFORM pg_temp.brand('pt'); PERFORM pg_temp.live('pt', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free bottle","worthMinor":2000,"price":900},{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":150}]}')); PERFORM pg_temp.event('pte', 'pt', interval '1 hour', 10000); PERFORM pg_temp.person('pat'); PERFORM pg_temp.buy('pto', 'pte', 'pat', 1, 10000); PERFORM pg_temp.come('pto1'); PERFORM pg_temp.work();
  g := pg_temp.prog('pt', 'points');
  -- Enough for either, not for both.
  UPDATE public.loyalty_balances SET amount = 100 WHERE program_id = g;
  PERFORM pg_temp.eq('P-THREE nothing held, not enough', pg_temp.three('pat', 'pt'), '100 0 f | 100 0 f | 100 0 f | f | 100 points | 50 points to go | 0 | collecting collecting collecting');
  UPDATE public.loyalty_balances SET amount = 950 WHERE program_id = g;
  PERFORM pg_temp.eq('P-THREE nothing held, enough', pg_temp.three('pat', 'pt'), '950 0 t | 950 0 t | 950 0 t | t | Ready to use | Ready to use | 2 | ready ready ready');
  SELECT string_agg(format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', g, x.value->>'key'), '|' ORDER BY (x.value->>'price')::bigint DESC) INTO v_use FROM public.loyalty_program_versions v, jsonb_array_elements(v.rewards) x WHERE v.program_id = g AND v.status = 'live';
  r := pg_temp.as_a('pat', split_part(v_use, '|', 1))->'reward';
  m := pg_temp.as_a('pat', format('public.loyalty_offer(%L, %L)', pg_temp.u('pt'), pg_temp.u('pte')))->'offer'->'mine';
  c := pg_temp.as_a('pat', format('public.loyalty_card(%L)', pg_temp.card('pt')))->'card';
  PERFORM pg_temp.eq('P-HELD event page, card and host agree', concat_ws(' / ', r->>'state', m->>'have', m->>'line',
      c->'programs'->0->>'have',
      pg_temp.as_a('pt_owner', format('public.loyalty_people(%L, p_holder_id => %L)', pg_temp.u('pt'), pg_temp.holder('pt', 'pat')))->'person'->'programs'->0->>'have'), 'held / 950 / Show this at the door / 950 / 950');
  PERFORM pg_temp.eq('P-HELD a second one still can''t be used', (SELECT bool_or((x->>'canUse')::boolean) FROM jsonb_array_elements(c->'pointsChoices') x) || ' ' || pg_temp.code(pg_temp.as_a('pat', split_part(v_use, '|', 2))) || ' ' || (SELECT count(*) FROM public.loyalty_rewards WHERE program_id = g AND state = 'held') || ' ' || public.loyalty_can_spend((SELECT id FROM public.loyalty_balances WHERE program_id = g)), 'false already_held 1 50');
  -- Nor when the guest isn't stopped by the hold itself, only by the points on it.
  PERFORM pg_temp.eq('P-HELD short by what is on hold', (SELECT string_agg(x->>'shortBy', ' ' ORDER BY (x->>'price')::bigint) FROM jsonb_array_elements(c->'pointsChoices') x), '100 850');
  PERFORM pg_temp.eq('P-THREE one held, too little left for another', pg_temp.three('pat', 'pt'), '950 900 f | 950 900 f | 950 900 f | f | Show this at the door | Show this at the door | 0 | held held held');
  UPDATE public.loyalty_balances SET amount = 1100 WHERE program_id = g;
  PERFORM pg_temp.eq('P-THREE one held, enough left for another, and nothing says ready', pg_temp.three('pat', 'pt'), '1100 900 t | 1100 900 t | 1100 900 t | f | Show this at the door | Show this at the door | 0 | held held held');
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE program_id = g;
  PERFORM pg_temp.eq('P-THREE a hold that has run out is not one', pg_temp.three('pat', 'pt'), '1100 0 t | 1100 0 t | 1100 0 t | t | Ready to use | Ready to use | 2 | ready ready ready');
  -- A reward from stamps: they left the count when it filled, so none are set aside.
  PERFORM pg_temp.brand('ps'); PERFORM pg_temp.live('ps', pg_temp.draft('visits', 3)); PERFORM pg_temp.person('sid'); PERFORM pg_temp.stamps('ps', 'sid', 4);
  PERFORM pg_temp.use('sid', pg_temp.reward('ps', 'sid'));
  PERFORM pg_temp.eq('P-THREE stamps', (SELECT state FROM public.loyalty_rewards WHERE id = pg_temp.reward('ps', 'sid')) || ' ' || pg_temp.three('sid', 'ps', 'visits'), 'held 1 0 f | 1 0 f | 1 0 f | Show this at the door | Show this at the door | 0 | held held held');
  -- Once nothing is running there is no balance to send, and still nothing held.
  UPDATE public.loyalty_rewards SET state = 'expired', held_until = NULL WHERE program_id = pg_temp.prog('ps', 'visits'); UPDATE public.loyalty_programs SET stage = 'closed', closing_at = now(), last_earn_at = now(), last_use_at = now() WHERE id = pg_temp.prog('ps', 'visits');
  r := pg_temp.as_a('sid', 'public.my_loyalty_cards()')->'cards'->0;
  PERFORM pg_temp.eq('P-THREE all over', concat_ws(' ', r->>'state', COALESCE(r->>'have', 'none'), r->>'held'), 'closed none 0');
END $t$;

-- Points taken back while a reward waits. If what is left still covers it, it
-- waits on. If not, it stops waiting in the same change: the guest keeps the
-- rest, is told why once, and nobody has refused anything.
CREATE FUNCTION pg_temp.notices(p_who text) RETURNS text LANGUAGE sql AS $f$
  SELECT count(*) || COALESCE(' ' || min(title || ': ' || body), '') FROM public.loyalty_messages WHERE account_id = pg_temp.u(p_who) AND kind = 'points_taken_back' $f$;
CREATE FUNCTION pg_temp.refused(p_brand text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog(p_brand, 'points')), (SELECT count(*) FROM public.loyalty_reward_events WHERE card_id = pg_temp.card(p_brand) AND kind IN ('refused','missing','lapsed')),
    (SELECT count(*) FROM public.loyalty_alerts WHERE brand_id = pg_temp.u(p_brand)), (SELECT count(*) FROM public.loyalty_messages WHERE card_id = pg_temp.card(p_brand) AND kind = 'stopped_for_refusals')) $f$;
CREATE FUNCTION pg_temp.state(p_reward uuid) RETURNS text LANGUAGE sql AS $f$ SELECT state FROM public.loyalty_rewards WHERE id = p_reward $f$;
-- Everything the host is shown, without the ids.
CREATE FUNCTION pg_temp.figures(p_brand text) RETURNS text LANGUAGE sql AS $f$
  SELECT regexp_replace(regexp_replace(public.loyalty_host_view(pg_temp.u(p_brand), 'account_owner')::text, '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', 'id', 'g'), '"r[0-9a-f]{8}"', '"key"', 'g') $f$;
DO $t$
DECLARE v_use text[]; v_same text; v_held uuid; w text; t text; r jsonb; b uuid; v_left integer; v_after text; v_said text;
BEGIN
  -- The second brand is the same in everything but the holds.
  FOREACH t IN ARRAY ARRAY['pr','pw'] LOOP
    PERFORM pg_temp.brand(t); PERFORM pg_temp.live(t, pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free bottle","worthMinor":2000,"price":150},{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":40}]}'));
    PERFORM pg_temp.event(t || 'e', t, interval '1 hour', 10000);
    FOREACH w IN ARRAY ARRAY['keo','rae','rio','ria'] LOOP
      IF t = 'pr' THEN PERFORM pg_temp.person(w); END IF;
      PERFORM pg_temp.buy(t || w, t || 'e', w, 2, 10000); PERFORM pg_temp.come(t || w || '1'); PERFORM pg_temp.come(t || w || '2');
    END LOOP;
    PERFORM pg_temp.work();
  END LOOP;
  SELECT array_agg(format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', v.program_id, x.value->>'key') ORDER BY (x.value->>'price')::bigint DESC) INTO v_use FROM public.loyalty_program_versions v, jsonb_array_elements(v.rewards) x WHERE v.program_id = pg_temp.prog('pr', 'points') AND v.status = 'live';
  SELECT format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', v.program_id, x.value->>'key') INTO v_same FROM public.loyalty_program_versions v, jsonb_array_elements(v.rewards) x WHERE v.program_id = pg_temp.prog('pw', 'points') AND v.status = 'live' AND x.value->>'price' = '150';

  -- Part of it back, and still enough: it waits on, and can be handed over.
  v_held := (pg_temp.as_a('keo', v_use[1])->'reward'->>'rewardId')::uuid;
  PERFORM pg_temp.refund('prkeo', 5000, true, 1); PERFORM pg_temp.refund('pwkeo', 5000, true, 1); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('P-KEEP', concat_ws(' ', pg_temp.state(v_held), pg_temp.has('pr', 'keo', 'points'), pg_temp.notices('keo')), 'held 150 0');
  -- Points that only move from one ticket to another take nothing away.
  SELECT id INTO b FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('pr', 'keo');
  INSERT INTO public.loyalty_entries(balance_id, amount, kind, round) VALUES (b, -100, 'points_back', 1);
  INSERT INTO public.loyalty_entries(balance_id, amount, kind, round) VALUES (b, 100, 'points', 1);
  PERFORM public.loyalty_settle_holds();
  PERFORM pg_temp.eq('P-KEEP points that only moved', concat_ws(' ', pg_temp.state(v_held), pg_temp.notices('keo')), 'held 0');
  -- Once it has been handed over, a refund changes nothing about it.
  PERFORM pg_temp.eq('P-GIVEN', pg_temp.give('pr_owner', 'pre', v_held), 'true'); PERFORM pg_temp.give('pw_owner', 'pwe', (pg_temp.as_a('keo', v_same)->'reward'->>'rewardId')::uuid);
  PERFORM pg_temp.refund('prkeo', 15000, true, 1); PERFORM pg_temp.refund('pwkeo', 15000, true, 1); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('P-GIVEN then refunded', concat_ws(' ', pg_temp.state(v_held), pg_temp.mine('keo', 'pr')->'programs'->0->>'have', pg_temp.mine('keo', 'pr')->'lastHold'->>'ended', pg_temp.notices('keo')), 'used 0 given 0');

  -- Too few left: a refund, a visit the host takes off, a check-in undone.
  FOREACH w IN ARRAY ARRAY['rae','rio','ria'] LOOP
    v_held := (pg_temp.as_a(w, v_use[1])->'reward'->>'rewardId')::uuid;
    PERFORM pg_temp.eq('P-REFUND before ' || w, pg_temp.three(w, 'pr'), '150 150 f | 150 150 f | 150 150 f | f | Show this at the door | Show this at the door | 0 | held held held');
    FOREACH t IN ARRAY ARRAY['pr','pw'] LOOP
      IF w = 'rae' THEN PERFORM pg_temp.refund(t || w, 10000, true, 1);
      ELSIF w = 'rio' THEN r := pg_temp.as_a(t || '_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Not there'')', pg_temp.holder(t, w), (SELECT max(host_day) FROM public.loyalty_visits WHERE holder_id = pg_temp.holder(t, w))));
        IF t = 'pr' THEN PERFORM pg_temp.eq('P-REFUND the host''s own answer is already right', concat_ws(' ', r->>'ok', r->'person'->'programs'->0->>'have', r->'person'->'rewards'), 'true 0 []'); END IF;
      ELSE PERFORM pg_temp.uncome(t || w || '2'); END IF;
    END LOOP;
    PERFORM pg_temp.work();
    v_left := CASE w WHEN 'rio' THEN 0 ELSE 100 END;
    v_after := CASE w WHEN 'rio' THEN '0 0 f | 0 0 f | 0 0 f | f | 0 points | 40 points to go | 0 | collecting collecting collecting' ELSE '100 0 t | 100 0 t | 100 0 t | t | Ready to use | Ready to use | 1 | ready ready ready' END;
    v_said := format('1 Your reward isn’t waiting: Some points were taken back after a refund or a change to a visit, so your reward isn’t waiting any more. You still have %s points.', v_left);
    PERFORM pg_temp.eq('P-REFUND it stopped waiting ' || w, concat_ws(' ', pg_temp.state(v_held), pg_temp.has('pr', w, 'points')), 'released ' || v_left);
    PERFORM pg_temp.eq('P-REFUND the same everywhere ' || w, pg_temp.three(w, 'pr'), v_after);
    PERFORM pg_temp.eq('P-REFUND told why ' || w, pg_temp.notices(w), v_said);
    r := pg_temp.mine(w, 'pr')->'lastHold';
    PERFORM pg_temp.eq('P-REFUND the card says why ' || w, concat_ws(' ', r->>'ended', r->>'reason', (r->>'rewardId')::uuid = v_held), 'ran_out points_taken_back t');
    -- The door had the card open before.
    r := pg_temp.as_a('pr_owner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('pre'), v_held));
    PERFORM pg_temp.eq('P-REFUND staff press Given ' || w, concat_ws(' ', r->>'code', r->>'message'), 'not_waiting This reward isn’t waiting any more. Some points were taken back.');
    PERFORM pg_temp.eq('P-REFUND staff press Can''t give ' || w, pg_temp.give('pr_owner', 'pre', v_held, 'cant'), 'not_waiting');
    PERFORM pg_temp.eq('P-REFUND nothing moved ' || w, concat_ws(' ', pg_temp.state(v_held), pg_temp.has('pr', w, 'points')), 'released ' || v_left);
    -- The same change worked out again.
    PERFORM public.loyalty_reconcile('order', pg_temp.u('pr' || w)); PERFORM public.loyalty_reconcile('ticket', pg_temp.u('pr' || w || '1')); PERFORM public.loyalty_settle_holds(); PERFORM pg_temp.work();
    PERFORM pg_temp.eq('P-REFUND twice is once ' || w, concat_ws(' ', pg_temp.has('pr', w, 'points'), pg_temp.notices(w)), v_left || ' ' || v_said);
  END LOOP;

  -- Three guests, and not one refusal: new people can still join.
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('P-THREE-LEFT nobody refused', pg_temp.refused('pr'), 'live 0 0 0');
  PERFORM pg_temp.person('boss'); INSERT INTO public.admin_users(email, role, status) SELECT email, 'admin', 'active' FROM auth.users WHERE id = pg_temp.u('boss');
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('boss')::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('boss'), 'role', 'authenticated', 'email', (SELECT email FROM auth.users WHERE id = pg_temp.u('boss')))::text, true);
  r := public.loyalty_admin('look_up', 'Checking', pg_temp.u('pr')); PERFORM pg_temp.as_server();
  PERFORM pg_temp.eq('P-THREE-LEFT nor for Mingla', concat_ws(' ', r->>'ok', r->'refused'), 'true []');

  PERFORM pg_temp.eq('P-FIGURES the host sees what they would without the holds', pg_temp.figures('pr'), pg_temp.figures('pw'));

  -- What was left can be used again, and a real "Can't give" does count.
  v_held := (pg_temp.as_a('rae', v_use[2])->'reward'->>'rewardId')::uuid;
  PERFORM pg_temp.eq('P-AGAIN', concat_ws(' ', pg_temp.state(v_held), pg_temp.mine('rae', 'pr')->>'lastHold'), 'held');
  PERFORM pg_temp.eq('P-AGAIN can''t give', pg_temp.give('pr_owner', 'pre', v_held, 'cant'), 'true');
  PERFORM pg_temp.eq('P-AGAIN one refusal', pg_temp.refused('pr'), 'live 1 0 0');
  v_held := (pg_temp.as_a('ria', v_use[2])->'reward'->>'rewardId')::uuid; PERFORM pg_temp.give('pr_owner', 'pre', v_held, 'cant');
  PERFORM pg_temp.eq('P-AGAIN two', pg_temp.refused('pr'), 'live 2 0 0');
  PERFORM pg_temp.person('ren'); PERFORM pg_temp.buy('prren', 'pre', 'ren', 1, 5000); PERFORM pg_temp.come('prren1'); PERFORM pg_temp.work();
  v_held := (pg_temp.as_a('ren', v_use[2])->'reward'->>'rewardId')::uuid; PERFORM pg_temp.give('pr_owner', 'pre', v_held, 'cant');
  PERFORM pg_temp.eq('P-AGAIN three pause new people', pg_temp.refused('pr'), 'stopped 3 1 1');

  -- A hold that ran out first ended by itself.
  PERFORM pg_temp.buy('pwlate', 'pwe', 'rae', 1, 5000); PERFORM pg_temp.come('pwlate1'); PERFORM pg_temp.work();
  v_held := (pg_temp.as_a('rae', v_same)->'reward'->>'rewardId')::uuid; UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE id = v_held;
  PERFORM pg_temp.uncome('pwlate1'); PERFORM pg_temp.work(); r := pg_temp.mine('rae', 'pw')->'lastHold';
  PERFORM pg_temp.eq('P-RAN-OUT', concat_ws(' ', pg_temp.state(v_held), r->>'ended', r->>'reason', left(pg_temp.notices('rae'), 1)), 'released ran_out 1');

  -- Twelve months without a visit, and a reward waiting at the door that minute: the points go in the next round.
  PERFORM pg_temp.brand('pq'); PERFORM pg_temp.event('pqe', 'pq', interval '1 hour', 10000); PERFORM pg_temp.live('pq', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free bottle","worthMinor":2000,"price":150},{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":40}]}')); PERFORM pg_temp.person('quy'); PERFORM pg_temp.buy('pqo', 'pqe', 'quy', 1, 10000); PERFORM pg_temp.come('pqo1'); PERFORM pg_temp.work();
  v_left := pg_temp.has('pq', 'quy', 'points');
  PERFORM pg_temp.later('pq', interval '380 days'); PERFORM pg_temp.care(); PERFORM pg_temp.later('pq', interval '9 days');
  PERFORM pg_temp.eq('P-QUIET waiting', pg_temp.as_a('quy', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('pq', 'points'), (SELECT x.value->>'key' FROM public.loyalty_program_versions v, jsonb_array_elements(v.rewards) x WHERE v.program_id = pg_temp.prog('pq', 'points') AND v.status = 'live' AND x.value->>'price' = '40')))->'reward'->>'state', 'held');
  PERFORM pg_temp.care(); PERFORM pg_temp.eq('P-QUIET not in that minute', concat_ws(' ', pg_temp.has('pq', 'quy', 'points') = v_left, v_left > 0), 't t');
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE holder_id = pg_temp.holder('pq', 'quy') AND state = 'held';
  PERFORM pg_temp.care(); PERFORM pg_temp.eq('P-QUIET then they go', concat_ws(' ', pg_temp.has('pq', 'quy', 'points'), pg_temp.notices('quy')), '0 0');
END $t$;

-- ── Never promise what the next tap refuses ─────────────────────────────────
CREATE FUNCTION pg_temp.offer(p_who text, p_brand text, p_event text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$ SELECT NULLIF(pg_temp.as_a(p_who, format('public.loyalty_offer(%L, %L)', pg_temp.u(p_brand), pg_temp.u(p_event)))->'offer', 'null') $f$;
-- What the event page says: does it count, on which kinds, and about them.
CREATE FUNCTION pg_temp.says(p_who text, p_brand text, p_event text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN o IS NULL THEN 'nothing' ELSE concat_ws(' | ', o->>'counts', (SELECT string_agg(x->>'kind', ' ') FROM jsonb_array_elements(o->'programs') x), o->'mine'->>'state', o->'mine'->>'line', o->'mine'->>'rewardTitle') END FROM (SELECT pg_temp.offer(p_who, p_brand, p_event) AS o) q $f$;
CREATE FUNCTION pg_temp.row(p_who text, p_brand text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT x FROM jsonb_array_elements(pg_temp.as_a(p_who, 'public.my_loyalty_cards()')->'cards') x WHERE x->>'brandId' = pg_temp.u(p_brand)::text $f$;
-- The list, the card, the event page, the host's list and the door, read as they are: nothing is tidied first.
CREATE FUNCTION pg_temp.all_say(p_who text, p_brand text, p_event text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ', concat_ws(' ', w->>'state', w->>'reason', w->>'nextOn', w->>'rewardsReady'), w->>'line', concat_ws(' ', c->>'state', c->>'reason', c->>'nextOn'),
      (SELECT string_agg(concat_ws(' ', x->>'state', x->>'canUse', x->>'reason', x->>'nextOn'), ', ') FROM jsonb_array_elements(c->'rewards') x), concat_ws(' ', o->>'state', o->>'reason', o->>'nextOn'), o->>'line',
      pg_temp.as_a(p_brand || '_owner', format('public.loyalty_people(%L)', pg_temp.u(p_brand)))->'people'->0->>'rewardsReady',
      (SELECT string_agg(concat_ws(' ', x->>'state', x->>'canGive', x->>'whyNot'), ', ') FROM jsonb_array_elements(public.loyalty_door_view(pg_temp.u(p_event), pg_temp.u(p_who), false)->'rewards') x))
    FROM (SELECT pg_temp.row(p_who, p_brand) AS w, public.loyalty_guest_card(pg_temp.holder(p_brand, p_who)) AS c, pg_temp.offer(p_who, p_brand, p_event)->'mine' AS o) q $f$;
-- Where they stand on the list, on the card and on the event page.
CREATE FUNCTION pg_temp.goes(p_who text, p_brand text, p_event text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ', w->>'state', w->>'line', concat_ws(' ', w->>'toGo', w->>'kind', w->>'have', w->>'need'), COALESCE(w->>'rewardTitle', ''), pg_temp.mine(p_who, p_brand)->'programs'->0->>'canEarn', pg_temp.says(p_who, p_brand, p_event)) FROM (SELECT pg_temp.row(p_who, p_brand) AS w) q $f$;
CREATE FUNCTION pg_temp.off(p_brand text, p_days integer[], p_kind text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v date[] := ARRAY(SELECT pg_temp.day(p_brand, d)::date FROM unnest(p_days) d);
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.loyalty_rewards r SET promise = r.promise || jsonb_build_object('blackoutDays', to_jsonb(v)) FROM public.loyalty_programs g WHERE g.id = r.program_id AND g.card_id = pg_temp.card(p_brand) AND g.kind = COALESCE(p_kind, g.kind);
  UPDATE public.loyalty_program_versions n SET blackout_days = v FROM public.loyalty_programs g WHERE g.id = n.program_id AND g.card_id = pg_temp.card(p_brand) AND g.kind = COALESCE(p_kind, g.kind);
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.closing(p_brand text, p_kind text, p_earn timestamptz, p_use timestamptz DEFAULT now() + interval '90 days') RETURNS void LANGUAGE sql AS $f$
  UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '91 days', new_people_until = now() - interval '91 days', last_earn_at = p_earn, last_use_at = p_use, halfway_checked_at = now() WHERE id = pg_temp.prog(p_brand, p_kind) $f$;
-- Everything the host can read about a card and the people on it.
CREATE FUNCTION pg_temp.host_reads(p_brand text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(E'\n', pg_temp.as_a(p_brand || '_owner', format('public.loyalty_host_card(%L)', pg_temp.u(p_brand))), pg_temp.as_a(p_brand || '_owner', format('public.loyalty_people(%L)', pg_temp.u(p_brand))),
    (SELECT string_agg(public.loyalty_person(h.id, true)::text, E'\n' ORDER BY h.id) FROM public.loyalty_holders h WHERE h.card_id = pg_temp.card(p_brand)),
    (SELECT string_agg(concat_ws(' ', m.kind, m.about, m.title, m.body), E'\n' ORDER BY m.id) FROM public.loyalty_messages m WHERE m.card_id = pg_temp.card(p_brand) AND m.app = 'host')) $f$;
-- Who was told what by one kind of message, leaving out the words they all begin with.
CREATE FUNCTION pg_temp.heard(p_brand text, p_kind text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(x.said, ' / ' ORDER BY x.said COLLATE "C") FROM (SELECT format('%s %s: %s', k.tag, g.kind, regexp_replace(m.body, '^.* ends [A-Z][a-z]+ \d+\. ', '')) AS said
    FROM public.loyalty_messages m JOIN public.loyalty_programs g ON g.id = (m.data->>'programId')::uuid JOIN (VALUES ('zoe2'), ('zed2'), ('zip2'), (p_brand || '_finance_manager'), (p_brand || '_scanner')) k(tag) ON pg_temp.u(k.tag) = m.account_id
   WHERE m.card_id = pg_temp.card(p_brand) AND m.kind = p_kind) x $f$;
DO $t$
DECLARE d1 text; r uuid; v_next text; v_sees text[]; v_told text[]; v_later text[]; v_back text[]; v_day date; v_said text; v_n integer;
BEGIN
  PERFORM pg_temp.brand('rv'); PERFORM pg_temp.home('rv', 'UTC'); PERFORM pg_temp.live('rv', pg_temp.draft('visits', 3)); PERFORM pg_temp.person('ira2'); PERFORM pg_temp.person('ivy2'); PERFORM pg_temp.stamps('rv', 'ira2', 1);
  PERFORM pg_temp.event('rve', 'rv', interval '1 hour'); PERFORM pg_temp.event('rvf', 'rv', interval '-3 days'); PERFORM pg_temp.event('rvo', 'rv', interval '5 hours'); PERFORM pg_temp.event('rvt', 'rv', interval '-1 day', 2000, 'trip'); PERFORM pg_temp.event('rvx', 'rv', interval '-1 day', 2000, 'experience');
  PERFORM pg_temp.at('rvo', now() - interval '9 hours', now() - interval '5 hours', 'UTC'); PERFORM pg_temp.at('rvx', now() - interval '3 days', now() + interval '6 days', 'UTC');
  PERFORM pg_temp.eq('R-EVENT live', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rve'), pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.says('', 'rv', 'rvf'), pg_temp.says('ivy2', 'rv')),
    'true | visits | collecting | 1 of 3 visits | A free cocktail / true | visits | collecting | 1 of 3 visits | A free cocktail / true | visits / true | visits');
  PERFORM pg_temp.eq('R-EVENT over, a trip, and one of the team', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rvo'), pg_temp.says('ira2', 'rv', 'rvt'), pg_temp.says('rv_scanner', 'rv', 'rvf')), 'nothing / nothing / nothing');
  -- Its last day to earn is tomorrow: tonight still counts, in three days doesn't, and nobody new can start.
  PERFORM pg_temp.closing('rv', 'visits', pg_temp.t('rv', 1, '23:59:59'));
  PERFORM pg_temp.eq('R-EVENT by the event''s own day', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rve'), pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.says('ivy2', 'rv', 'rve'), pg_temp.says('', 'rv', 'rve')), 'true | collecting | 1 of 3 visits | A free cocktail / nothing / nothing / nothing');
  PERFORM pg_temp.eq('R-EVENT a booking for today', pg_temp.says('ira2', 'rv', 'rvx'), 'true | collecting | 1 of 3 visits | A free cocktail');
  -- Yesterday was. One from yesterday could still be added by hand, but nothing here adds to it, and a booking never starts before now.
  PERFORM pg_temp.closing('rv', 'visits', pg_temp.t('rv', -1, '23:59:59'));
  PERFORM pg_temp.eq('R-EVENT past its last day', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rve'), pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.says('ira2', 'rv', 'rvx'), pg_temp.says('ira2', 'rv')), 'nothing / nothing / nothing / nothing');
  PERFORM pg_temp.eq('R-EVENT nor on the list or the card', concat_ws(' / ', pg_temp.row('ira2', 'rv')->>'state', pg_temp.row('ira2', 'rv')->>'line', COALESCE(pg_temp.row('ira2', 'rv')->>'toGo', 'none'), COALESCE(pg_temp.row('ira2', 'rv')->>'have', 'none'), pg_temp.mine('ira2', 'rv')->'programs'->0->>'canEarn'), 'closing / Closing soon / none / none / false');
  -- With a points program running the event does count, and only that is offered.
  PERFORM pg_temp.live('rv', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.eq('R-EVENT only what it can add to', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.offer('ira2', 'rv', 'rvf')->>'line'), 'true | points / A free cocktail at 200 points');
  UPDATE public.loyalty_programs SET stage = 'closed', closing_at = now(), last_earn_at = now(), last_use_at = now() WHERE id = pg_temp.prog('rv', 'points');

  -- One is waiting to be used: that comes first, and it can be said even where the event adds nothing.
  PERFORM pg_temp.closing('rv', 'visits', pg_temp.t('rv', 1, '23:59:59')); PERFORM pg_temp.stamps('rv', 'ira2', 3, 5);
  PERFORM pg_temp.eq('R-WAITING', concat_ws(' / ', pg_temp.says('ira2', 'rv', 'rve'), pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.offer('ira2', 'rv', 'rvf')->>'line', pg_temp.row('ira2', 'rv')->>'line'),
    'true | ready | Ready to use | A free cocktail / false | ready | Ready to use | A free cocktail / Ready to use / Ready to use');
  r := pg_temp.reward('rv', 'ira2'); PERFORM pg_temp.buy('rvio', 'rve', 'ira2');
  PERFORM pg_temp.eq('R-READY', pg_temp.all_say('ira2', 'rv', 'rve'), 'ready 1 | Ready to use | ready | ready true | ready | Ready to use | 1 | ready true');
  PERFORM pg_temp.use('ira2', r);
  PERFORM pg_temp.eq('R-HELD nothing says ready', pg_temp.all_say('ira2', 'rv', 'rve'), 'held 0 | Show this at the door | held | held false | held | Show this at the door | 0 | held true');
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE id = r;
  PERFORM pg_temp.eq('R-RAN-OUT a stamps reward is ready again by the clock', pg_temp.all_say('ira2', 'rv', 'rve'), 'ready 1 | Ready to use | ready | ready true | ready | Ready to use | 1 | ready true');
  PERFORM pg_temp.eq('R-RAN-OUT and the card says how it ended', concat_ws(' ', pg_temp.state(r), public.loyalty_guest_card(pg_temp.holder('rv', 'ira2'))->'lastHold'->>'ended', public.loyalty_guest_card(pg_temp.holder('rv', 'ira2'))->'rewards'->0->>'heldUntil'), 'held ran_out');
  -- The check-ins behind it were undone while it waited: it goes once the time is up.
  UPDATE public.loyalty_balances SET amount = -1 WHERE holder_id = pg_temp.holder('rv', 'ira2') AND program_id = pg_temp.prog('rv', 'visits');
  PERFORM pg_temp.eq('R-RAN-OUT with too few stamps behind it', concat_ws(' ', pg_temp.row('ira2', 'rv')->>'rewardsReady', pg_temp.says('ira2', 'rv', 'rvf'), pg_temp.use('ira2', r)), '0 nothing expired');
  UPDATE public.loyalty_balances SET amount = 1, round = 2 WHERE holder_id = pg_temp.holder('rv', 'ira2') AND program_id = pg_temp.prog('rv', 'visits'); UPDATE public.loyalty_rewards SET state = 'ready', held_until = NULL WHERE id = r;

  -- A day off: not today, and from when. Two in a row, then none left before it ends.
  PERFORM pg_temp.off('rv', ARRAY[0, 1]); v_next := pg_temp.day('rv', 2);
  PERFORM pg_temp.eq('R-DAY-OFF', pg_temp.all_say('ira2', 'rv', 'rve') || ' | ' || pg_temp.use('ira2', r), format('not_today blackout %1$s 0 | You can use it from %2$s | not_today blackout %1$s | ready false blackout %1$s | not_today blackout %1$s | You can use it from %2$s | 0 | ready false blackout | blackout', v_next, public.loyalty_day_words(v_next::date)));
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('rv', 1, '23:59:59') WHERE id = r;
  PERFORM pg_temp.eq('R-DAY-OFF and no other day left', concat_ws(' | ', pg_temp.row('ira2', 'rv')->>'line', COALESCE(pg_temp.row('ira2', 'rv')->>'nextOn', 'none')), 'Can’t be used today | none');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('rv', 60, '23:59:59') WHERE id = r; PERFORM pg_temp.off('rv', '{}');
  -- The host is paused.
  UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '1 hour' WHERE id = pg_temp.card('rv');
  PERFORM pg_temp.eq('R-PAUSED', pg_temp.all_say('ira2', 'rv', 'rve') || ' | ' || pg_temp.use('ira2', r), 'not_today clock_stopped 0 | This host is paused | not_today clock_stopped | ready false clock_stopped |  | 0 | ready false clock_stopped | clock_stopped');
  UPDATE public.loyalty_cards SET clock_stopped_since = NULL WHERE id = pg_temp.card('rv');

  -- One of the host's team, or where a block stands: nothing they do adds, so nothing is "to go". No word says why, and the host sees no difference.
  PERFORM pg_temp.brand('ry'); PERFORM pg_temp.home('ry', 'UTC'); PERFORM pg_temp.live('ry', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('rye', 'ry', interval '1 hour'); PERFORM pg_temp.person('uli2'); PERFORM pg_temp.person('ugo2');
  PERFORM pg_temp.stamps('ry', q.a, 1) FROM (VALUES ('uli2'), ('ugo2'), ('ry_finance_manager')) q(a);
  PERFORM pg_temp.eq('R-MAY before', pg_temp.goes('uli2', 'ry', 'rye'), 'collecting | 2 visits to go | 2 visits 1 3 | A free cocktail | true | true | visits | collecting | 1 of 3 visits | A free cocktail');
  v_next := public.loyalty_person(pg_temp.holder('ry', 'uli2'), true)::text;
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('uli2'), pg_temp.u('ry_owner')), (pg_temp.u('ry_owner'), pg_temp.u('ugo2'));
  PERFORM pg_temp.eq('R-MAY a block', pg_temp.goes('uli2', 'ry', 'rye'), 'collecting | Loyalty card |  |  | false | nothing');
  PERFORM pg_temp.eq('R-MAY and the team, in the same words', pg_temp.goes('ry_finance_manager', 'ry', 'rye'), pg_temp.goes('uli2', 'ry', 'rye'));
  PERFORM pg_temp.ok('R-MAY the host sees no difference', public.loyalty_person(pg_temp.holder('ry', 'uli2'), true)::text = v_next);
  PERFORM pg_temp.eq('R-MAY the other way round their visits still count', pg_temp.goes('ugo2', 'ry', 'rye'), 'collecting | 2 visits to go | 2 visits 1 3 | A free cocktail | true | true | visits | collecting | 1 of 3 visits | A free cocktail');
  PERFORM pg_temp.closing('ry', 'visits', pg_temp.t('ry', 5, '23:59:59'));
  PERFORM pg_temp.eq('R-MAY closing', pg_temp.goes('uli2', 'ry', 'rye'), 'closing | Closing soon |  |  | false | nothing');
  -- What they already have can still be used, and is still said.
  PERFORM pg_temp.stamps('ry', 'uli2', 3, 5);
  PERFORM pg_temp.eq('R-MAY a reward they have', concat_ws(' | ', pg_temp.row('uli2', 'ry')->>'line', pg_temp.says('uli2', 'ry', 'rye'), pg_temp.use('uli2', pg_temp.reward('ry', 'uli2'))), 'Ready to use | false | ready | Ready to use | A free cocktail | true');

  -- A program that is ending, closed by the host, with a block standing and without one: who hears of it, and what the host reads.
  PERFORM pg_temp.brand('rz'); PERFORM pg_temp.home('rz', 'UTC'); PERFORM pg_temp.live('rz', pg_temp.draft('visits', 3));
  PERFORM pg_temp.live('rz', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":40}]}'));
  PERFORM pg_temp.person(q.a) FROM (VALUES ('zoe2'), ('zed2'), ('zip2')) q(a);
  PERFORM pg_temp.stamps('rz', q.a, q.n, 2) FROM (VALUES ('zoe2', 1), ('zed2', 1), ('zip2', 4), ('rz_finance_manager', 1), ('rz_scanner', 4)) q(a, n);
  INSERT INTO public.loyalty_balances(holder_id, program_id, promise, amount) SELECT pg_temp.holder('rz', q.a), pg_temp.prog('rz', 'points'), public.loyalty_deal(public.loyalty_version_now(pg_temp.prog('rz', 'points'))), q.n
    FROM (VALUES ('zoe2', 30), ('zed2', 30), ('zip2', 60), ('rz_finance_manager', 60), ('rz_scanner', 30)) q(a, n);
  FOR i IN 0..1 LOOP
    BEGIN
      IF i = 1 THEN INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('zed2'), pg_temp.u('rz_owner')), (pg_temp.u('zip2'), pg_temp.u('rz_owner')); END IF;
      v_sees[i] := concat_ws(E'\n', pg_temp.stage('rz', 'visits', 'close', NULL, true), pg_temp.stage('rz', 'visits', 'close'), pg_temp.stage('rz', 'points', 'close', NULL, true), pg_temp.stage('rz', 'points', 'close'), pg_temp.host_reads('rz'));
      v_told[i] := pg_temp.heard('rz', 'closing');
      PERFORM pg_temp.later('rz', interval '61 days'); PERFORM public.loyalty_care(ARRAY[pg_temp.card('rz')]);
      v_sees[i] := v_sees[i] || E'\n' || pg_temp.host_reads('rz'); v_later[i] := pg_temp.heard('rz', 'closing_30_days');
      PERFORM pg_temp.stage('rz', 'visits', 'cancel_close'); PERFORM pg_temp.stage('rz', 'points', 'cancel_close');
      v_sees[i] := v_sees[i] || E'\n' || pg_temp.host_reads('rz'); v_back[i] := pg_temp.heard('rz', 'closing_cancelled');
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  -- One of the team is told only to use what they have, by its last day. Someone who has blocked the host hears nothing, reward or not.
  v_next := public.loyalty_day_words(current_date + 180);
  PERFORM pg_temp.eq('R-MAY-TOLD with no block', v_told[0], format('rz_finance_manager points: You have enough for a reward. Use it by %1$s. / rz_scanner visits: You have a reward. Use it by %1$s. / zed2 points: You need 10 more points. / zed2 visits: You need 2 more visits. / zip2 points: You have enough for a reward. / zip2 visits: You need 2 more visits. / zoe2 points: You need 10 more points. / zoe2 visits: You need 2 more visits.', v_next));
  PERFORM pg_temp.eq('R-MAY-TOLD where a block stands', v_told[1], format('rz_finance_manager points: You have enough for a reward. Use it by %1$s. / rz_scanner visits: You have a reward. Use it by %1$s. / zoe2 points: You need 10 more points. / zoe2 visits: You need 2 more visits.', v_next));
  PERFORM pg_temp.eq('R-MAY-TOLD a month before, the same people', regexp_replace(v_later[1], 'by [A-Z][a-z]+ \d+', 'by', 'g'), regexp_replace(v_told[1], 'by [A-Z][a-z]+ \d+', 'by', 'g'));
  PERFORM pg_temp.eq('R-MAY-TOLD carrying on after all, only to them', regexp_replace(v_back[1], ':[^/]*', '', 'g'), regexp_replace(v_told[1], ':[^/]*', '', 'g'));
  PERFORM pg_temp.ok('R-MAY-HOST the host reads the same, block or not', v_sees[0] = v_sees[1]);
  PERFORM pg_temp.ok('R-MAY-HOST and everyone is in it', (SELECT bool_and((x.m)[1] = '5') AND count(*) > 5 FROM regexp_matches(v_sees[1], '"people": (\d+)', 'g') x(m)));

  -- Eleven months on: what the warning says, and that what they collected ends all the same.
  PERFORM pg_temp.brand('rq'); PERFORM pg_temp.home('rq', 'UTC'); PERFORM pg_temp.live('rq', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('rq', pg_temp.draft('points', NULL, 200)); PERFORM pg_temp.person('ora2');
  PERFORM pg_temp.stamps('rq', q.a, 2) FROM (VALUES ('ora2'), ('rq_finance_manager')) q(a);
  PERFORM pg_temp.later('rq', interval '340 days'); v_day := (SELECT public.loyalty_quiet_end(h) FROM public.loyalty_holders h WHERE h.id = pg_temp.holder('rq', 'ora2')); v_told := '{}';
  -- As it is; both ending the day before; one of them on that very day; one the day before.
  FOR i IN 0..3 LOOP
    BEGIN
      IF i > 0 THEN PERFORM pg_temp.closing('rq', 'points', (v_day - 1)::timestamp AT TIME ZONE 'UTC' + interval '23:59:59'); END IF;
      IF i IN (1, 2) THEN PERFORM pg_temp.closing('rq', 'visits', (v_day - CASE i WHEN 1 THEN 1 ELSE 0 END)::timestamp AT TIME ZONE 'UTC' + interval '23:59:59'); END IF;
      PERFORM public.loyalty_care(ARRAY[pg_temp.card('rq')]);
      v_told[i] := (SELECT string_agg(replace(format('%s: %s. %s', k.tag, m.title, m.body), public.loyalty_day_words(v_day), '<day>'), ' / ' ORDER BY k.tag) FROM public.loyalty_messages m JOIN (VALUES ('ora2'), ('rq_finance_manager')) k(tag) ON pg_temp.u(k.tag) = m.account_id WHERE m.kind = 'quiet_warning');
      -- Still there on that day, gone once it is over, for both.
      v_later[i] := '';
      FOREACH v_n IN ARRAY ARRAY[0, 1] LOOP
        PERFORM pg_temp.later('rq', make_interval(days => (SELECT public.loyalty_quiet_end(h) FROM public.loyalty_holders h WHERE h.id = pg_temp.holder('rq', 'ora2')) - current_date + v_n)); PERFORM public.loyalty_care(ARRAY[pg_temp.card('rq')]);
        v_later[i] := concat_ws(' ', v_later[i], pg_temp.has('rq', 'ora2'), pg_temp.has('rq', 'rq_finance_manager'));
      END LOOP;
      v_later[i] := v_later[i] || ' ' || (SELECT count(*) FROM public.loyalty_entries e JOIN public.loyalty_balances b ON b.id = e.balance_id WHERE e.kind = 'lapsed' AND b.program_id = pg_temp.prog('rq', 'visits'));
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  v_next := 'Your card ends soon. What you’ve collected at Lantern Room ends <day>.'; v_said := 'Come back soon. What you’ve collected at Lantern Room ends <day>. One visit keeps it.';
  PERFORM pg_temp.eq('R-MAY-TOLD a year is nearly up: a visit keeps it only for someone whose visits count', v_told[0], format('ora2: %s / rq_finance_manager: %s', v_said, v_next));
  PERFORM pg_temp.eq('R-MAY-TOLD nor once nothing can be added up to that day', v_told[1], format('ora2: %s / rq_finance_manager: %s', v_next, v_next));
  PERFORM pg_temp.eq('R-MAY-TOLD one program that still counts keeps the whole card', concat_ws(' ', v_told[2] = v_told[0], v_told[3] = v_told[0]), 't t');
  PERFORM pg_temp.eq('R-MAY-TOLD and it ends the same whatever it said', array_to_string(v_later, ' | '), ' 2 2 0 0 2 |  2 2 0 0 2 |  2 2 0 0 2 |  2 2 0 0 2');

  -- Someone who has blocked the host is written down on the same day as anyone, and told nothing: their card ends the same day, and the host reads the same.
  PERFORM pg_temp.brand('vkb'); PERFORM pg_temp.home('vkb', 'UTC'); PERFORM pg_temp.live('vkb', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('obi2'); PERFORM pg_temp.person('zoe3'); PERFORM pg_temp.stamps('vkb', q.a, 2) FROM (VALUES ('obi2'), ('zoe3')) q(a);
  v_sees := '{}'; v_told := '{}'; v_later := '{}';
  FOR i IN 0..2 LOOP
    BEGIN
      IF i > 0 THEN INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('obi2'), pg_temp.u('vkb_owner')); END IF;
      v_sees[i] := ''; v_told[i] := ''; v_later[i] := '';
      FOREACH v_n IN ARRAY ARRAY[330, 10, 5, 19, 1, 1, 1] LOOP
        PERFORM pg_temp.later('vkb', make_interval(days => v_n)); PERFORM public.loyalty_care(ARRAY[pg_temp.card('vkb')]); PERFORM public.loyalty_care(ARRAY[pg_temp.card('vkb')]);
        IF v_n = 5 AND i = 2 THEN DELETE FROM public.blocked_users WHERE blocker_id = pg_temp.u('obi2'); END IF;
        v_sees[i] := v_sees[i] || E'\n' || pg_temp.host_reads('vkb'); v_later[i] := concat_ws(' ', v_later[i], pg_temp.has('vkb', 'obi2')::text || pg_temp.has('vkb', 'zoe3'));
        v_told[i] := concat_ws(' ', v_told[i], (SELECT count(*) FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('obi2') AND m.sent_at IS NULL AND m.send_after BETWEEN now() - interval '2 days' AND now()));
      END LOOP;
      v_back[i] := (SELECT string_agg(concat_ws(' ', m.channels, m.sent_at IS NULL, regexp_replace(m.body, '[A-Z][a-z]{2} \d+', '<day>'), m.body LIKE '%ends ' || public.loyalty_day_words(split_part(m.about, ':', 2)::date + 3) || '.%'), ' / ') FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('obi2'));
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.ok('R-BLOCKED the host reads the same on every day of it', v_sees[0] = v_sees[1] AND v_sees[1] = v_sees[2] AND length(v_sees[0]) > 5000);
  PERFORM pg_temp.eq('R-BLOCKED their card ends on the same day as anyone’s', v_later[1] || ' |' || v_later[2], v_later[0] || ' |' || v_later[0]);
  PERFORM pg_temp.ok('R-BLOCKED and it does end', v_later[0] LIKE ' 22 % 00');
  PERFORM pg_temp.eq('R-BLOCKED nothing is ever waiting to be sent to them', v_told[1] || ' | ' || v_back[1], ' 0 0 0 0 0 0 0 | {} f What you’ve collected at Lantern Room ends <day>. f');
  PERFORM pg_temp.eq('R-BLOCKED if they take it back before then they are told, with the same last day', v_back[2], '{push,email} t What you’ve collected at Lantern Room ends <day>. One visit keeps it. t');

  -- Closing names the last day a reward can really be used: past the days off, of whichever goes first, and no day at all where every one left is off.
  PERFORM pg_temp.brand('vkg'); PERFORM pg_temp.home('vkg', 'UTC'); PERFORM pg_temp.live('vkg', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('vkg', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":40}]}'));
  PERFORM pg_temp.stamps('vkg', 'vkg_scanner', 3, 2); INSERT INTO public.loyalty_balances(holder_id, program_id, promise, amount) VALUES (pg_temp.holder('vkg', 'vkg_scanner'), pg_temp.prog('vkg', 'points'), public.loyalty_deal(public.loyalty_version_now(pg_temp.prog('vkg', 'points'))), 60);
  v_told := '{}';
  FOR i IN 0..2 LOOP
    BEGIN
      PERFORM pg_temp.off('vkg', CASE i WHEN 0 THEN '{}'::integer[] WHEN 1 THEN ARRAY[180, 179, 177] ELSE ARRAY(SELECT generate_series(0, 181)) END);
      PERFORM pg_temp.stage('vkg', 'visits', 'close'); PERFORM pg_temp.stage('vkg', 'points', 'close');
      v_told[i] := (SELECT string_agg(replace(regexp_replace(m.body, 'ends [A-Z][a-z]+ \d+\.', 'ends <day>.'), public.loyalty_day_words(current_date + 180 - i * 2), '<last>'), ' / ' ORDER BY m.body DESC) FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('vkg_scanner') AND m.kind = 'closing');
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.eq('R-USE-BY', v_told[0], 'Lantern Room’s visits program ends <day>. You have a reward. Use it by <last>. / Lantern Room’s points program ends <day>. You have enough for a reward. Use it by <last>.');
  PERFORM pg_temp.eq('R-USE-BY not a day off, and one between two of them is fine', v_told[1], v_told[0]);
  PERFORM pg_temp.eq('R-USE-BY none left: only that it ends', v_told[2], 'Lantern Room’s visits program ends <day>. / Lantern Room’s points program ends <day>.');

  -- Only one event counts and it is over: how far there is to go is left out, until something that counts is on again.
  PERFORM pg_temp.brand('vko'); PERFORM pg_temp.home('vko', 'UTC'); PERFORM pg_temp.event('vkoe', 'vko', interval '20 days'); PERFORM pg_temp.person('ona2');
  PERFORM pg_temp.live('vko', pg_temp.draft('visits', 3, NULL, jsonb_build_object('counts', jsonb_build_object('all', false, 'eventIds', jsonb_build_array(pg_temp.u('vkoe')), 'ticketTypeIds', '[]'::jsonb)))); PERFORM pg_temp.stamps('vko', 'ona2', 2);
  v_told := '{}';
  FOR i IN 0..2 LOOP
    BEGIN
      IF i > 0 THEN PERFORM pg_temp.at('vkoe', now() - interval '1 hour', now() + CASE i WHEN 1 THEN interval '1 hour' ELSE interval '-1 minute' END, 'UTC'); END IF;
      BEGIN PERFORM pg_temp.stage('vko', 'visits', 'close'); v_told[i] := (SELECT regexp_replace(m.body, '[A-Z][a-z]{2} \d+', '<day>') FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('ona2') AND m.kind = 'closing'); RAISE EXCEPTION USING ERRCODE = 'ZZ004', MESSAGE = 'undo'; EXCEPTION WHEN SQLSTATE 'ZZ004' THEN NULL; END;
      UPDATE public.loyalty_holders SET first_visit_on = current_date - 400, last_visit_on = current_date - 345 WHERE id = pg_temp.holder('vko', 'ona2'); PERFORM public.loyalty_care(ARRAY[pg_temp.card('vko')]);
      v_told[i] := concat_ws(' | ', v_told[i], (SELECT m.title || '. ' || regexp_replace(m.body, '[A-Z][a-z]{2} \d+', '<day>') FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('ona2') AND m.kind = 'quiet_warning'));
      RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.eq('R-NOTHING-ON', v_told[0], 'Lantern Room’s visits program ends <day>. | Your card ends soon. What you’ve collected at Lantern Room ends <day>.');
  PERFORM pg_temp.eq('R-NOTHING-ON but one that isn’t over still counts', v_told[1], 'Lantern Room’s visits program ends <day>. You need 1 more visit. | Come back soon. What you’ve collected at Lantern Room ends <day>. One visit keeps it.');
  PERFORM pg_temp.eq('R-NOTHING-ON over a minute ago', v_told[2], v_told[0]);

  -- Stamped already today: another event the same day adds no second stamp, so it is not said to count. Points it does add.
  PERFORM pg_temp.brand('vku'); PERFORM pg_temp.home('vku', 'UTC'); PERFORM pg_temp.person('uju2'); PERFORM pg_temp.live('vku', pg_temp.draft('visits', 6));
  PERFORM pg_temp.event(q.e, 'vku', interval '1 hour') FROM (VALUES ('vkua'), ('vkub'), ('vkuc')) q(e);
  PERFORM pg_temp.at(q.e, pg_temp.t('vku', q.d, '00:00'), pg_temp.t('vku', q.d, '23:59:59'), 'UTC') FROM (VALUES ('vkua', 0), ('vkub', 0), ('vkuc', 1)) q(e, d);
  PERFORM pg_temp.eq('R-SAME-DAY before', pg_temp.says('uju2', 'vku', 'vkub'), 'true | visits');
  PERFORM pg_temp.buy('vkuo', 'vkua', 'uju2'); PERFORM pg_temp.come('vkuo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-SAME-DAY', concat_ws(' / ', pg_temp.has('vku', 'uju2'), pg_temp.says('uju2', 'vku', 'vkua'), pg_temp.says('uju2', 'vku', 'vkub'), pg_temp.says('uju2', 'vku', 'vkuc'), pg_temp.says('uju2', 'vku')),
    '1 / nothing / nothing / true | visits | collecting | 1 of 6 visits | A free cocktail / true | visits | collecting | 1 of 6 visits | A free cocktail');
  PERFORM pg_temp.live('vku', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.eq('R-SAME-DAY only the points', pg_temp.says('uju2', 'vku', 'vkub'), 'true | points');
  PERFORM pg_temp.buy('vkup', 'vkub', 'uju2'); PERFORM pg_temp.come('vkup1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-SAME-DAY and that is what a check-in adds', pg_temp.has('vku', 'uju2') || ' ' || pg_temp.has('vku', 'uju2', 'points'), '1 20');
  PERFORM pg_temp.uncome('vkuo1'); PERFORM pg_temp.uncome('vkup1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('R-SAME-DAY undone, it counts again', pg_temp.has('vku', 'uju2') || ' ' || pg_temp.says('uju2', 'vku', 'vkub'), '0 true | visits points | collecting | 0 of 6 visits | A free cocktail');

  -- "Who came?" goes by the check-in too: a night from before the program, where someone was checked in after it began.
  PERFORM pg_temp.brand('ws'); PERFORM pg_temp.home('ws', 'UTC'); PERFORM pg_temp.live('ws', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('wse', 'ws', interval '2 days'); PERFORM pg_temp.person('wim2'); PERFORM pg_temp.person('wen2');
  PERFORM pg_temp.buy('wso', 'wse', 'wim2'); PERFORM pg_temp.buy('wsn', 'wse', 'wen2'); UPDATE public.loyalty_programs SET started_at = now() - interval '1 hour' WHERE id = pg_temp.prog('ws', 'visits');
  PERFORM pg_temp.eq('W-SINCE nobody yet', pg_temp.as_a('ws_owner', format('public.loyalty_host_card(%L)', pg_temp.u('ws')))->'card'->>'whoCame', '[]');
  PERFORM pg_temp.come('wso1', interval '10 minutes');
  PERFORM pg_temp.eq('W-SINCE as many as the list offers', concat_ws(' ', pg_temp.as_a('ws_owner', format('public.loyalty_host_card(%L)', pg_temp.u('ws')))->'card'->'whoCame'->0->>'waiting',
    (SELECT count(*) FROM jsonb_array_elements(pg_temp.as_a('ws_owner', format('public.loyalty_attendance(%L)', pg_temp.u('wse')))->'attendance'->'guests') x WHERE (x->>'canStamp')::boolean)), '1 1');
END $t$;

-- Anything that can be true of a card at once: what each screen says, against
-- what Use, the door and a check-in then answer. Every try is undone.
DO $t$
DECLARE i integer; w text; h uuid; c jsonb; l jsonb; o jsonb; x jsonb; v_door jsonb; v_r uuid; v_did text; v_n integer; v_visits integer; v_bad text := ''; v_yes integer := 0; v_no integer := 0; v_adds integer := 0; v_none integer := 0; v_quiet integer := 0; v_told integer := 0; v_silent integer := 0; v_has uuid[]; v_said text; v_host jsonb; v_why integer := 0; v_want text; v_sees text; v_block integer; v_at text; v_e text; v_kinds text[]; v_paused boolean; v_held boolean; v_both boolean; v_off jsonb; v_gap integer; v_apart integer := 0; v_then integer := 0; v_stuck integer := 0; v_ids uuid[]; v_prices integer[] := ARRAY[0, 60, 150, 190, 400]; v_who text[] := ARRAY['una2','una2','una2','una2','px_finance_manager','nia2'];
BEGIN
  PERFORM pg_temp.brand('px'); PERFORM pg_temp.home('px', 'UTC'); PERFORM pg_temp.event('pxe', 'px', interval '1 hour', 10000); PERFORM pg_temp.event('pxf', 'px', interval '-3 days', 10000);
  PERFORM pg_temp.live('px', pg_temp.draft('visits', 3)); PERFORM pg_temp.live('px', pg_temp.draft('points', NULL, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free bottle","worthMinor":2000,"price":150},{"key":null,"kind":"item","title":"A free soda","worthMinor":300,"price":40}]}'));
  FOREACH w IN ARRAY ARRAY['una2','nia2'] LOOP PERFORM pg_temp.person(w); END LOOP;
  FOREACH w IN ARRAY ARRAY['una2','px_finance_manager','nia2'] LOOP
    IF w <> 'nia2' THEN PERFORM pg_temp.stamps('px', w, 4, 2); INSERT INTO public.loyalty_balances(holder_id, program_id, promise) VALUES (pg_temp.holder('px', w), pg_temp.prog('px', 'points'), public.loyalty_deal(public.loyalty_version_now(pg_temp.prog('px', 'points')))) ON CONFLICT DO NOTHING; END IF;
    PERFORM pg_temp.buy(w || '_e', 'pxe', w, 1, 10000); PERFORM pg_temp.buy(w || '_f', 'pxf', w, 1, 10000);
  END LOOP;
  -- Each program with days off of its own: the one that is named is the one the date is about, on the list and the event page.
  BEGIN
    UPDATE public.loyalty_balances SET amount = 190 WHERE holder_id = pg_temp.holder('px', 'una2') AND program_id = pg_temp.prog('px', 'points');
    v_said := '';
    FOR x IN SELECT value FROM jsonb_array_elements('[[[0,1,2,3],[0]], [[0],[0,1,2,3]], [[0,1],[0,1]], [[0],[]], [[],[0]], [[],[]]]') LOOP
      PERFORM pg_temp.off('px', ARRAY(SELECT value::integer FROM jsonb_array_elements_text(x->0)), 'visits'); PERFORM pg_temp.off('px', ARRAY(SELECT value::integer FROM jsonb_array_elements_text(x->1)), 'points');
      l := pg_temp.row('una2', 'px'); o := pg_temp.offer('una2', 'px', 'pxe')->'mine'; c := pg_temp.mine('una2', 'px');
      v_said := v_said || format('%s %s %s %s%s; ', l->>'rewardTitle', l->>'kind', l->>'state', COALESCE((l->>'nextOn')::date - pg_temp.day('px', 0)::date, 0),
        CASE WHEN concat_ws(' ', o->>'rewardTitle', o->>'kind', o->>'state', o->>'reason', o->>'nextOn', o->>'line', o->>'have', o->>'need') <> concat_ws(' ', l->>'rewardTitle', l->>'kind', l->>'state', l->>'reason', l->>'nextOn', l->>'line', l->>'have', l->>'need')
          OR concat_ws(' ', c->>'state', c->>'reason', c->>'nextOn') <> concat_ws(' ', l->>'state', l->>'reason', l->>'nextOn') THEN ' but not everywhere' ELSE '' END);
    END LOOP;
    -- Nothing to use yet, and the host is paused.
    UPDATE public.loyalty_rewards SET state = 'used', used_at = now() WHERE holder_id = pg_temp.holder('px', 'una2'); UPDATE public.loyalty_balances SET amount = 1 WHERE holder_id = pg_temp.holder('px', 'una2');
    v_at := pg_temp.row('una2', 'px')->>'line'; UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '1 hour' WHERE id = pg_temp.card('px');
    v_at := concat_ws(' | ', v_at, (SELECT concat_ws(' ', y->>'state', y->>'reason', y->>'line') FROM (SELECT pg_temp.row('una2', 'px') AS y) q));
    RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
  END;
  PERFORM pg_temp.eq('R-PROMISE the name and the date are of one reward', v_said, 'A free bottle points not_today 1; A free cocktail visits not_today 1; A free cocktail visits not_today 2; A free bottle points ready 0; A free cocktail visits ready 0; A free cocktail visits ready 0; ');
  PERFORM pg_temp.eq('R-PROMISE a paused host, while still collecting', v_at, '2 visits to go | collecting clock_stopped This host is paused');
  PERFORM setseed(0.16);
  FOR i IN 1..100 LOOP
    BEGIN
      -- One in four has something on both programs, with today off on each.
      v_both := i % 4 = 1; w := v_who[1 + floor(random() * CASE WHEN v_both THEN 5 ELSE 6 END)]; h := pg_temp.holder('px', w); v_r := pg_temp.reward('px', w); v_at := '#' || i || ' ' || w;
      UPDATE public.loyalty_balances SET amount = floor(random() * 3) WHERE holder_id = h AND program_id = pg_temp.prog('px', 'visits');
      UPDATE public.loyalty_balances SET amount = CASE WHEN v_both THEN 190 WHEN i % 3 = 0 THEN 30 * (i % 2) ELSE v_prices[1 + floor(random() * 5)] END WHERE holder_id = h AND program_id = pg_temp.prog('px', 'points');
      -- One in three has nothing to use, so the card is about getting there.
      -- A stamps reward that is ready, handed over, or ended; or a hold on it or on points, running or run out.
      CASE (CASE WHEN v_both THEN 6 WHEN i % 3 = 0 THEN 0 ELSE floor(random() * 7)::integer END)
        WHEN 0 THEN UPDATE public.loyalty_rewards SET state = 'used', used_at = now() - (ARRAY[interval '3 minutes', '2 days'])[1 + floor(random() * 2)] WHERE id = v_r;
        WHEN 1 THEN UPDATE public.loyalty_rewards SET expires_at = pg_temp.t('px', -2, '23:59:59') WHERE id = v_r;
        WHEN 2 THEN PERFORM pg_temp.use(w, v_r);
        WHEN 3 THEN PERFORM pg_temp.use(w, v_r); UPDATE public.loyalty_rewards SET held_until = now() - interval '1 minute' WHERE id = v_r;
          IF random() < 0.3 THEN UPDATE public.loyalty_balances SET amount = -1 WHERE holder_id = h AND program_id = pg_temp.prog('px', 'visits'); END IF;
        WHEN 4, 5 THEN PERFORM pg_temp.as_a(w, format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('px', 'points'), (SELECT e.value->>'key' FROM public.loyalty_program_versions n, jsonb_array_elements(n.rewards) e WHERE n.program_id = pg_temp.prog('px', 'points') AND n.status = 'live' ORDER BY random() LIMIT 1)));
          IF random() < 0.6 THEN UPDATE public.loyalty_rewards SET held_until = now() - interval '1 minute' WHERE holder_id = h AND state = 'held';
            IF random() < 0.5 THEN UPDATE public.loyalty_balances SET amount = 30 WHERE holder_id = h AND program_id = pg_temp.prog('px', 'points'); END IF; END IF;
        ELSE NULL;
      END CASE;
      -- Days off of its own for each program.
      v_off := '{}';
      FOREACH v_e IN ARRAY ARRAY['visits','points'] LOOP
        v_off := v_off || jsonb_build_object(v_e, CASE floor(random() * CASE WHEN v_both THEN 4 ELSE 6 END)::integer WHEN 0 THEN '[0]' WHEN 1 THEN '[0, 1, 2]' WHEN 2 THEN '[0, 2]' WHEN 3 THEN '[0, 1]' WHEN 4 THEN '[1]' ELSE '[]' END::jsonb);
        PERFORM pg_temp.off('px', ARRAY(SELECT value::integer FROM jsonb_array_elements_text(v_off->v_e)), v_e);
      END LOOP;
      FOREACH v_e IN ARRAY ARRAY['visits','points'] LOOP
        CASE floor(random() * 5)::integer
          WHEN 0 THEN UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'host', new_people_until = now() - interval '1 day' WHERE id = pg_temp.prog('px', v_e);
          WHEN 1, 2 THEN PERFORM pg_temp.closing('px', v_e, pg_temp.t('px', (ARRAY[-2, 0, 1, 10])[1 + floor(random() * 4)], '23:59:59'), pg_temp.t('px', (ARRAY[12, 90])[1 + floor(random() * 2)], '23:59:59'));
            IF random() < 0.2 THEN UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t('px', -91, '23:59:59'), last_use_at = pg_temp.t('px', -1, '23:59:59') WHERE id = pg_temp.prog('px', v_e); END IF;
          ELSE NULL;
        END CASE;
      END LOOP;
      v_paused := random() < 0.15; IF v_paused THEN UPDATE public.loyalty_cards SET clock_stopped_since = now() - interval '1 hour' WHERE id = pg_temp.card('px'); END IF;
      v_held := EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h AND r.state = 'held' AND r.held_until > now());
      v_sees := concat_ws(' ', public.loyalty_person(h, true), public.loyalty_host_program(pg_temp.prog('px', 'visits')), public.loyalty_host_program(pg_temp.prog('px', 'points')));
      -- They have blocked the host, the host them, both or neither.
      v_block := floor(random() * 6); v_at := v_at || ' block ' || v_block;
      IF v_block IN (0, 1) THEN INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u(w), pg_temp.u('px_owner')); END IF;
      IF v_block IN (1, 2) THEN INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('px_owner'), pg_temp.u(w)); END IF;

      v_n := 0; v_visits := 0; c := NULL; l := NULL;
      -- Whatever they have something to use on: held now, or for Use to answer below.
      v_has := ARRAY(SELECT r.program_id FROM public.loyalty_rewards r WHERE r.holder_id = h AND r.state = 'held' AND r.held_until > now());
      IF h IS NOT NULL THEN
        c := public.loyalty_guest_card(h); l := pg_temp.row(w, 'px'); v_host := public.loyalty_person(h, true);
        -- One being handed over can't be used again, and only three things are ever said to stand in the way: none is about who the guest is.
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_host->'rewards') y WHERE y->>'state' = 'held' AND ((y->>'canUse')::boolean OR y->>'reason' IS NOT NULL) OR y->>'reason' NOT IN ('clock_stopped','already_held','blackout'))
           OR v_sees <> concat_ws(' ', v_host, public.loyalty_host_program(pg_temp.prog('px', 'visits')), public.loyalty_host_program(pg_temp.prog('px', 'points'))) THEN v_bad := v_bad || format('[%s the host reads %s] ', v_at, v_host); END IF;
        -- Every reward and every points choice on the card, against Use.
        FOR x IN SELECT value || jsonb_build_object('call', format('public.loyalty_reward_use(%L)', value->>'rewardId'), 'mine', true) FROM jsonb_array_elements(c->'rewards') WHERE value->>'state' <> 'held'
             UNION ALL SELECT value || jsonb_build_object('call', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', value->>'programId', value->>'rewardKey'), 'mine', false) FROM jsonb_array_elements(c->'pointsChoices')
               WHERE NOT (v_held AND EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h AND r.state = 'held' AND r.reward->>'key' = value->>'rewardKey')) LOOP
          BEGIN v_did := pg_temp.code(pg_temp.as_a(w, x->>'call')); RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo'; EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL; END;
          IF v_did = 'true' OR x->>'reason' IS NOT NULL THEN v_has := v_has || (x->>'programId')::uuid; END IF;
          IF v_did = 'true' THEN v_yes := v_yes + 1; v_n := v_n + 1; IF (x->>'mine')::boolean THEN v_visits := v_visits + 1; END IF; ELSE v_no := v_no + 1; END IF;
          IF (x->>'canUse')::boolean IS DISTINCT FROM (v_did = 'true') OR x->>'reason' IS NOT NULL AND x->>'reason' <> v_did OR x->>'state' = 'ready' AND v_did <> 'true' AND x->>'reason' IS NULL THEN
            v_bad := v_bad || format('[%s %s %s says %s %s, Use says %s] ', v_at, x->>'title', x->>'state', x->>'canUse', x->>'reason', v_did); END IF;
          -- The host's card of this guest says the same about each reward.
          IF (x->>'mine')::boolean THEN
            o := (SELECT value FROM jsonb_array_elements(v_host->'rewards') WHERE value->>'rewardId' = x->>'rewardId');
            IF (o->>'canUse')::boolean IS DISTINCT FROM (v_did = 'true') OR o->>'reason' IS NOT NULL AND o->>'reason' <> v_did OR o->>'state' = 'ready' AND v_did <> 'true' AND o->>'reason' IS NULL OR NOT o ? 'nextOn' OR concat_ws(' ', o->>'state', o->>'reason', o->>'nextOn') <> concat_ws(' ', x->>'state', x->>'reason', x->>'nextOn') THEN
              v_bad := v_bad || format('[%s %s the host reads %s, Use says %s] ', v_at, x->>'title', o, v_did); END IF;
            IF o->>'reason' IS NOT NULL THEN v_why := v_why + 1; END IF;
          END IF;
        END LOOP;
        -- The list, the card and the host's list say the same.
        IF (l->>'rewardsReady')::integer IS DISTINCT FROM v_n OR (l->>'state' = 'ready') IS DISTINCT FROM (v_n > 0) OR (l->>'line' = 'Ready to use') IS DISTINCT FROM (v_n > 0) OR (l->>'state' = 'held') IS DISTINCT FROM v_held OR l->>'state' IS DISTINCT FROM c->>'state' OR l->>'reason' IS DISTINCT FROM c->>'reason'
           OR l->>'line' = 'Show this at the door' AND v_paused OR (l->>'state' = 'not_today') AND l->>'reason' IS NULL THEN v_bad := v_bad || format('[%s list %s, %s could be used] ', v_at, l, v_n); END IF;
        -- The one that is named: its own name, kind, reason and date, and none that could be used sooner.
        IF l->>'state' IN ('ready','held','not_today') THEN
          SELECT y.value INTO x FROM jsonb_array_elements((c->'rewards') || (c->'pointsChoices')) y JOIN public.loyalty_programs g ON g.id = (y.value->>'programId')::uuid
           WHERE y.value->>'title' = l->>'rewardTitle' AND g.kind = l->>'kind' AND y.value->>'nextOn' IS NOT DISTINCT FROM l->>'nextOn'
             AND CASE l->>'state' WHEN 'held' THEN y.value->>'state' = 'held' WHEN 'ready' THEN (y.value->>'canUse')::boolean ELSE NOT (y.value->>'canUse')::boolean AND y.value->>'reason' = l->>'reason' END LIMIT 1;
          IF x IS NULL OR l->>'state' = 'not_today' AND EXISTS (SELECT 1 FROM jsonb_array_elements((c->'rewards') || (c->'pointsChoices')) y WHERE y.value->>'nextOn' < COALESCE(l->>'nextOn', '9')) OR l->>'nextOn' IS DISTINCT FROM c->>'nextOn' THEN
            v_bad := v_bad || format('[%s names %s, and no such reward is on the card or one is sooner: %s] ', v_at, l, (c->'rewards') || (c->'pointsChoices'));
          ELSIF l->>'nextOn' IS NOT NULL THEN
            -- And on that day Use says yes.
            v_gap := (l->>'nextOn')::date - pg_temp.day('px', 0)::date; v_then := v_then + 1;
            IF (SELECT count(DISTINCT y.value->>'nextOn') > 1 FROM jsonb_array_elements((c->'rewards') || (c->'pointsChoices')) y) THEN v_apart := v_apart + 1; END IF;
            BEGIN
              PERFORM pg_temp.later('px', make_interval(days => v_gap));
              FOREACH v_e IN ARRAY ARRAY['visits','points'] LOOP PERFORM pg_temp.off('px', ARRAY(SELECT value::integer - v_gap FROM jsonb_array_elements_text(v_off->v_e)), v_e); END LOOP;
              v_did := pg_temp.code(pg_temp.as_a(w, CASE WHEN x ? 'rewardId' THEN format('public.loyalty_reward_use(%L)', x->>'rewardId') ELSE format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', x->>'programId', x->>'rewardKey') END));
              RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
            EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
            END;
            IF v_did <> 'true' THEN v_bad := v_bad || format('[%s %s from %s, and that day Use says %s] ', v_at, l->>'rewardTitle', l->>'nextOn', v_did); END IF;
          END IF;
        -- "To go", have, need and the name are all of one program.
        ELSIF l->>'kind' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c->'programs') p WHERE p.value->>'kind' = l->>'kind' AND l->>'toGoUnit' = l->>'kind' AND concat_ws(' ', p.value->>'have', p.value->>'need', p.value->>'toGo') = concat_ws(' ', l->>'have', l->>'need', l->>'toGo')
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.value->'deal'->'rewards') y WHERE y.value->>'title' = l->>'rewardTitle')) THEN v_bad := v_bad || format('[%s to go is of two programs: %s] ', v_at, l);
        END IF;
        IF (l->>'line' = 'This host is paused') IS DISTINCT FROM (v_paused AND l->>'state' <> 'closed') THEN v_bad := v_bad || format('[%s paused %s: %s] ', v_at, v_paused, l); END IF;
        IF v_paused AND l->>'state' IN ('collecting','closing') THEN v_stuck := v_stuck + 1; END IF;
        IF (public.loyalty_person(h, false)->>'rewardsReady')::integer IS DISTINCT FROM v_visits THEN v_bad := v_bad || format('[%s the host sees %s, not %s] ', v_at, public.loyalty_person(h, false)->>'rewardsReady', v_visits); END IF;
        -- The door: what it offers can be given, and what can be given is offered.
        v_door := public.loyalty_door_view(pg_temp.u('pxe'), pg_temp.u(w), false)->'rewards';
        FOR v_r IN SELECT r.id FROM public.loyalty_rewards r WHERE r.holder_id = h AND r.state NOT IN ('taken_back','released') LOOP
          BEGIN v_did := pg_temp.give('px_scanner', 'pxe', v_r); RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo'; EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL; END;
          x := (SELECT value FROM jsonb_array_elements(v_door) WHERE value->>'rewardId' = v_r::text);
          IF COALESCE((x->>'canGive')::boolean, false) <> (v_did = 'true') OR x->>'whyNot' <> v_did THEN v_bad := v_bad || format('[%s the door says %s, Given says %s] ', v_at, x, v_did); END IF;
        END LOOP;
      END IF;

      -- The event page, tonight and in three days, against a check-in there.
      FOREACH v_e IN ARRAY ARRAY['e','f'] LOOP
        o := pg_temp.offer(w, 'px', 'px' || v_e);
        BEGIN
          IF v_e = 'f' THEN PERFORM pg_temp.later('px', interval '3 days'); PERFORM pg_temp.at('pxf', GREATEST(now() - interval '1 hour', date_trunc('day', now(), 'UTC')), now() + interval '3 hours', 'UTC'); END IF;
          PERFORM pg_temp.come(w || '_' || v_e || '1'); PERFORM pg_temp.work();
          v_kinds := ARRAY(SELECT g.kind FROM public.loyalty_sources s JOIN public.loyalty_programs g ON g.id = s.program_id WHERE s.kind = 'ticket' AND s.subject_id = pg_temp.u(w || '_' || v_e || '1') AND s.stands);
          RAISE EXCEPTION USING ERRCODE = 'ZZ002', MESSAGE = 'undo';
        EXCEPTION WHEN SQLSTATE 'ZZ002' THEN NULL;
        END;
        IF cardinality(v_kinds) > 0 THEN v_adds := v_adds + 1; ELSE v_none := v_none + 1; END IF;
        IF COALESCE((o->>'counts')::boolean, false) <> (cardinality(v_kinds) > 0) OR EXISTS (SELECT 1 FROM jsonb_array_elements(o->'programs') p WHERE NOT p->>'kind' = ANY (v_kinds)) OR o->'mine'->>'state' = 'collecting' AND NOT o->'mine'->>'kind' = ANY (v_kinds)
           OR o->'mine'->>'state' = 'collecting' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c->'programs') p WHERE p.value->>'kind' = o->'mine'->>'kind' AND concat_ws(' ', p.value->>'have', p.value->>'need') = concat_ws(' ', o->'mine'->>'have', o->'mine'->>'need')
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.value->'deal'->'rewards') y WHERE y.value->>'title' = o->'mine'->>'rewardTitle'))
           -- What they already have is never left out for progress, and is only said as the list says it.
           OR NOT v_paused AND (l->>'state' IN ('ready','held','not_today') OR o->'mine'->>'state' <> 'collecting') AND concat_ws(' ', l->>'state', l->>'line', l->>'reason', l->>'nextOn', l->>'rewardTitle') <> concat_ws(' ', o->'mine'->>'state', o->'mine'->>'line', o->'mine'->>'reason', o->'mine'->>'nextOn', o->'mine'->>'rewardTitle')
          THEN v_bad := v_bad || format('[%s the page for %s says %s, a check-in adds %s, the list %s] ', v_at, v_e, o - 'programs', v_kinds, l); END IF;
        -- "To go" only where tonight still adds, and no word about why not.
        IF v_e = 'e' AND h IS NOT NULL AND NOT v_paused THEN
          IF (w <> 'una2' OR v_block IN (0, 1)) AND l->>'state' IN ('collecting','closing') THEN v_quiet := v_quiet + 1;
            IF concat_ws(' ', l->>'line', l->>'reason', l->>'toGo', l->>'kind', l->>'have', l->>'need', l->>'rewardTitle', c->>'reason') NOT IN ('Loyalty card', 'Closing soon') THEN v_bad := v_bad || format('[%s should say no more than its name: %s] ', v_at, l); END IF; END IF;
          IF EXISTS (SELECT 1 FROM jsonb_array_elements(c->'programs') p WHERE (p->>'canEarn')::boolean <> (p->>'kind' = ANY (v_kinds))) OR l->>'line' LIKE '% to go' AND NOT l->>'kind' = ANY (v_kinds) THEN v_bad := v_bad || format('[%s to go: %s adds %s] ', v_at, l, v_kinds); END IF;
          -- Told that a program is ending: how far only where tonight still adds, else only what they can use, and nothing from a host they have blocked.
          FOR x IN SELECT value FROM jsonb_array_elements(c->'programs') WHERE value->>'stage' = 'closing' LOOP
            PERFORM public.loyalty_tell_closing((x->>'programId')::uuid, 'closing_7_days');
            v_said := (SELECT CASE WHEN m.body LIKE '%Use it by%' THEN 'use' ELSE 'go' END FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u(w) AND m.kind = 'closing_7_days' AND m.data->>'programId' = x->>'programId');
            v_want := CASE WHEN v_block IN (0, 1) THEN NULL WHEN x->>'kind' = ANY (v_kinds) THEN 'go' WHEN (x->>'programId')::uuid = ANY (v_has) THEN 'use' END;
            IF v_said IS NULL THEN v_silent := v_silent + 1; ELSE v_told := v_told + 1; END IF;
            IF v_said IS DISTINCT FROM v_want THEN v_bad := v_bad || format('[%s %s is ending: told %s, not %s] ', v_at, x->>'kind', v_said, v_want); END IF;
          END LOOP;
          IF v_sees <> concat_ws(' ', public.loyalty_person(h, true), public.loyalty_host_program(pg_temp.prog('px', 'visits')), public.loyalty_host_program(pg_temp.prog('px', 'points'))) THEN v_bad := v_bad || format('[%s the host can see it] ', v_at); END IF;
        END IF;
      END LOOP;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'undo';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.eq('R-PROMISE every screen, against the next tap', left(v_bad, 3000), '');
  PERFORM pg_temp.ok(format('R-PROMISE both ways: %s could be used and %s not, %s check-ins added and %s did not, %s times on a card nothing adds to, %s told it is ending and %s not, %s rewards the host reads a reason on, %s named with a day and %s of them while another had a later one, %s collecting with a paused host', v_yes, v_no, v_adds, v_none, v_quiet, v_told, v_silent, v_why, v_then, v_apart, v_stuck), v_yes > 15 AND v_no > 15 AND v_adds > 15 AND v_none > 15 AND v_quiet > 5 AND v_told > 5 AND v_silent > 5 AND v_why > 5 AND v_then > 15 AND v_apart > 5 AND v_stuck > 0);
END $t$;

-- ── Open questions when a program ends at once, or the host leaves ──────────
DO $t$
DECLARE d date;
BEGIN
  PERFORM pg_temp.brand('x'); PERFORM pg_temp.live('x', pg_temp.draft('visits', 3)); PERFORM pg_temp.person('xo'); PERFORM pg_temp.person('xi');
  d := (now() AT TIME ZONE public.loyalty_timezone(pg_temp.u('x')))::date;
  PERFORM pg_temp.stamps('x', 'xi', 1, 9); PERFORM pg_temp.stamps('x', 'xo', 1, 9);
  -- With no last day to earn, the 90 days a host can go back give way only to someone who asked in time.
  PERFORM pg_temp.person('xa'); PERFORM pg_temp.stamps('x', 'xa', 1, 9);
  UPDATE public.loyalty_programs SET started_at = now() - interval '200 days' WHERE id = pg_temp.prog('x', 'visits');
  INSERT INTO public.loyalty_requests(account_id, card_id, visit_on, created_at) VALUES (pg_temp.u('xa'), pg_temp.card('x'), d - 95, now() - interval '90 days'), (pg_temp.u('xa'), pg_temp.card('x'), d - 96, now() - interval '60 days');
  PERFORM pg_temp.eq('X-NINETY', (SELECT string_agg(pg_temp.code(pg_temp.as_a('x_owner', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')', q.id))), ' ' ORDER BY q.visit_on DESC) FROM public.loyalty_requests q WHERE q.card_id = pg_temp.card('x')), 'true too_late');
  DELETE FROM public.loyalty_requests WHERE card_id = pg_temp.card('x');
  UPDATE public.loyalty_programs SET started_at = now() - interval '5 days' WHERE id = pg_temp.prog('x', 'visits');
  INSERT INTO public.loyalty_requests(account_id, card_id, visit_on) VALUES (pg_temp.u('xi'), pg_temp.card('x'), d - 1), (pg_temp.u('xo'), pg_temp.card('x'), d - 9);
  PERFORM public.loyalty_end_requests(pg_temp.card('x'));
  PERFORM pg_temp.eq('X-ONE only what no running program could take is answered', (SELECT string_agg(COALESCE(answer, 'open'), ' ' ORDER BY visit_on) FROM public.loyalty_requests WHERE card_id = pg_temp.card('x')), 'not_found open');
  BEGIN
    DELETE FROM public.loyalty_balances WHERE program_id = pg_temp.prog('x', 'visits');
    PERFORM public.loyalty_close_program(pg_temp.prog('x', 'visits'));
    PERFORM pg_temp.eq('X-AT-ONCE', (SELECT string_agg(stage, ' ') FROM public.loyalty_programs WHERE card_id = pg_temp.card('x')) || ' ' || (SELECT count(*) FROM public.loyalty_requests WHERE card_id = pg_temp.card('x') AND answer IS NULL) || ' ' || (pg_temp.told('xi', 'request_answered') LIKE 'Lantern Room’s program has ended%'), 'closed 0 true');
    RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'undo';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  PERFORM public.loyalty_host_leaves(pg_temp.card('x'));
  PERFORM pg_temp.eq('X-LEFT answered, and only told that the host has left', (SELECT count(*) FROM public.loyalty_requests WHERE card_id = pg_temp.card('x') AND answer IS NULL) || ' ' || COALESCE(pg_temp.told('xi', 'request_answered'), '-') || ' ' || (pg_temp.told('xi', 'host_left') IS NOT NULL), '0 - true');
END $t$;

-- ── "Can't" at two doors in turn ────────────────────────────────────────────
DO $t$
DECLARE v uuid; v_all text;
BEGIN
  PERFORM pg_temp.brand('rr'); PERFORM pg_temp.live('rr', pg_temp.draft('visits', 3)); PERFORM pg_temp.event('ra', 'rr'); PERFORM pg_temp.event('rb', 'rr'); PERFORM pg_temp.person('pip'); PERFORM pg_temp.stamps('rr', 'pip', 3, 4);
  PERFORM pg_temp.buy('rpa', 'ra', 'pip'); PERFORM pg_temp.buy('rpb', 'rb', 'pip'); v := pg_temp.reward('rr', 'pip');
  FOR i IN 1..3 LOOP v_all := concat_ws(' ', v_all, pg_temp.give('rr_scanner', 'ra', v, 'cant'), pg_temp.give('rr_scanner', 'rb', v, 'cant')); END LOOP;
  PERFORM pg_temp.eq('R-TWO-DOORS one each', v_all || ' ' || (SELECT count(*) FROM public.loyalty_reward_events WHERE reward_id = v AND kind = 'refused') || ' ' || ((SELECT count(*) FROM public.loyalty_messages WHERE account_id = pg_temp.u('pip') AND kind = 'cant_give') <= 2), 'true true true true true true 2 true');
END $t$;

-- So the next suite doesn't start with tables that look empty.
ANALYZE public.loyalty_holders, public.loyalty_balances, public.loyalty_visits, public.loyalty_sources, public.loyalty_entries, public.loyalty_rewards, public.loyalty_queue, public.loyalty_messages;
ROLLBACK;
