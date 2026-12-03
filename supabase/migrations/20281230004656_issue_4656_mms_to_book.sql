-- #4656 — picture texts (MMS) to Book audiences.
--
-- Seth (2 Dec 2026): a Book SMS may carry photos. Recipients in a country with
-- an MMS price get a real picture text; everyone else (Nigeria included) gets
-- the words plus a "See the photo" link, priced as a normal SMS. Hosts still
-- pay nothing; each picture text counts as 3 against the brand's monthly
-- text allowance (a text with the photo link counts as 1).
--
-- (1) public.mms_country_prices — one MMS price per message per country.
--     Twilio's Pricing API has no MMS price, so rows are entered by hand from
--     Twilio's public pricing pages (the base MMS price plus the HIGHEST
--     carrier fee, so a quote never under-states the cost). Seeded US and CA.
-- (2) marketing_book_send_executions.mms_count — how many reachable people the
--     sealed quote priced as a picture text.
-- (3) The allowance counts SMS as reachable_count + 2 * mms_count, in both
--     biz_assert_brand_blast_allowance_v1 and biz_brand_blast_usage_v1.
-- (4) The three sealed confirm owners (legacy Book/People, circle, combined)
--     assert the weighted units and write mms_count. Their bodies are the
--     live definitions byte for byte (md5 of prosrc checked against
--     production on 2026-12-02) with only those edits.
-- Existing executions keep mms_count = 0, so nothing already counted changes.

CREATE TABLE IF NOT EXISTS public.mms_country_prices (
  country text PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$' AND country <> 'NG'),
  provider text NOT NULL CHECK (provider = 'twilio'),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_numerator bigint NOT NULL CHECK (minor_numerator > 0),
  minor_denominator bigint NOT NULL CHECK (minor_denominator > 0),
  source text NOT NULL CHECK (source IN ('twilio_public_page', 'manual')),
  source_reference text NOT NULL CHECK (length(source_reference) > 0),
  fetched_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mms_country_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mms_country_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.mms_country_prices TO service_role;

COMMENT ON TABLE public.mms_country_prices IS
  '#4656: MMS (picture text) price per message per country, entered by hand from Twilio''s public pricing pages (base MMS price + highest carrier fee). minor units = minor_numerator / minor_denominator. A country with no row gets the photo as a link instead. Service role only.';

-- 3.20 US cents per picture text: Twilio MMS outbound $0.0220 + the highest
-- carrier fee $0.0100 (Twilio US pricing page, "current as of November 2026").
INSERT INTO public.mms_country_prices
  (country, provider, currency, minor_numerator, minor_denominator, source, source_reference, fetched_at)
VALUES
  ('US', 'twilio', 'USD', 16, 5, 'twilio_public_page',
   'https://www.twilio.com/en-us/sms/pricing/us MMS outbound $0.0220 + max carrier fee $0.0100 (read 2026-12-02)',
   '2026-12-02T00:00:00Z'),
  ('CA', 'twilio', 'USD', 16, 5, 'twilio_public_page',
   'Twilio US/CA MMS outbound $0.0220 + max carrier fee $0.0100, priced as the US (read 2026-12-02)',
   '2026-12-02T00:00:00Z')
ON CONFLICT (country) DO NOTHING;

ALTER TABLE public.marketing_book_send_executions
  ADD COLUMN IF NOT EXISTS mms_count integer NOT NULL DEFAULT 0;
DO $mms$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketing_book_send_executions_mms_count_check'
  ) THEN
    ALTER TABLE public.marketing_book_send_executions
      ADD CONSTRAINT marketing_book_send_executions_mms_count_check
      CHECK (mms_count >= 0 AND mms_count <= reachable_count);
  END IF;
END
$mms$;
COMMENT ON COLUMN public.marketing_book_send_executions.mms_count IS
  '#4656: reachable people the sealed quote priced as a picture text (MMS). Each counts 3 against the monthly SMS allowance.';

-- The sealed quote's picture-text count, checked against its own candidates:
-- mmsCount must equal the allowed candidates sealed with encoding "mms" and
-- never exceed reachableCount. Absent (email, push, or no photo) = 0.
CREATE OR REPLACE FUNCTION public.issue_4656_quote_mms_count(p_quote jsonb)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $f$
DECLARE
  v_declared integer;
  v_counted integer;
  v_reachable integer := COALESCE((p_quote ->> 'reachableCount')::integer, 0);
