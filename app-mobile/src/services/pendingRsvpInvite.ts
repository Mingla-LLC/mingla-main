/**
 * #4764 — an invited guest handed from the public RSVP page to Explorer keeps
 * their invite.
 *
 * Invariant I-4764-EXPLORER-HANDOFF-KEEPS-INVITE | issue #4764 | a OneLink
 * hand-off from a Guest list only invite page carries the invite token
 * (deep_link_sub4); Explorer remembers it for that event (brand + event slug)
 * and the next RSVP submit for that event sends it as `inviteToken`, so after
 * verifying their number the guest's RSVP joins the invite without reopening
 * the link. Enforced by issue_4764_explorer_invite_handoff.implementor.test.ts.
 *
 * In memory only: a deferred link is delivered on the first launch after the
 * install, in the same session that RSVPs. Kept for 24 hours at most.
 */
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const TTL_MS = 24 * 60 * 60 * 1000;

type Pending = { brandSlug: string; eventSlug: string; token: string; at: number };
let pending: Pending | null = null;

export const isRsvpInviteToken = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN_RE.test(value);

const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

export function rememberPendingRsvpInvite(brandSlug: string, eventSlug: string, token: string, now = Date.now()): void {
  if (!isRsvpInviteToken(token) || norm(brandSlug) === '' || norm(eventSlug) === '') return;
  pending = { brandSlug: norm(brandSlug), eventSlug: norm(eventSlug), token, at: now };
}

/** The remembered token for this event, or undefined (other event, expired, none). */
export function pendingRsvpInviteFor(
  brandSlug: string | null | undefined,
  eventSlug: string | null | undefined,
  now = Date.now(),
): string | undefined {
  if (pending === null) return undefined;
  if (now - pending.at > TTL_MS) { pending = null; return undefined; }
  return pending.brandSlug === norm(brandSlug) && pending.eventSlug === norm(eventSlug) ? pending.token : undefined;
}

/** After an RSVP that carried it succeeds. */
export function clearPendingRsvpInvite(token?: string): void {
  if (token === undefined || pending?.token === token) pending = null;
}
