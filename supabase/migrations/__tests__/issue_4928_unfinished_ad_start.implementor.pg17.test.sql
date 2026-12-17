-- MINGLA-INVARIANT: I-4928-EARLY-START-LIVE-ONLY | issue #4928 | The early checkout start's server claim (unfinished_checkout_ad_start_claim) answers send=true only when the checkout_recovery switch is on and this attempt has a live (open or unfinished) web record that is not a test, has no paid order, belongs to a live event and was not started before; it claims the record once (ad_start_sent_at). adStart.fire stays per attempt and the same for everyone, so a test or already-bought attempt is stopped here and never on the buyer's answer. unfinished_checkout_link_session pre-marks only the channels the early start SENT as skipped/started_early on the payment session (I-4928-ONE-CHECKOUT-START).
-- issue #4928 S5 — the early Meta checkout start (20290131004928_issue_4928_unfinished_checkouts.sql §9).
-- Run after the full migration chain on PostgreSQL 17.
--
--   P-0  grants: the claim and the verdict writer are service role only
--   P-1  switch off: the claim answers flag_off and claims nothing
--   P-2  a fresh attempt: fire on the first valid email; the claim sends once with the answer's
--        id, the record's email, value and currency, and claims ad_start_sent_at; a second claim
--        is already_started
--   P-3  (carried S1/S2 note) a test attempt answers fire like anyone, but the claim finds no live
--        record and sends nothing; a record turned test is refused as test
--   P-4  (carried) an already-bought attempt answers fire like anyone; the claim sends nothing;
--        a live record whose person has a paid order is refused as already_bought
--   P-5  a merged attempt (same email, second tab) finds the record the first started:
--        already_started, once per record
--   P-6  a native record, a deleted event: refused
--   P-7  the verdict writer merges per channel
--   P-8  link_session pre-marks only the channels the early start SENT (consent-pending, failed
--        and unsent channels stay open), keeps a verdict the session already holds, and never
--        touches a session whose start is already closed
--
-- Fails on revert: without §9 every block fails (the functions do not exist, link_session
-- pre-marks nothing); with the test check dropped P-3 fails; with the paid check dropped P-4
-- fails; with the once-per-record claim dropped P-2 and P-5 fail; with the "sent only" filter
-- dropped P-8 fails.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('a4928:' || p_tag)::uuid $$;

-- A web save as the edge function sends it.
CREATE FUNCTION pg_temp.save(p_event text, p_key text, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.unfinished_checkout_save(jsonb_build_object(
    'event_id', pg_temp.u(p_event), 'unfinished_key', pg_temp.u(p_key),
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt'), 'qty', 2))),
    'cart_total_minor', 5000, 'currency', 'USD', 'step', 'details', 'surface', 'web') || p_extra)
$$;

CREATE FUNCTION pg_temp.claim(p_event text, p_key text, p_email text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.unfinished_checkout_ad_start_claim(pg_temp.u(p_event), pg_temp.u(p_key), p_email)
$$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner','payer'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'a4928-' || v_tag || '@a4928-guest.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'a4928-' || v_tag || '@a4928-guest.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Issue 4928 Harmattan', 'a4928-brand', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'AS one', 'a4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('e2'), pg_temp.u('brand'), 'AS two', 'a4928-e2', 'event', 'live', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','e2']) t;
  -- A paid order on e1 for a person who then starts checkout again (P-4).
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_paid'), pg_temp.u('e1'), pg_temp.u('payer'), 'Pat Payer', 'a4928-payer@a4928-guest.com',
          '+12025550190', 5000, 'USD', 'online_card', 'paid', 'online_checkout', false, now());
  -- Payment-step sessions for P-8.
  INSERT INTO public.ticket_checkout_sessions(id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164,
    idempotency_key, expires_at, status, total_cents, currency)
  VALUES (pg_temp.u('s1'), pg_temp.u('e2'), pg_temp.u('brand'), 'Lola Late', 'a4928-lola@a4928-guest.com',
          '+12025550191', 'a4928-s1', now() + interval '1 hour', 'requires_payment', 5000, 'USD'),
         (pg_temp.u('s2'), pg_temp.u('e2'), pg_temp.u('brand'), 'Lola Late', 'a4928-lola@a4928-guest.com',
          '+12025550191', 'a4928-s2', now() + interval '1 hour', 'requires_payment', 5000, 'USD'),
         (pg_temp.u('s3'), pg_temp.u('e2'), pg_temp.u('brand'), 'Lola Late', 'a4928-lola@a4928-guest.com',
          '+12025550191', 'a4928-s3', now() + interval '1 hour', 'requires_payment', 5000, 'USD');
  PERFORM set_config('session_replication_role', 'origin', true);
