-- MINGLA-INVARIANT: I-4928-MESSAGE-ONE-PER-PERSON | issue #4928 | A host Message / Message all reaches only people still waiting (unfinished, not test, unpaid), once per campaign group and once per host-message window across the event, by the best method left on (push, email, SMS); unsubscribed and STOP people are dropped, not moved; a payer before send is skipped; the next reminder is skipped (restored on provider failure); Blast allowance under blast_cap; the quote is counts only; marketing_messages hold no recipient contact.
-- issue #4928 S4 — Message and Message all (20290131004928_issue_4928_unfinished_checkouts.sql §8).
-- Run after the full migration chain on PostgreSQL 17.
--
--   M-0  grants: the quote is SECURITY DEFINER, authenticated but not anon; every send function is
--        service role only
--   M-1  rank gates: the quote and the send prepare need marketing_manager+ on the event's brand
--        (scanner, another brand and a signed-out caller are refused); the switch must be on
--   M-2  the quote: counts only (exact keys), by best method; reachable is the n of "Message all
--        {n}" and unsubscribed the k of its subline; test, open, closed and paid people are not
--        counted; one person names them
--   M-3  one method per person by priority; a method switched off falls to the next one; the
--        resolver pages in id order
--   M-4  unsubscribe and STOP exclude (a STOP person with no email is dropped, not moved)
--   M-5  someone who pays between the quote and the send is not sent (SC-F3)
--   M-6  no contact in any host-readable row: marketing_messages for this audience store NULL
--        contact (and refuse it), biz_marketing_campaign_messages_v1 renders those rows (status,
--        no contact) and a direct read shows none (SC-F5)
--   M-7  skip-next-reminder (SC-F4); a provider failure puts it back; D9 counts a host message
--   M-8  one per person per group (a second claim in the same group is refused)
--   M-9  prepare: one campaign per method in one group, replay with each campaign's status,
--        another author refused
--   M-10 finalize: sent / failed only when every try failed / cancelled when nobody was left
--        (never a failed Blast); the group totals survive a replay
--   M-11 carried from S3: test checkouts are left out of the recovered total and the order ids
--   M-12 at most one host message per person per window across groups (a new request id cannot
--        message anyone twice); the quote and the page count them out; after the window, again
--   M-13 allowance: Message texts and emails count in biz_brand_blast_usage_v1 (and
--        blastsThisWeek), the claim goes through biz_assert_brand_blast_allowance_v1 and holds the
--        blast_cap:<brand>:<channel> advisory lock; over the cap nothing is claimed
--   M-14 push carries no Finish booking token and extends no link
--   M-16 the Blast cron's reclaim (mkt_claim_campaigns) never takes a Message campaign; a claim
--        heartbeats its campaign; the next Message closes one the host left part way
--   M-15 (after the transaction, committed fixture, two sessions over dblink) two prepares with
--        the same request id at once: the second waits on the first, hits 23505 and is answered
--        as a replay of the same group (no error, no second group)
--   M-17 (S4 rework) P2-1 an allowance stop on email never hands its people to SMS in the group;
--        P2-2 the person's reach drops a STOP'd phone and 'unsubscribed' (nothing reaches them)
--        matches the quote's k; P2-3 the quote's reachBy; P3-3 a failed Message after the person
--        paid leaves their reminder skipped
--   M-18 (S4 rework, committed fixture, dblink) P3-1 two records of one app account in two
--        groups at once get one push; P3-2 a reminder send and a Message claim on one person at
--        once finish without a deadlock
--
-- Fails on revert: without §8 every block fails; with the paid re-check dropped M-5 fails; with
-- the ON CONFLICT claim dropped M-8 fails; with the reminder skip dropped M-7 fails; with a
-- contact written to marketing_messages M-6 fails; with the reach filters dropped M-4 fails; with
-- the window check dropped M-12 fails; with the allowance call dropped M-13 fails; with the
-- unique_violation handler dropped M-15 fails; without 'unfinished_checkouts' in the claim's
-- sealed kinds M-16 fails. S4 rework: put back `status <> 'cancelled'` and M-17 P2-1 fails; the
-- old person reach and M-17 P2-2 fails; reachBy dropped and M-2 fails; the old reminder restore
-- and M-17 P3-3 fails; the account lock dropped and M-18 P3-1 fails; the record locked before
-- the reminder rows and M-18 P3-2 fails (40P01).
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
  -- Ula (unsubscribed email + phone: SMS), Nia (name only), Tess (test), Olly (open),
  -- Cleo (closed), Bo (other brand).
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
  -- Nia left only her name: still waiting, nothing to reach her by (left out, not "unsubscribed").
  PERFORM pg_temp.person('nia', 'e1', 'Nia Nameonly', NULL, NULL);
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
      'public.unfinished_checkout_message_replay(uuid, uuid, uuid, uuid)',
      'public.biz_marketing_unfinished_send_audience_v1(uuid, uuid, integer)',
      'public.unfinished_checkout_message_begin(uuid, uuid, text)',
      'public.unfinished_checkout_message_finish(uuid, boolean, text)', 'public.unfinished_checkout_message_finalize(uuid)',
      'public.unfinished_checkout_message_group_totals(uuid)',
      'public.unfinished_checkout_reach(uuid)', 'public.unfinished_checkout_best_method(uuid, text[])',
      'public.unfinished_checkout_waiting_pool(uuid, uuid[])', 'public.unfinished_checkout_message_pool(uuid, uuid[])',
      'public.unfinished_checkout_recently_messaged(uuid)', 'public.unfinished_checkout_host_message_window()',
      'public.unfinished_checkout_budget_ok(uuid, text)',
      'public.unfinished_checkout_host_sends_this_month(uuid, text)',
      'public.unfinished_checkout_host_groups_this_week(uuid)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('service_role', f, 'EXECUTE'),
      'M-0 ' || f || ' is service role only');
  END LOOP;
  PERFORM pg_temp.ok(public.unfinished_checkout_host_message_window() = interval '24 hours',
    'M-0 the per-person window is one named setting, 24 hours (pending Seth)');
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
      = ARRAY['byEmail','byPush','bySms','eventTitle','flagOn','leftOut','personName','reachable','reachBy',
              'recentlyMessaged','unsubscribed','waiting'],
    'M-2 the quote is an exact list of counts (no person, no contact key)');
  v_text := lower(q::text);
  PERFORM pg_temp.ok(v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900' AND v_text !~ '2025550',
    'M-2 no seeded email or phone in the quote');
  PERFORM pg_temp.ok((q->>'waiting')::int = 8 AND (q->>'byPush')::int = 1 AND (q->>'byEmail')::int = 2
      AND (q->>'bySms')::int = 2 AND (q->>'reachable')::int = 5 AND (q->>'recentlyMessaged')::int = 0
      AND q->>'eventTitle' = 'Rooftop Supper',
    'M-2 8 still waiting: 1 by push, 2 by email, 2 by SMS, so Message all 5 (test, open and closed not counted) (SC-F1)');
  PERFORM pg_temp.ok((q->>'unsubscribed')::int = 2 AND (q->>'leftOut')::int = 3,
    'M-2 2 unsubscribed are left out (the subline k); with Nia (no contact) 3 are left out in all');
  -- S4 test P2-3: every method each reachable person can get (best first), so the composer's
  -- Review counts only the people the methods left on reach.
  PERFORM pg_temp.ok(q->'reachBy' = '{"push+email": 1, "email+sms": 1, "email": 1, "sms": 2}'::jsonb,
    'M-17 reachBy: Pia push+email, Ken email+sms, Sam email, Pat and Ula sms (Bisi, Stu, Nia none)');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('ken')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 1 AND (one->>'byEmail')::int = 1 AND (one->>'byPush')::int = 0
      AND (one->>'bySms')::int = 0 AND (one->>'reachable')::int = 1 AND one->>'personName' = 'Ken Example',
    'M-2 one person: their name and only their best method');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('tess')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 0 AND one->>'personName' IS NULL,
    'M-2 a test checkout is never a Message recipient, even by id');
  one := public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1'), ARRAY[pg_temp.u('bo')]);
  PERFORM pg_temp.ok((one->>'waiting')::int = 0, 'M-2 another event''s person is not counted on this event');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_marketing_unfinished_quote_v1(%L, %L)',
      pg_temp.u('e1'), '{}'::uuid[])) = '22023', 'M-2 an empty id list is refused');
