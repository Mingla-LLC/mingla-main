#!/usr/bin/env node
// MINGLA-INVARIANT: I-4943-NO-NEW-POLLING | issue #4943 | the number of timers, forced refreshes and unfiltered live bindings in each Explorer and Host file only goes down; a new one needs an allowlist row with a reason and a stop condition.
//
// Repeating reads run on every open phone, all day. Prefer, in order: a live event,
// a refresh when the app returns, a timer aimed at a known moment, and only then a poll.
//
// Counted per file (comments ignored):
//   refetchInterval, setInterval, focusRefetch (refetchOnWindowFocus: true / "always"),
//   staleZero (staleTime: 0), appState (AppState.addEventListener),
//   unfilteredLive (a postgres_changes binding with no `filter`).
//
// Baseline: i-4943-no-new-polling.baseline.json. After removing a site run this file
// with --lower, which only ever lowers counts. A new site goes in ALLOWED below.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readTrees } from "./i-4943-getuser-allowlist.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const BASELINE = path.join(HERE, "i-4943-no-new-polling.baseline.json");
const TREES = ["app-mobile/src", "app-mobile/app", "mingla-business/src", "mingla-business/app"];

/** New sites since the baseline: { file, kind, count, reason, stops }. Every field is required. */
export const ALLOWED = [
  {
    file: "mingla-business/src/hooks/useCityReport.ts",
    kind: "refetchInterval",
    count: 1,
    reason: "#5023: a host waits on screen for a first city scan or a date check to finish.",
    stops: "When the server says nothing is being checked, and after 3 minutes at most (CITY_REPORT_POLL_LIMIT_MS).",
  },
  {
    file: "app-mobile/src/components/notifications/NotificationsSheet.tsx",
    kind: "setInterval",
    count: 1,
    reason: "#4931: a clock that redraws '5 min ago' once a minute. It asks the server for nothing.",
    stops: "When the notifications sheet closes.",
  },
  {
    file: "mingla-business/src/components/notifications/BusinessNotificationsScreen.tsx",
    kind: "setInterval",
    count: 1,
    reason: "#4931: a clock that redraws '5 min ago' once a minute. It asks the server for nothing.",
    stops: "When the notifications screen closes.",
  },
  {
    file: "mingla-business/src/hooks/useHostInbox.ts",
    kind: "focusRefetch",
    count: 1,
    reason: "#4931: the news, team and older rows are read again when the host comes back to the app, as the main list is.",
    stops: "At most one read of each list per return, and none within 30 seconds of the last. The screen can stay open under another one.",
  },
  {
    file: "mingla-business/src/hooks/useBrands.ts",
    kind: "focusRefetch",
    count: 1,
    reason: "#4931: someone taken off a brand while the app was away stops seeing its sales and guests when they come back.",
    stops: "One read of the person's brands per return, and none within 30 seconds of the last.",
  },
  {
    file: "app-mobile/src/components/loyalty/LoyaltyHeldPanel.tsx",
    kind: "setInterval",
    count: 1,
    reason: "#5022: the ten-minute countdown a guest shows staff, drawn once a second on the phone; it asks the server nothing.",
    stops: "At zero, or when the panel closes.",
  },
  {
    file: "app-mobile/src/hooks/useLoyalty.ts",
    kind: "focusRefetch",
    count: 2,
    reason: "#5022: the guest's loyalty cards and one card. Staff change them while the phone is away, and there is no live event for it.",
    stops: "One read per return to the app, only while something showing the cards is open.",
  },
  {
    file: "app-mobile/src/hooks/useLoyalty.ts",
    kind: "staleZero",
    count: 2,
    reason: "#5022: the list of loyalty cards and one card. A reward staff just handed over must not still look ready to use.",
    stops: "One read each time the list or a card opens; it never repeats by itself. The profile row and the event line say how old is fine instead.",
  },
  {
    file: "mingla-business/src/components/loyalty/useHeadStartWatch.ts",
    kind: "setInterval",
    count: 1,
    reason: "#5022: a host watches a head start being given to past guests; there is no live event for it.",
    stops:
      "Every 5 s for 2 minutes, then every 30 s, and never past 15 minutes. Sooner when the head start is done, a look fails or the screen closes. No looks while the app is in the background or another screen is in front.",
  },
  {
    file: "mingla-business/src/hooks/useLoyaltyHost.ts",
    kind: "staleZero",
    count: 1,
    reason: "#5022: the options the loyalty reads share. Another manager or the door can change a card, and a program is changed from what is on screen.",
    stops:
      "One read each time a loyalty screen or sheet opens, one when the host comes back to the card, a program, the regulars, a person or the requests, and the sums again after each edit. None of these repeats on a timer; the head start watch has its own entry.",
  },
];

