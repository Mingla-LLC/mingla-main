-- MINGLA-INVARIANT: I-4928-SWEEP-CARD-ISOLATION | issue #4928 | Every unfinished_checkouts_sweep row, Work card rows included, runs in its own exception block ending with SET CONSTRAINTS ALL IMMEDIATE: a row whose card fails a deferred check is rolled back alone, gets last_error and stays unfinished, the other rows get their cards, and the run commits with no deferred failure left.
-- MINGLA-INVARIANT: I-4928-ADMIN-STAFF-ONLY | issue #4928 | admin_unfinished_checkouts_summary, admin_unfinished_checkouts_people and admin_checkout_recovery_set_enabled refuse anyone who is not current Mingla staff (42501) and are not executable by anon; their answers carry no email or phone key or value; the phone appears only in the staff-only Work card; the switch changes only with a reason and an audit row.
-- MINGLA-INVARIANT: I-4928-CARD-NO-DEFAULT-PERSON | issue #4928 | No unfinished_checkout* or admin checkout-recovery function names a literal person (email address); Work cards go through ops_auto_card_upsert with auto_key unfinished_checkout:<record id>, one per person per event, only for a live Mingla-run campaign and a person with a phone.
-- issue #4928 S6 — Admin page and Work cards (20290201004928_issue_4928_unfinished_checkouts.sql §10).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
--
--   AD-0  objects: the three admin functions are SECURITY DEFINER with a pinned search_path,
--         executable by authenticated and not anon; the internal helpers by neither; the paid card
--         trigger exists; no function names a literal person (I-4928-CARD-NO-DEFAULT-PERSON)
--   AD-1  staff only: a brand owner who is not staff, a revoked staff member and anon are refused
--         on every admin function; active staff are answered (SC-G1)
--   AD-2  switch (SC-G2): OFF at apply; set_enabled needs a reason, flips the flag and writes an
--         admin_audit_log row naming the staff member; with the switch off the sweep makes no card
--   AD-3  traffic: the sweep resolves the stored click id to mingla_ad / host_ad / none
--   AD-4  Work cards (SC-G3, D7-A): exactly one card for an unfinished person with a phone on an
--         event in a live Mingla-run campaign, made through ops_auto_card_upsert with
--         auto_key unfinished_checkout:<id>, the route card's people, the wa.me link only in its
--         instructions; none for no phone, a test person, a host-run, organic or paused-campaign
--         event; a second sweep makes no second card
--   AD-5  the card closes itself "Recovered · {amount}" when the person pays (orders trigger), and
--         "Closed: the event has started." from the sweep
--   AD-6  summary numbers: the five stats, the per-event table with traffic, host and country
--         filters, a bad period or country is 22023 (SC-G1)
--   AD-7  people list: the host's row shape with outcome, traffic and the Work card; no contact
--   AD-8  row isolation (I-4928-SWEEP-ROW-ISOLATION, I-4928-SWEEP-CARD-ISOLATION): 500 eligible people, one whose card fails the
--         deferred people check: 499 cards, that row gets last_error and stays unfinished, the
--         run commits with nothing deferred left to fail; under a route card one level down the
--         plan is refused and the card is made with the steps in words
--
-- Fails on revert: without §10 every block fails (the functions do not exist); with the card
-- pass removed AD-4 fails; with the staff check removed AD-1 fails; with SET CONSTRAINTS ALL
-- IMMEDIATE removed from the card pass AD-8 fails (the deferred failure escapes the row).
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('a4928:' || p_tag)::uuid $$;

-- Runs p_sql as p_user under p_role; answers its text result or ERR:<sqlstate>:<message>.
CREATE FUNCTION pg_temp.call(p_user uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $$;

CREATE FUNCTION pg_temp.staff(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.call(pg_temp.u('staff'), 'authenticated', p_sql);
BEGIN
  IF v LIKE 'ERR:%' THEN RAISE EXCEPTION 'staff call failed: % (%)', v, p_sql; END IF;
  RETURN v::jsonb;
END $$;

-- Every object key anywhere in a jsonb value.
CREATE FUNCTION pg_temp.all_keys(p jsonb) RETURNS text[] LANGUAGE sql AS $$
  WITH RECURSIVE walk(v) AS (
    SELECT p
    UNION ALL
    SELECT c.v FROM walk w,
      LATERAL (SELECT e.value AS v FROM jsonb_each(CASE WHEN jsonb_typeof(w.v) = 'object' THEN w.v ELSE '{}'::jsonb END) e
               UNION ALL
               SELECT a.value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.v) = 'array' THEN w.v ELSE '[]'::jsonb END) a) c)
  SELECT COALESCE(array_agg(DISTINCT k), ARRAY[]::text[])
    FROM walk, LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(walk.v) = 'object' THEN walk.v ELSE '{}'::jsonb END) k
$$;

