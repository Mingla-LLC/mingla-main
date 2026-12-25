// Issue #4943 B1 — the repo's cron registry contract matches the migrations that seed it.
//
// docs/contracts/cron-registry.json lists every production pg_cron job by name.
// 20290309204943 seeds public.ops_cron_registry with production as read on
// 2026-12-20; 20290309214943 swaps the broken hourly calendar reminder for three
// inactive ones. After both, the table must equal the contract, and every live
// job must be owned by a migration that names it. The live side (cron.job vs
// the table, both ways) is issue_4943_b1_cron_registry.implementor.pg17.test.sql.
//
// MINGLA-INVARIANT: I-4943-B-CLASS-C-KEEPS-CLOCK | issue #4943 | every class C (time-based) job in the cron registry has a schedule and is owned by a migration that schedules it by name; step B never turns a class C clock into a trigger-only job.
//
// FAILS-ON-REVERT: delete either migration, or drop a job from the contract or a
// seed, and the seed/contract comparison below fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

type Job = {
  jobname: string; schedule: string; active: boolean; class: string; money: boolean;
  owner_migration: string; status: string;
};

const dir = new URL("../", import.meta.url);
const contract = JSON.parse(
  Deno.readTextFileSync(new URL("../../../docs/contracts/cron-registry.json", import.meta.url)),
) as { jobs: Job[] };
const m1 = Deno.readTextFileSync(new URL("20290309204943_issue_4943_cron_registry_and_response_health.sql", dir));
const m2 = Deno.readTextFileSync(new URL("20290309214943_issue_4943_adopt_unowned_cron_jobs.sql", dir));
// Follow-up registrations for jobs other issues added after the seed (each a single registry upsert).
const followUps = [
  "20290309224943_issue_4943_register_card_links_audit.sql",
  // #4569: the sign-in code ledger purge job, registered by the migration that schedules it.
  "20290309234569_issue_4569_otp_send_caps.sql",
  // #4912: the three daily Explorer report jobs, registered by the migration that schedules them.
  "20290310004912_issue_4912_city_event_report.sql",
  // #4969: chat-file-verify-retry, registered by the migration that schedules it.
  "20290310054969_issue_4969_chat_files.sql",
  // #4912: the hourly new-explorer nudge job, registered by the migration that schedules it.
  "20290311004912_issue_4912_explorer_save_nudge.sql",
  // #4943 B3: new schedules for the snapshot cleanup and history purge; observer retired (D-9).
  "20290311004943_issue_4943_b3_cron_trims.sql",
  // #4943 dead-feature removal: leaderboard presence and tag-along jobs retired with their tables.
  "20290311014943_issue_4943_dead_features_m1.sql",
  // #4943 B5: the minute search job now owned by the scoped (dirty) reconcile, and the nightly full sweep.
  "20290311034943_issue_4943_b5_public_search_dirty.sql",
  // #4847: the minutely People cache refresh, registered by the migration that schedules it.
  "20290312104847_issue_4847_people_one_screen.sql",
  // #4943 B8: the two due-guarded jobs' commands now live in the guard migration (schedule unchanged).
  "20290314104943_issue_4943_b8_due_guards.sql",
  // #4943 B7a: the two wake-guarded jobs' commands now live in the B7a migration (schedule unchanged).
  "20290314114943_issue_4943_b7a_wake_ops.sql",
  // #4943 B7b [TEST-MOD-APPROVED #4943]: the rescore sweep and thumbs kicker commands now live in the B7b migration (schedules unchanged).
  "20290314124943_issue_4943_b7b_wake_places.sql",
  // #4943 B7c [TEST-MOD-APPROVED #4943]: the wake-guarded call AI job's command now lives in the B7c migration (schedule unchanged).
  "20290314134943_issue_4943_b7c_wake_sends.sql",
  // #4943 B13: cleanup-old-notifications' command now silences its broadcasts; B13 owns it.
  "20290315104943_issue_4943_b13_notifications_broadcast.sql",
  // #4962: the 5-minute deliverability evaluator, registered by the migration that schedules it.
  "20290315144962_issue_4962_email_deliverability_cron.sql",
  // #4931: the one-minute push sweep, registered by the migration that schedules it.
  "20290317104931_issue_4931_push_sender.sql",
  // #5023: the 15-minute City report job, registered by the migration that schedules it.
  "20290320004023_issue_5023_city_report.sql",
  // #4931: three daily reminders now go from the minute runner, at a time the team picks; their jobs are retired.
  "20290321024931_issue_4931_alert_times.sql",
].map((f) => Deno.readTextFileSync(new URL(f, dir)));

function seedRows(sql: string): Job[] {
  const block = sql.slice(sql.indexOf("INSERT INTO public.ops_cron_registry"));
  const re = /\('([^']+)', '([^']+)', (true|false), '([ABCD])', (true|false), '([^']+)', '(live|pending)'\)/g;
  return [...block.matchAll(re)].map((m) => ({
    jobname: m[1], schedule: m[2], active: m[3] === "true", class: m[4], money: m[5] === "true",
    owner_migration: m[6], status: m[7],
  }));
}

