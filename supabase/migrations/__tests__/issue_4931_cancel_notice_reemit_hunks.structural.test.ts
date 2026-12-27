/**
 * issue #4931 (cancelled-event guest notices) — every function
 * 20290317004931 re-emits changed by its authorised hunks only
 * (issue_4931_cancel_notice_reemit_hunks.ts).
 *
 *   (a) the source migration holds the latest definition before the target;
 *   (b) the target body equals the source body with exactly those hunks;
 *   (c) the target defines nothing else except its new functions, and those
 *       are new (no earlier migration defines them);
 *   (d) the target is still the latest definition of everything it defines;
 *   (e) the drift guard pins every re-emit and runs before any definition.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { applyHunks, definitions } from "./issue_3645_reemit_hunks.ts";
import {
  CANCEL_NOTICE_NEW_FUNCTIONS,
  CANCEL_NOTICE_REEMITS,
  TARGET,
} from "./issue_4931_cancel_notice_reemit_hunks.ts";

const DIR = "supabase/migrations";
const TARGET_FILE = TARGET.slice(DIR.length + 1);

function files(): string[] {
  return [...Deno.readDirSync(DIR)]
    .filter((e) => e.isFile && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort();
}

for (const reemit of CANCEL_NOTICE_REEMITS) {
  Deno.test(`#4931 cancel notices ${reemit.fn}: source is the latest earlier definition`, () => {
    let latest: string | null = null;
    for (const file of files().filter((f) => f < TARGET_FILE)) {
      if (definitions(Deno.readTextFileSync(`${DIR}/${file}`)).has(reemit.fn)) {
        latest = `${DIR}/${file}`;
      }
    }
    assertEquals(latest, reemit.source);
  });

  Deno.test(`#4931 cancel notices ${reemit.fn}: re-emit differs from its source by the authorised hunks only`, () => {
    const source = definitions(Deno.readTextFileSync(reemit.source)).get(
      reemit.fn,
    );
    const target = definitions(Deno.readTextFileSync(reemit.target)).get(
      reemit.fn,
    );
    assert(source !== undefined, `${reemit.fn} missing from ${reemit.source}`);
    assert(target !== undefined, `${reemit.fn} missing from ${reemit.target}`);
    assertEquals(target, applyHunks(source, reemit.hunks));
  });
}

Deno.test("#4931 cancel notices: the target defines only its declared re-emits and new functions", () => {
  const declared = new Set([
    ...CANCEL_NOTICE_REEMITS.map((r) => r.fn),
    ...CANCEL_NOTICE_NEW_FUNCTIONS,
  ]);
  const defined = [...definitions(Deno.readTextFileSync(TARGET)).keys()];
  for (const name of defined) {
    assert(declared.has(name), `${TARGET} defines ${name} without declaring it`);
  }
  assertEquals(defined.length, declared.size);
  for (const file of files().filter((f) => f < TARGET_FILE)) {
    const earlier = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
    for (const name of CANCEL_NOTICE_NEW_FUNCTIONS) {
      assert(!earlier.has(name), `${file} already defines ${name}, so it is not new`);
    }
  }
});

Deno.test("#4931 cancel notices: the target is still the latest definition of what it defines", () => {
  const mine = [...definitions(Deno.readTextFileSync(TARGET)).keys()];
  for (const file of files().filter((f) => f > TARGET_FILE)) {
    const later = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
    for (const name of mine) {
      assert(
        !later.has(name),
        `${file} redefines ${name}; declare its hunks against ${TARGET_FILE}`,
      );
    }
  }
});

Deno.test("#4931 cancel notices: the drift guard pins every re-emit before anything is defined", () => {
  const sql = Deno.readTextFileSync(TARGET);
  const guardStart = sql.indexOf("DO $drift$");
  const guardEnd = sql.indexOf("$drift$;", guardStart);
  const firstCreate = sql.search(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i);
  assert(guardStart > 0 && guardEnd > guardStart, "the drift guard exists");
  assert(guardEnd < firstCreate, "the drift guard runs before the first definition");
  const guard = sql.slice(guardStart, guardEnd);
  for (const reemit of CANCEL_NOTICE_REEMITS) {
    assert(
      new RegExp(`'public\\.${reemit.fn}\\([^']*\\)', '[0-9a-f]{32}'`).test(guard),
      `the drift guard pins ${reemit.fn}`,
    );
  }
});

/**
 * `supabase start` applies every migration on ONE connection, so whatever a
 * file leaves in the session is still there for the next file. Returns what a
 * #4931 migration would leave behind.
 */
