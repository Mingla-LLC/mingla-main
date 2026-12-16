-- issue #4928 S1 — tester's adversarial suite (different angles from the implementor's suite).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything rolls back.
--
--   X-A   a SCANNER-rank member (not only the owner) and anon read no unfinished table and no unpaid
--         checkout session, by id or by a contact filter; the scanner still reads the paid session
--         and the paid order (Orders unchanged)
--   X-B   a buyer who already paid re-enters with a NEW key: the answer is byte-identical to the
--         flag-off answer for that key; the row holds no contact, is never booked by the sweep
--   X-C   FORCED FAILURE: the close raises inside the orders trigger; the paid order INSERT and a
--         pending->paid UPDATE both commit, the record is untouched; with the trigger's exception
--         block removed the same INSERT fails (fails-on-revert, simulated in a rolled-back block)
--   X-D   rate bucket is keyed only by the hash it is given: 120 then refused; a new hash passes
--   X-F   malformed / oversized payloads raise 22023 identically for an email that has a live
--         record and for one that has none
--   X-G   sweep boundaries: 29 min stays open, 31 min -> unfinished; flag off books nothing;
--         retention keeps 89-day rows, deletes a 91-day unpaid row (and its messages), and reduces a
--         91-day paid row to its order link
--   X-H   resume: the raw token is never stored (only its sha256); a one-character tamper returns
--         expired with no event id and does not mark came_back_at; expired returns expired
--   X-I   (retest, P2-1) unfinished_checkout_attempts holds no personal data, has RLS on, no policy,
--         no anon/authenticated/scanner grant and no authenticated function reads it; a 7-save
--         sequence (phone only, too-short name, invalid email, first valid web email, second email,
--         payment step, repeat) gives byte-identical answers apart from id for fresh, merged,
--         already-bought and test people
--   X-J   (retest, P3-1) a test person (internal email, or a test name) and a host preview (brand
--         owner, draft event) leave zero rows in unfinished_checkouts and unfinished_checkout_messages;
--         a record started with a real name is removed once the attempt turns out to be a test, and
--         the sweep books nothing for it
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('t4928:' || p_tag)::uuid $$;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
END $$;

CREATE FUNCTION pg_temp.save(p_event text, p_key text, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.unfinished_checkout_save(jsonb_build_object(
    'event_id', pg_temp.u(p_event), 'unfinished_key', pg_temp.u(p_key),
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt'), 'qty', 1))),
    'cart_total_minor', 2500, 'currency', 'USD', 'step', 'details', 'surface', 'web') || p_extra)
$$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner','scan','payer'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 't4928-' || v_tag || '@t4928-guest.com');
    INSERT INTO public.profiles(id, email, display_name) VALUES (pg_temp.u(v_tag), 't4928-' || v_tag || '@t4928-guest.com', initcap(v_tag) || ' Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Tester 4928 Harmattan', 't4928-brand', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'brand_owner', now()),
         (pg_temp.u('brand'), pg_temp.u('scan'), 'scanner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'T one', 't4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('e2'), pg_temp.u('brand'), 'T two', 't4928-e2', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','e2']) t;
  -- e1: a paid buyer (session + order) and an unpaid expired session.
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_paid'), pg_temp.u('e1'), pg_temp.u('payer'), 'Pat Payer', 't4928-payer@t4928-guest.com',
          '+12025550300', 2500, 'USD', 'online_card', 'paid', 'online_checkout', false, now());
  INSERT INTO public.ticket_checkout_sessions(id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164,
    idempotency_key, expires_at, status, total_cents, currency, buyer_user_id, order_id)
  VALUES (pg_temp.u('s_paid'), pg_temp.u('e1'), pg_temp.u('brand'), 'Pat Payer', 't4928-payer@t4928-guest.com',
          '+12025550300', 't4928-s-paid', now() + interval '1 hour', 'paid_completed', 2500, 'USD', pg_temp.u('payer'), pg_temp.u('o_paid')),
         (pg_temp.u('s_unpaid'), pg_temp.u('e1'), pg_temp.u('brand'), 'Una Unpaid', 't4928-unpaid@t4928-guest.com',
          '+12025550301', 't4928-s-unpaid', now() - interval '1 hour', 'expired', 2500, 'USD', NULL, NULL);
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
END
$fixture$;

-- Seed one live unfinished record with contact (written by the real save path, flag on).
SELECT pg_temp.save('e1', 'live', '{"name":"Lia Live","email":"t4928-live@t4928-guest.com","phone_e164":"+12025550302"}');

-- X-A: scanner and anon ------------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('scan'));
SET LOCAL ROLE authenticated;
DO $xa$
DECLARE t text; v_denied boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['unfinished_checkouts','unfinished_checkout_messages',
                           'brand_checkout_reminder_settings','event_checkout_reminder_settings'] LOOP
    v_denied := false;
    BEGIN EXECUTE format('SELECT count(*) FROM public.%I', t);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    PERFORM pg_temp.ok(v_denied, 'X-A scanner direct SELECT on ' || t || ' is 42501');
  END LOOP;
  -- Privilege check by catalogue (a denied call is not used here: see the #4928 S1 test report).
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname LIKE 'unfinished_checkout%' AND has_function_privilege(p.oid, 'EXECUTE')),
    'X-A the scanner can execute no unfinished_checkout* function (save, resume, link, sweep, close)');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions
                                  WHERE id = pg_temp.u('s_unpaid') OR buyer_email ILIKE '%unpaid%' OR buyer_phone_e164 = '+12025550301'),
    'X-A scanner reads no unpaid checkout session, by id or by a contact filter');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_session_items i
                                  WHERE i.checkout_session_id = pg_temp.u('s_unpaid')),
    'X-A scanner reads no items of the unpaid session');
  PERFORM pg_temp.ok((SELECT buyer_email FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s_paid')) = 't4928-payer@t4928-guest.com',
    'X-A scanner still reads the paid session');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.orders WHERE event_id = pg_temp.u('e1')) = 1,
    'X-A scanner still sees the paid order (Orders unchanged)');
