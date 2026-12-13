/**
 * #4764 S1/S2/C3 — the Guest list only invite link (`/e/{brand}/{event}?oi=<token>`).
 *
 * Pure (no React Native / supabase import) so the states and words are
 * unit-testable: what `public-submit-rsvp {op:"invite_open"}` answered, read as
 * one page state, and every submit refusal read as one outcome with its words.
 * The server decides who may RSVP; this module only chooses what to show.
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

export type InviteProof = "phone" | "email" | "account";

export type InviteOpenState =
  | {
      kind: "ok";
      inviteId: string;
      eventId: string;
      proof: InviteProof;
      /** Same shape as `pg_public_rsvp_by_slug` (one RSVP row). */
      rsvp: unknown;
    }
  | { kind: "ordinary"; brandSlug: string | null; eventSlug: string | null }
  | { kind: "invalid" }
  | { kind: "unavailable"; connection: boolean };

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : null;

/**
 * The invite_open reply as a page state. `status` is the HTTP status (200 on
 * success); `body` the parsed JSON (or null when unreadable). A network failure
 * passes status 0. Anything unrecognised on a 200 is treated as invalid, never
 * as a page that admits.
 */
export const parseInviteOpen = (status: number, body: unknown): InviteOpenState => {
  const row = (body !== null && typeof body === "object" && !Array.isArray(body)
    ? body
    : {}) as Record<string, unknown>;
  if (status === 0) return { kind: "unavailable", connection: true };
  if (status === 404) return { kind: "invalid" };
  if (status >= 500 || status === 429) return { kind: "unavailable", connection: false };
  if (status !== 200) return { kind: "invalid" };
  if (row.state === "ordinary") {
    return { kind: "ordinary", brandSlug: text(row.brandSlug), eventSlug: text(row.eventSlug) };
  }
  if (row.state === "ok") {
    const inviteId = text(row.inviteId);
    const eventId = text(row.eventId);
    const proof = row.proof === "phone" || row.proof === "email" || row.proof === "account"
      ? row.proof
      : null;
    if (inviteId === null || eventId === null || proof === null || row.rsvp == null) {
      return { kind: "invalid" };
    }
    return { kind: "ok", inviteId, eventId, proof, rsvp: row.rsvp };
  }
  return { kind: "invalid" };
};

/** The three invite refusals of a submit (server.md contract). */
export const RSVP_INVITE_REFUSAL_CODES = [
  "rsvp_invite_required",
  "rsvp_invite_sign_in_required",
  "rsvp_invite_not_yours",
] as const;
export type RsvpInviteRefusalCode = (typeof RSVP_INVITE_REFUSAL_CODES)[number];

export const isRsvpInviteRefusal = (code: unknown): code is RsvpInviteRefusalCode =>
  typeof code === "string" &&
  (RSVP_INVITE_REFUSAL_CODES as readonly string[]).includes(code);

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

/** The full-page outcomes the route shows instead of the event page. */
export type InviteOutcomePage = "not_invited" | "wrong_number" | "inactive";

/** `[TRANSITIONAL] Exit condition: Seth approves the words on #4764` — the #4764 design handoff. */
export const INVITE_COPY = {
  notInvitedTitle: "This event is guest list only",
  notInvitedBody: (brand: string) =>
    `Only guests ${brand} invites can open it. If you were invited, open the link from your text.`,
  seeBrandEvents: (brand: string) => `See ${brand} events`,
  wrongNumberTitle: "This invite went to a different number.",
  wrongNumberBody: "Try the number that got the text, or ask the host to send it again.",
  inactiveTitle: "This invite isn't active anymore.",
  inactiveBody: "The host may have removed it, or the event has passed.",
} as const;

/** The not-invited page's fallback when the brand is unknown. */
export const FALLBACK_BRAND = "the host";

/** The brand page link for "See {brand} events", or null to hide the button. */
export const brandPagePath = (brandSlug: string | null | undefined): string | null =>
  typeof brandSlug === "string" && /^[a-z0-9][a-z0-9-]*$/i.test(brandSlug)
    ? `/b/${encodeURIComponent(brandSlug)}`
    : null;
