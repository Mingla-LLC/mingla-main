-- MINGLA-INVARIANT: I-5022-LOYALTY-MESSAGE-ONCE | issue #5022 | a loyalty message is marked sent in the same save that puts it in notification_outbox, under a key made from its id, so it can be neither lost between the two nor queued twice (Q-ONCE, Q-CUT-SHORT)
-- MINGLA-INVARIANT: I-5022-LOYALTY-LANE-APART | issue #5022 | loyalty messages are handed out by loyalty_messages_queue alone, at most 150 a minute, so a notice to thousands takes no place from a ticket or a refund and stays inside the mail provider's limit (Q-PACE, Q-APART)
-- MINGLA-INVARIANT: I-5022-LOYALTY-MESSAGE-NOT-SILENT | issue #5022 | a loyalty message that did not go is counted in the loyalty alert email: those given up and the emails the mail provider refused once their day is over, and those waiting over an hour the same day, each at most once a day (Q-TOLD, Q-REFUSED, Q-WAITING)
-- MINGLA-INVARIANT: I-5022-LOYALTY-MESSAGE-STILL-TRUE | issue #5022 | just before every try the sender asks whether the message may still go and what it says today; a block either way, a card, brand or seat that is gone, loyalty switched off, or words that are no longer so, and it does not (R- and T- checks)
\set ON_ERROR_STOP on

-- #5022: every message loyalty writes goes into the notification queue once, is
-- asked about again just before it goes, and follows what the person chose. Plus
-- the last day to earn, a reward still good after midnight, and a paused host.
-- Everything rolls back.
--
-- FAILS-ON-REVERT: mark a message sent apart from queueing it, or key it by
-- anything but its id, and Q-ONCE and Q-AGAIN fail; drop the ten-minute rescue
-- from loyalty_messages_queue and Q-CUT-SHORT fails; its lock and Q-OVERLAP; its
-- two days and Q-OLD and Q-LATE; its order and Q-FIRST; its 150 a minute and
-- Q-PACE; its flag and Q-OFF; drop a count or a condition from loyalty_messages_watch
-- and Q-REFUSED or Q-WAITING fails; write the alert before the day is over, or count
-- what was never going to go, and Q-TOLD and Q-SWITCHED-ON; loyalty: from
-- claim_notification_outbox and Q-APART; a kind without a category and K-ALL;
-- drop any line of loyalty_message_check and its R- check fails, any line of
-- loyalty_message_now and its T- check; drop loyalty_ from push_switch_kind_v1,
-- push_master_off_v1, can_send or the denial reason, or loyalty_promo_email_off_v1
-- from either, and P- fails; answer loyalty_event_earns without loyalty_day_left
-- and E- fails; use loyalty_next_day alone and M- fails; drop the pause from
-- loyalty_remove_day or loyalty_attendance_once and W- fails.
--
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
CREATE FUNCTION pg_temp.said(p_answer jsonb) RETURNS text LANGUAGE sql AS $f$ SELECT CASE WHEN NOT (p_answer->>'go')::boolean THEN 'no' WHEN (p_answer->>'private')::boolean THEN 'private' ELSE 'yes' END $f$;
CREATE FUNCTION pg_temp.may(p_message uuid, p_person text) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.said(public.loyalty_message_check(p_message, pg_temp.u(p_person))) $f$;
-- The newest message of a kind as it would go now: its words, or no.
CREATE FUNCTION pg_temp.now_says(p_person text, p_kind text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT COALESCE(public.loyalty_message_check(m.id, m.account_id)->>'body', 'no') FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u(p_person) AND m.kind = p_kind ORDER BY m.created_at DESC, m.about DESC LIMIT 1), 'none written') $f$;
-- How many are handed out, and whether more wait.
CREATE FUNCTION pg_temp.take(p_limit integer DEFAULT 10) RETURNS text LANGUAGE sql AS $f$ SELECT jsonb_array_length(x->'rows') || CASE WHEN (x->>'more')::boolean THEN ' more' ELSE '' END FROM public.loyalty_messages_queue(p_limit) x $f$;
-- What the team would be told is waiting, and for how long. Each look is a new day's unless the last alert is kept.
CREATE FUNCTION pg_temp.waiting(p_keep boolean DEFAULT false) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT p_keep THEN DELETE FROM public.loyalty_alerts; END IF;
  PERFORM public.loyalty_alerts_next();
  RETURN COALESCE((SELECT string_agg(concat_ws(' ', detail->>'waiting', to_char(now() - (detail->>'since')::timestamptz, 'HH24:MI')), '; ') FROM public.loyalty_alerts WHERE kind = 'message_waiting'), 'none');
