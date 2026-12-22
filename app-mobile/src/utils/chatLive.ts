// Issue #4943 step B, slice B13, group 2 — the chat live-update manager (one per open chat).
//
// The database sends a PRIVATE Realtime broadcast on 'conv:<conversation_id>' for every chat change
// (migration 20290315154943), ids only:
//   message_created | message_updated | message_deleted  {message_id, conversation_id, op, created_at}
//   reaction_changed  {reaction_id, message_id, conversation_id, op}
//   participant_changed | read_changed | presence_changed  {conversation_id, op}
// Only the server writes conv:<id> (no client INSERT policy: Realtime checks a write once per socket,
// never per event, so a writable topic could carry a forged message_created). Typing travels on its
// own topic, 'typing:<conversation_id>', which participants may write. Only current participants
// may join either (realtime.messages policy conv_topic_participant_can_receive).
//
// This manager:
//   - joins only a chat the person is a participant of (isParticipant), and stops for good on an
//     explicit policy denial, staying on postgres_changes; three transient failed first joins close
//     the channel and re-try it after 5 s, 15 s, 60 s, then every 5 min (CHAT_JOIN_RETRY_MS);
//   - reads the remote kill switch first (feature_flags.realtime_broadcast_chat; only an explicit
//     false turns it off) and opens nothing when it is off; re-reads it on every rejoin;
//   - sends the person's token to Realtime before joining and on every token refresh, then joins
//     'conv:<id>' with private: true;
//   - forwards every channel status to the #4275 recovery controller (source 'private'), which runs
//     the open chat's page catch-up on every join and rejoin and rebuilds a channel the server
//     closed; nothing here re-creates a channel by itself;
//   - turns message and reaction broadcasts into the same callbacks the postgres_changes path
//     calls, after fetching the rows by id in one batch (100 ids per read; the payload carries no
//     content). A created message goes to onMessage (the chat's one merge, deduped by client id or
//     id, so an optimistic bubble is replaced in place and a message both paths deliver shows once);
//     an updated one to onMessageUpdated (which only patches rows the chat holds, or adds a file the
//     server just cleared); a message the read no longer returns (deleted, hidden for me, turned
//     internal) goes to onMessageDeleted. A deleted hint for a row that is still readable is
//     treated as an update, so a stale event can never remove a visible message; an update for a row
//     the read does not return is ignored (only a delete removes); created rows are delivered in
//     created_at order, and one OLDER than the newest message the chat holds (it committed out of
//     order) is inserted quietly through onLateMessage: in its place, no preview move, no read
//     receipt;
//   - records, per created message id, which path delivered it first (broadcast or postgres) and
//     how much later the other one came, and reports aggregated counts only (no ids, no content).
//
// postgres_changes keeps running beside it (side by side, #4943 B13) until the verdict.
// Pure: no React, no Supabase. Every collaborator is injected so tests can drive it.

export const CHAT_TOPIC_PREFIX = 'conv:';
export const CHAT_TYPING_TOPIC_PREFIX = 'typing:';
/** Failed first joins before a channel is closed and re-tried later (a denial stops at once). */
export const CHAT_MAX_JOIN_ERRORS = 3;
/** Back-off between those re-tries; the last value repeats. */
export const CHAT_JOIN_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
const DENIED = /unauthori[sz]ed|permission/i;
export const CHAT_LIVE_FLAG = 'realtime_broadcast_chat';
export const CHAT_FETCH_BATCH_MS = 150;
/** Ids per by-id read (they go in the URL). */
export const CHAT_FETCH_IDS_CHUNK = 100;
export const CHAT_SETTLE_MS = 30_000;
export const CHAT_REPORT_EVERY_MS = 600_000;
export const CHAT_WITHIN_MS = 2_000;
export const CHAT_SIDE_BY_SIDE_EVENT = 'realtime_side_by_side';
export const CHAT_TYPING_EVENTS: readonly string[] = ['typing_start', 'typing_stop'];
export const CHAT_SIGNAL_EVENTS: readonly string[] = ['participant_changed', 'read_changed', 'presence_changed'];

export type ChatLivePath = 'broadcast' | 'postgres';