CREATE FUNCTION pg_temp.no_contact(p jsonb, p_what text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_text text := lower(COALESCE(p::text, ''));
BEGIN
  PERFORM pg_temp.ok(NOT (pg_temp.all_keys(p) && ARRAY['email','phone','phone_e164','phoneE164','contact',
      'contact_email','contact_phone','wa','buyer_email','buyer_phone_e164','phoneCountry','phone_country']),
    'AD-7 ' || p_what || ': no contact key');
  PERFORM pg_temp.ok(v_text !~ '@a4928-guest\.com' AND v_text !~ '80300000' AND v_text !~ 'wa\.me',
    'AD-7 ' || p_what || ': no seeded email, phone or WhatsApp link');
END $$;

-- An open person who left 40 minutes ago (the sweep marks them unfinished).
CREATE FUNCTION pg_temp.person(p_tag text, p_event text, p_name text, p_email text, p_phone text,
  p_click text DEFAULT NULL, p_test boolean DEFAULT false, p_total bigint DEFAULT 4725000)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, email, phone_e164,
    cart, cart_total_minor, currency, step, surface, status, is_test, attribution_click_id,
    created_at, last_activity_at)
  VALUES (pg_temp.u(p_tag), pg_temp.u('key:' || p_tag), pg_temp.u(p_event),
          (SELECT brand_id FROM public.events WHERE id = pg_temp.u(p_event)), p_name, p_email, p_phone,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('ticket_type_id', pg_temp.u('tt_e1'), 'qty', 1))),
          p_total, 'NGN', 'details', 'web', 'open', p_test, p_click,
          now() - interval '45 minutes', now() - interval '40 minutes')
  RETURNING id
$$;

CREATE FUNCTION pg_temp.card_of(p_tag text) RETURNS uuid LANGUAGE sql AS $$
  SELECT w.id FROM public.ops_work_cards w WHERE w.auto_key = 'unfinished_checkout:' || pg_temp.u(p_tag)::text
   ORDER BY w.created_at LIMIT 1
$$;

