// Issue #4943 B13 group 1 — the Explorer notifications live-update manager (private user:<uid>
// broadcast beside postgres_changes).
//
// MINGLA-INVARIANT: I-NOTIFICATIONS-LIVE-CATCHUP-ONCE | issue #4943 | every join and rejoin of the
//   private user topic runs a catch-up read from the newest created_at seen, and a notification
//   that arrives by catch-up, broadcast and postgres_changes is shown once.
// MINGLA-INVARIANT: I-NOTIFICATIONS-LIVE-KILL-SWITCH | issue #4943 | feature flag
//   realtime_broadcast_notifications = false means no broadcast subscription; sign-out leaves it.
//
// R4/R5 (tester retest): reconcile from the pre-read snapshot, strictly newer than the page edge.
// FAILS-ON-REVERT: drop the catchUp() call from onStatus and T1/T1c fail; insert on 'updated' and
// ADV-1 fails; make apply skip the dedupe
// and T2 fails; drop closeAll() from stop and T3 fails; ignore isEnabled and T4 fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CATCH_UP_LIMIT,
  FETCH_BATCH_MS,
  FETCH_IDS_CHUNK,
  REPORT_EVERY_MS,
  SETTLE_MS,
  SIDE_BY_SIDE_EVENT,
  acquireNotificationsLive,
  createNotificationsLive,
  currentNotificationsLive,
  notePostgresNotification,
  stopNotificationsLive,
  type LivePath,
  type NotificationsLiveDeps,
} from "../notificationsLive.ts";

type Row = { id: string; created_at: string; title?: string };

function rig(opts: { enabled?: boolean | (() => boolean); server?: Row[]; cache?: Row[]; duringPageRead?: (cache: Map<string, Row>) => void } = {}) {
  let t = 1_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextTimer = 1;
  const server: Row[] = [...(opts.server ?? [])];
  const cache = new Map<string, Row>((opts.cache ?? []).map((r) => [r.id, r]));
  const log = {
    opened: [] as string[],
    closed: 0,
    tokenUnsubs: 0,
    authPrepared: 0,
    tokensSet: [] as string[],
    pageReads: 0,
    patched: [] as string[],
    fetchByIds: [] as string[][],
    applied: [] as { ids: string[]; path: LivePath }[],
    removed: [] as string[],
    resyncs: 0,
    reports: [] as { event: string; props: Record<string, string | number> }[],
  };
  let onMessage: (event: string, payload: unknown) => void = () => {};
  let onStatus: (status: string) => void = () => {};
  let onToken: (token: string) => void = () => {};
  const flag = opts.enabled ?? true;
  const deps: NotificationsLiveDeps<Row> = {
    app: "explorer",
    userId: "u-ada",
    isEnabled: () => Promise.resolve(typeof flag === "function" ? flag() : flag),
    prepareAuth: () => {
      log.authPrepared += 1;
      return Promise.resolve();
    },
    subscribeTokenRefresh: (cb) => {
      onToken = cb;
      return () => {
        log.tokenUnsubs += 1;
      };
    },
    setAuthToken: (token) => {
      log.tokensSet.push(token);
    },
    openChannel: (topic, m, s) => {
      log.opened.push(topic);
      onMessage = m;
      onStatus = s;
      return () => {
        log.closed += 1;
      };
    },
    fetchPage: (limit) => {
      log.pageReads += 1;
      opts.duringPageRead?.(cache);
      return Promise.resolve(
        [...server].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, limit),
      );
    },
    fetchByIds: (ids) => {
      log.fetchByIds.push(ids);
      return Promise.resolve(server.filter((r) => ids.includes(r.id)));
    },
    apply: (rows, path) => {
      const inserted: string[] = [];
      for (const r of rows) {
        if (!cache.has(r.id)) inserted.push(r.id);
        cache.set(r.id, r);
      }
      log.applied.push({ ids: rows.map((r) => r.id), path });
      return inserted;
    },
    patch: (rows) => {
      for (const r of rows) {
        if (cache.has(r.id)) {
          cache.set(r.id, r);
          log.patched.push(r.id);
        }
      }
    },
    remove: (ids) => {
      for (const id of ids) cache.delete(id);
      log.removed.push(...ids);
    },
    resync: () => {
      log.resyncs += 1;
    },
    cachedRows: () => [...cache.values()].map((r) => ({ id: r.id, created_at: r.created_at })),
    report: (event, props) => {
      log.reports.push({ event, props });
    },
    now: () => t,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].fn();
      await flush();
    }
    t = end;
    await flush();
  };
  return {
    deps,
    log,
    cache,
    server,
    flush,
    advance,
    msg: (event: string, payload: unknown) => onMessage(event, payload),
    status: (s: string) => onStatus(s),
    token: (tok: string) => onToken(tok),
  };
}

