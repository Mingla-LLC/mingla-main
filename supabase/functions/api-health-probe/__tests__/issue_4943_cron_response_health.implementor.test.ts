// Issue #4943 B1 — the pg_cron tile reads what each job's HTTP call got back.
//
// MINGLA-INVARIANT: I-4943-B1-CRON-RESPONSE-HEALTH | issue #4943 | a scheduled job whose HTTP call gets two bad responses in a row (>=400, timed out, transport error) turns the pg_cron tile DOWN and is named in the alert; a job whose calls got no response at all for 15 minutes (stalled pg_net worker), a failed or empty response-health read and any registry drift are DOWN, never healthy.
//
// The real shape: notify-calendar-reminder-hourly answered 400 every hour from
// March to December 2026 while cron.job_run_details said "succeeded".
// FAILS-ON-REVERT: without evaluateCronResponseHealth / combineCronVerdicts in
// logic.ts this file does not compile; with an evaluator that only reads run
// status, every case below that expects "down" reads "healthy".

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  combineCronVerdicts,
  type CronJobHealthRow,
  type CronRegistryDriftRow,
  type CronResponseHealthRow,
  evaluateCronJobHealth,
  evaluateCronResponseHealth,
  pgCronDownAlertCopy,
} from "../logic.ts";

function resp(over: Partial<CronResponseHealthRow> = {}): CronResponseHealthRow {
  return {
    jobname: "issue_4402_gig_timers",
    source: "cron",
    target: "/functions/v1/gig-timers",
    requests: 24,
    responded: 24,
    bad: 0,
    consecutive_bad: 0,
    last_status: 200,
    last_error: null,
    last_at: new Date().toISOString(),
    ...over,
  };
}

const JOB4 = resp({
  jobname: "notify-calendar-reminder-hourly",
  target: "/functions/v1/notify-calendar-reminder",
  requests: 6,
  responded: 6,
  bad: 6,
  consecutive_bad: 6,
  last_status: 400,
  last_error: `{"error":"reminderType must be 'tomorrow', 'today', or 'feedback'"}`,
});

const greenRun: CronJobHealthRow = {
  jobid: 4, jobname: "notify-calendar-reminder-hourly", schedule: "15 * * * *", runs: 6, successes: 6,
  failures: 0, consecutive_failures: 0, last_success_at: new Date().toISOString(), last_failure_at: null,
  last_error: null, hours_since_success: 0.5,
};

Deno.test("B1-H1 two bad responses in a row is DOWN and names the job, even when cron says succeeded", () => {
  const extra = evaluateCronResponseHealth([resp(), JOB4], null, [], null);
  assertEquals(extra.status, "down");
  const combined = combineCronVerdicts(evaluateCronJobHealth([greenRun]), extra);
  assertEquals(combined.status, "down", "a run-status-green job with 400s must not read healthy");
  const copy = pgCronDownAlertCopy(combined.detail);
  assert(copy.subject.includes("notify-calendar-reminder-hourly"), copy.subject);
  assert(String(combined.detail.summary).includes("400"), String(combined.detail.summary));
});

Deno.test("B1-H2 exactly two bad (the alert threshold) is DOWN; one is only degraded", () => {
  assertEquals(evaluateCronResponseHealth([resp({ consecutive_bad: 2, bad: 2, last_status: 500 })], null, [], null).status, "down");
  assertEquals(evaluateCronResponseHealth([resp({ consecutive_bad: 1, bad: 1, last_status: 500 })], null, [], null).status, "degraded");
});

Deno.test("B1-H3 a failed response read is DOWN, never green", () => {
  const v = evaluateCronResponseHealth(null, "function issue_4943_cron_response_health does not exist", [], null);
  assertEquals(v.status, "down");
  assertEquals(combineCronVerdicts(evaluateCronJobHealth([greenRun]), v).status, "down");
});

Deno.test("B1-H4 an empty window (tracking broke) is DOWN", () => {
  assertEquals(evaluateCronResponseHealth([], null, [], null).status, "down");
  // non-cron calls alone do not count as tracked cron traffic
  assertEquals(evaluateCronResponseHealth([resp({ source: "other", jobname: "non-cron" })], null, [], null).status, "down");
});

Deno.test("B1-H5 an unregistered or missing job is DOWN and named; a failed drift read is DOWN", () => {
  const drift: CronRegistryDriftRow[] = [{
    jobname: "hand_made_job", problem: "unregistered", live_schedule: "*/5 * * * *",
    registry_schedule: null, live_active: true, registry_active: null,
  }];
  const v = evaluateCronResponseHealth([resp()], null, drift, null);
  assertEquals(v.status, "down");
  const copy = pgCronDownAlertCopy(combineCronVerdicts(evaluateCronJobHealth([greenRun]), v).detail);
  assert(copy.subject.includes("hand_made_job"), copy.subject);
  assertEquals(evaluateCronResponseHealth([resp()], null, null, "permission denied").status, "down");
});

Deno.test("B1-H6 all good stays healthy, and a non-cron failure does not page", () => {
  const v = evaluateCronResponseHealth(
    [resp(), resp({ source: "other", jobname: "non-cron", consecutive_bad: 9, last_status: 500 })],
    null, [], null,
  );
  assertEquals(v.status, "healthy");
  const combined = combineCronVerdicts(evaluateCronJobHealth([greenRun]), v);
  assertEquals(combined.status, "healthy");
  assertEquals((combined.detail.failing as unknown[]).length, 0);
});

Deno.test("B1-H7 calls with no response at all (stalled pg_net worker) are DOWN once 15 minutes old", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const silent = resp({ responded: 0, bad: 0, consecutive_bad: 0, last_status: null, last_at: "2026-12-20T11:40:00Z" });
  const v = evaluateCronResponseHealth([silent], null, [], null, now);
  assertEquals(v.status, "down");
  assert(String(v.detail.summary).includes("no response"), String(v.detail.summary));
  // a call still in flight (5 minutes old) is not yet an alarm
  const fresh = resp({ responded: 0, bad: 0, consecutive_bad: 0, last_status: null, last_at: "2026-12-20T11:55:00Z" });
  assertEquals(evaluateCronResponseHealth([fresh], null, [], null, now).status, "healthy");
});

Deno.test("B1-H8 a pg_net timeout row (status null, counted bad by the SQL read) pages after two", () => {
  const v = evaluateCronResponseHealth(
    [resp({ jobname: "issue_4549_host_push_reconcile", consecutive_bad: 2, bad: 2, last_status: null, last_error: "Timeout of 5000 ms reached" })],
    null, [], null,
  );
  assertEquals(v.status, "down");
});
