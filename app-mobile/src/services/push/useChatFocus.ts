/**
 * #4931 — inside a chat thread: report it as the chat being read (its banners
 * stay quiet), and take a notification tap to its message or card.
 */
import { useEffect, useRef, useState } from 'react';

import {
  reportOpenChat,
  subscribeChatFocus,
  takeChatFocus,
  type ChatFocus,
} from './chatAttention';

/** How long the thread gets to load the message or card before we say it is gone. */
export const CHAT_FOCUS_WAIT_MS = 8_000;

export interface ChatFocusTargets {
  conversationId: string | null;
  /** Changes whenever the thread or its cards change. */
  revision: unknown;
  /** Scroll to the message; false while it is not in the thread. */
  showMessage: (messageId: string, openCard: boolean) => boolean;
  /** Open a saved plan card; false while it cannot be. */
  openCard: (cardId: string) => boolean;
  sayGone: (what: 'message' | 'card') => void;
}

export function useChatFocus(targets: ChatFocusTargets): void {
  const { conversationId, revision } = targets;
  const latest = useRef(targets);
  latest.current = targets;
  const [focus, setFocus] = useState<ChatFocus | null>(null);

  useEffect(() => {
    if (!conversationId) return undefined;
    const release = reportOpenChat(conversationId);
    const take = (): void => {
      const next = takeChatFocus(conversationId);
      if (next) setFocus(next);
    };
    take();
    const unsubscribe = subscribeChatFocus(take);
    return () => {
      unsubscribe();
      release();
    };
  }, [conversationId]);

  useEffect(() => {
    if (!focus || focus.conversationId !== conversationId) return;
    const done = focus.messageId
      ? latest.current.showMessage(focus.messageId, Boolean(focus.cardId))
      : focus.cardId ? latest.current.openCard(focus.cardId) : true;
    if (done) setFocus(null);
  }, [focus, revision, conversationId]);

  useEffect(() => {
    if (!focus) return undefined;
    const timer = setTimeout(() => {
      latest.current.sayGone(focus.messageId ? 'message' : 'card');
      setFocus(null);
    }, CHAT_FOCUS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [focus]);
}
