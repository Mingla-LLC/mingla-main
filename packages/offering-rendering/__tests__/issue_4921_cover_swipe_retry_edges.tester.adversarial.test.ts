// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 — TESTER adversarial suite (L3). Different angles from the
// implementor suites: boundaries of the swipe claim (SC-23 "a diagonal drag under
// 16 px sideways never pages"), conflicting release signals, the retry when the
// guest swipes away during the 1.5 s wait, the failure report's privacy and
// once-per-url state across a late reporter registration, the cache-clear
// boundary at exactly 1 MiB, and the index mapping between a tapped stop photo
// and the viewer when a stop mixes videos and photos.
//
// FAILS-ON-REVERT (verified by the tester, see the issue verdict):
//  - loosen heroSwipeIntent's dy rule (decline only above 20) -> "SC-23 boundary" fails
//  - make heroSwipeDirection prefer velocity over distance -> "distance wins" fails
//  - drop `sourced = false` in the not-playing retry branch -> "swiped away" fails
//  - mark the url reported before checking for a reporter -> "late reporter" fails
//  - use `>` instead of `>=` for the 1 MiB floor -> "exactly 1 MiB" fails
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_swipe_retry_edges.tester.adversarial.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  buildOfferingHeroSequence,
  heroDragOffset,
  heroGalleryItems,
  heroSwipeDirection,
  heroSwipeIntent,
  nextHeroIndex,
} from "../offeringHeroSequence.ts";
import {
  heroPhotoViewerRequest,
  stopPhotoViewerRequest,
} from "../offeringPhotoViewer.ts";
import { createCoverVideoController } from "../coverVideoPlayback.ts";
import {
  reportCoverVideoFailure,
  resetCoverVideoFailureReportForTests,
  setCoverVideoFailureReporter,
} from "../coverVideoFailureReport.ts";
import {
  LEGACY_VIDEO_CACHE_MIN_BYTES,
  startLegacyVideoCacheCleanupCore,
} from "../legacyVideoCacheCleanupCore.ts";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

// ── Swipe claim (SC-23) ─────────────────────────────────────────────────────

Deno.test("SC-23 boundary: 15 pt sideways never claims, whatever the vertical travel", () => {
  for (const dy of [0, 3, 9, 10]) {
    assertEquals(heroSwipeIntent({ dx: 15, dy }), "wait", `dx 15 dy ${dy}`);
    assertEquals(heroSwipeIntent({ dx: -15, dy: -dy }), "wait", `dx -15 dy -${dy}`);
  }
});

Deno.test("SC-23 boundary: 16 pt sideways claims only while vertical travel is 10 pt or less", () => {
  assertEquals(heroSwipeIntent({ dx: 16, dy: 10 }), "claim");
  assertEquals(heroSwipeIntent({ dx: -16, dy: -10 }), "claim");
  // 11 pt vertical: the sheet keeps the touch, even with a big sideways component.
  assertEquals(heroSwipeIntent({ dx: 16, dy: 11 }), "decline");
  assertEquals(heroSwipeIntent({ dx: 200, dy: -11 }), "decline");
  // A pure vertical drag is the sheet's from the first 11 pt.
  assertEquals(heroSwipeIntent({ dx: 0, dy: 11 }), "decline");
  assertEquals(heroSwipeIntent({ dx: 0, dy: 10 }), "wait");
});

Deno.test("release: distance wins over an opposite flick, and a slow short drag snaps back", () => {
  // Dragged 40% left but the finger flicked right on release: still the NEXT page.
  assertEquals(heroSwipeDirection({ translationX: -160, velocityX: 900, width: 400 }), 1);
  // Under 0.2 x width and under 500 pt/s: no page change.
  assertEquals(heroSwipeDirection({ translationX: -79, velocityX: -499, width: 400 }), 0);
  // Exactly 0.2 x width is NOT past it.
  assertEquals(heroSwipeDirection({ translationX: -80, velocityX: 0, width: 400 }), 0);
  // A fast flick under the distance turns the page in the flick's direction.
  assertEquals(heroSwipeDirection({ translationX: -10, velocityX: -501, width: 400 }), 1);
  assertEquals(heroSwipeDirection({ translationX: 10, velocityX: 501, width: 400 }), -1);
});

