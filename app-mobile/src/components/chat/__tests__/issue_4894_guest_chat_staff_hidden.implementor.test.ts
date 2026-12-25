// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// #4894 — Explorer's side of a brand Guest chat reads the server's numbers
// and names, never a raw roster with Mingla staff in it.
//
// T1 the chat's people (names, typing lines, @mention candidates) come from
//    the server member list: a guest gets the brand team only, never staff
//    (the server leaves them out), never themselves; a server name is used
//    as is; an empty one falls back to "Guest".
// T2 the chat reads its people through that list for a Guest chat (and a
//    removed guest reads nobody); every other chat keeps the roster read.
// T3 the header "{n} members" is the server total, and the info sheet's
//    heading and member list are the server's (no client filtering).
//
// FAILS-ON-REVERT: drop the brandGuest branch from useConversationParticipants
// or the option from MessageInterface → T2; count the header from the client
// roster → T3; let a guest see non-team rows → T1.
import { brandGuestParticipantsFromMembers } from "../brandGuestParticipants.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function eq(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}\n  expected ${b}\n  actual   ${a}`);
}
const root = new URL("../../../", import.meta.url);
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, root));

// What the server returns to a guest (g1) after #4894: 2 team + 3 guests, total 5.
const guestView = {
  total: 5,
  isTeam: false,
  members: [
    { userId: "owner", displayName: "Becky", avatarUrl: null, isTeam: true, shownAsGoing: false },
    { userId: "tm", displayName: "A teammate", avatarUrl: "https://x/a.jpg", isTeam: true, shownAsGoing: false },
    { userId: "g1", displayName: "Gina", avatarUrl: null, isTeam: false, shownAsGoing: true },
    { userId: "g2", displayName: "", avatarUrl: null, isTeam: false, shownAsGoing: true },
    { userId: "g3", displayName: "Gabe Smith", avatarUrl: null, isTeam: false, shownAsGoing: true },
  ],
};

Deno.test("#4894 T1 a guest's chat people are the brand team from the server, without them", () => {
  eq(
    brandGuestParticipantsFromMembers(guestView, "g1"),
    [
      { userId: "owner", displayName: "Becky", username: null, avatarUrl: null },
      { userId: "tm", displayName: "A teammate", username: null, avatarUrl: "https://x/a.jpg" },
    ],
    "a guest gets the 2 team rows",
  );
  const team = brandGuestParticipantsFromMembers({ ...guestView, isTeam: true }, "owner");
  eq(team.map((p) => p.userId), ["tm", "g1", "g2", "g3"], "the team sees everyone but themselves");
  eq(team.find((p) => p.userId === "g2")?.displayName, "Guest", "an empty server name falls back to Guest");
  eq(brandGuestParticipantsFromMembers(null, "g1"), [], "no data, nobody");
  eq(brandGuestParticipantsFromMembers({ members: "x" }, "g1"), [], "a malformed list, nobody");
});

Deno.test("#4894 T2 a Guest chat reads its people through the server member list", () => {
  const hook = read("hooks/useConversationParticipants.ts");
  assert(/if \(brandGuest\) \{\s*if \(removed\) return \[\];\s*return fetchBrandGuestParticipants\(conversationId, currentUserId\);\s*\}/.test(hook),
    "the Guest chat branch runs before the roster read");
  assert(hook.includes('supabase.rpc("issue_4459_list_brand_guest_members"'), "it calls the member list RPC");
  assert(hook.includes("return brandGuestParticipantsFromMembers(data, currentUserId);"), "and maps it with the pure helper");
  assert(/\.from\("conversation_participants"\)/.test(hook), "other chats keep the roster read");
  const chat = read("components/MessageInterface.tsx");
  assert(/useConversationParticipants\(conversationId, currentUserId, \{\s*brandGuest: Boolean\(friend\.brandGuest\),\s*removed: Boolean\(friend\.brandGuest\?\.removed\),\s*group: isGroupChat,\s*\}\)/.test(chat),
    "the chat passes the Guest chat flag");
});

Deno.test("#4894 T3 the header and the info sheet read the server's numbers", () => {
  const chat = read("components/MessageInterface.tsx");
  assert(chat.includes("const brandGuestMemberTotal = brandGuestMembers.data?.total ?? null;"), "the header total is the server total");
  assert(chat.includes("t('chat:brandGuestsSubtitle', { count: brandGuestMemberTotal ?? headerParticipantCount })"),
    "the header '{n} members' uses it");
  const service = read("services/messagingService.ts");
  assert(service.includes("total: typeof row.total === 'number' ? row.total : members.length,"), "total comes from the RPC");
  const sheet = read("components/chat/GroupInfoSheet.tsx");
  assert(sheet.includes('t("chat:brandGuestsMembersHeading", { count: brandGuestMembers.data?.total ?? 0 })'), "the info sheet heading is the server total");
  assert(sheet.includes("(brandGuestMembers.data?.members ?? []).map((member) => {"), "the info sheet lists the server's rows unfiltered");
});
