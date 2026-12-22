// Issue #4943 B13 group 2 — the Explorer chat live-update manager (private conv:<id> broadcast
// beside postgres_changes), the shared user-topic hub, and the #4275 recovery's 'private' source.
//
// MINGLA-INVARIANT: I-CHAT-LIVE-CATCHUP | issue #4943 | every join and rejoin of a chat's private
//   topic runs the #4275 merge-only page catch-up, and a message that arrives by broadcast and by
//   postgres_changes (or replaces an optimistic bubble) is shown once.
// MINGLA-INVARIANT: I-CHAT-LIVE-KILL-SWITCH | issue #4943 | feature flag realtime_broadcast_chat =
//   false means no chat channel; sign-out leaves every chat channel and user topic.
//
// FAILS-ON-REVERT: drop the 'private' SUBSCRIBED catch-up in chatChannelRecovery and T1 fails;
// skip the by-id read (trust the payload) and T3 fails; remove instead of update on a readable
// deleted hint and T3 fails; drop the 100-id chunk and T4 fails; ignore isEnabled and T5 fails;
// drop closeAll() from stop and T6 fails; drop the hub's late SUBSCRIBED and T9 fails; let an
// old readable id through onMessage or an unreadable update delete, and T10 fails; join without a
// participant row or retry after a denial and T11 fails; send typing on conv:<id> and T7 fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CHAT_FETCH_BATCH_MS,
  CHAT_FETCH_IDS_CHUNK,
  CHAT_JOIN_RETRY_MS,
  CHAT_REPORT_EVERY_MS,
  CHAT_SIDE_BY_SIDE_EVENT,
  chatLiveFor,
  createChatLive,
  notePostgresChatMessage,
  onChatEvent,
  sendChatTyping,
  startChatLive,
  stopAllChatLive,
  type ChatLiveDeps,
} from "../chatLive.ts";
import { createUserTopicHub } from "../userTopicHub.ts";
import { CHAT_LIST_FANOUT_TRAILING_MS, createChatListRefresher } from "../chatListLive.ts";
import { createChatRecovery } from "../chatChannelRecovery.ts";
import { mergeMessages } from "../mergeMessages.ts";

const CONV = "c0000000-0000-4000-8000-00000000000a";
const OTHER = "c0000000-0000-4000-8000-00000000000b";

type Row = { id: string; conversation_id: string; client_id?: string | null; content: string; created_at?: string };

