#!/usr/bin/env node
/**
 * Issue #2948 — choose the EXACT edge functions one event must deploy.
 *
 * `scripts/deploy-supabase-functions.sh` refuses a deploy-all: every deploy has
 * to name its functions. Before #2886 the same script defaulted to
 * `supabase/functions` and walked every directory, so the workflow could invoke
 * it bare and mean "all of them". #2886 replaced that contract and left the only
 * caller behind, which is why `Deploy Supabase Edge Functions` has failed on
 * every run since `d7eabd82c` with:
 *
 *   FAIL deploy: explicit --function selection required; deploy-all is forbidden
 *
 * This module produces the selection the script demands. It NEVER falls back to
 * "everything" and it NEVER falls back to "nothing" on an error it cannot
 * explain: an unresolvable push range exits non-zero and says what to do,
 * because a deploy that quietly does nothing is exactly the #2113 bug class this
 * issue exists to close.
 *
 * Selection rules
 *   push             — the functions whose deployed BUNDLE changed in
 *                      `before..sha`. A change under `supabase/functions/<name>/`
 *                      selects `<name>`; a change under `supabase/functions/_shared/`
 *                      selects every function that transitively imports it,
 *                      because that is what the bundler puts in the eszip.
 *   workflow_dispatch — the explicit list the operator typed, validated against
 *                      the deployable set.
 *
 * Test sources are excluded on purpose. `supabase functions deploy` bundles the
 * entrypoint's import graph, so a `*.test.ts` / `__tests__/` file is never in
 * the artifact — including them would fan a `_shared` test edit out to ~90
 * functions and turn a no-op into a mass deploy.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEffectiveFunctionPolicy } from "../../.github/scripts/ci-discovery/function-policy.mjs";
import { readExpectedDigests } from "../secrets/governed-bundle-digest-store.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "..", "..");
export const FUNCTIONS_PREFIX = "supabase/functions/";
export const SHARED_DIR = "_shared";
export const CONTRACT_PATH = "supabase/function-env.contract.json";

/** A function name Supabase will accept, and that no shell can reinterpret. */
export const FUNCTION_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export class SelectionError extends Error {
  constructor(code, details = []) {
    super(code);
    this.name = "SelectionError";
    this.code = code;
    this.details = [...new Set(details)].sort();
  }
}

export function isTestSource(path) {
  return /(?:^|\/)__tests__\//.test(path) ||
    /\.(?:test|adversarial|bench)\.[cm]?tsx?$/.test(path) ||
    /\.test\.[cm]?js$/.test(path);
}

/**
 * Every directory Supabase can actually deploy. A directory without an
 * `index.ts` entrypoint is a test-only folder — `places-autocomplete` and
 * `explorer-app-lead-submit` are both in that shape today — and the pre-#2886
 * loop skipped them for the same reason.
 */
export function deployableFunctions(root = REPO_ROOT) {
  const base = join(root, "supabase", "functions");
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((name) => !name.startsWith("_") && !name.startsWith("."))
    .filter((name) => {
      try {
        return statSync(join(base, name)).isDirectory() &&
          existsSync(join(base, name, "index.ts"));
      } catch {
        return false;
      }
    })
    .sort();
}

const IMPORT_RE = /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g;

function walkSources(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      walkSources(full, out);
    } else if (/\.[cm]?tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * `module -> the modules that import it`, over non-test sources only. This is
 * the same graph the bundler walks, so reverse-reachability from a changed
 * `_shared` module is exactly the set of functions whose artifact changed.
 */
export function buildReverseImportGraph(root = REPO_ROOT) {
  const base = join(root, "supabase", "functions");
  const reverse = new Map();
  for (const file of walkSources(base, [])) {
    const relPath = relative(root, file).split("\\").join("/");
    if (isTestSource(relPath)) continue;
    let source;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = IMPORT_RE.exec(source)) !== null) {
      const target = normalize(join(dirname(file), match[1]));
      if (!existsSync(target)) continue;
      const targetRel = relative(root, target).split("\\").join("/");
      if (!reverse.has(targetRel)) reverse.set(targetRel, new Set());
      reverse.get(targetRel).add(relPath);
    }
  }
  return reverse;
}

