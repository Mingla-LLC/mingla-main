-- Issue #5022: loyalty cards, step 2. Part 6: what guests, hosts and Mingla
-- see and do. The shapes are packages/loyalty-contract.
--
-- I-5022-LOYALTY-OWN-CARD-ONLY (declared in programs test): a guest call only ever finds cards by auth.uid(), and a card that is someone else's answers exactly like one that does not exist

BEGIN;

-- ── The guest's card ────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_quiet_end(p_holder public.loyalty_holders) RETURNS date
LANGUAGE sql STABLE SET search_path TO '' AS $fn$ SELECT (GREATEST(p_holder.last_visit_on, p_holder.head_start_on) + interval '12 months')::date + p_holder.quiet_extra_days $fn$;

CREATE FUNCTION public.loyalty_requests_for(p_card_id uuid, p_account_id uuid, p_for_host boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.waiting DESC, x.created_at DESC), '[]') FROM (
    SELECT jsonb_build_object('requestId', q.id, 'visitOn', q.visit_on, 'words', q.words, 'answer', q.answer, 'askedAt', q.created_at,
             'name', CASE WHEN p_for_host THEN public.loyalty_name(q.account_id) END)
             || CASE WHEN q.ended_by_closing THEN '{"endedByClosing": true}'::jsonb ELSE '{}'::jsonb END AS j, q.answer IS NULL AS waiting, q.created_at
      FROM public.loyalty_requests q WHERE q.card_id = p_card_id AND (p_account_id IS NULL OR q.account_id = p_account_id)
       AND (q.answer IS NULL OR q.created_at > now() - interval '60 days') ORDER BY q.answer IS NULL DESC, q.created_at DESC LIMIT 100) x
$fn$;

CREATE FUNCTION public.loyalty_history(p_holder_id uuid, p_for_host boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('on', x.host_day, 'title', x.title, 'how', x.how, 'stamp', x.stamp, 'points', x.points)
           || CASE WHEN p_for_host THEN jsonb_build_object('by', x.by_name, 'reason', x.reason) ELSE '{}'::jsonb END ORDER BY x.host_day DESC, x.at DESC), '[]')
    FROM (SELECT v.host_day, max(s.checked_in_at) AS at,
                 COALESCE(max(e.title), CASE WHEN s.kind = 'head_start' THEN 'A visit from before' ELSE 'Added by hand' END) AS title,
                 CASE WHEN s.kind IN ('hand','head_start') THEN s.kind WHEN bool_or(s.by_hand) THEN 'hand' WHEN s.kind = 'rsvp_guest' THEN 'guest' ELSE s.kind END AS how,
                 bool_or(v.stamp_on AND s.stands) AS stamp, sum(s.earned - s.taken_back) AS points,
                 CASE WHEN p_for_host THEN max(CASE WHEN s.by_user IS NOT NULL THEN public.loyalty_name(s.by_user) END) END AS by_name, max(s.reason) AS reason
            -- One visit at a time, whatever the planner believes about how many rows these tables have.
            FROM public.loyalty_visits v CROSS JOIN LATERAL (SELECT * FROM public.loyalty_sources y WHERE y.visit_id = v.id OFFSET 0) s LEFT JOIN public.events e ON e.id = s.event_id
           WHERE v.holder_id = p_holder_id AND (s.stands OR p_for_host AND s.removed_at IS NOT NULL)
           GROUP BY v.host_day, s.kind, COALESCE(s.event_id, s.subject_id) ORDER BY v.host_day DESC, 2 DESC LIMIT 100) x
$fn$;

CREATE FUNCTION public.loyalty_guest_card(p_holder_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE h public.loyalty_holders%ROWTYPE; c public.loyalty_cards%ROWTYPE; v_zone text; v_programs jsonb; v_rewards jsonb; v_choices jsonb; v_state text; v_open boolean; v_held boolean; v_today date; v_reason text; v_next date; v_may boolean;
BEGIN
  SELECT * INTO h FROM public.loyalty_holders WHERE id = p_holder_id;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = h.card_id;
  v_zone := public.loyalty_timezone(c.brand_id);
  v_today := (now() AT TIME ZONE v_zone)::date;
  v_held := EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h.id AND r.state = 'held' AND r.held_until > now());
  v_may := c.host_left_at IS NULL AND public.loyalty_may_earn(c.brand_id, NULL, h.account_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('programId', x.id, 'kind', x.kind, 'stage', x.stage,
      -- Can a visit of theirs still add to it? The event page asks the same.
      'canEarn', x.earns,
      'have', GREATEST(x.amount, 0), 'held', public.loyalty_on_hold(x.balance_id), 'need', x.need, 'toGo', GREATEST(0, x.need - x.free),
      'round', x.round, 'stampDays', x.days, 'deal', x.deal, 'change', x.change,
      'lastEarnOn', public.loyalty_last_on(c.brand_id, x.last_earn_at), 'lastUseOn', public.loyalty_last_on(c.brand_id, x.last_use_at)) ORDER BY x.stage = 'closed', x.kind DESC, x.started_at), '[]')
    INTO v_programs FROM (
      SELECT g.*, COALESCE(b.round, 1) AS round, b.id AS balance_id, COALESCE(b.amount, 0) AS amount, COALESCE(public.loyalty_can_spend(b.id), 0) AS free,
             v_may AND public.loyalty_event_earns(g, c.brand_id, h.id, NULL) AS earns,
             CASE WHEN g.kind = 'visits' THEN (d.deal->>'visitsNeeded')::bigint ELSE public.loyalty_low_price(d.deal->'rewards') END AS need, d.deal,
             CASE WHEN g.kind = 'visits' AND b.amount > 0 THEN (SELECT COALESCE(jsonb_agg(y.host_day ORDER BY y.host_day), '[]') FROM (
               SELECT v.host_day FROM public.loyalty_visits v WHERE v.holder_id = h.id AND v.program_id = g.id AND v.stamp_on ORDER BY v.host_day DESC LIMIT b.amount) y) ELSE '[]'::jsonb END AS days,
             (SELECT jsonb_build_object('startsOn', (w.starts_at AT TIME ZONE v_zone)::date, 'deal', public.loyalty_deal(w.id)) FROM public.loyalty_program_versions w
               WHERE w.program_id = g.id AND w.status = 'waiting' AND w.starts_at > now()) AS change
        FROM public.loyalty_programs g LEFT JOIN public.loyalty_balances b ON b.program_id = g.id AND b.holder_id = h.id
        CROSS JOIN LATERAL (SELECT CASE WHEN g.kind = 'visits' AND b.id IS NOT NULL THEN b.promise WHEN g.kind = 'points' THEN public.loyalty_deal(public.loyalty_version_for(g.id, NULL, h.account_id))
          ELSE public.loyalty_deal(public.loyalty_version_now(g.id)) END AS deal) d
       WHERE g.card_id = c.id AND (b.id IS NOT NULL OR g.stage = 'live')) x;
  SELECT COALESCE(jsonb_agg(public.loyalty_guest_reward(r.id) ORDER BY r.now = 'held' DESC, r.now = 'ready' DESC, COALESCE(r.used_at, r.created_at) DESC), '[]')
    INTO v_rewards FROM (SELECT q.*, n.state AS now FROM public.loyalty_rewards q CROSS JOIN LATERAL (SELECT public.loyalty_reward_now(q) AS state) n WHERE q.holder_id = h.id AND n.state IN ('ready','held','used','expired') ORDER BY n.state IN ('ready','held') DESC, q.created_at DESC LIMIT 50) r;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('programId', g.id, 'rewardKey', w.value->>'key', 'title', w.value->>'title', 'price', w.value->'price', 'checkId', w.value->'checkId',
      'canUse', s.have >= (w.value->>'price')::bigint AND y.reason IS NULL, 'reason', CASE WHEN s.have >= (w.value->>'price')::bigint THEN y.reason END,
      'nextOn', CASE WHEN s.have >= (w.value->>'price')::bigint AND y.reason = 'blackout' THEN public.loyalty_next_day(v_today, v.blackout_days, public.loyalty_last_on(c.brand_id, g.last_use_at)) END,
      'shortBy', GREATEST(0, (w.value->>'price')::bigint - s.have)) ORDER BY (w.value->>'price')::bigint), '[]')
    INTO v_choices FROM public.loyalty_programs g JOIN public.loyalty_program_versions v ON v.id = public.loyalty_version_for(g.id, NULL, h.account_id)
    LEFT JOIN public.loyalty_balances b ON b.program_id = g.id AND b.holder_id = h.id
    CROSS JOIN LATERAL (SELECT COALESCE(public.loyalty_can_spend(b.id), 0) AS have) s CROSS JOIN LATERAL jsonb_array_elements(v.rewards) w
    -- In the order loyalty_reward_use_once looks.
    CROSS JOIN LATERAL (SELECT CASE WHEN c.clock_stopped_since IS NOT NULL THEN 'clock_stopped' WHEN v_held THEN 'already_held' WHEN v_today = ANY (v.blackout_days) THEN 'blackout' END AS reason) y
   WHERE g.card_id = c.id AND g.kind = 'points' AND g.stage IN ('live','stopped','closing') AND public.loyalty_still_open(g.last_use_at, c.brand_id, NULL, h.account_id) AND (b.id IS NOT NULL OR g.stage = 'live')
     AND c.host_left_at IS NULL;
  SELECT bool_or(p.value->>'stage' IN ('live','stopped')) INTO v_open FROM jsonb_array_elements(v_programs) p;
  v_state := CASE WHEN c.host_left_at IS NOT NULL THEN 'host_left'
    WHEN v_held THEN 'held'
    -- "Ready" only when a tap on Use would work now.
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rewards || v_choices) x WHERE (x.value->>'canUse')::boolean) THEN 'ready'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rewards || v_choices) x WHERE x.value->>'reason' IS NOT NULL) THEN 'not_today'
    WHEN v_open THEN 'collecting'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_programs) p WHERE p.value->>'stage' = 'closing') THEN 'closing' ELSE 'closed' END;
  v_reason := CASE WHEN v_state IN ('host_left','closed') THEN NULL WHEN c.clock_stopped_since IS NOT NULL THEN 'clock_stopped' WHEN v_state = 'not_today' THEN 'blackout' END;
  IF v_reason = 'blackout' THEN SELECT min((x.value->>'nextOn')::date) INTO v_next FROM jsonb_array_elements(v_rewards || v_choices) x; END IF;
  RETURN jsonb_build_object('cardId', c.id, 'brandId', c.brand_id, 'brandName', c.brand_name, 'look', public.loyalty_look(c.id), 'currency', c.currency, 'state', v_state, 'reason', v_reason, 'nextOn', v_next,
    'hostLeft', c.host_left_at IS NOT NULL, 'paused', c.clock_stopped_since IS NOT NULL, 'programs', v_programs, 'rewards', v_rewards, 'pointsChoices', v_choices,
    'visits', public.loyalty_history(h.id, false), 'requests', public.loyalty_requests_for(c.id, h.account_id, false),
    'quietEndsOn', CASE WHEN EXISTS (SELECT 1 FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id WHERE b.holder_id = h.id AND b.amount > 0 AND g.stage <> 'closed')
      THEN public.loyalty_quiet_end(h) END, 'lastHold', public.loyalty_last_hold(h.id), 'now', now());
