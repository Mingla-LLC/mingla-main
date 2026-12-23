// #4943 dead-feature removal (PR-A), Explorer side. Source contract.
//
// MINGLA-INVARIANT: I-4943-EXPLORER-NO-DEAD-BOARDS | issue #4943 | the Explorer imports none of the deleted Boards / people-map modules, binds no board_messages or board_card_messages realtime, writes no boards or board_collaborators rows, and has no `map` or `board` i18n namespace; GPS collection (useAuthSimple -> update-map-location) stays.
//
// FAILS-ON-REVERT: restore any deleted module import, the board message
// bindings in realtimeService, the boards insert in collaborationInviteService,
// the unread-board poll in app/index.tsx or the `map` / `board` namespaces and
// the matching case below fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(APP, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(APP, rel));

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(APP, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules" || entry.name === "locales") continue;
      out.push(...sourceFiles(rel));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

const DELETED = [
  "src/components/SessionViewModal.tsx",
  "src/components/board/BoardDiscussionTab.tsx",
  "src/components/board/BoardTabs.tsx",
  "src/components/board/CardDiscussionModal.tsx",
  "src/components/board/SwipeableSessionCards.tsx",
  "src/components/board/BoardSettingsDropdown.tsx",
  "src/components/board/InlineInviteFriendsList.tsx",
  "src/components/board/LockedPlanBanner.tsx",
  "src/components/BoardMemberManagementModal.tsx",
  "src/components/SwipeableBoardCards.tsx",
  "src/components/activity/BoardCard.tsx",
  "src/services/boardCache.ts",
  "src/services/boardErrorHandler.ts",
  "src/services/boardDiscussionService.ts",
  "src/services/boardService.ts",
  "src/services/boardMessageService.ts",
  "src/hooks/useBoardQueries.ts",
  "src/hooks/useMapCards.ts",
  "src/hooks/useMapLocation.ts",
  "src/hooks/usePairedMapSavedCards.ts",
  "src/hooks/useNearbyPeople.ts",
  "src/services/enhancedLocationTrackingService.ts",
];

test("the deleted modules are gone and nothing imports them", () => {
  for (const rel of DELETED) assert.equal(exists(rel), false, `${rel} must stay deleted`);
  const basenames = DELETED.map((rel) => path.basename(rel).replace(/\.(ts|tsx)$/, ""));
  const offenders = [];
  for (const file of [...sourceFiles("src"), ...sourceFiles("app")]) {
    const src = read(file);
    for (const base of basenames) {
      const re = new RegExp(`(from|import|require\\()\\s*\\(?\\s*['"][^'"]*/${base}['"]`);
      if (re.test(src)) offenders.push(`${file} -> ${base}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the group-chat pieces moved to components/chat and are imported from there", () => {
  for (const name of ["CardTagPopover", "MentionPopover", "ParticipantAvatars"]) {
    assert.ok(exists(`src/components/chat/${name}.tsx`), `${name} lives in components/chat`);
  }
  assert.equal(exists("src/components/board"), false, "components/board is gone");
  const chat = read("src/components/MessageInterface.tsx");
  assert.match(chat, /from "\.\/chat\/MentionPopover"/);
  assert.match(chat, /from "\.\/chat\/CardTagPopover"/);
});

test("realtime binds no board message tables; the live group bindings stay", () => {
  const rt = read("src/services/realtimeService.ts");
  assert.doesNotMatch(rt, /table: "board_messages"/);
  assert.doesNotMatch(rt, /table: "board_card_messages"/);
  assert.doesNotMatch(rt, /subscribeToBoard\(/);
  for (const table of ["board_saved_cards", "board_votes", "board_card_rsvps", "board_participant_presence"]) {
    assert.match(rt, new RegExp(`table: "${table}"`), `${table} binding stays`);
  }
  assert.doesNotMatch(read("src/components/RealtimeSubscriptions.tsx"), /useBoardRealtimeSync/);
  const fg = read("src/hooks/useForegroundRefresh.ts");
  assert.doesNotMatch(fg, /boardKeys|'nearby-people'|'map-cards-/);
});

test("accepting an invite writes no boards rows; the app no longer polls unread board messages", () => {
  const svc = read("src/services/collaborationInviteService.ts");
  assert.doesNotMatch(svc, /from\('boards'\)/);
  assert.doesNotMatch(svc, /from\('board_collaborators'\)/);
  const index = read("app/index.tsx");
  assert.doesNotMatch(index, /BoardMessageService|getTotalUnreadBoardMessages|totalUnreadBoardMessages/);
  assert.doesNotMatch(read("src/contexts/NavigationContext.tsx"), /navigateToBoard/);
  assert.doesNotMatch(read("src/services/preferencesService.ts"), /user_location_history|get_user_frequent_locations/);
});

test("GPS collection is kept: sign-in still invokes update-map-location", () => {
  assert.match(read("src/hooks/useAuthSimple.ts"), /functions\.invoke\(\s*['"]update-map-location['"]/);
});

test("no map or board i18n namespace; the live invite and popover strings sit in chat for all 29 locales", () => {
  const index = read("src/i18n/index.ts");
  assert.doesNotMatch(index, /'map'|'board'|\/map\.json|\/board\.json|en_map|en_board/);
  const locales = fs.readdirSync(path.join(APP, "src/i18n/locales")).filter((d) => !d.startsWith("."));
  assert.equal(locales.length, 29);
  const invite = ["checkingNumber", "invite", "inviteNotTextedBody", "inviteSent", "inviteUser", "invited",
    "invitedTextSent", "invitedUser", "sendInviteByPhone", "sendSmsInvite", "sessionShareMessage"];
  for (const loc of locales) {
    assert.equal(exists(`src/i18n/locales/${loc}/map.json`), false, `${loc}/map.json deleted`);
    assert.equal(exists(`src/i18n/locales/${loc}/board.json`), false, `${loc}/board.json deleted`);
    const chat = JSON.parse(read(`src/i18n/locales/${loc}/chat.json`));
    for (const k of invite) assert.equal(typeof chat.groupInvite?.[k], "string", `${loc} chat.groupInvite.${k}`);
    for (const k of ["tagACard", "untitled", "experience", "noCardsSaved"]) assert.equal(typeof chat.cardTagPopover?.[k], "string", `${loc} chat.cardTagPopover.${k}`);
    assert.equal(typeof chat.mentionPopover?.mentionSomeone, "string", `${loc} chat.mentionPopover`);
    assert.equal(typeof chat.participantAvatars?.noParticipants, "string", `${loc} chat.participantAvatars`);
    const cards = JSON.parse(read(`src/i18n/locales/${loc}/cards.json`));
    assert.deepEqual(Object.keys(cards).filter((k) => k.startsWith("board.")), [], `${loc} cards:board.* removed`);
  }
  const code = [...sourceFiles("src"), ...sourceFiles("app")].map(read).join("\n");
  assert.doesNotMatch(code, /['"`]board:[a-zA-Z]/, "no code reads the board namespace");
  assert.doesNotMatch(code, /['"`]map:[a-zA-Z]/, "no code reads the map namespace");
});

test("the Add to session sheet (AddToBoardModal) stays and says group, not Board, in every locale", () => {
  assert.ok(exists("src/components/AddToBoardModal.tsx"), "AddToBoardModal is live (chat menu and friend sheet) and kept");
  const modal = read("src/components/AddToBoardModal.tsx");
  assert.doesNotMatch(modal, /Unnamed Board/, "an unnamed group falls back to group wording, not 'Unnamed Board'");
  assert.match(modal, /t\('connections:group_fallback_name'\)/, "the unnamed-group fallback uses connections:group_fallback_name");
  const locales = fs.readdirSync(path.join(APP, "src/i18n/locales")).filter((d) => !d.startsWith("."));
  const en = JSON.parse(read("src/i18n/locales/en/modals.json")).add_to_board;
  assert.equal(en.title, "Add to a group");
  assert.equal(en.add_to_board_button, "Add to group");
  for (const loc of locales) {
    const m = JSON.parse(read(`src/i18n/locales/${loc}/modals.json`)).add_to_board;
    for (const k of ["title", "subtitle", "no_boards_title", "no_boards_text", "select_boards", "select_boards_button", "add_to_board_button", "add_to_boards_button"]) {
      assert.doesNotMatch(String(m[k]), /\bboards?\b/i, `${loc} modals:add_to_board.${k} still says Board`);
    }
    assert.match(m.subtitle, /\{\{friendName\}\}/, `${loc} subtitle keeps {{friendName}}`);
    assert.match(m.add_to_boards_button, /\{\{count\}\}/, `${loc} plural button keeps {{count}}`);
    const chat = JSON.parse(read(`src/i18n/locales/${loc}/chat.json`));
    for (const k of ["addToBoard", "addToBoardConfirm", "addedToBoard", "noBoardsAvailable", "selectBoardsSubtitle"]) {
      if (k in chat) assert.doesNotMatch(String(chat[k]), /\bboards?\b/i, `${loc} chat:${k} still says Board`);
    }
  }
});
