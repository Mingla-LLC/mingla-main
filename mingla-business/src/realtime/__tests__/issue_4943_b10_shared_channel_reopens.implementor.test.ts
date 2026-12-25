/**
 * #4943 B10: a shared live channel that closes comes back.
 *
 * The realtime library rejoins after an error but never after a close, and every
 * screen with the same key shares one channel, so without a reopen one close would
 * leave them all without live updates. This runs the REAL library against a fake
 * socket, so its own close and rejoin rules are part of the test.
 */
import { RealtimeClient } from "@supabase/realtime-js";
import { CHANNEL_EVENTS } from "@supabase/realtime-js/dist/main/lib/constants";

interface Frame { topic: string; event: string; payload: Record<string, never>; ref: string | null; join_ref: string | null }

const mockSockets: FakeSocket[] = [];
let mockJoins: Frame[] = [];

class FakeSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    mockSockets.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
  }
  deliver(frame: object): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
  send(raw: string): void {
    const frame = JSON.parse(raw) as Frame & { payload: { config?: { postgres_changes?: object[] } } };
    if (frame.event === CHANNEL_EVENTS.join) mockJoins.push(frame);
    const wanted = frame.payload.config?.postgres_changes ?? [];
    const response = frame.event === CHANNEL_EVENTS.join
      ? { postgres_changes: wanted.map((filter, i) => ({ id: i + 1, ...filter })) }
      : {};
    setTimeout(() => this.deliver({ ...frame, event: CHANNEL_EVENTS.reply, payload: { status: "ok", response } }), 0);
  }
  close(): void { this.readyState = 3; this.onclose?.({ code: 1000, wasClean: true }); }
}

let mockClient: RealtimeClient;
jest.mock("../../services/supabase", () => ({
  supabase: {
    channel: (topic: string) => mockClient.channel(topic),
    removeChannel: (channel: never) => mockClient.removeChannel(channel),
  },
}));

// eslint-disable-next-line import/first
import { reopenWaitMs, SHARED_CHANNEL_FLUSH_MS, subscribeSharedTables, type BindTables } from "../sharedTableChannel";

const bind: BindTables = (channel, onChange) =>
  channel.on("postgres_changes", { event: "*", schema: "public", table: "brand_enquiries" }, onChange);
const wait = async (ms: number): Promise<void> => { await jest.advanceTimersByTimeAsync(ms); };
const socket = (): FakeSocket => mockSockets[mockSockets.length - 1];
const lastJoin = (): Frame => mockJoins[mockJoins.length - 1];
const serverCloses = (): void => {
  const { topic, join_ref } = lastJoin();
  socket().deliver({ topic, event: CHANNEL_EVENTS.close, payload: {}, ref: null, join_ref });
};
const serverChanges = (): void => {
  const { topic } = lastJoin();
  socket().deliver({
    topic, event: "postgres_changes", ref: null, join_ref: null,
    payload: { ids: [1], data: { type: "INSERT", schema: "public", table: "brand_enquiries", commit_timestamp: "", columns: [], record: {}, errors: null } },
  });
};

let leaves: (() => void)[] = [];
const join = (refresh: () => void): (() => void) => {
  const leave = subscribeSharedTables("list:u1", bind, refresh);
  leaves.push(leave);
  return leave;
};

beforeEach(() => {
  jest.useFakeTimers();
  mockSockets.length = 0;
  mockJoins = [];
  leaves = [];
  mockClient = new RealtimeClient("ws://localhost/realtime/v1", {
    params: { apikey: "test" }, transport: FakeSocket as never, vsn: "1.0.0",
  });
});
afterEach(async () => {
  leaves.forEach((leave) => leave());
  await wait(1_000);
  jest.useRealTimers();
});

test("a closed channel is reopened for the screens still listening, and one refresh catches up", async () => {
  const refresh = jest.fn();
  join(refresh);
  join(refresh);
  await wait(100);
  expect(mockJoins).toHaveLength(1);

  serverCloses();
  await wait(reopenWaitMs(0) - 1);
  expect(mockJoins).toHaveLength(1);
  expect(refresh).not.toHaveBeenCalled();

  await wait(100 + SHARED_CHANNEL_FLUSH_MS);
  expect(mockJoins).toHaveLength(2);
  expect(lastJoin().topic).not.toBe(mockJoins[0].topic);
  expect(refresh).toHaveBeenCalledTimes(1); // whatever changed while it was closed

  serverChanges();
  await wait(SHARED_CHANNEL_FLUSH_MS);
  expect(refresh).toHaveBeenCalledTimes(2); // live again
});

test("a screen that opens after a close reopens the channel at once, and only once", async () => {
  join(jest.fn());
  await wait(100);
  serverCloses();
  join(jest.fn());
  await wait(100);
  expect(mockJoins).toHaveLength(2);
  await wait(reopenWaitMs(0) * 2);
  expect(mockJoins).toHaveLength(2);
});

test("a server that keeps closing is asked less and less often", async () => {
  join(jest.fn());
  await wait(100);
  for (const [tries, pause] of [5_000, 15_000, 45_000, 135_000, 300_000, 300_000].entries()) {
    expect(reopenWaitMs(tries)).toBe(pause);
    serverCloses();
    await wait(pause - 1);
    expect(mockJoins).toHaveLength(tries + 1);
    await wait(100);
    expect(mockJoins).toHaveLength(tries + 2);
  }
});

test("nothing reopens once the last screen has left", async () => {
  const leaveClosed = join(jest.fn());
  await wait(100);
  serverCloses();
  leaveClosed();
  await wait(reopenWaitMs(0) * 2);
  expect(mockJoins).toHaveLength(1);

  const leaveOpen = join(jest.fn());
  await wait(100);
  expect(mockJoins).toHaveLength(2);
  leaveOpen(); // our own close also reports "closed"
  await wait(reopenWaitMs(0) * 2);
  expect(mockJoins).toHaveLength(2);
});
