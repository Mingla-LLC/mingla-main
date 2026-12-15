/**
 * #4894 — Host side of the Guest chat reads the server's numbers and names.
 *
 * T1 a brand post by Mingla staff: the server returns no author id and no
 *    name (is_mingla_team true); the message keeps no author and is flagged,
 *    so the panel reads "As {brand}" only. A teammate's post keeps its name.
 * T2 the settings sheet's rows are exactly the server's member list (staff are
 *    left out on the server; the client filters nothing).
 * T3 the Guest chat list's member count is the server's member_count.
 * T4 the panel uses the "As {brand}" only line for a staff post, and the key
 *    exists in English.
 *
 * FAILS ON REVERT: restore the author_id-only filter in listMessages → T1.
 */
import { describe, expect, jest, test } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";

type Rpc = (name: string, args?: unknown) => Promise<{ data: unknown; error: null }>;
const mockRpc = jest.fn<Rpc>();
const messages = [
  { id: "m-staff", sender_id: null, content: "Doors at 8", created_at: "2026-12-14T10:00:00Z", sender_kind: "brand", marketing_campaign_id: null },
  { id: "m-team", sender_id: null, content: "See you", created_at: "2026-12-14T10:01:00Z", sender_kind: "brand", marketing_campaign_id: null },
];

function query() {
  const builder = {
    select: () => builder,
    eq: () => builder,
    is: () => builder,
    order: () => builder,
    limit: () => builder,
    then: (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
      Promise.resolve(resolve({ data: messages.slice().reverse(), error: null })),
  };
  return builder;
}

jest.mock("../supabase", () => ({
  supabase: { from: () => query(), rpc: (name: string, args?: unknown) => mockRpc(name, args) },
}));

/* eslint-disable import/first */
import { listMessages, listParticipants } from "../groupChatService";
import { listMyBrandGuestChats } from "../brandGuestChatList";
/* eslint-enable import/first */

describe("#4894 Host Guest chat reads", () => {
  test("T1: a staff post has no author and is flagged; a teammate keeps their name", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        { message_id: "m-staff", author_id: null, author_name: null, is_mingla_team: true },
        { message_id: "m-team", author_id: "u-host", author_name: "Hana", is_mingla_team: false },
      ],
      error: null,
    });
    const { messages: out } = await listMessages("conv-1");
    const staff = out.find((m) => m.id === "m-staff");
    const team = out.find((m) => m.id === "m-team");
    expect(staff).toMatchObject({ author_id: null, author_name: null, author_is_mingla_team: true });
    expect(team).toMatchObject({ author_id: "u-host", author_name: "Hana", author_is_mingla_team: false });
  });

  test("T2: the sheet rows are the server's member list, unfiltered", async () => {
    const members = [
      { userId: "u-owner", displayName: "Becky", isTeam: true, shownAsGoing: false, joinedAt: "2026-12-01T00:00:00Z" },
      { userId: "u-g1", displayName: "Guest", isTeam: false, shownAsGoing: true, joinedAt: "2026-12-02T00:00:00Z" },
    ];
    mockRpc.mockResolvedValueOnce({ data: { total: 2, isTeam: true, members }, error: null });
    const { participants } = await listParticipants("conv-1");
    expect(mockRpc).toHaveBeenLastCalledWith("issue_4459_list_brand_guest_members", { p_conversation_id: "conv-1" });
    expect(participants.map((p) => p.user_id)).toEqual(["u-owner", "u-g1"]);
  });

  test("T3: the Guest chat list count is the server's member_count", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ conversation_id: "c1", brand_id: "b1", brand_name: "Becky", brand_logo_url: null, is_broadcast_only: false, member_count: 5, last_message_at: null }],
      error: null,
    });
    const rows = await listMyBrandGuestChats();
    expect(rows[0]?.member_count).toBe(5);
  });

  test("T4: the panel shows 'As {brand}' only for a staff post", () => {
    const src = path.join(__dirname, "../..");
    const panel = fs.readFileSync(path.join(src, "components/groupChat/GroupChatPanel.tsx"), "utf8");
    expect(panel).toMatch(/author_is_mingla_team === true\s*\?\s*t\("messages\.sender_as_brand_only", \{ brand: brandName \}\)/);
    const en = JSON.parse(fs.readFileSync(path.join(src, "i18n/locales/en/brandMessages.json"), "utf8")) as { messages: Record<string, string> };
    expect(en.messages.sender_as_brand_only).toBe("As {{brand}}");
  });
});
