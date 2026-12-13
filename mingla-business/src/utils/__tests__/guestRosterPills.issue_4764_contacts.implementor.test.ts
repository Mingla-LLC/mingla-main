/**
 * #4764 contacts track — pure rules for the entry points and the guest list.
 */
import {
  inviteFailureIsOptOut,
  inviteGuestsDisabledFor,
  inviteResendAction,
  isInviteeRow,
  removeGuestBody,
  REMOVE_GUEST_TITLE,
  rosterInvitationLabel,
  rosterPhoneContact,
  rosterStatusLabel,
  visibleRosterRows,
} from "../guestRosterPills";
import {
  blastEmptyBody,
  BLAST_EMPTY_TITLE,
  invitedToast,
  inviteesComposeRoute,
} from "../../features/marketing/inviteesBlastsCopy";
import {
  blastReasonLabel,
  inviteesRowDetail,
  inviteesRowName,
  inviteesSourceKey,
  INVITEES_ONLY_BANNER,
} from "../../features/marketing/inviteesAudience";
import { parseAudienceParam } from "../../hooks/marketing/parseAudienceParam";
import { needsCombinedLane } from "../../features/marketing/blastSendModel";
import type { GuestRosterChannelAttempt } from "../../types/guestRoster";

const EVENT = "11111111-2222-4333-8444-555555555555";

describe("guest list labels (#4764)", () => {
  it.each([
    ["invite_failed", "Couldn't send"],
    ["suppressed_or_skipped", "Skipped"],
    ["not_responded", "Not responded"],
    ["not_sent", "Not sent"],
    ["sending", "Sending"],
    ["going", "Going"],
    ["awaiting_approval", "Waiting for you"],
    ["declined", "Can't go"],
    ["bought_ticket", "Bought ticket"],
  ] as const)("%s reads %s", (status, label) => {
    expect(rosterStatusLabel(status)).toBe(label);
  });
  it("invitation pill words match", () => {
    expect(rosterInvitationLabel("failed")).toBe("Couldn't send");
    expect(rosterInvitationLabel("suppressed_or_skipped")).toBe("Skipped");
    expect(rosterInvitationLabel("not_sent")).toBe("Not sent");
    expect(rosterInvitationLabel("invited")).toBe("Invited");
    expect(rosterInvitationLabel("none")).toBeNull();
  });
});

describe("invitee rows (#4764)", () => {
  const base = { rosterKey: "person:abc", canRetry: true, canRemind: true, contactLabel: "+1 (555) 010-2000", attempts: [] as GuestRosterChannelAttempt[] };
  it("hides removed rows", () => {
    const rows = [{ primaryStatus: "removed" as const, k: 1 }, { primaryStatus: "not_responded" as const, k: 2 }];
    expect(visibleRosterRows(rows).map((r) => r.k)).toEqual([2]);
  });
  it("only open Book invites are invitee rows", () => {
    expect(isInviteeRow({ rosterKey: "person:a", primaryStatus: "invite_failed" })).toBe(true);
    expect(isInviteeRow({ rosterKey: "person:a", primaryStatus: "going" })).toBe(false);
    expect(isInviteeRow({ rosterKey: "order:a", primaryStatus: "not_responded" })).toBe(false);
  });
  it("Resend maps Couldn't send to retry_delivery and Not responded to reminder", () => {
    expect(inviteResendAction({ ...base, primaryStatus: "invite_failed" })).toBe("retry_delivery");
    expect(inviteResendAction({ ...base, primaryStatus: "not_responded" })).toBe("reminder");
    expect(inviteResendAction({ ...base, primaryStatus: "not_sent" })).toBeNull();
    expect(inviteResendAction({ ...base, primaryStatus: "invite_failed", canRetry: false })).toBeNull();
  });
  it("Text from my phone is never offered after an opt-out", () => {
    const optOut: GuestRosterChannelAttempt = { channel: "sms", status: "failed", providerAccepted: false, retryable: false, reason: "opted_out", occurredAt: null };
    const carrier: GuestRosterChannelAttempt = { ...optOut, reason: "carrier_rejected" };
    expect(inviteFailureIsOptOut({ attempts: [optOut] })).toBe(true);
    expect(inviteFailureIsOptOut({ attempts: [carrier] })).toBe(false);
    expect(rosterPhoneContact(base)).toBe("+15550102000");
    expect(rosterPhoneContact({ contactLabel: "ada@example.com" })).toBeNull();
  });
  it("Remove dialog words (placeholder)", () => {
    expect(REMOVE_GUEST_TITLE).toBe("Remove guest?");
    expect(removeGuestBody("Ada")).toBe("Ada's invite link stops working. They aren't notified.");
  });
  it("Invite guests is disabled when the event is over", () => {
    expect(inviteGuestsDisabledFor("past")).toBe(true);
    expect(inviteGuestsDisabledFor("cancelled")).toBe(true);
    expect(inviteGuestsDisabledFor("upcoming")).toBe(false);
    expect(inviteGuestsDisabledFor("live")).toBe(false);
  });
});

describe("Blast invitees audience (#4764 C6)", () => {
  it("source key, names and reason label", () => {
    expect(inviteesSourceKey(EVENT)).toBe(`invitees:${EVENT}`);
    expect(inviteesRowName("Lantern Room Supper")).toBe("Invited to Lantern Room Supper");
    expect(inviteesRowDetail(12)).toBe("12 people · This event only");
    expect(inviteesRowDetail(1)).toBe("1 person · This event only");
    expect(blastReasonLabel("invite_only_contact")).toBe("Phone contacts get event messages only");
    expect(blastReasonLabel("suppressed")).toBeNull();
  });
  it("empty state, toast and banner words", () => {
    expect(BLAST_EMPTY_TITLE).toBe("No guests yet.");
    expect(blastEmptyBody("Harmattan Club Night")).toBe(
      "Invite people to Harmattan Club Night. Once they're on the guest list, you can blast them here.",
    );
    expect(invitedToast(3)).toBe("3 people invited.");
    expect(INVITEES_ONLY_BANNER).toBe("Only about this event. Phone contacts never get your general Blasts.");
  });
  it("the composer link opens with the invitees preselected, on the combined lane", () => {
    const param = inviteesComposeRoute(EVENT).split("audience=")[1];
    expect(parseAudienceParam(param)).toEqual({ kind: "invitees", id: EVENT });
    expect(needsCombinedLane([inviteesSourceKey(EVENT)], ["email"])).toBe(true);
  });
});
