// #4931: notification kinds sent to Mingla staff, in the Host app.
import { keyFor, pictureOf, type PushKind, row } from "./types.ts";

const teammate = pictureOf("person", "actorId");
const chat: Partial<PushKind> = { picture: teammate, group: keyFor("team", "threadId") };

export const staffKinds: Record<string, PushKind> = {
  "business.team_message": row("chats", "pop", "silent", chat),
  "business.team_group_message": row("chats", "quiet", "silent", { ...chat, collapse: keyFor("team", "threadId") }),
  "business.team_mention": row("chats", "pop", "silent", chat),
  "business.team_decision": row("updates", "pop", "wait"),
  "business.team_due": row("updates", "pop", "wait"),
  // Its own link is an Admin web page, so a tap opens the Account tab.
  "admin.product_signal_new": row("updates", "pop", "wait"),
};