END
$xa$;
RESET ROLE;
SELECT pg_temp.as_user(NULL);
SET LOCAL ROLE anon;
DO $xa2$
DECLARE v_denied boolean := false;
BEGIN
  BEGIN PERFORM count(*) FROM public.unfinished_checkouts;
  EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
  PERFORM pg_temp.ok(v_denied, 'X-A anon direct SELECT on unfinished_checkouts is 42501');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions WHERE event_id = pg_temp.u('e1')),
    'X-A anon reads no checkout session at all');
END
$xa2$;
RESET ROLE;

-- X-B: paid buyer re-enters with a brand-new key ---------------------------------------------------
DO $xb$
DECLARE a_bought jsonb; a_off jsonb; a_new jsonb; v_row public.unfinished_checkouts%ROWTYPE;
BEGIN
  a_bought := pg_temp.save('e1', 'reentry', '{"name":"Pat Payer","email":"T4928-Payer@t4928-guest.com "}');
  SELECT * INTO v_row FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('reentry');
  PERFORM pg_temp.ok(v_row.status = 'closed' AND v_row.close_reason = 'already_bought' AND NOT v_row.reminders_on,
    'X-B re-entry by a paid buyer (case/space-different email) is closed/already_bought');
  PERFORM pg_temp.ok(v_row.email IS NULL AND v_row.phone_e164 IS NULL AND v_row.name IS NULL,
    'X-B the already-bought row keeps no name, email or phone');
  -- Same key with the flag off: the answer a never-saved request gets.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  a_off := pg_temp.save('e1', 'reentry', '{"name":"Pat Payer","email":"t4928-payer@t4928-guest.com"}');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  -- Rework P2-1: adStart.fire now reads only this attempt's own history, so a first valid email
  -- fires for everyone; the flag-off answer differs only in that (the switch is not personal).
  PERFORM pg_temp.ok((a_bought - 'adStart')::text = (a_off - 'adStart')::text,
    'X-B apart from adStart, the already-bought answer is byte-identical to the write-nothing answer (' || a_bought::text || ')');
  a_new := pg_temp.save('e1', 'stranger', '{"name":"Pat Payer","email":"t4928-stranger@t4928-guest.com"}');
  PERFORM pg_temp.ok((a_bought - 'id') = (a_new - 'id'),
    'X-B the bought and new answers are byte-identical apart from id, adStart included (' || a_bought::text || ' / ' || a_new::text || ')');
  -- The sweep never books it, even when old.
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '2 hours' WHERE id = v_row.id;
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v_row.id) = 'closed'
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_row.id),
    'X-B the sweep leaves the already-bought row closed with no reminder booked');
END
$xb$;

-- X-C: forced failure inside the close never touches the order write ------------------------------
CREATE FUNCTION pg_temp.boom() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'forced #4928 close failure' USING ERRCODE = 'P0001'; END $$;
CREATE TRIGGER t4928_boom BEFORE UPDATE ON public.unfinished_checkouts
  FOR EACH ROW EXECUTE FUNCTION pg_temp.boom();
