// @ts-nocheck — Deno-runtime source-contract suite; app-mobile's tsc sweep has no Deno globals.
// MINGLA-INVARIANT: I-3969-PROFILE-GRANT-EQUALS-PUBLIC-COLUMNS | issue #3969 | The server column grant on public.profiles for authenticated is exactly PUBLIC_PROFILE_COLUMNS, so the app's direct reads and the server grant cannot drift apart.
//
// Issue #3969 Step 3 — the server grant and the app's public column list are
// one list. The step 3 migration grants SELECT on named profile columns to
// `authenticated`; every app reads other people's profiles only through
// PUBLIC_PROFILE_COLUMNS (guarded by
// issue_3969_profile_public_columns.implementor.test.ts). If either list
// changes alone, an app read is refused (grant smaller) or a private field
// becomes readable (grant larger). This suite fails on either drift, and also
// checks the copies of the list in the migration's self-check, its rollback
// block and the pg17 suite.
//
// FAILS-ON-REVERT: adding or removing a column in either the GRANT or
// PUBLIC_PROFILE_COLUMNS fails the first test.

import { PUBLIC_PROFILE_COLUMNS } from "../profileColumns.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const MIGRATION = "supabase/migrations/20281214003969_issue_3969_profile_access_step3.sql";
const PG17_SUITE = "supabase/migrations/__tests__/issue_3969_profile_access_step3.implementor.pg17.test.sql";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const sorted = (xs: Iterable<string>) => [...xs].sort();
const same = (a: Iterable<string>, b: Iterable<string>) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const expected = sorted(PUBLIC_PROFILE_COLUMNS);

/** Executable SQL only: comment lines and trailing comments removed. */
const stripSqlComments = (sql: string) =>
  sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n");

/** Column list of a `<verb> SELECT (<cols>) ON public.profiles ...` statement. */
function columnLists(sql: string, verb: "GRANT" | "REVOKE", role: string): string[][] {
  const re = new RegExp(
    `${verb}\\s+SELECT\\s*\\(([^)]*)\\)\\s*ON\\s+(?:TABLE\\s+)?public\\.profiles\\s+(?:TO|FROM)\\s+${role}\\b`,
    "gi",
  );
  const lists: string[][] = [];
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    lists.push(m[1].split(",").map((c) => c.trim()).filter(Boolean));
  }
  return lists;
}

/** The comma list inside the self-check's expected string ('a,b,' 'c,...'). */
function selfCheckList(sql: string, marker: string): string[] {
  const at = sql.indexOf(marker);
  assert(at >= 0, `marker not found: ${marker}`);
  const tail = sql.slice(at);
  const literal = /IS DISTINCT FROM\s*((?:'[^']*'\s*)+)THEN/.exec(tail);
  assert(literal, `no expected-column literal after ${marker}`);
  const joined = [...literal[1].matchAll(/'([^']*)'/g)].map((m) => m[1]).join("");
  return joined.split(",").filter(Boolean);
}

Deno.test("#3969 step 3: the migration grants SELECT on exactly PUBLIC_PROFILE_COLUMNS", async () => {
  const sql = stripSqlComments(await Deno.readTextFile(new URL(MIGRATION, repoRoot)));
  const grants = columnLists(sql, "GRANT", "authenticated");
  assert(grants.length === 1, `expected one column GRANT to authenticated, found ${grants.length}`);
  assert(
    same(grants[0], expected),
    `grant ${JSON.stringify(sorted(grants[0]))} != PUBLIC_PROFILE_COLUMNS ${JSON.stringify(expected)}`,
  );
  assert(grants[0].length === new Set(grants[0]).size, "the grant names a column twice");
  assert(/REVOKE\s+SELECT\s+ON\s+TABLE\s+public\.profiles\s+FROM\s+authenticated/i.test(sql), "table-level SELECT is not revoked");
  assert(!/GRANT\s+SELECT\s+ON\s+(TABLE\s+)?public\.profiles\s+TO/i.test(sql), "the migration grants table-level SELECT");
  assert(!/GRANT\s+ALL\b[^;]*public\.profiles/i.test(sql), "the migration grants ALL on profiles");
});

Deno.test("#3969 step 3: every copy of the list matches (self-check, rollback, pg17 suite)", async () => {
  const raw = await Deno.readTextFile(new URL(MIGRATION, repoRoot));
  assert(same(selfCheckList(raw, "4. Self-check"), expected), "the migration self-check list differs from PUBLIC_PROFILE_COLUMNS");

  const rollback = raw.slice(raw.indexOf("-- ROLLBACK")).split("\n").map((l) => l.replace(/^--\s?/, "")).join("\n");
  const revokes = columnLists(rollback, "REVOKE", "authenticated");
  assert(revokes.length === 1 && same(revokes[0], expected), "the rollback block's REVOKE list differs from PUBLIC_PROFILE_COLUMNS");

  const suite = await Deno.readTextFile(new URL(PG17_SUITE, repoRoot));
  assert(same(selfCheckList(suite, "T-01 privileges"), expected), "the pg17 suite's T-01 list differs from PUBLIC_PROFILE_COLUMNS");
  const suiteRevokes = columnLists(stripSqlComments(suite), "REVOKE", "authenticated");
  assert(suiteRevokes.length === 1 && same(suiteRevokes[0], expected), "the pg17 suite's rollback copy differs");
});

Deno.test("#3969 step 3: no private profile field is in the public list", () => {
  for (const privateColumn of [
    "email", "phone", "birthday", "gender", "location", "preferences", "timezone", "referral_code",
    "account_type", "is_beta_tester", "is_seed", "email_verified", "coach_mark_step", "preferred_language",
    "explorer_deleted_at", "onboarding_step", "has_completed_onboarding", "currency", "measurement_system",
  ]) {
    assert(!(PUBLIC_PROFILE_COLUMNS as readonly string[]).includes(privateColumn), `${privateColumn} must stay private`);
  }
  assert(PUBLIC_PROFILE_COLUMNS.length === 18, `expected 18 public columns, saw ${PUBLIC_PROFILE_COLUMNS.length}`);
});
