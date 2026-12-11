import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  auditSecretBudget,
  DEFAULT_MANIFEST,
} from "./audit-supabase-secret-budget.mjs";

const manifest = JSON.parse(readFileSync(DEFAULT_MANIFEST, "utf8"));
const expectedNames = manifest.secrets.map((entry) => entry.name);
const RETIRED_DIRECT_NAMES = [
  "NOTIFICATION_RECIPIENT_HMAC_SECRET",
  "PAYOUT_HOLD_ONBOARD_FLIP",
  "PAYOUT_RELEASE_EXECUTE",
  "SOURCE_REFUNDS_POST_DISABLED",
];
// [TEST-MOD-APPROVED #1770] Written reason: the approved standalone invite
// pepper raised parity to 87; #2830's approved Sites envelope occupies slot 88.
// [TEST-MOD-APPROVED #3980] #3980 [secret count 89 approved by Seth]: SPRINT_ROLLOVER_TOKEN is slot 89.
// [TEST-MOD-APPROVED #3645] The payout-release RAK is the 90th and final slot.
// [TEST-MOD-APPROVED #4276] #4276 [secret count 91 approved by Seth]: GOOGLE_SEEDING_API_KEY is slot 91.
// [TEST-MOD-APPROVED #4334] #4334 [secret count 90 approved by Seth]: the retired map-vendor token is unset on the live project and leaves the manifest; the substitution fixture now drops GOOGLE_SEEDING_API_KEY instead.

// [TEST-MOD-APPROVED #4599] #4599 [secret count 91 approved by Seth]: ARI_MODEL_KEYS is the 91st name; the exact-count assertions follow the governed manifest.
// [TEST-MOD-APPROVED #4847] #4847 [secret count 92 approved by Seth, relayed by the conductor]: OUTREACH_CHANNEL_KEYS is the 92nd governed name; the exact-count assertions follow the governed manifest.
test("issue #1436 adversarial: a same-count direct-name substitution cannot bypass exact-set parity", () => {
  assert.equal(expectedNames.length, 92);

  for (const retiredName of RETIRED_DIRECT_NAMES) {
    const substitutedNames = expectedNames
      .filter((name) => name !== "GOOGLE_SEEDING_API_KEY")
      .concat(retiredName);
    assert.equal(substitutedNames.length, 92);

    const result = auditSecretBudget({
      manifest,
      liveNames: substitutedNames,
      liveAudit: true,
      nowMs: Date.parse("2026-08-03T00:00:00Z"),
    });

    assert.equal(result.ok, false, `${retiredName} substitution must fail`);
    assert.match(result.failures.join("\n"), /GOOGLE_SEEDING_API_KEY:missing_live_name/);
    assert.match(
      result.failures.join("\n"),
      new RegExp(`${retiredName}:unexpected_live_name`),
    );
  }
});
