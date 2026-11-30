/** Issue #4637 — gate, record and attest one complete local live eval. */

import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateRun } from "./gate.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
export const LIVE_LEDGER_PATH = join(
  ROOT,
  "docs/contracts/ari-live-eval-runs.json",
);
export const LIVE_BASELINE_PATH = join(
  ROOT,
  "docs/contracts/ari-live-eval-baseline.json",
);
export const LIVE_LAB_SCENARIO_KEY = "S4637-LIVE-SUITE";

export function functionsSourceRevision() {
  const sha = execFileSync(
    "git",
    ["log", "-1", "--format=%H", "--", "supabase/functions"],
    { cwd: ROOT, encoding: "utf8" },
  ).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("could not resolve the supabase/functions source revision");
  }
  return sha;
}

function compactRun(run, labRun, sourceRevisionSha) {
  return {
    run_id: run.run_id,
    ran_at: run.ran_at,
    revision: { ...run.revision, sha: sourceRevisionSha },
    target: "local",
    loop_enabled: run.loop_enabled,
    flow_engine_enabled: run.flow_engine_enabled,
    runtime_identity: run.runtime_identity,
    runtime_keys: run.runtime_keys,
    scores: run.scores,
    latency: run.latency,
    lab_run_id: labRun.id,
    lab_status: labRun.status,
  };
}

function atomicWriteJson(path, value) {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o644,
  });
  renameSync(tempPath, path);
}

export function appendLiveEvidence(
  ledgerPath,
  run,
  labRun,
  sourceRevisionSha = run.revision?.sha,
) {
  const existing = JSON.parse(readFileSync(ledgerPath, "utf8"));
  const runs = Array.isArray(existing.runs) ? existing.runs : [];
  if (runs.some((entry) => entry.run_id === run.run_id)) {
    throw new Error(
      `live eval ${run.run_id} is already in the evidence ledger`,
    );
  }
  atomicWriteJson(ledgerPath, {
    ...existing,
    schema_version: 2,
    purpose:
      "Attested local Ari live evaluations. A v2 row is written only after the score gate passes and the same sanitized aggregate is persisted through the Improvement Lab RPCs. Full traces remain in the operator's private eval directory.",
    runs: [...runs, compactRun(run, labRun, sourceRevisionSha)],
  });
}

export async function recordLiveEvaluation({
  run,
  baselinePath = LIVE_BASELINE_PATH,
  ledgerPath = LIVE_LEDGER_PATH,
  recorder,
  sourceRevisionSha = functionsSourceRevision(),
}) {
  if (run.revision?.functions_dirty !== false) {
    throw new Error("Lab recording requires a clean supabase/functions tree");
  }
  if (!run.runtime_identity || run.model_id !== run.runtime_identity.model_id) {
    throw new Error(
      "live eval model does not match its source-derived identity",
    );
  }
  if (!Array.isArray(run.runtime_keys) || run.runtime_keys.length === 0) {
    throw new Error("live eval must attest at least one runtime key");
  }
  if (run.flow_engine_enabled !== true) {
    throw new Error("live eval must attest the guided-flow engine as enabled");
  }
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const gate = gateRun(baseline, run);
  if (!gate.ok) {
    const failures = gate.drops.map((item) => item.suite).join(", ");
    throw new Error(`live eval gate failed: ${failures}`);
  }
  if (!recorder || typeof recorder.record !== "function") {
    throw new Error(
      "live eval recording requires an explicit local Lab recorder",
    );
  }
  const result = {
    scenario_key: LIVE_LAB_SCENARIO_KEY,
    passed: true,
    score: 1,
    failure_codes: [],
    trace: [
      {
        run_id: run.run_id,
        revision: sourceRevisionSha,
        runtime_identity: run.runtime_identity,
        runtime_keys: run.runtime_keys,
        flow_engine_enabled: run.flow_engine_enabled,
        scores: run.scores,
      },
    ],
    metrics: {
      scores: run.scores,
      latency: run.latency,
    },
  };
  const labRun = await recorder.record({
    mode: "local_live",
    results: [result],
    reason: `Recording attested local live suite ${run.run_id}`,
  });
  appendLiveEvidence(ledgerPath, run, labRun, sourceRevisionSha);
  return { gate, labRun };
}
