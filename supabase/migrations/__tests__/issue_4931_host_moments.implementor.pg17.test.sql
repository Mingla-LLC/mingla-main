-- MINGLA-INVARIANT: I-4931-MOMENT-OFF | issue #4931 | With a moment's switch off and no tester, nothing new is written and today's notices still arrive as they do today.
-- MINGLA-INVARIANT: I-4931-MOMENT-PEOPLE | issue #4931 | A Host moment reaches only people on that brand's team right now, never whoever did it, another brand's team or someone removed.
-- MINGLA-INVARIANT: I-4931-MOMENT-HARMLESS | issue #4931 | A notice that cannot be written never fails the booking, payment, removal or role change behind it.
-- issue #4931 — moments hosts hear nothing about (20290317134931_issue_4931_host_moments.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
SET client_min_messages = notice;
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.sign_in(u uuid) RETURNS void LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true); $f$;
-- A zone where it is about hour h right now.
CREATE FUNCTION pg_temp.zone_at(h integer) RETURNS text LANGUAGE sql AS
$f$ SELECT 'Etc/GMT' || CASE WHEN o > 0 THEN '-' || o WHEN o < 0 THEN '+' || -o ELSE '' END
      FROM (SELECT CASE WHEN x < -12 THEN x + 24 ELSE x END AS o FROM (SELECT h - extract(hour FROM now() AT TIME ZONE 'UTC')::integer AS x) a) b $f$;
CREATE TEMP TABLE who (label text PRIMARY KEY, id uuid);
INSERT INTO who SELECT l, md5('4931-hm-' || l)::uuid FROM unnest(ARRAY['owner','admin','finance','manager','marketer','scanner','door','staff','staff2','gone','mingla','rival','guest']) l;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM who WHERE label = l $f$;
CREATE FUNCTION pg_temp.told(m text) RETURNS text LANGUAGE sql AS
$f$ SELECT COALESCE(string_agg(w.label, ',' ORDER BY w.label), '') FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.category_key = 'business.' || m $f$;
CREATE FUNCTION pg_temp.says(m text, l text DEFAULT 'owner') RETURNS text LANGUAGE sql AS
$f$ SELECT string_agg((o.payload->>'title') || ' | ' || (o.payload->>'body') || ' | ' || (o.payload->>'deep_link'), ' ## ' ORDER BY o.created_at) FROM public.notification_outbox o
     WHERE o.category_key = 'business.' || m AND o.user_id = pg_temp.u(l) $f$;
CREATE FUNCTION pg_temp.fresh() RETURNS void LANGUAGE sql AS $f$ DELETE FROM public.notification_outbox; DELETE FROM public.notifications $f$;

SELECT md5('4931-hm-brand')::uuid AS b, md5('4931-hm-brand2')::uuid AS b2, md5('4931-hm-venue')::uuid AS v, md5('4931-hm-venue2')::uuid AS v2,
       md5('4931-hm-event')::uuid AS e, md5('4931-hm-date')::uuid AS d, md5('4931-hm-rsvp')::uuid AS r, md5('4931-hm-rdate')::uuid AS rd,
       md5('4931-hm-tt')::uuid AS tt, md5('4931-hm-aud')::uuid AS aud \gset

-- ── fixtures ────────────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT id, 'hm-' || label || '@example.test', 'authenticated', 'authenticated' FROM who;
INSERT INTO public.profiles (id, timezone) SELECT id, pg_temp.zone_at(12) FROM who ON CONFLICT (id) DO UPDATE SET timezone = EXCLUDED.timezone;
INSERT INTO public.creator_accounts (id, email) SELECT id, 'hm-' || label || '@example.test' FROM who ON CONFLICT DO NOTHING;
INSERT INTO public.brands (id, account_id, name, slug, default_timezone) VALUES
  (:'b', pg_temp.u('owner'), 'Lagos Nights', 'hm-lagos-nights', 'Africa/Lagos'), (:'b2', pg_temp.u('rival'), 'Rival', 'hm-rival', 'Africa/Lagos');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at, removed_at, granted_via, granted_admin_user_id)
SELECT :'b', pg_temp.u(l), r, now() - interval '9 days', now() - interval '9 days', x, g, NULL FROM (VALUES
  ('owner','brand_owner',NULL::timestamptz,'invite'), ('admin','brand_admin',NULL,'invite'), ('finance','finance_manager',NULL,'invite'),
  ('manager','event_manager',NULL,'invite'), ('marketer','marketing_manager',NULL,'invite'), ('scanner','scanner',NULL,'invite'),
  ('staff','venue_staff',NULL,'invite'), ('staff2','venue_staff',NULL,'invite'), ('gone','brand_admin',now() - interval '1 day','invite')) t(l, r, x, g);
ALTER TABLE public.brand_team_members DROP CONSTRAINT brand_team_members_granted_admin_shape;
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at, granted_via) VALUES (:'b', pg_temp.u('mingla'), 'brand_admin', now(), now(), 'mingla_admin');
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) VALUES (:'b2', pg_temp.u('rival'), 'brand_owner', now(), now());
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, country_code) VALUES
  (:'v', :'b', 'hmvenue', 'The Roof', 6.4, 3.4, 'restaurant', 'NG'), (:'v2', :'b', 'hmvenue2', 'The Cellar', 6.4, 3.4, 'restaurant', 'NG');