DO $xc$
DECLARE v_status text; v_failed boolean := false;
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_live'), pg_temp.u('e1'), 'Lia Live', 't4928-live@t4928-guest.com', '+12025550302', 2500, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.orders WHERE id = pg_temp.u('o_live')),
    'X-C a paid order INSERT commits although the close raises inside the trigger');
  SELECT status INTO v_status FROM public.unfinished_checkouts WHERE email = 't4928-live@t4928-guest.com';
  PERFORM pg_temp.ok(v_status = 'open', 'X-C the failed close is rolled back alone (record still open)');
  -- UPDATE path: pending -> paid.
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_pend'), pg_temp.u('e1'), 'Lia Live', 't4928-live@t4928-guest.com', '+12025550302', 2500, 'USD',
          'online_card', 'pending', 'online_checkout', false, NULL);
  UPDATE public.orders SET payment_status = 'paid', confirmed_at = now() WHERE id = pg_temp.u('o_pend');
  PERFORM pg_temp.ok((SELECT payment_status FROM public.orders WHERE id = pg_temp.u('o_pend')) = 'paid',
    'X-C a pending->paid order UPDATE commits although the close raises');
  -- Fails-on-revert (simulated): the same trigger without its EXCEPTION block fails the order write.
  BEGIN
    EXECUTE $r$CREATE OR REPLACE FUNCTION public.unfinished_checkout_on_paid() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      BEGIN
        IF NEW.confirmed_at IS NULL OR NEW.payment_status NOT IN ('paid','partial_refund') THEN RETURN NEW; END IF;
        PERFORM public.unfinished_checkout_close_paid(NEW.id);
        RETURN NEW;
      END $f$$r$;
    BEGIN
      INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
        payment_status, source, is_door_sale, confirmed_at)
      VALUES (pg_temp.u('o_rev'), pg_temp.u('e1'), 'Lia Live', 't4928-live@t4928-guest.com', '+12025550302', 2500, 'USD',
              'online_card', 'paid', 'online_checkout', false, now());
    EXCEPTION WHEN raise_exception THEN v_failed := true;
    END;
    RAISE EXCEPTION 'undo-revert' USING ERRCODE = 'P0002';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;   -- the reverted function is rolled back here
  END;
  PERFORM pg_temp.ok(v_failed, 'X-C fails-on-revert: without the EXCEPTION block the paid order INSERT fails');
  PERFORM pg_temp.ok((SELECT prosrc FROM pg_proc WHERE proname = 'unfinished_checkout_on_paid') ~ 'EXCEPTION WHEN others',
    'X-C the real trigger body is restored after the simulated revert');
END
$xc$;
DROP TRIGGER t4928_boom ON public.unfinished_checkouts;
DO $xc2$
BEGIN
  -- With the fault gone, the next paid write closes the record.
  UPDATE public.orders SET payment_status = 'pending', confirmed_at = NULL WHERE id = pg_temp.u('o_pend');
  UPDATE public.orders SET payment_status = 'paid', confirmed_at = now() WHERE id = pg_temp.u('o_pend');
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('live')) = 'paid',
    'X-C with the fault removed, the paid write closes the record');
END
$xc2$;

-- X-D: rate bucket ---------------------------------------------------------------------------------
DO $xd$
DECLARE i int; v_ok boolean; v_hash text := repeat('d', 64); v_last boolean;
BEGIN
  FOR i IN 1..120 LOOP
    v_ok := public.unfinished_checkout_rate_ok(v_hash);
    IF NOT v_ok THEN RAISE EXCEPTION 'FAIL: X-D refused early at %', i; END IF;
  END LOOP;
  v_last := public.unfinished_checkout_rate_ok(v_hash);
  PERFORM pg_temp.ok(v_last = false, 'X-D the 121st save in 10 minutes from one hash is refused');
  PERFORM pg_temp.ok(public.unfinished_checkout_rate_ok(repeat('e', 64)),
    'X-D a different hash has its own bucket (the edge function decides what the hash is keyed on)');
END
$xd$;

-- X-F: malformed / oversized, existing vs new email ------------------------------------------------
DO $xf$
DECLARE v_email text; v_state text; v_states text[] := ARRAY[]::text[]; v_bad jsonb;
BEGIN
  PERFORM pg_temp.save('e2', 'xf-live', '{"email":"t4928-exists@t4928-guest.com"}');
  FOREACH v_email IN ARRAY ARRAY['t4928-exists@t4928-guest.com','t4928-nobody@t4928-guest.com'] LOOP
    FOREACH v_bad IN ARRAY ARRAY[
      jsonb_build_object('event_id','not-a-uuid','unfinished_key', pg_temp.u('k'),'cart','{}'::jsonb,'surface','web','email',v_email),
      jsonb_build_object('event_id',pg_temp.u('e2'),'unfinished_key', pg_temp.u('k'),'cart',jsonb_build_object('pad',repeat('x',9000)),'surface','web','email',v_email,'cart_total_minor',2500,'currency','USD'),
      jsonb_build_object('event_id',pg_temp.u('e2'),'unfinished_key', pg_temp.u('k'),'cart','[]'::jsonb,'surface','web','email',v_email),
      jsonb_build_object('event_id',pg_temp.u('e2'),'unfinished_key', pg_temp.u('k'),'cart','{}'::jsonb,'surface','kiosk','email',v_email),
      jsonb_build_object('event_id',pg_temp.u('e2'),'unfinished_key', pg_temp.u('k'),'cart','{}'::jsonb,'surface','web','email',v_email,'cart_total_minor','99999999999999999999999')
    ] LOOP
      BEGIN
        PERFORM public.unfinished_checkout_save(v_bad);
        v_state := 'accepted';
      EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE || ':' || SQLERRM;
      END;
      v_states := v_states || v_state;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok(v_states[1:5] = v_states[6:10], 'X-F the rejection is identical for an existing and an unknown email');
  PERFORM pg_temp.ok(v_states[1:5] = ARRAY_FILL('22023:unfinished_checkout_invalid'::text, ARRAY[5]),
    'X-F all five malformed / oversized payloads raise 22023 unfinished_checkout_invalid (' || array_to_string(v_states[1:5], ' | ') || ')');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e2')) = 1,
    'X-F no malformed payload wrote a row');
