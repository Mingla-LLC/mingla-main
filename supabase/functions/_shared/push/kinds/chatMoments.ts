// #4931: notification kinds chats used to be silent about.
//
// The database says who hears these.
import { each, keyFor, pictureOf, type PushKind, row, withShort } from "./types.ts";

/** Opens the chat it happened in (the sender's own link), with the picture of who did it. */
const inChat: Partial<PushKind> = {
  picture: pictureOf("person", "userId"),
  group: keyFor("group", "conversationId"),
};
const community: Partial<PushKind> = { group: keyFor("community_post", "post_id") };

const rows: Record<string, PushKind> = {
  ...each(["plan_cancelled", "plan_moved", "group_join_request"], row("updates", "pop", inChat)),
  "business.community_new_reply": row("updates", "quiet", community),
  "business.community_answer": row("updates", "pop", community),
};

// The line under the title in both apps: 32 characters or fewer.
export const chatMomentsKinds = withShort(rows, {
  "This plan is off": "plan_cancelled",
  "This plan has a new time": "plan_moved",
  "Asked to join your group": "group_join_request",
  "Someone answered you": "business.community_new_reply business.community_answer",
});