interface Rig {
  deps: ChatLiveDeps<Row>;
  db: Map<string, Row>;
  reactions: Map<string, { id: string; message_id: string; user_id: string; emoji: string }>;
  emit: (event: string, payload: unknown) => void;
  status: (s: string, error?: string) => void;
  emitTyping: (event: string, payload: unknown) => void;
  typingStatus: (s: string, error?: string) => void;
  typingSent: { event: string; payload: Record<string, unknown> }[];
  setParticipant: (on: boolean) => void;
  setNewest: (at: string | null) => void;
  advance: (ms: number) => Promise<void>;
  opened: string[];
  closed: number;
  sent: { event: string; payload: Record<string, unknown> }[];
  reads: string[][];
  added: Row[];
  updated: Row[];
  late: Row[];
  deleted: string[];
  reactionChanges: unknown[];
  statuses: string[];
  resyncs: number;
  reports: { event: string; props: Record<string, string | number> }[];
  setFlag: (on: boolean) => void;
  failReads: (on: boolean) => void;
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function makeRig(conversationId = CONV): Rig {
  let time = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let flag = true;
  let failing = false;
  let onMessage: ((event: string, payload: unknown) => void) | null = null;
  let onStatus: ((status: string, error?: string) => void) | null = null;
  let onTypingMessage: ((event: string, payload: unknown) => void) | null = null;
  let onTypingStatus: ((status: string, error?: string) => void) | null = null;
  let participant = true;
  let newest: string | null = null;
  const rig: Rig = {
    db: new Map(),
    reactions: new Map(),
    opened: [],
    closed: 0,
    sent: [],
    reads: [],
    added: [],
    updated: [],
    late: [],
    deleted: [],
    reactionChanges: [],
    statuses: [],
    resyncs: 0,
    reports: [],
    emit: (event, payload) => onMessage?.(event, payload),
    status: (s, e) => onStatus?.(s, e),
    emitTyping: (event, payload) => onTypingMessage?.(event, payload),
    typingStatus: (s, e) => onTypingStatus?.(s, e),
    typingSent: [],
    setParticipant: (on) => {
      participant = on;
    },
    setNewest: (at) => {
      newest = at;
    },
    advance: async (ms) => {
      const end = time + ms;
      await flush();
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        time = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await flush();
      }
      time = end;
      await flush();
    },
    setFlag: (on) => {
      flag = on;
    },
    failReads: (on) => {
      failing = on;
    },
    deps: undefined as unknown as ChatLiveDeps<Row>,
  };
  rig.deps = {
    conversationId,
    isParticipant: () => Promise.resolve(participant),
    newestCachedAt: () => newest,
    isEnabled: () => Promise.resolve(flag),
    prepareAuth: () => Promise.resolve(),
    openChannel: (topic, m, s) => {
      rig.opened.push(topic);
      onMessage = m;
      onStatus = s;
      return {
        close: () => {
          rig.closed += 1;
          onMessage = null;
          onStatus = null;
        },
        send: (event, payload) => {
          rig.sent.push({ event, payload });
        },
      };
    },
    openTypingChannel: (topic, m, s) => {
      rig.opened.push(topic);
      onTypingMessage = m;
      onTypingStatus = s;
      return {
        close: () => {
          rig.closed += 1;
          onTypingMessage = null;
          onTypingStatus = null;
        },
        send: (event, payload) => {
          rig.typingSent.push({ event, payload });
        },
      };
    },
    fetchMessagesByIds: (ids) => {
      rig.reads.push(ids);
      if (failing) return Promise.reject(new Error("timeout"));
      return Promise.resolve(ids.map((id) => rig.db.get(id)).filter((r): r is Row => r !== undefined));
    },
    fetchReactionsByIds: (ids) =>
      Promise.resolve(ids.map((id) => rig.reactions.get(id)).filter((r) => r !== undefined) as {
        id: string;
        message_id: string;
        user_id: string;
        emoji: string;
      }[]),
    onMessage: (m) => rig.added.push(m),
    onMessageUpdated: (m) => rig.updated.push(m),
    onLateMessage: (m) => rig.late.push(m),
    onMessageDeleted: (id) => rig.deleted.push(id),
    onReaction: (c) => rig.reactionChanges.push(c),
    onStatus: (s) => rig.statuses.push(s),
    resync: () => {
      rig.resyncs += 1;
    },
    report: (event, props) => rig.reports.push({ event, props }),
    now: () => time,
    setTimer: (fn, ms) => {
      const id = nextTimer;
      nextTimer += 1;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };
  return rig;
}

const created = (id: string, conv = CONV) => ({ message_id: id, conversation_id: conv, op: "created", created_at: "2026-12-22T10:00:00Z", id: "rt-" + id });

Deno.test("T0 join: private conv:<id> only after the kill switch is read; statuses go to the recovery", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  assertEquals(rig.opened, [`conv:${CONV}`, `typing:${CONV}`]);
  rig.status("SUBSCRIBED");
  assertEquals(rig.statuses, ["SUBSCRIBED"]);
  live.stop();
});

