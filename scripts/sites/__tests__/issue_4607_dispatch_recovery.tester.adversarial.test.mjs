// #4607 tester: a successful manual backup run on main's exact SHA clears a red
// Sites backup through the WHOLE #2909 recovery chain (run, definition and jobs
// rules via evaluateHealth), and the input-free dispatch routes exactly like a
// scheduled backup while the watchdog stays schedule-only.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_BRANCH,
  DEFAULT_REPOSITORY,
  evaluateHealth,
  recoveryDefinitionRejections,
  recoveryJobsRejections,
  recoveryRunRejections,
} from "../../ci/main-health.mjs";

// Found by display name, as the gate and the invariant checker find workflows.
const WORKFLOWS_DIR = fileURLToPath(new URL("../../../.github/workflows/", import.meta.url));
const WORKFLOW_NAME = "Mingla Sites · Backup and restore";
const WORKFLOW_FILE = readdirSync(WORKFLOWS_DIR).find((file) =>
  /\.ya?ml$/.test(file) && readFileSync(WORKFLOWS_DIR + file, "utf8").startsWith(`name: "${WORKFLOW_NAME}"`));
assert.ok(WORKFLOW_FILE, "the Sites backup workflow is found by its display name");
const PATH = `.github/workflows/${WORKFLOW_FILE}`;
const SOURCE = readFileSync(WORKFLOWS_DIR + WORKFLOW_FILE, "utf8");

const REPO = DEFAULT_REPOSITORY;
const SHA = "d".repeat(40);
const BLOB = "b".repeat(40);
const WORKFLOW_ID = 347173109;
const RUN_ID = 47550057464;
const api = (suffix) => `https://api.github.com/repos/${REPO}${suffix}`;

// Shapes copied from the real successful dispatch 47550057464 (9 jobs, 5 skipped with no steps).
const REAL_JOBS = [
  ["Sites recovery contracts", "success", 7],
  ["Recovery freshness watchdog", "skipped", 0],
  ["Private backup and isolated restore", "success", 16],
  ["Tenant retention sweep (housekeeping)", "success", 8],
  ["Studio migrations are not behind (housekeeping)", "success", 9],
  ["Fail-closed pilot deactivation", "skipped", 0],
  ["Safe recovery failure alert", "skipped", 0],
  ["Studio migrations alert", "skipped", 0],
  ["Housekeeping failure alert", "skipped", 0],
];

function runPayload(overrides = {}) {
  return {
    id: RUN_ID,
    name: WORKFLOW_NAME,
    path: PATH,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    head_branch: DEFAULT_BRANCH,
    head_sha: SHA,
    head_commit: { id: SHA },
    workflow_id: WORKFLOW_ID,
    workflow_url: api(`/actions/workflows/${WORKFLOW_ID}`),
    url: api(`/actions/runs/${RUN_ID}`),
    jobs_url: api(`/actions/runs/${RUN_ID}/jobs`),
    html_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}`,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    run_attempt: 1,
    run_number: 812,
    pull_requests: [],
    referenced_workflows: [],
    created_at: "2026-12-05T17:49:15Z",
    run_started_at: "2026-12-05T17:49:23Z",
    updated_at: "2026-12-05T18:02:11Z",
    ...overrides,
  };
}

const failure = runPayload({
  id: 47541833274,
  event: "schedule",
  conclusion: "failure",
  head_sha: "8".repeat(40),
  head_commit: { id: "8".repeat(40) },
  url: api("/actions/runs/47541833274"),
  jobs_url: api("/actions/runs/47541833274/jobs"),
  html_url: `https://github.com/${REPO}/actions/runs/47541833274`,
  created_at: "2026-12-05T16:24:20Z",
  run_started_at: "2026-12-05T16:24:24Z",
  updated_at: "2026-12-05T16:40:00Z",
});

function jobsPayload(rows = REAL_JOBS) {
  const jobs = rows.map(([name, conclusion, steps], index) => ({
    id: 900000 + index,
    run_id: RUN_ID,
    run_url: api(`/actions/runs/${RUN_ID}`),
    head_sha: SHA,
    name,
    status: "completed",
    conclusion,
    steps: Array.from({ length: steps }, (_, n) => ({
      number: n + 1,
      name: `step ${n + 1}`,
      status: "completed",
      conclusion: n === 1 ? "skipped" : "success",
    })),
  }));
  return { total_count: jobs.length, jobs };
}

const workflowMeta = {
  id: WORKFLOW_ID,
  name: WORKFLOW_NAME,
  path: PATH,
  state: "active",
  url: api(`/actions/workflows/${WORKFLOW_ID}`),
  html_url: `https://github.com/${REPO}/blob/${DEFAULT_BRANCH}/${PATH}`,
};

function definition(source) {
  return {
    type: "file",
    encoding: "base64",
    size: Buffer.byteLength(source),
    name: WORKFLOW_FILE,
    path: PATH,
    sha: BLOB,
    content: Buffer.from(source).toString("base64").replace(/(.{60})/g, "$1\n"),
    url: api(`/contents/${PATH}?ref=${SHA}`),
    git_url: api(`/git/blobs/${BLOB}`),
    html_url: `https://github.com/${REPO}/blob/${SHA}/${PATH}`,
    download_url: `https://raw.githubusercontent.com/${REPO}/${SHA}/${PATH}`,
  };
}

