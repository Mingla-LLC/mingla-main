#!/usr/bin/env node
// #4931 — one save step for every notification.
// MINGLA-INVARIANT: I-4931-ONE-SAVE-STEP | issue #4931 | On the server only _shared/push/inboxRow.ts inserts into public.notifications. In the database only admin_suspend_listing and admin_soft_delete_listing do.
// MINGLA-INVARIANT: I-4931-PUSH-HAS-ITS-ROW | issue #4931 | Every push is sent with the id of its saved notification. The deploy does not check types, so this does.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SAVE_STEP = "supabase/functions/_shared/push/inboxRow.ts";
/** Database functions that may insert. Adding one needs its short line, stack and link to be right by hand. */
const DATABASE_WRITERS = ["admin_soft_delete_listing", "admin_suspend_listing"];
/** Calls that pass a whole payload on. The place that builds it is checked by its type. */
const PASSED_ON = { "supabase/functions/notify-dispatch/index.ts": 1, "supabase/functions/explorer-save-nudge/index.ts": 1 };

const withoutComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The text from an opening bracket to its partner. */
function bracket(source, open) {
  const partner = { "(": ")", "{": "}" }[source[open]];
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === source[open]) depth++;
    else if (source[i] === partner && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

export function checkCode(file, text) {
  const source = withoutComments(text);
  const bad = [];
  for (const m of source.matchAll(/\.from\s*\(\s*["'`]notifications["'`]\s*\)/g)) {
    if (file !== SAVE_STEP && /^\s*\??\.\s*(insert|upsert)\s*\(/.test(source.slice(m.index + m[0].length))) {
      bad.push(`${file}: inserts a notification itself; use saveInboxRow`);
    }
  }
  if (/rest\/v1\/notifications\b/.test(source)) bad.push(`${file}: writes to the notifications address itself; use saveInboxRow`);
  // Some senders have a helper of their own called sendPush that goes through notify-dispatch.
  const real = /["'][^"']*(?:push-utils|pushAdapter)\.ts["']/.test(source) ? "sendPush|pushAdapter\\.send|sendPushImpl" : "sendPushImpl";
  let passedOn = 0;
  for (const m of source.matchAll(new RegExp(`(?<!function )\\b(?:${real})\\s*\\(`, "g"))) {
    const call = bracket(source, m.index + m[0].length - 1);
    if (/^\(\s*(?:payload|input|_payload)\s*:/.test(call)) continue; // a declaration
    if (!/^\(\s*\{/.test(call)) passedOn++;
    else if (!/\browId\b/.test(call)) bad.push(`${file}: a push without its row (rowId)`);
  }
  if (passedOn > (PASSED_ON[file] ?? 0)) bad.push(`${file}: a push whose payload cannot be read here; name rowId in the call`);
  return bad;
}

/** Functions whose newest definition inserts into notifications. */
export function databaseWriters(migrations) {
  const inserts = /INSERT\s+INTO\s+(?:"?public"?\.)?"?notifications"?[\s(]/i;
  const newest = new Map();
  for (const [, text] of migrations) {
    const sql = text.replace(/--.*$/gm, "");
    for (const m of sql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?public"?\.)?"?(\w+)"?[\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi)) {
      newest.set(m[1], inserts.test(m[3]));
    }
  }
  return [...newest].filter(([, writes]) => writes).map(([name]) => name).sort();
}

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && entry.name !== "node_modules") yield* files(path.join(dir, entry.name));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) yield path.join(dir, entry.name);
  }
}

function run() {
  const bad = [];
  let count = 0;
  for (const file of files(path.join(ROOT, "supabase/functions"))) {
    count++;
    bad.push(...checkCode(path.relative(ROOT, file).split(path.sep).join("/"), fs.readFileSync(file, "utf8")));
  }
  if (count < 200) bad.push(`only ${count} server files found: the folder has moved`);
  if (!/\.from\("notifications"\)\.insert\(/.test(fs.readFileSync(path.join(ROOT, SAVE_STEP), "utf8"))) bad.push("the save step no longer saves");
  const dir = path.join(ROOT, "supabase/migrations");
  const names = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  const writers = databaseWriters(names.map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
  if (writers.join() !== DATABASE_WRITERS.join()) bad.push(`database functions that insert notifications: ${writers.join(", ")}; expected ${DATABASE_WRITERS.join(", ")}`);
  return bad;
}

function selfTest() {
  const push = "supabase/functions/x/index.ts";
  const real = 'import { sendPush } from "../_shared/push-utils.ts";\n';
  const cases = [
    [checkCode(push, 'await db.from("notifications")\n  .insert({})'), 1],
    [checkCode(push, "await db.from('notifications').upsert({})"), 1],
    [checkCode(SAVE_STEP, 'await db.from("notifications").insert({})'), 0],
    [checkCode(push, 'await db.from("notifications").select("*").eq("id", x); db.from("other").insert({})'), 0],
    [checkCode(push, "fetch(`${url}/rest/v1/notifications`, { method: 'POST' })"), 1],
    [checkCode(push, real + "sendPush({ targetUserId, title, data: { a: f(1) } })"), 1],
    [checkCode(push, real + "sendPush({ targetUserId, rowId: row.id, title })"), 0],
    [checkCode(push, real + "pushAdapter.send({ userId, title })"), 1],
    [checkCode(push, real + "sendPush(payload)"), 1],
    [checkCode(push, real + "// sendPush({ title })"), 0],
    [checkCode(push, "async function sendPush(input) {}; sendPush({ title })"), 0],
    [databaseWriters([["1", "CREATE FUNCTION public.a() RETURNS void AS $$ INSERT INTO public.notifications (x) $$;"]]), 1],
    [databaseWriters([["1", "CREATE FUNCTION public.a() RETURNS void AS $$ INSERT INTO public.notifications (x) $$;"], ["2", "CREATE OR REPLACE FUNCTION public.a() RETURNS void AS $$ SELECT 1 $$;"]]), 0],
  ];
  const wrong = cases.flatMap(([found, want], i) => found.length === want ? [] : [`case ${i + 1}: found ${found.length}, expected ${want}`]);
  if (wrong.length) throw new Error(wrong.join("\n"));
  console.log(`one save step: self-test ok (${cases.length} cases)`);
}

if (process.argv.includes("--self-test")) selfTest();
else {
  const bad = run();
  for (const problem of bad) console.error(`ERROR: ${problem}`);
  if (bad.length) process.exit(1);
  console.log("one save step: ok");
}
