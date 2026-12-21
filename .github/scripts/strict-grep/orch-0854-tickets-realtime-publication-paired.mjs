#!/usr/bin/env node
/* eslint-disable no-console */
// MINGLA-INVARIANT: I-4943-B12-REALTIME-BINDINGS-PUBLISHED | issue #4943 | every postgres_changes binding in a client or server tree names a table in the supabase_realtime publication (pinned by the pg17 replay test), apart from the listed dead bindings, which only shrink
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
 *   1. Every binding (`.on(` or generic `.on<T>(`, with "postgres_changes"
 *      as a literal or a single same-file const) names its schema and table:
 *      string literals, or a `const NAME = "value"` declared once in the same
 *      file (a name declared twice is ambiguous and fails). A binding with no
 *      table or schema, a name the gate cannot resolve, a non-public schema,
 *      or a "postgres_changes" literal in any other shape (comparisons aside)
 *      fails. `--self-test` runs the fixtures for each shape.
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
 * (see DEFAULT_SCAN_DIRS). Tests and comments are skipped. `--scan-dir <dir>`
 * (repeatable) narrows the scope (paths relative to the working directory).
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

/**
 * Blank out comments (keeping newlines, so line numbers hold) while leaving
 * string and template literals intact. Prose that mentions postgres_changes
 * is not a binding.
 */
function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") { out += n ?? ""; i += 2; continue; }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; out += c; i += 1; continue; }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i += 1; }
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i += 1; }
      out += "  ";
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** The balanced `{...}` starting at `start` (which must be `{`), strings respected. */
function balancedObject(src, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return null;
}

const IDENT = "[A-Za-z_$][A-Za-z0-9_$]*";
const LITERAL_RE = /^["'`]([A-Za-z0-9_]+)["'`]$/;

/**
 * Resolve an expression to a literal: a string literal, or an identifier with
 * exactly one same-file `const NAME = "value"`. Two or more declarations of the
 * name (shadowing in another scope) are ambiguous and fail closed.
 */
function resolveName(expr, src) {
  const literal = LITERAL_RE.exec(expr);
  if (literal) return { value: literal[1] };
  if (!new RegExp(`^${IDENT}$`).test(expr)) return { error: `\`${expr}\` is not a literal or a same-file const` };
  const escaped = expr.replace(/\$/g, "\\$");
  const anyDecl = [...src.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\b(?!\\s*[,)])`, "g"))];
  if (anyDecl.length === 0) return { error: `\`${expr}\` has no same-file const` };
  if (anyDecl.length > 1) return { error: `\`${expr}\` is declared ${anyDecl.length} times in the file (ambiguous)` };
  const decl = new RegExp(
    `\\bconst\\s+${escaped}\\s*(?::\\s*[A-Za-z_][A-Za-z0-9_<>\\[\\]|" ']*?\\s*)?=\\s*["'\`]([A-Za-z0-9_]+)["'\`]\\s*(?:as\\s+const\\s*)?[;\\n]`,
  ).exec(src);
  if (!decl) return { error: `\`${expr}\` is not a const bound to a plain string` };
  return { value: decl[1] };
}