export interface ChatLiveReaction {
  id: string;
  message_id: string;
  user_id: string;
  emoji: string;
}

export type ChatLiveReactionChange =
  | { kind: 'reaction_insert'; messageId: string; row: { id: string; user_id: string; emoji: string } }
  | { kind: 'reaction_delete'; reactionId: string };

export interface ChatLiveChannel {
  close: () => void;
  /** Best-effort client broadcast (typing). */
  send: (event: string, payload: Record<string, unknown>) => void;
}

export interface ChatLiveDeps<M extends { id: string; created_at?: string | null }> {
  conversationId: string;
  /** This person has a conversation_participants row (only participants may join). */
  isParticipant?: () => Promise<boolean>;
  /** created_at of the newest message the chat holds, if any. */
  newestCachedAt?: () => string | null;
  /** The remote kill switch. Resolve false only for an explicit OFF. */
  isEnabled: () => Promise<boolean>;
  prepareAuth: () => Promise<void>;
  subscribeTokenRefresh?: (onToken: (token: string) => void) => () => void;
  setAuthToken?: (token: string) => Promise<void> | void;
  openChannel: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string, error?: string) => void,
  ) => ChatLiveChannel;
  /** typing:<id>, the only chat topic a client writes. Absent: no typing on the private side. */
  openTypingChannel?: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string, error?: string) => void,
  ) => ChatLiveChannel;
  /** The messages with these ids that this person may read, already shaped like the realtime path. */
  fetchMessagesByIds: (ids: string[]) => Promise<M[]>;
  fetchReactionsByIds: (ids: string[]) => Promise<ChatLiveReaction[]>;
  onMessage: (message: M) => void;
  onMessageUpdated: (message: M) => void;
  /** A new row older than the newest the chat holds: insert it in place, with no side effects. */
  onLateMessage?: (message: M) => void;
  onMessageDeleted: (messageId: string) => void;
  onReaction?: (change: ChatLiveReactionChange) => void;
  /** participant_changed, read_changed, presence_changed. */
  onSignal?: (event: string) => void;
  onTyping?: (event: string, payload: Record<string, unknown>) => void;
  /** Every channel status (the #4275 recovery controller, source 'private'). */
  onStatus: (status: string) => void;
  /** A by-id read failed: re-read the open chat. */
  resync: () => void;
  report: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ChatLive {
  start: () => void;
  stop: () => void;
  notePostgres: (messageId: string) => void;
  sendTyping: (event: 'typing_start' | 'typing_stop', payload: Record<string, unknown>) => void;
  state: () => {
    live: boolean;
    off: boolean;
    denied: boolean;
    channelOpen: boolean;
    typingOpen: boolean;
    joins: number;
    pending: number;
    tracked: number;
    status: string | null;
  };
}

type Op = 'created' | 'updated' | 'deleted';

interface Arrival {
  first: ChatLivePath;
  firstAt: number;
  broadcastAt?: number;
  postgresAt?: number;
}

const emptyCounts = (): Record<string, number> => ({
  items: 0,
  first_broadcast: 0,
  first_postgres: 0,
  both_paths: 0,
  broadcast_within_2s: 0,
  broadcast_missed: 0,
  postgres_missed: 0,
  broadcast_lag_le_250ms: 0,
  broadcast_lag_le_1s: 0,
  broadcast_lag_le_2s: 0,
  broadcast_lag_gt_2s: 0,
  postgres_lag_le_250ms: 0,
  postgres_lag_le_1s: 0,
  postgres_lag_le_2s: 0,
  postgres_lag_gt_2s: 0,
  joins: 0,
  resyncs: 0,
  denied: 0,
  join_retries: 0,
});

const lagBucket = (ms: number): string =>
  ms <= 250 ? 'le_250ms' : ms <= 1000 ? 'le_1s' : ms <= 2000 ? 'le_2s' : 'gt_2s';

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