BEGIN;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $fixture$
DECLARE v_tag text; v_route uuid;
BEGIN
  FOREACH v_tag IN ARRAY ARRAY['staff','gone','host','routeown','routewatch','buyer','camp'] LOOP
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(v_tag), 'a4928-' || v_tag || '@a4928-staff.com');
    INSERT INTO public.profiles(id, email, display_name, first_name, last_name)
    VALUES (pg_temp.u(v_tag), 'a4928-' || v_tag || '@a4928-staff.com', initcap(v_tag) || ' Person', initcap(v_tag), 'Person')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.admin_users(email, role, status, accepted_at) VALUES
    ('a4928-staff@a4928-staff.com', 'admin', 'active', now()),
    ('a4928-routeown@a4928-staff.com', 'admin', 'active', now()),
    ('a4928-routewatch@a4928-staff.com', 'admin', 'active', now()),
    ('a4928-camp@a4928-staff.com', 'admin', 'active', now()),
    ('a4928-gone@a4928-staff.com', 'admin', 'revoked', now());

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_country)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club 4928', 'a4928-brand', 'NGN', 'NG'),
         (pg_temp.u('brand_b'), pg_temp.u('host'), 'Lantern Room 4928', 'a4928-brand-b', 'NGN', 'US');
  INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
  VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now()),
         (pg_temp.u('brand_b'), pg_temp.u('host'), 'brand_owner', now());
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency)
  VALUES (pg_temp.u('e1'), pg_temp.u('brand'), 'Rooftop Supper', 'a4928-e1', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('e2'), pg_temp.u('brand'), 'Jazz in the Garden', 'a4928-e2', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN'),
         (pg_temp.u('e3'), pg_temp.u('brand_b'), 'Sunday Brunch Social', 'a4928-e3', 'event', 'scheduled', 'public', 'UTC', 'NGN'),
         (pg_temp.u('e4'), pg_temp.u('brand'), 'Paused Night', 'a4928-e4', 'event', 'scheduled', 'public', 'UTC', 'NGN'),
         (pg_temp.u('e5'), pg_temp.u('brand_b'), 'Big Isolation Night', 'a4928-e5', 'event', 'scheduled', 'public', 'UTC', 'NGN');
  INSERT INTO public.event_dates(event_id, start_at, end_at, timezone, is_master)
  SELECT pg_temp.u(t), now() + interval '5 days', now() + interval '5 days 4 hours', 'UTC', true
    FROM unnest(ARRAY['e1','e2','e3','e4','e5']) t;
  INSERT INTO public.ticket_types(id, event_id, name, price_cents, currency, quantity_total, is_unlimited)
  VALUES (pg_temp.u('tt_e1'), pg_temp.u('e1'), 'VIP seat', 4725000, 'NGN', 100, false);
  -- Campaigns: e1 Mingla-run and live, e2 host-run and live, e4 Mingla-run but paused, e5 Mingla-run.
  INSERT INTO public.ad_campaigns(id, connection_id, platform, external_campaign_id, name, objective, status,
    dest_page_type, dest_brand_slug, dest_event_id, dest_url, dest_smart_link, owner_kind, currency, created_by,
    starts_at, ends_at)
  VALUES (pg_temp.u('c1'), pg_temp.u('conn'), 'meta', 'a4928-c1', 'Rooftop push', 'OUTCOME_TRAFFIC', 'ACTIVE',
          'event', 'a4928-brand', pg_temp.u('e1'), 'https://example.test/e1', 'https://example.test/e1', 'mingla', 'USD',
          pg_temp.u('camp'), now() - interval '1 day', now() + interval '6 days'),
         (pg_temp.u('c2'), pg_temp.u('conn'), 'meta', 'a4928-c2', 'Jazz host ads', 'OUTCOME_TRAFFIC', 'ACTIVE',
          'event', 'a4928-brand', pg_temp.u('e2'), 'https://example.test/e2', 'https://example.test/e2', 'host', 'USD',
          pg_temp.u('host'), now() - interval '1 day', NULL),
         (pg_temp.u('c4'), pg_temp.u('conn'), 'meta', 'a4928-c4', 'Paused push', 'OUTCOME_TRAFFIC', 'PAUSED',
          'event', 'a4928-brand', pg_temp.u('e4'), 'https://example.test/e4', 'https://example.test/e4', 'mingla', 'USD',
          pg_temp.u('camp'), NULL, NULL),
         (pg_temp.u('c5'), pg_temp.u('conn'), 'tiktok', 'a4928-c5', 'Isolation push', 'TRAFFIC', 'ACTIVE',
          'event', 'a4928-brand-b', pg_temp.u('e5'), 'https://example.test/e5', 'https://example.test/e5', 'mingla', 'USD',
          pg_temp.u('camp'), NULL, NULL);
  INSERT INTO public.ad_attribution_touches(click_id, network, surface, campaign_id, dest_event_id)
  VALUES ('a4928-clk-mingla', 'meta', 'web', pg_temp.u('c1'), pg_temp.u('e1')),
         ('a4928-clk-host', 'meta', 'web', pg_temp.u('c2'), pg_temp.u('e2'));
  PERFORM set_config('session_replication_role', 'origin', true);

  -- The route card automatic unfinished_checkout cards go under (Admin > Settings > Automatic cards).
  INSERT INTO public.ops_work_cards (title, instructions, done_means, due_on, due_source, sprint_id, status, created_by, updated_by)
  VALUES ('A4928 Checkout follow-ups', 'Follow up people who left a Mingla-run campaign checkout.', 'Every card is closed.',
          current_date + 30, 'explicit', public.ops_sprint_ensure(current_date), 'todo',
          'a4928-staff@a4928-staff.com', 'a4928-staff@a4928-staff.com')
  RETURNING id INTO v_route;
  INSERT INTO public.ops_work_people (card_id, email, role, added_by)
  VALUES (v_route, 'a4928-routeown@a4928-staff.com', 'owner', 'a4928-staff@a4928-staff.com'),
         (v_route, 'a4928-routewatch@a4928-staff.com', 'watcher', 'a4928-staff@a4928-staff.com');
  INSERT INTO public.ops_settings (key, value, updated_by)
  VALUES ('auto_card_routes', jsonb_build_object('routes', jsonb_build_object('unfinished_checkout', v_route), 'fallback', v_route),
          'a4928-staff@a4928-staff.com')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  CREATE TEMP TABLE a4928_route (id uuid) ON COMMIT DROP;
  INSERT INTO a4928_route VALUES (v_route);

  -- e1 (Mingla-run): Ken (email + phone, Mingla click), Ada (email only, unsubscribed), Tess (test,
  -- phone), Bo (phone only). e2 (host-run): Hal (phone, host click), Cy (email, will pay after a
  -- reminder). e3 (organic): Ola (phone). e4 (paused Mingla campaign): Pia (phone).
  PERFORM pg_temp.person('ken', 'e1', 'Ken Example', 'ken@a4928-guest.com', '+2348030000001', 'a4928-clk-mingla');
  PERFORM pg_temp.person('ada', 'e1', 'Ada Placeholder', 'ada@a4928-guest.com', NULL);
  PERFORM pg_temp.person('tess', 'e1', 'Tess Test', 'tess@a4928-guest.com', '+2348030000003', NULL, true);
  PERFORM pg_temp.person('bo', 'e1', 'Bo Sample', NULL, '+2348030000004');
  PERFORM pg_temp.person('hal', 'e2', 'Hal Sample', NULL, '+2348030000005', 'a4928-clk-host');
  PERFORM pg_temp.person('cy', 'e2', 'Cy Sample', 'cy@a4928-guest.com', NULL, NULL, false, 3165000);
  PERFORM pg_temp.person('ola', 'e3', 'Ola Sample', NULL, '+2348030000007', 'a4928-clk-unknown');
  PERFORM pg_temp.person('pia', 'e4', 'Pia Sample', NULL, '+2348030000008');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, unsubscribed_at)
  VALUES ('ada@a4928-guest.com', 'email', 'global', now() - interval '1 day');
