// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 — a failed native cover video gets ONE quiet retry, then shows its
// own still picture instead of a striped box; covers are never saved to disk.
//
// Behavioural tests drive the REAL import-free modules (coverVideoCache,
// coverVideoPlayback, coverMediaPresentation) with a fake player and fake timers.
// The React wiring (EventCoverMedia) is pinned as a source contract, the house
// style for this expo-video-heavy component.
//
// MINGLA-INVARIANT: I-4921-COVER-VIDEO-NO-DISK-CACHE | issue #4921 | the native cover video source streams and never asks expo-video for the disk cache
//
// FAILS-ON-REVERT:
//  - useCaching back to true                     -> "no disk cache" fails;
//  - drop the attempt token                      -> "duplicate error" fails;
//  - retry a released/unmounted player           -> "released" / "unmounted" fail;
//  - drop the video_poster presentation          -> "poster only when flagged" fails;
//  - drop the poster flag in EventCoverMedia     -> the source gates fail.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_video_retry_poster.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  COVER_VIDEO_MAX_RETRIES,
  COVER_VIDEO_RETRY_DELAY_MS,
  nativeCoverSource,
  nextCoverVideoFailureStep,
  webCoverSource,
} from "../coverVideoCache.ts";
import { createCoverVideoController } from "../coverVideoPlayback.ts";
import { resolveEventCoverMediaPresentation } from "../coverMediaPresentation.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function harness(opts: { replace?: (n: number) => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const finals: { retryCount: number }[] = [];
  const playing: boolean[] = [];
  let released = false;
  let replaceCount = 0;
  const player = {
    play: () => void calls.push("play"),
    pause: () => void calls.push("pause"),
    replaceAsync: (_s: unknown) => {
      replaceCount += 1;
      calls.push("replace");
      return opts.replace ? opts.replace(replaceCount) : Promise.resolve();
    },
  };
  const controller = createCoverVideoController({
    player,
    getSource: () => ({ uri: "https://cdn.example/v.mp4", useCaching: false }),
    isReleased: () => released,
    onFinalFailure: (info) => finals.push(info),
    onPlayingChange: (p) => playing.push(p),
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      (h as { live: boolean }).live = false;
    },
  });
  const fireTimer = (): void => {
    const t = timers.find((x) => x.live);
    if (t === undefined) throw new Error("no live timer");
    t.live = false;
    t.fn();
  };
  return { controller, calls, timers, finals, playing, fireTimer, setReleased: (v: boolean) => (released = v) };
}

Deno.test("I-4921-COVER-VIDEO-NO-DISK-CACHE: the native cover source never asks for the disk cache", () => {
  const url = "https://vz-1.b-cdn.net/guid/play_720p.mp4";
  assertEquals(nativeCoverSource(url), { uri: url, useCaching: false });
  assertEquals(nativeCoverSource(null), null);
  assertEquals(nativeCoverSource(""), null);
  assertEquals(webCoverSource(url), url);
  const hookNative = strip(read("../useCoverVideoSource.native.ts"));
  assert(/nativeCoverSource\(remoteUri\)/.test(hookNative));
  assert(!/useCaching:\s*true/.test(strip(read("../coverVideoCache.ts"))), "no useCaching:true in the cache module");
  assert(!/useCaching:\s*true/.test(strip(read("../EventCoverMedia.tsx"))), "none in the cover");
});

Deno.test("nextCoverVideoFailureStep: retry once, then give up; released or unmounted ignores", () => {
  assertEquals(COVER_VIDEO_RETRY_DELAY_MS, 1500);
  assertEquals(COVER_VIDEO_MAX_RETRIES, 1);
  const base = { retriesUsed: 0, released: false, mounted: true };
  assertEquals(nextCoverVideoFailureStep(base), "retry");
  assertEquals(nextCoverVideoFailureStep({ ...base, retriesUsed: 1 }), "give_up");
  assertEquals(nextCoverVideoFailureStep({ ...base, released: true }), "ignore");
  assertEquals(nextCoverVideoFailureStep({ ...base, mounted: false }), "ignore");
  assertEquals(nextCoverVideoFailureStep({ ...base, retriesUsed: 1, released: true }), "ignore");
});

