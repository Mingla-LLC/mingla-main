/**
 * The words for a rule a live event's edit broke, shared by the editor's save
 * and by "Refund all & change", which asks the server first (issue #3281,
 * bundle 7c). Null when the code isn't one of these: the caller has its own
 * words for schedule refusals and for codes nobody has mapped.
 */
import { describeReportedError } from "./paidPublishGuards";

const RULES: ReadonlyArray<readonly [codes: readonly string[], copy: string]> = [
  [
    ["tax_registration_required"],
    "Set up an active tax registration in Brand > Payments before passing tax to buyers.",
  ],
  [
    ["ticket_change_with_sales", "ticket_delete_with_sales"],
    "Refund affected buyers before changing or removing that ticket.",
  ],
  [["city_required"], "Pick the venue address from the suggestions so we have a city."],
  [["party_types_required"], "Pick at least one event type before saving."],
  [
    ["party_types_not_canonical", "vibe_tags_not_canonical", "music_genres_not_canonical"],
    "One of the selected tags is no longer supported. Pick again.",
  ],
  [["event_date_dst_invalid"], "That local time doesn't exist or occurs twice. Pick another time."],
  [["event_date_duplicate"], "Two of the dates have the same day and time. Change or remove one."],
  [["event_date_required"], "Set the event date before saving."],
  [["event_end_must_differ_from_start"], "End time must differ from start time."],
  [["insufficient_event_permission"], "You don't have permission to edit this event."],
  [
    ["event_not_editable_status", "event_deleted"],
    "This event can't be edited — it may be ended or cancelled.",
  ],
];

export const liveEditRuleCopy = (code: string, online: boolean): string | null => {
  // issue #2333 — an online event has no address field, so "pick the venue
  // address" would be a dead end. Only a legacy online row whose format is
  // missing on the server still gets here. #4677 A — no code on screen.
  if (online && code.includes("city_required")) {
    return describeReportedError({
      cause: code,
      code: "city_required",
      screen: "event_live_edit",
      fallback: "This online event can't be updated right now.",
    });
  }
  return RULES.find(([codes]) => codes.some((c) => code.includes(c)))?.[1] ?? null;
};
