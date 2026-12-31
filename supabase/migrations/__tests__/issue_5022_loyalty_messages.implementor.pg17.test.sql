\set ON_ERROR_STOP on

-- #5022: every message loyalty writes goes into the notification queue once, is
-- asked about again just before it goes, and follows what the person chose. Plus
-- the last day to earn, a reward still good after midnight, and a paused host.
-- Everything rolls back.
--
-- FAILS-ON-REVERT: mark a message sent apart from queueing it, or key it by
-- anything but its id, and Q-ONCE and Q-AGAIN fail; drop the ten-minute rescue
-- from loyalty_messages_queue and Q-CUT-SHORT fails; drop its lock and Q-OVERLAP
-- fails; drop its two days and Q-OLD fails; drop its limit and Q-ROOM fails; its
-- order and Q-FIRST fails; its flag and Q-OFF fails; its alert and Q-TOLD fails;
-- a kind without a category and K-ALL fails; drop any line of
-- loyalty_message_check and its R- check fails; drop loyalty_ from
-- push_switch_kind_v1, push_master_off_v1, can_send or the denial reason and P-
-- fails; answer loyalty_event_earns without loyalty_day_left and E- fails; use
-- loyalty_next_day alone and M- fails; drop the pause from loyalty_remove_day or
-- loyalty_attendance_once and W- fails.
--
-- MINGLA-INVARIANT: I-5022-LOYALTY-MESSAGE-ONCE
-- MINGLA-INVARIANT: I-5022-LOYALTY-MESSAGE-STILL-TRUE
\getenv issue5022_dblink_password PGPASSWORD
SET issue_5022.dblink_password TO :'issue5022_dblink_password';

