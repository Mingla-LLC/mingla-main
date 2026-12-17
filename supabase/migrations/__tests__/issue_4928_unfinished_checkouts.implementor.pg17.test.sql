-- MINGLA-INVARIANT: I-4928-HOST-NO-CONTACT | issue #4928 | No function executable by `authenticated` returns email or phone from unfinished_checkouts (every such function must be on this suite's host allowlist, and is called as a brand member here or in the #4928 reminders suite); the unfinished tables have no anon or authenticated grants; and no host path returns contact for a checkout session that never became an order (the brand-team read of ticket_checkout_sessions is limited to sessions with an order, while paid orders stay readable).
-- MINGLA-INVARIANT: I-4928-PAID-LEAVES-UNFINISHED | issue #4928 | A confirmed paid order closes every live or unfinished record for that person and event (matched by session, account, email or phone) and cancels its scheduled messages, in the same transaction as the order write; the trigger never raises into the order.
-- MINGLA-INVARIANT: I-4928-SWEEP-ROW-ISOLATION | issue #4928 | Each sweep row ends with SET CONSTRAINTS ALL IMMEDIATE inside its own exception block; a failing row gets last_error and never rolls back the run.
-- MINGLA-INVARIANT: I-4928-NO-DEFAULT-PERSON | issue #4928 | No literal person address in any unfinished_checkout* function.
-- MINGLA-INVARIANT: I-4928-MAX-TWO-REMINDERS | issue #4928 | At most 2 automatic reminders per record; uniqueness is on (unfinished_id, kind, campaign_group_id).
-- issue #4928 S1 — unfinished checkouts (20290131004928_issue_4928_unfinished_checkouts.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
--   B-01  objects exist; flag OFF; every function SECURITY DEFINER, pinned search_path, service
--         role only; the sweep cron is scheduled; no literal person address (NO-DEFAULT-PERSON)
--   H-1   HOST-NO-CONTACT: no authenticated-executable function references the unfinished
--         tables outside the host allowlist (S2 settings pair, S3 host functions, S4 quote; each
--         is called and its keys checked in the reminders suite G-1, the host suite HS-2 or the
--         message suite M-2)
--   H-2   a brand member's direct SELECT on every unfinished table is 42501; anon too
--   H-3   checkout-session read path: a brand member reads no row (no contact) for an expired
--         unpaid session, and still reads the paid session and its order (Orders unchanged)
--   K-1   flag OFF: the save answers the same and writes nothing (SC-G2)
--   A-1   first saved field starts the record with the cart, step=details (SC-A1)
--   A-2   a half-typed email / invalid phone is never stored (SC-A2)
--   A-3   a save with no field yet creates no row (SC-A3)
--   A-6   a second attempt with the same email updates the same record; the partial record of the
--         second attempt is folded in (SC-A6); adStart.fire only on the first valid email
--   K-2   free cart, private ticket link, bot, draft event, RSVP event and a signed-in brand
--         member: zero rows and the same answer as a real save (SC-K1, I-4928-SAVE-UNIFORM)
--   B-2   link_session moves the record to payment; the paid order closes it, cancels its
--         scheduled reminders, not recovered without a sent message (SC-B2)
--   B-2b  a payer with a different email but the same phone is still matched
--   B-3   the buyer pays, then re-enters checkout: same key changes nothing; a new attempt is
--         closed/already_bought with no contact kept, and the answer is identical (SC-B3)
--   I-1   paid 2 days after a sent message -> recovered with the order total; 8 days -> not
--   S-1   sweep: 31 quiet minutes -> unfinished and two reminders booked; 10 minutes -> open;
--         a test person -> closed/test; flag off -> marked but not booked (SC-B1)
--   S-2   row isolation: one row failing a deferred constraint gets last_error, the others are
--         processed, and the run commits
--   S-3   backup paid match for an order the trigger missed
--   R-1   retention: unpaid 91 days -> deleted; paid 91 days -> scrubbed, recovered total kept
--   L-1   the per-IP save bucket allows 120 saves in 10 minutes, then refuses
--   T-1   resume: a valid token returns the saved details once marked; expired / paid / unknown
--         return expired
--   M-1   at most one reminder_1 and one reminder_2 per record
--   U-1   (rework P2-1) the same save sequence gives byte-identical answers, adStart included,
--         for a fresh person, a person with a live record (merged), one who already bought and a
--         test person; adStart.fire reads only this attempt's own history
--   X-1   (rework P3-1) test checkouts are never saved: no row, and a row an earlier save of the
--         attempt made is removed once the attempt is known to be a test
--
-- Fails on revert: without the migration every block fails (the tables and functions do not
-- exist), and H-3 fails because the brand member reads the expired session's contact.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('i4928:' || p_tag)::uuid $$;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
END $$;