END
$m2$;
RESET ROLE;
-- The usage read is service role (marketing-send asks it for the actor).
DO $m2b$
DECLARE u jsonb;
BEGIN
  u := public.biz_brand_blast_usage_v1(pg_temp.u('em'), pg_temp.u('brand'));
  PERFORM pg_temp.ok(lower(u::text) !~ 'm4928-guest\.com' AND lower(u::text) !~ '7700900'
      AND NOT (u ?| ARRAY['email','phone','contact']),
    'M-6 the Blast usage (now counting Message sends) carries no contact');
END
$m2b$;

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
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('mm'), pg_temp.u('e1'), pg_temp.u('g_x'),
      jsonb_build_object('email', jsonb_build_object('subject', 'x', 'body', 'ok'), 'sms', jsonb_build_object('body', repeat('x', 321)))))
      = '22023' AND NOT EXISTS (SELECT 1 FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_x')),
    'M-9 one bad method refuses the whole Message before anything is written');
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
                       WHERE campaign_group_id = pg_temp.u('g_all')) = 3
      AND (SELECT bool_and(x->>'status' = 'sending') FROM jsonb_array_elements(r2->'campaigns') x)
      AND jsonb_array_length(r2->'campaigns') = 3,
    'M-9 a repeated request is a replay that answers every campaign with its status (sending: continue it)');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('owner'), pg_temp.u('e1'), pg_temp.u('g_all'), v_methods)) = '42501',
    'M-9 another author cannot replay someone else''s group');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)',
      pg_temp.u('mm'), pg_temp.u('eb'), pg_temp.u('g_all'), v_methods)) = '42501',
    'M-9 a request id cannot be replayed onto another event');
  PERFORM pg_temp.ok(pg_temp.state_of(format(
      'INSERT INTO public.marketing_audiences(account_id, brand_id, name, query_definition, is_system_generated) VALUES (%L, %L, %L, %L, true)',
      pg_temp.u('mm'), pg_temp.u('brand'), 'x', jsonb_build_object('kind', 'unfinished_checkouts', 'brand_id', pg_temp.u('brand')::text,
        'event_id', pg_temp.u('e1')::text, 'unfinished_ids', NULL, 'emails', '[]'::jsonb))) = '23514',
    'M-9 the audience kind takes no other key (no contact list can ride on it)');
END
$m9$;