// `.on(` or `.on<...>(` then the first argument, then the options object.
const CALL_RE = new RegExp(`\\.on\\s*(?:<[^()]*?>)?\\s*\\(\\s*(["'\`][^"'\`]*["'\`]|${IDENT})\\s*,\\s*\\{`, "g");
const PG_LITERAL_RE = /["'`]postgres_changes["'`]/g;
const keyRe = (key) => new RegExp(`(?:^|[\\s,{])${key}\\s*:\\s*([^,\\n}]+)`);

/**
 * Scan source files and return { failures, seen, bindingCount }. `seen` counts
 * unpublished bindings by "<rel>|<table>" for the shrink-only check.
 */
function scanTrees(scanDirs, scanBase, publication, knownDead) {
  const failures = [];
  const seen = new Map();
  let bindingCount = 0;
  for (const dir of scanDirs) {
    for (const file of walk(dir)) {
      const raw = fs.readFileSync(file, "utf8");
      if (!raw.includes("postgres_changes")) continue;
      const src = stripComments(raw);
      if (!src.includes("postgres_changes")) continue;
      const rel = path.relative(scanBase, file).split(path.sep).join("/");
      const lineOf = (index) => src.slice(0, index).split("\n").length;
      const accounted = new Set();

      CALL_RE.lastIndex = 0;
      let match;
      while ((match = CALL_RE.exec(src)) !== null) {
        const first = match[1];
        const firstLiteral = LITERAL_RE.exec(first) || /^["'`]([^"'`]*)["'`]$/.exec(first);
        let isBinding = false;
        if (firstLiteral) {
          isBinding = firstLiteral[1] === "postgres_changes";
          if (isBinding) accounted.add(match.index + match[0].indexOf(first));
        } else {
          const resolved = resolveName(first, src);
          if (resolved.value === "postgres_changes") {
            isBinding = true;
          } else if (resolved.error && new RegExp(`\\b${first.replace(/\$/g, "\\$")}\\b[\\s\\S]{0,80}postgres_changes|postgres_changes[\\s\\S]{0,80}\\b${first.replace(/\$/g, "\\$")}\\b`).test(src)) {
            // An event name held in a variable near a postgres_changes literal
            // that the gate cannot pin to one value: fail closed.
            failures.push(`${rel}:${lineOf(match.index)} binds .on(${first}, …) and the gate cannot prove whether ${first} is postgres_changes (${resolved.error})`);
            continue;
          }
          if (isBinding) {
            for (const decl of src.matchAll(new RegExp(`\\bconst\\s+${first.replace(/\$/g, "\\$")}\\b[^=]*=\\s*(["'\`]postgres_changes["'\`])`, "g"))) {
              accounted.add(decl.index + decl[0].lastIndexOf(decl[1]));
            }
          }
        }
        if (!isBinding) continue;

        bindingCount += 1;
        const where = `${rel}:${lineOf(match.index)}`;
        const options = balancedObject(src, match.index + match[0].length - 1);
        if (options === null) {
          failures.push(`${where} binds postgres_changes with options the gate cannot read`);
          continue;
        }
        const schemaExpr = keyRe("schema").exec(options);
        const tableExpr = keyRe("table").exec(options);
        if (!tableExpr) {
          failures.push(`${where} binds postgres_changes without a table (it would receive every published table); name the table`);
          continue;
        }
        if (!schemaExpr) {
          failures.push(`${where} binds postgres_changes without a schema; name it`);
          continue;
        }
        const schema = resolveName(schemaExpr[1].trim(), src);
        const table = resolveName(tableExpr[1].trim(), src);
        if (schema.error || table.error) {
          failures.push(`${where} binds postgres_changes with a schema or table the gate cannot resolve (${schema.error || table.error})`);
          continue;
        }
        if (schema.value === "public" && publication.has(table.value)) continue;
        const qualified = schema.value === "public" ? table.value : `${schema.value}.${table.value}`;
        const key = `${rel}|${qualified}`;
        seen.set(key, (seen.get(key) || 0) + 1);
        if (!knownDead.has(key)) {
          failures.push(`${where} binds \`${qualified}\`, which is not in the supabase_realtime publication; the binding never fires`);
        }
      }

      // Every postgres_changes string literal must belong to a binding the
      // gate read; anything else is a shape the gate does not understand.
      PG_LITERAL_RE.lastIndex = 0;
      let lit;
      while ((lit = PG_LITERAL_RE.exec(src)) !== null) {
        // A comparison (payload.extension === "postgres_changes") reads a
        // status event; it binds nothing.
        const before = src.slice(Math.max(0, lit.index - 6), lit.index);
        const after = src.slice(lit.index + lit[0].length, lit.index + lit[0].length + 6);
        if (/[=!]==?\s*$/.test(before) || /^\s*[=!]==?/.test(after)) continue;
        if (!accounted.has(lit.index)) {
          failures.push(`${rel}:${lineOf(lit.index)} uses "postgres_changes" in a shape the gate cannot read (not .on("postgres_changes", { … }) or a single const passed to .on)`);
        }
      }
    }
  }
  return { failures, seen, bindingCount };
}

function readPin(failures) {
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

function runSelfTest() {
  const os = process.env.TMPDIR || "/tmp";
  const root = fs.mkdtempSync(path.join(os, "orch-0854-self-test-"));
  const cases = [
    ["published literal", `ch.on("postgres_changes", { event: "*", schema: "public", table: "orders" }, f);`, 0],
    ["published const table", `const T = "tickets";\nch.on("postgres_changes", { event: "*", schema: "public", table: T }, f);`, 0],
    ["template filter with braces", "ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', filter: `user_id=eq.${id}`, table: 'notifications' }, f);", 0],
    ["comment mention only", `// we used to listen to postgres_changes on community_posts\nconst x = 1;`, 0],
    ["unpublished literal", `ch.on("postgres_changes", { event: "*", schema: "public", table: "community_posts" }, f);`, 1],
    ["generic .on<T>", `ch.on<Row>("postgres_changes", { event: "*", schema: "public", table: "community_posts" }, f);`, 1],
    ["generic nested .on<Record<…>>", `ch.on<Record<string, unknown>>("postgres_changes", { event: "*", schema: "public", table: "team_mentions" }, f);`, 1],
    ["non-public schema", `ch.on("postgres_changes", { event: "*", schema: "private", table: "orders" }, f);`, 1],
    ["missing schema", `ch.on("postgres_changes", { event: "*", table: "orders" }, f);`, 1],
    ["no table", `ch.on("postgres_changes", { event: "*", schema: "public" }, f);`, 1],
    ["unresolvable table", `ch.on("postgres_changes", { event: "*", schema: "public", table: pick() }, f);`, 1],
    ["event name in a const", `const EV = "postgres_changes";\nch.on(EV, { event: "*", schema: "public", table: "community_posts" }, f);`, 1],
    ["event name in a const, published", `const EV = "postgres_changes";\nch.on(EV, { event: "*", schema: "public", table: "orders" }, f);`, 0],
    ["event name in a parameter", `function sub(kind) { const k = "postgres_changes"; return ch.on(kind, { event: "*", schema: "public", table: "orders" }, f); }`, 1],
    ["duplicate const table", `const T = "orders";\nfunction g() { const T = "community_posts"; ch.on("postgres_changes", { event: "*", schema: "public", table: T }, f); }`, 1],
    ["status comparison only", `if (payload?.extension === "postgres_changes") onError();`, 0],
    ["postgres_changes in another shape", `subscribe({ type: "postgres_changes", table: "community_posts" });`, 1],
  ];
  const publication = new Set(["orders", "tickets", "notifications"]);
  let bad = 0;
  cases.forEach(([name, body, expectFailures], index) => {
    const dir = path.join(root, `case${index}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "a.ts"), `${body}\n`);
    const { failures } = scanTrees([dir], root, publication, new Map());
    const failed = failures.length > 0;
    const ok = failed === (expectFailures > 0);
    if (!ok) bad += 1;
    console.log(`  [${ok ? "ok" : "BROKEN"}] ${name}: ${failed ? `fails (${failures[0]})` : "passes"}`);
  });
  fs.rmSync(root, { recursive: true, force: true });
  console.log(bad === 0 ? `\nself-test PASS (${cases.length} cases)\n` : `\nself-test FAIL (${bad} of ${cases.length} cases)\n`);
  process.exit(bad === 0 ? 0 : 1);
}

if (process.argv.includes("--self-test")) runSelfTest();

const requestedScanDirs = argValues("--scan-dir");
const narrowed = requestedScanDirs.length > 0;
const scanBase = narrowed ? process.cwd() : repoRoot;
const scanDirs = (narrowed ? requestedScanDirs : DEFAULT_SCAN_DIRS).map((dir) =>
  path.isAbsolute(dir) ? dir : path.resolve(scanBase, dir),
);

const failures = [];

// Rule 4: the list equals the pg17 replay pin.
const pin = readPin(failures);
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

const scan = scanTrees(scanDirs, scanBase, PUBLICATION_TABLES, KNOWN_UNPUBLISHED_BINDINGS);
failures.push(...scan.failures);

// Rule 3: the dead-binding list only shrinks (checked on full-scope runs).
if (!narrowed) {
  for (const [key, count] of KNOWN_UNPUBLISHED_BINDINGS) {
    const actual = scan.seen.get(key) || 0;
    if (actual === 0) {
      failures.push(`KNOWN_UNPUBLISHED_BINDINGS row \`${key}\` has no binding left; remove the row`);
    } else if (actual !== count) {
      failures.push(`KNOWN_UNPUBLISHED_BINDINGS row \`${key}\` lists ${count} binding(s) but ${actual} exist; the list only shrinks`);
    }
  }
}

console.log(
  `\nI-PROPOSED-BV: REALTIME_TABLE_IN_PUBLICATION_OR_NO_SUBSCRIPTION\n` +
    `Scanned ${scan.bindingCount} postgres_changes binding(s); the publication has ${PUBLICATION_TABLES.size} tables; ` +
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