END $fn$;

CREATE FUNCTION public.loyalty_look(p_card_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_build_object('photoUrl', COALESCE(c.look->>'photoUrl', (SELECT b.profile_photo_url FROM public.brands b WHERE b.id = c.brand_id)), 'color', c.look->>'color')
    FROM public.loyalty_cards c WHERE c.id = p_card_id
$fn$;

-- One line of the list of cards, worked out from the whole card so the two can't
-- differ. The event page says the same about a reward somebody already has.
-- With something ready, held or waiting for another day, the title, reason, date
-- and numbers are all about one and the same reward: one that can be used now,
-- else the one that can be used soonest. Of equals, one they already have before
-- one still to be paid for in points, then by name.
CREATE FUNCTION public.loyalty_card_row(f jsonb) RETURNS TABLE(line jsonb, share numeric)
LANGUAGE sql STABLE SET search_path TO '' AS $fn$
  -- The program nearest to its reward, as a share of the way there. One nothing can be added to any more is not on the way anywhere.
  WITH near AS (SELECT p.value AS p FROM jsonb_array_elements(f->'programs') p WHERE (p.value->>'canEarn')::boolean AND f->>'state' <> 'host_left'
                 ORDER BY (p.value->>'toGo')::numeric / GREATEST((p.value->>'need')::numeric, 1), (p.value->>'toGo')::bigint, p.value->>'kind' DESC LIMIT 1),
  pick AS (SELECT count(*) FILTER (WHERE (r.v->>'canUse')::boolean) AS n, (array_agg(r.v ORDER BY r.v->>'nextOn', r.v ? 'rewardId' DESC, r.v->>'title', COALESCE(r.v->>'rewardId', r.v->>'rewardKey')))[1] AS v
             FROM (SELECT x.value AS v FROM jsonb_array_elements(f->'rewards') x UNION ALL SELECT x.value FROM jsonb_array_elements(f->'pointsChoices') x) r
            WHERE CASE f->>'state' WHEN 'held' THEN r.v->>'state' = 'held' WHEN 'ready' THEN (r.v->>'canUse')::boolean WHEN 'not_today' THEN r.v->>'reason' IS NOT NULL ELSE false END)
  SELECT jsonb_build_object('cardId', f->'cardId', 'brandId', f->'brandId', 'brandName', f->'brandName', 'look', f->'look', 'state', f->'state',
      -- A paused host is so for the whole card, whatever it holds.
      'reason', COALESCE(NULLIF(f->'reason', '"blackout"'), k.v->'reason', 'null'), 'nextOn', COALESCE(k.v->'nextOn', 'null'),
      'line', CASE WHEN f->>'state' = 'host_left' THEN 'This host has left Mingla' WHEN f->>'state' = 'closed' THEN 'Finished' WHEN f->>'reason' = 'clock_stopped' THEN 'This host is paused'
        WHEN f->>'state' = 'held' THEN 'Show this at the door' WHEN f->>'state' = 'ready' THEN 'Ready to use'
        WHEN f->>'state' = 'not_today' THEN COALESCE('You can use it from ' || public.loyalty_day_words((k.v->>'nextOn')::date), 'Can’t be used today')
        -- Nothing of theirs can add to it: only its name, and never why.
        WHEN n.p IS NULL THEN CASE f->>'state' WHEN 'closing' THEN 'Closing soon' ELSE 'Loyalty card' END
        ELSE CASE WHEN n.p->>'kind' = 'visits' THEN public.loyalty_count((n.p->>'toGo')::bigint, 'visit', 'visits') ELSE public.loyalty_count((n.p->>'toGo')::bigint, 'point', 'points') END || ' to go' END,
      'rewardTitle', COALESCE(k.v->>'title', (SELECT x.value->>'title' FROM jsonb_array_elements(n.p->'deal'->'rewards') x ORDER BY (x.value->>'price')::bigint LIMIT 1)),
      'rewardsReady', k.n, 'toGo', CASE WHEN f->>'state' IN ('collecting','closing') THEN (n.p->>'toGo')::bigint END, 'toGoUnit', CASE WHEN f->>'state' IN ('collecting','closing') THEN n.p->>'kind' END,
      'kind', a.p->'kind', 'have', a.p->'have', 'held', COALESCE(a.p->'held', '0'), 'need', a.p->'need'),
      (n.p->>'toGo')::numeric / GREATEST((n.p->>'need')::numeric, 1)
    FROM pick k LEFT JOIN near n ON true
    CROSS JOIN LATERAL (SELECT COALESCE((SELECT x.value FROM jsonb_array_elements(f->'programs') x WHERE x.value->>'programId' = k.v->>'programId'), n.p) AS p) a
$fn$;

CREATE FUNCTION public.my_loyalty_cards() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); v_cards jsonb;
BEGIN
  IF v_user IS NULL THEN RETURN public.loyalty_refusal('not_signed_in'); END IF;
  SELECT COALESCE(jsonb_agg(r.line ORDER BY array_position(ARRAY['held','ready','not_today','collecting','closing'], r.line->>'state') NULLS LAST, r.share, r.line->>'brandName'), '[]') INTO v_cards
    FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_user OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id CROSS JOIN LATERAL public.loyalty_card_row(public.loyalty_guest_card(h.id)) r
   WHERE (public.loyalty_serving(c.brand_id) OR c.host_left_at IS NOT NULL AND public.loyalty_flag());
  RETURN jsonb_build_object('ok', true, 'cards', v_cards, 'rewardsReady', (SELECT COALESCE(sum((x.value->>'rewardsReady')::bigint), 0) FROM jsonb_array_elements(v_cards) x));
END $fn$;

CREATE FUNCTION public.loyalty_flag() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$ SELECT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'loyalty_enabled'), false) $fn$;

CREATE FUNCTION public.loyalty_card(p_card_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); v_holder uuid;
BEGIN
  IF v_user IS NULL THEN RETURN public.loyalty_refusal('not_signed_in'); END IF;
  SELECT h.id INTO v_holder FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_user OFFSET 0) h JOIN public.loyalty_cards c ON c.id = h.card_id
   WHERE h.card_id = p_card_id AND (public.loyalty_serving(c.brand_id) OR c.host_left_at IS NOT NULL AND public.loyalty_flag());
  IF NOT FOUND THEN RETURN public.loyalty_refusal('not_available'); END IF;
  IF EXISTS (SELECT 1 FROM public.loyalty_rewards WHERE holder_id = v_holder AND state = 'held' AND held_until <= now()) THEN
    PERFORM public.loyalty_lock_account(v_user);
    PERFORM 1 FROM public.loyalty_holders WHERE id = v_holder FOR UPDATE;
    PERFORM public.loyalty_free_holds(v_holder);
  END IF;
  RETURN jsonb_build_object('ok', true, 'card', public.loyalty_guest_card(v_holder));
END $fn$;

-- Can this guest still earn on this program at this event? A check-in decides the
-- same way (loyalty_scan_counts): the last day goes by the event's own day. Only
-- a date that isn't over counts, so a visit that could be added late doesn't, nor
-- does a second one on a day they already have a stamp for.
-- With no event, anything of theirs from now on. A booking is for the time picked,
-- never sooner than now.
CREATE FUNCTION public.loyalty_event_earns(g public.loyalty_programs, p_brand_id uuid, p_holder_id uuid, p_event_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF g.stage NOT IN ('live','stopped','closing') THEN RETURN false; END IF;
  IF (g.stage <> 'live' OR g.new_people_until <= now()) AND NOT EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.holder_id = p_holder_id AND b.program_id = g.id) THEN RETURN false; END IF;
  IF p_event_id IS NULL THEN RETURN public.loyalty_still_open(g.last_earn_at, p_brand_id, NULL, (SELECT h.account_id FROM public.loyalty_holders h WHERE h.id = p_holder_id)); END IF;
  RETURN EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.brand_id = p_brand_id AND e.event_type <> 'trip' AND e.status <> 'cancelled' AND e.deleted_at IS NULL
      AND (public.loyalty_counts_for(p_holder_id, g.id, e.id, NULL) OR EXISTS (SELECT 1 FROM public.ticket_types t WHERE t.event_id = e.id AND public.loyalty_counts_for(p_holder_id, g.id, e.id, t.id)))
      AND EXISTS (SELECT 1 FROM public.event_dates d CROSS JOIN LATERAL (SELECT GREATEST(d.start_at, now()) AS at) x WHERE d.event_id = e.id AND d.status <> 'cancelled' AND d.end_at > now()
        AND EXISTS (SELECT 1 FROM (SELECT public.loyalty_host_day(e.id, d.id, CASE WHEN e.event_type = 'experience' THEN x.at END, d.start_at) AS day OFFSET 0) y WHERE public.loyalty_earns_on(p_brand_id, g.last_earn_at, y.day, x.at, x.at)
          -- An experience can be booked for another day.
          AND (g.kind <> 'visits' OR e.event_type = 'experience' OR (SELECT bool_or(v.stamp_on) FROM public.loyalty_visits v WHERE v.holder_id = p_holder_id AND v.program_id = g.id AND v.host_day = y.day) IS NOT TRUE))));
END $fn$;

