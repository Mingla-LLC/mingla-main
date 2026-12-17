-- MINGLA-INVARIANT: I-4928-REMIND-SEND-ONCE | issue #4928 | A reminder is marked sent only by unfinished_checkout_begin_send, which refuses (and so nothing is sent) when the person has paid, the record is not waiting, reminders are stopped, the flag is off, the message is no longer scheduled or the address already had 2 reminders for the event or 4 in 7 days (counted under one lock per address, so concurrent or same-run sends cannot pass either cap); the Finish booking token is stored only as a sha256 on the message row.
-- issue #4928 S2 — reminder emails, Finish booking tokens and the host's Checkout reminders
-- settings (20290131004928_issue_4928_unfinished_checkouts.sql). Run after the full migration
-- chain on PostgreSQL 17.
--
--   C-0  the category is registered (not transactional, email only); the remind cron is scheduled
--   C-1  claim_due claims due reminders only once (lease), with the send context; no contact for
--        anyone but the service role
--   C-2  context facts: flag, paid, sold out, sales closed (quote), unsubscribed (global / brand),
--        email suppression (can_send), host message after the previous reminder, address count
--   C-3  begin_send refuses when the flag is off, paid, stopped or already two sent; marks sent
--        with the token hash otherwise; mark_message 'failed' clears it; quiet-hours requeue
--   D-1  resume with a reminder's token returns the details and the attached live code; after
--        paying, the same token is expired; a tampered token is expired
--   G-1  settings: get/set as the owner (no contact in the answer); a scanner cannot set; another
--        brand's host is refused; another brand's code is refused; turning off cancels booked
--        reminders; the brand default is used by an event with no row
--   N-3  the save limiter's unknown bucket is separate from an address's
--   (S2 rework, tester verdict 7788562772)
--   R-1  one run with 6 due reminders for one address sends exactly 4 (P1-1, SC-C6)
--   R-2  a new record for an event whose address already had 2 reminders there is refused
--        (cap_event, across records); paid but not yet closed is refused by the paid check alone
--   R-3  the start the rules judge: started 1 h ago, starts in 90 min, a multi-date event with a
--        later date, a chosen date, a null date; a save with one chosen date records it (P1-2)
--   R-4  the code list: a scanner (rank 10) gets the settings with no codes, a marketing manager
--        (rank 20) gets them (P2-2); discounts switched off: no codes offered, a code cannot be
--        set, the send context carries no code and begin_send refuses one (P3)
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

DO $c$
DECLARE v_u uuid; v_m1 uuid; v_m2 uuid; c jsonb; n integer; ok boolean; v_tok text := 'tok_' || repeat('Z', 40);
  r jsonb; v_disc uuid := pg_temp.u('disc'); v_disc_b uuid := pg_temp.u('disc_b');
