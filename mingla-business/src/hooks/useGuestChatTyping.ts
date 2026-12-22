/**
 * #4931 D8 — "<name> is typing…" in a brand Guest chat, Open chat only.
 *
 * The Host LISTENS ONLY on Explorer's `presence:<conversationId>` channel
 * (typing_start / typing_stop, payload { userId }). It never sends: a typing
 * broadcast carries the sender's user id, and a team member's id must never
 * reach guests (#4459 brand post privacy). Each indicator expires 4 s after
 * its last start, like Explorer's receiver.
 */
import { useEffect, useRef, useState } from "react";

import { supabase } from "../services/supabase";
import { joinHostRealtime } from "../realtime/lazyRealtime";

export const GUEST_TYPING_EXPIRY_MS = 4000;

export function useGuestChatTyping(conversationId: string | null, enabled: boolean, viewerId: string | null): string[] {
  const [typing, setTyping] = useState<string[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const activeTimers = timers.current;
    if (conversationId === null || !enabled) {
      setTyping([]);
      return undefined;
    }
    const drop = (userId: string): void => {
      const timer = activeTimers.get(userId);
      if (timer) clearTimeout(timer);
      activeTimers.delete(userId);
      setTyping((prev) => prev.filter((id) => id !== userId));
    };
    const start = (raw: unknown): void => {
      const userId = typeof raw === "string" ? raw : null;
      if (userId === null || userId === viewerId) return;
      setTyping((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
      const existing = activeTimers.get(userId);
      if (existing) clearTimeout(existing);
      activeTimers.set(userId, setTimeout(() => drop(userId), GUEST_TYPING_EXPIRY_MS));
    };
    const stop = (raw: unknown): void => {
      if (typeof raw === "string") drop(raw);
    };
    const channel = supabase
      .channel(`presence:${conversationId}`)
      .on("broadcast", { event: "typing_start" }, (message: { payload?: { userId?: unknown } }) => {
        start(message.payload?.userId);
      })
      .on("broadcast", { event: "typing_stop" }, (message: { payload?: { userId?: unknown } }) => {
        stop(message.payload?.userId);
      })
      .subscribe();
    // #4943 B13: the same typing from the private conv:<id> topic (side by side until B14). Still
    // listen only: the Host never sends typing into a Guest chat.
    const leavePrivate = joinHostRealtime((rt) =>
      rt.joinConversationLive(conversationId, {
        onChange: () => undefined,
        onTyping: (event, payload) => {
          if (event === "typing_start") start(payload.userId);
          else if (event === "typing_stop") stop(payload.userId);
        },
      }),
    );
    return () => {
      activeTimers.forEach((timer) => clearTimeout(timer));
      activeTimers.clear();
      void supabase.removeChannel(channel);
      leavePrivate();
    };
  }, [conversationId, enabled, viewerId]);

  return typing;
}

/** "<name> is typing…" / "<a> and <b> are typing…" / "<n> people are typing…". */
export function guestTypingLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return `${names.length} people are typing…`;
}