-- A save as the edge function sends it.
CREATE FUNCTION pg_temp.save(p_event text, p_key text, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.unfinished_checkout_save(jsonb_build_object(
    'event_id', pg_temp.u(p_event), 'unfinished_key', pg_temp.u(p_key),
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt'), 'qty', 2))),
    'cart_total_minor', 5000, 'currency', 'USD', 'step', 'details', 'surface', 'web') || p_extra)
$$;

CREATE FUNCTION pg_temp.rows_for(p_event text) RETURNS integer LANGUAGE sql AS
$$ SELECT count(*)::integer FROM public.unfinished_checkouts WHERE event_id = pg_temp.u(p_event) $$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner','scan','buyer','payer','other'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'i4928-' || v_tag || '@i4928-guest.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'i4928-' || v_tag || '@i4928-guest.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Issue 4928 Lantern', 'i4928-brand', 'USD'),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'Issue 4928 Other', 'i4928-brand-b', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'brand_owner', now()),
         (pg_temp.u('brand'), pg_temp.u('scan'), 'scanner', now()),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'UC one', 'i4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('e2'), pg_temp.u('brand'), 'UC two', 'i4928-e2', 'event', 'live', 'public', 'UTC', 'USD'),
         (pg_temp.u('e3'), pg_temp.u('brand'), 'UC three', 'i4928-e3', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('edraft'), pg_temp.u('brand'), 'UC draft', 'i4928-ed', 'event', 'draft', 'public', 'UTC', 'USD'),
         (pg_temp.u('ersvp'), pg_temp.u('brand'), 'UC rsvp', 'i4928-er', 'rsvp', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','e2','e3','edraft','ersvp']) t;
  -- A paid session with its order, and an expired unpaid one, on e3 (H-3).
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_h'), pg_temp.u('e3'), pg_temp.u('payer'), 'Pat Payer', 'i4928-payer@i4928-guest.com',
          '+12025550100', 5000, 'USD', 'online_card', 'paid', 'online_checkout', false, now());
  INSERT INTO public.ticket_checkout_sessions(id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164,
    idempotency_key, expires_at, status, total_cents, currency, buyer_user_id, order_id)
  VALUES (pg_temp.u('s_paid'), pg_temp.u('e3'), pg_temp.u('brand'), 'Pat Payer', 'i4928-payer@i4928-guest.com',
          '+12025550100', 'i4928-s-paid', now() + interval '1 hour', 'paid_completed', 5000, 'USD',
          pg_temp.u('payer'), pg_temp.u('o_h')),
         (pg_temp.u('s_exp'), pg_temp.u('e3'), pg_temp.u('brand'), 'Una Unpaid', 'i4928-unpaid@i4928-guest.com',
          '+12025550101', 'i4928-s-exp', now() - interval '1 hour', 'expired', 5000, 'USD', NULL, NULL),
         (pg_temp.u('s_live'), pg_temp.u('e1'), pg_temp.u('brand'), 'Bo Buyer', 'i4928-buyer@i4928-guest.com',
          '+12025550102', 'i4928-s-live', now() + interval '1 hour', 'requires_payment', 5000, 'USD',
          pg_temp.u('buyer'), NULL);
  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-- B-01 -----------------------------------------------------------------------------------------
DO $b01$
DECLARE r record;
BEGIN
  PERFORM pg_temp.ok(to_regclass('public.unfinished_checkouts') IS NOT NULL
    AND to_regclass('public.unfinished_checkout_messages') IS NOT NULL
    AND to_regclass('public.brand_checkout_reminder_settings') IS NOT NULL
    AND to_regclass('public.event_checkout_reminder_settings') IS NOT NULL
    AND to_regclass('public.unfinished_checkout_attempts') IS NOT NULL, 'B-01 the five tables exist');
  PERFORM pg_temp.ok((SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'checkout_recovery') = false,
    'B-01 checkout_recovery flag exists and is OFF');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'unfinished-checkouts-sweep'
    AND schedule = '*/5 * * * *'), 'B-01 sweep cron every 5 minutes');
  FOR r IN SELECT p.oid, p.proname, p.prosecdef, p.proconfig, p.prosrc FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'unfinished_checkout%' LOOP
    PERFORM pg_temp.ok(r.prosecdef AND r.proconfig::text LIKE '%search_path=public, pg_temp%',
      'B-01 ' || r.proname || ' is SECURITY DEFINER with a pinned search_path');
    PERFORM pg_temp.ok(has_function_privilege('service_role', r.oid, 'EXECUTE') OR r.proname = 'unfinished_checkout_on_paid',
      'B-01 ' || r.proname || ' is executable by the service role');
    PERFORM pg_temp.ok(NOT has_function_privilege('anon', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', r.oid, 'EXECUTE'),
      'B-01 ' || r.proname || ' is not executable by anon or authenticated');
    -- I-4928-NO-DEFAULT-PERSON
    PERFORM pg_temp.ok(r.prosrc !~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}',
      'B-01 ' || r.proname || ' holds no literal person address');
  END LOOP;
