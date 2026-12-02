import {
  assert,
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  groupPeople,
  initialRoleChoice,
  permissionsErrorMessage,
  roleChoiceDoes,
  roleLabel,
  ROLE_CHOICES,
} from "../lib/peopleAndRoles.js";
import {
  TEAM_INVITE_FUNCTION,
  TEAM_INVITE_ROLE_OPTIONS,
  sendTeamInvite,
  teamInviteErrorMessage,
} from "../lib/teamInvite.js";
import { NOT_ON_SUPPORT_ROSTER_MESSAGE } from "../lib/supportAvailability.js";

// #3988 — People and roles: one Community & Support role per teammate, set by
// an Owner or Admin; the invite is the real team invite.

const read = (relative: string) => Deno.readTextFile(new URL(`../${relative}`, import.meta.url));

Deno.test("one role control: Off, Support teammate, Support lead", () => {
  assertEquals(ROLE_CHOICES.map((c) => c.id), ["off", "teammate", "lead"]);
  assertEquals(ROLE_CHOICES.map((c) => c.label), ["Off", "Support teammate", "Support lead"]);
  assert(roleChoiceDoes("teammate").includes("Moderation queue"));
  assert(roleChoiceDoes("teammate").includes("Tickets and live chats"));
  assert(roleChoiceDoes("lead").includes("Approve support → product work"));
  assertEquals(roleChoiceDoes("off"), []);
  assertEquals(roleLabel({ role: "included_rota" }), "Included · on rota");
  assertEquals(roleLabel({ role: "teammate" }), "Support teammate");
  assertEquals(initialRoleChoice({ role: "lead" }), "lead");
  assertEquals(initialRoleChoice({ role: "included" }), "off");
});

Deno.test("people are grouped into Team, Invited and Not on the team", () => {
  const groups = groupPeople([
    { email: "a", team_status: "active", effective: true },
    { email: "b", team_status: "invited", effective: true },
    { email: "c", team_status: "none", effective: false },
    { email: "d", team_status: "active", effective: true },
  ]);
  assertEquals(groups.team.map((r) => r.email), ["a", "d"]);
  assertEquals(groups.invited.map((r) => r.email), ["b"]);
  assertEquals(groups.former.map((r) => r.email), ["c"]);
});

Deno.test("save errors are plain words keyed on the server code", () => {
  assertEquals(permissionsErrorMessage({ message: "not_on_team" }), "They're not on the Mingla team. Invite them first.");
  assertEquals(permissionsErrorMessage({ message: "not_authorized" }), "Only Owners and Admins can change permissions.");
  assertEquals(permissionsErrorMessage(new Error("Failed to fetch")), "Couldn't save. Check your connection and try again.");
  assertEquals(permissionsErrorMessage({ message: "JWT expired" }), "Sign in again");
});

Deno.test("Invite teammate sends the real team invite and never throws", async () => {
  assertEquals(TEAM_INVITE_FUNCTION, "admin-team-invite");
  assertEquals(TEAM_INVITE_ROLE_OPTIONS.map((o) => o.id), ["growth", "admin", "partner"]);
  const calls: Array<[string, unknown]> = [];
  const invoke = (data: unknown, error: unknown = null) => (fn: string, options: unknown) => {
    calls.push([fn, options]);
    return Promise.resolve({ data, error });
  };
  assertEquals(
    await sendTeamInvite(invoke({ ok: true, email_sent: true }), { email: " New@Example.com ", role: "growth" }),
    { outcome: "sent", email: "new@example.com" },
  );
  assertEquals(calls, [["admin-team-invite", { body: { email: "new@example.com", role: "growth" } }]]);
  assertEquals((await sendTeamInvite(invoke({ ok: false, code: "forbidden" }), { email: "x@y.co", role: "admin" })).outcome, "refused");
  assertEquals((await sendTeamInvite(invoke(null, { context: { status: 401 } }), { email: "x@y.co", role: "admin" })).outcome, "session");
  assertEquals((await sendTeamInvite(() => Promise.reject(new Error("offline")), { email: "x@y.co", role: "admin" })).outcome, "unreachable");
  const before = calls.length;
  assertEquals((await sendTeamInvite(invoke({ ok: true }), { email: "not-an-email", role: "growth" })).outcome, "refused");
  assertEquals(calls.length, before, "an invalid address never reaches the server");
  assertEquals(teamInviteErrorMessage({ outcome: "refused", code: "forbidden" }), "Only the Owner can invite new teammates.");
});

// [TEST-MOD #4677] People and roles (TeamRolesPanel on the Support page) is
// retired: support roles are set in Company > Team and roles, per person,
// through the same #3988 RPCs. Invites stay the Team and roles invite.
Deno.test("People and roles reads and writes only through the #3988 RPCs", async () => {
  const [page, service] = await Promise.all([read("pages/AdminPage.jsx"), read("services/communityService.js")]);
  assertEquals(/profiles_with_segment|\.ilike\(|setCommunityStaff|listAdminTeamRoster/.test(page), false);
  // The support choices are None, Support agent and Support lead: no bare human "Agent" role
  // (Team and roles' own Agent column is the connected AI agent).
  assertEquals(/label: "Agent"|value: "agent"/.test(await read("lib/supportRoles.js")), false, "no human Agent role");
  assertMatch(page, /role="radiogroup" aria-labelledby=\{`support-role-\$\{email\}`\}/);
  assertMatch(page, /listPeopleAndPermissions\(\)/);
  assertMatch(page, /setPeoplePermissions\(\{ userId: row\.user_id, role: value \}\)/);
  assertMatch(service, /rpc\("issue_3988_admin_people"\)/);
  assertMatch(service, /rpc\("issue_3988_set_permissions", \{\s*p_user_id: userId,\s*p_role: role,/);
  assertEquals((await read("components/community/TeamRolesPanel.jsx").catch(() => null)), null, "the panel is gone");
});

Deno.test("the Support desk no longer grants Support and links to People and roles", async () => {
  // [TEST-MOD #4677] the desk is retired; nothing in the Support panel grants Support.
  const panel = await read("components/ops/SupportPanel.jsx");
  assertEquals(panel.includes("support-grant-staff"), false);
  assertEquals(/>\s*Agents\s*</.test(panel) || panel.includes("Support agents"), false, "no Agents button or modal");
});

Deno.test("the availability refusal says where Support is turned on", () => {
  assertMatch(NOT_ON_SUPPORT_ROSTER_MESSAGE, /Team and roles/); // [TEST-MOD #4677] roles live in Team and roles
  assertMatch(NOT_ON_SUPPORT_ROSTER_MESSAGE, /Owner or Admin/);
});

// Rework (tester CONDITIONAL PASS): unique row keys, a described disabled
// Invite button, and the People list refreshing after own availability.
// [TEST-MOD #4677] the People and roles panel's row keys, Invite hint and
// refresh-on-availability were properties of the retired TeamRolesPanel. Team
// and roles keys its rows by email, and the rota switch lives in the Support panel.
Deno.test("every People row has a key unique to its group and person", async () => {
  const { personRowKey } = await import("../lib/peopleAndRoles.js");
  const row = { user_id: "u1", email: "a@example.test" };
  assert(personRowKey("invited", row) !== personRowKey("former", row));
  assert(personRowKey("team", { email: "a@example.test" }) !== personRowKey("team", { email: "b@example.test" }));
  assertMatch(await read("pages/AdminPage.jsx"), /key=\{row\.email\}/);
});
