-- MINGLA-INVARIANT: I-4931-CUSTOM-LISTS | issue #4931 | The one list of starts, conditions and details. Every name in it has its function, and the runner calls nothing that is not in it.
-- issue #4931: every start and every condition of a custom alert, with someone who fits and someone who
-- does not (20290325084931).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
SET client_min_messages = notice;
BEGIN;
UPDATE cron.job SET active = false WHERE active;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.sign_in(u uuid) RETURNS void LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true); $f$;
CREATE FUNCTION pg_temp.err(q text) RETURNS text LANGUAGE plpgsql AS
$f$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE || ' ' || SQLERRM; END $f$;
-- Everything is named by a word: id('ann') is always the same uuid.
CREATE FUNCTION pg_temp.id(w text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT md5('4931-cr-' || w)::uuid $f$;
CREATE TEMP TABLE words (w text PRIMARY KEY);
INSERT INTO words SELECT unnest(ARRAY['ann','ben','cat','dan','eve','fay','gus','hal','test','seed','gone']);
INSERT INTO words SELECT 'fan' || n FROM generate_series(1, 25) n;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) SELECT pg_temp.id(w), 'cr-' || w || '@people.local', 'authenticated', 'authenticated' FROM words;
INSERT INTO public.profiles (id, created_at, is_seed) SELECT pg_temp.id(w), now() - interval '90 days', w = 'seed' FROM words
  ON CONFLICT (id) DO UPDATE SET created_at = EXCLUDED.created_at, is_seed = EXCLUDED.is_seed;
CREATE FUNCTION pg_temp.brand(b text, owner text, city text DEFAULT NULL, country text DEFAULT NULL, ago interval DEFAULT '90 days') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.brands (id, account_id, name, slug, city, country_code, created_at) VALUES (pg_temp.id(b), pg_temp.id(owner), b, 'cr-' || b, city, country, now() - ago) $f$;
CREATE FUNCTION pg_temp.event(e text, b text, published interval, starts interval DEFAULT '10 days', st text DEFAULT 'scheduled', vis text DEFAULT 'public', kind text DEFAULT 'event') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.events (id, brand_id, title, slug, status, visibility, event_type, timezone, published_at, created_at)
  VALUES (pg_temp.id(e), pg_temp.id(b), e, 'cr-' || e, st, vis, kind, 'Africa/Lagos', now() - published, now() - published);
  INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, status) SELECT pg_temp.id(e || '-day'), pg_temp.id(e), now() + starts, now() + starts + interval '3 hours', 'Africa/Lagos', 'active' WHERE starts IS NOT NULL $f$;
CREATE FUNCTION pg_temp.type(t text, e text, places integer) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.ticket_types (id, event_id, name, quantity_total, is_unlimited) VALUES (pg_temp.id(t), pg_temp.id(e), t, places, places IS NULL) $f$;
CREATE FUNCTION pg_temp.buy(o text, who text, e text, ago interval, n integer DEFAULT 1, cents integer DEFAULT 0, st text DEFAULT 'paid', t text DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.orders (id, event_id, buyer_user_id, payment_status, confirmed_at, created_at, total_cents, currency, source, payment_method, buyer_phone_e164)
  VALUES (pg_temp.id(o), pg_temp.id(e), pg_temp.id(who), st, now() - ago, now() - ago, cents, 'NGN', 'online_checkout', CASE cents WHEN 0 THEN 'free' ELSE 'online_card' END, '+2348000000000');
  INSERT INTO public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status) SELECT pg_temp.id(o || i), pg_temp.id(o), pg_temp.id(COALESCE(t, 'type-' || e)), pg_temp.id(e), 'qr-' || o || i, 'valid' FROM generate_series(1, n) i $f$;
CREATE FUNCTION pg_temp.follow(who text, b text, ago interval) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.brand_follows (id, user_id, brand_id, created_at) VALUES (pg_temp.id(who || '>' || b), pg_temp.id(who), pg_temp.id(b), now() - ago) $f$;
CREATE FUNCTION pg_temp.save(who text, what text, ago interval) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.saved_card (id, profile_id, experience_id, card_data, created_at) VALUES (pg_temp.id(who || '+' || what), pg_temp.id(who), CASE WHEN what LIKE 'place%' THEN what ELSE pg_temp.id(what)::text END, '{}', now() - ago) $f$;

