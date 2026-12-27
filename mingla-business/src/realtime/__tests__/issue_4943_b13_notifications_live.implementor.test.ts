/**
 * #4943 B13 group 1 — the Host notifications live-update manager: the private user:<uid>
 * broadcast beside postgres_changes, wired to the real React Query cache with Supabase faked.
 *
 *   T1  catch-up after a simulated gap delivers the missed notifications once (and drops a
 *       row soft-deleted during the gap)
 *   ADV-1 an updated broadcast never adds a row the inbox has not loaded
 *   T2  a duplicate from both paths shows once
 *   T3  logout unsubscribes (sign-out stop and the last leave remove the channel)
 *   T4  the flag OFF means no broadcast subscription
 *   T5  the channel is private, setAuth runs before the join and on token refresh, reads keep the
 *       I-PROPOSED-W business filter, and only aggregated counts go to analytics
 *
 * Fails on revert: drop the catch-up from onStatus (T1), skip the id dedupe in
 * upsertBusinessNotifications (T2), drop closeAll from stop (T3), or ignore the flag (T4).
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QueryClient } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");

type Row = {
  id: string;
  user_id: string;
  type: string;
  created_at: string;
  read_at: string | null;
  deleted_at: string | null;
  in_app_suppressed_at: string | null;
  stack: string | null;
};

const USER = "49430000-0000-4000-b130-0000000000a1";
const fake = {
  flag: true as boolean | null,
  server: [] as Row[],
  queries: [] as { table: string; calls: [string, unknown[]][] }[],
  channels: [] as { topic: string; opts: unknown; status?: (s: string) => void; onBroadcast?: (m: unknown) => void }[],
  removed: 0,
  setAuth: [] as (string | null)[],
  authListeners: [] as ((event: string, session: { access_token: string } | null) => void)[],
  authUnsubs: 0,
  onPageRead: null as null | (() => void),
};

function builder(table: string) {
  const calls: [string, unknown[]][] = [];
  fake.queries.push({ table, calls });
  const resolve = () => {
    if (table === "feature_flags") {
      return { data: fake.flag === null ? null : { is_enabled: fake.flag }, error: null };
    }
    if (calls.some(([n, a]) => n === "order" && (a[1] as { ascending?: boolean } | undefined)?.ascending === false)) {
      fake.onPageRead?.();
    }
    let rows = fake.server.filter((r) => r.user_id === USER);
    for (const [name, args] of calls) {
      if (name === "in") rows = rows.filter((r) => (args[1] as string[]).includes(r.id));
      if (name === "gte") rows = rows.filter((r) => Date.parse(r.created_at) >= Date.parse(args[1] as string));
      if (name === "or") rows = rows.filter((r) => r.type.startsWith("stripe.") || r.type.startsWith("business."));
      if (name === "is") rows = rows.filter((r) => r[args[0] as "deleted_at"] === null);
    }
    const order = calls.find(([n]) => n === "order");
    const asc = !order || (order[1][1] as { ascending?: boolean } | undefined)?.ascending !== false;
    rows = [...rows].sort((a, b) => (asc ? 1 : -1) * (Date.parse(a.created_at) - Date.parse(b.created_at)));
    const limit = calls.find(([n]) => n === "limit");
    if (limit) rows = rows.slice(0, limit[1][0] as number);
    return { data: rows, error: null };
  };
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "or", "is", "gte", "order", "limit", "in", "returns", "not"]) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return b;
    };
  }
  b.maybeSingle = () => Promise.resolve(resolve());
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, bad);
  return b;
}

jest.mock("../../services/supabase", () => ({
  supabase: {
    from: (table: string) => builder(table),
    channel: (topic: string, opts: unknown) => {
      const entry: (typeof fake.channels)[number] = { topic, opts };
      fake.channels.push(entry);
      const ch = {
        on: (_type: string, _filter: unknown, handler: (m: unknown) => void) => {
          entry.onBroadcast = handler;
          return ch;
        },
        subscribe: (cb: (s: string) => void) => {
          entry.status = cb;
          return ch;
        },
      };
      return ch;
    },
    removeChannel: async () => {
      fake.removed += 1;
      return "ok";
    },
    realtime: {
      setAuth: async (token: string | null) => {
        fake.setAuth.push(token);
      },
    },
    auth: {
      getSession: async () => ({ data: { session: { access_token: "first-token" } }, error: null }),
      onAuthStateChange: (cb: (event: string, session: { access_token: string } | null) => void) => {
        fake.authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => (fake.authUnsubs += 1) } } };
      },
    },
  },
}));

const captured: { event: string; props: Record<string, unknown> }[] = [];
jest.mock("../../services/postHogService", () => ({
  postHogService: {
    capture: (event: string, props: Record<string, unknown>) => captured.push({ event, props }),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const live = require("../businessNotificationsLive") as typeof import("../businessNotificationsLive");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const core = require("../notificationsLive") as typeof import("../notificationsLive");

const KEY = ["business-notifications", USER] as const;
const iso = (s: number): string => new Date(Date.UTC(2026, 11, 22, 10, 0, s)).toISOString();
const row = (id: string, s: number, type = "business.order_paid"): Row => ({
  id,
  user_id: USER,
  type,
  created_at: iso(s),
  read_at: null,
  deleted_at: null,
  in_app_suppressed_at: null,
  stack: null,
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

let qc: InstanceType<typeof QueryClient>;
const list = (): Row[] => (qc.getQueryData(KEY) as Row[] | undefined) ?? [];
const lastChannel = () => fake.channels[fake.channels.length - 1];
const broadcast = (event: string, payload: Record<string, unknown>): void =>
  lastChannel().onBroadcast?.({ type: "broadcast", event, payload });

beforeEach(() => {
  jest.useFakeTimers();
  qc = new QueryClient();
  fake.flag = true;
  fake.server = [];
  fake.queries = [];
  fake.channels = [];
  fake.removed = 0;
  fake.setAuth = [];
  fake.authListeners = [];
  fake.authUnsubs = 0;
  fake.onPageRead = null;
  captured.length = 0;
});

afterEach(() => {
  core.stopNotificationsLive();
  jest.useRealTimers();
});

describe("#4943 B13 Host notifications live", () => {
  test("R4 a notification added while the page read is in flight is not removed", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => row("n" + i, i));
    fake.server = rows;
    qc.setQueryData(KEY, [...rows].reverse());
    // postgres_changes (the inbox refetch) lands "fresh" while the catch-up read is on the wire.
    fake.onPageRead = () => live.upsertBusinessNotifications(qc, KEY, [row("fresh", 50) as never]);
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    lastChannel().status?.("SUBSCRIBED");
    await settle();
    expect(list().some((r) => r.id === "fresh")).toBe(true);
    leave();
  });

  test("R5 rows tied at the full page's oldest created_at are not removed", async () => {
    const newer = Array.from({ length: core.CATCH_UP_LIMIT - 1 }, (_, i) => row("n" + i, 100 + i));
    const tied = [row("t1", 50), row("t2", 50), row("t3", 50)];
    fake.server = [...newer, ...tied];
    qc.setQueryData(KEY, [...newer].reverse().concat(tied));
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    lastChannel().status?.("SUBSCRIBED");
    await settle();
    expect(list()).toHaveLength(core.CATCH_UP_LIMIT + 2);
    leave();
  });

  test("T1 catch-up after a simulated gap delivers the missed notifications once", async () => {
    fake.server = [row("n1", 1)];
    qc.setQueryData(KEY, [row("n1", 1)]);
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    expect(fake.channels).toHaveLength(1);
    lastChannel().status?.("SUBSCRIBED");
    await settle();

    // Socket drops; two Host notifications and one Explorer one land; the channel rejoins.
    lastChannel().status?.("CHANNEL_ERROR");
    fake.server.push(row("n2", 5), row("n3", 6, "stripe.payout_paid"), row("x1", 7, "friend_request_received"));
    lastChannel().status?.("SUBSCRIBED");
    await settle();
    expect(list().map((r) => r.id)).toEqual(["n3", "n2", "n1"]);

    // Another rejoin and the late postgres_changes echo add nothing.
    lastChannel().status?.("SUBSCRIBED");
    await settle();
    core.notePostgresNotification(USER, "n2");
    expect(list()).toHaveLength(3);

    // During another gap n2 is soft-deleted elsewhere: the rejoin's page read drops it.
    lastChannel().status?.("CHANNEL_ERROR");
    fake.server = fake.server.map((r) => (r.id === "n2" ? { ...r, deleted_at: iso(30) } : r));
    lastChannel().status?.("SUBSCRIBED");
    await settle();
    expect(list().map((r) => r.id)).toEqual(["n3", "n1"]);
    leave();
  });

  test("ADV-1 an updated broadcast for a row the inbox has not loaded is not added", async () => {
    fake.server = [row("new1", 30), row("old99", 1)];
    qc.setQueryData(KEY, [row("new1", 30)]);
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    broadcast("notification_updated", { notification_id: "old99", op: "updated", app: "host", created_at: iso(1) });
    jest.advanceTimersByTime(core.FETCH_BATCH_MS);
    await settle();
    expect(list().map((r) => r.id)).toEqual(["new1"]);
    leave();
  });

  test("T2 a duplicate from both paths shows once", async () => {
    fake.server = [row("n1", 1)];
    qc.setQueryData(KEY, [row("n1", 1)]);
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    lastChannel().status?.("SUBSCRIBED");
    await settle();

    fake.server.push(row("n9", 9));
    // Realtime adds its own random `id`; the row id travels as notification_id.
    broadcast("notification_created", { id: "rt-random", notification_id: "n9", op: "created", app: "host", created_at: iso(9) });
    broadcast("notification_created", { notification_id: "e1", op: "created", app: "explorer", created_at: iso(9) });
    jest.advanceTimersByTime(core.FETCH_BATCH_MS);
    await settle();
    expect(list().map((r) => r.id)).toEqual(["n9", "n1"]);

    // postgres_changes delivers the same row; the inbox refetch / upsert keeps one copy.
    core.notePostgresNotification(USER, "n9");
    live.upsertBusinessNotifications(qc, KEY, [row("n9", 9) as never]);
    expect(list().filter((r) => r.id === "n9")).toHaveLength(1);

    // A soft delete elsewhere: the update fetch no longer returns it, so it leaves the list.
    fake.server = fake.server.map((r) => (r.id === "n9" ? { ...r, deleted_at: iso(20) } : r));
    broadcast("notification_updated", { notification_id: "n9", op: "updated", app: "host", created_at: iso(9) });
    jest.advanceTimersByTime(core.FETCH_BATCH_MS);
    await settle();
    expect(list().map((r) => r.id)).toEqual(["n1"]);

    leave(); // last leave: final counts reported
    const report = captured.find((c) => c.event === core.SIDE_BY_SIDE_EVENT);
    expect(report?.props).toMatchObject({ group: "notifications", app: "host", items: 1, both_paths: 1, first_broadcast: 1 });
    for (const [k, v] of Object.entries(report?.props ?? {})) {
      if (k !== "group" && k !== "app") expect(typeof v).toBe("number");
    }
    expect(JSON.stringify(report?.props)).not.toMatch(/n9|rt-random|4943/);
  });

  test("T3 logout unsubscribes", async () => {
    const leaveTopBar = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    const leaveInbox = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    expect(fake.channels).toHaveLength(1); // one channel for every mount
    fake.authListeners.forEach((cb) => cb("SIGNED_OUT", null)); // sign-out, button or server-side
    await settle();
    expect(fake.removed).toBe(1);
    expect(fake.authUnsubs).toBeGreaterThanOrEqual(1); // the token-refresh listener is gone
    expect(core.currentNotificationsLive()).toBeNull();
    leaveTopBar();
    leaveInbox();
    expect(fake.removed).toBe(1);
  });

  test("T3b the last leave (unmount after sign-out) removes the channel", async () => {
    const a = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    const b = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    a();
    expect(fake.removed).toBe(0);
    b();
    await settle();
    expect(fake.removed).toBe(1);
  });

  test("T4 the flag OFF means no broadcast subscription", async () => {
    fake.flag = false;
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    expect(fake.channels).toHaveLength(0);
    expect(fake.setAuth).toHaveLength(0);
    leave();
  });

  test("T4b a missing flag row is not an OFF (default ON)", async () => {
    fake.flag = null;
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    expect(fake.channels).toHaveLength(1);
    leave();
  });

  test("T5 private channel on user:<uid>, setAuth before the join and on refresh, business filter kept", async () => {
    qc.setQueryData(KEY, [row("n1", 1)]);
    const leave = live.joinBusinessNotificationsLive({ userId: USER, queryClient: qc, listKey: KEY });
    await settle();
    expect(lastChannel().topic).toBe(`user:${USER}`);
    expect(lastChannel().opts).toEqual({ config: { private: true } });
    expect(fake.setAuth).toEqual(["first-token"]);
    fake.authListeners.forEach((cb) => cb("TOKEN_REFRESHED", { access_token: "refreshed" }));
    await settle();
    expect(fake.setAuth).toEqual(["first-token", "refreshed"]);

    lastChannel().status?.("SUBSCRIBED");
    await settle();
    const reads = fake.queries.filter((q) => q.table === "notifications");
    expect(reads.length).toBeGreaterThan(0);
    for (const q of reads) {
      expect(q.calls).toContainEqual(["or", ["type.like.stripe.%,type.like.business.%"]]);
      expect(q.calls).toContainEqual(["is", ["deleted_at", null]]);
    }
    leave();
  });
});

describe("#4943 B13 the two app copies of the manager stay in step", () => {
  test("T6 the Host and Explorer notificationsLive.ts match below their headers", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const body = (p: string): string => {
      const text = fs.readFileSync(p, "utf8");
      return text.slice(text.indexOf("// The database sends a PRIVATE Realtime broadcast"));
    };
    const host = body(path.join(__dirname, "..", "notificationsLive.ts"));
    const explorer = body(path.join(__dirname, "..", "..", "..", "..", "app-mobile", "src", "utils", "notificationsLive.ts"));
    expect(host.length).toBeGreaterThan(1000);
    expect(host).toBe(explorer);
  });
});
