-- #4959 Admin texts: the Email screen can send a marketing TEXT to the same audiences (spec §6.1, decisions D1-D16).
--
-- What this adds:
--   1. admin_email_log gains channel ('email' | 'text'), the text body, its encoding and segment ceiling, the pair id
--      (an email and a text created together, "Both"), the reviewed cost estimate and a held counter. Email rows keep
--      channel 'email' (the default) and nothing else changes for them.
--   2. admin_text_recipient_deliveries: one row per person per text campaign, at most one per number
--      (I-ADMIN-TEXT-ONCE-PER-CAMPAIGN), with the route decided from public.sms_country_switches at snapshot time,
--      the hold time for people outside their country's daytime window, the provider outcome and the short code of
--      the opt-out link.
--   3. The email drain never claims a text campaign (claim_due_admin_email_campaign gains channel = 'email'); text
--      campaigns have their own claim (claim_due_admin_text_campaign) and their own batch claim, which never hands a
--      number to the sender twice: a row whose send may already have reached the provider is never re-claimed, it is
--      failed as outcome_unknown instead.
--   4. One read of a text campaign's delivery (admin_text_delivery_summary) and the Emails list read
--      (issue_4419_admin_email_list) learns the channel filter, the channel and the text counts.
--   5. channel_suppressions accepts reason 'admin_text_link' (the opt-out link in an Admin text).
--   6. email_templates gains channel, so Templates holds text templates too (D14).
--   7. site_reserved_segments() is re-emitted with the new reserved first segment "u": the Admin text opt-out page
--      lives at usemingla.com/u/<code> (mingla-marketing app/u/[code]), so no staff-made site page may start with
--      /u. The list equals mingla-marketing/lib/site-pages/reserved-paths.json (I-4636-NO-ADDRESS-COLLISION).
--      Production has no site_custom_pages path under /u today, so nothing already saved collides.
--
-- #4134: no function here raises SQLSTATE 40001.
--
-- Probe before (read-only):
--   SELECT count(*) FROM public.admin_email_log;                                   -- every row becomes channel 'email'
--   SELECT conname FROM pg_constraint WHERE conname = 'channel_suppressions_reason_check';
-- Probe after:
--   SELECT channel, count(*) FROM public.admin_email_log GROUP BY 1;                -- only 'email' until a text is sent
--   SELECT count(*) FROM public.admin_text_recipient_deliveries;                    -- 0
--
-- Rollback (no email data is lost):
--   DROP FUNCTION public.admin_text_delivery_summary(uuid);
--   DROP FUNCTION public.claim_admin_text_delivery_batch(uuid, integer);
--   DROP FUNCTION public.claim_due_admin_text_campaign();
--   DROP FUNCTION public.admin_text_campaign_create(jsonb, jsonb);
--   DROP TABLE public.admin_text_recipient_deliveries;
--   restore claim_due_admin_email_campaign and issue_4419_admin_email_list from 20271021003720 / 20280703004419;
--   ALTER TABLE public.admin_email_log DROP COLUMN channel, DROP COLUMN text_body, DROP COLUMN text_max_segments,
--     DROP COLUMN text_encoding, DROP COLUMN pair_id, DROP COLUMN cost_estimate, DROP COLUMN held_count;
--   ALTER TABLE public.email_templates DROP COLUMN channel;
--   restore channel_suppressions_reason_check without 'admin_text_link' (after deleting those rows).

BEGIN;

