-- MINGLA-INVARIANT: I-4928-UNSUBSCRIBED-ONE-RULE | issue #4928 | A person who left checkout counts as unsubscribed exactly when they left an email or phone and unfinished_checkout_reach is empty (every contact unsubscribed, STOP or suppressed). public.unfinished_checkout_unsubscribed owns the rule; the host row status, the Message quote's unsubscribed and Admin's Unsubscribed stat all call it, so Admin and the host page always agree.
-- issue #4928 polish — Admin's "Unsubscribed" matches the host page
-- (20290218004928_issue_4928_admin_unsubscribed_matches_host.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
--
--   UM-0  objects: the helper is SECURITY DEFINER with a pinned search_path, executable by neither
--         anon nor authenticated; the host row, the quote and the Admin summary call it
--   UM-1  one event, four people waiting:
--           Sam  phone only, replied STOP to SMS (no email unsubscribe)      -> unsubscribed
--           Ada  email only, unsubscribed from Mingla emails                  -> unsubscribed
--           Ken  email unsubscribed but SMS still reaches him                 -> not unsubscribed
--           Nia  left no contact at all                                       -> not unsubscribed
--         the host rows mark Sam and Ada 'unsubscribed', the Message quote says 2, and Admin's
--         Unsubscribed stat says 2 (before this migration Admin said 2 for the wrong people: Ada and
--         Ken, and missed Sam)
--
-- Fails on revert: without 20290218004928 the helper is missing (UM-0 fails); with only the old
-- Admin summary (email unsubscribes only) the four-person total happens to be 2 as well (Ada and
-- Ken), so UM-1 also narrows the period to one person: Sam alone reads 0 and Ken alone reads 1
-- under the old rule, and both checks fail.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('um4928:' || p_tag)::uuid $$;

-- Runs p_sql as p_user (authenticated); answers its text result or ERR:<sqlstate>:<message>.
CREATE FUNCTION pg_temp.call(p_user uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $$;

CREATE FUNCTION pg_temp.as_json(p_user uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.call(p_user, p_sql);
BEGIN
  IF v LIKE 'ERR:%' THEN RAISE EXCEPTION 'call failed: % (%)', v, p_sql; END IF;
  RETURN v::jsonb;
END $$;

-- A person who left checkout on p_event 40 minutes ago and is now unfinished.
CREATE FUNCTION pg_temp.person(p_tag text, p_event text, p_email text, p_phone text) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, email, phone_e164,
    cart, cart_total_minor, currency, step, surface, status, created_at, last_activity_at, unfinished_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u('key:' || p_tag), pg_temp.u(p_event),
          (SELECT brand_id FROM public.events WHERE id = pg_temp.u(p_event)), initcap(p_tag), p_email, p_phone,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt'), 'qty', 1))),
          4725000, 'NGN', 'details', 'web', 'unfinished',
          now() - interval '45 minutes', now() - interval '40 minutes', now() - interval '10 minutes')
  RETURNING id
$$;

BEGIN;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['staff','host'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'um4928-' || v_tag || '@um4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'um4928-' || v_tag || '@um4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.admin_users(email, role, status, accepted_at)
  VALUES ('um4928-staff@um4928-staff.com', 'admin', 'active', now());

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_country)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club UM4928', 'um4928-brand', 'NGN', 'NG');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'Rooftop Supper', 'um4928-e1', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (pg_temp.u('e1'), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true);
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('tt'), pg_temp.u('e1'), 'VIP seat', 4725000, 'NGN', 100, false);
  PERFORM set_config('session_replication_role', 'origin', true);

  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

  PERFORM pg_temp.person('sam', 'e1', NULL, '+447700900501');
  PERFORM pg_temp.person('ada', 'e1', 'ada@um4928-guest.com', NULL);
  PERFORM pg_temp.person('ken', 'e1', 'ken@um4928-guest.com', '+447700900502');
  PERFORM pg_temp.person('nia', 'e1', NULL, NULL);

  -- Sam replied STOP to an SMS: a suppression, not an email unsubscribe.
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES ('+447700900501', 'sms', 'all', 'stop_keyword');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, unsubscribed_at)
  VALUES ('ada@um4928-guest.com', 'email', 'global', now() - interval '1 day'),
         ('ken@um4928-guest.com', 'email', 'global', now() - interval '1 day');
END
$fixture$;

