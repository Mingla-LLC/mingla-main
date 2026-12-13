-- #4764 contacts track, server S3/S4 + C3 + "Text everyone in one go".
--
--   C3  brand_invite_text_limits        invite texts get their OWN monthly
--       per-brand limit, separate from Blast's brand_messaging_limits (100).
--       One defaults row (brand_id IS NULL) plus optional per-brand rows. A DB
--       setting, never a secret or env var. Default seeded: 250 a month
--       ([DEFAULT] Seth confirms the number on #4764).
--   S4  trg_issue_4764_invite_text_limit BEFORE INSERT on
--       brand_offering_invite_delivery_attempts (channel 'sms'): the one place
--       every invite text is created (wizard publish outbox AND the host's
--       "invite more people" send group), so both count and both are capped.
--       Over the limit the whole send is refused with
--       invite_text_monthly_limit_exceeded (never a silent partial send); the
--       app reads biz_offering_invite_text_allowance_v1 first and offers Email,
--       Push or Text from my phone for the rest.
--   UI  biz_offering_invite_text_allowance_v1  texts left this month.
--   UI  biz_offering_invite_send_progress_v1   pollable progress of one send
--       (the send group keyed by the client request id): "Sent 120 of 248".
--
-- Opt-outs (STOP), DND, switched-off countries: unchanged. They are decided by
-- biz_brand_person_authorized_contact and the SMS adapter before an attempt is
-- queued or sent; suppressed attempts never count toward the limit.
--
-- Invariant I-4764-INVITE-TEXT-LIMIT (declared in
-- __tests__/issue_4764_invite_text_limit_and_progress.pg17.test.sql): the
-- non-suppressed invite SMS attempts a brand creates in a UTC month never
-- exceed its effective invite_sms_monthly.

CREATE TABLE IF NOT EXISTS public.brand_invite_text_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  invite_sms_monthly integer NOT NULL CHECK (invite_sms_monthly BETWEEN 0 AND 1000000),
  reason text NULL,
  set_by uuid NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_invite_text_limits_brand_uniq
  ON public.brand_invite_text_limits (brand_id) WHERE brand_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS brand_invite_text_limits_default_uniq
  ON public.brand_invite_text_limits ((brand_id IS NULL)) WHERE brand_id IS NULL;
ALTER TABLE public.brand_invite_text_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brand_invite_text_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.brand_invite_text_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.brand_invite_text_limits TO service_role;
COMMENT ON TABLE public.brand_invite_text_limits IS
  '#4764 C3: monthly invite-text limit per brand (brand_id NULL = default). '
  'Separate from brand_messaging_limits (Blast). Service role only; no client policy.';

INSERT INTO public.brand_invite_text_limits (brand_id, invite_sms_monthly, reason)
SELECT NULL, 250, '[DEFAULT] #4764 C3 - Seth confirms the number'
WHERE NOT EXISTS (SELECT 1 FROM public.brand_invite_text_limits WHERE brand_id IS NULL);

CREATE OR REPLACE FUNCTION private.issue_4764_invite_text_usage(p_brand_id uuid)
RETURNS TABLE(cap integer, used integer, month_start timestamptz, limit_source text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH lim AS (
    SELECT l.invite_sms_monthly, CASE WHEN l.brand_id IS NULL THEN 'default' ELSE 'brand' END AS src
      FROM public.brand_invite_text_limits l
     WHERE l.brand_id = p_brand_id OR l.brand_id IS NULL
     ORDER BY (l.brand_id IS NULL), l.set_at DESC
     LIMIT 1
  ), m AS (
    SELECT date_trunc('month', timezone('utc', now())) AT TIME ZONE 'utc' AS start
  )
  SELECT COALESCE((SELECT invite_sms_monthly FROM lim), 0),
         (SELECT count(*)::integer
            FROM public.brand_offering_invite_delivery_attempts a
            JOIN public.brand_offering_invites i ON i.id = a.invite_id
           WHERE i.brand_id = p_brand_id
             AND a.channel = 'sms'
             AND a.status <> 'suppressed'
             AND a.created_at >= (SELECT start FROM m)),
         (SELECT start FROM m),
         COALESCE((SELECT src FROM lim), 'none');
$function$;
REVOKE ALL ON FUNCTION private.issue_4764_invite_text_usage(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.issue_4764_invite_text_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_brand uuid; v_origin text; v_cap integer; v_used integer;
BEGIN
  IF NEW.channel <> 'sms' OR NEW.status = 'suppressed' THEN RETURN NEW; END IF;
  SELECT brand_id, origin INTO v_brand, v_origin FROM public.brand_offering_invites WHERE id = NEW.invite_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_text_cap:' || v_brand::text, 4764));
  SELECT u.cap, u.used INTO v_cap, v_used FROM private.issue_4764_invite_text_usage(v_brand) u;
  IF v_used + 1 > v_cap AND v_origin = 'wizard' THEN
    -- A creator's Invite step splits instead of refusing: texts go out up to
    -- the limit and the rest are reached by the plan's email / push (the app
    -- adds both when the selection is over the limit). The over-limit text is
    -- kept as a suppressed attempt so the guest list shows why.
    NEW.status := 'suppressed';
    NEW.is_retryable := false;
    NEW.safe_reason_code := 'invite_text_limit';
    NEW.next_attempt_at := NULL;
    RETURN NEW;
  END IF;
  IF v_used + 1 > v_cap THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'invite_text_monthly_limit_exceeded',
      DETAIL = jsonb_build_object('cap', v_cap, 'used', v_used)::text;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_issue_4764_invite_text_limit ON public.brand_offering_invite_delivery_attempts;
CREATE TRIGGER trg_issue_4764_invite_text_limit
  BEFORE INSERT ON public.brand_offering_invite_delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION private.issue_4764_invite_text_limit();

CREATE OR REPLACE FUNCTION public.biz_offering_invite_text_allowance_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_cap integer; v_used integer; v_start timestamptz; v_src text;
BEGIN
  IF v_actor IS NULL OR p_brand_id IS NULL
     OR public.biz_brand_effective_rank(p_brand_id, v_actor) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'invite_text_allowance_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT u.cap, u.used, u.month_start, u.limit_source INTO v_cap, v_used, v_start, v_src
    FROM private.issue_4764_invite_text_usage(p_brand_id) u;
  RETURN jsonb_build_object(
    'cap', v_cap,
    'used', v_used,
    'remaining', GREATEST(v_cap - v_used, 0),
    'resetsAt', v_start + interval '1 month',
    'limitSource', v_src);
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_offering_invite_text_allowance_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_offering_invite_text_allowance_v1(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.biz_offering_invite_send_progress_v1(
  p_event_id uuid,
  p_client_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_brand uuid; v_group public.marketing_send_groups%ROWTYPE; v_counts jsonb;
BEGIN
  SELECT brand_id INTO v_brand FROM public.events WHERE id = p_event_id;
  IF v_actor IS NULL OR v_brand IS NULL
     OR public.biz_brand_effective_rank(v_brand, v_actor) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'invite_send_progress_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_group FROM public.marketing_send_groups g
   WHERE g.event_id = p_event_id AND g.brand_id = v_brand AND g.client_request_id = p_client_request_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  SELECT jsonb_object_agg(channel, counts) INTO v_counts FROM (
    SELECT a.channel, jsonb_build_object(
      'total', count(*),
      'queued', count(*) FILTER (WHERE a.status IN ('queued', 'sending')),
      'sent', count(*) FILTER (WHERE a.status IN ('sent', 'delivered')),
      'failed', count(*) FILTER (WHERE a.status = 'failed'),
      'skipped', count(*) FILTER (WHERE a.status = 'suppressed')) AS counts
      FROM public.brand_offering_invite_delivery_attempts a
     WHERE a.send_group_id = v_group.id
     GROUP BY a.channel) c;
  RETURN jsonb_build_object(
    'state', CASE
      WHEN EXISTS (SELECT 1 FROM public.brand_offering_invite_delivery_attempts a
                    WHERE a.send_group_id = v_group.id AND a.status IN ('queued', 'sending'))
        THEN 'sending'
      ELSE 'done' END,
    'groupStatus', v_group.status,
    'selectedCount', v_group.selected_count,
    'channels', COALESCE(v_counts, '{}'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_offering_invite_send_progress_v1(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_offering_invite_send_progress_v1(uuid, uuid) TO authenticated, service_role;