-- M-3 / M-4 one method per person by priority; exclusions ---------------------------------------
DO $m3$
DECLARE c_push uuid; c_email uuid; c_sms uuid; p jsonb; e jsonb; s jsonb; v_methods jsonb; v_first jsonb; v_page jsonb;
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
  PERFORM pg_temp.ok(NOT (p ? pg_temp.u('nia')::text OR e ? pg_temp.u('nia')::text OR s ? pg_temp.u('nia')::text),
    'M-4 Nia left no contact: nobody to send to');
  PERFORM pg_temp.ok(NOT (s ? pg_temp.u('tess')::text OR e ? pg_temp.u('tess')::text OR e ? pg_temp.u('olly')::text
      OR e ? pg_temp.u('cleo')::text OR e ? pg_temp.u('bo')::text),
    'M-4 test, open, closed and other-brand people are never recipients');
  PERFORM pg_temp.ok((SELECT r->>'email' FROM public.biz_marketing_unfinished_send_audience_v1(c_email) r
                       WHERE r->>'unfinishedId' = pg_temp.u('ken')::text) = 'ken@m4928-guest.com'
      AND (SELECT r->>'phone' IS NULL AND r->>'userId' IS NULL AND r->>'clientTz' IS NULL
             FROM public.biz_marketing_unfinished_send_audience_v1(c_email) r
            WHERE r->>'unfinishedId' = pg_temp.u('ken')::text),
    'M-3 the sender gets only the address for its own method');
  -- Paging: one at a time in id order, the cursor moves past each person.
  SELECT r INTO v_first FROM public.biz_marketing_unfinished_send_audience_v1(c_email, NULL, 1) r;
  SELECT COALESCE(jsonb_agg(r->>'unfinishedId'), '[]'::jsonb) INTO v_page
    FROM public.biz_marketing_unfinished_send_audience_v1(c_email, (v_first->>'unfinishedId')::uuid, 1) r;
  PERFORM pg_temp.ok(v_first->>'unfinishedId' = LEAST(pg_temp.u('ken'), pg_temp.u('sam'))::text
      AND v_page = jsonb_build_array(GREATEST(pg_temp.u('ken'), pg_temp.u('sam'))::text),
    'M-3 the resolver pages in id order after a cursor (the sender works in batches)');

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
DECLARE c_email uuid; c_sms uuid; r jsonb; r2 jsonb; s jsonb;
BEGIN
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';

  -- Sam: claimed, sent.
  r := public.unfinished_checkout_message_begin(c_email, pg_temp.u('sam'), pg_temp.hash('sam'));
  PERFORM pg_temp.ok(r ? 'ledgerId' AND r ? 'messageId', 'M-8 Sam is claimed for this group');
  s := public.unfinished_checkout_message_begin(c_email, pg_temp.u('sam'), pg_temp.hash('sam2'));
  PERFORM pg_temp.ok(s->>'skipped' = 'already_in_group' AND NOT (s ? 'ledgerId')
      AND (SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('sam') AND kind = 'host_message') = 1,
    'M-8 a second claim in the same group is refused (one message per person per group)');
  s := public.unfinished_checkout_message_begin(c_sms, pg_temp.u('sam'), pg_temp.hash('sam3'));
  PERFORM pg_temp.ok(s ? 'skipped' AND NOT (s ? 'ledgerId'),
    'M-8 the SMS campaign of the group cannot claim Sam either');
  PERFORM pg_temp.ok(NOT (pg_temp.recipients(c_email) ? pg_temp.u('sam')::text),
    'M-8 a person already messaged in the group is no longer resolved (a replay continues after them)');
  PERFORM pg_temp.ok((SELECT state FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('sam') AND kind = 'reminder_1')
      = 'skipped_host_message', 'M-7 Sam''s next automatic reminder is skipped (SC-F4)');
  PERFORM pg_temp.ok((SELECT resume_expires_at > now() + interval '71 hours' FROM public.unfinished_checkouts WHERE id = pg_temp.u('sam')),
    'M-7 Sam''s Finish booking link lives 72 hours');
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
  VALUES (pg_temp.u('o_ken'), pg_temp.u('e1'), 'Ken Example', 'ken@m4928-guest.com', '+12025550499', 2600, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  s := public.unfinished_checkout_message_begin(c_email, pg_temp.u('ken'), pg_temp.hash('ken'));
  PERFORM pg_temp.ok(s->>'skipped' IN ('not_waiting', 'paid')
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
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_recently_messaged(pg_temp.u('pat')),
    'M-12 a failed text does not use the person''s window (they were not messaged)');
  PERFORM pg_temp.ok((public.unfinished_checkout_resume('never-a-real-token-but-long-enough-000000'))->>'expired' = 'true',
    'M-7 an unknown token stays expired');
END
$m5$;

-- M-6 host reads after the send ---------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $m6$
DECLARE v_text text; v_rows integer; v_ok boolean;
BEGIN
  SELECT count(*), lower(COALESCE(string_agg(to_jsonb(x)::text, ','), '')),
         bool_and(x.recipient_email IS NULL AND x.status IS NOT NULL AND x.id IS NOT NULL)
    INTO v_rows, v_text, v_ok
    FROM public.biz_marketing_campaign_messages_v1(
      ARRAY(SELECT id FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all'))) x;
  PERFORM pg_temp.ok(v_rows = 2 AND v_ok,
    'M-6 the campaign report renders the recipient_ref rows (id and status) with no email (SC-F5)');
  PERFORM pg_temp.ok(v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900' AND v_text !~ '2025550',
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
  -- The report's "Didn't get it" list (#4892) renders the failed text with no contact.
  SELECT count(*), lower(COALESCE(string_agg(to_jsonb(x)::text, ','), '')) INTO v_rows, v_text
    FROM public.biz_campaign_not_delivered_v1(
      (SELECT id FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms')) x;
  PERFORM pg_temp.ok(v_rows = 1 AND v_text !~ 'm4928-guest\.com' AND v_text !~ '7700900',
    'M-6 the report''s not-reached list shows the failed text without an email or phone (SC-F5)');
  PERFORM pg_temp.ok(pg_temp.state_of('SELECT 1 FROM public.unfinished_checkout_messages LIMIT 1') = '42501',
    'M-6 the ledger is not readable by a host');
END
$m6$;
RESET ROLE;

-- M-7 D9: a host message counts as a reminder for recovered ----------------------------------
DO $m7$
BEGIN
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_sam'), pg_temp.u('e1'), 'Sam Placeholder', 'sam@m4928-guest.com', '+12025550498', 2600, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((SELECT status = 'paid' AND recovered AND recovered_minor = 2600 FROM public.unfinished_checkouts
                       WHERE id = pg_temp.u('sam')),
    'M-7 Sam paid after the host''s message: recovered (Q5, D9)');
  PERFORM pg_temp.ok((SELECT status = 'paid' AND NOT recovered FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')),
    'M-7 Ken paid before any message: not recovered');
END
$m7$;

-- M-12 one host message per person per window, across groups ------------------------------------
DO $m12$
DECLARE c_sms_all uuid; r jsonb; s jsonb;
BEGIN
  SELECT id INTO c_sms_all FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';
  -- Ula is texted in g_all.
  r := public.unfinished_checkout_message_begin(c_sms_all, pg_temp.u('ula'), pg_temp.hash('ula'));
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, true, NULL);
  PERFORM pg_temp.ok(public.unfinished_checkout_recently_messaged(pg_temp.u('ula')), 'M-12 Ula was messaged just now');
  -- The host (or a retry with a NEW request id) sends again: g_sms is another group.
  PERFORM pg_temp.ok(NOT (pg_temp.recipients(pg_temp.u('g_sms')) ? pg_temp.u('ula')::text),
    'M-12 another group no longer resolves Ula');
  s := public.unfinished_checkout_message_begin(pg_temp.u('g_sms'), pg_temp.u('ula'), pg_temp.hash('ula-again'));
  PERFORM pg_temp.ok(s->>'skipped' = 'recently_messaged'
      AND (SELECT count(*) FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('ula')
            AND kind = 'host_message') = 1,
    'M-12 a second group cannot message Ula inside the window (no one is messaged twice by a retry)');
  -- A second record of the same person (same phone) on the event is covered too.
  PERFORM pg_temp.person('ula2', 'e1', 'Ula Again', NULL, '+447700900403', 'closed');
  PERFORM pg_temp.ok(public.unfinished_checkout_recently_messaged(pg_temp.u('ula2')),
    'M-12 the window follows the person (same phone), not only the record');
END
$m12$;
SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
SELECT pg_temp.ok((q->>'recentlyMessaged')::int = 1 AND (q->>'bySms')::int = 1 AND (q->>'byPush')::int = 1
    AND (q->>'reachable')::int = 2 AND (q->>'waiting')::int = 6,
  'M-12 the quote counts Ula out (recentlyMessaged 1): of 6 waiting, Message all reaches Pia and Pat')
  FROM (SELECT public.biz_marketing_unfinished_quote_v1(pg_temp.u('e1')) AS q) x;
RESET ROLE;
DO $m12b$
BEGIN
  -- After the window, Ula can be messaged again.
  UPDATE public.unfinished_checkout_messages SET sent_at = now() - public.unfinished_checkout_host_message_window() - interval '1 minute'
   WHERE unfinished_id = pg_temp.u('ula') AND kind = 'host_message';
  PERFORM pg_temp.ok(pg_temp.recipients(pg_temp.u('g_sms')) ? pg_temp.u('ula')::text,
    'M-12 after the window Ula is resolved again');
  -- Put her back inside the window for the blocks below.
  UPDATE public.unfinished_checkout_messages SET sent_at = now()
   WHERE unfinished_id = pg_temp.u('ula') AND kind = 'host_message';
END
$m12b$;

-- M-13 the Blast allowance counts Message sends and holds the blast_cap lock ---------------------
DO $m13$
DECLARE u jsonb; s jsonb; r jsonb; v_key bigint; v_before integer;
BEGIN
  u := public.biz_brand_blast_usage_v1(pg_temp.u('owner'), pg_temp.u('brand'));
  PERFORM pg_temp.ok(public.unfinished_checkout_host_sends_this_month(pg_temp.u('brand'), 'sms') = 1
      AND public.unfinished_checkout_host_sends_this_month(pg_temp.u('brand'), 'email') = 1
      AND (u->>'smsUsed')::int >= 1 AND (u->>'emailUsed')::int >= 1,
    'M-13 a sent Message text and email count in smsUsed and emailUsed (Pat''s failed text does not)');
  PERFORM pg_temp.ok((u->>'blastsThisWeek')::int = 1,
    'M-13 the Message all group that reached people is one Blast this week');
  -- A cap of 1 text a month (already used by Ula): Pat's text is not claimed.
  INSERT INTO public.brand_messaging_limits(brand_id, email_monthly, sms_monthly, push_monthly, week_warning_at, reason)
  VALUES (pg_temp.u('brand'), 1, 1, NULL, 3, 'm4928 budget test');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.biz_assert_brand_blast_allowance_v1(%L, ''sms'', 1)', pg_temp.u('brand')))
      = 'P0001' AND pg_temp.state_of(format('SELECT public.biz_assert_brand_blast_allowance_v1(%L, ''email'', 1)', pg_temp.u('brand')))
      = 'P0001',
    'M-13 the Blast allowance itself counts the Message text and email (a Blast is refused at the cap)');
  SELECT count(*) INTO v_before FROM public.unfinished_checkout_messages WHERE campaign_group_id = pg_temp.u('g_sms');
  s := public.unfinished_checkout_message_begin(pg_temp.u('g_sms'), pg_temp.u('pat'), pg_temp.hash('pat-b'));
  PERFORM pg_temp.ok(s->>'skipped' = 'allowance'
      AND (SELECT count(*) FROM public.unfinished_checkout_messages WHERE campaign_group_id = pg_temp.u('g_sms')) = v_before,
    'M-13 with the month''s texts used up, no Message text is claimed (the host''s SMS credit)');
  -- The claim takes the same advisory lock every Blast takes for the brand and method: shown on
  -- the other brand, whose email lock nothing in this transaction has taken yet.
  INSERT INTO public.brand_messaging_limits(brand_id, email_monthly, sms_monthly, push_monthly, week_warning_at, reason)
  VALUES (pg_temp.u('brand_b'), 1000, 1000, NULL, 3, 'm4928 lock test');
  v_key := hashtextextended('blast_cap:' || pg_temp.u('brand_b')::text || ':email', 3682);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_locks l
                              WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid()
                                AND l.classid::bigint = ((v_key >> 32) & 4294967295)
                                AND l.objid::bigint = (v_key & 4294967295)),
    'M-13 before the claim this transaction holds no blast_cap lock for the other brand''s email');
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('other'), pg_temp.u('eb'), NULL, pg_temp.u('g_bo'),
    jsonb_build_object('email', jsonb_build_object('subject', 'Still waiting', 'body', 'Hi {first_name} {finish_link}')));
  r := public.unfinished_checkout_message_begin(pg_temp.u('g_bo'), pg_temp.u('bo'), pg_temp.hash('bo'));
  PERFORM pg_temp.ok(r ? 'ledgerId' AND EXISTS (SELECT 1 FROM pg_locks l
                              WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
                                AND l.classid::bigint = ((v_key >> 32) & 4294967295)
                                AND l.objid::bigint = (v_key & 4294967295)),
    'M-13 the claim holds blast_cap:<brand>:email to the end of its transaction (the Blast path''s lock)');
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, false, 'm4928 lock test');
  DELETE FROM public.brand_messaging_limits WHERE brand_id = pg_temp.u('brand') AND reason = 'm4928 budget test';
