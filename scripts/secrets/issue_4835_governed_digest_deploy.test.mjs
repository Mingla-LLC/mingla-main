#!/usr/bin/env node
/**
 * Issue #4835 — the automatic edge deploy proves a governed bundle by digest,
 * and anything it cannot prove or keep healthy turns the run red.
 *
 * Twice (#4743 on 5 Dec, #4827 on 9 Dec) a merged growth-tools-book change was
 * skipped by the automatic deploy while the run stayed green. These tests pin:
 *
 *   - a live bundle digest equal to the recorded one lets the deploy proceed;
 *   - a mismatched, missing, unreadable or under-fielded digest is a refusal
 *     that names the bundle and never prints a digest;
 *   - the bundle setter records a digest only after Supabase reports exactly
 *     the digest of what it sent;
 *   - a failed post-deploy watch redeploys the governed functions from the
 *     rollback commit and the wrapper exits red.
 *
 * (The "selected but not deployed is red" half lives in
 * scripts/ci/issue3113-governed-lane-notice.test.mjs, which drives the real
 * selector and the workflow's own shell.)
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { loadEffectiveFunctionPolicy } from "../../.github/scripts/ci-discovery/function-policy.mjs";
import {
  assertBundleDigest,
  evaluateFunctionReadiness,
  ReadinessError,
  reduceLiveSecrets,
  runFunctionReadinessPreflight,
} from "./preflight-function-secret-readiness.mjs";
import {
  applyPreparedGovernedBundle,
  BundleSetterError,
  recordBundleDigest,
} from "./set-governed-secret-bundle.mjs";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..", "..");
const PROJECT_REF = "gqnoajqerqhnvulmnyvv";
const contract = loadEffectiveFunctionPolicy({ root: ROOT }).contract;
const manifest = JSON.parse(
  readFileSync(join(ROOT, "supabase/secrets.manifest.json"), "utf8"),
);
const liveNames = [
  ...manifest.secrets.map((record) => record.name),
  ...contract.platform_managed,
];
const GOOGLE_FIELDS = [
  "calendar_client_id",
  "calendar_client_secret",
  "calendar_refresh_token",
  "drive_storage.client_email",
  "drive_storage.data_room_folder_id",
  "drive_storage.host_details_folder_id",
  "drive_storage.private_key",
  "drive_storage.shared_drive_id",
];
const DIGEST = "ab".repeat(32);
const OTHER = "cd".repeat(32);

function recorded(overrides = {}) {
  return {
    schema_version: 1,
    project_ref: PROJECT_REF,
    bundles: {
      GOOGLE_CALENDAR_KEYS: { sha256: DIGEST, field_names: GOOGLE_FIELDS },
    },
    ...overrides,
  };
}

function readiness({ recordedDigests = recorded(), live = DIGEST } = {}) {
  const liveDigests = new Map();
  if (live !== null) liveDigests.set("GOOGLE_CALENDAR_KEYS", live);
  return evaluateFunctionReadiness({
    contract,
    manifest,
    liveNames,
    selectedFunctions: ["growth-tools-book"],
    projectRef: PROJECT_REF,
    mergedCommit: "0".repeat(40),
    liveDigests,
    recordedDigests,
  });
}

function refusal(code, fn) {
  let caught;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ReadinessError, `expected ${code}, got ${caught}`);
  assert.equal(caught.code, code);
  for (const detail of caught.details) {
    assert.doesNotMatch(detail, /[0-9a-f]{64}/, "a refusal never names a digest");
  }
  return caught;
}

test("#4835 the committed manifest records GOOGLE_CALENDAR_KEYS for production", () => {
  const committed = JSON.parse(
    readFileSync(join(ROOT, "supabase/governed-bundle-digests.json"), "utf8"),
  );
  assert.equal(committed.schema_version, 1);
  assert.equal(committed.project_ref, PROJECT_REF);
  assert.match(committed.bundles.GOOGLE_CALENDAR_KEYS.sha256, /^[0-9a-f]{64}$/);
  for (const field of contract.functions["growth-tools-book"].required_bundle_fields.GOOGLE_CALENDAR_KEYS) {
    assert.ok(committed.bundles.GOOGLE_CALENDAR_KEYS.field_names.includes(field), field);
  }
});

test("#4835 digest match: growth-tools-book passes readiness with no receipt", () => {
  const result = readiness();
  assert.equal(result.bundle_digests_verified, 1);
  assert.equal(result.bundle_receipts, 0);
  assert.deepEqual(result.selected_functions, ["growth-tools-book"]);
});

test("#4835 digest mismatch is red and names only the bundle", () => {
  const error = refusal("bundle_digest_mismatch", () => readiness({ live: OTHER }));
  assert.deepEqual(error.details, ["GOOGLE_CALENDAR_KEYS"]);
});

test("#4835 missing recorded digest is red", () => {
  refusal("bundle_digest_not_recorded", () =>
    readiness({ recordedDigests: recorded({ bundles: {} }) }));
});

test("#4835 unreadable live digest is red", () => {
  refusal("live_bundle_digest_unreadable", () => readiness({ live: null }));
  refusal("live_bundle_digest_unreadable", () => readiness({ live: "not-a-digest" }));
});

test("#4835 a recorded bundle without a field the function needs is red", () => {
  refusal("recorded_bundle_field_missing", () =>
    readiness({
      recordedDigests: recorded({
        bundles: {
          GOOGLE_CALENDAR_KEYS: {
            sha256: DIGEST,
            field_names: GOOGLE_FIELDS.filter((field) => field !== "calendar_refresh_token"),
          },
        },
      }),
    }));
});

test("#4835 a malformed or wrong-project manifest is red", () => {
  refusal("bundle_digest_manifest_invalid", () => readiness({ recordedDigests: null }));
  refusal("bundle_digest_manifest_invalid", () =>
    readiness({ recordedDigests: { schema_version: 2, bundles: {} } }));
  refusal("bundle_digest_wrong_project", () =>
    readiness({ recordedDigests: recorded({ project_ref: "aaaaaaaaaaaaaaaaaaaa" }) }));
  refusal("bundle_digest_record_invalid", () =>
    assertBundleDigest({
      bundleName: "GOOGLE_CALENDAR_KEYS",
      requiredFields: [],
      recordedDigests: recorded({
        bundles: { GOOGLE_CALENDAR_KEYS: { sha256: "short", field_names: [] } },
      }),
      liveDigests: new Map([["GOOGLE_CALENDAR_KEYS", DIGEST]]),
      projectRef: PROJECT_REF,
    }));
});

test("#4835 remediation and receipt lanes never accept a digest in place of a receipt", () => {
  // Receipts supplied (the #2241 governed lane): the receipt proof still runs.
  refusal("bundle_receipt_missing_or_ambiguous", () =>
    evaluateFunctionReadiness({
      contract,
      manifest,
      liveNames,
      selectedFunctions: ["growth-tools-book"],
      projectRef: PROJECT_REF,
      mergedCommit: "0".repeat(40),
      receipts: [{ payload: { bundle_name: "OTHER", kind: "applied_bundle" } }],
      liveDigests: new Map([["GOOGLE_CALENDAR_KEYS", DIGEST]]),
      recordedDigests: recorded(),
    }));
});

test("#4835 the CLI path reads live digests from the same secrets list call", () => {
  const stdout = JSON.stringify(
    liveNames.map((name) => ({
      name,
      value: name === "GOOGLE_CALENDAR_KEYS" ? DIGEST : OTHER,
      updated_at: "2026-12-09T00:00:00Z",
    })),
  );
  const dir = mkdtempSync(join(tmpdir(), "mingla-4835-cli-"));
  const digestsPath = join(dir, "digests.json");
  writeFileSync(digestsPath, JSON.stringify(recorded()));
  const calls = [];
  const result = runFunctionReadinessPreflight({
    projectRef: PROJECT_REF,
    selectedFunctions: ["growth-tools-book"],
    mergedCommit: "0".repeat(40),
    bundleDigestsPath: digestsPath,
    spawn(command, args) {
      calls.push([command, ...args].join(" "));
      return { status: 0, stdout };
    },
  });
  assert.equal(result.bundle_digests_verified, 1);
  assert.deepEqual(calls, [
    `supabase secrets list --project-ref ${PROJECT_REF} --output json`,
  ]);
  const reduced = reduceLiveSecrets(stdout);
  assert.equal(reduced.digests.get("GOOGLE_CALENDAR_KEYS"), DIGEST);
});

// ---------------------------------------------------------------------------
// The setter records only a digest Supabase confirmed.
// ---------------------------------------------------------------------------

function googlePrepared() {
  return {
    bundleName: "GOOGLE_CALENDAR_KEYS",
    bundleObject: {
      calendar_client_id: "fixture-calendar-id",
      calendar_client_secret: "fixture-calendar-secret",
      calendar_refresh_token: "fixture-calendar-refresh",
      drive_storage: {
        client_email: "fixture@example.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n",
        shared_drive_id: "fixture-shared-drive",
        host_details_folder_id: "fixture-host-folder",
        data_room_folder_id: "fixture-data-room",
      },
    },
    fieldNames: GOOGLE_FIELDS,
    parserPass: true,
    preservationPass: true,
    schemaVersion: null,
    sourceOwnerAttestationPass: true,
  };
}

function emptyDigests() {
  const path = join(mkdtempSync(join(tmpdir(), "mingla-4835-set-")), "digests.json");
  writeFileSync(path, JSON.stringify({ schema_version: 1, project_ref: PROJECT_REF, bundles: {} }));
  return path;
}

test("#4835 setting a bundle records the digest Supabase confirmed", () => {
  const digestsPath = emptyDigests();
  let sent = null;
  applyPreparedGovernedBundle({
    prepared: googlePrepared(),
    projectRef: PROJECT_REF,
    liveNames: ["GOOGLE_CALENDAR_KEYS"],
    digestsPath,
    spawn(_command, args, options) {
      if (args[1] === "set") {
        sent = options.input;
        return { status: 0, stdout: "" };
      }
      // Supabase hashes the value it stored: reconstruct it from the
      // calendar pipe format the setter sends (no dotenv escapes in fixture).
      const value = sent.slice(sent.indexOf('="') + 2, sent.lastIndexOf('"'));
      return {
        status: 0,
        stdout: JSON.stringify([{
          name: "GOOGLE_CALENDAR_KEYS",
          value: createHash("sha256").update(value).digest("hex"),
        }]),
      };
    },
  });
  const record = JSON.parse(readFileSync(digestsPath, "utf8")).bundles.GOOGLE_CALENDAR_KEYS;
  assert.match(record.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(record.field_names, GOOGLE_FIELDS);
});

test("#4835 a read-back digest that differs is red and records nothing", () => {
  const digestsPath = emptyDigests();
  const before = readFileSync(digestsPath, "utf8");
  assert.throws(
    () =>
      applyPreparedGovernedBundle({
        prepared: googlePrepared(),
        projectRef: PROJECT_REF,
        liveNames: ["GOOGLE_CALENDAR_KEYS"],
        digestsPath,
        spawn(_command, args) {
          if (args[1] === "set") return { status: 0, stdout: "" };
          return {
            status: 0,
            stdout: JSON.stringify([{ name: "GOOGLE_CALENDAR_KEYS", value: OTHER }]),
          };
        },
      }),
    (error) =>
      error instanceof BundleSetterError &&
      error.code === "bundle_digest_readback_mismatch",
  );
  assert.equal(readFileSync(digestsPath, "utf8"), before);
});

test("#4835 recordBundleDigest refuses a manifest for another project", () => {
  const path = join(mkdtempSync(join(tmpdir(), "mingla-4835-rec-")), "d.json");
  writeFileSync(path, JSON.stringify({ schema_version: 1, project_ref: "x", bundles: {} }));
  assert.throws(
    () =>
      recordBundleDigest({
        bundleName: "GOOGLE_CALENDAR_KEYS",
        sha256: DIGEST,
        fieldNames: [],
        projectRef: PROJECT_REF,
        path,
      }),
    (error) => error.code === "bundle_digest_manifest_invalid",
  );
});

// ---------------------------------------------------------------------------
// The wrapper: a failed watch rolls governed functions back and exits red.
// ---------------------------------------------------------------------------

function wrapperFixture(watchExit) {
  const root = mkdtempSync(join(tmpdir(), "mingla-4835-wrap-"));
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "supabase/functions/_shared"), { recursive: true });
  mkdirSync(join(root, "supabase/functions/growth-tools-book"), { recursive: true });
  mkdirSync(join(root, "supabase/functions/weather"), { recursive: true });
  copyFileSync(
    join(ROOT, "scripts/deploy-supabase-functions.sh"),
    join(root, "scripts/deploy-supabase-functions.sh"),
  );
  writeFileSync(join(root, "supabase/config.toml"), 'project_id = "fixture"\n');
  const bake = join(root, "supabase/functions/_shared/releaseAttestationBake.ts");
  writeFileSync(bake, 'export const BAKED_RELEASE_SHA = "0000000000000000000000000000000000000000";\n');
  writeFileSync(join(root, "supabase/functions/growth-tools-book/index.ts"), "// old\n");
  writeFileSync(join(root, "supabase/functions/weather/index.ts"), "// old\n");
  const git = (...args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "previous");
  const rollbackCommit = git("rev-parse", "HEAD");
  writeFileSync(join(root, "supabase/functions/growth-tools-book/index.ts"), "// new\n");

  const calls = join(root, "calls.txt");
  writeFileSync(
    join(bin, "supabase"),
    `#!/usr/bin/env bash\nprintf 'supabase %s\\n' "$*" >> "${calls}"\nexit 0\n`,
  );
  writeFileSync(
    join(bin, "node"),
    `#!/usr/bin/env bash
case "$1" in
  */postdeploy-governed-fallback-watch.mjs) printf 'watch\\n' >> "${calls}"; exit ${watchExit} ;;
  */function-policy.mjs) cp "${join(root, "supabase/config.toml")}" "\${@: -1}" 2>/dev/null; exit 0 ;;
  *) exit 0 ;;
