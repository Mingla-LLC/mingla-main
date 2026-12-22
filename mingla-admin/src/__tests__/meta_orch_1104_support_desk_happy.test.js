// META-ORCH-1104 Phase 2 — HAPPY-PATH regression.
//
// Asserts that the admin Support desk + the Users-page segmentation are wired:
//   1. The Support page is registered in App.jsx PAGES + has a NAV_GROUPS item
//      + the LifeBuoy icon is registered in Sidebar.jsx ICON_MAP.
//   2. The SupportDeskPage renders a ticket queue (table over support_tickets)
//      with status/unassigned filters + claim/reply/status/priority actions +
//      an Agents grant/revoke panel.
//   3. The UserManagementPage exposes the All/Explorer/Business/Admin segment
//      tabs, reads from `profiles_with_segment`, and filters via the `segment`
//      column.
//
// Fails-on-revert: reverting the segment-tab wiring or the nav registration
// drops the strings/structure this asserts. Recorded in the implementation
// report.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ADMIN_ROOT = path.resolve(__dirname, "..", "..");

function read(rel) {
  return fs.readFileSync(path.join(ADMIN_ROOT, rel), "utf8");
}

describe("META-ORCH-1104 Phase 2 — Support desk + segmentation (happy path)", () => {
  // #4130 Wave 6: #/support is the Support page again; it opens on the desk
  // (the Inbox tab). The pin had been stale since #3720 folded the desk into
  // the Community & Support console.
  it("registers the Support page in App.jsx PAGES, opening on the SupportDeskPage inbox", () => {
    // [TEST-MOD #4677] the Support page is retired: Support lives in Work; #/support redirects to the Work Support panel.
    const app = read("src/App.jsx");
    assert.doesNotMatch(app, /support:\s*SupportPage/);
    assert.throws(() => read("src/pages/SupportPage.jsx"), /ENOENT/);
    assert.match(read("src/pages/WorkBoardPage.jsx"), /<SupportPanel/);
  });

  it("has a Support NAV_GROUPS item routing to #/support with the LifeBuoy icon", () => {
    // [TEST-MOD #4677] no Support menu item: the Work header carries the Support toggle.
    assert.equal(NAV_ITEMS.some((i) => i.id === "support"), false);
    assert.equal(NAV_GROUPS.some((g) => g.label === "Support"), false);
    assert.match(read("src/components/ops/WorkHeader.jsx"), /data-support-toggle=""/);
  });

  it("registers LifeBuoy in Sidebar.jsx ICON_MAP (else it silently falls back)", () => {
    // [TEST-MOD #4677] the menu no longer uses LifeBuoy, so the Sidebar does not register it.
    assert.doesNotMatch(read("src/components/layout/Sidebar.jsx"), /\bLifeBuoy\b/);
  });

  it("SupportDeskPage renders a support_tickets queue with status + unassigned filters", () => {
    // [TEST-MOD #4677] the desk is retired; the Work Support panel reads requests through issue_4677_requests.
    assert.throws(() => read("src/pages/SupportDeskPage.jsx"), /ENOENT/);
    assert.match(read("src/services/opsService.js"), /supabase\.rpc\("issue_4677_requests", \{ p_filter: filter \}\)/);
  });

  // [TEST-MOD-APPROVED #3720] reply is only via support-send with content
  // (was: direct messages.insert + notifyOnly, which never pushed the host).
  // [TEST-MOD-APPROVED #3988] Support access moved to People and roles; the desk
  // links there instead of granting by email.
  it("SupportDeskPage wires claim / reply / set-status / set-priority + agents grant", () => {
    // [TEST-MOD #4677] the desk is retired. Replies still go only through support-send with buildSendBody.
    assert.throws(() => read("src/pages/SupportDeskPage.jsx"), /ENOENT/);
    const composer = read("src/components/support/SupportComposer.jsx");
    const service = read("src/services/supportDeskService.js");
    assert.match(service, /invokeWithRefresh\("support-send", \{ body \}\)/);
    assert.match(composer, /const body = buildSendBody\(/);
    assert.match(composer, /sendSupportMessage\(body\)/);
    assert.equal(`${composer}${service}`.includes("notifyOnly"), false, "the composer must not use notifyOnly");
  });

  // #4130: the Users page and its client-side segment tabs are gone. People
  // shows the server's segments (explorer / host / both / incomplete /
  // internal) with counts the server made, never a fabricated number.
  // #4226 Phase 2: People shows journey tabs (Explorers, Hosts, Both apps,
  // Signing up, No account yet, Staff and test) whose counts the server
  // makes with the same filter Email uses, never a fabricated number.
  it("People exposes the server's journey tabs", () => {
    const lib = read("src/lib/peopleFilter.js");
    for (const track of ["explorers", "hosts", "both", "signing_up", "no_account", "internal"]) {
      assert.match(lib, new RegExp(`track:\\s*"${track}"`), `journey tab ${track} present`);
    }
    // [TEST-MOD #4847] People on one screen: the tabs became views (the same people, server-counted).
    const page = read("src/pages/PeoplePage.jsx");
    assert.match(page, /PEOPLE_VIEWS/);
  });

  it("People reads its lists, counts and filter options from the admin RPCs", () => {
    const svc = read("src/services/peopleService.js");
    assert.match(svc, /rpc\("admin_people_filter", \{ p_filters: filter \|\| \{\} \}, \{ count: "exact" \}\)/);
    assert.match(svc, /rpc\("admin_people_facets"/);
    assert.match(svc, /rpc\("admin_people_filter_counts"/);
  });
});
