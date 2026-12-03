/**
 * #4734 wave 1 review gaps 3 and 4.
 *
 * Gap 4 (design "Thread · message not sent"): a message you send shows in the
 * thread at once with "Sending"; a failed one stays there as your own bubble
 * with "Not sent." and Retry, and Retry sends the SAME item again (same key).
 * A delivered one waits for its real message, then steps aside.
 * Gap 3 (D3): the bubble menu's Copy puts the words on the clipboard and a
 * failed copy rejects so the screen can say so.
 *
 * FAILS ON REVERT: drop the failed receipt from HostChatBubble, mark a failed
 * delivery as gone, retry with a new key, drop Copy from the team menu, or let
 * team / support send straight from the composer again, and a test fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
const setStringAsync = jest.fn<Promise<boolean>, [string]>();
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => setStringAsync(text) }));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown>; children: unknown[] }[] };
    update: (node: React.ReactElement) => void;
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const ReactNative = require("react-native") as typeof import("react-native");
const { HostChatBubble } = require("../HostChatBubble") as typeof import("../HostChatBubble");
const { useHostChatOutbox, pendingOutbox } = require("../hostChatOutbox") as typeof import("../hostChatOutbox");
const { copyHostChatText } = require("../copyHostChatText") as typeof import("../copyHostChatText");
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, "..", "..", "..", "..");
const source = (relative: string): string => readFileSync(join(ROOT, relative), "utf8");

type Outbox = ReturnType<typeof useHostChatOutbox<string>>;

function Harness({ deliver, arrived, onState }: { deliver: (p: string, k: string) => Promise<string | null>; arrived: ReadonlySet<string>; onState: (o: Outbox) => void }): null {
  onState(useHostChatOutbox<string>(deliver, arrived));
  return null;
}

describe("gap 4: a failed send stays in the thread with Retry", () => {
  test("sending, then failed, then Retry sends the same key again, then delivered and steps aside once it arrives", async () => {
    const calls: [string, string][] = [];
    let fail = true;
    const deliver = (payload: string, key: string): Promise<string | null> => {
      calls.push([payload, key]);
      return fail ? Promise.reject(new Error("offline")) : Promise.resolve("msg-1");
    };
    let state!: Outbox;
    let tree!: ReturnType<typeof TestRenderer.create>;
    const empty = new Set<string>();
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<Harness deliver={deliver} arrived={empty} onState={(o) => { state = o; }} />);
    });
    await TestRenderer.act(async () => state.submit("Door opens 7pm.", "k1"));
    expect(state.items.map((i) => [i.key, i.status])).toEqual([["k1", "failed"]]);

    fail = false;
    await TestRenderer.act(async () => state.retry("k1"));
    expect(calls).toEqual([["Door opens 7pm.", "k1"], ["Door opens 7pm.", "k1"]]);
    // Delivered but the thread has not re-read yet: the bubble stays (no blink).
    expect(state.items.map((i) => [i.key, i.status, i.sentId])).toEqual([["k1", "delivered", "msg-1"]]);

    await TestRenderer.act(async () => tree.update(<Harness deliver={deliver} arrived={new Set(["msg-1"])} onState={(o) => { state = o; }} />));
    expect(state.items).toEqual([]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("adversarial: Retry on an item that is not failed sends nothing twice", async () => {
    let resolve!: (id: string) => void;
    const deliver = jest.fn(() => new Promise<string | null>((r) => { resolve = r; }));
    let state!: Outbox;
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<Harness deliver={deliver} arrived={new Set()} onState={(o) => { state = o; }} />);
    });
    await TestRenderer.act(async () => state.submit("hi", "k2"));
    await TestRenderer.act(async () => state.retry("k2"));
    await TestRenderer.act(async () => state.retry("missing"));
    expect(deliver).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => resolve("m2"));
    expect(pendingOutbox(state.items, new Set(["m2"]))).toEqual([]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("the bubble draws Not sent. with a working Retry, and Sending while it goes", async () => {
    const onRetry = jest.fn();
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <HostChatBubble mine position="solo" delivery={{ state: "failed", label: "Not sent.", retryLabel: "Retry", onRetry }}>
          <ReactNative.Text>Door opens 7pm.</ReactNative.Text>
        </HostChatBubble>,
      );
    });
    const alerts = tree.root.findAll((node) => node.props.accessibilityRole === "alert");
    expect(alerts.length).toBeGreaterThan(0);
    const retry = tree.root.findAll((node) => node.props.accessibilityLabel === "Retry" && typeof node.props.onPress === "function");
    (retry[0].props.onPress as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => {
      tree.update(
        <HostChatBubble mine position="solo" delivery={{ state: "sending", label: "Sending" }}>
          <ReactNative.Text>Door opens 7pm.</ReactNative.Text>
        </HostChatBubble>,
      );
    });
    expect(tree.root.findAll((node) => node.props.accessibilityRole === "alert")).toHaveLength(0);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("team and support send new messages through the outbox and draw its delivery", () => {
    const team = source("src/components/minglaTeam/TeamThreadScreen.tsx");
    expect(team).toContain("kit.useHostChatOutbox<TeamOutboxPayload>(deliver, arrivedIds)");
    expect(team).toContain("outbox.submit(");
    expect(team).toContain("delivery={deliveryOf(message)}");
    expect(team).toContain('t("chat.not_sent")');
    const support = source("src/components/support/SupportThreadCore.tsx");
    expect(support).toContain("kit.useHostChatOutbox<SupportOutboxPayload>(supportDeliver, arrivedIds)");
    expect(support).toContain("outbox.submit({ content, images, note: sendingNote }, newOutboxKey())");
    expect(support).toContain("delivery={deliveryOf(message)}");
  });
});

describe("gap 3: Copy in the bubble menu", () => {
  test("copies the words on phones and on web, and rejects when nothing was copied", async () => {
    const startOS = ReactNative.Platform.OS;
    Object.defineProperty(ReactNative.Platform, "OS", { value: "ios", configurable: true });
    setStringAsync.mockResolvedValue(true);
    await copyHostChatText("Door opens 7pm.");
    expect(setStringAsync).toHaveBeenCalledWith("Door opens 7pm.");
    setStringAsync.mockResolvedValue(false);
    await expect(copyHostChatText("x")).rejects.toThrow("clipboard_refused");
    await expect(copyHostChatText("   ")).rejects.toThrow("copy_empty");

    const writeText = jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined);
    const os = startOS;
    Object.defineProperty(ReactNative.Platform, "OS", { value: "web", configurable: true });
    try {
      await copyHostChatText("on web", () => ({ writeText }));
      expect(writeText).toHaveBeenCalledWith("on web");
      await expect(copyHostChatText("no clipboard", () => undefined)).rejects.toThrow("clipboard_unavailable");
    } finally {
      Object.defineProperty(ReactNative.Platform, "OS", { value: os, configurable: true });
    }
  });

  test("the team menu has Copy, and a copy says Message copied or Couldn't copy", () => {
    const team = source("src/components/minglaTeam/TeamThreadScreen.tsx");
    expect(team).toContain('accessibilityLabel={t("chat.copy")} onPress={onCopy}');
    expect(team).toContain('() => setToast(t("chat.copied"))');
    expect(team).toContain('() => setToast(t("chat.copy_failed"))');
  });
});
