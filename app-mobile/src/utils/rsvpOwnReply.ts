/**
 * #4832 — the viewer's own RSVP on Explorer's event page.
 *
 * A guest who replied Going and reopens the event must see "You're going"
 * (and their pass), not a fresh Going / Maybe / Can't go. Host web reads the
 * same reply from the server (useRsvpGuestRecovery); Explorer already holds
 * the viewer's going rows from `fetch_user_going_rsvps` (the Calendar's read),
 * so the reply is rebuilt from their own primary row here.
 *
 * Pure (no imports), so the Deno lane can run it. The snapshot is shaped like
 * the shared RsvpGuestSnapshot; the screen's type check holds the two together.
 */

/** Same words as Host web while the reply is read (#3416 FINDING-1). */
export const RSVP_REPLY_CHECKING = "Checking your RSVP…";
export const RSVP_REPLY_CHECK_FAILED = "We couldn't check your RSVP — try again.";

export interface OwnGoingRowLike {
  rsvpId: string;
  eventId: string;
  role: "primary" | "guest";
  qrCode: string | null;
  approvalStatus: string;
  displayName: string | null;
}

export interface OwnReplyDisplay {
  eventName: string;
  dateLine: string;
  venueLine: string;
}

export interface OwnReplyCredential {
  entityType: "primary" | "guest";
  entityId: string;
  displayName: string;
  qrCode: string;
  pdfFetchRef: string;
}

export interface OwnReplyDetails {
  eventName: string;
  dateLine: string;
  venueLine: string;
  guestName: string;
  status: "going";
  plusGuests: { name: string }[];
  confirmationToken: null;
  credentials: OwnReplyCredential[];
  anonymousRecovery: never[];
}

export interface OwnReplySnapshot {
  version: 1;
  eventId: string;
  rsvpId: string;
  guestStatus: "going";
  guestApproval: "pending" | "approved";
  details: OwnReplyDetails | null;
  savedAtMs: number;
}

/**
 * The viewer's own Going reply for this event, or null. A plus-one's row
 * (role "guest") is the claimed guest pass, which has its own card; it never
 * becomes the viewer's own reply.
 */
export const ownRsvpSnapshotFor = (
  rows: ReadonlyArray<OwnGoingRowLike> | undefined,
  eventId: string | null,
  display: OwnReplyDisplay,
  nowMs: number,
): OwnReplySnapshot | null => {
  if (rows === undefined || eventId === null || eventId.length === 0) return null;
  const own = rows.find((row) => row.eventId === eventId && row.role === "primary");
  if (own === undefined || own.rsvpId.length === 0) return null;
  const approval =
    own.approvalStatus === "approved"
      ? "approved"
      : own.approvalStatus === "pending"
        ? "pending"
        : null;
  if (approval === null) return null;
  const name = own.displayName ?? "You";
  // As on web: the pass only for an approved reply that has its QR code.
  const details: OwnReplyDetails | null =
    approval === "approved" && own.qrCode !== null && own.qrCode.length > 0
      ? {
          eventName: display.eventName,
          dateLine: display.dateLine,
          venueLine: display.venueLine,
          guestName: name,
          status: "going",
          plusGuests: [],
          confirmationToken: null,
          credentials: [
            {
              entityType: "primary",
              entityId: own.rsvpId,
              displayName: name,
              qrCode: own.qrCode,
              pdfFetchRef: own.rsvpId,
            },
          ],
          anonymousRecovery: [],
        }
      : null;
  return {
    version: 1,
    eventId,
    rsvpId: own.rsvpId,
    guestStatus: "going",
    guestApproval: approval,
    details,
    savedAtMs: nowMs,
  };
};

export interface OwnReplyReadState {
  signedIn: boolean;
  /** A settled successful read has been seen since the page opened. */
  confirmed: boolean;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
}

/**
 * The notice that locks the reply until the viewer's own RSVP is known. The
 * going list is kept on the device between launches, so a copy read before
 * this page opened only counts once the page's own read has settled. A failed
 * read stays locked (fail closed, as Host web): a fresh Going would reset an
 * approved guest.
 */
export const ownReplyRecoveryNotice = (read: OwnReplyReadState): string | null => {
  if (!read.signedIn || read.confirmed) return null;
  if (read.isFetching) return RSVP_REPLY_CHECKING;
  if (read.isError) return RSVP_REPLY_CHECK_FAILED;
  if (read.isPending) return RSVP_REPLY_CHECKING;
  return null;
};