const iso = (s: number) => new Date(Date.UTC(2026, 11, 22, 10, 0, s)).toISOString();
const created = (id: string, at: string) => ({ id: "rt-" + id, notification_id: id, op: "created", app: "explorer", created_at: at });

Deno.test("T1 catch-up after a simulated gap delivers the missed notifications once", async () => {
  const r = rig({ cache: [{ id: "n1", created_at: iso(1) }], server: [{ id: "n1", created_at: iso(1) }] });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  assertEquals(r.log.opened, ["user:u-ada"]);
  assertEquals(r.log.authPrepared, 1, "setAuth runs before the private join");
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals(r.log.pageReads, 1, "first join reconciles one page");

  // The socket drops; two notifications land while it is down; the channel rejoins.
  r.status("CHANNEL_ERROR");
  r.server.push({ id: "n2", created_at: iso(5) }, { id: "n3", created_at: iso(6) });
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals([...r.cache.keys()].sort(), ["n1", "n2", "n3"]);

  // A second rejoin and the late postgres_changes echo do not add them again.
  r.status("SUBSCRIBED");
  await r.flush();
  live.notePostgres("n2");
  assertEquals(r.cache.size, 3);
  assertEquals(live.state().catchUps, 3);
  assertEquals(r.log.pageReads, 3, "one page-sized query per join");

  await r.advance(SETTLE_MS);
  live.stop();
  const report = r.log.reports.find((x) => x.event === SIDE_BY_SIDE_EVENT);
  assert(report);
  assertEquals(report.props.catchup_recovered, 2);
  assertEquals(report.props.first_catchup, 2);
  assertEquals(report.props.items, 2);
});

Deno.test("T1c catch-up recovers an update and a delete missed during the gap", async () => {
  const r = rig({
    cache: [{ id: "a", created_at: iso(1) }, { id: "b", created_at: iso(2) }, { id: "c", created_at: iso(3) }],
    server: [{ id: "a", created_at: iso(1) }, { id: "b", created_at: iso(2) }, { id: "c", created_at: iso(3) }],
  });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.status("SUBSCRIBED");
  await r.flush();
  r.status("CHANNEL_ERROR");
  // During the gap: b is read elsewhere, c is deleted (or soft-deleted: the filter drops it).
  r.server.splice(0, r.server.length, { id: "a", created_at: iso(1) }, { id: "b", created_at: iso(2), title: "read" });
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals([...r.cache.keys()].sort(), ["a", "b"]);
  assertEquals(r.cache.get("b")?.title, "read");
  live.stop();
});

Deno.test("ADV-1 an updated broadcast for a row the list has not loaded is not added (and does not buzz)", async () => {
  const r = rig({ cache: [{ id: "new1", created_at: iso(30) }], server: [{ id: "new1", created_at: iso(30) }, { id: "old99", created_at: iso(1), title: "read" }] });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.msg("notification_updated", { notification_id: "old99", op: "updated", app: "explorer", created_at: iso(1) });
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.cache.has("old99"), false);
  assertEquals(r.log.applied.filter((x) => x.path === "broadcast").length, 0, "nothing inserted, so no haptic");
  // A created + updated pair for the same id in one batch still adds it once.
  r.server.push({ id: "n7", created_at: iso(40) });
  r.msg("notification_created", created("n7", iso(40)));
  r.msg("notification_updated", { notification_id: "n7", op: "updated", app: "explorer", created_at: iso(40) });
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.cache.has("n7"), true);
  live.stop();
});