END
$fixture$;

-- AD-0 -----------------------------------------------------------------------------------------
DO $ad0$
DECLARE r record; v_bad text;
BEGIN
  FOR r IN SELECT p.oid, p.proname, p.prosecdef, p.proconfig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('admin_unfinished_checkouts_summary','admin_unfinished_checkouts_people',
                                'admin_checkout_recovery_set_enabled') LOOP
    PERFORM pg_temp.ok(r.prosecdef AND r.proconfig::text LIKE '%search_path=public, pg_temp%',
      'AD-0 ' || r.proname || ' is SECURITY DEFINER with a pinned search_path');
    PERFORM pg_temp.ok(has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.oid, 'EXECUTE'),
      'AD-0 ' || r.proname || ' is executable by authenticated (staff are checked inside), not anon');
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
     AND proname IN ('admin_unfinished_checkouts_summary','admin_unfinished_checkouts_people',
                     'admin_checkout_recovery_set_enabled')) = 3, 'AD-0 the three admin functions exist once each');
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('unfinished_checkout_traffic','unfinished_checkout_mingla_campaign',
                                'unfinished_checkout_recovered_words','unfinished_checkout_card_close',
                                'unfinished_checkout_make_card','unfinished_checkout_card_on_paid',
                                'unfinished_checkouts_sweep','unfinished_checkout_email_unsubscribed',
                                'unfinished_checkout_money_words') LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.oid, 'EXECUTE'),
      'AD-0 internal ' || r.proname || ' is not executable by anon or authenticated');
  END LOOP;
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'unfinished_checkout_card_on_paid'
                               AND tgrelid = 'public.unfinished_checkouts'::regclass),
    'AD-0 the paid card trigger is on unfinished_checkouts');
  SELECT string_agg(p.proname, ', ') INTO v_bad FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND (p.proname LIKE 'unfinished_checkout%' OR p.proname LIKE 'admin_unfinished_checkouts%'
          OR p.proname = 'admin_checkout_recovery_set_enabled')
     AND p.prosrc ~* '[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}';
  PERFORM pg_temp.ok(v_bad IS NULL, 'AD-0 I-4928-CARD-NO-DEFAULT-PERSON: no literal person in any function (' || COALESCE(v_bad, 'none') || ')');
END
$ad0$;

-- AD-1 staff only --------------------------------------------------------------------------------
DO $ad1$
DECLARE v_sql text; v text;
BEGIN
  FOREACH v_sql IN ARRAY ARRAY[
      'SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, NULL)::text',
      format('SELECT public.admin_unfinished_checkouts_people(%L)::text', pg_temp.u('e1')),
      'SELECT public.admin_checkout_recovery_set_enabled(true, ''let me in'')::text'] LOOP
    v := pg_temp.call(pg_temp.u('host'), 'authenticated', v_sql);
    PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'AD-1 a brand owner who is not staff is refused: ' || left(v_sql, 60));
    v := pg_temp.call(pg_temp.u('gone'), 'authenticated', v_sql);
    PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'AD-1 a revoked staff member is refused: ' || left(v_sql, 60));
    v := pg_temp.call(NULL, 'anon', v_sql);
    PERFORM pg_temp.ok(v LIKE 'ERR:42501:%', 'AD-1 anon is refused: ' || left(v_sql, 60));
  END LOOP;
  PERFORM pg_temp.ok((SELECT NOT is_enabled FROM public.feature_flags WHERE flag_key = 'checkout_recovery'),
    'AD-1 nobody refused changed the switch: still off');
  PERFORM pg_temp.ok(pg_temp.staff('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, NULL)::text') ? 'stats',
    'AD-1 active staff are answered');
END
$ad1$;