-- UM-0 objects ------------------------------------------------------------------------------------
DO $$
DECLARE p record;
BEGIN
  SELECT pr.prosecdef, pr.proconfig INTO p FROM pg_proc pr
   WHERE pr.oid = 'public.unfinished_checkout_unsubscribed(uuid)'::regprocedure;
  PERFORM pg_temp.ok(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'],
    'UM-0 the helper is SECURITY DEFINER with a pinned search_path');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon', 'public.unfinished_checkout_unsubscribed(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.unfinished_checkout_unsubscribed(uuid)', 'EXECUTE'),
    'UM-0 the helper is internal (neither anon nor authenticated)');
  PERFORM pg_temp.ok(
    pg_get_functiondef('public.unfinished_checkout_host_row(uuid)'::regprocedure) LIKE '%unfinished_checkout_unsubscribed(u.id)%'
    AND pg_get_functiondef('public.biz_marketing_unfinished_quote_v1(uuid, uuid[])'::regprocedure) LIKE '%unfinished_checkout_unsubscribed(u.id)%'
    AND pg_get_functiondef('public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text)'::regprocedure) LIKE '%unfinished_checkout_unsubscribed(u.id)%',
    'UM-0 the host row, the Message quote and the Admin summary all call the one helper');
  PERFORM pg_temp.ok(has_function_privilege('authenticated', 'public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.biz_marketing_unfinished_quote_v1(uuid, uuid[])', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_marketing_unfinished_quote_v1(uuid, uuid[])', 'EXECUTE'),
    'UM-0 grants kept: Admin summary and the quote for authenticated, not anon');
END $$;

-- UM-1 Admin and the host page agree ---------------------------------------------------------------
DO $$
DECLARE
  v_status jsonb;
  v_quote jsonb;
  v_admin jsonb;
  v_host_unsub int;
BEGIN
  SELECT jsonb_object_agg(t, public.unfinished_checkout_host_row(pg_temp.u(t))->>'status')
    INTO v_status FROM unnest(ARRAY['sam','ada','ken','nia']) t;
  PERFORM pg_temp.ok(v_status->>'sam' = 'unsubscribed', 'UM-1 host row: Sam (STOP to SMS, no email unsubscribe) is unsubscribed (' || v_status::text || ')');
  PERFORM pg_temp.ok(v_status->>'ada' = 'unsubscribed', 'UM-1 host row: Ada (email unsubscribed) is unsubscribed');
  PERFORM pg_temp.ok(v_status->>'ken' <> 'unsubscribed', 'UM-1 host row: Ken (SMS still reaches him) is not unsubscribed');
  PERFORM pg_temp.ok(v_status->>'nia' <> 'unsubscribed', 'UM-1 host row: Nia (no contact) is not unsubscribed');
  SELECT count(*) INTO v_host_unsub FROM jsonb_each_text(v_status) s WHERE s.value = 'unsubscribed';

  v_quote := pg_temp.as_json(pg_temp.u('host'),
    format('SELECT public.biz_marketing_unfinished_quote_v1(%L::uuid)::text', pg_temp.u('e1')));
  PERFORM pg_temp.ok((v_quote->>'unsubscribed')::int = 2 AND (v_quote->>'waiting')::int = 4,
    'UM-1 the host page''s Message quote: 2 unsubscribed of 4 waiting (' || v_quote::text || ')');

  v_admin := pg_temp.as_json(pg_temp.u('staff'), format(
    'SELECT public.admin_unfinished_checkouts_summary(now() - interval ''1 day'', now(), %L::uuid)::text', pg_temp.u('brand')));
  PERFORM pg_temp.ok((v_admin->'stats'->>'leftCheckout')::int = 4, 'UM-1 Admin: 4 left checkout (' || (v_admin->'stats')::text || ')');
  PERFORM pg_temp.ok((v_admin->'stats'->>'unsubscribed')::int = (v_quote->>'unsubscribed')::int
    AND (v_admin->'stats'->>'unsubscribed')::int = v_host_unsub,
    'UM-1 Admin''s Unsubscribed equals the host page''s (quote and rows)');

  -- Per person, so a rule that happens to reach the same total for the wrong people still fails:
  -- with only Sam in the period Admin says 1 (the email-only rule said 0); with only Ken it says 0
  -- (the email-only rule said 1).
  UPDATE public.unfinished_checkouts SET unfinished_at = now() - interval '3 days'
   WHERE id IN (pg_temp.u('ada'), pg_temp.u('ken'), pg_temp.u('nia'));
  v_admin := pg_temp.as_json(pg_temp.u('staff'), format(
    'SELECT public.admin_unfinished_checkouts_summary(now() - interval ''1 day'', now(), %L::uuid)::text', pg_temp.u('brand')));
  PERFORM pg_temp.ok((v_admin->'stats'->>'leftCheckout')::int = 1 AND (v_admin->'stats'->>'unsubscribed')::int = 1,
    'UM-1 Admin counts Sam, who replied STOP to SMS (' || (v_admin->'stats')::text || ')');
  UPDATE public.unfinished_checkouts SET unfinished_at = CASE WHEN id = pg_temp.u('ken') THEN now() - interval '10 minutes'
                                                              ELSE now() - interval '3 days' END
   WHERE id IN (pg_temp.u('sam'), pg_temp.u('ken'));
  v_admin := pg_temp.as_json(pg_temp.u('staff'), format(
    'SELECT public.admin_unfinished_checkouts_summary(now() - interval ''1 day'', now(), %L::uuid)::text', pg_temp.u('brand')));
  PERFORM pg_temp.ok((v_admin->'stats'->>'leftCheckout')::int = 1 AND (v_admin->'stats'->>'unsubscribed')::int = 0,
    'UM-1 Admin does not count Ken, whom SMS still reaches (' || (v_admin->'stats')::text || ')');
END $$;

ROLLBACK;
