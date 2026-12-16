// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 P0-1 — the cover video froze about 1 s into every loop after the
// first on iOS. Every loop end issued TWO seeks to 0: expo-video's own native loop
// (iOS VideoPlayer.onPlayedToEnd seeks and plays when `loop` is true) and our JS
// `playToEnd` handler (`player.replay(); player.play()`). AVPlayer dropped one as
// stale ("NOT posting SeekDidComplete for stale seekID"), later loops decoded ~31
// frames instead of ~660, and the picture froze while the clock ran on.
//
// The fix: ONE owner of looping. With `loop` true, the native loop is the only
// seek; the JS `playToEnd` path never seeks or replays (Android repeats through
// ExoPlayer REPEAT_MODE_ONE, so the JS replay was never needed there either).
// It only re-pauses a cover that is no longer meant to play.
//
// MINGLA-INVARIANT: I-4921-COVER-VIDEO-ONE-LOOP-OWNER | issue #4921 | only the native player loop restarts a cover video; no JS listener seeks or replays it at the end
//
// FAILS-ON-REVERT: put `player.replay()` (or a currentTime / seekBy write) back in
// EventCoverMedia's playToEnd listener -> "exactly one seek owner" fails; make
// handlePlayedToEnd call play() or replay -> the controller tests fail.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_video_single_loop_owner.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { createCoverVideoController } from "../coverVideoPlayback.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

// A fake player that records every call, including any seek-like call.
function rig() {
  const calls: string[] = [];
  const player = {
    play: () => void calls.push("play"),
    pause: () => void calls.push("pause"),
    replay: () => void calls.push("replay"),
    seekBy: () => void calls.push("seek"),
    set currentTime(_v: number) {
      calls.push("seek");
    },
    replaceAsync: () => {
      calls.push("replace");
      return Promise.resolve();
    },
  };
  const controller = createCoverVideoController({
    player,
    getSource: () => ({ uri: "https://cdn.example/v.mp4", useCaching: false }),
    isReleased: () => false,
    onFinalFailure: () => undefined,
  });
  return { controller, calls };
}

const seeks = (calls: string[]): number =>
  calls.filter((c) => c === "replay" || c === "seek").length;

Deno.test("happy: a loop end while playing makes NO JS seek, replay or extra play (the native loop owns it)", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  const before = [...r.calls];
  for (let loop = 0; loop < 5; loop++) r.controller.handlePlayedToEnd();
  assertEquals(r.calls, before, "five loop ends: zero calls from JS");
  assertEquals(seeks(r.calls), 0);
});

Deno.test("adversarial: a loop end while the cover should be still re-pauses it, and never seeks", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.setShouldPlay(false);
  const before = r.calls.length;
  r.controller.handlePlayedToEnd();
  assertEquals(r.calls.slice(before), ["pause"]);
  assertEquals(seeks(r.calls), 0);
});

Deno.test("adversarial: a loop end on an unsourced, disposed or released player touches nothing", async () => {
  const unsourced = rig();
  unsourced.controller.handlePlayedToEnd();
  assertEquals(unsourced.calls, []);

  const disposed = rig();
  disposed.controller.setShouldPlay(true);
  await flush();
  disposed.controller.dispose();
  const n = disposed.calls.length;
  disposed.controller.handlePlayedToEnd();
  assertEquals(disposed.calls.length, n);

  const calls: string[] = [];
  const released = createCoverVideoController({
    player: {
      play: () => void calls.push("play"),
      pause: () => void calls.push("pause"),
      replaceAsync: () => Promise.resolve(),
    },
    getSource: () => null,
    isReleased: () => true,
    onFinalFailure: () => undefined,
  });
  released.handlePlayedToEnd();
  assertEquals(calls, []);
});

Deno.test("source gate: exactly one seek owner when loop is true (native loop on; no JS seek anywhere in the native cover)", () => {
  const media = strip(read("../EventCoverMedia.tsx"));
  const start = media.indexOf("const EventCoverNativeVideo");
  const end = media.indexOf("const EventCoverVideoPoster");
  assert(start > 0 && end > start, "native cover component found");
  const native = media.slice(start, end);
  // The native loop is switched on from the prop, at creation and on change.
  assert(/nextPlayer\.loop = loop;/.test(native), "loop set when the player is created");
  assert(/player\.loop = loop;/.test(native), "loop kept in step with the prop");
  // No second seek owner in JS.
  assert(!/\.replay\(/.test(native), "no player.replay() in the native cover");
  assert(!/\.seekBy\(/.test(native), "no seekBy in the native cover");
  assert(!/\.currentTime\s*=(?!=)/.test(native), "no currentTime write in the native cover");
  // playToEnd only hands over to the controller.
  const listener = native.slice(native.indexOf('player.addListener("playToEnd"'));
  const body = listener.slice(0, listener.indexOf("});"));
  assert(/controller\.handlePlayedToEnd\(\)/.test(body), "playToEnd goes to the controller");
  assert(!/player\.play\(/.test(body), "playToEnd never plays from JS");

  const brain = strip(read("../coverVideoPlayback.ts"));
  assert(!/\.replay\(|\.seekBy\(|\.currentTime\s*=(?!=)/.test(brain), "the controller never seeks");
  assert(!/replay|seekBy|currentTime/.test(brain.slice(brain.indexOf("export interface CoverVideoPlayerLike"), brain.indexOf("export const isDisposedNativeVideoPlayerError"))),
    "the controller's player contract has no seek method at all");
});