END
$m13$;

-- M-14 push carries no token ------------------------------------------------------------------
DO $m14$
DECLARE c_push uuid; r jsonb; v_exp timestamptz;
BEGIN
  SELECT id INTO c_push FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'push';
  SELECT resume_expires_at INTO v_exp FROM public.unfinished_checkouts WHERE id = pg_temp.u('pia');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.unfinished_checkout_message_begin(%L, %L, %L)',
      c_push, pg_temp.u('pia'), pg_temp.hash('pia'))) = '22023', 'M-14 a push claim refuses a token');
  r := public.unfinished_checkout_message_begin(c_push, pg_temp.u('pia'), NULL);
  PERFORM pg_temp.ok(r ? 'ledgerId' AND r->'messageId' = 'null'::jsonb
      AND (SELECT resume_token_hash IS NULL FROM public.unfinished_checkout_messages WHERE id = (r->>'ledgerId')::uuid)
      AND (SELECT resume_expires_at IS NOT DISTINCT FROM v_exp FROM public.unfinished_checkouts WHERE id = pg_temp.u('pia')),
    'M-14 push is claimed with no token, no marketing_messages row and no link extension');
  PERFORM pg_temp.ok(pg_temp.state_of(format('SELECT public.unfinished_checkout_message_begin(%L, %L, NULL)',
      (SELECT id FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email'),
      pg_temp.u('pat'))) = '22023', 'M-14 an email or SMS claim needs its token');
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, true, NULL);
END
$m14$;

-- M-10 finalize and the group totals -----------------------------------------------------------
DO $m10$
DECLARE c_email uuid; c_sms uuid; c_push uuid; t jsonb; r jsonb; v text;
BEGIN
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'sms';
  SELECT id INTO c_push FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_all') AND channel = 'push';
  v := public.unfinished_checkout_message_finalize(c_email);
  PERFORM pg_temp.ok(v = 'sent'
      AND (SELECT status = 'sent' AND recipient_count = 1 AND sent_at IS NOT NULL FROM public.marketing_campaigns WHERE id = c_email),
    'M-10 the email campaign closes sent with the one person it reached');
  v := public.unfinished_checkout_message_finalize(c_sms);
  PERFORM pg_temp.ok(v = 'sent'
      AND (SELECT recipient_count = 1 FROM public.marketing_campaigns WHERE id = c_sms),
    'M-10 the SMS campaign: Pat failed, Ula reached: sent with 1');
  t := public.unfinished_checkout_message_group_totals(pg_temp.u('g_all'));
  PERFORM pg_temp.ok(t = jsonb_build_object('sent', 3, 'failed', 1,
      'byMethod', jsonb_build_object('push', 1, 'email', 1, 'sms', 1)),
    'M-10 the group totals (any run, any replay): 3 sent (1 by each method), 1 failed');
  -- A group whose every person was dropped before a try: cancelled, never a failed Blast.
  v := public.unfinished_checkout_message_finalize(pg_temp.u('g_sms'));
  PERFORM pg_temp.ok(v = 'cancelled'
      AND (SELECT status = 'cancelled' AND recipient_count = 0 AND failure_reason = 'no_one_to_message'
             FROM public.marketing_campaigns WHERE id = pg_temp.u('g_sms')),
    'M-10 a Message that reached nobody (everyone dropped) closes cancelled, not failed');
  -- A group where every try failed at the provider: failed (the host should see it).
  r := public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), ARRAY[pg_temp.u('pat')],
         pg_temp.u('g_pat'), jsonb_build_object('sms', jsonb_build_object('body', 'Finish: {finish_link}')));
  r := public.unfinished_checkout_message_begin(pg_temp.u('g_pat'), pg_temp.u('pat'), pg_temp.hash('pat-c'));
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, false, 'provider_failed');
  v := public.unfinished_checkout_message_finalize(pg_temp.u('g_pat'));
  PERFORM pg_temp.ok(v = 'failed'
      AND (SELECT failure_reason = 'all_sends_failed' FROM public.marketing_campaigns WHERE id = pg_temp.u('g_pat')),
    'M-10 a Message where every send failed closes failed (all_sends_failed)');
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_campaigns WHERE id = c_email) = 'sent'
      AND (public.unfinished_checkout_message_begin(c_email, pg_temp.u('pat'), pg_temp.hash('pat-d')))->>'skipped' = 'campaign_closed',
    'M-10 a closed campaign claims nobody');
