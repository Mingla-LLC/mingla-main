-- #4943: drop three leftover one-off backup tables.
--
--   _archive_orch_0734_signal_anchors   32 rows
--   _orch_0588_dead_cards_backup         2 rows
--   _orch_0588_dead_stops_backup         6 rows
--
-- No reader: no view, function body (other than the grant audit's frozen name
-- list), trigger, cron job, foreign key or repository code uses them (checked
-- 19 Dec 2026). The operator exports them before this migration is applied.
--
-- The three larger archives (_archive_card_pool, _archive_card_pool_stops,
-- _archive_orch_0700_doomed_columns) are NOT dropped here: #1647 already ships a
-- guarded path for them (scripts/issue-1647/export-archive-tables.ts records a
-- verified export, then public.issue_1647_drop_expired_archives(false) drops
-- them and refuses without that export).
DROP TABLE IF EXISTS public._archive_orch_0734_signal_anchors;
DROP TABLE IF EXISTS public._orch_0588_dead_stops_backup;
DROP TABLE IF EXISTS public._orch_0588_dead_cards_backup;