-- Who a start finds between `since` and `until` ago: "person brand/event". Only the people of this file: another
-- suite may have left its own behind. Every brand and event made here belongs to one of them, so nothing of this file is missed.
CREATE FUNCTION pg_temp.ours(u uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT EXISTS (SELECT 1 FROM words WHERE pg_temp.id(w) = u) $f$;
CREATE FUNCTION pg_temp.word(i uuid) RETURNS text LANGUAGE sql AS $f$ SELECT COALESCE((SELECT w FROM words WHERE pg_temp.id(w) = i), (SELECT name FROM public.brands WHERE id = i), (SELECT title FROM public.events WHERE id = i), '-') $f$;
CREATE FUNCTION pg_temp.found(s text, since interval, until interval DEFAULT '0', wait text DEFAULT 'now') RETURNS text LANGUAGE plpgsql AS $f$ DECLARE v text; BEGIN
  EXECUTE format('SELECT string_agg(concat_ws('' '', pg_temp.word(user_id), pg_temp.word(brand_id) || ''/'' || pg_temp.word(event_id)), '', '' ORDER BY pg_temp.word(user_id), pg_temp.word(event_id), start_key) FROM private.custom_start_%s_v1(now() - $1, now() - $2, $3) WHERE pg_temp.ours(user_id)', s)
    INTO v USING since, until, wait; RETURN COALESCE(v, 'nobody'); END $f$;
-- Does this person fit? The key is what the start gave.
CREATE FUNCTION pg_temp.fits(app text, cond text, who text, key text, b text, e text, ago interval DEFAULT '0') RETURNS boolean LANGUAGE plpgsql AS $f$ DECLARE v boolean; p public.custom_alert_people%ROWTYPE; BEGIN
  p.id := 7; p.user_id := pg_temp.id(who); p.start_key := key; p.brand_id := pg_temp.id(b); p.event_id := pg_temp.id(e); p.started_at := now() - ago; p.due_at := now();
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM private.custom_cond_%s_%s_v1(ARRAY[$1]) i WHERE i = 7)', app, cond) INTO v USING p; RETURN v; END $f$;
CREATE TEMP TABLE tried (app text, cond text);
CREATE FUNCTION pg_temp.both(app text, cond text, yes boolean, no boolean, why text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO tried VALUES (app, cond); SELECT pg_temp.ok(yes IS TRUE AND no IS FALSE, 'CR ' || app || ' ' || cond || ': ' || why) $f$;

-- ── The ten starts ─────────────────────────────────────────────────────────────────────────────────
SELECT pg_temp.brand('old', 'ann'), pg_temp.brand('young', 'ben', ago => '10 minutes'), pg_temp.brand('deleted', 'cat', ago => '10 minutes'), pg_temp.brand('later', 'dan', ago => '0') \g /dev/null
UPDATE public.brands SET deleted_at = now() WHERE name = 'deleted';
SELECT pg_temp.eq(pg_temp.found('brand_created', '1 hour'), 'ben young/-, dan later/-', 'CR brand_created: the owner of a new brand');
SELECT pg_temp.eq(pg_temp.found('brand_created', '10 minutes', '5 minutes'), 'nobody', 'CR brand_created: the moment of the last look itself is not found twice');

SELECT pg_temp.event('fresh', 'old', '10 minutes'), pg_temp.event('early', 'old', '3 days'), pg_temp.event('called-off', 'old', '10 minutes', st => 'cancelled'), pg_temp.event('binned', 'old', '10 minutes'), pg_temp.event('of-deleted', 'deleted', '10 minutes') \g /dev/null
UPDATE public.events SET deleted_at = now() WHERE title = 'binned';
SELECT pg_temp.eq(pg_temp.found('event_live', '1 hour'), 'ann old/fresh', 'CR event_live: the owner, only for an event that is still on');

-- 9:00 AM Lagos, whole days before. Tomorrow's event is found at 9:00 AM today.
INSERT INTO words VALUES ('host1');
SELECT pg_temp.brand('diary', 'eve'), pg_temp.event('dinner', 'diary', '20 days', NULL), pg_temp.event('dropped', 'diary', '20 days', NULL), pg_temp.event('rushed', 'diary', '20 days', NULL) \g /dev/null
SELECT ((now() AT TIME ZONE 'Africa/Lagos')::date + time '09:00') AT TIME ZONE 'Africa/Lagos' AS nine \gset
INSERT INTO public.event_dates (id, event_id, start_at, end_at, timezone, status) SELECT pg_temp.id(e || d), pg_temp.id(e), t, t + interval '3 hours', 'Africa/Lagos', st FROM (VALUES
  ('dinner', 1, :'nine'::timestamptz + interval '1 day 14 hours 59 minutes', 'active'), ('dinner', 2, :'nine'::timestamptz + interval '2 days -8 hours', 'active'),
  ('dropped', 1, :'nine'::timestamptz + interval '1 day', 'cancelled'), ('rushed', 1, :'nine'::timestamptz + interval '1 day', 'active')) v(e, d, t, st);
UPDATE public.events SET published_at = :'nine'::timestamptz + interval '1 minute' WHERE title = 'rushed';
CREATE FUNCTION pg_temp.coming(wait text, a timestamptz, b timestamptz) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(pg_temp.word(user_id) || ' ' || pg_temp.word(event_id) || ' ' || to_char(started_at AT TIME ZONE 'Africa/Lagos', 'HH24:MI'), ', ' ORDER BY start_key), 'nobody') FROM private.custom_start_event_coming_up_v1(a, b, wait) WHERE pg_temp.ours(user_id) $f$;
SELECT pg_temp.eq(pg_temp.coming('before_1d', :'nine'::timestamptz - interval '1 minute', :'nine'), 'eve dinner 09:00', 'CR event_coming_up: 9:00 AM the day before, late evening included; not a cancelled date, nor one published after 9');
SELECT pg_temp.eq(pg_temp.coming('before_2d', :'nine'::timestamptz - interval '1 minute', :'nine'), 'eve dinner 09:00', 'CR event_coming_up: two days before, 1:00 AM included');
SELECT pg_temp.eq(pg_temp.coming('before_1d', :'nine', :'nine'::timestamptz + interval '3 hours'), 'nobody', 'CR event_coming_up: once the moment has passed, nobody');
SELECT pg_temp.eq((SELECT count(DISTINCT start_key)::text FROM private.custom_start_event_coming_up_v1(:'nine'::timestamptz - interval '3 days', :'nine'::timestamptz + interval '3 days', 'before_1d') WHERE pg_temp.ours(user_id)), '2', 'CR event_coming_up: each date of an event is its own start');

