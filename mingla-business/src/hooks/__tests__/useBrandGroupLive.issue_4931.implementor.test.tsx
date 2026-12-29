/* eslint-disable import/first */
/**
 * #4931 — opening a Guest chat link while that brand's thread was already open showed "Something
 * broke": both screens asked Realtime for `brand-group-live:<id>`, got the same joined channel, and
 * it refuses new bindings. Runs the real hook, hub and Realtime client; only the socket is missing.
 * FAILS ON REVERT: subscribe to `supabase.channel(...)` in the hook itself again.
 */
import { readFileSync } from "fs";
import { join } from "path";
import React from "react";
import { RealtimeClient } from "@supabase/realtime-js";
import { CHANNEL_EVENTS } from "@supabase/realtime-js/dist/main/lib/constants";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A server that accepts every join and leave; `mockServer.say` delivers to the phone. */
class mockSocket {
  static open: mockSocket[] = [];
  readyState = 0;
  sent: { topic: string; event: string; payload: any }[] = [];
  onopen?: () => void;
  onmessage?: (message: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    mockSocket.open.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
  }
  private emit(joinRef: string | null, ref: string | null, topic: string, event: string, payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ join_ref: joinRef, ref, topic, event, payload }) });
  }
  send(raw: string): void {
    const { join_ref: joinRef, ref, topic, event, payload } = JSON.parse(raw) as { join_ref: string; ref: string; topic: string; event: string; payload: any };
    this.sent.push({ topic, event, payload });
    if (event !== CHANNEL_EVENTS.join && event !== CHANNEL_EVENTS.leave) return;
    const bound = ((payload?.config?.postgres_changes ?? []) as object[]).map((change, id) => ({ ...change, id: id + 1 }));
    setTimeout(() => this.emit(joinRef, ref, topic, CHANNEL_EVENTS.reply, { status: "ok", response: event === CHANNEL_EVENTS.join ? { postgres_changes: bound } : {} }), 1);
  }
  say(topic: string, event: string, payload: unknown): void { this.emit(null, null, topic, event, payload); }
  close(): void { this.readyState = 3; this.onclose?.(); }
}
const mockRealtime = new RealtimeClient("ws://local.test/realtime/v1", { params: { apikey: "k" }, transport: mockSocket as never, vsn: "1.0.0" });
const mockListReads = jest.fn(async (_id: string) => []);
jest.mock("../../services/supabase", () => ({
  supabase: {
    channel: (topic: string) => mockRealtime.channel(topic),
    removeChannel: (channel: never) => mockRealtime.removeChannel(channel),
  },
}));
jest.mock("../../services/brandGroupLiveService", () => ({
  listBrandGroupReactions: async () => [],
  listBrandGroupReadState: (id: string) => mockListReads(id),
}));
jest.mock("../../realtime/hostRealtime", () => ({
  createTopicHub: (jest.requireActual("../../realtime/chatLive") as { createTopicHub: unknown }).createTopicHub,
  joinConversationLive: () => () => undefined,
}));

import { useBrandGroupLive, type BrandGroupLive } from "../useBrandGroupLive";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

const TOPIC = "realtime:brand-group-live:c1";
const MESSAGES = ["m1"];
let screens: Record<string, BrandGroupLive> = {};
const Screen = ({ name }: { name: string }): null => {
  screens[name] = useBrandGroupLive({ conversationId: "c1", viewerId: "me", viewerName: "Me", messageIds: MESSAGES, onError: () => undefined });
  return null;
};
const wait = (ms = 15): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const open = async (name: string): Promise<{ unmount: () => void }> => {
  let tree!: { unmount: () => void };
  await act(async () => { tree = create(<Screen name={name} />); });
  opened.add(tree);
  await wait();
  return tree;
};
const opened = new Set<{ unmount: () => void }>();
const close = (tree: { unmount: () => void }): Promise<void> => {
  opened.delete(tree);
  return act(async () => tree.unmount());
};
const socket = (): mockSocket => mockSocket.open[mockSocket.open.length - 1];
const says = (event: string, payload: unknown): Promise<void> =>
  act(async () => socket().say(TOPIC, "broadcast", { type: "broadcast", event, payload }));
const reacts = (id: string): Promise<void> => act(async () => socket().say(TOPIC, "postgres_changes", {
  ids: [1],
  data: {
    type: "INSERT", schema: "public", table: "direct_message_reactions", commit_timestamp: "2026-12-29T00:00:00Z", errors: null,
    columns: ["id", "message_id", "user_id", "emoji"].map((name) => ({ name, type: "text" })),
    record: { id, message_id: "m1", user_id: "ada", emoji: "x" },
  },
}));
const reactionsOn = (name: string): number => (screens[name].reactionsByMessage.get("m1") ?? []).reduce((sum, pill) => sum + pill.count, 0);
const sentFrames = (event: string): { payload: any }[] => socket().sent.filter((frame) => frame.topic === TOPIC && frame.event === event);
const joins = (): number => sentFrames(CHANNEL_EVENTS.join).length;
const said = (event: string): number => sentFrames("broadcast").filter((frame) => frame.payload.event === event).length;

beforeEach(() => { screens = {}; mockListReads.mockClear(); mockSocket.open.forEach((s) => { s.sent = []; }); });
afterEach(async () => {
  for (const tree of opened) await close(tree);
  await wait();
});
afterAll(() => { mockRealtime.disconnect(); });

test("two open screens on one chat both hear everything, and closing one leaves the other live", async () => {
  const team = await open("team");
  const link = await open("link");
  expect(joins()).toBe(1);

  await says("typing", { user_id: "ada", name: "Ada" });
  await reacts("r1");
  mockListReads.mockClear();
  await says("read", { user_id: "ada" });
  expect([screens.team.typingNames, screens.link.typingNames]).toEqual([["Ada"], ["Ada"]]);
  expect([reactionsOn("team"), reactionsOn("link")]).toEqual([1, 1]);
  expect(mockListReads).toHaveBeenCalledTimes(2);

  await close(link);
  await wait();
  await says("typing", { user_id: "ada", stopped: true });
  await reacts("r2");
  expect(screens.team.typingNames).toEqual([]);
  expect(reactionsOn("team")).toBe(2);
  await act(async () => screens.team.notifyTyping());
  expect(said("typing")).toBe(1);

  await close(team);
  await wait();
  expect(sentFrames(CHANNEL_EVENTS.leave)).toHaveLength(1);
});

test("reopening the chat straight after closing it is live again", async () => {
  await close(await open("first"));
  const again = await open("again");
  await wait();
  await says("typing", { user_id: "ada", name: "Ada" });
  expect(screens.again.typingNames).toEqual(["Ada"]);
  await close(again);
  await wait();
});

test("a read announced while the chat is still joining is sent once it has joined", async () => {
  let tree!: { unmount: () => void };
  await act(async () => { tree = create(<Screen name="early" />); });
  opened.add(tree);
  await act(async () => screens.early.announceRead());
  await wait(40);
  expect(said("read")).toBe(1);
  await act(async () => screens.early.announceRead());
  expect(said("read")).toBe(2);
  await close(tree);
  await wait();
});

test("the thread's own message channel never shares a topic with another open screen", () => {
  const page = readFileSync(join(__dirname, "../../../app/messages/[conversationId].tsx"), "utf8");
  expect(page.match(/\.channel\(`[^`]*`\)/g)).toEqual([expect.stringMatching(/^\.channel\(`brand-group:\$\{conversationId\}:.*Math\.random/)]);
});
