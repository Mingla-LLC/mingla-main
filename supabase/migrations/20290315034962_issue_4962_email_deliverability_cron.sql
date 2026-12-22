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

-- Register the evaluator in the #4943 cron registry (20290309204943 seeded it as
-- 'pending' under this migration's earlier number), so the registry drift check
-- sees it as live and owned by this file.
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status)
VALUES ('issue_4962_email_deliverability_evaluator', '*/5 * * * *', true, 'A', false, '20290315034962_issue_4962_email_deliverability_cron.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
-- Down path (documented only): DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_4962_email_deliverability_evaluator';
