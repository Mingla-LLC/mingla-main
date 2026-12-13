import { useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { RsvpGuestSnapshot } from "@mingla/offering-rendering/rsvpGuestSnapshot";
import {
  RSVP_REPLY_CHECK_FAILED,
  ownReplyRecoveryNotice,
  ownRsvpSnapshotFor,
  type OwnGoingRowLike,
  type OwnReplyDisplay,
} from "../utils/rsvpOwnReply";

/** The parts of the `["myGoingRsvps", userId]` query this hook reads. */
export interface OwnGoingRsvpsRead<T extends OwnGoingRowLike> {
  data: ReadonlyArray<T> | undefined;
  status: "pending" | "error" | "success";
  isFetching: boolean;
  refetch: () => unknown;
}

/**
 * #4832 — feeds the shared RSVP state the viewer's own reply (restoredRsvp),
 * the lock while it is read (recoveryNotice), a retry after a failed read, and
 * a refresh of the going list after each accepted reply. The surface already
 * runs the going-list query (useMyGoingRsvps); this reuses it.
 */
export const useOwnRsvpReply = <T extends OwnGoingRowLike>(args: {
  userId: string | null;
  eventId: string | null;
  /** RSVP events only; a ticketed event never restores an RSVP. */
  enabled: boolean;
  read: OwnGoingRsvpsRead<T>;
  display: OwnReplyDisplay;
}): {
  restoredRsvp: RsvpGuestSnapshot | null;
  recoveryNotice: string | null;
  onRecoveryRetry: (() => void) | null;
  onRsvpResolved: () => void;
} => {
  const { userId, eventId, enabled, read, display } = args;
  const queryClient = useQueryClient();
  const signedIn = enabled && userId !== null;
  // Latched per account: once this page has seen a settled read, a later
  // background refresh (or the one after an accepted reply) never re-locks.
  const confirmedFor = useRef<string | null>(null);
  if (signedIn && read.status === "success" && !read.isFetching) {
    confirmedFor.current = userId;
  }
  const confirmed = signedIn && confirmedFor.current === userId;
  const recoveryNotice = ownReplyRecoveryNotice({
    signedIn,
    confirmed,
    isPending: read.status === "pending",
    isFetching: read.isFetching,
    isError: read.status === "error",
  });
  const rows = signedIn ? read.data : undefined;
  const { eventName, dateLine, venueLine } = display;
  // Memoised on the row list (react-query keeps it stable across identical
  // refetches): the shared body re-seeds its reply whenever this changes.
  const restoredRsvp = useMemo<RsvpGuestSnapshot | null>(
    () => ownRsvpSnapshotFor(rows, eventId, { eventName, dateLine, venueLine }, Date.now()),
    [rows, eventId, eventName, dateLine, venueLine],
  );
  const { refetch } = read;
  const onRecoveryRetry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const onRsvpResolved = useCallback(() => {
    if (userId === null) return;
    void queryClient.invalidateQueries({ queryKey: ["myGoingRsvps", userId] });
  }, [queryClient, userId]);
  return {
    restoredRsvp,
    recoveryNotice,
    onRecoveryRetry: recoveryNotice === RSVP_REPLY_CHECK_FAILED ? onRecoveryRetry : null,
    onRsvpResolved,
  };
};
