// issue #4420 / #3281 — where the phone glass header turns solid.
//
// The header over an offering cover shows frosted circles while the cover is
// on screen and turns solid (page-colour band, plain icons, the title) once
// the cover has scrolled away. ParallaxCoverShell (Host and buyer web) and
// the Explorer offering screens (#3281) read this one rule.
//
// Pure: no React, no React Native, so Deno can test it.

/** The solid point when the cover has not been measured yet. */
export const PREMIUM_SOLID_FALLBACK_AT = 300;
/** The solid point never comes earlier than this on a short cover. */
export const PREMIUM_SOLID_MIN_AT = 120;

/**
 * #4490 W3 fix 4 (W3-N34a) — where the phone header band is fully solid: its
 * usual point (the cover has scrolled away), or the end of the page when the
 * page cannot scroll that far, so the band is never left mid-fade with the
 * cover's title reading through the compact title. A page that cannot scroll
 * at all keeps the usual point (the band never shows).
 */
export function premiumSolidThreshold(args: { base: number; maxScroll: number | null }): number {
  if (args.maxScroll === null || args.maxScroll <= 0) return args.base;
  return Math.min(args.base, Math.max(1, args.maxScroll - 2));
}

/**
 * The usual point: the cover (its flow spacer) minus the sheet's seam and the
 * header itself. 0 = not measured yet.
 */
export function premiumSolidBase(args: {
  coverHeight: number;
  seam: number;
  headerHeight: number;
}): number {
  return args.coverHeight > 0
    ? Math.max(PREMIUM_SOLID_MIN_AT, args.coverHeight - args.seam - args.headerHeight)
    : PREMIUM_SOLID_FALLBACK_AT;
}

/** The phone solid point from the measured cover, viewport and content (0 = unknown). */
export function premiumPhoneSolidAt(args: {
  coverHeight: number;
  seam: number;
  headerHeight: number;
  viewportHeight: number;
  contentHeight: number;
}): number {
  return premiumSolidThreshold({
    base: premiumSolidBase(args),
    maxScroll:
      args.viewportHeight > 0 && args.contentHeight > 0
        ? args.contentHeight - args.viewportHeight
        : null,
  });
}

/**
 * The header's next solid state for a scroll offset, or null when it does not
 * change, so a caller flips its state once per crossing. Solid strictly past
 * the threshold.
 */
export function premiumSolidChange(current: boolean, y: number, threshold: number): boolean | null {
  const next = y > threshold;
  return next === current ? null : next;
}
