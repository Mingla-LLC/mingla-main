/**
 * #4931 Android device test fixes (Galaxy A72, Guest chat):
 *   P1-1  a GIF from GIPHY posts on a phone (React Native cannot build a Blob
 *         from an ArrayBuffer, so the GIF is downloaded once to the app cache).
 *   P2-1  tapping a posted photo opens it full screen; long-press still opens
 *         the message sheet.
 *   P2-2  a refresh after a send, reaction, unsend or realtime change keeps the
 *         list on screen (only the first load shows the spinner).
 *
 * fails-on-revert (true line deletion):
 *   - delete the `if (Platform.OS !== "web") { ... }` block in
 *     giphyGifAsPickedFile → the phone path builds a Blob from an ArrayBuffer
 *     and the RN-style Blob below throws, so the GIF happy case fails.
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

import {
  GuestChatMediaError,
  giphyGifAsPickedFile,
  sendGuestChatMedia,
} from "../../../services/groupChatMediaService";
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

describe("#4931 P1-1 GIF send on a phone", () => {
  it("downloads the GIF once to the cache and uploads it like a picked photo (happy)", async () => {
    (Platform as { OS: string }).OS = "android";
    // React Native's Blob refuses ArrayBuffer parts, as on the A72.
    globalThis.Blob = class {
      constructor() {
        throw new Error("Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not supported");
      }
    } as unknown as typeof Blob;
    mockDownload.mockResolvedValue({ status: 200, uri: "file:///cache/giphy-abc123.gif" });
    mockInfo.mockResolvedValue({ exists: true, size: 1234 });
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(1234),
    } as unknown as Response);
    mockRpc.mockImplementation(async (name: string) =>
      name === "issue_4114_chat_media_quota"
        ? { data: [{ used_bytes: 0, limit_bytes: 50_000_000 }], error: null }
        : { data: { id: "m-gif" }, error: null });
    mockUpload.mockResolvedValue({ error: null });

    const file = await giphyGifAsPickedFile("https://media.giphy.com/media/abc123/giphy.gif", "abc123");
    expect(mockDownload).toHaveBeenCalledWith("https://media.giphy.com/media/abc123/giphy.gif", "file:///cache/giphy-abc123.gif");
    expect(file).toEqual({ uri: "file:///cache/giphy-abc123.gif", name: "giphy-abc123.gif", mimeType: "image/gif", size: 1234 });

    await expect(sendGuestChatMedia({ conversationId: CONV, file })).resolves.toBe("m-gif");
    expect(fetchSpy).toHaveBeenCalledWith("file:///cache/giphy-abc123.gif");
    expect(fetchSpy).not.toHaveBeenCalledWith("https://media.giphy.com/media/abc123/giphy.gif");
    const [uploadPath, , uploadOptions] = mockUpload.mock.calls[0] as [string, unknown, { contentType: string }];
    expect(uploadPath).toMatch(new RegExp(`^${CONV}/[0-9a-f-]{36}\\.gif$`));
    expect(uploadOptions.contentType).toBe("image/gif");
    const send = mockRpc.mock.calls.find(([name]) => name === "issue_4459_send_brand_guest_message");
    expect(send?.[1]).toMatchObject({ p_message_type: "image", p_mime: "image/gif", p_file_size: 1234, p_file_path: uploadPath });
    fetchSpy.mockRestore();
  });

  it("a failed GIPHY download says so and uploads nothing (adversarial)", async () => {
    (Platform as { OS: string }).OS = "ios";
    mockDownload.mockResolvedValue({ status: 404, uri: "file:///cache/giphy-x.gif" });
    await expect(giphyGifAsPickedFile("https://media.giphy.com/media/x/giphy.gif", "x/../y")).rejects.toMatchObject({
      constructor: GuestChatMediaError,
      code: "upload_failed",
    });
    // The id never escapes the cache folder.
    expect(mockDownload).toHaveBeenCalledWith("https://media.giphy.com/media/x/giphy.gif", "file:///cache/giphy-x____y.gif");
    expect(mockInfo).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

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