-- AD-2 / AD-3 switch off at apply; the sweep resolves traffic and makes no card while off ----------
DO $ad2$
DECLARE v jsonb; v_err text;
BEGIN
  PERFORM pg_temp.ok((SELECT NOT is_enabled FROM public.feature_flags WHERE flag_key = 'checkout_recovery'),
    'AD-2 checkout_recovery is OFF at apply');
  v := public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((v->>'unfinished')::int = 7 AND (v->>'tests')::int = 1 AND (v->>'cards')::int = 0,
    'AD-2 switch off: seven marked unfinished, the test person closed, no Work card (' || v::text || ')');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.auto_key LIKE 'unfinished_checkout:%'),
    'AD-2 switch off: no unfinished_checkout card exists');
  PERFORM pg_temp.ok((SELECT traffic FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')) = 'mingla_ad',
    'AD-3 a click from a Mingla-run campaign resolves to mingla_ad');
  PERFORM pg_temp.ok((SELECT traffic FROM public.unfinished_checkouts WHERE id = pg_temp.u('hal')) = 'host_ad',
    'AD-3 a click from a host-run campaign resolves to host_ad');
  PERFORM pg_temp.ok((SELECT traffic FROM public.unfinished_checkouts WHERE id = pg_temp.u('ola')) = 'none'
                 AND (SELECT traffic FROM public.unfinished_checkouts WHERE id = pg_temp.u('bo')) = 'none',
    'AD-3 an unknown click and no click resolve to none');

  -- The switch: a reason is required; staff flip it; the audit log names them.
  v_err := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_checkout_recovery_set_enabled(true, ''  '')::text');
  PERFORM pg_temp.ok(v_err LIKE 'ERR:%reason_required%', 'AD-2 the switch needs a reason (' || v_err || ')');
  v := pg_temp.staff('SELECT public.admin_checkout_recovery_set_enabled(true, ''Counsel signed off (test)'')::text');
  PERFORM pg_temp.ok((v->>'is_enabled')::boolean AND (v->>'changed')::boolean, 'AD-2 staff turn the switch on');
  PERFORM pg_temp.ok((SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'checkout_recovery'), 'AD-2 the flag is on');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.admin_audit_log a WHERE a.target_type = 'feature_flag'
                               AND a.target_id = 'checkout_recovery' AND a.action = 'flag.turn_on'
                               AND a.admin_email = 'a4928-staff@a4928-staff.com' AND a.reason = 'Counsel signed off (test)'),
    'AD-2 the change is logged with the staff member and the reason');
  PERFORM pg_temp.ok((pg_temp.staff('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, NULL)::text')->>'flagOn')::boolean,
    'AD-2 the summary reports the switch on');
END
$ad2$;

-- AD-4 Work cards ---------------------------------------------------------------------------------
DO $ad4$
DECLARE v jsonb; w public.ops_work_cards%ROWTYPE; v_route uuid := (SELECT id FROM a4928_route);
BEGIN
  v := public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((v->>'cards')::int = 2 AND (v->>'failed')::int = 0,
    'AD-4 switch on: the sweep makes two cards (Ken and Bo on the Mingla-run event) (' || v::text || ')');
  PERFORM pg_temp.ok(pg_temp.card_of('ken') IS NOT NULL AND pg_temp.card_of('bo') IS NOT NULL,
    'AD-4 Ken and Bo (phone, Mingla-run campaign) have a card');
  PERFORM pg_temp.ok(pg_temp.card_of('ada') IS NULL, 'AD-4 no card without a phone');
  PERFORM pg_temp.ok(pg_temp.card_of('tess') IS NULL, 'AD-4 no card for a test person');
  PERFORM pg_temp.ok(pg_temp.card_of('hal') IS NULL, 'AD-4 no card on a host-run campaign''s event');
  PERFORM pg_temp.ok(pg_temp.card_of('ola') IS NULL, 'AD-4 no card on an organic event');
  PERFORM pg_temp.ok(pg_temp.card_of('pia') IS NULL, 'AD-4 no card while the Mingla campaign is paused');
  PERFORM pg_temp.ok((SELECT work_card_id FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')) = pg_temp.card_of('ken'),
    'AD-4 the record keeps its card id');

  SELECT * INTO w FROM public.ops_work_cards WHERE id = pg_temp.card_of('ken');
  PERFORM pg_temp.ok(w.title = 'Follow up: Ken Example left Rooftop Supper checkout · ₦47,250',
    'AD-4 the card title (' || w.title || ')');
  PERFORM pg_temp.ok(w.instructions LIKE 'Harmattan Club 4928 · Mingla-run Meta campaign · left on Your details %'
                 AND w.instructions LIKE '%https://wa.me/2348030000001%' AND w.instructions LIKE '%(Africa/Lagos)%',
    'AD-4 the instructions name the brand, the platform, where they left, and the wa.me link (staff only)');
  PERFORM pg_temp.ok(w.parent_id = v_route AND w.status <> 'done', 'AD-4 the card sits open under the kind''s route card');
  PERFORM pg_temp.ok((SELECT string_agg(p.role || ':' || p.email, ',' ORDER BY p.role, p.email) FROM public.ops_work_people p WHERE p.card_id = w.id)
                     = 'owner:a4928-routeown@a4928-staff.com,watcher:a4928-routewatch@a4928-staff.com',
    'AD-4 its people are the route card''s, as every automatic card (no hard-coded person)');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.ops_work_cards c WHERE c.parent_id = w.id) = 4,
    'AD-4 the four follow-up steps are its subtasks');

  -- Exactly one card per person: a second sweep and a direct call make nothing new.
  v := public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((v->>'cards')::int = 0, 'AD-4 a second sweep makes no card');
  PERFORM pg_temp.ok(public.unfinished_checkout_make_card(pg_temp.u('ken'))->>'status' = 'skipped',
    'AD-4 asking again for a record that has its card is skipped');
  UPDATE public.unfinished_checkouts SET work_card_id = NULL, work_card_tried_at = NULL WHERE id = pg_temp.u('ken');
  v := public.unfinished_checkout_make_card(pg_temp.u('ken'));
  PERFORM pg_temp.ok(v->>'status' = 'kept' AND (v->>'id')::uuid = w.id,
    'AD-4 even with the link lost, the same auto_key keeps the same card (' || v::text || ')');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.ops_work_cards c
                       WHERE c.auto_key = 'unfinished_checkout:' || pg_temp.u('ken')::text) = 1,
    'AD-4 exactly one card for Ken');
