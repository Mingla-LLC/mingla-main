#!/usr/bin/env node
/**
 * [TEST-MOD-APPROVED #4835] Issue #3113 → #4835 — the edge deploy lane's verdict
 * on governed functions (those declaring `required_bundle_fields`).
 *
 * #3113 made the lane SKIP governed functions with a green NOTICE. Twice (#4743
 * on 5 Dec, #4827 on 9 Dec) a merged growth-tools-book change looked deployed
 * and was not. #4835 replaces the skip:
 *
 *   1. a governed function whose every bundle has a recorded digest in
 *      `supabase/governed-bundle-digests.json` is DEPLOYED by this lane (the
 *      preflight compares the live digest first) and handed to the wrapper as
 *      `--governed` so it is watched and rolled back on a failed watch;
 *   2. a governed function this lane will not deploy (no recorded digest, or a
 *      governed Sites function under the #3381 hold) is named, and the run ends
 *      RED — the rest still deploy first. There is no green skip.
 *
 * The file keeps its #3113 name because the #2948 lane runs it by path.
 */

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadEffectiveFunctionPolicy } from "../../.github/scripts/ci-discovery/function-policy.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const selectorPath = join(repoRoot, "scripts/ci/select-changed-edge-functions.mjs");
const contract = loadEffectiveFunctionPolicy({ root: repoRoot }).contract;
const governedInContract = Object.entries(contract.functions ?? {})
  .filter(([, value]) => Object.keys(value?.required_bundle_fields ?? {}).length > 0)
  .map(([name]) => name)
  .sort();

let failures = 0;
function check(label, run) {
  try {
    run();
    console.log(`  ok  ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${label}`);
    console.error(`       ${error?.message ?? error}`);
  }
}

/**
 * A `git` that answers `diff --name-only` from a file and refuses everything
 * else, so the selector's changed set is an input to this test rather than a
 * property of whatever depth CI checked out at.
 */
async function makeGitShim(changedPaths) {
  const dir = await mkdtemp(join(tmpdir(), "mingla-3113-"));
  const listPath = join(dir, "changed.txt");
  await writeFile(listPath, `${changedPaths.join("\n")}\n`, "utf8");
  const shim = join(dir, "git");
  await writeFile(
    shim,
    "#!/usr/bin/env bash\n" +
      'if [ "$1" = "diff" ]; then cat "$MINGLA_3113_CHANGED"; exit 0; fi\n' +
      'echo "git shim refuses: $*" >&2\nexit 1\n',
  );
  await chmod(shim, 0o755);
  return { dir, shim, listPath };
}

/** Run the real selector CLI end to end and capture everything it produced. */
async function runSelector(changedPaths, overrides = {}) {
  const { dir, listPath } = await makeGitShim(changedPaths);
  const selectionPath = join(dir, "edge-deploy-functions");
  const outputPath = join(dir, "github-output");
  const summaryPath = join(dir, "step-summary");
  await writeFile(outputPath, "", "utf8");
  await writeFile(summaryPath, "", "utf8");
  const result = spawnSync("node", [selectorPath], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      MINGLA_3113_CHANGED: listPath,
      MINGLA_DEPLOY_EVENT: "push",
      MINGLA_DEPLOY_BEFORE: "1".repeat(40),
      MINGLA_DEPLOY_SHA: "2".repeat(40),
      MINGLA_DEPLOY_SELECTION_PATH: selectionPath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      ...overrides,
    },
  });
  const read = async (path) => {
    try {
      return await readFile(path, "utf8");
    } catch {
      return null;
    }
  };
  const outputs = Object.fromEntries(
    ((await read(outputPath)) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    selection: await read(selectionPath),
    governedFile: await read(`${selectionPath}.governed`),
    summary: await read(summaryPath),
    outputs,
  };
}

