/**
 * #4931 N1 / SC-3 — a team member mutes a brand Guest chat for themselves.
 * The switch moves at once; a failed write goes back and says so. The sheet
 * shows the switch with copy that keeps O1 (tags and replies still notify).
 */
import React from "react";
import { describe, expect, test, beforeEach } from "@jest/globals";

const mockFetch = jest.fn<Promise<boolean>, [string]>();
const mockSet = jest.fn<Promise<{ error: string | null }>, [string, boolean]>();
jest.mock("../../services/groupChatService", () => ({
  fetchMyGuestChatMuted: (id: string) => mockFetch(id),
  setMyGuestChatMuted: (id: string, v: boolean) => mockSet(id, v),
}));
const mockAlert = jest.fn();
jest.mock("../../components/ui/showAlert", () => ({ showAlert: (...a: unknown[]) => mockAlert(...a) }));

interface TestNode { props: Record<string, unknown> & { testID?: string } }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (e: React.ReactElement) => { root: { find: (p: (n: TestNode) => boolean) => TestNode }; toJSON: () => unknown };
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { useGuestChatMute, GUEST_CHAT_MUTE_FAILED, type GuestChatMute } from "../useGuestChatMute";

let latest: GuestChatMute | null = null;
function Probe({ id }: { id: string | null }): null {
  latest = useGuestChatMute(id);
  return null;
}
async function mount(id: string | null): Promise<void> {
  await TestRenderer.act(async () => { TestRenderer.create(<Probe id={id} />); });
  await TestRenderer.act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  latest = null;
  jest.clearAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("useGuestChatMute", () => {
  test("reads your own setting, and a change shows at once and is saved", async () => {
    mockFetch.mockResolvedValue(false);
    mockSet.mockResolvedValue({ error: null });
    await mount("conv-1");
    expect(latest?.muted).toBe(false);
    await TestRenderer.act(async () => { await latest?.setMuted(true); });
    expect(mockSet).toHaveBeenCalledWith("conv-1", true);
    expect(latest?.muted).toBe(true);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test("a failed write goes back and tells you", async () => {
    mockFetch.mockResolvedValue(false);
    mockSet.mockResolvedValue({ error: "rls" });
    await mount("conv-1");
    await TestRenderer.act(async () => { await latest?.setMuted(true); });
    expect(latest?.muted).toBe(false);
    expect(mockAlert).toHaveBeenCalledWith(GUEST_CHAT_MUTE_FAILED, undefined, undefined, { kind: "warn" });
  });

  test("a failed read is an error, never a made-up setting", async () => {
    mockFetch.mockRejectedValue(new Error("offline"));
    await mount("conv-1");
    expect(latest?.muted).toBeNull();
    expect(latest?.error).toBe("Couldn't load your notification setting.");
    await TestRenderer.act(async () => { await latest?.setMuted(true); });
    expect(mockSet).toHaveBeenCalledTimes(1);
  });

  test("no chat yet: nothing is read or written", async () => {
    await mount(null);
    expect(mockFetch).not.toHaveBeenCalled();
    await TestRenderer.act(async () => { await latest?.setMuted(true); });
    expect(mockSet).not.toHaveBeenCalled();
  });
});

describe("Guest chat settings sheet", () => {
  test("shows Mute notifications with the O1 note and calls back on a change", async () => {
    jest.doMock("../../components/ui/Sheet", () => ({
      Sheet: (p: { visible: boolean; children: React.ReactNode }) => (p.visible ? p.children : null),
    }));
    jest.doMock("../../components/ui/SheetScrollLayout", () => ({
      SheetScrollLayout: (p: { children: React.ReactNode }) => p.children,
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { GroupChatModerationSheet } = require("../../components/groupChat/GroupChatModerationSheet") as typeof import("../../components/groupChat/GroupChatModerationSheet");
    const onToggle = jest.fn();
    let tree: ReturnType<typeof TestRenderer.create> | null = null;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <GroupChatModerationSheet
          visible
          onClose={() => undefined}
          broadcastOnly={false}
          participants={[]}
          loading={false}
          onToggleBroadcastOnly={() => undefined}
          onRemoveParticipant={() => undefined}
          notificationsMuted={false}
          onToggleNotificationsMuted={onToggle}
        />,
      );
    });
    const json = JSON.stringify((tree as unknown as { toJSON: () => unknown }).toJSON());
    expect(json).toContain("Mute notifications");
    expect(json).toContain("A tag or a reply to you still notifies you.");
    const sw = (tree as unknown as { root: { find: (p: (n: TestNode) => boolean) => TestNode } }).root.find(
      (n) => n.props.testID === "group-chat-mute-switch" && typeof n.props.onValueChange === "function",
    );
    await TestRenderer.act(async () => { (sw.props.onValueChange as (v: boolean) => void)(true); });
    expect(onToggle).toHaveBeenCalledWith(true);
  });
});
