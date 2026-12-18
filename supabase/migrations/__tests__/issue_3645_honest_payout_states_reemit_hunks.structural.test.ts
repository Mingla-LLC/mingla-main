/**
 * issue #3645 honest payout states — every function 20281208013645 re-emits
 * changed by its authorised hunks only
 * (issue_3645_honest_payout_states_reemit_hunks.ts).
 *
 *   (a) the source migration holds the latest definition before the target;
 *   (b) the target body equals the source body with exactly those hunks;
 *   (c) the target defines nothing else except its declared new functions,
 *       and those are new (no earlier migration defines them);
 *   (d) the target is still the latest definition of everything it defines,
 *       so a later migration cannot silently replace these bodies.
 *
 * FAILS-ON-REVERT: dropping any hunk from the migration (or any other edit to
 * a re-emitted body) fails (b); deleting the migration fails every test.
 */
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { applyHunks, definitions } from "./issue_3645_reemit_hunks.ts";
import {
  HONEST_PAYOUT_NEW_FUNCTIONS,
  HONEST_PAYOUT_REEMITS,
  TARGET,
} from "./issue_3645_honest_payout_states_reemit_hunks.ts";
import { PAYOUT_SCREEN_REEMITS } from "./issue_4928_payout_screen_reemit_hunks.ts";

const DIR = "supabase/migrations";
const TARGET_FILE = TARGET.slice(DIR.length + 1);

function files(): string[] {
  return [...Deno.readDirSync(DIR)]
    .filter((e) => e.isFile && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort();
}

for (const reemit of HONEST_PAYOUT_REEMITS) {
  Deno.test(`#3645 honest states ${reemit.fn}: source is the latest earlier definition`, () => {
    let latest: string | null = null;
    for (const file of files().filter((f) => f < TARGET_FILE)) {
      if (definitions(Deno.readTextFileSync(`${DIR}/${file}`)).has(reemit.fn)) {
        latest = `${DIR}/${file}`;
      }
    }
    assertEquals(latest, reemit.source);
  });

  Deno.test(`#3645 honest states ${reemit.fn}: re-emit differs from its source by the authorised hunks only`, () => {
    const source = definitions(Deno.readTextFileSync(reemit.source)).get(reemit.fn);
    const target = definitions(Deno.readTextFileSync(reemit.target)).get(reemit.fn);
    assert(source !== undefined, `${reemit.fn} missing from ${reemit.source}`);
    assert(target !== undefined, `${reemit.fn} missing from ${reemit.target}`);
    assertEquals(target, applyHunks(source, reemit.hunks));
  });
}

Deno.test("#3645 honest states: the target defines only its declared re-emits and new functions", () => {
  const declared = new Set([
    ...HONEST_PAYOUT_REEMITS.map((r) => r.fn),
    ...HONEST_PAYOUT_NEW_FUNCTIONS,
  ]);
  const defined = [...definitions(Deno.readTextFileSync(TARGET)).keys()];
  for (const name of defined) {
    assert(declared.has(name), `${TARGET} defines ${name} without declaring it`);
  }
  assertEquals(defined.length, declared.size);
  for (const file of files().filter((f) => f < TARGET_FILE)) {
    const earlier = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
    for (const name of HONEST_PAYOUT_NEW_FUNCTIONS) {
      assert(!earlier.has(name), `${file} already defines ${name}, so it is not new`);
    }
  }
});

Deno.test("#3645 honest states: the classifier is dropped and re-created with one signature", () => {
  const sql = Deno.readTextFileSync(TARGET);
  const drop = sql.indexOf(
    "DROP FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz);",
  );
  const create = sql.indexOf("CREATE OR REPLACE FUNCTION public.payout_screen_host_state(");
  assert(drop >= 0 && create > drop, "the 5-argument classifier must be dropped before the new one");
  assert(
    sql.includes(
      "GRANT EXECUTE ON FUNCTION public.payout_screen_host_state(text, text, timestamptz, boolean, timestamptz, timestamptz)\n  TO service_role;",
    ),
  );
});

/**
 * Later re-emits that carry these bodies forward under their own hunk guard.
 * #4928: brand_get_payout_screen, chained from TARGET, proved by
 * issue_4928_payout_screen_reemit_hunks.structural.test.ts.
 */
const GUARDED_LATER: ReadonlyArray<{ fn: string; file: string; source: string }> =
  PAYOUT_SCREEN_REEMITS.map((r) => ({ fn: r.fn, file: r.target.slice(DIR.length + 1), source: r.source }));

Deno.test("#3645 honest states: the #4928 guard chains from this target", () => {
  assertEquals(GUARDED_LATER[0]?.source, TARGET);
});

Deno.test("#3645 honest states: the target is still the latest definition of what it defines", () => {
  const mine = [...definitions(Deno.readTextFileSync(TARGET)).keys()];
  for (const file of files().filter((f) => f > TARGET_FILE)) {
    const later = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
    for (const name of mine) {
      if (GUARDED_LATER.some((g) => g.fn === name && g.file === file)) continue;
      assert(
        !later.has(name),
        `${file} redefines ${name}; declare its hunks against ${TARGET} in its own guard and update this test`,
      );
    }
  }
});
