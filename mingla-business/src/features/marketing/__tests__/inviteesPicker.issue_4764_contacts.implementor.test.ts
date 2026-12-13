/**
 * #4764 C6 — the Blast audience picker's "Invited to {event}" row: built from
 * the server list, keyed `invitees:<eventId>`, on the combined lane, and never
 * a saved buyers audience.
 */
const mockRpc = jest.fn();
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));

import { inviteeAudienceOptions } from "../inviteesAudience";
import { needsCombinedLane, sourceKeyForOption } from "../blastSendModel";
import { listEventInviteeAudiences } from "../../../services/marketing/eventInviteeAudienceService";

const E1 = "11111111-1111-4111-8111-111111111111";
const E2 = "22222222-2222-4222-8222-222222222222";
const ACTOR = "33333333-3333-4333-8333-333333333333";
const BRAND = "44444444-4444-4444-8444-444444444444";

describe("Invited to {event} picker rows (#4764 C6)", () => {
  it("one row per event with invitees, most people first, empty events left out", () => {
    const rows = inviteeAudienceOptions([
      { eventId: E1, title: "Lantern Room Supper", inviteeCount: 3 },
      { eventId: E2, title: null, inviteeCount: 12 },
      { eventId: "55555555-5555-4555-8555-555555555555", title: "Empty", inviteeCount: 0 },
    ]);
    expect(rows.map((r) => [r.key, r.name, r.count_label])).toEqual([
      [`invitees:${E2}`, "Invited to this event", "12 people · This event only"],
      [`invitees:${E1}`, "Invited to Lantern Room Supper", "3 people · This event only"],
    ]);
    expect(rows.every((r) => r.kind === "event_invitees" && r.existing_audience_id === null)).toBe(true);
  });

  it("the picked row's source key is invitees:<eventId> and rides the combined lane", () => {
    const [row] = inviteeAudienceOptions([{ eventId: E1, title: "Supper", inviteeCount: 1 }]);
    expect(row.count_label).toBe("1 person · This event only");
    const key = sourceKeyForOption(row);
    expect(key).toBe(`invitees:${E1}`);
    expect(needsCombinedLane([key], ["sms"])).toBe(true);
  });

  it("reads the server list and fails loudly on a bad shape", async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ eventId: E1, title: "Supper", inviteeCount: 4 }], error: null });
    await expect(listEventInviteeAudiences({ actor_id: ACTOR, brand_id: BRAND })).resolves.toEqual([
      { eventId: E1, title: "Supper", inviteeCount: 4 },
    ]);
    expect(mockRpc).toHaveBeenCalledWith("biz_marketing_event_invitee_audiences_v1", { p_actor_id: ACTOR, p_brand_id: BRAND });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(listEventInviteeAudiences({ actor_id: ACTOR, brand_id: BRAND })).rejects.toThrow("EVENT_INVITEE_AUDIENCES_INVALID_RESPONSE");
  });
});
