// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 SC-22 gate — on iOS a horizontal swipe on the expanded sheet's cover
// never paged (8+ idb and Maestro swipes), while the same swipe paged the photo
// viewer. Root cause: the swipe was a JS PanResponder. The gorhom sheet moves
// through react-native-gesture-handler (a content Pan with no activation offsets,
// plus a Native gesture on its scroll view). The native Pan activates after a few
// points of any movement, before the PanResponder's 16 pt claim, and gesture-
// handler then cancels the JS touch; a responder cannot refuse a native cancel.
//
// The fix: HeroSwipeSurface is an RNGH Pan (activeOffsetX ±16, failOffsetY ±10)
// that BLOCKS the sheet's content Pan (read from gorhom's own draggable context,
// the one BottomSheetScrollView uses), so the sheet waits for the swipe to fail.
// A vertical drag fails it after 10 pt and the sheet moves as before (SC-23).
//
// {"invariant":"I-4921-HERO-SWIPE-COORDINATES-WITH-SHEET","issue":4921,"status":"ACTIVE","enforced_by":["this test"]}
//
// FAILS-ON-REVERT: bring back PanResponder, drop blocksExternalGesture, or read
// the context from anywhere but gorhom's gesture module -> the gates fail.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_hero_swipe_gesture_handler.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  HERO_CLAIM_DX,
  HERO_DECLINE_DY,
  heroSwipeIntent,
} from "../offeringHeroSequence.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const exists = (rel: string): boolean => {
  try {
    Deno.statSync(new URL(rel, import.meta.url));
    return true;
  } catch {
    return false;
  }
};
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`])\/\/.*$/gm, "$1");

const SURFACE = "../../../app-mobile/src/components/offering/HeroSwipeSurface.tsx";
const GORHOM = "../../../app-mobile/node_modules/@gorhom/bottom-sheet/src/";

Deno.test("the surface is a gesture-handler Pan, never a JS responder", () => {
  const src = strip(read(SURFACE));
  assert(!/PanResponder/.test(src), "PanResponder loses every swipe to the sheet's native Pan");
  assert(/from 'react-native-gesture-handler'/.test(src));
  assert(/<GestureDetector gesture=\{gesture\}>/.test(src));
  assert(/const gesture = Gesture\.Race\(pan, tap\);/.test(src), "a tap and the swipe race; the pan never waits for a tap");
});

Deno.test("SC-22/SC-23: the swipe blocks the sheet's content Pan, read from gorhom's own draggable context", () => {
  const src = strip(read(SURFACE));
  assert(/require\('@gorhom\/bottom-sheet\/src\/contexts\/gesture'\)/.test(src), "same module gorhom's index loads");
  assert(/gorhomGestureContexts\.BottomSheetDraggableContext/.test(src));
  assert(/React\.useContext\(SheetDraggableContext\)/.test(src));
  assert(/if \(isGesture\(sheetDraggable\)\) pan = pan\.blocksExternalGesture\(sheetDraggable\);/.test(src),
    "the sheet waits for the swipe to fail");
  // Never the other way round: simultaneous would move the sheet during a sideways swipe.
  assert(!/simultaneousWithExternalGesture/.test(src));
});

Deno.test("the native thresholds are the heroSwipeIntent rule (16 pt sideways, 10 pt vertical)", () => {
  const src = strip(read(SURFACE));
  assert(/\.activeOffsetX\(\[-HERO_CLAIM_DX, HERO_CLAIM_DX\]\)/.test(src));
  assert(/\.failOffsetY\(\[-HERO_DECLINE_DY, HERO_DECLINE_DY\]\)/.test(src));
  assertEquals([HERO_CLAIM_DX, HERO_DECLINE_DY], [16, 10]);
  assertEquals(heroSwipeIntent({ dx: HERO_CLAIM_DX, dy: 0 }), "claim");
  assertEquals(heroSwipeIntent({ dx: 0, dy: HERO_DECLINE_DY + 1 }), "decline");
});

Deno.test("callbacks run on the JS thread (no worklet that could throw on the UI thread)", () => {
  const src = strip(read(SURFACE));
  assertEquals((src.match(/\.runOnJS\(true\)/g) ?? []).length, 2, "pan and tap");
  assert(!/'worklet'/.test(src) && !/from 'react-native-reanimated'/.test(src));
  // The release keeps the approved rule, settle and snap-back.
  assert(/heroSwipeDirection\(\{\s*translationX: event\.translationX,\s*velocityX: event\.velocityX,\s*width,\s*\}\)/.test(src));
  assert(/if \(!success\) \{\s*settleTo\(0\);/.test(src), "a cancelled swipe snaps back");
  assert(/\.onStart\(\(\) => \{\s*dragX\.stopAnimation\(\);/.test(src), "a new swipe catches a settling page");
});

// Pre-PR guard (always runs, no node_modules needed): the deep require is verified
// against gorhom 5.2.8 only. Any version change fails HERE, loudly, until someone
// re-checks src/contexts/gesture.ts and BottomSheetDraggableContext and updates this.
Deno.test("the gorhom deep require is pinned to the verified version and marked TRANSITIONAL", () => {
  const VERIFIED = "5.2.8";
  const pkg = JSON.parse(read("../../../app-mobile/package.json"));
  assertEquals(pkg.dependencies["@gorhom/bottom-sheet"], VERIFIED, "re-verify the deep require, then update VERIFIED");
  const lock = JSON.parse(read("../../../app-mobile/package-lock.json"));
  assertEquals(lock.packages["node_modules/@gorhom/bottom-sheet"].version, VERIFIED, "lockfile resolves another gorhom");
  const src = read(SURFACE);
  assert(/\[TRANSITIONAL\] #4921/.test(src), "the deep import carries its exit condition");
  assert(/@gorhom\/bottom-sheet 5\.2\.8/.test(src));
});

// Canary for gorhom upgrades: when app-mobile's node_modules is installed, the
// module path and the export must exist (the bundle would fail to resolve otherwise).
Deno.test({
  name: "gorhom still exposes the draggable context there, and its scrollables use the same one",
  ignore: !exists(`${GORHOM}contexts/gesture.ts`),
  fn: () => {
    const ctx = read(`${GORHOM}contexts/gesture.ts`);
    assert(/export const BottomSheetDraggableContext = createContext/.test(ctx));
    const draggable = read(`${GORHOM}components/bottomSheetDraggableView/BottomSheetDraggableView.tsx`);
    assert(/<BottomSheetDraggableContext\.Provider value=\{draggableGesture\}>/.test(draggable));
    const scrollable = read(`${GORHOM}components/bottomSheetScrollable/createBottomSheetScrollableComponent.tsx`);
    assert(/useContext\(BottomSheetDraggableContext\)/.test(scrollable));
    const pkg = JSON.parse(read("../../../app-mobile/node_modules/@gorhom/bottom-sheet/package.json"));
    assertEquals(pkg["react-native"], "src/index.ts", "Metro loads gorhom from src, so the context is the same module");
  },
});
