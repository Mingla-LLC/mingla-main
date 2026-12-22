/**
 * #4943 B13 group 2 — who joins the Host's private chat topics, and what a denial does.
 *
 * MINGLA-INVARIANT: I-HOST-CHAT-JOIN-PARTICIPANTS-ONLY | issue #4943 | the Host joins conv:<id> /
 *   typing:<id> only for a chat the person has a conversation_participants row in; a policy denial
 *   closes the part for good (no retry loop); typing is sent on typing:<id>, never on conv:<id>.
 *
 * FAILS-ON-REVERT: drop the participant check and J1 fails; ignore the denial and J2 fails; send
 * typing on conv:<id> and J3 fails; stop for good on transient errors (or never close) and J4 fails.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const CONV = "c0000000-0000-4000-8000-00000000000a";
const fake = {
  participant: true,
  channels: [] as { topic: string; status?: (s: string, e?: Error) => void; sent: unknown[] }[],
  removed: 0,
};

function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in"]) b[m] = () => b;
  b.maybeSingle = () =>
    Promise.resolve(
      table === "feature_flags"
        ? { data: { is_enabled: true }, error: null }
        : { data: fake.participant ? { conversation_id: CONV } : null, error: null },
    );
  return b;
}

jest.mock("../../services/supabase", () => ({
  supabase: {
    from: (table: string) => builder(table),
    channel: (topic: string) => {
      const entry: (typeof fake.channels)[number] = { topic, sent: [] };
      fake.channels.push(entry);
      const ch = {
        on: () => ch,
        subscribe: (cb: (s: string, e?: Error) => void) => {
          entry.status = cb;
          return ch;
        },
        send: (m: unknown) => {
          entry.sent.push(m);
          return Promise.resolve("ok");
        },
      };
      return ch;
    },
    removeChannel: async () => {
      fake.removed += 1;
      return "ok";
    },
    realtime: { setAuth: async () => undefined },
    auth: {
      getSession: async () => ({ data: { session: { access_token: "t", user: { id: "me" } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
}));
jest.mock("../../services/postHogService", () => ({ postHogService: { capture: () => undefined } }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const live = require("../businessChatLive") as typeof import("../businessChatLive");

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  live.stopAllConversationLive();
  fake.participant = true;
  fake.channels = [];
  fake.removed = 0;
});

describe("#4943 B13 Host private chat join", () => {
  test("J1 a reader with no participant row (team, staff, admin) never tries the private topics", async () => {
    fake.participant = false;
    const leave = live.joinConversationLive(CONV, { onChange: () => undefined, onTyping: () => undefined });
    await settle();
    expect(fake.channels).toEqual([]);
    leave();
  });

  test("J2 a policy denial closes the part at once and nothing retries", async () => {
    const leave = live.joinConversationLive(CONV, { onChange: () => undefined });
    await settle();
    expect(fake.channels.map((c) => c.topic)).toEqual([`conv:${CONV}`]);
    fake.channels[0].status?.("CHANNEL_ERROR", new Error("Unauthorized: You do not have permissions to read from this Channel topic"));
    await settle();
    expect(fake.removed).toBe(1);
    fake.channels[0].status?.("CHANNEL_ERROR");
    await settle();
    expect(fake.channels.length).toBe(1);
    leave();
  });

  test("J3 typing goes on typing:<id> only; the thread and typing line share their topics", async () => {
    let handle: import("../businessChatLive").ConversationLiveHandle | null = null;
    const a = live.joinConversationLive(CONV, {
      onChange: () => undefined,
      onTyping: () => undefined,
      sendsTyping: true,
      onReady: (h) => {
        handle = h;
      },
    });
    const b = live.joinConversationLive(CONV, { onTyping: () => undefined });
    await settle();
    expect(fake.channels.map((c) => c.topic).sort()).toEqual([`conv:${CONV}`, `typing:${CONV}`]);
    for (const c of fake.channels) c.status?.("SUBSCRIBED");
    await settle();
    handle!.sendTyping("typing", { user_id: "me" });
    const conv = fake.channels.find((c) => c.topic.startsWith("conv:"))!;
    const typing = fake.channels.find((c) => c.topic.startsWith("typing:"))!;
    expect(conv.sent).toEqual([]);
    expect(typing.sent).toEqual([{ type: "broadcast", event: "typing", payload: { user_id: "me" } }]);
    a();
    b();
    expect(fake.removed).toBe(2);
  });

  test("J4 three transient failed joins close the part and re-try after 5 s, then 15 s", async () => {
    jest.useFakeTimers();
    try {
      const leave = live.joinConversationLive(CONV, { onChange: () => undefined });
      await settle();
      const convOpens = () => fake.channels.filter((c) => c.topic.startsWith("conv:")).length;
      const fail3 = () => {
        const c = fake.channels[fake.channels.length - 1];
        c.status?.("CHANNEL_ERROR", new Error("socket closed"));
        c.status?.("CHANNEL_ERROR", new Error("socket closed"));
        c.status?.("CHANNEL_ERROR", new Error("socket closed"));
      };
      fail3();
      await settle();
      expect(fake.removed).toBe(1);
      jest.advanceTimersByTime(4_999);
      await settle();
      expect(convOpens()).toBe(1);
      jest.advanceTimersByTime(1);
      await settle();
      expect(convOpens()).toBe(2);
      fail3();
      await settle();
      jest.advanceTimersByTime(15_000);
      await settle();
      expect(convOpens()).toBe(3);
      leave();
      jest.advanceTimersByTime(600_000);
      await settle();
      expect(convOpens()).toBe(3);
    } finally {
      jest.useRealTimers();
    }
  });
});
