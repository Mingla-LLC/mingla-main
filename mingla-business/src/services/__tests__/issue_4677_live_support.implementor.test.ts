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

jest.mock("../supabase", () => ({
  supabase: {
    rpc: jest.fn(),
    functions: { invoke: (...args: unknown[]) => invokeMock(...args) },
    from: jest.fn(),
  },
}));

import { claimSupportTicket } from "../supportStaffService";
import { staffClaimLabel, staffOpenPlan, takeOverTitle } from "../../components/support/staffInboxClaim";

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

  test("a 409 is 'held' with the holder's name", async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: { status: 409, message: "non-2xx", context: { json: async () => ({ error: "claimed_by_other", holder_name: "Kunle Adeyemi" }) } },
    });
    const res = await claimSupportTicket("t-1");
    expect(res).toEqual({ ok: false, code: "held", holderName: "Kunle Adeyemi", message: "Kunle Adeyemi has this." });
  });

  test("an unreadable or email-like holder is 'Someone else'", async () => {
    invokeMock.mockResolvedValue({ data: null, error: { status: 409, context: { json: async () => ({ holder_name: "k@x.com" }) } } });
    expect((await claimSupportTicket("t-1")).holderName).toBe("Someone else");
    invokeMock.mockResolvedValue({ data: null, error: { status: 409, context: { json: async () => { throw new Error("bad"); } } } });
    expect((await claimSupportTicket("t-1")).holderName).toBe("Someone else");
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
