/**
 * #4764 S1/S2 — the Guest list only invite link (`?oi=`), client side.
 *
 * `openRsvpInvite`: `public-submit-rsvp {op:"invite_open", inviteToken}`,
 * anonymous-tolerant (the supabase client sends the anon key, or the signed-in
 * session when there is one — the same call shape as `submitPublicRsvp`).
 * An `ok` invite comes back as the same detail the public page renders, so the
 * guest sees the EXISTING public RSVP page (with the token kept for its
 * submit). Proving the number happens in the Explorer app (Seth, #4764 §7);
 * this web page never asks for it.
 */
import { supabase } from "./supabase";
import {
  publicEventDetailFromRsvpPayload,
  type PublicEventDetail,
} from "./publicEventsService";
import {
  parseInviteOpen,
  type InviteOpenState,
} from "../components/event/invite/rsvpInviteModel";

export type InviteRouteState =
  | Exclude<InviteOpenState, { kind: "ok" }>
  | { kind: "ok"; inviteId: string; eventId: string; detail: PublicEventDetail };

const statusOf = (error: unknown): number => {
  const context = (error as { context?: { status?: unknown } } | null)?.context;
  return typeof context?.status === "number" ? context.status : 0;
};

const bodyOf = async (error: unknown): Promise<unknown> => {
  const context = (error as { context?: unknown } | null)?.context as
    | { clone?: () => { json?: () => Promise<unknown> }; json?: () => Promise<unknown> }
    | undefined;
  try {
    const readable = typeof context?.clone === "function" ? context.clone() : context;
    return typeof readable?.json === "function" ? await readable.json() : null;
  } catch {
    return null;
  }
};

export const openRsvpInvite = async (inviteToken: string): Promise<InviteRouteState> => {
  let opened: InviteOpenState;
  try {
    const { data, error } = await supabase.functions.invoke("public-submit-rsvp", {
      body: { op: "invite_open", inviteToken },
    });
    opened =
      error !== null && error !== undefined
        ? parseInviteOpen(statusOf(error), await bodyOf(error))
        : parseInviteOpen(200, data);
  } catch {
    opened = parseInviteOpen(0, null);
  }
  if (opened.kind !== "ok") return opened;
  try {
    const detail = await publicEventDetailFromRsvpPayload(opened.rsvp);
    if (detail === null) return { kind: "invalid" };
    return { kind: "ok", inviteId: opened.inviteId, eventId: opened.eventId, detail };
  } catch {
    return { kind: "unavailable", connection: true };
  }
};
