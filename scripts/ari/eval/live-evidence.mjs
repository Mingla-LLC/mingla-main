/** Issue #4637 — gate, record and attest one complete local live eval. */

import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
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
export const ARI_RUNTIME_ENTRY_PATH = "supabase/functions/agent-chat/index.ts";

function sourceAt(root, sourcePath, revision) {
  if (!revision) {
    return readFileSync(join(root, ...sourcePath.split("/")), "utf8");
  }
  return execFileSync("git", ["show", `${revision}:${sourcePath}`], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sourceExists(root, sourcePath, revision) {
  if (!revision) {
    return existsSync(join(root, ...sourcePath.split("/")));
  }
  try {
    sourceAt(root, sourcePath, revision);
    return true;
  } catch {
    return false;
  }
}

function localSpecifiers(source) {
  const found = new Set();
  const importPatterns = [
    /\bfrom\s*["'](\.[^"']+)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']+)["']/g,
    /^\s*import\s*["'](\.[^"']+)["']/gm,
  ];
  const urlPattern =
    /\bnew\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
  for (const pattern of [...importPatterns, urlPattern]) {
    for (const match of source.matchAll(pattern)) {
      found.add(match[1].replace(/[?#].*$/, ""));
    }
  }
  return [...found];
}

function resolveLocalSource(root, importerPath, specifier, revision) {
  const unresolved = posix.normalize(
    posix.join(posix.dirname(importerPath), specifier),
  );
  if (unresolved === ".." || unresolved.startsWith("../")) {
    throw new Error(`Ari runtime import escapes the repository: ${specifier}`);
  }
  const candidates = posix.extname(unresolved) ? [unresolved] : [
    unresolved,
    `${unresolved}.ts`,
    `${unresolved}.tsx`,
    `${unresolved}.js`,
    `${unresolved}.mjs`,
    `${unresolved}.json`,
    `${unresolved}/index.ts`,
  ];
  const resolved = candidates.find((candidate) =>
    sourceExists(root, candidate, revision)
  );
  if (!resolved) {
    throw new Error(
      `could not resolve Ari runtime import ${specifier} from ${importerPath}`,
    );
  }
  return resolved;
}

export function ariRuntimeSourcePaths({
  root = ROOT,
  entryPath = ARI_RUNTIME_ENTRY_PATH,
  revision,
} = {}) {
  const pending = [entryPath];
  const visited = new Set();
  while (pending.length > 0) {
    const sourcePath = pending.pop();
    if (visited.has(sourcePath)) continue;
    const source = sourceAt(root, sourcePath, revision);
    visited.add(sourcePath);
    for (const specifier of localSpecifiers(source)) {
      const dependency = resolveLocalSource(
        root,
        sourcePath,
        specifier,
        revision,
      );
      if (!visited.has(dependency)) pending.push(dependency);
    }
  }
  return [...visited].sort();
}

export function ariRuntimeSourceDigest(options = {}) {
  const hash = createHash("sha256");
  const paths = ariRuntimeSourcePaths(options);
  for (const sourcePath of paths) {
    hash.update(sourcePath);
    hash.update("\0");
    hash.update(sourceAt(options.root ?? ROOT, sourcePath, options.revision));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function functionsSourceRevision() {
  const sha = execFileSync(
    "git",
    ["rev-parse", "HEAD"],
    { cwd: ROOT, encoding: "utf8" },
  ).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("could not resolve the repository source revision");
  }
  return sha;
}

function compactRun(run, labRun, sourceRevisionSha, sourceDigest) {
  return {
    run_id: run.run_id,
    ran_at: run.ran_at,
    revision: {
      ...run.revision,
      sha: sourceRevisionSha,
      source_digest: sourceDigest,
    },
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
  sourceDigest = ariRuntimeSourceDigest(),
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
    runs: [...runs, compactRun(run, labRun, sourceRevisionSha, sourceDigest)],
  });
}

export async function recordLiveEvaluation({
  run,
  baselinePath = LIVE_BASELINE_PATH,
  ledgerPath = LIVE_LEDGER_PATH,
  recorder,
  sourceRevisionSha = functionsSourceRevision(),
  sourceDigest = ariRuntimeSourceDigest({ revision: sourceRevisionSha }),
}) {
  if (run.revision?.functions_dirty !== false) {
    throw new Error("Lab recording requires a clean supabase/functions tree");
  }
  if (run.revision?.sha !== sourceRevisionSha) {
    throw new Error("live eval revision does not match the recorded source");
  }
  if (!/^[0-9a-f]{64}$/.test(sourceDigest)) {
    throw new Error("live eval source digest is not a SHA-256 digest");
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
        source_digest: sourceDigest,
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
  appendLiveEvidence(
    ledgerPath,
    run,
    labRun,
    sourceRevisionSha,
    sourceDigest,
  );
  return { gate, labRun };
}
