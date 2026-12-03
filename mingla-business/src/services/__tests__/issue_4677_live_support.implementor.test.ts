/* eslint-disable import/first */
/**
 * #4677 live support (Seth's walkthrough additions 2 and 5), Host app side.
 *
 *   H-1  the staff inbox never takes a chat someone else has by opening it:
 *        mine opens, nobody's is claimed then opened, someone else's opens
 *        to read; the button says Claim or Take over (none when mine)
 *   H-2  claimSupportTicket sends takeOver only when asked; the server's
 *        409 claimed_by_other comes back as code 'held' with the holder's
 *        name (never an email), never a throw
 *   H-3  the inbox asks "Kunle has this. Take over?" before a takeover
 *   H-4  the host's online line adds "Usually replies within a few minutes";
 *        the away line is unchanged
 *
 * Fails-on-revert: restoring the old claim-on-open (claim whenever the chat
 * is not mine) fails H-3's source check; dropping the 409 branch fails H-2.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, jest, test, beforeEach } from "@jest/globals";

const invokeMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const refreshMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const rpcMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.mock("../supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    functions: { invoke: (...args: unknown[]) => invokeMock(...args) },
    auth: { refreshSession: (...args: unknown[]) => refreshMock(...args) },
    from: jest.fn(),
  },
}));

import { FunctionsHttpError, FunctionsRelayError } from "@supabase/supabase-js";

import { claimSupportTicket, listSupportHolderNames } from "../supportStaffService";
import { SupportSendError, sendSupportMessage } from "../supportService";
import {
  heldByWords,
  staffClaimLabel,
  staffOpenPlan,
  staffQueueOrder,
  staffThreadReadOnly,
  takeOverTitle,
} from "../../components/support/staffInboxClaim";

const SRC = path.join(__dirname, "..", "..");

describe("#4677 H-1: opening a chat never takes it from someone", () => {
  test("open plan", () => {
    expect(staffOpenPlan({ assigned_staff_id: "me" }, "me")).toBe("open");
    expect(staffOpenPlan({ assigned_staff_id: null }, "me")).toBe("claim_then_open");
    expect(staffOpenPlan({ assigned_staff_id: "kunle" }, "me")).toBe("read_only");
    expect(staffOpenPlan({ assigned_staff_id: "kunle" }, null)).toBe("read_only");
  });
  test("claim button label", () => {
    expect(staffClaimLabel({ assigned_staff_id: null }, "me")).toBe("Claim");
    expect(staffClaimLabel({ assigned_staff_id: "kunle" }, "me")).toBe("Take over");
    expect(staffClaimLabel({ assigned_staff_id: "me" }, "me")).toBeNull();
  });
});

describe("#4677 H-2: claim and takeover through support-claim", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  test("a plain claim sends only the ticket id; a takeover says so", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true }, error: null });
    await claimSupportTicket("t-1");
    expect(invokeMock).toHaveBeenLastCalledWith("support-claim", { body: { ticketId: "t-1" } });
    await claimSupportTicket("t-1", { takeOver: true });
    expect(invokeMock).toHaveBeenLastCalledWith("support-claim", { body: { ticketId: "t-1", takeOver: true } });
  });

  // [TEST-MOD #4677] retest P2-1: the mocks now mirror the real client. supabase-js
  // returns a FunctionsHttpError whose `context` is the Response (status + json());
  // the error itself has no `status`. The old mock set `error.status`, which the
  // real client never does, so the 409 branch was never reached in the app.
  const httpError = (status: number, body: unknown) =>
    new FunctionsHttpError({ status, json: async () => body } as unknown as Response);

  test("a 409 is 'held' with the holder's name", async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: httpError(409, { error: "claimed_by_other", holder_name: "Kunle Adeyemi" }),
    });
    const res = await claimSupportTicket("t-1");
    expect(res).toEqual({ ok: false, code: "held", holderName: "Kunle Adeyemi", message: "Kunle Adeyemi has this." });
  });

  test("an unreadable or email-like holder is 'Someone else'", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { holder_name: "k@x.com" }) });
    expect((await claimSupportTicket("t-1")).holderName).toBe("Someone else");
    invokeMock.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError({ status: 409, json: async () => { throw new Error("bad"); } } as unknown as Response),
    });
    expect((await claimSupportTicket("t-1")).holderName).toBe("Someone else");
  });

  test("the real FunctionsHttpError has no status of its own: the status is read from its Response", async () => {
    const err = httpError(409, { error: "claimed_by_other", holder_name: "Seth Demo" });
    expect((err as unknown as { status?: unknown }).status).toBeUndefined();
    expect(err.message).toBe("Edge Function returned a non-2xx status code");
    invokeMock.mockResolvedValue({ data: null, error: err });
    expect((await claimSupportTicket("t-1")).code).toBe("held");
  });

  test("403 is plain words; any other failure carries no raw server text", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(403, { error: "Forbidden" }) });
    expect(await claimSupportTicket("t-1")).toEqual({ ok: false, code: "forbidden", message: "Only Mingla Support can do that." });
    invokeMock.mockResolvedValue({ data: null, error: httpError(500, { error: "boom" }) });
    const res = await claimSupportTicket("t-1");
    expect(res.code).toBe("error");
    expect(res.message).toBeUndefined();
    expect(res.cause).toBe("boom");
    invokeMock.mockResolvedValue({ data: null, error: new FunctionsRelayError({}) });
    const relay = await claimSupportTicket("t-1");
    expect(relay.code).toBe("error");
    expect(relay.message).toBeUndefined();
  });

  test("the inbox words an 'error' through the #4677 wording owner, never res.message", () => {
    const screen = fs.readFileSync(path.join(SRC, "components/support/SupportInboxScreen.tsx"), "utf8");
    expect(screen).toContain("describeUserFacingError(res.cause");
    expect(screen).not.toMatch(/showToast\(res\.message \?\? "That action/);
  });
});

describe("#4677 H-3: the inbox asks before a takeover", () => {
  const screen = fs.readFileSync(path.join(SRC, "components/support/SupportInboxScreen.tsx"), "utf8");
  test("open uses the plan, never a bare claim of someone else's chat", () => {
    expect(screen).toContain("const plan = staffOpenPlan(ticket, myUserId);");
    expect(screen).toContain('if (plan === "claim_then_open") {');
    expect(screen).not.toMatch(/const mine = ticket\.assigned_staff_id === myUserId;\s*if \(!mine\) \{\s*setActionBusyId/);
  });
  test("a held answer opens the dialog; only its confirm takes over", () => {
    expect(screen).toMatch(/if \(!res\.ok && res\.code === "held"\) \{\s*setTakeOver\(/);
    expect(screen).toContain("claimSupportTicket(takeOver.ticketId, { takeOver: true })");
    expect(screen.match(/takeOver: true/g)).toHaveLength(1);
    expect(screen).toContain("title={takeOverTitle(takeOver?.holderName)}");
    expect(takeOverTitle("Kunle Adeyemi")).toBe("Kunle has this. Take over?");
    expect(takeOverTitle(undefined)).toBe("Someone else has this. Take over?");
  });
});

describe("#4677 H-4: the host sees how quickly Support replies", () => {
  test("copy and banner", () => {
    const copy = JSON.parse(fs.readFileSync(path.join(SRC, "i18n/locales/en/hostSupport.json"), "utf8")) as { panel: Record<string, string> };
    expect(copy.panel.online).toBe("Support is online");
    expect(copy.panel.online_reply_time).toBe("Usually replies within a few minutes");
    expect(copy.panel.away).toBe("Support is away. We'll reply when we're back.");
    const panel = fs.readFileSync(path.join(SRC, "components/support/SupportTabPanel.tsx"), "utf8");
    expect(panel).toContain('`${supportCopy("panel.online")} · ${supportCopy("panel.online_reply_time")}`');
    expect(panel).toMatch(/: supportCopy\("panel\.away"\);/);
  });
});

describe("#4677 retest P3: the Host app staff inbox matches Admin", () => {
  const t = (id: string, assigned: string | null, at: string, status = "open") => ({
    id, assigned_staff_id: assigned, status, last_message_at: at,
  });
  test("P3-4 order: unclaimed, then yours, then everyone else's; newest first inside each", () => {
    const order = staffQueueOrder(
      [
        t("other-new", "seth", "2026-12-01T10:00:00Z"),
        t("mine-old", "me", "2026-12-01T07:00:00Z"),
        t("unclaimed-old", null, "2026-12-01T06:00:00Z"),
        t("closed-unassigned", null, "2026-12-01T11:00:00Z", "closed"),
        t("mine-new", "me", "2026-12-01T09:00:00Z"),
        t("unclaimed-new", null, "2026-12-01T08:00:00Z"),
      ],
      "me",
    ).map((x) => x.id);
    expect(order).toEqual(["unclaimed-new", "unclaimed-old", "mine-new", "mine-old", "closed-unassigned", "other-new"]);
  });
  test("P3-2 the holder is named by first name, never an email", () => {
    expect(heldByWords("Seth Demo")).toBe("Seth has this");
    expect(heldByWords(undefined)).toBe("Someone else has this");
    expect(heldByWords("x@y.com")).toBe("Someone else has this");
    const screen = fs.readFileSync(path.join(SRC, "components/support/SupportInboxScreen.tsx"), "utf8");
    expect(screen).toContain("heldByWords(holderNames[ticket.assigned_staff_id])");
    expect(screen).not.toMatch(/\? "Claimed"/);
  });
  test("P3-2 holder names come from the staff-only RPC; a failed read names nobody", async () => {
    rpcMock.mockResolvedValue({ data: [{ user_id: "s", name: "Seth Demo" }, { user_id: "e", name: "e@x.com" }], error: null });
    expect(await listSupportHolderNames(["s", "e", "s"])).toEqual({ s: "Seth Demo" });
    expect(rpcMock).toHaveBeenLastCalledWith("issue_4677_support_holder_names", { p_users: ["s", "e"] });
    rpcMock.mockResolvedValue({ data: null, error: { message: "denied" } });
    expect(await listSupportHolderNames(["s"])).toEqual({});
  });
  test("P3-3 someone else's chat is read-only in the staff thread until Take over", () => {
    expect(staffThreadReadOnly("seth", "me")).toBe(true);
    expect(staffThreadReadOnly("me", "me")).toBe(false);
    expect(staffThreadReadOnly(null, "me")).toBe(false);
    const core = fs.readFileSync(path.join(SRC, "components/support/SupportThreadCore.tsx"), "utf8");
    expect(core).toContain("const readOnlyForStaff = staffMode && staffThreadReadOnly(data?.holderId ?? null, currentUserId);");
    // The read-only branch sits before the composer (no Reply / Internal note switch in it).
    const readOnlyAt = core.indexOf(") : readOnlyForStaff ? (");
    const composerAt = core.indexOf("<HostChatComposer");
    expect(readOnlyAt).toBeGreaterThan(0);
    expect(readOnlyAt).toBeLessThan(composerAt);
    expect(core).toContain("claimSupportTicket(ticket.id, { takeOver: true })");
  });
});

describe("#4677 retest P4: a first send with an expired session", () => {
  const unauthorized = () => new FunctionsHttpError({ status: 401, json: async () => ({ error: "Unauthorized" }) } as unknown as Response);
  beforeEach(() => {
    invokeMock.mockReset();
    refreshMock.mockReset();
  });
  test("a 401 refreshes the session once and sends again", async () => {
    invokeMock
      .mockResolvedValueOnce({ data: null, error: unauthorized() })
      .mockResolvedValueOnce({ data: { message_id: "m-1", status: "open" }, error: null });
    refreshMock.mockResolvedValue({ data: {}, error: null });
    const res = await sendSupportMessage("t-1", "Hello");
    expect(res.messageId).toBe("m-1");
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
  test("still 401 after the refresh: signed out, never a raw code", async () => {
    invokeMock.mockResolvedValue({ data: null, error: unauthorized() });
    refreshMock.mockResolvedValue({ data: {}, error: null });
    await expect(sendSupportMessage("t-1", "Hello")).rejects.toEqual(new SupportSendError("failed", "not_authenticated"));
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
  test("a failed refresh does not send twice", async () => {
    invokeMock.mockResolvedValue({ data: null, error: unauthorized() });
    refreshMock.mockResolvedValue({ data: null, error: { message: "refresh_token_not_found" } });
    await expect(sendSupportMessage("t-1", "Hello")).rejects.toBeInstanceOf(SupportSendError);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
