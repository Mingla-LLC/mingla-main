// Issue #4943 step B, slice B13, group 3 — the Explorer orders live-update manager (my orders,
// tickets and passes), on the private 'user:<uid>' topic beside postgres_changes.
//
// The database sends, ids only (migration 20290315164943), to the person who may read the row:
//   order_changed  {order_id, event_id, op}             my orders (buyer_user_id)
//   ticket_changed {ticket_id, order_id, event_id, op}  tickets I hold, or of my orders with no holder
//   pass_changed   {rsvp_id, event_id, op}              my RSVPs (passes)
// Only the owner may join user:<uid> (policy user_topic_owner_can_receive); no client writes it.
// The topic is shared with notifications and the Chats list (../utils/userTopicHub.ts): this
// manager is one more listener and ignores every other event.
//
// This manager, one per app and signed-in person:
//   - reads the remote kill switch first (feature_flags.realtime_broadcast_orders; only an explicit
//     false turns it off) and listens to nothing when it is off; re-reads it on every rejoin;
//   - joins only its own user topic (the one topic it is known to be allowed), with the person's
//     token sent to Realtime first and on every refresh;
//   - turns each event into ONE debounced re-read of the lists that event touches (orders: the
//     Tickets/Calendar orders, purchases and circle; tickets: orders and the calendar; passes: my
//     Going RSVPs). The re-read restarts on every event, so a burst (a refund of ten tickets) is
//     one read, and the lists are re-read through the app's own RLS'd queries: the payload's ids
//     are never trusted for data, and the order events arrive in does not matter;
//   - never trusts the payload's op: the server sends one message per row per transaction (the
//     first change wins), so a row created then deleted in one transaction arrives as "created";
//     every event, whatever its op, is only a reason to re-read;
//   - re-reads every list on every join and rejoin (catch-up: something may have changed while
//     the socket was away), through the same debounce;
//   - shows each change once: a change the postgres_changes path already applied is not re-read
//     again (and the other way round, through notePostgres);
//   - records, per row, which path delivered first and how much later the other came, and reports
//     aggregated counts only (no ids, no amounts, no person data) to analytics.
//
// postgres_changes keeps running beside it (side by side, #4943 B13) until the verdict.
// Pure: no React, no Supabase. Every collaborator is injected so tests can drive it.

export type OrdersLiveKind = 'order' | 'ticket' | 'pass';
export type OrdersLivePath = 'broadcast' | 'postgres';

export const ORDERS_LIVE_FLAG = 'realtime_broadcast_orders';
export const ORDERS_LIVE_TOPIC_PREFIX = 'user:';
export const ORDERS_LIVE_EVENTS: Readonly<Record<string, { kind: OrdersLiveKind; idKey: string }>> = {
  order_changed: { kind: 'order', idKey: 'order_id' },
  ticket_changed: { kind: 'ticket', idKey: 'ticket_id' },
  pass_changed: { kind: 'pass', idKey: 'rsvp_id' },
};
export const ORDERS_LIVE_ALL_KINDS: readonly OrdersLiveKind[] = ['order', 'ticket', 'pass'];
/** Quiet time after the last event before the lists are re-read. */
export const ORDERS_LIVE_DEBOUNCE_MS = 300;
export const ORDERS_LIVE_SETTLE_MS = 30_000;
export const ORDERS_LIVE_REPORT_EVERY_MS = 600_000;
export const ORDERS_LIVE_WITHIN_MS = 2_000;
export const ORDERS_LIVE_SIDE_BY_SIDE_EVENT = 'realtime_side_by_side';

export type OrdersLiveList = 'orders' | 'purchases' | 'circle' | 'calendar' | 'passes';

/**
 * The lists each kind of change re-reads (the same lists the postgres_changes handlers in
 * useCalendarEntries invalidate). An order also re-reads the calendar: a hard-deleted order takes
 * its tickets with it, and those ticket deletes reach nobody (no buyer is left to find).
 */
export function ordersLiveListsFor(kinds: readonly OrdersLiveKind[]): OrdersLiveList[] {
  const out = new Set<OrdersLiveList>();
  for (const kind of kinds) {
    if (kind === 'order') {
      out.add('orders').add('purchases').add('circle').add('calendar');
    } else if (kind === 'ticket') {
      out.add('orders').add('calendar');
    } else {
      out.add('passes');
    }
  }
  return [...out];
}

