#!/usr/bin/env node
/**
 * Value-blind selected-function deploy preflight (#2241).
 *
 * Live CLI output is captured and immediately reduced to public names. This
 * module never emits values, metadata, hashes, prefixes, suffixes, or lengths.
 *
 * #4835: the normal (automatic) lane proves a governed bundle is the validated
 * one by comparing Supabase's per-secret SHA-256 digest with the digest that
 * `set-governed-secret-bundle.mjs` recorded in the expected-digest store
 * (`governed-bundle-digest-store.mjs`) when it set the bundle. The live
 * digest is compared in memory and never printed; failures name the bundle only.
 */

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEffectiveFunctionPolicy } from "../../.github/scripts/ci-discovery/function-policy.mjs";
import {
  DEFAULT_DIGEST_STORE,
  readExpectedDigests,
} from "./governed-bundle-digest-store.mjs";

import { verifyProductionAuthority } from "../ops/verify-production-supabase-authority.mjs";
import {
  DEFAULT_CONTRACT,
  DEFAULT_MANIFEST,
} from "./audit-function-secret-contract.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..", "..");
const SAFE_NAME = /^(?:[A-Z][A-Z0-9_]*|app\.qr_token_pepper)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export class ReadinessError extends Error {
  constructor(code, details = []) {
    super(code);
    this.name = "ReadinessError";
    this.code = code;
    this.details = [...new Set(details)].sort();
  }
}

function sortedUnique(values) {
  return [...new Set(values)].sort();
}

function exactSet(left, right) {
  return JSON.stringify(sortedUnique(left)) ===
    JSON.stringify(sortedUnique(right));
}

/**
 * Reduce the captured Supabase JSON to names and per-name SHA-256 digests
 * before the caller can use it. Accepted shapes cover current CLI array output
 * and its documented wrapper. A digest that is not 64 lowercase hex is dropped,
 * so a governed bundle with an unreadable digest fails closed downstream.
 */
export function reduceLiveSecrets(rawJson) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new ReadinessError("secret_list_json_invalid");
  }
  const records = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.secrets)
    ? parsed.secrets
    : null;
  if (records === null) throw new ReadinessError("secret_list_shape_invalid");
  const names = [];
  const digests = new Map();
  for (const record of records) {
    const name = typeof record === "string" ? record : record?.name;
    if (typeof name !== "string" || !SAFE_NAME.test(name)) {
      throw new ReadinessError("secret_list_name_invalid");
    }
    names.push(name);
    const digest = typeof record === "string" ? null : record?.value;
    if (typeof digest === "string" && SHA256_HEX.test(digest)) {
      digests.set(name, digest);
    }
  }
  return { names: sortedUnique(names), digests };
}

export function reduceLiveSecretNames(rawJson) {
  return reduceLiveSecrets(rawJson).names;
}

export function listLiveSecrets({
  projectRef,
  spawn = spawnSync,
} = {}) {
  let result;
  try {
    result = spawn(
      "supabase",
      ["secrets", "list", "--project-ref", projectRef, "--output", "json"],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    );
  } catch {
    // #3720 Wave 4 exact-main recovery. GitHub's runner can fail before a
    // child-process result exists. Keep that failure value-blind and distinct
    // from a CLI response so the gate remains fail-closed and actionable.
    throw new ReadinessError("secret_list_spawn_failed");
  }
  if (result?.error) throw new ReadinessError("secret_list_spawn_failed");
  if (result.status !== 0) throw new ReadinessError("secret_list_failed");
  return reduceLiveSecrets(result.stdout);
}

export function listLiveSecretNames(options = {}) {
  return listLiveSecrets(options).names;
}

function atStage(code, operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof ReadinessError) throw error;
    // Never print the unexpected error: CLI/API errors can include credential
    // metadata. The stage code is sufficient to identify which fail-closed
    // boundary refused the deploy without crossing the redaction boundary.
    throw new ReadinessError(code);
  }
}

function functionRequirements(contract, selectedFunctions) {
  const requiredTopLevel = new Set();
  const requiredBundleFields = new Map();
  for (const functionName of selectedFunctions) {
    const record = contract.functions?.[functionName];
    if (!record) {
      throw new ReadinessError("selected_function_unknown", [functionName]);
    }
    for (const name of record.required_top_level) requiredTopLevel.add(name);
    for (
      const [bundleName, fields] of Object.entries(
        record.required_bundle_fields,
      )
    ) {
      if (!requiredBundleFields.has(bundleName)) {
        requiredBundleFields.set(bundleName, new Set());
      }
      for (const field of fields) {
        requiredBundleFields.get(bundleName).add(field);
      }
    }
  }
  return { requiredBundleFields, requiredTopLevel };
}

