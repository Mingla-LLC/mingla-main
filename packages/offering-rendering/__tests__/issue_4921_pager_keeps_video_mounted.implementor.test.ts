// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 (delta 2) — swiping the cover off the video PAUSES it; it is never
// unmounted. The pager always renders page 0 (the cover node) and draws a photo
// page on top of it. So page 0 -> 2 -> 0 keeps one player, one replaceAsync, and
// gives pause then play from the same frame (no second download, no restart).
//
// MINGLA-INVARIANT: I-4921-HERO-VIDEO-PAUSES-NOT-UNMOUNTS | issue #4921 | the cover video stays mounted off page 0 and pauses, so it resumes from the same frame with no reload
//
// FAILS-ON-REVERT: render coverNode only for index 0 -> the pager gate fails; pass
// a literal `playbackActive` to a sheet's cover node -> the sheet gate fails; make
// the controller re-attach on every play -> the one-replaceAsync case fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_pager_keeps_video_mounted.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { createCoverVideoController } from "../coverVideoPlayback.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const code = (src: string): string =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(l)).join("\n");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

Deno.test("happy: index 0 -> 2 -> 0 keeps one player and one replaceAsync, pause then play", async () => {
  const calls: string[] = [];
  const c = createCoverVideoController({
    player: {
      play: () => void calls.push("play"),
      pause: () => void calls.push("pause"),
      replaceAsync: () => {
        calls.push("replace");
        return Promise.resolve();
      },
    },
    getSource: () => ({ uri: "https://c/v.mp4", useCaching: false }),
    isReleased: () => false,
    onFinalFailure: () => undefined,
  });
  // the screen's rule: playbackActive = coverIndex === 0 && !viewerOpen
  const playbackActive = (coverIndex: number, viewerOpen: boolean) => coverIndex === 0 && !viewerOpen;
  c.setShouldPlay(playbackActive(0, false));
  await flush();
  c.setShouldPlay(playbackActive(2, false));
  c.setShouldPlay(playbackActive(0, false));
  await flush();
  assertEquals(calls, ["replace", "play", "pause", "play"]);
  // the viewer opening pauses it too, and closing resumes it from the same frame
  c.setShouldPlay(playbackActive(0, true));
  c.setShouldPlay(playbackActive(0, false));
  await flush();
  assertEquals(calls.filter((x) => x === "replace").length, 1);
  assertEquals(calls.slice(-2), ["pause", "play"]);
});

Deno.test("pager gate: page 0 is always rendered; a non-zero page draws on top", () => {
  const src = code(read("../CoverGalleryPager.tsx"));
  // the cover node sits in the always-rendered base page, not in a conditional branch
  assert(/<Animated\.View\s*\n\s*style=\{\[styles\.page[\s\S]{0,260}\{coverNode\}\s*\n\s*<\/Animated\.View>/.test(src));
  assert(!/item === undefined \? \(\s*\n\s*<View[^>]*>\s*\n\s*\{coverNode\}/.test(src));
  assert(/\{item === undefined \? null : \(/.test(src));
  assert(/pageOnTop:\s*\{\s*\n\s*\.\.\.StyleSheet\.absoluteFillObject/.test(src), "the photo page is absolute-fill on top");
});

Deno.test("sheet gate: no sheet passes playbackActive={true} or a bare playbackActive to its cover node", () => {
  for (const rel of [
    "../../../app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx",
    "../../../app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx",
    "../../../app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx",
  ]) {
    const src = code(read(rel));
    const start = src.indexOf("const coverMediaNode = (");
    assert(start > 0, rel);
    const node = src.slice(start, src.indexOf("/>", start));
    assert(!/playbackActive=\{true\}/.test(node), `${rel}: playbackActive={true}`);
    assert(!/\bplaybackActive\s*\n/.test(node) && !/\bplaybackActive\s*$/m.test(node), `${rel}: bare playbackActive`);
    assert(/playbackActive=\{coverIndex === 0 && photoViewer === null\}/.test(node), `${rel}: gated on page 0 and the viewer`);
  }
});

Deno.test("sheet gate: the swipe is on the spacer in front of the sheet, and the pinned cover takes no touch", () => {
  for (const rel of [
    "../../../app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx",
    "../../../app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx",
    "../../../app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx",
  ]) {
    const src = code(read(rel));
    assert(/<HeroSwipeSurface\s*\n\s*count=\{heroSequence\.length\}/.test(src), rel);
    assert(/dragX=\{coverDragX\}/.test(src), `${rel}: the live drag reaches the pager`);
    assert(/style=\{styles\.coverSpacer\}\s*\n\s*onLayout=\{handleMotionSpacerLayout\}\s*\n\s*testID="issue-4921-hero-swipe"/.test(src), `${rel}: the surface IS the spacer`);
    assert(!/pointerEvents=\{galleryActive \? "none" : undefined\}/.test(src), `${rel}: the old pointerEvents none spacer is gone`);
    assert(/onTap=\{handleHeroTap\}/.test(src), `${rel}: a cover photo opens the viewer`);
  }
  const surface = code(read("../../../app-mobile/src/components/offering/HeroSwipeSurface.tsx"));
  assert(/HERO_CLAIM_DX/.test(surface) && /HERO_DECLINE_DY/.test(surface), "claim thresholds 16 / 10 come from the heroSwipeIntent constants");
  assert(/accessibilityRole="adjustable"/.test(surface));
  assert(/accessibilityActions=\{\[\{ name: 'increment' \}, \{ name: 'decrement' \}\]\}/.test(surface));
  assert(/accessibilityValue=\{\{ text: `\$\{index \+ 1\} of \$\{count\}` \}\}/.test(surface));
});
