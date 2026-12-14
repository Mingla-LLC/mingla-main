-- #4892 — "Didn't get it": who a Blast did not reach, by name, with one reason.
--
-- One read for the campaign report (SMS, email and push tabs). It returns one
-- row per recipient the method did not reach and NEVER a phone, an email, a
-- user id or a digest.
--
-- Who is named (the #4273 rule, same test as
-- issue_4273_host_may_read_message_contact):
--   known   — the sealed target is the brand's own: a Book person
--             (brand_person_id) or a ticket buyer (buyer_contact_key). The row
--             carries the name the host already sees and the reason code.
--   wider   — anyone else (a follower or a friend of one). No name and NO
--             reason (I-4273-SKIPPED-LINE-GIVES-NO-REASON): a reason could
--             reveal a contact the host only knows as a follower.
--   unlinked — a campaign sent before sealed targets existed (no execution):
--             the reason only, no name; the screen keeps counts for these.
--
-- SMS and email match the sealed target by digest, exactly as the #4273 read
-- does: sha256(phone) or sha256(lower(btrim(email))). Push matches on the push
-- row's own reason: only a 'book' push is the brand's own person.
--
-- Not delivered = message status failed or bounced (unsubscribed and
-- complained mean it arrived), push status failed or skipped, and a sealed
-- SMS target the quote could not price (sms_unpriced_country), which never
-- gets a message row.

BEGIN;

CREATE OR REPLACE FUNCTION public.biz_campaign_not_delivered_v1(p_campaign_id uuid)
RETURNS TABLE(
  display_name text,
  channel text,
  status text,
  reason_code text,
  recipient_kind text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
#variable_conflict use_column
DECLARE
  v_campaign public.marketing_campaigns%ROWTYPE;
  v_execution uuid;
BEGIN
  SELECT * INTO v_campaign FROM public.marketing_campaigns c WHERE c.id = p_campaign_id;
  IF v_campaign.id IS NULL
     OR NOT (v_campaign.account_id = auth.uid()
             OR public.mkt_brand_min_rank(v_campaign.brand_id, 'brand_member')) THEN
    RAISE EXCEPTION 'campaign_not_found' USING ERRCODE = '42501';
  END IF;

  SELECT e.id INTO v_execution
    FROM public.marketing_book_send_executions e
   WHERE e.campaign_id = p_campaign_id;

  RETURN QUERY
  WITH sent_rows AS (
    SELECT m.channel AS m_channel, m.status AS m_status, m.failure_reason,
      CASE WHEN m.channel = 'sms'
        THEN encode(extensions.digest(convert_to(COALESCE(m.recipient_phone, ''), 'UTF8'), 'sha256'), 'hex')
        ELSE encode(extensions.digest(convert_to(lower(btrim(COALESCE(m.recipient_email, ''))), 'UTF8'), 'sha256'), 'hex')
      END AS digest
    FROM public.marketing_messages m
    WHERE m.campaign_id = p_campaign_id
  ), missed AS (
    SELECT x.m_channel, x.m_status, x.failure_reason, x.digest
      FROM sent_rows x
     WHERE x.m_status IN ('failed', 'bounced')
    UNION ALL
    -- #4892 review: a recipient the quote sealed as unpriced (Mingla can't
    -- text their country) never gets a message row, so it is read from the
    -- sealed target. Skipped when the send already wrote a row for it.
    SELECT t.channel, 'skipped', 'sms_unpriced_country', t.contact_value_digest
      FROM public.marketing_book_send_targets t
     WHERE v_execution IS NOT NULL
       AND t.execution_id = v_execution
       AND t.reason = 'sms_unpriced_country'
       AND t.contact_value_digest IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM sent_rows y WHERE y.digest = t.contact_value_digest)
  ), message_rows AS (
    SELECT
      CASE
        WHEN v_execution IS NULL THEN 'unlinked'
        WHEN tg.brand_person_id IS NOT NULL OR tg.buyer_contact_key IS NOT NULL THEN 'known'
        ELSE 'wider'
      END AS kind,
      x.m_channel, x.m_status,
      COALESCE(x.failure_reason, CASE WHEN x.m_status = 'bounced' THEN 'bounced' END) AS code,
      CASE
        WHEN tg.brand_person_id IS NOT NULL THEN (
          SELECT NULLIF(btrim(p.display_name), '') FROM public.brand_people p
           WHERE p.id = tg.brand_person_id)
        WHEN tg.buyer_contact_key IS NOT NULL THEN (
          SELECT NULLIF(btrim(o.buyer_name), '')
            FROM public.orders o JOIN public.events ev ON ev.id = o.event_id
           WHERE ev.brand_id = v_campaign.brand_id
             AND o.payment_status IN ('paid', 'partial_refund')
             AND btrim(COALESCE(o.buyer_email, '')) <> ''
             AND encode(extensions.digest(convert_to(lower(btrim(o.buyer_email)), 'UTF8'), 'sha256'), 'hex')
                 = tg.buyer_contact_key
           ORDER BY o.created_at DESC, o.id
           LIMIT 1)
      END AS name
    FROM missed x
    LEFT JOIN LATERAL (
      SELECT t.brand_person_id, t.buyer_contact_key
        FROM public.marketing_book_send_targets t
       WHERE v_execution IS NOT NULL
         AND t.execution_id = v_execution
         AND t.contact_value_digest = x.digest
         AND (t.brand_person_id IS NOT NULL OR t.buyer_contact_key IS NOT NULL)
       ORDER BY (t.brand_person_id IS NULL), t.id
       LIMIT 1
    ) tg ON true
  ), push_rows AS (
    SELECT
      CASE WHEN pm.reason = 'book' THEN 'known' ELSE 'wider' END AS kind,
      'push'::text AS m_channel, pm.status AS m_status,
      pm.failure_reason AS code,
      CASE WHEN pm.reason = 'book' THEN (
        SELECT NULLIF(btrim(p.display_name), '') FROM public.brand_people p
         WHERE p.brand_id = v_campaign.brand_id
           AND p.linked_user_id = pm.user_id
           AND p.record_status = 'active'
         LIMIT 1)
      END AS name
    FROM public.marketing_push_messages pm
    WHERE pm.campaign_id = p_campaign_id
      AND pm.status IN ('failed', 'skipped')
  ), all_rows AS (
    SELECT * FROM message_rows
    UNION ALL
    SELECT * FROM push_rows
  )
  SELECT
    CASE WHEN r.kind = 'known' THEN r.name END,
    r.m_channel,
    r.m_status,
    CASE WHEN r.kind = 'wider' THEN NULL ELSE r.code END,
    r.kind
  FROM all_rows r
  ORDER BY
    CASE r.kind WHEN 'known' THEN 0 WHEN 'unlinked' THEN 1 ELSE 2 END,
    lower(COALESCE(r.name, '')),
    r.m_channel
  LIMIT 500;
END;
$fn$;

REVOKE ALL ON FUNCTION public.biz_campaign_not_delivered_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_campaign_not_delivered_v1(uuid) TO authenticated;

COMMENT ON FUNCTION public.biz_campaign_not_delivered_v1(uuid) IS
  '#4892: the campaign report''s "Didn''t get it" list. One row per recipient not reached: a name and reason only for the brand''s own people (Book or ticket buyer), nothing for followers; never a phone, email or id. Owner or brand member only.';

COMMIT;