Deno.test("edge resistance applies only toward the closed end, never toward a neighbour", () => {
  assertEquals(heroDragOffset({ dx: 100, index: 0, count: 5 }), 30);
  assertEquals(heroDragOffset({ dx: -100, index: 0, count: 5 }), -100);
  assertEquals(heroDragOffset({ dx: -100, index: 4, count: 5 }), -30);
  assertEquals(heroDragOffset({ dx: 100, index: 4, count: 5 }), 100);
  // A one-item sequence resists both ways.
  assertEquals(heroDragOffset({ dx: 50, index: 0, count: 1 }), 15);
  assertEquals(heroDragOffset({ dx: -50, index: 0, count: 1 }), -15);
});

Deno.test("nextHeroIndex: an out-of-range index from a stale render is clamped, never wraps", () => {
  assertEquals(nextHeroIndex(9, 5, 1), 4);
  assertEquals(nextHeroIndex(9, 5, -1), 3);
  assertEquals(nextHeroIndex(-3, 5, -1), 0);
  assertEquals(nextHeroIndex(0, 0, 1), 0);
});

// ── Hero sequence and viewer index mapping (SC-24, SC-25, SC-26) ─────────────

const AFRO_KONPA_LIKE = {
  cover: { url: "https://cdn.example/cover.mp4", type: "video" },
  gallery: [],
  stopMedia: [
    {
      stopIndex: 0,
      order: 1,
      media: [
        { url: "https://cdn.example/s1.jpg", type: "image" },
        { url: "https://cdn.example/s2.jpg", type: "image" },
        { url: "https://cdn.example/s3.jpg", type: "image" },
        { url: "https://cdn.example/s4.jpg", type: "image" },
      ],
    },
  ],
};

Deno.test("SC-24: a video cover with 4 stop photos is a row of 5 and the pager gets 4 pages after the cover", () => {
  const seq = buildOfferingHeroSequence(AFRO_KONPA_LIKE);
  assertEquals(seq.length, 5);
  assertEquals(seq[0].type, "video");
  assertEquals(seq.slice(1).map((s) => s.stopIndex), [0, 0, 0, 0]);
  assertEquals(heroGalleryItems(seq).length, 4);
});

Deno.test("SC-25: a stop photo that repeats the cover or a gallery url (even with stray spaces) is kept once", () => {
  const seq = buildOfferingHeroSequence({
    cover: { url: " https://cdn.example/a.jpg ", type: "image" },
    gallery: [{ url: "https://cdn.example/b.jpg" }],
    stopMedia: [
      {
        stopIndex: 0,
        order: null,
        media: [
          { url: "https://cdn.example/a.jpg", type: "image" },
          { url: "https://cdn.example/b.jpg  ", type: "image" },
          { url: "https://cdn.example/c.jpg", type: "image" },
        ],
      },
    ],
  });
  assertEquals(seq.map((s) => s.url), [
    "https://cdn.example/a.jpg",
    "https://cdn.example/b.jpg",
    "https://cdn.example/c.jpg",
  ]);
});

Deno.test("stops with no stopOrder follow the ordered stops, in list order", () => {
  const seq = buildOfferingHeroSequence({
    cover: { url: null, type: null },
    stopMedia: [
      { stopIndex: 0, order: null, media: [{ url: "u0", type: "image" }] },
      { stopIndex: 1, order: 2, media: [{ url: "u1", type: "image" }] },
      { stopIndex: 2, order: 1, media: [{ url: "u2", type: "image" }] },
      { stopIndex: 3, media: [{ url: "u3", type: "image" }] },
    ],
  });
  assertEquals(seq.map((s) => s.url), [null, "u2", "u1", "u0", "u3"]);
});