Deno.test("retry then give_up: one retry after 1.5 s on the SAME player, the second failure is final", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  assertEquals(h.calls, ["replace", "play"]);
  h.controller.handleStatusError();
  assertEquals(h.timers.length, 1);
  assertEquals(h.timers[0].ms, 1500);
  assertEquals(h.finals.length, 0, "not final yet");
  h.fireTimer();
  await flush();
  assertEquals(h.calls, ["replace", "play", "replace", "play"], "re-set the source on the same player, then play");
  h.controller.handleStatusError();
  assertEquals(h.finals, [{ retryCount: 1 }], "the second failure is final");
  assertEquals(h.timers.length, 1, "no third attempt");
});

Deno.test("adversarial: a duplicate error for the same attempt does not use up the retry", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  h.controller.handleStatusError();
  h.controller.handleStatusError();
  h.controller.handleStatusError();
  assertEquals(h.timers.length, 1, "one retry scheduled");
  assertEquals(h.finals.length, 0, "a duplicate is not a second failure");
  h.fireTimer();
  await flush();
  h.controller.handleStatusError();
  assertEquals(h.finals.length, 1);
});

Deno.test("adversarial: a replaceAsync rejection counts as the failure; a statusChange error for it is ignored", async () => {
  let first = true;
  const h = harness({
    replace: () => {
      if (first) {
        first = false;
        return Promise.reject(new Error("net down"));
      }
      return Promise.resolve();
    },
  });
  h.controller.setShouldPlay(true);
  await flush();
  assertEquals(h.timers.length, 1, "the rejection scheduled the retry");
  h.controller.handleStatusError();
  assertEquals(h.timers.length, 1, "the matching error signal is the same attempt");
  assertEquals(h.finals.length, 0);
});

Deno.test("adversarial: a disposed-native-player rejection is not a failure", async () => {
  const h = harness({
    replace: () => Promise.reject(new Error("NativeSharedObjectNotFoundException: gone")),
  });
  h.controller.setShouldPlay(true);
  await flush();
  assertEquals(h.timers.length, 0);
  assertEquals(h.finals.length, 0);
});

Deno.test("adversarial: a released player never retries", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  h.setReleased(true);
  h.controller.handleStatusError();
  assertEquals(h.timers.length, 0, "released: ignore");
  assertEquals(h.finals.length, 0);
});

Deno.test("adversarial: released DURING the wait, the timer does nothing", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  h.controller.handleStatusError();
  h.setReleased(true);
  const before = h.calls.length;
  h.fireTimer();
  await flush();
  assertEquals(h.calls.length, before, "no replaceAsync after a release");
});

Deno.test("adversarial: an unmounted cover never retries and clears its timer", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  h.controller.handleStatusError();
  h.controller.dispose();
  assertEquals(h.timers[0].live, false, "timer cleared on unmount");
  h.controller.handleStatusError();
  assertEquals(h.timers.length, 1);
  assertEquals(h.finals.length, 0);
});

Deno.test("retry while the cover should not play: re-arm the source, do not stream", async () => {
  const h = harness();
  h.controller.setShouldPlay(true);
  await flush();
  h.controller.setShouldPlay(false);
  h.controller.handleStatusError();
  h.fireTimer();
  await flush();
  assertEquals(h.calls.filter((c) => c === "replace").length, 1, "no replace while paused");
  h.controller.setShouldPlay(true);
  await flush();
  assertEquals(h.calls.filter((c) => c === "replace").length, 2, "the next real play re-attaches the source");
});

