-- Shared set-up for the #5022 loyalty suites. Included with \ir inside their
-- own BEGIN ... ROLLBACK, so nothing here is ever kept.
DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled';

CREATE TEMP TABLE k(tag text PRIMARY KEY, id uuid NOT NULL);
GRANT SELECT ON k TO authenticated, anon;
CREATE TEMP SEQUENCE loy_phone START 2000000;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM k WHERE tag = p_tag $f$;
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_label; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.eq(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL %: got %, wanted %', p_label, p_got, p_want; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.as_server() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  -- A suite is one long save; each step gets its own quarter of a second.
  PERFORM set_config('loyalty.note_ms', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $f$;
-- And each row a suite writes directly gets its own too, or a slow machine would
-- skip notes a test is waiting for. The tests about the limit itself keep it.
CREATE FUNCTION pg_temp.fresh_note() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF COALESCE(current_setting('loy.keep', true), '') <> 'yes' THEN PERFORM set_config('loyalty.note_ms', '', true); END IF;
  RETURN NULL;
END $f$;
DO $f$ DECLARE t regclass; BEGIN
  FOR t IN SELECT DISTINCT g.tgrelid::regclass FROM pg_trigger g JOIN pg_proc p ON p.oid = g.tgfoid WHERE p.proname = 'loyalty_note' AND p.pronamespace = 'public'::regnamespace LOOP
    EXECUTE format('CREATE TRIGGER "0_fresh_note" AFTER INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION pg_temp.fresh_note()', t);
  END LOOP;
END $f$;
-- Runs a call as a signed-in person ('' is a stranger) and gives back its
-- answer, or the SQLSTATE and message as a json string.
CREATE FUNCTION pg_temp.as_a(p_tag text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v uuid := pg_temp.u(p_tag); v_role text := CASE WHEN p_tag = '' THEN 'anon' ELSE 'authenticated' END; v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v::text, ''), true);
    PERFORM set_config('request.jwt.claim.role', v_role, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v, 'role', v_role)::text, true);
    PERFORM set_config('role', v_role, true);
    EXECUTE 'SELECT to_jsonb(' || p_sql || ')' INTO r;
    PERFORM set_config('role', 'postgres', true);
    PERFORM pg_temp.as_server();
    RETURN r;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN to_jsonb(v_state || ' ' || v_msg);
  END;
END $f$;

CREATE FUNCTION pg_temp.person(p_tag text, p_name text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v, 'loy-' || p_tag || '-' || v || '@example.test');
  INSERT INTO public.profiles(id, first_name, last_name) VALUES (v, split_part(COALESCE(p_name, initcap(p_tag) || ' Guest'), ' ', 1), split_part(COALESCE(p_name, initcap(p_tag) || ' Guest'), ' ', 2))
    ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name;
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v, '+1555' || nextval('loy_phone'));
  -- Test addresses count as Mingla's own accounts, which never earn. These do.
  INSERT INTO public.admin_internal_accounts(user_id, is_internal, reason, marked_by) VALUES (v, false, 'Test guest', 'suite') ON CONFLICT (user_id) DO UPDATE SET is_internal = false;
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.phone(p_tag text) RETURNS text LANGUAGE sql AS $f$ SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(p_tag) $f$;

