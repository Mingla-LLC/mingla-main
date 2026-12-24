/**
 * #4931 wave 2 — Host Guest chat parity (D8), media (D7), reactions as the
 * brand (G2), and guest-list check-in with Undo (G1 / D6).
 * Each area: one happy case and one distinct adversarial case.
 */
import fs from "node:fs";
import path from "node:path";

const mockRpc = jest.fn();
const mockUpload = jest.fn();
const mockFrom = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    storage: { from: () => ({ upload: (...args: unknown[]) => mockUpload(...args) }) },
    from: (...args: unknown[]) => mockFrom(...args),
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-team" } } } }) },
    functions: { invoke: () => Promise.resolve({}) },
  },
}));

import {
  GuestChatMediaError,
  guestChatMediaKind,
  guestChatMediaPath,
  sendGuestChatMedia,
} from "../../../services/groupChatMediaService";
import { activeMentionQuery, insertMention, mentionsStillInText } from "../guestChatComposerModel";
import { checkInRosterRow, rosterCheckInRefusalCopy, undoRosterCheckIn } from "../../../services/guestRosterService";
import { listGuestChatReactions, postPlannerMessage, toggleBrandGuestReaction } from "../../../services/groupChatService";

const CONV = "11111111-2222-4333-8444-555555555555";
const read = (rel: string): string => fs.readFileSync(path.join(__dirname, rel), "utf8");

beforeEach(() => {
  mockRpc.mockReset();
  mockUpload.mockReset();
  mockFrom.mockReset();
});

