/**
 * #4734 retest 2 (tester): attacks the support Retry identity rule from angles
 * the implementor's file does not use: two ambiguous identical items at once,
 * a stale pre-send snapshot, a deleted or changed message, a double Retry, and
 * a teammate taking the chat at different moments. Drives the REAL outbox hook
 * and the REAL createSupportDeliver against a fake server (only read, upload,
 * send are fakes). No source-text matching.
 *
 * test.failing marks a product gap this file proves; each is listed on #4734.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { useHostChatOutbox, type HostChatOutbox } from "../../hostChat/hostChatOutbox";
import { createSupportDeliver, type SupportOutboxPayload, type SupportThreadView } from "../supportSendRetry";
import type { SupportAttachment, SupportThreadMessage } from "../../../services/supportService";
import type { SupportPickedImage } from "../supportRequestModel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => unknown;
};
const act = TestRenderer.act;

const ME = "me";
const PHOTO: SupportPickedImage = { uri: "file:///a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 10 };
type Outcome = "ok" | "lost_reply" | "never_arrived";

function fakeServer(options: { staffMode?: boolean; nullIds?: boolean } = {}) {
  const messages: SupportThreadMessage[] = [];
  const state = { holderId: null as string | null, cachedHolder: null as string | null, cache: [] as SupportThreadMessage[], nextId: 1, outcomes: [] as Outcome[], afterReread: null as null | (() => void) };
  const post = (content: string, attachmentIds: string[], note: boolean, sender = ME): string => {
    const id = `m${state.nextId++}`;
    messages.push({
      id, sender_id: sender, content, created_at: new Date().toISOString(), is_internal: note, message_type: null,
      sender_display_name_snapshot: null, sender_role_snapshot: null,
      attachments: attachmentIds.map((a): SupportAttachment => ({
        id: a, message_id: id, storage_path: `p/${a}`, kind: "image", mime: "image/jpeg", width: null, height: null, duration_ms: null, is_internal: note,
      })),
    });
    return id;
  };
  const view = (list: SupportThreadMessage[], holder: string | null = state.holderId): SupportThreadView => ({ ticketId: "t1", holderId: holder, messages: [...list] });
  const reread = jest.fn(async (): Promise<SupportThreadView> => {
    state.cache = [...messages];
    state.cachedHolder = state.holderId;
    const out = view(messages);
    state.afterReread?.();
    return out;
  });
  const upload = jest.fn(async (): Promise<string> => `att${state.nextId++}`);
  const send = jest.fn(async (_t: string, content: string, ids: string[], note: boolean): Promise<string | null> => {
    const outcome = state.outcomes.shift() ?? "ok";
    if (outcome === "never_arrived") throw new Error("network");
    const id = post(content, ids, note);
    if (outcome === "lost_reply") throw new Error("network");
    return options.nullIds ? null : id;
  });
  const supportDeliver = createSupportDeliver({ staffMode: options.staffMode ?? false, reread, upload, send, sent: async () => undefined, failed: async () => false });
  const deliver = (payload: SupportOutboxPayload, key: string): Promise<string | null> => supportDeliver(payload, key, view(state.cache, state.cachedHolder), ME);
  return { messages, state, reread, upload, send, deliver, post };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(deliver: (p: SupportOutboxPayload, k: string) => Promise<string | null>) {
  const box: { current: HostChatOutbox<SupportOutboxPayload> | null } = { current: null };
  const none = new Set<string>();
  function Harness(): null {
    box.current = useHostChatOutbox<SupportOutboxPayload>(deliver, none);
    return null;
  }
  await act(async () => {
    TestRenderer.create(React.createElement(Harness));
  });
  const ob = (): HostChatOutbox<SupportOutboxPayload> => {
    if (box.current === null) throw new Error("not mounted");
    return box.current;
  };
  return {
    status: (key: string) => ob().items.find((i) => i.key === key)?.status,
    sentId: (key: string) => ob().items.find((i) => i.key === key)?.sentId,
    submit: async (p: SupportOutboxPayload, key: string) => {
      await act(async () => ob().submit(p, key));
      await settle();
    },
    retry: async (key: string) => {
      await act(async () => ob().retry(key));
      await settle();
    },
    retryTwiceInOneTick: async (key: string) => {
      await act(async () => {
        ob().retry(key);
        ob().retry(key);
      });
      await settle();
    },
  };
}

const text = (content: string): SupportOutboxPayload => ({ content, images: [], note: false });

describe("two identical outbox items ambiguous at once", () => {
  test.each([
    ["k1 then k2", ["k1", "k2"]],
    ["k2 then k1", ["k2", "k1"]],
  ])("both lost replies, Retry %s: each maps to its own server message, none dropped, none sent twice", async (_name, order) => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply", "lost_reply"];
    await ui.submit(text("ok"), "k1");
    await ui.submit(text("ok"), "k2");
    for (const key of order) await ui.retry(key);
    expect(s.messages).toHaveLength(2);
    expect(s.send).toHaveBeenCalledTimes(2);
    expect(ui.status("k1")).toBe("delivered");
    expect(ui.status("k2")).toBe("delivered");
    expect(new Set([ui.sentId("k1"), ui.sentId("k2")]).size).toBe(2);
  });

  test("one arrived (lost reply), one never did, Retry the never-arrived one first: exactly two messages exist and both bubbles deliver", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["never_arrived", "lost_reply"];
    await ui.submit(text("ok"), "k1");
    await ui.submit(text("ok"), "k2");
    await ui.retry("k1");
    await ui.retry("k2");
    expect(s.messages).toHaveLength(2);
    expect(ui.status("k1")).toBe("delivered");
    expect(ui.status("k2")).toBe("delivered");
    expect(new Set([ui.sentId("k1"), ui.sentId("k2")]).size).toBe(2);
  });

  test("three identical, middle one never arrived, Retry all: three messages, no more", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply", "never_arrived", "lost_reply"];
    for (const key of ["a", "b", "c"]) await ui.submit(text("hi"), key);
    for (const key of ["c", "b", "a"]) await ui.retry(key);
    expect(s.messages).toHaveLength(3);
    expect(["a", "b", "c"].map(ui.status)).toEqual(["delivered", "delivered", "delivered"]);
  });
});

describe("the message changes on the server between try and Retry", () => {
  test("deleted on the server: Retry posts it again once (never silently marks a vanished message delivered)", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply"];
    await ui.submit(text("hello"), "k1");
    s.messages.splice(0, 1);
    await ui.retry("k1");
    expect(s.messages.map((m) => m.content)).toEqual(["hello"]);
    expect(ui.status("k1")).toBe("delivered");
  });

  test("words changed on the server: Retry still sends mine (a different message is never taken for it)", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply"];
    await ui.submit(text("hello"), "k1");
    s.messages[0] = { ...s.messages[0], content: "hello (edited)" };
    await ui.retry("k1");
    expect(s.messages.map((m) => m.content)).toEqual(["hello (edited)", "hello"]);
    expect(ui.status("k1")).toBe("delivered");
  });

  test("a teammate's identical words never count as mine", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["never_arrived"];
    await ui.submit(text("thanks"), "k1");
    s.post("thanks", [], false, "zara");
    await ui.retry("k1");
    expect(s.messages.filter((m) => m.sender_id === ME)).toHaveLength(1);
    expect(ui.status("k1")).toBe("delivered");
  });
});

describe("the pre-send snapshot is stale", () => {
  test("the cache is refetched mid-send with an unrelated newer message: Retry still matches only the right one", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply"];
    s.send.mockImplementationOnce(async (_t, content, ids, note) => {
      s.post("teammate says hi", [], false, "zara");
      s.state.cache = [...s.messages];
      const id = s.post(content, ids, note);
      s.state.cache = [...s.messages];
      void id;
      throw new Error("network");
    });
    await ui.submit(text("mine"), "k1");
    await ui.retry("k1");
    expect(s.messages.filter((m) => m.content === "mine")).toHaveLength(1);
    expect(ui.status("k1")).toBe("delivered");
  });

  // Known gap (documented in supportSendRetry.ts): my identical words posted
  // from another tab BEFORE the screen's read caught up are not in the
  // snapshot, so a later lost-reply Retry takes that older message for this one
  // and drops the new one. The fix is a server request key (held for Seth).
  test.failing("same words posted from another tab before the cache caught up, then this send never arrived: Retry still sends", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.post("ok", [], false); // other tab; the screen's cache does not have it yet
    s.state.outcomes = ["never_arrived"];
    await ui.submit(text("ok"), "k1");
    await ui.retry("k1");
    expect(s.messages.filter((m) => m.sender_id === ME)).toHaveLength(2);
  });

  // Gap (only if support-send ever omits message_id): the delivered message is not
  // claimed, so a later look-alike item with a stale snapshot takes it and its own is dropped.
  test.failing("the send reply carried no message id and the cache was stale: a later look-alike lost-reply item is not matched to the delivered one", async () => {
    const s = fakeServer({ nullIds: true });
    const ui = await mount(s.deliver);
    await ui.submit(text("ok"), "k1");
    s.state.cache = []; // screen has not re-rendered with the refetch yet
    s.state.outcomes = ["never_arrived"];
    await ui.submit(text("ok"), "k2");
    await ui.retry("k2");
    expect(s.messages).toHaveLength(2);
  });
});

describe("Retry tapped twice quickly", () => {
  test("lost reply: two Retry calls in one tick make one re-read, no send, delivered", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply"];
    await ui.submit(text("hello"), "k1");
    await ui.retryTwiceInOneTick("k1");
    expect(s.reread).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.messages).toHaveLength(1);
    expect(ui.status("k1")).toBe("delivered");
  });

  test("never arrived with a photo: two Retry calls in one tick send once and upload the photo once", async () => {
    const s = fakeServer();
    const ui = await mount(s.deliver);
    s.state.outcomes = ["never_arrived"];
    await ui.submit({ content: "", images: [PHOTO], note: false }, "k1");
    await ui.retryTwiceInOneTick("k1");
    expect(s.messages).toHaveLength(1);
    expect(s.upload).toHaveBeenCalledTimes(1);
    expect(ui.status("k1")).toBe("delivered");
  });
});

describe("a teammate takes the chat", () => {
  test("between the first try and a Retry that re-reads: the re-read holder wins over the stale cache, nothing is posted", async () => {
    const s = fakeServer({ staffMode: true });
    const ui = await mount(s.deliver);
    s.state.outcomes = ["never_arrived"];
    await ui.submit(text("on it"), "k1");
    s.state.holderId = "zara"; // the cache still says nobody holds it
    await ui.retry("k1");
    expect(s.messages).toHaveLength(0);
    expect(ui.status("k1")).toBe("failed");
  });

  test("the lost-reply message did arrive and then a teammate took the chat: Retry still marks it delivered (nothing new is posted)", async () => {
    const s = fakeServer({ staffMode: true });
    const ui = await mount(s.deliver);
    s.state.outcomes = ["lost_reply"];
    await ui.submit(text("on it"), "k1");
    s.state.holderId = "zara";
    await ui.retry("k1");
    expect(s.messages).toHaveLength(1);
    expect(ui.status("k1")).toBe("delivered");
  });

  // Gap: a try that failed BEFORE the message send (a photo upload) has no
  // re-read on Retry, so the holder check uses the screen's cached read. If a
  // teammate took the chat and the cache has not refetched, Retry posts into it.
  test.failing("upload failed, teammate took the chat, cache not refetched yet: Retry posts nothing", async () => {
    const s = fakeServer({ staffMode: true });
    const ui = await mount(s.deliver);
    s.upload.mockImplementationOnce(async () => {
      throw new Error("upload failed");
    });
    await ui.submit({ content: "", images: [PHOTO], note: false }, "k1");
    s.state.holderId = "zara";
    await ui.retry("k1");
    expect(s.messages).toHaveLength(0);
  });

  // Gap (server side): the chat is taken after the Retry's re-read and before
  // support-send runs. The client cannot see it; support-send does not check the holder.
  test.failing("holder changes between the re-read and the send: nothing is posted", async () => {
    const s = fakeServer({ staffMode: true });
    const ui = await mount(s.deliver);
    s.state.outcomes = ["never_arrived"];
    await ui.submit(text("on it"), "k1");
    s.state.afterReread = () => {
      s.state.holderId = "zara";
    };
    await ui.retry("k1");
    expect(s.messages).toHaveLength(0);
  });
});
