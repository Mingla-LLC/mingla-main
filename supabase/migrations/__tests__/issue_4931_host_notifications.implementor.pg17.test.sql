\set ON_ERROR_STOP on

-- #4931 wave 3 (20290130004931): host notifications. The grouping spell, the
-- RSVP notices, free tickets, the paid-order backstop and the stay team legs.
-- Happy and adversarial cases. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4931-HOST-TYPES-BUSINESS-PREFIXED | issue #4931 | every team-facing notice this wave enqueues (guest chat, RSVPs, free tickets, stays) has a business.* category, so it reaches the Host app and its bell, never Explorer
-- MINGLA-INVARIANT: I-4931-HOST-SPELL-TEAM-ONLY | issue #4931 | issue_4931_enqueue_host_spell writes only for an accepted, not removed member of the named brand, only for the grouped team types, and only for the service role
BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

CREATE TEMP TABLE k(tag text PRIMARY KEY, id uuid NOT NULL);
GRANT SELECT ON k TO authenticated;
CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM k WHERE tag = p_tag $f$;
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_label; END IF;
  RAISE NOTICE 'PASS %', p_label;
END $f$;
CREATE FUNCTION pg_temp.as_user(p_tag text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.u(p_tag);
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
END $f$;
CREATE FUNCTION pg_temp.as_server() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
END $f$;
-- Runs p_sql as the signed-in p_tag; returns 'ok' or the SQLSTATE and message.
CREATE FUNCTION pg_temp.try_as(p_tag text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM pg_temp.as_user(p_tag);
    PERFORM set_config('role', 'authenticated', true);
    EXECUTE p_sql;
    PERFORM set_config('role', 'postgres', true);
    PERFORM pg_temp.as_server();
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN v_state || ' ' || v_msg;
  END;
END $f$;
-- A jsonb RPC result as p_tag (or the SQLSTATE and message as a json string).
CREATE FUNCTION pg_temp.rpc_as(p_tag text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v_state text; v_msg text;
BEGIN
  BEGIN
    PERFORM pg_temp.as_user(p_tag);
    PERFORM set_config('role', 'authenticated', true);
    EXECUTE p_sql INTO r;
    PERFORM set_config('role', 'postgres', true);
    PERFORM pg_temp.as_server();
    RETURN r;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN to_jsonb(v_state || ' ' || v_msg);
  END;
END $f$;
-- Count of rows p_sql (a SELECT count(*)) returns as p_tag under RLS.
CREATE FUNCTION pg_temp.count_as(p_tag text, p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE r integer;
BEGIN
  PERFORM pg_temp.as_user(p_tag);
  PERFORM set_config('role', 'authenticated', true);
  EXECUTE p_sql INTO r;
  PERFORM set_config('role', 'postgres', true);
  PERFORM pg_temp.as_server();
  RETURN r;
END $f$;

CREATE TEMP SEQUENCE i4931_phone START 1000000;
-- A person with a proved phone (an order's owner must own its contact, #4063).
CREATE FUNCTION pg_temp.person(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v, 'i4931w3-' || p_tag || '-' || v || '@example.test');
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (v, '+1555' || nextval('i4931_phone'));
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
-- A brand with its owner (the owner joins the team through the brand trigger).
CREATE FUNCTION pg_temp.brand(p_tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_owner uuid := pg_temp.person(p_tag || '_owner'); v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (v, v_owner, 'Brand ' || p_tag, 'i4931w3-' || p_tag || '-' || v, 'stripe');
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.listing(p_tag text, p_brand text, p_type text, p_start interval DEFAULT interval '2 days')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility,
                            timezone, is_multi_date, is_recurring)
    VALUES (v, pg_temp.u(p_brand), 'Listing ' || p_tag, 'i4931w3-' || p_tag || '-' || v,
            p_type, 'draft', 'draft', 'UTC', false, false);
  INSERT INTO k VALUES (p_tag, v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.paid_order(p_listing text, p_buyer text, p_status text DEFAULT 'paid',
  p_source text DEFAULT 'online_checkout') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                            total_cents, source, door_payment_method)
    VALUES (v, pg_temp.u(p_listing), pg_temp.u(p_buyer), NULL,
            (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(p_buyer)), p_status,
            CASE WHEN p_source = 'door_sale' THEN 'cash' ELSE 'free' END, 0, p_source,
            CASE WHEN p_source = 'door_sale' THEN 'cash' END);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.chat(p_brand text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT c.id FROM public.conversations c
   WHERE c.brand_id = pg_temp.u(p_brand) AND c.linked_entity_type = 'brand_guests'
$f$;
CREATE FUNCTION pg_temp.chats(p_brand text) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM public.conversations c
   WHERE c.brand_id = pg_temp.u(p_brand) AND c.linked_entity_type = 'brand_guests'
$f$;
CREATE FUNCTION pg_temp.member(p_brand text, p_person text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.conversation_participants cp
                  WHERE cp.conversation_id = pg_temp.chat(p_brand) AND cp.user_id = pg_temp.u(p_person))
$f$;
CREATE FUNCTION pg_temp.in_one(p_brand text, p_person text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT pg_temp.chats(p_brand) = 1 AND pg_temp.member(p_brand, p_person)
$f$;

-- Outbox rows for a person, a category and (optionally) a key.
CREATE FUNCTION pg_temp.ob(p_person text, p_category text) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM public.notification_outbox
   WHERE user_id = pg_temp.u(p_person) AND category_key = p_category
$f$;
CREATE FUNCTION pg_temp.spell(p_person text, p_brand text, p_key text, p_name text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT public.issue_4931_enqueue_host_spell('business.brand_guest_message', pg_temp.u(p_person), pg_temp.u(p_brand),
    p_key, jsonb_build_object('name', p_name, 'preview', 'hi', 'deep_link', 'mingla-business://messages/x'), interval '5 minutes')
$f$;
CREATE FUNCTION pg_temp.rsvp(p_event text, p_name text, p_status text, p_approval text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  ALTER TABLE public.event_rsvps DISABLE TRIGGER issue_4764_rsvp_invite_gate;
  INSERT INTO public.event_rsvps(event_id, user_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
    VALUES (pg_temp.u(p_event), NULL, p_name, 'r' || gen_random_uuid() || '@example.test', '+1555' || nextval('i4931_phone'),
            p_status, p_approval)
    RETURNING id INTO v;
  ALTER TABLE public.event_rsvps ENABLE TRIGGER issue_4764_rsvp_invite_gate;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.order_at(p_listing text, p_buyer text, p_total integer, p_age interval,
  p_door text DEFAULT NULL, p_status text DEFAULT 'paid', p_source text DEFAULT 'online_checkout') RETURNS uuid
LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164, payment_status,
                            payment_method, total_cents, currency, source, door_payment_method, created_at)
    VALUES (v, pg_temp.u(p_listing), pg_temp.u(p_buyer), 'Ana Lastname', NULL,
            (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(p_buyer)), p_status,
            CASE WHEN p_door = 'cash' THEN 'cash' WHEN p_total = 0 THEN 'free' ELSE 'online_card' END,
            p_total, 'USD', CASE WHEN p_door = 'cash' THEN 'door_sale' ELSE p_source END, p_door, now() - p_age);
  RETURN v;
END $f$;

SELECT pg_temp.as_server();
SELECT pg_temp.brand('b1');
SELECT pg_temp.brand('b2');
SELECT pg_temp.listing('ev', 'b1', 'event');
SELECT pg_temp.listing('xp', 'b1', 'experience');
SELECT pg_temp.listing('rv', 'b1', 'rsvp');
SELECT pg_temp.person(t) FROM unnest(ARRAY['ana', 'mgr', 'adm', 'fin', 'rem', 'una', 'out']) AS t;
INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at, removed_at) VALUES
  (pg_temp.u('b1'), pg_temp.u('mgr'), 'event_manager', now(), now(), NULL),
  (pg_temp.u('b1'), pg_temp.u('adm'), 'brand_admin', now(), now(), NULL),
  (pg_temp.u('b1'), pg_temp.u('fin'), 'finance_manager', now(), now(), NULL),
  (pg_temp.u('b1'), pg_temp.u('rem'), 'brand_admin', now(), now(), now()),
  (pg_temp.u('b1'), pg_temp.u('una'), 'brand_admin', now(), NULL, NULL);

DO $k$
DECLARE v uuid; v2 uuid; r record; v_rsvp uuid; v_err text; v_n integer;
BEGIN
  -- ── The spell ──────────────────────────────────────────────────────────────
  PERFORM pg_temp.ok('C-CATEGORIES every new team category is business.* and push + in-app',
    (SELECT count(*) FROM public.notification_categories
      WHERE key IN ('business.brand_guest_message', 'business.rsvp_new', 'business.rsvp_approval_requested',
                    'business.rsvp_cancelled', 'business.free_ticket_claimed', 'business.stay_request_received',
                    'business.stay_booking_confirmed', 'business.stay_reconciliation_attention')
        AND active AND default_channels @> ARRAY['inapp', 'push']) = 8);

  v := pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Ana');
  SELECT * INTO r FROM public.notification_outbox WHERE id = v;
  PERFORM pg_temp.ok('S-OPEN the first item opens a pending row with count 1 and the brand set',
    r.status = 'pending' AND (r.payload->>'count')::int = 1 AND r.brand_id = pg_temp.u('b1')
    AND r.notification_group_key = 'brand_guests:c1' AND r.payload->>'deep_link' = 'mingla-business://messages/x');
  PERFORM pg_temp.ok('S-LOCK the spell holds an advisory lock for the person and key',
    EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()));
  v2 := pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Bo');
  PERFORM pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Ana');
  SELECT * INTO r FROM public.notification_outbox WHERE id = v;
  PERFORM pg_temp.ok('S-MERGE later items merge into the open row: count 3, two distinct first names',
    v2 = v AND (r.payload->>'count')::int = 3 AND r.payload->'names' = '["Ana", "Bo"]'::jsonb
    AND r.payload->'latest'->>'name' = 'Ana');
  PERFORM pg_temp.ok('S-ONE-OPEN one open row per person and key',
    (SELECT count(*) FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
      AND notification_group_key = 'brand_guests:c1' AND status IN ('pending', 'retry_wait')) = 1);

  UPDATE public.notification_outbox SET status = 'done', processed_at = now() WHERE id = v;
  v2 := pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Cy');
  SELECT * INTO r FROM public.notification_outbox WHERE id = v2;
  PERFORM pg_temp.ok('S-COOLDOWN within the cooldown the next row waits until the last send + 5 minutes',
    v2 <> v AND r.status = 'retry_wait'
    AND r.next_attempt_at = (SELECT processed_at FROM public.notification_outbox WHERE id = v) + interval '5 minutes');
  UPDATE public.notification_outbox SET status = 'processing' WHERE id = v2;
  PERFORM pg_temp.ok('S-CLAIMED a row being sent is never merged into',
    pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Di') NOT IN (v, v2));
  DELETE FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr') AND notification_group_key = 'brand_guests:c1' AND id <> v;
  UPDATE public.notification_outbox SET processed_at = now() - interval '6 minutes' WHERE id = v;
  v2 := pg_temp.spell('mgr', 'b1', 'brand_guests:c1', 'Ed');
  SELECT * INTO r FROM public.notification_outbox WHERE id = v2;
  PERFORM pg_temp.ok('S-AFTER after the cooldown the next row is pending at once', r.status = 'pending' AND r.next_attempt_at IS NULL);

  v_err := pg_temp.try_as('mgr', format(
    'SELECT public.issue_4931_enqueue_host_spell(%L, %L, %L, %L, %L::jsonb, %L::interval)',
    'business.brand_guest_message', pg_temp.u('mgr'), pg_temp.u('b1'), 'k', '{}', '5 minutes'));
  PERFORM pg_temp.ok('S-AUTH a signed-in person cannot call the spell: ' || v_err, v_err LIKE '42501%');
  BEGIN
    PERFORM pg_temp.spell('out', 'b1', 'brand_guests:c1', 'Ana');
    v_err := 'ok';
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok('S-NOT-TEAM a person outside the team gets nothing: ' || v_err, v_err = 'issue_4931_spell_not_team');
  BEGIN
    PERFORM pg_temp.spell('rem', 'b1', 'brand_guests:c1', 'Ana');
    v_err := 'ok';
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok('S-REMOVED a removed member gets nothing: ' || v_err, v_err = 'issue_4931_spell_not_team');
  BEGIN
    PERFORM public.issue_4931_enqueue_host_spell('board_message_received', pg_temp.u('mgr'), pg_temp.u('b1'), 'k',
      '{}'::jsonb, interval '5 minutes');
    v_err := 'ok';
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok('S-CATEGORY only the grouped team types: ' || v_err, v_err = 'issue_4931_spell_category_not_allowed');

  -- ── RSVPs ─────────────────────────────────────────────────────────────────
  v_rsvp := pg_temp.rsvp('rv', 'Dee Smith', 'going', 'approved');
  PERFORM pg_temp.ok('R-NEW a new RSVP reaches owner, admin and event manager once each',
    pg_temp.ob('b1_owner', 'business.rsvp_new') = 1 AND pg_temp.ob('adm', 'business.rsvp_new') = 1
    AND pg_temp.ob('mgr', 'business.rsvp_new') = 1);
  PERFORM pg_temp.ok('R-NOT-FINANCE finance, removed and unaccepted members get none (O4)',
    pg_temp.ob('fin', 'business.rsvp_new') + pg_temp.ob('rem', 'business.rsvp_new') + pg_temp.ob('una', 'business.rsvp_new') = 0);
  SELECT * INTO r FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr') AND category_key = 'business.rsvp_new';
  PERFORM pg_temp.ok('R-FIRST-NAME the notice carries the first name only, never surname, email or phone',
    r.payload->'names' = '["Dee"]'::jsonb AND r.payload::text NOT LIKE '%Smith%' AND r.payload::text NOT LIKE '%@%'
    AND r.payload::text NOT LIKE '%+1555%' AND r.payload->>'deep_link' = 'mingla-business://rsvp/' || pg_temp.u('rv') || '/guests');

  PERFORM pg_temp.rsvp('rv', 'Eve', 'going', 'pending');
  PERFORM pg_temp.ok('R-APPROVAL an RSVP waiting for approval reaches the team as RSVP to approve',
    pg_temp.ob('mgr', 'business.rsvp_approval_requested') = 1 AND pg_temp.ob('fin', 'business.rsvp_approval_requested') = 0);

  UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = v_rsvp;
  PERFORM pg_temp.ok('R-CANCEL a guest cancelling reaches the team',
    pg_temp.ob('mgr', 'business.rsvp_cancelled') = 1 AND pg_temp.ob('b1_owner', 'business.rsvp_cancelled') = 1);

  v_rsvp := pg_temp.rsvp('rv', 'Fay', 'going', 'approved');
  DELETE FROM public.notification_outbox WHERE category_key LIKE 'business.rsvp%';
  PERFORM pg_temp.as_user('mgr');
  UPDATE public.event_rsvps SET approval_status = 'denied' WHERE id = v_rsvp;
  UPDATE public.event_rsvps SET rsvp_status = 'not_going', approval_status = 'approved' WHERE id = v_rsvp;
  PERFORM pg_temp.rsvp('rv', 'Gil', 'going', 'approved');
  PERFORM pg_temp.as_server();
  PERFORM pg_temp.ok('R-HOST a host removal, a host-made change and a host-added guest notify no one',
    (SELECT count(*) FROM public.notification_outbox WHERE category_key LIKE 'business.rsvp%') = 0);

  ALTER TABLE public.notification_outbox RENAME TO notification_outbox_4931_away;
  BEGIN
    v_rsvp := pg_temp.rsvp('rv', 'Hal', 'going', 'approved');
    v_err := 'ok';
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  ALTER TABLE public.notification_outbox_4931_away RENAME TO notification_outbox;
  PERFORM pg_temp.ok('R-NEVER-BLOCKS a failing notice never fails the RSVP: ' || v_err,
    v_err = 'ok' AND EXISTS (SELECT 1 FROM public.event_rsvps WHERE id = v_rsvp));

  FOR i IN 1..20 LOOP PERFORM pg_temp.rsvp('rv', 'Guest' || i, 'going', 'approved'); END LOOP;
  UPDATE public.notification_outbox SET status = 'done', processed_at = now() WHERE category_key = 'business.rsvp_new';
  FOR i IN 21..25 LOOP PERFORM pg_temp.rsvp('rv', 'Guest' || i, 'going', 'approved'); END LOOP;
  PERFORM pg_temp.ok('R-GROUP 25 RSVPs in a spell make at most 2 notices per person, the second waiting 10 minutes',
    pg_temp.ob('mgr', 'business.rsvp_new') = 2
    AND (SELECT (payload->>'count')::int FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
          AND category_key = 'business.rsvp_new' AND status = 'retry_wait') = 5
    AND (SELECT (payload->>'count')::int FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
          AND category_key = 'business.rsvp_new' AND status = 'done') = 20);

  -- ── Free tickets ──────────────────────────────────────────────────────────
  v := pg_temp.order_at('ev', 'ana', 0, interval '0');
  v_n := public.issue_4931_enqueue_free_ticket_notice(v);
  PERFORM pg_temp.ok('F-FREE a free ticket tells owner, admin and event manager, not finance',
    v_n = 3 AND pg_temp.ob('fin', 'business.free_ticket_claimed') = 0
    AND (SELECT payload->>'deep_link' FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
          AND category_key = 'business.free_ticket_claimed') = 'mingla-business://event/' || pg_temp.u('ev') || '/guests');
  v := pg_temp.order_at('xp', 'ana', 0, interval '0');
  PERFORM public.issue_4931_enqueue_free_ticket_notice(v);
  PERFORM pg_temp.ok('F-KIND an experience free ticket opens the experience',
    EXISTS (SELECT 1 FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
             AND payload->>'deep_link' = 'mingla-business://experience/' || pg_temp.u('xp')));
  v_n := public.issue_4931_enqueue_free_ticket_notice(pg_temp.order_at('ev', 'ana', 1500, interval '0'))
       + public.issue_4931_enqueue_free_ticket_notice(pg_temp.order_at('ev', 'ana', 0, interval '0', 'cash'));
  PERFORM pg_temp.ok('F-PAID-DOOR a paid order and a door order never count as free tickets', v_n = 0);
  v_err := pg_temp.try_as('ana', format('SELECT public.issue_4931_enqueue_free_ticket_notice(%L)', v));
  PERFORM pg_temp.ok('F-AUTH a signed-in person cannot call it: ' || v_err, v_err LIKE '42501%');

  -- ── The paid-order backstop ───────────────────────────────────────────────
  v := pg_temp.order_at('ev', 'ana', 2500, interval '20 minutes');
  v2 := pg_temp.order_at('ev', 'ana', 2500, interval '30 minutes');
  INSERT INTO public.notifications(user_id, type, title, body, related_id, related_type)
    VALUES (pg_temp.u('b1_owner'), 'business.order_paid', 'New sale', 'x', v2::text, 'order');
  PERFORM pg_temp.order_at('ev', 'ana', 2500, interval '20 minutes', 'cash');
  PERFORM pg_temp.order_at('ev', 'ana', 2500, interval '20 minutes', 'tap_to_pay');
  PERFORM pg_temp.order_at('ev', 'ana', 0, interval '20 minutes');
  PERFORM pg_temp.order_at('ev', 'ana', 2500, interval '2 minutes');
  PERFORM pg_temp.order_at('ev', 'ana', 2500, interval '7 hours');
  PERFORM pg_temp.order_at('ev', 'ana', 2500, interval '20 minutes', NULL, 'pending');
  PERFORM pg_temp.ok('B-FOUND a paid online order with no host notice after 10 minutes is found, and only it',
    (SELECT array_agg(order_id) FROM public.issue_4931_orders_missing_host_notice()) = ARRAY[v]);
  v_err := pg_temp.try_as('mgr', 'SELECT public.issue_4931_orders_missing_host_notice()');
  PERFORM pg_temp.ok('B-AUTH a signed-in person cannot read it: ' || v_err, v_err LIKE '42501%');
END $k$;

-- ── Stays (F-8) ──────────────────────────────────────────────────────────────
-- The stay function reads auth.users.phone (production has it). The stock
-- image does not; a job that has not provisioned it (supabase_admin:
-- ALTER TABLE auth.users ADD COLUMN phone text) skips this block by name.
DO $s$
DECLARE v_group uuid := gen_random_uuid(); v_venue uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'phone') THEN
    RAISE NOTICE 'SKIP ST-* auth.users.phone is not provisioned in this job';
    RETURN;
  END IF;
  INSERT INTO public.feature_flags(flag_key, is_enabled) VALUES ('STAY_NOTIFICATIONS', true)
    ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
  -- The reservation row only (its venue and quote are not under test).
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.stay_reservation_groups(id, public_reference, quote_id, actor_key_hash, venue_id, brand_id,
    currency_code, mode, state, guest_snapshot, source_subtotal_minor, fee_total_minor, tax_total_minor, total_minor,
    idempotency_key, request_hash, request_deadline, user_id)
  VALUES (v_group, 'ST-' || upper(substr(md5(v_group::text), 1, 20)), gen_random_uuid(), repeat('a', 64), v_venue,
    pg_temp.u('b1'), 'USD', 'request', 'request_pending', '{}'::jsonb, 1000, 0, 0, 1000, 'i4931w3-stay-group',
    repeat('b', 64), now() + interval '1 day', pg_temp.u('ana'));
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.stay_reservation_events(group_id, event_type, actor_type, idempotency_key)
    VALUES (v_group, 'stay_request_submitted', 'guest', 'i4931w3-stay-ev-1');
  PERFORM pg_temp.ok('ST-REQUEST a stay request reaches the team in Host (business.*), linked to the venue Requests',
    pg_temp.ob('mgr', 'business.stay_request_received') = 1 AND pg_temp.ob('fin', 'business.stay_request_received') = 1
    AND (SELECT payload->>'deep_link' FROM public.notification_outbox WHERE user_id = pg_temp.u('mgr')
          AND category_key = 'business.stay_request_received') = 'mingla-business://venue/' || v_venue || '/requests');
  PERFORM pg_temp.ok('ST-NO-EXPLORER the old type no longer goes to a team member account (email leg has no user)',
    NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE category_key = 'stay_request_received' AND user_id IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public.notification_outbox WHERE category_key = 'stay_request_received' AND contact LIKE '%@%'));
  INSERT INTO public.stay_reservation_events(group_id, event_type, actor_type, idempotency_key)
    VALUES (v_group, 'stay_refund_attention_required', 'service', 'i4931w3-stay-ev-2');
  PERFORM pg_temp.ok('ST-ATTENTION reconciliation attention is business.* too',
    pg_temp.ob('adm', 'business.stay_reconciliation_attention') = 1
    AND NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE category_key = 'stay_reconciliation_attention' AND user_id IS NOT NULL));
  INSERT INTO public.stay_reservation_events(group_id, event_type, actor_type, idempotency_key)
    VALUES (v_group, 'stay_reservation_confirmed', 'service', 'i4931w3-stay-ev-3');
  PERFORM pg_temp.ok('ST-CONFIRMED a confirmed stay tells owner, admin and event manager (not finance); the guest leg is unchanged',
    pg_temp.ob('mgr', 'business.stay_booking_confirmed') = 1 AND pg_temp.ob('b1_owner', 'business.stay_booking_confirmed') = 1
    AND pg_temp.ob('fin', 'business.stay_booking_confirmed') = 0
    AND pg_temp.ob('ana', 'stay_reservation_confirmed') = 1);
END $s$;

ROLLBACK;
