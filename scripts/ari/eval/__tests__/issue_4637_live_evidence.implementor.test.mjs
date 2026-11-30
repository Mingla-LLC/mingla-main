// Issue #4637 — a recorded Ari live eval is source-attested, locally
// governed and appended only after the Improvement Lab accepts it.
// MINGLA-INVARIANT: I-ARI-LIVE-EVAL-RUNTIME-DIGEST | issue #4637 | Governed Ari evidence stays current only while the transitive local source graph rooted at agent-chat has the exact evaluated digest; unrelated Edge Functions do not invalidate it.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { gateRun } from "../gate.mjs";
import {
  appendLiveEvidence,
  ariRuntimeSourceDigest,
  ariRuntimeSourcePaths,
  functionsSourceRevision,
  LIVE_LAB_SCENARIO_KEY,
  recordLiveEvaluation,
} from "../live-evidence.mjs";
import {
  assertLocalEvaluationUrl,
  createGovernedRecorder,
} from "../run-governed.mjs";
import {
  mergeScenarioCatalog,
  runScenarios,
  sourceScenarioPayload,
} from "../run-scenarios.mjs";
import {
  configureLocalFlowEngine,
  configureLocalIssueRollouts,
  ISSUE_4637_RUNTIME_KEYS,
  localRuntimeKeys,
} from "../run-live.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../../..");
const EXPECTED_IDENTITY = {
  prompt_version: "v45",
  model_id: "gemini-3.6-flash",
  tool_registry_digest:
    "60b36458ec8839c9ffae526300139c2543b4de2bd57d6c9193cefdac464cd99c",
  tool_count: 200,
};

function fixtureRun(overrides = {}) {
  return {
    run_id: "live-4637-test",
    ran_at: "2026-11-29T12:00:00Z",
    revision: { sha: "a".repeat(40), functions_dirty: false },
    target: "local",
    loop_enabled: false,
    flow_engine_enabled: true,
    model_id: EXPECTED_IDENTITY.model_id,
    runtime_identity: EXPECTED_IDENTITY,
    runtime_keys: ["ari-4637-w1-answers"],
    scores: { replay: 100, flows: 100, overall: 100 },
    latency: { typed_turn: { n: 1, p50: 12, p95: 12 } },
    suites: { private_transcript: "secret host words" },
    ...overrides,
  };
}