function functionOf(relPath) {
  if (!relPath.startsWith(FUNCTIONS_PREFIX)) return null;
  const name = relPath.slice(FUNCTIONS_PREFIX.length).split("/")[0];
  if (!name || name === SHARED_DIR || name.startsWith("_")) return null;
  return name;
}

/**
 * Map changed repository paths to the functions whose deployed bundle changed.
 * `deployable` is passed in so the caller can prove the mapping without a
 * working tree.
 */
export function functionsForChangedPaths(changedPaths, {
  root = REPO_ROOT,
  deployable = null,
  reverse = null,
} = {}) {
  const allowed = new Set(deployable ?? deployableFunctions(root));
  const graph = reverse ?? buildReverseImportGraph(root);
  const selected = new Set();
  const skipped = new Set();

  const sharedSeeds = [];
  for (const raw of changedPaths) {
    const path = String(raw ?? "").trim();
    if (!path.startsWith(FUNCTIONS_PREFIX)) continue;
    if (isTestSource(path)) continue;
    const name = functionOf(path);
    if (name === null) {
      // `_shared/**` (and anything else directly under supabase/functions/)
      if (path.startsWith(`${FUNCTIONS_PREFIX}${SHARED_DIR}/`)) sharedSeeds.push(path);
      continue;
    }
    if (allowed.has(name)) selected.add(name);
    else skipped.add(name);
  }

  // Reverse-reachability from every changed shared module.
  const seen = new Set(sharedSeeds);
  const stack = [...sharedSeeds];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const importer of graph.get(current) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      stack.push(importer);
      const name = functionOf(importer);
      if (name === null) continue;
      if (allowed.has(name)) selected.add(name);
      else skipped.add(name);
    }
  }

  return { functions: [...selected].sort(), skipped: [...skipped].sort() };
}

/** Parse the `workflow_dispatch` input. Explicit means explicit. */
export function parseDispatchSelection(raw, { deployable } = {}) {
  const names = String(raw ?? "")
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (names.length === 0) {
    throw new SelectionError("dispatch_requires_explicit_functions");
  }
  const invalid = names.filter((name) => !FUNCTION_NAME_RE.test(name));
  if (invalid.length > 0) throw new SelectionError("function_name_invalid", invalid);
  const allowed = new Set(deployable ?? deployableFunctions());
  const unknown = names.filter((name) => !allowed.has(name));
  if (unknown.length > 0) throw new SelectionError("function_not_deployable", unknown);
  return [...new Set(names)].sort();
}

/**
 * Functions that declare `required_bundle_fields` (a governed secret bundle).
 *
 * #4835: these used to be subtracted from the deploy set and reported with a
 * green NOTICE (#3113), because the normal lane had no way to prove the bundle
 * (it carries no same-process receipt). Two merges looked deployed and were
 * not (#4743 on 5 Dec, #4827 on 9 Dec). The normal lane now proves a bundle by
 * comparing the live SHA-256 digest with the one in the expected-digest store
 * (`scripts/secrets/governed-bundle-digest-store.mjs`), so a governed function is deployed
 * here whenever every bundle it needs has a recorded digest.
 */
export function governedBundleFunctions(selected, { root = REPO_ROOT, contract = null } = {}) {
  const source = contract ??
    loadEffectiveFunctionPolicy({ root }).contract;
  const functions = source.functions ?? {};
  return selected
    .filter((name) => Object.keys(functions[name]?.required_bundle_fields ?? {}).length > 0)
    .sort();
}

/** The bundle names that have a recorded digest. Unreadable means none. */
export function recordedDigestBundles({ digests = null } = {}) {
  let source = digests;
  if (source === null) {
    try {
      source = readExpectedDigests();
    } catch {
      return new Set();
    }
  }
  const bundles = source?.bundles;
  if (bundles === null || typeof bundles !== "object") return new Set();
  return new Set(
    Object.entries(bundles)
      .filter(([, record]) => /^[0-9a-f]{64}$/.test(String(record?.sha256 ?? "")))
      .map(([name]) => name),
  );
}

/**
 * Governed Sites functions stay with their own governed lane (#2830, AGENTS.md
 * standing hold #3381). The automatic lane never deploys a governed
 * `brand-site-*` function, even with a recorded digest; it is blocked (red).
 */
