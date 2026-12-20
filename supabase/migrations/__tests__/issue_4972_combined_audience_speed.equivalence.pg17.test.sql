-- #4972 combined-audience speed: equivalence. issue_4273_decided_people (now one-pass verdicts)
-- and issue_4972_send_verdicts must give exactly what the old per-recipient body and
-- issue_4273_send_verdict give, row for row, for email and sms, with and without GoTrue's
-- identities table. Everything is rolled back.
--
-- MINGLA-INVARIANT: I-4972-SET-VERDICT-EQUALS-ROW-VERDICT | issue #4972 | issue_4972_send_verdicts returns, for every input row, exactly issue_4273_send_verdict's answer with the same arguments; issue_4273_decided_people (quote, confirm, reach, Blast lists) and the combined and event send audiences judge with it in one pass, so who is allowed, refused, suppressed or withheld, and every reason code, are unchanged (this suite: old body kept below as the oracle).
--
-- Fixture brand "Harmattan Club 4972v": Book people (ok, withheld, suppressed, account opt-out,
-- upper-case suppression, address withheld on another row, linked to a follower, an invitee from
-- phone contacts), followers (ok, muted, method off, first address unsubscribed, blocked,
-- marketing off, account-suppressed, in the Book), buyers (ok, also in the Book, unsubscribed,
-- with an account, address held by a blocked or marketing-off account, refused phone on another
-- order, phone held by a blocked account) and two accounts that hold contacts (one unverified).
-- FAILS-ON-REVERT: any rule the one-pass verdict drops or adds makes a row differ (E-*, V-*).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION '#4972 equivalence FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

