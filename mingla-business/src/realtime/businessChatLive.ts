/**
 * #4943 B13 group 2 — the Host chat live updates, wired to Supabase. Part of the lazy Host realtime
 * chunk (./hostRealtime via ./lazyRealtime), so none of it joins the eager web bundle.
 *
 * joinConversationLive(conversationId, handlers) joins the private 'conv:<id>' topic through one
 * shared channel per conversation (every screen part of the open chat shares it), after reading
 * the kill switch (feature_flags.realtime_broadcast_chat; only an explicit false is OFF) and
 * sending the token to Realtime (and again on every refresh). The handlers learn WHICH part of
 * the chat changed and re-read it themselves; a rejoin re-reads (catch-up). A SIGNED_OUT leaves
 * every chat channel at once. postgres_changes keeps running beside it.
 * See ./chatLive.ts.
 */
import { supabase } from "../services/supabase";
import { postHogService } from "../services/postHogService";
import {
  HOST_CHAT_LIVE_FLAG,
  HOST_CHAT_TOPIC_PREFIX,
  createHostChatListener,
  createTopicHub,
  type HostChatChange,
  type TopicChannel,
} from "./chatLive";

let removal: Promise<unknown> | null = null;

function openPrivateChatChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string) => void,
): TopicChannel {
  let closed = false;
  let channel: ReturnType<typeof supabase.channel> | null = null;
  const open = (): void => {
    if (closed) return;
    channel = supabase
      .channel(topic, { config: { private: true } })
      .on("broadcast", { event: "*" }, (message: { event?: string; payload?: unknown }) => {
        onMessage(String(message?.event ?? ""), message?.payload);
      })
      .subscribe((status: string) => onStatus(status));
  };
  // A channel being removed keeps its topic until the removal finishes (same rule as ./ordersFeed).
  if (removal !== null) removal.then(open, open);
  else open();
  return {
    send: (event, payload) => {
      if (channel === null) return;
      void Promise.resolve(channel.send({ type: "broadcast", event, payload })).catch(() => undefined);
    },
    close: () => {
      closed = true;
      if (channel === null) return;
      const leaving = Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
      channel = null;
      removal = leaving;
      void leaving.then(() => {
        if (removal === leaving) removal = null;
      });
    },
  };
}

const hub = createTopicHub(openPrivateChatChannel);
const listeners = new Set<{ stop: () => void }>();
let signOutWatched = false;

function watchSignOut(): void {
  if (signOutWatched) return;
  try {
    supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") stopAllConversationLive();
    });
    signOutWatched = true;
  } catch {
    signOutWatched = false;
  }
}

let flagCache: { value: boolean; at: number } | null = null;

export async function readChatLiveFlag(): Promise<boolean> {
  if (flagCache !== null && Date.now() - flagCache.at < 60_000) return flagCache.value;
  const { data, error } = await supabase
    .from("feature_flags")
    .select("is_enabled")
    .eq("flag_key", HOST_CHAT_LIVE_FLAG)
    .maybeSingle<{ is_enabled: boolean }>();
  if (error !== null || data === null) return true;
  flagCache = { value: data.is_enabled !== false, at: Date.now() };
  return flagCache.value;
}

export interface ConversationLiveHandlers {
  onChange: (kind: HostChatChange) => void;
  onTyping?: (event: string, payload: Record<string, unknown>) => void;
  /** Called once joined-for-sending is possible: send typing on the private topic. */
  onReady?: (handle: ConversationLiveHandle) => void;
}

export interface ConversationLiveHandle {
  sendTyping: (event: string, payload: Record<string, unknown>) => void;
  notePostgres: (messageId: string) => void;
}

/** Joins the private conv:<id> topic for one screen part; returns the leave. */
export function joinConversationLive(conversationId: string, handlers: ConversationLiveHandlers): () => void {
  watchSignOut();
  let left = false;
  let leaveInner: (() => void) | null = null;
  void readChatLiveFlag()
    .catch(() => true)
    .then(async (on) => {
      if (!on || left) return;
      await joinNow();
    })
    .catch(() => undefined); // no private channel this time: postgres_changes still delivers
  const joinNow = async (): Promise<void> => {
    try {
      const { data } = await supabase.auth.getSession();
      await supabase.realtime.setAuth(data.session?.access_token ?? null);
    } catch {
      // realtime-js re-sends the token on its heartbeat
    }
    if (left) return;
    let tokenWatch: { unsubscribe: () => void } | null = null;
    try {
      tokenWatch = supabase.auth.onAuthStateChange((event, session) => {
        if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && session?.access_token) {
          void Promise.resolve(supabase.realtime.setAuth(session.access_token)).catch(() => undefined);
        }
      }).data.subscription;
    } catch {
      tokenWatch = null;
    }
    const stop = (): void => {
      listeners.delete(entry);
      listener.stop();
      membership.release();
      tokenWatch?.unsubscribe();
    };
    const entry = { stop };
    const listener = createHostChatListener({
      conversationId,
      onChange: handlers.onChange,
      onTyping: handlers.onTyping,
      isEnabled: readChatLiveFlag,
      onOff: () => stop(),
      report: (event, props) => postHogService.capture(event, props),
    });
    const membership = hub.acquire(
      `${HOST_CHAT_TOPIC_PREFIX}${conversationId}`,
      (event, payload) => listener.onMessage(event, payload),
      (status) => listener.onStatus(status),
    );
    listeners.add(entry);
    leaveInner = stop;
    handlers.onReady?.({
      sendTyping: (event, payload) => membership.send(event, payload),
      notePostgres: (id) => listener.notePostgres(id),
    });
  };
  return (): void => {
    left = true;
    leaveInner?.();
  };
}

/** Sign-out: every chat channel closes. */
export function stopAllConversationLive(): void {
  for (const entry of Array.from(listeners)) entry.stop();
  hub.closeAll();
}