Deno.test("T1 catch-up after a gap: every private (re)join runs the #4275 merge-only page read", async () => {
  let time = 0;
  const catchUps: number[] = [];
  const rebuilds: string[] = [];
  const timers = new Map<number, { at: number; fn: () => void }>();
  let n = 1;
  const state: Record<string, string | null> = { changes: "joined", broadcast: "joined", private: "joined" };
  const recovery = createChatRecovery({
    catchUp: () => {
      catchUps.push(time);
      return Promise.resolve();
    },
    rebuild: (s) => rebuilds.push(s),
    channelState: (s) => state[s],
    isActive: () => true,
    isOnline: () => true,
    setTimer: (fn, ms) => {
      timers.set(n, { at: time + ms, fn });
      return n++;
    },
    clearTimer: (h) => timers.delete(h as number),
    now: () => time,
    random: () => 0.5,
  });
  recovery.onStatus("private", "SUBSCRIBED");
  await flush();
  assertEquals(catchUps.length, 1, "first join reads the page");
  // A 60 s gap: the socket drops and the library rejoins by itself.
  recovery.onStatus("private", "CHANNEL_ERROR");
  time += 60_000;
  recovery.onStatus("private", "SUBSCRIBED");
  await flush();
  assertEquals(catchUps.length, 2, "the rejoin reads what the gap missed");
  assertEquals(rebuilds, [], "a library-recoverable error never re-creates the channel");
  // The server closed it: rebuilt (through the changes channel's rebuild in the hook).
  recovery.onStatus("private", "CLOSED");
  const [first] = [...timers.values()].sort((a, b) => a.at - b.at);
  time = first.at;
  first.fn();
  assertEquals(rebuilds, ["private"]);
  // Kill switch off: resume never rebuilds a private channel that is 'off'.
  rebuilds.length = 0;
  state.private = "off";
  recovery.onResume();
  assert(!rebuilds.includes("private"));
  recovery.dispose();
});

Deno.test("T2 dedupe across paths: broadcast, postgres echo and the optimistic bubble show one message", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  // The sender's optimistic bubble, then the server row arrives twice.
  type M = { id: string; clientId?: string; content: string; isLocal?: boolean; status?: string };
  let thread: M[] = [{ id: "local-1", clientId: "client-1", content: "hi", status: "sending" }];
  const write = (row: Row) => {
    thread = mergeMessages(thread as never[], [{ id: row.id, clientId: row.client_id ?? undefined, content: row.content }] as never[]) as M[];
  };
  rig.db.set("m1", { id: "m1", conversation_id: CONV, client_id: "client-1", content: "hi" });
  rig.emit("message_created", created("m1"));
  rig.emit("message_created", created("m1"));
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.added.length, 1, "two hints for one id read once");
  write(rig.added[0]);
  // The postgres_changes echo of the same row.
  live.notePostgres("m1");
  write(rig.db.get("m1")!);
  assertEquals(thread.map((m) => m.id), ["m1"], "one bubble, the optimistic copy replaced in place");
  live.stop();
  const report = rig.reports.find((r) => r.event === CHAT_SIDE_BY_SIDE_EVENT)!;
  assertEquals(report.props.both_paths, 1);
  assertEquals(report.props.first_broadcast, 1);
  assertEquals(report.props.group, "chat");
  assert(!JSON.stringify(report.props).includes("m1"), "counts only, no ids");
});

Deno.test("T3 ids only: rows are read by id; a forged or stale delete never removes a readable message", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  rig.db.set("m1", { id: "m1", conversation_id: CONV, content: "still here" });
  rig.emit("message_deleted", { message_id: "m1", conversation_id: CONV, op: "deleted" });
  rig.emit("message_updated", { message_id: "gone", conversation_id: CONV, op: "updated" });
  rig.emit("message_created", created("hidden")); // a file still being checked: not readable yet
  rig.emit("message_created", created("x", OTHER)); // another chat's id on this topic
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.updated.map((m) => m.id), ["m1"], "readable after a delete hint: patched, kept");
  assertEquals(rig.deleted, [], "an update the read does not return is ignored (only a delete removes)");
  assertEquals(rig.added, [], "a created id I cannot read adds nothing");
  assertEquals(rig.reads, [["m1", "gone", "hidden"]], "one read; the other chat's id is ignored");
  // Reactions.
  rig.reactions.set("r1", { id: "r1", message_id: "m1", user_id: "u2", emoji: "🔥" });
  rig.emit("reaction_changed", { reaction_id: "r1", message_id: "m1", conversation_id: CONV, op: "created" });
  rig.emit("reaction_changed", { reaction_id: "r2", message_id: "m1", conversation_id: CONV, op: "deleted" });
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.reactionChanges, [
    { kind: "reaction_insert", messageId: "m1", row: { id: "r1", user_id: "u2", emoji: "🔥" } },
    { kind: "reaction_delete", reactionId: "r2" },
  ]);
  // A failed read asks the recovery for a page catch-up.
  rig.failReads(true);
  rig.emit("message_created", created("m9"));
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.resyncs, 1);
  live.stop();
});

