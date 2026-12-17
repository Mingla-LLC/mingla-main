-- MINGLA-INVARIANT: I-4928-MESSAGE-ONE-PER-PERSON | issue #4928 | A host Message / Message all (Blast audience unfinished_checkouts) reaches only people still waiting (status 'unfinished', not test, no paid order) and each person at most once per campaign group, by the best method the host left on (push, then email, then SMS); unsubscribed and STOP people are dropped, never moved to another method; someone who pays before their send is not sent; the send skips that person's next automatic reminder (put back if the provider fails); the host's quote is counts only, and marketing_messages rows for this audience never hold recipient_email or recipient_phone.
-- issue #4928 S4 — Message and Message all (20290124004928_issue_4928_unfinished_checkouts.sql §8).
-- Run after the full migration chain on PostgreSQL 17.
--
--   M-0  grants: the quote is SECURITY DEFINER, authenticated but not anon; every send function is
--        service role only
--   M-1  rank gates: the quote and the send prepare need marketing_manager+ on the event's brand
--        (scanner, another brand and a signed-out caller are refused); the switch must be on
--   M-2  the quote: counts only (exact keys), by best method; test, open, closed and paid people
--        are not counted; unsubscribed and STOP people are left out; one person names them
--   M-3  one method per person by priority; a method switched off falls to the next one
--   M-4  unsubscribe and STOP exclude (a STOP person with no email is dropped, not moved)
--   M-5  someone who pays between the quote and the send is not sent (SC-F3)
--   M-6  no contact in any host-readable row: marketing_messages for this audience store NULL
--        contact (and refuse it), biz_marketing_campaign_messages_v1 and a direct read show none
--   M-7  skip-next-reminder (SC-F4); a provider failure puts it back; D9 counts a host message
--   M-8  one per person per group (a second claim in the same group is refused)
--   M-9  prepare: one campaign per method in one group, replay, another author refused
--   M-10 finalize; the text budget counts Message texts
--   M-11 carried from S3: test checkouts are left out of the recovered total and the order ids
--
-- Fails on revert: without §8 every block fails; with the paid re-check dropped M-5 fails; with
-- the ON CONFLICT claim dropped M-8 fails; with the reminder skip dropped M-7 fails; with a
-- contact written to marketing_messages M-6 fails; with the reach filters dropped M-4 fails.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('m4928:' || p_tag)::uuid $$;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
END $$;

CREATE FUNCTION pg_temp.state_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN '00000';
EXCEPTION WHEN others THEN
  RETURN SQLSTATE;
END $$;

CREATE FUNCTION pg_temp.person(p_tag text, p_event text, p_name text, p_email text, p_phone text,
  p_status text DEFAULT 'unfinished', p_user uuid DEFAULT NULL, p_test boolean DEFAULT false,
  p_left interval DEFAULT interval '2 hours')
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, buyer_user_id, name, email, phone_e164,
    cart, cart_total_minor, currency, step, surface, status, is_test, created_at, last_activity_at, unfinished_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u('key:' || p_tag), pg_temp.u(p_event),
          (SELECT brand_id FROM public.events WHERE id = pg_temp.u(p_event)), p_user, p_name, p_email, p_phone,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt_ga'), 'qty', 2))),
          2600, 'USD', 'details', 'web', p_status, p_test,
          now() - p_left - interval '3 minutes', now() - p_left,
          CASE WHEN p_status = 'unfinished' THEN now() - p_left + interval '30 minutes' END)
  RETURNING id
$$;

-- Recipients of one campaign (service side), as {unfinishedId: channel}.
CREATE FUNCTION pg_temp.recipients(p_campaign uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_object_agg(r->>'unfinishedId', r->>'channel'), '{}'::jsonb)
    FROM public.biz_marketing_unfinished_send_audience_v1(p_campaign) r
$$;

CREATE FUNCTION pg_temp.hash(p text) RETURNS text LANGUAGE sql AS $$ SELECT md5(p) || md5(p || 'x') $$;

BEGIN;

