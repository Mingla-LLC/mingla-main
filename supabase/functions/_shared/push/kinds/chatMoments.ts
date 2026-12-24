// #4931: notification kinds chats used to be silent about.
//
// The database says who hears these. A plan in the next 12 hours asks to ring at night itself.
import { each, keyFor, pictureOf, type PushKind, row } from "./types.ts";

/** Opens the chat it happened in (the sender's own link), with the picture of who did it. */
const inChat: Partial<PushKind> = {
  picture: pictureOf("person", "userId"),
  group: keyFor("group", "conversationId"),
};
const community: Partial<PushKind> = { group: keyFor("community_post", "post_id") };

export const chatMomentsKinds: Record<string, PushKind> = {
  ...each(["plan_cancelled", "plan_moved", "group_join_request"], row("updates", "pop", "wait", inChat)),
  "business.community_new_reply": row("updates", "quiet", "wait", community),
  "business.community_answer": row("updates", "pop", "wait", community),
};
