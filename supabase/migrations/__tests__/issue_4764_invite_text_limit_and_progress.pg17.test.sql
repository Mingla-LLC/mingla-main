-- MINGLA-INVARIANT: I-4764-INVITE-TEXT-LIMIT | issue #4764 | The non-suppressed invite SMS attempts a brand creates in a UTC month never exceed its effective brand_invite_text_limits.invite_sms_monthly; every invite send passes trg_issue_4764_invite_text_limit.
-- #4764 contacts track C3/S4: invite texts have their own monthly limit, and a
-- send's progress can be polled.
--
-- Invariant declared here:
--   I-4764-INVITE-TEXT-LIMIT | issue #4764 | the non-suppressed invite SMS
--   attempts a brand creates in a UTC month never exceed its effective
--   brand_invite_text_limits.invite_sms_monthly. Enforced by
--   trg_issue_4764_invite_text_limit (BEFORE INSERT on
--   brand_offering_invite_delivery_attempts), which every invite send (wizard
--   outbox and host "invite more people" groups) passes through.
--
--   L-01 default row seeded (250) and the table is closed to anon/authenticated
--   L-02 a brand row overrides the default; texts up to the cap are accepted
--   L-03 the next text is refused: invite_text_monthly_limit_exceeded, DETAIL cap/used
--   L-04 suppressed (STOP) attempts and email/push never count
--   L-05 Blast's brand_messaging_limits is untouched (separate limits)
--   L-06 allowance RPC: owner sees cap/used/remaining; a stranger is refused
--   L-07 progress RPC: per-channel totals for one send; unknown request -> not_found
--   L-08 a creator (wizard) invite over the cap splits: its text is kept as
--        suppressed ('invite_text_limit'), its email still queues, nothing raises
--
-- FAILS-ON-REVERT: drop the trigger -> L-03 fails; count suppressed -> L-04 fails.
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION '#4764 invite text limit FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;

CREATE TEMP TABLE fx (k text PRIMARY KEY, v uuid) ON COMMIT DROP;

DO $fx$
DECLARE
  v_owner uuid := gen_random_uuid(); v_stranger uuid := gen_random_uuid(); v_brand uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid(); v_group uuid := gen_random_uuid(); i integer; v_person uuid; v_contact uuid; v_invite uuid;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'lim-owner-4764@example.test'), (v_stranger, 'lim-stranger-4764@example.test');
  INSERT INTO public.creator_accounts(id) VALUES (v_owner);
  INSERT INTO public.brands(id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency)
    VALUES (v_brand, v_owner, 'Lantern Room', 'lantern-4764-' || v_brand, 'stripe', 'US', 'USD', 'USD');
  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, currency, published_at, rsvp_capacity)
    VALUES (v_event, v_brand, 'Limit night', 'lim-' || v_event, 'rsvp', 'scheduled', 'private', 'UTC', 'USD', now(), 100);
  INSERT INTO public.marketing_send_groups(id, event_id, brand_id, purpose, client_request_id, channels,
    selection_snapshot, selected_count, eligible_count, reachable_count, queued_count, eligibility_hash,
    quote_hash, quoted_at, execution_snapshot_hash, created_by)
    VALUES (v_group, v_event, v_brand, 'invitation', v_group, ARRAY['email', 'sms'], '{}', 6, 6, 6, 6,
            repeat('1', 64), repeat('2', 64), now(), repeat('3', 64), v_owner);
  FOR i IN 1..6 LOOP
    v_person := gen_random_uuid(); v_contact := gen_random_uuid(); v_invite := gen_random_uuid();
    INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_person, v_brand, 'Guest ' || i);
    INSERT INTO public.brand_person_contact_methods(id, brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary)
      VALUES (v_contact, v_brand, v_person, 'phone', '+1415555010' || i, 'brand_owned', true, true);
    INSERT INTO public.brand_offering_invites(id, brand_id, event_id, brand_person_id, origin)
      VALUES (v_invite, v_brand, v_event, v_person, 'attached_blast');
    INSERT INTO fx VALUES ('invite' || i, v_invite), ('contact' || i, v_contact);
  END LOOP;
  INSERT INTO fx VALUES ('owner', v_owner), ('stranger', v_stranger), ('brand', v_brand), ('event', v_event), ('group', v_group);
  INSERT INTO public.brand_invite_text_limits(brand_id, invite_sms_monthly, reason) VALUES (v_brand, 3, 'test cap');