INSERT INTO public.brand_team_member_venue_grants (member_id, venue_id, access_profile, capabilities)
SELECT m.id, CASE WHEN m.user_id = pg_temp.u('staff') THEN :'v'::uuid ELSE :'v2'::uuid END, 'front_desk', ARRAY['restaurant.manage_reservations']
  FROM public.brand_team_members m WHERE m.brand_id = :'b' AND m.role = 'venue_staff';
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition) VALUES (:'aud', pg_temp.u('marketer'), :'b', 'All', '{"kind":"brand_buyers"}');
SET LOCAL session_replication_role = origin;

-- Every trigger moment once, with fresh ids each time.
CREATE FUNCTION pg_temp.happen(tag text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE b uuid := md5('4931-hm-brand')::uuid; v uuid := md5('4931-hm-venue')::uuid; k text; g uuid; c uuid; at timestamptz := '2031-06-07 18:30+00';
BEGIN
  PERFORM pg_temp.sign_in(NULL);
  -- tables: asked for, booked, then cancelled
  FOREACH k IN ARRAY ARRAY['requested','confirmed'] LOOP
    INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size, status, source, created_via, guest_name, consumer_user_id)
    VALUES (md5(tag || k)::uuid, b, v, at, 4, k, 'mingla', 'consumer', 'Ada Obi', pg_temp.u('guest'));
  END LOOP;
  -- the team already heard of the booking
  UPDATE public.notification_outbox SET status = 'done' WHERE idempotency_key LIKE 'host_moment:table_booked:%';
  PERFORM pg_temp.sign_in(pg_temp.u('guest'));
  UPDATE public.reservations SET status = 'cancelled_by_guest' WHERE id = md5(tag || 'confirmed')::uuid;
  PERFORM pg_temp.sign_in(NULL);
  -- stay and private hire
  FOREACH k IN ARRAY ARRAY['stay','private_hire','entry'] LOOP
    g := md5(tag || k)::uuid;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.stay_reservation_groups (id, public_reference, quote_id, user_id, actor_key_hash, venue_id, brand_id, currency_code, mode, state, guest_snapshot,
      source_subtotal_minor, fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash, offer_kind, payment_plan_snapshot)
    VALUES (g, CASE WHEN k = 'stay' THEN 'ST-' ELSE 'VB-' END || upper(substr(md5(tag || k), 1, 20)), gen_random_uuid(), pg_temp.u('guest'), repeat('a', 64), v, b, 'NGN',
      'instant', 'cancelled', '{"name":"Ada"}', 25000000, 0, 0, 25000000, tag || k || 'key12345', repeat('b', 64), NULLIF(k, 'stay'), '{"a":1}');
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.stay_reservation_events (group_id, event_type, actor_type, actor_user_id, idempotency_key) VALUES (g, 'stay_reservation_cancelled', 'guest', pg_temp.u('guest'), tag || k || 'event123');
    INSERT INTO public.stay_reservation_events (group_id, event_type, actor_type, actor_user_id, idempotency_key) VALUES (g, 'stay_reservation_cancelled', 'staff', pg_temp.u('staff'), tag || k || 'event124');
  END LOOP;
  -- a private hire request, as the venue offer writer queues it
  INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key)
  SELECT 'venue_request_action_needed', pg_temp.u(l), 'hm-' || l || '@example.test', b, jsonb_build_object('venue_group_id', md5(tag || 'private_hire')::uuid, 'venue_id', v), tag || ':req:' || l
    FROM unnest(ARRAY['owner','admin']) l;
  -- a listing Mingla removed, as the Admin function writes it
  INSERT INTO public.notifications (user_id, type, title, body, brand_id, deep_link, data)
  SELECT pg_temp.u(l), 'listing_removed', 'Your listing was removed', 'It broke a rule.', b, '/brand/x/listing', jsonb_build_object('venue_id', v) FROM unnest(ARRAY['owner','admin']) l;
  -- Mingla cancels and removes an event
  INSERT INTO public.admin_audit_log (admin_email, actor_uid, action, target_type, target_id, reason)
  SELECT 'hm@example.test', pg_temp.u('mingla'), a, 'offering', md5('4931-hm-event')::uuid::text, 'Tickets were sold for the wrong venue.' FROM unnest(ARRAY['offering.cancel','offering.soft_delete']) a;
  -- disputes
  INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event)
  VALUES (tag || 'dp', 'ch', 'acct', b, 5000, 'usd', 'needs_response', 'fraudulent', '{}');
  UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = tag || 'dp';
  INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, brand_id, amount_cents, currency, status) VALUES (tag || 'ps', 'ref' || tag, b, 1250050, 'ngn', 'pending');
  UPDATE public.paystack_disputes SET is_resolved = true, resolution = 'merchant-accepted', status = 'resolved' WHERE paystack_dispute_id = tag || 'ps';
  -- campaigns: one group of two that finishes, one that fails, one paused, one stopped by someone else
  FOREACH k IN ARRAY ARRAY['fin1','fin2','fail','hold','stop','selfstop','closed'] LOOP
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, recipient_count, campaign_group_id)
    VALUES (md5(tag || k)::uuid, pg_temp.u('marketer'), b, md5('4931-hm-aud')::uuid, 'June party', CASE WHEN k = 'fin2' THEN 'push' ELSE 'sms' END,
      jsonb_build_object('kind', CASE WHEN k = 'fin2' THEN 'push' ELSE 'sms' END, 'body', 'hi'), 'sending', 600,
      CASE WHEN k LIKE 'fin%' THEN md5(tag || 'fin')::uuid END);
    SET LOCAL session_replication_role = origin;
  END LOOP;
  UPDATE public.marketing_campaigns SET status = 'sent' WHERE id = md5(tag || 'fin1')::uuid;
  UPDATE public.marketing_campaigns SET status = 'sent' WHERE id = md5(tag || 'fin2')::uuid;
  UPDATE public.marketing_campaigns SET status = 'failed', failure_reason = 'no_recipients' WHERE id = md5(tag || 'fail')::uuid;
  UPDATE public.marketing_campaigns SET status = 'failed', failure_reason = 'form_closed' WHERE id = md5(tag || 'closed')::uuid;
  UPDATE public.marketing_campaigns SET held_at = now() WHERE id = md5(tag || 'hold')::uuid;
  UPDATE public.marketing_campaigns SET stopped_at = now(), stopped_by = pg_temp.u('owner') WHERE id = md5(tag || 'stop')::uuid;
  UPDATE public.marketing_campaigns SET stopped_at = now(), stopped_by = pg_temp.u('marketer') WHERE id = md5(tag || 'selfstop')::uuid;
  -- roles and an invite
  PERFORM pg_temp.sign_in(pg_temp.u('owner'));
  UPDATE public.brand_team_members SET role = 'finance_manager' WHERE brand_id = b AND user_id = pg_temp.u('manager');
  UPDATE public.brand_team_members SET role = 'event_manager' WHERE brand_id = b AND user_id = pg_temp.u('finance');
  UPDATE public.brand_team_members SET role = 'event_manager' WHERE brand_id = b AND user_id = pg_temp.u('manager');
  UPDATE public.brand_team_members SET role = 'finance_manager' WHERE brand_id = b AND user_id = pg_temp.u('finance');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brand_invitations (id, brand_id, email, role, invited_by, token_hash, expires_at, invitee_name, status)
  VALUES (md5(tag || 'inv')::uuid, b, tag || '@example.test', 'scanner', pg_temp.u('admin'), md5(tag), now() + interval '7 days', 'Bola', 'pending');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.sign_in(NULL);
  UPDATE public.brand_invitations SET status = 'declined', declined_at = now() WHERE id = md5(tag || 'inv')::uuid;