/** The names the deploy step would actually be handed, from the file it reads. */
function selectedNames(selection) {
  return String(selection ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
}


function outputList(value) {
  return String(value ?? "").split(" ").filter(Boolean);
}

check("the contract declares governed functions at all", () => {
  assert.ok(governedInContract.length > 0, "with no governed function this suite asserts nothing");
});

// ---------------------------------------------------------------------------
// 1. growth-tools-book (GOOGLE_CALENDAR_KEYS, digest recorded) DEPLOYS.
// ---------------------------------------------------------------------------

const booking = await runSelector([
  "supabase/functions/growth-tools-book/index.ts",
  "supabase/functions/weather/index.ts",
]);

check("a governed function with a recorded digest is in the deploy selection", () => {
  assert.equal(booking.status, 0, booking.stderr || booking.stdout);
  assert.deepEqual(selectedNames(booking.selection), ["growth-tools-book", "weather"]);
  assert.equal(booking.outputs.count, "2");
  assert.equal(booking.outputs.governed, "growth-tools-book");
  assert.equal(booking.outputs.blocked_count, "0");
});

check("the governed subset is written for the wrapper's watch and rollback", () => {
  assert.deepEqual(selectedNames(booking.governedFile), ["growth-tools-book"]);
});

check("a deployed governed function produces no FAIL and no error annotation", () => {
  assert.doesNotMatch(booking.stdout, /FAIL select/);
  assert.doesNotMatch(booking.stdout, /::error/);
  assert.match(booking.stdout, /PASS select: governed_bundle_lane_not_required/);
});

// ---------------------------------------------------------------------------
// 2. An AD_CONVERSION_TOKENS function (digest recorded) also deploys. The
//    missing-digest refusal is proven by the selector self-test (fixture
//    store) and by issue_4835_governed_digest_deploy.test.mjs (preflight).
// ---------------------------------------------------------------------------

const adFunction = await runSelector([
  "supabase/functions/resend-webhook/index.ts",
  "supabase/functions/weather/index.ts",
]);

check("an AD-bundle governed function with a recorded digest deploys", () => {
  assert.equal(adFunction.status, 0, adFunction.stderr);
  assert.deepEqual(selectedNames(adFunction.selection), ["resend-webhook", "weather"]);
  assert.equal(adFunction.outputs.governed, "resend-webhook");
  assert.equal(adFunction.outputs.blocked_count, "0");
});

// ---------------------------------------------------------------------------
// 3. Governed Sites functions stay held (#3381) and are red, never deployed.
// ---------------------------------------------------------------------------

const sites = await runSelector([
  "supabase/functions/brand-site-cms-callback/index.ts",
  "supabase/functions/brand-site-control/index.ts",
]);

check("governed Sites functions never reach the deploy selection", () => {
  assert.equal(sites.status, 0, "the selector reports; the workflow's last step turns it red");
  assert.deepEqual(selectedNames(sites.selection), []);
  assert.equal(sites.outputs.count, "0");
  assert.equal(sites.outputs.blocked_count, "2");
  assert.match(sites.stdout, /brand-site-control \(sites_hold_3381\)/);
  assert.match(sites.stdout, /FAIL select: nothing for this lane to deploy/);
});

check("a blocked function is a FAIL naming it, the reason and the hold", () => {
  assert.match(sites.stdout, /FAIL select: governed_function_not_deployed — 2 of 2/);
  assert.match(sites.stdout, /held \(#3381\)/);
  assert.match(sites.stdout, /::error title=[^\n]*brand-site-control/);
  assert.match(String(sites.summary), /brand-site-cms-callback/);
});

// ---------------------------------------------------------------------------
// 4. Every governed function at once: partition is total and nothing is silent.
// ---------------------------------------------------------------------------

const everyGoverned = await runSelector([
  ...governedInContract.map((name) => `supabase/functions/${name}/index.ts`),
  "supabase/functions/weather/index.ts",
]);

check("every governed function is either deployed or named as blocked", () => {
  const deployed = new Set(selectedNames(everyGoverned.selection));
  const blocked = new Set(outputList(everyGoverned.outputs.blocked));
  for (const name of governedInContract) {
    assert.ok(deployed.has(name) !== blocked.has(name), `${name} must be exactly one of deployed or blocked`);
    if (blocked.has(name)) {
      assert.match(everyGoverned.stdout, new RegExp(`^- ${name} \\(`, "m"), `${name} blocked without being named`);
    }
  }
  assert.ok(deployed.has("weather"));
  assert.equal(everyGoverned.outputs.blocked_count, String(blocked.size));
});

check("no governed brand-site-* function is ever deployed", () => {
  for (const name of selectedNames(everyGoverned.selection)) {
    assert.ok(!(name.startsWith("brand-site-") && governedInContract.includes(name)), name);
  }
});

// ---------------------------------------------------------------------------
// 5. Clear verdicts.
// ---------------------------------------------------------------------------

const ungovernedOnly = await runSelector(["supabase/functions/weather/index.ts"]);
const nothingChanged = await runSelector(["docs/anything.md"]);

check("an ungoverned-only selection is clear and unblocked", () => {
  assert.equal(ungovernedOnly.status, 0);
  assert.deepEqual(selectedNames(ungovernedOnly.selection), ["weather"]);
  assert.equal(ungovernedOnly.outputs.blocked_count, "0");
  assert.match(ungovernedOnly.stdout, /PASS select: governed_bundle_lane_not_required — 0 of 1/);
});

check("the clear verdict is emitted even when nothing was selected", () => {
  assert.equal(nothingChanged.status, 0);
  assert.match(nothingChanged.stdout, /governed_bundle_lane_not_required — 0 of 0/);
  assert.equal(nothingChanged.outputs.count, "0");
});

// ---------------------------------------------------------------------------
// 6. Dispatch: a blocked function is refused; a digest-backed one is accepted.
// ---------------------------------------------------------------------------

const dispatchBlocked = await runSelector([], {
  MINGLA_DEPLOY_EVENT: "workflow_dispatch",
  MINGLA_DEPLOY_DISPATCH_FUNCTIONS: "brand-site-control weather",
});
check("an explicit dispatch naming a blocked function is refused", () => {
  assert.equal(dispatchBlocked.status, 1);
  assert.match(dispatchBlocked.stderr, /FAIL select: governed_function_not_deployed/);
  assert.match(dispatchBlocked.stderr, /^- brand-site-control \(sites_hold_3381\)$/m);
  assert.equal(dispatchBlocked.selection, null, "a refused dispatch writes no selection file");
});

const dispatchBooking = await runSelector([], {
  MINGLA_DEPLOY_EVENT: "workflow_dispatch",
  MINGLA_DEPLOY_DISPATCH_FUNCTIONS: "growth-tools-book",
});
check("an explicit dispatch of growth-tools-book is accepted", () => {
  assert.equal(dispatchBooking.status, 0, dispatchBooking.stderr);
  assert.deepEqual(selectedNames(dispatchBooking.selection), ["growth-tools-book"]);
});

// ---------------------------------------------------------------------------
// 7. End to end through the workflow's OWN shell against a recorder.
// ---------------------------------------------------------------------------

/**
 * The deploy lane is located by the environment variable only it defines, never
 * by its filename: a workflow filename written into a tracked non-workflow file
 * is counted by `discoverWorkflowProviders()` as an external provider reference
 * and moves the frozen #2148 provider seal.
 */
function deployLaneSource() {
  const dir = join(repoRoot, ".github/workflows");
  const matches = readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .filter((source) =>
      source.includes("MINGLA_DEPLOY_SELECTION_PATH") &&
      source.includes("- name: Deploy the selected edge functions")
    );
  assert.equal(matches.length, 1, "exactly one workflow is the edge deploy lane");
  return matches[0];
}

function deployRunBlock(source) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) =>
    line.includes("- name: Deploy the selected edge functions")
  );
  assert.notEqual(start, -1, "the deploy step must exist");
  let index = start + 1;
  while (index < lines.length && !/^\s*run:\s*\|\s*$/.test(lines[index])) index += 1;
  const indent = lines[index].match(/^\s*/)[0].length + 2;
  const body = [];
  for (index += 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") {
      body.push("");
      continue;
    }
    if (line.match(/^\s*/)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  while (body.length > 0 && body.at(-1) === "") body.pop();
  return body.join("\n");
}

function stepRunBlock(source, stepName) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.includes(`- name: ${stepName}`));
  assert.notEqual(start, -1, `${stepName} must exist`);
  let index = start + 1;
  while (index < lines.length && !/^\s*run:\s*\|\s*$/.test(lines[index])) index += 1;
  const indent = lines[index].match(/^\s*/)[0].length + 2;
  const body = [];
  for (index += 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") {
      body.push("");
      continue;
    }
    if (line.match(/^\s*/)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

async function executeDeployStepWith(result) {
  const root = await mkdtemp(join(tmpdir(), "mingla-4835-deploy-"));
  const argvPath = join(root, "argv.txt");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, "scripts"), { recursive: true });
  await writeFile(join(root, "step.sh"), deployRunBlock(deployLaneSource()));
  const wrapper = join(root, "scripts", "deploy-supabase-functions.sh");
  await writeFile(wrapper, `#!/usr/bin/env bash\nset -u\nprintf '%s\\n' "$@" > "${argvPath}"\n`);
  await chmod(wrapper, 0o755);
  const selectionPath = join(root, "edge-deploy-functions");
  await writeFile(selectionPath, result.selection ?? "");
  await writeFile(`${selectionPath}.governed`, result.governedFile ?? "\n");
  const run = spawnSync("bash", [join(root, "step.sh")], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      MINGLA_DEPLOY_SELECTION_PATH: selectionPath,
      MINGLA_DEPLOY_EVENT: "push",
      MINGLA_DEPLOY_BEFORE: "1".repeat(40),
      GITHUB_SHA: "0".repeat(40),
      SUPABASE_PROJECT_ID: "gqnoajqerqhnvulmnyvv",
    },
  });
  let argv = [];
  try {
    argv = (await readFile(argvPath, "utf8")).split("\n").filter(Boolean);
  } catch {
    argv = [];
  }
  return { run, argv };
}