END
$b01$;

-- H-1 / H-2 / H-3 (I-4928-HOST-NO-CONTACT) ------------------------------------------------------
DO $h1$
DECLARE
  -- S2: the Checkout reminders settings pair. They read and write only the two settings tables
  -- (and cancel booked reminders when turned off); each is called as a brand member, and its
  -- answer checked for contact, in issue_4928_unfinished_reminders.implementor.pg17.test.sql (G-1).
  -- S3: the host's Unfinished tile, page, person sheet and Orders' "After reminder". Each one is
  -- called as a brand member, its exact key list asserted and its answer checked for every
  -- seeded email and phone in issue_4928_unfinished_host.implementor.pg17.test.sql (HS-2).
  v_allow text[] := ARRAY['biz_checkout_reminder_settings_get', 'biz_checkout_reminder_settings_set',
                          'biz_unfinished_checkout_summary', 'biz_unfinished_checkouts_list',
                          'biz_unfinished_checkout_stop', 'biz_event_recovered_order_ids',
                          -- S4: the Message composer's counts-only quote. Called as each rank, its
                          -- exact key list asserted and its answer checked for every seeded email
                          -- and phone in issue_4928_unfinished_message.implementor.pg17.test.sql (M-2).
                          'biz_marketing_unfinished_quote_v1',
                          -- S6: Admin's Checkout recovery page, staff only (is_admin_user). Each is
                          -- called as staff and as non-staff, and its answer checked for every seeded
                          -- email and phone, in issue_4928_unfinished_admin.implementor.pg17.test.sql (AD-1, AD-7).
                          'admin_unfinished_checkouts_summary', 'admin_unfinished_checkouts_people']::text[];
  v_bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prosrc ~* 'unfinished_checkout'
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
     AND NOT (p.proname = ANY (v_allow));
  PERFORM pg_temp.ok(v_bad IS NULL,
    'H-1 no authenticated-executable function reads the unfinished tables outside the host allowlist (' || COALESCE(v_bad, 'none') || ')');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND table_name IN ('unfinished_checkouts','unfinished_checkout_messages',
                          'brand_checkout_reminder_settings','event_checkout_reminder_settings',
                          'unfinished_checkout_attempts')
       AND grantee IN ('anon','authenticated','PUBLIC')), 'H-1 no anon/authenticated grants on the unfinished tables');
END
$h1$;

SELECT pg_temp.as_user(pg_temp.u('owner'));
SET LOCAL ROLE authenticated;
DO $h2$
DECLARE t text; v_denied boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['unfinished_checkouts','unfinished_checkout_messages',
                           'brand_checkout_reminder_settings','event_checkout_reminder_settings',
                           'unfinished_checkout_attempts'] LOOP
    v_denied := false;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', t);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
    END;
    PERFORM pg_temp.ok(v_denied, 'H-2 brand owner direct SELECT on ' || t || ' is 42501');
  END LOOP;
  -- H-3: the checkout-session read path.
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s_exp')),
    'H-3 brand owner reads no row (no contact) for an expired unpaid checkout session');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s_live')),
    'H-3 brand owner reads no row for an in-progress unpaid session');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions
                                  WHERE buyer_email = 'i4928-unpaid@i4928-guest.com' OR buyer_phone_e164 = '+12025550101'),
    'H-3 no filter on contact finds the unpaid session either');
  PERFORM pg_temp.ok((SELECT buyer_email FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s_paid'))
                       = 'i4928-payer@i4928-guest.com',
    'H-3 the paid session (with its order) stays readable to the brand team');
  PERFORM pg_temp.ok((SELECT buyer_email FROM public.orders WHERE id = pg_temp.u('o_h')) = 'i4928-payer@i4928-guest.com',
    'H-3 Orders still shows the paid buyer to the brand team');
END
$h2$;
RESET ROLE;

SELECT pg_temp.as_user(NULL);
SET LOCAL ROLE anon;
DO $h2anon$
DECLARE v_denied boolean := false;
BEGIN
  BEGIN
    PERFORM count(*) FROM public.unfinished_checkouts;
  EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
  END;
  PERFORM pg_temp.ok(v_denied, 'H-2 anon direct SELECT on unfinished_checkouts is 42501');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ticket_checkout_sessions), 'H-3 anon reads no checkout session');
END
$h2anon$;
RESET ROLE;
SELECT pg_temp.as_user(NULL);

