#!/usr/bin/env node
// Issue #4943 gate G1 — read-path classification scanner.
//
// Lists every Supabase read named in source across the scopes of
// docs/contracts/read-path-classification.json: `.rpc('<name>'`, `.from('<name>'`
// and the anonymous server caller `requestRpcJson('<name>'`. Test files are
// skipped. Usage: node scripts/ci/issue-4943-read-paths.mjs  (prints the
// inventory as JSON: name -> { kinds, files }).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const PATTERNS = [
  { kind: "rpc", re: /\.rpc\(\s*['"]([A-Za-z0-9_]+)['"]/g },
  { kind: "table", re: /\.from\(\s*['"]([A-Za-z0-9_]+)['"]/g },
  { kind: "rpc", re: /requestRpcJson\(\s*['"]([A-Za-z0-9_]+)['"]/g },
];

const isTestPath = (p) => /(^|\/)__tests__\/|\.test\.|\.spec\.|(^|\/)fixtures\//.test(p);
const SOURCE = /\.(ts|tsx|js|mjs|cjs)$/;

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (SOURCE.test(entry)) out.push(full);
  }
}

/** Strip // and block comments so a read named in a comment is not a read. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`\\])\/\/.*$/gm, "$1");
}

export function scanScope(scope, root = REPO_ROOT) {
  const files = [];
  const abs = join(root, scope.path);
  if (statSync(abs).isDirectory()) walk(abs, files);
  else files.push(abs);
  const filePattern = scope.filePattern ? new RegExp(scope.filePattern) : null;
  const found = [];
  for (const file of files) {
    const rel = relative(root, file);
    if (isTestPath(rel)) continue;
    if (filePattern && !filePattern.test(rel)) continue;
    const src = stripComments(readFileSync(file, "utf8"));
    for (const { kind, re } of PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src)) !== null) found.push({ name: m[1], kind, file: rel });
    }
  }
  return found;
}

export function loadContract(root = REPO_ROOT) {
  return JSON.parse(readFileSync(join(root, "docs/contracts/read-path-classification.json"), "utf8"));
}

export function inventory(contract, root = REPO_ROOT) {
  const byName = new Map();
  for (const scope of contract.scopes) {
    for (const hit of scanScope(scope, root)) {
      const row = byName.get(hit.name) ?? { kinds: new Set(), files: new Set(), scopes: new Set() };
      row.kinds.add(hit.kind);
      row.files.add(hit.file);
      row.scopes.add(scope.id);
      byName.set(hit.name, row);
    }
  }
  return byName;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const inv = inventory(loadContract());
  const out = {};
  for (const [name, row] of [...inv.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[name] = { kinds: [...row.kinds].sort(), scopes: [...row.scopes].sort(), files: [...row.files].sort() };
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

const CLASSES = new Set(["shared", "per_user", "unreviewed"]);
const SERVED_BY = new Set(["snapshot", "snapshot_read", "request_path_pending"]);

/** Every rule of gate G1, as a list of human-readable violations (empty = pass). */
export function violations(contract, inv) {
  const out = [];
  const reads = contract.reads ?? {};
  for (const [name, row] of inv) {
    if (!reads[name]) out.push(`unclassified read ${name} in ${[...row.files].join(", ")}`);
  }
  for (const [name, entry] of Object.entries(reads)) {
    if (!CLASSES.has(entry.class)) out.push(`${name}: unknown class ${entry.class}`);
    const row = inv.get(name);
    if (!row && !entry.sqlOnly) out.push(`${name}: classified but no longer read anywhere (remove it, or mark sqlOnly)`);
    if (entry.class !== "shared") {
      if (entry.allowedCallers || entry.pendingCallers || entry.builderOnly) {
        out.push(`${name}: only shared reads carry callers or builderOnly`);
      }
      continue;
    }
    if (!SERVED_BY.has(entry.servedBy)) out.push(`${name}: unknown servedBy ${entry.servedBy}`);
    const allowed = new Set([...(entry.allowedCallers ?? []), ...(entry.pendingCallers ?? [])]);
    const actual = row ? [...row.files] : [];
    for (const file of actual) {
      if (!allowed.has(file)) out.push(`${name}: shared read called on the request path from ${file} (serve it from a snapshot)`);
    }
    for (const file of allowed) {
      if (!actual.includes(file)) out.push(`${name}: listed caller ${file} no longer calls it (remove it from the contract)`);
    }
    if (entry.servedBy === "snapshot_read") {
      for (const file of entry.allowedCallers ?? []) {
        if (!file.startsWith("mingla-business/api/explore/")) out.push(`${name}: the snapshot read may only be called by a CDN route under mingla-business/api/explore/ (found ${file})`);
      }
      if ((entry.pendingCallers ?? []).length > 0) out.push(`${name}: a snapshot read has no pending callers`);
    }
    if ((entry.pendingCallers ?? []).length > 0 && !entry.pendingStep) out.push(`${name}: pending callers need a pendingStep`);
  }
  return out;
}