BEGIN;
\ir issue_5022_loyalty_fixture.sql
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE FUNCTION pg_temp.t(p_days integer, p_time time) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT ((now() AT TIME ZONE 'UTC')::date + p_days + p_time) AT TIME ZONE 'UTC' $f$;
CREATE FUNCTION pg_temp.waits(p_person text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', count(*) FILTER (WHERE m.sent_at IS NULL), count(*) FILTER (WHERE m.sent_at IS NOT NULL), (SELECT count(*) FROM public.notification_outbox o WHERE o.user_id = pg_temp.u(p_person) AND o.idempotency_key LIKE 'loyalty:%'))
    FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u(p_person) $f$;
CREATE FUNCTION pg_temp.write(p_person text, p_kind text, p_about text, p_channels text[] DEFAULT ARRAY['push','email'], p_data jsonb DEFAULT '{}') RETURNS uuid LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.loyalty_say(pg_temp.u(p_person), pg_temp.card('q'), p_kind, p_about, 'Stamp added', 'At Lantern Room.', 'At one of your hosts.', p_channels, p_data);
  RETURN (SELECT id FROM public.loyalty_messages WHERE account_id = pg_temp.u(p_person) AND kind = p_kind AND about = p_about);
END $f$;
CREATE FUNCTION pg_temp.may(p_message uuid, p_person text) RETURNS text LANGUAGE sql AS $f$ SELECT public.loyalty_message_check(p_message, pg_temp.u(p_person)) $f$;

DO $t$
DECLARE v uuid; w uuid; v_out public.notification_outbox%ROWTYPE; v_bad text; v_n integer; v_got text; x text; r jsonb; v_reward uuid;
BEGIN
  DELETE FROM public.loyalty_messages; DELETE FROM public.notification_outbox;
  PERFORM pg_temp.brand('q'); PERFORM pg_temp.live('q', pg_temp.draft('visits', 6)); PERFORM pg_temp.person(p) FROM unnest(ARRAY['ada','ben','cyd','dee','eve']) p;
  PERFORM pg_temp.stamps('q', p, 1, 3) FROM unnest(ARRAY['ada','ben','cyd','dee','eve']) p;
  DELETE FROM public.loyalty_messages;

  -- ── K: every kind any loyalty function writes can be sent, seen and switched ──
  SELECT string_agg(k.kind, ' ') INTO v_bad FROM (
    SELECT DISTINCT unnest(regexp_matches(p.prosrc, 'loyalty_(?:say|tell_holders|tell_closing)\((?:[^''\n]*,)?\s*''(\w+)''', 'g')) AS kind, 'loyalty_' AS lead FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'loyalty%'
    UNION SELECT DISTINCT unnest(regexp_matches(p.prosrc, 'loyalty_say_host\((?:[^''\n]*,)?\s*''(\w+)''', 'g')), 'business.loyalty_' FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'loyalty%'
    UNION SELECT unnest(ARRAY['stamp_added','points_added','reward_ready','deal_worse','reward_ending','quiet_warning','host_left','paused']), 'loyalty_') k
    WHERE NOT EXISTS (SELECT 1 FROM public.notification_categories c WHERE c.key = k.lead || k.kind AND c.active AND c.default_channels @> ARRAY['push','email']);
  PERFORM pg_temp.eq('K-ALL every kind has its category', v_bad, NULL);
  PERFORM pg_temp.eq('K-SCREEN and its line on the Push screen', (SELECT count(*)::text FROM public.notification_categories c WHERE (c.key LIKE 'loyalty\_%' OR c.key LIKE 'business.loyalty\_%') AND c.key <> 'loyalty_updates'
    AND NOT EXISTS (SELECT 1 FROM public.push_alerts a WHERE c.key = ANY (a.kinds))), '0');
  PERFORM pg_temp.eq('K-PROMO only the reminder to use a reward is a promo', (SELECT string_agg(key, ' ') FROM public.notification_categories WHERE (key LIKE 'loyalty\_%' OR key LIKE 'business.loyalty\_%') AND NOT is_transactional), 'loyalty_reward_ending');

  -- ── Q: into the queue, once ──────────────────────────────────────────────────
  -- Two runs at once: the second leaves it to the first. (Asked before this save has the lock itself.)
  PERFORM dblink_connect('loy_q', format('dbname=%s user=postgres password=%s host=%s port=%s', current_database(), current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port')));
  PERFORM dblink_exec('loy_q', 'BEGIN'); PERFORM * FROM dblink('loy_q', 'SELECT pg_advisory_xact_lock(hashtextextended(''loyalty_messages_queue'', 5022))::text') t(r text);
  PERFORM pg_temp.write('ben', 'stamp_added', 'one'); v_n := public.loyalty_messages_queue(); v_got := v_n || ' ' || pg_temp.waits('ben');
  PERFORM dblink_exec('loy_q', 'ROLLBACK'); PERFORM dblink_disconnect('loy_q');
  v_n := public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-OVERLAP', v_got || ', then ' || v_n || ' ' || pg_temp.waits('ben'), '0 1 0 0, then 1 0 1 1');

  v := pg_temp.write('ada', 'stamp_added', 'one'); w := pg_temp.write('ada', 'points_added', 'two', ARRAY['push']);
  PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-ONCE marked and queued together', pg_temp.waits('ada'), '0 2 2');
  SELECT * INTO v_out FROM public.notification_outbox WHERE idempotency_key = 'loyalty:' || v;
  PERFORM pg_temp.eq('Q-ONCE with its words, its ways and its page', concat_ws(' | ', v_out.category_key, v_out.payload->>'title', v_out.payload->>'body', v_out.payload->>'private_body', v_out.payload->>'push', v_out.payload->>'also_email',
    v_out.payload->>'cardId' = pg_temp.card('q')::text, v_out.payload->>'deep_link' = 'mingla://profile?loyalty=' || pg_temp.card('q'), v_out.brand_id = pg_temp.u('q')),
    'loyalty_stamp_added | Stamp added | At Lantern Room. | At one of your hosts. | true | true | t | t | t');
  PERFORM pg_temp.eq('Q-ONCE one written for a push only asks for no email', (SELECT payload->>'also_email' FROM public.notification_outbox WHERE idempotency_key = 'loyalty:' || w), 'false');
  PERFORM public.loyalty_messages_queue(); UPDATE public.loyalty_messages SET sent_at = NULL WHERE id = v; PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-AGAIN asked again, even unmarked, it is still one', pg_temp.waits('ada'), '0 2 2');

  -- A run that died with it in hand: back after ten minutes, not before, and once.
  UPDATE public.notification_outbox SET status = 'processing', claimed_at = now() - interval '9 minutes' WHERE id = v_out.id; PERFORM public.loyalty_messages_queue();
  v_got := (SELECT status FROM public.notification_outbox WHERE id = v_out.id);
  UPDATE public.notification_outbox SET claimed_at = now() - interval '11 minutes' WHERE id = v_out.id; PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-CUT-SHORT', v_got || ' ' || (SELECT status FROM public.notification_outbox WHERE id = v_out.id) || ' ' || pg_temp.waits('ada'), 'processing pending 0 2 2');
  UPDATE public.notification_outbox SET status = 'processing', claimed_at = NULL WHERE id = v_out.id; PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.ok('Q-CUT-SHORT one with no time on it gets one, so it comes back too', (SELECT claimed_at IS NOT NULL FROM public.notification_outbox WHERE id = v_out.id));
  -- Anyone else's messages are not touched.
  INSERT INTO public.notification_outbox(category_key, user_id, payload, idempotency_key, status, claimed_at) VALUES ('mingla_updates', pg_temp.u('ada'), '{}', 'other:1', 'processing', now() - interval '1 hour');
  PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-OTHERS', (SELECT status FROM public.notification_outbox WHERE idempotency_key = 'other:1'), 'processing');

  -- Old news, and what is not due yet.
  v := pg_temp.write('cyd', 'stamp_added', 'old'); UPDATE public.loyalty_messages SET send_after = now() - interval '2 days 1 minute' WHERE id = v;
  w := pg_temp.write('cyd', 'stamp_added', 'later'); UPDATE public.loyalty_messages SET send_after = now() + interval '1 minute' WHERE id = w;
  PERFORM public.loyalty_messages_queue(); PERFORM pg_temp.eq('Q-OLD neither goes', pg_temp.waits('cyd'), '2 0 0');
  PERFORM pg_temp.eq('Q-OLD and Mingla is told one waited too long', (SELECT string_agg(detail->>'failed', ' ') FROM public.loyalty_alerts WHERE kind = 'message_failed'), '1'); DELETE FROM public.loyalty_alerts;
  UPDATE public.loyalty_messages SET send_after = now() - interval '47 hours' WHERE id = v; PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-OLD just inside two days goes', pg_temp.waits('cyd'), '1 1 1');

  -- Room for others: no more than the limit waits, and news about one person goes before a notice to all.
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages;
  FOR i IN 1..4 LOOP PERFORM pg_temp.write('dee', 'closing', 'c' || i); END LOOP;
  UPDATE public.loyalty_messages SET send_after = now() - interval '1 hour';
  PERFORM pg_temp.write('dee', 'stamp_added', 's' || i) FROM generate_series(1, 2) i;
  PERFORM pg_temp.eq('Q-ROOM', public.loyalty_messages_queue(3) || ' ' || public.loyalty_messages_queue(3), '3 0');
  PERFORM pg_temp.eq('Q-FIRST', (SELECT string_agg(category_key, ' ' ORDER BY category_key DESC) FROM public.notification_outbox), 'loyalty_stamp_added loyalty_stamp_added loyalty_closing');
  PERFORM pg_temp.eq('Q-ROOM with more waiting than there is room for', public.loyalty_messages_queue(2)::text, '0');
  UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now() + interval '5 minutes';
  PERFORM pg_temp.eq('Q-ROOM one waiting for its next try holds up nobody', public.loyalty_messages_queue(3)::text, '3');

  -- One that never got through is told to Mingla.
  UPDATE public.notification_outbox SET status = 'failed', processed_at = now() WHERE category_key = 'loyalty_closing'; PERFORM public.loyalty_messages_queue(); PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-TOLD once a day', (SELECT string_agg(detail->>'failed', ' ') FROM public.loyalty_alerts WHERE kind = 'message_failed'), '4');

  -- The whole of loyalty off: nothing goes but that a host has left.
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages;
  PERFORM pg_temp.write('eve', 'stamp_added', 'one'); PERFORM pg_temp.write('eve', 'host_left', 'one'); UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-OFF', (SELECT string_agg(category_key, ' ') FROM public.notification_outbox), 'loyalty_host_left');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.ok('Q-WHO only the server may call either', NOT has_function_privilege('authenticated', 'public.loyalty_messages_queue(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_messages_queue(integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.loyalty_messages_queue(integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE'));

  -- ── R: asked again just before it goes ───────────────────────────────────────
  v := pg_temp.write('ada', 'stamp_added', 'r'); w := pg_temp.write('ada', 'host_left', 'r');
  PERFORM pg_temp.eq('R-YES', pg_temp.may(v, 'ada'), 'yes');
  PERFORM pg_temp.eq('R-WHO not to anyone it wasn’t written to', pg_temp.may(v, 'ben') || ' ' || public.loyalty_message_check(v, NULL) || ' ' || public.loyalty_message_check(gen_random_uuid(), pg_temp.u('ada')), 'no no no');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('ada'), pg_temp.u('q_owner'));
  v_got := pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'); DELETE FROM public.blocked_users WHERE blocker_id = pg_temp.u('ada');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('q_owner'), pg_temp.u('ada'));
  v_got := v_got || ', ' || pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'); DELETE FROM public.blocked_users WHERE blocked_id = pg_temp.u('ada');
  PERFORM pg_temp.eq('R-BLOCK either way, whatever the message', v_got || ', ' || pg_temp.may(v, 'ada'), 'no no, no no, yes');
  UPDATE public.loyalty_messages SET send_after = now() - interval '2 days' WHERE id = v; PERFORM pg_temp.eq('R-OLD', pg_temp.may(v, 'ada'), 'no'); UPDATE public.loyalty_messages SET send_after = now() WHERE id = v;
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('R-OFF midway, all but that a host has left', pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'), 'no yes'); UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  -- Off for this host alone: a program still running keeps it on, so there is none.
  BEGIN
    DELETE FROM public.program_brand_rollouts WHERE brand_id = pg_temp.u('q'); UPDATE public.loyalty_programs SET stage = 'closed', closing_at = now(), last_earn_at = now(), last_use_at = now() WHERE card_id = pg_temp.card('q');
    RAISE EXCEPTION USING ERRCODE = 'ZZ003', MESSAGE = pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada');
  EXCEPTION WHEN SQLSTATE 'ZZ003' THEN v_got := SQLERRM; END;
  PERFORM pg_temp.eq('R-OFF for one host', v_got, 'no yes');
  BEGIN
    UPDATE public.loyalty_cards SET host_left_at = now() WHERE id = pg_temp.card('q');
    RAISE EXCEPTION USING ERRCODE = 'ZZ003', MESSAGE = pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada');
  EXCEPTION WHEN SQLSTATE 'ZZ003' THEN v_got := SQLERRM; END;
  PERFORM pg_temp.eq('R-LEFT', v_got, 'no yes');
  BEGIN
    SET LOCAL session_replication_role = replica; UPDATE public.brands SET deleted_at = now() WHERE id = pg_temp.u('q'); SET LOCAL session_replication_role = origin;
    RAISE EXCEPTION USING ERRCODE = 'ZZ003', MESSAGE = pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada');
  EXCEPTION WHEN SQLSTATE 'ZZ003' THEN v_got := SQLERRM; END;
  PERFORM pg_temp.eq('R-GONE a brand that is gone', v_got, 'no yes');
  BEGIN
    SET LOCAL session_replication_role = replica; DELETE FROM public.loyalty_holders WHERE id = pg_temp.holder('q', 'ada'); SET LOCAL session_replication_role = origin;
    RAISE EXCEPTION USING ERRCODE = 'ZZ003', MESSAGE = pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada');
  EXCEPTION WHEN SQLSTATE 'ZZ003' THEN v_got := SQLERRM; END;
  PERFORM pg_temp.eq('R-GONE a card that is gone', v_got, 'no no');
  INSERT INTO public.notification_preferences(user_id, hide_host_names) VALUES (pg_temp.u('ada'), true) ON CONFLICT (user_id) DO UPDATE SET hide_host_names = true;
  PERFORM pg_temp.eq('R-PRIVATE', pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'), 'private private'); UPDATE public.notification_preferences SET hide_host_names = false WHERE user_id = pg_temp.u('ada');
  -- A reminder about a reward that has been used since.
  PERFORM pg_temp.stamps('q', 'ben', 5, 10); v_reward := pg_temp.reward('q', 'ben');
  v := pg_temp.write('ben', 'reward_ending', 'r', ARRAY['push','email'], jsonb_build_object('rewardId', v_reward)); v_got := pg_temp.may(v, 'ben');
  UPDATE public.loyalty_rewards SET state = 'expired' WHERE id = v_reward;
  PERFORM pg_temp.eq('R-ENDED', v_got || ' ' || pg_temp.may(v, 'ben'), 'yes no');
  -- The host's own: owner and admins, while they are.
  PERFORM pg_temp.person('adm'); INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) VALUES (pg_temp.u('q'), pg_temp.u('adm'), 'brand_admin', now(), now());
  PERFORM public.loyalty_say_host(pg_temp.card('q'), 'question', 'r', 'A guest has a question', 'Hi');
  SELECT string_agg(public.loyalty_message_check(id, account_id), ' ') INTO v_got FROM public.loyalty_messages WHERE kind = 'question';
  UPDATE public.brand_team_members SET removed_at = now() WHERE user_id = pg_temp.u('adm');
  PERFORM pg_temp.eq('R-SEAT', v_got || ', ' || (SELECT string_agg(public.loyalty_message_check(id, account_id), ' ' ORDER BY account_id = pg_temp.u('adm')) FROM public.loyalty_messages WHERE kind = 'question'), 'yes yes, yes no');
  PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.ok('R-SEAT its page is the loyalty page in Host', (SELECT bool_and(payload->>'deep_link' = 'mingla-business://brand/' || pg_temp.u('q') || '/loyalty') AND count(*) = 2 FROM public.notification_outbox WHERE category_key = 'business.loyalty_question'));

  -- ── P: what the person chose wins ────────────────────────────────────────────
  v_got := '';
  FOREACH x IN ARRAY ARRAY['on','updates push off','updates email off','app push off','tips off','kind off','marketing stopped','all stopped'] LOOP
    DELETE FROM public.notification_channel_prefs WHERE user_id = pg_temp.u('cyd'); DELETE FROM public.notification_preferences WHERE user_id = pg_temp.u('cyd'); DELETE FROM public.channel_suppressions WHERE user_id = pg_temp.u('cyd');
    INSERT INTO public.notification_preferences(user_id, push_enabled, marketing) VALUES (pg_temp.u('cyd'), x <> 'app push off', x <> 'tips off');
    IF x IN ('updates push off','updates email off','kind off') THEN INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES (pg_temp.u('cyd'), CASE x WHEN 'kind off' THEN 'loyalty_stamp_added' ELSE 'loyalty_updates' END, CASE x WHEN 'updates email off' THEN 'email' ELSE 'push' END, false); END IF;
    IF x LIKE '%stopped' THEN INSERT INTO public.channel_suppressions(channel, scope, user_id, reason) VALUES ('email', split_part(x, ' ', 1), pg_temp.u('cyd'), 'unsubscribe'); END IF;
    v_got := v_got || x || ':' || (SELECT string_agg(CASE WHEN public.can_send(pg_temp.u('cyd'), c.k, c.ch, NULL) THEN ' ' || CASE WHEN c.k LIKE '%ending' THEN 'promo ' ELSE '' END || c.ch ELSE '' END, '' ORDER BY c.k DESC, c.ch DESC)
      FROM (SELECT k, ch FROM unnest(ARRAY['loyalty_stamp_added','loyalty_reward_ending']) k, unnest(ARRAY['push','email']) ch) c) || '; ';
  END LOOP;
  PERFORM pg_temp.eq('P-SWITCHES', v_got, 'on: push email promo push promo email; updates push off: email promo email; updates email off: push promo push; app push off: email promo email; '
    || 'tips off: push email promo email; kind off: email promo push promo email; marketing stopped: push email promo push; all stopped: push promo push; ');
  INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES (pg_temp.u('cyd'), 'loyalty_updates', 'push', false) ON CONFLICT DO NOTHING;
  PERFORM pg_temp.eq('P-WHY', concat_ws(' ', public.issue_3720_notification_denial_reason(pg_temp.u('cyd'), 'loyalty_stamp_added', 'push', NULL), public.issue_3720_notification_denial_reason(pg_temp.u('cyd'), 'loyalty_stamp_added', 'email', NULL)), 'preference_off legal_suppression');
  PERFORM pg_temp.ok('P-OTHERS switching loyalty off leaves every other kind alone', public.can_send(pg_temp.u('cyd'), 'mingla_updates', 'push', NULL));
END $t$;

-- ── E: the last day to earn ─────────────────────────────────────────────────
DO $t$
DECLARE v uuid; v_got text := ''; x text;
BEGIN
  PERFORM pg_temp.brand('e'); PERFORM pg_temp.live('e', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('fay'); PERFORM pg_temp.person('gus'); PERFORM pg_temp.stamps('e', p, 4, 3) FROM unnest(ARRAY['fay','gus']) p;
  PERFORM pg_temp.stamps('e', 'fay', 1, 0); v := pg_temp.prog('e', 'visits');
  FOREACH x IN ARRAY ARRAY['tomorrow','today','yesterday'] LOOP
    UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '91 days', last_earn_at = pg_temp.t(CASE x WHEN 'tomorrow' THEN 1 WHEN 'today' THEN 0 ELSE -1 END, '23:59:59'), last_use_at = now() + interval '60 days', halfway_checked_at = now() WHERE id = v;
    v_got := v_got || format('%s: stamped %s, not %s; ', x, pg_temp.as_a('fay', 'public.my_loyalty_cards()')->'cards'->0->>'line', pg_temp.as_a('gus', 'public.my_loyalty_cards()')->'cards'->0->>'line');
  END LOOP;
  PERFORM pg_temp.eq('E-LAST-DAY', v_got, 'tomorrow: stamped 1 visit to go, not 2 visits to go; today: stamped Closing soon, not 2 visits to go; yesterday: stamped Closing soon, not Closing soon; ');
  -- Points are earned by spending, so a second order the same day still counts.
  PERFORM pg_temp.live('e', pg_temp.draft('points', NULL, 500)); UPDATE public.loyalty_programs SET stage = 'closing', closing_from = 'live', closing_at = now() - interval '91 days', last_earn_at = pg_temp.t(0, '23:59:59'), last_use_at = now() + interval '60 days', halfway_checked_at = now() WHERE id IN (v, pg_temp.prog('e', 'points'));
  INSERT INTO public.loyalty_balances(holder_id, program_id, promise) SELECT pg_temp.holder('e', 'fay'), pg_temp.prog('e', 'points'), '{}' ON CONFLICT DO NOTHING;
  PERFORM pg_temp.eq('E-POINTS', (SELECT string_agg(p->>'kind' || ' ' || (p->>'canEarn'), ', ' ORDER BY p->>'kind') FROM jsonb_array_elements(public.loyalty_guest_card(pg_temp.holder('e', 'fay'))->'programs') p), 'points true, visits false');
  -- A second night of the host's on the same day adds nothing either.
  PERFORM pg_temp.event('en', 'e', interval '-1 minute'); UPDATE public.event_dates SET start_at = GREATEST(now() + interval '1 second', pg_temp.t(0, '00:00')), end_at = now() + interval '2 hours' WHERE id = pg_temp.u('en:date');
  PERFORM pg_temp.buy('eno', 'en', 'fay');
  PERFORM pg_temp.eq('E-SAME-DAY', (SELECT public.loyalty_event_earns(g, pg_temp.u('e'), pg_temp.holder('e', 'fay'), pg_temp.u('en')) || ' ' || public.loyalty_event_earns(g, pg_temp.u('e'), pg_temp.holder('e', 'gus'), pg_temp.u('en')) FROM public.loyalty_programs g WHERE g.id = v),
    CASE WHEN (now() + interval '1 second')::date = now()::date THEN 'false true' ELSE 'false false' END);
  -- Every card says whether loyalty is on, so an empty list can tell "none yet" from "not now".
  v_got := pg_temp.as_a('gus', 'public.my_loyalty_cards()')->>'on'; UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('E-ON', v_got || ' ' || (pg_temp.as_a('gus', 'public.my_loyalty_cards()')->>'on'), 'true false'); UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
END $t$;

-- ── M: a reward still good after midnight, at that night's event ─────────────
DO $t$
DECLARE r uuid; v_today date := (now() AT TIME ZONE 'UTC')::date; v_got text := ''; x text; v_order uuid;
BEGIN
  PERFORM pg_temp.brand('m'); PERFORM pg_temp.live('m', pg_temp.draft('visits', 5)); PERFORM pg_temp.person('hal'); PERFORM pg_temp.person('ivy');
  PERFORM pg_temp.stamps('m', p, 5, 1) FROM unnest(ARRAY['hal','ivy']) p; r := pg_temp.reward('m', 'hal');
  PERFORM pg_temp.event('mn', 'm'); UPDATE public.event_dates SET start_at = pg_temp.t(0, '22:00'), end_at = pg_temp.t(1, '04:00') WHERE id = pg_temp.u('mn:date'); PERFORM pg_temp.buy('mno', 'mn', 'hal');
  FOREACH x IN ARRAY ARRAY['off today','off both','over by midnight','called off','not on the list'] LOOP
    UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(0, '23:59:59'), promise = promise || jsonb_build_object('blackoutDays', CASE x WHEN 'off both' THEN jsonb_build_array(v_today, v_today + 1) ELSE jsonb_build_array(v_today) END) WHERE holder_id IN (pg_temp.holder('m', 'hal'), pg_temp.holder('m', 'ivy'));
    UPDATE public.event_dates SET end_at = CASE x WHEN 'over by midnight' THEN pg_temp.t(1, '00:00') ELSE pg_temp.t(1, '04:00') END, status = CASE x WHEN 'called off' THEN 'cancelled' ELSE 'active' END WHERE id = pg_temp.u('mn:date');
    v_got := v_got || format('%s: %s; ', x, COALESCE(((SELECT u.next_on FROM public.loyalty_use_now(pg_temp.reward('m', CASE x WHEN 'not on the list' THEN 'ivy' ELSE 'hal' END)) u) - v_today)::text, 'none'));
  END LOOP;
  PERFORM pg_temp.eq('M-MIDNIGHT', v_got, 'off today: 1; off both: none; over by midnight: none; called off: none; not on the list: none; ');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(5, '23:59:59'), promise = promise || jsonb_build_object('blackoutDays', jsonb_build_array(v_today)) WHERE id = r; UPDATE public.event_dates SET status = 'active' WHERE id = pg_temp.u('mn:date');
  PERFORM pg_temp.eq('M-USUAL with days left it is the next of them', ((SELECT u.next_on FROM public.loyalty_use_now(r) u) - v_today)::text, '1');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(0, '23:59:59') WHERE id = r;
  PERFORM pg_temp.eq('M-CARD the list says so too', pg_temp.as_a('hal', 'public.my_loyalty_cards()')->'cards'->0->>'line', 'You can use it from ' || public.loyalty_day_words(v_today + 1));
END $t$;

-- ── W: a paused host ────────────────────────────────────────────────────────
DO $t$
DECLARE v_got text := ''; x text; r jsonb; v_day integer := 3;
BEGIN
  PERFORM pg_temp.brand('w'); PERFORM pg_temp.live('w', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('jan'); PERFORM pg_temp.stamps('w', 'jan', 4, 3); PERFORM pg_temp.event('wn', 'w');
  FOREACH x IN ARRAY ARRAY['running','paused','resumed'] LOOP
    IF x = 'paused' THEN PERFORM public.loyalty_stop_clock(pg_temp.card('w')); ELSIF x = 'resumed' THEN PERFORM public.loyalty_start_clock(pg_temp.card('w')); END IF;
    r := pg_temp.as_a('w_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong person'')', pg_temp.holder('w', 'jan'), current_date - v_day));
    v_got := v_got || format('%s: %s has %s, who came %s; ', x, COALESCE(r->>'code', r->>'ok', r::text), pg_temp.has('w', 'jan'), pg_temp.as_a('w_owner', format('public.loyalty_attendance(%L)', pg_temp.u('wn')))->'attendance'->>'paused'); v_day := v_day + 1;
  END LOOP;
  PERFORM pg_temp.eq('W-PAUSED', v_got, 'running: true has 3, who came false; paused: clock_stopped has 3, who came true; resumed: true has 2, who came false; ');
END $t$;
ROLLBACK;