END $f$;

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
  -- Two runs at once: the second waits for the first, so they cannot both fill the same minute. (Asked before this save has the lock itself.)
  PERFORM dblink_connect('loy_q', format('dbname=%s user=postgres password=%s host=%s port=%s', current_database(), current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port')));
  PERFORM dblink_exec('loy_q', 'BEGIN'); PERFORM * FROM dblink('loy_q', 'SELECT pg_advisory_xact_lock(hashtextextended(''loyalty_messages_queue'', 5022))::text') t(r text);
  PERFORM pg_temp.write('ben', 'stamp_added', 'one');
  BEGIN SET LOCAL lock_timeout = '100ms'; v_got := pg_temp.take(); EXCEPTION WHEN lock_not_available THEN v_got := 'waits'; END;
  SET LOCAL lock_timeout = 0; PERFORM dblink_exec('loy_q', 'ROLLBACK'); PERFORM dblink_disconnect('loy_q');
  PERFORM pg_temp.eq('Q-OVERLAP', v_got || ' ' || pg_temp.waits('ben') || ', then ' || pg_temp.take() || ' ' || pg_temp.waits('ben'), 'waits 1 0 0, then 1 0 1 1');

  v := pg_temp.write('ada', 'stamp_added', 'one'); w := pg_temp.write('ada', 'points_added', 'two', ARRAY['push']);
  PERFORM pg_temp.eq('Q-ASK asking takes none', pg_temp.take(0) || ' ' || pg_temp.waits('ada'), '0 more 2 0 0');
  r := public.loyalty_messages_queue();
  PERFORM pg_temp.eq('Q-ONCE marked and queued together, in the hands of this run', pg_temp.waits('ada') || ' ' || (r->>'more') || ' ' || (SELECT string_agg(DISTINCT y.value->>'status', ',') || count(*) FROM jsonb_array_elements(r->'rows') y), '0 2 2 false processing2');
  SELECT * INTO v_out FROM public.notification_outbox WHERE idempotency_key = 'loyalty:' || v;
  PERFORM pg_temp.eq('Q-ONCE with its words, its ways and its page', concat_ws(' | ', v_out.category_key, v_out.payload->>'title', v_out.payload->>'body', v_out.payload->>'private_body', v_out.payload->>'push', v_out.payload->>'also_email',
    v_out.payload->>'cardId' = pg_temp.card('q')::text, v_out.payload->>'deep_link' = 'mingla://profile?loyalty=' || pg_temp.card('q'), v_out.brand_id = pg_temp.u('q')),
    'loyalty_stamp_added | Stamp added | At Lantern Room. | At one of your hosts. | true | true | t | t | t');
  PERFORM pg_temp.eq('Q-ONCE one written for a push only asks for no email', (SELECT payload->>'also_email' FROM public.notification_outbox WHERE idempotency_key = 'loyalty:' || w), 'false');
  UPDATE public.loyalty_messages SET sent_at = NULL WHERE id = v;
  PERFORM pg_temp.eq('Q-AGAIN asked again, even unmarked, it is still one', pg_temp.take() || ' ' || pg_temp.take() || ' ' || pg_temp.waits('ada'), '0 0 0 2 2');

  -- A run that died with it in hand: back after ten minutes, not before, and once.
  UPDATE public.notification_outbox SET claimed_at = now() - interval '9 minutes' WHERE id = v_out.id; v_got := pg_temp.take();
  UPDATE public.notification_outbox SET claimed_at = now() - interval '11 minutes' WHERE id = v_out.id;
  PERFORM pg_temp.eq('Q-CUT-SHORT', v_got || ' ' || pg_temp.take() || ' ' || pg_temp.take() || ' ' || pg_temp.waits('ada'), '0 1 0 0 2 2');

  -- Nobody else takes them, and nobody else's are touched.
  INSERT INTO public.notification_outbox(category_key, user_id, payload, idempotency_key, status, claimed_at) VALUES ('mingla_updates', pg_temp.u('ada'), '{}', 'other:1', 'processing', now() - interval '1 hour'), ('mingla_updates', pg_temp.u('ada'), '{}', 'other:2', 'pending', NULL);
  UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now() - interval '1 hour' WHERE id = v_out.id;
  SET LOCAL ROLE postgres; SELECT string_agg(c.idempotency_key, ' ') INTO v_got FROM public.claim_notification_outbox(25) c; RESET ROLE;
  PERFORM pg_temp.eq('Q-APART', v_got || ', ' || pg_temp.take() || ', ' || (SELECT string_agg(status, ' ' ORDER BY idempotency_key) FROM public.notification_outbox WHERE idempotency_key LIKE 'other:%'), 'other:2, 1, processing processing');

  -- Not due yet; tried before, and not due again yet; and two days old.
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages;
  v := pg_temp.write('cyd', 'stamp_added', 'later'); UPDATE public.loyalty_messages SET send_after = now() + interval '1 minute' WHERE id = v; v_got := pg_temp.take();
  UPDATE public.loyalty_messages SET send_after = now() - interval '47 hours' WHERE id = v; v_got := v_got || ', ' || pg_temp.take();
  UPDATE public.notification_outbox SET status = 'retry_wait', attempts = 9, next_attempt_at = now() + interval '1 minute'; v_got := v_got || ', ' || pg_temp.take();
  UPDATE public.notification_outbox SET next_attempt_at = now(); v_got := v_got || ', ' || pg_temp.take();
  PERFORM pg_temp.eq('Q-LATE tried again and again for two days', v_got, '0, 1, 0, 1');
  UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now(); UPDATE public.loyalty_messages SET send_after = now() - interval '2 days';
  w := pg_temp.write('cyd', 'stamp_added', 'old'); UPDATE public.loyalty_messages SET send_after = now() - interval '2 days' WHERE id = w;
  v_got := pg_temp.take(); PERFORM pg_temp.eq('Q-OLD then never', v_got || ' ' || pg_temp.waits('cyd') || ' ' || (SELECT string_agg(status || ' ' || attempts, ', ' ORDER BY attempts) FROM public.notification_outbox), '0 0 2 2 failed 0, failed 9');

  -- Mingla hears it once, with the day's whole number, when the day is over.
  PERFORM pg_temp.write('cyd', 'stamp_added', 'x' || i) FROM generate_series(1, 300) i; UPDATE public.loyalty_messages SET send_after = now() - interval '3 days' WHERE sent_at IS NULL;
  PERFORM pg_temp.take(); PERFORM public.loyalty_alerts_next(); v_got := (SELECT count(*) FROM public.loyalty_alerts WHERE kind = 'message_failed') || ', ';
  UPDATE public.notification_outbox SET processed_at = now() - interval '1 day 10 minutes';
  -- Emails the provider refused count too, and only those.
  INSERT INTO public.notifications(user_id, type, title, body, idempotency_key) SELECT pg_temp.u('cyd'), 'loyalty_stamp_added', 'x', 'x', 'refused:' || i FROM generate_series(1, 4) i;
  INSERT INTO public.notification_deliveries(notification_id, channel, status, failed_reason, attempt_at)
    SELECT n.id, 'email', 'skipped', CASE n.idempotency_key WHEN 'refused:4' THEN 'provider_rejected' ELSE 'loyalty_email_refused' END, CASE n.idempotency_key WHEN 'refused:3' THEN now() ELSE now() - interval '1 day 10 minutes' END FROM public.notifications n WHERE n.idempotency_key LIKE 'refused:%';
  PERFORM public.loyalty_alerts_next(); PERFORM public.loyalty_alerts_next();
  PERFORM pg_temp.eq('Q-TOLD', v_got || (SELECT string_agg(concat_ws(' ', about = ((now() - interval '1 day 10 minutes') AT TIME ZONE 'UTC')::date::text, detail->>'failed', detail->>'expired', detail->>'refused'), '; ') FROM public.loyalty_alerts WHERE kind = 'message_failed'), '0, t 1 301 2');
  DELETE FROM public.loyalty_alerts; DELETE FROM public.notification_outbox; PERFORM public.loyalty_alerts_next();
  PERFORM pg_temp.eq('Q-REFUSED alone is told as well', (SELECT concat_ws(' ', detail->>'failed', detail->>'expired', detail->>'refused') FROM public.loyalty_alerts WHERE kind = 'message_failed'), '0 0 2');
  DELETE FROM public.notifications WHERE idempotency_key LIKE 'refused:%';

  -- Due for over an hour and still here: told the same day, once.
  DELETE FROM public.loyalty_alerts; DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages; DELETE FROM public.loyalty_off_times;
  v := pg_temp.write('cyd', 'stamp_added', 'w1'); w := pg_temp.write('cyd', 'stamp_added', 'w2'); UPDATE public.loyalty_messages SET send_after = now() - CASE id WHEN v THEN interval '59 minutes' ELSE interval '50 minutes' END;
  v_got := pg_temp.waiting();
  UPDATE public.loyalty_messages SET send_after = now() - interval '61 minutes' WHERE id = v; v_got := v_got || ', ' || pg_temp.waiting();
  UPDATE public.loyalty_messages SET send_after = now() - interval '2 hours' WHERE id = w; v_got := v_got || ', ' || pg_temp.waiting(true);
  PERFORM pg_temp.eq('Q-WAITING told once a day when nothing goes', v_got, 'none, 1 01:01, 1 01:01');
  -- A long queue that is moving is no fault; one that was tried and can't get through is.
  PERFORM pg_temp.take(1); UPDATE public.notification_outbox SET status = 'done'; v_got := pg_temp.waiting();
  UPDATE public.notification_outbox SET status = 'retry_wait', attempts = 1, next_attempt_at = now() + interval '1 hour'; v_got := v_got || ', ' || pg_temp.waiting();
  UPDATE public.notification_outbox SET claimed_at = now() - interval '11 minutes'; v_got := v_got || ', ' || pg_temp.waiting();
  PERFORM pg_temp.eq('Q-WAITING a moving queue is not waiting', v_got, 'none, 1 02:00, 2 02:00');
  -- Off, and in the first hour back on, nobody is told.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; v_got := pg_temp.waiting();
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled'; v_got := v_got || ', ' || pg_temp.waiting();
  UPDATE public.loyalty_off_times SET off_at = now() - interval '3 hours', on_at = now() - interval '61 minutes'; v_got := v_got || ', ' || pg_temp.waiting();
  PERFORM pg_temp.eq('Q-WAITING loyalty off, back on, and an hour later', v_got, 'none, none, 2 02:00');
  DELETE FROM public.loyalty_alerts; DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages;
  -- Written while loyalty was off: it was never going to go, so it is no failure once loyalty is on.
  PERFORM pg_temp.write('cyd', 'stamp_added', 'off'); UPDATE public.loyalty_messages SET send_after = now() - interval '3 days'; UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'; PERFORM pg_temp.take();
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.eq('Q-SWITCHED-ON', pg_temp.take() || ' ' || pg_temp.waits('cyd'), '0 0 1 0');

  -- What is about one person goes before a notice to everyone, new or tried before.
  DELETE FROM public.loyalty_messages;
  PERFORM pg_temp.write('dee', 'closing', 'c' || i) FROM generate_series(1, 4) i; UPDATE public.loyalty_messages SET send_after = now() - interval '1 hour';
  PERFORM pg_temp.take(1); UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now() - interval '2 hours';
  PERFORM pg_temp.write('dee', 'stamp_added', 's1'); PERFORM pg_temp.take(1); UPDATE public.notification_outbox SET status = 'retry_wait', next_attempt_at = now() WHERE category_key = 'loyalty_stamp_added'; PERFORM pg_temp.write('dee', 'stamp_added', 's2');
  SELECT string_agg(y.value->>'category_key' || ' ' || (y.value->>'attempts'), ', ' ORDER BY y.value->>'category_key' DESC) INTO v_got FROM jsonb_array_elements(public.loyalty_messages_queue(3)->'rows') y;
  PERFORM pg_temp.eq('Q-FIRST', v_got || ', ' || pg_temp.take(), 'loyalty_stamp_added 0, loyalty_stamp_added 0, loyalty_closing 0, 3');

  -- At most 150 in a minute, whoever asks.
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages; PERFORM pg_temp.write('dee', 'closing', 'c' || i) FROM generate_series(1, 170) i;
  v_got := pg_temp.take(100) || ', ' || pg_temp.take(100) || ', ' || pg_temp.take(100); UPDATE public.notification_outbox SET claimed_at = claimed_at - interval '61 seconds';
  PERFORM pg_temp.eq('Q-PACE', v_got || ', ' || pg_temp.take(100), '100 more, 50 more, 0 more, 20');

  -- The whole of loyalty off: nothing goes but that a host has left.
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages;
  PERFORM pg_temp.write('eve', 'stamp_added', 'one'); PERFORM pg_temp.write('eve', 'host_left', 'one'); UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled';
  v_got := pg_temp.take(); PERFORM pg_temp.eq('Q-OFF', v_got || ' ' || (SELECT string_agg(category_key, ' ') FROM public.notification_outbox), '1 loyalty_host_left');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';
  PERFORM pg_temp.ok('Q-WHO only the server may call either', NOT has_function_privilege('authenticated', 'public.loyalty_messages_queue(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_messages_queue(integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.loyalty_messages_watch()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_messages_watch()', 'EXECUTE') AND has_function_privilege('service_role', 'public.loyalty_messages_queue(integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.loyalty_message_check(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.loyalty_message_now(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.loyalty_closing_lines(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.loyalty_closing_lines(uuid,uuid)', 'EXECUTE'));

  -- ── R: asked again just before it goes ───────────────────────────────────────
  v := pg_temp.write('ada', 'stamp_added', pg_temp.card('q') || ':' || (SELECT max(x.host_day) FROM public.loyalty_visits x WHERE x.holder_id = pg_temp.holder('q', 'ada'))); w := pg_temp.write('ada', 'host_left', 'r');
  PERFORM pg_temp.eq('R-YES', pg_temp.may(v, 'ada'), 'yes');
  PERFORM pg_temp.eq('R-WHO not to anyone it wasn’t written to', concat_ws(' ', pg_temp.may(v, 'ben'), pg_temp.said(public.loyalty_message_check(v, NULL)), pg_temp.said(public.loyalty_message_check(gen_random_uuid(), pg_temp.u('ada')))), 'no no no');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('ada'), pg_temp.u('q_owner'));
  v_got := pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'); DELETE FROM public.blocked_users WHERE blocker_id = pg_temp.u('ada');
  INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES (pg_temp.u('q_owner'), pg_temp.u('ada'));
  v_got := v_got || ', ' || pg_temp.may(v, 'ada') || ' ' || pg_temp.may(w, 'ada'); DELETE FROM public.blocked_users WHERE blocked_id = pg_temp.u('ada');
  PERFORM pg_temp.eq('R-BLOCK either way, whatever the message', v_got || ', ' || pg_temp.may(v, 'ada'), 'no no, no no, yes');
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
  -- The host's own: owner and admins, while they are.
  PERFORM pg_temp.person('adm'); INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) VALUES (pg_temp.u('q'), pg_temp.u('adm'), 'brand_admin', now(), now());
  INSERT INTO public.loyalty_requests(account_id, card_id, visit_on) VALUES (pg_temp.u('ada'), pg_temp.card('q'), current_date - 20); PERFORM public.loyalty_say_host(pg_temp.card('q'), 'question', 'r', 'A guest has a question', 'Hi');
  SELECT string_agg(pg_temp.said(public.loyalty_message_check(id, account_id)), ' ') INTO v_got FROM public.loyalty_messages WHERE kind = 'question';
  UPDATE public.brand_team_members SET removed_at = now() WHERE user_id = pg_temp.u('adm');
  PERFORM pg_temp.eq('R-SEAT', v_got || ', ' || (SELECT string_agg(pg_temp.said(public.loyalty_message_check(id, account_id)), ' ' ORDER BY account_id = pg_temp.u('adm')) FROM public.loyalty_messages WHERE kind = 'question'), 'yes yes, yes no');
  PERFORM public.loyalty_messages_queue();
  PERFORM pg_temp.ok('R-SEAT its page is the loyalty page in Host', (SELECT bool_and(payload->>'deep_link' = 'mingla-business://brand/' || pg_temp.u('q') || '/loyalty') AND count(*) = 2 FROM public.notification_outbox WHERE category_key = 'business.loyalty_question'));

  -- ── P: what the person chose wins ────────────────────────────────────────────
  v_got := '';
  FOREACH x IN ARRAY ARRAY['on','updates push off','updates email off','app push off','tips off','kind off','marketing stopped','all stopped','untouched','no row','emails off','marketing emails off','unsubscribed'] LOOP
    DELETE FROM public.notification_channel_prefs WHERE user_id = pg_temp.u('cyd'); DELETE FROM public.notification_preferences WHERE user_id = pg_temp.u('cyd'); DELETE FROM public.channel_suppressions WHERE user_id = pg_temp.u('cyd'); DELETE FROM public.marketing_unsubscribes WHERE contact_email = 'cyd@example.test';
    IF x = 'untouched' THEN INSERT INTO public.notification_preferences(user_id) VALUES (pg_temp.u('cyd'));
    ELSIF x <> 'no row' THEN INSERT INTO public.notification_preferences(user_id, push_enabled, email_enabled, marketing) VALUES (pg_temp.u('cyd'), x <> 'app push off', x <> 'emails off', x <> 'tips off'); END IF;
    IF x = 'unsubscribed' THEN INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES ('cyd@example.test', 'email', 'global'); END IF;
    IF x = 'marketing emails off' THEN INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES (pg_temp.u('cyd'), 'marketing', 'email', false); END IF;
    IF x IN ('updates push off','updates email off','kind off') THEN INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES (pg_temp.u('cyd'), CASE x WHEN 'kind off' THEN 'loyalty_stamp_added' ELSE 'loyalty_updates' END, CASE x WHEN 'updates email off' THEN 'email' ELSE 'push' END, false); END IF;
    IF x LIKE '%stopped' THEN INSERT INTO public.channel_suppressions(channel, scope, user_id, reason) VALUES ('email', split_part(x, ' ', 1), pg_temp.u('cyd'), 'unsubscribe'); END IF;
    v_got := v_got || x || ':' || (SELECT string_agg(CASE WHEN public.can_send(pg_temp.u('cyd'), c.k, c.ch, CASE c.ch WHEN 'email' THEN 'Cyd@Example.test' END) THEN ' ' || CASE WHEN c.k LIKE '%ending' THEN 'promo ' ELSE '' END || c.ch ELSE '' END, '' ORDER BY c.k DESC, c.ch DESC)
      FROM (SELECT k, ch FROM unnest(ARRAY['loyalty_stamp_added','loyalty_reward_ending']) k, unnest(ARRAY['push','email']) ch) c) || '; ';
  END LOOP;
  PERFORM pg_temp.eq('P-SWITCHES', v_got, 'on: push email promo push promo email; updates push off: email promo email; updates email off: push promo push; app push off: email promo email; '
    || 'tips off: push email; kind off: email promo push promo email; marketing stopped: push email promo push; all stopped: push promo push; untouched: push email; no row: push email promo push; '
    || 'emails off: push email promo push; marketing emails off: push email promo push; unsubscribed: push email promo push; ');
  DELETE FROM public.marketing_unsubscribes WHERE contact_email = 'cyd@example.test';
  PERFORM pg_temp.eq('P-PROMO-WHY', public.issue_3720_notification_denial_reason(pg_temp.u('dee'), 'loyalty_reward_ending', 'email', 'dee@example.test'), 'preference_off');
  INSERT INTO public.channel_suppressions(channel, scope, user_id, reason) VALUES ('email', 'all', pg_temp.u('cyd'), 'unsubscribe');
  INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES (pg_temp.u('cyd'), 'loyalty_updates', 'push', false) ON CONFLICT DO NOTHING;
  PERFORM pg_temp.eq('P-WHY', concat_ws(' ', public.issue_3720_notification_denial_reason(pg_temp.u('cyd'), 'loyalty_stamp_added', 'push', NULL), public.issue_3720_notification_denial_reason(pg_temp.u('cyd'), 'loyalty_stamp_added', 'email', NULL)), 'preference_off legal_suppression');
  PERFORM pg_temp.ok('P-OTHERS switching loyalty off leaves every other kind alone', public.can_send(pg_temp.u('cyd'), 'mingla_updates', 'push', NULL));
