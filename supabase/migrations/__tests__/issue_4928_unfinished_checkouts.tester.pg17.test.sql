-- issue #4928 S1 — tester's adversarial suite (different angles from the implementor's suite).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything rolls back.
--
--   H3-A..H3-F (S3, appended at the end): the host Unfinished functions, every rank, a contact planted
--         in the name, paid and refunded people, Stop reminders, the D9 window (see that block)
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

-- ===========================================================================================
-- S2 retest angles (tester, after the rework at 5c5cdde48b), each a different angle from R-1..R-4:
--   Z-A  caps: a failed send frees its slot and is never sent again; sends older than 7 days do not
--        count; the 7-day cap counts other brands' reminders to the same address; 2 per event counts
--        an earlier closed record (1 sent) plus this one, and a failed send there does not count
--   Z-B  the start the rules judge: a multi-date event with one past and one future date and no
--        chosen date reads the future date; 119 vs 121 minutes; a date inside 2 h is passed over
--        for a later one; an ended single-date event reads its own (past) start, never null;
--        a chosen past date reads as started; an event with no dates reads null; the save records
--        one chosen date (any case) and leaves two in the cart, the earliest judged
--   Z-C  codes: scanner (10) gets no codes and no attached id; marketing_manager (20), finance (30)
--        and the account owner with no team row get them; with discounts dark for the brand the
--        owner gets none, set refuses the code, the send context drops it, begin_send refuses it
--        and leaves the message scheduled, and the same message then goes without it; another
--        brand's code is refused by set and by begin_send
-- ===========================================================================================
BEGIN;

CREATE FUNCTION pg_temp.zh() RETURNS text LANGUAGE sql VOLATILE AS
$$ SELECT encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex') $$;

