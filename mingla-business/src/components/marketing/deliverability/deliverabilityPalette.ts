/**
 * #4962 — colours for the inbox-safe-campaigns surfaces, light and dark.
 *
 * Dark values are `color.*`; light values are `color.paperUi` / `color.onPaper`
 * (#4764). Warning is yellow, never red: it is advice, not an error. The pause
 * banner uses an opaque fill in dark (and on Android), per
 * ANDROID_GLASS_USES_OPAQUE_FALLBACK. Every value is a designSystem token
 * (I-HOST-CHROME-TOKENS-ONLY); the hold fill, track and tile on paper live in
 * `color.paperUi`, the dark track in `color.fill.progressTrack`.
 */
import { Platform } from "react-native";

import { color } from "../../../constants/designSystem";
import { useHostShellTheme, type HostScheme } from "../../../hooks/useHostTheme";

export interface DeliverabilityPalette {
  scheme: HostScheme;
  text1: string;
  text2: string;
  text3: string;
  line: string;
  lineStrong: string;
  /** Quiet surface for stat cells and list cards. */
  cellFill: string;
  warnFill: string;
  warnLine: string;
  warnTitle: string;
  warnText: string;
  warnAction: string;
  /** The pause banner's opaque fill. */
  holdFill: string;
  primaryFill: string;
  primaryText: string;
  progressTrack: string;
  progressFill: string;
  tileFill: string;
}

export const DARK_PALETTE: DeliverabilityPalette = {
  scheme: "dark",
  text1: color.text1,
  text2: color.text2,
  text3: color.text3,
  line: color.line,
  lineStrong: color.lineStrong,
  cellFill: color.fill.inset,
  warnFill: Platform.OS === "android" ? color.solidTint.warning : color.warningTint,
  warnLine: color.warningLine,
  warnTitle: color.warningText,
  warnText: color.text2,
  warnAction: color.text1,
  holdFill: color.solidTint.warning,
  primaryFill: color.paper,
  primaryText: color.ink,
  progressTrack: color.fill.progressTrack,
  progressFill: color.text1,
  tileFill: color.fill.tile,
};

export const LIGHT_PALETTE: DeliverabilityPalette = {
  scheme: "light",
  text1: color.paperUi.text1,
  text2: color.paperUi.text2,
  text3: color.paperUi.text3,
  line: color.paperUi.line,
  lineStrong: color.paperUi.line,
  cellFill: color.paperUi.card,
  warnFill: color.onPaper.warningFill,
  warnLine: color.onPaper.warningLine,
  warnTitle: color.onPaper.warningTitle,
  warnText: color.onPaper.warningText,
  warnAction: color.onPaper.warningAction,
  holdFill: color.paperUi.holdFill,
  primaryFill: color.paperUi.text1,
  primaryText: color.paperUi.card,
  progressTrack: color.paperUi.track,
  progressFill: color.paperUi.text1,
  tileFill: color.paperUi.tile,
};

export const paletteFor = (scheme: HostScheme): DeliverabilityPalette =>
  scheme === "light" ? LIGHT_PALETTE : DARK_PALETTE;

/**
 * [TRANSITIONAL] Exit condition: the Marketing pages get their own light/dark
 * phase. Until then every Marketing page paints the dark design-system tokens
 * on every platform, so these cards default to the same shell theme (a light
 * card must never sit on a dark page). Both palettes are complete and tested;
 * pass `scheme` (or swap the default to `useHostTheme().scheme`) the moment the
 * surrounding page follows the device.
 */
export function useDeliverabilityPalette(force?: HostScheme): DeliverabilityPalette {
  const shell = useHostShellTheme();
  return paletteFor(force ?? shell.scheme);
}