DO $fixture$
DECLARE v_tag text;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['owner','scan','mm','em','other','pia_user'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'm4928-' || v_tag || '@m4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'm4928-' || v_tag || '@m4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Lantern Room M4928', 'm4928-brand', 'USD'),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'Harmattan Club M4928', 'm4928-brand-b', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'brand_owner', now()),
         (pg_temp.u('brand'), pg_temp.u('scan'), 'scanner', now()),
         (pg_temp.u('brand'), pg_temp.u('mm'), 'marketing_manager', now()),
         (pg_temp.u('brand'), pg_temp.u('em'), 'event_manager', now()),
         (pg_temp.u('brand_b'), pg_temp.u('other'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'Rooftop Supper', 'm4928-e1', 'event', 'scheduled', 'public', 'UTC', 'USD'),
         (pg_temp.u('eb'), pg_temp.u('brand_b'), 'Other Brand Night', 'm4928-eb', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','eb']) t;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('tt_ga'), pg_temp.u('e1'), 'General', 1300, 'USD', 100, false);
  PERFORM set_config('session_replication_role', 'origin', true);

  INSERT INTO public.feature_flags(flag_key, is_enabled, description)
  VALUES ('BRAND_FORMS_PUSH', true, 'm4928 fixture') ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
  INSERT INTO public.brand_form_push_capable(user_id, platform, app_version, screen_version, last_seen_at)
  VALUES (pg_temp.u('pia_user'), 'ios', '1.31.0', 1, now());

  -- Pia (app + email: push), Ken (email + phone: email), Sam (email), Pat (phone only: SMS),
  -- Bisi (unsubscribed email, no phone: left out), Stu (STOP phone, no email: left out),
  -- Ula (unsubscribed email + phone: SMS), Tess (test), Olly (open), Cleo (closed), Bo (other brand).
  PERFORM pg_temp.person('pia', 'e1', 'Pia Push', 'pia@m4928-guest.com', NULL, 'unfinished', pg_temp.u('pia_user'));
  PERFORM pg_temp.person('ken', 'e1', 'Ken Example', 'ken@m4928-guest.com', '+12025550401');
  PERFORM pg_temp.person('sam', 'e1', 'Sam Placeholder', 'sam@m4928-guest.com', NULL);
  PERFORM pg_temp.person('pat', 'e1', 'Pat Phone', NULL, '+447700900401');
  PERFORM pg_temp.person('bisi', 'e1', 'Bisi Testcase', 'bisi@m4928-guest.com', NULL);
  PERFORM pg_temp.person('stu', 'e1', 'Stu Stop', NULL, '+447700900402');
  PERFORM pg_temp.person('ula', 'e1', 'Ula Unsub', 'ula@m4928-guest.com', '+447700900403');
  PERFORM pg_temp.person('tess', 'e1', 'Tess Test', 'tess@m4928-guest.com', NULL, 'unfinished', NULL, true);
  PERFORM pg_temp.person('olly', 'e1', 'Olly Open', 'olly@m4928-guest.com', NULL, 'open');
  PERFORM pg_temp.person('bo', 'eb', 'Bo Other', 'bo@m4928-guest.com', NULL);
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor,
    currency, surface, status, close_reason, closed_at)
  VALUES (pg_temp.u('cleo'), pg_temp.u('key:cleo'), pg_temp.u('e1'), pg_temp.u('brand'), 'Cleo Closed',
          'cleo@m4928-guest.com', '{"lines":[]}'::jsonb, 1000, 'USD', 'web', 'closed', 'sold_out', now());
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (pg_temp.u('ken'), 'reminder_1', 'email', 'scheduled', now() + interval '20 minutes'),
         (pg_temp.u('ken'), 'reminder_2', 'email', 'scheduled', now() + interval '23 hours'),
         (pg_temp.u('sam'), 'reminder_1', 'email', 'scheduled', now() + interval '30 minutes');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id, unsubscribed_at)
  VALUES ('bisi@m4928-guest.com', 'email', 'global', NULL, now() - interval '1 day'),
         ('ula@m4928-guest.com', 'email', 'brand', pg_temp.u('brand'), now() - interval '1 day');
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES ('+447700900402', 'sms', 'all', 'stop_keyword');
END
$fixture$;

UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

-- M-0 grants -------------------------------------------------------------------------------------
DO $m0$
DECLARE f text;
BEGIN
  PERFORM pg_temp.ok(has_function_privilege('authenticated', 'public.biz_marketing_unfinished_quote_v1(uuid, uuid[])', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_marketing_unfinished_quote_v1(uuid, uuid[])', 'EXECUTE'),
    'M-0 the quote is for signed-in hosts only');
  PERFORM pg_temp.ok((SELECT prosecdef AND proconfig::text LIKE '%search_path=public, pg_temp%' FROM pg_proc
                       WHERE oid = 'public.biz_marketing_unfinished_quote_v1(uuid, uuid[])'::regprocedure),
    'M-0 the quote is SECURITY DEFINER with a pinned search_path');
  FOREACH f IN ARRAY ARRAY['public.unfinished_checkout_message_prepare(uuid, uuid, uuid[], uuid, jsonb)',
      'public.biz_marketing_unfinished_send_audience_v1(uuid)', 'public.unfinished_checkout_message_begin(uuid, uuid, text)',
      'public.unfinished_checkout_message_finish(uuid, boolean, text)', 'public.unfinished_checkout_message_finalize(uuid)',
      'public.unfinished_checkout_reach(uuid)', 'public.unfinished_checkout_best_method(uuid, text[])',
      'public.unfinished_checkout_message_pool(uuid, uuid[])', 'public.unfinished_checkout_sms_budget_ok(uuid)',
      'public.unfinished_checkout_host_texts_this_month(uuid)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('service_role', f, 'EXECUTE'),
      'M-0 ' || f || ' is service role only');
  END LOOP;
END
$m0$;

-- M-1 / M-2 the quote, as each rank ------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('scan'));
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_marketing_unfinished_quote_v1(%L)', pg_temp.u('e1'))) = '42501',
  'M-1 a scanner cannot quote');