END
$xf$;

-- X-G: sweep boundaries, flag off, retention ---------------------------------------------------------
DO $xg$
DECLARE v29 uuid; v31 uuid; vOff uuid; vDel uuid; vKeep uuid; vPaid uuid; vPaid89 uuid; v_msgs int;
BEGIN
  DELETE FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e2');
  PERFORM pg_temp.save('e2', 'g29', '{"email":"t4928-g29@t4928-guest.com"}');
  PERFORM pg_temp.save('e2', 'g31', '{"email":"t4928-g31@t4928-guest.com"}');
  SELECT id INTO v29 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('g29');
  SELECT id INTO v31 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('g31');
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '29 minutes' WHERE id = v29;
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '31 minutes' WHERE id = v31;
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v29) = 'open',
    'X-G 29 quiet minutes stays open');
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v31) = 'unfinished',
    'X-G 31 quiet minutes becomes unfinished');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id IN (v29, v31)),
    'X-G with the flag OFF the sweep books no reminder');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  -- Retention.
  vDel := v31;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (vDel, 'reminder_1', 'email', 'skipped_rule', now() - interval '91 days');
  UPDATE public.unfinished_checkouts SET unfinished_at = now() - interval '91 days' WHERE id = vDel;
  vKeep := v29;
  UPDATE public.unfinished_checkouts SET status = 'unfinished', unfinished_at = now() - interval '89 days' WHERE id = vKeep;
  PERFORM pg_temp.save('e2', 'gpaid', '{"email":"t4928-gpaid@t4928-guest.com","name":"Gail Paid","phone_e164":"+12025550309"}');
  SELECT id INTO vPaid FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('gpaid');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_g'), pg_temp.u('e2'), 'Gail Paid', 't4928-gpaid@t4928-guest.com', '+12025550309', 2500, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = vPaid) = 'paid', 'X-G fixture: paid row');
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '91 days' WHERE id = vPaid;
  PERFORM pg_temp.save('e2', 'gpaid89', '{"email":"t4928-gpaid89@t4928-guest.com"}');
  SELECT id INTO vPaid89 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('gpaid89');
  UPDATE public.unfinished_checkouts SET status = 'paid', paid_at = now(), last_activity_at = now() - interval '89 days' WHERE id = vPaid89;
  PERFORM public.unfinished_checkouts_sweep();
  SELECT count(*) INTO v_msgs FROM public.unfinished_checkout_messages WHERE unfinished_id = vDel;
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = vDel) AND v_msgs = 0,
    'X-G a 91-day unpaid record is deleted with its messages');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = vKeep AND email IS NOT NULL),
    'X-G an 89-day unfinished record is kept');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = vPaid
      AND order_id = pg_temp.u('o_g') AND scrubbed_at IS NOT NULL AND email IS NULL AND name IS NULL
      AND phone_e164 IS NULL AND cart = '{}'::jsonb AND paid_at IS NOT NULL),
    'X-G a 91-day paid record is reduced to its order link (no name, email, phone or cart)');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = vPaid89 AND email IS NOT NULL AND scrubbed_at IS NULL),
    'X-G an 89-day paid record is not yet reduced');
END
$xg$;

-- X-H: resume token ----------------------------------------------------------------------------------
DO $xh$
DECLARE v_tok text := 'Tok4928_' || md5('t4928-token') || '_abcdef'; v_id uuid; a jsonb; v_tampered text;
BEGIN
  PERFORM pg_temp.save('e2', 'h1', '{"email":"t4928-h1@t4928-guest.com","name":"Hana Resume"}');
  SELECT id INTO v_id FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('h1');
  UPDATE public.unfinished_checkouts
     SET resume_token_hash = encode(sha256(convert_to(v_tok, 'UTF8')), 'hex'), resume_expires_at = now() + interval '1 day'
   WHERE id = v_id;
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts u WHERE u.id = v_id AND to_jsonb(u)::text LIKE '%' || v_tok || '%'),
    'X-H the raw token appears nowhere in the stored row (hash only)');
  v_tampered := overlay(v_tok placing 'Z' from 20 for 1);
  a := public.unfinished_checkout_resume(v_tampered);
  PERFORM pg_temp.ok(a = '{"expired": true, "eventId": null}'::jsonb, 'X-H a one-character tamper returns expired with no event id: ' || a::text);
  PERFORM pg_temp.ok((SELECT came_back_at FROM public.unfinished_checkouts WHERE id = v_id) IS NULL,
    'X-H a tampered token marks nothing');
  a := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok((a->>'expired')::boolean = false AND a->>'email' = 't4928-h1@t4928-guest.com',
    'X-H the genuine token restores the details');
  UPDATE public.unfinished_checkouts SET resume_expires_at = now() - interval '1 second' WHERE id = v_id;
  a := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok((a->>'expired')::boolean AND a->'email' IS NULL, 'X-H an expired token returns expired and no contact');