function receiptForBundle(receipts, bundleName, acceptedKinds) {
  const matches = receipts.filter((receipt) =>
    receipt?.payload?.bundle_name === bundleName &&
    acceptedKinds.includes(receipt?.payload?.kind)
  );
  if (matches.length !== 1) {
    throw new ReadinessError("bundle_receipt_missing_or_ambiguous", [
      bundleName,
    ]);
  }
  return matches[0];
}

/**
 * #4835 — the automatic lane's proof that a governed bundle is the validated
 * one. The recorded digest (committed, written by the bundle setter) must be
 * well formed, recorded for this project, list every field the selected
 * functions need, and equal the live digest Supabase reports. Every other
 * outcome is a refusal that names the bundle and never the digest.
 */
export function assertBundleDigest({
  bundleName,
  requiredFields,
  recordedDigests,
  liveDigests,
  projectRef,
}) {
  if (
    recordedDigests === null || typeof recordedDigests !== "object" ||
    recordedDigests.schema_version !== 1 ||
    recordedDigests.bundles === null ||
    typeof recordedDigests.bundles !== "object"
  ) throw new ReadinessError("bundle_digest_manifest_invalid");
  if (recordedDigests.project_ref !== projectRef) {
    throw new ReadinessError("bundle_digest_wrong_project", [projectRef]);
  }
  const record = Object.hasOwn(recordedDigests.bundles, bundleName)
    ? recordedDigests.bundles[bundleName]
    : null;
  if (record === null || typeof record !== "object") {
    throw new ReadinessError("bundle_digest_not_recorded", [bundleName]);
  }
  if (
    typeof record.sha256 !== "string" || !SHA256_HEX.test(record.sha256) ||
    !Array.isArray(record.field_names)
  ) throw new ReadinessError("bundle_digest_record_invalid", [bundleName]);
  const missingFields = [...requiredFields].filter((field) =>
    !record.field_names.includes(field)
  );
  if (missingFields.length > 0) {
    throw new ReadinessError(
      "recorded_bundle_field_missing",
      missingFields.map((field) => `${bundleName}.${field}`),
    );
  }
  const live = liveDigests instanceof Map ? liveDigests.get(bundleName) : null;
  if (typeof live !== "string" || !SHA256_HEX.test(live)) {
    throw new ReadinessError("live_bundle_digest_unreadable", [bundleName]);
  }
  if (live !== record.sha256) {
    throw new ReadinessError("bundle_digest_mismatch", [bundleName]);
  }
  return true;
}

/**
 * Value-blind parity gate that is safe to run before any mutating boundary.
 * Later readiness still verifies selected-function requirements and receipts.
 */
export function assertLiveNameParity({
  contract,
  manifest,
  liveNames,
  projectRef,
  mode = "normal",
}) {
  const platform = new Set(contract.platform_managed);
  const liveUserManaged = sortedUnique(
    liveNames.filter((name) => !platform.has(name)),
  );
  const manifestNames = sortedUnique(
    manifest.secrets.map((record) => record.name),
  );
  const remediation = contract.remediation;
  const bandNames = sortedUnique(remediation.allowed_extra_live_names);
  // #3645: Seth approved STRIPE_RAK_PAYOUT_RELEASE_LIVE as the 90th and final
  // governed name on 2026-10-22. The migration band is therefore empty;
  // normal and remediation modes both require the exact 90-name manifest.
  // The comparison stays exact in both directions: a declared name that is
  // absent fails `missing:`, and any 91st user-managed name fails `unexpected:`.
  // #4276: Seth approved GOOGLE_SEEDING_API_KEY as the 91st governed name on
  // 2026-11-07 and raised the absolute ceiling to 91. Both modes now require
  // the exact 91-name manifest; any 92nd user-managed name fails `unexpected:`.
  // #4334: Seth approved unsetting the retired map-vendor token on 2026-11-20
  // in chat. The declared set is now exactly 90 under the unchanged 87/91
  // ceilings, so both modes require the exact 90-name manifest; the literal 90
  // below is the exact remediation count and any 91st live name fails
  // `unexpected:` because it is not declared.
  // #4599: ARI_MODEL_KEYS is the 91st governed name; both modes require the
  // exact 91-name manifest and the literal 91 below is the exact remediation count.
  // #4847: OUTREACH_CHANNEL_KEYS is the 92nd governed name (Seth approved, relayed by the
  // conductor); both modes require the exact 92-name manifest and the literal 92 below is the
  // exact remediation count.
  const requiredLive = mode === "issue-2241-remediation"
    ? sortedUnique([...manifestNames, ...bandNames])
    : manifestNames;
  const acceptedLive = sortedUnique([...manifestNames, ...bandNames]);

  if (projectRef !== remediation.production_ref) {
    throw new ReadinessError("wrong_project", [projectRef]);
  }
  const live = new Set(liveUserManaged);
  const accepted = new Set(acceptedLive);
  const missing = requiredLive.filter((name) => !live.has(name)).map((name) =>
    `missing:${name}`
  );
  const unexpected = liveUserManaged
    .filter((name) => !accepted.has(name))
    .map((name) => `unexpected:${name}`);
  if (missing.length > 0 || unexpected.length > 0) {
    throw new ReadinessError("live_name_set_mismatch", [
      ...missing,
      ...unexpected,
    ]);
  }
  if (
    mode === "issue-2241-remediation" &&
    liveUserManaged.length !== 92
  ) throw new ReadinessError("remediation_requires_exact_92");
  return { liveUserManaged, manifestNames, remediation };
}