esac
`,
  );
  chmodSync(join(bin, "supabase"), 0o755);
  chmodSync(join(bin, "node"), 0o755);
  return { root, bin, calls, rollbackCommit };
}

function runWrapper(fixture, extra) {
  const result = spawnSync("bash", [
    join(fixture.root, "scripts/deploy-supabase-functions.sh"),
    "--project-ref", PROJECT_REF,
    "--merged-commit", "1".repeat(40),
    "--function", "growth-tools-book",
    "--function", "weather",
    ...extra,
  ], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}` },
  });
  let calls = [];
  try {
    calls = readFileSync(fixture.calls, "utf8").trim().split("\n");
  } catch {
    calls = [];
  }
  return { result, calls };
}

test("#4835 watch failure redeploys the governed function from the rollback commit and exits red", () => {
  const fixture = wrapperFixture(1);
  const { result, calls } = runWrapper(fixture, [
    "--governed", "growth-tools-book",
    "--rollback-commit", fixture.rollbackCommit,
  ]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const rollback = calls.filter((line) => line.includes("--workdir"));
  assert.equal(rollback.length, 1, calls.join("\n"));
  assert.match(rollback[0], /^supabase functions deploy growth-tools-book --project-ref gqnoajqerqhnvulmnyvv --workdir \S+ --use-api$/);
  assert.match(result.stdout, new RegExp(`ROLLBACK redeployed growth-tools-book from ${fixture.rollbackCommit}`));
  assert.match(result.stderr, /FAIL deploy: post-deploy fallback watch failed/);
  assert.ok(!calls.some((line) => line.includes("deploy weather --project-ref") && line.includes("--workdir")),
    "only governed functions are rolled back");
});

test("#4835 watch failure without a rollback commit is red and names what stayed live", () => {
  const fixture = wrapperFixture(1);
  const { result, calls } = runWrapper(fixture, ["--governed", "growth-tools-book"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NOT rolled back: growth-tools-book/);
  assert.equal(calls.filter((line) => line.includes("--workdir")).length, 0);
});

test("#4835 watch success deploys and never rolls back", () => {
  const fixture = wrapperFixture(0);
  const { result, calls } = runWrapper(fixture, [
    "--governed", "growth-tools-book",
    "--rollback-commit", fixture.rollbackCommit,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(calls.includes(`supabase functions deploy growth-tools-book --project-ref ${PROJECT_REF} --use-api`));
  assert.equal(calls.filter((line) => line.includes("--workdir")).length, 0);
});

test("#4835 --governed must name a selected function", () => {
  const fixture = wrapperFixture(0);
  const { result } = runWrapper(fixture, ["--governed", "not-selected"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--governed not-selected is not a selected --function/);
});

test("#4835 the expected-digest store is the only code that knows where digests live", () => {
  const result = spawnSync("git", ["grep", "-l", "governed-bundle-digests.json", "--", "*.mjs", "*.js", "*.ts", "*.sh", "*.yml"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const files = result.stdout.trim().split("\n").filter(Boolean)
    .filter((file) => !/\.test\.mjs$/.test(file));
  assert.deepEqual(files, ["scripts/secrets/governed-bundle-digest-store.mjs"]);
});