--------------------------------------------------------------------------------
-- 1. Campaign rows learn the channel.
--------------------------------------------------------------------------------
ALTER TABLE public.admin_email_log
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'email',
  ADD COLUMN IF NOT EXISTS text_body text NULL,
  ADD COLUMN IF NOT EXISTS text_max_segments smallint NULL,
  ADD COLUMN IF NOT EXISTS text_encoding text NULL,
  ADD COLUMN IF NOT EXISTS pair_id uuid NULL,
  ADD COLUMN IF NOT EXISTS cost_estimate jsonb NULL,
  ADD COLUMN IF NOT EXISTS held_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS client_key text NULL;

ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_channel_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_channel_check
  CHECK (channel IN ('email', 'text'));
ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_text_body_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_text_body_check
  CHECK (text_body IS NULL OR char_length(text_body) BETWEEN 1 AND 1000);
ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_text_encoding_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_text_encoding_check
  CHECK (text_encoding IS NULL OR text_encoding IN ('gsm7', 'ucs2'));
ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_text_shape_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_text_shape_check
  CHECK (channel <> 'text' OR (text_body IS NOT NULL AND text_max_segments BETWEEN 1 AND 3 AND text_encoding IS NOT NULL));
ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_held_count_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_held_count_check CHECK (held_count >= 0);
ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_cost_estimate_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_cost_estimate_check
  CHECK (cost_estimate IS NULL OR jsonb_typeof(cost_estimate) = 'object');

ALTER TABLE public.admin_email_log DROP CONSTRAINT IF EXISTS admin_email_log_client_key_check;
ALTER TABLE public.admin_email_log ADD CONSTRAINT admin_email_log_client_key_check
  CHECK (client_key IS NULL OR client_key ~ '^[A-Za-z0-9-]{8,100}$');
-- One campaign per client key (D5): a repeated create returns the first campaign.
CREATE UNIQUE INDEX IF NOT EXISTS admin_email_log_client_key_unique ON public.admin_email_log (client_key) WHERE client_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_email_log_pair ON public.admin_email_log (pair_id) WHERE pair_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_email_log_channel_due ON public.admin_email_log (channel, status, scheduled_for, created_at);

COMMENT ON COLUMN public.admin_email_log.channel IS
  '#4959 Admin texts: email (the subject/body_document campaign) or text (text_body, admin_text_recipient_deliveries).';
COMMENT ON COLUMN public.admin_email_log.text_body IS
  '#4959: the text as reviewed, without the opt-out line (added per person at send). Starts with "Mingla:".';
COMMENT ON COLUMN public.admin_email_log.pair_id IS
  '#4959: shared by the email and the text created together ("Both").';
COMMENT ON COLUMN public.admin_email_log.client_key IS
  '#4959: the composer''s key for one reviewed send; a replayed create with the same key returns this campaign.';
COMMENT ON COLUMN public.admin_email_log.cost_estimate IS
  '#4959: the reviewed estimate {"subtotals":[{"currency","minor"}],"usd_minor","quoted_at"}.';