END $f$;

-- the event the clock moments use: Saturday 7 June 2031, 7 PM to 11 PM in Lagos
SET LOCAL session_replication_role = replica;
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, timezone, currency) VALUES
  (:'e', :'b', 'Afro Night', 'hm-afro-night', 'event', 'live', 'Africa/Lagos', 'NGN'), (:'r', :'b', 'Rooftop Hang', 'hm-hang', 'rsvp', 'live', 'Africa/Lagos', 'NGN');
INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, is_master) VALUES
  (:'d', :'e', '2031-06-07 18:00+00', '2031-06-07 22:00+00', 'Africa/Lagos', true), (:'rd', :'r', '2031-06-07 11:00+00', '2031-06-07 14:00+00', 'Africa/Lagos', true);
INSERT INTO public.ticket_types (id, event_id, name, price_cents, currency) VALUES (:'tt', :'e', 'Entry', 1000000, 'NGN');
INSERT INTO public.orders (id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, refunded_amount_cents, currency, payment_status) VALUES
  (md5('o1')::uuid, :'e', 'Buyer', 'hm-buyer@example.test', '+2348000000001', 3000000, 1000000, 'NGN', 'partial_refund'), (md5('o2')::uuid, :'e', 'Buyer', 'hm-buyer@example.test', '+2348000000001', 1000000, 0, 'NGN', 'paid'), (md5('o3')::uuid, :'e', 'Buyer', 'hm-buyer@example.test', '+2348000000001', 9900000, 9900000, 'NGN', 'refunded');
INSERT INTO public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status, used_at) VALUES
  (md5('t1')::uuid, md5('o1')::uuid, :'tt', :'e', 'hm1', 'used', now()), (md5('t2')::uuid, md5('o1')::uuid, :'tt', :'e', 'hm2', 'valid', NULL),
  (md5('t3')::uuid, md5('o1')::uuid, :'tt', :'e', 'hm3', 'refunded', NULL), (md5('t4')::uuid, md5('o2')::uuid, :'tt', :'e', 'hm4', 'valid', NULL), (md5('t5')::uuid, md5('o3')::uuid, :'tt', :'e', 'hm5', 'void', NULL);
INSERT INTO public.event_rsvps (event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status, checked_in_at, checked_in_by) VALUES
  (:'r', 'A', 'hm-a@example.test', '+2348000000002', 'going', 'approved', now(), pg_temp.u('owner')), (:'r', 'B', 'hm-b@example.test', '+2348000000003', 'going', 'pending', NULL, NULL);
