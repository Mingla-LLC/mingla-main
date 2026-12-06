/** #4734: staff details panel shows the plain ticket status. FAILS ON REVERT. */
import { supportTicketDetails } from "../supportRequestModel";

const base = {
  ticket_number: 12,
  topic: "payouts",
  visibility: "person" as const,
  last_sender_kind: "staff",
  created_at: "2026-12-01T10:00:00Z",
  last_message_at: "2026-12-02T10:00:00Z",
};
const statusOf = (status: string, staffMode: boolean): string | undefined =>
  supportTicketDetails({ ...base, status }, { staffMode, nowMs: Date.parse("2026-12-03T10:00:00Z") }).find((r) => r.key === "status")?.value;

describe("#4734 staff details status", () => {
  test("staff see Open, not the host sentence", () => {
    expect(statusOf("open", true)).toBe("Open");
    expect(statusOf("new", true)).toBe("Open");
    expect(statusOf("pending", true)).toBe("Pending");
    expect(statusOf("resolved", true)).toBe("Resolved");
    expect(statusOf("closed", true)).toBe("Closed");
  });
  test("host output is unchanged", () => {
    expect(statusOf("open", false)).toBe("Mingla replied. Reply if you need anything else.");
    expect(statusOf("closed", false)).toBe("Closed");
  });
});