--------------------------------------------------------------------------------
-- 2. One row per person per text campaign.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_text_recipient_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.admin_email_log(id) ON DELETE CASCADE,
  profile_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  person_key text NOT NULL CHECK (char_length(person_key) BETWEEN 1 AND 300),
  recipient_phone text NOT NULL CHECK (recipient_phone ~ '^\+[1-9][0-9]{7,14}$'),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  route text NOT NULL CHECK (route IN ('termii', 'toll_free', 'marketing')),
  personalization jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(personalization) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'held', 'sending', 'retrying', 'accepted', 'delivered', 'failed',
    'skipped_opt_out', 'skipped_goal', 'skipped_switch_off'
  )),
  held_until timestamptz NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz NULL,
  provider_attempted_at timestamptz NULL,
  provider text NULL CHECK (provider IS NULL OR provider IN ('termii', 'twilio')),
  provider_message_id text NULL,
  segments smallint NULL CHECK (segments IS NULL OR segments BETWEEN 1 AND 3),
  cost_minor bigint NULL CHECK (cost_minor IS NULL OR cost_minor >= 0),
  currency text NULL CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  failed_reason text NULL CHECK (failed_reason IS NULL OR char_length(failed_reason) <= 300),
  optout_code text NULL CHECK (optout_code IS NULL OR optout_code ~ '^[0-9A-Za-z]{8}$'),
  accepted_at timestamptz NULL,
  delivered_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- I-ADMIN-TEXT-ONCE-PER-CAMPAIGN: one text per number and per person in a campaign.
  CONSTRAINT admin_text_once_per_number UNIQUE (campaign_id, recipient_phone),
  CONSTRAINT admin_text_once_per_person UNIQUE (campaign_id, person_key),
  CONSTRAINT admin_text_optout_code_unique UNIQUE (optout_code),
  CONSTRAINT admin_text_held_has_time CHECK (status <> 'held' OR held_until IS NOT NULL),
  -- The opt-out link is for every route that cannot take a STOP reply (D9, D10).
  CONSTRAINT admin_text_link_route_has_code CHECK (route = 'toll_free' OR optout_code IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_admin_text_delivery_claim
  ON public.admin_text_recipient_deliveries (campaign_id, status, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_text_delivery_provider_id
  ON public.admin_text_recipient_deliveries (provider_message_id) WHERE provider_message_id IS NOT NULL;

ALTER TABLE public.admin_text_recipient_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS admin_read_text_deliveries ON public.admin_text_recipient_deliveries;
CREATE POLICY admin_read_text_deliveries
  ON public.admin_text_recipient_deliveries
  FOR SELECT TO authenticated
  USING (public.is_admin_user());
REVOKE ALL ON public.admin_text_recipient_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_text_recipient_deliveries TO authenticated;
GRANT ALL ON public.admin_text_recipient_deliveries TO service_role;

COMMENT ON TABLE public.admin_text_recipient_deliveries IS
  '#4959 Admin texts: one row per person per text campaign; route from sms_country_switches at snapshot; held = outside the daytime window, sent when it opens.';

--------------------------------------------------------------------------------
-- 3. The email drain claims email only; texts have their own claims.
--------------------------------------------------------------------------------
-- 20271021003720's body, unchanged except `candidate.channel = 'email'` in both branches.
CREATE OR REPLACE FUNCTION public.claim_due_admin_email_campaign()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claimed_id uuid;
BEGIN
  UPDATE public.admin_email_log AS campaign
     SET status = 'sending',
         started_at = COALESCE(campaign.started_at, now()),
         processing_started_at = now()
   WHERE campaign.id = (
     SELECT candidate.id
       FROM public.admin_email_log AS candidate
      WHERE candidate.channel = 'email' AND ((
        candidate.status IN ('queued', 'scheduled')
        AND COALESCE(candidate.scheduled_for, now()) <= now()
      ) OR (
        candidate.status = 'sending'
        AND candidate.processing_started_at < now() - interval '10 minutes'
      ))
      ORDER BY COALESCE(candidate.scheduled_for, candidate.created_at), candidate.created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING campaign.id INTO claimed_id;

  RETURN claimed_id;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_due_admin_email_campaign() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_admin_email_campaign() TO service_role;

CREATE OR REPLACE FUNCTION public.claim_due_admin_text_campaign()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claimed_id uuid;
BEGIN
  UPDATE public.admin_email_log AS campaign
     SET status = 'sending',
         started_at = COALESCE(campaign.started_at, now()),
         processing_started_at = now()
   WHERE campaign.id = (
     SELECT candidate.id
       FROM public.admin_email_log AS candidate
      WHERE candidate.channel = 'text' AND ((
        candidate.status IN ('queued', 'scheduled')
        AND COALESCE(candidate.scheduled_for, now()) <= now()
      ) OR (
        candidate.status = 'sending'
        AND candidate.processing_started_at < now() - interval '10 minutes'
      ))
      ORDER BY COALESCE(candidate.scheduled_for, candidate.created_at), candidate.created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING campaign.id INTO claimed_id;
  RETURN claimed_id;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_due_admin_text_campaign() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_admin_text_campaign() TO service_role;

-- One batch of a text campaign. A row that was 'sending' for more than 10 minutes is never sent again: if the
-- provider may already have it (provider_attempted_at set) it is failed as outcome_unknown, otherwise it goes back to
-- pending. Held rows come back when their held_until (= next_attempt_at) has passed; claiming them uses no attempt.
CREATE OR REPLACE FUNCTION public.claim_admin_text_delivery_batch(p_campaign_id uuid, p_limit integer DEFAULT 40)
RETURNS SETOF public.admin_text_recipient_deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.admin_text_recipient_deliveries AS d
     SET status = CASE WHEN d.provider_attempted_at IS NOT NULL THEN 'failed' ELSE 'pending' END,
         failed_reason = CASE WHEN d.provider_attempted_at IS NOT NULL THEN 'outcome_unknown' ELSE d.failed_reason END,
         updated_at = now()
   WHERE d.campaign_id = p_campaign_id
     AND d.status = 'sending'
     AND d.last_attempt_at < now() - interval '10 minutes';

  RETURN QUERY
  UPDATE public.admin_text_recipient_deliveries AS d
     SET status = 'sending',
         last_attempt_at = now(),
         updated_at = now()
   WHERE d.id IN (
     SELECT c.id
       FROM public.admin_text_recipient_deliveries AS c
      WHERE c.campaign_id = p_campaign_id
        AND c.next_attempt_at <= now()
        AND (c.status = 'held' OR (c.status IN ('pending', 'retrying') AND c.attempts < 3))
      ORDER BY c.next_attempt_at, c.created_at, c.id
      LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100)
      FOR UPDATE SKIP LOCKED
   )
  RETURNING d.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_admin_text_delivery_batch(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_admin_text_delivery_batch(uuid, integer) TO service_role;

--------------------------------------------------------------------------------
-- 4. Create a text campaign and its recipients in one transaction.
--------------------------------------------------------------------------------
-- p_campaign: the admin_email_log columns the edge decided (validated again here); p_recipients: an array of
-- recipient objects. Both rows of a "Both" pair carry one pair_id. Service role only.
CREATE OR REPLACE FUNCTION public.admin_text_campaign_create(p_campaign jsonb, p_recipients jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_count integer;
  v_held integer;
  v_status text := COALESCE(p_campaign ->> 'status', 'queued');
  v_key text := NULLIF(p_campaign ->> 'client_key', '');
  v_existing public.admin_email_log;
BEGIN
  -- D5: the same client key twice is the same campaign (a double click, a retried request): return the first.
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.admin_email_log WHERE client_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('id', v_existing.id, 'status', v_existing.status, 'recipient_count', v_existing.recipient_count,
                                'held', v_existing.held_count, 'pair_id', v_existing.pair_id, 'replayed', true);
    END IF;
  END IF;
  IF p_campaign IS NULL OR jsonb_typeof(p_campaign) <> 'object' THEN
    RAISE EXCEPTION 'text_campaign_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_recipients IS NULL OR jsonb_typeof(p_recipients) <> 'array' OR jsonb_array_length(p_recipients) < 1 THEN
    RAISE EXCEPTION 'text_recipients_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_status NOT IN ('queued', 'scheduled', 'draft') THEN
    RAISE EXCEPTION 'text_campaign_status_invalid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.admin_email_log (
    channel, subject, body, text_body, text_max_segments, text_encoding, pair_id, cost_estimate,
    recipient_type, segment_filter, audience, audience_id, audience_revision, list_revisions,
    recipient_count, matched_count, goal_reached_count, skipped_count, no_contact_count, duplicate_count,
    no_consent_count, internal_excluded_count, held_count, status, scheduled_for, timezone, sent_by, from_name, from_email,
    client_key
  ) VALUES (
    'text',
    left(COALESCE(p_campaign ->> 'text_body', ''), 70),
    COALESCE(p_campaign ->> 'text_body', ''),
    p_campaign ->> 'text_body',
    (p_campaign ->> 'text_max_segments')::smallint,
    p_campaign ->> 'text_encoding',
    NULLIF(p_campaign ->> 'pair_id', '')::uuid,
    p_campaign -> 'cost_estimate',
    'bulk',
    CASE WHEN jsonb_typeof(p_campaign -> 'segment_filter') = 'object' THEN p_campaign -> 'segment_filter' END,
    p_campaign -> 'audience',
    NULLIF(p_campaign ->> 'audience_id', '')::uuid,
    (p_campaign ->> 'audience_revision')::integer,
    CASE WHEN jsonb_typeof(p_campaign -> 'list_revisions') = 'object' THEN p_campaign -> 'list_revisions' END,
    jsonb_array_length(p_recipients),
    COALESCE((p_campaign ->> 'matched_count')::integer, 0),
    COALESCE((p_campaign ->> 'goal_reached_count')::integer, 0),
    COALESCE((p_campaign ->> 'skipped_count')::integer, 0),
    COALESCE((p_campaign ->> 'no_contact_count')::integer, 0),
    COALESCE((p_campaign ->> 'duplicate_count')::integer, 0),
    COALESCE((p_campaign ->> 'no_consent_count')::integer, 0),
    COALESCE((p_campaign ->> 'internal_excluded_count')::integer, 0),
    0,
    v_status,
    NULLIF(p_campaign ->> 'scheduled_for', '')::timestamptz,
    COALESCE(NULLIF(p_campaign ->> 'timezone', ''), 'UTC'),
    NULLIF(p_campaign ->> 'sent_by', '')::uuid,
    'Mingla',
    NULL,
    v_key
  )
  RETURNING id INTO v_id;

  INSERT INTO public.admin_text_recipient_deliveries (
    campaign_id, profile_id, person_key, recipient_phone, country, route, personalization,
    status, held_until, next_attempt_at, optout_code, segments
  )
  SELECT v_id,
         NULLIF(r ->> 'profile_id', '')::uuid,
         r ->> 'person_key',
         r ->> 'recipient_phone',
         r ->> 'country',
         r ->> 'route',
         COALESCE(r -> 'personalization', '{}'::jsonb),
         CASE WHEN NULLIF(r ->> 'held_until', '') IS NULL THEN 'pending' ELSE 'held' END,
         NULLIF(r ->> 'held_until', '')::timestamptz,
         COALESCE(NULLIF(r ->> 'held_until', '')::timestamptz, now()),
         NULLIF(r ->> 'optout_code', ''),
         NULLIF(r ->> 'segments', '')::smallint
    FROM jsonb_array_elements(p_recipients) AS r;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  SELECT count(*) INTO v_held FROM public.admin_text_recipient_deliveries WHERE campaign_id = v_id AND status = 'held';
  UPDATE public.admin_email_log SET held_count = v_held WHERE id = v_id;

  RETURN jsonb_build_object('id', v_id, 'status', v_status, 'recipient_count', v_count, 'held', v_held,
                            'pair_id', NULLIF(p_campaign ->> 'pair_id', ''), 'replayed', false);
EXCEPTION WHEN unique_violation THEN
  -- Two requests with one key at the same moment: the loser rolls back and gets the winner's campaign.
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.admin_email_log WHERE client_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('id', v_existing.id, 'status', v_existing.status, 'recipient_count', v_existing.recipient_count,
                                'held', v_existing.held_count, 'pair_id', v_existing.pair_id, 'replayed', true);
    END IF;
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_text_campaign_create(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_text_campaign_create(jsonb, jsonb) TO service_role;

--------------------------------------------------------------------------------
-- 5. One text campaign's delivery, in one read.
--------------------------------------------------------------------------------
-- accepted with no report reads "Not confirmed" in Admin (never promoted to delivered).
CREATE OR REPLACE FUNCTION public.admin_text_delivery_summary(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH d AS (
    SELECT * FROM public.admin_text_recipient_deliveries WHERE campaign_id = p_campaign_id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM d),
    'sent', (SELECT count(*) FROM d WHERE status IN ('accepted', 'delivered')),
    'delivered', (SELECT count(*) FROM d WHERE status = 'delivered'),
    'not_confirmed', (SELECT count(*) FROM d WHERE status = 'accepted'),
    'held', (SELECT count(*) FROM d WHERE status = 'held'),
    'held_until', (SELECT min(held_until) FROM d WHERE status = 'held'),
    'pending', (SELECT count(*) FROM d WHERE status IN ('pending', 'sending', 'retrying')),
    'failed', (SELECT count(*) FROM d WHERE status = 'failed'),
    'opted_out_after', (SELECT count(*) FROM d WHERE status = 'skipped_opt_out'),
    'skipped_goal', (SELECT count(*) FROM d WHERE status = 'skipped_goal'),
    'switched_off', (SELECT count(*) FROM d WHERE status = 'skipped_switch_off'),
    'failed_reasons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('reason', g.reason, 'count', g.n) ORDER BY g.n DESC, g.reason)
        FROM (SELECT COALESCE(failed_reason, 'provider_error') AS reason, count(*) AS n
                FROM d WHERE status = 'failed' GROUP BY 1) g
    ), '[]'::jsonb),
    'by_country', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'country', c.country, 'total', c.total, 'sent', c.sent, 'delivered', c.delivered,
               'failed', c.failed, 'held', c.held, 'cost', c.cost) ORDER BY c.total DESC, c.country)
        FROM (
          SELECT country,
                 count(*) AS total,
                 count(*) FILTER (WHERE status IN ('accepted', 'delivered')) AS sent,
                 count(*) FILTER (WHERE status = 'delivered') AS delivered,
                 count(*) FILTER (WHERE status = 'failed') AS failed,
                 count(*) FILTER (WHERE status = 'held') AS held,
                 COALESCE((SELECT jsonb_agg(jsonb_build_object('currency', x.currency, 'minor', x.minor) ORDER BY x.currency)
                             FROM (SELECT currency, sum(cost_minor) AS minor FROM d d2
                                    WHERE d2.country = d.country AND d2.cost_minor IS NOT NULL AND d2.currency IS NOT NULL
                                    GROUP BY currency) x), '[]'::jsonb) AS cost
            FROM d GROUP BY country
        ) c
    ), '[]'::jsonb),
    'cost_actual', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('currency', x.currency, 'minor', x.minor) ORDER BY x.currency)
        FROM (SELECT currency, sum(cost_minor) AS minor FROM d
               WHERE cost_minor IS NOT NULL AND currency IS NOT NULL GROUP BY currency) x
    ), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.admin_text_delivery_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_text_delivery_summary(uuid) TO service_role;

