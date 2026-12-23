/**
 * issue #4931 — the host reads that guests are told about a cancellation only
 * when the server says so for that brand.
 *
 * MINGLA-INVARIANT: I-4931-CANCEL-PROMISE-IS-THE-SERVERS | issue #4931 | No cancel dialog says guests are told unless `business_event_buyer_notice_status` answered `cancelLive: true` for that event; off, unknown, failed and not deployed yet all say nothing.
 *
 * FAILS-ON-REVERT: `withGuestsTold` and `cancelLive` do not exist before #4931.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseBuyerNoticeStatus } from "../buyerNoticeCopy";
import {
  CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION,
  cancelDialogDescription,
  cancelRsvpDescription,
  cancelTripDialogDescription,
  GUESTS_TOLD_ABOUT_CANCEL,
  withGuestsTold,
} from "../cancelEventCopy";

const TOLD = "We'll tell your guests by email, text or in the app.";

describe("#4931 the server's answer", () => {
  const base = { live: false, audience: 0, last: null };
  test("only a real yes counts", () => {
    expect(parseBuyerNoticeStatus({ ...base, cancelLive: true })?.cancelLive).toBe(true);
    for (const cancelLive of [false, null, "true", 1, undefined]) {
      expect(parseBuyerNoticeStatus({ ...base, cancelLive })?.cancelLive).toBeUndefined();
    }
    // The server before the migration does not send the field.
    expect(parseBuyerNoticeStatus(base)).toEqual({ live: false, audience: 0, last: null });
  });
});

describe("#4931 the words", () => {
  const sold = { nothingSold: false, nothingToRefund: false, paidOrderCount: 2 };
  test("told: before the last sentence, once", () => {
    expect(GUESTS_TOLD_ABOUT_CANCEL).toBe(TOLD);
    expect(cancelDialogDescription({ ...sold, guestsTold: true })).toBe(
      `Sales stop straight away. The 2 paid orders are queued for a full refund, and Mingla reviews the batch before the money is sent. ${TOLD} You can't undo this.`,
    );
    expect(cancelDialogDescription({ ...sold, nothingToRefund: true, guestsTold: true })).toBe(
      `No one has paid, so there is nothing to refund. ${TOLD} You can't undo this.`,
    );
    expect(cancelRsvpDescription(0, true)).toBe(
      `Guests can no longer respond. No guest has chipped in, so there is nothing to refund. ${TOLD} You can't undo this.`,
    );
    expect(cancelTripDialogDescription({ nothingToRefund: true, paidOrderCount: null, guestsTold: true }))
      .toContain(`${TOLD} You can't undo this.`);
    expect(withGuestsTold("Hides it. This cannot be undone from here.", true)).toBe(
      `Hides it. ${TOLD} This cannot be undone from here.`,
    );
    expect(withGuestsTold("Refunds are not issued by this action.", true)).toBe(
      `Refunds are not issued by this action. ${TOLD}`,
    );
  });

  test("off or not known: exactly the words from before", () => {
    for (const guestsTold of [false, undefined]) {
      expect(cancelDialogDescription({ ...sold, guestsTold })).toBe(cancelDialogDescription(sold));
      expect(cancelRsvpDescription(null, guestsTold)).toBe(cancelRsvpDescription(null));
      expect(cancelDialogDescription({ ...sold, guestsTold })).not.toMatch(/tell your guests/);
      expect(cancelTripDialogDescription({ nothingToRefund: false, paidOrderCount: 1, guestsTold }))
        .not.toMatch(/tell your guests/);
      expect(withGuestsTold("Anything.", guestsTold)).toBe("Anything.");
    }
  });

  test("nobody holds a ticket: nobody to tell", () => {
    expect(cancelDialogDescription({ ...sold, nothingSold: true, guestsTold: true })).toBe(
      CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION,
    );
  });
});

describe("#4931 every cancel dialog asks the server", () => {
  const read = (path: string): string => readFileSync(join(__dirname, "../../..", path), "utf8");
  test.each([
    "app/event/[id]/index.tsx",
    "app/(tabs)/hub/events.tsx",
    "app/experience/[id]/index.tsx",
    "app/trip/[id]/index.tsx",
    "src/components/rsvp/RsvpLifecycleDialogs.tsx",
  ])("%s", (path) => {
    const source = read(path);
    expect(source).toMatch(/const guestsToldOfCancel = useEventBuyerNoticeStatus\([^;]*\)\?\.cancelLive === true;/);
    expect(source).toMatch(/guestsTold: guestsToldOfCancel|cancelRsvpDescription\(paidChipIns, guestsToldOfCancel\)/);
  });
});