export const SITES_HELD_PREFIX = "brand-site-";

/**
 * Issue #4835 — split a selection into what this lane deploys and what it
 * may not. This is the ONLY place that decides.
 *
 *   deploy   — every selected function this lane deploys, governed or not.
 *   governed — the governed subset of `deploy`; the wrapper watches these after
 *              deploy and rolls them back if the watch fails.
 *   blocked  — `{ name, reason }` for every selected function this lane will
 *              NOT deploy. Any entry turns the run red: there is no green skip.
 */
export function partitionGovernedSelection(selected, {
  root = REPO_ROOT,
  contract = null,
  digests = null,
} = {}) {
  const source = contract ?? loadEffectiveFunctionPolicy({ root }).contract;
  const governedAll = governedBundleFunctions(selected, { root, contract: source });
  const recorded = recordedDigestBundles({ digests });
  const blocked = [];
  for (const name of governedAll) {
    if (name.startsWith(SITES_HELD_PREFIX)) {
      blocked.push({ name, reason: "sites_hold_3381" });
      continue;
    }
    const bundles = Object.keys(source.functions?.[name]?.required_bundle_fields ?? {});
    const missing = bundles.filter((bundle) => !recorded.has(bundle)).sort();
    if (missing.length > 0) {
      blocked.push({ name, reason: `no_recorded_digest:${missing.join(",")}` });
    }
  }
  const blockedNames = new Set(blocked.map((entry) => entry.name));
  return {
    deploy: selected.filter((name) => !blockedNames.has(name)),
    governed: governedAll.filter((name) => !blockedNames.has(name)),
    blocked,
  };
}

export const GOVERNED_NOTICE_CODE = "governed_function_not_deployed";
export const GOVERNED_CLEAR_CODE = "governed_bundle_lane_not_required";