-- The old body (20290308014962 before #4972's speed work): one issue_4273_send_verdict per row.
CREATE FUNCTION pg_temp.issue_4972_old_decided_people(p_actor_id uuid, p_brand_id uuid, p_sources jsonb, p_channel text)
 RETURNS TABLE(person_key text, subject text, brand_person_id uuid, user_id uuid, ring text, buyer_key text, contact_method_id uuid, normalized_contact text, allowed boolean, reason text, consent_reason text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- #4764 C6 invitee consent

  WITH identities AS MATERIALIZED (
    SELECT DISTINCT ON (i.node) i.* FROM public.issue_4273_combined_identities(p_brand_id, p_sources) i
     ORDER BY i.node, i.source_key
  ), decided AS MATERIALIZED (
    SELECT i.person_key, i.node, i.subject, i.brand_person_id, i.user_id, i.ring, i.buyer_key, i.buyer_email,
      d.contact_method_id, d.normalized_contact, d.reason AS raw_reason,
      public.issue_4273_follow_gate_ok(i.user_id, p_brand_id, p_channel) AS follow_ok,
      COALESCE(d.allowed, false) AS contact_ok,
      CASE WHEN i.subject = 'book' THEN 0 WHEN i.subject = 'circle' THEN 1 ELSE 2 END AS subject_rank,
      i.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.blocked_users bu WHERE
        (bu.blocker_id = p_actor_id AND bu.blocked_id = i.user_id) OR
        (bu.blocker_id = i.user_id AND bu.blocked_id = p_actor_id)) AS blocked
    FROM identities i
    LEFT JOIN LATERAL (
      SELECT a.contact_method_id, a.normalized_contact, a.allowed, a.reason
        FROM public.biz_brand_person_authorized_contact_v2(p_brand_id, i.brand_person_id, p_channel,
          CASE WHEN public.issue_4764_invitee_blast_allows(p_brand_id, i.brand_person_id, i.source_key)
               THEN 'offering_invitation' ELSE 'marketing_blast' END) a
       WHERE i.subject = 'book'
      UNION ALL
      SELECT NULL::uuid, c.normalized_contact, c.allowed, c.reason
        FROM public.issue_1778_circle_authorized_contact(p_brand_id, i.user_id, p_channel) c
       WHERE i.subject = 'circle'
      UNION ALL
      SELECT NULL::uuid, b.normalized_contact, b.allowed, b.reason
        FROM public.issue_4273_buyer_contact_decision(p_brand_id, i.buyer_email, i.buyer_phone, p_channel) b
       WHERE i.subject = 'buyer'
    ) d ON true
  ), marked AS MATERIALIZED (
    SELECT d.*,
      (d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok AS denied,
      bool_or((d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok) OVER w AS person_denied,
      bool_or(d.blocked) OVER w AS person_blocked,
      count(*) FILTER (WHERE d.subject = 'book' AND d.normalized_contact IS NOT NULL) OVER w AS book_contacts,
      row_number() OVER (PARTITION BY d.person_key ORDER BY
        (d.normalized_contact IS NOT NULL AND ((NOT d.contact_ok) OR NOT d.follow_ok)) DESC,
        (d.normalized_contact IS NOT NULL) DESC, d.subject_rank, d.node) AS rn
    FROM decided d
    WINDOW w AS (PARTITION BY d.person_key)
  ), recipients AS MATERIALIZED (
    SELECT m.*, NOT m.person_denied AND m.contact_ok AND m.normalized_contact IS NOT NULL AS pre_allowed
      FROM marked m
     WHERE NOT m.person_blocked
       AND (CASE WHEN m.person_denied OR m.book_contacts = 0 THEN m.rn = 1
                 ELSE m.subject = 'book' AND m.normalized_contact IS NOT NULL END)
  ), undeliverable AS MATERIALIZED (
    -- #4972: the send's deliverability guard (mkt_email_deliverable_v1, enforced only while
    -- suppression_mode is 'on'): an email address with an active suppression is skipped.
    -- 'complaint' reads as unsubscribed (I-HOST-NEVER-SEES-COMPLAINER); every other reason
    -- reads 'undeliverable' ("can't receive email"). Off or shadow: no rows, so every
    -- output below is exactly 20290304004962's.
    SELECT r.normalized_contact,
      CASE WHEN x.reason = 'complaint' THEN 'unsubscribed' ELSE 'undeliverable' END AS reason
      FROM (SELECT DISTINCT r0.normalized_contact FROM recipients r0
             WHERE p_channel = 'email' AND r0.normalized_contact IS NOT NULL
               AND public.issue_4962_mode('suppression_mode') = 'on') r
      CROSS JOIN LATERAL (SELECT private.issue_4962_email_suppression_reason(r.normalized_contact, p_brand_id, false) AS reason) x
     WHERE x.reason IS NOT NULL
  ), verdicts AS MATERIALIZED (
    -- #4273 (Seth, 2026-11-06: honest counts over hiding contact-match
    -- refusals): the send's own verdict, with the send's own arguments, for
    -- every recipient the quote would price. Refused reads as an ordinary
    -- suppression; no reason says a contact matched.
    SELECT r.*,
      r.pre_allowed AND public.issue_4273_send_verdict(
        p_actor_id, p_brand_id, p_channel, r.normalized_contact,
        CASE WHEN r.subject = 'book' THEN r.brand_person_id END,
        r.user_id,
        CASE WHEN r.subject = 'buyer' THEN r.buyer_email END) = 'send'
        AND NOT EXISTS (SELECT 1 FROM undeliverable u WHERE u.normalized_contact = r.normalized_contact)
        AS final_allowed,
      (SELECT u.reason FROM undeliverable u WHERE u.normalized_contact = r.normalized_contact) AS undeliverable_reason
      FROM recipients r
  )
  SELECT DISTINCT ON (
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END)
    r.person_key, r.subject, r.brand_person_id, r.user_id, r.ring, r.buyer_key,
    CASE WHEN r.normalized_contact IS NULL THEN NULL ELSE r.contact_method_id END,
    r.normalized_contact, r.final_allowed,
    CASE
      WHEN r.normalized_contact IS NULL THEN 'channel_unavailable'
      WHEN r.final_allowed THEN 'allowed'
      WHEN r.raw_reason IN ('suppressed', 'can_send_denied', 'delivery_denied') THEN r.raw_reason
      ELSE 'suppressed'
    END,
    -- #4962: why this person can or cannot get this method, for the Blast list.
    CASE
      WHEN r.final_allowed THEN 'ok'
      WHEN r.undeliverable_reason IS NOT NULL THEN r.undeliverable_reason
      WHEN r.normalized_contact IS NULL AND r.raw_reason = 'consent_missing' THEN 'withheld'
      WHEN r.normalized_contact IS NULL THEN 'no_contact'
      WHEN EXISTS (SELECT 1 FROM public.brand_person_contact_methods m
                    WHERE m.brand_id = p_brand_id AND m.record_state = 'active'
                      AND m.channel = CASE p_channel WHEN 'sms' THEN 'phone' ELSE 'email' END
                      AND m.marketing_consent_state = 'withheld'
                      AND (m.brand_person_id = r.brand_person_id
                           OR m.normalized_value = r.normalized_contact)) THEN 'withheld'
      ELSE 'unsubscribed'
    END
  FROM verdicts r
  ORDER BY
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END,
    r.final_allowed, r.subject_rank, r.node
$function$;

UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1',
  'brand_circle_followers_v1', 'brand_circle_followers_email_v1', 'brand_circle_followers_sms_v1');
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
-- Without GoTrue's identities table (the CI image), first; it is created further down.
CREATE TEMP TABLE v4972_had_identities AS SELECT to_regclass('auth.identities') IS NOT NULL AS had;

