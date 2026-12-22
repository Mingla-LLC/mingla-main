// Issue #4943 step B, slice B13, group 1 — the Host notifications live-update manager (a copy of
// app-mobile/src/utils/notificationsLive.ts; keep the two in step). Loaded only through
// ./lazyRealtime, so it stays out of the eager web bundle.
//
// The database sends a PRIVATE Realtime broadcast on 'user:<uid>' for every notification change
// the apps show (migration 20290315104943): event notification_created | notification_updated |
// notification_deleted, payload { notification_id, op, app, created_at } (plus the random `id`
// Realtime adds). Only the owner of the topic may join it (realtime.messages policy
// user_topic_owner_can_receive).
//
// This manager, one per app and per signed-in person:
//   - reads the remote kill switch first (feature_flags.realtime_broadcast_notifications; only an
//     explicit false turns it off) and opens nothing when it is off;
//   - sends the person's token to Realtime before joining (setAuth) and again on every token
//     refresh, then joins 'user:<uid>' with private: true;
//   - on every join and rejoin (SUBSCRIBED) re-reads the visible page (one page-sized query) and
//     reconciles it with the cache by id: new rows are added, changed rows patched, and rows the
//     page no longer holds (deleted, soft-deleted, suppressed) removed, so inserts, updates and
//     deletes missed during a gap (or skipped by the server under load) are all recovered; a gap
//     larger than one page re-reads the whole list; the kill switch is re-checked on a rejoin;
//   - turns each broadcast into the same cache writes the postgres_changes path makes: ids are
//     fetched in one batch (the payload carries no content); a created row is added, an updated
//     row is patched ONLY if the list already holds it (never added), a deleted id is removed;
//     the cache writers dedupe by notification id, so a notification both paths deliver shows once;
//   - records, per created notification id, which path delivered it first (broadcast, postgres or
//     catch-up) and how much later the other one came, and reports aggregated counts only (no
//     ids, no content, no person data) to analytics.
//
// postgres_changes keeps running beside it (side by side, #4943 B13) until the verdict.
// Pure: no React, no Supabase. Every collaborator is injected so tests can drive it.

export type LivePath = "broadcast" | "postgres" | "catchup";
export type LiveApp = "explorer" | "host";

export interface LiveRow {
  id: string;
  created_at: string;
}

export interface NotificationsLiveDeps<Row extends LiveRow> {
  app: LiveApp;
  userId: string;
  /** The remote kill switch. Resolve false only for an explicit OFF. */
  isEnabled: () => Promise<boolean>;
  /** supabase.realtime.setAuth() before joining a private channel. */
  prepareAuth: () => Promise<void>;
  /** Calls back with each refreshed access token; returns its unsubscribe. */
  subscribeTokenRefresh?: (onToken: (token: string) => void) => () => void;
  setAuthToken?: (token: string) => Promise<void> | void;
  /** Opens the private channel; returns its close function. */
  openChannel: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string) => void,
  ) => () => void;
  /** The newest `limit` rows the list shows, newest first (the app's own filter). */
  fetchPage: (limit: number) => Promise<Row[]>;
  /** The rows with these ids that the app's list shows (the app's own filter). */
  fetchByIds: (ids: string[]) => Promise<Row[]>;
  /** Upsert into the cache, deduped by id. Returns the ids that were not there before. */
  apply: (rows: Row[], path: LivePath) => string[];
  /** Replace rows the cache already holds; never adds one. */
  patch: (rows: Row[]) => void;
  remove: (ids: string[]) => void;
  /** Re-read the whole list (a gap larger than one page, or a failed fetch). */
  resync: () => void;
  /** What the cache holds now: id and created_at of each row. */
  cachedRows: () => LiveRow[];
  report: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const NOTIFICATIONS_TOPIC_PREFIX = "user:";
export const NOTIFICATIONS_LIVE_FLAG = "realtime_broadcast_notifications";
export const CATCH_UP_LIMIT = 50;
export const FETCH_BATCH_MS = 200;
/** Ids per by-id read (they go in the URL). */
export const FETCH_IDS_CHUNK = 100;
/** A created id waits this long for the other path before it is counted as missed by it. */
export const SETTLE_MS = 30_000;
export const REPORT_EVERY_MS = 600_000;
export const SIDE_BY_SIDE_EVENT = "realtime_side_by_side";
export const WITHIN_MS = 2_000;

export interface NotificationsLive {
  start: () => void;
  stop: () => void;
  /** The postgres_changes path saw a created notification (call it at arrival). */
  notePostgres: (id: string) => void;
  state: () => {
    live: boolean;
    off: boolean;
    channelOpen: boolean;
    joins: number;
    catchUps: number;
    pendingIds: number;
    tracked: number;
  };
}

interface Arrival {
  first: LivePath;
  firstAt: number;
  broadcastAt?: number;
  postgresAt?: number;
  catchup?: boolean;
}