BEGIN
  -- C-0
  PERFORM pg_temp.ok((SELECT NOT is_transactional AND default_channels = ARRAY['email'] AND active
     FROM public.notification_categories WHERE key = 'unfinished_checkout_reminder'), 'C-0 category registered, not transactional, email only');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'unfinished-checkouts-remind' AND schedule = '*/5 * * * *'
     AND command LIKE '%/functions/v1/unfinished-checkout-remind%'), 'C-0 remind cron every 5 minutes, vault-invoked');

  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  -- The brand's discounts are on (a code is offered and sent only then; R-4 switches them off).
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'discounts_enabled';
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('tt'), pg_temp.u('e1'), 'General', 2500, 'USD', 100, false);
  INSERT INTO public.brand_discounts(id, brand_id, kind, code, name, value_type, value_bps, scope_kind, created_by)
  VALUES (v_disc, pg_temp.u('brand'), 'code', 'COMEBACK10', 'Come back', 'percent', 1000, 'brand', pg_temp.u('owner')),
         (v_disc_b, pg_temp.u('brand_b'), 'code', 'OTHER', 'Other', 'percent', 1000, 'brand', pg_temp.u('other'));
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, name, email, cart, cart_total_minor,
    currency, surface, status, unfinished_at, client_tz)
  VALUES (pg_temp.u('rk1'), pg_temp.u('e1'), pg_temp.u('brand'), 'Ada Obi', 'i4928-rem@i4928-guest.com',
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt'), 'qty', 2))),
    5000, 'USD', 'web', 'unfinished', now() - interval '2 hours', 'Africa/Lagos')
  RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, due_at)
  VALUES (v_u, 'reminder_1', 'email', now() - interval '1 hour') RETURNING id INTO v_m1;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, due_at)
  VALUES (v_u, 'reminder_2', 'email', now() + interval '22 hours') RETURNING id INTO v_m2;

  -- C-1
  SELECT count(*) OVER (), x INTO n, c FROM public.unfinished_checkout_claim_due(10) x;
  PERFORM pg_temp.ok(n = 1 AND c->>'messageId' = v_m1::text, 'C-1 only the due reminder is claimed');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_claim_due(10)) = 0, 'C-1 a claimed reminder is not claimed twice (lease)');
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', 'public.unfinished_checkout_claim_due(integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.unfinished_checkout_send_context(uuid)', 'EXECUTE'), 'C-1 sender functions are service-role only');
  -- C-2
  PERFORM pg_temp.ok((c->>'flagOn')::boolean AND NOT (c->>'paid')::boolean AND NOT (c->>'soldOut')::boolean
    AND c->>'quoteError' IS NULL AND (c->>'canSend')::boolean AND NOT (c->>'unsubscribed')::boolean
    AND c->>'brandName' = 'Issue 4928 Lantern' AND c->'ticketNames'->>(pg_temp.u('tt')::text) = 'General',
    'C-2 a waiting person: every fact clear (' || c::text || ')');
  UPDATE public.ticket_types SET quantity_total = 1 WHERE id = pg_temp.u('tt');
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m1)->>'soldOut')::boolean, 'C-2 two asked, one left: sold out');
  UPDATE public.ticket_types SET quantity_total = 100, sale_end_at = now() - interval '1 minute' WHERE id = pg_temp.u('tt');
  PERFORM pg_temp.ok(public.unfinished_checkout_send_context(v_m1)->>'quoteError' LIKE '%ticket_sales_ended%', 'C-2 sales closed: the quote refuses');
  UPDATE public.ticket_types SET sale_end_at = NULL WHERE id = pg_temp.u('tt');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id) VALUES ('i4928-rem@i4928-guest.com', 'email', 'brand', pg_temp.u('brand_b'));
  PERFORM pg_temp.ok(NOT (public.unfinished_checkout_send_context(v_m1)->>'unsubscribed')::boolean, 'C-2 an unsubscribe from another brand only does not count');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES ('i4928-rem@i4928-guest.com', 'email', 'global');
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m1)->>'unsubscribed')::boolean, 'C-2 a global unsubscribe counts (SC-C4)');
  DELETE FROM public.marketing_unsubscribes WHERE contact_email = 'i4928-rem@i4928-guest.com';
  INSERT INTO public.channel_suppressions(channel, scope, contact, reason) VALUES ('email', 'marketing', 'i4928-rem@i4928-guest.com', 'bounce');
  PERFORM pg_temp.ok(NOT (public.unfinished_checkout_send_context(v_m1)->>'canSend')::boolean, 'C-2 a marketing email suppression blocks (can_send)');
  DELETE FROM public.channel_suppressions WHERE contact = 'i4928-rem@i4928-guest.com';
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, sent_at, campaign_group_id)
  VALUES (v_u, 'host_message', 'email', 'sent', now() - interval '30 minutes', pg_temp.u('grp'));
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m1)->>'hostMessageAfterPrevious')::boolean, 'C-2 a host message after they left is seen (rule 7)');
  DELETE FROM public.unfinished_checkout_messages WHERE kind = 'host_message' AND unfinished_id = v_u;

  -- C-3
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'checkout_recovery';
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_begin_send(v_m1, repeat('a', 64), now() + interval '1 day', NULL), 'C-3 flag off: begin_send refuses (SC-G2)');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'checkout_recovery';
  UPDATE public.unfinished_checkouts SET reminders_on = false WHERE id = v_u;
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_begin_send(v_m1, repeat('a', 64), now() + interval '1 day', NULL), 'C-3 stopped: begin_send refuses');
  UPDATE public.unfinished_checkouts SET reminders_on = true WHERE id = v_u;
  PERFORM pg_temp.ok(public.unfinished_checkout_begin_send(v_m1, encode(sha256(convert_to(v_tok, 'UTF8')), 'hex'), now() + interval '1 day', NULL),
    'C-3 begin_send marks it sent');
  PERFORM pg_temp.ok((SELECT state = 'sent' AND sent_at IS NOT NULL AND resume_token_hash IS NOT NULL AND claimed_at IS NULL
     FROM public.unfinished_checkout_messages WHERE id = v_m1), 'C-3 sent with the token hash only');
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_begin_send(v_m1, repeat('b', 64), now(), NULL), 'C-3 a sent reminder cannot be sent again');
  PERFORM pg_temp.ok(public.unfinished_checkout_mark_message(v_m2, 'scheduled', NULL, now() + interval '9 hours')
    AND (SELECT due_at > now() + interval '8 hours' FROM public.unfinished_checkout_messages WHERE id = v_m2), 'C-3 quiet hours: requeued with a new due time');
  PERFORM pg_temp.ok(NOT public.unfinished_checkout_mark_message(v_m1, 'skipped_rule', 'x'), 'C-3 a sent reminder is not re-marked skipped');

  -- D-1
  UPDATE public.event_checkout_reminder_settings SET reminder2_discount_id = v_disc WHERE event_id = pg_temp.u('e1');
  UPDATE public.unfinished_checkout_messages SET discount_id = v_disc WHERE id = v_m1;
  r := public.unfinished_checkout_resume(v_tok);
  PERFORM pg_temp.ok(NOT (r->>'expired')::boolean AND r->>'email' = 'i4928-rem@i4928-guest.com' AND r->>'name' = 'Ada Obi'
    AND r->>'discountCode' = 'COMEBACK10' AND r->>'eventId' = pg_temp.u('e1')::text, 'D-1 a reminder token restores the details and the attached code (SC-D1, SC-C5)');
  r := public.unfinished_checkout_resume(v_tok || 'x');
  PERFORM pg_temp.ok((r->>'expired')::boolean AND r->>'email' IS NULL, 'D-1 a tampered token is expired with no details (SC-D3)');
  UPDATE public.brand_discounts SET status = 'paused' WHERE id = v_disc;
  PERFORM pg_temp.ok(public.unfinished_checkout_resume(v_tok)->>'discountCode' IS NULL, 'D-1 a paused code is not handed out');
  UPDATE public.brand_discounts SET status = 'active' WHERE id = v_disc;

  -- 4 reminders across events in 7 days are counted for the cap.
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m2)->>'remindersSentToAddress7d')::int = 1
    AND (public.unfinished_checkout_send_context(v_m2)->>'remindersSentThisRecord')::int = 1, 'C-2 the caps count sent reminders (SC-C6)');

  -- Paying ends it: the same token is now expired; begin_send refuses.
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_rem'), pg_temp.u('e1'), 'Ada Obi', 'i4928-rem@i4928-guest.com', '+12025550177', 5000, 'USD', 'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((public.unfinished_checkout_resume(v_tok)->>'expired')::boolean, 'D-1 after paying the link is expired (SC-D3)');
  PERFORM pg_temp.ok((SELECT state = 'cancelled' FROM public.unfinished_checkout_messages WHERE id = v_m2)
    AND NOT public.unfinished_checkout_begin_send(v_m2, repeat('c', 64), now(), NULL), 'C-3 paid: Reminder 2 cancelled and can never begin');
  PERFORM pg_temp.ok((SELECT recovered FROM public.unfinished_checkouts WHERE id = v_u), 'C-3 paid within 7 days of the sent reminder: recovered (D9)');

  -- N-3
  PERFORM pg_temp.ok((SELECT bool_and(public.unfinished_checkout_rate_ok(repeat('e', 64), 'ip')) FROM generate_series(1, 120))
    AND NOT public.unfinished_checkout_rate_ok(repeat('e', 64), 'ip')
    AND public.unfinished_checkout_rate_ok(repeat('e', 64), 'unknown'), 'N-3 an address bucket full at 120 leaves the unknown bucket open');