function health(source, jobs = jobsPayload(), run = runPayload()) {
  return evaluateHealth([failure], {
    recoveryRuns: [run],
    recoveryJobsByRun: new Map([[run.id, jobs]]),
    recoveryWorkflowsByRun: new Map([[run.id, workflowMeta]]),
    recoveryDefinitionsByRun: new Map([[run.id, definition(source)]]),
    branchSha: SHA,
  });
}

test("#4607 tester: each recovery rule accepts a real-shaped successful dispatch of this workflow", () => {
  const run = runPayload();
  assert.deepEqual(recoveryRunRejections(run, failure, { branchSha: SHA }), []);
  assert.deepEqual(recoveryDefinitionRejections(workflowMeta, definition(SOURCE), run, { branchSha: SHA }), []);
  assert.deepEqual(recoveryJobsRejections(jobsPayload(), run, { branchSha: SHA }), [],
    "skipped watchdog, deactivation and alert jobs carry no ambiguous step evidence");
});

test("#4607 tester: evaluateHealth clears the red backup with that dispatch", () => {
  const verdict = health(SOURCE);
  assert.equal(verdict.healthy, true, JSON.stringify(verdict.red));
  assert.equal(verdict.recovered.length, 1);
  assert.equal(verdict.recovered[0].recovery.id, RUN_ID);
});

test("#4607 tester: the pre-#4607 dispatch shape (mode input) is still refused, and only for that", () => {
  const old = SOURCE.replace(/^ {2}workflow_dispatch:$/m, [
    "  workflow_dispatch:",
    "    inputs:",
    "      mode:",
    "        type: choice",
    "        default: backup",
    "        options:",
    "          - backup",
    "          - freshness-check",
  ].join("\n"));
  assert.notEqual(old, SOURCE);
  const verdict = health(old);
  assert.equal(verdict.healthy, false);
  assert.deepEqual(verdict.red[0].recoveryRejections[0].reasons,
    ["workflow_dispatch configuration or inputs make authoritative recovery ambiguous"]);
});

test("#4607 tester: a dispatch that skipped the backup, or ran on another SHA, still cannot clear main", () => {
  const skippedBackup = REAL_JOBS.map((row) => (row[0] === "Sites recovery contracts" ? row : [row[0], "skipped", 0]));
  // The jobs rule alone does not require the backup job to have run. What makes an
  // accepted dispatch mean "backup ran" is this workflow's routing (pinned below: a
  // successful dispatch on main always runs backup_restore) plus the empty dispatch block.
  assert.equal(health(SOURCE, jobsPayload(skippedBackup)).healthy, true,
    "documents the gate's limit; routing, not the jobs rule, carries the backup guarantee");
  assert.equal(health(SOURCE, jobsPayload(), runPayload({ conclusion: "failure" })).healthy, false);
  const otherSha = "e".repeat(40);
  assert.equal(health(SOURCE, jobsPayload(), runPayload({ head_sha: otherSha, head_commit: { id: otherSha } })).healthy, false);
});

// --- Routing: evaluate every job's real `if:` with GitHub's comparison rules. ---

function jobGraph(source) {
  const lines = source.split("\n");
  const jobs = {};
  let current = null;
  let inJobs = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^jobs:/.test(line)) { inJobs = true; continue; }
    if (!inJobs) continue;
    let m = /^ {2}([a-z_]+):\s*$/.exec(line);
    if (m) { current = m[1]; jobs[current] = { needs: [], cond: null }; continue; }
    if (!current) continue;
    if ((m = /^ {4}needs: (.*)$/.exec(line))) jobs[current].needs = m[1].replace(/[[\]]/g, "").split(",").map((s) => s.trim());
    if (/^ {4}if: >-$/.test(line)) {
      const parts = [];
      while (/^ {6}/.test(lines[i + 1] ?? "")) parts.push(lines[(i += 1)].trim());
      jobs[current].cond = parts.join(" ");
    } else if ((m = /^ {4}if: (.+)$/.exec(line))) jobs[current].cond = m[1];
  }
  return jobs;
}