-- K-1 flag off ---------------------------------------------------------------------------------
SET LOCAL ROLE service_role;
DO $k1$
DECLARE a jsonb;
BEGIN
  a := pg_temp.save('e1', 'k-off', '{"email":"i4928-off@i4928-guest.com","name":"Off Person"}');
  PERFORM pg_temp.ok(a = jsonb_build_object('saved', true, 'id', md5('unfinished_checkout:' || pg_temp.u('e1') || ':' || pg_temp.u('k-off'))::uuid,
    'resumeHint', false, 'adStart', jsonb_build_object('fire', false)), 'K-1 flag off: the uniform answer');
  PERFORM pg_temp.ok(pg_temp.rows_for('e1') = 0, 'K-1 flag off: nothing written');
END
$k1$;
RESET ROLE;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

-- A-1 .. A-6, K-2 --------------------------------------------------------------------------------
SET LOCAL ROLE service_role;
DO $a$
DECLARE a jsonb; b jsonb; u public.unfinished_checkouts%ROWTYPE; v_uniform jsonb;
BEGIN
  -- A-3: no field yet.
  a := pg_temp.save('e1', 'k1', '{}');
  PERFORM pg_temp.ok(pg_temp.rows_for('e1') = 0, 'A-3 choosing tickets alone creates no row');
  v_uniform := a - 'id';
  -- A-1: the first saved field starts the record with the cart.
  a := pg_temp.save('e1', 'k1', '{"name":"Ada Lovelace"}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e1');
  PERFORM pg_temp.ok(pg_temp.rows_for('e1') = 1 AND u.name = 'Ada Lovelace' AND u.step = 'details'
    AND u.surface = 'web' AND u.cart_total_minor = 5000 AND u.cart->'lines'->0->>'qty' = '2'
    AND u.status = 'open' AND u.email IS NULL AND u.brand_id = pg_temp.u('brand'),
    'A-1 first saved field starts the record with the cart, step=details');
  PERFORM pg_temp.ok(u.id = (a->>'id')::uuid AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(a) k)
    = ARRAY['adStart','id','resumeHint','saved'], 'A-1 the answer carries only saved/id/resumeHint/adStart');
  -- A-2: half-typed email and invalid phone are never stored.
  a := pg_temp.save('e1', 'k1', '{"email":"tolu@example","phone_e164":"+12"}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e1');
  PERFORM pg_temp.ok(u.email IS NULL AND u.phone_e164 IS NULL AND (a->'adStart'->>'fire')::boolean = false,
    'A-2 a half-typed email and an invalid phone are not stored');
  -- First valid email: fire once.
  a := pg_temp.save('e1', 'k1', '{"email":" Ada@I4928-Guest.COM ","phone_e164":"+12025550199","phone_country":"us"}');
  b := pg_temp.save('e1', 'k1', '{"email":"ada@i4928-guest.com"}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e1');
  PERFORM pg_temp.ok(u.email = 'ada@i4928-guest.com' AND u.phone_e164 = '+12025550199' AND u.phone_country = 'US'
    AND u.contact_saved_at IS NOT NULL, 'A-1 a valid email and phone are stored, normalised');
  PERFORM pg_temp.ok((a->'adStart'->>'fire')::boolean AND NOT (b->'adStart'->>'fire')::boolean,
    'A-6 adStart.fire only on the save that first made the email valid');
  -- A-6: a new tab (new key) with the same email updates the same record.
  a := pg_temp.save('e1', 'k2', '{"name":"Ada L"}');
  PERFORM pg_temp.ok(pg_temp.rows_for('e1') = 2, 'A-6 a name-only second attempt starts its own partial record');
  a := pg_temp.save('e1', 'k2', '{"email":"ada@i4928-guest.com","cart_total_minor":7500}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE event_id = pg_temp.u('e1');
  PERFORM pg_temp.ok(pg_temp.rows_for('e1') = 1 AND u.unfinished_key = pg_temp.u('k1') AND u.cart_total_minor = 7500
    AND u.name = 'Ada L',
    'A-6 the same email folds the second attempt into the one record (updated, not a second row)');
  PERFORM pg_temp.ok((a->'adStart'->>'fire')::boolean,
    'A-6 adStart.fire is this attempt''s own first email, whether or not it merged (P2-1)');
  PERFORM pg_temp.ok((a->>'id')::uuid <> u.id, 'A-6 the merged answer never returns the other attempt''s record id');
  PERFORM pg_temp.ok((a - 'id' - 'adStart') = (v_uniform - 'adStart'),
    'A-6 the merged answer is the uniform answer (adStart is checked across people in U-1)');

  -- K-2: excluded saves write nothing and answer the same.
  a := pg_temp.save('e2', 'kf', '{"email":"k2@i4928-guest.com","cart_total_minor":0}');
  PERFORM pg_temp.ok((a - 'id') = v_uniform, 'K-2 free cart: same answer');
  a := pg_temp.save('e2', 'kl', '{"email":"k2@i4928-guest.com","ticket_link":true}');
  PERFORM pg_temp.ok((a - 'id') = v_uniform, 'K-2 private ticket link: same answer');
  a := pg_temp.save('e2', 'kb', '{"email":"k2@i4928-guest.com","bot":true}');
  PERFORM pg_temp.ok((a - 'id') = v_uniform, 'K-2 bot: same answer');
  a := pg_temp.save('e2', 'km', jsonb_build_object('email', 'i4928-owner@i4928-guest.com', 'buyer_user_id', pg_temp.u('owner')));
  PERFORM pg_temp.ok((a - 'id') = v_uniform, 'K-2 signed-in brand member: same answer');
  a := pg_temp.save('e2', 'ks', jsonb_build_object('email', 'i4928-scan@i4928-guest.com', 'buyer_user_id', pg_temp.u('scan')));
  PERFORM pg_temp.ok(pg_temp.rows_for('e2') = 0, 'K-2 free, link, bot and brand-member (owner and scanner) saves write nothing');
  a := pg_temp.save('edraft', 'kd', '{"email":"k2@i4928-guest.com"}');
  b := pg_temp.save('ersvp', 'kr', '{"email":"k2@i4928-guest.com"}');
  PERFORM pg_temp.ok(pg_temp.rows_for('edraft') = 0 AND pg_temp.rows_for('ersvp') = 0
    AND (a - 'id') = v_uniform AND (b - 'id') = v_uniform, 'K-2 draft and RSVP events: nothing written, same answer');
  -- Malformed input is 22023.
  BEGIN
    PERFORM public.unfinished_checkout_save('{"event_id":"nope"}'::jsonb);
    PERFORM pg_temp.ok(false, 'K-2 malformed input raises');
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM pg_temp.ok(true, 'K-2 malformed input raises 22023');
  END;
END
$a$;
RESET ROLE;
-- The remaining blocks seed orders, triggers and flags, so they run as the owner; every function
-- they call is service-role-only (B-01).

-- B-2 / B-2b / B-3 / I-1 -------------------------------------------------------------------------
DO $b$
DECLARE a jsonb; l jsonb; u public.unfinished_checkouts%ROWTYPE; v_id uuid; v_uniform jsonb;
BEGIN
  v_uniform := pg_temp.save('e2', 'kx', '{}') - 'id';
  -- B-2: Bo saves, continues to payment (link), then pays.
  PERFORM pg_temp.save('e1', 'kbo', jsonb_build_object('name', 'Bo Buyer', 'email', 'i4928-buyer@i4928-guest.com',
    'buyer_user_id', pg_temp.u('buyer')));
  SELECT id INTO v_id FROM public.unfinished_checkouts WHERE email = 'i4928-buyer@i4928-guest.com';
  l := public.unfinished_checkout_link_session(pg_temp.u('kbo'), pg_temp.u('e1'), pg_temp.u('s_live'));
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok((l->>'linked')::boolean AND (l->>'id')::uuid = v_id AND u.step = 'payment'
    AND u.checkout_session_id = pg_temp.u('s_live'), 'B-2 link_session moves the record to payment');
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, due_at)
  VALUES (v_id, 'reminder_1', 'email', now() + interval '1 hour'), (v_id, 'reminder_2', 'email', now() + interval '1 day');
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, checkout_session_id)
  VALUES (pg_temp.u('o_bo'), pg_temp.u('e1'), pg_temp.u('buyer'), 'Bo Buyer', 'i4928-buyer@i4928-guest.com',
          '+12025550102', 5000, 'USD', 'online_card', 'pending', 'online_checkout', false, pg_temp.u('s_live'));
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok(u.status = 'open', 'B-2 a pending order does not close the record');
  UPDATE public.orders SET payment_status = 'paid', confirmed_at = now() WHERE id = pg_temp.u('o_bo');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok(u.status = 'paid' AND u.paid_at IS NOT NULL AND u.order_id = pg_temp.u('o_bo')
    AND NOT u.recovered AND u.recovered_minor IS NULL, 'B-2 the paid order closes the record (not recovered: nothing sent)');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_id AND state <> 'cancelled'),
    'B-2 its scheduled reminders are cancelled in the same transaction');

  -- B-3: the buyer re-enters checkout. Same key: nothing changes.
  a := pg_temp.save('e1', 'kbo', '{"name":"Bo Again"}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok(u.status = 'paid' AND u.name = 'Bo Buyer' AND (a - 'id') = v_uniform,
    'B-3 a save on the paid attempt changes nothing, same answer');
  -- A new attempt: closed/already_bought, no contact kept, never listed.
  a := pg_temp.save('e1', 'kbo2', '{"name":"Bo Buyer","email":"I4928-BUYER@i4928-guest.com"}');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('kbo2');
  PERFORM pg_temp.ok(u.status = 'closed' AND u.close_reason = 'already_bought' AND u.email IS NULL
    AND u.name IS NULL AND NOT u.reminders_on AND (a - 'id' - 'adStart') = (v_uniform - 'adStart')
    AND (a->'adStart'->>'fire')::boolean,
    'B-3 a buyer who already paid and starts again is closed/already_bought, no contact, same answer (fire as any first email)');
  -- B-3 by phone only, from a signed-out tab.
  a := pg_temp.save('e1', 'kbo3', '{"phone_e164":"+12025550102"}');
  PERFORM pg_temp.ok((SELECT close_reason FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('kbo3')) = 'already_bought',
    'B-3 the same buyer by phone is also already_bought');

  -- B-2b: a payer with a different email but the same phone is matched.
  PERFORM pg_temp.save('e2', 'kph', '{"name":"Phil Phone","email":"phil@i4928-guest.com","phone_e164":"+447700900123"}');
  SELECT id INTO v_id FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('kph');
  -- I-1: a reminder was sent 2 days ago -> recovered.
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, sent_at)
  VALUES (v_id, 'reminder_1', 'email', 'sent', now() - interval '2 days');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_ph'), pg_temp.u('e2'), 'Phil Phone', 'philip.other@i4928-guest.com', '+447700900123',
          5000, 'USD', 'online_card', 'paid', 'online_checkout', false, now());
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok(u.status = 'paid' AND u.order_id = pg_temp.u('o_ph'), 'B-2b a different email with the same phone is matched');
  PERFORM pg_temp.ok(u.recovered AND u.recovered_minor = 5000, 'I-1 paid 2 days after a sent reminder: recovered with the order total');

  -- I-1: 8 days after the last sent message -> not recovered.
  PERFORM pg_temp.save('e2', 'kold', '{"name":"Olga Old","email":"olga@i4928-guest.com"}');
  SELECT id INTO v_id FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('kold');
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, sent_at)
  VALUES (v_id, 'reminder_2', 'email', 'sent', now() - interval '8 days');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_old'), pg_temp.u('e2'), 'Olga Old', 'olga@i4928-guest.com', '+12025550111', 5000, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_id;
  PERFORM pg_temp.ok(u.status = 'paid' AND NOT u.recovered, 'I-1 paid 8 days after the last reminder: not recovered');