END $fx$;

CREATE OR REPLACE FUNCTION pg_temp.text_attempt(p_n integer, p_status text DEFAULT 'queued', p_channel text DEFAULT 'sms')
RETURNS text LANGUAGE plpgsql AS $t$
DECLARE v_detail text;
BEGIN
  INSERT INTO public.brand_offering_invite_delivery_attempts(invite_id, send_group_id, contact_method_id, channel, attempt_kind, attempt_ordinal, status)
    VALUES ((SELECT v FROM fx WHERE k = 'invite' || p_n), (SELECT v FROM fx WHERE k = 'group'),
            (SELECT v FROM fx WHERE k = 'contact' || p_n), p_channel, 'initial', 1, p_status);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
  RETURN 'err:' || SQLERRM || ' ' || COALESCE(v_detail, '');
END $t$;

-- L-01
SELECT pg_temp.ok((SELECT invite_sms_monthly FROM public.brand_invite_text_limits WHERE brand_id IS NULL) = 250
  AND NOT has_table_privilege('anon', 'public.brand_invite_text_limits', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.brand_invite_text_limits', 'SELECT')
  AND (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.brand_invite_text_limits'::regclass),
  'L-01 default 250 seeded; table closed to clients, RLS forced');

-- L-04 first: a suppressed text never counts.
SELECT pg_temp.ok(pg_temp.text_attempt(6, 'suppressed') = 'ok', 'L-04a a suppressed (STOP) text is recorded');

-- L-02 / L-03
SELECT pg_temp.ok(pg_temp.text_attempt(1) = 'ok' AND pg_temp.text_attempt(2) = 'ok' AND pg_temp.text_attempt(3) = 'ok',
  'L-02 three texts fit the brand''s cap of 3 (the suppressed one did not count)');
DO $l3$
DECLARE r text := pg_temp.text_attempt(4);
BEGIN
  PERFORM pg_temp.ok(r LIKE 'err:invite_text_monthly_limit_exceeded%' AND r LIKE '%"cap": 3%' AND r LIKE '%"used": 3%',
    'L-03 the fourth text is refused with cap and used (' || r || ')');
END $l3$;
SELECT pg_temp.ok(pg_temp.text_attempt(4, 'queued', 'email') = 'ok', 'L-04b email invites are not counted against texts');

-- L-08 the creator's Invite step splits instead of refusing.
DO $l8$
DECLARE v_person uuid := gen_random_uuid(); v_contact uuid := gen_random_uuid(); v_email uuid := gen_random_uuid();
  v_invite uuid := gen_random_uuid(); r text; a record;
BEGIN
  INSERT INTO public.brand_people(id, brand_id, display_name) VALUES (v_person, (SELECT v FROM fx WHERE k = 'brand'), 'Guest 7');
  INSERT INTO public.brand_person_contact_methods(id, brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary)
    VALUES (v_contact, (SELECT v FROM fx WHERE k = 'brand'), v_person, 'phone', '+14155550107', 'brand_owned', true, true),
           (v_email, (SELECT v FROM fx WHERE k = 'brand'), v_person, 'email', 'g7-4764@example.test', 'brand_owned', true, true);
  INSERT INTO public.brand_offering_invites(id, brand_id, event_id, brand_person_id, origin)
    VALUES (v_invite, (SELECT v FROM fx WHERE k = 'brand'), (SELECT v FROM fx WHERE k = 'event'), v_person, 'wizard');
  INSERT INTO fx VALUES ('invite7', v_invite), ('contact7', v_contact);
  r := pg_temp.text_attempt(7);
  SELECT status, safe_reason_code, is_retryable INTO a FROM public.brand_offering_invite_delivery_attempts
   WHERE invite_id = v_invite AND channel = 'sms';
  INSERT INTO public.brand_offering_invite_delivery_attempts(invite_id, send_group_id, contact_method_id, channel, attempt_kind, attempt_ordinal, status)
    VALUES (v_invite, (SELECT v FROM fx WHERE k = 'group'), v_email, 'email', 'initial', 1, 'queued');
  PERFORM pg_temp.ok(r = 'ok' AND a.status = 'suppressed' AND a.safe_reason_code = 'invite_text_limit' AND NOT a.is_retryable
      AND EXISTS (SELECT 1 FROM public.brand_offering_invite_delivery_attempts WHERE invite_id = v_invite AND channel = 'email' AND status = 'queued'),
    'L-08 over the cap a creator invite keeps its text as suppressed (invite_text_limit) and still queues email (' || r || ' ' || COALESCE(a.status, '-') || ')');
END $l8$;

-- L-05
SELECT pg_temp.ok((SELECT sms_monthly FROM public.brand_messaging_limits WHERE brand_id IS NULL) IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.brand_messaging_limits WHERE brand_id = (SELECT v FROM fx WHERE k = 'brand')),
  'L-05 Blast limits are a separate table, untouched');

-- L-06
DO $l6$
DECLARE a jsonb; refused boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'owner')::text, true);  -- signed-in user for auth.uid() on the pg17 image
  PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM fx WHERE k = 'owner'), 'role', 'authenticated')::text, true);
  a := public.biz_offering_invite_text_allowance_v1((SELECT v FROM fx WHERE k = 'brand'));
  PERFORM pg_temp.ok((a ->> 'cap')::int = 3 AND (a ->> 'used')::int = 3 AND (a ->> 'remaining')::int = 0
    AND a ->> 'limitSource' = 'brand', 'L-06a owner sees 0 texts left of 3');
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'stranger')::text, true);  -- signed-in user for auth.uid() on the pg17 image
  PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM fx WHERE k = 'stranger'), 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.biz_offering_invite_text_allowance_v1((SELECT v FROM fx WHERE k = 'brand'));
  EXCEPTION WHEN insufficient_privilege THEN refused := true;
  END;
  PERFORM pg_temp.ok(refused, 'L-06b a stranger cannot read a brand''s allowance');