--------------------------------------------------------------------------------
-- 6. The Emails list: a channel filter, the channel and the text counts.
--------------------------------------------------------------------------------
-- 20280703004419's body with: p_channel ('all' | 'email' | 'text', default 'all', so every existing 5-argument call
-- is unchanged), search over the text too, and per row channel, pair_id and the text counts.
DROP FUNCTION IF EXISTS public.issue_4419_admin_email_list(text, text, boolean, integer, integer);
CREATE OR REPLACE FUNCTION public.issue_4419_admin_email_list(
  p_filter text,
  p_query text,
  p_admin boolean,
  p_limit integer,
  p_offset integer,
  p_channel text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH base AS (
    SELECT l.*,
      CASE
        WHEN l.status = 'scheduled' THEN 'scheduled'
        WHEN l.status IN ('sending', 'queued') THEN 'sending'
        WHEN l.status IN ('completed', 'sent') THEN 'sent'
        WHEN l.status = 'partial' THEN 'partial'
        WHEN l.status = 'failed' THEN 'failed'
        WHEN l.status = 'cancelled' THEN 'cancelled'
        ELSE 'unknown'
      END AS state
    FROM public.admin_email_log l
    WHERE (COALESCE(p_admin, false) OR l.status = 'scheduled')
      AND NOT (l.channel = 'text' AND l.status = 'draft')
      AND (COALESCE(p_channel, 'all') NOT IN ('email', 'text') OR l.channel = p_channel)
  ), searched AS (
    SELECT * FROM base
    WHERE NULLIF(p_query, '') IS NULL
       OR base.subject ILIKE p_query ESCAPE '\'
       OR COALESCE(base.text_body, '') ILIKE p_query ESCAPE '\'
  ), filtered AS (
    SELECT * FROM searched
    WHERE CASE COALESCE(p_filter, 'all')
      WHEN 'all' THEN true
      WHEN 'attention' THEN searched.state IN ('partial', 'failed')
      ELSE searched.state = p_filter
    END
  ), page AS (
    SELECT f.*,
      row_number() OVER (ORDER BY (f.state = 'scheduled') DESC,
        CASE WHEN f.state = 'scheduled' THEN f.scheduled_for END ASC NULLS LAST,
        COALESCE(f.started_at, f.created_at) DESC, f.id) AS position
    FROM filtered f
    ORDER BY position
    LIMIT GREATEST(LEAST(COALESCE(p_limit, 20), 100), 1)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id,
        'subject', p.subject,
        'status', p.status,
        'state', p.state,
        'preheader', COALESCE(p.rendered_preheader, left(p.body, 90)),
        'thumb_url', (
          SELECT COALESCE(b->>'url', b->'snapshot'->>'coverUrl', b->>'coverUrl')
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(COALESCE(p.rendered_document, p.body_document)->'blocks') = 'array'
                THEN COALESCE(p.rendered_document, p.body_document)->'blocks'
              WHEN jsonb_typeof(COALESCE(p.rendered_document, p.body_document)) = 'array'
                THEN COALESCE(p.rendered_document, p.body_document)
              ELSE '[]'::jsonb
            END) WITH ORDINALITY AS blocks(b, n)
          WHERE (b->>'type' = 'image' AND b->>'url' LIKE 'https://%')
             OR (b->>'type' = 'blog_post' AND b->'snapshot'->>'coverUrl' LIKE 'https://%')
             OR (b->>'type' = 'blog_post_resolved' AND b->>'coverUrl' LIKE 'https://%')
          ORDER BY n
          LIMIT 1
        ),
        'audience', CASE WHEN jsonb_typeof(p.audience) = 'object' THEN p.audience - 'email' ELSE NULL END,
        'segment_filter', p.segment_filter,
        'recipient_type', p.recipient_type,
        'recipient_email', CASE WHEN p.recipient_type = 'individual' THEN p.recipient_email END,
        'by_name', public.issue_4383_person_label(p.sent_by),
        'scheduled_for', p.scheduled_for,
        'timezone', p.timezone,
        'created_at', p.created_at,
        'started_at', p.started_at,
        'completed_at', p.completed_at,
        'matched', p.matched_count,
        'recipient_count', p.recipient_count,
        'skipped_count', p.skipped_count,
        'accepted', p.sent_count,
        'failed', p.failed_count,
        'has_snapshot', p.rendered_at IS NOT NULL,
        'channel', p.channel,
        'pair_id', p.pair_id,
        'text_preview', CASE WHEN p.channel = 'text' THEN left(p.text_body, 70) END,
        'text_max_segments', p.text_max_segments,
        'text_counts', CASE WHEN p.channel = 'text' THEN (
          SELECT jsonb_build_object(
            'total', count(*),
            'sent', count(*) FILTER (WHERE t.status IN ('accepted', 'delivered')),
            'delivered', count(*) FILTER (WHERE t.status = 'delivered'),
            'held', count(*) FILTER (WHERE t.status = 'held'),
            'failed', count(*) FILTER (WHERE t.status = 'failed'),
            'held_until', min(t.held_until) FILTER (WHERE t.status = 'held'),
            'countries', (SELECT jsonb_agg(DISTINCT t2.country) FROM public.admin_text_recipient_deliveries t2 WHERE t2.campaign_id = p.id)
          ) FROM public.admin_text_recipient_deliveries t WHERE t.campaign_id = p.id
        ) END
      ) ORDER BY p.position)
      FROM page p
    ), '[]'::jsonb),
    'counts', (
      SELECT jsonb_build_object(
        'all', count(*),
        'scheduled', count(*) FILTER (WHERE s.state = 'scheduled'),
        'sending', count(*) FILTER (WHERE s.state = 'sending'),
        'sent', count(*) FILTER (WHERE s.state = 'sent'),
        'attention', count(*) FILTER (WHERE s.state IN ('partial', 'failed')),
        'cancelled', count(*) FILTER (WHERE s.state = 'cancelled')
      ) FROM searched s
    ),
    'total', (SELECT count(*) FROM filtered)
  );
