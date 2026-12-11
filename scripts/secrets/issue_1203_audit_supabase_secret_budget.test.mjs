import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  auditSecretBudget,
  DEFAULT_MANIFEST,
  validateManifest,
} from "./audit-supabase-secret-budget.mjs";

const manifest = JSON.parse(readFileSync(DEFAULT_MANIFEST, "utf8"));
const targetNames = manifest.secrets.map((record) => record.name);
const exceptionWindowNow = Date.parse("2026-11-28T12:00:00Z");
// [TEST-MOD-APPROVED #1770] Written reason: Seth authorized one standalone
// invite pepper, moving the exact governed live set from 86 to 87 names.
// [TEST-MOD-APPROVED #2830] Founder-approved slot 88 is now the bounded Sites
// credential envelope, with one current exception through 2026-11-28.
// [TEST-MOD-APPROVED #3645] Seth approved STRIPE_RAK_PAYOUT_RELEASE_LIVE as
// the 90th and final absolute-ceiling name; the 91st-name fixture stays fatal.
// [TEST-MOD-APPROVED #4276] #4276 [secret count 91 approved by Seth]: GOOGLE_SEEDING_API_KEY is the
// 91st name and the absolute ceiling is 91; the 92nd-name fixture stays fatal.
// [TEST-MOD-APPROVED #4334] #4334 [secret count 90 approved by Seth]: the retired map-vendor token is unset, so the real manifest is 90; the 87/91 policy is unchanged and the 91/92 boundary fixtures add synthetic names.
// [TEST-MOD-APPROVED #4599] #4599 [secret count 91 approved by Seth]: ARI_MODEL_KEYS is the 91st name; the real manifest is 91; boundary fixtures prove 91 and 99 pass, 100 fails.
// [TEST-MOD-APPROVED #4847] #4847 [secret count 92 approved by Seth, relayed by the conductor]: OUTREACH_CHANNEL_KEYS is the 92nd governed name; the exact-count assertions follow the governed manifest.
// [TEST-MOD-APPROVED #1643] Seth decided 2026-11-28 in chat that any count below
// Supabase's hard limit of 100 is fine: one ceiling of 99, no dated exceptions.
// The boundary fixtures now prove 90 and 99 pass with no exception, 100 fails,
// and an expired per-secret expires_at still fails.

test("issue #1203 HP-4: target manifest is names-only, complete, and green at 92", () => {
  assert.equal(targetNames.length, 92);
  assert.deepEqual(validateManifest(manifest, exceptionWindowNow), []);
  const result = auditSecretBudget({
    manifest,
    liveNames: targetNames,
    nowMs: exceptionWindowNow,
  });
  assert.equal(result.ok, true);
  assert.equal(result.count, 92);
  assert.equal(result.freeSlots, 8);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.warnings, []);
});

function syntheticRecord(name, expiresAt = null) {
  return {
    name,
    class: "temporary",
    owner: "Synthetic Owner",
    backup_owner: "Synthetic Backup",
    readers: ["synthetic/reader"],
    source_type: "synthetic_fixture",
    rotation_or_review_days: 1,
    expires_at: expiresAt,
    issue: 1643,
    status: "temporary",
    bundle_fields: [],
  };
}

function manifestWithCount(count) {
  const extra = Array.from(
    { length: count - manifest.secrets.length },
    (_, index) => syntheticRecord(`SYNTHETIC_NAME_${String(index + 1).padStart(2, "0")}`),
  );
  const next = { ...manifest, secrets: [...manifest.secrets, ...extra] };
  return { manifest: next, names: next.secrets.map((record) => record.name) };
}

test("issue #1643: 92 and 99 pass with no exception, 100 fails", () => {
  assert.deepEqual(manifest.exceptions, []);
  assert.equal(manifest.policy.normal_ceiling, 99);
  assert.equal(manifest.policy.absolute_ceiling, 99);
  for (const count of [92, 99]) {
    const fixture = manifestWithCount(count);
    assert.equal(fixture.names.length, count);
    const result = auditSecretBudget({
      manifest: fixture.manifest,
      liveNames: fixture.names,
      nowMs: exceptionWindowNow,
    });
    assert.equal(result.ok, true, `count ${count}: ${result.failures.join(",")}`);
    assert.equal(result.count, count);
    assert.equal(result.freeSlots, 100 - count);
    assert.deepEqual(result.warnings, []);
  }
  const atLimit = manifestWithCount(100);
  const hardFail = auditSecretBudget({
    manifest: atLimit.manifest,
    liveNames: atLimit.names,
    nowMs: exceptionWindowNow,
  });
  assert.equal(hardFail.ok, false);
  assert.match(hardFail.failures.join("\n"), /secret_budget_breach:count=100:absolute_ceiling_exceeded/);
});

test("issue #1643: the ceiling is fail-closed below 100 and exceptions stay retired", () => {
  for (const bad of [100, 101, 98.5, "99", null, 0]) {
    const raised = structuredClone(manifest);
    raised.policy.normal_ceiling = bad;
    raised.policy.absolute_ceiling = bad;
    assert.ok(
      validateManifest(raised, exceptionWindowNow).includes("manifest:absolute_ceiling"),
      `ceiling ${bad} must be refused`,
    );
    const result = auditSecretBudget({
      manifest: raised,
      liveNames: targetNames,
      nowMs: exceptionWindowNow,
    });
    assert.equal(result.ok, false);
  }
  const split = structuredClone(manifest);
  split.policy.normal_ceiling = 87;
  assert.ok(validateManifest(split, exceptionWindowNow).includes("manifest:normal_ceiling"));
  const revived = structuredClone(manifest);
  revived.exceptions = [{ issue: 1643, owner: "x", approved_by: "x", expires_at: "2099-01-01T00:00:00Z" }];
  assert.ok(validateManifest(revived, exceptionWindowNow).includes("manifest:exceptions_retired"));
});

test("issue #1643: an expired per-secret expires_at still fails", () => {
  const fixture = manifestWithCount(91);
  const expired = structuredClone(fixture.manifest);
  expired.secrets.push(syntheticRecord("SYNTHETIC_EXPIRED", "2026-11-28T03:40:33Z"));
  const names = expired.secrets.map((record) => record.name);
  const result = auditSecretBudget({ manifest: expired, liveNames: names, nowMs: exceptionWindowNow });
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("SYNTHETIC_EXPIRED:expired"));
  const sites = manifest.secrets.find((record) => record.name === "MINGLA_SITES_SECURITY_JSON");
  assert.equal(sites.expires_at, null);
  assert.equal(sites.rotation_or_review_days, 30);
});
