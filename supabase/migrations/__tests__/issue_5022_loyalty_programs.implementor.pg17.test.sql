\set ON_ERROR_STOP on

-- #5022: promises, roles, rewards at the door, the head start, and what time,
-- a stopped clock and leaving do to a card. Happy and adversarial.
-- Everything rolls back.
--
-- FAILS-ON-REVERT: make loyalty_program_save store v_deal instead of the
-- merged deal in loyalty_balances.promise and P-ADA fails; take the check out of loyalty_must_fit and
-- P-THIRTY-START fails; drop "granted_via"
-- from loyalty_role and A-MINGLA fails; drop loyalty_free_holds from
-- loyalty_reward_use and H-LAPSED fails; drop the warning test from the quiet
-- lapse in loyalty_care_card and Q-WARN-FIRST fails; drop the trigger
-- loyalty_guard_brand_delete and D-OLD-APP fails; raise instead of returning
-- in it and D-KEPT fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-NO-DELETE-WITH-HOLDERS | issue #5022 | a loyalty program or card that anyone holds cannot be deleted, by any caller (D-CALL, D-DATABASE)
-- MINGLA-INVARIANT: I-5022-LOYALTY-PROMISE | issue #5022 | a guest partway through a visits round is never moved to worse terms: a save can only add the better parts to the newest round they have begun, and a round that opens again keeps the deal it ran on (the P- checks, U-TWIN in the rules suite)
-- MINGLA-INVARIANT: I-5022-LOYALTY-NOTICE | issue #5022 | a points change that is worse for guests waits 90 days, and saving again replaces it with a fresh 90 days (W-RAISE to W-LIVE)
-- MINGLA-INVARIANT: I-5022-LOYALTY-USED-ONCE | issue #5022 | every change to a reward happens while the guest's card row is held, so of two people giving it at once one works and the other is told it is already used (H-TWICE, H-USED)
-- MINGLA-INVARIANT: I-5022-LOYALTY-HEAD-START-ONCE | issue #5022 | a head start is given once per person per card, ever, by scrambled fingerprint, which outlives the account (U-SECOND, U-BACK)
-- MINGLA-INVARIANT: I-5022-LOYALTY-OWN-CARD-ONLY | issue #5022 | a guest call only ever finds cards by auth.uid(), and a card that is someone else's answers exactly like one that does not exist (A-OWN-ONLY, A-USE-OTHERS)
-- MINGLA-INVARIANT: I-5022-LOYALTY-BRAND-WAITS-FOR-CARDS | issue #5022 | a brand people are collecting with, or hold a usable reward from, is not deleted until its card's last day to use; the refused attempt starts the closing in the same commit (D-OLD-APP to D-AFTER)
-- MINGLA-INVARIANT: I-5022-LOYALTY-ACCOUNT-NEVER-BLOCKED | issue #5022 | a host deleting their account succeeds even when every loyalty function fails, and so does deleting a brand with nobody collecting (D-ACCOUNT, G-NEVER-BLOCKED)

BEGIN;
\ir issue_5022_loyalty_fixture.sql

