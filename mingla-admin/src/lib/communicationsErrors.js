// Issue #4383 — what the Communications screens say when the server refuses.
// Each server code maps to plain words; the code is kept beside them so a
// report always names what happened. Never an empty list, never "Something
// went wrong" alone.
//
// Pure module: no React, no Supabase, so the plain node tests run it.

export const COMMUNICATIONS_ERROR_COPY = Object.freeze({
  scheduled_time_past: "Pick a time at least a minute from now.",
  invalid_timezone: "Pick a real timezone.",
  invalid_title: "The title must be 1 to 65 characters.",
  invalid_body: "The message must be 1 to 1,000 characters.",
  invalid_todo: "Keep what they need to do to 500 characters.",
  invalid_button: "Keep the button to 24 characters.",
  invalid_importance: "Pick News or Important.",
  invalid_push: "Something in this push can't be saved. Check each box and try again.",
  not_sending: "Everyone already has it, so there is nobody left to stop.",
  test_needs_a_brand: "This push opens a brand's page, and you aren't on a brand's team. Join one to test it.",
  // #4931: Mingla's own alerts.
  alert_not_found: "This alert isn't there any more. Reload to see the latest.",
  unknown_detail: "One of the details isn't one this alert has.",
  title_required: "Add a title.",
  title_too_long: "Keep the title to 65 characters.",
  message_required: "Add a message.",
  message_too_long: "This message is too long.",
  words_fixed: "These words can't be changed here.",
  unknown_variant: "This alert has changed. Reload to see the latest.",
  always_on: "This one is about someone's money or ticket, so it stays on and reaches their phone.",
  not_released: "This one isn't released yet, so it can't be turned on.",
  invalid_sound: "Pick Sound, Quiet or List only.",
  invalid_time: "Pick one of the times in the list.",
  invalid_changes: "Something here can't be saved. Reload and try again.",
  not_timed: "This alert has no set time, so there is nothing to skip.",
  event_not_found: "This event isn't there any more. Reload to see the latest.",
  too_late: "Its time has passed, so it can't be changed now.",
  // #4931: alerts the team builds.
  name_required: "Name this alert.",
  name_too_long: "Keep the name to 80 characters.",
  invalid_starts: "Pick what starts it.",
  invalid_wait: "Pick when it goes out.",
  invalid_conditions: "One of the conditions doesn't fit what starts it.",
  invalid_opens: "Pick where it opens.",
  too_many_on: "50 alerts are on already. Pause one first.",
  invalid_audience: "Pick who gets it.",
  invalid_destination: "Pick a screen it opens from the list.",
  stale_revision: "Someone else saved this first.",
  already_sending: "This push already started sending, so it can't be changed.",
  push_cancelled: "This push was cancelled, so it can't be changed.",
  push_stopped: "This push was stopped, so it can't be changed.",
  push_rate_limited: "Another push went out less than a minute ago. Try again in a minute.",
  test_rate_limited: "You already sent a test this minute. Try again in a minute.",
  not_a_draft: "Only a draft can be deleted.",
  already_published: "It already went out, so it can't be changed.",
  already_sent: "This notice already went out, so it can't be cancelled.",
  not_schedulable: "Only a draft can be scheduled.",
  not_editable: "It already went out, so it can't be edited.",
  roadmap_notify_rate_limited: "Hosts were told about a roadmap change less than a minute ago. Try again in a minute.",
  no_published_roadmap: "Publish at least one roadmap card first.",
  campaign_not_reschedulable: "This email already started sending, so it can't be changed.",
  not_authorized_or_not_found: "Couldn't retry this one. It may be gone, or you may not have access to it.",
  not_authorized: "Only someone with access to this screen can do this.",
  not_found: "It isn't there any more. Reload to see the latest.",
});

const CODES = Object.keys(COMMUNICATIONS_ERROR_COPY);

/** The server code inside an error, or null. */
export function communicationsErrorCode(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.details || ""}`;
  return CODES.find((code) => new RegExp(`\\b${code}\\b`).test(text)) || null;
}

/**
 * Plain words for an error, with its code in brackets. A CommunicationsError
 * already carries those words, so it is returned as is: never worded twice
 * (tester P2-3).
 */
export function communicationsErrorMessage(error, fallback = "The server didn't accept that.") {
  if (error instanceof CommunicationsError) return error.message;
  const code = communicationsErrorCode(error);
  if (code) return `${COMMUNICATIONS_ERROR_COPY[code]} (${code})`;
  const raw = String(error?.message || "").trim();
  // No answer at all (each browser words it its own way), or the database gave up waiting.
  if (/failed to fetch|networkerror|load failed/i.test(raw)) return "The server didn't answer. Check your connection and try again.";
  if (error?.code === "57014") return "The server took too long. Try again in a moment. (57014)";
  const sqlstate = typeof error?.code === "string" && error.code ? ` (${error.code})` : "";
  return raw ? `${fallback} ${raw}${sqlstate}` : `${fallback}${sqlstate}`;
}

/** An Error that carries the server code, for services to throw. */
export class CommunicationsError extends Error {
  constructor(error) {
    super(communicationsErrorMessage(error));
    this.name = "CommunicationsError";
    this.code = communicationsErrorCode(error) || error?.code || null;
    // The server's own error, untouched (for logs and for a code check).
    this.raw = error;
  }
}