SELECT pg_temp.follow('fan1', 'old', '10 minutes'), pg_temp.follow('ann', 'old', '10 minutes'), pg_temp.follow('fan2', 'deleted', '10 minutes'), pg_temp.follow('fan3', 'old', '3 hours') \g /dev/null
SELECT pg_temp.eq(pg_temp.found('brand_followed', '1 hour'), 'ann old/-', 'CR brand_followed: the owner hears it, not of following their own brand');
SELECT pg_temp.eq(pg_temp.found('followed_host', '1 hour'), 'ann old/-, fan1 old/-', 'CR followed_host: the person who followed');

SELECT pg_temp.brand('quiet', 'gus'), pg_temp.event('last', 'quiet', '30 days 10 minutes'), pg_temp.event('before-last', 'quiet', '30 days 20 minutes'), pg_temp.brand('busy', 'hal'), pg_temp.event('previous', 'busy', '30 days 10 minutes'), pg_temp.event('next', 'busy', '5 days') \g /dev/null
SELECT pg_temp.eq(pg_temp.found('no_new_event', '1 hour'), 'gus quiet/-', 'CR no_new_event: 30 days after the latest one, once, and not when there is a newer one');

UPDATE public.profiles SET created_at = now() - interval '10 minutes' WHERE id IN (SELECT pg_temp.id(w) FROM unnest(ARRAY['cat', 'test', 'seed', 'gone']) w);
UPDATE public.profiles SET explorer_deleted_at = now() WHERE id = pg_temp.id('gone');
INSERT INTO public.admin_internal_accounts (user_id, is_internal, reason, marked_by) VALUES (pg_temp.id('test'), true, 'test', 'test');
SELECT pg_temp.eq(pg_temp.found('joined', '1 hour'), 'cat -/-', 'CR joined: not a test account, a seeded one or one that left');

SELECT pg_temp.save('cat', 'fresh', '10 minutes'), pg_temp.save('cat', 'place-1', '10 minutes'), pg_temp.save('dan', 'fresh', '2 hours') \g /dev/null
SELECT pg_temp.eq(pg_temp.found('saved', '1 hour'), 'cat -/-, cat old/fresh', 'CR saved: an event with its brand, a place with neither');

SELECT pg_temp.type('type-' || e, e, 10) FROM unnest(ARRAY['fresh', 'early', 'last', 'next', 'previous', 'dinner']) e \g /dev/null
SELECT pg_temp.buy('o1', 'cat', 'fresh', '10 minutes', 2), pg_temp.buy('o2', 'dan', 'fresh', '10 minutes', st => 'refunded'), pg_temp.buy('o3', 'dan', 'early', '3 hours', 1, 5000) \g /dev/null
INSERT INTO public.orders (id, event_id, payment_status, confirmed_at, source, payment_method, buyer_phone_e164) VALUES (pg_temp.id('guest'), pg_temp.id('fresh'), 'paid', now() - interval '10 minutes', 'online_checkout', 'free', '+2348000000000');
SELECT pg_temp.eq(pg_temp.found('got_ticket', '1 hour'), 'cat old/fresh', 'CR got_ticket: a signed-in buyer, once per order, free or paid');

