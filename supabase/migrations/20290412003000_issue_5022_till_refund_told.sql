-- #5022: who hears that a Till card refund did not go through.
--
-- One failure (one 'failed' row in venue_till_refund_moves) tells the venue's
-- people once each, and the guest by email or text when Mingla has either.
-- It happens where the failure is written down, so every path tells them.
-- The guest's message is written as held (retry_wait, 'infinity'). A
-- notify-outbox-drain that knows its words lets it go before it claims; an
-- older one never sees it.

INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode, active)
VALUES ('buyer_till_refund_failed', 'Purchases', true, 'high', ARRAY['sms', 'email'], 'reach_once', true)
ON CONFLICT (key) DO UPDATE SET section = EXCLUDED.section, is_transactional = EXCLUDED.is_transactional,
  urgency = EXCLUDED.urgency, default_channels = EXCLUDED.default_channels, reach_mode = EXCLUDED.reach_mode, active = true;

-- The same words as supabase/functions/_shared/push/alerts/host.ts.
UPDATE public.push_alerts SET originals = originals || '[{"body":"{check and venue}: the guest still needs {amount} back.","label":"At the Till","title":"A refund didn’t go through","details":[{"name":"check and venue","sample":"Table 3 at Harmattan Kitchen"},{"name":"amount","sample":"₦25,000"}],"outcome":"till_failed"}]'::jsonb
WHERE id = 'business.refund_stuck' AND NOT originals @> '[{"outcome":"till_failed"}]';

CREATE INDEX notification_outbox_5022_held_idx ON public.notification_outbox (category_key) WHERE next_attempt_at = 'infinity';

-- An amount with its cents always shown, as the Till shows it.
CREATE FUNCTION public.issue_5022_exact_money(p_minor bigint, p_currency text) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path TO '' AS $function$
  SELECT w || CASE WHEN w = public.issue_4430_money_words(p_minor, p_currency) AND p_minor % 100 = 0 THEN '.00' ELSE '' END
  FROM (SELECT public.host_moment_money_v1(p_minor, p_currency) AS w) x
$function$;

-- Whoever may refund at the venue, whoever made the refund, and the owner,
-- admins and finance manager. Never the Till device itself.
CREATE FUNCTION public.issue_5022_till_refund_people(p_refund_id uuid) RETURNS SETOF uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT DISTINCT m.user_id
  FROM public.venue_till_refunds r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  JOIN public.brand_team_members m ON m.brand_id = s.brand_id
  WHERE r.id = p_refund_id AND m.user_id IS NOT NULL AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
    AND m.granted_via IS DISTINCT FROM 'mingla_admin'
    AND (public.issue_4490_can_manage_money(s.venue_id, m.user_id)
      OR (m.user_id = r.by_user_id AND public.issue_4490_can_sell(s.venue_id, m.user_id)))
    AND NOT public.issue_4490_is_till_device(s.venue_id, m.user_id)
$function$;

-- Still true at the moment a message leaves: the guest has not been paid since.
CREATE FUNCTION public.issue_5022_till_refund_notice_due(p_move_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.venue_till_refund_moves m JOIN public.venue_till_refunds r ON r.id = m.refund_id
    WHERE m.id = p_move_id AND m.kind = 'failed' AND public.issue_5022_till_refund_status(r.source_refund_id) = 'failed')
$function$;

-- One failure, one alert for each of them: p_key names the failure.
CREATE FUNCTION public.issue_5022_till_refund_tell_team(p_refund_id uuid, p_key text, p_minor bigint, p_at timestamptz) RETURNS void
 LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT public.host_moment_say_v1('refund_stuck', s.brand_id, u, 'till:' || p_key, 'till_failed',
    jsonb_build_object('check and venue', concat_ws(' at ', NULLIF(btrim(COALESCE(s.check_label, (SELECT q.label FROM public.qr_spots q WHERE q.id = s.qr_spot_id), '')), ''),
      COALESCE(NULLIF(btrim(l.name), ''), 'the venue')), 'amount', public.issue_5022_exact_money(p_minor, s.currency)),
    'mingla-business://venue/' || s.venue_id || '/till/' || s.id, jsonb_build_object('venueId', s.venue_id, 'saleId', s.id), p_at)
  FROM public.venue_till_refunds r JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id JOIN public.venue_listings l ON l.id = s.venue_id
  CROSS JOIN LATERAL public.issue_5022_till_refund_people(r.id) u
  WHERE r.id = p_refund_id
