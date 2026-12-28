#!/usr/bin/env node
// #2435 implementor-owned happy-path regression. This is intentionally separate
// from the adversarial governance self-test so deleting either proof is visible.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MANIFEST,
  DEFAULT_ROOT,
  decodeManifestTextRepresentations,
  discoverExpectedFilesForSuite,
  discoverLiveOrigins,
  discoverWorkflowProviders,
  globCandidateBounds,
  globToRegExp,
  inspectWorkflows,
  PROVIDERS_ADDED_SINCE_SEAL,
  SUITES_ADDED_SINCE_SEAL,
  SUITES_FOLDED_SINCE_SEAL,
  SUITES_FOLDED_IN_POSTGRES_WAVE,
  SHADOW_PARITY_MARKER,
  SHADOW_PARITY_WRAPPER_NAMES,
  trackedFilesMatchingGlob,
  validateRegistry,
  withTrackedFilesScope,
} from "../ci-batch/validate-manifest-v2.mjs";
import { loadEffectiveManifest } from "../ci-batch/load-manifest.mjs";

const WAVE_IDS_SHA256 = "54b55bc2c9986869c057f7e1de53712601f98338c630ab439fe515318ad230c0";
const digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function assertWaveStage(manifest, exists = (name) => fs.existsSync(path.join(DEFAULT_ROOT, ".github/workflows", name))) {
  // [TEST-MOD-APPROVED #2438] Phase 3A remains an explicit immutable wave after Phase 3B is appended.
  const wave = manifest.suites.filter((suite) => suite.migrationWave === "phase3a-node-wave");
  assert.equal(wave.length, 32);
  assert.equal(new Set(wave.map((suite) => suite.id)).size, 32);
  assert.equal(digest(wave.map((suite) => suite.id)), WAVE_IDS_SHA256, "exact wave identities drifted");
  const lifecycles = new Set(wave.map((suite) => suite.lifecycle));
  assert.equal(lifecycles.size, 1, "mixed wave lifecycle is forbidden");
  const lifecycle = [...lifecycles][0];
  assert.ok(["shadow-active", "batched-historical"].includes(lifecycle));
  const waveIds = new Set(wave.map((suite) => suite.id));
  const origins = manifest.legacyOrigins.filter((origin) =>
    (origin.replacementSuites || []).some((id) => waveIds.has(id)));
  assert.equal(origins.length, 31);
  for (const origin of origins) {
    const name = `${origin.stem}.${origin.extension}`;
    if (lifecycle === "shadow-active") {
      assert.equal(origin.disposition, "shadow-active");
      assert.equal(exists(name), true, `${name}: shadow wrapper missing`);
      assert.equal(fs.readFileSync(path.join(DEFAULT_ROOT, ".github/workflows", name), "utf8").split("\n").filter((line) => line === SHADOW_PARITY_MARKER).length, 1);
    } else {
      assert.equal(origin.disposition, "batched-historical");
      assert.equal(origin.providerWorkflow, ".github/workflows/ci-batch.yml");
      assert.equal(exists(name), false, `${name}: terminal wrapper restored`);
    }
  }
  if (lifecycle === "batched-historical") {
    const waveNames = new Set(SHADOW_PARITY_WRAPPER_NAMES);
    const providers = manifest.workflowProviders.filter((provider) => waveNames.has(provider.workflow));
    assert.equal(providers.length, 18);
    assert.ok(providers.every((provider) => provider.transition === "batched-provider"
      && provider.providerWorkflow === ".github/workflows/ci-batch.yml"));
  }
}

