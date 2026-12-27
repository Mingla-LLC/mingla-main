-- Issue #5022: loyalty cards, step 2. Part 4: from a check-in to a stamp.
--
-- A check-in, an undo, a refund or a new owner only leaves a note in
-- loyalty_queue, from a trigger in the same save. The triggers hang on the
-- facts themselves (tickets.used_at, checked_in_at, refunds, disputes), so
-- every check-in call that exists today or later is covered and none of them
-- had to be re-created: their answers are untouched.
--
-- I-5022-LOYALTY-DOOR-NEVER-WAITS (declared in earning test): every loyalty trigger on a check-in, order or refund table swallows its own failure, waits at most 80 ms for any lock, writes at most one queue row, and all of them together cost one save about 250 ms at the very most
-- I-5022-LOYALTY-ONE-STAMP-A-DAY (declared in earning test): a stamp belongs to a person, program and host day, and is on exactly while at least one check-in behind it stands
-- I-5022-LOYALTY-MONEY-FROM-RECORDS (declared in earning test): points kept after a refund or bank reversal come from refund, dispute and instalment records, never from ticket status

BEGIN;

-- ── What happened ───────────────────────────────────────────────────────────
-- The day the event started, in the event's time zone.
CREATE FUNCTION public.loyalty_host_day(p_event_id uuid, p_event_date_id uuid, p_booked_at timestamptz, p_at timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_zone text; v_start timestamptz;
BEGIN
  SELECT d.start_at, d.timezone INTO v_start, v_zone FROM public.event_dates d
   WHERE d.event_id = p_event_id
   ORDER BY (d.id = p_event_date_id) DESC NULLS LAST,
            (p_at BETWEEN d.start_at - interval '120 minutes' AND d.end_at + interval '360 minutes') DESC,
            abs(extract(epoch FROM d.start_at - p_at)), d.id
   LIMIT 1;
  SELECT COALESCE(NULLIF(btrim(v_zone), ''), NULLIF(btrim(e.timezone), ''), public.loyalty_timezone(e.brand_id)) INTO v_zone FROM public.events e WHERE e.id = p_event_id;
  RETURN (COALESCE(p_booked_at, v_start, p_at) AT TIME ZONE v_zone)::date;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN (COALESCE(p_booked_at, v_start, p_at) AT TIME ZONE 'UTC')::date;
END $fn$;

-- What each ticket of an order cost after discounts, and how much of that is
-- still paid. On a payment plan the first payment is the order's own total and
-- each instalment adds to it. An add-on earns nothing, so money for one is
-- never ticket money, neither coming in nor going back.
CREATE FUNCTION public.loyalty_order_money(p_order_id uuid) RETURNS TABLE(ticket_id uuid, paid bigint, kept bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  o public.orders%ROWTYPE; l record; t record; v_in numeric; v_all numeric; v_back numeric; v_left numeric; v_price numeric; v_n integer; v_i integer;
  v_ids uuid[] := '{}'; v_paid numeric[] := '{}'; v_kept numeric[] := '{}'; v_named numeric := 0; v_sum numeric := 0; v_off numeric; v_extra numeric := 0; v_extra_in numeric := 0; v_extra_all numeric := 0;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_in := o.total_cents; v_all := o.total_cents;
  IF o.installment_plan_root THEN
    SELECT v_in + COALESCE(sum(i.amount_cents) FILTER (WHERE i.status IN ('collected','refunded')), 0),
           v_all + COALESCE(sum(i.amount_cents) FILTER (WHERE i.status NOT IN ('cancelled','superseded')), 0)
      INTO v_in, v_all FROM public.order_installments i WHERE i.order_id = o.id;
    -- The part of a plan that pays for add-ons: with the first payment, or
    -- spread over the instalments.
    SELECT COALESCE(sum(a.total_cents), 0) INTO v_extra FROM public.order_add_on_line_items a WHERE a.order_id = o.id AND a.plan_choice IS DISTINCT FROM 'spread';
    SELECT v_extra + COALESCE(sum(i.addon_portion_minor) FILTER (WHERE i.status IN ('collected','refunded')), 0),
           v_extra + COALESCE(sum(i.addon_portion_minor) FILTER (WHERE i.status NOT IN ('cancelled','superseded')), 0)
      INTO v_extra_in, v_extra_all FROM public.order_installments i WHERE i.order_id = o.id;
  END IF;
  SELECT COALESCE(sum(x.amount_cents), 0) INTO v_extra FROM public.refund_add_on_line_items x JOIN public.refunds r ON r.id = x.refund_id
   WHERE r.order_id = o.id AND r.status = 'succeeded';

  -- All the money sent back that was not for an add-on, and bank reversals the
  -- host lost. What the named tickets take is taken off it further down.
  SELECT COALESCE(sum(r.amount_cents), 0) INTO v_back FROM public.refunds r WHERE r.order_id = o.id AND r.status = 'succeeded';
  IF o.installment_plan_root THEN
    SELECT GREATEST(v_back, COALESCE(sum(i.refunded_amount_cents), 0)) INTO v_back FROM public.order_installments i WHERE i.order_id = o.id;
  END IF;
  v_back := v_back - v_extra;
  IF o.payment_status = 'refunded' AND NOT EXISTS (SELECT 1 FROM public.refunds r WHERE r.order_id = o.id AND r.status = 'succeeded') THEN v_back := v_in; END IF;
  v_back := v_back
    + COALESCE((SELECT sum(d.amount) FROM public.stripe_disputes d WHERE d.order_id = o.id AND d.status = 'lost'), 0)
    + COALESCE((SELECT sum(d.amount_cents) FROM public.paystack_disputes d WHERE d.is_resolved AND lower(COALESCE(d.resolution, '')) IN ('merchant-accepted','merchant_accepted','accepted')
        AND (d.order_id = o.id OR d.order_installment_id IN (SELECT i.id FROM public.order_installments i WHERE i.order_id = o.id))), 0);

  FOR l IN SELECT li.id, li.ticket_type_id, li.total_cents,
                  COALESCE((SELECT sum(x.amount_cents) FROM public.refund_line_items x JOIN public.refunds r ON r.id = x.refund_id AND r.status = 'succeeded'
                             WHERE x.order_line_item_id = li.id AND NOT o.installment_plan_root), 0) AS returned,
                  (SELECT min(f.id::text)::uuid FROM public.order_line_items f WHERE f.order_id = o.id AND f.ticket_type_id = li.ticket_type_id) = li.id AS first_of_type
             FROM public.order_line_items li WHERE li.order_id = o.id ORDER BY li.id LOOP
    v_left := l.returned;
    SELECT count(*) INTO v_n FROM public.tickets x WHERE x.order_id = o.id
       AND (x.order_line_item_id = l.id OR x.order_line_item_id IS NULL AND x.ticket_type_id = l.ticket_type_id AND l.first_of_type);
    v_named := v_named + LEAST(l.returned, l.total_cents);
    v_i := 0;
    -- A named refund lands on tickets that were never used first.
    FOR t IN SELECT x.id FROM public.tickets x WHERE x.order_id = o.id
        AND (x.order_line_item_id = l.id OR x.order_line_item_id IS NULL AND x.ticket_type_id = l.ticket_type_id AND l.first_of_type)
       ORDER BY (x.status IN ('refunded','refund_pending','void')) DESC, (x.used_at IS NULL) DESC, x.used_at DESC, x.id LOOP
      v_price := div(l.total_cents, v_n) + CASE WHEN v_i < l.total_cents % v_n THEN 1 ELSE 0 END;
      v_i := v_i + 1;
      v_off := LEAST(v_price, v_left); v_left := v_left - v_off;
      v_ids := v_ids || t.id; v_paid := v_paid || v_price; v_kept := v_kept || (v_price - v_off);
      v_sum := v_sum + v_price - v_off;
    END LOOP;
  END LOOP;

  -- What the named tickets did not take is spread by price, in line with the
  -- money that was still there once they and the add-ons had gone back. A
  -- refund can name a ticket and be for more: a sum sent back from the card
  -- provider's own page names only the tickets it covers whole.
  v_in := v_in - v_extra;
  v_left := v_in - v_named;
  v_back := v_back - v_named;
  v_off := CASE WHEN v_back <= 0 OR v_in <= 0 THEN 0 WHEN v_back >= v_left THEN v_sum ELSE LEAST(v_sum, v_back * v_sum / v_left) END;
  v_all := v_all - v_extra_all;
  FOR v_i IN 1 .. cardinality(v_ids) LOOP
    ticket_id := v_ids[v_i];
    paid := CASE WHEN o.payment_status NOT IN ('paid','partial_refund','refunded') THEN 0
                 WHEN v_all > 0 AND o.installment_plan_root THEN div(v_paid[v_i] * (v_in + v_extra - v_extra_in), v_all) ELSE v_paid[v_i] END;
    kept := CASE WHEN v_sum <= 0 THEN 0 ELSE LEAST(paid, floor(
      CASE WHEN v_all > 0 AND o.installment_plan_root THEN div(v_kept[v_i] * (v_in + v_extra - v_extra_in), v_all) ELSE v_kept[v_i] END * (v_sum - v_off) / v_sum)) END;
    RETURN NEXT;
  END LOOP;
END $fn$;

-- Whose a check-in is now. A claimed ticket is the claimer's. Otherwise it is
-- the buyer's. A door sale belongs to whoever has proved that phone or email.
CREATE FUNCTION public.loyalty_owner(p_kind text, p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE x record; v_account uuid;
BEGIN
  IF p_kind = 'ticket' THEN
    SELECT t.transfer_state, t.holder_user_id, o.buyer_user_id, o.source, o.door_payment_method, o.buyer_email, COALESCE(o.buyer_phone_e164, o.buyer_phone) AS phone
      INTO x FROM public.tickets t JOIN public.orders o ON o.id = t.order_id WHERE t.id = p_id;
    v_account := CASE WHEN x.transfer_state = 'claimed' THEN x.holder_user_id ELSE x.buyer_user_id END;
    IF v_account IS NULL AND (x.source = 'door_sale' OR x.door_payment_method IS NOT NULL) THEN v_account := public.biz_resolve_verified_user(x.buyer_email, x.phone); END IF;
  ELSIF p_kind = 'rsvp' THEN SELECT r.user_id INTO v_account FROM public.event_rsvps r WHERE r.id = p_id;
  ELSE SELECT CASE WHEN g.claimed_at IS NOT NULL THEN g.matched_user_id END INTO v_account FROM public.event_rsvp_guests g WHERE g.id = p_id;
  END IF;
  RETURN v_account;
END $fn$;

-- Everything the worker needs to know about one check-in, read now.
CREATE FUNCTION public.loyalty_facts(p_kind text, p_id uuid) RETURNS TABLE(brand_id uuid, event_id uuid, event_type text, ticket_type_id uuid,
  account_id uuid, came_at timestamptz, host_day date, paid bigint, kept bigint, currency text, title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE t public.tickets%ROWTYPE; o public.orders%ROWTYPE; v_date uuid;
BEGIN
  IF p_kind = 'ticket' THEN
    SELECT * INTO t FROM public.tickets WHERE id = p_id;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO o FROM public.orders WHERE id = t.order_id;
    came_at := t.used_at;
    account_id := public.loyalty_owner('ticket', t.id);
    SELECT m.paid, m.kept INTO paid, kept FROM public.loyalty_order_money(o.id) m WHERE m.ticket_id = t.id;
    paid := COALESCE(paid, 0); kept := COALESCE(kept, 0);
    ticket_type_id := t.ticket_type_id; currency := upper(btrim(o.currency::text)); event_id := t.event_id;
    SELECT s.event_date_id INTO v_date FROM public.scan_events s JOIN public.event_dates d ON d.id = s.event_date_id
     WHERE s.ticket_id = t.id AND s.scan_result = 'success' ORDER BY d.start_at LIMIT 1;
    host_day := public.loyalty_host_day(t.event_id, COALESCE(v_date, o.event_date_id), o.booked_start_at, COALESCE(t.used_at, now()));
  ELSIF p_kind = 'rsvp' THEN
    SELECT r.event_id, r.user_id, r.checked_in_at INTO event_id, account_id, came_at FROM public.event_rsvps r WHERE r.id = p_id;
    IF NOT FOUND THEN RETURN; END IF;
    paid := 0; kept := 0;
    host_day := public.loyalty_host_day(event_id, NULL, NULL, COALESCE(came_at, now()));
  ELSIF p_kind = 'rsvp_guest' THEN
    SELECT r.event_id, CASE WHEN x.claimed_at IS NOT NULL THEN x.matched_user_id END, x.checked_in_at INTO event_id, account_id, came_at
      FROM public.event_rsvp_guests x JOIN public.event_rsvps r ON r.id = x.rsvp_id WHERE x.id = p_id;
    IF NOT FOUND THEN RETURN; END IF;
    paid := 0; kept := 0;
    host_day := public.loyalty_host_day(event_id, NULL, NULL, COALESCE(came_at, now()));
  ELSE RETURN;
  END IF;
  SELECT e.brand_id, e.event_type, e.title INTO brand_id, event_type, title FROM public.events e WHERE e.id = event_id;
  RETURN NEXT;
END $fn$;

-- Which of these people may earn here? Never the host's own team, never anyone
-- who may check people in for that event, never Mingla's own accounts, never
-- someone who has blocked the host. Hardly any guest comes near the first three,
-- so the slow questions are only asked about the few who might be one: a list of
-- thousands takes about as long as reading it. The five words are in every
-- address admin_internal_email_rule can say yes to, and it still decides; the
-- suite checks that they are the right ones when the rule changes. team is never
-- true for someone who has blocked the host: nothing here tells a host of that.
CREATE FUNCTION public.loyalty_who_are(p_brand_id uuid, p_event_id uuid, p_accounts uuid[]) RETURNS TABLE(id uuid, may boolean, team boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  -- One look-up a person (OFFSET 0 keeps it that way), never a walk through everyone with an account.
  RETURN QUERY SELECT w.id, NOT w.blocked AND NOT w.theirs, w.theirs FROM (SELECT a.id,
      EXISTS (SELECT 1 FROM public.blocked_users x JOIN public.brands b ON b.id = p_brand_id WHERE x.blocker_id = a.id AND x.blocked_id = b.account_id) AS blocked,
      CASE WHEN a.id IN (SELECT b.account_id FROM public.brands b WHERE b.id = p_brand_id UNION ALL SELECT m.user_id FROM public.brand_team_members m WHERE m.brand_id = p_brand_id
                 UNION ALL SELECT z.user_id FROM public.event_scanners z WHERE z.event_id = p_event_id)
               THEN public.biz_brand_effective_rank(p_brand_id, a.id) <> 0 OR p_event_id IS NOT NULL AND public.issue_4931_can_check_in(p_event_id, a.id) ELSE false END
      OR CASE WHEN EXISTS (SELECT 1 FROM public.admin_internal_accounts i WHERE i.user_id = a.id) OR CASE WHEN u.email ~* 'mingla|example|test|invalid|localhost' THEN public.admin_internal_email_rule(u.email) ELSE false END
                 OR EXISTS (SELECT 1 FROM public.profiles y WHERE y.id = a.id AND y.email <> COALESCE(u.email, '') AND public.admin_internal_email_rule(y.email))
                 OR EXISTS (SELECT 1 FROM public.creator_accounts y WHERE y.id = a.id AND y.email <> COALESCE(u.email, '') AND public.admin_internal_email_rule(y.email))
               THEN public.admin_account_is_internal(a.id) ELSE false END AS theirs
    FROM (SELECT DISTINCT x.id FROM unnest(p_accounts) x(id)) a CROSS JOIN LATERAL (SELECT y.email FROM auth.users y WHERE y.id = a.id OFFSET 0) u) w;
END $fn$;
CREATE FUNCTION public.loyalty_who_may_earn(p_brand_id uuid, p_event_id uuid, p_accounts uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$ SELECT w.id FROM public.loyalty_who_are(p_brand_id, p_event_id, p_accounts) w WHERE w.may $fn$;
CREATE FUNCTION public.loyalty_may_earn(p_brand_id uuid, p_event_id uuid, p_account_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  RETURN p_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.loyalty_who_may_earn(p_brand_id, p_event_id, ARRAY[p_account_id]));
END $fn$;

-- ── Rounds ──────────────────────────────────────────────────────────────────
-- A full round becomes a reward and the next one starts on today's deal. If an
-- undo takes the count below zero, the last reward goes back too, unless it
-- has been used: then the next stamps fill the gap. A round that opens again
-- keeps the better parts of its own deal and the newer one.
CREATE FUNCTION public.loyalty_settle_rounds(p_balance_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE b public.loyalty_balances%ROWTYPE; g public.loyalty_programs%ROWTYPE; h record; r public.loyalty_rewards%ROWTYPE; v_need bigint; v_id uuid; v_ends timestamptz; v_filled integer := 0;
BEGIN
  -- One look-up inside the other: a plain join can read every holder when these tables look empty to the planner.
  SELECT x.account_id, x.card_id, c.brand_id, c.brand_name INTO h FROM (SELECT z.account_id, z.card_id FROM public.loyalty_holders z
   WHERE z.id = (SELECT y.holder_id FROM public.loyalty_balances y WHERE y.id = p_balance_id) OFFSET 0) x JOIN public.loyalty_cards c ON c.id = x.card_id;
  LOOP
    SELECT * INTO b FROM public.loyalty_balances WHERE id = p_balance_id FOR UPDATE;
    SELECT * INTO g FROM public.loyalty_programs WHERE id = b.program_id;
    EXIT WHEN g.kind <> 'visits';
    v_need := (b.promise->>'visitsNeeded')::bigint;
    IF b.amount >= v_need THEN
      v_ends := GREATEST(now() + make_interval(days => (b.promise->>'rewardDays')::integer), g.last_use_at);
      INSERT INTO public.loyalty_rewards(holder_id, balance_id, program_id, version_id, round, promise, reward, worth_minor, currency, state, expires_at, first_ends_at)
      VALUES (b.holder_id, b.id, g.id, g.live_version_id, b.round, b.promise, b.promise->'rewards'->0, (b.promise->'rewards'->0->>'worthMinor')::bigint, g.currency, 'ready', v_ends, v_ends)
      RETURNING id INTO v_id;
      INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind) VALUES (v_id, h.card_id, 'ready');
      INSERT INTO public.loyalty_entries(balance_id, amount, kind, reward_id, round) VALUES (b.id, -v_need, 'round_filled', v_id, b.round);
      UPDATE public.loyalty_balances SET round = round + 1, ahead = b.ahead - 0,
             promise = COALESCE(b.ahead->0, public.loyalty_deal(public.loyalty_version_now(g.id))) WHERE id = b.id;
      PERFORM public.loyalty_say(h.account_id, h.card_id, 'reward_ready', v_id::text, 'Your reward is ready',
        format('Ready to use: %s, until %s.', public.loyalty_mid(b.promise->'rewards'->0->>'title'),
          public.loyalty_day_words((v_ends AT TIME ZONE public.loyalty_timezone(h.brand_id))::date)),
        'A reward is ready on one of your loyalty cards.', ARRAY['push','email'], jsonb_build_object('rewardId', v_id));
      v_filled := v_filled + 1;
    ELSIF b.amount < 0 AND b.round > 1 THEN
      SELECT * INTO r FROM public.loyalty_rewards WHERE balance_id = b.id AND round = b.round - 1 AND state = 'ready' FOR UPDATE;
      EXIT WHEN NOT FOUND;
      UPDATE public.loyalty_rewards SET state = 'taken_back' WHERE id = r.id;
      INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind) VALUES (r.id, h.card_id, 'taken_back');
      INSERT INTO public.loyalty_entries(balance_id, amount, kind, reward_id, round) VALUES (b.id, (r.promise->>'visitsNeeded')::bigint, 'round_reopened', r.id, r.round);
      UPDATE public.loyalty_balances SET round = r.round, promise = r.promise, ahead = jsonb_build_array(b.promise) || b.ahead WHERE id = b.id;
    ELSE EXIT;
    END IF;
  END LOOP;
  RETURN v_filled;
END $fn$;

-- ── One day, one person, one program ────────────────────────────────────────
-- Makes the stamp and the points match the check-ins behind them. Running it
-- twice changes nothing.
CREATE FUNCTION public.loyalty_settle_visit(p_visit_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  y public.loyalty_visits%ROWTYPE; g public.loyalty_programs%ROWTYPE; b public.loyalty_balances%ROWTYPE; s public.loyalty_sources%ROWTYPE;
  v_on boolean; v_cap bigint; v_free bigint; v_pass integer; v_want bigint; v_net bigint; v_others bigint; v_keeper uuid; v_rewards jsonb; v_change bigint := 0;
BEGIN
  SELECT * INTO y FROM public.loyalty_visits WHERE id = p_visit_id FOR UPDATE;
  SELECT * INTO g FROM public.loyalty_programs WHERE id = y.program_id;
  SELECT * INTO b FROM public.loyalty_balances WHERE holder_id = y.holder_id AND program_id = g.id FOR UPDATE;

  IF g.kind = 'visits' THEN
    v_on := EXISTS (SELECT 1 FROM public.loyalty_sources WHERE visit_id = y.id AND stands);
    IF v_on <> y.stamp_on THEN
      UPDATE public.loyalty_visits SET stamp_on = v_on WHERE id = y.id;
      SELECT * INTO s FROM public.loyalty_sources WHERE visit_id = y.id ORDER BY stands DESC, removed_at DESC NULLS LAST, created_at DESC LIMIT 1;
      INSERT INTO public.loyalty_entries(balance_id, amount, kind, source_id, round, by_user, reason)
      VALUES (b.id, CASE WHEN v_on THEN 1 ELSE -1 END, CASE WHEN v_on THEN 'stamp' ELSE 'stamp_off' END, s.id, b.round, s.by_user, s.reason);
      PERFORM public.loyalty_settle_rounds(b.id);
    END IF;
    RETURN;
  END IF;

  v_rewards := (SELECT rewards FROM public.loyalty_program_versions WHERE id = public.loyalty_version_now(g.id));
  v_cap := COALESCE(y.cap_points, public.loyalty_high_price(v_rewards));
  v_free := LEAST(v_cap, GREATEST(1, public.loyalty_low_price(v_rewards) / 10));
  -- A free visit earns only on a day with nothing paid, and once.
  IF NOT EXISTS (SELECT 1 FROM public.loyalty_sources WHERE visit_id = y.id AND stands AND paid_minor > 0) THEN
    SELECT id INTO v_keeper FROM public.loyalty_sources WHERE visit_id = y.id AND stands AND kind <> 'head_start'
     ORDER BY (earned > taken_back) DESC, created_at, id LIMIT 1;
  END IF;
  -- Twice, so what one ticket gives back makes room for another that day.
  FOR v_pass IN 1 .. 2 LOOP
    FOR s IN SELECT * FROM public.loyalty_sources WHERE visit_id = y.id
              ORDER BY stands, (paid_minor > 0), created_at, id FOR UPDATE LOOP
      v_net := s.earned - s.taken_back;
      IF s.id = v_keeper AND s.earned = 0 THEN
        s.earned := v_free; s.free_visit := true;
      END IF;
      IF NOT s.stands THEN v_want := 0;
      ELSIF s.kind = 'head_start' THEN v_want := s.earned;
      ELSIF s.free_visit AND s.paid_minor = 0 THEN v_want := CASE WHEN s.id IS NOT DISTINCT FROM v_keeper THEN s.earned ELSE 0 END;
      ELSIF s.paid_minor > 0 THEN v_want := div(s.earned::numeric * s.kept_minor, s.paid_minor);
      ELSE v_want := 0;
      END IF;
      -- One day earns no more than the dearest reward.
      SELECT COALESCE(sum(earned - taken_back), 0) INTO v_others FROM public.loyalty_sources WHERE visit_id = y.id AND id <> s.id;
      v_want := GREATEST(0, LEAST(v_want, GREATEST(v_net, v_cap - v_others)));
      UPDATE public.loyalty_sources SET earned = s.earned, free_visit = s.free_visit, taken_back = s.earned - v_want WHERE id = s.id;
      IF v_want <> v_net THEN
        INSERT INTO public.loyalty_entries(balance_id, amount, kind, source_id, round, by_user, reason)
        VALUES (b.id, v_want - v_net, CASE WHEN v_want > v_net THEN 'points' ELSE 'points_back' END, s.id, b.round, s.by_user, s.reason);
        v_change := v_change + v_want - v_net;
      END IF;
    END LOOP;
  END LOOP;
  IF v_change <> 0 THEN
    INSERT INTO public.loyalty_tallies(card_id, points) SELECT h.card_id, v_change FROM public.loyalty_holders h WHERE h.id = y.holder_id;
  END IF;
END $fn$;

-- Finds or starts a guest's card, and holds it so nothing else moves it.
CREATE FUNCTION public.loyalty_hold_card(p_card_id uuid, p_account_id uuid) RETURNS public.loyalty_holders
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE h public.loyalty_holders%ROWTYPE;
BEGIN
  PERFORM public.loyalty_lock_account(p_account_id);
  -- Deleted while this was waiting for it.
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_account_id) THEN PERFORM public.loyalty_refuse('not_available'); END IF;
  INSERT INTO public.loyalty_holders(card_id, account_id) VALUES (p_card_id, p_account_id) ON CONFLICT (card_id, account_id) DO NOTHING;
  IF FOUND THEN INSERT INTO public.loyalty_tallies(card_id, people) VALUES (p_card_id, 1); END IF;
  SELECT * INTO h FROM public.loyalty_holders WHERE id = (SELECT mine.id FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = p_account_id OFFSET 0) mine WHERE mine.card_id = p_card_id) FOR UPDATE;
  RETURN h;
END $fn$;

-- Does this count for this guest? By what they were promised for the round they
-- are on, or for the newest one they have begun if that is a later one.
CREATE FUNCTION public.loyalty_counts_for(p_holder_id uuid, p_program_id uuid, p_event_id uuid, p_ticket_type_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT public.loyalty_counts(COALESCE(b.promise, d.deal)->'counts', p_event_id, p_ticket_type_id)
      OR public.loyalty_counts(COALESCE(b.ahead->-1, b.promise, d.deal)->'counts', p_event_id, p_ticket_type_id)
    FROM (SELECT public.loyalty_deal(public.loyalty_version_now(p_program_id)) AS deal) d
    LEFT JOIN (SELECT x.promise, x.ahead FROM public.loyalty_balances x JOIN public.loyalty_programs g ON g.id = x.program_id AND g.kind = 'visits'
                WHERE x.holder_id = p_holder_id AND x.program_id = p_program_id) b ON true
$fn$;

-- Finds or starts one guest's day on one program.
CREATE FUNCTION public.loyalty_open_visit(p_holder_id uuid, p_program_id uuid, p_day date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_id uuid; v_new_day boolean;
BEGIN
  INSERT INTO public.loyalty_balances(holder_id, program_id, promise)
  VALUES (p_holder_id, p_program_id, public.loyalty_deal(public.loyalty_version_now(p_program_id))) ON CONFLICT (holder_id, program_id) DO NOTHING;
  v_new_day := NOT EXISTS (SELECT 1 FROM public.loyalty_visits WHERE holder_id = p_holder_id AND host_day = p_day);
  INSERT INTO public.loyalty_visits(holder_id, program_id, host_day) VALUES (p_holder_id, p_program_id, p_day) ON CONFLICT (holder_id, program_id, host_day) DO NOTHING;
  SELECT id INTO v_id FROM public.loyalty_visits WHERE holder_id = p_holder_id AND program_id = p_program_id AND host_day = p_day;
  IF v_new_day THEN
    INSERT INTO public.loyalty_tallies(card_id, visits) SELECT h.card_id, 1 FROM public.loyalty_holders h WHERE h.id = p_holder_id;
  END IF;
  RETURN v_id;
END $fn$;

CREATE FUNCTION public.loyalty_visit_dates(p_holder_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  UPDATE public.loyalty_holders h SET first_visit_on = LEAST(h.first_visit_on, d.first), last_visit_on = COALESCE(d.last, h.last_visit_on),
         quiet_extra_days = CASE WHEN d.last > h.last_visit_on THEN 0 ELSE h.quiet_extra_days END
    FROM (SELECT min(v.host_day) AS first, max(v.host_day) AS last FROM public.loyalty_visits v
           WHERE v.holder_id = p_holder_id AND (SELECT bool_or(s.stands) FROM public.loyalty_sources s WHERE s.visit_id = v.id)) d
   WHERE h.id = p_holder_id
$fn$;

-- "That's 4 of 6 at Lantern Room. Two more for a free cocktail."
CREATE FUNCTION public.loyalty_progress_words(p_holder_id uuid, p_day date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH c AS (SELECT k.brand_name FROM public.loyalty_cards k WHERE k.id = (SELECT h.card_id FROM public.loyalty_holders h WHERE h.id = p_holder_id)),
  b AS (SELECT g.kind, x.amount, x.promise, v.stamp_on,
               (SELECT COALESCE(sum(s.earned - s.taken_back), 0)::bigint FROM public.loyalty_sources s WHERE s.visit_id = v.id) AS points
          FROM public.loyalty_visits v JOIN public.loyalty_balances x ON x.holder_id = v.holder_id AND x.program_id = v.program_id
          JOIN public.loyalty_programs g ON g.id = v.program_id WHERE v.holder_id = p_holder_id AND v.host_day = p_day),
  s AS (SELECT format('That’s %s of %s at %s. %s more for %s.', b.amount, b.promise->>'visitsNeeded', c.brand_name,
               COALESCE((ARRAY['One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven'])[(b.promise->>'visitsNeeded')::integer - b.amount::integer], '1'),
               public.loyalty_mid(b.promise->'rewards'->0->>'title')) AS words
          FROM b, c WHERE b.kind = 'visits' AND b.stamp_on AND b.amount > 0 AND b.amount < (b.promise->>'visitsNeeded')::bigint),
  p AS (SELECT format('+%s%s. You have %s.', public.loyalty_count(b.points, 'point', 'points'),
               CASE WHEN EXISTS (SELECT 1 FROM s) THEN '' ELSE ' at ' || c.brand_name END, to_char(GREATEST(b.amount, 0), 'FM999,999,990')) AS words
          FROM b, c WHERE b.kind = 'points' AND b.points > 0)
  SELECT NULLIF(concat_ws(' ', (SELECT words FROM s), (SELECT words FROM p)), '')
$fn$;

-- A check-in undone before its message went out says nothing.
CREATE FUNCTION public.loyalty_unsay(p_holder_id uuid, p_day date) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $fn$
  DELETE FROM public.loyalty_messages m
   WHERE m.id = ANY (ARRAY(SELECT n.id FROM public.loyalty_holders h CROSS JOIN LATERAL (SELECT x.id, x.kind, x.about, x.sent_at FROM public.loyalty_messages x WHERE x.account_id = h.account_id OFFSET 0) n
                            WHERE h.id = p_holder_id AND n.kind IN ('stamp_added','points_added') AND n.about = h.card_id::text || ':' || p_day AND n.sent_at IS NULL)) AND m.sent_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_visits y WHERE y.holder_id = p_holder_id AND y.host_day = p_day AND (SELECT bool_or(z.stands) FROM public.loyalty_sources z WHERE z.visit_id = y.id))
$fn$;

-- Was the check-in we counted undone before this later one? A second scan of a
-- weekend pass is not an undo.
CREATE FUNCTION public.loyalty_undone_since(p_kind text, p_id uuid, p_came_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.loyalty_sources z JOIN public.loyalty_queue q ON q.subject_kind = z.kind AND q.subject_id = z.subject_id AND q.action = 'undo'
      AND q.source = (extract(epoch FROM z.checked_in_at) * 1000000)::bigint::text WHERE z.kind = p_kind AND z.subject_id = p_id AND z.checked_in_at <> p_came_at AND NOT z.by_hand)
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_sources z WHERE z.kind = p_kind AND z.subject_id = p_id AND (z.removed_at IS NOT NULL OR z.by_hand))
$fn$;

-- Does this check-in count on this program? The one answer for the worker and
-- for "Who came?".
CREATE FUNCTION public.loyalty_scan_counts(g public.loyalty_programs, p_brand_id uuid, p_holder_id uuid, p_event_id uuid, p_ticket_type_id uuid, p_day date, p_came_at timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF g.stage NOT IN ('live','stopped','closing') OR p_came_at IS NULL OR p_came_at < g.started_at THEN RETURN false; END IF;
  IF p_came_at >= g.new_people_until AND NOT EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.holder_id = p_holder_id AND b.program_id = g.id) THEN RETURN false; END IF;
  RETURN public.loyalty_earns_on(p_brand_id, g.last_earn_at, p_day, p_came_at, p_came_at) AND public.loyalty_counts_for(p_holder_id, g.id, p_event_id, p_ticket_type_id);
END $fn$;

-- ── The worker's one step ───────────────────────────────────────────────────
-- Reads what is true now and makes the card match. Safe to run any number of
-- times, in any order. Says what it did.
CREATE FUNCTION public.loyalty_reconcile(p_kind text, p_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  f record; c public.loyalty_cards%ROWTYPE; g public.loyalty_programs%ROWTYPE; h public.loyalty_holders%ROWTYPE; s public.loyalty_sources%ROWTYPE;
  v_owner uuid; v_known boolean; v_moved boolean := false; v_visit uuid; v_stands boolean; v_pts bigint; v_spend bigint; v_note text := 'nothing_counts';
  v_first boolean; v_had boolean; v_words text; v_net bigint; v_new boolean := false; v_day date; v_came timestamptz; x record;
BEGIN
  IF p_kind = 'order' THEN
    FOR x IN SELECT t.id FROM public.tickets t WHERE t.order_id = p_id AND (t.used_at IS NOT NULL
               OR EXISTS (SELECT 1 FROM public.loyalty_sources y WHERE y.kind = 'ticket' AND y.subject_id = t.id)) ORDER BY t.id LOOP
      v_note := public.loyalty_reconcile('ticket', x.id);
    END LOOP;
    RETURN v_note;
  END IF;

  SELECT * INTO f FROM public.loyalty_facts(p_kind, p_id);
  IF NOT FOUND THEN RETURN 'gone'; END IF;
  SELECT * INTO c FROM public.loyalty_cards k WHERE k.brand_id = f.brand_id;
  IF NOT FOUND THEN RETURN 'no_card'; END IF;

  -- The stamp is for whoever held the ticket when it was checked in. The note
  -- says who that was, even if it has changed hands since.
  IF f.came_at IS NOT NULL THEN
    f.account_id := COALESCE((SELECT q.account_id FROM public.loyalty_queue q WHERE q.subject_kind = p_kind AND q.subject_id = p_id AND q.action = 'earn'
      AND q.source = (extract(epoch FROM f.came_at) * 1000000)::bigint::text), f.account_id);
  END IF;
  -- Whoever earned it first keeps it. If everything it gave has been undone it
  -- can go to a new owner.
  -- Read outwards from the one check-in, whatever the planner believes about
  -- how many rows these tables have.
  SELECT (SELECT y.account_id FROM public.loyalty_holders y WHERE y.id = (SELECT v.holder_id FROM public.loyalty_visits v WHERE v.id = z.visit_id)), bool_or(z.stands)
    INTO v_owner, v_known FROM public.loyalty_sources z WHERE z.kind = p_kind AND z.subject_id = p_id GROUP BY 1;
  IF v_owner IS NOT NULL AND NOT v_known AND f.came_at IS NOT NULL AND f.account_id IS NOT NULL AND f.account_id <> v_owner
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_sources z WHERE z.kind = p_kind AND z.subject_id = p_id AND z.removed_at IS NOT NULL) THEN
    v_moved := true; v_owner := NULL;
  ELSIF v_owner IS NOT NULL AND v_known AND f.came_at IS NOT NULL AND f.account_id <> v_owner AND public.loyalty_undone_since(p_kind, p_id, f.came_at) THEN
    -- Undone, passed on and checked in again before anyone looked: the first
    -- one goes back, then the new one counts.
    PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
    PERFORM public.loyalty_lock_account(v_owner);
    PERFORM 1 FROM public.loyalty_holders WHERE id = (SELECT mine.id FROM (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_owner OFFSET 0) mine WHERE mine.card_id = c.id) FOR UPDATE;
    UPDATE public.loyalty_sources z SET stands = false WHERE z.kind = p_kind AND z.subject_id = p_id;
    FOR x IN SELECT v.id, v.holder_id, v.host_day FROM public.loyalty_visits v WHERE v.id IN (SELECT z.visit_id FROM public.loyalty_sources z WHERE z.kind = p_kind AND z.subject_id = p_id) LOOP
      PERFORM public.loyalty_settle_visit(x.id);
      PERFORM public.loyalty_visit_dates(x.holder_id);
      PERFORM public.loyalty_unsay(x.holder_id, x.host_day);
    END LOOP;
    v_moved := true; v_owner := NULL;
  END IF;
  IF v_owner IS NULL THEN
    IF f.came_at IS NULL THEN RETURN 'not_checked_in'; END IF;
    IF NOT v_moved AND public.loyalty_spent(c.id, p_kind, p_id) THEN RETURN 'already_counted'; END IF;
    IF f.event_type = 'trip' THEN RETURN 'trip'; END IF;
    IF f.account_id IS NULL THEN RETURN 'no_account'; END IF;
    IF f.came_at >= c.clock_stopped_since OR EXISTS (SELECT 1 FROM public.loyalty_pauses z WHERE z.card_id = c.id AND f.came_at >= z.from_at AND f.came_at < z.to_at) THEN RETURN 'paused'; END IF;
    IF c.host_left_at IS NOT NULL THEN RETURN 'host_left'; END IF;
    IF NOT public.loyalty_may_earn(f.brand_id, f.event_id, f.account_id) THEN RETURN 'may_not_earn'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing')
                    AND f.came_at >= p.started_at AND public.loyalty_earns_on(c.brand_id, p.last_earn_at, f.host_day, f.came_at, f.came_at)) THEN RETURN 'nothing_counts'; END IF;
    v_owner := f.account_id;
  END IF;

  -- Programs first, then the guest: the same order a save takes them in.
  PERFORM 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft' ORDER BY p.id FOR SHARE;
  v_had := EXISTS (SELECT 1 FROM (SELECT y.card_id FROM public.loyalty_holders y WHERE y.account_id = v_owner OFFSET 0) mine WHERE mine.card_id = c.id);
  IF NOT v_had AND NOT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage IN ('live','stopped','closing')
      AND f.came_at >= p.started_at AND (p.new_people_until IS NULL OR f.came_at < p.new_people_until)
      AND public.loyalty_counts(public.loyalty_deal(public.loyalty_version_now(p.id))->'counts', f.event_id, f.ticket_type_id)) THEN
    RETURN 'nothing_counts';
  END IF;
  h := public.loyalty_hold_card(c.id, v_owner);
  v_first := h.last_visit_on IS NULL;

  FOR g IN SELECT * FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft' ORDER BY p.kind DESC, p.started_at LOOP
    SELECT * INTO s FROM public.loyalty_sources z WHERE z.program_id = g.id AND z.kind = p_kind AND z.subject_id = p_id FOR UPDATE;
    IF NOT FOUND OR v_moved THEN
      CONTINUE WHEN NOT public.loyalty_scan_counts(g, c.brand_id, h.id, f.event_id, f.ticket_type_id, f.host_day, f.came_at);
      v_visit := public.loyalty_open_visit(h.id, g.id, f.host_day);
      IF s.id IS NULL THEN
        INSERT INTO public.loyalty_sources(visit_id, program_id, kind, subject_id, event_id, checked_in_at)
        VALUES (v_visit, g.id, p_kind, p_id, f.event_id, f.came_at) RETURNING * INTO s;
      ELSE
        UPDATE public.loyalty_sources SET visit_id = v_visit, checked_in_at = f.came_at, earned = 0, taken_back = 0, paid_minor = 0, kept_minor = 0,
               free_visit = false, created_at = now() WHERE id = s.id RETURNING * INTO s;
      END IF;
      v_new := true;
    ELSIF NOT s.stands AND NOT s.by_hand AND f.came_at <> s.checked_in_at
      AND (g.stage = 'closed' OR NOT public.loyalty_earns_on(c.brand_id, g.last_earn_at, f.host_day, f.came_at, f.came_at)) THEN
      -- Undone, then checked in again when a visit on that day can't be added any more.
      CONTINUE;
    ELSIF g.stage <> 'closed' AND NOT s.by_hand AND f.came_at <> s.checked_in_at AND f.host_day <> (SELECT y.host_day FROM public.loyalty_visits y WHERE y.id = s.visit_id)
      AND (NOT s.stands AND s.removed_at IS NULL OR s.stands AND public.loyalty_undone_since(p_kind, p_id, f.came_at)) THEN
      -- Undone and checked in again on another day (the event moved, or the
      -- first scan was a mistake): the day is the new one.
      UPDATE public.loyalty_sources SET stands = false WHERE id = s.id;
      PERFORM public.loyalty_settle_visit(s.visit_id);
      SELECT y.host_day INTO v_day FROM public.loyalty_visits y WHERE y.id = s.visit_id;
      v_visit := public.loyalty_open_visit(h.id, g.id, f.host_day);
      UPDATE public.loyalty_sources SET visit_id = v_visit WHERE id = s.id RETURNING * INTO s;
      PERFORM public.loyalty_unsay(h.id, v_day);
    END IF;

    -- It stands while the guest is checked in (or was ticked by hand), nobody
    -- took it off, and it has not been refunded in full.
    v_stands := (f.came_at IS NOT NULL OR s.by_hand) AND s.removed_at IS NULL AND NOT (f.paid > 0 AND f.kept = 0);
    IF v_stands AND NOT s.stands THEN v_new := true; END IF;
    v_net := s.earned - s.taken_back;
    IF g.kind = 'points' AND v_stands AND f.paid > s.paid_minor THEN
      IF f.currency = g.currency THEN
        SELECT b.spend_left_minor + f.paid - s.paid_minor INTO v_spend FROM public.loyalty_balances b WHERE b.holder_id = h.id AND b.program_id = g.id FOR UPDATE;
        UPDATE public.loyalty_balances SET spend_left_minor = v_spend % g.step_minor WHERE holder_id = h.id AND program_id = g.id;
        -- One day earns no more than the dearest reward. What the ticket earned
        -- is written down whole, and settling the day holds it to that: if
        -- another ticket that day is refunded, this one has its own to give.
        UPDATE public.loyalty_visits SET cap_points = GREATEST(cap_points, (SELECT public.loyalty_high_price(v.rewards) FROM public.loyalty_program_versions v
          WHERE v.id = public.loyalty_version_now(g.id))) WHERE id = s.visit_id;
        v_pts := v_spend / g.step_minor;
        s.earned := CASE WHEN s.free_visit THEN GREATEST(s.earned, v_pts) ELSE s.earned + v_pts END;
      END IF;
      s.paid_minor := f.paid;
      s.free_visit := false;
    END IF;
    -- New points go in as not yet given. Settling the day gives them, so the
    -- entry and the refund share are worked out in one place.
    UPDATE public.loyalty_sources SET stands = v_stands, checked_in_at = COALESCE(f.came_at, checked_in_at), paid_minor = s.paid_minor,
           kept_minor = LEAST(f.kept, s.paid_minor), earned = s.earned, taken_back = s.earned - v_net, free_visit = s.free_visit
     WHERE id = s.id;
    PERFORM public.loyalty_settle_visit(s.visit_id);
    SELECT y.host_day INTO v_day FROM public.loyalty_visits y WHERE y.id = s.visit_id;
    v_came := COALESCE(f.came_at, s.checked_in_at);
    v_note := 'counted';
  END LOOP;

  IF v_note <> 'counted' THEN RETURN v_note; END IF;
  PERFORM public.loyalty_visit_dates(h.id);
  PERFORM public.loyalty_unsay(h.id, v_day);
  IF v_new AND v_came > now() - interval '9 days' THEN
    v_words := public.loyalty_progress_words(h.id, v_day);
    IF v_words IS NOT NULL THEN
      PERFORM public.loyalty_say(v_owner, c.id, CASE WHEN v_words LIKE '+%' THEN 'points_added' ELSE 'stamp_added' END, c.id::text || ':' || v_day,
        CASE WHEN v_words LIKE '+%' THEN 'Points added' ELSE 'Stamp added' END, v_words, 'Your visit was added to a loyalty card.',
        CASE WHEN v_first THEN ARRAY['push','email'] ELSE ARRAY['push'] END, jsonb_build_object('eventId', f.event_id));
    END IF;
  END IF;
  RETURN v_note;
END $fn$;

-- ── The queue ───────────────────────────────────────────────────────────────
-- Leaves one note. Never fails and never waits: whatever goes wrong in here,
-- the check-in or refund that called it carries on, and the sweep finds it.
-- All the notes of one save share a quarter of a second at most: once one has
-- had to give up, or they have taken 120 ms between them, the rest are left
-- for the sweep.
CREATE FUNCTION public.loyalty_note() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '80ms' AS $fn$
DECLARE v_brand uuid; v_kind text; v_id uuid; v_action text; v_source text; v_account uuid; n jsonb;
  v_start timestamptz := clock_timestamp(); v_ms numeric := COALESCE(NULLIF(current_setting('loyalty.note_ms', true), ''), '0')::numeric;
BEGIN
  IF v_ms >= 120 THEN RETURN NULL; END IF;
  <<note>>
  BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag_key = 'loyalty_enabled' AND f.is_enabled) THEN EXIT note; END IF;
  CASE TG_TABLE_NAME
  WHEN 'tickets' THEN
    v_kind := 'ticket'; v_id := NEW.id;
    IF TG_OP = 'UPDATE' AND NEW.used_at IS NULL THEN v_action := 'undo'; v_source := (extract(epoch FROM OLD.used_at) * 1000000)::bigint;
    ELSIF TG_OP = 'UPDATE' AND NEW.used_at IS NOT DISTINCT FROM OLD.used_at THEN v_action := 'owner'; v_source := NEW.transfer_state || ':' || COALESCE(NEW.holder_user_id::text, '');
    ELSE v_action := 'earn'; v_source := (extract(epoch FROM NEW.used_at) * 1000000)::bigint; END IF;
    IF v_action = 'earn' THEN v_account := CASE WHEN NEW.transfer_state = 'claimed' THEN NEW.holder_user_id ELSE (SELECT o.buyer_user_id FROM public.orders o WHERE o.id = NEW.order_id) END; END IF;
    SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = NEW.event_id;
  WHEN 'event_rsvps' THEN
    v_kind := 'rsvp'; v_id := NEW.id;
    IF TG_OP = 'UPDATE' AND NEW.checked_in_at IS NULL THEN v_action := 'undo'; v_source := (extract(epoch FROM OLD.checked_in_at) * 1000000)::bigint;
    ELSIF TG_OP = 'UPDATE' AND NEW.checked_in_at IS NOT DISTINCT FROM OLD.checked_in_at THEN v_action := 'owner'; v_source := COALESCE(NEW.user_id::text, '');
    ELSE v_action := 'earn'; v_source := (extract(epoch FROM NEW.checked_in_at) * 1000000)::bigint; v_account := NEW.user_id; END IF;
    SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id = NEW.event_id;
  WHEN 'event_rsvp_guests' THEN
    v_kind := 'rsvp_guest'; v_id := NEW.id;
    IF TG_OP = 'UPDATE' AND NEW.checked_in_at IS NULL THEN v_action := 'undo'; v_source := (extract(epoch FROM OLD.checked_in_at) * 1000000)::bigint;
    ELSIF TG_OP = 'UPDATE' AND NEW.checked_in_at IS NOT DISTINCT FROM OLD.checked_in_at THEN v_action := 'owner'; v_source := COALESCE(NEW.matched_user_id::text, '');
    ELSE v_action := 'earn'; v_source := (extract(epoch FROM NEW.checked_in_at) * 1000000)::bigint; IF NEW.claimed_at IS NOT NULL THEN v_account := NEW.matched_user_id; END IF; END IF;
    SELECT e.brand_id INTO v_brand FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id WHERE r.id = NEW.rsvp_id;
  ELSE
    -- orders, refunds, disputes and instalments all come back to the order.
    n := to_jsonb(NEW);
    v_kind := 'order'; v_action := 'money';
    v_id := CASE TG_TABLE_NAME WHEN 'orders' THEN NEW.id ELSE (n->>'order_id')::uuid END;
    IF v_id IS NULL AND TG_TABLE_NAME = 'paystack_disputes' THEN
      SELECT i.order_id INTO v_id FROM public.order_installments i WHERE i.id = (n->>'order_installment_id')::uuid;
    END IF;
    IF TG_TABLE_NAME = 'orders' THEN v_action := 'owner'; v_source := n->>'buyer_user_id';
    ELSE v_source := TG_TABLE_NAME || ':' || (n->>'id') || ':' || COALESCE(n->>'status', '') || ':' || COALESCE(n->>'refunded_amount_cents', '') || ':' || COALESCE(n->>'resolution', ''); END IF;
    SELECT e.brand_id INTO v_brand FROM public.orders o JOIN public.events e ON e.id = o.event_id WHERE o.id = v_id;
  END CASE;
  IF v_brand IS NULL OR v_id IS NULL OR NOT public.loyalty_serving(v_brand) THEN EXIT note; END IF;
  INSERT INTO public.loyalty_queue(brand_id, subject_kind, subject_id, action, source, account_id) VALUES (v_brand, v_kind, v_id, v_action, COALESCE(v_source, ''), v_account)
  ON CONFLICT (subject_kind, subject_id, action, source) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN v_ms := 120;
  END note;
  PERFORM set_config('loyalty.note_ms', round(v_ms + extract(epoch FROM clock_timestamp() - v_start) * 1000, 2)::text, true);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $fn$;

CREATE TRIGGER loyalty_note_ticket_in AFTER INSERT ON public.tickets
  FOR EACH ROW WHEN (NEW.used_at IS NOT NULL) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_ticket AFTER UPDATE OF used_at, holder_user_id, transfer_state ON public.tickets
  FOR EACH ROW WHEN (OLD.used_at IS DISTINCT FROM NEW.used_at OR NEW.used_at IS NOT NULL
    AND (OLD.holder_user_id IS DISTINCT FROM NEW.holder_user_id OR OLD.transfer_state IS DISTINCT FROM NEW.transfer_state))
  EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_rsvp AFTER UPDATE OF checked_in_at, user_id ON public.event_rsvps
  FOR EACH ROW WHEN (OLD.checked_in_at IS DISTINCT FROM NEW.checked_in_at OR NEW.checked_in_at IS NOT NULL AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_rsvp_guest AFTER UPDATE OF checked_in_at, matched_user_id, claimed_at ON public.event_rsvp_guests
  FOR EACH ROW WHEN (OLD.checked_in_at IS DISTINCT FROM NEW.checked_in_at OR NEW.checked_in_at IS NOT NULL
    AND (OLD.matched_user_id IS DISTINCT FROM NEW.matched_user_id OR OLD.claimed_at IS DISTINCT FROM NEW.claimed_at))
  EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_order AFTER UPDATE OF buyer_user_id ON public.orders
  FOR EACH ROW WHEN (NEW.buyer_user_id IS NOT NULL AND OLD.buyer_user_id IS DISTINCT FROM NEW.buyer_user_id) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_refund_in AFTER INSERT ON public.refunds
  FOR EACH ROW WHEN (NEW.status = 'succeeded') EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_refund AFTER UPDATE OF status ON public.refunds
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND 'succeeded' IN (OLD.status, NEW.status)) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_stripe_dispute_in AFTER INSERT ON public.stripe_disputes
  FOR EACH ROW WHEN (NEW.status = 'lost') EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_stripe_dispute AFTER UPDATE OF status, order_id ON public.stripe_disputes
  FOR EACH ROW WHEN ('lost' IN (OLD.status, NEW.status)) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_paystack_dispute_in AFTER INSERT ON public.paystack_disputes
  FOR EACH ROW WHEN (NEW.is_resolved) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_paystack_dispute AFTER UPDATE OF is_resolved, resolution, order_id ON public.paystack_disputes
  FOR EACH ROW WHEN (NEW.is_resolved) EXECUTE FUNCTION public.loyalty_note();
CREATE TRIGGER loyalty_note_instalment AFTER UPDATE OF status, refunded_amount_cents ON public.order_installments
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.refunded_amount_cents IS DISTINCT FROM NEW.refunded_amount_cents) EXECUTE FUNCTION public.loyalty_note();

-- Works through one note. A busy row is tried again without counting against
-- it; anything else counts, and the fifth failure raises an alert.
CREATE FUNCTION public.loyalty_work_note(p_note_id bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE q public.loyalty_queue%ROWTYPE; v_note text; v_error text; v_tries integer;
BEGIN
  -- The guest's account before the note about them: deleting an account clears
  -- its notes, so taking the note first could leave each waiting for the other.
  PERFORM public.loyalty_lock_account((SELECT account_id FROM public.loyalty_queue WHERE id = p_note_id AND done_at IS NULL));
  SELECT * INTO q FROM public.loyalty_queue WHERE id = p_note_id AND done_at IS NULL FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  BEGIN
    v_note := public.loyalty_reconcile(q.subject_kind, q.subject_id);
    -- A refund that names one ticket of several lands on one that was never
    -- used first. Who came has changed, so it may now be another one's.
    IF q.subject_kind = 'ticket' AND q.action IN ('earn','undo') THEN
      PERFORM public.loyalty_reconcile('order', t.order_id) FROM public.tickets t WHERE t.id = q.subject_id AND EXISTS (SELECT 1 FROM public.refunds r
        JOIN public.refund_line_items x ON x.refund_id = r.id WHERE r.order_id = t.order_id AND r.status = 'succeeded');
    END IF;
    PERFORM public.loyalty_settle_holds();
    UPDATE public.loyalty_queue SET done_at = now(), outcome = v_note, last_error = NULL WHERE id = q.id;
    RETURN true;
  EXCEPTION
    WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN
      UPDATE public.loyalty_queue SET next_try_at = now() + interval '1 minute', last_error = 'busy' WHERE id = q.id;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
      UPDATE public.loyalty_queue SET tries = tries + 1, last_error = left(v_error, 500),
             next_try_at = now() + LEAST(interval '6 hours', interval '1 minute' * power(4, LEAST(tries, 5))) WHERE id = q.id RETURNING tries INTO v_tries;
      IF v_tries >= 5 THEN PERFORM public.loyalty_alert('stuck_note', q.id::text, q.brand_id, jsonb_build_object('error', left(v_error, 200), 'kind', q.subject_kind, 'action', q.action)); END IF;
  END;
  RETURN false;
END $fn$;

-- Check-ins nobody has worked out yet, from when the brand's first running
-- program started (or p_from, if that is later).
CREATE FUNCTION public.loyalty_unanswered(p_brand_id uuid DEFAULT NULL, p_from timestamptz DEFAULT NULL) RETURNS TABLE(brand_id uuid, kind text, id uuid, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH live AS MATERIALIZED (SELECT c.brand_id, GREATEST(min(g.started_at), p_from) AS since FROM public.loyalty_cards c
      JOIN public.loyalty_programs g ON g.card_id = c.id AND g.stage IN ('live','stopped','closing')
     WHERE (p_brand_id IS NULL OR c.brand_id = p_brand_id) AND c.host_left_at IS NULL AND public.loyalty_serving(c.brand_id) GROUP BY c.brand_id),
  came AS (
    SELECT l.brand_id, 'ticket' AS kind, t.id, t.used_at AS at FROM live l JOIN public.events e ON e.brand_id = l.brand_id AND e.event_type <> 'trip'
      JOIN public.tickets t ON t.event_id = e.id AND t.used_at >= l.since
    UNION ALL
    SELECT l.brand_id, 'rsvp', r.id, r.checked_in_at FROM live l JOIN public.events e ON e.brand_id = l.brand_id
      JOIN public.event_rsvps r ON r.event_id = e.id AND r.checked_in_at >= l.since
    UNION ALL
    SELECT l.brand_id, 'rsvp_guest', x.id, x.checked_in_at FROM live l JOIN public.events e ON e.brand_id = l.brand_id
      JOIN public.event_rsvps r ON r.event_id = e.id JOIN public.event_rsvp_guests x ON x.rsvp_id = r.id AND x.checked_in_at >= l.since)
  SELECT * FROM came
   WHERE NOT EXISTS (SELECT 1 FROM public.loyalty_sources s WHERE s.kind = came.kind AND s.subject_id = came.id AND (s.checked_in_at = came.at OR s.by_hand OR s.removed_at IS NOT NULL))
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_queue q WHERE q.subject_kind = came.kind AND q.subject_id = came.id AND q.action = 'earn'
       AND q.source = (extract(epoch FROM came.at) * 1000000)::bigint::text AND q.done_at IS NOT NULL)
$fn$;

-- Counted tickets whose money is no longer what the card says: an instalment
-- paid, a refund, a lost bank reversal. For one brand, every order that ever
-- had one; for all of them, what changed since p_from.
CREATE FUNCTION public.loyalty_money_moved(p_brand_id uuid DEFAULT NULL, p_from timestamptz DEFAULT NULL)
RETURNS TABLE(brand_id uuid, ticket_id uuid, source_id uuid, paid bigint, kept bigint, more boolean, changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_orders uuid[];
BEGIN
  IF p_brand_id IS NOT NULL THEN
    -- One step at a time, each by its own index: a card has few tickets
    -- next to everyone's.
    v_orders := ARRAY(SELECT g.id FROM public.loyalty_cards c JOIN public.loyalty_programs g ON g.card_id = c.id AND g.stage <> 'closed' WHERE c.brand_id = p_brand_id);
    v_orders := ARRAY(SELECT s.subject_id FROM public.loyalty_sources s WHERE s.program_id = ANY (v_orders) AND s.kind = 'ticket');
    v_orders := ARRAY(SELECT DISTINCT t.order_id FROM public.tickets t WHERE t.id = ANY (v_orders));
    v_orders := ARRAY(SELECT o.id FROM public.orders o WHERE o.id = ANY (v_orders)
        AND (o.installment_plan_root OR o.payment_status <> 'paid' OR EXISTS (SELECT 1 FROM public.refunds f WHERE f.order_id = o.id)
          OR EXISTS (SELECT 1 FROM public.stripe_disputes d WHERE d.order_id = o.id) OR EXISTS (SELECT 1 FROM public.paystack_disputes d WHERE d.order_id = o.id)));
  ELSE
    v_orders := ARRAY(SELECT f.order_id FROM public.refunds f WHERE GREATEST(f.created_at, f.processed_at) > p_from
      UNION SELECT i.order_id FROM public.order_installments i WHERE i.updated_at > p_from
      UNION SELECT d.order_id FROM public.stripe_disputes d WHERE d.updated_at > p_from
      UNION SELECT COALESCE(d.order_id, i.order_id) FROM public.paystack_disputes d LEFT JOIN public.order_installments i ON i.id = d.order_installment_id WHERE d.updated_at > p_from);
  END IF;
  RETURN QUERY
    SELECT c.brand_id, t.id, s.id, m.paid, m.kept, n.now_paid > s.paid_minor OR n.now_kept > s.kept_minor OR n.now_stands AND NOT s.stands, w.at
      FROM public.tickets t JOIN public.loyalty_sources s ON s.kind = 'ticket' AND s.subject_id = t.id
      JOIN public.loyalty_programs g ON g.id = s.program_id AND g.stage <> 'closed' JOIN public.loyalty_cards c ON c.id = g.card_id AND public.loyalty_serving(c.brand_id)
      JOIN LATERAL (SELECT q.paid, q.kept FROM public.loyalty_order_money(t.order_id) q WHERE q.ticket_id = t.id) m ON true
      CROSS JOIN LATERAL (SELECT (t.used_at IS NOT NULL OR s.by_hand) AND s.removed_at IS NULL AND NOT (m.paid > 0 AND m.kept = 0) AS stands) y
      CROSS JOIN LATERAL (SELECT CASE WHEN g.kind = 'points' AND y.stands THEN GREATEST(m.paid, s.paid_minor) ELSE s.paid_minor END AS paid) p
      CROSS JOIN LATERAL (SELECT y.stands AS now_stands, p.paid AS now_paid, LEAST(m.kept, p.paid) AS now_kept) n
      CROSS JOIN LATERAL (SELECT max(x.at) AS at FROM (SELECT GREATEST(f.created_at, f.processed_at) AS at FROM public.refunds f WHERE f.order_id = t.order_id
        UNION ALL SELECT i.updated_at FROM public.order_installments i WHERE i.order_id = t.order_id
        UNION ALL SELECT d.updated_at FROM public.stripe_disputes d WHERE d.order_id = t.order_id
        UNION ALL SELECT d.updated_at FROM public.paystack_disputes d WHERE d.order_id = t.order_id OR d.order_installment_id IN (SELECT i.id FROM public.order_installments i WHERE i.order_id = t.order_id)) x) w
     WHERE t.order_id = ANY (v_orders) AND (n.now_stands <> s.stands OR n.now_paid <> s.paid_minor OR n.now_kept <> s.kept_minor);
END $fn$;

-- Finds what left no note: check-ins, undos, new owners and money. Every 15
-- minutes for everyone, from the last week. Once a day for each card, and as
-- soon as loyalty comes back on for all of Mingla, from any time at all
-- (p_brand_id). It compares what is true with what the card says, so nothing
-- that has been worked out is looked at again.
-- One insert, card by card by the card's id, then by note: two sweeps at once
-- wait for each other's notes in the same order, so neither blocks the other.
CREATE FUNCTION public.loyalty_sweep(p_brand_id uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_n integer := 0; v_from timestamptz := CASE WHEN p_brand_id IS NULL THEN now() - interval '8 days' ELSE '-infinity' END;
BEGIN
  INSERT INTO public.loyalty_queue(brand_id, subject_kind, subject_id, action, source)
  SELECT n.brand_id, n.kind, n.id, n.action, n.source FROM (
    SELECT u.brand_id, u.kind, u.id, 'earn' AS action, (extract(epoch FROM u.at) * 1000000)::bigint::text AS source FROM public.loyalty_unanswered(p_brand_id, v_from) u
    UNION ALL
    -- Checked in when nobody knew whose it was, and somebody has claimed it since.
    SELECT q.brand_id, q.subject_kind, q.subject_id, 'owner', 'found:' || o.id
      FROM public.loyalty_queue q CROSS JOIN LATERAL (SELECT public.loyalty_owner(q.subject_kind, q.subject_id) AS id) o
     WHERE q.outcome = 'no_account' AND q.subject_kind <> 'order' AND q.created_at > v_from AND (p_brand_id IS NULL OR q.brand_id = p_brand_id)
       AND NOT EXISTS (SELECT 1 FROM public.loyalty_sources s WHERE s.kind = q.subject_kind AND s.subject_id = q.subject_id)
       AND public.loyalty_serving(q.brand_id) AND o.id IS NOT NULL
    UNION ALL
    (SELECT DISTINCT c.brand_id, s.kind, s.subject_id, 'undo', (extract(epoch FROM s.checked_in_at) * 1000000)::bigint::text
      FROM public.loyalty_cards c JOIN public.loyalty_programs g ON g.card_id = c.id AND g.stage <> 'closed'
      JOIN public.loyalty_sources s ON s.program_id = g.id AND s.stands AND NOT s.by_hand AND s.checked_in_at > v_from
      LEFT JOIN public.tickets t ON s.kind = 'ticket' AND t.id = s.subject_id
      LEFT JOIN public.event_rsvps r ON s.kind = 'rsvp' AND r.id = s.subject_id
      LEFT JOIN public.event_rsvp_guests x ON s.kind = 'rsvp_guest' AND x.id = s.subject_id
     WHERE (p_brand_id IS NULL OR c.brand_id = p_brand_id) AND s.kind IN ('ticket','rsvp','rsvp_guest')
       AND COALESCE(t.used_at, r.checked_in_at, x.checked_in_at) IS NULL)
    UNION ALL
    (SELECT DISTINCT m.brand_id, 'ticket', m.ticket_id, 'money', 'found:' || m.paid || ':' || m.kept || ':' || COALESCE((extract(epoch FROM m.changed_at) * 1000000)::bigint, 0) FROM public.loyalty_money_moved(p_brand_id, v_from) m)
  ) n LEFT JOIN public.loyalty_cards k ON k.brand_id = n.brand_id
  ORDER BY k.id, n.kind, n.id, n.action, n.source
  ON CONFLICT (subject_kind, subject_id, action, source) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $fn$;

-- The server only. Two runs at once share the work and never do it twice.
-- One call is one save, and holds every guest it touched until it ends, so it
-- takes at most 20 notes: someone at the door is never kept waiting for long.
-- The notes are taken card by card, by the card's id, and each card is held
-- while its notes are worked out: the order everything else that takes several
-- cards goes in. A card that stays busy has its notes tried again in a minute.
CREATE FUNCTION public.loyalty_run_queue(p_limit integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '500ms' AS $fn$
DECLARE x record; v_id bigint; v_done integer := 0; v_failed integer := 0; v_ok boolean; v_n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag_key = 'loyalty_enabled' AND f.is_enabled) THEN
    RETURN jsonb_build_object('ok', true, 'done', 0, 'failed', 0, 'waiting', 0);
  END IF;
  FOR x IN SELECT c.id AS card_id, array_agg(q.id ORDER BY q.next_try_at, q.id) AS notes
             FROM (SELECT id, brand_id, next_try_at FROM public.loyalty_queue WHERE done_at IS NULL AND next_try_at <= now()
                    ORDER BY next_try_at, id LIMIT LEAST(GREATEST(p_limit, 1), 20)) q
             LEFT JOIN public.loyalty_cards c ON c.brand_id = q.brand_id GROUP BY c.id ORDER BY c.id LOOP
    BEGIN
      PERFORM 1 FROM public.loyalty_cards WHERE id = x.card_id FOR NO KEY UPDATE;
    EXCEPTION WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN
      UPDATE public.loyalty_queue SET next_try_at = now() + interval '1 minute', last_error = 'busy'
       WHERE id IN (SELECT id FROM public.loyalty_queue WHERE id = ANY (x.notes) AND done_at IS NULL FOR UPDATE SKIP LOCKED);
      GET DIAGNOSTICS v_n = ROW_COUNT; v_failed := v_failed + v_n;
      CONTINUE;
    END;
    FOREACH v_id IN ARRAY x.notes LOOP
      v_ok := public.loyalty_work_note(v_id);
      IF v_ok THEN v_done := v_done + 1; ELSIF NOT v_ok THEN v_failed := v_failed + 1; END IF;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'done', v_done, 'failed', v_failed,
    'waiting', (SELECT count(*) FROM public.loyalty_queue WHERE done_at IS NULL AND next_try_at <= now()));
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
