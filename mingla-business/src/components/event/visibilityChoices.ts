/**
 * #4557 — who can see an event: the three choices and what each one means, as
 * the event and RSVP screens' visibility sheet shows them. The words are the
 * Settings step's (CreatorStep6Settings) and the RSVP setup step's
 * (RsvpStep5Setup). They are not imported from those steps because each step is
 * its own on-demand web chunk: a module shared by two chunks is hoisted into
 * the eager boot chunk, past its size limit. issue_4557_visibility_row
 * .implementor.test.tsx pins this file equal to both steps, so they cannot drift.
 * Pure: no React Native imports.
 */

import type { DraftEventVisibility } from "../../store/draftEventStore";

export const VISIBILITY_OPTIONS: ReadonlyArray<{
  id: DraftEventVisibility;
  label: string;
}> = [
  { id: "public", label: "Anyone can find it" },
  { id: "unlisted", label: "Only people with the link" },
  { id: "private", label: "Guest list only" },
];

export const VISIBILITY_HELPERS: Record<DraftEventVisibility, string> = {
  public: "On your brand page and open to anyone.",
  unlisted: "Off your brand page. Anyone with the link can open it.",
  private: "Only guests you add can get in.",
};

/** RsvpStep5Setup's "Who can see it" words for Only people with the link and Guest list only. */
export const RSVP_DISCOVERY_UNAVAILABLE: Readonly<
  Record<Exclude<DraftEventVisibility, "public">, string>
> = {
  unlisted: "Off your brand page and the Mingla feed.",
  private: "Off your brand page and the Mingla feed.",
};

/**
 * ORCH-1355 C-3 — RsvpStep5Setup's rule, as ONE patch: only a Public RSVP can be
 * on the discovery feed, so choosing Unlisted or Private saves `rsvpDiscoverable`
 * off in the same write. The server forces it off only for Private.
 */
export function rsvpVisibilityPatch(
  visibility: DraftEventVisibility,
): { visibility: DraftEventVisibility; rsvpDiscoverable?: false } {
  return visibility === "public"
    ? { visibility }
    : { visibility, rsvpDiscoverable: false };
}