DO $z$
DECLARE v_tag text; v_u uuid; v_u2 uuid; v_m uuid; v_m2 uuid; v_ok boolean; r jsonb; v_err text; v_i integer;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['z_acct','z_scan','z_mm','z_fin','z_other'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), v_tag || '@i4928-guest.com');
    INSERT INTO public.profiles(id, email, display_name) VALUES (pg_temp.u(v_tag), v_tag || '@i4928-guest.com', v_tag)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('z_brand'), pg_temp.u('z_acct'), 'Z Harmattan', 'z-i4928-brand', 'USD'),
         (pg_temp.u('z_brand2'), pg_temp.u('z_other'), 'Z Other', 'z-i4928-brand2', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('z_brand'), pg_temp.u('z_scan'), 'scanner', now()),
         (pg_temp.u('z_brand'), pg_temp.u('z_mm'), 'marketing_manager', now()),
         (pg_temp.u('z_brand'), pg_temp.u('z_fin'), 'finance_manager', now());
  -- events: tag, brand, date offsets (minutes from now)
  FOR v_tag, v_u, v_i IN SELECT * FROM (VALUES
      ('z_a1', pg_temp.u('z_brand'), 1), ('z_a2', pg_temp.u('z_brand'), 1), ('z_a3', pg_temp.u('z_brand'), 1),
      ('z_a4', pg_temp.u('z_brand'), 1), ('z_a5', pg_temp.u('z_brand'), 1), ('z_ob', pg_temp.u('z_brand2'), 1),
      ('z_mpf', pg_temp.u('z_brand'), 2), ('z_119', pg_temp.u('z_brand'), 2), ('z_121', pg_temp.u('z_brand'), 2),
      ('z_skip', pg_temp.u('z_brand'), 3), ('z_ended', pg_temp.u('z_brand'), 1), ('z_nodate', pg_temp.u('z_brand'), 0),
      ('z_save', pg_temp.u('z_brand'), 2)) x(a, b, c) LOOP
    INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, published_at)
    VALUES (pg_temp.u(v_tag), v_u, 'Z ' || v_tag, 'z-i4928-' || replace(v_tag, '_', '-'), 'event', 'scheduled', 'public', 'UTC', 'USD', now());
    INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
    VALUES (pg_temp.u(v_tag || '_tt'), pg_temp.u(v_tag), 'GA', 2500, 'USD', 100, false);
  END LOOP;
  INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master) VALUES
    (pg_temp.u('z_a1_d'), pg_temp.u('z_a1'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_a2_d'), pg_temp.u('z_a2'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_a3_d'), pg_temp.u('z_a3'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_a4_d'), pg_temp.u('z_a4'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_a5_d'), pg_temp.u('z_a5'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_ob_d'), pg_temp.u('z_ob'), now() + interval '9 days', now() + interval '9 days 4 hours', 'UTC', true),
    (pg_temp.u('z_mpf_past'), pg_temp.u('z_mpf'), now() - interval '1 day', now() - interval '20 hours', 'UTC', true),
    (pg_temp.u('z_mpf_fut'), pg_temp.u('z_mpf'), now() + interval '3 days', now() + interval '3 days 4 hours', 'UTC', false),
    (pg_temp.u('z_119_past'), pg_temp.u('z_119'), now() - interval '1 day', now() - interval '20 hours', 'UTC', true),
    (pg_temp.u('z_119_fut'), pg_temp.u('z_119'), now() + interval '119 minutes', now() + interval '6 hours', 'UTC', false),
    (pg_temp.u('z_121_past'), pg_temp.u('z_121'), now() - interval '1 day', now() - interval '20 hours', 'UTC', true),
    (pg_temp.u('z_121_fut'), pg_temp.u('z_121'), now() + interval '121 minutes', now() + interval '6 hours', 'UTC', false),
    (pg_temp.u('z_skip_past'), pg_temp.u('z_skip'), now() - interval '1 day', now() - interval '20 hours', 'UTC', true),
    (pg_temp.u('z_skip_soon'), pg_temp.u('z_skip'), now() + interval '119 minutes', now() + interval '6 hours', 'UTC', false),
    (pg_temp.u('z_skip_late'), pg_temp.u('z_skip'), now() + interval '3 days', now() + interval '3 days 4 hours', 'UTC', false),
    (pg_temp.u('z_ended_d'), pg_temp.u('z_ended'), now() - interval '1 day', now() - interval '20 hours', 'UTC', true),
    (pg_temp.u('z_save_d1'), pg_temp.u('z_save'), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true),
    (pg_temp.u('z_save_d2'), pg_temp.u('z_save'), now() + interval '4 days', now() + interval '4 days 4 hours', 'UTC', false);
  INSERT INTO public.brand_discounts(id, brand_id, kind, code, name, value_type, value_bps, scope_kind, created_by, status)
  VALUES (pg_temp.u('z_code'), pg_temp.u('z_brand'), 'code', 'ZBACK10', 'Z back', 'percent', 1000, 'brand', pg_temp.u('z_acct'), 'active'),
         (pg_temp.u('z_code2'), pg_temp.u('z_brand2'), 'code', 'ZOTHER50', 'Z other', 'percent', 5000, 'brand', pg_temp.u('z_other'), 'active');
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key IN ('checkout_recovery', 'discounts_enabled');

  -- ---------------------------------------------------------------- Z-A caps
  -- one live record per event for z-cap@; messages: m(a1) .. m(a5), m(ob) on the other brand
  FOREACH v_tag IN ARRAY ARRAY['z_a1','z_a2','z_a3','z_a4','z_a5','z_ob'] LOOP
    INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
    VALUES (pg_temp.u(v_tag || '_k'), pg_temp.u(v_tag), (SELECT brand_id FROM public.events WHERE id = pg_temp.u(v_tag)), 'Zara Cap', 'z-cap@i4928-guest.com',
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u(v_tag || '_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours')
    RETURNING id INTO v_u;
    INSERT INTO public.unfinished_checkout_messages(id, unfinished_id, kind, channel, state, due_at)
    VALUES (pg_temp.u(v_tag || '_m'), v_u, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute');
  END LOOP;
  -- 4 sends 8 days ago (records closed long since) do not count toward the 7-day cap
  FOR v_i IN 1..4 LOOP
    INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
    VALUES (gen_random_uuid(), pg_temp.u('z_ob'), pg_temp.u('z_brand2'), 'z-cap@i4928-guest.com',
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_ob_tt'), 'qty', 1))), 2500, 'USD', 'web', 'closed', now() - interval '9 days')
    RETURNING id INTO v_u;
    INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at, sent_at)
    VALUES (v_u, CASE WHEN v_i % 2 = 0 THEN 'reminder_2' ELSE 'reminder_1' END, 'email', 'sent', now() - interval '8 days', now() - interval '8 days');
  END LOOP;
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(pg_temp.u('z_a1_m'), pg_temp.zh(), now() + interval '1 day', NULL),
    'Z-A sends 8 days old do not count: the first reminder this week goes');
  -- the other brand's reminder counts toward the address's 7-day cap (all events, all brands)
  -- (z_ob already had 4 sends 8 days ago on closed records: the per-event cap is all-time, so it is refused there)
  v_ok := public.unfinished_checkout_begin_send(pg_temp.u('z_ob_m'), pg_temp.zh(), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT skip_reason = 'cap_event' FROM public.unfinished_checkout_messages WHERE id = pg_temp.u('z_ob_m')),
    'Z-A 2 per event is all-time across records: old closed records on that event already had 2+ (cap_event)');
  UPDATE public.unfinished_checkout_messages m SET sent_at = now() - interval '1 hour', state = 'sent'
    FROM public.unfinished_checkouts u WHERE u.id = m.unfinished_id AND u.status = 'closed' AND u.email = 'z-cap@i4928-guest.com'
     AND m.kind = 'reminder_1' AND m.sent_at < now() - interval '7 days'
     AND m.id = (SELECT min(x.id::text)::uuid FROM public.unfinished_checkout_messages x JOIN public.unfinished_checkouts y ON y.id = x.unfinished_id
                  WHERE y.status = 'closed' AND y.email = 'z-cap@i4928-guest.com' AND x.kind = 'reminder_1');
  -- now this week: a1 (sent) + one other-brand send = 2
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(pg_temp.u('z_a2_m'), pg_temp.zh(), now() + interval '1 day', NULL),
    'Z-A third reminder this week (one from another brand) goes');
  -- a provider failure frees its slot
  PERFORM pg_temp.ok(public.unfinished_checkout_mark_message(pg_temp.u('z_a2_m'), 'failed', 'provider_500'), 'Z-A provider failure recorded');
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_begin_send(pg_temp.u('z_a2_m'), pg_temp.zh(), now() + interval '1 day', NULL),
    'Z-A a failed reminder is never sent again');
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(pg_temp.u('z_a3_m'), pg_temp.zh(), now() + interval '1 day', NULL), 'Z-A the freed slot is used (3 of 4)');
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(pg_temp.u('z_a4_m'), pg_temp.zh(), now() + interval '1 day', NULL), 'Z-A 4 of 4 goes');
  v_ok := public.unfinished_checkout_begin_send(pg_temp.u('z_a5_m'), pg_temp.zh(), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT state = 'skipped_rule' AND skip_reason = 'cap_week' FROM public.unfinished_checkout_messages WHERE id = pg_temp.u('z_a5_m')),
    'Z-A a 5th in 7 days is refused (cap_week), counting the other brand''s send and not the failed one');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages m JOIN public.unfinished_checkouts u ON u.id = m.unfinished_id
     WHERE u.email = 'z-cap@i4928-guest.com' AND m.state = 'sent' AND m.sent_at > now() - interval '7 days') = 4,
    'Z-A exactly 4 sent this week');
  -- 2 per event across records: an earlier closed record with 1 sent + 1 failed, this record's R1 goes, R2 refused
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
  VALUES (gen_random_uuid(), pg_temp.u('z_save'), pg_temp.u('z_brand'), 'z-dup@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_save_tt'), 'qty', 1))), 2500, 'USD', 'web', 'closed', now() - interval '3 days')
  RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at, sent_at)
  VALUES (v_u, 'reminder_1', 'email', 'sent', now() - interval '3 days', now() - interval '3 days'),
         (v_u, 'reminder_2', 'email', 'failed', now() - interval '2 days', NULL);
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
  VALUES (gen_random_uuid(), pg_temp.u('z_save'), pg_temp.u('z_brand'), 'z-dup@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_save_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours')
  RETURNING id INTO v_u2;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u2, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u2, 'reminder_2', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m2;
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m)->>'remindersSentThisRecord')::int = 1,
    'Z-A the send context counts the earlier record''s sent reminder, not its failed one');
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(v_m, pg_temp.zh(), now() + interval '1 day', NULL), 'Z-A 2nd for this event (across records) goes');
  v_ok := public.unfinished_checkout_begin_send(v_m2, pg_temp.zh(), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT skip_reason = 'cap_event' FROM public.unfinished_checkout_messages WHERE id = v_m2),
    'Z-A a 3rd for this event across two records is refused (cap_event)');

  -- ---------------------------------------------------------------- Z-B start
  FOR v_tag, v_err IN SELECT * FROM (VALUES ('z_mpf', 'z_mpf_fut'), ('z_119', 'z_119_fut'), ('z_121', 'z_121_fut'),
      ('z_skip', 'z_skip_late'), ('z_ended', 'z_ended_d')) x(a, b) LOOP
    INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
    VALUES (gen_random_uuid(), pg_temp.u(v_tag), pg_temp.u('z_brand'), 'zb-' || v_tag || '@i4928-guest.com',
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u(v_tag || '_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours')
    RETURNING id INTO v_u;
    PERFORM pg_temp.ok(public.unfinished_checkout_occurrence_start(v_u) = (SELECT start_at FROM public.event_dates WHERE id = pg_temp.u(v_err)),
      'Z-B ' || v_tag || ': no chosen date reads ' || v_err);
  END LOOP;
  -- chosen past date on a multi-date event reads as started
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at, event_date_id)
  VALUES (gen_random_uuid(), pg_temp.u('z_mpf'), pg_temp.u('z_brand'), 'zb-chosen@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_mpf_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours', pg_temp.u('z_mpf_past'))
  RETURNING id INTO v_u;
  PERFORM pg_temp.ok(public.unfinished_checkout_occurrence_start(v_u) < now(), 'Z-B a chosen past date reads as started');
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
  VALUES (gen_random_uuid(), pg_temp.u('z_nodate'), pg_temp.u('z_brand'), 'zb-nodate@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_nodate_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours')
  RETURNING id INTO v_u;
  PERFORM pg_temp.ok(public.unfinished_checkout_occurrence_start(v_u) IS NULL, 'Z-B an event with no dates reads null');
  -- save: one chosen date (upper case) is recorded; two stay in the cart and the earliest is judged
  r := public.unfinished_checkout_save(jsonb_build_object('event_id', pg_temp.u('z_save'), 'unfinished_key', pg_temp.u('z_save_k1'),
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_save_tt'), 'qty', 1)),
                               'event_date_ids', jsonb_build_array(upper(pg_temp.u('z_save_d1')::text))),
    'cart_total_minor', 2500, 'currency', 'USD', 'step', 'details', 'surface', 'web', 'name', 'Zed One'));
  PERFORM pg_temp.ok((SELECT event_date_id = pg_temp.u('z_save_d1') FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('z_save_k1')),
    'Z-B the save records the cart''s one chosen date (sent in upper case)');
  r := public.unfinished_checkout_save(jsonb_build_object('event_id', pg_temp.u('z_save'), 'unfinished_key', pg_temp.u('z_save_k2'),
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_save_tt'), 'qty', 1)),
                               'event_date_ids', jsonb_build_array(pg_temp.u('z_save_d1'), pg_temp.u('z_save_d2'))),
    'cart_total_minor', 2500, 'currency', 'USD', 'step', 'details', 'surface', 'web', 'name', 'Zed Two'));
  SELECT id INTO v_u FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('z_save_k2');
  PERFORM pg_temp.ok((SELECT event_date_id IS NULL FROM public.unfinished_checkouts WHERE id = v_u)
    AND public.unfinished_checkout_occurrence_start(v_u) = (SELECT start_at FROM public.event_dates WHERE id = pg_temp.u('z_save_d2')),
    'Z-B two chosen dates stay in the cart and the earliest is judged');

  -- ---------------------------------------------------------------- Z-C codes
  INSERT INTO public.event_checkout_reminder_settings(event_id, enabled, first_after_min, second_after_min, reminder2_discount_id)
  VALUES (pg_temp.u('z_a1'), true, 60, 1440, pg_temp.u('z_code'));
  FOR v_tag, v_ok IN SELECT * FROM (VALUES ('z_scan', false), ('z_mm', true), ('z_fin', true), ('z_acct', true)) x(a, b) LOOP
    PERFORM pg_temp.as_user(pg_temp.u(v_tag));
    r := public.biz_checkout_reminder_settings_get(pg_temp.u('z_brand'), pg_temp.u('z_a1'));
    PERFORM pg_temp.as_user(NULL);
    PERFORM pg_temp.ok(CASE WHEN v_ok THEN jsonb_array_length(r->'codes') = 1 AND r->'event'->>'reminder2DiscountId' = pg_temp.u('z_code')::text
                            ELSE jsonb_array_length(r->'codes') = 0 AND r->'event'->>'reminder2DiscountId' IS NULL
                              AND r::text NOT LIKE '%ZBACK10%' AND (r->'event'->>'enabled')::boolean END,
      'Z-C ' || v_tag || CASE WHEN v_ok THEN ' reads the code list and the attached code' ELSE ' reads the settings with no code anywhere' END);
  END LOOP;
  -- discounts dark for this brand only, after the code was attached
  INSERT INTO public.program_brand_rollouts(brand_id, program, phase) VALUES (pg_temp.u('z_brand'), 'discounts', 'dark');
  PERFORM pg_temp.as_user(pg_temp.u('z_acct'));
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('z_brand'), pg_temp.u('z_a1'));
  PERFORM pg_temp.ok(jsonb_array_length(r->'codes') = 0 AND r->'event'->>'reminder2DiscountId' IS NULL,
    'Z-C discounts off: even the owner gets no codes');
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('z_brand'), 'eventId', pg_temp.u('z_a2'),
      'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u('z_code')));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'discount_not_allowed', 'Z-C discounts off: set refuses the brand''s own code');
  PERFORM pg_temp.as_user(NULL);
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
  VALUES (gen_random_uuid(), pg_temp.u('z_a1'), pg_temp.u('z_brand'), 'z-code@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('z_a1_tt'), 'qty', 1))), 2500, 'USD', 'web', 'unfinished', now() - interval '2 hours')
  RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u, 'reminder_2', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m;
  PERFORM pg_temp.ok(public.unfinished_checkout_send_context(v_m)->'discount' = 'null'::jsonb, 'Z-C discounts off: the send context drops the code');
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.zh(), now() + interval '1 day', pg_temp.u('z_code'));
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT state = 'scheduled' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'Z-C discounts off: begin_send refuses the stale code and leaves the reminder scheduled');
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.zh(), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(v_ok AND (SELECT discount_id IS NULL AND state = 'sent' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'Z-C the same reminder then goes without the code');
  DELETE FROM public.program_brand_rollouts WHERE brand_id = pg_temp.u('z_brand');
  -- another brand's code
  PERFORM pg_temp.as_user(pg_temp.u('z_acct'));
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('z_brand'), 'eventId', pg_temp.u('z_a2'),
      'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u('z_code2')));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.ok(v_err = 'discount_not_allowed', 'Z-C another brand''s code is refused by set');
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (v_u, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute') RETURNING id INTO v_m2;
  v_ok := public.unfinished_checkout_begin_send(v_m2, pg_temp.zh(), now() + interval '1 day', pg_temp.u('z_code2'));
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT state = 'scheduled' FROM public.unfinished_checkout_messages WHERE id = v_m2),
    'Z-C begin_send refuses another brand''s code');
