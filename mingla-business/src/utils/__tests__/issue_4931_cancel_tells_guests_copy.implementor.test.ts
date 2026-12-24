// MINGLA-INVARIANT: I-4931-CANCEL-PROMISE-IS-THE-SERVERS | issue #4931 | No cancel dialog says guests are told unless `business_event_buyer_notice_status` answered `cancelLive: true` for that event; off, unknown, failed and not deployed yet all say nothing.
/**
 * issue #4931 — the host reads that guests are told about a cancellation only
 * when the server says so for that brand.
 *
 *
 * That every dialog asks the server is held by group E-l of
 * `.github/scripts/strict-grep/issue-3645-paid-drafts-stop-at-publish.mjs`.
 *
 * FAILS-ON-REVERT: `withGuestsTold` and `cancelLive` do not exist before #4931.
 */
import { describe, expect, test } from "@jest/globals";

import { parseBuyerNoticeStatus } from "../buyerNoticeCopy";
import {
  CANCEL_EVENT_NOTHING_SOLD_DESCRIPTION,
  cancelDialogDescription,
  cancelRsvpDescription,
  GUESTS_TOLD_ABOUT_CANCEL,
  withGuestsTold,
} from "../cancelEventCopy";
import { cancelTripDialogDescription } from "../cancelTripCopy";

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
