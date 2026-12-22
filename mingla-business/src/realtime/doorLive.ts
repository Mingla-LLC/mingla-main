// Issue #4943 step B, slice B13, group 4 — the Host door live-update manager: the private
// 'event:<event_id>:roster' and 'event:<event_id>:door' broadcasts beside the postgres_changes
// bindings of the guest list (useGuestRosterList) and the "Scan to pay" screen (useDoorPayCode).
//
// The database sends, ids only (migration 20290315174943):
//   event:<id>:roster  roster_changed        {change_id, event_id}       one per event per
//                      transaction (a scan, an admit, a comp, a 5,000-guest import: one message)
//   event:<id>:door    door_pay_code_changed {code_id, event_id, op}     one per code per transaction
// Only someone who can read the event's guest_roster_change_events (event_manager and up) may
// join the roster topic; only someone who can read its door_pay_codes (biz_can_take_door_payment:
// managers and up, and scanners allowed to take payments, including a scanner listed only in
// event_scanners) may join the door topic. No client may write either.
//
// One manager per (event, kind) a screen shows. It:
//   - reads the remote kill switch first (feature_flags.realtime_broadcast_door; only an explicit
//     false turns it off) and opens nothing when it is off; re-reads it on every rejoin;
//   - asks the server which of the event's door topics this person may hear
//     (realtime_event_door_topics_for_caller, the policies' own checks) and joins only a topic it
//     KNOWS it may hear; a "no" is final; a failed check is asked again after 5 s, 15 s, 60 s, then
//     every 5 min;
//   - sends the person's token to Realtime before the join and on every token refresh;
//   - join gate: an explicit denial (unauthorized / permission), on the first join or any later
//     rejoin, stops this topic for good (postgres_changes still delivers); any other channel
//     error or a timeout closes the channel and opens it again after 5 s, 15 s, 60 s, then every
//     5 min (the count restarts after a successful join);
//   - on every join and rejoin asks the screen to re-read (catch-up: a door phone that was
//     offline, a socket that dropped). The screen re-reads the server's truth (the roster RPC,
//     the code row); a message is never counted or applied as data, so a check-in replayed,
//     duplicated or caught up after a gap is never counted twice;
//   - turns each message into one onChange; the screen's own coalescing refresher (the roster's
//     #3281 refresher, React Query for the code) restarts its wait on every event, so a burst
//     is one read whichever path delivered it;
//   - shows each change once: a change the postgres_changes path already delivered is not applied
//     again (and the other way round, through notePostgres). The roster sends one message per
//     transaction carrying its FIRST change id while postgres_changes sends every row: the row
//     with that id is the message's exact echo; a later row within 2 s is counted as folded into
//     it (measurement only: it still asks the refresher, which makes both one read);
//   - records, per change, which path delivered first and how much later the other came, and
//     reports aggregated counts only (no ids, no names, no amounts) to analytics.
//
// postgres_changes keeps running beside it (side by side, #4943 B13) until the verdict.
// Pure: no React, no Supabase. Every collaborator is injected so tests can drive it.

export type DoorLiveKind = "roster" | "door";
export type DoorLivePath = "broadcast" | "postgres";

export const DOOR_LIVE_FLAG = "realtime_broadcast_door";
export const DOOR_LIVE_TOPIC = (eventId: string, kind: DoorLiveKind): string => `event:${eventId}:${kind}`;
export const DOOR_LIVE_EVENTS: Readonly<Record<DoorLiveKind, { event: string; idKey: string }>> = {
  roster: { event: "roster_changed", idKey: "change_id" },
  door: { event: "door_pay_code_changed", idKey: "code_id" },
};
export const DOOR_LIVE_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
export const DOOR_LIVE_SETTLE_MS = 30_000;
export const DOOR_LIVE_REPORT_EVERY_MS = 600_000;
export const DOOR_LIVE_WITHIN_MS = 2_000;
/** A first join within this long of the screen's last read skips its catch-up read. */
export const DOOR_LIVE_FRESH_MS = 5_000;
export const DOOR_LIVE_SIDE_BY_SIDE_EVENT = "realtime_side_by_side";
const DENIED = /unauthori[sz]ed|permission/i;

