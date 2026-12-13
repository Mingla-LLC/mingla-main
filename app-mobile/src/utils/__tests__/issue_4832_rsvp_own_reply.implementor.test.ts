// @ts-nocheck -- a Deno suite (deno2-discovered); the app tsc has no Deno globals or URL imports.
// issue #4832 — Explorer restores the viewer's own RSVP on the event page.
//
// After a guest replied Going, reopening the event showed Going / Maybe /
// Can't go again: the screen never gave the shared RSVP state the reply it
// already held in the going list. The row -> snapshot mapping and the lock
// while the list is read are pinned here exactly.
//
// FAILS-ON-REVERT: drop the primary-row match or map a plus-one row as the
// viewer's own reply -> O-1 fails; give a pending reply a pass, or drop the
// approval mapping -> O-2 fails; unlock before the page's own read settles or
// on a failed read -> O-3 fails; stop wiring the snapshot into the shared
// state -> O-4 fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  RSVP_REPLY_CHECKING,
  RSVP_REPLY_CHECK_FAILED,
  ownReplyRecoveryNotice,
  ownRsvpSnapshotFor,
} from "../rsvpOwnReply.ts";
import { claimedGuestPassFor } from "../rsvpGuestPassState.ts";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const display = { eventName: "Lantern Room Social", dateLine: "Sat 20 Dec", venueLine: "Lantern Room" };
const row = (over: Record<string, unknown> = {}) => ({
  rsvpId: "rsvp-1",
  eventId: "e1",
  role: "primary" as const,
  qrCode: "qr-own",
  approvalStatus: "approved",
  displayName: "Ada Obi",
  invitedBy: null,
  ...over,
});

Deno.test("O-1: only the viewer's own primary row on this event becomes their reply", () => {
  const snap = ownRsvpSnapshotFor([row()], "e1", display, NOW);
  assertEquals(snap, {
    version: 1,
    eventId: "e1",
    rsvpId: "rsvp-1",
    guestStatus: "going",
    guestApproval: "approved",
    savedAtMs: NOW,
    details: {
      eventName: "Lantern Room Social",
      dateLine: "Sat 20 Dec",
      venueLine: "Lantern Room",
      guestName: "Ada Obi",
      status: "going",
      plusGuests: [],
      confirmationToken: null,
      credentials: [{ entityType: "primary", entityId: "rsvp-1", displayName: "Ada Obi", qrCode: "qr-own", pdfFetchRef: "rsvp-1" }],
      anonymousRecovery: [],
    },
  });
  assertEquals(ownRsvpSnapshotFor([row({ eventId: "e2" })], "e1", display, NOW), null, "another event");
  assertEquals(ownRsvpSnapshotFor([row({ role: "guest", invitedBy: "Rita" })], "e1", display, NOW), null, "a plus-one's pass");
  assertEquals(ownRsvpSnapshotFor([], "e1", display, NOW), null, "no rows");
  assertEquals(ownRsvpSnapshotFor(undefined, "e1", display, NOW), null, "not read yet");
  assertEquals(ownRsvpSnapshotFor([row()], null, display, NOW), null, "no event");
  // The guest-pass helper still gives way to the viewer's own reply (#4508 P3).
  assertEquals(claimedGuestPassFor([row(), row({ role: "guest", invitedBy: "Rita" })], "e1"), null);
});

Deno.test("O-2: approval is carried; the pass only for an approved reply with its QR", () => {
  const pending = ownRsvpSnapshotFor([row({ approvalStatus: "pending" })], "e1", display, NOW);
  assertEquals(pending?.guestApproval, "pending");
  assertEquals(pending?.guestStatus, "going");
  assertEquals(pending?.details, null);
  assertEquals(ownRsvpSnapshotFor([row({ qrCode: null })], "e1", display, NOW)?.details, null);
  assertEquals(ownRsvpSnapshotFor([row({ displayName: null })], "e1", display, NOW)?.details?.guestName, "You");
  assertEquals(ownRsvpSnapshotFor([row({ approvalStatus: "rejected" })], "e1", display, NOW), null);
});

Deno.test("O-3: the reply stays locked until this page's own read settles; a failed read stays locked", () => {
  const base = { signedIn: true, confirmed: false, isPending: false, isFetching: false, isError: false };
  assertEquals(ownReplyRecoveryNotice({ ...base, signedIn: false, isPending: true }), null, "signed out: unchanged");
  assertEquals(ownReplyRecoveryNotice({ ...base, isPending: true, isFetching: true }), RSVP_REPLY_CHECKING);
  // A copy kept on the device from an earlier launch, refetching on open.
  assertEquals(ownReplyRecoveryNotice({ ...base, isFetching: true }), RSVP_REPLY_CHECKING);
  assertEquals(ownReplyRecoveryNotice({ ...base, isError: true }), RSVP_REPLY_CHECK_FAILED);
  assertEquals(ownReplyRecoveryNotice({ ...base, isError: true, isFetching: true }), RSVP_REPLY_CHECKING, "retrying");
  assertEquals(ownReplyRecoveryNotice({ ...base, confirmed: true, isFetching: true }), null, "a later refresh never re-locks");
  assertEquals(ownReplyRecoveryNotice({ ...base, confirmed: true, isError: true }), null);
  assertEquals(RSVP_REPLY_CHECKING, "Checking your RSVP…", "Host web's words");
  assertEquals(RSVP_REPLY_CHECK_FAILED, "We couldn't check your RSVP — try again.");
});

Deno.test("O-4: the event screen hands the reply, the lock and the refusal to the shared RSVP state", () => {
  const screen = Deno.readTextFileSync(new URL("../../screens/Event/ConsumerEventDetailScreen.tsx", import.meta.url));
  const hook = Deno.readTextFileSync(new URL("../../hooks/useOwnRsvpReply.ts", import.meta.url));
  assert(/useOwnRsvpReply<ConsumerRsvpRow>\(\{[\s\S]*?read: myGoingRsvps,/.test(screen));
  const stateCall = screen.slice(screen.indexOf("const rsvpState = useRsvpOfferingState({"));
  assert(stateCall.includes("restoredRsvp: ownRsvpReply.restoredRsvp,"));
  assert(stateCall.includes("recoveryNotice: ownRsvpReply.recoveryNotice,"));
  assert(stateCall.includes("onRsvpResolved: ownRsvpReply.onRsvpResolved,"));
  assert(stateCall.includes("onAcquisitionClosed: handleRsvpAcquisitionClosed,"));
  assert(hook.includes('queryClient.invalidateQueries({ queryKey: ["myGoingRsvps", userId] })'));
});
