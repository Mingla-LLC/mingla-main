#!/usr/bin/env bash
# MINGLA-INVARIANT: I-REPLAY-TESTS-RUN-WITH-SCHEDULED-JOBS-PAUSED | issue #4943 | the migration replay job pauses pg_cron before the first migration and fails if any scheduled job ran, so a job can never deadlock with a SQL suite.
#
# The replay database is a real Supabase Postgres, so pg_cron started every job the migrations schedule (428 starts in
# one run) while the SQL suites held strong table locks. Whichever job landed at the wrong moment deadlocked with
# whichever suite was running, and an unrelated pull request failed (#5009, #5014).
#
# Pausing uses pg_cron's own switch. It changes no cron.job row, so suites that check a job's schedule, command or
# active flag see exactly what production has. A suite that needs a job's work calls the job's function itself.
#
#   scheduled-jobs-paused.sh pause    before the migrations: switch job launching off and prove that it is off
#   scheduled-jobs-paused.sh verify   after the last suite: still off, and no job ran
#
# Connects with the standard PG* variables as supabase_admin: `postgres` is not a superuser in this image.
set -euo pipefail

query() { psql -X -h "${PGHOST:-localhost}" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -Atc "$1"; }

case "${1:-}" in
  pause)
    query "ALTER SYSTEM SET cron.launch_active_jobs = off" >/dev/null
    query "SELECT pg_reload_conf()" >/dev/null
    for _ in $(seq 1 20); do
      if [ "$(query "SHOW cron.launch_active_jobs")" = "off" ]; then
        echo "scheduled jobs are paused"
        exit 0
      fi
      sleep 0.5
    done
    echo "::error::pg_cron did not pause: cron.launch_active_jobs is still on"
    exit 1
    ;;
  verify)
    state="$(query "SHOW cron.launch_active_jobs")"
    jobs="$(query "SELECT count(*) FROM cron.job WHERE active")"
    ran="$(query "SELECT count(*) FROM cron.job_run_details")"
    if [ "$jobs" -lt 1 ]; then
      echo "::error::no active scheduled job exists in the replayed database, so this check proves nothing"
      exit 1
    fi
    if [ "$state" != "off" ] || [ "$ran" -ne 0 ]; then
      echo "::error::scheduled jobs were not paused for the whole run (switch: $state, job runs recorded: $ran)"
      query "SELECT j.jobname, count(*) FROM cron.job_run_details d LEFT JOIN cron.job j USING (jobid) GROUP BY 1 ORDER BY 2 DESC LIMIT 10"
      exit 1
    fi
    echo "no scheduled job ran ($jobs active jobs stayed paused)"
    ;;
  *)
    echo "usage: $0 pause|verify" >&2
    exit 2
    ;;
esac