END
$z$;

ROLLBACK;

-- ================================================================================================
-- #4928 S3 — tester's adversarial block for the host functions (different angles from HS-0..HS-7).
--
--   H3-A  every rank, on every one of the four functions: finance manager and brand admin read;
--        brand admin, the brand-row owner with no team row and brand_owner stop; a finance
--        manager cannot stop; a removed member, a pending invite and venue staff are refused;
--        an old two-argument list call (an older Host build) still answers
--   H3-B  a contact planted in the name: an email-like name is shown as typed but the person's real
--        email and phone never appear; the Name search never matches an email or a phone, and
--        LIKE wildcards in the search are literal (no probing by '%' or '_')
--   H3-C  paid never listed: paying on the open page drops the person at once; a refund afterwards
--        does not bring them back; a partial refund pays too; recovered ids follow the paid order
--   H3-D  Stop reminders: idempotent (second call same answer, stopped_at unchanged), cancels only
--        that person's scheduled automatic reminders (a sent one and a host message untouched),
--        cannot stop another brand's person through either event id
--   H3-E  the summary count equals the list length; flag off hides both
--   H3-F  D9 window: paid 2 days after a sent reminder -> "After reminder"; 8 days after -> not;
--        before any reminder -> not
-- ================================================================================================
BEGIN;

