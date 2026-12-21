// Enforces I-4969-GIF-BY-REFERENCE (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): the Host never downloads or re-uploads a GIPHY GIF: a GIF goes to the Guest chat send as its GIPHY reference only, and no file in mingla-business/src fetches a GIPHY media url for chat
/**
 * #4969 (items 1 + 10b, Host) — Guest chat GIFs by reference and documents.
 *
 *   * sendGuestChatGif calls issue_4459_send_brand_guest_message with
 *     p_message_type 'gif' and the reference, and uploads nothing;
 *   * a picked PDF uploads under its document type with a .pdf path, sends
 *     'file' with its name, then asks chat-file-verify; a zip is refused before
 *     any upload;
 *   * GroupChatMessageMedia draws pictures through expo-image (not RN Image),
 *     a GIF through GifMessage and a file through FileMessageCard;
 *   * source rule: no giphyGifAsPickedFile and no GIPHY download anywhere.
 *
 * FAILS-ON-REVERT: bring back giphyGifAsPickedFile (or any downloadAsync of a
 * giphy.com url) and S-NO-REUPLOAD fails; drop the chat-file-verify call and
 * F-CHECK fails.
 */
import fs from "fs";
import path from "path";

const mockRpc = jest.fn();
const mockUpload = jest.fn();
const mockInvoke = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    storage: { from: () => ({ upload: (...args: unknown[]) => mockUpload(...args) }) },
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
}));

import {
  GuestChatMediaError,
  guestChatMediaKind,
  sendGuestChatGif,
  sendGuestChatMedia,
} from "../../../services/groupChatMediaService";

const CONV = "11111111-2222-4333-8444-555555555555";
const GIF = {
  provider: "giphy" as const,
  id: "abc123",
  mp4: "https://media2.giphy.com/media/abc123/200w.mp4",
  webp: "https://media2.giphy.com/media/abc123/200w.webp",
  still: "https://media2.giphy.com/media/abc123/200w_s.gif",
  w: 200,
  h: 150,
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe("#4969 Guest chat GIFs go by reference", () => {
  it("sends the GIPHY reference only and uploads nothing (happy)", async () => {
    mockRpc.mockResolvedValue({ data: { id: "m-gif" }, error: null });
    await expect(sendGuestChatGif({ conversationId: CONV, gif: GIF })).resolves.toBe("m-gif");
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("issue_4459_send_brand_guest_message", expect.objectContaining({
      p_conversation_id: CONV,
      p_message_type: "gif",
      p_gif: GIF,
      p_content: "GIF",
    }));
    const args = mockRpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args).not.toHaveProperty("p_file_path");
  });

  it("a refused send says so (adversarial)", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "invalid_input" } });
    await expect(sendGuestChatGif({ conversationId: CONV, gif: GIF })).rejects.toBeInstanceOf(GuestChatMediaError);
  });
});

describe("#4969 Guest chat documents", () => {
  it("F-CHECK a PDF uploads as a .pdf, sends as a file with its name, then asks for the check", async () => {
    mockRpc.mockImplementation(async (name: string) =>
      name === "issue_4114_chat_media_quota"
        ? { data: [{ used_bytes: 0, limit_bytes: 50_000_000 }], error: null }
        : { data: { id: "m-file" }, error: null });
    mockUpload.mockResolvedValue({ error: null });
    mockInvoke.mockResolvedValue({ data: { status: "ok" }, error: null });
    const webFile = new Blob(["%PDF-1.7"]) as unknown as File;
    await expect(sendGuestChatMedia({
      conversationId: CONV,
      file: { uri: "blob:x", name: "Menu.pdf", mimeType: "application/pdf", size: 8, webFile },
    })).resolves.toBe("m-file");
    const [uploadPath, , options] = mockUpload.mock.calls[0] as [string, unknown, { contentType: string }];
    expect(uploadPath).toMatch(new RegExp(`^${CONV}/[0-9a-f-]{36}\\.pdf$`));
    expect(options.contentType).toBe("application/pdf");
    const send = mockRpc.mock.calls.find(([name]) => name === "issue_4459_send_brand_guest_message");
    expect(send?.[1]).toMatchObject({ p_message_type: "file", p_file_name: "Menu.pdf", p_mime: "application/pdf", p_width: null });
    expect(mockInvoke).toHaveBeenCalledWith("chat-file-verify", { body: { messageId: "m-file" } });
  });

  it("an Office file reported as octet-stream is typed by its name; a zip or a program is refused before upload", async () => {
    expect(guestChatMediaKind("application/octet-stream", "Seating.xlsx")).toBe("file");
    expect(guestChatMediaKind("application/zip", "a.zip")).toBeNull();
    expect(guestChatMediaKind(null, "setup.exe")).toBeNull();
    await expect(sendGuestChatMedia({
      conversationId: CONV,
      file: { uri: "file:///a.zip", name: "a.zip", mimeType: "application/zip", size: 10 },
    })).rejects.toMatchObject({ code: "unsupported_type" });
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe("#4969 source rules", () => {
  const SRC = path.resolve(__dirname, "../../..");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(SRC);

  it("S-NO-REUPLOAD nothing re-uploads a GIPHY GIF", () => {
    const offenders = files.filter((file) => {
      const text = fs.readFileSync(file, "utf8");
      return /giphyGifAsPickedFile|GuestChatGifSheet/.test(text);
    });
    expect(offenders).toEqual([]);
    const media = fs.readFileSync(path.join(SRC, "services/groupChatMediaService.ts"), "utf8");
    expect(media).not.toMatch(/downloadAsync|giphy\.com/);
  });

  it("chat pictures draw through expo-image; GIFs and files through the shared pieces", () => {
    const view = fs.readFileSync(path.join(SRC, "components/groupChat/GroupChatMessageMedia.tsx"), "utf8");
    // [TEST-MOD-APPROVED #4969] expo-image now loads on first use through the
    // shared lazy chunk (Host web startup size), under the same Image name.
    expect(view).toMatch(/LazyChatImage as Image/);
    expect(fs.readFileSync(path.join(SRC, "../../packages/offering-rendering/gif/chatMediaChunk.ts"), "utf8")).toMatch(/Image as ChatImage\} from "expo-image"|Image as ChatImage \} from "expo-image"/);
    expect(view).not.toMatch(/import \{[^}]*\bImage\b[^}]*\} from "react-native";/);
    expect(view).toMatch(/<GifMessage /);
    expect(view).toMatch(/<FileMessageCard/);
  });
});