INSERT INTO public.event_scanners (event_id, user_id, assigned_at) SELECT :'e', pg_temp.u(l), now() - interval '3 days' FROM unnest(ARRAY['owner','admin','manager','door','gone','mingla']) l;
INSERT INTO public.brand_payout_releases (brand_id, event_id, event_date_id, occurrence_key, surface, provider, currency, anchor_end_at, releasable_at, gross_cents, net_release_cents, status)
VALUES (:'b', :'e', :'d', 'hm', 'order', 'paystack', 'ngn', '2031-06-07 22:00+00', '2031-06-08 22:00+00', 3000000, 2800000, 'pending');
INSERT INTO public.source_refunds (id, source_type, source_id, subject_id, brand_id, event_id, refund_kind, requested_by_type, reason, provider, currency, original_charge_cents,
  buyer_refund_requested_cents, organizer_refund_liability_cents, platform_fee_absorption_cents, idempotency_key, provider_payment_reference)
VALUES (md5('hm-refund')::uuid, 'rsvp_contribution', md5('hm-s')::uuid, md5('hm-s')::uuid, :'b', :'e', 'rsvp_discretionary', 'brand_staff', 'Guest asked for a refund', 'paystack', 'NGN', 1000000, 1000000, 1000000, 0, 'hm-refund', 'hm-ref');
SET LOCAL session_replication_role = origin;
DELETE FROM public.push_moment_testers;

CREATE FUNCTION pg_temp.clock(at timestamptz) RETURNS void LANGUAGE plpgsql AS
$f$ DECLARE a jsonb := public.host_moments_tick_v1(at); BEGIN IF a IS DISTINCT FROM '{"failed": []}' THEN RAISE EXCEPTION 'FAILED: the clock run said %', a; END IF; END $f$;

-- H-1 who may call what
SELECT pg_temp.eq((SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'host\_moment%'
  AND has_function_privilege('service_role', p.oid, 'EXECUTE')), 'host_moment_money_admins_v1,host_moment_refund_stuck_v1,host_moments_tick_v1', 'H-1 the server can call three functions');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'host\_moment%'
  AND (has_function_privilege(r, p.oid, 'EXECUTE') OR NOT ('search_path=""' = ANY (p.proconfig)))), 'H-1 app users can call none, and every function pins its search path');
SELECT pg_temp.ok((SELECT count(*) = 22 AND bool_and(NOT enabled) FROM public.push_moments WHERE about LIKE 'Host:%'), 'H-1 twenty-two switches, all off');
SELECT pg_temp.ok((SELECT count(*) = 21 FROM public.push_moments m JOIN public.notification_categories c ON c.key = 'business.' || m.moment AND c.active AND c.default_channels = ARRAY['inapp','push'] WHERE m.about LIKE 'Host:%'), 'H-1 each has its category, in-app and push only');

-- H-2 off: nothing new, and today's notices are untouched
SELECT pg_temp.fresh();
SELECT pg_temp.happen('off');
SELECT public.host_moments_tick_v1('2031-06-07 09:00+00') AS tick \gset
SELECT pg_temp.eq(:'tick', '{"idle": true}', 'H-2 off: the clock moments stop at one read');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE idempotency_key LIKE 'host_moment:%'), 'H-2 off: no moment is written');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(user_id IS NOT NULL AND contact IS NOT NULL AND status = 'pending') FROM public.notification_outbox WHERE category_key = 'venue_request_action_needed'), 'H-2 off: the request notice is as today');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.notifications WHERE type = 'listing_removed'), 'H-2 off: the listing notice is as today');
SELECT pg_temp.ok(NOT public.host_moment_refund_stuck_v1(md5('hm-refund')::uuid, pg_temp.u('owner'), 'needs_attention', 1), 'H-2 off: a stuck refund stays where it is');
SELECT pg_temp.eq(public.host_moment_money_admins_v1(:'b')::text, '{}', 'H-2 off: no admin is added to money alerts');

-- H-3 testers only
INSERT INTO public.push_moment_testers (user_id) VALUES (pg_temp.u('owner')), (pg_temp.u('rival'));
SELECT pg_temp.fresh();
SELECT pg_temp.happen('test');
SELECT pg_temp.eq((SELECT string_agg(DISTINCT w.label, ',') FROM public.notification_outbox o JOIN who w ON w.id = o.user_id WHERE o.idempotency_key LIKE 'host_moment:%'), 'owner', 'H-3 testers: only the tester hears, and only about their own brand');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.notifications WHERE type = 'listing_removed'), 'H-3 testers: everyone else keeps the old listing notice');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.notification_outbox WHERE category_key = 'venue_request_action_needed' AND user_id = pg_temp.u('admin')), 'H-3 testers: everyone else keeps the old request notice');
DELETE FROM public.push_moment_testers;