-- A brand with its owner, a manager, a finance seat, a marketing seat and
-- someone who scans for the whole brand. Loyalty on unless told otherwise.
CREATE FUNCTION pg_temp.brand(p_tag text, p_name text DEFAULT 'Lantern Room', p_on boolean DEFAULT true, p_currency text DEFAULT 'USD') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); v_owner uuid := pg_temp.person(p_tag || '_owner', 'Kemi Adeyemi'); r text;
BEGIN
  INSERT INTO public.creator_accounts(id, display_name) VALUES (v_owner, 'Kemi Adeyemi') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, default_currency, pricing_currency, payout_hold_cutover_at)
  VALUES (v, v_owner, p_name, 'loy-' || p_tag || '-' || v, CASE WHEN p_currency = 'NGN' THEN 'paystack' ELSE 'stripe' END, p_currency, p_currency, now() - interval '1 year');
  INSERT INTO k VALUES (p_tag, v);
  FOREACH r IN ARRAY ARRAY['event_manager','finance_manager','marketing_manager','scanner'] LOOP
    PERFORM pg_temp.person(p_tag || '_' || r);
    INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at) VALUES (v, pg_temp.u(p_tag || '_' || r), r, now(), now());
  END LOOP;
  IF p_on THEN INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (v, 'loyalty', 'pilot'); END IF;
  RETURN v;
END $f$;

-- An event that started p_ago ago (negative is still to come), with one ticket type.
CREATE FUNCTION pg_temp.event(p_tag text, p_brand text, p_ago interval DEFAULT interval '1 hour', p_price integer DEFAULT 2000, p_type text DEFAULT 'event') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); v_type uuid := gen_random_uuid(); v_date uuid := gen_random_uuid(); v_currency text; v_start timestamptz := now() - p_ago;
BEGIN
  -- Tonight's event is on today's date, even just after midnight.
  IF p_ago > interval '0' AND p_ago < interval '12 hours' THEN v_start := GREATEST(v_start, date_trunc('day', now(), 'UTC')); END IF;
  SELECT default_currency INTO v_currency FROM public.brands WHERE id = pg_temp.u(p_brand);
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, is_multi_date, is_recurring, currency)
  VALUES (v, pg_temp.u(p_brand), 'Night ' || p_tag, 'loy-' || p_tag || '-' || v, p_type, 'live', 'public', 'UTC', false, false, v_currency);
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master, occurrence_key)
  VALUES (v_date, v, v_start, v_start + interval '4 hours', 'UTC', true, 'one');
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited, available_online, available_in_person)
  VALUES (v_type, v, 'Entry', p_price, v_currency, 5000, false, true, true);
  INSERT INTO k VALUES (p_tag, v), (p_tag || ':type', v_type), (p_tag || ':date', v_date);
  RETURN v;
END $f$;

-- Someone invited by name to scan at one event, who said yes.
CREATE FUNCTION pg_temp.invite(p_event text, p_person text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.creator_accounts(id, email, display_name) VALUES (pg_temp.u(p_person), p_person || '@example.test', initcap(p_person)) ON CONFLICT DO NOTHING;
  INSERT INTO public.scanner_invitations(brand_id, event_id, scope, email, invited_by, token_hash, expires_at, status, accepted_at, accepted_by_account_id)
  SELECT e.brand_id, e.id, 'event', p_person || '@example.test', b.account_id, md5(random()::text), now() + interval '7 days', 'accepted', now(), pg_temp.u(p_person)
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = pg_temp.u(p_event);
  INSERT INTO public.event_scanners(event_id, user_id, assigned_by) SELECT e.id, pg_temp.u(p_person), b.account_id FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = pg_temp.u(p_event);
END $f$;

-- A paid order. Tickets are tagged <tag>1, <tag>2 and so on.
CREATE FUNCTION pg_temp.buy(p_tag text, p_event text, p_buyer text, p_qty integer DEFAULT 1, p_price integer DEFAULT 2000, p_total integer DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); v_line uuid := gen_random_uuid(); v_ticket uuid; v_currency text; v_total integer := COALESCE(p_total, p_qty * p_price);
BEGIN
  SELECT b.default_currency INTO v_currency FROM public.events e JOIN public.brands b ON b.id = e.brand_id WHERE e.id = pg_temp.u(p_event);
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_phone_e164, payment_status, payment_method, total_cents, currency, source)
  VALUES (v, pg_temp.u(p_event), pg_temp.u(p_buyer), 'Buyer', pg_temp.phone(p_buyer), 'paid', CASE WHEN v_total = 0 THEN 'free' ELSE 'online_card' END, v_total, v_currency, 'online_checkout');
  INSERT INTO public.order_line_items(id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents) VALUES (v_line, v, pg_temp.u(p_event || ':type'), p_qty, p_price, p_qty * p_price);
  INSERT INTO k VALUES (p_tag, v), (p_tag || ':line', v_line);
  FOR i IN 1..p_qty LOOP
    v_ticket := gen_random_uuid();
    INSERT INTO public.tickets(id, order_id, order_line_item_id, ticket_type_id, event_id, qr_code, status, approval_status)
    VALUES (v_ticket, v, v_line, pg_temp.u(p_event || ':type'), pg_temp.u(p_event), 'loy:' || v_ticket, 'valid', 'auto');
    INSERT INTO k VALUES (p_tag || i, v_ticket);
  END LOOP;
  RETURN v;
