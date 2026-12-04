/**
 * #4734: a support Retry never posts twice, never drops a real message, and
 * never posts into a teammate's chat, because support-send keeps the
 * message's request key and (for staff) checks who has the chat.
 *
 * Behavioural: drives the REAL outbox hook (useHostChatOutbox, mounted with
 * react-test-renderer) and the REAL support `deliver` (createSupportDeliver,
 * the one SupportThreadCore builds) against a fake support server that keeps
 * request keys and refuses a held chat as support-send does. Only the network
 * functions (upload, send) are fakes.
 *
 * FAILS ON REVERT:
 * - drop the key from createSupportDeliver's send call and (a) fails: the
 *   lost-reply Retry posts the message a second time;
 * - delete the held_by_teammate line in createSupportDeliver and (e) fails:
 *   the cached holder no longer stops the send at once.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { useHostChatOutbox, type HostChatOutbox } from "../../hostChat/hostChatOutbox";
import {
  createSupportDeliver,
  failedSupportDelivery,
  type SupportOutboxPayload,
} from "../supportSendRetry";
import { staffThreadReadOnly } from "../staffInboxClaim";
import { SupportSendError, type SupportAttachment, type SupportThreadMessage } from "../../../services/supportService";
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

/** A fake support server (request keys, holder check) plus the screen's cached read of it. */
function fakeServer(options: { staffMode?: boolean } = {}) {
  const messages: SupportThreadMessage[] = [];
  const keys = new Map<string, string>();
  const state = { holderId: null as string | null, cachedHolder: null as string | null, nextId: 1, outcomes: [] as SendOutcome[] };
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
  const upload = jest.fn(async (): Promise<string> => `att${state.nextId++}`);
  const keysSeen: string[] = [];
  const send = jest.fn(async (_ticket: string, content: string, ids: string[], note: boolean, key: string): Promise<string | null> => {
    keysSeen.push(key);
    const outcome = state.outcomes.shift() ?? "ok";
    if (outcome === "never_arrived") throw new Error("network");
    const known = keys.get(key);
    let id: string;
    if (known !== undefined && messages.some((m) => m.id === known)) {
      id = known; // replayed: nothing new is posted
    } else {
      if (options.staffMode && state.holderId !== null && state.holderId !== ME) {
        throw new SupportSendError("held_by_other", "Zara has this.", "Zara");
      }
      id = post(content, ids, note);
      keys.set(key, id);
    }
    if (outcome === "lost_reply") throw new Error("network");
    return id;
  });
  const deliver = createSupportDeliver({
    current: () => ({ seen: { ticketId: TICKET, holderId: state.cachedHolder }, userId: ME }),
    staffMode: options.staffMode ?? false,
    upload,
    send,
    sent: async () => undefined,
    failed: async () => false,
  });
  return { messages, state, upload, send, deliver, keysSeen };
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
  test("(a) the first try arrived but its reply was lost: Retry posts nothing and gets the first message back", async () => {
    const server = fakeServer();
    const ui = await mountOutbox(server.deliver);
    server.state.outcomes = ["lost_reply"];
    await ui.submit({ content: "hello", images: [], note: false }, "k1");
    expect(ui.statusOf("k1")).toBe("failed");
    await ui.retry("k1");
    expect(server.messages.map((m) => m.content)).toEqual(["hello"]);
    expect(ui.statusOf("k1")).toBe("delivered");
    expect(ui.sentIdOf("k1")).toBe("m1");
    expect(server.keysSeen).toEqual(["k1", "k1"]);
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
    expect(server.messages.map((m) => m.content)).toEqual(["ok", "ok"]);
    expect(ui.statusOf("k2")).toBe("delivered");
    expect(ui.sentIdOf("k2")).toBe(server.messages[1].id);
  });

  test("(c) two photo-only messages, the second never arrived: Retry sends its photo, uploaded once", async () => {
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
    expect(server.upload).toHaveBeenCalledTimes(2);
  });

  test("(d) a teammate took the chat and the screen has not seen it: the server refuses, nothing is posted; Take over, then Retry sends once", async () => {
    const server = fakeServer({ staffMode: true });
    const ui = await mountOutbox(server.deliver);
    server.state.outcomes = ["never_arrived"];
    await ui.submit({ content: "on it", images: [], note: false }, "k1");
    server.state.holderId = "zara"; // the cache still says nobody has it
    await ui.retry("k1");
    expect(server.messages).toHaveLength(0);
    expect(ui.statusOf("k1")).toBe("failed");

    server.state.cachedHolder = "zara"; // the screen re-reads after held_by_other
    const takeOver = jest.fn(() => {
      server.state.holderId = ME;
      server.state.cachedHolder = ME;
    });
    const discard = jest.fn();
    const bubble = failedSupportDelivery(staffThreadReadOnly(server.state.cachedHolder, ME), words, { retry: jest.fn(), takeOver, discard });
    expect(bubble).toMatchObject({ state: "failed", retryLabel: "Take over", secondaryLabel: "Discard" });
    if (bubble.state !== "failed" || bubble.onSecondary === undefined) throw new Error("expected Take over and Discard");
    bubble.onSecondary();
    expect(discard).toHaveBeenCalledTimes(1);
    bubble.onRetry();
    expect(takeOver).toHaveBeenCalledTimes(1);

    await ui.retry("k1");
    expect(server.messages.map((m) => m.content)).toEqual(["on it"]);
    expect(ui.statusOf("k1")).toBe("delivered");
    expect(failedSupportDelivery(staffThreadReadOnly(server.state.cachedHolder, ME), words, { retry: jest.fn(), takeOver, discard })).toMatchObject({ retryLabel: "Retry" });
  });

  test("(e) the screen already shows a teammate has the chat: the send stops at once, no network", async () => {
    const server = fakeServer({ staffMode: true });
    const ui = await mountOutbox(server.deliver);
    server.state.holderId = "zara";
    server.state.cachedHolder = "zara";
    await ui.submit({ content: "on it", images: [], note: false }, "k1");
    expect(server.send).not.toHaveBeenCalled();
    expect(ui.statusOf("k1")).toBe("failed");
  });

  test("(f) a host's send is never checked for a holder", async () => {
    const server = fakeServer({ staffMode: false });
    const ui = await mountOutbox(server.deliver);
    server.state.holderId = "zara";
    server.state.cachedHolder = "zara";
    await ui.submit({ content: "thanks", images: [], note: false }, "k1");
    expect(server.messages).toHaveLength(1);
    expect(ui.statusOf("k1")).toBe("delivered");
  });
});