const bookingDeploy = await executeDeployStepWith(booking);
check("growth-tools-book reaches the wrapper as --function AND --governed, with a rollback commit", () => {
  assert.equal(bookingDeploy.run.status, 0, bookingDeploy.run.stderr);
  assert.deepEqual(bookingDeploy.argv, [
    "--merged-commit", "0".repeat(40),
    "--function", "growth-tools-book",
    "--function", "weather",
    "--governed", "growth-tools-book",
    "--rollback-commit", "1".repeat(40),
  ]);
});

const mixedSites = await runSelector([
  "supabase/functions/brand-site-control/index.ts",
  "supabase/functions/weather/index.ts",
]);
const mixedSitesDeploy = await executeDeployStepWith(mixedSites);
check("a blocked function never reaches the wrapper; the rest still deploy", () => {
  assert.ok(!mixedSitesDeploy.argv.includes("brand-site-control"));
  assert.ok(mixedSitesDeploy.argv.includes("weather"));
  assert.equal(mixedSites.outputs.blocked, "brand-site-control");
});

check("the workflow ends red whenever a selected function was blocked", () => {
  const source = deployLaneSource();
  assert.match(
    source,
    /- name: Fail when a selected function was not deployed\n\s+[\s\S]*?if: always\(\) && steps\.select\.outputs\.blocked_count != '' && steps\.select\.outputs\.blocked_count != '0'/,
  );
  const block = stepRunBlock(source, "Fail when a selected function was not deployed");
  const run = spawnSync("bash", ["-c", block], {
    encoding: "utf8",
    env: { ...process.env, BLOCKED: "resend-webhook" },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /NOT deployed by this run: resend-webhook/);
});

check("the selector self-test passes", () => {
  const result = spawnSync("node", [selectorPath, "--self-test"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /self-test: PASS/);
});

if (failures > 0) {
  console.error(`\nissue #3113 governed lane notice: ${failures} FAILED`);
  process.exit(1);
}
console.log("\nissue #3113 governed lane notice: PASS");
