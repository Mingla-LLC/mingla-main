/**
 * #4764 C6 — the event Blasts page's words around inviting people. Imports
 * nothing, so the Blasts page shares no module with the composer's chunk; the
 * compose link spells the `invitees:` key that inviteesAudience.ts owns (the
 * guestRosterPills contacts test pins the two together).
 */

/** Blasts empty state. */
export const BLAST_EMPTY_TITLE = "No guests yet.";
export const blastEmptyBody = (event: string): string =>
  `Invite people to ${event}. Once they're on the guest list, you can blast them here.`;
export const invitedToast = (n: number): string => `${n} ${n === 1 ? "person" : "people"} invited.`;

export const inviteesComposeRoute = (eventId: string): string =>
  `/marketing/campaigns/compose?audience=invitees:${eventId}`;