UPDATE public.tickets SET status = 'used', used_at = now() - interval '10 minutes' WHERE order_id = pg_temp.id('o1');
UPDATE public.tickets SET holder_user_id = pg_temp.id('fay'), transfer_state = 'claimed' WHERE id = pg_temp.id('o12');
UPDATE public.tickets SET status = 'used', used_at = now() - interval '2 hours' WHERE order_id = pg_temp.id('o3');
SELECT pg_temp.eq(pg_temp.found('checked_in', '1 hour'), 'cat old/fresh, fay old/fresh', 'CR checked_in: who holds the ticket, once each');
SELECT pg_temp.buy('o4', 'dan', 'early', '1 hour') \g /dev/null
UPDATE public.tickets SET status = 'used', used_at = now() - interval '5 minutes' WHERE order_id = pg_temp.id('o4');
SELECT pg_temp.eq(pg_temp.found('checked_in', '1 hour', '0'), 'cat old/fresh, fay old/fresh', 'CR checked_in: a second ticket scanned later the same event is not a second start');
UPDATE public.tickets SET transfer_state = 'offered', holder_user_id = NULL, holder_email = 'x@people.test', holder_phone_e164 = '+2348000000000' WHERE id = pg_temp.id('o12');
SELECT pg_temp.eq(pg_temp.found('checked_in', '1 hour'), 'cat old/fresh', 'CR checked_in: a ticket on its way to someone else is nobody''s');

-- ── The conditions for hosts ───────────────────────────────────────────────────────────────────────
SELECT pg_temp.brand('empty', 'fay'), pg_temp.event('over', 'empty', '20 days', '-2 days'), pg_temp.event('hidden', 'busy', '1 day', vis => 'hidden') \g /dev/null
SELECT pg_temp.both('host', 'no_event_live', pg_temp.fits('host', 'no_event_live', 'fay', 'k', 'empty', NULL), pg_temp.fits('host', 'no_event_live', 'ann', 'k', 'old', NULL), 'an event that is over does not count');

INSERT INTO public.brand_paystack_recipients (brand_id, recipient_code, bank_code, account_fingerprint, account_number_masked, account_name) VALUES (pg_temp.id('old'), 'RCP_x', '058', 'hmac-sha256:' || repeat('a', 64), '••••1234', 'Ann');
INSERT INTO public.stripe_connect_accounts (brand_id, stripe_account_id, country, default_currency, payouts_enabled) VALUES (pg_temp.id('busy'), 'acct_1', 'US', 'usd', true), (pg_temp.id('quiet'), 'acct_2', 'US', 'usd', false);
SELECT pg_temp.both('host', 'no_bank', pg_temp.fits('host', 'no_bank', 'gus', 'k', 'quiet', NULL), pg_temp.fits('host', 'no_bank', 'ann', 'k', 'old', NULL), 'half-finished is not connected');
SELECT pg_temp.ok(NOT pg_temp.fits('host', 'no_bank', 'hal', 'k', 'busy', NULL), 'CR host no_bank: the other provider counts as well');

INSERT INTO public.brand_sites (brand_id, created_by, last_successful_publication_id) VALUES (pg_temp.id('old'), pg_temp.id('ann'), gen_random_uuid()), (pg_temp.id('quiet'), pg_temp.id('gus'), NULL);
SELECT pg_temp.both('host', 'website_unfinished', pg_temp.fits('host', 'website_unfinished', 'gus', 'k', 'quiet', NULL), pg_temp.fits('host', 'website_unfinished', 'ann', 'k', 'old', NULL), 'started but never published');

SELECT pg_temp.brand('eko', 'ann', 'Lagos, Nigeria', 'NG'), pg_temp.brand('algarve', 'ann', 'Lagos', 'PT'), pg_temp.brand('visiting', 'ann', 'Abuja', 'NG'), pg_temp.event('lekki', 'visiting', '3 days') \g /dev/null
UPDATE public.events SET city = 'Lagos' WHERE title = 'lekki';
SELECT pg_temp.both('host', 'in_lagos', pg_temp.fits('host', 'in_lagos', 'ann', 'k', 'eko', NULL) AND pg_temp.fits('host', 'in_lagos', 'ann', 'k', 'visiting', NULL), pg_temp.fits('host', 'in_lagos', 'ann', 'k', 'algarve', NULL) OR pg_temp.fits('host', 'in_lagos', 'gus', 'k', 'quiet', NULL), 'their city or that of an event, and not the one in Portugal');

