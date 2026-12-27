// #4931: new moments for Mingla staff, in the Host app. Queued by staff_moment_tell_v1.
import type { Data, PushKind } from "./types.ts";
import { str, withShort } from "./types.ts";

/** The item's own card in Mingla team > Mentions: it opens in every Host version already out. */
const mention = (d: Data): string | null => {
  const id = str(d, "mention_id");
  return id ? `mingla-business://team/mention/${id}` : null;
};
const by = (prefix: string, ...keys: string[]) => (d: Data): string | null => {
  const id = str(d, ...keys);
  return id ? `${prefix}:${id}` : null;
};
/** Someone is waiting for this person. */
const pops: PushKind = { channel: "updates", purpose: "update", loud: "pop", link: mention };
/** Good to know. */
const quiet: PushKind = { ...pops, loud: "quiet" };
/** A chat. */
const chat: PushKind = { ...pops, channel: "chats" };

const rows: Record<string, PushKind> = {
  // Chats
  "admin.card_message": { ...chat, loud: "quiet", group: by("work", "cardId"), collapse: by("work", "cardId") },
  "admin.whatsapp_message": { ...chat, group: by("wa", "conversationId") },
  "admin.text_reply": { ...chat, group: () => "texts" },
  "admin.creator_reply": { ...chat, group: by("creator", "conversationId") },
  "admin.content_tag": pops,
  // Support
  "admin.ticket_given": { ...pops, group: by("ticket", "ticketId") },
  "admin.ticket_late": { ...pops, group: by("ticket", "ticketId"), collapse: by("ticket_late", "ticketId") },
  "admin.ticket_note": { ...pops, group: by("ticket", "ticketId") },
  // Waiting for Mingla
  "admin.venue_claim": { ...pops, group: () => "claims" },
  "admin.report": { ...pops, group: () => "reports" },
  "admin.application": { ...quiet, group: () => "applications" },
  // Money and services
  "admin.dispute": { ...pops, channel: "money" },
  "admin.payout_stuck": { ...pops, channel: "money", group: () => "payouts" },
  "admin.service_down": { ...pops, group: () => "services" },
  // Content: a week planned in one go is one notification, not thirty.
  "admin.content_given": { ...quiet, group: () => "content", collapse: () => "content_given" },
  "admin.content_ready": { ...pops, group: () => "content", collapse: () => "content_ready" },
  // One line each morning
  "admin.morning_summary": { ...quiet, collapse: () => "morning_summary" },
};

// The line under the title in both apps: 32 characters or fewer.
export const staffMomentsKinds = withShort(rows, {
  "New messages in this chat": "admin.card_message",
  "A new reply came in": "admin.whatsapp_message admin.text_reply admin.creator_reply",
  "Tagged you": "admin.content_tag",
  "A support request is yours": "admin.ticket_given",
  "A support request is late": "admin.ticket_late",
  "A new note on your request": "admin.ticket_note",
  "A venue wants to be claimed": "admin.venue_claim",
  "Someone reported something": "admin.report",
  "A new application": "admin.application",
  "A payment was disputed": "admin.dispute",
  "A payout is stuck": "admin.payout_stuck",
  "A service is down": "admin.service_down",
  "New content is yours": "admin.content_given",
  "Content is ready to check": "admin.content_ready",
  "Your morning summary": "admin.morning_summary",
}, "mingla_team");
