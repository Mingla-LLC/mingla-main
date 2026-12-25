#!/usr/bin/env node
// MINGLA-INVARIANT: I-4943-LOCAL-TOKEN-CHECK | issue #4943 | only the listed low-risk server functions may accept a sign-in token without asking the auth server; money, identity, phone and email functions always ask.
//
// A local check accepts a session signed out elsewhere until its token expires (at most an hour).
// Fine for reading a card deck, never for money or for proving who someone is.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readTrees } from "./i-4943-getuser-allowlist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const HELPER = "supabase/functions/_shared/callerId.ts";
/** Functions that only need the caller's id, and move no money and prove no identity. */
export const ALLOWED = [
  "event-cover-pexels-curated",
  "event-cover-pexels-search",
  "generate-holiday-categories",
  "get-paired-profile-cards",
  "get-paired-saves",
  "get-person-hero-cards",
  "record-visit",
  "replace-curated-stop",
  "update-map-location",
];

const strip = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

export function check(files, allowed) {
  const failures = [];
  const used = new Set();
  for (const [file, raw] of files) {
    if (file === HELPER || /__tests__|\.test\./.test(file)) continue;
    const source = strip(raw);
    if (/\bgetClaims\b/.test(source)) failures.push(`${file}: calls getClaims directly. Use auth.getUser, or callerId if the function is on the list.`);
    if (!/callerId\.ts["']/.test(source)) continue;
    const name = file.match(/^supabase\/functions\/([^/]+)\/index\.ts$/)?.[1];
    if (name && allowed.includes(name)) used.add(name);
    else failures.push(`${file}: uses callerId but is not on the list of low-risk functions.`);
  }
  for (const name of allowed) if (!used.has(name)) failures.push(`${name}: on the list but does not use callerId. Remove it.`);
  return failures;
}

function selfTest() {
  const good = ["supabase/functions/a/index.ts", 'import { callerId } from "../_shared/callerId.ts";'];
  const cases = [
    ["a listed function passes", check([good], ["a"]).length, 0],
    ["an unlisted function fails", check([good], []).length, 1],
    ["a shared helper may not use it", check([good, ["supabase/functions/_shared/stripeEdgeAuth.ts", good[1]]], ["a"]).length, 1],
    ["direct getClaims fails", check([good, ["supabase/functions/b/index.ts", "await c.auth.getClaims(t)"]], ["a"]).length, 1],
    ["a comment does not", check([good, ["supabase/functions/b/index.ts", "// getClaims later"]], ["a"]).length, 0],
    ["a stale list entry fails", check([good], ["a", "gone"]).length, 1],
  ];
  const bad = cases.filter(([, got, want]) => got !== want);
  for (const [name, got, want] of bad) console.error(`  [FAIL] ${name}: got ${got}, want ${want}`);
  console.log(bad.length ? `self-test: ${bad.length} failed` : `self-test: ${cases.length} passed`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) process.exit(selfTest());
  const files = readTrees(ROOT, ["supabase/functions"]);
  const failures = check(files, ALLOWED);
  if (files.length < 200) failures.push(`only ${files.length} files scanned; the tree moved`);
  for (const failure of failures) console.error(`  [FAIL] ${failure}`);
  if (failures.length) process.exit(1);
  console.log(`I-4943-LOCAL-TOKEN-CHECK: ${files.length} files scanned, ${ALLOWED.length} functions may check locally.`);
}
