/**
 * #4764 C6 — the Blast audience of one event's invitees (`invitees:<eventId>`),
 * and the words around it. Phone-contacts-only people are reached only here:
 * general Blasts refuse them with reason `invite_only_contact`.
 */

export const INVITEES_PREFIX = "invitees:";

export const inviteesSourceKey = (eventId: string): string => `${INVITEES_PREFIX}${eventId}`;

export const isInviteesSourceKey = (key: string): boolean =>
  key.startsWith(INVITEES_PREFIX) && key.length > INVITEES_PREFIX.length;

/** Picker / Who row name: "Invited to {event}". */
export const inviteesRowName = (eventTitle: string | null | undefined): string =>
  `Invited to ${eventTitle && eventTitle.trim().length > 0 ? eventTitle.trim() : "this event"}`;

/** Picker row detail: "{n} people · This event only". */
export const inviteesRowDetail = (n: number): string =>
  `${n} ${n === 1 ? "person" : "people"} · This event only`;

export const INVITE_ONLY_CONTACT_REASON = "invite_only_contact";
export const INVITE_ONLY_CONTACT_LABEL = "Phone contacts get event messages only";

/** A Blast skip/refusal reason in plain words (null = not ours to label). */
export const blastReasonLabel = (reason: string | null | undefined): string | null =>
  reason === INVITE_ONLY_CONTACT_REASON ? INVITE_ONLY_CONTACT_LABEL : null;

/** Banner on the composer opened for invitees. */
export const INVITEES_ONLY_BANNER = "Only about this event. Phone contacts never get your general Blasts.";

/** Blasts empty state. */
export const BLAST_EMPTY_TITLE = "No guests yet.";
export const blastEmptyBody = (event: string): string =>
  `Invite people to ${event}. Once they're on the guest list, you can blast them here.`;
export const invitedToast = (n: number): string => `${n} ${n === 1 ? "person" : "people"} invited.`;

export const inviteesComposeRoute = (eventId: string): string =>
  `/marketing/campaigns/compose?audience=${inviteesSourceKey(eventId)}`;
