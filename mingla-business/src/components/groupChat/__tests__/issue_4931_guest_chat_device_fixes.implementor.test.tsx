/**
 * #4931 Android device test fixes (Galaxy A72, Guest chat):
 *   P1-1  (retired by #4969: GIFs go by GIPHY reference, nothing is downloaded).
 *   P2-1  tapping a posted photo opens it full screen; long-press still opens
 *         the message sheet.
 *   P2-2  a refresh after a send, reaction, unsend or realtime change keeps the
 *         list on screen (only the first load shows the spinner).
 *
 * fails-on-revert (true line deletion):
 *   - delete `onPress={() => setViewerOpen(true)}` in GroupChatMessageMedia →
 *     the viewer never gets a request and the photo case fails.
 *   - replace `if (!loadedRef.current) setLoading(true);` with
 *     `setLoading(true);` in useEventGroupChat → loading is true mid-refresh
 *     and the list case fails.
 */
import React from "react";
import { Platform } from "react-native";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRpc = jest.fn();
const mockUpload = jest.fn();
const mockSign = jest.fn(async (p: string) => ({ data: { signedUrl: `https://signed.test/${p}` }, error: null }));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    storage: {
      from: () => ({
        upload: (...args: unknown[]) => mockUpload(...args),
        createSignedUrl: (p: string) => mockSign(p),
      }),
    },
    channel: () => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: async () => undefined,
  },
}));

const mockDownload = jest.fn();
const mockInfo = jest.fn();
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  downloadAsync: (...args: unknown[]) => mockDownload(...args),
  getInfoAsync: (...args: unknown[]) => mockInfo(...args),
}));

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
const viewerRequests: unknown[] = [];
jest.mock("../../media/LazyOfferingPhotoViewer", () => ({
  OfferingPhotoViewer: (props: { request: unknown }) => {
    viewerRequests.push(props.request);
    return null;
  },
}));

const mockGetBrandGuestChat = jest.fn();
const mockListMessages = jest.fn();
jest.mock("../../../services/groupChatService", () => ({
  getBrandGuestChat: (...args: unknown[]) => mockGetBrandGuestChat(...args),
  getEventGroupChat: jest.fn(),
  listMessages: (...args: unknown[]) => mockListMessages(...args),
  postPlannerMessage: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => {
    root: { findAllByProps: (props: Record<string, unknown>) => Array<{ props: Record<string, unknown> }> };
  };
};

import { GroupChatMessageMedia } from "../GroupChatMessageMedia";
import { useEventGroupChat } from "../../../hooks/useEventGroupChat";

const CONV = "11111111-2222-4333-8444-555555555555";
const PHOTO = `${CONV}/7d3c2f2a-1b4e-4c9a-8f6b-2e1d0c9b8a77.jpg`;
const realOS = Platform.OS;
const RealBlob = globalThis.Blob;

beforeEach(() => {
  jest.clearAllMocks();
  viewerRequests.length = 0;
});
afterEach(() => {
  (Platform as { OS: string }).OS = realOS;
  globalThis.Blob = RealBlob;
});

// [TEST-MOD-APPROVED #4969] P1-1 (download a GIPHY GIF and re-upload it) is
// gone: a GIF is sent by GIPHY reference (I-4969-GIF-BY-REFERENCE), pinned in
// issue_4969_guest_chat_gif_and_files.test.tsx.

describe("#4931 P2-1 tap a posted photo", () => {
  async function renderPhoto(message: Record<string, unknown>, onLongPress: () => void) {
    let tree: ReturnType<typeof create> | null = null;
    await act(async () => {
      tree = create(React.createElement(GroupChatMessageMedia, { message: message as never, mine: true, onLongPress }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    return tree as unknown as ReturnType<typeof create>;
  }

  it("a tap opens the photo full screen; a long-press opens the message sheet (happy)", async () => {
    const onLongPress = jest.fn();
    const tree = await renderPhoto({ message_type: "image", file_url: PHOTO, file_name: "night.jpg", view_once: false }, onLongPress);
    const [photo] = tree.root.findAllByProps({ testID: "group-chat-photo" });
    expect(photo).toBeDefined();
    expect(viewerRequests[viewerRequests.length - 1]).toBeNull();
    await act(async () => {
      (photo.props.onPress as () => void)();
    });
    expect(viewerRequests[viewerRequests.length - 1]).toEqual({ images: [`https://signed.test/${PHOTO}`], index: 0, title: null });
    (photo.props.onLongPress as () => void)();
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("a view-once photo is never tappable and never opens (adversarial)", async () => {
    const tree = await renderPhoto({ message_type: "image", file_url: `${CONV}/once/1d3c2f2a.jpg`, file_name: null, view_once: true }, jest.fn());
    expect(tree.root.findAllByProps({ testID: "group-chat-photo" })).toHaveLength(0);
    expect(viewerRequests.every((r) => r === null)).toBe(true);
  });
});

describe("#4931 P2-2 the list stays on screen during a refresh", () => {
  let latest: ReturnType<typeof useEventGroupChat> | null = null;
  function Probe(): null {
    latest = useEventGroupChat(null, "brand-1");
    return null;
  }
  const settle = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  it("a later refresh keeps the messages and never shows the spinner (happy)", async () => {
    mockGetBrandGuestChat.mockResolvedValue({ conversation: { id: CONV }, error: null });
    mockListMessages.mockResolvedValueOnce({ messages: [{ id: "m1" }], error: null });
    await act(async () => {
      create(React.createElement(Probe));
    });
    await settle();
    expect(latest?.loading).toBe(false);
    expect(latest?.messages.map((m) => m.id)).toEqual(["m1"]);

    let finish: (value: unknown) => void = () => undefined;
    mockListMessages.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    let pending: Promise<void> = Promise.resolve();
    await act(async () => {
      pending = latest?.refresh() ?? Promise.resolve();
      await Promise.resolve();
    });
    // Mid-refresh: still the list, not the spinner.
    expect(latest?.loading).toBe(false);
    expect(latest?.messages.map((m) => m.id)).toEqual(["m1"]);
    await act(async () => {
      finish({ messages: [{ id: "m1" }, { id: "m2" }], error: null });
      await pending;
    });
    expect(latest?.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("a first load that failed still shows the spinner on Retry (adversarial)", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockGetBrandGuestChat.mockResolvedValue({ conversation: { id: CONV }, error: null });
    mockListMessages.mockResolvedValueOnce({ messages: [], error: "Network down" });
    await act(async () => {
      create(React.createElement(Probe));
    });
    await settle();
    expect(latest?.loading).toBe(false);
    expect(latest?.error).not.toBeNull();

    let finish: (value: unknown) => void = () => undefined;
    mockListMessages.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    let pending: Promise<void> = Promise.resolve();
    await act(async () => {
      pending = latest?.refresh() ?? Promise.resolve();
      await Promise.resolve();
    });
    expect(latest?.loading).toBe(true);
    await act(async () => {
      finish({ messages: [{ id: "m1" }], error: null });
      await pending;
    });
    expect(latest?.loading).toBe(false);
    expect(latest?.error).toBeNull();
  });
});