END
$m10$;

-- M-16 the Blast dispatcher never takes a Message campaign; a stale one is closed ------------------
DO $m16$
DECLARE v_n integer; v_at timestamptz; s jsonb;
BEGIN
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), ARRAY[pg_temp.u('nia')],
    pg_temp.u('g_stale'), jsonb_build_object('email', jsonb_build_object('subject', 'Still waiting', 'body', 'Hi {finish_link}')));
  INSERT INTO public.marketing_messages(campaign_id, recipient_ref, channel, status)
  VALUES (pg_temp.u('g_stale'), pg_temp.u('nia'), 'email', 'queued');
  UPDATE public.marketing_campaigns SET updated_at = now() - interval '20 minutes' WHERE id = pg_temp.u('g_stale');
  SELECT count(*) INTO v_n FROM public.mkt_claim_campaigns(10, pg_temp.u('g_stale'));
  PERFORM pg_temp.ok(v_n = 0
      AND (SELECT status FROM public.marketing_campaigns WHERE id = pg_temp.u('g_stale')) = 'sending'
      AND (SELECT status FROM public.marketing_messages WHERE campaign_id = pg_temp.u('g_stale')) = 'queued',
    'M-16 the Blast cron''s reclaim never takes a Message campaign, however long it has been sending');
  SELECT count(*) INTO v_n FROM public.mkt_claim_campaigns(50, NULL) c
   WHERE c.audience_id IN (SELECT a.id FROM public.marketing_audiences a WHERE a.query_definition->>'kind' = 'unfinished_checkouts');
  PERFORM pg_temp.ok(v_n = 0, 'M-16 nor any other Message campaign');
  -- Heartbeat: a claim on a campaign marks it as being worked on.
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), ARRAY[pg_temp.u('pia')],
    pg_temp.u('g_hb'), jsonb_build_object('push', jsonb_build_object('title', '{event}', 'body', 'Tap to finish.')));
  UPDATE public.marketing_campaigns SET updated_at = now() - interval '20 minutes' WHERE id = pg_temp.u('g_hb');
  s := public.unfinished_checkout_message_begin(pg_temp.u('g_hb'), pg_temp.u('pia'), NULL);
  SELECT updated_at INTO v_at FROM public.marketing_campaigns WHERE id = pg_temp.u('g_hb');
  PERFORM pg_temp.ok(s->>'skipped' = 'recently_messaged' AND v_at > now() - interval '1 minute',
    'M-16 a claim heartbeats its campaign (a send in progress is never taken for abandoned)');
  -- The next Message on the brand closes one left sending for 15 minutes.
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('e1'), ARRAY[pg_temp.u('pat')],
    pg_temp.u('g_next'), jsonb_build_object('sms', jsonb_build_object('body', 'Finish: {finish_link}')));
  PERFORM pg_temp.ok((SELECT status FROM public.marketing_campaigns WHERE id = pg_temp.u('g_stale')) = 'cancelled'
      AND (SELECT status FROM public.marketing_campaigns WHERE id = pg_temp.u('g_hb')) = 'sending',
    'M-16 the next Message closes one left part way (cancelled: nobody reached), and not one in progress');
END
$m16$;

-- M-11 carried: test checkouts never count as recovered ------------------------------------------
DO $m11$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_tess'), pg_temp.u('e1'), 'Tess Test', 'tess@m4928-guest.com', '+12025550497', 9900, 'USD', 'online_card',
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

-- M-17 (S4 rework) -----------------------------------------------------------------------------
--   P2-1 an allowance stop on email (its campaign closed 'cancelled') never hands that method's
--        people to SMS in the same group: only a method the host switched off falls through
--   P2-2 the person's reach is the Message reach (a STOP reply removes SMS); 'unsubscribed' means
--        "left a contact, and nothing reaches them", before Reminders stopped; the page's k and
--        the rows' chips agree
--   P3-3 a Message that fails after the person paid leaves their reminder skipped
DO $m17fix$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (pg_temp.u('brand_r'), pg_temp.u('owner'), 'Lantern Room M4928 R', 'm4928-brand-r', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand_r'), pg_temp.u('owner'), 'brand_owner', now()),
         (pg_temp.u('brand_r'), pg_temp.u('mm'), 'marketing_manager', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('er'), pg_temp.u('brand_r'), 'Rework Night', 'm4928-er', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (pg_temp.u('er'), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true);
  PERFORM set_config('session_replication_role', 'origin', true);
  -- Ada: email and phone (best: email). Ben: phone only (SMS). Cy: email, with a reminder due.
  -- Dee: email, and her phone replied STOP. Eve: phone only, replied STOP. Fay: phone only,
  -- replied STOP, and the host stopped her reminders.
  PERFORM pg_temp.person('r_ada', 'er', 'Ada Both', 'ada@m4928-guest.com', '+447700900411');
  PERFORM pg_temp.person('r_ben', 'er', 'Ben Phone', NULL, '+447700900412');
  PERFORM pg_temp.person('r_cy', 'er', 'Cy Email', 'cy@m4928-guest.com', NULL);
  PERFORM pg_temp.person('r_dee', 'er', 'Dee Stop', 'dee@m4928-guest.com', '+447700900414');
  PERFORM pg_temp.person('r_eve', 'er', 'Eve Stop', NULL, '+447700900415');
  PERFORM pg_temp.person('r_fay', 'er', 'Fay Stop', NULL, '+447700900416');
  UPDATE public.unfinished_checkouts SET reminders_on = false, reminders_stopped_at = now() WHERE id = pg_temp.u('r_fay');
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES ('+447700900414', 'sms', 'all', 'stop_keyword'),
         ('+447700900415', 'sms', 'all', 'stop_keyword'),
         ('+447700900416', 'sms', 'marketing', 'stop_keyword');
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at)
  VALUES (pg_temp.u('r_cy'), 'reminder_1', 'email', 'scheduled', now() + interval '20 minutes');
END
$m17fix$;

DO $m17a$
DECLARE c_email uuid; c_sms uuid; s jsonb;
BEGIN
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('er'),
    ARRAY[pg_temp.u('r_ada'), pg_temp.u('r_ben')], pg_temp.u('g_r1'),
    jsonb_build_object('email', jsonb_build_object('subject', 'Still waiting', 'body', 'Hi {finish_link}'),
                       'sms', jsonb_build_object('body', 'Finish: {finish_link}')));
  SELECT id INTO c_email FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_r1') AND channel = 'email';
  SELECT id INTO c_sms FROM public.marketing_campaigns WHERE campaign_group_id = pg_temp.u('g_r1') AND channel = 'sms';
  PERFORM pg_temp.ok(pg_temp.recipients(c_email) = jsonb_build_object(pg_temp.u('r_ada')::text, 'email')
      AND pg_temp.recipients(c_sms) = jsonb_build_object(pg_temp.u('r_ben')::text, 'sms'),
    'M-17 P2-1 Ada (email and phone) is the email campaign''s, Ben the SMS campaign''s');
  -- The month's emails are used up: Ada's email is refused, and with nobody tried the email
  -- campaign closes 'cancelled' (what the send does at an allowance stop).
  INSERT INTO public.brand_messaging_limits(brand_id, email_monthly, sms_monthly, push_monthly, week_warning_at, reason)
  VALUES (pg_temp.u('brand_r'), 0, 1000, NULL, 3, 'm4928 rework allowance');
  s := public.unfinished_checkout_message_begin(c_email, pg_temp.u('r_ada'), pg_temp.hash('ada'));
  PERFORM pg_temp.ok(s->>'skipped' = 'allowance', 'M-17 P2-1 the email allowance stops Ada''s email');
  PERFORM pg_temp.ok(public.unfinished_checkout_message_finalize(c_email) = 'cancelled',
    'M-17 P2-1 the email campaign closes cancelled (nobody tried)');
  PERFORM pg_temp.ok(pg_temp.recipients(c_sms) = jsonb_build_object(pg_temp.u('r_ben')::text, 'sms'),
    'M-17 P2-1 the SMS campaign still resolves only Ben: Ada is not handed to SMS by the allowance stop');
  s := public.unfinished_checkout_message_begin(c_sms, pg_temp.u('r_ada'), pg_temp.hash('ada-sms'));
  PERFORM pg_temp.ok(s->>'skipped' = 'not_reachable'
      AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages WHERE unfinished_id = pg_temp.u('r_ada') AND kind = 'host_message'),
    'M-17 P2-1 and an SMS claim for Ada is refused (email is still her method in this group)');
  DELETE FROM public.brand_messaging_limits WHERE brand_id = pg_temp.u('brand_r');