export interface OrdersLiveDeps {
  userId: string;
  /** The remote kill switch. Resolve false only for an explicit OFF. */
  isEnabled: () => Promise<boolean>;
  prepareAuth: () => Promise<void>;
  subscribeTokenRefresh?: (onToken: (token: string) => void) => () => void;
  setAuthToken?: (token: string) => Promise<void> | void;
  /** Joins the (shared) private user topic; returns this listener's leave. */
  openChannel: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string) => void,
  ) => () => void;
  /** Re-read the lists these kinds touch, through the app's own queries. */
  refresh: (kinds: OrdersLiveKind[], reason: 'change' | 'catchup') => void;
  report: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface OrdersLive {
  start: () => void;
  stop: () => void;
  /** postgres_changes saw this row change. False: the broadcast already applied it. */
  notePostgres: (kind: OrdersLiveKind, id: string) => boolean;
  state: () => {
    live: boolean;
    off: boolean;
    channelOpen: boolean;
    joins: number;
    pending: OrdersLiveKind[];
    tracked: number;
    refreshes: number;
  };
}

interface Arrival {
  first: OrdersLivePath;
  firstAt: number;
  broadcastAt?: number;
  postgresAt?: number;
}

type Counts = Record<string, number>;

const emptyCounts = (): Counts => ({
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
  catch_ups: 0,
  refreshes: 0,
});

const lagBucket = (ms: number): string =>
  ms <= 250 ? 'le_250ms' : ms <= 1000 ? 'le_1s' : ms <= 2000 ? 'le_2s' : 'gt_2s';