export interface DoorLiveDeps {
  eventId: string;
  kind: DoorLiveKind;
  /** The remote kill switch. Resolve false only for an explicit OFF. */
  isEnabled: () => Promise<boolean>;
  /** The door topics of this event this person may receive (the policies' own checks). */
  canReceive: (eventId: string) => Promise<DoorLiveKind[]>;
  prepareAuth: () => Promise<void>;
  subscribeTokenRefresh?: (onToken: (token: string) => void) => () => void;
  setAuthToken?: (token: string) => Promise<void> | void;
  /** Opens one private channel; returns its close. */
  openChannel: (
    topic: string,
    onMessage: (event: string, payload: unknown) => void,
    onStatus: (status: string, error?: string) => void,
  ) => () => void;
  /** A change arrived on the broadcast path (the roster change id or the code id). */
  onChange: (id: string) => void;
  /** The topic (re)joined: re-read, something may have changed while the socket was away. */
  onCatchUp: () => void;
  /**
   * True when the screen's data is fresh enough (read under DOOR_LIVE_FRESH_MS ago) that the FIRST
   * join's catch-up would repeat the read the screen just made. Rejoins always catch up.
   */
  isFresh?: () => boolean;
  report: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface DoorLive {
  start: () => void;
  stop: () => void;
  /** postgres_changes saw this change (roster row id or code id). False: the broadcast already applied it. */
  /**
   * postgres_changes saw this change. `version` names the row's state (door codes: status and
   * timestamps); a row is only an echo when that exact state was already shown (noteShown).
   */
  notePostgres: (id: string, version?: string) => boolean;
  /** The screen now shows this state of the row (door codes): a later postgres row in it is an echo. */
  noteShown: (id: string, version: string) => void;
  state: () => {
    live: boolean;
    off: boolean;
    denied: boolean;
    open: boolean;
    joins: number;
    retrying: boolean;
    tracked: number;
  };
}

interface Arrival {
  first: DoorLivePath;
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
  folded: 0,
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
  fresh_skips: 0,
  denied: 0,
  join_retries: 0,
});

const lagBucket = (ms: number): string =>
  ms <= 250 ? "le_250ms" : ms <= 1000 ? "le_1s" : ms <= 2000 ? "le_2s" : "gt_2s";

/** A roster change id (a bigint as text); NaN when it is not one. */
const changeNo = (id: string): number => (/^[0-9]{1,15}$/.test(id) ? Number(id) : Number.NaN);