Deno.test("B1-C1 seeds after both migrations equal the contract, field by field", () => {
  const removed = [...m2.matchAll(/DELETE FROM public\.ops_cron_registry WHERE jobname = '([^']+)'/g)].map((m) => m[1]);
  assertEquals(removed, ["notify-calendar-reminder-hourly"]);
  const after = new Map<string, Job>();
  for (const j of seedRows(m1)) after.set(j.jobname, j);
  for (const r of removed) after.delete(r);
  for (const j of seedRows(m2)) if (!after.has(j.jobname)) after.set(j.jobname, j);
  // TEST-MOD-APPROVED #4943 (B3 / dead-feature removal): a follow-up may also retire a job,
  // by a literal `DELETE FROM public.ops_cron_registry WHERE jobname = '<name>'` at the start of a
  // line (a rollback note in a comment does not count).
  for (const f of followUps) {
    for (const j of seedRows(f)) after.set(j.jobname, j);
    for (const m of f.matchAll(/^DELETE FROM public\.ops_cron_registry WHERE jobname = '([^']+)'/gm)) after.delete(m[1]);
  }
  const sorted = [...after.values()].sort((a, b) => (a.jobname < b.jobname ? -1 : 1));
  assertEquals(sorted, contract.jobs);
  assert(seedRows(m1).length >= 117, "part 1 seeds every production job (116 live + 1 pending)");
});

Deno.test("B1-C2 every live job is owned by a migration file that names it", () => {
  const seen = new Set<string>();
  for (const j of contract.jobs) {
    assert(!seen.has(j.jobname), `duplicate ${j.jobname}`);
    seen.add(j.jobname);
    if (j.status !== "live") continue;
    let text = "";
    try {
      text = Deno.readTextFileSync(new URL(j.owner_migration, dir));
    } catch {
      throw new Error(`${j.jobname}: owner migration ${j.owner_migration} is not in supabase/migrations`);
    }
    assert(text.includes(`'${j.jobname}'`), `${j.jobname}: ${j.owner_migration} does not name it`);
  }
});

Deno.test("B1-C3 class C keeps a clock (I-4943-B-CLASS-C-KEEPS-CLOCK)", () => {
  const classC = contract.jobs.filter((j) => j.class === "C");
  assert(classC.length >= 40, `expected the time-based jobs, found ${classC.length}`);
  for (const j of classC) assert(/^\S+( \S+){4}$/.test(j.schedule), `${j.jobname} has a five-field schedule`);
});

Deno.test("B1-C4 the 12 unowned jobs are owned now, and the reminders start switched off", () => {
  const adopted = [
    "cleanup-old-notifications", "notify-holiday-reminder-daily",
    "compute-engagement-scores-weekly", "notify-birthday-reminder-daily",
    "orch_0558_match_telemetry_purge", "issue_4402_gig_timers",
    "issue_4847_gmail_backfill", "issue_4847_gmail_renew",
  ];
  // TEST-MOD-APPROVED #4943: the dead-feature removal (20290311014943) retires the two adopted
  // jobs that only tended dropped tables; they must be out of the contract and still be adopted
  // by name in 20290309214943 (history), not silently lost.
  // #4931: notify-lifecycle-daily is retired too: the minute runner sends it at the time the team picks.
  for (const n of ["cleanup-stale-leaderboard-presence", "expire-tag-along-requests", "notify-lifecycle-daily"]) {
    assert(!contract.jobs.some((x) => x.jobname === n), `${n} is retired from the contract`);
    assert(m2.includes(`'${n}'`), `${n} is still named by the adoption migration`);
  }
  for (const n of adopted) {
    const j = contract.jobs.find((x) => x.jobname === n);
    assert(j, `${n} is in the contract`);
    // #4943 B13 changed cleanup-old-notifications' command and took ownership of it.
    assertEquals(j.owner_migration, n === "cleanup-old-notifications"
      ? "20290315104943_issue_4943_b13_notifications_broadcast.sql"
      : "20290309214943_issue_4943_adopt_unowned_cron_jobs.sql");
  }
  for (const t of ["tomorrow", "today", "feedback"]) {
    const j = contract.jobs.find((x) => x.jobname === `notify-calendar-reminder-${t}`);
    assert(j && j.active === false, `notify-calendar-reminder-${t} starts inactive`);
    assert(m2.includes(`"reminderType": "${t}"`), `${t} job sends reminderType ${t}`);
  }
  assert(!contract.jobs.some((x) => x.jobname === "notify-calendar-reminder-hourly"), "the broken hourly job is gone");
  const code = (m1 + m2).replace(/--.*$/gm, "");
  const vaultReads = code.replace(/decrypted_secret(\s|\\n)+from(\s|\\n)+vault\.decrypted_secrets/gi, "");
  assert(!/decrypted_secret/i.test(vaultReads), "secrets only by Vault name");
  assert(!/\bEXECUTE\s+(?!FUNCTION|ON)/i.test(code), "no dynamic SQL");
});
