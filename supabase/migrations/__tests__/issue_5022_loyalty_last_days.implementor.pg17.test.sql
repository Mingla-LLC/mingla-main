\set ON_ERROR_STOP on

-- #5022: a last day includes the whole of that day where the host is, and an
-- event that began on it counts past midnight. "Who came?" leaves out events
-- from before the card could count them, and a second "Can't give" changes
-- nothing. Everything rolls back.
--
-- FAILS-ON-REVERT: compare a last day with the clock alone in
-- loyalty_still_open and N-USE, N-GIVE and M-USE fail; drop the event half of
-- loyalty_open_from and P- and N- fail; go back to the exact moment in
-- loyalty_earns_on and M-EARN, M-LATE and N-EARN fail; let the care round use
-- today alone and N-KEPT and N-CLOSING fail; take the price from
-- loyalty_version_now at the door and V-OLD fails; move dates by the exact
-- moment in loyalty_move_dates and S-MOVED fails; drop loyalty_can_tick from the
-- list or the count and W-BEFORE fails; take the exact moment in
-- loyalty_can_earn and M-SHARE fails; drop the repeat check from
-- loyalty_reward_give and R-AGAIN fails.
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
  PERFORM pg_temp.eq('E-DAY by the event''s day, or never sooner than the moment', (SELECT string_agg(public.loyalty_earns_on(x.last, ny, x.day, x.at)::text, ' ' ORDER BY x.n) FROM (VALUES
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
  PERFORM pg_temp.ok('N-SHARE until then', NOT public.loyalty_can_earn(pg_temp.prog('n', 'visits')));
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

ROLLBACK;
