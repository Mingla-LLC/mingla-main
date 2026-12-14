import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8");
const manifest = JSON.parse(read("supabase/secrets.manifest.json"));
const FIELD = "BRAND_PERSON_ERASURE_CHALLENGE_SECRET";
const READER = "supabase/functions/support-brand-person-erasure/erasureContract.ts";
const EXPECTED_READERS = [
  "supabase/functions/_shared/adAppReadinessProviders/appsflyer.ts",
  // #4238 W1-1: the conversion fire names the consumer CAPI token fields
  // (META_CAPI_ACCESS_TOKEN, SNAPCHAT_CAPI_TOKEN, TIKTOK_EVENTS_ACCESS_TOKEN,
  // REDDIT_ADS_CAPI_TOKEN) it resolves by default; it adds no secret name.
  "supabase/functions/_shared/adConversionFire.ts",
  "supabase/functions/_shared/capiTokens.ts",
  // [TEST-MOD-APPROVED #4182] Creator review media reads Bunny provider
  // values from the existing governed bundle; it adds no top-level secret.
  "supabase/functions/_shared/creatorMedia.ts",
  "supabase/functions/_shared/governedAdSecret.ts",
  "supabase/functions/_shared/notificationRecipientHmac.ts",
  "supabase/functions/_shared/oneSignalEventStreamAuth.ts",
  "supabase/functions/_shared/sourceRefundAttentionToken.ts",
  "supabase/functions/_shared/sourceRefundNotificationRecipient.ts",
  // #3392 — the venue booking manage-link key ring reader.
  "supabase/functions/_shared/venueReservationManageToken.ts",
  "supabase/functions/admin-ad-app-readiness/index.ts",
  // [TEST-MOD-APPROVED #4137] Admin Blog reads the existing governed
  // revalidation authority from the shared bundle; it adds no secret name.
  "supabase/functions/admin-blog/index.ts",
  "supabase/functions/admin-blog/model.ts",
  "supabase/functions/attendance-claim-backfill/index.ts",
  "supabase/functions/attendance-claim-link/index.ts",
  "supabase/functions/claim-attendance/index.ts",
  "supabase/functions/competitor-intel-worker/index.ts",
  "supabase/functions/notify-dispatch/index.ts",
  "supabase/functions/notify-outbox-drain/index.ts",
  "supabase/functions/onesignal-event-stream/index.ts",
  "supabase/functions/resend-webhook/index.ts",
  "supabase/functions/source-refund-attention/index.ts",
  READER,
  "supabase/functions/ticket-confirmation-dispatch/index.ts",
];
const EXPECTED_FIELDS = [
  ["APPSFLYER_API_V2_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  ["ATTENDANCE_CLAIM_PEPPER", "Platform Security", "secure_vault"],
  [FIELD, "Platform Security", "secure_vault"],
  // [TEST-MOD-APPROVED #4182] Bunny provider values stay inside the existing
  // governed bundle so the 90-name ceiling and #1772 authority are unchanged.
  ["CREATOR_BUNNY_ACCOUNT_API_KEY", "Media Engineering", "provider_dashboard_and_secure_vault"],
  ["CREATOR_BUNNY_STORAGE_CAP_BYTES", "Media Engineering", "capacity_policy"],
  ["CREATOR_BUNNY_STREAM_API_KEY", "Media Engineering", "provider_dashboard_and_secure_vault"],
  ["CREATOR_BUNNY_STREAM_CDN_HOSTNAME", "Media Engineering", "provider_dashboard"],
  ["CREATOR_BUNNY_STREAM_LIBRARY_ID", "Media Engineering", "provider_dashboard"],
  ["CREATOR_BUNNY_STREAM_TOKEN_KEY", "Media Engineering", "provider_dashboard_and_secure_vault"],
  ["CREATOR_BUNNY_STREAM_WEBHOOK_KEY", "Media Engineering", "provider_dashboard_and_secure_vault"],
  ["CREATOR_BUNNY_TRAFFIC_CAP_BYTES", "Media Engineering", "capacity_policy"],
  // [TEST-MOD-APPROVED #4137] Existing AD_CONVERSION_TOKENS envelope field
  // used by the two Admin Blog readers above; no top-level secret is added.
  ["MARKETING_REVALIDATE_SECRET", "Marketing Engineering", "secure_vault"],
  // #4238 W1-1: the four consumer CAPI tokens are declared bundle fields so a
  // governed rewrite that drops one is refused; no top-level secret is added.
  ["META_CAPI_ACCESS_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  ["META_COMPETITOR_ACCESS_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  ["META_COMPETITOR_IG_USER_ID", "Growth Engineering", "provider_dashboard"],
  ["NOTIFICATION_RECIPIENT_HMAC_SECRET", "Messaging Engineering", "secure_vault"],
  ["ONESIGNAL_EVENT_STREAM_TOKEN_CURRENT", "Messaging Engineering", "secure_vault"],
  ["ONESIGNAL_EVENT_STREAM_TOKEN_PREVIOUS", "Messaging Engineering", "secure_vault"],
  ["REDDIT_ADS_CAPI_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  ["RESEND_WEBHOOK_SECRET", "Messaging Security", "secure_vault"],
  ["SNAPCHAT_CAPI_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  ["SOURCE_REFUND_ATTENTION_IP_CURRENT_KEY_B64", "Platform Security", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_IP_CURRENT_KID", "Platform Security", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_IP_PREVIOUS_KEY_B64", "Platform Security", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_IP_PREVIOUS_KID", "Platform Security", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_TOKEN_CURRENT_KEY_B64", "Payments Engineering", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_TOKEN_CURRENT_KID", "Payments Engineering", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_TOKEN_PREVIOUS_KEY_B64", "Payments Engineering", "secure_vault"],
  ["SOURCE_REFUND_ATTENTION_TOKEN_PREVIOUS_KID", "Payments Engineering", "secure_vault"],
  ["SOURCE_REFUND_NOTIFICATION_RECIPIENT_CURRENT_KEY_B64", "Messaging Engineering", "secure_vault"],
  ["SOURCE_REFUND_NOTIFICATION_RECIPIENT_CURRENT_KID", "Messaging Engineering", "secure_vault"],
  ["SOURCE_REFUND_NOTIFICATION_RECIPIENT_PREVIOUS_KEY_B64", "Messaging Engineering", "secure_vault"],
  ["SOURCE_REFUND_NOTIFICATION_RECIPIENT_PREVIOUS_KID", "Messaging Engineering", "secure_vault"],
  ["TIKTOK_EVENTS_ACCESS_TOKEN", "Growth Engineering", "provider_dashboard_and_secure_vault"],
  // #3392 — four envelope fields; no new secret name.
  ["VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KEY_B64", "Payments Engineering", "secure_vault"],
  ["VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KID", "Payments Engineering", "secure_vault"],
  ["VENUE_RESERVATION_MANAGE_TOKEN_PREVIOUS_KEY_B64", "Payments Engineering", "secure_vault"],
  ["VENUE_RESERVATION_MANAGE_TOKEN_PREVIOUS_KID", "Payments Engineering", "secure_vault"],
].map(([name, owner, source_type]) => ({ name, owner, source_type }));

// [TEST-MOD-APPROVED #2830] — Sites appends the approved slot-88 bundled
// security envelope; #1772's erasure field, reader, and ordering remain intact.
// [TEST-MOD-APPROVED #3980] #3980 [secret count 89 approved by Seth]: SPRINT_ROLLOVER_TOKEN is the 89th
// top-level name; the AD envelope and #1772's field are untouched.
// [TEST-MOD-APPROVED #3645] The payout-release RAK is the 90th name; the AD
// envelope and #1772 field remain byte-for-byte unchanged.
// [TEST-MOD-APPROVED #4137] Admin Blog adds two governed-bundle readers while
// preserving all 90 top-level names and every #1772 field and ordering guarantee.
// [TEST-MOD-APPROVED #4182] Creator review media adds one governed-bundle reader
// and eight Bunny fields while preserving the 90-name ceiling and #1772 field.
// [TEST-MOD-APPROVED #4276] #4276 [secret count 91 approved by Seth]: GOOGLE_SEEDING_API_KEY is the
// 91st top-level name; the AD envelope and #1772 field remain byte-for-byte unchanged.
// [TEST-MOD-APPROVED #4334] #4334 [secret count 90 approved by Seth]: the retired map-vendor token
// leaves the top-level names (pinned digest re-derived); the AD envelope and #1772 field are unchanged.
// [TEST-MOD-APPROVED #4599] #4599 [secret count 91 approved by Seth]: ARI_MODEL_KEYS is the 91st name;
// [TEST-MOD-APPROVED #4847] #4847 [secret count 92 approved by Seth, relayed by the conductor]: OUTREACH_CHANNEL_KEYS is the 92nd governed name; the exact-count assertions follow the governed manifest.
// the pinned digest is re-derived and the AD envelope and #1772 field are unchanged.
test("#1772 keeps the exact governed 92-name envelope with no direct erasure secret", () => {
  const names = manifest.secrets.map((entry) => entry.name);
  assert.equal(names.length, 92);
  assert.equal(
    crypto.createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "0f82a455413279d8463cd18efafd42fdbdd328f5500291a3fb0da6c4afb300b2",
  );
  assert.equal(manifest.rollout.expected_user_managed_count, 92);
  // [TEST-MOD-APPROVED #1643] the #2830 dated exception expired and the mechanism is retired.
  assert.deepEqual(manifest.exceptions, []);
  assert.equal(names.includes(FIELD), false);
  assert.equal(manifest.rollout.legacy_names.includes(FIELD), false);
  assert.equal(manifest.rollout.pending_bundle_names.includes(FIELD), false);
});

test("#1772 keeps exact reader and field ordering through the authorized #2241 successors", () => {
  const envelope = manifest.secrets.find((entry) => entry.name === "AD_CONVERSION_TOKENS");
  assert.ok(envelope);
  assert.deepEqual(envelope.readers, EXPECTED_READERS);
  assert.equal(envelope.readers.filter((value) => value === READER).length, 1);
  assert.deepEqual(envelope.bundle_fields, EXPECTED_FIELDS);
  assert.equal(envelope.bundle_fields.filter((value) => value.name === FIELD).length, 1);
});

test("#1772 resolver accepts only canonical standard Base64 decoding to 32–64 bytes", () => {
  const contractUrl = pathToFileURL(path.join(ROOT, READER)).href;
  const program = `
    import { resolveErasureChallengeKey } from ${JSON.stringify(contractUrl)};
    const field = ${JSON.stringify(FIELD)};
    const encode = (bytes) => btoa(String.fromCharCode(...bytes));
    const resolve = (value) => resolveErasureChallengeKey((name) =>
      name === "AD_CONVERSION_TOKENS" ? value : undefined
    );
    const pass = (size) => {
      const bytes = new Uint8Array(size).map((_, index) => (index * 17 + 3) % 256);
      const actual = resolve(JSON.stringify({ [field]: encode(bytes) }));
      if (actual.length !== bytes.length || actual.some((value, index) => value !== bytes[index])) {
        throw new Error("byte_mismatch");
      }
    };
    const fail = (bundle) => {
      try { resolve(bundle); } catch (error) {
        if (error?.code === "erasure_temporarily_unavailable" && error?.message === "erasure_temporarily_unavailable") return;
        throw new Error("unsafe_error_contract");
      }
      throw new Error("accepted_invalid_secret");
    };
    pass(32);
    pass(64);
    for (const size of [31, 65]) fail(JSON.stringify({ [field]: encode(new Uint8Array(size)) }));
    const canonical = encode(new Uint8Array(32));
    fail(JSON.stringify({ [field]: " " + canonical }));
    fail(JSON.stringify({ [field]: canonical + "\\n" }));
    fail(JSON.stringify({ [field]: "-" + canonical.slice(1) }));
    fail(JSON.stringify({ [field]: canonical.slice(0, -2) + "B=" }));
    fail(JSON.stringify({ [field]: canonical.slice(0, -1) + "!" }));
    fail(JSON.stringify({}));
    fail(JSON.stringify({ [field]: 1 }));
    fail("not json");
    fail(JSON.stringify([]));
    fail(JSON.stringify({ [field]: canonical, padding: "x".repeat(49 * 1024) }));
    console.log("resolver-contract-pass");
  `;
  const result = spawnSync("deno", ["eval", program], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || "Deno resolver contract failed");
  assert.equal(result.stdout.trim(), "resolver-contract-pass");
});

test("#1772 sole bundle reader and fail-closed handler ordering precede every side effect", () => {
  const contract = read(READER);
  const handler = read("supabase/functions/support-brand-person-erasure/index.ts");
  assert.equal((contract.match(/Deno\.env\.get\(/g) ?? []).length, 1);
  assert.match(contract, /Deno\.env\.get\(name\)/);
  assert.doesNotMatch(contract, /Deno\.env\.get\(["']BRAND_PERSON_ERASURE_CHALLENGE_SECRET["']\)/);
  assert.doesNotMatch(handler, /Deno\.env\.get\(["']BRAND_PERSON_ERASURE_CHALLENGE_SECRET["']\)/);

  const create = handler.slice(
    handler.indexOf('if (body.action === "create_challenge")'),
    handler.indexOf('if (body.action === "execute")'),
  );
  const createResolve = create.indexOf("key = deps.resolveKey()");
  assert.ok(createResolve > create.indexOf("exactKeys(body"));
  for (const effect of ["deps.randomUuid()", "deps.randomCode()", "deps.hash(", "await deps.rpc(", "await deps.sendEmail(", "await deps.sendSms("]) {
    assert.ok(createResolve < create.indexOf(effect), `create must resolve before ${effect}`);
  }

  const execute = handler.slice(handler.indexOf('if (body.action === "execute")'));
  const executeResolve = execute.indexOf("key = deps.resolveKey()");
  assert.ok(executeResolve > execute.indexOf("exactKeys(body"));
  for (const effect of ["deps.hash(", "await deps.rpc("]) {
    assert.ok(executeResolve < execute.indexOf(effect), `execute must resolve before ${effect}`);
  }
  assert.match(handler, /errorResponse\(req, "erasure_temporarily_unavailable", 503\)/);
  assert.match(handler, /"Cache-Control": "no-store"/);
  assert.doesNotMatch(handler, /response\([^)]*(?:destination|codeHash|verificationHash|keyBytes)/s);
});

test("#1772 existing provider executes the Node proof before both happy Deno suites", () => {
  const workflow = read(".github/workflows/supabase-migrations-and-stripe-deno.yml");
  const nodeCommand = "node --test scripts/secrets/issue_1772_brand_person_erasure_secret.test.mjs";
  const erasureDeno = "supabase/functions/support-brand-person-erasure/issue_1772_non_user_erasure.happy.test.ts";
  const workerDeno = "supabase/functions/brand-person-ingest-worker/issue_1772_erasure_tombstone.happy.test.ts";
  assert.ok(workflow.indexOf(nodeCommand) >= 0);
  assert.ok(workflow.indexOf(nodeCommand) < workflow.indexOf(erasureDeno));
  assert.ok(workflow.indexOf(nodeCommand) < workflow.indexOf(workerDeno));
});
