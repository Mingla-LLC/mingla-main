-- Issue #4847 M46: one conversation is one email thread, in Messages and on the card (Seth, 14 Dec 2026: "I should
-- see it as one email thread with all history embedded and the latest correspondence at the bottom and the ability
-- to reply right from Messages").
--
-- Emails logged by the connector (and any email Gmail did not give a thread id) were each their own thread, so one
-- conversation showed as several rows in Messages > Email. Now:
--
--   crm_4847_thread_key   Gmail's thread id when there is one; else, for an email on a card, the card and the
--                         subject without "Re:", "Fwd:" or "Fw:" in front; else the one email. The card's thread
--                         list, a thread's messages and "new reply" all follow it.
--   admin_email_inbox     one row per thread key (was: per Gmail thread id, else per email). Each row carries
--                         open_id, the newest email in the thread, which Messages opens with the card's thread view
--                         (all the messages, oldest first, the newest open at the bottom, and Reply). The count is
--                         the whole thread.
--
-- A thread a person had opened before keeps its read mark only when its key is the same (Gmail threads); a
-- connector thread may show "New reply" once more.
--
-- Verification:
--   select count(distinct public.crm_4847_thread_key(e)) from crm_email_log e where e.thread_id is null and e.record_id is not null;
--   -- fewer than the emails it covers when a conversation had several
-- Rollback: recreate crm_4847_thread_key from M38 and admin_email_inbox from M8.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.crm_4847_thread_key(e public.crm_email_log) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT COALESCE(
    e.thread_id,
    CASE WHEN e.record_id IS NOT NULL AND s.subj <> '' THEN 'subj:' || e.record_id::text || ':' || s.subj END,
    'id:' || e.id::text)
  FROM (SELECT lower(btrim(regexp_replace(regexp_replace(COALESCE(e.subject, ''), '\s+', ' ', 'g'),
                                          '^\s*((re|fwd?|aw)\s*(\[[0-9]+\])?\s*:\s*)+', '', 'i'))) AS subj) s
$$;
REVOKE ALL ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_thread_key(public.crm_email_log) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_email_inbox(p_scope text DEFAULT 'mine', p_filter text DEFAULT 'all', p_search text DEFAULT NULL,
                                                    p_limit integer DEFAULT 100) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_q text := lower(NULLIF(btrim(p_search), ''));
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine','everyone') OR COALESCE(p_filter, 'all') NOT IN ('all','needs_reply','unlinked') THEN
    RAISE EXCEPTION 'invalid_filter: Show mine or everyone''s; all, needs a reply or needs linking.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('items', COALESCE((
    SELECT jsonb_agg(t.row ORDER BY t.last_at DESC) FROM (
      SELECT DISTINCT ON (k.key)
             COALESCE(e.sent_at, e.created_at) AS last_at,
             jsonb_strip_nulls(jsonb_build_object(
               'thread', k.key, 'open_id', CASE WHEN e.record_id IS NOT NULL THEN e.id END,
               'record_id', e.record_id, 'name', r.name,
               'pipeline', r.pipeline, 'subject', e.subject, 'snippet', e.snippet, 'direction', e.direction,
               'last_at', COALESCE(e.sent_at, e.created_at), 'mailbox', e.mailbox, 'source', e.source,
               'opened', e.opened_at IS NOT NULL,
               'owner', (SELECT public.ops_name(o.owner_email) FROM public.crm_record_owners o WHERE o.record_id = e.record_id
                          ORDER BY o.added_at LIMIT 1),
               'count', (SELECT count(*) FROM public.crm_email_log x
                          WHERE x.record_id IS NOT DISTINCT FROM e.record_id AND public.crm_4847_thread_key(x) = k.key))) AS row,
             e.direction
        FROM public.crm_email_log e
        CROSS JOIN LATERAL (SELECT public.crm_4847_thread_key(e) AS key) k
        LEFT JOIN public.crm_records r ON r.id = e.record_id
       WHERE (p_scope = 'everyone' OR EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = e.record_id AND o.owner_email = v.actor_email))
         AND (p_filter <> 'unlinked' OR e.record_id IS NULL)
         AND (v_q IS NULL OR lower(COALESCE(r.name, '') || ' ' || COALESCE(e.subject, '') || ' ' || COALESCE(e.snippet, '') || ' ' || e.from_address) LIKE '%' || v_q || '%')
       ORDER BY k.key, COALESCE(e.sent_at, e.created_at) DESC, e.id DESC
    ) t
    WHERE p_filter <> 'needs_reply' OR t.direction = 'inbound'
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200)), '[]'::jsonb),
    'mailboxes_on', (SELECT count(*) FROM public.gmail_sync_state g WHERE g.enabled));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_email_inbox(text, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_inbox(text, text, text, integer) TO authenticated, service_role;

COMMIT;