END
$c$;

-- G-1 settings as hosts -------------------------------------------------------------------------
SELECT pg_temp.as_user(pg_temp.u('owner'));
SET LOCAL ROLE authenticated;
DO $g$
DECLARE r jsonb; v_err text;
BEGIN
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e2'));
  PERFORM pg_temp.ok((r->'event'->>'enabled')::boolean AND (r->'event'->>'firstAfterMin')::int = 60
    AND (r->'event'->>'secondAfterMin')::int = 1440 AND (r->'event'->>'followsBrand')::boolean, 'G-1 defaults: on, 1 h and 24 h, following the brand (D3-A, Q2)');
  r := public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'enabled', true,
    'firstAfterMin', 120, 'secondAfterMin', 2880));
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e2'));
  PERFORM pg_temp.ok((r->'event'->>'firstAfterMin')::int = 120 AND (r->'event'->>'secondAfterMin')::int = 2880,
    'G-1 an event with no row follows the brand default (SC-E5)');
  r := public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e2'),
    'enabled', true, 'firstAfterMin', 240, 'secondAfterMin', 720, 'reminder2DiscountId', pg_temp.u('disc')));
  PERFORM pg_temp.ok((r->'event'->>'firstAfterMin')::int = 240 AND r->'event'->>'reminder2DiscountId' = pg_temp.u('disc')::text
    AND NOT (r->'event'->>'followsBrand')::boolean, 'G-1 event settings persist (SC-E5)');
  PERFORM pg_temp.ok(r::text !~* 'i4928-[a-z]+@|\+1202' AND NOT (r::text ~* '"(email|phone|phone_e164|contact)"'),
    'G-1 the settings answer holds no contact (I-4928-HOST-NO-CONTACT)');
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e2'),
      'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u('disc_b')));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'discount_not_allowed', 'G-1 another brand''s code is refused (' || v_err || ')');
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e2'),
      'enabled', true, 'firstAfterMin', 30, 'secondAfterMin', 1440));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'invalid_request', 'G-1 only the Q2 timings are accepted');