END
$ad4$;

-- AD-5 the card closes itself -------------------------------------------------------------------
DO $ad5$
DECLARE w public.ops_work_cards%ROWTYPE; v jsonb;
BEGIN
  -- Ken pays (the orders trigger closes his record, then the record's trigger closes his card).
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_name, buyer_email, buyer_phone_e164,
    total_cents, currency, payment_method, payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_ken'), pg_temp.u('e1'), pg_temp.u('buyer'), 'Ken Example', 'ken@a4928-guest.com',
          '+2348030000001', 4725000, 'NGN', 'online_card', 'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((SELECT status FROM public.unfinished_checkouts WHERE id = pg_temp.u('ken')) = 'paid',
    'AD-5 Ken''s record is paid');
  SELECT * INTO w FROM public.ops_work_cards WHERE id = pg_temp.card_of('ken');
  PERFORM pg_temp.ok(w.status = 'done' AND w.close_kind = 'system' AND w.close_reason = 'Recovered · ₦47,250',
    'AD-5 Ken''s card closed itself "Recovered · ₦47,250" (' || COALESCE(w.status, '?') || ' / ' || COALESCE(w.close_reason, '?') || ')');

  -- Cy (host-run event) gets a sent reminder, then pays: recovered (for the summary below).
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, due_at, sent_at)
  VALUES (pg_temp.u('cy'), 'reminder_1', 'email', 'sent', now() - interval '1 day', now() - interval '1 day');
  INSERT INTO public.orders(id, event_id, buyer_name, buyer_email, buyer_phone_e164, total_cents, currency, payment_method,
    payment_status, source, is_door_sale, confirmed_at)
  VALUES (pg_temp.u('o_cy'), pg_temp.u('e2'), 'Cy Sample', 'cy@a4928-guest.com', '+2348030000006', 3165000, 'NGN', 'online_card',
          'paid', 'online_checkout', false, now());
  PERFORM pg_temp.ok((SELECT recovered AND recovered_minor = 3165000 FROM public.unfinished_checkouts WHERE id = pg_temp.u('cy')),
    'AD-5 Cy paid after a sent reminder: recovered');

  -- Rooftop Supper starts: Bo's open card closes itself on the next sweep.
  UPDATE public.event_dates SET start_at = now() - interval '1 hour', end_at = now() + interval '3 hours'
   WHERE event_id = pg_temp.u('e1');
  v := public.unfinished_checkouts_sweep();
  SELECT * INTO w FROM public.ops_work_cards WHERE id = pg_temp.card_of('bo');
  PERFORM pg_temp.ok(w.status = 'done' AND w.close_reason = 'Closed: the event has started.',
    'AD-5 Bo''s card closed itself when the event started (' || v::text || ')');
  UPDATE public.event_dates SET start_at = now() + interval '5 days', end_at = now() + interval '5 days 4 hours'
   WHERE event_id = pg_temp.u('e1');
END
$ad5$;