-- "A free cocktail on your 6th visit", for event and brand pages. Anyone. Only
-- what this event can still add for this person, and what they already have.
-- Nothing at all when neither applies.
CREATE FUNCTION public.loyalty_offer(p_brand_id uuid, p_event_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_deals jsonb := '[]'; d jsonb; v_line text; v_mine jsonb; v_row jsonb; v_counts boolean := false; v_user uuid := auth.uid(); v_holder uuid; v_may boolean;
BEGIN
  SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  IF NOT FOUND OR NOT public.loyalty_on(p_brand_id) OR c.host_left_at IS NOT NULL OR c.clock_stopped_since IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id AND b.deleted_at IS NULL) THEN RETURN jsonb_build_object('ok', true, 'offer', NULL); END IF;
  -- One of the host's own team, for one, never earns.
  v_may := v_user IS NULL OR public.loyalty_may_earn(p_brand_id, p_event_id, v_user);
  IF v_user IS NOT NULL THEN SELECT h.id INTO v_holder FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_user OFFSET 0) h WHERE h.card_id = c.id; END IF;
  IF v_may THEN
    SELECT COALESCE(jsonb_agg(public.loyalty_deal(public.loyalty_version_now(g.id)) ORDER BY g.kind DESC) FILTER (WHERE g.stage = 'live'), '[]'), count(*) > 0 INTO v_deals, v_counts
      FROM public.loyalty_programs g WHERE g.card_id = c.id AND public.loyalty_event_earns(g, p_brand_id, v_holder, p_event_id);
  END IF;
  IF v_holder IS NOT NULL THEN
    -- What they already have comes first, in the same words as the list of cards.
    SELECT r.line INTO v_row FROM public.loyalty_card_row(public.loyalty_guest_card(v_holder)) r;
    IF v_row->>'state' IN ('held','ready','not_today') THEN
      SELECT jsonb_object_agg(x.key, x.value) INTO v_mine FROM jsonb_each(v_row) x WHERE x.key IN ('cardId','state','reason','nextOn','line','kind','have','held','need','rewardTitle');
    ELSIF v_counts THEN
      SELECT jsonb_build_object('cardId', c.id, 'state', 'collecting', 'reason', NULL, 'nextOn', NULL, 'line', CASE WHEN g.kind = 'visits' THEN format('%s of %s visits', GREATEST(b.amount, 0), b.promise->>'visitsNeeded')
          ELSE public.loyalty_count(GREATEST(b.amount, 0), 'point', 'points') END, 'kind', g.kind, 'have', GREATEST(b.amount, 0), 'held', public.loyalty_on_hold(b.id),
          'need', CASE WHEN g.kind = 'visits' THEN (b.promise->>'visitsNeeded')::bigint ELSE public.loyalty_low_price(public.loyalty_deal(public.loyalty_version_for(g.id, NULL, v_user))->'rewards') END,
          -- What they are collecting towards: on their own deal for visits, the nearest price for points.
          'rewardTitle', CASE WHEN g.kind = 'visits' THEN b.promise->'rewards'->0->>'title' ELSE (SELECT x.value->>'title'
            FROM jsonb_array_elements(public.loyalty_deal(public.loyalty_version_for(g.id, NULL, v_user))->'rewards') x ORDER BY (x.value->>'price')::bigint LIMIT 1) END) INTO v_mine
        FROM public.loyalty_programs g JOIN public.loyalty_balances b ON b.program_id = g.id AND b.holder_id = v_holder
       WHERE g.card_id = c.id AND public.loyalty_event_earns(g, p_brand_id, v_holder, p_event_id) ORDER BY g.kind DESC LIMIT 1;
    END IF;
  END IF;
  IF NOT v_counts AND v_mine IS NULL THEN RETURN jsonb_build_object('ok', true, 'offer', NULL); END IF;
  d := v_deals->0;
  v_line := CASE WHEN d IS NULL THEN v_mine->>'line' WHEN d->>'kind' = 'visits' THEN format('%s on your %s visit', d->'rewards'->0->>'title', public.loyalty_nth((d->>'visitsNeeded')::bigint))
    ELSE (SELECT format('%s at %s points', x.value->>'title', to_char((x.value->>'price')::bigint, 'FM999,999,990')) FROM jsonb_array_elements(d->'rewards') x ORDER BY (x.value->>'price')::bigint LIMIT 1) END;
  RETURN jsonb_build_object('ok', true, 'offer', jsonb_build_object('brandId', c.brand_id, 'brandName', c.brand_name, 'line', v_line, 'programs', v_deals, 'counts', v_counts, 'mine', v_mine));
END $fn$;

-- ── The host's card ─────────────────────────────────────────────────────────
-- Everyone on the list for an event who was not checked in, or was.
CREATE FUNCTION public.loyalty_event_guests(p_event_id uuid) RETURNS TABLE(ref text, kind text, id uuid, name text, account_id uuid, came boolean, started boolean, ticket_type_id uuid, own_day date, came_at timestamptz, money_back boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT 'ticket:' || t.id, 'ticket', t.id, COALESCE(NULLIF(btrim(t.holder_name), ''), NULLIF(btrim(t.attendee_name), ''), NULLIF(btrim(o.buyer_name), ''), 'Guest'),
         CASE WHEN t.transfer_state = 'claimed' THEN t.holder_user_id ELSE o.buyer_user_id END, t.used_at IS NOT NULL,
         -- A ticket for a later date has not come yet. A pass for every date has.
         COALESCE(o.booked_start_at, d.start_at, '-infinity') <= now(), t.ticket_type_id,
         -- The day a ticket for one date or a booking is for. The rest go by the night asked about.
         CASE WHEN o.event_date_id IS NOT NULL OR o.booked_start_at IS NOT NULL THEN public.loyalty_host_day(t.event_id, o.event_date_id, o.booked_start_at, now()) END, t.used_at,
         -- Money may have gone back, so what was kept has to be worked out.
         o.installment_plan_root OR o.payment_status NOT IN ('paid','pending') OR EXISTS (SELECT 1 FROM public.refunds r WHERE r.order_id = o.id)
           OR EXISTS (SELECT 1 FROM public.stripe_disputes s WHERE s.order_id = o.id) OR EXISTS (SELECT 1 FROM public.paystack_disputes s WHERE s.order_id = o.id)
    FROM public.tickets t JOIN public.orders o ON o.id = t.order_id LEFT JOIN public.event_dates d ON d.id = o.event_date_id
   WHERE t.event_id = p_event_id AND t.status IN ('valid','used') AND t.approval_status IN ('auto','approved') AND public.issue_3281_order_admits(o.payment_status, o.cancelled_at)
  UNION ALL
  SELECT 'rsvp:' || r.id, 'rsvp', r.id, COALESCE(NULLIF(btrim(r.guest_name), ''), 'Guest'), r.user_id, r.checked_in_at IS NOT NULL, true, NULL, NULL, r.checked_in_at, false
    FROM public.event_rsvps r WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
  UNION ALL
  SELECT 'guest:' || x.id, 'rsvp_guest', x.id, COALESCE(NULLIF(btrim(x.name), ''), 'Guest'), CASE WHEN x.claimed_at IS NOT NULL THEN x.matched_user_id END, x.checked_in_at IS NOT NULL, true, NULL, NULL, x.checked_in_at, false
    FROM public.event_rsvp_guests x JOIN public.event_rsvps r ON r.id = x.rsvp_id WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
$fn$;

-- Can this guest's visit on this day still be added by the host? The same day
-- rule at both ends: not before a program's first day, not after its last. With
-- p_kind and p_id, a program that ticket already counts on is left out.
CREATE FUNCTION public.loyalty_can_tick(p_card_id uuid, p_account_id uuid, p_event_id uuid, p_ticket_type_id uuid, p_day date, p_at timestamptz, p_kind text DEFAULT NULL, p_id uuid DEFAULT NULL, p_marked timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_holder uuid; v_zone text; v_brand uuid;
BEGIN
  SELECT c.brand_id, public.loyalty_timezone(c.brand_id) INTO v_brand, v_zone FROM public.loyalty_cards c WHERE c.id = p_card_id;
  SELECT h.id INTO v_holder FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = p_account_id OFFSET 0) h WHERE h.card_id = p_card_id;
  RETURN EXISTS (SELECT 1 FROM public.loyalty_programs x WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing')
     AND p_day >= (x.started_at AT TIME ZONE v_zone)::date AND public.loyalty_earns_on(v_brand, x.last_earn_at, p_day, p_at, p_marked)
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_sources s WHERE s.program_id = x.id AND s.kind = p_kind AND s.subject_id = p_id AND s.stands)
     AND (x.stage = 'live' OR EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.program_id = x.id AND b.holder_id = v_holder))
     AND public.loyalty_counts_for(v_holder, x.id, p_event_id, p_ticket_type_id));
END $fn$;

-- The same for a guest with a history: checked in, counted somewhere, taken off
-- or refunded. True only if ticking them would add something. p_ask_who false
-- leaves out whether they may earn at all, for one answer that many share.
CREATE FUNCTION public.loyalty_can_stamp(p_card_id uuid, p_kind text, p_id uuid, p_account_id uuid, p_event_id uuid, p_ticket_type_id uuid, p_day date, p_at timestamptz, p_came_at timestamptz, p_ask_who boolean DEFAULT true) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; g public.loyalty_programs%ROWTYPE; f record; s record; v_owner uuid; v_holder uuid; v_moved boolean := false;
BEGIN
  IF p_came_at IS NULL THEN
    IF public.loyalty_spent(p_card_id, p_kind, p_id) OR NOT public.loyalty_can_tick(p_card_id, p_account_id, p_event_id, p_ticket_type_id, p_day, p_at, p_kind, p_id) THEN RETURN false; END IF;
    RETURN (SELECT NOT (x.paid > 0 AND x.kept = 0) FROM public.loyalty_facts(p_kind, p_id) x);
  END IF;
  -- Checked in: the worker decides. Most have counted already, so ask that first.
  IF NOT EXISTS (SELECT 1 FROM public.loyalty_programs x WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing') AND p_came_at >= x.started_at
      AND NOT EXISTS (SELECT 1 FROM public.loyalty_sources z WHERE z.program_id = x.id AND z.kind = p_kind AND z.subject_id = p_id AND (z.stands OR z.removed_at IS NOT NULL))) THEN RETURN false; END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = p_card_id;
  SELECT * INTO f FROM public.loyalty_facts(p_kind, p_id);
  IF c.host_left_at IS NOT NULL OR f.paid > 0 AND f.kept = 0 THEN RETURN false; END IF;
  -- Whoever held it at the check-in, as in loyalty_reconcile.
  f.account_id := COALESCE((SELECT q.account_id FROM public.loyalty_queue q WHERE q.subject_kind = p_kind AND q.subject_id = p_id AND q.action = 'earn'
    AND q.source = (extract(epoch FROM p_came_at) * 1000000)::bigint::text), f.account_id);
  -- Read outwards from the one check-in, as loyalty_reconcile does.
  SELECT (SELECT y.account_id FROM public.loyalty_holders y WHERE y.id = (SELECT v.holder_id FROM public.loyalty_visits v WHERE v.id = z.visit_id)), NOT bool_or(z.stands) AND NOT bool_or(z.removed_at IS NOT NULL) INTO v_owner, v_moved
    FROM public.loyalty_sources z WHERE z.kind = p_kind AND z.subject_id = p_id GROUP BY 1;
  v_moved := v_moved AND v_owner <> f.account_id;
  IF v_owner IS NULL OR v_moved THEN
    IF NOT COALESCE(v_moved, false) AND public.loyalty_spent(p_card_id, p_kind, p_id) THEN RETURN false; END IF;
    IF p_came_at >= c.clock_stopped_since OR EXISTS (SELECT 1 FROM public.loyalty_pauses z WHERE z.card_id = c.id AND p_came_at >= z.from_at AND p_came_at < z.to_at) THEN RETURN false; END IF;
    IF p_ask_who AND NOT public.loyalty_may_earn(c.brand_id, p_event_id, f.account_id) THEN RETURN false; END IF;
    v_owner := f.account_id;
  END IF;
  SELECT h.id INTO v_holder FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_owner OFFSET 0) h WHERE h.card_id = p_card_id;
  FOR g IN SELECT * FROM public.loyalty_programs x WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing') LOOP
    SELECT z.stands, z.removed_at, z.by_hand, z.checked_in_at INTO s FROM public.loyalty_sources z WHERE z.program_id = g.id AND z.kind = p_kind AND z.subject_id = p_id;
    IF NOT FOUND OR v_moved THEN
      IF public.loyalty_scan_counts(g, c.brand_id, v_holder, p_event_id, f.ticket_type_id, f.host_day, p_came_at) THEN RETURN true; END IF;
    ELSIF NOT s.stands AND s.removed_at IS NULL AND (s.by_hand OR p_came_at = s.checked_in_at OR public.loyalty_earns_on(c.brand_id, g.last_earn_at, f.host_day, p_came_at, p_came_at)) THEN RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END $fn$;