END $f$;
-- What every check-in path writes on a ticket, at a moment of its own.
CREATE FUNCTION pg_temp.come(p_ticket text, p_ago interval DEFAULT interval '0') RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('loyalty.note_ms', '', true); UPDATE public.tickets SET status = 'used', used_at = clock_timestamp() - p_ago WHERE id = pg_temp.u(p_ticket) $f$;
CREATE FUNCTION pg_temp.uncome(p_ticket text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('loyalty.note_ms', '', true); UPDATE public.tickets SET status = 'valid', used_at = NULL WHERE id = pg_temp.u(p_ticket) $f$;
CREATE FUNCTION pg_temp.refund(p_order text, p_amount integer, p_named boolean DEFAULT true, p_qty integer DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('loyalty.note_ms', '', true);
  INSERT INTO public.refunds(id, order_id, amount_cents, status, reason, currency) SELECT v, o.id, p_amount, 'pending', 'Test refund reason', o.currency FROM public.orders o WHERE o.id = pg_temp.u(p_order);
  IF p_named THEN INSERT INTO public.refund_line_items(refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents)
    SELECT v, l.id, l.ticket_type_id, p_qty, p_amount FROM public.order_line_items l WHERE l.id = pg_temp.u(p_order || ':line'); END IF;
  UPDATE public.refunds SET status = 'succeeded' WHERE id = v;
END $f$;
CREATE FUNCTION pg_temp.work() RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  LOOP r := public.loyalty_run_queue(500); EXIT WHEN (r->>'done')::integer = 0; END LOOP;
  IF EXISTS (SELECT 1 FROM public.loyalty_queue WHERE done_at IS NULL AND last_error IS NOT NULL) THEN
    RAISE EXCEPTION 'loyalty note failed: %', (SELECT string_agg(last_error, '; ') FROM public.loyalty_queue WHERE done_at IS NULL);
  END IF;
  RETURN r;
END $f$;

-- A whole 15-minute round of care: every card, then the sweep and the night.
CREATE FUNCTION pg_temp.care(p_limit integer DEFAULT 5) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  LOOP
    r := public.loyalty_care_next((r->>'round')::timestamptz, p_limit); EXIT WHEN r->'cards' = '[]';
    PERFORM public.loyalty_care(ARRAY(SELECT jsonb_array_elements_text(r->'cards')::uuid));
  END LOOP;
  RETURN public.loyalty_care();
END $f$;

-- What the 15-minute job does for a head start the host asked for.
CREATE FUNCTION pg_temp.head_starts() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN WHILE (public.loyalty_head_starts()->>'more')::boolean LOOP NULL; END LOOP; END $f$;

-- A visits or points program, saved and started by the owner through the calls.
CREATE FUNCTION pg_temp.draft(p_kind text, p_visits integer DEFAULT NULL, p_price bigint DEFAULT NULL, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('kind', p_kind, 'givebackBps', 1000, 'usualSpendMinor', 4800, 'visitsNeeded', p_visits,
    'rewards', jsonb_build_array(jsonb_build_object('key', NULL, 'kind', 'item', 'title', 'A free cocktail', 'worthMinor', 1400, 'price', p_price, 'checkId', true, 'swapTitle', 'A free soft drink'))) || p_more
$f$;
CREATE FUNCTION pg_temp.save(p_brand text, p_program jsonb, p_by text DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE g record;
BEGIN
  SELECT p.id, p.lock_version, v.rewards INTO g FROM public.loyalty_programs p JOIN public.loyalty_cards c ON c.id = p.card_id AND c.brand_id = pg_temp.u(p_brand)
    LEFT JOIN public.loyalty_program_versions v ON v.id = p.live_version_id WHERE p.kind = p_program->>'kind' AND p.stage <> 'closed';
  IF g.id IS NOT NULL AND p_program->'rewards'->0->>'key' IS NULL THEN p_program := jsonb_set(p_program, '{rewards,0,key}', COALESCE(g.rewards->0->'key', 'null')); END IF;
  RETURN pg_temp.as_a(COALESCE(p_by, p_brand || '_owner'), format('public.loyalty_program_save(%L, %L, %L, %L)', pg_temp.u(p_brand),
    p_program || jsonb_build_object('programId', g.id), g.lock_version, p_preview));
END $f$;
CREATE FUNCTION pg_temp.prog(p_brand text, p_kind text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT p.id FROM public.loyalty_programs p JOIN public.loyalty_cards c ON c.id = p.card_id WHERE c.brand_id = pg_temp.u(p_brand) AND p.kind = p_kind ORDER BY p.stage = 'closed', p.created_at DESC LIMIT 1 $f$;
CREATE FUNCTION pg_temp.stage(p_brand text, p_kind text, p_action text, p_by text DEFAULT NULL, p_preview boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.as_a(COALESCE(p_by, p_brand || '_owner'), format('public.loyalty_program_stage(%L, %L, NULL, %L)', pg_temp.prog(p_brand, p_kind), p_action, p_preview)) $f$;
CREATE FUNCTION pg_temp.live(p_brand text, p_program jsonb) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  r := pg_temp.save(p_brand, p_program);
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'save refused: %', r; END IF;
  r := pg_temp.stage(p_brand, p_program->>'kind', 'start');
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'start refused: %', r; END IF;
  -- Started a while ago, so check-ins from earlier today count.
  UPDATE public.loyalty_programs SET started_at = now() - interval '40 days' WHERE id = pg_temp.prog(p_brand, p_program->>'kind');
END $f$;

CREATE FUNCTION pg_temp.card(p_brand text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM public.loyalty_cards WHERE brand_id = pg_temp.u(p_brand) $f$;
CREATE FUNCTION pg_temp.holder(p_brand text, p_person text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM public.loyalty_holders WHERE card_id = pg_temp.card(p_brand) AND account_id = pg_temp.u(p_person) $f$;
CREATE FUNCTION pg_temp.has(p_brand text, p_person text, p_kind text DEFAULT 'visits') RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT b.amount FROM public.loyalty_balances b WHERE b.holder_id = pg_temp.holder(p_brand, p_person) AND b.program_id = pg_temp.prog(p_brand, p_kind)), 0) $f$;
CREATE FUNCTION pg_temp.reward(p_brand text, p_person text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM public.loyalty_rewards WHERE holder_id = pg_temp.holder(p_brand, p_person) AND state <> 'released' ORDER BY created_at DESC, round DESC LIMIT 1 $f$;
CREATE FUNCTION pg_temp.told(p_person text, p_kind text) RETURNS text LANGUAGE sql AS $f$
  SELECT body FROM public.loyalty_messages WHERE account_id = pg_temp.u(p_person) AND kind = p_kind ORDER BY created_at DESC, send_after DESC LIMIT 1 $f$;
-- Puts p_n past stamps on a card, on p_n different days.
CREATE FUNCTION pg_temp.stamps(p_brand text, p_person text, p_n integer, p_from integer DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE h public.loyalty_holders%ROWTYPE; v uuid;
BEGIN
  h := public.loyalty_hold_card(pg_temp.card(p_brand), pg_temp.u(p_person));
  FOR i IN REVERSE p_from + p_n - 1 .. p_from LOOP
    v := public.loyalty_open_visit(h.id, pg_temp.prog(p_brand, 'visits'), current_date - i);
    INSERT INTO public.loyalty_sources(visit_id, program_id, kind, subject_id, checked_in_at, by_hand, by_user, reason)
    VALUES (v, pg_temp.prog(p_brand, 'visits'), 'hand', gen_random_uuid(), now() - make_interval(days => i), true, pg_temp.u(p_brand || '_owner'), 'Test');
    PERFORM public.loyalty_settle_visit(v);
  END LOOP;
  PERFORM public.loyalty_visit_dates(h.id);
END $f$;
-- Moves the clock on for one card by moving everything on it back.
CREATE FUNCTION pg_temp.later(p_brand text, p_gap interval) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_card uuid := pg_temp.card(p_brand); v_days integer := extract(epoch FROM p_gap)::bigint / 86400;
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.loyalty_cards SET clock_stopped_since = clock_stopped_since - p_gap WHERE id = v_card;
  UPDATE public.loyalty_program_versions v SET starts_at = starts_at - p_gap FROM public.loyalty_programs g WHERE g.id = v.program_id AND g.card_id = v_card;
  UPDATE public.loyalty_programs SET started_at = started_at - p_gap, new_people_until = new_people_until - p_gap, closing_at = closing_at - p_gap,
         last_earn_at = last_earn_at - p_gap, last_use_at = last_use_at - p_gap WHERE card_id = v_card;
  -- In two steps, so no day lands on one that has not moved yet.
  UPDATE public.loyalty_visits v SET host_day = host_day - v_days - 100000 FROM public.loyalty_holders h WHERE h.id = v.holder_id AND h.card_id = v_card;
  UPDATE public.loyalty_visits v SET host_day = host_day + 100000 FROM public.loyalty_holders h WHERE h.id = v.holder_id AND h.card_id = v_card;
  UPDATE public.loyalty_sources s SET checked_in_at = checked_in_at - p_gap FROM public.loyalty_visits v JOIN public.loyalty_holders h ON h.id = v.holder_id WHERE v.id = s.visit_id AND h.card_id = v_card;
  UPDATE public.loyalty_rewards r SET held_until = held_until - p_gap, expires_at = expires_at - p_gap, first_ends_at = first_ends_at - p_gap, used_at = used_at - p_gap, missing_at = missing_at - p_gap FROM public.loyalty_holders h WHERE h.id = r.holder_id AND h.card_id = v_card;
  UPDATE public.loyalty_entries e SET created_at = e.created_at - p_gap FROM public.loyalty_balances b JOIN public.loyalty_holders h ON h.id = b.holder_id WHERE b.id = e.balance_id AND h.card_id = v_card;
  UPDATE public.loyalty_reward_events SET created_at = created_at - p_gap WHERE card_id = v_card;
  UPDATE public.loyalty_messages SET created_at = created_at - p_gap, send_after = send_after - p_gap,
         about = CASE WHEN kind LIKE 'closing%' THEN split_part(about, ':', 1) || ':' || (split_part(about, ':', 2)::date - v_days) WHEN kind = 'quiet_warning' THEN split_part(about, ':', 1) || ':' || (split_part(about, ':', 2)::date - v_days) ELSE about END
   WHERE card_id = v_card;
  UPDATE public.loyalty_holders SET first_visit_on = first_visit_on - v_days, last_visit_on = last_visit_on - v_days, head_start_on = head_start_on - v_days WHERE card_id = v_card;
  SET LOCAL session_replication_role = origin;
END $f$;
SELECT pg_temp.as_server();