-- H-4 on: the right people, and only them
UPDATE public.push_moments SET enabled = true WHERE about LIKE 'Host:%';
SELECT pg_temp.fresh();
SELECT pg_temp.happen('on');
SELECT pg_temp.eq(pg_temp.told('table_booked'), 'admin,owner,staff', 'H-4 table booked: owners, admins and that venue''s staff');
SELECT pg_temp.eq(pg_temp.told('table_requested'), 'admin,owner,staff', 'H-4 table requested: the same people');
SELECT pg_temp.eq(pg_temp.told('table_cancelled'), 'admin,owner,staff', 'H-4 table cancelled: the same people');
SELECT pg_temp.eq(pg_temp.says('table_booked'), 'Table booked | Ada, party of 4. Sat 7 Jun, 7:30 PM at The Roof. | mingla-business://venue/' || :'v', 'H-4 table: first name and the venue''s own time');
SELECT pg_temp.eq(pg_temp.told('booking_cancelled_by_guest'), 'admin,admin,owner,owner', 'H-4 stay and private hire, cancelled by the guest only');
SELECT pg_temp.eq(pg_temp.told('private_hire_request'), 'admin,owner', 'H-4 the request arrives in Host');
SELECT pg_temp.eq(pg_temp.says('private_hire_request'), 'Private hire request | The Roof: a guest is waiting for your answer on a ₦250,000 booking. | mingla-business://venue/' || :'v' || '/requests', 'H-4 the request says how much, in its own currency');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(user_id IS NULL AND contact IS NOT NULL AND status = 'pending') FROM public.notification_outbox WHERE category_key = 'venue_request_action_needed'), 'H-4 the request email still goes, the Explorer notice does not');
SELECT pg_temp.eq(pg_temp.told('listing_removed'), 'admin,owner', 'H-4 the listing notice moves to Host');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notifications WHERE type = 'listing_removed'), 'H-4 and is not in Explorer as well');
SELECT pg_temp.eq(pg_temp.told('event_removed'), 'admin,admin,owner,owner', 'H-4 event cancelled, then removed: owners and admins, not whoever did it');
SELECT pg_temp.ok(pg_temp.says('event_removed') LIKE '%Mingla cancelled your event | Afro Night. Reason: Tickets were sold for the wrong venue. | mingla-business://event/' || :'e' || '%', 'H-4 with the reason');
SELECT pg_temp.eq(pg_temp.told('dispute_won') || '/' || pg_temp.told('dispute_lost'), 'admin,finance,owner/admin,finance,owner', 'H-4 disputes: owners, admins and finance');
SELECT pg_temp.eq(pg_temp.says('dispute_won'), 'You won a dispute | The $50 payment was decided in your favour. | mingla-business://brand/' || :'b' || '/payments', 'H-4 dispute won, in dollars');
SELECT pg_temp.eq(pg_temp.says('dispute_lost'), 'You lost a dispute | The ₦12,500.50 payment goes back to the buyer. | mingla-business://brand/' || :'b' || '/payments', 'H-4 dispute lost, in naira');
SELECT pg_temp.eq(pg_temp.told('campaign_finished') || '/' || pg_temp.told('campaign_failed') || '/' || pg_temp.told('campaign_paused'), 'marketer/marketer/marketer,marketer', 'H-4 campaigns: whoever sent it, once per campaign, never for their own stop');
SELECT pg_temp.eq(pg_temp.says('campaign_finished', 'marketer'), 'Your campaign finished | "June party" went out: 1,200 messages. | mingla-business://(tabs)/marketing', 'H-4 two methods finish as one');
SELECT pg_temp.eq(pg_temp.told('role_changed'), 'finance,finance,manager,manager', 'H-4 role changed: the person it is about');
SELECT pg_temp.eq(pg_temp.told('invite_declined') || ' ' || pg_temp.says('invite_declined', 'admin'), 'admin Invite declined | Bola declined your invite to join Lagos Nights. | mingla-business://brand/' || :'b' || '/team', 'H-4 invite declined: whoever invited them');
SELECT pg_temp.ok((SELECT bool_and(payload->>'brandId' = :'b' AND brand_id = :'b' AND (status = 'pending' OR category_key = 'business.table_booked')) FROM public.notification_outbox WHERE idempotency_key LIKE 'host_moment:%'), 'H-4 every row names its brand and goes now');
SELECT public.host_moment_refund_stuck_v1(md5('hm-refund')::uuid, id, 'needs_attention', 1), public.host_moment_refund_stuck_v1(md5('hm-refund')::uuid, id, 'needs_attention', 1) FROM who;
SELECT pg_temp.eq(pg_temp.told('refund_stuck'), 'admin,finance,mingla,owner', 'H-4 stuck refund: the same people who get it in Explorer today, once');
SELECT pg_temp.eq(pg_temp.says('refund_stuck'), 'A refund is stuck | Afro Night: a ₦10,000 refund can''t finish until someone acts on it. | mingla-business://brand/' || :'b' || '/payments', 'H-4 stuck refund, in its own currency');
SELECT pg_temp.ok(NOT public.host_moment_refund_stuck_v1(md5('hm-refund')::uuid, pg_temp.u('owner'), 'failed_retryable', 1), 'H-4 a refund we are still retrying is not stuck');
SELECT pg_temp.eq(public.host_moment_money_admins_v1(:'b')::text, '{' || pg_temp.u('admin') || '}', 'H-4 money alerts add the brand''s own admins');