SELECT pg_temp.as_user(pg_temp.u('other'));
SELECT pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_marketing_unfinished_quote_v1(%L)', pg_temp.u('e1'))) = '42501',
  'M-1 another brand''s owner cannot quote our event');
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_marketing_unfinished_quote_v1(%L)', pg_temp.u('e1'))) = '42501',
  'M-1 a signed-out caller cannot quote');
SELECT pg_temp.as_user(pg_temp.u('mm'));
DO $m2$
DECLARE q jsonb; one jsonb; v_text text;
BEGIN
  q := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'));
  PERFORM pg_temp.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(q) k)
      = ARRAY['byEmail','byPush','bySms','eventTitle','flagOn','leftOut','personName','waiting'],
    'M-2 the quote is an exact list of counts (no person, no contact key)');
  v_text := lower(q::text);
  PERFORM pg_temp.ok(v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900' AND v_text !~ '2025550',
    'M-2 no seeded email or phone in the quote');
  PERFORM pg_temp.ok((q->>'waiting')::int = 7 AND (q->>'byPush')::int = 1 AND (q->>'byEmail')::int = 2
      AND (q->>'bySms')::int = 2 AND (q->>'leftOut')::int = 2 AND q->>'eventTitle' = 'Rooftop Supper',
    'M-2 7 still waiting: 1 by push, 2 by email, 2 by SMS, 2 left out (test, open and closed not counted) (SC-F1)');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('ken')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 1 AND (one->>'byEmail')::int = 1 AND (one->>'byPush')::int = 0
      AND (one->>'bySms')::int = 0 AND one->>'personName' = 'Ken Example',
    'M-2 one person: their name and only their best method');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('tess')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 0 AND one->>'personName' IS NULL,
    'M-2 a test checkout is never a Message recipient, even by id');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('bo')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 0, 'M-2 another event''s person is not counted on this event');
END
$m2$;
SELECT pg_temp.as_user(pg_temp.u('em'));
DO $m2b$
DECLARE u jsonb;
BEGIN
  u := public.biz_brand_blast_usage_v1(pg_temp.u('em'), pg_temp.u('brand'));
  PERFORM pg_temp.ok(lower(u::text) !~ 'm4928-guest\.com' AND lower(u::text) !~ '7700900'
      AND NOT (u ?| ARRAY['email','phone','contact']),
    'M-6 the Blast allowance (now counting Message texts) carries no contact');
END
$m2b$;
RESET ROLE;

