// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 P1-1 (iOS, proven 3/3) — swiping back from the flyer to the video
// page left the cover BLACK while the player resumed and decoded underneath.
// Cause: on the swipe back, page 0 (a mounted view) had its transform SWAPPED from
// one Animated node (behindLeft = drag - width) to another (drag) in the same
// commit that reset `drag` to 0 from JS, right after `drag` had settled to +width
// on the NATIVE driver. iOS kept drawing page 0 at a stale off-screen translate;
// Android re-applied the value. Forward swipes never showed it because the new top
// page is a freshly mounted view, not a swapped one.
//
// The fix:
//  - page 0 is drawn through ONE stable node, drag + coverShift, for the pager's
//    whole life (no transform swap on a mounted view);
//  - coverShift = heroCoverPageShift(index, width) (0 when shown, -width behind),
//    reset with drag in the commit's layout effect, so drag + shift is continuous
//    across every commit (swipe back: +width + -width = 0);
//  - the settle is JS-driven, so the JS value every commit draws is the truth.
//
// MINGLA-INVARIANT: I-4921-ACTIVE-HERO-PAGE-RESTS-AT-ZERO | issue #4921 | the page the guest lands on in the cover pager settles at offset zero, so swiping back to the video never shows a black cover
// Every page change, either direction, by swipe or by row tap, ends with the
// active page at translateX 0.
//
// FAILS-ON-REVERT: restore the old pager (page 0 swapping between drag /
// behindLeft / 0) or the native-driven settle -> the source gates fail; change
// heroCoverPageShift -> the model fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_page_returns_to_rest.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { heroCoverPageShift, nextHeroIndex } from "../offeringHeroSequence.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`])\/\/.*$/gm, "$1");

const W = 390;
const COUNT = 3; // video, flyer, group shot (Afro Konpa today)

// The pager's drawing rules: page 0 = drag + coverShift; the shown photo page = drag.
type Pager = { index: number; drag: number; shift: number };
const coverX = (p: Pager): number => p.drag + p.shift;
const activeX = (p: Pager): number => (p.index === 0 ? coverX(p) : p.drag);
const mount = (): Pager => ({ index: 0, drag: 0, shift: heroCoverPageShift(0, W) });
// The commit's layout effect: drag spent, shift for the new index.
const commit = (p: Pager, index: number): Pager => ({ index, drag: 0, shift: heroCoverPageShift(index, W) });
// A swipe: the drag settles to -width (next) or +width (previous), then the index commits.
function swipe(p: Pager, direction: 1 | -1): { settled: Pager; committed: Pager } {
  const next = nextHeroIndex(p.index, COUNT, direction);
  const settled = { ...p, drag: direction === 1 ? -W : W };
  // the frame the new index first renders, before the layout effect: the shift is still the old one
  const rendered = { ...settled, index: next };
  return { settled: rendered, committed: commit(rendered, next) };
}

Deno.test("heroCoverPageShift: page 0 rests on screen when shown, one width left otherwise", () => {
  assertEquals(heroCoverPageShift(0, W), 0);
  assertEquals(heroCoverPageShift(1, W), -W);
  assertEquals(heroCoverPageShift(2, W), -W);
});

Deno.test("P1-1: the swipe back from the flyer leaves the video page at 0, before AND after the commit", () => {
  let p = mount();
  p = swipe(p, 1).committed; // video -> flyer
  assertEquals(p.index, 1);
  assertEquals(activeX(p), 0);
  const back = swipe(p, -1); // flyer -> video
  assertEquals(back.settled.index, 0);
  assertEquals(coverX(back.settled), 0, "continuous: +width drag + -width shift");
  assertEquals(activeX(back.committed), 0, "at rest after the commit");
});

Deno.test("every page change, either direction, by swipe or row tap, ends with the active page at 0", () => {
  let p = mount();
  for (const d of [1, 1, -1, -1, 1, -1] as const) {
    p = swipe(p, d).committed;
    assertEquals(activeX(p), 0, `swipe ${d} to ${p.index}`);
  }
  for (const to of [2, 0, 1, 0, 2, 1, 0]) {
    p = commit(p, to); // a row tap: no drag, just a commit
    assertEquals(activeX(p), 0, `tap to ${to}`);
    if (to !== 0) assertEquals(coverX(p), -W, "page 0 waits one width left, behind the shown page");
  }
});

Deno.test("source gate: page 0 is ONE stable node (drag + coverShift), reset with the drag on every commit", () => {
  const pager = strip(read("../CoverGalleryPager.tsx"));
  assert(/const coverTranslate = React\.useMemo\(\s*\(\) => Animated\.add\(drag, coverShift\),\s*\[drag, coverShift\],?\s*\);/.test(pager));
  assert(/new Animated\.Value\(heroCoverPageShift\(clamped, windowWidth\)\)/.test(pager));
  assert(/React\.useLayoutEffect\(\(\) => \{\s*drag\.setValue\(0\);\s*coverShift\.setValue\(heroCoverPageShift\(clamped, windowWidth\)\);\s*setLean\(0\);\s*\}, \[clamped, drag, coverShift, windowWidth\]\);/.test(pager));
  const coverPage = pager.slice(pager.indexOf("<Animated.View"), pager.indexOf("{coverNode}"));
  assert(/transform: \[\{ translateX: coverTranslate \}\]/.test(coverPage), "page 0 always draws coverTranslate");
  assert(!/baseTranslate/.test(pager), "no per-render choice of page 0's node");
  assert(!/clamped === 0 \? drag/.test(pager), "page 0 never swaps between drag and another node");
});

Deno.test("source gate: the settle is JS-driven and does not hold InteractionManager", () => {
  const surface = strip(read("../../../app-mobile/src/components/offering/HeroSwipeSurface.tsx"));
  const timing = surface.slice(surface.indexOf("Animated.timing(dragX"), surface.indexOf(".start("));
  assert(/useNativeDriver: false/.test(timing) && !/useNativeDriver: true/.test(surface));
  assert(/isInteraction: false/.test(timing));
});
