/**
 * #4931 — which chat the person is reading (for the foreground banner), and
 * which message or card a tap wants inside a chat once it is open. Import-free
 * so it runs under node:test.
 */
const openChats: string[] = [];

/** A chat thread is on screen. Returns the release. */
export function reportOpenChat(conversationId: string): () => void {
  openChats.push(conversationId);
  return () => {
    const index = openChats.lastIndexOf(conversationId);
    if (index >= 0) openChats.splice(index, 1);
  };
}

export const currentOpenChat = (): string | null => openChats[openChats.length - 1] ?? null;

const MESSAGE_TYPES = ['direct_message_received', 'board_message_received', 'board_message_mention'];

/**
 * True for a message push about the chat being read. `covered` = something is on
 * top of the chat, so it is not being read.
 */
export function shouldSuppressBanner(
  data: Record<string, unknown>,
  openChat: string | null,
  covered = false,
): boolean {
  if (!openChat || covered) return false;
  const link = typeof data.deepLink === 'string' ? data.deepLink : '';
  const isMessage = (typeof data.type === 'string' && MESSAGE_TYPES.includes(data.type))
    || typeof data.messageId === 'string';
  if (!isMessage) return false;
  const linked = /:\/\/(?:chat|messages)\/([^/?#]+)/.exec(link)?.[1];
  const conversationId = typeof data.conversationId === 'string' && data.conversationId
    ? data.conversationId
    : linked;
  return conversationId === openChat;
}

export interface ChatFocus {
  conversationId: string;
  messageId?: string;
  cardId?: string;
}

/** A tap older than this is not replayed inside a chat opened later. */
export const CHAT_FOCUS_TTL_MS = 30_000;

let focus: (ChatFocus & { at: number }) | null = null;
const listeners = new Set<() => void>();

export function requestChatFocus(next: ChatFocus, now: number = Date.now()): void {
  focus = { ...next, at: now };
  listeners.forEach((listener) => listener());
}

export function takeChatFocus(conversationId: string, now: number = Date.now()): ChatFocus | null {
  if (!focus || focus.conversationId !== conversationId) return null;
  const taken = focus;
  focus = null;
  return now - taken.at > CHAT_FOCUS_TTL_MS ? null : taken;
}

export function subscribeChatFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