test("#2435 registry v2 proves the complete current topology", () => {
  const rawManifest = JSON.parse(fs.readFileSync(DEFAULT_MANIFEST, "utf8"));
  const effectiveManifest = loadEffectiveManifest();
  const errors = validateRegistry(effectiveManifest, { root: DEFAULT_ROOT });
  assert.deepEqual(errors, []);
  const manifest = decodeManifestTextRepresentations(rawManifest);
  assert.equal(manifest.schemaVersion, 2);
  const baseline = manifest.suites.slice(0, 23);
  const shadow = manifest.suites.filter((suite) => suite.migrationWave === "phase3a-node-wave");
  // [TEST-MOD-APPROVED #2897] Derived, not re-typed. `baseline` above is the
  // positional slice(0, 23) and is untouched; only the total moves, and it moves
  // from the one declared set the validator subtracts from its own floors.
  // [#3643] Phase 3D folds twenty existing origins in as suites; origins do not move.
  assert.equal(manifest.suites.length, 84 + SUITES_ADDED_SINCE_SEAL.length + SUITES_FOLDED_SINCE_SEAL.length + SUITES_FOLDED_IN_POSTGRES_WAVE.length);
  assert.deepEqual(baseline.map(({ id, ownerIssue, lifecycle }) => [id, ownerIssue, lifecycle]), [
    ["issue-1282-google-bespoke-copy-tests", "#1282", "batched-active"],
    ["issue-903-open-external-admin-tests", "#903", "batched-active"],
    ["issue-979-campaign-builder-correctness-tests", "#979", "batched-active"],
    ["issue-980-campaign-builder-clarity-tests", "#980", "batched-active"],
    ["issue-986-campaign-builder-platform-picker-tests", "#986", "batched-active"],
    ["issue-995-campaign-builder-creative-tests", "#995", "batched-active"],
    ["971-paystack-onboard-scroll-tests", "#971", "batched-active"],
    ["issue-1027-keyboard-and-datetime-tests", "#1027", "batched-active"],
    ["issue-1035-theme-sheet-hoist-tests", "#1035", "batched-active"],
    ["issue-1036-contrast-chip-removal-tests", "#1036", "batched-active"],
    ["issue-1348-icloud-video-patch-tests", "#1348", "batched-active"],
    ["issue-1532-tester-adversarial", "#1532", "batched-active"],
    ["issue-1881-business-signin-transient-failure-tests", "#1881", "batched-active"],
    ["issue-1996-business-desktop-sharing-tests", "#1996", "batched-active"],
    ["issue-948-w2-bank-route-web-tests", "#948", "batched-active"],
    ["issue-948-web-skip-download-tests", "#948", "batched-active"],
    ["issue-959-scanner-invite-error-parse-tests", "#959", "batched-active"],
    ["orch-1403-onboard-scroll-tests", "#1403", "batched-active"],
    ["orch-1404-invite-error-recovery-tests", "#1404", "batched-active"],
    ["production-readiness-audit", "#2148", "batched-active"],
    ["issue-2343-host-forced-light-appearance-tests", "#2343", "batched-active"],
    ["issue-2322-ios-picker-theming-tests", "#2322", "batched-active"],
    ["issue-2399-multiday-picker-ticket-box", "#2399", "batched-active"],
  ]);
  assertWaveStage(manifest);
  const approvedShadowIds = manifest.legacyOrigins.filter((origin) => origin.migrationWave === "phase3a-node-wave").flatMap((origin) => origin.replacementSuites).sort();
  assert.deepEqual(shadow.map((suite) => suite.id).sort(), approvedShadowIds);
  assert.equal(baseline.some((suite) => approvedShadowIds.includes(suite.id)), false);
  assert.equal(manifest.legacyOrigins.length, 200 + SUITES_ADDED_SINCE_SEAL.length);
  // [TEST-MOD-APPROVED #2591] Re-pointed to its derivation, not weakened. The
  // literal 91 is now `91 + PROVIDERS_ADDED_SINCE_SEAL.length`, read from the one
  // declared set the validator subtracts from the frozen provider seal. Two
  // hand-typed numbers that must agree is how a 607 once landed where two sides
  // had said 606 and 603 — auto-merged clean, no conflict marker. Deriving both
  // from one set makes that disagreement unrepresentable.

  // [TEST-MOD-APPROVED #2438 · SC-15/SC-21] The cutover deletes exactly the twelve
  // Phase 3B wrappers, so live-origin discovery and provider discovery each fall by
  // exactly that wave's own size. Neither figure is re-chosen: the A9-SC1 146 and the
  // A8-SC1 73 stay pinned, and the subtrahend is READ from the registry rather than
  // typed, so a wave that grows or shrinks moves this assertion instead of silently
  // agreeing with it.
  const phase3bWrappers = manifest.legacyOrigins.filter((origin) => origin.migrationWave === "phase3b-postgres-wave");
  const phase3bProviders = manifest.workflowProviders.filter((item) =>
    phase3bWrappers.some((origin) => `${origin.stem}.${origin.extension}` === item.workflow));
  // [TEST-MOD-APPROVED #2439 · SC-17.1] Phase 3C deletes SEVENTEEN more wrappers
  // carrying SEVEN more provider records, so the subtrahend is no longer one
  // wave. It is now every wave whose own header declares it terminal AFTER the
  // Phase 3A baseline the 146 was measured at — read from the registry, never
  // typed, so Phase 3D moves this assertion instead of silently agreeing with
  // it. Each wave's own contribution is still pinned separately below, so a wave
  // that quietly changed size cannot hide inside the combined subtraction.
  const terminalWavesAfter3a = Object.entries(manifest.migrationWaves)
    .filter(([wave, contract]) => contract.lifecycle === "batched-historical" && wave !== "phase3a-node-wave")
    .map(([wave]) => wave);
  assert.deepEqual([...terminalWavesAfter3a].sort(), ["phase3b-postgres-wave", "phase3c-deno-wave", "phase3d-fold-wave", "phase3e-postgres-fold-wave"]);
  const deletedWrappers = manifest.legacyOrigins.filter((origin) => terminalWavesAfter3a.includes(origin.migrationWave));
  const deletedProviders = manifest.workflowProviders.filter((item) =>
    deletedWrappers.some((origin) => `${origin.stem}.${origin.extension}` === item.workflow));
  const phase3cWrappers = manifest.legacyOrigins.filter((origin) => origin.migrationWave === "phase3c-deno-wave");
  const phase3dWrappers = manifest.legacyOrigins.filter((origin) => origin.migrationWave === "phase3d-fold-wave");
  const phase3eWrappers = manifest.legacyOrigins.filter((origin) => origin.migrationWave === "phase3e-postgres-fold-wave");
  const phase3eProviders = manifest.workflowProviders.filter((item) =>
    phase3eWrappers.some((origin) => `${origin.stem}.${origin.extension}` === item.workflow));
  // [TEST-MOD-APPROVED #2591 · :137 :164] A SECOND way to leave these inventories,
  // and it is not a wave. The nine migration-gated Postgres lanes were folded into
  // the consolidated contract-suites capability workflow at #2591 — deliberately
  // NOT named here in full, because discovery derives a provider record from any
  // source file that spells a workflow's filename, and a test that named it would
  // register ITSELF as that workflow's provider and break the seal it checks.
  // Their wrappers are deleted, so they leave the live-origin and metadata
  // inventories exactly as a batched wave's wrappers do,
  // but they carry no migrationWave and `deletedWrappers` above does NOT move for
  // them — MEASURED, it is still 29. Deriving one from the other would be wrong in
  // both directions, so both are read from the registry independently.
  const consolidatedOrigins = manifest.legacyOrigins.filter((origin) => origin.disposition === "consolidated-provider");
  const consolidatedProviders = manifest.workflowProviders.filter((item) => item.transition === "consolidated-provider");
  assert.equal(consolidatedOrigins.length, 9);
  assert.equal(consolidatedProviders.length, 2);
  assert.equal(consolidatedOrigins.filter((origin) => fs.existsSync(path.join(DEFAULT_ROOT, `.github/workflows/${origin.stem}.${origin.extension}`))).length, 0);
  assert.equal(phase3bWrappers.length, 12);
  assert.equal(phase3bProviders.length, 6);
  assert.equal(phase3cWrappers.length, 17);
  // [#3643] Phase 3D deletes twenty wrappers and Phase 3E deletes the reviewed
  // PostgreSQL wrappers. Their provider contribution remains independently
  // derived because only some historical workflows were reference providers.
  assert.equal(phase3dWrappers.length, 20);
  assert.equal(phase3eWrappers.length, SUITES_FOLDED_IN_POSTGRES_WAVE.length);
  assert.equal(deletedWrappers.length, 49 + SUITES_FOLDED_IN_POSTGRES_WAVE.length);
  assert.equal(deletedProviders.length, 17 + phase3eProviders.length);
  assert.equal(deletedWrappers.filter((origin) => fs.existsSync(path.join(DEFAULT_ROOT, `.github/workflows/${origin.stem}.${origin.extension}`))).length, 0);
  // [TEST-MOD-APPROVED #2591 · :137] The ratified 146 still stays pinned and both
  // subtrahends are still read from the registry, never typed. MEASURED on the
  // merged tree: 146 - 29 - 9 = 108.
  assert.equal(discoverLiveOrigins(DEFAULT_ROOT).length, 146 - deletedWrappers.length - consolidatedOrigins.length);
  // [TEST-MOD-APPROVED #2591] Same derivation. Raw discovery now also carries the
  // declared additions; the SEAL subtracts them, this count does not. It no longer
  // carries the two records the consolidated wrappers contributed: discovery reads
  // workflow names from the live directory, so those records died with the files
  // even though the source text still names them. MEASURED: 73 - 13 - 2 + 1 = 59.
  assert.equal(
    discoverWorkflowProviders(DEFAULT_ROOT).length,
    manifest.workflowProviders.filter(item => item.transition === "retained-live-provider").length,
  );
  assert.equal(new Set(manifest.legacyOrigins.map((item) => `${item.stem}.${item.extension}`)).size, 200 + SUITES_ADDED_SINCE_SEAL.length);

  const suite1036 = manifest.suites.find((suite) => suite.id === "issue-1036-contrast-chip-removal-tests");
  const suite1532 = manifest.suites.find((suite) => suite.id === "issue-1532-tester-adversarial");
  assert.ok(suite1036.expectedFiles.includes("mingla-business/src/components/theme/__tests__/issue1036NoContrastNode.web.render.test.tsx"));
  assert.ok(suite1532.expectedFiles.includes("mingla-business/src/components/stay/__tests__/stayGuardReachability.issue1532.tester.render.test.tsx"));

  const live = discoverLiveOrigins(DEFAULT_ROOT);
  const yamlTruth = inspectWorkflows(DEFAULT_ROOT, live);
  // [TEST-MOD-APPROVED #3643] Workflow metadata is live-root evidence, so it
  // must come from the effective patched view. Raw bootstrap remains above for
  // frozen wave identities, counts and structural assertions only.
  const registered = new Map(
    effectiveManifest.legacyOrigins
      // [TEST-MOD-APPROVED #2591 · :177] `consolidated-provider` joins the excluded
      // dispositions for the same reason batched-historical is excluded: the entry
      // no longer describes a live wrapper, so it carries no workflowMetadata. Left
      // in, it would have MATCHED — `JSON.stringify(undefined) === JSON.stringify(
      // undefined)` is true, so all nine would have counted as agreeing with a
      // yamlTruth entry that does not exist, and the assertion would have read 117
      // while proving nothing about them. That is the check-carries-no-information
      // shape (#2438); excluding them keeps the comparison meaningful.
      .filter((item) => !["batched-active", "batched-historical", "consolidated-provider"].includes(item.disposition))
      .map((item) => [`${item.stem}.${item.extension}`, item.workflowMetadata]),
  );
  const metadata = (stem) => registered.get(`${stem}.${"yml"}`);
  const historicalMetadata = (stem) => manifest.legacyOrigins.find((item) =>
    item.stem === stem && item.migrationWave === "phase3e-postgres-fold-wave"
  )?.workflowMetadata;
  // [TEST-MOD-APPROVED #2438 · SC-15/SC-21] Same subtraction, same reason: the twelve
  // Phase 3B origins are batched-historical now, so they leave this non-batched
  // inventory with their wrappers. The ratified 146 stays pinned; the wave's own
  // size is read from the registry, never typed.
  // [TEST-MOD-APPROVED #2439 · SC-17.1] Extended to every post-3A terminal wave
  // for the same reason: Phase 3C's seventeen origins are batched-historical now
  // and leave this non-batched inventory with their wrappers. The ratified 146
  // stays pinned; the subtrahend is still read from the registry, never typed.
  // [TEST-MOD-APPROVED #2591 · :164] Same subtraction, same reason: a consolidated
  // origin has no yamlTruth[name] either, because its wrapper is gone.
  // [#3643 Wave 4] Live rows are compared by property: the YAML's byte
  // fingerprint is not part of a live row, so it is set aside before comparing.
  const properties = (name) => { const { sourceSha256: _bytes, ...rest } = yamlTruth[name] || {}; return rest; };
  assert.equal([...registered].filter(([name, metadata]) => JSON.stringify(metadata) === JSON.stringify(properties(name))).length, 146 - deletedWrappers.length - consolidatedOrigins.length);
  assert.equal([...registered].filter(([, metadata]) => Object.hasOwn(metadata || {}, "sourceSha256")).length, 0);

  const mixed = structuredClone(manifest);
  mixed.suites[23].lifecycle = "shadow-active";
  assert.throws(() => assertWaveStage(mixed), /mixed wave lifecycle/);
  const missing = structuredClone(manifest);
  missing.suites.splice(23, 1);
  assert.throws(() => assertWaveStage(missing));
  const substituted = structuredClone(manifest);
  substituted.suites[23].id = "forged-wave-suite";
  assert.throws(() => assertWaveStage(substituted), /exact wave identities drifted/);
  assert.throws(() => assertWaveStage(manifest, (name) => name === SHADOW_PARITY_WRAPPER_NAMES[0]), /terminal wrapper restored/);

  // Real repository shapes that defeated the original line parser.
  // [TEST-MOD-APPROVED #3643] #3643 [freeze invariant registry]
  // The frozen registry route is gone; the other nine aliased paths still prove
  // the parser resolves both YAML anchors without weakening routing coverage.
  assert.equal(historicalMetadata("issue-1773-reservation-stay-ingest-tests").pathScope.length, 9, "captured YAML path aliases must remain resolved");
  // [TEST-MOD-APPROVED #2591 · :179] Re-pointed, not weakened. #1171's wrapper is
  // deleted by this change, so the old subject no longer describes a live file.
  // Phase 3E removes these three wrappers, so their captured source properties
  // are now the reviewable historical subjects while the suites own execution.
  assert.ok(historicalMetadata("issue-1403-listing-insights-tests").setupActions.includes("./.github/actions/migrated-postgres"), "named-step uses keys must be inventoried");
  assert.ok(historicalMetadata("issue-1403-listing-insights-tests").setupActions.includes("actions/upload-artifact@v4"), "later mapping-key actions must be inventoried");
  assert.ok(historicalMetadata("issue-1995-contact-book-blast").runtimeVersions.includes("node:20"), "flow-style with maps must preserve runtime versions");
});