END $l6$;

-- L-07
DO $l7$
DECLARE p jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', (SELECT v FROM fx WHERE k = 'owner')::text, true);  -- signed-in user for auth.uid() on the pg17 image
  PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM fx WHERE k = 'owner'), 'role', 'authenticated')::text, true);
  p := public.biz_offering_invite_send_progress_v1((SELECT v FROM fx WHERE k = 'event'), (SELECT v FROM fx WHERE k = 'group'));
  -- L-08 (above) added one suppressed text and one queued email to this group.
  PERFORM pg_temp.ok(p ->> 'state' = 'sending' AND (p #>> '{channels,sms,total}')::int = 5
    AND (p #>> '{channels,sms,queued}')::int = 3 AND (p #>> '{channels,sms,skipped}')::int = 2
    AND (p #>> '{channels,email,total}')::int = 2, 'L-07a progress counts one send per channel (' || p::text || ')');
  UPDATE public.brand_offering_invite_delivery_attempts SET status = 'sending'
   WHERE send_group_id = (SELECT v FROM fx WHERE k = 'group') AND status = 'queued';
  UPDATE public.brand_offering_invite_delivery_attempts SET status = 'sent', sent_at = now(),
         provider_message_id = 'p-' || id, provider_accepted_at = now()
   WHERE send_group_id = (SELECT v FROM fx WHERE k = 'group') AND status = 'sending';
  p := public.biz_offering_invite_send_progress_v1((SELECT v FROM fx WHERE k = 'event'), (SELECT v FROM fx WHERE k = 'group'));
  PERFORM pg_temp.ok(p ->> 'state' = 'done' AND (p #>> '{channels,sms,sent}')::int = 3, 'L-07b progress reaches done');
  p := public.biz_offering_invite_send_progress_v1((SELECT v FROM fx WHERE k = 'event'), gen_random_uuid());
  PERFORM pg_temp.ok(p ->> 'state' = 'not_found', 'L-07c an unknown send is not_found');
END $l7$;

ROLLBACK;
