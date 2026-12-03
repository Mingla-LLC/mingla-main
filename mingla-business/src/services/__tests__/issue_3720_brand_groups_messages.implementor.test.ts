/* eslint-disable import/first */
/** #3720 Completion Wave 2 — Host Messages contract. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

type RpcResult = Promise<{ data: unknown; error: { message?: string } | null }>;
const rpcMock = jest.fn<(...args: unknown[]) => RpcResult>();

jest.mock("../supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => rpcMock(...args) },
}));

import {
  listBrandGroups,
  listBrandGroupMessages,
  markBrandGroupRead,
  sendBrandGroupMessage,
  setBrandGroupWatch,
} from "../brandGroupsService";
import { listBrandGroupMembers, listBrandGroupMentionCandidates } from "../brandGroupRosterService";

const ROOT = path.resolve(__dirname, "../../..");
const read = (relative: string): string => fs.readFileSync(path.join(ROOT, relative), "utf8");

describe("#3720 official Brand groups Host contract", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  test("list RPCs normalize Postgres counts and present messages oldest first", async () => {
    rpcMock
      .mockResolvedValueOnce({ data: [{ conversation_id: "g1", unread_count: "2", member_count: "4" }], error: null })
      .mockResolvedValueOnce({ data: [{ id: "new" }, { id: "old" }], error: null });
    const groups = await listBrandGroups();
    const messages = await listBrandGroupMessages("g1");
    expect(groups.groups[0]).toMatchObject({ unread_count: 2, member_count: 4 });
    expect(messages.messages.map((message) => message.id)).toEqual(["old", "new"]);
  });

  test("read, watch and send use the guarded Wave 2 RPCs", async () => {
    rpcMock
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: "m1", error: null });
    await markBrandGroupRead("g1");
    await expect(setBrandGroupWatch("g1", true)).resolves.toBe(true);
    await expect(sendBrandGroupMessage({
      conversationId: "g1",
      content: "Reply",
      replyToId: "m0",
      relatedMessageIds: ["m0", "m2"],
      mentionedUserIds: ["u2"],
      actorMode: "support",
    })).resolves.toBe("m1");
    expect(rpcMock).toHaveBeenNthCalledWith(1, "issue_3720_mark_brand_group_read", { p_conversation_id: "g1" });
    expect(rpcMock).toHaveBeenNthCalledWith(2, "issue_3720_set_brand_group_watch", { p_conversation_id: "g1", p_enabled: true });
    expect(rpcMock).toHaveBeenNthCalledWith(3, "issue_3720_send_brand_group_message", expect.objectContaining({
      p_conversation_id: "g1",
      p_reply_to_id: "m0",
      p_related_message_ids: ["m0", "m2"],
      p_mentioned_user_ids: ["u2"],
      p_actor_mode: "support",
    }));
  });

  test("mention candidates use the access-checked Brand group RPC", async () => {
    rpcMock.mockResolvedValueOnce({
      data: [{ user_id: "u2", display_name: "Amina Bello", username: "amina" }],
      error: null,
    });
    await expect(listBrandGroupMentionCandidates("g1", "ami")).resolves.toEqual({
      candidates: [{ user_id: "u2", display_name: "Amina Bello", username: "amina" }],
      error: null,
    });
    expect(rpcMock).toHaveBeenCalledWith("issue_3988_list_brand_group_mention_candidates", {
      p_conversation_id: "g1",
      p_query: "ami",
      p_limit: 4,
    });
  });

  test("roster names, account emails and roles use the access-gated #4173 RPC", async () => {
    rpcMock.mockResolvedValueOnce({
      data: [{ user_id: "u2", display_name: "Amina Bello", email: "amina@example.com", role: "brand_admin" }],
      error: null,
    });
    await expect(listBrandGroupMembers("g1")).resolves.toEqual({
      members: [{ user_id: "u2", display_name: "Amina Bello", email: "amina@example.com", role: "brand_admin" }],
      error: null,
    });
    expect(rpcMock).toHaveBeenCalledWith("issue_4173_list_brand_group_members", {
      p_conversation_id: "g1",
    });
  });

  test("top bar opens Messages and the index separates own and Support groups", () => {
    const topBar = read("src/components/ui/TopBar.tsx");
    // #4304 — /messages loads its inbox screen lazily (bundle-baseline-movement).
    const index = read("src/components/messages/BrandGroupInboxScreen.tsx");
    // #4304 — the inbox list (rows, filters, sections) moved into a shared
    // component used full-screen on phones and as the desktop list pane.
    const inbox = read("src/components/messages/BrandGroupInboxList.tsx");
    expect(topBar).toContain('icon="chat"');
    expect(topBar).toContain('router.push("/messages"');
    expect(topBar).not.toContain('icon="search"');
    expect(index).toContain("<BrandGroupInboxList");
    // [TEST-MOD-APPROVED #4420] the section titles moved into the Messages locale
    // file (one row per brand): same two sections, own and supported.
    const words = read("src/i18n/locales/en/brandMessages.json");
    expect(inbox).toContain('t("messages.section_mine")');
    expect(inbox).toContain('t("messages.section_support")');
    expect(words).toContain('"section_mine": "Your brands"');
    expect(words).toContain('"section_support": "Brands you support"');
    // #4734 SC-18 / SC-19: the staff "Support inbox" row left Messages; Mingla Support (hosts' one way in) took its place.
    expect(index).not.toContain("Support inbox");
    expect(index).toContain("<MinglaSupportGroup />");
  });

  test("thread exposes quote, related-message, dual-role and private signal actions", () => {
    const thread = read("app/messages/[conversationId].tsx");
    // #4304 — the per-message actions moved from always-visible links into
    // the message menu; its action list is built by the thread model.
    const model = read("src/utils/brandGroupThreadModel.ts");
    const row = read("src/components/messages/BrandGroupMessageRow.tsx");
    expect(thread).toContain("Replying as");
    expect(thread).toContain("Brand team");
    expect(thread).toContain("Mingla Support");
    expect(model).toContain("Create product signal");
    expect(thread).toContain("buildBrandGroupMessageMenu(");
    expect(thread).toContain("related message");
    expect(row).toContain("message.reply_content");
  });
});
