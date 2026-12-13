/**
 * #4557 — the words and rules of the "who can see it" row on the event and RSVP
 * screens. Pure, and imported only by the on-demand OfferingVisibilityControl
 * chunk, so none of it is in the web boot chunk.
 */

import type { DraftEventVisibility } from "../../store/draftEventStore";
import type { IconName } from "../ui/Icon";

export interface VisibilityRowWords {
  label: string;
  line: string;
  icon: IconName;
}

/** Exact words from the approved design (#4557 / #4828 contract). */
export const VISIBILITY_ROW: Record<DraftEventVisibility, VisibilityRowWords> = {
  public: { label: "Anyone can find it", line: "On your brand page and open to anyone.", icon: "globe" },
  unlisted: { label: "Only people with the link", line: "Off your brand page. Anyone with the link can open it.", icon: "link" },
  private: { label: "Guest list only", line: "Only guests you add can get in.", icon: "shield" },
};

export const VISIBILITY_SHEET_TITLE = "Who can see this event";

/**
 * Both servers keep a 10 to 200 character reason for an edit (the event leg in
 * its audit row, the RSVP leg in the edit record). A change of who can see an
 * event is never a material change, so guests are not alerted.
 */
export const VISIBILITY_SAVE_REASON = "Changed who can see it from the event screen.";

/** "Who can see it: Only people with the link. Off your brand page. Anyone with the link can open it. Double-tap to change." */
export function visibilityRowAccessibilityLabel(
  visibility: DraftEventVisibility,
  tappable: boolean,
): string {
  const words = VISIBILITY_ROW[visibility];
  return `Who can see it: ${words.label}. ${words.line}${tappable ? " Double-tap to change." : ""}`;
}

export type VisibilityRowMode = "hidden" | "readonly" | "tappable";

/**
 * Drafts show no row (nobody can see them yet). Past and cancelled events, and
 * people who cannot edit the event, see the row without the arrow: changing who
 * can see a finished event does nothing, and a tap that does nothing is never
 * offered.
 */
export function visibilityRowMode(input: {
  published: boolean;
  phase: "live" | "upcoming" | "past";
  canEdit: boolean;
}): VisibilityRowMode {
  if (!input.published) return "hidden";
  if (input.phase === "past" || !input.canEdit) return "readonly";
  return "tappable";
}