BEGIN
  IF p_quote ? 'mmsCount' AND jsonb_typeof(p_quote -> 'mmsCount') <> 'number' THEN
    RAISE EXCEPTION 'book_blast_quote_invalid' USING ERRCODE = 'PT409';
  END IF;
  v_declared := COALESCE((p_quote ->> 'mmsCount')::integer, 0);
  SELECT COUNT(*)::integer INTO v_counted
  FROM jsonb_array_elements(COALESCE(p_quote -> 'candidates', '[]'::jsonb)) x
  WHERE x ->> 'encoding' = 'mms'
    AND COALESCE((x ->> 'allowed')::boolean, false);
  IF v_declared < 0 OR v_declared > v_reachable OR v_declared <> v_counted THEN
    RAISE EXCEPTION 'book_blast_quote_invalid' USING ERRCODE = 'PT409';
  END IF;
  RETURN v_declared;
END
$f$;
REVOKE ALL ON FUNCTION public.issue_4656_quote_mms_count(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4656_quote_mms_count(jsonb) TO service_role;

-- Allowance units a sealed quote uses: a picture text counts 3, any other text 1.
CREATE OR REPLACE FUNCTION public.issue_4656_blast_allowance_units(p_quote jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $f$
  SELECT COALESCE((p_quote ->> 'reachableCount')::integer, 0)
    + 2 * public.issue_4656_quote_mms_count(p_quote);
$f$;
REVOKE ALL ON FUNCTION public.issue_4656_blast_allowance_units(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4656_blast_allowance_units(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.biz_assert_brand_blast_allowance_v1(
  p_brand_id uuid,
  p_channel text,
  p_additional_reachable integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $f$
DECLARE
  v_limits record;
  v_cap integer;
  v_used integer := 0;
  v_month_start timestamptz := date_trunc('month', timezone('utc', now()));
BEGIN
  IF COALESCE(p_additional_reachable, 0) <= 0 THEN
    RETURN;
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('sms', 'email', 'push') THEN
    RETURN;
  END IF;

  SELECT * INTO v_limits FROM public.brand_messaging_effective_limits(p_brand_id);
  v_cap := CASE p_channel
    WHEN 'sms' THEN v_limits.sms_monthly
    WHEN 'email' THEN v_limits.email_monthly
    ELSE v_limits.push_monthly
  END;
  -- NULL = no limit for this channel (push, unless an admin sets one).
  IF v_cap IS NULL THEN
    RETURN;
  END IF;

  -- Serialize brand×channel confirm races so two campaigns cannot both pass
  -- the pre-insert read and exceed the monthly aggregate.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('blast_cap:' || p_brand_id::text || ':' || p_channel, 3682)
  );

  SELECT COALESCE(SUM(e.reachable_count + 2 * e.mms_count), 0)::integer
  INTO v_used
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND c.channel = p_channel
    AND e.confirmed_at >= v_month_start;
  IF p_channel = 'sms' THEN
    v_used := v_used + public.issue_4111_subscribe_sms_used(p_brand_id)
      -- #4541 R5.1: form-request texts share the brand's one monthly text budget.
      + public.brand_form_request_texts_this_month(p_brand_id);
  ELSIF p_channel = 'email' THEN
    v_used := v_used + private.issue_3682_account_invite_email_used(p_brand_id);
  END IF;

  IF v_used + p_additional_reachable > v_cap THEN
    RAISE EXCEPTION 'book_blast_monthly_cap_exceeded' USING ERRCODE = 'P0001';
  END IF;
END;
$f$;

CREATE OR REPLACE FUNCTION public.biz_brand_blast_usage_v1(
  p_actor_id uuid,
  p_brand_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $f$
DECLARE
  v_limits record;
  v_sms_used integer := 0;
  v_email_used integer := 0;
  v_push_used integer := 0;
  v_blasts_week integer := 0;
  v_month_start timestamptz := date_trunc('month', timezone('utc', now()));
  v_week_start timestamptz := timezone('utc', now()) - interval '7 days';
BEGIN
  IF p_actor_id IS NULL OR p_brand_id IS NULL THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.biz_brand_effective_rank(p_brand_id, p_actor_id) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_limits FROM public.brand_messaging_effective_limits(p_brand_id);

  SELECT
    COALESCE(SUM(e.reachable_count + 2 * e.mms_count) FILTER (WHERE c.channel = 'sms'), 0)::integer,
    COALESCE(SUM(e.reachable_count) FILTER (WHERE c.channel = 'email'), 0)::integer,
    COALESCE(SUM(e.reachable_count) FILTER (WHERE c.channel = 'push'), 0)::integer
  INTO v_sms_used, v_email_used, v_push_used
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND e.confirmed_at >= v_month_start;
  v_sms_used := v_sms_used + public.issue_4111_subscribe_sms_used(p_brand_id)
    -- #4541 R5.1: form-request texts share the brand's one monthly text budget.
    + public.brand_form_request_texts_this_month(p_brand_id);
  v_email_used := v_email_used + private.issue_3682_account_invite_email_used(p_brand_id);

  -- #3682 — one campaign sent by push, email and SMS is ONE blast.
  SELECT COUNT(DISTINCT COALESCE(c.campaign_group_id, c.id))::integer
  INTO v_blasts_week
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND e.confirmed_at >= v_week_start;

  RETURN jsonb_build_object(
    'smsCap', v_limits.sms_monthly,
    'smsUsed', v_sms_used,
    'smsRemaining', GREATEST(v_limits.sms_monthly - v_sms_used, 0),
    'emailCap', v_limits.email_monthly,
    'emailUsed', v_email_used,
    'emailRemaining', GREATEST(v_limits.email_monthly - v_email_used, 0),
    'pushCap', v_limits.push_monthly,
    'pushUsed', v_push_used,
    'pushRemaining', CASE WHEN v_limits.push_monthly IS NULL THEN NULL
                          ELSE GREATEST(v_limits.push_monthly - v_push_used, 0) END,
    'limitSource', v_limits.source,
    'blastsThisWeek', v_blasts_week,
    'weekWarningAt', v_limits.week_warning_at
  );
END;
$f$;

CREATE OR REPLACE FUNCTION public.issue_2395_confirm_marketing_book_send_legacy(
  p_actor_id uuid,
  p_campaign_id uuid,
  p_client_request_id uuid,
  p_quote_snapshot jsonb,
  p_scheduled_for timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $f$
DECLARE
  v_campaign public.marketing_campaigns%ROWTYPE;
  v_existing public.marketing_book_send_executions%ROWTYPE;
  v_execution uuid;
  v_candidates jsonb;
  v_row jsonb;
  v_now timestamptz := now();
BEGIN
  IF jsonb_typeof(p_quote_snapshot) <> 'object'
    OR (p_quote_snapshot->>'quoteVersion')::int <> 1
    OR COALESCE(p_quote_snapshot->>'quoteHash', '') !~ '^[0-9a-f]{64}$'
    OR COALESCE(p_quote_snapshot->>'contentHash', '') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p_quote_snapshot->'content') <> 'object'
    OR (p_quote_snapshot->>'quotedAt')::timestamptz < v_now - interval '5 minutes'
  THEN
    RAISE EXCEPTION 'book_blast_preview_stale' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_existing
  FROM public.marketing_book_send_executions
  WHERE brand_id = (p_quote_snapshot->>'brandId')::uuid
    AND client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_existing.actor_id = p_actor_id
      AND v_existing.campaign_id = p_campaign_id
      AND v_existing.quote_hash = p_quote_snapshot->>'quoteHash'
    THEN
      RETURN jsonb_build_object(
        'executionId', v_existing.id,
        'campaignId', v_existing.campaign_id,
        'scheduledFor', v_existing.scheduled_for,
        'replay', true
      );
    END IF;
    RAISE EXCEPTION 'book_blast_idempotency_conflict' USING ERRCODE = '23505';
  END IF;

  v_candidates := public.biz_marketing_book_quote_candidates(p_actor_id, p_campaign_id);
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF v_campaign.channel_payload IS DISTINCT FROM p_quote_snapshot->'content'
    OR (v_candidates->>'selectedCount')::int IS DISTINCT FROM (p_quote_snapshot->>'selectedCount')::int
    OR (
      SELECT jsonb_agg(jsonb_build_object(
        'brandPersonId', x->>'brandPersonId',
        'contactMethodId', x->>'contactMethodId',
        'normalizedContact', x->>'normalizedContact',
        'allowed', x->>'allowed',
        'safeReasonCode', x->>'safeReasonCode'
      ) ORDER BY x->>'brandPersonId')
      FROM jsonb_array_elements(v_candidates->'candidates') x
    ) IS DISTINCT FROM (
      SELECT jsonb_agg(jsonb_build_object(
        'brandPersonId', x->>'brandPersonId',
        'contactMethodId', x->>'contactMethodId',
        'normalizedContact', x->>'normalizedContact',
        'allowed', x->>'allowed',
        'safeReasonCode', x->>'safeReasonCode'
      ) ORDER BY x->>'brandPersonId')
      FROM jsonb_array_elements(p_quote_snapshot->'candidates') x
    )
  THEN
    RAISE EXCEPTION 'book_blast_preview_stale' USING ERRCODE = '23514';
  END IF;
  IF (p_quote_snapshot->>'reachableCount')::int = 0 THEN
    RAISE EXCEPTION 'book_blast_zero_recipients' USING ERRCODE = '23514';
  END IF;

  PERFORM public.biz_assert_brand_blast_allowance_v1(
    v_campaign.brand_id,
    v_campaign.channel,
    public.issue_4656_blast_allowance_units(p_quote_snapshot)
  );

  BEGIN
    INSERT INTO public.marketing_book_send_executions(
      brand_id, campaign_id, actor_id, client_request_id, quote_version, quote_hash, content_hash,
      selected_count, reachable_count, suppressed_count, unavailable_count, sms_segment_count,
      estimated_cost_minor, currency, cost_kind, ratebook_ids, source_references, quoted_at,
      scheduled_for, send_mode, mms_count
    ) VALUES (
      v_campaign.brand_id, p_campaign_id, p_actor_id, p_client_request_id, 1,
      p_quote_snapshot->>'quoteHash', p_quote_snapshot->>'contentHash',
      (p_quote_snapshot->>'selectedCount')::int,
      (p_quote_snapshot->>'reachableCount')::int,
      (p_quote_snapshot->>'suppressedCount')::int,
      (p_quote_snapshot->>'unavailableCount')::int,
      (p_quote_snapshot->>'smsSegments')::int,
      NULLIF(p_quote_snapshot->>'estimatedCostMinor', '')::bigint,
      NULLIF(p_quote_snapshot->>'currency', ''),
      p_quote_snapshot->>'costKind',
      COALESCE(p_quote_snapshot->'rateIds', '[]'),
      COALESCE(p_quote_snapshot->'sourceReferences', '[]'),
      (p_quote_snapshot->>'quotedAt')::timestamptz,
      COALESCE(p_scheduled_for, v_now),
      CASE WHEN p_scheduled_for IS NULL THEN 'now' ELSE 'scheduled' END,
      public.issue_4656_quote_mms_count(p_quote_snapshot)
    ) RETURNING id INTO v_execution;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing
    FROM public.marketing_book_send_executions
    WHERE campaign_id = p_campaign_id
       OR (brand_id = v_campaign.brand_id AND client_request_id = p_client_request_id)
    ORDER BY (campaign_id = p_campaign_id) DESC
    LIMIT 1;
    IF FOUND
      AND v_existing.actor_id = p_actor_id
      AND v_existing.campaign_id = p_campaign_id
      AND v_existing.client_request_id = p_client_request_id
      AND v_existing.quote_hash = p_quote_snapshot->>'quoteHash'
    THEN
      RETURN jsonb_build_object(
        'executionId', v_existing.id,
        'campaignId', v_existing.campaign_id,
        'scheduledFor', v_existing.scheduled_for,
        'replay', true
      );
    END IF;
    RAISE EXCEPTION 'book_blast_idempotency_conflict' USING ERRCODE = '23505';
  END;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_quote_snapshot->'candidates') LOOP
    INSERT INTO public.marketing_book_send_targets(
      execution_id, brand_person_id, contact_method_id, contact_value_digest, channel,
      outcome, reason, segment_count, allocated_cost_minor
    ) VALUES (
      v_execution,
      (v_row->>'brandPersonId')::uuid,
      NULLIF(v_row->>'contactMethodId', '')::uuid,
      CASE
        WHEN v_row->>'normalizedContact' IS NULL THEN NULL
        ELSE encode(extensions.digest(convert_to(v_row->>'normalizedContact', 'UTF8'), 'sha256'), 'hex')
      END,
      v_campaign.channel,
      CASE
        WHEN (v_row->>'contactMethodId') IS NULL THEN 'unavailable'
        WHEN (v_row->>'allowed')::boolean THEN 'queued'
        ELSE 'suppressed'
      END,
      COALESCE(v_row->>'safeReasonCode', 'allowed'),
      COALESCE((v_row->>'segments')::int, 0),
      NULLIF(v_row->>'allocatedCostMinor', '')::bigint
    );
  END LOOP;

  UPDATE public.marketing_campaigns
  SET status = 'scheduled',
      scheduled_for = COALESCE(p_scheduled_for, v_now),
      updated_at = v_now
  WHERE id = p_campaign_id AND status = 'draft';

  RETURN jsonb_build_object(
    'executionId', v_execution,
    'campaignId', p_campaign_id,
    'scheduledFor', COALESCE(p_scheduled_for, v_now),
    'replay', false
  );
END;
$f$;

CREATE OR REPLACE FUNCTION public.biz_confirm_marketing_circle_send_v1(
  p_actor_id uuid,
  p_campaign_id uuid,
  p_client_request_id uuid,
  p_quote_snapshot jsonb,
  p_scheduled_for timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_campaign public.marketing_campaigns%ROWTYPE;
  v_existing public.marketing_book_send_executions%ROWTYPE;
  v_execution uuid;
  v_live jsonb;
  v_row jsonb;
  v_now timestamptz := now();
BEGIN
  IF jsonb_typeof(p_quote_snapshot) <> 'object'
    OR (p_quote_snapshot->>'quoteVersion')::int <> 1
    OR COALESCE(p_quote_snapshot->>'quoteHash', '') !~ '^[0-9a-f]{64}$'
    OR COALESCE(p_quote_snapshot->>'contentHash', '') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p_quote_snapshot->'content') <> 'object'
    OR (p_quote_snapshot->>'quotedAt')::timestamptz < v_now - interval '5 minutes'
  THEN
    RAISE EXCEPTION 'circle_blast_snapshot_stale' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_existing
  FROM public.marketing_book_send_executions
  WHERE brand_id = (p_quote_snapshot->>'brandId')::uuid
    AND client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_existing.actor_id = p_actor_id
      AND v_existing.campaign_id = p_campaign_id
      AND v_existing.quote_hash = p_quote_snapshot->>'quoteHash'
    THEN
      RETURN jsonb_build_object(
        'executionId', v_existing.id,
        'campaignId', v_existing.campaign_id,
        'scheduledFor', v_existing.scheduled_for,
        'replay', true
      );
    END IF;
    RAISE EXCEPTION 'book_blast_idempotency_conflict' USING ERRCODE = '23505';
  END IF;

  v_live := public.biz_marketing_circle_quote_candidates_v1(p_actor_id, p_campaign_id);
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF v_campaign.channel_payload IS DISTINCT FROM p_quote_snapshot->'content'
    OR v_live->>'audienceId' IS DISTINCT FROM p_quote_snapshot->>'audienceId'
    OR v_live->>'audienceKind' IS DISTINCT FROM p_quote_snapshot->>'audienceKind'
    OR (v_live->>'audienceVersion')::bigint IS DISTINCT FROM (p_quote_snapshot->>'audienceVersion')::bigint
    OR (v_live->>'selectedCount')::integer IS DISTINCT FROM (p_quote_snapshot->>'selectedCount')::integer
    OR (
      SELECT jsonb_agg(jsonb_build_object(
        'brandPersonId', x->>'brandPersonId',
        'recipientUserId', x->>'recipientUserId',
        'ring', x->>'ring',
        'snapshotVersion', x->>'snapshotVersion',
        'normalizedContact', x->>'normalizedContact',
        'allowed', x->>'allowed',
        'safeReasonCode', x->>'safeReasonCode'
      ) ORDER BY x->>'brandPersonId')
      FROM jsonb_array_elements(v_live->'candidates') x
    ) IS DISTINCT FROM (
      SELECT jsonb_agg(jsonb_build_object(
        'brandPersonId', x->>'brandPersonId',
        'recipientUserId', x->>'recipientUserId',
        'ring', x->>'ring',
        'snapshotVersion', x->>'snapshotVersion',
        'normalizedContact', x->>'normalizedContact',
        'allowed', x->>'allowed',
        'safeReasonCode', x->>'safeReasonCode'
      ) ORDER BY x->>'brandPersonId')
      FROM jsonb_array_elements(p_quote_snapshot->'candidates') x
    )
  THEN
    RAISE EXCEPTION 'circle_blast_snapshot_stale' USING ERRCODE = '23514';
  END IF;
  IF (p_quote_snapshot->>'reachableCount')::integer = 0 THEN
    RAISE EXCEPTION 'book_blast_zero_recipients' USING ERRCODE = '23514';
  END IF;

  PERFORM public.biz_assert_brand_blast_allowance_v1(
    v_campaign.brand_id,
    v_campaign.channel,
    public.issue_4656_blast_allowance_units(p_quote_snapshot)
  );

  BEGIN
    INSERT INTO public.marketing_book_send_executions(
      brand_id, campaign_id, actor_id, client_request_id, quote_version, quote_hash, content_hash,
      selected_count, reachable_count, suppressed_count, unavailable_count, sms_segment_count,
      estimated_cost_minor, currency, cost_kind, ratebook_ids, source_references, quoted_at,
      scheduled_for, send_mode, mms_count
    ) VALUES (
      v_campaign.brand_id, p_campaign_id, p_actor_id, p_client_request_id, 1,
      p_quote_snapshot->>'quoteHash', p_quote_snapshot->>'contentHash',
      (p_quote_snapshot->>'selectedCount')::integer,
      (p_quote_snapshot->>'reachableCount')::integer,
      (p_quote_snapshot->>'suppressedCount')::integer,
      (p_quote_snapshot->>'unavailableCount')::integer,
      (p_quote_snapshot->>'smsSegments')::integer,
      NULLIF(p_quote_snapshot->>'estimatedCostMinor', '')::bigint,
      NULLIF(p_quote_snapshot->>'currency', ''),
      p_quote_snapshot->>'costKind',
      COALESCE(p_quote_snapshot->'rateIds', '[]'),
      COALESCE(p_quote_snapshot->'sourceReferences', '[]'),
      (p_quote_snapshot->>'quotedAt')::timestamptz,
      COALESCE(p_scheduled_for, v_now),
      CASE WHEN p_scheduled_for IS NULL THEN 'now' ELSE 'scheduled' END,
      public.issue_4656_quote_mms_count(p_quote_snapshot)
    ) RETURNING id INTO v_execution;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing
    FROM public.marketing_book_send_executions
    WHERE campaign_id = p_campaign_id
       OR (brand_id = v_campaign.brand_id AND client_request_id = p_client_request_id)
    ORDER BY (campaign_id = p_campaign_id) DESC
    LIMIT 1;
    IF FOUND
      AND v_existing.actor_id = p_actor_id
      AND v_existing.campaign_id = p_campaign_id
      AND v_existing.client_request_id = p_client_request_id
      AND v_existing.quote_hash = p_quote_snapshot->>'quoteHash'
    THEN
      RETURN jsonb_build_object(
        'executionId', v_existing.id,
        'campaignId', v_existing.campaign_id,
        'scheduledFor', v_existing.scheduled_for,
        'replay', true
      );
    END IF;
    RAISE EXCEPTION 'book_blast_idempotency_conflict' USING ERRCODE = '23505';
  END;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_quote_snapshot->'candidates') LOOP
    INSERT INTO public.marketing_book_send_targets(
      execution_id, brand_person_id, recipient_user_id, ring, circle_snapshot_version,
      contact_method_id, contact_value_digest, channel, outcome, reason, segment_count,
      allocated_cost_minor
    ) VALUES (
      v_execution,
      NULL,
      (v_row->>'recipientUserId')::uuid,
      v_row->>'ring',
      (v_row->>'snapshotVersion')::bigint,
      NULL,
      CASE
        WHEN v_row->>'normalizedContact' IS NULL THEN NULL
        ELSE encode(extensions.digest(convert_to(v_row->>'normalizedContact', 'UTF8'), 'sha256'), 'hex')
      END,
      v_campaign.channel,
      CASE
        WHEN v_row->>'normalizedContact' IS NULL THEN 'unavailable'
        WHEN (v_row->>'allowed')::boolean THEN 'queued'
        ELSE 'suppressed'
      END,
      COALESCE(v_row->>'safeReasonCode', 'allowed'),
      COALESCE((v_row->>'segments')::integer, 0),
      NULLIF(v_row->>'allocatedCostMinor', '')::bigint
    );
  END LOOP;

  UPDATE public.marketing_campaigns
  SET status = 'scheduled',
      scheduled_for = COALESCE(p_scheduled_for, v_now),
      updated_at = v_now
  WHERE id = p_campaign_id AND status = 'draft';

  RETURN jsonb_build_object(
    'executionId', v_execution,
    'campaignId', p_campaign_id,
    'scheduledFor', COALESCE(p_scheduled_for, v_now),
    'replay', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_confirm_marketing_combined_send_v1(
  p_actor_id uuid, p_campaign_id uuid, p_client_request_id uuid,
  p_quote_snapshot jsonb, p_scheduled_for timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE
  v_campaign public.marketing_campaigns%ROWTYPE;
  v_existing public.marketing_book_send_executions%ROWTYPE;
  v_execution uuid; v_live jsonb; v_row jsonb; v_now timestamptz := now();
  v_stored_reason text;
BEGIN
  IF jsonb_typeof(p_quote_snapshot) <> 'object'
     OR (p_quote_snapshot ->> 'quoteVersion') IS DISTINCT FROM '1'
     OR COALESCE(p_quote_snapshot ->> 'quoteHash', '') !~ '^[0-9a-f]{64}$'
     OR COALESCE(p_quote_snapshot ->> 'contentHash', '') !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(p_quote_snapshot -> 'content') <> 'object'
     OR jsonb_typeof(p_quote_snapshot -> 'candidates') <> 'array'
     OR (p_quote_snapshot ->> 'quotedAt')::timestamptz < v_now - interval '5 minutes' THEN
    RAISE EXCEPTION 'book_blast_preview_stale' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_existing FROM public.marketing_book_send_executions
   WHERE campaign_id = p_campaign_id
      OR (brand_id = (p_quote_snapshot ->> 'brandId')::uuid AND client_request_id = p_client_request_id)
   ORDER BY (campaign_id = p_campaign_id) DESC LIMIT 1;
  IF FOUND THEN
    IF v_existing.actor_id = p_actor_id AND v_existing.campaign_id = p_campaign_id
       AND v_existing.client_request_id = p_client_request_id
       AND v_existing.quote_hash = p_quote_snapshot ->> 'quoteHash' THEN
      RETURN jsonb_build_object('executionId', v_existing.id, 'campaignId', p_campaign_id,
        'scheduledFor', v_existing.scheduled_for, 'replay', true);
    END IF;
    RAISE EXCEPTION 'book_blast_idempotency_conflict' USING ERRCODE = 'PT409';
  END IF;

  v_live := public.biz_marketing_combined_quote_candidates_v1(p_actor_id, p_campaign_id);
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF v_campaign.channel_payload IS DISTINCT FROM p_quote_snapshot -> 'content'
     OR v_live ->> 'audienceId' IS DISTINCT FROM p_quote_snapshot ->> 'audienceId'
     OR p_quote_snapshot ->> 'audienceKind' IS DISTINCT FROM 'combined_sources'
     OR (v_live ->> 'audienceVersion')::bigint IS DISTINCT FROM (p_quote_snapshot ->> 'audienceVersion')::bigint
     OR (v_live ->> 'selectedCount')::integer IS DISTINCT FROM (p_quote_snapshot ->> 'selectedCount')::integer
     OR (
       SELECT jsonb_agg(jsonb_build_object(
         'personKey', x ->> 'personKey', 'targetBrandPersonId', x ->> 'targetBrandPersonId',
         'recipientUserId', x ->> 'recipientUserId', 'ring', x ->> 'ring',
         'buyerContactKey', x ->> 'buyerContactKey', 'contactMethodId', x ->> 'contactMethodId',
         'normalizedContact', x ->> 'normalizedContact', 'allowed', x ->> 'allowed',
         'safeReasonCode', x ->> 'safeReasonCode')
         ORDER BY x ->> 'personKey', x ->> 'targetBrandPersonId', x ->> 'normalizedContact')
       FROM jsonb_array_elements(v_live -> 'candidates') x
     ) IS DISTINCT FROM (
       SELECT jsonb_agg(jsonb_build_object(
         'personKey', x ->> 'personKey', 'targetBrandPersonId', x ->> 'targetBrandPersonId',
         'recipientUserId', x ->> 'recipientUserId', 'ring', x ->> 'ring',
         'buyerContactKey', x ->> 'buyerContactKey', 'contactMethodId', x ->> 'contactMethodId',
         'normalizedContact', x ->> 'normalizedContact', 'allowed', x ->> 'allowed',
         'safeReasonCode', x ->> 'safeReasonCode')
         ORDER BY x ->> 'personKey', x ->> 'targetBrandPersonId', x ->> 'normalizedContact')
       FROM jsonb_array_elements(p_quote_snapshot -> 'candidates') x
     ) THEN
    RAISE EXCEPTION 'book_blast_preview_stale' USING ERRCODE = 'PT409';
  END IF;
  IF COALESCE((p_quote_snapshot ->> 'reachableCount')::integer, 0) = 0 THEN
    RAISE EXCEPTION 'book_blast_zero_recipients' USING ERRCODE = 'PT409';
  END IF;

  PERFORM public.biz_assert_brand_blast_allowance_v1(
    v_campaign.brand_id, v_campaign.channel, public.issue_4656_blast_allowance_units(p_quote_snapshot));

  INSERT INTO public.marketing_book_send_executions(
    brand_id, campaign_id, actor_id, client_request_id, quote_version, quote_hash, content_hash,
    selected_count, reachable_count, suppressed_count, unavailable_count, sms_segment_count,
    estimated_cost_minor, currency, cost_kind, ratebook_ids, source_references, quoted_at,
    scheduled_for, send_mode, mms_count
  ) VALUES (
    v_campaign.brand_id, p_campaign_id, p_actor_id, p_client_request_id, 1,
    p_quote_snapshot ->> 'quoteHash', p_quote_snapshot ->> 'contentHash',
    (p_quote_snapshot ->> 'selectedCount')::integer,
    (p_quote_snapshot ->> 'reachableCount')::integer,
    (p_quote_snapshot ->> 'suppressedCount')::integer,
    (p_quote_snapshot ->> 'unavailableCount')::integer,
    (p_quote_snapshot ->> 'smsSegments')::integer,
    NULLIF(p_quote_snapshot ->> 'estimatedCostMinor', '')::bigint,
    NULLIF(p_quote_snapshot ->> 'currency', ''),
    p_quote_snapshot ->> 'costKind',
    COALESCE(p_quote_snapshot -> 'rateIds', '[]'),
    COALESCE(p_quote_snapshot -> 'sourceReferences', '[]'),
    (p_quote_snapshot ->> 'quotedAt')::timestamptz,
    COALESCE(p_scheduled_for, v_now),
    CASE WHEN p_scheduled_for IS NULL THEN 'now' ELSE 'scheduled' END,
    public.issue_4656_quote_mms_count(p_quote_snapshot)
  ) RETURNING id INTO v_execution;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_quote_snapshot -> 'candidates') LOOP
    v_stored_reason := COALESCE(v_row ->> 'safeReasonCode', 'allowed');
    INSERT INTO public.marketing_book_send_targets(
      execution_id, brand_person_id, recipient_user_id, ring, circle_snapshot_version, buyer_contact_key,
      contact_method_id, contact_value_digest, channel, outcome, reason, segment_count, allocated_cost_minor
    ) VALUES (
      v_execution,
      NULLIF(v_row ->> 'targetBrandPersonId', '')::uuid,
      NULLIF(v_row ->> 'recipientUserId', '')::uuid,
      v_row ->> 'ring',
      NULLIF(v_row ->> 'snapshotVersion', '')::bigint,
      v_row ->> 'buyerContactKey',
      NULLIF(v_row ->> 'contactMethodId', '')::uuid,
      CASE WHEN v_row ->> 'normalizedContact' IS NULL THEN NULL
        ELSE encode(extensions.digest(convert_to(v_row ->> 'normalizedContact', 'UTF8'), 'sha256'), 'hex') END,
      v_campaign.channel,
      CASE
        WHEN v_row ->> 'normalizedContact' IS NULL THEN 'unavailable'
        WHEN (v_row ->> 'allowed')::boolean THEN 'queued'
        ELSE 'suppressed'
      END,
      v_stored_reason,
      COALESCE((v_row ->> 'segments')::integer, 0),
      NULLIF(v_row ->> 'allocatedCostMinor', '')::bigint
    );
  END LOOP;

  UPDATE public.marketing_campaigns
     SET status = 'scheduled',
         scheduled_for = COALESCE(p_scheduled_for, v_now),
         audience_name_snapshot = v_live ->> 'audienceName',
         updated_at = v_now
   WHERE id = p_campaign_id AND status = 'draft';

  RETURN jsonb_build_object('executionId', v_execution, 'campaignId', p_campaign_id,
    'scheduledFor', COALESCE(p_scheduled_for, v_now), 'replay', false);
END;
$fn$;