CREATE FUNCTION pg_temp.y(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('y4928:' || p_tag)::uuid $$;

CREATE FUNCTION pg_temp.ystate(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN '00000';
EXCEPTION WHEN others THEN
  RETURN SQLSTATE;
END $$;

CREATE FUNCTION pg_temp.yperson(p_tag text, p_event text, p_name text, p_email text, p_phone text,
  p_left interval DEFAULT interval '40 minutes') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, email, phone_e164,
    cart, cart_total_minor, currency, step, surface, status, is_test, created_at, last_activity_at, unfinished_at)
  VALUES (pg_temp.y(p_tag), pg_temp.y('key:' || p_tag), pg_temp.y(p_event),
          (SELECT brand_id FROM public.events WHERE id = pg_temp.y(p_event)), p_name, p_email, p_phone,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.y('tt'), 'qty', 2))),
          5000, 'NGN', 'payment', 'web', 'unfinished', false,
          now() - p_left - interval '3 minutes', now() - p_left, now() - p_left + interval '30 minutes')
  RETURNING id
$$;

CREATE FUNCTION pg_temp.ypay(p_order text, p_event text, p_email text, p_at timestamptz DEFAULT now())
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.y(p_order), pg_temp.y(p_event), 'Buyer', p_email,
          '+1999555' || lpad((abs(hashtext(p_order)) % 10000)::text, 4, '0'), 5000, 'NGN', 'online_card', 'paid',
          'online_checkout', false, p_at)
