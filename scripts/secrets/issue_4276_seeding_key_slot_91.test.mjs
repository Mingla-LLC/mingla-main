/**
 * #4276 — GOOGLE_SEEDING_API_KEY is the approved 91st user-managed edge secret.
 *
 * #4276: count 91 approved by Seth Ogieva on 2026-11-07 in chat, together with
 * raising the absolute ceiling from 90 to 91. The normal ceiling stays 87 and
 * the #2830 exception stays the sole exception. City seeding and photo
 * downloads read the key only through supabase/functions/_shared/seedingGoogleKey.ts
 * and fall back to GOOGLE_MAPS_API_KEY when it is unset, so it is optional in
 * both functions' contract entries. Names only: no value appears here.
 *
 * [TEST-MOD-APPROVED #4334] #4334 [secret count 90 approved by Seth]: the retired map-vendor token
 * is unset, so the seeding key stays governed in a 90-name set under the
 * unchanged 87/91 ceilings; an undeclared 91st name fails parity and the
 * over-ceiling fixture adds two undeclared names to reach 92.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditSecretBudget,
  validateManifest,
} from "./audit-supabase-secret-budget.mjs";
import {
  assertLiveNameParity,
  ReadinessError,
} from "./preflight-function-secret-readiness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(
  readFileSync(resolve(ROOT, "supabase/secrets.manifest.json"), "utf8"),
);
const contract = JSON.parse(
  readFileSync(resolve(ROOT, "supabase/function-env.contract.json"), "utf8"),
);
const NAME = "GOOGLE_SEEDING_API_KEY";
const READER = "supabase/functions/_shared/seedingGoogleKey.ts";
const projectRef = "gqnoajqerqhnvulmnyvv";
const exceptionWindowNow = Date.parse("2026-11-07T12:00:00Z");

// [TEST-MOD-APPROVED #4599] #4599 [secret count 91 approved by Seth]: ARI_MODEL_KEYS is the 91st governed name.
// [TEST-MOD-APPROVED #4847] #4847 [secret count 92 approved by Seth, relayed by the conductor]: OUTREACH_CHANNEL_KEYS is the 92nd governed name; the exact-count assertions follow the governed manifest.
test("#4276 happy: the seeding key stays governed in the 92-name set under the 99-name ceiling", () => {
  const names = manifest.secrets.map((record) => record.name);
  assert.equal(names.length, 92);
  assert.equal(new Set(names).size, 92);
  assert.equal(manifest.rollout.expected_user_managed_count, 92);
  // [TEST-MOD-APPROVED #1643] one 99-name ceiling replaced 87/91.
  assert.equal(manifest.policy.normal_ceiling, 99);
  assert.equal(manifest.policy.absolute_ceiling, 99);
  assert.ok(names.includes("STRIPE_RAK_PAYOUT_RELEASE_LIVE"));
  assert.deepEqual(manifest.secrets.find((record) => record.name === NAME), {
    name: NAME,
    class: "credential",
    owner: "Location Engineering",
    backup_owner: "Platform Engineering",
    readers: [READER],
    source_type: "provider_dashboard_and_secure_vault",
    rotation_or_review_days: 30,
    expires_at: null,
    issue: 4276,
    status: "active",
    bundle_fields: [],
  });
  // [TEST-MOD-APPROVED #1643] the #2830 exception expired; exceptions are retired.
  assert.deepEqual(manifest.exceptions, []);
  assert.deepEqual(contract.remediation.allowed_extra_live_names, []);

  for (const fn of ["admin-seed-places", "backfill-place-photos"]) {
    const policy = contract.functions[fn];
    assert.deepEqual(policy.optional_top_level, [NAME], fn);
    assert.deepEqual(policy.required_top_level, ["GOOGLE_MAPS_API_KEY"], fn);
    assert.deepEqual(policy.required_bundle_fields, {}, fn);
  }
  const reader = readFileSync(resolve(ROOT, READER), "utf8");
  assert.ok(reader.includes(`Deno.env.get("${NAME}")`));
  assert.ok(reader.includes('Deno.env.get("GOOGLE_MAPS_API_KEY")'));

  assert.deepEqual(validateManifest(manifest, exceptionWindowNow), []);
  const budget = auditSecretBudget({
    manifest,
    liveNames: names,
    nowMs: exceptionWindowNow,
    liveAudit: true,
  });
  assert.equal(budget.ok, true);
  assert.equal(budget.count, 92);
  assert.equal(budget.freeSlots, 8);
  // [TEST-MOD-APPROVED #1643] no capacity exception warning exists any more.
  assert.deepEqual(budget.warnings, []);

  const parity = assertLiveNameParity({
    contract,
    manifest,
    liveNames: names,
    projectRef,
  });
  assert.equal(parity.liveUserManaged.length, 92);
  const remediation = assertLiveNameParity({
    contract,
    manifest,
    liveNames: names,
    projectRef,
    mode: "issue-2241-remediation",
  });
  assert.equal(remediation.liveUserManaged.length, 92);
});

test("#4276 adversarial: an undeclared seeding key or a 92nd live name fails closed", () => {
  const names = manifest.secrets.map((record) => record.name);
  const withoutSeeding = structuredClone(manifest);
  withoutSeeding.secrets = withoutSeeding.secrets.filter((record) =>
    record.name !== NAME
  );
  assert.throws(
    () =>
      assertLiveNameParity({
        contract,
        manifest: withoutSeeding,
        liveNames: names,
        projectRef,
      }),
    (error) =>
      error instanceof ReadinessError &&
      error.code === "live_name_set_mismatch" &&
      error.details.includes(`unexpected:${NAME}`),
  );

  assert.throws(
    () =>
      assertLiveNameParity({
        contract,
        manifest,
        liveNames: [...names, "UNAPPROVED_NINETY_SECOND_NAME"],
        projectRef,
      }),
    (error) =>
      error instanceof ReadinessError &&
      error.code === "live_name_set_mismatch" &&
      error.details.includes("unexpected:UNAPPROVED_NINETY_SECOND_NAME"),
  );

  // [TEST-MOD-APPROVED #1643] undeclared extra names fail parity at any count, and a
  // 100th live name also breaches the single 99-name ceiling.
  const extras = ["UNAPPROVED_NINETY_FIRST_NAME", "UNAPPROVED_NINETY_SECOND_NAME"];
  const over = auditSecretBudget({
    manifest,
    liveNames: [...names, ...extras],
    nowMs: exceptionWindowNow,
  });
  assert.equal(over.ok, false);
  assert.match(over.failures.join("\n"), /UNAPPROVED_NINETY_SECOND_NAME:unexpected_live_name/);
  const atLimit = auditSecretBudget({
    manifest,
    liveNames: [...names, ...Array.from({ length: 100 - names.length }, (_, i) => `UNAPPROVED_EXTRA_NAME_${i + 1}`)],
    nowMs: exceptionWindowNow,
  });
  assert.equal(atLimit.ok, false);
  assert.match(atLimit.failures.join("\n"), /count=100:absolute_ceiling_exceeded/);

  // [TEST-MOD-APPROVED #1643] with no exception at all, 90 passes under the 99 ceiling.
  const noException = auditSecretBudget({
    manifest: { ...manifest, exceptions: [] },
    liveNames: names,
    nowMs: exceptionWindowNow,
  });
  assert.equal(noException.ok, true);

  // Raising the manifest's own ceiling to Supabase's hard limit (100) is refused.
  const raised = structuredClone(manifest);
  raised.policy.normal_ceiling = 100;
  raised.policy.absolute_ceiling = 100;
  assert.ok(
    validateManifest(raised, exceptionWindowNow).includes(
      "manifest:absolute_ceiling",
    ),
  );
});
