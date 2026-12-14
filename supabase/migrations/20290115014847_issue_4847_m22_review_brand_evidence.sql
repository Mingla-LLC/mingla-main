-- #4847 M22 (P8): the Review queue counts a linked brand that is on sale as evidence.
--
-- Found in P8: a card whose old stage is Live, with its Mingla brand linked and on sale (an event
-- scheduled or live and listed), showed "no evidence" in Work › Review batch 1. crm_4847_review_counts
-- and crm_4847_review_evidence listed paid orders but not the brand itself, so the card sat in the
-- "No evidence" filter beside cards that really had nothing, and a page-at-a-time confirm could take it.
--
--   1. crm_4847_review_counts gains `brand`: 1 when the card's brand is linked, not deleted and on sale
--      (crm_brand_is_live, the exact test the Live stage's proof uses), else 0. So such a card is never
--      in "No evidence" and crm_review_confirm_bulk refuses it (has_evidence).
--   2. crm_4847_review_evidence lists it: kind `brand`, id `brand:<brand id>`, "Brand on sale", with the
--      brand's name and how many of its events are scheduled or live. The id is accepted by
--      crm_review_confirm as evidence on this card (it reads this list).
--   3. The suggestion is unchanged and already follows the stage proof rules: a brand on sale proves
--      Live; a paid order proves First sale (the first of the run that Selling shares).
--
-- Copied from 20290114184847_issue_4847_m18_review_queue.sql; only the `brand` key and the brand
-- evidence row are new.
--
-- Rollback: re-run the two CREATE FUNCTION bodies from 20290114184847 (as CREATE OR REPLACE).
--
-- MINGLA-INVARIANT: I-CRM-REVIEW-BRAND-IS-EVIDENCE | issue #4847 | a card whose linked brand is on sale or has
--   paid orders is never "no evidence" in the Review queue, and is suggested Live or First sale |
--   supabase/migrations/__tests__/issue_4847_review_brand_evidence.implementor.pg17.test.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.crm_4847_review_counts(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'email', (SELECT count(*) FROM public.crm_email_log e WHERE e.record_id = p_record),
    'call', (SELECT count(*) FROM public.crm_calls k WHERE k.record_id = p_record),
    'whatsapp', (SELECT count(*) FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id WHERE t.record_id = p_record),
    'note', (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind IN ('note','touch')
               AND a.call_id IS NULL AND COALESCE(a.message_ref, '') NOT LIKE 'wa:%' AND COALESCE(a.via, '') <> 'data_move'),
    'demo', (SELECT count(*) FROM public.crm_record_demos d WHERE d.record_id = p_record),
    'order', (SELECT CASE WHEN EXISTS (
                SELECT 1 FROM public.crm_records c JOIN public.events ev ON ev.brand_id = c.brand_id
                  JOIN public.orders o ON o.event_id = ev.id
                 WHERE c.id = p_record AND o.payment_status IN ('paid','partially_refunded')) THEN 1 ELSE 0 END),
    -- #4847 M22: the linked brand on sale (the Live proof).
    'brand', (SELECT CASE WHEN EXISTS (
                SELECT 1 FROM public.crm_records c JOIN public.brands b ON b.id = c.brand_id AND b.deleted_at IS NULL
                 WHERE c.id = p_record AND public.crm_brand_is_live(c.brand_id)) THEN 1 ELSE 0 END))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_counts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_counts(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.crm_4847_review_evidence(p_record uuid, p_limit integer DEFAULT 40) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH ev AS (
    SELECT 'email'::text AS kind, 'email:' || e.id AS id, COALESCE(e.sent_at, e.created_at) AS at,
           CASE e.direction WHEN 'inbound' THEN 'Email in' ELSE 'Email out' END
             || CASE WHEN e.source = 'gmail_sync' THEN ' (back-fill)' ELSE '' END AS title,
           left(COALESCE(e.subject, '(no subject)') || CASE WHEN e.snippet IS NOT NULL THEN ' · ' || e.snippet ELSE '' END, 240) AS detail
      FROM public.crm_email_log e WHERE e.record_id = p_record
    UNION ALL
    SELECT 'call', 'call:' || k.id, k.started_at,
           CASE k.provider WHEN 'whatsapp' THEN 'WhatsApp call' ELSE 'PressOne call' END
             || CASE WHEN k.answered AND k.duration_seconds IS NOT NULL THEN ' · ' || GREATEST(1, round(k.duration_seconds / 60.0))::integer || ' min'
                     WHEN NOT k.answered THEN ' · no answer' ELSE '' END,
           left(COALESCE('Summary: ' || (k.summary->>'summary'), CASE WHEN k.answered THEN 'Answered; no summary yet' ELSE 'Not answered' END), 240)
      FROM public.crm_calls k WHERE k.record_id = p_record
    UNION ALL
    SELECT 'whatsapp', 'whatsapp:' || m.id, m.occurred_at,
           CASE WHEN m.imported THEN 'WhatsApp export' ELSE 'WhatsApp' END || CASE m.direction WHEN 'inbound' THEN ' · in' ELSE ' · out' END,
           left(COALESCE(m.body, initcap(m.kind)), 240)
      FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id WHERE t.record_id = p_record
    UNION ALL
    SELECT 'note', 'activity:' || a.id, a.occurred_at,
           CASE WHEN a.kind = 'touch' THEN CASE a.direction WHEN 'inbound' THEN 'In: ' ELSE 'Out: ' END || public.crm_4847_channel_words(a.channel)
                     || CASE WHEN a.call_outcome IS NOT NULL THEN ' · ' || replace(a.call_outcome, '_', ' ') ELSE '' END
                ELSE 'Note' END,
           left(COALESCE(a.body, ''), 240)
      FROM public.crm_activity a
     WHERE a.record_id = p_record AND a.kind IN ('note','touch') AND a.call_id IS NULL AND COALESCE(a.message_ref, '') NOT LIKE 'wa:%' AND COALESCE(a.via, '') <> 'data_move'
    UNION ALL
    SELECT 'demo', 'demo:' || d.booking_id, k.call_at,
           'Demo ' || CASE WHEN k.status IN ('cancelled','declined') THEN k.status WHEN k.call_at <= now() THEN 'held' ELSE 'booked' END,
           COALESCE('Outcome: ' || replace(d.outcome, '_', ' '), 'Linked demo on the scheduler')
      FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id WHERE d.record_id = p_record
    UNION ALL
    SELECT 'order', 'orders:' || c.brand_id, max(o.created_at), count(*) || CASE WHEN count(*) = 1 THEN ' paid order' ELSE ' paid orders' END,
           'On ' || COALESCE(max(b.name), 'the linked brand')
      FROM public.crm_records c JOIN public.events evt ON evt.brand_id = c.brand_id JOIN public.orders o ON o.event_id = evt.id
      LEFT JOIN public.brands b ON b.id = c.brand_id
     WHERE c.id = p_record AND o.payment_status IN ('paid','partially_refunded')
     GROUP BY c.brand_id
    UNION ALL
    -- #4847 M22: the linked brand that is on sale (the Live proof, crm_brand_is_live) is evidence too.
    SELECT 'brand', 'brand:' || c.brand_id,
           COALESCE((SELECT max(evt.created_at) FROM public.events evt WHERE evt.brand_id = c.brand_id AND evt.deleted_at IS NULL), b.created_at),
           'Brand on sale',
           left(COALESCE(b.name, 'The linked brand') || ' is linked and has something on sale'
                || (SELECT ' · ' || count(*) || CASE WHEN count(*) = 1 THEN ' event' ELSE ' events' END || ' scheduled or live'
                      FROM public.events evt WHERE evt.brand_id = c.brand_id AND evt.deleted_at IS NULL
                       AND evt.status IN ('scheduled','live')), 240)
      FROM public.crm_records c JOIN public.brands b ON b.id = c.brand_id AND b.deleted_at IS NULL
     WHERE c.id = p_record AND public.crm_brand_is_live(c.brand_id)
  )
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', y.kind, 'id', y.id, 'at', y.at, 'title', y.title, 'detail', y.detail)
                                    ORDER BY y.at DESC NULLS LAST, y.id)
                     FROM (SELECT * FROM ev ORDER BY ev.at DESC NULLS LAST, ev.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 200)) y), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_evidence(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_evidence(uuid, integer) TO service_role;

COMMIT;
