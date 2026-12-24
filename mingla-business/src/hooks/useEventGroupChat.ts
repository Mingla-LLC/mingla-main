import { useCallback, useEffect, useRef, useState } from "react";

import { supabase } from "../services/supabase";
import {
  getBrandGuestChat,
  getEventGroupChat,
  listMessages,
  postPlannerMessage,
  type EventGroupConversation,
  type EventGroupMessage,
} from "../services/groupChatService";
import { describeUserFacingError } from "../utils/paidPublishGuards";
import { joinHostRealtime } from "../realtime/lazyRealtime";
import type { ConversationLiveHandle } from "../realtime/businessChatLive";

/** #4459: opened from a listing (its brand's Guest chat) or by brand id (Messages → Guests). */
export function useEventGroupChat(eventId: string | null, brandId: string | null = null): {
  conversation: EventGroupConversation | null;
  messages: EventGroupMessage[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** #4459: text only; the server stamps the post as the brand. */
  postMessage: (content: string) => Promise<{ messageId: string | null; error: string | null }>;
} {
  const [conversation, setConversation] = useState<EventGroupConversation | null>(null);
  const [messages, setMessages] = useState<EventGroupMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // #4931: only the first load shows the spinner. A later refresh (after a
  // send, a reaction, an unsend or a realtime change) keeps the list on screen
  // instead of swapping it for the spinner until two round trips finish.
  const loadedRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!loadedRef.current) setLoading(true);
    try {
      const chatResult = brandId !== null
        ? await getBrandGuestChat(brandId)
        : eventId !== null
          ? await getEventGroupChat(eventId)
          : { conversation: null, error: null };
      if (chatResult.error) throw new Error(chatResult.error);
      setConversation(chatResult.conversation);
      if (chatResult.conversation === null) {
        setMessages([]);
        return;
      }
      const messageResult = await listMessages(chatResult.conversation.id);
      if (messageResult.error) throw new Error(messageResult.error);
      setMessages(messageResult.messages);
      setError(null);
      loadedRef.current = true;
    } catch (err) {
      const message = describeUserFacingError(err, { screen: "use_event_group_chat", fallback: "Failed to load group chat" });
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [brandId, eventId]);

  useEffect(() => {
    // A different event or brand is a first load again.
    loadedRef.current = false;
    void refresh();
  }, [refresh]);

  const liveRef = useRef<ConversationLiveHandle | null>(null);
  const channelNonce = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    if (conversation === null) return;
    const channel = supabase
      .channel(`feed:conversation:${conversation.id}:${channelNonce.current}`, { config: { private: true } })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${conversation.id}`,
        },
        (change: { eventType?: string; new?: { id?: unknown } }) => {
          if (change?.eventType === "INSERT" && typeof change.new?.id === "string") {
            liveRef.current?.notePostgres(change.new.id);
          }
          void refresh();
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [conversation?.id, refresh]);

  // #4943 B13 group 2: the brand Guest chat (the team are its participants) also listens on the
  // private conv:<id> topic, side by side; a message, reaction or rejoin re-reads the thread.
  // Event chats are read through team policies, not membership, and stay on the channel above.
  useEffect(() => {
    if (conversation === null || brandId === null) return undefined;
    const leave = joinHostRealtime((rt) =>
      rt.joinConversationLive(conversation.id, {
        onChange: (kind) => {
          if (kind === "messages" || kind === "reactions" || kind === "catchup") void refresh();
        },
        onReady: (handle) => {
          liveRef.current = handle;
        },
      }),
    );
    return () => {
      liveRef.current = null;
      leave();
    };
  }, [conversation?.id, brandId, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const postMessage = useCallback(
    async (content: string) => {
      if (conversation === null) return { messageId: null, error: "Conversation not loaded" };
      const result = await postPlannerMessage(conversation.id, content);
      if (result.error === null) await refresh();
      return result;
    },
    [conversation, refresh],
  );

  return { conversation, messages, loading, error, refresh, postMessage };
}
