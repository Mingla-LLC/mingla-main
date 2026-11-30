#!/usr/bin/env node
/**
 * #3355 Wave F (F1) — Ari's live eval, against the LOCAL stack only.
 *
 *   node scripts/ari/eval/run-live.mjs \
 *     --env-file=<local stack env: ARI_EVAL_URL, ANON_KEY, SERVICE_ROLE_KEY> \
 *     [--functions-env=<local functions env with GEMINI_API_KEY_ARI>] \
 *     [--out=<dir>] [--only=replay,flows,route_table,answers,claim_check,kunle] \
 *     [--loop=on|off] [--write-baseline] [--record=lab]
 *
 * Three suites, one score each (out of 100), and their mean:
 *   - replay: the scripted host threads in replay/fixtures.mjs, sent through
 *     the real turn pipeline (agent-chat; proposal cards are cancelled, never
 *     confirmed) and graded turn by turn (replay/grade.mjs);
 *   - flows: the flow evals in flows/ (S3–S6 and the guided setups), which
 *     drive agent-chat and agent-confirm-action like the Host does;
 *   - route_table: the 51-row Wave E route table, read by the real model
 *     (replay/route_table_live.ts, Deno);
 *   - answers (#3355 rework 3): answer quality for read, how-to, remember and
 *     support turns, graded on the words the host reads (answers/);
 *   - claim_check (#3355 rework 3): the reply claim check on the real model,
 *     the tester's must-catch list and the must-keep answers
 *     (replay/claim_check_live.ts), with the check's own latency.
 *   - kunle (#4599): ten host-truth scenarios, each with deterministic hard
 *     predicates and a three-vote response-quality judge.
 * "overall" is the mean of replay, flows and route_table (the baseline the
 * gate has always compared); answers and claim_check have their own scores.
 * Latency: p50 / p95 per turn for setup starts, typed turns and card answers.
 *
 * Writes <out>/<run id>.json and .md (default ~/.mingla-private/3355/evals).
 * --write-baseline also writes docs/contracts/ari-live-eval-baseline.json,
 * which the release gate (scripts/ari/eval/gate.mjs) compares runs with.
 * --record=lab instead gates one complete clean-tree run, persists the same
 * sanitized aggregate through the local Improvement Lab RPCs, and appends an
 * attested v2 evidence row. It never replaces the baseline.
 *
 * Refuses any non-loopback Supabase URL (lib.mjs localConfig). The model key
 * is read from the local functions env file and never printed.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AriSession,
  artefactOf,
  localConfig,
  option,
  serviceRest,
  signIn,
} from "./flows/lib.mjs";
import {
  FLOW_ACCOUNTS,
  FLOW_EVAL_PASSWORD,
  localLabAdminAuth,
  resetTurnWindow,
  seedFlowBrands,
} from "./seed-flow-brands.mjs";
import { runFlowEvals } from "./flows/run.mjs";
import { ANSWER_EVALS } from "./answers/index.mjs";
import { KUNLE_EVALS, kunleVerdict } from "./kunle/index.mjs";
import { LIVE_FLOW_EVAL_IDS, REPLAY_FIXTURES } from "./replay/fixtures.mjs";
import {
  baselineFromRun,
  gradeThread,
  percentiles,
  round,
  scoreRun,
} from "./replay/grade.mjs";
import { recordLiveEvaluation } from "./live-evidence.mjs";
import { createGovernedRecorder } from "./run-governed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
export const BASELINE_PATH = "docs/contracts/ari-live-eval-baseline.json";

function readEnvFile(path) {
  const out = {};
  if (!path) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) out[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

/**
 * #3355 rework 5 (R5-19): the model a run really used. The functions run on
 * the local Ollama model when ARI_LOCAL_MODEL_ENABLED is true (agentGemini
 * localModelConfig), whatever key the env carries; the run says so.
 */
export function evalModel(
  env = process.env,
  functionsEnv = {},
  canonicalModelId = null,
) {
  const pick = (name) => functionsEnv[name] ?? env[name];
  if (pick("ARI_LOCAL_MODEL_ENABLED") === "true") {
    const id = String(pick("ARI_LOCAL_MODEL_ID") ?? "qwen3:4b-instruct").trim();
    return { local: true, id, label: `local (${id}, Ollama)` };
  }
  return {
    local: false,
    id: pick("GEMINI_MODEL_ID") ?? canonicalModelId,
    label: `gemini (${
      pick("GEMINI_MODEL_ID") ?? canonicalModelId ?? "GEMINI_MODEL_ID"
    }, Flash)`,
  };
}