Deno.test("T4 id reads go 100 at a time", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  for (let i = 0; i < 250; i += 1) {
    rig.db.set(`m${i}`, { id: `m${i}`, conversation_id: CONV, content: "" });
    rig.emit("message_created", created(`m${i}`));
  }
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.reads.map((r) => r.length), [CHAT_FETCH_IDS_CHUNK, CHAT_FETCH_IDS_CHUNK, 50]);
  assertEquals(rig.added.length, 250);
  live.stop();
});

Deno.test("T5 flag off: no channel; a rejoin that finds the flag off closes it", async () => {
  const rig = makeRig();
  rig.setFlag(false);
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  assertEquals(rig.opened, []);
  assertEquals(live.state().status, "off");
  live.stop();

  const rig2 = makeRig();
  const live2 = createChatLive(rig2.deps);
  live2.start();
  await flush();
  rig2.status("SUBSCRIBED");
  rig2.setFlag(false);
  rig2.status("SUBSCRIBED");
  await flush();
  assertEquals(rig2.closed, 2, "conv and typing both closed");
  assertEquals(live2.state().off, true);
  rig2.emit("message_created", created("late"));
  await rig2.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig2.reads, []);
  live2.stop();
});

Deno.test("T6 logout: stopAllChatLive closes every chat channel and nothing runs after", async () => {
  const a = makeRig(CONV);
  const b = makeRig(OTHER);
  startChatLive(a.deps);
  startChatLive(b.deps);
  await flush();
  a.status("SUBSCRIBED");
  b.status("SUBSCRIBED");
  a.emit("message_created", created("m1"));
  stopAllChatLive();
  assertEquals([a.closed, b.closed], [2, 2]);
  assertEquals(chatLiveFor(CONV), null);
  await a.advance(CHAT_FETCH_BATCH_MS + CHAT_REPORT_EVERY_MS);
  assertEquals(a.reads, [], "the pending read was dropped");
  notePostgresChatMessage(CONV, "m1"); // no manager: a no-op
});

Deno.test("T7 typing: on typing:<id> only, sent once that topic joined, heard by onChatEvent listeners", async () => {
  const rig = makeRig();
  startChatLive(rig.deps);
  await flush();
  rig.status("SUBSCRIBED");
  sendChatTyping(CONV, "typing_start", { userId: "me" });
  assertEquals(rig.typingSent, [], "not before typing:<id> is SUBSCRIBED");
  rig.typingStatus("SUBSCRIBED");
  sendChatTyping(CONV, "typing_start", { userId: "me" });
  assertEquals(rig.typingSent, [{ event: "typing_start", payload: { userId: "me" } }]);
  assertEquals(rig.sent, [], "nothing is ever written to conv:<id>");
  const heard: string[] = [];
  const release = onChatEvent(CONV, (event, payload) => heard.push(`${event}:${String(payload.userId ?? "")}`));
  rig.emit("typing_start", { userId: "forged-on-conv" }); // conv:<id> typing is ignored
  rig.emitTyping("typing_start", { userId: "them" });
  rig.emit("presence_changed", { conversation_id: CONV, op: "updated" });
  rig.emit("presence_changed", { conversation_id: OTHER, op: "updated" });
  release();
  rig.emitTyping("typing_stop", { userId: "them" });
  assertEquals(heard, ["typing_start:them", "presence_changed:"]);
  stopAllChatLive();
});

Deno.test("T8 measurement: a message postgres delivered and broadcast missed is counted as missed", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  live.notePostgres("p1");
  await rig.advance(CHAT_REPORT_EVERY_MS);
  const report = rig.reports.find((r) => r.event === CHAT_SIDE_BY_SIDE_EVENT)!;
  assertEquals(report.props.broadcast_missed, 1);
  assertEquals(report.props.first_postgres, 1);
  live.stop();
});

