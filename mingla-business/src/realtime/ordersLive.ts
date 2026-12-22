// Issue #4943 step B, slice B13, group 3 — the Host orders live-update manager: the private
// 'event:<event_id>:host' broadcast beside the #4888 orders feed's postgres_changes channel.
//
// The database sends order_changed {order_id, event_id, op} on 'event:<event_id>:host' for every
// order insert, update and delete (migration 20290315164943), ids only. Only a brand team member
// who can read that event's orders may join (realtime.messages policy
// event_host_topic_team_can_receive); no client may write it.
//
// One manager per orders feed (one per signed-in account, see ./ordersFeed.ts, which owns every
// orders channel: I-4888-ORDERS-FEED-SINGLE). It:
//   - reads the remote kill switch first (feature_flags.realtime_broadcast_orders; only an explicit
//     false turns it off) and opens nothing when it is off; re-reads it on every rejoin;
//   - joins only events it KNOWS it may hear: the feed's newest ORDERS_LIVE_MAX_EVENTS events,
//     filtered by one server check (realtime_event_host_topics_for_caller, the policy's own test);
//     a failed check is asked again after 5 s, 15 s, 60 s, then every 5 min; an explicit policy
//     denial (on the first join or any later rejoin) stops that event for good; three failed
//     first joins close it and re-try after 5 s, 15 s, 60 s, then every 5 min;
//   - sends the person's token to Realtime before the first join and on every token refresh;
//   - on every join and rejoin of an event asks the feed to re-read that event (catch-up: a sale
//     may have landed while the socket was away), and turns each order_changed into the same
//     feed change the postgres_changes path makes; the feed's 5 s throttle (I-4888) does the
//     reads, so a burst is one read whichever path delivered it;
//   - shows each change once: a change the other path already delivered is not applied again;
//     the payload's op is only a hint (the server sends one message per row per transaction, so
//     a row created and deleted in one transaction says "created"): the feed re-reads the event
//     either way and never trusts op for data;
//   - records, per order id, which path delivered first and how much later the other came, and
//     reports aggregated counts only (no ids, no amounts, no person data) to analytics.
//
// postgres_changes keeps running beside it (side by side, #4943 B13) until the verdict.
// Pure: no React, no Supabase. Every collaborator is injected so tests can drive it.

export const ORDERS_LIVE_FLAG = "realtime_broadcast_orders";
export const ORDERS_HOST_TOPIC = (eventId: string): string => `event:${eventId}:host`;
/** Private channels per account at most (the feed hears up to 100 events on postgres_changes). */
export const ORDERS_LIVE_MAX_EVENTS = 20;
export const ORDERS_LIVE_MAX_JOIN_ERRORS = 3;
export const ORDERS_LIVE_JOIN_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
export const ORDERS_LIVE_SETTLE_MS = 30_000;
export const ORDERS_LIVE_REPORT_EVERY_MS = 600_000;
export const ORDERS_LIVE_WITHIN_MS = 2_000;
export const ORDERS_LIVE_SIDE_BY_SIDE_EVENT = "realtime_side_by_side";
const DENIED = /unauthori[sz]ed|permission/i;

export type OrdersLivePath = "broadcast" | "postgres";

export interface OrdersHostLiveDeps {
  /** The remote kill switch. Resolve false only for an explicit OFF. */
  isEnabled: () => Promise<boolean>;
  /** Of these event ids, the ones whose host topic this person may receive. */
  canReceive: (eventIds: string[]) => Promise<string[]>;
  prepareAuth: () => Promise<void>;
  subscribeTokenRefresh?: (onToken: (token: string) => void) => () => void;
  setAuthToken?: (token: string) => Promise<void> | void;
  /** Opens one private channel; returns its close. */
  openChannel: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string, error?: string) => void,
  ) => () => void;
  /** An order of this event changed (the feed schedules its throttled re-read). */
  onOrderChange: (eventId: string) => void;
  /** This event's topic (re)joined: re-read it, a change may have been missed. */
  onCatchUp: (eventId: string) => void;
  report: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface OrdersHostLive {
  start: () => void;
  stop: () => void;
  /** The feed's events, newest first. Only the first ORDERS_LIVE_MAX_EVENTS are joined. */
  setEvents: (eventIds: string[]) => void;
  /** The postgres_changes path saw this order change. False: the broadcast already applied it. */
  notePostgres: (orderId: string) => boolean;
  state: () => {
    live: boolean;
    off: boolean;
    open: string[];
    denied: string[];
    retrying: string[];
    joins: number;
    tracked: number;
  };
}

interface EventChannel {
  eventId: string;
  close: (() => void) | null;
  joins: number;
  joinErrors: number;
  retries: number;
  retryTimer: unknown;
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
  denied: 0,
  join_retries: 0,
  channels: 0,
});

