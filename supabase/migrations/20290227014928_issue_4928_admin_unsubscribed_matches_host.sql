-- #4928 polish: Admin's "Unsubscribed" uses the host page's rule.
--
-- Before: Admin › Payments › Checkout recovery counted a person as unsubscribed only when their
-- email was on marketing_unsubscribes (unfinished_checkout_email_unsubscribed). The host's
-- Unfinished page (unfinished_checkout_host_row's 'unsubscribed' status and the Message quote's
-- k) counts someone who left a contact but whom no method reaches any more: every contact
-- unsubscribed, replied STOP or otherwise suppressed (unfinished_checkout_reach is empty). For one
-- event Admin showed 1 and the host page 2: the second person had replied STOP to SMS.
--
-- After: one owner of the rule, public.unfinished_checkout_unsubscribed(p_id) = left an email or
-- phone AND unfinished_checkout_reach(p_id) is empty. The host row, the Message quote and Admin's
-- stats all call it, so they cannot drift. The host page's results do not change (the same
-- expression, moved into the helper). Admin's per-event rows carry no unsubscribed figure, and
-- Admin's people list already uses the host row, so only the stats card changes.
--
-- Same signatures, SECURITY DEFINER and search_path; CREATE OR REPLACE keeps the existing grants.
-- unfinished_checkout_email_unsubscribed stays (unused by these functions now; dropping it is not
-- needed for this fix).
--
-- Rollback: re-run the three CREATE OR REPLACE FUNCTION blocks for unfinished_checkout_host_row,
-- biz_marketing_unfinished_quote_v1 and admin_unfinished_checkouts_summary from
-- 20290201004928_issue_4928_unfinished_checkouts.sql, then
-- DROP FUNCTION public.unfinished_checkout_unsubscribed(uuid).

BEGIN;

SET LOCAL lock_timeout = '10s';

