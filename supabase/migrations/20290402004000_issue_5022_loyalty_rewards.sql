-- Issue #5022: loyalty cards, step 2. Part 5: the head start, using a reward
-- and handing it over at the door.
--
-- I-5022-LOYALTY-USED-ONCE (declared in programs test): every change to a reward happens while the guest's card row is held, so of two people giving it at once one works and the other is told it is already used
-- I-5022-LOYALTY-HEAD-START-ONCE (declared in programs test): a head start is given once per person per card, ever, by scrambled fingerprint, which outlives the account

BEGIN;

-- ── Head start ──────────────────────────────────────────────────────────────
-- A keyed scramble of everything that proves who someone is. The key is the
-- row in loyalty_keys, which no role can read.
CREATE FUNCTION public.loyalty_fingerprints(p_account_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT array_agg(DISTINCT encode(extensions.hmac(convert_to(x.words, 'UTF8'), k.fingerprint_key, 'sha256'), 'hex'))
    FROM public.loyalty_keys k, (
      SELECT 'account:' || p_account_id AS words
      UNION SELECT i.kind || ':' || lower(btrim(i.value)) FROM public.verified_account_identifiers(p_account_id) i
      UNION SELECT 'email:' || lower(btrim(u.email)) FROM auth.users u WHERE u.id = p_account_id AND btrim(COALESCE(u.email, '')) <> '') x
$fn$;

-- Every night from the six months before the card's first program went live that
-- has not counted yet, with whose it was.
CREATE FUNCTION public.loyalty_past_checkins(p_card_id uuid) RETURNS TABLE(account_id uuid, kind text, subject_id uuid, at timestamptz, event_id uuid, event_date_id uuid, booked_start_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH c AS (SELECT k.id, k.brand_id, COALESCE((SELECT min(g.started_at) FROM public.loyalty_programs g WHERE g.card_id = k.id), now()) AS until
               FROM public.loyalty_cards k WHERE k.id = p_card_id),
  came AS (
    SELECT COALESCE(CASE WHEN t.transfer_state = 'claimed' THEN t.holder_user_id ELSE o.buyer_user_id END,
             CASE WHEN o.source = 'door_sale' OR o.door_payment_method IS NOT NULL THEN public.biz_resolve_verified_user(o.buyer_email, COALESCE(o.buyer_phone_e164, o.buyer_phone)) END) AS account_id,
           'ticket' AS kind, t.id AS subject_id, t.used_at AS at, e.id AS event_id, o.event_date_id, o.booked_start_at
      FROM c JOIN public.events e ON e.brand_id = c.brand_id AND e.event_type <> 'trip'
      JOIN public.tickets t ON t.event_id = e.id AND t.used_at >= now() - interval '6 months' AND t.used_at < c.until JOIN public.orders o ON o.id = t.order_id
    UNION ALL
    SELECT r.user_id, 'rsvp', r.id, r.checked_in_at, e.id, NULL, NULL FROM c JOIN public.events e ON e.brand_id = c.brand_id
      JOIN public.event_rsvps r ON r.event_id = e.id AND r.checked_in_at >= now() - interval '6 months' AND r.checked_in_at < c.until
    UNION ALL
    SELECT x.matched_user_id, 'rsvp_guest', x.id, x.checked_in_at, e.id, NULL, NULL FROM c JOIN public.events e ON e.brand_id = c.brand_id JOIN public.event_rsvps r ON r.event_id = e.id
      JOIN public.event_rsvp_guests x ON x.rsvp_id = r.id AND x.claimed_at IS NOT NULL AND x.checked_in_at >= now() - interval '6 months' AND x.checked_in_at < c.until)
  SELECT * FROM came WHERE came.account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_programs g JOIN public.loyalty_counted k ON k.program_id = g.id AND k.kind = came.kind AND k.subject_id = came.subject_id WHERE g.card_id = p_card_id)
$fn$;

-- Who can still get a head start, with the last day they came.
CREATE FUNCTION public.loyalty_past_guests(p_card_id uuid, p_limit integer DEFAULT NULL) RETURNS TABLE(account_id uuid, came_at timestamptz, host_day date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_brand uuid; l record; v_n integer := 0;
BEGIN
  SELECT brand_id INTO v_brand FROM public.loyalty_cards WHERE id = p_card_id;
  FOR l IN SELECT DISTINCT ON (p.account_id) p.* FROM public.loyalty_past_checkins(p_card_id) p
            WHERE (SELECT h.head_start_on FROM (SELECT y.card_id, y.head_start_on FROM public.loyalty_holders y WHERE y.account_id = p.account_id OFFSET 0) h WHERE h.card_id = p_card_id) IS NULL ORDER BY p.account_id, p.at DESC LOOP
    CONTINUE WHEN NOT public.loyalty_may_earn(v_brand, l.event_id, l.account_id)
      OR EXISTS (SELECT 1 FROM public.loyalty_head_starts s WHERE s.card_id = p_card_id AND s.fingerprint = ANY (public.loyalty_fingerprints(l.account_id)));
    account_id := l.account_id; came_at := l.at; host_day := public.loyalty_host_day(l.event_id, l.event_date_id, l.booked_start_at, l.at);
    RETURN NEXT;
    v_n := v_n + 1;
    EXIT WHEN v_n = p_limit;
  END LOOP;
END $fn$;

CREATE FUNCTION public.loyalty_head_start_people(p_card_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$ SELECT count(*)::integer FROM public.loyalty_past_guests(p_card_id) $fn$;

-- One visit's worth on every live program: a stamp, and the points a usual
-- visit earns. Dated the day they last came, so it can't clash with today.
-- Every night it stands for is marked as counted.
CREATE FUNCTION public.loyalty_give_head_start(p_card_id uuid, p_limit integer DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE p record; g record; h public.loyalty_holders%ROWTYPE; v_visit uuid; v_points bigint; v_people uuid[] := '{}';
BEGIN
  FOR p IN SELECT * FROM public.loyalty_past_guests(p_card_id, p_limit) LOOP
    -- Two accounts of one person: the first in this batch has already had it.
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.loyalty_head_starts s WHERE s.card_id = p_card_id AND s.fingerprint = ANY (public.loyalty_fingerprints(p.account_id)));
    INSERT INTO public.loyalty_head_starts(card_id, fingerprint) SELECT p_card_id, unnest(public.loyalty_fingerprints(p.account_id));
    h := public.loyalty_hold_card(p_card_id, p.account_id);
    UPDATE public.loyalty_holders SET head_start_on = current_date WHERE id = h.id;
    FOR g IN SELECT x.id, x.kind, x.step_minor, v.rewards, v.usual_spend_minor FROM public.loyalty_programs x
        JOIN public.loyalty_program_versions v ON v.id = public.loyalty_version_now(x.id) WHERE x.card_id = p_card_id AND x.stage = 'live' LOOP
      v_visit := public.loyalty_open_visit(h.id, g.id, p.host_day);
      v_points := CASE WHEN g.kind = 'points' THEN LEAST(public.loyalty_high_price(g.rewards),
        GREATEST(1, public.loyalty_low_price(g.rewards) / 10, g.usual_spend_minor / g.step_minor)) ELSE 0 END;
      INSERT INTO public.loyalty_sources(visit_id, program_id, kind, subject_id, checked_in_at, earned, taken_back)
      VALUES (v_visit, g.id, 'head_start', p.account_id, p.came_at, v_points, v_points) ON CONFLICT (program_id, kind, subject_id) DO NOTHING;
      PERFORM public.loyalty_settle_visit(v_visit);
    END LOOP;
    PERFORM public.loyalty_visit_dates(h.id);
    v_people := v_people || p.account_id;
  END LOOP;
  INSERT INTO public.loyalty_counted(program_id, kind, subject_id)
  SELECT x.id, k.kind, k.subject_id FROM public.loyalty_past_checkins(p_card_id) k CROSS JOIN public.loyalty_programs x
   WHERE k.account_id = ANY (v_people) AND x.card_id = p_card_id AND x.stage = 'live' ON CONFLICT DO NOTHING;
  RETURN cardinality(v_people);
END $fn$;

-- The 15-minute job gives what a host asked for, 25 people to a call, until
-- "more" is false. Run it as often as you like: nobody gets a second one.
CREATE FUNCTION public.loyalty_head_starts() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2s' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_n integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag_key = 'loyalty_enabled' AND f.is_enabled) THEN RETURN jsonb_build_object('ok', true, 'given', 0, 'more', false); END IF;
  -- One whose programs are only stopped for now keeps its place without holding up the others.
  SELECT * INTO c FROM public.loyalty_cards k WHERE k.head_start_asked_at IS NOT NULL AND k.head_start_done_at IS NULL AND k.clock_stopped_since IS NULL
     AND (EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.card_id = k.id AND g.stage = 'live')
       OR NOT EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.card_id = k.id AND g.stage = 'stopped'))
   ORDER BY k.head_start_asked_at, k.id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true, 'given', 0, 'more', false); END IF;
  PERFORM public.loyalty_lock_card(c.id);
  -- Closed, or switched off, since it was asked for: the rest is not given.
  IF public.loyalty_on(c.brand_id) AND c.host_left_at IS NULL AND EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.card_id = c.id AND g.stage = 'live') THEN
    v_n := public.loyalty_give_head_start(c.id, 25);
  END IF;
  UPDATE public.loyalty_cards SET head_start_given = head_start_given + v_n, head_start_done_at = CASE WHEN v_n < 25 THEN now() END WHERE id = c.id;
  RETURN jsonb_build_object('ok', true, 'given', v_n, 'more', true);
