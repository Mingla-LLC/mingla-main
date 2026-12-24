/**
 * Should a push that arrives with the app open show its banner? Always, except
 * for the chat on screen (#3988 brand groups; #4931 every chat kind).
 */

import { isReadingChat } from "./activeChat";

export interface ForegroundNotificationData {
  type?: unknown;
  conversation_id?: unknown;
  conversationId?: unknown;
  enquiryId?: unknown;
  enquiry_id?: unknown;
  threadId?: unknown;
  thread_id?: unknown;
  ticketId?: unknown;
  ticket_id?: unknown;
}

const CHAT_TYPES =
  /^business\.(brand_group_message|brand_guest_message|brand_enquiry_|team_message|team_group_message|team_mention|support_message|support_ticket_reply)/;
/** A registered chat screen under another screen is not being read. */
const CHAT_PATH = /^\/(messages|team|support|brand\/[^/]+\/guest-chat)(\/|$)/;

export function shouldDisplayForegroundBusinessNotification(
  data: ForegroundNotificationData,
  pathname: string | null | undefined,
): boolean {
  if (typeof data.type !== "string" || !CHAT_TYPES.test(data.type)) return true;
  const path = pathname && pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname ?? "";
  const conversationId = data.conversationId ?? data.conversation_id;
  if (typeof conversationId === "string" && conversationId !== "" && path === `/messages/${conversationId}`) {
    return false;
  }
  if (!CHAT_PATH.test(path)) return true;
  return ![
    conversationId,
    data.enquiryId ?? data.enquiry_id,
    data.threadId ?? data.thread_id,
    data.ticketId ?? data.ticket_id,
  ].some(isReadingChat);
}
