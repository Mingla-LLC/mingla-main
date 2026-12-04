/**
 * #3729 — the colours one floor is drawn in. The renderer takes a
 * `FloorColors` object so it never reads an app's design tokens: guest maps
 * derive it from the venue's `ThemePalette` (below), the Host app builds it
 * from its own tokens (mingla-business `hostFloorColors`).
 */
import {
  inkWash,
  neutralControl,
  opaqueSurfaceColor,
  paletteIsDark,
  statusOn,
  themeTextAccent,
  type ThemePalette,
} from "@mingla/offering-rendering/themePalette";

export interface FloorColors {
  /** Behind the room. */
  page: string;
  roomFill: string;
  wall: string;
  grid: string;
  landmark: string;
  landmarkInk: string;
  /** A table's own fill when free. */
  tableFill: string;
  ink: string;
  inkMuted: string;
  /** Rings and fills for Free / Yours / Add to group. */
  accent: string;
  /** Text on an accent fill. */
  accentInk: string;
  /** Accent text on the room fill (names of chosen tables in lists). */
  accentText: string;
  /** Taken / staff-choose fill and its hatch. */
  muted: string;
  hatch: string;
  chair: string;
  chairFree: string;
  /** Host selection ring. */
  ring: string;
  /** Plates behind words (state pills, seat badges). */
  plate: string;
  plateBorder: string;
  /** Snap guides. */
  guide: string;
  live: { booked: string; bookedTint: string; seated: string; seatedTint: string; pending: string; pendingTint: string };
}

/** A guest map in the venue's own theme (light or dark). */
export function guestFloorColors(palette: ThemePalette): FloorColors {
  const dark = paletteIsDark(palette);
  const status = statusOn(palette);
  const surface = opaqueSurfaceColor(palette);
  return {
    page: palette.page,
    roomFill: surface,
    wall: neutralControl(palette),
    grid: inkWash(palette, 0.06),
    landmark: inkWash(palette, dark ? 0.1 : 0.06),
    landmarkInk: palette.secondaryText,
    tableFill: palette.page,
    ink: palette.primaryText,
    inkMuted: palette.secondaryText,
    accent: palette.accent,
    accentInk: palette.accentText,
    accentText: themeTextAccent(palette),
    muted: inkWash(palette, dark ? 0.16 : 0.1),
    hatch: inkWash(palette, dark ? 0.28 : 0.2),
    chair: inkWash(palette, dark ? 0.3 : 0.22),
    chairFree: palette.accent,
    ring: palette.primaryText,
    plate: surface,
    plateBorder: neutralControl(palette),
    guide: palette.accent,
    live: {
      booked: status.warning.text,
      bookedTint: status.warning.tint,
      seated: status.success.text,
      seatedTint: status.success.tint,
      pending: status.warning.text,
      pendingTint: status.warning.tint,
    },
  };
}
