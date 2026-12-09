/**
 * Who can see an event: the three choices and what each one means. One owner
 * for the Settings step of the event creator (CreatorStep6Settings), the RSVP
 * setup step (RsvpStep5Setup) and the event / RSVP screens' visibility row and
 * sheet (#4557). Pure: no React Native imports.
 */

import type { DraftEventVisibility } from "../../store/draftEventStore";

export const VISIBILITY_OPTIONS: ReadonlyArray<{
  id: DraftEventVisibility;
  label: string;
}> = [
  { id: "public", label: "Public" },
  { id: "unlisted", label: "Unlisted" },
  { id: "private", label: "Private" },
];

export const VISIBILITY_HELPERS: Record<DraftEventVisibility, string> = {
  public: "Anyone on Mingla can find this event. The link is shareable.",
  unlisted: "Only people with the direct link can see this event.",
  private:
    "Hidden from search and discovery — only invited guests can buy tickets.",
};

/**
 * Under Unlisted or Private an RSVP is never on the brand page or the discovery
 * feed (see RsvpStep5Setup's "Who can find this").
 */
export const RSVP_DISCOVERY_UNAVAILABLE: Readonly<
  Record<Exclude<DraftEventVisibility, "public">, string>
> = {
  unlisted:
    "Unlisted RSVPs are link-only, so they stay off your brand page and Mingla's discovery feed.",
  private:
    "Private RSVPs stay off your brand page and Mingla's discovery feed.",
};

/**
 * ORCH-1355 C-3 — the RSVP rule, as ONE patch: only a Public RSVP can be on the
 * discovery feed, so choosing Unlisted or Private saves `rsvpDiscoverable` off
 * in the same write. The server forces it off only for Private.
 */
export function rsvpVisibilityPatch(
  visibility: DraftEventVisibility,
): { visibility: DraftEventVisibility; rsvpDiscoverable?: false } {
  return visibility === "public"
    ? { visibility }
    : { visibility, rsvpDiscoverable: false };
}
