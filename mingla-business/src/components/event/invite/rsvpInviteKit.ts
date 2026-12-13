/**
 * #4764 — one on-intent chunk for the invite-link page: the outcome notice and
 * the invite service share rsvpInviteModel, and two lazy chunks that share a
 * module push it into the eager web bundle. The public event route loads both
 * through this module.
 */
export { InviteOutcomeNotice } from "./InviteOutcomeNotice";
export { openRsvpInvite } from "../../../services/rsvpInviteService";