END
$g$;
RESET ROLE;
SELECT pg_temp.as_user(pg_temp.u('scan'));
SET LOCAL ROLE authenticated;
DO $g2$
DECLARE v_err text;
BEGIN
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e2'),
      'enabled', false, 'firstAfterMin', 60, 'secondAfterMin', 1440));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'insufficient_event_permission', 'G-1 a scanner cannot change reminders');
END
$g2$;
RESET ROLE;
SELECT pg_temp.as_user(pg_temp.u('other'));
SET LOCAL ROLE authenticated;
DO $g3$
DECLARE v_err text;
BEGIN
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e2'));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'insufficient_permission', 'G-1 another brand''s host cannot read them');
END
$g3$;
RESET ROLE;
DO $g4$
DECLARE v_u uuid; v_m uuid;
BEGIN
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency, surface, status, unfinished_at)
  VALUES (pg_temp.u('rk2'), pg_temp.u('e2'), pg_temp.u('brand'), 'i4928-off2@i4928-guest.com', '{}'::jsonb, 5000, 'USD', 'web', 'unfinished', now())
  RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, due_at) VALUES (v_u, 'reminder_1', 'email', now() + interval '1 hour')
  RETURNING id INTO v_m;
  PERFORM pg_temp.as_user(pg_temp.u('owner'));
  SET LOCAL ROLE authenticated;
  PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e2'),
    'enabled', false, 'firstAfterMin', 60, 'secondAfterMin', 1440));
  RESET ROLE;
  PERFORM pg_temp.ok((SELECT state = 'cancelled' AND skip_reason = 'host_off' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'G-1 turning reminders off cancels the event''s booked reminders (SC-C2 host off)');
END
$g4$;

-- R-1 .. R-4 (S2 rework) -----------------------------------------------------------------------
-- R-x helpers: a waiting record with a due Reminder 1, on its own event.
CREATE FUNCTION pg_temp.r_event(p_tag text, p_starts interval[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_s interval;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u(p_tag), pg_temp.u('brand'), 'R ' || p_tag, 'i4928-' || p_tag, 'event', 'live', 'public', 'UTC', 'USD');
  FOREACH v_s IN ARRAY p_starts LOOP
    INSERT INTO public.event_dates(id, event_id, start_at, end_at, timezone, is_master)
    VALUES (pg_temp.u(p_tag || ':' || v_s::text), pg_temp.u(p_tag), now() + v_s, now() + v_s + interval '5 hours', 'UTC',
            v_s = p_starts[1]);
  END LOOP;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u(p_tag || ':tt'), pg_temp.u(p_tag), 'GA', 2500, 'USD', 100, false);
  PERFORM set_config('session_replication_role', 'origin', true);
END $$;
CREATE FUNCTION pg_temp.r_waiting(p_tag text, p_email text, p_extra jsonb DEFAULT '{}'::jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_u uuid; v_m uuid;
BEGIN
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, event_date_id, brand_id, name, email, cart,
    cart_total_minor, currency, surface, status, unfinished_at, client_tz)
  VALUES (pg_temp.u(p_tag || ':' || p_email), pg_temp.u(p_tag), NULLIF(p_extra->>'event_date_id', '')::uuid,
    pg_temp.u('brand'), 'Ra Cap', p_email,
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u(p_tag || ':tt'), 'qty', 1)))
      || COALESCE(p_extra->'cart', '{}'::jsonb),
    2500, 'USD', 'web', 'unfinished', now() - interval '2 hours', 'UTC') RETURNING id INTO v_u;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, due_at)
  VALUES (v_u, 'reminder_1', 'email', now() - interval '1 minute') RETURNING id INTO v_m;
  RETURN v_m;