-- M-1 prepare, M-9 groups ----------------------------------------------------------------------
DO $m9$
DECLARE r jsonb; r2 jsonb; v_methods jsonb := jsonb_build_object(
  'push', jsonb_build_object('title', 'Rooftop Supper', 'body', 'Your tickets are still in your cart. Tap to finish.'),
  'email', jsonb_build_object('subject', 'Your seats for {event} are still waiting', 'body', 'Hi {first_name}, {finish_link}'),
  'sms', jsonb_build_object('body', '{brand}: your {event} tickets are saved. Finish in one tap: {finish_link}'));
BEGIN
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('scan'), pg_temp.u('e1'), pg_temp.u('g_x'), v_methods)) = '42501', 'M-1 a scanner cannot send a Message');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('other'), pg_temp.u('e1'), pg_temp.u('g_x'), v_methods)) = '42501', 'M-1 another brand cannot send to our people');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('mm'), pg_temp.u('e1'), pg_temp.u('g_x'), '{"fax":{"body":"x"}}')) = '22023', 'M-9 an unknown method is refused');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('mm'), pg_temp.u('e1'), pg_temp.u('g_x'), '{"sms":{"body":"  "}}')) = '22023', 'M-9 an empty body is refused');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('mm'), pg_temp.u('e1'), pg_temp.u('g_x'), v_methods)) = '55000', 'M-1 the switch off refuses a Message');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';

  r := public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), NULL, pg_temp.u('g_all'), v_methods);
  PERFORM pg_temp.ok((r->>'replay')::boolean = false AND jsonb_array_length(r->'campaigns') = 3
      AND (SELECT count(*) FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND status = 'sending') = 3
      AND EXISTS (SELECT 1 FROM public.marketing_campaigns WHERE id = pg_temp.u('g_all')),
    'M-9 Message all makes one campaign per method in one group (the request id), sending');
  PERFORM pg_temp.ok((SELECT a.query_definition FROM public.marketing_campaigns c JOIN public.marketing_audiences a ON a.id = c.audience_id
                       WHERE c.id = pg_temp.u('g_all'))
      = jsonb_build_object('kind', 'unfinished_checkouts', 'brand_id', pg_temp.u('brand')::text,
                           'event_id', pg_temp.u('e1')::text, 'unfinished_ids', NULL),
    'M-9 the audience is the event-scoped unfinished_checkouts kind');
  r2 := public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), NULL, pg_temp.u('g_all'), v_methods);
  PERFORM pg_temp.ok((r2->>'replay')::boolean AND (SELECT count(*) FROM public.marketing_campaigns
                       WHERE campaign_group_id = pg_temp.u('g_all')) = 3, 'M-9 a repeated request is a replay, nothing new');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('owner'), pg_temp.u('e1'), pg_temp.u('g_all'), v_methods)) = '42501',
    'M-9 another author cannot replay someone else''s group');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'INSERT INTO public.marketing_audiences(account_id, brand_id, name, query_definition, is_system_generated) VALUES (%L, %L, %L, %L, true)',
      pg_temp.u('mm'), pg_temp.u('brand'), 'x', jsonb_build_object('kind', 'unfinished_checkouts', 'brand_id', pg_temp.u('brand')::text,
        'event_id', pg_temp.u('e1')::text, 'unfinished_ids', NULL, 'emails', '[]'::jsonb))) = '23514',
    'M-9 the audience kind takes no other key (no contact list can ride on it)');
END
$m9$;

