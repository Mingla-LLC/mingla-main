// #2290 [ticket buyers never reach a brand's contact book] — TESTER ADVERSARIAL suite.
//
// Independent of the implementor's happy-path suite
// (`issue-2290-brand-person-ingest-cron.test.mjs`, T-1…T-10), which pins the
// INSTANCE by string shape (job name, the `*/5` literal, the vault bearer, no
// literal JWT, unschedule-appears-before-schedule, additive-only) and the CLASS
// by two states of the real repo (green with the migration, red without it).
//
// This suite attacks angles that suite cannot see:
//
//   A-1  ATOMICITY.   T-4 proves only that the unschedule TEXT precedes the
//                     schedule TEXT. It never proves they COMMIT together. The
//                     unschedule-then-schedule idiom is not atomic in the
//                     general case: interpose a COMMIT and a failure of the
//                     schedule half leaves production with NO ingest worker at
//                     all — strictly worse than the bug #2290 fixed, and
//                     invisible to every string assertion in T-1…T-10.
//   A-2  IDEMPOTENCY BY PARSE. T-4's `indexOf("cron.schedule(\n  '<JOB>'")` is
//                     whitespace-exact. This re-derives the same guarantee by
//                     parsing NAMES out of the statement stream, so the
//                     invariant survives reformatting, and asserts it for EVERY
//                     scheduled name rather than one hardcoded one.
//   A-3  REPLAY.      The migration is *claimed* idempotent. Prove it by
//                     replaying the real file twice through the guard's own
//                     schedule/unschedule model: two parsed schedule calls must
//                     collapse to exactly ONE live job pointing at exactly ONE
//                     function. (This is the defect filed as #2297 against
//                     #1770's non-idempotent sibling; #2290 must not share it.)
//   A-4  TOP-LEVEL.   The guard credits a `cron.schedule` that can never
//                     execute — one nested in a dead conditional branch. That
//                     is demonstrated here, and #2290's own schedule is pinned
//                     at statement top level, the only form the model reads
//                     faithfully.
//   A-5  DYNAMIC UNSCHEDULE. `cronReachability` COUNTS but does not APPLY a
//                     non-literal `cron.unschedule(...)`. A future migration
//                     that permanently kills this job that way would leave the
//                     gate green and the worker dark — the exact failure mode
//                     #2290 exists to prevent. Demonstrated, then frozen as a
//                     tripwire on the repo-wide count.
//   A-6  FAIL-CLOSED HALF. The dependency block RAISEs EXCEPTION on a missing
//                     extension but only RAISEs NOTICE on an unseeded vault.
//                     Pin which half is which: downgrading the fatal half would
//                     silently register a job that can never authenticate.
//   A-7  STALE EXEMPTION. Prove an allowlist entry matching nothing FAILS the
//                     gate, so HAND_KICKED cannot quietly widen.
//   A-8  LAUNDERING.  Prove a dark worker whose only invoker is ITSELF dark is
//                     still reported — the negative case for the closure.
//
// Anti-vacuity throughout (#2113): every parse asserts it found something
// before asserting a property of it. A-1…A-4 all fail if the cron.schedule
// block is deleted.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyze,
  cronReachability,
  stripSqlComments,
  loadMigrations,
} from "../issue-2290-queue-worker-has-cron-caller.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const MIGRATION_FILE =
  "supabase/migrations/20270423002290_issue_2290_brand_person_ingest_cron.sql";
const MIGRATION = path.join(REPO_ROOT, MIGRATION_FILE);

const JOB = "issue_2290_brand_person_ingest_worker";
const FN = "brand-person-ingest-worker";

function migrationSql() {
  assert.ok(
    fs.existsSync(MIGRATION),
    `${MIGRATION_FILE} must exist — without it the ingest worker has no caller`,
  );
  return fs.readFileSync(MIGRATION, "utf8");
}