-- People. u = 4972e100-…-0000000000NN (accounts), p = 4972e200-… (Book), owner …01.
INSERT INTO auth.users(id, email)
SELECT ('4972e100-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid,
       CASE g WHEN 11 THEN 'shared-11@mingla-fixture.org' WHEN 1 THEN 'owner-v@mingla-fixture.org' ELSE 'acct' || g || '@mingla-fixture.org' END
  FROM generate_series(1, 13) g;
INSERT INTO public.creator_accounts(id, email) VALUES ('4972e100-0000-4000-8000-000000000001', 'owner-v@mingla-fixture.org');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('4972e000-0000-4000-8000-000000000010', '4972e100-0000-4000-8000-000000000001', 'Harmattan Club 4972v', 'issue-4972v-harmattan', 'USD', now(), now());
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('4972e000-0000-4000-8000-0000000000e1', '4972e000-0000-4000-8000-000000000010', '4972e100-0000-4000-8000-000000000001', 'Rooftop 4972v', 'rooftop-4972v', 'event', 'scheduled', 'public', 'UTC', '{}'),
  ('4972e000-0000-4000-8000-0000000000e2', '4972e000-0000-4000-8000-000000000010', '4972e100-0000-4000-8000-000000000001', 'Supper 4972v', 'supper-4972v', 'event', 'scheduled', 'public', 'UTC', '{}');
-- Followers u02..u08 (u07 is also in the Book).
INSERT INTO public.profiles(id, first_name, display_name, username, active, has_completed_onboarding, visibility_mode)
SELECT ('4972e100-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'F' || g, 'Follower ' || g, 'v4972-f' || g, true, true, 'friends'
  FROM generate_series(2, 8) g;
INSERT INTO public.brand_follows(user_id, brand_id, muted_until)
SELECT ('4972e100-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, '4972e000-0000-4000-8000-000000000010',
       CASE WHEN g = 3 THEN now() + interval '1 day' END
  FROM generate_series(2, 8) g;
INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES
  ('4972e100-0000-4000-8000-000000000002', '+14155550102'), ('4972e100-0000-4000-8000-000000000004', '+14155550104'),
  ('4972e100-0000-4000-8000-000000000006', '+14155550106'), ('4972e100-0000-4000-8000-000000000012', '+14155550912');
INSERT INTO public.brand_follow_channel_prefs(user_id, brand_id, channel, enabled) VALUES
  ('4972e100-0000-4000-8000-000000000004', '4972e000-0000-4000-8000-000000000010', 'email', false);
INSERT INTO public.blocked_users(blocker_id, blocked_id) VALUES
  ('4972e100-0000-4000-8000-000000000001', '4972e100-0000-4000-8000-000000000006'),
  ('4972e100-0000-4000-8000-000000000009', '4972e100-0000-4000-8000-000000000001'),
  ('4972e100-0000-4000-8000-000000000001', '4972e100-0000-4000-8000-000000000012');
INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled) VALUES
  ('4972e100-0000-4000-8000-000000000007', 'marketing_blast', 'sms', false),
  ('4972e100-0000-4000-8000-000000000011', 'marketing_blast', 'email', false);
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason) VALUES
  ('4972e100-0000-4000-8000-000000000008', NULL, 'email', 'marketing', 'manual'),
  (NULL, 'BOOK7-V@MINGLA-FIXTURE.ORG', 'email', 'marketing', 'manual'),
  (NULL, '+14155550707', 'sms', 'all', 'stop_keyword');
-- Book p01..p08.
INSERT INTO public.brand_people(id, brand_id, linked_user_id, display_name, record_status)
SELECT ('4972e200-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, '4972e000-0000-4000-8000-000000000010',
       CASE WHEN g = 4 THEN '4972e100-0000-4000-8000-000000000007'::uuid END, 'Book ' || g, 'active'
  FROM generate_series(1, 8) g;
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state)
SELECT '4972e000-0000-4000-8000-000000000010', ('4972e200-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'email',
       CASE g WHEN 5 THEN 'book2-v@mingla-fixture.org' ELSE 'book' || g || '-v@mingla-fixture.org' END,
       'brand_owned', true, true, 'active', CASE WHEN g = 2 THEN 'withheld' ELSE 'unknown' END
  FROM generate_series(1, 8) g;
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state)
SELECT '4972e000-0000-4000-8000-000000000010', ('4972e200-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'phone',
       '+141555507' || lpad(g::text, 2, '0'), 'brand_owned', true, true, 'active', CASE WHEN g = 8 THEN 'withheld' ELSE 'unknown' END
  FROM generate_series(1, 8) g;
INSERT INTO public.brand_person_channel_suppressions(brand_id, brand_person_id, channel, scope, reason, origin_table)
VALUES ('4972e000-0000-4000-8000-000000000010', '4972e200-0000-4000-8000-000000000003', 'email', 'marketing', 'manual', 'test');
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, account_id) VALUES
  ('book6-v@mingla-fixture.org', 'email', 'account', '4972e100-0000-4000-8000-000000000001');
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id) VALUES
  ('buyer3-v@mingla-fixture.org', 'email', 'brand', '4972e000-0000-4000-8000-000000000010'),
  ('acct5@mingla-fixture.org', 'all', 'global', NULL);