export function createDoorLive(deps: DoorLiveDeps): DoorLive {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const spec = DOOR_LIVE_EVENTS[deps.kind];
  const topic = DOOR_LIVE_TOPIC(deps.eventId, deps.kind);
  const roster = deps.kind === "roster";

  let live = false;
  let off = false;
  let denied = false;
  let generation = 0;
  let close: (() => void) | null = null;
  let joined = 0;
  let joinsTotal = 0;
  let attempts = 0;
  let retryTimer: unknown = null;
  let reportTimer: unknown = null;
  let unsubToken: () => void = () => {};
  const arrivals = new Map<string, Arrival>();
  /** The last roster message: its first change id and when it came. */
  let lastRoster: { no: number; at: number } | null = null;
  /** Door codes: the states (version) of each code the screen has shown, newest last (at most 8). */
  const shown = new Map<string, string[]>();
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
    else if (b - a.firstAt <= DOOR_LIVE_WITHIN_MS) counts.broadcast_within_2s += 1;
    if (p === undefined) counts.postgres_missed += 1;
  };

  const settleDue = (all: boolean): void => {
    const t = now();
    for (const [key, a] of [...arrivals]) {
      if (all || t - a.firstAt >= DOOR_LIVE_SETTLE_MS) settle(key, a);
    }
  };

  /** Records an arrival; false when it is the echo of a change the other path already applied. */
  const note = (id: string, path: DoorLivePath): boolean => {
    settleDue(false);
    const t = now();
    const no = roster ? changeNo(id) : Number.NaN;
    if (roster && path === "broadcast" && !Number.isNaN(no)) {
      lastRoster = { no, at: t };
      // Rows of the same transaction that postgres_changes delivered first fold into this message.
      for (const [key, a] of [...arrivals]) {
        const k = changeNo(key);
        if (a.broadcastAt === undefined && a.first === "postgres" && k > no && t - a.firstAt <= DOOR_LIVE_WITHIN_MS) {
          arrivals.delete(key);
          counts.folded += 1;
        }
      }
    }
    const a = arrivals.get(id);
    if (a === undefined) {
      if (roster && path === "postgres" && !Number.isNaN(no) && lastRoster !== null && no > lastRoster.no &&
          t - lastRoster.at <= DOOR_LIVE_WITHIN_MS) {
        // Most likely a later row of the transaction the last roster message announced: counted
        // as its echo, not as a missed broadcast. It still asks for a refresh (it could be another
        // transaction whose message is late); the screen's refresher folds both into one read.
        counts.folded += 1;
        return true;
      }
      arrivals.set(id, path === "broadcast" ? { first: path, firstAt: t, broadcastAt: t } : { first: path, firstAt: t, postgresAt: t });
      return true;
    }
    if (path === "broadcast") {
      if (a.broadcastAt !== undefined) return true; // a later change of the same code
      a.broadcastAt = t;
      return a.postgresAt === undefined;
    }
    if (a.postgresAt !== undefined) return true;
    a.postgresAt = t;
    return a.broadcastAt === undefined;
  };

  const flushReport = (): void => {
    settleDue(false);
    if (counts.items > 0 || counts.joins > 0 || counts.denied > 0 || counts.folded > 0) {
      deps.report(DOOR_LIVE_SIDE_BY_SIDE_EVENT, { group: "door", app: "host", kind: deps.kind, ...counts });
    }
    counts = emptyCounts();
  };

  const armReport = (): void => {
    if (reportTimer !== null) return;
    reportTimer = setTimer(() => {
      reportTimer = null;
      if (!live || off || denied) return;
      flushReport();
      armReport();
    }, DOOR_LIVE_REPORT_EVERY_MS);
  };

  // ── the channel ──
  const closeChannel = (): void => {
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
    if (close !== null) {
      const c = close;
      close = null;
      try {
        c();
      } catch {
        // a failed leave is the channel's problem, not the screen's
      }
    }
  };

  const retryLater = (gen: number, run: () => void): void => {
    if (retryTimer !== null) return;
    counts.join_retries += 1;
    const wait = DOOR_LIVE_RETRY_MS[Math.min(attempts, DOOR_LIVE_RETRY_MS.length - 1)];
    attempts += 1;
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (!live || off || denied || gen !== generation) return;
      run();
    }, wait);
  };

  const stopForGood = (): void => {
    denied = true;
    counts.denied += 1;
    closeChannel();
  };

  const onMessage = (gen: number, event: string, raw: unknown): void => {
    if (!live || off || denied || gen !== generation) return;
    if (event !== spec.event) return;
    const payload = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const id = payload[spec.idKey];
    if (typeof id !== "string" || id.length === 0) return;
    // The topic names the event: a payload naming another event is not this channel's to apply.
    if (payload.event_id !== undefined && payload.event_id !== deps.eventId) return;
    if (note(id, "broadcast")) deps.onChange(id);
  };

  const onStatus = (gen: number, status: string, error?: string): void => {
    if (!live || off || denied || gen !== generation) return;
    if (status === "CHANNEL_ERROR" && error !== undefined && DENIED.test(error)) {
      // Explicit denial, on the first join or a later rejoin (access was taken away): never again.
      stopForGood();
      return;
    }
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      // Transient: leave and come back after 5 s, 15 s, 60 s, then every 5 min.
      closeChannel();
      retryLater(gen, () => openTopic(gen));
      return;
    }
    if (status !== "SUBSCRIBED") return;
    joined += 1;
    joinsTotal += 1;
    attempts = 0;
    counts.joins += 1;
    let fresh = false;
    if (joined === 1 && deps.isFresh) {
      try {
        fresh = deps.isFresh() === true;
      } catch {
        fresh = false;
      }
    }
    if (fresh) counts.fresh_skips += 1;
    else counts.catch_ups += 1;
    if (joined > 1) {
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
    if (fresh) return; // the screen read moments ago: no second full read on open
    try {
      deps.onCatchUp();
    } catch {
      // the next join or event re-reads again
    }
  };

  const openTopic = (gen: number): void => {
    if (!live || off || denied || gen !== generation || close !== null) return;
    try {
      close = deps.openChannel(
        topic,
        (event, payload) => onMessage(gen, event, payload),
        (status, error) => onStatus(gen, status, error),
      );
    } catch {
      close = null;
      retryLater(gen, () => openTopic(gen));
    }
  };

  const check = async (gen: number): Promise<void> => {
    if (!live || off || denied || gen !== generation) return;
    let allowed: DoorLiveKind[];
    try {
      allowed = await deps.canReceive(deps.eventId);
    } catch {
      // Unknown access: ask again after 5 s, 15 s, 60 s, then every 5 min.
      if (live && !off && !denied && gen === generation) retryLater(gen, () => void check(gen).catch(() => undefined));
      return;
    }
    if (!live || off || denied || gen !== generation) return;
    if (!allowed.includes(deps.kind)) {
      // The server says no: this person cannot read this data today. Final.
      stopForGood();
      return;
    }
    attempts = 0;
    try {
      await deps.prepareAuth();
    } catch {
      // realtime-js re-sends the token on its heartbeat; a failed first setAuth is not fatal.
    }
    if (!live || off || denied || gen !== generation) return;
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
    openTopic(gen);
    armReport();
  };

  const closeAll = (): void => {
    closeChannel();
    unsubToken();
    unsubToken = () => {};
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
    await check(gen);
  };

  return {
    start() {
      if (live) return;
      live = true;
      off = false;
      denied = false;
      joined = 0;
      attempts = 0;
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
      lastRoster = null;
      shown.clear();
    },
    notePostgres(id: string, version?: string) {
      if (!live || off || denied || typeof id !== "string" || id.length === 0) return true;
      const echo = !note(id, "postgres");
      if (!echo) return true;
      // A door code changes state several times (opened, then paid): the broadcast that came first
      // may have re-read an earlier state, so a postgres row is an echo only when the screen already
      // shows that exact state. Without a version (the roster) the arrival match decides.
      if (version === undefined) return false;
      return !(shown.get(id) ?? []).includes(version);
    },
    noteShown(id: string, version: string) {
      if (typeof id !== "string" || id.length === 0 || typeof version !== "string") return;
      const list = (shown.get(id) ?? []).filter((v) => v !== version);
      list.push(version);
      shown.set(id, list.slice(-8));
    },
    state: () => ({
      live,
      off,
      denied,
      open: close !== null,
      joins: joinsTotal,
      retrying: retryTimer !== null,
      tracked: arrivals.size,
    }),
  };
}

// ── every running manager, so sign-out stops them all at once ──
const running = new Set<DoorLive>();
let blocked = false;

/** Starts a manager unless the person just signed out; returns its stop. */
export function acquireDoorLive(deps: DoorLiveDeps): { live: DoorLive; release: () => void } {
  const live = createDoorLive(deps);
  let released = false;
  if (!blocked) {
    running.add(live);
    live.start();
  }
  return {
    live,
    release: () => {
      if (released) return;
      released = true;
      running.delete(live);
      live.stop();
    },
  };
}

/** Sign-out: every door topic is left now, and none opens until the next sign-in. */
export function stopAllDoorLive(): void {
  blocked = true;
  for (const live of [...running]) live.stop();
  running.clear();
}

/** Sign-in: new screens may open door topics again. */
export function allowDoorLive(): void {
  blocked = false;
}

/** Tests and diagnostics. */
export function runningDoorLive(): number {
  return running.size;
}