END $$;
CREATE FUNCTION pg_temp.hash_of(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;

DO $r1$
DECLARE c jsonb; v_sent integer := 0; v_seen integer := 0; v_tag text;
BEGIN
  -- R-1: Reminder 1 due on 6 events for one address. The run claims all six up front (each context
  -- reads 0 sent to the address), so only begin_send can hold the line at 4.
  FOREACH v_tag IN ARRAY ARRAY['rc1','rc2','rc3','rc4','rc5','rc6'] LOOP
    PERFORM pg_temp.r_event(v_tag, ARRAY[interval '5 days']);
    PERFORM pg_temp.r_waiting(v_tag, 'i4928-cap@i4928-guest.com');
  END LOOP;
  FOR c IN SELECT x FROM public.unfinished_checkout_claim_due(50) x LOOP
    CONTINUE WHEN c->>'email' IS DISTINCT FROM 'i4928-cap@i4928-guest.com';
    v_seen := v_seen + 1;
    PERFORM pg_temp.ok((c->>'remindersSentToAddress7d')::int = 0, 'R-1 the claimed context reads 0 sent (the snapshot cannot cap)');
    IF public.unfinished_checkout_begin_send((c->>'messageId')::uuid, pg_temp.hash_of(c->>'messageId'),
         now() + interval '1 day', NULL) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;
  PERFORM pg_temp.ok(v_seen = 6 AND v_sent = 4, 'R-1 one run, 6 due for one address: exactly 4 sent (' || v_sent || ' of ' || v_seen || ')');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkout_messages m JOIN public.unfinished_checkouts u ON u.id = m.unfinished_id
     WHERE u.email = 'i4928-cap@i4928-guest.com' AND m.state = 'skipped_rule' AND m.skip_reason = 'cap_week') = 2,
    'R-1 the other 2 are recorded skipped_rule cap_week');
END
$r1$;

