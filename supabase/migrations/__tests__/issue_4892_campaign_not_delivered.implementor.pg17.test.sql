-- #4892 — biz_campaign_not_delivered_v1: who a Blast did not reach, by name.
-- Runs on the fully applied migration chain and rolls back.
--
-- MINGLA-INVARIANT: I-4892-NOT-DELIVERED-NAMES-ONLY-THE-BRANDS-OWN | issue #4892 | The "Didn't get it" read names a recipient and gives a reason only when the sealed target is the brand's own (a Book person or a ticket buyer); a follower gets no name and no reason; no row ever carries a phone, email, user id or digest; only the campaign owner or a brand member may read it.
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE t4892_fail(id serial, line text) ON COMMIT DROP;
GRANT ALL ON t4892_fail TO PUBLIC;
GRANT ALL ON SEQUENCE t4892_fail_id_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN INSERT INTO t4892_fail(line) VALUES (p_name || ' :: ' || COALESCE(p_detail, '')); END IF;
END; $f$;
CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('48920000-0000-4000-8000-' || lpad(p, 12, '0'))::uuid
$f$;
CREATE FUNCTION pg_temp.dg(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT encode(extensions.digest(convert_to(p, 'UTF8'), 'sha256'), 'hex')
$f$;
CREATE FUNCTION pg_temp.r(p_key text) RETURNS text LANGUAGE sql AS $f$
  SELECT current_setting('t4892.' || p_key, true)
$f$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
-- 01 the host, 03 a brand member, 09 a stranger, 11 a follower, 12 a Book
-- person with the app (push), 13 a follower on push.
INSERT INTO auth.users(id, email)
SELECT pg_temp.u(x), 't4892-' || x || '@example.test'
  FROM unnest(ARRAY['01', '03', '09', '11', '12', '13']) x;
INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u('01'), 't4892-01@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at)
VALUES (pg_temp.u('b1'), pg_temp.u('01'), 'Harmattan Club', 'issue-4892-harmattan', 'USD', now(), now());
INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at)
VALUES (pg_temp.u('b1'), pg_temp.u('03'), 'marketing_manager', now());
INSERT INTO public.marketing_audiences(id, account_id, brand_id, name, query_definition)
VALUES (pg_temp.u('a1'), pg_temp.u('01'), pg_temp.u('b1'), 'Everyone',
        jsonb_build_object('kind', 'brand_buyers', 'brand_id', pg_temp.u('b1')));

-- Book people: Adaeze (phone), Chidi (email), Kemi (has the app).
INSERT INTO public.brand_people(id, brand_id, display_name, record_status, linked_user_id) VALUES
  (pg_temp.u('bb1'), pg_temp.u('b1'), 'Adaeze Okafor', 'active', NULL),
  (pg_temp.u('bb2'), pg_temp.u('b1'), 'Chidi Eze', 'active', NULL),
  (pg_temp.u('bb3'), pg_temp.u('b1'), 'Kemi Bello', 'active', pg_temp.u('12')),
  (pg_temp.u('bb4'), pg_temp.u('b1'), 'Dami Ojo', 'active', NULL);
INSERT INTO public.brand_person_contact_methods(id, brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state) VALUES
  (pg_temp.u('dd1'), pg_temp.u('b1'), pg_temp.u('bb1'), 'phone', '+13365550101', 'brand_owned', true, true, 'active', 'unknown'),
  (pg_temp.u('dd2'), pg_temp.u('b1'), pg_temp.u('bb2'), 'email', 'chidi@example.test', 'brand_owned', true, true, 'active', 'unknown'),
  (pg_temp.u('dd4'), pg_temp.u('b1'), pg_temp.u('bb4'), 'phone', '+9991234567', 'brand_owned', true, true, 'active', 'unknown');
-- A ticket buyer known only from an order.
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  (pg_temp.u('ee1'), pg_temp.u('b1'), pg_temp.u('01'), 'Winter Social', 'issue-4892-winter', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb);
INSERT INTO public.orders(id, event_id, buyer_email, buyer_phone_e164, buyer_name, total_cents, currency, payment_status, source, created_at) VALUES
  (pg_temp.u('ff1'), pg_temp.u('ee1'), 'tolu@example.test', '+12025559101', 'Tolu Adebayo', 1000, 'USD', 'paid', 'legacy', now() - interval '1 day');

