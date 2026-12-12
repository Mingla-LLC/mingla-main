// #4764 S1/S2 — the per-person invite link on a Guest list only RSVP.
//
// The raw link never reaches SQL: it is hashed here with the existing offering
// invite pepper (the same lookup hash marketing-send stored), and only the hash
// is passed on. The database decides who may RSVP
// (private.issue_4764_invite_admission, enforced by a trigger on event_rsvps).
import {
  hashOfferingInviteToken,
  resolveOfferingInviteTokenPepper,
} from "../_shared/offeringInviteToken.ts";

export const INVITE_TOKEN_HASH_HEADER = "x-mingla-invite-token-hash";

// A link token is base64url; anything else is refused before hashing.
export function isPlausibleInviteToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

export async function inviteTokenHash(
  token: string,
  pepperBytes?: Uint8Array,
): Promise<string> {
  const bytes = pepperBytes ?? (await resolveOfferingInviteTokenPepper()).bytes;
  return await hashOfferingInviteToken(token, bytes);
}

// Submit refusals from the trigger, mapped to an honest answer the page shows.
export function inviteRefusal(
  message: string,
): { status: number; body: { error: string } } | null {
  if (message.includes("rsvp_invite_sign_in_required")) {
    return { status: 401, body: { error: "rsvp_invite_sign_in_required" } };
  }
  if (message.includes("rsvp_invite_not_yours")) {
    return { status: 403, body: { error: "rsvp_invite_not_yours" } };
  }
  if (message.includes("rsvp_invite_required")) {
    return { status: 403, body: { error: "rsvp_invite_required" } };
  }
  return null;
}

export interface InviteOpenDeps {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  hash: (token: string) => Promise<string>;
}

// { op: "invite_open", inviteToken } -> the Guest list only RSVP page payload.
export async function handleInviteOpen(
  body: Record<string, unknown>,
  deps: InviteOpenDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (
    Object.keys(body).some((key) => !["op", "inviteToken"].includes(key)) ||
    !isPlausibleInviteToken(body.inviteToken)
  ) {
    return { status: 404, body: { state: "invalid" } };
  }
  let hash: string;
  try {
    hash = await deps.hash(body.inviteToken);
  } catch (err) {
    console.error("[public-submit-rsvp] invite pepper unavailable", String(err));
    return { status: 503, body: { error: "invite_unavailable" } };
  }
  const { data, error } = await deps.rpc("biz_offering_invite_open_v1", {
    p_token_hash: hash,
  });
  if (error) {
    console.error("[public-submit-rsvp] invite_open failed", error.message);
    return { status: 500, body: { error: "invite_open_failed" } };
  }
  const result = (data ?? { state: "invalid" }) as Record<string, unknown>;
  return { status: result.state === "invalid" ? 404 : 200, body: result };
}