DO $r2$
DECLARE v_old uuid; v_m uuid; v_ok boolean;
BEGIN
  -- R-2 per event, across records: an earlier record on this event already had 2 reminders (8 days
  -- ago, so the 7-day cap is clear); the address tries again on a new record.
  PERFORM pg_temp.r_event('rpe', ARRAY[interval '9 days']);
  INSERT INTO public.unfinished_checkouts(unfinished_key, event_id, brand_id, email, cart, cart_total_minor, currency,
    surface, status, close_reason, unfinished_at, closed_at)
  VALUES (pg_temp.u('rpe:old'), pg_temp.u('rpe'), pg_temp.u('brand'), 'i4928-pe@i4928-guest.com', '{}'::jsonb, 2500, 'USD',
    'web', 'closed', 'expired', now() - interval '9 days', now() - interval '7 days') RETURNING id INTO v_old;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, sent_at)
  VALUES (v_old, 'reminder_1', 'email', 'sent', now() - interval '8 days 2 hours'),
         (v_old, 'reminder_2', 'email', 'sent', now() - interval '8 days');
  v_m := pg_temp.r_waiting('rpe', 'i4928-pe@i4928-guest.com');
  -- FAILS-ON-REVERT: drop begin_send's per-event count and this reminder is marked sent (a third
  -- reminder to one address for one event).
  -- (begin_send runs in its own statement: a subquery in the same statement reads the old row.)
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.hash_of('rpe'), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(NOT v_ok
    AND (SELECT state = 'skipped_rule' AND skip_reason = 'cap_event' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'R-2 a third reminder for one event to one address is refused (cap_event, SC-C6)');
  PERFORM pg_temp.ok((public.unfinished_checkout_send_context(v_m)->>'remindersSentThisRecord')::int = 2,
    'R-2 the send context counts the address on the event across records');

  -- R-2 paid, with the record not yet closed (the paid trigger has not run): the paid check alone.
  PERFORM pg_temp.r_event('rpaid', ARRAY[interval '9 days']);
  v_m := pg_temp.r_waiting('rpaid', 'i4928-paidcheck@i4928-guest.com');
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_rpaid'), pg_temp.u('rpaid'), 'Ra Cap', 'i4928-paidcheck@i4928-guest.com', '+12025550188', 2500, 'USD',
    'online_card', 'paid', 'online_checkout', false, now());
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.ok((SELECT status = 'unfinished' FROM public.unfinished_checkouts u JOIN public.unfinished_checkout_messages m
     ON m.unfinished_id = u.id WHERE m.id = v_m), 'R-2 fixture: the record is still waiting (status check alone would pass)');
  -- FAILS-ON-REVERT: drop the paid check from begin_send and this reminder is marked sent.
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.hash_of('rpaid'), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT state = 'scheduled' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'R-2 paid but not yet closed: begin_send refuses on the paid check');
END
$r2$;

