-- MINGLA-INVARIANT: I-4931-DB-NO-NIGHT-HOLD | issue #4931 | No database function holds a push, an email or a text because it is night; only a Nigerian text waits, for 8 AM in Lagos, and the server then sends it.
-- issue #4931 — nothing waits because it is night (20290318004931_issue_4931_no_quiet_hours.sql).
-- The rows themselves are checked by issue_4931_host_moments (H-7), issue_4931_chat_moments (7) and
-- issue_4514_brand_forms (T-W4-QUIET). Run after the full chain on PostgreSQL 17, as supabase_admin.
-- FAILS-ON-REVERT: any of the seven edited functions put back fails N-1; the sms arm taken out of
-- mkt_unfinished_email_wait_v1 fails N-3.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;

SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND proname <> 'brand_form_text_hold'
    AND (prosrc LIKE '%''22:00''%' OR prosrc LIKE '%''32 hours''%' OR prosrc ~* 'quiet_hours_until|form_text_window')),
  'N-1 no function works out a night');
SELECT pg_temp.ok((SELECT bool_and(has_function_privilege('service_role', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND NOT has_function_privilege('anon', f, 'EXECUTE')) FROM unnest(ARRAY['public.brand_form_text_hold(text,timestamptz)',
    'public.brand_form_request_wait(uuid,timestamptz)', 'public.mkt_unfinished_text_resume_claim_v1(integer)']) f), 'N-2 service role only');

-- N-3 a Message's Nigerian texts wait for 8 AM on the campaign, and are claimed once.
SET LOCAL session_replication_role = replica;
INSERT INTO public.marketing_audiences (id, account_id, brand_id, name, query_definition, is_system_generated)
VALUES ('49313000-0000-4000-8000-000000000001', '49313000-0000-4000-8000-0000000000a1', '49313000-0000-4000-8000-0000000000b1', 'T4931',
  '{"kind":"unfinished_checkouts","event_id":"49313000-0000-4000-8000-0000000000e1","unfinished_ids":["49313000-0000-4000-8000-0000000000c1"]}', true);
INSERT INTO public.marketing_campaigns (id, account_id, brand_id, audience_id, name, channel, channel_payload, status, campaign_group_id)
SELECT ('49313000-0000-4000-8000-00000000001' || n)::uuid, '49313000-0000-4000-8000-0000000000a1', '49313000-0000-4000-8000-0000000000b1',
  '49313000-0000-4000-8000-000000000001', 'T4931', c, p::jsonb, 'sending', '49313000-0000-4000-8000-000000000010'
FROM (VALUES (1, 'sms', '{"kind":"sms","body":"Hi"}'), (2, 'email', '{"kind":"email","subject":"S","body_html":"Hi"}')) v(n, c, p);
SELECT pg_temp.ok(public.mkt_unfinished_email_wait_v1('49313000-0000-4000-8000-000000000011', 'retry', now() + interval '1 hour', 0), 'N-3 a waiting text is recorded');
SELECT pg_temp.ok(NOT public.mkt_unfinished_email_wait_v1('49313000-0000-4000-8000-000000000011', 'paced', now() + interval '1 hour', 0), 'N-3 a text is never paced');
SELECT pg_temp.ok(public.mkt_unfinished_email_wait_v1('49313000-0000-4000-8000-000000000012', 'retry', now() + interval '1 hour', 0), 'N-3 an email still waits as before');
SELECT pg_temp.ok(public.unfinished_checkout_message_finalize('49313000-0000-4000-8000-000000000011') = 'sending', 'N-3 it is not closed while it waits');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.mkt_unfinished_text_resume_claim_v1(5)), 'N-3 not before its time');
UPDATE public.marketing_campaigns SET email_resume_at = now() WHERE audience_id = '49313000-0000-4000-8000-000000000001';
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(campaign_id = '49313000-0000-4000-8000-000000000011' AND group_id = '49313000-0000-4000-8000-000000000010'
    AND event_id = '49313000-0000-4000-8000-0000000000e1' AND unfinished_ids = ARRAY['49313000-0000-4000-8000-0000000000c1'::uuid] AND body = 'Hi')
  FROM public.mkt_unfinished_text_resume_claim_v1(5)), 'N-3 at 8 the text is claimed with its words, and the email is not');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.mkt_unfinished_text_resume_claim_v1(5)), 'N-3 claimed once');
ROLLBACK;