const lagBucket = (ms: number): string =>
  ms <= 250 ? "le_250ms" : ms <= 1000 ? "le_1s" : ms <= 2000 ? "le_2s" : "gt_2s";

export function createOrdersHostLive(deps: OrdersHostLiveDeps): OrdersHostLive {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let live = false;
  let off = false;
  /** The kill switch has been read for this run. */
  let ready = false;
  let generation = 0;
  let authed = false;
  let unsubToken: () => void = () => {};
  let wanted: string[] = [];
  let wantedKey = "";
  let checkedKey: string | null = null;
  /** A failed access check, asked again with back-off (no event-set change needed). */
  let checkRetryTimer: unknown = null;
  let checkRetries = 0;
  const channels = new Map<string, EventChannel>();
  const denied = new Set<string>();
  const arrivals = new Map<string, Arrival>();
  let counts = emptyCounts();
  let reportTimer: unknown = null;
  let joinsTotal = 0;

  // ── measurement and dedupe ──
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
    else if (b - a.firstAt <= ORDERS_LIVE_WITHIN_MS) counts.broadcast_within_2s += 1;
    if (p === undefined) counts.postgres_missed += 1;
  };

  const settleDue = (all: boolean): void => {
    const t = now();
    for (const [id, a] of [...arrivals]) {
      if (all || t - a.firstAt >= ORDERS_LIVE_SETTLE_MS) settle(id, a);
    }
  };

  /**
   * Records an arrival and says whether to apply it. A change the OTHER path already delivered
   * (and this path has not yet) is its echo: not applied again.
   */
  const note = (id: string, path: OrdersLivePath): boolean => {
    settleDue(false);
    const t = now();
    const a = arrivals.get(id);
    if (a === undefined) {
      arrivals.set(id, path === "broadcast" ? { first: path, firstAt: t, broadcastAt: t } : { first: path, firstAt: t, postgresAt: t });
      return true;
    }
    if (path === "broadcast") {
      if (a.broadcastAt !== undefined) return true; // a later change of the same order
      a.broadcastAt = t;
      return a.postgresAt === undefined;
    }
    if (a.postgresAt !== undefined) return true;
    a.postgresAt = t;
    return a.broadcastAt === undefined;
  };

  const flushReport = (): void => {
    settleDue(false);
    counts.channels = channels.size;
    if (counts.items > 0 || counts.joins > 0 || counts.denied > 0) {
      deps.report(ORDERS_LIVE_SIDE_BY_SIDE_EVENT, { group: "orders", app: "host", ...counts });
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

  // ── channels ──
  const closeChannel = (ch: EventChannel): void => {
    if (ch.retryTimer !== null) clearTimer(ch.retryTimer);
    ch.retryTimer = null;
    if (ch.close !== null) {
      const c = ch.close;
      ch.close = null;
      try {
        c();
      } catch {
        // a failed leave is the channel's problem, not the feed's
      }
    }
  };

  const openEvent = (ch: EventChannel, gen: number): void => {
    ch.retryTimer = null;
    ch.joinErrors = 0;
    if (!live || off || gen !== generation || channels.get(ch.eventId) !== ch) return;
    const eventId = ch.eventId;
    try {
      ch.close = deps.openChannel(
        ORDERS_HOST_TOPIC(eventId),
        (event, payload) => onMessage(ch, gen, event, payload),
        (status, error) => onStatus(ch, gen, status, error),
      );
    } catch {
      ch.close = null;
    }
  };

  const onMessage = (ch: EventChannel, gen: number, event: string, raw: unknown): void => {
    if (!live || off || gen !== generation || channels.get(ch.eventId) !== ch) return;
    if (event !== "order_changed") return;
    const payload = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const orderId = payload.order_id;
    if (typeof orderId !== "string" || orderId.length === 0) return;
    // The topic names the event: a payload naming another event is not this channel's to apply.
    if (payload.event_id !== undefined && payload.event_id !== ch.eventId) return;
    if (note(orderId, "broadcast")) deps.onOrderChange(ch.eventId);
  };

  const onStatus = (ch: EventChannel, gen: number, status: string, error?: string): void => {
    if (!live || off || gen !== generation || channels.get(ch.eventId) !== ch) return;
    if (status === "CHANNEL_ERROR" && error !== undefined && DENIED.test(error)) {
      // Explicit denial, on the first join or a later rejoin (access was taken away): this event
      // is never tried again (postgres_changes still delivers).
      denied.add(ch.eventId);
      counts.denied += 1;
      closeChannel(ch);
      channels.delete(ch.eventId);
      return;
    }
    if (status === "CHANNEL_ERROR" && ch.joins === 0) {
      ch.joinErrors += 1;
      if (ch.joinErrors >= ORDERS_LIVE_MAX_JOIN_ERRORS) {
        closeChannel(ch);
        counts.join_retries += 1;
        const attempt = ch.retries++;
        ch.retryTimer = setTimer(
          () => openEvent(ch, gen),
          ORDERS_LIVE_JOIN_RETRY_MS[Math.min(attempt, ORDERS_LIVE_JOIN_RETRY_MS.length - 1)],
        );
      }
      return;
    }
    if (status !== "SUBSCRIBED") return;
    ch.joins += 1;
    ch.retries = 0;
    joinsTotal += 1;
    counts.joins += 1;
    counts.catch_ups += 1;
    if (ch.joins > 1) {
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
    deps.onCatchUp(ch.eventId);
  };

  const ensureAuth = async (gen: number): Promise<boolean> => {
    if (authed) return true;
    try {
      await deps.prepareAuth();
    } catch {
      // realtime-js re-sends the token on its heartbeat; a failed first setAuth is not fatal.
    }
    if (!live || off || gen !== generation) return false;
    authed = true;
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
    return true;
  };

  const reconcile = async (gen: number): Promise<void> => {
    if (!live || off || !ready || gen !== generation) return;
    const key = wantedKey;
    if (key === checkedKey) return;
    checkedKey = key;
    const want = wanted.filter((id) => !denied.has(id));
    let allowed: string[] = [];
    if (want.length > 0) {
      try {
        allowed = await deps.canReceive(want);
      } catch {
        // Unknown access: join nothing new now; ask again after 5 s, 15 s, 60 s, then every
        // 5 min (or sooner, on the next event-set change).
        if (checkedKey === key) checkedKey = null;
        if (live && !off && gen === generation && checkRetryTimer === null) {
          const attempt = checkRetries++;
          checkRetryTimer = setTimer(() => {
            checkRetryTimer = null;
            void reconcile(gen).catch(() => undefined);
          }, ORDERS_LIVE_JOIN_RETRY_MS[Math.min(attempt, ORDERS_LIVE_JOIN_RETRY_MS.length - 1)]);
        }
        return;
      }
      checkRetries = 0;
    }
    if (!live || off || gen !== generation || key !== wantedKey) return;
    const keep = new Set(allowed.filter((id) => want.includes(id)));
    for (const [id, ch] of [...channels]) {
      if (!keep.has(id)) {
        closeChannel(ch);
        channels.delete(id);
      }
    }
    const toOpen = [...keep].filter((id) => !channels.has(id));
    if (toOpen.length === 0) return;
    if (!(await ensureAuth(gen))) return;
    if (key !== wantedKey) return;
    for (const id of toOpen) {
      if (channels.has(id)) continue;
      const ch: EventChannel = { eventId: id, close: null, joins: 0, joinErrors: 0, retries: 0, retryTimer: null };
      channels.set(id, ch);
      openEvent(ch, gen);
    }
    armReport();
  };

  const closeAll = (): void => {
    if (checkRetryTimer !== null) clearTimer(checkRetryTimer);
    checkRetryTimer = null;
    checkRetries = 0;
    for (const ch of channels.values()) closeChannel(ch);
    channels.clear();
    unsubToken();
    unsubToken = () => {};
    authed = false;
  };

  const turnOff = (): void => {
    settleDue(true);
    flushReport();
    off = true;
    closeAll();
    arrivals.clear();
  };

  const begin = async (gen: number): Promise<void> => {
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
    ready = true;
    await reconcile(gen);
  };

  return {
    start() {
      if (live) return;
      live = true;
      off = false;
      ready = false;
      checkedKey = null;
      generation += 1;
      void begin(generation).catch(() => undefined);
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
      denied.clear();
      checkedKey = null;
    },
    setEvents(eventIds: string[]) {
      const next = [...new Set(eventIds.filter((id) => typeof id === "string" && id.length > 0))].slice(
        0,
        ORDERS_LIVE_MAX_EVENTS,
      );
      wanted = next;
      wantedKey = [...next].sort().join(",");
      if (live && !off && ready) void reconcile(generation).catch(() => undefined);
    },
    notePostgres(orderId: string) {
      if (!live || off || typeof orderId !== "string" || orderId.length === 0) return true;
      return note(orderId, "postgres");
    },
    state: () => ({
      live,
      off,
      open: [...channels.values()].filter((c) => c.close !== null).map((c) => c.eventId),
      denied: [...denied],
      retrying: [...channels.values()].filter((c) => c.retryTimer !== null).map((c) => c.eventId),
      joins: joinsTotal,
      tracked: arrivals.size,
    }),
  };
}