-- Sealed SMS Blast s1, sealed email Blast m1, push p1, legacy SMS l1 (no execution).
INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload, status, sent_at) VALUES
  (pg_temp.u('c1'), pg_temp.u('01'), pg_temp.u('b1'), pg_temp.u('a1'), 'Winter', 'sms', '{"kind":"sms","body":"Doors at 9"}', 'sent', now()),
  (pg_temp.u('c2'), pg_temp.u('01'), pg_temp.u('b1'), pg_temp.u('a1'), 'Winter', 'email',
   '{"kind":"email","subject":"Doors","body_html":"<p>Doors at 9</p>","body_text":"Doors at 9"}', 'sent', now()),
  (pg_temp.u('c3'), pg_temp.u('01'), pg_temp.u('b1'), pg_temp.u('a1'), 'Winter', 'push', '{"kind":"push","body":"Doors at 9"}', 'sent', now()),
  (pg_temp.u('c4'), pg_temp.u('01'), pg_temp.u('b1'), pg_temp.u('a1'), 'Old list', 'sms', '{"kind":"sms","body":"Doors at 9"}', 'sent', now());
INSERT INTO public.marketing_book_send_executions(
  id, brand_id, campaign_id, actor_id, client_request_id, quote_version, quote_hash, content_hash,
  selected_count, reachable_count, suppressed_count, unavailable_count, sms_segment_count,
  estimated_cost_minor, currency, cost_kind, quoted_at, scheduled_for, send_mode, ratebook_ids, source_references)
VALUES
  (pg_temp.u('ea1'), pg_temp.u('b1'), pg_temp.u('c1'), pg_temp.u('01'), pg_temp.u('fa1'), 1, repeat('a', 64), repeat('b', 64),
   4, 4, 0, 0, 4, 316, 'USD', 'provider_estimate', now(), now(), 'now', '[]', '[]'),
  (pg_temp.u('ea2'), pg_temp.u('b1'), pg_temp.u('c2'), pg_temp.u('01'), pg_temp.u('fa2'), 1, repeat('a', 64), repeat('b', 64),
   2, 2, 0, 0, 0, NULL, NULL, 'not_metered', now(), now(), 'now', '[]', '[]'),
  (pg_temp.u('ea3'), pg_temp.u('b1'), pg_temp.u('c3'), pg_temp.u('01'), pg_temp.u('fa3'), 1, repeat('a', 64), repeat('b', 64),
   3, 3, 0, 0, 0, NULL, NULL, 'not_metered', now(), now(), 'now', '[]', '[]');

-- SMS targets: Adaeze (Book), Tolu (buyer), a follower, and one delivered.
INSERT INTO public.marketing_book_send_targets(execution_id, brand_person_id, contact_method_id, contact_value_digest, channel, outcome, reason, segment_count, allocated_cost_minor)
VALUES (pg_temp.u('ea1'), pg_temp.u('bb1'), pg_temp.u('dd1'), pg_temp.dg('+13365550101'), 'sms', 'queued', 'allowed', 1, 79);
INSERT INTO public.marketing_book_send_targets(execution_id, buyer_contact_key, contact_value_digest, channel, outcome, reason, segment_count, allocated_cost_minor)
VALUES (pg_temp.u('ea1'), pg_temp.dg('tolu@example.test'), pg_temp.dg('+12025559101'), 'sms', 'queued', 'allowed', 1, 79);
INSERT INTO public.marketing_book_send_targets(execution_id, recipient_user_id, ring, circle_snapshot_version, contact_value_digest, channel, outcome, reason, segment_count, allocated_cost_minor)
VALUES (pg_temp.u('ea1'), pg_temp.u('11'), 'follower', 1, pg_temp.dg('+12025550111'), 'sms', 'queued', 'allowed', 1, 79);
-- #4892 review: sealed at the quote as unpriced (no message row is ever
-- written): a Book person on +999 and a follower on +999.
INSERT INTO public.marketing_book_send_targets(execution_id, brand_person_id, contact_method_id, contact_value_digest, channel, outcome, reason, segment_count)
VALUES (pg_temp.u('ea1'), pg_temp.u('bb4'), pg_temp.u('dd4'), pg_temp.dg('+9991234567'), 'sms', 'queued', 'allowed', 0);
INSERT INTO public.marketing_book_send_targets(execution_id, recipient_user_id, ring, circle_snapshot_version, contact_value_digest, channel, outcome, reason, segment_count)
VALUES (pg_temp.u('ea1'), pg_temp.u('13'), 'follower', 1, pg_temp.dg('+9991234568'), 'sms', 'queued', 'allowed', 0);
INSERT INTO public.marketing_book_send_targets(execution_id, brand_person_id, contact_method_id, contact_value_digest, channel, outcome, reason)
VALUES (pg_temp.u('ea2'), pg_temp.u('bb2'), pg_temp.u('dd2'), pg_temp.dg('chidi@example.test'), 'email', 'queued', 'allowed');

