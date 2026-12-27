/** Append-only source contracts for #3720 H1-H9. */

// MINGLA-INVARIANT: I-3720-HOST-COMMUNITY-PROJECTION | issue #3720 | Host Community reads expose published content plus the caller's own review items, while staff-only notes and identity fields stay outside these projections.

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../../..");
const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), "utf8");

// #4420 took Roadmap, Ideas, Questions and Guides out of the Host app. #4931 took
// Announcements out of Help & Support: they are rows in the notifications list,
// and "What you need to do" is held by notifications/issue_4931_host_list.
describe("#3720 Host Help & Support rebuild", () => {
  test("H1-H2 keep the desktop shell and wide panes", () => {
    const route = read("mingla-business/app/account/support.tsx");
    expect(route).toContain("DesktopCanvas");
    expect(route).not.toMatch(/Account\s+›\s+Help &amp; Support/);
    expect(route).not.toContain("sectionRail");
    expect(route).not.toContain("maxWidth: 760");
    expect(route).not.toContain("AnnouncementsPanel");
    expect(route).not.toContain("community-floating-action");
  });

  test("H3 keeps normal placeholders", () => {
    // #4382: the request inputs moved into the new-request form.
    const support = read("mingla-business/src/components/support/SupportNewRequestForm.tsx");
    expect(support).toMatch(/subjectInput:[\s\S]+letterSpacing: 0/);
  });

  test("H8-H9 keep sign-out confirmation and the new-request hint", () => {
    const account = read("mingla-business/app/(tabs)/account.tsx");
    const support = read("mingla-business/src/components/support/SupportTabPanel.tsx");
    expect(account).toContain('icon="logout"');
    expect(account).toContain("Sign out of Mingla Host on this device?");
    // #4382: the disabled Send explains what is missing, from the new-request form.
    const form = read("mingla-business/src/components/support/SupportNewRequestForm.tsx");
    expect(form).toContain('supportCopy("form.need_summary")');
    expect(support).toContain("SupportNewRequestForm");
  });

  test("Admin authors the action fields; the Host app no longer reads the announcement tables", () => {
    const service = read("mingla-business/src/services/communityService.ts");
    const migration = read("supabase/migrations/20271108073720_issue_3720_host_help_support.sql");
    const admin = read("mingla-admin/src/components/push/PushDrawer.jsx");
    expect(service).not.toContain("community_announcements");
    expect(migration).toContain("issue_3720_admin_upsert_announcement");
    expect(migration).toContain("Independent Host");
    // #4931: Admin's Push page took over writing these; roadmap cards are not linked any more.
    expect(admin).toContain("What they need to do");
    expect(admin).toContain('htmlFor="push-button"');
  });
});