-- Left a contact (email or phone) but no method reaches them any more: every contact is
-- unsubscribed, STOP or suppressed. The one rule for 'unsubscribed' on the host page, the
-- Message quote and Admin. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_unsubscribed(p_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT COALESCE((
    SELECT (u.email IS NOT NULL OR u.phone_e164 IS NOT NULL)
           AND cardinality(public.unfinished_checkout_reach(u.id)) = 0
      FROM public.unfinished_checkouts u WHERE u.id = p_id), false)
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_unsubscribed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_unsubscribed(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_row(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
  v_unsub boolean;
  v_email_unsub boolean;
  v_reach text[];
  v_sent_any boolean;
BEGIN
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Best method first (D11): push, email, SMS. Method names only, never the contact itself.
  v_reach := public.unfinished_checkout_reach(u.id);
  v_unsub := public.unfinished_checkout_unsubscribed(u.id);
  -- The timeline's "Unsubscribed" line: when they unsubscribed from email.
  v_email_unsub := u.email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.marketing_unsubscribes mu
     WHERE lower(mu.contact_email) = u.email AND mu.channel IN ('email','all')
       AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = u.brand_id)
            OR (mu.scope = 'account' AND mu.account_id IN (
                  SELECT b.account_id FROM public.brands b WHERE b.id = u.brand_id))));
  v_sent_any := EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
                         WHERE m.unfinished_id = u.id AND m.state = 'sent');
  RETURN jsonb_build_object(
    'id', u.id,
    'name', NULLIF(btrim(COALESCE(u.name, '')), ''),
    'cartLines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'label', COALESCE(tt.name, 'Ticket'),
               'qty', GREATEST(COALESCE((x.elem->>'qty')::int, 1), 1)) ORDER BY x.ord)
        FROM jsonb_array_elements(COALESCE(u.cart->'lines', '[]'::jsonb)) WITH ORDINALITY AS x(elem, ord)
        LEFT JOIN public.ticket_types tt
          ON tt.event_id = u.event_id AND tt.id::text = x.elem->>'ticket_type_id'), '[]'::jsonb),
    'totalMinor', u.cart_total_minor,
    'currency', u.currency,
    'step', u.step,
    'leftAt', u.last_activity_at,
    'status', CASE WHEN v_unsub THEN 'unsubscribed'
                   WHEN NOT u.reminders_on THEN 'stopped'
                   WHEN v_sent_any THEN 'reminded'
                   ELSE 'waiting' END,
    'reachableBy', to_jsonb(v_reach),
    'nextReminder', (SELECT jsonb_build_object('kind', m.kind, 'dueAt', m.due_at)
                       FROM public.unfinished_checkout_messages m
                      WHERE m.unfinished_id = u.id AND m.state = 'scheduled'
                        AND m.kind IN ('reminder_1','reminder_2')
                      ORDER BY m.due_at LIMIT 1),
    'lastReminder', (SELECT jsonb_build_object('kind', m.kind, 'sentAt', m.sent_at)
                       FROM public.unfinished_checkout_messages m
                      WHERE m.unfinished_id = u.id AND m.state = 'sent'
                        AND m.kind IN ('reminder_1','reminder_2')
                      ORDER BY m.sent_at DESC LIMIT 1),
    'timeline', (
      SELECT COALESCE(jsonb_agg(t.item ORDER BY t.ts, t.ord), '[]'::jsonb) FROM (
        SELECT u.created_at AS ts, 1 AS ord,
               jsonb_build_object('at', u.created_at, 'kind', 'started') AS item
        UNION ALL
        SELECT u.last_activity_at, 2,
               jsonb_build_object('at', u.last_activity_at, 'kind', 'left', 'step', u.step)
        UNION ALL
        SELECT COALESCE(m.sent_at, m.due_at), 3,
               jsonb_build_object('at', COALESCE(m.sent_at, m.due_at),
                 'kind', CASE m.kind WHEN 'host_message' THEN 'messaged'
                                     WHEN 'reminder_1' THEN 'reminder_1' ELSE 'reminder_2' END,
                 'state', CASE WHEN m.state = 'sent' THEN 'sent' ELSE 'due' END)
          FROM public.unfinished_checkout_messages m
         WHERE m.unfinished_id = u.id
           AND (m.state = 'sent' OR (m.state = 'scheduled' AND m.kind <> 'host_message'))
           AND COALESCE(m.sent_at, m.due_at) IS NOT NULL
        UNION ALL
        SELECT u.reminders_stopped_at, 4,
               jsonb_build_object('at', u.reminders_stopped_at, 'kind', 'reminders_stopped')
         WHERE u.reminders_stopped_at IS NOT NULL
        UNION ALL
        SELECT y.ts, 5, jsonb_build_object('at', y.ts, 'kind', 'unsubscribed')
          FROM (SELECT min(mu.unsubscribed_at) AS ts FROM public.marketing_unsubscribes mu
                 WHERE v_email_unsub AND lower(mu.contact_email) = u.email
                   AND mu.channel IN ('email','all')) y
         WHERE y.ts IS NOT NULL
      ) t));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.biz_marketing_unfinished_quote_v1(
  p_event_id uuid, p_unfinished_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_flag boolean;
  v_waiting integer := 0;
  v_recent integer := 0;
  v_push integer := 0;
  v_email integer := 0;
  v_sms integer := 0;
  v_unsub integer := 0;
  v_none integer := 0;
  v_name text;
  v_reach_by jsonb := '{}'::jsonb;
BEGIN
  PERFORM public.unfinished_checkout_host_brand(p_event_id, 'marketing_manager');
  IF p_unfinished_ids IS NOT NULL AND cardinality(p_unfinished_ids) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  v_flag := COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false);
  IF v_flag THEN
    -- Everyone waiting falls in exactly one bucket: unsubscribed or nothing to reach them by
    -- (whatever the window), else messaged inside the window, else their best method.
    WITH b AS MATERIALIZED (
      SELECT public.unfinished_checkout_reach(u.id) AS r,
             public.unfinished_checkout_recently_messaged(u.id) AS recent,
             public.unfinished_checkout_unsubscribed(u.id) AS unsub
        FROM public.unfinished_checkout_waiting_pool(p_event_id, p_unfinished_ids) AS p(id)
        JOIN public.unfinished_checkouts u ON u.id = p.id),
    k AS (
      SELECT array_to_string(b.r, '+') AS combo, count(*) AS n
        FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent GROUP BY 1)
    SELECT (SELECT count(*) FROM b),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND b.recent),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'push'),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'email'),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'sms'),
           (SELECT count(*) FROM b WHERE b.unsub),
           (SELECT count(*) FROM b WHERE cardinality(b.r) = 0 AND NOT b.unsub),
           (SELECT COALESCE(jsonb_object_agg(k.combo, k.n), '{}'::jsonb) FROM k)
      INTO v_waiting, v_recent, v_push, v_email, v_sms, v_unsub, v_none, v_reach_by;
    IF p_unfinished_ids IS NOT NULL AND cardinality(p_unfinished_ids) = 1 THEN
      SELECT NULLIF(btrim(COALESCE(u.name, '')), '') INTO v_name
        FROM public.unfinished_checkouts u
       WHERE u.id = p_unfinished_ids[1] AND u.event_id = p_event_id AND u.status = 'unfinished' AND NOT u.is_test;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'flagOn', v_flag,
    'eventTitle', (SELECT ev.title FROM public.events ev WHERE ev.id = p_event_id),
    'waiting', v_waiting, 'recentlyMessaged', v_recent,
    'byPush', v_push, 'byEmail', v_email, 'bySms', v_sms,
    'reachable', v_push + v_email + v_sms,
    'unsubscribed', v_unsub, 'leftOut', v_unsub + v_none,
    'personName', v_name, 'reachBy', v_reach_by);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_unfinished_checkouts_summary(
  p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL,
  p_brand_id uuid DEFAULT NULL, p_country text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_to timestamptz := COALESCE(p_to, now());
  v_from timestamptz := COALESCE(p_from, COALESCE(p_to, now()) - interval '7 days');
  v_country text := NULLIF(upper(btrim(COALESCE(p_country, ''))), '');
  v_stats jsonb;
  v_rows jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_to <= v_from OR v_to - v_from > interval '366 days'
     OR (v_country IS NOT NULL AND v_country !~ '^[A-Z]{2}$') THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT u.id, u.event_id, u.brand_id, u.status, u.recovered, u.recovered_minor,
           upper(u.currency::text) AS currency, u.traffic,
           (u.email IS NOT NULL OR EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
                                            WHERE m.unfinished_id = u.id AND m.kind IN ('reminder_1','reminder_2'))) AS has_email,
           public.unfinished_checkout_unsubscribed(u.id) AS unsubscribed
      FROM public.unfinished_checkouts u
      JOIN public.brands b ON b.id = u.brand_id
     WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test
       AND u.unfinished_at >= v_from AND u.unfinished_at <= v_to
       AND (p_brand_id IS NULL OR u.brand_id = p_brand_id)
       AND (v_country IS NULL OR upper(b.payment_country) = v_country)
  ), stats AS (
    SELECT jsonb_build_object(
             'leftCheckout', count(*),
             'couldBeEmailed', count(*) FILTER (WHERE s.has_email),
             'boughtAfterReminder', count(*) FILTER (WHERE s.recovered),
             'paidLater', count(*) FILTER (WHERE s.status = 'paid'),
             'unsubscribed', count(*) FILTER (WHERE s.unsubscribed),
             'recovered', COALESCE((SELECT jsonb_agg(jsonb_build_object('currency', z.currency, 'minor', z.minor) ORDER BY z.currency)
                                      FROM (SELECT s2.currency, sum(s2.recovered_minor)::bigint AS minor FROM s s2
                                             WHERE s2.recovered GROUP BY s2.currency) z), '[]'::jsonb)) AS v
      FROM s
  ), per_event AS (
    SELECT count(*) AS left_n, ev.title,
           jsonb_build_object(
             'eventId', s.event_id, 'eventTitle', ev.title, 'brandId', s.brand_id, 'brandName', b.name,
             'country', upper(b.payment_country),
             'leftCheckout', count(*),
             'hasEmail', count(*) FILTER (WHERE s.has_email),
             'paidLater', count(*) FILTER (WHERE s.status = 'paid'),
             'boughtAfterReminder', count(*) FILTER (WHERE s.recovered),
             'recoveredMinor', COALESCE(sum(s.recovered_minor) FILTER (WHERE s.recovered), 0),
             'currency', COALESCE(max(s.currency), upper(ev.currency::text)),
             'traffic', CASE WHEN bool_or(s.traffic = 'mingla_ad') THEN 'mingla_ad'
                             WHEN bool_or(s.traffic = 'host_ad') THEN 'host_ad' ELSE 'none' END,
             'trafficCounts', jsonb_build_object(
               'minglaAd', count(*) FILTER (WHERE s.traffic = 'mingla_ad'),
               'hostAd', count(*) FILTER (WHERE s.traffic = 'host_ad'),
               'none', count(*) FILTER (WHERE s.traffic = 'none'))) AS row
      FROM s
      JOIN public.events ev ON ev.id = s.event_id
      JOIN public.brands b ON b.id = s.brand_id
     GROUP BY s.event_id, ev.title, ev.currency, s.brand_id, b.name, b.payment_country
  )
  SELECT (SELECT v FROM stats),
         COALESCE((SELECT jsonb_agg(p.row ORDER BY p.left_n DESC, p.title) FROM (SELECT * FROM per_event ORDER BY left_n DESC, title LIMIT 500) p), '[]'::jsonb)
    INTO v_stats, v_rows;

  RETURN jsonb_build_object(
    'from', v_from, 'to', v_to,
    'flagOn', COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false),
    'stats', v_stats,
    'rows', v_rows,
    -- Filter choices: every host and country that has had an unfinished checkout (kept 90 days).
    'brands', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name) ORDER BY z.name)
                          FROM (SELECT DISTINCT b.id, b.name FROM public.unfinished_checkouts u
                                  JOIN public.brands b ON b.id = u.brand_id
                                 WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test) z), '[]'::jsonb),
    'countries', COALESCE((SELECT jsonb_agg(z.c ORDER BY z.c)
                             FROM (SELECT DISTINCT upper(b.payment_country) AS c FROM public.unfinished_checkouts u
                                     JOIN public.brands b ON b.id = u.brand_id
                                    WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test
                                      AND b.payment_country ~* '^[a-z]{2}$') z), '[]'::jsonb));
END;
$fn$;

COMMIT;