-- Everyone on an event's list, with can: would ticking them add something? The
-- list and the number on the host's card both read it from here. Guests in the
-- same position share one answer: those with no history who hold the same thing
-- on the same kind of ticket, and those checked in but not counted who were also
-- checked in on the same side of every date that matters. A list of thousands is
-- a few questions, and only someone with a history of their own is asked about.
-- why_not is for whoever is neither stamped nor to be ticked. A guest who has
-- blocked the host gets the same word as anyone else it doesn't count for, and
-- one of the team the same word as the rest of the team.
CREATE FUNCTION public.loyalty_night_guests(p_card_id uuid, p_event_id uuid, p_day date, p_at timestamptz)
RETURNS TABLE(ref text, kind text, id uuid, name text, account_id uuid, came boolean, stamped boolean, can boolean, why_not text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_zone text; v_all uuid[]; v_one boolean; v_first date;
BEGIN
  SELECT * INTO c FROM public.loyalty_cards x WHERE x.id = p_card_id;
  v_zone := public.loyalty_timezone(c.brand_id);
  v_all := ARRAY(SELECT x.id FROM public.loyalty_programs x WHERE x.card_id = p_card_id);
  v_first := (SELECT (min(x.started_at) AT TIME ZONE v_zone)::date FROM public.loyalty_programs x WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing'));
  -- With one date there is one day, whenever someone was checked in.
  v_one := (SELECT count(*) = 1 FROM public.event_dates d WHERE d.event_id = p_event_id);
  RETURN QUERY
  WITH q AS MATERIALIZED (SELECT * FROM public.loyalty_event_guests(p_event_id)),
  -- What each holds, gathered once for the whole list.
  b AS MATERIALIZED (SELECT h.account_id, (SELECT string_agg(concat_ws(' ', b.program_id, b.promise IS NULL, b.promise->'counts', b.ahead->-1 IS NULL, b.ahead->-1->'counts'), ',' ORDER BY b.program_id::text) FROM public.loyalty_balances b WHERE b.holder_id = h.id) AS holds
      FROM public.loyalty_holders h WHERE h.card_id = p_card_id AND h.account_id = ANY (ARRAY(SELECT q.account_id FROM q))),
  s AS MATERIALIZED (SELECT z.kind, z.subject_id, bool_or(z.stands) AS stands FROM public.loyalty_sources z WHERE z.subject_id = ANY (ARRAY(SELECT q.id FROM q)) GROUP BY 1, 2),
  t AS MATERIALIZED (SELECT z.kind, z.subject_id FROM q JOIN public.loyalty_counted z ON z.program_id = ANY (v_all) AND z.kind = q.kind AND z.subject_id = q.id GROUP BY 1, 2),
  -- Whose check-in it was, when the ticket has changed hands since.
  w AS MATERIALIZED (SELECT DISTINCT q.kind, q.id FROM q JOIN public.loyalty_queue z ON z.subject_kind = q.kind AND z.subject_id = q.id AND z.action = 'earn' AND z.account_id <> q.account_id WHERE q.came),
  f AS MATERIALIZED (SELECT q.*, COALESCE(q.own_day, p_day) AS day, COALESCE(b.holds, '') AS holds, COALESCE(s.stands, false) AS stamped,
      q.money_back OR s.subject_id IS NOT NULL OR t.subject_id IS NOT NULL OR w.id IS NOT NULL OR q.came AND NOT (v_one AND q.own_day IS NOT DISTINCT FROM CASE WHEN q.own_day IS NOT NULL THEN p_day END) AS known,
      CASE WHEN q.came THEN (SELECT string_agg(concat_ws(' ', x.id, q.came_at >= x.started_at, COALESCE(q.came_at >= x.new_people_until, false),
          CASE WHEN q.came_at >= x.last_earn_at THEN COALESCE(CASE WHEN (q.came_at AT TIME ZONE v_zone)::date - p_day > 30 THEN q.came_at::text END, (q.came_at AT TIME ZONE v_zone)::date::text) ELSE '' END), ',' ORDER BY x.id)
            || EXISTS (SELECT 1 FROM public.loyalty_pauses z WHERE z.card_id = p_card_id AND q.came_at >= z.from_at AND q.came_at < z.to_at)::text
          FROM public.loyalty_programs x WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing')) ELSE '' END AS side
      FROM q LEFT JOIN b ON b.account_id = q.account_id LEFT JOIN s ON s.kind = q.kind AND s.subject_id = q.id LEFT JOIN t ON t.kind = q.kind AND t.subject_id = q.id LEFT JOIN w ON w.kind = q.kind AND w.id = q.id),
  -- One plain text key for a position: quick to compare, whatever they hold.
  g AS MATERIALIZED (SELECT f.*, concat_ws('|', f.day, COALESCE(f.ticket_type_id::text, ''), f.side, f.holds) COLLATE "C" AS place FROM f),
  k AS MATERIALIZED (SELECT x.place, CASE WHEN x.side = '' THEN public.loyalty_can_tick(p_card_id, x.account_id, p_event_id, x.ticket_type_id, x.day, p_at)
          ELSE public.loyalty_can_stamp(p_card_id, x.kind, x.id, x.account_id, p_event_id, x.ticket_type_id, x.day, p_at, x.came_at, false) END AS can
      FROM (SELECT DISTINCT ON (g.place) g.* FROM g WHERE g.account_id IS NOT NULL AND (g.started OR g.came) AND NOT g.known ORDER BY g.place) x),
  m AS MATERIALIZED (SELECT x.* FROM public.loyalty_who_are(c.brand_id, p_event_id, ARRAY(SELECT DISTINCT g.account_id FROM g WHERE g.account_id IS NOT NULL)) x),
  a AS (SELECT g.ref, g.kind, g.id, g.name, g.account_id, g.came, g.stamped, g.started, g.day, m.team,
         -- In turn, so nothing slow is asked about someone already ruled out.
         CASE WHEN g.account_id IS NULL OR g.account_id = auth.uid() OR NOT (g.started OR g.came) OR c.clock_stopped_since IS NOT NULL OR m.may IS NOT TRUE THEN false
              WHEN g.known THEN public.loyalty_can_stamp(p_card_id, g.kind, g.id, g.account_id, p_event_id, g.ticket_type_id, g.day, p_at, g.came_at) ELSE COALESCE(k.can, false) END AS can
    FROM g LEFT JOIN k ON k.place = g.place LEFT JOIN m ON m.id = g.account_id)
  SELECT a.ref, a.kind, a.id, a.name, a.account_id, a.came, a.stamped, a.can,
         CASE WHEN a.stamped OR a.can THEN NULL WHEN a.account_id IS NULL THEN 'no_account' WHEN a.account_id = auth.uid() THEN 'own' WHEN NOT (a.started OR a.came) THEN 'not_yet'
              WHEN a.team THEN 'team' WHEN a.day < v_first THEN 'before_start' ELSE 'does_not_count' END FROM a;
END $fn$;

-- The night "Who came?" is about: the last one that began, and when asking stops: at the end of the seventh day after it.
CREATE FUNCTION public.loyalty_last_night(p_event_id uuid) RETURNS TABLE(event_date_id uuid, start_at timestamptz, end_at timestamptz, closes_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT d.id, d.start_at, d.end_at, public.loyalty_day_end(d.end_at + interval '7 days', public.loyalty_timezone((SELECT e.brand_id FROM public.events e WHERE e.id = p_event_id))) FROM public.event_dates d
   WHERE d.event_id = p_event_id AND d.status <> 'cancelled' AND d.start_at <= now() ORDER BY d.start_at DESC LIMIT 1
$fn$;

CREATE FUNCTION public.loyalty_host_view(p_brand_id uuid, p_role text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_currency text := public.loyalty_brand_currency(p_brand_id); v_programs jsonb; v_came jsonb := '[]'; v_total record; v_usual jsonb := public.loyalty_usual_spend(p_brand_id, v_currency); v_live boolean; v_name text; v_zone text := public.loyalty_timezone(p_brand_id); v_first date; v_since timestamptz; e record; v_n integer;
BEGIN
  SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  SELECT name INTO v_name FROM public.brands WHERE id = p_brand_id;
  SELECT COALESCE(jsonb_agg(public.loyalty_host_program(g.id, v_usual) ORDER BY g.stage = 'closed', g.kind DESC, g.created_at DESC), '[]'), bool_or(g.stage = 'live'),
         min(g.started_at) FILTER (WHERE g.stage IN ('live','stopped','closing'))
    INTO v_programs, v_live, v_since FROM public.loyalty_programs g WHERE g.card_id = c.id;
  v_first := (v_since AT TIME ZONE v_zone)::date;
  -- "Who came?", for the newest five nights where the list can still stamp
  -- someone. The number is everyone the list would let the host tick.
  FOR e IN SELECT x.id, x.title, n.start_at, w.day FROM public.events x CROSS JOIN LATERAL public.loyalty_last_night(x.id) n
             CROSS JOIN LATERAL (SELECT public.loyalty_host_day(x.id, n.event_date_id, NULL, n.start_at) AS day) w
            WHERE x.brand_id = p_brand_id AND x.deleted_at IS NULL AND x.event_type <> 'trip' AND x.status <> 'cancelled'
              -- Seven whole days are never more than nine: the rest are not worked out.
              AND x.id IN (SELECT d.event_id FROM public.event_dates d WHERE d.end_at > now() - interval '9 days' AND d.start_at <= now()) AND n.closes_at > now() AND n.end_at < now()
              ORDER BY n.start_at DESC, x.id LOOP
    -- One from before every program that is running can't add anything, unless someone was checked in since: a check-in goes by its own time.
    CONTINUE WHEN v_since IS NULL OR e.day < v_first AND NOT EXISTS (SELECT 1 FROM public.loyalty_event_guests(e.id) k WHERE k.came_at >= v_since);
    SELECT count(*) INTO v_n FROM public.loyalty_night_guests(c.id, e.id, e.day, e.start_at) q WHERE q.can AND NOT q.stamped;
    IF v_n > 0 THEN v_came := v_came || jsonb_build_object('eventId', e.id, 'title', e.title, 'on', e.day, 'waiting', v_n); END IF;
    EXIT WHEN jsonb_array_length(v_came) = 5;
  END LOOP;
  SELECT num, den INTO v_total FROM public.loyalty_card_share(p_brand_id, '{}', v_usual);
  RETURN jsonb_build_object('cardId', c.id, 'brandId', p_brand_id, 'brandName', COALESCE(v_name, c.brand_name), 'currency', COALESCE(c.currency, v_currency),
    'stepMinor', public.loyalty_step(COALESCE(c.currency, v_currency)),
    'look', COALESCE(public.loyalty_look(c.id), jsonb_build_object('photoUrl', (SELECT profile_photo_url FROM public.brands WHERE id = p_brand_id), 'color', NULL)),
    'on', public.loyalty_on(p_brand_id), 'paused', c.clock_stopped_since IS NOT NULL,
    'can', jsonb_build_object('edit', COALESCE(p_role IN ('brand_owner','brand_admin'), false), 'fix', COALESCE(p_role IN ('brand_owner','brand_admin','event_manager'), false), 'see', true),
    'people', (SELECT count(*) FROM public.loyalty_holders h WHERE h.card_id = c.id),
    'rewardsOwed', (SELECT COALESCE(sum((x.value->>'rewardsOwed')::bigint), 0) FROM jsonb_array_elements(v_programs) x),
    'owedWorthMinor', (SELECT COALESCE(sum((x.value->>'owedWorthMinor')::bigint), 0) FROM jsonb_array_elements(v_programs) x),
    'rewardsGiven', COALESCE(c.total_rewards_given, 0) + (SELECT COALESCE(sum(t.rewards), 0) FROM public.loyalty_tallies t WHERE t.card_id = c.id),
    'headStart', CASE WHEN c.head_start_asked_at IS NOT NULL THEN jsonb_build_object('people', c.head_start_people, 'given', c.head_start_given,
      'done', c.head_start_done_at IS NOT NULL, 'askedAt', c.head_start_asked_at) END,
    'headStartPeople', CASE WHEN v_live AND p_role IN ('brand_owner','brand_admin') AND (c.head_start_asked_at IS NULL OR c.head_start_done_at IS NOT NULL) THEN public.loyalty_head_start_people(c.id) ELSE 0 END,
    'openRequests', (SELECT count(*) FROM public.loyalty_requests q WHERE q.card_id = c.id AND q.answer IS NULL),
    'whoCame', v_came, 'usualSpend', v_usual, 'eventsPerMonth', public.loyalty_events_per_month(p_brand_id),
    'totalBackBps', div(20000 * v_total.num + v_total.den, 2 * v_total.den), 'programs', v_programs);
END $fn$;

CREATE FUNCTION public.loyalty_host_card(p_brand_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF NOT public.loyalty_may(p_brand_id, auth.uid(), 'see') THEN RETURN public.loyalty_refusal('not_allowed'); END IF;
  IF NOT public.loyalty_serving(p_brand_id) OR public.loyalty_step(public.loyalty_brand_currency(p_brand_id)) IS NULL THEN RETURN public.loyalty_refusal('off'); END IF;
  RETURN jsonb_build_object('ok', true, 'card', public.loyalty_host_view(p_brand_id, public.loyalty_role(p_brand_id, auth.uid())));
END $fn$;

-- ── Regulars ────────────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_person(p_holder_id uuid, p_full boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_build_object('holderId', h.id, 'name', public.loyalty_name(h.account_id),
      'photoUrl', (SELECT p.avatar_url FROM public.profiles p WHERE p.id = h.account_id),
      'visits', (SELECT count(DISTINCT v.host_day) FROM public.loyalty_visits v WHERE v.holder_id = h.id AND (SELECT bool_or(s.stands) FROM public.loyalty_sources s WHERE s.visit_id = v.id)),
      'firstVisitOn', h.first_visit_on, 'lastVisitOn', h.last_visit_on,
      'rewardsReady', (SELECT count(*) FROM public.loyalty_rewards r CROSS JOIN LATERAL public.loyalty_use_now(r.id) u WHERE r.holder_id = h.id AND r.state IN ('ready','held') AND u.can_use),
      'programs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('programId', g.id, 'kind', g.kind, 'round', b.round, 'have', GREATEST(b.amount, 0),
          'need', CASE WHEN g.kind = 'visits' THEN (b.promise->>'visitsNeeded')::bigint ELSE public.loyalty_low_price(v.rewards) END) ORDER BY g.kind DESC), '[]')
        FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id AND g.stage <> 'closed'
        JOIN public.loyalty_program_versions v ON v.id = CASE WHEN g.kind = 'points' THEN public.loyalty_version_for(g.id, NULL, h.account_id) ELSE public.loyalty_version_now(g.id) END WHERE b.holder_id = h.id))
    || CASE WHEN p_full THEN jsonb_build_object('history', public.loyalty_history(h.id, true),
      'rewards', (SELECT COALESCE(jsonb_agg(jsonb_build_object('rewardId', r.id, 'title', r.reward->>'title', 'state', u.state, 'canUse', u.can_use, 'reason', u.reason, 'nextOn', u.next_on, 'usedOn', public.loyalty_used_on(r.id), 'usedAt', r.used_at,
          'endsOn', d.ends_on, 'expiresAt', public.loyalty_day_end(d.ends_on::timestamp AT TIME ZONE d.zone, d.zone)) ORDER BY r.created_at DESC), '[]')
        FROM (SELECT * FROM public.loyalty_rewards q WHERE q.holder_id = h.id AND public.loyalty_reward_now(q) <> 'released' ORDER BY q.created_at DESC LIMIT 50) r CROSS JOIN LATERAL public.loyalty_use_now(r.id) u
        CROSS JOIN LATERAL (SELECT public.loyalty_reward_ends_on(r.id) AS ends_on, public.loyalty_timezone((SELECT c.brand_id FROM public.loyalty_cards c WHERE c.id = h.card_id)) AS zone) d)) ELSE '{}'::jsonb END
    FROM public.loyalty_holders h WHERE h.id = p_holder_id
$fn$;

CREATE FUNCTION public.loyalty_people(p_brand_id uuid, p_after text DEFAULT NULL, p_search text DEFAULT NULL, p_holder_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_card uuid; v_day date; v_id uuid; v_ids uuid[]; v_last public.loyalty_holders%ROWTYPE; v_person jsonb; v_search text := NULLIF(btrim(left(p_search, 60)), '');
BEGIN
  IF NOT public.loyalty_may(p_brand_id, auth.uid(), 'see') THEN RETURN public.loyalty_refusal('not_allowed'); END IF;
  IF NOT public.loyalty_serving(p_brand_id) THEN RETURN public.loyalty_refusal('off'); END IF;
  SELECT id INTO v_card FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  IF p_holder_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_holders WHERE id = p_holder_id AND card_id = v_card) THEN RETURN public.loyalty_refusal('not_available'); END IF;
    v_person := public.loyalty_person(p_holder_id, true);
  END IF;
  IF p_after IS NOT NULL THEN
    IF p_after !~ '^\d{4}-\d{2}-\d{2}\|[0-9a-f-]{36}$' THEN RETURN public.loyalty_refusal('bad_request'); END IF;
    v_day := split_part(p_after, '|', 1)::date; v_id := split_part(p_after, '|', 2)::uuid;
  END IF;
  v_ids := ARRAY(SELECT h.id FROM public.loyalty_holders h WHERE h.card_id = v_card
     AND (v_id IS NULL OR (COALESCE(h.last_visit_on, 'epoch'::date), h.id) < (v_day, v_id))
     AND (v_search IS NULL OR public.loyalty_name(h.account_id) ILIKE '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%')
   ORDER BY COALESCE(h.last_visit_on, 'epoch'::date) DESC, h.id DESC LIMIT 51);
  IF cardinality(v_ids) = 51 THEN SELECT * INTO v_last FROM public.loyalty_holders WHERE id = v_ids[50]; END IF;
  RETURN jsonb_build_object('ok', true,
    'people', (SELECT COALESCE(jsonb_agg(public.loyalty_person(x.id, false) ORDER BY x.n), '[]') FROM unnest(v_ids[1:50]) WITH ORDINALITY x(id, n)),
    'next', CASE WHEN v_last.id IS NOT NULL THEN COALESCE(v_last.last_visit_on, 'epoch'::date) || '|' || v_last.id END, 'person', v_person);
EXCEPTION WHEN data_exception THEN RETURN public.loyalty_refusal('bad_request');
END $fn$;

-- ── By hand ─────────────────────────────────────────────────────────────────
-- Counts one ticket or RSVP as if it had been checked in, without touching it.
CREATE FUNCTION public.loyalty_tick(p_card_id uuid, p_account_id uuid, p_kind text, p_id uuid, p_day date, p_at timestamptz, p_by uuid, p_reason text, p_marked timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE h public.loyalty_holders%ROWTYPE; g record; v_type uuid; v_event uuid; v_back boolean; v_n integer := 0; v_brand uuid := (SELECT c.brand_id FROM public.loyalty_cards c WHERE c.id = p_card_id); v_zone text := public.loyalty_timezone(v_brand);
BEGIN
  IF public.loyalty_spent(p_card_id, p_kind, p_id) THEN RETURN false; END IF;
  PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = p_card_id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
  SELECT f.ticket_type_id, f.event_id, f.paid > 0 AND f.kept = 0 INTO v_type, v_event, v_back FROM public.loyalty_facts(p_kind, p_id) f;
  -- Refunded in full: it would never stand.
  IF v_back OR NOT public.loyalty_can_tick(p_card_id, p_account_id, v_event, v_type, p_day, p_at, p_kind, p_id, p_marked) THEN RETURN false; END IF;
  h := public.loyalty_hold_card(p_card_id, p_account_id);
  FOR g IN SELECT x.*, b.id AS balance_id
             FROM public.loyalty_programs x LEFT JOIN public.loyalty_balances b ON b.program_id = x.id AND b.holder_id = h.id
            WHERE x.card_id = p_card_id AND x.stage IN ('live','stopped','closing') AND public.loyalty_earns_on(v_brand, x.last_earn_at, p_day, p_at, p_marked) AND p_day >= (x.started_at AT TIME ZONE v_zone)::date LOOP
    CONTINUE WHEN g.balance_id IS NULL AND g.stage <> 'live' OR NOT public.loyalty_counts_for(h.id, g.id, v_event, v_type);
    INSERT INTO public.loyalty_sources(visit_id, program_id, kind, subject_id, event_id, checked_in_at, by_hand, by_user, reason, stands)
    VALUES (public.loyalty_open_visit(h.id, g.id, p_day), g.id, p_kind, p_id, v_event, p_at, true, p_by, p_reason, false)
    ON CONFLICT (program_id, kind, subject_id) DO UPDATE SET by_hand = true, by_user = EXCLUDED.by_user, reason = EXCLUDED.reason, removed_at = NULL WHERE NOT public.loyalty_sources.stands;
    IF FOUND THEN v_n := v_n + 1; END IF;
  END LOOP;
  IF v_n > 0 THEN PERFORM public.loyalty_reconcile(p_kind, p_id); END IF;
  RETURN v_n > 0;
END $fn$;

CREATE FUNCTION public.loyalty_day_has_stamp(p_holder_id uuid, p_day date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.loyalty_visits v WHERE v.holder_id = p_holder_id AND v.host_day = p_day AND (SELECT bool_or(s.stands) FROM public.loyalty_sources s WHERE s.visit_id = v.id))
$fn$;

-- Adds one day. A ticket or RSVP of theirs that day brings its points; with
-- nothing behind it, it is a plain visit. p_asked is when the guest asked for it.
CREATE FUNCTION public.loyalty_add_day(p_holder_id uuid, p_day date, p_by uuid, p_reason text, p_asked timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE h public.loyalty_holders%ROWTYPE; c public.loyalty_cards%ROWTYPE; x record; g record; v_in_time boolean; v_marked timestamptz; v_any boolean := false; v_spent boolean := false; v_new uuid := gen_random_uuid(); v_visit uuid; v_at timestamptz; v_today date; v_zone text; v_last date;
BEGIN
  SELECT * INTO h FROM public.loyalty_holders WHERE id = p_holder_id;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = h.card_id;
  v_zone := public.loyalty_timezone(c.brand_id);
  IF c.clock_stopped_since IS NOT NULL THEN PERFORM public.loyalty_refuse('clock_stopped'); END IF;
  PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
  PERFORM public.loyalty_lock_account(h.account_id);
  SELECT * INTO h FROM public.loyalty_holders WHERE id = p_holder_id FOR UPDATE;
  -- From the program's first day, 90 days back at most, never ahead. A guest who
  -- asked in time doesn't lose out to a slow answer.
  v_today := (now() AT TIME ZONE v_zone)::date;
  IF p_day > v_today THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  v_in_time := public.loyalty_asked_in_time(c.brand_id, p_day, p_asked);
  v_marked := CASE WHEN v_in_time THEN p_asked ELSE now() END;
  IF p_day < v_today - 90 AND NOT v_in_time THEN PERFORM public.loyalty_refuse('too_late'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing') AND p_day >= (p.started_at AT TIME ZONE v_zone)::date) THEN
    PERFORM public.loyalty_refuse(CASE WHEN EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing')) THEN 'before_start' ELSE 'wrong_stage' END);
  END IF;
  IF public.loyalty_day_has_stamp(h.id, p_day) THEN PERFORM public.loyalty_refuse('day_taken'); END IF;
  v_at := LEAST(now(), (p_day + time '20:00') AT TIME ZONE public.loyalty_timezone(c.brand_id));
  -- Something a manager took off that day goes back on.
  FOR x IN SELECT DISTINCT s.kind, s.subject_id FROM public.loyalty_visits v CROSS JOIN LATERAL (SELECT * FROM public.loyalty_sources y WHERE y.visit_id = v.id OFFSET 0) s WHERE v.holder_id = h.id AND v.host_day = p_day AND s.removed_at IS NOT NULL LOOP
    UPDATE public.loyalty_sources s SET removed_at = NULL, by_hand = true, by_user = p_by, reason = p_reason, stands = (s.kind = 'hand') FROM public.loyalty_programs p
     WHERE s.kind = x.kind AND s.subject_id = x.subject_id AND p.id = s.program_id AND p.stage IN ('live','stopped','closing') AND public.loyalty_earns_on(c.brand_id, p.last_earn_at, p_day, v_at, v_marked);
    CONTINUE WHEN NOT FOUND;
    IF x.kind = 'hand' THEN PERFORM public.loyalty_settle_visit(s.visit_id) FROM (SELECT DISTINCT visit_id FROM public.loyalty_sources WHERE kind = 'hand' AND subject_id = x.subject_id) s;
    ELSE PERFORM public.loyalty_reconcile(x.kind, x.subject_id); END IF;
    v_any := true;
  END LOOP;
  IF NOT v_any THEN
    FOR x IN SELECT 'ticket' AS kind, t.id FROM public.events e JOIN public.tickets t ON t.event_id = e.id JOIN public.orders o ON o.id = t.order_id
              WHERE e.brand_id = c.brand_id AND e.event_type <> 'trip' AND t.status IN ('valid','used') AND public.issue_3281_order_admits(o.payment_status, o.cancelled_at)
                AND CASE WHEN t.transfer_state = 'claimed' THEN t.holder_user_id ELSE o.buyer_user_id END = h.account_id
                AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND public.loyalty_host_day(e.id, d.id, o.booked_start_at, d.start_at) = p_day AND (o.event_date_id IS NULL OR o.event_date_id = d.id))
             UNION ALL
             SELECT 'rsvp', r.id FROM public.events e JOIN public.event_rsvps r ON r.event_id = e.id AND r.user_id = h.account_id AND r.rsvp_status = 'going'
              WHERE e.brand_id = c.brand_id AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND public.loyalty_host_day(e.id, d.id, NULL, d.start_at) = p_day) LIMIT 20 LOOP
      -- One that already counted, or was taken off, on another day is not this day's.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.loyalty_visits y WHERE y.id = ANY (ARRAY(SELECT z.visit_id FROM public.loyalty_sources z WHERE z.kind = x.kind AND z.subject_id = x.id AND (z.stands OR z.removed_at IS NOT NULL)))
        AND y.holder_id = h.id AND y.host_day <> p_day);
      v_spent := v_spent OR public.loyalty_spent(c.id, x.kind, x.id);
      v_any := public.loyalty_tick(c.id, h.account_id, x.kind, x.id, p_day, v_at, p_by, p_reason, v_marked) OR v_any;
    END LOOP;
  END IF;
  IF NOT v_any OR NOT public.loyalty_day_has_stamp(h.id, p_day) THEN
    -- That night already counted, on a card that is gone or in a head start.
    IF v_spent THEN PERFORM public.loyalty_refuse('day_taken'); END IF;
    v_any := false;
    FOR g IN SELECT p.id, p.kind FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing') AND public.loyalty_earns_on(c.brand_id, p.last_earn_at, p_day, v_at, v_marked)
        AND p_day >= (p.started_at AT TIME ZONE v_zone)::date AND (p.stage = 'live' OR EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.program_id = p.id AND b.holder_id = h.id))
        AND (p.kind = 'visits' OR NOT EXISTS (SELECT 1 FROM public.loyalty_programs q WHERE q.card_id = c.id AND q.kind = 'visits' AND q.stage IN ('live','stopped','closing')
          AND p_day >= (q.started_at AT TIME ZONE v_zone)::date)) LOOP
      v_visit := public.loyalty_open_visit(h.id, g.id, p_day);
      INSERT INTO public.loyalty_sources(visit_id, program_id, kind, subject_id, checked_in_at, by_hand, by_user, reason) VALUES (v_visit, g.id, 'hand', v_new, v_at, true, p_by, p_reason);
      PERFORM public.loyalty_settle_visit(v_visit);
      v_any := true;
    END LOOP;
    IF NOT v_any THEN
      -- Why not, in words the host can act on.
      SELECT max(public.loyalty_last_on(c.brand_id, p.last_earn_at)) INTO v_last FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage = 'closing'
         AND p_day >= (p.started_at AT TIME ZONE v_zone)::date AND NOT public.loyalty_earns_on(c.brand_id, p.last_earn_at, p_day, v_at, v_marked);
      IF p_day > v_last THEN
        PERFORM public.loyalty_refuse('too_late', jsonb_build_object('message', format('The last day to earn was %s, so a later visit can’t be added.', public.loyalty_day_words(v_last))));
      ELSIF v_last IS NOT NULL THEN
        PERFORM public.loyalty_refuse('too_late', jsonb_build_object('message', format('The last day to earn was %s. A visit up to then can be added for 30 days after the visit.', public.loyalty_day_words(v_last))));
      END IF;
      PERFORM public.loyalty_refuse('wrong_stage');
    END IF;
  END IF;
  PERFORM public.loyalty_visit_dates(h.id);
  PERFORM public.loyalty_settle_holds();
END $fn$;

CREATE FUNCTION public.loyalty_remove_day(p_holder_id uuid, p_day date, p_by uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE x record;
BEGIN
  PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = (SELECT h.card_id FROM public.loyalty_holders h WHERE h.id = p_holder_id) AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
  PERFORM public.loyalty_lock_account((SELECT account_id FROM public.loyalty_holders WHERE id = p_holder_id));
  PERFORM 1 FROM public.loyalty_holders WHERE id = p_holder_id FOR UPDATE;
  IF NOT public.loyalty_day_has_stamp(p_holder_id, p_day) THEN PERFORM public.loyalty_refuse('nothing_that_day'); END IF;
  UPDATE public.loyalty_sources SET removed_at = now(), stands = false, by_user = p_by, reason = p_reason
   WHERE visit_id = ANY (ARRAY(SELECT v.id FROM public.loyalty_visits v WHERE v.holder_id = p_holder_id AND v.host_day = p_day)) AND stands;
  FOR x IN SELECT id FROM public.loyalty_visits WHERE holder_id = p_holder_id AND host_day = p_day LOOP PERFORM public.loyalty_settle_visit(x.id); END LOOP;
  PERFORM public.loyalty_visit_dates(p_holder_id);
  PERFORM public.loyalty_settle_holds();
END $fn$;

CREATE FUNCTION public.loyalty_entry_by_hand_once(p_holder_id uuid, p_action text, p_on date, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); h public.loyalty_holders%ROWTYPE; v_brand uuid; v_reason text := NULLIF(btrim(left(p_reason, 200)), ''); v_words text; v_code text; v_more text;
BEGIN
  SELECT x.* INTO h FROM public.loyalty_holders x WHERE x.id = p_holder_id;
  SELECT brand_id INTO v_brand FROM public.loyalty_cards WHERE id = h.card_id;
  IF NOT public.loyalty_may(v_brand, v_user, 'fix') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF NOT public.loyalty_serving(v_brand) THEN PERFORM public.loyalty_refuse('off'); END IF;
  IF h.account_id = v_user THEN PERFORM public.loyalty_refuse('own_card'); END IF;
  IF v_reason IS NULL THEN PERFORM public.loyalty_refuse('no_reason'); END IF;
  IF p_on IS NULL OR p_action IS NULL OR p_action NOT IN ('add','remove') THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  IF p_action = 'add' THEN
    PERFORM public.loyalty_add_day(h.id, p_on, v_user, v_reason);
    v_words := public.loyalty_progress_words(h.id, p_on);
    IF v_words IS NOT NULL THEN
      PERFORM public.loyalty_say(h.account_id, h.card_id, CASE WHEN v_words LIKE '+%' THEN 'points_added' ELSE 'stamp_added' END, h.card_id::text || ':' || p_on,
        CASE WHEN v_words LIKE '+%' THEN 'Points added' ELSE 'Stamp added' END, v_words, 'Your visit was added to a loyalty card.');
    END IF;
  ELSE
    PERFORM public.loyalty_remove_day(h.id, p_on, v_user, v_reason);
  END IF;
  RETURN jsonb_build_object('ok', true, 'person', public.loyalty_person(h.id, true));
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- "Who came last night?" for 7 days after it ends.
CREATE FUNCTION public.loyalty_attendance_once(p_event_id uuid, p_refs text[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); e public.events%ROWTYPE; n record; c public.loyalty_cards%ROWTYPE; q record; v_added integer := 0; v_day date; v_code text; v_more text;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id;
  IF NOT public.loyalty_may(e.brand_id, v_user, 'fix') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = e.brand_id;
  IF c.id IS NULL OR NOT public.loyalty_serving(e.brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
  SELECT * INTO n FROM public.loyalty_last_night(e.id);
  IF n.event_date_id IS NULL OR e.event_type = 'trip' OR e.deleted_at IS NOT NULL OR e.status = 'cancelled' THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  IF n.closes_at <= now() THEN PERFORM public.loyalty_refuse('too_late'); END IF;
  IF cardinality(p_refs) > 500 THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  IF p_refs IS NOT NULL AND c.clock_stopped_since IS NOT NULL THEN PERFORM public.loyalty_refuse('clock_stopped'); END IF;
  v_day := public.loyalty_host_day(e.id, n.event_date_id, NULL, n.start_at);
  FOR q IN SELECT x.* FROM public.loyalty_event_guests(e.id) x WHERE x.ref = ANY (p_refs) AND x.account_id IS NOT NULL AND x.account_id <> v_user AND (x.started OR x.came) ORDER BY x.account_id, x.ref LOOP
    CONTINUE WHEN NOT public.loyalty_may_earn(e.brand_id, e.id, q.account_id);
    IF q.came THEN PERFORM public.loyalty_reconcile(q.kind, q.id);
    ELSIF public.loyalty_tick(c.id, q.account_id, q.kind, q.id, COALESCE(q.own_day, v_day), n.start_at, v_user, 'Ticked by the host') THEN
      v_added := v_added + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'attendance', jsonb_build_object('eventId', e.id, 'title', e.title, 'on', v_day, 'closesOn', (n.closes_at AT TIME ZONE public.loyalty_timezone(e.brand_id))::date, 'closesAt', n.closes_at, 'added', v_added,
    'guests', (SELECT COALESCE(jsonb_agg(jsonb_build_object('ref', x.ref, 'name', x.name, 'checkedIn', x.came,
        'stamped', x.stamped, 'canStamp', x.can, 'whyNot', x.why_not) ORDER BY x.came, lower(x.name), x.ref), '[]')
      FROM public.loyalty_night_guests(c.id, e.id, v_day, n.start_at) x)));
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- "Missing a stamp?"
CREATE FUNCTION public.loyalty_request_once(p_action text, p_card_id uuid DEFAULT NULL, p_on date DEFAULT NULL, p_words text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL, p_answer text DEFAULT NULL, p_brand_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); h public.loyalty_holders%ROWTYPE; c public.loyalty_cards%ROWTYPE; q public.loyalty_requests%ROWTYPE; v_today date; v_words text; v_code text; v_more text;
BEGIN
  IF v_user IS NULL THEN PERFORM public.loyalty_refuse('not_signed_in'); END IF;
  IF p_action = 'ask' THEN
    -- Programs first, so none can close between the check and the question.
    PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = p_card_id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
    PERFORM public.loyalty_lock_account(v_user);
    SELECT * INTO h FROM public.loyalty_holders WHERE id = (SELECT mine.id FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_user OFFSET 0) mine WHERE mine.card_id = p_card_id) FOR UPDATE;
    SELECT * INTO c FROM public.loyalty_cards WHERE id = h.card_id;
    IF h.id IS NULL OR c.host_left_at IS NOT NULL OR NOT public.loyalty_serving(c.brand_id) THEN PERFORM public.loyalty_refuse('not_available'); END IF;
    v_today := (now() AT TIME ZONE public.loyalty_timezone(c.brand_id))::date;
    IF p_on IS NULL OR p_on > v_today THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    IF p_on < v_today - 30 THEN PERFORM public.loyalty_refuse('too_late'); END IF;
    IF public.loyalty_day_has_stamp(h.id, p_on) THEN PERFORM public.loyalty_refuse('day_taken'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing')) THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
    INSERT INTO public.loyalty_requests(account_id, card_id, visit_on, words) VALUES (v_user, c.id, p_on, NULLIF(btrim(left(p_words, 200)), ''))
    ON CONFLICT (account_id, card_id, visit_on) WHERE answer IS NULL DO NOTHING;
    IF NOT FOUND THEN PERFORM public.loyalty_refuse('already_asked'); END IF;
    PERFORM public.loyalty_say_host(c.id, 'question', c.id::text || ':' || current_date, 'A guest has a question', 'Someone thinks a stamp is missing from their loyalty card.');
    RETURN jsonb_build_object('ok', true, 'requests', public.loyalty_requests_for(c.id, v_user, false));
  ELSIF p_action = 'list' THEN
    IF NOT public.loyalty_may(p_brand_id, v_user, 'fix') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
    IF NOT public.loyalty_serving(p_brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
    SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;
    RETURN jsonb_build_object('ok', true, 'requests', public.loyalty_requests_for(c.id, NULL, true));
  ELSIF p_action = 'answer' THEN
    SELECT * INTO q FROM public.loyalty_requests WHERE id = p_request_id;
    SELECT * INTO c FROM public.loyalty_cards WHERE id = q.card_id;
    IF NOT public.loyalty_may(c.brand_id, v_user, 'fix') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
    IF NOT public.loyalty_serving(c.brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
    IF q.account_id = v_user THEN PERFORM public.loyalty_refuse('own_card'); END IF;
    IF p_answer IS NULL OR p_answer NOT IN ('added','not_found') THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
    PERFORM public.loyalty_lock_account(q.account_id);
    SELECT * INTO h FROM public.loyalty_holders WHERE id = (SELECT mine.id FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = q.account_id OFFSET 0) mine WHERE mine.card_id = c.id) FOR UPDATE;
    SELECT * INTO q FROM public.loyalty_requests WHERE id = p_request_id FOR UPDATE;
    IF q.answer IS NOT NULL THEN PERFORM public.loyalty_refuse('already_answered'); END IF;
    IF p_answer = 'added' AND NOT public.loyalty_day_has_stamp(h.id, q.visit_on) THEN PERFORM public.loyalty_add_day(h.id, q.visit_on, v_user, 'The guest asked', q.created_at); END IF;
    UPDATE public.loyalty_requests SET answer = p_answer, answered_by = v_user, answered_at = now() WHERE id = q.id;
    SELECT format('Added. That’s %s of %s.', b.amount, b.promise->>'visitsNeeded') INTO v_words FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id AND g.kind = 'visits' AND g.stage <> 'closed'
     WHERE b.holder_id = h.id AND b.amount > 0;
    PERFORM public.loyalty_say(q.account_id, c.id, 'request_answered', q.id::text, CASE WHEN p_answer = 'added' THEN 'Stamp added' ELSE 'About your missing stamp' END,
      CASE WHEN p_answer = 'added' THEN COALESCE(v_words, 'Added to your card.') ELSE format('%s couldn’t find that visit.', c.brand_name) END, 'You have an answer about a loyalty card.');
    RETURN jsonb_build_object('ok', true, 'requests', public.loyalty_requests_for(c.id, NULL, true));
  END IF;
  PERFORM public.loyalty_refuse('bad_request');
EXCEPTION WHEN SQLSTATE 'LY001' THEN
  GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
  RETURN public.loyalty_refusal(v_code, v_more);
END $fn$;

-- ── Mingla Admin ────────────────────────────────────────────────────────────
-- Always with a reason, always logged.
CREATE FUNCTION public.loyalty_admin_once(p_action text, p_reason text, p_brand_id uuid DEFAULT NULL, p_args jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_user uuid := auth.uid(); c public.loyalty_cards%ROWTYPE; r public.loyalty_rewards%ROWTYPE; h public.loyalty_holders%ROWTYPE; v_reason text := NULLIF(btrim(p_reason), ''); v_code text; v_more text;
  v_search text := btrim(left(p_args->>'search', 60)); v_people jsonb; v_usual jsonb; v_num numeric; v_den numeric;
BEGIN
  IF v_user IS NULL OR NOT public.is_admin_user() THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  -- Partners may look. Only Mingla's own admins change anything.
  IF p_action IS DISTINCT FROM 'look_up' AND NOT EXISTS (SELECT 1 FROM public.admin_users a JOIN auth.users u ON u.email = a.email
      WHERE u.id = v_user AND a.status = 'active' AND a.role IN ('owner','admin')) THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF v_reason IS NULL THEN PERFORM public.loyalty_refuse('no_reason'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brands WHERE id = p_brand_id) AND NOT EXISTS (SELECT 1 FROM public.loyalty_cards WHERE brand_id = p_brand_id) THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  PERFORM public.admin_write_audit('loyalty.' || p_action, 'brand', p_brand_id::text, v_reason, jsonb_build_object('args', p_args));
  IF p_action IN ('switch','stop_new_people','resume','stop_clock','start_clock') THEN PERFORM public.loyalty_lock_card(c.id); END IF;
  IF p_action = 'switch' THEN
    IF COALESCE(p_args->>'phase', '') NOT IN ('dark','pilot','ga') THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (p_brand_id, 'loyalty', p_args->>'phase')
    ON CONFLICT (brand_id, program) DO UPDATE SET phase = EXCLUDED.phase, updated_at = now();
    IF c.id IS NOT NULL THEN PERFORM public.loyalty_care_card(c.id); END IF;
  ELSIF p_action <> 'look_up' AND c.id IS NULL THEN PERFORM public.loyalty_refuse('not_available');
  ELSIF p_action = 'stop_new_people' THEN
    -- What the host had stopped is remembered, and one that is closing stays
    -- stopped if the closing is called off.
    UPDATE public.loyalty_programs SET stage = CASE stage WHEN 'live' THEN 'stopped' ELSE stage END, closing_from = CASE closing_from WHEN 'live' THEN 'stopped' ELSE closing_from END,
           host_stopped = CASE stopped_by WHEN 'mingla' THEN host_stopped ELSE COALESCE(stopped_by = 'host', false) END, stopped_by = 'mingla',
           new_people_until = CASE stage WHEN 'live' THEN now() ELSE new_people_until END, lock_version = lock_version + 1, updated_at = now()
     WHERE card_id = c.id AND stage IN ('live','stopped','closing');
  ELSIF p_action = 'resume' THEN
    v_usual := public.loyalty_usual_spend(p_brand_id, public.loyalty_brand_currency(p_brand_id));
    SELECT num, den INTO v_num, v_den FROM public.loyalty_card_share(p_brand_id, '{}', v_usual);
    -- Each goes back to where it was: stopped by the host, closing, or live.
    UPDATE public.loyalty_programs SET stopped_by = 'host', host_stopped = false, lock_version = lock_version + 1, updated_at = now() WHERE card_id = c.id AND stopped_by = 'mingla' AND host_stopped;
    UPDATE public.loyalty_programs SET closing_from = 'live', stopped_by = NULL, lock_version = lock_version + 1, updated_at = now() WHERE card_id = c.id AND stage = 'closing' AND stopped_by IN ('refusals','mingla');
    UPDATE public.loyalty_programs SET stage = 'live', stopped_by = NULL, new_people_until = NULL, lock_version = lock_version + 1, updated_at = now()
     WHERE card_id = c.id AND stage = 'stopped' AND stopped_by IN ('refusals','mingla');
    IF FOUND THEN PERFORM public.loyalty_must_fit(p_brand_id, v_usual, v_num, v_den); END IF;
    UPDATE public.loyalty_cards SET refusals_from = now(), updated_at = now() WHERE id = c.id;
  ELSIF p_action = 'stop_clock' THEN
    PERFORM public.loyalty_stop_clock(c.id);
  ELSIF p_action = 'start_clock' THEN
    PERFORM public.loyalty_start_clock(c.id);
  ELSIF p_action IN ('add_visit','remove_visit') THEN
    SELECT * INTO h FROM public.loyalty_holders WHERE id = (p_args->>'holderId')::uuid AND card_id = c.id;
    IF h.id IS NULL OR p_args->>'on' IS NULL THEN PERFORM public.loyalty_refuse('not_available'); END IF;
    IF h.account_id = v_user THEN PERFORM public.loyalty_refuse('own_card'); END IF;
    IF p_action = 'add_visit' THEN PERFORM public.loyalty_add_day(h.id, (p_args->>'on')::date, v_user, 'Mingla: ' || left(v_reason, 180));
    ELSE PERFORM public.loyalty_remove_day(h.id, (p_args->>'on')::date, v_user, 'Mingla: ' || left(v_reason, 180)); END IF;
  ELSIF p_action = 'uphold_missing' THEN
    PERFORM public.loyalty_lock_account((SELECT x.account_id FROM public.loyalty_holders x WHERE x.id = (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = (p_args->>'rewardId')::uuid) AND x.card_id = c.id));
    SELECT x.* INTO h FROM public.loyalty_holders x WHERE x.id = (SELECT y.holder_id FROM public.loyalty_rewards y WHERE y.id = (p_args->>'rewardId')::uuid) AND x.card_id = c.id FOR UPDATE;
    SELECT * INTO r FROM public.loyalty_rewards WHERE id = (p_args->>'rewardId')::uuid AND missing_at IS NOT NULL AND state = 'used';
    IF h.id IS NULL OR r.id IS NULL THEN PERFORM public.loyalty_refuse('not_available'); END IF;
    IF h.account_id = v_user THEN PERFORM public.loyalty_refuse('own_card'); END IF;
    PERFORM public.loyalty_put_back(r.id, 'upheld', v_user, NULL, left(v_reason, 200));
    IF EXISTS (SELECT 1 FROM public.loyalty_rewards x WHERE x.id = r.id AND x.state <> 'taken_back') THEN
    PERFORM public.loyalty_say(h.account_id, c.id, 'cant_give', r.id::text || ':upheld:' || extract(epoch FROM r.missing_at)::bigint, 'Your reward is back',
      CASE WHEN r.points_price IS NULL THEN format('Back on your card: %s, until %s.', public.loyalty_mid(r.reward->>'title'),
        public.loyalty_day_words(public.loyalty_reward_ends_on(r.id)))
      ELSE 'The points you used are back on your card.' END,
      'A reward is back on one of your loyalty cards.', ARRAY['push'], jsonb_build_object('rewardId', r.id));
    END IF;
  ELSIF p_action IS DISTINCT FROM 'look_up' THEN PERFORM public.loyalty_refuse('bad_request');
  ELSIF v_search IS NOT NULL THEN
    -- Finding one guest by name: enough to pick the right one, and no more.
    IF char_length(v_search) < 2 THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('holderId', x.id, 'name', x.name, 'lastVisitOn', x.last_visit_on,
        'visits', (SELECT count(DISTINCT v.host_day) FROM public.loyalty_visits v WHERE v.holder_id = x.id AND (SELECT bool_or(s.stands) FROM public.loyalty_sources s WHERE s.visit_id = v.id)))
        ORDER BY x.last_visit_on DESC NULLS LAST, x.id), '[]') INTO v_people
      FROM (SELECT y.id, y.last_visit_on, n.name FROM public.loyalty_holders y CROSS JOIN LATERAL (SELECT public.loyalty_name(y.account_id) AS name) n
             WHERE y.card_id = c.id AND n.name ILIKE '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%'
             ORDER BY y.last_visit_on DESC NULLS LAST, y.id LIMIT 20) x;
  END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  RETURN jsonb_build_object('ok', true, 'brandId', p_brand_id, 'people', v_people, 'phase', (SELECT phase FROM public.program_brand_rollouts WHERE brand_id = p_brand_id AND program = 'loyalty'),
    'flagOn', public.loyalty_flag(), 'clockStoppedSince', c.clock_stopped_since, 'card', CASE WHEN c.id IS NOT NULL THEN public.loyalty_host_view(p_brand_id, NULL) END,
    'refused', (SELECT COALESCE(jsonb_agg(jsonb_build_object('rewardId', e.reward_id, 'title', x.reward->>'title', 'kind', e.kind, 'at', e.created_at, 'note', e.note) ORDER BY e.id DESC), '[]')
      FROM public.loyalty_reward_events e CROSS JOIN LATERAL (SELECT * FROM public.loyalty_rewards y WHERE y.id = e.reward_id OFFSET 0) x WHERE e.card_id = c.id AND e.created_at > now() - interval '30 days'
       AND (e.kind IN ('refused','missing') OR e.kind = 'lapsed' AND e.event_id IS NOT NULL)),
    'alerts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', a.kind, 'about', a.about, 'at', a.created_at) ORDER BY a.id DESC), '[]') FROM (SELECT * FROM public.loyalty_alerts WHERE brand_id = p_brand_id ORDER BY id DESC LIMIT 50) a),
    'queue', (SELECT jsonb_build_object('waiting', count(*), 'stuck', count(*) FILTER (WHERE tries >= 5)) FROM public.loyalty_queue WHERE brand_id = p_brand_id AND done_at IS NULL));
EXCEPTION
  WHEN SQLSTATE 'LY001' THEN
    GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
    RETURN public.loyalty_refusal(v_code, v_more);
  WHEN data_exception THEN RETURN public.loyalty_refusal('bad_request');
END $fn$;

-- ── One more go ─────────────────────────────────────────────────────────────
-- Every call that changes something runs its _once twin. If two people collide
-- the database undoes one of them whole; that one waits a moment and runs
-- again, up to three times, and only then says so. Nobody sees a raw error.
CREATE FUNCTION public.loyalty_program_save(p_brand_id uuid, p_program jsonb, p_expected integer DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2000ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_program_save_once(p_brand_id, p_program, p_expected, p_preview);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_program_stage(p_program_id uuid, p_action text, p_expected integer DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2000ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_program_stage_once(p_program_id, p_action, p_expected, p_preview);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_door_card(p_event_id uuid, p_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1000ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_door_card_once(p_event_id, p_ref);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_reward_use(p_reward_id uuid DEFAULT NULL, p_program_id uuid DEFAULT NULL, p_reward_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_reward_use_once(p_reward_id, p_program_id, p_reward_key);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_reward_missing(p_reward_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_reward_missing_once(p_reward_id);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_reward_give(p_event_id uuid, p_reward_id uuid, p_action text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_reward_give_once(p_event_id, p_reward_id, p_action, p_reason);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_entry_by_hand(p_holder_id uuid, p_action text, p_on date, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_entry_by_hand_once(p_holder_id, p_action, p_on, p_reason);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_attendance(p_event_id uuid, p_refs text[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_attendance_once(p_event_id, p_refs);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_request(p_action text, p_card_id uuid DEFAULT NULL, p_on date DEFAULT NULL, p_words text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL, p_answer text DEFAULT NULL, p_brand_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '1500ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_request_once(p_action, p_card_id, p_on, p_words, p_request_id, p_answer, p_brand_id);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
END $fn$;
CREATE FUNCTION public.loyalty_admin(p_action text, p_reason text, p_brand_id uuid DEFAULT NULL, p_args jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2000ms' AS $fn$
BEGIN
  FOR i IN 1 .. 3 LOOP
    BEGIN RETURN public.loyalty_admin_once(p_action, p_reason, p_brand_id, p_args);
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN PERFORM pg_sleep(i * (0.03 + random() * 0.05));
    END;
  END LOOP;
  RETURN public.loyalty_refusal('busy');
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
