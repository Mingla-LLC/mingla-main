/**
 * The signed-in person's Brand groups (Messages), with unread counts.
 *
 * #4943 B10: every mount (TopBar, inbox, thread, guest-chat) shares ONE list,
 * one read in flight and one live channel per person. Before, each mount kept
 * its own copy and re-read the whole list on every message.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useAuth } from "../context/AuthContext";
import { subscribeSharedTables } from "../realtime/sharedTableChannel";
import {
  listBrandGroups,
  setBrandGroupMuted,
  type BrandGroupSummary,
} from "../services/brandGroupsService";

/** A mount reuses a list read at most this long ago; older, it reads again. */
const REUSE_MS = 10_000;

interface GroupsState {
  groups: BrandGroupSummary[];
  error: string | null;
  /** When the last successful read finished; null before the first one. */
  loadedAt: number | null;
  /** When the last read finished, successful or not. */
  settledAt: number | null;
}

interface GroupsStore {
  state: GroupsState;
  listeners: Set<() => void>;
  reading: Promise<void> | null;
  /** A read asked for while one was in flight; it runs after it. */
  next: Promise<void> | null;
  /** The last live flush this list was re-read for. */
  flush: number;
}

const EMPTY: GroupsState = { groups: [], error: null, loadedAt: null, settledAt: null };
const stores = new Map<string, GroupsStore>();

const storeFor = (userId: string): GroupsStore => {
  let store = stores.get(userId);
  if (store === undefined) {
    store = { state: EMPTY, listeners: new Set(), reading: null, next: null, flush: 0 };
    stores.set(userId, store);
  }
  return store;
};

const setState = (store: GroupsStore, patch: Partial<GroupsState>): void => {
  store.state = { ...store.state, ...patch };
  for (const listener of [...store.listeners]) listener();
};

const patchGroup = (store: GroupsStore, conversationId: string, muted: boolean): void =>
  setState(store, {
    groups: store.state.groups.map((group) =>
      group.conversation_id === conversationId ? { ...group, muted } : group
    ),
  });

const read = (store: GroupsStore): Promise<void> => {
  const run = async (): Promise<void> => {
    try {
      const result = await listBrandGroups();
      if (result.error) throw new Error(result.error);
      const now = Date.now();
      setState(store, { groups: result.groups, error: null, loadedAt: now, settledAt: now });
    } catch (cause) {
      setState(store, {
        error: cause instanceof Error ? cause.message : "Couldn't load Brand groups",
        settledAt: Date.now(),
      });
    } finally {
      store.reading = null;
    }
  };
  store.reading = run();
  return store.reading;
};

/**
 * Read the list now. A caller that just wrote something needs a read that
 * STARTED after its write, so one in flight is followed by exactly one more.
 */
const reload = (store: GroupsStore): Promise<void> => {
  if (store.reading === null) return read(store);
  store.next ??= store.reading.then(() => {
    store.next = null;
    return read(store);
  });
  return store.next;
};

export function useBrandGroups(): {
  groups: BrandGroupSummary[];
  loading: boolean;
  error: string | null;
  unreadCount: number;
  refresh: () => Promise<void>;
  setMuted: (conversationId: string, muted: boolean) => Promise<void>;
} {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // This mount shows "loading" until a read no older than this has finished.
  const [mounted, setMounted] = useState(() => ({ userId, needsReadAfter: Date.now() - REUSE_MS }));
  if (mounted.userId !== userId) setMounted({ userId, needsReadAfter: Date.now() - REUSE_MS });

  const subscribe = useCallback((listener: () => void): (() => void) => {
    if (userId === null) return () => undefined;
    const store = storeFor(userId);
    store.listeners.add(listener);
    const fresh = store.state.loadedAt !== null && Date.now() - store.state.loadedAt < REUSE_MS;
    if (!fresh && store.reading === null) void read(store);
    return () => {
      store.listeners.delete(listener);
      if (store.listeners.size === 0 && stores.get(userId) === store) stores.delete(userId);
    };
  }, [userId]);
  const getState = useCallback(
    (): GroupsState => (userId === null ? EMPTY : stores.get(userId)?.state ?? EMPTY),
    [userId],
  );
  const { groups, error, loadedAt, settledAt } = useSyncExternalStore(subscribe, getState, getState);
  const loading = userId !== null && (settledAt === null || settledAt < mounted.needsReadAfter);

  const refresh = useCallback(async (): Promise<void> => {
    if (userId !== null) await reload(storeFor(userId));
  }, [userId]);

  // Live only after the first read succeeds: a failed read has nothing to keep fresh.
  const live = loadedAt !== null;
  useEffect(() => {
    if (userId === null || !live) return;
    return subscribeSharedTables(
      `brand-groups:list:${userId}`,
      (channel, onChange) => channel
        .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "brand_group_reads" }, onChange),
      (flush) => {
        // Every mount hears the change; one read serves them all.
        const store = storeFor(userId);
        if (store.flush === flush) return;
        store.flush = flush;
        void reload(store);
      },
    );
  }, [live, userId]);

  const unreadCount = useMemo(
    () => groups.reduce((total, group) => total + group.unread_count, 0),
    [groups],
  );

  const setMuted = useCallback(async (
    conversationId: string,
    muted: boolean,
  ): Promise<void> => {
    const store = userId === null ? null : storeFor(userId);
    const previous = store?.state.groups.find((group) =>
      group.conversation_id === conversationId
    )?.muted;
    if (store === null || previous === undefined) {
      throw new Error("This Brand group is no longer available.");
    }
    patchGroup(store, conversationId, muted);
    try {
      patchGroup(store, conversationId, await setBrandGroupMuted(conversationId, muted));
    } catch (cause) {
      patchGroup(store, conversationId, previous);
      throw cause;
    }
  }, [userId]);

  return { groups, loading, error, unreadCount, refresh, setMuted };
}