END
$fixture$;

-- P-0 -------------------------------------------------------------------------------------------
DO $p0$
BEGIN
  PERFORM pg_temp.ok(
    has_function_privilege('service_role', 'public.unfinished_checkout_ad_start_claim(uuid, uuid, text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.unfinished_checkout_ad_start_record(uuid, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.unfinished_checkout_ad_start_claim(uuid, uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.unfinished_checkout_ad_start_claim(uuid, uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.unfinished_checkout_ad_start_record(uuid, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.unfinished_checkout_ad_start_record(uuid, jsonb)', 'EXECUTE'),
    'P-0 the claim and the verdict writer are service role only');
END
$p0$;

-- P-1: switch off ------------------------------------------------------------------------------
DO $p1$
DECLARE c jsonb;
BEGIN
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  c := pg_temp.claim('e1', 'k_off', 'a4928-off@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'flag_off'), 'P-1 switch off: flag_off, nothing claimed (' || c::text || ')');
END
$p1$;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

-- P-2: a fresh attempt -------------------------------------------------------------------------
DO $p2$
DECLARE a jsonb; c jsonb; c2 jsonb;
BEGIN
  a := pg_temp.save('e1', 'k_fresh', jsonb_build_object('name', 'Ada Lovelace', 'email', 'A4928-Ada@a4928-guest.com',
         'fbp', 'fb.1.1.a4928', 'attribution_click_id', 'click-a4928'));
  PERFORM pg_temp.ok((a->'adStart'->>'fire')::boolean, 'P-2 the first valid email answers fire');
  c := pg_temp.claim('e1', 'k_fresh', 'a4928-ada@a4928-guest.com');
  PERFORM pg_temp.ok(c->>'send' = 'true', 'P-2 the claim sends for a live, fresh record (' || c::text || ')');
  PERFORM pg_temp.ok((c->>'id')::uuid = (a->>'id')::uuid, 'P-2 the record id is the answer id (the shared event_id)');
  PERFORM pg_temp.ok(c->>'email' = 'a4928-ada@a4928-guest.com' AND (c->>'valueMinor')::bigint = 5000
    AND c->>'currency' = 'USD' AND c->>'eventType' = 'event' AND (c->>'eventId')::uuid = pg_temp.u('e1')
    AND (c->>'brandId')::uuid = pg_temp.u('brand') AND c->>'fbp' = 'fb.1.1.a4928'
    AND c->>'attributionClickId' = 'click-a4928' AND c->>'trackingOptOut' = 'false',
    'P-2 the claim hands over the record''s email, value, currency, event, brand and match data');
  PERFORM pg_temp.ok(NOT (c ? 'phone') AND NOT (c ? 'phoneE164') AND NOT (c ? 'name'),
    'P-2 the claim hands over no phone and no name');
  PERFORM pg_temp.ok((SELECT ad_start_sent_at IS NOT NULL FROM public.unfinished_checkouts WHERE id = (c->>'id')::uuid),
    'P-2 the record is claimed (ad_start_sent_at)');
  c2 := pg_temp.claim('e1', 'k_fresh', 'a4928-ada@a4928-guest.com');
  PERFORM pg_temp.ok(c2 = jsonb_build_object('send', false, 'reason', 'already_started'), 'P-2 a second claim: already_started');
END
$p2$;

-- P-3: test attempts (carried from S1/S2) -----------------------------------------------------
DO $p3$
DECLARE a jsonb; c jsonb; v_id uuid;
BEGIN
  a := pg_temp.save('e1', 'k_test', jsonb_build_object('name', 'Tess Tester', 'email', 'ada+test@a4928-guest.com'));
  PERFORM pg_temp.ok((a->'adStart'->>'fire')::boolean, 'P-3 a test attempt answers fire like anyone (uniform answer)');
  c := pg_temp.claim('e1', 'k_test', 'ada+test@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'no_live_record'),
    'P-3 a test attempt: no live record, nothing sent (' || c::text || ')');
  -- A record that is test by its stored flag (a row written before the test gate) is refused.
  a := pg_temp.save('e2', 'k_flag', jsonb_build_object('email', 'a4928-flag@a4928-guest.com'));
  v_id := (a->>'id')::uuid;
  UPDATE public.unfinished_checkouts SET is_test = true WHERE id = v_id;
  c := pg_temp.claim('e2', 'k_flag', 'a4928-flag@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'test'), 'P-3 a record marked test: refused as test');
  PERFORM pg_temp.ok((SELECT ad_start_sent_at IS NULL FROM public.unfinished_checkouts WHERE id = v_id), 'P-3 nothing claimed');
END
$p3$;

-- P-4: already bought (carried from S1/S2) ----------------------------------------------------
DO $p4$
DECLARE a jsonb; c jsonb; v_id uuid;
BEGIN
  a := pg_temp.save('e1', 'k_bought', jsonb_build_object('email', 'a4928-payer@a4928-guest.com'));
  PERFORM pg_temp.ok((a->'adStart'->>'fire')::boolean, 'P-4 an already-bought attempt answers fire like anyone (uniform answer)');
  PERFORM pg_temp.ok((SELECT status = 'closed' AND close_reason = 'already_bought' FROM public.unfinished_checkouts
                       WHERE event_id = pg_temp.u('e1') AND unfinished_key = pg_temp.u('k_bought')),
    'P-4 the record is closed/already_bought');
  c := pg_temp.claim('e1', 'k_bought', 'a4928-payer@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'no_live_record'),
    'P-4 an already-bought attempt: nothing sent (' || c::text || ')');
  -- A live record whose person holds a paid order (matched by phone) is refused too.
  a := pg_temp.save('e1', 'k_phone_first', jsonb_build_object('email', 'a4928-other@a4928-guest.com'));
  v_id := (a->>'id')::uuid;
  UPDATE public.unfinished_checkouts SET phone_e164 = '+12025550190' WHERE id = v_id;
  c := pg_temp.claim('e1', 'k_phone_first', 'a4928-other@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'already_bought'),
    'P-4 a live record with a paid order for the same phone: already_bought (' || c::text || ')');
END
$p4$;

-- P-5: a merged attempt (second tab, same email) ----------------------------------------------
DO $p5$
DECLARE a jsonb; b jsonb; c jsonb;
BEGIN
  a := pg_temp.save('e2', 'k_tab1', jsonb_build_object('email', 'a4928-merge@a4928-guest.com'));
  c := pg_temp.claim('e2', 'k_tab1', 'a4928-merge@a4928-guest.com');
  PERFORM pg_temp.ok(c->>'send' = 'true', 'P-5 the first tab sends');
  b := pg_temp.save('e2', 'k_tab2', jsonb_build_object('email', 'a4928-merge@a4928-guest.com'));
  PERFORM pg_temp.ok((b->'adStart'->>'fire')::boolean, 'P-5 the second tab answers fire (its own first email)');
  c := pg_temp.claim('e2', 'k_tab2', 'a4928-merge@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'already_started'),
    'P-5 the second tab finds the started record by email: already_started (once per record)');
END
$p5$;

-- P-6: native record, deleted event -----------------------------------------------------------
DO $p6$
DECLARE a jsonb; c jsonb;
BEGIN
  a := pg_temp.save('e1', 'k_native', jsonb_build_object('surface', 'native', 'email', 'a4928-native@a4928-guest.com'));
  PERFORM pg_temp.ok(NOT (a->'adStart'->>'fire')::boolean, 'P-6 a native save never answers fire');
  c := pg_temp.claim('e1', 'k_native', 'a4928-native@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'native_surface'), 'P-6 a native record: refused');
  a := pg_temp.save('e2', 'k_gone', jsonb_build_object('email', 'a4928-gone@a4928-guest.com'));
  UPDATE public.events SET deleted_at = now() WHERE id = pg_temp.u('e2');
  c := pg_temp.claim('e2', 'k_gone', 'a4928-gone@a4928-guest.com');
  PERFORM pg_temp.ok(c = jsonb_build_object('send', false, 'reason', 'event_not_live'), 'P-6 a deleted event: refused');
  UPDATE public.events SET deleted_at = NULL WHERE id = pg_temp.u('e2');
END
$p6$;

-- P-7 / P-8: verdicts and the payment-step pre-mark --------------------------------------------
DO $p8$
DECLARE a jsonb; l jsonb; v_id uuid; v_resp jsonb;
BEGIN
  a := pg_temp.save('e2', 'k_pay', jsonb_build_object('email', 'a4928-lola@a4928-guest.com'));
  v_id := (a->>'id')::uuid;
  PERFORM public.unfinished_checkout_ad_start_record(v_id, jsonb_build_object(
    'meta', jsonb_build_object('status', 'sent', 'reason', NULL, 'http', 200),
    'tiktok', jsonb_build_object('status', 'failed', 'reason', 'http_401', 'http', 401)));
  PERFORM public.unfinished_checkout_ad_start_record(v_id, jsonb_build_object(
    'snap', jsonb_build_object('status', 'skipped', 'reason', 'consent_pending', 'http', NULL)));
  v_resp := (SELECT ad_start_response FROM public.unfinished_checkouts WHERE id = v_id);
  PERFORM pg_temp.ok(v_resp->'meta'->>'status' = 'sent' AND v_resp->'tiktok'->>'status' = 'failed'
    AND v_resp->'snap'->>'reason' = 'consent_pending', 'P-7 the verdict writer merges per channel');

  l := public.unfinished_checkout_link_session(pg_temp.u('k_pay'), pg_temp.u('e2'), pg_temp.u('s1'));
  PERFORM pg_temp.ok(l->>'linked' = 'true' AND l->'preMarked' = '["meta"]'::jsonb,
    'P-8 link_session pre-marks only the sent channel (' || l::text || ')');
  PERFORM pg_temp.ok((SELECT ad_checkout_start_provider_response FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s1'))
      = jsonb_build_object('meta', jsonb_build_object('status', 'skipped', 'reason', 'started_early', 'http', NULL)),
    'P-8 the session holds meta=skipped/started_early and nothing for the failed or consent-pending channels');

  -- A verdict the session already holds is kept.
  UPDATE public.ticket_checkout_sessions
     SET ad_checkout_start_provider_response = jsonb_build_object('tiktok', jsonb_build_object('status', 'sent', 'reason', NULL, 'http', 200))
   WHERE id = pg_temp.u('s2');
  PERFORM public.unfinished_checkout_ad_start_record(v_id, jsonb_build_object(
    'tiktok', jsonb_build_object('status', 'sent', 'reason', NULL, 'http', 200)));
  l := public.unfinished_checkout_link_session(pg_temp.u('k_pay'), pg_temp.u('e2'), pg_temp.u('s2'));
  PERFORM pg_temp.ok((SELECT ad_checkout_start_provider_response->'tiktok'->>'status' = 'sent'
                         AND ad_checkout_start_provider_response->'meta'->>'reason' = 'started_early'
                        FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s2')),
    'P-8 a verdict the session already holds is kept; the others are pre-marked');

  -- A session whose start is already closed is not touched.
  UPDATE public.ticket_checkout_sessions SET ad_checkout_start_sent_at = now() WHERE id = pg_temp.u('s3');
  l := public.unfinished_checkout_link_session(pg_temp.u('k_pay'), pg_temp.u('e2'), pg_temp.u('s3'));
  PERFORM pg_temp.ok((SELECT ad_checkout_start_provider_response IS NULL FROM public.ticket_checkout_sessions
                       WHERE id = pg_temp.u('s3')), 'P-8 a closed session start is never rewritten');

  -- No early start at all: nothing is pre-marked (the payment step behaves as before #4928).
  a := pg_temp.save('e1', 'k_none', jsonb_build_object('email', 'a4928-none@a4928-guest.com'));
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.ticket_checkout_sessions(id, event_id, brand_id, buyer_name, buyer_email, buyer_phone_e164,
    idempotency_key, expires_at, status, total_cents, currency)
  VALUES (pg_temp.u('s4'), pg_temp.u('e1'), pg_temp.u('brand'), 'Nia None', 'a4928-none@a4928-guest.com',
          '+12025550192', 'a4928-s4', now() + interval '1 hour', 'requires_payment', 5000, 'USD');
  PERFORM set_config('session_replication_role', 'origin', true);
  l := public.unfinished_checkout_link_session(pg_temp.u('k_none'), pg_temp.u('e1'), pg_temp.u('s4'));
  PERFORM pg_temp.ok(l->>'linked' = 'true' AND l->'preMarked' = '[]'::jsonb
    AND (SELECT ad_checkout_start_provider_response IS NULL FROM public.ticket_checkout_sessions WHERE id = pg_temp.u('s4')),
    'P-8 no early start: linked, nothing pre-marked');
END
$p8$;

ROLLBACK;