$function$;

CREATE FUNCTION public.issue_5022_till_refund_tell() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v record;
  v_payload jsonb;
BEGIN
  SELECT s.brand_id, s.venue_id, r.source_refund_id, p.id AS payment_id,
    COALESCE(NULLIF(btrim(l.name), ''), 'the venue') AS venue,
    public.issue_5022_exact_money(NEW.amount_minor + NEW.tip_minor, s.currency) AS money,
    COALESCE(p.receipt_email, NULLIF(btrim(o.buyer_email), '')) AS email,
    COALESCE(p.receipt_phone_e164, NULLIF(btrim(o.buyer_phone_e164), '')) AS phone
  INTO STRICT v
  FROM public.venue_till_refunds r
  JOIN public.venue_till_payments p ON p.id = r.payment_id
  JOIN public.venue_till_sales s ON s.id = p.sale_id
  JOIN public.venue_listings l ON l.id = s.venue_id
  LEFT JOIN public.venue_orders o ON o.id = p.carrier_order_id
  WHERE r.id = NEW.refund_id;

  -- A message that cannot be written never undoes the record of the failure:
  -- the check, the Till's list and Admin still show it.
  BEGIN
    PERFORM public.issue_5022_till_refund_tell_team(NEW.refund_id, NEW.id::text, NEW.amount_minor + NEW.tip_minor, NEW.created_at);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 team not told about refund %: %', NEW.refund_id, SQLERRM;
  END;

  -- The guest hears once, and again only if a later try had told them the
  -- money was coming.
  BEGIN
    IF (v.email IS NULL AND v.phone IS NULL) OR EXISTS (
      SELECT 1 FROM public.venue_till_refund_moves told
      WHERE told.refund_id = NEW.refund_id AND told.guest_told_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.venue_till_refund_moves m
          WHERE m.refund_id = NEW.refund_id AND m.seq > told.seq AND m.kind = 'paid_late')
        AND NOT EXISTS (SELECT 1 FROM public.source_refund_events e JOIN public.source_refund_attempts t ON t.id = e.attempt_id
          WHERE e.refund_id = v.source_refund_id AND e.leg_type = 'buyer_refund' AND t.attempt_no > told.attempt_no
            AND e.to_state IN ('provider_pending', 'processed'))) THEN
      RETURN NULL;
    END IF;
    v_payload := jsonb_build_object('till_payment_id', v.payment_id, 'till_refund_move_id', NEW.id, 'venue_id', v.venue_id,
      'venue_name', v.venue, 'amount', v.money);
    INSERT INTO public.notification_outbox (category_key, user_id, contact, brand_id, payload, idempotency_key, country_code, status, next_attempt_at)
    SELECT 'buyer_till_refund_failed', NULL, c.contact, v.brand_id, v_payload || jsonb_build_object('channel_hint', c.channel),
      'buyer_till_refund_failed:' || NEW.id || ':' || c.channel,
      CASE WHEN c.channel = 'sms' THEN public.mingla_e164_country(c.contact) END, 'retry_wait', 'infinity'
    FROM (VALUES ('email', v.email), ('sms', v.phone)) c (channel, contact)
    WHERE c.contact IS NOT NULL
    ON CONFLICT (idempotency_key) DO NOTHING;
    UPDATE public.venue_till_refund_moves SET guest_told_at = clock_timestamp() WHERE id = NEW.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_5022 guest not told about refund %: %', NEW.refund_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER issue_5022_till_refund_tell AFTER INSERT ON public.venue_till_refund_moves
  FOR EACH ROW WHEN (NEW.kind = 'failed') EXECUTE FUNCTION public.issue_5022_till_refund_tell();

REVOKE ALL ON FUNCTION public.issue_5022_exact_money(bigint, text), public.issue_5022_till_refund_people(uuid),
  public.issue_5022_till_refund_notice_due(uuid), public.issue_5022_till_refund_tell(), public.issue_5022_till_refund_tell_team(uuid, text, bigint, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_5022_till_refund_notice_due(uuid) TO service_role;