END
$xh$;

-- X-I: the attempts table and a fresh answer sequence (retest P2-1) -------------------------------
DO $xi$
DECLARE v_cols text; v_persona text; v_ans jsonb; v_seq text; v_ref text; v_role text; v_priv text;
  v_steps jsonb[] := ARRAY[
    '{"phone_e164":"+120255504##"}', '{"name":"K"}', '{"email":"not-an-email@"}',
    '{"email":"@@"}', '{"email":"x-@@"}', '{"email":"@@","step":"payment"}', '{"email":"@@"}']::jsonb[];
  v_step jsonb;
BEGIN
  SELECT string_agg(attname, ',' ORDER BY attnum) INTO v_cols FROM pg_attribute
   WHERE attrelid = 'public.unfinished_checkout_attempts'::regclass AND attnum > 0 AND NOT attisdropped;
  PERFORM pg_temp.ok(v_cols = 'event_id,unfinished_key,email_seen_at,created_at',
    'X-I attempts columns are only event, key and two timestamps (no contact, IP or user): ' || v_cols);
  PERFORM pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.unfinished_checkout_attempts'::regclass)
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'unfinished_checkout_attempts'),
    'X-I attempts has RLS on and no policy');
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
      PERFORM pg_temp.ok(NOT has_table_privilege(v_role, 'public.unfinished_checkout_attempts', v_priv),
        'X-I ' || v_role || ' has no ' || v_priv || ' on attempts');
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok(NOT EXISTS (
      SELECT 1 FROM pg_proc pr JOIN pg_namespace n ON n.oid = pr.pronamespace
       WHERE n.nspname = 'public' AND pr.prosrc ILIKE '%unfinished_checkout_attempts%'
         AND (has_function_privilege('authenticated', pr.oid, 'EXECUTE') OR has_function_privilege('anon', pr.oid, 'EXECUTE'))),
    'X-I no anon- or authenticated-executable function reads or writes attempts');
  -- Personas on e2: merged (a live record by another key holds the email), bought (paid order on e2),
  -- test (internal-rule-free test name is not used: an admin_users email), fresh.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_xi'), pg_temp.u('e2'), 'Bo Bought', 'xi-bought@t4928-guest.com', '+12025550499', 2500, 'USD', 'online_card',
          'paid', 'online_checkout', false, now());
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO public.admin_users(email) VALUES ('xi-test@t4928-guest.com') ON CONFLICT DO NOTHING;
  PERFORM pg_temp.save('e2', 'xi-merged-seed', '{"name":"Mo Merged","email":"xi-merged@t4928-guest.com"}');
  FOREACH v_persona IN ARRAY ARRAY['fresh','merged','bought','test'] LOOP
    v_seq := '';
    FOREACH v_step IN ARRAY v_steps LOOP
      v_step := replace(replace(v_step::text, '@@', 'xi-' || v_persona || '@t4928-guest.com'), '##',
        (array_position(ARRAY['fresh','merged','bought','test'], v_persona) + 10)::text)::jsonb;
      v_ans := pg_temp.save('e2', 'xi-' || v_persona, jsonb_build_object('name', 'Kemi Kay') || v_step);
      v_seq := v_seq || (v_ans - 'id')::text || ';';
    END LOOP;
    IF v_ref IS NULL THEN v_ref := v_seq; RAISE NOTICE 'X-I fresh sequence: %', v_seq; END IF;
    PERFORM pg_temp.ok(v_seq = v_ref, 'X-I ' || v_persona || ' answers are byte-identical to fresh across 7 saves');
    -- The same person on a native attempt (its own key): never fires, same answer for all.
    v_ans := pg_temp.save('e2', 'xi-n-' || v_persona, jsonb_build_object('surface', 'native', 'name', 'Kemi Kay', 'email', 'xi-' || v_persona || '@t4928-guest.com'));
    PERFORM pg_temp.ok((v_ans - 'id') = '{"saved": true, "adStart": {"fire": false}, "resumeHint": false}'::jsonb,
      'X-I ' || v_persona || ' native attempt answer is the fixed no-fire answer');
  END LOOP;
  PERFORM pg_temp.ok(v_ref LIKE '%"fire": true%' AND (length(v_ref) - length(replace(v_ref, '"fire": true', ''))) / length('"fire": true') = 1,
    'X-I fire is true exactly once per attempt (first valid web email), never on native or invalid');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('xi-test')) = 0
    AND (SELECT status || '/' || close_reason FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('xi-bought')) = 'closed/already_bought',
    'X-I underneath, test stored nothing and bought is closed/already_bought');