$$;

DO $yfix$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['acct','own','adm','fin','mm','em','scan','gone','pend','venue','other'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.y(v_tag), 'y4928-' || v_tag || '@y4928-staff.test');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.y(v_tag), 'y4928-' || v_tag || '@y4928-staff.test', initcap(v_tag) || ' Staff', initcap(v_tag), 'Staff')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.y('brand'), pg_temp.y('acct'), 'Harmattan Club Y', 'y4928-brand', 'NGN'),
         (pg_temp.y('brand_b'), pg_temp.y('other'), 'Lantern Room Y', 'y4928-brand-b', 'NGN');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at, removed_at)
  VALUES (pg_temp.y('brand'), pg_temp.y('own'), 'brand_owner', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('adm'), 'brand_admin', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('fin'), 'finance_manager', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('mm'), 'marketing_manager', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('em'), 'event_manager', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('scan'), 'scanner', now(), NULL),
         (pg_temp.y('brand'), pg_temp.y('gone'), 'brand_admin', now() - interval '2 days', now() - interval '1 day'),
         (pg_temp.y('brand'), pg_temp.y('pend'), 'brand_admin', NULL, NULL),
         (pg_temp.y('brand'), pg_temp.y('venue'), 'venue_staff', now(), NULL),
         (pg_temp.y('brand_b'), pg_temp.y('other'), 'brand_owner', now(), NULL);
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.y('e1'), pg_temp.y('brand'), 'Harmattan Rooftop', 'y4928-e1', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.y('eb'), pg_temp.y('brand_b'), 'Lantern Night', 'y4928-eb', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.y(t), now() + interval '9 days', now() + interval '9 days 4 hours', 'Africa/Lagos', true
    FROM unnest(ARRAY['e1','eb']) t;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.y('tt'), pg_temp.y('e1'), 'Table seat', 2500, 'NGN', 50, false);
  PERFORM set_config('session_replication_role', 'origin', true);

  -- Planted: Nora typed an email-like string and digits into the name field; her real contact differs.
  PERFORM pg_temp.yperson('nora', 'e1', 'nora.decoy@y4928-name.test 0803', 'nora.real@y4928-secret.test', '+2348039990001');
  PERFORM pg_temp.yperson('pay1', 'e1', 'Pay Later', 'pay1@y4928-secret.test', NULL, interval '2 hours');
  PERFORM pg_temp.yperson('ref1', 'e1', 'Refund Later', 'ref1@y4928-secret.test', NULL, interval '3 hours');
  PERFORM pg_temp.yperson('part', 'e1', 'Part Refund', 'part@y4928-secret.test', NULL, interval '4 hours');
  PERFORM pg_temp.yperson('late', 'e1', 'Late Payer', 'late@y4928-secret.test', NULL, interval '9 days');
  PERFORM pg_temp.yperson('early', 'e1', 'Early Payer', 'early@y4928-secret.test', NULL, interval '20 minutes');
  PERFORM pg_temp.yperson('stopme', 'e1', 'Stop Me', 'stopme@y4928-secret.test', NULL, interval '5 hours');
  PERFORM pg_temp.yperson('keep', 'e1', 'Keep Going', 'keep@y4928-secret.test', NULL, interval '6 hours');
  PERFORM pg_temp.yperson('pct', 'e1', 'Percent 100% Under_score', 'pct@y4928-secret.test', NULL, interval '7 hours');
  PERFORM pg_temp.yperson('bee', 'eb', 'Other Brand Bee', 'bee@y4928-secret.test', NULL);
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at, sent_at)
  VALUES (pg_temp.y('ref1'), 'reminder_1', 'email', 'sent', now() - interval '2 days', now() - interval '2 days'),
         (pg_temp.y('part'), 'reminder_1', 'email', 'sent', now() - interval '1 day', now() - interval '1 day'),
         (pg_temp.y('pay1'), 'reminder_1', 'email', 'sent', now() - interval '2 days', now() - interval '2 days'),
         (pg_temp.y('late'), 'reminder_1', 'email', 'sent', now() - interval '8 days', now() - interval '8 days'),
         (pg_temp.y('stopme'), 'reminder_1', 'email', 'sent', now() - interval '4 hours', now() - interval '4 hours'),
         (pg_temp.y('stopme'), 'reminder_2', 'email', 'scheduled', now() + interval '20 hours', NULL),
         (pg_temp.y('stopme'), 'host_message', 'email', 'scheduled', now() + interval '1 hour', NULL),
         (pg_temp.y('keep'), 'reminder_1', 'email', 'scheduled', now() + interval '30 minutes', NULL),
         (pg_temp.y('keep'), 'reminder_2', 'email', 'scheduled', now() + interval '23 hours', NULL),
         (pg_temp.y('bee'), 'reminder_1', 'email', 'scheduled', now() + interval '30 minutes', NULL);