-- p08 is an invitee of Supper 4972v who came from phone contacts (the invitee consent path).
INSERT INTO public.brand_contact_import_batches(id, brand_id, actor_user_id, state, file_sha256, file_name,
    file_size_bytes, row_count, original_headers, detected_provider, dialect, inspection_token_hash, inspection_expires_at)
  VALUES ('4972e400-0000-4000-8000-000000000001', '4972e000-0000-4000-8000-000000000010', '4972e100-0000-4000-8000-000000000001',
          'inspected', repeat('e', 64), 'phone-contacts.csv', 10, 1, '["name","phone"]'::jsonb, 'generic', 'comma', repeat('f', 64), now() + interval '1 hour');
UPDATE public.brand_contact_import_batches SET source = 'phone_contacts' WHERE id = '4972e400-0000-4000-8000-000000000001';
INSERT INTO public.brand_contact_import_rows(id, batch_id, row_number, row_fingerprint, outcome)
  VALUES ('4972e400-0000-4000-8000-000000000002', '4972e400-0000-4000-8000-000000000001', 2, repeat('1', 64), 'added');
INSERT INTO public.brand_person_source_links(brand_id, brand_person_id, source_kind, source_id, link_method, source_occurred_at)
  VALUES ('4972e000-0000-4000-8000-000000000010', '4972e200-0000-4000-8000-000000000008', 'import', '4972e400-0000-4000-8000-000000000002', 'normalized_address', now());
INSERT INTO public.brand_offering_invites(brand_id, event_id, brand_person_id, status, origin)
  VALUES ('4972e000-0000-4000-8000-000000000010', '4972e000-0000-4000-8000-0000000000e2', '4972e200-0000-4000-8000-000000000008', 'active', 'wizard');