END
$xi$;

-- X-J: test and preview checkouts leave nothing (retest P3-1) ---------------------------------------
DO $xj$
DECLARE v_before bigint; v_id uuid;
BEGIN
  -- A test name on the first save.
  PERFORM pg_temp.save('e1', 'xj-a', '{"name":"Demo Buyer","email":"xj-a@t4928-guest.com","phone_e164":"+12025550501"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('xj-a')),
    'X-J a test name stores no record');
  -- A real-looking first save, then an internal (admin) email on the same attempt.
  INSERT INTO public.admin_users(email) VALUES ('xj-staff@t4928-guest.com') ON CONFLICT DO NOTHING;
  PERFORM pg_temp.save('e1', 'xj-b', '{"name":"Rita Real","phone_e164":"+12025550502"}');
  SELECT id INTO v_id FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('xj-b');
  PERFORM pg_temp.ok(v_id IS NOT NULL, 'X-J a real-looking first save starts a record');
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '2 hours' WHERE id = v_id;
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.save('e1', 'xj-b', '{"name":"Rita Real","phone_e164":"+12025550502","email":"XJ-Staff@t4928-guest.com"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = v_id)
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_id),
    'X-J once the attempt shows a staff email, its record and any booked reminders are gone');
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('xj-b')),
    'X-J the sweep does not bring it back');
  -- Host preview: the brand owner, signed in, on a live event; and anyone on a draft event.
  SELECT count(*) INTO v_before FROM public.unfinished_checkout_attempts;
  PERFORM pg_temp.save('e1', 'xj-owner', jsonb_build_object('buyer_user_id', pg_temp.u('owner'), 'name', 'Owner Host', 'email', 'xj-owner@t4928-guest.com'));
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e3'), pg_temp.u('brand'), 'T three draft', 't4928-e3', 'event', 'draft', 'public', 'UTC', 'USD');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.save('e3', 'xj-draft', '{"name":"Pia Preview","email":"xj-draft@t4928-guest.com"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key IN (pg_temp.u('xj-owner'), pg_temp.u('xj-draft'))),
    'X-J host preview (owner) and draft-event checkouts store no record');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_attempts) = v_before,
    'X-J host preview and draft-event checkouts write no attempts row either');
  RAISE NOTICE 'OBSERVE X-J attempts rows for the two test attempts (no personal data, kept for the uniform answer): %',
    (SELECT count(*) FROM public.unfinished_checkout_attempts WHERE unfinished_key IN (pg_temp.u('xj-a'), pg_temp.u('xj-b'))) ;
END
$xj$;

ROLLBACK;

-- ===========================================================================================
-- S2 (reminder emails) — tester's angles, different from the implementor's S2 suite.
--   Y-A  the Finish booking token is stored only as a sha256: no column holds the raw token;
--        the stored hash itself does not open the link; a failed send's token stops working
--   Y-B  Q6 window: Reminder 2 extends the link (the later expiry wins, an earlier one never
--        shortens it); once expired the answer carries no details; another event's link answers
--        with its own event id (the page compares it to the route and opens empty)
--   Y-C  no reminder function and no token function is callable by anon or authenticated;
--        the settings functions are not callable by anon
--   Y-D  settings write ranks: marketing_manager cannot set an event, event_manager cannot set
--        the brand default, a non-member cannot read; only 60/120/240 and 720/1440/2880 save;
--        a paused code, a code aimed at another event, and a code on the brand default are refused
--   Y-E  brand default off stops an event that follows the brand at send time; an event's own
--        row wins over the brand default
-- ===========================================================================================
BEGIN;