-- ── Who may do what ─────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v text; v_admin uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.brand('b'); PERFORM pg_temp.event('e', 'b'); PERFORM pg_temp.brand('b2', 'Harmattan Club'); PERFORM pg_temp.event('e_two', 'b2'); PERFORM pg_temp.person('ada', 'Ada Okafor'); PERFORM pg_temp.person('stranger');
  FOREACH v IN ARRAY ARRAY['b_event_manager','b_finance_manager','b_marketing_manager','b_scanner','b2_owner','stranger'] LOOP
    PERFORM pg_temp.eq('A-SAVE ' || v, pg_temp.save('b', pg_temp.draft('visits', 6), v)->>'code', 'not_allowed');
  END LOOP;
  r := pg_temp.save('b', pg_temp.draft('visits', 6), NULL, true);
  PERFORM pg_temp.ok('S-PREVIEW saves nothing: ' || (r->>'saved'), r->>'ok' = 'true' AND r->>'saved' = 'false' AND NOT EXISTS (SELECT 1 FROM public.loyalty_cards WHERE brand_id = pg_temp.u('b')));
  PERFORM pg_temp.live('b', pg_temp.draft('visits', 6));
  FOREACH v IN ARRAY ARRAY['b_event_manager','b_finance_manager','b_scanner','stranger'] LOOP
    PERFORM pg_temp.eq('A-CLOSE ' || v, pg_temp.stage('b', 'visits', 'close', v)->>'code', 'not_allowed');
  END LOOP;
  PERFORM pg_temp.ok('A-SEE finance and marketing can look, a scanner can’t',
    pg_temp.as_a('b_finance_manager', format('public.loyalty_host_card(%L)', pg_temp.u('b')))->'card'->'can' = '{"edit":false,"fix":false,"see":true}'
    AND pg_temp.as_a('b_marketing_manager', format('public.loyalty_host_card(%L)', pg_temp.u('b')))->>'ok' = 'true'
    AND pg_temp.as_a('b_scanner', format('public.loyalty_host_card(%L)', pg_temp.u('b')))->>'code' = 'not_allowed');

  -- A seat Mingla gave itself is not the brand's own.
  PERFORM pg_temp.person('ming');
  INSERT INTO public.admin_users(id, email, role, status) VALUES (v_admin, (SELECT email FROM auth.users WHERE id = pg_temp.u('ming')), 'admin', 'invited');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at, granted_via, granted_admin_user_id)
  VALUES (pg_temp.u('b'), pg_temp.u('ming'), 'brand_admin', now(), now(), 'mingla_admin', v_admin);
  PERFORM pg_temp.eq('A-MINGLA edits nothing', pg_temp.save('b', pg_temp.draft('visits', 5), 'ming')->>'code', 'not_allowed');
  PERFORM pg_temp.eq('A-MINGLA sees nothing', pg_temp.as_a('ming', format('public.loyalty_host_card(%L)', pg_temp.u('b')))->>'code', 'not_allowed');

  -- At the door.
  PERFORM pg_temp.stamps('b', 'ada', 6); PERFORM pg_temp.buy('o', 'e', 'ada'); PERFORM pg_temp.person('bar'); PERFORM pg_temp.person('bar2');
  PERFORM pg_temp.invite('e', 'bar'); PERFORM pg_temp.invite('e_two', 'bar2');
  FOREACH v IN ARRAY ARRAY['bar2','b_finance_manager','ming','ada','stranger'] LOOP
    PERFORM pg_temp.eq('A-GIVE ' || v, pg_temp.as_a(v, format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), pg_temp.reward('b', 'ada')))->>'code', 'not_allowed');
    PERFORM pg_temp.eq('A-DOOR ' || v, pg_temp.as_a(v, format('public.loyalty_door_card(%L, %L)', pg_temp.u('e'), 'ticket:' || pg_temp.u('o1')))->>'code', 'not_allowed');
  END LOOP;
  -- Their own event does not open another host's card.
  PERFORM pg_temp.eq('A-OTHER-EVENT', pg_temp.as_a('bar2', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e_two'), pg_temp.reward('b', 'ada')))->>'code', 'not_available');
  PERFORM pg_temp.eq('A-NOT-HERE', pg_temp.as_a('bar2', format('public.loyalty_door_card(%L, %L)', pg_temp.u('e_two'), 'ticket:' || pg_temp.u('o1')))->>'code', 'not_here');
  -- Finance can't answer guests; someone else's card is as good as none.
  PERFORM pg_temp.eq('A-REQUESTS', pg_temp.as_a('b_finance_manager', format('public.loyalty_request(''list'', p_brand_id => %L)', pg_temp.u('b')))->>'code', 'not_allowed');
  PERFORM pg_temp.eq('A-OWN-ONLY', pg_temp.as_a('stranger', format('public.loyalty_card(%L)', pg_temp.card('b')))->>'code', 'not_available');
  PERFORM pg_temp.eq('A-USE-OTHERS', pg_temp.as_a('stranger', format('public.loyalty_reward_use(%L)', pg_temp.reward('b', 'ada')))->>'code', 'not_available');
  PERFORM pg_temp.ok('A-ANON', pg_temp.as_a('', 'public.my_loyalty_cards()') #>> '{}' LIKE '42501%');
END $t$;

-- ── A reward's life ─────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v uuid := pg_temp.reward('b', 'ada'); v_ends timestamptz;
BEGIN
  r := pg_temp.as_a('ada', format('public.loyalty_reward_use(%L)', v));
  PERFORM pg_temp.eq('H-HELD', r->'reward'->>'state', 'held');
  PERFORM pg_temp.eq('H-SAME a second tap shows the same hold', pg_temp.as_a('ada', format('public.loyalty_reward_use(%L)', v))->'reward'->>'heldUntil', r->'reward'->>'heldUntil');
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE id = v;
  r := pg_temp.as_a('ada', format('public.loyalty_reward_use(%L)', v));
  PERFORM pg_temp.ok('H-LAPSED a hold that ran out can be used again at once', r->'reward'->>'state' = 'held' AND (r->'reward'->>'heldUntil')::timestamptz > now()
    AND EXISTS (SELECT 1 FROM public.loyalty_reward_events WHERE reward_id = v AND kind = 'lapsed'));
  r := pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), v));
  PERFORM pg_temp.ok('H-GIVEN ' || (r->'door'->'rewards')::text, r->'door'->'rewards'->0->>'state' = 'used' AND (r->'door'->'rewards'->0->>'canUndo')::boolean AND (r->'door'->'rewards'->0->>'checkId')::boolean);
  PERFORM pg_temp.eq('H-TWICE the second sees already used', pg_temp.as_a('b_owner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), v))->>'code', 'already_used');
  PERFORM pg_temp.eq('H-USED', pg_temp.as_a('ada', format('public.loyalty_reward_use(%L)', v))->>'code', 'already_used');
  r := pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''undo'')', pg_temp.u('e'), v));
  PERFORM public.loyalty_fold_totals(pg_temp.card('b'));
  PERFORM pg_temp.ok('H-UNDO', r->>'ok' = 'true' AND (SELECT state = 'ready' FROM public.loyalty_rewards WHERE id = v)
    AND (SELECT total_rewards_given = 0 AND total_worth_given_minor = 0 FROM public.loyalty_cards WHERE id = pg_temp.card('b')));
  SELECT expires_at INTO v_ends FROM public.loyalty_rewards WHERE id = v;
  r := pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''cant'', ''Bar is closed'')', pg_temp.u('e'), v));
  PERFORM pg_temp.ok('H-CANT back at once with 30 more days', (SELECT state = 'ready' AND expires_at = v_ends + interval '30 days' FROM public.loyalty_rewards WHERE id = v));
  PERFORM pg_temp.ok('H-CANT-WORDS ' || pg_temp.told('ada', 'cant_give'), pg_temp.told('ada', 'cant_give') ~ '^Back on your card: a free cocktail, until [A-Z][a-z]{2} \d+\.$');
  PERFORM pg_temp.ok('H-GIVE-AGAIN', pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), v))->>'ok' = 'true');
  UPDATE public.loyalty_rewards SET used_at = now() - interval '11 minutes' WHERE id = v;
  PERFORM pg_temp.eq('H-LATE-UNDO', pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''undo'')', pg_temp.u('e'), v))->>'code', 'nothing_to_undo');
  r := pg_temp.as_a('ada', format('public.loyalty_reward_missing(%L)', v));
  PERFORM pg_temp.ok('M-MISSING', r->>'ok' = 'true' AND NOT (r->'reward'->>'canSayMissing')::boolean AND EXISTS (SELECT 1 FROM public.loyalty_alerts WHERE kind = 'missing_reward'));
  PERFORM pg_temp.eq('M-TWICE', pg_temp.as_a('ada', format('public.loyalty_reward_missing(%L)', v))->>'code', 'already_answered');

  -- Nobody gives a reward to themselves, whatever rights they pick up later.
  PERFORM pg_temp.person('selfy'); PERFORM pg_temp.stamps('b', 'selfy', 6); PERFORM pg_temp.buy('se', 'e', 'selfy');
  INSERT INTO public.event_scanners(event_id, user_id, assigned_by) VALUES (pg_temp.u('e'), pg_temp.u('selfy'), pg_temp.u('b_owner'));
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) VALUES (pg_temp.u('b'), pg_temp.u('selfy'), 'event_manager', now(), now());
  PERFORM pg_temp.eq('H-SELF', pg_temp.as_a('selfy', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), pg_temp.reward('b', 'selfy')))->>'code', 'own_card');
  PERFORM pg_temp.eq('H-SELF-STAMP', pg_temp.as_a('selfy', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''For me'')', pg_temp.holder('b', 'selfy'), current_date))->>'code', 'own_card');
  PERFORM pg_temp.eq('H-SELF-DOOR', pg_temp.as_a('selfy', format('public.loyalty_door_card(%L, %L)', pg_temp.u('e'), 'ticket:' || pg_temp.u('se1')))->'door'->>'state', 'own');
  -- Someone with no ticket for tonight.
  PERFORM pg_temp.person('away'); PERFORM pg_temp.stamps('b', 'away', 6);
  PERFORM pg_temp.eq('H-AWAY', pg_temp.as_a('bar', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e'), pg_temp.reward('b', 'away')))->>'code', 'not_here');
  -- Ended, and on a day it can't be used.
  UPDATE public.loyalty_rewards SET expires_at = now() - interval '1 day' WHERE id = pg_temp.reward('b', 'away');
  PERFORM pg_temp.eq('H-ENDED', pg_temp.as_a('away', format('public.loyalty_reward_use(%L)', pg_temp.reward('b', 'away')))->>'code', 'expired');
  PERFORM pg_temp.person('blk'); PERFORM pg_temp.stamps('b', 'blk', 6);
  UPDATE public.loyalty_rewards SET promise = promise || jsonb_build_object('blackoutDays', jsonb_build_array(current_date)) WHERE id = pg_temp.reward('b', 'blk');
  PERFORM pg_temp.eq('H-BLACKOUT', pg_temp.as_a('blk', format('public.loyalty_reward_use(%L)', pg_temp.reward('b', 'blk')))->>'code', 'blackout');
END $t$;

-- ── Points ──────────────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v_key text; v uuid;
BEGIN
  PERFORM pg_temp.live('b2', pg_temp.draft('points', NULL, 280));
  PERFORM pg_temp.person('pat'); PERFORM pg_temp.buy('pt', 'e_two', 'pat', 2, 14000); PERFORM pg_temp.come('pt1'); PERFORM pg_temp.come('pt2'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('K-START', pg_temp.has('b2', 'pat', 'points')::text, '280');
  SELECT v0.rewards->0->>'key' INTO v_key FROM public.loyalty_program_versions v0 JOIN public.loyalty_programs g ON g.live_version_id = v0.id WHERE g.id = pg_temp.prog('b2', 'points');
  r := pg_temp.as_a('pat', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b2', 'points'), v_key));
  v := (r->'reward'->>'rewardId')::uuid;
  PERFORM pg_temp.ok('K-HOLD set aside, not spent ' || r::text, r->'reward'->>'state' = 'held' AND pg_temp.has('b2', 'pat', 'points') = 280
    AND (pg_temp.as_a('pat', format('public.loyalty_card(%L)', pg_temp.card('b2')))->'card'->'programs'->0->>'have')::integer = 280
    AND (pg_temp.as_a('pat', format('public.loyalty_card(%L)', pg_temp.card('b2')))->'card'->'programs'->0->>'held')::integer = 280);
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 second' WHERE id = v;
  r := pg_temp.as_a('pat', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b2', 'points'), v_key)); v := (r->'reward'->>'rewardId')::uuid;
  PERFORM pg_temp.eq('K-AGAIN', r->'reward'->>'state', 'held');
  PERFORM pg_temp.ok('K-GIVEN', pg_temp.as_a('bar2', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e_two'), v))->>'ok' = 'true' AND pg_temp.has('b2', 'pat', 'points') = 0);
  PERFORM pg_temp.eq('K-NONE-LEFT', pg_temp.as_a('pat', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b2', 'points'), v_key))->>'code', 'not_enough_points');
  PERFORM pg_temp.ok('K-UNDO', pg_temp.as_a('bar2', format('public.loyalty_reward_give(%L, %L, ''undo'')', pg_temp.u('e_two'), v))->>'ok' = 'true' AND pg_temp.has('b2', 'pat', 'points') = 280);
  -- Spent, then refunded: the next points fill the gap.
  r := pg_temp.as_a('pat', format('public.loyalty_reward_use(p_program_id => %L, p_reward_key => %L)', pg_temp.prog('b2', 'points'), v_key));
  PERFORM pg_temp.as_a('bar2', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('e_two'), r->'reward'->>'rewardId'));
  PERFORM pg_temp.refund('pt', 28000, true, 2); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('K-GAP', pg_temp.has('b2', 'pat', 'points') = -280 AND (pg_temp.as_a('pat', format('public.loyalty_card(%L)', pg_temp.card('b2')))->'card'->'programs'->0->>'have')::integer = 0);

  -- Raise the price to 320, then lower it to 250 while that waits.
  r := pg_temp.save('b2', pg_temp.draft('points', NULL, 320));
  -- 90 whole days, so the new price starts the morning after.
  PERFORM pg_temp.ok('W-RAISE waits 90 days ' || (r->'worse')::text, (r->>'worseStartsOn')::date = current_date + 91 AND r->'program'->'deal'->'rewards'->0->>'price' = '280' AND r->'program'->'change'->'deal'->'rewards'->0->>'price' = '320');
  PERFORM pg_temp.ok('W-WORDS ' || pg_temp.told('pat', 'deal_worse'), pg_temp.told('pat', 'deal_worse') ~ '^From [A-Z][a-z]{2} \d+, a free cocktail will cost 320 points\. Until then, 280\.$');
  PERFORM pg_temp.later('b2', interval '30 days');
  r := pg_temp.save('b2', pg_temp.draft('points', NULL, 250));
  PERFORM pg_temp.ok('W-LOWER starts now and nothing worse waits', r->'program'->'deal'->'rewards'->0->>'price' = '250' AND r->'program'->'change' = 'null' AND r->'worse' = '[]');
  r := pg_temp.save('b2', pg_temp.draft('points', NULL, 300));
  PERFORM pg_temp.eq('W-FRESH a new rise gets a fresh 90 days', r->>'worseStartsOn', (current_date + 91)::text);
  PERFORM pg_temp.later('b2', interval '40 days');
  r := pg_temp.save('b2', pg_temp.draft('points', NULL, 310));
  PERFORM pg_temp.ok('W-REPLACED one waiting change, 90 days again', r->>'worseStartsOn' = (current_date + 91)::text AND (SELECT count(*) = 1 FROM public.loyalty_program_versions WHERE program_id = pg_temp.prog('b2', 'points') AND status = 'waiting'));
  PERFORM pg_temp.later('b2', interval '84 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.ok('W-SOON told again 7 days before', pg_temp.told('pat', 'deal_worse_soon') IS NOT NULL);
  PERFORM pg_temp.eq('W-STILL', public.loyalty_deal(public.loyalty_version_now(pg_temp.prog('b2', 'points')))->'rewards'->0->>'price', '250');
  PERFORM pg_temp.later('b2', interval '7 days');
  PERFORM pg_temp.eq('W-THEN on the day, before any tidy-up', public.loyalty_deal(public.loyalty_version_now(pg_temp.prog('b2', 'points')))->'rewards'->0->>'price', '310');
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('W-LIVE', (SELECT v0.status FROM public.loyalty_program_versions v0 WHERE v0.id = public.loyalty_version_now(pg_temp.prog('b2', 'points'))), 'live');
END $t$;

-- ── The promise: 6, then 8, then 7 ──────────────────────────────────────────
DO $t$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.brand('p'); PERFORM pg_temp.event('pe', 'p'); PERFORM pg_temp.live('p', pg_temp.draft('visits', 6));
  PERFORM pg_temp.person('ada2', 'Ada Okafor'); PERFORM pg_temp.stamps('p', 'ada2', 4);
  r := pg_temp.save('p', pg_temp.draft('visits', 8)); PERFORM pg_temp.eq('P-EIGHT', r->'worse'->>0, '8 visits instead of 6');
  r := pg_temp.save('p', pg_temp.draft('visits', 7)); PERFORM pg_temp.eq('P-SEVEN', r->'better'->>0, '7 visits instead of 8');
  PERFORM pg_temp.person('newy'); PERFORM pg_temp.buy('nw', 'pe', 'newy'); PERFORM pg_temp.come('nw1'); PERFORM pg_temp.buy('ad', 'pe', 'ada2'); PERFORM pg_temp.come('ad1'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('P-NEW someone new gets 7', (SELECT promise->>'visitsNeeded' = '7' FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('p', 'newy')));
  PERFORM pg_temp.eq('P-ADA-5', (pg_temp.as_a('ada2', format('public.loyalty_card(%L)', pg_temp.card('p')))->'card'->'programs'->0->'deal'->>'visitsNeeded'), '6');
  PERFORM pg_temp.stamps('p', 'ada2', 1, 10);
  PERFORM pg_temp.ok('P-ADA finishes at 6, her next round is 7', (SELECT count(*) = 1 FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('p', 'ada2') AND state = 'ready')
    AND (SELECT round = 2 AND amount = 0 AND promise->>'visitsNeeded' = '7' FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('p', 'ada2')));
  -- A better deal can finish a round there and then.
  PERFORM pg_temp.person('five'); PERFORM pg_temp.stamps('p', 'five', 5);
  r := pg_temp.save('p', pg_temp.draft('visits', 5));
  PERFORM pg_temp.ok('P-FIVE', (SELECT state = 'ready' FROM public.loyalty_rewards WHERE id = pg_temp.reward('p', 'five')));
  -- A worse reward leaves hers alone.
  PERFORM pg_temp.person('mid'); PERFORM pg_temp.stamps('p', 'mid', 2);
  r := pg_temp.save('p', pg_temp.draft('visits', 5, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free coffee","worthMinor":400,"price":null,"checkId":false,"swapTitle":null}]}'));
  PERFORM pg_temp.ok('P-SWAP she keeps the cocktail ' || (r->'worse')::text, (SELECT promise->'rewards'->0->>'title' = 'A free cocktail' FROM public.loyalty_balances WHERE holder_id = pg_temp.holder('p', 'mid')));
  -- Two people saving at once: the second must look again.
  PERFORM pg_temp.eq('P-STALE', pg_temp.as_a('p_owner', format('public.loyalty_program_save(%L, %L, 1)', pg_temp.u('p'), pg_temp.draft('visits', 6) || jsonb_build_object('programId', pg_temp.prog('p', 'visits'))))->>'code', 'changed_elsewhere');
  -- Limits.
  PERFORM pg_temp.eq('P-THIRTY', pg_temp.save('p', pg_temp.draft('visits', 3, NULL, '{"rewards":[{"key":null,"kind":"item","title":"A free coffee","worthMinor":5000,"price":null}]}'))->>'code', 'over_thirty');
  -- Two drafts, each of about 19%. One can start, and the other can't start beside it.
  PERFORM pg_temp.brand('pth'); PERFORM pg_temp.save('pth', pg_temp.draft('points', NULL, 80, '{"usualSpendMinor":2500}')); PERFORM pg_temp.save('pth', pg_temp.draft('visits', 3, NULL, '{"usualSpendMinor":2500}'));
  PERFORM pg_temp.eq('P-THIRTY-START', (pg_temp.stage('pth', 'visits', 'start')->>'ok') || ' ' || (pg_temp.stage('pth', 'points', 'start')->>'code'), 'true over_thirty');
  PERFORM pg_temp.eq('P-THIRTY-STILL a draft', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('pth', 'points')), 'draft');
  PERFORM pg_temp.eq('P-SHORT a reward lasts 60 days at least', pg_temp.save('p', pg_temp.draft('visits', 6, NULL, '{"rewardDays":59}'))->>'code', 'bad_request');
  PERFORM pg_temp.eq('P-WEEKDAY never the same weekday every week', pg_temp.save('p', pg_temp.draft('visits', 6, NULL, jsonb_build_object('blackoutDays', (SELECT jsonb_agg(current_date + 7 * i) FROM generate_series(1, 6) i))))->>'code', 'too_many_days_off');
  PERFORM pg_temp.eq('P-SIXTY', pg_temp.save('p', pg_temp.draft('visits', 6, NULL, jsonb_build_object('blackoutDays', (SELECT jsonb_agg(current_date + i) FROM generate_series(1, 61) i WHERE i % 7 <> 0) || (SELECT jsonb_agg(current_date + 100 + i) FROM generate_series(1, 12) i))))->>'code', 'too_many_days_off');
  PERFORM pg_temp.eq('P-RUBBISH', pg_temp.save('p', '{"kind":"visits","rewards":"x","givebackBps":"abc"}')->>'code', 'bad_request');
  PERFORM pg_temp.eq('P-FOREIGN another host’s event can’t be picked', pg_temp.save('p', pg_temp.draft('visits', 6, NULL, jsonb_build_object('counts', jsonb_build_object('all', false, 'eventIds', jsonb_build_array(pg_temp.u('e')), 'ticketTypeIds', '[]'::jsonb))))->>'code', 'bad_request');
END $t$;

-- ── Stop, delete, close ─────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v text;
BEGIN
  PERFORM pg_temp.eq('D-CALL a program people hold can’t be deleted', pg_temp.stage('p', 'visits', 'delete')->>'code', 'has_holders');
  BEGIN DELETE FROM public.loyalty_programs WHERE id = pg_temp.prog('p', 'visits'); v := 'deleted'; EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
  PERFORM pg_temp.eq('D-DATABASE nor straight in the database', v, 'loyalty_program_has_holders');
  PERFORM pg_temp.brand('d'); PERFORM pg_temp.save('d', pg_temp.draft('visits', 6));
  PERFORM pg_temp.eq('D-DRAFT a draft nobody holds can', pg_temp.stage('d', 'visits', 'delete')->>'ok', 'true');

  r := pg_temp.stage('p', 'visits', 'stop');
  PERFORM pg_temp.person('after'); PERFORM pg_temp.buy('af', 'pe', 'after'); PERFORM pg_temp.come('af1', interval '-1 second');
  PERFORM pg_temp.buy('md', 'pe', 'mid'); PERFORM pg_temp.come('md1', interval '-1 second'); PERFORM pg_temp.work();
  PERFORM pg_temp.ok('T-STOP nobody new, everyone else carries on', pg_temp.holder('p', 'after') IS NULL AND pg_temp.has('p', 'mid') = 3);
  PERFORM pg_temp.eq('T-RESUME', pg_temp.stage('p', 'visits', 'resume')->'program'->>'stage', 'live');

  r := pg_temp.stage('p', 'visits', 'close', NULL, true);
  PERFORM pg_temp.ok('L-PREVIEW ' || (r->'preview')::text, r->>'saved' = 'false' AND (r->'preview'->>'lastEarnOn')::date = current_date + 90 AND (r->'preview'->>'lastUseOn')::date = current_date + 180
    AND (SELECT stage = 'live' FROM public.loyalty_programs WHERE id = pg_temp.prog('p', 'visits')));
  r := pg_temp.stage('p', 'visits', 'close');
  PERFORM pg_temp.ok('L-WORDS ' || pg_temp.told('mid', 'closing'), pg_temp.told('mid', 'closing') ~ '^Lantern Room’s visits program ends [A-Z][a-z]{2} \d+\. You need 2 more visits\.$');
  PERFORM pg_temp.ok('L-REWARDS never end before the last day to use', (SELECT bool_and(expires_at >= now() + interval '180 days') FROM public.loyalty_rewards r0 JOIN public.loyalty_programs g ON g.id = r0.program_id WHERE g.id = pg_temp.prog('p', 'visits') AND r0.state = 'ready'));
  PERFORM pg_temp.eq('L-KEEP', pg_temp.stage('p', 'visits', 'cancel_close')->'program'->>'stage', 'live');
  PERFORM pg_temp.ok('L-KEEP-WORDS', pg_temp.told('mid', 'closing_cancelled') IS NOT NULL);
  PERFORM pg_temp.stage('p', 'visits', 'close');
  PERFORM pg_temp.later('p', interval '61 days'); PERFORM pg_temp.care(); PERFORM pg_temp.ok('L-30', pg_temp.told('mid', 'closing_30_days') IS NOT NULL AND pg_temp.told('mid', 'closing_7_days') IS NULL);
  PERFORM pg_temp.later('p', interval '23 days'); PERFORM pg_temp.care(); PERFORM pg_temp.ok('L-7', pg_temp.told('mid', 'closing_7_days') IS NOT NULL);
  PERFORM pg_temp.later('p', interval '7 days');
  PERFORM pg_temp.eq('L-TOO-LATE', pg_temp.stage('p', 'visits', 'cancel_close')->>'code', 'wrong_stage');
  UPDATE public.event_dates SET start_at = now() - interval '200 days', end_at = now() - interval '199 days' WHERE event_id = pg_temp.u('pe');
  PERFORM pg_temp.care();
  PERFORM pg_temp.ok('L-HALFWAY nothing was on: 3 of 5 gets the reward, 1 of 7 doesn’t', (SELECT state = 'ready' AND reward->>'title' = 'A free cocktail' FROM public.loyalty_rewards WHERE id = pg_temp.reward('p', 'mid'))
    AND NOT EXISTS (SELECT 1 FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder('p', 'newy')));
  PERFORM pg_temp.later('p', interval '90 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.eq('L-CLOSED', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('p', 'visits')), 'closed');
  PERFORM pg_temp.ok('L-HISTORY it stays on her card', pg_temp.as_a('mid', format('public.loyalty_card(%L)', pg_temp.card('p')))->'card'->'programs'->0->>'stage' = 'closed');
  PERFORM pg_temp.eq('L-RECORDS', public.loyalty_nightly_check()::text, '{}');
END $t$;

-- ── By hand ─────────────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; h uuid; v_id uuid;
BEGIN
  PERFORM pg_temp.brand('h'); PERFORM pg_temp.event('he', 'h', interval '1 day'); PERFORM pg_temp.live('h', pg_temp.draft('visits', 6)); PERFORM pg_temp.live('h', pg_temp.draft('points', NULL, 200));
  PERFORM pg_temp.person('hal'); PERFORM pg_temp.stamps('h', 'hal', 1, 5); h := pg_temp.holder('h', 'hal');
  PERFORM pg_temp.eq('Y-REASON', pg_temp.as_a('h_owner', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''  '')', h, current_date - 2))->>'code', 'no_reason');
  PERFORM pg_temp.eq('Y-FINANCE', pg_temp.as_a('h_finance_manager', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''x'')', h, current_date - 2))->>'code', 'not_allowed');
  r := pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''Scanner was down'')', h, current_date - 2));
  PERFORM pg_temp.ok('Y-ADD ' || (r->'person'->'history'->0)::text, pg_temp.has('h', 'hal') = 2 AND r->'person'->'history'->0->>'reason' = 'Scanner was down' AND r->'person'->'history'->0->>'how' = 'hand');
  PERFORM pg_temp.eq('Y-TAKEN', pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''Again'')', h, current_date - 2))->>'code', 'day_taken');
  PERFORM pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Mistake'')', h, current_date - 2));
  PERFORM pg_temp.eq('Y-REMOVE', pg_temp.has('h', 'hal')::text, '1');
  PERFORM pg_temp.eq('Y-NOTHING', pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Mistake'')', h, current_date - 2))->>'code', 'nothing_that_day');
  PERFORM pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''Was right'')', h, current_date - 2));
  PERFORM pg_temp.eq('Y-BACK', pg_temp.has('h', 'hal')::text, '2');

  -- Taken off by hand stays off, even when the scan is looked at again.
  PERFORM pg_temp.buy('hb', 'he', 'hal', 1, 3000); PERFORM pg_temp.come('hb1', interval '1 day'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('Y-SCAN', pg_temp.has('h', 'hal')::text || '/' || pg_temp.has('h', 'hal', 'points'), '3/30');
  PERFORM pg_temp.as_a('h_event_manager', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Not her'')', h, (SELECT max(host_day) FROM public.loyalty_visits WHERE holder_id = h)));
  PERFORM public.loyalty_reconcile('ticket', pg_temp.u('hb1'));
  PERFORM pg_temp.eq('Y-STAYS-OFF', pg_temp.has('h', 'hal')::text || '/' || pg_temp.has('h', 'hal', 'points'), '2/0');

  -- "Who came last night?"
  PERFORM pg_temp.person('ivy'); PERFORM pg_temp.buy('iv', 'he', 'ivy', 1, 4000); PERFORM pg_temp.person('jon'); PERFORM pg_temp.buy('jo', 'he', 'jon');
  r := pg_temp.as_a('h_event_manager', format('public.loyalty_attendance(%L)', pg_temp.u('he')));
  PERFORM pg_temp.ok('N-LIST', jsonb_array_length(r->'attendance'->'guests') = 3 AND (r->'attendance'->>'added')::integer = 0);
  r := pg_temp.as_a('h_event_manager', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('he'), 'ticket:' || pg_temp.u('iv1')));
  PERFORM pg_temp.ok('N-TICK ' || r::text, (r->'attendance'->>'added')::integer = 1 AND pg_temp.has('h', 'ivy') = 1 AND pg_temp.has('h', 'ivy', 'points') = 40 AND pg_temp.holder('h', 'jon') IS NULL
    AND (SELECT used_at IS NULL AND status = 'valid' FROM public.tickets WHERE id = pg_temp.u('iv1')));
  r := pg_temp.as_a('h_event_manager', format('public.loyalty_attendance(%L, ARRAY[%L])', pg_temp.u('he'), 'ticket:' || pg_temp.u('iv1')));
  PERFORM pg_temp.ok('N-AGAIN', (r->'attendance'->>'added')::integer = 0 AND pg_temp.has('h', 'ivy') = 1 AND pg_temp.has('h', 'ivy', 'points') = 40);
  PERFORM pg_temp.care(); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('N-STANDS the tidy-up leaves a ticked guest alone', pg_temp.has('h', 'ivy')::text, '1');
  UPDATE public.event_dates SET start_at = now() - interval '9 days', end_at = now() - interval '8 days' WHERE event_id = pg_temp.u('he');
  PERFORM pg_temp.eq('N-LATE', pg_temp.as_a('h_event_manager', format('public.loyalty_attendance(%L)', pg_temp.u('he')))->>'code', 'too_late');

  -- "Missing a stamp?"
  r := pg_temp.as_a('hal', format('public.loyalty_request(''ask'', %L, %L, ''I was there'')', pg_temp.card('h'), current_date - 9));
  v_id := (r->'requests'->0->>'requestId')::uuid;
  PERFORM pg_temp.ok('Q-ASK ' || r::text, v_id IS NOT NULL AND r->'requests'->0->'name' = 'null');
  PERFORM pg_temp.eq('Q-TWICE', pg_temp.as_a('hal', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('h'), current_date - 9))->>'code', 'already_asked');
  PERFORM pg_temp.eq('Q-OLD', pg_temp.as_a('hal', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('h'), current_date - 31))->>'code', 'too_late');
  PERFORM pg_temp.eq('Q-HAVE', pg_temp.as_a('hal', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('h'), current_date - 5))->>'code', 'day_taken');
  PERFORM pg_temp.eq('Q-SELF', pg_temp.as_a('hal', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')', v_id))->>'code', 'not_allowed');
  r := pg_temp.as_a('h_event_manager', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''added'')', v_id));
  PERFORM pg_temp.ok('Q-ADDED ' || pg_temp.told('hal', 'request_answered'), pg_temp.has('h', 'hal') = 3 AND pg_temp.told('hal', 'request_answered') = 'Added. That’s 3 of 6.');
  PERFORM pg_temp.eq('Q-DONE', pg_temp.as_a('h_event_manager', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''not_found'')', v_id))->>'code', 'already_answered');
  PERFORM pg_temp.eq('Y-RECORDS', public.loyalty_nightly_check()::text, '{}');
END $t$;

-- ── Three people refused ────────────────────────────────────────────────────
DO $t$
DECLARE v text;
BEGIN
  PERFORM pg_temp.brand('r'); PERFORM pg_temp.event('re', 'r'); PERFORM pg_temp.live('r', pg_temp.draft('visits', 6));
  FOREACH v IN ARRAY ARRAY['r1','r2','r3'] LOOP PERFORM pg_temp.person(v); PERFORM pg_temp.stamps('r', v, 6); PERFORM pg_temp.buy(v || '_o', 're', v); END LOOP;
  PERFORM pg_temp.as_a('r_owner', format('public.loyalty_reward_give(%L, %L, ''cant'')', pg_temp.u('re'), pg_temp.reward('r', 'r1')));
  PERFORM pg_temp.as_a('r_owner', format('public.loyalty_reward_give(%L, %L, ''cant'')', pg_temp.u('re'), pg_temp.reward('r', 'r1')));
  PERFORM pg_temp.eq('R-SAME-PERSON twice is one', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits')), 'live');
  -- A hold that runs out while they are there counts.
  PERFORM pg_temp.come('r2_o1'); PERFORM pg_temp.work();
  PERFORM pg_temp.as_a('r2', format('public.loyalty_reward_use(%L)', pg_temp.reward('r', 'r2')));
  UPDATE public.loyalty_rewards SET held_until = now() - interval '1 minute' WHERE id = pg_temp.reward('r', 'r2');
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('R-TWO', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits')), 'live');
  PERFORM pg_temp.as_a('r_owner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('re'), pg_temp.reward('r', 'r3')));
  PERFORM pg_temp.as_a('r3', format('public.loyalty_reward_missing(%L)', pg_temp.reward('r', 'r3')));
  PERFORM pg_temp.ok('R-THREE stops new people and tells Mingla and the host', (SELECT stage = 'stopped' AND stopped_by = 'refusals' FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits'))
    AND EXISTS (SELECT 1 FROM public.loyalty_alerts WHERE kind = 'refusals' AND brand_id = pg_temp.u('r')) AND pg_temp.told('r_owner', 'stopped_for_refusals') IS NOT NULL);
  PERFORM pg_temp.eq('R-HOST-CAN’T', pg_temp.stage('r', 'visits', 'resume')->>'code', 'stopped_for_refusals');
END $t$;

-- ── Mingla Admin ────────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v_admin text := 'boss'; q text; v_ends timestamptz;
BEGIN
  PERFORM pg_temp.person('boss');
  INSERT INTO public.admin_users(email, role, status) SELECT email, 'admin', 'active' FROM auth.users WHERE id = pg_temp.u('boss');
  -- is_admin_user() reads the signed-in email.
  CREATE FUNCTION pg_temp.admin(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE r jsonb;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', pg_temp.u('boss')::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('boss'), 'role', 'authenticated', 'email', (SELECT email FROM auth.users WHERE id = pg_temp.u('boss')))::text, true);
    PERFORM set_config('request.jwt.claim.email', (SELECT email FROM auth.users WHERE id = pg_temp.u('boss')), true);
    EXECUTE 'SELECT ' || p_sql INTO r;
    PERFORM pg_temp.as_server();
    RETURN r;
  END $f$;
  PERFORM pg_temp.eq('Z-HOST a host is not Mingla', pg_temp.as_a('r_owner', format('public.loyalty_admin(''resume'', ''please'', %L)', pg_temp.u('r')))->>'code', 'not_allowed');
  PERFORM pg_temp.eq('Z-REASON', pg_temp.admin(format('public.loyalty_admin(''look_up'', '''', %L)', pg_temp.u('r')))->>'code', 'no_reason');
  r := pg_temp.admin(format('public.loyalty_admin(''look_up'', ''Checking'', %L)', pg_temp.u('r')));
  PERFORM pg_temp.ok('Z-LOOK ' || (r->'refused')::text, r->>'phase' = 'pilot' AND jsonb_array_length(r->'refused') = 3 AND jsonb_array_length(r->'alerts') >= 1);
  r := pg_temp.admin(format('public.loyalty_admin(''uphold_missing'', ''Host agrees'', %L, %L)', pg_temp.u('r'), jsonb_build_object('rewardId', pg_temp.reward('r', 'r3'))));
  PERFORM pg_temp.ok('Z-UPHOLD', r->>'ok' = 'true' AND (SELECT state = 'ready' FROM public.loyalty_rewards WHERE id = pg_temp.reward('r', 'r3')));
  r := pg_temp.admin(format('public.loyalty_admin(''resume'', ''Spoke to the host'', %L)', pg_temp.u('r')));
  PERFORM pg_temp.eq('Z-RESUME', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits')), 'live');
  PERFORM pg_temp.as_a('r1', format('public.loyalty_reward_use(%L)', pg_temp.reward('r', 'r1')));
  PERFORM pg_temp.as_a('r_owner', format('public.loyalty_reward_give(%L, %L, ''cant'')', pg_temp.u('re'), pg_temp.reward('r', 'r1')));
  PERFORM pg_temp.eq('Z-CLEAN the old three no longer count', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits')), 'live');
  PERFORM pg_temp.admin(format('public.loyalty_admin(''add_visit'', ''Proof by email'', %L, %L)', pg_temp.u('r'), jsonb_build_object('holderId', pg_temp.holder('r', 'r1'), 'on', current_date - 20)));
  PERFORM pg_temp.eq('Z-ADD', pg_temp.has('r', 'r1')::text, '1');
  PERFORM pg_temp.ok('Z-LOGGED each with its reason', (SELECT count(*) FROM public.admin_audit_log WHERE action LIKE 'loyalty.%' AND target_id = pg_temp.u('r')::text) = 4);

  -- A stopped clock: nothing earned, used or lost, and every date moves on.
  SELECT expires_at INTO v_ends FROM public.loyalty_rewards WHERE id = pg_temp.reward('r', 'r1');
  PERFORM pg_temp.admin(format('public.loyalty_admin(''stop_clock'', ''Suspended'', %L)', pg_temp.u('r')));
  PERFORM pg_temp.eq('X-USE', pg_temp.as_a('r1', format('public.loyalty_reward_use(%L)', pg_temp.reward('r', 'r1')))->>'code', 'clock_stopped');
  PERFORM pg_temp.buy('xr', 're', 'r1'); PERFORM pg_temp.come('xr1', interval '-1 second'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('X-EARN', pg_temp.has('r', 'r1')::text, '1');
  PERFORM pg_temp.later('r', interval '200 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.eq('X-SHOWN her card says the host is paused, not that it is ready', (SELECT concat_ws(' ', c->>'state', c->>'reason', c->>'rewardsReady', c->>'line') FROM (SELECT pg_temp.as_a('r1', 'public.my_loyalty_cards()')->'cards'->0 AS c) q), 'not_today clock_stopped 0 This host is paused');
  PERFORM pg_temp.ok('X-SAFE nothing ran out', (SELECT state = 'ready' FROM public.loyalty_rewards WHERE id = pg_temp.reward('r', 'r1')));
  PERFORM pg_temp.admin(format('public.loyalty_admin(''start_clock'', ''Back'', %L)', pg_temp.u('r')));
  PERFORM pg_temp.ok('X-MOVED', (SELECT (expires_at AT TIME ZONE 'UTC')::date = (v_ends AT TIME ZONE 'UTC')::date FROM public.loyalty_rewards WHERE id = pg_temp.reward('r', 'r1')) AND (SELECT quiet_extra_days = 200 FROM public.loyalty_holders WHERE id = pg_temp.holder('r', 'r1')));

  -- Switched off: it closes the usual way, and guests can still use what they earned.
  r := pg_temp.admin(format('public.loyalty_admin(''switch'', ''Pilot over'', %L, ''{"phase":"dark"}'')', pg_temp.u('r')));
  PERFORM pg_temp.ok('S-DARK', (SELECT stage = 'closing' FROM public.loyalty_programs WHERE id = pg_temp.prog('r', 'visits')) AND NOT public.loyalty_on(pg_temp.u('r')) AND public.loyalty_serving(pg_temp.u('r')));
  PERFORM pg_temp.ok('S-STILL-WORKS', pg_temp.as_a('r_owner', format('public.loyalty_reward_give(%L, %L, ''given'')', pg_temp.u('re'), pg_temp.reward('r', 'r1')))->>'ok' = 'true');
  PERFORM pg_temp.eq('S-NO-KEEP', pg_temp.stage('r', 'visits', 'cancel_close')->>'code', 'off');
END $t$;

-- ── The head start ──────────────────────────────────────────────────────────
DO $t$
DECLARE r jsonb; v_old uuid; v_email text; v_phone text;
BEGIN
  PERFORM pg_temp.brand('s'); PERFORM pg_temp.event('old', 's', interval '40 days'); PERFORM pg_temp.event('older', 's', interval '8 months');
  FOR i IN 1..12 LOOP PERFORM pg_temp.person('s' || i); PERFORM pg_temp.buy('so' || i || '_', 'old', 's' || i); PERFORM pg_temp.come('so' || i || '_1', interval '40 days'); END LOOP;
  PERFORM pg_temp.person('ages'); PERFORM pg_temp.buy('ag', 'older', 'ages'); PERFORM pg_temp.come('ag1', interval '8 months');
  PERFORM pg_temp.person('noshow'); PERFORM pg_temp.buy('ns', 'old', 'noshow');
  PERFORM pg_temp.save('s', pg_temp.draft('visits', 6)); PERFORM pg_temp.save('s', pg_temp.draft('points', NULL, 200));
  r := pg_temp.stage('s', 'visits', 'start'); PERFORM pg_temp.eq('U-OFFER twelve could have one', r->'preview'->>'headStartPeople', '12');
  PERFORM pg_temp.stage('s', 'points', 'start');
  r := pg_temp.stage('s', 'visits', 'head_start', NULL, true); PERFORM pg_temp.ok('U-PREVIEW gives nothing', r->'preview'->>'headStartPeople' = '12' AND NOT EXISTS (SELECT 1 FROM public.loyalty_holders WHERE card_id = pg_temp.card('s')));
  r := pg_temp.stage('s', 'visits', 'head_start'); PERFORM pg_temp.eq('U-FIRST', r->'preview'->>'headStartPeople', '12'); PERFORM pg_temp.head_starts();
  PERFORM pg_temp.ok('U-WORTH one stamp and a usual visit’s points', pg_temp.has('s', 's1') = 1 AND pg_temp.has('s', 's1', 'points') = 48);
  r := pg_temp.stage('s', 'visits', 'head_start'); PERFORM pg_temp.head_starts(); PERFORM pg_temp.ok('U-SECOND adds nothing', r->'preview'->>'headStartPeople' = '0' AND pg_temp.has('s', 's1') = 1 AND pg_temp.has('s', 's1', 'points') = 48);
  PERFORM pg_temp.ok('U-NOT six months ago and no-shows', pg_temp.holder('s', 'ages') IS NULL AND pg_temp.holder('s', 'noshow') IS NULL);

  -- Closes the account and comes back with the same phone and email.
  v_old := pg_temp.u('s1'); SELECT email INTO v_email FROM auth.users WHERE id = v_old; v_phone := pg_temp.phone('s1');
  DELETE FROM public.verified_phone_identities WHERE user_id = v_old;
  UPDATE public.orders SET buyer_user_id = NULL WHERE buyer_user_id = v_old;
  DELETE FROM auth.users WHERE id = v_old;
  PERFORM public.loyalty_fold_totals(pg_temp.card('s'));
  PERFORM pg_temp.ok('U-ERASED the card goes with the account, the count stays', NOT EXISTS (SELECT 1 FROM public.loyalty_holders WHERE account_id = v_old) AND (SELECT total_people_erased = 1 FROM public.loyalty_cards WHERE id = pg_temp.card('s')));
  PERFORM pg_temp.person('back'); UPDATE auth.users SET email = v_email WHERE id = pg_temp.u('back'); UPDATE public.verified_phone_identities SET phone_e164 = v_phone WHERE user_id = pg_temp.u('back');
  UPDATE public.orders SET buyer_user_id = pg_temp.u('back') WHERE id = pg_temp.u('so1_');
  PERFORM pg_temp.eq('U-BACK no second head start', pg_temp.stage('s', 'visits', 'head_start')->'preview'->>'headStartPeople', '0');
  PERFORM pg_temp.eq('U-RECORDS', public.loyalty_nightly_check()::text, '{}');
END $t$;

-- ── Quiet cards, old entries, leaving ───────────────────────────────────────
DO $t$
DECLARE v_n bigint; v_sum bigint; v_left integer;
BEGIN
  PERFORM pg_temp.brand('q'); PERFORM pg_temp.event('qe', 'q'); PERFORM pg_temp.live('q', pg_temp.draft('visits', 6));
  PERFORM pg_temp.person('quinn'); PERFORM pg_temp.stamps('q', 'quinn', 9);
  PERFORM pg_temp.later('q', interval '330 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.ok('Q-NOT-YET no warning at eleven months less a day', pg_temp.told('quinn', 'quiet_warning') IS NULL AND pg_temp.has('q', 'quinn') = 3);
  PERFORM pg_temp.later('q', interval '50 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.ok('Q-WARN-FIRST even when the month was missed', pg_temp.told('quinn', 'quiet_warning') IS NOT NULL AND pg_temp.has('q', 'quinn') = 3);
  PERFORM pg_temp.later('q', interval '8 days'); PERFORM pg_temp.care();
  PERFORM pg_temp.eq('Q-LAPSED', pg_temp.has('q', 'quinn')::text, '0');
  PERFORM pg_temp.eq('Q-RECORDS', public.loyalty_nightly_check()::text, '{}');

  PERFORM pg_temp.later('q', interval '14 months');
  PERFORM pg_temp.stamps('q', 'quinn', 2);
  SELECT count(*), sum(e.amount) INTO v_n, v_sum FROM public.loyalty_entries e JOIN public.loyalty_balances b ON b.id = e.balance_id WHERE b.holder_id = pg_temp.holder('q', 'quinn');
  PERFORM public.loyalty_fold();
  SELECT count(*) INTO v_left FROM public.loyalty_entries e JOIN public.loyalty_balances b ON b.id = e.balance_id WHERE b.holder_id = pg_temp.holder('q', 'quinn');
  PERFORM pg_temp.ok(format('O-FOLD %s entries became %s and a total', v_n, v_left), v_left < v_n AND v_left >= 2 AND pg_temp.has('q', 'quinn') = 2 AND v_sum = 2);
  PERFORM pg_temp.eq('O-RECORDS still add up', public.loyalty_nightly_check()::text, '{}');
  PERFORM public.loyalty_fold(); PERFORM pg_temp.eq('O-AGAIN', pg_temp.has('q', 'quinn')::text, '2');

END $t$;

-- ── Deleting a brand, and an account ────────────────────────────────────────
-- What an installed app does: writes deleted_at on its own row, as itself.
CREATE FUNCTION pg_temp.drop_brand(p_by text, p_brand text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_rows integer; v_status text;
BEGIN
  PERFORM set_config('response.status', '', true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u(p_by)::text, true), set_config('request.jwt.claim.role', 'authenticated', true),
          set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(p_by), 'role', 'authenticated')::text, true), set_config('role', 'authenticated', true);
  UPDATE public.brands SET deleted_at = now() WHERE id = (SELECT id FROM k WHERE tag = p_brand) AND deleted_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('role', 'postgres', true); PERFORM pg_temp.as_server();
  v_status := COALESCE(current_setting('response.status', true), '');
  RETURN v_rows || ':' || v_status;
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE || ' ' || SQLERRM; END $f$;
CREATE FUNCTION pg_temp.gone(p_brand text) RETURNS boolean LANGUAGE sql AS $f$ SELECT deleted_at IS NOT NULL FROM public.brands WHERE id = pg_temp.u(p_brand) $f$;
CREATE FUNCTION pg_temp.at(p_brand text) RETURNS text LANGUAGE sql AS $f$ SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog(p_brand, 'visits') $f$;
-- A card with one guest halfway.
CREATE FUNCTION pg_temp.collecting(p_brand text, p_guest text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.brand(p_brand); PERFORM pg_temp.live(p_brand, pg_temp.draft('visits', 6)); PERFORM pg_temp.person(p_guest); PERFORM pg_temp.stamps(p_brand, p_guest, 2);
END $f$;

DO $t$
DECLARE r jsonb; v text; v_words text; v_admin uuid := gen_random_uuid(); v_link uuid := gen_random_uuid(); v_op uuid := gen_random_uuid(); v_args jsonb;
BEGIN
  -- Nobody collecting: as today, with a card or without one.
  PERFORM pg_temp.brand('d0'); PERFORM pg_temp.eq('D-PLAIN no card', pg_temp.drop_brand('d0_owner', 'd0'), '1:');
  PERFORM pg_temp.brand('d1'); PERFORM pg_temp.live('d1', pg_temp.draft('visits', 6));
  PERFORM pg_temp.eq('D-NOBODY a live card nobody has started', pg_temp.drop_brand('d1_owner', 'd1') || pg_temp.at('d1'), '1:closed');

  -- An installed app's own write.
  PERFORM pg_temp.collecting('d2', 'dora');
  v := pg_temp.drop_brand('d2_event_manager', 'd2');
  PERFORM pg_temp.ok('D-SEAT someone who can’t delete it starts nothing: ' || v, v NOT LIKE '1:%' AND NOT pg_temp.gone('d2') AND pg_temp.at('d2') = 'live');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) SELECT pg_temp.u('d2'), pg_temp.person('d2_admin'), 'brand_admin', now(), now();
  v := pg_temp.drop_brand('d2_admin', 'd2');
  PERFORM pg_temp.ok('D-ADMIN-SEAT nor does an admin of the brand: ' || v, v NOT LIKE '1:%' AND NOT pg_temp.gone('d2') AND pg_temp.at('d2') = 'live');
  PERFORM pg_temp.eq('D-OLD-APP refused as an error, nothing raised', pg_temp.drop_brand('d2_owner', 'd2'), '0:409');
  PERFORM pg_temp.ok('D-KEPT the closing is kept and the guest is told', NOT pg_temp.gone('d2') AND pg_temp.at('d2') = 'closing' AND pg_temp.told('dora', 'closing') IS NOT NULL
    AND pg_temp.told('dora', 'host_left') IS NULL AND (SELECT host_left_at IS NULL FROM public.loyalty_cards WHERE id = pg_temp.card('d2')));
  v_words := format('People are collecting on your loyalty card. It’s closing now, and you can delete the brand after %s.', to_char((now() + interval '180 days') AT TIME ZONE public.loyalty_timezone(pg_temp.u('d2')), 'FMMon FMDD, YYYY'));
  PERFORM pg_temp.eq('D-WORDS', pg_temp.told('d2_owner', 'brand_delete_waits'), v_words);
  PERFORM pg_temp.eq('D-AGAIN still refused, still one message', pg_temp.drop_brand('d2_owner', 'd2') || (SELECT count(*) FROM public.loyalty_messages WHERE account_id = pg_temp.u('d2_owner') AND kind = 'brand_delete_waits'), '0:4091');
  PERFORM pg_temp.later('d2', interval '179 days');
  PERFORM pg_temp.eq('D-LAST-DAY not before', pg_temp.drop_brand('d2_owner', 'd2'), '0:409');
  PERFORM pg_temp.later('d2', interval '2 days');
  PERFORM pg_temp.eq('D-AFTER the last day to use it goes, even before the next round', pg_temp.drop_brand('d2_owner', 'd2'), '1:');

  -- Only a reward left to use counts too.
  PERFORM pg_temp.collecting('d3', 'dele'); PERFORM pg_temp.stamps('d3', 'dele', 4, 3);
  PERFORM pg_temp.ok('D-REWARD', pg_temp.has('d3', 'dele') = 0 AND pg_temp.reward('d3', 'dele') IS NOT NULL AND public.loyalty_delete_blocker(pg_temp.u('d3'))->>'count' = '1');

  -- The app and Ari: brand-delete reads the reasons, then closes, then answers.
  r := public.issue_4389_brand_deletion_blockers_internal(pg_temp.u('d3'), pg_temp.u('d3_owner'));
  PERFORM pg_temp.ok('D-REASONS looking closes nothing', r->'blockers'->0->>'code' = 'loyalty_collecting' AND r->'blockers'->0->>'message' LIKE '%Deleting the brand closes the card first%' AND pg_temp.at('d3') = 'live');
  BEGIN
    PERFORM public.issue_4389_finish_brand_delete(pg_temp.u('d3'), pg_temp.u('d3_owner')); v := 'deleted';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v = PG_EXCEPTION_DETAIL; END;
  PERFORM pg_temp.ok('D-FINISH is refused with the reason', v LIKE '%loyalty_collecting%' AND NOT pg_temp.gone('d3'));
  r := public.loyalty_close_for_delete(pg_temp.u('d3'));
  PERFORM pg_temp.ok('D-CLOSE ' || (r->>'message'), r->>'closing' = 'true' AND r->>'message' LIKE '%It’s closing now%' AND pg_temp.at('d3') = 'closing');
  PERFORM pg_temp.ok('D-CLOSE-CALL is the server’s', pg_temp.as_a('d3_owner', format('public.loyalty_close_for_delete(%L)', pg_temp.u('d3'))) #>> '{}' LIKE '42501%');

  -- A stopped clock moves the day on.
  PERFORM public.loyalty_stop_clock(pg_temp.card('d3')); PERFORM pg_temp.later('d3', interval '200 days');
  PERFORM pg_temp.eq('D-PAUSED a stopped clock never lets it through', pg_temp.drop_brand('d3_owner', 'd3'), '0:409');

  -- Mingla's admin sees the words, and it is written down.
  PERFORM pg_temp.collecting('d4', 'dapo'); PERFORM pg_temp.person('d_ming');
  INSERT INTO public.admin_users(id, email, role, status) VALUES (v_admin, (SELECT email FROM auth.users WHERE id = pg_temp.u('d_ming')), 'owner', 'active');
  r := pg_temp.as_a('d_ming', format('public.admin_set_brand_deleted(%L, true, ''Test'')', pg_temp.u('d4')));
  PERFORM pg_temp.ok('D-ADMIN ' || (r->>'message'), r->>'code' = 'loyalty_collecting' AND r->>'message' LIKE '%It’s closing now%' AND current_setting('response.status', true) = '409' AND NOT pg_temp.gone('d4') AND pg_temp.at('d4') = 'closing');
  PERFORM pg_temp.ok('D-ADMIN-LOG', EXISTS (SELECT 1 FROM public.admin_audit_log WHERE action = 'brand.delete_refused' AND target_id = pg_temp.u('d4')::text));

  -- A partner taking back a brand not yet accepted: nothing else is undone.
  PERFORM pg_temp.collecting('d5', 'dami');
  INSERT INTO public.partner_brand_links(id, brand_id, partner_account_id, invited_owner_email) VALUES (v_link, pg_temp.u('d5'), pg_temp.u('d5_owner'), 'new-owner@example.test');
  r := pg_temp.as_a('d5_owner', format('public.partner_cancel_pending_link(%L)', v_link));
  PERFORM pg_temp.ok('D-PARTNER ' || (r->>'message'), r->>'code' = 'loyalty_collecting' AND pg_temp.at('d5') = 'closing' AND NOT pg_temp.gone('d5')
    AND (SELECT cancelled_at IS NULL FROM public.partner_brand_links WHERE id = v_link));

  -- A host's own account always closes, and the card takes the "host left" way.
  PERFORM pg_temp.collecting('d6', 'dayo');
  r := public.biz_delete_host_account(pg_temp.u('d6_owner'));
  PERFORM pg_temp.eq('D-ACCOUNT', r->>'status' || pg_temp.gone('d6')::text || pg_temp.at('d6'), 'deletedtrueclosing');
  PERFORM pg_temp.ok('G-LEFT guests are told once', pg_temp.told('dayo', 'host_left') LIKE 'Lantern Room has left Mingla%' AND pg_temp.told('dayo', 'closing') IS NULL);
  PERFORM pg_temp.eq('G-CARD', pg_temp.as_a('dayo', 'public.my_loyalty_cards()')->'cards'->0->>'line', 'This host has left Mingla');
  PERFORM pg_temp.ok('D-ACCOUNT-MARK is taken down again', COALESCE(current_setting('mingla.brand_delete_via', true), '') = '');

  -- Even with loyalty broken.
  PERFORM pg_temp.collecting('d7', 'quill');
  ALTER FUNCTION public.loyalty_host_leaves(uuid) RENAME TO loyalty_host_leaves_away;
  ALTER FUNCTION public.loyalty_delete_blocker(uuid) RENAME TO loyalty_delete_blocker_away;
  PERFORM pg_temp.eq('G-NEVER-BLOCKED', public.biz_delete_host_account(pg_temp.u('d7_owner'))->>'status' || pg_temp.gone('d7')::text, 'deletedtrue');
  PERFORM pg_temp.ok('G-NOT-YET', pg_temp.told('quill', 'host_left') IS NULL);
  ALTER FUNCTION public.loyalty_host_leaves_away(uuid) RENAME TO loyalty_host_leaves;
  ALTER FUNCTION public.loyalty_delete_blocker_away(uuid) RENAME TO loyalty_delete_blocker;
  PERFORM pg_temp.care();
  PERFORM pg_temp.ok('G-FOUND the next round finds it', pg_temp.told('quill', 'host_left') IS NOT NULL);
END $t$;

-- The title is the argument after the "about" one in every loyalty_say call.
CREATE FUNCTION pg_temp.titles() RETURNS SETOF text LANGUAGE sql AS $f$
  SELECT DISTINCT q.t[1] FROM pg_catalog.pg_proc p CROSS JOIN LATERAL regexp_matches(p.prosrc, $r$'((?:Your|You|Points|Stamp|About|Good|New|A guest|This host|Come)[^'%.]*)'$r$, 'g') q(t)
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'loyalty\_%' AND p.prosrc ~ 'loyalty_(say|say_host|tell_holders)\(' $f$;

-- ── Currency, payment plans, what the senders read ──────────────────────────
DO $t$
DECLARE r jsonb; v_ids bigint[]; m public.loyalty_messages%ROWTYPE;
BEGIN
  PERFORM pg_temp.brand('n', 'Harmattan Club', true, 'NGN'); PERFORM pg_temp.event('ne', 'n', interval '1 hour', 1000000);
  PERFORM pg_temp.live('n', '{"kind":"points","givebackBps":1000,"usualSpendMinor":2000000,"rewards":[{"key":null,"kind":"item","title":"A free drink","worthMinor":400000,"price":null}]}');
  PERFORM pg_temp.person('nk'); PERFORM pg_temp.buy('nko', 'ne', 'nk', 1, 1000000); PERFORM pg_temp.come('nko1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-NAIRA one point for ₦100', pg_temp.has('n', 'nk', 'points')::text, '100');
  INSERT INTO public.paystack_disputes(paystack_dispute_id, transaction_reference, brand_id, order_id, amount_cents, currency, status) VALUES ('ps_loy_1', 'ref_loy_1', pg_temp.u('n'), pg_temp.u('nko'), 1000000, 'ngn', 'awaiting-merchant-feedback');
  PERFORM pg_temp.work(); PERFORM pg_temp.eq('C-DISPUTE an open one takes nothing', pg_temp.has('n', 'nk', 'points')::text, '100');
  UPDATE public.paystack_disputes SET status = 'resolved', is_resolved = true, resolution = 'declined' WHERE paystack_dispute_id = 'ps_loy_1'; PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-WON nor one the host won', pg_temp.has('n', 'nk', 'points')::text, '100');
  UPDATE public.paystack_disputes SET resolution = 'merchant-accepted' WHERE paystack_dispute_id = 'ps_loy_1'; PERFORM pg_temp.work();
  PERFORM pg_temp.eq('C-LOST a lost one takes them all', pg_temp.has('n', 'nk', 'points')::text, '0');
  UPDATE public.brands SET default_currency = 'USD', pricing_currency = 'USD' WHERE id = pg_temp.u('n');
  PERFORM pg_temp.care();
  PERFORM pg_temp.eq('C-CHANGED points close', (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('n', 'points')), 'closing');

  SELECT array_agg((x.value->>'id')::bigint) INTO v_ids FROM jsonb_array_elements(public.loyalty_alerts_next()) x;
  PERFORM pg_temp.ok('READ-ALERTS each is handed over until it is marked', cardinality(v_ids) > 0 AND jsonb_array_length(public.loyalty_alerts_next(v_ids, 200)) = 0);
  SELECT * INTO m FROM public.loyalty_messages_next('{}', 1);
  UPDATE public.loyalty_messages SET send_after = now() - interval '3 days' WHERE id = m.id;
  PERFORM pg_temp.ok('READ-STALE old news is never handed over', m.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loyalty_messages_next('{}', 500) x WHERE x.id = m.id));
  SELECT * INTO m FROM public.loyalty_messages_next('{}', 1);
  PERFORM pg_temp.ok('READ-SENT', m.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loyalty_messages_next(ARRAY[m.id], 500) x WHERE x.id = m.id));
  -- Every title written anywhere in loyalty, not only the ones sent above.
  PERFORM pg_temp.ok('READ-TITLES fit a phone: ' || COALESCE((SELECT string_agg(x.t, ' / ') FROM pg_temp.titles() x(t) WHERE length(x.t) > 32), 'all'),
    (SELECT count(*) >= 15 AND max(length(x.t)) <= 32 FROM pg_temp.titles() x(t)) AND (SELECT max(length(title)) <= 32 FROM public.loyalty_messages));
  PERFORM pg_temp.ok('READ-PRIVATE the lock-screen line never names a host', NOT EXISTS (SELECT 1 FROM public.loyalty_messages WHERE private_body ~* 'lantern|harmattan'));
END $t$;

ROLLBACK;
