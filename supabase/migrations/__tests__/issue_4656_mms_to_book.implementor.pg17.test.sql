-- #4656 — picture texts (MMS) to Book audiences.
-- A sealed SMS Blast records how many reachable people the quote priced as a
-- picture text (mms_count), the quote's count must match its own candidates,
-- and the monthly text allowance counts each picture text as 3. MMS prices
-- are hand-kept per country, never Nigeria. Runs on the fully applied
-- migration chain and rolls back.
--
-- MINGLA-INVARIANT: I-4656-SEAL-COUNTS-PICTURE-TEXTS | issue #4656 | A sealed SMS Blast stores mms_count from its quote, refuses a quote whose mmsCount differs from its own "mms" candidates or exceeds reachableCount, and the SMS allowance used is reachable_count + 2 * mms_count.
\set ON_ERROR_STOP on
BEGIN;

UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1');
CREATE TABLE IF NOT EXISTS auth.identities(user_id uuid, provider text, identity_data jsonb);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;

CREATE TEMP TABLE t4656m_fail(id serial, line text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.chk(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN INSERT INTO t4656m_fail(line) VALUES (p_name || ' :: ' || COALESCE(p_detail, '')); END IF;
END; $f$;

-- M-01 the MMS price table: seeded US and CA; Nigeria can never be priced.
SELECT pg_temp.chk('M-01 US and CA are seeded at 3.20 US cents per picture text',
  (SELECT count(*) FROM public.mms_country_prices
    WHERE country IN ('US', 'CA') AND provider = 'twilio' AND currency = 'USD'
      AND minor_numerator = 16 AND minor_denominator = 5) = 2);
DO $ng$
BEGIN
  INSERT INTO public.mms_country_prices(country, provider, currency, minor_numerator, minor_denominator, source, source_reference, fetched_at)
  VALUES ('NG', 'twilio', 'USD', 1, 1, 'manual', 'x', now());
  INSERT INTO t4656m_fail(line) VALUES ('M-02 a Nigerian MMS price was accepted');
EXCEPTION WHEN check_violation THEN NULL;
END $ng$;

INSERT INTO auth.users(id, email) VALUES ('4656e000-0000-4000-8000-000000000001', 'm01@example.test');
INSERT INTO public.creator_accounts(id, email) VALUES ('4656e000-0000-4000-8000-000000000001', 'm01@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  ('4656e000-0000-4000-8000-0000000000b1', '4656e000-0000-4000-8000-000000000001', 'Pictures', 'issue-4656m-pictures', 'USD', now(), now());
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  ('4656e000-1000-4000-8000-000000000001', '4656e000-0000-4000-8000-0000000000b1', '4656e000-0000-4000-8000-000000000001',
   'Night', 't4656m-night', 'event', 'scheduled', 'public', 'UTC', '{}'::jsonb);
-- Two buyers, both opted in: one US number (picture text) and one Belgian
-- number (photo as a link).
INSERT INTO public.orders(id, event_id, buyer_email, buyer_phone_e164, buyer_name, total_cents, currency, payment_status, source, confirmed_at) VALUES
  ('4656e000-1100-4000-8000-000000000001', '4656e000-1000-4000-8000-000000000001', 'us@example.test', '+12025550142', 'Us', 1000, 'USD', 'paid', 'legacy', now()),
  ('4656e000-1100-4000-8000-000000000002', '4656e000-1000-4000-8000-000000000001', 'be@example.test', '+32470123456', 'Be', 1000, 'USD', 'paid', 'legacy', now());

SELECT set_config('request.jwt.claim.sub', '4656e000-0000-4000-8000-000000000001', true);

DO $mms$
DECLARE
  o1 uuid := '4656e000-0000-4000-8000-000000000001'; b uuid := '4656e000-0000-4000-8000-0000000000b1';
  r uuid; a uuid; c uuid; c2 uuid; e jsonb; e2 jsonb; snap jsonb; bad jsonb; x uuid; v jsonb; usage jsonb;
  photo text := 'https://example.supabase.co/storage/v1/object/public/brand_covers/4656e000-0000-4000-8000-0000000000b1/marketing-mms/m1.jpg';
BEGIN
  FOREACH r IN ARRAY ARRAY['4656e000-1100-4000-8000-000000000001', '4656e000-1100-4000-8000-000000000002']::uuid[] LOOP
    SELECT public.biz_resolve_brand_person_source(b, o.event_id, 'order', r, NULL, NULL,
             o.buyer_email, o.buyer_phone_e164, o.created_at) INTO v
      FROM public.orders o WHERE o.id = r;
  END LOOP;

  a := (public.biz_get_or_create_marketing_combined_audience_v1(o1, b, '["book"]'::jsonb) ->> 'audienceId')::uuid;
  INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload, status)
  VALUES ('4656e000-3000-4000-8000-000000000001', o1, b, a, 'Photo sms', 'sms',
          jsonb_build_object('kind', 'sms', 'body', 'Doors at 9.', 'media_urls', jsonb_build_array(photo)), 'draft')
  RETURNING id INTO c;
  e := public.biz_marketing_combined_quote_candidates_v1(o1, c);
  PERFORM pg_temp.chk('M-03 fixture: the Book allows both phones',
    (SELECT count(*) FROM jsonb_array_elements(e -> 'candidates') x2
      WHERE (x2 ->> 'allowed')::boolean AND x2 ->> 'normalizedContact' IN ('+12025550142', '+32470123456')) = 2, e::text);

  -- The quote exactly as the edge builds it: the US phone a picture text
  -- (1 message), the Belgian phone the photo as a link (priced as SMS).
  snap := jsonb_build_object(
    'quoteVersion', 1, 'quoteHash', repeat('a', 64), 'contentHash', repeat('b', 64),
    'quotedAt', now(), 'brandId', e -> 'brandId', 'content', e -> 'content',
    'audienceId', e -> 'audienceId', 'audienceKind', e -> 'audienceKind',
    'audienceVersion', e -> 'audienceVersion', 'selectedCount', e -> 'selectedCount',
    'reachableCount', 2, 'suppressedCount', 0, 'unavailableCount',
      (SELECT count(*) FROM jsonb_array_elements(e -> 'candidates') x2 WHERE x2 ->> 'normalizedContact' IS NULL),
    'unpricedCount', 0, 'mmsCount', 1, 'photoLinkCount', 1, 'allowanceUnits', 4,
    'smsSegments', 3, 'costKind', 'provider_estimate', 'estimatedCostMinor', 16, 'currency', 'USD',
    'rateIds', '["twilio-mms-us-2026-12-02T00:00:00.000Z", "twilio-be-2026-12-02T00:00:00.000Z"]'::jsonb,
    'candidates', (SELECT jsonb_agg(x2 || CASE
        WHEN x2 ->> 'normalizedContact' = '+12025550142'
          THEN '{"segments":1,"allocatedCostMinor":4,"encoding":"mms"}'::jsonb
        ELSE '{"segments":2,"allocatedCostMinor":12,"encoding":"sms_link"}'::jsonb END)
      FROM jsonb_array_elements(e -> 'candidates') x2));

  -- M-04 a quote whose mmsCount disagrees with its own candidates is refused.
  bad := snap || '{"mmsCount": 2}'::jsonb;
  BEGIN
    PERFORM public.biz_confirm_marketing_combined_send_v1(o1, c, '4656e000-4000-4000-8000-000000000009', bad, now() + interval '1 hour');
    INSERT INTO t4656m_fail(line) VALUES ('M-04 a quote with mmsCount 2 but one "mms" candidate was sealed');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk('M-04 the mismatch is refused as book_blast_quote_invalid', SQLERRM = 'book_blast_quote_invalid', SQLERRM);
  END;

  PERFORM public.biz_confirm_marketing_combined_send_v1(o1, c, '4656e000-4000-4000-8000-000000000001', snap, now() + interval '1 hour');
  SELECT id INTO x FROM public.marketing_book_send_executions WHERE campaign_id = c;
  PERFORM pg_temp.chk('M-05 the seal records one picture text',
    (SELECT mms_count FROM public.marketing_book_send_executions WHERE id = x) = 1,
    (SELECT row_to_json(e3)::text FROM public.marketing_book_send_executions e3 WHERE id = x));
  PERFORM pg_temp.chk('M-06 the seal keeps the MMS rate id the send reads back',
    (SELECT ratebook_ids ? 'twilio-mms-us-2026-12-02T00:00:00.000Z' FROM public.marketing_book_send_executions WHERE id = x));

  -- M-07 the allowance: 2 reachable + 2 extra for the picture text = 4.
  usage := public.biz_brand_blast_usage_v1(o1, b);
  PERFORM pg_temp.chk('M-07 SMS used counts the picture text as 3', (usage ->> 'smsUsed')::int = 4, usage::text);

  -- M-08 a text with no photo still counts 1 each (mms_count stays 0).
  INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload, status)
  VALUES ('4656e000-3000-4000-8000-000000000002', o1, b, a, 'Plain sms', 'sms', '{"kind":"sms","body":"Doors at 10."}'::jsonb, 'draft')
  RETURNING id INTO c2;
  e2 := public.biz_marketing_combined_quote_candidates_v1(o1, c2);
  snap := jsonb_build_object(
    'quoteVersion', 1, 'quoteHash', repeat('c', 64), 'contentHash', repeat('d', 64),
    'quotedAt', now(), 'brandId', e2 -> 'brandId', 'content', e2 -> 'content',
    'audienceId', e2 -> 'audienceId', 'audienceKind', e2 -> 'audienceKind',
    'audienceVersion', e2 -> 'audienceVersion', 'selectedCount', e2 -> 'selectedCount',
    'reachableCount', 2, 'suppressedCount', 0, 'unavailableCount',
      (SELECT count(*) FROM jsonb_array_elements(e2 -> 'candidates') x2 WHERE x2 ->> 'normalizedContact' IS NULL),
    'unpricedCount', 0, 'smsSegments', 2, 'costKind', 'provider_estimate', 'estimatedCostMinor', 7, 'currency', 'USD',
    'candidates', (SELECT jsonb_agg(x2 || '{"segments":1,"allocatedCostMinor":3}'::jsonb)
      FROM jsonb_array_elements(e2 -> 'candidates') x2));
  PERFORM public.biz_confirm_marketing_combined_send_v1(o1, c2, '4656e000-4000-4000-8000-000000000002', snap, now() + interval '1 hour');
  PERFORM pg_temp.chk('M-08 a plain text seals mms_count 0',
    (SELECT mms_count FROM public.marketing_book_send_executions WHERE campaign_id = c2) = 0);
  usage := public.biz_brand_blast_usage_v1(o1, b);
  PERFORM pg_temp.chk('M-09 plain texts still count 1 each (4 + 2 = 6)', (usage ->> 'smsUsed')::int = 6, usage::text);
END $mms$;

-- M-10 the column guard: a picture-text count above the reachable count is refused.
-- A sealed execution is immutable (#1995 trigger), so triggers are switched off
-- for this one statement to reach the CHECK itself; CHECKs still apply.
SET LOCAL session_replication_role = replica;
DO $guard$
BEGIN
  UPDATE public.marketing_book_send_executions SET mms_count = reachable_count + 1
  WHERE campaign_id = '4656e000-3000-4000-8000-000000000001';
  INSERT INTO t4656m_fail(line) VALUES ('M-10 mms_count above reachable_count was stored');
EXCEPTION WHEN check_violation THEN NULL;
END $guard$;
SET LOCAL session_replication_role = origin;

DO $report$
DECLARE v_lines text;
BEGIN
  SELECT string_agg(line, E'\n' ORDER BY id) INTO v_lines FROM t4656m_fail;
  IF v_lines IS NOT NULL THEN
    RAISE EXCEPTION E'#4656 MMS-to-Book SQL contract failed:\n%', v_lines;
  END IF;
  RAISE NOTICE '#4656 MMS-to-Book SQL contract: all checks passed';
END $report$;

ROLLBACK;