export function createOrdersLive(deps: OrdersLiveDeps): OrdersLive {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const topic = `${ORDERS_LIVE_TOPIC_PREFIX}${deps.userId}`;

  let live = false;
  let off = false;
  let generation = 0;
  let closeChannel: (() => void) | null = null;
  let unsubToken: () => void = () => {};
  let joins = 0;
  let refreshes = 0;
  const pending = new Set<OrdersLiveKind>();
  let pendingCatchUp = false;
  let debounceTimer: unknown = null;
  let reportTimer: unknown = null;
  const arrivals = new Map<string, Arrival>();
  let counts = emptyCounts();

  // ── measurement and dedupe ──
  const settle = (key: string, a: Arrival): void => {
    arrivals.delete(key);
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
    else if (b - a.firstAt <= ORDERS_LIVE_WITHIN_MS) counts.broadcast_within_2s += 1;
    if (p === undefined) counts.postgres_missed += 1;
  };

  const settleDue = (all: boolean): void => {
    const t = now();
    for (const [key, a] of [...arrivals]) {
      if (all || t - a.firstAt >= ORDERS_LIVE_SETTLE_MS) settle(key, a);
    }
  };

  /** Records an arrival; false when it is the echo of a change the other path already applied. */
  const note = (key: string, path: OrdersLivePath): boolean => {
    settleDue(false);
    const t = now();
    const a = arrivals.get(key);
    if (a === undefined) {
      arrivals.set(key, path === 'broadcast' ? { first: path, firstAt: t, broadcastAt: t } : { first: path, firstAt: t, postgresAt: t });
      return true;
    }
    if (path === 'broadcast') {
      if (a.broadcastAt !== undefined) return true; // a later change of the same row
      a.broadcastAt = t;
      return a.postgresAt === undefined;
    }
    if (a.postgresAt !== undefined) return true;
    a.postgresAt = t;
    return a.broadcastAt === undefined;
  };

  const flushReport = (): void => {
    settleDue(false);
    if (counts.items > 0 || counts.joins > 0) {
      deps.report(ORDERS_LIVE_SIDE_BY_SIDE_EVENT, { group: 'orders', app: 'explorer', ...counts });
    }
    counts = emptyCounts();
  };

  const armReport = (): void => {
    if (reportTimer !== null) return;
    reportTimer = setTimer(() => {
      reportTimer = null;
      if (!live || off) return;
      flushReport();
      armReport();
    }, ORDERS_LIVE_REPORT_EVERY_MS);
  };

  // ── debounced re-read: restarted by every event and every (re)join ──
  const fire = (gen: number): void => {
    debounceTimer = null;
    if (!live || off || gen !== generation || pending.size === 0) return;
    const kinds = ORDERS_LIVE_ALL_KINDS.filter((k) => pending.has(k));
    const reason = pendingCatchUp ? 'catchup' : 'change';
    pending.clear();
    pendingCatchUp = false;
    refreshes += 1;
    counts.refreshes += 1;
    try {
      deps.refresh(kinds, reason);
    } catch {
      // the next event or join re-reads again
    }
  };

  const schedule = (kinds: readonly OrdersLiveKind[], catchUp: boolean): void => {
    for (const k of kinds) pending.add(k);
    if (catchUp) pendingCatchUp = true;
    if (debounceTimer !== null) clearTimer(debounceTimer);
    const gen = generation;
    debounceTimer = setTimer(() => fire(gen), ORDERS_LIVE_DEBOUNCE_MS);
  };

  const onMessage = (event: string, raw: unknown): void => {
    if (!live || off) return;
    const spec = ORDERS_LIVE_EVENTS[event];
    if (spec === undefined) return; // notifications, Chats list, media views: not ours
    const payload = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const id = payload[spec.idKey];
    if (typeof id !== 'string' || id.length === 0) return;
    if (note(`${spec.kind}:${id}`, 'broadcast')) schedule([spec.kind], false);
  };

  const onStatus = (status: string): void => {
    if (!live || off || status !== 'SUBSCRIBED') return;
    joins += 1;
    counts.joins += 1;
    counts.catch_ups += 1;
    const gen = generation;
    if (joins > 1) {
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
    // Catch-up on every join: whatever changed while the socket was away is re-read.
    schedule(ORDERS_LIVE_ALL_KINDS, true);
  };

  const closeAll = (): void => {
    if (debounceTimer !== null) clearTimer(debounceTimer);
    debounceTimer = null;
    pending.clear();
    pendingCatchUp = false;
    unsubToken();
    unsubToken = () => {};
    if (closeChannel !== null) {
      const close = closeChannel;
      closeChannel = null;
      try {
        close();
      } catch {
        // leaving a shared topic never throws into the app
      }
    }
  };

  const turnOff = (): void => {
    settleDue(true);
    flushReport();
    off = true;
    closeAll();
    arrivals.clear();
  };

  const open = async (gen: number): Promise<void> => {
    let enabled = true;
    try {
      enabled = (await deps.isEnabled()) !== false;
    } catch {
      enabled = true; // default ON: an unreadable switch is not an OFF
    }
    if (!live || gen !== generation) return;
    if (!enabled) {
      off = true;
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
    try {
      closeChannel = deps.openChannel(topic, onMessage, onStatus);
    } catch {
      closeChannel = null;
      return;
    }
    armReport();
  };

  return {
    start() {
      if (live) return;
      live = true;
      off = false;
      joins = 0;
      generation += 1;
      void open(generation).catch(() => undefined);
    },
    stop() {
      if (!live) return;
      if (!off) {
        settleDue(true);
        flushReport();
      }
      live = false;
      generation += 1;
      closeAll();
      if (reportTimer !== null) clearTimer(reportTimer);
      reportTimer = null;
      arrivals.clear();
    },
    notePostgres(kind: OrdersLiveKind, id: string) {
      if (!live || off || typeof id !== 'string' || id.length === 0) return true;
      return note(`${kind}:${id}`, 'postgres');
    },
    state: () => ({
      live,
      off,
      channelOpen: closeChannel !== null,
      joins,
      pending: ORDERS_LIVE_ALL_KINDS.filter((k) => pending.has(k)),
      tracked: arrivals.size,
      refreshes,
    }),
  };
}

// ── one manager per app: the running instance, so sign-out and the postgres path can reach it ──
let current: { userId: string; live: OrdersLive; refs: number } | null = null;

export function acquireOrdersLive(deps: OrdersLiveDeps): () => void {
  if (current !== null && current.userId !== deps.userId) stopOrdersLive();
  if (current === null) {
    current = { userId: deps.userId, live: createOrdersLive(deps), refs: 0 };
    current.live.start();
  }
  const mine = current;
  mine.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mine.refs -= 1;
    if (mine.refs <= 0 && current === mine) stopOrdersLive();
  };
}

/** Sign-out and the last unmount: leaves the topic and reports the last counts. */
export function stopOrdersLive(): void {
  const c = current;
  current = null;
  c?.live.stop();
}

/** The postgres_changes path: true when it should apply this change (always, with no manager). */
export function notePostgresOrdersChange(userId: string, kind: OrdersLiveKind, id: string | null | undefined): boolean {
  if (current === null || current.userId !== userId || typeof id !== 'string') return true;
  return current.live.notePostgres(kind, id);
}

/** Tests and diagnostics. */
export function currentOrdersLive(): OrdersLive | null {
  return current?.live ?? null;
}