END
$b$;

-- U-1 / X-1 (rework P2-1, P3-1) ---------------------------------------------------------------
DO $u$
DECLARE
  p record; a jsonb; v_seq text; v_first text := NULL; v_rows integer;
BEGIN
  -- Ada holds a live record on e1 (A-6); Bo already bought on e1 (B-2); Fay is new; Demo is a test.
  FOR p IN SELECT * FROM (VALUES
      ('fresh',  'Fay Fresh',   'fay-fresh@i4928-guest.com'),
      ('merged', 'Ada Lovelace','ada@i4928-guest.com'),
      ('bought', 'Bo Buyer',    'i4928-buyer@i4928-guest.com'),
      ('test',   'Demo Person', 'demo-person@i4928-guest.com')) v(tag, nm, em) LOOP
    v_seq := '';
    -- One attempt: name first, then the email, then the email again.
    a := pg_temp.save('e1', 'u1-' || p.tag, jsonb_build_object('name', p.nm));
    v_seq := v_seq || (a - 'id')::text;
    a := pg_temp.save('e1', 'u1-' || p.tag, jsonb_build_object('name', p.nm, 'email', p.em));
    v_seq := v_seq || (a - 'id')::text;
    a := pg_temp.save('e1', 'u1-' || p.tag, jsonb_build_object('name', p.nm, 'email', p.em));
    v_seq := v_seq || (a - 'id')::text;
    -- A second attempt that starts with the email.
    a := pg_temp.save('e1', 'u2-' || p.tag, jsonb_build_object('name', p.nm, 'email', p.em));
    v_seq := v_seq || (a - 'id')::text;
    IF v_first IS NULL THEN
      v_first := v_seq;
      PERFORM pg_temp.ok(v_seq = '{"saved": true, "adStart": {"fire": false}, "resumeHint": false}'
        || '{"saved": true, "adStart": {"fire": true}, "resumeHint": false}'
        || '{"saved": true, "adStart": {"fire": false}, "resumeHint": false}'
        || '{"saved": true, "adStart": {"fire": true}, "resumeHint": false}',
        'U-1 fresh: fire only on each attempt''s first valid email (' || v_seq || ')');
    ELSE
      PERFORM pg_temp.ok(v_seq = v_first,
        'U-1 ' || p.tag || ': byte-identical answers to a fresh person, adStart included (' || v_seq || ')');
    END IF;
  END LOOP;
  -- X-1: the test person left no row.
  SELECT count(*) INTO v_rows FROM public.unfinished_checkouts
   WHERE unfinished_key IN (pg_temp.u('u1-test'), pg_temp.u('u2-test')) OR email = 'demo-person@i4928-guest.com';
  PERFORM pg_temp.ok(v_rows = 0, 'X-1 a test checkout stores no row');
  -- X-1: an attempt that turns out to be a test loses the row its earlier save made.
  PERFORM pg_temp.save('e1', 'x1', '{"name":"Rae Real"}');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('x1')),
    'X-1 setup: a real name starts a record');
  a := pg_temp.save('e1', 'x1', '{"name":"Rae Test","email":"rae@i4928-guest.com"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('x1'))
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE email = 'rae@i4928-guest.com'),
    'X-1 once the attempt is a test its record is removed and the email is not kept');
  -- The attempts ledger holds no personal data.
  PERFORM pg_temp.ok((SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'unfinished_checkout_attempts')
     = ARRAY['created_at','email_seen_at','event_id','unfinished_key'],
    'U-1 unfinished_checkout_attempts holds only the event, the attempt key and timestamps');