END $t$;

-- ── T: only what is still so, in today's words ──────────────────────────────
DO $t$
DECLARE v uuid; w uuid; v_got text; v_was text; x text; v_day date := current_date;
BEGIN
  DELETE FROM public.notification_outbox; DELETE FROM public.loyalty_messages; DELETE FROM public.notifications;
  PERFORM pg_temp.brand('t'); PERFORM pg_temp.live('t', pg_temp.draft('visits', 5)); PERFORM pg_temp.person(p) FROM unnest(ARRAY['t1','t2','t3','t4','t5']) p;
  PERFORM pg_temp.stamps('t', p, 5, 10) FROM unnest(ARRAY['t1','t2']) p; PERFORM pg_temp.stamps('t', p, 2, 10) FROM unnest(ARRAY['t3','t4']) p; v := pg_temp.reward('t', 't1');

  -- A reward that is ready: until it is used, taken back or over, and with the day it has now.
  v_got := (pg_temp.now_says('t1', 'reward_ready') = pg_temp.told('t1', 'reward_ready'))::text;
  FOREACH x IN ARRAY ARRAY['used','taken_back','released','expired'] LOOP UPDATE public.loyalty_rewards SET state = x, used_at = CASE WHEN x = 'used' THEN now() END WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t1', 'reward_ready'); END LOOP;
  UPDATE public.loyalty_rewards SET state = 'ready', used_at = NULL, expires_at = pg_temp.t(-3, '23:59:59') WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t1', 'reward_ready');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(40, '23:59:59') WHERE id = v;
  PERFORM pg_temp.eq('T-READY', v_got || ' ' || (pg_temp.now_says('t1', 'reward_ready') = 'Ready to use: a free cocktail, until ' || public.loyalty_day_words(v_day + 40) || '.'), 'true no no no no no true');

  -- One that ends soon: the days left on the day it goes, never after, and not while the dates stand still.
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(3, '23:59:59') WHERE id = v; PERFORM pg_temp.care(5); v_got := pg_temp.told('t1', 'reward_ending');
  FOR i IN REVERSE 2 .. -1 LOOP UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(i, '23:59:59') WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t1', 'reward_ending'); END LOOP;
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(33, '23:59:59') WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t1', 'reward_ending'); UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(2, '23:59:59') WHERE id = v;
  PERFORM public.loyalty_stop_clock(pg_temp.card('t')); v_got := v_got || ', paused ' || pg_temp.now_says('t1', 'reward_ending'); v_was := pg_temp.now_says('t4', 'paused'); PERFORM public.loyalty_start_clock(pg_temp.card('t'));
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(2, '23:59:59') WHERE id = v; v_got := v_got || ', back ' || pg_temp.now_says('t1', 'reward_ending'); UPDATE public.loyalty_rewards SET state = 'held', held_until = now() + interval '5 minutes' WHERE id = v;
  PERFORM pg_temp.eq('T-ENDING', v_got || ', held ' || pg_temp.now_says('t1', 'reward_ending'), 'Ends in 3 days: a free cocktail. Ends in 2 days: a free cocktail. Ends in 1 day: a free cocktail. Ends today: a free cocktail. no no, paused no, back Ends in 2 days: a free cocktail., held no');
  PERFORM pg_temp.eq('T-PAUSED', v_was || ' Then: ' || pg_temp.now_says('t4', 'paused'), 'Lantern Room is paused for now. You keep everything, and no dates run out until it’s back. Then: no');

  -- A stamp: what the card says now, and nothing once the visit is taken off.
  PERFORM pg_temp.as_a('t_owner', format('public.loyalty_entry_by_hand(%L, ''add'', %L, ''Was here'')', pg_temp.holder('t', 't3'), v_day - 2)); v_got := pg_temp.now_says('t3', 'stamp_added');
  PERFORM pg_temp.stamps('t', 't3', 1, 1); v_got := v_got || ' / ' || pg_temp.now_says('t3', 'stamp_added'); UPDATE public.loyalty_messages SET sent_at = now();
  PERFORM pg_temp.as_a('t_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong person'')', pg_temp.holder('t', 't3'), v_day - 2));
  PERFORM pg_temp.eq('T-STAMP', v_got || ' / ' || pg_temp.now_says('t3', 'stamp_added'), 'That’s 3 of 5 at Lantern Room. Two more for a free cocktail. / That’s 4 of 5 at Lantern Room. One more for a free cocktail. / no');
  PERFORM pg_temp.live('t', pg_temp.draft('points', NULL, 500)); PERFORM pg_temp.event('tn', 't'); PERFORM pg_temp.buy('to', 'tn', 't5'); PERFORM pg_temp.come('to1'); PERFORM pg_temp.work(); v_got := pg_temp.now_says('t5', 'stamp_added') = pg_temp.told('t5', 'stamp_added'); UPDATE public.loyalty_messages SET sent_at = now();
  PERFORM pg_temp.uncome('to1'); PERFORM pg_temp.work();
  PERFORM pg_temp.eq('T-CHECK-IN undone', v_got || ' ' || pg_temp.now_says('t5', 'stamp_added'), 'true no');

  -- An answer about a missing stamp: while it is still the answer.
  PERFORM pg_temp.as_a('t4', format('public.loyalty_request(''ask'', %L, %L)', pg_temp.card('t'), v_day - 3)); v_got := pg_temp.now_says('t_owner', 'question');
  v := (SELECT id FROM public.loyalty_requests WHERE account_id = pg_temp.u('t4'));
  PERFORM pg_temp.as_a('t_owner', format('public.loyalty_request(''answer'', p_request_id => %L, p_answer => ''not_found'')', v)); v_got := v_got || ' ' || pg_temp.now_says('t_owner', 'question');
  PERFORM pg_temp.eq('T-QUESTION', v_got, 'Someone thinks a stamp is missing from their loyalty card. no');
  v_got := pg_temp.now_says('t4', 'request_answered');
  PERFORM pg_temp.stamps('t', 't4', 1, 3); v_got := v_got || ' ' || pg_temp.now_says('t4', 'request_answered'); UPDATE public.loyalty_requests SET answer = 'added' WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t4', 'request_answered');
  PERFORM pg_temp.as_a('t_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong person'')', pg_temp.holder('t', 't4'), v_day - 3));
  PERFORM pg_temp.eq('T-ANSWER', v_got || ' ' || pg_temp.now_says('t4', 'request_answered'), 'Lantern Room couldn’t find that visit. no Added. That’s 3 of 5. no');

  -- A change for the worse, until it is taken back or has happened.
  PERFORM pg_temp.brand('z'); PERFORM pg_temp.live('z', pg_temp.draft('points', NULL, 280)); PERFORM pg_temp.event('zn', 'z'); PERFORM pg_temp.buy('zo', 'zn', 't4'); PERFORM pg_temp.come('zo1'); PERFORM pg_temp.work();
  PERFORM pg_temp.save('z', pg_temp.draft('points', NULL, 320)); v := (SELECT id FROM public.loyalty_program_versions WHERE program_id = pg_temp.prog('z', 'points') AND status = 'waiting');
  v_got := pg_temp.now_says('t4', 'deal_worse') = pg_temp.told('t4', 'deal_worse') AND pg_temp.told('t4', 'deal_worse') LIKE '%will cost 320 points. Until then, 280.';
  SET LOCAL session_replication_role = replica; UPDATE public.loyalty_program_versions SET starts_at = now() - interval '1 second' WHERE id = v; v_got := v_got || ' ' || pg_temp.now_says('t4', 'deal_worse'); UPDATE public.loyalty_program_versions SET starts_at = now() + interval '90 days' WHERE id = v; SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.save('z', pg_temp.draft('points', NULL, 250));
  PERFORM pg_temp.eq('T-WORSE', v_got || ' ' || (SELECT string_agg(COALESCE(public.loyalty_message_check(m.id, m.account_id)->>'body', 'no'), ',') FROM public.loyalty_messages m WHERE m.account_id = pg_temp.u('t4') AND m.kind = 'deal_worse'), 'true no no');

  -- A program that ends: what they still need today, until it is called off. And "Good news" only to who heard it.
  DELETE FROM public.notifications; PERFORM pg_temp.stage('t', 'visits', 'close'); v_got := (pg_temp.now_says('t4', 'closing') = pg_temp.told('t4', 'closing')) || ' ' || (pg_temp.told('t4', 'closing') LIKE '%You need 3 more visits.');
  PERFORM pg_temp.stamps('t', 't4', 1, 1); v_got := v_got || ' ' || (pg_temp.now_says('t4', 'closing') LIKE '%You need 2 more visits.');
  UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t(-1, '23:59:59') WHERE id = pg_temp.prog('t', 'visits'); v_got := concat_ws(' ', v_got, pg_temp.now_says('t4', 'closing'), pg_temp.now_says('t2', 'closing')); UPDATE public.loyalty_programs SET last_earn_at = pg_temp.t(60, '23:59:59') WHERE id = pg_temp.prog('t', 'visits');
  v_got := v_got || ' ' || (pg_temp.now_says('t2', 'closing') <> 'no'); UPDATE public.loyalty_programs SET closing_at = closing_at - interval '3 days' WHERE id = pg_temp.prog('t', 'visits'); v_got := v_got || ' ' || pg_temp.now_says('t2', 'closing'); UPDATE public.loyalty_programs SET closing_at = closing_at + interval '3 days' WHERE id = pg_temp.prog('t', 'visits');
  INSERT INTO public.notifications(user_id, type, title, body, idempotency_key) SELECT account_id, 'loyalty_closing', 'x', 'x', 'loyalty:' || id FROM public.loyalty_messages WHERE account_id = pg_temp.u('t4') AND kind = 'closing';
  PERFORM pg_temp.stage('t', 'visits', 'cancel_close'); v_got := concat_ws(' ', v_got, pg_temp.now_says('t4', 'closing'), pg_temp.now_says('t4', 'closing_cancelled'), pg_temp.now_says('t3', 'closing_cancelled')); PERFORM pg_temp.stage('t', 'visits', 'close');
  PERFORM pg_temp.eq('T-CLOSING', v_got || ' ' || pg_temp.now_says('t4', 'closing_cancelled'), 'true true true no no true no no Lantern Room’s visits program is carrying on after all. no no');

  -- Nothing for a year: until they come.
  PERFORM pg_temp.brand('y'); PERFORM pg_temp.live('y', pg_temp.draft('visits', 5)); PERFORM pg_temp.stamps('y', 't4', 1, 3); PERFORM pg_temp.later('y', interval '340 days'); PERFORM pg_temp.care(5); v_got := pg_temp.now_says('t4', 'quiet_warning') = pg_temp.told('t4', 'quiet_warning');
  PERFORM pg_temp.stamps('y', 't4', 1, 1); PERFORM pg_temp.eq('T-QUIET', v_got || ' ' || pg_temp.now_says('t4', 'quiet_warning'), 'true no');

  -- The host's own.
  PERFORM pg_temp.stamps('y', 't1', 5, 10); PERFORM pg_temp.care(5); v_got := pg_temp.now_says('y_owner', 'owed_nothing_on');
  PERFORM pg_temp.stamps('y', 't2', 5, 10); v_got := v_got || ' ' || pg_temp.now_says('y_owner', 'owed_nothing_on'); PERFORM pg_temp.event('yn', 'y', interval '-3 days');
  PERFORM pg_temp.eq('T-OWED', v_got || ' ' || pg_temp.now_says('y_owner', 'owed_nothing_on'), 'You owe 1 reward, but you have nothing on in the next 30 days. Add an event so people can use them. You owe 2 rewards, but you have nothing on in the next 30 days. Add an event so people can use them. no');
  PERFORM public.loyalty_say_host(pg_temp.card('y'), 'stopped_for_refusals', 'y', 'New people are paused', 'Contact Mingla.'); v_got := pg_temp.now_says('y_owner', 'stopped_for_refusals');
  UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'refusals' WHERE id = pg_temp.prog('y', 'visits'); v_got := v_got || ' ' || pg_temp.now_says('y_owner', 'stopped_for_refusals'); UPDATE public.loyalty_programs SET stage = 'live', stopped_by = NULL WHERE id = pg_temp.prog('y', 'visits');
  PERFORM public.loyalty_close_for_delete(pg_temp.u('y')); v_got := v_got || ' ' || (pg_temp.now_says('y_owner', 'brand_delete_waits') = pg_temp.told('y_owner', 'brand_delete_waits')); PERFORM pg_temp.stage('y', 'visits', 'cancel_close');
  PERFORM pg_temp.eq('T-HOST', v_got || ' ' || pg_temp.now_says('y_owner', 'brand_delete_waits'), 'no Contact Mingla. true no');

  -- A brand taken off the list: its messages go for as long as its guests see the card, and no longer.
  PERFORM pg_temp.brand('o'); PERFORM pg_temp.live('o', pg_temp.draft('visits', 5)); PERFORM pg_temp.person('t6'); PERFORM pg_temp.stamps('o', 't6', 5, 10); DELETE FROM public.program_brand_rollouts WHERE brand_id = pg_temp.u('o');
  v_got := jsonb_array_length(pg_temp.as_a('t6', 'public.my_loyalty_cards()')->'cards') || ' ' || (pg_temp.now_says('t6', 'reward_ready') <> 'no'); PERFORM pg_temp.care(5);
  v_got := v_got || ', ' || (SELECT stage FROM public.loyalty_programs WHERE id = pg_temp.prog('o', 'visits')) || ' ' || jsonb_array_length(pg_temp.as_a('t6', 'public.my_loyalty_cards()')->'cards') || ' ' || (pg_temp.now_says('t6', 'reward_ready') <> 'no') || ' ' || (pg_temp.now_says('t6', 'closing') <> 'no');
  UPDATE public.loyalty_programs SET stage = 'closed' WHERE id = pg_temp.prog('o', 'visits'); v_got := v_got || ', closed ' || jsonb_array_length(pg_temp.as_a('t6', 'public.my_loyalty_cards()')->'cards') || ' ' || (pg_temp.now_says('t6', 'reward_ready') <> 'no');
  UPDATE public.loyalty_rewards SET state = 'used', used_at = now() WHERE id = pg_temp.reward('o', 't6');
  PERFORM pg_temp.eq('T-ROLLOUT', v_got || ', used ' || jsonb_array_length(pg_temp.as_a('t6', 'public.my_loyalty_cards()')->'cards') || ' ' || pg_temp.now_says('t6', 'reward_ready'), '1 true, closing 1 true true, closed 1 true, used 0 no');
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
  -- Past midnight, at that night's event, it can still be used, but nothing "ends in" any more.
  UPDATE public.event_dates SET start_at = pg_temp.t(-1, '22:00'), end_at = now() + interval '2 hours' WHERE id = pg_temp.u('mn:date'); UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(-1, '23:59:59') WHERE id = r;
  PERFORM public.loyalty_say(pg_temp.u('hal'), pg_temp.card('m'), 'reward_ending', r::text, 'Your reward ends soon', 'Ends today: a free cocktail.', 'x', ARRAY['push'], jsonb_build_object('rewardId', r), true);
  PERFORM pg_temp.eq('M-ENDED', (SELECT u.state FROM public.loyalty_use_now(r) u) || ' ' || pg_temp.now_says('hal', 'reward_ending'), 'ready no');
  UPDATE public.loyalty_rewards SET expires_at = pg_temp.t(0, '23:59:59') WHERE id = r; UPDATE public.event_dates SET start_at = pg_temp.t(0, '22:00'), end_at = pg_temp.t(1, '04:00') WHERE id = pg_temp.u('mn:date');
  PERFORM pg_temp.eq('M-CARD the list says so too', pg_temp.as_a('hal', 'public.my_loyalty_cards()')->'cards'->0->>'line', 'You can use it from ' || public.loyalty_day_words(v_today + 1));