describe("#4637 runtime identity and release gate", () => {
  it("rejects any mismatch in the required identity triple", () => {
    const baseline = {
      required_runtime_identity: EXPECTED_IDENTITY,
      scores: { replay: 100 },
    };
    const good = gateRun(baseline, fixtureRun({ scores: { replay: 100 } }));
    assert.equal(good.ok, true);
    for (
      const field of [
        "prompt_version",
        "model_id",
        "tool_registry_digest",
      ]
    ) {
      const run = fixtureRun({ scores: { replay: 100 } });
      run.runtime_identity = { ...EXPECTED_IDENTITY, [field]: "wrong" };
      const verdict = gateRun(baseline, run);
      assert.equal(verdict.ok, false, field);
      assert.equal(verdict.drops.at(-1).suite, `runtime_identity.${field}`);
    }
  });

  it("keeps a current passing v2 ledger row for the Ari runtime source", () => {
    const ledger = JSON.parse(
      readFileSync(
        join(ROOT, "docs/contracts/ari-live-eval-runs.json"),
        "utf8",
      ),
    );
    const baseline = JSON.parse(
      readFileSync(
        join(ROOT, "docs/contracts/ari-live-eval-baseline.json"),
        "utf8",
      ),
    );
    const run = ledger.runs.findLast((entry) => entry.schema_version === 2) ??
      ledger.runs.findLast((entry) => entry.runtime_identity);
    assert.ok(run, "a recorded v2 live evaluation is required");
    assert.equal(ledger.schema_version, 2);
    assert.equal(run.target, "local");
    assert.equal(run.loop_enabled, true);
    assert.equal(run.flow_engine_enabled, true);
    assert.equal(run.revision.functions_dirty, false);
    assert.deepEqual(run.runtime_identity, EXPECTED_IDENTITY);
    assert.deepEqual(
      run.runtime_keys,
      [...ISSUE_4637_RUNTIME_KEYS, "ari_pace_legacy_hold"].sort(),
    );
    assert.deepEqual(Object.keys(run.scores).sort(), [
      "answers",
      "claim_check",
      "flows",
      "kunle",
      "overall",
      "replay",
      "route_table",
    ]);
    for (const [suite, score] of Object.entries(run.scores)) {
      assert.equal(Number.isFinite(score), true, `${suite} score is numeric`);
      assert.ok(score >= 0 && score <= 100, `${suite} score is bounded`);
    }
    const verdict = gateRun(baseline, run);
    assert.equal(verdict.ok, true, JSON.stringify(verdict.drops));
    assert.match(run.lab_run_id, /^[0-9a-f-]{36}$/);
    assert.equal(run.lab_status, "passed");

    assert.match(run.revision.sha, /^[0-9a-f]{40}$/);
    assert.match(functionsSourceRevision(), /^[0-9a-f]{40}$/);
    assert.match(run.revision.source_digest, /^[0-9a-f]{64}$/);
    assert.equal(run.revision.source_digest, ariRuntimeSourceDigest());
    const runtimePaths = ariRuntimeSourcePaths();
    assert.ok(runtimePaths.includes("supabase/functions/agent-chat/index.ts"));
    assert.ok(
      runtimePaths.includes("supabase/functions/_shared/agentGemini.ts"),
    );
    assert.ok(!runtimePaths.includes("supabase/functions/_shared/metaCapi.ts"));
    assert.ok(
      !runtimePaths.includes("supabase/functions/_shared/venueTabBill.ts"),
    );
  });

  it("hashes the transitive runtime graph but ignores unrelated functions", () => {
    const root = mkdtempSync(join(tmpdir(), "ari-runtime-digest-"));
    mkdirSync(join(root, "agent"), { recursive: true });
    mkdirSync(join(root, "shared"), { recursive: true });
    writeFileSync(
      join(root, "agent/index.ts"),
      'import { value } from "../shared/value.ts";\nexport { value };\n',
    );
    writeFileSync(join(root, "shared/value.ts"), "export const value = 1;\n");
    writeFileSync(join(root, "shared/unrelated.ts"), "export const x = 1;\n");
    const options = { root, entryPath: "agent/index.ts" };
    const original = ariRuntimeSourceDigest(options);
    writeFileSync(join(root, "shared/unrelated.ts"), "export const x = 2;\n");
    assert.equal(ariRuntimeSourceDigest(options), original);
    writeFileSync(join(root, "shared/value.ts"), "export const value = 2;\n");
    assert.notEqual(ariRuntimeSourceDigest(options), original);
  });
});

describe("#4637 effective local runtime attestation", () => {
  it("enables the flow engine only for the eval and restores it exactly", async () => {
    let enabled = false;
    const writes = [];
    const rest = {
      select(table, query) {
        assert.equal(table, "feature_flags");
        assert.match(query, /ari_flow_engine/);
        return Promise.resolve([
          { flag_key: "ari_flow_engine", is_enabled: enabled },
        ]);
      },
      update(table, query, patch) {
        assert.equal(table, "feature_flags");
        assert.match(query, /ari_flow_engine/);
        enabled = patch.is_enabled;
        writes.push(enabled);
        return Promise.resolve([
          { flag_key: "ari_flow_engine", is_enabled: enabled },
        ]);
      },
    };
    const configured = await configureLocalFlowEngine(rest, { settleMs: 0 });
    assert.equal(configured.enabled, true);
    assert.equal(configured.previous, false);
    assert.equal(enabled, true);
    await configured.restore();
    await configured.restore();
    assert.equal(enabled, false);
    assert.deepEqual(writes, [true, false]);
  });

  it("attests only effective rollouts and restores the exact prior state", async () => {
    const versions = [
      ...ISSUE_4637_RUNTIME_KEYS.map((version_key, index) => ({
        id: `version-${index}`,
        version_key,
      })),
      { id: "version-legacy", version_key: "ari_pace_legacy_hold" },
    ];
    const rollouts = new Map(
      versions.map((version, index) => [
        version.id,
        {
          id: `rollout-${index}`,
          status: version.version_key === "ari_pace_legacy_hold"
            ? "active"
            : "draft",
          audience: {},
          rollout_percent: version.version_key === "ari_pace_legacy_hold"
            ? 100
            : 0,
        },
      ]),
    );
    const rest = {
      select(table, query) {
        if (table === "ari_runtime_versions") {
          return Promise.resolve(
            query.includes("ari_pace_legacy_hold") ? versions : versions.filter(
              (row) => row.version_key !== "ari_pace_legacy_hold",
            ),
          );
        }
        const id = /runtime_version_id=eq\.([^&]+)/.exec(query)?.[1];
        return Promise.resolve(
          id && rollouts.has(id) ? [rollouts.get(id)] : [],
        );
      },
      update(_table, query, patch) {
        const id = /id=eq\.([^&]+)/.exec(query)?.[1];
        const entry = [...rollouts.values()].find((row) => row.id === id);
        Object.assign(entry, patch);
        return Promise.resolve([entry]);
      },
    };
    assert.deepEqual(await localRuntimeKeys(rest), ["ari_pace_legacy_hold"]);
    const configured = await configureLocalIssueRollouts(rest, {
      settleMs: 0,
    });
    assert.deepEqual(
      configured.runtimeKeys,
      [...ISSUE_4637_RUNTIME_KEYS, "ari_pace_legacy_hold"].sort(),
    );
    assert.ok(
      [...rollouts.values()]
        .slice(0, ISSUE_4637_RUNTIME_KEYS.length)
        .every(
          (row) =>
            row.status === "active" &&
            row.rollout_percent === 100 &&
            row.audience.all === true,
        ),
    );
    await configured.restore();
    assert.ok(
      [...rollouts.values()]
        .slice(0, ISSUE_4637_RUNTIME_KEYS.length)
        .every(
          (row) =>
            row.status === "draft" &&
            row.rollout_percent === 0 &&
            Object.keys(row.audience).length === 0,
        ),
    );
  });
});