END
$u$;

-- S-1 / S-2 / S-3 / M-1 -------------------------------------------------------------------------
DO $s$
DECLARE a jsonb; u public.unfinished_checkouts%ROWTYPE; v_old uuid; v_new uuid; v_test uuid; v_bad uuid;
  v_miss uuid; v_noflag uuid;
BEGIN
  PERFORM pg_temp.save('e3', 'ks1', '{"name":"Sam Sweep","email":"sam@i4928-guest.com"}');
  PERFORM pg_temp.save('e3', 'ks2', '{"name":"Nia New","email":"nia@i4928-guest.com"}');
  a := pg_temp.save('e3', 'ks3', '{"name":"Test Person","email":"tester@i4928-guest.com"}');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks3')),
    'S-1 a test person is never saved (P3-1)');
  -- The sweep still closes a test row written before that rule (defence in depth).
  PERFORM pg_temp.save('e3', 'ks3', '{"name":"Rae Real","email":"rae-legacy@i4928-guest.com"}');
  UPDATE public.unfinished_checkouts SET is_test = true WHERE unfinished_key = pg_temp.u('ks3');
  PERFORM pg_temp.save('e3', 'ks4', '{"name":"Bad Row","email":"bad@i4928-guest.com"}');
  PERFORM pg_temp.save('e3', 'ks5', '{"name":"Mo Missed","email":"mo@i4928-guest.com"}');
  SELECT id INTO v_old FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks1');
  SELECT id INTO v_new FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks2');
  SELECT id INTO v_test FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks3');
  SELECT id INTO v_bad FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks4');
  SELECT id INTO v_miss FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks5');
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '31 minutes' WHERE id IN (v_old, v_test, v_bad);
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '10 minutes' WHERE id = v_new;
  -- S-3: Mo paid but the trigger never saw it (order written with triggers off).
  UPDATE public.unfinished_checkouts SET status = 'unfinished', unfinished_at = now() - interval '2 hours',
         last_activity_at = now() - interval '3 hours' WHERE id = v_miss;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency,
    payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_mo'), pg_temp.u('e3'), 'Mo Missed', 'mo@i4928-guest.com', '+12025550120', 5000, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM set_config('session_replication_role', 'origin', true);
  -- S-2: one row fails a deferred constraint when its sub-block ends.
  EXECUTE format($t$CREATE FUNCTION pg_temp.i4928_fail() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN IF NEW.id = %L::uuid THEN RAISE EXCEPTION 'i4928 deferred check' USING ERRCODE = '23514'; END IF; RETURN NEW; END $f$$t$, v_bad);
  EXECUTE 'CREATE CONSTRAINT TRIGGER i4928_fail AFTER UPDATE ON public.unfinished_checkouts DEFERRABLE INITIALLY DEFERRED
           FOR EACH ROW WHEN (NEW.status = ''unfinished'') EXECUTE FUNCTION pg_temp.i4928_fail()';

  a := public.unfinished_checkouts_sweep();
  EXECUTE 'DROP TRIGGER i4928_fail ON public.unfinished_checkouts';

  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_old;
  PERFORM pg_temp.ok(u.status = 'unfinished' AND u.unfinished_at IS NOT NULL, 'S-1 31 quiet minutes -> unfinished');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = v_old AND state = 'scheduled'
      AND ((kind = 'reminder_1' AND due_at BETWEEN u.unfinished_at + interval '59 minutes' AND u.unfinished_at + interval '61 minutes')
        OR (kind = 'reminder_2' AND due_at BETWEEN u.unfinished_at + interval '1439 minutes' AND u.unfinished_at + interval '1441 minutes'))) = 2,
    'S-1 reminders booked at +1 h and +24 h (defaults)');
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v_new) = 'open', 'S-1 10 quiet minutes stays open');
  PERFORM pg_temp.ok((SELECT status || '/' || close_reason FROM public.unfinished_checkouts WHERE id = v_test) = 'closed/test'
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_test),
    'S-1 a test record is closed/test and never reminded');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = v_bad;
  PERFORM pg_temp.ok(u.status = 'open' AND u.last_error LIKE '23514:%' AND (a->>'failed')::int = 1,
    'S-2 the failing row is rolled back alone and carries last_error');
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v_miss) = 'paid'
    AND (SELECT order_id FROM public.unfinished_checkouts WHERE id = v_miss) = pg_temp.u('o_mo'),
    'S-3 the backup match closes a record whose paid order the trigger missed');

  -- M-1: booking again never makes a third reminder.
  UPDATE public.unfinished_checkouts SET status = 'open', last_activity_at = now() - interval '40 minutes' WHERE id = v_old;
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = v_old) = 2,
    'M-1 at most one reminder_1 and one reminder_2 per record');
  BEGIN
    INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind) VALUES (v_old, 'reminder_1');
    PERFORM pg_temp.ok(false, 'M-1 a third reminder insert is refused');
  EXCEPTION WHEN unique_violation THEN
    PERFORM pg_temp.ok(true, 'M-1 a duplicate reminder insert is a unique violation');
  END;

  -- S-1: flag off -> marked unfinished, never booked.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '31 minutes' WHERE id = v_new;
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v_new) = 'unfinished'
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_new),
    'S-1 flag off: marked unfinished, no reminder booked');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  -- Brand turned reminders off: not booked.
  INSERT INTO public.brand_checkout_reminder_settings(brand_id, enabled) VALUES (pg_temp.u('brand'), false);
  PERFORM pg_temp.save('e3', 'ks6', '{"name":"Off Brand","email":"offbrand@i4928-guest.com"}');
  SELECT id INTO v_noflag FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks6');
  UPDATE public.unfinished_checkouts SET last_activity_at = now() - interval '31 minutes' WHERE id = v_noflag;
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = v_noflag) = 'unfinished'
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = v_noflag),
    'S-1 brand reminders off: no reminder booked');