END
$yfix$;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

-- H3-A rank matrix ------------------------------------------------------------------------------
DO $ya$
DECLARE
  r record;
  v_fn text;
  v_reads text[];
  v_stop text;
  v_got text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('acct', true, true), ('own', true, true), ('adm', true, true), ('em', true, true),
      ('fin', true, false), ('mm', true, false),
      ('scan', false, false), ('gone', false, false), ('pend', false, false), ('venue', false, false),
      ('other', false, false), (NULL, false, false)) t(tag, can_read, can_stop) LOOP
    PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.y(r.tag)::text, ''), true);
    PERFORM set_config('request.jwt.claims', CASE WHEN r.tag IS NULL THEN '{"role":"anon"}'
      ELSE json_build_object('sub', pg_temp.y(r.tag), 'role', 'authenticated')::text END, true);
    EXECUTE CASE WHEN r.tag IS NULL THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
    v_reads := ARRAY[
      format('SELECT public.biz_unfinished_checkout_summary(%L)', pg_temp.y('e1')),
      format('SELECT public.biz_unfinished_checkouts_list(%L)', pg_temp.y('e1')),
      format('SELECT public.biz_unfinished_checkouts_list(%L, NULL)', pg_temp.y('e1')),
      format('SELECT public.biz_event_recovered_order_ids(%L)', pg_temp.y('e1'))];
    FOREACH v_fn IN ARRAY v_reads LOOP
      v_got := pg_temp.ystate(v_fn);
      PERFORM pg_temp.ok(CASE WHEN r.can_read THEN v_got = '00000'
                              WHEN r.tag IS NULL THEN v_got = '42501'
                              ELSE v_got = '42501' END,
        format('H3-A %s %s %s (got %s)', COALESCE(r.tag, 'signed-out'),
               CASE WHEN r.can_read THEN 'reads' ELSE 'refused' END, split_part(v_fn, '(', 1), v_got));
    END LOOP;
    -- Stop on a person that does not exist under this event answers P0002 for a permitted rank,
    -- so the gate is judged by 42501 versus not-42501 (no row is changed here).
    v_stop := format('SELECT public.biz_unfinished_checkout_stop(%L, %L)', pg_temp.y('e1'), gen_random_uuid());
    v_got := pg_temp.ystate(v_stop);
    PERFORM pg_temp.ok(CASE WHEN r.can_stop THEN v_got = 'P0002' ELSE v_got = '42501' END,
      format('H3-A %s %s stop (got %s)', COALESCE(r.tag, 'signed-out'),
             CASE WHEN r.can_stop THEN 'may' ELSE 'may not' END, v_got));
    EXECUTE 'RESET ROLE';
  END LOOP;