Deno.test("T1b a gap larger than one catch-up page re-reads the whole list", async () => {
  const many = Array.from({ length: CATCH_UP_LIMIT + 5 }, (_, i) => ({ id: "m" + i, created_at: iso(10 + i) }));
  const r = rig({ cache: [{ id: "n1", created_at: iso(1) }], server: many });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals(r.log.resyncs, 1);
  assertEquals(r.cache.size, 1, "nothing patched; the list is re-read instead");
  live.stop();
});

Deno.test("T2 a duplicate from both paths shows once, and the delay between paths is counted", async () => {
  const r = rig({ cache: [{ id: "n1", created_at: iso(1) }], server: [{ id: "n1", created_at: iso(1) }] });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.status("SUBSCRIBED");
  await r.flush();
  r.server.push({ id: "n9", created_at: iso(9) });

  r.msg("notification_created", created("n9", iso(9)));
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.log.fetchByIds, [["n9"]], "the broadcast carries ids only; the row is fetched");
  assertEquals(r.cache.size, 2);

  // postgres_changes delivers the same row 400 ms after the broadcast arrived; the hook's dedupe
  // (upsertNotificationsInCache / the INSERT handler) keeps one copy.
  await r.advance(200);
  live.notePostgres("n9");
  r.deps.apply([{ id: "n9", created_at: iso(9) }], "broadcast");
  assertEquals([...r.cache.keys()].filter((k) => k === "n9").length, 1);

  // A broadcast for the Host app, or without a notification id, is ignored.
  r.msg("notification_created", { notification_id: "h1", op: "created", app: "host", created_at: iso(10) });
  r.msg("notification_created", { id: "only-realtime-id", op: "created", app: "explorer" });
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.log.fetchByIds.length, 1);

  await r.advance(REPORT_EVERY_MS);
  const report = r.log.reports.find((x) => x.event === SIDE_BY_SIDE_EVENT);
  assert(report, "aggregated counts are reported");
  assertEquals(report.props.items, 1);
  assertEquals(report.props.both_paths, 1);
  assertEquals(report.props.first_broadcast, 1);
  assertEquals(report.props.postgres_lag_le_1s, 1);
  assertEquals(report.props.broadcast_within_2s, 1);
  // Counts only: no ids, no content, no person data.
  for (const [k, v] of Object.entries(report.props)) {
    if (k === "group" || k === "app") continue;
    assertEquals(typeof v, "number", `${k} is a count`);
  }
  assertEquals(report.props.group, "notifications");
  assertEquals(report.props.app, "explorer");
  assert(!JSON.stringify(report.props).includes("n9"));
  assert(!JSON.stringify(report.props).includes("u-ada"));
  live.stop();
});

Deno.test("T2b updates are fetched in one batch; a row the filter no longer returns and a delete leave the list", async () => {
  const r = rig({
    cache: [{ id: "a", created_at: iso(1) }, { id: "b", created_at: iso(2) }, { id: "c", created_at: iso(3) }],
    server: [{ id: "a", created_at: iso(1), title: "read" }],
  });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.msg("notification_updated", { notification_id: "a", op: "updated", app: "explorer", created_at: iso(1) });
  r.msg("notification_updated", { notification_id: "b", op: "updated", app: "explorer", created_at: iso(2) });
  r.msg("notification_deleted", { notification_id: "c", op: "deleted", app: "explorer", created_at: iso(3) });
  assertEquals(r.log.removed, ["c"], "a delete leaves at once");
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.log.fetchByIds, [["a", "b"]]);
  assertEquals(r.cache.get("a")?.title, "read");
  assertEquals(r.log.patched, ["a"], "an update patches in place");
  assertEquals(r.cache.has("b"), false);
  live.stop();
});

Deno.test("T3 logout unsubscribes: the channel closes, the token listener goes, nothing more is applied", async () => {
  const r = rig({ server: [{ id: "n5", created_at: iso(5) }] });
  const release = acquireNotificationsLive(r.deps);
  await r.flush();
  assertEquals(r.log.opened.length, 1);
  r.token("fresh-token");
  assertEquals(r.log.tokensSet, ["fresh-token"], "a refreshed token reaches Realtime");

  r.msg("notification_created", created("n5", iso(5)));
  stopNotificationsLive(); // useAuthSimple SIGNED_OUT
  assertEquals(r.log.closed, 1);
  assertEquals(r.log.tokenUnsubs, 1);
  assertEquals(currentNotificationsLive(), null);
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.log.fetchByIds.length, 0, "a pending batch is dropped after sign-out");
  r.token("late");
  assertEquals(r.log.tokensSet, ["fresh-token"]);
  release(); // the unmount after sign-out is harmless
  assertEquals(r.log.closed, 1);
});

