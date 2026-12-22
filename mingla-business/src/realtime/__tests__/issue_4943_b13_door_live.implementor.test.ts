/**
 * #4943 B13 group 4 — the Host door live-update manager (./doorLive.ts) and its Supabase side
 * (./doorTopics.ts): the private event:<id>:roster and event:<id>:door broadcasts beside the
 * postgres_changes bindings of the guest list and the Scan to pay screen, with Supabase faked.
 *
 *   D1  catch-up: every join and rejoin asks the screen to re-read; the kill switch is re-read on
 *       every rejoin and OFF there closes the topic
 *   D2  join gate: the server's access check decides (a "no" opens nothing, for good); a failed
 *       check is asked again after 5 s, 15 s, 60 s, then every 5 min
 *   D3  an explicit denial stops the topic for good, even after a successful join; transient
 *       errors and timeouts reopen after 5 s, 15 s, 60 s, 300 s, and the count restarts after a
 *       successful join
 *   D4  each change once: a change both paths deliver is applied once in either order; a roster
 *       message's later rows from postgres_changes are counted as folded (not as missed) and still
 *       ask for a refresh; a payload naming another event, another event name or no id is ignored
 *   D5  offline door phone: check-ins made while it was away are caught up by ONE re-read on
 *       rejoin, and replayed or duplicated messages never count a check-in twice (the screen
 *       shows the server's count, never a count of messages)
 *   D6  flag OFF: no access check, no channel; an unreadable flag is ON
 *   D7  logout stops every door topic at once; nothing opens again until the next sign-in
 *   D8  one shared private channel per topic however many screens listen; a screen that joins an
 *       already-joined topic gets its own catch-up; the last to leave closes it; setAuth runs
 *       before the join
 *   D9  analytics get counts only (no ids)
 *
 * Fails on revert: drop the SUBSCRIBED onCatchUp (D1, D5), the canReceive gate (D2), the denial
 * stop or the retry back-off (D3), the echo check or the event_id check (D4), the isEnabled read
 * (D6), stopAllDoorLive (D7), the topic sharing (D8), or put an id in the report (D9).
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const EV = "49430000-0000-4000-b13d-0000000000e1";
const EV2 = "49430000-0000-4000-b13d-0000000000e2";

type Handler = (payload: unknown) => void;
interface FakeChannel {
  topic: string;
  opts: unknown;
  bindings: { type: string; filter: Record<string, unknown>; handler: Handler }[];
  status?: (s: string, err?: Error) => void;
  removed: boolean;
}

const fake = {
  flag: true as boolean | null,
  allowed: ["roster", "door"] as string[],
  rpcFails: false,
  rpcCalls: 0,
  channels: [] as FakeChannel[],
  order: [] as string[],
  authListeners: [] as ((event: string, session: { access_token: string } | null) => void)[],
};

jest.mock("../../services/supabase", () => ({
  supabase: {
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) b[m] = () => b;
      b.maybeSingle = async () => ({ data: fake.flag === null ? null : { is_enabled: fake.flag }, error: null });
      return b;
    },
    rpc: async (fn: string, args: { p_event_id: string }) => {
      fake.rpcCalls += 1;
      fake.order.push(`rpc ${fn} ${args.p_event_id}`);
      if (fake.rpcFails) return { data: null, error: new Error("timeout") };
      return { data: [...fake.allowed], error: null };
    },
    channel: (topic: string, opts?: unknown) => {
      const existing = fake.channels.find((c) => c.topic === topic && !c.removed);
      if (existing) throw new Error(`channel ${topic} opened twice`);
      const ch: FakeChannel = { topic, opts, bindings: [], removed: false };
      fake.channels.push(ch);
      fake.order.push(`open ${topic}`);
      return chanApi(ch);
    },
    removeChannel: async (api: { __ch: FakeChannel }) => {
      api.__ch.removed = true;
      fake.order.push(`close ${api.__ch.topic}`);
      return "ok";
    },
    realtime: {
      setAuth: async () => {
        fake.order.push("setAuth");
      },
    },
    auth: {
      getSession: async () => ({ data: { session: { access_token: "first-token" } }, error: null }),
      onAuthStateChange: (cb: (event: string, session: { access_token: string } | null) => void) => {
        fake.authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
  },
}));

function chanApi(ch: FakeChannel) {
  const api = {
    __ch: ch,
    on: (type: string, filter: Record<string, unknown>, handler: Handler) => {
      ch.bindings.push({ type, filter, handler });
      return api;
    },
    subscribe: (cb?: (s: string, err?: Error) => void) => {
      ch.status = cb;
      return api;
    },
  };
  return api;
}

const captured: { event: string; props: Record<string, unknown> }[] = [];
jest.mock("../../services/postHogService", () => ({
  postHogService: {
    capture: (event: string, props: Record<string, unknown>) => captured.push({ event, props }),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const core = require("../doorLive") as typeof import("../doorLive");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const topics = require("../doorTopics") as typeof import("../doorTopics");

const openTopics = (): FakeChannel[] => fake.channels.filter((c) => !c.removed);
const chanOf = (topic: string): FakeChannel | undefined => openTopics().find((c) => c.topic === topic);
const status = (topic: string, s: string, err?: string): void => {
  const ch = chanOf(topic);
  if (!ch?.status) throw new Error(`no channel ${topic}`);
  ch.status(s, err === undefined ? undefined : new Error(err));
};
const broadcast = (topic: string, event: string, payload: unknown): void => {
  const ch = chanOf(topic);
  if (!ch) throw new Error(`no channel ${topic}`);
  for (const b of ch.bindings) if (b.type === "broadcast") b.handler({ event, payload });
};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const roster = (e = EV): string => `event:${e}:roster`;
const door = (e = EV): string => `event:${e}:door`;

interface Screen {
  changes: string[];
  catchUps: number;
  live: import("../doorLive").DoorLive;
  release: () => void;
}
const mount = (kind: "roster" | "door", eventId = EV): Screen => {
  const s = { changes: [] as string[], catchUps: 0 } as Screen;
  const { live, release } = topics.startDoorLive({
    eventId,
    kind,
    onChange: (id) => s.changes.push(id),
    onCatchUp: () => {
      s.catchUps += 1;
    },
  });
  s.live = live;
  s.release = release;
  return s;
};

beforeEach(() => {
  jest.useFakeTimers();
  fake.flag = true;
  fake.allowed = ["roster", "door"];
  fake.rpcFails = false;
  fake.rpcCalls = 0;
  fake.channels = [];
  fake.order = [];
  captured.length = 0;
  core.allowDoorLive();
});

afterEach(async () => {
  core.stopAllDoorLive();
  core.allowDoorLive();
  await flush();
  jest.useRealTimers();
});

describe("D1 catch-up on every join and rejoin", () => {
  test("SUBSCRIBED re-reads; a rejoin re-reads again and re-reads the kill switch", async () => {
    const s = mount("roster");
    await flush();
    expect(chanOf(roster())).toBeDefined();
    status(roster(), "SUBSCRIBED");
    expect(s.catchUps).toBe(1);
    status(roster(), "SUBSCRIBED");
    expect(s.catchUps).toBe(2);
    fake.flag = false;
    status(roster(), "SUBSCRIBED");
    await flush();
    expect(s.live.state().off).toBe(true);
    expect(chanOf(roster())).toBeUndefined();
    s.release();
  });
});

describe("D1b no extra roster read on open", () => {
  test("the first join skips its catch-up when the screen read under 5 s ago; rejoins always catch up", async () => {
    let readAt = 0;
    let now = 100_000;
    const catchUps: number[] = [];
    const { live, release } = topics.startDoorLive({
      eventId: EV,
      kind: "roster",
      onChange: () => undefined,
      onCatchUp: () => catchUps.push(now),
      isFresh: () => readAt > 0 && now - readAt < core.DOOR_LIVE_FRESH_MS,
    });
    readAt = now - 1_000; // the screen's own first read, 1 s ago
    await flush();
    status(roster(), "SUBSCRIBED");
    expect(catchUps).toEqual([]);
    now += 60_000;
    status(roster(), "SUBSCRIBED");
    expect(catchUps).toHaveLength(1);
    expect(live.state().joins).toBe(2);
    release();
  });

  test("a first join with stale or no data still catches up", async () => {
    const catchUps: string[] = [];
    const a = topics.startDoorLive({ eventId: EV, kind: "roster", onChange: () => undefined, onCatchUp: () => catchUps.push("a"), isFresh: () => false });
    await flush();
    status(roster(), "SUBSCRIBED");
    expect(catchUps).toEqual(["a"]);
    a.release();
  });
});

describe("D2 join gate: the server's access check", () => {
  test("a person who cannot read the roster (a scanner) never joins it, and is not asked again", async () => {
    fake.allowed = ["door"];
    const r = mount("roster");
    const d = mount("door");
    await flush();
    expect(chanOf(roster())).toBeUndefined();
    expect(r.live.state().denied).toBe(true);
    expect(chanOf(door())).toBeDefined();
    const calls = fake.rpcCalls;
    jest.advanceTimersByTime(600_000);
    await flush();
    expect(fake.rpcCalls).toBe(calls);
    r.release();
    d.release();
  });

  test("a failed check is asked again after 5 s, 15 s, 60 s, then every 5 min", async () => {
    fake.rpcFails = true;
    const s = mount("roster");
    await flush();
    expect(fake.rpcCalls).toBe(1);
    for (const [wait, calls] of [[4_999, 1], [1, 2], [15_000, 3], [60_000, 4], [300_000, 5], [300_000, 6]] as const) {
      jest.advanceTimersByTime(wait);
      await flush();
      expect(fake.rpcCalls).toBe(calls);
    }
    fake.rpcFails = false;
    jest.advanceTimersByTime(300_000);
    await flush();
    expect(chanOf(roster())).toBeDefined();
    s.release();
  });
});

describe("D3 denial is final; transient errors back off", () => {
  test("a denial after a successful join stops the topic for good", async () => {
    const s = mount("door");
    await flush();
    status(door(), "SUBSCRIBED");
    status(door(), "CHANNEL_ERROR", "Unauthorized: You do not have permissions to read from this Channel topic");
    expect(chanOf(door())).toBeUndefined();
    expect(s.live.state().denied).toBe(true);
    jest.advanceTimersByTime(3_600_000);
    await flush();
    expect(chanOf(door())).toBeUndefined();
    s.release();
  });

  test("transient errors reopen after 5 s, 15 s, 60 s, 300 s; a successful join restarts the count", async () => {
    const s = mount("roster");
    await flush();
    const opens = (): number => fake.order.filter((o) => o === `open ${roster()}`).length;
    expect(opens()).toBe(1);
    for (const [wait, n] of [[5_000, 2], [15_000, 3], [60_000, 4], [300_000, 5], [300_000, 6]] as const) {
      status(roster(), n % 2 === 0 ? "CHANNEL_ERROR" : "TIMED_OUT", "socket closed");
      expect(chanOf(roster())).toBeUndefined();
      jest.advanceTimersByTime(wait - 1);
      await flush();
      expect(opens()).toBe(n - 1);
      jest.advanceTimersByTime(1);
      await flush();
      expect(opens()).toBe(n);
    }
    status(roster(), "SUBSCRIBED");
    status(roster(), "CHANNEL_ERROR", "socket closed");
    jest.advanceTimersByTime(5_000);
    await flush();
    expect(opens()).toBe(7);
    expect(s.live.state().denied).toBe(false);
    s.release();
  });
});

describe("D4 each change once", () => {
  test("door: a code both paths deliver is applied once, in either order", async () => {
    const s = mount("door");
    await flush();
    status(door(), "SUBSCRIBED");
    broadcast(door(), "door_pay_code_changed", { code_id: "c1", event_id: EV, op: "updated" });
    expect(s.changes).toEqual(["c1"]);
    expect(s.live.notePostgres("c1")).toBe(false);
    expect(s.live.notePostgres("c2")).toBe(true);
    broadcast(door(), "door_pay_code_changed", { code_id: "c2", event_id: EV, op: "updated" });
    expect(s.changes).toEqual(["c1"]);
    s.release();
  });

  test("door (tester probe): a later 'paid' postgres row of the same code within 30 s is applied, not dropped as an echo", async () => {
    const s = mount("door");
    await flush();
    status(door(), "SUBSCRIBED");
    // The guest opens the pay link: the broadcast arrives first and the screen re-reads "opened".
    broadcast(door(), "door_pay_code_changed", { code_id: "c1", event_id: EV, op: "updated" });
    expect(s.changes).toEqual(["c1"]);
    s.live.noteShown("c1", "opened|t1||||");
    // 10 s later the guest pays: postgres_changes delivers "paid" before its broadcast.
    jest.advanceTimersByTime(10_000);
    expect(s.live.notePostgres("c1", "paid|t1|t2|o1|")).toBe(true);
    s.release();
  });

  test("door: the postgres row of the state the broadcast's re-read already shows is an echo", async () => {
    const s = mount("door");
    await flush();
    status(door(), "SUBSCRIBED");
    broadcast(door(), "door_pay_code_changed", { code_id: "c1", event_id: EV, op: "updated" });
    s.live.noteShown("c1", "opened|t1||||");
    expect(s.live.notePostgres("c1", "opened|t1||||")).toBe(false);
    s.release();
  });

  test("roster: the exact echo is skipped; later rows of the same transaction fold (measured, still refreshed)", async () => {
    const s = mount("roster");
    await flush();
    status(roster(), "SUBSCRIBED");
    // postgres_changes first for row 101, then the transaction's message (first id 100), then 102.
    expect(s.live.notePostgres("101")).toBe(true);
    broadcast(roster(), "roster_changed", { change_id: "100", event_id: EV });
    expect(s.changes).toEqual(["100"]);
    expect(s.live.notePostgres("100")).toBe(false);
    expect(s.live.notePostgres("102")).toBe(true);
    s.release();
    await flush();
    const report = captured.find((c) => c.props.group === "door");
    expect(report?.props.folded).toBe(2);
    expect(report?.props.both_paths).toBe(1);
    expect(report?.props.broadcast_missed).toBe(0);
  });

  test("a payload naming another event, another event name, or no id is ignored", async () => {
    const s = mount("roster");
    await flush();
    status(roster(), "SUBSCRIBED");
    broadcast(roster(), "roster_changed", { change_id: "7", event_id: EV2 });
    broadcast(roster(), "door_pay_code_changed", { code_id: "c1", event_id: EV });
    broadcast(roster(), "roster_changed", { event_id: EV });
    broadcast(roster(), "roster_changed", { change_id: 7, event_id: EV });
    expect(s.changes).toEqual([]);
    s.release();
  });
});

describe("D5 an offline door phone catches up without double-counting", () => {
  test("check-ins made while away come back with one re-read; replays never count twice", async () => {
    // The server's truth and the screen: the screen always shows what it last read.
    const checkedIn = new Set<string>();
    let shown = 0;
    let reads = 0;
    const read = (): void => {
      reads += 1;
      shown = checkedIn.size;
    };
    const { release } = topics.startDoorLive({ eventId: EV, kind: "roster", onChange: read, onCatchUp: read });
    await flush();
    status(roster(), "SUBSCRIBED");
    expect(shown).toBe(0);
    checkedIn.add("guest-1");
    broadcast(roster(), "roster_changed", { change_id: "1", event_id: EV });
    expect(shown).toBe(1);
    // Offline: the socket drops; two other phones check two guests in meanwhile.
    status(roster(), "CHANNEL_ERROR", "socket closed");
    checkedIn.add("guest-2");
    checkedIn.add("guest-3");
    expect(shown).toBe(1);
    jest.advanceTimersByTime(5_000);
    await flush();
    const readsBefore = reads;
    status(roster(), "SUBSCRIBED");
    expect(reads).toBe(readsBefore + 1);
    expect(shown).toBe(3);
    // Realtime replays the old message and a duplicate of the newest: still three.
    broadcast(roster(), "roster_changed", { change_id: "1", event_id: EV });
    broadcast(roster(), "roster_changed", { change_id: "2", event_id: EV });
    broadcast(roster(), "roster_changed", { change_id: "2", event_id: EV });
    expect(shown).toBe(3);
    release();
  });
});

describe("D6 kill switch", () => {
  test("flag OFF: no access check, no channel", async () => {
    fake.flag = false;
    const s = mount("roster");
    await flush();
    expect(fake.rpcCalls).toBe(0);
    expect(openTopics()).toHaveLength(0);
    expect(s.live.state().off).toBe(true);
    s.release();
  });

  test("an unreadable flag is ON", async () => {
    fake.flag = null;
    const s = mount("roster");
    await flush();
    expect(chanOf(roster())).toBeDefined();
    s.release();
  });
});

describe("D7 logout stops everything", () => {
  test("SIGNED_OUT leaves every door topic; nothing opens until SIGNED_IN", async () => {
    const a = mount("roster");
    const b = mount("door");
    const c = mount("roster", EV2);
    await flush();
    expect(openTopics()).toHaveLength(3);
    for (const l of fake.authListeners) l("SIGNED_OUT", null);
    await flush();
    expect(openTopics()).toHaveLength(0);
    expect(core.runningDoorLive()).toBe(0);
    const late = mount("roster");
    await flush();
    expect(openTopics()).toHaveLength(0);
    late.release();
    for (const l of fake.authListeners) l("SIGNED_IN", { access_token: "t2" });
    const again = mount("roster");
    await flush();
    expect(openTopics()).toHaveLength(1);
    for (const s of [a, b, c, again]) s.release();
  });
});

describe("D8 one shared private channel per topic", () => {
  test("two screens share one channel; the late one gets its own catch-up; the last leave closes it", async () => {
    const a = mount("roster");
    await flush();
    expect(fake.order.indexOf("setAuth")).toBeGreaterThanOrEqual(0);
    expect(fake.order.indexOf("setAuth")).toBeLessThan(fake.order.indexOf(`open ${roster()}`));
    expect(chanOf(roster())?.opts).toEqual({ config: { private: true } });
    status(roster(), "SUBSCRIBED");
    const b = mount("roster");
    await flush();
    expect(fake.channels.filter((c) => c.topic === roster())).toHaveLength(1);
    expect(b.catchUps).toBe(1);
    broadcast(roster(), "roster_changed", { change_id: "9", event_id: EV });
    expect(a.changes).toEqual(["9"]);
    expect(b.changes).toEqual(["9"]);
    a.release();
    expect(chanOf(roster())).toBeDefined();
    b.release();
    await flush();
    expect(chanOf(roster())).toBeUndefined();
    // Reopening the same topic waits for the removal, then opens a fresh channel.
    const c = mount("roster");
    await flush();
    expect(chanOf(roster())).toBeDefined();
    c.release();
  });
});

describe("D9 analytics: counts only", () => {
  test("the report carries the group, app, kind and numbers, and no id", async () => {
    const s = mount("door");
    await flush();
    status(door(), "SUBSCRIBED");
    broadcast(door(), "door_pay_code_changed", { code_id: "code-secret-1", event_id: EV, op: "updated" });
    s.live.notePostgres("code-secret-1");
    jest.advanceTimersByTime(core.DOOR_LIVE_REPORT_EVERY_MS);
    await flush();
    const report = captured.find((c) => c.event === core.DOOR_LIVE_SIDE_BY_SIDE_EVENT);
    expect(report).toBeDefined();
    const props = report?.props ?? {};
    expect(props.group).toBe("door");
    expect(props.app).toBe("host");
    expect(props.kind).toBe("door");
    for (const [k, v] of Object.entries(props)) {
      if (k === "group" || k === "app" || k === "kind") continue;
      expect(typeof v).toBe("number");
    }
    expect(JSON.stringify(props)).not.toContain("code-secret");
    expect(JSON.stringify(props)).not.toContain(EV);
    s.release();
  });
});