END $fn$;

-- ── Holds ───────────────────────────────────────────────────────────────────
-- What a guest can spend: points held for a reward are set aside.
CREATE FUNCTION public.loyalty_can_spend(p_balance_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT GREATEST(0, b.amount - COALESCE((SELECT sum(r.points_price) FROM public.loyalty_rewards r
           WHERE r.balance_id = b.id AND r.state = 'held' AND r.held_until > now()), 0))::bigint FROM public.loyalty_balances b WHERE b.id = p_balance_id
$fn$;

-- What is set aside for a reward waiting to be handed over: its price. Only
-- points can be: stamps leave the count when they fill a reward, so 0 for those.
CREATE FUNCTION public.loyalty_on_hold(p_balance_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE((SELECT sum(r.points_price) FROM public.loyalty_rewards r WHERE r.balance_id = p_balance_id AND r.state = 'held' AND r.held_until > now()), 0)::bigint
$fn$;

-- Three different people refused in 30 days stops new people joining. A
-- refusal is "can't give it now", a hold that ran out while they were there,
-- or "I didn't get it".
CREATE FUNCTION public.loyalty_check_refusals(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_people integer;
BEGIN
  SELECT * INTO c FROM public.loyalty_cards WHERE id = p_card_id;
  SELECT count(DISTINCT (SELECT r.holder_id FROM public.loyalty_rewards r WHERE r.id = e.reward_id)) INTO v_people FROM public.loyalty_reward_events e
   WHERE e.card_id = c.id AND e.created_at > GREATEST(now() - interval '30 days', c.refusals_from)
     AND (e.kind IN ('refused','missing') OR e.kind = 'lapsed' AND e.event_id IS NOT NULL);
  IF v_people < 3 THEN RETURN; END IF;
  -- Whoever calls this holds a guest, so it never waits for a program. If one
  -- is busy, the 15-minute round (loyalty_care_card) does it instead.
  SELECT count(*) INTO v_people FROM public.loyalty_programs WHERE card_id = c.id AND stage = 'live';
  IF v_people = 0 OR v_people > (SELECT count(*) FROM (SELECT 1 FROM public.loyalty_programs WHERE card_id = c.id AND stage = 'live' ORDER BY id FOR NO KEY UPDATE SKIP LOCKED) x) THEN RETURN; END IF;
  UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'refusals', new_people_until = now(), lock_version = lock_version + 1, updated_at = now()
   WHERE card_id = c.id AND stage = 'live';
  IF FOUND THEN
    PERFORM public.loyalty_alert('refusals', c.id::text || ':' || current_date, c.brand_id, jsonb_build_object('programs', v_people));
    PERFORM public.loyalty_say_host(c.id, 'stopped_for_refusals', c.id::text || ':' || current_date, 'New people are paused',
      'Three guests didn’t get their reward in the last 30 days, so nobody new can join your loyalty card. Contact Mingla to start again.');
  END IF;
END $fn$;

-- Frees any hold that has run out. The guest never waits for this: every call
-- that looks at rewards does it first.
CREATE FUNCTION public.loyalty_free_holds(p_holder_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE r record; v_card uuid;
BEGIN
  FOR r IN UPDATE public.loyalty_rewards SET held_until = NULL, held_event_id = NULL,
             state = CASE WHEN points_price IS NOT NULL THEN 'released' WHEN NOT public.loyalty_still_open(expires_at, (SELECT c.brand_id FROM public.loyalty_cards c WHERE c.id = (SELECT h.card_id FROM public.loyalty_holders h WHERE h.id = p_holder_id))) THEN 'expired' ELSE 'ready' END
            WHERE holder_id = p_holder_id AND state = 'held' AND held_until <= now()
            RETURNING id, balance_id, (SELECT o.held_event_id FROM public.loyalty_rewards o WHERE o.id = loyalty_rewards.id) AS event_id,
              (SELECT o.held_until FROM public.loyalty_rewards o WHERE o.id = loyalty_rewards.id) AS ran_out_at LOOP
    SELECT card_id INTO v_card FROM public.loyalty_holders WHERE id = p_holder_id;
    INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, event_id, created_at) VALUES (r.id, v_card, 'lapsed', r.event_id, r.ran_out_at);
    IF r.event_id IS NOT NULL THEN PERFORM public.loyalty_check_refusals(v_card); END IF;
    -- The check-in behind it may have been undone while it was on hold.
    PERFORM public.loyalty_settle_rounds(r.balance_id);
  END LOOP;
END $fn$;

-- When points are taken back and what is left no longer covers a reward that is
-- waiting to be handed over, it stops waiting and the guest is told why. The
-- points they still have stay theirs. It is not the host refusing, and it is
-- never counted as that. A hold that has run out already ended by itself.
--
-- It looks once everything in the change has been counted, so points that only
-- move from one ticket to another take nothing away: at the latest when the
-- change is saved, or sooner where an answer is read out (loyalty_settle_holds).
CREATE FUNCTION public.loyalty_let_go() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE r record;
BEGIN
  FOR r IN UPDATE public.loyalty_rewards x SET state = 'released', held_until = NULL, held_event_id = NULL
             FROM public.loyalty_balances b CROSS JOIN LATERAL (SELECT y.account_id, y.card_id FROM public.loyalty_holders y WHERE y.id = b.holder_id OFFSET 0) h
            WHERE b.id = NEW.balance_id AND x.id = ANY (ARRAY(SELECT y.id FROM public.loyalty_rewards y WHERE y.balance_id = NEW.balance_id)) AND x.state = 'held' AND x.held_until > now() AND x.points_price > b.amount
            RETURNING x.id, h.account_id, h.card_id, GREATEST(b.amount, 0) AS have LOOP
    INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind) VALUES (r.id, r.card_id, 'points_taken_back');
    PERFORM public.loyalty_say(r.account_id, r.card_id, 'points_taken_back', r.id::text, 'Your reward isn’t waiting',
      format('Some points were taken back after a refund or a change to a visit, so your reward isn’t waiting any more. You still have %s.', public.loyalty_count(r.have, 'point', 'points')),
      'There’s a change to a reward on one of your loyalty cards.', ARRAY['push'], jsonb_build_object('rewardId', r.id, 'reason', 'points_taken_back'));
  END LOOP;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER loyalty_entries_let_go AFTER INSERT ON public.loyalty_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.amount < 0 AND NEW.kind NOT IN ('stamp_off','round_filled')) EXECUTE FUNCTION public.loyalty_let_go();

-- Looks now instead of when the change is saved.
CREATE FUNCTION public.loyalty_settle_holds() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  SET CONSTRAINTS public.loyalty_entries_let_go IMMEDIATE;
  SET CONSTRAINTS public.loyalty_entries_let_go DEFERRED;
END $fn$;

-- How the last hold ended: "given", "refused" by staff, or "ran_out". Null while
-- one is running, when there never was one, and once a given reward came back.
-- One that stopped waiting before its time was up says why in "reason".
CREATE FUNCTION public.loyalty_last_hold(p_holder_id uuid, p_reward_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT CASE WHEN x.kind IN ('given','refused','lapsed','points_taken_back') THEN jsonb_build_object('rewardId', x.reward_id, 'title', x.title,
           'ended', CASE WHEN x.kind IN ('given','refused') THEN x.kind ELSE 'ran_out' END,
           'reason', CASE x.kind WHEN 'points_taken_back' THEN x.kind END, 'at', x.created_at) END
    -- One that ran out without being tidied away ended when its time was up.
    FROM (SELECT CASE WHEN e.kind = 'held' AND r.state = 'held' AND r.held_until <= now() THEN 'lapsed' ELSE e.kind END AS kind,
                 CASE WHEN e.kind = 'held' AND r.state = 'held' AND r.held_until <= now() THEN r.held_until ELSE e.created_at END AS created_at, r.id AS reward_id, r.reward->>'title' AS title FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT * FROM public.loyalty_reward_events y WHERE y.reward_id = r.id OFFSET 0) e
           WHERE r.holder_id = p_holder_id AND (p_reward_id IS NULL OR r.id = p_reward_id) AND e.kind IN ('held','given','refused','lapsed','undone','upheld','points_taken_back') ORDER BY e.id DESC LIMIT 1) x
$fn$;

-- The last day a reward can be used. Only one still waiting to be used moves on
-- while the clock is stopped.
CREATE FUNCTION public.loyalty_reward_ends_on(p_reward_id uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT CASE WHEN r.state IN ('ready','held') THEN public.loyalty_last_on(c.brand_id, r.expires_at) ELSE (r.expires_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date END
    FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.id, y.card_id, y.account_id FROM public.loyalty_holders y WHERE y.id = r.holder_id OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id WHERE r.id = p_reward_id
$fn$;

-- The day it was given: the day that event began, or the host's day without one.
CREATE FUNCTION public.loyalty_used_on(p_reward_id uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT CASE WHEN r.used_at IS NULL THEN NULL WHEN EXISTS (SELECT 1 FROM public.events e WHERE e.id = r.event_id) THEN public.loyalty_host_day(r.event_id, NULL, NULL, r.used_at)
         ELSE (r.used_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date END
    FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.id, y.card_id, y.account_id FROM public.loyalty_holders y WHERE y.id = r.holder_id OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id WHERE r.id = p_reward_id
$fn$;

-- What a reward is at this moment. A hold that has run out is over by the clock,
-- whether or not anything has tidied it away: points are back, and a visits
-- reward is ready again, unless the check-in behind it was undone meanwhile.
CREATE FUNCTION public.loyalty_reward_now(r public.loyalty_rewards) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT CASE WHEN r.state <> 'held' OR r.held_until > now() THEN r.state WHEN r.points_price IS NOT NULL THEN 'released'
    WHEN EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.id = r.balance_id AND b.amount < 0 AND b.round = r.round + 1) THEN 'taken_back' ELSE 'ready' END
$fn$;

-- The next day that isn't a day off, up to the last day it could be used.
CREATE FUNCTION public.loyalty_next_day(p_today date, p_off date[], p_last date) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT min(d.day) FROM (SELECT p_today + n AS day FROM generate_series(1, 400) n) d WHERE NOT d.day = ANY (p_off) AND (p_last IS NULL OR d.day <= p_last)
$fn$;

-- What "Use" would answer now: can they, and if not, what stands in the way, in
-- the order loyalty_reward_use_once looks. next_on is only for a day off.
CREATE FUNCTION public.loyalty_use_now(p_reward_id uuid) RETURNS TABLE(state text, can_use boolean, reason text, next_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT x.state, x.state = 'ready' AND x.serving AND x.reason IS NULL, CASE WHEN x.state = 'ready' AND x.serving THEN x.reason END,
         CASE WHEN x.state = 'ready' AND x.serving AND x.reason = 'blackout' THEN public.loyalty_next_day(x.today, ARRAY(SELECT jsonb_array_elements_text(x.off)::date), public.loyalty_reward_ends_on(p_reward_id)) END
    FROM (SELECT CASE WHEN n.state = 'ready' AND NOT public.loyalty_still_open(r.expires_at, c.brand_id, NULL, h.account_id) THEN 'expired' ELSE n.state END AS state,
                 c.host_left_at IS NULL AS serving, t.today, COALESCE(NULLIF(r.promise->'blackoutDays', 'null'), '[]') AS off,
                 CASE WHEN c.clock_stopped_since IS NOT NULL THEN 'clock_stopped'
                      WHEN EXISTS (SELECT 1 FROM public.loyalty_rewards o WHERE o.holder_id = h.id AND o.state = 'held' AND o.held_until > now()) THEN 'already_held'
                      WHEN r.promise->'blackoutDays' ? t.today::text THEN 'blackout' END AS reason
            FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.id, y.card_id, y.account_id FROM public.loyalty_holders y WHERE y.id = r.holder_id OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id
            CROSS JOIN LATERAL (SELECT public.loyalty_reward_now(r) AS state) n CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE public.loyalty_timezone(c.brand_id))::date AS today) t
           WHERE r.id = p_reward_id) x
$fn$;

CREATE FUNCTION public.loyalty_guest_reward(p_reward_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_build_object('rewardId', r.id, 'programId', r.program_id, 'title', r.reward->>'title', 'worthMinor', r.worth_minor,
    'state', u.state, 'canUse', u.can_use, 'reason', u.reason, 'nextOn', u.next_on,
    'checkId', r.reward->'checkId', 'swapTitle', r.reward->'swapTitle', 'pointsPrice', r.points_price, 'endsOn', d.ends_on, 'expiresAt', public.loyalty_day_end(d.ends_on::timestamp AT TIME ZONE d.zone, d.zone),
    'heldUntil', CASE WHEN u.state = 'held' THEN r.held_until END, 'usedOn', public.loyalty_used_on(r.id), 'usedAt', r.used_at,
    'canSayMissing', r.state = 'used' AND r.missing_at IS NULL AND r.used_at > now() - interval '7 days',
    'lastHold', public.loyalty_last_hold(r.holder_id, r.id))
    FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.id, y.card_id, y.account_id FROM public.loyalty_holders y WHERE y.id = r.holder_id OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id CROSS JOIN LATERAL public.loyalty_use_now(r.id) u
    CROSS JOIN LATERAL (SELECT public.loyalty_timezone(c.brand_id) AS zone, public.loyalty_reward_ends_on(r.id) AS ends_on) d WHERE r.id = p_reward_id
$fn$;

-- ── The guest taps Use ──────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_reward_use_once(p_reward_id uuid DEFAULT NULL, p_program_id uuid DEFAULT NULL, p_reward_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_user uuid := auth.uid(); h public.loyalty_holders%ROWTYPE; r public.loyalty_rewards%ROWTYPE; held public.loyalty_rewards%ROWTYPE; c public.loyalty_cards%ROWTYPE;
  g public.loyalty_programs%ROWTYPE; v public.loyalty_program_versions%ROWTYPE; b public.loyalty_balances%ROWTYPE; w jsonb; v_event uuid; v_today date; v_code text; v_more text;
BEGIN
  IF v_user IS NULL THEN PERFORM public.loyalty_refuse('not_signed_in'); END IF;
  PERFORM public.loyalty_lock_account(v_user);
  SELECT x.* INTO h FROM public.loyalty_holders x WHERE x.account_id = v_user AND x.id = COALESCE(
    (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = p_reward_id),
    (SELECT z.id FROM (SELECT y.id FROM public.loyalty_holders y WHERE y.account_id = v_user OFFSET 0) z
      WHERE p_reward_id IS NULL AND EXISTS (SELECT 1 FROM public.loyalty_balances y WHERE y.holder_id = z.id AND y.program_id = p_program_id OFFSET 0)))
    FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = h.card_id;
  IF NOT public.loyalty_serving(c.brand_id) OR c.host_left_at IS NOT NULL THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  IF c.clock_stopped_since IS NOT NULL THEN PERFORM public.loyalty_refuse('clock_stopped'); END IF;
  PERFORM public.loyalty_free_holds(h.id);
  v_today := (now() AT TIME ZONE public.loyalty_timezone(c.brand_id))::date;
  SELECT * INTO held FROM public.loyalty_rewards WHERE holder_id = h.id AND state = 'held';
  IF held.id IS NOT NULL THEN
    -- A second tap on the same reward shows the same hold.
    IF held.id = p_reward_id OR held.program_id = p_program_id AND held.reward->>'key' = p_reward_key THEN
      RETURN jsonb_build_object('ok', true, 'reward', public.loyalty_guest_reward(held.id), 'now', now());
    END IF;
    PERFORM public.loyalty_refuse('already_held');
  END IF;
  -- Where they are, if they were checked in to something here today.
  SELECT s.event_id INTO v_event FROM public.loyalty_visits y CROSS JOIN LATERAL (SELECT * FROM public.loyalty_sources z WHERE z.visit_id = y.id OFFSET 0) s
   WHERE y.holder_id = h.id AND s.stands AND s.checked_in_at > now() - interval '12 hours' AND s.event_id IS NOT NULL ORDER BY s.checked_in_at DESC LIMIT 1;

  IF p_reward_id IS NOT NULL THEN
    SELECT * INTO r FROM public.loyalty_rewards WHERE id = p_reward_id FOR UPDATE;
    IF r.state = 'used' THEN PERFORM public.loyalty_refuse('already_used'); END IF;
    IF r.state <> 'ready' OR NOT public.loyalty_still_open(r.expires_at, c.brand_id, NULL, v_user) THEN PERFORM public.loyalty_refuse('expired'); END IF;
    IF r.promise->'blackoutDays' ? v_today::text THEN PERFORM public.loyalty_refuse('blackout'); END IF;
    UPDATE public.loyalty_rewards SET state = 'held', held_until = now() + interval '10 minutes', held_event_id = v_event WHERE id = r.id;
  ELSE
    SELECT * INTO g FROM public.loyalty_programs WHERE id = p_program_id AND kind = 'points' AND stage <> 'draft';
    IF g.id IS NULL OR g.stage = 'closed' OR NOT public.loyalty_still_open(g.last_use_at, c.brand_id, NULL, v_user) THEN PERFORM public.loyalty_refuse('expired'); END IF;
    SELECT * INTO v FROM public.loyalty_program_versions WHERE id = public.loyalty_version_for(g.id, NULL, v_user);
    SELECT value INTO w FROM jsonb_array_elements(v.rewards) WHERE value->>'key' = p_reward_key;
    IF w IS NULL THEN PERFORM public.loyalty_refuse('not_available'); END IF;
    IF v_today = ANY (v.blackout_days) THEN PERFORM public.loyalty_refuse('blackout'); END IF;
    SELECT * INTO b FROM public.loyalty_balances WHERE holder_id = h.id AND program_id = g.id FOR UPDATE;
    IF public.loyalty_can_spend(b.id) < (w->>'price')::bigint THEN PERFORM public.loyalty_refuse('not_enough_points'); END IF;
    INSERT INTO public.loyalty_rewards(holder_id, balance_id, program_id, version_id, promise, reward, worth_minor, currency, points_price, state, held_until, held_event_id, expires_at, first_ends_at)
    VALUES (h.id, b.id, g.id, v.id, public.loyalty_deal(v.id), w, (w->>'worthMinor')::bigint, g.currency, (w->>'price')::bigint, 'held', now() + interval '10 minutes', v_event,
            now() + make_interval(days => v.reward_days), now() + make_interval(days => v.reward_days)) RETURNING * INTO r;
  END IF;
  INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, by_user, event_id) VALUES (r.id, c.id, 'held', v_user, v_event);
  RETURN jsonb_build_object('ok', true, 'reward', public.loyalty_guest_reward(r.id), 'now', now());
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- "I didn't get it", within 7 days. Counted at once; Mingla decides whether it
-- goes back on the card.
CREATE FUNCTION public.loyalty_reward_missing_once(p_reward_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); h public.loyalty_holders%ROWTYPE; r public.loyalty_rewards%ROWTYPE; v_code text; v_more text;
BEGIN
  IF v_user IS NULL THEN PERFORM public.loyalty_refuse('not_signed_in'); END IF;
  PERFORM public.loyalty_lock_account(v_user);
  SELECT x.* INTO h FROM public.loyalty_holders x WHERE x.id = (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = p_reward_id) AND x.account_id = v_user FOR UPDATE;
  IF NOT FOUND OR NOT public.loyalty_serving((SELECT brand_id FROM public.loyalty_cards WHERE id = h.card_id)) THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  SELECT * INTO r FROM public.loyalty_rewards WHERE id = p_reward_id FOR UPDATE;
  IF r.missing_at IS NOT NULL THEN PERFORM public.loyalty_refuse('already_answered'); END IF;
  IF r.state <> 'used' THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  IF r.used_at <= now() - interval '7 days' THEN PERFORM public.loyalty_refuse('too_late'); END IF;
  UPDATE public.loyalty_rewards SET missing_at = now() WHERE id = r.id;
  INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, by_user, event_id) VALUES (r.id, h.card_id, 'missing', v_user, r.event_id);
  PERFORM public.loyalty_alert('missing_reward', r.id::text || ':' || extract(epoch FROM r.used_at)::bigint, (SELECT brand_id FROM public.loyalty_cards WHERE id = h.card_id), jsonb_build_object('title', r.reward->>'title'));
  PERFORM public.loyalty_check_refusals(h.card_id);
  RETURN jsonb_build_object('ok', true, 'reward', public.loyalty_guest_reward(r.id), 'now', now());
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- ── At the door ─────────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_name(p_account_id uuid, p_short boolean DEFAULT false) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH n AS (SELECT regexp_split_to_array(btrim(COALESCE(NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), NULLIF(btrim(p.display_name), ''),
      (SELECT NULLIF(btrim(a.display_name), '') FROM public.creator_accounts a WHERE a.id = p_account_id), 'Guest')), '\s+') AS parts
    FROM (SELECT p_account_id AS id) i LEFT JOIN public.profiles p ON p.id = i.id)
  SELECT CASE WHEN NOT p_short OR cardinality(parts) = 1 THEN array_to_string(parts, ' ') ELSE parts[1] || ' ' || upper(left(parts[cardinality(parts)], 1)) || '.' END FROM n
$fn$;

-- The tickets and RSVPs behind what staff tapped or scanned, at this event.
CREATE FUNCTION public.loyalty_subjects(p_event_id uuid, p_ref text) RETURNS TABLE(kind text, id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE m text[] := regexp_match(COALESCE(p_ref, ''), '^(ticket|rsvp|guest|order|person):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'); v_id uuid;
BEGIN
  IF m IS NULL THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  v_id := m[2]::uuid;
  RETURN QUERY
    SELECT 'ticket'::text, t.id FROM public.tickets t WHERE t.event_id = p_event_id AND CASE m[1]
        WHEN 'ticket' THEN t.id = v_id WHEN 'order' THEN t.order_id = v_id
        WHEN 'person' THEN EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.brand_person_id = v_id AND l.detached_at IS NULL
          AND (l.source_kind = 'ticket_holder' AND l.source_id = t.id OR l.source_kind = 'order' AND l.source_id = t.order_id AND t.transfer_state <> 'claimed')) ELSE false END
    UNION ALL
    SELECT 'rsvp', r.id FROM public.event_rsvps r WHERE r.event_id = p_event_id AND CASE m[1]
        WHEN 'rsvp' THEN r.id = v_id
        WHEN 'person' THEN EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.brand_person_id = v_id AND l.detached_at IS NULL AND l.source_kind = 'event_rsvp' AND l.source_id = r.id) ELSE false END
    UNION ALL
    SELECT 'rsvp_guest', x.id FROM public.event_rsvp_guests x JOIN public.event_rsvps r ON r.id = x.rsvp_id WHERE m[1] = 'guest' AND x.id = v_id AND r.event_id = p_event_id;
END $fn$;

-- Is this person on the list for this event?
CREATE FUNCTION public.loyalty_is_here(p_event_id uuid, p_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.tickets t JOIN public.orders o ON o.id = t.order_id WHERE t.event_id = p_event_id AND t.status IN ('valid','used')
                  AND CASE WHEN t.transfer_state = 'claimed' THEN t.holder_user_id ELSE o.buyer_user_id END = p_account_id)
      OR EXISTS (SELECT 1 FROM public.event_rsvps r WHERE r.event_id = p_event_id AND r.user_id = p_account_id AND r.rsvp_status = 'going')
      OR EXISTS (SELECT 1 FROM public.event_rsvps r JOIN public.event_rsvp_guests x ON x.rsvp_id = r.id AND x.claimed_at IS NOT NULL
                  WHERE r.event_id = p_event_id AND x.matched_user_id = p_account_id)
      OR EXISTS (SELECT 1 FROM public.loyalty_holders h CROSS JOIN LATERAL (SELECT y.id FROM public.loyalty_visits y WHERE y.holder_id = h.id OFFSET 0) v
                  WHERE h.account_id = p_account_id AND EXISTS (SELECT 1 FROM (SELECT y.event_id, y.stands FROM public.loyalty_sources y WHERE y.visit_id = v.id OFFSET 0) s WHERE s.event_id = p_event_id AND s.stands))
$fn$;

CREATE FUNCTION public.loyalty_door_view(p_event_id uuid, p_account_id uuid, p_working boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; h public.loyalty_holders%ROWTYPE; x record; v_lines text[] := '{}'; v_programs jsonb := '[]'; v_rewards jsonb;
  v_have bigint; v_need bigint; v_added bigint; v_own boolean := p_account_id = auth.uid(); v_state text; v_today date; v_zone text;
BEGIN
  SELECT k.* INTO c FROM public.events e JOIN public.loyalty_cards k ON k.brand_id = e.brand_id WHERE e.id = p_event_id;
  -- Whether today is a day off is about today where the host is, not about the event.
  v_zone := public.loyalty_timezone(c.brand_id);
  v_today := (now() AT TIME ZONE v_zone)::date;
  IF p_account_id IS NULL THEN
    RETURN jsonb_build_object('state', 'no_account', 'name', NULL, 'lines', '[]'::jsonb, 'programs', '[]'::jsonb, 'rewards', '[]'::jsonb, 'now', now());
  END IF;
  SELECT * INTO h FROM (SELECT y.* FROM public.loyalty_holders y WHERE y.account_id = p_account_id OFFSET 0) mine WHERE mine.card_id = c.id;
  FOR x IN SELECT g.id, g.kind, b.id AS balance_id, b.amount, b.round, b.promise, v.host_day, v.id AS visit_id, v.stamp_on, n.rewards
             FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id JOIN public.loyalty_program_versions n ON n.id = CASE WHEN g.kind = 'points' THEN public.loyalty_version_for(g.id, p_event_id) ELSE public.loyalty_version_now(g.id) END
             LEFT JOIN LATERAL (SELECT y.* FROM public.loyalty_visits y WHERE y.holder_id = b.holder_id AND y.program_id = g.id
                                   AND EXISTS (SELECT 1 FROM (SELECT z.event_id, z.stands FROM public.loyalty_sources z WHERE z.visit_id = y.id OFFSET 0) s WHERE s.event_id = p_event_id AND s.stands) ORDER BY y.host_day DESC LIMIT 1) v ON true
            WHERE b.holder_id = h.id AND g.stage <> 'closed' ORDER BY g.kind DESC LOOP
    IF x.kind = 'visits' THEN
      v_need := (x.promise->>'visitsNeeded')::bigint; v_have := GREATEST(x.amount, 0); v_added := CASE WHEN x.stamp_on THEN 1 ELSE 0 END;
      IF x.stamp_on THEN
        -- The stamp that filled a round still reads "6 of 6".
        SELECT (r.promise->>'visitsNeeded')::bigint INTO v_added FROM public.loyalty_rewards r
         WHERE r.balance_id = x.balance_id AND r.round = x.round - 1 AND x.amount = 0 AND r.state <> 'taken_back'
           AND EXISTS (SELECT 1 FROM public.loyalty_entries t WHERE t.balance_id = x.balance_id AND t.kind = 'stamp' AND t.round = r.round AND (SELECT s.visit_id FROM public.loyalty_sources s WHERE s.id = t.source_id) = x.visit_id);
        IF v_added IS NOT NULL THEN v_have := v_added; v_need := v_added; END IF;
        v_added := 1;
        v_lines := v_lines || format('Stamp %s of %s', v_have, v_need);
      END IF;
    ELSE
      v_need := public.loyalty_low_price(x.rewards); v_have := GREATEST(x.amount, 0);
      SELECT COALESCE(sum(s.earned - s.taken_back), 0) INTO v_added FROM public.loyalty_sources s WHERE s.visit_id = x.visit_id AND s.event_id = p_event_id;
      IF v_added > 0 THEN v_lines := v_lines || format('+%s, %s in all', public.loyalty_count(v_added, 'point', 'points'), to_char(v_have, 'FM999,999,990')); END IF;
    END IF;
    v_programs := v_programs || jsonb_build_object('programId', x.id, 'kind', x.kind, 'added', v_added, 'have', v_have, 'need', v_need);
  END LOOP;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('rewardId', r.id, 'title', r.reward->>'title', 'state', n.state, 'checkId', r.reward->'checkId', 'swapTitle', r.reward->'swapTitle',
      'endsOn', d.ends_on, 'expiresAt', public.loyalty_day_end(d.ends_on::timestamp AT TIME ZONE v_zone, v_zone), 'heldUntil', CASE WHEN n.state = 'held' THEN r.held_until END,
      'canGive', w.why IS NULL, 'canUndo', r.state = 'used' AND NOT v_own, 'whyNot', w.why) ORDER BY n.state = 'used', n.state = 'held' DESC, r.expires_at), '[]')
    INTO v_rewards
    FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT public.loyalty_reward_now(r) AS state) n
    CROSS JOIN LATERAL (SELECT CASE WHEN r.state = 'used' THEN 'already_used' WHEN v_own THEN 'own_card' WHEN c.clock_stopped_since IS NOT NULL THEN 'clock_stopped'
      WHEN n.state = 'ready' AND r.promise->'blackoutDays' ? v_today::text THEN 'blackout' END AS why) w
    CROSS JOIN LATERAL (SELECT public.loyalty_reward_ends_on(r.id) AS ends_on) d
   WHERE r.holder_id = h.id AND (n.state = 'ready' AND public.loyalty_still_open(r.expires_at, c.brand_id, p_event_id) OR n.state = 'held' OR r.state = 'used' AND r.used_at > now() - interval '10 minutes');
  v_state := CASE WHEN p_working THEN 'working' WHEN v_own THEN 'own' WHEN jsonb_array_length(v_rewards) > 0 THEN 'reward' WHEN cardinality(v_lines) > 0 THEN 'stamp' ELSE 'nothing' END;
  RETURN jsonb_build_object('state', v_state, 'name', public.loyalty_name(p_account_id, true), 'lines', to_jsonb(v_lines), 'programs', v_programs, 'rewards', v_rewards, 'now', now());