describe("#4637 governed Improvement Lab recording", () => {
  it("refuses evidence when the guided-flow engine was not attested", async () => {
    const run = fixtureRun({ flow_engine_enabled: false });
    await assert.rejects(
      () =>
        recordLiveEvaluation({
          run,
          recorder: { record: async () => ({ id: "never" }) },
          sourceRevisionSha: run.revision.sha,
          sourceDigest: "b".repeat(64),
        }),
      /guided-flow engine as enabled/,
    );
  });

  it("accepts loopback only and starts, finishes, or cancels through RPCs", async () => {
    assert.equal(
      assertLocalEvaluationUrl("http://127.0.0.1:54321/"),
      "http://127.0.0.1:54321",
    );
    assert.equal(
      assertLocalEvaluationUrl("http://[::1]:54321/"),
      "http://[::1]:54321",
    );
    assert.throws(
      () => assertLocalEvaluationUrl("https://project.supabase.co"),
      /restricted to a local stack/,
    );

    const calls = [];
    const fetchImpl = (url, init) => {
      const rpc = new URL(url).pathname.split("/").at(-1);
      calls.push({ rpc, body: JSON.parse(init.body) });
      if (rpc === "ari_admin_start_evaluation") {
        return Promise.resolve(Response.json({ id: "lab-run-1" }));
      }
      return Promise.resolve(
        Response.json({ id: "lab-run-1", status: "completed" }),
      );
    };
    const recorder = createGovernedRecorder({
      supabaseUrl: "http://localhost:54321",
      anonKey: "anon",
      adminToken: "admin",
      fetchImpl,
    });
    const finished = await recorder.record({
      results: [{ scenario_key: "S001", passed: true }],
    });
    assert.equal(finished.status, "completed");
    assert.deepEqual(
      calls.map((item) => item.rpc),
      ["ari_admin_start_evaluation", "ari_admin_finish_evaluation"],
    );

    const cancelled = [];
    const failing = createGovernedRecorder({
      supabaseUrl: "http://localhost:54321",
      anonKey: "anon",
      adminToken: "admin",
      fetchImpl: (url) => {
        const rpc = new URL(url).pathname.split("/").at(-1);
        cancelled.push(rpc);
        if (rpc === "ari_admin_start_evaluation") {
          return Promise.resolve(Response.json({ id: "lab-run-2" }));
        }
        if (rpc === "ari_admin_finish_evaluation") {
          return Promise.resolve(
            Response.json({ message: "no" }, { status: 500 }),
          );
        }
        return Promise.resolve(
          Response.json({ id: "lab-run-2", status: "cancelled" }),
        );
      },
    });
    await assert.rejects(
      failing.record({ results: [{ scenario_key: "S001" }] }),
      /ari_admin_finish_evaluation/,
    );
    assert.deepEqual(cancelled, [
      "ari_admin_start_evaluation",
      "ari_admin_finish_evaluation",
      "ari_admin_cancel_evaluation",
    ]);
  });

  it("writes a sanitized v2 ledger row only after Lab success", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ari-live-evidence-"));
    const baselinePath = join(dir, "baseline.json");
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(
      baselinePath,
      JSON.stringify({
        required_runtime_identity: EXPECTED_IDENTITY,
        scores: { replay: 100, flows: 100, overall: 100 },
      }),
    );
    writeFileSync(
      ledgerPath,
      JSON.stringify({ schema_version: 1, contract: "test", runs: [] }),
    );
    const before = readFileSync(ledgerPath, "utf8");
    let received;
    const recorder = {
      record(input) {
        assert.equal(readFileSync(ledgerPath, "utf8"), before);
        received = input;
        return Promise.resolve({ id: "lab-run-3", status: "completed" });
      },
    };
    const run = fixtureRun();
    const sourceRevisionSha = run.revision.sha;
    const sourceDigest = "b".repeat(64);
    await assert.rejects(
      recordLiveEvaluation({
        run,
        baselinePath,
        ledgerPath,
        recorder,
        sourceRevisionSha: "c".repeat(40),
        sourceDigest,
      }),
      /revision does not match/,
    );
    assert.equal(received, undefined);
    const result = await recordLiveEvaluation({
      run,
      baselinePath,
      ledgerPath,
      recorder,
      sourceRevisionSha,
      sourceDigest,
    });
    assert.equal(result.labRun.id, "lab-run-3");
    assert.equal(received.results.length, 1);
    assert.equal(received.results[0].scenario_key, LIVE_LAB_SCENARIO_KEY);
    assert.equal(received.results[0].trace[0].run_id, run.run_id);
    assert.equal(received.results[0].trace[0].revision, sourceRevisionSha);
    assert.equal(received.results[0].trace[0].source_digest, sourceDigest);
    const serialized = readFileSync(ledgerPath, "utf8");
    const ledger = JSON.parse(serialized);
    assert.equal(ledger.schema_version, 2);
    assert.equal(ledger.runs[0].lab_status, "completed");
    assert.deepEqual(ledger.runs[0].runtime_identity, EXPECTED_IDENTITY);
    assert.equal(ledger.runs[0].revision.sha, sourceRevisionSha);
    assert.equal(ledger.runs[0].revision.source_digest, sourceDigest);
    assert.doesNotMatch(serialized, /secret host words/);
  });

  it("appends v2 rows idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "ari-live-append-"));
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify({ schema_version: 1, runs: [] }));
    const run = fixtureRun();
    appendLiveEvidence(ledgerPath, run, {
      id: "lab-run-4",
      status: "completed",
    });
    assert.throws(
      () => appendLiveEvidence(ledgerPath, run, { id: "lab-run-5" }),
      /already in the evidence ledger/,
    );
  });
});