Deno.test("SC-26: a stop that mixes a video and photos opens the viewer at the TAPPED photo ('2 of 3')", () => {
  // CountAwareGallery reports imageIndex among IMAGES only; the viewer must use the
  // same count. Tiles: [video, img A, img B, img C] -> tapping img B = imageIndex 1.
  const stop = {
    placeName: "Kizomba Studio",
    media: [
      { url: "https://cdn.example/clip.mp4", type: "video" },
      { url: "https://cdn.example/A.jpg", type: "image" },
      { url: "https://cdn.example/B.jpg", type: "image" },
      { url: "https://cdn.example/C.jpg", type: "image" },
    ],
  };
  const tiles = stop.media;
  const tappedTile = 2; // img B
  const imageIndex = tiles.slice(0, tappedTile).filter((m) => m.type === "image").length;
  const req = stopPhotoViewerRequest(stop, 0, imageIndex);
  assert(req !== null);
  assertEquals(req.images.length, 3);
  assertEquals(req.images[req.index], "https://cdn.example/B.jpg");
  assertEquals(`${req.index + 1} of ${req.images.length}`, "2 of 3");
  assertEquals(req.title, "Stop 1 · Kizomba Studio");
});

Deno.test("a stop with only a video opens nothing (no empty viewer)", () => {
  assertEquals(
    stopPhotoViewerRequest({ placeName: null, media: [{ url: "v.mp4", type: "video" }] }, 0, 0),
    null,
  );
});

Deno.test("a cover tap on the video page opens nothing; on a photo page it opens at that photo without the video", () => {
  const seq = buildOfferingHeroSequence(AFRO_KONPA_LIKE);
  assertEquals(heroPhotoViewerRequest(seq, 0), null);
  const req = heroPhotoViewerRequest(seq, 3);
  assert(req !== null);
  assertEquals(req.images.length, 4);
  assertEquals(req.images[req.index], "https://cdn.example/s3.jpg");
  assertEquals(req.title, null);
  // A stale index past the end opens nothing rather than a wrong photo.
  assertEquals(heroPhotoViewerRequest(seq, 99), null);
});

// ── Retry while the guest swipes away (SC-4, SC-22) ─────────────────────────

