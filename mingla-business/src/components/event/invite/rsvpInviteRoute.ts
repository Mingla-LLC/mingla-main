/**
 * #4764 S1/S2 — the two invite-link reads the public event route needs on
 * every load: the `oi` token and what a refused submit does next. Split from
 * rsvpInviteModel.ts so the route does not share that model with the lazy
 * invite chunk (a module two chunks share lands in the eager web bundle).
 * Pure: no React Native or supabase import.
 */

/** A link token is base64url, 32 to 128 characters (the server's own check). */
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

/** The `oi` query value as a token, or null (absent, repeated or malformed). */
export const readInviteTokenParam = (raw: unknown): string | null => {
  const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : null) : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return INVITE_TOKEN_RE.test(trimmed) ? trimmed : null;
};

export type InviteSubmitOutcome =
  /** 401: the guest proves their number in the Explorer app (existing hand-off). */
  | "hand_off"
  /** 403 not yours: the wrong-number page. */
  | "wrong_number"
  /** 403 invite required: the not-invited page. */
  | "not_invited"
  /** The invite stopped being active between open and submit. */
  | "inactive"
  /** Anything else: the RSVP form's own message. */
  | "none";

/**
 * A submit error code on a page opened from an invite link, as what the page
 * does next. Only invite refusals and an inactive invite leave the form.
 */
export const inviteSubmitOutcome = (code: string): InviteSubmitOutcome => {
  if (code === "rsvp_invite_sign_in_required") return "hand_off";
  if (code === "rsvp_invite_not_yours") return "wrong_number";
  if (code === "rsvp_invite_required") return "not_invited";
  if (code === "invite_inactive" || code === "rsvp_not_open" || code === "rsvp_event_ended") {
    return "inactive";
  }
  return "none";
};
