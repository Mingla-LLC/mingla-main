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
 * The realtime library rejoins after an error, but never after a close. While
 * anyone is listening, a closed channel is therefore reopened (after a growing
 * wait, or at once when another screen joins), then one reload catches up.
 *
 * Part of the lazy Host realtime chunk (./hostRealtime via ./lazyRealtime), so none
 * of it joins the eager web bundle.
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

/** The wait before reopening a closed channel: 5 s, tripling with each close, at most 5 min. */
export const reopenWaitMs = (closes: number): number => Math.min(5_000 * 3 ** closes, 300_000);
/** A channel that lived this long starts again from the shortest wait. */
const STEADY_MS = 60_000;

interface SharedChannel {
  refreshes: Set<() => void>;
  /** Opens the channel now unless it is already open. */
  ensureOpen: () => void;
  close: () => void;
}

const shared = new Map<string, SharedChannel>();
const runId = Math.random().toString(36).slice(2);
let openings = 0;

const createShared = (key: string, bind: BindTables): SharedChannel => {
  const refreshes: SharedChannel["refreshes"] = new Set();
  let channel: RealtimeChannel | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let reopenTimer: ReturnType<typeof setTimeout> | undefined;
  let closes = 0;
  let missed = false;

  const onChange = (): void => {
    flushTimer ??= setTimeout(() => {
      flushTimer = undefined;
      // Every mount refreshes the same shared cache, so one of them is enough.
      for (const refresh of refreshes) return refresh();
    }, SHARED_CHANNEL_FLUSH_MS);
  };

  const ensureOpen = (): void => {
    if (channel) return;
    clearTimeout(reopenTimer);
    openings += 1;
    const openedAt = Date.now();
    const opened = bind(supabase.channel(`${key}:${runId}-${openings}`), onChange);
    channel = opened;
    opened.subscribe((status) => {
      if (channel !== opened) return; // our own close, or an older channel
      if (status === "SUBSCRIBED" && missed) {
        missed = false;
        onChange();
      } else if (status === "CLOSED") {
        channel = null;
        missed = true;
        if (Date.now() - openedAt >= STEADY_MS) closes = 0;
        reopenTimer = setTimeout(ensureOpen, reopenWaitMs(closes));
        closes += 1;
      }
    });
  };

  return {
    refreshes,
    ensureOpen,
    close: () => {
      clearTimeout(flushTimer);
      clearTimeout(reopenTimer);
      const leaving = channel;
      channel = null;
      // removeChannel can reject while the socket tears down; unhandled, that
      // rejection ends the process (#4111). A failed unsubscribe is harmless.
      if (leaving) void Promise.resolve(supabase.removeChannel(leaving)).catch(() => undefined);
    },
  };
};

/**
 * Keep a cached list fresh from the changes `bind` names. Every caller with one
 * key binds the same tables and refreshes the same cache. Returns the leave
 * function (safe to call twice).
 */
export function subscribeSharedTables(key: string, bind: BindTables, refresh: () => void): () => void {
  const joined = shared.get(key) ?? createShared(key, bind);
  shared.set(key, joined);
  // Wrapped so one function passed twice still counts as two mounts.
  const own = (): void => refresh();
  joined.refreshes.add(own);
  joined.ensureOpen();
  return () => {
    if (!joined.refreshes.delete(own) || joined.refreshes.size > 0) return;
    shared.delete(key);
    joined.close();
  };
}
