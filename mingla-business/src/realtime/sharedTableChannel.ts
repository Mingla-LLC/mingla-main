/**
 * #4943 B10: one ref-counted `postgres_changes` channel for many hook mounts.
 *
 * Before: every mount of useBrandGroups / useBrandEnquiries (TopBar, Home, the
 * inbox, a thread twice) opened its own channel, so one message ran one full
 * reload per mount.
 *
 * Now every mount with the same key shares one channel, and changes are applied
 * at most once per `SHARED_CHANNEL_FLUSH_MS` (trailing). The channel opens with
 * the first listener and closes with the last. Each opening gets its own topic
 * (`<key>:<n>`): Realtime reuses a channel by topic, and a removal is async, so
 * a reopened topic could otherwise be handed the leaving channel (#3720).
 *
 * I-4943-HOST-SHARED-CHANNEL is enforced in
 * src/realtime/__tests__/issue_4943_b10_shared_channel.implementor.test.tsx.
 */
import { supabase } from "../services/supabase";

/** A burst of changes causes one reload per this window. */
export const SHARED_CHANNEL_FLUSH_MS = 1000;

type RealtimeChannel = ReturnType<typeof supabase.channel>;
/**
 * Adds the caller's `postgres_changes` bindings. The caller writes them out with
 * literal table names, so the publication guard (orch-0854) can check each one.
 */
export type BindTables = (channel: RealtimeChannel, onChange: () => void) => RealtimeChannel;

interface SharedChannel {
  refreshes: Set<() => void>;
  close: () => void;
}

const open = new Map<string, SharedChannel>();
const runId = Math.random().toString(36).slice(2);
let openings = 0;

const openChannel = (key: string, bind: BindTables): SharedChannel => {
  const refreshes: SharedChannel["refreshes"] = new Set();
  let timer: ReturnType<typeof setTimeout> | undefined;
  openings += 1;
  const channel = bind(supabase.channel(`feed:${key}:${runId}-${openings}`, { config: { private: true } }), () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      // Every mount refreshes the same shared cache, so one of them is enough.
      for (const refresh of refreshes) return refresh();
    }, SHARED_CHANNEL_FLUSH_MS);
  });
  channel.subscribe();
  return {
    refreshes,
    close: () => {
      clearTimeout(timer);
      // removeChannel can reject while the socket tears down; unhandled, that
      // rejection ends the process (#4111). A failed unsubscribe is harmless.
      void Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
    },
  };
};

/**
 * Keep a cached list fresh from the changes `bind` names. Every caller with one
 * key binds the same tables and refreshes the same cache. Returns the leave
 * function (safe to call twice).
 */
export function subscribeSharedTables(key: string, bind: BindTables, refresh: () => void): () => void {
  const joined = open.get(key) ?? openChannel(key, bind);
  open.set(key, joined);
  // Wrapped so one function passed twice still counts as two mounts.
  const own = (): void => refresh();
  joined.refreshes.add(own);
  return () => {
    if (!joined.refreshes.delete(own) || joined.refreshes.size > 0) return;
    open.delete(key);
    joined.close();
  };
}