/** Offsets of every `cron.<verb>(` call and the first single-quoted argument. */
function cronCalls(cleanSql) {
  const out = [];
  for (const m of cleanSql.matchAll(
    /\bcron\.(schedule|unschedule)\s*\(\s*'([^']*)'/gi,
  )) {
    out.push({ verb: m[1].toLowerCase(), name: m[2], at: m.index });
  }
  return out;
}

/** Spans of every `DO $tag$ … $tag$` block, so nesting can be detected. */
function doBlockSpans(sql) {
  const spans = [];
  for (const m of sql.matchAll(/\bDO\s*(\$[A-Za-z_]*\$)/gi)) {
    const tag = m[1];
    const bodyStart = m.index + m[0].length;
    const end = sql.indexOf(tag, bodyStart);
    if (end !== -1) spans.push([m.index, end + tag.length]);
  }
  return spans;
}

// ── A-1  ATOMICITY ──────────────────────────────────────────────────────────

test("A-1 the unschedule and the schedule COMMIT together — no interposed COMMIT", () => {
  const clean = stripSqlComments(migrationSql());

  const begin = clean.search(/\bBEGIN\s*;/i);
  const commit = clean.search(/\bCOMMIT\s*;/i);
  assert.ok(
    begin !== -1,
    "the migration must open an explicit transaction (BEGIN;)",
  );
  assert.ok(
    commit !== -1,
    "the migration must close its transaction (COMMIT;)",
  );

  const calls = cronCalls(clean);
  const unsched = calls.find((c) => c.verb === "unschedule" && c.name === JOB);
  const sched = calls.find((c) => c.verb === "schedule" && c.name === JOB);
  assert.ok(unsched, `must cron.unschedule('${JOB}') before rescheduling it`);
  assert.ok(
    sched,
    `must cron.schedule('${JOB}') — anti-vacuity for this whole file`,
  );

  // Both halves inside the SAME transaction.
  assert.ok(
    begin < unsched.at && sched.at < commit,
    "both the unschedule and the schedule must sit inside the BEGIN…COMMIT pair",
  );

  // And nothing commits BETWEEN them. If it did, a failure of the schedule half
  // would leave the unschedule durable: production keeps NO ingest worker, the
  // queue silently refills, and every string assertion in T-1…T-10 still passes.
  const between = clean.slice(unsched.at, sched.at);
  assert.doesNotMatch(
    between,
    /\b(COMMIT|END)\s*;/i,
    "no COMMIT/END may separate the unschedule from the schedule — the pair is only " +
      "safe because it is atomic. Splitting it makes a mid-failure leave the job MISSING.",
  );
});

// ── A-2  IDEMPOTENCY, DERIVED BY PARSE ──────────────────────────────────────

test("A-2 every scheduled job name is unscheduled-if-exists first (whitespace-independent)", () => {
  const clean = stripSqlComments(migrationSql());
  const calls = cronCalls(clean);

  const scheduled = calls.filter((c) => c.verb === "schedule");
  assert.ok(
    scheduled.length > 0,
    "anti-vacuity: the migration must schedule at least one job",
  );
  assert.deepEqual(
    [...new Set(scheduled.map((c) => c.name))],
    [JOB],
    "this migration may register exactly one job, and it must be the ingest worker's",
  );

  for (const s of scheduled) {
    const guard = calls.find(
      (c) => c.verb === "unschedule" && c.name === s.name && c.at < s.at,
    );
    assert.ok(
      guard,
      `cron.schedule('${s.name}') has no preceding cron.unschedule('${s.name}'). ` +
        "Re-applying the migration could then leave a duplicate job. This is the " +
        "defect filed as #2297 against #1770's export worker; #2290 must not share it.",
    );
  }
});

// ── A-3  REPLAY: APPLY IT TWICE ─────────────────────────────────────────────