END
$m17a$;

DO $m17b$
DECLARE r jsonb;
BEGIN
  -- P3-3: Cy's email is claimed (her reminder skipped), she pays, then the provider fails.
  PERFORM public.unfinished_checkout_message_prepare(pg_temp.u('mm'), pg_temp.u('er'), ARRAY[pg_temp.u('r_cy')],
    pg_temp.u('g_r2'), jsonb_build_object('email', jsonb_build_object('subject', 'Still waiting', 'body', 'Hi {finish_link}')));
  r := public.unfinished_checkout_message_begin(pg_temp.u('g_r2'), pg_temp.u('r_cy'), pg_temp.hash('cy'));
  PERFORM pg_temp.ok(r ? 'ledgerId' AND (SELECT state FROM public.unfinished_checkout_messages
                                          WHERE unfinished_id = pg_temp.u('r_cy') AND kind = 'reminder_1') = 'skipped_host_message',
    'M-17 P3-3 Cy is claimed and her reminder skipped');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents,
    currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_cy'), pg_temp.u('er'), 'Cy Email', 'cy@m4928-guest.com', '+12025550488', 2600, 'USD',
          'online_card', 'paid', 'online_checkout', false, now());
  PERFORM public.unfinished_checkout_message_finish((r->>'ledgerId')::uuid, false, 'provider_failed');
  PERFORM pg_temp.ok((SELECT state FROM public.unfinished_checkout_messages
                       WHERE unfinished_id = pg_temp.u('r_cy') AND kind = 'reminder_1') = 'skipped_host_message'
      AND (SELECT state FROM public.unfinished_checkout_messages WHERE id = (r->>'ledgerId')::uuid) = 'failed',
    'M-17 P3-3 a failed Message after Cy paid leaves her reminder skipped (it is not put back to scheduled)');
END
$m17b$;

SELECT pg_temp.as_user(pg_temp.u('mm'));
SET LOCAL ROLE authenticated;
DO $m17c$
DECLARE q jsonb; rows jsonb; v_unsub_rows integer;
BEGIN
  rows := public.biz_unfinished_checkouts_list(pg_temp.u('er'))->'rows';
  PERFORM pg_temp.ok((SELECT x->'reachableBy' FROM jsonb_array_elements(rows) x WHERE x->>'id' = pg_temp.u('r_dee')::text)
      = '["email"]'::jsonb
      AND (SELECT x->>'status' FROM jsonb_array_elements(rows) x WHERE x->>'id' = pg_temp.u('r_dee')::text) <> 'unsubscribed',
    'M-17 P2-2 Dee replied STOP: the sheet offers her email only, never SMS');
  PERFORM pg_temp.ok((SELECT x->'reachableBy' = '[]'::jsonb AND x->>'status' = 'unsubscribed'
                        FROM jsonb_array_elements(rows) x WHERE x->>'id' = pg_temp.u('r_eve')::text),
    'M-17 P2-2 Eve replied STOP and left no email: no method (no Message on her sheet), chip Unsubscribed');
  PERFORM pg_temp.ok((SELECT x->>'status' FROM jsonb_array_elements(rows) x WHERE x->>'id' = pg_temp.u('r_fay')::text)
      = 'unsubscribed',
    'M-17 P2-2 Fay (STOP, reminders stopped) shows Unsubscribed, as the page''s count has her');
  q := public.biz_marketing_unfinished_quote_v1(pg_temp.u('er'));
  SELECT count(*) INTO v_unsub_rows FROM jsonb_array_elements(rows) x WHERE x->>'status' = 'unsubscribed';
  PERFORM pg_temp.ok((q->>'unsubscribed')::int = 2 AND v_unsub_rows = 2,
    'M-17 P2-2 the page''s "{k} unsubscribed" (2: Eve, Fay) equals the rows marked Unsubscribed');
  PERFORM pg_temp.ok(q->'reachBy' = '{"email+sms": 1, "sms": 1, "email": 1}'::jsonb
      AND (q->>'reachable')::int = 3,
    'M-17 P2-3 reachBy: Ada email+sms, Ben sms, Dee email (Cy paid; STOP never counts as SMS)');
END
$m17c$;
RESET ROLE;

ROLLBACK;

-- M-15 two prepares with the same request id at once (committed fixture, two sessions) ----------
-- Runs after the main transaction, so the two dblink sessions can see its rows; it removes
-- everything it made, and restores the switch, before it ends.
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE TEMP TABLE m15_flag AS
  SELECT COALESCE((SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'checkout_recovery'), false) AS was_on;
DO $m15fix$
BEGIN
  INSERT INTO auth.users(id, email) VALUES (md5('m15:mm')::uuid, 'm15-mm@m4928-staff.com');
  INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
  VALUES (md5('m15:mm')::uuid, 'm15-mm@m4928-staff.com', 'M15 Person', 'M15', 'Person') ON CONFLICT (id) DO NOTHING;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (md5('m15:brand')::uuid, md5('m15:mm')::uuid, 'Lantern Room M15', 'm15-brand', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (md5('m15:brand')::uuid, md5('m15:mm')::uuid, 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (md5('m15:e')::uuid, md5('m15:brand')::uuid, 'Race Night', 'm15-e', 'event', 'scheduled', 'public', 'UTC', 'USD');
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
END
$m15fix$;

-- The second connections reuse this psql session's own password, as #4541's race does.
\getenv m15_pw PGPASSWORD
SELECT extensions.dblink_connect('m15a', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'m15_pw'));
SELECT extensions.dblink_connect('m15b', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'m15_pw'));
CREATE TEMP TABLE m15_sql AS SELECT format(
  'SELECT public.unfinished_checkout_message_prepare(%L, %L, NULL, %L, %L)::text',
  md5('m15:mm')::uuid, md5('m15:e')::uuid, md5('m15:group')::uuid,
  '{"email":{"subject":"Still waiting","body":"Hi {first_name} {finish_link}"},"sms":{"body":"Finish: {finish_link}"}}') AS q;
