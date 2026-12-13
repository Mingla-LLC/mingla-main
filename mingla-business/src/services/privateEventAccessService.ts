/**
 * Issue #1931 — Private event access, client-side released-set state.
 *
 * RELEASED SET ONLY. `issue_1931_private_event_access_ready()` is service-role-only and
 * lands FALSE, and the operator RPC that would flip it raises
 * `private_access_release_frozen` unconditionally this release. So the shipping,
 * user-visible state of every Private authoring surface is the DISABLED / BLOCKED state,
 * and that is the state this module encodes.
 *
 * This flag is a UX affordance, never an authority. Base SPEC §3 is explicit that client
 * versions are not evidence: the server independently returns typed
 * `private_access_not_ready`, and every released SQL and Edge path denies on its own.
 * Flipping this constant alone cannot admit a Private read, publish or checkout.
 */
export const PRIVATE_EVENT_ACCESS_READY = false as const;

/** Exact copy from Amendment 1 §3. Do not paraphrase — SC-34 asserts these strings. */
export const PRIVATE_NOT_READY_HELPER =
  "Guest list only isn't ready yet. Pick one of the two above." as const;

/** #4764 — the way to invite specific people today, shown under the locked row. */
export const PRIVATE_INVITE_NOW_HINT =
  "To invite people now, add a hidden ticket with a private link." as const;

/** Typed, non-disclosing server reason class for a blocked Private publish. */
export const PRIVATE_ACCESS_NOT_READY_CODE = "private_access_not_ready" as const;

/** Amendment 1 §3 — preexisting scheduled Private rows are backfilled `needs_setup`. */
export const PRIVATE_NEEDS_SETUP_TITLE = "Finish private access setup" as const;
export const PRIVATE_NEEDS_SETUP_BODY =
  "Secure this event's media and send new invite links before guests can open or buy tickets." as const;
export const PRIVATE_NEEDS_SETUP_ACTION = "Set up private access" as const;

/**
 * True when the creator may select Private and publish it. False for the whole of this
 * release.
 */
export const canSelectPrivateVisibility = (kind: "event" | "rsvp" = "event"): boolean =>
  kind === "rsvp" ? RSVP_GUEST_LIST_ONLY_READY : PRIVATE_EVENT_ACCESS_READY;

/**
 * #4764 C3 — "Guest list only" (Private) for RSVPs. Ready once S1/S2 are live:
 * the per-person invite link opens the page and the server refuses an RSVP
 * without that guest's own invite (I-4764-PRIVATE-RSVP-INVITE-ONLY). Like the
 * flag above this is a UX affordance, never the authority. Ticketed stays on
 * PRIVATE_EVENT_ACCESS_READY (#1931, C2).
 */
export const RSVP_GUEST_LIST_ONLY_READY = true as const;

/** #4764 C3 — the RSVP Private helper. `[TRANSITIONAL] Exit condition: Seth approves the words on #4764`. */
export const RSVP_PRIVATE_HELPER = "Only guests you invite can open it." as const;

/** #4764 C3 — why Private is locked on a ticketed event while RSVPs have it. */
export const TICKETED_PRIVATE_LOCKED_HELPER =
  "Coming later for ticketed events. RSVP events can use it now." as const;

/**
 * Publish gate for a draft. A legacy draft already stored as `private` stays SELECTED —
 * it is not silently rewritten to another visibility — but Publish is blocked with the
 * same actionable copy the creator row shows (Amendment 1 §3).
 */
export const privatePublishBlockReason = (
  visibility: string,
): typeof PRIVATE_NOT_READY_HELPER | null =>
  visibility === "private" && !PRIVATE_EVENT_ACCESS_READY ? PRIVATE_NOT_READY_HELPER : null;