test("A-3 replaying the migration twice yields exactly ONE job and ONE target", () => {
  const sql = migrationSql();
  const twice = cronReachability([
    { file: "0001_first_apply.sql", sql },
    { file: "0002_second_apply.sql", sql },
  ]);

  assert.equal(
    twice.scheduleCalls,
    2,
    "anti-vacuity: both replayed copies must actually have been parsed",
  );
  assert.equal(
    twice.jobs.size,
    1,
    "a second apply must not add a second job — that is exactly #2297's defect",
  );
  assert.deepEqual(
    twice.jobs.get(JOB),
    [FN],
    `the one job must still post only to ${FN}`,
  );
  assert.deepEqual([...twice.functions], [FN]);
});

// ── A-4  THE SCHEDULE MUST BE ABLE TO RUN ───────────────────────────────────

test("A-4 the guard credits an unreachable schedule, so #2290's must be top-level", () => {
  // First, the hole: a cron.schedule nested in a branch that provably never
  // executes still satisfies the gate. The model is textual; it does not
  // evaluate plpgsql control flow.
  const deadBranch = cronReachability([
    {
      file: "dead.sql",
      sql:
        `DO $$ BEGIN IF FALSE THEN PERFORM cron.schedule('${JOB}','*/5 * * * *', ` +
        `$c$ SELECT net.http_post(url := 'https://x/functions/v1/${FN}'); $c$); END IF; END $$;`,
    },
  ]);
  assert.equal(
    deadBranch.functions.has(FN),
    true,
    "documents the guard's optimism: a schedule that can never execute is still credited. " +
      "If this ever flips, the model learned control flow and this note can be dropped.",
  );

  // Therefore #2290's own schedule must be a top-level statement, which is the
  // only form the model reads faithfully.
  const sql = migrationSql();
  const clean = stripSqlComments(sql);
  const sched = cronCalls(clean).find(
    (c) => c.verb === "schedule" && c.name === JOB,
  );
  assert.ok(sched, `anti-vacuity: cron.schedule('${JOB}') must be present`);

  const raw = sql.indexOf(`cron.schedule(`);
  assert.ok(
    raw !== -1,
    "anti-vacuity: the raw file must contain the schedule call",
  );
  for (const [start, end] of doBlockSpans(sql)) {
    assert.ok(
      raw < start || raw > end,
      "cron.schedule must NOT be nested inside a DO block. Nested in a conditional it " +
        "may never execute, and this gate would still report the worker scheduled.",
    );
  }
});

// ── A-5  DYNAMIC UNSCHEDULE IS A BLIND SPOT — FREEZE IT ─────────────────────