INSERT INTO public.marketing_messages(campaign_id, recipient_phone, recipient_email, channel, status, failure_reason) VALUES
  (pg_temp.u('c1'), '+13365550101', NULL, 'sms', 'failed', 'unknown_timezone'),
  (pg_temp.u('c1'), '+12025559101', NULL, 'sms', 'failed', 'recipient_opted_out'),
  (pg_temp.u('c1'), '+12025550111', NULL, 'sms', 'failed', 'invalid_recipient'),
  (pg_temp.u('c1'), '+12025550199', NULL, 'sms', 'delivered', NULL),
  (pg_temp.u('c1'), '+12025550198', NULL, 'sms', 'deferred', 'quiet_hours_deferred'),
  (pg_temp.u('c2'), NULL, 'Chidi@Example.test ', 'email', 'bounced', 'resend_bounce:MailboxFull'),
  (pg_temp.u('c2'), NULL, 'someone@example.test', 'email', 'unsubscribed', NULL),
  (pg_temp.u('c4'), '+12025550177', NULL, 'sms', 'failed', 'sms_unpriced_country');
INSERT INTO public.marketing_push_messages(campaign_id, execution_id, user_id, reason, status, failure_reason) VALUES
  (pg_temp.u('c3'), pg_temp.u('ea3'), pg_temp.u('12'), 'book', 'skipped', 'no_device'),
  (pg_temp.u('c3'), pg_temp.u('ea3'), pg_temp.u('13'), 'follower', 'skipped', 'can_send_denied'),
  (pg_temp.u('c3'), pg_temp.u('ea3'), pg_temp.u('11'), 'follower', 'sent', NULL);

-- ── Reads as the host ───────────────────────────────────────────────────────
CREATE TEMP TABLE t4892_rows(campaign text, display_name text, channel text, status text, reason_code text, recipient_kind text) ON COMMIT DROP;
GRANT ALL ON t4892_rows TO PUBLIC;

