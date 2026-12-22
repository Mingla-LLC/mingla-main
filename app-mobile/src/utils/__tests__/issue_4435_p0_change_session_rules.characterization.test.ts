// @ts-nocheck — Deno-runtime suite; app-mobile's broad tsc sweep includes
// Deno suites that are not configured for that command.
//
// #4435 Phase 0 characterization (CHANGE). Today's session rules the #4435
// build changes on purpose. Each test is named by its rule tag; the build may
// change only a tagged test, only in the wave that implements that rule, and
// the commit message names the tag.
const root = new URL("../../../", import.meta.url);
const read = (p: string): string => Deno.readTextFileSync(new URL(p, root));
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// TEST-MOD-APPROVED #4943: SessionViewModal, BoardSettingsDropdown and
// InlineInviteFriendsList were the dead Boards UI (zero importers) and are
// deleted. R2 and R23 now pin that those client paths stay gone; leaving a
// group goes through cancelSession (R25/R26 in the KEEP suite) and member
// changes through the group chat sheets.
const gone = (p: string): boolean => { try { read(p); return false; } catch { return true; } };
Deno.test("R2 [#4435 W3, #4943] the Boards session view (old leave path) is deleted", () => {
  assert(gone("src/components/SessionViewModal.tsx"), "SessionViewModal stays deleted");
});

Deno.test("R4-group [#4435 W3] unfriend/block cleanup touches only 1:1 collab sessions", () => {
  const cleanup = read("src/utils/sharedSessionCleanup.ts");
  assert(/\.not\("conversation_id", "is", null\)/.test(cleanup), "only sessions started in a 1:1 chat");
  const page = read("src/components/ConnectionsPage.tsx");
  assert(!/if \(count !== null && count <= 2\) \{/.test(page), "no second inline copy in ConnectionsPage");
  assert(page.includes("cleanupSharedSessionsShared(user.id, otherUserId)"), "ConnectionsPage uses the shared cleanup");
});

Deno.test("R6-new [#4435 W3] handleCreateGroupChat makes one create_group_chat call", () => {
  const index = read("app/index.tsx");
  const start = index.indexOf("logger.action('Create session pressed'");
  assert(start >= 0, "create handler");
  const body = index.slice(start, index.indexOf("const handleAcceptInvite", start));
  assert(/createGroupChat\(sessionName, selectedFriends\.map\(\(friend\) => friend\.id\)\)/.test(body), "one server call with every friend");
  assert(!/from\('collaboration_sessions'\)\s*\.insert\(/.test(body), "no client session insert");
  assert(!/for \(const friend/.test(body), "no per-friend loop");
  assert(/createPendingSessionInvite\(createdSessionId/.test(body), "phone invitees still tie to the new session");
  const service = read("src/services/groupChatService.ts");
  assert(/supabase\.rpc\("create_group_chat"/.test(service), "the service calls create_group_chat");
});

Deno.test("R10 [#4435 W3c] the pending collab sheet is gone; a new group opens live", () => {
  const page = read("src/components/ConnectionsPage.tsx");
  assert(!page.includes("setPendingCollabChat"), "no pending sheet route");
  assert(!page.includes("PendingCollabChatSheet"), "the sheet is not rendered");
  let sheetExists = true;
  try { read("src/components/connections/PendingCollabChatSheet.tsx"); } catch { sheetExists = false; }
  assert(!sheetExists, "the sheet file is deleted");
});

Deno.test("R23 [#4435 W3, #4943] the board-screen member controls are deleted with Boards", () => {
  assert(gone("src/components/board/BoardSettingsDropdown.tsx"), "BoardSettingsDropdown stays deleted");
  assert(gone("src/components/board/InlineInviteFriendsList.tsx"), "InlineInviteFriendsList stays deleted");
});

Deno.test("R24-filter [#4435 W3] the session list keeps groups with 1+ member", () => {
  const hook = read("src/hooks/useSessionManagement.ts");
  assert(/if \(totalMembers < 1\) \{\s*return false;/.test(hook), "< 1 hidden only");
  assert(!/if \(totalMembers < 2\)/.test(hook), "a group of one is listed");
});

Deno.test("R24-limbo [#4435 W3] creating never deletes a same-name or ghost session", () => {
  const hook = read("src/hooks/useSessionManagement.ts");
  assert(!/Limbo session \(creator only/.test(hook), "no limbo branch");
  assert(!/\.delete\(\)\s*\.eq\('id', match\.session_id\)/.test(hook), "no same-name delete");
  assert(/if \(matchingParticipations\.length > 0\) \{\s*throw new Error\('A collaboration session already exists with that name\.'\);/.test(hook), "a same-name group is a duplicate error");
  const index = read("app/index.tsx");
  assert(!/ghostSessions/.test(index), "no ghost delete in app/index");
});

Deno.test("R30 [#4435 W3c] the create sheet needs neither a name nor a friend", () => {
  const sheet = read("src/components/connections/CreateGroupChatSheet.tsx");
  assert(!sheet.includes("const canSubmit = name.trim().length > 0 && selectedIds.size > 0 && !isCreating;"), "no name + 1 friend gate");
  assert(sheet.includes("resolvedGroupName(name, fallbackName)"), "a blank name uses the default");
  assert(sheet.includes('t("chat:group_create_just_me")'), "nobody picked: Just me for now");
});