Deno.test("T3b mounts share one channel; the last release leaves it; postgres arrivals reach the running one", async () => {
  const r = rig();
  const a = acquireNotificationsLive(r.deps);
  const b = acquireNotificationsLive(r.deps);
  await r.flush();
  assertEquals(r.log.opened.length, 1);
  notePostgresNotification("u-ada", "p1");
  assertEquals(currentNotificationsLive()?.state().tracked, 1);
  notePostgresNotification("someone-else", "p2");
  assertEquals(currentNotificationsLive()?.state().tracked, 1);
  a();
  assertEquals(r.log.closed, 0);
  b();
  assertEquals(r.log.closed, 1);
  assertEquals(currentNotificationsLive(), null);
});

Deno.test("T4 the flag OFF means no broadcast subscription", async () => {
  const r = rig({ enabled: false });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  assertEquals(r.log.opened.length, 0);
  assertEquals(r.log.authPrepared, 0);
  assertEquals(live.state().off, true);
  live.notePostgres("x");
  assertEquals(live.state().tracked, 0, "nothing is measured while off");
  live.stop();
  assertEquals(r.log.reports.length, 0);
});

Deno.test("T4b an unreadable flag is not an OFF; OFF read on a rejoin leaves the channel", async () => {
  let on = true;
  const r = rig({ enabled: () => on });
  r.deps.isEnabled = () => Promise.reject(new Error("offline"));
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  assertEquals(r.log.opened.length, 1, "default ON");
  r.deps.isEnabled = () => Promise.resolve(on);
  r.status("SUBSCRIBED");
  await r.flush();
  on = false;
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals(r.log.closed, 1);
  assertEquals(live.state().off, true);
  live.stop();
});

Deno.test("R4 a notification another path adds while the page read is in flight is not removed", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: "n" + i, created_at: iso(i) }));
  const r = rig({
    cache: rows,
    server: rows,
    // postgres_changes delivers "fresh" while the catch-up read is on the wire.
    duringPageRead: (cache) => cache.set("fresh", { id: "fresh", created_at: iso(50) }),
  });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals(r.cache.has("fresh"), true, "removed: " + r.log.removed.join(","));
  assertEquals(r.log.removed, []);
  live.stop();
});

Deno.test("R5 rows tied at the full page's oldest created_at (past the limit) are not removed", async () => {
  const newer = Array.from({ length: CATCH_UP_LIMIT - 1 }, (_, i) => ({ id: "n" + i, created_at: iso(100 + i) }));
  const tied = [{ id: "t1", created_at: iso(50) }, { id: "t2", created_at: iso(50) }, { id: "t3", created_at: iso(50) }];
  const r = rig({ cache: [...newer, ...tied], server: [...newer, ...tied] });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  r.status("SUBSCRIBED");
  await r.flush();
  assertEquals(r.log.removed, [], "removed live rows: " + r.log.removed.join(","));
  assertEquals(r.cache.size, CATCH_UP_LIMIT + 2);
  live.stop();
});

Deno.test("R6 by-id reads go in chunks of FETCH_IDS_CHUNK ids", async () => {
  const ids = Array.from({ length: FETCH_IDS_CHUNK * 2 + 5 }, (_, i) => "u" + i);
  const r = rig({ cache: ids.map((id) => ({ id, created_at: iso(1) })), server: ids.map((id) => ({ id, created_at: iso(1) })) });
  const live = createNotificationsLive(r.deps);
  live.start();
  await r.flush();
  for (const id of ids) r.msg("notification_updated", { notification_id: id, op: "updated", app: "explorer", created_at: iso(1) });
  await r.advance(FETCH_BATCH_MS);
  assertEquals(r.log.fetchByIds.map((c) => c.length), [FETCH_IDS_CHUNK, FETCH_IDS_CHUNK, 5]);
  assertEquals(r.log.removed, []);
  live.stop();
});
