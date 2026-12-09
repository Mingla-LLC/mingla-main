/**
 * #4557 — save who can see a published event or RSVP from its screen, through
 * the SAME server path Edit uses. There is no new write:
 *
 *   event  issue2009ApplyEditorVisibility -> business_set_event_visibility
 *          (the visibility leg EditPublishedScreen runs: echo-verified,
 *          optimistic concurrency on the loaded updated_at, Private fails
 *          closed on the server, honest copy for every refusal)
 *   rsvp   updateLiveRsvp(buildRsvpUpdatePayloadDiff(...)) ->
 *          business_update_rsvp_graph (the RSVP Edit path), with the RSVP rule
 *          that Unlisted and Private save the discovery feed off
 *
 * Every module is loaded on intent with import(), as the editor does, so the
 * screen that renders the row carries none of it.
 */

import type { DraftEventVisibility } from "../store/draftEventStore";
import type { LiveEvent } from "../store/liveEventStore";
import { rsvpVisibilityPatch } from "../components/event/visibilityChoices";
import { VISIBILITY_SAVE_REASON } from "../components/event/visibilityRowCopy";

export type OfferingVisibilityKind = "event" | "rsvp";

export type VisibilitySaveOutcome =
  | { ok: true; toast: string }
  | { ok: false; message: string };

const MISSING_SERVER_ID = "Save failed because this event is missing its server id.";
const RSVP_SAVE_FAILED = "Couldn't save who can see it. Check your connection and try again.";

/** The RSVP owner's refusal reasons, in words a host can act on. */
export function rsvpVisibilityFailureCopy(code: string): string {
  if (code.includes("insufficient_event_permission")) return "You don't have permission to edit this event.";
  if (code.includes("rsvp_not_editable_status")) return "This RSVP can't be edited — it may be ended or cancelled.";
  return RSVP_SAVE_FAILED;
}

export async function saveOfferingVisibility(input: {
  kind: OfferingVisibilityKind;
  event: LiveEvent;
  next: DraftEventVisibility;
}): Promise<VisibilitySaveOutcome> {
  const { kind, event, next } = input;
  const visibility = await import("./publishedEventVisibility.issue2009");
  const success = visibility.issue2009VisibilitySuccessCopy(next);

  if (kind === "event") {
    const outcome = await visibility.issue2009ApplyEditorVisibility(
      event,
      { visibility: next },
      VISIBILITY_SAVE_REASON,
    );
    return outcome.ok
      ? { ok: true, toast: outcome.successToast ?? success }
      : { ok: false, message: outcome.toast };
  }

  if (event.serverEventId === null) return { ok: false, message: MISSING_SERVER_ID };
  const [{ updateLiveRsvp }, { buildRsvpUpdatePayloadDiff }, { liveEventToEditableDraft }] =
    await Promise.all([
      import("./rsvpEvents"),
      import("../utils/serverDraftEventMapper"),
      import("../utils/liveEventAdapter"),
    ]);
  const edited = { ...liveEventToEditableDraft(event), ...rsvpVisibilityPatch(next) };
  try {
    const result = await updateLiveRsvp(
      event.serverEventId,
      buildRsvpUpdatePayloadDiff(event, edited),
      VISIBILITY_SAVE_REASON,
    );
    if (!result.ok) return { ok: false, message: rsvpVisibilityFailureCopy(result.reason ?? "") };
  } catch (error) {
    return {
      ok: false,
      message: rsvpVisibilityFailureCopy(error instanceof Error ? error.message : ""),
    };
  }
  return { ok: true, toast: success };
}
