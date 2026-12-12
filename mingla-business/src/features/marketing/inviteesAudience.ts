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

/** One event's invitee audience, as the server lists it (biz_marketing_event_invitee_audiences_v1). */
export interface EventInviteeAudience {
  eventId: string;
  title: string | null;
  inviteeCount: number;
}

/**
 * C6 picker rows: one "Invited to {event}" row per event with invitees, most
 * people first. Source key `invitees:<eventId>`; never a saved audience row.
 */
export function inviteeAudienceOptions(rows: readonly EventInviteeAudience[]): Array<{
  key: string;
  name: string;
  kind: "event_invitees";
  target_id: string;
  buyer_count: number;
  count_label: string;
  existing_audience_id: null;
}> {
  return rows
    .filter((row) => row.inviteeCount > 0)
    .map((row) => ({
      key: inviteesSourceKey(row.eventId),
      name: inviteesRowName(row.title),
      kind: "event_invitees" as const,
      target_id: row.eventId,
      buyer_count: row.inviteeCount,
      count_label: inviteesRowDetail(row.inviteeCount),
      existing_audience_id: null,
    }))
    .sort((a, b) => b.buyer_count - a.buyer_count || a.name.localeCompare(b.name));
}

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
