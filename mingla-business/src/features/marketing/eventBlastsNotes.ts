/**
 * #4828 — the event Blasts screen's notes about going guests who are not in the
 * Book yet. Only the Blasts route imports this file, so none of it reaches the
 * eager web boot chunk.
 *
 *   being added   the Book job is still adding them: an honest wait that ends
 *                 by itself (the screen re-checks every 30 s meanwhile)
 *   real review   an open duplicate review in the Book: the host has a step to
 *                 take, and the note links to the review queue
 */

import {
  addingNote,
  eventZeroReachCaption,
  pendingReviewNote,
  type EventAudienceShape,
} from "./eventAudienceCopy";

export const BEING_ADDED_LIST_SUFFIX = "This list updates by itself when they're ready.";
export const BEING_ADDED_SEND_CAPTION = "Wait a few minutes, or send now to the rest.";
export const REVIEW_IN_BOOK_LABEL = "Review in Book";
/** The People page opens its duplicate-review queue from this signal. */
export const BOOK_REVIEW_ROUTE = "/(tabs)/marketing/people?review=conflicts";

export interface EventBlastsCounts {
  shape: EventAudienceShape;
  peopleCount: number;
  reachableEmail: number;
  pendingReviewCount: number;
  addingCount: number;
}

/** "1 new guest is still being added. This list updates by itself when they're ready." */
export function beingAddedFooter(counts: Pick<EventBlastsCounts, "addingCount">): string | null {
  const note = addingNote(counts.addingCount);
  return note === null ? null : `${note} ${BEING_ADDED_LIST_SUFFIX}`;
}

/** The real-review sentence; the screen adds the "Review in Book" link beside it. */
export function realReviewFooter(counts: Pick<EventBlastsCounts, "pendingReviewCount">): string | null {
  return pendingReviewNote(counts.pendingReviewCount);
}

/**
 * Under Send: while anyone is being added, say to wait or send to the rest;
 * otherwise the #4596 zero-reach caption when nobody here can get email.
 */
export function eventBlastsCaption(counts: EventBlastsCounts): string | null {
  if (counts.addingCount > 0) return BEING_ADDED_SEND_CAPTION;
  if (counts.reachableEmail === 0 && counts.peopleCount > 0) return eventZeroReachCaption(counts.shape);
  return null;
}