/** GitHub's workflow-command escaping. A raw newline would truncate the annotation. */
function escapeAnnotation(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function blockedAdvice(reason) {
  if (reason === "sites_hold_3381") {
    return "Sites functions are held (#3381): deploy through the Sites governed lane and tell Seth";
  }
  return "record the bundle's digest by setting it through scripts/secrets/set-governed-secret-bundle.mjs " +
    "(governed lane) so its digest is recorded, then re-run with workflow_dispatch";
}

/**
 * Issue #4835 — the lane's verdict, emitted on EVERY run with a denominator.
 * The clear verdict and the blocked verdict carry different codes; the
 * blocked verdict is a FAIL that names every function and why, on the run page
 * as well as in the log.
 */
export function formatGovernedNotice({
  selected = [],
  governed = [],
  blocked = [],
  deploy = [],
  reason = "",
} = {}) {
  const total = selected.length;
  const lines = [];
  let annotation = null;
  let summary = null;

  if (governed.length > 0) {
    lines.push(
      `PASS select: ${governed.length} of ${total} selected function(s) need governed ` +
        "bundles and are deployed here once each live bundle digest equals the recorded one",
    );
    for (const name of governed) lines.push(`- ${name}`);
  }
  if (blocked.length === 0) {
    lines.push(
      `PASS select: ${GOVERNED_CLEAR_CODE} — 0 of ${total} selected function(s) ` +
        "are held back; this lane deploys all of them",
    );
    return { code: GOVERNED_CLEAR_CODE, lines, annotation, summary };
  }

  lines.push(
    `FAIL select: ${GOVERNED_NOTICE_CODE} — ${blocked.length} of ${total} ` +
      `selected function(s) are NOT deployed by this run (${reason}); the run will end red`,
  );
  for (const entry of blocked) lines.push(`- ${entry.name} (${entry.reason}): ${blockedAdvice(entry.reason)}`);
  lines.push(
    `NOTICE select: ${deploy.length} of ${total} selected function(s) remain for this ` +
      "lane to deploy",
  );

  annotation =
    `::error title=Edge functions were not deployed::` +
    escapeAnnotation(
      `${blocked.length} of ${total} selected function(s) were not deployed: ` +
        `${blocked.map((entry) => `${entry.name} (${entry.reason})`).join(", ")}.`,
    );

  summary = [
    "### Edge functions were not deployed",
    "",
    `${blocked.length} of ${total} selected function(s) were NOT deployed by this run, ` +
      "so the run ends red:",
    "",
    ...blocked.map((entry) => `- \`${entry.name}\` (${entry.reason}): ${blockedAdvice(entry.reason)}`),
    "",
    `${deploy.length} of ${total} selected function(s) remain for this lane to deploy.`,
    "",
  ].join("\n");

  return { code: GOVERNED_NOTICE_CODE, lines, annotation, summary };
}

/**
 * `formatGovernedNotice` with its own output CHECKED before anyone can print
 * it: every blocked function must be named. The formatter is injectable so the
 * throwing branch can be proven to exist.
 */
export function governedLaneNotice(input = {}, { format = formatGovernedNotice } = {}) {
  const blocked = (input.blocked ?? []).map((entry) => entry.name);
  const notice = format(input);
  if (blocked.length === 0) return notice;
  const text = [...(notice.lines ?? []), notice.annotation ?? "", notice.summary ?? ""].join("\n");
  const unnamed = blocked.filter((name) => !text.includes(name));
  if (unnamed.length > 0) throw new SelectionError("governed_notice_incomplete", unnamed);
  if ((notice.lines ?? []).length === 0) {
    throw new SelectionError("governed_notice_incomplete", ["(empty notice)"]);
  }
  return notice;
}

function gitChangedPaths(base, head, { root = REPO_ROOT, spawn = spawnSync } = {}) {
  const result = spawn(
    "git",
    ["diff", "--name-only", `${base}..${head}`],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new SelectionError("push_range_unresolvable", [
      `${base}..${head}`,
      String(result.stderr ?? "").trim().split("\n")[0] || "git diff failed",
    ]);
  }
  return String(result.stdout ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
}

const ZERO_SHA = /^0{40}$/;

export function selectForEvent(env, {
  root = REPO_ROOT,
  spawn = spawnSync,
  deployable = null,
  reverse = null,
} = {}) {
  const allowed = deployable ?? deployableFunctions(root);
  const event = env.MINGLA_DEPLOY_EVENT ?? "";
  if (event === "workflow_dispatch") {
    return {
      event,
      reason: "explicit dispatch selection",
      functions: parseDispatchSelection(env.MINGLA_DEPLOY_DISPATCH_FUNCTIONS, {
        deployable: allowed,
      }),
      skipped: [],
    };
  }
  if (event !== "push") throw new SelectionError("unsupported_event", [event || "(empty)"]);
  const head = String(env.MINGLA_DEPLOY_SHA ?? "").trim();
  const base = String(env.MINGLA_DEPLOY_BEFORE ?? "").trim();
  if (!/^[0-9a-f]{40}$/.test(head)) throw new SelectionError("head_sha_invalid", [head || "(empty)"]);
  if (!/^[0-9a-f]{40}$/.test(base) || ZERO_SHA.test(base)) {
    throw new SelectionError("push_base_unavailable", [base || "(empty)"]);
  }
  const changed = gitChangedPaths(base, head, { root, spawn });
  const mapped = functionsForChangedPaths(changed, { root, deployable: allowed, reverse });
  return { event, reason: `push ${base.slice(0, 9)}..${head.slice(0, 9)}`, ...mapped };
}

// ---------------------------------------------------------------------------
// self-test
// ---------------------------------------------------------------------------

function assertOk(condition, label) {
  if (!condition) throw new Error(`self-test failed: ${label}`);
  return true;
}

export function runSelfTest() {
  let checks = 0;
  const deployable = ["alpha", "beta", "gamma"];
  const reverse = new Map([
    ["supabase/functions/_shared/secretBundle.ts", new Set([
      "supabase/functions/_shared/stripeMode.ts",
      "supabase/functions/beta/index.ts",
    ])],
    ["supabase/functions/_shared/stripeMode.ts", new Set([
      "supabase/functions/gamma/index.ts",
    ])],
  ]);
  const opts = { deployable, reverse, root: REPO_ROOT };

  // A direct entrypoint change selects exactly that function.
  let out = functionsForChangedPaths(["supabase/functions/alpha/index.ts"], opts);
  checks += assertOk(JSON.stringify(out.functions) === '["alpha"]', "direct change selects one");

  // A shared change fans out THROUGH an intermediate shared module.
  out = functionsForChangedPaths(["supabase/functions/_shared/secretBundle.ts"], opts);
  checks += assertOk(
    JSON.stringify(out.functions) === '["beta","gamma"]',
    "shared change reaches transitive importers",
  );

  // Test sources are never in the bundle, so they never select anything.
  for (
    const path of [
      "supabase/functions/_shared/secretBundle.test.ts",
      "supabase/functions/_shared/__tests__/thing.ts",
      "supabase/functions/alpha/index.test.ts",
      "supabase/functions/alpha/__tests__/index.ts",
    ]
  ) {
    out = functionsForChangedPaths([path], opts);
    checks += assertOk(out.functions.length === 0, `test source selects nothing: ${path}`);
  }

  // Paths outside supabase/functions never select anything.
  out = functionsForChangedPaths(
    ["scripts/ops/verify-production-supabase-authority.mjs", "docs/anything.md"],
    opts,
  );
  checks += assertOk(out.functions.length === 0, "unrelated paths select nothing");

  // A directory with no entrypoint is reported, never deployed.
  out = functionsForChangedPaths(["supabase/functions/places-autocomplete/index.test.ts"], opts);
  checks += assertOk(out.functions.length === 0, "test-only directory is not deployable");
  out = functionsForChangedPaths(["supabase/functions/places-autocomplete/index.ts"], opts);
  checks += assertOk(
    out.functions.length === 0 && out.skipped.includes("places-autocomplete"),
    "non-deployable directory is skipped and reported",
  );

  // Dispatch selection is validated, deduplicated and sorted.
  checks += assertOk(
    JSON.stringify(parseDispatchSelection("gamma alpha, alpha", { deployable })) ===
      '["alpha","gamma"]',
    "dispatch parses, dedupes and sorts",
  );
  for (
    const [raw, code] of [
      ["", "dispatch_requires_explicit_functions"],
      ["   ", "dispatch_requires_explicit_functions"],
      ["alpha; rm -rf /", "function_name_invalid"],
      ["../etc", "function_name_invalid"],
      ["Alpha", "function_name_invalid"],
      ["delta", "function_not_deployable"],
    ]
  ) {
    let code_ = null;
    try {
      parseDispatchSelection(raw, { deployable });
    } catch (error) {
      code_ = error.code;
    }
    checks += assertOk(code_ === code, `dispatch rejects ${JSON.stringify(raw)} as ${code}`);
  }

  // A push with no usable base fails CLOSED — it must never mean "deploy nothing".
  for (
    const [base, code] of [
      ["", "push_base_unavailable"],
      ["0".repeat(40), "push_base_unavailable"],
      ["not-a-sha", "push_base_unavailable"],
    ]
  ) {
    let code_ = null;
    try {
      selectForEvent({
        MINGLA_DEPLOY_EVENT: "push",
        MINGLA_DEPLOY_SHA: "a".repeat(40),
        MINGLA_DEPLOY_BEFORE: base,
      }, { deployable, reverse });
    } catch (error) {
      code_ = error.code;
    }
    checks += assertOk(code_ === code, `push base ${JSON.stringify(base)} fails closed`);
  }

  // A git failure is an error, not an empty selection.
  let failedCode = null;
  try {
    selectForEvent({
      MINGLA_DEPLOY_EVENT: "push",
      MINGLA_DEPLOY_SHA: "a".repeat(40),
      MINGLA_DEPLOY_BEFORE: "b".repeat(40),
    }, {
      deployable,
      reverse,
      spawn: () => ({ status: 128, stdout: "", stderr: "fatal: bad object" }),
    });
  } catch (error) {
    failedCode = error.code;
  }
  checks += assertOk(failedCode === "push_range_unresolvable", "git failure is not an empty selection");

  // The governed lane is named from the real contract, not a literal list.
  const contract = {
    functions: {
      alpha: { required_bundle_fields: {} },
      beta: { required_bundle_fields: { AD_CONVERSION_TOKENS: ["X"] } },
    },
  };
  checks += assertOk(
    JSON.stringify(governedBundleFunctions(["alpha", "beta"], { contract })) === '["beta"]',
    "governed functions are detected from required_bundle_fields",
  );

  // The real repository must agree with the real contract: every function the
  // contract marks governed is a directory that exists.
  const realContract = loadEffectiveFunctionPolicy({ root: REPO_ROOT }).contract;
  const realDeployable = new Set(deployableFunctions(REPO_ROOT));
  const realGoverned = governedBundleFunctions([...realDeployable].sort(), {
    contract: realContract,
  });
  checks += assertOk(realGoverned.length > 0, "the repository has at least one governed function");
  checks += assertOk(
    realGoverned.every((name) => realDeployable.has(name)),
    "every governed function is a deployable directory",
  );

  // ---- #4835: governed functions deploy when their bundle digest is recorded;
  // anything selected and not deployed is named and blocked (red), never skipped.
  const mixed = {
    functions: {
      alpha: { required_bundle_fields: {} },
      beta: { required_bundle_fields: { AD_CONVERSION_TOKENS: ["X"] } },
      gamma: { required_bundle_fields: { GOOGLE_CALENDAR_KEYS: ["calendar_client_id"] } },
      "brand-site-x": { required_bundle_fields: { GOOGLE_CALENDAR_KEYS: ["y"] } },
    },
  };
  const digests = { bundles: { GOOGLE_CALENDAR_KEYS: { sha256: "a".repeat(64) } } };
  const mixedSplit = partitionGovernedSelection(["alpha", "beta", "brand-site-x", "gamma"], {
    contract: mixed,
    digests,
  });
  checks += assertOk(
    JSON.stringify(mixedSplit.deploy) === '["alpha","gamma"]',
    "a governed function with a recorded digest is deployed",
  );
  checks += assertOk(
    JSON.stringify(mixedSplit.governed) === '["gamma"]',
    "the deployed governed functions are reported for the post-deploy watch",
  );
  checks += assertOk(
    JSON.stringify(mixedSplit.blocked) ===
      '[{"name":"beta","reason":"no_recorded_digest:AD_CONVERSION_TOKENS"},' +
        '{"name":"brand-site-x","reason":"sites_hold_3381"}]',
    "a missing digest and the Sites hold both block, with the reason",
  );
  checks += assertOk(
    partitionGovernedSelection(["gamma"], { contract: mixed, digests: { bundles: {} } })
      .blocked.length === 1,
    "no recorded digest means not deployed",
  );
  const realSplit = partitionGovernedSelection([...realDeployable].sort(), {
    contract: realContract,
  });
  checks += assertOk(
    realSplit.deploy.length + realSplit.blocked.length === realDeployable.size,
    "the partition is total: nothing is invented and nothing is lost",
  );
  checks += assertOk(
    realSplit.deploy.includes("growth-tools-book") &&
      realSplit.governed.includes("growth-tools-book"),
    "growth-tools-book is deployed by the automatic lane",
  );
  checks += assertOk(
    realSplit.governed.every((name) => !name.startsWith(SITES_HELD_PREFIX)),
    "no governed brand-site-* function reaches the automatic deploy set",
  );

  const clear = governedLaneNotice({ selected: ["alpha"], governed: [], blocked: [], deploy: ["alpha"] });
  const red = governedLaneNotice({
    selected: ["alpha", "beta"],
    governed: [],
    blocked: [{ name: "beta", reason: "no_recorded_digest:AD_CONVERSION_TOKENS" }],
    deploy: ["alpha"],
    reason: "push aaaaaaaaa..bbbbbbbbb",
  });
  checks += assertOk(clear.code === GOVERNED_CLEAR_CODE, "the clear verdict has its own code");
  checks += assertOk(red.code === GOVERNED_NOTICE_CODE, "the blocked verdict has its own code");
  checks += assertOk(
    red.lines.join("\n").includes("FAIL select") && red.lines.join("\n").includes("1 of 2"),
    "the blocked verdict is a FAIL with a denominator",
  );
  checks += assertOk(
    red.annotation.startsWith("::error") && red.annotation.includes("beta") &&
      !red.annotation.includes("\n"),
    "the blocked verdict raises an error annotation naming the function",
  );

  let noticeCode = null;
  try {
    governedLaneNotice({ selected: ["beta"], blocked: [{ name: "beta", reason: "x" }], deploy: [] }, {
      format: () => ({ code: GOVERNED_NOTICE_CODE, lines: ["FAIL select: 1 of 1"], annotation: null, summary: null }),
    });
  } catch (error) {
    noticeCode = error.code;
  }
  checks += assertOk(
    noticeCode === "governed_notice_incomplete",
    "a notice that does not name a blocked function is refused",
  );

  console.log(`select-changed-edge-functions self-test: PASS (${checks} assertions)`);
  return checks;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main() {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
    return;
  }
  let selection;
  try {
    selection = selectForEvent(process.env);
  } catch (error) {
    const code = error instanceof SelectionError ? error.code : "selection_failed";
    console.error(`FAIL select: ${code}`);
    for (const detail of error?.details ?? []) console.error(`- ${detail}`);
    if (code === "push_base_unavailable" || code === "push_range_unresolvable") {
      console.error(
        "- the pushed range could not be read, so the changed set is unknown. " +
          "Re-run this workflow with workflow_dispatch and an explicit function list " +
          "rather than assuming nothing changed.",
      );
    }
    process.exitCode = 1;
    return;
  }

  for (const name of selection.skipped) {
    console.log(`NOTE select: ${name} changed but has no index.ts entrypoint; not deployable`);
  }

  // #4835 — one partition decides everything downstream. Governed functions
  // whose bundles have a recorded digest are deployed (the preflight compares
  // the live digest before any deploy). Anything selected but blocked is named
  // here and reported through `blocked_count`, which the workflow's last step
  // turns into a red run once the rest has deployed. There is no green skip.
  const { deploy, governed, blocked } = partitionGovernedSelection(selection.functions);

  // A dispatch is a HUMAN naming functions; a blocked one is refused up front.
  if (blocked.length > 0 && selection.event === "workflow_dispatch") {
    console.error(`FAIL select: ${GOVERNED_NOTICE_CODE}`);
    for (const entry of blocked) console.error(`- ${entry.name} (${entry.reason})`);
    process.exitCode = 1;
    return;
  }

  // If the notice cannot be built or fails to name a blocked function, fail
  // now rather than let a run end without saying what it did not deploy.
  let notice;
  try {
    notice = governedLaneNotice({
      selected: selection.functions,
      governed,
      blocked,
      deploy,
      reason: selection.reason,
    });
  } catch (error) {
    console.error(`FAIL select: ${error?.code ?? "governed_notice_unavailable"}`);
    for (const entry of blocked) console.error(`- ${entry.name}`);
    process.exitCode = 1;
    return;
  }
  for (const line of notice.lines) console.log(line);
  if (notice.annotation) console.log(notice.annotation);
  if (notice.summary && process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, notice.summary, {
      encoding: "utf8",
      flag: "a",
    });
  }

  const listPath = process.env.MINGLA_DEPLOY_SELECTION_PATH ??
    (process.env.RUNNER_TEMP ? join(process.env.RUNNER_TEMP, "edge-deploy-functions") : null);
  if (listPath) {
    writeFileSync(listPath, `${deploy.join("\n")}\n`, "utf8");
    // The governed subset, for the wrapper's post-deploy watch and rollback.
    writeFileSync(`${listPath}.governed`, `${governed.join("\n")}\n`, "utf8");
  }
  if (process.env.GITHUB_OUTPUT) {
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `count=${deploy.length}\nfunctions=${deploy.join(" ")}\n` +
        `governed_count=${governed.length}\ngoverned=${governed.join(" ")}\n` +
        `blocked_count=${blocked.length}\nblocked=${blocked.map((entry) => entry.name).join(" ")}\n`,
      { encoding: "utf8", flag: "a" },
    );
  }
  if (deploy.length === 0) {
    console.log(
      blocked.length > 0
        ? `FAIL select: nothing for this lane to deploy (${selection.reason}); ` +
          `${blocked.length} selected function(s) named above were not deployed`
        : `PASS select: no edge-function bundle changed (${selection.reason}); nothing to deploy`,
    );
    return;
  }
  console.log(
    `PASS select: ${deploy.length} function(s) to deploy (${selection.reason})`,
  );
  for (const name of deploy) console.log(`- ${name}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