END $t$;

-- ── W: a paused host ────────────────────────────────────────────────────────
DO $t$
DECLARE v_got text := ''; v_who text := ''; x text; r jsonb; v_day integer := 3;
BEGIN
  PERFORM pg_temp.brand('w'); PERFORM pg_temp.live('w', pg_temp.draft('visits', 6)); PERFORM pg_temp.person('jan'); PERFORM pg_temp.stamps('w', 'jan', 4, 3); PERFORM pg_temp.event('wn', 'w'); PERFORM pg_temp.person('kit'); PERFORM pg_temp.buy('wk', 'wn', 'kit');
  FOREACH x IN ARRAY ARRAY['running','paused','resumed'] LOOP
    IF x = 'paused' THEN PERFORM public.loyalty_stop_clock(pg_temp.card('w')); ELSIF x = 'resumed' THEN PERFORM public.loyalty_start_clock(pg_temp.card('w')); END IF;
    r := pg_temp.as_a('w_owner', format('public.loyalty_entry_by_hand(%L, ''remove'', %L, ''Wrong person'')', pg_temp.holder('w', 'jan'), current_date - v_day));
    v_got := v_got || format('%s: %s has %s, who came %s; ', x, COALESCE(r->>'code', r->>'ok', r::text), pg_temp.has('w', 'jan'), pg_temp.as_a('w_owner', format('public.loyalty_attendance(%L)', pg_temp.u('wn')))->'attendance'->>'paused'); v_day := v_day + 1;
    SELECT v_who || format('%s %s %s; ', x, g->>'canStamp', COALESCE(g->>'whyNot', 'nothing')) INTO v_who FROM jsonb_array_elements(pg_temp.as_a('w_owner', format('public.loyalty_attendance(%L)', pg_temp.u('wn')))->'attendance'->'guests') g;
  END LOOP;
  PERFORM pg_temp.eq('W-PAUSED', v_got, 'running: true has 3, who came false; paused: clock_stopped has 3, who came true; resumed: true has 2, who came false; ');
  -- The answer Who came is built on: during a pause nobody can be ticked, and nobody's visit counts.
  PERFORM pg_temp.eq('W-PAUSED-WHO', v_who, 'running true nothing; paused false does_not_count; resumed true nothing; ');
END $t$;
ROLLBACK;
