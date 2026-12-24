#!/usr/bin/env node
// MINGLA-INVARIANT: I-4943-PRIVATE-CHANNELS | issue #4943 | every Realtime channel Explorer, Host and Admin open is private, on a topic family that has a policy.
//
// A public channel lets anyone with the public app key listen or send, and stops working when the
// project turns public channels off. Database updates go on `feed:<name>`; anything a client sends
// goes on a room with a membership policy (supabase/migrations/20290319114943_*).
//
// Checked for each `.channel(<topic>, <options>)` call: `private: true` is in its options, and a
// topic written in place starts with a known family.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readTrees } from "./i-4943-getuser-allowlist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TREES = ["app-mobile/src", "app-mobile/app", "mingla-business/src", "mingla-business/app", "mingla-admin/src"];
const FAMILIES = ["feed:", "chat:", "conv:", "typing:", "user:", "event:", "board_session:", "brand-group-live:", "support-room:", "wa-ringing"];

/**
 * The one channel still public, by file and topic start. The #4931 rewrite of the Explorer
 * notifications list moves it to `feed:`; delete the row in that pull request (an unused row fails).
 */
export const PENDING = [
  { file: "app-mobile/src/hooks/useNotifications.ts", topic: "notifications_realtime_" },
];

const strip = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** The text between the call's parentheses. */
function argumentsAt(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    if (source[i] === ")" && --depth === 0) return source.slice(open + 1, i);
  }
  return source.slice(open + 1);
}

export function check(files, pending = []) {
  const failures = [];
  const open = new Set(pending);
  let calls = 0;
  for (const [file, raw] of files) {
    const source = strip(raw);
    for (const match of source.matchAll(/\.channel\s*\(/g)) {
      calls += 1;
      const args = argumentsAt(source, match.index + match[0].length - 1).trim();
      const waiting = [...open].find((row) => row.file === file && args.startsWith(`\`${row.topic}`));
      if (waiting) { open.delete(waiting); continue; }
      if (!/\bprivate\s*:\s*true\b/.test(args)) failures.push(`${file}: public channel .channel(${args.slice(0, 60)}). Use \`feed:<name>\` with { config: { private: true } }.`);
      const literal = args.match(/^["'`]([^"'`$]*)/);
      if (literal && !FAMILIES.some((family) => literal[1].startsWith(family))) failures.push(`${file}: topic "${literal[1]}" has no policy. Use feed: for database updates.`);
    }
  }
  for (const row of open) failures.push(`${row.file}: "${row.topic}" is no longer public. Delete its PENDING row.`);
  return { failures, calls };
}

function selfTest() {
  const run = (source, pending) => check([["a.ts", source]], pending).failures.length;
  const row = [{ file: "a.ts", topic: "old_" }];
  const cases = [
    ["a public channel fails", run("supabase.channel(`feed:${x}`)"), 1],
    ["a private feed passes", run("supabase.channel(`feed:${x}`, { config: { private: true } })"), 0],
    ["an unknown family fails", run("c.channel(`orders:${x}`, { config: { private: true } })"), 1],
    ["private: false fails", run("c.channel('feed:a', { config: { private: false } })"), 1],
    ["a named topic passes when private", run("c.channel(name(a), {\n config: { private: true, presence: { key } } })"), 0],
    ["a pending channel passes once", run("c.channel(`old_${x}`)", row), 0],
    ["a second one fails", run("c.channel(`old_${x}`); c.channel(`old_${y}`)", row), 2],
    ["an unused pending row fails", run("c.channel(`feed:${x}`, { config: { private: true } })", row), 1],
    ["comments are ignored", run("// supabase.channel(x)\n/* a.channel(b) */"), 0],
  ];
  const bad = cases.filter(([, got, want]) => got !== want);
  for (const [name, got, want] of bad) console.error(`  [FAIL] ${name}: got ${got}, want ${want}`);
  console.log(bad.length ? `self-test: ${bad.length} failed` : `self-test: ${cases.length} passed`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) process.exit(selfTest());
  const { failures, calls } = check(readTrees(ROOT, TREES), PENDING);
  if (calls < 20) failures.push(`only ${calls} channels found; the trees moved`);
  for (const failure of failures) console.error(`  [FAIL] ${failure}`);
  if (failures.length) process.exit(1);
  console.log(`I-4943-PRIVATE-CHANNELS: ${calls} channels, all private except ${PENDING.length} pending.`);
}