SELECT pg_temp.event('rsvp', 'old', '2 days', kind => 'rsvp') \g /dev/null
INSERT INTO public.event_rsvps (event_id, user_id, guest_name, rsvp_status, approval_status) VALUES (pg_temp.id('rsvp'), pg_temp.id('fan1'), 'F', 'going', 'approved'), (pg_temp.id('hidden'), pg_temp.id('fan2'), 'F', 'not_going', 'approved');
SELECT pg_temp.both('host', 'no_ticket_or_rsvp', pg_temp.fits('host', 'no_ticket_or_rsvp', 'hal', 'k', 'busy', 'hidden'), pg_temp.fits('host', 'no_ticket_or_rsvp', 'ann', 'k', 'old', 'rsvp') OR pg_temp.fits('host', 'no_ticket_or_rsvp', 'ann', 'k', 'old', 'early'), 'someone who is not coming does not count');

UPDATE public.events SET cover_media_url = CASE title WHEN 'fresh' THEN 'https://example.test/a.jpg' ELSE ' ' END WHERE title IN ('fresh', 'early');
SELECT pg_temp.both('host', 'no_cover', pg_temp.fits('host', 'no_cover', 'ann', 'k', 'old', 'early'), pg_temp.fits('host', 'no_cover', 'ann', 'k', 'old', 'fresh'), 'a blank address is no photo');
SELECT pg_temp.both('host', 'first_event', pg_temp.fits('host', 'first_event', 'ann', 'k', 'old', 'early'), pg_temp.fits('host', 'first_event', 'ann', 'k', 'old', 'fresh'), 'the first one they published');

SELECT pg_temp.event('soon', 'busy', '1 day', '6 days 23 hours'), pg_temp.event('far', 'busy', '1 day', '7 days 1 hour') \g /dev/null
SELECT pg_temp.both('host', 'next_7_days', pg_temp.fits('host', 'next_7_days', 'hal', 'k', 'busy', 'soon'), pg_temp.fits('host', 'next_7_days', 'hal', 'k', 'busy', 'far') OR pg_temp.fits('host', 'next_7_days', 'fay', 'k', 'empty', 'over'), 'from now to seven days');

-- Ten places at 'soon': four sold is under half, five is not. No limit has no half.
SELECT pg_temp.type('type-soon', 'soon', 10), pg_temp.type('type-far', 'far', NULL), pg_temp.buy('s1', 'fan1', 'soon', '1 hour', 4), pg_temp.event('half', 'busy', '1 day', '6 days'), pg_temp.type('type-half', 'half', 10), pg_temp.buy('h1', 'fan1', 'half', '1 hour', 5) \g /dev/null
SELECT pg_temp.both('host', 'under_half_sold', pg_temp.fits('host', 'under_half_sold', 'hal', 'event_coming_up:x', 'busy', 'soon'), pg_temp.fits('host', 'under_half_sold', 'hal', 'event_coming_up:x', 'busy', 'half') OR pg_temp.fits('host', 'under_half_sold', 'hal', 'event_coming_up:x', 'busy', 'far'), 'four of ten, not five of ten, nor without a limit');
UPDATE public.events SET rsvp_capacity = 3 WHERE title = 'rsvp';
SELECT pg_temp.ok(pg_temp.fits('host', 'under_half_sold', 'ann', 'event_coming_up:x', 'old', 'rsvp'), 'CR host under_half_sold: one of three on a guest list');
UPDATE public.events SET rsvp_capacity = 2 WHERE title = 'rsvp';
SELECT pg_temp.ok(NOT pg_temp.fits('host', 'under_half_sold', 'ann', 'event_coming_up:x', 'old', 'rsvp'), 'CR host under_half_sold: one of two is half');
-- Ten places each day, eight sold for the second day only.
UPDATE public.events SET capacity_scope = 'per_day' WHERE title = 'dinner';
SELECT pg_temp.buy('d1', 'fan1', 'dinner', '1 hour', 8) \g /dev/null
UPDATE public.orders SET event_date_id = pg_temp.id('dinner2') WHERE id = pg_temp.id('d1');
SELECT pg_temp.ok(pg_temp.fits('host', 'under_half_sold', 'eve', 'event_coming_up:' || pg_temp.id('dinner1') || ':d', 'diary', 'dinner') AND NOT pg_temp.fits('host', 'under_half_sold', 'eve', 'event_coming_up:' || pg_temp.id('dinner2') || ':d', 'diary', 'dinner'), 'CR host under_half_sold: each day on its own when places are per day');

INSERT INTO public.event_scanners (event_id, user_id) VALUES (pg_temp.id('soon'), pg_temp.id('fan9'));
SELECT pg_temp.both('host', 'nobody_on_door', pg_temp.fits('host', 'nobody_on_door', 'hal', 'k', 'busy', 'far'), pg_temp.fits('host', 'nobody_on_door', 'hal', 'k', 'busy', 'soon'), 'someone put on this event''s door');

