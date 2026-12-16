// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 (delta, addendum) — a cover that stops playing PAUSES, it is not
// reloaded: true -> false -> true gives play, pause, play with exactly ONE
// replaceAsync, so there is no re-download and no still-picture flash. A cover
// that mounts not-playing never attaches a source. The sheet's sound circle
// follows real playback through onPlayingChange.
//
// FAILS-ON-REVERT: re-attach the source on every play -> "one replaceAsync"
// fails; attach on mount -> "false at mount" fails; drop the playing reports ->
// the error / retry-wait / unmount tests fail.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_resume_not_reload.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { createCoverVideoController } from "../coverVideoPlayback.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function rig() {
  const calls: string[] = [];
  const playing: boolean[] = [];
  const timers: { fn: () => void; live: boolean }[] = [];
  const player = {
    play: () => void calls.push("play"),
    pause: () => void calls.push("pause"),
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
    onPlayingChange: (p) => playing.push(p),
    setTimer: (fn) => {
      const t = { fn, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      h.live = false;
    },
  });
  return { controller, calls, playing, timers };
}

Deno.test("happy: true -> false -> true is play, pause, play with exactly one replaceAsync", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.setShouldPlay(false);
  r.controller.setShouldPlay(true);
  await flush();
  assertEquals(r.calls, ["replace", "play", "pause", "play"]);
  assertEquals(r.calls.filter((c) => c === "replace").length, 1);
});

Deno.test("adversarial: false at mount means no replaceAsync, no play, no pause", async () => {
  const r = rig();
  r.controller.setShouldPlay(false);
  await flush();
  assertEquals(r.calls, []);
  r.controller.setShouldPlay(false);
  assertEquals(r.calls, [], "still nothing: an unsourced player is never touched");
});

Deno.test("adversarial: readyToPlay while shouldPlay is false never plays", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.setShouldPlay(false);
  const before = r.calls.length;
  r.controller.handleReadyToPlay();
  assertEquals(r.calls.length, before);
});

Deno.test("adversarial: a slow replaceAsync that resolves after a pause does not play", async () => {
  let resolve: () => void = () => undefined;
  const calls: string[] = [];
  const c = createCoverVideoController({
    player: {
      play: () => void calls.push("play"),
      pause: () => void calls.push("pause"),
      replaceAsync: () => new Promise<void>((res) => (resolve = res)),
    },
    getSource: () => null,
    isReleased: () => false,
    onFinalFailure: () => undefined,
  });
  c.setShouldPlay(true);
  c.setShouldPlay(false);
  resolve();
  await flush();
  assert(!calls.includes("play"), "paused before the source loaded: stay paused");
});

Deno.test("source gate: AppState active and playToEnd are guarded by shouldPlay", () => {
  const src = strip(read("../EventCoverMedia.tsx"));
  // #4921 P0-1: playToEnd no longer replays (the native loop owns the seek); it
  // hands over to the controller, which only re-pauses a cover that must be still.
  assert(/controller\.handlePlayedToEnd\(\)/.test(src), "playToEnd goes to the controller");
  assert(/if \(state === "active" && shouldPlay\)/.test(src), "AppState active needs shouldPlay");
  assert(/controller\.setShouldPlay\(shouldPlay\)/.test(src));
});

// ── addendum: onPlayingChange ────────────────────────────────────────────────
Deno.test("happy: playingChange true then false passes straight through", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.handlePlayingChange(true);
  r.controller.handlePlayingChange(false);
  assertEquals(r.playing, [true, false]);
});

Deno.test("adversarial: an error reports not playing, and a late 'playing' during the wait is held back", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.handlePlayingChange(true);
  r.controller.handleStatusError();
  assertEquals(r.playing, [true, false], "the error reports false");
  r.controller.handlePlayingChange(true);
  assertEquals(r.playing, [true, false], "the retry wait never shows the circle");
});

Deno.test("adversarial: the retry wait reports false, and playing resumes after the retry attaches", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.handleStatusError();
  assertEquals(r.playing.at(-1), false);
  r.timers[0].live = false;
  r.timers[0].fn();
  await flush();
  r.controller.handlePlayingChange(true);
  assertEquals(r.playing.at(-1), true, "healthy again after the retry attached");
});

Deno.test("adversarial: unmount reports false and later signals are ignored", async () => {
  const r = rig();
  r.controller.setShouldPlay(true);
  await flush();
  r.controller.handlePlayingChange(true);
  r.controller.dispose();
  assertEquals(r.playing.at(-1), false);
  const n = r.playing.length;
  r.controller.handlePlayingChange(true);
  r.controller.dispose();
  assertEquals(r.playing.length, n);
});

Deno.test("source gate: a still, an error or a url change reports false; on web the prop is never called", () => {
  const src = strip(read("../EventCoverMedia.tsx"));
  assert(/if \(presentation !== "video"\) onPlayingChangeRef\.current\?\.\(false\)/.test(src));
  assert(/\[presentation, mediaUrl\]/.test(src), "a url change re-reports");
  assert(/useEffect\(\(\) => \(\) => onPlayingChangeRef\.current\?\.\(false\), \[\]\)/.test(src), "unmount reports false");
  assert(/playingChange/.test(src), "native playingChange listener");
  // the wrapper drops the prop on web and the web video component never sees it
  assert(/\}> = \(\{ reportSurface, onPlayingChange, \.\.\.props \}\) =>\s*\n\s*Platform\.OS === "web" \? \(\s*\n\s*<EventCoverWebVideo \{\.\.\.props\} \/>/.test(src));
  const web = src.slice(src.indexOf("const EventCoverWebVideo"), src.indexOf("const EventCoverNativeVideo"));
  assert(!/onPlayingChange/.test(web));
});