-- AD-6 summary ----------------------------------------------------------------------------------
DO $ad6$
DECLARE v jsonb; s jsonb; r jsonb; v_err text;
BEGIN
  v := pg_temp.staff('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, NULL)::text');
  s := v->'stats';
  PERFORM pg_temp.ok((s->>'leftCheckout')::int = 7, 'AD-6 Left checkout counts the seven who left (' || s::text || ')');
  PERFORM pg_temp.ok((s->>'couldBeEmailed')::int = 3, 'AD-6 Could be emailed: Ken, Ada, Cy');
  PERFORM pg_temp.ok((s->>'boughtAfterReminder')::int = 1, 'AD-6 Bought after a reminder: Cy');
  PERFORM pg_temp.ok((s->>'paidLater')::int = 2, 'AD-6 Paid later: Ken and Cy');
  PERFORM pg_temp.ok((s->>'unsubscribed')::int = 1, 'AD-6 Unsubscribed: Ada');
  PERFORM pg_temp.ok(s->'recovered' = '[{"currency":"NGN","minor":3165000}]'::jsonb, 'AD-6 Recovered per currency');
  PERFORM pg_temp.ok(jsonb_array_length(v->'rows') = 4, 'AD-6 one table row per event');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'eventId' = pg_temp.u('e1')::text;
  PERFORM pg_temp.ok((r->>'leftCheckout')::int = 3 AND (r->>'hasEmail')::int = 2 AND (r->>'paidLater')::int = 1
                     AND (r->>'boughtAfterReminder')::int = 0 AND r->>'traffic' = 'mingla_ad'
                     AND r->>'brandName' = 'Harmattan Club 4928' AND r->>'eventTitle' = 'Rooftop Supper',
    'AD-6 Rooftop Supper: 3 left, 2 with email, 1 paid later, Mingla ad (' || r::text || ')');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'eventId' = pg_temp.u('e2')::text;
  PERFORM pg_temp.ok(r->>'traffic' = 'host_ad' AND (r->>'recoveredMinor')::bigint = 3165000 AND r->>'currency' = 'NGN',
    'AD-6 Jazz in the Garden: host''s own ads, recovered ₦31,650');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'eventId' = pg_temp.u('e3')::text;
  PERFORM pg_temp.ok(r->>'traffic' = 'none', 'AD-6 Sunday Brunch Social: no ad');
  PERFORM pg_temp.ok(jsonb_array_length(v->'brands') = 2 AND v->'countries' = '["NG","US"]'::jsonb,
    'AD-6 the filter choices list both hosts and both countries');

  v := pg_temp.staff(format('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, %L, NULL)::text', pg_temp.u('brand_b')));
  PERFORM pg_temp.ok((v->'stats'->>'leftCheckout')::int = 1 AND jsonb_array_length(v->'rows') = 1, 'AD-6 the host filter');
  v := pg_temp.staff('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, ''ng'')::text');
  PERFORM pg_temp.ok((v->'stats'->>'leftCheckout')::int = 6, 'AD-6 the country filter (NG)');
  v := pg_temp.staff(format('SELECT public.admin_unfinished_checkouts_summary(%L, %L, NULL, NULL)::text',
         now() - interval '30 days', now() - interval '8 days'));
  PERFORM pg_temp.ok((v->'stats'->>'leftCheckout')::int = 0 AND v->'rows' = '[]'::jsonb, 'AD-6 an earlier period is empty');
  v_err := pg_temp.call(pg_temp.u('staff'), 'authenticated', 'SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, ''NGA'')::text');
  PERFORM pg_temp.ok(v_err LIKE 'ERR:22023:%', 'AD-6 a bad country is 22023');
  v_err := pg_temp.call(pg_temp.u('staff'), 'authenticated',
             format('SELECT public.admin_unfinished_checkouts_summary(%L, %L, NULL, NULL)::text', now(), now() - interval '1 day'));
  PERFORM pg_temp.ok(v_err LIKE 'ERR:22023:%', 'AD-6 a period that ends before it starts is 22023');
  PERFORM pg_temp.no_contact(pg_temp.staff('SELECT public.admin_unfinished_checkouts_summary(NULL, NULL, NULL, NULL)::text'), 'summary');
END
$ad6$;

-- AD-7 people list ------------------------------------------------------------------------------
DO $ad7$
DECLARE v jsonb; r jsonb;
BEGIN
  v := pg_temp.staff(format('SELECT public.admin_unfinished_checkouts_people(%L)::text', pg_temp.u('e1')));
  PERFORM pg_temp.ok(v->'event'->>'title' = 'Rooftop Supper' AND jsonb_array_length(v->'rows') = 3,
    'AD-7 Rooftop Supper lists Ken, Ada and Bo (not the test person)');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'id' = pg_temp.u('ken')::text;
  PERFORM pg_temp.ok(r->>'outcome' = 'paid_later' AND r->>'traffic' = 'mingla_ad' AND r->>'step' = 'details'
                     AND (r->'workCard'->>'open')::boolean = false AND r->>'name' = 'Ken Example',
    'AD-7 Ken: paid later, Mingla ad, stopped on Your details, closed card (' || r::text || ')');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'id' = pg_temp.u('ada')::text;
  PERFORM pg_temp.ok(r->>'outcome' = 'waiting' AND r->>'status' = 'unsubscribed' AND r->'workCard' = 'null'::jsonb,
    'AD-7 Ada: waiting, unsubscribed, no card');
  PERFORM pg_temp.no_contact(v, 'people list');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
      format('SELECT public.admin_unfinished_checkouts_people(%L)::text', pg_temp.u('nope'))) LIKE 'ERR:P0002:%',
    'AD-7 an unknown event is not_found');
END
$ad7$;