END
$ya$;

-- H3-B planted contact, search -----------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.y('acct'));
SET LOCAL ROLE authenticated;
DO $yb$
DECLARE l jsonb; s jsonb; nora jsonb; q jsonb; v_t text;
BEGIN
  l := public.biz_unfinished_checkouts_list(pg_temp.y('e1'));
  s := public.biz_unfinished_checkout_summary(pg_temp.y('e1'));
  SELECT x INTO nora FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.y('nora')::text;
  PERFORM pg_temp.ok(nora->>'name' = 'nora.decoy@y4928-name.test 0803',
    'H3-B the planted name is shown as the buyer typed it (it is the name field, not the contact)');
  v_t := lower(l::text || s::text);
  PERFORM pg_temp.ok(v_t !~ 'y4928-secret' AND v_t !~ '2348039990001' AND v_t !~ '8039990001',
    'H3-B no real email or phone of any person in the list or summary');
  PERFORM pg_temp.ok(nora->'reachableBy' = '["email","sms"]'::jsonb,
    'H3-B reachableBy is method names only');
  -- The Name search cannot be used as an email/phone oracle.
  FOREACH v_t IN ARRAY ARRAY['nora.real', 'y4928-secret', '8039990001', '+234', 'pay1@', 'secret.test'] LOOP
    q := public.biz_unfinished_checkouts_list(pg_temp.y('e1'), NULL, v_t);
    PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 0,
      format('H3-B searching %L (a hidden contact fragment) matches nobody', v_t));
  END LOOP;
  q := public.biz_unfinished_checkouts_list(pg_temp.y('e1'), NULL, '@y4928');
  PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 1 AND q->'rows'->0->>'id' = pg_temp.y('nora')::text,
    'H3-B the search matches only the typed name');
  q := public.biz_unfinished_checkouts_list(pg_temp.y('e1'), NULL, '%');
  PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 1 AND q->'rows'->0->>'id' = pg_temp.y('pct')::text,
    'H3-B a % in the search is literal (only the name holding % matches)');
  q := public.biz_unfinished_checkouts_list(pg_temp.y('e1'), NULL, '_');
  PERFORM pg_temp.ok(jsonb_array_length(q->'rows') = 1 AND q->'rows'->0->>'id' = pg_temp.y('pct')::text,
    'H3-B an _ in the search is literal');
  PERFORM pg_temp.ok(pg_temp.ystate(format('SELECT public.biz_unfinished_checkouts_list(%L, NULL, %L)',
    pg_temp.y('e1'), repeat('a', 81))) = '22023', 'H3-B an over-long search is refused');
  PERFORM pg_temp.ok(pg_temp.ystate(format('SELECT public.biz_unfinished_checkouts_list(%L, %L)',
    pg_temp.y('e1'), pg_temp.y('bee'))) = '22023', 'H3-B another event''s person id as a cursor is refused');
  -- H3-E summary equals the list
  PERFORM pg_temp.ok((s->>'waiting')::int = jsonb_array_length(l->'rows') AND (s->>'waiting')::int = 9,
    'H3-E the waiting count (9) equals the list length');
  PERFORM pg_temp.ok((s->>'reminded')::int = 5, 'H3-E reminded counts people with a sent reminder (5)');
END
$yb$;
RESET ROLE;

