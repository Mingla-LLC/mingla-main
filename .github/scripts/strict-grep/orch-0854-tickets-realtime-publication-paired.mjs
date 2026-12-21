#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * I-PROPOSED-BV — REALTIME_TABLE_IN_PUBLICATION_OR_NO_SUBSCRIPTION
 *
 * A client `postgres_changes` binding on a table that is not in the
 * `supabase_realtime` publication never fires, and one such binding can
 * silence every other binding on the same channel. Established by ORCH-0854
 * after it shipped twice (ORCH-0816 orders, ORCH-0854 tickets); tightened by
 * #4943 B12.
 *
 * Rules (exit 1 on any breach):
 *   1. Every binding names its table: a string literal, or a `const NAME =
 *      "table"` declared in the same file. A binding with no table (it would
 *      receive every published table in the schema) or a table name the gate
 *      cannot resolve fails.
 *   2. The table is in PUBLICATION_TABLES, the exact publication after every
 *      migration has run. The only other way through is an exact
 *      (file, table, count) row in KNOWN_UNPUBLISHED_BINDINGS, the dead
 *      bindings #4943 B12's app slice removes. There is no comment exemption.
 *   3. KNOWN_UNPUBLISHED_BINDINGS only shrinks: a row whose bindings are gone,
 *      or whose count no longer matches, fails until the row is removed or
 *      corrected, and a row naming a published table fails.
 *   4. PUBLICATION_TABLES equals the list pinned by the pg17 replay test
 *      PIN_SUITE (between its `-- publication-pin:begin` and
 *      `-- publication-pin:end` markers), so this list cannot drift from what
 *      the migrations actually build. Adding or removing a publication table
 *      means a migration, the pg17 pin and this list, in the same PR.
 *
 * Scope: every client and server tree that can open a Realtime channel
 * (see DEFAULT_SCAN_DIRS). Tests are skipped. `--scan-dir <dir>` (repeatable)
 * narrows the scope for self-tests (paths relative to the working directory).
 *
 * MINGLA-INVARIANT: I-4943-B12-REALTIME-BINDINGS-PUBLISHED | issue #4943 | every postgres_changes binding in a client or server tree names a table in the supabase_realtime publication (pinned by the pg17 replay test), apart from the listed dead bindings, which only shrink
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * PUBLICATION_TABLES — the public tables in `supabase_realtime` after a full
 * migration replay, #4943 B12 included (its migration drops ten tables
 * nobody listens to; production matched this list after the trim). Must equal the pin in PIN_SUITE (rule 4).
 */
const PUBLICATION_TABLES = new Set([
  "agent_activity_events",
  "board_card_messages",
  "board_card_rsvps",
  "board_messages",
  "board_participant_presence",
  "board_saved_cards",
  "board_votes",
  "brand_enquiries",
  "brand_group_reads",
  "calendar_entries",
  "chat_plans",
  "collaboration_invites",
  "collaboration_sessions",
  "conversation_participant_lifecycle",
  "conversation_participants",
  "conversation_presence",
  "conversations",
  "direct_message_reactions",
  "door_pay_codes",
  "event_rsvps",
  "friends",
  "group_join_requests",
  "guest_roster_change_events",
  "message_media_views",
  "messages",
  "notifications",
  "ops_app_error_signals",
  "orders",
  "pair_requests",
  "pairings",
  "reservations",
  "session_participants",
  "support_attachments",
  "support_tickets",
  "team_message_reactions",
  "team_messages",
  "team_thread_members",
  "team_threads",
  "ticket_checkout_sessions",
  "tickets",
  "venue_orders",
  "venue_till_sales",
  "venue_waitlist",
]);

const PIN_SUITE =
  "supabase/migrations/__tests__/issue_4943_b12_publication_pin.implementor.pg17.test.sql";

/**
 * KNOWN_UNPUBLISHED_BINDINGS — bindings on unpublished tables that exist in
 * the shipped apps today. They never fire (removing them cannot lose an update
 * that ever arrived). #4943 B12's app slice (OTA-E Explorer, OTA-H Host)
 * removes them; each removal deletes or lowers its row here in the same PR.
 * Key: "<repo-relative file>|<table>", value: number of bindings.
 */
