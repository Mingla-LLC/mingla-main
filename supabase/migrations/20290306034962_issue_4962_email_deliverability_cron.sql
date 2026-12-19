-- Issue #4962 — the deliverability evaluator runs every 5 minutes (pure SQL; no edge call, no
-- secret). While every mode is 'off' it only refreshes its heartbeat and returns.
-- Rollback: SELECT cron.unschedule('issue_4962_email_deliverability_evaluator');

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4962_email_deliverability_evaluator') THEN
    PERFORM cron.unschedule('issue_4962_email_deliverability_evaluator');
  END IF;
  PERFORM cron.schedule('issue_4962_email_deliverability_evaluator', '*/5 * * * *',
    $job$SELECT public.mkt_reputation_evaluate_v1()$job$);
END
$cron$;
