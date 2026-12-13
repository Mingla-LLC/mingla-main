/** #4764 — invite send service: request shapes and typed refusals (fake data only). */
const invoke = jest.fn();
const rpc = jest.fn();
jest.mock("../supabase", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  executeInvitePeople,
  fetchInviteTextAllowance,
  InviteSendError,
  previewInvitePeople,
  removeInvite,
} from "../offeringInviteSendService";

beforeEach(() => {
  invoke.mockReset();
  rpc.mockReset();
});

describe("#4764 offeringInviteSendService", () => {
  it("previews with the invite_preview contract (deduped ids)", async () => {
    invoke.mockResolvedValue({ data: { ok: true, previewId: "pv1" }, error: null });
    await previewInvitePeople({ eventId: "e", brandPersonIds: ["a", "a", "b"], channels: ["sms", "email"] });
    expect(invoke).toHaveBeenCalledWith("guest-roster-actions", {
      body: { operation: "invite_preview", eventId: "e", brandPersonIds: ["a", "b"], channels: ["sms", "email"] },
    });
  });
  it("refuses more than 500 people before calling the server", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `p${i}`);
    await expect(previewInvitePeople({ eventId: "e", brandPersonIds: ids, channels: ["email"] })).rejects.toMatchObject({ code: "invite_people_invalid" });
    expect(invoke).not.toHaveBeenCalled();
  });
  it("execute over the cap throws invite_text_monthly_limit_exceeded with cap and used (409 body)", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: { context: { json: async () => ({ ok: false, code: "invite_text_monthly_limit_exceeded", cap: 250, used: 250 }) } },
    });
    const e = await executeInvitePeople({ previewId: "pv1", clientRequestId: "r1" }).catch((x) => x);
    expect(e).toBeInstanceOf(InviteSendError);
    expect(e).toMatchObject({ code: "invite_text_monthly_limit_exceeded", cap: 250, used: 250 });
  });
  it("an ok:false body keeps its code", async () => {
    invoke.mockResolvedValue({ data: { ok: false, code: "status_changed" }, error: null });
    await expect(removeInvite({ eventId: "e", rosterKey: "k", clientRequestId: "r" })).rejects.toMatchObject({ code: "status_changed" });
  });
  it("reads the allowance", async () => {
    rpc.mockResolvedValue({ data: { cap: 250, used: 190, remaining: 60, resetsAt: "2027-01-01T00:00:00Z", limitSource: "default" }, error: null });
    await expect(fetchInviteTextAllowance("b")).resolves.toEqual({ cap: 250, used: 190, remaining: 60, resetsAt: "2027-01-01T00:00:00Z", limitSource: "default" });
    expect(rpc).toHaveBeenCalledWith("biz_offering_invite_text_allowance_v1", { p_brand_id: "b" });
  });
});