const strip = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const PATTERNS = {
  refetchInterval: /\brefetchInterval\s*:/g,
  setInterval: /\bsetInterval\s*\(/g,
  focusRefetch: /\brefetchOnWindowFocus\s*:\s*(?:true|["']always["'])/g,
  staleZero: /\bstaleTime\s*:\s*0\b(?![._])/g,
  appState: /\bAppState\s*\.\s*addEventListener\s*\(/g,
};

/** The text of the first {...} after `from`, or "" when there is none. */
function optionsAfter(source, from) {
  const start = source.indexOf("{", from);
  if (start < 0) return "";
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return "";
}

export function countSites(raw) {
  const source = strip(raw);
  const counts = {};
  for (const [kind, pattern] of Object.entries(PATTERNS)) {
    const found = (source.match(pattern) ?? []).length;
    if (found) counts[kind] = found;
  }
  let unfiltered = 0;
  for (const match of source.matchAll(/["']postgres_changes["']\s*,/g)) {
    if (!/\bfilter\b/.test(optionsAfter(source, match.index))) unfiltered += 1;
  }
  if (unfiltered) counts.unfilteredLive = unfiltered;
  return counts;
}

export function check(files, baseline, allowed) {
  const failures = [];
  const extra = {};
  for (const row of allowed) {
    if (!row.file || !row.kind || !(row.count > 0) || !row.reason?.trim() || !row.stops?.trim()) {
      failures.push(`allowlist row for ${row.file ?? "?"} needs file, kind, count, reason and stops`);
      continue;
    }
    const key = `${row.file}|${row.kind}`;
    extra[key] = (extra[key] ?? 0) + row.count;
  }
  const now = Object.fromEntries(files.map(([file, source]) => [file, countSites(source)]));
  const keys = new Set(Object.keys(extra));
  for (const table of [now, baseline]) {
    for (const [file, counts] of Object.entries(table)) for (const kind of Object.keys(counts)) keys.add(`${file}|${kind}`);
  }
  for (const key of [...keys].sort()) {
    const [file, kind] = key.split("|");
    const found = now[file]?.[kind] ?? 0;
    const limit = (baseline[file]?.[kind] ?? 0) + (extra[key] ?? 0);
    if (found > limit) failures.push(`${file}: ${kind} ${found}, limit ${limit}. Use a live event or a refresh on return; if it must repeat, add an ALLOWED row with a reason and a stop condition.`);
    if (found < limit) failures.push(`${file}: ${kind} ${found}, limit ${limit}. Good: run node .github/scripts/strict-grep/i-4943-no-new-polling.mjs --lower (or remove its ALLOWED row).`);
  }
  return failures;
}

/** The baseline with every count lowered to today's. Never raises or adds one. */
export function lower(files, baseline) {
  const now = Object.fromEntries(files.map(([file, source]) => [file, countSites(source)]));
  const next = {};
  for (const [file, counts] of Object.entries(baseline)) {
    const kept = Object.entries(counts)
      .map(([kind, count]) => [kind, Math.min(count, now[file]?.[kind] ?? 0)])
      .filter(([, count]) => count > 0);
    if (kept.length) next[file] = Object.fromEntries(kept);
  }
  return next;
}

function selfTest() {
  const row = { file: "a.ts", kind: "refetchInterval", count: 1, reason: "why", stops: "when done" };
  const one = [["a.ts", "useQuery({ refetchInterval: 5 })"]];
  const cases = [
    ["a new poll fails", check(one, {}, []).length, 1],
    ["the baseline allows it", check(one, { "a.ts": { refetchInterval: 1 } }, []).length, 0],
    ["an allowlist row allows it", check(one, {}, [row]).length, 0],
    ["a row without a stop condition fails", check(one, {}, [{ ...row, stops: "" }]).length, 2],
    ["a removed poll must lower the baseline", check([["a.ts", ""]], { "a.ts": { refetchInterval: 1 } }, []).length, 1],
    ["comments are ignored", check([["a.ts", "// setInterval(x)\n/* staleTime: 0 */"]], {}, []).length, 0],
    ["focus refetch counts", countSites("refetchOnWindowFocus: \"always\"").focusRefetch, 1],
    ["focus refetch off does not", Object.keys(countSites("refetchOnWindowFocus: false")).length, 0],
    ["staleTime 30_000 and 0.5 do not count", Object.keys(countSites("staleTime: 30_000, b: { staleTime: 0.5 }")).length, 0],
    ["a binding without a filter counts", countSites(`on("postgres_changes", { event: "*", table: "t" }, f)`).unfilteredLive, 1],
    ["a filtered binding does not", Object.keys(countSites("on('postgres_changes', { table: 't', filter: `a=eq.${id}` }, f)")).length, 0],
    ["lowering never raises", JSON.stringify(lower(one, { "a.ts": { refetchInterval: 3 }, "b.ts": { setInterval: 1 } })), `{"a.ts":{"refetchInterval":1}}`],
  ];
  const bad = cases.filter(([, got, want]) => got !== want);
  for (const [name, got, want] of bad) console.error(`  [FAIL] ${name}: got ${got}, want ${want}`);
  console.log(bad.length ? `self-test: ${bad.length} failed` : `self-test: ${cases.length} passed`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) process.exit(selfTest());
  const files = readTrees(ROOT, TREES);
  if (files.length < 500) { console.error(`  [FAIL] only ${files.length} files scanned; the trees moved`); process.exit(1); }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  if (process.argv.includes("--lower")) {
    fs.writeFileSync(BASELINE, `${JSON.stringify(lower(files, baseline), null, 2)}\n`);
    console.log("baseline lowered");
    process.exit(0);
  }
  const failures = check(files, baseline, ALLOWED);
  for (const failure of failures) console.error(`  [FAIL] ${failure}`);
  if (failures.length) process.exit(1);
  const total = Object.values(baseline).flatMap((counts) => Object.values(counts)).reduce((sum, count) => sum + count, 0);
  console.log(`I-4943-NO-NEW-POLLING: ${files.length} files scanned, ${total} known site(s), ${ALLOWED.length} allowed since.`);
}