SELECT set_config('request.jwt.claim.sub', pg_temp.u('01')::text, true),
       set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('01'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
INSERT INTO t4892_rows SELECT 'c1', r.* FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c1')) r;
INSERT INTO t4892_rows SELECT 'c2', r.* FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c2')) r;
INSERT INTO t4892_rows SELECT 'c3', r.* FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c3')) r;
INSERT INTO t4892_rows SELECT 'c4', r.* FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c4')) r;
RESET ROLE;

-- A brand member reads it too; a stranger is refused.
SELECT set_config('request.jwt.claim.sub', pg_temp.u('03')::text, true),
       set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('03'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $a$ BEGIN
  PERFORM set_config('t4892.member', (SELECT count(*)::text FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c1'))), true);
EXCEPTION WHEN OTHERS THEN PERFORM set_config('t4892.member', SQLERRM, true); END $a$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', pg_temp.u('09')::text, true),
       set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('09'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $a$ BEGIN
  PERFORM count(*) FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c1'));
  PERFORM set_config('t4892.stranger', 'read', true);
EXCEPTION WHEN OTHERS THEN PERFORM set_config('t4892.stranger', SQLSTATE || ':' || SQLERRM, true); END $a$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $a$ BEGIN
  PERFORM count(*) FROM public.biz_campaign_not_delivered_v1(pg_temp.u('c1'));
  PERFORM set_config('t4892.anon', 'read', true);
EXCEPTION WHEN OTHERS THEN PERFORM set_config('t4892.anon', SQLSTATE, true); END $a$;
RESET ROLE;

DO $t$ BEGIN
  PERFORM pg_temp.chk('N-1 SMS: a Book person is named with the reason',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c1' AND display_name = 'Adaeze Okafor'
      AND channel = 'sms' AND status = 'failed' AND reason_code = 'unknown_timezone' AND recipient_kind = 'known'),
    (SELECT string_agg(row_to_json(t)::text, ' ') FROM t4892_rows t WHERE campaign = 'c1'));
  PERFORM pg_temp.chk('N-2 SMS: a ticket buyer is named from the order, with the reason',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c1' AND display_name = 'Tolu Adebayo'
      AND reason_code = 'recipient_opted_out' AND recipient_kind = 'known'), '');
  PERFORM pg_temp.chk('N-3 SMS: a follower gets no name and no reason (I-4273-SKIPPED-LINE-GIVES-NO-REASON)',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c1' AND display_name IS NULL
      AND reason_code IS NULL AND recipient_kind = 'wider'), '');
  PERFORM pg_temp.chk('N-4 SMS: only not-delivered rows (no delivered, no held for quiet hours)',
    (SELECT count(*) FROM t4892_rows WHERE campaign = 'c1') = 5, '');
  PERFORM pg_temp.chk('N-13 SMS: a Book person skipped at the quote (country Mingla cannot text) is named with that reason',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c1' AND display_name = 'Dami Ojo'
      AND reason_code = 'sms_unpriced_country' AND recipient_kind = 'known'),
    (SELECT string_agg(row_to_json(t)::text, ' ') FROM t4892_rows t WHERE campaign = 'c1'));
  PERFORM pg_temp.chk('N-14 SMS: a follower skipped at the quote is listed with no name and no reason',
    (SELECT count(*) FROM t4892_rows WHERE campaign = 'c1' AND recipient_kind = 'wider'
      AND display_name IS NULL AND reason_code IS NULL) = 2, '');
  PERFORM pg_temp.chk('N-5 email: a bounced Book person is named (address matched case- and space-blind)',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c2' AND display_name = 'Chidi Eze'
      AND status = 'bounced' AND reason_code = 'resend_bounce:MailboxFull' AND recipient_kind = 'known')
    AND (SELECT count(*) FROM t4892_rows WHERE campaign = 'c2') = 1,
    (SELECT string_agg(row_to_json(t)::text, ' ') FROM t4892_rows t WHERE campaign = 'c2'));
  PERFORM pg_temp.chk('N-6 push: a Book person is named; a follower is not and has no reason',
    EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c3' AND display_name = 'Kemi Bello'
      AND channel = 'push' AND reason_code = 'no_device' AND recipient_kind = 'known')
    AND EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c3' AND display_name IS NULL
      AND reason_code IS NULL AND recipient_kind = 'wider')
    AND (SELECT count(*) FROM t4892_rows WHERE campaign = 'c3') = 2,
    (SELECT string_agg(row_to_json(t)::text, ' ') FROM t4892_rows t WHERE campaign = 'c3'));
  PERFORM pg_temp.chk('N-7 a campaign with no sealed targets: the reason only, never a name',
    (SELECT count(*) FROM t4892_rows WHERE campaign = 'c4') = 1
    AND EXISTS (SELECT 1 FROM t4892_rows WHERE campaign = 'c4' AND display_name IS NULL
      AND reason_code = 'sms_unpriced_country' AND recipient_kind = 'unlinked'), '');
  PERFORM pg_temp.chk('N-8 no row carries a phone, an email or an id',
    NOT EXISTS (SELECT 1 FROM t4892_rows t WHERE row_to_json(t)::text ~ '(\+\d{6,}|@|[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{64})'),
    (SELECT string_agg(row_to_json(t)::text, ' ') FROM t4892_rows t));
  PERFORM pg_temp.chk('N-9 the result has exactly the five columns (no contact column)',
    pg_get_function_result('public.biz_campaign_not_delivered_v1(uuid)'::regprocedure)
      = 'TABLE(display_name text, channel text, status text, reason_code text, recipient_kind text)',
    pg_get_function_result('public.biz_campaign_not_delivered_v1(uuid)'::regprocedure));
  PERFORM pg_temp.chk('N-10 a brand member reads the same list', pg_temp.r('member') = '5', pg_temp.r('member'));
  PERFORM pg_temp.chk('N-11 a stranger to the brand is refused', pg_temp.r('stranger') LIKE '42501:%', pg_temp.r('stranger'));
  PERFORM pg_temp.chk('N-12 anon cannot call it', pg_temp.r('anon') = '42501', pg_temp.r('anon'));
END $t$;

DO $r$ DECLARE v text; BEGIN SELECT string_agg(line, E'\n') INTO v FROM t4892_fail;
  IF v IS NOT NULL THEN RAISE EXCEPTION E'#4892 campaign not delivered FAIL:\n%', v; END IF;
  RAISE NOTICE '#4892 campaign not delivered: PASS'; END $r$;
ROLLBACK;