-- M-3 / M-4 one method per person by priority; exclusions ---------------------------------------
DO $m3$
DECLARE c_push uuid; c_email uuid; c_sms uuid; p jsonb; e jsonb; s jsonb; v_methods jsonb;
BEGIN
  SELECT id INTO c_push FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'push';
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';
  p := pg_temp.recipients(c_push); e := pg_temp.recipients(c_email); s := pg_temp.recipients(c_sms);
  PERFORM pg_temp.ok(p = jsonb_build_object(pg_temp.u('pia')::text, 'push'),
    'M-3 push goes to Pia only (her email is not used: one message, best first)');
  PERFORM pg_temp.ok(e = jsonb_build_object(pg_temp.u('ken')::text, 'email', pg_temp.u('sam')::text, 'email'),
    'M-3 email goes to Ken and Sam (Ken''s phone is not used)');
  PERFORM pg_temp.ok(s = jsonb_build_object(pg_temp.u('pat')::text, 'sms', pg_temp.u('ula')::text, 'sms'),
    'M-3 SMS goes to Pat and to Ula, whose email is unsubscribed (SC-F2)');
  PERFORM pg_temp.ok(NOT (p ? pg_temp.u('bisi')::text OR e ? pg_temp.u('bisi')::text OR s ? pg_temp.u('bisi')::text),
    'M-4 Bisi (unsubscribed, no phone) gets nothing');
  PERFORM pg_temp.ok(NOT (p ? pg_temp.u('stu')::text OR e ? pg_temp.u('stu')::text OR s ? pg_temp.u('stu')::text),
    'M-4 Stu replied STOP and has no email: dropped, not moved to another method');
  PERFORM pg_temp.ok(NOT (s ? pg_temp.u('tess')::text OR e ? pg_temp.u('tess')::text OR e ? pg_temp.u('olly')::text
      OR e ? pg_temp.u('cleo')::text OR e ? pg_temp.u('bo')::text),
    'M-4 test, open, closed and other-brand people are never recipients');
  PERFORM pg_temp.ok((SELECT r->>'email' FROM public.biz_marketing_unfinished_send_audience_v1(c_email) r
                       WHERE r->>'unfinishedId' = pg_temp.u('ken')::text) = 'ken@m4928-guest.com'
      AND (SELECT r->>'phone' IS NULL AND r->>'userId' IS NULL FROM public.biz_marketing_unfinished_send_audience_v1(c_email) r
            WHERE r->>'unfinishedId' = pg_temp.u('ken')::text),
    'M-3 the sender gets only the address for its own method');

  -- Host switches push and email off: Pia has nothing else, Ken falls to SMS, Sam gets nothing.
  v_methods := jsonb_build_object('sms', jsonb_build_object('body', 'Finish: {finish_link}'));
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), NULL, pg_temp.u('g_sms'), v_methods);
  PERFORM pg_temp.ok(pg_temp.recipients(pg_temp.u('g_sms')) = jsonb_build_object(pg_temp.u('ken')::text, 'sms',
      pg_temp.u('pat')::text, 'sms', pg_temp.u('ula')::text, 'sms'),
    'M-3 with email off, Ken falls to SMS; Sam and Pia are not texted');
END
$m3$;