Deno.test("T9 user-topic hub: one channel for every listener, late joiners hear SUBSCRIBED, last leave closes", async () => {
  const opens: string[] = [];
  let closes = 0;
  let push: ((e: string, p: unknown) => void) | null = null;
  let status: ((s: string) => void) | null = null;
  const hub = createUserTopicHub((topic, m, s) => {
    opens.push(topic);
    push = m;
    status = s;
    return () => {
      closes += 1;
    };
  });
  const a: string[] = [];
  const b: string[] = [];
  const releaseA = hub.acquire("user:1", (e) => a.push(e), (s) => a.push(s));
  status!("SUBSCRIBED");
  const releaseB = hub.acquire("user:1", (e) => b.push(e), (s) => b.push(s));
  await flush();
  push!("chat_list_changed", {});
  assertEquals(opens, ["user:1"]);
  assertEquals(a, ["SUBSCRIBED", "chat_list_changed"]);
  assertEquals(b, ["SUBSCRIBED", "chat_list_changed"]);
  releaseA();
  assertEquals(closes, 0);
  releaseB();
  assertEquals(closes, 1);
  hub.acquire("user:2", () => undefined, () => undefined);
  hub.closeAll();
  assertEquals(closes, 2);
  assertEquals(hub.listenerCount("user:2"), 0);
});

Deno.test("T10 forge (tester case): an old readable id named as created is inserted quietly; unreadable ids change nothing", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  rig.setNewest("2026-12-22T10:00:00Z");
  rig.db.set("old-real", { id: "old-real", conversation_id: CONV, content: "old", created_at: "2026-12-01T10:00:00Z" });
  rig.db.set("new-real", { id: "new-real", conversation_id: CONV, content: "new", created_at: "2026-12-22T10:00:05Z" });
  rig.emit("message_created", created("old-real"));
  rig.emit("message_updated", { message_id: "held-but-hidden", conversation_id: CONV, op: "updated" });
  for (let i = 0; i < 1000; i += 1) rig.emit("message_created", created(`rand${i}`));
  rig.emit("message_created", created("new-real"));
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.added.map((m) => m.id), ["new-real"], "only a genuinely new message reaches onMessage (preview, read receipt)");
  assertEquals(rig.late.map((m) => m.id), ["old-real"], "the old one is inserted in place, quietly");
  assertEquals(rig.updated, [], "never routed to update");
  assertEquals(rig.deleted, [], "an unreadable update never deletes");
  assertEquals(rig.reads.flat().length, 1003, "read by id in chunks");
  assert(rig.reads.every((r) => r.length <= CHAT_FETCH_IDS_CHUNK));
  live.stop();
});

Deno.test("T11 non-participants never join; a policy denial stops for good with no retry", async () => {
  const reader = makeRig();
  reader.setParticipant(false);
  const a = createChatLive(reader.deps);
  a.start();
  await flush();
  assertEquals(reader.opened, [], "a team or staff reader (no participant row) never tries the private topic");
  assertEquals(a.state().status, "off");
  a.stop();

  const rig = makeRig();
  const b = createChatLive(rig.deps);
  b.start();
  await flush();
  rig.status("CHANNEL_ERROR", "Unauthorized: You do not have permissions to read from this Channel topic: conv:x");
  assertEquals(rig.closed, 2, "both topics closed at the first denial");
  assertEquals(b.state().denied, true);
  assertEquals(b.state().status, "off", "the #4275 recovery sees 'off' and never rebuilds it");
  assertEquals(rig.statuses, [], "a denial is not reported as a channel failure");
  rig.status("CHANNEL_ERROR");
  await rig.advance(60_000);
  assertEquals(rig.opened.length, 2, "no retry loop");
  b.stop();

});