/** Pure readiness evaluation used by the in-memory coordinator and tests. */
export function evaluateFunctionReadiness({
  contract,
  manifest,
  liveNames,
  selectedFunctions,
  projectRef,
  mergedCommit,
  mode = "normal",
  receipts = [],
  expectedReceiptFields = {},
  verifyReceiptSet = null,
  liveDigests = null,
  recordedDigests = null,
}) {
  if (!Array.isArray(selectedFunctions) || selectedFunctions.length === 0) {
    throw new ReadinessError("explicit_function_selection_required");
  }
  if (new Set(selectedFunctions).size !== selectedFunctions.length) {
    throw new ReadinessError("selected_functions_duplicate");
  }
  const selected = sortedUnique(selectedFunctions);
  const { liveUserManaged, remediation } = assertLiveNameParity({
    contract,
    manifest,
    liveNames,
    projectRef,
    mode,
  });
  if (mode === "issue-2241-remediation") {
    if (!exactSet(selected, remediation.selected_functions)) {
      throw new ReadinessError("remediation_function_set_mismatch");
    }
  }

  const requirements = functionRequirements(contract, selected);
  const liveSet = new Set(liveUserManaged);
  const missingRequired = [...requirements.requiredTopLevel]
    .filter((name) => !liveSet.has(name));
  for (const bundleName of requirements.requiredBundleFields.keys()) {
    if (!liveSet.has(bundleName)) missingRequired.push(bundleName);
  }
  if (missingRequired.length > 0) {
    throw new ReadinessError("required_live_name_missing", missingRequired);
  }

  const receiptsToVerify = [];
  // #4835: with no same-process receipts at all, the normal lane is the
  // automatic deploy on merge. It proves each bundle by digest instead. A lane
  // that supplies receipts (the #2241 governed lane, remediation) keeps the
  // receipt proof unchanged; remediation never accepts the digest path.
  const digestLane = mode === "normal" && receipts.length === 0;
  let bundleDigestsVerified = 0;
  for (
    const [bundleName, requiredFields] of requirements.requiredBundleFields
  ) {
    if (digestLane) {
      assertBundleDigest({
        bundleName,
        requiredFields,
        recordedDigests,
        liveDigests,
        projectRef,
      });
      bundleDigestsVerified += 1;
      continue;
    }
    const acceptedKinds = mode === "issue-2241-remediation" &&
        bundleName === "MINGLA_DELIVERY_FLAGS_JSON"
      ? ["prepared_transition", "applied_bundle"]
      : ["applied_bundle"];
    const receipt = receiptForBundle(receipts, bundleName, acceptedKinds);
    for (const field of requiredFields) {
      if (!receipt.payload.field_names.includes(field)) {
        throw new ReadinessError("receipt_required_field_missing", [
          `${bundleName}.${field}`,
        ]);
      }
    }
    receiptsToVerify.push({
      receipt,
      expected: {
        bundleName,
        fieldNames: expectedReceiptFields[bundleName],
        kinds: acceptedKinds,
        mergedCommit,
        projectRef,
        selectedFunctions: selected,
      },
    });
  }

  if (mode === "issue-2241-remediation") {
    const ad = receiptForBundle(receipts, "AD_CONVERSION_TOKENS", [
      "applied_bundle",
    ]);
    const adManifest = manifest.secrets.find((record) =>
      record.name === "AD_CONVERSION_TOKENS"
    );
    const requiredAd = new Set(
      adManifest.bundle_fields.map((field) => field.name),
    );
    for (const field of requiredAd) {
      const previous = field.includes("_PREVIOUS_") ||
        field.endsWith("_PREVIOUS");
      if (!previous && !ad.payload.field_names.includes(field)) {
        throw new ReadinessError("remediation_ad_field_missing", [field]);
      }
    }
    if (!receiptsToVerify.some((entry) => entry.receipt === ad)) {
      receiptsToVerify.push({
        receipt: ad,
        expected: {
          bundleName: "AD_CONVERSION_TOKENS",
          fieldNames: expectedReceiptFields.AD_CONVERSION_TOKENS,
          kinds: ["applied_bundle"],
          mergedCommit,
          projectRef,
          selectedFunctions: selected,
        },
      });
    }
    if (
      remediation.allowed_extra_live_names.includes("CHECKOUT_REVOCATION_EXECUTE") &&
      !liveSet.has("CHECKOUT_REVOCATION_EXECUTE")
    ) {
      throw new ReadinessError("checkout_transition_fallback_missing");
    }
  }

  if (receiptsToVerify.length > 0) {
    if (typeof verifyReceiptSet !== "function") {
      throw new ReadinessError("in_memory_receipt_authority_required");
    }
    verifyReceiptSet(receiptsToVerify);
  }
  return {
    bundle_digests_verified: bundleDigestsVerified,
    bundle_receipts: receiptsToVerify.length,
    live_user_managed_count: liveUserManaged.length,
    selected_functions: selected,
  };
}