// [#5022] Tracked-file globs are tested only against paths that could match. Every
// answer here is compared with the plain full scan it replaced, over the shapes
// where the shortcut could be wrong: globs that cross slashes, classes and braces
// that hold a slash, a special first character, and no special character at all.
test("#5022 narrowing a glob's candidates never changes which tracked files it selects", () => {
  const files = [
    "a.sql", "root_issue_1.sql", "x[1].ts", "supabase/a.sql", "supabase/migrations/a.sql",
    "supabase/migrations/b.test.sql", "supabase/migrations/__tests__/a.test.sql",
    "supabase/migrations/__tests__/deep/er/a.test.sql", "supabase/functions/one/index.ts",
    "supabase/functions/two/index.ts", "supabase/functions/one/lib/index.ts",
    "app/src/x.test.ts", "app/src/__tests__/x.test.ts", "app/srcx/x.test.ts", "app/src/{x}.ts",
  ];
  const globs = [
    "*", "*.sql", "*_issue_1*", "?.sql", "**", "**/*.sql", "**/a.sql", "supabase/**", "supabase/*",
    "supabase/**/*.sql", "supabase/migrations/*.sql", "supabase/migrations/**/*.test.sql",
    "supabase/functions/*/index.ts", "supabase/functions/**/index.ts", "supabase/functions/???/index.ts",
    "app/src/*.ts", "app/src*/x.test.ts", "app/src/x.test.ts", "app[!x]src/x.test.ts", "app/src[/x]x.test.ts",
    "app/{src/__tests__,srcx}/x.test.ts", "{app/src,supabase}/*", "x[1].ts", "x[1", "app/src/{x", "supabase/***.sql", "",
  ];
  let selected = 0; let skipped = 0;
  for (const glob of globs) {
    const matcher = globToRegExp(glob);
    const expected = files.filter((file) => matcher.test(file));
    assert.deepEqual(trackedFilesMatchingGlob(DEFAULT_ROOT, new Set(files), glob), expected, `glob ${JSON.stringify(glob)}`);
    selected += expected.length;
    if (globCandidateBounds(glob).slashes !== null) skipped += 1;
  }
  assert.ok(selected >= 40 && skipped >= 10, `the comparison must select files and exercise the slash bound (${selected}, ${skipped})`);
  assert.deepEqual(globCandidateBounds("supabase/functions/*/index.ts"), { prefix: "supabase/functions/", slashes: 3 });
  for (const crossing of ["supabase/**", "app/{a/b,c}/x", "app[!x]src"]) assert.equal(globCandidateBounds(crossing).slashes, null);
});