DO $y$
DECLARE v_tag text; v_u uuid; v_m1 uuid; v_m2 uuid; r jsonb; v_err text; v_tok text := 'ytok_' || repeat('Q', 40);
  v_t2 text := 'ytok2_' || repeat('R', 40); v_t3 text := 'ytok3_' || repeat('S', 40); v_n integer;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['y_owner','y_mm','y_em','y_out'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), v_tag || '@i4928-guest.com');
    INSERT INTO public.profiles(id, email, display_name) VALUES (pg_temp.u(v_tag), v_tag || '@i4928-guest.com', v_tag)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('y_brand'), pg_temp.u('y_owner'), 'Y Lantern', 'y-i4928-brand', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('y_brand'), pg_temp.u('y_owner'), 'brand_owner', now()),
         (pg_temp.u('y_brand'), pg_temp.u('y_mm'), 'marketing_manager', now()),
         (pg_temp.u('y_brand'), pg_temp.u('y_em'), 'event_manager', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('y_e1'), pg_temp.u('y_brand'), 'Y one', 'y-i4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('y_e2'), pg_temp.u('y_brand'), 'Y two', 'y-i4928-e2', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '6 days', now() + interval '6 days 4 hours', 'UTC', true FROM unnest(ARRAY['y_e1','y_e2']) t;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('y_tt1'), pg_temp.u('y_e1'), 'GA', 2500, 'USD', 100, false),
         (pg_temp.u('y_tt2'), pg_temp.u('y_e2'), 'GA', 2500, 'USD', 100, false);
  INSERT INTO public.brand_discounts(id, brand_id, kind, code, name, value_type, value_bps, scope_kind, created_by, status)
  VALUES (pg_temp.u('y_live'), pg_temp.u('y_brand'), 'code', 'YLIVE10', 'Live', 'percent', 1000, 'brand', pg_temp.u('y_owner'), 'active'),
         (pg_temp.u('y_paused'), pg_temp.u('y_brand'), 'code', 'YPAUSED', 'Paused', 'percent', 1000, 'brand', pg_temp.u('y_owner'), 'paused'),
         (pg_temp.u('y_e2only'), pg_temp.u('y_brand'), 'code', 'YE2ONLY', 'E2 only', 'percent', 1000, 'listings', pg_temp.u('y_owner'), 'active');
  INSERT INTO public.brand_discount_targets(discount_id, target_kind, target_id)
  VALUES (pg_temp.u('y_e2only'), 'event', pg_temp.u('y_e2'));
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  -- S2 rework (P3): codes are offered and set only while the brand's discounts are on.
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'discounts_enabled';

  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor,
    currency, surface, status, unfinished_at, client_tz)
  VALUES (pg_temp.u('y_k1'), pg_temp.u('y_e1'), pg_temp.u('y_brand'), 'Yemi Ade', 'y-rem@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('y_tt1'), 'qty', 1))),
    2500, 'USD', 'web', 'unfinished', now() - interval '2 hours', 'UTC') RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m1;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u, 'reminder_2', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m2;

  -- Y-A
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(v_m1, encode(sha256(convert_to(v_tok, 'UTF8')), 'hex'),
    now() + interval '1 day', NULL), 'Y-A reminder 1 marked sent with its token hash');
  SELECT count(*) INTO v_n FROM (
    SELECT to_jsonb(m)::text AS t FROM public.unfinished_checkout_messages m WHERE m.unfinished_id = v_u
    UNION ALL SELECT to_jsonb(u)::text FROM public.unfinished_checkouts u WHERE u.id = v_u) x
   WHERE x.t LIKE '%' || v_tok || '%';
  PERFORM pg_temp.ok(v_n = 0, 'Y-A no stored column holds the raw token (only its sha256)');
  PERFORM pg_temp.ok(NOT (public.unfinished_checkout_resume(v_tok)->>'expired')::boolean, 'Y-A the raw token opens the link');
  r := public.unfinished_checkout_resume(encode(sha256(convert_to(v_tok, 'UTF8')), 'hex'));
  PERFORM pg_temp.ok((r->>'expired')::boolean AND r->>'email' IS NULL, 'Y-A the stored hash itself does not open the link');
  -- Y-B: reminder 2 extends; an earlier expiry passed later never shortens it
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(v_m2, encode(sha256(convert_to(v_t2, 'UTF8')), 'hex'),
    now() + interval '3 days', NULL), 'Y-B reminder 2 marked sent');
  PERFORM pg_temp.ok((SELECT resume_expires_at > now() + interval '2 days' FROM public.unfinished_checkouts WHERE id = v_u),
    'Y-B reminder 2 extends the link window (Q6: 24 h after reminder 2)');
  PERFORM pg_temp.ok(NOT (public.unfinished_checkout_resume(v_tok)->>'expired')::boolean, 'Y-B reminder 1''s link still works inside the window');
  PERFORM pg_temp.ok((public.unfinished_checkout_resume(v_tok)->>'eventId') = pg_temp.u('y_e1')::text,
    'Y-B a link answers with its own event id (the page refuses another event''s route)');
  -- Y-A: a provider failure revokes that message's token
  PERFORM pg_temp.ok(public.unfinished_checkout_mark_message(v_m2, 'failed', 'provider_500'), 'Y-A a failed send is recorded');
  r := public.unfinished_checkout_resume(v_t2);
  PERFORM pg_temp.ok((r->>'expired')::boolean AND r->>'email' IS NULL, 'Y-A a failed send''s token stops working');
  -- Y-B: expired → no details
  UPDATE public.unfinished_checkouts SET resume_expires_at = now() - interval '1 second' WHERE id = v_u;
  r := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok((r->>'expired')::boolean AND NOT (r ? 'email') AND NOT (r ? 'name') AND NOT (r ? 'phone') AND NOT (r ? 'cart'),
    'Y-B an expired link answers with no details at all');

  -- Y-C
  PERFORM pg_temp.ok(NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('unfinished_checkout_resume','unfinished_checkout_send_context','unfinished_checkout_claim_due',
                         'unfinished_checkout_begin_send','unfinished_checkout_mark_message','unfinished_checkout_code_fits_event')
       AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))),
    'Y-C token and sender functions: no anon or authenticated EXECUTE');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.biz_checkout_reminder_settings_get(uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_checkout_reminder_settings_set(jsonb)', 'EXECUTE'),
    'Y-C settings functions: no anon EXECUTE');

  -- Y-D
  PERFORM pg_temp.as_user(pg_temp.u('y_mm'));
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'), 'eventId', pg_temp.u('y_e1'),
      'enabled', false, 'firstAfterMin', 60, 'secondAfterMin', 1440));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'insufficient_event_permission', 'Y-D a marketing manager cannot change an event''s reminders (' || v_err || ')');
  PERFORM pg_temp.as_user(pg_temp.u('y_em'));
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'),
      'enabled', false, 'firstAfterMin', 60, 'secondAfterMin', 1440));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'insufficient_permission', 'Y-D an event manager cannot change the brand default (' || v_err || ')');
  FOR v_n IN SELECT unnest(ARRAY[0, 59, 61, 90, 1440]) LOOP
    BEGIN
      PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'), 'eventId', pg_temp.u('y_e1'),
        'enabled', true, 'firstAfterMin', v_n, 'secondAfterMin', 1440));
      v_err := 'none';
    EXCEPTION WHEN others THEN v_err := SQLERRM; END;
    PERFORM pg_temp.ok(v_err = 'invalid_request', 'Y-D first reminder ' || v_n || ' min is refused');
  END LOOP;
  FOR v_n IN SELECT unnest(ARRAY[60, 719, 2881, 10080]) LOOP
    BEGIN
      PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'), 'eventId', pg_temp.u('y_e1'),
        'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', v_n));
      v_err := 'none';
    EXCEPTION WHEN others THEN v_err := SQLERRM; END;
    PERFORM pg_temp.ok(v_err = 'invalid_request', 'Y-D second reminder ' || v_n || ' min is refused');
  END LOOP;
  FOREACH v_tag IN ARRAY ARRAY['y_paused','y_e2only'] LOOP
    BEGIN
      PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'), 'eventId', pg_temp.u('y_e1'),
        'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u(v_tag)));
      v_err := 'none';
    EXCEPTION WHEN others THEN v_err := SQLERRM; END;
    PERFORM pg_temp.ok(v_err = 'discount_not_allowed', 'Y-D code ' || v_tag || ' cannot be attached to event one (' || v_err || ')');
  END LOOP;
  r := public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'), 'eventId', pg_temp.u('y_e1'),
    'enabled', true, 'firstAfterMin', 120, 'secondAfterMin', 2880, 'reminder2DiscountId', pg_temp.u('y_live')));
  PERFORM pg_temp.ok(r->'event'->>'reminder2DiscountId' = pg_temp.u('y_live')::text
    AND NOT (r->'codes')::text LIKE '%YE2ONLY%' AND NOT (r->'codes')::text LIKE '%YPAUSED%',
    'Y-D the live brand code saves; the code list offers no paused or other-event code');
  PERFORM pg_temp.as_user(pg_temp.u('y_owner'));
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('y_brand'),
      'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u('y_live')));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'invalid_request', 'Y-D the brand default takes no code');
  PERFORM pg_temp.as_user(pg_temp.u('y_out'));
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_get(pg_temp.u('y_brand'), pg_temp.u('y_e1'));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'insufficient_permission', 'Y-D a non-member cannot read the settings');
  PERFORM pg_temp.as_user(NULL);

  -- Y-E
  INSERT INTO public.brand_checkout_reminder_settings(brand_id, enabled, first_after_min, second_after_min)
  VALUES (pg_temp.u('y_brand'), false, 60, 1440)
  ON CONFLICT (brand_id) DO UPDATE SET enabled = false;
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor,
    currency, surface, status, unfinished_at)
  VALUES (pg_temp.u('y_k2'), pg_temp.u('y_e2'), pg_temp.u('y_brand'), 'Yinka', 'y-two@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('y_tt2'), 'qty', 1))),
    2500, 'USD', 'web', 'unfinished', now() - interval '2 hours') RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m1;
  PERFORM pg_temp.ok(NOT (public.unfinished_checkout_send_context(v_m1)->>'remindersEnabled')::boolean,
    'Y-E brand default off: an event that follows the brand is off at send time');
  INSERT INTO public.event_checkout_reminder_settings(event_id, enabled, first_after_min, second_after_min)
  VALUES (pg_temp.u('y_e2'), true, 60, 1440);
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m1)->>'remindersEnabled')::boolean,
    'Y-E an event''s own setting wins over the brand default');
END
$y$;

ROLLBACK;