function rig({ failReplace = 0 } = {}) {
  const calls: string[] = [];
  const finals: number[] = [];
  const timers: { fn: () => void; live: boolean }[] = [];
  let replaceFailuresLeft = failReplace;
  const player = {
    play: () => void calls.push("play"),
    pause: () => void calls.push("pause"),
    replaceAsync: () => {
      calls.push("replace");
      if (replaceFailuresLeft > 0) {
        replaceFailuresLeft -= 1;
        return Promise.reject(new Error("network"));
      }
      return Promise.resolve();
    },
  };
  const controller = createCoverVideoController({
    player,
    getSource: () => ({ uri: "https://cdn.example/v.mp4", useCaching: false }),
    isReleased: () => false,
    onFinalFailure: ({ retryCount }) => void finals.push(retryCount),
    setTimer: (fn) => {
      const t = { fn, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      h.live = false;
    },
  });
  const fire = () => {
    const t = timers.find((x) => x.live);
    assert(t !== undefined, "a live retry timer");
    t.live = false;
    t.fn();
  };
  return { controller, calls, finals, fire, timers };
}

Deno.test("swiped away during the retry wait: no attach while off page 0, one fresh attach on return, then final with retryCount 1", async () => {
  const r = rig({ failReplace: 2 });
  r.controller.setShouldPlay(true); // page 0, attach #1
  await flush();
  assertEquals(r.calls.filter((c) => c === "replace").length, 1);
  r.controller.setShouldPlay(false); // guest swipes to a stop photo during the wait
  r.fire(); // the 1.5 s timer fires while off page 0
  await flush();
  assertEquals(r.calls.filter((c) => c === "replace").length, 1, "no attach while not meant to play");
  r.controller.setShouldPlay(true); // back to page 0: the retry attaches now
  await flush();
  assertEquals(r.calls.filter((c) => c === "replace").length, 2);
  assertEquals(r.finals, [1], "the second failure is final and reports retryCount 1");
  // Nothing after the final failure touches the player again.
  const before = r.calls.length;
  r.controller.setShouldPlay(false);
  r.controller.setShouldPlay(true);
  r.controller.handleReadyToPlay();
  assertEquals(r.calls.length, before);
});

Deno.test("a late duplicate error for an attempt that already failed does not spend the retry", async () => {
  const r = rig({ failReplace: 1 });
  r.controller.setShouldPlay(true);
  await flush(); // replace rejected -> failure #1, retry pending
  r.controller.handleStatusError(); // the same attempt also emits statusChange:error
  assertEquals(r.finals, []);
  r.fire();
  await flush();
  assertEquals(r.calls.filter((c) => c === "replace").length, 2);
  assertEquals(r.finals, []);
});

// ── Failure report (SC-5) ───────────────────────────────────────────────────

Deno.test("SC-5: no reporter yet does not use up the url; a reporter registered later still gets ONE report", () => {
  resetCoverVideoFailureReportForTests();
  const url = "https://user:secret@vz-abc.b-cdn.net/path/v.mp4?token=XYZ#t=3";
  assertEquals(reportCoverVideoFailure({ url, retryCount: 1, surface: "s", platform: "ios" }), false);
  const sent: unknown[] = [];
  setCoverVideoFailureReporter((f) => void sent.push(f));
  assertEquals(reportCoverVideoFailure({ url, retryCount: 1, surface: "explorer_event_sheet", platform: "ios" }), true);
  assertEquals(reportCoverVideoFailure({ url, retryCount: 1, surface: "explorer_deck", platform: "ios" }), false);
  assertEquals(sent.length, 1);
  const json = JSON.stringify(sent[0]);
  for (const leak of ["secret", "user", "token", "XYZ", "path", "v.mp4"]) {
    assert(!json.includes(leak), `report leaked "${leak}": ${json}`);
  }
  assertEquals((sent[0] as { host: string }).host, "vz-abc.b-cdn.net");
  resetCoverVideoFailureReportForTests();
});

Deno.test("SC-5: a non-http url reports host 'unknown', never the raw string", () => {
  resetCoverVideoFailureReportForTests();
  const sent: { host: string }[] = [];
  setCoverVideoFailureReporter((f) => void sent.push(f));
  reportCoverVideoFailure({ url: "file:///var/mobile/secret.mp4", retryCount: 1, surface: "s", platform: "ios" });
  assertEquals(sent[0].host, "unknown");
  resetCoverVideoFailureReportForTests();
});

// ── Cache clear boundary (SC-9 / SC-11) ─────────────────────────────────────

function cleanupDeps(size: number | (() => number), platform = "ios") {
  const calls: string[] = [];
  const deps = {
    app: "explorer",
    platform,
    getCacheSizeBytes: typeof size === "function" ? size : () => size,
    clearNativeCache: () => {
      calls.push("android-clear");
      return Promise.resolve();
    },
    deleteIosCacheDirectory: () => {
      calls.push("ios-delete");
      return Promise.resolve();
    },
    report: () => void calls.push("report"),
    storage: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() },
  };
  return { deps, calls };
}

Deno.test("exactly 1 MiB clears; one byte under skips; a NaN size skips without touching the disk", () => {
  const at = cleanupDeps(LEGACY_VIDEO_CACHE_MIN_BYTES);
  assertEquals(startLegacyVideoCacheCleanupCore(at.deps), "started");
  assertEquals(at.calls, ["ios-delete"]);
  const under = cleanupDeps(LEGACY_VIDEO_CACHE_MIN_BYTES - 1, "android");
  assertEquals(startLegacyVideoCacheCleanupCore(under.deps), "skip");
  assertEquals(under.calls, []);
  const nan = cleanupDeps(Number.NaN);
  assertEquals(startLegacyVideoCacheCleanupCore(nan.deps), "skip");
  assertEquals(nan.calls, []);
});

Deno.test("Android with a big cache takes the native clear, never the iOS folder delete", () => {
  const droid = cleanupDeps(5 * LEGACY_VIDEO_CACHE_MIN_BYTES, "android");
  startLegacyVideoCacheCleanupCore(droid.deps);
  assertEquals(droid.calls, ["android-clear"]);
});
