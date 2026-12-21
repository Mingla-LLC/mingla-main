/**
 * issue #3281 — the server roster keeps the legacy guests screen's pills:
 * the door payment method and "X of Y checked in", and its re-add sentence.
 * FAILS ON REVERT: drop rosterPaymentPill/rosterCheckInPill (or their rows in
 * GuestRosterExperience) and these assertions fail; the source checks pin
 * that the roster row renders them.
 */
import fs from "fs";
import path from "path";

import {
  guestRosterExportReadyMessage,
  legacyReAddText,
  rosterCheckInPill,
  rosterPaymentPill,
} from "../guestRosterPills";
import { guestRosterFilterParam } from "../../services/guestRosterService";

jest.mock("../../services/supabase", () => ({ supabase: {} }));

const party = (activeTickets: number, checkedIn: number) => ({
  size: Math.max(1, activeTickets),
  activeTickets,
  refundedTickets: 0,
  transferredTickets: 0,
  checkedIn,
});

describe("issue #3281 — roster row pills", () => {
  it("shows the door payment method, as the legacy door row did", () => {
    expect(rosterPaymentPill({ paymentMethods: ["cash"] })).toBe("Cash");
    expect(rosterPaymentPill({ paymentMethods: ["tap_to_pay"] })).toBe("Tap");
    expect(rosterPaymentPill({ paymentMethods: ["manual", "pay_code"] })).toBe("Manual · Phone");
    expect(rosterPaymentPill({ paymentMethods: [] })).toBeNull();
    expect(rosterPaymentPill({})).toBeNull();
  });

  it("shows the legacy check-in pill from the server's counts", () => {
    expect(rosterCheckInPill({ rosterKey: "person:a", party: party(3, 0) })?.label).toBe("Not checked in");
    expect(rosterCheckInPill({ rosterKey: "person:a", party: party(3, 2) })?.label).toBe("2 of 3 checked in");
    expect(rosterCheckInPill({ rosterKey: "person:a", party: party(3, 3) })?.label).toBe("All checked in");
    // A door sale is checked in when it is sold: "CHECKED IN".
    expect(rosterCheckInPill({ rosterKey: "order:d", party: party(1, 1), paymentMethods: ["cash"] })?.label)
      .toBe("Checked in");
    // No live ticket (an RSVP, a refund): no pill.
    expect(rosterCheckInPill({ rosterKey: "rsvp:r", party: party(0, 0) })).toBeNull();
    // A count above the live tickets never reads "4 OF 3".
    expect(rosterCheckInPill({ rosterKey: "person:a", party: party(3, 4) })?.label).toBe("All checked in");
  });

  it("keeps the legacy re-add sentence word for word", () => {
    expect(legacyReAddText(1)).toBe(
      "1 guest you added before this update is saved only on this phone and has no ticket. Re-add them to send real tickets.",
    );
    expect(legacyReAddText(2)).toBe(
      "2 guests you added before this update are saved only on this phone and have no ticket. Re-add them to send real tickets.",
    );
  });

  it("the export toast names anyone left out of the file (tester P0-1)", () => {
    expect(guestRosterExportReadyMessage(0)).toBe("Guest export ready.");
    expect(guestRosterExportReadyMessage(undefined)).toBe("Guest export ready.");
    expect(guestRosterExportReadyMessage(1)).toBe("Guest export ready. 1 guest is not in the file.");
    expect(guestRosterExportReadyMessage(3)).toBe("Guest export ready. 3 guests are not in the file.");
    const root = path.resolve(__dirname, "../../..");
    const route = fs.readFileSync(path.join(root, "app/event/[id]/guests/index.tsx"), "utf8");
    // The count now arrives through waitForGuestRosterExport (#3281 bundle 4).
    expect(route).toMatch(/showToast\(guestRosterExportReadyMessage\(result\.omittedPersonCount\)\)/);
    expect(route).toMatch(/dayId: input\.dayId,/);
  });

  it("sends a day inside p_filter, and nothing extra without one", () => {
    expect(guestRosterFilterParam("all", null)).toBe("all");
    expect(guestRosterFilterParam("confirmed", undefined)).toBe("confirmed");
    expect(guestRosterFilterParam("confirmed", "11111111-2222-4333-8444-555555555555"))
      .toBe("confirmed|day=11111111-2222-4333-8444-555555555555");
  });

  it("the roster screen renders every legacy parity piece", () => {
    const root = path.resolve(__dirname, "../../..");
    const roster = fs.readFileSync(path.join(root, "src/components/guests/GuestRosterExperience.tsx"), "utf8");
    expect(roster).toMatch(/rosterPaymentPill\(row\)/);
    expect(roster).toMatch(/rosterCheckInPill\(row\)/);
    expect(roster).toMatch(/<GuestDayChips/);
    expect(roster).toMatch(/testID="issue-3827-legacy-comps-banner"/);
    expect(roster).toMatch(/\{headcount\.title\}/);
    expect(roster).toMatch(/emptyShare\.label/);
    const route = fs.readFileSync(path.join(root, "app/event/[id]/guests/index.tsx"), "utf8");
    expect(route).toMatch(/headcount=\{\{ title: headcountPluralCap/);
    expect(route).toMatch(/onSelectDay=\{setDayFilter\}/);
    expect(route).toMatch(/legacyReAdd=\{legacyComps\.length > 0 && canAddGuests/);
    expect(route).toMatch(/emptyShare=\{\{ label: `Share \$\{kindCfg\.noun\} link`, onPress: handleShareEvent \}\}/);
  });
});