-- H3-C / H3-F paying while the page is open, refunds, the D9 window ------------------------------
SELECT pg_temp.ypay('o_pay1', 'e1', 'PAY1@y4928-secret.test');
SELECT pg_temp.ypay('o_ref1', 'e1', 'ref1@y4928-secret.test');
SELECT pg_temp.ypay('o_part', 'e1', 'part@y4928-secret.test');
SELECT pg_temp.ypay('o_late', 'e1', 'late@y4928-secret.test');
SELECT pg_temp.ypay('o_early', 'e1', 'early@y4928-secret.test');
UPDATE public.orders SET payment_status = 'refunded' WHERE id = pg_temp.y('o_ref1');
UPDATE public.orders SET payment_status = 'partial_refund' WHERE id = pg_temp.y('o_part');
SELECT pg_temp.as_user(pg_temp.y('mm'));
SET LOCAL ROLE authenticated;
DO $yc$
DECLARE l jsonb; s jsonb; ids uuid[]; v_tag text;
BEGIN
  l := public.biz_unfinished_checkouts_list(pg_temp.y('e1'));
  s := public.biz_unfinished_checkout_summary(pg_temp.y('e1'));
  FOREACH v_tag IN ARRAY ARRAY['pay1','ref1','part','late','early'] LOOP
    PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(l->'rows') x WHERE x->>'id' = pg_temp.y(v_tag)::text),
      'H3-C ' || v_tag || ' paid: not listed on the next refresh');
  END LOOP;
  PERFORM pg_temp.ok((s->>'waiting')::int = 4 AND jsonb_array_length(l->'rows') = 4,
    'H3-C the count and the list both drop to 4 (a refund does not bring anyone back)');
  ids := public.biz_event_recovered_order_ids(pg_temp.y('e1'));
  PERFORM pg_temp.ok(ids @> ARRAY[pg_temp.y('o_pay1'), pg_temp.y('o_ref1'), pg_temp.y('o_part')]
                     AND cardinality(ids) = 3,
    'H3-F paid 1-2 days after a sent reminder: After reminder (refunded later keeps it, Q5)');
  PERFORM pg_temp.ok(NOT (ids @> ARRAY[pg_temp.y('o_late')]), 'H3-F paid 8 days after the reminder: no After reminder');
  PERFORM pg_temp.ok(NOT (ids @> ARRAY[pg_temp.y('o_early')]), 'H3-F paid before any reminder: no After reminder');
  PERFORM pg_temp.ok((s->>'paidAfterReminder')::int = 3 AND (s->>'recoveredMinor')::int = 15000,
    'H3-F the top card counts the three recovered orders');
END
$yc$;
RESET ROLE;

-- H3-D Stop reminders -----------------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.y('other'));
SET LOCAL ROLE authenticated;
DO $yd0$
BEGIN
  PERFORM pg_temp.ok(pg_temp.ystate(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
    pg_temp.y('eb'), pg_temp.y('stopme'))) = 'P0002', 'H3-D another brand cannot stop our person through its own event');
  PERFORM pg_temp.ok(pg_temp.ystate(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
    pg_temp.y('e1'), pg_temp.y('stopme'))) = '42501', 'H3-D another brand cannot stop our person through our event');
END
$yd0$;
RESET ROLE;
SELECT pg_temp.as_user(pg_temp.y('em'));
SET LOCAL ROLE authenticated;
DO $yd$
DECLARE a jsonb; b jsonb; v_at timestamptz;
BEGIN
  PERFORM pg_temp.ok(pg_temp.ystate(format('SELECT public.biz_unfinished_checkout_stop(%L, %L)',
    pg_temp.y('e1'), pg_temp.y('bee'))) = 'P0002', 'H3-D our event with the other brand''s person id: not found');
  a := public.biz_unfinished_checkout_stop(pg_temp.y('e1'), pg_temp.y('stopme'));
  PERFORM pg_temp.ok(a->>'status' = 'stopped' AND a->'nextReminder' = 'null'::jsonb, 'H3-D the answer is the stopped row');
  EXECUTE 'RESET ROLE';
  SELECT reminders_stopped_at INTO v_at FROM public.unfinished_checkouts WHERE id = pg_temp.y('stopme');
  EXECUTE 'SET LOCAL ROLE authenticated';
  b := public.biz_unfinished_checkout_stop(pg_temp.y('e1'), pg_temp.y('stopme'));
  PERFORM pg_temp.ok(a = b, 'H3-D a second Stop answers the same row (idempotent)');
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ok((SELECT reminders_stopped_at FROM public.unfinished_checkouts WHERE id = pg_temp.y('stopme')) = v_at,
    'H3-D a second Stop does not move reminders_stopped_at');
  PERFORM pg_temp.ok((SELECT jsonb_object_agg(kind, state) FROM public.unfinished_checkout_messages
                       WHERE unfinished_id = pg_temp.y('stopme'))
                     = '{"reminder_1":"sent","reminder_2":"cancelled","host_message":"scheduled"}'::jsonb,
    'H3-D only the scheduled automatic reminder is cancelled (sent and host message untouched)');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages
                       WHERE unfinished_id IN (pg_temp.y('keep'), pg_temp.y('bee')) AND state = 'scheduled') = 3,
    'H3-D nobody else''s reminders are touched');
  PERFORM pg_temp.ok((SELECT reminders_stopped_by FROM public.unfinished_checkouts WHERE id = pg_temp.y('stopme')) = pg_temp.y('em'),
    'H3-D stopped_by is the event manager');
END
$yd$;
RESET ROLE;

-- H3-E flag off -----------------------------------------------------------------------------------
UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
SELECT pg_temp.as_user(pg_temp.y('acct'));
SET LOCAL ROLE authenticated;
DO $ye$
DECLARE s jsonb; l jsonb;
BEGIN
  s := public.biz_unfinished_checkout_summary(pg_temp.y('e1'));
  l := public.biz_unfinished_checkouts_list(pg_temp.y('e1'));
  PERFORM pg_temp.ok((s->>'waiting')::int = 0 AND (s->>'flagOn')::boolean = false
                     AND jsonb_array_length(l->'rows') = 0, 'H3-E flag off: nothing counted or listed');
END
$ye$;
RESET ROLE;

ROLLBACK;