test("A-5 a non-literal cron.unschedule is NOT modelled — frozen as a tripwire", () => {
  const sched =
    `SELECT cron.schedule('${JOB}','*/5 * * * *', ` +
    `$c$ SELECT net.http_post(url := 'https://x/functions/v1/${FN}'); $c$);`;

  // A literal unschedule IS applied — control, proving the model works at all.
  const literal = cronReachability([
    { file: "a.sql", sql: sched },
    { file: "b.sql", sql: `SELECT cron.unschedule('${JOB}');` },
  ]);
  assert.equal(
    literal.functions.has(FN),
    false,
    "a literal unschedule must remove the job from the model",
  );

  // A dynamic one is counted but NOT applied → the worker would be dark in
  // production while this gate stayed green.
  const dynamic = cronReachability([
    { file: "a.sql", sql: sched },
    {
      file: "b.sql",
      sql: `SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = '${JOB}';`,
    },
  ]);
  assert.equal(
    dynamic.dynamicUnschedules,
    1,
    "the dynamic unschedule must at least be COUNTED",
  );
  assert.equal(
    dynamic.functions.has(FN),
    true,
    "documents the blind spot: a dynamic unschedule does not remove the job from the model",
  );

  // [TEST-MOD-APPROVED #1777] Freeze the repo-wide count. Every one,
  // including #1777's same-transaction pair, is the unschedule-then-reschedule
  // idiom, where the reschedule restores the entry.
  // [TEST-MOD-APPROVED #3697] Wave 0 D10-1 purge job uses the same idiom (+1 → 7).
  // [TEST-MOD-APPROVED #3697] Wave 2 hourly spend-sync cron uses the same idiom (+1 → 8).
  // [TEST-MOD-APPROVED #3720] Wave 3 Drive binding provisioner uses the same idiom (+1 → 9).
  // [TEST-MOD-APPROVED #3872] Discount maintenance atomically removes any
  // stale job before restoring the same named job in the same migration (+1 → 10).
  // [TEST-MOD-APPROVED #3697] The airtight ads release adds three guarded
  // unschedule-then-reschedule pairs: conversion retry, creative archival, and
  // audience sync (+3 → 13). Prove each pair before accepting the combined count.
  // [TEST-MOD-APPROVED #4063] The buyer-message migration atomically removes
  // and restores the existing reminder job (+1 → 14).
  // [TEST-MOD-APPROVED #4111] The enquiry crons (auto-resolve, nudge, guest
  // digest) are installed idempotently: one dynamic unschedule of exactly those
  // three names, then the three schedules, in one DO block (+1 → 15). Proven
  // below like the #3697 pairs.
  // [TEST-MOD-APPROVED #4114] The chat media migration removes any existing
  // issue_4114_chat_media_cleanup job and reschedules it in the same DO block (+1 → 16).
  const issue3697Pairs = [
    {
      file: "supabase/migrations/20271213023697_issue_3697_conversion_retry.sql",
      job: "issue_3697_ad_conversion_retry_hourly",
    },
    {
      file: "supabase/migrations/20271213033697_issue_3697_stage_reporting_and_creative_tags.sql",
      job: "issue_3697_archive_expired_ad_creatives",
    },
    {
      file: "supabase/migrations/20271213043697_issue_3697_audiences.sql",
      job: "issue_3697_ad_audience_sync_daily",
    },
    {
      file: "supabase/migrations/20271230034114_issue_4114_chat_media.sql",
      job: "issue_4114_chat_media_cleanup",
    },
  ];
  // [TEST-MOD-APPROVED #3872] Creator/payee maintenance adds two reviewed
  // same-transaction unschedule-then-reschedule pairs (+2; with #4111 and
  // #4114 from main the total is 18). Both pairs are proven in the loop below.
  const issue3872Pairs = [
    {
      file: "supabase/migrations/20271221003872_issue_3872_r2_payee_reversal_and_payout.sql",
      job: "issue_3872_payee_payout_sweep",
    },
    {
      file: "supabase/migrations/20271224003872_issue_3872_r3_foundation.sql",
      job: "issue_3872_creator_media_reaper",
    },
  ];
  // #4238 wave 2: the hourly list-audience removals job removes any existing
  // job of the same name and reschedules it in the same DO block (+1 → 19).
  // Proven in the loop below like the pairs above.
  const issue4238Pairs = [
    {
      file: "supabase/migrations/20280318004238_issue_4238_ad_list_audiences.sql",
      job: "issue_4238_ad_list_audience_removals_hourly",
    },
  ];
  for (const { file, job } of [...issue3697Pairs, ...issue3872Pairs, ...issue4238Pairs]) {
    const sql = stripSqlComments(
      fs.readFileSync(path.join(REPO_ROOT, file), "utf8"),
    );
    const unschedule = sql.search(
      /cron\.unschedule\s*\(\s*[a-z_][a-z0-9_]*\s*\)/i,
    );
    const schedule = sql.search(
      new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"),
    );
    assert.ok(
      unschedule >= 0,
      `${file} must dynamically unschedule its existing job`,
    );
    assert.ok(
      schedule > unschedule,
      `${file} must reschedule ${job} after the dynamic unschedule`,
    );
    assert.doesNotMatch(
      sql.slice(unschedule, schedule),
      /\bCOMMIT\s*;/i,
      `${file} must keep the unschedule and reschedule in one transaction`,
    );
  }
  {
    const file = "supabase/migrations/20271222004111_issue_4111_enquiry_notifications_and_subscribe.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const unschedule = sql.search(/cron\.unschedule\s*\(\s*jobname\s*\)/i);
    assert.ok(unschedule >= 0, `${file} must dynamically unschedule its own jobs`);
    for (const job of ["issue_4111_enquiry_auto_resolve", "issue_4111_enquiry_nudge", "issue_4111_enquiry_guest_digest"]) {
      const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
      assert.ok(schedule > unschedule, `${file} must reschedule ${job} after the dynamic unschedule`);
      assert.doesNotMatch(sql.slice(unschedule, schedule), /\bCOMMIT\s*;/i, `${file} must keep ${job}'s unschedule and reschedule in one transaction`);
    }
  }
  // [TEST-MOD-APPROVED #4271] Door card payments add two guarded
  // unschedule-then-reschedule pairs, each inside its own DO block: the
  // every-minute pay code sweep (issue_4271_door_pay_code_sweep) and the
  // five-minute unfinished Tap to Pay sweep (issue_4271_door_tap_unfinished_sweep)
  // (+2 → 21). A literal cron.unschedule('<name>') would raise when the job does
  // not exist yet, so the jobid lookup stays. Each job's own unschedule is proven
  // to sit in the same DO block, just before its reschedule.
  {
    const file = "supabase/migrations/20280404004271_issue_4271_door_pay.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    for (const job of ["issue_4271_door_pay_code_sweep", "issue_4271_door_tap_unfinished_sweep"]) {
      const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
      assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
      const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
      assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
      const between = sql.slice(lookup, schedule);
      assert.match(
        between,
        /cron\.unschedule\s*\(\s*v_job_id\s*\)/i,
        `${file} must remove only the ${job} it looked up`,
      );
      assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
    }
  }
  // [TEST-MOD-APPROVED #4334] The Google coordinate refresh removes any existing
  // places-coordinate-refresh-daily job by id (pg_cron's by-name form only sees the
  // caller's own jobs, so a re-apply by another superuser would fail) and
  // reschedules it in the same transaction (+1 → 22). Proven here like the pairs above.
  {
    const file = "supabase/migrations/20280521004334_issue_4334_google_places.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const job = "places-coordinate-refresh-daily";
    const unschedule = sql.search(/cron\.unschedule\s*\(\s*jobid\s*\)/i);
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(unschedule >= 0 && lookup > unschedule, `${file} must remove only ${job}, looked up by name`);
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after removing it`);
    assert.doesNotMatch(sql.slice(unschedule, schedule), /\bCOMMIT\s*;/i, `${file} must keep the unschedule and reschedule in one transaction`);
  }
  // #4273: the daily SMS price refresh adds one guarded unschedule-then-
  // reschedule pair in its own DO block (issue_4273_sms_price_refresh)
  // (+1 → 23, after #4334). Its unschedule is proven to sit just before its reschedule.
  {
    const file = "supabase/migrations/20280522004273_issue_4273_sms_unpriced_country_skips.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const job = "issue_4273_sms_price_refresh";
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
    const between = sql.slice(lookup, schedule);
    assert.match(between, /cron\.unschedule\s*\(\s*v_job_id\s*\)/i, `${file} must remove only the ${job} it looked up`);
    assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
  }
  // #4339 calendar sync: the Book a call calendar sync is one guarded
  // unschedule-then-reschedule pair in its own DO block
  // (issue_4339_book_call_calendar_sync, every 5 minutes) (+1 → 24, after #4334 and #4273). The jobid
  // lookup stays for the same reason as #4271's.
  {
    const file = "supabase/migrations/20280520004339_issue_4339_book_a_call_leads.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const job = "issue_4339_book_call_calendar_sync";
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
    const between = sql.slice(lookup, schedule);
    assert.match(between, /cron\.unschedule\s*\(\s*v_job\s*\)/i, `${file} must remove only the ${job} it looked up`);
    assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
  }
  // [TEST-MOD-APPROVED #3355] The weekly Ari gap digest is one guarded
  // unschedule-then-reschedule pair in its own DO block
  // (issue_3355_ari_gap_weekly_digest) (+1 → 25, after #4339). Proven here like #4339's.
  {
    const file = "supabase/migrations/20280702073355_issue_3355_ari_gap_logging.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const job = "issue_3355_ari_gap_weekly_digest";
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
    const between = sql.slice(lookup, schedule);
    assert.match(between, /cron\.unschedule\s*\(\s*v_job\s*\)/i, `${file} must remove only the ${job} it looked up`);
    assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
  }
  // [TEST-MOD-APPROVED #4402] The gig payment reconcile job is one guarded
  // unschedule-then-reschedule pair in its own DO block
  // (issue_4402_gig_payment_reconcile, every 15 minutes) (+1 → 26, after #3355). Proven here like #3355's.
  {
    const file = "supabase/migrations/20280702204402_issue_4402_gig_payment_capture.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const job = "issue_4402_gig_payment_reconcile";
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
    const between = sql.slice(lookup, schedule);
    assert.match(between, /cron\.unschedule\s*\(\s*v_job\s*\)/i, `${file} must remove only the ${job} it looked up`);
    assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
  }
  // #4452 forms and leads: three guarded unschedule-then-reschedule pairs, each
  // looked up by name and rescheduled in the same DO block
  // (issue_4452_forms_retention daily, issue_4452_forms_automation_sender every
  // 5 minutes, leads-reconcile daily) (+3 → 29, after #4402). Proven here like #4402's.
  for (const [file, job] of [
    ["supabase/migrations/20280712024452_issue_4452_automations.sql", "issue_4452_forms_retention"],
    ["supabase/migrations/20280712024452_issue_4452_automations.sql", "issue_4452_forms_automation_sender"],
    ["supabase/migrations/20280712044452_issue_4452_leads.sql", "leads-reconcile"],
  ]) {
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const lookup = sql.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0, `${file} must look up ${job} by name before removing it`);
    const schedule = sql.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(schedule > lookup, `${file} must reschedule ${job} after looking it up`);
    const between = sql.slice(lookup, schedule);
    assert.match(between, /cron\.unschedule\s*\(\s*v_job\s*\)/i, `${file} must remove only the ${job} it looked up`);
    assert.equal((between.match(/cron\.unschedule/gi) ?? []).length, 1, `${file} must remove exactly one job between ${job}'s lookup and reschedule`);
    assert.doesNotMatch(between, /\bCOMMIT\s*;|\bEND\s*\$cron\$/i, `${file} must keep ${job}'s unschedule and reschedule in one DO block`);
  }
  // #4571 W6c/W6d cadence sweep (+3 → 32): every dynamic unschedule removes only
  // issue_4571_crm_cadence_sweep, looked up by name. (1) W6c's guarded
  // unschedule-then-reschedule; (2) crm_cadence_sweep_configure's Off switch,
  // which Dry run / On reschedules (the sweep ships OFF by design, the Mac
  // script runs until cutover); (3) W6d's ship-state removal so it ships
  // unscheduled. Proven here so a different job can never slip in.
  {
    const job = "issue_4571_crm_cadence_sweep";
    const w6c = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT,
      "supabase/migrations/20281130084571_issue_4571_w6c_cadence_sweep.sql"), "utf8"));
    const lookup = w6c.search(new RegExp(`WHERE\\s+jobname\\s*=\\s*'${job}'`, "i"));
    const schedule = w6c.search(new RegExp(`cron\\.schedule\\s*\\(\\s*'${job}'`, "i"));
    assert.ok(lookup >= 0 && schedule > lookup, `W6c must look up ${job} by name, then reschedule it`);
    assert.equal((w6c.slice(lookup, schedule).match(/cron\.unschedule/gi) ?? []).length, 1, `W6c must remove exactly ${job} between lookup and reschedule`);
    const w6d = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT,
      "supabase/migrations/20281130094571_issue_4571_w6d_rework.sql"), "utf8"));
    const calls = w6d.match(/cron\.unschedule\([^;]*;/gi) ?? [];
    assert.equal(calls.length, 2, "W6d must have exactly its two sweep unschedules");
    for (const c of calls) assert.match(c, new RegExp(`jobname\\s*=\\s*'${job}'`, "i"), `W6d may only unschedule ${job}`);
  }
  // [TEST-MOD-APPROVED #4931] +1 → 37: 20290321024931 takes three daily jobs off their own
  // timers and gives them to push_timers_tick_v1, which the every-minute
  // issue_4383_communications_due job runs, so the Push page can move their time. Not a
  // permanent kill: proven here that only those three go, that the tick still starts each
  // one, that the minute job runs the tick, and that all of it is one transaction.
  {
    const file = "supabase/migrations/20290321024931_issue_4931_alert_times.sql";
    const sql = stripSqlComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
    const removals = sql.match(/cron\.unschedule\([^;]*;/gi) ?? [];
    assert.equal(removals.length, 1, `${file} must have exactly one unschedule`);
    assert.deepEqual(
      (removals[0].match(/'[^']+'/g) ?? []).sort(),
      ["'brand-site-plan-reminders'", "'issue_3200_stripe_kyc_stall_reminder'", "'notify-lifecycle-daily'"],
      `${file} may only remove these three jobs`,
    );
    const tick = sql.slice(sql.search(/FUNCTION public\.push_timers_tick_v1/i));
    for (const start of ["/functions/v1/stripe-kyc-stall-reminder", "/functions/v1/notify-lifecycle", "public.brand_site_plan_reminder_sweep()"]) {
      const at = tick.indexOf(start);
      assert.ok(at >= 0 && at < tick.search(/\n(END\s*)?\$\$/), `${file}: the tick must still start ${start}`);
    }
    assert.match(sql, /PERFORM public\.push_timers_tick_v1\(/i, `${file} must run the tick from the minute job`);
    assert.doesNotMatch(sql.slice(0, sql.indexOf(removals[0])), /\bCOMMIT\s*;/i, `${file} must do it in one transaction`);
  }
  // A NEW one must force a human to confirm it is not a permanent kill.
  const repo = cronReachability(loadMigrations());
  assert.ok(
    repo.scheduleCalls > 0,
    "anti-vacuity: the repo scan must parse real migrations",
  );
  assert.equal(
    repo.dynamicUnschedules,
    // [TEST-MOD #4847] +3, all confirmed re-schedulable: M10 unschedules then reschedules the outreach runner;
    // M42 and M43 (the same crm_call_schedule_set, redefined) drop the #4571 sweep only when a person switches the
    // call schedule off and schedule it again when it is switched on.
    // [TEST-MOD-APPROVED #4943] +1: B1 (20290309214943) unschedules the broken notify-calendar-reminder-hourly by
    // jobid and, in the same DO block, schedules notify-calendar-reminder-tomorrow/today/feedback against the same
    // function, so the worker keeps cron callers (reviewed; not a permanent kill).
    // #4931's +1 is proven in its own block above.
    37,
    "the number of unmodelled dynamic cron.unschedule calls changed. Each one is a place " +
      "where this gate cannot see a job being removed. Confirm the new call is the " +
      "unschedule-then-reschedule idiom (and not a permanent removal of a live worker) " +
      "before updating this number.",
  );
});

// ── A-6  THE FAIL-CLOSED HALF MUST STAY FAIL-CLOSED ─────────────────────────

test("A-6 missing extensions are FATAL; an unseeded vault is advisory and says so", () => {
  const clean = stripSqlComments(migrationSql());
  const flat = clean.replace(/\s+/g, " ");

  // Fail-closed half: no cron/net/vault namespace => the migration must ABORT.
  assert.match(
    flat,
    /IF to_regnamespace\('cron'\) IS NULL OR to_regnamespace\('net'\) IS NULL OR to_regnamespace\('vault'\) IS NULL THEN RAISE EXCEPTION/,
    "the dependency check must RAISE EXCEPTION. Downgraded to a NOTICE it would register " +
      "a job whose http_post can never resolve, and the migration would report success.",
  );

  // Advisory half: an unseeded vault must NOT abort, but must not be silent either.
  const advisories = [...clean.matchAll(/RAISE NOTICE '([^']*)'/g)].map(
    (m) => m[1],
  );
  assert.equal(
    advisories.length,
    2,
    "both vault secrets must have an advisory",
  );
  for (const [secret, text] of [
    ["supabase_url", advisories[0]],
    ["service_role_key", advisories[1]],
  ]) {
    assert.match(
      text,
      new RegExp(secret),
      `the advisory must name the missing secret ${secret}`,
    );
    assert.match(
      text,
      /will register but its http_post calls will fail/,
      "an advisory that does not state the consequence is a silent failure: the job " +
        "registers, looks healthy, and can never authenticate.",
    );
  }

  // And the fatal half must not have been softened into the advisory half.
  assert.doesNotMatch(
    flat,
    /to_regnamespace\('cron'\)[^;]*RAISE NOTICE/,
    "the extension dependency check must never be advisory-only",
  );
});