-- AD-8 row isolation ----------------------------------------------------------------------------
-- 500 people waiting on a Mingla-run event, each with a phone. One card is poisoned: a test
-- trigger removes its watcher after the upsert, so the deferred people check fails for it alone.
CREATE FUNCTION pg_temp.poison_watcher() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'watcher' AND EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = NEW.card_id
                                         AND w.auto_key = 'unfinished_checkout:' || md5('a4928:iso250')::uuid::text) THEN
    DELETE FROM public.ops_work_people WHERE card_id = NEW.card_id AND role = 'watcher';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER a4928_poison_watcher AFTER INSERT ON public.ops_work_people
  FOR EACH ROW EXECUTE FUNCTION pg_temp.poison_watcher();

DO $ad8$
DECLARE v jsonb; u public.unfinished_checkouts%ROWTYPE; v_ok boolean; v_sub uuid; w public.ops_work_cards%ROWTYPE;
BEGIN
  -- The kind now routes to a card one level down, which takes no subtasks: the maker's first
  -- upsert is refused for its plan and the same card is made without one (the steps in words).
  -- (It also keeps this 500-card run quick: no 2,000 subtasks.)
  -- (An earlier sweep left the constraints immediate; a card is written before its people.)
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO public.ops_work_cards (title, instructions, done_means, due_on, due_source, sprint_id, status, created_by, updated_by, parent_id)
  VALUES ('A4928 Isolation follow-ups', 'Follow up people who left a Mingla-run campaign checkout.', 'Every card is closed.',
          current_date + 30, 'explicit', public.ops_sprint_ensure(current_date), 'todo',
          'a4928-staff@a4928-staff.com', 'a4928-staff@a4928-staff.com', (SELECT id FROM a4928_route))
  RETURNING id INTO v_sub;
  INSERT INTO public.ops_work_people (card_id, email, role, added_by)
  VALUES (v_sub, 'a4928-routeown@a4928-staff.com', 'owner', 'a4928-staff@a4928-staff.com'),
         (v_sub, 'a4928-routewatch@a4928-staff.com', 'watcher', 'a4928-staff@a4928-staff.com');
  SET CONSTRAINTS ALL IMMEDIATE;
  UPDATE public.ops_settings SET value = jsonb_build_object('routes', jsonb_build_object('unfinished_checkout', v_sub),
                                                            'fallback', (SELECT id FROM a4928_route))
   WHERE key = 'auto_card_routes';
  INSERT INTO public.unfinished_checkouts(id, unfinished_key, event_id, brand_id, name, phone_e164, cart,
    cart_total_minor, currency, step, surface, status, created_at, last_activity_at, unfinished_at)
  SELECT pg_temp.u('iso' || g), pg_temp.u('key:iso' || g), pg_temp.u('e5'), pg_temp.u('brand_b'),
         'Iso Person ' || g, '+23481' || lpad(g::text, 8, '0'), '{"lines":[]}'::jsonb, 100000, 'NGN',
         'details', 'web', 'unfinished', now() - interval '2 hours', now() - interval '2 hours',
         now() - interval '1 hour' + make_interval(secs => g)
    FROM generate_series(1, 500) g;
  v := public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((v->>'cards')::int = 499 AND (v->>'failed')::int = 1,
    'AD-8 499 cards made, one row failed (' || v::text || ')');
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = pg_temp.u('iso250');
  PERFORM pg_temp.ok(u.last_error LIKE 'work_card: 23514:%' AND u.work_card_id IS NULL AND u.status = 'unfinished',
    'AD-8 the poisoned row has last_error, no card and is still unfinished (' || COALESCE(u.last_error, '<null>') || ')');
  PERFORM pg_temp.ok(pg_temp.card_of('iso250') IS NULL, 'AD-8 the poisoned card was rolled back with its row');
  SELECT * INTO w FROM public.ops_work_cards WHERE id = pg_temp.card_of('iso1');
  PERFORM pg_temp.ok(w.parent_id = v_sub AND w.instructions LIKE '%Steps: 1. Wait for reminder 1 (automatic).%'
                     AND NOT EXISTS (SELECT 1 FROM public.ops_work_cards c WHERE c.parent_id = w.id),
    'AD-8 under a card one level down the plan is refused, so the card is made with the steps in words and no subtasks');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.unfinished_checkouts x WHERE x.event_id = pg_temp.u('e5')
                        AND x.work_card_id IS NOT NULL) = 499
                 AND (SELECT count(*) FROM public.unfinished_checkouts x WHERE x.event_id = pg_temp.u('e5')
                        AND x.last_error IS NULL) = 499,
    'AD-8 the other 499 rows each have their card and no error');
  -- Nothing deferred is left to fail: the run would commit.
  BEGIN
    SET CONSTRAINTS ALL IMMEDIATE;
    v_ok := true;
  EXCEPTION WHEN others THEN
    v_ok := false;
  END;
  PERFORM pg_temp.ok(v_ok, 'AD-8 no deferred failure is left after the run (it commits)');
  v := public.unfinished_checkouts_sweep();
  PERFORM pg_temp.ok((v->>'cards')::int = 0, 'AD-8 the failed row is not retried within the hour');
END
$ad8$;

ROLLBACK;
