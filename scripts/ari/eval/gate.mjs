#!/usr/bin/env node
/**
 * #3355 Wave F (F1) — Ari's release gate for live evals.
 *
 *   node scripts/ari/eval/gate.mjs --run=<run json from run-live.mjs> \
 *     [--baseline=docs/contracts/ari-live-eval-baseline.json] [--promote]
 *
 * Exits 1 when any suite (replay, flows, route_table) or the overall score
 * drops by 2 points or more against the stored baseline, or when a suite the
 * baseline scored is missing from the run. Exits 0 otherwise, and prints
 * every suite's before / after either way. Reads files only: no network.
 *
 * MINGLA-INVARIANT: I-ARI-EVAL-NO-REGRESSION | issue #3355 | A live Ari eval run that drops 2+ points on any suite or overall against docs/contracts/ari-live-eval-baseline.json fails the release gate.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baselineFromRun, compareToBaseline } from "./replay/grade.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function option(name, fallback = null) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .find((value) => value.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

/**
 * #3355 rework 5 (R5-19): a local-model run is informational. It is never
 * compared with, or promoted to, the Gemini baseline.
 */
export function assertGeminiRun(run) {
  if (run.model_local === true || /^local\b/.test(String(run.model ?? ""))) {
    throw new Error(
      `run ${run.run_id} used the local model (${run.model}); the gate and the baseline are Gemini-only`,
    );
  }
}

export function assertAttestedRuntimeIdentity(run) {
  const identity = run.runtime_identity;
  if (
    typeof identity?.prompt_version !== "string" ||
    typeof identity?.model_id !== "string" ||
    !/^[0-9a-f]{64}$/.test(identity?.tool_registry_digest ?? "") ||
    !Number.isInteger(identity?.tool_count) ||
    identity.tool_count <= 0
  ) {
    throw new Error("run is missing its source-derived runtime identity");
  }
}

const IDENTITY_FIELDS = ["prompt_version", "model_id", "tool_registry_digest"];

/** Compare an already-loaded run so run-live can gate before recording it. */
export function gateRun(baseline, run) {
  assertGeminiRun(run);
  const verdict = compareToBaseline(baseline, run);
  const requiredIdentity = baseline.required_runtime_identity ?? null;
  const actualIdentity = run.runtime_identity ?? null;
  const identityMismatches = requiredIdentity
    ? IDENTITY_FIELDS.flatMap((field) =>
        requiredIdentity[field] === actualIdentity?.[field]
          ? []
          : [
              {
                suite: `runtime_identity.${field}`,
                before: requiredIdentity[field] ?? null,
                after: actualIdentity?.[field] ?? null,
                drop: null,
                reason: "identity_mismatch",
              },
            ],
      )
    : [];
  return {
    ...verdict,
    ok: verdict.ok && identityMismatches.length === 0,
    drops: [...verdict.drops, ...identityMismatches],
  };
}

export function runGate(baselinePath, runPath) {
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const run = JSON.parse(readFileSync(runPath, "utf8"));
  const verdict = gateRun(baseline, run);
  const lines = Object.keys({ ...baseline.scores, ...run.scores }).map(
    (suite) =>
      `${suite}: baseline ${baseline.scores?.[suite] ?? "-"} → run ${
        run.scores?.[suite] ?? "missing"
      }`,
  );
  return { verdict, lines, baselineRun: baseline.run_id, runId: run.run_id };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const runPath = option("run");
  if (!runPath) {
    console.error("usage: gate.mjs --run=<run.json> [--baseline=<path>]");
    process.exit(2);
  }
  const baselinePath = option(
    "baseline",
    join(ROOT, "docs/contracts/ari-live-eval-baseline.json"),
  );
  if (process.argv.includes("--promote")) {
    // A reviewed run becomes the baseline (no comparison).
    const run = JSON.parse(readFileSync(runPath, "utf8"));
    try {
      assertGeminiRun(run);
      assertAttestedRuntimeIdentity(run);
    } catch (error) {
      console.error(`Ari eval gate: ${error.message}`);
      process.exit(2);
    }
    writeFileSync(
      baselinePath,
      `${JSON.stringify(baselineFromRun(run), null, 2)}\n`,
    );
    console.log(`baseline ${baselinePath} now run ${run.run_id}`);
    process.exit(0);
  }
  let gated;
  try {
    gated = runGate(baselinePath, runPath);
  } catch (error) {
    console.error(`Ari eval gate: ${error.message}`);
    process.exit(2);
  }
  const { verdict, lines, baselineRun, runId } = gated;
  console.log(`Ari eval gate: run ${runId} vs baseline ${baselineRun}`);
  for (const line of lines) console.log(`  ${line}`);
  if (!verdict.ok) {
    for (const drop of verdict.drops) {
      console.log(
        `  FAIL ${drop.suite}: ${
          drop.reason === "missing"
            ? "missing from the run"
            : drop.reason === "identity_mismatch"
              ? `expected ${JSON.stringify(drop.before)}, got ${JSON.stringify(
                  drop.after,
                )}`
              : `dropped ${drop.drop} points`
        }`,
      );
    }
    process.exit(1);
  }
  console.log("  PASS: no suite dropped 2 or more points");
}