-- H-5 the person who did it, and people doing it to themselves
SELECT pg_temp.fresh();
SELECT pg_temp.sign_in(pg_temp.u('admin'));
INSERT INTO public.reservations (brand_id, venue_id, reserved_for, party_size, status, source, created_via, guest_name, consumer_user_id)
VALUES (:'b', :'v', now() + interval '3 days', 2, 'confirmed', 'mingla', 'consumer', 'Admin', pg_temp.u('admin'));
INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size, status, source, created_via, guest_name, guest_phone_e164)
VALUES (md5('hm-op')::uuid, :'b', :'v', now() + interval '3 days', 2, 'confirmed', 'phone', 'operator', 'Phone Guest', '+2348000000000');
SELECT pg_temp.eq(pg_temp.told('table_booked'), 'owner,staff', 'H-5 a table the team wrote down tells nobody, and a booker is not told of their own');
UPDATE public.brand_team_members SET role = 'event_manager' WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
SELECT pg_temp.eq(pg_temp.told('role_changed'), '', 'H-5 changing your own role tells nobody');
UPDATE public.brand_team_members SET role = 'brand_admin' WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
SELECT pg_temp.sign_in(NULL);
UPDATE public.brand_team_members SET role = 'event_manager', accepted_at = now() WHERE brand_id = :'b' AND user_id = pg_temp.u('marketer');
SELECT pg_temp.eq(pg_temp.told('role_changed'), '', 'H-5 accepting an invite to a new role tells nobody');
UPDATE public.brand_team_members SET role = 'marketing_manager', accepted_at = now() - interval '1 day' WHERE brand_id = :'b' AND user_id = pg_temp.u('marketer');
SET LOCAL session_replication_role = replica;
INSERT INTO public.brand_invitations (brand_id, email, role, invited_by, token_hash, expires_at, status)
VALUES (:'b', 'hm-next@example.test', 'brand_owner', pg_temp.u('owner'), md5('hm-handover'), now() + interval '7 days', 'pending');
SET LOCAL session_replication_role = origin;
SELECT set_config('app.allow_brand_owner_transfer', 'on', true);
UPDATE public.brand_team_members SET role = 'brand_admin' WHERE brand_id = :'b' AND user_id = pg_temp.u('owner');
SELECT set_config('app.allow_brand_owner_transfer', '', true);
SELECT pg_temp.eq(pg_temp.told('role_changed'), '', 'H-5 an owner who handed the brand over is not told about it');
SET LOCAL session_replication_role = replica;
UPDATE public.brand_team_members SET role = 'brand_owner' WHERE brand_id = :'b' AND user_id = pg_temp.u('owner');
DELETE FROM public.brand_invitations WHERE token_hash = md5('hm-handover');
SET LOCAL session_replication_role = origin;

-- H-6 once only
SELECT pg_temp.fresh();
UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'ondp';
UPDATE public.paystack_disputes SET is_resolved = true WHERE paystack_dispute_id = 'onps';
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-6 a result written again is not news');
UPDATE public.paystack_disputes SET is_resolved = false, resolution = NULL WHERE paystack_dispute_id = 'onps';
UPDATE public.paystack_disputes SET is_resolved = true, resolution = 'declined' WHERE paystack_dispute_id = 'onps';
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-6 contesting a Paystack dispute is never called a win: the bank still decides');

-- H-7 at 2 AM nothing waits (#4931), and leaving the team while a row waits
UPDATE public.profiles SET timezone = pg_temp.zone_at(2) WHERE id IN (pg_temp.u('owner'), pg_temp.u('admin'));
INSERT INTO public.reservations (brand_id, venue_id, reserved_for, party_size, status, source, created_via, guest_name) VALUES
  (:'b', :'v', now() + interval '3 days', 2, 'confirmed', 'mingla', 'guest', 'Later'), (:'b', :'v', now() + interval '5 hours', 2, 'confirmed', 'mingla', 'guest', 'Soon');
SELECT pg_temp.ok((SELECT count(*) = 4 AND bool_and(status = 'pending' AND next_attempt_at <= now()) FROM public.notification_outbox
  WHERE user_id <> pg_temp.u('staff') AND (payload->>'body' LIKE 'Later%' OR payload->>'body' LIKE 'Soon%')), 'H-7 at 2 AM where they are, a booking for today or for next week goes now');
SELECT pg_temp.sign_in(pg_temp.u('owner'));
UPDATE public.brand_team_members SET removed_at = now() WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
SELECT pg_temp.sign_in(NULL);
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox WHERE user_id = pg_temp.u('admin') AND status <> 'done' AND category_key <> 'business.role_removed'), 'H-7 leaving the team drops what was waiting');
SELECT pg_temp.eq(pg_temp.told('role_removed') || ' ' || pg_temp.says('role_removed', 'admin'), 'admin You''re no longer on the team | You were removed from Lagos Nights. | mingla-business://(tabs)/account', 'H-7 and they are told');
SET LOCAL session_replication_role = replica;
UPDATE public.brand_team_members SET removed_at = NULL WHERE brand_id = :'b' AND user_id = pg_temp.u('admin');
SET LOCAL session_replication_role = origin;