export function createChatLive<M extends { id: string; created_at?: string | null }>(deps: ChatLiveDeps<M>): ChatLive {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const topic = `${CHAT_TOPIC_PREFIX}${deps.conversationId}`;
  const typingTopic = `${CHAT_TYPING_TOPIC_PREFIX}${deps.conversationId}`;

  let live = false;
  let off = false;
  let generation = 0;
  let channel: ChatLiveChannel | null = null;
  let typingChannel: ChatLiveChannel | null = null;
  let typingStatus: string | null = null;
  let typingJoinErrors = 0;
  let typingJoined = false;
  let denied = false;
  let joinErrors = 0;
  let retries = 0;
  let retryTimer: unknown = null;
  let typingRetries = 0;
  let typingRetryTimer: unknown = null;
  let unsubToken: () => void = () => {};
  let joins = 0;
  let lastStatus: string | null = null;
  const pendingMessages = new Map<string, Op>();
  const pendingReactions = new Map<string, { op: Op; messageId: string }>();
  let batchTimer: unknown = null;
  let reportTimer: unknown = null;
  const arrivals = new Map<string, Arrival>();
  let counts = emptyCounts();

  // ── measurement ──
  const settle = (id: string, a: Arrival): void => {
    arrivals.delete(id);
    counts.items += 1;
    counts[`first_${a.first}`] += 1;
    const b = a.broadcastAt;
    const p = a.postgresAt;
    if (b !== undefined && p !== undefined) {
      counts.both_paths += 1;
      if (b >= p) counts[`broadcast_lag_${lagBucket(b - p)}`] += 1;
      else counts[`postgres_lag_${lagBucket(p - b)}`] += 1;
    }
    if (b === undefined) counts.broadcast_missed += 1;
    else if (b - a.firstAt <= CHAT_WITHIN_MS) counts.broadcast_within_2s += 1;
    if (p === undefined) counts.postgres_missed += 1;
  };
  const settleDue = (all: boolean): void => {
    const t = now();
    for (const [id, a] of [...arrivals]) if (all || t - a.firstAt >= CHAT_SETTLE_MS) settle(id, a);
  };
  const note = (id: string, path: ChatLivePath): void => {
    if (!live || off || channel === null || id.length === 0) return;
    const t = now();
    let a = arrivals.get(id);
    if (a === undefined) {
      a = { first: path, firstAt: t };
      arrivals.set(id, a);
    }
    if (path === 'broadcast' && a.broadcastAt === undefined) a.broadcastAt = t;
    if (path === 'postgres' && a.postgresAt === undefined) a.postgresAt = t;
  };
  const flushReport = (): void => {
    settleDue(false);
    if (counts.items > 0 || counts.joins > 0) {
      deps.report(CHAT_SIDE_BY_SIDE_EVENT, { group: 'chat', app: 'explorer', ...counts });
    }
    counts = emptyCounts();
  };
  const armReport = (): void => {
    if (reportTimer !== null) clearTimer(reportTimer);
    reportTimer = setTimer(() => {
      reportTimer = null;
      if (!live) return;
      flushReport();
      armReport();
    }, CHAT_REPORT_EVERY_MS);
  };

  const chunked = async <T>(ids: string[], read: (ids: string[]) => Promise<T[]>): Promise<T[]> => {
    let rows: T[] = [];
    for (let i = 0; i < ids.length; i += CHAT_FETCH_IDS_CHUNK) {
      rows = rows.concat(await read(ids.slice(i, i + CHAT_FETCH_IDS_CHUNK)));
    }
    return rows;
  };

  // ── broadcast → callbacks ──
  const flushBatch = async (gen: number): Promise<void> => {
    batchTimer = null;
    if (!live || gen !== generation) return;
    const messages = new Map(pendingMessages);
    const reactions = new Map(pendingReactions);
    pendingMessages.clear();
    pendingReactions.clear();
    let rows: M[] = [];
    let reactionRows: ChatLiveReaction[] = [];
    try {
      if (messages.size > 0) rows = await chunked([...messages.keys()], deps.fetchMessagesByIds);
      if (reactions.size > 0) reactionRows = await chunked([...reactions.keys()], deps.fetchReactionsByIds);
    } catch {
      if (live && gen === generation) {
        counts.resyncs += 1;
        deps.resync();
      }
      return;
    }
    if (!live || gen !== generation) return;
    const found = new Map(rows.map((row) => [row.id, row]));
    const createdRows: M[] = [];
    for (const [id, op] of messages) {
      const row = found.get(id);
      if (row === undefined) {
        // Not readable: only a (server-sent) delete removes it; a created or updated id I cannot
        // read changes nothing.
        if (op === 'deleted') deps.onMessageDeleted(id);
      } else if (op === 'created') {
        createdRows.push(row);
      } else {
        deps.onMessageUpdated(row);
      }
    }
    // New rows in created_at order. One older than the newest the chat already holds committed out
    // of order (or is stale): it is inserted in place, quietly; only a newer one moves the preview.
    createdRows.sort((a, b) => timeOf(a) - timeOf(b));
    for (const row of createdRows) {
      if (olderThanCache(row)) deps.onLateMessage?.(row);
      else deps.onMessage(row);
    }
    if (deps.onReaction) {
      const foundReactions = new Map(reactionRows.map((row) => [row.id, row]));
      for (const [id, { op }] of reactions) {
        const row = foundReactions.get(id);
        if (row !== undefined) {
          deps.onReaction({ kind: 'reaction_insert', messageId: row.message_id, row: { id: row.id, user_id: row.user_id, emoji: row.emoji } });
        } else if (op === 'deleted') {
          deps.onReaction({ kind: 'reaction_delete', reactionId: id });
        }
      }
    }
  };

  const timeOf = (row: M): number => {
    const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN;
    return Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER;
  };

  const olderThanCache = (row: M): boolean => {
    const newest = deps.newestCachedAt?.() ?? null;
    const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN;
    return newest !== null && Number.isFinite(at) && at < Date.parse(newest);
  };

  const schedule = (): void => {
    if (batchTimer !== null) return;
    const gen = generation;
    batchTimer = setTimer(() => void flushBatch(gen).catch(() => undefined), CHAT_FETCH_BATCH_MS);
  };

  const onMessage = (event: string, raw: unknown): void => {
    if (!live || off) return;
    const payload = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    // conv:<id> carries server events only; typing arrives on typing:<id>.
    if (CHAT_TYPING_EVENTS.includes(event)) return;
    // Server events always name this chat; anything else on the topic is not ours to act on.
    if (payload.conversation_id !== deps.conversationId) return;
    if (CHAT_SIGNAL_EVENTS.includes(event)) {
      deps.onSignal?.(event);
      return;
    }
    const op = text(payload.op) as Op | null;
    if (op !== 'created' && op !== 'updated' && op !== 'deleted') return;
    if (event.startsWith('message_')) {
      const id = text(payload.message_id);
      if (id === null) return;
      if (op === 'created') note(id, 'broadcast');
      const previous = pendingMessages.get(id);
      // created stays created (the row is new to this chat); otherwise the latest hint wins.
      pendingMessages.set(id, previous === 'created' ? 'created' : op);
      schedule();
      return;
    }
    if (event === 'reaction_changed') {
      const id = text(payload.reaction_id);
      const messageId = text(payload.message_id);
      if (id === null || messageId === null) return;
      pendingReactions.set(id, { op, messageId });
      schedule();
    }
  };

  const onTypingMessage = (event: string, raw: unknown): void => {
    if (!live || off || !CHAT_TYPING_EVENTS.includes(event)) return;
    const payload = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    deps.onTyping?.(event, payload);
  };

  const onTypingStatus = (status: string, error?: string): void => {
    if (!live || off) return;
    typingStatus = status;
    if (status === 'SUBSCRIBED') {
      typingJoined = true;
      typingRetries = 0;
      return;
    }
    if (status === 'CHANNEL_ERROR' && !typingJoined) {
      const denial = error !== undefined && DENIED.test(error);
      typingJoinErrors += 1;
      if (!denial && typingJoinErrors < CHAT_MAX_JOIN_ERRORS) return;
      if (typingChannel !== null) {
        const c = typingChannel;
        typingChannel = null;
        c.close();
      }
      typingStatus = 'off';
      // A denial stops typing on this side for good (the public channel still carries it); a
      // transient failure re-tries later.
      if (!denial) typingRetryTimer = armRetry(typingRetries++, openTyping);
    }
  };

  const armRetry = (attempt: number, reopen: () => void): unknown => {
    const gen = generation;
    return setTimer(() => {
      if (!live || off || gen !== generation) return;
      reopen();
    }, CHAT_JOIN_RETRY_MS[Math.min(attempt, CHAT_JOIN_RETRY_MS.length - 1)]);
  };

  const openConv = (): void => {
    retryTimer = null;
    joinErrors = 0;
    try {
      channel = deps.openChannel(topic, onMessage, onStatus);
    } catch {
      channel = null;
      lastStatus = 'off';
    }
  };

  const openTyping = (): void => {
    typingRetryTimer = null;
    typingJoinErrors = 0;
    typingJoined = false;
    if (!deps.openTypingChannel) return;
    try {
      typingChannel = deps.openTypingChannel(typingTopic, onTypingMessage, onTypingStatus);
    } catch {
      typingChannel = null;
    }
  };

  const onStatus = (status: string, error?: string): void => {
    if (!live || off) return;
    if (status === 'CHANNEL_ERROR' && joins === 0) {
      // Not joined yet. An explicit policy denial ends the private side for good (postgres_changes
      // keeps delivering, nothing retries). Three transient failures close the channel and re-try
      // it with back-off; meanwhile the recovery sees 'retrying' and leaves it alone.
      if (error !== undefined && DENIED.test(error)) {
        denied = true;
        counts.denied += 1;
        turnOff();
        return;
      }
      joinErrors += 1;
      if (joinErrors >= CHAT_MAX_JOIN_ERRORS) {
        if (channel !== null) {
          const c = channel;
          channel = null;
          c.close();
        }
        lastStatus = 'retrying';
        counts.join_retries += 1;
        retryTimer = armRetry(retries++, openConv);
        return;
      }
    }
    if (status === 'SUBSCRIBED') retries = 0;
    lastStatus = status;
    if (status === 'SUBSCRIBED') {
      joins += 1;
      counts.joins += 1;
      if (joins > 1) {
        const gen = generation;
        // The kill switch is re-read on every rejoin, so OFF reaches running apps.
        void Promise.resolve()
          .then(() => deps.isEnabled())
          .then(
            (on) => {
              if (on === false && live && gen === generation) turnOff();
            },
            () => undefined,
          );
      }
    }
    deps.onStatus(status);
  };

  const closeAll = (): void => {
    if (batchTimer !== null) clearTimer(batchTimer);
    batchTimer = null;
    pendingMessages.clear();
    pendingReactions.clear();
    unsubToken();
    unsubToken = () => {};
    if (channel !== null) {
      const c = channel;
      channel = null;
      c.close();
    }
    if (typingChannel !== null) {
      const c = typingChannel;
      typingChannel = null;
      c.close();
    }
    typingStatus = null;
    if (retryTimer !== null) clearTimer(retryTimer);
    if (typingRetryTimer !== null) clearTimer(typingRetryTimer);
    retryTimer = null;
    typingRetryTimer = null;
  };

  const turnOff = (): void => {
    off = true;
    closeAll();
    arrivals.clear();
    lastStatus = 'off';
  };

  const open = async (gen: number): Promise<void> => {
    let enabled = true;
    try {
      enabled = (await deps.isEnabled()) !== false;
    } catch {
      enabled = true;
    }
    if (!live || gen !== generation) return;
    if (enabled && deps.isParticipant) {
      // Readers who are not participants (team, staff, admin) never try the private join.
      try {
        enabled = (await deps.isParticipant()) === true;
      } catch {
        enabled = false;
      }
      if (!live || gen !== generation) return;
    }
    if (!enabled) {
      off = true;
      lastStatus = 'off';
      return;
    }
    try {
      await deps.prepareAuth();
    } catch {
      // realtime-js re-sends the token on its heartbeat; a failed first setAuth is not fatal.
    }
    if (!live || gen !== generation) return;
    if (deps.subscribeTokenRefresh && deps.setAuthToken) {
      const setAuthToken = deps.setAuthToken;
      try {
        unsubToken = deps.subscribeTokenRefresh((token) => {
          if (!live || gen !== generation) return;
          void Promise.resolve(setAuthToken(token)).catch(() => undefined);
        });
      } catch {
        unsubToken = () => {};
      }
    }
    openConv();
    if (channel === null) return;
    openTyping();
    armReport();
  };

  return {
    start() {
      if (live) return;
      live = true;
      off = false;
      joins = 0;
      joinErrors = 0;
      typingJoinErrors = 0;
      retries = 0;
      typingRetries = 0;
      typingJoined = false;
      denied = false;
      lastStatus = null;
      generation += 1;
      void open(generation).catch(() => undefined);
    },
    stop() {
      if (!live) return;
      settleDue(true);
      flushReport();
      live = false;
      generation += 1;
      closeAll();
      if (reportTimer !== null) clearTimer(reportTimer);
      reportTimer = null;
      arrivals.clear();
    },
    notePostgres(messageId: string) {
      note(messageId, 'postgres');
    },
    sendTyping(event, payload) {
      if (!live || off || typingChannel === null || typingStatus !== 'SUBSCRIBED') return;
      try {
        typingChannel.send(event, payload);
      } catch {
        // Typing is a best-effort hint.
      }
    },
    state: () => ({
      live,
      off,
      denied,
      channelOpen: channel !== null,
      typingOpen: typingChannel !== null,
      joins,
      pending: pendingMessages.size + pendingReactions.size,
      tracked: arrivals.size,
      status: lastStatus,
    }),
  };
}

