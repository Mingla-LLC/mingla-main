/**
 * #4764 Phase 1 — which sign-in layout a window gets. Pure, so every device
 * size in the contract is a unit test.
 *
 * Decided by window size only, never by device name or fold posture: a
 * foldable, a tablet in split view and a resized browser all just report a
 * size. (Fold posture detection would need a native module and a store build;
 * the size rules already give a half-open fold a sensible layout.)
 *
 *  - phone           upright phone: full-screen video, logo and line centred,
 *                    choices at the bottom.
 *  - phoneLandscape  phone on its side (short and wide): compact split.
 *  - tabletPortrait  upright tablet or open foldable: video on top, solid panel
 *                    below.
 *  - wide            wider than tall and roomy: video on the left, solid panel
 *                    on the right at 40% of the width, 340 to 560 (F1: the old
 *                    fixed 560 left ~210 px for the headline on a tablet).
 */
export type WelcomeLayoutKind = "phone" | "phoneLandscape" | "tabletPortrait" | "wide";

export type WelcomeLayout = {
  kind: WelcomeLayoutKind;
  /** Width of the solid panel for the split layouts; 0 when there is none. */
  panelWidth: number;
  /** The video area the headline sits on. */
  mediaWidth: number;
  /** Headline size: grows with the video area, 22 to 46. */
  headlineSize: number;
  /** Short windows (under 700 tall) get tighter spacing. */
  compact: boolean;
};

export const PANEL_MIN_WIDTH = 340;
export const PANEL_MAX_WIDTH = 560;
export const PANEL_SHARE = 0.4;
/** A landscape window shorter than this is a phone on its side. */
export const PHONE_LANDSCAPE_MAX_HEIGHT = 500;
/** A landscape window at least this wide gets the side-by-side split. */
export const WIDE_MIN_WIDTH = 700;
/** An upright window at least this wide is a tablet or an open foldable. */
export const TABLET_MIN_WIDTH = 600;
export const COMPACT_MAX_HEIGHT = 700;
export const HEADLINE_MIN = 22;
export const HEADLINE_MAX = 46;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const splitPanelWidth = (windowWidth: number): number =>
  clamp(Math.round(windowWidth * PANEL_SHARE), PANEL_MIN_WIDTH, PANEL_MAX_WIDTH);

export const headlineSizeFor = (mediaWidth: number): number =>
  clamp(Math.round(mediaWidth / 15), HEADLINE_MIN, HEADLINE_MAX);

export function pickWelcomeLayout(size: { width: number; height: number }): WelcomeLayout {
  const width = Math.max(0, size.width);
  const height = Math.max(0, size.height);
  const landscape = width > height;
  const compact = height < COMPACT_MAX_HEIGHT;

  let kind: WelcomeLayoutKind;
  if (landscape && height < PHONE_LANDSCAPE_MAX_HEIGHT) kind = "phoneLandscape";
  else if (landscape && width >= WIDE_MIN_WIDTH) kind = "wide";
  else if (!landscape && width >= TABLET_MIN_WIDTH) kind = "tabletPortrait";
  else kind = "phone";

  const split = kind === "wide" || kind === "phoneLandscape";
  const panelWidth = split ? splitPanelWidth(width) : 0;
  const mediaWidth = split ? Math.max(0, width - panelWidth) : width;
  return { kind, panelWidth, mediaWidth, headlineSize: headlineSizeFor(mediaWidth), compact };
}
