/**
 * #4943 B13 group 2 — the Host chat live updates (private conv:<id> beside postgres_changes).
 *
 * MINGLA-INVARIANT: I-HOST-CHAT-LIVE-ONE-CHANNEL | issue #4943 | every part of an open Host chat
 *   (thread, typing line, reactions) shares ONE private channel per conversation; the last leave
 *   closes it; sign-out closes all; a rejoin re-reads the thread (catch-up).
 *
 * FAILS-ON-REVERT: open a channel per acquire and H1 fails; drop the rejoin 'catchup' and H2
 * fails; act on another conversation's event and H3 fails; ignore the kill switch and H4 fails;
 * leave closeAll() out of sign-out and H5 fails.
 */
import { describe, expect, jest, test } from "@jest/globals";

import {
  HOST_CHAT_REFRESH_MS,
  HOST_CHAT_SIDE_BY_SIDE_EVENT,
  createHostChatListener,
  createTopicHub,
  type HostChatChange,
} from "../chatLive";

const CONV = "c0000000-0000-4000-8000-00000000000a";
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function fakeHub() {
  const opened: string[] = [];
  const sent: { event: string; payload: Record<string, unknown> }[] = [];
  let closed = 0;
  let push: ((event: string, payload: unknown) => void) | null = null;
  let status: ((s: string) => void) | null = null;
  const hub = createTopicHub((topic, m, s) => {
    opened.push(topic);
    push = m;
    status = s;
    return {
      close: () => {
        closed += 1;
      },
      send: (event, payload) => {
        sent.push({ event, payload });
      },
    };
  });
  return {
    hub,
    opened,
    sent,
    closed: () => closed,
    push: (e: string, p: unknown) => push?.(e, p),
    status: (s: string) => status?.(s),
  };
}

function listener(onChange: (k: HostChatChange) => void, enabled = true, onOff = jest.fn()) {
  const reports: { event: string; props: Record<string, string | number> }[] = [];
  const typing: string[] = [];
  const l = createHostChatListener({
    conversationId: CONV,
    onChange,
    onTyping: (event, payload) => typing.push(`${event}:${String(payload.userId ?? payload.user_id ?? "")}`),
    isEnabled: () => Promise.resolve(enabled),
    onOff,
    report: (event, props) => reports.push({ event, props }),
  });
  return { l, reports, typing, onOff };
}

describe("#4943 B13 Host chat live", () => {
  test("H1 one channel per conversation for every screen part; the last leave closes it", async () => {
    const f = fakeHub();
    const thread = f.hub.acquire(`conv:${CONV}`, () => undefined, () => undefined);
    const typingLine = f.hub.acquire(`conv:${CONV}`, () => undefined, () => undefined);
    expect(f.opened).toEqual([`conv:${CONV}`]);
    thread.send("typing", { user_id: "me" });
    expect(f.sent).toEqual([]); // not before SUBSCRIBED
    f.status("SUBSCRIBED");
    thread.send("typing", { user_id: "me" });
    expect(f.sent).toEqual([{ event: "typing", payload: { user_id: "me" } }]);
    thread.release();
    expect(f.closed()).toBe(0);
    typingLine.release();
    expect(f.closed()).toBe(1);
  });

  test("H2 catch-up: the first join is the screen's own read; every rejoin re-reads, debounced", async () => {
    jest.useFakeTimers();
    const changes: HostChatChange[] = [];
    const { l } = listener((k) => changes.push(k));
    l.onStatus("SUBSCRIBED");
    jest.advanceTimersByTime(HOST_CHAT_REFRESH_MS);
    expect(changes).toEqual([]);
    l.onStatus("CHANNEL_ERROR");
    l.onStatus("SUBSCRIBED");
    l.onMessage("message_created", { message_id: "m1", conversation_id: CONV, op: "created" });
    l.onMessage("message_updated", { message_id: "m1", conversation_id: CONV, op: "updated" });
    jest.advanceTimersByTime(HOST_CHAT_REFRESH_MS);
    expect(changes.sort()).toEqual(["catchup", "messages"]);
    l.stop();
    jest.useRealTimers();
  });

  test("H3 another chat's ids, and typing, never trigger a re-read; typing reaches the typing line", () => {
    jest.useFakeTimers();
    const changes: HostChatChange[] = [];
    const { l, typing } = listener((k) => changes.push(k));
    l.onMessage("message_created", { message_id: "x", conversation_id: "other", op: "created" });
    l.onMessage("typing_start", { userId: "guest-1" });
    l.onMessage("reaction_changed", { reaction_id: "r", message_id: "m", conversation_id: CONV, op: "created" });
    l.onMessage("read_changed", { conversation_id: CONV, op: "updated" });
    jest.advanceTimersByTime(HOST_CHAT_REFRESH_MS);
    expect(changes.sort()).toEqual(["reactions", "reads"]);
    expect(typing).toEqual(["typing_start:guest-1"]);
    l.stop();
    jest.useRealTimers();
  });

  test("H4 kill switch: a rejoin that finds the flag off turns the listener off", async () => {
    const onOff = jest.fn();
    const { l } = listener(() => undefined, false, onOff);
    l.onStatus("SUBSCRIBED");
    l.onStatus("SUBSCRIBED");
    await settle();
    expect(onOff).toHaveBeenCalledTimes(1);
    l.stop();
  });

  test("H5 sign-out closes every conversation channel; counts only reach analytics", async () => {
    const f = fakeHub();
    f.hub.acquire(`conv:${CONV}`, () => undefined, () => undefined);
    f.hub.acquire("conv:other", () => undefined, () => undefined);
    f.hub.closeAll();
    expect(f.closed()).toBe(2);
    expect(f.hub.listenerCount(`conv:${CONV}`)).toBe(0);

    const { l, reports } = listener(() => undefined);
    l.onStatus("SUBSCRIBED");
    l.onMessage("message_created", { message_id: "m1", conversation_id: CONV, op: "created" });
    l.notePostgres("m1");
    l.notePostgres("m2");
    l.stop();
    const report = reports.find((r) => r.event === HOST_CHAT_SIDE_BY_SIDE_EVENT);
    expect(report?.props).toMatchObject({ group: "chat", app: "host", items: 2, both_paths: 1, broadcast_missed: 1 });
    expect(JSON.stringify(report?.props)).not.toContain("m1");
  });
});
