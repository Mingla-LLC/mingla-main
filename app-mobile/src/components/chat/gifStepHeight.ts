/**
 * #4969: the attach sheet's GIF step height: about 55% of the window (design C),
 * clamped to the room left between the chat header and the composer so the
 * step's header, back button and search field never leave the screen when the
 * keyboard is open. Pure so a test can pin it.
 */
export function gifStepHeight(windowHeight: number, availableHeight?: number): number {
  const wanted = Math.round(windowHeight * 0.55);
  if (availableHeight === undefined || !Number.isFinite(availableHeight)) return wanted;
  return Math.max(0, Math.min(wanted, Math.floor(availableHeight)));
}
