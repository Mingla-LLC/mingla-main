#!/usr/bin/env node
/**
 * Issue #3355 / #4637 — persist measured Ari evaluations through the
 * Improvement Lab's audited RPC boundary. Importing this module is inert;
 * callers opt into a local-only recorder explicitly.
 */

import { readFile } from "node:fs/promises";
import { runScenarios, sourceScenarioPayload } from "./run-scenarios.mjs";
import { localConfig } from "./flows/lib.mjs";
import { localLabAdminAuth } from "./seed-flow-brands.mjs";

function option(name, fallback = null) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .find((value) => value.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

export function assertLocalEvaluationUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("ARI_EVAL_SUPABASE_URL must be a valid local URL");
  }
  const local =
    url.hostname === "127.0.0.1" ||
    url.hostname === "localhost" ||
    url.hostname === "::1" ||
    url.hostname === "[::1]";
  if (!local || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("Improvement Lab recording is restricted to a local stack");
  }
  return url.toString().replace(/\/$/, "");
}

export function createGovernedRecorder({
  supabaseUrl,
  anonKey,
  adminToken,
  fetchImpl = fetch,
}) {
  if (!supabaseUrl || !anonKey || !adminToken) {
    throw new Error(
      "a local Supabase URL, anon key and Admin session are required",
    );
  }
  const localUrl = assertLocalEvaluationUrl(supabaseUrl);

  const rpc = async (name, args) => {
    const response = await fetchImpl(`${localUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        authorization: `Bearer ${adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(args),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(
        `${name}: ${body?.message ?? body?.code ?? response.status}`,
      );
    }
    return body;
  };

  return {
    rpc,
    async record({
      mode = "local_live",
      results,
      proposalId = null,
      candidateVersionId = null,
      reason = `Recording measured ${mode} scenario results`,
    }) {
      if (!Array.isArray(results) || results.length === 0) {
        throw new Error("A governed evaluation needs at least one result");
      }
      const run = await rpc("ari_admin_start_evaluation", {
        p_mode: mode,
        p_candidate_version_id: candidateVersionId,
        p_proposal_id: proposalId,
        p_reason: `Starting governed ${mode} evaluation from the local runner`,
      });
      try {
        return await rpc("ari_admin_finish_evaluation", {
          p_run_id: run.id,
          p_results: results,
          p_reason: reason,
        });
      } catch (error) {
        await rpc("ari_admin_cancel_evaluation", {
          p_run_id: run.id,
          p_reason: `Local runner stopped before completion: ${String(
            error?.message ?? error,
          ).slice(0, 300)}`,
        }).catch(() => undefined);
        throw error;
      }
    },
  };
}

export async function runGovernedCli(env = process.env) {
  const mode = option("mode", "local_live");
  const proposalId = option("proposal-id");
  const candidateVersionId = option("candidate-version-id");
  const ids = option("ids")?.split(",").filter(Boolean) ?? null;
  const maxCalls = Number(option("max-calls", "450"));
  const traceFile = option("trace-file");
  if (!["deterministic", "model", "local_live", "pilot"].includes(mode)) {
    throw new Error(
      "Governed behavioral mode must be deterministic, model, local_live or pilot",
    );
  }
  const observedTraces = traceFile
    ? JSON.parse(await readFile(traceFile, "utf8"))
    : null;
  const config = localConfig();
  const admin = await localLabAdminAuth(config);
  const recorder = createGovernedRecorder({
    supabaseUrl: config.url,
    anonKey: config.anonKey,
    adminToken: admin.token,
  });
  await recorder.rpc("ari_admin_sync_evaluation_scenarios", {
    p_scenarios: sourceScenarioPayload(),
    p_reason: "Synchronizing the source-controlled Ari evaluation catalogue",
  });
  const databaseScenarios = await recorder.rpc(
    "ari_admin_evaluation_scenarios",
    { p_limit: 300 },
  );
  const output = await runScenarios({
    mode,
    maxCalls,
    ids,
    observedTraces,
    additionalScenarios: databaseScenarios,
  });
  const finished = await recorder.record({
    mode,
    results: output.results,
    proposalId,
    candidateVersionId,
    reason: `Recording ${output.executed} measured ${mode} scenario results`,
  });
  console.log(JSON.stringify({ run: finished, evaluation: output }, null, 2));
  process.exitCode = output.failed > 0 ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runGovernedCli();
}
