-- #4943 step B slice B1, part 1 of 2: a registry of every scheduled job, and a
-- health read of what each job's HTTP call actually got back.
--
-- WHY
-- * cron.job_run_details says "succeeded" when a job's net.http_post was QUEUED,
--   not when the function behind it worked. Job notify-calendar-reminder-hourly
--   has had HTTP 400 on every run since March 2026 and every run reads green.
-- * 12 production jobs had no migration in the repo, so nobody could see them
--   and a rebuild from migrations would lose them (part 2 adopts them).
--
-- WHAT
-- 1. public.ops_cron_registry: one row per production job by NAME (ids differ
--    between stacks): schedule, whether it should be active, class (A
--    housekeeping, B wake-up kick, C time-based clock, D observer), money flag,
--    owning migration. Seeded with production as read on 2026-12-20. The repo
--    copy is docs/contracts/cron-registry.json (final state after part 2).
-- 2. public.issue_4943_cron_registry_drift(): read-only; names every job that is
--    live but unregistered, registered but missing, or on a different schedule
--    or active flag than registered.
-- 3. public.ops_cron_http_requests (UNLOGGED, no WAL) + an AFTER INSERT trigger
--    on net.http_request_queue that records (request id, backend pid, url) for
--    calls made from a pg_cron session (application_name 'pg_cron'; app and
--    trigger traffic is not recorded, so no bulk write ever pays for it).
--    No cron command changes: the pid ties a request to the cron run that made
--    it (cron.job_run_details.job_pid; pg_cron runs each job on its own
--    connection), so attribution needs no wrapper around any job body. The
--    trigger never blocks a request: it waits at most 100 ms for a lock on the
--    tracking table, and if recording fails it warns and lets the request through.
--    Its exception block is one subtransaction per recorded call; cron jobs make
--    at most a handful of calls per transaction (8 for the minutely kickers), far
--    under the 64-subtransaction cache.
-- 4. public.issue_4943_cron_response_health(p_window_hours): per job and target,
--    requests, responses, bad responses (>=400, <200, timed out, transport
--    error), the trailing streak of bad responses and the last error. The
--    hourly api-health-probe pg_cron tile reads it with the drift check.
-- 5. Retention: issue_1647_purge_cron_run_details (job issue_1647_cron_log_retention,
--    every 20 min) also deletes tracked requests older than 24 hours. No new job.
--
-- SAFE TO APPLY (and to re-apply): no job is scheduled, unscheduled or changed
-- here. The trigger is CREATE OR REPLACE: on production `postgres` holds the
-- TRIGGER privilege on net.http_request_queue but does not own it, so DROP
-- TRIGGER would fail with "must be owner".
-- Rollback (as postgres on production):
--   DROP FUNCTION public.issue_4943_track_cron_http_request() CASCADE;  -- drops the trigger with it
--   DROP FUNCTION public.issue_4943_cron_response_health(integer), public.issue_4943_cron_registry_drift();
--   DROP TABLE public.ops_cron_http_requests, public.ops_cron_registry;
--   then re-apply 20290305024943's purge function body.

-- ── 1. Registry ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ops_cron_registry (
  jobname         text PRIMARY KEY,
  schedule        text NOT NULL CHECK (schedule ~ '\S'),
  active          boolean NOT NULL DEFAULT true,
  class           text NOT NULL CHECK (class IN ('A', 'B', 'C', 'D')),
  money           boolean NOT NULL DEFAULT false,
  owner_migration text NOT NULL,
  status          text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'pending')),
  adopted_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ops_cron_registry IS
  'Issue #4943 B1. Every production pg_cron job by name. status pending = its migration exists but is not applied yet '
  '(may be absent from cron.job). Repo copy: docs/contracts/cron-registry.json. Drift: issue_4943_cron_registry_drift().';

ALTER TABLE public.ops_cron_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_cron_registry FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ops_cron_registry TO service_role;

INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('brand-site-domains-sweep', '23 */6 * * *', true, 'A', false, '20280119082829_issue_2829_custom_domains.sql', 'live'),
  ('brand-site-plan-reminders', '37 14 * * *', true, 'A', false, '20280119182829_issue_2829_plan_reminders.sql', 'live'),
  ('city_pipeline_tick', '* * * * *', true, 'B', false, '20290211004943_issue_4943_serving_place_cells.sql', 'live'),
  ('cleanup-old-notifications', '0 3 * * 0', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('cleanup-stale-leaderboard-presence', '0 * * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('compute-engagement-scores-weekly', '0 6 * * 1', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('crm_4847_park_returns', '15 5 * * *', true, 'C', false, '20290114164847_issue_4847_m16_upload_history_runs.sql', 'live'),
  ('crm_reconcile_live', '6,16,26,36,46,56 * * * *', true, 'B', false, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('expire-tag-along-requests', '0 * * * *', true, 'C', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('forms-sessions-sweep', '*/5 * * * *', true, 'C', false, '20290114164847_issue_4847_m16_upload_history_runs.sql', 'live'),
  ('host_library_reconcile', '40 3 * * *', true, 'A', false, '20290115094847_issue_4847_m30_host_library.sql', 'live'),
  ('issue-0873-guest-roster-change-retention', '17 3 * * *', true, 'A', false, '20270319000873_issue_0873_guest_status_roster.sql', 'live'),
  ('issue-3313-topup-recurring-events', '15 9 * * *', true, 'A', false, '20270702003313_issue_3313_recurring_event_occurrences.sql', 'live'),
  ('issue_1171_payout_release_dark_sweep', '*/30 * * * *', true, 'C', true, '20270110000001_issue_1171_dark_payout_ledger.sql', 'live'),
  ('issue_1179_cancel_refund_fanout_backstop', '2,12,22,32,42,52 * * * *', true, 'B', true, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('issue_1221_admin_refund_snapshot_cleanup', '3,8,13,18,23,28,33,38,43,48,53,58 * * * *', true, 'A', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_1221_attention_cleanup', '3,8,13,18,23,28,33,38,43,48,53,58 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_1221_guest_token_scrub', '3,8,13,18,23,28,33,38,43,48,53,58 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_1221_source_refund_backstop', '*/5 * * * *', true, 'B', true, '20270131001221_issue_1221_source_refund_control_plane.sql', 'live'),
  ('issue_1389_stay_reservation_sweep', '2,7,12,17,22,27,32,37,42,47,52,57 * * * *', true, 'C', true, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_1397_fx_refresh_daily', '15 1 * * *', true, 'A', true, '20270130001397_issue_1397_fx_refresh_eol_cron.sql', 'live'),
  ('issue_1421_venue_organic_retention', '17 3 * * *', true, 'A', false, '20270202001421_issue_1421_venue_organic_engagement.sql', 'live'),
  ('issue_1647_api_health_retention', '40 3 * * *', true, 'A', false, '20270222001648_issue_1647_cron_health_and_retention.sql', 'live'),
  ('issue_1647_cron_log_retention', '*/20 * * * *', true, 'A', false, '20290305024943_issue_4943_cron_history_retention.sql', 'live'),
  ('issue_1647_net_response_compact', '30 4 * * 0', true, 'A', false, '20270222001648_issue_1647_cron_health_and_retention.sql', 'live'),
  ('issue_1647_photo_backfill_batch_retention', '50 3 * * *', true, 'A', false, '20270222001648_issue_1647_cron_health_and_retention.sql', 'live'),
  ('issue_1777_brand_reach_refresh', '* * * * *', true, 'C', false, '20290305024943_issue_4943_cron_history_retention.sql', 'live'),
  ('issue_2168_checkout_revocation_sweep', '*/5 * * * *', true, 'B', true, '20270419002169_issue_2168_revocation_cron.sql', 'live'),
  ('issue_2168_revocation_attention_escalation', '0 * * * *', true, 'C', false, '20270419002169_issue_2168_revocation_cron.sql', 'live'),
  ('issue_2218_sms_delivery_reconcile', '3,18,33,48 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_2290_brand_person_ingest_worker', '4,9,14,19,24,29,34,39,44,49,54,59 * * * *', true, 'B', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_2491_counter_shadow_observer', '9,24,39,54 * * * *', true, 'D', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_2725_competitor_intel_worker', '12,27,42,57 * * * *', true, 'B', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_2947_queue_admission_driver', '* * * * *', true, 'C', false, '20271105012947_issue_2947_queue_monitor.sql', 'live'),
  ('issue_3197_public_search_converged', '4,14,24,34,44,54 * * * *', true, 'D', false, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('issue_3197_public_search_reconcile', '* * * * *', true, 'B', false, '20270706003197_issue_3197_public_search_auto_promotion.sql', 'live'),
  ('issue_3200_stripe_kyc_stall_reminder', '15 10 * * *', true, 'A', true, '20270623003200_issue_3200_kyc_stall_reminder_cron.sql', 'live'),
  ('issue_3355_ari_flow_runs_expire_idle', '17 * * * *', true, 'C', false, '20280702013355_issue_3355_flow_runs_park_and_expire.sql', 'live'),
  ('issue_3355_ari_gap_weekly_digest', '10 7 * * 1', true, 'A', false, '20280702073355_issue_3355_ari_gap_logging.sql', 'live'),
  ('issue_3429_ari_attachment_cleanup', '17 * * * *', true, 'A', false, '20270712003429_issue_3429_ari_chat_context.sql', 'live'),
  ('issue_3697_ad_audience_sync_daily', '47 3 * * *', true, 'A', false, '20271213043697_issue_3697_audiences.sql', 'live'),
  ('issue_3697_ad_conversion_retry_hourly', '37 * * * *', true, 'C', false, '20271213023697_issue_3697_conversion_retry.sql', 'live'),
  ('issue_3697_ad_spend_sync_hourly', '15 * * * *', true, 'A', true, '20270815003697_issue_3697_wave2_spend_cap.sql', 'live'),
  ('issue_3697_archive_expired_ad_creatives', '17 3 * * *', true, 'A', false, '20271213033697_issue_3697_stage_reporting_and_creative_tags.sql', 'live'),
  ('issue_3720_admin_email_campaign_drain', '* * * * *', true, 'C', false, '20271021003720_issue_3720_admin_email_campaigns.sql', 'live'),
  ('issue_3720_product_avengers_reconcile', '4,9,14,19,24,29,34,39,44,49,54,59 * * * *', true, 'A', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_3872_creator_media_reaper', '0 */6 * * *', true, 'A', false, '20271224003872_issue_3872_r3_foundation.sql', 'live'),
  ('issue_3872_discount_maintenance', '3,18,33,48 * * * *', true, 'C', true, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_3872_payee_payout_sweep', '*/30 * * * *', true, 'C', true, '20280707424430_issue_4430_gig_money_and_notices.sql', 'live'),
  ('issue_3988_support_overdue_sweep', '6,21,36,51 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_4037_offering_engagement_retention', '23 * * * *', true, 'A', false, '20271210004037_issue_4037_host_traffic_analytics.sql', 'live'),
  ('issue_4073_city_watch_scan', '8,18,28,38,48,58 * * * *', true, 'B', false, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('issue_4111_enquiry_auto_resolve', '17 3 * * *', true, 'C', false, '20271222004111_issue_4111_enquiry_notifications_and_subscribe.sql', 'live'),
  ('issue_4111_enquiry_guest_digest', '2,7,12,17,22,27,32,37,42,47,52,57 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_4111_enquiry_nudge', '6,21,36,51 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('issue_4114_chat_media_cleanup', '41 * * * *', true, 'C', false, '20271230034114_issue_4114_chat_media.sql', 'live'),
  ('issue_4130_analytics_daily_snapshot', '20 0 * * *', true, 'A', false, '20280116004130_issue_4130_data_room_analytics.sql', 'live'),
  ('issue_4238_ad_list_audience_removals_hourly', '17 * * * *', true, 'B', false, '20280318004238_issue_4238_ad_list_audiences.sql', 'live'),
  ('issue_4255_due_digest', '0 * * * *', true, 'A', false, '20280624054255_issue_4255_team_rework.sql', 'live'),
  ('issue_4271_door_tap_unfinished_sweep', '*/5 * * * *', true, 'C', true, '20280404004271_issue_4271_door_pay.sql', 'live'),
  ('issue_4273_sms_price_refresh', '17 6 * * *', true, 'A', false, '20280522004273_issue_4273_sms_unpriced_country_skips.sql', 'live'),
  ('issue_4339_book_call_calendar_sync', '*/5 * * * *', true, 'A', false, '20280520004339_issue_4339_book_a_call_leads.sql', 'live'),
  ('issue_4382_support_attachment_cleanup', '41 3 * * *', true, 'A', false, '20280613014382_issue_4382_support_attachments_and_send.sql', 'live'),
  ('issue_4383_communications_due', '* * * * *', true, 'C', false, '20280608004383_issue_4383_communications_scheduling.sql', 'live'),
  ('issue_4402_gig_payment_reconcile', '*/15 * * * *', true, 'C', true, '20280702204402_issue_4402_gig_payment_capture.sql', 'live'),
  ('issue_4402_gig_timers', '7-59/15 * * * *', true, 'C', true, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('issue_4423_db_health_probe', '2-59/5 * * * *', true, 'A', false, '20280707114423_issue_4423_w3_db_health_probe.sql', 'live'),
  ('issue_4452_forms_automation_sender', '*/5 * * * *', true, 'C', false, '20280712024452_issue_4452_automations.sql', 'live'),
  ('issue_4452_forms_retention', '17 3 * * *', true, 'A', false, '20281122004541_issue_4541_forms_fixes.sql', 'live'),
  ('issue_4473_shared_holder_expiry', '23 * * * *', true, 'C', false, '20280806004473_issue_4473_shared_holder_sync_and_expiry.sql', 'live'),
  ('issue_4490_membership_billing', '17 * * * *', true, 'C', true, '20281203194490_issue_4490_p6_memberships.sql', 'live'),
  ('issue_4490_offer_sweep', '*/15 * * * *', true, 'C', true, '20281203144490_issue_4490_p3_packages_deposits.sql', 'live'),
  ('issue_4549_host_push_reconcile', '*/30 * * * *', true, 'A', false, '20281124004549_issue_4549_host_push_device_health.sql', 'live'),
  ('issue_4571_crm_cadence_sweep', '0 20 * * 1-5', true, 'A', false, '20290226104847_issue_4847_m59_call_schedule_guard.sql', 'live'),
  ('issue_4574_sites_recovery_watch', '4-59/15 * * * *', true, 'A', false, '20281128004574_issue_4574_sites_backup_budget_and_alerts.sql', 'live'),
  ('issue_4640_booking_lifecycle', '*/5 * * * *', true, 'C', false, '20281206024640_issue_4640_host_demo_conversion.sql', 'live'),
  ('issue_4847_call_ai', '2-59/5 * * * *', true, 'B', false, '20290123004847_issue_4847_m49_call_jobs.sql', 'live'),
  ('issue_4847_flows_anonymous_purge', '23 3 * * *', true, 'A', false, '20290219104847_issue_4847_m52_flows_server_rules.sql', 'live'),
  ('issue_4847_flows_unfinished', '*/10 * * * *', true, 'C', false, '20290219104847_issue_4847_m52_flows_server_rules.sql', 'live'),
  ('issue_4847_gmail_backfill', '*/5 * * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('issue_4847_gmail_renew', '20 4 * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('issue_4847_outreach_runner', '*/5 * * * *', true, 'C', false, '20290114164847_issue_4847_m16_upload_history_runs.sql', 'live'),
  ('issue_4847_pressone_contacts', '17 * * * *', true, 'A', false, '20290123014847_issue_4847_m50_pressone_contacts.sql', 'live'),
  ('issue_4847_recording_retry', '*/5 * * * *', true, 'C', false, '20290123004847_issue_4847_m49_call_jobs.sql', 'live'),
  ('issue_4943_crm_board_changes_compact', '17 * * * *', true, 'A', false, '20290305314943_issue_4943_crm_board_paged.sql', 'live'),
  ('issue_4943_minutely_kickers', '* * * * *', true, 'B', true, '20290305134943_issue_4943_minutely_cron_guard_and_kickers.sql', 'live'),
  ('issue_4943_nightly_full_enqueue', '23 3 * * *', true, 'A', false, '20290211004943_issue_4943_serving_place_cells.sql', 'live'),
  ('issue_4962_email_deliverability_evaluator', '*/5 * * * *', true, 'A', false, '20290308034962_issue_4962_email_deliverability_cron.sql', 'pending'),
  ('keep-functions-warm', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', true, 'A', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('kick_pending_thumb_backfill', '1,11,21,31,41,51 * * * *', true, 'B', false, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('kick_pending_trial_runs', '* * * * *', true, 'B', false, '20260506000001_orch_0737_async_trial_runs.sql', 'live'),
  ('leads-reconcile', '20 3 * * *', true, 'A', false, '20280712044452_issue_4452_leads.sql', 'live'),
  ('meta_orch_1009_sub_d_ai_score_rescore_sweep', '*/15 * * * *', true, 'B', false, '20260808000000_meta_orch_1009_sub_d_refresh_cron.sql', 'live'),
  ('meta_orch_1009_sub_e_expire_agent_pending_actions', '9,24,39,54 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('mingla_connector_housekeeping', '29 3 * * *', true, 'A', false, '20280425004294_issue_4294_mingla_connector.sql', 'live'),
  ('notify-birthday-reminder-daily', '0 9 * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('notify-calendar-reminder-hourly', '15 * * * *', true, 'D', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('notify-holiday-reminder-daily', '0 9 * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('notify-lifecycle-daily', '0 10 * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('ops_reconcile', '7,17,27,37,47,57 * * * *', true, 'B', false, '20280406014275_issue_4275_cron_stagger.sql', 'live'),
  ('orch-0869-process-scheduled-installments', '0 */6 * * *', true, 'C', true, '20260610000001_tr3_cron_use_vault_secrets.sql', 'live'),
  ('orch-0875-process-booking-deadlines', '0 * * * *', true, 'C', true, '20270608002891_issue_2891_cron_secret_names.sql', 'live'),
  ('orch-1153-topup-recurring-experiences', '0 9 * * *', true, 'A', false, '20261009000002_orch_1153_recurrence_topup_cron.sql', 'live'),
  ('orch_0558_match_telemetry_purge', '0 3 * * *', true, 'A', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('orch_0788_notification_retry_sweeper', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('orch_0815_b_marketing_send', '* * * * *', true, 'C', false, '20260603000000_orch_0815_b_marketing_send_cron.sql', 'live'),
  ('orch_1161_notify_reminders', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', true, 'C', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('orch_1187_reconcile_stuck_checkouts', '*/15 * * * *', true, 'C', true, '20261116000000_orch_1187_reconcile_stuck_checkouts_cron.sql', 'live'),
  ('orch_1201_api_health_probe', '0 * * * *', true, 'A', false, '20261120000000_orch_1201_api_health_hub.sql', 'live'),
  ('orch_1203_rsvp_qr_backfill', '12,27,42,57 * * * *', true, 'B', false, '20280406024275_issue_4275_cron_stagger_more.sql', 'live'),
  ('orch_1331_partner_paystack_split_retry', '*/30 * * * *', true, 'C', true, '20261228000000_orch_1331_partner_paystack_rail.sql', 'live'),
  ('places-coordinate-refresh-daily', '20 3 * * *', true, 'A', false, '20280521004334_issue_4334_google_places.sql', 'live'),
  ('purge_ad_attribution_touches_90d', '17 4 * * *', true, 'A', false, '20270813003697_issue_3697_wave0_attribution_consent_harden.sql', 'live'),
  ('refresh_admin_place_pool_mv', '3,33 * * * *', true, 'B', false, '20280419014276_issue_4276_mv_refresh_slot_comma_minutes.sql', 'live'),
  ('team_agent_housekeeping', '17 3 * * *', true, 'A', false, '20271016003802_issue_3802_wave4_drafts.sql', 'live'),
  ('unfinished-checkouts-remind', '*/5 * * * *', true, 'C', true, '20290201004928_issue_4928_unfinished_checkouts.sql', 'live'),
  ('unfinished-checkouts-sweep', '*/5 * * * *', true, 'C', true, '20290201004928_issue_4928_unfinished_checkouts.sql', 'live')
ON CONFLICT (jobname) DO NOTHING;

-- ── 2. Drift check ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_cron_registry_drift()
RETURNS TABLE (
  jobname           text,
  problem           text,
  live_schedule     text,
  registry_schedule text,
  live_active       boolean,
  registry_active   boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT coalesce(j.jobname, r.jobname)::text,
         CASE
           WHEN r.jobname IS NULL THEN 'unregistered'
           WHEN j.jobname IS NULL THEN 'missing'
           WHEN j.schedule IS DISTINCT FROM r.schedule THEN 'schedule_mismatch'
           ELSE 'active_mismatch'
         END,
         j.schedule::text, r.schedule, j.active, r.active
  FROM cron.job j
  FULL JOIN public.ops_cron_registry r ON r.jobname = j.jobname
  WHERE r.jobname IS NULL
     OR (j.jobname IS NULL AND r.status = 'live')
     OR (j.jobname IS NOT NULL AND (j.schedule IS DISTINCT FROM r.schedule OR j.active IS DISTINCT FROM r.active))
  ORDER BY 1;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_cron_registry_drift() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_4943_cron_registry_drift() FROM anon;
REVOKE ALL ON FUNCTION public.issue_4943_cron_registry_drift() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_cron_registry_drift() TO service_role;

COMMENT ON FUNCTION public.issue_4943_cron_registry_drift() IS
  'Issue #4943 B1. Read-only. Rows = jobs live but unregistered, registered (status live) but missing, '
  'or on a different schedule/active flag than ops_cron_registry. Zero rows = no drift.';

-- ── 3. Request tracking ─────────────────────────────────────────────────────
CREATE UNLOGGED TABLE IF NOT EXISTS public.ops_cron_http_requests (
  request_id bigint PRIMARY KEY,
  pid        integer NOT NULL,
  url        text,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ops_cron_http_requests_at_idx ON public.ops_cron_http_requests (at);

COMMENT ON TABLE public.ops_cron_http_requests IS
  'Issue #4943 B1. One row per net.http_request_queue insert from a pg_cron session: request id, backend pid, url. UNLOGGED (no WAL; '
  'lost on crash, which only blanks the health window). Kept 24 h by issue_1647_purge_cron_run_details.';

ALTER TABLE public.ops_cron_http_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_cron_http_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ops_cron_http_requests TO service_role;

CREATE OR REPLACE FUNCTION public.issue_4943_track_cron_http_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '100ms'
AS $function$
BEGIN
  IF current_setting('application_name', true) IS DISTINCT FROM 'pg_cron' THEN
    RETURN NEW;  -- only cron-launched calls are tracked
  END IF;
  BEGIN
    INSERT INTO public.ops_cron_http_requests (request_id, pid, url)
    VALUES (NEW.id, pg_backend_pid(), left(NEW.url, 500))
    ON CONFLICT (request_id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- Never block the HTTP call itself (money timers go through here). The miss
    -- shows as a request with no tracked row; the warning lands in the DB log.
    RAISE WARNING 'issue_4943: could not record http request %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_track_cron_http_request() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_4943_track_cron_http_request() FROM anon;
REVOKE ALL ON FUNCTION public.issue_4943_track_cron_http_request() FROM authenticated;

-- pg_net is installed by earlier migrations on every stack (production, CI replays).
CREATE OR REPLACE TRIGGER issue_4943_track_cron_http
  AFTER INSERT ON net.http_request_queue
  FOR EACH ROW EXECUTE FUNCTION public.issue_4943_track_cron_http_request();

-- ── 4. Response health ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4943_cron_response_health(
  p_window_hours integer DEFAULT 6
)
RETURNS TABLE (
  jobname         text,
  source          text,
  target          text,
  requests        bigint,
  responded       bigint,
  bad             bigint,
  consecutive_bad integer,
  last_status     integer,
  last_error      text,
  last_at         timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  -- Runs in the window are read ONCE and hash-joined on pid (cron.job_run_details
  -- has no job_pid index; a per-request lookup scanned it once per request).
  WITH rq AS (
    SELECT r.request_id, r.pid, r.at, regexp_replace(coalesce(r.url, ''), '^https?://[^/]+', '') AS target
    FROM public.ops_cron_http_requests r
    WHERE r.at > now() - make_interval(hours => GREATEST(p_window_hours, 1))
  ),
  runs AS (
    SELECT d.job_pid, d.jobid, d.start_time, coalesce(d.end_time, now()) AS end_time
    FROM cron.job_run_details d
    WHERE d.start_time > now() - make_interval(hours => GREATEST(p_window_hours, 1)) - interval '1 hour'
  ),
  att AS (
    SELECT DISTINCT ON (q.request_id) q.request_id, j.jobname::text AS jobname
    FROM rq q JOIN runs u ON u.job_pid = q.pid AND u.start_time <= q.at + interval '5 seconds' AND u.end_time >= q.at - interval '5 seconds'
    JOIN cron.job j ON j.jobid = u.jobid
    ORDER BY q.request_id, u.start_time DESC
  ),
  req AS (
    SELECT q.request_id, q.at, q.target, a.jobname FROM rq q LEFT JOIN att a USING (request_id)
  ),
  joined AS (
    SELECT coalesce(q.jobname, 'non-cron') AS jobname,
           CASE WHEN q.jobname IS NULL THEN 'other' ELSE 'cron' END AS source,
           q.target, q.at,
           (resp.id IS NOT NULL) AS responded,
           (resp.id IS NOT NULL AND (resp.timed_out IS TRUE OR resp.error_msg IS NOT NULL
              OR resp.status_code IS NULL OR resp.status_code < 200 OR resp.status_code >= 400)) AS is_bad,
           resp.status_code,
           left(coalesce(resp.error_msg, CASE WHEN resp.timed_out THEN 'timed out' END, resp.content::text), 300) AS err
    FROM req q
    LEFT JOIN net._http_response resp ON resp.id = q.request_id
  ),
  ranked AS (
    SELECT jj.*, row_number() OVER (PARTITION BY jj.jobname, jj.target ORDER BY jj.at DESC) AS rn
    FROM joined jj
    WHERE jj.responded
  ),
  streak AS (
    SELECT rk.jobname, rk.target,
           COALESCE(MIN(rk.rn) FILTER (WHERE NOT rk.is_bad), MAX(rk.rn) + 1) - 1 AS consecutive_bad
    FROM ranked rk
    GROUP BY rk.jobname, rk.target
  )
  SELECT j.jobname, min(j.source), j.target,
         count(*), count(*) FILTER (WHERE j.responded), count(*) FILTER (WHERE j.is_bad),
         coalesce(max(s.consecutive_bad), 0)::integer,
         (SELECT rk.status_code FROM ranked rk WHERE rk.jobname = j.jobname AND rk.target = j.target AND rk.rn = 1),
         (SELECT rk.err FROM ranked rk WHERE rk.jobname = j.jobname AND rk.target = j.target AND rk.is_bad ORDER BY rk.rn LIMIT 1),
         max(j.at)
  FROM joined j
  LEFT JOIN streak s ON s.jobname = j.jobname AND s.target = j.target
  GROUP BY j.jobname, j.target
  ORDER BY 1, 3;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_cron_response_health(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_4943_cron_response_health(integer) FROM anon;
REVOKE ALL ON FUNCTION public.issue_4943_cron_response_health(integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4943_cron_response_health(integer) TO service_role;

COMMENT ON FUNCTION public.issue_4943_cron_response_health(integer) IS
  'Issue #4943 B1. Per job and HTTP target over the window: requests, responses, bad responses (>=400, <200, '
  'timed out, transport error), trailing consecutive bad responses, last status and last error (300 chars). '
  'source other = an HTTP call not made by a cron run (jobname non-cron). Read by api-health-probe.';

-- ── 5. Retention (same function, same job, one more bounded delete) ─────────
CREATE OR REPLACE FUNCTION public.issue_1647_purge_cron_run_details(
  p_retain_days integer DEFAULT 3,
  p_batch_limit integer DEFAULT 25000
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_deleted bigint;
  -- #4943: jobs whose history is kept for at least this many days.
  c_floor_days constant integer := 3;
  v_floor_jobs bigint[];
BEGIN
  IF p_retain_days < 1 THEN
    RAISE EXCEPTION 'issue #1647: refusing to purge cron run history with retain_days=%', p_retain_days;
  END IF;
  SELECT coalesce(array_agg(j.jobid), '{}') INTO v_floor_jobs
  FROM cron.job j
  WHERE j.jobname = 'issue_1777_brand_reach_refresh';

  WITH doomed AS (
    SELECT d.ctid
    FROM cron.job_run_details d
    WHERE d.end_time IS NOT NULL
      AND d.end_time < now() - make_interval(days => p_retain_days)
      AND (d.jobid <> ALL (v_floor_jobs)
           OR d.end_time < now() - make_interval(days => GREATEST(p_retain_days, c_floor_days)))
    LIMIT GREATEST(p_batch_limit, 1)
  )
  DELETE FROM cron.job_run_details d
  USING doomed
  WHERE d.ctid = doomed.ctid;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  -- #4943 B1: tracked cron HTTP requests are kept 24 hours (bounded like above).
  IF to_regclass('public.ops_cron_http_requests') IS NOT NULL THEN
    DELETE FROM public.ops_cron_http_requests r
    WHERE r.request_id IN (
      SELECT o.request_id FROM public.ops_cron_http_requests o
      WHERE o.at < now() - interval '24 hours'
      LIMIT GREATEST(p_batch_limit, 1)
    );
  END IF;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) TO service_role;

COMMENT ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) IS
  'Issue #1647, #4943. Bounded retention for cron.job_run_details: deletes at most p_batch_limit '
  'finished runs older than p_retain_days per call (job issue_1647_cron_log_retention runs it with 3). '
  'The issue_1777_brand_reach_refresh job always keeps at least 3 days. #4943 B1: also deletes at most p_batch_limit '
  'ops_cron_http_requests rows older than 24 hours. Returns the run-history row count.';
