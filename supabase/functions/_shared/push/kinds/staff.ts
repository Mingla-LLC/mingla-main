// #4931: notification kinds sent to Mingla staff, in the Host app.
import { keyFor, pictureOf, type PushKind, row, withShort } from "./types.ts";

const teammate = pictureOf("person", "actorId");
const chat: Partial<PushKind> = { picture: teammate, group: keyFor("team", "threadId") };

const rows: Record<string, PushKind> = {
  "business.team_message": row("chats", "pop", chat),
  "business.team_group_message": row("chats", "quiet", { ...chat, collapse: keyFor("team", "threadId") }),
  "business.team_mention": row("chats", "pop", chat),
  "business.team_decision": row("updates", "pop"),
  "business.team_due": row("updates", "pop"),
  // Its own link is an Admin web page, so a tap opens the Account tab.
  "admin.product_signal_new": row("updates", "pop"),
};

// The line under the title in both apps: 32 characters or fewer.
export const staffKinds = withShort(rows, {
  "Sent you a message": "business.team_message",
  "New messages in this chat": "business.team_group_message",
  "Tagged you": "business.team_mention",
  "A decision needs you": "business.team_decision",
  "Work due today": "business.team_due",
  "A new product signal": "admin.product_signal_new",
}, "mingla_team");