export function runFunctionReadinessPreflight({
  projectRef,
  selectedFunctions,
  mode = "normal",
  mergedCommit,
  receipts = [],
  expectedReceiptFields = {},
  verifyReceiptSet = null,
  liveNames = null,
  liveDigests = null,
  contractPath = DEFAULT_CONTRACT,
  manifestPath = DEFAULT_MANIFEST,
  bundleDigestsPath = DEFAULT_DIGEST_STORE,
  spawn = spawnSync,
} = {}) {
  atStage(
    "production_authority_check_failed",
    () => verifyProductionAuthority({ targetRef: projectRef }),
  );
  const contract = atStage("function_policy_load_failed", () =>
    contractPath === DEFAULT_CONTRACT
      ? loadEffectiveFunctionPolicy({ root: REPO_ROOT }).contract
      : JSON.parse(readFileSync(contractPath, "utf8"))
  );
  const manifest = atStage(
    "secret_manifest_load_failed",
    () => JSON.parse(readFileSync(manifestPath, "utf8")),
  );
  // A caller that already holds live names (the governed lane) proves bundles
  // by receipt and does not need digests; otherwise read both in one call.
  const live = liveNames === null
    ? atStage(
      "live_secret_names_failed",
      () => listLiveSecrets({ projectRef, spawn }),
    )
    : { names: liveNames, digests: liveDigests };
  const recordedDigests = receipts.length === 0
    ? atStage(
      "bundle_digest_manifest_load_failed",
      () => readExpectedDigests({ path: bundleDigestsPath }),
    )
    : null;
  return atStage("readiness_evaluation_failed", () => evaluateFunctionReadiness({
    contract,
    manifest,
    liveNames: live.names,
    selectedFunctions,
    projectRef,
    mergedCommit,
    mode,
    receipts,
    expectedReceiptFields,
    verifyReceiptSet,
    liveDigests: live.digests,
    recordedDigests,
  }));
}

function parseArgs(argv) {
  const args = { functions: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--function") args.functions.push(argv[++index]);
    else if (value === "--project-ref") args.projectRef = argv[++index];
    else if (value === "--merged-commit") args.mergedCommit = argv[++index];
    else if (value === "--issue-2241-remediation") {
      args.mode = "issue-2241-remediation";
    } else throw new ReadinessError("argument_invalid", [value]);
  }
  return args;
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = runFunctionReadinessPreflight({
      projectRef: args.projectRef,
      selectedFunctions: args.functions,
      mode: args.mode,
      mergedCommit: args.mergedCommit,
    });
    console.log(
      `PASS function-secret-readiness functions=${result.selected_functions.length} ` +
        `live_names=${result.live_user_managed_count} ` +
        `bundle_digests_verified=${result.bundle_digests_verified}`,
    );
  } catch (error) {
    const code = error instanceof ReadinessError
      ? error.code
      : "preflight_failed";
    console.error(`FAIL function-secret-readiness ${code}`);
    if (error instanceof ReadinessError) {
      for (const detail of error.details) console.error(`- ${detail}`);
    }
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
