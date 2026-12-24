/**
 * #4931 — a push names a message: page back until it is among the rows, then
 * the list scrolls to it (HostChatThread `focusMessageId`). Bounded, so a
 * deleted message stops after a few pages and the chat simply stays open.
 */

import { useEffect, useRef } from "react";

const MAX_PAGES = 10;

export function useFocusMessage(input: {
  messageId: string | null;
  loadedIds: readonly string[];
  hasEarlier: boolean;
  loading: boolean;
  loadEarlier: () => void;
}): void {
  const { messageId, loadedIds, hasEarlier, loading, loadEarlier } = input;
  const pages = useRef<{ id: string | null; used: number }>({ id: null, used: 0 });
  useEffect(() => {
    if (messageId === null || loading || !hasEarlier || loadedIds.includes(messageId)) return;
    if (pages.current.id !== messageId) pages.current = { id: messageId, used: 0 };
    if (pages.current.used >= MAX_PAGES) return;
    pages.current.used += 1;
    loadEarlier();
  }, [hasEarlier, loadEarlier, loadedIds, loading, messageId]);
}
