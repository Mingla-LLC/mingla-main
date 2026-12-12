/**
 * #4599 — what the native (`AriOrb.tsx`) and web (`AriOrb.web.tsx`) orbs
 * share: sizes, the seven states (design contract §5.1) and their colours.
 * A leaf module so neither platform file imports the other.
 */

import { ariPalette, color } from "../../constants/designSystem";

export type AriOrbSize = "xs" | "sm" | "md" | "lg" | "xl";

/**
 * §5.1 — idle (at rest), listen (sent, not yet accepted), think (reasoning),
 * read (a lookup is running), revise (#4599: a check found a problem and Ari
 * is rewriting once), write (words streaming), done (settles once), error and
 * stopped.
 */
export type AriOrbState =
  | "idle"
  | "listen"
  | "think"
  | "read"
  | "revise"
  | "write"
  | "done"
  | "error"
  | "stopped";

/** #4599 revise — one counter-clockwise arc turn, inOut, repeats. */
export const ARI_ORB_REVISE_MS = 900;
/** Reduced motion: the revise arc stands still at 70 %. */
export const ARI_ORB_REVISE_STATIC_OPACITY = 0.7;

/** Orb diameter per size, in px. Exported so a caller that must reason about
 *  the orb's footprint reads these numbers rather than copying them. */
export const SIZE_PX: Record<AriOrbSize, number> = {
  xs: 16,
  sm: 24,
  md: 32,
  lg: 72,
  xl: 112,
};

/** How far the halo extends PAST the orb diameter on every side, in px — so
 *  the ink is `SIZE_PX + HALO_MULT_PX * 2` and overflows the layout box by
 *  `HALO_MULT_PX` on each edge. Exported for the same reason. */
export const HALO_MULT_PX: Record<AriOrbSize, number> = {
  xs: 2,
  sm: 3,
  md: 4,
  lg: 7,
  xl: 10,
};

/** §5.1 spoken label per state (used only when the orb is not decorative). */
export const ARI_ORB_STATE_LABEL: Record<AriOrbState, string> = {
  idle: "Ari",
  listen: "Sending",
  think: "Thinking",
  read: "Looking something up",
  revise: "Fixing a detail",
  write: "Writing",
  done: "Answered",
  error: "Something went wrong",
  stopped: "Stopped",
};

/** §5.1 — rings and core change colour for error and stopped only. */
export function ariOrbColors(state: AriOrbState): {
  ring: string;
  core: string;
  coreRim: string;
} {
  if (state === "error") {
    return {
      ring: color.text4,
      core: color.errorText,
      coreRim: color.errorText,
    };
  }
  if (state === "stopped") {
    return { ring: color.text3, core: color.text3, coreRim: color.text3 };
  }
  return {
    ring: ariPalette.orb,
    core: ariPalette.orb,
    coreRim: ariPalette.orbCore,
  };
}

/** §6 row 20: when the noWord state dims the orb. */
export const ARI_ORB_DIM_OPACITY = 0.6;

export interface AriOrbProps {
  size?: AriOrbSize;
  /** §5.1 — the orb's state. Defaults to `idle`. */
  state?: AriOrbState;
  /** §5.2 noWord — the orb dims to 60 %. */
  dimmed?: boolean;
  accessibilityLabel?: string;
  /** When true, hides this orb from screen readers (use when an outer
   *  element already carries the speech role). */
  decorative?: boolean;
}
