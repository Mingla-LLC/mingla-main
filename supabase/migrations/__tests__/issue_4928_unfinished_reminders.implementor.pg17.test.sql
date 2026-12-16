-- MINGLA-INVARIANT: I-4928-REMIND-SEND-ONCE | issue #4928 | A reminder is marked sent only by unfinished_checkout_begin_send, which refuses (and so nothing is sent) when the person has paid, the record is not waiting, reminders are stopped, the flag is off, the message is no longer scheduled or the record already had 2 reminders sent; the Finish booking token is stored only as a sha256 on the message row.
-- issue #4928 S2 — reminder emails, Finish booking tokens and the host's Checkout reminders
-- settings (20290124004928_issue_4928_unfinished_checkouts.sql). Run after the full migration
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

ROLLBACK;
