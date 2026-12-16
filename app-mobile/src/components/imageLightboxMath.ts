// issue #4921 — the pure rules behind ImageLightbox's zoom and swipe-down.
// Import-free so they are provable without a renderer or a gesture system.
//
// EVERY function here is a 'worklet' (issue #4921 P0-2). ImageLightbox calls them
// from gesture-handler callbacks that run on the UI thread (Reanimated). A plain
// JS function called there throws inside the worklet, and an error thrown from a
// gesture worklet aborts the app (SIGABRT: swipe-down-to-close crashed Explorer
// 2 of 2 times). The directive is a no-op string when these run as plain JS
// (tests, the JS thread), so the same rules serve both.

export const LIGHTBOX_MIN_ZOOM = 1;
export const LIGHTBOX_MAX_ZOOM = 4;
export const LIGHTBOX_DOUBLE_TAP_ZOOM = 2.5;
/** A swipe down closes past this distance (points) or this speed (points/second). */
export const LIGHTBOX_DISMISS_DISTANCE = 120;
export const LIGHTBOX_DISMISS_VELOCITY = 800;
/** The black behind the photo fades from 1 to this over the drag. */
export const LIGHTBOX_DRAG_FADE_FLOOR = 0.3;
export const LIGHTBOX_DRAG_FADE_DISTANCE = 300;

export function clampLightboxZoom(scale: number): number {
  'worklet';
  if (!(scale > LIGHTBOX_MIN_ZOOM)) return LIGHTBOX_MIN_ZOOM;
  return scale > LIGHTBOX_MAX_ZOOM ? LIGHTBOX_MAX_ZOOM : scale;
}

/** Double-tap toggles 1x and 2.5x. */
export function nextLightboxDoubleTapZoom(current: number): number {
  'worklet';
  return current > LIGHTBOX_MIN_ZOOM ? LIGHTBOX_MIN_ZOOM : LIGHTBOX_DOUBLE_TAP_ZOOM;
}

/** Swipe-down to close works only at 1x. Zoomed, a drag moves around the photo. */
export function lightboxDismissEnabled(zoom: number): boolean {
  'worklet';
  return !(zoom > LIGHTBOX_MIN_ZOOM);
}

/** Paging between photos is off while a photo is zoomed above 1x. */
export function lightboxPagingEnabled(zoom: number): boolean {
  'worklet';
  return !(zoom > LIGHTBOX_MIN_ZOOM);
}

export function shouldDismissLightbox(input: {
  translationY: number;
  velocityY: number;
  zoom: number;
}): boolean {
  'worklet';
  if (!lightboxDismissEnabled(input.zoom)) return false;
  return (
    input.translationY > LIGHTBOX_DISMISS_DISTANCE ||
    input.velocityY > LIGHTBOX_DISMISS_VELOCITY
  );
}

/** How far the black behind the photo has faded for a drag of `dragY` points (1 -> 0.3). */
export function lightboxBackdropOpacity(dragY: number): number {
  'worklet';
  const y = dragY > 0 ? dragY : 0;
  const t = y / LIGHTBOX_DRAG_FADE_DISTANCE;
  if (t >= 1) return LIGHTBOX_DRAG_FADE_FLOOR;
  return 1 - t * (1 - LIGHTBOX_DRAG_FADE_FLOOR);
}

/** Pan limits while zoomed: half of the extra size the zoom adds on each axis. */
export function lightboxPanLimit(size: number, scale: number): number {
  'worklet';
  return scale > 1 ? (size * (scale - 1)) / 2 : 0;
}
