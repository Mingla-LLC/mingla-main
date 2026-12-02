// #3720 Phase 0 Slice C — grant-by-email + session refresh (happy).
//
// Pins: Support desk invokeSupportFn uses invokeWithRefresh; grant sends email;
// Sign in again CTA on sessionExpired; EmailPage retries 401 once.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ADMIN_ROOT = path.resolve(__dirname, "..", "..");

function read(rel) {
  return fs.readFileSync(path.join(ADMIN_ROOT, rel), "utf8");
}

describe("#3720 support grant + session (happy)", () => {
  // [TEST-MOD #4382] the support-* invoke helpers moved into
  // services/supportDeskService.js (invokeSupportFunction, sendSupportMessage).
  it("invokeSupportFunction uses invokeWithRefresh and surfaces sessionExpired", () => {
    // [TEST-MOD #4677] the desk is retired; the Work Support panel says when a session ended.
    const page = read("src/components/ops/SupportPanel.jsx");
    const service = read("src/services/supportDeskService.js");
    const helper = service.match(/export async function invokeSupportFunction[\s\S]*?\n\}/);
    assert.ok(helper, "invokeSupportFunction must exist");
    assert.match(helper[0], /invokeWithRefresh\(/);
    assert.equal(helper[0].includes("supabase.functions.invoke"), false);
    assert.match(helper[0], /sessionExpired:\s*true/);
    assert.match(helper[0], /isSessionExpiredError/);
    assert.match(page, /Sign in again/);
    assert.match(page, /onSessionExpired=\{/);
  });

  // [TEST-MOD-APPROVED #3988] Grant/revoke by email left the desk; Support is
  // set per teammate in People and roles, which the desk links to.
  it("the desk links Admins to People and roles instead of granting by email", () => {
    // [TEST-MOD #4677] support roles are set in Company > Team and roles, per
    // teammate, through issue_3988_set_permissions; nothing grants by email.
    const page = read("src/pages/AdminPage.jsx");
    assert.equal(/const handleGrant|const handleRevoke|support-grant-staff/.test(page), false);
    assert.match(page, /setPeoplePermissions\(\{ userId: row\.user_id, role: value \}\)/);
  });

  it("EmailPage callEdgeFunction retries once on 401 then SessionExpiredError", () => {
    const page = read("src/pages/EmailPage.jsx");
    // #4383: the client moved to services/adminSendEmailService.js (one owner).
    assert.match(page, /import \{ callEdgeFunction \} from "\.\.\/services\/adminSendEmailService";/);
    const call = read("src/services/adminSendEmailService.js").match(/async function callEdgeFunction[\s\S]*?\n\}/);
    assert.ok(call, "callEdgeFunction must exist");
    assert.match(call[0], /response\.status === 401/);
    assert.match(call[0], /refreshSession/);
    assert.match(call[0], /retried/);
    assert.match(call[0], /SessionExpiredError/);
    assert.match(page, /Sign in again/);
  });
});