-- Buyers o1..o8 on Rooftop 4972v.
INSERT INTO public.orders(event_id, buyer_email, buyer_phone_e164, buyer_name, buyer_user_id, total_cents, currency, payment_status, source, created_at) VALUES
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer1-v@mingla-fixture.org', '+14155550801', 'Buyer One', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '8 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'BOOK1-V@mingla-fixture.org', '+14155550802', 'Book One Buys', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '7 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer3-v@mingla-fixture.org', '+14155550803', 'Buyer Three', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '6 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer4-v@mingla-fixture.org', '+14155550804', 'Buyer Four', '4972e100-0000-4000-8000-000000000002', 1000, 'USD', 'paid', 'legacy', now() - interval '5 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'acct9@mingla-fixture.org', '+14155550805', 'Buyer Five', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '4 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'shared-11@mingla-fixture.org', '+14155550806', 'Buyer Six', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '3 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer7-v@mingla-fixture.org', '+14155550807', 'Buyer Seven', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '2 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer7-v@mingla-fixture.org', '+14155550707', 'Buyer Seven Again', NULL, 1000, 'USD', 'refunded', 'legacy', now() - interval '1 hours'),
  ('4972e000-0000-4000-8000-0000000000e1', 'buyer8-v@mingla-fixture.org', '+14155550912', 'Buyer Eight', NULL, 1000, 'USD', 'paid', 'legacy', now() - interval '30 minutes');
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason) VALUES
  (NULL, '+14155550807', 'sms', 'marketing', 'stop_keyword');
INSERT INTO public.marketing_unsubscribes(contact_phone, channel, scope, brand_id) VALUES
  ('+14155550804', 'sms', 'brand', '4972e000-0000-4000-8000-000000000010');

SELECT public.issue_1777_refresh_brand_reach('4972e000-0000-4000-8000-000000000010', 'follower') IS NOT NULL AS refreshed;

-- One comparison round: decided_people old vs new, and the verdict for every identity and
-- every contact it can be reached on, row verdict vs set verdict.
CREATE FUNCTION pg_temp.v4972_round(p_label text) RETURNS void LANGUAGE plpgsql AS $r$
DECLARE
  v_owner uuid := '4972e100-0000-4000-8000-000000000001';
  v_brand uuid := '4972e000-0000-4000-8000-000000000010';
  v_sources jsonb;
  v_ch text; v_old jsonb; v_new jsonb; v_rows integer; v_diff integer; v_kinds text;