SELECT pg_temp.follow('fan' || n, 'quiet', make_interval(mins => 100 - n)) FROM generate_series(1, 11) n \g /dev/null
SELECT pg_temp.both('host', 'follower_10_50_100', pg_temp.fits('host', 'follower_10_50_100', 'gus', 'brand_followed:' || pg_temp.id('fan10>quiet'), 'quiet', NULL), pg_temp.fits('host', 'follower_10_50_100', 'gus', 'brand_followed:' || pg_temp.id('fan11>quiet'), 'quiet', NULL), 'the tenth follow, whoever comes after');
SELECT pg_temp.both('host', 'sold_before', pg_temp.fits('host', 'sold_before', 'ann', 'k', 'old', NULL), pg_temp.fits('host', 'sold_before', 'hal', 'k', 'busy', NULL), 'a paid ticket, not a free one');
SELECT pg_temp.follow('fan' || n, 'empty', '1 hour') FROM generate_series(1, 20) n \g /dev/null
SELECT pg_temp.both('host', 'followers_20', pg_temp.fits('host', 'followers_20', 'fay', 'k', 'empty', NULL), pg_temp.fits('host', 'followers_20', 'gus', 'k', 'quiet', NULL), 'twenty, not eleven');

-- ── The conditions for explorers ───────────────────────────────────────────────────────────────────
SELECT pg_temp.both('explorer', 'no_ticket', pg_temp.fits('explorer', 'no_ticket', 'gus', 'k', NULL, NULL), pg_temp.fits('explorer', 'no_ticket', 'cat', 'k', NULL, NULL), 'neither a ticket nor a place on a guest list');
SELECT pg_temp.ok(NOT pg_temp.fits('explorer', 'no_ticket', 'fan1', 'k', NULL, NULL), 'CR explorer no_ticket: a guest list counts');
SELECT pg_temp.both('explorer', 'follows_nobody', pg_temp.fits('explorer', 'follows_nobody', 'cat', 'k', NULL, NULL), pg_temp.fits('explorer', 'follows_nobody', 'fan1', 'k', NULL, NULL), 'follows no host');

UPDATE public.seeding_cities SET is_live_for_consumers = false WHERE is_live_for_consumers;
INSERT INTO public.seeding_cities (google_place_id, name, country, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers) VALUES
  ('cr-lagos', 'Lagos', 'Nigeria (test)', 6.5, 3.4, 6.3, 3.1, 6.8, 3.7, true), ('cr-raleigh', 'Raleigh', 'United States (test)', 35.8, -78.6, 35.6, -78.9, 36.0, -78.4, true);
INSERT INTO public.user_map_settings (user_id, approximate_lat, approximate_lng) VALUES (pg_temp.id('cat'), 6.45, 3.4), (pg_temp.id('dan'), 6.45, 3.4);
-- Dan is in Lagos and chose Raleigh.
INSERT INTO public.preferences (profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.id('dan'), false, 35.8, -78.6);
SELECT pg_temp.both('explorer', 'in_lagos', pg_temp.fits('explorer', 'in_lagos', 'cat', 'k', NULL, NULL), pg_temp.fits('explorer', 'in_lagos', 'dan', 'k', NULL, NULL), 'the city they chose comes first');
SELECT pg_temp.ok(NOT pg_temp.fits('explorer', 'in_lagos', 'gus', 'k', NULL, NULL), 'CR explorer in_lagos: somebody whose place we do not know does not fit');

INSERT INTO public.push_devices (app, user_id, platform, token, source, permission) SELECT 'consumer', pg_temp.id(w), 'ios', repeat('a', 40) || w, 'app', p FROM (VALUES ('cat', 'granted'), ('dan', 'denied'), ('gus', 'granted'), ('hal', 'granted')) v(w, p);
INSERT INTO public.notification_channel_prefs (user_id, category_key, channel, enabled) VALUES (pg_temp.id('gus'), 'mingla_updates', 'push', false);
INSERT INTO public.notification_preferences (user_id, push_enabled) VALUES (pg_temp.id('hal'), false);
SELECT pg_temp.both('explorer', 'push_on', pg_temp.fits('explorer', 'push_on', 'cat', 'k', NULL, NULL), pg_temp.fits('explorer', 'push_on', w, 'k', NULL, NULL), w || ' has it off in one place') FROM unnest(ARRAY['dan', 'gus', 'hal', 'fay']) w;