const KNOWN_UNPUBLISHED_BINDINGS = new Map([
  ["app-mobile/src/hooks/useBoardQueries.ts|boards", 1],
  ["app-mobile/src/hooks/useBoardQueries.ts|board_collaborators", 1],
  ["app-mobile/src/hooks/useBoardQueries.ts|board_experiences", 1],
  ["app-mobile/src/services/realtimeService.ts|boards", 1],
  ["app-mobile/src/services/realtimeService.ts|board_collaborators", 2],
  ["app-mobile/src/services/realtimeService.ts|board_user_swipe_states", 1],
  ["app-mobile/src/hooks/useSessionDiscussion.ts|message_reads", 1],
  ["mingla-business/src/realtime/stripeStatusChannel.ts|stripe_connect_accounts", 1],
  ["mingla-business/src/hooks/useBrandStripeBankVerification.ts|stripe_external_accounts", 1],
  ["mingla-business/src/hooks/useEventWaitlist.ts|waitlist_entries", 1],
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../../..");

const DEFAULT_SCAN_DIRS = [
  "app-mobile/app",
  "app-mobile/src",
  "mingla-business/app",
  "mingla-business/src",
  "mingla-admin/src",
  "mingla-marketing",
  "mingla-sites",
  "mingla-site-cms",
  "supabase/functions",
  "tools",
  "packages",
];

const SKIP_DIRS = new Set([
  "node_modules", "__tests__", "__mocks__", "dist", "build", "coverage", "ios", "android", "out",
]);

function argValues(name) {
  const values = [];
  for (let i = 0; i < process.argv.length; i += 1) {
    if (process.argv[i] === name && process.argv[i + 1]) {
      values.push(process.argv[i + 1]);
      i += 1;
    }
  }
  return values;
}

const requestedScanDirs = argValues("--scan-dir");
const selfTest = requestedScanDirs.length > 0;
const scanBase = selfTest ? process.cwd() : repoRoot;
const scanDirs = (selfTest ? requestedScanDirs : DEFAULT_SCAN_DIRS).map((dir) =>
  path.isAbsolute(dir) ? dir : path.resolve(scanBase, dir),
);

function walk(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      out.push(...walk(full));
    } else if (
      /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(entry.name) &&
      !/\.(test|spec)\.[a-z]+$/i.test(entry.name) &&
      !/\.d\.ts$/i.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

const failures = [];

// Rule 4: the list equals the pg17 replay pin.
function readPin() {
  let src;
  try {
    src = fs.readFileSync(path.join(repoRoot, PIN_SUITE), "utf8");
  } catch {
    failures.push(`the pg17 publication pin ${PIN_SUITE} is missing`);
    return null;
  }
  const block = /--\s*publication-pin:begin([\s\S]*?)--\s*publication-pin:end/.exec(src);
  if (!block) {
    failures.push(`${PIN_SUITE} has no publication-pin:begin/end block`);
    return null;
  }
  return new Set([...block[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]));
}
const pin = readPin();
if (pin) {
  for (const t of PUBLICATION_TABLES) {
    if (!pin.has(t)) failures.push(`PUBLICATION_TABLES has \`${t}\` but the pg17 pin does not`);
  }
  for (const t of pin) {
    if (!PUBLICATION_TABLES.has(t)) failures.push(`the pg17 pin has \`${t}\` but PUBLICATION_TABLES does not`);
  }
}
for (const key of KNOWN_UNPUBLISHED_BINDINGS.keys()) {
  const table = key.split("|")[1];
  if (PUBLICATION_TABLES.has(table)) {
    failures.push(`KNOWN_UNPUBLISHED_BINDINGS lists \`${key}\` but \`${table}\` is published; remove the row`);
  }
}

const bindingRe = /\.on\(\s*["'`]postgres_changes["'`]\s*,\s*\{([\s\S]*?)\}/g;
const tableKeyRe = /\btable\s*:\s*([^,\n}]+)/;
const seen = new Map();
let bindingCount = 0;

for (const dir of scanDirs) {
  for (const file of walk(dir)) {
    const src = fs.readFileSync(file, "utf8");
    if (!src.includes("postgres_changes")) continue;
    const rel = path.relative(scanBase, file).split(path.sep).join("/");
    let match;
    bindingRe.lastIndex = 0;
    while ((match = bindingRe.exec(src)) !== null) {
      bindingCount += 1;
      const line = src.slice(0, match.index).split(/\r?\n/).length;
      const where = `${rel}:${line}`;
      const tableExpr = tableKeyRe.exec(match[1]);
      if (!tableExpr) {
        failures.push(`${where} binds postgres_changes without a table (it would receive every published table); name the table`);
        continue;
      }
      const expr = tableExpr[1].trim();
      let table = null;
      const literal = /^["'`]([A-Za-z0-9_]+)["'`]$/.exec(expr);
      if (literal) {
        table = literal[1];
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(expr)) {
        const decl = new RegExp(
          `\\bconst\\s+${expr}\\s*(?::\\s*[A-Za-z]+\\s*)?=\\s*["'\`]([A-Za-z0-9_]+)["'\`]`,
        ).exec(src);
        if (decl) table = decl[1];
      }
      if (!table) {
        failures.push(`${where} binds postgres_changes with a table name the gate cannot resolve (\`${expr}\`); use a literal or a same-file const`);
        continue;
      }
      if (PUBLICATION_TABLES.has(table)) continue;
      const key = `${rel}|${table}`;
      seen.set(key, (seen.get(key) || 0) + 1);
      if (!KNOWN_UNPUBLISHED_BINDINGS.has(key)) {
        failures.push(`${where} binds \`${table}\`, which is not in the supabase_realtime publication; the binding never fires`);
      }
    }
  }
}

// Rule 3: the dead-binding list only shrinks (checked on full-scope runs).
if (!selfTest) {
  for (const [key, count] of KNOWN_UNPUBLISHED_BINDINGS) {
    const actual = seen.get(key) || 0;
    if (actual === 0) {
      failures.push(`KNOWN_UNPUBLISHED_BINDINGS row \`${key}\` has no binding left; remove the row`);
    } else if (actual !== count) {
      failures.push(`KNOWN_UNPUBLISHED_BINDINGS row \`${key}\` lists ${count} binding(s) but ${actual} exist; the list only shrinks`);
    }
  }
}

console.log(
  `\nI-PROPOSED-BV: REALTIME_TABLE_IN_PUBLICATION_OR_NO_SUBSCRIPTION\n` +
    `Scanned ${bindingCount} postgres_changes binding(s); the publication has ${PUBLICATION_TABLES.size} tables; ` +
    `${KNOWN_UNPUBLISHED_BINDINGS.size} known dead binding row(s) wait for #4943 B12's app slice.\n`,
);

if (failures.length === 0) {
  console.log("  [PASS] every binding names a published table (or a listed dead binding), and the list matches the pg17 pin.\n");
  process.exit(0);
}
for (const f of failures) console.log(`  [FAIL] ${f}`);
console.log(
  `\nFix: bind only tables in the publication. To publish a table, add a migration with\n` +
    `ALTER PUBLICATION supabase_realtime ADD TABLE public.<table>, and add the table to the pin in\n` +
    `${PIN_SUITE} and to PUBLICATION_TABLES here, in the same PR.\n`,
);
process.exit(1);