function sessionLeftovers(raw: string): string[] {
  const sql = raw.replace(/--[^\n]*/g, "");
  // Statements only: function bodies and quoted words are blanked out.
  const statements = sql
    .replace(/(\$\w*\$)[\s\S]*?\1/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''");
  const left: string[] = [];
  for (const [, name, args] of statements.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+pg_temp\.(\w+)\(([^)]*)\)/gi)) {
    const types = args.split(",").map((a) => a.replace(/\bVARIADIC\b/i, "").trim().split(/\s+/).pop()).join(", ");
    const last = statements.slice(statements.lastIndexOf(`pg_temp.${name}(`));
    const before = statements.slice(0, statements.length - last.length);
    if (!/DROP\s+FUNCTION\s+$/i.test(before) || !last.startsWith(`pg_temp.${name}(${types});`)) {
      left.push(`pg_temp.${name}(${types}) is not dropped after its last use`);
    }
  }
  if (/\bCREATE\s+(?:LOCAL\s+|GLOBAL\s+)?TEMP(?:ORARY)?\b/i.test(statements)) left.push("a temporary table, view or sequence");
  if (/(?:^|;)\s*SET\s+(?!LOCAL\b|CONSTRAINTS\b)/i.test(statements)) left.push("SET without LOCAL");
  if (/(?:^|;)\s*(?:PREPARE|LISTEN|LOAD)\b|\bWITH\s+HOLD\b/i.test(statements)) left.push("a prepared statement, listener or held cursor");
  if (/\bset_config\s*\([^;]*?,\s*false\s*\)/i.test(sql)) left.push("set_config(..., false)");
  if (/\bpg_(?:try_)?advisory_lock/i.test(sql)) left.push("a session advisory lock");
  return left;
}

// Already in production, so it stays as it is. The first later file that uses
// the same helper name clears it before it creates its own.
const LIVE_LEFTOVER = "20290318004931_issue_4931_no_quiet_hours.sql";
const CLEARS_IT = "20290325024931_issue_4931_database_alert_words.sql";

Deno.test("#4931 migrations leave nothing behind in the session they ran in", () => {
  const mine = files().filter((f) => f.includes("_issue_4931_"));
  assert(mine.length >= 22, "the #4931 migrations are here");
  const left = mine.flatMap((f) => sessionLeftovers(Deno.readTextFileSync(`${DIR}/${f}`)).map((l) => `${f}: ${l}`));
  assertEquals(left, [`${LIVE_LEFTOVER}: pg_temp.issue_4931_edit() is not dropped after its last use`]);
  const next = mine.find((f) => f > LIVE_LEFTOVER && Deno.readTextFileSync(`${DIR}/${f}`).includes("FUNCTION pg_temp.issue_4931_edit()"));
  assertEquals(next, CLEARS_IT);
  const clears = Deno.readTextFileSync(`${DIR}/${CLEARS_IT}`);
  const drop = clears.indexOf("\nDROP FUNCTION IF EXISTS pg_temp.issue_4931_edit();\n");
  assert(drop > 0 && drop < clears.indexOf("CREATE FUNCTION pg_temp.issue_4931_edit()"), `${CLEARS_IT} clears what ${LIVE_LEFTOVER} left`);
});

Deno.test("#4931 the session check sees each kind of leftover", () => {
  const helper = "CREATE FUNCTION pg_temp.h(a text, VARIADIC b text[]) RETURNS void LANGUAGE sql AS $x$ SELECT 1; $x$;\n";
  assertEquals(sessionLeftovers(`${helper}SELECT pg_temp.h('a;', 'b');\nDROP FUNCTION pg_temp.h(text, text[]);`), []);
  for (
    const sql of [
      `${helper}SELECT pg_temp.h('a', 'b');`,
      `${helper}DROP FUNCTION pg_temp.h(text, text[]);\nSELECT pg_temp.h('a', 'b');`,
      `${helper}DROP FUNCTION pg_temp.h(text);`,
      `${helper}-- DROP FUNCTION pg_temp.h(text, text[]);`,
      "CREATE TEMP TABLE t (a int);",
      "BEGIN; SET lock_timeout = '5s'; COMMIT;",
      "DO $x$ BEGIN PERFORM set_config('a.b', 'on', false); END $x$;",
      "SELECT pg_advisory_lock(1);",
    ]
  ) assertEquals(sessionLeftovers(sql).length, 1, sql);
});
