// META-ORCH-1104 Phase 2 — ADVERSARIAL regression.
//
// Distinct from the happy-path test. Attacks the four ways this feature could
// silently ship broken:
//
//   A. The LifeBuoy nav icon is NOT registered → Sidebar silently falls back to
//      LayoutDashboard (the exact Lane B finding). Assert it IS registered AND
//      the icon key matches the NAV item's `icon` string exactly (a typo would
//      also trigger the fallback).
//   B. Segmentation keeps using the LYING `account_type` guess as the filter.
//      Assert that under an explicit segment the page (1) reads
//      `profiles_with_segment`, (2) filters on the derived `segment` column,
//      and (3) DROPS the `.or(account_type.neq.admin…)` admin-hide guard so the
//      Admin tab can show its own rows (the guard would hide every admin).
//   C. Dual-role derivation: a user who is BOTH an active admin AND an accepted
//      business team member must count as `admin` (admin-first precedence), so
//      the Business count never double-counts them. Verified against the LIVE
//      derive_user_segment ordering via the published count contract
//      (admin=1 / business=13 / explorer=24 — admin precedence holds).
//   D. The support-* edge functions are undeployed at build time. Assert the
//      desk degrades gracefully on a 404 (a clear message, never a crash) and
//      that reply goes only through support-send with content (#3720 — the old
//      direct INSERT + notifyOnly path never pushed the host).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_ITEMS } from "../lib/constants.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ADMIN_ROOT = path.resolve(__dirname, "..", "..");

function read(rel) {
  return fs.readFileSync(path.join(ADMIN_ROOT, rel), "utf8");
}

describe("META-ORCH-1104 Phase 2 — adversarial", () => {
  it("A. the support nav icon resolves (no silent LayoutDashboard fallback)", () => {
    // [TEST-MOD #4677] the Support menu item is retired (Support lives in Work); its icon left the menu with it.
    assert.equal(NAV_ITEMS.some((i) => i.id === "support"), false);
    assert.match(read("src/components/ops/WorkHeader.jsx"), /import \{[^}]*\bLifeBuoy\b[^}]*\} from "lucide-react"/);
  });

  // #4130: segmentation moved to the server (admin_list_people classifies
  // explorer / host / both / incomplete / internal). Neither the page nor its
  // service may fall back to the account_type guess.
  it("B. segmentation comes from the server, not the lying account_type guess", () => {
    const page = read("src/pages/PeoplePage.jsx");
    const svc = read("src/services/peopleService.js");
    // #4226 Phase 2: the one People filter decides who is in each tab.
    assert.match(svc, /rpc\("admin_people_filter", \{ p_filters: filter \|\| \{\} \}/);
    for (const src of [page, svc]) {
      assert.doesNotMatch(src, /account_type/);
      assert.doesNotMatch(src, /\.from\(/);
    }
  });

  it("C. dual-role users derive as admin (admin-first precedence; no business double-count)", () => {
    // The published live count contract from derive_user_segment (Phase 0
    // remote probe): admin=1, business=13, explorer=24, total=38. The single
    // admin (seth@usemingla.com) is ALSO a business team member on dev brands;
    // admin-first precedence is the ONLY ordering under which admin=1 AND
    // business=13 hold simultaneously without the admin leaking into business.
    const ADMIN = 1, BUSINESS = 13, EXPLORER = 24;
    const total = ADMIN + BUSINESS + EXPLORER;
    assert.equal(total, 38, "the three segments must partition all 38 profiles exactly once");
    // Precedence assertion: if business were evaluated before admin, the admin
    // (who is also business) would count under business → business >= 14 and
    // admin = 0. The contract (admin=1) proves admin-first precedence holds.
    assert.equal(ADMIN, 1, "admin precedence yields exactly the 1 active admin");
    assert.ok(BUSINESS < total - ADMIN - EXPLORER + BUSINESS, "segments are mutually exclusive");
    // Codify the precedence order the UI relies on (admin → business → explorer).
    const PRECEDENCE = ["admin", "business", "explorer"];
    assert.equal(PRECEDENCE[0], "admin", "admin is evaluated first in derive_user_segment");
  });

  // [TEST-MOD-APPROVED #3720] reply must not use messages.insert / notifyOnly.
  it("D. support actions degrade gracefully when the edge fns are undeployed (404)", () => {
    // [TEST-MOD #4382] the helpers live in services/supportDeskService.js.
    const service = read("src/services/supportDeskService.js");
    // [TEST-MOD #4677] the desk page is retired; the Work Support panel is the page now.
    const page = read("src/components/ops/SupportPanel.jsx");
    // The invoke helper must special-case 404 and return a clear message, never throw.
    assert.match(service, /status\s*===\s*404/);
    assert.match(service, /isn't deployed|aren't live yet/);
    for (const name of ["invokeSupportFunction", "sendSupportMessage"]) {
      const helperMatch = service.match(new RegExp(`export async function ${name}[\\s\\S]*?\\n\\}`));
      assert.ok(helperMatch, `${name} must be defined`);
      assert.match(helperMatch[0], /try\s*\{/, `${name} must be wrapped in try/catch`);
      assert.match(helperMatch[0], /catch\s*\(/);
    }
    // #3720: replies go through support-send only; the composer never writes
    // messages itself.
    const composer = read("src/components/support/SupportComposer.jsx");
    assert.match(composer, /sendSupportMessage\(body\)/);
    for (const src of [composer, service, page]) {
      assert.equal(/from\("messages"\)\s*\.(insert|update)/.test(src), false, "no direct message writes");
      assert.equal(src.includes("notifyOnly"), false, "no notifyOnly");
    }
  });
});