/** Read the prompt/model/tool identity from the edge runtime's real modules. */
export function readRuntimeIdentity() {
  const result = spawnSync(
    "deno",
    ["run", "--no-lock", "--allow-env", "scripts/ari/eval/runtime-identity.ts"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not derive Ari runtime identity: ${
        String(
          result.stderr ?? "",
        ).slice(-500)
      }`,
    );
  }
  const identity = JSON.parse(String(result.stdout).trim());
  if (
    typeof identity.prompt_version !== "string" ||
    typeof identity.model_id !== "string" ||
    !/^[0-9a-f]{64}$/.test(identity.tool_registry_digest) ||
    !Number.isInteger(identity.tool_count) ||
    identity.tool_count <= 0
  ) {
    throw new Error("derived Ari runtime identity is incomplete");
  }
  return identity;
}

/** Runtime switches effective for every local evaluation fixture. */
export const ISSUE_4637_RUNTIME_KEYS = Object.freeze([
  "ari-4637-w1-tool-selection",
  "ari-4637-w1-answers",
  "ari-4637-w1-flows",
  "ari-4637-w1-batch",
  "ari-4637-w1-memory",
  "ari-4637-w2-activity",
  "ari-4637-w2-latency",
  "ari-4637-w2-stream",
  "ari-4637-w2-routing",
  "ari-4637-w3-shapes",
]);

const LIVE_ROLLOUT_STATUSES = new Set([
  "pilot",
  "expanding",
  "active",
  "completed",
]);

export async function localRuntimeKeys(rest) {
  const versions = await rest.select(
    "ari_runtime_versions",
    `select=id,version_key&version_key=in.(${
      [
        ...ISSUE_4637_RUNTIME_KEYS,
        "ari_pace_legacy_hold",
      ].join(",")
    })&limit=20`,
  );
  const effective = [];
  for (const version of versions) {
    const rollouts = await rest.select(
      "ari_rollouts",
      `select=status,audience,rollout_percent&runtime_version_id=eq.${version.id}`,
    );
    const onForEveryFixture = rollouts.some((rollout) => {
      if (!LIVE_ROLLOUT_STATUSES.has(rollout.status)) return false;
      const audience = rollout.audience && typeof rollout.audience === "object"
        ? rollout.audience
        : {};
      return (
        audience.all === true ||
        (["active", "completed"].includes(rollout.status) &&
          Number(rollout.rollout_percent) >= 100)
      );
    });
    if (onForEveryFixture) effective.push(version.version_key);
  }
  return effective.filter(Boolean).sort();
}

/** Turn on the exact issue runtime for local fixtures, then restore it. */
export async function configureLocalIssueRollouts(
  rest,
  { settleMs = 16_000 } = {},
) {
  const versions = await rest.select(
    "ari_runtime_versions",
    `select=id,version_key&version_key=in.(${
      ISSUE_4637_RUNTIME_KEYS.join(",")
    })&limit=20`,
  );
  if (versions.length !== ISSUE_4637_RUNTIME_KEYS.length) {
    throw new Error("local stack is missing a #4637 runtime version");
  }
  const originals = [];
  let restored = false;
  const restore = async () => {
    if (restored) return;
    for (const rollout of [...originals].reverse()) {
      await rest.update("ari_rollouts", `id=eq.${rollout.id}`, {
        status: rollout.status,
        audience: rollout.audience,
        rollout_percent: rollout.rollout_percent,
      });
    }
    restored = true;
    if (settleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
    }
  };
  try {
    for (const version of versions) {
      const rows = await rest.select(
        "ari_rollouts",
        `select=id,status,audience,rollout_percent&runtime_version_id=eq.${version.id}&rollout_key=eq.issue-4637-default&limit=1`,
      );
      if (rows.length !== 1) {
        throw new Error(`local rollout missing for ${version.version_key}`);
      }
      originals.push({
        id: rows[0].id,
        status: rows[0].status,
        audience: structuredClone(rows[0].audience),
        rollout_percent: rows[0].rollout_percent,
      });
      const updated = await rest.update("ari_rollouts", `id=eq.${rows[0].id}`, {
        status: "active",
        audience: { all: true },
        rollout_percent: 100,
      });
      if (
        updated.length !== 1 ||
        updated[0].status !== "active" ||
        Number(updated[0].rollout_percent) !== 100 ||
        updated[0].audience?.all !== true
      ) {
        throw new Error(
          `could not activate local rollout ${version.version_key}`,
        );
      }
    }
    if (settleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
    }
    const runtimeKeys = await localRuntimeKeys(rest);
    for (const key of ISSUE_4637_RUNTIME_KEYS) {
      if (!runtimeKeys.includes(key)) {
        throw new Error(`local runtime did not activate ${key}`);
      }
    }
    return { runtimeKeys, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}

/**
 * R5-19: the Gemini baseline is never written from a local-model run (local
 * scores are for finding defects, not a pass mark).
 */
export function assertBaselineWritable(model) {
  if (model.local) {
    throw new Error(
      `--write-baseline refused: this run uses the local model ${model.id} (ARI_LOCAL_MODEL_ENABLED=true). The baseline is Gemini-only.`,
    );
  }
}

/**
 * The suite score makes both verdict boundaries gate-visible: across ten
 * scenarios, Pass -> Partial and Partial -> Fail each cost five points.
 */
export function kunleScore(results) {
  if (!results.length) return 0;
  const points = results.reduce(
    (sum, item) =>
      sum +
      (item.verdict === "Pass" ? 1 : item.verdict === "Partial" ? 0.5 : 0),
    0,
  );
  return round((points / results.length) * 100);
}

/** Set the local-only loop flag for this run and return an idempotent restore. */
export async function configureLocalLoop(
  rest,
  requested,
  { restoreRetryDelays = [500, 1_500] } = {},
) {
  if (requested !== null && !["on", "off"].includes(requested)) {
    throw new Error("--loop must be on or off");
  }
  const rows = await rest.select(
    "feature_flags",
    "select=flag_key,is_enabled&flag_key=eq.ari_agent_loop_v2&limit=1",
  );
  if (rows.length !== 1 || typeof rows[0].is_enabled !== "boolean") {
    throw new Error("local feature flag ari_agent_loop_v2 is missing");
  }
  const previous = rows[0].is_enabled;
  const enabled = requested === null ? previous : requested === "on";
  if (requested !== null) {
    const updated = await rest.update(
      "feature_flags",
      "flag_key=eq.ari_agent_loop_v2",
      { is_enabled: enabled },
    );
    if (updated.length !== 1 || updated[0].is_enabled !== enabled) {
      throw new Error("could not set local ari_agent_loop_v2 for the eval");
    }
  }
  let restored = false;
  return {
    enabled,
    previous,
    async restore() {
      if (restored || requested === null) return;
      let failure;
      for (
        let attempt = 0;
        attempt <= restoreRetryDelays.length;
        attempt += 1
      ) {
        try {
          const updated = await rest.update(
            "feature_flags",
            "flag_key=eq.ari_agent_loop_v2",
            { is_enabled: previous },
          );
          if (updated.length !== 1 || updated[0].is_enabled !== previous) {
            throw new Error("local feature flag update was not confirmed");
          }
          restored = true;
          return;
        } catch (error) {
          failure = error;
          if (attempt < restoreRetryDelays.length) {
            await new Promise((resolve) =>
              setTimeout(resolve, restoreRetryDelays[attempt])
            );
          }
        }
      }
      throw new Error(
        "could not restore local ari_agent_loop_v2 after the eval",
        { cause: failure },
      );
    },
  };
}

/**
 * Enable the local guided-flow engine for this eval and restore the exact
 * prior value. The edge runtime caches this flag for 15 seconds, so both the
 * activation and restoration wait past that boundary before returning.
 */
export async function configureLocalFlowEngine(
  rest,
  { settleMs = 16_000, restoreRetryDelays = [500, 1_500] } = {},
) {
  const rows = await rest.select(
    "feature_flags",
    "select=flag_key,is_enabled&flag_key=eq.ari_flow_engine&limit=1",
  );
  if (rows.length !== 1 || typeof rows[0].is_enabled !== "boolean") {
    throw new Error("local feature flag ari_flow_engine is missing");
  }
  const previous = rows[0].is_enabled;
  if (!previous) {
    const updated = await rest.update(
      "feature_flags",
      "flag_key=eq.ari_flow_engine",
      { is_enabled: true },
    );
    if (updated.length !== 1 || updated[0].is_enabled !== true) {
      throw new Error("could not enable local ari_flow_engine for the eval");
    }
  }
  if (settleMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  let restored = false;
  return {
    enabled: true,
    previous,
    async restore() {
      if (restored || previous) return;
      let failure;
      for (
        let attempt = 0;
        attempt <= restoreRetryDelays.length;
        attempt += 1
      ) {
        try {
          const updated = await rest.update(
            "feature_flags",
            "flag_key=eq.ari_flow_engine",
            { is_enabled: previous },
          );
          if (updated.length !== 1 || updated[0].is_enabled !== previous) {
            throw new Error("local feature flag update was not confirmed");
          }
          restored = true;
          if (settleMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, settleMs));
          }
          return;
        } catch (error) {
          failure = error;
          if (attempt < restoreRetryDelays.length) {
            await new Promise((resolve) =>
              setTimeout(resolve, restoreRetryDelays[attempt])
            );
          }
        }
      }
      throw new Error(
        "could not restore local ari_flow_engine after the eval",
        {
          cause: failure,
        },
      );
    },
  };
}

function revision() {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
    const dirty = execFileSync(
      "git",
      ["status", "--porcelain", "--", "supabase/functions"],
      { cwd: ROOT, encoding: "utf8" },
    ).trim().length > 0;
    return { sha, functions_dirty: dirty };
  } catch {
    return { sha: null, functions_dirty: null };
  }
}

async function chatRuns(rest, conversationId) {
  if (!conversationId) return [];
  return await rest.select(
    "ari_flow_runs",
    `select=id,flow_key,status&conversation_id=eq.${conversationId}`,
  );
}

async function cancelPending(rest, conversationId) {
  if (!conversationId) return [];
  const pending = await rest.select(
    "agent_pending_actions",
    `select=id,tool_name,tool_args&conversation_id=eq.${conversationId}&status=eq.pending`,
  );
  for (const row of pending) {
    await rest.update("agent_pending_actions", `id=eq.${row.id}`, {
      status: "cancelled",
      failure_reason: "EVAL_CLEANUP",
    });
  }
  return pending;
}

/** What one live turn became, in the grader's terms. */
function observe(data, runsBefore, runsAfter, ms) {
  const artefact = artefactOf(data);
  const before = new Set(runsBefore.map((run) => run.id));
  const newRuns = runsAfter.filter((run) => !before.has(run.id));
  const cardRun = artefact
    ? runsAfter.find((run) => run.id === artefact.run_id)
    : null;
  const route = data.kind === "pending_action"
    ? `proposal:${data.tool_name}`
    : data.kind === "error"
    ? "error"
    : artefact?.reuse_key === "parked"
    ? "parked"
    : artefact
    ? `flow_card:${cardRun?.flow_key ?? "unknown"}`
    : "text";
  const text = [
    data.text ?? data.message ?? "",
    artefact?.text && !String(data.text ?? "").includes(artefact.text)
      ? artefact.text
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    route,
    tool: data.tool_name ?? null,
    args: data.tool_args ?? null,
    text,
    card_id: artefact?.artefact_id ?? null,
    new_flow_runs: newRuns.map((run) => run.flow_key),
    runs: runsAfter.map((run) => ({
      flow_key: run.flow_key,
      status: run.status,
    })),
    handoffs: artefact?.handoff?.item_key ? [artefact.handoff.item_key] : [],
    ms,
    setup_start: newRuns.length > 0 && Boolean(artefact),
    ...(data.kind === "error"
      ? { error: `${data.code}: ${data.message}` }
      : {}),
  };
}

export async function runReplay(config, rest, brands) {
  const tokens = new Map();
  const auth = async (account) => {
    if (!tokens.has(account)) {
      tokens.set(
        account,
        await signIn(config, FLOW_ACCOUNTS[account], FLOW_EVAL_PASSWORD),
      );
    }
    return tokens.get(account);
  };
  const graded = [];
  for (const fixture of REPLAY_FIXTURES) {
    const session = new AriSession(
      config,
      await auth(fixture.account),
      brands[fixture.brand],
      { timezone: fixture.timezone },
    );
    const observed = [];
    for (const turn of fixture.turns) {
      const runsBefore = await chatRuns(rest, session.conversationId);
      const started = Date.now();
      let data;
      try {
        data = await session.say(turn.say);
      } catch (error) {
        data = {
          kind: "error",
          code: "EVAL",
          message: String(error?.message ?? error),
        };
      }
      const ms = Date.now() - started;
      const runsAfter = await chatRuns(rest, session.conversationId);
      observed.push(observe(data, runsBefore, runsAfter, ms));
      // Nothing is ever written: each proposal card is cancelled.
      await cancelPending(rest, session.conversationId);
    }
    graded.push(gradeThread(fixture, observed));
  }
  return graded;
}

function runRouteTable(functionsEnv) {
  return runDenoSuite(
    functionsEnv,
    "scripts/ari/eval/replay/route_table_live.ts",
    "route_table_live",
  );
}

function runClaimCheck(functionsEnv) {
  return runDenoSuite(
    functionsEnv,
    "scripts/ari/eval/replay/claim_check_live.ts",
    "claim_check_live",
  );
}

function runDenoSuite(functionsEnv, script, suiteName) {
  const result = spawnSync(
    "deno",
    [
      "run",
      // #3355 rework 1 (tester P3-17): never leave a stray scripts/deno.lock.
      "--no-lock",
      "--allow-read",
      "--allow-env",
      "--allow-net",
      script,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        GEMINI_API_KEY_ARI: functionsEnv.GEMINI_API_KEY_ARI ?? "",
        SUPABASE_URL: functionsEnv.SUPABASE_URL ?? "",
        // R5-19: the suites use the same model lane as the functions.
        ...Object.fromEntries(
          [
            "ARI_LOCAL_MODEL_ENABLED",
            "ARI_LOCAL_MODEL_BASE_URL",
            "ARI_LOCAL_MODEL_ID",
          ].flatMap((name) =>
            functionsEnv[name] !== undefined ? [[name, functionsEnv[name]]] : []
          ),
        ),
      },
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  const line = String(result.stdout ?? "")
    .split("\n")
    .find((item) => item.startsWith(`{"suite":"${suiteName}"`));
  if (!line) {
    throw new Error(
      `${suiteName} run failed: ${String(result.stderr ?? "").slice(-400)}`,
    );
  }
  return JSON.parse(line);
}

function latencyBuckets(replay, flows, kunle = []) {
  const setup = [];
  const typed = [];
  const answers = [];
  const kunleTurns = [];
  for (const thread of replay) {
    for (const turn of thread.turns) {
      (turn.observed.setup_start ? setup : typed).push(turn.observed.ms);
    }
  }
  for (const result of flows) {
    let firstCard = true;
    for (const line of result.transcript ?? []) {
      if (typeof line.ms !== "number") continue;
      if (line.typed && line.got?.step && firstCard) {
        setup.push(line.ms);
        firstCard = false;
      } else if (line.typed) typed.push(line.ms);
      else answers.push(line.ms);
    }
  }
  for (const result of kunle) {
    for (const line of result.transcript ?? []) {
      if (typeof line.ms === "number" && line.typed) kunleTurns.push(line.ms);
    }
  }
  return {
    setup_start: percentiles(setup),
    typed_turn: percentiles(typed),
    card_answer_or_confirm: percentiles(answers),
    kunle_turn: percentiles(kunleTurns),
  };
}

function markdown(run) {
  const lines = [
    `# Ari live eval ${run.run_id}`,
    "",
    `Revision ${run.revision.sha ?? "?"}${
      run.revision.functions_dirty ? " (functions dirty)" : ""
    }, ${run.ran_at}, model ${run.model}, target local, loop ${
      run.loop_enabled ? "on" : "off"
    }.`,
    "",
    "| Suite | Score |",
    "|---|---|",
    ...Object.entries(run.scores).map(
      ([suite, score]) => `| ${suite} | ${score} |`,
    ),
    "",
    "## Replay",
    "",
    "| Scenario | Score | Facts | Pass |",
    "|---|---|---|---|",
    ...run.suites.replay.map(
      (item) =>
        `| ${item.id} | ${item.score} | ${item.facts_passed}/${item.facts_total} | ${
          item.passed ? "yes" : "no"
        } |`,
    ),
    "",
  ];
  for (const item of run.suites.replay.filter((entry) => !entry.passed)) {
    lines.push(`### ${item.id}: failing facts`, "");
    for (const turn of item.turns) {
      for (const failed of turn.facts.filter((entry) => !entry.passed)) {
        lines.push(
          `- "${turn.say.slice(0, 70)}" → ${failed.fact}: expected ${
            JSON.stringify(
              failed.expected,
            )
          }, got ${JSON.stringify(failed.actual)}`,
        );
      }
    }
    lines.push("");
  }
  lines.push(
    "## Flow evals",
    "",
    "| Eval | Result |",
    "|---|---|",
    ...run.suites.flows.map(
      (item) =>
        `| ${item.id} | ${
          item.skipped ? "skipped" : item.passed ? "pass" : "FAIL"
        } |`,
    ),
    "",
  );
  for (const item of run.suites.flows.filter((e) => !e.skipped && !e.passed)) {
    const diffs = (item.facts ?? [])
      .filter((f) => !f.passed)
      .map(
        (f) =>
          `${f.fact}: expected ${JSON.stringify(f.expected)}, saved ${
            JSON.stringify(
              f.actual,
            )
          }`,
      );
    lines.push(`- ${item.id}: ${item.error ?? diffs.join("; ")}`.slice(0, 600));
  }
  const table = run.suites.route_table;
  lines.push(
    "",
    "## Route table (live model)",
    "",
    `${table.misroutes}/${table.total} misroutes (${
      round(
        table.misroute_rate * 100,
      )
    }%), ${table.model_reads} model reads; read latency p50 ${table.latency_ms.p50} ms, p95 ${table.latency_ms.p95} ms.`,
    "",
    ...table.rows
      .filter((row) => !row.passed)
      .map(
        (row) =>
          `- ${row.open} | ${
            row.text.slice(
              0,
              80,
            )
          } → ${row.got} (want ${row.expect}; ${row.source}${
            row.reason ? `/${row.reason}` : ""
          })`,
      ),
    "",
    "## Answer quality (#3355 rework 3)",
    "",
    "| Eval | Facts | Pass |",
    "|---|---|---|",
    ...(run.suites.answers ?? []).map(
      (item) =>
        `| ${item.id} | ${(item.facts ?? []).filter((f) => f.passed).length}/${
          (item.facts ?? []).length
        } | ${item.passed ? "yes" : "no"} |`,
    ),
    "",
    ...(run.suites.answers ?? []).flatMap((item) =>
      (item.facts ?? [])
        .filter((f) => !f.passed)
        .map(
          (f) =>
            `- ${item.id}: ${f.fact}: expected ${
              JSON.stringify(f.expected)
            }, got ${
              JSON.stringify(
                f.actual,
              ).slice(0, 300)
            }`,
        )
        .concat(item.error ? [`- ${item.id}: error ${item.error}`] : [])
    ),
    "",
    "## Claim check on the live model (#3355 rework 3)",
    "",
    run.suites.claim_check
      ? `${run.suites.claim_check.passed}/${run.suites.claim_check.total} (must catch ${run.suites.claim_check.must_catch.passed}/${run.suites.claim_check.must_catch.total}, must keep ${run.suites.claim_check.must_keep.passed}/${run.suites.claim_check.must_keep.total}, ${run.suites.claim_check.fallbacks} fallbacks); check latency p50 ${run.suites.claim_check.latency_ms.p50} ms, p95 ${run.suites.claim_check.latency_ms.p95} ms.`
      : "not run",
    "",
    ...(run.suites.claim_check?.rows ?? [])
      .filter((row) => !row.passed)
      .map(
        (row) =>
          `- ${row.group}: ${JSON.stringify(row.reply)} → ${
            JSON.stringify(
              row.text,
            )
          }`,
      ),
    "",
    "## Kunle truth suite (#4599)",
    "",
    "| Scenario | Verdict | Hard | Judge |",
    "|---|---|---|---|",
    ...(run.suites.kunle ?? []).map((item) => {
      const hard = (item.facts ?? []).filter((fact) =>
        fact.fact.startsWith("hard:")
      );
      const judge = (item.facts ?? []).filter((fact) =>
        fact.fact.startsWith("judge:")
      );
      return `| ${item.id} | ${item.verdict} | ${
        hard.filter((fact) => fact.passed).length
      }/${hard.length} | ${
        judge.filter((fact) => fact.passed).length
      }/${judge.length} |`;
    }),
    "",
    ...(run.suites.kunle ?? []).flatMap((item) =>
      (item.facts ?? [])
        .filter((fact) => !fact.passed)
        .map(
          (fact) =>
            `- ${item.id}: ${fact.fact}: expected ${
              JSON.stringify(
                fact.expected,
              )
            }, got ${JSON.stringify(fact.actual).slice(0, 300)}`,
        )
        .concat(item.error ? [`- ${item.id}: error ${item.error}`] : [])
    ),
    "",
    "## Latency (per turn, ms)",
    "",
    "| Bucket | n | p50 | p95 |",
    "|---|---|---|---|",
    ...Object.entries(run.latency).map(
      ([bucket, value]) =>
        `| ${bucket} | ${value.n} | ${value.p50} | ${value.p95} |`,
    ),
    "",
  );
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // A local operator may inject secrets from Keychain or another process
  // environment without materialising a second plaintext env file. An
  // explicit --functions-env remains the override for existing workflows.
  const inheritedFunctionsEnv = Object.fromEntries(
    [
      "GEMINI_API_KEY_ARI",
      "GEMINI_MODEL_ID",
      "SUPABASE_URL",
      "ARI_LOCAL_MODEL_ENABLED",
      "ARI_LOCAL_MODEL_BASE_URL",
      "ARI_LOCAL_MODEL_ID",
    ].flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]]]
    ),
  );
  const functionsEnv = {
    ...inheritedFunctionsEnv,
    ...readEnvFile(option("functions-env")),
  };
  const runtimeIdentity = readRuntimeIdentity();
  const model = evalModel(process.env, functionsEnv, runtimeIdentity.model_id);
  const recordTarget = option("record");
  if (recordTarget !== null && recordTarget !== "lab") {
    throw new Error("--record must be lab");
  }
  if (recordTarget === "lab" && process.argv.includes("--write-baseline")) {
    throw new Error("--record=lab cannot also replace the score baseline");
  }
  if (
    recordTarget === "lab" &&
    (model.local || model.id !== runtimeIdentity.model_id)
  ) {
    throw new Error(
      `--record=lab requires source model ${runtimeIdentity.model_id}; got ${model.id}`,
    );
  }
  if (process.argv.includes("--write-baseline")) assertBaselineWritable(model);
  // The complete suite ends with "claim_check", "kunle"; both are gated.
  const only = option("only")?.split(",").filter(Boolean) ?? [
    "replay",
    "flows",
    "route_table",
    "answers",
    "claim_check",
    "kunle",
  ];
  const config = localConfig();
  const rest = serviceRest(config);
  const loop = await configureLocalLoop(rest, option("loop"));
  let flowEngine = null;
  let issueRollouts = null;
  try {
    flowEngine = await configureLocalFlowEngine(rest);
    issueRollouts = await configureLocalIssueRollouts(rest);
    const runtimeKeys = issueRollouts.runtimeKeys;
    const { brands, users } = await seedFlowBrands(config);
    const seeded = { brands, users };
    await resetTurnWindow(rest, Object.values(users));
    const runId = `live-${
      new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .slice(0, 15)
    }Z-${randomUUID().slice(0, 8)}`;
    const suites = {
      replay: [],
      flows: [],
      route_table: null,
      answers: [],
      claim_check: null,
      kunle: [],
    };
    if (only.includes("replay")) {
      suites.replay = await runReplay(config, rest, brands);
    }
    if (only.includes("flows")) {
      await resetTurnWindow(rest, Object.values(users));
      suites.flows = (
        await runFlowEvals({
          ids: LIVE_FLOW_EVAL_IDS,
          seeded,
        })
      ).map((item) => ({
        id: item.id,
        passed: item.passed ?? false,
        skipped: item.skipped ?? null,
        facts: item.facts,
        error: item.error ?? null,
        transcript: item.transcript,
      }));
    }
    if (only.includes("answers")) {
      await resetTurnWindow(rest, Object.values(users));
      suites.answers = (
        await runFlowEvals({
          evals: ANSWER_EVALS,
          seeded,
        })
      ).map((item) => ({
        id: item.id,
        passed: item.passed ?? false,
        facts: item.facts,
        error: item.error ?? null,
        transcript: item.transcript,
      }));
    }
    if (only.includes("kunle")) {
      if (!functionsEnv.GEMINI_API_KEY_ARI) {
        throw new Error(
          "--functions-env must name a local env with GEMINI_API_KEY_ARI",
        );
      }
      await resetTurnWindow(rest, Object.values(users));
      const previousKey = process.env.GEMINI_API_KEY_ARI;
      const previousModel = process.env.GEMINI_MODEL_ID;
      process.env.GEMINI_API_KEY_ARI = functionsEnv.GEMINI_API_KEY_ARI;
      if (functionsEnv.GEMINI_MODEL_ID) {
        process.env.GEMINI_MODEL_ID = functionsEnv.GEMINI_MODEL_ID;
      }
      try {
        suites.kunle = (
          await runFlowEvals({
            evals: KUNLE_EVALS,
            seeded,
          })
        ).map((item) => ({
          id: item.id,
          verdict: kunleVerdict(item),
          facts: item.facts,
          error: item.error ?? null,
          transcript: item.transcript,
        }));
      } finally {
        if (previousKey === undefined) delete process.env.GEMINI_API_KEY_ARI;
        else process.env.GEMINI_API_KEY_ARI = previousKey;
        if (previousModel === undefined) delete process.env.GEMINI_MODEL_ID;
        else process.env.GEMINI_MODEL_ID = previousModel;
      }
    }
    if (only.includes("claim_check")) {
      if (!functionsEnv.GEMINI_API_KEY_ARI) {
        throw new Error(
          "--functions-env must name a local env with GEMINI_API_KEY_ARI",
        );
      }
      suites.claim_check = runClaimCheck(functionsEnv);
    }
    if (only.includes("route_table")) {
      if (!functionsEnv.GEMINI_API_KEY_ARI) {
        throw new Error(
          "--functions-env must name a local env with GEMINI_API_KEY_ARI",
        );
      }
      suites.route_table = runRouteTable(functionsEnv);
    }
    const scores = scoreRun(suites);
    if (suites.kunle.length) scores.kunle = kunleScore(suites.kunle);
    const run = {
      run_id: runId,
      ran_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      revision: revision(),
      target: "local",
      loop_enabled: loop.enabled,
      flow_engine_enabled: flowEngine.enabled,
      model: model.label,
      model_local: model.local,
      model_id: model.id,
      runtime_identity: runtimeIdentity,
      runtime_keys: runtimeKeys,
      scores,
      latency: latencyBuckets(suites.replay, suites.flows, suites.kunle),
      suites: {
        ...suites,
        route_table: suites.route_table ?? {
          total: 0,
          misroutes: 0,
          misroute_rate: 0,
          model_reads: 0,
          rows: [],
          latency_ms: {},
        },
      },
    };
    const out = option("out") ?? join(homedir(), ".mingla-private/3355/evals");
    mkdirSync(out, { recursive: true });
    writeFileSync(
      join(out, `${runId}.json`),
      `${JSON.stringify(run, null, 2)}\n`,
    );
    writeFileSync(join(out, `${runId}.md`), markdown(run));
    if (process.argv.includes("--write-baseline")) {
      assertBaselineWritable(model);
      const baseline = baselineFromRun(run);
      writeFileSync(
        join(ROOT, BASELINE_PATH),
        `${JSON.stringify(baseline, null, 2)}\n`,
      );
      console.log(`baseline written to ${BASELINE_PATH}`);
    }
    if (recordTarget === "lab") {
      const requiredSuites = [
        "replay",
        "flows",
        "route_table",
        "answers",
        "claim_check",
        "kunle",
      ];
      const missingSuites = requiredSuites.filter(
        (suite) => !only.includes(suite),
      );
      if (missingSuites.length > 0) {
        throw new Error(
          `--record=lab requires the complete suite; missing ${
            missingSuites.join(
              ", ",
            )
          }`,
        );
      }
      const admin = await localLabAdminAuth(config);
      const recorder = createGovernedRecorder({
        supabaseUrl: config.url,
        anonKey: config.anonKey,
        adminToken: admin.token,
      });
      const recorded = await recordLiveEvaluation({ run, recorder });
      console.log(
        `recorded ${run.run_id} in Improvement Lab run ${recorded.labRun.id} and ${
          join(
            ROOT,
            "docs/contracts/ari-live-eval-runs.json",
          )
        }`,
      );
    }
    console.log(markdown(run));
    console.log(`\nwrote ${join(out, `${runId}.json`)} and .md`);
  } finally {
    try {
      await issueRollouts?.restore();
    } finally {
      try {
        await flowEngine?.restore();
      } finally {
        await loop.restore();
      }
    }
  }
}