SELECT pg_temp.both('explorer', 'no_ticket_for_it', pg_temp.fits('explorer', 'no_ticket_for_it', 'cat', 'k', 'busy', 'soon'), pg_temp.fits('explorer', 'no_ticket_for_it', 'cat', 'k', 'old', 'fresh') OR pg_temp.fits('explorer', 'no_ticket_for_it', 'fan1', 'k', 'old', 'rsvp'), 'a ticket for another event does not count');
SELECT pg_temp.both('explorer', 'next_7_days', pg_temp.fits('explorer', 'next_7_days', 'cat', 'k', 'busy', 'soon'), pg_temp.fits('explorer', 'next_7_days', 'cat', 'k', 'busy', 'far'), 'from now to seven days');
SELECT pg_temp.type('type-full', 'hidden', 1), pg_temp.event('full', 'busy', '1 day'), pg_temp.type('t-full', 'full', 2), pg_temp.buy('f1', 'fan1', 'full', '1 hour', 2, t => 't-full') \g /dev/null
SELECT pg_temp.both('explorer', 'still_has_tickets', pg_temp.fits('explorer', 'still_has_tickets', 'cat', 'k', 'busy', 'soon') AND pg_temp.fits('explorer', 'still_has_tickets', 'cat', 'k', 'busy', 'far'), pg_temp.fits('explorer', 'still_has_tickets', 'cat', 'k', 'busy', 'full'), 'places left or no limit, not sold out');
UPDATE public.events SET bookings_closed = true WHERE title = 'far';
SELECT pg_temp.ok(NOT pg_temp.fits('explorer', 'still_has_tickets', 'cat', 'k', 'busy', 'far'), 'CR explorer still_has_tickets: closed is closed');

SELECT pg_temp.buy('c2', 'cat', 'soon', '5 minutes') \g /dev/null
SELECT pg_temp.both('explorer', 'first_ticket', pg_temp.fits('explorer', 'first_ticket', 'cat', 'got_ticket:' || pg_temp.id('o1'), 'old', 'fresh'), pg_temp.fits('explorer', 'first_ticket', 'cat', 'got_ticket:' || pg_temp.id('c2'), 'busy', 'soon'), 'the first order, even when another followed');
SELECT pg_temp.both('explorer', 'bought_one', pg_temp.fits('explorer', 'bought_one', 'cat', 'got_ticket:' || pg_temp.id('c2'), 'busy', 'soon'), pg_temp.fits('explorer', 'bought_one', 'cat', 'got_ticket:' || pg_temp.id('o1'), 'old', 'fresh'), 'one place');
UPDATE public.tickets SET admits_count = 4 WHERE order_id = pg_temp.id('c2');
SELECT pg_temp.ok(NOT pg_temp.fits('explorer', 'bought_one', 'cat', 'got_ticket:' || pg_temp.id('c2'), 'busy', 'soon'), 'CR explorer bought_one: a table for four is not one');
SELECT pg_temp.both('explorer', 'not_following_host', pg_temp.fits('explorer', 'not_following_host', 'cat', 'k', 'old', 'fresh'), pg_temp.fits('explorer', 'not_following_host', 'fan1', 'k', 'old', 'fresh'), 'this host');
SELECT pg_temp.both('explorer', 'first_event', pg_temp.fits('explorer', 'first_event', 'cat', 'checked_in:x', 'old', 'fresh', '10 minutes'), pg_temp.fits('explorer', 'first_event', 'dan', 'checked_in:x', 'old', 'fresh', '10 minutes'), 'Dan was at another event two hours earlier');
SELECT pg_temp.both('explorer', 'no_ticket_from_them', pg_temp.fits('explorer', 'no_ticket_from_them', 'cat', 'k', 'quiet', NULL), pg_temp.fits('explorer', 'no_ticket_from_them', 'cat', 'k', 'old', NULL), 'no ticket for any of their events');
UPDATE public.events SET visibility = 'hidden' WHERE brand_id = pg_temp.id('busy');
SELECT pg_temp.both('explorer', 'host_event_live', pg_temp.fits('explorer', 'host_event_live', 'cat', 'k', 'old', NULL), pg_temp.fits('explorer', 'host_event_live', 'cat', 'k', 'busy', NULL), 'one that anybody can find');

-- ── One person or everyone ─────────────────────────────────────────────────────────────────────────
-- The runner asks about one person, the count about everyone. For each start with none, each one and all of its conditions.
CREATE TEMP TABLE asked AS SELECT l.app, l.starts, c.conds, 0 AS people, 0 AS fits FROM private.custom_alert_lists_v1() l
  CROSS JOIN LATERAL (SELECT '{}'::text[] AS conds UNION ALL SELECT ARRAY[x] FROM unnest(l.conditions) x UNION ALL SELECT l.conditions) c;