Deno.test("video_poster: only when the flag is set and the video failed", () => {
  const url = "https://cdn.example/v.mp4";
  const failed = { mediaUrl: url, mediaType: "video", hasMediaError: true };
  assertEquals(resolveEventCoverMediaPresentation(failed), "fallback");
  assertEquals(resolveEventCoverMediaPresentation({ ...failed, posterAfterVideoError: false }), "fallback");
  assertEquals(resolveEventCoverMediaPresentation({ ...failed, posterAfterVideoError: true }), "video_poster");
  // never without a failure
  assertEquals(
    resolveEventCoverMediaPresentation({ mediaUrl: url, mediaType: "video", posterAfterVideoError: true }),
    "video",
  );
  // an image that failed stays a fallback even with the flag
  assertEquals(
    resolveEventCoverMediaPresentation({ mediaUrl: url, mediaType: "image", hasMediaError: true, posterAfterVideoError: true }),
    "fallback",
  );
  // no media url: nothing to show a poster for
  assertEquals(
    resolveEventCoverMediaPresentation({ mediaUrl: null, mediaType: "video", hasMediaError: true, posterAfterVideoError: true }),
    "fallback",
  );
});

Deno.test("source gate: EventCoverMedia sets the poster flag on native only, with a poster, until the poster fails", () => {
  const src = strip(read("../EventCoverMedia.tsx"));
  assert(/posterAfterVideoError:\s*\n?\s*Platform\.OS !== "web" && videoPosterUrl !== null && !posterFailed/.test(src));
  assert(/const \[posterFailed, setPosterFailed\] = useState\(false\)/.test(src));
  assert(/presentation === "video_poster" && videoPosterUrl !== null/.test(src), "renders the poster-only branch");
  assert(/onPosterError=\{\(\) => setPosterFailed\(true\)\}/.test(src), "a poster error leads to the stripes");
  // the poster-only branch has no VideoView and the audio pill needs presentation === "video"
  const posterComp = src.slice(src.indexOf("const EventCoverVideoPoster"), src.indexOf("const EventCoverVideo:"));
  assert(!/VideoView/.test(posterComp), "poster branch mounts no VideoView");
  assert(/mediaType === "video" &&\s*\n?\s*presentation === "video"/.test(src), "no audio pill on video_poster");
});

Deno.test("source gate: the native cover builds the controller, reports once, and the web video is untouched", () => {
  const src = strip(read("../EventCoverMedia.tsx"));
  const native = src.slice(src.indexOf("const EventCoverNativeVideo"), src.indexOf("const EventCoverVideoPoster"));
  assert(/createCoverVideoController\(/.test(native));
  assert(/onFinalFailure:\s*\(\{ retryCount \}\)/.test(native));
  assert(/reportCoverVideoFailure\(/.test(native));
  assert(/platform:\s*Platform\.OS/.test(native));
  assert(/\[player, uri\]\)/.test(native), "a new url builds a fresh controller (retries reset per uri)");
  assert(/isReleased:\s*\(\) => isVideoPlayerReleasedForReload\(player\)/.test(native), "release guard kept");
  assert(/useVideoPlayer\(\s*null\s*,/.test(native), "source-defer kept");
  const web = src.slice(src.indexOf("const EventCoverWebVideo"), src.indexOf("const EventCoverNativeVideo"));
  assert(!/createCoverVideoController|reportCoverVideoFailure|posterAfterVideoError/.test(web), "web video path unchanged");
});

Deno.test("source gate: the controller keeps the timer, the attempt token and the guards", () => {
  const src = strip(read("../coverVideoPlayback.ts"));
  assert(/setTimer\(\(\) =>/.test(src) || /timer = setTimer\(/.test(src));
  assert(/COVER_VIDEO_RETRY_DELAY_MS/.test(src));
  assert(/attemptFailed/.test(src) && /token !== attempt/.test(src), "attempt token");
  assert(/isDisposedNativeVideoPlayerError/.test(src) && /callNativeVideoPlayer/.test(src));
  assert(/isReleased\(\)/.test(src));
});