-- Session A creates the group and holds its transaction open.
SELECT extensions.dblink_exec('m15a', 'BEGIN');
CREATE TEMP TABLE m15_a AS SELECT r::jsonb AS r FROM extensions.dblink('m15a', (SELECT q FROM m15_sql)) AS t(r text);
-- Session B asks for the same id: it cannot see A's rows yet, inserts the same id and waits on A.
SELECT extensions.dblink_send_query('m15b', (SELECT q FROM m15_sql));
SELECT pg_sleep(0.5);
SELECT pg_temp.ok(extensions.dblink_is_busy('m15b') = 1, 'M-15 the second prepare waits on the first (same request id)');
SELECT extensions.dblink_exec('m15a', 'COMMIT');
CREATE TEMP TABLE m15_b AS SELECT r::jsonb AS r FROM extensions.dblink_get_result('m15b') AS t(r text);
SELECT pg_temp.ok((SELECT (r->>'replay')::boolean = false FROM m15_a)
    AND (SELECT (r->>'replay')::boolean AND r->>'groupId' = md5('m15:group')::uuid::text
                AND jsonb_array_length(r->'campaigns') = 2 FROM m15_b),
  'M-15 the racing prepare hit 23505 and was answered as a replay of the same group (no 500)');
SELECT pg_temp.ok((SELECT count(*) FROM public.marketing_campaigns WHERE campaign_group_id = md5('m15:group')::uuid) = 2,
  'M-15 one group, two campaigns: nothing was created twice');
SELECT extensions.dblink_disconnect('m15a');
SELECT extensions.dblink_disconnect('m15b');

-- Clean up everything M-15 committed.
DO $m15clean$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  DELETE FROM public.marketing_campaigns WHERE campaign_group_id = md5('m15:group')::uuid;
  DELETE FROM public.marketing_audiences WHERE brand_id = md5('m15:brand')::uuid;
  DELETE FROM public.events WHERE id = md5('m15:e')::uuid;
  DELETE FROM public.brand_team_members WHERE brand_id = md5('m15:brand')::uuid;
  DELETE FROM public.brands WHERE id = md5('m15:brand')::uuid;
  DELETE FROM public.profiles WHERE id = md5('m15:mm')::uuid;
  DELETE FROM auth.users WHERE id = md5('m15:mm')::uuid;
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags SET is_enabled = (SELECT was_on FROM m15_flag) WHERE flag_key = 'checkout_recovery';
END
$m15clean$;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.brands WHERE id = md5('m15:brand')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.marketing_campaigns WHERE campaign_group_id = md5('m15:group')::uuid),
  'M-15 the committed race fixture is removed');

-- M-18 (S4 rework, committed fixture, two sessions over dblink) ----------------------------------
--   P3-1 two records under one app account, in two groups sending at once: the second claim waits
--        on the account (the push identity) and is refused as recently messaged: one push, not two
--   P3-2 a reminder send and a Message claim on the same person at once finish without a
--        deadlock (40P01): both take the reminder row before the record
CREATE TEMP TABLE m18_flags AS
  SELECT f.flag_key, f.is_enabled FROM public.feature_flags f WHERE f.flag_key IN ('checkout_recovery', 'BRAND_FORMS_PUSH');
DO $m18fix$
BEGIN
  INSERT INTO auth.users(id, email) VALUES (md5('m18:mm')::uuid, 'm18-mm@m4928-staff.com'),
                                           (md5('m18:app')::uuid, 'm18-app@m4928-staff.com');
  INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
  VALUES (md5('m18:mm')::uuid, 'm18-mm@m4928-staff.com', 'M18 Person', 'M18', 'Person'),
         (md5('m18:app')::uuid, 'm18-app@m4928-staff.com', 'M18 App', 'M18', 'App') ON CONFLICT (id) DO NOTHING;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency)
  VALUES (md5('m18:brand')::uuid, md5('m18:mm')::uuid, 'Lantern Room M18', 'm18-brand', 'USD');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (md5('m18:brand')::uuid, md5('m18:mm')::uuid, 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (md5('m18:e')::uuid, md5('m18:brand')::uuid, 'Lock Night', 'm18-e', 'event', 'scheduled', 'public', 'UTC', 'USD');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  VALUES (md5('m18:e')::uuid, now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true);
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO public.feature_flags(flag_key, is_enabled, description)
  VALUES ('BRAND_FORMS_PUSH', true, 'm4928 m18 fixture') ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  INSERT INTO public.brand_form_push_capable(user_id, platform, app_version, screen_version, last_seen_at)
  VALUES (md5('m18:app')::uuid, 'ios', '1.31.0', 1, now());
  -- Two records of one app account (two different emails), and one person with a reminder due.
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, buyer_user_id, name, email,
    cart, cart_total_minor, currency, step, surface, status, created_at, last_activity_at, unfinished_at)
  VALUES (md5('m18:x1')::uuid, md5('m18:key:x1')::uuid, md5('m18:e')::uuid, md5('m18:brand')::uuid, md5('m18:app')::uuid,
          'Xan One', 'xan1@m4928-guest.com', '{"lines":[]}'::jsonb, 2600, 'USD', 'details', 'web', 'unfinished',
          now() - interval '3 hours', now() - interval '2 hours', now() - interval '90 minutes'),
         (md5('m18:x2')::uuid, md5('m18:key:x2')::uuid, md5('m18:e')::uuid, md5('m18:brand')::uuid, md5('m18:app')::uuid,
          'Xan Two', 'xan2@m4928-guest.com', '{"lines":[]}'::jsonb, 2600, 'USD', 'details', 'web', 'unfinished',
          now() - interval '3 hours', now() - interval '2 hours', now() - interval '90 minutes'),
         (md5('m18:y')::uuid, md5('m18:key:y')::uuid, md5('m18:e')::uuid, md5('m18:brand')::uuid, NULL,
          'Yaa Remind', 'yaa@m4928-guest.com', '{"lines":[]}'::jsonb, 2600, 'USD', 'details', 'web', 'unfinished',
          now() - interval '3 hours', now() - interval '2 hours', now() - interval '90 minutes');
  INSERT INTO public.unfinished_checkout_messages(id, unfinished_id, kind, channel, state, due_at)
  VALUES (md5('m18:r1')::uuid, md5('m18:y')::uuid, 'reminder_1', 'email', 'scheduled', now() - interval '1 minute');
  PERFORM public.unfinished_checkout_message_prepare(md5('m18:mm')::uuid, md5('m18:e')::uuid, ARRAY[md5('m18:x1')::uuid],
    md5('m18:g1')::uuid, '{"push":{"title":"{event}","body":"Tap to finish."}}'::jsonb);
  PERFORM public.unfinished_checkout_message_prepare(md5('m18:mm')::uuid, md5('m18:e')::uuid, ARRAY[md5('m18:x2')::uuid],
    md5('m18:g2')::uuid, '{"push":{"title":"{event}","body":"Tap to finish."}}'::jsonb);
  PERFORM public.unfinished_checkout_message_prepare(md5('m18:mm')::uuid, md5('m18:e')::uuid, ARRAY[md5('m18:y')::uuid],
    md5('m18:g3')::uuid, '{"email":{"subject":"Still waiting","body":"Hi {finish_link}"}}'::jsonb);