-- H-7b what is no longer worth saying is taken back
SELECT pg_temp.fresh();
INSERT INTO public.reservations (id, brand_id, venue_id, reserved_for, party_size, status, source, created_via, guest_name, consumer_user_id)
VALUES (md5('hm-quick')::uuid, :'b', :'v', '2031-06-07 18:30+00', 2, 'confirmed', 'mingla', 'consumer', 'Ada Obi', pg_temp.u('guest'));
UPDATE public.reservations SET status = 'cancelled_by_guest' WHERE id = md5('hm-quick')::uuid;
SELECT pg_temp.ok(pg_temp.told('table_cancelled') = '' AND (SELECT count(*) = 3 AND bool_and(status = 'done' AND last_error = 'withdrawn') FROM public.notification_outbox WHERE idempotency_key LIKE 'host_moment:%'), 'H-7b booked and cancelled before anyone heard: neither is sent');
SELECT pg_temp.fresh();
INSERT INTO public.notification_outbox (category_key, user_id, brand_id, payload, idempotency_key) VALUES ('business.role_removed', pg_temp.u('door'), :'b', '{}', 'hm-del-1'), ('business.role_removed', pg_temp.u('staff'), :'b', '{}', 'hm-del-2');
UPDATE public.creator_accounts SET deleted_at = now() WHERE id = pg_temp.u('door');
SELECT pg_temp.ok((SELECT string_agg(status, ',' ORDER BY idempotency_key) = 'done,pending' FROM public.notification_outbox), 'H-7b deleting your own account does not tell you that you were removed');
UPDATE public.creator_accounts SET deleted_at = NULL WHERE id = pg_temp.u('door');
SELECT pg_temp.fresh();
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled) VALUES (pg_temp.u('admin'), 'venue_request_action_needed', 'email', false);
SELECT pg_temp.happen('noemail');
SELECT pg_temp.eq((SELECT string_agg(contact, ',') FROM public.notification_outbox WHERE category_key = 'venue_request_action_needed' AND contact IS NOT NULL), 'hm-owner@example.test', 'H-7b the request email respects a person''s own email choice');
DELETE FROM public.notification_channel_prefs WHERE user_id = pg_temp.u('admin');

-- H-8 a notice that cannot be written never stops the thing itself
SELECT pg_temp.fresh();
ALTER TABLE public.notification_outbox ADD CONSTRAINT hm_break CHECK (idempotency_key NOT LIKE 'host_moment:%') NOT VALID;
SELECT pg_temp.happen('broken');
SELECT pg_temp.ok((SELECT status = 'cancelled_by_guest' FROM public.reservations WHERE id = md5('brokenconfirmed')::uuid) AND (SELECT status = 'declined' FROM public.brand_invitations WHERE id = md5('brokeninv')::uuid)
  AND (SELECT status = 'won' FROM public.stripe_disputes WHERE stripe_dispute_id = 'brokendp') AND (SELECT status = 'sent' FROM public.marketing_campaigns WHERE id = md5('brokenfin2')::uuid), 'H-8 everything still happens');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.notifications WHERE type = 'listing_removed') AND (SELECT count(*) = 2 AND bool_and(user_id IS NOT NULL) FROM public.notification_outbox WHERE category_key = 'venue_request_action_needed'), 'H-8 and the old notices come back');
ALTER TABLE public.notification_outbox DROP CONSTRAINT hm_break;

-- H-9 event day. Everyone's phone is on New York time; the event is in Lagos.
SELECT pg_temp.fresh();
UPDATE public.profiles SET timezone = NULL WHERE id IN (SELECT id FROM who);
SELECT pg_temp.clock('2031-06-07 07:55+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-9 nothing before 9 AM where the event is');
SELECT pg_temp.clock('2031-06-07 08:05+00');
SELECT pg_temp.clock('2031-06-07 08:10+00');
SELECT pg_temp.eq(pg_temp.told('event_day'), 'admin,admin,finance,finance,manager,manager,marketer,marketer,owner,owner', 'H-9 the team, once per event, however often the clock runs');
SELECT pg_temp.ok(pg_temp.says('event_day') LIKE '%Afro Night is tonight | Doors at 7:00 PM. 3 tickets sold. | mingla-business://event/' || :'e' || '%', 'H-9 doors in the event''s own time, live tickets only');
SELECT pg_temp.ok(pg_temp.says('event_day') LIKE '%Rooftop Hang is today | Doors at 12:00 PM. 1 person going. | mingla-business://rsvp/' || :'r' || '%', 'H-9 an RSVP event counts who is approved');
SELECT pg_temp.eq((SELECT string_agg(DISTINCT left(payload->>'title', 7) || ' ' || to_char((payload->>'valid_until')::timestamptz AT TIME ZONE 'UTC', 'DD HH24:MI'), ', ') FROM public.notification_outbox WHERE category_key = 'business.event_day'), 'Afro Ni 07 18:00, Rooftop 07 11:00', 'H-9 it is true until the start');
SELECT pg_temp.eq(pg_temp.told('door_duty'), 'door,scanner,scanner', 'H-9 door duty: people put on the door, not every manager and nobody removed');
SELECT pg_temp.eq(pg_temp.says('door_duty', 'door'), 'You''re on the door tonight | Afro Night. Doors at 7:00 PM. | mingla-business://event/' || :'e', 'H-9 door duty says which event and when');
SET LOCAL session_replication_role = replica;
UPDATE public.event_dates SET start_at = start_at + interval '7 days', end_at = end_at + interval '7 days' WHERE id = :'d';
SET LOCAL session_replication_role = origin;
DELETE FROM public.notification_outbox WHERE idempotency_key NOT LIKE 'host_moment:event_day:%';
SELECT pg_temp.clock('2031-06-14 08:05+00');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.notification_outbox WHERE category_key = 'business.event_day' AND user_id = pg_temp.u('owner') AND payload->>'title' LIKE 'Afro Night%'), 'H-9 an event that moved is announced again on its new day');
SET LOCAL session_replication_role = replica;
UPDATE public.event_dates SET start_at = start_at - interval '7 days', end_at = end_at - interval '7 days' WHERE id = :'d';
SET LOCAL session_replication_role = origin;

