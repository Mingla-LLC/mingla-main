\set ON_ERROR_STOP on

-- #5022: every loyalty call, as the phones make it, answers in the shape
-- packages/loyalty-contract promises; and the sums give the numbers the
-- approved design shows, in every currency. Everything rolls back.
--
-- FAILS-ON-REVERT: rename any key in an answer and SHAPE fails; round down
-- instead of up in loyalty_work_out and SUMS fails; leave paused out of
-- loyalty_host_view and SHAPE and PAUSED fail.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-SUMS | issue #5022 | visits needed, points prices and give-back are worked out in one place, loyalty_work_out, in whole numbers, always rounding in the host's favour, and the 30% limit is measured in one place, loyalty_card_share: the richest deal any guest can hold on every program that can still earn, at what people really spend (SUMS here, the T-, G- and U- checks in the rules suite)

\set loyalty_examples `cat "$(git rev-parse --show-toplevel)/packages/loyalty-contract/src/examples.json"`

BEGIN;
\ir issue_5022_loyalty_fixture.sql

CREATE TEMP TABLE ex AS SELECT :'loyalty_examples'::jsonb AS all_of;

-- Where the two differ. Null on either side is fine; a missing or extra key,
-- another type, or a list with no example behind it is not.
CREATE FUNCTION pg_temp.shape(p_want jsonb, p_got jsonb, p_at text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE k text; v text := ''; x jsonb;
BEGIN
  IF jsonb_typeof(p_want) = 'null' OR jsonb_typeof(p_got) = 'null' THEN RETURN ''; END IF;
  IF jsonb_typeof(p_want) <> jsonb_typeof(p_got) THEN RETURN format(' %s is a %s, not a %s;', p_at, jsonb_typeof(p_got), jsonb_typeof(p_want)); END IF;
  IF jsonb_typeof(p_want) = 'object' THEN
    FOR k IN SELECT jsonb_object_keys(p_want) UNION SELECT jsonb_object_keys(p_got) LOOP
      IF NOT p_got ? k THEN v := v || format(' %s.%s is missing;', p_at, k);
      ELSIF NOT p_want ? k THEN v := v || format(' %s.%s is extra;', p_at, k);
      ELSE v := v || pg_temp.shape(p_want->k, p_got->k, p_at || '.' || k); END IF;
    END LOOP;
  ELSIF jsonb_typeof(p_want) = 'array' THEN
    FOR x IN SELECT value FROM jsonb_array_elements(p_got) LOOP
      IF jsonb_array_length(p_want) = 0 THEN
        IF jsonb_typeof(x) = 'object' THEN v := v || format(' %s has something the example never shows;', p_at); END IF;
      ELSE v := v || pg_temp.shape(p_want->0, x, p_at || '[]'); END IF;
    END LOOP;
  END IF;
  RETURN v;
END $f$;
CREATE TEMP TABLE seen(call text);
CREATE FUNCTION pg_temp.fits(p_call text, p_got jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v text := pg_temp.shape((SELECT all_of->'answers'->p_call FROM ex), p_got, p_call);
BEGIN
  INSERT INTO seen VALUES (p_call);
  PERFORM pg_temp.ok('SHAPE ' || p_call || v, v = '' AND p_got->>'ok' = 'true');
  RETURN p_got;
END $f$;

DO $t$
DECLARE r jsonb; v uuid; v_req text;
BEGIN
  PERFORM pg_temp.brand('b'); PERFORM pg_temp.event('e', 'b', interval '26 hours'); PERFORM pg_temp.event('tonight', 'b', interval '1 hour');
  PERFORM pg_temp.fits('loyalty_offer', pg_temp.as_a('', format('public.loyalty_offer(%L)', pg_temp.u('b'))));
  PERFORM pg_temp.fits('loyalty_host_card', pg_temp.as_a('b_owner', format('public.loyalty_host_card(%L)', pg_temp.u('b'))));
  PERFORM pg_temp.fits('loyalty_quote', pg_temp.as_a('b_owner', format('public.loyalty_quote(%L, %L)', pg_temp.u('b'), jsonb_build_array(pg_temp.draft('visits', 6), pg_temp.draft('points', NULL, 200)))));
  PERFORM pg_temp.live('b', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('b', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.person('ada', 'Ada Okafor'); PERFORM pg_temp.stamps('b', 'ada', 9, 3);
  PERFORM pg_temp.buy('o', 'e', 'ada', 2, 15000); PERFORM pg_temp.come('o1', interval '1 day'); PERFORM pg_temp.buy('t', 'tonight', 'ada'); PERFORM pg_temp.come('t1'); PERFORM pg_temp.work();
  PERFORM pg_temp.person('ben'); PERFORM pg_temp.buy('bn', 'tonight', 'ben');
  PERFORM pg_temp.fits('loyalty_program_save', pg_temp.save('b', pg_temp.draft('points', NULL, 320)));
  PERFORM pg_temp.fits('loyalty_program_save', pg_temp.save('b', pg_temp.draft('visits', 5), NULL, true));
  PERFORM pg_temp.fits('loyalty_program_stage', pg_temp.stage('b', 'visits', 'close', NULL, true));
  PERFORM pg_temp.fits('my_loyalty_cards', pg_temp.as_a('ada', 'public.my_loyalty_cards()'));
  PERFORM pg_temp.fits('loyalty_request', pg_temp.as_a('ada', format('public.loyalty_request(''ask'', %L, %L, ''I was there'')', pg_temp.card('b'), current_date - 20)));
  PERFORM pg_temp.fits('loyalty_card', pg_temp.as_a('ada', format('public.loyalty_card(%L)', pg_temp.card('b'))));
  PERFORM pg_temp.fits('loyalty_offer', pg_temp.as_a('ada', format('public.loyalty_offer(%L, %L)', pg_temp.u('b'), pg_temp.u('e'))));
  r := pg_temp.fits('loyalty_host_card', pg_temp.as_a('b_owner', format('public.loyalty_host_card(%L)', pg_temp.u('b'))));
  PERFORM pg_temp.ok('HOST ' || (r->'card'->'whoCame')::text, jsonb_array_length(r->'card'->'whoCame') = 1 AND r->'card'->>'openRequests' = '1' AND jsonb_array_length(r->'card'->'programs') = 2);
  PERFORM pg_temp.fits('loyalty_people', pg_temp.as_a('b_owner', format('public.loyalty_people(%L, NULL, NULL, %L)', pg_temp.u('b'), pg_temp.holder('b', 'ada'))));
  PERFORM pg_temp.fits('loyalty_entry_by_hand', pg_temp.as_a('b_owner', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''She was there'')', pg_temp.holder('b', 'ada'), current_date - 30)));
  PERFORM pg_temp.fits('loyalty_attendance', pg_temp.as_a('b_owner', format('public.loyalty_attendance(%L)', pg_temp.u('e'))));
  r := pg_temp.fits('loyalty_request', pg_temp.as_a('b_owner', format('public.loyalty_request(''list'', p_brand_id => %L)', pg_temp.u('b'))));
  PERFORM pg_temp.fits('loyalty_request', pg_temp.as_a('b_owner', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''not_found'')', r->'requests'->0->>'requestId')));
  v := (SELECT id FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('b', 'ada') AND state = 'ready' ORDER BY created_at LIMIT 1);
  PERFORM pg_temp.fits('loyalty_reward_use', pg_temp.as_a('ada', format('public.loyalty_reward_use(%L)', v)));
  PERFORM pg_temp.fits('loyalty_door_card', pg_temp.as_a('b_scanner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('tonight'), 'ticket:' || pg_temp.u('t1'))));
  PERFORM pg_temp.fits('loyalty_door_card', pg_temp.as_a('b_owner', format('public.loyalty_door_card(%L, %L)', pg_temp.u('tonight'), 'ticket:' || pg_temp.u('bn1'))));
  PERFORM pg_temp.fits('loyalty_reward_give', pg_temp.as_a('b_scanner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('tonight'), v)));
  PERFORM pg_temp.fits('loyalty_reward_missing', pg_temp.as_a('ada', format('public.loyalty_reward_missing(%L)', v)));
  -- Points held, a closing program and a used reward, all on one card.
  PERFORM pg_temp.stage('b', 'visits', 'close');
  PERFORM pg_temp.as_a('ada', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b', 'points'), (SELECT rewards->0->>'key' FROM public.loyalty_program_versions WHERE program_id = pg_temp.prog('b', 'points') LIMIT 1)));
  PERFORM pg_temp.fits('loyalty_card', pg_temp.as_a('ada', format('public.loyalty_card(%L)', pg_temp.card('b'))));
  PERFORM pg_temp.fits('my_loyalty_cards', pg_temp.as_a('ada', 'public.my_loyalty_cards()'));
  PERFORM pg_temp.fits('loyalty_offer', pg_temp.as_a('ada', format('public.loyalty_offer(%L)', pg_temp.u('b'))));
  UPDATE public.loyalty_requests SET answered_by = NULL, ended_by_closing = true WHERE card_id = pg_temp.card('b') AND answer = 'not_found';
  PERFORM pg_temp.eq('ENDED a request the program ended has the second shape', pg_temp.shape((SELECT all_of->'answers'->'loyalty_card'->'card'->'requests'->1 FROM ex), pg_temp.as_a('ada', format('public.loyalty_card(%L)', pg_temp.card('b')))->'card'->'requests'->0, 'request'), '');
  PERFORM pg_temp.fits('loyalty_host_card', pg_temp.as_a('b_owner', format('public.loyalty_host_card(%L)', pg_temp.u('b'))));

  -- Points taken back while a reward waits: why it stopped.
  INSERT INTO public.loyalty_entries(balance_id, amount, kind, round) SELECT id, x.price - amount, 'points', round FROM public.loyalty_balances, LATERAL (SELECT (rewards->0->>'price')::bigint AS price FROM public.loyalty_program_versions WHERE program_id = pg_temp.prog('b', 'points') LIMIT 1) x WHERE program_id = pg_temp.prog('b', 'points') AND holder_id = pg_temp.holder('b', 'ada');
  PERFORM pg_temp.eq('ENDED she is using one', pg_temp.as_a('ada', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b', 'points'), (SELECT rewards->0->>'key' FROM public.loyalty_program_versions WHERE program_id = pg_temp.prog('b', 'points') LIMIT 1)))->'reward'->>'state', 'held');
  PERFORM public.loyalty_remove_day(pg_temp.holder('b', 'ada'), y.host_day, pg_temp.u('b_owner'), 'Test') FROM (SELECT DISTINCT v2.host_day FROM public.loyalty_visits v2 JOIN public.loyalty_sources s ON s.visit_id = v2.id AND s.stands WHERE v2.holder_id = pg_temp.holder('b', 'ada')) y;
  r := pg_temp.as_a('ada', format('public.loyalty_card(%L)', pg_temp.card('b')))->'card'->'lastHold';
  PERFORM pg_temp.eq('ENDED a hold that points taken back ended', concat_ws(' ', r->>'ended', r->>'reason', pg_temp.shape((SELECT all_of->'holdEnds'->1 FROM ex), r, 'lastHold')), 'ran_out points_taken_back ');

  -- Mingla.
  PERFORM pg_temp.person('boss');
  INSERT INTO public.admin_users(email, role, status) SELECT email, 'admin', 'active' FROM auth.users WHERE id = pg_temp.u('boss');
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('boss')::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('boss'), 'role', 'authenticated', 'email', (SELECT email FROM auth.users WHERE id = pg_temp.u('boss')))::text, true);
  r := public.loyalty_admin('look_up', 'Checking the shape', pg_temp.u('b'));
  PERFORM pg_temp.eq('LOOK-UP names nobody unless asked', r->>'people', NULL);
  PERFORM pg_temp.as_server();
  PERFORM pg_temp.fits('loyalty_admin', r);
  r := pg_temp.as_a('boss', format('public.loyalty_admin(''look_up'', ''Guest wrote in'', %L, ''{"search":" oka "}'')', pg_temp.u('b')));
  PERFORM pg_temp.fits('loyalty_admin', r);
  PERFORM pg_temp.eq('LOOK-UP finds her by part of her name', r->'people'->0->>'holderId', pg_temp.holder('b', 'ada')::text);

  PERFORM pg_temp.eq('ALL every call the contract names was made', (SELECT string_agg(DISTINCT call, ' ' ORDER BY call) FROM seen), (SELECT string_agg(k, ' ' ORDER BY k) FROM ex, jsonb_object_keys(all_of->'answers') k));
  PERFORM pg_temp.eq('WORDS each refusal reads the same', (SELECT string_agg(k || ' ' || w, ' | ' ORDER BY k) FROM (SELECT k, public.loyalty_refusal_words(k) w FROM ex, jsonb_object_keys(all_of->'refusals') k) z),
    (SELECT string_agg(key || ' ' || value, ' | ' ORDER BY key) FROM ex, jsonb_each_text(all_of->'refusals')));
  -- Adversarial: ids that aren't there, empty and odd input. A plain no, never an error.
  PERFORM pg_temp.eq('ODD ' || q, COALESCE(pg_temp.as_a('b_owner', q)->>'ok', 'error'), 'false') FROM unnest(ARRAY[
    format('public.loyalty_card(%L)', gen_random_uuid()), 'public.loyalty_card(NULL)', format('public.loyalty_host_card(%L)', gen_random_uuid()), 'public.loyalty_host_card(NULL)',
    format('public.loyalty_quote(%L, ''{}'')', pg_temp.u('b')), format('public.loyalty_quote(%L, NULL)', pg_temp.u('b')), format('public.loyalty_quote(%L, ''[{"kind":"visits","givebackBps":-5,"rewards":[]}]'')', pg_temp.u('b')),
    format('public.loyalty_program_stage(%L, ''sideways'')', pg_temp.prog('b', 'points')), 'public.loyalty_program_stage(NULL, NULL)',
    format('public.loyalty_door_card(%L, ''ticket:nope'')', pg_temp.u('e')), format('public.loyalty_door_card(%L, NULL)', pg_temp.u('e')), 'public.loyalty_door_card(NULL, NULL)',
    'public.loyalty_reward_use()', format('public.loyalty_reward_use(%L)', gen_random_uuid()), format('public.loyalty_reward_give(%L, %L, ''eat'')', pg_temp.u('e'), gen_random_uuid()),
    'public.loyalty_request(''shout'')', format('public.loyalty_request(''answer'', p_request_id => %L)', gen_random_uuid()), format('public.loyalty_attendance(%L)', gen_random_uuid()),
    format('public.loyalty_entry_by_hand(%L, ''add'', NULL, ''x'')', pg_temp.holder('b', 'ada')), 'public.loyalty_admin(''look_up'', ''x'')', format('public.loyalty_people(%L)', gen_random_uuid()), 'public.loyalty_reward_missing(NULL)']) q;
END $t$;

-- The host card says it is paused exactly while adding a visit is refused for it.
DO $t$
DECLARE v_said text := ''; v_day integer := 10; x text;
BEGIN
  PERFORM pg_temp.brand('pz'); PERFORM pg_temp.live('pz', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('pia'); PERFORM pg_temp.stamps('pz', 'pia', 1, 3);
  FOREACH x IN ARRAY ARRAY['running','paused','resumed'] LOOP
    IF x = 'paused' THEN PERFORM public.loyalty_stop_clock(pg_temp.card('pz')); ELSIF x = 'resumed' THEN PERFORM public.loyalty_start_clock(pg_temp.card('pz')); END IF;
    v_day := v_day + 1;
    v_said := v_said || format('%s: %s, finance %s, add %s; ', x,
      pg_temp.as_a('pz_owner', format('public.loyalty_host_card(%L)', pg_temp.u('pz')))->'card'->>'paused',
      pg_temp.as_a('pz_finance_manager', format('public.loyalty_host_card(%L)', pg_temp.u('pz')))->'card'->>'paused',
      COALESCE((SELECT COALESCE(a->>'code', 'ok') FROM pg_temp.as_a('pz_owner', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''Was there'')', pg_temp.holder('pz', 'pia'), current_date - v_day)) a), 'nothing'));
  END LOOP;
  PERFORM pg_temp.eq('PAUSED', v_said, 'running: false, finance false, add ok; paused: true, finance true, add clock_stopped; resumed: false, finance false, add ok; ');
  PERFORM public.loyalty_stop_clock(pg_temp.card('pz'));
  PERFORM pg_temp.eq('PAUSED not for the door, nor a stranger', pg_temp.as_a('pz_scanner', format('public.loyalty_host_card(%L)', pg_temp.u('pz')))::text || pg_temp.as_a('pia', format('public.loyalty_host_card(%L)', pg_temp.u('pz')))::text,
    public.loyalty_refusal('not_allowed')::text || public.loyalty_refusal('not_allowed')::text);
END $t$;

-- ── The sums ────────────────────────────────────────────────────────────────
-- 25 rows worked out by the approved design's own code.
DO $t$
DECLARE v_wrong integer; v_all integer;
BEGIN
  WITH d(cur, spend, back, worth, mode, want, n, vfar, p1, p2, vis, sfar, total) AS (VALUES
    ('USD',100,100,1400,'visits',1400,12,1,NULL,NULL,NULL,NULL,1.166666667),
    ('USD',100,2100,12000,'both',1143,12,1,1150,2290,1150,1,10.104803493),
    ('USD',300,1200,2500,'spend',NULL,NULL,NULL,210,420,70,1,0.119047619),
    ('USD',500,300,1800,'visits',120,12,1,NULL,NULL,NULL,NULL,0.300000000),
    ('USD',500,2400,1000,'both',17,12,1,90,170,18,1,0.284313725),
    ('USD',1200,1400,12000,'spend',NULL,NULL,NULL,860,1720,72,1,0.139534884),
    ('USD',1900,500,2500,'visits',27,12,1,NULL,NULL,NULL,NULL,0.109649123),
    ('USD',1900,2600,1500,'both',7,7,0,120,240,7,0,0.237781955),
    ('USD',2800,1700,1000,'spend',NULL,NULL,NULL,60,120,3,0,0.166666667),
    ('USD',3500,700,12000,'visits',49,12,1,NULL,NULL,NULL,NULL,0.285714286),
    ('USD',3500,2800,2000,'both',5,5,0,150,290,5,0,0.252216749),
    ('USD',4800,1900,1500,'spend',NULL,NULL,NULL,80,160,2,0,0.187500000),
    ('USD',7700,1000,1000,'visits',2,3,0,NULL,NULL,NULL,NULL,0.043290043),
    ('USD',7700,3000,4500,'both',4,4,0,300,600,4,0,0.296103896),
    ('USD',11000,2100,2000,'spend',NULL,NULL,NULL,100,200,1,0,0.200000000),
    ('USD',15000,1200,1500,'visits',1,3,0,NULL,NULL,NULL,NULL,0.033333333),
    ('NGN',200000,300,1500000,'both',500,12,1,10000,20000,500,1,0.640000000),
    ('NGN',200000,3000,800000,'spend',NULL,NULL,NULL,270,540,14,1,0.296296296),
    ('NGN',350000,2700,250000,'visits',3,3,0,NULL,NULL,NULL,NULL,0.238095238),
    ('NGN',800000,2300,1500000,'both',17,12,1,1310,2610,17,1,0.271192529),
    ('NGN',1250000,2000,800000,'spend',NULL,NULL,NULL,400,800,4,0,0.200000000),
    ('NGN',1950000,1700,250000,'visits',1,3,0,NULL,NULL,NULL,NULL,0.042735043),
    ('NGN',4000000,1300,1500000,'both',6,6,0,2310,4620,6,0,0.127435065),
    ('NGN',7700000,1000,800000,'spend',NULL,NULL,NULL,800,1600,2,0,0.100000000),
    ('NGN',10000000,700,250000,'visits',1,3,0,NULL,NULL,NULL,NULL,0.008333333)
  ), x AS (SELECT d.*,
      CASE WHEN mode <> 'spend' THEN public.loyalty_work_out(public.loyalty_step(cur), spend, back, mode = 'both', jsonb_build_object('kind', 'visits', 'rewards', jsonb_build_array(jsonb_build_object('title', 'A', 'worthMinor', worth))), 0) END AS a,
      CASE WHEN mode <> 'visits' THEN public.loyalty_work_out(public.loyalty_step(cur), spend, back, mode = 'both', jsonb_build_object('kind', 'points', 'rewards', jsonb_build_array(jsonb_build_object('title', 'A', 'worthMinor', worth), jsonb_build_object('title', 'B', 'worthMinor', worth * 2))), 0) END AS b FROM d)
  SELECT count(*), count(*) FILTER (WHERE (a->>'visitsWanted')::numeric IS DISTINCT FROM want OR (a->>'visitsNeeded')::numeric IS DISTINCT FROM n OR (a->>'tooFar')::boolean IS DISTINCT FROM (vfar = 1)
      OR (b->'rewards'->0->>'price')::numeric IS DISTINCT FROM p1 OR (b->'rewards'->1->>'price')::numeric IS DISTINCT FROM p2 OR (b->'rewards'->0->>'visits')::numeric IS DISTINCT FROM vis OR (b->>'tooFar')::boolean IS DISTINCT FROM (sfar = 1)
      OR abs(COALESCE((a->>'num')::numeric / (a->>'den')::numeric, 0) + COALESCE((b->>'num')::numeric / (b->>'den')::numeric, 0) - total) > 0.00000001) INTO v_all, v_wrong FROM x;
  PERFORM pg_temp.ok(format('SUMS-DESIGN %s of %s differ', v_wrong, v_all), v_wrong = 0 AND v_all >= 20);

  -- Every currency, by the rule itself: the fewest visits, and the lowest price
  -- in tens, that never give back more than the host chose.
  WITH g AS (
    SELECT cur, spend * public.loyalty_step(cur) / 100 * k AS spend, back, worth * public.loyalty_step(cur) / 100 * k AS worth, m, public.loyalty_step(cur) AS step
      FROM unnest(ARRAY['USD','GBP','EUR','CAD','NGN']) cur, unnest(ARRAY[333, 1200, 1999, 4875, 15000]) spend, generate_series(100, 3000, 145) back, unnest(ARRAY[250, 400, 1399, 1500, 12000]) worth, unnest(ARRAY[1, 2]) m, unnest(ARRAY[1, 3]) k
  ), x AS (SELECT g.*,
      public.loyalty_work_out(step, spend, back, m = 2, jsonb_build_object('kind', 'visits', 'rewards', jsonb_build_array(jsonb_build_object('title', 'A', 'worthMinor', worth))), 0) AS a,
      public.loyalty_work_out(step, spend, back, m = 2, jsonb_build_object('kind', 'points', 'rewards', jsonb_build_array(jsonb_build_object('title', 'A', 'worthMinor', worth))), 0) AS b FROM g
  ), y AS (SELECT x.*, (a->>'visitsWanted')::numeric AS want, (a->>'visitsNeeded')::numeric AS n, (b->'rewards'->0->>'price')::numeric AS p FROM x)
  SELECT count(*), count(*) FILTER (WHERE NOT (want * back * spend >= worth::numeric * 10000 * m AND (want - 1) * back * spend < worth::numeric * 10000 * m
      AND n = LEAST(12, GREATEST(3, want)) AND p % 10 = 0 AND p * back * step >= worth::numeric * 10000 * m AND (p - 10) * back * step < worth::numeric * 10000 * m
      AND (b->>'freeVisitPoints')::numeric = GREATEST(1, div(p, 10)) AND (b->>'dayCapPoints')::numeric = p)) INTO v_all, v_wrong FROM y;
  PERFORM pg_temp.ok(format('SUMS-RULE %s of %s differ', v_wrong, v_all), v_wrong = 0 AND v_all = 10500);
END $t$;

ROLLBACK;
