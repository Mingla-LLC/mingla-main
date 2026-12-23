/**
 * #4943 B13 — the Explorer app's private Realtime channels, wired to Supabase.
 *
 *  - openPrivateUserChannel: one private channel on a topic (moved here from useNotificationsLive,
 *    unchanged). A channel being removed keeps its topic until the removal finishes and
 *    supabase.channel() would hand that leaving channel back, so a reopen waits for it.
 *  - userTopicHub: 'user:<uid>' is opened once and shared by notifications, the Chats list and
 *    media views (../utils/userTopicHub.ts).
 *  - openPrivateChatChannel: 'conv:<id>' (server events) or 'typing:<id>' (typing sends) of one chat;
 *    the subscribe error text is passed on so a policy denial stops the manager.
 *  - readRealtimeFlag: the remote kill switches (only an explicit false is OFF), cached 60 s.
 */
import { supabase } from './supabase';
import { createUserTopicHub } from '../utils/userTopicHub';
import { stopAllChatLive, type ChatLiveChannel } from '../utils/chatLive';

let removal: Promise<unknown> | null = null;

export function openPrivateUserChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string) => void
): () => void {
  return openPrivateChannel(topic, onMessage, onStatus, () => undefined);
}

export const userTopicHub = createUserTopicHub(openPrivateUserChannel);

// Logout leaves every private chat channel and user topic at once (a SIGNED_OUT from the button or
// the server), before any screen unmounts. Registered once, on the first live-update start (a chat
// manager starting or any private channel opening), never at import: loading this module does no
// work and leaves nothing running.
let signOutWatched = false;

export function watchPrivateRealtimeSignOut(): void {
  if (signOutWatched) return;
  signOutWatched = true;
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      stopAllChatLive();
      userTopicHub.closeAll();
    }
  });
}

/** A private conv:<id> channel: every broadcast in, typing out. */
export function openPrivateChatChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string, error?: string) => void
): ChatLiveChannel {
  let channel: ReturnType<typeof supabase.channel> | null = null;
  const close = openPrivateChannel(topic, onMessage, onStatus, (c) => {
    channel = c;
  });
  return {
    close,
    send: (event, payload) => {
      if (!channel) return;
      void Promise.resolve(channel.send({ type: 'broadcast', event, payload })).catch(() => undefined);
    },
  };
}

function openPrivateChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string, error?: string) => void,
  onChannel: (channel: ReturnType<typeof supabase.channel> | null) => void
): () => void {
  watchPrivateRealtimeSignOut();
  let closed = false;
  let channel: ReturnType<typeof supabase.channel> | null = null;
  const open = () => {
    if (closed) return;
    channel = supabase
      .channel(topic, { config: { private: true } })
      .on('broadcast', { event: '*' }, (message: { event?: string; payload?: unknown }) => {
        onMessage(String(message?.event ?? ''), message?.payload);
      })
      .subscribe((status: string, err?: Error) => onStatus(status, err?.message));
    onChannel(channel);
  };
  if (removal) removal.then(open, open);
  else open();
  return () => {
    closed = true;
    onChannel(null);
    if (!channel) return;
    const leaving = Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
    channel = null;
    removal = leaving;
    void leaving.then(() => {
      if (removal === leaving) removal = null;
    });
  };
}

const flagCache = new Map<string, { value: boolean; at: number }>();
const FLAG_TTL_MS = 60_000;

export async function readRealtimeFlag(flagKey: string): Promise<boolean> {
  const cached = flagCache.get(flagKey);
  if (cached && Date.now() - cached.at < FLAG_TTL_MS) return cached.value;
  const { data, error } = await supabase
    .from('feature_flags')
    .select('is_enabled')
    .eq('flag_key', flagKey)
    .maybeSingle<{ is_enabled: boolean }>();
  // Missing or unreadable means on (default ON is not cached, so a real OFF lands on the next read).
  if (error || !data) return true;
  const value = data.is_enabled !== false;
  flagCache.set(flagKey, { value, at: Date.now() });
  return value;
}

export async function prepareRealtimeAuth(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  await supabase.realtime.setAuth(data.session?.access_token ?? null);
}

export function subscribeRealtimeTokenRefresh(onToken: (token: string) => void): () => void {
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && session?.access_token) {
      onToken(session.access_token);
    }
  });
  return () => data.subscription.unsubscribe();
}

export function setRealtimeAuthToken(token: string): Promise<void> | void {
  return supabase.realtime.setAuth(token);
}
