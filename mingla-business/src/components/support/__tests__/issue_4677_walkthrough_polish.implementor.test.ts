// MINGLA-INVARIANT: I-4677-POLISH-HOST-STAFF-THREAD | issue #4677 | in the Host app's staff inbox thread the host's own messages carry the host's name ("The host" when unknown), never "You", and the inbox breaks same-instant ties on id like Admin does (P-6, P-8 here).
/**
 * #4677 walkthrough polish, Host app staff inbox side:
 *   P-6  the host's own messages are labelled with the host's name, not "You"
 *   P-8  requests with the same instant sort by id (largest first), as Admin
 *
 * FAILS-ON-REVERT: putting "You" back as the staff fallback fails P-6; dropping
 * the id tiebreak fails P-8.
 */
import fs from "fs";
import path from "path";

import { supportMessageSenderLabel } from "../supportRequestModel";
import { compareByNewestThenId, staffQueueOrder } from "../staffInboxClaim";

const base = {
  senderName: null,
  senderRole: null,
  senderId: "host-1",
  requesterId: "host-1",
  shared: false,
  hostNames: { "host-1": "Bisi Martins" } as Record<string, string>,
  staffMode: true,
  agentLabel: "Mingla Support",
};

describe("P-6 the host's own messages are not labelled You", () => {
  it("uses the host's name in the staff view", () => {
    expect(supportMessageSenderLabel(base)).toBe("Bisi Martins");
  });
  it("says The host when the name is not known", () => {
    expect(supportMessageSenderLabel({ ...base, hostNames: {} })).toBe("The host");
    expect(supportMessageSenderLabel({ ...base, hostNames: { "host-1": "  " } })).toBe("The host");
  });
  it("a teammate with no saved name is A teammate, never You", () => {
    expect(supportMessageSenderLabel({ ...base, senderId: "staff-9" })).toBe("A teammate");
  });
  it("a saved name and role still win; a host sees Mingla Support", () => {
    expect(supportMessageSenderLabel({ ...base, senderName: "Taofeek", senderRole: "Mingla Support" })).toBe("Taofeek · Mingla Support");
    expect(supportMessageSenderLabel({ ...base, senderRole: "Mingla Support" })).toBe("Mingla Support");
    expect(supportMessageSenderLabel({ ...base, staffMode: false, senderId: "staff-9" })).toBe("Mingla Support");
  });
  it("the thread no longer reads thread.you for other people's messages", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");
    expect(src).not.toMatch(/staffMode \? supportCopy\("thread\.you"\)/);
    expect(src).toMatch(/supportMessageSenderLabel\(/);
  });
});

describe("P-8 same-instant requests sort by id", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const t = (id: string, assigned: string | null = null, last = at) => ({
    id, assigned_staff_id: assigned, status: "open", last_message_at: last,
  });
  it("breaks the tie on id, largest first, the way Admin's list does", () => {
    const rows = [t("aaaa"), t("cccc"), t("bbbb")];
    expect(staffQueueOrder(rows, "me").map((r) => r.id)).toEqual(["cccc", "bbbb", "aaaa"]);
    expect(staffQueueOrder([...rows].reverse(), "me").map((r) => r.id)).toEqual(["cccc", "bbbb", "aaaa"]);
  });
  it("keeps the agreed order: unclaimed, yours, others, then newest", () => {
    const rows = [t("o1", "other"), t("m1", "me"), t("u1"), t("u2", null, "2026-12-01T11:00:00.000Z")];
    expect(staffQueueOrder(rows, "me").map((r) => r.id)).toEqual(["u2", "u1", "m1", "o1"]);
  });
  it("compares equal ids as equal", () => {
    expect(compareByNewestThenId(t("a"), t("a"))).toBe(0);
  });
});