END $fn$;

CREATE FUNCTION public.loyalty_door_card_once(p_event_id uuid, p_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_brand uuid; s record; v_account uuid; v_found boolean := false; v_working boolean := false; v_note text; v_code text; v_more text; v_holder uuid;
BEGIN
  PERFORM public.loyalty_must_give(p_event_id);
  SELECT brand_id INTO v_brand FROM public.events WHERE id = p_event_id;
  IF NOT public.loyalty_serving(v_brand) THEN
    RETURN jsonb_build_object('ok', true, 'door', jsonb_build_object('state', 'nothing', 'name', NULL, 'lines', '[]'::jsonb, 'programs', '[]'::jsonb, 'rewards', '[]'::jsonb, 'now', now()));
  END IF;
  FOR s IN SELECT * FROM public.loyalty_subjects(p_event_id, p_ref) LIMIT 20 LOOP
    v_found := true;
    v_account := COALESCE(v_account, (SELECT f.account_id FROM public.loyalty_facts(s.kind, s.id) f));
    -- Catch up this guest first, whether or not a note was left. One that is
    -- busy is enough to say "working": nobody stands there while we try the rest.
    CONTINUE WHEN v_working;
    BEGIN
      v_note := public.loyalty_reconcile(s.kind, s.id);
      UPDATE public.loyalty_queue SET done_at = now(), outcome = CASE WHEN v_note = 'no_account' THEN v_note ELSE 'door' END, last_error = NULL WHERE subject_kind = s.kind AND subject_id = s.id AND done_at IS NULL;
    EXCEPTION WHEN SQLSTATE 'LY001' THEN RAISE;
      WHEN OTHERS THEN v_working := true;
    END;
  END LOOP;
  IF NOT v_found THEN PERFORM public.loyalty_refuse('not_here'); END IF;
  PERFORM public.loyalty_settle_holds();
  SELECT h.id INTO v_holder FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_account OFFSET 0) h WHERE h.card_id = (SELECT c.id FROM public.loyalty_cards c WHERE c.brand_id = v_brand);
  IF v_holder IS NOT NULL THEN
    PERFORM public.loyalty_lock_account(v_account);
    PERFORM 1 FROM public.loyalty_holders WHERE id = v_holder FOR UPDATE;
    PERFORM public.loyalty_free_holds(v_holder);
  END IF;
  RETURN jsonb_build_object('ok', true, 'door', public.loyalty_door_view(p_event_id, v_account, v_working));
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

