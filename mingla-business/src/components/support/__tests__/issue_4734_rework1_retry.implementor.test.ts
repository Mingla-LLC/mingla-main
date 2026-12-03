/**
 * #4734 rework 2: a support Retry never posts twice, never drops a real
 * message, and never posts into a teammate's chat.
 *
 * Behavioural: drives the REAL outbox hook (useHostChatOutbox, mounted with
 * react-test-renderer) and the REAL support `deliver` (createSupportDeliver,
 * the one SupportThreadCore builds) against a fake support server. Only the
 * network functions (read, upload, send) are fakes.
 *
 * FAILS ON REVERT:
 * - delete the snapshot/claimed exclusion line in findAlreadySentMessage and
 *   (b) and (c) fail: the second identical message is marked delivered unsent;
 * - delete the held_by_teammate line in createSupportDeliver and (d) fails:
 *   Retry posts into the teammate's chat.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { useHostChatOutbox, type HostChatOutbox } from "../../hostChat/hostChatOutbox";
import {
  createSupportDeliver,
  failedSupportDelivery,
  findAlreadySentMessage,
  type SupportOutboxPayload,
  type SupportThreadView,
} from "../supportSendRetry";
import { staffThreadReadOnly } from "../staffInboxClaim";
import type { SupportAttachment, SupportThreadMessage } from "../../../services/supportService";
import type { SupportPickedImage } from "../supportRequestModel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// react-test-renderer ships no types in this tree (same pattern as issue_885).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => unknown;
};
const act = TestRenderer.act;

const ME = "me";
const TICKET = "t1";
const PHOTO: SupportPickedImage = { uri: "file:///a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 10 };

type SendOutcome = "ok" | "lost_reply" | "never_arrived";

/** A fake support server plus the screen's cached read of it. */
function fakeServer(options: { staffMode?: boolean } = {}) {
  const messages: SupportThreadMessage[] = [];
  const state = { holderId: null as string | null, cache: [] as SupportThreadMessage[], readFails: false, nextId: 1, outcomes: [] as SendOutcome[] };
  const post = (content: string, attachmentIds: string[], note: boolean): string => {
    const id = `m${state.nextId++}`;
    messages.push({
      id, sender_id: ME, content, created_at: new Date().toISOString(), is_internal: note, message_type: null,
      sender_display_name_snapshot: null, sender_role_snapshot: null,
      attachments: attachmentIds.map((a): SupportAttachment => ({
        id: a, message_id: id, storage_path: `p/${a}`, kind: "image", mime: "image/jpeg", width: null, height: null, duration_ms: null, is_internal: note,
      })),
    });
    return id;
  };
  const view = (list: SupportThreadMessage[]): SupportThreadView => ({ ticketId: TICKET, holderId: state.holderId, messages: [...list] });
  const reread = jest.fn(async (): Promise<SupportThreadView> => {
    if (state.readFails) throw new Error("network");
    state.cache = [...messages];
    return view(messages);
  });
  const upload = jest.fn(async (): Promise<string> => `att${state.nextId++}`);
  const send = jest.fn(async (_ticket: string, content: string, ids: string[], note: boolean): Promise<string | null> => {
    const outcome = state.outcomes.shift() ?? "ok";
    if (outcome === "never_arrived") throw new Error("network");
    const id = post(content, ids, note);
    if (outcome === "lost_reply") throw new Error("network");
    return id;
  });
  const supportDeliver = createSupportDeliver({
    current: () => ({ seen: view(state.cache), userId: ME }),
    staffMode: options.staffMode ?? false,
    reread,
    upload,
    send,
    sent: async () => {
      state.cache = [...messages];
    },
    failed: async () => false,
  });
  const deliver = supportDeliver;
  return { messages, state, reread, upload, send, deliver };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountOutbox(deliver: (p: SupportOutboxPayload, k: string) => Promise<string | null>) {
  const box: { current: HostChatOutbox<SupportOutboxPayload> | null } = { current: null };
  const none = new Set<string>();
  function Harness(): null {
    box.current = useHostChatOutbox<SupportOutboxPayload>(deliver, none);
    return null;
  }
  await act(async () => {
    TestRenderer.create(React.createElement(Harness));
  });
  const outbox = (): HostChatOutbox<SupportOutboxPayload> => {
    if (box.current === null) throw new Error("not mounted");
    return box.current;
  };
  const statusOf = (key: string): string | undefined => outbox().items.find((item) => item.key === key)?.status;
  const sentIdOf = (key: string): string | null | undefined => outbox().items.find((item) => item.key === key)?.sentId;
  const submit = async (payload: SupportOutboxPayload, key: string): Promise<void> => {
    await act(async () => outbox().submit(payload, key));
    await settle();
  };
  const retry = async (key: string): Promise<void> => {
    await act(async () => outbox().retry(key));
    await settle();
  };
  return { outbox, statusOf, sentIdOf, submit, retry };
}

const words = { notSent: "Not sent.", notSentHeld: "Not sent: Zara has this chat.", retry: "Retry", takeOver: "Take over", discard: "Discard" };

describe("support Retry, driven through the real outbox and deliver", () => {
  test("(a) the first try arrived but its reply was lost: Retry sends nothing and marks it delivered", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    server.state.outcomes = ["lost_reply"];
    await ui.submit({ content: "hello", images: [], note: false }, "k1");
    expect(ui.statusOf("k1")).toBe("failed");
    await ui.retry("k1");
    expect(server.send).toHaveBeenCalledTimes(1);
    expect(server.messages.map((m) => m.content)).toEqual(["hello"]);
    expect(ui.statusOf("k1")).toBe("delivered");
    expect(ui.sentIdOf("k1")).toBe("m1");
  });

  test("(b) two identical messages, the second never arrived: Retry on the second DOES send it", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    await ui.submit({ content: "ok", images: [], note: false }, "k1");
    expect(ui.statusOf("k1")).toBe("delivered");
    server.state.outcomes = ["never_arrived"];
    await ui.submit({ content: "ok", images: [], note: false }, "k2");
    expect(ui.statusOf("k2")).toBe("failed");
    await ui.retry("k2");
    expect(server.send).toHaveBeenCalledTimes(3);
    expect(server.messages.map((m) => m.content)).toEqual(["ok", "ok"]);
    expect(ui.statusOf("k2")).toBe("delivered");
    expect(ui.sentIdOf("k2")).toBe(server.messages[1].id);
  });

  test("(c) two photo-only messages, the second never arrived: Retry DOES send its photo", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    await ui.submit({ content: "", images: [PHOTO], note: false }, "p1");
    server.state.outcomes = ["never_arrived"];
    await ui.submit({ content: "", images: [PHOTO], note: false }, "p2");
    expect(ui.statusOf("p2")).toBe("failed");
    await ui.retry("p2");
    expect(server.messages).toHaveLength(2);
    expect(server.messages[1].attachments).toHaveLength(1);
    expect(ui.sentIdOf("p2")).toBe(server.messages[1].id);
    // The second photo was uploaded once and reused by the Retry.
    expect(server.upload).toHaveBeenCalledTimes(2);
  });

  test("(d) a failed bubble queued before a teammate took the chat: Retry sends nothing; Take over, then Retry sends once", async () => {
    const server = fakeServer({ staffMode: true });
    const ui = await mountOutbox(server.deliver);
    server.state.outcomes = ["never_arrived"];
    await ui.submit({ content: "on it", images: [], note: false }, "k1");
    expect(ui.statusOf("k1")).toBe("failed");
    server.state.holderId = "zara";
    server.state.cache = [...server.messages];
    await ui.retry("k1");
    expect(server.send).toHaveBeenCalledTimes(1);
    expect(server.messages).toHaveLength(0);
    expect(ui.statusOf("k1")).toBe("failed");

    const takeOver = jest.fn(() => {
      server.state.holderId = ME;
    });
    const discard = jest.fn();
    const bubble = failedSupportDelivery(staffThreadReadOnly(server.state.holderId, ME), words, { retry: jest.fn(), takeOver, discard });
    expect(bubble).toMatchObject({ state: "failed", retryLabel: "Take over", secondaryLabel: "Discard" });
    if (bubble.state !== "failed" || bubble.onSecondary === undefined) throw new Error("expected Take over and Discard");
    bubble.onSecondary();
    expect(discard).toHaveBeenCalledTimes(1);
    bubble.onRetry();
    expect(takeOver).toHaveBeenCalledTimes(1);

    await ui.retry("k1");
    expect(server.send).toHaveBeenCalledTimes(2);
    expect(server.messages.map((m) => m.content)).toEqual(["on it"]);
    expect(ui.statusOf("k1")).toBe("delivered");
    expect(failedSupportDelivery(staffThreadReadOnly(server.state.holderId, ME), words, { retry: jest.fn(), takeOver, discard })).toMatchObject({ retryLabel: "Retry" });
  });

  test("(e) the re-read fails: nothing is sent, nothing is dropped, the bubble stays Not sent", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    server.state.outcomes = ["lost_reply"];
    await ui.submit({ content: "hello", images: [], note: false }, "k1");
    server.state.readFails = true;
    await ui.retry("k1");
    expect(server.reread).toHaveBeenCalledTimes(1);
    expect(server.send).toHaveBeenCalledTimes(1);
    expect(ui.statusOf("k1")).toBe("failed");
    // Once the read works again, the same Retry finds the arrived message.
    server.state.readFails = false;
    await ui.retry("k1");
    expect(server.send).toHaveBeenCalledTimes(1);
    expect(ui.sentIdOf("k1")).toBe("m1");
  });

  test("a try that failed before the send was called is known not sent: Retry skips the match and sends", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    await ui.submit({ content: "", images: [PHOTO], note: false }, "p1");
    server.upload.mockImplementationOnce(async () => {
      throw new Error("upload failed");
    });
    await ui.submit({ content: "", images: [PHOTO], note: false }, "p2");
    expect(ui.statusOf("p2")).toBe("failed");
    await ui.retry("p2");
    // Retry re-reads the holder, but the first try never sent, so no look-alike is matched.
    expect(server.reread).toHaveBeenCalledTimes(1);
    expect(server.messages).toHaveLength(2);
    expect(ui.statusOf("p2")).toBe("delivered");
  });

  test("Retry after a pre-send failure whose re-read fails: nothing is sent, bubble stays Not sent", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    server.upload.mockImplementationOnce(async () => {
      throw new Error("upload failed");
    });
    await ui.submit({ content: "", images: [PHOTO], note: false }, "p3");
    expect(ui.statusOf("p3")).toBe("failed");
    server.reread.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await ui.retry("p3");
    expect(server.send).not.toHaveBeenCalled();
    expect(ui.statusOf("p3")).toBe("failed");
  });
});

describe("findAlreadySentMessage", () => {
  const msg = (over: Partial<SupportThreadMessage>): SupportThreadMessage => ({
    id: "m1", sender_id: ME, content: "hi", created_at: new Date().toISOString(), is_internal: false, message_type: null,
    sender_display_name_snapshot: null, sender_role_snapshot: null, attachments: [], ...over,
  });
  const query = { content: " hi ", note: false, userId: ME, before: new Set<string>(), taken: new Set<string>() };

  test("ignores someone else's message, a note vs a reply, a system line, other words and another photo count", () => {
    for (const other of [msg({ sender_id: "zara" }), msg({ is_internal: true }), msg({ message_type: "system" }), msg({ content: "bye" }), msg({ attachments: [{ id: "a", message_id: "m1", storage_path: "p/a", kind: "image", mime: "image/jpeg", width: null, height: null, duration_ms: null, is_internal: false }] })]) {
      expect(findAlreadySentMessage([other], query)).toBeNull();
    }
    expect(findAlreadySentMessage([msg({})], query)?.id).toBe("m1");
  });
  test("without a pre-send snapshot nothing matches (Retry sends rather than guess)", () => {
    expect(findAlreadySentMessage([msg({})], { ...query, before: undefined })).toBeNull();
  });
});