END
$s$;

-- R-1 retention, L-1 limiter, T-1 resume --------------------------------------------------------
DO $r$
DECLARE v_unpaid uuid; v_paid uuid; v_tok text := repeat('ab', 24); r jsonb; i integer; v_ok boolean;
BEGIN
  SELECT id INTO v_unpaid FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('ks6');
  SELECT id INTO v_paid FROM public.unfinished_checkouts WHERE unfinished_key = pg_temp.u('kph');
  -- T-1 first (before retention removes the record).
  UPDATE public.unfinished_checkouts SET resume_token_hash = encode(sha256(convert_to(v_tok, 'UTF8')), 'hex'),
         resume_expires_at = now() + interval '1 day' WHERE id = v_unpaid;
  r := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok(NOT (r->>'expired')::boolean AND r->>'email' = 'offbrand@i4928-guest.com'
    AND (r->>'eventId')::uuid = pg_temp.u('e3') AND r->'cart'->'lines' IS NOT NULL
    AND (SELECT came_back_at FROM public.unfinished_checkouts WHERE id = v_unpaid) IS NOT NULL,
    'T-1 a valid token returns the saved cart and details and marks came_back_at');
  r := public.unfinished_checkout_resume(repeat('cd', 24));
  PERFORM pg_temp.ok((r->>'expired')::boolean AND r->'eventId' = 'null'::jsonb AND r->>'email' IS NULL,
    'T-1 an unknown token is expired with no details');
  UPDATE public.unfinished_checkouts SET resume_expires_at = now() - interval '1 minute' WHERE id = v_unpaid;
  r := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok((r->>'expired')::boolean AND r->>'email' IS NULL, 'T-1 an expired token returns no details');

  -- R-1
  UPDATE public.unfinished_checkouts SET unfinished_at = now() - interval '91 days' WHERE id IN (v_unpaid, v_paid);
  PERFORM public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE id = v_unpaid),
    'R-1 an unpaid record is deleted 90 days after the person left');
  PERFORM pg_temp.ok((SELECT scrubbed_at IS NOT NULL AND email IS NULL AND name IS NULL AND phone_e164 IS NULL
      AND cart = '{}'::jsonb AND recovered AND recovered_minor = 5000 AND order_id = pg_temp.u('o_ph')
      FROM public.unfinished_checkouts WHERE id = v_paid),
    'R-1 a recovered record is scrubbed to its order link and amount');

  -- L-1
  v_ok := true;
  FOR i IN 1..120 LOOP
    v_ok := v_ok AND public.unfinished_checkout_rate_ok(repeat('e', 64));
  END LOOP;
  PERFORM pg_temp.ok(v_ok AND NOT public.unfinished_checkout_rate_ok(repeat('e', 64))
    AND public.unfinished_checkout_rate_ok(repeat('f', 64)),
    'L-1 120 saves per IP in 10 minutes, then refused; another IP is unaffected');
END
$r$;

ROLLBACK;
