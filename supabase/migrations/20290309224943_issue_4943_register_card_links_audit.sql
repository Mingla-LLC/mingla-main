-- #4943 step B slice B1 follow-up: register the #4847 M60 job (20290308104847) in the cron registry.
-- M60 went to production after the registry was seeded, so issue_4943_cron_registry_drift() reported
-- issue_4847_card_links_audit as 'unregistered' and the hourly health tile would turn DOWN.
-- Registry-only change: the job itself is created and owned by 20290308104847.
-- Rollback: DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_4847_card_links_audit';
BEGIN;
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status)
VALUES ('issue_4847_card_links_audit', '50 3 * * *', true, 'A', false,
        '20290308104847_issue_4847_m60_card_links_graded.sql', 'live')
ON CONFLICT (jobname) DO UPDATE
  SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
      money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
COMMIT;
