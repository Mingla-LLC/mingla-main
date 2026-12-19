/**
 * issue #4928 — brand_get_payout_screen and payout_screen_host_state re-emits
 * after #3645 honest payout states change them by their authorised hunks only
 * (issue_4928_payout_screen_reemit_hunks.ts).
 *
 *   (a) each source migration holds the latest definition before its target;
 *   (b) each target body equals its source body with exactly those hunks, so
 *       every #3645 honest-payout change is carried unchanged;
 *   (c) each target defines nothing else except its declared new functions,
 *       and those are new (no earlier migration defines them);
 *   (d) each function's last target is still the latest definition of what it defines,
 *       so a later migration cannot silently replace these bodies.
 *
 * FAILS-ON-REVERT: any edit to a re-emitted body beyond its hunks fails (b);
 * deleting either migration fails every test.
 */
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { applyHunks, definitions } from "./issue_3645_reemit_hunks.ts";
import {
  PAYOUT_SCREEN_NEW_FUNCTIONS,
  PAYOUT_SCREEN_REEMITS,
} from "./issue_4928_payout_screen_reemit_hunks.ts";

const DIR = "supabase/migrations";
const name = (path: string): string => path.slice(DIR.length + 1);

function files(): string[] {
  return [...Deno.readDirSync(DIR)]
    .filter((e) => e.isFile && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort();
}

for (const reemit of PAYOUT_SCREEN_REEMITS) {
  const label = `#4928 payout screen ${name(reemit.target)}`;

  Deno.test(`${label}: source is the latest earlier definition`, () => {
    let latest: string | null = null;
    for (const file of files().filter((f) => f < name(reemit.target))) {
      if (definitions(Deno.readTextFileSync(`${DIR}/${file}`)).has(reemit.fn)) {
        latest = `${DIR}/${file}`;
      }
    }
    assertEquals(latest, reemit.source);
  });

  Deno.test(`${label}: re-emit differs from its source by the authorised hunks only`, () => {
    const source = definitions(Deno.readTextFileSync(reemit.source)).get(reemit.fn);
    const target = definitions(Deno.readTextFileSync(reemit.target)).get(reemit.fn);
    assert(source !== undefined, `${reemit.fn} missing from ${reemit.source}`);
    assert(target !== undefined, `${reemit.fn} missing from ${reemit.target}`);
    assertEquals(target, applyHunks(source, reemit.hunks));
  });

  Deno.test(`${label}: defines only its re-emit and declared new functions`, () => {
    const fresh = PAYOUT_SCREEN_NEW_FUNCTIONS[reemit.target] ?? [];
    const declared = new Set([reemit.fn, ...fresh]);
    const defined = [...definitions(Deno.readTextFileSync(reemit.target)).keys()];
    for (const fn of defined) {
      assert(declared.has(fn), `${reemit.target} defines ${fn} without declaring it`);
    }
    assertEquals(defined.length, declared.size);
    for (const file of files().filter((f) => f < name(reemit.target))) {
      const earlier = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
      for (const fn of fresh) {
        assert(!earlier.has(fn), `${file} already defines ${fn}, so it is not new`);
      }
    }
  });
}

Deno.test("#4928 payout screen: each function's last re-emit is still the latest definition", () => {
  const lastByFn = new Map<string, string>();
  for (const r of PAYOUT_SCREEN_REEMITS) lastByFn.set(r.fn, r.target);
  for (const last of new Set(lastByFn.values())) {
    const mine = [...definitions(Deno.readTextFileSync(last)).keys()];
    for (const file of files().filter((f) => f > name(last))) {
      const later = definitions(Deno.readTextFileSync(`${DIR}/${file}`));
      for (const fn of mine) {
        assert(
          !later.has(fn),
          `${file} redefines ${fn}; declare its hunks against ${name(last)} in its own guard and update this test`,
        );
      }
    }
  }
});
