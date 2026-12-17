// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 P0-2 — swiping down to close ImageLightbox crashed Explorer with
// SIGABRT (2 of 2 on iOS). The crash report shows a JS error thrown inside a
// Reanimated worklet run from a gesture-handler event
// (RNGestureHandler sendEvent -> ReanimatedModuleProxy::handleEvent ->
// WorkletEventHandler::process -> HermesRuntimeImpl::throwPendingError -> abort).
// Root cause: the gesture callbacks (worklets, UI thread) called the plain-JS
// helpers in imageLightboxMath.ts (lightboxBackdropOpacity on every swipe-down
// frame, shouldDismissLightbox on release, clampLightboxZoom, lightboxPanLimit,
// nextLightboxDoubleTapZoom). A non-worklet function cannot run on the UI thread.
//
// The viewer is shared by chat, support, the venue card and the stop photos, so
// this suite audits EVERY gesture callback in it: each direct call must be a
// worklet (a 'worklet' helper, a local worklet, or a Reanimated animation), and
// every JS-only call (onClose, onZoomChange, state setters) must go through runOnJS.
//
// MINGLA-INVARIANT: I-4921-LIGHTBOX-GESTURES-CALL-ONLY-WORKLETS | issue #4921 | the full-screen photo viewer's gesture handlers call only worklet helpers or runOnJS, never a plain JS function
//
// FAILS-ON-REVERT: delete the 'worklet' line from any imageLightboxMath helper ->
// "every helper is a worklet" fails; call onDismiss() or setZoomed() directly in a
// callback -> the audit fails.
//
// Run: deno test --allow-read --no-check app-mobile/src/components/__tests__/issue_4921_image_lightbox_worklets.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  clampLightboxZoom,
  lightboxBackdropOpacity,
  lightboxPanLimit,
  nextLightboxDoubleTapZoom,
  shouldDismissLightbox,
} from "../imageLightboxMath.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`])\/\/.*$/gm, "$1");

// The text between the paren at `open` and its matching close paren.
function balanced(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  throw new Error("unbalanced");
}

const math = strip(read("../imageLightboxMath.ts"));
const lightbox = strip(read("../ImageLightbox.tsx"));

// Names of the exported helpers whose body starts with the 'worklet' directive.
function workletHelpers(): { all: string[]; worklets: Set<string> } {
  const all = [...math.matchAll(/export function (\w+)\(/g)].map((m) => m[1]);
  const worklets = new Set(
    [...math.matchAll(/export function (\w+)\([\s\S]*?\)\s*:\s*[^{]+\{\s*'worklet';/g)].map((m) => m[1]),
  );
  return { all, worklets };
}

Deno.test("every imageLightboxMath helper is a worklet (its body starts with 'worklet')", () => {
  const { all, worklets } = workletHelpers();
  assert(all.length >= 7, `found ${all.length} helpers`);
  for (const name of all) assert(worklets.has(name), `${name} is not a worklet`);
});

Deno.test("the helpers still behave as plain JS (the directive is a no-op off the UI thread)", () => {
  assertEquals(clampLightboxZoom(9), 4);
  assertEquals(nextLightboxDoubleTapZoom(1), 2.5);
  assertEquals(lightboxBackdropOpacity(150), 0.65);
  assertEquals(lightboxPanLimit(100, 2), 50);
  assertEquals(shouldDismissLightbox({ translationY: 130, velocityY: 0, zoom: 1 }), true);
  assertEquals(shouldDismissLightbox({ translationY: 130, velocityY: 0, zoom: 2 }), false);
});

Deno.test("audit: every gesture callback calls only worklets, and JS-only work goes through runOnJS", () => {
  const { worklets } = workletHelpers();
  // Local worklets in ImageLightbox (e.g. `settle`).
  const localWorklets = new Set(
    [...lightbox.matchAll(/const (\w+) = \([^)]*\)(?:\s*:\s*[^=]+)?\s*=>\s*\{\s*'worklet';/g)].map((m) => m[1]),
  );
  assert(localWorklets.has("settle"), "settle is a local worklet");
  const reanimated = new Set(["withTiming", "withSpring", "withDecay", "withDelay", "withSequence", "runOnJS"]);
  const allowed = new Set([...worklets, ...localWorklets, ...reanimated]);

  const callbacks = [...lightbox.matchAll(/\.(onBegin|onStart|onUpdate|onChange|onEnd|onFinalize|onTouchesDown|onTouchesMove|onTouchesUp|onTouchesCancelled)\(/g)];
  assert(callbacks.length >= 6, `found ${callbacks.length} gesture callbacks`);
  const jsOnly = ["onClose", "onDismiss", "onZoomChange", "setZoomed", "setCurrentIndex", "setReduceMotion", "goTo", "pageLabel"];
  for (const m of callbacks) {
    const body = balanced(lightbox, m.index! + m[0].length - 1);
    // Direct calls: an identifier followed by "(", not a method (no "." before it).
    for (const call of body.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = call[1];
      if (name === "if" || name === "return" || name === "function") continue;
      assert(allowed.has(name), `${m[1]} calls ${name}(), which is not a worklet`);
    }
    for (const name of jsOnly) {
      assert(!new RegExp(`(?<![\\w.$(])${name}\\s*\\(`).test(body), `${m[1]} calls ${name} directly (needs runOnJS)`);
    }
  }
  // The two JS hand-offs exist.
  assert(/runOnJS\(onZoomChange\)\(/.test(lightbox), "zoom state goes back through runOnJS");
  assert(/runOnJS\(onDismiss\)\(\)/.test(lightbox), "close goes back through runOnJS");
});
