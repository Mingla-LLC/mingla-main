#!/usr/bin/env node
// MINGLA-INVARIANT: I-4943-SESSION-USER-NOT-NETWORK | issue #4943 | Explorer, Host and Admin read the signed-in person from the held session (getSessionUser); only the listed places ask the auth server.
//
// `supabase.auth.getUser()` is a network request every time. Screens and services
// that only need the person's id or email use getSessionUser(). A new site is
// allowed only when it must know the account still exists on the server: add a row
// with the reason. Rows only shrink on their own: a listed file with fewer calls fails too.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TREES = ["app-mobile/src", "app-mobile/app", "mingla-business/src", "mingla-business/app", "mingla-admin/src"];

export const ALLOWED = {
  "app-mobile/src/hooks/useAuthSimple.ts": [1, "finds out that a missing profile means a deleted account, then signs out"],
  "app-mobile/src/components/OnboardingFlow.tsx": [1, "consent record: the email must be the one the server holds now"],
  "mingla-business/src/context/AuthContext.tsx": [1, "start-up check that the server still accepts the stored session (ORCH-1106)"],
};

const strip = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
export const countCalls = (source) => (strip(source).match(/\bauth\s*\??\s*\.\s*getUser\s*\(/g) ?? []).length;

export function check(files, allowed = ALLOWED) {
  const failures = [];
  const seen = new Set();
  for (const [file, source] of files) {
    const found = countCalls(source);
    const limit = allowed[file]?.[0] ?? 0;
    if (allowed[file]) seen.add(file);
    if (found > limit) failures.push(`${file}: ${found} auth.getUser() call(s), ${limit} allowed. Use getSessionUser() from services/sessionUser.`);
    if (found < limit) failures.push(`${file}: ${found} call(s) but ${limit} listed. Lower or remove its row.`);
  }
  for (const file of Object.keys(allowed)) if (!seen.has(file)) failures.push(`${file}: listed but not found. Remove its row.`);
  return failures;
}

export function readTrees(root, trees) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        files.push([path.relative(root, full).split(path.sep).join("/"), fs.readFileSync(full, "utf8")]);
      }
    }
  };
  for (const tree of trees) walk(path.join(root, tree));
  return files;
}

function selfTest() {
  const cases = [
    ["a new call fails", [["a.ts", "await supabase.auth.getUser();"]], {}, 1],
    ["split over lines fails", [["a.ts", "await supabase.auth\n  .getUser();"]], {}, 1],
    ["comments are ignored", [["a.ts", "// supabase.auth.getUser()\n/* auth.getUser() */"]], {}, 0],
    ["the held session passes", [["a.ts", "await getSessionUser(); await supabase.auth.getSession();"]], {}, 0],
    ["a listed call passes", [["a.ts", "auth.getUser()"]], { "a.ts": [1, "why"] }, 0],
    ["a second call in a listed file fails", [["a.ts", "auth.getUser(); auth.getUser()"]], { "a.ts": [1, "why"] }, 1],
    ["a stale row fails", [["a.ts", ""]], { "a.ts": [1, "why"] }, 1],
    ["a row for a deleted file fails", [], { "a.ts": [1, "why"] }, 1],
  ];
  let bad = 0;
  for (const [name, files, allowed, want] of cases) {
    const got = check(files, allowed).length;
    if (got !== want) { bad += 1; console.error(`  [FAIL] ${name}: got ${got}, want ${want}`); }
  }
  console.log(bad ? `self-test: ${bad} failed` : `self-test: ${cases.length} passed`);
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) process.exit(selfTest());
  const files = readTrees(ROOT, TREES);
  const failures = check(files);
  for (const failure of failures) console.error(`  [FAIL] ${failure}`);
  if (files.length < 500) { console.error(`  [FAIL] only ${files.length} files scanned; the trees moved`); process.exit(1); }
  if (failures.length) process.exit(1);
  console.log(`I-4943-SESSION-USER-NOT-NETWORK: ${files.length} files scanned, ${Object.keys(ALLOWED).length} listed network checks, 0 others.`);
}