Deno.test("T12 transient join failures re-try with back-off (5 s, 15 s, 60 s, then every 5 min); only a denial stops", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  const convOpens = () => rig.opened.filter((t) => t.startsWith("conv:")).length;
  const fail3 = () => {
    rig.status("CHANNEL_ERROR", "socket closed");
    rig.status("CHANNEL_ERROR", "socket closed");
    rig.status("CHANNEL_ERROR", "socket closed");
  };
  fail3();
  assertEquals(live.state().denied, false, "transient errors never deny");
  assertEquals(live.state().channelOpen, false, "the failing channel is closed (no 10 s library loop)");
  assertEquals(live.state().status, "retrying");
  assertEquals(rig.statuses, ["CHANNEL_ERROR", "CHANNEL_ERROR"], "the third is not a failure the recovery acts on");
  await rig.advance(CHAT_JOIN_RETRY_MS[0] - 1);
  assertEquals(convOpens(), 1);
  await rig.advance(1);
  assertEquals(convOpens(), 2, "re-tried after 5 s");
  fail3();
  await rig.advance(CHAT_JOIN_RETRY_MS[1]);
  assertEquals(convOpens(), 3, "then after 15 s");
  fail3();
  await rig.advance(CHAT_JOIN_RETRY_MS[2]);
  fail3();
  await rig.advance(CHAT_JOIN_RETRY_MS[3]);
  fail3();
  await rig.advance(CHAT_JOIN_RETRY_MS[3]);
  assertEquals(convOpens(), 6, "then every 5 min");
  rig.status("SUBSCRIBED");
  assertEquals(live.state().status, "SUBSCRIBED", "a later join works normally");
  live.stop();
  await rig.advance(CHAT_JOIN_RETRY_MS[3] * 2);
  assertEquals(convOpens(), 6, "stop cancels every re-try");
});

Deno.test("T13 tester forge2: a new message that committed out of order is inserted quietly, in created_at order", async () => {
  const rig = makeRig();
  const live = createChatLive(rig.deps);
  live.start();
  await flush();
  rig.status("SUBSCRIBED");
  // A's transaction started at .100, B's at .200; B committed first, so the chat already holds B.
  rig.setNewest("2026-12-22T12:00:00.200Z");
  rig.db.set("A", { id: "A", conversation_id: CONV, content: "a", created_at: "2026-12-22T12:00:00.100Z" });
  rig.db.set("C", { id: "C", conversation_id: CONV, content: "c", created_at: "2026-12-22T12:00:00.300Z" });
  rig.db.set("A0", { id: "A0", conversation_id: CONV, content: "a0", created_at: "2026-12-22T12:00:00.050Z" });
  rig.emit("message_created", created("C"));
  rig.emit("message_created", created("A"));
  rig.emit("message_created", created("A0"));
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.late.map((m) => m.id), ["A0", "A"], "inserted, oldest first, with no preview move or read receipt");
  assertEquals(rig.added.map((m) => m.id), ["C"], "only the newer one is a new message for the preview");
  assertEquals(rig.updated, [], "never routed to update");
  // Typing topic: server events and signals there do nothing.
  const heard: string[] = [];
  const release = onChatEvent(CONV, (event) => heard.push(event));
  rig.emitTyping("message_created", { message_id: "X", conversation_id: CONV, op: "created" });
  rig.emitTyping("presence_changed", { conversation_id: CONV, op: "updated" });
  await rig.advance(CHAT_FETCH_BATCH_MS);
  assertEquals(rig.reads.flat().includes("X"), false);
  release();
  live.stop();
});

Deno.test("T14 Chats list: fan-outs at t=0 and t=5.5 then a change at t=7 (held back by the server) is read", async () => {
  let time = 0;
  let n = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const reads: number[] = [];
  const r = createChatListRefresher({
    refreshSoon: () => reads.push(time),
    setTimer: (fn, ms) => {
      timers.set(n, { at: time + ms, fn });
      return n++;
    },
    clearTimer: (h) => timers.delete(h as number),
  });
  const runTo = (end: number) => {
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      time = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
    }
    time = end;
  };
  r.onStatus("SUBSCRIBED");
  r.onChange(); // fan-out at t=0
  runTo(5_500);
  r.onChange(); // fan-out at t=5.5 (the window opened again)
  runTo(7_000); // a change at t=7: inside the 5.5 window, so the server sends nothing
  runTo(20_000);
  assert(reads.some((t) => t > 7_000), "a read after the held-back change");
  assertEquals(reads.filter((t) => t > 5_500), [5_500 + CHAT_LIST_FANOUT_TRAILING_MS], "one trailing read, restarted by the second fan-out");
  // Join and rejoin arm the trailing read too.
  reads.length = 0;
  r.onStatus("SUBSCRIBED"); // rejoin
  assertEquals(reads, [20_000], "a rejoin reads at once");
  runTo(40_000);
  assertEquals(reads, [20_000, 20_000 + CHAT_LIST_FANOUT_TRAILING_MS], "and once more after the window");
  r.dispose();
});
