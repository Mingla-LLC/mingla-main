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