-- M-5 pays between quote and send; M-6 no contact; M-7 skip-next; M-8 one per group ------------
DO $m5$
DECLARE c_email uuid; c_sms uuid; r jsonb; r2 jsonb; v_ken jsonb;
BEGIN
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';

  -- Sam: claimed, sent.
  r := public.unfinished_checkout_message_begin(c_email, pg_temp.u('sam'), pg_temp.hash('sam'));
  PERFORM pg_temp.ok(r ? 'ledgerId' AND r ? 'messageId', 'M-8 Sam is claimed for this group');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_begin(c_email, pg_temp.u('sam'), pg_temp.hash('sam2')) IS NULL
      AND (SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('sam') AND kind = 'host_message') = 1,
    'M-8 a second claim in the same group is refused (one message per person per group)');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_begin(c_sms, pg_temp.u('sam'), pg_temp.hash('sam3')) IS NULL,
    'M-8 the SMS campaign of the group cannot claim Sam either (not her method)');
  PERFORM pg_temp.ok(NOT (pg_temp.recipients(c_email) ? pg_temp.u('sam')::text),
    'M-8 a person already messaged in the group is no longer resolved');
  PERFORM pg_temp.ok((SELECT state FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('sam') AND kind = 'reminder_1')
      = 'skipped_host_message', 'M-7 Sam''s next automatic reminder is skipped (SC-F4)');
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, true, NULL);

  -- M-6: the marketing_messages row holds no contact, and contact cannot be written beside a ref.
  PERFORM pg_temp.ok((SELECT recipient_email IS NULL AND recipient_phone IS NULL AND recipient_ref = pg_temp.u('sam')
                         AND status = 'sent' AND channel = 'email'
                        FROM public.marketing_messages WHERE id = (r->>'messageId')::uuid),
    'M-6 the email row is sent and stores no recipient_email or recipient_phone (SC-F5)');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'INSERT INTO public.marketing_messages(campaign_id, recipient_ref, recipient_email, channel) VALUES (%L, %L, %L, ''email'')',
      c_email, pg_temp.u('pat'), 'pat@m4928-guest.com')) = '23514',
    'M-6 a contact beside a recipient_ref is refused by the table');

  INSERT INTO public.marketing_clicks(campaign_id, message_id, destination_url, tracking_id, link_kind)
  VALUES (c_email, (r->>'messageId')::uuid, 'https://host.example/checkout/x?resume=m4928-secret-token', gen_random_uuid(), 'finish');

  -- M-5: Ken is resolved, then pays before his send.
  PERFORM pg_temp.ok(pg_temp.recipients(c_email) ? pg_temp.u('ken')::text, 'M-5 Ken is resolved before he pays');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_ken'), pg_temp.u('e1'), 'Ken Example', 'ken@m4928-guest.com', NULL, 2600, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok(public.unfinished_checkout_message_begin(c_email, pg_temp.u('ken'), pg_temp.hash('ken')) IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('ken') AND kind = 'host_message'),
    'M-5 Ken paid between the quote and the send: not claimed, nothing recorded (SC-F3)');
  PERFORM pg_temp.ok(NOT (pg_temp.recipients(c_email) ? pg_temp.u('ken')::text), 'M-5 Ken is no longer resolved');

  -- Pat: SMS claimed, the provider fails: the reminder comes back, the link dies.
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (pg_temp.u('pat'), 'reminder_2', 'email', 'scheduled', now() + interval '3 hours');
  r2 := public.unfinished_checkout_message_begin(c_sms, pg_temp.u('pat'), pg_temp.hash('pat'));
  PERFORM pg_temp.ok((SELECT state FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('pat') AND kind = 'reminder_2')
      = 'skipped_host_message', 'M-7 Pat''s next reminder is skipped while her text is out');
  PERFORM pg_temp.ok((SELECT recipient_phone IS NULL AND recipient_email IS NULL AND channel = 'sms' FROM public.marketing_messages
                       WHERE id = (r2->>'messageId')::uuid), 'M-6 the SMS row stores no recipient_phone');
  PERFORM public.unfinished_checkout_message_finish((r2->>'ledgerId')::uuid, false, 'provider_failed');
  PERFORM pg_temp.ok((SELECT state FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('pat') AND kind = 'reminder_2')
      = 'scheduled'
      AND (SELECT state = 'failed' AND resume_token_hash IS NULL FROM public.unfinished_checkout_messages
            WHERE id = (r2->>'ledgerId')::uuid)
      AND (SELECT status FROM public.marketing_messages WHERE id = (r2->>'messageId')::uuid) = 'failed',
    'M-7 a failed text puts the skipped reminder back and its link stops working');
  PERFORM pg_temp.ok((public.unfinished_checkout_resume('never-a-real-token-but-long-enough-000000'))->>'expired' = 'true',
    'M-7 an unknown token stays expired');
END
$m5$;

-- M-6 host reads after the send ---------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $m6$
DECLARE v_text text;
BEGIN
  SELECT lower(COALESCE(string_agg(to_jsonb(x)::text, ','), '')) INTO v_text
    FROM public.biz_marketing_campaign_messages_v1(
      ARRAY(SELECT id FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all'))) x;
  PERFORM pg_temp.ok(length(v_text) > 0 AND v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900' AND v_text !~ '2025550',
    'M-6 the host''s campaign report rows show no email or phone (SC-F5)');
  IF pg_temp.state_of('SELECT 1 FROM public.marketing_messages LIMIT 1') = '00000' THEN
    SELECT lower(COALESCE(string_agg(to_jsonb(m)::text, ','), '')) INTO v_text FROM public.marketing_messages m
     WHERE m.campaign_id IN (SELECT id FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all'));
    PERFORM pg_temp.ok(v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900',
      'M-6 a direct marketing_messages read shows no email or phone');
  ELSE
    PERFORM pg_temp.ok(true, 'M-6 a direct marketing_messages read is refused');
  END IF;
  IF pg_temp.state_of('SELECT 1 FROM public.marketing_clicks LIMIT 1') = '00000' THEN
    PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.marketing_clicks WHERE destination_url LIKE '%m4928-secret-token%'),
      'M-6 the Finish booking short link (link_kind finish) is not readable by the host');
  ELSE
    PERFORM pg_temp.ok(true, 'M-6 marketing_clicks is not readable directly');
  END IF;
  PERFORM pg_temp.ok(pg_temp.state_of('SELECT 1 FROM public.unfinished_checkout_messages LIMIT 1') = '42501',
    'M-6 the ledger is not readable by a host');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_marketing_unfinished_send_audience_v1(%L)', pg_temp.u('g_all'))) = '42501',
    'M-6 a host cannot call the recipient resolver');