END
$m18fix$;

SELECT extensions.dblink_connect('m18a', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'m15_pw'));
SELECT extensions.dblink_connect('m18b', format('dbname=%L user=%L password=%L host=127.0.0.1', current_database(), current_user, :'m15_pw'));

-- P3-1: A claims Xan One's push and holds its transaction open; B claims Xan Two's in another group.
SELECT extensions.dblink_exec('m18a', 'BEGIN');
CREATE TEMP TABLE m18_a1 AS SELECT r::jsonb AS r FROM extensions.dblink('m18a', format(
  'SELECT public.unfinished_checkout_message_begin(%L, %L, NULL)::text', md5('m18:g1')::uuid, md5('m18:x1')::uuid)) AS t(r text);
SELECT extensions.dblink_send_query('m18b', format(
  'SELECT public.unfinished_checkout_message_begin(%L, %L, NULL)::text', md5('m18:g2')::uuid, md5('m18:x2')::uuid));
SELECT pg_sleep(0.5);
SELECT pg_temp.ok(extensions.dblink_is_busy('m18b') = 1,
  'M-18 P3-1 the second group''s claim on the same app account waits on the first');
SELECT extensions.dblink_exec('m18a', 'COMMIT');
CREATE TEMP TABLE m18_b1 AS SELECT r::jsonb AS r FROM extensions.dblink_get_result('m18b') AS t(r text);
-- (an async query's result set is followed by an empty one: read it so B can be used again)
SELECT count(*) FROM extensions.dblink_get_result('m18b') AS t(r text);
SELECT pg_temp.ok((SELECT r ? 'ledgerId' FROM m18_a1) AND (SELECT r->>'skipped' = 'recently_messaged' FROM m18_b1)
    AND (SELECT count(*) FROM public.unfinished_checkout_messages m JOIN public.unfinished_checkouts u ON u.id = m.unfinished_id
          WHERE u.buyer_user_id = md5('m18:app')::uuid AND m.kind = 'host_message' AND m.state = 'sent') = 1,
  'M-18 P3-1 one app account with two records gets one push, not two');

-- P3-2: A holds Yaa's reminder row (the reminder sender's first lock) ...
SELECT extensions.dblink_exec('m18a', 'BEGIN');
SELECT * FROM extensions.dblink('m18a', format(
  'SELECT id::text FROM public.unfinished_checkout_messages WHERE id = %L FOR UPDATE', md5('m18:r1')::uuid)) AS t(id text);
-- ... B starts a Message claim on Yaa ...
SELECT extensions.dblink_send_query('m18b', format(
  'SELECT public.unfinished_checkout_message_begin(%L, %L, %L)::text', md5('m18:g3')::uuid, md5('m18:y')::uuid,
  md5('m18-yaa') || md5('m18-yaax')));
SELECT pg_sleep(0.3);
-- ... and A's reminder send goes on to lock Yaa's record. Before the fix B held the record and
-- waited on the reminder row: Postgres broke the cycle with 40P01.
CREATE TEMP TABLE m18_a2 AS SELECT r FROM extensions.dblink('m18a', format(
  'SELECT public.unfinished_checkout_begin_send(%L, %L, now() + interval ''1 day'', NULL)::text',
  md5('m18:r1')::uuid, md5('m18-r1') || md5('m18-r1x')), false) AS t(r text);
CREATE TEMP TABLE m18_a2_err AS SELECT extensions.dblink_error_message('m18a') AS e;
SELECT extensions.dblink_exec('m18a', 'COMMIT', false);
CREATE TEMP TABLE m18_b2 AS SELECT r FROM extensions.dblink_get_result('m18b', false) AS t(r text);
CREATE TEMP TABLE m18_b2_err AS SELECT extensions.dblink_error_message('m18b') AS e;
SELECT pg_temp.ok((SELECT e FROM m18_a2_err) = 'OK' AND (SELECT e FROM m18_b2_err) = 'OK',
  'M-18 P3-2 neither the reminder send nor the Message claim is aborted (no 40P01 deadlock)');
SELECT pg_temp.ok((SELECT r FROM m18_a2) = 'true'
    AND (SELECT state FROM public.unfinished_checkout_messages WHERE id = md5('m18:r1')::uuid) = 'sent',
  'M-18 P3-2 the reminder went out, and the Message claim ran after it');
SELECT extensions.dblink_disconnect('m18a');
SELECT extensions.dblink_disconnect('m18b');

-- Clean up everything M-18 committed.
DO $m18clean$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  DELETE FROM public.marketing_messages WHERE campaign_id IN (SELECT id FROM public.marketing_campaigns
    WHERE campaign_group_id IN (md5('m18:g1')::uuid, md5('m18:g2')::uuid, md5('m18:g3')::uuid));
  DELETE FROM public.unfinished_checkout_messages WHERE unfinished_id IN (md5('m18:x1')::uuid, md5('m18:x2')::uuid, md5('m18:y')::uuid);
  DELETE FROM public.marketing_campaigns
   WHERE campaign_group_id IN (md5('m18:g1')::uuid, md5('m18:g2')::uuid, md5('m18:g3')::uuid);
  DELETE FROM public.marketing_audiences WHERE brand_id = md5('m18:brand')::uuid;
  DELETE FROM public.unfinished_checkouts WHERE event_id = md5('m18:e')::uuid;
  DELETE FROM public.brand_form_push_capable WHERE user_id = md5('m18:app')::uuid;
  DELETE FROM public.event_dates WHERE event_id = md5('m18:e')::uuid;
  DELETE FROM public.events WHERE id = md5('m18:e')::uuid;
  DELETE FROM public.brand_team_members WHERE brand_id = md5('m18:brand')::uuid;
  DELETE FROM public.brands WHERE id = md5('m18:brand')::uuid;
  DELETE FROM public.profiles WHERE id IN (md5('m18:mm')::uuid, md5('m18:app')::uuid);
  DELETE FROM auth.users WHERE id IN (md5('m18:mm')::uuid, md5('m18:app')::uuid);
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE public.feature_flags f SET is_enabled = m.is_enabled FROM m18_flags m WHERE f.flag_key = m.flag_key;
  DELETE FROM public.feature_flags WHERE flag_key = 'BRAND_FORMS_PUSH' AND description = 'm4928 m18 fixture'
    AND NOT EXISTS (SELECT 1 FROM m18_flags WHERE flag_key = 'BRAND_FORMS_PUSH');
END
$m18clean$;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.brands WHERE id = md5('m18:brand')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkouts WHERE event_id = md5('m18:e')::uuid),
  'M-18 the committed lock fixture is removed');