type Counts = Record<string, number>;

const emptyCounts = (): Counts => ({
  items: 0,
  first_broadcast: 0,
  first_postgres: 0,
  first_catchup: 0,
  both_paths: 0,
  broadcast_within_2s: 0,
  broadcast_missed: 0,
  postgres_missed: 0,
  catchup_recovered: 0,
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
  resyncs: 0,
});

const lagBucket = (ms: number): string =>
  ms <= 250 ? "le_250ms" : ms <= 1000 ? "le_1s" : ms <= 2000 ? "le_2s" : "gt_2s";

export function createNotificationsLive<Row extends LiveRow>(
  deps: NotificationsLiveDeps<Row>,
): NotificationsLive {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const topic = `${NOTIFICATIONS_TOPIC_PREFIX}${deps.userId}`;

  let live = false;
  let off = false;
  let generation = 0;
  let closeChannel: (() => void) | null = null;
  let unsubToken: () => void = () => {};
  let joins = 0;
  let catchUps = 0;
  let ownMaxCreatedAt: string | null = null;
  /** id -> what the broadcast said; created wins over updated. */
  const pending = new Map<string, "created" | "updated">();
  let batchTimer: unknown = null;
  let reportTimer: unknown = null;
  const arrivals = new Map<string, Arrival>();
  let counts = emptyCounts();

  const later = (a: string | null, b: string | null): string | null => {
    if (a === null) return b;
    if (b === null) return a;
    return Date.parse(b) > Date.parse(a) ? b : a;
  };

  const seen = (createdAt: string | undefined | null): void => {
    if (typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt))) {
      ownMaxCreatedAt = later(ownMaxCreatedAt, createdAt);
    }
  };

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
    else if (b - a.firstAt <= WITHIN_MS) counts.broadcast_within_2s += 1;
    if (p === undefined) counts.postgres_missed += 1;
    if (a.catchup && b === undefined) counts.catchup_recovered += 1;
  };

  const settleDue = (all: boolean): void => {
    const t = now();
    for (const [id, a] of [...arrivals]) {
      if (all || t - a.firstAt >= SETTLE_MS) settle(id, a);
    }
  };

  const note = (id: string, path: LivePath): void => {
    if (!live || off || typeof id !== "string" || id.length === 0) return;
    const t = now();
    let a = arrivals.get(id);
    if (a === undefined) {
      a = { first: path, firstAt: t };
      arrivals.set(id, a);
    }
    if (path === "broadcast" && a.broadcastAt === undefined) a.broadcastAt = t;
    if (path === "postgres" && a.postgresAt === undefined) a.postgresAt = t;
    if (path === "catchup") a.catchup = true;
  };

  const flushReport = (): void => {
    settleDue(false);
    if (counts.items > 0 || counts.joins > 0) {
      deps.report(SIDE_BY_SIDE_EVENT, { group: "notifications", app: deps.app, ...counts });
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
    }, REPORT_EVERY_MS);
  };

  // ── broadcast → cache ──
  const flushBatch = async (gen: number): Promise<void> => {
    batchTimer = null;
    if (!live || gen !== generation || pending.size === 0) return;
    const batch = new Map(pending);
    pending.clear();
    const ids = [...batch.keys()];
    let rows: Row[] = [];
    try {
      // Ids travel in the request URL: at most FETCH_IDS_CHUNK per read.
      for (let i = 0; i < ids.length; i += FETCH_IDS_CHUNK) {
        rows = rows.concat(await deps.fetchByIds(ids.slice(i, i + FETCH_IDS_CHUNK)));
      }
    } catch {
      if (live && gen === generation) {
        counts.resyncs += 1;
        deps.resync();
      }
      return;
    }
    if (!live || gen !== generation) return;
    for (const r of rows) seen(r.created_at);
    const created = rows.filter((r) => batch.get(r.id) === "created");
    const updated = rows.filter((r) => batch.get(r.id) === "updated");
    if (created.length > 0) deps.apply(created, "broadcast");
    // An update for a row the list has not loaded is not a new notification: patch only.
    if (updated.length > 0) deps.patch(updated);
    // An id the app's filter no longer returns (soft-deleted, suppressed, deleted) leaves the list.
    const found = new Set(rows.map((r) => r.id));
    const gone = ids.filter((id) => !found.has(id));
    if (gone.length > 0) deps.remove(gone);
  };

  const onMessage = (event: string, raw: unknown): void => {
    if (!live || off) return;
    const payload = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    if (payload.app !== deps.app) return;
    const id = payload.notification_id;
    if (typeof id !== "string" || id.length === 0) return;
    const op = typeof payload.op === "string" ? payload.op : event.replace(/^notification_/, "");
    if (op === "deleted") {
      pending.delete(id);
      deps.remove([id]);
      return;
    }
    if (op === "created") {
      note(id, "broadcast");
      seen(typeof payload.created_at === "string" ? payload.created_at : null);
      pending.set(id, "created");
    } else if (op === "updated") {
      if (!pending.has(id)) pending.set(id, "updated");
    } else {
      return;
    }
    if (batchTimer === null) {
      const gen = generation;
      batchTimer = setTimer(() => void flushBatch(gen).catch(() => undefined), FETCH_BATCH_MS);
    }
  };

  // One page-sized read per join: reconcile the visible page by id (adds, updates, deletes).
  const catchUp = async (gen: number, rejoin: boolean): Promise<void> => {
    const before = deps.cachedRows();
    let maxSeen = ownMaxCreatedAt;
    for (const r of before) maxSeen = later(maxSeen, r.created_at);
    if (maxSeen === null && !rejoin) {
      // First join with nothing loaded: the list's own first read is the authority.
      return;
    }
    catchUps += 1;
    counts.catch_ups += 1;
    let page: Row[];
    try {
      page = await deps.fetchPage(CATCH_UP_LIMIT);
    } catch {
      if (live && gen === generation) {
        counts.resyncs += 1;
        deps.resync();
      }
      return;
    }
    if (!live || gen !== generation) return;
    const full = page.length >= CATCH_UP_LIMIT;
    let oldest: string | null = null;
    for (const r of page) {
      seen(r.created_at);
      if (oldest === null || Date.parse(r.created_at) < Date.parse(oldest)) oldest = r.created_at;
    }
    if (full && (maxSeen === null || (oldest !== null && Date.parse(oldest) > Date.parse(maxSeen)))) {
      // Everything on the page is newer than anything seen: the gap may be larger than a page.
      counts.resyncs += 1;
      deps.resync();
      return;
    }
    // Rows the page covers (all of them when the page is not full) that it no longer returns.
    // Judged only against the snapshot taken BEFORE the read, so a row another path added while
    // the read was in flight is never removed; and when the page is full, only rows strictly
    // newer than its oldest created_at, so rows tied at that edge (past the limit) stay.
    const inPage = new Set(page.map((r) => r.id));
    const floor = full && oldest !== null ? Date.parse(oldest) : -Infinity;
    const gone = before
      .filter((r) => !inPage.has(r.id) && (full ? Date.parse(r.created_at) > floor : true))
      .map((r) => r.id);
    if (gone.length > 0) deps.remove(gone);
    if (page.length === 0) return;
    const inserted = deps.apply(page, "catchup");
    for (const id of inserted) note(id, "catchup");
  };

  const onStatus = (status: string): void => {
    if (!live || off || status !== "SUBSCRIBED") return;
    joins += 1;
    counts.joins += 1;
    const gen = generation;
    const rejoin = joins > 1;
    if (rejoin) {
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
    void catchUp(gen, rejoin).catch(() => undefined);
  };

  const closeAll = (): void => {
    if (batchTimer !== null) clearTimer(batchTimer);
    batchTimer = null;
    pending.clear();
    unsubToken();
    unsubToken = () => {};
    if (closeChannel !== null) {
      const close = closeChannel;
      closeChannel = null;
      close();
    }
  };

  const turnOff = (): void => {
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
      // No channel this time: postgres_changes still delivers; the next start retries.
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
      settleDue(true);
      flushReport();
      live = false;
      generation += 1;
      closeAll();
      if (reportTimer !== null) clearTimer(reportTimer);
      reportTimer = null;
      arrivals.clear();
      ownMaxCreatedAt = null;
    },
    notePostgres(id: string) {
      note(id, "postgres");
    },
    state: () => ({
      live,
      off,
      channelOpen: closeChannel !== null,
      joins,
      catchUps,
      pendingIds: pending.size,
      tracked: arrivals.size,
    }),
  };
}

// ── one manager per app: the running instance, so sign-out and the postgres path can reach it ──
// Every mount acquires it; the last release stops it. Sign-out stops it outright.
let current: { userId: string; live: NotificationsLive; refs: number } | null = null;

export function acquireNotificationsLive<Row extends LiveRow>(deps: NotificationsLiveDeps<Row>): () => void {
  if (current !== null && current.userId !== deps.userId) stopNotificationsLive();
  if (current === null) {
    current = { userId: deps.userId, live: createNotificationsLive(deps), refs: 0 };
    current.live.start();
  }
  const mine = current;
  mine.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mine.refs -= 1;
    if (mine.refs <= 0 && current === mine) stopNotificationsLive();
  };
}

/** Sign-out and the last unmount: closes the channel and reports the last counts. */
export function stopNotificationsLive(): void {
  const c = current;
  current = null;
  c?.live.stop();
}

export function notePostgresNotification(userId: string, id: string): void {
  if (current !== null && current.userId === userId) current.live.notePostgres(id);
}

/** Tests and diagnostics. */
export function currentNotificationsLive(): NotificationsLive | null {
  return current?.live ?? null;
}
