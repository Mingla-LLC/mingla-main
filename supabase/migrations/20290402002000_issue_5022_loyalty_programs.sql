-- Issue #5022: loyalty cards, step 2. Part 3: programs. Saving, better and
-- worse, starting, stopping, closing and deleting.
--
-- I-5022-LOYALTY-PROMISE (declared in programs test): a guest partway through a visits round is never moved to worse terms: a save can only add the better parts to the newest round they have begun, and a round that opens again keeps the deal it ran on
-- I-5022-LOYALTY-NOTICE (declared in programs test): a points change that is worse for guests waits 90 days, and saving again replaces it with a fresh 90 days

BEGIN;

-- ── Terms ───────────────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_low_price(p_rewards jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$ SELECT min((value->>'price')::bigint) FROM jsonb_array_elements(p_rewards) $fn$;
CREATE FUNCTION public.loyalty_high_price(p_rewards jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$ SELECT max((value->>'price')::bigint) FROM jsonb_array_elements(p_rewards) $fn$;

CREATE FUNCTION public.loyalty_deal(p_version_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT jsonb_build_object('kind', g.kind, 'counts', v.counts, 'visitsNeeded', v.visits_needed,
      'stepMinor', CASE WHEN g.kind = 'points' THEN g.step_minor END,
      'freeVisitPoints', CASE WHEN g.kind = 'points' THEN GREATEST(1, public.loyalty_low_price(v.rewards) / 10) END,
      'rewards', v.rewards, 'rewardDays', v.reward_days, 'blackoutDays', to_jsonb(v.blackout_days))
    FROM public.loyalty_program_versions v JOIN public.loyalty_programs g ON g.id = v.program_id WHERE v.id = p_version_id
$fn$;

-- The version in force this minute. A waiting change counts from its own time,
-- whether or not the tidy-up has run.
CREATE FUNCTION public.loyalty_version_now(p_program_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE((SELECT v.id FROM public.loyalty_program_versions v JOIN public.loyalty_cards c ON c.id = g.card_id
                    WHERE v.program_id = g.id AND v.status = 'waiting' AND v.starts_at <= now() AND c.clock_stopped_since IS NULL),
                  g.live_version_id)
    FROM public.loyalty_programs g WHERE g.id = p_program_id
$fn$;

CREATE FUNCTION public.loyalty_promote_waiting(p_program_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_now uuid := public.loyalty_version_now(p_program_id);
BEGIN
  IF EXISTS (SELECT 1 FROM public.loyalty_program_versions v WHERE v.id = v_now AND v.status = 'waiting') THEN
    UPDATE public.loyalty_program_versions SET status = 'past' WHERE program_id = p_program_id AND status = 'live';
    UPDATE public.loyalty_program_versions SET status = 'live' WHERE id = v_now;
    UPDATE public.loyalty_programs SET live_version_id = v_now, lock_version = lock_version + 1, updated_at = now() WHERE id = p_program_id;
  END IF;
END $fn$;

-- The points deal for someone at the door or with their card open. A change
-- with 90 days' notice starts at midnight; at an event that began the day
-- before, the old prices hold until the event is over.
CREATE FUNCTION public.loyalty_version_for(p_program_id uuid, p_event_id uuid DEFAULT NULL, p_account_id uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v public.loyalty_program_versions%ROWTYPE; v_from timestamptz;
BEGIN
  SELECT * INTO v FROM public.loyalty_program_versions WHERE id = public.loyalty_version_now(p_program_id);
  -- Only a change that waited starts later than it was made.
  IF v.starts_at > v.made_at THEN
    SELECT public.loyalty_open_from(c.brand_id, p_event_id, p_account_id) INTO v_from FROM public.loyalty_programs g JOIN public.loyalty_cards c ON c.id = g.card_id WHERE g.id = p_program_id;
    IF v.starts_at > v_from THEN
      RETURN COALESCE((SELECT x.id FROM public.loyalty_program_versions x WHERE x.program_id = p_program_id AND x.status IN ('live','past') AND x.id <> v.id AND x.starts_at < v.starts_at
        ORDER BY x.starts_at DESC, x.number DESC LIMIT 1), v.id);
    END IF;
  END IF;
  RETURN v.id;
END $fn$;

-- Does this event or ticket type count? RSVPs have no ticket type.
CREATE FUNCTION public.loyalty_counts(p_counts jsonb, p_event_id uuid, p_ticket_type_id uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT COALESCE((p_counts->>'all')::boolean, false) OR COALESCE(p_counts->'eventIds' ? p_event_id::text, false)
      OR COALESCE(p_ticket_type_id IS NOT NULL AND p_counts->'ticketTypeIds' ? p_ticket_type_id::text, false)
$fn$;

-- Does "a" count everything "b" counts?
CREATE FUNCTION public.loyalty_counts_covers(a jsonb, b jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT (a->>'all')::boolean OR (NOT (b->>'all')::boolean AND a->'eventIds' @> (b->'eventIds')
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(b->'ticketTypeIds') x LEFT JOIN public.ticket_types t ON t.id = x.value::uuid
                     WHERE NOT (a->'ticketTypeIds' ? x.value OR a->'eventIds' ? COALESCE(t.event_id::text, ''))))
$fn$;

CREATE FUNCTION public.loyalty_union(a jsonb, b jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT COALESCE(jsonb_agg(DISTINCT value ORDER BY value), '[]'::jsonb) FROM (
    SELECT value FROM jsonb_array_elements(a) UNION SELECT value FROM jsonb_array_elements(b)) x
$fn$;

-- What changed from one deal to another, each part judged by itself, and the
-- better of the two for a guest who was promised the first.
CREATE FUNCTION public.loyalty_compare(p_old jsonb, p_new jsonb, p_currency text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_better text[] := '{}'; v_worse text[] := '{}'; m jsonb := p_old; o jsonb; n jsonb; v_rewards jsonb := '[]'; v_keep jsonb;
  a numeric; b numeric; v_old_days jsonb; v_new_days jsonb; k integer; v_up boolean; v_down boolean;
BEGIN
  a := (p_old->>'visitsNeeded')::numeric; b := (p_new->>'visitsNeeded')::numeric;
  IF b < a THEN v_better := v_better || format('%s visits instead of %s', b, a); m := m || jsonb_build_object('visitsNeeded', b);
  ELSIF b > a THEN v_worse := v_worse || format('%s visits instead of %s', b, a); END IF;

  FOR o IN SELECT value FROM jsonb_array_elements(p_old->'rewards') LOOP
    SELECT value INTO n FROM jsonb_array_elements(p_new->'rewards')
     WHERE value->>'key' = o->>'key' AND value->>'title' = o->>'title' AND value->>'kind' = o->>'kind';
    IF n IS NULL THEN
      v_worse := v_worse || CASE WHEN p_old->>'kind' = 'visits'
        THEN format('%s instead of %s', p_new->'rewards'->0->>'title', public.loyalty_mid(o->>'title'))
        ELSE format('Removed: %s', public.loyalty_mid(o->>'title')) END;
      v_rewards := v_rewards || o;
      CONTINUE;
    END IF;
    v_keep := n;
    a := (o->>'worthMinor')::numeric; b := (n->>'worthMinor')::numeric;
    IF b > a THEN v_better := v_better || format('%s: worth %s instead of %s', o->>'title', public.loyalty_money(b::bigint, p_currency), public.loyalty_money(a::bigint, p_currency));
    ELSIF b < a THEN v_worse := v_worse || format('%s: worth %s instead of %s', o->>'title', public.loyalty_money(b::bigint, p_currency), public.loyalty_money(a::bigint, p_currency));
      v_keep := v_keep || jsonb_build_object('worthMinor', a, 'swapTitle', COALESCE(n->>'swapTitle', o->>'swapTitle'));
    END IF;
    a := (o->>'price')::numeric; b := (n->>'price')::numeric;
    IF b < a THEN v_better := v_better || format('%s: %s points instead of %s', o->>'title', to_char(b, 'FM999,999,990'), to_char(a, 'FM999,999,990'));
    ELSIF b > a THEN v_worse := v_worse || format('%s: %s points instead of %s', o->>'title', to_char(b, 'FM999,999,990'), to_char(a, 'FM999,999,990'));
      v_keep := v_keep || jsonb_build_object('price', a);
    END IF;
    v_rewards := v_rewards || v_keep;
  END LOOP;
  IF p_old->>'kind' = 'points' THEN
    FOR n IN SELECT value FROM jsonb_array_elements(p_new->'rewards') x(value)
              WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_old->'rewards') y(value)
                WHERE y.value->>'key' = x.value->>'key' AND y.value->>'title' = x.value->>'title' AND y.value->>'kind' = x.value->>'kind') LOOP
      v_better := v_better || format('Added: %s', public.loyalty_mid(n->>'title'));
      v_rewards := v_rewards || n;
    END LOOP;
  END IF;
  m := m || jsonb_build_object('rewards', v_rewards);

  v_up := public.loyalty_counts_covers(p_new->'counts', p_old->'counts'); v_down := public.loyalty_counts_covers(p_old->'counts', p_new->'counts');
  IF NOT v_down THEN v_better := v_better || 'More things count'::text; END IF;
  IF NOT v_up THEN v_worse := v_worse || 'Fewer things count'::text; END IF;
  m := m || jsonb_build_object('counts', CASE WHEN v_up THEN p_new->'counts' WHEN v_down THEN p_old->'counts' ELSE jsonb_build_object('all', false,
    'eventIds', public.loyalty_union(p_old->'counts'->'eventIds', p_new->'counts'->'eventIds'),
    'ticketTypeIds', public.loyalty_union(p_old->'counts'->'ticketTypeIds', p_new->'counts'->'ticketTypeIds')) END);

  a := (p_old->>'rewardDays')::numeric; b := (p_new->>'rewardDays')::numeric;
  IF b > a THEN v_better := v_better || format('Reward lasts %s days instead of %s', b, a); m := m || jsonb_build_object('rewardDays', b);
  ELSIF b < a THEN v_worse := v_worse || format('Reward lasts %s days instead of %s', b, a); END IF;

  SELECT COALESCE(jsonb_agg(value ORDER BY value), '[]') INTO v_old_days FROM jsonb_array_elements(p_old->'blackoutDays') WHERE (value #>> '{}')::date >= current_date;
  SELECT COALESCE(jsonb_agg(value ORDER BY value), '[]') INTO v_new_days FROM jsonb_array_elements(p_new->'blackoutDays') WHERE (value #>> '{}')::date >= current_date;
  SELECT count(*) INTO k FROM jsonb_array_elements_text(v_old_days) d WHERE NOT v_new_days ? d.value;
  IF k > 0 THEN v_better := v_better || format('%s it can be used again', public.loyalty_count(k, 'more day', 'more days')); END IF;
  SELECT count(*) INTO k FROM jsonb_array_elements_text(v_new_days) d WHERE NOT v_old_days ? d.value;
  IF k > 0 THEN v_worse := v_worse || format('%s it can’t be used', public.loyalty_count(k, 'more day', 'more days')); END IF;
  SELECT m || jsonb_build_object('blackoutDays', COALESCE(jsonb_agg(d.value ORDER BY d.value), '[]')) INTO m
    FROM jsonb_array_elements(v_old_days) d WHERE v_new_days @> d.value;

  IF p_old->>'kind' = 'points' THEN
    m := m || jsonb_build_object('freeVisitPoints', GREATEST(1, public.loyalty_low_price(m->'rewards') / 10));
  END IF;
  RETURN jsonb_build_object('better', to_jsonb(v_better), 'worse', to_jsonb(v_worse), 'merged', m);
END $fn$;

-- ── Messages ────────────────────────────────────────────────────────────────
-- Writes a message once. Sending is not connected here: the sender reads
-- loyalty_messages_next. private_body leaves the host's name out, for a lock
-- screen. A guest who blocked the host hears nothing. That their card is about
-- to go quiet is only noted, as already dealt with, so it ends on the same day as
-- anyone's; if they take the block back before then, it is sent.
CREATE FUNCTION public.loyalty_say(p_account_id uuid, p_card_id uuid, p_kind text, p_about text, p_title text, p_body text,
  p_private text, p_channels text[] DEFAULT ARRAY['push'], p_data jsonb DEFAULT '{}', p_promo boolean DEFAULT false,
  p_send_after timestamptz DEFAULT now()) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  INSERT INTO public.loyalty_messages(account_id, card_id, kind, about, app, target, channels, promo, title, body, private_body, data, send_after, sent_at)
  SELECT p_account_id, p_card_id, p_kind, p_about, 'explorer', 'loyalty_card', CASE WHEN n.blocked THEN '{}' ELSE p_channels END, p_promo, p_title, p_body, p_private,
         jsonb_build_object('cardId', c.id, 'brandId', c.brand_id) || p_data, p_send_after, CASE WHEN n.blocked THEN now() END
    FROM auth.users u CROSS JOIN public.loyalty_cards c LEFT JOIN public.brands b ON b.id = c.brand_id
   CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.blocked_users x WHERE x.blocker_id = p_account_id AND x.blocked_id = b.account_id) AS blocked) n
   WHERE u.id = p_account_id AND c.id = p_card_id AND (NOT n.blocked OR p_kind = 'quiet_warning')
  -- An account being deleted right now is waited for, and then hears nothing.
  FOR KEY SHARE OF u
  -- Two tickets worked out one after the other are still one message, sent every way the first one was going to be.
  ON CONFLICT (account_id, kind, about) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, sent_at = EXCLUDED.sent_at,
         channels = CASE WHEN public.loyalty_messages.channels = '{}' THEN EXCLUDED.channels ELSE public.loyalty_messages.channels END,
         send_after = CASE WHEN public.loyalty_messages.sent_at IS NULL THEN public.loyalty_messages.send_after ELSE EXCLUDED.send_after END
   WHERE public.loyalty_messages.sent_at IS NULL AND EXCLUDED.kind IN ('stamp_added','points_added')
      OR public.loyalty_messages.channels = '{}' AND EXCLUDED.channels <> '{}';
END $fn$;

-- To the brand's owner and its own admins.
CREATE FUNCTION public.loyalty_say_host(p_card_id uuid, p_kind text, p_about text, p_title text, p_body text, p_data jsonb DEFAULT '{}') RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  INSERT INTO public.loyalty_messages(account_id, card_id, kind, about, app, target, channels, title, body, private_body, data)
  SELECT who.id, c.id, p_kind, p_about, 'host', 'loyalty_host_card', ARRAY['push','email'], p_title, p_body, 'There’s news about your loyalty card.',
         jsonb_build_object('brandId', c.brand_id) || p_data
    FROM public.loyalty_cards c JOIN public.brands b ON b.id = c.brand_id
    CROSS JOIN LATERAL (SELECT b.account_id AS id UNION
      SELECT m.user_id FROM public.brand_team_members m WHERE m.brand_id = b.id AND public.loyalty_role(b.id, m.user_id) = 'brand_admin') who
    JOIN auth.users u ON u.id = who.id
   WHERE c.id = p_card_id
  FOR KEY SHARE OF u
  ON CONFLICT (account_id, kind, about) DO NOTHING
$fn$;

-- Tells everyone holding a program. "Carrying on after all" is only for those who heard it was ending.
CREATE FUNCTION public.loyalty_tell_holders(p_program_id uuid, p_kind text, p_about text, p_title text, p_body text, p_private text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT public.loyalty_say(h.account_id, h.card_id, p_kind, p_about, p_title, p_body, p_private, ARRAY['push','email'], jsonb_build_object('programId', p_program_id))
    FROM public.loyalty_balances b CROSS JOIN LATERAL (SELECT y.account_id, y.card_id FROM public.loyalty_holders y WHERE y.id = b.holder_id OFFSET 0) h WHERE b.program_id = p_program_id
     AND (p_kind <> 'closing_cancelled' OR EXISTS (SELECT 1 FROM public.loyalty_messages m WHERE m.account_id = h.account_id AND m.kind IN ('closing','closing_30_days','closing_7_days') AND m.about = p_about))
$fn$;

CREATE FUNCTION public.loyalty_alert(p_kind text, p_about text, p_brand_id uuid, p_detail jsonb DEFAULT '{}') RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  INSERT INTO public.loyalty_alerts(kind, about, brand_id, detail) VALUES (p_kind, p_about, p_brand_id, p_detail) ON CONFLICT (kind, about) DO NOTHING
$fn$;

-- ── What a program looks like to its host ───────────────────────────────────
CREATE FUNCTION public.loyalty_host_program(p_program_id uuid, p_usual jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  g public.loyalty_programs%ROWTYPE; v public.loyalty_program_versions%ROWTYPE; w public.loyalty_program_versions%ROWTYPE;
  v_zone text; v_people bigint; v_back bigint; v_away bigint; v_owed bigint; v_worth numeric; v_low bigint; v_per bigint; v_brand uuid; v_open boolean; v_from timestamptz; v_num numeric; v_den numeric;
BEGIN
  SELECT * INTO g FROM public.loyalty_programs WHERE id = p_program_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.loyalty_timezone(c.brand_id), c.brand_id INTO v_zone, v_brand FROM public.loyalty_cards c WHERE c.id = g.card_id;
  SELECT * INTO v FROM public.loyalty_program_versions x WHERE x.id = COALESCE(public.loyalty_version_now(g.id),
    (SELECT y.id FROM public.loyalty_program_versions y WHERE y.program_id = g.id AND y.status = 'draft'));
  SELECT * INTO w FROM public.loyalty_program_versions x WHERE x.program_id = g.id AND x.status = 'waiting' AND x.id <> v.id;
  v_low := public.loyalty_low_price(v.rewards);
  v_per := GREATEST(1, v.usual_spend_minor / g.step_minor);
  -- Points are owed until the last day to use them. A reward on hold is counted
  -- below, so the points set aside for it are not counted here as well.
  v_from := public.loyalty_open_from(v_brand);
  v_open := g.kind = 'points' AND g.stage <> 'closed' AND (g.last_use_at IS NULL OR g.last_use_at >= v_from);
  SELECT count(*), count(*) FILTER (WHERE h.last_visit_on > current_date - 30 AND h.first_visit_on < h.last_visit_on),
         count(*) FILTER (WHERE CASE WHEN g.kind = 'visits' THEN (b.promise->>'visitsNeeded')::bigint - GREATEST(b.amount, 0) = 1
           ELSE v_low - b.amount BETWEEN 1 AND v_per END),
         count(*) FILTER (WHERE v_open AND s.free >= v_low),
         COALESCE(sum((SELECT max((r.value->>'worthMinor')::bigint) FROM jsonb_array_elements(v.rewards) r
                        WHERE v_open AND (r.value->>'price')::bigint <= s.free)), 0)
    INTO v_people, v_back, v_away, v_owed, v_worth
    -- One holder at a time by their id, whatever the planner believes about how many rows these tables have.
    FROM public.loyalty_balances b CROSS JOIN LATERAL (SELECT y.first_visit_on, y.last_visit_on FROM public.loyalty_holders y WHERE y.id = b.holder_id OFFSET 0) h
    CROSS JOIN LATERAL (SELECT CASE WHEN v_open AND b.amount >= v_low THEN public.loyalty_can_spend(b.id) ELSE 0 END AS free) s WHERE b.program_id = g.id;
  SELECT v_owed + count(*), v_worth + COALESCE(sum(r.worth_minor), 0) INTO v_owed, v_worth
    FROM public.loyalty_rewards r WHERE r.program_id = g.id AND (r.state IN ('ready','held') AND r.points_price IS NULL AND r.expires_at >= v_from OR r.state = 'held' AND r.held_until > now());
  -- The same number the 30% check goes by.
  SELECT num, den INTO v_num, v_den FROM public.loyalty_program_share(g.id, COALESCE(p_usual, public.loyalty_usual_spend(v_brand, public.loyalty_brand_currency(v_brand))));
  RETURN jsonb_build_object('programId', g.id, 'kind', g.kind, 'stage', g.stage, 'lockVersion', g.lock_version,
    'givebackBps', v.giveback_bps, 'usualSpendMinor', v.usual_spend_minor, 'backBps', div(20000 * v_num + v_den, 2 * v_den),
    'deal', public.loyalty_deal(v.id),
    'change', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object('startsOn', (w.starts_at AT TIME ZONE v_zone)::date, 'deal', public.loyalty_deal(w.id)) END,
    'stoppedBy', CASE WHEN g.stage = 'stopped' THEN g.stopped_by END, 'people', v_people, 'cameBackThisMonth', v_back,
    'oneVisitAway', v_away, 'rewardsOwed', v_owed, 'owedWorthMinor', v_worth,
    'lastEarnOn', public.loyalty_last_on(v_brand, g.last_earn_at), 'lastUseOn', public.loyalty_last_on(v_brand, g.last_use_at),
    'canDelete', v_people = 0);
END $fn$;

-- ── Saving ──────────────────────────────────────────────────────────────────
-- Checks a draft and gives back the terms, every field set.
CREATE FUNCTION public.loyalty_clean_draft(p_brand_id uuid, p_program_id uuid, p_program jsonb, p_quote jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  q jsonb := p_quote->'programs'->0; r jsonb; v_rewards jsonb := '[]'; v_known text[]; v_key text; v_used text[] := '{}'; i integer := 0;
  v_counts jsonb := COALESCE(NULLIF(p_program->'counts', 'null'), '{"all":true}'); v_events jsonb; v_types jsonb; v_days date[]; v_reward_days integer;
BEGIN
  SELECT array_agg(DISTINCT x.value->>'key') INTO v_known FROM public.loyalty_program_versions v, jsonb_array_elements(v.rewards) x WHERE v.program_id = p_program_id;
  FOR r IN SELECT value FROM jsonb_array_elements(p_program->'rewards') LOOP
    IF NOT COALESCE(r->>'kind' IN ('item','money_off','percent_off','ticket','upgrade','goods'), false)
       OR COALESCE((r->>'checkId')::boolean, false) AND char_length(btrim(COALESCE(r->>'swapTitle', ''))) NOT BETWEEN 2 AND 60 THEN
      PERFORM public.loyalty_refuse('bad_request');
    END IF;
    v_key := r->>'key';
    IF v_key IS NULL OR NOT v_key = ANY (COALESCE(v_known, '{}')) OR v_key = ANY (v_used) THEN
      v_key := 'r' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    END IF;
    v_used := v_used || v_key;
    v_rewards := v_rewards || jsonb_build_object('key', v_key, 'kind', r->>'kind', 'title', btrim(r->>'title'), 'worthMinor', (r->>'worthMinor')::bigint,
      'price', q->'rewards'->i->'price', 'checkId', COALESCE((r->>'checkId')::boolean, false),
      'swapTitle', CASE WHEN COALESCE((r->>'checkId')::boolean, false) THEN btrim(r->>'swapTitle') END);
    i := i + 1;
  END LOOP;
  IF COALESCE((v_counts->>'all')::boolean, false) THEN
    v_events := '[]'; v_types := '[]';
  ELSE
    SELECT COALESCE(jsonb_agg(DISTINCT e.id), '[]') INTO v_events FROM jsonb_array_elements_text(COALESCE(v_counts->'eventIds', '[]')) x
      JOIN public.events e ON e.id = x.value::uuid AND e.brand_id = p_brand_id AND e.event_type <> 'trip';
    SELECT COALESCE(jsonb_agg(DISTINCT t.id), '[]') INTO v_types FROM jsonb_array_elements_text(COALESCE(v_counts->'ticketTypeIds', '[]')) x
      JOIN public.ticket_types t ON t.id = x.value::uuid JOIN public.events e ON e.id = t.event_id AND e.brand_id = p_brand_id AND e.event_type <> 'trip';
    IF jsonb_array_length(v_events) + jsonb_array_length(v_types) = 0
       OR jsonb_array_length(v_events) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(COALESCE(v_counts->'eventIds', '[]')))
       OR jsonb_array_length(v_types) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(COALESCE(v_counts->'ticketTypeIds', '[]'))) THEN
      PERFORM public.loyalty_refuse('bad_request');
    END IF;
  END IF;
  v_reward_days := COALESCE(NULLIF(p_program->>'rewardDays', '')::integer, 60);
  IF v_reward_days NOT BETWEEN 60 AND 365 THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
  SELECT COALESCE(array_agg(DISTINCT x.value::date ORDER BY x.value::date), '{}') INTO v_days
    FROM jsonb_array_elements_text(COALESCE(NULLIF(p_program->'blackoutDays', 'null'), '[]')) x WHERE x.value::date >= current_date;
  -- 60 in any year, and never the same weekday six weeks running.
  IF cardinality(v_days) > 400
     OR EXISTS (SELECT 1 FROM unnest(v_days) d WHERE (SELECT count(*) FROM unnest(v_days) e WHERE e >= d AND e < d + 365) > 60)
     OR EXISTS (SELECT 1 FROM unnest(v_days) d WHERE v_days @> ARRAY[d + 7, d + 14, d + 21, d + 28, d + 35]) THEN
    PERFORM public.loyalty_refuse('too_many_days_off');
  END IF;
  RETURN jsonb_build_object('kind', p_program->>'kind', 'visitsNeeded', q->'visitsNeeded', 'rewards', v_rewards,
    'counts', jsonb_build_object('all', COALESCE((v_counts->>'all')::boolean, false), 'eventIds', v_events, 'ticketTypeIds', v_types),
    'rewardDays', v_reward_days, 'blackoutDays', to_jsonb(v_days));
END $fn$;

CREATE FUNCTION public.loyalty_add_version(p_program_id uuid, p_deal jsonb, p_status text, p_starts_at timestamptz, p_quote jsonb, p_by uuid) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  INSERT INTO public.loyalty_program_versions(program_id, number, status, counts, visits_needed, rewards, reward_days, blackout_days,
    giveback_bps, usual_spend_minor, made_by, starts_at)
  SELECT p_program_id, COALESCE((SELECT max(number) FROM public.loyalty_program_versions WHERE program_id = p_program_id), 0) + 1, p_status,
    p_deal->'counts', (p_deal->>'visitsNeeded')::integer, p_deal->'rewards', (p_deal->>'rewardDays')::integer,
    ARRAY(SELECT value::date FROM jsonb_array_elements_text(p_deal->'blackoutDays') ORDER BY 1),
    (p_quote->>'givebackBps')::integer, (p_quote->>'usualSpendMinor')::bigint, p_by, p_starts_at
  RETURNING id
$fn$;

CREATE FUNCTION public.loyalty_program_save_once(p_brand_id uuid, p_program jsonb, p_expected integer DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_user uuid := auth.uid(); c public.loyalty_cards%ROWTYPE; g public.loyalty_programs%ROWTYPE; v_quote jsonb; v_deal jsonb; v_old jsonb; v_cmp jsonb;
  v_id uuid; v_currency text; v_people bigint := 0; v_worse_on date; v_version uuid; v_out jsonb; v_merged jsonb; x record; v_code text; v_more text;
  v_num numeric; v_den numeric; v_usual jsonb; v_starts timestamptz; v_live public.loyalty_program_versions%ROWTYPE;
BEGIN
  IF NOT public.loyalty_may(p_brand_id, v_user, 'edit') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF NOT public.loyalty_on(p_brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
  BEGIN
    v_currency := public.loyalty_brand_currency(p_brand_id);
    IF public.loyalty_step(v_currency) IS NULL THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    INSERT INTO public.loyalty_cards(brand_id, brand_name, currency, created_by)
    SELECT id, name, v_currency, v_user FROM public.brands WHERE id = p_brand_id ON CONFLICT (brand_id) DO NOTHING;
    -- One save at a time on a card.
    PERFORM public.loyalty_lock_card((SELECT id FROM public.loyalty_cards WHERE brand_id = p_brand_id));
    SELECT * INTO c FROM public.loyalty_cards WHERE brand_id = p_brand_id;

    SELECT * INTO g FROM public.loyalty_programs WHERE card_id = c.id AND kind = p_program->>'kind' AND stage <> 'closed';
    IF NULLIF(p_program->>'programId', '')::uuid IS DISTINCT FROM g.id OR (g.id IS NOT NULL AND p_expected IS DISTINCT FROM g.lock_version) THEN
      PERFORM public.loyalty_refuse('changed_elsewhere');
    END IF;
    IF g.stage = 'closing' OR g.id IS NOT NULL AND g.currency <> v_currency THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;

    v_usual := public.loyalty_usual_spend(p_brand_id, v_currency);
    SELECT num, den INTO v_num, v_den FROM public.loyalty_card_share(p_brand_id, '{}', v_usual);
    v_quote := public.loyalty_sums(p_brand_id, jsonb_build_array(p_program));
    IF v_quote->>'blocked' IS NOT NULL THEN PERFORM public.loyalty_refuse(v_quote->>'blocked', jsonb_build_object('quote', v_quote)); END IF;
    v_deal := public.loyalty_clean_draft(p_brand_id, g.id, p_program, v_quote);

    IF jsonb_typeof(p_program->'look') = 'object' THEN
      IF COALESCE(p_program->'look'->>'photoUrl', 'https://x') !~ '^https://' OR char_length(COALESCE(p_program->'look'->>'photoUrl', '')) > 1000
         OR COALESCE(p_program->'look'->>'color', '#000000') !~ '^#[0-9A-Fa-f]{6}$' THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
      UPDATE public.loyalty_cards SET look = jsonb_build_object('photoUrl', p_program->'look'->'photoUrl', 'color', p_program->'look'->'color'), updated_at = now() WHERE id = c.id;
    END IF;

    IF g.id IS NULL THEN
      INSERT INTO public.loyalty_programs(card_id, kind, currency, step_minor, created_by)
      VALUES (c.id, p_program->>'kind', v_currency, public.loyalty_step(v_currency), v_user) RETURNING * INTO g;
      PERFORM public.loyalty_add_version(g.id, v_deal, 'draft', NULL, v_quote, v_user);
      v_cmp := '{"better":[],"worse":[]}';
    ELSIF g.stage = 'draft' THEN
      DELETE FROM public.loyalty_program_versions WHERE program_id = g.id AND status = 'draft';
      PERFORM public.loyalty_add_version(g.id, v_deal, 'draft', NULL, v_quote, v_user);
      v_cmp := '{"better":[],"worse":[]}';
    ELSE
      PERFORM public.loyalty_promote_waiting(g.id);
      SELECT * INTO v_live FROM public.loyalty_program_versions WHERE id = (SELECT live_version_id FROM public.loyalty_programs WHERE id = g.id);
      v_old := public.loyalty_deal(v_live.id);
      v_cmp := public.loyalty_compare(v_old, v_deal, g.currency);
      v_merged := v_cmp->'merged';
      -- What is removed stays for 90 days, so swapping again and again adds up.
      IF jsonb_array_length(v_merged->'rewards') > 24 THEN PERFORM public.loyalty_refuse('too_many_rewards'); END IF;

      IF g.kind = 'visits' THEN
        IF v_cmp->'better' <> '[]' OR v_cmp->'worse' <> '[]' OR v_old->'rewards' <> v_deal->'rewards' THEN
          UPDATE public.loyalty_program_versions SET status = 'past' WHERE id = v_live.id;
          v_version := public.loyalty_add_version(g.id, v_deal, 'live', now(), v_quote, v_user);
          -- In force before any round is filled, so the next round of anyone
          -- this save fills starts on what new people get.
          UPDATE public.loyalty_programs SET live_version_id = v_version WHERE id = g.id;
        END IF;
        -- Everyone partway keeps their deal, with only the better parts added, on
        -- the newest round they have begun. An earlier round that undone check-ins
        -- opened again stays on its own deal, so putting them back changes nothing.
        PERFORM 1 FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id WHERE h.id = ANY (ARRAY(SELECT q.holder_id FROM public.loyalty_balances q WHERE q.program_id = g.id)) ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h;
        FOR x IN SELECT DISTINCT COALESCE(ahead->-1, promise) AS promise FROM public.loyalty_balances WHERE program_id = g.id LOOP
          v_merged := public.loyalty_compare(x.promise, v_deal, g.currency)->'merged';
          CONTINUE WHEN v_merged = x.promise;
          UPDATE public.loyalty_balances SET promise = v_merged WHERE program_id = g.id AND ahead = '[]' AND promise = x.promise;
          UPDATE public.loyalty_balances SET ahead = (ahead - -1) || jsonb_build_array(v_merged) WHERE program_id = g.id AND ahead <> '[]' AND ahead->-1 = x.promise;
        END LOOP;
        FOR x IN SELECT id FROM public.loyalty_balances WHERE program_id = g.id AND amount >= (promise->>'visitsNeeded')::bigint LOOP
          PERFORM public.loyalty_settle_rounds(x.id);
        END LOOP;
      ELSE
        UPDATE public.loyalty_program_versions SET status = 'replaced' WHERE program_id = g.id AND status = 'waiting';
        IF v_cmp->'better' <> '[]' OR v_old->'rewards' <> v_merged->'rewards' THEN
          UPDATE public.loyalty_program_versions SET status = 'past' WHERE id = v_live.id;
          v_version := public.loyalty_add_version(g.id, v_merged, 'live', now(), v_quote, v_user);
        END IF;
        IF v_cmp->'worse' <> '[]' THEN
          -- 90 whole days: the old deal holds to the end of the last one.
          v_starts := public.loyalty_day_end(now() + interval '90 days', public.loyalty_timezone(p_brand_id)) + interval '1 microsecond';
          v_worse_on := (v_starts AT TIME ZONE public.loyalty_timezone(p_brand_id))::date;
          v_id := public.loyalty_add_version(g.id, v_deal, 'waiting', v_starts, v_quote, v_user);
          PERFORM public.loyalty_tell_holders(g.id, 'deal_worse', v_id::text, 'Your deal is changing', public.loyalty_worse_words(v_id), 'A deal on one of your loyalty cards is changing.');
        END IF;
      END IF;
      SELECT count(*) INTO v_people FROM public.loyalty_balances WHERE program_id = g.id;
    END IF;
    UPDATE public.loyalty_programs SET live_version_id = COALESCE(v_version, live_version_id), lock_version = lock_version + 1, updated_at = now() WHERE id = g.id;
    PERFORM public.loyalty_must_fit(p_brand_id, v_usual, v_num, v_den, v_quote);

    v_out := jsonb_build_object('ok', true, 'program', public.loyalty_host_program(g.id), 'better', v_cmp->'better', 'worse', v_cmp->'worse',
      'worseStartsOn', v_worse_on, 'people', v_people, 'quote', v_quote, 'saved', NOT p_preview);
    IF p_preview THEN RAISE EXCEPTION USING ERRCODE = 'LY002'; END IF;
  EXCEPTION WHEN SQLSTATE 'LY002' THEN NULL;
  END;
  RETURN v_out;
EXCEPTION
  WHEN SQLSTATE 'LY001' THEN
    GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
    RETURN public.loyalty_refusal(v_code, v_more);
  WHEN data_exception THEN RETURN public.loyalty_refusal('bad_request');
END $fn$;

-- "From Mar 24, a free cocktail will cost 320 points. Until then, 280."
CREATE FUNCTION public.loyalty_worse_words(p_version_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH v AS (SELECT w.*, g.live_version_id, g.currency, public.loyalty_day_words((w.starts_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date) AS day
               FROM public.loyalty_program_versions w JOIN public.loyalty_programs g ON g.id = w.program_id JOIN public.loyalty_cards c ON c.id = g.card_id WHERE w.id = p_version_id),
  dearer AS (SELECT o.value AS old, n.value AS new FROM v JOIN public.loyalty_program_versions l ON l.id = v.live_version_id,
               jsonb_array_elements(l.rewards) o JOIN jsonb_array_elements((SELECT rewards FROM v)) n ON n.value->>'key' = o.value->>'key' AND n.value->>'title' = o.value->>'title'
              WHERE (n.value->>'price')::bigint > (o.value->>'price')::bigint ORDER BY (o.value->>'price')::bigint LIMIT 1)
  SELECT COALESCE(
    (SELECT format('From %s, %s will cost %s points. Until then, %s.', v.day, public.loyalty_mid(d.new->>'title'),
       to_char((d.new->>'price')::bigint, 'FM999,999,990'), to_char((d.old->>'price')::bigint, 'FM999,999,990')) FROM v, dearer d),
    (SELECT format('Your deal changes on %s. %s. It stays as it is until then.', v.day, w.words) FROM v,
       LATERAL (SELECT public.loyalty_compare(public.loyalty_deal(v.live_version_id), public.loyalty_deal(v.id), v.currency)->'worse'->>0 AS words) w))
$fn$;

-- A question about a missing stamp gets an answer when nothing is left that the
-- visit could count on, so nobody waits for one that can't come.
CREATE FUNCTION public.loyalty_end_requests(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; x record;
BEGIN
  SELECT * INTO c FROM public.loyalty_cards WHERE id = p_card_id;
  -- Accounts first, in one order, as everywhere.
  PERFORM 1 FROM auth.users u WHERE u.id IN (SELECT q.account_id FROM public.loyalty_requests q WHERE q.card_id = c.id AND q.answer IS NULL) ORDER BY u.id FOR KEY SHARE;
  FOR x IN UPDATE public.loyalty_requests q SET answer = 'not_found', answered_at = now(), ended_by_closing = true WHERE q.card_id = c.id AND q.answer IS NULL
      AND (c.host_left_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.card_id = c.id AND g.stage IN ('live','stopped','closing')
        AND q.visit_on >= (g.started_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date)) RETURNING q.id, q.account_id, q.visit_on LOOP
    -- Someone whose host has left hears that, once.
    CONTINUE WHEN c.host_left_at IS NOT NULL;
    PERFORM public.loyalty_say(x.account_id, c.id, 'request_answered', x.id::text, 'About your missing stamp',
      format('%s’s program has ended, so a stamp for %s can’t be added.', c.brand_name, public.loyalty_day_words(x.visit_on)), 'You have an answer about a loyalty card.');
  END LOOP;
END $fn$;

-- ── Closing ─────────────────────────────────────────────────────────────────
-- 90 days to finish, then 90 to use. A program nobody holds closes at once,
-- unless a check-in made before this has not been worked out yet: then the
-- 15-minute job closes it if it turns out nobody is on it.
CREATE FUNCTION public.loyalty_close_program(p_program_id uuid, p_tell boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE g public.loyalty_programs%ROWTYPE; v_held boolean;
BEGIN
  SELECT * INTO g FROM public.loyalty_programs WHERE id = p_program_id FOR NO KEY UPDATE;
  IF g.stage NOT IN ('live','stopped') THEN RETURN; END IF;
  PERFORM public.loyalty_promote_waiting(g.id);
  UPDATE public.loyalty_program_versions SET status = 'replaced' WHERE program_id = g.id AND status = 'waiting';
  v_held := EXISTS (SELECT 1 FROM public.loyalty_balances WHERE program_id = g.id)
    OR EXISTS (SELECT 1 FROM public.loyalty_cards c CROSS JOIN LATERAL public.loyalty_unanswered(c.brand_id, g.started_at) u WHERE c.id = g.card_id);
  UPDATE public.loyalty_programs SET stage = CASE WHEN v_held THEN 'closing' ELSE 'closed' END, closing_from = g.stage, closing_at = now(),
         last_earn_at = CASE WHEN v_held THEN now() + interval '90 days' ELSE now() END,
         last_use_at = CASE WHEN v_held THEN now() + interval '180 days' ELSE now() END,
         new_people_until = COALESCE(new_people_until, now()), lock_version = lock_version + 1, updated_at = now()
   WHERE id = g.id;
  IF NOT v_held THEN PERFORM public.loyalty_end_requests(g.card_id); RETURN; END IF;
  PERFORM 1 FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id WHERE h.id = ANY (ARRAY(SELECT q.holder_id FROM public.loyalty_balances q WHERE q.program_id = g.id)) ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h;
  -- Never before the program's last day to use.
  UPDATE public.loyalty_rewards SET expires_at = now() + interval '180 days', first_ends_at = now() + interval '180 days'
   WHERE program_id = g.id AND state IN ('ready','held') AND expires_at < now() + interval '180 days';
  IF p_tell THEN PERFORM public.loyalty_tell_closing(g.id, 'closing'); END IF;
END $fn$;

-- "Lantern Room's visits program ends Mar 24. You need 2 more visits." Someone
-- whose visits can't add to it, the same rule as their card, is told only about
-- a reward they already have, with the last day it can be used, and otherwise
-- nothing. How far there is to go is left out while nothing that counts is still
-- to come, and the day while every one left is a day off: then only that it ends.
CREATE FUNCTION public.loyalty_tell_closing(p_program_id uuid, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE g public.loyalty_programs%ROWTYPE; c public.loyalty_cards%ROWTYPE; v public.loyalty_program_versions%ROWTYPE; x record; v_may uuid[]; v_starts text; v_more text; v_short bigint; v_use date; v_today date; v_counts jsonb; v_asked jsonb; v_ahead boolean;
BEGIN
  SELECT * INTO g FROM public.loyalty_programs WHERE id = p_program_id AND stage = 'closing';
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO c FROM public.loyalty_cards WHERE id = g.card_id;
  SELECT * INTO v FROM public.loyalty_program_versions WHERE id = g.live_version_id;
  v_starts := format('%s’s %s program ends %s. ', c.brand_name, g.kind, public.loyalty_day_words(public.loyalty_last_on(c.brand_id, g.last_earn_at)));
  v_today := (now() AT TIME ZONE public.loyalty_timezone(c.brand_id))::date;
  v_may := ARRAY(SELECT public.loyalty_who_may_earn(c.brand_id, NULL, ARRAY(SELECT (SELECT h.account_id FROM public.loyalty_holders h WHERE h.id = b.holder_id) FROM public.loyalty_balances b WHERE b.program_id = g.id)));
  FOR x IN SELECT b.holder_id AS id, (SELECT h.account_id FROM public.loyalty_holders h WHERE h.id = b.holder_id) AS account_id, b.amount, b.promise, b.ahead FROM public.loyalty_balances b WHERE b.program_id = g.id ORDER BY b.holder_id LOOP
    IF x.account_id = ANY (v_may) AND public.loyalty_event_earns(g, c.brand_id, x.id, NULL) THEN
      v_short := CASE g.kind WHEN 'visits' THEN (x.promise->>'visitsNeeded')::bigint ELSE public.loyalty_low_price(v.rewards) END - GREATEST(x.amount, 0);
      v_more := CASE WHEN v_short <= 0 THEN 'You have enough for a reward.'
        WHEN g.kind = 'visits' THEN format('You need %s.', public.loyalty_count(v_short, 'more visit', 'more visits'))
        ELSE format('You need %s.', public.loyalty_count(v_short, 'more point', 'more points')) END;
      -- Most hold the same deal, so it is looked up once.
      v_counts := CASE g.kind WHEN 'visits' THEN jsonb_build_array(x.promise->'counts', x.ahead->-1->'counts') ELSE jsonb_build_array(v.counts) END;
      IF v_counts IS DISTINCT FROM v_asked THEN
        v_asked := v_counts;
        v_ahead := EXISTS (SELECT 1 FROM jsonb_array_elements(v_counts) y WHERE (y.value->>'all')::boolean
          OR public.loyalty_anything_on(c.brand_id, y.value, now(), g.last_earn_at, public.loyalty_last_on(c.brand_id, g.last_earn_at), true));
      END IF;
      IF v_short > 0 AND NOT v_ahead THEN v_more := ''; END IF;
    ELSE
      -- The last day that isn't a day off, of the reward that ends first.
      SELECT q.use_by INTO v_use FROM (
        SELECT public.loyalty_reward_ends_on(r.id) AS ends, COALESCE(NULLIF(r.promise->'blackoutDays', 'null'), '[]') AS off FROM public.loyalty_rewards r CROSS JOIN LATERAL public.loyalty_use_now(r.id) u
         WHERE g.kind = 'visits' AND r.holder_id = x.id AND r.program_id = g.id AND r.state IN ('ready','held') AND u.state IN ('ready','held')
        UNION ALL
        SELECT public.loyalty_last_on(c.brand_id, g.last_use_at), to_jsonb(n.blackout_days) FROM public.loyalty_program_versions n
         WHERE g.kind = 'points' AND n.id = public.loyalty_version_for(g.id, NULL, x.account_id) AND x.amount >= public.loyalty_low_price(n.rewards) AND public.loyalty_still_open(g.last_use_at, c.brand_id, NULL, x.account_id)) r
        CROSS JOIN LATERAL (SELECT max(d.day::date) AS use_by FROM generate_series(LEAST(v_today, r.ends)::timestamp, r.ends::timestamp, interval '1 day') d(day) WHERE NOT r.off ? d.day::date::text) q
       ORDER BY q.use_by LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      v_more := format(CASE g.kind WHEN 'visits' THEN 'You have a reward. Use it by %s.' ELSE 'You have enough for a reward. Use it by %s.' END, public.loyalty_day_words(v_use));
      IF v_use IS NULL THEN v_more := ''; END IF;
    END IF;
    PERFORM public.loyalty_say(x.account_id, c.id, p_kind, g.id::text || ':' || g.closing_at::date,
      CASE g.kind WHEN 'visits' THEN 'Your visits program is ending' ELSE 'Your points are ending' END, rtrim(v_starts || v_more),
      'A program on one of your loyalty cards is ending.', ARRAY['push','email'], jsonb_build_object('programId', g.id));
  END LOOP;
END $fn$;

-- What a program could still cost, for the closing screen.
CREATE FUNCTION public.loyalty_stage_preview(p_program_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH g AS (SELECT p.*, c.brand_id, public.loyalty_timezone(c.brand_id) AS zone, public.loyalty_events_per_month(c.brand_id) * 3 AS chances
               FROM public.loyalty_programs p JOIN public.loyalty_cards c ON c.id = p.card_id WHERE p.id = p_program_id),
  v AS (SELECT x.* FROM g JOIN public.loyalty_program_versions x ON x.id = public.loyalty_version_now(g.id)),
  h AS (SELECT CASE WHEN g.kind = 'visits' THEN GREATEST(b.amount, 0) + g.chances >= (b.promise->>'visitsNeeded')::bigint AND b.amount > 0
                 ELSE b.amount < public.loyalty_low_price(v.rewards) AND b.amount > 0
                  AND b.amount + g.chances * (v.usual_spend_minor / g.step_minor) >= public.loyalty_low_price(v.rewards) END AS could,
               CASE WHEN g.kind = 'visits' THEN (b.promise->'rewards'->0->>'worthMinor')::bigint
                 ELSE (SELECT (r.value->>'worthMinor')::bigint FROM jsonb_array_elements(v.rewards) r ORDER BY (r.value->>'price')::bigint LIMIT 1) END AS worth
          FROM g, v, public.loyalty_balances b WHERE b.program_id = g.id),
  p AS (SELECT public.loyalty_host_program(p_program_id) AS j)
  SELECT jsonb_build_object('people', p.j->'people', 'lastEarnOn', p.j->'lastEarnOn', 'lastUseOn', p.j->'lastUseOn', 'rewardsReady', p.j->'rewardsOwed',
    'couldFill', (SELECT count(*) FILTER (WHERE could) FROM h),
    'mostCostMinor', (p.j->>'owedWorthMinor')::bigint + (SELECT COALESCE(sum(worth) FILTER (WHERE could), 0) FROM h), 'headStartPeople', 0) FROM p
$fn$;

-- ── Start, head start, stop, resume, close, keep going, delete ──────────────
CREATE FUNCTION public.loyalty_program_stage_once(p_program_id uuid, p_action text, p_expected integer DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_user uuid := auth.uid(); c public.loyalty_cards%ROWTYPE; g public.loyalty_programs%ROWTYPE; v_version uuid; v_out jsonb; v_view jsonb;
  v_usual jsonb; v_spend jsonb; v_num numeric; v_den numeric; v_given integer; v_code text; v_more text;
BEGIN
  SELECT x.* INTO c FROM public.loyalty_cards x JOIN public.loyalty_programs y ON y.card_id = x.id WHERE y.id = p_program_id;
  IF NOT public.loyalty_may(c.brand_id, v_user, 'edit') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF NOT public.loyalty_serving(c.brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
  -- Starting or growing needs the switch on. Winding down never does.
  IF p_action IN ('start','head_start','resume','cancel_close') AND NOT public.loyalty_on(c.brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
  BEGIN
    PERFORM public.loyalty_lock_card(c.id);
    SELECT * INTO g FROM public.loyalty_programs WHERE id = p_program_id;
    IF g.id IS NULL OR p_expected IS NOT NULL AND p_expected <> g.lock_version THEN PERFORM public.loyalty_refuse('changed_elsewhere'); END IF;
    IF p_action IN ('start','resume','cancel_close') THEN
      v_usual := public.loyalty_usual_spend(c.brand_id, public.loyalty_brand_currency(c.brand_id));
      SELECT num, den INTO v_num, v_den FROM public.loyalty_card_share(c.brand_id, '{}', v_usual);
    END IF;

    CASE p_action
    WHEN 'start' THEN
      IF g.stage <> 'draft' THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      IF c.clock_stopped_since IS NOT NULL THEN PERFORM public.loyalty_refuse('clock_stopped'); END IF;
      SELECT id INTO v_version FROM public.loyalty_program_versions WHERE program_id = g.id AND status = 'draft';
      -- A draft can wait while people start coming. The spend is what it is now.
      v_spend := CASE WHEN g.currency = public.loyalty_brand_currency(c.brand_id) THEN v_usual ELSE public.loyalty_usual_spend(c.brand_id, g.currency) END;
      IF (v_spend->>'enough')::boolean AND (v_spend->>'minor')::bigint > 0 THEN
        UPDATE public.loyalty_program_versions SET usual_spend_minor = (v_spend->>'minor')::bigint WHERE id = v_version;
      ELSIF (v_spend->>'minor')::bigint > 0 AND EXISTS (SELECT 1 FROM public.loyalty_program_versions WHERE id = v_version AND usual_spend_minor = 0) THEN
        PERFORM public.loyalty_refuse('not_free');
      END IF;
      -- So is how far away the first reward is.
      IF g.kind = 'points' AND (SELECT (public.loyalty_work_out(g.step_minor, v.usual_spend_minor, v.giveback_bps, false, public.loyalty_deal(v.id), 0)->>'tooFar')::boolean
                                  FROM public.loyalty_program_versions v WHERE v.id = v_version) THEN PERFORM public.loyalty_refuse('too_far'); END IF;
      UPDATE public.loyalty_program_versions SET status = 'live', starts_at = now() WHERE id = v_version;
      UPDATE public.loyalty_programs SET stage = 'live', started_at = now(), live_version_id = v_version WHERE id = g.id;
      PERFORM public.loyalty_must_fit(c.brand_id, v_usual, v_num, v_den);
      UPDATE public.loyalty_cards SET currency = g.currency, updated_at = now() WHERE id = c.id;
    WHEN 'head_start' THEN
      IF g.stage <> 'live' THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      -- Written down and answered at once. The 15-minute job gives it
      -- (loyalty_head_starts), and the host card shows how far it has got.
      SELECT * INTO c FROM public.loyalty_cards WHERE id = c.id;
      IF c.head_start_asked_at IS NOT NULL AND c.head_start_done_at IS NULL THEN v_given := c.head_start_people;
      ELSE
        v_given := public.loyalty_head_start_people(c.id);
        IF v_given > 0 THEN
          UPDATE public.loyalty_cards SET head_start_asked_at = now(), head_start_by = v_user, head_start_people = v_given, head_start_given = 0, head_start_done_at = NULL WHERE id = c.id;
        END IF;
      END IF;
    WHEN 'stop' THEN
      IF g.stage <> 'live' THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      UPDATE public.loyalty_programs SET stage = 'stopped', stopped_by = 'host', new_people_until = now() WHERE id = g.id;
    WHEN 'resume' THEN
      IF g.stage <> 'stopped' THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      IF g.stopped_by <> 'host' THEN PERFORM public.loyalty_refuse('stopped_for_refusals'); END IF;
      UPDATE public.loyalty_programs SET stage = 'live', stopped_by = NULL, new_people_until = NULL WHERE id = g.id;
      PERFORM public.loyalty_must_fit(c.brand_id, v_usual, v_num, v_den);
    WHEN 'close' THEN
      IF g.stage NOT IN ('live','stopped') THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      PERFORM public.loyalty_close_program(g.id);
    WHEN 'cancel_close' THEN
      IF g.stage <> 'closing' OR NOT public.loyalty_still_open(g.last_earn_at, c.brand_id, p_nights => false) THEN PERFORM public.loyalty_refuse('wrong_stage'); END IF;
      UPDATE public.loyalty_programs SET stage = g.closing_from, new_people_until = CASE WHEN g.closing_from = 'live' THEN NULL ELSE new_people_until END,
             closing_from = NULL, closing_at = NULL, last_earn_at = NULL, last_use_at = NULL WHERE id = g.id;
      PERFORM public.loyalty_must_fit(c.brand_id, v_usual, v_num, v_den);
      PERFORM public.loyalty_tell_holders(g.id, 'closing_cancelled', g.id::text || ':' || g.closing_at::date, 'Good news',
        format('%s’s %s program is carrying on after all.', c.brand_name, g.kind), 'A program on one of your loyalty cards is carrying on.');
    WHEN 'delete' THEN
      BEGIN
        DELETE FROM public.loyalty_programs WHERE id = g.id;
      EXCEPTION WHEN foreign_key_violation THEN PERFORM public.loyalty_refuse('has_holders');
      END;
    ELSE PERFORM public.loyalty_refuse('bad_request');
    END CASE;

    IF p_action <> 'delete' THEN UPDATE public.loyalty_programs SET lock_version = lock_version + 1, updated_at = now() WHERE id = g.id; END IF;
    v_view := CASE WHEN p_action = 'delete' THEN jsonb_build_object('people', 0, 'lastEarnOn', NULL, 'lastUseOn', NULL, 'rewardsReady', 0,
      'couldFill', 0, 'mostCostMinor', 0, 'headStartPeople', 0) ELSE public.loyalty_stage_preview(g.id) END;
    IF p_action = 'start' THEN v_given := public.loyalty_head_start_people(c.id); END IF;
    v_out := jsonb_build_object('ok', true, 'program', public.loyalty_host_program(g.id),
      'preview', v_view || jsonb_build_object('headStartPeople', COALESCE(v_given, 0)), 'saved', NOT p_preview);
    IF p_preview THEN RAISE EXCEPTION USING ERRCODE = 'LY002'; END IF;
  EXCEPTION WHEN SQLSTATE 'LY002' THEN NULL;
  END;
  RETURN v_out;
EXCEPTION
  WHEN SQLSTATE 'LY001' THEN
    GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
    RETURN public.loyalty_refusal(v_code, v_more);
  WHEN data_exception THEN RETURN public.loyalty_refusal('bad_request');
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
