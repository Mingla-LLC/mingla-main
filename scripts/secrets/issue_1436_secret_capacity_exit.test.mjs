import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  auditSecretBudget,
  DEFAULT_MANIFEST,
  validateManifest,
} from "./audit-supabase-secret-budget.mjs";

const manifest = JSON.parse(readFileSync(DEFAULT_MANIFEST, "utf8"));
const RETIRED_DIRECT_NAMES = [
  "CONTENT_SHARE_V1_CREATE_ENABLED",
  "NOTIFICATION_RECIPIENT_HMAC_SECRET",
  "PAYOUT_HOLD_ONBOARD_FLIP",
  "PAYOUT_RELEASE_EXECUTE",
  "SOURCE_REFUNDS_POST_DISABLED",
];
const PAYMENT_FIELDS = [
  "payout_hold_onboard_flip",
  "payout_release_execute",
  "source_refunds_post_disabled",
];
// [TEST-MOD-APPROVED #1770] Written reason: Seth authorized the standalone
// offering-invite token pepper. #2830's separately founder-approved bounded
// credential envelope occupies slot 88 under the unchanged 87/90 policy.
// [TEST-MOD-APPROVED #3980] #3980 [secret count 89 approved by Seth]: SPRINT_ROLLOVER_TOKEN occupies
// slot 89 under the same unchanged 87/90 policy and #2830 exception.
// [TEST-MOD-APPROVED #3645] The payout-release RAK occupies the founder-approved
// 90th and final absolute-ceiling slot.
// [TEST-MOD-APPROVED #4276] #4276 [secret count 91 approved by Seth]: GOOGLE_SEEDING_API_KEY occupies
// slot 91; the absolute ceiling moves 90 -> 91 and the normal ceiling stays 87.
// [TEST-MOD-APPROVED #4334] #4334 [secret count 90 approved by Seth]: the retired map-vendor token is unset, so the manifest is exactly 90 under the unchanged 87/91 ceilings.

// [TEST-MOD-APPROVED #4599] #4599 [secret count 91 approved by Seth]: ARI_MODEL_KEYS is the 91st name; the exact-count assertions follow the governed manifest.
// [TEST-MOD-APPROVED #4847] #4847 [secret count 92 approved by Seth, relayed by the conductor]: OUTREACH_CHANNEL_KEYS is the 92nd governed name; the exact-count assertions follow the governed manifest.

function record(name) {
  return manifest.secrets.find((entry) => entry.name === name);
}

test("issue #1436: final manifest is exactly 92 unique names", () => {
  const names = manifest.secrets.map((entry) => entry.name);
  assert.equal(manifest.rollout.live_audit_mode, "enforced");
  assert.equal(manifest.rollout.transition_stage, "complete");
  assert.equal(manifest.rollout.expected_user_managed_count, 92);
  // [TEST-MOD-APPROVED #1643] Seth decided 2026-11-28: one 99-name ceiling, no exceptions.
  assert.equal(manifest.policy.normal_ceiling, 99);
  assert.equal(manifest.policy.absolute_ceiling, 99);
  assert.equal(names.length, 92);
  assert.equal(new Set(names).size, 92);
  assert.deepEqual(manifest.exceptions, []);
  for (const name of RETIRED_DIRECT_NAMES) {
    assert.equal(names.includes(name), false, `${name} must remain absent`);
  }
  assert.deepEqual(validateManifest(manifest), []);
});

test("issue #1770: offering invite pepper is standalone and exactly scoped", () => {
  const pepper = record("OFFERING_INVITE_TOKEN_PEPPER");
  assert.ok(pepper);
  assert.equal(pepper.class, "cryptographic_secret");
  assert.equal(pepper.owner, "Platform Security");
  assert.equal(pepper.source_type, "secure_vault");
  assert.equal(pepper.issue, 1770);
  assert.deepEqual(pepper.readers, [
    "supabase/functions/_shared/offeringInviteToken.ts",
    "supabase/functions/marketing-send/index.ts",
    "supabase/functions/offering-invite-dispatch/index.ts",
  ]);
  assert.deepEqual(pepper.bundle_fields, []);
});

test("issue #1808: content-share creation authority is bundled and the direct name is retired", () => {
  const runtime = record("MINGLA_RUNTIME_CONFIG_JSON");
  assert.ok(runtime);
  assert.equal(
    runtime.bundle_fields.some((entry) =>
      entry.name === "content_share_v1_create_enabled" &&
      entry.owner === "Platform Engineering" &&
      entry.source_type === "approved_feature_operating_record"
    ),
    true,
  );
  assert.equal(
    manifest.secrets.some((entry) =>
      entry.name === "CONTENT_SHARE_V1_CREATE_ENABLED"
    ),
    false,
  );
});

test("issue #1436: the two existing bundles own all four retired authorities", () => {
  const delivery = record("MINGLA_DELIVERY_FLAGS_JSON");
  const conversion = record("AD_CONVERSION_TOKENS");
  assert.ok(delivery);
  assert.ok(conversion);

  const deliveryFields = new Set(
    delivery.bundle_fields.map((entry) => entry.name),
  );
  for (const field of PAYMENT_FIELDS) assert.equal(deliveryFields.has(field), true);
  for (
    const reader of [
      "supabase/functions/_shared/secretBundle.ts",
      "supabase/functions/_shared/sourceRefundControlPlane.ts",
      "supabase/functions/brand-stripe-onboard/index.ts",
      "supabase/functions/payout-release-sweep/index.ts",
    ]
  ) {
    assert.equal(delivery.readers.includes(reader), true);
  }

  assert.equal(
    conversion.bundle_fields.some((entry) =>
      entry.name === "NOTIFICATION_RECIPIENT_HMAC_SECRET" &&
      entry.owner === "Messaging Engineering" &&
      entry.source_type === "secure_vault"
    ),
    true,
  );
  for (
    const reader of [
      "supabase/functions/_shared/notificationRecipientHmac.ts",
      "supabase/functions/notify-dispatch/index.ts",
    ]
  ) {
    assert.equal(conversion.readers.includes(reader), true);
  }
});

test("issue #1436: exact live-set parity passes and any retired direct-name return fails closed", () => {
  const names = manifest.secrets.map((entry) => entry.name);
  const exact = auditSecretBudget({
    manifest,
    liveNames: names,
    liveAudit: true,
    nowMs: Date.parse("2026-08-03T00:00:00Z"),
  });
  assert.equal(exact.ok, true);
  assert.equal(exact.count, 92);

  for (const retired of RETIRED_DIRECT_NAMES) {
    const restored = auditSecretBudget({
      manifest,
      liveNames: [...names, retired],
      liveAudit: true,
      nowMs: Date.parse("2026-08-03T00:00:00Z"),
    });
    assert.equal(restored.ok, false);
    assert.match(restored.failures.join("\n"), /unexpected_live_name/);
    assert.doesNotMatch(restored.failures.join("\n"), /absolute_ceiling_exceeded/);
  }
});