END
$m6$;
RESET ROLE;

-- M-7 D9: a host message counts as a reminder for recovered ----------------------------------
DO $m7$
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_sam'), pg_temp.u('e1'), 'Sam Placeholder', 'sam@m4928-guest.com', NULL, 2600, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((SELECT status = 'paid' AND recovered AND recovered_minor = 2600 FROM public.unfinished_checkouts
                       WHERE id = pg_temp.u('sam')),
    'M-7 Sam paid after the host''s message: recovered (Q5, D9)');
  PERFORM pg_temp.ok((SELECT status = 'paid' AND NOT recovered FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')),
    'M-7 Ken paid before any message: not recovered');
END
$m7$;

-- M-10 finalize and the text budget -----------------------------------------------------------
DO $m10$
DECLARE c_email uuid; c_sms uuid; c_push uuid;
BEGIN
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';
  SELECT id INTO c_push FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'push';
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(c_email) = 'sent'
      AND (SELECT status = 'sent' AND recipient_count = 1 AND sent_at IS NOT NULL FROM public.marketing_campaigns WHERE id = c_email),
    'M-10 the email campaign closes sent with the one person it reached');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(c_push) = 'failed'
      AND (SELECT status = 'failed' AND recipient_count = 0 FROM public.marketing_campaigns WHERE id = c_push),
    'M-10 a campaign that reached nobody closes failed');
  PERFORM pg_temp.ok(public.unfinished_checkout_host_texts_this_month(pg_temp.u('brand')) = 0,
    'M-10 a failed text uses none of the budget');
  PERFORM public.unfinished_checkout_message_finish(
    ((public.unfinished_checkout_message_begin(c_sms, pg_temp.u('ula'), pg_temp.hash('ula')))->>'ledgerId')::uuid, true, NULL);
  PERFORM pg_temp.ok(public.unfinished_checkout_host_texts_this_month(pg_temp.u('brand')) = 1
      AND (public.biz_brand_blast_usage_v1(pg_temp.u('owner'), pg_temp.u('brand'))->>'smsUsed')::int >= 1,
    'M-10 a sent Message text counts in the brand''s text allowance');
  INSERT INTO public.brand_messaging_limits(brand_id, email_monthly, sms_monthly, push_monthly, week_warning_at, reason)
  VALUES (pg_temp.u('brand'), 1000, 1, NULL, 3, 'm4928 budget test');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_begin(pg_temp.u('g_sms'), pg_temp.u('pat'), pg_temp.hash('pat-b')) IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE campaign_group_id = pg_temp.u('g_sms')),
    'M-10 with the month''s texts used up, no Message text is claimed (the host''s SMS credit)');
END
$m10$;

-- M-11 carried: test checkouts never count as recovered ------------------------------------------
DO $m11$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_tess'), pg_temp.u('e1'), 'Tess Test', 'tess@m4928-guest.com', 9900, 'USD', 'online_card',
          'paid', 'online_checkout', false, now());
  UPDATE public.unfinished_checkouts SET status = 'paid', paid_at = now(), order_id = pg_temp.u('o_tess'),
         recovered = true, recovered_minor = 9900 WHERE id = pg_temp.u('tess');
  PERFORM set_config('session_replication_role', 'origin', true);
END
$m11$;
SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $m11b$
DECLARE s jsonb; ids uuid[];
BEGIN
  s := public.biz_unfinished_checkout_summary(pg_temp.u('e1'));
  ids := public.biz_event_recovered_order_ids(pg_temp.u('e1'));
  PERFORM pg_temp.ok((s->>'recoveredMinor')::int = 2600 AND (s->>'paidAfterReminder')::int = 1,
    'M-11 a recovered test checkout is left out of the recovered total');
  PERFORM pg_temp.ok(ids = ARRAY[pg_temp.u('o_sam')], 'M-11 and out of the After reminder order ids');
END
$m11b$;
RESET ROLE;

ROLLBACK;