UPDATE public.profiles SET created_at = now() - interval '1 day' WHERE id IN (pg_temp.id('gus'), pg_temp.id('hal'));
CREATE FUNCTION pg_temp.same() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE k record; a public.custom_alerts%ROWTYPE; v public.custom_alert_people[]; p public.custom_alert_people; v_all text; v_one text; w text; BEGIN
  FOR k IN SELECT * FROM asked LOOP
    a.app := k.app; a.starts := k.starts; a.conditions := k.conds; a.wait := CASE k.starts WHEN 'event_coming_up' THEN 'before_7d' ELSE '1h' END; a.opens := 'x';
    SELECT array_agg(ROW(s.n, NULL, s.user_id, s.start_key, s.brand_id, s.event_id, s.started_at, s.due_at, NULL, NULL, NULL, NULL, NULL)::public.custom_alert_people) INTO v
      FROM (SELECT row_number() OVER (ORDER BY x.start_key, x.user_id) AS n, x.* FROM private.custom_alert_starts_v1(a, now() - interval '45 days', now() + interval '20 days') x WHERE pg_temp.ours(x.user_id)) s;
    SELECT string_agg(x.id || COALESCE(' ' || x.why, ''), ',' ORDER BY x.id) INTO v_all FROM private.custom_alert_why_not_v1(a, v) x;
    v_one := NULL;
    FOREACH p IN ARRAY v LOOP
      SELECT x.id || COALESCE(' ' || x.why, '') INTO STRICT w FROM private.custom_alert_why_not_v1(a, ARRAY[p]) x; v_one := concat_ws(',', v_one, w);
    END LOOP;
    IF v_all IS DISTINCT FROM v_one THEN RETURN k.starts || ' ' || k.conds::text || ': together ' || v_all || ', one by one ' || v_one; END IF;
    UPDATE asked SET people = cardinality(v), fits = (SELECT count(*) FROM private.custom_alert_why_not_v1(a, v) x WHERE x.why IS NULL) WHERE app = k.app AND starts = k.starts AND conds = k.conds;
  END LOOP; RETURN 'the same'; END $f$;
SELECT pg_temp.eq(pg_temp.same(), 'the same', 'CR everyone at once and one at a time get the same answers');
SELECT pg_temp.eq((SELECT string_agg(starts, ',' ORDER BY starts) FROM asked WHERE conds = '{}' AND (people < 2 OR fits = 0)), NULL, 'CR and every start had people to compare');
-- What the team said about an account comes first, then its addresses.
INSERT INTO public.admin_internal_accounts (user_id, is_internal, reason, marked_by) VALUES (pg_temp.id('fan2'), false, 'test', 'test');
UPDATE auth.users SET email = 'test.' || email WHERE id IN (pg_temp.id('fan1'), pg_temp.id('fan2'));
SELECT pg_temp.eq((SELECT string_agg(w, ',' ORDER BY w) FROM words WHERE public.admin_account_is_internal(pg_temp.id(w))), 'fan1,test', 'CR a test address counts, unless the team said otherwise');
SELECT pg_temp.eq((SELECT string_agg(pg_temp.word(x), ',' ORDER BY pg_temp.word(x)) FROM public.admin_internal_accounts_v1(ARRAY(SELECT pg_temp.id(w) FROM words)) x), 'fan1,test', 'CR and the list gives the same as one at a time');
SELECT pg_temp.ok(public.admin_account_is_internal(NULL) IS FALSE AND public.admin_account_is_internal(gen_random_uuid()) IS FALSE, 'CR nobody is not an internal account');

-- ── The list ───────────────────────────────────────────────────────────────────────────────────────
SELECT pg_temp.eq((SELECT string_agg(DISTINCT l.app || ' ' || c, ', ') FROM private.custom_alert_lists_v1() l, unnest(l.conditions) c WHERE NOT EXISTS (SELECT 1 FROM tried t WHERE t.app = l.app AND t.cond = c)), NULL, 'CR every condition on the list was tried here');
-- The table's own check and the list name the same ten starts.
SELECT pg_temp.eq((SELECT string_agg(l.starts, ',' ORDER BY l.starts) FROM private.custom_alert_lists_v1() l WHERE pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'custom_alerts_starts')) LIKE '%''' || l.starts || '''%'),
  'brand_created,brand_followed,checked_in,event_coming_up,event_live,followed_host,got_ticket,joined,no_new_event,saved', 'CR ten starts');
SELECT pg_temp.eq((SELECT string_agg(p.oid::regprocedure::text, ', ') FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'custom\_%'
  AND (p.provolatile = 'v' AND p.proname ~ '^custom_(start|cond)' OR NOT 'search_path=""' = ANY (p.proconfig) OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE'))), NULL, 'CR they only read, have a fixed search_path, and nobody can call them directly');
ROLLBACK;