CREATE FUNCTION public.loyalty_reward_give_once(p_event_id uuid, p_reward_id uuid, p_action text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); h public.loyalty_holders%ROWTYPE; r public.loyalty_rewards%ROWTYPE; b public.loyalty_balances%ROWTYPE; c public.loyalty_cards%ROWTYPE; v_brand uuid;
  v_words text := NULLIF(btrim(left(p_reason, 200)), ''); v_code text; v_more text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('given','cant','undo') THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  PERFORM public.loyalty_must_give(p_event_id);
  SELECT brand_id INTO v_brand FROM public.events WHERE id = p_event_id;
  -- One at a time per guest: two taps at once cannot both work.
  PERFORM public.loyalty_lock_account((SELECT x.account_id FROM public.loyalty_holders x WHERE x.id = (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = p_reward_id)
    AND x.card_id = (SELECT k.id FROM public.loyalty_cards k WHERE k.brand_id = v_brand)));
  SELECT x.* INTO h FROM public.loyalty_holders x WHERE x.id = (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = p_reward_id)
    AND x.card_id = (SELECT k.id FROM public.loyalty_cards k WHERE k.brand_id = v_brand) FOR UPDATE;
  IF NOT FOUND OR NOT public.loyalty_serving(v_brand) THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  IF h.account_id = v_user THEN PERFORM public.loyalty_refuse('own_card'); END IF;
  IF NOT public.loyalty_is_here(p_event_id, h.account_id) THEN PERFORM public.loyalty_refuse('not_here'); END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = h.card_id;
  PERFORM public.loyalty_free_holds(h.id);
  SELECT * INTO r FROM public.loyalty_rewards WHERE id = p_reward_id FOR UPDATE;
  SELECT * INTO b FROM public.loyalty_balances WHERE id = r.balance_id FOR UPDATE;

  IF p_action = 'undo' THEN
    IF r.state <> 'used' OR r.used_at <= now() - interval '10 minutes' THEN PERFORM public.loyalty_refuse('nothing_to_undo'); END IF;
    PERFORM public.loyalty_put_back(r.id, 'undone', v_user, p_event_id, v_words);
  ELSE
    IF r.state = 'used' THEN PERFORM public.loyalty_refuse('already_used'); END IF;
    -- "Can't give" a second time on one night, with no new hold since: the same
    -- answer, whatever another event said in between. No more days, no second
    -- message, and it counts as one refusal.
    IF p_action = 'cant' AND r.state IN ('ready','released') AND EXISTS (SELECT 1 FROM public.loyalty_reward_events l
         WHERE l.reward_id = r.id AND l.kind = 'refused' AND l.event_id = p_event_id
           AND public.loyalty_host_day(p_event_id, NULL, NULL, l.created_at) = public.loyalty_host_day(p_event_id, NULL, NULL, now())
           AND NOT EXISTS (SELECT 1 FROM public.loyalty_reward_events e WHERE e.reward_id = r.id AND e.id > l.id AND e.kind IN ('held','given','lapsed','undone','upheld'))) THEN
      RETURN jsonb_build_object('ok', true, 'door', public.loyalty_door_view(p_event_id, h.account_id, false));
    END IF;
    -- A card opened at the door before points were taken back still shows it.
    IF r.state = 'released' AND EXISTS (SELECT 1 FROM public.loyalty_reward_events l WHERE l.reward_id = r.id AND l.kind = 'points_taken_back') THEN PERFORM public.loyalty_refuse('not_waiting'); END IF;
    IF r.state NOT IN ('ready','held') OR r.state = 'ready' AND NOT public.loyalty_still_open(r.expires_at, v_brand, p_event_id) THEN PERFORM public.loyalty_refuse('expired'); END IF;
    IF p_action = 'given' THEN
      IF c.clock_stopped_since IS NOT NULL THEN PERFORM public.loyalty_refuse('clock_stopped'); END IF;
      IF r.state = 'ready' AND r.promise->'blackoutDays' ? (now() AT TIME ZONE public.loyalty_timezone(c.brand_id))::date::text THEN PERFORM public.loyalty_refuse('blackout'); END IF;
      IF r.points_price IS NOT NULL THEN
        IF b.amount < r.points_price THEN PERFORM public.loyalty_refuse('not_waiting'); END IF;
        INSERT INTO public.loyalty_entries(balance_id, amount, kind, reward_id, round, by_user) VALUES (b.id, -r.points_price, 'spent', r.id, b.round, v_user);
      END IF;
      UPDATE public.loyalty_rewards SET state = 'used', used_at = now(), given_by = v_user, event_id = p_event_id, held_until = NULL WHERE id = r.id;
      INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, by_user, event_id, note) VALUES (r.id, c.id, 'given', v_user, p_event_id, v_words);
      INSERT INTO public.loyalty_tallies(card_id, rewards, worth_minor) VALUES (c.id, 1, r.worth_minor);
    ELSE
      -- Goes back at once with up to 30 more days: never later than 30 days past
      -- its first end, or 30 days from now if that is later.
      UPDATE public.loyalty_rewards SET state = CASE WHEN points_price IS NULL THEN 'ready' ELSE 'released' END, held_until = NULL, held_event_id = NULL,
             expires_at = GREATEST(expires_at, LEAST(expires_at, GREATEST(first_ends_at, now())) + interval '30 days') WHERE id = r.id RETURNING expires_at INTO r.expires_at;
      INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, by_user, event_id, note) VALUES (r.id, c.id, 'refused', v_user, p_event_id, v_words);
      PERFORM public.loyalty_settle_rounds(r.balance_id);
      -- Unless the check-in behind it has been undone: then it is not back.
      IF EXISTS (SELECT 1 FROM public.loyalty_rewards x WHERE x.id = r.id AND x.state <> 'taken_back') THEN
      PERFORM public.loyalty_say(h.account_id, c.id, 'cant_give', r.id::text || ':' || (extract(epoch FROM now()))::bigint, 'Your reward is back',
        CASE WHEN r.points_price IS NULL THEN format('Back on your card: %s, until %s.', public.loyalty_mid(r.reward->>'title'),
            public.loyalty_day_words(public.loyalty_last_on(c.brand_id, r.expires_at)))
          ELSE format('%s couldn’t give you %s, so your points are back on your card.', c.brand_name, public.loyalty_mid(r.reward->>'title')) END,
        'A reward is back on one of your loyalty cards.', ARRAY['push'], jsonb_build_object('rewardId', r.id));
      END IF;
      PERFORM public.loyalty_check_refusals(c.id);
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'door', public.loyalty_door_view(p_event_id, h.account_id, false));
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- A used reward goes back: points return to the balance, a visits reward is
-- ready again with at least 30 days on it.
CREATE FUNCTION public.loyalty_put_back(p_reward_id uuid, p_why text, p_by uuid, p_event_id uuid, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE r public.loyalty_rewards%ROWTYPE; v_card uuid;
BEGIN
  SELECT * INTO r FROM public.loyalty_rewards WHERE id = p_reward_id AND state = 'used' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT card_id INTO v_card FROM public.loyalty_holders WHERE id = r.holder_id;
  UPDATE public.loyalty_rewards SET state = CASE WHEN points_price IS NULL THEN 'ready' ELSE 'released' END, used_at = NULL, given_by = NULL, event_id = NULL, missing_at = NULL,
         expires_at = GREATEST(expires_at, now() + interval '30 days') WHERE id = r.id;
  IF r.points_price IS NOT NULL THEN
    INSERT INTO public.loyalty_entries(balance_id, amount, kind, reward_id, round, reverses, by_user, reason)
    SELECT r.balance_id, r.points_price, 'spent_back', r.id, b.round,
           (SELECT max(e.id) FROM public.loyalty_entries e WHERE e.reward_id = r.id AND e.kind = 'spent'), p_by, p_note FROM public.loyalty_balances b WHERE b.id = r.balance_id;
  END IF;
  INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind, by_user, event_id, note) VALUES (r.id, v_card, p_why, p_by, p_event_id, p_note);
  INSERT INTO public.loyalty_tallies(card_id, rewards, worth_minor) VALUES (v_card, -1, -r.worth_minor);
  -- The check-in behind it may have been undone after it was used.
  PERFORM public.loyalty_settle_rounds(r.balance_id);
END $fn$;

-- Closed to phones: the database lets everyone run a new function by default.
DO $close$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_catalog.pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'loyalty\_%' OR p.proname = 'my_loyalty_cards')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('my_loyalty_cards','loyalty_card','loyalty_offer','loyalty_host_card','loyalty_quote',
      'loyalty_program_save','loyalty_program_stage','loyalty_people','loyalty_entry_by_hand','loyalty_attendance',
      'loyalty_request','loyalty_door_card','loyalty_reward_use','loyalty_reward_give','loyalty_reward_missing',
      'loyalty_admin') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
    IF f.proname = 'loyalty_offer' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', f.sig);
    END IF;
  END LOOP;
END
$close$;

COMMIT;
