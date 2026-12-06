// Issue #3980 last fix — Mingla Admin, implementor happy path.
//
// 1. [TEST-MOD #4794] The "Draft needed" list and its empty copy are retired
//    with team drafts; this file now pins that they stay deleted.
// 2. Signing out forgets the Calendar's remembered runway rows
//    (Constitution rule 6, logout clears everything).
//
// The copy lines and the runway hook are RUN from the shipped source, with a
// count that deliberately disagrees with the list.
//
// FAILS ON REVERT: delete
// the `onSignOut(() => RUNWAY_CACHE.clear())` line in useOpsCalendar.js, or
// delete `runSignOutCleanup()` from AuthContext's clearAll.
import { assert, assertEquals, assertMatch, assertNotMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { onSignOut, runSignOutCleanup } from "../lib/signOutCleanup.js";

const SRC = new URL("../", import.meta.url);
const read = (relative: string) => Deno.readTextFileSync(new URL(relative, SRC));
const code = (relative: string) => read(relative).replace(/^\s*\/\/.*$/gm, "");

function cut(text: string, start: string): string {
  const at = text.indexOf(start);
  if (at < 0) throw new Error(`missing: ${start}`);
  const end = text.indexOf("\n}\n", at);
  return text.slice(at, end + 2).replace(/^export /, "");
}

// --- 1. The Messages empty copy -------------------------------------------
// [TEST-MOD #4794] team drafts are retired (choice B-1): the Draft needed list
// and the Drafts page that drew this copy are deleted.

Deno.test("#3980 last: the Draft needed list and its page stay deleted (#4794)", () => {
  for (const rel of ["pages/DraftsPage.jsx", "components/ops/DraftNeededList.jsx"]) {
    let present = true;
    try { Deno.statSync(new URL(rel, SRC)); } catch { present = false; }
    assert(!present, `${rel} must stay deleted`);
  }
});

// --- 2. Sign-out forgets the remembered runway rows ------------------------

function buildCalendar() {
  const source = read("hooks/useOpsCalendar.js")
    .replace(/^import .*$/gm, "")
    .replace(/^export /gm, "");
  const factory = new Function(
    "useAuth", "ops", "todayIso", "useOpsPoll", "onSignOut",
    `${source}\nreturn { RUNWAY_CACHE, useOpsRunway };`,
  );
  return factory(
    () => ({ access: { email: "ana@test.local" } }),
    { fetchRunwayReport: () => Promise.resolve({ rows: [] }) },
    () => "2026-10-19",
    // Stands in for useOpsPoll: a loaded answer lands in the cache it is given.
    (_load: unknown, opts: { key: string; cache?: Map<string, unknown> }) => {
      opts.cache?.set(opts.key, { rows: [{ title: "Ana's supper club" }] });
      return { data: opts.cache?.get(opts.key) ?? null };
    },
    onSignOut,
  ) as { RUNWAY_CACHE: Map<string, unknown>; useOpsRunway: () => unknown };
}

Deno.test("#3980 last: signing out clears the remembered runway rows", () => {
  const { RUNWAY_CACHE, useOpsRunway } = buildCalendar();
  useOpsRunway();
  assert(RUNWAY_CACHE.has("ana@test.local|runway"), "the runway answer is remembered while signed in");
  runSignOutCleanup();
  assertEquals(RUNWAY_CACHE.size, 0, "after sign-out nothing of the last person's runway is left");
});

Deno.test("#3980 last: every way out of a session runs the sign-out cleanup", () => {
  const auth = code("context/AuthContext.jsx");
  assertMatch(auth, /import \{ runSignOutCleanup \} from "\.\.\/lib\/signOutCleanup";/);
  const clearAll = auth.slice(auth.indexOf("const clearAll = useCallback("), auth.indexOf("}, []);", auth.indexOf("const clearAll = useCallback(")));
  assertMatch(clearAll, /runSignOutCleanup\(\);/);
  // signOut, a rejected session and a session that ended all go through clearAll.
  assertMatch(auth.slice(auth.indexOf("const signOut = useCallback(async () => {") /* #4423: stable callbacks */), /clearAll\(\);/);
  assertMatch(auth.slice(auth.indexOf("const rejectSession = useCallback("), auth.indexOf("const resolveSession")), /clearAll\(\);/);
  assertMatch(auth.slice(auth.indexOf("const resolveSession = useCallback("), auth.indexOf("const twoFA")), /clearAll\(\);/);
});