// ── A-7  A STALE EXEMPTION FAILS THE GATE ───────────────────────────────────

test("A-7 an allowlist entry that matches no dark worker is itself a failure", () => {
  // The hand-kicked function is absent from this function set, so its exemption
  // matches nothing and must be reported stale.
  const { staleExemptions } = analyze([], [], "");
  assert.deepEqual(
    staleExemptions,
    ["attendance-claim-backfill"],
    "an exemption matching nothing must be reported, so HAND_KICKED cannot quietly widen " +
      "into a list of names nobody re-checks.",
  );
});

// ── A-8  AN UNREACHABLE CALLER CANNOT VOUCH FOR ITS CALLEE ──────────────────

test("A-8 a dark worker invoked only by another dark worker is still reported", () => {
  const machineDoor =
    'const K = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");\n' +
    'if (req.headers.get("authorization") !== `Bearer ${K}`) return new Response("no");\n';

  // Both are machine-only claim workers. `dark-caller` invokes `dark-worker`,
  // but nothing invokes `dark-caller` — so the invocation must buy `dark-worker`
  // nothing.
  const { violations, workers } = analyze(
    [
      {
        name: "dark-worker",
        source: machineDoor + 'await sb.rpc("biz_claim_thing");',
      },
      {
        name: "dark-caller",
        source:
          machineDoor +
          'await sb.rpc("biz_claim_other");\nawait sb.functions.invoke("dark-worker", {});',
      },
    ],
    [],
    "",
  );

  assert.equal(
    workers.length,
    2,
    "anti-vacuity: both fixtures must register as claim workers",
  );
  assert.deepEqual(
    violations.map((v) => v.name).sort(),
    ["dark-caller", "dark-worker"],
    "reachability is a closure rooted at live cron jobs and human-openable doors. A caller " +
      "that is itself unreachable must NOT launder its callee green — both are dark.",
  );

  // The control: give the caller a human-openable door and the closure DOES
  // credit the callee — so A-8 is discriminating, not merely always-red.
  const openDoor =
    'const { data } = await sb.auth.getUser(req.headers.get("authorization"));\n';
  const credited = analyze(
    [
      {
        name: "dark-worker",
        source: machineDoor + 'await sb.rpc("biz_claim_thing");',
      },
      {
        name: "open-caller",
        source: openDoor + 'await sb.functions.invoke("dark-worker", {});',
      },
    ],
    [],
    "",
  );
  assert.deepEqual(
    credited.violations.map((v) => v.name),
    [],
    "a callee invoked by a genuinely reachable caller must be credited",
  );
});
