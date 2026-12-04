/**
 * #3729 — the Host floor editor's gesture contract (spec §6), Business only.
 * The shared renderer stays gesture-free; FloorMap wraps each table with
 * these.
 *
 *  1. The page always scrolls: no table, landmark or map surface claims a
 *     one-finger move unless a table was lifted by a long press in Arrange.
 *  2. Arrange is an explicit toggle, off when the editor opens.
 *  3. In Arrange on touch, a table lifts only after a 300 ms hold with under
 *     8 px of movement; a move before that is a page scroll. Once lifted, the
 *     drag owns the finger until release (the only time it won't hand back).
 *  4. Pinch and two-finger pan act on the map only, clamped 1x-3x.
 *  5. Web: `touch-action: pan-y` on tables and the editor map (never `none`);
 *     a mouse drags straight away (desktop, unchanged).
 *
 * MINGLA-INVARIANT: I-3729-FLOOR-PAGE-SCROLLS | issue #3729 | on the Host floor editor a one-finger move that starts on a table, a landmark or the room scrolls the page; a table moves only in Arrange mode after a 300 ms hold (touch) or a mouse drag; no table gets touch-action none and no gesture refuses to hand back before a lift. Enforced by floorGestures.issue3729.implementor.test.ts.
 */

export const LIFT_HOLD_MS = 300;
export const LIFT_SLOP_PX = 8;
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.5;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
}

/** The fewest RNGH builder methods the contract needs (a fake in tests). */
export interface PanEventLike {
  translationX: number;
  translationY: number;
}
export interface GestureChain {
  runOnJS(on: boolean): GestureChain;
  maxPointers(n: number): GestureChain;
  minPointers(n: number): GestureChain;
  activateAfterLongPress(ms: number): GestureChain;
  shouldCancelWhenOutside(on: boolean): GestureChain;
  onStart(cb: () => void): GestureChain;
  onUpdate(cb: (e: PanEventLike) => void): GestureChain;
  onEnd(cb: (e: PanEventLike) => void): GestureChain;
  onFinalize(cb: (e: unknown, success: boolean) => void): GestureChain;
}
export interface PinchChain {
  runOnJS(on: boolean): PinchChain;
  onUpdate(cb: (e: { scale: number }) => void): PinchChain;
  onEnd(cb: () => void): PinchChain;
}

export interface GestureApi<C extends GestureChain = GestureChain, P extends PinchChain = PinchChain, S = unknown> {
  Pan(): C;
  Pinch(): P;
  Simultaneous(a: C | P, b: C | P): S;
}

export interface LiftHandlers {
  onLift: () => void;
  onMove: (dx: number, dy: number) => void;
  onDrop: (dx: number, dy: number) => void;
  onCancel: () => void;
}

/**
 * Arrange mode, native: one finger, held for 300 ms, then drags. Before the
 * hold completes the gesture is not active, so the page's scroll view keeps
 * the finger.
 */
export function tableLiftGesture<C extends GestureChain>(G: GestureApi<C, PinchChain, unknown>, h: LiftHandlers): C {
  let lifted = false;
  // RNGH builders configure in place (each call returns the same gesture).
  const gesture = G.Pan();
  gesture
    .runOnJS(true)
    .maxPointers(1)
    .activateAfterLongPress(LIFT_HOLD_MS)
    .shouldCancelWhenOutside(false)
    .onStart(() => {
      lifted = true;
      h.onLift();
    })
    .onUpdate((e) => {
      if (lifted) h.onMove(e.translationX, e.translationY);
    })
    .onEnd((e) => {
      if (lifted) h.onDrop(e.translationX, e.translationY);
      lifted = false;
    })
    .onFinalize((_e, success) => {
      if (!success && lifted) h.onCancel();
      lifted = false;
    });
  return gesture;
}

export interface ZoomHandlers {
  onPinch: (scale: number) => void;
  onPinchEnd: () => void;
  onPan: (dx: number, dy: number) => void;
  onPanEnd: () => void;
}

/** Pinch and two-finger pan on the map only (any mode). One finger never matches. */
export function mapZoomGesture<C extends GestureChain, P extends PinchChain, S>(G: GestureApi<C, P, S>, h: ZoomHandlers): S {
  const pinch = G.Pinch();
  pinch
    .runOnJS(true)
    .onUpdate((e) => h.onPinch(e.scale))
    .onEnd(() => h.onPinchEnd());
  const pan = G.Pan();
  pan
    .runOnJS(true)
    .minPointers(2)
    .onUpdate((e) => h.onPan(e.translationX, e.translationY))
    .onEnd(() => h.onPanEnd());
  return G.Simultaneous(pinch, pan);
}

/** Web: the CSS touch-action for tables, landmarks and the editor map. Never "none". */
export function webTouchAction(): "pan-y" {
  return "pan-y";
}

/**
 * Web pointer down on a table:
 *  - mouse or pen: drag straight away (desktop, as before #3729);
 *  - touch in Arrange: wait for the 300 ms hold;
 *  - touch outside Arrange: leave it to the page (scroll / tap).
 */
export function webPointerStart(pointerType: string, arrange: boolean): "drag-now" | "hold" | "ignore" {
  if (pointerType === "mouse" || pointerType === "pen") return "drag-now";
  return arrange ? "hold" : "ignore";
}

/** A touch that moves more than the slop before the hold is a scroll, not a lift. */
export function movedPastSlop(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > LIFT_SLOP_PX;
}