// [#5022] Every Jest config in one scope now shares the prepared path forms. Two
// configs read one after the other must still each apply their own roots, rootDir
// pattern, regex and ignores, and must ignore a sibling folder that only shares
// the start of a root's name.
test("#5022 Jest configs sharing one scope each keep their own roots, patterns and ignores", () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "issue-5022-jest-forms-")));
  try {
    const write = (relative, source) => {
      fs.mkdirSync(path.dirname(path.join(temp, relative)), { recursive: true });
      fs.writeFileSync(path.join(temp, relative), source);
    };
    for (const relative of ["src/a.test.ts", "src/skip/b.test.ts", "src/c.ts", "srcx/d.test.ts", "lib/e.spec.ts", "lib/f.test.ts"]) write(`pkg/${relative}`, "x\n");
    write("other/src/a.test.ts", "x\n");
    write("pkg/one.cjs", 'module.exports = { roots: ["<rootDir>/src"], testMatch: ["<rootDir>/**/*.test.ts"], testPathIgnorePatterns: ["<rootDir>/src/skip/"] };\n');
    write("pkg/two.cjs", 'module.exports = { roots: ["<rootDir>/lib", "<rootDir>/srcx"], testRegex: "/pkg/(lib/.*\\\\.spec|srcx/.*\\\\.test)\\\\.ts$" };\n');
    execFileSync("git", ["init", "-q"], { cwd: temp });
    execFileSync("git", ["add", "."], { cwd: temp });
    const select = (config) => discoverExpectedFilesForSuite({ lifecycle: "batched-active", cwd: "pkg", steps: [{ cwd: "pkg", run: `npx jest --config ${config}` }] }, temp);
    const expected = [["pkg/one.cjs", "pkg/src/a.test.ts"], ["pkg/lib/e.spec.ts", "pkg/srcx/d.test.ts", "pkg/two.cjs"]];
    assert.deepEqual(withTrackedFilesScope(temp, () => [select("one.cjs"), select("two.cjs")]), expected);
    assert.deepEqual([select("one.cjs"), select("two.cjs")], expected, "a scope must not change the answer");
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