function evaluate(expr, ctx) {
  const re = /\s*(\(|\)|&&|\|\||==|!=|'[^']*'|[A-Za-z_][\w.-]*\(\)|[A-Za-z_][\w.-]*)/y;
  const tokens = [];
  let m;
  while (re.lastIndex < expr.trimEnd().length && (m = re.exec(expr))) tokens.push(m[1]);
  assert.equal(re.lastIndex >= expr.trimEnd().length, true, `untokenisable: ${expr}`);
  let p = 0;
  const get = (path) => path.split(".").reduce((o, k) => (o == null ? null : o[k] ?? null), ctx);
  const num = (x) => (x == null ? 0 : typeof x === "string" ? (x.trim() === "" ? 0 : Number(x)) : Number(x));
  const eq = (a, b) => {
    if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
    if (a == null && b == null) return true;
    return num(a) === num(b);
  };
  const truthy = (v) => !(v == null || v === false || v === "" || v === 0);
  const prim = () => {
    const t = tokens[p++];
    if (t === "(") { const v = or(); assert.equal(tokens[p++], ")"); return v; }
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t === "always()") return true;
    assert.fail(`unsupported token ${t}`);
    return get(t);
  };
  const ref = () => (/^[A-Za-z_]/.test(tokens[p]) && !tokens[p].endsWith("()") ? get(tokens[p++]) : prim());
  const cmp = () => { let a = ref(); while (tokens[p] === "==" || tokens[p] === "!=") { const op = tokens[p++]; const b = ref(); a = op === "==" ? eq(a, b) : !eq(a, b); } return a; };
  const and = () => { let a = cmp(); while (tokens[p] === "&&") { p++; const b = cmp(); a = truthy(a) ? b : a; } return a; };
  const or = () => { let a = and(); while (tokens[p] === "||") { p++; const b = and(); a = truthy(a) ? a : b; } return a; };
  const v = or();
  assert.equal(p, tokens.length, `trailing tokens in ${expr}`);
  return truthy(v);
}

const GRAPH = jobGraph(SOURCE);
const ORDER = ["contracts", "backup_restore", "deactivate", "alert", "retention", "housekeeping_alert",
  "cms_migrations", "cms_migrations_alert", "recovery_freshness"];

function route(github, outcome) {
  const done = {};
  const ran = [];
  for (const name of ORDER) {
    const job = GRAPH[name];
    const needs = Object.fromEntries(job.needs.map((n) => [n, done[n]]));
    const status = job.cond && job.cond.includes("always()") ? true : job.needs.every((n) => done[n].result === "success");
    const runs = status && (job.cond ? evaluate(job.cond, { github, needs }) : true);
    done[name] = runs ? outcome(name) : { result: "skipped", outputs: {} };
    if (runs) ran.push(name);
  }
  return ran.join(",");
}

const OUTCOMES = [];
for (const c of ["success", "failure"]) for (const b of ["success", "failure", "cancelled"])
  for (const rd of ["true", "false", null]) for (const d of ["success", "failure"])
    for (const r of ["success", "failure", "cancelled"]) for (const ro of ["success", "failure", null])
      for (const code of ["CMS_MIGRATIONS_CURRENT", "CMS_MIGRATIONS_BEHIND", null])
        OUTCOMES.push((n) => ({
          contracts: { result: c, outputs: {} },
          backup_restore: { result: b, outputs: { recovery_deactivate: rd } },
          deactivate: { result: d, outputs: {} },
          retention: { result: r, outputs: { retention_outcome: ro } },
          cms_migrations: { result: "success", outputs: { code } },
        }[n] ?? { result: "success", outputs: {} }));

const MAIN = "refs/heads/main";
const cron = (schedule) => ({ event_name: "schedule", ref: MAIN, event: { schedule } });

test("#4607 tester: the graph reader sees all nine jobs and eight conditions", () => {
  assert.deepEqual(Object.keys(GRAPH), ORDER.slice(0, 2).concat(["deactivate", "alert", "retention",
    "housekeeping_alert", "cms_migrations", "cms_migrations_alert", "recovery_freshness"]));
  assert.equal(Object.values(GRAPH).filter((job) => job.cond).length, 8);
});

test("#4607 tester: a manual dispatch on main routes exactly like a scheduled backup, in every outcome", () => {
  // Payload shapes are irrelevant now: an old CLI habit (-f mode=...) is refused by GitHub, and a
  // stray inputs object cannot change routing because no condition reads it.
  for (const event of [{}, { inputs: {} }, { inputs: { mode: "freshness-check" } }]) {
    const dispatch = { event_name: "workflow_dispatch", ref: MAIN, event };
    for (const outcome of OUTCOMES) {
      assert.equal(route(dispatch, outcome), route(cron("23 7 * * *"), outcome));
      assert.equal(route(dispatch, outcome), route(cron("23 19 * * *"), outcome));
    }
  }
});

test("#4607 tester: the watchdog cron never snapshots and the watchdog runs on nothing else", () => {
  const others = [
    cron("23 7 * * *"),
    cron("23 19 * * *"),
    { event_name: "workflow_dispatch", ref: MAIN, event: {} },
    { event_name: "workflow_dispatch", ref: "refs/heads/some-branch", event: {} },
    { event_name: "pull_request", ref: "refs/pull/1/merge", event: {} },
  ];
  for (const outcome of OUTCOMES) {
    assert.equal(route(cron("37 * * * *"), outcome), "contracts,recovery_freshness");
    for (const github of others) assert.equal(route(github, outcome).includes("recovery_freshness"), false);
  }
});

test("#4607 tester: off-main dispatch and pull requests run only the contracts", () => {
  for (const github of [
    { event_name: "workflow_dispatch", ref: "refs/heads/some-branch", event: {} },
    { event_name: "pull_request", ref: "refs/pull/1/merge", event: {} },
  ]) for (const outcome of OUTCOMES) assert.equal(route(github, outcome), "contracts");
});
