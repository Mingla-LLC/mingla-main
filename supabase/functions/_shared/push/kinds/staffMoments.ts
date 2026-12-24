// #4931: new moments for Mingla staff, in the Host app. Queued by staff_moment_tell_v1.
import type { Data, PushKind } from "./types.ts";
import { str } from "./types.ts";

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
const pops: PushKind = { channel: "updates", purpose: "update", loud: "pop", night: "wait", link: mention };
/** Good to know. */
const quiet: PushKind = { ...pops, loud: "quiet" };
/** A chat: at night it arrives without sound instead of late. */
const chat: PushKind = { ...pops, channel: "chats", night: "silent" };

export const staffMomentsKinds: Record<string, PushKind> = {
  // Chats
  "admin.card_message": { ...quiet, channel: "chats", group: by("work", "cardId"), collapse: by("work", "cardId") },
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