$function$;
REVOKE ALL ON FUNCTION public.issue_4419_admin_email_list(text, text, boolean, integer, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4419_admin_email_list(text, text, boolean, integer, integer, text)
  TO service_role;

--------------------------------------------------------------------------------
-- 7. The opt-out link's reason, and text templates.
--------------------------------------------------------------------------------
ALTER TABLE public.channel_suppressions DROP CONSTRAINT IF EXISTS channel_suppressions_reason_check;
ALTER TABLE public.channel_suppressions ADD CONSTRAINT channel_suppressions_reason_check
  CHECK (reason IN ('stop_keyword', 'manual', 'bounce', 'complaint', 'unsubscribe', 'twilio_blacklist', 'admin_text_link'));

ALTER TABLE public.email_templates ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'email';
ALTER TABLE public.email_templates DROP CONSTRAINT IF EXISTS email_templates_channel_check;
ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_channel_check CHECK (channel IN ('email', 'text'));
COMMENT ON COLUMN public.email_templates.channel IS '#4959 D14: email or text template; a text template keeps its words in body.';

--------------------------------------------------------------------------------
-- 8. The opt-out page's first segment "u" is reserved for staff-made site pages (#4636 rule).
--------------------------------------------------------------------------------
-- I-4636-NO-ADDRESS-COLLISION: this list equals mingla-marketing/lib/site-pages/reserved-paths.json,
-- which scripts/issue-4636-reserved-paths.mjs builds from the coded routes (20281208004636's body, list regenerated).
CREATE OR REPLACE FUNCTION public.site_reserved_segments() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $reserved$ SELECT ARRAY(SELECT jsonb_array_elements_text($json${"segments":["_next","about","admin","api","apple-icon","apply","assets","auth","blog","board","brand","business","c","careers","careers-not-found","chat","cities","claim","creator-agreement","creators","delete-account","download","edit","event-preview","explorer","favicon","feed","fonts","going-out","help","home","home-page-cards","host","icon","index","indexnow-key.txt","intent-preview","internal","invite","links","local-agreement","locals","login","logout","m","manifest","marketing","new","og","opengraph-image","orders","organiser-terms","organisers","p","page","pages","preview","privacy-policy","product-proof","r","robots","rss","s","schedule","search","share","signature","signature.html","site-manifest","site-manifest.json","site-preview","sitemap","sms-terms","static","support","terms-of-service","tools","trip-preview","twitter-image","u","unsubscribe","venue-preview","well-known"]}$json$::jsonb->'segments')) $reserved$;
COMMENT ON FUNCTION public.site_reserved_segments() IS '#4636: first address segments the site already answers (copy of mingla-marketing/lib/site-pages/reserved-paths.json; I-4636-NO-ADDRESS-COLLISION). #4959 adds u (the text opt-out page).';
REVOKE ALL ON FUNCTION public.site_reserved_segments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.site_reserved_segments() TO authenticated, service_role;

COMMIT;