BEGIN
  FOREACH v_ch IN ARRAY ARRAY['email', 'sms'] LOOP
    FOR v_sources IN SELECT x FROM (VALUES
        ('["book","followers","brand_buyers","invitees:4972e000-0000-4000-8000-0000000000e2"]'::jsonb),
        ('["book"]'::jsonb), ('["followers"]'::jsonb), ('["brand_buyers"]'::jsonb),
        ('["event:4972e000-0000-4000-8000-0000000000e1"]'::jsonb),
        ('["invitees:4972e000-0000-4000-8000-0000000000e2"]'::jsonb)) s(x) LOOP
      SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)::text), '[]') INTO v_old
        FROM pg_temp.issue_4972_old_decided_people(v_owner, v_brand, v_sources, v_ch) d;
      SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)::text), '[]') INTO v_new
        FROM public.issue_4273_decided_people(v_owner, v_brand, v_sources, v_ch) d;
      PERFORM pg_temp.ok(v_old = v_new AND jsonb_array_length(v_old) > 0,
        format('E-%s %s %s: decided_people equals the old per-row body (%s rows)', p_label, v_ch, v_sources, jsonb_array_length(v_old)));
    END LOOP;

    -- Every identity, on every address it has for this method (Book contacts, account
    -- identities, buyer email and order phones), for the owner and for a stranger actor.
    CREATE TEMP TABLE IF NOT EXISTS v4972_in(k text, actor uuid, address text, bpid uuid, uid uuid, buyer_email text);
    TRUNCATE v4972_in;
    INSERT INTO v4972_in
    SELECT row_number() OVER ()::text, a.actor, x.address, x.bpid, x.uid, x.buyer_email
      FROM (VALUES (v_owner), ('4972e100-0000-4000-8000-000000000013'::uuid)) a(actor)
     CROSS JOIN (
      SELECT DISTINCT i.node, c.address,
        CASE WHEN i.subject = 'book' THEN i.brand_person_id END AS bpid, i.user_id AS uid,
        CASE WHEN i.subject = 'buyer' THEN i.buyer_email END AS buyer_email
        FROM public.issue_4273_combined_identities(v_brand,
               '["book","followers","brand_buyers","invitees:4972e000-0000-4000-8000-0000000000e2"]'::jsonb) i
        CROSS JOIN LATERAL (
          SELECT m.normalized_value AS address FROM public.brand_person_contact_methods m
           WHERE m.brand_person_id = i.brand_person_id AND m.channel = CASE v_ch WHEN 'sms' THEN 'phone' ELSE 'email' END
          UNION SELECT d.value FROM public.verified_account_identifiers(i.user_id) d
           WHERE i.user_id IS NOT NULL AND d.kind = CASE v_ch WHEN 'sms' THEN 'phone' ELSE 'email' END
          UNION SELECT i.buyer_email WHERE v_ch = 'email' AND i.buyer_email IS NOT NULL
          UNION SELECT btrim(o.buyer_phone_e164) FROM public.orders o
           WHERE v_ch = 'sms' AND lower(btrim(o.buyer_email)) = i.buyer_email AND o.buyer_phone_e164 IS NOT NULL
        ) c) x;
    SELECT count(*), count(*) FILTER (WHERE o.v IS DISTINCT FROM n.verdict), string_agg(DISTINCT o.v, ',')
      INTO v_rows, v_diff, v_kinds
      FROM (SELECT i.k, public.issue_4273_send_verdict(i.actor, v_brand, v_ch, i.address, i.bpid, i.uid, i.buyer_email) AS v
              FROM v4972_in i) o
      FULL JOIN (
        SELECT s.k, s.verdict FROM (SELECT DISTINCT actor FROM v4972_in) a
         CROSS JOIN LATERAL public.issue_4972_send_verdicts(a.actor, v_brand, v_ch,
           (SELECT jsonb_agg(jsonb_build_object('k', i.k, 'address', i.address, 'brand_person_id', i.bpid,
                     'user_id', i.uid, 'buyer_email', i.buyer_email)) FROM v4972_in i WHERE i.actor = a.actor)) s
      ) n USING (k);
    PERFORM pg_temp.ok(v_diff = 0 AND v_rows > 20,
      format('V-%s %s: the set verdict equals issue_4273_send_verdict for %s rows (%s)', p_label, v_ch, v_rows, v_kinds));
    IF p_label = 'identities' THEN
      PERFORM pg_temp.ok(v_kinds = 'contact_match_blocked,identity_blocked,send',
        format('V-%s %s: the fixture reaches every verdict', p_label, v_ch));
    END IF;
  END LOOP;
END $r$;

SELECT pg_temp.v4972_round('no-identities') WHERE NOT (SELECT had FROM v4972_had_identities);

-- With GoTrue's identities table (as production): verified, unverified and phone identities.
CREATE TABLE IF NOT EXISTS auth.identities(
  user_id uuid NOT NULL, provider text NOT NULL, identity_data jsonb NOT NULL, provider_id text NOT NULL);
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id)
SELECT ('4972e100-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'email',
       jsonb_build_object('email', CASE g WHEN 11 THEN ' Shared-11@Mingla-Fixture.org ' ELSE 'acct' || g || '@mingla-fixture.org' END),
       'v4972-' || g
  FROM generate_series(2, 11) g WHERE g <> 10;
INSERT INTO auth.identities(user_id, provider, identity_data, provider_id) VALUES
  ('4972e100-0000-4000-8000-000000000010', 'google', '{"email":"book1-v@mingla-fixture.org"}', 'v4972-g10'),
  ('4972e100-0000-4000-8000-000000000012', 'google', '{"email":"buyer1-v@mingla-fixture.org","email_verified":"true"}', 'v4972-g12'),
  ('4972e100-0000-4000-8000-000000000013', 'phone', '{"phone":"14155550801"}', 'v4972-p13');
SELECT pg_temp.v4972_round('identities');

ROLLBACK;
