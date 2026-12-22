// Issue #4969 Rework 1 (P2-3) — a chat file is announced once the server has
// checked it, through notify-message's own handlers.
//
// A file is hidden from everyone but its sender until chat-file-verify marks
// it ok, so the app no longer announces it at send time. The one writer that
// flips it to ok (the sender's check or the 2-minute retry) calls
// notify-message `file_checked` with the service key. These tests prove:
//   * checkedFilePlan sends what the app sends for a just-sent message: the
//     chat:<id> new_message broadcast, a mention push for the tagged, the
//     message push for the rest; a brand Guest chat gets its one `message`
//     push (its handler decides recipients); a brand post's actor is its team
//     author; a file that is not ok, deleted or not a file is never announced;
//   * the service key may ask for `file_checked` and nothing else, and the
//     branch runs the same handleUnifiedMention / handleUnifiedMessage;
//   * the apps no longer push or broadcast a file themselves (one path).
//
// MINGLA-INVARIANT: I-4969-CHECKED-FILE-ANNOUNCED | issue #4969 | a chat file's recipients get the chat broadcast and push only when the server flips it to ok, exactly once, through notify-message file_checked (whether the sender's own check or the retry flipped it); no app pushes or broadcasts a file itself
// FAILS-ON-REVERT: drop the ok/deleted check in checkedFilePlan and PLAN-NOT-OK
// fails; let the service key reach other types and WIRING fails; put the
// app's file push back and APPS-ONE-PATH fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checkedFileBroadcastPayload, checkedFilePlan, type CheckedFileRow } from "../messageKeys.ts";

const CONV = "11111111-1111-4111-8111-111111111111";
const MSG = "33333333-3333-4333-8333-333333333333";
const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function file(over: Partial<CheckedFileRow> = {}): CheckedFileRow {
  return {
    id: MSG, conversation_id: CONV, sender_id: ANA, message_type: "file", file_check_status: "ok",
    deleted_at: null, file_name: "Menu.pdf", content: "Menu.pdf", mentions: [], ...over,
  };
}

Deno.test("PLAN-DM a checked file in a chat pushes everyone else with the app's file words", () => {
  const plan = checkedFilePlan({ message: file(), postAuthorId: null, linkedEntityType: "direct", participantIds: [ANA, BEN] });
  assert(plan.announce);
  assertEquals(plan.senderId, ANA);
  assertEquals(plan.mentionedUserIds, []);
  assertEquals(plan.notifyOthers, true);
  assertEquals(plan.messagePreview, "📄 Menu.pdf");
  assertEquals(plan.topic, `chat:${CONV}`);
});

Deno.test("PLAN-MENTION tagged members get the mention push; the rest the message push", () => {
  const tagged = file({ mentions: [{ userId: BEN, name: "Ben" }, { userId: "not-a-uuid" }] });
  const plan = checkedFilePlan({ message: tagged, postAuthorId: null, linkedEntityType: "session", participantIds: [ANA, BEN, CAT] });
  assert(plan.announce);
  assertEquals(plan.mentionedUserIds, [BEN]);
  assertEquals(plan.notifyOthers, true);
  const onlyTagged = checkedFilePlan({ message: tagged, postAuthorId: null, linkedEntityType: "direct", participantIds: [ANA, BEN] });
  assert(onlyTagged.announce);
  assertEquals(onlyTagged.notifyOthers, false, "like the app: no message push when everyone else was tagged");
});

Deno.test("PLAN-BRAND a brand post's actor is its team author; a Guest chat gets its one message push", () => {
  const post = file({ sender_id: null, mentions: [{ userId: BEN }] });
  const plan = checkedFilePlan({ message: post, postAuthorId: CAT, linkedEntityType: "brand_guests", participantIds: [BEN] });
  assert(plan.announce);
  assertEquals(plan.senderId, CAT);
  assertEquals(plan.brandGuests, true);
  assertEquals(plan.mentionedUserIds, [], "the brand_guests message handler reads tags itself");
  assertEquals(plan.notifyOthers, true);
  assertEquals(checkedFilePlan({ message: post, postAuthorId: null, linkedEntityType: "brand_guests", participantIds: [BEN] }),
    { announce: false, reason: "no_sender" });
});

Deno.test("PLAN-NOT-OK nothing is announced for a pending, refused, deleted or non-file row", () => {
  for (const over of [
    { file_check_status: "pending" }, { file_check_status: "refused" }, { file_check_status: null },
    { deleted_at: "2026-12-19T12:00:00Z" }, { message_type: "image" },
  ] as Partial<CheckedFileRow>[]) {
    assertEquals(checkedFilePlan({ message: file(over), postAuthorId: null, linkedEntityType: "direct", participantIds: [ANA, BEN] }),
      { announce: false, reason: "not_a_checked_file" }, JSON.stringify(over));
  }
});

Deno.test("PAYLOAD the broadcast carries the row as the app's realtime enrichment shapes it", () => {
  const payload = checkedFileBroadcastPayload(file({ sender_display_name_snapshot: " Harmattan Club " }), "Ana");
  assertEquals(payload.sender_name, "Harmattan Club");
  assertEquals(payload.is_read, false);
  assertEquals(payload.isSystem, false);
  assertEquals(payload.id, MSG);
  assertEquals(checkedFileBroadcastPayload(file(), "Ana").sender_name, "Ana");
});

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, root));

Deno.test("WIRING the service key reaches file_checked only, through the same handlers", () => {
  const index = read("supabase/functions/notify-message/index.ts");
  const gate = index.slice(index.indexOf("constantTimeEqualSecret(bearerToken"), index.indexOf("const userClient = createClient"));
  assert(gate.includes('if (internalBody?.type !== "file_checked") return jsonResponse({ error: "Forbidden" }, 403);'), "nothing else");
  assert(gate.indexOf("handleCheckedFile(") > 0, "the checked-file handler");
  const handler = index.slice(index.indexOf("async function handleCheckedFile("), index.indexOf("serve(async (req)"));
  assert(handler.includes("checkedFilePlan({"), "the plan decides");
  assert(handler.includes("await handleUnifiedMention(") && handler.includes("await handleUnifiedMessage("), "the same push handlers");
  assert(handler.includes("/realtime/v1/api/broadcast") && handler.includes("CHECKED_FILE_BROADCAST_EVENT"), "the same broadcast");
  const verify = read("supabase/functions/chat-file-verify/index.ts");
  assert(verify.includes('body: JSON.stringify({ type: "file_checked", messageId })'), "chat-file-verify announces through it");
});

Deno.test("APPS-ONE-PATH the apps no longer push or broadcast a file themselves", () => {
  const page = read("app-mobile/src/components/ConnectionsPage.tsx");
  const service = read("app-mobile/src/services/messagingService.ts");
  assert(!/notifyMessageSent|notifyBrandGuestMessage|skipNotifications/.test(page + service), "no app-side file announce");
  assert(service.includes("if (messageType !== 'file') {"), "a DM file sends no push at send time");
  assert(service.includes("if (media?.type !== 'file') {"), "a Guest chat file sends no push at send time");
  const fileBranch = page.slice(page.indexOf('if (sentMessage.message_type === "file") {'), page.indexOf('// Broadcast to other participants'));
  assert(fileBranch.length > 0 && /\n        return;\n      }\n/.test(fileBranch), "a file leaves before the app's broadcast");
});