-- H-10 the morning after
SELECT pg_temp.fresh();
SELECT pg_temp.clock('2031-06-08 07:55+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-10 nothing before 9 AM the next day');
SELECT pg_temp.clock('2031-06-08 08:05+00');
SELECT pg_temp.clock('2031-06-08 08:10+00');
SELECT pg_temp.eq(pg_temp.told('morning_after'), 'admin,admin,finance,finance,manager,manager,owner,owner', 'H-10 one summary each');
SELECT pg_temp.ok(pg_temp.says('morning_after') LIKE '%How Afro Night went | ₦30,000 in sales. 1 of 3 guests checked in. Payout due from Sun 8 Jun. |%', 'H-10 sales after refunds, guests in and the payout date');
SELECT pg_temp.ok(pg_temp.says('morning_after', 'manager') NOT LIKE '%sales%', 'H-10 an event manager sees no money');
SELECT pg_temp.fresh();
INSERT INTO public.brand_payout_admin_holds (brand_id, paused_at, reason) VALUES (:'b', now(), 'check');
SELECT pg_temp.clock('2031-06-08 08:05+00');
SELECT pg_temp.ok(pg_temp.says('morning_after') LIKE '%in sales%' AND pg_temp.says('morning_after') NOT LIKE '%Payout%', 'H-10 no payout date while payouts are held');

-- H-11 a dispute reply due soon
SELECT pg_temp.fresh();
INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_account_id, brand_id, amount, currency, status, reason, raw_event, evidence_due_by) VALUES
  ('hm-due', 'ch', 'acct', :'b', 5000, 'gbp', 'needs_response', 'fraudulent', '{}', '2031-07-02 16:00+00'), ('hm-replied', 'ch', 'acct', :'b', 5000, 'gbp', 'under_review', 'fraudulent', '{}', '2031-07-02 16:00+00');
SELECT pg_temp.clock('2031-07-01 15:55+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-11 not more than a day ahead');
SELECT pg_temp.clock('2031-07-01 16:05+00');
SELECT pg_temp.clock('2031-07-01 16:10+00');
SELECT pg_temp.eq(pg_temp.told('dispute_due_soon'), 'admin,finance,owner', 'H-11 once each, only while a reply is still needed');
SELECT pg_temp.ok(pg_temp.says('dispute_due_soon') LIKE 'Dispute reply due soon | Send us your proof for the £50 payment before Wed 2 Jul, 5:00 PM,%', 'H-11 in pounds, in their own time');
SELECT pg_temp.eq((SELECT string_agg(DISTINCT payload->>'valid_until', ', ') FROM public.notification_outbox), '2031-07-02T16:00:00+00:00', 'H-11 no use once the time to reply is over');
DELETE FROM public.stripe_disputes WHERE stripe_dispute_id = 'hm-due';

-- H-12 one quiet count a day
SELECT pg_temp.fresh();
INSERT INTO public.brand_follows (user_id, brand_id, created_at) VALUES (pg_temp.u('guest'), :'b', '2031-08-01 12:00+00'), (pg_temp.u('rival'), :'b', '2031-08-02 07:59+00'),
  (pg_temp.u('door'), :'b', '2031-08-02 08:01+00'), (pg_temp.u('marketer'), :'b', '2031-08-01 12:00+00');
INSERT INTO public.venue_waitlist (brand_id, venue_id, party_size, source, created_at, guest_name, guest_email, guest_phone_e164, desired_date, desired_from, desired_to, manage_token_hash) VALUES
  (:'b', :'v', 2, 'guest', '2031-08-01 12:00+00', 'W', 'hm-w@example.test', '+2348000000004', '2031-08-09', '18:00', '21:00', decode(repeat('ab', 32), 'hex'));
SELECT pg_temp.clock('2031-08-02 07:30+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-12 not before 9 AM where they are');
SELECT pg_temp.clock('2031-08-02 08:02+00');
SELECT pg_temp.clock('2031-08-02 09:30+00');
SELECT pg_temp.eq(pg_temp.told('daily_count'), 'admin,owner', 'H-12 owners and admins, once a day');
SELECT pg_temp.eq(pg_temp.says('daily_count'), 'New at Lagos Nights | 2 new followers and 1 waitlist sign-up in the last day. | mingla-business://brand/' || :'b', 'H-12 the day before 9 AM, without the team''s own follows');
SELECT pg_temp.fresh();
SELECT pg_temp.clock('2031-08-04 08:02+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-12 a day with nothing new is silent');

-- H-13 nothing from before the switch
SELECT pg_temp.fresh();
SET LOCAL session_replication_role = replica;
UPDATE public.push_moments SET enabled_at = '2031-06-08 08:30+00' WHERE about LIKE 'Host:%';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.clock('2031-06-08 08:35+00');
SELECT pg_temp.clock('2031-06-07 08:35+00');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.notification_outbox), 'H-13 a morning or an event day from before the switch stays quiet');
SET LOCAL session_replication_role = replica;
UPDATE public.push_moments SET enabled_at = '2031-08-02 07:00+00' WHERE about LIKE 'Host:%';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.clock('2031-08-02 08:02+00');
SELECT pg_temp.eq(split_part(pg_temp.says('daily_count'), ' | ', 2), '1 new follower in the last day.', 'H-13 the first count starts at the switch');
ROLLBACK;