DO $r3$
DECLARE v_m uuid; c jsonb; v_s timestamptz; r jsonb;
BEGIN
  -- R-3 a single-date event that started 1 h ago (still running: the quote does not refuse).
  PERFORM pg_temp.r_event('rst', ARRAY[interval '-1 hour']);
  v_m := pg_temp.r_waiting('rst', 'i4928-st@i4928-guest.com');
  c := public.unfinished_checkout_send_context(v_m);
  -- FAILS-ON-REVERT: the old "next future start" fallback gives null here and the reminder is sent.
  PERFORM pg_temp.ok(c->>'eventDateId' IS NULL AND c->>'quoteError' IS NULL
    AND (c->>'occurrenceStart')::timestamptz BETWEEN now() - interval '61 minutes' AND now() - interval '59 minutes',
    'R-3 started 1 h ago, no date on the row: the start is the one that passed (event_started) ' || COALESCE(c->>'occurrenceStart', 'null'));
  -- R-3 starts in 90 minutes.
  PERFORM pg_temp.r_event('r90', ARRAY[interval '90 minutes']);
  v_m := pg_temp.r_waiting('r90', 'i4928-90@i4928-guest.com');
  v_s := (public.unfinished_checkout_send_context(v_m)->>'occurrenceStart')::timestamptz;
  PERFORM pg_temp.ok(v_s > now() AND v_s < now() + interval '2 hours', 'R-3 starts in 90 min: within 2 h (starts_soon)');
  -- R-3 multi-date, no chosen date: one date started, a later one in 3 days -> the later one (sends).
  PERFORM pg_temp.r_event('rmd', ARRAY[interval '-1 hour', interval '3 days']);
  v_m := pg_temp.r_waiting('rmd', 'i4928-md@i4928-guest.com');
  v_s := (public.unfinished_checkout_send_context(v_m)->>'occurrenceStart')::timestamptz;
  PERFORM pg_temp.ok(v_s > now() + interval '71 hours', 'R-3 multi-date with a later date: judged by the later date (still sends)');
  -- R-3 multi-date, no chosen date: one started, the other within 2 h -> skip (starts_soon).
  PERFORM pg_temp.r_event('rmd2', ARRAY[interval '-1 hour', interval '90 minutes']);
  v_m := pg_temp.r_waiting('rmd2', 'i4928-md2@i4928-guest.com');
  v_s := (public.unfinished_checkout_send_context(v_m)->>'occurrenceStart')::timestamptz;
  PERFORM pg_temp.ok(v_s < now() + interval '2 hours', 'R-3 multi-date, every date started or within 2 h: skipped');
  -- R-3 multi-date, the cart chose the date that started -> started, though a later date exists.
  v_m := pg_temp.r_waiting('rmd', 'i4928-mdc@i4928-guest.com',
    jsonb_build_object('cart', jsonb_build_object('event_date_ids', jsonb_build_array(pg_temp.u('rmd:' || (interval '-1 hour')::text)))));
  v_s := (public.unfinished_checkout_send_context(v_m)->>'occurrenceStart')::timestamptz;
  PERFORM pg_temp.ok(v_s < now(), 'R-3 the cart''s chosen date wins: it started, so nothing is sent');
  -- R-3 the row's own date wins too.
  v_m := pg_temp.r_waiting('rmd', 'i4928-mdr@i4928-guest.com',
    jsonb_build_object('event_date_id', pg_temp.u('rmd:' || (interval '3 days')::text)));
  v_s := (public.unfinished_checkout_send_context(v_m)->>'occurrenceStart')::timestamptz;
  PERFORM pg_temp.ok(v_s > now() + interval '71 hours', 'R-3 the row''s own date is judged');
  -- R-3 a save whose cart chose exactly one date records it; a save with none leaves it null.
  r := pg_temp.save('rmd', 'rsave1', jsonb_build_object('email', 'i4928-save1@i4928-guest.com',
    'cart', jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('rmd:tt'), 'qty', 1)),
      'event_date_ids', jsonb_build_array(pg_temp.u('rmd:' || (interval '3 days')::text)))));
  PERFORM pg_temp.ok((SELECT event_date_id = pg_temp.u('rmd:' || (interval '3 days')::text) FROM public.unfinished_checkouts
     WHERE event_id = pg_temp.u('rmd') AND unfinished_key = pg_temp.u('rsave1')), 'R-3 the save records the cart''s one chosen date');
  r := pg_temp.save('rst', 'rsave2', jsonb_build_object('email', 'i4928-save2@i4928-guest.com'));
  PERFORM pg_temp.ok((SELECT event_date_id IS NULL FROM public.unfinished_checkouts
     WHERE event_id = pg_temp.u('rst') AND unfinished_key = pg_temp.u('rsave2')), 'R-3 a save with no chosen date keeps it null');
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', 'public.unfinished_checkout_occurrence_start(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.unfinished_checkout_occurrence_start(uuid)', 'EXECUTE'),
    'R-3 the start reader is service-role only');
END
$r3$;

-- R-4 the code list by rank, and discounts switched off --------------------------------------
DO $r4f$
BEGIN
  INSERT INTO auth.users(id, email) VALUES (pg_temp.u('mkt'), 'i4928-mkt@i4928-guest.com');
  INSERT INTO public.profiles(id, email, display_name) VALUES (pg_temp.u('mkt'), 'i4928-mkt@i4928-guest.com', 'Mkt Person')
  ON CONFLICT (id) DO NOTHING;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('mkt'), 'marketing_manager', now());
  PERFORM set_config('session_replication_role', 'origin', true);
