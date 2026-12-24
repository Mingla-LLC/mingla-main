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
  HOST_CHAT_DENIED,
  HOST_CHAT_JOIN_RETRY_MS,
  HOST_CHAT_LIVE_FLAG,
  HOST_CHAT_MAX_JOIN_ERRORS,
  HOST_CHAT_TOPIC_PREFIX,
  HOST_CHAT_TYPING_EVENTS,
  HOST_CHAT_TYPING_TOPIC_PREFIX,
  createHostChatListener,
  createTopicHub,
  type HostChatChange,
  type TopicChannel,
} from "./chatLive";

let removal: Promise<unknown> | null = null;

function openPrivateChatChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string, error?: string) => void,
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
      .subscribe((status: string, err?: Error) => onStatus(status, err?.message));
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
  /** Absent: this part does not join conv:<id> (a typing line only). */
  onChange?: (kind: HostChatChange) => void;
  onTyping?: (event: string, payload: Record<string, unknown>) => void;
  /** Called once joined: notePostgres, and sendTyping when sendsTyping is set. */
  onReady?: (handle: ConversationLiveHandle) => void;
  /** This part sends typing (joins typing:<id> even without onTyping). */
  sendsTyping?: boolean;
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
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  // Three transient failed first joins: close and re-try after 5 s, 15 s, 60 s, then every 5 min.
  const retryLater = (): void => {
    if (left || retryTimer !== null) return;
    const delay = HOST_CHAT_JOIN_RETRY_MS[Math.min(attempts, HOST_CHAT_JOIN_RETRY_MS.length - 1)];
    attempts += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!left) void joinNow().catch(() => undefined);
    }, delay);
  };
  void readChatLiveFlag()
    .catch(() => true)
    .then(async (on) => {
      if (!on || left) return;
      await joinNow();
    })
    .catch(() => undefined); // no private channel this time: postgres_changes still delivers
  const joinNow = async (): Promise<void> => {
    // Only participants may join conv:<id>; team members, staff and admins who read a chat through
    // other policies never try (they stay on postgres_changes).
    const { data: session } = await supabase.auth.getSession();
    const uid = session.session?.user?.id ?? null;
    if (uid === null || left) return;
    const { data: me, error: meError } = await supabase
      .from("conversation_participants")
      .select("conversation_id")
      .eq("conversation_id", conversationId)
      .eq("user_id", uid)
      .maybeSingle();
    // A typing line that only listens is also open to the brand's team, so the topic's policy decides.
    const listensOnly = handlers.onChange === undefined && handlers.sendsTyping !== true;
    if (left || (!listensOnly && (meError !== null || me === null))) return;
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
    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      listeners.delete(entry);
      listener.stop();
      conv?.release();
      typing?.release();
      tokenWatch?.unsubscribe();
    };
    const entry = { stop };
    const listener = createHostChatListener({
      conversationId,
      onChange: handlers.onChange ?? (() => undefined),
      onTyping: handlers.onTyping,
      isEnabled: readChatLiveFlag,
      onOff: () => stop(),
      report: (event, props) => postHogService.capture(event, props),
    });
    // Before the first join: an explicit policy denial ends this part for good (no retry loop);
    // three transient failures close it and re-try later with back-off.
    const guard = () => {
      let joined = false;
      let errors = 0;
      return (status: string, error?: string): "ok" | "denied" | "retry" => {
        if (status === "SUBSCRIBED") {
          joined = true;
          attempts = 0;
        }
        if (status !== "CHANNEL_ERROR" || joined) return "ok";
        if (error !== undefined && HOST_CHAT_DENIED.test(error)) return "denied";
        errors += 1;
        return errors >= HOST_CHAT_MAX_JOIN_ERRORS ? "retry" : "ok";
      };
    };
    const convDenied = guard();
    const typingDenied = guard();
    const conv = handlers.onChange
      ? hub.acquire(
          `${HOST_CHAT_TOPIC_PREFIX}${conversationId}`,
          // conv:<id> carries server events only.
          (event, payload) => {
            if (!HOST_CHAT_TYPING_EVENTS.includes(event)) listener.onMessage(event, payload);
          },
          (status, error) => {
            const verdict = convDenied(status, error);
            if (verdict === "ok") listener.onStatus(status);
            else {
              stop();
              if (verdict === "retry") retryLater();
            }
          },
        )
      : null;
    const typing = handlers.onTyping || handlers.sendsTyping
      ? hub.acquire(
          `${HOST_CHAT_TYPING_TOPIC_PREFIX}${conversationId}`,
          (event, payload) => {
            if (HOST_CHAT_TYPING_EVENTS.includes(event)) listener.onMessage(event, payload);
          },
          (status, error) => {
            const verdict = typingDenied(status, error);
            if (verdict === "ok") return;
            if (conv === null) {
              stop();
              if (verdict === "retry") retryLater();
            } else {
              typing?.release(); // the public channel still carries typing
            }
          },
        )
      : null;
    listeners.add(entry);
    leaveInner = stop;
    handlers.onReady?.({
      sendTyping: (event, payload) => typing?.send(event, payload),
      notePostgres: (id) => listener.notePostgres(id),
    });
  };
  return (): void => {
    left = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    leaveInner?.();
  };
}

/** Sign-out: every chat channel closes. */
export function stopAllConversationLive(): void {
  for (const entry of Array.from(listeners)) entry.stop();
  hub.closeAll();
}