describe("#4931 D7 Host media send", () => {
  it("uploads a photo to <conversation>/<uuid>.jpg and sends it through the RPC (happy)", async () => {
    mockRpc.mockImplementation(async (name: string) =>
      name === "issue_4114_chat_media_quota"
        ? { data: [{ used_bytes: 0, limit_bytes: 209715200 }], error: null }
        : { data: { id: "m-1" }, error: null });
    mockUpload.mockResolvedValue({ error: null });
    global.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })) as unknown as typeof fetch;
    const id = await sendGuestChatMedia({ conversationId: CONV, file: { uri: "file:///a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 8 }, replyToId: "r-1" });
    expect(id).toBe("m-1");
    const uploadedPath = mockUpload.mock.calls[0][0] as string;
    expect(uploadedPath).toMatch(new RegExp(`^${CONV}/[0-9a-f-]{36}\\.jpg$`));
    expect(uploadedPath).not.toContain("/once/");
    const send = mockRpc.mock.calls.find((c) => c[0] === "issue_4459_send_brand_guest_message");
    expect(send?.[1]).toMatchObject({ p_conversation_id: CONV, p_message_type: "image", p_file_path: uploadedPath, p_mime: "image/jpeg", p_reply_to_id: "r-1" });
    expect(send?.[1]).not.toHaveProperty("p_view_once");
    expect(guestChatMediaKind("image/gif")).toBe("image");
    expect(guestChatMediaKind("video/quicktime")).toBe("video");
  });
  // [TEST-MOD-APPROVED #4969] D7: documents are allowed now; a zip (off the list) is the refused type.
  it("refuses a zip and a file over 25 MB before any upload, and names today's limit (adversarial)", async () => {
    await expect(sendGuestChatMedia({ conversationId: CONV, file: { uri: "x", name: "a.zip", mimeType: "application/zip", size: 10 } })).rejects.toMatchObject({ code: "unsupported_type" });
    await expect(sendGuestChatMedia({ conversationId: CONV, file: { uri: "x", name: "a.mp4", mimeType: "video/mp4", size: 30_000_000 } })).rejects.toMatchObject({ code: "too_large" });
    expect(mockUpload).not.toHaveBeenCalled();
    expect(() => guestChatMediaPath(CONV, "id", "application/zip")).toThrow(GuestChatMediaError);
    mockRpc.mockResolvedValue({ data: [{ used_bytes: 209715000, limit_bytes: 209715200 }], error: null });
    await expect(sendGuestChatMedia({ conversationId: CONV, file: { uri: "x", name: "a.jpg", mimeType: "image/jpeg", size: 1000 } })).rejects.toMatchObject({ code: "daily_limit" });
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe("#4931 D8 reply, mentions and reactions as the brand", () => {
  it("sends the reply id and only mentions still in the text (happy)", async () => {
    mockRpc.mockResolvedValue({ data: { id: "m-2" }, error: null });
    const draft = insertMention("Welcome @Ad", "Ada Obi");
    expect(draft).toBe("Welcome @Ada Obi ");
    expect(activeMentionQuery("Hi @Ad")).toBe("Ad");
    await postPlannerMessage(CONV, draft, { replyToId: "r-9", mentions: mentionsStillInText([{ userId: "g1", name: "Ada Obi" }, { userId: "g2", name: "Ben" }], draft) });
    expect(mockRpc).toHaveBeenCalledWith("issue_4459_send_brand_guest_message", expect.objectContaining({
      p_reply_to_id: "r-9", p_mentions: [{ userId: "g1", name: "Ada Obi" }],
    }));
  });
  it("reacts through the brand RPC, never a person's reaction row, and merges brand pills (adversarial)", async () => {
    mockRpc.mockResolvedValue({ data: { reacted: true }, error: null });
    await expect(toggleBrandGuestReaction("m-1", "❤️")).resolves.toEqual({ reacted: true, error: null });
    expect(mockRpc).toHaveBeenCalledWith("issue_4931_toggle_brand_guest_reaction", { p_message_id: "m-1", p_emoji: "❤️" });
    const rows: Record<string, Array<{ message_id: string; emoji: string }>> = {
      direct_message_reactions: [{ message_id: "m-1", emoji: "❤️" }],
      brand_guest_brand_reactions: [{ message_id: "m-1", emoji: "❤️" }],
    };
    mockFrom.mockImplementation((table: string) => ({ select: () => ({ in: async () => ({ data: rows[table], error: null }) }) }));
    const pills = await listGuestChatReactions(["m-1"]);
    expect(pills.get("m-1")).toEqual([{ emoji: "❤️", count: 2, brand: true }]);
    expect(activeMentionQuery("email@example.com")).toBeNull();
    const panel = read("../GroupChatPanel.tsx");
    expect(panel).not.toMatch(/from\(["']direct_message_reactions["']\)\.insert/);
    expect(panel).not.toMatch(/Message privately/);
  });
  it("the Host only listens for typing; it never broadcasts (adversarial)", () => {
    const hook = read("../../../hooks/useGuestChatTyping.ts");
    const panel = read("../GroupChatPanel.tsx");
    // #4943 B14: only the private typing topic, never a public one.
    expect(hook).toContain("rt.joinConversationLive(conversationId, {");
    expect(hook).not.toContain("presence:");
    expect(hook).not.toMatch(/\.send\(/);
    expect(panel).not.toMatch(/broadcastTyping|typing_start/);
    expect(panel).toContain("useGuestChatTyping(conversationId, !broadcastOnly, currentUserId)");
  });
});

describe("#4931 G1 / D6 guest-list check-in", () => {
  it("checks a row in and undoes it (happy)", async () => {
    mockRpc.mockResolvedValueOnce({ data: { result: "success", checkInId: "c-1", admitted: 2 }, error: null });
    await expect(checkInRosterRow("e-1", "order:abc")).resolves.toEqual({ result: "success", checkInId: "c-1", admitted: 2 });
    expect(mockRpc).toHaveBeenCalledWith("issue_4931_roster_check_in", { p_event_id: "e-1", p_roster_key: "order:abc" });
    mockRpc.mockResolvedValueOnce({ data: { result: "undone" }, error: null });
    await undoRosterCheckIn("c-1");
    expect(mockRpc).toHaveBeenLastCalledWith("issue_4931_undo_roster_check_in", { p_check_in_id: "c-1" });
  });
  it("a refused or unknown answer never reads as checked in (adversarial)", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "scanner_not_authorized" } });
    await expect(checkInRosterRow("e-1", "order:abc")).rejects.toThrow("scanner_not_authorized");
    mockRpc.mockResolvedValueOnce({ data: { result: "maybe" }, error: null });
    await expect(checkInRosterRow("e-1", "order:abc")).rejects.toThrow("check_in_failed");
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "undo_expired" } });
    await expect(undoRosterCheckIn("c-1")).rejects.toThrow("undo_expired");
    expect(rosterCheckInRefusalCopy("scan_needed")).toMatch(/Scan it/);
    const roster = read("../../guests/GuestRosterExperience.tsx");
    expect(roster).toContain('message: "Couldn\'t check in. Try again."');
    expect(roster).toContain("autoDismissMs: 5000");
    expect(roster).not.toContain("[TRANSITIONAL] #4931 wave 2");
  });
});
