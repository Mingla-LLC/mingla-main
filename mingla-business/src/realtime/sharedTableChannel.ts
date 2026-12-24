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

/**
 * `flush` is the same number for every listener of one flush, so mounts that
 * share one result act on it once: `if (seen === flush) return`.
 */
export type SharedTablesListener = (flush: number) => void;

type RealtimeChannel = ReturnType<typeof supabase.channel>;
/**
 * Adds the caller's `postgres_changes` bindings. The caller writes them out with
 * literal table names, so the publication guard (orch-0854) can check each one.
 */
export type BindTables = (channel: RealtimeChannel, onChange: () => void) => RealtimeChannel;

interface SharedChannel {
  listeners: Set<SharedTablesListener>;
  timer: ReturnType<typeof setTimeout> | null;
  close: () => void;
}

const open = new Map<string, SharedChannel>();
const runId = Math.random().toString(36).slice(2);
let openings = 0;
let flushes = 0;

const openChannel = (key: string, bind: BindTables): SharedChannel => {
  const entry: SharedChannel = { listeners: new Set(), timer: null, close: () => undefined };
  const onChange = (): void => {
    if (entry.timer !== null || entry.listeners.size === 0) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      flushes += 1;
      for (const listener of [...entry.listeners]) listener(flushes);
    }, SHARED_CHANNEL_FLUSH_MS);
  };
  openings += 1;
  const channel = bind(supabase.channel(`feed:${key}:${runId}-${openings}`, { config: { private: true } }), onChange);
  channel.subscribe();
  entry.close = () => {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
    // removeChannel can reject while the socket tears down; unhandled, that
    // rejection ends the process (#4111). A failed unsubscribe is harmless.
    void Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
  };
  return entry;
};

/** Listen to the changes `bind` names (every caller with one key binds the same tables). Returns the leave function (safe to call twice). */
export function subscribeSharedTables(
  key: string,
  bind: BindTables,
  listener: SharedTablesListener,
): () => void {
  let entry = open.get(key);
  if (entry === undefined) {
    entry = openChannel(key, bind);
    open.set(key, entry);
  }
  const joined = entry;
  // Wrapped so one function passed twice still counts as two listeners.
  const own: SharedTablesListener = (flush) => listener(flush);
  joined.listeners.add(own);
  return () => {
    if (!joined.listeners.delete(own) || joined.listeners.size > 0) return;
    if (open.get(key) === joined) open.delete(key);
    joined.close();
  };
}