describe("#4637 source and database scenario catalogue", () => {
  it("syncs all 171 source scenarios without allowing a DB override", () => {
    const payload = sourceScenarioPayload();
    assert.equal(payload.length, 171);
    assert.ok(payload.every((item) => typeof item.scenario_key === "string"));
    const merged = mergeScenarioCatalog([
      {
        scenario_key: "S001",
        title: "must not replace source",
        status: "active",
      },
      {
        scenario_key: "CASE-4637-1",
        title: "quality case replay",
        status: "active",
        mode: "admin_quality",
        input_fixture: { message: "hello" },
        expected_fixture: { require_non_empty_reply: true },
      },
    ]);
    assert.equal(merged.length, 172);
    assert.notEqual(
      merged.find((item) => item.id === "S001").title,
      "must not replace source",
    );
  });

  it("executes a DB-created quality case on the next deterministic run", async () => {
    const row = {
      scenario_key: "CASE-4637-2",
      title: "empty answer regression",
      status: "active",
      mode: "admin_quality",
      input_fixture: { message: "What changed?" },
      expected_fixture: { require_non_empty_reply: true },
      tags: ["quality-case"],
    };
    const output = await runScenarios({
      mode: "deterministic",
      ids: [row.scenario_key],
      additionalScenarios: [row],
      observedTraces: {
        [row.scenario_key]: {
          reply: "Here is the verified change.",
          tool_calls: [],
        },
      },
    });
    assert.equal(output.executed, 1);
    assert.equal(output.failed, 0);
    assert.equal(output.results[0].scenario_key, row.scenario_key);
  });
});