// ── the running managers, one per open chat, so typing, logout and the postgres path can reach them ──
const running = new Map<string, ChatLive>();
type ChatEventListener = (event: string, payload: Record<string, unknown>) => void;
const eventListeners = new Map<string, Set<ChatEventListener>>();

const dispatch = (conversationId: string, event: string, payload: Record<string, unknown>): void => {
  for (const listener of Array.from(eventListeners.get(conversationId) ?? [])) {
    try {
      listener(event, payload);
    } catch {
      // A listener's fault never stops the others.
    }
  }
};

export function startChatLive<M extends { id: string; created_at?: string | null }>(deps: ChatLiveDeps<M>): ChatLive {
  stopChatLive(deps.conversationId);
  const ownTyping = deps.onTyping;
  const ownSignal = deps.onSignal;
  const instance = createChatLive({
    ...deps,
    onTyping: (event, payload) => {
      ownTyping?.(event, payload);
      dispatch(deps.conversationId, event, payload);
    },
    onSignal: (event) => {
      ownSignal?.(event);
      dispatch(deps.conversationId, event, {});
    },
  });
  running.set(deps.conversationId, instance);
  instance.start();
  return instance;
}

export function stopChatLive(conversationId: string): void {
  const instance = running.get(conversationId);
  if (instance === undefined) return;
  running.delete(conversationId);
  instance.stop();
}

/** Sign-out: every chat channel closes and reports its last counts. */
export function stopAllChatLive(): void {
  for (const id of Array.from(running.keys())) stopChatLive(id);
}

export function chatLiveFor(conversationId: string): ChatLive | null {
  return running.get(conversationId) ?? null;
}

export function notePostgresChatMessage(conversationId: string, messageId: string): void {
  running.get(conversationId)?.notePostgres(messageId);
}

export function sendChatTyping(conversationId: string, event: 'typing_start' | 'typing_stop', payload: Record<string, unknown>): void {
  running.get(conversationId)?.sendTyping(event, payload);
}

/**
 * Typing events and signals (participant_changed, read_changed, presence_changed) heard on this
 * chat's private topic, for hooks that are not the chat's owner (typing dots, online state).
 */
export function onChatEvent(conversationId: string, listener: ChatEventListener): () => void {
  let set = eventListeners.get(conversationId);
  if (set === undefined) {
    set = new Set();
    eventListeners.set(conversationId, set);
  }
  set.add(listener);
  return () => {
    const current = eventListeners.get(conversationId);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) eventListeners.delete(conversationId);
  };
}