END
$r4f$;
SELECT pg_temp.as_user(pg_temp.u('scan'));
SET LOCAL ROLE authenticated;
DO $r4a$
DECLARE r jsonb;
BEGIN
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e1'));
  -- FAILS-ON-REVERT: drop the rank gate on the code list and COMEBACK10 is in a scanner's answer.
  PERFORM pg_temp.ok(r->'codes' = '[]'::jsonb AND r::text NOT LIKE '%COMEBACK10%' AND r->'event'->>'reminder2DiscountId' IS NULL
    AND (r->'event'->>'enabled') IS NOT NULL, 'R-4 a scanner (rank 10) gets the settings with no codes (P2-2): ' || r::text);
END
$r4a$;
RESET ROLE;
SELECT pg_temp.as_user(pg_temp.u('mkt'));
SET LOCAL ROLE authenticated;
DO $r4b$
DECLARE r jsonb;
BEGIN
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e1'));
  PERFORM pg_temp.ok((r->'codes')::text LIKE '%COMEBACK10%', 'R-4 a marketing manager (rank 20) gets the code list, as the discounts table allows');
END
$r4b$;
RESET ROLE;
DO $r4c$
DECLARE r jsonb; v_err text; v_m uuid; c jsonb; v_ok boolean;
BEGIN
  -- Discounts switched off for every brand.
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'discounts_enabled';
  PERFORM pg_temp.as_user(pg_temp.u('owner'));
  SET LOCAL ROLE authenticated;
  r := public.biz_checkout_reminder_settings_get(pg_temp.u('brand'), pg_temp.u('e1'));
  PERFORM pg_temp.ok(r->'codes' = '[]'::jsonb, 'R-4 discounts off: the owner is offered no codes (P3)');
  BEGIN
    PERFORM public.biz_checkout_reminder_settings_set(jsonb_build_object('brandId', pg_temp.u('brand'), 'eventId', pg_temp.u('e1'),
      'enabled', true, 'firstAfterMin', 60, 'secondAfterMin', 1440, 'reminder2DiscountId', pg_temp.u('disc')));
    v_err := 'none';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM pg_temp.ok(v_err = 'discount_not_allowed', 'R-4 discounts off: a code cannot be set (' || v_err || ')');
  RESET ROLE;
  -- A Reminder 2 whose event row already carries the code (set while discounts were on).
  PERFORM pg_temp.r_event('rdisc', ARRAY[interval '5 days']);
  INSERT INTO public.event_checkout_reminder_settings(event_id, enabled, first_after_min, second_after_min, reminder2_discount_id)
  VALUES (pg_temp.u('rdisc'), true, 60, 1440, pg_temp.u('disc'));
  v_m := pg_temp.r_waiting('rdisc', 'i4928-disc@i4928-guest.com');
  UPDATE public.unfinished_checkout_messages SET kind = 'reminder_2' WHERE id = v_m;
  c := public.unfinished_checkout_send_context(v_m);
  PERFORM pg_temp.ok(c->'discount' = 'null'::jsonb OR c->>'discount' IS NULL, 'R-4 discounts off: the send context carries no code');
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.hash_of('rdisc1'), now() + interval '1 day', pg_temp.u('disc'));
  PERFORM pg_temp.ok(NOT v_ok AND (SELECT state = 'scheduled' FROM public.unfinished_checkout_messages WHERE id = v_m),
    'R-4 discounts off at send time: begin_send refuses the code and leaves the reminder to go without it');
  v_ok := public.unfinished_checkout_begin_send(v_m, pg_temp.hash_of('rdisc2'), now() + interval '1 day', NULL);
  PERFORM pg_temp.ok(v_ok AND (SELECT state = 'sent' AND discount_id IS NULL FROM public.unfinished_checkout_messages WHERE id = v_m),
    'R-4 the same reminder goes without the code');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'discounts_enabled';
  c := public.unfinished_checkout_send_context(v_m);
  PERFORM pg_temp.ok(c->'discount'->>'code' = 'COMEBACK10', 'R-4 discounts on again: the send context carries the code');
END
$r4c$;

ROLLBACK;
